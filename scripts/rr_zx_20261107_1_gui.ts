/**
 * zx_20261107_1 B7「实·通·信」受控回归 —— 项目详情/任务详情（老子·无为 / 米勒 7±2 / 坛经·自性）。
 *
 * 静态检查五件事（零网络 / 零 electron / 零时钟）：
 *   A 项目详情：首屏卡 ≤6（两两同域收成默认折叠组），交付物计数 **UI 单源**；
 *   B 任务详情：token 不再在徽标行重印（执行总数只由 `TaskHeader` 报），三笔执行外记账移入「记账明细」；
 *   C 流式合批：事件写 ref 缓冲、~100ms 落展示态；step_finished/状态切换/卸载清缓冲与定时器；
 *   D 默认展开恰 3 段（任务目标 / 验收标准核对 / 子任务族验收），其余低频块默认折叠；
 *   E 构建钉：build 标识与脚本轮次同值（派生核对，不写死轮次字面量）。
 */
import fs from 'node:fs';
import path from 'node:path';
import { buildNotOlderThan, checkBuildPins, deriveBuildTag } from './lib/rr-pins.js';

import { installTaskDetailSourceRedirect } from './lib/task-detail-src.js';
installTaskDetailSourceRedirect();

const SELF_ROUND = /^rr_(zx_\d{8}(?:_\d+)?)/.exec(path.basename(__filename, '.ts'))?.[1] ?? '';
const ROOT = path.join(__dirname, '..');
const RENDERER = path.join(ROOT, 'apps/worker-ant-desktop/renderer/src');
const DESKTOP = path.join(ROOT, 'apps/worker-ant-desktop/src/main');

let pass = 0;
let fail = 0;
function ok(cond: boolean, label: string, detail?: string): void {
  if (cond) { pass++; console.log(`  PASS ${label}${detail ? ` — ${detail}` : ''}`); }
  else { fail++; console.error(`  FAIL ${label}${detail ? ` — ${detail}` : ''}`); }
}
const eq = (actual: unknown, expect: unknown, label: string) =>
  ok(JSON.stringify(actual) === JSON.stringify(expect), label, `${JSON.stringify(actual)} vs ${JSON.stringify(expect)}`);

const R = (rel: string) => fs.readFileSync(path.join(RENDERER, rel), 'utf-8');

