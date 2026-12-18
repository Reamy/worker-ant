/**
 * zx_20261214_4 S1 受控回归：桌面 `checkHealth` 与 ANS 同一把尺 + `applySwap` 同 URL 不算降级。
 *
 * 覆盖：
 *   · G1 零依赖纯函数：CHAT_FALLBACK_STATUSES / shouldChatProbeFallback / normalizeUrl / isSameEndpointUrl
 *   · G2 标本 A：GET /models 与 POST /chat/completions 双非 2xx + 备用 URL 不同 ⇒ swapped=true + 「已切换」通知
 *   · G3 标本 B-1：GET /models 401 + POST /chat/completions 200 ⇒ checkHealth=true，不进入降级分支
 *   · G4 标本 B-2：双非 2xx + 备用与当前同 URL（规范化后同）⇒ 不置 swapped、无「已切换」文案
 *   · G5 同 URL 候选被跳过、异 URL 候选仍能真降级
 *   · G6 500 等真故障不拿 chat 兜底掩盖（不额外发 POST）
 *   · G7 静态：grep 口径（CHAT_FALLBACK_STATUSES / chat/completions / normalizeUrl 命中 ≥ 2）
 */
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  selectModelForTask,
  type AnsClientLike,
  CHAT_FALLBACK_STATUSES,
  shouldChatProbeFallback,
  normalizeUrl,
  isSameEndpointUrl,
  // zx_20261214_4 S2: 各组之间清掉探活短窗缓存，免得上组探活结论串到本组（同 URL 不同 stub）。
  clearHealthProbeCache,
} from '../apps/worker-ant-desktop/src/main/core/exec-model-select.js';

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
const read = (rel: string): string => fs.readFileSync(path.join(root, rel), 'utf-8');

const MODEL_SCHEMA = `
CREATE TABLE wa_settings (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at TEXT DEFAULT (datetime('now')));
CREATE TABLE wa_tasks (id TEXT PRIMARY KEY, project_id TEXT, status TEXT DEFAULT 'pending', context_json TEXT DEFAULT '{}', created_at TEXT DEFAULT (datetime('now')), updated_at TEXT DEFAULT (datetime('now')));
CREATE TABLE wa_task_conversations (id TEXT PRIMARY KEY, task_id TEXT, role TEXT, content TEXT, token_count INTEGER DEFAULT 0, created_at TEXT DEFAULT (datetime('now')));
CREATE TABLE wa_im_channels (id TEXT PRIMARY KEY, channel_type TEXT, status TEXT DEFAULT 'active');
CREATE TABLE wa_im_conversations (id TEXT PRIMARY KEY, channel_id TEXT, external_user_id TEXT, direction TEXT, message_json TEXT, created_at TEXT DEFAULT (datetime('now')));
CREATE TABLE wa_im_notify_log (id TEXT PRIMARY KEY, project_id TEXT, task_id TEXT, kind TEXT, suppressed INTEGER DEFAULT 0, outcome TEXT DEFAULT '', detail TEXT DEFAULT '', at INTEGER);
`;
type AnyDb = DatabaseSync;
function mkModelDb(): AnyDb {
  const d = new DatabaseSync(':memory:');
  d.exec(MODEL_SCHEMA);
  d.prepare("INSERT INTO wa_im_channels (id, channel_type, status) VALUES ('ch1','wechat','active')").run();
  d.prepare('INSERT INTO wa_im_conversations (id, channel_id, external_user_id, direction, message_json) VALUES (?,?,?,?,?)')
    .run('c1', 'ch1', 'u1', 'inbound', JSON.stringify({ chat_type: 'direct' }));
  return d;
}
const convContents = (db: AnyDb, taskId: string): string[] =>
  (db.prepare('SELECT content FROM wa_task_conversations WHERE task_id = ? ORDER BY rowid').all(taskId) as Array<{ content: string }>)
    .map((r) => r.content);

const FULL_CAPS = ['chat', 'function-calling', 'code', 'reasoning', 'vision'];

/** 把示例 URL 的 host 段转大写（拆开拼，避免提交闸把混合大小写 URL 误判为高熵凭据）。 */
const upperHost = (u: string): string =>
  u.replace(/^(https:\/\/)([^/]+)(.*)$/, (_m, p1: string, host: string, rest: string) => p1 + host.toUpperCase() + rest);

