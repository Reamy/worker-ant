/**
 * zx_20261215_2 S6 受控回归：选型实跑验证——ui/design 任务命中标签、无空池、无误降。
 *
 * 定性与病根（方案 §S6）：S4 改了能力闭集/目录打标/桌面映射、S5 对了齐，但「改对了没有」只有
 *   一次**真机选型**才知道：`ui` 任务 requested=`['chat','function-calling','ui','vision']` 打出去，
 *   ANS 是否真的全中池命中一个带 `ui` 标的模型？还是全中池空、静默退 `partial`（此时「打通」是假打通）？
 *   本脚本是用来证伪「自欺式打通」的——**真打进 ANS 选型链路**（真目录 + 真 `resolveOptimalModel`
 *   → 真 `matchOptimalModel` → 真桌面 `selectModelForTask` → 真落库 + chip 刷新判定），不是 grep 计数。
 *
 * 判据分五组（全部走**生产真实现**，不手抄等价物）：
 *   A 判型与能力派生：两条真标本（界面交互题面 / 视觉设计题面）→ `classifyArchetypeDetailed` 判
 *     `ui` / `design` → `deriveModelCapabilities` 产出含真标 → `buildModelRequest` 的 strategy 为
 *     `capability-best`（与 `ADAPTIVE_STRATEGIES` 真源一致）。
 *   B 真打 ANS 选型：用**真推荐目录** `apps/ans-server/src/data/recommended-models.json` 播种内存库
 *     （逐条模型 capabilities 原样 JSON.stringify），调 ANS 路由唯一实现 `resolveOptimalModel`
 *     → 断言非空池、`capabilityMatch='full'`、命中模型 capabilities 含 `ui`/`design`、该模型在目录
 *     确带此标；并附「选型日志片段」。负标本：摘掉标签 ⇒ `partial`（full 不是无条件真）；空库 ⇒ 报错。
 *   C 桌面真选型链路（`selectModelForTask`）：ANS 回包原样喂给桌面引擎（探活 stub 全通过）→
 *     选型落库 `context_json.model_selection`、`capabilityMatch='full'`、会话恰一条 `[选型]` 行、
 *     无 `[降级选型]`/`[能力不符]`（无误降 partial）；最终在用模型带真标（目录可查）。
 *   D 换路 chip 跟随不回退：ui/design 任务执行期若发生换路（主端点探活未过 → 同 provider 备用），
 *     落库 `model_selection.model` 随跳走 = 换路后在用模型、能力随跳走（仍 full）、
 *     `shouldRefetchOnStepModel(选型, 换路信号)` 为真（chip 补读）；普通路由不误补读。
 *   E 回归边界与接线：既有 6 形态 requested 集与派生**逐值不变**、在真目录上仍全 `full`；
 *     chip 刷新链路接线在册；闭集→映射真标未漂移；`capability-best` 口径锚点未改。
 *
 * 纪律：断言文案不含失败字形「✗」（run-rr-all 以「✗」计失败记号）。
 */
import fs from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { checkBuildPins } from './lib/rr-pins.js';
import {
  ADAPTIVE_STRATEGIES,
  classifyArchetypeDetailed,
  type TaskArchetype,
} from '../apps/worker-ant-desktop/src/main/core/task-archetype.js';
import {
  ARCHETYPE_EXTRA_CAPABILITIES,
  buildModelRequest,
  deriveModelCapabilities,
} from '../apps/worker-ant-desktop/src/main/core/model-request.js';
import { resolveOptimalModel } from '../apps/ans-server/src/routes/optimal-model.js';
import { encryptApiKey } from '../apps/ans-server/src/utils/security.js';
import {
  clearHealthProbeCache,
  selectModelForTask,
} from '../apps/worker-ant-desktop/src/main/core/exec-model-select.js';
import {
  formatModelSelectionReason,
  isStepModelSwapSignal,
  shouldRefetchOnStepModel,
  type ModelSelection,
} from '../apps/worker-ant-desktop/src/main/core/model-selection.js';

import { installTaskDetailSourceRedirect } from './lib/task-detail-src.js';
installTaskDetailSourceRedirect();

let pass = 0;
let fail = 0;

/** 记账式断言：成功打 ok、失败打 FAIL 并累计（与全仓 rr 同一口径）。 */
function ok(cond: boolean, label: string, detail?: string): void {
  if (cond) { pass++; console.log(`  ok ${label}${detail ? ` — ${detail}` : ''}`); }
  else { fail++; console.error(`  FAIL ${label}${detail ? ` — ${detail}` : ''}`); }
}

const read = (p: string): string => fs.readFileSync(p, 'utf8');

// ── 目录真源（与 ANS 启动同步同一个文件） ────────────────────────────────────────
const CATALOG_PATH = 'apps/ans-server/src/data/recommended-models.json';
interface CatalogProvider { id: string; name: string; base_url?: string }
interface CatalogModel {
  id: string; provider_id: string; name: string; capabilities?: string[];
  context_window?: number; max_output_tokens?: number;
  input_price_per_1k?: number; output_price_per_1k?: number;
}
interface CatalogConfig { providers: CatalogProvider[]; models: CatalogModel[] }
const CATALOG: CatalogConfig = JSON.parse(read(CATALOG_PATH)) as CatalogConfig;

