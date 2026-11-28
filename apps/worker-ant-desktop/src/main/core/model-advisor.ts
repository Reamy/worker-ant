/**
 * zx_20261124_1「准·常」——模型配置**建议**引擎（只产 pending，绝不自动应用）。
 *
 * 病根：`/recommended` 与 `models:performance` 各自能看，但没人把「本机真实任务账」与
 *   「ANS 端点优先级/权重」放在一起回答：该不该加哪个端点、现有端点的 P/W 要不要调。
 *   用户只能凭感觉点。本模块把这个判断做成**确定性、可回查、可忽略**的一页建议。
 *
 * 四条纪律：
 *   ① **只用已发生的事实**：本机任务账回答「用没用、用多少」；ANS 质量账回答「稳不稳」；
 *      目录回答「有什么新模型/什么价」。任一份读不到 ⇒ 不产该类建议，不补 0。
 *   ② **只产 `pending`**：任何真实 ANS 变更都必须经用户在 GUI 点接受（`models:adviceDecide`）。
 *   ③ **权重不粉饰**：`weight` 只在 `balanced` 策略下参与加权随机；`capability-best` 主导时
 *      如实产一条「调它不会改变选谁」的说明，不给看似精确实则无感的数字。
 *   ④ **零 electron / 零网络 / 零 LLM**：rr 拿内存库 + 假客户端可直跑真实现。
 */
import type Database from 'better-sqlite3';
import { createHash, randomUUID } from 'node:crypto';
import { MODEL_ADVISORIES_DDL } from './model-advisor-schema.js';
import { collectModelPerformance } from './model-performance.js';

export { MODEL_ADVISORIES_DDL };

// ── 类型 ────────────────────────────────────────────────────────────────────

export type ModelAdviceKind =
  | 'add_endpoint'
  | 'set_priority'
  | 'set_weight'
  | 'enable_model'
  | 'enable_provider'
  | 'info';

/** `auto` = 接受后无需再填 Key；`needs_key` = 必须补 API Key；`info` = 只说明、不落地。 */
export type ModelAdviceApplyMode = 'auto' | 'needs_key' | 'info';

export type ModelAdviceStatus = 'pending' | 'applied' | 'dismissed' | 'obsolete' | 'failed';

/** zx_20261125_1 批4「域」：范围页签（`all` = 不筛）。字符串与 DB `model.advisor_scope` 同值。 */
export const MODEL_ADVISOR_SCOPES = ['all', 'cn', 'global', 'local'] as const;
export type ModelAdvisorScope = (typeof MODEL_ADVISOR_SCOPES)[number];

/** 单条建议所属的供应商范围；`unknown` = 既非目录显式、也不在已知 id 表里（只在「全部」可见）。 */
export type AdvisorProviderScope = 'cn' | 'global' | 'local' | 'unknown';

export interface AdvisorLocalUsage {
  model: string;
  tasks: number;
  completed?: number;
  failed?: number;
  lastUsedAt?: string;
}

export interface AdvisorProviderRow {
  id: string;
  name: string;
  base_url?: string;
  enabled: number;
  status?: string;
}

export interface AdvisorModelRow {
  id: string;
  provider_id: string;
  name: string;
  enabled: number;
  status?: string;
  capabilities: string[];
  context_window?: number;
  input_price_per_1k?: number;
  output_price_per_1k?: number;
  endpoint_count: number;
  /** ANS 质量账的成功率（0–1）；样本 <3 ⇒ null。 */
  success_rate: number | null;
  quality_score?: number | null;
  call_count?: number;
}

export interface AdvisorEndpointRow {
  id: string;
  model_id: string;
  model_name: string;
  provider_id: string;
  provider_name: string;
  url: string;
  priority: number;
  weight: number;
  status?: string;
}

export interface AdvisorCatalogModel {
  id: string;
  provider_id: string;
  name: string;
  released_at?: string | null;
  highlight?: boolean;
}

export interface AdvisorUseCase {
  scenario?: string;
  primary?: string | string[];
  fallback?: string | string[];
}

/** zx_20261125_1 批4：目录供应商的范围标注（catalog `scope` 优先于内置 id 映射）。 */
export interface AdvisorCatalogProvider {
  id: string;
  name: string;
  scope?: string;
}

export interface AdvisorCatalog {
  version?: string | null;
  updated_at?: string | null;
  models: AdvisorCatalogModel[];
  use_cases: AdvisorUseCase[];
  providers?: AdvisorCatalogProvider[];
}

export interface AdvisorInput {
  localUsage: AdvisorLocalUsage[];
  strategyCounts: Record<string, number>;
  catalog: AdvisorCatalog;
  providers: AdvisorProviderRow[];
  models: AdvisorModelRow[];
  endpoints: AdvisorEndpointRow[];
  now: number;
  windowDays?: number;
}

