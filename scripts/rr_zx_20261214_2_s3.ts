/**
 * zx_20261214_2 S3 受控复跑 —— 模型选型「执行期换路可感知」：chip 跟随实际在用模型刷新。
 *
 * 判据（对应方案 §S3「验收（机检）」四条）：
 *   P-1 换路留痕：喂「主端点探活失败 → tier2 换路」夹具（`globalThis.fetch` 只认 `t2.`/`t3.`），
 *       落库 `context_json.model_selection.model` **与换路后 `modelResult.model_name` 一致**，
 *       且**不是**首选那个被换走的模型（主端点那个）。
 *   R-1 chip 刷新：`shouldRefetchOnStepModel(已有选型, 换路信号)` 为真；`useModelSelectionRefresh.onStepModel`
 *       把**事件本身**交给该判定（真触发 `tryFetch` ⇒ `task:modelSelection` 补读）。
 *   N-1 不无谓重复：未发生换路时 `shouldRefetchOnStepModel` **仍只在 `current == null` 为真**
 *       （普通按档路由不补读，守 `MAX_TRIES` 棘轮）。
 *   T-1 文案同源：换路后的 `modelSelection.reason` 与 `formatModelSelectionReason` 逐字一致，
 *       且全仓 `策略来源=` 只在 `formatModelSelectionReason` 一处出现（不出现第二份「为什么」文案）。
 *   K-1 形状不增：落库对象**不新增**任何换路/补读类字段（仍是 `context_json.model_selection` 单键）。
 *
 * 纪律：断言文案不含失败字形「✗」（run-rr-all 以「✗」计失败记号）。
 */
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  formatModelSelectionReason,
  isStepModelSwapSignal,
  persistModelSelection,
  shouldRefetchOnStepModel,
  type ModelSelection,
} from '../apps/worker-ant-desktop/src/main/core/model-selection.js';
import { selectModelForTask, type AnsClientLike } from '../apps/worker-ant-desktop/src/main/core/exec-model-select.js';

import { installTaskDetailSourceRedirect } from './lib/task-detail-src.js';
installTaskDetailSourceRedirect();

type AnyDb = import('better-sqlite3').Database;

let pass = 0;
let fail = 0;
function ok(cond: boolean, label: string, detail?: string): void {
  if (cond) { pass++; console.log(`  PASS ${label}${detail ? ` — ${detail}` : ''}`); }
  else { fail++; console.error(`  FAIL ${label}${detail ? ` — ${detail}` : ''}`); }
}
function eq<T>(got: T, want: T, label: string): void {
  ok(got === want, label, `got=${JSON.stringify(got)} want=${JSON.stringify(want)}`);
}

const root = path.join(__dirname, '..');
const MS = 'apps/worker-ant-desktop/src/main/core/model-selection.ts';
const EMS = 'apps/worker-ant-desktop/src/main/core/exec-model-select.ts';
const REFRESH = 'apps/worker-ant-desktop/renderer/src/lib/model-selection-refresh.ts';
const PAGE = 'apps/worker-ant-desktop/renderer/src/pages/TaskDetailPage.tsx';
const IPC = 'apps/worker-ant-desktop/src/main/ipc/project.ipc.ts';
const read = (rel: string): string => fs.readFileSync(path.join(root, rel), 'utf-8');

/**
 * 选型夹具：只建 `selectModelForTask` 真会读写的表（逐列照抄既有 rr 夹具，不放宽）。
 * ⚠ 与既有夹具的唯一差别：要断言「落库」，故 `wa_tasks` 里**真插入那一行**（否则 UPDATE 影响 0 行，
 *   `json_set` 无处可写，"落库了没有"就成了一句空话）。
 */
