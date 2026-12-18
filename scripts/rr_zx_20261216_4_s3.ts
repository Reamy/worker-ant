/**
 * zx_20261216_4 S3 步级上下文瘦身（A 主线核心 / 以现行注入与折叠链为基线）受控回归。
 *
 * 病根（本轮实测）：
 *   · 单步 promptTokens 27,989 → 92,313，但「涨在哪一源」看不到：`execution_metrics.token_breakdown`
 *     只有收口一份静态七源账，没有步级留痕；
 *   · `execution_metrics.tool_fold.mode` 恒为 `off`（全 0）—— 而 `readToolFoldMode` 缺省是 `shadow`，
 *     真库设置 `engine.tool_result_fold='on'`。根因：`finalizeToolFace` 先 `wrapToolsWithFold`（把
 *     `TOOL_FOLD_RUN` 用非枚举 Symbol 挂在工具面上）再 `wrapToolsWithEntryFold`（`Object.entries`
 *     重建工具面，**不复制符号**）⇒ `toolFoldStatsOf` 只回退成「off + 全 0」。
 *     真库佐证：有 entry_fold 的任务 116 条全报 off；无 entry_fold 的老任务 22 条正常报 on。
 *
 * 治法（不改注入/压缩框架、不新建表、不另立阈值）：
 *   · 修：`finalizeToolFace` 在入口折叠返回新面后，把同一份 `TOOL_FOLD_RUN` 补挂回新面
 *     （`off` ⇒ `run` 为 null 且同对象，逐字旧行为不变）；
 *   · 归因：每步在既有 `context_json.injection_bill.step_attribution` 追加一行
 *     （五源 tools/history/memory/knowledge/output 字符·token·占比 + 折叠命中增量/累计），
 *     收口时 `execution_metrics.token_breakdown.step_attribution` 取末行汇总；
 *   · 阈值沿用：`ENTRY_FOLD_MIN_CHARS=1600`、`TOOL_FOLD_LIMITS` 原值不动。
 *
 * 覆盖（真源直 import + 夹具，不依赖真实模型）：
 *   A 根因复现与修复接线（旧装配顺序复现 off；修复后读回真模式 on）；
 *   B on 正面计数：calls/foldedCalls 从 0 → 1，折叠字符数 < 原文，回取原文逐字相等；
 *   C 入口折叠 shadow 只记账 / on 真替换；off 反证：工具面原样同一对象、输出逐字不变；
 *   D 步级归因：五源 chars/tokens/share + 折叠命中（步增量 / 累计），从 0 行变正数行；
 *   E 反证：无账单不造账（返回 false、context_json 逐字不变）；换 run 重写账单续写归因行；滑窗上限；
 *   F 收口汇总：`token_breakdown.step_attribution` 有值；无归因行时形状逐字不变；
 *   G 受控大工具输出夹具：改动前(off) vs 改动后(on) 的上下文估算 promptTokens 与折叠字符数对比；
 *   H 阈值语义未动：`ENTRY_FOLD_MIN_CHARS=1600`、`TOOL_FOLD_LIMITS` 原值。
 *
 * 纪律：判据文案不含失败字形（全量汇总按字形计失败数）；不新增表、不另造注入器。
 */
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  finalizeToolFace,
  stepFoldSnapshotOf,
  toolFoldStatsOf,
  wrapToolsWithFold,
} from '../apps/worker-ant-desktop/src/main/core/tool-result-fold-wire.js';
import { entryFoldStatsOf, wrapToolsWithEntryFold } from '../apps/worker-ant-desktop/src/main/core/entry-fold-run.js';
import { readToolFoldMode, TOOL_FOLD_LIMITS } from '../apps/worker-ant-desktop/src/main/core/tool-result-fold.js';
import {
  STEP_ATTRIBUTION_FIELD,
  STEP_ATTRIBUTION_MAX_ROWS,
  STEP_ATTRIBUTION_SOURCES,
  buildInjectionBillFromMemoryContext,
  buildStepAttributionRow,
  emptyStepFoldSnapshot,
  persistInjectionBill,
  readStepAttribution,
  recordStepAttribution,
  stepFoldDeltaOf,
  summarizeStepAttribution,
  type StepFoldSnapshot,
} from '../apps/worker-ant-desktop/src/main/core/injection-bill.js';
import { buildTokenBreakdown, writeExecutionMetrics } from '../apps/worker-ant-desktop/src/main/core/exec-metrics.js';
import { emptyTokenChars, ledgerFromChars } from '../apps/worker-ant-desktop/src/main/core/token-ledger.js';
import { estimateTokensFromChars } from '../apps/worker-ant-desktop/src/main/core/token-estimate.js';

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
const CORE = 'apps/worker-ant-desktop/src/main/core';
const readSrc = (rel: string): string => fs.readFileSync(path.join(ROOT, rel), 'utf-8');

