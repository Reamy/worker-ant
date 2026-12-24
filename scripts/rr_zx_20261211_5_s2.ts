/**
 * zx_20261211_5 S2 复跑 —— 任务详情首屏「一屏答三问」。
 *
 * 判据（承方案 §5 S2 · 与前驱 S1 基线账本 T1/T2/T10 同口径）：
 *   H-1 页面已有标准页头：TaskDetailPage 中 PageHeader ≥ 2（import + 使用），眉题=项目名、标题=任务名。
 *   B-1 标题行默认徽标 ≤ 6：`TITLE_ROW_BADGES` 清单长度 ≤ 6（治 T10 徽标过载）。
 *   D-1 默认展开阶段段 ≤ 2：穷举全部 11 个任务状态，任一状态下 `TaskStageSection` 的 `defaultOpen`
 *       为真者 ≤ 2（结论段恒真=1；过程/证据二者 fallback 互斥、至多其一为真；收尾段恒假=0）。守住不增。
 *   C-1 复杂度不增：useState 计数 ≤ 110（zx_20261222_2 S1 新增 liveWaste 一枚，棘轮 109 → 110）。
 *   F-1 首屏三问条保留：FirstScreenBar 仍渲染（不重造、不删除）。
 *   A-1 需用户操作卡片首屏可见：NextActionBar（等待输入/待验收/策略暂停的动作条）在段外、
 *       先于任一 TaskStageSection 渲染，不受折叠影响。
 *   R-1 主路径步数不增（桌面派活/出错恢复）：关键交互入口（页内导航 / 动作条 / 四段）未增删。
 *
 * 纪律：G-6 无轮次字面量；断言 label/detail 不含失败字形（run-rr-all 以「✗」计失败记号）。
 */
import fs from 'node:fs';
import path from 'node:path';
import { stripKeepingLines } from './lib/rr-pins.js';
import { stageOpenFor } from '../apps/worker-ant-desktop/renderer/src/lib/collapse-mode.js';
import { presentTaskStatus, ALL_TASK_STATUS } from '../apps/worker-ant-desktop/renderer/src/lib/task-status-presentation.js';

import { installTaskDetailSourceRedirect } from './lib/task-detail-src.js';
installTaskDetailSourceRedirect();