const SCHEMA = `
CREATE TABLE wa_settings (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at TEXT DEFAULT (datetime('now')));
CREATE TABLE wa_tasks (id TEXT PRIMARY KEY, project_id TEXT, status TEXT DEFAULT 'pending', context_json TEXT DEFAULT '{}', created_at TEXT DEFAULT (datetime('now')), updated_at TEXT DEFAULT (datetime('now')));
CREATE TABLE wa_task_conversations (id TEXT PRIMARY KEY, task_id TEXT, role TEXT, content TEXT, token_count INTEGER DEFAULT 0, created_at TEXT DEFAULT (datetime('now')));
CREATE TABLE wa_im_channels (id TEXT PRIMARY KEY, channel_type TEXT, status TEXT DEFAULT 'active');
CREATE TABLE wa_im_conversations (id TEXT PRIMARY KEY, channel_id TEXT, external_user_id TEXT, direction TEXT, message_json TEXT, created_at TEXT DEFAULT (datetime('now')));
CREATE TABLE wa_im_notify_log (id TEXT PRIMARY KEY, project_id TEXT, task_id TEXT, kind TEXT, suppressed INTEGER DEFAULT 0, outcome TEXT DEFAULT '', detail TEXT DEFAULT '', at INTEGER);
`;
function mkDb(taskId: string): AnyDb {
  const d = new DatabaseSync(':memory:');
  d.exec(SCHEMA);
  d.prepare("INSERT INTO wa_im_channels (id, channel_type, status) VALUES ('ch1','wechat','active')").run();
  d.prepare('INSERT INTO wa_im_conversations (id, channel_id, external_user_id, direction, message_json) VALUES (?,?,?,?,?)')
    .run('c1', 'ch1', 'u1', 'inbound', JSON.stringify({ chat_type: 'direct' }));
  // 兄弟键兄弟命：先放一个别的键，验证 json_set 只动 model_selection 一个键（不整份覆写）。
  d.prepare('INSERT INTO wa_tasks (id, context_json) VALUES (?, ?)')
    .run(taskId, JSON.stringify({ task_goal: '不要被抹掉的目标', keep_me: 42 }));
  return d as unknown as AnyDb;
}

/** ANS 首选（主端点）+ 同 provider 备用（tier2）；探活只认 t2./t3. ⇒ 主端点必换路。 */
const MODEL_REPLY = {
  id: 'm-main', model_name: 'main-model', provider_id: 'pv-main', provider_name: '主供应商',
  url: 'https://main.example.com/v1', api_key: 'k', capabilities: ['chat', 'function-calling', 'code'],
  input_price_per_1k: 0.001, output_price_per_1k: 0.002, provider_currency: 'CNY',
  sameProviderFallback: {
    id: 'm-t2', model_name: 't2-model', provider_id: 'pv-main', provider_name: '主供应商',
    url: 'https://t2.example.com/v1', api_key: 'k2', capabilities: ['chat', 'function-calling', 'code'],
    input_price_per_1k: 0.001, output_price_per_1k: 0.002, provider_currency: 'CNY',
  },
};

