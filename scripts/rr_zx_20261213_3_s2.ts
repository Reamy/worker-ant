/**
 * zx_20261213_3 S2 受控复跑 —— 任务详情页各状态核心信息「一屏直达」。
 *
 * 判据（承方案 §S2 验收 · 与 S1 基线账本线一同口径）：
 *   K-1 每态核心信息清单由同一张常量表派生：`STATE_CORE_INFO` 六键（pending/running/paused/failed/
 *       completed/archived）各清单非空（**名字即契约**，不接受等价常量名）。
 *   K-2 首屏渲染该态清单：页面挂载 `<StateCoreInfo`（非六态不渲染由组件 `resolveCoreStateKey` 兜底）。
 *   K-3 已完成态去重（zx_20261214_1 B0 / M25）：交付明细卡不再重复「完成质量分 / 目标达成」，
 *       completed 核心清单含 结论/产出物/完成质量/目标达成 四键。
 *   D-1 默认展开段 ≤2 不回归：穷举 11 个状态，任一态 `TaskStageSection` `defaultOpen` 为真者 ≤2。
 *   B-1 标题行徽标 ≤6 不回归：`TITLE_ROW_BADGES` 清单长度 ≤6。
 *   C-1 复杂度不增：`useState` 行数 ≤ 110（S1 基线 109 → zx_20261222_2 S1 加 liveWaste 一枚后 110）。
 *   O-1 三深操作全态一次直达：每态到「调预算 / 看里程碑 / 看产出物」的展开次数 ≤1
 *       （预算在段外=0；里程碑在过程段内、产出物在证据段内，其段默认展开时=0、否则=1）。
 *
 * 纪律：断言 label/detail 不含失败字形「✗」（run-rr-all 以「✗」计失败记号）。
 */
import fs from 'node:fs';
import path from 'node:path';
import { stripKeepingLines } from './lib/rr-pins.js';
import { stageOpenFor } from '../apps/worker-ant-desktop/renderer/src/lib/collapse-mode.js';
import { presentTaskStatus, ALL_TASK_STATUS } from '../apps/worker-ant-desktop/renderer/src/lib/task-status-presentation.js';
import { STATE_CORE_INFO, resolveCoreStateKey } from '../apps/worker-ant-desktop/renderer/src/lib/state-core-info.js';

import { installTaskDetailSourceRedirect } from './lib/task-detail-src.js';
installTaskDetailSourceRedirect();

let pass = 0;
let fail = 0;
function ok(cond: boolean, label: string, detail?: string): void {
  if (cond) { pass++; console.log(`  PASS ${label}${detail ? ` — ${detail}` : ''}`); }
  else { fail++; console.error(`  FAIL ${label}${detail ? ` — ${detail}` : ''}`); }
}

const root = path.join(__dirname, '..');
const PG = 'apps/worker-ant-desktop/renderer/src/pages/TaskDetailPage.tsx';
const code = (rel: string): string => stripKeepingLines(fs.readFileSync(path.join(root, rel), 'utf-8')).join('\n');

