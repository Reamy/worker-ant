/**
 * zx_20261206_1 S13「三源分组」：注入账单按「项目 / 岗位 / 偏好 / 契约与证据」四组归并的
 * **唯一判据**（纯函数，零 React、零 IO）。
 *
 * 分组优先级（方案 §5 S13 / 本轮指令）：
 *   ① 条目带合法 `center`（project / position / user）⇒ 用中心；
 *   ② 否则用 `slot`（profile→项目、position→岗位、user→偏好、contract/evidence→契约与证据）；
 *   ③ 否则用 `source_kind` 经 `SOURCE_KIND_SLOT` 映射出的槽位再归组；
 *   ④ 仍然未知 ⇒ `other`（不猜）。
 *
 * ⚠ 词表只认真源：中心→槽位、来源→槽位两张表从 `injection-vocab.ts` 引，
 * 本文件**不另写**一份 `project/position/user` 或来源名的字面量数组。
 *
 * `items` 保留**全组条目**（供组头计 n 条与 token 合计）；展示上限由 `MAX_GROUP_ROWS` 决定，
 * `overflow = max(0, items.length - MAX_GROUP_ROWS)`——超出部分在界面折叠，账不隐瞒。
 */
import type { BillSlot } from '../../../src/main/core/injection-bill.js';
import { CENTER_SLOT, SOURCE_KIND_SLOT, isKnownCenter } from '../../../src/main/core/injection-vocab.js';
// 三个中心名只认 S1 词表；组键 = 三心 + `other`，不手抄 `project/position/user`。
import { MEMORY_CENTERS } from '../../../../../packages/shared-types/src/memory-centers.js';

/** 四个展示组（顺序即展示顺序：三心按 S1 次序，`other` 收尾）。 */
export const GROUP_KEYS = [...MEMORY_CENTERS, 'other'] as const;
export type InjectionGroupKey = (typeof GROUP_KEYS)[number];

/** 每组最多展示行数（米勒 7±2，方案 S13 判据）。 */
export const MAX_GROUP_ROWS = 7;

/**
 * 组的「预算槽」——组头 `占预算 x / y` 的 y 只从这里取。
 * `other` 同时含契约与证据两个槽，无法用一个 y 表示 ⇒ `null`（只写 x，不编）。
 */
export const GROUP_BUDGET_SLOT: Record<InjectionGroupKey, BillSlot | null> = {
  project: 'profile',
  position: 'position',
  user: 'user',
  other: null,
};

/** 组标签（界面词）。 */
const GROUP_LABEL: Record<InjectionGroupKey, string> = {
  project: '项目',
  position: '岗位',
  user: '偏好',
  other: '契约与证据（不属三心）',
};

export interface InjectionSlotGroup {
  key: InjectionGroupKey;
  label: string;
  /** 组内**全部**条目（展示时按 `MAX_GROUP_ROWS` 截行）。 */
  items: Array<Record<string, unknown>>;
  /** 组内条目 tokens 之和（非数按 0，不补默认值）。 */
  tokens: number;
  /** 超出展示上限的条数（`max(0, items.length - MAX_GROUP_ROWS)`）。 */
  overflow: number;
}

/** 非负有限数（"量不出"按 0 计 token）。 */
function tokenOf(item: Record<string, unknown> | null | undefined): number {
  const raw = item?.tokens;
  const n = typeof raw === 'number' ? raw : Number(raw);
  return Number.isFinite(n) && n > 0 ? n : 0;
}

/** 槽位 → 展示组（只有这一处）；未知槽位归 `other`。 */
export function slotGroupOf(slot: unknown): InjectionGroupKey {
  if (slot === 'profile') return 'project';
  if (slot === 'position') return 'position';
  if (slot === 'user') return 'user';
  return 'other'; // contract / evidence / 未知
}

/** 单条 → 展示组（center → slot → source_kind → other）。 */
export function groupKeyOfItem(item: Record<string, unknown> | null | undefined): InjectionGroupKey {
  const center = item?.center;
  if (isKnownCenter(center)) return slotGroupOf(CENTER_SLOT[center]);

  const slot = item?.slot;
  if (slot === 'profile' || slot === 'position' || slot === 'user' || slot === 'contract' || slot === 'evidence') {
    return slotGroupOf(slot);
  }

  const kind = item?.source_kind;
  if (typeof kind === 'string') {
    const mapped = SOURCE_KIND_SLOT[kind];
    if (mapped) return slotGroupOf(mapped);
  }
  return 'other';
}

/** 把账单 `slots` 归入四组；**四组恒在**（空组也返回，`items` 为空、`tokens` 为 0）。 */
export function groupInjectionSlots(slots: Array<Record<string, unknown>>): InjectionSlotGroup[] {
  const buckets = new Map<InjectionGroupKey, Array<Record<string, unknown>>>();
  for (const key of GROUP_KEYS) buckets.set(key, []);

  for (const item of Array.isArray(slots) ? slots : []) {
    const key = item && typeof item === 'object' ? groupKeyOfItem(item) : 'other';
    buckets.get(key)!.push(item as Record<string, unknown>);
  }

  return GROUP_KEYS.map((key) => {
    const items = buckets.get(key)!;
    return {
      key,
      label: GROUP_LABEL[key],
      items,
      tokens: items.reduce((sum, it) => sum + tokenOf(it), 0),
      overflow: Math.max(0, items.length - MAX_GROUP_ROWS),
    };
  });
}

/**
 * 组头 y：从账单的槽位预算表取本组对应槽的预算；取不到就返回 `null`（界面只写 x，不编）。
 * 兼容 `slot_budgets`（`InjectionBill` 的字段名）与 `slotBudgets`（旧/驼峰调用）。
 */
export function groupBudgetOf(budgets: unknown, key: InjectionGroupKey): number | null {
  const slot = GROUP_BUDGET_SLOT[key];
  if (!slot || !budgets || typeof budgets !== 'object') return null;
  const raw = (budgets as Record<string, unknown>)[slot];
  const n = typeof raw === 'number' ? raw : Number(raw);
  return Number.isFinite(n) && n >= 0 ? n : null;
}

/**
 * zx_20261206_2 §5 S5「一张总账」：组内**可显示行**的上限——把「其余 N 条」折叠行本身也算进 7 行。
 *
 * 病根（S13 遗留）：只截 `MAX_GROUP_ROWS` 条、再追加一行折叠摘要 ⇒ 实际行数可达 `MAX_GROUP_ROWS + 1`，
 * 与「组行 ≤7（含折叠行）」的判据差 1 行。本函数把折叠行计入上限：有溢出时可见条目 = `max - 1`，
 * `shown.length + (folded.length > 0 ? 1 : 0) <= max` 恒成立。
 *
 * 纯函数、零 IO：界面与 rr 脚本共用这一份判据，不各写一套切片逻辑。
 */
export function groupDisplayRows(
  items: ReadonlyArray<Record<string, unknown>>,
  max = MAX_GROUP_ROWS,
): { shown: Array<Record<string, unknown>>; folded: Array<Record<string, unknown>> } {
  const cap = Number.isFinite(max) ? Math.max(0, Math.floor(max)) : MAX_GROUP_ROWS;
  const list = Array.isArray(items) ? items : [];
  if (list.length <= cap) return { shown: [...list], folded: [] };
  // 折叠行自己占 1 行 ⇒ 可见条目最多 cap-1（cp=0 时全部进折叠）。
  const keep = Math.max(0, cap - 1);
  return { shown: list.slice(0, keep), folded: list.slice(keep) };
}
