/**
 * zx_20261203_4 S4：任务选择器的**纯函数**判据（零 electron / 零 logger）。
 *
 * 病根（真标本 怡寿里 230 条任务 / 37 个根 / 同名标题最多 7 条）：
 *   「落地任务」「关联方案」两个选择器只显示标题，重名时无法分辨；且没有搜索/路径/短 ID。
 *
 * 本模块只做三件事，组件与 rr 共用：
 *   ① 由 `parent_task_id` 现算根任务树（含孤儿根、防环、深度上限）；
 *   ② 路径（root → self）与同名检测；
 *   ③ 搜索（标题包含 / id 前缀或全等）。
 *
 * 不新增表、不猜父任务；父不在当前行集时按「孤儿根」处理（截断/搜索子集时必须如实）。
 */

export interface PickerRow {
  id: string;
  title: string;
  status: string;
  parent_task_id: string | null;
  updated_at: string;
  source: string;
  milestone_count: number;
}

export interface TreeRow {
  row: PickerRow;
  depth: number;
  hasChildren: boolean;
  /** root → self 的标题链；父不在行集时只到能读到的祖先。 */
  path: string[];
}

const MAX_DEPTH = 12;

/** 把 id 的祖先（按 parent_task_id）加入 keep；最多 12 层，防环。 */
function addAncestors(byId: ReadonlyMap<string, PickerRow>, id: string, keep: Set<string>): void {
  let cur = byId.get(id);
  let guard = 0;
  while (cur && guard++ < MAX_DEPTH) {
    keep.add(cur.id);
    const pid = String(cur.parent_task_id ?? '').trim();
    cur = pid ? byId.get(pid) : undefined;
  }
}

/**
 * zx_20261203_4 S4：按模式/搜索裁剪选择器行集（纯函数，IPC 与 rr 共用）。
 *
 * 顺序不可反：**先按 q 取命中 + 祖先，再按 plan 收口**。反过来会把「q 命中的非方案任务」
 * 重新塞回 plan 模式的可选行（真标本：搜索一个子任务名，plan 选择器不应出现该子任务）。
 */
export function filterPickerRows<T extends PickerRow>(rows: readonly T[], mode: 'landing' | 'plan', q: string): T[] {
  const byId = new Map(rows.map((r) => [r.id, r]));
  let out = [...rows];
  const needle = String(q ?? '').trim().toLowerCase();
  if (needle) {
    const keep = new Set(out.filter((r) => {
      const id = r.id.toLowerCase();
      return r.title.toLowerCase().includes(needle) || id === needle || id.startsWith(needle);
    }).map((r) => r.id));
    for (const id of [...keep]) addAncestors(byId, id, keep);
    out = out.filter((r) => keep.has(r.id));
  }
  if (mode === 'plan') {
    const keep = new Set<string>();
    for (const r of out) {
      if (Number(r.milestone_count) <= 0) continue;
      addAncestors(byId, r.id, keep);
    }
    out = out.filter((r) => keep.has(r.id));
  }
  return out;
}

export function buildTaskTree(rows: readonly PickerRow[], expanded: ReadonlySet<string>): TreeRow[] {
  const byId = new Map(rows.map((r) => [r.id, r]));
  const children = new Map<string, PickerRow[]>();
  const roots: PickerRow[] = [];
  for (const r of rows) {
    const pid = String(r.parent_task_id ?? '').trim();
    if (pid && byId.has(pid)) {
      const list = children.get(pid) ?? [];
      list.push(r);
      children.set(pid, list);
    } else {
      roots.push(r);
    }
  }
  // 环/全孤儿：没有任何根时，把行集本身当根逐条展开（walk 内 seen 防环，不会无限）。
  if (roots.length === 0 && rows.length > 0) roots.push(...rows);
  const out: TreeRow[] = [];
  const emitted = new Set<string>();
  const walk = (list: readonly PickerRow[], depth: number, ancestors: string[], seen: Set<string>): void => {
    if (depth > MAX_DEPTH) return;
    for (const row of list) {
      if (seen.has(row.id) || emitted.has(row.id)) continue; // 防环 / 防重复
      emitted.add(row.id);
      const path = [...ancestors, row.title];
      const kids = children.get(row.id) ?? [];
      out.push({ row, depth, hasChildren: kids.length > 0, path });
      if (kids.length > 0 && expanded.has(row.id)) {
        const nextSeen = new Set(seen);
        nextSeen.add(row.id);
        walk(kids, depth + 1, path, nextSeen);
      }
    }
  };
  walk(roots, 0, [], new Set());
  return out;
}

/** root → self 的标题链；父不在 map / 环 / 超过深度时在能读到的位置停住。 */
export function taskPathOf(byId: ReadonlyMap<string, PickerRow>, id: string): string[] {
  const chain: string[] = [];
  const seen = new Set<string>();
  let cur = byId.get(id);
  let guard = 0;
  while (cur && guard++ < MAX_DEPTH) {
    if (seen.has(cur.id)) break;
    seen.add(cur.id);
    chain.push(cur.title);
    const pid = String(cur.parent_task_id ?? '').trim();
    cur = pid ? byId.get(pid) : undefined;
  }
  return chain.reverse();
}

/** 搜索：标题包含或 id 前缀/全等；返回命中行 + 路径（按行集顺序）。 */
export function searchTasks(rows: readonly PickerRow[], q: string): TreeRow[] {
  const needle = String(q ?? '').trim().toLowerCase();
  if (!needle) return [];
  const byId = new Map(rows.map((r) => [r.id, r]));
  return rows
    .filter((r) => {
      const id = r.id.toLowerCase();
      return r.title.toLowerCase().includes(needle) || id === needle || id.startsWith(needle);
    })
    .map((row) => ({ row, depth: 0, hasChildren: false, path: taskPathOf(byId, row.id) }));
}

/**
 * 同名判定：精确同名（trim + 大小写不敏感）或前 20 字相同。
 * 只用于展示「多显示路径」，不影响选择。
 */
export function duplicateTitleIds(rows: readonly PickerRow[]): Set<string> {
  const exact = new Map<string, number>();
  const prefix = new Map<string, number>();
  const keyOf = (r: PickerRow): string => String(r.title ?? '').trim().toLowerCase();
  for (const r of rows) {
    const k = keyOf(r);
    exact.set(k, (exact.get(k) ?? 0) + 1);
    const p = k.slice(0, 20);
    prefix.set(p, (prefix.get(p) ?? 0) + 1);
  }
  const out = new Set<string>();
  for (const r of rows) {
    const k = keyOf(r);
    if ((exact.get(k) ?? 0) > 1 || (prefix.get(k.slice(0, 20)) ?? 0) > 1) out.add(r.id);
  }
  return out;
}
