/**
 * zx_20261206_1 S14「记忆新鲜度 / 来源 / 冲突」：给注入账单条目**只读**附上记忆事实。
 *
 * ## 它做什么
 * 账单（`context_json.injection_bill`）里的 `slots` / `dropped` 只记了 "哪个 source_id 进了账"，
 * 看不到 "这条记忆多旧、半衰期多长、是不是和另一条冲突"。本模块在 **IPC 返回前**按
 * `source_hint = 'memory:<id>'` 回查 `wa_memories`，把可核对的事实追加到条目上（不改库、不改原字段）。
 *
 * ## 三条纪律
 * 1. **只读派生**：不 UPDATE、不新增表、不重写 `context_json`；返回的是账单副本。
 * 2. **同一把尺**：年龄/半衰期/强度**复用** `core/memory-decay.ts`（`decayView` / `halfLifeDays`），
 *    本文件不另写衰减曲线。上下线以 `memory-decay` 的语义时间戳为准（不读 `updated_at`）。
 * 3. **不编**：非 `memory:` 条目、记忆行查不到、或没有可用时间戳 ⇒ 对应字段一律 `null`，
 *    界面据此显示「新鲜度未采集」，不补一个好看的数字。
 */
import type Database from 'better-sqlite3';
import { decayView, baseHalfLifeDays } from './memory-decay.js';
import { memoryIdOfHint } from './injection-vocab.js';
import type { InjectionBill, InjectionBillItem, InjectionDroppedItem } from './injection-bill.js';

/**
 * 记忆类型 → 展示层名（zx_20261206_2 §5 S3 改动点 1 的六层枚举）。
 *
 * 非情景、非专门类型一律归 `semantic`——与 `memory-select.ts` 的 `splitTaskLayers`
 * （情景 vs 其余=语义的二分）**同构**，只是把 procedural / preference / negative 单列出来，
 * 便于注入行一眼分清"上周的做法"（episodic）还是"项目的定论"（semantic）。
 * 覆盖率恒 100%：任何 `memory_type`（含 `null`）都落在这六层之一 ⇒ 注入行 `layer` 不为空。
 */
export type MemoryLayer = 'working' | 'episodic' | 'semantic' | 'procedural' | 'preference' | 'negative';
const LAYER_OF_TYPE: Record<string, MemoryLayer> = {
  working: 'working',
  episodic: 'episodic',
  procedural: 'procedural',
  preference: 'preference',
  negative: 'negative',
};
/** 记忆类型 → 层名（缺省/未知一律 `semantic`，保证 §S3「layer 覆盖率 100%」）。 */
export function memoryLayerOfType(memoryType: string | null | undefined): MemoryLayer {
  return LAYER_OF_TYPE[memoryType ?? ''] ?? 'semantic';
}

/** 一条记忆的可上屏事实（字段缺失一律 `null`——"不知道"不当 0 用）。 */
export interface MemoryFacts {
  /** 记忆中心（`context_json.center`，有则写；当前生产多数记忆没有该键）。 */
  center: string | null;
  /**
   * 展示层名（六层枚举，覆盖率 100%；见 `memoryLayerOfType`）。
   * 与 `splitTaskLayers` 的情景/语义二分同构，供注入行就地标注"这是哪一层"。
   */
  layer: MemoryLayer | null;
  /** 已过天数（语义时间戳里最新那个；无可用时间戳 ⇒ `null`）。 */
  age_days: number | null;
  /**
   * **名义半衰期天数**＝类型基准（`MEM_HALF_LIFE_DAYS` 四层量纲单源：episodic 7 / semantic·procedural 30 /
   * preference·negative 90），取值恒 ⊆ {7,30,90}。
   * 与 `decayView.halfLifeDays`（效价 × 核心豁免后）**刻意分开**：上屏问的是"这类记忆的尺是几天"
   * （反例 3-1「这 6 条各是 7 天还是 90 天」）；实际新鲜度 `freshness_pct` 仍取生产强度（含加固/效价），
   * 两数各答各的问题，都是可核对的既有量，不新增第二套衰减曲线。
   */
  half_life_days: number | null;
  /** 新鲜度百分比 `round(100 × 0.5**(age/hl))`；无年龄锚点/半衰期 ⇒ `null`。 */
  freshness_pct: number | null;
  /** 冲突标记（`context_json.conflict_flag`；无该键 ⇒ `null`，不等于 false）。 */
  conflict_flag: boolean | null;
  /** 冲突对端记忆 id（`context_json.conflict_with`）。 */
  conflict_with: string | null;
  /** 是否已被取代（`context_json.superseded`，有则写）。 */
  superseded: boolean | null;
}

/** 一条记忆行的最小字段集（查询与夹具共用；不 SELECT *）。 */
export interface MemoryFactsRow {
  id: string;
  created_at?: string | null;
  last_used_at?: string | null;
  last_reinforced_at?: string | null;
  memory_type?: string | null;
  valence?: string | null;
  source?: string | null;
  use_count?: number | null;
  is_exemplar?: number | null;
  context_json?: string | null;
}

/** 账单条目追加的事实字段名（renderer 文案按它们取值，不手抄拼音）。 */
export const MEMORY_FACT_FIELDS = [
  'center',
  'layer',
  'age_days',
  'half_life_days',
  'freshness_pct',
  'conflict_flag',
  'conflict_with',
  'superseded',
] as const;

/** 全 `null` 的事实（非 memory 条目 / 查不到行的兜底；每次新对象，避免共享可变引用）。 */
export function emptyMemoryFacts(): MemoryFacts {
  return {
    center: null,
    layer: null,
    age_days: null,
    half_life_days: null,
    freshness_pct: null,
    conflict_flag: null,
    conflict_with: null,
    superseded: null,
  };
}

