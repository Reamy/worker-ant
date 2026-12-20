/**
 * zx_20261219_2 S2 受控复跑 —— 按类选型接通：ANS 排序 + 指定模型必达 + 成本护栏让位。
 *
 * 判据（忠实于方案 zx_20261219_2 §S2）：
 *   A 请求形状：buildModelRequest 带 taskCategory / preferredModels 时字段出现；缺省/空时键不出现（零回归）。
 *   B ANS 排序纯函数 orderByTaskPreference：
 *      - preferredModels 恒优先（含 cost-optimal 策略）；按传入顺序；
 *      - taskCategory=planning 且非 cost-optimal 时，规划强模型排在 flash 前；
 *      - cost-optimal 不应用类别强度（价格优先）；未评估模型排在已评估后；缺省参数原样返回。
 *   C 选型行为（selectModelForTask + 假 ANS + 内存库）：
 *      - 规划子档 primary=glm-5.4（强度4），护栏候选 deepseek-v4-flash（强度2、更便宜、同能力）⇒ 不换、记 skipped_weaker_category；
 *      - 非四类（conversation）旧护栏行为逐字保留（换更便宜、记 swapped、无 categoryFit）；
 *      - 全局默认指定 deepseek-v4-pro ⇒ 请求带 preferredModels=['deepseek-v4-pro']，pinned applied=true，护栏不换记 skipped_pinned。
 *   D 接线静态：ANS index 路由 schema 有 taskCategory/preferredModels；optimal-model 透传 + categoryFit；
 *      exec-model-select 传 taskCategory/preferredModels；model-selection sanitize 保留 categoryFit/cost_guardrail。
 * 纪律：断言文案不含失败字形；不写网（fetch 被桩替）；不依赖真实墙钟。
 */
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { orderByTaskPreference } from '../apps/ans-server/src/services/resource-matcher.js';
import { buildModelRequest } from '../apps/worker-ant-desktop/src/main/core/model-request.js';
import { selectModelForTask, type AnsClientLike, clearHealthProbeCache } from '../apps/worker-ant-desktop/src/main/core/exec-model-select.js';
import { sanitizeModelSelection } from '../apps/worker-ant-desktop/src/main/core/model-selection.js';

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
const read = (rel: string): string => fs.readFileSync(path.join(root, rel), 'utf-8');
const strip = (s: string): string => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/[^\n]*/g, '$1');

const SCHEMA = `
CREATE TABLE wa_settings (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at TEXT DEFAULT (datetime('now')));
CREATE TABLE wa_tasks (id TEXT PRIMARY KEY, project_id TEXT, status TEXT DEFAULT 'pending', context_json TEXT DEFAULT '{}', created_at TEXT DEFAULT (datetime('now')), updated_at TEXT DEFAULT (datetime('now')));
CREATE TABLE wa_task_conversations (id TEXT PRIMARY KEY, task_id TEXT, role TEXT, content TEXT, token_count INTEGER DEFAULT 0, created_at TEXT DEFAULT (datetime('now')));
CREATE TABLE wa_im_channels (id TEXT PRIMARY KEY, channel_type TEXT, status TEXT DEFAULT 'active');
CREATE TABLE wa_im_conversations (id TEXT PRIMARY KEY, channel_id TEXT, external_user_id TEXT, direction TEXT, message_json TEXT, created_at TEXT DEFAULT (datetime('now')));
CREATE TABLE wa_im_notify_log (id TEXT PRIMARY KEY, project_id TEXT, task_id TEXT, kind TEXT, suppressed INTEGER DEFAULT 0, outcome TEXT DEFAULT '' , detail TEXT DEFAULT '', at INTEGER);
`;
type AnyDb = import('better-sqlite3').Database;
function mkDb(): AnyDb {
  const d = new DatabaseSync(':memory:') as unknown as AnyDb;
  d.exec(SCHEMA);
  d.prepare("INSERT INTO wa_im_channels (id, channel_type, status) VALUES ('ch1','wechat','active')").run();
  d.prepare('INSERT INTO wa_im_conversations (id, channel_id, external_user_id, direction, message_json) VALUES (?,?,?,?,?)')
    .run('c1', 'ch1', 'u1', 'inbound', JSON.stringify({ chat_type: 'direct' }));
  return d;
}
const convs = (db: AnyDb, taskId: string): string[] =>
  (db.prepare('SELECT content FROM wa_task_conversations WHERE task_id = ? ORDER BY rowid').all(taskId) as Array<{ content: string }>).map((r) => r.content);

