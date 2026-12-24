/**
 * zx_20261202_7 受控回归 —— 「方案里程碑 → 实施任务」。
 *
 * 覆盖两组（对应方案 §4）：
 *   A 纯函数：`extractMilestoneBrief` 从 `### Sx` / 表行抽标题、章节、验收；缺号不猜；
 *     `buildPlanMilestoneBrief` 生成以里程碑号开头的标题/描述/验收；兜底不编标题。
 *   B 接线：`admin.ipc` 的 `plan:milestoneBrief` 真读 doc；`useMilestoneBoard` 走既有
 *     `tasks.create` + `plan:milestoneSet(doing, implementedByTaskId)`；方案板行有
 *     「新建实施任务」按钮且页面传入 action。
 *
 * 纪律：直引生产真实现；断言文案不含失败字形；不新增 build 钉字面量；`checkBuildPins(ok)` 不传 distDir。
 */
import fs from 'node:fs';
import path from 'node:path';
import { checkBuildPins } from './lib/rr-pins.js';
import {
  extractMilestoneBrief,
  buildPlanMilestoneBrief,
  buildPlanMilestoneFallback,
  MILESTONE_SECTION_MAX_CHARS,
} from '../apps/worker-ant-desktop/src/main/core/plan-milestone-brief.js';

import { installTaskDetailSourceRedirect } from './lib/task-detail-src.js';
installTaskDetailSourceRedirect();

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

const SAMPLE = [
  '# 方案',
  '',
  '## 5 分批实施',
  '',
  '### S0 前置缺陷修复与口径修正（对应上游 issues S0）',
  '',
  '| 项 | 改动要点 |',
  '| --- | --- |',
  '| P1 | 机构可提现双重扣减 |',
  '| P12 | 机构流水 income 剔除 COMMISSION（`FundFlowQueryService`） |',
  '',
  '**S0 验收判据**',
  '',
  '- P1 回归：提现成功后 available 不为负。',
  '- P2 回归：四个出参均返回原因文本。',
  '- P12 回归：pay 100 + commission 8 ⇒ income=100。',
  '',
  '### S1 基线固证',
  '',
  '这是 S1 的章节，不应被 S0 抓到。',
].join('\n');

function groupPure(): void {
  const s0 = extractMilestoneBrief(SAMPLE, 'S0');
  ok(!!s0, 'A1 S0 heading 命中');
  ok(s0!.title.includes('前置缺陷修复与口径修正'), 'A2 标题取 heading 文本', s0!.title);
  ok(s0!.section.includes('P12') && s0!.section.includes('FundFlowQueryService'), 'A3 章节含 §5 S0 表与证据');
  ok(s0!.acceptance.includes('P1 回归') && s0!.acceptance.includes('P12 回归'), 'A4 验收取 bullet', s0!.acceptance);
  ok(!s0!.section.includes('S1 的章节') && !s0!.acceptance.includes('S1 的章节'), 'A5 章节/验收在下一个 heading 前止住');

  const tableOnly = extractMilestoneBrief('| S2 | 手续费补齐 | 2026-12-09 ~ 2026-12-18 | 交付物 |', 'S2');
  ok(!!tableOnly, 'A6 无 heading 时表行兜底');
  eq(tableOnly!.title, '手续费补齐', 'A7 表行取名称');
  eq(tableOnly!.section, '', 'A8 表行无章节');

  eq(extractMilestoneBrief(SAMPLE, 'S9'), null, 'A9 文档里没有的里程碑返回 null（不猜）');
  eq(extractMilestoneBrief(SAMPLE, '   '), null, 'A10 空里程碑号返回 null');

  const brief = buildPlanMilestoneBrief({
    planTitle: '怡寿里财务优化方案',
    milestone: 'S0',
    markdown: SAMPLE,
    docPath: '/repo/plans/finance-optimization-plan.md',
    relDocPath: 'plans/finance-optimization-plan.md',
  });
  ok(!!brief, 'A11 简报构造成功');
  ok(brief!.title.startsWith('S0 '), 'A12 任务标题以里程碑号开头', brief!.title);
  ok(brief!.planTitle === '怡寿里财务优化方案' && !brief!.description.includes('怡寿里财务优化方案') && brief!.description.includes('按所属方案任务的 S0 实施') && brief!.description.includes('plans/finance-optimization-plan.md'), 'A13 方案名不进描述正文（只留 planTitle），描述含所属方案任务与文档相对路径');
  // zx_20261212_2 B5（F3）：章节号不再写死 §5——不同方案的里程碑章节不同。
  //   重定向为更强形状：描述含「文档相对路径（S0）」且**不含**错误的 §5 锚点。
  ok(brief!.description.includes('plans/finance-optimization-plan.md（S0）')
    && !brief!.description.includes('§5 S0') && brief!.description.includes('P12'),
    'A14 描述含文档路径与里程碑号、不写死 §5、章节正文仍在');
  ok(brief!.acceptance.includes('P12 回归'), 'A15 验收随简报带出');

  const fb = buildPlanMilestoneFallback('怡寿里财务优化方案', 'S9', 'plans/x.md');
  eq(fb.title, 'S9 实施', 'A16 兜底标题只带里程碑号，不编名称');
  ok(fb.description.includes('请先读该方案任务的方案文档') && fb.description.includes('plans/x.md'), 'A17 兜底描述指向文档');
  eq(fb.acceptance, '', 'A18 兜底不编验收');

  const long = buildPlanMilestoneBrief({
    planTitle: 'P',
    milestone: 'S0',
    markdown: `### S0 X\n${'x'.repeat(MILESTONE_SECTION_MAX_CHARS + 500)}`,
    docPath: '/d.md',
  });
  ok(!!long && long.description.length < MILESTONE_SECTION_MAX_CHARS + 500, 'A19 章节有界（不把整份方案塞进描述）', `${long?.description.length ?? 0} chars`);

  // 名称优先取排期表短名（heading 常带括号限定）；章节仍从 heading 取。
  const withTable = '### S0 前置缺陷修复与口径修正（对应上游 issues S0）\n\n正文\n\n| S0 | 前置缺陷修复与口径修正 | 2026-12-03 |';
  const t0 = extractMilestoneBrief(withTable, 'S0');
  eq(t0!.title, '前置缺陷修复与口径修正', 'A20 表行短名优先于 heading 括号名');
  ok(t0!.section.includes('正文'), 'A21 章节仍从 heading 取（不是表行）');
}