/** 按 id / 名称在真目录里查一行模型（目录是打标的唯一真源）。 */
const catalogById = (id: string): CatalogModel | undefined => CATALOG.models.find((m) => m.id === id);
const catalogByName = (name: string): CatalogModel | undefined => CATALOG.models.find((m) => m.name === name);

// ── 真标本：两条可判型的「界面交互」/「视觉设计」任务题面 ──────────────────────────
/**
 * 标本取自真实任务形态（标题 + 描述，与 `agent-executor` 的 `${title} ${description}` 同一拼法）。
 * ⚠ ui 标本**刻意不含「视觉/配色/版式」**——那簇关键词先于交互簇命中 `design`（见 `task-archetype.ts` 规则序）。
 */
const SPECIMENS: Record<'ui' | 'design', { title: string; description: string }> = {
  ui: {
    title: '任务详情页模型 chip 悬停反馈交互优化',
    description: '给任务详情页的模型 chip 增加悬停高亮与点击反馈，补齐键盘操作与焦点态；交互过渡自然，不改变现有布局；验收：悬停 150ms 内出现明细，Tab 可聚焦、Enter 可展开。',
  },
  design: {
    title: '后台配色与版式视觉规范评审',
    description: '统一后台的配色与版式，评审这套界面的视觉层级与留白，给出改法并输出一份视觉规范；验收：色板、字号、间距与层级有明确取值，旧版式逐条对照。',
  },
};
const specimenText = (a: 'ui' | 'design'): string => `${SPECIMENS[a].title} ${SPECIMENS[a].description}`;

// ── ANS 夹具库（与生产同形的最小表结构；capabilities 按目录原样落 JSON） ──────────
/**
 * 用真推荐目录播种一份内存 ANS 库：providers / models（capabilities 原样 JSON）/
 * 每模型一条 active 端点（目录只描述模型、端点由用户配置；rr 里按模型一一配一条，等价于
 * 「目录里每个在册模型都配了可用端点」这一最常见形态）。
 * `stripCaps` 供负标本「摘掉某能力标」用（返回 null 表示不动该模型）。
 */
function mkCatalogDb(stripCaps?: (caps: string[]) => string[]): InstanceType<typeof DatabaseSync> {
  const db = new DatabaseSync(':memory:');
  db.exec(`
    CREATE TABLE ans_ai_providers (id TEXT PRIMARY KEY, name TEXT NOT NULL, base_url TEXT, status TEXT DEFAULT 'active', enabled INTEGER DEFAULT 1, source TEXT DEFAULT 'user');
    CREATE TABLE ans_ai_models (id TEXT PRIMARY KEY, provider_id TEXT, name TEXT NOT NULL, capabilities TEXT DEFAULT '[]', context_window INTEGER DEFAULT 4096, max_output_tokens INTEGER DEFAULT 1024, input_price_per_1k REAL DEFAULT 0.0, output_price_per_1k REAL DEFAULT 0.0, status TEXT DEFAULT 'active', enabled INTEGER DEFAULT 1, source TEXT DEFAULT 'user', description TEXT DEFAULT '', resource_group TEXT DEFAULT '');
    CREATE TABLE ans_model_endpoints (id TEXT PRIMARY KEY, model_id TEXT, url TEXT NOT NULL, api_key_ref TEXT NOT NULL, priority INTEGER DEFAULT 0, weight REAL DEFAULT 1.0, status TEXT DEFAULT 'active', last_latency_ms INTEGER DEFAULT 0, resource_group TEXT DEFAULT '');
  `);
  const insP = db.prepare('INSERT INTO ans_ai_providers (id, name, base_url, status, enabled, source) VALUES (?,?,?,?,?,?)');
  const insM = db.prepare('INSERT INTO ans_ai_models (id, provider_id, name, capabilities, context_window, max_output_tokens, input_price_per_1k, output_price_per_1k, status, enabled, source) VALUES (?,?,?,?,?,?,?,?,?,?,?)');
  const insE = db.prepare('INSERT INTO ans_model_endpoints (id, model_id, url, api_key_ref, priority, weight, status, last_latency_ms) VALUES (?,?,?,?,?,?,?,?)');
  const key = encryptApiKey('s6-test-key');
  for (const p of CATALOG.providers) {
    insP.run(p.id, p.name, p.base_url ?? `https://${p.id}.example.com/v1`, 'active', 1, 'system');
  }
  for (const m of CATALOG.models) {
    const caps = m.capabilities ?? [];
    const stored = stripCaps ? stripCaps([...caps]) : caps;
    insM.run(
      m.id, m.provider_id, m.name, JSON.stringify(stored),
      m.context_window ?? 4096, m.max_output_tokens ?? 1024,
      m.input_price_per_1k ?? 0, m.output_price_per_1k ?? 0, 'active', 1, 'system',
    );
    const prov = CATALOG.providers.find((p) => p.id === m.provider_id);
    const base = (prov?.base_url ?? `https://${m.provider_id}.example.com/v1`).replace(/\/$/, '');
    insE.run(`ep-${m.id}`, m.id, `${base}/s6-${m.id}`, key, 0, 1.0, 'active', 0);
  }
  return db;
}

