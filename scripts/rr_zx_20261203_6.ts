/**
 * zx_20261203_6 「实·度·鉴」受控回归。
 *
 * 分组（与方案 §4 批次一一对应）：
 *   S1 实：命令窗口补登记以 git 真源过滤（内容未变的重写文件不登记为成果）
 *   S2 度：单文件只读豁免判据修正（引号内 `|` / 带值选项）+ code 探索配额上限 30→40
 *   S3 鉴：高熵密钥规则对结构化串（CSV/模板）收窄
 *
 * 纪律（承 CLAUDE.md 与 auto-memory）：
 *   · 直引生产实现；被删/改名即编译期失败。
 *   · 两只标本：误报 1→0 与真凭据仍命中；过滤命中与不命中都断言。
 *   · 夹具按生产初始化顺序；true 情形必须有"值从 0 变 N"的正面断言。
 *   · 断言文案不含失败字形；build 钉由 `checkBuildPins` 派生核对。
 */
import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';
import { execFileSync } from 'node:child_process';
import { checkBuildPins, buildNotOlderThan } from './lib/rr-pins.js';
import { isExplicitSingleFileRead, countsTowardToolQuota } from '../apps/worker-ant-desktop/src/main/core/exec-strategy.js';
import { resolveExplorationQuota } from '../apps/worker-ant-desktop/src/main/core/step-budget.js';
import { scanForSecrets } from '../apps/worker-ant-desktop/src/main/core/secret-scan.js';
import { CommandWriteQueue, shouldRegisterCommandWrite } from '../apps/worker-ant-desktop/src/main/core/command-write-queue.js';
import { collectRepoChangeFilter } from '../apps/worker-ant-desktop/src/main/core/working-tree.js';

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
const A = 'apps/worker-ant-desktop';
const SELF = path.basename(__filename).replace(/\.ts$/, '');
const tmpRoot = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'rr-zx-20261203-6-')));

function git(dir: string, args: string[]): void {
  execFileSync('git', ['-C', dir, ...args], { stdio: ['ignore', 'pipe', 'ignore'] });
}