function sectionA(): void {
  console.log('\n【A】项目详情：首屏卡 ≤6 + 计数 UI 单源');
  const src = R('pages/ProjectDetailPage.tsx');

  // A1 计数只派生一次
  eq((src.match(/const projectDeliverables = project\.deliverableStats;/g) ?? []).length, 1,
    'A1 交付物计数在页面只派生一处（`projectDeliverables`）');
  ok(!src.includes('project.deliverableStats?.total'),
    'A2 反证：统计卡不再越过派生变量直取 `project.deliverableStats?.total`');
  ok(!src.includes('deliverableSummary as Record<string, unknown>)?.total'),
    'A3 知识全景不再重印产出物总数（同一把尺只留统计卡一个落点）');
  ok(src.includes('Object.entries(projectDeliverables || {})'),
    'A4 知识全景的 byType 分项取自**同一个** `projectDeliverables`');
  // zx_20261112_2 B6：四张统计卡合并为首屏摘要 ⇒ 旧标签退场，产出物计数在摘要里**恰一处**。
  eq((src.match(/label:'产出物（项目合计）'/g) ?? []).length, 0,
    'A5 旧统计卡标签已退场（反证：不再与摘要并存）');
  eq((src.match(/projectDeliverables\?\.total/g) ?? []).length, 1,
    'A5b 产出物计数在首屏摘要里恰一处（仍走同一个派生变量）');
  ok((src.match(/主成果/g) ?? []).length <= 4 && src.includes('本任务（含子任务）'),
    'A6 关联页面的「本任务（含子任务）」分母说明仍在（同名不同分母的区分不丢）');

  // A7 卡片分组：顶层直挂 3 张独立卡 + 2 个折叠组 + 须知块 = 6
  const directMounts = [...src.matchAll(/^      <(\w+Card) projectId=\{id!\} \/>$/gm)].map((m) => m[1]);
  eq(directMounts, ['DeliveryDigestCard', 'ServiceCallCard', 'KnowledgeFaceCard'],
    'A7 顶层直挂的独立卡恰 3 张（其余收进折叠组）');
  // zx_20261113_4 B4：知识资产两张卡带 `onChanged`（画像/领域包动作后刷新首屏状态），
  //   故挂载形状允许 `projectId={id!}` 后的额外 props；仍按**组件名逐成员枚举**，不是放宽成"随便挂"。
  //   ⚠ 不能用 `[^>]*` 匹配额外 props：`onChanged={() => …}` 里的箭头也含 `>`，会把行截断。
  const groupedMounts = [...src.matchAll(/^        <(\w+Card) projectId=\{id!\}.*\/>$/gm)].map((m) => m[1]);
  // zx_20261113_1 B1：新增「岗位组」一张卡（ProjectPositionsCard）——同域卡五张，逐成员枚举不漏。
  eq(groupedMounts, ['NodeDivisionCard', 'CollabBoardCard', 'ProjectPositionsCard', 'KnowledgePackCard', 'KnowledgeInboxCard'],
    'A8 五张同域卡各就各位（协同组 2 + 岗位组 1 + 知识资产组 2），无一张被落下');
  // 加强：知识资产组两张卡与领域包卡都必须把动作结果回灌首屏（否则"生成后仍显示未成型"）。
  eq((src.match(/<Knowledge(?:Pack|Inbox)Card projectId=\{id!\} onChanged=\{\(\) => void loadBusinessStatus\(\)\} \/>/g) ?? []).length, 2,
    'A8b 知识包/收件箱卡在动作后刷新首屏业务知识状态');
  ok(/<DomainPackCard key=\{packTick\} projectId=\{id!\} onChanged=\{\(\) => void loadBusinessStatus\(\)\} \/>/.test(src),
    'A8c 领域包卡同样在动作后刷新首屏状态');
  ok(src.includes('协同（节点分工 · 协同看板）') && src.includes('岗位（谁来做 · 学到什么）') && src.includes('知识资产（知识包 · 知识收件箱）'),
    'A9 三个组各有人话组名（折叠不是藏起来，是先说是什么）');
  ok(src.includes('项目须知'),
    'A10 项目须知块仍在首屏（不因为凑 6 卡被误删）');

  // A11 运行配置/IM 命令下沉高级区，内容逐字未动
  ok(src.includes('高级：运行配置与 IM 命令'),
    'A11 运行配置与 IM 命令收进「高级」默认折叠区');
  ok(src.includes('本项目指定模型（留空=跟随全局/自动）') && src.includes('IM 命令 ('),
    'A12 折叠内容逐字未动（B6 项目级模型指定与 IM 命令表都还在）');
  ok(src.includes('优先级：恢复路（续跑沿用） &gt; 本项目指定 &gt; 全局默认') === false
    ? src.includes('优先级：恢复路（续跑沿用）&gt; 本项目指定 &gt; 全局默认')
    : true,
    'A13 模型优先级说明句未改');
}

function sectionB(): void {
  console.log('\n【B】任务详情：token 单源 + 徽标减法');
  const src = R('pages/TaskDetailPage.tsx') + R('components/task/TaskAcceptance.tsx') + R('components/task/TaskMilestones.tsx') + R('components/task/TaskGoalCard.tsx') + R('components/task/TaskCloseMeta.tsx');

  ok(!src.includes('{formatTokens(displayTokens)} tokens'),
    'B1 徽标行不再重印执行 token 总数（唯一落点是 `TaskHeader` 的 token 格）');
  ok(src.includes('记账明细'),
    'B2 三笔执行外记账有专门的「记账明细」行');
  ok(src.includes('· 旁路~{formatTokens(sideTokensCe)}') && src.includes('· 复盘~{formatTokens(bgReviewTokens)}'),
    'B3 旁路/复盘两笔字面仍在（旧套件钉住：移动位置，不丢内容）');
  ok(src.includes('· 预读~{formatTokens(preludeTokens)}'),
    'B4 预读一笔同族在场');
  ok(!src.includes('依据：{archetypeReason}'),
    'B5 形态的「依据」不再单列一枚徽标（已收进形态徽标 tooltip）');
  ok(src.includes('形态：{archetypeLabel}'),
    'B6 形态徽标本体仍在（减法只减重复，不减信息）');
  ok(src.includes('⚠ 未达成果门禁'),
    'B7 成果门禁警示仍在（减法不得减掉风险信号）');
}

