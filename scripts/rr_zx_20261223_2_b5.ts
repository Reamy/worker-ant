/**
 * zx_20261223_2 B5 受控回归 —— 命令写盘归因窗口防误伤外部并发写入（M-20）。
 *
 * 覆盖（对应方案 §B5）：
 *   A 纯判据 `isTestOrchestrationCommand`：`pnpm rr:all` / `node scripts/run-rr-all.mjs`（含 `--keep`/`--jobs`）命中；
 *     构建、单测脚本、git 命令、普通 pnpm 不命中；
 *   B `CommandWriteQueue.flush` 两侧标本：窗口前已存在的未跟踪文件（快照内）即使 mtime 在窗口内被外部改写也不归因；
 *     窗口内新出现的文件与 tracked 文件仍归因；(反) 无快照时旧行为不变（宁漏不误不扩大）；窗口外 mtime 不归因；
 *   C `snapshotUntrackedFiles` 真 git 夹具：临时仓里未跟踪文件进快照、已 add 的 tracked 文件不进；
 *   D 静态接线：`shell.ts` 两处命令入口启动前取快照、测试编排跳过 enqueue、enqueue 带 preExistingUntracked；
 *   Z build pins。
 *
 * 纪律：直引真实现；零网络 / 零 electron；临时目录用后即删。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { checkBuildPins, stripKeepingLines } from './lib/rr-pins.js';
import {
  CommandWriteQueue,
  isTestOrchestrationCommand,
  snapshotUntrackedFiles,
} from '../apps/worker-ant-desktop/src/main/core/command-write-queue.js';

let pass = 0;
let fail = 0;
function ok(cond: boolean, label: string, detail?: string): void {
  if (cond) { pass++; console.log(`  ok ${label}${detail ? ` — ${detail}` : ''}`); }
  else { fail++; console.error(`  FAIL ${label}${detail ? ` — ${detail}` : ''}`); }
}
function eq(actual: unknown, expect: unknown, label: string): void {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expect);
  ok(a === e, label, `${a} vs ${e}`);
}

const ROOT = path.join(__dirname, '..');
const SH_PATH = path.join(ROOT, 'apps/worker-ant-desktop/src/main/core/tools/shell.ts');
const Q_PATH = path.join(ROOT, 'apps/worker-ant-desktop/src/main/core/command-write-queue.ts');

function sectionA(): void {
  console.log('\n【A】isTestOrchestrationCommand 判据');
  const yes = [
    'pnpm rr:all',
    'pnpm rr:all --keep',
    'node scripts/run-rr-all.mjs --jobs 12',
    'node ./scripts/run-rr-all.mjs 20261208_1_s1 20261202_5_s7',
    'cd /repo && pnpm rr:all --keep',
    'FOO=1 node scripts/run-rr-all.mjs --skip-env',
  ];
  const no = [
    'pnpm --filter @worker-ant/desktop build',
    'node scripts/rr_zx_20261223_1_s4.ts',
    'pnpm test',
    'git log --oneline -6',
    'echo pnpm rr:all',
    'ls scripts/run-rr-all.mjs',
  ];
  for (const c of yes) eq(isTestOrchestrationCommand(c), true, `A 命中：${c}`);
  for (const c of no) eq(isTestOrchestrationCommand(c), false, `A 不命中：${c}`);
}

async function sectionB(): Promise<void> {
  console.log('\n【B】CommandWriteQueue.flush 归因窗口');
  const winFiles = [
    { abs: '/repo/plans/improve/zx_20261223_1_monitor_findings.md', mtimeMs: 2000 },
    { abs: '/repo/plans/improve/new.ts', mtimeMs: 2000 },
    { abs: '/repo/src/tracked.ts', mtimeMs: 2000 },
    { abs: '/repo/old-outside.ts', mtimeMs: 500 },
  ] as unknown as Array<{ abs: string; mtimeMs: number }>;
  const filter = () => ({
    repos: [{ root: '/repo', queried: true, truncated: false, paths: new Set(winFiles.map((f) => f.abs)) }],
  });

  // B-1 有快照：窗口前已存在的未跟踪文件（monitor_findings）不归因；新文件与 tracked 仍归因
  {
    const regs: string[] = [];
    const q = new CommandWriteQueue();
    q.enqueue({
      projectId: 'p', taskId: 't', workingDir: '/repo', sinceMs: 1000, via: 'execute_command',
      preExistingUntracked: ['/repo/plans/improve/zx_20261223_1_monitor_findings.md'],
    });
    const r = await q.flush({
      limit: 50,
      scan: { truncatedScan: false, files: winFiles } as never,
      repoChanged: filter,
      register: (abs) => { regs.push(abs); },
    });
    regs.sort();
    eq(regs, ['/repo/plans/improve/new.ts', '/repo/src/tracked.ts'], 'B-1 快照内旧未跟踪文件不归因，新文件+tracked 归因');
    eq(r?.found, 2, 'B-2 found 计数为过滤后目标数 2');
  }
  // B-3 无快照：旧行为（mtime+repo 过滤）不变
  {
    const regs: string[] = [];
    const q = new CommandWriteQueue();
    q.enqueue({ projectId: 'p', taskId: 't', workingDir: '/repo', sinceMs: 1000, via: 'execute_command' });
    await q.flush({
      limit: 50,
      scan: { truncatedScan: false, files: winFiles } as never,
      repoChanged: filter,
      register: (abs) => { regs.push(abs); },
    });
    regs.sort();
    eq(regs, ['/repo/plans/improve/new.ts', '/repo/plans/improve/zx_20261223_1_monitor_findings.md', '/repo/src/tracked.ts'],
      'B-3 无快照时旧行为保持（三件窗口内命中全归因）');
  }
  // B-4 窗口外 mtime（500 < since 1000）不归因，即使不在快照
  {
    const regs: string[] = [];
    const q = new CommandWriteQueue();
    q.enqueue({ projectId: 'p', taskId: 't', workingDir: '/repo', sinceMs: 1000, via: 'execute_command', preExistingUntracked: [] });
    await q.flush({
      limit: 50,
      scan: { truncatedScan: false, files: winFiles } as never,
      repoChanged: filter,
      register: (abs) => { regs.push(abs); },
    });
    ok(!regs.includes('/repo/old-outside.ts'), 'B-4 窗口外 mtime 的文件不归因');
  }
  // B-5 合并窗口：更早命令的快照生效
  {
    const regs: string[] = [];
    const q = new CommandWriteQueue();
    q.enqueue({ projectId: 'p', taskId: 't', workingDir: '/repo', sinceMs: 1500, via: 'run_privileged', preExistingUntracked: ['/repo/plans/improve/new.ts'] });
    q.enqueue({ projectId: 'p', taskId: 't', workingDir: '/repo', sinceMs: 1000, via: 'execute_command', preExistingUntracked: ['/repo/plans/improve/zx_20261223_1_monitor_findings.md'] });
    await q.flush({
      limit: 50,
      scan: { truncatedScan: false, files: winFiles } as never,
      repoChanged: filter,
      register: (abs) => { regs.push(abs); },
    });
    regs.sort();
    eq(regs, ['/repo/plans/improve/new.ts', '/repo/src/tracked.ts'], 'B-5 合并窗口以最早命令的启动前快照为准');
  }
}

function sectionC(): void {
  console.log('\n【C】snapshotUntrackedFiles 真 git 夹具');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'wa-rr-b5-'));
  try {
    execFileSync('git', ['init', '-q', tmp], { stdio: 'ignore' });
    fs.writeFileSync(path.join(tmp, 'tracked.txt'), 't');
    execFileSync('git', ['-C', tmp, 'add', 'tracked.txt'], { stdio: 'ignore' });
    fs.mkdirSync(path.join(tmp, 'plans'), { recursive: true });
    fs.writeFileSync(path.join(tmp, 'plans', 'old.md'), 'old');
    const snap = snapshotUntrackedFiles(tmp).map((p) => path.relative(tmp, p)).sort();
    eq(snap, [path.join('plans', 'old.md')], 'C-1 未跟踪文件进快照，已 add 的 tracked 文件不进');
    fs.writeFileSync(path.join(tmp, 'plans', 'new2.ts'), 'n');
    const snap2 = snapshotUntrackedFiles(tmp).map((p) => path.relative(tmp, p)).sort();
    eq(snap2, [path.join('plans', 'new2.ts'), path.join('plans', 'old.md')].sort(), 'C-2 新写未跟踪文件同样可被快照');
    eq(snapshotUntrackedFiles(path.join(tmp, 'nope-not-exist')), [], 'C-3 非目录/失败 ⇒ 空数组（不抛）');
  } finally {
    try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* 清理失败不影响断言 */ }
  }
}

