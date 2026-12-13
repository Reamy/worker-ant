/**
 * rr_zx_20261204_8_s2 —— 里程碑 S2「左栏两态 + 持久化 + 键盘 + tooltip」的受控回归。
 *
 * 触发来源：`plans/improve/zx_20261204_8.md` §1.3（左侧导航两态设计表）+ §三 S2 行（完成判据：
 *   「两态切换/持久化单测绿；两态各跑一次 24 项可达」）+ §五裁定 Q8（默认展开 / 单 key 持久化 /
 *   不加 `Ctrl/Cmd+B`）。实施台账：`plans/improve/zx_20261204_8/S2_回填.md`。
 *
 * 纪律（承 rr_zx_20261204_8_s1.ts）：
 *   · **能 import 真值就不猜文本**：两态判据（`isSidebarCollapsed`）与条目派生（`sidebarItemViews`）
 *     直接 import 生产模块，断言的是渲染层真正会用的那一份函数；
 *   · 只有「接线不能被悄悄拆掉」这类跨文件事实才读源码文本（AppLayout 的 aria/标题/无快捷键）；
 *   · 断言文案不含失败字形（`pnpm rr:all` 汇总器按字形计数）。
 *
 * 本套件守 6 件事：
 *   C1 状态判据：key 缺失/非法 ⇒ 展开；只有 `'1'` 算收起（裁定 Q8）
 *   C2 持久化往返：写入落库值 → 重建后重读仍为上次状态（假 DB 快照模拟重启）
 *   C3 两态 24 项可达：条数恒等、`to` 集合与顺序恒等、名称补偿「组名 · 条目名」同文
 *   C4 两态表现：宽度类 w-56/w-14、按钮文案「收起导航/展开导航」、文字节点显隐
 *   C5 AppLayout 接线：aside 宽度由派生函数驱动、切换按钮 aria-expanded/aria-controls、
 *      nav id、条目 title/aria-label、角标圆点保留 title、无 innerWidth 自适应、无用例化的组级折叠
 *   C6 边界：未加 `Ctrl/Cmd+B`（裁定 Q8）；未新建第二个 settings store；写入口唯一
 */