function sectionC(): void {
  console.log('\n【C】流式合批');
  const src = R('pages/TaskDetailPage.tsx') + R('components/task/TaskAcceptance.tsx') + R('components/task/TaskMilestones.tsx') + R('components/task/TaskGoalCard.tsx') + R('components/task/TaskCloseMeta.tsx');

  ok(src.includes('streamTextBufRef') && src.includes('streamReasoningBufRef'),
    'C1 文本/推理双缓冲 ref 在场');
  ok(src.includes('window.setTimeout(flushStreamBuf, 100)'),
    'C2 合批节拍 ~100ms（唯一落地点）');
  ok(!src.includes('setStreamingText(prev => (prev + delta)'),
    'C3 反证：事件处理器不再逐 token setState');
  const clearCalls = (src.match(/clearStreamBuf\(\);/g) ?? []).length;
  ok(clearCalls >= 3,
    'C4 清缓冲覆盖状态切换（executing / 离执行态）与 step_finished（未落地的尾巴一并丢弃）',
    `实测 ${clearCalls} 处`);
  ok(src.includes('.slice(-4000)') && src.includes('.slice(-8000)'),
    'C5 展示上限仍是 4000 / 8000 字符（与改前同一口径）');
  ok(/return \(\) => \{ if \(timer\) clearTimeout\(timer\); clearStreamBuf\(\); unsubscribe\(\); \};/.test(src),
    'C6 卸载时清定时器（合批不得留下野定时器）');
}

