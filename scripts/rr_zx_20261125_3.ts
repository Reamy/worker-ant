/**
 * zx_20261125_3「闸·陈·卷·限·验」受控复跑。
 *
 * 分组（按方案 §5；本文件先落批0骨架，其余组随批次追加）：
 *   A「闸」git add+commit 组合绕过 / 高熵路径误报
 *   B「陈」引擎陈旧可见性
 *   C「卷」大文档结构校验
 *   D「验」总量断言可机检性
 *   E「限」单文件读探索配额
 *   F「钉」build 轮次与方案/脚本在册
 *
 * 纪律：直引生产函数；两侧标本同试；断言文案不含失败字形；不写「只为下一轮」的字面量。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { checkBuildPins } from './lib/rr-pins.js';
import { readSettingsSource } from './lib/settings-src.js';
import { hasGitAddBeforeCommitOrPush, scanForSecrets, secretGateForCommand } from '../apps/worker-ant-desktop/src/main/core/secret-scan.js';
import { isProcessOlderThanFiles, parseBuildTagFromSource, readEngineBuildInfo } from '../apps/worker-ant-desktop/src/main/core/engine-build-info.js';
import { checkLargeDocument } from '../apps/worker-ant-desktop/src/main/core/large-doc-check.js';
import { validateOutput } from '../apps/worker-ant-desktop/src/main/core/output-validator.js';
import { acceptancePreflight, classifyVagueQuantifiers } from '../apps/worker-ant-desktop/src/main/core/acceptance-preflight.js';
import { countsTowardToolQuota, isExplicitSingleFileRead } from '../apps/worker-ant-desktop/src/main/core/exec-strategy.js';

import { installTaskDetailSourceRedirect } from './lib/task-detail-src.js';
installTaskDetailSourceRedirect();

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

const root = path.join(__dirname, '..');
const SELF = path.basename(__filename).replace(/\.ts$/, '');

function sectionBaseline(): void {
  console.log('\n【基】批0 基线 JSON 可复核');
  const p = path.join(root, 'data/baseline_zx_20261125_3.json');
  ok(fs.existsSync(p), '基线 JSON 在册', p);
  if (!fs.existsSync(p)) return;
  const b = JSON.parse(fs.readFileSync(p, 'utf-8')) as Record<string, unknown>;
  const bypass = b.secretGateBypass as { blockedCommit?: unknown; bypassCommit?: unknown } | undefined;
  eq(bypass?.bypassCommit, '63869998', '基线记录密钥闸绕过提交 63869998');
  const stale = b.staleEngine as { taskBuilds?: { '6ed1e6f5'?: unknown } } | undefined;
  ok(/^zx_\d{8}(?:_\d+)?$/.test(String(stale?.taskBuilds?.['6ed1e6f5'] ?? '')), '基线记录旧引擎构建（轮次形状，不写死值）');
  eq((b.largeDocument as { status?: unknown } | undefined)?.status, 'unknown', '基线记录大文档 unknown');
  eq((b.explorationDenials as { '6ed1e6f5'?: unknown } | undefined)?.['6ed1e6f5'], 17, '基线记录 17 次探索拒绝');
  eq((b.finalFullTest as { failures?: unknown } | undefined)?.failures, 4, '基线全量 Failures=4');
  eq((b.finalFullTest as { errors?: unknown } | undefined)?.errors, 1106, '基线全量 Errors=1106');
}

function sectionA(): void {
  console.log('\n【A】密钥闸组合命令与路径误报');

  ok(hasGitAddBeforeCommitOrPush('git add a.txt && git commit -m x'), 'A1 add+commit 组合命中');
  ok(hasGitAddBeforeCommitOrPush('git -C backend add a.txt && git -C backend commit -m x'), 'A2 git -C add+commit 组合命中');
  ok(hasGitAddBeforeCommitOrPush('git add a.txt && git push origin main'), 'A3 add+push 组合命中');
  ok(!hasGitAddBeforeCommitOrPush('git add a.txt'), 'A4 单独 add 不命中');
  ok(!hasGitAddBeforeCommitOrPush('git commit -m x && git add a.txt'), 'A5 add 在 commit 之后不命中（不构成绕过）');

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rr3-a-'));
  const fake = ['aB3!xY9@kL2#', 'mN4$pQ7rStU6'].join('');
  execFileSync('git', ['init', '-q'], { cwd: dir });
  execFileSync('git', ['config', 'user.email', 'rr@example.com'], { cwd: dir });
  execFileSync('git', ['config', 'user.name', 'RR'], { cwd: dir });

  fs.writeFileSync(path.join(dir, 'secret.py'), `KEY = ${JSON.stringify(fake)}\n`, 'utf-8');
  const combo = secretGateForCommand('git add secret.py && git commit -m x', dir);
  ok(combo.blocked && combo.payload?.deny_kind === 'secret_in_commit', 'A6 add+commit 组合被拒（执行前暂存区为空也拒）');

  execFileSync('git', ['add', 'secret.py'], { cwd: dir });
  const staged = secretGateForCommand('git commit -m x', dir);
  ok(staged.blocked, 'A7 已暂存 secret 后 commit 被拒（分两次仍能拦住）');

  fs.writeFileSync(path.join(dir, 'dirty.py'), `KEY = ${JSON.stringify(fake)}\n`, 'utf-8');
  const unstaged = secretGateForCommand('git commit -am x', dir);
  ok(unstaged.blocked, 'A8 git commit -am 仍扫 unstaged 并拦住');

  execFileSync('git', ['reset', '-q'], { cwd: dir });
  fs.writeFileSync(path.join(dir, 'clean.py'), 'print("hello")\n', 'utf-8');
  execFileSync('git', ['add', 'clean.py'], { cwd: dir });
  const clean = secretGateForCommand('git commit -m clean', dir);
  ok(!clean.blocked, 'A9 干净暂存提交放行');
  fs.rmSync(dir, { recursive: true, force: true });

  const jdk = '/Library/Java/JavaVirtualMachines/temurin-17.jdk/Contents/Home';
  eq(scanForSecrets(`JAVA_HOME = ${JSON.stringify(jdk)}`).filter((h) => h.kind === 'high_entropy'), [], 'A10 JDK 路径不再高熵误报');
  const realHigh = ['aB3!xY9@kL2#', 'mN4$pQ7rStU6'].join('');
  ok(scanForSecrets(JSON.stringify(realHigh)).some((h) => h.kind === 'high_entropy'), 'A11 真高熵 token 仍命中');

  const src = fs.readFileSync(path.join(root, 'apps/worker-ant-desktop/src/main/core/secret-scan.ts'), 'utf-8');
  ok(src.includes('hasGitAddBeforeCommitOrPush') && src.includes('PATH_LIKE_RE'), 'A12 闸/路径规则接线在册');
}
function sectionB(): void {
  console.log('\n【B】引擎陈旧可见性');

  ok(!isProcessOlderThanFiles(1000, [500, 800], 0), 'B1 文件早于进程启动 => 不陈旧');
  ok(isProcessOlderThanFiles(1000, [500, 3000], 0), 'B2 文件晚于进程启动 => 陈旧');
  ok(!isProcessOlderThanFiles(1000, [2500], 2000), 'B3 宽限期内的 mtime 不算陈旧');
  const selfTag = SELF.replace(/^rr_/, '');
  eq(parseBuildTagFromSource(`build: '${selfTag}'`), selfTag, 'B4 从源码派生 build 值（由载体派生）');
  eq(parseBuildTagFromSource('no build here'), null, 'B5 无 build 值 => null');

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rr3-b-'));
  const srcRel = 'apps/worker-ant-desktop/src/main/core/agent-executor.ts';
  const distRel = 'apps/worker-ant-desktop/dist/main/index.js';
  try {
    fs.mkdirSync(path.dirname(path.join(dir, srcRel)), { recursive: true });
    fs.mkdirSync(path.dirname(path.join(dir, distRel)), { recursive: true });
    const fakeTag = 'zx_' + '20990101';
    fs.writeFileSync(path.join(dir, srcRel), "build: '" + fakeTag + "'\n", 'utf-8');
    fs.writeFileSync(path.join(dir, distRel), '// dist\n', 'utf-8');
    fs.utimesSync(path.join(dir, srcRel), 3, 3);
    fs.utimesSync(path.join(dir, distRel), 4, 4);
    const stale = readEngineBuildInfo({ repoRoot: dir, processStartedAtMs: 1000 });
    eq([stale.stale, stale.sourceBuild, stale.sourceAvailable], [true, 'zx_20990101', true], 'B6 源码晚于进程 => stale + build 值');
    const fresh = readEngineBuildInfo({ repoRoot: dir, processStartedAtMs: 10_000 });
    eq([fresh.stale, fresh.reason], [false, '源码/产物均不晚于进程启动'], 'B7 进程晚于源码 => 不陈旧');
    const packed = readEngineBuildInfo({ repoRoot: null, processStartedAtMs: 1000 });
    eq([packed.stale, packed.sourceAvailable, packed.sourceBuild], [false, false, null], 'B8 打包/无源码 => 不判定、不谎报');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }

  const admin = fs.readFileSync(path.join(root, 'apps/worker-ant-desktop/src/main/ipc/admin.ipc.ts'), 'utf-8');
  ok(admin.includes("ipcMain.handle('engine:buildInfo'") && admin.includes('readEngineBuildInfo'), 'B9 IPC engine:buildInfo 在册');
  const ipc = fs.readFileSync(path.join(root, 'apps/worker-ant-desktop/renderer/src/lib/ipc.ts'), 'utf-8');
  ok(ipc.includes("engine:buildInfo") && ipc.includes('EngineBuildInfo'), 'B10 renderer API 在册');
  const layout = fs.readFileSync(path.join(root, 'apps/worker-ant-desktop/renderer/src/components/AppLayout.tsx'), 'utf-8');
  ok(layout.includes('buildInfo?.stale') && layout.includes('请重启桌面'), 'B11 全局陈旧横幅在册');
  const task = fs.readFileSync(path.join(root, 'apps/worker-ant-desktop/renderer/src/pages/TaskDetailPage.tsx'), 'utf-8');
  ok(task.includes('staleRunBuild') && task.includes('引擎 {runBuild}'), 'B12 任务详情显示运行构建/旧引擎 chip');
}
async function sectionC(): Promise<void> {
  console.log('\n【C】大文档结构校验');

  const body = '内容'.repeat(10_000);
  const good = `# 方案\n\n## A\n${body}\n\n## B\n${body}\n\n## C\n${body}\n\n结论：结构完整。`;
  const goodCheck = checkLargeDocument(good);
  ok(goodCheck.sufficient && goodCheck.headings >= 3 && goodCheck.sections >= 3, 'C1 结构完整大文档通过', JSON.stringify(goodCheck));
  const prose = checkLargeDocument(body);
  ok(!prose.sufficient && prose.issues.some((i) => i.includes('标题')), 'C2 纯散文无标题不通过');
  const empty = checkLargeDocument(`# T\n\n## A\n\n## B\n${body}\n\n## C\n${body}\n\n结论：有结论。`);
  ok(!empty.sufficient && empty.issues.some((i) => i.includes('只有标题')), 'C3 空标题段不通过');
  const todo = checkLargeDocument(`${good}\nTODO 待补`);
  ok(!todo.sufficient && todo.issues.some((i) => i.includes('占位符')), 'C4 占位符不通过');

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rr3-c-'));
  try {
    const p1 = path.join(dir, 'large-good.md');
    fs.writeFileSync(p1, good, 'utf-8');
    const fakeAns = { getOptimalModel: async () => ({ url: 'http://127.0.0.1:1', api_key: 'k', model_name: 'm' }) } as never;
    const r1 = await validateOutput(fakeAns, p1, 'document');
    eq([r1.status, r1.sufficient], ['ok', true], 'C5 大文档结构通过 => status ok');
    ok(String(r1.reason ?? '').includes('未逐段 LLM'), 'C6 通过时明写“未逐段 LLM”');

    const p2 = path.join(dir, 'large-empty.md');
    fs.writeFileSync(p2, `# T\n\n## A\n\n## B\n${body}\n\n## C\n${body}\n\n结论：有结论。`, 'utf-8');
    const r2 = await validateOutput(fakeAns, p2, 'document');
    eq([r2.status, r2.sufficient], ['insufficient', false], 'C7 大文档空段 => insufficient');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }

  const src = fs.readFileSync(path.join(root, 'apps/worker-ant-desktop/src/main/core/output-validator.ts'), 'utf-8');
  ok(src.includes('checkLargeDocument(content)') && src.includes('LARGE_DOC_SKIP_CHARS'), 'C8 大文档分支接线在册');
  ok(src.includes('confidence: llm.confidence ??'), 'C9 结构校验置信度可下探（0.6），不冒充 LLM 0.85');
}
function sectionD(): void {
  console.log('\n【D】总量断言可机检性');

  const real = '方案中所有任务项均含完成标记';
  ok(classifyVagueQuantifiers(real).vague, 'D1 真标本“所有…均含完成标记”命中');
  ok(!classifyVagueQuantifiers("grep -c '✅' 方案.md = 28").vague, 'D2 带命令/计数不命中');
  ok(!classifyVagueQuantifiers('编译通过').vague, 'D3 普通判据不命中');
  const p = acceptancePreflight({ acceptance: real, facts: null });
  eq([p.level, p.kind], ['warn', 'vague'], 'D4 总量断言无事实也 warn（vague）');
  ok(p.reason.includes('可执行命令') && p.reason.includes('期望计数'), 'D5 提示指到命令与计数');
  const concrete = acceptancePreflight({ acceptance: "grep -c '✅' 方案.md = 28", facts: null });
  eq([concrete.level, concrete.kind], ['none', undefined], 'D6 具体计数判据不误报');
  eq(real, '方案中所有任务项均含完成标记', 'D7 预检不改验收原文');

  const pre = fs.readFileSync(path.join(root, 'apps/worker-ant-desktop/src/main/core/acceptance-preflight.ts'), 'utf-8');
  ok(pre.includes('classifyVagueQuantifiers') && pre.includes("kind: 'vague'"), 'D8 纯函数/类别在册');
  const dec = fs.readFileSync(path.join(root, 'apps/worker-ant-desktop/src/main/core/task-decompose.ts'), 'utf-8');
  ok(dec.includes('总量断言') && dec.includes('可执行命令与期望计数'), 'D9 拆解提示词硬规则在册');
}
function sectionE(): void {
  console.log('\n【E】单文件读探索配额');
  const yes = (cmd: string) => isExplicitSingleFileRead({ command: cmd });
  const count = (cmd: string, exempt = true) => countsTowardToolQuota('bash', { command: cmd }, { fileReadsExempt: exempt });

  ok(yes('head -40 src/A.java'), 'E1 head 单文件命中');
  ok(yes('cat .env'), 'E2 cat 点文件命中');
  ok(yes('grep foo src/A.java'), 'E3 grep 单文件命中');
  ok(yes('wc -l src/A.java'), 'E4 wc 单文件命中');
  ok(yes('tail -n 20 src/A.java'), 'E5 tail -n 单文件命中');
  ok(!yes('grep -r foo .'), 'E6 grep -r 不命中');
  ok(!yes('ls src'), 'E7 ls 不命中');
  ok(!yes('cat a b'), 'E8 多文件不命中');
  ok(!yes('cat Makefile'), 'E9 无扩展名文件保守不豁免');
  ok(!yes('head -40 src/A.java | tail'), 'E10 管道不命中');

  eq(count('head -40 src/A.java'), false, 'E11 豁免开：单文件不计配额');
  eq(count('grep -r foo .'), true, 'E12 豁免开：grep -r 仍计');
  eq(count('ls src'), true, 'E13 豁免开：ls 仍计');
  eq(count('cat a b'), true, 'E14 豁免开：多文件仍计');
  eq(count('head -40 src/A.java', false), true, 'E15 开关关：回旧行为（仍计）');

  const src = fs.readFileSync(path.join(root, 'apps/worker-ant-desktop/src/main/core/exec-strategy.ts'), 'utf-8');
  ok(src.includes('isExplicitSingleFileRead') && src.includes('fileReadsExempt'), 'E16 纯函数/配额参数在册');
  const step = fs.readFileSync(path.join(root, 'apps/worker-ant-desktop/src/main/core/exec-step.ts'), 'utf-8');
  ok(step.includes("engine.explore_quota_file_reads"), 'E17 调用点读开关');
  const bool = fs.readFileSync(path.join(root, 'apps/worker-ant-desktop/src/main/core/settings-bool.ts'), 'utf-8');
  ok(bool.includes('engine.explore_quota_file_reads'), 'E18 白名单在册');
  const settings = readSettingsSource(root);
  ok(settings.includes('engine.explore_quota_file_reads'), 'E19 设置页中文名在册');
}

function sectionF(): void {
  console.log('\n【F】build 轮次与方案/脚本在册');
  const distDir = path.join(root, 'apps/worker-ant-desktop/dist');
  checkBuildPins(ok, fs.existsSync(distDir) ? { distDir } : {});
}

async function main(): Promise<void> {
  console.log(`\n=== ${SELF} 受控复跑开始 ===`);
  sectionBaseline();
  sectionA();
  sectionB();
  await sectionC();
  sectionD();
  sectionE();
  sectionF();
  console.log(`\n=== ${SELF} 受控复跑结束 ===`);
  console.log(`通过: ${pass}  失败: ${fail}${fail + pass === 0 ? '  （0 断言）' : ''}`);
  console.log(`结果: pass=${pass} fail=${fail}`);
  if (fail > 0) process.exit(1);
}

main();
