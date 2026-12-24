/**
 * zx_20261220_1 S6 受控复跑 —— 任务详情首屏合并与详情区收口（renderer）。
 *
 * 判据：
 *   C 首屏合并：TaskHeadlineCard / TaskToolsFold 各恰一处；旧三卡不再页面挂载；完成态 onlyKeys 只留 what/where；
 *     动作/预算/模型/证据/四段/锚点全保留；行数不高于基线 2768、useState ≤110（zx_20261222_2 S1 加 liveWaste 一枚，棘轮 109 → 110）；
 *   R 渲染：running/paused/failed/completed 四态 SSR：状态标签恰 1 次，进度/预算水位/模型/暂停原因/失败原因
 *     各 1 次，无「暂停因由」，动作按钮带 data-task-headline-action，字段行数 ≤7；onlyKeys 过滤生效；
 *   T 详情区收口：TaskConversationCard 超 3000 字转「展开全文」details（不丢内容）；TaskLogs 最近 3 步仅执行中；
 *   K 静态：组件只用 main 投影类型/词表、无裸十六进制色、无第二套状态词。
 * 纪律：断言文案不含失败字形；不依赖真实墙钟；零网络。
 */
import fs from 'node:fs';
import path from 'node:path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { TaskHeadlineCard } from '../apps/worker-ant-desktop/renderer/src/components/task/TaskHeadlineCard.js';
import { TaskToolsFold } from '../apps/worker-ant-desktop/renderer/src/components/task/TaskToolsFold.js';
import { buildTaskHeadline, type TaskHeadlineInput } from '../apps/worker-ant-desktop/src/main/core/task-headline.js';
import type { FirstScreenAnswer } from '../apps/worker-ant-desktop/src/main/core/task-first-screen.js';

import { installTaskDetailSourceRedirect } from './lib/task-detail-src.js';
installTaskDetailSourceRedirect();

(globalThis as unknown as { React?: typeof React }).React ??= React;

let pass = 0;
let fail = 0;
function ok(cond: boolean, label: string, detail?: string): void {
  if (cond) { pass++; console.log(`  PASS ${label}${detail ? ` — ${detail}` : ''}`); }
  else { fail++; console.error(`  FAIL ${label}${detail ? ` — ${detail}` : ''}`); }
}
function eq<T>(got: T, want: T, label: string): void {
  ok(got === want, label, `got=${JSON.stringify(got)} want=${JSON.stringify(want)}`);
}

const root = path.join(__dirname, '..');
const read = (rel: string): string => fs.readFileSync(path.join(root, rel), 'utf-8');
const stripComments = (src: string): string => src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/[^\n]*/g, '$1');
const countOcc = (s: string, needle: string): number => s.split(needle).length - 1;

const fsBase = (over: Partial<FirstScreenAnswer> = {}): FirstScreenAnswer => ({
  what: { text: '修复登录超时', evidence: '任务描述' },
  where: { text: '进行中' },
  needYou: { text: '不需要你动手，正在跑', tone: 'calm' },
  spend: { elapsedMs: null, tokens: null, elapsedText: null, costText: null },
  yield: { deliverables: null, filesChanged: null, deliverablesText: null, filesChangedText: null },
  unknown: [],
  ...over,
});
const input = (status: string, over: Partial<TaskHeadlineInput> = {}): TaskHeadlineInput => ({
  status, firstScreen: fsBase(), goalInfo: { goal: '自动刷新登录' }, depInfo: { total: 0, state: 'met', remaining: 0 },
  effBudgetTok: 100000, taskEstimate: { basedOn: 3, tokens: 50000, steps: 30 }, liveStatus: { step: 4 },
  stepsLedger: { used: 10, estimate: 30 }, familyChildren: [], injectionSummary: [], curRatio: 0.35,
  pause: null, completionQuality: null, completionEngine: null, delivs: [], failureReason: null,
  modelText: 'deepseek/v4', efficiency: null, archiveReason: null, conclusion: null,
  nextAction: { key: 'x', tone: 'calm', headline: '正在执行', action: { label: '查看', id: 'open_task' as never } },
  ...over,
});