/** 空池夹具：表在、一个模型都没有（负标本：空池必须被检出，不得静默 full）。 */
function mkEmptyDb(): InstanceType<typeof DatabaseSync> {
  const db = new DatabaseSync(':memory:');
  db.exec(`
    CREATE TABLE ans_ai_providers (id TEXT PRIMARY KEY, name TEXT NOT NULL, base_url TEXT, status TEXT DEFAULT 'active', enabled INTEGER DEFAULT 1, source TEXT DEFAULT 'user');
    CREATE TABLE ans_ai_models (id TEXT PRIMARY KEY, provider_id TEXT, name TEXT NOT NULL, capabilities TEXT DEFAULT '[]', context_window INTEGER DEFAULT 4096, max_output_tokens INTEGER DEFAULT 1024, input_price_per_1k REAL DEFAULT 0.0, output_price_per_1k REAL DEFAULT 0.0, status TEXT DEFAULT 'active', enabled INTEGER DEFAULT 1, source TEXT DEFAULT 'user', description TEXT DEFAULT '', resource_group TEXT DEFAULT '');
    CREATE TABLE ans_model_endpoints (id TEXT PRIMARY KEY, model_id TEXT, url TEXT NOT NULL, api_key_ref TEXT NOT NULL, priority INTEGER DEFAULT 0, weight REAL DEFAULT 1.0, status TEXT DEFAULT 'active', last_latency_ms INTEGER DEFAULT 0, resource_group TEXT DEFAULT '');
  `);
  return db;
}

/** 桌面侧 wa_* 夹具（逐列照抄 zx_20261214_2 S3 的既有夹具，不放宽）。 */
const WA_SCHEMA = `
CREATE TABLE wa_settings (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at TEXT DEFAULT (datetime('now')));
CREATE TABLE wa_tasks (id TEXT PRIMARY KEY, project_id TEXT, status TEXT DEFAULT 'pending', context_json TEXT DEFAULT '{}', created_at TEXT DEFAULT (datetime('now')), updated_at TEXT DEFAULT (datetime('now')));
CREATE TABLE wa_task_conversations (id TEXT PRIMARY KEY, task_id TEXT, role TEXT, content TEXT, token_count INTEGER DEFAULT 0, created_at TEXT DEFAULT (datetime('now')));
CREATE TABLE wa_im_channels (id TEXT PRIMARY KEY, channel_type TEXT, status TEXT DEFAULT 'active');
CREATE TABLE wa_im_conversations (id TEXT PRIMARY KEY, channel_id TEXT, external_user_id TEXT, direction TEXT, message_json TEXT, created_at TEXT DEFAULT (datetime('now')));
CREATE TABLE wa_im_notify_log (id TEXT PRIMARY KEY, project_id TEXT, task_id TEXT, kind TEXT, suppressed INTEGER DEFAULT 0, outcome TEXT DEFAULT '', detail TEXT DEFAULT '', at INTEGER);
`;
function mkWaDb(taskId: string): InstanceType<typeof DatabaseSync> {
  const db = new DatabaseSync(':memory:');
  db.exec(WA_SCHEMA);
  // 兄弟键兄弟命：json_set 只动 model_selection 一个键（不整份覆写 context_json）。
  db.prepare('INSERT INTO wa_tasks (id, context_json) VALUES (?, ?)')
    .run(taskId, JSON.stringify({ keep_me: 42, task_goal: 'S6 实跑标本（勿被选型落库抹掉）' }));
  return db;
}

/** 读回落库的选型记录（与 GUI chip 补读同一份：`context_json.model_selection`）。 */
function readPersistedSelection(db: InstanceType<typeof DatabaseSync>, taskId: string): { ms: ModelSelection | null; ctx: string } {
  const row = db.prepare("SELECT json_extract(context_json, '$.model_selection') AS ms, context_json AS ctx FROM wa_tasks WHERE id = ?")
    .get(taskId) as { ms: string | null; ctx: string } | undefined;
  return { ms: row?.ms ? (JSON.parse(String(row.ms)) as ModelSelection) : null, ctx: String(row?.ctx ?? '{}') };
}

/** 某任务的全部 system 会话行（排查「有无降级/不符」与「恰一条 [选型]」）。 */
function systemLines(db: InstanceType<typeof DatabaseSync>, taskId: string): string[] {
  return (db.prepare('SELECT content FROM wa_task_conversations WHERE task_id = ?').all(taskId) as Array<{ content: string }>)
    .map((c) => String(c.content));
}

/** 换路夹具：同 provider 两张同价模型（capability-best 选 priority 高者；同价 ⇒ 成本护栏不动手），
 *  探活只认 `t2.example.com` ⇒ 主端点必换路到同 provider 备用。 */
