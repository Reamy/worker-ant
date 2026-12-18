/**
 * zx_20261218_3 S1 受控回归 —— 零产出只读链升级闸：从「提示一次」到「三级升级 + 落账」。
 *
 * 病根（M-03 · 真事故 `fc4e262d`）：规划任务 60 步（`max_steps=60`）全只读、零产出，
 *   20 步时 `[只读提示]` 只响 1 次，之后 40 步再无声息，直到撞顶（5,770,942 tokens / ¥11.66）。
 *
 * 覆盖（一律直跑真实现：`step-budget` 纯函数 + `exec-step.applyConcludeHintEscalation`，最小 DB 回放）：
 *   一 纯函数升级梯度（T=20、maxSteps=60）：20⇒L1 文案与现状逐字一致（buildConcludeHintText 同串）、
 *      40⇒L2（含「仍未写入」「剩」与剩余步数）、60 或 stepsUsed=54⇒L3；19⇒不注入（level 0）；
 *      maxSteps 缺省⇒L2 不编「剩 R 步」；
 *   二 事故轨迹回放（最小 DB，60 步只读，20→L1 / 40→L2 / 54(0.9×60)→L3）：
 *      `wa_task_conversations` 提示条数 **3 条**（旧行为仅 1 条 ⇒ 1→3 正面）；同级不重复（幂等）；
 *      写入步/非只读步后 `readOnlySteps` 与 `concludeHintLevel` 归零（两侧标本）；
 *   三 落账可复核 + 撞顶如实 + 不污染证据表：`context_json.conclude_hint.level=3` 且
 *      `atReadOnlySteps`/`atStepsUsed` 为真值；`buildStepCapNote` 在 level≥2 且 remaining 空时含
 *      「已提示 M 次仍零写入」，level=0 与现状逐字一致；**反侧断言** `wa_task_runtime_evidence` 零行；
 *   四 静态接线：唯一注入实现 + `createStepHandler` 只调它一处 + `concludeHintFired` 已删 +
 *      `agent-executor.ts` 原行内第三参 + 行数 ≤3999。
 *
 * 运行：./apps/worker-ant-desktop/node_modules/.bin/tsx scripts/rr_zx_20261218_3_s1.ts
 */
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { checkBuildPins } from './lib/rr-pins.js';
import {
  shouldInjectConcludeHint,
  buildConcludeHintText,
  buildConcludeHintEscalation,
  buildStepCapNote,
  CONCLUDE_READONLY_STEPS_DEFAULT,
} from '../apps/worker-ant-desktop/src/main/core/step-budget.js';
import {
  applyConcludeHintEscalation,
  classifyReadOnlyStep,
  type ConcludeHintStepScope,
} from '../apps/worker-ant-desktop/src/main/core/exec-step.js';
import { RUNTIME_EVIDENCE_DDL } from '../apps/worker-ant-desktop/src/main/core/runtime-evidence.js';

type AnyDb = import('better-sqlite3').Database;

let pass = 0;
let fail = 0;
function ok(cond: boolean, label: string, detail?: string): void {
  if (cond) { pass++; console.log(`  ok ${label}${detail ? ` — ${detail}` : ''}`); }
  else { fail++; console.error(`  FAIL ${label}${detail ? ` — ${detail}` : ''}`); }
}
function eq(actual: unknown, expect: unknown, label: string): void {
  const a = JSON.stringify(actual); const e = JSON.stringify(expect);
  ok(a === e, label, `${a} vs ${e}`);
}

const ROOT = path.join(__dirname, '..');
const A = 'apps/worker-ant-desktop';
const read = (rel: string): string => fs.readFileSync(path.join(ROOT, rel), 'utf8');

const SCHEMA = `
CREATE TABLE wa_tasks (id TEXT PRIMARY KEY, context_json TEXT DEFAULT '{}');
CREATE TABLE wa_task_conversations (id TEXT PRIMARY KEY, task_id TEXT, role TEXT NOT NULL,
  content TEXT NOT NULL, token_count INTEGER DEFAULT 0, created_at TEXT DEFAULT (datetime('now')));
CREATE TABLE wa_settings (key TEXT PRIMARY KEY, value TEXT);
${RUNTIME_EVIDENCE_DDL}
`;