function main(): void {
  const PAGE = 'apps/worker-ant-desktop/renderer/src/pages/TaskDetailPage.tsx';
  const rawPage = read(PAGE);
  const page = stripComments(rawPage);
  const headSrc = read('apps/worker-ant-desktop/renderer/src/components/task/TaskHeadlineCard.tsx');
  const toolsSrc = read('apps/worker-ant-desktop/renderer/src/components/task/TaskToolsFold.tsx');
  const convSrc = read('apps/worker-ant-desktop/renderer/src/components/task/TaskConversationCard.tsx');
  const logsSrc = read('apps/worker-ant-desktop/renderer/src/components/task/TaskLogs.tsx');

  console.log('\n【C】页面接线与去重');
  {
    eq(countOcc(page, '<TaskHeadlineCard'), 1, 'C-1 TaskHeadlineCard 恰挂载一处');
    eq(countOcc(page, '<TaskToolsFold'), 1, 'C-2 TaskToolsFold 恰挂载一处');
    ok(!/<StateCoreInfo\b/.test(page) && !/<StateMatrixCard\b/.test(page) && !/<FirstScreenBar\b/.test(page), 'C-3 页面不再挂载旧三卡（反证重复卡回归）');
    ok(page.includes("onlyKeys={statusView.flags.isCompleted ? ['what', 'where'] : undefined}"), 'C-4 completed 首屏卡只留 what/where（摘要归结论段）');
    ok(page.includes('onAction={handleCoreAction}'), 'C-5 首屏卡动作仍转调既有 handleCoreAction');
    ok(page.includes('badgeLabel={statusView.label}') && page.includes('badgeToneClass={statusView.tone}'), 'C-6 徽标词/色取状态唯一真源');
    ok(page.includes('handleSaveContext') && page.includes('handleArchetypeOverride') && page.includes('recorded={modelSelection}'), 'C-7 预算/形态/模型写口全部保留');
    ok(page.includes('<TaskModelOverrideCard taskId={task.id} recorded={modelSelection} />') && page.includes('<TaskBudgetSeat'), 'C-8 模型卡与预算席位仍真实渲染（折叠内）');
    ok(page.includes('<ModelDowngradeBadge view={modelDowngrade} />'), 'C-9 降档徽标仍挂载');
    ok(countOcc(headSrc, 'data-task-headline-badge') === 1 && !page.includes('data-first-screen-badge="status"'), 'C-10 状态徽标全页唯一（卡片恰一处、结论头不再重复）');
    const stageIdx = page.indexOf('id="stage-conclusion"');
    const digestIdx = page.indexOf('<TaskCompletionDigest');
    ok(stageIdx > 0 && digestIdx > stageIdx, 'C-11 完成摘要位于结论段内');
    ok(page.includes('<TaskLogs stepStream={stepStream} executingNow={executingNow} />'), 'C-12 TaskLogs 传 executingNow（最近步骤外露）');
    ok((page.match(/<TaskStageSection /g) ?? []).length === 4, 'C-13 四段结构保持');
    for (const anchor of ['stage-budget', 'stage-milestones', 'stage-artifacts']) ok(page.includes(`id="${anchor}"`), `C-14 锚点保留 #${anchor}`);
    ok(page.includes('handleTaskNextAction') && page.includes('data-task-action="primary"') && page.includes('data-task-action-secondary') && page.includes('data-task-action-danger'), 'C-15 下一步与三组动作条保留');
    const lines = rawPage.split('\n').length - 1;
    ok(lines <= 2768, 'C-16 页面行数不高于基线 2768（旧棘轮 2777 只降不升）', `实测 ${lines}`);
    // zx_20261222_2 S1 改钉（棘轮 +1，仍是硬上限）：任务详情面新增「进行中浪费」状态 `liveWaste`
    //   （拒绝快照随既有 task.execution_signal=denial_waste 带出，方案 §S1 设计 3 的落点）⇒ 基线 109 → 110。
    const usCount = rawPage.split('\n').filter((l) => l.includes('useState')).length;
    ok(usCount <= 110, 'C-17 useState 不高于 110', `count=${usCount}`);
  }

  console.log('\n【R】TaskHeadlineCard 四态渲染');
  {
    let clicked = '';
    const render = (status: string, over: Partial<TaskHeadlineInput> = {}, onlyKeys?: ('what' | 'where')[]) => {
      const view = buildTaskHeadline(input(status, over))!;
      const html = renderToStaticMarkup(React.createElement(TaskHeadlineCard, {
        view, badgeLabel: status === 'completed' ? '标签-完成态' : status === 'paused' ? '标签-暂停态' : status === 'failed' ? '标签-失败态' : '标签-运行态',
        badgeToneClass: 'tone-x', execChip: '本机执行', ledgerChip: '账：真实累计',
        ...(onlyKeys ? { onlyKeys } : {}),
        onAction: (id: string) => { clicked = id; },
      }));
      return { html, view };
    };
    {
      const { html, view } = render('executing', { injectionSummary: [{ source: 'memory', tokens: 200 }] });
      eq(countOcc(html, '标签-运行态'), 1, 'R-1 running 状态标签恰 1 次');
      eq(countOcc(html, 'data-task-headline-field='), view.fields.length, 'R-2 渲染字段行数=投影字段数（≤7）');
      ok(view.fields.length <= 7 && countOcc(html, '进度') === 1 && countOcc(html, '注入与预算水位') === 1 && countOcc(html, '模型') === 1, 'R-3 进度/注入与预算水位/模型各一处');
      ok(html.includes('data-task-headline-action="adjustBudget"') && html.includes('调预算 →'), 'R-4 动作按钮带锚点与词表');
      ok(headSrc.includes('onAction(f.action!.id)'), 'R-5 动作点击回交页面 onAction（非组件自造副作用）');
      ok(!html.includes('预算水位 35% 预算水位'), 'R-6 无重复拼接');
    }
    {
      const { html } = render('paused', {
        firstScreen: fsBase({ needYou: { text: '被卡住：质量分低于闸值', tone: 'warn' } }),
        pause: { code: 'quality_below_bar', note: '请核验', awaitingInput: false, autoResume: null },
      });
      eq(countOcc(html, '暂停原因'), 1, 'R-7 paused 暂停原因恰 1 次');
      ok(!html.includes('暂停因由'), 'R-8 不出现旧词「暂停因由」');
      ok(html.includes('data-task-headline-action="resume"'), 'R-9 暂停态动作=恢复');
      eq(countOcc(html, '标签-暂停态'), 1, 'R-10 paused 状态标签恰 1 次');
    }
    {
      const { html } = render('failed', { failureReason: 'timeout', firstScreen: fsBase({ needYou: { text: '被卡住：失败', tone: 'warn' } }) });
      eq(countOcc(html, '失败原因'), 1, 'R-11 failed 失败原因恰 1 次');
      eq(countOcc(html, '标签-失败态'), 1, 'R-12 failed 状态标签恰 1 次');
    }
    {
      const { html, view } = render('completed', {
        completionQuality: { score: 95, via: 'finalize_task', goal_achieved: true },
        completionEngine: { score: 80, via: 'engine_recompute' },
        delivs: [{ name: 'pr.diff', is_primary: 1, acceptance_verified: 1 }],
        efficiency: { stepsUsed: 50, ratio: 1.2 },
        conclusion: '完成',
        firstScreen: fsBase({ where: { text: '已完成' }, needYou: { text: '不需要你动手，已经完成', tone: 'calm' } }),
      });
      eq(countOcc(html, '标签-完成态'), 1, 'R-13 completed 状态标签恰 1 次');
      ok(view.fields.length === 7 && html.includes('data-task-headline-field="quality"'), 'R-14 completed 全字段 7 行');
      const compact = render('completed', { completionQuality: { score: 95, via: 'finalize_task' }, conclusion: '完成' }, ['what', 'where']);
      ok(countOcc(compact.html, 'data-task-headline-field=') === 2 && !compact.html.includes('data-task-headline-field="quality"'), 'R-15 onlyKeys 过滤生效（页面 completed 只留 what/where）');
    }
    ok(headSrc.includes("f.tone === 'act' ? 'text-accent' : f.tone === 'warn' ? 'text-warn' : 'text-ink'"), 'R-16 needYou 是唯一按语气着色处');
    ok(!/#[0-9a-fA-F]{3,8}\b/.test(headSrc) && !/#[0-9a-fA-F]{3,8}\b/.test(toolsSrc), 'R-17 组件无裸十六进制色');
    ok(headSrc.includes("from '../../../../src/main/core/task-headline.js'") && !headSrc.includes('state-matrix'), 'R-18 卡片只消费单一投影（不引旧两套状态表）');
  }

  console.log('\n【T】运行参数折叠与详情区收口');
  {
    const html = renderToStaticMarkup(React.createElement(TaskToolsFold, {
      tools: { modelText: 'deepseek/v4', budgetText: '上限 100000 token', waterText: '水位 35%' },
      downgradeBadge: React.createElement('span', null, '降档提示'),
      children: React.createElement('div', null, '模型卡与预算'),
    }));
    ok(html.startsWith('<details') && !html.includes(' open='), 'T-1 运行参数折叠默认收起');
    ok(html.includes('data-task-tools') && html.includes('data-task-tools-model') && html.includes('深度') === false && html.includes('deepseek/v4'), 'T-2 摘要显示模型');
    ok(html.includes('data-task-tools-budget') && html.includes('上限 100000 token') && html.includes('data-task-tools-water') && html.includes('水位 35%'), 'T-3 摘要显示预算与水位');
    ok(html.includes('降档提示') && html.includes('模型卡与预算'), 'T-4 降档徽标与编辑子组件进折叠内容');

    ok(convSrc.includes('data-conv-expand') && convSrc.includes('展开全文') && convSrc.includes('c.content.length > 3000'), 'T-5 长对话消息转「展开全文」details');
    ok(convSrc.includes('{c.content}</p>') && !convSrc.includes("c.content?.slice(0,3000)"), 'T-6 展开显示全文不截断丢字');
    ok(logsSrc.includes('data-recent-steps') && logsSrc.includes('executingNow') && logsSrc.includes('stepStream.slice(-3)'), 'T-7 最近 3 步仅在执行中外露');
    ok(logsSrc.includes('executingNow ? stepStream.slice(-3) : []'), 'T-8 非执行期不显示最近步骤');
  }

  console.log(`\n[rr_zx_20261220_1_s6] ${pass} passed, ${fail} failed`);
  if (fail > 0) process.exit(1);
}

main();
