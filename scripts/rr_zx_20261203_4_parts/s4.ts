/**
 * zx_20261203_4 S4「选择」——任务选择器树/搜索/去重。
 *
 * 断言口径：
 *   · 纯函数：根/子/孙、孤儿根、防环、路径、同名（精确 + 前 20 字）、搜索标题/短 ID；
 *   · 接线：`plan:taskPicker` 只读口、渲染层 wrapper、两个选择器共用一个对话框；
 *     `TaskMilestones` / `useMilestoneBoard` 不再使用旧的 `projTasks` 扁平候选。
 */
import fs from 'node:fs';
import path from 'node:path';
import type { RrHarness } from '../rr_zx_20261203_4.js';
import { stripKeepingLines } from '../lib/rr-pins.js';
import { buildTaskTree, duplicateTitleIds, filterPickerRows, searchTasks, taskPathOf, type PickerRow } from '../../apps/worker-ant-desktop/src/main/core/task-picker.js';

const R = (id: string, title: string, parent: string | null, milestone_count = 0): PickerRow => ({
  id, title, status: 'completed', parent_task_id: parent, updated_at: '2026-12-03 00:00:00', source: 'user', milestone_count,
});

const ROWS: PickerRow[] = [
  R('a', '根 A', null),
  R('a1', '子 A1', 'a'),
  R('a1a', '孙 A1a', 'a1'),
  R('b', '根 B', null),
  R('x', '孤儿 X', 'missing'),
  R('d1', '修复核实', null),
  R('d2', '修复核实', 'd1'),
  R('d3', '修复核实发现的未落地问题（1 个）', null),
  R('d4', '修复核实发现的未落地问题（1 个）', 'd3'),
  R('p', '方案 S0', null),
];