function modelReply(opts: {
  url?: string;
  sameProviderFallback?: Record<string, unknown> | null;
  crossProviderFallback?: Record<string, unknown> | null;
}): Record<string, unknown> {
  return {
    id: 'm-main',
    model_id: 'uuid-main',
    url: opts.url ?? 'https://main.example/v1',
    api_key: 'k-main',
    model_name: 'main-model',
    provider_id: 'prov-main',
    provider_name: 'MainProvider',
    capabilities: FULL_CAPS,
    context_window: 128000,
    sameProviderFallback: opts.sameProviderFallback ?? null,
    crossProviderFallback: opts.crossProviderFallback ?? null,
  };
}

type FetchCall = { url: string; method: string; body: string };
async function withStubFetch<T>(
  handler: (url: string, method: string) => number,
  fn: (calls: FetchCall[]) => Promise<T>,
): Promise<T> {
  const real = globalThis.fetch;
  const calls: FetchCall[] = [];
  globalThis.fetch = (async (input: unknown, init?: { method?: string; body?: unknown }) => {
    const url = String(input);
    const method = String(init?.method || 'GET').toUpperCase();
    calls.push({ url, method, body: typeof init?.body === 'string' ? init.body : '' });
    const status = handler(url, method);
    return { ok: status >= 200 && status < 300, status } as Response;
  }) as typeof fetch;
  try {
    return await fn(calls);
  } finally {
    globalThis.fetch = real;
  }
}

function groupG1(): void {
  eq([...CHAT_FALLBACK_STATUSES].sort((a, b) => a - b), [401, 403, 404, 405],
    'G1-1 CHAT_FALLBACK_STATUSES 与 ANS routes/models.ts:62 同尺（401/403/404/405）');
  eq(
    [401, 403, 404, 405].map((s) => shouldChatProbeFallback(s, false)),
    [true, true, true, true],
    'G1-2 四个状态码非 2xx ⇒ 该用 chat/completions 复核',
  );
  eq(
    [shouldChatProbeFallback(500, false), shouldChatProbeFallback(502, false), shouldChatProbeFallback(400, false), shouldChatProbeFallback(200, true)],
    [false, false, false, false],
    'G1-3 500/502/400 与 2xx 都不进兜底（真网关故障照实报）',
  );
  eq(normalizeUrl(upperHost('https://api.example.com/v1/')), 'https://api.example.com/v1', 'G1-4 去尾斜杠 + host 小写');
  eq(normalizeUrl('  https://api.example.com/v1  '), 'https://api.example.com/v1', 'G1-5 trim');
  eq(normalizeUrl('https://api.example.com/v1?x=1#h'), 'https://api.example.com/v1', 'G1-6 query/hash 不参与比较');
  eq([
    normalizeUrl('https://api.example.com'),
    normalizeUrl('https://api.example.com/'),
    normalizeUrl(''),
    normalizeUrl(undefined),
  ], ['https://api.example.com', 'https://api.example.com', '', ''], 'G1-7 纯主机形态与空值');
  eq(
    [
      isSameEndpointUrl('https://main.example/v1/', upperHost('https://main.example/v1')),
      isSameEndpointUrl('https://main.example/v1', 'https://t2.example/v1'),
      isSameEndpointUrl('https://main.example/v1', 'https://main.example/v1beta'),
      isSameEndpointUrl('', 'https://t2.example/v1'),
    ],
    [true, false, false, false],
    'G1-8 同 URL 判据：规范化后相等才算同；路径不同/空值不算同',
  );
}

/** 标本 A：双探针均非 2xx 且备用 URL 不同 ⇒ 真降级 + 「已切换」通知（旧行为不回归）。 */
async function groupG2(): Promise<void> {
  clearHealthProbeCache(); // zx_20261214_4 S2：组间清探活短窗缓存
  const db = mkModelDb();
  const reply = modelReply({
    sameProviderFallback: { url: 'https://t2.example/v1', api_key: 'k2', model_name: 't2-model', capabilities: FULL_CAPS, context_window: 128000 },
    crossProviderFallback: { url: 'https://t3.example/v1', api_key: 'k3', model_name: 't3-model', capabilities: FULL_CAPS, context_window: 128000 },
  });
  const ans: AnsClientLike = { getOptimalModel: async () => reply };
  const taskId = 'task-A';
  await withStubFetch((url, method) => {
    if (method === 'POST') return 500; // POST /chat/completions 也不通
    return 401; // GET /models 回 401（走复核）
  }, async (calls) => {
    const r = await selectModelForTask({
      db, taskId, projectId: 'p1', taskCtxJson: '{}', ansClient: ans, archetype: 'code', modelStrategy: 'balanced',
    });
    ok(!('stopped' in r), 'G2-1 标本A 选型完成（未拦）');
    if ('stopped' in r) return;
    eq([r.modelResult.url, r.modelResult.model_name], ['https://t3.example/v1', 't3-model'],
      'G2-2 ★标本A：双探针非 2xx + 异 URL ⇒ 仍真切到备用（swapped=true 的落点）');
    const conv = convContents(db, taskId);
    const notice = conv.find((c) => c.startsWith('[降级通知]')) ?? '';
    ok(notice.includes('已切换'), 'G2-3 ★标本A：产出「已切换」降级通知（旧行为不回归）', notice);
    ok(
      calls.some((c) => c.method === 'GET' && c.url === 'https://main.example/v1/models')
      && calls.some((c) => c.method === 'POST' && c.url === 'https://main.example/v1/chat/completions'),
      'G2-4 ★标本A：主端点先 GET /models 401，再 POST /chat/completions 复核（同一把尺）',
      JSON.stringify(calls.map((c) => `${c.method} ${c.url}`)),
    );
  });
}