export interface ModelAdvice {
  id: string;
  kind: ModelAdviceKind;
  provider_id: string;
  /** zx_20261125_1 批4：由 `buildModelAdvisories` 写入（catalog 显式 ⇒ 内置 id 映射 ⇒ unknown）。 */
  provider_scope: AdvisorProviderScope;
  model_id: string;
  endpoint_id: string;
  current: Record<string, unknown>;
  proposed: Record<string, unknown>;
  reason: string;
  apply_mode: ModelAdviceApplyMode;
}

export interface StoredAdvice extends ModelAdvice {
  scan_id: string;
  status: ModelAdviceStatus;
  created_at: string;
  decided_at: string | null;
  apply_result: string;
}

export interface ScanApplyResult {
  inserted: number;
  revived: number;
  skippedDismissed: number;
  obsoleted: number;
}

// ── 纯工具 ──────────────────────────────────────────────────────────────────

const INFO_WEIGHT_INERT = 'weight-inert';
const INFO_CATALOG_STALE = 'catalog-stale';

export function adviceId(kind: string, providerId: string, modelId: string, endpointId: string): string {
  return createHash('sha1')
    .update([kind, providerId || '', modelId || '', endpointId || ''].join('|'))
    .digest('hex')
    .slice(0, 16);
}

export function ensureModelAdvisoriesTable(db: Database.Database): void {
  db.exec(MODEL_ADVISORIES_DDL);
}

function utcSqlText(ms: number): string {
  return new Date(ms).toISOString().slice(0, 19).replace('T', ' ');
}

function asNames(v: string | string[] | undefined): string[] {
  if (Array.isArray(v)) return v.filter((x): x is string => typeof x === 'string' && !!x);
  return typeof v === 'string' && v ? [v] : [];
}

function capSignature(caps: string[]): string {
  return [...new Set(caps)].sort().join(',');
}

function pct(v: number): string {
  return `${Math.round(v * 1000) / 10}%`;
}

function daysBetween(fromIso: string, now: number): number | null {
  const t = Date.parse(fromIso);
  if (!Number.isFinite(t)) return null;
  return Math.floor((now - t) / 86_400_000);
}

// ── 范围（zx_20261125_1 批4「域」）──────────────────────────────────────────

/** 已知供应商 id 的缺省范围；目录里显式写了 `scope` 时以目录为准。 */
const CN_PROVIDER_IDS = new Set([
  'deepseek', 'qwen', 'zhipu', 'moonshot', 'minimax', 'bytedance', 'stepfun', 'tencent', 'longcat',
]);
const GLOBAL_PROVIDER_IDS = new Set([
  'openai', 'anthropic', 'google', 'xai', 'mistral', 'openrouter',
]);
const LOCAL_PROVIDER_IDS = new Set(['ollama', 'lmstudio', 'lm-studio', 'vllm', 'localai']);

function normalizeScope(raw: unknown): 'cn' | 'global' | 'local' | null {
  const v = typeof raw === 'string' ? raw.trim().toLowerCase() : '';
  return v === 'cn' || v === 'global' || v === 'local' ? v : null;
}

/**
 * 供应商范围：**目录显式 `scope` 优先**，其次内置已知 id 映射，未知 ⇒ `unknown`（不猜）。
 * 空 provider_id（系统级 info）⇒ `unknown`；它在任何范围下都由 `filterAdvicesByScope` 保留。
 */
export function providerScopeOf(
  providerId: string,
  catalogProviders?: ReadonlyArray<{ id: string; scope?: string }> | null,
): AdvisorProviderScope {
  const id = String(providerId ?? '').trim();
  if (!id) return 'unknown';
  const hit = catalogProviders?.find((p) => String(p?.id ?? '') === id);
  const explicit = normalizeScope(hit?.scope);
  if (explicit) return explicit;
  if (CN_PROVIDER_IDS.has(id)) return 'cn';
  if (GLOBAL_PROVIDER_IDS.has(id)) return 'global';
  if (LOCAL_PROVIDER_IDS.has(id)) return 'local';
  return 'unknown';
}

/**
 * 按范围筛建议：`all` 全留；`cn/global/local` 只留同 `provider_scope`。
 * **系统级 info（`provider_id === ''`）在所有范围保留**——切范围不能把"目录过期/权重空转"这类提示吞掉。
 * `unknown` 只在 `all` 出现（其它范围没有它的归属）。
 */
export function filterAdvicesByScope<T extends ModelAdvice>(items: readonly T[], scope: ModelAdvisorScope): T[] {
  if (scope === 'all') return [...items];
  return items.filter((it) => it.provider_id === '' || it.provider_scope === scope);
}