let pass = 0; let fail = 0;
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

  console.log('\n【H-1】页面已有标准页头（PageHeader ≥ 2）');
  const phCount = (pg.match(/PageHeader/g) || []).length;
  ok(phCount >= 2, 'H-1a PageHeader import+使用 ≥ 2', `count=${phCount}`);
  ok(/import \{ PageHeader \} from '\.\.\/components\/ui\/PageHeader'/.test(pg), 'H-1b 从标准 ui/PageHeader import');
  ok(/<PageHeader[\s\S]*?eyebrow=\{projectName \|\| '任务'\}/.test(pg), 'H-1c 眉题=项目名（无则「任务」）');
  ok(/<PageHeader[\s\S]*?title=\{task\.title\}/.test(pg), 'H-1d 标题=任务名');
  ok(/<PageHeader[\s\S]*?claim=\{/.test(pg), 'H-1e 一句主张（claim）已接');

  console.log('\n【B-1】标题行默认徽标 ≤ 6');
  const badgeBlock = /export const TITLE_ROW_BADGES\s*=\s*\[([\s\S]*?)\]/.exec(pg);
  const badgeItems = badgeBlock ? (badgeBlock[1].match(/'[^']*'/g) || []) : [];
  ok(badgeItems.length > 0 && badgeItems.length <= 6, 'B-1a TITLE_ROW_BADGES 清单长度 ≤ 6', `count=${badgeItems.length} [${badgeItems.join(',')}]`);

  console.log('\n【D-1】默认展开阶段段 ≤ 2（穷举 11 状态）');
  // 段 fallback 与页面 TaskStageSection 的 defaultOpen 传参逐字对应：
  //   结论=true · 过程=isRunningNow · 证据=isCompleted||isArchived · 收尾=false
  let maxOpen = 0;
  const over: string[] = [];
  for (const s of ALL_TASK_STATUS) {
    const p = presentTaskStatus(s);
    const openCount = [
      stageOpenFor(null, 'stage-conclusion', true),
      stageOpenFor(null, 'stage-exec', p.flags.isRunningNow),
      stageOpenFor(null, 'stage-accept', p.flags.isCompleted || p.flags.isArchived),
      stageOpenFor(null, 'stage-close', false),
    ].filter(Boolean).length;
    if (openCount > maxOpen) maxOpen = openCount;
    if (openCount > 2) over.push(`${s}=${openCount}`);
  }
  ok(over.length === 0, 'D-1a 任一状态 defaultOpen 为真的段 ≤ 2', `max=${maxOpen}${over.length ? ` 超限:${over.join(',')}` : ''}`);
  ok(/stageOpenFor\(collapseMode, 'stage-conclusion', true\)/.test(pg), 'D-1b 结论段 fallback 恒真（true）');
  ok(/stageOpenFor\(collapseMode, 'stage-exec', stageProcessOpen\)/.test(pg), 'D-1c 过程段 fallback=stageProcessOpen');
  ok(/stageOpenFor\(collapseMode, 'stage-accept', stageEvidenceOpen\)/.test(pg), 'D-1d 证据段 fallback=stageEvidenceOpen');
  ok(/stageOpenFor\(collapseMode, 'stage-close', false\)/.test(pg), 'D-1e 收尾段 fallback 恒假（false）');

  // zx_20261222_2 S1 改钉（棘轮 +1，仍是硬上限）：任务详情面新增「进行中浪费」状态 `liveWaste`
  //   （拒绝快照随既有 task.execution_signal=denial_waste 带出，方案 §S1 设计 3 的落点）⇒ 基线 109 → 110；
  //   判据仍是「不得高于基线」，不新增第二份状态口径。
  console.log('\n【C-1】复杂度不增（useState ≤ 110，与 `grep -c "useState"` 同行数口径）');
  const usCount = rawPg.split('\n').filter((l) => l.includes('useState')).length;
  ok(usCount <= 110, 'C-1a useState 行数 ≤ 110', `count=${usCount}`);

  console.log('\n【F-1】首屏状态卡保留三问（zx_20261220_1 S6 起由 TaskHeadlineCard 承接）');
  ok(/<TaskHeadlineCard\s+view=\{taskHeadline\}/.test(pg), 'F-1a TaskHeadlineCard 渲染首屏三问/关键字段（单一投影）');

  console.log('\n【A-1】需用户操作卡片首屏可见（三问条/暂停横幅在结论段前，动作条段外常显）');
  const conclusionIdx = pg.indexOf('id="stage-conclusion"');
  const conclusionCloseIdx = pg.indexOf('</TaskStageSection>', conclusionIdx);
  const execIdx = pg.indexOf('id="stage-exec"');
  const firstScreenIdx = pg.indexOf('<TaskHeadlineCard');
  const pauseBannerIdx = pg.indexOf('{pauseBanner}');
  const waitIdx = pg.indexOf('<div id="stage-wait"');
  ok(firstScreenIdx > 0 && firstScreenIdx < conclusionIdx, 'A-1a 三问条在结论段之前（首屏可见）', `firstScreen=${firstScreenIdx} conclusion=${conclusionIdx}`);
  ok(pauseBannerIdx > 0 && pauseBannerIdx < conclusionIdx, 'A-1b 暂停横幅（策略暂停卡）在结论段之前（首屏可见）', `pause=${pauseBannerIdx} conclusion=${conclusionIdx}`);
  ok(waitIdx > conclusionCloseIdx && waitIdx < execIdx, 'A-1c 动作条（等待输入/待验收）段外——结论段之后、过程段之前，不受四段折叠影响', `wait=${waitIdx} conclusionClose=${conclusionCloseIdx} exec=${execIdx}`);

  console.log('\n【R-1】主路径步数不增（桌面派活/出错恢复交互入口不变）');
  ok(pg.includes('<TaskStageNav />'), 'R-1a 页内导航入口仍在');
  ok(/<NextActionBar action=\{taskNextAction\}/.test(pg), 'R-1b 动作条（下一步）仍在');
  ok((pg.match(/<TaskStageSection /g) || []).length === 4, 'R-1c 四段结构不变（结论/过程/证据/收尾）');

  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail === 0 ? 0 : 1);
}

main();