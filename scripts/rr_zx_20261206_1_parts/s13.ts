import fs from 'node:fs';
import path from 'node:path';
import type { RrHarness } from '../rr_zx_20261206_1.js';
import { stripKeepingLines } from '../lib/rr-pins.js';
// 直引生产实现：被删/改名即编译期失败（承本仓“直引真源”纪律）。
import {
  GROUP_KEYS,
  MAX_GROUP_ROWS,
  groupBudgetOf,
  groupInjectionSlots,
} from '../../apps/worker-ant-desktop/renderer/src/lib/injection-bill-groups.js';

/** S13「三源分组」：注入账单按 项目/岗位/偏好/契约与证据 四组归并。 */
export function runS13(h: RrHarness): void {
  console.log('\n=== S13 注入账单三源分组 ===');

  // ── 1. 空输入：四组齐在、各组为空、tokens 0、overflow 0 ─────────────────────
  const empty = groupInjectionSlots([]);
  h.eq(empty.map((g) => g.key), [...GROUP_KEYS], '空输入仍返回四组且顺序固定');
  h.ok(GROUP_KEYS.length === 4, '恰好四个展示组（项目/岗位/偏好/契约与证据）', String(GROUP_KEYS.length));
  h.ok(empty.every((g) => g.items.length === 0), '空输入各组条目为空');
  h.ok(empty.every((g) => g.tokens === 0), '空输入各组 tokens 为 0');
  h.ok(empty.every((g) => g.overflow === 0), '空输入各组 overflow 为 0');
  h.eq(empty.map((g) => g.label), ['项目', '岗位', '偏好', '契约与证据（不属三心）'], '四组标签在册');

  // ── 2. 8 条项目 → 全组 8 条 + overflow 1；展示上限 7 ─────────────────────────
  const eight = Array.from({ length: 8 }, (_, i) => ({ center: 'project', tokens: i + 1, source_id: `p${i}` }));
  const project = groupInjectionSlots(eight)[0]!;
  h.eq(project.items.length, 8, '8 条项目全部入组（账不截断）');
  h.eq(project.overflow, 1, '8 条项目 → overflow 1（第 8 条进折叠区）');
  h.eq(project.tokens, 36, '8 条项目 tokens 合计 36（1..8）');
  h.eq(MAX_GROUP_ROWS, 7, '展示上限为 7 行');
  h.ok(project.items.length - MAX_GROUP_ROWS === project.overflow, '行数 - 上限 = overflow（同一口径）');

  // ── 3. 分类优先级：center → slot → source_kind → other ──────────────────────
  const groupOf = (item: Record<string, unknown>): string =>
    groupInjectionSlots([item]).find((g) => g.items.length > 0)?.key ?? 'none';

  h.eq(groupOf({ center: 'project' }), 'project', 'center=project ⇒ 项目组');
  h.eq(groupOf({ center: 'position' }), 'position', 'center=position ⇒ 岗位组');
  h.eq(groupOf({ center: 'user' }), 'user', 'center=user ⇒ 偏好组');
  h.eq(groupOf({ center: 'bogus' }), 'other', 'center 非法 ⇒ 落到 other（不猜）');
  h.eq(groupOf({ slot: 'profile' }), 'project', 'slot=profile ⇒ 项目组');
  h.eq(groupOf({ slot: 'position' }), 'position', 'slot=position ⇒ 岗位组');
  h.eq(groupOf({ slot: 'user' }), 'user', 'slot=user ⇒ 偏好组');
  h.eq(groupOf({ slot: 'contract' }), 'other', 'slot=contract ⇒ 契约与证据组');
  h.eq(groupOf({ slot: 'evidence' }), 'other', 'slot=evidence ⇒ 契约与证据组');
  h.eq(groupOf({ source_kind: 'user_preference' }), 'user', 'source_kind=user_preference ⇒ 偏好组');
  h.eq(groupOf({ source_kind: 'position_skill' }), 'position', 'source_kind=position_skill ⇒ 岗位组');
  h.eq(groupOf({ source_kind: 'acceptance' }), 'other', 'source_kind=acceptance ⇒ 契约与证据组');
  h.eq(groupOf({ source_kind: 'totally_unknown' }), 'other', '未知 source_kind ⇒ other');
  h.eq(groupOf({ center: 'user', slot: 'profile' }), 'user', 'center 优先于 slot');
  h.eq(groupOf({ center: 'bogus', slot: 'position' }), 'position', 'center 非法时回退到 slot');
  h.eq(groupOf({}), 'other', '三样都缺 ⇒ other');

  // ── 4. 空组仍返回；token 非数按 0（不补默认值） ─────────────────────────────
  const mixed = groupInjectionSlots([
    { center: 'project', tokens: 10 },
    { center: 'project', tokens: 'not-a-number' },
    { center: 'project' },
  ]);
  h.eq(mixed.map((g) => g.key), [...GROUP_KEYS], '部分组有数据时四组仍齐在');
  h.eq(mixed[0]!.items.length, 3, '项目组 3 条');
  h.eq(mixed[0]!.tokens, 10, '非数/缺省 tokens 按 0 计（10 + 0 + 0）');
  h.eq(mixed.filter((g) => g.items.length === 0).map((g) => g.key), ['position', 'user', 'other'], '空组如实留空');

  // ── 5. 组头预算 y：只从 slot_budgets 取，取不到返回 null（不编） ────────────
  h.eq(groupBudgetOf({ profile: 1200 }, 'project'), 1200, '项目组 y = slot_budgets.profile');
  h.eq(groupBudgetOf({ position: 800 }, 'position'), 800, '岗位组 y = slot_budgets.position');
  h.eq(groupBudgetOf({ user: 300 }, 'user'), 300, '偏好组 y = slot_budgets.user');
  h.eq(groupBudgetOf({ contract: 500, evidence: 900 }, 'other'), null, 'other 跨两槽 ⇒ 不给 y');
  h.eq(groupBudgetOf(null, 'project'), null, '预算表缺失 ⇒ null（只写 x）');
  h.eq(groupBudgetOf({}, 'project'), null, '预算槽缺失 ⇒ null');

  // ── 6. 接线静态断言（先剥注释，按语句形状） ────────────────────────────────
  const libPath = path.join(h.root, h.A, 'renderer/src/lib/injection-bill-groups.ts');
  const compPath = path.join(h.root, h.A, 'renderer/src/components/task/TaskInjectionBillCard.tsx');

  const libCode = stripKeepingLines(fs.readFileSync(libPath, 'utf-8')).join('\n');
  h.ok(libCode.includes("project: '项目'"), '标签真源含「项目」');
  h.ok(libCode.includes("position: '岗位'"), '标签真源含「岗位」');
  h.ok(libCode.includes("user: '偏好'"), '标签真源含「偏好」');
  h.ok(libCode.includes("other: '契约与证据（不属三心）'"), '标签真源含「契约与证据（不属三心）」');
  h.ok(libCode.includes('SOURCE_KIND_SLOT') && libCode.includes('CENTER_SLOT'), '分组引既有词表（不自建第二份）');
  h.ok(libCode.includes('MEMORY_CENTERS'), '组键由三心词表派生（不手抄中心名数组）');

  const compCode = stripKeepingLines(fs.readFileSync(compPath, 'utf-8')).join('\n');
  h.ok(compCode.includes('groupInjectionSlots(slots)'), '账单卡调用分组纯函数');
  h.ok(compCode.includes('g.label'), '组头渲染分组标签');
  // S5（zx_20261206_2 §5）：展示上限把「其余 N 条」折叠行也算进 7 行 ⇒ 走 groupDisplayRows 同一判据。
  h.ok(compCode.includes('groupDisplayRows(g.items)'), '每组最多展示 7 行（含折叠行，走 groupDisplayRows 同一判据）');
  h.ok(compCode.includes('其余 {rows.folded.length} 条（展开）'), '超出部分有折叠入口（其余 N 条）');
  h.ok(compCode.includes('groupBudgetOf(slotBudgets, g.key)'), '组头预算 y 经唯一取数口');
  h.ok(compCode.includes('slot_budgets') && compCode.includes('slotBudgets'), '兼容两种预算字段名');
  h.ok(compCode.includes('CtxHandleCell'), '每行句柄复用 CtxHandleCell');
  h.ok(compCode.includes('describeHandleRetrieval'), 'evicted 三态仍走唯一判据（诚实纪律不退化）');
  h.ok(compCode.includes('本次执行没有生成注入账单'), '无账单仍如实显示「本次未生成」');
  h.ok(compCode.includes('dropped.length') && compCode.includes('原因可复盘'), '丢弃区块保留');
  h.ok(!compCode.includes('slots.slice(0, 8)'), '旧的单列 8 行截断已移除');
}
