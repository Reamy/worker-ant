/**
 * zx_20261214_2 S2 受控复跑 —— 详情页核心信息「可操作」：动作直达 + 降档显著徽标。
 *
 * 判据（承方案 §S2 验收 · 与 S1 基线账本线一逐态实测同口径）：
 *   N-1 「下一步」可操作：任一态下 `[data-state-core-field="nextStep"] [data-action]` **真渲染**存在
 *       （用 react-dom/server 真渲染 `StateCoreInfo`，不是 grep 类名），且点击路由到**既有**动作
 *       （页面 `handleCoreAction` 转调既有 `handleResume` / 既有锚点 `#stage-budget|#stage-milestones|#stage-artifacts`）。
 *   M-1 降档徽标真渲染：`modelDowngradeView` 非 null ⇒ 首屏有 `data-model-downgrade`；
 *       返回 null（正常指定 / applied=true / requested===actual）⇒ **无**徽标（两侧标本，真函数 + 真渲染）。
 *   K-1 不新增第二份账：`STATE_CORE_INFO` 六键与值（key/label，不含 action 字段）不变；
 *       `buildStateCoreInfo` 派生口径不变（列哪几项 / 文本 / 是否已知三条）。
 *   D-1 默认展开段 ≤2（穷举 11 状态）；B-1 `TITLE_ROW_BADGES` 长度 ≤6；
 *   C-1 `grep -c "useState" TaskDetailPage.tsx` 不高于基线 110（S1 基线 109 → zx_20261222_2 S1 加 liveWaste 一枚后 110）。
 *
 * 纪律：断言 label 不含失败字形「✗」（run-rr-all 以「✗」计失败记号）。
 */
import fs from 'node:fs';
import path from 'node:path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { stripKeepingLines } from './lib/rr-pins.js';
import { stageOpenFor } from '../apps/worker-ant-desktop/renderer/src/lib/collapse-mode.js';
import { presentTaskStatus, ALL_TASK_STATUS } from '../apps/worker-ant-desktop/renderer/src/lib/task-status-presentation.js';
import {
  STATE_CORE_INFO,
  buildStateCoreInfo,
  nextStepActionFor,
  type CoreInfoFacts,
} from '../apps/worker-ant-desktop/renderer/src/lib/state-core-info.js';
import { StateCoreInfo } from '../apps/worker-ant-desktop/renderer/src/components/task/StateCoreInfo.js';
import { ModelDowngradeBadge } from '../apps/worker-ant-desktop/renderer/src/components/task/ModelDowngradeBadge.js';
import { modelDowngradeView, type ModelSelection } from '../apps/worker-ant-desktop/src/main/core/model-selection.js';

import { installTaskDetailSourceRedirect } from './lib/task-detail-src.js';
installTaskDetailSourceRedirect();

/**
 * tsx（esbuild）在仓库根无 tsconfig.json 时按 **classic** JSX 编译 .tsx，被渲染的 renderer 组件
 * （`StateCoreInfo` / `ModelDowngradeBadge`）里 JSX 会引用裸 `React`（既有 `gen-first-screen-fixture.tsx`
 * 也栽在这行）。这里把 React 挂到 globalThis，等价于 classic runtime 的注入：**不改组件、不新增全局 tsconfig**，
 * 让「真渲染组件」这条断言在 tsx 下成立。
 */
(globalThis as unknown as { React?: typeof React }).React ??= React;

let pass = 0;
let fail = 0;
function ok(cond: boolean, label: string, detail?: string): void {
  if (cond) { pass++; console.log(`  PASS ${label}${detail ? ` — ${detail}` : ''}`); }
  else { fail++; console.error(`  FAIL ${label}${detail ? ` — ${detail}` : ''}`); }
}

const root = path.join(__dirname, '..');
const PG = 'apps/worker-ant-desktop/renderer/src/pages/TaskDetailPage.tsx';
const SCI = 'apps/worker-ant-desktop/renderer/src/components/task/StateCoreInfo.tsx';
const MDB = 'apps/worker-ant-desktop/renderer/src/components/task/ModelDowngradeBadge.tsx';
const read = (rel: string): string => fs.readFileSync(path.join(root, rel), 'utf-8');
const strip = (rel: string): string => stripKeepingLines(read(rel)).join('\n');