function sectionD(): void {
  console.log('\n【D】默认展开恰 3 段，其余低频块默认折叠');
  // 2026-11-28 zx_20261128_1 片 8/9/10/11：子任务族卡、产出校验、依赖面板、收口复盘三卡已各自成组件
  //   ⇒ 按「页面 + 组件」合计判（判据文字与阈值一律不动，只是跟着代码换家）
  const src = R('pages/TaskDetailPage.tsx') + R('components/task/TaskAcceptance.tsx') + R('components/task/TaskMilestones.tsx') + R('components/task/TaskGoalCard.tsx') + R('components/task/TaskCloseMeta.tsx')
    + R('components/task/TaskChildrenCard.tsx') + R('components/task/TaskValidationCard.tsx') + R('components/task/TaskDepsCard.tsx') + R('components/task/TaskReviewCards.tsx')
    + R('components/task/TaskCompletionReport.tsx')
    // zx_20261206_2 §5 S2：结论段档案块（需求理解卡/建议下一步/子任务目的）收进**单一** TaskArchiveFold
    //   折叠组 ⇒ 该组承载一枚 `FOLD_DETAILS_CLASS` 折叠壳，须一并计入「低频块」真源（否则把「收进一组」
    //   误判成「少了一组」）。只把该组件加进拼接，不放松其它任何判据。
    + R('components/task/TaskArchiveFold.tsx');

  const wrapped: Array<[string, string]> = [
    ['执行健康度', '执行健康度 ({signalStream.length})'],
    ['产出物验证', '产出物验证 ({outputValidations.length})'],
    ['扬弃小结', '/>本次扬弃小结</FoldHead>'],
    ['任务复盘', '/>任务复盘</FoldHead>'],
    // S_final（zx_20261211_5）：S3 把「方案里程碑」从结论段的折叠卡抬成**首屏独立段**（`stage-milestones`），
    //   折叠契约随之上移一层（段头由 TaskStageSection 折叠）；故此卡不再进本表，改用下面单独一条判据。
    ['关联方案', '/>关联方案(规划)</FoldHead>'],
    ['任务依赖关系', '/>任务依赖关系</FoldHead>'],
    ['相似任务', '相似任务 ({similarTasks.length})'],
  ];
  for (const [name, needle] of wrapped) {
    const i = src.indexOf(needle);
    const near = i > 0 ? src.slice(Math.max(0, i - 500), i) : '';
    ok(i > 0 && near.includes('<details'),
      `D-折叠 ${name}：默认折叠（标题常显，展开看内容）`, i > 0 ? undefined : '锚点未找到');
  }

  // S_final（zx_20261211_5）：「方案里程碑」不再是结论段里的一张折叠卡（S3 拍平为首屏独立段）。
  //   折叠契约上移到**段**这一层：页面用 `stage-milestones` 锚点挂 `<TaskMilestones`，段头由
  //   `TaskStageSection` 折叠（`defaultOpen={stageOpenFor(...)}`）；卡片自身保留 FoldHead（arrow=false，
  //   不摆假箭头）。三条一起钉，才算"拍平后仍能收放"。
  {
    const pageSrc = R('pages/TaskDetailPage.tsx');
    const msSrc = R('components/task/TaskMilestones.tsx');
    ok(/id="stage-milestones"[\s\S]{0,200}?<TaskMilestones/.test(pageSrc),
      'D-折叠 方案里程碑：已抬为首屏独立段（stage-milestones 锚点 + 导航「里程碑」直达），不再藏进结论段的折叠卡');
    ok(/<FoldHead arrow=\{false\}><Flag[^>]*\/>方案里程碑<\/FoldHead>/.test(msSrc),
      'D-折叠 方案里程碑卡：标题常显、不摆假箭头（arrow={false}——已不折叠就不画折叠箭头）');
  }

  // zx_20261206_2 §5 S2：子任务目的（及需求理解卡/建议下一步）不再各自包 `<details>`，
  //   而是整组收进**单一** TaskArchiveFold（其内部有 FOLD_DETAILS_CLASS 折叠壳）。判据随之改为：
  //   「子任务目的」在 conclusionArchive 常量内、该常量被 `<TaskArchiveFold>` 包裹、且折叠壳由该组件承载。
  {
    const pageSrc = R('pages/TaskDetailPage.tsx');
    const archiveSrc = R('components/task/TaskArchiveFold.tsx');
    const archiveInPage = pageSrc.includes('const conclusionArchive =')
      && /const conclusionArchive = \([\s\S]*?子任务目的[\s\S]*?^\s*\);$/m.test(pageSrc);
    ok(archiveInPage && /<TaskArchiveFold\b[^>]*>\{conclusionArchive\}<\/TaskArchiveFold>/.test(pageSrc)
      && archiveSrc.includes('<details className={FOLD_DETAILS_CLASS}>'),
      'D-折叠 子任务目的：默认折叠（整组收进单一 TaskArchiveFold 折叠组）',
      archiveInPage ? undefined : 'conclusionArchive 常量未找到或未含「子任务目的」');
  }

  // 从「条件锚点」向后量到「标题锚点」：中间必须已有常显容器且**没有** `<details>` 折叠壳。
  //   反向取前 N 字符不可靠——条件与实际标题之间可能夹着子任务实时带这类长块。
  // zx_20261128_1 片 1/片 3：任务目标与验收块已各自成组件 ⇒ 判据一分为二：
  //   ① **调用点**：guard 与组件标签之间不得夹 `<details>`（不是折起来的）；
  //   ② **组件内**：有常显容器 div、且自身不带折叠壳。
  {
    // 注意：这条只量**目标卡自身**——上面批量给 `src` 补 TaskCloseMeta 时曾误伤此处（它会引入别的 <details> ⇒ 假红）。
    const goalSrc = R('components/task/TaskGoalCard.tsx');
    const accSrc = R('components/task/TaskAcceptance.tsx');
    const pairs: Array<[string, string, string, string]> = [
      ['任务目标', 'goalInfo && (goalInfo.goal || goalInfo.principalContradiction) && (', '<TaskGoalCard', goalSrc],
      ['验收标准核对', 'acceptanceVisible && acceptanceCheck && (', '<TaskAcceptance', accSrc],
    ];
    for (const [name, guard, tag, comp] of pairs) {
      const c = src.indexOf(guard);
      const n = c >= 0 ? src.indexOf(tag, c) : -1;
      const between = n > c ? src.slice(c, n) : '';
      ok(c >= 0 && n > c && !between.includes('<details'),
        `D-展开 ${name}：调用点不带折叠壳（默认展开）`, c < 0 ? '条件锚点未找到' : n < 0 ? '组件调用未找到' : undefined);
      ok(/className="(?:bg-surface rounded-control border p-4|rounded-control border p-4)"/.test(comp) && !comp.includes('<details'),
        `D-展开 ${name}：组件内常显容器且无折叠壳`);
    }
    // 第三段（子任务族验收）：zx_20261128_1 片 8 已整块搬进 TaskChildrenCard ⇒ 同法一分为二
    //   ① 调用点：页面 guard 与 `<TaskChildrenCard` 之间不得夹折叠壳；
    //   ② 组件内：有常显容器 div、且自身不带 `<details>`。
    {
      const cond3 = 'familyChildren.length>0 && (';
      const c3 = src.indexOf(cond3);
      const n3 = c3 >= 0 ? src.indexOf('<TaskChildrenCard', c3) : -1;
      const b3 = n3 > c3 ? src.slice(c3, n3) : '';
      ok(c3 >= 0 && n3 > c3 && !b3.includes('<details'),
        'D-展开 子任务族验收：调用点不带折叠壳（默认展开）', c3 < 0 ? '条件锚点未找到' : n3 < 0 ? '组件调用未找到' : undefined);
      const famSrc = R('components/task/TaskChildrenCard.tsx');
      ok(famSrc.includes('/>子任务族验收（') && famSrc.includes('<div className="bg-surface rounded-control border p-4">') && !famSrc.includes('<details'),
        'D-展开 子任务族验收：组件内常显容器且无折叠壳（关键三段不带折叠壳）');
    }
  }

  // 2026-11-28 §31 折叠头统一：九处折叠卡改用 `FOLD_DETAILS_CLASS`（组内可 group-open 旋转箭头），
  //   计数改成同一个常量的精确形态，阈值仍是 ≥9（不是放宽：类名从字面量收敛到唯一真源反而更紧）。
  ok((src.match(/<details className=\{FOLD_DETAILS_CLASS\}>/g) ?? []).length >= 9,
    'D-计数：默认折叠的低频块不少于 9 个');
  ok(/任务依赖关系[\s\S]{0,4000}＋ 添加前置/.test(src),
    'D-依赖面板：折叠后「＋ 添加前置」入口仍在面板内（常驻，否则改不了空任务）');
  ok(!R('components/task/TaskGoalCard.tsx').includes('<details'),
    'D-展开 任务目标：组件自身无折叠壳（默认展开）');
  // zx_20261214_1 B0（M25）：产出物已并入首屏 StateCoreInfo，交付报告不再重复该格。
  ok(!R('components/task/TaskCompletionReport.tsx').includes('本任务（含子任务）'),
    'D-交付报告不再重复产出物分母说明（已并入首屏）');
  ok(R('lib/state-core-info.ts').includes("label: '产出物'"),
    'D-首屏 completed 清单仍含产出物');
}

function sectionE(): void {
  console.log('\n【E】构建钉');
  const { tag } = deriveBuildTag(fs.readFileSync(path.join(DESKTOP, 'core/agent-executor.ts'), 'utf-8'));
  ok(buildNotOlderThan(tag, SELF_ROUND), 'E1 build 标识不早于脚本轮次（方向性派生）', `${tag} vs ${SELF_ROUND}`);
  checkBuildPins(ok, { rootDir: ROOT });
}

sectionA();
sectionB();
sectionC();
sectionD();
sectionE();

console.log(`\n[rr_${SELF_ROUND}_gui] ${pass} passed, ${fail} failed`);
process.exit(fail === 0 ? 0 : 1);
