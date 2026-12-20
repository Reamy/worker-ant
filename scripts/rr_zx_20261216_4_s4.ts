/**
 * zx_20261216_4 S4 步级模型路由实效化与步数校准回归（A）受控回归。
 *
 * 病根（本轮实测）：规划任务 `e50f27f6`（主模型 `deepseek-v4-pro`，capabilities 含 `reasoning`）
 *   步 2–5 机械步全部 `tier='pro' / fellBack=true`、`flashModel=null`——账上只看到「回落了」，
 *   看不出**为什么没走 flash**：是主模型含 reasoning 禁混跑（设计边界，C-4b），还是 ANS 辅助路
 *   没给出无 reasoning 便宜档（目录缺口）。两者处置截然不同（前者不得硬降档，后者要如实记缺口）。
 *
 * 治法（实事求是：不伪造降档）：
 *   · `step-model-router.ts`：`StepRouteRecord` 新增 `fallbackReason`（可读回落原因，旧账无此键按 null）；
 *     `StepTierModelSpec` 新增 `unavailableReason`，请求 flash 却无 flash 档时写进落账；
 *     `STEP_MODELS_EVENT_SQL` 增 `fell_back` / `fallback_reason` 两列可查。
 *   · `exec-step-routing.ts`：新增 `describeFlashUnavailable(proCapabilities, flashTier)` 出可读原因；
 *     `resolveFlashTier` 取档失败落 warn 日志（「为何取不到 flash 档」可查）；接线把原因传进 flash spec。
 *   · `agent-executor.ts:2489`：**同行内联**传 `proCapabilities: modelCapabilities`（保留 C-4b 原表达式、
 *     不改行数，守 R-75a < 4000）。
 *
 * 覆盖（真源直 import + 桩 LanguageModel，零网络零 LLM）：
 *   A 真源在册：判据/原因/接线/落账列（含 C-4b 表达式原样、agent-executor 行数 < 4000、能力口径仍排除 reasoning）。
 *   B 正例真降档：flash 可用且 pro 无 reasoning ⇒ 机械步 `tier='flash' / fellBack=false / fallbackReason=null`，
 *     真委派 flash；首步/重试升档 `fallbackReason=null`。
 *   C 反例如实回落：pro 含 reasoning ⇒ `fellBack=true` 且原因可读（含 reasoning / reasoning_content）；
 *     ANS 无可用便宜档 ⇒ `fellBack=true` 且原因指向 ANS 选型零命中；pro 本身 flash 族 ⇒ `fellBack=false`
 *     但原因仍入账；缺 unavailableReason 时有兜底可读文案。
 *   D 真库落账：`context_json.step_models.steps[].fallbackReason` 落库可读回；事件 SQL 两列真跑可查。
 *   E 取档留痕：`resolveFlashTier` 正常/缺字段/抛错/缺价 四态；请求口径与 `auxModelRequest()` 逐字一致。
 *   F 步数校准回归：本轮 30 步 / 估算 62 步（规划档封顶 60）与 task_estimate 样本
 *     （S1 83→125 / S2 99→169 / S3 106→179 / S4 87→151）+ `resolveMaxSteps` 取大/ceil/续额/里程碑边界
 *     + `grantStepBudgetOnCapHit` / `shouldAutoResumeOnStepCap` / `recordStepCapHit` 行为保留。
 *   G ANS 目录清点（`data/ans-server.db` 在则只读清点，不在跳过不判失败）。
 *
 * 纪律：判据文案不含失败字形；不新增表、不另造真源；旧行为逐字不变（字段为可选新增）。
 */
import { liveDbAccessAllowed, liveDbSkipLine } from './lib/live-db-guard.js';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  createStepRoutedModel,
  appendStepModelRecord,
  readStepModelsRecord,
  stepModelCheckLine,
  STEP_MODELS_EVENT_SQL,
  type StepRouteRecord,
  type StepTierModelSpec,
} from '../apps/worker-ant-desktop/src/main/core/step-model-router.js';
import {
  describeFlashUnavailable,
  flashCompatibleWithPro,
  resolveFlashTier,
  wireStepRoutedModel,
  type FlashTierEndpoint,
} from '../apps/worker-ant-desktop/src/main/core/exec-step-routing.js';
import { auxModelRequest } from '../apps/worker-ant-desktop/src/main/core/model-request.js';
import {
  resolveMaxSteps,
  planProfileBaseMaxSteps,
  capPlanProfileMaxSteps,
  grantStepBudgetOnCapHit,
  shouldAutoResumeOnStepCap,
  recordStepCapHit,
  stepsCapReached,
  resolveGrantLimit,
  STEP_CAP_GRANT_LIMIT,
} from '../apps/worker-ant-desktop/src/main/core/step-budget.js';
import { PAUSE_REASON_QUALITY_BELOW_BAR } from '../apps/worker-ant-desktop/src/main/core/pause-reason.js';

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