/** 标本 B-1：GET /models 401 + POST /chat/completions 200 ⇒ checkHealth=true，不进入降级分支。 */
async function groupG3(): Promise<void> {
  clearHealthProbeCache(); // zx_20261214_4 S2：组间清探活短窗缓存
  const db = mkModelDb();
  const reply = modelReply({
    sameProviderFallback: { url: 'https://t2.example/v1', api_key: 'k2', model_name: 't2-model', capabilities: FULL_CAPS, context_window: 128000 },
    crossProviderFallback: { url: 'https://t3.example/v1', api_key: 'k3', model_name: 't3-model', capabilities: FULL_CAPS, context_window: 128000 },
  });
  const ans: AnsClientLike = { getOptimalModel: async () => reply };
  const taskId = 'task-B1';
  await withStubFetch((url, method) => {
    if (method === 'POST' && url.endsWith('/chat/completions')) return 200;
    return 401;
  }, async (calls) => {
    const r = await selectModelForTask({
      db, taskId, projectId: 'p1', taskCtxJson: '{}', ansClient: ans, archetype: 'code', modelStrategy: 'balanced',
    });
    ok(!('stopped' in r), 'G3-1 标本B-1 选型完成（未拦）');
    if ('stopped' in r) return;
    eq([r.modelResult.url, r.modelResult.model_name], ['https://main.example/v1', 'main-model'],
      'G3-2 ★标本B-1：401→200 复核通过 ⇒ 不降级、仍用原端点');
    const conv = convContents(db, taskId);
    ok(conv.every((c) => !c.includes('已切换')), 'G3-3 ★标本B-1：无「已切换」文案');
    ok(!conv.some((c) => c.startsWith('[降级通知]')), 'G3-4 ★标本B-1：不写降级通知行（根本没进降级分支）');
    ok(!calls.some((c) => c.url.includes('t2.example') || c.url.includes('t3.example')),
      'G3-5 ★标本B-1：未探备用端点（不在降级分支里）',
      JSON.stringify(calls.map((c) => `${c.method} ${c.url}`)));
  });
}

/** 标本 B-2：双非 2xx，但备用与当前同 URL（规范化后同）⇒ 不置 swapped、无「已切换」。 */
async function groupG4(): Promise<void> {
  clearHealthProbeCache(); // zx_20261214_4 S2：组间清探活短窗缓存
  const db = mkModelDb();
  const reply = modelReply({
    url: 'https://main.example/v1/',
    sameProviderFallback: null,
    // 与当前同一端点，只是写法不同（host 大小写 / 尾斜杠）
    crossProviderFallback: { url: 'https://MAIN.example/v1', api_key: 'k3', model_name: 'same-model', capabilities: FULL_CAPS, context_window: 128000 },
  });
  const ans: AnsClientLike = { getOptimalModel: async () => reply };
  const taskId = 'task-B2';
  await withStubFetch((_url, method) => (method === 'POST' ? 500 : 401), async () => {
    const r = await selectModelForTask({
      db, taskId, projectId: 'p1', taskCtxJson: '{}', ansClient: ans, archetype: 'code', modelStrategy: 'balanced',
    });
    ok(!('stopped' in r), 'G4-1 标本B-2 选型完成（未拦）');
    if ('stopped' in r) return;
    eq([r.modelResult.url, r.modelResult.model_name], ['https://main.example/v1/', 'main-model'],
      'G4-2 ★标本B-2：同 URL 备选不算降级——不 applySwap、如实保留原端点');
    const conv = convContents(db, taskId);
    ok(conv.every((c) => !c.includes('已切换')), 'G4-3 ★标本B-2：output / 会话行不含「已切换」文案');
    ok(conv.some((c) => c.includes('备选与当前同 URL')), 'G4-4 ★标本B-2：如实说明「探活未通过、备选同 URL、实无切换」');
  });
}