import fs from 'node:fs';
import path from 'node:path';
import { NAV_GROUPS } from '../apps/worker-ant-desktop/renderer/src/lib/navConfig.js';
import {
  SIDEBAR_COLLAPSED_KEY,
  isSidebarCollapsed,
  sidebarCollapsedValue,
} from '../apps/worker-ant-desktop/renderer/src/lib/settingsStore.js';
import {
  SIDEBAR_NAV_ID,
  sidebarAsideClass,
  sidebarItemName,
  sidebarItemViews,
  sidebarToggleLabel,
} from '../apps/worker-ant-desktop/renderer/src/lib/sidebarLayout.js';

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
const R = 'apps/worker-ant-desktop/renderer/src';
const read = (rel: string): string => fs.readFileSync(path.join(root, rel), 'utf-8');
/** 去掉注释后只看代码（防「注释里写着 Ctrl/Cmd+B」被当成真加了快捷键、或反之）。 */
const strip = (src: string): string =>
  src.replace(/\/\*[\s\S]*?\*\//g, '').split('\n').filter((l) => !l.trim().startsWith('//')).join('\n');

/** S1 落地的 24 项条数（方案 §1.1）；两态都必须恰好这么多。 */
const ITEM_COUNT = 24;

// ── C1 状态判据（纯函数） ──────────────────────────────────────────────
function groupC1(): void {
  console.log('\n=== C1 状态判据：缺失/非法 ⇒ 展开，只有字面 1 算收起（裁定 Q8）===');
  eq(SIDEBAR_COLLAPSED_KEY, 'ui.sidebar.collapsed', 'C1-1 状态真源键 = ui.sidebar.collapsed（方案 §1.3 建议值）');
  ok(isSidebarCollapsed({}) === false, 'C1-2 key 缺失 ⇒ 展开（默认展开，裁定 Q8）');
  ok(isSidebarCollapsed({ [SIDEBAR_COLLAPSED_KEY]: '0' }) === false, "C1-3 显式 '0' ⇒ 展开");
  ok(isSidebarCollapsed({ [SIDEBAR_COLLAPSED_KEY]: '1' }) === true, "C1-4 显式 '1' ⇒ 收起");
  for (const bad of ['', 'true', '2', 'yes', ' 1']) {
    ok(isSidebarCollapsed({ [SIDEBAR_COLLAPSED_KEY]: bad }) === false, `C1-5 非法值 ${JSON.stringify(bad)} ⇒ 展开（不猜意图）`);
  }
  eq(sidebarCollapsedValue(true), '1', "C1-6 布尔 true → 落库值 '1'");
  eq(sidebarCollapsedValue(false), '0', "C1-7 布尔 false → 落库值 '0'");
}

// ── C2 持久化往返（假 DB 快照模拟「重建组件/重开窗口后重读」） ─────────
function groupC2(): void {
  console.log('\n=== C2 持久化往返：重建后仍为上次状态 ===');
  // 一台「本机配置库」的空快照：首启没有任何 key。
  const db: Record<string, string> = {};
  ok(isSidebarCollapsed(db) === false, 'C2-1 首启（空库）⇒ 展开');

  // 用户点「收起」：写入口落库的就是 sidebarCollapsedValue(true)。
  db[SIDEBAR_COLLAPSED_KEY] = sidebarCollapsedValue(true);
  const rebuiltAfterCollapse = isSidebarCollapsed({ ...db });
  ok(rebuiltAfterCollapse === true, 'C2-2 收起后重建（重读同一份库快照）⇒ 仍为收起');

  // 用户再点「展开」：落库 '0'，重建后必须回到展开（不是「缺失才展开」，是「'0' 也展开」）。
  db[SIDEBAR_COLLAPSED_KEY] = sidebarCollapsedValue(false);
  const rebuiltAfterExpand = isSidebarCollapsed({ ...db });
  ok(rebuiltAfterExpand === false, 'C2-3 展开后重建（重读同一份库快照）⇒ 仍为展开');
  eq(db[SIDEBAR_COLLAPSED_KEY], '0', "C2-4 展开态落库值为 '0'（显式展开 ≠ 未设置）");

  // 写入通道：先本地热更再落库（PATCH 前缀无法在 Node 观测，改由 C6 的源码接线断言守）。
  const store = strip(read(`${R}/lib/settingsStore.ts`));
  ok(store.includes('patchSetting(SIDEBAR_COLLAPSED_KEY, value)'),
    'C2-5 setSidebarCollapsed 先本地热更（patchSetting 同一 key）');
  ok(store.includes("invoke('settings:set', SIDEBAR_COLLAPSED_KEY, value)"),
    "C2-6 setSidebarCollapsed 再落库（settings:set 同一 key）——重启后能重读的正是这一笔");
  ok(store.includes('api.onSettingsChanged('), 'C2-7 跨窗口同步通道仍在（settings:changed → patchSetting）');
}

// ── C3 两态 24 项可达（纯派生） ────────────────────────────────────────
function groupC3(): void {
  console.log('\n=== C3 两态各 24 项可达：条数 / 路由集合 / 名称补偿恒等 ===');
  const expanded = sidebarItemViews(false);
  const collapsed = sidebarItemViews(true);
  const navTotal = NAV_GROUPS.reduce((n, g) => n + g.items.length, 0);
  eq(navTotal, ITEM_COUNT, `C3-1 真源 NAV_GROUPS 恰 ${ITEM_COUNT} 项（S1 基数）`);
  eq(expanded.length, ITEM_COUNT, `C3-2 展开态派生条目 = ${ITEM_COUNT}`);
  eq(collapsed.length, ITEM_COUNT, `C3-3 收起态派生条目 = ${ITEM_COUNT}（只隐文字，不删条目）`);
  eq(collapsed.map((i) => i.to), expanded.map((i) => i.to), 'C3-4 两态路由集合与顺序逐项一致');

  const dup = collapsed.map((i) => i.to).filter((t, idx, arr) => arr.indexOf(t) !== idx);
  eq(dup, [], 'C3-5 收起态无重复路由');
  eq(collapsed.filter((i) => !i.name.includes(' · ')).map((i) => i.to), [],
    'C3-6 每一项都有「组名 · 条目名」名称补偿（title / aria-label 同文）');
  eq(collapsed.filter((i) => i.name !== sidebarItemName(i.group, i.label)).map((i) => i.to), [],
    'C3-7 名称补偿与 sidebarItemName 派生逐项相等');
  eq(expanded.filter((i) => i.showText !== true).map((i) => i.to), [], 'C3-8 展开态全部显示文字节点');
  eq(collapsed.filter((i) => i.showText !== false).map((i) => i.to), [], 'C3-9 收起态全部只隐藏文字节点');
  // 抽样：组名参与补偿（不是只有条目名——否则收起后不知道是哪个组）。
  const im = collapsed.find((i) => i.to === '/im');
  ok(Boolean(im) && im!.name === '下达 · IM渠道', 'C3-10 抽样 /im 的补偿名 =「下达 · IM渠道」');
}

// ── C4 两态表现（纯派生） ─────────────────────────────────────────────
function groupC4(): void {
  console.log('\n=== C4 两态表现：宽度 / 按钮文案 / nav id ===');
  eq(sidebarAsideClass(false), 'w-56', 'C4-1 展开态 aside 宽度 = w-56（原值不动）');
  eq(sidebarAsideClass(true), 'w-14', 'C4-2 收起态 aside 宽度 = w-14（图标宽量级）');
  eq(sidebarToggleLabel(false), '收起导航', 'C4-3 展开态按钮文案 =「收起导航」（点它会收起）');
  eq(sidebarToggleLabel(true), '展开导航', 'C4-4 收起态按钮文案 =「展开导航」');
  eq(SIDEBAR_NAV_ID, 'app-sidebar-nav', 'C4-5 nav 稳定 id = app-sidebar-nav（aria-controls 的锚点）');
}

// ── C5 AppLayout 接线（源码文本，去注释后） ───────────────────────────
function groupC5(): void {
  console.log('\n=== C5 AppLayout 接线：宽度/aria/标题/角标/无自适应 ===');
  const src = strip(read(`${R}/components/AppLayout.tsx`));
  ok(src.includes('sidebarAsideClass(sidebarCollapsed)'), 'C5-1 aside 宽度由 sidebarAsideClass 派生（不是写死 w-56）');
  ok(!/className="w-56 bg-sidebar/.test(src), 'C5-2 反证：aside 上不再写死 w-56');
  ok(/bg-sidebar text-sidebar-ink/.test(src), 'C5-3 品牌深色轨道不变量未动（bg-sidebar text-sidebar-ink）');
  ok(src.includes('aria-expanded={!sidebarCollapsed}'), 'C5-4 切换按钮报 aria-expanded（当前是否展开）');
  ok(src.includes('aria-controls={SIDEBAR_NAV_ID}') && src.includes('id={SIDEBAR_NAV_ID}'),
    'C5-5 aria-controls 指向 nav 的 id（键盘/读屏可达性的锚点）');
  ok(src.includes('title={sidebarToggleLabel(sidebarCollapsed)}') && src.includes('aria-label={sidebarToggleLabel(sidebarCollapsed)}'),
    'C5-6 切换按钮 title 与 aria-label 同文');
  ok(src.includes('title={sidebarItemName(group.label, label)}') && src.includes('aria-label={sidebarItemName(group.label, label)}'),
    'C5-7 每个条目的 title 与 aria-label =「组名 · 条目名」');
  // zx_20261208_4 S2 重定向：条目解构多了 `badge`（徽标键与量词由 navConfig 声明），
  //   「逐项渲染、无预过滤」这一事实不变 ⇒ 钉新形状（仍要求整条 map 在 group.items 上）。
  // zx_20261209_1 S2 组级折叠：条目整条 map 前多了 `showItems &&`（折叠态不渲染条目，但真源仍是
  //   `group.items` 全量；过滤由下一行的 filter/slice 反证守着）⇒ 钉新形状（不以 `{` 紧邻为必要条件）。
  ok(src.includes('group.items.map(({ to, icon: Icon, label, badge }) => ('), 'C5-8 条目仍按 NAV_GROUPS 逐项渲染（无预过滤）');
  ok(!/group\.items\.(filter|slice)\(/.test(src), 'C5-9 反证：未在渲染前过滤条目（收起态不靠删条目变窄）');
  ok(src.includes('{!sidebarCollapsed && <span className="truncate">{label}</span>}'),
    'C5-10 收起态只隐藏文字节点（<span>{label}</span> 才是条件项）');
  ok(src.includes('<Icon className="w-4 h-4 shrink-0" />'), 'C5-11 图标在两种状态下都渲染（图标不随态消失）');
  // zx_20261208_4 S2 重定向：圆点由「一处画法、四处数据」生成——几何类名不变，`bg-cinnabar`
  //   只在 `accent`（badge.key === 'im'）这一支；其余徽标走中性色。三件同在才算圆点语义未破。
  ok(src.includes('w-1.5 h-1.5 rounded-full')
    && src.includes("const accent = badge.key === 'im';")
    && src.includes("accent ? 'bg-cinnabar' : 'bg-sidebar-ink/50'"),
    'C5-12 IM 角标收起态改圆点（bg-cinnabar 小圆点；仅 IM 走 accent，其余中性色）');
  // zx_20261208_4 S2 重定向：真值文案不再硬写在 AppLayout——量词/落点由 navConfig 的 `badge.label`
  //   声明，AppLayout 以 `${n} ${badge.label}` 合成 title（圆点与数字两态都带）。扫面因此是两处。
  const navSrc = strip(read(`${R}/lib/navConfig.ts`));
  const allItems = NAV_GROUPS.flatMap((g) => g.items);
  const imItem = allItems.find((i) => i.to === '/im');
  const inboxItem = allItems.find((i) => i.to === '/inbox');
  ok(imItem?.badge?.label === '条未读消息' && (inboxItem?.badge?.label ?? '').startsWith('件授权待办'),
    'C5-13 角标 title 保留真值文案（未读/待办由 navConfig 的 badge.label 声明）');
  ok(src.includes('const truth = `${n} ${badge.label}`') && (src.match(/title=\{truth\}/g) ?? []).length >= 2
    && navSrc.includes('badge?: { key: NavBadgeKey; label: string }'),
    'C5-13b AppLayout 以「数字 + 量词」合成 title，圆点/数字两态各带一处（不再硬写文案）');
  ok(!/innerWidth/.test(src), 'C5-14 反证：不按 window.innerWidth 自适应（方案 §1.3 明确不做）');
  ok(!/useState[^;]*collapsed/i.test(src), 'C5-15 反证：两态不用 useState 自持（真源在 settingsStore）');
  ok(src.includes('setSidebarCollapsed(!sidebarCollapsed)'), 'C5-16 切换动作写回 settingsStore（不是只改本地）');
  ok(/import \{[^}]*useSettings[^}]*isSidebarCollapsed[^}]*setSidebarCollapsed[^}]*\} from '\.\.\/lib\/settingsStore'/.test(src),
    'C5-17 从 settingsStore 引入判据/写入口（单一真源）');
}