// ── 桩 LanguageModel（与 rr_zx_20261209_1_s4 同款：真流分片，finish 带 usage）───────────────
interface FakeCall { prompt: unknown }
function fakeTierModel(name: string, calls: FakeCall[]): { spec: StepTierModelSpec; model: never } {
  const spec: StepTierModelSpec = {
    model: {
      provider: 'rr-fake',
      modelId: name,
      specificationVersion: 'v1',
      defaultObjectGenerationMode: 'tool',
      doStream: async (options: unknown) => {
        calls.push({ prompt: options });
        const chunks = [
          { type: 'text-delta', textDelta: 'ok' },
          { type: 'finish', finishReason: 'stop', usage: { promptTokens: 1000, completionTokens: 500 } },
        ];
        const stream = new ReadableStream<unknown>({
          start(c) { for (const ch of chunks) c.enqueue(ch); c.close(); },
        });
        return { stream } as never;
      },
      doGenerate: async () => ({}) as never,
    } as never,
    name,
    price: { input: 1, output: 2 },
  };
  return { spec, model: spec.model as never };
}

const userMsg = (text: string) => ({ role: 'user', content: [{ type: 'text', text }] });
const toolCallMsg = (names: string[]) => ({
  role: 'assistant',
  content: names.map((n, i) => ({ type: 'tool-call', toolCallId: `tc-${i}`, toolName: n, args: {} })),
});
const toolResultMsg = (name: string) => ({ role: 'tool', content: [{ type: 'tool-result', toolCallId: 'tc-0', toolName: name, result: {} }] });

/** 消费整条流（TransformStream 的 transform 只在读流时跑，不消费 ⇒ finish 不结算）。 */
const consume = async (r: unknown): Promise<number> => {
  let n = 0;
  for await (const _ch of (r as { stream: ReadableStream<unknown> }).stream) n += 1;
  return n;
};