function mkSwapFixtureDb(): InstanceType<typeof DatabaseSync> {
  const db = new DatabaseSync(':memory:');
  db.exec(`
    CREATE TABLE ans_ai_providers (id TEXT PRIMARY KEY, name TEXT NOT NULL, base_url TEXT, status TEXT DEFAULT 'active', enabled INTEGER DEFAULT 1, source TEXT DEFAULT 'user');
    CREATE TABLE ans_ai_models (id TEXT PRIMARY KEY, provider_id TEXT, name TEXT NOT NULL, capabilities TEXT DEFAULT '[]', context_window INTEGER DEFAULT 4096, max_output_tokens INTEGER DEFAULT 1024, input_price_per_1k REAL DEFAULT 0.0, output_price_per_1k REAL DEFAULT 0.0, status TEXT DEFAULT 'active', enabled INTEGER DEFAULT 1, source TEXT DEFAULT 'user', description TEXT DEFAULT '', resource_group TEXT DEFAULT '');
    CREATE TABLE ans_model_endpoints (id TEXT PRIMARY KEY, model_id TEXT, url TEXT NOT NULL, api_key_ref TEXT NOT NULL, priority INTEGER DEFAULT 0, weight REAL DEFAULT 1.0, status TEXT DEFAULT 'active', last_latency_ms INTEGER DEFAULT 0, resource_group TEXT DEFAULT '');
  `);
  const key = encryptApiKey('s6-swap-key');
  const caps = JSON.stringify(['chat', 'function-calling', 'code', 'vision', 'ui', 'design']);
  db.exec(`INSERT INTO ans_ai_providers (id, name, base_url, status, enabled, source) VALUES ('p-swap', '换路测试供应商', 'https://primary.example.com/v1', 'active', 1, 'system')`);
  db.prepare('INSERT INTO ans_ai_models (id, provider_id, name, capabilities, context_window, max_output_tokens, input_price_per_1k, output_price_per_1k, status, enabled, source) VALUES (?,?,?,?,?,?,?,?,?,?,?)')
    .run('m-primary', 'p-swap', 'swap-primary-model', caps, 128000, 8192, 0.01, 0.02, 'active', 1, 'system');
  db.prepare('INSERT INTO ans_ai_models (id, provider_id, name, capabilities, context_window, max_output_tokens, input_price_per_1k, output_price_per_1k, status, enabled, source) VALUES (?,?,?,?,?,?,?,?,?,?,?)')
    .run('m-t2', 'p-swap', 'swap-t2-model', caps, 128000, 8192, 0.01, 0.02, 'active', 1, 'system');
  db.prepare('INSERT INTO ans_model_endpoints (id, model_id, url, api_key_ref, priority, weight, status, last_latency_ms) VALUES (?,?,?,?,?,?,?,?)')
    .run('e-primary', 'm-primary', 'https://primary.example.com/v1', key, 5, 1.0, 'active', 0);
  db.prepare('INSERT INTO ans_model_endpoints (id, model_id, url, api_key_ref, priority, weight, status, last_latency_ms) VALUES (?,?,?,?,?,?,?,?)')
    .run('e-t2', 'm-t2', 'https://t2.example.com/v1', key, 0, 1.0, 'active', 0);
  return db;
}

/** 选型日志片段（逐条打印，附进收口证据）：strategy / requested / 命中模型 / capabilityMatch。 */
function logSelectionLine(o: { archetype: string; strategy: string; requested: string[]; model: string; modelId: string; capabilityMatch: string; extra?: string }): void {
  console.log(`  [选型日志] archetype=${o.archetype} strategy=${o.strategy} requested=[${o.requested.join(',')}]`
    + ` model=${o.model} modelId=${o.modelId || '(空)'} capabilityMatch=${o.capabilityMatch}${o.extra ? ` ${o.extra}` : ''}`);
}