export function runS4(h: RrHarness): void {
  console.log('\n=== S4 选择：任务选择器 ===');

  // ── S4-a 树 / 路径 / 孤儿 / 防环 ────────────────────────────────────────
  {
    const all = new Set(ROWS.map((r) => r.id));
    const tree = buildTaskTree(ROWS, all);
    h.eq(tree.map((t) => t.row.id), ['a', 'a1', 'a1a', 'b', 'x', 'd1', 'd2', 'd3', 'd4', 'p'], 'S4-a1 根→子→孙顺序与深度优先');
    h.eq(tree.find((t) => t.row.id === 'a1a')?.depth, 2, 'S4-a2 孙任务 depth=2');
    h.eq(tree.find((t) => t.row.id === 'a1a')?.path, ['根 A', '子 A1', '孙 A1a'], 'S4-a3 路径 root→self');
    h.eq(tree.find((t) => t.row.id === 'x')?.path, ['孤儿 X'], 'S4-a4 父不在行集 ⇒ 孤儿根');
    h.eq(tree.find((t) => t.row.id === 'a')?.hasChildren, true, 'S4-a5 有子节点标记');

    const collapsed = buildTaskTree(ROWS, new Set(['b', 'd1', 'd3']));
    h.ok(!collapsed.some((t) => t.row.id === 'a1') && !collapsed.some((t) => t.row.id === 'a1a'), 'S4-a6 收起父节点后子/孙不出现');
    h.ok(collapsed.some((t) => t.row.id === 'a' && t.hasChildren), 'S4-a7 收起的父节点仍显示');

    const cycle = buildTaskTree([R('c1', 'C1', 'c2'), R('c2', 'C2', 'c1')], new Set(['c1', 'c2']));
    h.eq(cycle.map((t) => t.row.id).sort(), ['c1', 'c2'], 'S4-a8 环不无限展开且两条都在（各一次）');

    const byId = new Map(ROWS.map((r) => [r.id, r]));
    h.eq(taskPathOf(byId, 'a1a'), ['根 A', '子 A1', '孙 A1a'], 'S4-a9 taskPathOf 深链');
    h.eq(taskPathOf(byId, 'x'), ['孤儿 X'], 'S4-a10 taskPathOf 父缺失即停');
  }

  // ── S4-b 搜索 / 同名 ───────────────────────────────────────────────────
  {
    const byTitle = searchTasks(ROWS, '修复核实');
    h.eq(byTitle.map((t) => t.row.id), ['d1', 'd2', 'd3', 'd4'], 'S4-b1 标题包含命中（含同名）');
    h.eq(byTitle.find((t) => t.row.id === 'd2')?.path, ['修复核实', '修复核实'], 'S4-b2 搜索结果显示路径');
    const byId = searchTasks(ROWS, 'd3');
    h.eq(byId.map((t) => t.row.id), ['d3'], 'S4-b3 短 ID 前缀命中');
    const full = searchTasks(ROWS, 'a1a');
    h.eq(full.map((t) => t.row.id), ['a1a'], 'S4-b4 完整短 ID 命中');
    h.eq(searchTasks(ROWS, '不存在的任务').length, 0, 'S4-b5 未命中返回空');

    const dup = duplicateTitleIds(ROWS);
    h.ok(dup.has('d1') && dup.has('d2') && dup.has('d3') && dup.has('d4'), 'S4-b6 精确同名标记');
    h.ok(!dup.has('a') && !dup.has('a1'), 'S4-b7 唯一标题不标记');

    const prefixRows = [
      R('e1', '一二三四五六七八九十一二三四五六七八九十AAA', null),
      R('e2', '一二三四五六七八九十一二三四五六七八九十BBB', null),
    ];
    const prefixDup = duplicateTitleIds(prefixRows);
    h.ok(prefixDup.has('e1') && prefixDup.has('e2'), 'S4-b8 前 20 字相同也标记');
  }

  // ── S4-b2 模式过滤顺序：plan 模式不得把 q 命中的非方案任务塞回可选行 ──
  {
    const planRoot = R('pr', '方案根', null, 2);
    const planChild = R('pc', '方案子任务', 'pr', 0);
    const nonPlan = R('np', '普通任务', null, 0);
    const rows = [planRoot, planChild, nonPlan];
    h.eq(filterPickerRows(rows, 'landing', '').map((r) => r.id), ['pr', 'pc', 'np'], 'S4-b9 landing 无搜索返回全部');
    h.eq(filterPickerRows(rows, 'plan', '').map((r) => r.id), ['pr'], 'S4-b10 plan 无搜索只留方案任务');
    h.eq(filterPickerRows(rows, 'plan', 'pc').map((r) => r.id), ['pr'], 'S4-b11 plan 搜索子任务 ⇒ 只回其方案祖先，不回子任务');
    h.eq(filterPickerRows(rows, 'plan', 'np').map((r) => r.id), [], 'S4-b12 plan 搜索普通任务 ⇒ 空（不被 q 塞回）');
    h.eq(filterPickerRows(rows, 'landing', 'pc').map((r) => r.id), ['pr', 'pc'], 'S4-b13 landing 搜索子任务 ⇒ 子任务 + 祖先路径');
  }

  // ── S4-c 接线：IPC / wrapper / 两个选择器共用一个对话框 ─────────────────
  {
    const root = h.root;
    const read = (p: string): string => stripKeepingLines(fs.readFileSync(path.join(root, p), 'utf-8')).join('\n');
    const admin = read('apps/worker-ant-desktop/src/main/ipc/admin.ipc.ts');
    h.ok(/ipcMain\.handle\('plan:taskPicker'/.test(admin), 'S4-c1 主进程注册 plan:taskPicker');
    h.ok(/parent_task_id/.test(admin) && /milestone_count/.test(admin) && /LIMIT 2000/.test(admin), 'S4-c2 读口带父任务/里程碑数/上限');

    const ipc = read('apps/worker-ant-desktop/renderer/src/lib/ipc.ts');
    h.ok(/export const taskPicker/.test(ipc) && /'plan:taskPicker'/.test(ipc) && /export interface TaskPickerRow/.test(ipc), 'S4-c3 渲染层 wrapper 在册');

    const dialog = read('apps/worker-ant-desktop/renderer/src/components/task/TaskPickerDialog.tsx');
    h.ok(/buildTaskTree/.test(dialog) && /searchTasks/.test(dialog) && /duplicateTitleIds/.test(dialog), 'S4-c4 对话框使用同一份纯函数');
    h.ok(/选择落地任务/.test(dialog) && /关联方案（规划）/.test(dialog), 'S4-c5 对话框覆盖两种模式');
    h.ok(/#\$\{id8\(/.test(dialog) && /方案任务自身/.test(dialog), 'S4-c6 短 ID 与方案任务自身标记');
    h.ok(/tagName !== 'INPUT'/.test(dialog), 'S4-c6b 回车只由搜索框触发（行按钮不双触发）');
    h.ok(/mode === 'plan' && row\.milestone_count <= 0/.test(dialog), 'S4-c6c plan 模式祖先只作路径上下文，不可选');

    const ms = read('apps/worker-ant-desktop/renderer/src/components/task/TaskMilestones.tsx');
    h.ok((ms.match(/<TaskPickerDialog/g) || []).length === 2, 'S4-c7 落地/关联共用两个实例（同一组件）');
    h.ok(!/projTasks/.test(ms), 'S4-c8 方案板不再读旧的扁平候选');

    const hook = read('apps/worker-ant-desktop/renderer/src/hooks/useMilestoneBoard.ts');
    h.ok(!/projTasks/.test(hook), 'S4-c9 hook 不再维护 projTasks');
    h.ok(!/plan:projectTasks/.test(hook), 'S4-c10 hook 不再调旧候选 IPC');
  }
}
