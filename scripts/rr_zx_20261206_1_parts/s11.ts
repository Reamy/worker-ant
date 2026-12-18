import fs from 'node:fs';
import path from 'node:path';
import type { RrHarness } from '../rr_zx_20261206_1.js';
import { stripKeepingLines } from '../lib/rr-pins.js';

/**
 * S11「四段分组容器」静态接线：
 *   ① 详情页恰挂 4 个 `<TaskStageSection`；段名集合 = {结论, 过程, 证据, 收尾}；
 *   ② 段容器复用**唯一折叠头** `FoldHead` / `FOLD_SUMMARY_CLASS`（不新增第二种 `<summary>` 样式类）；
 *   ③ 默认展开态由状态机派生（执行中开过程、已收口/归档开证据、收尾段折叠）。
 *
 * 只说源码里能直接读到的事实；不登录尚未实现的运行时行为（本套件是 S11 的机检面）。
 */
export function runS11(h: RrHarness): void {
  console.log('\n=== S11 四段分组容器 ===');

  const pagePath = path.join(h.root, h.A, 'renderer/src/pages/TaskDetailPage.tsx');
  const sectionPath = path.join(h.root, h.A, 'renderer/src/components/task/TaskStageSection.tsx');
  const page = stripKeepingLines(fs.readFileSync(pagePath, 'utf-8')).join('\n');
  const sectionSrc = fs.readFileSync(sectionPath, 'utf-8');

  // ── 1. 恰四段 ─────────────────────────────────────────────────────────────
  const mounts = page.match(/<TaskStageSection\b/g) ?? [];
  h.eq(mounts.length, 4, '页面恰挂 4 个 <TaskStageSection（26 块归 4 段）');

  // ── 2. 段名集合 = {结论, 过程, 证据, 收尾} ────────────────────────────────
  const titles: string[] = [];
  for (const m of page.matchAll(/<TaskStageSection\b[\s\S]*?title="([^"]+)"/g)) titles.push(m[1]!);
  h.eq([...titles].sort().join(','), ['结论', '过程', '证据', '收尾'].sort().join(','), '四段名恰为 结论/过程/证据/收尾');
  for (const banned of ['收口', '概览', '小结']) {
    h.ok(!titles.includes(banned), `段名不含「${banned}」（仅动作名可用"收口"）`);
  }

  // ── 3. 段容器复用唯一折叠头，不新增第二种 summary 样式类 ───────────────────
  h.ok(/import\s*\{[^}]*\bFoldHead\b[^}]*\}/.test(sectionSrc), 'TaskStageSection 引 FoldHead（唯一折叠头）');
  h.ok(sectionSrc.includes('FOLD_SUMMARY_CLASS'), 'TaskStageSection 的 <summary> 复用 FOLD_SUMMARY_CLASS 常量');
  h.ok(/summary className=\{FOLD_SUMMARY_CLASS\}/.test(sectionSrc), '<summary> 类名取自常量而非手写第二套');
  // 第二种折叠头的特征串（原生三角关闭 + 手绘样式）不得在段容器里另写一套
  h.ok(!/cursor-pointer select-none list-none/.test(sectionSrc), '段容器未手写第二种 summary 样式类');
  h.ok(page.includes("from '../components/task/TaskStageSection'"), '页面从 TaskStageSection 组件挂载段容器（非就地手写）');

  // ── 4. 默认展开态由状态机派生（不读历史） ────────────────────────────────
  // zx_20261208_4 S6「两档展开」：状态机默认态作为 fallback 传给 `stageOpenFor`（用户没选过档时
  //   原样返回 fallback ⇒ 行为与改造前逐字一致）。判据不动：仍钉「过程/证据段的默认态源自 stage*Open，
  //   收尾段 fallback 恒 false」，只是外层多了一层档位封装（`collapseMode` 为 null 时不改变结果）。
  h.ok(/defaultOpen=\{stageOpenFor\(collapseMode, 'stage-exec', stageProcessOpen\)\}/.test(page), '过程段默认态取 stageProcessOpen');
  h.ok(/defaultOpen=\{stageOpenFor\(collapseMode, 'stage-accept', stageEvidenceOpen\)\}/.test(page), '证据段默认态取 stageEvidenceOpen');
  // zx_20261208_4 S1：任务状态呈现收敛为 `statusView.flags`（唯一真源）——`isRunningNow = isExecuting || isRunning`。
  h.ok(/const stageProcessOpen = statusView\.flags\.isRunningNow;/.test(page), '执行中 ⇒ 过程段展开');
  h.ok(/const stageEvidenceOpen = statusView\.flags\.isCompleted \|\| statusView\.flags\.isArchived \|\| \(statusView\.flags\.isPaused && !!acceptanceCheck/.test(page),
    '已收口/归档 ⇒ 证据段展开（B5 改钉：暂停且有验收账亦展开）');
  h.ok(/<TaskStageSection id="stage-close"[\s\S]*?defaultOpen=\{stageOpenFor\(collapseMode, 'stage-close', false\)\}/.test(page), '收尾段一律折叠');

  // ── 5. 四段锚点与导航一致（段 id 不重复） ─────────────────────────────────
  const ids = ['stage-conclusion', 'stage-exec', 'stage-accept', 'stage-close'];
  for (const id of ids) h.ok((page.match(new RegExp(`id="${id}"`, 'g')) ?? []).length === 1, `段锚点唯一：${id}`);
}