// ── C6 边界：无 Ctrl/Cmd+B、无第二个 store ────────────────────────────
function groupC6(): void {
  console.log('\n=== C6 边界：不加 Ctrl/Cmd+B（裁定 Q8）、不新建第二个 settings store ===');
  const layout = strip(read(`${R}/components/AppLayout.tsx`));
  ok(!/metaKey|ctrlKey/.test(layout), 'C6-1 AppLayout 未注册 Ctrl/Cmd+B 类快捷键（裁定 Q8：本轮不加）');
  const store = strip(read(`${R}/lib/settingsStore.ts`));
  eq((store.match(/useSyncExternalStore\(/g) ?? []).length, 1, 'C6-2 仍只有一个设置 store（useSyncExternalStore 一处）');
  ok(store.includes('export function useSettings('), 'C6-3 两态读数复用既有 useSettings（未新建 store）');
  ok(store.includes('let cache: Record<string, string> = {};'), 'C6-4 设置缓存仍为模块级单一 cache（未另开一份）');
  // 只写本步文件：sidebarLayout 是纯派生（无 IPC / 无 React），不绕开 settingsStore 直连 DB。
  const layoutLib = strip(read(`${R}/lib/sidebarLayout.ts`));
  ok(!/invoke\(|electronAPI|useSyncExternalStore/.test(layoutLib), 'C6-5 sidebarLayout 保持纯函数（不直连 IPC / 不持状态）');
}

function main(): void {
  console.log('\n########## zx_20261204_8 S2 · 左栏两态 + 持久化 + 键盘 + tooltip ##########');
  groupC1();
  groupC2();
  groupC3();
  groupC4();
  groupC5();
  groupC6();
}

main();
console.log(`\n${fail === 0 ? 'PASS' : 'FAIL'} rr_zx_20261204_8_s2: ${pass} 通过 / ${fail} 失败\n`);
process.exit(fail === 0 ? 0 : 1);