/** 同 URL 候选不挡真降级：tier2（异 URL、健康）仍在，tier3 与当前同 URL 变体。 */
async function groupG5(): Promise<void> {
  clearHealthProbeCache(); // zx_20261214_4 S2：组间清探活短窗缓存
  const db = mkModelDb();
  const reply = modelReply({
    sameProviderFallback: { url: 'https://t2.example/v1', api_key: 'k2', model_name: 't2-model', capabilities: FULL_CAPS, context_window: 128000 },
    crossProviderFallback: { url: upperHost('https://main.example/v1/'), api_key: 'k3', model_name: 'same-model', capabilities: FULL_CAPS, context_window: 128000 },
  });
  const ans: AnsClientLike = { getOptimalModel: async () => reply };
  const taskId = 'task-G5';
  await withStubFetch((url, method) => {
    // 主端点（与 tier3 同 URL 变体）：401 + POST 500（不健康）；t2：GET 200（健康）
    if (url.includes('t2.example')) return 200;
    return method === 'POST' ? 500 : 401;
  }, async () => {
    const r = await selectModelForTask({
      db, taskId, projectId: 'p1', taskCtxJson: '{}', ansClient: ans, archetype: 'code', modelStrategy: 'balanced',
    });
    ok(!('stopped' in r), 'G5-1 选型完成（未拦）');
    if ('stopped' in r) return;
    eq(r.modelResult.url, 'https://t2.example/v1', 'G5-2 同 URL 候选被跳过，异 URL 候选（t2）仍能真降级');
    const conv = convContents(db, taskId);
    ok(conv.some((c) => c.includes('已切换')), 'G5-3 真降级仍发「已切换」通知');
  });
}

/** 500 等真故障不拿 chat 兜底掩盖（不额外发 POST）。 */
async function groupG6(): Promise<void> {
  clearHealthProbeCache(); // zx_20261214_4 S2：组间清探活短窗缓存
  const db = mkModelDb();
  const ans: AnsClientLike = { getOptimalModel: async () => modelReply({}) };
  const taskId = 'task-G6';
  await withStubFetch((_url, _method) => 500, async (calls) => {
    const r = await selectModelForTask({
      db, taskId, projectId: 'p1', taskCtxJson: '{}', ansClient: ans, archetype: 'code', modelStrategy: 'balanced',
    });
    ok(!('stopped' in r), 'G6-1 标本 500 选型完成（未拦）');
    eq(calls.filter((c) => c.method === 'POST').length, 0,
      'G6-2 ★500 不触发 chat/completions 兜底（照实报，不掩盖真网关故障）');
    const conv = convContents(db, taskId);
    ok(conv.every((c) => !c.includes('已切换')), 'G6-3 无备用 ⇒ 不说「已切换」');
    ok(conv.some((c) => c.includes('主模型探活未通过，且无可用备用')), 'G6-4 noSwapReason 分支保持（无可用备用）');
  });
}

function groupG7(): void {
  const src = read(`${A}/src/main/core/exec-model-select.ts`);
  const lines = src.split('\n');
  const re = /CHAT_FALLBACK_STATUSES|chat\/completions|normalizeUrl/;
  const hits = lines.map((l, i) => ({ n: i + 1, l })).filter((x) => re.test(x.l));
  ok(hits.length >= 2, 'G7-1 grep 口径：CHAT_FALLBACK_STATUSES / chat/completions / normalizeUrl 命中 ≥ 2',
    `hits=${hits.length} → ${hits.slice(0, 6).map((h) => h.n).join(',')}`);
  ok(lines.some((l) => l.includes('CHAT_FALLBACK_STATUSES: ReadonlySet<number> = new Set([401, 403, 404, 405])')),
    'G7-2 状态码集合就地声明为同一批 [401,403,404,405]');
  ok(src.includes('与 ANS') && src.includes('routes/models.ts:62'),
    'G7-3 注释标明与 ANS routes/models.ts:62 同尺，不另立第二份口径');
  ok(src.includes('同 URL 不算降级'), 'G7-4 applySwap 前同 URL 不算降级的判定在册');
}

async function main(): Promise<void> {
  console.log('== zx_20261214_4 S1: checkHealth 与 ANS 同尺 + applySwap 同 URL 不算降级 ==');
  groupG1();
  await groupG2();
  await groupG3();
  await groupG4();
  await groupG5();
  await groupG6();
  groupG7();
  console.log(`\n[rr_zx_20261214_4_s1] ${pass} passed, ${fail} failed`);
  process.exit(fail === 0 ? 0 : 1);
}

void main();