/** 从记忆行派生事实（纯函数；`nowMs` 可注入以便回归固定时刻）。 */
export function memoryFactsFromRow(row: MemoryFactsRow, nowMs: number = Date.now()): MemoryFacts {
  const view = decayView({
    memory_type: row.memory_type ?? null,
    valence: row.valence ?? null,
    source: row.source ?? null,
    use_count: row.use_count ?? null,
    is_exemplar: row.is_exemplar ?? null,
    last_used_at: row.last_used_at ?? null,
    last_reinforced_at: row.last_reinforced_at ?? null,
    created_at: row.created_at ?? null,
  }, nowMs);

  let ctx: Record<string, unknown> = {};
  try {
    const parsed: unknown = JSON.parse(row.context_json || '{}');
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) ctx = parsed as Record<string, unknown>;
  } catch {
    // 坏 context_json ⇒ 冲突字段留 null（不把"解析失败"当成"没有冲突"之外的东西）
  }

  const center = typeof ctx.center === 'string' && ctx.center ? ctx.center : null;
  const conflictFlag = typeof ctx.conflict_flag === 'boolean' ? ctx.conflict_flag : null;
  const conflictWith = typeof ctx.conflict_with === 'string' && ctx.conflict_with ? ctx.conflict_with : null;
  const superseded = typeof ctx.superseded === 'boolean' ? ctx.superseded : null;

  // `decayView.lastUsedAt` 为 null ⇒ 三个语义时间戳全不可解析：没有年龄锚点就不报年龄/新鲜度。
  const hasAgeAnchor = view.lastUsedAt != null;
  // 名义半衰期取**类型基准**（7/30/90，四层量纲单源），不取 view.halfLifeDays（效价×核心豁免后）。
  // 理据见 MemoryFacts.half_life_days 注释；freshness_pct 仍用生产强度 view.strength（含加固），不重算曲线。
  const hl = baseHalfLifeDays(row.memory_type);
  const hasHalfLife = Number.isFinite(hl) && hl > 0;
  return {
    center,
    layer: memoryLayerOfType(row.memory_type),
    age_days: hasAgeAnchor ? Math.round(view.ageDays) : null,
    half_life_days: hasHalfLife ? hl : null,
    freshness_pct: hasAgeAnchor && hasHalfLife ? Math.round(100 * view.strength) : null,
    conflict_flag: conflictFlag,
    conflict_with: conflictWith,
    superseded,
  };
}

type BillItemRecord = (InjectionBillItem | InjectionDroppedItem) & Partial<MemoryFacts>;

/** 给单条追加事实（非 memory 条目也补全 `null` 字段——调用方不必再判一次形状）。 */
function enrichItem(
  item: InjectionBillItem | InjectionDroppedItem,
  lookup: (id: string) => MemoryFactsRow | null | undefined,
  nowMs: number,
): BillItemRecord {
  const id = memoryIdOfHint((item as { source_hint?: unknown }).source_hint);
  let facts = emptyMemoryFacts();
  if (id) {
    const row = lookup(id);
    if (row) facts = memoryFactsFromRow(row, nowMs);
  }
  const base = item as unknown as Record<string, unknown>;
  return { ...base, ...facts } as BillItemRecord;
}

/**
 * 给账单的 `slots` / `dropped` 逐条追加记忆事实（纯函数：只读 `lookup`，不改入参）。
 * 账单本身为 `null` ⇒ 原样返回；缺 `slots`/`dropped` 的结构按空数组处理（不造一份假账单）。
 */
export function enrichInjectionBillWithMemoryFacts(
  bill: InjectionBill | null,
  lookup: (id: string) => MemoryFactsRow | null | undefined,
  nowMs: number = Date.now(),
): InjectionBill | null {
  if (!bill || typeof bill !== 'object') return bill;
  const slots = Array.isArray(bill.slots) ? bill.slots : [];
  const dropped = Array.isArray(bill.dropped) ? bill.dropped : [];
  return {
    ...bill,
    slots: slots.map((it) => enrichItem(it, lookup, nowMs)) as InjectionBillItem[],
    dropped: dropped.map((it) => enrichItem(it, lookup, nowMs)) as InjectionDroppedItem[],
  };
}

/**
 * 读库富化（IPC 处的唯一入口）：收集所有 `memory:<id>` 句柄 → 一次 `IN (...)` 取行 → 逐条派生。
 * 读库失败 ⇒ 沿用全 `null` 事实（账单照常返回，不因富化失败把整份账单吞掉）。
 */
export function enrichInjectionBillFromDb(
  bill: InjectionBill | null,
  db: Database.Database,
  nowMs: number = Date.now(),
): InjectionBill | null {
  if (!bill) return bill;
  const ids = new Set<string>();
  for (const arr of [bill.slots, bill.dropped]) {
    for (const it of Array.isArray(arr) ? arr : []) {
      const id = memoryIdOfHint((it as { source_hint?: unknown }).source_hint);
      if (id) ids.add(id);
    }
  }
  const rows = new Map<string, MemoryFactsRow>();
  if (ids.size > 0) {
    try {
      const list = [...ids];
      const placeholders = list.map(() => '?').join(',');
      const raw = db.prepare(
        `SELECT id, created_at, last_used_at, last_reinforced_at, memory_type, valence, source, use_count, is_exemplar, context_json
           FROM wa_memories WHERE id IN (${placeholders})`,
      ).all(...list) as MemoryFactsRow[];
      for (const row of raw) rows.set(String(row.id), row);
    } catch {
      // 读不到 ⇒ 事实全 null；账单仍原样返回（"读不到"不等于"没有记忆"）
    }
  }
  return enrichInjectionBillWithMemoryFacts(bill, (id) => rows.get(id) ?? null, nowMs);
}