function sectionD(): void {
  console.log('\n【D】静态接线');
  const q = stripKeepingLines(fs.readFileSync(Q_PATH, 'utf-8')).join('\n');
  const sh = stripKeepingLines(fs.readFileSync(SH_PATH, 'utf-8')).join('\n');
  ok(q.includes('export function isTestOrchestrationCommand('), 'D-1 导出 isTestOrchestrationCommand');
  ok(q.includes('export function snapshotUntrackedFiles('), 'D-2 导出 snapshotUntrackedFiles');
  ok(q.includes('preExistingUntracked?: string[]'), 'D-3 窗口/入队类型含 preExistingUntracked');
  ok(q.includes('const preUntracked = new Set((win.preExistingUntracked ?? [])'), 'D-4 flush 使用快照排除');
  ok(sh.includes('isTestOrchestrationCommand(args.command)') && (sh.match(/isTestOrchestrationCommand\(args\.command\)/g) ?? []).length === 2,
    'D-5 shell.ts 两处命令入口均判测试编排');
  eq((sh.match(/preExistingUntracked \}/g) ?? []).length, 2, 'D-6 shell.ts 两处 enqueue 均传 preExistingUntracked');
  eq((sh.match(/snapshotUntrackedFiles\(workingDir\)/g) ?? []).length, 2, 'D-7 shell.ts 两处在命令启动前取快照');
  ok(/const skipWriteAttribution = isTestOrchestrationCommand\(args\.command\);[\s\S]{0,200}?const writeBaselineMs = Date\.now\(\);/.test(sh),
    'D-8 快照在 writeBaselineMs（命令启动）之前取');
  ok(/if \(!skipWriteAttribution\) \{\s*commandWriteQueue\.enqueue\(/.test(sh), 'D-9 测试编排命令跳过 enqueue');
}

async function main(): Promise<void> {
  sectionA();
  await sectionB();
  sectionC();
  sectionD();
  console.log('\n【Z】build pins');
  checkBuildPins((cond, label, detail) => ok(cond, label, detail));
  console.log(`\n结果：${pass} 通过 / ${fail} 失败`);
  if (fail > 0) process.exit(1);
}

void main();
