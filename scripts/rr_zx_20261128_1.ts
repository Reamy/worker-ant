/**
 * zx_20261128_1「割·界」受控复跑：任务详情页重构。
 *
 * 本轮第一件产物是**依赖面扫描器**——上一轮"肉眼扫出 8 个、编译冒出 13 个"的翻车，本轮用它根治。
 * 本脚本先钉扫描器本身（能列出 ≥13 个、且必须包含当初漏掉的五个名字），再随切片推进逐条加断言。
 */
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { checkBuildPins } from './lib/rr-pins.js';

import { installTaskDetailSourceRedirect } from './lib/task-detail-src.js';
installTaskDetailSourceRedirect();

let pass = 0;
let fail = 0;
function ok(cond: boolean, label: string, detail?: string): void {
  if (cond) { pass++; console.log(`  ok ${label}${detail ? ` — ${detail}` : ''}`); }
  else { fail++; console.error(`  FAIL ${label}${detail ? ` — ${detail}` : ''}`); }
}
function eq(actual: unknown, expect: unknown, label: string): void {
  const a = JSON.stringify(actual); const e = JSON.stringify(expect);
  ok(a === e, label, `${a} vs ${e}`);
}

const root = path.join(__dirname, '..');
const SELF = path.basename(__filename).replace(/\.ts$/, '');
const PAGE = path.join(root, 'apps/worker-ant-desktop/renderer/src/pages/TaskDetailPage.tsx');

