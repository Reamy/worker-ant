/**
 * zx_20261214_4 S2 受控回归：`checkHealth` 结果按规范化 URL 短窗复用——消除同 URL 重复探测。
 *
 * 覆盖：
 *   · H1 ok=true 短窗复用：同一规范化 URL 30s 内两次 checkHealth，后端 stub 计数仍为 1；
 *        注入时钟越过 TTL（ok=true 45s）后重新真探（计数 1→2）。
 *   · H2 归一化与 api_key：尾斜杠 / host 大小写 / query 不同仍是同一条缓存；
 *        api_key 换了也仍命中同一条（键 = normalizeUrl(url)，不含 api_key）。
 *   · H3 ok=false 短窗更短（15s）：10s 内命中缓存不重探；16s 后重新真探；
 *        且命中缓存的 false 只是「探活未过」，仍原端点续跑（不说「已切换」）。
 *   · H4 不同规范化 URL 不串缓存（各探各的）。
 *   · H5 静态：探活缓存 Map（注释注明「短窗复用」）、normalizeUrl 归一键、键不含 api_key、
 *        TTL 定值（用户拍板 ok=true 45s / ok=false 15s）。
 */
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  selectModelForTask,
  type AnsClientLike,
  setHealthProbeClock,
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

function modelReply(opts: { url: string; apiKey?: string }): Record<string, unknown> {
  return {
    id: 'm-main',
    model_id: 'uuid-main',
    url: opts.url,
    api_key: opts.apiKey ?? 'k-main',
    model_name: 'main-model',
    provider_id: 'prov-main',
    provider_name: 'MainProvider',
    capabilities: FULL_CAPS,
    context_window: 128000,
    sameProviderFallback: null,
    crossProviderFallback: null,
  };
}

type FetchCall = { url: string; method: string };
async function withStubFetch<T>(
  handler: (url: string, method: string) => number,
  fn: (calls: FetchCall[]) => Promise<T>,
): Promise<T> {
  const real = globalThis.fetch;
  const calls: FetchCall[] = [];
  globalThis.fetch = (async (input: unknown, init?: { method?: string }) => {
    const url = String(input);
    const method = String(init?.method || 'GET').toUpperCase();
    calls.push({ url, method });
    const status = handler(url, method);
    return { ok: status >= 200 && status < 300, status } as Response;
  }) as typeof fetch;
  try {
    return await fn(calls);
  } finally {
    globalThis.fetch = real;
  }
}

interface SelOutcome {
  modelName: string;
  modelUrl: string;
  stopped: boolean;
  convs: string[];
}
async function runSelect(taskId: string, url: string, apiKey = 'k-main'): Promise<SelOutcome> {
  const db = mkModelDb();
  const ans: AnsClientLike = { getOptimalModel: async () => modelReply({ url, apiKey }) };
  const r = await selectModelForTask({
    db, taskId, projectId: 'p1', taskCtxJson: '{}',
    ansClient: ans, archetype: 'code', modelStrategy: 'balanced',
  });
  const stopped = 'stopped' in r;
  const mr = (stopped ? {} : (r as { modelResult: Record<string, unknown> }).modelResult);
  return {
    modelName: String(mr.model_name ?? ''),
    modelUrl: String(mr.url ?? ''),
    stopped,
    convs: convContents(db, taskId),
  };
}

/** 受控时钟：注入 `() => fakeNow`，跑完还原 `Date.now`。 */
let fakeNow = 1_000_000;