/** 夹具库：与生产同形的最小列（wa_settings / wa_tasks 两表，够折叠账与注入账单读写）。 */
const SCHEMA = `
CREATE TABLE wa_settings (key TEXT PRIMARY KEY, value TEXT NOT NULL DEFAULT '');
CREATE TABLE wa_tasks (id TEXT PRIMARY KEY, context_json TEXT DEFAULT '{}');
`;
function mkdb(): AnyDb {
  const d = new DatabaseSync(':memory:');
  d.exec(SCHEMA);
  return d as unknown as AnyDb;
}
const setSetting = (db: AnyDb, key: string, value: string): void => {
  db.prepare('INSERT OR REPLACE INTO wa_settings (key, value) VALUES (?, ?)').run(key, value);
};
const putTask = (db: AnyDb, id: string, ctx: Record<string, unknown>): void => {
  db.prepare('INSERT OR REPLACE INTO wa_tasks (id, context_json) VALUES (?, ?)').run(id, JSON.stringify(ctx));
};
const ctxOf = (db: AnyDb, id: string): Record<string, unknown> =>
  JSON.parse((db.prepare('SELECT context_json FROM wa_tasks WHERE id = ?').get(id) as { context_json: string }).context_json || '{}') as Record<string, unknown>;

/** 夹具工具：只给 execute（折叠胶水层只认它）——名字必须是可折白名单内的（`execute_command`）。 */
const mkTool = (fn: () => unknown): never =>
  ({ description: 'fixture', parameters: {}, execute: async () => fn() }) as unknown as never;

/** 受控大工具输出夹具：200 行 ≈ 9.4k 字（> TOOL_FOLD_LIMITS.minChars 4000、> ENTRY_FOLD_MIN_CHARS 1600、< 回取上限 12000）。 */
const bigRaw = Array.from({ length: 200 }, (_, i) => `line ${String(i).padStart(3, '0')}: ${'x'.repeat(36)}`).join('\n');

/** 装配期七源字符账（真形状：`context_watermark.token_breakdown.chars`）。 */
const LEDGER_CHARS = { system: 4000, memory: 2000, knowledge: 1200, history: 8000, tools: 3000, user: 300, output: 0 };
const ASSEMBLED_MSG_CHARS = LEDGER_CHARS.system + LEDGER_CHARS.memory + LEDGER_CHARS.knowledge + LEDGER_CHARS.history + LEDGER_CHARS.user;

const mkBill = (taskId: string) => buildInjectionBillFromMemoryContext({
  taskId,
  contractText: '验收：步级归因有值',
  segments: [{ name: '项目画像', chars: 2000, kept: true }, { name: '项目知识卡', chars: 1200, kept: true }],
  modelCtx: 128000,
  taskClassCap: 30000,
  at: new Date().toISOString(),
});

/** 组装「已含账单 + 装配期七源账」的任务 context（步级归因落库的真实前提）。 */
const stepTaskCtx = (taskId: string): Record<string, unknown> => ({
  injection_bill: mkBill(taskId),
  context_watermark: { token_breakdown: { chars: { ...LEDGER_CHARS } } },
});