async function main(): Promise<void> {
  const routerSrc = readSrc(`${CORE}/step-model-router.ts`);
  const routingSrc = readSrc(`${CORE}/exec-step-routing.ts`);
  const execSrc = readSrc(`${CORE}/agent-executor.ts`);

  // ══ A 真源在册（静态结构事实）═══════════════════════════════════════════════
  console.log('\nA 真源在册：判据/原因/接线/落账列');
  ok(/export function describeFlashUnavailable/.test(routingSrc), 'A1 exec-step-routing 导出 describeFlashUnavailable（可读原因唯一真源）');
  ok(routingSrc.includes('if (!flashCompatibleWithPro(proCapabilities))'),
    'A2 原因判据复用 flashCompatibleWithPro（不另立第二套 reasoning 判据）');
  ok(routingSrc.includes("禁 flash 降档以防 reasoning_content 回放 400"),
    'A3 reasoning 原因文案明说 400 回放边界（不是故障、不得硬降档）');
  ok(routingSrc.includes('unavailableReason: describeFlashUnavailable(opts.proCapabilities, opts.flashTier)'),
    'A4 接线把可读原因传进 flash spec（wireStepRoutedModel 一处）');
  ok(/flashTier: flashCompatibleWithPro\(modelCapabilities\) \? flashTier : null/.test(execSrc),
    'A5 C-4b 原表达式原样保留（thinking ⇒ null）');
  const c4bLine = execSrc.split('\n').find((l) => l.includes('flashTier: flashCompatibleWithPro(modelCapabilities) ? flashTier : null')) ?? '';
  ok(c4bLine.includes('proCapabilities: modelCapabilities'),
    'A6 同一行内联传 proCapabilities: modelCapabilities（不改行数）');
  const execLines = execSrc.split('\n').length;
  ok(execLines < 4000, 'A7 agent-executor 行数仍守 R-75a < 4000', `lines=${execLines}`);
  ok(routerSrc.includes('fallbackReason') && routerSrc.includes('unavailableReason'),
    'A8 step-model-router 落账字段 fallbackReason + spec.unavailableReason 在册');
  ok(STEP_MODELS_EVENT_SQL.includes("'$.fallbackReason'") && STEP_MODELS_EVENT_SQL.includes('AS fallback_reason')
    && STEP_MODELS_EVENT_SQL.includes('AS fell_back'),
    'A9 STEP_MODELS_EVENT_SQL 增 fell_back / fallback_reason 可查');
  const auxReq = auxModelRequest();
  ok(auxReq.capabilities.includes('chat') && auxReq.excludeCapabilities.includes('reasoning') && auxReq.preferRemote === true,
    'A10 辅助路口径仍 chat + exclude reasoning + preferRemote（flash 档需求面未漂）',
    JSON.stringify(auxReq));

  // ══ B 正例：机械步真降档（flash 可用且 pro 无 reasoning）═══════════════════════
  console.log('\nB 正例：flash 可用 ⇒ 机械步真走 flash（tier=flash, fellBack=false）');
  const proCalls: FakeCall[] = [];
  const flashCalls: FakeCall[] = [];
  const pro = fakeTierModel('glm-5.3-pro', proCalls);
  const flash = fakeTierModel('deepseek-v4-flash', flashCalls);
  const decisions: StepRouteRecord[] = [];
  const handle = createStepRoutedModel({
    pro: { ...pro.spec, name: 'glm-5.3-pro' } as StepTierModelSpec & { model: never; name: string },
    flash: flash.spec,
    cnyFactorOf: () => 7,
    onDecision: (rec) => decisions.push(rec),
  });
  const p1 = [userMsg('任务')] as never;
  const p2 = [userMsg('任务'), toolCallMsg(['read_file']), toolResultMsg('read_file')] as never;
  await consume(await handle.model.doStream({ prompt: p1 } as never));
  await consume(await handle.model.doStream({ prompt: p2 } as never));
  await consume(await handle.model.doStream({ prompt: p2 } as never)); // 同签名重试 ⇒ 升档

  ok(proCalls.length === 2 && flashCalls.length === 1, 'B1 委派分流正确（首步 pro + 重试升档 pro；机械步 flash）',
    `pro=${proCalls.length} flash=${flashCalls.length}`);
  const r1 = decisions[0];
  const r2 = decisions[1];
  const r3 = decisions[2];
  ok(r1?.step === 1 && r1?.tier === 'pro' && r1?.reason === 'hard_default' && r1?.fallbackReason === null,
    'B2 首步（难步）pro ∧ fallbackReason=null（非回落）', JSON.stringify({ tier: r1?.tier, reason: r1?.reason, fallbackReason: r1?.fallbackReason }));
  ok(r2?.step === 2 && r2?.tier === 'flash' && r2?.fellBack === false && r2?.model === 'deepseek-v4-flash'
    && r2?.reason === 'mechanical' && r2?.fallbackReason === null,
    'B3 ★正例：机械步真降档 tier=flash / fellBack=false / fallbackReason=null',
    JSON.stringify({ tier: r2?.tier, model: r2?.model, fellBack: r2?.fellBack, fallbackReason: r2?.fallbackReason }));
  ok(r3?.attempt === 2 && r3?.tier === 'pro' && r3?.reason === 'retry_upgrade' && r3?.fallbackReason === null,
    'B4 重试升档 pro（请求档位本为 pro）fallbackReason=null', JSON.stringify({ tier: r3?.tier, reason: r3?.reason }));
  ok(flashCalls.length === 1 && flashCalls[0]?.prompt != null, 'B5 机械步真委派到 flash 模型（非仅记账）');

  // 接线层 modelId 能看出 flash 档在位（不真发网络请求）
  const flashEndpoint: FlashTierEndpoint = {
    url: 'https://example.invalid/v1', apiKey: 'k', name: 'deepseek-v4-flash',
    price: { input: 1, output: 2 },
  };
  const wiredOk = wireStepRoutedModel({
    db: { prepare: () => ({ run: () => undefined, get: () => undefined }) } as never,
    taskId: 'rr-s4-wire-ok', projectId: 'rr-s4', runId: 'rr-run-wire',
    provider: { chat: () => pro.model as never }, modelName: 'glm-5.3-pro',
    inputPricePer1k: 1, outputPricePer1k: 2, cnyFactorOf: () => 7,
    flashTier: flashEndpoint, proCapabilities: ['chat', 'code', 'streaming'],
  });
  ok(String(wiredOk?.modelId ?? '').includes('flash=deepseek-v4-flash'),
    'B6 接线（pro 无 reasoning + flash 在位）模型带上 flash 档名', String(wiredOk?.modelId));
  const wiredBlocked = wireStepRoutedModel({
    db: { prepare: () => ({ run: () => undefined, get: () => undefined }) } as never,
    taskId: 'rr-s4-wire-blocked', projectId: 'rr-s4', runId: 'rr-run-wire',
    provider: { chat: () => pro.model as never }, modelName: 'deepseek-v4-pro',
    inputPricePer1k: 1, outputPricePer1k: 2, cnyFactorOf: () => 7,
    // C-4b：pro 含 reasoning ⇒ 执行体传 flashTier=null
    flashTier: flashCompatibleWithPro(['chat', 'reasoning']) ? flashEndpoint : null,
    proCapabilities: ['chat', 'reasoning'],
  });
  ok(String(wiredBlocked?.modelId ?? '').includes('flash=none'),
    'B7 接线（pro 含 reasoning，C-4b 传 null）模型无 flash 档（保持全 pro）', String(wiredBlocked?.modelId));

  // ══ C 反例：不可降档如实回落 + 原因可读 ═════════════════════════════════════
  console.log('\nC 反例：不可降档 ⇒ fellBack=true 且原因可读（不伪造降档）');
  const reasonReasoning = describeFlashUnavailable(['chat', 'function-calling', 'code', 'reasoning', 'streaming'], null);
  const reasonAns = describeFlashUnavailable(['chat', 'code'], null);
  ok(typeof reasonReasoning === 'string' && reasonReasoning.includes('reasoning') && reasonReasoning.includes('reasoning_content'),
    'C1 pro 含 reasoning ⇒ 可读原因点名 reasoning / reasoning_content 400 边界', String(reasonReasoning));
  ok(typeof reasonAns === 'string' && reasonAns.includes('ANS') && reasonAns.includes('无 reasoning'),
    'C2 ANS 取不到档 ⇒ 可读原因指向 auxModelRequest 零命中/解析失败', String(reasonAns));
  ok(describeFlashUnavailable(['chat', 'code'], flashEndpoint) === null,
    'C3 flash 档在位 ⇒ 无回落原因（null）');
  ok(describeFlashUnavailable(null, flashEndpoint) === null, 'C4 能力未知 + flash 在位 ⇒ null（不编原因）');

  const fbCalls: FakeCall[] = [];
  const fbPro = fakeTierModel('glm-5.3-pro', fbCalls);
  const mkFallback = (proName: string, unavailableReason?: string | null) => {
    const dec: StepRouteRecord[] = [];
    const h = createStepRoutedModel({
      pro: { ...fbPro.spec, name: proName } as StepTierModelSpec & { model: never; name: string },
      flash: unavailableReason === undefined
        ? { model: null, name: null, price: null }
        : { model: null, name: null, price: null, unavailableReason },
      onDecision: (r) => dec.push(r),
    });
    return { h, dec };
  };

  // C5：pro 含 reasoning 禁混跑（本轮 e50f27f6 的真实情形）
  const c5 = mkFallback('deepseek-v4-pro', reasonReasoning);
  await consume(await c5.h.model.doStream({ prompt: p2 } as never));
  const rc5 = c5.dec[0];
  ok(rc5?.tier === 'pro' && rc5?.fellBack === true && rc5?.model === 'deepseek-v4-pro'
    && rc5?.fallbackReason === reasonReasoning && String(rc5?.fallbackReason ?? '').includes('reasoning'),
    'C5 ★反例：pro 含 reasoning ⇒ 机械步回落 pro，fellBack=true 且 fallbackReason 可读',
    JSON.stringify({ tier: rc5?.tier, fellBack: rc5?.fellBack, fallbackReason: rc5?.fallbackReason }));

  // C6：ANS 无可用便宜档（pro 非 reasoning）
  const c6 = mkFallback('glm-5.3-pro', reasonAns);
  await consume(await c6.h.model.doStream({ prompt: p2 } as never));
  const rc6 = c6.dec[0];
  ok(rc6?.tier === 'pro' && rc6?.fellBack === true && rc6?.fallbackReason === reasonAns,
    'C6 ★反例：ANS 无无 reasoning 便宜档 ⇒ 回落 pro，fellBack=true 且原因指向 ANS 选型',
    JSON.stringify({ fellBack: rc6?.fellBack, fallbackReason: rc6?.fallbackReason }));

  // C7：pro 本身即 flash 族（M2′ 口径：fellBack=false 但原因仍入账）
  const c7 = mkFallback('deepseek-v4-flash', reasonAns);
  await consume(await c7.h.model.doStream({ prompt: p2 } as never));
  const rc7 = c7.dec[0];
  ok(rc7?.tier === 'pro' && rc7?.fellBack === false && rc7?.model === 'deepseek-v4-flash'
    && typeof rc7?.fallbackReason === 'string' && rc7.fallbackReason.length > 0,
    'C7 pro 本身 flash 族 ⇒ fellBack=false（不虚报回落）∧ 原因仍入账可读',
    JSON.stringify({ tier: rc7?.tier, fellBack: rc7?.fellBack, fallbackReason: rc7?.fallbackReason }));

  // C8：缺 unavailableReason 时的兜底可读文案（不出现 undefined/空串）
  const c8 = mkFallback('glm-5.3-pro');
  await consume(await c8.h.model.doStream({ prompt: p2 } as never));
  const rc8 = c8.dec[0];
  ok(rc8?.fellBack === true && typeof rc8?.fallbackReason === 'string'
    && rc8.fallbackReason.includes('flash 档未配置可用模型'),
    'C8 缺原因入参 ⇒ 兜底可读文案（不落 undefined）', String(rc8?.fallbackReason));

  // ══ D 真库落账 + 事件 SQL ════════════════════════════════════════════════════
  console.log('\nD 落账：context_json.step_models.steps[].fallbackReason 可读回；事件 SQL 两列可查');
  const db = new DatabaseSync(':memory:');
  db.exec(`
CREATE TABLE wa_tasks (id TEXT PRIMARY KEY, context_json TEXT DEFAULT '{}');
CREATE TABLE wa_event_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT, event_id TEXT, event_type TEXT, aggregate_type TEXT,
  aggregate_id TEXT, aggregate_version INTEGER DEFAULT 1, payload TEXT, metadata TEXT DEFAULT '{}', occurred_at TEXT
);
`);
  db.prepare('INSERT INTO wa_tasks (id, context_json) VALUES (?, ?)').run('s4-rr-task', '{}');
  appendStepModelRecord(db as never, 's4-rr-task', { ...rc5!, runId: 'rr-run-s4' }, { flashModel: null });
  const back = readStepModelsRecord(db as never, 's4-rr-task');
  ok(back?.steps.length === 1 && back.steps[0]?.fallbackReason === reasonReasoning && back.steps[0]?.fellBack === true,
    'D1 context_json 落库可读回 fallbackReason（原有 tier/model/reason/fellBack 均在）',
    JSON.stringify({ tier: back?.steps[0]?.tier, model: back?.steps[0]?.model, reason: back?.steps[0]?.reason, fellBack: back?.steps[0]?.fellBack, fallbackReason: back?.steps[0]?.fallbackReason }));
  const rawRow = db.prepare("SELECT json_extract(context_json, '$.step_models.steps[0].fallbackReason') AS fr FROM wa_tasks WHERE id = ?").get('s4-rr-task') as { fr?: string };
  ok(rawRow?.fr === reasonReasoning, 'D2 SQL json_extract 可直查 fallbackReason', String(rawRow?.fr));
  const checkLine = stepModelCheckLine(db as never, 's4-rr-task');
  ok(!!checkLine && checkLine.startsWith('[INFO] 步级模型'), 'D3 收口行仍可生成（旧口径未被破坏）', checkLine ?? 'null');
  db.prepare("INSERT INTO wa_event_log (event_id, event_type, aggregate_type, aggregate_id, payload, occurred_at) VALUES (?, 'task.step_model', 'task', ?, ?, ?)")
    .run('ev-s4-1', 's4-rr-task', JSON.stringify({ ...rc5!, runId: 'rr-run-s4' }), new Date().toISOString());
  const evRow = db.prepare(STEP_MODELS_EVENT_SQL).get('s4-rr-task') as { fell_back?: unknown; fallback_reason?: unknown; reason?: string } | undefined;
  ok(Number(evRow?.fell_back) === 1 && evRow?.fallback_reason === reasonReasoning && evRow?.reason === 'mechanical',
    'D4 事件流查询 SQL 返回 fell_back / fallback_reason（逐笔可查）', JSON.stringify(evRow));

  // ══ E resolveFlashTier 取档留痕（真函数 + 桩 ansClient）════════════════════════
  console.log('\nE resolveFlashTier：正常/缺字段/抛错/缺价 四态 + 请求口径');
  const seenReqs: unknown[] = [];
  const mkAns = (reply: Record<string, unknown> | (() => Promise<never>)) => ({
    getOptimalModel: async (o: unknown) => {
      seenReqs.push(o);
      if (typeof reply === 'function') return reply();
      return reply;
    },
  });
  const ep = await resolveFlashTier(mkAns({ url: 'https://x/v1', api_key: 'k', model_name: 'qwen-c', input_price_per_1k: 0.5, output_price_per_1k: 1.5 }));
  ok(ep?.name === 'qwen-c' && ep?.price.input === 0.5 && ep?.price.output === 1.5,
    'E1 正常回包 ⇒ FlashTierEndpoint（价格照实）', JSON.stringify(ep));
  const epNoPrice = await resolveFlashTier(mkAns({ url: 'https://x/v1', api_key: 'k', model_name: 'qwen-c' }));
  ok(epNoPrice?.name === 'qwen-c' && epNoPrice?.price.input === null && epNoPrice?.price.output === null,
    'E2 缺价 ⇒ 价格 null（不编 0）', JSON.stringify(epNoPrice?.price));
  const epMissing = await resolveFlashTier(mkAns({ url: 'https://x/v1', model_name: 'qwen-c' }));
  ok(epMissing === null, 'E3 缺 api_key ⇒ null（回落 pro）');
  const epThrow = await resolveFlashTier(mkAns(() => Promise.reject(new Error('ANS down'))));
  ok(epThrow === null, 'E4 ANS 抛错 ⇒ null（永不 reject）');
  const req0 = JSON.stringify(seenReqs[0]);
  ok(req0 === JSON.stringify(auxModelRequest()),
    'E5 取档请求与 auxModelRequest() 逐字一致（排除 reasoning 的唯一口径）', req0);

  // ══ F 步数校准回归（resolveMaxSteps + 本轮 30/62 与 task_estimate 样本）══════════
  console.log('\nF 步数校准回归：resolveMaxSteps / 规划档 / 续额 / 里程碑边界 + 既有三函数行为保留');
  // 样本来源（data/worker-ant-server.db 真库 context_json，2026-12-16 本轮）：
  //   e50f27f6 规划任务：task_estimate.steps=62、plan_profile=1、max_steps=60、实跑 30 步
  const planRaw = resolveMaxSteps(40, 1.0, 62); // max(40, ceil(62*1.5)=93) = 93
  const planCapped = capPlanProfileMaxSteps(true, planRaw);
  ok(planRaw === 93, 'F1 估算 62 步 ⇒ 右项 ceil(62×1.5)=93（大于 base）', `raw=${planRaw}`);
  ok(planProfileBaseMaxSteps(true, 40) === 40 && planCapped === 60,
    'F2 规划档：base≥40、封顶 60 ⇒ max_steps=60（与 e50f27f6 落账 60 一致）', `capped=${planCapped}`);
  ok(!stepsCapReached(planCapped, 30) && planCapped > 30,
    'F3 本轮实跑 30 步 < 上限 60（未撞顶，校准回归样本成立）', `steps=30 max=${planCapped}`);
  // task_estimate 样本（同轮里程碑任务：estSteps=task_estimate.steps、milestoneCount 来自 title 的 S 号数）
  eq(resolveMaxSteps(40, 1.0, 83, 0, 1), 125, 'F4 样本 S1：83 步/1 里程碑 ⇒ 125（ceil(124.5)）');
  eq(resolveMaxSteps(40, 1.0, 99, 0, 2), 169, 'F5 样本 S2：99 步/2 里程碑 ⇒ 169（149+20）');
  eq(resolveMaxSteps(40, 1.0, 106, 0, 2), 179, 'F6 样本 S3：106 步/2 里程碑 ⇒ 179（159+20）');
  eq(resolveMaxSteps(40, 1.0, 87, 0, 2), 151, 'F7 样本 S4：87 步/2 里程碑 ⇒ 151（131+20）');
  // 边界：无估时/负估时 ⇒ 右项 0（不编默认步数）
  eq(resolveMaxSteps(40, 1.0, 0), 40, 'F8 无估时 ⇒ 回落 round(base×mult)=40（不兜底造步数）');
  eq(resolveMaxSteps(40, 1.0, -5), 40, 'F9 负估时 ⇒ 右项 0，max 落 base');
  eq(resolveMaxSteps(40, 1.25, 0), 50, 'F10 项目规模系数 1.25 ⇒ 50');
  eq(resolveMaxSteps(40, 1.5, 0), 60, 'F11 项目规模系数 1.5 ⇒ 60');
  eq(resolveMaxSteps(100, 1.5, 10), 150, 'F12 取大：base 项大时取左（150 > ceil(15)）');
  eq(resolveMaxSteps(0, 1.0, 1), 2, 'F13 ceil 边界：est=1 ⇒ 2');
  eq(resolveMaxSteps(0, 1.0, 2), 3, 'F14 ceil 边界：est=2 ⇒ 3');
  eq(resolveMaxSteps(0, 1.0, 61), 92, 'F15 ceil 边界：est=61 ⇒ 92（91.5 上取整）');
  // 续额：加在取大结果之上，不复与它取大
  eq(resolveMaxSteps(40, 1.0, 62, 20), 113, 'F16 续额 +20 加在 93 之上 ⇒ 113（不复取大）');
  eq(resolveMaxSteps(40, 1.0, 0, -10), 40, 'F17 非正续额被忽略');
  eq(resolveMaxSteps(40, 1.0, 0, Number.NaN), 40, 'F18 NaN 续额被忽略');
  eq(resolveMaxSteps(40, 1.0, 0, 12.2), 53, 'F19 续额向上取整（ceil 12.2=13）');
  // 里程碑额外补偿：每额外里程碑 +20，上限 5 个（+100）
  eq(resolveMaxSteps(40, 1.0, 0, 0, 0), 40, 'F20 0 里程碑 ⇒ 不补');
  eq(resolveMaxSteps(40, 1.0, 0, 0, 1), 40, 'F21 单里程碑 ⇒ 不补');
  eq(resolveMaxSteps(40, 1.0, 0, 0, 2), 60, 'F22 2 里程碑 ⇒ +20');
  eq(resolveMaxSteps(40, 1.0, 0, 0, 6), 140, 'F23 6 里程碑 ⇒ +100（5 个额外封顶）');
  eq(resolveMaxSteps(40, 1.0, 0, 0, 99), 140, 'F24 99 里程碑 ⇒ 仍 +100（有界，不抬成无限）');
  // 规划档基/封顶
  eq(planProfileBaseMaxSteps(true, 25), 40, 'F25 规划档 base 下限 40');
  eq(planProfileBaseMaxSteps(false, 25), 25, 'F26 非规划档 base 原样');
  eq(planProfileBaseMaxSteps(true, 80), 80, 'F27 规划档 base 较大时取原值');
  eq(capPlanProfileMaxSteps(true, 93), 60, 'F28 规划档封顶 60');
  eq(capPlanProfileMaxSteps(true, 45), 45, 'F29 规划档未超 60 时原样');
  eq(capPlanProfileMaxSteps(false, 93), 93, 'F30 非规划档不封顶');

  // 既有三函数保留且行为不变
  console.log('  保留三函数行为（grantStepBudgetOnCapHit / shouldAutoResumeOnStepCap / recordStepCapHit）');
  const gctx: Record<string, unknown> = {};
  const g1 = grantStepBudgetOnCapHit(gctx, 60);
  const g2 = grantStepBudgetOnCapHit(gctx, 60);
  const g3 = grantStepBudgetOnCapHit(gctx, 60);
  const g4 = grantStepBudgetOnCapHit(gctx, 60);
  ok(g1.granted && g1.grantedSteps === 60 && g1.grants === 1 && g2.granted && g3.granted && g4.granted === false && g4.bonus === 180,
    'F31 撞顶续额有界：至多 3 次（3×60=180），第 4 次 granted=false', JSON.stringify({ g4 }));
  ok(grantStepBudgetOnCapHit({}, 0).granted === false, 'F32 基础上限非正 ⇒ 不发续额');
  ok(resolveGrantLimit({}) === STEP_CAP_GRANT_LIMIT && resolveGrantLimit({ step_cap_grant_limit: 2 }) === 2
    && resolveGrantLimit({ step_cap_grant_limit: 99 }) === 9,
    'F33 续额次数可配且夹在 0..9（99 ⇒ 9）');
  const gctx2: Record<string, unknown> = { step_cap_grant_limit: 1 };
  ok(grantStepBudgetOnCapHit(gctx2, 60).granted === true && grantStepBudgetOnCapHit(gctx2, 60).granted === false,
    'F34 自定义续额次数生效（limit=1 只发一次）');

  ok(shouldAutoResumeOnStepCap({}).due === false, 'F35 无撞顶账 ⇒ 不自动续跑');
  const hitCtx = (extra: Record<string, unknown> = {}): Record<string, unknown> => ({
    step_cap_hit: { resume_bonus: 60, auto_resumed: false },
    step_cap_grants: 1,
    pause_reason: PAUSE_REASON_QUALITY_BELOW_BAR,
    ...extra,
  });
  ok(shouldAutoResumeOnStepCap(hitCtx()).due === true, 'F36 撞顶 + 我发过续额 + 停因撞顶 ⇒ 自动续跑');
  ok(shouldAutoResumeOnStepCap(hitCtx({ pause_reason: 'user_cancelled' })).due === false,
    'F37 停因非撞顶 ⇒ 不替人自动续跑');
  ok(shouldAutoResumeOnStepCap(hitCtx({ step_cap_grants: 9 })).due === false, 'F38 续额次数超上限 ⇒ 不续跑');
  ok(shouldAutoResumeOnStepCap({
    step_cap_hit: { resume_bonus: 60, auto_resumed: true }, step_cap_grants: 1,
    pause_reason: PAUSE_REASON_QUALITY_BELOW_BAR,
  }).due === false, 'F39 已自动续跑过 ⇒ 不重复拉起');
  ok(shouldAutoResumeOnStepCap({ step_cap_hit: { resume_bonus: 0 }, step_cap_grants: 1, pause_reason: PAUSE_REASON_QUALITY_BELOW_BAR }).due === false,
    'F40 未发续额 ⇒ 不续跑');

  const hctx: Record<string, unknown> = {};
  const h1 = recordStepCapHit(hctx, { maxSteps: 93, stepCount: 93, stepBudgetBonus: 0 });
  const h2 = recordStepCapHit(hctx, { maxSteps: 186, stepCount: 186, stepBudgetBonus: 93 });
  ok(h1.baseForGrant === 93 && h2.baseForGrant === 93 && h2.grant.grantedSteps === 93 && h2.grant.bonus === 186,
    'F41 撞顶落账：base_max_steps 不随复利抬高（两次均 93，续额累计 186）',
    JSON.stringify({ h1: h1.baseForGrant, h2: h2.baseForGrant, bonus: h2.grant.bonus }));
  ok(stepsCapReached(60, 60) === true && stepsCapReached(60, 59) === false && stepsCapReached(0, 100) === false,
    'F42 stepsCapReached 语义保留（>= maxSteps 才算已撞顶）');

  // ══ G ANS 目录清点（本地库在则只读清点，不在跳过不判失败）══════════════════════
  console.log('\nG ANS 目录无 reasoning 便宜档清点（只读；库不在则跳过）');
  try {
    const ansDbPath = path.join(ROOT, 'data', 'ans-server.db');
    if (!fs.existsSync(ansDbPath)) {
      console.log('  note data/ans-server.db 不存在，跳过 ANS 目录清点');
    } else if (!liveDbAccessAllowed()) {
      console.log(liveDbSkipLine('G ANS 目录清点'));
    } else {
      const adb = new DatabaseSync(ansDbPath, { readOnly: true });
      try {
        const rows = adb.prepare('SELECT name, capabilities FROM ans_ai_models').all() as Array<{ name?: string; capabilities?: string }>;
        let cands = 0;
        for (const r of rows) {
          try {
            const caps = JSON.parse(String(r.capabilities ?? '[]')) as unknown;
            if (Array.isArray(caps) && caps.includes('chat') && !caps.includes('reasoning')) cands += 1;
          } catch { /* 坏行跳过 */ }
        }
        ok(rows.length > 0 && cands > 0,
          'G1 ANS 目录存在无 reasoning 的 chat 候选便宜档（正例前提在目录侧成立）', `models=${rows.length} cands=${cands}`);
        const pro = rows.find((r) => r.name === 'deepseek-v4-pro');
        const proCaps = pro ? String(pro.capabilities ?? '') : '';
        ok(proCaps.includes('reasoning'),
          'G2 本轮主模型 deepseek-v4-pro 能力含 reasoning ⇒ C-4b 判据禁 flash 属设计边界（非故障）', proCaps.slice(0, 80));
      } finally { adb.close(); }
    }
  } catch (e) {
    console.log(`  note ANS 目录清点跳过：${e instanceof Error ? e.message : String(e)}`);
  }

  console.log(`\n[rr_zx_20261216_4_s4] ${pass} passed, ${fail} failed`);
  if (fail > 0) process.exit(1);
}

void main();