/** 角色优先级：primary 8 / fallback 6 / 仅 highlight 7；同一模型取最高。 */
function roleOf(catalog: AdvisorCatalog): Map<string, { priority: number; scenario: string; highlight: boolean }> {
  const out = new Map<string, { priority: number; scenario: string; highlight: boolean }>();
  const bump = (id: string, priority: number, scenario: string) => {
    const cur = out.get(id);
    if (!cur || priority > cur.priority) out.set(id, { priority, scenario, highlight: cur?.highlight ?? false });
  };
  for (const uc of catalog.use_cases ?? []) {
    for (const id of asNames(uc.primary)) bump(id, 8, uc.scenario || '目录场景');
    for (const id of asNames(uc.fallback)) bump(id, 6, uc.scenario || '目录场景');
  }
  for (const m of catalog.models ?? []) {
    if (!m.highlight) continue;
    const cur = out.get(m.id);
    if (!cur) out.set(m.id, { priority: 7, scenario: '重点新模型', highlight: true });
    else cur.highlight = true;
  }
  return out;
}

// ── 规则本体 ────────────────────────────────────────────────────────────────

export function buildModelAdvisories(input: AdvisorInput): ModelAdvice[] {
  const windowDays = Math.max(1, Math.floor(Number(input.windowDays) || 90));
  const now = Number.isFinite(input.now) ? input.now : Date.now();
  const usageByName = new Map<string, AdvisorLocalUsage>();
  for (const u of input.localUsage) {
    const name = String(u.model ?? '').trim();
    if (name) usageByName.set(name, u);
  }
  const providersById = new Map(input.providers.map((p) => [p.id, p]));
  const modelsById = new Map(input.models.map((m) => [m.id, m]));
  const modelsByName = new Map(input.models.map((m) => [m.name, m]));
  const endpointsByModel = new Map<string, AdvisorEndpointRow[]>();
  for (const e of input.endpoints) {
    if (e.status && e.status !== 'active') continue;
    const arr = endpointsByModel.get(e.model_id) ?? [];
    arr.push(e);
    endpointsByModel.set(e.model_id, arr);
  }

  const strategyTotal = Object.values(input.strategyCounts).reduce((s, n) => s + (Number(n) || 0), 0);
  const balancedCount = Number(input.strategyCounts.balanced) || 0;
  const balancedShare = strategyTotal > 0 ? balancedCount / strategyTotal : 0;
  const dominant = strategyTotal > 0
    ? Object.entries(input.strategyCounts).sort((a, b) => (Number(b[1]) || 0) - (Number(a[1]) || 0))[0]?.[0] ?? '未知'
    : '未知';

  const out: ModelAdvice[] = [];
  // 范围在**产建议时**统一写入（目录显式优先），调用点不再各自重复。
  const push = (a: Omit<ModelAdvice, 'id' | 'provider_scope'> & { id?: string }) => {
    out.push({
      ...a,
      id: a.id ?? adviceId(a.kind, a.provider_id, a.model_id, a.endpoint_id),
      provider_scope: providerScopeOf(a.provider_id, input.catalog.providers),
    });
  };

  // A1：目录里被推荐/重点标记、但本机没有端点的模型。
  const role = roleOf(input.catalog);
  const addCandidates: Array<{ m: AdvisorModelRow; p: AdvisorProviderRow; role: number; scenario: string }> = [];
  for (const cm of input.catalog.models ?? []) {
    const r = role.get(cm.id);
    if (!r) continue;
    const m = modelsById.get(cm.id);
    if (!m || m.endpoint_count > 0) continue;
    const p = providersById.get(m.provider_id);
    if (!p || !p.base_url) continue;
    addCandidates.push({ m, p, role: r.priority, scenario: r.scenario });
  }
  addCandidates.sort((a, b) => {
    if (a.role !== b.role) return b.role - a.role;
    const ra = input.catalog.models.find((x) => x.id === a.m.id)?.released_at ?? '';
    const rb = input.catalog.models.find((x) => x.id === b.m.id)?.released_at ?? '';
    if (ra !== rb) return rb.localeCompare(ra);
    const ua = usageByName.get(a.m.name)?.tasks ?? 0;
    const ub = usageByName.get(b.m.name)?.tasks ?? 0;
    return ub - ua;
  });
  for (const c of addCandidates.slice(0, 8)) {
    const price = `${c.m.input_price_per_1k ?? 0}/${c.m.output_price_per_1k ?? 0}`;
    push({
      kind: 'add_endpoint',
      provider_id: c.p.id,
      model_id: c.m.id,
      endpoint_id: '',
      current: { endpoint_count: 0, model_enabled: c.m.enabled, provider_enabled: c.p.enabled },
      proposed: {
        url: c.p.base_url,
        model_name: c.m.name,
        priority: c.role,
        weight: balancedShare >= 0.5 ? (c.role >= 8 ? 2 : 1) : 1,
        enable_provider: c.p.enabled === 0,
        enable_model: c.m.enabled === 0,
      },
      reason:
        `目录推荐「${c.scenario}」指向 ${c.m.name}（${c.p.name}），本机当前无端点；` +
        `价格 ${price}/1k tokens（目录口径）。需补该供应商的 API Key 后才能添加。`,
      apply_mode: 'needs_key',
    });
  }

  // A2：本机用过、但模型/供应商被禁用。
  for (const u of input.localUsage) {
    if ((u.tasks ?? 0) < 3) continue;
    const m = modelsByName.get(String(u.model ?? '').trim());
    if (!m) continue;
    const p = providersById.get(m.provider_id);
    const disabled = m.enabled === 0 || (p?.enabled ?? 1) === 0;
    if (!disabled) continue;
    const sr = m.success_rate;
    if (sr !== null && sr < 0.9) {
      push({
        kind: 'info',
        provider_id: m.provider_id,
        model_id: m.id,
        endpoint_id: '',
        current: { enabled: m.enabled, provider_enabled: p?.enabled ?? 1 },
        proposed: {},
        reason:
          `近 ${windowDays} 天用过 ${u.tasks} 单，但 ANS 成功率 ${pct(sr)}（${m.call_count ?? 0} 次质量样本）——` +
          `不自动建议启用；如确需用于难任务，请手动评估后启用。`,
        apply_mode: 'info',
      });
      continue;
    }
    push({
      kind: 'enable_model',
      provider_id: m.provider_id,
      model_id: m.id,
      endpoint_id: '',
      current: { enabled: m.enabled, provider_enabled: p?.enabled ?? 1 },
      proposed: { enabled: 1, enable_provider: (p?.enabled ?? 1) === 0 },
      reason:
        `近 ${windowDays} 天用过 ${u.tasks} 单；ANS 成功率 ${sr === null ? '样本不足（<3）' : pct(sr)}。` +
        `模型或供应商当前禁用，启用后才会进入选型池。`,
      apply_mode: 'auto',
    });
  }

  // A3/A4：本机高频使用、且模型启用的端点，按同能力池调 priority。
  const pools = new Map<string, AdvisorEndpointRow[]>();
  for (const e of input.endpoints) {
    if (e.status && e.status !== 'active') continue;
    const m = modelsById.get(e.model_id);
    if (!m || m.enabled !== 1 || (providersById.get(m.provider_id)?.enabled ?? 1) === 0) continue;
    const sig = capSignature(m.capabilities);
    const arr = pools.get(sig) ?? [];
    arr.push(e);
    pools.set(sig, arr);
  }
  for (const u of input.localUsage) {
    if ((u.tasks ?? 0) < 10) continue;
    const m = modelsByName.get(String(u.model ?? '').trim());
    if (!m || m.enabled !== 1) continue;
    if ((providersById.get(m.provider_id)?.enabled ?? 1) === 0) continue;
    const eps = endpointsByModel.get(m.id) ?? [];
    if (eps.length === 0) continue;
    const ep = [...eps].sort((a, b) => b.priority - a.priority)[0]!;
    const sr = m.success_rate;
    if (sr === null) continue;
    const sig = capSignature(m.capabilities);
    const pool = pools.get(sig) ?? [];
    const maxPriority = pool.reduce((mx, x) => Math.max(mx, x.priority), 0);
    if (sr >= 0.95 && ep.priority < maxPriority && maxPriority <= 10) {
      push({
        kind: 'set_priority',
        provider_id: m.provider_id,
        model_id: m.id,
        endpoint_id: ep.id,
        current: { priority: ep.priority, weight: ep.weight, url: ep.url },
        proposed: { priority: maxPriority, weight: ep.weight, url: ep.url },
        reason:
          `近 ${windowDays} 天 ${u.tasks} 单、ANS 成功率 ${pct(sr)}；同能力池最高 priority=${maxPriority}，` +
          `当前 ${ep.priority} ⇒ 建议升到 ${maxPriority}。相关非因果：不同模型的单子不是随机分组。`,
        apply_mode: 'auto',
      });
    } else if (sr < 0.8 && ep.priority >= 5) {
      push({
        kind: 'set_priority',
        provider_id: m.provider_id,
        model_id: m.id,
        endpoint_id: ep.id,
        current: { priority: ep.priority, weight: ep.weight, url: ep.url },
        proposed: { priority: 2, weight: ep.weight, url: ep.url },
        reason:
          `近 ${windowDays} 天 ${u.tasks} 单、ANS 成功率仅 ${pct(sr)}（${m.call_count ?? 0} 次样本）；` +
          `当前 priority=${ep.priority} ⇒ 建议降到 2，把主链让给更稳的同能力端点。相关非因果。`,
        apply_mode: 'auto',
      });
    }
  }

  // A5：balanced 主导时才调 weight；否则只产「空转」说明。
  if (strategyTotal > 0 && balancedShare >= 0.5) {
    for (const [, pool] of pools) {
      const scored: Array<{ ep: AdvisorEndpointRow; rel: number }> = [];
      for (const ep of pool) {
        const m = modelsById.get(ep.model_id);
        if (!m || m.success_rate === null || (m.call_count ?? 0) < 3) continue;
        const q = typeof m.quality_score === 'number' ? m.quality_score : 50;
        const cost = (m.input_price_per_1k ?? 0) + (m.output_price_per_1k ?? 0);
        const rel = (m.success_rate * (q / 100)) / Math.max(cost, 1e-9);
        if (Number.isFinite(rel) && rel > 0) scored.push({ ep, rel });
      }
      if (scored.length < 2) continue;
      const maxRel = Math.max(...scored.map((s) => s.rel));
      for (const s of scored) {
        const w = Math.max(0.5, Math.min(3, Math.round((s.rel / maxRel) * 30) / 10));
        if (Math.abs(w - s.ep.weight) < 0.1) continue;
        push({
          kind: 'set_weight',
          provider_id: s.ep.provider_id,
          model_id: s.ep.model_id,
          endpoint_id: s.ep.id,
          current: { weight: s.ep.weight, priority: s.ep.priority, url: s.ep.url },
          proposed: { weight: w, priority: s.ep.priority, url: s.ep.url },
          reason:
            `balanced 占比 ${balancedCount}/${strategyTotal}；同能力池按「成功率×质量分/成本」归一化，` +
            `weight ${s.ep.weight} ⇒ ${w}。权重只在 balanced 策略下参与加权随机。相关非因果。`,
          apply_mode: 'auto',
        });
      }
    }
  } else if (strategyTotal > 0) {
    push({
      id: adviceId('info', '', INFO_WEIGHT_INERT, ''),
      kind: 'info',
      provider_id: '',
      model_id: '',
      endpoint_id: '',
      current: {},
      proposed: {},
      reason:
        `近 ${windowDays} 天 ${strategyTotal} 单选型中 ${dominant} 占 ${strategyTotal - balancedCount} 单、` +
        `balanced 仅 ${balancedCount} 单；weight 不参与 capability-best/cost-optimal 的排序，` +
        `调它不会改变选谁。priority 才是当前起作用的旋钮。`,
      apply_mode: 'info',
    });
  }

  // A6：目录过期（只提示人工刷新，不自动抓价）。
  const updated = input.catalog.updated_at;
  const age = updated ? daysBetween(updated, now) : null;
  if (age !== null && age > 45) {
    push({
      id: adviceId('info', '', INFO_CATALOG_STALE, ''),
      kind: 'info',
      provider_id: '',
      model_id: '',
      endpoint_id: '',
      current: { updated_at: updated },
      proposed: {},
      reason: `推荐目录更新于 ${updated}，已 ${age} 天未更新；请人工核对官方价后更新目录（不自动抓价）。`,
      apply_mode: 'info',
    });
  }

  return out;
}