function mkdb(): AnyDb {
  const d = new DatabaseSync(':memory:');
  d.exec(SCHEMA);
  return d as unknown as AnyDb;
}

type ReplayScope = ConcludeHintStepScope & {
  stepCount: number; maxSteps: number; readOnlySteps: number;
  concludeHintLevel: number; readOnlyStepsAtLastHint: number; concludeHintCount: number;
};
function mkScope(db: AnyDb, taskId: string, maxSteps: number): ReplayScope {
  db.prepare('INSERT INTO wa_tasks (id, context_json) VALUES (?, ?)').run(taskId, '{}');
  return {
    db, taskId, stepCount: 0, maxSteps,
    readOnlySteps: 0, concludeHintLevel: 0, readOnlyStepsAtLastHint: 0, concludeHintCount: 0,
  } as unknown as ReplayScope;
}

const HINT_LIKE = "[只读提示%";
const hintCountOf = (db: AnyDb, taskId: string): number =>
  (db.prepare("SELECT COUNT(*) AS c FROM wa_task_conversations WHERE task_id = ? AND role = 'system' AND content LIKE ?")
    .get(taskId, HINT_LIKE) as { c: number }).c;
const hintRowsOf = (db: AnyDb, taskId: string): Array<{ content: string }> =>
  db.prepare("SELECT content FROM wa_task_conversations WHERE task_id = ? AND role = 'system' AND content LIKE ? ORDER BY rowid")
    .all(taskId, HINT_LIKE) as Array<{ content: string }>;
const ctxOf = (db: AnyDb, taskId: string): Record<string, unknown> =>
  JSON.parse((db.prepare('SELECT context_json FROM wa_tasks WHERE id = ?').get(taskId) as { context_json?: string } | undefined)?.context_json || '{}') as Record<string, unknown>;

const READ_TOOL = [{ toolName: 'read_file', args: { filePath: 'src/main/core/step-budget.ts' } }];
const WRITE_TOOL = [{ toolName: 'write_file', args: { filePath: 'plans/improve/x.md' } }];
const EXEC_TOOL = [{ toolName: 'execute_command', args: { command: 'pnpm typecheck' } }];
const FINALIZE_TOOL = [{ toolName: 'finalize_task', args: {} }];