/** 取 `data-state-core-field="<key>"` 那一行在渲染产物里的片段（到下一个字段行为止）。 */
function fieldSlice(html: string, key: string): string {
  const start = html.indexOf(`data-state-core-field="${key}"`);
  if (start < 0) return '';
  const next = html.indexOf('data-state-core-field="', start + 1);
  return next < 0 ? html.slice(start) : html.slice(start, next);
}

/** 造一份「六态都能填上」的事实样本（值已是可读文本）。 */
const FACTS: CoreInfoFacts = {
  nextStep: '继续执行第 3 步',
  model: '模型：deepseek-v4-flash · 深寻',
  steps: '本轮 12 步',
  budgetWater: '已用 42%',
  pauseReason: '等待你确认',
  needYou: '回一句话即可',
  failureReason: '工具连续失败',
  conclusion: '已完成目标',
  deliverables: '3 件',
  quality: '★88 分（自评）',
  goal: '已达成',
  archiveReason: '用户归档',
};

/** 造一份选型样本（五要素齐、pinned 可指定）。 */
function sel(pinned: ModelSelection['pinned'], model = 'deepseek-v4-pro'): ModelSelection {
  return {
    strategySource: 'task',
    strategy: 'capability',
    model,
    endpoint: 'https://api.example.com/v1',
    capabilityMatch: 'chat',
    reason: 'x',
    modelId: 'm1',
    providerId: 'p1',
    providerName: '深寻',
    inputPricePer1k: 0.001,
    outputPricePer1k: 0.002,
    currency: 'CNY',
    pinned,
  };
}