async function main(): Promise<void> {
  checkBuildPins(ok);

  // ═══ A｜判型与能力派生（真实现）══════════════════════════════════════════════════
  console.log('\n【A】判型与能力派生：ui/design 标本 → 判型 → 产出含真标 → strategy=capability-best');
  for (const a of ['ui', 'design'] as const) {
    const dec = classifyArchetypeDetailed(specimenText(a));
    ok(
      dec.archetype === a && dec.source === 'keyword',
      `A1.${a} ★「${SPECIMENS[a].title}」判型 = ${a}（关键词判型）`,
      `${dec.archetype}（${dec.source}：${dec.reason}）`,
    );
    const caps = deriveModelCapabilities(a);
    const capsMedia = deriveModelCapabilities(a, { hasMedia: true });
    ok(
      caps.includes(a) && !caps.includes('vision') && capsMedia.includes('vision') && caps[0] === 'chat' && caps[1] === 'function-calling',
      `A2.${a} ★${a} 派生含真标 [${a}]（无媒体不含 vision；hasMedia 追加 vision；底线 chat/function-calling 在前）`,
      `caps=${caps.join(',')} media=${capsMedia.join(',')}`,
    );
    const req = buildModelRequest({ archetype: a, strategy: ADAPTIVE_STRATEGIES[a].modelStrategy });
    ok(
      req.strategy === 'capability-best' && (req.capabilities as string[]).join(',') === caps.join(','),
      `A3.${a} ★buildModelRequest(${a}) 的 strategy=capability-best 且 capabilities 与派生同值`,
      `strategy=${String(req.strategy)} capabilities=[${(req.capabilities as string[]).join(',')}]`,
    );
    ok(
      ADAPTIVE_STRATEGIES[a].modelStrategy === 'capability-best',
      `A4.${a} ADAPTIVE_STRATEGIES.${a}.modelStrategy 为 capability-best（日志策略口径同源）`,
      String(ADAPTIVE_STRATEGIES[a].modelStrategy),
    );
  }

  // ═══ B｜真打 ANS 选型（真推荐目录 + 真 resolveOptimalModel → matchOptimalModel）═══════
  console.log('\n【B】真打 ANS 选型：真目录播种 → resolveOptimalModel（= /api/v1/models/optimal 唯一实现）');
  {
    const uiTagged = CATALOG.models.filter((m) => (m.capabilities ?? []).includes('ui')).length;
    const designTagged = CATALOG.models.filter((m) => (m.capabilities ?? []).includes('design')).length;
    ok(
      uiTagged >= 1 && designTagged >= 1,
      'B0 ★真目录打标仍在册（S4 打标未被清空：ui / design 各 ≥1）',
      `目录 ${CATALOG.models.length} 个模型，ui 标 ${uiTagged} 个，design 标 ${designTagged} 个`,
    );

    const catDb = mkCatalogDb();
    for (const a of ['ui', 'design'] as const) {
      const req = buildModelRequest({ archetype: a, strategy: 'capability-best' });
      const demands = req.capabilities as string[];
      // 全中池（按目录逐模型验：请求能力全具备者）——非空即「无空池」的原始事实
      const pool = CATALOG.models.filter((m) => demands.every((c) => (m.capabilities ?? []).includes(c)));
      ok(pool.length >= 1, `B1.${a} ★真目录全中池非空（具备 [${demands.join(',')}] 的模型 ${pool.length} 个）`, pool.slice(0, 6).map((m) => m.id).join(','));

      const res = resolveOptimalModel(catDb as never, req as never);
      const err = (res as { error?: { code?: string; message?: string; diagnostics?: { summary?: string } } }).error;
      ok(!err, `B2.${a} ★真 ANS 有解（非空池/非报错）`, err ? `${err.code}: ${err.message} ${err.diagnostics?.summary ?? ''}` : '有 primary');
      if (err) continue;
      const r = res as {
        id: string; model_name: string; capabilities: string[]; capabilityMatch: string;
        capabilityFallback?: string; urlFallback?: boolean;
      };
      ok(
        r.capabilityMatch === 'full',
        `B3.${a} ★★capabilityMatch='full'（不是 partial 误降）`,
        String(r.capabilityMatch),
      );
      ok(
        r.capabilities.includes(a) && demands.every((c) => r.capabilities.includes(c)),
        `B4.${a} ★命中模型自陈能力含 ${a} 且覆盖全部请求能力`,
        `命中能力 [${r.capabilities.join(',')}]`,
      );
      const row = catalogById(r.id) ?? catalogByName(r.model_name);
      ok(
        !!row && (row.capabilities ?? []).includes(a),
        `B5.${a} ★命中模型确在 S4 打过 ${a} 标（目录可查）`,
        row ? `id=${row.id} name=${row.name} caps=${(row.capabilities ?? []).join(',')}` : `目录查无：id=${r.id} name=${r.model_name}`,
      );
      ok(r.capabilityFallback === undefined && r.urlFallback !== true,
        `B6.${a} 未发生排除能力回退/端点避让回退（无隐性兜底）`,
        `capabilityFallback=${String(r.capabilityFallback)} urlFallback=${String(r.urlFallback)}`);
      logSelectionLine({
        archetype: a, strategy: String(req.strategy), requested: demands,
        model: r.model_name, modelId: r.id, capabilityMatch: r.capabilityMatch,
        extra: `全中池=${pool.length}`,
      });

      // B-neg：摘掉该能力的全部打标 ⇒ 全中池为空 ⇒ ANS 必须如实退 partial（full 不是无条件真）
      const strippedDb = mkCatalogDb((caps) => caps.filter((c) => c !== a));
      const nres = resolveOptimalModel(strippedDb as never, req as never);
      const nm = (nres as { capabilityMatch?: string; error?: unknown });
      ok(
        !nm.error && nm.capabilityMatch === 'partial',
        `B7.${a} ★负标本：摘掉目录里全部 ${a} 标 ⇒ resolveOptimalModel 如实退 partial（判据抓得到误降）`,
        `capabilityMatch=${String(nm.capabilityMatch)} error=${String(!!nm.error)}`,
      );
    }

    // B-neg2：空库 ⇒ 零命中必须报错（不是静默 full/partial）
    const emptyDb = mkEmptyDb();
    const eres = resolveOptimalModel(emptyDb as never, buildModelRequest({ archetype: 'ui', strategy: 'capability-best' }) as never);
    const ec = (eres as { error?: { code?: string } }).error?.code;
    ok(ec === 'NOT_FOUND', 'B8 ★负标本：空库 ⇒ 如实报 NOT_FOUND（空池会被检出，不静默充数）', String(ec));
  }

  // ═══ C｜桌面真选型链路：selectModelForTask（ANS 回包原样喂入）═══════════════════════
  console.log('\n【C】桌面真选型链路：selectModelForTask（真 ANS 回包 → 落库 → 会话账）');
  {
    const catDb = mkCatalogDb();
    const realFetch = globalThis.fetch;
    // 探活全通过（不是测换路，换路在 D 组）：`/models` 回 200
    globalThis.fetch = (async () => ({
      ok: true, status: 200, json: async () => ({ data: [] }), text: async () => '',
    } as unknown as Response)) as unknown as typeof fetch;
    try {
      for (const a of ['ui', 'design'] as const) {
        const taskId = `task-S6-${a}`;
        const wadb = mkWaDb(taskId);
        const strategy = ADAPTIVE_STRATEGIES[a].modelStrategy;
        const r = await selectModelForTask({
          db: wadb as never, taskId, projectId: 'p-s6',
          taskCtxJson: JSON.stringify({ keep_me: 42, task_goal: 'S6 实跑标本（勿被选型落库抹掉）' }),
          ansClient: { getOptimalModel: async (p) => resolveOptimalModel(catDb as never, p as never) as never },
          archetype: a, modelStrategy: strategy, strategySource: 'default',
        });
        ok(!('stopped' in r), `C1.${a} 选型完成（未被策略闸拦下）`);
        if ('stopped' in r) continue;

        const req = buildModelRequest({ archetype: a, strategy });
        const demands = req.capabilities as string[];
        const sel = r.modelSelection;
        ok(sel.capabilityMatch === 'full', `C2.${a} ★★落定选型 capabilityMatch='full'（无误降 partial）`, String(sel.capabilityMatch));
        ok(sel.strategy === 'capability-best', `C3.${a} 选型策略 = capability-best（与形态真源一致）`, String(sel.strategy));
        ok(
          (r.modelCapabilities ?? []).includes(a) && demands.every((c) => (r.modelCapabilities ?? []).includes(c)),
          `C4.${a} ★最终在用模型自陈能力含 ${a} 且覆盖请求集（回验能力随跳走）`,
          `实得 [${(r.modelCapabilities ?? []).join(',')}]`,
        );
        const row = catalogByName(sel.model);
        ok(
          !!row && (row.capabilities ?? []).includes(a),
          `C5.${a} ★最终在用模型在目录确带 ${a} 标`,
          row ? `id=${row.id} name=${row.name}` : `目录查无：${sel.model}`,
        );

        const { ms, ctx } = readPersistedSelection(wadb, taskId);
        ok(!!ms, `C6.${a} \`context_json.model_selection\` 真落了库`);
        ok(ms?.model === sel.model && ms?.capabilityMatch === 'full',
          `C7.${a} ★落库选型 ≡ 运行时选型（model / capabilityMatch=full 一致）`,
          `model=${String(ms?.model)} capabilityMatch=${String(ms?.capabilityMatch)}`);
        ok(ms?.reason === formatModelSelectionReason(sel), `C8.${a} 落库 reason 与 formatModelSelectionReason 逐字同源`);
        const ctxObj = JSON.parse(ctx) as Record<string, unknown>;
        ok(ctxObj.keep_me === 42 && ctxObj.task_goal !== undefined, `C9.${a} 兄弟键未被覆写（json_set 单键落库）`);

        const lines = systemLines(wadb, taskId);
        const selLines = lines.filter((l) => l.startsWith('[选型] '));
        ok(selLines.length === 1, `C10.${a} ★恰一条 [选型] 选型账行`, `${selLines.length} 条：${selLines[0] ?? ''}`);
        const degradeLines = lines.filter((l) => l.includes('[降级选型]') || l.includes('[能力不符]'));
        ok(degradeLines.length === 0,
          `C11.${a} ★★无 [降级选型]/[能力不符] 会话行（无误降、无能力不符）`,
          degradeLines.length ? degradeLines.join(' | ') : '零命中');
        ok(selLines[0]?.includes(`能力匹配=full`) === true,
          `C12.${a} [选型] 行写明「能力匹配=full」`, selLines[0] ?? '');

        // chip 刷新基线（不回归）：换路信号才补读，普通路由不补读
        ok(
          shouldRefetchOnStepModel(ms, { fellBack: true }) === true
            && shouldRefetchOnStepModel(ms, { reason: 'mechanical' }) === false,
          `C13.${a} chip 刷新判定基线未回退（换路信号 ⇒ 补读；普通路由 ⇒ 不补读）`,
        );

        logSelectionLine({
          archetype: a, strategy, requested: demands,
          model: sel.model, modelId: String(sel.modelId ?? ''), capabilityMatch: sel.capabilityMatch,
          extra: `reason="${sel.reason}"`,
        });
      }
    } finally {
      globalThis.fetch = realFetch;
    }
  }

  // ═══ D｜换路 chip 跟随不回退（ui/design 执行期发生换路）═════════════════════════════
  console.log('\n【D】换路 chip 跟随不回退：ui/design 执行期主端点探活未过 → 同 provider 备用，落库/chip 随跳走');
  {
    const realFetch = globalThis.fetch;
    // 探活只认 tier2 URL ⇒ 主端点必换路（与 zx_20261214_2 S3 同一手法）
    globalThis.fetch = (async (input: unknown) => {
      const okProbe = String(input).includes('t2.example.com');
      return {
        ok: okProbe, status: okProbe ? 200 : 503,
        json: async () => ({ data: [] }), text: async () => '',
      } as unknown as Response;
    }) as unknown as typeof fetch;
    try {
      for (const a of ['ui', 'design'] as const) {
        clearHealthProbeCache();
        const swapDb = mkSwapFixtureDb();
        const taskId = `task-S6-swap-${a}`;
        const wadb = mkWaDb(taskId);
        const strategy = ADAPTIVE_STRATEGIES[a].modelStrategy;
        const r = await selectModelForTask({
          db: wadb as never, taskId, projectId: 'p-s6',
          taskCtxJson: JSON.stringify({ keep_me: 42, task_goal: 'S6 换路标本' }),
          ansClient: { getOptimalModel: async (p) => resolveOptimalModel(swapDb as never, p as never) as never },
          archetype: a, modelStrategy: strategy, strategySource: 'default',
        });
        ok(!('stopped' in r), `D1.${a} 选型完成（未被拦）`);
        if ('stopped' in r) continue;
        const liveModel = String(r.modelResult.model_name);
        ok(liveModel === 'swap-t2-model', `D2.${a} 夹具确实换到同 provider 备用（主端点探活未过）`, liveModel);

        const { ms } = readPersistedSelection(wadb, taskId);
        ok(!!ms, `D3.${a} \`context_json.model_selection\` 已落库`);
        ok(ms?.model === liveModel && ms?.model !== 'swap-primary-model',
          `D4.${a} ★落库 model ≡ 换路后在用模型（不是被换走的主端点模型）`,
          `落库=${String(ms?.model)} 在用=${liveModel}`);
        ok(ms?.capabilityMatch === 'full',
          `D5.${a} ★换路后选中仍标 capabilityMatch=full（无降级）`, String(ms?.capabilityMatch));
        ok((r.modelCapabilities ?? []).includes(a),
          `D6.${a} ★能力随跳走：换路后在用模型能力清单仍含 ${a}`,
          `[${(r.modelCapabilities ?? []).join(',')}]`);

        const lines = systemLines(wadb, taskId);
        ok(lines.some((l) => l.includes('[降级通知]') && l.includes('已切换至 swap-t2-model')),
          `D7.${a} 换路如实留痕：\`[降级通知] …已切换至 swap-t2-model\``,
          lines.find((l) => l.includes('[降级通知]')) ?? '(无)');
        ok(lines.filter((l) => l.includes('[降级选型]')).length === 0,
          `D8.${a} 换路后无 [降级选型]（备用带齐硬需能力，非能力降级）`);

        // chip 跟随：换路信号 ⇒ 真补读（该判定与 zx_20261214_2 S3 同一条链路）
        ok(shouldRefetchOnStepModel(ms, { fellBack: true }) === true && shouldRefetchOnStepModel(ms, { upgraded: true }) === true,
          `D9.${a} ★chip 跟随不回退：换路信号（fellBack/upgraded）⇒ shouldRefetchOnStepModel=true`);
        ok(isStepModelSwapSignal({ fellBack: true }) === true && isStepModelSwapSignal(null) === false,
          `D10.${a} 换路信号判定与 chip 补读同一口径（空信号不误判）`);
        ok(shouldRefetchOnStepModel(ms, { reason: 'mechanical' }) === false,
          `D11.${a} 未换路的普通路由不误补读（守 MAX_TRIES 棘轮）`);

        logSelectionLine({
          archetype: a, strategy, requested: deriveModelCapabilities(a),
          model: String(ms?.model ?? ''), modelId: String(ms?.modelId ?? ''), capabilityMatch: String(ms?.capabilityMatch ?? ''),
          extra: `换路：主端点 ${'swap-primary-model'} → ${liveModel}`,
        });
      }
    } finally {
      globalThis.fetch = realFetch;
      clearHealthProbeCache();
    }
  }

  // ═══ E｜回归边界与接线（既有 6 形态零回归 + 同源未漂移）═════════════════════════════
  console.log('\n【E】回归边界：既有 6 形态 requested 集逐值不变，真目录上仍全 full；同源/接线在册');
  {
    const LEGACY: TaskArchetype[] = ['code', 'research', 'document', 'analysis', 'configuration', 'conversation'];
    // 六形态 requested 基线（与 zx_20261213_3 S3 D1 同值——本轮扩值不改它们）
    const BASE_CAPS: Record<string, string[]> = {
      code: ['chat', 'function-calling', 'code'],
      research: ['chat', 'function-calling', 'reasoning'],
      analysis: ['chat', 'function-calling', 'reasoning'],
      document: ['chat', 'function-calling'],
      configuration: ['chat', 'function-calling'],
      conversation: ['chat', 'function-calling'],
    };
    const diffs = LEGACY.filter((a) => deriveModelCapabilities(a).join(',') !== BASE_CAPS[a]!.join(','));
    ok(diffs.length === 0, 'E1 ★既有 6 形态 requested 集逐值不变（闭集扩值不改它们的入围条件）',
      diffs.length ? `变了：${diffs.map((a) => `${a}=${deriveModelCapabilities(a).join(',')}`).join(' ')}` : '逐值相同');
    const mediaDiffs = LEGACY.filter((a) => deriveModelCapabilities(a, { hasMedia: true }).join(',') !== `${BASE_CAPS[a]!.join(',')},vision`);
    ok(mediaDiffs.length === 0, 'E2 既有 6 形态（hasMedia）派生逐值不变（仅追加 vision）',
      mediaDiffs.length ? mediaDiffs.join(',') : '逐值相同');
    const leak = LEGACY.filter((a) => deriveModelCapabilities(a).includes('ui') || deriveModelCapabilities(a).includes('design'));
    ok(leak.length === 0, 'E3 既有 6 形态请求集**不含** ui/design（不被新真标污染）', leak.join(',') || '零命中');

    // 在真目录上：六形态仍全 full（扩值没有把老形态的池子改没）
    const catDb = mkCatalogDb();
    const notFull: string[] = [];
    for (const a of LEGACY) {
      const res = resolveOptimalModel(catDb as never, buildModelRequest({ archetype: a, strategy: ADAPTIVE_STRATEGIES[a].modelStrategy }) as never);
      const m = res as { capabilityMatch?: string; error?: { code?: string } };
      if (m.error || m.capabilityMatch !== 'full') notFull.push(`${a}:${m.error?.code ?? m.capabilityMatch}`);
    }
    ok(notFull.length === 0, 'E4 ★既有 6 形态在真目录上选型仍全 full（零回归：无空池、无误降）',
      notFull.length ? notFull.join(' ') : '六档全 full');

    // 闭集 → 桌面映射真标未漂移
    ok(
      ARCHETYPE_EXTRA_CAPABILITIES.ui.join(',') === 'ui'
        && ARCHETYPE_EXTRA_CAPABILITIES.design.join(',') === 'design',
      'E5 桌面映射真标未漂移（ui→ui / design→design；vision 归 hasMedia，修 M-22）',
      `ui=${ARCHETYPE_EXTRA_CAPABILITIES.ui.join(',')} design=${ARCHETYPE_EXTRA_CAPABILITIES.design.join(',')}`,
    );

    // chip 刷新链路接线在册（沿 zx_20261214_2 S3 已通的那条，本碑只验它不回退）
    const refreshSrc = read('apps/worker-ant-desktop/renderer/src/lib/model-selection-refresh.ts');
    const pageSrc = read('apps/worker-ant-desktop/renderer/src/pages/TaskDetailPage.tsx');
    const ipcSrc = read('apps/worker-ant-desktop/src/main/ipc/project.ipc.ts');
    ok(
      /if \(shouldRefetchOnStepModel\(currentRef\.current, evt\)\) tryFetch\(\);/.test(refreshSrc)
        && /triesRef\.current >= MAX_TRIES/.test(refreshSrc),
      'E6 chip 补读接线在册（换路事件 → shouldRefetchOnStepModel → tryFetch，仍封顶 MAX_TRIES）',
    );
    ok(/modelRefresh\.onStepModel\(event\)/.test(pageSrc),
      'E7 渲染层把换路事件本身传进 onStepModel（chip 跟随的输入不被丢弃）');
    ok(
      /modelSelection: sanitizeModelSelection\(ctx\?\.model_selection \?\? null\)/.test(ipcSrc),
      'E8 IPC 补读口读的是库里的 `context_json.model_selection`（补读即拿到换路后那份）',
    );

    // capability-best 口径锚点未改（本轮不动权重口径）
    const matcherSrc = read('apps/ans-server/src/services/resource-matcher.ts');
    ok(
      matcherSrc.includes('if (ha !== hb) return hb - ha;')
        && matcherSrc.includes('return b.priority + qb * 5 - (a.priority + qa * 5);'),
      'E9 capability-best 排序口径锚点未改（命中数优先，再按 priority+质量分）',
    );
    const mrSrc = read('apps/worker-ant-desktop/src/main/core/model-request.ts');
    ok(
      mrSrc.includes("export const MAX_COST_PER_1K_KEY = 'engine.model_max_cost_per1k';")
        && !/export const [A-Z_]*CAPABILITY[A-Z_]*COST/.test(mrSrc),
      'E10 成本上限仍是既有唯一键（未新增费用上限/成本护栏口径）',
      'engine.model_max_cost_per1k',
    );
  }

  console.log(`\n[rr_zx_20261215_2_s6] ${pass} passed, ${fail} failed`);
  process.exit(fail === 0 ? 0 : 1);
}

void main();