// ── 台账读写 ────────────────────────────────────────────────────────────────

interface RawAdviceRow {
  id: string;
  scan_id: string;
  kind: string;
  provider_id: string;
  model_id: string;
  endpoint_id: string;
  current_json: string;
  proposed_json: string;
  reason: string;
  apply_mode: string;
  status: string;
  created_at: string;
  decided_at: string | null;
  apply_result: string;
}

function parseJsonObject(raw: unknown): Record<string, unknown> {
  if (typeof raw !== 'string' || !raw) return {};
  try {
    const v: unknown = JSON.parse(raw);
    return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

function toStored(r: RawAdviceRow): StoredAdvice {
  return {
    id: r.id,
    scan_id: r.scan_id,
    kind: r.kind as ModelAdviceKind,
    provider_id: r.provider_id,
    // 台账不单存范围列（DDL 单源）；读回时按 provider_id 重算。
    //   目录显式 scope 建议在产单/落 pending 时一致（catalog 与内置 id 映射同值），故这里无需目录。
    provider_scope: providerScopeOf(r.provider_id),
    model_id: r.model_id,
    endpoint_id: r.endpoint_id,
    current: parseJsonObject(r.current_json),
    proposed: parseJsonObject(r.proposed_json),
    reason: r.reason,
    apply_mode: r.apply_mode as ModelAdviceApplyMode,
    status: r.status as ModelAdviceStatus,
    created_at: r.created_at,
    decided_at: r.decided_at,
    apply_result: r.apply_result,
  };
}

export function readAdvisories(
  db: Database.Database,
  status?: ModelAdviceStatus | 'all',
): StoredAdvice[] {
  try {
    ensureModelAdvisoriesTable(db);
    const rows = status && status !== 'all'
      ? db.prepare('SELECT * FROM wa_model_advisories WHERE status = ? ORDER BY created_at DESC, rowid DESC').all(status)
      : db.prepare('SELECT * FROM wa_model_advisories ORDER BY created_at DESC, rowid DESC').all();
    return (rows as RawAdviceRow[]).map(toStored);
  } catch {
    return [];
  }
}

export function applyScanResult(
  db: Database.Database,
  advices: ModelAdvice[],
  scanId: string,
  now: number,
): ScanApplyResult {
  ensureModelAdvisoriesTable(db);
  const nowText = utcSqlText(now);
  const existingRows = db.prepare('SELECT * FROM wa_model_advisories').all() as RawAdviceRow[];
  const existing = new Map(existingRows.map((r) => [r.id, r]));
  const result: ScanApplyResult = { inserted: 0, revived: 0, skippedDismissed: 0, obsoleted: 0 };
  const seen = new Set<string>();

  const insert = db.prepare(
    `INSERT INTO wa_model_advisories
       (id, scan_id, kind, provider_id, model_id, endpoint_id, current_json, proposed_json, reason, apply_mode, status, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?)`,
  );
  const updatePending = db.prepare(
    `UPDATE wa_model_advisories SET scan_id = ?, current_json = ?, proposed_json = ?, reason = ?, apply_mode = ? WHERE id = ?`,
  );
  const revive = db.prepare(
    `UPDATE wa_model_advisories SET scan_id = ?, current_json = ?, proposed_json = ?, reason = ?, apply_mode = ?,
       status = 'pending', decided_at = NULL, apply_result = '' WHERE id = ?`,
  );

  const run = db.transaction(() => {
    for (const a of advices) {
      if (seen.has(a.id)) continue;
      seen.add(a.id);
      const cur = JSON.stringify(a.current);
      const prop = JSON.stringify(a.proposed);
      const old = existing.get(a.id);
      if (!old) {
        insert.run(a.id, scanId, a.kind, a.provider_id, a.model_id, a.endpoint_id, cur, prop, a.reason, a.apply_mode, nowText);
        result.inserted++;
        continue;
      }
      if (old.status === 'dismissed' || old.status === 'applied') {
        if (old.proposed_json === prop) {
          result.skippedDismissed++;
          continue;
        }
        revive.run(scanId, cur, prop, a.reason, a.apply_mode, a.id);
        result.revived++;
        continue;
      }
      if (old.status === 'pending') {
        updatePending.run(scanId, cur, prop, a.reason, a.apply_mode, a.id);
        continue;
      }
      // obsolete / failed：本轮又成立 ⇒ 重新挂回 pending。
      revive.run(scanId, cur, prop, a.reason, a.apply_mode, a.id);
      result.revived++;
    }

    // 本轮不再产出的旧 pending ⇒ obsolete（不删，留作历史）。
    const stale = existingRows.filter((r) => r.status === 'pending' && !seen.has(r.id));
    if (stale.length > 0) {
      const stmt = db.prepare("UPDATE wa_model_advisories SET status = 'obsolete', decided_at = ? WHERE id = ? AND status = 'pending'");
      for (const r of stale) {
        const changes = (stmt.run(nowText, r.id) as { changes?: number } | undefined)?.changes ?? 0;
        result.obsoleted += changes;
      }
    }
  });
  run();
  return result;
}

export function decideAdviceRecord(
  db: Database.Database,
  id: string,
  status: ModelAdviceStatus,
  applyResult = '',
): boolean {
  try {
    const r = db.prepare(
      "UPDATE wa_model_advisories SET status = ?, decided_at = datetime('now'), apply_result = ? WHERE id = ?",
    ).run(status, String(applyResult).slice(0, 2000), id);
    return ((r as { changes?: number } | undefined)?.changes ?? 0) > 0;
  } catch {
    return false;
  }
}

// ── 落地映射（只做形状；真实请求由注入的客户端发）────────────────────────────

export interface AdviceClient {
  get<T = unknown>(path: string): Promise<T>;
  post<T = unknown>(path: string, body?: unknown): Promise<T>;
  put<T = unknown>(path: string, body?: unknown): Promise<T>;
}

export interface ApplyResult {
  ok: boolean;
  message: string;
  steps: string[];
}

export async function applyModelAdvice(
  client: AdviceClient,
  advice: ModelAdvice,
  apiKey?: string,
): Promise<ApplyResult> {
  const steps: string[] = [];
  try {
    if (advice.kind === 'info') {
      return { ok: false, message: '仅说明，无落地动作', steps };
    }
    if (advice.kind === 'add_endpoint') {
      if (!apiKey || !apiKey.trim()) {
        return { ok: false, message: '缺少 API Key，未添加端点', steps };
      }
      if (advice.proposed.enable_provider === true) {
        await client.put(`/api/v1/models/providers/${advice.provider_id}`, { enabled: 1 });
        steps.push('已启用供应商');
      }
      if (advice.proposed.enable_model === true) {
        await client.put(`/api/v1/models/${advice.model_id}`, { enabled: 1 });
        steps.push('已启用模型');
      }
      await client.post(`/api/v1/models/${advice.model_id}/endpoints`, {
        url: advice.proposed.url,
        api_key: apiKey.trim(),
        priority: advice.proposed.priority ?? 0,
        weight: advice.proposed.weight ?? 1,
      });
      steps.push('已添加端点');
      return { ok: true, message: steps.join('；'), steps };
    }
    if (advice.kind === 'enable_model') {
      if (advice.proposed.enable_provider === true) {
        await client.put(`/api/v1/models/providers/${advice.provider_id}`, { enabled: 1 });
        steps.push('已启用供应商');
      }
      await client.put(`/api/v1/models/${advice.model_id}`, { enabled: 1 });
      steps.push('已启用模型');
      return { ok: true, message: steps.join('；'), steps };
    }
    if (advice.kind === 'enable_provider') {
      await client.put(`/api/v1/models/providers/${advice.provider_id}`, { enabled: 1 });
      steps.push('已启用供应商');
      return { ok: true, message: steps.join('；'), steps };
    }
    if (advice.kind === 'set_priority' || advice.kind === 'set_weight') {
      const url = String(advice.proposed.url ?? advice.current.url ?? '');
      if (!advice.endpoint_id || !url) {
        return { ok: false, message: '端点或 URL 缺失，未调整', steps };
      }
      const priority = Number(advice.proposed.priority ?? advice.current.priority ?? 0);
      const weight = Number(advice.proposed.weight ?? advice.current.weight ?? 1);
      await client.put(`/api/v1/models/endpoints/${advice.endpoint_id}`, { url, priority, weight });
      steps.push(advice.kind === 'set_priority' ? '已调整优先级' : '已调整权重');
      return { ok: true, message: steps.join('；'), steps };
    }
    return { ok: false, message: `未知建议类型：${String(advice.kind)}`, steps };
  } catch (e) {
    return { ok: false, message: (e as Error)?.message || String(e), steps };
  }
}

// ── 扫码：取数 → 纯规则 → 落 pending ────────────────────────────────────────

export interface AdvisorScanOptions {
  db: Database.Database;
  client: AdviceClient;
  now?: number;
  windowDays?: number;
}

export interface AdvisorScanResult {
  scanId: string;
  advisories: ModelAdvice[];
  result: ScanApplyResult;
  lastError: string;
}

function setSetting(db: Database.Database, key: string, value: string): void {
  try {
    db.prepare(
      'INSERT INTO wa_settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
    ).run(key, value);
  } catch { /* 记账失败不阻断扫码 */ }
}

function strategyCountsOf(db: Database.Database, sinceIso: string): Record<string, number> {
  const out: Record<string, number> = {};
  try {
    const rows = db.prepare(
      `SELECT json_extract(context_json, '$.model_selection.strategy') AS s, COUNT(*) AS n
         FROM wa_tasks
        WHERE updated_at >= ? AND json_valid(context_json)
        GROUP BY s`,
    ).all(sinceIso) as Array<{ s?: unknown; n?: unknown }>;
    for (const r of rows) {
      const k = typeof r.s === 'string' ? r.s.trim() : '';
      if (k) out[k] = Number(r.n) || 0;
    }
  } catch { /* 读不到 ⇒ 空；不补 0 */ }
  return out;
}

function parseCaps(raw: unknown): string[] {
  if (typeof raw !== 'string' || !raw) return [];
  try {
    const v: unknown = JSON.parse(raw);
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

export async function runModelAdvisorScan(opts: AdvisorScanOptions): Promise<AdvisorScanResult> {
  const { db, client } = opts;
  const now = Number.isFinite(Number(opts.now)) ? Number(opts.now) : Date.now();
  const windowDays = Math.max(1, Math.floor(Number(opts.windowDays) || 90));
  const scanId = randomUUID();
  const empty: AdvisorScanResult = {
    scanId,
    advisories: [],
    result: { inserted: 0, revived: 0, skippedDismissed: 0, obsoleted: 0 },
    lastError: '',
  };
  try {
    const [modelsBody, providersBody, endpointsBody, recBody] = await Promise.all([
      client.get<{ data?: Array<Record<string, unknown>> }>('/api/v1/models'),
      client.get<{ data?: Array<Record<string, unknown>> }>('/api/v1/models/providers'),
      client.get<{ data?: Array<Record<string, unknown>> }>('/api/v1/models/endpoints'),
      client.get<{
        data?: Array<Record<string, unknown>>;
        use_cases?: AdvisorUseCase[];
        providers?: Array<Record<string, unknown>>;
        catalog?: { version?: string | null; updated_at?: string | null };
      }>('/api/v1/models/recommended'),
    ]);

    const models: AdvisorModelRow[] = (modelsBody.data ?? []).map((m) => {
      const stats = (m.stats && typeof m.stats === 'object' ? m.stats : {}) as Record<string, unknown>;
      const srRaw = typeof m.success_rate === 'number' ? m.success_rate : stats.success_rate;
      const successRate = typeof srRaw === 'number' && Number.isFinite(srRaw) ? srRaw : null;
      return {
        id: String(m.id ?? ''),
        provider_id: String(m.provider_id ?? ''),
        name: String(m.name ?? ''),
        enabled: Number(m.enabled ?? 1),
        status: String(m.status ?? 'active'),
        capabilities: parseCaps(m.capabilities),
        context_window: Number(m.context_window ?? 0) || undefined,
        input_price_per_1k: Number(m.input_price_per_1k ?? 0),
        output_price_per_1k: Number(m.output_price_per_1k ?? 0),
        endpoint_count: Number(m.endpoint_count ?? 0),
        success_rate: successRate,
        quality_score: typeof m.quality_score === 'number' ? m.quality_score : null,
        call_count: Number(stats.call_count ?? 0),
      };
    });

    const providers: AdvisorProviderRow[] = (providersBody.data ?? []).map((p) => ({
      id: String(p.id ?? ''),
      name: String(p.name ?? ''),
      base_url: String(p.base_url ?? ''),
      enabled: Number(p.enabled ?? 1),
      status: String(p.status ?? 'active'),
    }));

    const endpoints: AdvisorEndpointRow[] = (endpointsBody.data ?? []).map((e) => ({
      id: String(e.id ?? ''),
      model_id: String(e.model_id ?? ''),
      model_name: String(e.model_name ?? ''),
      provider_id: String(e.provider_id ?? ''),
      provider_name: String(e.provider_name ?? ''),
      url: String(e.url ?? ''),
      priority: Number(e.priority ?? 0),
      weight: Number(e.weight ?? 1),
      status: String(e.status ?? 'active'),
    }));

    const recModels: AdvisorCatalogModel[] = (recBody.data ?? []).map((m) => ({
      id: String(m.id ?? ''),
      provider_id: String(m.provider_id ?? ''),
      name: String(m.name ?? ''),
      released_at: typeof m.released_at === 'string' ? m.released_at : null,
      highlight: m.highlight === true,
    }));

    const perf = collectModelPerformance(db, { windowDays, now });
    const localUsage: AdvisorLocalUsage[] = perf.rows.map((r) => ({
      model: r.model,
      tasks: r.tasks,
      completed: r.completed,
      failed: r.failed,
      lastUsedAt: r.lastUsedAt,
    }));

    const since = utcSqlText(now - windowDays * 86_400_000);
    const input: AdvisorInput = {
      localUsage,
      strategyCounts: strategyCountsOf(db, since),
      catalog: {
        version: recBody.catalog?.version ?? null,
        updated_at: recBody.catalog?.updated_at ?? null,
        models: recModels,
        use_cases: recBody.use_cases ?? [],
        // zx_20261125_1 批4：ANS 若在信封里给 providers（含 scope）就用它；当前未给 ⇒ 空数组，
        //   `providerScopeOf` 落回内置已知 id 映射（同样是判据的一段，不臆造数据）。
        providers: (recBody.providers ?? []).map((p) => ({
          id: String(p.id ?? ''),
          name: String(p.name ?? ''),
          scope: typeof p.scope === 'string' ? p.scope : undefined,
        })).filter((p) => p.id),
      },
      providers,
      models,
      endpoints,
      now,
      windowDays,
    };
    const advisories = buildModelAdvisories(input);
    const result = applyScanResult(db, advisories, scanId, now);
    setSetting(db, 'model.advisor.last_scan_at', utcSqlText(now));
    setSetting(db, 'model.advisor.last_error', '');
    return { scanId, advisories, result, lastError: '' };
  } catch (e) {
    const msg = (e as Error)?.message || String(e);
    setSetting(db, 'model.advisor.last_error', msg.slice(0, 500));
    return { ...empty, lastError: msg };
  }
}