type FetchCall = { url: string; method: string; body: string };
async function withStubFetch<T>(fn: (calls: FetchCall[]) => Promise<T>): Promise<T> {
  const real = globalThis.fetch;
  const calls: FetchCall[] = [];
  globalThis.fetch = (async (input: unknown, init?: { method?: string; body?: unknown }) => {
    const url = String(input);
    const method = String(init?.method || 'GET').toUpperCase();
    calls.push({ url, method, body: typeof init?.body === 'string' ? init.body : '' });
    return { ok: true, status: 200 } as Response;
  }) as typeof fetch;
  try { return await fn(calls); } finally { globalThis.fetch = real; }
}

function modelReply(name: string, url: string, priceIn: number, caps: string[], extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: `uuid-${name}`, model_id: `uuid-${name}`, url, api_key: 'k', model_name: name,
    provider_id: 'prov', provider_name: 'Prov', capabilities: caps, context_window: 1_000_000,
    max_output_tokens: 8000, input_price_per_1k: priceIn, output_price_per_1k: priceIn * 4,
    sameProviderFallback: null, crossProviderFallback: null, ...extra,
  };
}

async function main(): Promise<void> {
  console.log('\n【A】buildModelRequest 请求形状');
  const base = buildModelRequest({ archetype: 'document', strategy: 'capability-best' });
  ok(!('taskCategory' in base) && !('preferredModels' in base), 'A-1 缺省 ⇒ taskCategory/preferredModels 键不出现（零回归）');
  const withCat = buildModelRequest({ archetype: 'document', strategy: 'capability-best', taskCategory: 'planning', preferredModels: [' deepseek-v4-pro ', 'deepseek-v4-pro', ''] });
  eq(withCat.taskCategory, 'planning', 'A-2 taskCategory 写入请求');
  eq(JSON.stringify(withCat.preferredModels), JSON.stringify(['deepseek-v4-pro']), 'A-3 preferredModels trim/去重/去空');
  const badCat = buildModelRequest({ archetype: 'code', strategy: 'capability-best', taskCategory: 'bogus' as never });
  ok(!('taskCategory' in badCat), 'A-4 非法类别不写入请求体');
  const longPref = buildModelRequest({ archetype: 'code', strategy: 'capability-best', preferredModels: Array.from({ length: 20 }, (_, i) => `m${i}`) });
  eq((longPref.preferredModels as string[]).length, 16, 'A-5 preferredModels 上限 16');
  eq(JSON.stringify(base), JSON.stringify({ capabilities: ['chat', 'function-calling'], strategy: 'capability-best' }), 'A-6 文档形态缺省请求体逐字不变');

  console.log('\n【B】ANS 排序纯函数 orderByTaskPreference');
  const pool = [
    { model_name: 'deepseek-v4-flash' },
    { model_name: 'glm-5.4' },
    { model_name: 'kimi-k3.1-pro' },
    { model_name: 'deepseek-v4-pro' },
    { model_name: 'unknown-model' },
  ];
  const snap = JSON.stringify(pool);
  eq(JSON.stringify(orderByTaskPreference(pool, {})), snap, 'B-1 无参数 ⇒ 原样返回');
  const plan = orderByTaskPreference(pool, { strategy: 'capability-best', taskCategory: 'planning' });
  ok(plan[0]?.model_name !== 'deepseek-v4-flash', 'B-2 planning 不把 flash 排第一', JSON.stringify(plan.map((x) => x.model_name)));
  ok(plan.findIndex((x) => x.model_name === 'glm-5.4') < plan.findIndex((x) => x.model_name === 'deepseek-v4-flash'), 'B-3 planning 强模型排在 flash 前');
  eq(plan[plan.length - 1]?.model_name, 'unknown-model', 'B-4 未评估排在已评估之后');
  const cost = orderByTaskPreference(pool, { strategy: 'cost-optimal', taskCategory: 'planning', preferredModels: ['deepseek-v4-flash'] });
  eq(cost[0]?.model_name, 'deepseek-v4-flash', 'B-5 cost-optimal 仍以指定优先（preferredModels 不受策略限制）');
  const costNoPref = orderByTaskPreference(pool, { strategy: 'cost-optimal', taskCategory: 'planning' });
  eq(JSON.stringify(costNoPref), snap, 'B-6 cost-optimal 且无 preferredModels ⇒ 不应用类别强度（保持价格策略输入序）');
  const pref = orderByTaskPreference(pool, { strategy: 'capability-best', taskCategory: 'code', preferredModels: ['deepseek-v4-pro', 'glm-5.4'] });
  eq(pref[0]?.model_name, 'deepseek-v4-pro', 'B-7 preferredModels 第一位居首');
  eq(pref[1]?.model_name, 'glm-5.4', 'B-8 preferredModels 第二位次之');
  eq(JSON.stringify(pool), snap, 'B-9 不改入参');

  console.log('\n【C】selectModelForTask 行为（规划类护栏让位 / 非四类旧行为 / 指定必达）');
  {
    clearHealthProbeCache();
    const db = mkDb();
    const taskId = 'task-plan';
    db.prepare("INSERT INTO wa_tasks (id, project_id, status, context_json) VALUES (?, 'p1', 'pending', '{}')").run(taskId);
    const reqs: string[] = [];
    let call = 0;
    const ans: AnsClientLike = {
      getOptimalModel: async (req: unknown) => {
        reqs.push(JSON.stringify(req));
        call++;
        if (call === 1) return modelReply('glm-5.4', 'https://main.example/v1', 0.008, ['chat', 'function-calling', 'design', 'ui', 'reasoning', 'code']);
        return modelReply('deepseek-v4-flash', 'https://cheap.example/v1', 0.002, ['chat', 'function-calling', 'reasoning', 'code']);
      },
    };
    await withStubFetch(async () => {
      const r = await selectModelForTask({ db, taskId, projectId: 'p1', taskCtxJson: '{}', ansClient: ans, archetype: 'document', modelStrategy: 'capability-best', planProfile: true });
      ok(!('stopped' in r), 'C1-1 规划类选型完成');
      if ('stopped' in r) return;
      eq(r.modelResult.model_name, 'glm-5.4', 'C1-2 ★规划类：更便宜但类别更弱的候选不换（保持规划强模型）');
      ok(reqs[0]?.includes('"taskCategory":"planning"'), 'C1-3 请求体带 taskCategory=planning', reqs[0]);
      ok(reqs[1]?.includes('"strategy":"cost-optimal"'), 'C1-4 护栏问价带 cost-optimal', reqs[1]);
      const ctx = JSON.parse((db.prepare('SELECT context_json FROM wa_tasks WHERE id = ?').get(taskId) as { context_json: string }).context_json) as { model_selection?: Record<string, unknown> };
      const sel = ctx.model_selection as { model: string; categoryFit?: { category: string; strength: number | null }; cost_guardrail?: string };
      eq(sel.categoryFit?.category, 'planning', 'C1-5 model_selection.categoryFit.category=planning');
      eq(sel.categoryFit?.strength, 4, 'C1-6 model_selection.categoryFit.strength=4');
      eq(sel.cost_guardrail, 'skipped_weaker_category', 'C1-7 护栏决策记 skipped_weaker_category');
      ok(convs(db, taskId).some((c) => c.startsWith('[类别契合] planning（规划）→ glm-5.4（强度 4）')), 'C1-8 落 [类别契合] 会话行');
      const saved = sanitizeModelSelection(sel);
      ok(!!saved && saved.categoryFit?.strength === 4 && saved.cost_guardrail === 'skipped_weaker_category', 'C1-9 sanitizeModelSelection 保留 categoryFit/cost_guardrail');
    });
  }
  {
    clearHealthProbeCache();
    const db = mkDb();
    const taskId = 'task-conv';
    db.prepare("INSERT INTO wa_tasks (id, project_id, status, context_json) VALUES (?, 'p1', 'pending', '{}')").run(taskId);
    let call = 0;
    const ans: AnsClientLike = {
      getOptimalModel: async () => {
        call++;
        if (call === 1) return modelReply('glm-5.4', 'https://main.example/v1', 0.008, ['chat', 'function-calling', 'reasoning', 'code']);
        return modelReply('deepseek-v4-flash', 'https://cheap.example/v1', 0.002, ['chat', 'function-calling', 'reasoning', 'code']);
      },
    };
    await withStubFetch(async () => {
      const r = await selectModelForTask({ db, taskId, projectId: 'p1', taskCtxJson: '{}', ansClient: ans, archetype: 'conversation', modelStrategy: 'balanced' });
      ok(!('stopped' in r), 'C2-1 非四类选型完成');
      if ('stopped' in r) return;
      eq(r.modelResult.model_name, 'deepseek-v4-flash', 'C2-2 ★非四类：旧成本护栏行为保留（换更便宜）');
      const ctx = JSON.parse((db.prepare('SELECT context_json FROM wa_tasks WHERE id = ?').get(taskId) as { context_json: string }).context_json) as { model_selection?: Record<string, unknown> };
      const sel = ctx.model_selection as { categoryFit?: unknown; cost_guardrail?: string };
      eq(sel.categoryFit, undefined, 'C2-3 非四类无 categoryFit');
      eq(sel.cost_guardrail, 'swapped', 'C2-4 护栏决策记 swapped');
    });
  }
  {
    clearHealthProbeCache();
    const db = mkDb();
    const taskId = 'task-pin';
    db.prepare("INSERT INTO wa_tasks (id, project_id, status, context_json) VALUES (?, 'p1', 'pending', '{}')").run(taskId);
    db.prepare("INSERT INTO wa_settings (key, value) VALUES ('model.default_model', 'deepseek-v4-pro')").run();
    const reqs: string[] = [];
    let call = 0;
    const ans: AnsClientLike = {
      getOptimalModel: async (req: unknown) => {
        reqs.push(JSON.stringify(req));
        call++;
        if (call === 1) return modelReply('deepseek-v4-pro', 'https://main.example/v1', 0.009, ['chat', 'function-calling', 'reasoning', 'code']);
        return modelReply('deepseek-v4-flash', 'https://cheap.example/v1', 0.002, ['chat', 'function-calling', 'reasoning', 'code']);
      },
    };
    await withStubFetch(async () => {
      const r = await selectModelForTask({ db, taskId, projectId: 'p1', taskCtxJson: '{}', ansClient: ans, archetype: 'document', modelStrategy: 'capability-best', planProfile: true });
      ok(!('stopped' in r), 'C3-1 指定模型选型完成');
      if ('stopped' in r) return;
      eq(r.modelResult.model_name, 'deepseek-v4-pro', 'C3-2 ★指定模型（default）生效：护栏不换');
      ok(reqs[0]?.includes('"preferredModels":["deepseek-v4-pro"]'), 'C3-3 请求体带 preferredModels=指定模型', reqs[0]);
      const ctx = JSON.parse((db.prepare('SELECT context_json FROM wa_tasks WHERE id = ?').get(taskId) as { context_json: string }).context_json) as { model_selection?: Record<string, unknown> };
      const sel = ctx.model_selection as { pinned?: { applied?: boolean; source?: string; requested?: string }; categoryFit?: { preferred?: boolean }; cost_guardrail?: string };
      eq(sel.pinned?.applied, true, 'C3-4 pinned.applied=true');
      eq(sel.pinned?.source, 'default', 'C3-5 pinned.source=default');
      eq(sel.categoryFit?.preferred, true, 'C3-6 categoryFit.preferred=true');
      eq(sel.cost_guardrail, 'skipped_pinned', 'C3-7 护栏决策记 skipped_pinned');
      ok(convs(db, taskId).some((c) => c.includes('已按全局默认使用模型 deepseek-v4-pro')), 'C3-8 指定生效会话行');
    });
  }

  console.log('\n【D】接线静态');
  const idxSrc = strip(read('apps/ans-server/src/index.ts'));
  ok(idxSrc.includes('taskCategory: t.Optional(t.String())') && idxSrc.includes('preferredModels: t.Optional(t.Array(t.String()))'), 'D-1 ANS 路由 schema 接受 taskCategory/preferredModels');
  const optSrc = strip(read('apps/ans-server/src/routes/optimal-model.ts'));
  ok(optSrc.includes('taskCategory: body.taskCategory') && optSrc.includes('preferredModels: body.preferredModels') && optSrc.includes('categoryFit: result.categoryFit'), 'D-2 optimal-model 透传并回传 categoryFit');
  const matcherSrc = strip(read('apps/ans-server/src/services/resource-matcher.ts'));
  ok(/orderByTaskPreference\(ranked/.test(matcherSrc) && matcherSrc.includes('categoryStrengthOf(primary.model_name'), 'D-3 matcher 接 orderByTaskPreference 并回传 categoryFit');
  const selSrc = strip(read('apps/worker-ant-desktop/src/main/core/exec-model-select.ts'));
  ok(selSrc.includes('taskCategoryOf({ archetype, planProfile })') && selSrc.includes('preferredModels: pinned?.requested ? [pinned.requested] : undefined'), 'D-4 桌面选型传 taskCategory/preferredModels');
  ok(selSrc.indexOf('const pinned = resolvePinnedModel') < selSrc.indexOf('const modelReq = buildModelRequest'), 'D-5 pinned 解析早于请求构造（进池）');
  ok(selSrc.includes("skipped_weak_pinned") === false && selSrc.includes("'skipped_weaker_category'") && selSrc.includes("'skipped_pinned'"), 'D-6 护栏跳过原因在册');
  const execSrc = strip(read('apps/worker-ant-desktop/src/main/core/agent-executor.ts'));
  ok(/selectModelForTask\(\{[^}]*planProfile\s*\}\)/.test(execSrc), 'D-7 agent-executor 向 selectModelForTask 传 planProfile');

  console.log(`\n[rr_zx_20261219_2_s2] ${pass} passed, ${fail} failed`);
  if (fail > 0) process.exit(1);
}
void main();