function groupWiring(): void {
  const root = path.join(__dirname, '..');
  const read = (p: string): string => fs.readFileSync(path.join(root, p), 'utf-8');
  const admin = read('apps/worker-ant-desktop/src/main/ipc/admin.ipc.ts');
  ok(admin.includes("ipcMain.handle('plan:milestoneBrief'"), 'B1 主进程注册 plan:milestoneBrief');
  // zx_20261207_5 S1：建单简报须读「自有+后代」方案文档（方案终稿常在子任务名下）；钉更强的新形状。
  ok(/buildPlanMilestoneBrief\(/.test(admin) && /resolvePlanDocRows\(db, planTaskId, \{ includeDescendants: true \}\)/.test(admin), 'B2 真读方案 doc（自有+后代）并抽简报');
  ok(/buildPlanMilestoneFallback\(/.test(admin), 'B3 抽不到时走兜底（不编标题）');

  const hook = read('apps/worker-ant-desktop/renderer/src/hooks/useMilestoneBoard.ts');
  // A_20261205_5 A：简报类型新增 dependsOn（一键建单继承依赖）；钉更强形状，不退回旧类型。
  ok(/invoke<\{[^}]*title: string;[^}]*description: string;[^}]*acceptance\?: string;[^}]*dependsOn\?: string\[\][^}]*\}>\('plan:milestoneBrief'/.test(hook), 'B4 hook 调简报 IPC（含 dependsOn）');
  ok(/tasks\.create\(/.test(hook) && /newClientRequestId\(\)/.test(hook), 'B5 创建走既有 task:create（幂等键）');
  // zx_20261208_6 S2-4：建单只登 pending，实际开跑由 exec-claim 置 doing——钉新真源，不退回"建单即进行中"。
  ok(/status: 'pending', implementedByTaskId: newId/.test(hook)
    && /status: 'pending', implemented_by_task_id: r\.id/.test(hook), 'B6 创建后置 pending + 绑定实施任务（开跑由 exec-claim 置 doing）');
  ok(/createImplTask: \(m: string\) => Promise<boolean>/.test(hook), 'B7 hook 暴露 createImplTask');

  const component = read('apps/worker-ant-desktop/renderer/src/components/task/TaskMilestones.tsx');
  ok(component.includes('新建实施任务'), 'B8 方案板行有「新建实施任务」');
  ok(/createImplTask\(x\.milestone\)/.test(component), 'B9 按钮真调 hook 动作');

  const page = read('apps/worker-ant-desktop/renderer/src/pages/TaskDetailPage.tsx');
  // zx_20261206_1 S18：动作对象中间插入了批量入口/进度；按「首尾仍在 + startAll 在册」的新形状断言。
  // zx_20261209_2 F6：回执语气（createMsgTone）也须接线——否则“0 建出”的 warn 横幅退化成折叠区小灰字。
  ok(/actions=\{\{\s*setMilestone,\s*bindLanding,\s*createImplTask,[^}]*createMsg[^}]*createMsgTone[^}]*\}\}/.test(page)
    && page.includes('startAllImplTasks'), 'B10 页面把动作、建单回执（含语气）与批量入口一起传进方案板组件');
}

function main(): void {
  console.log('\n=== zx_20261202_7 纯函数：里程碑简报 ===');
  groupPure();
  console.log('\n=== zx_20261202_7 接线：IPC / hook / 按钮 ===');
  groupWiring();
  checkBuildPins((cond, label, detail) => ok(cond, label, detail));
  console.log(`\n结果：${pass} 通过 / ${fail} 失败`);
  if (fail > 0) process.exit(1);
}

main();