// ── S1 实：git 真源过滤 ──────────────────────────────────────────────────────
async function sectionS1(): Promise<void> {
  console.log('\n【S1】命令窗口补登记以 git 真源过滤');

  // S1-1 纯判据：手搭 filter（已查询未截断的仓只认真改动；截断/仓外回退 true）
  const repo = path.join(tmpRoot, 'pure-repo');
  const filter = {
    repos: [{
      root: repo,
      queried: true,
      truncated: false,
      paths: new Set([path.join(repo, 'src', 'A.java')]),
    }],
  };
  eq(shouldRegisterCommandWrite(path.join(repo, 'src', 'A.java'), filter), true, 'S1-1a 真改动 ⇒ 登记');
  eq(shouldRegisterCommandWrite(path.join(repo, 'src', 'B.java'), filter), false, 'S1-1b 仅 mtime 变、内容未变 ⇒ 不登记');
  eq(shouldRegisterCommandWrite(path.join(tmpRoot, 'outside', 'x.py'), filter), true, 'S1-1c 仓外路径 ⇒ 回退 mtime 登记');
  eq(shouldRegisterCommandWrite(path.join(repo, 'src', 'B.java'), null), true, 'S1-1d 无 git 真源 ⇒ 回退 mtime 登记');
  const truncated = { repos: [{ root: repo, queried: true, truncated: true, paths: new Set<string>() }] };
  eq(shouldRegisterCommandWrite(path.join(repo, 'src', 'B.java'), truncated), true, 'S1-1e 截断仓 ⇒ 不敢过滤，登记');
  const unqueried = { repos: [{ root: repo, queried: false, truncated: false, paths: new Set<string>() }] };
  eq(shouldRegisterCommandWrite(path.join(repo, 'src', 'B.java'), unqueried), true, 'S1-1f 查询失败仓 ⇒ 不敢过滤，登记');
  const cleanRepo = { repos: [{ root: repo, queried: true, truncated: false, paths: new Set<string>() }] };
  eq(shouldRegisterCommandWrite(path.join(repo, 'src', 'B.java'), cleanRepo), false, 'S1-1g 干净仓（无改动）⇒ 内容未变不登记');

  // S1-2 真仓：A 改内容 / C 只 touch（内容不变）/ D 新未跟踪
  const gitDir = path.join(tmpRoot, 'real-repo');
  fs.mkdirSync(gitDir, { recursive: true });
  git(gitDir, ['init', '-q']);
  const commit = () => git(gitDir, ['-c', 'user.name=RR', '-c', 'user.email=rr@example.com', 'commit', '-q', '-m', 'init']);
  fs.writeFileSync(path.join(gitDir, 'A.java'), 'class A { int v = 1; }\n');
  fs.writeFileSync(path.join(gitDir, 'C.java'), 'class C { int v = 1; }\n');
  git(gitDir, ['add', '-A']);
  commit();
  fs.writeFileSync(path.join(gitDir, 'A.java'), 'class A { int v = 2; }\n'); // 内容真变
  const now = new Date();
  fs.utimesSync(path.join(gitDir, 'C.java'), now, now); // 只动 mtime，内容不变
  fs.writeFileSync(path.join(gitDir, 'D.java'), 'class D { int v = 1; }\n'); // 未跟踪

  const collected = collectRepoChangeFilter(gitDir);
  ok(collected !== null, 'S1-2a 真仓有改动 ⇒ 采到过滤器');
  const paths = collected?.repos[0]?.paths ?? new Set<string>();
  eq(paths.has(path.join(gitDir, 'A.java')), true, 'S1-2b 内容真变的 A 在改动集');
  eq(paths.has(path.join(gitDir, 'D.java')), true, 'S1-2c 新未跟踪的 D 在改动集');
  eq(paths.has(path.join(gitDir, 'C.java')), false, 'S1-2d 只 touch 的 C 不在改动集');

  // S1-2e 干净仓：提交后不再改动，仍须采集（否则"除 codegen 外全干净"的仓会漏过滤）
  const cleanDir = path.join(tmpRoot, 'clean-repo');
  fs.mkdirSync(cleanDir, { recursive: true });
  git(cleanDir, ['init', '-q']);
  fs.writeFileSync(path.join(cleanDir, 'E.java'), 'class E { }\n');
  git(cleanDir, ['add', '-A']);
  git(cleanDir, ['-c', 'user.name=RR', '-c', 'user.email=rr@example.com', 'commit', '-q', '-m', 'init']);
  const cleanFilter = collectRepoChangeFilter(cleanDir);
  ok(cleanFilter !== null && cleanFilter.repos[0]?.queried === true, 'S1-2e 干净仓仍被采集（queried=true）');
  eq(shouldRegisterCommandWrite(path.join(cleanDir, 'E.java'), cleanFilter), false, 'S1-2f 干净仓内未变文件 ⇒ 不登记');

  // S1-3 真队列：mtime 命中的 A/C/D/outside 经 filter ⇒ 只登记 A/D/outside
  const q = new CommandWriteQueue();
  const outside = path.join(tmpRoot, 'not-a-repo', 'outside.py');
  fs.mkdirSync(path.dirname(outside), { recursive: true });
  fs.writeFileSync(outside, 'x = 1\n');
  q.enqueue({ projectId: 'P', taskId: 'T', workingDir: gitDir, sinceMs: 0, via: 'execute_command' });
  const scan = {
    truncatedScan: false,
    files: [
      { abs: path.join(gitDir, 'A.java'), mtimeMs: 1 },
      { abs: path.join(gitDir, 'C.java'), mtimeMs: 1 },
      { abs: path.join(gitDir, 'D.java'), mtimeMs: 1 },
      { abs: outside, mtimeMs: 1 },
    ],
  };
  const registered: string[] = [];
  const res = await q.flush({
    limit: 200,
    scan: scan as never,
    repoChanged: (win) => collectRepoChangeFilter(win.workingDir),
    register: (abs) => { registered.push(abs); },
  });
  const names = registered.map((p) => path.basename(p)).sort();
  eq(names, ['A.java', 'D.java', 'outside.py'], 'S1-3a 队列只登记真改动/仓外，剔除只 touch 的 C');
  eq(res?.registered, 3, 'S1-3b 登记计数 = 3（0→3 正面）');

  // S1-4 静态接线：flush 生产入口注入 repoChanged；queue 用 shouldRegisterCommandWrite
  const execSrc = fs.readFileSync(path.join(root, A, 'src/main/core/agent-executor.ts'), 'utf-8');
  ok(execSrc.includes('collectRepoChangeFilter') && execSrc.includes('repoChanged'), 'S1-4a 生产入口注入 git 过滤器');
  const qSrc = fs.readFileSync(path.join(root, A, 'src/main/core/command-write-queue.ts'), 'utf-8');
  ok(qSrc.includes('shouldRegisterCommandWrite') && qSrc.includes('o.repoChanged'), 'S1-4b 队列消费过滤器');
}