function main(): void {
  const pg = strip(PG);
  const rawPg = read(PG);
  const sci = strip(SCI);
  const mdb = strip(MDB);

  // ── N-1 「下一步」可操作 ─────────────────────────────────────────────────
  console.log('\n【N-1】「下一步」项可操作（真渲染 + 路由到既有动作）');
  const html = renderToStaticMarkup(
    React.createElement(StateCoreInfo, {
      stateKey: 'running',
      facts: FACTS,
      statusLabel: '进行中',
      statusToneClass: 'bg-accent-soft text-accent',
      onCoreAction: () => {},
    }),
  );
  const nextSlice = fieldSlice(html, 'nextStep');
  ok(nextSlice.length > 0, 'N-1a 渲染产物含 data-state-core-field="nextStep" 行', `len=${nextSlice.length}`);
  ok(/data-action="[A-Za-z]+"/.test(nextSlice), 'N-1b 「下一步」行内含 data-action 动作标识（非纯文字）',
    (/data-action="([A-Za-z]+)"/.exec(nextSlice) || [])[1] ?? 'none');
  ok(/<button[^>]*data-action=/.test(nextSlice), 'N-1c 动作标识挂在可点按钮上');
  // 纯文字退化：不传 onCoreAction ⇒ 无 data-action，行为与改造前一致
  const htmlNoCb = renderToStaticMarkup(
    React.createElement(StateCoreInfo, { stateKey: 'running', facts: FACTS, statusLabel: '进行中', statusToneClass: '' }),
  );
  ok(!/data-action=/.test(htmlNoCb), 'N-1d 未接派发函数时不渲染入口（纯文字，不硬凑可点）');

  // 逐态动作映射（按态给对应入口，全部指向既有动作）
  const expectMap: Record<string, string | null> = {
    pending: 'openMilestones',
    running: 'adjustBudget',
    paused: 'resume',
    failed: 'resume',
    completed: null,
    archived: null,
  };
  const mapped = Object.entries(expectMap).map(([k, want]) => {
    const f = buildStateCoreInfo(k as never, FACTS).find((x) => x.key === 'nextStep');
    const got = f?.action?.id ?? (nextStepActionFor(k as never)?.id ?? null);
    return `${k}:${got}${got === want ? '' : `(want ${want})`}`;
  });
  ok(Object.entries(expectMap).every(([k, want]) => {
    const f = buildStateCoreInfo(k as never, FACTS).find((x) => x.key === 'nextStep');
    const got = f ? (f.action?.id ?? null) : null;
    return got === want;
  }), 'N-1e 逐态动作映射正确（pending/running/paused/failed；completed/archived 无该项）', mapped.join(' '));

  // 页面接线：动作名回交页面，页面转调**既有**函数
  ok(/onAction=\{handleCoreAction\}/.test(pg), 'N-1f 页面把 handleCoreAction 传给 TaskHeadlineCard（首屏动作直达）');
  ok(/function handleCoreAction\(action: CoreAction\)/.test(pg), 'N-1g 页面有 CoreAction 派发函数');
  ok(/async function handleResume\(taskId: string\)/.test(pg), 'N-1h 复用既有 handleResume（未新写恢复流程）');
  ok(/case 'resume': void handleResume\(task\.id\); break;/.test(pg), 'N-1i resume 转调既有 handleResume');
  for (const anchor of ['stage-budget', 'stage-milestones', 'stage-artifacts']) {
    ok(pg.includes(`jumpToStage('${anchor}')`), `N-1j 既有锚点直达：#${anchor}`);
    ok(pg.includes(`id="${anchor}"`), `N-1k 该锚点在页面真实存在：#${anchor}`);
  }
  ok(/function jumpToStage\(anchorId: string\): void \{[\s\S]{0,400}?scrollIntoView\(/.test(pg), 'N-1l 直达只滚不动（复用既有 scrollIntoView）');
  const coreActionBody = /function handleCoreAction\(action: CoreAction\): void \{([\s\S]*?)\n  \}/.exec(pg)?.[1] ?? '';
  ok(coreActionBody.length > 0 && !/tasks\.|useState|api\./.test(coreActionBody),
    'N-1m 派发体内无新增 IPC/状态/第二套动作（只转调既有函数）');

  // ── M-1 降档徽标真渲染 ──────────────────────────────────────────────────
  console.log('\n【M-1】降档徽标真渲染（同一判据两侧标本）');
  const applied: ModelSelection['pinned'] = { source: 'task', requested: 'deepseek-v4-pro', applied: true };
  ok(modelDowngradeView(sel(applied)) === null, 'M-1a 正常指定（applied=true）⇒ modelDowngradeView 返回 null');
  const dg = modelDowngradeView(sel({ source: 'task', requested: 'deepseek-v4-pro', applied: false }, 'deepseek-v4-flash'));
  ok(dg !== null && dg.label === '指定模型未采用', 'M-1b 确实指定且确实未采用 ⇒ 非 null 且 label 逐字「指定模型未采用」', dg?.label ?? 'null');
  ok(modelDowngradeView(sel({ source: 'task', requested: 'deepseek-v4-pro', applied: false }, 'deepseek-v4-pro')) === null,
    'M-1c applied=false 但 requested===actual ⇒ null（不把同名换成降档）');
  ok(modelDowngradeView(sel(null)) === null, 'M-1d 未指定（pinned=null）⇒ null');

  const dgHtml = renderToStaticMarkup(React.createElement(ModelDowngradeBadge, { view: dg }));
  const nullHtml = renderToStaticMarkup(React.createElement(ModelDowngradeBadge, { view: null }));
  ok(/data-model-downgrade=/.test(dgHtml), 'M-1e 非 null ⇒ 渲染产物含 data-model-downgrade 锚点');
  ok(dgHtml.includes('指定模型未采用') && dgHtml.includes('deepseek-v4-flash'), 'M-1f 徽标逐字显示 label 与「请求 → 实际」', dg ? `${dg.requested} → ${dg.actual}` : '');
  ok(nullHtml.trim() === '', 'M-1g 返回 null 时首屏**无**任何降档 DOM（防拿空对象冒充）', `len=${nullHtml.length}`);
  ok(/if \(!view\) return null;/.test(mdb), 'M-1h 组件本身也以「view 为 null」为唯一判据（不另立第二套判断）');

  // 页面接线：首屏（三问条之后、结论段之前）挂载，用的是同一个 modelDowngrade 视图
  const iBar = pg.indexOf('<TaskHeadlineCard');
  const iBadge = pg.indexOf('<ModelDowngradeBadge');
  const iConclusion = pg.indexOf('id="stage-conclusion"');
  ok(iBar > 0 && iBadge > 0 && iBadge > iBar && iBadge < iConclusion,
    'M-1i 降档徽标挂在首屏（TaskHeadlineCard 之后、结论段之前）', `bar=${iBar} badge=${iBadge} conclusion=${iConclusion}`);
  ok(/<ModelDowngradeBadge view=\{modelDowngrade\} \/>/.test(pg), 'M-1j 传入的就是 modelDowngradeView 的结果（同一判据，不另算）');
  ok(/const modelDowngrade = modelDowngradeView\(modelSelection\);/.test(pg), 'M-1k 页面仍以 modelDowngradeView 为唯一口径');
  // 零新增色：徽标只用既有 warn 档 token
  ok(/bg-warn-soft/.test(mdb) && /text-warn/.test(mdb) && /border-warn\/30/.test(mdb), 'M-1l 着色只用既有 warn 档 token');
  ok(!/#[0-9a-fA-F]{3,8}\b|rgba?\(/.test(mdb), 'M-1m 徽标零新增色（无十六进制/rgb 字面量）');

  // ── K-1 不新增第二份账 ──────────────────────────────────────────────────
  console.log('\n【K-1】不新增第二份账（六键与值、派生口径不变）');
  const SNAPSHOT: Record<string, Array<[string, string]>> = {
    pending: [['nextStep', '下一步'], ['budgetWater', '预算水位']],
    running: [['model', '模型'], ['steps', '步数'], ['budgetWater', '预算水位'], ['nextStep', '下一步']],
    paused: [['pauseReason', '暂停原因'], ['needYou', '要你做什么'], ['nextStep', '下一步']],
    failed: [['failureReason', '失败原因'], ['nextStep', '下一步']],
    completed: [['conclusion', '结论'], ['deliverables', '产出物'], ['quality', '完成质量'], ['goal', '目标达成']],
    archived: [['archiveReason', '归档原因'], ['deliverables', '产出物']],
  };
  const gotKeys = Object.keys(STATE_CORE_INFO).sort().join(',');
  ok(gotKeys === Object.keys(SNAPSHOT).sort().join(','), 'K-1a 六键集合不变', gotKeys);
  for (const [state, want] of Object.entries(SNAPSHOT)) {
    const items = STATE_CORE_INFO[state as keyof typeof STATE_CORE_INFO] as ReadonlyArray<{ key: string; label: string }>;
    const got = items.map((i) => `${i.key}:${i.label}`).join('|');
    ok(got === want.map(([k, l]) => `${k}:${l}`).join('|'), `K-1b ${state} 清单项与值逐字不变`, got);
    ok(items.every((i) => Object.keys(i).sort().join(',') === 'key,label'),
      `K-1c ${state} 清单项只含 key/label（动作元数据不写进常量表）`,
      items.map((i) => Object.keys(i).join('+')).join(' '));
  }
  // 派生口径：列哪几项 / 文本 / 是否已知三条与改造前一致（action 是附加字段，不改变这三条）
  const withAll = buildStateCoreInfo('running', FACTS);
  const withNone = buildStateCoreInfo('running', {});
  ok(withAll.map((f) => f.key).join(',') === 'model,steps,budgetWater,nextStep', 'K-1d 派生清单仍是该态那几项',
    withAll.map((f) => f.key).join(','));
  ok(withAll.every((f) => f.known && FACTS[f.key] === f.text), 'K-1e 有值时 text 取既有真源原文');
  ok(withNone.every((f) => !f.known && f.text === '未采集'), 'K-1f 缺值时 text 恒为「未采集」、known=false');
  ok(withAll.every((f) => {
    const keys = Object.keys(f).sort().join(',');
    return keys === 'key,known,label,text' || keys === 'action,key,known,label,text';
  }), 'K-1g 字段集只多了 action 一项（无第二份口径字段）');
  ok(buildStateCoreInfo(null, FACTS).length === 0, 'K-1h 未知态 ⇒ 空清单（整卡不渲染）');
  ok(/buildStateCoreInfo\(stateKey, facts\)/.test(sci) && !/STATE_CORE_INFO/.test(sci),
    'K-1i 组件只认 buildStateCoreInfo 的答案（不直接读常量表、不另立第二份账）');

  // ── D-1 / B-1 / C-1 守序线不回归 ────────────────────────────────────────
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
  ok(badgeItems.length > 0 && badgeItems.length <= 6, 'B-1a TITLE_ROW_BADGES 清单长度 ≤6',
    `count=${badgeItems.length} [${badgeItems.join(',')}]`);

  // zx_20261222_2 S1 改钉（棘轮 +1，仍是硬上限）：任务详情面新增「进行中浪费」状态 `liveWaste`
  //   （拒绝快照随既有 task.execution_signal=denial_waste 带出，方案 §S1 设计 3 的落点）⇒ 基线 109 → 110。
  console.log('\n【C-1】复杂度不增（useState ≤ 基线 110）');
  const usCount = rawPg.split('\n').filter((l) => l.includes('useState')).length;
  ok(usCount <= 110, 'C-1a useState 行数不高于基线', `count=${usCount} baseline=110`);

  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail === 0 ? 0 : 1);
}

main();