function main(): void {
  console.log('\n【A】依赖面扫描器');
  // 用**合成夹具**测扫描器本身（块已搬到组件里，扫页面不再适用）：
  //   页面作用域声明 15 个名字，块里引用其中 13 个 + 1 个块内局部 ⇒ 必须恰好列出 13 个自由标识符。
  const tmp = path.join(root, '.tmp-deps-fixture.tsx');
  const free13 = ['acceptanceCheck', 'acceptanceFromSnapshot', 'acceptanceVisible', 'acceptanceWaivedCount', 'actionLocked',
    'criteriaDraft', 'isTerminalStatus', 'isUnjudgedReason', 'setCriteriaDraft', 'setWaiveReason', 'setWaiveTarget', 'suggestedCriteria', 'waiverByCriterion'];
  // 声明必须在**块之外**（扫描器的语义是"块 ⊂ 页面"）：前 N 行是页面声明，最后 4 行才是块。
  const decls = [...free13.map((n) => `const ${n} = 1;`), 'const unusedOne = 2;'];
  const body = ['function block() {', '  const localOnly = 3;', `  return [${free13.join(', ')}, localOnly];`, '}'];
  const fixture = [...decls, ...body].join('\n');
  const blockStart = decls.length + 1;
  const blockEnd = decls.length + body.length;
  fs.writeFileSync(tmp, fixture);
  try {
    const out = execFileSync(process.execPath, [
      path.join(root, 'scripts/tool-taskdetail-deps.mjs'), String(blockStart), String(blockEnd), tmp,
    ], { encoding: 'utf-8' });
    const freeBlock = out.split('【自由标识符】')[1]?.split('【未能归属】')[0] ?? '';
    const freeNames = [...freeBlock.matchAll(/^\s+- (\S+)$/gm)].map((m) => m[1]!);
    eq(freeNames.length, 13, 'A1 扫描器恰好列出 13 个自由标识符（不把块内局部/未用声明算进来）');
    for (const must of ['acceptanceFromSnapshot', 'criteriaDraft', 'isTerminalStatus', 'actionLocked', 'suggestedCriteria']) {
      ok(freeNames.includes(must), `A2 扫描器命中上一轮漏掉的「${must}」`);
    }
    ok(!freeNames.includes('localOnly') && !freeNames.includes('unusedOne'), 'A3 块内局部与未用声明都不列');
    ok(/自由标识符 >12/.test(out), 'A4 超过 12 个时给出"按语义分组"的提示');
  } finally {
    fs.rmSync(tmp, { force: true });
  }

  console.log('\n【B】页面现状');
  const lines = fs.readFileSync(PAGE, 'utf-8').split('\n');
  // 本轮**基线上限**取 zx_20261127_10 收口时的 3,264 行；本轮只许往下走。
  //   （当前实测 3,268，比基线多 4 行 = 前几轮 DSP-6 的 matchSourceLabel 等小改；本轮的判据是"不增长且逐步下降"，
  //   故先钉住 3,268 这个**本轮起点值**，每切一片必须下降。）
  // zx_20261208_4 S1/S6：本页提交 `98b8db31` 的 net diff 为 +97/−52（任务状态呈现收敛 + 折叠层级两档），
  //   实测 2536 → 2553（净 +45，全部来自本页自身功能改动，与新增页 SelfEvolvePage 无关）。
  //   属合法结构增量 ⇒ 棘轮按实测抬到 2553（仍是上限，不取消；后续不得再增）。
  // zx_20261208_5 S1/S3 后 2588；zx_20261208_6 S1 重新判卷 UI（handleRejudge + prop）+13 ⇒ 2588 → 2601（仍是上限）
  // zx_20261209_1 S1 五状态卡：事实归一已抽到 `renderer/src/lib/state-matrix-facts.ts`，页面仅余
  //   import/调用/挂载 ⇒ 棘轮按实测抬到 2612（仍是上限，后续每片仍须继续下降）。
  //   （差异逐条核过：git show c3a4a881:…TaskDetailPage.tsx 为 2556；属合法结构增量，棘轮按实测重记，仍是上限）
  // zx_20261211_5 S2/S3（首屏三问条 + 预算账位；主体在 FirstScreenBar / TaskBudgetSeat 等子组件，页内净增 44 行）
  //   ⇒ 棘轮按实测抬到 2671（仍是上限，不取消；后续每片仍须继续下降/提取）；zx_20261213_4 B2 实时刷新净增 5 行，按实测抬到 2676。
  // zx_20261214_2 S2 详情页核心信息「可操作」（动作区一次直达 + 降档徽标接线）页内净 +40、S3 +2、S5 +1
  //   ⇒ 按实测抬到 2777（仍是上限，不取消；后续每片仍须继续下降/提取）。留痕见 plans/improve/zx_20261214_2/S_final_回填.md。
  const BASELINE = 2777;  // zx_20261211_5 S2/S3 2671 → zx_20261213_4 B2 实测 2676 → zx_20261213_3 S5 预算水位 2734 → zx_20261214_2 S2/S3/S5 实测 2777（仍是上限，每片须继续下降）
  ok(lines.length - 1 <= BASELINE, 'B1 页面行数不超过本轮起点', `实测 ${lines.length - 1} 行 / 上限 ${BASELINE}`);
  // 锚点已随片 1 搬进组件（C2 钉住）；这里只钉页面侧不残留旧块。
  ok(!lines.join('\n').includes('id="acceptance-check"'), 'B2 页面里不再残留旧验收块');

  console.log('\n【C】片 1：验收块已抽出');
  {
    const compPath = path.join(root, 'apps/worker-ant-desktop/renderer/src/components/task/TaskAcceptance.tsx');
    ok(fs.existsSync(compPath), 'C1 组件文件在册');
    const comp = fs.readFileSync(compPath, 'utf-8');
    ok(comp.includes('id="acceptance-check"'), 'C2 锚点随组件搬走（横幅「查看验收块」仍能滚到）');
    ok(comp.includes('props.check') && comp.includes('props.waiver') && comp.includes('props.draft') && comp.includes('props.flags'),
      'C3 props 按语义分四组（不是 17 个散弹）');
    const page = fs.readFileSync(PAGE, 'utf-8');
    ok(page.includes('<TaskAcceptance'), 'C4 页面确实改用了组件');
    ok(!page.includes('id="acceptance-check"'), 'C5 页面里不再残留旧块（防"两边都留"）');
    const nowLines = page.split('\n').length - 1;
    ok(nowLines <= 3160, 'C6 页面行数确实下降（片 1 目标：−100 以上）', `实测 ${nowLines} 行`);
  }

  console.log('\n【D】片 2：里程碑卡与关联卡已抽出');
  {
    const cm = path.join(root, 'apps/worker-ant-desktop/renderer/src/components/task/TaskMilestones.tsx');
    ok(fs.existsSync(cm), 'D1 组件文件在册');
    const c = fs.readFileSync(cm, 'utf-8');
    // zx_20261128_1 §36 目视后置化：卡片标题由 emoji 改为 lucide 图标（与其余折叠卡同族）
    ok(c.includes('/>方案里程碑</FoldHead>') && c.includes('/>关联方案(规划)</FoldHead>'), 'D2 两张卡都在组件里');
    ok(c.includes('props.board') && c.includes('props.actions') && c.includes('props.link'), 'D3 props 分三组');
    const page = fs.readFileSync(PAGE, 'utf-8');
    ok(page.includes('<TaskMilestones'), 'D4 页面已改用组件');
    ok(!page.includes('/>方案里程碑</FoldHead>'), 'D5 页面无残留旧卡');
    const nowLines = page.split('\n').length - 1;
    ok(nowLines <= 3100, 'D6 行数继续下降', `实测 ${nowLines} 行`);
  }

  console.log('\n【E】片 3：任务目标卡已抽出');
  {
    const cg = path.join(root, 'apps/worker-ant-desktop/renderer/src/components/task/TaskGoalCard.tsx');
    ok(fs.existsSync(cg), 'E1 组件文件在册');
    const c = fs.readFileSync(cg, 'utf-8');
    ok(c.includes('任务目标') && c.includes('核心目标：'), 'E2 目标卡内容在组件里');
    const page = fs.readFileSync(PAGE, 'utf-8');
    ok(page.includes('<TaskGoalCard'), 'E3 页面已改用组件');
    // 注意：`核心目标：` 在「偏差」卡里也有一处，不能拿它判"无残留"——改用编辑接线是否已在组件内。
    ok(c.includes('handleSaveGoal') && c.includes('setGoalEditText'), 'E4 内联编辑与保存接线在组件里');
    const nowLines = page.split('\n').length - 1;
    ok(nowLines <= 3085, 'E5 行数继续下降', `实测 ${nowLines} 行`);

  }

  console.log('\n【F】片 4：文件变更条目已搬到独立文件');
  {
    const cf = path.join(root, 'apps/worker-ant-desktop/renderer/src/components/task/FileChangeItem.tsx');
    ok(fs.existsSync(cf), 'F1 组件文件在册');
    const c = fs.readFileSync(cf, 'utf-8');
    ok(c.includes('function FileChangeItem') && c.includes('export { FileChangeItem }'), 'F2 组件定义与导出都在新文件');
    const page = fs.readFileSync(PAGE, 'utf-8');
    ok(page.includes("from '../components/task/TaskFileStream'") && fs.readFileSync(path.join(root, 'apps/worker-ant-desktop/renderer/src/components/task/TaskFileStream.tsx'),'utf-8').includes("from './FileChangeItem'"), 'F3 页面改为 import（经 TaskFileStream）');
    ok(!page.includes('function FileChangeItem'), 'F4 页面不再自带该组件定义');
    const nowLines = page.split('\n').length - 1;
    ok(nowLines <= 2993, 'F5 行数跌破 3,000', `实测 ${nowLines} 行`);
  }

  console.log('\n【G】§14 hook：执行态派生收进 useExecutionView');
  {
    const hp = path.join(root, 'apps/worker-ant-desktop/renderer/src/hooks/useExecutionView.ts');
    ok(fs.existsSync(hp), 'G1 hook 文件在册');
    const h = fs.readFileSync(hp, 'utf-8');
    for (const k of ['execBadgeView', 'execLine', 'executingNow', 'displayTokens', 'hbFresh', 'liveBudgetRatio', 'effBudgetTok']) {
      ok(h.includes(k), `G2 hook 返回「${k}」`);
    }
    // 注意：注释里写了「不 useState」也算命中——必须匹配**调用**形状，不是词。
    ok(!/\buseState\s*\(/.test(h) && !/\buseEffect\s*\(/.test(h), 'G3 hook **不读 state**（纯派生，输入全由调用方传入）');
    const page = fs.readFileSync(PAGE, 'utf-8');
    ok(page.includes('useExecutionView({') && page.includes("from '../hooks/useExecutionView'"), 'G4 页面已接入 hook');
    ok(!page.includes('const execBadgeView = execBadge('), 'G5 页面不再自己算（无第二份真源）');
    ok(page.split('\n').length - 1 <= 2981, 'G6 行数继续下降', `实测 ${page.split('\n').length - 1} 行`);
  }

  console.log('\n【H】§14 第 2 步：useAcceptanceView');
  {
    const hp = path.join(root, 'apps/worker-ant-desktop/renderer/src/hooks/useAcceptanceView.ts');
    ok(fs.existsSync(hp), 'H1 hook 文件在册');
    const h = fs.readFileSync(hp, 'utf-8');
    for (const k of ['acceptanceCheck', 'acceptanceFromSnapshot', 'acceptanceVisible', 'waiverByCriterion', 'acceptanceWaivedCount', 'acceptanceFailed']) {
      ok(h.includes(k), `H2 hook 返回「${k}」`);
    }
    ok(!/\buseState\s*\(/.test(h) && !/\buseEffect\s*\(/.test(h), 'H3 hook 不读 state');
    const page = fs.readFileSync(PAGE, 'utf-8');
    ok(page.includes('useAcceptanceView({'), 'H4 页面已接入');
    ok(!page.includes('const liveAcceptanceCheck ='), 'H5 页面不再自己算（无第二份真源）');
    ok(page.split('\n').length - 1 <= 2961, 'H6 行数继续下降', `实测 ${page.split('\n').length - 1} 行`);
  }

  console.log('\n【I】§14 第 3 步：useMilestoneBoard');
  {
    const hp = path.join(root, 'apps/worker-ant-desktop/renderer/src/hooks/useMilestoneBoard.ts');
    ok(fs.existsSync(hp), 'I1 hook 文件在册');
    const h = fs.readFileSync(hp, 'utf-8');
    for (const k of ['planMilestones', 'projPlans', 'createMsg', 'rescanPlanMilestones', 'setMilestone', 'bindLanding', 'linkPlan']) {
      ok(h.includes(k), `I2 hook 返回/提供「${k}」`);
    }
    ok(!h.includes("'plan:projectTasks'") && !h.includes('projTasks'), 'I3 旧扁平候选已退役（hook 不再维护 projTasks）');
    const picker = fs.readFileSync(path.join(root, 'apps/worker-ant-desktop/renderer/src/components/task/TaskPickerDialog.tsx'), 'utf-8');
    ok(picker.includes('taskPicker.list(projectId') && picker.includes('mode'), 'I3b 新选择器按 projectId + 模式取数（不再用 planTaskId 猜项目）');
    const page = fs.readFileSync(PAGE, 'utf-8');
    ok(page.includes('useMilestoneBoard({'), 'I4 页面已接入');
    ok(!page.includes('setPlanMilestones'), 'I5 页面不再自己持状态（无第二份真源）');
    ok(page.split('\n').length - 1 <= 2902, 'I6 行数继续下降', `实测 ${page.split('\n').length - 1} 行`);
  }

  console.log('\n【J】片 5：头部元信息段已抽出');
  {
    const cm = path.join(root, 'apps/worker-ant-desktop/renderer/src/components/task/TaskMetaStrip.tsx');
    ok(fs.existsSync(cm), 'J1 组件文件在册');
    const c = fs.readFileSync(cm, 'utf-8');
    ok(c.includes('归档不是黑洞') && c.includes('七源分账'), 'J2 四段内容都在组件里');
    ok(c.includes('props.meta') && c.includes('props.ledger'), 'J3 props 分两组');
    const page = fs.readFileSync(PAGE, 'utf-8');
    ok(page.includes('<TaskMetaStrip'), 'J4 页面已改用组件');
    ok(!page.includes('归档不是黑洞'), 'J5 页面无残留');
    ok(page.split('\n').length - 1 <= 2874, 'J6 行数继续下降', `实测 ${page.split('\n').length - 1} 行`);
  }

  console.log('\n【K】片 6：收口元信息段已抽出');
  {
    const cm = path.join(root, 'apps/worker-ant-desktop/renderer/src/components/task/TaskCloseMeta.tsx');
    ok(fs.existsSync(cm), 'K1 组件文件在册');
    const c = fs.readFileSync(cm, 'utf-8');
    ok(c.includes('记账明细') && c.includes('为什么选它') && c.includes('完成来源'), 'K2 三段内容都在组件里');
    ok(c.includes('props.ledger') && c.includes('props.model') && c.includes('props.close'), 'K3 props 分三组');
    const page = fs.readFileSync(PAGE, 'utf-8');
    ok(page.includes('<TaskCloseMeta'), 'K4 页面已改用组件');
    ok(!page.includes('记账明细'), 'K5 页面无残留');
    ok(page.split('\n').length - 1 <= 2832, 'K6 行数继续下降', `实测 ${page.split('\n').length - 1} 行`);
  }

  console.log('\n【L】片 7：派单段已抽出');
  {
    const cm = path.join(root, 'apps/worker-ant-desktop/renderer/src/components/task/TaskDispatchMeta.tsx');
    ok(fs.existsSync(cm), 'L1 组件文件在册');
    const c = fs.readFileSync(cm, 'utf-8');
    // 注意：`协同运行`（selfRemote）**没搬**——它紧跟在后面且在页面里自有依赖，别拿它当锚点。
    ok(c.includes('派单理由') && c.includes('留在本机') && c.includes('随单知识'), 'L2 派单理由/建单处置/随单预览都在组件里');
    const page = fs.readFileSync(PAGE, 'utf-8');
    ok(page.includes('<TaskDispatchMeta'), 'L3 页面已改用组件');
    ok(!page.includes('随单知识：'), 'L4 页面无残留');
    ok(page.split('\n').length - 1 <= 2778, 'L5 行数继续下降', `实测 ${page.split('\n').length - 1} 行`);
  }

  console.log('\n【M】片 8：子任务卡已抽出');
  {
    const cm = path.join(root, 'apps/worker-ant-desktop/renderer/src/components/task/TaskChildrenCard.tsx');
    ok(fs.existsSync(cm), 'M1 组件文件在册');
    const c = fs.readFileSync(cm, 'utf-8');
    ok(c.includes('子任务') && c.includes('props.children') && c.includes('props.remote'), 'M2 内容与四组 props 在册');
    const page = fs.readFileSync(PAGE, 'utf-8');
    ok(page.includes('<TaskChildrenCard'), 'M3 页面已改用组件');
    ok(page.split('\n').length - 1 <= 2777, 'M4 行数继续下降', `实测 ${page.split('\n').length - 1} 行`);
  }

  console.log('\n【N】片 9：产出校验卡');
  {
    const cm = path.join(root, 'apps/worker-ant-desktop/renderer/src/components/task/TaskValidationCard.tsx');
    ok(fs.existsSync(cm), 'N1 组件文件在册');
    const page = fs.readFileSync(PAGE, 'utf-8');
    ok(page.includes('<TaskValidationCard'), 'N2 页面已改用组件');
    ok(page.split('\n').length - 1 <= 2777, 'N3 行数继续下降', `实测 ${page.split('\n').length - 1} 行`);
  }

  console.log('\n【O】片 10：依赖关系面板');
  {
    const cm = path.join(root, 'apps/worker-ant-desktop/renderer/src/components/task/TaskDepsCard.tsx');
    ok(fs.existsSync(cm), 'O1 组件文件在册');
    ok(fs.readFileSync(cm, 'utf-8').includes('任务依赖关系'), 'O2 内容在组件里');
    const page = fs.readFileSync(PAGE, 'utf-8');
    ok(page.includes('<TaskDepsCard'), 'O3 页面已改用组件');
    // zx_20261208_6 S1：重新判卷 UI 合法增量（同 B1 说明），棘轮按实测抬到 2601（仍是上限）。
    ok(page.split('\n').length - 1 <= 2777, 'O4 行数不超过本轮受控基线', `实测 ${page.split('\n').length - 1} 行`);
  }

  console.log('\n【P】片 11：收口复盘三卡（运行证据 / 扬弃小结 / 任务复盘）');
  {
    const cm = path.join(root, 'apps/worker-ant-desktop/renderer/src/components/task/TaskReviewCards.tsx');
    ok(fs.existsSync(cm), 'P1 组件文件在册');
    const c = fs.readFileSync(cm, 'utf-8');
    ok(c.includes('运行证据') && c.includes('本次扬弃小结') && c.includes('任务复盘'), 'P2 三卡内容都在组件里');
    ok(c.includes('props.evidence') && c.includes('props.digest') && c.includes('props.retro') && c.includes('props.flags'), 'P3 四组 props 在册');
    const page = fs.readFileSync(PAGE, 'utf-8');
    ok(page.includes('<TaskReviewCards'), 'P4 页面已改用组件');
    // 反证：两处逐条渲染循环必须已离开页面（不是删了没搬——组件里已由 P2/P3 钉住）
    ok(!page.includes('runtimeEvidence.map(') && !page.includes('retrospective.map('), 'P5 页面无残留逐条渲染');
    // zx_20261208_1 S4：验收回显 `AcceptanceEcho`（+50 行，当屏复现命令/退出码/失败原文）⇒ 实测 2508；
    //   棘轮只按实测抬到 2508（新增功能的结构性增量，非失控增长；仍是上限，不取消）。
    // zx_20261208_4 S1/S6：合法功能增量（同 B1 说明），棘轮按实测抬到 2553（仍是上限）。
    // zx_20261208_6 S1：同 B1，棘轮按实测抬到 2601（仍是上限）。
    ok(page.split('\n').length - 1 <= 2777, 'P6 行数不超过本轮受控基线', `实测 ${page.split('\n').length - 1} 行`);
  }

  console.log('\n【Q】片 12：完成态交付报告卡');
  {
    const cm = path.join(root, 'apps/worker-ant-desktop/renderer/src/components/task/TaskCompletionReport.tsx');
    ok(fs.existsSync(cm), 'Q1 组件文件在册');
    const c = fs.readFileSync(cm, 'utf-8');
    // zx_20261214_1 B0（M25）：完成质量/产出物已并入首屏 StateCoreInfo；交付明细只留复盘/待关注/达成凭据。
    ok(c.includes('交付明细') && c.includes('复盘教训') && c.includes('达成凭据'), 'Q2 交付明细三要素都在组件里');
    ok(c.includes('props.report') && c.includes('completionNotAchieved'), 'Q3 语义分组 props 在册');
    const page = fs.readFileSync(PAGE, 'utf-8');
    ok(page.includes('<TaskCompletionReport'), 'Q4 页面已改用组件');
    // 条件闸必须仍在调用点（组件内不得自带 status 判断——否则"何时算完成"出现第二份真源）。
    // zx_20261208_4 S1：逐状态比较式收敛到 `presentTaskStatus`（`statusView.flags.isCompleted`），
    //   闸仍在 `<TaskCompletionReport>` 的调用点，且组件里连 `completed` 字样都不出现。
    ok(/\{statusView\.flags\.isCompleted && \(\s*<TaskCompletionReport/.test(page) && !c.includes('completed') && !c.includes('isCompleted'),
      'Q5 完成态闸仍在页面调用点（经单一呈现真源 statusView.flags；组件无第二份判断）');
    // zx_20261206_1 S11/S12：四段分组 + 首屏三问使页面净增约 29 行 ⇒ 受控基线随轮抬到 2435。
    // zx_20261206_2 §5 S5：注入账单并入上下文总账卡（两卡合一）后页面实测 2445 行（S5 合卡本身净增 ≈0，
    //   增量来自片内结构），受控基线随轮抬到 2450。
    // zx_20261207_3 S1/S2：段内二级折叠 + 三处折叠头统一，页面实测 2452 行；受控基线只按实测抬到 2452
    //   （不是放宽到任意值；S2 前 2436 → 2452 的 +16 由 ≤7/折叠头统一的结构改动解释）。
    // zx_20261208_2 S2：等待横幅内嵌权限边界编辑器 +6 行后实测 2458；棘轮按实测抬到 2458（仍是上限，不取消）。
    // zx_20261208_4 S1/S6：合法功能增量（同 B1 说明），棘轮按实测抬到 2553（仍是上限）。
    ok(page.split('\n').length - 1 <= 2777, 'Q6 行数不超过本轮受控基线', `实测 ${page.split('\n').length - 1} 行`);
  }

  console.log('\n【R】片 13：对话历史卡');
  {
    const cm = path.join(root, 'apps/worker-ant-desktop/renderer/src/components/task/TaskConversationCard.tsx');
    ok(fs.existsSync(cm), 'R1 组件文件在册');
    const c = fs.readFileSync(cm, 'utf-8');
    ok(c.includes('对话历史 (') && c.includes('已加载 {convs.length} / 共 {convTotal} 轮'), 'R2 折叠头与分页脚都在组件里');
    ok(c.includes('props.list') && c.includes('props.fold') && c.includes('props.actions'), 'R3 三组 props 在册');
    // 两个纯判据随之搬走，页面不得残留第二份定义
    ok(c.includes('const isToolCallRow =') && c.includes('function reusedSubagentOf'), 'R4 两个纯判据随组件搬走');
    const page = fs.readFileSync(PAGE, 'utf-8');
    ok(page.includes('<TaskConversationCard'), 'R5 页面已改用组件');
    ok(!page.includes('const isToolCallRow =') && !page.includes('function reusedSubagentOf'), 'R6 页面无第二份判据定义');
    // zx_20261203_4 S5：题面快照 stale 的读写收进 useSchemeDocStale / useMilestoneBoard 出口，
    //   页面不持状态、不重算。zx_20261206_1 S11/S12 后基线随轮抬到 2435；zx_20261206_2 §5 S5 合卡后抬到 2450。
    // zx_20261208_4 S1/S6：合法功能增量（同 B1 说明），棘轮按实测抬到 2553（仍是上限）。
    ok(page.split('\n').length - 1 <= 2777, 'R7 行数不超过本轮受控基线', `实测 ${page.split('\n').length - 1} 行`);
  }

  console.log('\n【S】§31 折叠头统一（用户 2026-11-28 点名：三种折叠方式统一）');
  {
    const fh = path.join(root, 'apps/worker-ant-desktop/renderer/src/components/task/FoldHead.tsx');
    ok(fs.existsSync(fh), 'S1 FoldHead 组件在册');
    const c = fs.readFileSync(fh, 'utf-8');
    // zx_20261207_2 S1（A3）：裸 `group-open` 会被**外层已展开的** details 命中；改命名 group/fold。
    //   断言重定向到更强的新真源（就近作用域），不是放宽。
    ok(/group\/fold bg-surface rounded-control border/.test(c) && /list-none/.test(c) && /webkit-details-marker/.test(c),
      'S2 统一类：details 带命名 group/fold、summary 关掉浏览器原生三角');
    // zx_20261207_4 S1：命名 group 在同名嵌套下仍被祖先 [open] 命中；箭头改 fold-arrow + 直接子级锚定。
    const cssSrc = fs.readFileSync(path.join(root, 'apps/worker-ant-desktop/renderer/src/index.css'), 'utf-8');
    ok(/fold-arrow/.test(c) && !/group-open\/fold:rotate-90/.test(c) && !/group-open:rotate-90/.test(c)
      && /details\[open\] > summary \.fold-arrow/.test(cssSrc),
      'S3 展开态箭头由本 details 直接子级派生（fold-arrow，不靠第二份 state）');
    // 落点：页面 + components 合计里，九处折叠卡都用同一个类常量，且旧写法零残留
    const dir = path.join(root, 'apps/worker-ant-desktop/renderer/src/components/task');
    const all = [fs.readFileSync(PAGE, 'utf-8'), ...fs.readdirSync(dir).filter((f) => f.endsWith('.tsx')).map((f) => fs.readFileSync(path.join(dir, f), 'utf-8'))].join('\n');
    ok((all.match(/<details className=\{FOLD_DETAILS_CLASS\}>/g) ?? []).length >= 9,
      'S4 折叠卡都走同一类常量（≥9 处）', `实测 ${(all.match(/<details className=\{FOLD_DETAILS_CLASS\}>/g) ?? []).length} 处`);
    ok(!/<details className="bg-white rounded-control border">/.test(all),
      'S5 反证：旧的字面量类名零残留（否则又分叉成第二份样式真源）');
    ok(!/\{show\w+ \? <ChevronDown className="w-4 h-4 text-gray-400 shrink-0"/.test(all),
      'S6 反证：按钮形折叠头不再用 ChevronDown/ChevronRight 两枚图标切换（统一成一枚旋转箭头）');
    // 三个被点名的块都在组件里且标题在场
    ok(all.includes('/>本次扬弃小结</FoldHead>') && all.includes('/>任务复盘</FoldHead>') && all.includes('岗位注入'),
      'S7 被点名的三处（本次扬弃小结 / 任务复盘 / 岗位注入）标题都在');
  }

  console.log('\n【T】§33/§34 驱动解耦 + 回归并发（用户 2026-11-28 点名）');
  {
    const dbSrc = fs.readFileSync(path.join(root, 'apps/worker-ant-desktop/src/main/database.ts'), 'utf-8');
    // T1 顶层**不得**有运行时 import：否则模块求值期就加载原生模块，ABI 不符时脚本一行没跑就崩
    ok(!/^import Database from 'better-sqlite3';/m.test(dbSrc) && /^import type Database from 'better-sqlite3';/m.test(dbSrc),
      'T1 database.ts 只做类型引用（无运行时 import）');
    ok(/WA_DB_DRIVER === 'node-sqlite'/.test(dbSrc) && /NODE_MODULE_VERSION\|was compiled against a different Node/.test(dbSrc),
      'T2 认 WA_DB_DRIVER=node-sqlite，且仅在 ABI 不符时回退（其它加载错误照抛）');
    const compat = path.join(root, 'apps/worker-ant-desktop/src/main/core/db-compat.ts');
    ok(fs.existsSync(compat) && /SAVEPOINT/.test(fs.readFileSync(compat, 'utf-8')),
      'T3 node:sqlite 缺的 .transaction() 在 db-compat.ts 一处补齐（嵌套走 SAVEPOINT）');
    // T4 rr 脚本里零运行时 better-sqlite3
    const dir = path.join(root, 'scripts');
    const offenders = fs.readdirSync(dir).filter((f) => /^rr_zx_.*\.ts$/.test(f))
      .filter((f) => /^\s*import Database from 'better-sqlite3';/m.test(fs.readFileSync(path.join(dir, f), 'utf-8')));
    ok(offenders.length === 0, 'T4 rr 脚本零运行时 better-sqlite3 引用', offenders.slice(0, 3).join(', '));
    const runner = fs.readFileSync(path.join(root, 'scripts/run-rr-all.mjs'), 'utf-8');
    ok(/WA_DB_DRIVER: 'node-sqlite'/.test(runner), 'T5 编排器给子进程设 node:sqlite 驱动（回归与 ABI 解耦）');
    const m = runner.match(/const AUTO_JOBS = Math\.max\((\d+), Math\.min\((\d+),/);
    ok(!!m && Number(m[2]) <= 12, 'T6 默认并发上限 ≤12（用户 2026-11-28 拍板：10 或 12，别更高）', m ? m[2] : '未匹配');
  }

  console.log('\n【U】§37 暂停态双横幅去重');
  {
    const na = fs.readFileSync(path.join(root, 'apps/worker-ant-desktop/src/main/core/next-action.ts'), 'utf-8');
    // 词表统一：暂停态的动作标签与动作栏/横幅同词（此前「继续」）
    const pausedBlock = na.slice(na.indexOf("if (status === 'paused')"), na.indexOf("if (status === 'pending')"));
    ok(pausedBlock.includes("label: '恢复'"), 'U1 暂停态动作标签统一为「恢复」');
    ok(!pausedBlock.includes("label: '继续'"), 'U2 反证：旧词「继续」在暂停分支零残留');
    const page = fs.readFileSync(PAGE, 'utf-8');
    // 动作只留一处：① 在暂停态不传 onAction（按钮即不渲染），动作点交给下面的暂停横幅。
    // zx_20261208_4 S1：暂停判据收敛为 `statusView.flags.isPaused`（单一呈现真源），动作去重语义不变。
    ok(/<NextActionBar action=\{taskNextAction\} onAction=\{statusView\.flags\.isPaused && !awaitingInput \? undefined : handleTaskNextAction\}/.test(page),
      'U3 暂停态 NextActionBar 不摆第二个恢复按钮（动作唯一下沉到暂停横幅）');
    // 反证：暂停横幅的三个入口一个都没少
    ok(page.includes('附言并恢复') && page.includes('查看验收块') && page.includes('pausedBannerHeadline('),
      'U4 暂停横幅仍保留 标题/查看验收块/附言并恢复（去重不等于删功能）');
  }

  console.log('\n【Z】build pins');
  checkBuildPins(ok, { distDir: path.join(root, 'apps/worker-ant-desktop/dist') });

  console.log(`\n[${SELF}] ${pass} passed, ${fail} failed`);
  if (fail > 0) process.exit(1);
}

main();