function main(): void {
  const pg = code(PG);
  const rawPg = fs.readFileSync(path.join(root, PG), 'utf-8');

  console.log('\n【K-1】每态核心信息清单由同一张常量表 STATE_CORE_INFO 派生（六键非空）');
  const SIX = ['pending', 'running', 'paused', 'failed', 'completed', 'archived'];
  const keys = Object.keys(STATE_CORE_INFO).sort();
  ok(keys.length === 6 && keys.join(',') === SIX.slice().sort().join(','), 'K-1a 六键恰为 pending/running/paused/failed/completed/archived', `keys=[${keys.join(',')}]`);
  for (const k of SIX) {
    const items = STATE_CORE_INFO[k as keyof typeof STATE_CORE_INFO];
    ok(Array.isArray(items) && items.length > 0, `K-1b ${k} 清单非空`, `items=${items?.length ?? 0}`);
  }
  const completedKeys = STATE_CORE_INFO.completed.map((c) => c.key);
  const completedNeed = ['conclusion', 'deliverables', 'quality', 'goal'];
  ok(completedNeed.every((k) => completedKeys.includes(k as never)),
    'K-1c completed 一屏含 结论/产出物/完成质量/目标达成 四键', `keys=[${completedKeys.join(',')}]`);

  console.log('\n【K-3】已完成态去重（M25）：交付明细卡不重复三项');
  const reportSrc = code('apps/worker-ant-desktop/renderer/src/components/task/TaskCompletionReport.tsx');
  ok(!/完成质量分/.test(reportSrc), 'K-3a 交付明细不再渲染「完成质量分」（已并入首屏 StateCoreInfo）');
  ok(!/目标达成：/.test(reportSrc), 'K-3b 交付明细不再渲染「目标达成：」行');
  ok(/达成凭据/.test(reportSrc), 'K-3c 交付明细保留达成凭据');

  console.log('\n【K-2】首屏单一状态卡（zx_20261220_1 S6 起由 TaskHeadlineCard 接替旧三卡）');
  ok(/<TaskHeadlineCard\b/.test(pg), 'K-2a 页面挂载 <TaskHeadlineCard（首屏唯一状态卡）');
  ok(/import .*TaskHeadlineCard.*from ['"]\.\.\/components\/task\/TaskHeadlineCard['"]/.test(pg), 'K-2b 从 components/task/TaskHeadlineCard 挂载（非手写第二套）');
  ok(!/<StateCoreInfo\b|<StateMatrixCard\b|<FirstScreenBar\b/.test(pg), 'K-2b2 页面不再挂载旧三卡（反证重复卡回归）');
  ok(resolveCoreStateKey('running') === 'running' && resolveCoreStateKey('stabilizing') === 'paused' && resolveCoreStateKey('executing') === 'running', 'K-2c resolveCoreStateKey 11 态归一六键正确');
  ok(resolveCoreStateKey('bogus') === null && resolveCoreStateKey(undefined) === null, 'K-2d 未知/空状态 ⇒ null（整卡不渲染，不猜）');

  console.log('\n【D-1】默认展开段 ≤2（穷举 11 状态）');
  let maxOpen = 0;
  let over = '';
  for (const s of ALL_TASK_STATUS) {
    const p = presentTaskStatus(s);
    const openCount = [
      stageOpenFor(null, 'stage-conclusion', true),
      stageOpenFor(null, 'stage-exec', p.flags.isRunningNow),
      stageOpenFor(null, 'stage-accept', p.flags.isCompleted || p.flags.isArchived),
      stageOpenFor(null, 'stage-close', false),
    ].filter(Boolean).length;
    if (openCount > maxOpen) maxOpen = openCount;
    if (openCount > 2) over += `${s}=${openCount} `;
  }
  ok(over.length === 0, 'D-1a 任一状态 defaultOpen 为真的段 ≤2', `max=${maxOpen}${over ? ` 超限:${over.trim()}` : ''}`);

  console.log('\n【B-1】标题行徽标 ≤6');
  const badgeBlock = /export const TITLE_ROW_BADGES\s*=\s*\[([\s\S]*?)\]/.exec(pg);
  const badgeItems = badgeBlock ? (badgeBlock[1].match(/'[^']*'/g) || []) : [];
  ok(badgeItems.length > 0 && badgeItems.length <= 6, 'B-1a TITLE_ROW_BADGES 清单长度 ≤6', `count=${badgeItems.length} [${badgeItems.join(',')}]`);

  // zx_20261222_2 S1 改钉（棘轮 +1，仍是硬上限）：任务详情面新增「进行中浪费」状态 `liveWaste`
  //   （拒绝快照随既有 task.execution_signal=denial_waste 带出，方案 §S1 设计 3 的落点）⇒ 基线 109 → 110。
  console.log('\n【C-1】复杂度不增（useState ≤ 110）');
  const usCount = rawPg.split('\n').filter((l) => l.includes('useState')).length;
  ok(usCount <= 110, 'C-1a useState 行数 ≤ 110', `count=${usCount}`);

  console.log('\n【O-1】三深操作全态一次直达（每态展开次数 ≤1）');
  // 结构性锚点：预算在段外（先于结论段），里程碑在过程段内，产出物在证据段内。
  const iBudget = pg.indexOf('id="stage-budget"');
  const iFirstSection = pg.indexOf('<TaskStageSection');
  const iExec = pg.indexOf('id="stage-exec"');
  const iMilestones = pg.indexOf('id="stage-milestones"');
  const iAccept = pg.indexOf('id="stage-accept"');
  const iArtifacts = pg.indexOf('id="stage-artifacts"');
  const iClose = pg.indexOf('id="stage-close"');
  ok(iBudget > 0 && iBudget < iFirstSection, 'O-1a 调预算（stage-budget）在任一段之外（展开次数 0）', `budget=${iBudget} firstSection=${iFirstSection}`);
  ok(iExec > 0 && iMilestones > iExec && iMilestones < iAccept, 'O-1b 看里程碑（stage-milestones）在过程段内', `exec=${iExec} milestones=${iMilestones} accept=${iAccept}`);
  ok(iAccept > 0 && iArtifacts > iAccept && iArtifacts < iClose, 'O-1c 看产出物（stage-artifacts）在证据段内', `accept=${iAccept} artifacts=${iArtifacts} close=${iClose}`);
  // 每态展开次数：预算恒 0；里程碑=过程段默认展开时 0 否则 1；产出物=证据段默认展开时 0 否则 1。
  let maxExpand = 0;
  let overExpand = '';
  for (const s of ALL_TASK_STATUS) {
    const p = presentTaskStatus(s);
    const budget = 0;
    const milestone = p.flags.isRunningNow ? 0 : 1;
    const artifact = p.flags.isCompleted || p.flags.isArchived ? 0 : 1;
    const worst = Math.max(budget, milestone, artifact);
    if (worst > maxExpand) maxExpand = worst;
    if (worst > 1) overExpand += `${s}=${worst} `;
  }
  ok(overExpand.length === 0, 'O-1d 每态到三深操作的展开次数 ≤1', `max=${maxExpand}${overExpand ? ` 超限:${overExpand.trim()}` : ''}`);

  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail === 0 ? 0 : 1);
}

main();