function main(): void {
  checkBuildPins(ok);

  // ───────────────────────── 一 纯函数升级梯度 ─────────────────────────
  console.log('\n【A】纯函数升级梯度（step-budget 一处真源，T=20 / maxSteps=60）');

  ok(CONCLUDE_READONLY_STEPS_DEFAULT === 20, 'A1 缺省阈值仍 20（不引新开关）', String(CONCLUDE_READONLY_STEPS_DEFAULT));
  ok(shouldInjectConcludeHint(19, 20) === false, 'A2 19 步（阈值 20）不触发（旧判据保留）');
  ok(shouldInjectConcludeHint(20, 20) === true, 'A3 20 步触发（旧判据保留）');

  const e19 = buildConcludeHintEscalation(19, 20, { stepsUsed: 19, maxSteps: 60 });
  ok(e19.level === 0 && e19.text === '', 'A4 边界：19 步 ⇒ level=0 且不注入（空串）', JSON.stringify(e19));

  const e20 = buildConcludeHintEscalation(20, 20, { stepsUsed: 20, maxSteps: 60 });
  const legacy20 = buildConcludeHintText(20, 20);
  ok(e20.level === 1, 'A5 20 步 ⇒ level=1');
  ok(e20.text === legacy20, 'A6 ★ L1 文案与现状**逐字一致**（=== buildConcludeHintText(20,20)）', e20.text.slice(0, 40));
  const e20d = buildConcludeHintEscalation(20, undefined, { stepsUsed: 20, maxSteps: 60 });
  ok(e20d.level === 1 && e20d.text === legacy20, 'A7 阈值缺省（undefined⇒20）同样 L1 同串');

  const e40 = buildConcludeHintEscalation(40, 20, { stepsUsed: 40, maxSteps: 60 });
  ok(e40.level === 2, 'A8 40 步（2T）⇒ level=2');
  ok(e40.text.includes('仍未写入') && e40.text.includes('剩') && e40.text.includes('剩 20 步'),
    'A9 L2 文案含「仍未写入」「剩」与剩余步数（60-40=20）', e40.text);
  ok(e40.text.includes('已用 40/60 步') && e40.text.includes('write_file'),
    'A10 L2 带已用/上限与唯一可执行下一步（write_file）');
  ok(e40.text.startsWith('[只读提示·仍未写入]'), 'A11 L2 头部与设计一致');

  const e60 = buildConcludeHintEscalation(60, 20, { stepsUsed: 60, maxSteps: 60 });
  ok(e60.level === 3 && e60.text.includes('收口窗口') && e60.text.includes('不视为完整交付'),
    'A12 60 步（3T）⇒ level=3 收口窗口', e60.text);
  const e54 = buildConcludeHintEscalation(40, 20, { stepsUsed: 54, maxSteps: 60 });
  ok(e54.level === 3, 'A13 stepsUsed=54（=0.9×60）⇒ level=3（水位触发，即使只读步未到 3T）', e54.text);
  const e53 = buildConcludeHintEscalation(40, 20, { stepsUsed: 53, maxSteps: 60 });
  ok(e53.level === 2, 'A14 ★ 反侧：stepsUsed=53（<0.9×60）仍 level=2（不是无差别升 L3）');

  const noMax = buildConcludeHintEscalation(40, 20, { stepsUsed: 40 });
  ok(noMax.level === 2, 'A15 maxSteps 缺省 ⇒ level=2');
  ok(!noMax.text.includes('剩') && !noMax.text.includes('已用'),
    'A16 ★ maxSteps 缺省 ⇒ 不编「剩 R 步」/ 不编「已用」', noMax.text);
  ok(noMax.text.includes('仍未写入') && noMax.text.includes('write_file'),
    'A17 maxSteps 缺省时 L2 仍含「仍未写入」与下一步 write_file');
  const noCtx = buildConcludeHintEscalation(40, 20);
  ok(noCtx.level === 2 && !noCtx.text.includes('剩'), 'A18 连 ctx 都不传 ⇒ 同样不编数（level=2）');
  const e21 = buildConcludeHintEscalation(21, 20, { stepsUsed: 21, maxSteps: 60 });
  ok(e21.level === 1 && e21.text === buildConcludeHintText(21, 20),
    'A19 21 步（≥T 但 <2T）仍 L1（逐字同 buildConcludeHintText(21,20)）');

  // 阈值可配（setting 沿用）：T=5 ⇒ 10⇒L2、15⇒L3
  ok(buildConcludeHintEscalation(10, 5, { stepsUsed: 10, maxSteps: 60 }).level === 2, 'A20 阈值可配 T=5：10 步 ⇒ L2');
  ok(buildConcludeHintEscalation(15, 5, { stepsUsed: 15, maxSteps: 60 }).level === 3, 'A21 阈值可配 T=5：15 步 ⇒ L3');

  // ───────────────────────── 二 事故轨迹回放（最小 DB） ─────────────────────────
  console.log('\n【B】事故轨迹回放：最小 DB 模拟 60 步只读（20→L1 / 40→L2 / 54→L3），提示 1 条 → 3 条');

  const db = mkdb();
  const scope = mkScope(db, 't-replay', 60);
  let at20Text = '';
  for (let s = 1; s <= 60; s++) {
    scope.stepCount = s;
    const ro = classifyReadOnlyStep(READ_TOOL);
    applyConcludeHintEscalation(scope, ro);
    if (s === 19) {
      ok(hintCountOf(db, 't-replay') === 0 && scope.concludeHintLevel === 0 && scope.readOnlySteps === 19,
        'B1 步 19：尚未注入（readOnlySteps=19，level=0）', `hints=${hintCountOf(db, 't-replay')}`);
    }
    if (s === 20) {
      at20Text = hintRowsOf(db, 't-replay')[0]?.content ?? '';
      ok(hintCountOf(db, 't-replay') === 1 && scope.concludeHintLevel === 1,
        'B2 步 20：L1 注入（hints 0→1）', `hints=${hintCountOf(db, 't-replay')}`);
      ok(at20Text === legacy20, 'B3 ★ 20 步注入的 L1 文案与现状逐字一致', at20Text.slice(0, 32));
    }
    if (s === 39) {
      ok(hintCountOf(db, 't-replay') === 1, 'B4 步 21–39：同级不重复注入（仍 1 条，幂等）');
    }
    if (s === 40) {
      ok(hintCountOf(db, 't-replay') === 2 && scope.concludeHintLevel === 2,
        'B5 步 40：L2 注入（hints 1→2）', `hints=${hintCountOf(db, 't-replay')}`);
      const t = hintRowsOf(db, 't-replay')[1]?.content ?? '';
      ok(t.includes('仍未写入') && t.includes('剩 20 步'), 'B6 步 40 的 L2 文案带剩余步数 20（60-40）', t.slice(0, 48));
    }
    if (s === 53) {
      ok(hintCountOf(db, 't-replay') === 2, 'B7 步 41–53：L2 后同级不重复（仍 2 条）');
    }
    if (s === 54) {
      ok(hintCountOf(db, 't-replay') === 3 && scope.concludeHintLevel === 3,
        'B8 步 54（=0.9×60）：L3 收口窗口注入（hints 1→3 总计 3）', `hints=${hintCountOf(db, 't-replay')}`);
      const t = hintRowsOf(db, 't-replay')[2]?.content ?? '';
      ok(t.startsWith('[只读提示·收口窗口]') && t.includes('已用 54/60'), 'B9 L3 文案含收口窗口与已用 54/60', t.slice(0, 48));
    }
    if (s === 60) {
      ok(scope.concludeHintLevel === 3 && hintCountOf(db, 't-replay') === 3 && scope.readOnlySteps === 60,
        'B9b 步 60：保持 L3（20→L1、40→L2、54→L3、60 仍 L3）且提示条数 3（不重复）');
    }
  }
  ok(hintCountOf(db, 't-replay') === 3, 'B10 ★ 回放完整 60 步只读：提示条数 = 3（旧行为只 1 条 L1 ⇒ 1→3 正面断言）');
  ok(hintCountOf(db, 't-replay') > 1 && hintRowsOf(db, 't-replay').length === 3,
    'B11 三条文案各不相同（L1/L2/L3 各一次）', hintRowsOf(db, 't-replay').map((r) => r.content.slice(0, 8)).join(' | '));
  ok(scope.readOnlySteps === 60, 'B12 只读步计数到 60（连续未断）');

  // 落账可复核（context_json.conclude_hint）
  const hintLedger = ctxOf(db, 't-replay').conclude_hint as Record<string, unknown> | undefined;
  ok(hintLedger != null && Number(hintLedger.level) === 3,
    'B13 ★ context_json.conclude_hint.level = 3（落账可复核）', JSON.stringify(hintLedger));
  ok(Number(hintLedger?.atReadOnlySteps) > 0 && Number(hintLedger?.atStepsUsed) > 0,
    'B14 atReadOnlySteps / atStepsUsed 为真值（非 0/缺失）', JSON.stringify(hintLedger));
  ok(Number(hintLedger?.atReadOnlySteps) === 54 && Number(hintLedger?.atStepsUsed) === 54 && Number(hintLedger?.remainingSteps) === 6,
    'B15 落账步位如实（54/54、剩 6 步）');
  ok(Number(hintLedger?.hintCount) === 3, 'B16 落账 hintCount=3（撞顶 note 的 M 同源）');

  // 反侧断言：不污染运行证据表
  const evCount = (db.prepare('SELECT COUNT(*) AS c FROM wa_task_runtime_evidence').get() as { c: number }).c;
  ok(evCount === 0, 'B17 ★ 反侧断言：wa_task_runtime_evidence 无本机制写入的行（仍 0 行）', `rows=${evCount}`);

  // 撞顶 note 与落账同源
  const capFromLedger = buildStepCapNote(60, '', hintLedger as { level?: number; hintCount?: number });
  ok(capFromLedger.includes('已提示 3 次仍零写入'),
    'B18 撞顶 note 由 context_json.conclude_hint 派生 ⇒ 含「已提示 3 次仍零写入」', capFromLedger.slice(-40));

  // ───────────────────────── 二·续 幂等 + 归零两侧标本 ─────────────────────────
  console.log('\n【C】幂等 + 归零两侧标本（写入步 / 非只读步）');

  // 幂等：步 20 处同一步再调一次，不重复注入
  {
    const dbi = mkdb();
    const sc = mkScope(dbi, 't-idem', 60);
    for (let s = 1; s <= 20; s++) { sc.stepCount = s; applyConcludeHintEscalation(sc, classifyReadOnlyStep(READ_TOOL)); }
    ok(hintCountOf(dbi, 't-idem') === 1 && sc.concludeHintLevel === 1, 'C1 20 步注入 1 条 L1');
    sc.stepCount = 20; // 同一步再调一次（同输入）
    applyConcludeHintEscalation(sc, classifyReadOnlyStep(READ_TOOL));
    ok(hintCountOf(dbi, 't-idem') === 1 && sc.concludeHintLevel === 1,
      'C2 ★ 幂等：同一步再调一次不重复注入（仍 1 条，级别未升）', `hints=${hintCountOf(dbi, 't-idem')}`);
    const a = buildConcludeHintEscalation(20, 20, { stepsUsed: 20, maxSteps: 60 });
    const b = buildConcludeHintEscalation(20, 20, { stepsUsed: 20, maxSteps: 60 });
    eq(a, b, 'C3 纯函数同输入两次同结果（幂等）');
  }

  // 分类尺：只读/写入/非只读
  ok(classifyReadOnlyStep(READ_TOOL) === true, 'C4 read_file 步 ⇒ 只读（isExplorationCall 同尺）');
  ok(classifyReadOnlyStep(WRITE_TOOL) === false, 'C5 write_file 步 ⇒ 非只读（写入步归零侧）');
  ok(classifyReadOnlyStep(EXEC_TOOL) === false, 'C6 execute_command 跑构建 ⇒ 非只读（非只读步归零侧）');
  ok(classifyReadOnlyStep(FINALIZE_TOOL) === false, 'C7 finalize_task 步 ⇒ 非只读（收尾步归零）');
  ok(classifyReadOnlyStep([]) === false, 'C8 纯文本步（无工具）⇒ 非只读（归零）');

  // 归零标本 A：写入步（write_file）打断 60 步只读（复用回放 DB）
  applyConcludeHintEscalation(scope, classifyReadOnlyStep(WRITE_TOOL));
  ok(scope.readOnlySteps === 0 && scope.concludeHintLevel === 0,
    'C9 ★ 写入步后 readOnlySteps 与 concludeHintLevel 归零（两侧标本·写入侧）',
    `ro=${scope.readOnlySteps} level=${scope.concludeHintLevel}`);
  ok(scope.readOnlyStepsAtLastHint === 0 && scope.concludeHintCount === 0,
    'C10 提示步位/计数一并归零');
  ok((ctxOf(db, 't-replay').conclude_hint) === undefined,
    'C11 写入步后 context_json.conclude_hint 已清（旧提示不再冒充「仍零写入」）');
  ok(hintCountOf(db, 't-replay') === 3, 'C12 清账不改写历史会话（既有提示条数仍 3）');

  // 归零标本 B：非只读步（非写入/非工具纯文本步）打断 40 步只读
  {
    const dbb = mkdb();
    const sb = mkScope(dbb, 't-reset2', 100);
    for (let s = 1; s <= 40; s++) { sb.stepCount = s; applyConcludeHintEscalation(sb, classifyReadOnlyStep(READ_TOOL)); }
    ok(hintCountOf(dbb, 't-reset2') === 2 && sb.concludeHintLevel === 2, 'C13 40 步只读：L1+L2 已注入（level=2）');
    sb.stepCount = 41;
    applyConcludeHintEscalation(sb, classifyReadOnlyStep([])); // 纯文本步
    ok(sb.readOnlySteps === 0 && sb.concludeHintLevel === 0,
      'C14 ★ 非只读步后 readOnlySteps 与 concludeHintLevel 归零（两侧标本·非只读侧）',
      `ro=${sb.readOnlySteps} level=${sb.concludeHintLevel}`);
    // 归零后可再提示一次（新一段连续只读重新计：步 42..61 恰 20 步只读 ⇒ L1）
    for (let s = 42; s <= 61; s++) { sb.stepCount = s; applyConcludeHintEscalation(sb, classifyReadOnlyStep(READ_TOOL)); }
    ok(hintCountOf(dbb, 't-reset2') === 3 && sb.concludeHintLevel === 1 && sb.readOnlySteps === 20,
      'C15 归零后新一段连续只读可再响 L1（20 步只读，hints 2→3）', `hints=${hintCountOf(dbb, 't-reset2')} ro=${sb.readOnlySteps}`);
  }

  // ───────────────────────── 三 撞顶 note 如实 ─────────────────────────
  console.log('\n【D】buildStepCapNote：level≥2 且 remaining 空 ⇒「已提示 M 次仍零写入」；level=0 逐字同现状');

  const CAP_BASE = '[步数上限已到] 步数上限（60）已到：本轮被上限截断，**本轮产出不视为完整交付**。请核验已产出的内容并决定是否恢复继续；完成与否以收口验收账为准。';
  ok(buildStepCapNote(60, '') === CAP_BASE, 'D1 level 缺省时与现状逐字一致（旧文案一字未改）');
  ok(buildStepCapNote(60, '', { level: 0 }) === CAP_BASE, 'D2 level=0 时与现状逐字一致');
  ok(buildStepCapNote(60, '', { level: 1 }) === CAP_BASE, 'D3 level=1 时不追加（仅 L1 不算「已提示仍零写入」）');
  ok(buildStepCapNote(60, '', { level: 2 }).includes('仍零写入'),
    'D4 level=2 且 remaining 空 ⇒ 追加「仍零写入」');
  const cap2 = buildStepCapNote(60, '', { level: 2 });
  ok(cap2.includes('本轮此前已提示 2 次仍零写入'),
    'D5 level=2 ⇒ 含「本轮此前已提示 2 次仍零写入」（M 默认=level）', cap2.slice(-24));
  const cap3 = buildStepCapNote(60, '', { level: 3, hintCount: 3 });
  ok(cap3.includes('本轮此前已提示 3 次仍零写入'), 'D6 level=3 + hintCount=3 ⇒ 已提示 3 次仍零写入');
  const cap2b = buildStepCapNote(60, '', { level: 3, hintCount: 2 });
  ok(cap2b.includes('本轮此前已提示 2 次仍零写入'), 'D7 M 取 hintCount 真值（不拿 level 顶替真实次数）');
  const capRest = buildStepCapNote(60, 'M2/M3 待写', { level: 3, hintCount: 3 });
  ok(capRest === '[步数上限已到] 步数上限（60）已到：本轮被上限截断，**本轮产出不视为完整交付**。剩余工作：M2/M3 待写',
    'D8 remaining 非空 ⇒ 逐字同现状（只在 remaining 空时追加）');
  ok(capRest.includes('剩余工作：M2/M3 待写') && !capRest.includes('仍零写入'),
    'D9 remaining 非空时不追加「仍零写入」');
  ok(buildStepCapNote(72, '') === '[步数上限已到] 步数上限（72）已到：本轮被上限截断，**本轮产出不视为完整交付**。请核验已产出的内容并决定是否恢复继续；完成与否以收口验收账为准。',
    'D10 既有文案钉（rr_zx_20260916_1 / rr_zx_20261130_4 / rr_zx_20261205_5 口径）仍逐字一致');

  // ───────────────────────── 四 静态接线 ─────────────────────────
  console.log('\n【E】静态接线：唯一注入实现 + 执行体原行内第三参 + 行数 ≤3999');

  const sbSrc = read(`${A}/src/main/core/step-budget.ts`);
  ok(sbSrc.includes('export function buildConcludeHintEscalation') && sbSrc.includes('export interface StepCapConcludeHint'),
    'E1 step-budget 导出升级纯函数 + 撞顶提示账型');
  ok(sbSrc.includes('export function shouldInjectConcludeHint') && sbSrc.includes('export function buildConcludeHintText')
    && sbSrc.includes('export function buildStepCapNote'), 'E2 原有三个导出保留（签名兼容）');
  ok(/if \(!shouldInjectConcludeHint\(steps, limit\)\) return \{ level: 0, text: '' \};/.test(sbSrc),
    'E3 升级级别与触发判据同源（未到阈值 ⇒ level 0）');

  const stepSrc = read(`${A}/src/main/core/exec-step.ts`);
  ok(stepSrc.includes('export function applyConcludeHintEscalation'), 'E4 exec-step 导出唯一注入实现（rr 直跑同一份）');
  ok((stepSrc.match(/applyConcludeHintEscalation\(/g) || []).length === 2,
    'E5 applyConcludeHintEscalation 只有 1 处定义 + 1 处调用（没有第二处注入）',
    `count=${(stepSrc.match(/applyConcludeHintEscalation\(/g) || []).length}`);
  ok(stepSrc.includes('applyConcludeHintEscalation(d, readOnlyNow)'), 'E6 createStepHandler 只调这一份实现');
  ok(stepSrc.includes('classifyReadOnlyStep(toolCalls)') && stepSrc.includes('export function classifyReadOnlyStep'),
    'E7 只读步分类收在 classifyReadOnlyStep（isExplorationCall 同尺）');
  ok(!stepSrc.includes('concludeHintFired'), 'E8 旧布尔 concludeHintFired 已删（每级一次改由 concludeHintLevel 承担）');
  ok(stepSrc.includes('concludeHintLevel') && stepSrc.includes('readOnlyStepsAtLastHint') && stepSrc.includes('conclude_hint'),
    'E9 级别 + 最近提示步位 + context_json.conclude_hint 落账在场');
  ok(/c\.conclude_hint = \{/.test(stepSrc) && stepSrc.includes('level: esc.level')
    && stepSrc.includes('atReadOnlySteps') && stepSrc.includes('atStepsUsed') && stepSrc.includes('remainingSteps'),
    'E10 落账字段齐（level / atReadOnlySteps / atStepsUsed / remainingSteps）');
  const helperBlock = stepSrc.slice(
    stepSrc.indexOf('export function applyConcludeHintEscalation'),
    stepSrc.indexOf('export function noteAbortedCallEstimated'),
  );
  ok(helperBlock.length > 200 && !helperBlock.includes('recordRuntimeEvidence') && !helperBlock.includes('wa_task_runtime_evidence'),
    'E11 ★ 反侧静态：本机制写入块内不出现 recordRuntimeEvidence / wa_task_runtime_evidence');
  ok(/esc\.level <= curLevel/.test(helperBlock) && /d\.readOnlySteps = 0;\s*\n\s*d\.concludeHintLevel = 0;/.test(helperBlock),
    'E12 同级不重复注入 + 非只读步两字段一起归零');
  ok((stepSrc.match(/export function createStepHandler\(/g) || []).length === 1, 'E13 步回调仍恰一份实现');

  const aeSrc = read(`${A}/src/main/core/agent-executor.ts`);
  // zx_20261218_4 B7 改钉（更强）：撞顶第三参改由 `stepCapHintForRun(ctxJson, runId)` 取**本 run** 提示账，
  //   防跨 resume 残留旧 conclude_hint 误报（原形直接传 ctxJson.conclude_hint，已删）。
  ok(/buildStepCapNote\(maxSteps, stepCapRemainingFromCtx\(ctxJson, finalContent\), stepCapHintForRun\(ctxJson, String\(ctx\.runId \?\? ''\)\)\)/.test(aeSrc),
    'E14 ★ 撞顶调用点原行内补第三参（按 runId 取本 run 的 conclude_hint，不新增行）');
  ok(aeSrc.includes('readOnlySteps: 0, concludeHintLevel: 0, readOnlyStepsAtLastHint: 0, concludeHintCount: 0,'),
    'E15 执行体初始化：只读步/级别/步位/计数同处一行');
  const aeLines = aeSrc.split('\n').length - (aeSrc.endsWith('\n') ? 1 : 0);
  ok(aeLines <= 3999, 'E16 agent-executor.ts 行数 ≤3999（R-75a 棘轮面）', `lines=${aeLines}`);
  ok(!aeSrc.includes('concludeHintFired'), 'E17 执行体不再引用旧布尔');

  console.log(`\n汇总：${pass} 通过 / ${fail} 失败`);
  if (fail > 0) process.exit(1);
}

main();