async function main(): Promise<void> {
  const wireSrc = readSrc(`${CORE}/tool-result-fold-wire.ts`);
  const stepSrc = readSrc(`${CORE}/exec-step.ts`);
  const billSrc = readSrc(`${CORE}/injection-bill.ts`);
  const execCtxSrc = readSrc(`${CORE}/exec-context.ts`);

  // ══ A 根因复现与修复接线 ═════════════════════════════════════════════════
  console.log('\nA 根因：入口折叠重建工具面丢非枚举符号 ⇒ tool_fold 恒报 off；修复=补挂同一份 run');
  ok(wireSrc.includes('wrapToolsWithEntryFold(foldedFace'), 'A1 入口折叠仍接在装配唯一出口（旧钉不破）');
  ok(wireSrc.includes('readToolFoldMode(opts.db, opts.taskId)'), 'A2 既有 tool_result_fold 三态闸仍在（两层串行、互不覆盖）');
  ok(wireSrc.includes('if (run && face !== foldedFace)') && wireSrc.includes('Object.defineProperty(face, TOOL_FOLD_RUN'),
    'A3 修复：入口折叠返回新面时把同一份 TOOL_FOLD_RUN 补挂回去');
  ok(stepSrc.includes('recordStepAttribution({'), 'A4 步级归因接线在 exec-step（步回调真实调用）');
  ok(billSrc.includes("STEP_ATTRIBUTION_FIELD = 'step_attribution'"), 'A5 归因挂在既有 injection_bill 键的兄弟字段（不另建键）');
  ok(!billSrc.includes('CREATE TABLE'), 'A6 injection-bill 不新建表（只管 context_json 的既有键）');

  const db = mkdb();
  setSetting(db, 'engine.tool_result_fold', 'on'); // 真库同值；engine.entry_fold 未设置 ⇒ 缺省 shadow
  ok(readToolFoldMode(db as never) === 'on', 'A7 readToolFoldMode 读到 on（设置真源）');
  const rawTools = { execute_command: mkTool(() => bigRaw) };

  // 病根复现：按旧装配顺序（wrapToolsWithFold → wrapToolsWithEntryFold，不补挂）
  const oldFoldedFace = wrapToolsWithFold(rawTools, { taskId: 't-old', mode: 'on' }).tools;
  const oldFace = wrapToolsWithEntryFold(oldFoldedFace as never, { db: db as never, taskId: 't-old' });
  const oldStats = toolFoldStatsOf(oldFace);
  ok(oldStats.mode === 'off' && oldStats.calls === 0 && oldStats.foldedCalls === 0,
    'A8 旧装配顺序复现病根：符号丢失 ⇒ tool_fold 账退化为 off/全 0', JSON.stringify(oldStats));

  // 修复后（生产出口 finalizeToolFace）
  const face = finalizeToolFace(rawTools as never, { db: db as never, taskId: 't-new' });
  const st0 = toolFoldStatsOf(face);
  ok(st0.mode === 'on' && st0.calls === 0 && st0.foldedCalls === 0,
    'A9 修复后 tool_fold 账读到真模式 on，调用前计数为 0', JSON.stringify(st0));
  ok(entryFoldStatsOf(face).mode === 'shadow', 'A10 入口折叠缺省仍是 shadow（灰度纪律未动）');

  // ══ B on 正面计数：工具结果折叠真折 ═══════════════════════════════════════
  console.log('\nB on 正面计数：calls/foldedCalls 0 → 1、折叠更短、回取原文逐字相等');
  setSetting(db, 'engine.entry_fold', 'off');
  const faceOn = finalizeToolFace(rawTools as never, { db: db as never, taskId: 't-on' }) as unknown as Record<
    string,
    { execute: (a: unknown) => Promise<unknown> }
  >;
  const before = toolFoldStatsOf(faceOn);
  ok(before.mode === 'on' && before.calls === 0 && before.foldedCalls === 0,
    'B1 调用前 calls/foldedCalls 均为 0', JSON.stringify(before));
  const onOut = String(await faceOn.execute_command!.execute({}));
  const after = toolFoldStatsOf(faceOn);
  ok(after.calls === 1 && after.foldedCalls === 1 && after.rawChars === bigRaw.length && after.foldedChars === onOut.length && after.foldedChars < after.rawChars,
    'B2 调用后 calls=1 / foldedCalls=1 / 折叠字符数=输出长度且 < 原文', JSON.stringify(after));
  ok(onOut.length < bigRaw.length, 'B3 工具返回确为折叠文本（更短）', `${bigRaw.length}→${onOut.length}`);
  ok('retrieve_tool_output' in faceOn, 'B4 on ⇒ 回取工具已注册');
  const handle = (onOut.match(/h-[A-Za-z0-9]+-\d{4}/) ?? [])[0] ?? '';
  ok(handle.length > 0, 'B5 折叠文本带 handle', handle);
  const retrieved = JSON.parse(String(await faceOn.retrieve_tool_output!.execute({ handle }))) as { text?: string; totalChars?: number };
  ok(retrieved.text === bigRaw, 'B6 retrieve_tool_output 取回原文逐字相等', `totalChars=${retrieved.totalChars}`);
  const snapOn = stepFoldSnapshotOf(faceOn);
  ok(snapOn.toolCalls === 1 && snapOn.toolFoldedCalls === 1 && snapOn.toolRawChars === bigRaw.length && snapOn.toolFoldedChars === onOut.length && snapOn.entryApplied === 0,
    'B7 步级快照读到工具折叠命中（calls=1/folded=1/entryApplied=0）', JSON.stringify(snapOn));

  // ══ C 入口折叠 shadow/on + off 反证（逐字不变） ═══════════════════════════
  console.log('\nC 入口折叠 shadow 只记账 / on 真替换；off 反证：同一对象、输出逐字不变');
  setSetting(db, 'engine.tool_result_fold', 'off');
  setSetting(db, 'engine.entry_fold', 'shadow');
  const faceShadow = finalizeToolFace(rawTools as never, { db: db as never, taskId: 't-s' }) as unknown as Record<
    string,
    { execute: (a: unknown) => Promise<unknown> }
  >;
  const shadowOut = String(await faceShadow.execute_command!.execute({}));
  const efShadow = entryFoldStatsOf(faceShadow);
  ok(shadowOut === bigRaw, 'C1 入口折叠 shadow ⇒ 返回原文（逐字不变）');
  ok(efShadow.mode === 'shadow' && efShadow.folded === 1 && efShadow.applied === 0 && efShadow.foldedChars > 0,
    'C2 shadow 只记账：folded=1 / applied=0 / foldedChars>0', JSON.stringify(efShadow));
  const snapShadow = stepFoldSnapshotOf(faceShadow);
  ok(snapShadow.entryFolded === 1 && snapShadow.entryApplied === 0 && snapShadow.entryFoldedChars > 0,
    'C3 步级快照读到入口折叠影子命中', JSON.stringify(snapShadow));
  ok(toolFoldStatsOf(faceShadow).mode === 'off' && toolFoldStatsOf(faceShadow).calls === 0,
    'C4 工具折叠关 ⇒ 其账如实报 off（不是丢符号的假 off）');

  setSetting(db, 'engine.entry_fold', 'on');
  const faceEntryOn = finalizeToolFace(rawTools as never, { db: db as never, taskId: 't-eon' }) as unknown as Record<
    string,
    { execute: (a: unknown) => Promise<unknown> }
  >;
  const entryOnOut = String(await faceEntryOn.execute_command!.execute({}));
  const efOn = entryFoldStatsOf(faceEntryOn);
  ok(entryOnOut.length < bigRaw.length && efOn.applied === 1 && efOn.folded === 1,
    'C5 入口折叠 on ⇒ 真替换（applied=1、输出更短）', `${bigRaw.length}→${entryOnOut.length}`);
  ok(stepFoldSnapshotOf(faceEntryOn).entryApplied === 1, 'C6 步级快照 entryApplied=1');

  setSetting(db, 'engine.entry_fold', 'off');
  const faceOff = finalizeToolFace(rawTools as never, { db: db as never, taskId: 't-off' });
  ok(Object.is(faceOff, rawTools), 'C7 off 反证：两层都 off ⇒ 原样返回同一对象（逐字旧行为）');
  const offOut = String(await (faceOff as unknown as Record<string, { execute: (a: unknown) => Promise<unknown> }>).execute_command!.execute({}));
  ok(offOut === bigRaw, 'C8 off 反证：工具输出与原文逐字相等');
  ok(toolFoldStatsOf(faceOff).mode === 'off' && entryFoldStatsOf(faceOff).mode === 'off' && !('retrieve_tool_output' in (faceOff as object)),
    'C9 off 反证：两本账均 off、不注册回取工具');
  const snapOff = stepFoldSnapshotOf(faceOff);
  ok(JSON.stringify(snapOff) === JSON.stringify(emptyStepFoldSnapshot()),
    'C10 off 反证：步级折叠快照全 0（不编）', JSON.stringify(snapOff));

  // ══ D 步级归因（五源占比 + 折叠命中） ═════════════════════════════════════
  console.log('\nD 步级归因：五源 chars/tokens/share + 折叠命中增量/累计，从 0 行变正数行');
  const tStep = 't-step';
  putTask(db, tStep, stepTaskCtx(tStep));
  eq(readStepAttribution(ctxOf(db, tStep)).length, 0, 'D1 记录前：归因行数 = 0');

  // 步 1（本轮实测起点 promptTokens=27989）
  const snap1: StepFoldSnapshot = { ...emptyStepFoldSnapshot(), ...snapOn };
  const r1 = recordStepAttribution({
    db, taskId: tStep, step: 1, promptTokens: 27989, promptEstimated: false,
    ctxChars: ASSEMBLED_MSG_CHARS, completionTokens: 700, foldTotal: snap1, at: '2026-12-16T10:00:00.000Z',
  });
  ok(r1 === true, 'D2 步 1 落账返回 true');
  const rows1 = readStepAttribution(ctxOf(db, tStep));
  eq(rows1.length, 1, 'D3 记录后：归因行数 = 1（0 → 正数）');
  ok(Array.isArray((ctxOf(db, tStep).injection_bill as Record<string, unknown>)?.[STEP_ATTRIBUTION_FIELD]),
    `D3b 归因行挂在既有 injection_bill.${STEP_ATTRIBUTION_FIELD} 下（不另建键）`);
  const row1 = rows1[0]!;
  ok(row1.step === 1 && row1.promptTokens === 27989 && row1.promptEstimated === false, 'D4 步号/promptTokens 如实落账', JSON.stringify({ step: row1.step, p: row1.promptTokens }));
  eq(row1.chars, { tools: 3000, history: 8000, memory: 2000, knowledge: 1200, output: 2800 }, 'D5 五源 chars 与装配账同口径（output=700×4）');
  eq(Object.keys(row1.tokens).sort(), [...STEP_ATTRIBUTION_SOURCES].sort(), 'D6 五源 tokens 齐备（tools/history/memory/knowledge/output）');
  const shareSum = STEP_ATTRIBUTION_SOURCES.reduce((n, s) => n + row1.share[s], 0);
  ok(Math.abs(shareSum - 1) <= 0.002, 'D7 五源 share 之和 ≈ 1', String(shareSum));
  ok(row1.share.history > row1.share.tools && row1.share.history > 0, 'D8 history 占比最大（回放是主项）', JSON.stringify(row1.share));
  eq(row1.fold, snap1, 'D9 首行 fold=累计快照（基线全 0）');
  eq(row1.foldTotal, snap1, 'D10 首行 foldTotal=快照');
  ok(row1.fold.toolFoldedCalls === 1 && row1.fold.toolFoldedChars > 0, 'D11 折叠命中字段有值（toolFoldedCalls=1）', JSON.stringify(row1.fold));

  // 步 2（本轮实测后段 promptTokens=92313；上下文增长 6000 字计入 history；折叠累计增加一次）
  const snap2: StepFoldSnapshot = {
    ...snap1, toolCalls: snap1.toolCalls + 1, toolFoldedCalls: snap1.toolFoldedCalls + 1,
    toolRawChars: snap1.toolRawChars + bigRaw.length, toolFoldedChars: snap1.toolFoldedChars + onOut.length,
  };
  const r2 = recordStepAttribution({
    db, taskId: tStep, step: 2, promptTokens: 92313, promptEstimated: false,
    ctxChars: ASSEMBLED_MSG_CHARS + 6000, completionTokens: 2000, foldTotal: snap2, at: '2026-12-16T10:01:00.000Z',
  });
  ok(r2 === true, 'D12 步 2 落账返回 true');
  const rows2 = readStepAttribution(ctxOf(db, tStep));
  eq(rows2.length, 2, 'D13 步 2 后：归因行数 = 2');
  const row2 = rows2[1]!;
  eq(row2.chars.history, 14000, 'D14 步 2 history = 装配 8000 + run 内增长 6000');
  eq(row2.chars.output, 8000, 'D15 步 2 output = 2000×4');
  ok(row2.fold.toolFoldedCalls === 1 && row2.fold.toolFoldedChars === onOut.length,
    'D16 步 2 fold 为本步增量（1 次、折叠字符数=本次长度）', JSON.stringify(row2.fold));
  eq(row2.foldTotal, snap2, 'D17 步 2 foldTotal = 累计快照');
  ok(row2.share.history > row1.share.history, 'D18 步 2 history 占比上升（增长可归因）', `${row1.share.history} → ${row2.share.history}`);

  // ══ E 反证：无账单不造账 / 换 run 续写 / 滑窗 ════════════════════════════
  console.log('\nE 反证：无账单不造账（context_json 逐字不变）；换 run 重写账单续写归因行；滑窗上限');
  const tNoBill = 't-nobill';
  putTask(db, tNoBill, { foo: 1 });
  const beforeNoBill = JSON.stringify(ctxOf(db, tNoBill));
  const rNo = recordStepAttribution({
    db, taskId: tNoBill, step: 1, promptTokens: 1234, ctxChars: 100, completionTokens: 10, foldTotal: snap1,
  });
  eq(rNo, false, 'E1 无 injection_bill ⇒ 返回 false（不凭空造账单）');
  ok(JSON.stringify(ctxOf(db, tNoBill)) === beforeNoBill, 'E2 反证：无账单时 context_json 逐字不变');
  eq(recordStepAttribution({ db, taskId: 't-missing', step: 1, promptTokens: 1, foldTotal: snap1 }), false, 'E3 任务行不存在 ⇒ false（不建行）');

  // 换 run 重写账单：归因行续写不断链
  const freshBill = mkBill(tStep);
  ok(persistInjectionBill(db, tStep, freshBill) === true, 'E4 换 run 重写账单成功');
  const afterRewrite = readStepAttribution(ctxOf(db, tStep));
  eq(afterRewrite.length, 2, 'E5 换 run 重写账单后归因行仍在（续写，不断链）');
  ok(JSON.stringify(afterRewrite.map((r) => r.promptTokens)) === JSON.stringify([27989, 92313]), 'E6 续写内容逐字保留');

  // 滑窗：超过 STEP_ATTRIBUTION_MAX_ROWS 丢最旧
  const tSlide = 't-slide';
  putTask(db, tSlide, stepTaskCtx(tSlide));
  for (let i = 1; i <= STEP_ATTRIBUTION_MAX_ROWS + 5; i++) {
    recordStepAttribution({ db, taskId: tSlide, step: i, promptTokens: 1000 + i, ctxChars: ASSEMBLED_MSG_CHARS, completionTokens: 0, foldTotal: snap1 });
  }
  const slideRows = readStepAttribution(ctxOf(db, tSlide));
  eq(slideRows.length, STEP_ATTRIBUTION_MAX_ROWS, `E7 滑窗上限 ${STEP_ATTRIBUTION_MAX_ROWS} 行（不把 context_json 撑大）`);
  eq(slideRows[slideRows.length - 1]!.step, STEP_ATTRIBUTION_MAX_ROWS + 5, 'E8 滑窗保留最新一行');

  // ══ F 收口汇总（execution_metrics.token_breakdown.step_attribution） ═════
  console.log('\nF 收口汇总：token_breakdown.step_attribution 有值；无归因行时形状逐字不变');
  const tb = { ...ledgerFromChars({ system: 100, tools: 200 }), trimmedChars: emptyTokenChars(), budgetTokens: 100000, overBudget: false };
  writeExecutionMetrics(db, tStep, {
    archetype: 'code', stepsUsed: 2, totalTokens: 5000, hasDeliverable: true, tokenBreakdown: tb,
    toolFold: { mode: after.mode, calls: after.calls, foldedCalls: after.foldedCalls, rawChars: after.rawChars, foldedChars: after.foldedChars },
  });
  const em = ctxOf(db, tStep).execution_metrics as { token_breakdown?: Record<string, unknown>; tool_fold?: Record<string, unknown> };
  const sum = em.token_breakdown?.step_attribution as {
    steps?: number; firstPromptTokens?: number; lastPromptTokens?: number; peakPromptTokens?: number;
    share?: Record<string, number>; fold?: StepFoldSnapshot;
  } | undefined;
  ok(!!sum && sum.steps === 2 && sum.firstPromptTokens === 27989 && sum.lastPromptTokens === 92313 && sum.peakPromptTokens === 92313,
    'F1 汇总有值：steps=2 / first=27989 / last=92313 / peak=92313', JSON.stringify(sum));
  ok(!!sum?.share && STEP_ATTRIBUTION_SOURCES.every((s) => typeof sum.share![s] === 'number'), 'F2 汇总带末行五源占比');
  eq(sum?.fold, snap2, 'F3 汇总的 fold = 步级折叠累计总账');
  ok(em.tool_fold?.mode === 'on' && Number(em.tool_fold?.foldedCalls) === 1, 'F4 execution_metrics.tool_fold 不再是 off/全 0', JSON.stringify(em.tool_fold));

  // 反证：无归因行的任务，token_breakdown 形状逐字不变（不多一个键）
  const tPlain = 't-plain';
  putTask(db, tPlain, {});
  writeExecutionMetrics(db, tPlain, { archetype: 'code', stepsUsed: 1, totalTokens: 10, hasDeliverable: false, tokenBreakdown: tb });
  const emPlain = ctxOf(db, tPlain).execution_metrics as { token_breakdown?: Record<string, unknown> };
  ok(!!emPlain.token_breakdown && !('step_attribution' in emPlain.token_breakdown), 'F5 反证：无归因行 ⇒ token_breakdown 形状逐字不变（无 step_attribution 键）');

  // 纯函数边界：buildStepAttributionRow 缺账不编 0
  const bare = buildStepAttributionRow({ step: 1, promptTokens: 0, at: '' });
  ok(STEP_ATTRIBUTION_SOURCES.every((s) => bare.chars[s] === 0 && bare.tokens[s] === 0 && bare.share[s] === 0), 'F6 缺账 ⇒ 五源全 0（不编）');
  eq(summarizeStepAttribution([]), null, 'F7 summarizeStepAttribution([]) ⇒ null');
  eq(stepFoldDeltaOf(snap1, snap1), emptyStepFoldSnapshot(), 'F8 同快照 ⇒ 步增量全 0');
  eq(stepFoldDeltaOf(snap1, snap2), snap1, 'F9 本 run 重置（累计变小）⇒ 以全 0 为基线');

  // ══ G 受控大工具输出夹具：改动前(off) vs 改动后(on) promptTokens / 折叠字符数 ═
  console.log('\nG 受控大工具输出夹具：同一份 9.4k 字工具输出，off vs on 的上下文 promptTokens 与折叠字符数');
  const offChars = ASSEMBLED_MSG_CHARS + bigRaw.length;        // 改动前：工具输出原样进上下文
  const onChars = ASSEMBLED_MSG_CHARS + onOut.length;          // 改动后：工具输出折叠后进上下文
  const offTokens = estimateTokensFromChars(offChars);
  const onTokens = estimateTokensFromChars(onChars);
  const savedChars = bigRaw.length - onOut.length;
  ok(onChars < offChars && onTokens < offTokens, 'G1 改动后单步上下文估算 promptTokens 更小',
    `off=${offTokens} → on=${onTokens}（chars ${offChars}→${onChars}）`);
  ok(savedChars > 0 && after.rawChars - after.foldedChars === savedChars,
    'G2 折叠字符数对账：rawChars − foldedChars = 原文 − 折叠文', `saved=${savedChars}`);

  // 4 步夹具（每步同一个大工具输出再进上下文）：看增长斜率而非单点
  const stepsN = 4;
  const offSeries: number[] = []; const onSeries: number[] = [];
  for (let i = 1; i <= stepsN; i++) {
    offSeries.push(estimateTokensFromChars(ASSEMBLED_MSG_CHARS + bigRaw.length * i));
    onSeries.push(estimateTokensFromChars(ASSEMBLED_MSG_CHARS + onOut.length * i));
  }
  const offGrowth = offSeries[stepsN - 1]! - offSeries[0]!;
  const onGrowth = onSeries[stepsN - 1]! - onSeries[0]!;
  ok(onGrowth < offGrowth, 'G3 4 步夹具：on 的 promptTokens 增长斜率明显低于 off', `off 增长 +${offGrowth} vs on 增长 +${onGrowth}`);
  console.log(`  [fixture] bigRaw=${bigRaw.length} chars/折叠后=${onOut.length} chars/省=${savedChars} chars（≈${estimateTokensFromChars(savedChars)} tokens）`);
  console.log(`  [fixture] 单步 promptTokens 估算 off=${offTokens} → on=${onTokens}（省 ${offTokens - onTokens}）`);
  console.log(`  [fixture] 4 步序列 off=${JSON.stringify(offSeries)} on=${JSON.stringify(onSeries)}`);

  // ══ H 阈值语义未动 ═══════════════════════════════════════════════════════
  console.log('\nH 阈值语义未动：ENTRY_FOLD_MIN_CHARS=1600、TOOL_FOLD_LIMITS 原值');
  ok(execCtxSrc.includes('export const ENTRY_FOLD_MIN_CHARS = 1600;'), 'H1 ENTRY_FOLD_MIN_CHARS 仍 = 1600（未另立阈值）');
  eq(TOOL_FOLD_LIMITS.minChars, 4000, 'H2 TOOL_FOLD_LIMITS.minChars 仍 = 4000');
  eq(
    { head: TOOL_FOLD_LIMITS.headLines, tail: TOOL_FOLD_LIMITS.tailLines, key: TOOL_FOLD_LIMITS.keyLines, json: TOOL_FOLD_LIMITS.maxJsonArrayItems, ret: TOOL_FOLD_LIMITS.maxRetrieveChars },
    { head: 40, tail: 40, key: 20, json: 20, ret: 12000 },
    'H3 TOOL_FOLD_LIMITS 其余常量原值',
  );
  // 本轮标识由载体自身派生（脚本文件名），不写轮次字面量（全量纪律：开新轮只改源码一处）。
  const roundId = path.basename(__filename).replace(/^rr_/, '').replace(/_s\d+\.ts$/, '');
  const cctxSrc = readSrc(`${CORE}/context-compaction.ts`);
  ok(cctxSrc.length > 0 && !cctxSrc.includes(roundId), 'H4 压缩实现文件未被本轮改动（阈值语义不变）');

  console.log(`\n[rr_zx_20261216_4_s3] ${pass} passed, ${fail} failed`);
  if (fail > 0) process.exit(1);
}

void main();