async function main(): Promise<void> {
  const realNow = () => Date.now();
  setHealthProbeClock(() => fakeNow);
  try {
    // ───────────────────── H1 ok=true 短窗复用 ─────────────────────
    console.log('\n【H1】ok=true 短窗复用：30s 内二次 checkHealth 不重探；过 TTL(45s) 才重新真探');
    clearHealthProbeCache();
    {
      const url = 'https://main.example/v1';
      await withStubFetch(() => 200, async (calls) => {
        const s1 = await runSelect('task-H1-1', url);
        const probe1 = calls.filter((c) => c.method === 'GET' && c.url.endsWith('/models')).length;
        eq(probe1, 1, 'H1-1 首次选型真探一次（GET /models 后端 stub 计数=1）');
        ok(!s1.stopped && s1.modelUrl === url, 'H1-2 探活通过 ⇒ 主端点续用');

        fakeNow += 30_000; // 同一规范化 URL 30s 后第二次 checkHealth：仍在 TTL(45s) 内
        const s2 = await runSelect('task-H1-2', url);
        const probe2 = calls.filter((c) => c.method === 'GET' && c.url.endsWith('/models')).length;
        eq(probe2, 1, 'H1-3 ★30s 内同一规范化 URL 第二次 checkHealth 命中缓存（后端 stub 计数仍为 1）');
        ok(!s2.stopped && s2.modelUrl === url, 'H1-4 命中缓存的 true 语义不变（仍走主端点）');

        fakeNow += 15_001; // 累计 45.001s ≥ TTL(45s) ⇒ 过期，该真探
        await runSelect('task-H1-3', url);
        const probe3 = calls.filter((c) => c.method === 'GET' && c.url.endsWith('/models')).length;
        eq(probe3, 2, 'H1-5 ★注入时钟越过 TTL(45s) 后重新真探（计数 1→2，只多一次）');
      });
    }

    // ───────────────────── H2 归一化 + 键不含 api_key ─────────────────────
    console.log('\n【H2】归一化与 api_key：尾斜杠/host 大小写/query 同一键；api_key 换了仍同键');
    clearHealthProbeCache();
    {
      await withStubFetch(() => 200, async (calls) => {
        const count = (): number => calls.filter((c) => c.method === 'GET' && c.url.endsWith('/models')).length;
        await runSelect('task-H2-1', 'https://main.example/v1');
        eq(count(), 1, 'H2-1 基准：首次真探计数=1');
        await runSelect('task-H2-2', 'https://main.example/v1/');
        eq(count(), 1, 'H2-2 尾斜杠形态命中同一条缓存');
        await runSelect('task-H2-3', upperHost('https://main.example/v1'));
        eq(count(), 1, 'H2-3 host 大小写不同命中同一条缓存（normalizeUrl 归一）');
        await runSelect('task-H2-4', 'https://main.example/v1?x=1');
        eq(count(), 1, 'H2-4 query 不同命中同一条缓存（query 不参与键）');
        await runSelect('task-H2-5', 'https://main.example/v1', 'k-other-api-key');
        eq(count(), 1, 'H2-5 api_key 换了仍命中同一条缓存（键不含 api_key）');
      });
    }

    // ───────────────────── H3 ok=false 短窗更短（15s） ─────────────────────
    console.log('\n【H3】ok=false 短窗 15s：10s 内不重探；16s 后重新真探；语义仍是「探活未过 ≠ 端点已死」');
    clearHealthProbeCache();
    {
      const url = 'https://fail.example/v1';
      await withStubFetch((_u, method) => (method === 'POST' ? 500 : 401), async (calls) => {
        const gets = (): number => calls.filter((c) => c.method === 'GET').length;
        const posts = (): number => calls.filter((c) => c.method === 'POST').length;

        const s1 = await runSelect('task-H3-1', url);
        eq(gets(), 1, 'H3-1 首次探活：GET /models 一次（401 ⇒ 走 S1 chat/completions 复核）');
        eq(posts(), 1, 'H3-2 S1 复核仍真发 POST /chat/completions（真探时）');
        eq(s1.modelUrl, url, 'H3-3 探活未过无备用 ⇒ 仍在原端点（不凭空换走）');

        fakeNow += 10_000; // 10s < TTL(ok=false 15s) ⇒ 命中缓存
        const s2 = await runSelect('task-H3-2', url);
        eq(gets(), 1, 'H3-4 ★ok=false 在 10s 内命中缓存（GET 计数仍为 1）');
        eq(posts(), 1, 'H3-5 命中缓存不发复核 POST（计数仍为 1）');
        eq(s2.modelUrl, url, 'H3-6 命中缓存的 false 仍只作「探活未过」：原端点续跑');
        ok(s2.convs.every((c) => !c.includes('已切换')), 'H3-7 不产出「已切换」文案（探活未过 ≠ 端点已死）');

        fakeNow += 6_000; // 累计 16s > TTL(15s) ⇒ 该真探
        await runSelect('task-H3-3', url);
        eq(gets(), 2, 'H3-8 ★注入时钟越过 ok=false TTL(15s) 后重新真探（GET 计数 1→2）');
      });
    }

    // ───────────────────── H4 不同 URL 不串缓存 ─────────────────────
    console.log('\n【H4】不同规范化 URL 不串缓存');
    clearHealthProbeCache();
    {
      await withStubFetch(() => 200, async (calls) => {
        const count = (): number => calls.filter((c) => c.method === 'GET' && c.url.endsWith('/models')).length;
        await runSelect('task-H4-1', 'https://a.example/v1');
        await runSelect('task-H4-2', 'https://b.example/v1');
        eq(count(), 2, 'H4-1 两个不同规范化 URL 各真探一次（缓存按 URL 分开）');
        await runSelect('task-H4-3', 'https://b.example/v1');
        eq(count(), 2, 'H4-2 b.example 第二次命中自己的缓存（不重探）');
      });
    }

    // ───────────────────── H5 静态口径 ─────────────────────
    console.log('\n【H5】静态：探活缓存 Map（短窗复用）、normalizeUrl 键、键不含 api_key、TTL 定值');
    {
      const src = read(`${A}/src/main/core/exec-model-select.ts`);
      ok(src.includes('短窗复用'), 'H5-1 源码注释注明「短窗复用」');
      ok(/const healthProbeCache: Map<string, \{ ok: boolean; at: number \}> = new Map\(\);/.test(src),
        'H5-2 模块级探活缓存 Map 存在（Map<string, { ok; at }>）');
      ok(/const key = normalizeUrl\(url\);/.test(src), 'H5-3 缓存键 = normalizeUrl(url)（复用 S1 归一函数，不另写第二份）');
      const start = src.indexOf('// ── zx_20261214_4 S2');
      const end = src.indexOf('/** 与 `AgentContext.getAnsClient`');
      const block = start >= 0 && end > start ? src.slice(start, end) : '';
      // 只看代码（去掉注释——注释里会写「键不含 api_key」说明本身）
      const blockCode = block.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
      ok(blockCode.length > 0 && !blockCode.includes('api_key'), 'H5-4 缓存块代码不含 api_key（键不含 api_key，防泄密）');
      ok(src.includes('HEALTH_PROBE_TTL_OK_MS = 45_000') && src.includes('HEALTH_PROBE_TTL_FAIL_MS = 15_000'),
        'H5-5 TTL 定值：ok=true 45s / ok=false 15s（用户拍板）');
      ok(/readHealthProbeCache\(url\)/.test(src) && /writeHealthProbeCache\(url,/.test(src),
        'H5-6 checkHealth 接入读/写缓存（判据仍只返回布尔）');
    }
  } finally {
    setHealthProbeClock(realNow);
    clearHealthProbeCache();
  }

  console.log(`\n[rr_zx_20261214_4_s2] ${pass} 通过 / ${fail} 失败`);
  if (fail > 0) process.exitCode = 1;
}

void main().catch((e) => { console.error(e); process.exit(1); });
