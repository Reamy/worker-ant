/**
 * zx_20261202_2 受控复跑 —— 「判据以题意为准 · 门禁真接线」。
 *
 * 命名说明：`scripts/rr_zx_20261202_2.ts` 已被 `zx_20261130_2 S5` 占用（其头注释可证），
 *   本轮套件顺延为 `rr_zx_20261202_3.ts`；方案文件名仍按轮次为 `zx_20261202_2.md`。二者不一致是**已登记的例外**。
 *
 * 触发来源：`zx_20261202_1`（任务 9b2e78d0）的执行账复盘。本轮 S1 只修两件：
 *   O1 方案里程碑误判：`isVerificationTask` 扫整段"标题+描述"，描述里的"复核/检查/审计"
 *      把规划任务判成核验类 ⇒ 方案里程碑不登记。
 *   O2 提交门禁恒降级：`control-finalize` 读 `ctx.archetype`（该字段不存在）⇒ hasShell 恒 false
 *      ⇒ `gitGateVerdict` 永远 warn，block 分支在生产里进不去。
 *
 * 纪律（承 CLAUDE.md 与 auto-memory）：
 *   · 直引**生产函数 / 真实现**（被删/改名即编译期失败）。
 *   · 两侧标本同试：正标本（规划标题 + 含核验词的描述 ⇒ 仍登记）、负标本（核验标题 ⇒ 不登记）。
 *   · 旧语义不得破：`milestoneSubjectVerdict` 的 2 参调用保持原行为（存量 rr_zx_20260915 依赖）。
 *   · 接线级判据：不只测纯函数，还钉 control-finalize 的那一跳（承 feedback_equivalence_needs_wiring_criterion）。
 *   · 断言文案不含失败字形（`pnpm rr:all` 汇总器按字形计数）。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { checkBuildPins } from './lib/rr-pins.js';
import * as acct from '../apps/worker-ant-desktop/src/main/core/task-accounting.js';
import * as arch from '../apps/worker-ant-desktop/src/main/core/task-archetype.js';
import * as ledger from '../apps/worker-ant-desktop/src/main/core/task-file-ledger.js';
import * as sb from '../apps/worker-ant-desktop/src/main/core/step-budget.js';
import * as dl from '../apps/worker-ant-desktop/src/main/core/deliverable-lifecycle.js';
import * as dc from '../apps/worker-ant-desktop/src/main/core/db-compat.js';
import { DatabaseSync } from 'node:sqlite';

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
const tmpdir = fs.mkdtempSync(path.join(os.tmpdir(), 'rr-zx-20261202-2-'));

// 新函数经命名空间取用：尚未实现 ⇒ 断言干净失败，而不是整包 import 崩掉（TDD 的 RED 要可读）。
const resolveTaskIntent = (acct as unknown as Record<string, unknown>).resolveTaskIntent as
  ((title?: string | null, description?: string | null) => { isPlanDoc: boolean; isVerification: boolean }) | undefined;
const milestoneSubjectVerdictForTask = (acct as unknown as Record<string, unknown>).milestoneSubjectVerdictForTask as
  ((title?: string | null, description?: string | null, archetype?: string | null) => { ok: boolean; reason?: string }) | undefined;
const milestoneSubjectVerdict = acct.milestoneSubjectVerdict as unknown as
  (text: string | null | undefined, archetype?: string | null, opts?: { title?: string | null; description?: string | null }) => { ok: boolean; reason?: string };
const resolveCommitGateHasShell = (arch as unknown as Record<string, unknown>).resolveCommitGateHasShell as
  ((archetype?: string | null) => boolean) | undefined;
const gitGateVerdict = ledger.gitGateVerdict;

// ── 真标本：真实标题 + 真实描述里的核验类字样（来自 zx_20261202_1 任务 9b2e78d0 的 description） ──
const REAL_TITLE = '20261202新一轮方案规划';
const REAL_DESC_SNIPPET = [
  '用户通过微信/钉钉/飞书/企微/QQ 发自然语言任务时，必须指定项目或角色。',
  '复核岗工蚁或验证子代理校验产出；执行前检查权限；所有任务写入事件溯源，满足审计留痕。',
].join(' ');

function groupO1(): void {
  ok(typeof resolveTaskIntent === 'function', 'O1-0 resolveTaskIntent 已导出（题意入口单一真源）');
  ok(typeof milestoneSubjectVerdictForTask === 'function', 'O1-1 milestoneSubjectVerdictForTask 已导出（标题优先的收口入口）');

  // 正标本：规划标题 + 含"复核/检查/审计"的描述 ⇒ 仍可作里程碑主体。
  if (milestoneSubjectVerdictForTask) {
    const v = milestoneSubjectVerdictForTask(REAL_TITLE, REAL_DESC_SNIPPET, 'code');
    ok(v.ok, 'O1-2 规划标题 + 描述含核验词 ⇒ 仍判为方案里程碑主体（本轮真标本）', `ok=${v.ok} reason=${v.reason ?? ''}`);
  }

  // 负标本：核验标题 ⇒ 仍不登记（原初衷不放松）。
  if (milestoneSubjectVerdictForTask) {
    const v = milestoneSubjectVerdictForTask('复核方案文档', '', 'code');
    ok(!v.ok && String(v.reason ?? '').includes('核验类'), 'O1-3 核验标题 ⇒ 仍判核验类、不登记（负标本）', `ok=${v.ok} reason=${v.reason ?? ''}`);
  }

  // 旧 2 参语义不得破：存量 rr_zx_20260915 依赖「同时命中两套词 ⇒ 核验优先」。
  const legacy = milestoneSubjectVerdict('20260914 规划方案实施结果核验', 'code');
  ok(!legacy.ok && String(legacy.reason ?? '').includes('核验类'), 'O1-4 2 参旧调用：标题同含核验+规划 ⇒ 仍核验优先（存量不回归）', `ok=${legacy.ok}`);

  if (resolveTaskIntent) {
    eq(resolveTaskIntent(REAL_TITLE, REAL_DESC_SNIPPET), { isPlanDoc: true, isVerification: false },
      'O1-5 题意入口：规划标题压过描述里的核验词');
    eq(resolveTaskIntent('复核方案文档', ''), { isPlanDoc: false, isVerification: true },
      'O1-6 题意入口：核验标题仍判核验');
    eq(resolveTaskIntent('随手记一则', ''), { isPlanDoc: false, isVerification: false },
      'O1-7 题意入口：标题两样都不命中 ⇒ 均否');
  }

  // 接线：收口两处都必须走新入口（不只测纯函数）。
  const cfSrc = fs.readFileSync(path.join(root, A, 'src/main/core/tools/control-finalize.ts'), 'utf-8');
  ok(cfSrc.includes('milestoneSubjectVerdictForTask('), 'O1-8 接线：里程碑登记段调用标题优先入口');
  ok(cfSrc.includes('resolveTaskIntent('), 'O1-9 接线：部分只读警告段复用同一题意入口');
  ok(!cfSrc.includes("isVerificationTask(`${tro?.title"), 'O1-10 反证旧名：只读警告不再直接按整段判核验类');
}

function groupO2(): void {
  ok(typeof resolveCommitGateHasShell === 'function', 'O2-0 resolveCommitGateHasShell 已导出（提交门禁形态判据）');

  if (resolveCommitGateHasShell) {
    eq(resolveCommitGateHasShell('code'), true, 'O2-1 code 形态有完整 shell');
    eq(resolveCommitGateHasShell('configuration'), true, 'O2-2 configuration 形态有完整 shell');
    eq(resolveCommitGateHasShell('document'), false, 'O2-3 document 形态只有只读 shell（不算可提交 shell）');
    eq(resolveCommitGateHasShell('research'), false, 'O2-4 research 形态只有只读 shell');
    eq(resolveCommitGateHasShell(''), false, 'O2-5 空形态 ⇒ 无 shell（如实降级）');
    eq(resolveCommitGateHasShell(undefined), false, 'O2-6 未记录形态 ⇒ 无 shell（如实降级）');

    // 行为：用**真实入口**算 hasShell，再喂给纯函数判据——本任务脏就该 block。
    const repo = path.join(tmpdir, 'repo');
    const ownedAbs = [path.join(repo, 'src', 'a.ts')];
    const ownDirty = [{ root: repo, lines: [' M src/a.ts'] }];
    eq(gitGateVerdict({ mentionsGit: true, hasShell: resolveCommitGateHasShell('code'), owned: ownedAbs, dirt: ownDirty }).mode,
      'block', 'O2-7 code 形态 + 自有文件脏 ⇒ 拦（修复后门禁真能拦）');
    eq(gitGateVerdict({ mentionsGit: true, hasShell: resolveCommitGateHasShell('document'), owned: ownedAbs, dirt: ownDirty }).mode,
      'warn', 'O2-8 document 形态 ⇒ 仍降级为警示（不能提交就不硬拦）');
  }

  // 接线：control-finalize 读持久化形态（与里程碑同源），不再读不存在的 ctx.archetype。
  const cfSrc = fs.readFileSync(path.join(root, A, 'src/main/core/tools/control-finalize.ts'), 'utf-8');
  ok(cfSrc.includes('resolveCommitGateHasShell('), 'O2-9 接线：提交闸调用形态判据');
  ok(!cfSrc.includes('(ctx as { archetype'), 'O2-10 反证旧名：不再读 ctx.archetype（该字段不存在）');
  const archSrc = fs.readFileSync(path.join(root, A, 'src/main/core/task-archetype.ts'), 'utf-8');
  ok(archSrc.includes('export function resolveCommitGateHasShell'), 'O2-11 恰一份实现：判据在 task-archetype');
}

function groupO3(): void {
  const isPlanningDocTitle = (arch as unknown as Record<string, unknown>).isPlanningDocTitle as
    ((title?: string | null) => boolean) | undefined;
  const isPlanProfileTask = arch.isPlanProfileTask;
  const resolveExplorationQuota = sb.resolveExplorationQuota;
  const planDocCoverageMissing = (acct as unknown as Record<string, unknown>).planDocCoverageMissing as
    ((text?: string | null) => boolean) | undefined;

  ok(typeof isPlanningDocTitle === 'function', 'O3-0 isPlanningDocTitle 已导出（标题护栏单一真源）');
  if (isPlanningDocTitle) {
    eq(isPlanningDocTitle('20261202新一轮方案规划'), true, 'O3-1 标题为规划/文档意图 ⇒ true');
    eq(isPlanningDocTitle('按计划分步实施方案'), false, 'O3-2 标题含执行动词 ⇒ false（不误伤实施任务）');
    eq(isPlanningDocTitle('复核方案文档'), true, 'O3-3 文档类标题 ⇒ true');
  }
  eq(isPlanProfileTask('生成方案文档，覆盖全部要求', 'document'), true,
    'O3-4 规划+文档意图（document 形态）⇒ plan_profile 生效');
  // zx_20261218_12 S7（M-03）改钉（更强）：plan_profile 硬线 36 → 48（60 步派生 48 不再被上限压住）。
  //   90 步按 ratio=0.8 派生 72，被硬线 48 夹住；仍比 code 的 40 宽 8，且有界（不是无限配额）。
  eq(resolveExplorationQuota(90, 'plan_profile').hard, 48, 'O3-5 规划子档探索硬线 48（比 code 宽 8；S7/M-03 改钉）');
  eq(resolveExplorationQuota(60, 'plan_profile').hard, 48, 'O3-5b 60 步规划子档恰好用满 ratio 派生 48（上限不再压比例）');
  eq(resolveExplorationQuota(40, 'plan_profile').hard, 32, 'O3-5c 40 步规划子档仍 32（小步数边界不变）');
  // zx_20261203_6 S2-B：code 档探索硬线 30→40。90 步按 ratio=0.5 派生 45，被硬线 40 夹住。
  eq(resolveExplorationQuota(90, 'code').hard, 45, 'O3-6 code 90 步按比例 45（B6 改钉：cap 48 不压 45；旧 cap 40 压住）');

  if (planDocCoverageMissing) {
    eq(planDocCoverageMissing('## 交付要求逐条覆盖\n| 要求 | 落章 |\n## 明确不做'), false, 'O3-7 方案含覆盖痕迹 ⇒ 不告警');
    eq(planDocCoverageMissing('随便写点内容'), true, 'O3-8 方案无覆盖痕迹 ⇒ 告警');
    eq(planDocCoverageMissing(''), false, 'O3-9 空文档不判');
  }

  const correct = (arch as unknown as Record<string, unknown>).correctPlanningDocMisclassification as
    ((title: string | null | undefined, d: { archetype: string; source: string; reason: string }) => { archetype: string }) | undefined;
  if (correct) {
    eq(correct('20261202新一轮方案规划', { archetype: 'code', source: 'keyword', reason: '实施/落地方案=编码执行' }).archetype,
      'document', 'O3-10 纯判据：规划标题 + 实施误吞 ⇒ 修正为 document');
    eq(correct('按计划分步实施方案', { archetype: 'code', source: 'keyword', reason: '实施/落地方案=编码执行' }).archetype,
      'code', 'O3-11 纯判据：执行型标题 ⇒ 保持 code（不误伤）');
    eq(correct('20261202新一轮方案规划', { archetype: 'code', source: 'keyword', reason: '编写代码实现功能' }).archetype,
      'code', 'O3-12 纯判据：非"实施/落地"理由 ⇒ 不动（不扩大回退面）');
  }
  const aeSrc = fs.readFileSync(path.join(root, A, 'src/main/core/agent-executor.ts'), 'utf-8');
  ok(aeSrc.includes('resolvePlanningDocCorrection('), 'O3-13 接线：执行体调用同源修正入口');
  const cfSrc = fs.readFileSync(path.join(root, A, 'src/main/core/tools/control-finalize.ts'), 'utf-8');
  ok(cfSrc.includes('planDocCoverageMissing('), 'O3-11 接线：收口对规划子档发覆盖软警告');
}

function groupO4(): void {
  const shouldWarnDraft = (dl as unknown as Record<string, unknown>).shouldWarnDraft as
    ((d: { type?: string | null; is_primary?: number | null }) => boolean) | undefined;
  ok(typeof shouldWarnDraft === 'function', 'O4-0 shouldWarnDraft 已导出（draft 噪声判据）');
  if (shouldWarnDraft) {
    eq(shouldWarnDraft({ type: 'doc', is_primary: 1 }), false, 'O4-1 主 doc 即将由收口置完成 ⇒ 不报 draft 噪声');
    eq(shouldWarnDraft({ type: 'doc', is_primary: 0 }), true, 'O4-2 非主 doc ⇒ 仍报');
    eq(shouldWarnDraft({ type: 'code', is_primary: 1 }), true, 'O4-3 非 doc 主产出 ⇒ 仍报');
  }
  const cfSrc = fs.readFileSync(path.join(root, A, 'src/main/core/tools/control-finalize.ts'), 'utf-8');
  ok(cfSrc.includes('shouldWarnDraft('), 'O4-4 接线：收口 draft 检查用同一判据');
}

function groupO5(): void {
  const toSqlTs = (dc as unknown as Record<string, unknown>).toSqlTs as ((s: string) => string) | undefined;
  const normalizeSqlTimestamps = (dc as unknown as Record<string, unknown>).normalizeSqlTimestamps as
    ((db: unknown) => number) | undefined;
  ok(typeof toSqlTs === 'function', 'O5-0 toSqlTs 已导出（时间格式单一 helper）');
  if (toSqlTs) {
    eq(toSqlTs('2026-12-02T02:47:33.345Z'), '2026-12-02 02:47:33', 'O5-1 ISO ⇒ SQL 格式（保留时刻）');
    eq(toSqlTs('2026-12-02 02:47:33'), '2026-12-02 02:47:33', 'O5-2 已是 SQL 格式 ⇒ 原样');
  }
  if (normalizeSqlTimestamps) {
    const db = new DatabaseSync(':memory:');
    db.exec("CREATE TABLE wa_tasks(id TEXT PRIMARY KEY, updated_at TEXT); CREATE TABLE wa_projects(id TEXT PRIMARY KEY, updated_at TEXT);");
    db.prepare("INSERT INTO wa_tasks (id, updated_at) VALUES ('a','2026-12-02T02:47:33.345Z'),('b','2026-12-02 02:47:33')").run();
    const n = normalizeSqlTimestamps(db);
    eq(n, 1, 'O5-3 归一 1 行（只动 ISO 行，幂等）');
    eq((db.prepare("SELECT count(*) AS c FROM wa_tasks WHERE updated_at LIKE '%T%'").get() as { c: number }).c, 0,
      'O5-4 归一后无 T 格式残留');
    db.close();
  }
  const epSrc = fs.readFileSync(path.join(root, A, 'src/main/core/event-projectors.ts'), 'utf-8');
  ok(epSrc.includes('toSqlTs('), 'O5-5 接线：事件投影器写 updated_at 走 toSqlTs');
}

function main(): void {
  console.log('\n=== zx_20261202_2 O1 里程碑判据以题意为准 ===');
  groupO1();
  console.log('\n=== zx_20261202_2 O2 提交门禁真接线 ===');
  groupO2();
  console.log('\n=== zx_20261202_2 O3 规划任务形态路由 ===');
  groupO3();
  console.log('\n=== zx_20261202_2 O4 draft 噪声判定 ===');
  groupO4();
  console.log('\n=== zx_20261202_2 O5 时间格式归一 ===');
  groupO5();

  checkBuildPins(ok, { distDir: path.join(root, A, 'dist') });
}

main();
try { fs.rmSync(tmpdir, { recursive: true, force: true }); } catch { /* best-effort */ }
console.log(`\n${fail === 0 ? 'PASS' : 'FAIL'} rr_zx_20261202_3: ${pass} 通过 / ${fail} 失败\n`);
process.exit(fail === 0 ? 0 : 1);