async function main(): Promise<void> {
  // ───────────────────────── P-1 换路留痕 ─────────────────────────
  console.log('\n【P-1】换路留痕：主端点探活失败 → tier2 换路 ⇒ 落库 model ≡ 换路后在用模型');
  const realFetch = globalThis.fetch;
  // 探活打的是 `<url>/models`：只让 t2./t3. 可达 ⇒ 主端点探活必失败 ⇒ 走 tier2 换路。
  globalThis.fetch = (async (input: unknown) => {
    const okProbe = String(input).includes('t2.') || String(input).includes('t3.');
    return { ok: okProbe, status: okProbe ? 200 : 503, json: async () => ({ data: [] }), text: async () => '' } as unknown as Response;
  }) as unknown as typeof fetch;
  let swappedSel: ModelSelection | null = null;
  try {
    const taskId = 'task-S3-1';
    const db = mkDb(taskId);
    const ans: AnsClientLike = { getOptimalModel: async () => MODEL_REPLY };
    const r = await selectModelForTask({
      db, taskId, projectId: 'p1', taskCtxJson: '{}',
      ansClient: ans, archetype: 'code', modelStrategy: 'balanced',
    });
    ok(!('stopped' in r), 'P-1a 选型完成（未拦）');
    const liveModel = 'stopped' in r ? '' : String(r.modelResult.model_name);
    eq(liveModel, 't2-model', 'P-1b 夹具确实换到 tier2（主端点探活没过）');

    const row = db.prepare("SELECT json_extract(context_json, '$.model_selection') AS ms, context_json AS ctx FROM wa_tasks WHERE id = ?")
      .get(taskId) as { ms: string | null; ctx: string };
    ok(!!row?.ms, 'P-1c `context_json.model_selection` 真落了库（不是只算不写）');
    const ms = JSON.parse(String(row.ms)) as ModelSelection;
    swappedSel = ms;
    eq(ms.model, liveModel, 'P-1d ★落库 model ≡ 换路后 modelResult.model_name（一致，不是首选那个已换走的模型）');
    ok(ms.model !== 'main-model', 'P-1e ★落库 model 不是被换走的主端点模型', `model=${ms.model}`);
    // provider / modelId 随跳走：落库值与运行时 `modelResult` 同源（模型行 id 那份若 ANS 没带就是空串，
    //   两边也必须**一样空**——不许一边有 id 一边没有）。
    eq(ms.modelId, String((r as { modelResult: { model_id?: string } }).modelResult.model_id ?? ''),
      'P-1f 落库 modelId 与运行时 modelResult.model_id 同源（随跳走）');
    eq(ms.providerId, 'pv-main', 'P-1g 落库 providerId 随跳走（同一供应商）');

    // K-1 形状不增 + json_set 只动一个键
    const ctx = JSON.parse(String(row.ctx)) as Record<string, unknown>;
    eq(ctx.keep_me, 42, 'K-1a 兄弟键 keep_me 仍在（json_set 单键，不整份覆写 context_json）');
    eq(ctx.task_goal, '不要被抹掉的目标', 'K-1b 兄弟键 task_goal 仍在');
    const keys = Object.keys(ms).sort();
    // zx_20261219_2 S2：新增 categoryFit / cost_guardrail 为**类别契合与护栏决策**的既有语义纯追加
    //   （非换路/补读第二套账）；K-1d 仍禁止 swap/refetch/changed/runtime 类标记键。
    const allowed = ['capabilityMatch', 'categoryFit', 'cost_guardrail', 'currency', 'endpoint', 'inputPricePer1k', 'model', 'modelId',
      'outputPricePer1k', 'pinned', 'providerId', 'providerName', 'reason', 'strategy', 'strategySource'];
    const extra = keys.filter((k) => !allowed.includes(k));
    eq(extra.join(','), '', 'K-1c 落库形状不新增未在册字段（无换路/补读类第二套账字段）');
    eq(keys.filter((k) => /swap|refetch|changed|runtime/i.test(k)).length, 0, 'K-1d 无任何 swap/refetch 类标记键');

    // T-1 文案同源
    eq(ms.reason, formatModelSelectionReason(ms), 'T-1a reason ≡ formatModelSelectionReason(同一份五要素)');
    const convs = (db.prepare('SELECT content FROM wa_task_conversations WHERE task_id = ?').all(taskId) as Array<{ content: string }>)
      .map((c) => c.content);
    const selLines = convs.filter((c) => c.startsWith('[选型] '));
    eq(selLines.length, 1, 'T-1b 恰一条 [选型] 会话行（不另立第二份「为什么」）');
    eq(selLines[0] ?? '', `[选型] ${ms.reason}`, 'T-1c [选型] 行 = `[选型] ` + reason（逐字同源）');
    ok(selLines[0]?.includes('t2-model') === true, 'T-1d 会话行说的也是换路后在用的模型', selLines[0]);
  } finally {
    globalThis.fetch = realFetch;
  }

  // 全仓「为什么选它」只有一处成文
  const msSrc = read(MS);
  eq((msSrc.match(/策略来源=/g) ?? []).length, 1, 'T-1e `策略来源=` 全仓只在 formatModelSelectionReason 一处');
  const emsSrc = read(EMS);
  eq((emsSrc.match(/策略来源=|能力匹配=/g) ?? []).length, 0, 'T-1f 引擎侧不自拼第二份 reason 文案（只调 formatModelSelectionReason）');

  // ───────────────────── R-1 chip 刷新（换路也补读）─────────────────────
  console.log('\n【R-1】chip 刷新：已有选型 ∧ 换路信号 ⇒ 补读');
  const sel: ModelSelection = swappedSel ?? ({
    strategySource: 'auto', strategy: 'balanced', model: 't2-model', endpoint: 't2.example.com/v1',
    capabilityMatch: 'chat', reason: '', inputPricePer1k: null, outputPricePer1k: null, currency: null, pinned: null,
  } as ModelSelection);
  ok(shouldRefetchOnStepModel(sel, { fellBack: true }) === true, 'R-1a 闪档回落（fellBack）⇒ 补读');
  ok(shouldRefetchOnStepModel(sel, { upgraded: true }) === true, 'R-1b 重试升档（upgraded）⇒ 补读');
  ok(shouldRefetchOnStepModel(sel, { reason: 'retry_upgrade' }) === true, 'R-1c reason=retry_upgrade ⇒ 补读');
  ok(isStepModelSwapSignal({ reason: 'retry_upgrade' }) === true, 'R-1d 换路信号判定与 shouldRefetch 同源（一处口径）');
  ok(isStepModelSwapSignal(null) === false && isStepModelSwapSignal({}) === false, 'R-1e 空信号不误判');
  // onStepModel 真把事件交出去 + 真触发 tryFetch（源级钉住实现，不另造第二份判定）
  const refreshSrc = read(REFRESH);
  ok(/onStepModel: \(evt\?: StepModelSwapSignal \| null\) => \{/.test(refreshSrc), 'R-1f onStepModel 收事件参数（不再无参）');
  ok(/if \(shouldRefetchOnStepModel\(currentRef\.current, evt\)\) tryFetch\(\);/.test(refreshSrc),
    'R-1g onStepModel 由 shouldRefetchOnStepModel 判后调用 tryFetch（真补读）');
  ok(/triesRef\.current >= MAX_TRIES/.test(refreshSrc) && /const MAX_TRIES = 3;/.test(refreshSrc),
    'R-1h 补读仍封顶 MAX_TRIES=3（防无谓 IPC 的棘轮没被拆）');
  const pageSrc = read(PAGE);
  ok(/modelRefresh\.onStepModel\(event\)/.test(pageSrc), 'R-1i 页面把事件本身传进 onStepModel（换路信号不被丢掉）');
  eq((pageSrc.match(/modelRefresh\.onStepModel\(\s*\)/g) ?? []).length, 0, 'R-1j 页面不再有无参调用（旧窄口径已放宽）');
  // 补读确实读得到换路后的那份：IPC 读的是库里的 model_selection（不是页面缓存）
  const ipcSrc = read(IPC);
  ok(/modelSelection: sanitizeModelSelection\(ctx\?\.model_selection \?\? null\)/.test(ipcSrc),
    'R-1k 补读口读库里的 `context_json.model_selection`（补读即拿到换路后那份）');

  // ───────────────────── N-1 不无谓重复（守窄场景）─────────────────────
  console.log('\n【N-1】未换路：shouldRefetchOnStepModel 仍只在 current==null 为真');
  ok(shouldRefetchOnStepModel(null) === true, 'N-1a 尚无选型（current==null）⇒ 仍补读（S4 窄场景原样保留）');
  ok(shouldRefetchOnStepModel(null, { reason: 'mechanical' }) === true, 'N-1b 尚无选型且普通路由 ⇒ 也补读');
  ok(shouldRefetchOnStepModel(sel) === false, 'N-1c 已有选型、无事件 ⇒ 不补读');
  ok(shouldRefetchOnStepModel(sel, null) === false, 'N-1d 已有选型、事件为空 ⇒ 不补读');
  ok(shouldRefetchOnStepModel(sel, { reason: 'mechanical' }) === false, 'N-1e ★普通闪档路由（mechanical）⇒ 不补读');
  ok(shouldRefetchOnStepModel(sel, { reason: 'hard_default' }) === false, 'N-1f 普通主档路由（hard_default）⇒ 不补读');
  ok(shouldRefetchOnStepModel(sel, { reason: 'mechanical', fellBack: false, upgraded: false }) === false,
    'N-1g 显式 false 的换路位 ⇒ 仍不补读（不拿 false 冒充换路）');

  // ───────────────────── 独立件：写点单键且真返回 true ─────────────────────
  console.log('\n【W-1】persistModelSelection 是唯一写点（同键同形状）');
  const taskId2 = 'task-S3-2';
  const db2 = mkDb(taskId2);
  const wrote = persistModelSelection(db2 as unknown as Parameters<typeof persistModelSelection>[0], taskId2, sel);
  ok(wrote === true, 'W-1a 写成功返回 true（不静默吞）');
  const back = db2.prepare("SELECT json_extract(context_json, '$.model_selection.model') AS m FROM wa_tasks WHERE id = ?")
    .get(taskId2) as { m: string | null };
  eq(back.m, sel.model, 'W-1b 写进去的 model 读得回（同键同形状）');
  eq((emsSrc.match(/json_set\(COALESCE\(context_json/g) ?? []).length, 0,
    'W-1c 引擎侧不再有内联 json_set（写点收成一处）');
  eq((msSrc.match(/json_set\(COALESCE\(context_json/g) ?? []).length, 1,
    'W-1d json_set 只在 persistModelSelection 一处');

  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail === 0 ? 0 : 1);
}

void main();