// ── S2 度：单文件豁免判据 + 配额上限 ─────────────────────────────────────────
function sectionS2(): void {
  console.log('\n【S2】单文件只读豁免判据与探索配额上限');
  const yes = (cmd: string) => isExplicitSingleFileRead({ command: cmd });
  const count = (cmd: string) => countsTowardToolQuota('bash', { command: cmd }, { fileReadsExempt: true });

  // S2-A 判据修正
  ok(yes('grep -n "a\\|b" backend/X.java'), 'S2-A1 引号内 | 是模式不是管道 ⇒ 单文件');
  ok(yes('grep -n "/x:" -A 120 backend/contract.yaml'), 'S2-A2 -A 120 的值不是操作数 ⇒ 单文件');
  ok(yes('grep -e "foo|bar" backend/X.java'), 'S2-A3 -e 模式选项 ⇒ 单文件');
  ok(yes('head -n 50 backend/X.ts'), 'S2-A4 head -n 50 ⇒ 单文件');
  ok(yes('tail -n 20 backend/X.ts'), 'S2-A5 tail -n 20 ⇒ 单文件（旧断言保持）');
  ok(yes('wc -l -c plans/x.md'), 'S2-A6 wc -l -c ⇒ 单文件（旧断言保持）');
  ok(!yes('stat -f %z plans/x.md'), 'S2-A7 stat -f 带格式参数 ⇒ 保守不算（旧断言保持）');
  ok(!yes('grep "a|b" backend/X.java | wc -l'), 'S2-A8 引号外真管道 ⇒ 不算');
  ok(!yes('grep -h "Tests run" r1.txt r2.txt'), 'S2-A9 多文件 grep ⇒ 不算');
  ok(!yes('ls d1 d2'), 'S2-A10 多目录 ls ⇒ 不算');
  ok(!yes('grep -r foo .'), 'S2-A11 递归 grep ⇒ 不算');
  ok(!yes('cat a b'), 'S2-A12 多文件 cat ⇒ 不算');
  eq(count('grep -n "a\\|b" backend/X.java'), false, 'S2-A13 配额尺与豁免尺同判（单文件不计配额）');
  eq(count('grep -r foo .'), true, 'S2-A14 递归 grep 仍计配额');

  // S2-B 配额上限 30→40（小步数/其它原型逐值不变）
  eq(resolveExplorationQuota(130, 'code'), { soft: 12, hard: 48 }, 'S2-B1 code 130 步 ⇒ hard 48（B6 改钉；原 40）');
  eq(resolveExplorationQuota(60, 'code').hard, 30, 'S2-B2 code 60 步 ⇒ 仍 30（比例未到上限）');
  eq(resolveExplorationQuota(10, 'conversation'), { soft: 4, hard: 6 }, 'S2-B3 conversation 逐值不变');
  eq(resolveExplorationQuota(80, 'code').hard, 40, 'S2-B4 code 80 步 ⇒ 封顶 40');
  const stepSrc = fs.readFileSync(path.join(root, A, 'src/main/core/step-budget.ts'), 'utf-8');
  ok(/code:\s*48/.test(stepSrc) && /configuration:\s*30/.test(stepSrc), 'S2-B5 code 硬线 48（B6 改钉），configuration 维持 30');
}

// ── S3 鉴：高熵规则对结构化串收窄 ───────────────────────────────────────────
function sectionS3(): void {
  console.log('\n【S3】高熵密钥规则对结构化串收窄');
  const hasHighEntropy = (text: string) => scanForSecrets(text).some((h) => h.kind === 'high_entropy');

  // 真标本（怡寿里 S6 测试）：CSV 模板串曾误报 high_entropy
  const csvLine = '        String csv = "withdrawNo,feeAmount,paidAmount\\nW20261201001,1.00,99.00\\n";';
  eq(hasHighEntropy(csvLine), false, 'S3-1 CSV 模板串不再误报 high_entropy（1→0）');

  // 两只正标本：真高熵仍命中；真凭据规则不受影响
  const genuine = 'token = "Ab3$xY9kLm2Qp7Rt5Vw8Nz4Cp6";';
  eq(hasHighEntropy(genuine), true, 'S3-2 真高熵串仍按 high_entropy 命中（不是一刀切关掉）');
  const skLine = 'const k = "sk-abcdefghijklmnopqrstuvwxyz123456";';
  ok(scanForSecrets(skLine).some((h) => h.kind === 'cloud_key'), 'S3-3 云密钥规则照常命中');
  const pwdLine = 'password: "Sup3rS3cret!"';
  ok(scanForSecrets(pwdLine).some((h) => h.kind === 'password_key'), 'S3-4 口令规则照常命中');

  const src = fs.readFileSync(path.join(root, A, 'src/main/core/secret-scan.ts'), 'utf-8');
  ok(src.includes('looksStructuredToken') && src.includes('ESCAPE_SEQ_RE'), 'S3-5 结构化排除判据在册');
}

async function main(): Promise<void> {
  await sectionS1();
  sectionS2();
  sectionS3();

  // ── build 钉与源码形状 ─────────────────────────────────────────────────────
  {
    checkBuildPins(ok, { distDir: path.join(root, A, 'dist') });
    const src = fs.readFileSync(path.join(root, A, 'src/main/core/agent-executor.ts'), 'utf-8');
    const m = /build:\s*'(zx_\d{8}(?:_\d+)?)'/.exec(src);
    const tag = m?.[1] ?? '';
    ok(buildNotOlderThan(tag, SELF.replace(/^rr_/, '')), 'build 不早于本套件轮次', `${tag} vs ${SELF}`);
    ok(fs.existsSync(path.join(root, 'plans/improve', `${SELF.replace(/^rr_/, '')}.md`)), '本轮方案文件在场');
  }

  fs.rmSync(tmpRoot, { recursive: true, force: true });
  console.log(`\n${pass} passed, ${fail} failed`);
  if (fail > 0) process.exitCode = 1;
}

main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
