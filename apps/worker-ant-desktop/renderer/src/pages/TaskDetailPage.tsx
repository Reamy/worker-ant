import { useState, useEffect, useRef, Fragment, type ReactElement } from 'react';
// zx_20261127_10 DSP-6：匹配来源人话名（零依赖模块，渲染层可直接引）。
import { TaskDepsCard } from '../components/task/TaskDepsCard';
// zx_20261128_3 P4（UI-7）：动作画法与四段时间轴导航。
import { ACTION_ICON, PRIMARY_TONE } from '../components/task/task-action-visuals';
import TaskStageNav from '../components/task/TaskStageNav';
import ActiveHoursNote, { rhythmOfProject } from '../components/task/ActiveHoursNote';
import { projectBudgetOf } from '../lib/project-budget';
import { TaskValidationCard } from '../components/task/TaskValidationCard';
import { TaskReviewCards, type RuntimeEvidenceView } from '../components/task/TaskReviewCards';
import { TaskCompletionReport } from '../components/task/TaskCompletionReport';
// S6（方案 §4.3.5）：完成态首屏三段摘要（成果卡 → 过程折叠 → 成本行）。
import TaskCompletionDigest from '../components/task/TaskCompletionDigest';
import { TaskConversationCard } from '../components/task/TaskConversationCard';
import { FoldHead, FOLD_DETAILS_CLASS, FOLD_SUMMARY_CLASS } from '../components/task/FoldHead';
// zx_20261206_1 S11：四段分组容器——段头复用唯一折叠头（FoldHead），不新增第二种折叠头。
import { TaskStageSection } from '../components/task/TaskStageSection';
// S2（方案 §5 S2 / H4）：结论段段尾的**唯一**档案折叠组——折叠形状走 FoldHead，页面不再写第二套 summary。
import { TaskArchiveFold } from '../components/task/TaskArchiveFold';
import { TaskSubFold } from '../components/task/TaskSubFold';
// zx_20261208_4 S6「折叠层级可控」：两档展开（仅看结论 / 展开全部）+ 按页面持久化。
//   判据与词表在 `lib/collapse-mode.ts`（纯函数，可单测）；本页只用 hook 读写快照。
import { COLLAPSE_MODE_OPTIONS, isModePressed, stageOpenFor } from '../lib/collapse-mode';
import { useCollapseMode } from '../lib/useCollapseMode';
// zx_20261220_1 S6：首屏唯一状态卡 + 运行参数折叠区（取代 FirstScreenBar / StateCoreInfo / StateMatrixCard 三卡叠放）。
import { TaskHeadlineCard } from '../components/task/TaskHeadlineCard';
import { TaskToolsFold } from '../components/task/TaskToolsFold';
// zx_20261214_2 S2：降档（指定模型未采用）从「藏在证据区标题行」升为**首屏显著徽标**——
//   组件只摆页面用 `modelDowngradeView` 算好的视图，判据不在这里另立。
import { ModelDowngradeBadge } from '../components/task/ModelDowngradeBadge';
import { TaskModelOverrideCard } from '../components/task/TaskModelOverrideCard';
// S2（方案 §5 S2）：标准页头（眉题项目名 / 标题任务名 / 一句主张「此刻状态+凭什么+下一步」）。
import { PageHeader } from '../components/ui/PageHeader';
import { AcceptanceWaiveDialog } from '../components/task/AcceptanceWaiveDialog';
import { TaskChildrenCard } from '../components/task/TaskChildrenCard';
import { TaskDispatchMeta } from '../components/task/TaskDispatchMeta';
import { TaskDispatchPreviewCard } from '../components/task/TaskDispatchPreviewCard';
// S5：TaskInjectionBillCard 已并入 TaskContextLedger（同一张总账卡），本页不再单独挂载。
// S3：记忆注入块（锚点 #stage-memory 由本页给出；默认展开焦点 7 条、其余折叠为「另有 N 条在池」）。
import { TaskMemoryInjectCard } from '../components/task/TaskMemoryInjectCard';
import { TaskCloseMeta } from '../components/task/TaskCloseMeta';
import { TaskMetaStrip } from '../components/task/TaskMetaStrip';
import { useMilestoneBoard } from '../hooks/useMilestoneBoard';
import { useAcceptanceView } from '../hooks/useAcceptanceView';
import { useExecutionView } from '../hooks/useExecutionView';
import { TaskFileStream } from '../components/task/TaskFileStream';
import { TaskEventTimeline } from '../components/task/TaskEventTimeline';
import { TaskGoalCard } from '../components/task/TaskGoalCard';
import { TaskMilestones } from '../components/task/TaskMilestones';
import { TaskAcceptance } from '../components/task/TaskAcceptance';
import { TaskRubricCard } from '../components/task/TaskRubricCard'; // zx_20261217_2 S4：证据段五维标准卡小表
import { usePositionSuggestion } from '../components/task/usePositionSuggestion';
import { useParams, useNavigate, Link } from 'react-router-dom';
import { confirmDialog, confirmRetireBeforeRetry } from '../lib/dialog';
import { tasks, projects, admin, nodes, invoke, engine, IpcError, newClientRequestId, positions as positionsApi, knowledge as knowledgeApi, type DispatchReasonView, type EngineBuildInfo } from '../lib/ipc';
import { useModelSelectionRefresh } from '../lib/model-selection-refresh';
import { useAppEventRefresher } from '../lib/useAppEvents';
// zx_20261121_3 M2「用·地」：本任务自己的待审经验（读模型真源在 main；此处只消费类型）。
import type { InboxGroup, LessonItem } from '../../../src/main/core/knowledge-inbox.js';
// zx_20261120_3 M2「职·见」：岗位来源词表（纯常量，渲染层可直引）。
import { TASK_POSITION_SOURCE_LABEL } from '../../../src/main/core/positions.js';
// S6（方案 §4.3.4）：秒针改走共用钟、数据变化改走单通道订阅（不再各页自开 setInterval）。
import { useNowTick } from '../lib/useNowTick';
// S6：外派进度读回（首次一次 + `nodes` 键事件）抽成 hook——页面行数棘轮不靠删注释应付。
import { useSelfRemoteProgress } from '../lib/useSelfRemoteProgress';
// S6：完成态摘要的原始输入 ⇒ props 的推导封在组件侧（页面不抄第二份 acceptance 口径）。
import { completionDigestProps } from '../components/task/TaskCompletionDigest';
import { useSettings } from '../lib/settingsStore';
// zx_20261208_5 S1「双栏」：自评 / 引擎复算两把尺并排——口径与措辞都从 `lib/task-badges` 这一处
//   转出（它再跨 root 引 main 的 `core/quality-recompute.ts` / `core/quality-label.ts`）。
//   本页**只取不写**：不自己判 `via === 'finalize_task'`、不自己算 `self - engine`。
import { qualityPairLabel, deriveQualityPair } from '../lib/task-badges';
import { useDeliverableDrawer } from '../lib/deliverableDrawer';
import { ArrowLeft, Play, Pause, RotateCcw, Plus, RefreshCw, GitBranch, MessageSquare, TrendingUp, AlertTriangle, History, Brain, Edit, Check, Trash2, FileText, Target, X, ChevronDown, ChevronRight, Paperclip, Archive, CopyPlus, Users, Maximize2, Minimize2, ClipboardList } from 'lucide-react';
// zx_20260910_3 M3(G3): 布尔 setting 判据**两侧共用同一文件**——渲染层不再自带第二份写法
import { boolSetting } from '../../../src/main/core/settings-bool.js';
import { useScopePrefill } from '../hooks/useScopePrefill';
// zx_20260913 M2-6(G8 教训): 类型集合判据跨 root 引**同一份代码**——此前本页 `d.type==='doc'` 手抄 2 处
import { isPreviewType } from '../../../src/main/core/deliverable-types.js';
// zx_20260915 P0-2(d): 验收未核验成因**词表**跨 root 引同一份（同 G8 的治法，见下方 ACCEPTANCE_REASON_LABEL）
// zx_20260923_1 M2: 「有题未判成」分型的**同一个真源**——本页不得自己判 `reason==='error'||…` 三码清单
//   （承本仓纪律：renderer 是词表的第二个落点，须跨 root 引真函数）。
import { UNVERIFIED_REASON_LABEL, isUnjudgedReason, type AcceptanceCheckLike } from '../../../src/main/core/acceptance-check.js';
// zx_20260915 P0-1: 暂停成因码同理——横幅分型读 main 侧同一常量，不在渲染层手抄 'no_output'
// zx_20260917 M2: 另二十个码的人话也同源——`pauseReasonLabel` 是词表唯一一处，`recordedPauseReason`
// 是"读出账上因由原文"的唯一读点；此前横幅只认得 `no_output`，其余一律显示"已暂停"，用户在 GUI 同样读不到因。
// zx_20261028_1 M5: 暂停附注（`$.pause_note`）的读点同源——渲染层不手抄键名，有才显示。
import { pauseReasonLabel, recordedPauseReason, recordedPauseNote } from '../../../src/main/core/pause-reason.js';
// zx_20261113_2 M14：暂停横幅的标题/下一步按因由分型（验收未过要说未达条数并指向验收块）。
import { pausedBannerHeadline, pausedBannerHint } from '../lib/pause-banner';
import { mergeStatusEvent } from '../lib/task-status-event';
// zx_20261205_3 A2：策略暂停恢复判据（已用 ≥ 上限 ⇒ 先调上限再恢复，不推人二次暂停）。
import { policyResumeView } from '../lib/policy-resume';
// zx_20261205_3 B2：族同步里程碑的名实判据与执行体（页面只留薄包装，受控行数棘轮）。
import { runFamilyMilestoneSync } from '../lib/family-milestone-sync';
import PolicyPauseBanner from '../components/task/PolicyPauseBanner';
// zx_20261208_2 S2「口」：权限边界可改——等待横幅里直接改，不必去找不存在的「设置」。
import { TaskScopeEditor } from '../components/task/TaskScopeEditor';
import type { AutoResumeBannerView } from '../lib/pause-banner';
// zx_20260914 M2-1(王阳明·知行合一): 正文「读得动」——本页预览块与列表页/抽屉共用同一渲染器
import MarkdownSubset from '../lib/markdown-subset';
import Portal from '../components/Portal';
// zx_20260913 M3-5/M3-4: 前置阻塞态判据与"序号→id"映射的**唯一真源**（renderer 是词表的第二个落点，故跨 root 引同一份代码）
import { depBlockInfo } from '../../../src/main/core/dep-graph.js';
// zx_20260916_3 M5（O-F）：引擎代拟消息的识别**同一个真源**（同上一行范式）。这些行 role 仍是 'user'
//（改了会被恢复回放逐字跳过、反馈送不到执行体），故只能按**内容首标**认——此处直接引真函数，不另抄一份词表。
import { isEngineDraftedTurn } from '../../../src/main/core/turn-authorship.js';
// zx_20260924 M7(G8/G9 老病): 「本次附件」的去向词表**跨 root 引同一份**——去向的中文（内联/未内联/失败）
//   与取值集合都是 `attachment-outcome.ts` 一处，本页不得再写一份 `inlined→「…」` 的映射。
//   件与原因**原样展示**（`reason` 是各支路当场给出的真因，如 `cid_unsupported：可读字符占比 1.7% < 60%`），
//   任何"归一成几个大类"的加工都会磨掉用户据以判断"这份 PDF 还能不能救"的那句话，且必然是第二份词表。
import { parseAttachmentOutcomeViews, ATTACHMENT_STATUS_LABEL, type AttachmentOutcomeStatus } from '../../../src/main/core/attachment-outcome.js';
// zx_20260930 M3-e: 「[等待用户输入] … [选项: A / B]」的**解析**跨 root 引真源——本页此前自带第二份
//   split（只认 `,`/`|`），与 IM/门禁侧的六种分隔不是同一套 ⇒ 同一条消息两处读出不同的选项个数。
import { OPTION_BLOCK_RE, parseOptions, normalizeOptionItems, expandSingleCombinedOption, buildAwaitingOptionsView } from '../../../src/main/core/im/options.js';
// zx_20260930 M4-4: 任务状态词表**唯一真源**（本页此前手抄一份——investigating 只有本页有）
// zx_20261107_1 B9: 状态章色调同源（`TASK_STATUS_TONE` 一处穷举，页面不再自带 12 键副本）
// zx_20261208_4 S1: 状态**呈现**（阶段/色调/词/下一步 + 布尔派生）改由纯模块 `presentTaskStatus` 一处给出，
//   本页不再散写逐状态的比较式（基线 30+ 处 ⇒ 见 `lib/task-status-presentation.ts` 头注释）。
import { TASK_STATUS_LABEL, statusText } from '../lib/status-view';
import { presentTaskStatus } from '../lib/task-status-presentation';
// zx_20261110_2 B7「见」: 执行态徽标与「最后进展 / 已卡多久」的展示词表只有一处（`exec-view.ts`）。
//   四态由 main 的 `task:get.execState` 派生回传，本页不自己判"跑没跑"——状态词与实况两回事，
//   事故形态是"状态写着 running、实则无执行体"（`339ef167`），故徽标要能与状态词**并排**显示。
import { execBadge, execStateLine, ageMsOf, execStateOnStatusEvent } from '../lib/exec-view';
import { useLiveProgress } from '../hooks/useLiveProgress';
// zx_20261111_3「显」：第一行的唯一真源在 main 纯模块（页面只说事实，不自己排优先级）。
import NextActionBar from '../components/NextActionBar';
// zx_20261121_3 M5：共用原语（按钮一处形状）。
import { Button, Section, SkeletonText } from '../components/ui';
import { nextActionForTask, resolveNextActionRoute, type NextActionId } from '../../../src/main/core/next-action.js';
// zx_20261206_1 S12：首屏「三问」唯一口径——纯函数（零 IO），页面只喂已算好的事实、只画。
import { decideFirstScreen, elapsedMsBetweenDbTimes } from '../../../src/main/core/task-first-screen.js';
// zx_20261220_1 S5/S6：事实归一在 lib/task-headline-facts（口径真源 main/core/task-headline.ts）。
import { buildTaskHeadlineView } from '../lib/task-headline-facts';
import type { CoreAction, CoreInfoFacts } from '../lib/state-core-info';
// zx_20261107_1 B9: 格式化单源——本页此前的 `formatToken`/`formatTime`/`formatDuration` 与看板/列表各写一份且已漂开
import { formatTokens, formatTimeOrRaw, formatMoney, stepsLedgerOf, budgetToneOf } from '../lib/format';
// zx_20261213_3 S5「做准」：步数 / Token / 预算水位只经 `exec-metrics` 一处派生（首屏与账本同一份）。
import { deriveExecMetricsView, budgetWaterOf, liveMetricsOf } from '../../../src/main/core/exec-metrics.js';
// zx_20261107_1 B9（庄子·庖丁解牛）：任务详情按关节抽成五个只负责"摆"的组件，页面保留全部判据与状态。
import TaskHeader from '../components/task/TaskHeader';
import TaskProgress from '../components/task/TaskProgress';
import TaskArtifacts from '../components/task/TaskArtifacts';
import TaskContextLedger, { type ContextLedgerView, type InjectionSummaryRow, type RoiBudgetView, type ContextCompressStatsView } from '../components/task/TaskContextLedger';
import TaskBudgetSeat from '../components/task/TaskBudgetSeat';
import TaskBudgetPauseBanner from '../components/task/TaskBudgetPauseBanner';
import TaskLogs from '../components/task/TaskLogs';
import TaskBackgroundJobs from '../components/task/TaskBackgroundJobs';
// zx_20260930 M4-2: 列表**批次大小**与"这一批之后还有没有下一页"的判据，与成果页/项目详情页**同一份**
//   （renderer 是词表的第二个落点，故不得在本页再写一遍 `rows.length < 100`）。
import { LIST_PAGE_SIZE, pageExhausted } from '../lib/list-page';
// zx_20261011_4 M4: 外派徽标的人话（`orchestrationLabel`）与 N5 如实边界文案（`remoteResultNote` 的回落档）
//   取协同展示域**一处真源**（renderer 是词表的第二个落点，须跨 root 引真函数，不在页面里手抄）。
import { orchestrationLabel, remoteAttemptsLabel, remoteProgressView, remoteReceiptOf, remoteResultNote, selectionReasonOf, type RemoteTaskBadge } from '../lib/node-view';
import type { NodeRequestProgress } from '../../../../../packages/shared-types/src/nodes.js';
// zx_20261016_3 M33-b（四因·目的因）: 「哪几因叫什么名字、算不算缺」取**一处真源**（`core/four-causes.ts`，
//   零 import 故跨 root 引得动，与 `healing-outcome.ts` 同形）——本页不得手抄四因词表。
import { fourCauseOf } from '../../../src/main/core/four-causes.js';
import { buildCostCacheViewFromTaskContext } from '../../../src/main/core/cost-cache-view.js';
// M4「四个账说清」：来路人话与列表页同引一份；终态集合取 main 的唯一真源（零 import，可跨端引）
import { taskSourceLabel } from '../lib/task-source';
// zx_20261111_3「显」：改从**零依赖**的 `status-terms.ts` 取（原引 `task-jobs.ts` 会连带 `logger.ts`
//   在模块求值期读 `process.env` ⇒ 渲染进程整页白屏；判据仍是同一份实现，`task-jobs` 原样转出）。
import { isTerminalStatus } from '../../../src/main/core/status-terms.js';
// zx_20261112_1 B4「诊」：动作分层与子任务树的判据都在**零依赖纯模块**（页面只画，不自己写第二套状态判断）。
import { ACTION_LABEL, actionTitle, taskActionLayout, type TaskActionKey } from '../lib/task-actions';
import { buildTaskTree, flattenTaskTree, familyProgress } from '../lib/task-tree';
// zx_20261030_2 M7「示」: 形态来源/覆盖与 core 同键。仅引类型（编译期擦除）——`task-archetype.ts`
//   运行时依赖 logger/tool-registry（pino/fs），不可拉进 renderer。
import type { ArchetypeSource, TaskArchetype } from '../../../src/main/core/task-archetype.js';
// zx_20261106_1 M7: 判据来源与 core 同键。仅引类型（编译期擦除）——`task-decompose.ts` 运行时要 fs/logger/ANS，
//   不可拉进 renderer；词表本身在此落一份，键域由类型强制（新增态漏译 ⇒ 编译期报错）。
import type { AcceptanceSource } from '../../../src/main/core/task-decompose.js';
// zx_20261107_1 B6: 本次执行的选型记录（main 由 `model_selection` 洗形后回传）；来源词表取同一份，
//   页面不解析 context_json、不拼第二句理由。
import { PIN_SOURCE_LABEL, modelDowngradeView, modelChipText, modelChipTitle, type ModelSelection } from '../../../src/main/core/model-selection.js';
// zx_20261217_2 S6「建任务模型推荐」：子任务表单默认「自动（推荐：top1）」+ top-3 候选 + 「其他…（全目录）」；选候选 ⇒ 建单即写任务级覆盖（与 TasksPage 同一组件、同一推荐算法）。
import { ModelRecommendField } from '../components/task/ModelRecommendField'; import { AUTO_MODEL_CHOICE, modelChoiceToOverride } from '../../../src/main/core/model-recommend.js';
// zx_20261105_1 M4: 子任务行可带子代理结构化结论（main 的 `tasks:children` 投影，renderer 不解析 context_json）。
interface SubagentResultView {
  subagentType: string | null;
  verdict: 'pass' | 'fail' | 'unknown';
  summary: string;
  criteria?: Array<{ criterion: string; passed: boolean | null; reason: string; evidence_refs: string[] }>;
  limitations: string[];
  concluded_at: string;
  build?: string;
}

interface TaskItem { id: string; project_id: string; title: string; description: string; status: string; priority: number; source: string; parent_task_id?: string; depends_on?: string; acceptance_criteria?: string;
  // zx_20261208_2 S2：任务级权限边界（`task:get` SELECT * 回传；此前读了没人用）。
  permission_scope?: string | null;
  // 同一接口服务两处载荷：详情本体走 `task:get`（整行，带 context_json）；列表走 `task:list`
  //   （zx_20261028_2 M2 起只带摘录键 context_digest，不再整份 ctx）。读前置因由只用后者。
  context_json?: string; context_digest?: string; aggregate_version?: number; created_at: string; updated_at: string;
  // zx_20261120_2 M1「明」：`task:get` 投影的自动续跑判定（由 main 用 step-budget.ts 同一真源派生；
  //   与列表行无此键无关——本页把详情回传的投影挂在这里，横幅只读本字段）。
  autoResume?: AutoResumeBannerView | null; }
interface ConvItem { id: string; role: string; content: string; tool_calls?: string; token_count?: number; created_at: string; }
// zx_20260911_2 M4b(Q1 名实相符·展示补齐): task:get 以 SELECT * 取产出物行 ⇒ is_primary/acceptance_verified 本就在载荷中(字段可读而无人读)
interface DelivItem { id: string; name: string; type: string; status: string; file_path?: string; created_at: string; is_primary?: number; acceptance_verified?: number;
  // zx_20260913 M2-1/M2-2: task:get 改子树聚合后逐条回传"归属任务"与"还有谁写过"（前者=名实，后者=引用）
  owner_task_id?: string | null; owner_task_title?: string | null; other_writers?: Array<{ id: string; title: string }>; }
// zx_20261105_1 M3: `task:get` 回传的**归档时判卷快照**（由 main 的 `archivedSnapshotOf` 解析，本页不手抄 ctx 键名）。
//   归档后现账已翻页（`turnAccountPage` 清掉），复盘只能读这份底账。
interface ArchivedSnapshotView {
  acceptance_check?: AcceptanceCheckLike;
  completion_quality?: Record<string, unknown> & { score?: number; feedback?: string; via?: string };
  quality_score?: number;
  archived_at?: string;
  archive_reason?: string;
}
// zx_20261105_1 M6: 任务详情「运行证据」——与判卷引用的是同一本账（`wa_task_runtime_evidence`）。
//   只读；拒绝类别由 main 的 `denyReasonText` 写成 `deny_kind=<kind>; <原因>` 前缀，此页不重写。

const PRIORITY_LABEL: Record<number, string> = { 0:'普通', 1:'优先', 2:'紧急', 3:'最高' };
// zx_20260910_1 M1: 等待输入的决策类型标签（原 DecisionCard 的 TYPE_LABEL 上移，随卡片一并成为横幅的能力）
const AWAIT_TYPE_LABEL: Record<string, string> = { ask_user:'询问', path_approval:'路径审批', privilege_approval:'特权审批', pending_confirmation:'待确认事项', overwrite_approval:'覆盖审批' };
// zx_20260924 M7: 附件去向的**色档**。它**不是词表**——一个用户可见的字都不含，文案一律取 main 的
//   `ATTACHMENT_STATUS_LABEL`。之所以用 `Record<AttachmentOutcomeStatus, string>` 而非手抄三态：
//   main 侧将来加第四态时这里**编译期**就报错，不会静默渲染成一片留白。
const ATT_TONE: Record<AttachmentOutcomeStatus, string> = { inlined:'bg-ok-soft text-ok', omitted:'bg-paper text-ink-soft', failed:'bg-bad-soft text-bad' };

// zx_20261030_2 M7（「示」）: 形态来源的人话——与 core `ArchetypeSource` 同键；新增态这里编译期即报错。
const ARCHETYPE_SOURCE_LABEL: Record<ArchetypeSource, string> = {
  keyword: '关键词命中', family: '相似度判定', fallback: '长度兜底',
  semantic: '语义识别', calibrated: '历史校准', node: '节点指定', manual: '手动指定',
  capability: '能力升级',
};
// zx_20261106_1 M7: 子任务判据**来源**的人话（键域由 `AcceptanceSource` 强制，新增态编译期报错）。
//   「派生」不是「模型给的」，更不是「人工许诺的」——族验收卡上须一眼看得出差别。
const ACCEPTANCE_SOURCE_LABEL: Record<AcceptanceSource, string> = {
  model: '模型判据', model_repaired: '模型判据（补写）',
  derived_parent: '派生判据（随父）', derived_generic: '派生判据（自动）',
  missing: '未设判据', intentional_empty: '空判据（有意）',
};
// 手动覆盖的八档（值与 core `ARCHETYPE_BUDGETS` 同键）。中文名与 `ADAPTIVE_STRATEGIES.label` 一致，
//   但那份模块运行时要 pino/fs，故只能在此列一份；「按默认」= 空串，提交时写 null 清除覆盖。
// zx_20261213_3 S3：补 `ui`（界面交互）/ `design`（视觉设计）——形态扩容须穷举读取谓词，
//   渲染层这份是「用户手动改形态」的选项表：少一档，新形态就只能自动判出、不能被人工干预。
const ARCHETYPE_OVERRIDE_OPTIONS: Array<{ value: TaskArchetype; label: string }> = [
  { value: 'code', label: '编码实现' },
  { value: 'research', label: '调查研究' },
  { value: 'document', label: '文档生成' },
  { value: 'analysis', label: '数据分析' },
  { value: 'configuration', label: '配置管理' },
  { value: 'conversation', label: '对话交互' },
  { value: 'ui', label: '界面交互' },
  { value: 'design', label: '视觉设计' },
];
function toolNamesFromStr(s: string): string[] { const names: string[] = []; const re = /([a-z][a-z0-9_]*)\s*\(/g; let m: RegExpExecArray | null; while ((m = re.exec(s)) !== null && names.length < 4) { const n = m[1]!; if (!names.includes(n)) names.push(n); } return names; }

// zx_20260910_3 M1: 验收未核验成因码 → 人可读短语
// zx_20260915 P0-2(d)(维特根斯坦·意义即用法): 该词表**一处真源**——此前这里是 main 侧
// `UNVERIFIED_REASON_LABEL` 的手抄副本（注释自称"同义"，而那正是"名单与判据分家"本身）。
// 改为直接引 main 侧同一份（该模块只 `import type Database`，无运行时依赖，可跨端引入）；
// `Record<string,string>` 放宽索引类型仅因存量载荷的 reason 可能是已废弃的字符串。
const ACCEPTANCE_REASON_LABEL: Record<string, string> = UNVERIFIED_REASON_LABEL;

// E2 (2026-09-04_2): 任务"扬弃小结"——tasks:digest 返回的只读事实聚合
interface DigestInfo {
  taskId: string; status: string; steps: number; deviations: number; signals: number; memoryInjections: number;
  goalIdentified: boolean; quality: number | null; feedback?: string | null; tokens: number;
}
interface FamilyDigestSum { steps: number; deviations: number; signals: number; memoryInjections: number; failed: number; lowQuality: number }

function digestLineText(d: { status: string; steps: number; deviations: number; signals: number; memoryInjections: number; quality?: number | null; failed?: number }): string {
  // zx_20261208_4 S1：digest 的 `status` 与任务 `status` 同取值域，终态判断走同一份呈现模块。
  const df = presentTaskStatus(d.status).flags;
  const resolved = df.isCompleted ? '偏离已回正' : df.isFailed ? '未达终态·偏离待处理' : '偏离处理中';
  const parts = [
    `${d.steps} 步`,
    `偏离 ${d.deviations}（${resolved}）`,
    `记忆注入 ${d.memoryInjections}`,
    `执行信号 ${d.signals}`,
  ];
  if (d.failed) parts.push(`${d.failed} 子失败`);
  if (d.quality != null) parts.push(`质量 ${d.quality} 分`);
  return parts.join(' · ');
}

// zx_20261112_1 B4「诊」: 操作栏由 `taskActionLayout(status)` 派生主/次/危险三层——
//   每个状态至多一个主操作，"同一坐标换成反向动作"从结构上不再可能（暂停态的主操作就是「恢复」）。
//   D11/D13 的布局结论不变：实时块在操作栏**下方**，不限高、不块内滚动，随页面自然撑开。
/** 岗位注入条目类型的人话名（与 `core/positions.ts` 的 `POSITION_BLOCK_ITEM_KINDS` 同词）。 */
const POSITION_INJECT_KIND_LABEL: Record<string, string> = {
  description: '说明',
  rule: '规范',
  skill: '技能',
  knowledge: '知识',
  lesson: '经验',
};

/**
 * S2（方案 §5 S2 治 T10「标题行徽标过载」）：标题行**默认**徽标清单的上界常量。
 * 只留与「要不要我动手」直接相关的 6 类（米勒 7±2：标题行不超 6 枚，其余证据类徽标一律进 `showEvidence`）：
 *   status            状态（进行中/已完成/暂停…）           → `data-first-screen-badge="status"`
 *   exec              执行态（真执行体/排队/幽灵）           → `data-first-screen-badge="exec"`
 *   acceptance-failed 验收未达（「已完成」≠「已验收」）      → `data-first-screen-badge="acceptance-failed"`
 *   acceptance-waived 验收豁免（用户逐条豁免未达）           → `data-first-screen-badge="acceptance-waived"`
 *   model-downgraded  指定模型未采用（请求 → 实际）           → `data-first-screen-badge="model-downgraded"`
 *   release-ghost     幽灵执行体·需释放重排                  → 按钮「释放并重排」
 *
 * 预估/优先级/质量分/步数/成本/形态/拒绝/未落地/后补子任务等属**证据类**，收进 `showEvidence`，不进本清单。
 *
 * 纪律：新增默认徽标前先核对本清单 ≤ 6；受控回归 `scripts/rr_zx_20261211_5_s2.ts` 断言本清单长度 ≤ 6。
 */
export const TITLE_ROW_BADGES = [
  'status',
  'exec',
  'acceptance-failed',
  'acceptance-waived',
  'model-downgraded',
  'release-ghost',
] as const;

/**
 * zx_20261214_2 S2：核心信息「下一步」的动作直达——**只做滚动**，不新造动作。
 *
 * 为什么需要它：里程碑块在「过程」段、产出物在「证据」段，两者都在收起状态的 `<details>` 里；
 * 直接 `scrollIntoView` 只会滚到收起的段头，等于「点了个寂寞」。故先打开祖先 `details` 再滚
 * （与 `TaskStageNav` 用同一批锚点 id、同一个 `scrollIntoView`，不引入第二套跳转实现）。
 * 不写任何状态、不落偏好：一次跳转不改用户的展开档（`wa.collapseMode.*` 不动）。
 */
function jumpToStage(anchorId: string): void {
  const el = document.getElementById(anchorId);
  if (!el) return;
  const fold = el.closest('details');
  if (fold && !fold.open) fold.open = true;
  el.scrollIntoView({ behavior: 'smooth', block: 'start' });
}

export default function TaskDetailPage() {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  // zx_20260909 X1(就地成果抽屉): 产出 doc 行加"版本流详情"入口(deliverable.doc_drawer 门控), 与既有 preview(eye) 并存
  const settings = useSettings();
  const drawerOn = boolSetting(settings['deliverable.doc_drawer']);
  // zx_20260911_2 M4b(Q1): 验收徽标与列表/IM同受 show_acceptance 门控（同一开关两入口同效，不另立判据）
  const showAccD = boolSetting(settings['deliverable.show_acceptance']);
  // zx_20260909_1 M4(Z1 为之于未有): plan.link_at_create=false 隐藏新建表单"关联方案"下拉(仅留详情页事后关联)
  const linkOnZ = boolSetting(settings['plan.link_at_create']);
  const { open: openDeliv } = useDeliverableDrawer();
  // zx_20261208_4 S6「两档展开」：档位按**页面**持久化（`wa.collapseMode.TaskDetailPage`）。
  //   `null` = 用户没选过 ⇒ 四段仍按状态机默认展开（与改造前逐字一致）；选了才接管。
  const { collapseMode, setCollapseMode } = useCollapseMode('TaskDetailPage');
  const [projectName, setProjectName] = useState('');
  // zx_20261212_1 P3（A-F19b）：所属项目活跃时段窗口——pending 任务在时段外不会被自动扫描拉起，界面须显式提示。
  const [projRhythm, setProjRhythm] = useState<{ start: number; end: number } | null>(null);
  const projBudgetRef = useRef<{ max_tokens_per_task?: number; max_cost_usd_per_task?: number } | null>(null);
  const [taskList, setTaskList] = useState<TaskItem[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [task, setTask] = useState<TaskItem | null>(null);
  // zx_20261208_4 S1「一处真源」：本任务的**呈现结论**只算一次（纯函数、零副作用、零 IPC）。
  //   此后本页判定"算不算在跑 / 要不要开证据段 / 在不在等你"一律读 `statusView.flags.*`，
  //   显示状态词与色调一律读 `statusView.label` / `statusView.tone`——不再各写一遍逐状态比较式。
  //   ⚠ 布局容器分支（"这一段要不要画"）仍留在 JSX 原地，只是判据换成 flags，不搬组件。
  const statusView = presentTaskStatus(task?.status);
  // zx_20261107_1 B6: 「为什么选它」——`task:get` 回传的本次选型记录（旧任务无此键 ⇒ null，不渲染）。
  const [modelSelection, setModelSelection] = useState<ModelSelection | null>(null);
  // zx_20261213_4 B2（F1）：执行期补读当前模型（只读取型；实现见 `lib/model-selection-refresh`）。
  const modelRefresh = useModelSelectionRefresh(id, modelSelection, setModelSelection);
  // zx_20261105_1 M3: 归档时的判卷底账（`task:get` 从 `task-archive.ts` 唯一读点回传；非归档态不使用）。
  const [archivedSnap, setArchivedSnap] = useState<ArchivedSnapshotView | null>(null);
  // zx_20261105_1 M9: 归档因由与时刻——同一读点回传；无理由如实显示「未填写理由」，不编造。
  const [archiveReason, setArchiveReason] = useState<string | null>(null);
  const [archivedAt, setArchivedAt] = useState<string | null>(null);
  const [convs, setConvs] = useState<ConvItem[]>([]);
  const [delivs, setDelivs] = useState<DelivItem[]>([]);
  // zx_20261115_3 M2「归」：贡献账（本任务树写过、登记不在本树内的文件）与 0 产出的人话解释。
  const [claimedArtifacts, setClaimedArtifacts] = useState<Array<{ path: string | null; name: string; ownerTaskId: string | null; claimedByTaskId: string | null; deliverableId: string | null; exists: boolean }>>([]);
  const [artifactsNote, setArtifactsNote] = useState('');
  const [backfillBusy, setBackfillBusy] = useState(false);
  // zx_20261115_3 M6「简」：上下文成本账（七源 + 注入摘要）与读失败原因（三态分家）。
  const [contextLedger, setContextLedger] = useState<ContextLedgerView | null>(null);
  const [contextLedgerError, setContextLedgerError] = useState('');
  const [injectionSummary, setInjectionSummary] = useState<InjectionSummaryRow[]>([]);
  const [roiBudget, setRoiBudget] = useState<RoiBudgetView | null>(null); const [contextCompress, setContextCompress] = useState<ContextCompressStatsView | null>(null); // zx_20261204_11 B：压缩层账（shadow/on）；旧任务无键 ⇒ null，不补 0。
  // zx_20261115_3 M2：两处 `task:get` 读点同一次写入（刷新与首次加载不各写各的）。
  function applyClaimedArtifacts(d: { claimedArtifacts?: typeof claimedArtifacts; artifactsNote?: string }): void {
    setClaimedArtifacts(d.claimedArtifacts || []);
    setArtifactsNote(String(d.artifactsNote || ''));
  }
  // zx_20261115_3 M6：两处 `task:get` 读点同一次写入上下文账（缺键 = 未记录，错误单独带出）。
  function applyContextLedger(d: { contextLedger?: ContextLedgerView | null; contextLedgerError?: string; injectionSummary?: InjectionSummaryRow[]; roiBudget?: RoiBudgetView | null; contextCompress?: ContextCompressStatsView | null }): void {
    setContextLedger(d.contextLedger ?? null);
    setContextLedgerError(String(d.contextLedgerError || ''));
    setInjectionSummary(Array.isArray(d.injectionSummary) ? d.injectionSummary : []);
    setRoiBudget(d.roiBudget ?? null); setContextCompress(d.contextCompress ?? null); // zx_20261204_11 B
  }
  // zx_20260930 M4-2: 对话与成果两列表各自**真分页**（`task:get` 的 `convLimit/convOffset` 与
  //   `delivLimit/delivOffset`，另回 `conversationsTotal`/`deliverablesTotal`）。
  //   `*Total` 是**服务端全量口径**：真库对话链已 2.6 万行，只印"已加载的条数"会把"还没取"
  //   说成"就这么多"（同一页的"统计"格子与折叠头都写的是"有多少条"）。
  const [convTotal, setConvTotal] = useState(0);
  const [delivTotal, setDelivTotal] = useState(0);
  const [convExhausted, setConvExhausted] = useState(true);
  const [delivExhausted, setDelivExhausted] = useState(true);
  const [convMoreBusy, setConvMoreBusy] = useState(false); const [delivMoreBusy, setDelivMoreBusy] = useState(false);
  // zx_20260906_1 3e: 本任务已退休(重试旧版)成果计数——task:get 回传，消除"当前成果空=无成果"的信息差
  const [retiredCount, setRetiredCount] = useState(0);
  // zx_20261023_5 批一: 派单理由三行（读不到就整块不显示，不猜"能不能派"）。
  const [dispatchView, setDispatchView] = useState<DispatchReasonView | null>(null);
  // zx_20261112_2 B1：本次建单的派发结局（已派/未派/外派未成）；旧任务无此键 ⇒ null，不显示。
  const [dispatchDecision, setDispatchDecision] = useState<{ attempted: boolean; ok: boolean; reason: string; label: string; nodeId?: string; mode?: 'readonly-remote'; repoUrl?: string; repoRef?: string; at: string } | null>(null);
  // zx_20261106_3 B5「见」: 本任务若已外派，远端进度快照（只在读回时抄，收口后不装活）。
  const [selfRemoteProgress, setSelfRemoteProgress] = useState<NodeRequestProgress | null>(null);
  // 「没读到」与「对端没上报」是两件事——前者须如实说"尚未读回"，不得混成"没有进度"。
  const [selfRemotePulled, setSelfRemotePulled] = useState(false);
  // zx_20261110_2 B7「见」: 执行态四态 + 最后进展/已卡时长（都由 main 派生，随 `task:get` 回传）。
  const [execState, setExecState] = useState<{ state: string; reason: string } | null>(null);
  // zx_20261210_1 S3（I2）：执行耗时起点（首个 executing 事件，由 task:get 只读派生）。
  const [execStartedAt, setExecStartedAt] = useState<string | null>(null);
  const [lastProgressAt, setLastProgressAt] = useState<string | null>(null);
  const [stuckMs, setStuckMs] = useState<number | null>(null);
  const [pendingJobAgeMs, setPendingJobAgeMs] = useState<number | null>(null);
  // zx_20261117_1 M5「接」：已完成父任务下的后补子任务数（只读；>0 时头部提示"父结论未重算"）。
  const [childrenAfterCompletion, setChildrenAfterCompletion] = useState(0);
  // zx_20261112_1 B2「任」: 指派岗位（main 读时派生 id/name/enabled）；未指派即为 null，头部写「未指派岗位」。
  const [positionView, setPositionView] = useState<{ id: string; name: string; enabled: boolean; missing?: boolean } | null>(null);
  // zx_20261120_3 M2：来源（无岗位也有：none/legacy/remote）。
  const [positionSource, setPositionSource] = useState<{ source: string; parentTaskId?: string } | null>(null);
  // zx_20261203_3：团队工作流角色位（命中 / 未启用回落）。
  const [positionStep, setPositionStep] = useState<{ role: string; missing?: boolean } | null>(null);
  // zx_20261122_3 M3「随」：跨机派来的任务——随单知识（main 已清洗并带人话类目名）。
  const [dispatchKnowledge, setDispatchKnowledge] = useState<Array<{ kind: string; kindLabel: string; text: string }>>([]);
  const [dispatchKnowledgeFrom, setDispatchKnowledgeFrom] = useState<string | null>(null);
  // zx_20261122_3 M5「账·见」：待派任务“将随单带出什么”（与真发同一函数）。
  const [dispatchPreview, setDispatchPreview] = useState<{
    gate: { teamUnlocked: boolean; teamReason: string | null; projectEnabled: boolean; projectReadable: boolean; carryable: boolean; reason: string };
    cards: Array<{ kind: string; kindLabel: string; text: string }>;
  } | null>(null);
  // zx_20261121_3 M2「用·地」：本任务自己的待审岗位经验——**只在确有本任务候选时出现**；
  //   读失败如实显示（不当作 0）。
  const [pendingLessons, setPendingLessons] = useState<InboxGroup<LessonItem> | null>(null);
  // zx_20261208_4 S1（同一口径：能命名就命名）：岗位经验候选的**读取态**（`ok`/`error`）与任务状态是
  //   **两个取值域**，故不并入 `presentTaskStatus`；这里按"有 count 的是 ok 支 / 有 error 的是失败支"
  //   直接取两支（TS 用 `in` 收窄），页面里不再散写逐条比较。
  const lessonsOk = pendingLessons && 'count' in pendingLessons ? pendingLessons : null;
  const lessonsErr = pendingLessons && 'error' in pendingLessons ? pendingLessons : null;
  const [lessonBusy, setLessonBusy] = useState('');
  const [lessonNotice, setLessonNotice] = useState('');
  // zx_20261115_4 M1「岗」：补派/改派——本项目可用岗位候选 + 正在保存。
  //   此前只能建单时选一次，"当时没选"就永远补不上（真库 362 单只有 1 单带岗位）。
  const [posOptions, setPosOptions] = useState<Array<{ id: string; name: string }>>([]);
  // zx_20261124_2「岗·单」：建单建议岗位（只读；点击才成为显式指派）。
  const [suggestedPositions, setSuggestedPositions] = useState<Array<{ positionId: string; name: string; score: number; matched: string[]; reason: string }>>([]);
  const [pickedPositionId, setPickedPositionId] = useState('');
  const [posSaving, setPosSaving] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [showCreate, setShowCreate] = useState(false);
  // zx_20261105_1 M9: 建单弹窗的两条来路——「新建子任务」（挂在当前任务下）与「以原题面新建」
  //   （照归档原题面另起一单，挂原任务原来的父级、不复活原任务）。父级/项目一律由此上下文给出，
  //   不在 `handleCreate` 里各自手拼。
  const [createCtx, setCreateCtx] = useState<{ mode: 'child' | 'archive'; projectId?: string; parentTaskId?: string | null; parentTitle?: string }>({ mode: 'child' });
  const [newTask, setNewTask] = useState({ title: '', description: '', acceptance_criteria: '', planTaskId: '', deadlineAt: '', permissionScope: '', deliverableFormat: '' }); useScopePrefill(showCreate, newTask, setNewTask); const [newTaskModel, setNewTaskModel] = useState<string>(AUTO_MODEL_CHOICE);
  // M4：no_criteria 面板的补填草稿（只存输入，提交走既有 task:update）
  const [criteriaDraft, setCriteriaDraft] = useState('');
  // zx_20261105_1 M7：判据候选——详情回传（引擎登记 + 文本推导）；子任务建单弹窗另有实时候选。
  const [suggestedCriteria, setSuggestedCriteria] = useState<string[]>([]);
  const [createSuggestions, setCreateSuggestions] = useState<string[]>([]);
  // zx_20260914 M0.6: 子任务创建同样两层——在途标志（体验）+ 本次表单会话的幂等键（判据层输入）。
  const [creating, setCreating] = useState(false);
  const createReqIdRef = useRef('');
  // 一次表单会话 = 一次用户意图 ⇒ 打开面板时生成一个键，会话内所有提交共用它（与任务页同尺）。
  useEffect(() => { if (showCreate) createReqIdRef.current = newClientRequestId(); }, [showCreate]);
  // zx_20261124_2「岗·单」：关闭弹窗时清掉未采纳的岗位建议（下一个会话从零开始）。
  useEffect(() => { if (!showCreate) { setPickedPositionId(''); setSuggestedPositions([]); } }, [showCreate]);
  // zx_20261105_1 M7：子任务建单的判据候选——防抖取纯函数结果，只提示。
  useEffect(() => {
    if (!showCreate) { setCreateSuggestions([]); return; }
    const timer = window.setTimeout(() => {
      tasks.suggestCriteria(newTask.title, newTask.description)
        .then((rows) => setCreateSuggestions(Array.isArray(rows) ? rows : []))
        .catch(() => setCreateSuggestions([]));
    }, 300);
    return () => window.clearTimeout(timer);
  }, [showCreate, newTask.title, newTask.description]);
  // zx_20261124_2「岗·单」：建子任务时，父任务无岗位才给建议（只建议；点击才成为显式指派）。
  useEffect(() => {
    if (!showCreate || positionView || !task?.project_id || !newTask.title.trim()) { setSuggestedPositions([]); return; }
    let alive = true;
    const timer = window.setTimeout(() => {
      positionsApi.suggest(task.project_id, newTask.title, newTask.description)
        .then((r) => { if (alive) setSuggestedPositions(Array.isArray(r.suggestions) ? r.suggestions : []); })
        .catch(() => { if (alive) setSuggestedPositions([]); });
    }, 350);
    return () => { alive = false; window.clearTimeout(timer); };
  }, [showCreate, positionView, task?.project_id, newTask.title, newTask.description]);
  const [stepInfo, setStepInfo] = useState('');
  const [events, setEvents] = useState<Array<Record<string, unknown>>>([]);
  const [showContext, setShowContext] = useState(false);
  const [ctxForm, setCtxForm] = useState({ max_tokens_per_task: '', max_cost_usd_per_task: '' });
  const [similarTasks, setSimilarTasks] = useState<Array<Record<string, unknown>>>([]);
  const [showReply, setShowReply] = useState(false);
  const [replyText, setReplyText] = useState(''); const [awaitPicked, setAwaitPicked] = useState<string[]>([]); // zx_20261216_4 S6：多选 ask_user 已勾选项
  // zx_20261118_2 M5「豁」：逐条验收豁免的页内裁定弹窗（理由必填；不自动收口）。
  const [waiveTarget, setWaiveTarget] = useState<{ criteria: string[] } | null>(null);
  const [waiveReason, setWaiveReason] = useState('');
  // zx_20260923 M7-c（G15）: 暂停横幅内在联附言（与模态框的 replyText **各管各的**，互不串）
  const [bannerReply, setBannerReply] = useState('');
  // zx_20260910_1 M4: 应答提交中——按钮禁用防连点重复提交（main 侧另有幂等判据兜底，此为界面侧第一道）
  const [submitting, setSubmitting] = useState(false);
  // zx_20261018_3 D7（组2 实机照出）：操作栏的「暂停」与「恢复」在同一槽位——状态一翻，同一坐标的
  //   按钮就换成了反向动作；一次双击/延迟点击会「第一下暂停、第二下恢复」，用户的暂停就这样失效了。
  //   提交期 + 700ms 冷却内，所有状态动作统一锁死（`actionBusyRef` 同步挡第二击，`actionCooldown` 管按钮禁用）。
  const [actionCooldown, setActionCooldown] = useState(false);
  const actionBusyRef = useRef(false);
  const cooldownTimerRef = useRef<number | undefined>(undefined);
  const actionLocked = submitting || actionCooldown;
  function lockActionsFor(ms = 700): void {
    setActionCooldown(true);
    if (cooldownTimerRef.current !== undefined) window.clearTimeout(cooldownTimerRef.current);
    cooldownTimerRef.current = window.setTimeout(() => {
      actionBusyRef.current = false;
      setActionCooldown(false);
      cooldownTimerRef.current = undefined;
    }, ms);
  }
  // 同步挡第二击：`submitting` 是 React state，同一事件循环里的第二下仍会读到旧值，故先用 ref 挡住。
  function beginAction(): boolean {
    if (actionBusyRef.current) return false;
    actionBusyRef.current = true;
    setSubmitting(true);
    return true;
  }
  function endAction(): void {
    setSubmitting(false);
    lockActionsFor();
  }
  useEffect(() => () => { if (cooldownTimerRef.current !== undefined) window.clearTimeout(cooldownTimerRef.current); }, []);
  const [showInject, setShowInject] = useState(false);
  const [injectText, setInjectText] = useState('');
  // zx_20261112_1 B4「诊」: 「更多操作」折叠（次要动作仍可达）+ 子任务树的折叠集合。
  const [showActionMenu, setShowActionMenu] = useState(false); const [showEvidence, setShowEvidence] = useState(false);
  const [collapsedChildren, setCollapsedChildren] = useState<Set<string>>(new Set());
  const [fileStream, setFileStream] = useState<Array<Record<string, unknown>>>([]);
  // zx_20261118_1 「回」: 完成态回放的文件事件总数（> 显示条数时如实标「共 N 条」）
  const [fileTotal, setFileTotal] = useState(0);
  const [stepStream, setStepStream] = useState<Array<Record<string, unknown>>>([]);
  const [liveStatus, setLiveStatus] = useState<Record<string, unknown> | null>(null);
  // zx_20260906 批4 (4b): 长任务心跳——长单步(≥30s)执行时 step_finished 未达，靠 task.heartbeat 更新活跃脉冲，界面不再"伪冻结"
  const [heartbeat, setHeartbeat] = useState<{ ts: number; elapsedSec: number; tokens: number } | null>(null);
  const [memoryInjection, setMemoryInjection] = useState<Array<Record<string, unknown>>>([]);
  // B1 (2026-09-03_1): 方案里程碑（若本任务为方案/规划任务）
  // zx_20261127_11 B4「扫」：重新扫描方案文档补登里程碑（此前只有 IPC、没有 GUI 入口）
  // zx_20260909 续跑(规划→独立实施): 实施任务"关联方案"(projPlans 当前标题) + 方案面板"选落地任务"(统一 TaskPickerDialog) + 本地重载 tick
  // C2 (2026-09-04): 子任务族验收（父任务视角：全子状态/质量/token）
  // zx_20261011_4 M4: 每子可带 `remote`（已外派 = 派给谁 · 相位 · 回传摘要）；键名/判据真源在 main。
  // zx_20261112_1 B4「诊」: `parent_task_id` 随 `tasks:children` 回传（已是整棵子树），用于成树。
  const [familyChildren, setFamilyChildren] = useState<Array<{ id: string; title: string; status: string; parent_task_id?: string | null; score?: number | null; tokens?: number | null; acceptanceSource?: AcceptanceSource | null; remote?: RemoteTaskBadge | null; isSubagent?: boolean; subagentResult?: SubagentResultView | null; archiveReason?: string | null; archivedAt?: string | null; goalAchieved?: number | null; goalEvidence?: string | null; positionDiff?: { applied: boolean; suggestedPositionId: string | null } | null }>>([]);
  // zx_20261011_4 M4: 外派徽标下钻（展开哪一子的远端摘要）+ 节点名解析表（台账一次取，取不到回落 nodeId 前 8 位）。
  const [openRemote, setOpenRemote] = useState<string | null>(null);
  const [nodeNames, setNodeNames] = useState<Record<string, string>>({});
  // B2 (2026-09-04_2): 父任务订阅子任务事件 —— 子推进带 + 族卡实时（不污染父执行流）
  const childIdsRef = useRef<Array<{ id: string; title: string }>>([]);
  const [childProg, setChildProg] = useState<{ id: string; title: string; status: string; step?: number; text?: string } | null>(null);
  useEffect(() => { childIdsRef.current = familyChildren.map((c) => ({ id: c.id, title: c.title })); }, [familyChildren]);
  // B2 (2026-09-04_1): 本实施任务所属方案里程碑（标题 M\d 前缀）
  const [ownMs, setOwnMs] = useState<Array<{ plan_task_id: string; milestone: string; status: string }>>([]);
  const [goalInfo, setGoalInfo] = useState<{ goal: string; success_criteria: string; investigate: string[]; principalContradiction: string } | null>(null);
  const [signalStream, setSignalStream] = useState<Array<Record<string, unknown>>>([]);
  // zx_20260911_2 M4b(Q2): 预览载荷补 file_exists/version——磁盘文件缺失时不得用快照冒充"当前内容"（与抽屉同口径）
  const [delivPreview, setDelivPreview] = useState<{ name: string; type: string; content: string; filePath?: string; fileExists?: boolean; version?: number } | null>(null);
  // zx_20261125_1 补「屏」：任务详情就地预览与成果页/抽屉同一交互——全屏、Esc 分层、关闭重置。
  const [delivPreviewFull, setDelivPreviewFull] = useState(false);
  const closeDelivPreview = () => { setDelivPreview(null); setDelivPreviewFull(false); };
  useEffect(() => {
    if (!delivPreview) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      if (delivPreviewFull) { e.preventDefault(); setDelivPreviewFull(false); return; }
      closeDelivPreview();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [delivPreview, delivPreviewFull]);
  const [retrospective, setRetrospective] = useState<Array<{ content: string; created_at: string; structured?: { plan?: string; delta?: string; lesson?: string; action?: string; reusable?: boolean } }>>([]);
  const [taskEstimate, setTaskEstimate] = useState<{ tokens: number; steps: number; basedOn: number } | null>(null);
  const [showGoalEdit, setShowGoalEdit] = useState(false);
  const [goalEditText, setGoalEditText] = useState('');
  // D1/D5: 执行中「AI 思考中」阶段指示（基于最近步骤事件时间）+ 实时时钟刷新
  const [thinkingSince, setThinkingSince] = useState(0);
  // S6（方案 §4.3.4）：执行中每秒时钟改走**共用钟**（原先本页自开 1s `setInterval`）。
  //   只有执行中才走表（其余状态冻结在挂载时刻，与原语义一致：非执行态没有"已思考多久"要看）。
  const nowTick = useNowTick(1_000, statusView.flags.isRunningNow);
  // D3 (2026-09-02): token 级流式——当前步实时生成文本缓冲（task.step_streaming 逐 token 累积，step_finished 清空）
  const [streamingText, setStreamingText] = useState('');
  // CoT (2026-09-03): 推理模型思考过程缓冲（reasoningDelta 累积，step_finished 清空）
  const [streamingReasoning, setStreamingReasoning] = useState(''); const [streamingTool, setStreamingTool] = useState<{ name: string; args: string } | null>(null);
  // zx_20261107_1 B7: 流式**合批**——逐 token `setState` 会把 React 压满（高频渲染、主线程抖动）。
  //   事件只写入 ref 缓冲，~100ms 落一次展示态；step_finished / 状态切换 / 卸载时清缓冲与定时器。
  //   上限仍是 4000 / 8000 字符（与改前同一口径）。
  const streamTextBufRef = useRef('');
  const streamReasoningBufRef = useRef('');
  const streamFlushTimerRef = useRef<number | undefined>(undefined);
  const flushStreamBuf = () => {
    streamFlushTimerRef.current = undefined;
    if (streamTextBufRef.current) {
      const t = streamTextBufRef.current;
      streamTextBufRef.current = '';
      setStreamingText(prev => (prev + t).slice(-4000));
    }
    if (streamReasoningBufRef.current) {
      const r = streamReasoningBufRef.current;
      streamReasoningBufRef.current = '';
      setStreamingReasoning(prev => (prev + r).slice(-8000));
    }
  };
  const clearStreamBuf = () => {
    streamTextBufRef.current = '';
    streamReasoningBufRef.current = '';
    if (streamFlushTimerRef.current !== undefined) {
      window.clearTimeout(streamFlushTimerRef.current);
      streamFlushTimerRef.current = undefined;
    }
  };
  useEffect(() => () => clearStreamBuf(), []); // eslint-disable-line react-hooks/exhaustive-deps
  const [showThinking, setShowThinking] = useState(true); // CoT: 思考块默认展开
  // zx_20260923_1 M3: 「产出物」「对话历史」默认折叠（道德经·四十八章「为道日损」——详情页 15 个区块全铺开，
  //   用户每次都要长距滚动）。**只改默认可见性，不删功能**；两块各自独立，不互相牵连。
  // zx_20261107_1 B9: 产出物的折叠态随块搬进 `TaskArtifacts`（块内私有）；对话历史的仍在本页。
  const [showConvs, setShowConvs] = useState(false);
  // zx_20260924 M7: 「本次附件」同属"默认折叠"一族（同上 M3 的由头）。
  // zx_20261207_3 S2：附件/岗位注入的折叠态改由 `<details>` 自持（`FoldHead` 统一），页面不再持有 showAtts/showPosInject。
  // zx_20260924 §2c（用户点名）: 「记忆注入」「事件时间线」并入同一族——理由与 M3 一字不差：
  //   详情页区块全铺开时用户每次都要长距滚动。**只改默认可见性，块内逐字不动**。
  // S3：记忆注入块的折叠态已随块迁入 `TaskMemoryInjectCard`（默认展开焦点 7 条），页面不再持有 showMem。
  // zx_20261113_1 B3「用」: 岗位注入明细（本次上下文真带了哪几条岗位知识）。
  const [showEvents, setShowEvents] = useState(false);
  // zx_20261105_1 M6: 运行证据默认折叠（与上族同由头），头部常显「共 N 条 · 被拒 M 条」——
  //   验证者若在结论里写"无 shell"，人可在此逐条对照真实拒绝原因。
  const [runtimeEvidence, setRuntimeEvidence] = useState<RuntimeEvidenceView[]>([]);
  const [showRunEvidence, setShowRunEvidence] = useState(false);

  // zx_20261202_5 S4：切任务/首次进入不恢复旧滚动（应回顶部）；事件驱动的刷新才保持位置。
  useEffect(() => { if (id) loadProject({ preserveScroll: false }); }, [id]); // eslint-disable-line react-hooks/exhaustive-deps
  // zx_20261220_3 S5：全局 60s 兜底（漏事件/IM 答复等场景最迟 60s 对齐）。
  useAppEventRefresher(() => { if (id) void loadProject(); });

  // D1: 执行中每秒刷新时钟，驱动「AI 思考中…」耗时指示
  // S6：已由上面的 `useNowTick` 承担（共用钟），此处不再自开 `setInterval`。

  // Phase 2.1: 订阅任务事件实时更新（无需手动刷新）+ Phase 1 文件变更实时累积
  const activeTaskId = task?.id || id; useLiveProgress(activeTaskId, task?.status, setLastProgressAt);
  useEffect(() => {
    setFileStream([]);
    setFileTotal(0);
    setStepStream([]);
    setLiveStatus(null);
    setMemoryInjection([]);
    setGoalInfo(null);
    setSignalStream([]);
    setHeartbeat(null);
    if (!window.electronAPI?.onTaskEvent || !activeTaskId) return;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const unsubscribe = window.electronAPI.onTaskEvent((event) => {
      // B2 (2026-09-04_2): 子任务事件 → 父页实时（子推进带 + 族验收卡刷新），不污染父执行流
      const rawEventId = event.taskId ?? event.task_id;
      if (rawEventId && rawEventId !== activeTaskId) {
        const child = childIdsRef.current.find((c) => c.id === rawEventId);
        if (child) {
          if (event.type === 'task.status_changed') {
            const ns = String(event.newStatus || event.new_status || '');
            if (ns === 'executing' || ns === 'running') setChildProg({ id: child.id, title: child.title, status: ns });
            else setChildProg((p) => (p && p.id === child.id ? null : p));
          } else if (event.type === 'task.step_finished') {
            setChildProg({ id: child.id, title: child.title, status: 'running', step: event.step, text: String(event.text || '').slice(0, 60) });
          }
          if (event.type !== 'task.step_streaming') {
            if (timer) clearTimeout(timer);
            timer = setTimeout(() => { refreshChildrenRef.current(); }, 300);
          }
          return;
        }
      }
      // 仅响应当前任务的更新
      if (event.taskId === activeTaskId || event.task_id === activeTaskId) {
        // 新鲜执行开始（executing）→ 清空实时流，避免重跑/恢复时残留旧步骤（不 return，仍走下方 loadProject 刷新状态）
        // zx_20261208_4 S1：事件的 `newStatus`/`new_status` 与任务 `status` **同取值域**，判据走同一份呈现模块。
        if (event.type === 'task.status_changed' && presentTaskStatus(event.newStatus ?? event.new_status).flags.isExecuting) {
          setStepStream([]);
          setLiveStatus(null);
          setMemoryInjection([]);
          setGoalInfo(null);
          setSignalStream([]);
          setHeartbeat(null);
          setThinkingSince(Date.now());
          clearStreamBuf();
          setStreamingText('');
          setStreamingReasoning(''); setStreamingTool(null);
        }
        // zx_20260906 批4 (4b): 消费 task.heartbeat（main 对 running ai-task/resume 每 ~20s 发一次）——
        // 仅刷新活跃脉冲与任务时长指示，不触发整表刷新；长单步执行中界面持续"呼吸"不伪冻结
        if (event.type === 'task.heartbeat') {
          setHeartbeat({ ts: Date.now(), elapsedSec: Number(event.heartbeatElapsedSec) || 0, tokens: Number(event.tokens) || 0 });
          return;
        }
        // D3: 状态切换实时反馈——乐观更新当前任务状态（不等防抖全量刷新）
        if (event.type === 'task.status_changed' && event.taskId === activeTaskId) {
          const ns = String(event.newStatus || event.new_status || '');
          if (ns) {
            if (ns === 'executing' || ns === 'running') modelRefresh.onExecuting();
            setTask(prev => mergeStatusEvent(prev, activeTaskId, ns, event.reason, event.note));
            // zx_20261202_6 S3：状态词翻牌时**同步翻执行态徽标**——否则「追加输入」恢复后，
            //   徽标停在 resume 那一刻读到的 `queued`（已排队），要手点刷新才变。
            const es = execStateOnStatusEvent(ns);
            if (es) setExecState(es);
            // 离开执行态（完成/失败/暂停）→ 清空实时流式缓冲（含未落地的合批尾巴）
            if (ns !== 'executing' && ns !== 'running') { clearStreamBuf(); setStreamingText(''); setStreamingReasoning(''); setStreamingTool(null); }
            if (ns === 'completed' || ns === 'failed' || ns === 'archived' || ns === 'paused' || ns === 'pending') {
              if (timer) clearTimeout(timer);
              timer = setTimeout(() => void loadProject(), 300);
            }
          }
          return;
        }
        // zx_20261220_3 S5：答复落账（IM/GUI）⇒ 防抖重拉（会话行/等待横幅即时对齐）。
        if (event.type === 'task.answer_recorded') {
          if (timer) clearTimeout(timer);
          timer = setTimeout(() => void loadProject(), 200);
          return;
        }
        // D3 (2026-09-02): token 级流式——累积到当前步实时缓冲（不触发整表刷新）。
        // zx_20261107_1 B7: 不再逐 token setState；写 ref 缓冲，~100ms 合批落一次展示态。
        if (event.type === 'task.step_streaming') {
          const delta = String(event.textDelta || '');
          if (delta) streamTextBufRef.current = (streamTextBufRef.current + delta).slice(-4000);
          // CoT: 推理思考过程增量（与输出文本分缓冲累积）
          const rdelta = String(event.reasoningDelta || '');
          if (rdelta) streamReasoningBufRef.current = (streamReasoningBufRef.current + rdelta).slice(-8000); const td = event.toolDelta; if (td && td.name) setStreamingTool({ name: String(td.name), args: String(td.args || '') });
          if (streamFlushTimerRef.current === undefined) {
            streamFlushTimerRef.current = window.setTimeout(flushStreamBuf, 100);
          }
          return;
        }
        // 文件变更事件：实时累积到活动流；zx_20260906 批1——携带 deliverableId 的文件事件（产出物落库）
        // zx_20261202_5 S4：**只轻刷产出物卡**（不再整页 loadProject）——执行期每个文件事件
        //   都会带 deliverableId，旧实现因此反复整页重拉、列表被重置、界面像自动刷新。
        if (event.type === 'file.created' || event.type === 'file.updated' || event.type === 'file.edited') {
          setFileStream(prev => [...prev.slice(-199), { ...event, ts: Date.now() }]);
          if (event.deliverableId) { if (timer) clearTimeout(timer); timer = setTimeout(() => void refreshDeliverablesLight(), 700); }
          return;
        }
        // S4：产出物登记/状态变化 ⇒ 只刷产出物卡（轻量），不整页重拉。
        if (event.type === 'deliverable.registered' || event.type === 'deliverable.status_changed') {
          if (timer) clearTimeout(timer);
          timer = setTimeout(() => void refreshDeliverablesLight(), 300);
          return;
        }
        // S4：任务终态/验收豁免才值得整页刷新一次（拿到摘要/收口账）；执行中不再因状态跳变整页重拉。
        if (event.type === 'task.completed' || event.type === 'task.failed' || event.type === 'task.acceptance_waived') {
          if (timer) clearTimeout(timer);
          timer = setTimeout(() => void loadProject(), 300);
          return;
        }
        // zx_20261214_2 S3：把事件本身交给补读判定——「还没选型」与「已有选型但这一步换了路」
        //   （重试升档 / 闪档回落）都补读，其余按档路由不补读（防每步重读的 IPC 浪费）。
        if (event.type === 'task.step_model') { modelRefresh.onStepModel(event); return; }
        // Phase A: 逐步执行事件实时累积（过程可见，不触发全量刷新）
        if (event.type === 'task.step_finished') {
          setStepStream(prev => [...prev.slice(-199), { ...event, ts: Date.now() }]);
          // E1 (2026-09-04_2): 附累计预算 band/ratio——驱动预算带"质变点"脉冲
          setLiveStatus({ step: event.step, totalTokens: event.totalTokens, toolCalls: event.toolCalls, text: event.text, duration_ms: event.duration_ms, token_delta: event.token_delta, toolOk: event.toolOk, budgetRatio: event.budgetRatio, budgetBand: event.budgetBand, budgetMaxTokens: event.budgetMaxTokens, contextWaterPct: event.contextWaterPct, estBiasPct: event.estBiasPct });
          setThinkingSince(Date.now());
          clearStreamBuf();  // 本步已完成：未落地的合批尾巴一并丢弃（其文本已落库）
          setStreamingText('');  // 本步已完成，其实时文本已落库，清空流式缓冲（下一步生成前界面回落思考中态）
          setStreamingReasoning(''); setStreamingTool(null);  // CoT: 本步思考已结束，清空思考缓冲
          return;
        }
        // Phase B: 记忆注入可视化（任务识别依据透出）
        if (event.type === 'task.memory_injected') {
          setMemoryInjection(Array.isArray(event.memories) ? event.memories as Record<string, unknown>[] : []);
          return;
        }
        // Phase A (2026-08-28 zx_1): 任务目标显性化（核心目标/成功标准/待调查项/主要矛盾透出）
        if (event.type === 'task.goal_identified') {
          setGoalInfo({
            goal: String(event.goal || ''),
            success_criteria: String(event.success_criteria || ''),
            investigate: Array.isArray(event.investigate) ? event.investigate as string[] : [],
            principalContradiction: String(event.principalContradiction || ''),
          });
          return;
        }
        // Phase B (2026-08-28 zx_5 时序修复): 任务执行预估实时透出（避免 status_changed 竞态导致预估不可见）
        if (event.type === 'task.estimated') {
          setTaskEstimate({ tokens: Number(event.tokens) || 0, steps: Number(event.steps) || 0, basedOn: Number(event.basedOn) || 0 });
          return;
        }
        // Phase B (2026-08-28 zx_1): 目标达成监控信号实时累积（偏离/风险/复杂度/早停）
        if (event.type === 'task.goal_deviation' || event.type === 'task.execution_signal') {
          setSignalStream(prev => [...prev.slice(-99), { ...event, ts: Date.now() }]);
          return;
        }
        // zx_20260910_1 M1: 「等待输入」只保留一处呈现——事件到达即触发重载，由 ctxJson.awaiting_input（真源）驱动横幅，
        //   不再本地累积第二块卡片（两块源于同一暂停，是重复呈现的根因）
        if (event.type === 'task.awaiting_input') {
          if (timer) clearTimeout(timer);
          timer = setTimeout(() => loadProject(), 300);
          return;
        }
        // zx_20261202_5 S4：**取消“其他事件一律整页刷新”的兜底**。
        //   旧兜底会把未显式处理的事件都变成一次 loadProject（8+ IPC、列表重置、滚动回顶）；
        //   现只保留上面显式的结构性事件（awaiting_input / 终态 / 验收豁免）。
      }
    });
    return () => { if (timer) clearTimeout(timer); clearStreamBuf(); unsubscribe(); };
  }, [activeTaskId]);

  // B2 (2026-09-03): 执行事件回放——非运行态任务刷新后从 wa_event_log 恢复步骤/健康信号（防"刷新即丢"）
  useEffect(() => {
    const st = task?.status;
    if (!task?.id) return;
    if (st === 'running' || st === 'executing' || st === 'pending' || st === 'planning' || st === 'preparing') return;
    // zx_20261118_1 修（审查 Important #1）：原 `if (stepStream.length > 0) return;` 把**文件回放**也挡掉了——
    //   实时视图只收到"打开页面之后"的事件，若用户开着详情页看任务跑完，之前落盘的变更永远补不回来
    //   （171 条只剩打开后的几条，甚至整块消失）。步骤/信号仍按"本会话已实时捕获则不重复"，
    //   文件回放则**不受此门限制**：终态以事件日志的最近 200 条为准，实时清单仅作回放失败时的兜底。
    const needSteps = stepStream.length === 0;
    let cancelled = false;
    invoke<{ steps?: Array<Record<string, unknown>>; signals?: Array<{ type: string; signalType?: string; level?: string; message: string; occurred_at: string }>; files?: Array<Record<string, unknown>>; fileTotal?: number }>('events:taskReplay', task.id)
      .then((r) => {
        if (cancelled || !r) return;
        if (needSteps) {
          if (Array.isArray(r.steps) && r.steps.length > 0) {
            setStepStream(r.steps.map((s) => ({ ...s, ts: Date.now() })));
          }
          if (Array.isArray(r.signals) && r.signals.length > 0) {
            setSignalStream(r.signals.map((s) => ({ type: s.type, signalType: s.signalType || '', level: s.level || 'info', message: s.message, ts: Date.now() })));
          }
        }
        // zx_20261118_1 「回」: 完成/失败/暂停后再进详情页——从事件日志回放文件变更。
        //   终态取日志窗口（最近 200 条）为准：日志不可变且是超集；本会话实时清单更长时保留（回放失败兜底）。
        const files = Array.isArray(r.files) ? r.files : [];
        if (files.length > 0) {
          setFileStream(prev => files.length >= prev.length ? files.map(f => ({ ...f, ts: Date.now() })) : prev);
          setFileTotal(typeof r.fileTotal === 'number' ? Math.max(r.fileTotal, files.length) : files.length);
        }
      })
      .catch((e) => { if (!cancelled) reportLoad('步骤回放', e); });
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [task?.id, task?.status, stepStream.length]);

  // zx_20261023_5 批一: 派单理由（只在 pending 有意义——已开跑/终态的任务不谈"要不要外派"）。
  useEffect(() => {
    if (!task?.id || !statusView.flags.isPending) { setDispatchView(null); return; }
    let cancelled = false;
    tasks.dispatchReason(task.id)
      .then((r) => { if (!cancelled) setDispatchView(r); })
      .catch(() => { if (!cancelled) setDispatchView(null); });
    return () => { cancelled = true; };
  }, [task?.id, task?.status]);

  // zx_20261106_3 B5「见」: 本任务已外派且未回传 ⇒ 有界读回远端进度（`nodes:dispatch-result`
  //   读回时顺手刷新 main 侧进度缓存）。收口/无外派即停——不拿陈旧进度装活。
  const selfRemote = (() => {
    try {
      const c = JSON.parse(task?.context_json || '{}') as Record<string, unknown>;
      const s = (k: string): string => (typeof c[k] === 'string' ? (c[k] as string) : '');
      return { nodeId: s('assigned_node_id'), requestId: s('assigned_request_id'), resultAt: s('remote_result_at') };
    } catch { return { nodeId: '', requestId: '', resultAt: '' }; }
  })();
  // S6（方案 §4.3.4）：读回这块整体搬进 `lib/useSelfRemoteProgress`（首次读一次 + `nodes` 键事件驱动，
  //   原 15s 轮询已删；收口/无外派即清空进度，不拿陈旧进度装活）。
  useSelfRemoteProgress(selfRemote, setSelfRemoteProgress, setSelfRemotePulled);

  // C1 (2026-09-03_3): 加载/处置"子任务待决"(paused/failed)
  const refreshChildren = async () => {
    if (!task?.id) return;
    try {
      const r = await invoke<{ children: Array<{ id: string; title: string; status: string; parent_task_id?: string | null; score?: number | null; tokens?: number | null; acceptanceSource?: AcceptanceSource | null; remote?: RemoteTaskBadge | null; isSubagent?: boolean; subagentResult?: SubagentResultView | null; archiveReason?: string | null; archivedAt?: string | null; goalAchieved?: number | null; goalEvidence?: string | null }> }>('tasks:children', { id: task.id });
      setFamilyChildren(Array.isArray(r?.children) ? r.children : []);
    } catch (e) { reportLoad('子任务', e); }
  };
  useEffect(() => { refreshChildren(); }, [task?.id]); // eslint-disable-line react-hooks/exhaustive-deps
  // zx_20261011_4 M4: 外派徽标的**节点名解析**——一次取现有台账（失败静默 ⇒ `nameOf` 回落 nodeId 前 8 位，
  //   不伪造节点名）；键名由 main 的 `nodes:list` 一处给，本页不自算一份环境。
  useEffect(() => {
    nodes.list().then((r) => {
      const m: Record<string, string> = {};
      for (const n of r.nodes) m[n.node_id] = n.name || '';
      setNodeNames(m);
    }).catch(() => { /* 取不到就回落 nodeId 前缀，不影响主流程 */ });
  }, []);
  const remoteNameOf = (id: string): string => nodeNames[id] ?? '';
  const refreshChildrenRef = useRef<() => void>(() => {});
  refreshChildrenRef.current = () => { void refreshChildren(); };
  const childResume = async (cid: string) => { try { await invoke('task:resume', { id: cid }); } catch (e) { reportAction(e); } refreshChildren(); };
  const childStatus = async (cid: string, status: string) => {
    // zx_20261012_2 批二: 原先此处 `status==='failed' ⇒ reason='abandoned_by_user'` 是「放弃」的实现——
    //   弃已改走 `childArchive`（归档态），故不再有"以 failed 表弃"的隐式语义；本函数现只用于"标记完成"。
    try { await invoke('task:updateStatus', { id: cid, status }); } catch (e) { reportAction(e); }
    refreshChildren();
  };
  // zx_20261012_2 批二: 子任务「放弃」走归档专用通道（弃 ≠ 败）。
  // zx_20261105_1 M2: 归档闸只由后端判（`archiveDecision`）——前端不抄第二份条件；
  //   收到 `archive_reason_required` 时就地问理由再重试一次，其余错误照旧上报。
  // zx_20261110_1 B5：理由输入从 `window.prompt` 换成页内输入框——原生弹窗会挂起渲染进程，
  //   无窗口/沙箱环境还会直接回 null（理由永远为空、归档永远失败），"问理由"成了哑门。
  const [archivePrompt, setArchivePrompt] = useState<{ cid: string; reason: string; onDone: () => void } | null>(null);
  async function archiveWithReason(cid: string, reason?: string): Promise<'done' | 'need_reason' | 'failed'> {
    try { await tasks.archive(cid, reason); return 'done'; }
    catch (e) {
      if (e instanceof IpcError && e.code === 'archive_reason_required' && !reason) return 'need_reason';
      reportAction(e);
      return 'failed';
    }
  }
  const confirmArchivePrompt = async () => {
    const p = archivePrompt;
    if (!p || !p.reason.trim()) return;
    setArchivePrompt(null);
    if (!beginAction()) return;
    try {
      if ((await archiveWithReason(p.cid, p.reason.trim())) === 'done') p.onDone();
    } finally { endAction(); }
  };
  const childArchive = async (cid: string) => {
    const outcome = await archiveWithReason(cid);
    if (outcome === 'need_reason') {
      setArchivePrompt({ cid, reason: '', onDone: () => { void refreshChildren(); } });
      return;
    }
    refreshChildren();
  };

  // B2 (2026-09-04_1): 本任务所属方案里程碑加载
  useEffect(() => {
    if (!task?.id) return;
    let cancelled = false;
    invoke<{ milestones: Array<{ plan_task_id: string; milestone: string; status: string }> }>('plan:taskMilestones', { taskId: task.id })
      .then((r) => { if (!cancelled && r) setOwnMs(Array.isArray(r.milestones) ? r.milestones : []); })
      .catch(() => {});
    return () => { cancelled = true; };
  }, [task?.id]);
  // E2 (2026-09-04_2): 扬弃小结——本任务终态时聚合（偏离/记忆注入/信号/步数），复盘顶部与族卡呈现
  const [digest, setDigest] = useState<DigestInfo | null>(null);
  useEffect(() => {
    if (!task?.id) return;
    if (!statusView.flags.isTerminal) return;
    let cancelled = false;
    invoke<DigestInfo>('tasks:digest', { id: task.id }).then((r) => { if (!cancelled && r) setDigest(r); }).catch(() => {});
    return () => { cancelled = true; };
  }, [task?.id, task?.status]);
  // E2 (2026-09-04_2): 族级扬弃——父全部子项终态时，聚合各子（+父自身）的事件事实
  const [familyDigest, setFamilyDigest] = useState<FamilyDigestSum | null>(null);
  useEffect(() => {
    if (familyChildren.length === 0) return;
    if (!familyChildren.every((c) => presentTaskStatus(c.status).flags.isSettledOutcome)) return;
    let cancelled = false;
    const ids = familyChildren.map((c) => c.id);
    Promise.all(ids.map((cid) => invoke<DigestInfo>('tasks:digest', { id: cid }).catch(() => null))).then((list) => {
      if (cancelled) return;
      const valid = list.filter((d): d is DigestInfo => !!d);
      const sum = valid.reduce<FamilyDigestSum>((a, b) => ({
        steps: a.steps + b.steps,
        deviations: a.deviations + b.deviations,
        signals: a.signals + b.signals,
        memoryInjections: a.memoryInjections + b.memoryInjections,
        failed: a.failed + (presentTaskStatus(b.status).flags.isFailed ? 1 : 0),
        lowQuality: a.lowQuality + (b.quality != null && b.quality < 60 ? 1 : 0),
      }), { steps: 0, deviations: 0, signals: 0, memoryInjections: 0, failed: 0, lowQuality: 0 });
      setFamilyDigest(sum);
    });
    return () => { cancelled = true; };
  }, [familyChildren, task?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  /**
   * zx_20261110_2 B7「见」：把 `task:get` 回传的派生量收进页面状态（刷新/切换任务共用一处）。
   * 三态各自如实：`execState` 取不到 ⇒ `null`（面板不画，而不是画成"空闲"——
   * "不知道"与"没在跑"不是一件事）；`stuckMs`/`pendingJobAgeMs` 非数 ⇒ `null`（不编 0）。
   */
  function applyExecState(d: { execState?: { state: string; reason: string } | null; lastProgressAt?: string | null; stuckMs?: number | null; pendingJobAgeMs?: number | null }) {
    setExecState(d.execState ?? null);
    setLastProgressAt(d.lastProgressAt ?? null);
    setStuckMs(typeof d.stuckMs === 'number' ? d.stuckMs : null);
    setPendingJobAgeMs(typeof d.pendingJobAgeMs === 'number' ? d.pendingJobAgeMs : null);
    // zx_20261117_1 M5「接」：非数 ⇒ 0（不编数；徽标只在 >0 时显示）。
    const after = (d as { childrenCreatedAfterCompletion?: unknown }).childrenCreatedAfterCompletion;
    setChildrenAfterCompletion(typeof after === 'number' ? after : 0);
  }

  // zx_20261121_3 M2「用·地」：只读本任务的待审经验；失败如实置 error（不冒充「没有」）。
  async function loadPendingLessons(taskId: string): Promise<void> {
    const tid = String(taskId || '').trim();
    if (!tid) { setPendingLessons(null); return; }
    try {
      setPendingLessons(await knowledgeApi.forTask(tid));
    } catch (e) {
      setPendingLessons({ status: 'error', error: (e as Error)?.message || String(e) });
    }
  }

  // 采纳 / 忽略：只调既有写口（`positions:decideLesson`）；成功后重取，失败如实报。
  async function decideTaskLesson(lessonId: string, decision: 'accepted' | 'rejected'): Promise<void> {
    if (!task) return;
    setLessonBusy(lessonId);
    setLessonNotice('');
    try {
      await positionsApi.decideLesson(lessonId, decision);
      setLessonNotice(decision === 'accepted'
        ? '已采纳——后续任务会注入这条经验。'
        : '已忽略——不会注入；本次任务结果不受影响。');
      await loadPendingLessons(task.id);
    } catch (e) {
      reportAction(e);
    } finally {
      setLessonBusy('');
    }
  }

  async function loadProject(opts: { preserveScroll?: boolean } = {}) {
    // zx_20261202_5 S4：整页刷新前记住外层滚动位置；刷新后恢复——避免“像自动刷新、滚回顶部”。
    const scrollEl = typeof document !== 'undefined' ? document.getElementById('app-scroll') : null;
    const prevScrollTop = opts.preserveScroll === false ? null : (scrollEl?.scrollTop ?? null);
    try {
      // zx_20260916_2 M4: **只在没有数据时**才置 loading。
      // 执行中的非流式事件会周期性触发本函数（:231/:273/:278 防抖 300–700ms），而 :665 的 `if (loading)`
      // 是**整页 spinner**——于是一次后台刷新会把已渲染的页面整个换成转圈。有数据时改走静默刷新，页面不卸载。
      if (!task) setLoading(true);
      // 先尝试以 taskId 加载
      // zx_20261202_5 S4：**保留已加载的页数**（旧实现刷新=回首页，会把用户已加载的对话/产出物
      //   截回一页，造成列表高度骤降、滚动被钳回顶部）。刷新只取“当前已加载条数”，不缩水。
      const convLimit = Math.max(LIST_PAGE_SIZE, convs.length);
      const delivLimit = Math.max(LIST_PAGE_SIZE, delivs.length);
      const taskData = await tasks.get(id!, { convLimit, convOffset: 0, delivLimit, delivOffset: 0 }) as unknown as { task: TaskItem; conversations: ConvItem[]; conversationsTotal?: number; deliverables: DelivItem[]; deliverablesTotal?: number; retiredCount?: number; archivedSnapshot?: ArchivedSnapshotView | null; archiveReason?: string | null; archivedAt?: string | null; runtimeEvidence?: RuntimeEvidenceView[]; suggestedCriteria?: string[]; retrospective?: Array<{ content: string; created_at: string; structured?: { plan?: string; delta?: string; lesson?: string; action?: string; reusable?: boolean } }>; modelSelection?: ModelSelection | null; execState?: { state: string; reason: string } | null; lastProgressAt?: string | null; stuckMs?: number | null; pendingJobAgeMs?: number | null; position?: { id: string; name: string; enabled: boolean } | null; positionSource?: { source: string; parentTaskId?: string } | null; positionStep?: { role: string; missing?: boolean } | null; dispatchDecision?: { attempted: boolean; ok: boolean; reason: string; label: string; nodeId?: string; mode?: 'readonly-remote'; repoUrl?: string; repoRef?: string; at: string } | null; autoResume?: AutoResumeBannerView | null; dispatchKnowledge?: Array<{ kind: string; kindLabel: string; text: string }>; dispatchKnowledgeFrom?: string | null };
      if (taskData.task) {
        setTask({ ...taskData.task, autoResume: taskData.autoResume ?? null });
        setExecStartedAt((taskData as { execStartedAt?: string | null }).execStartedAt ?? null);
        applyExecState(taskData);
        setModelSelection(taskData.modelSelection ?? null);
        setDispatchDecision(taskData.dispatchDecision ?? null); setDispatchKnowledge(taskData.dispatchKnowledge ?? []); setDispatchKnowledgeFrom(taskData.dispatchKnowledgeFrom ?? null); try { setDispatchPreview(await knowledgeApi.dispatchPreview(id!)); } catch { setDispatchPreview(null); }
        setPositionView(taskData.position ?? null); setPositionSource(taskData.positionSource ?? null); setPositionStep(taskData.positionStep ?? null);
        applySchemeDocStale(taskData);
        setArchivedSnap(taskData.archivedSnapshot ?? null);
        setArchiveReason(taskData.archiveReason ?? null);
        setArchivedAt(taskData.archivedAt ?? null);
        setRuntimeEvidence(taskData.runtimeEvidence || []);
        setSuggestedCriteria(taskData.suggestedCriteria || []);
        setConvs(taskData.conversations || []);
        setDelivs(taskData.deliverables || []);
        applyClaimedArtifacts(taskData as unknown as { claimedArtifacts?: typeof claimedArtifacts; artifactsNote?: string });
        applyContextLedger(taskData as unknown as Parameters<typeof applyContextLedger>[0]);
        // 计数取**服务端全量**（分页后印当页长度会把"还没取"说成"就这么多"）
        setConvTotal(Number(taskData.conversationsTotal) || 0);
        setDelivTotal(Number(taskData.deliverablesTotal) || 0);
        setConvExhausted(pageExhausted((taskData.conversations || []).length, Number(taskData.conversationsTotal) || 0));
        setDelivExhausted(pageExhausted((taskData.deliverables || []).length, Number(taskData.deliverablesTotal) || 0));
        setRetiredCount(Number(taskData.retiredCount) || 0);
        setRetrospective(taskData.retrospective || []);
        setSelectedId(taskData.task.id);
        void loadPendingLessons(taskData.task.id);
        // Phase A: 从 context_json 恢复任务目标（刷新后仍可见，不依赖实时事件）
        try {
          const tctx = JSON.parse(taskData.task.context_json || '{}');
          const tg = tctx.task_goal as { goal?: string; success_criteria?: string; investigate?: string[] } | undefined;
          setGoalInfo(tg ? { goal: tg.goal || '', success_criteria: tg.success_criteria || '', investigate: Array.isArray(tg.investigate) ? tg.investigate : [], principalContradiction: (tctx.principal_contradiction as string) || '' } : null);
          // Phase B: 从 context_json 恢复任务执行预估（刷新后仍可见）
          const te = tctx.task_estimate as { tokens?: number; steps?: number; basedOn?: number } | undefined;
          setTaskEstimate(te && te.basedOn ? { tokens: te.tokens || 0, steps: te.steps || 0, basedOn: te.basedOn } : null);
          // zx_20260906 批3 (3a): 完成/刷新后复水记忆注入面板——从持久化 injected_memories 快照恢复"本次理解依据"
          // （live 事件已置位则不覆盖；重试清空 context 后自然为空，等新 run 注入）
          const injected = Array.isArray(tctx.injected_memories) ? tctx.injected_memories as Array<Record<string, unknown>> : [];
          if (injected.length > 0) setMemoryInjection(prev => (prev.length > 0 ? prev : injected));
        } catch { setGoalInfo(null); setTaskEstimate(null); }
        // 加载所属项目的所有任务列表
        const proj = await projects.get(taskData.task.project_id) as Record<string, unknown>;
        setProjectName((proj.name as string) || taskData.task.project_id);
        setProjRhythm(rhythmOfProject(proj));
        projBudgetRef.current = projectBudgetOf(proj);
        // zx_20261018_3 批五「显」: 详情页要用**全项目**任务做父/前置标题与前置候选——按页取完（每次受硬上限约束）。
        const allTasks = await tasks.listAll(taskData.task.project_id) as unknown as TaskItem[];
        setTaskList(allTasks);
        try { const ev = await tasks.events(taskData.task.id); setEvents((ev as Array<Record<string, unknown>>) || []); }
        catch (e) { setEvents([]); reportLoad('运行事件', e); }
        try { const ctx = await tasks.context(taskData.task.id) as Record<string, unknown>; setCtxForm({ max_tokens_per_task: String(ctx.max_tokens_per_task || ''), max_cost_usd_per_task: String(ctx.max_cost_usd_per_task || '') }); }
        catch (e) { reportLoad('运行参数', e); }
        try { const sim = await tasks.similar(taskData.task.id, taskData.task.project_id); setSimilarTasks((sim as Array<Record<string, unknown>>) || []); }
        catch (e) { setSimilarTasks([]); reportLoad('相似任务', e); }
      }
    } catch (e) { setError((e as Error).message); } finally {
      setLoading(false);
      if (prevScrollTop != null) {
        // 等 React 把新一轮 DOM 提交完再恢复；差 1px 内不折腾（避免与用户正在滚动的动作打架）。
        requestAnimationFrame(() => {
          const el = document.getElementById('app-scroll');
          if (el && Math.abs(el.scrollTop - prevScrollTop) > 1) el.scrollTop = prevScrollTop;
        });
      }
    }
  }

  /** zx_20261202_5 S4：只刷产出物卡的轻量读口（不碰对话/事件/任务行，不重置滚动）。 */
  async function refreshDeliverablesLight(): Promise<void> {
    if (!task?.id) return;
    try {
      const d = await tasks.get(task.id, {
        delivLimit: Math.max(LIST_PAGE_SIZE, delivs.length), delivOffset: 0,
      }) as unknown as { deliverables?: DelivItem[]; deliverablesTotal?: number };
      if (Array.isArray(d.deliverables)) {
        setDelivs(d.deliverables);
        setDelivTotal(Number(d.deliverablesTotal) || d.deliverables.length);
      }
    } catch (e) {
      // 轻刷失败不打扰：下一次事件或手动刷新兜底；不把“没刷到”伪装成“没有产出物”。
      void e;
    }
  }

  // G2 (2026-09-04_2 整改): 关键动作"两态"反馈——被拒原因显式透出（不再静默 catch{}，点了看得见成没成）
  const [actionMsg, setActionMsg] = useState('');
  const actionTimerRef = useRef<number | undefined>(undefined);
  const reportAction = (e: unknown): void => {
    const m = e instanceof Error ? e.message : String(e);
    setActionMsg(m ? `操作未生效 · ${m}` : '操作未生效');
    if (actionTimerRef.current !== undefined) window.clearTimeout(actionTimerRef.current);
    actionTimerRef.current = window.setTimeout(() => setActionMsg(''), 6000);
  };

  /** zx_20261202_5 S4：复制完整任务 ID（列表/详情短号的前提）。 */
  async function copyTaskId(id: string): Promise<void> {
    try {
      await navigator.clipboard.writeText(id);
      setActionMsg(`已复制任务 ID：${id}`);
    } catch {
      setActionMsg('复制失败：当前环境不支持剪贴板');
    }
    if (actionTimerRef.current !== undefined) window.clearTimeout(actionTimerRef.current);
    actionTimerRef.current = window.setTimeout(() => setActionMsg(''), 6000);
  }
  // zx_20261128_2 B2：建议面/采纳动作收进 hook（详情页行数棘轮由 rr_zx_20261128_1 R7 钉住）。
  const positionSuggestionApi = usePositionSuggestion({ task, posOptions, currentPositionId: positionView?.id, reload: selectTask, onError: reportAction });
  /**
   * zx_20261108_1 B5：**读失败**也要出声——面板空着时用户分不清"没有"与"没取到"。
   * 与 `reportAction` 同一提示位（同一计时器），只是文案承认这是读不到，而非动作没成。
   */
  const reportLoad = (what: string, e: unknown): void => {
    // zx_20261116_1 M6.5：非 Error / 空 message 也要给出可辨识的一格，不只留一句“加载失败”。
    const m = (e instanceof Error ? e.message : String(e)).trim();
    setActionMsg(`${what}加载失败 · ${m || '未知错误（已记录）'}`);
    if (actionTimerRef.current !== undefined) window.clearTimeout(actionTimerRef.current);
    actionTimerRef.current = window.setTimeout(() => setActionMsg(''), 6000);
  };

  // zx_20261128_1 §14 第 3 步：里程碑板（取数 + 三个 effect + 四个写口）整体收进 hook。
  const { planMilestones, projPlans, rescanBusy, rescanMsg, createMsg, createMsgTone, schemeDocStale, applySchemeDocStale, rescanPlanMilestones, reloadPlanMilestones, setMilestone, bindLanding, linkPlan, createImplTask, startAllImplTasks, batchBusy, batchProgress } = useMilestoneBoard({
    taskId: task?.id, projectId: task?.project_id, reportLoad, reportAction, loadProject,
  });

  // zx_20261205_3 B1/B2：族同步执行体在 lib（名实判据 + 逐条写 + 重载 + 回执）；此处只接依赖（受控行数棘轮）。
  const syncFamilyMilestones = async () => { if (task?.id) await runFamilyMilestoneSync({ children: familyChildren, loadMilestones: (cid) => invoke<{ milestones: Array<{ plan_task_id: string; milestone: string; status: string }> }>('plan:taskMilestones', { taskId: cid }).then((r) => r?.milestones || []), setMilestone: (args) => invoke('plan:milestoneSet', args), confirm: (title) => confirmDialog({ title }), onError: reportAction, reload: reloadPlanMilestones, refreshChildren, onMessage: (msg) => { setActionMsg(msg); if (actionTimerRef.current !== undefined) window.clearTimeout(actionTimerRef.current); actionTimerRef.current = window.setTimeout(() => setActionMsg(''), 6000); } }); };
  useEffect(() => () => { if (actionTimerRef.current !== undefined) window.clearTimeout(actionTimerRef.current); }, []);

  async function selectTask(taskId: string) {
    setSelectedId(taskId);
    try {
      // zx_20260930 M4-2: 与 `loadProject` 同尺——切任务也是取第 0 页 + 服务端总数
      const data = await tasks.get(taskId, { convLimit: LIST_PAGE_SIZE, convOffset: 0, delivLimit: LIST_PAGE_SIZE, delivOffset: 0 }) as unknown as { task: TaskItem; conversations: ConvItem[]; conversationsTotal?: number; deliverables: DelivItem[]; deliverablesTotal?: number; retiredCount?: number; archivedSnapshot?: ArchivedSnapshotView | null; archiveReason?: string | null; archivedAt?: string | null; runtimeEvidence?: RuntimeEvidenceView[]; suggestedCriteria?: string[]; modelSelection?: ModelSelection | null; execState?: { state: string; reason: string } | null; lastProgressAt?: string | null; stuckMs?: number | null; pendingJobAgeMs?: number | null; position?: { id: string; name: string; enabled: boolean } | null; positionSource?: { source: string; parentTaskId?: string } | null; positionStep?: { role: string; missing?: boolean } | null; dispatchDecision?: { attempted: boolean; ok: boolean; reason: string; label: string; nodeId?: string; mode?: 'readonly-remote'; repoUrl?: string; repoRef?: string; at: string } | null; autoResume?: AutoResumeBannerView | null; dispatchKnowledge?: Array<{ kind: string; kindLabel: string; text: string }>; dispatchKnowledgeFrom?: string | null };
      setTask({ ...data.task, autoResume: data.autoResume ?? null }); setExecStartedAt((data as { execStartedAt?: string | null }).execStartedAt ?? null); setModelSelection(data.modelSelection ?? null); setDispatchDecision(data.dispatchDecision ?? null); setDispatchKnowledge(data.dispatchKnowledge ?? []); setDispatchKnowledgeFrom(data.dispatchKnowledgeFrom ?? null); try { setDispatchPreview(await knowledgeApi.dispatchPreview(taskId)); } catch { setDispatchPreview(null); } setPositionView(data.position ?? null); setPositionSource(data.positionSource ?? null); setPositionStep(data.positionStep ?? null); applySchemeDocStale(data); setConvs(data.conversations||[]); setDelivs(data.deliverables||[]); setRetiredCount(Number(data.retiredCount)||0);
      void loadPendingLessons(taskId);
      applyClaimedArtifacts(data as unknown as { claimedArtifacts?: typeof claimedArtifacts; artifactsNote?: string });
      applyContextLedger(data as unknown as Parameters<typeof applyContextLedger>[0]);
      applyExecState(data);
      setArchivedSnap(data.archivedSnapshot ?? null);
      setArchiveReason(data.archiveReason ?? null);
      setArchivedAt(data.archivedAt ?? null);
      setRuntimeEvidence(data.runtimeEvidence || []);
      setSuggestedCriteria(data.suggestedCriteria || []);
      setConvTotal(Number(data.conversationsTotal) || 0);
      setDelivTotal(Number(data.deliverablesTotal) || 0);
      setConvExhausted(pageExhausted((data.conversations||[]).length, Number(data.conversationsTotal) || 0));
      setDelivExhausted(pageExhausted((data.deliverables||[]).length, Number(data.deliverablesTotal) || 0));
      try { const ev = await tasks.events(taskId); setEvents((ev as Array<Record<string, unknown>>)||[]); }
      catch (e) { setEvents([]); reportLoad('运行事件', e); }
      try { const ctx = await tasks.context(taskId) as Record<string, unknown>; setCtxForm({ max_tokens_per_task: String(ctx.max_tokens_per_task || ''), max_cost_usd_per_task: String(ctx.max_cost_usd_per_task || '') }); }
      catch (e) { reportLoad('运行参数', e); }
    } catch (e) { reportAction(e); }
  }

  // zx_20260930 M4-2: 两个列表的「加载更多」——偏移量取**已列出的条数**，按 id 去重合并。
  //   去重不是洁癖：对话按 `rowid ASC`、成果按 `created_at DESC` 排，翻页期间若有新行落库，
  //   按 offset 续取会**重复**列出一条已显示的记录。
  //   只补列表与计数，**不碰** `task`/`ctx`/`events`（那几项不是分页对象，重取会把正在看的上下文重置）。
  async function loadMoreConvs() {
    if (!task?.id || convMoreBusy) return;
    setConvMoreBusy(true);
    try {
      const d = await tasks.get(task.id, { convLimit: LIST_PAGE_SIZE, convOffset: convs.length, delivLimit: 1, delivOffset: 0 }) as unknown as { conversations?: ConvItem[]; conversationsTotal?: number };
      const more = d.conversations || [];
      setConvs(prev => { const seen = new Set(prev.map(c => c.id)); return [...prev, ...more.filter(c => !seen.has(c.id))]; });
      const total = Number(d.conversationsTotal) || 0;
      setConvTotal(total);
      setConvExhausted(pageExhausted(convs.length + more.length, total));
    } catch (e) { reportAction(e); }
    setConvMoreBusy(false);
  }
  async function loadMoreDelivs() {
    if (!task?.id || delivMoreBusy) return;
    setDelivMoreBusy(true);
    try {
      const d = await tasks.get(task.id, { convLimit: 1, convOffset: 0, delivLimit: LIST_PAGE_SIZE, delivOffset: delivs.length }) as unknown as { deliverables?: DelivItem[]; deliverablesTotal?: number };
      const more = d.deliverables || [];
      setDelivs(prev => { const seen = new Set(prev.map(x => x.id)); return [...prev, ...more.filter(x => !seen.has(x.id))]; });
      const total = Number(d.deliverablesTotal) || 0;
      setDelivTotal(total);
      setDelivExhausted(pageExhausted(delivs.length + more.length, total));
    } catch (e) { reportAction(e); }
    setDelivMoreBusy(false);
  }
  // zx_20261018_3 D7: 状态动作共一把锁——同步 ref 挡第二击 + 提交期/700ms 冷却内全栏禁用。
  //   刷新完成后再解锁：暂停后界面尚未翻到 paused 时就把「暂停」放开，等于又给了一次反向点击的机会。
  async function handleStatus(taskId: string, status: string) {
    if (!beginAction()) return;
    // zx_20261214_1 B6（A1）：完成前主进程可能补判验收（最长约 180s）——立即给可见反馈，不再是死按钮。
    const completing = presentTaskStatus(status).flags.isCompleted;
    if (completing) {
      setActionMsg('正在核验验收判据（最多约 3 分钟，请勿重复点击）…');
      if (actionTimerRef.current !== undefined) window.clearTimeout(actionTimerRef.current);
    }
    try {
      try {
        await tasks.updateStatus(taskId, status);
      } catch (e) {
        // zx_20261127_2 B4：未豁免验收先确认；确认后带 confirmUnmet 重试（账上仍留 acceptance_failed）。
        if (presentTaskStatus(status).flags.isCompleted && (e as { code?: string }).code === 'ACCEPTANCE_UNMET' && (await confirmDialog({ title: `${(e as Error).message}\n\n仍要标记完成吗？` }))) {
          await tasks.updateStatus(taskId, 'completed', { confirmUnmet: true });
        } else {
          // zx_20261127_2 B4：内层 catch 也要把失败说给用户（A1 静默即红）；不再 throw 给外层重复上报。
          reportAction(e);
          return;
        }
      }
      await loadProject();
      if (taskId===selectedId) await selectTask(taskId);
      if (completing) {
        setActionMsg('已标记完成');
        actionTimerRef.current = window.setTimeout(() => setActionMsg(''), 6000);
      }
    } catch (e) { reportAction(e); } finally { endAction(); }
  }
  // zx_20261012_2 批二: 「归档（放弃）」——独立动作（`task:archive`），与"标失败"分开：
  //   弃 ≠ 败。此前只有"标失败"，用户弃单后子任务被当成失败子挡住父任务收口。
  async function handleArchive(taskId: string) {
    if (!(await confirmDialog({ title: '确定归档（放弃）此任务？归档即弃——它不再参与完成/失败统计，也不阻塞父任务收口。' }))) return;
    if (!beginAction()) return;
    try {
      // zx_20261105_1 M2: 验收类暂停的子任务，后端要求理由——就地问一次再重试；错误不吞。
      // zx_20261110_1 B5: 三态返回——`done` 才重载；`need_reason` 打开页内输入框。
      const outcome = await archiveWithReason(taskId);
      if (outcome === 'done') {
        await loadProject();
        if (taskId===selectedId) await selectTask(taskId);
      } else if (outcome === 'need_reason') {
        setArchivePrompt({ cid: taskId, reason: '', onDone: () => { void loadProject(); if (taskId===selectedId) void selectTask(taskId); } });
      }
    } finally { endAction(); }
  }
  async function handleRetry(taskId: string) {
    // zx_20261214_1 B6（A1c）：已完成任务若被“以为没反应”误点重试，先明确确认（A股真标本：完成 3 分钟后被 gui_retry 整轮重跑）。
    if (task?.status === 'completed' && !(await confirmDialog({ title: '任务已完成。确定重新执行？这会退休当前成果并重跑整轮。' }))) return;
    if (!(await confirmRetireBeforeRetry(delivTotal || delivs.length))) return;
    if (!beginAction()) return; try { await tasks.retry(taskId); await loadProject(); } catch (e) { reportAction(e); } finally { endAction(); }
  }
  // zx_20261110_2 B7「见」: 幽灵态（状态写着在跑、实则无执行体）的**人工出口**。
  //   一条动作做两件事：先真断（中止残留执行 + 收掉 in-flight 与未跑完的作业），再把任务放回 pending 重排。
  //   界面只在 `ghost` 时给出按钮；后端再判一次（前端这道只是防误点的第一道，不是唯一一道）。
  async function handleReleaseAndRequeue(taskId: string) {
    if (!(await confirmDialog({ title: '此任务状态写着在跑，但实际没有执行体在跑。\n「释放并重排」会先中止残留执行、清掉卡住的作业，再把任务放回待执行队列重跑。是否继续？' }))) return;
    if (!beginAction()) return;
    try {
      const r = await tasks.releaseAndRequeue(taskId);
      setActionMsg(`已释放并重排 · 清理 ${r.released} 条残留作业${r.aborted ? ' · 已中止残留执行' : ''}`);
      if (actionTimerRef.current !== undefined) window.clearTimeout(actionTimerRef.current);
      actionTimerRef.current = window.setTimeout(() => setActionMsg(''), 6000);
      await loadProject();
      if (taskId === selectedId) await selectTask(taskId);
    } catch (e) { reportAction(e); } finally { endAction(); }
  }
  // zx_20260910_1 M4: 应答/恢复类操作统一护栏——置「提交中」(按钮禁用防连点)、成功后统一重载；
  // main 侧幂等重复码 ALREADY_RESPONDED 视同成功静默收口（不弹"操作未生效"，仅重载对齐界面）。
  async function submitPauseOp(op: () => Promise<unknown>): Promise<void> {
    if (!beginAction()) return;
    try {
      await op();
      await loadProject();
    } catch (e) {
      if (e instanceof IpcError && e.code === 'ALREADY_RESPONDED') { await loadProject(); }
      else reportAction(e);
    } finally { endAction(); }
  }
  async function handleResume(taskId: string) { await submitPauseOp(() => tasks.resume(taskId)); }
  async function handleReply(taskId: string) { const text = replyText.trim(); if (!text) return; await submitPauseOp(async () => { await tasks.resume(taskId, text); setShowReply(false); setReplyText(''); setAwaitPicked([]); }); }
  // zx_20261118_2 M5「豁」：先写豁免账（`task:waiveAcceptance`），可选随后走**既有**收口路
  //   `task:updateStatus('completed')`——不新造第二条完成路，也不把豁免写成"模型判过"。
  async function handleWaiveAcceptance(taskId: string, criteria: string[], andComplete: boolean) {
    const reason = waiveReason.trim();
    if (!reason || criteria.length === 0) return;
    if (!beginAction()) return;
    try {
      await tasks.waiveAcceptance(taskId, criteria, reason);
      if (andComplete) await tasks.updateStatus(taskId, 'completed');
      setWaiveTarget(null);
      setWaiveReason('');
      await loadProject();
      if (taskId === selectedId) await selectTask(taskId);
    } catch (e) {
      // zx_20261210_1 S3（I8）：仍有其它未豁免判据时**关闭弹窗**并显性说因（旧实现弹窗不关，像“又弹一次”）。
      const msg = (e as Error)?.message || String(e);
      if (!/验收还有|未达且未豁免|ACCEPTANCE_UNMET/.test(msg)) { reportAction(e); return; }
      setWaiveTarget(null); setWaiveReason(''); setActionMsg(`豁免并收口未完成：${msg}`);
      if (actionTimerRef.current !== undefined) window.clearTimeout(actionTimerRef.current);
      actionTimerRef.current = window.setTimeout(() => setActionMsg(''), 8000);
    } finally { endAction(); }
  }
  // zx_20261208_6 S1-3/S1-4：重新判卷（completed/paused/failed 可用）——走 `task:rejudge`，
  //   用当前判据重跑同一判卷器；成功后刷新验收账与完成账。模型调用有成本，先二次确认。
  async function handleRejudge(taskId: string) {
    if (!(await confirmDialog({ title: '重新判卷会调用模型并可能产生费用，确定继续？' }))) return;
    if (!beginAction()) return;
    try {
      const r = await tasks.rejudge(taskId);
      setActionMsg(r.verified ? `已重新判卷：${r.passed_total}/${r.criteria_total} 通过` : `重新判卷未通过：${r.reason ?? '未通过'}`);
      await loadProject();
      if (taskId === selectedId) await selectTask(taskId);
    } catch (e) { reportAction(e); } finally { endAction(); }
  }
  // zx_20260923 M7-c（G15）: 横幅内联附言恢复——与上面 `handleReply` 调的是**同一个**恢复方法（同通道、同语义），
  //   不是第二份 resume 实现；后端 `project.ipc.ts` 的 `task:resume` 早已收 `reply`，故 main/IPC 零改动。
  async function handleResumeWithNote(taskId: string) { const text = bannerReply.trim(); if (!text) return; await submitPauseOp(async () => { await tasks.resume(taskId, text); setBannerReply(''); }); }
  // zx_20260910_1 M1: 审批类（路径/特权）唯一入口——必须走 task:respond（只有它写 wa_approvals 指纹，task:resume 不写）
  async function handleDecision(taskId: string, decision: 'allow' | 'deny' | 'option', value?: string) { await submitPauseOp(() => tasks.respond(taskId, decision, value)); }
  async function handleDownweightMemory(memId: string) { try { await admin.downweightMemory(memId); setMemoryInjection(prev => prev.filter(m => m.id !== memId)); } catch (e) { reportAction(e); } }
  async function handleDeleteMemory(memId: string) { if (!(await confirmDialog({ title: '确定删除此记忆？' }))) return; try { await admin.deleteMemory(memId); setMemoryInjection(prev => prev.filter(m => m.id !== memId)); } catch (e) { reportAction(e); } }
  async function handleInterrupt(taskId: string) {
    if (!(await confirmDialog({ title: '确定中止此任务的当前执行？' }))) return;
    if (!beginAction()) return;
    try { await tasks.interrupt(taskId); setShowInject(false); setInjectText(''); await loadProject(); } catch (e) { reportAction(e); } finally { endAction(); }
  }
  // zx_20261103_1「续」: 追加输入按**当前状态**走两条既有通道——执行中=软中断注入（task:inject）；
  //   已完成=重新打开并保留对话继续（task:resume，已经不是"在跑"，没有可中断的东西）。
  //   两条通道各自的守卫都在 main 侧，界面只选路，不另造第三套语义。
  async function handleInject(taskId: string, status: string) {
    const text = injectText.trim();
    if (!text) return;
    if (presentTaskStatus(status).flags.isCompleted) {
      await submitPauseOp(async () => { await tasks.resume(taskId, text); setInjectText(''); setShowInject(false); });
      return;
    }
    try { await tasks.inject(taskId, text); setInjectText(''); setShowInject(false); loadProject(); } catch (e) { reportAction(e); }
  }
  async function handleInjectDirect(taskId: string, text: string) { const t = text.trim(); if (!t) return; try { await tasks.inject(taskId, t); loadProject(); } catch (e) { reportAction(e); } }
  // M4：非终态任务的「补填验收标准」——复用既有 task:update，不新造 IPC；终态任务不给入口（补填不回溯本次执行）
  async function handleSaveCriteria(taskId: string, value?: string) {
    const text = (value ?? criteriaDraft).trim();
    if (!text || !beginAction()) return;
    try { await tasks.update(taskId, { acceptance_criteria: text }); setCriteriaDraft(''); await loadProject(); }
    catch (e) { reportAction(e); } finally { endAction(); }
  }
  async function handleSaveGoal(taskId: string) { const text = goalEditText.trim(); if (!text) return; try { const existing = goalInfo; await tasks.context(taskId, { task_goal: { goal: text, success_criteria: existing?.success_criteria || '', investigate: existing?.investigate || [] } }); setShowGoalEdit(false); setGoalInfo(prev => prev ? { ...prev, goal: text } : { goal: text, success_criteria: '', investigate: [], principalContradiction: '' }); } catch (e) { reportAction(e); } }
  // zx_20261027_2 M1/M2: 归档态同样可删；删除清整棵子树（main 侧会拒绝含未结束成员的子树并点名）。
  // zx_20261115_3 M2「归」：把写作账里"尚无登记行"的文件补登记为本任务产出物。
  //   有界 20、幂等、归属不夺（已有登记行的文件跳过并如实回理由）；完成后重读详情。
  async function handleBackfillArtifacts(): Promise<void> {
    if (backfillBusy) return;
    setBackfillBusy(true);
    try {
      const r = await invoke<{ created: number; skipped?: Array<{ path: string; reason: string }> }>('task:backfill-artifacts', { id: selectedId });
      const skipped = r.skipped?.length ?? 0;
      setActionMsg(r.created > 0
        ? `已补登记 ${r.created} 件产出物${skipped ? `；跳过 ${skipped} 件（已有归属 / 探针 / 已删 / 超上限）` : ''}`
        : (skipped ? `没有可补登记的文件；跳过 ${skipped} 件（已有归属 / 探针 / 已删 / 超上限）` : '没有可补登记的文件'));
      if (actionTimerRef.current !== undefined) window.clearTimeout(actionTimerRef.current);
      actionTimerRef.current = window.setTimeout(() => setActionMsg(''), 6000);
      await loadProject();
    } catch (e) { reportAction(e); }
    setBackfillBusy(false);
  }

  async function handleDelete(taskId: string) { if (!(await confirmDialog({ title: '确定删除此任务？其全部子任务、对话记录和产出物将被一并清除。' }))) return; try { await tasks.delete(taskId); navigate('/tasks'); } catch (e) { reportAction(e); } }
  // zx_20261013_1 批二(K7): 「挂附件」——选本地文件挂到**本任务**（main 侧一条链：`im-media` 落盘 + `appendTaskAttachments` 写 `context_json.attachments`）。
  //   挂上后**下一次执行/回复**即被装配进上下文（无需立刻重跑）；逐件独立成败如实回报（成功件数 + 失败逐条带真因）。
  async function handleAttachFiles(taskId: string) {
    let picked: string[] = [];
    try { picked = (await window.electronAPI?.openFilesDialog()) ?? []; } catch (e) { reportAction(e); return; }
    if (!Array.isArray(picked) || picked.length === 0) return;
    try {
      const r = await tasks.attachFiles(taskId, picked);
      const failedNote = r.failures.length > 0 ? `，${r.failures.length} 件未挂上（${r.failures.map(f => `${f.filePath.split(/[\\/]/).pop()}：${f.error}`).join('；')}）` : '';
      setActionMsg(r.imported > 0 ? `已挂 ${r.imported} 件${failedNote}` : `未挂上任何件${failedNote}`);
      if (actionTimerRef.current !== undefined) window.clearTimeout(actionTimerRef.current);
      actionTimerRef.current = window.setTimeout(() => setActionMsg(''), 8000);
      await loadProject();
    } catch (e) { reportAction(e); }
  }
  // zx_20260907 M3复核补: 「新建任务」改为创建当前任务的子任务——projectId=当前任务所属项目,parent_task_id=当前任务(修复原把任务 id 当 projectId 致 FK 失败的死按钮)
  // zx_20260914 M0.6: 同任务页两层——在途标志 + 本次表单会话的幂等键（main 侧查—插幂等才是兜底）。
  // zx_20261105_1 M7: 子任务建单的「采用」——候选并入验收标准输入，已有文本不覆盖、不重复。
  const adoptCreateCriteria = (items: string[]) => setNewTask((prev) => {
    const existing = prev.acceptance_criteria.trim();
    const add = items.filter((c) => c && !existing.includes(c));
    return { ...prev, acceptance_criteria: [existing, ...add].filter(Boolean).join('\n') };
  });
  async function handleCreate() {
    if (!task || creating) return;
    setCreating(true);
    try {
      const reqId = createReqIdRef.current || (createReqIdRef.current = newClientRequestId());
      // zx_20261105_1 M9: 两条来路共用这一处提交——项目/父级由 `createCtx` 给：
      //   child = 当前任务下；archive = 原任务所在项目、挂原任务原父级（原任务仍 archived，不复活）。
      const projectId = createCtx.mode === 'archive' && createCtx.projectId ? createCtx.projectId : task.project_id;
      const parentId = createCtx.mode === 'archive' ? (createCtx.parentTaskId ?? undefined) : task.id;
      // zx_20261124_2「岗·单」：采纳了建议 ⇒ 按**显式指派**建单（不采纳则沿用父继承/项目默认）。
      const created = await tasks.create(projectId, newTask.title, newTask.description, undefined, newTask.acceptance_criteria || undefined, parentId, newTask.planTaskId || undefined, reqId, undefined, pickedPositionId || undefined, pickedPositionId ? true : undefined, {
        deadline_at: newTask.deadlineAt || undefined,
        permission_scope: newTask.permissionScope || undefined,
        deliverable_format: newTask.deliverableFormat || undefined,
        // zx_20261217_2 S6：选了候选模型 ⇒ 建单即写 S5 任务级覆盖；「自动」⇒ 不传该键（不覆盖）。
        model_override: modelChoiceToOverride(newTaskModel) ?? undefined,
      });
      if (createCtx.mode === 'archive') {
        const newId = String((created as { id?: string }).id ?? '');
        setActionMsg(newId ? `已按原题面新建任务 ${newId.slice(0, 8)}（原任务仍为已归档）` : '已按原题面新建任务（原任务仍为已归档）');
        if (actionTimerRef.current !== undefined) window.clearTimeout(actionTimerRef.current);
        actionTimerRef.current = window.setTimeout(() => setActionMsg(''), 8000);
      }
      // zx_20261117_1 M5「接」：挂到已完成父任务下 ⇒ 如实提示"父结论不会重算"（不拦，只告知）。
      const createdHint = created as { parentCompleted?: boolean; hint?: string } | undefined;
      if (createdHint?.parentCompleted && createdHint.hint) {
        setActionMsg(createdHint.hint);
        if (actionTimerRef.current !== undefined) window.clearTimeout(actionTimerRef.current);
        actionTimerRef.current = window.setTimeout(() => setActionMsg(''), 8000);
      }
      setShowCreate(false); setNewTask({title:'',description:'',acceptance_criteria:'',planTaskId:'',deadlineAt:'',permissionScope:'',deliverableFormat:''}); setNewTaskModel(AUTO_MODEL_CHOICE); setCreateCtx({ mode: 'child' }); setPickedPositionId(''); loadProject();
    } catch (e) { reportAction(e); } finally { setCreating(false); }
  }
  // zx_20261105_1 M9: 「以原题面新建」——草稿由 main 读原行生成（不在此手拼字段）；确认前不写库。
  async function handleArchiveDraft() {
    if (!task) return;
    try {
      const d = await tasks.archiveDraft(task.id);
      const parentTitle = d.parent_task_id
        ? (taskList.find((t) => t.id === d.parent_task_id)?.title || '原父级任务')
        : '（项目根级）';
      setCreateCtx({ mode: 'archive', projectId: d.projectId, parentTaskId: d.parent_task_id, parentTitle });
      setNewTask({ title: d.title, description: d.description, acceptance_criteria: d.acceptance_criteria, planTaskId: '', deadlineAt: '', permissionScope: '', deliverableFormat: '' });
      setShowCreate(true);
    } catch (e) { reportAction(e); }
  }
  async function handleSaveContext() { if (!selectedId) return; try { await tasks.context(selectedId, { max_tokens_per_task: Number(ctxForm.max_tokens_per_task) || undefined, max_cost_usd_per_task: Number(ctxForm.max_cost_usd_per_task) || undefined }); setShowContext(false); selectTask(selectedId); } catch (e) { reportAction(e); } }
  // zx_20261030_2 M7: 形态覆盖随选随写（沿用 `task:context` 合并写，不新增通道）；空选择写 null，
  //   引擎侧按非法值忽略 ⇒ 等价于「按默认」。只影响下一次运行，本轮已落的账不重算。
  async function handleArchetypeOverride(next: string) {
    const id = selectedId || task?.id;
    if (!id) return;
    try {
      await tasks.context(id, { archetype_override: next ? next : null });
      await selectTask(id);
    } catch (e) { reportAction(e); }
  }
  async function handlePreviewDeliv(d: DelivItem) { try { const r = await invoke<Record<string, unknown>>('deliverable:preview', d.id); const rd = r as unknown as Record<string, unknown>; const content = String(rd.content_snapshot || rd.content || ''); const filePath = rd.file_path as string | undefined; setDelivPreviewFull(false); setDelivPreview({ name: d.name, type: d.type, content, filePath, fileExists: rd.file_exists === true, version: Number(rd.version) || undefined }); } catch (e) { reportAction(e); } }

  const ctx = (() => { try { return JSON.parse(task?.context_json||'{}'); } catch { return {}; } })();
  // zx_20261125_2 B4「界」：验收预检提示（只提示，不改验收原文；事实在项目详情维护）
  const acceptancePreflightWarn = (() => {
    const p = (ctx as { acceptance_preflight?: { level?: string; reason?: string; phrases?: string[] } }).acceptance_preflight;
    return p?.level === 'warn' ? p : null;
  })();
  // zx_20261125_3 B2「陈」：本任务运行时的引擎构建 vs 当前源码构建（旧引擎可见）
  const [engineBuildInfo, setEngineBuildInfo] = useState<EngineBuildInfo | null>(null);
  useEffect(() => { engine.buildInfo().then(setEngineBuildInfo).catch(() => setEngineBuildInfo(null)); }, []);
  const runBuild = (ctx as { run_features?: { build?: string } }).run_features?.build ?? '';
  const staleRunBuild = !!(runBuild && engineBuildInfo?.sourceBuild && runBuild !== engineBuildInfo.sourceBuild);
  // zx_20261119_2 M7「度」：工具拒绝与步数账（无账不显示——"没记过"不等于"是 0"）
  const denialSummary = (ctx as { tool_denials?: { total?: number; byKind?: Record<string, number> } }).tool_denials || null;
  const stepsLedger = stepsLedgerOf(ctx);
  // zx_20261213_3 S5「做准」：首屏步数 / Token 与账本**同源**——只经 `exec-metrics` 一处派生
  //   （`liveMetricsOf` 归一化心跳、`deriveExecMetricsView` 读落账 + 实时值）；本页不另算第二份，
  //   下方「预算账位」收同一份 `execView`，预算水位（`budgetWaterOf` 换算）也用它。
  const liveExecMetrics = liveMetricsOf(liveStatus);
  const execView = deriveExecMetricsView(ctx, liveExecMetrics);
  // zx_20261214_1 B9（M6）：完成后也能看到「实际 vs 开工预估」的偏差（执行中另有 liveBias 实时显示）。
  // zx_20261214_2 S5：**偏差不再自成一段另算**——此前这里直接读 `ctx.execution_metrics.estBiasPct`，
  //   而 `liveBias` 又另读 `liveStatus.estBiasPct`，与首屏「预算账位」那三数不是同一次派生；
  //   现统一取 `execView.estBiasPct`（运行中取心跳 live、收口后读落账），口径只有一份。
  const estBiasPct = execView.estBiasPct;
  // zx_20261117_1 M1「案」：纯文本「留到后续批」的未落地登记——有才显示，点开看原文。
  const deferredItems: string[] = Array.isArray((ctx as { verification_deferred_items?: unknown }).verification_deferred_items)
    ? ((ctx as { verification_deferred_items?: unknown }).verification_deferred_items as unknown[]).filter((x): x is string => typeof x === 'string')
    : [];
  // zx_20260904_4 T5 (2026-09-04): 上下文水位（T2 context_watermark）——running 实时带展示；优先 step 实时值、回退首部估算
  const ctxWm = (ctx as unknown as { context_watermark?: { waterPct?: number; approxTokens?: number } }).context_watermark;
  const liveWaterPct = liveStatus && typeof liveStatus.contextWaterPct === 'number' ? Number(liveStatus.contextWaterPct) : (ctxWm?.waterPct ?? null);
  // zx_20261018_1 批七「账」: 七源 token 分账 + 裁剪账。优先读收口写下的 `execution_metrics.token_breakdown`
  //   （执行结束后才有 output 源），运行中回退水位的同名账（那时 output 尚为 0）。
  const tokenBreakdown = (() => {
    const em = (ctx as { execution_metrics?: { token_breakdown?: unknown } }).execution_metrics?.token_breakdown;
    const wm = (ctx as { context_watermark?: { tokenBreakdown?: unknown } }).context_watermark?.tokenBreakdown;
    const raw = (em ?? wm) as {
      tokens?: Record<string, number>; totalTokens?: number;
      trimmedChars?: Record<string, number>; budgetTokens?: number; overBudget?: boolean;
    } | undefined;
    if (!raw || typeof raw !== 'object' || !raw.tokens) return null;
    const tokens = raw.tokens;
    const trimmed = raw.trimmedChars ?? {};
    const trimmedTotal = ['knowledge', 'memory', 'history'].reduce((n, k) => n + (Number(trimmed[k]) || 0), 0);
    return {
      system: Number(tokens.system) || 0,
      memory: Number(tokens.memory) || 0,
      knowledge: Number(tokens.knowledge) || 0,
      history: Number(tokens.history) || 0,
      tools: Number(tokens.tools) || 0,
      user: Number(tokens.user) || 0,
      output: Number(tokens.output) || 0,
      total: Number(raw.totalTokens) || 0,
      trimmedTotal,
      budget: Number(raw.budgetTokens) || 0,
      overBudget: raw.overBudget === true,
    };
  })();
  // zx_20260904_7 I1: 实际 vs 预估 token 偏差%（优先 step 实时值）
  // zx_20261214_2 S5：值已在上面由 `execView.estBiasLive` / `execView.estBiasPct` 给出，此处只做「运行中才实时」的分流，
  //   不再自读 `liveStatus.estBiasPct`（否则同一个偏差又成一式两份）。
  const liveBias = execView.estBiasLive ? execView.estBiasPct : null;
  // zx_20260924_1 M9-c（循名责实）: `via` 此前**没有任何消费面**——同一个 `completion_quality` 有两条互不相干
  //   的产生路径（收口方自评 / 引擎六维），界面上却只看得见一个分 ⇒ 父任务的 95（自评）与子任务的 45（六维）
  //   看起来像同一把尺量出来的。本处把它读出来显示（见下方「完成来源」那行）。
  //   ⚠ **只显示，不改判定**（§4.2 V-8 已裁定取 (a)）。
  // zx_20261105_1 M3: 归档态**优先读「归档时快照」**——归档时 `turnAccountPage` 已把现账翻掉，
  //   评分取快照的 `quality_score`（它只代表归档那一刻，不是当前分）。
  const snapshotActive = statusView.flags.isArchived && !!archivedSnap;
  type CompletionQualityView = {
    score?: number; feedback?: string; via?: string;
    // zx_20261104_1 M1/M2/M8: 达成凭据四态 + 被迫收尾标记（引擎 `buildCompletionAccount` 一处构造）。
    goal_evidence?: 'acceptance_passed' | 'acceptance_passed_with_waivers' | 'acceptance_failed' | 'score_only' | 'none' | 'unjudged';
    premature?: boolean;
    // zx_20261106_1 M7: 引擎收口写的「目标是否真的达成」——收口卡片据此改口（完成 ≠ 达成）。
    goal_achieved?: boolean;
  };
  const liveCompletionQuality = ctx?.completion_quality as CompletionQualityView | undefined;
  const completionQuality: CompletionQualityView | undefined = (() => {
    if (!snapshotActive) return liveCompletionQuality;
    const cq = archivedSnap?.completion_quality as CompletionQualityView | undefined;
    const qs = typeof archivedSnap?.quality_score === 'number' ? archivedSnap.quality_score : undefined;
    if (!cq && qs === undefined) return undefined;
    return { ...(cq ?? {}), ...(qs !== undefined ? { score: qs } : {}) };
  })();
  // zx_20261208_5 S1「双栏」：把**自评**与**引擎复算**两个已有读数并排写出来（差值 + 判读）。
  //   口径只在 main 的 `core/quality-recompute.ts`，措辞只在 `core/quality-label.ts`；
  //   本页只取结果。详情页拿到的是账上那一格（`completion_quality` 单槽），**没有事件表**，
  //   故复算侧除"账本身就是引擎所写（`run_close` 等非自评来路）"外如实缺 ⇒ 文案写「复算未采集」。
  //   ⚠ **只显示，不改判定**（与上面 `completionQuality` 同一条纪律）。
  const qualityPairText = completionQuality
    ? qualityPairLabel(deriveQualityPair(completionQuality, (ctx as { engine_quality?: { score?: unknown; via?: unknown } }).engine_quality ?? null))
    : null;
  // zx_20261106_1 M7: 「完成」不等于「达成目标」——被迫收尾或目标未达成时，交付报告如实改口为
  //   「收口报告（未达目标）」并转琥珀。口径与 IM/父任务回传同源（`premature` 或 `goal_achieved===false`）。
  const completionNotAchieved = completionQuality
    ? (completionQuality.premature === true || completionQuality.goal_achieved === false)
    : false;
  // 来源机器名 → 人话注解。**取值一律原样带出**（`via` 由 main 侧写，如 `finalize_task`/`run_close`/
  //   `update_task_status`，后者另有 `update_task_status:no_output` 这种带后缀的形态）：
  //   本表只加注解、**不当白名单**——将来 main 侧新增取值时，界面照显机器名而不是留白或错标。
  const COMPLETION_VIA_NOTE: Record<string, string> = {
    finalize_task: '由 finalize_task 工具收口判定 —— 本分是「收口方自评」基线，叠加与 run_close 同尺的四道封顶（低于 60 即置暂停、不标完成）；引擎六维复算另记 context_json.engine_quality，不参与本分',
    run_close: '由引擎收口（run_close）判定 —— 本分经引擎六维评估',
    update_task_status: '由 update_task_status 工具判定（编排用出口，未经 finalize 收口门禁）',
  };
  const completionVia = completionQuality?.via;
  const completionViaNote = completionVia
    ? (COMPLETION_VIA_NOTE[completionVia] ?? COMPLETION_VIA_NOTE[completionVia.split(':')[0]!] ?? '')
    : '';
  // zx_20260924_1 M9-b: 「没估时」的如实痕迹（`task_estimate.basedOn === 0` + `note`）——引擎留下的"为什么没估"。
  //   与真估互斥：真估的 `taskEstimate`（:474，要求 `basedOn` 真值）才显示预估徽标，两者不会同屏互否认。
  const estimateMissingNote = (() => {
    const te = (ctx as { task_estimate?: { basedOn?: unknown; note?: unknown } }).task_estimate;
    return te && Number(te.basedOn) === 0 && typeof te.note === 'string' && te.note ? te.note : null;
  })();
  // zx_20260924_1 M9-c: 里程碑缺口的**升格显示**（引擎早就在 `finalize_checks` 里写了那句 [WARN]，
  //   但它是列表里的第 N 行、且只在详情页——此处按"需要处置的项"单列一条并给出**条数**）。
  //   ⚠ **只显示，不拦截**：V-8 已裁定"不改完成决定"。取值面是 main 侧 `finalize_task` 写的数组
  //   （control.ts 的 `bctx.milestones_without_child_tasks`），非本页自算。
  const milestonesWithoutChildTasks: string[] = (() => {
    const raw = (ctx as { milestones_without_child_tasks?: unknown }).milestones_without_child_tasks;
    return Array.isArray(raw) ? raw.filter((x): x is string => typeof x === 'string') : [];
  })();
  // zx_20260906 批2(终核补强): 完成真实性诚实标记透出——update_task_status 直接置 completed 但无真实产出证据 → 显式警示人工复核（不硬拦）
  const autoCompletedNoOutput = !!(ctx as { auto_completed_without_output?: unknown }).auto_completed_without_output;
  // zx_20261016_3 M33-b（四因·目的因）: 子任务的「目的」——拆解时由模型写（`purpose`）、
  //   `planSubtasksFromTemplate` 落进子任务 `context_json.purpose`。四因里只有目的因是**新添**的，
  //   界面上须真的看得见（维特根斯坦·意义即用法：不被消费的标注＝无意义）。
  //   ⚠ **只显示，不改判定**（同 `completionQuality` 一行）；缺键/空串一律不渲染（不拿空行冒充"已标注"）。
  const childPurpose = typeof (ctx as { purpose?: unknown }).purpose === 'string'
    ? (ctx as { purpose: string }).purpose.trim() : '';
  // 四因视图：词表/判据一律取 `four-causes.ts`（零 import 故引得到，与 `healing-outcome.ts` 同形），
  //   界面不手抄"哪几因叫什么、算不算缺"。`depends_on` 是逗号串 ⇒ 先切成数组再喂（否则"有前置"会被读成"无前置"）。
  const childFourCauses = childPurpose
    ? fourCauseOf({
      acceptance_criteria: task?.acceptance_criteria,
      purpose: childPurpose,
      dependsOn: String(task?.depends_on ?? '').split(',').filter(Boolean),
    })
    : [];
  // B2 (2026-09-02): 模板匹配依据（task:create 拆解时落库 matched_method/matched_keywords/matched_similarity）
  // zx_20260924 缺陷B: 这些键**此前从未落过库**（写它们的 UPDATE 少套一层 json_set，被 catch 吞了）⇒ 本行一直不显示。
  // zx_20260924 缺陷C: 另加 matched_field——描述现在也能独立命中，用户须知道命中的是标题还是描述。
  const matchedInfo = (() => {
    try {
      const c = JSON.parse(task?.context_json || '{}');
      if (!c.template || !c.auto_decomposed) return null;
      return {
        tpl: String(c.template).slice(0, 8),
        kw: Array.isArray(c.matched_keywords) ? c.matched_keywords as string[] : [],
        method: c.matched_method as string | undefined,
        sim: c.matched_similarity as number | undefined,
        field: c.matched_field as 'title' | 'description' | undefined,
      };
    } catch { return null; }
  })();
  // zx_20261002 M7（《周易·观》「观国之光」/《庄子·天运》「名者，实之宾也」）: 上面那块**要求有模板**
  //   （`c.template && c.auto_decomposed`），而无模板的三条引擎路——启动即拆（`jobs/ai-task`）、
  //   计划模式（`tools/control` 的 `enter_plan_mode`）、IM 自动拆（`im-router`）——只落 `$.auto_decomposed`，
  //   ⇒ 溯源面板对它们**恒隐藏**，"为何这样拆"无处核对。此处按 `auto_decomposed` **派生来源**：无模板即引擎路。
  //   ⚠ 只改**展示判据**，不动 `context_json` 任何写侧语义（`control.ts` 明写"本路没有模板，不写 `$.template`"是对的）。
  //   ⚠ 闸门 `familyChildren.length > 0`：该标记**同时落在每个子任务**的 ctx 上（M6 字段一致性）——
  //     "我拆出了子"才是"我拆过"的凭据，否则子任务会自称拆解者（名实不符）。
  const engineDecomposed = (!matchedInfo && ctx?.auto_decomposed === true && familyChildren.length > 0)
    ? { count: familyChildren.length }
    : null;
  const budgetUsage = ctx?.budget_usage_ratio as number | undefined;
  const tokensUsed = ctx?.tokens_used as number | undefined;
  // zx_20260910_5 M1: 费用闸水位——与 token 侧对称读数（cost_used/budget_max_cost/cost_gate_active 由引擎落 ctx）
  const costUsed = ctx?.cost_used as number | undefined;
  const costMax = ctx?.budget_max_cost as number | undefined;
  const costUsageRatio = ctx?.cost_usage_ratio as number | undefined;
  const costGateActive = ctx?.cost_gate_active as boolean | undefined;
  // zx_20260910_6 M2: 金额上限的**来源**（'task'/'project'/'none'，由引擎 resolveCostBudget 落 ctx）。
  // 无此读数时，GUI 只能看到 budget_max_cost=0 却分不清「用户没设」与「设了但引擎没读到」——
  // 两者都表现为"没有水位条"，正是本轮要消灭的那类假信息。
  const costSrc = ctx?.cost_budget_src as 'task' | 'project' | 'none' | undefined;
  const costSrcLabel = costSrc === 'task' ? '（任务级）' : costSrc === 'project' ? '（项目级）' : '';
  // 引擎明确记录过"无上限"（新任务写 0 + src='none'；兼容旧任务里 src 缺失但值为 0 的情形）
  const costNoCapKnown = costSrc === 'none' || (costMax != null && costMax <= 0);
  // zx_20261104_1 M6: 费用闸三态（引擎同处落库 cost_gate_reason）。
  // 旧任务无此字段 ⇒ 按既有两字段回退；回退不出（如 cost_gate_active 未落）就不硬猜。
  const costGateReason = (ctx?.cost_gate_reason as 'active' | 'no_cap' | 'no_price' | undefined)
    ?? (costGateActive === true ? 'active' : costNoCapKnown ? 'no_cap' : costMax != null && costMax > 0 ? 'no_price' : undefined);
  const costEstimate = ctx?.cost_estimate as { cost?: number; tokens?: number; inputTokens?: number; outputTokens?: number; model?: string; sideTokens?: number } | undefined;
  // zx_20260905 批1: 需求理解预读 token（三调合一预读成本可见；不并入步进/token 记账，仅提示）
  const preludeUsage = (ctx as { prelude_usage?: { tokens?: number } }).prelude_usage;
  const preludeTokens = preludeUsage && typeof preludeUsage.tokens === 'number' ? preludeUsage.tokens : null;
  // zx_20260906_1 1a/1c: 成本如实透出——执行内旁路子 LLM(1a)与任务完成后后台复盘(1c)的估算 token（独立展示，不并入步进预算）
  const sideTokensCe = costEstimate?.sideTokens;
  const bgReviewUsage = (ctx as { bg_review_usage?: { estTokens?: number } }).bg_review_usage;
  const bgReviewTokens = bgReviewUsage && typeof bgReviewUsage.estTokens === 'number' ? bgReviewUsage.estTokens : null;
  const effectiveBudget = ctx?.budget_max_tokens as number | undefined;
  const archetypeLabel = ctx?.archetype_label as string | undefined;
  // zx_20261030_2 M7: 凭什么判成这个——来源与理由由引擎同一笔账落下；来源不认识的旧值按"无"处理，不印英文码。
  const archetypeSource = ctx?.archetype_source as ArchetypeSource | undefined;
  const archetypeSourceLabel = archetypeSource && ARCHETYPE_SOURCE_LABEL[archetypeSource] ? ARCHETYPE_SOURCE_LABEL[archetypeSource] : '';
  const archetypeReason = typeof ctx?.archetype_reason === 'string' ? (ctx.archetype_reason as string) : '';
  // 覆盖只在六档之内才认（非法/旧值一律回「按默认」）。
  const archetypeOverride = ARCHETYPE_OVERRIDE_OPTIONS.some(o => o.value === ctx?.archetype_override)
    ? (ctx.archetype_override as string)
    : '';
  const finalizeChecks = ctx?.finalize_checks as string[] | undefined;
  const outputValidations = ctx?.output_validations as Array<{ file: string; sufficient: boolean; confidence: number; missingAspects?: string[]; suggestion?: string }> | undefined;
  // zx_20260906_2 批2 (2026-09-06): 验收标准逐条核对证据——finalize 验收 LLM 逐条 {criterion,passed,reason} 落 ctxJson.acceptance_check，此面板逐条可复盘
  // zx_20260916 M1(G9 教训·穷举面): 该形状**跨 root 引 main 侧同一份**——此前是本页手抄的一份匿名类型，
  // 新增 `proposed`/`proposed_checked` 时它必然漏掉（"第二落点"不是只有**词表**，**类型**同样会分家）。
  // zx_20261105_1 M3: 归档态优先读快照里的验收账（现账已清），并在标题注明「归档时快照」。
  // zx_20261128_1 §14 第 2 步：验收派生收进 hook（表达式原样搬，解构名与原先一致 ⇒ 下游零改动）。
  const { acceptanceCheck, acceptanceFromSnapshot, acceptanceVisible, waiverByCriterion, acceptanceWaivedCount, acceptanceFailed } = useAcceptanceView({ ctx, snapshotActive, archivedSnap });
  // zx_20260910_1 M1: 「等待输入」唯一呈现——真源为 ctxJson.awaiting_input（ask_user 与门禁两条暂停路径均持久化），
  //   DB 会话标记仅作旧任务兼容回落，且改取"最后一条"（此前 convs.find 取最旧，会把已回答过的旧问题顶在横幅上）
  const awaitStruct = (ctx as { awaiting_input?: { question?: string; options?: string[]; decision_type?: string; recommendation?: string } }).awaiting_input;
  const awaitMarker = (() => {
    const hits = convs.filter(c => c.role === 'system' && (c.content || '').startsWith('[等待用户输入]'));
    return hits.length > 0 ? (hits[hits.length - 1]!.content || '') : '';
  })();
  const awaitingInput = statusView.flags.isPaused && (!!awaitStruct?.question || !!awaitMarker);
  // zx_20260917 M2 ②: 因由**原文**与**人话**都走 main 的真源（读点 `recordedPauseReason` / 词表 `pauseReasonLabel`）。
  // 空串 = 账上未记因由（M1 收口前的存量直写点）——此时**如实说"因未记录"**，不静默留白、不编一个原因。
  const pauseReasonCode = statusView.flags.isPaused ? recordedPauseReason(task?.context_json) : '';
  const pauseReasonText = pauseReasonLabel(pauseReasonCode);
  // zx_20261116_2 M3「覆」：覆盖完成（验收未重判）要有一眼可见的痕——不把 completed 冒充“验收通过”。
  const completionOverride = (() => {
    if (!statusView.flags.isCompleted) return null;
    try {
      const o = JSON.parse(task?.context_json || '{}').completion_override as
        { by?: string; reason?: string; previous_acceptance?: { passed_total?: number; criteria_total?: number } } | undefined;
      return o && typeof o === 'object' ? o : null;
    } catch { return null; }
  })();
  // zx_20261028_1 M5：暂停附注（如停摆说明）。此前 `$.pause_note` 有写点、**零读点**——写下的处置指引无人看见。
  const pauseNote = statusView.flags.isPaused ? recordedPauseNote(task?.context_json) : '';
  // zx_20260930 M11-5: `stabilizing`（烹小鲜冷却暂态）的成因就在 `context_json.status_changes` 里——
  //   条数如实数出来给用户看，而不是只丢一句"稳定观察中"让人自己去猜为什么。窗口/阈值与
  //   `project-engine.updateStatus` 的 `COOLING_WINDOW_MS`/`MAX_CHANGES` 同值（那边不可从 renderer import，
  //   故此处**只统计不判定**：判定归引擎，本页只把引擎写下的那笔账读出来说人话）。
  const stabilizingChanges = (() => {
    if (!statusView.flags.isStabilizing) return 0;
    const changes = (ctx as { status_changes?: Array<{ at?: string }> } | undefined)?.status_changes;
    return Array.isArray(changes) ? changes.length : 0;
  })();
  const awaitQ = awaitStruct?.question
    ? awaitStruct.question
    : (awaitMarker ? awaitMarker.replace(/^\[等待用户输入\]\s*/, '').replace(/\s*\[选项:.*$/, '').trim() : '');
  // zx_20260930 M3-e（维特根斯坦·同一把尺）: 回落解析改走 `core/im/options.ts` 的 `parseOptions`——
  //   此前本页自带一份 `split(/\s*,\s*|\s*\|\s*/)`，只认**逗号与竖线**两种分隔；而渲染侧（`formatOptions`）
  //   与 IM 匹配侧（`matchApprovalReply`）用的是 ` / | , 、 ; ；` 六种 ⇒ 同一条 `[选项: A / B]`，
  //   IM 里是两个选项、GUI 横幅里**是一个**（"A / B" 整串），点"通过"回传的文字两路对不上。
  //   先问"有没有选项块"再解析：`parseOptions` 把"整段即选项原文"当合法入参，直接喂整条 marker
  //   会把问题正文也切成选项——这里要的是"没有选项就是没有"。（块标记的真源亦只 options.ts 一处。）
  // zx_20261118_2 M1（答）：存量账里「一条选项塞了多行」的形状（S6）在渲染前拆条——
  //   解析真源仍是 `options.ts` 一处；这里只加一道 `normalizeOptionItems`，不另写 split。
  // zx_20261207_1 S3（A1）：单个 option 里用「；」并列两个互斥项时先拆开，避免渲染成一个长按钮。
  const rawAwaitOpt = awaitStruct?.options?.length
    ? awaitStruct.options
    : (OPTION_BLOCK_RE.test(awaitMarker) ? parseOptions(awaitMarker) : []);
  const awaitOpt = normalizeOptionItems(expandSingleCombinedOption(rawAwaitOpt));
  // zx_20261202_5 补：裸标号选项与正文 `- B1：…` 列表去重/合并——避免“第二组只有标号、看起来空白”。
  const awaitView = buildAwaitingOptionsView(awaitQ, awaitOpt);
  const awaitDisplayQ = awaitView.question;
  const awaitDisplayOpts = awaitView.options;
  // zx_20261208_1 D7：模型给的「建议：选项 + 一句理由」——原样上屏，不重写；空串 = 未给建议（不显示）。
  const awaitRecommend = String(awaitStruct?.recommendation ?? '').trim();
  const awaitType = awaitStruct?.decision_type || 'ask_user'; const awaitMulti = (ctx as { awaiting_input?: { multiSelect?: boolean } }).awaiting_input?.multiSelect === true; // zx_20261216_4 S6：多选标记（落库真源；缺省 false = 单选）
  // 审批类（路径/特权/覆盖）必须走 task:respond——只有它写 wa_approvals 指纹（二次免询问），task:resume 不写
  // zx_20261127_4 B1-a：新增 `overwrite_approval`（整篇覆盖他人文档）。它同样**必须**走 respond，
  //   否则用户点了「允许」也不会落 `kind='overwrite'` 指纹，模型重试时再撞同一道闸 = 死循环。
  const awaitIsApproval = awaitType === 'path_approval' || awaitType === 'privilege_approval' || awaitType === 'overwrite_approval';
  // zx_20260904_7 I3 (2026-09-04): 终态建议(确定性规则，读 ctxJson completion_quality/deliverable_unfulfilled)
  const tctxScore = (ctx as { completion_quality?: { score?: number } | { score?: number } }).completion_quality;
  // zx_20261118_2 M5：用户豁免后收口（凭据 `acceptance_passed_with_waivers`）不再把低分当成
  //   「存在未达交付」的返工建议——分值仍是引擎对工作质量的判断（不篡改），但终态已由用户裁定。
  const acceptanceWaivedPass = completionQuality?.goal_evidence === 'acceptance_passed_with_waivers';
  const lowQuality = statusView.flags.isCompleted && !acceptanceWaivedPass && tctxScore && typeof tctxScore.score === 'number' ? tctxScore.score < 60 : false;
  const hasUnfulfilled = !!(ctx as { deliverable_unfulfilled?: unknown }).deliverable_unfulfilled || lowQuality;
  const showSuggest = statusView.flags.isSettledOutcome && !awaitingInput;
  const suggestText = statusView.flags.isFailed
    ? '执行失败：建议先"恢复(保留对话)"继续；若需从零再来可用"重试(清空重跑)"。'
    : hasUnfulfilled
      ? '存在未达交付（低质/产出未落盘）：建议"重新执行"复核产出，或核对扬弃小结/产出物。'
      : '任务已完成：可"重新执行"复核，或查看本次扬弃小结与产出物。';
  // zx_20261128_1 §14：执行态派生值收进 hook（表达式原样搬，解构名与原先一致 ⇒ 下游零改动）。
  const { thinkingSec, execBadgeView, execLine, liveToolNames, executingNow, displayTokens, hbFresh, liveBudgetRatio, liveBudgetMax, effBudgetTok } = useExecutionView({
    task, execState, liveStatus, nowTick, thinkingSince, lastProgressAt, stuckMs, pendingJobAgeMs, heartbeat, streamingText, tokensUsed, effectiveBudget, ctxForm,
  });
  // zx_20261213_3 S5「预算水位」：已用 / 生效上限 → 水位与剩余（换算只在 `exec-metrics` 一处）。
  const budgetWater = budgetWaterOf(execView.tokensUsed, effBudgetTok);
  const curRatio = liveBudgetRatio != null ? liveBudgetRatio : (budgetUsage != null ? Number(budgetUsage) : (effBudgetTok > 0 && displayTokens > 0 ? Math.min(1, displayTokens / effBudgetTok) : null));
  const BAND_OF = (r: number): number => (r >= 0.98 ? 5 : r >= 0.95 ? 4 : r >= 0.75 ? 3 : r >= 0.60 ? 2 : 1);
  const curBand = curRatio == null ? 0 : BAND_OF(curRatio);
  // zx_20260910_5 M1: 费用闸带位（与 token 侧同一档位定义，供费用水位条着色）
  const costBand = costUsageRatio == null ? 0 : BAND_OF(costUsageRatio);
  const [budgetFlash, setBudgetFlash] = useState<string | null>(null);
  const budgetBandPeakRef = useRef(0);
  const budgetFlashTimerRef = useRef<number | undefined>(undefined);
  useEffect(() => {
    if (curBand > 0 && budgetBandPeakRef.current > 0 && curBand > budgetBandPeakRef.current) {
      const m = curBand >= 5 ? '已接近强制收尾(98%)' : curBand === 4 ? '预算已达95%·将收窄工具并防死锁' : curBand === 3 ? '预算已达75%·收敛档' : '预算已达60%·收敛档';
      setBudgetFlash(`预算已用 ${Math.round((curRatio ?? 0) * 100)}% → ${m}`);
      if (budgetFlashTimerRef.current !== undefined) window.clearTimeout(budgetFlashTimerRef.current);
      budgetFlashTimerRef.current = window.setTimeout(() => setBudgetFlash(null), 4000);
    }
    if (curBand > budgetBandPeakRef.current) budgetBandPeakRef.current = curBand;
  }, [curBand, curRatio]);
  useEffect(() => () => { if (budgetFlashTimerRef.current !== undefined) window.clearTimeout(budgetFlashTimerRef.current); }, []);
  useEffect(() => { budgetBandPeakRef.current = 0; setBudgetFlash(null); }, [task?.id]);

  // zx_20260907 M3(复核补): 父/依赖任务显示名——同项目任务表查标题，查不到回退短 id(原直显原始 id 不可读)
  const taskNameOf = (id?: string | null): string => {
    if (!id) return '';
    return taskList.find((t) => t.id === id)?.title || `${id.slice(0, 8)}...`;
  };
  // zx_20260908 优化4/5: 关联任务(父/前置/子)可直接跳转——保留原始 id 供 navigate；名称经 taskNameOf 查表显示
  const depIds = String(task?.depends_on || '').split(',').map((s) => s.trim()).filter(Boolean);
  // zx_20260913 M3-5(名实相符): 前置阻塞态**按状态算**——旧文案只要 depends_on 非空就喊"被前置依赖阻塞"，
  // 于是"前置早已完成"和"前置已失败永不满足"看起来一模一样。判据取 dep-graph 唯一真源。
  // zx_20260917 M3: 第四个取值函数给前置的 `context_json`——`paused` 前置按**因由**细分（因等子而暂停者
  // 会零人工自解），不传则暂停一律按保守的"须人工"说 ⇒ 会把等子而暂停的前置误报成"永不可满足"。
  const depInfo = depBlockInfo(
    depIds,
    (id) => taskList.find((t) => t.id === id)?.status,
    (id) => taskNameOf(id),
    (id) => taskList.find((t) => t.id === id)?.context_digest,
  );
  // zx_20261116_3 M5「拆」：暂停的前置给一个**可操作出口**（此前只能跳过去再自己找按钮）。
  const pausedDep = depIds.find((id) => presentTaskStatus(taskList.find((t) => t.id === id)?.status).flags.isPaused);
  // zx_20261202_5 S2：failed/archived 前置永不可恢复——给「移除不可满足的前置」一键（复用 saveDeps/task:update）。
  const deadDepIds = depIds.filter((id) => {
    const df2 = presentTaskStatus(taskList.find((t) => t.id === id)?.status).flags;
    return df2.isFailed || df2.isArchived;
  });
  // zx_20261208_4 S1：「有几个子在跑」原先在本页算了两遍（下面 nextAction 与首屏三问各一次），
  //   现按呈现模块的 `isRunningNow` 只算一处，两处共用。
  const runningChildrenCount = familyChildren.filter((c) => presentTaskStatus(c.status).flags.isRunningNow).length;
  // zx_20261111_3「显」：第一行——只喂**已算好的事实**，优先级由 `core/next-action.ts` 一处定。
  //   `depState` 只在确有前置时才有意义（无前置 ⇒ `met`，免得"没有前置"被当成"还没满足"）。
  const taskNextAction = nextActionForTask({
    status: task?.status ?? null,
    awaitingInput,
    awaitingQuestion: awaitQ || null,
    depState: depInfo.total > 0 ? depInfo.state : 'met',
    depText: depInfo.text || null,
    execState: execState?.state ?? null,
    progressAgeMs: ageMsOf(lastProgressAt, nowTick),
    runningChildren: runningChildrenCount,
    pauseReason: pauseReasonText || pauseNote || null,
    // zx_20261121_3 M2：读不到给 null（不当作 0），首行据此只对「确实有待审经验」改口。
    pendingLessonCount: lessonsOk ? lessonsOk.count : null,
  });
  function handleTaskNextAction(aid: NextActionId): void {
    if (!task) return;
    // zx_20261121_3 M2「用·地」：经验卡就在本页——滚过去即可，不跳外链、不新开模态。
    if (aid === 'review_lesson') {
      document.getElementById('task-lesson-card')?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      return;
    }
    // zx_20261116_1 M4「接」：按状态分流，不再把 pending 的「开始执行」接到 task:resume
    //   （那条通道只接受 paused/failed/completed，pending 会被 INVALID_STATUS 拒）。
    const route = resolveNextActionRoute(aid, task.status);
    if (route === 'reply') setShowReply(true);
    else if (route === 'start') void handleStatus(task.id, 'running');
    else if (route === 'resume') void handleResume(task.id);
  }
  /**
   * zx_20261214_2 S2：`StateCoreInfo` 的「下一步」项把动作名回交到这里——**转调既有函数**，不新造动作：
   *   · `resume`         → 既有 `handleResume`（与暂停横幅 / 动作条同一个恢复入口）；
   *   · `adjustBudget`   → 既有「预算账位」锚点 `#stage-budget`（本页既有块，先于结论段）；
   *   · `openMilestones` → 既有「里程碑」锚点 `#stage-milestones`（过程段内）；
   *   · `openDeliverables` → 既有「产出物」锚点 `#stage-artifacts`（证据段内）。
   * 只滚不改：不新增状态、不动展开档、不直接改任务状态（改状态仍只走横幅/动作条/按钮的真实入口）。
   */
  function handleCoreAction(action: CoreAction): void {
    if (!task) return;
    switch (action) {
      case 'resume': void handleResume(task.id); break;
      case 'adjustBudget': jumpToStage('stage-budget'); break;
      case 'openMilestones': jumpToStage('stage-milestones'); break;
      case 'openDeliverables': jumpToStage('stage-artifacts'); break;
    }
  }
  // zx_20261112_1 B4「诊」: 操作分层与子任务树——判据全在纯模块，页面只负责画与转调用。
  const actionLayout = task ? taskActionLayout(task.status) : null;
  const familyTree = buildTaskTree(familyChildren, task?.id ?? null);
  const familyRows = flattenTaskTree(familyTree, collapsedChildren);
  const famProgress = familyProgress(familyChildren);
  const toggleChildCollapse = (cid: string): void => setCollapsedChildren((prev) => {
    const next = new Set(prev);
    if (next.has(cid)) next.delete(cid); else next.add(cid);
    return next;
  });
  function runTaskAction(key: TaskActionKey): void {
    if (!task) return;
    switch (key) {
      case 'attach': void handleAttachFiles(task.id); break;
      case 'execute': void handleStatus(task.id, 'running'); break;
      case 'pause': void handleStatus(task.id, 'paused'); break;
      case 'interrupt': void handleInterrupt(task.id); break;
      case 'resume': void handleResume(task.id); break;
      case 'requeue': void handleStatus(task.id, 'pending'); break;
      case 'reply': setReplyText(''); setShowReply(true); break;
      case 'inject': setInjectText(''); setShowInject((v) => !v); break;
      case 'retry': void handleRetry(task.id); break;
      case 'rerun': void handleRetry(task.id); break;
      case 'complete': void handleStatus(task.id, 'completed'); break;
      case 'archive': void handleArchive(task.id); break;
      case 'delete': void handleDelete(task.id); break;
      case 'create_from_original': void handleArchiveDraft(); break;
    }
  }
  // M3-4: 前置可编辑——候选=同项目、非自身、非归档、且未在前置内
  const depCandidates = taskList.filter((t) => t.project_id === task?.project_id && t.id !== task?.id && !presentTaskStatus(t.status).flags.isArchived && !depIds.includes(t.id));
  const [depPickerOpen, setDepPickerOpen] = useState(false);
  const [depPickId, setDepPickId] = useState('');
  const [depSaving, setDepSaving] = useState(false);
  const saveDeps = async (next: string[]): Promise<void> => {
    if (!task) return;
    setDepSaving(true);
    try {
      await tasks.update(task.id, { depends_on: next.join(',') });
      setDepPickerOpen(false);
      setDepPickId('');
      loadProject();
    } catch (e) { reportAction(e); } finally { setDepSaving(false); }
  };
  // zx_20261115_4 M1「岗」：补派 / 改派 / 解绑岗位。选项取本项目启用岗位（与建单表单同源 IPC）。
  useEffect(() => {
    const pid = task?.project_id;
    if (!pid) { setPosOptions([]); return; }
    let alive = true;
    void positionsApi.forProject(pid)
      .then((r) => { if (alive) setPosOptions(Array.isArray(r.positions) ? r.positions.map((p) => ({ id: p.id, name: p.name })) : []); })
      .catch(() => { if (alive) setPosOptions([]); });
    return () => { alive = false; };
  }, [task?.project_id]);
  const savePosition = async (nextId: string): Promise<void> => {
    if (!task) return;
    setPosSaving(true);
    try {
      await tasks.update(task.id, { positionId: nextId });
      await selectTask(task.id);
    } catch (e) { reportAction(e); } finally { setPosSaving(false); }
  };

  // 所有 hook 均已在上方执行完毕，此后可安全提前返回（防"加载后 hook 数量变化"白页）
  if (loading) return <div className="flex justify-center py-12"><div className="animate-spin h-8 w-8 border-2 border-accent border-t-transparent rounded-full"/></div>;
  if (!task) {
    // zx_20261110_1 B5: 一读失败 ≠ 真不存在——给「重试」；「返回列表」保留原路。
    return (
      <Section padded={false} className="p-10 text-center">
        <p className="text-ink-mute mb-3">任务不存在或已删除（可能来自过期通知）</p>
        {error && <p className="text-bad text-xs mb-3 break-words">{error}</p>}
        <div className="flex items-center justify-center gap-2">
          <button onClick={() => navigate('/tasks')} className="px-4 py-2 border border-line text-ink-soft rounded-control text-lead hover:bg-paper">返回任务列表</button>
          <button onClick={() => void loadProject()} className="px-4 py-2 bg-accent text-paper rounded-control text-lead hover:bg-accent/90">重试</button>
        </div>
      </Section>
    );
  }

  // zx_20260923_1 M3（道德经·四十八章「为道日损」）: 「产出物」块——**默认折叠**，
  //   且整块渲染在「事件时间线」**之上**（用户 2026-09-23 点名：把产出物移到事件时间线上面）。
  //   抽成变量只为让"位置"与"清单内容"两件事分开改；**每一行**内部逐字未动
  //   （类型 / 主要成果 / 归属 / 已验收 / 另有写过，五处标注全在）。折叠头额外报**条数**——
  //   折叠态下若连有几条都看不见，那就不叫"默认折叠"，叫"默认消失"。
  //   ⚠ 订正（zx_20260924 §2c UI-3，2026-09-24）：本句原写"清单内部**逐字未动**"——UI-3 把**摆法**
  //   由一维平铺换成目录树后，这句对"行的**集合**"仍真、对"**排列**"已假。逐字未动的范围自此限定为**行内**，
  //   排列由 `buildDeliverableTree` 决定（摆法不筛件：展平后逐条相等，rr 【UI】束④钉住）。
  // zx_20260924 §2c UI-1（用户 2026-09-24 点名）: 「记忆注入」**上移**至「本次附件」之上、「产出物」之前，
  //   并改为**默认折叠**。上移由头：它与「本次附件」同族——都是"本次任务往上下文里放了什么"
  //   （前者放既往记忆、后者放本次素材），「产出物」是输出那一头 ⇒ 一族对着产出物成"一进一出"，
  //   比把 M7 刚建立的"一进一出"拆开更合读法。折叠由头与 M3/M7 一字不差（全铺开时长距滚动）。
  //   **块内逐字未动**（类型 / 可信度 / tag / 召回理由 / 内容 / 「降权」「删除」两钮全在）——
  //   本次只改"位置"与"默认可见性"，**不删功能**（承 zx_20260923_1 M3 的同一取舍）。
  // zx_20261206_2 §5 S3「记忆可解释就地化」：记忆注入块**上移到证据段顶部**（锚点 `#stage-memory`），
  //   默认展开焦点 `WM_WINDOW_CAP`（7±2）条、其余折叠为「另有 N 条在池」——由 `TaskMemoryInjectCard` 承载，
  //   7 这个数只从 `core/memory-select.ts` 引（组件内不写死），使「为什么系统记得这个」一步可达。
  const memBlock = memoryInjection.length > 0 && (
    <div id="stage-memory">
      <TaskMemoryInjectCard
        items={memoryInjection}
        onDownweight={(id) => void handleDownweightMemory(id)}
        onDelete={(id) => void handleDeleteMemory(id)}
      />
    </div>
  );

  // zx_20261113_1 B3「用」: 岗位注入——**本次上下文真带了哪几条岗位知识**（说明/规范/技能/知识/可迁移经验）。
  //   数据来自执行体写下的 `context_json.injected_position` 快照；旧任务无此键 ⇒ 整块不渲染（不编）。
  const posInjected = (() => {
    const raw = (ctx as { injected_position?: unknown }).injected_position;
    if (!Array.isArray(raw)) return [] as Array<{ kind: string; refId: string; chars: number; preview: string }>;
    return raw
      .filter((r): r is Record<string, unknown> => !!r && typeof r === 'object')
      .map((r) => ({
        kind: String(r.kind ?? ''),
        refId: String(r.refId ?? ''),
        chars: Number(r.chars) || 0,
        preview: String(r.preview ?? ''),
      }))
      .filter((r) => r.preview.trim() !== '');
  })();
  const posInjectBlock = posInjected.length > 0 && (
    <details className={FOLD_DETAILS_CLASS}>
      <summary className={FOLD_SUMMARY_CLASS}>
        <FoldHead>
          <Users className="w-4 h-4 text-ok shrink-0" />岗位注入
          <span className="text-micro font-normal text-ink-mute">（{posInjected.length} 条 · 本次上下文真带了哪几条岗位知识）</span>
        </FoldHead>
      </summary>
      <div className="px-4 pb-4 space-y-1">{posInjected.map((p, i) => (
        <div key={`${p.refId}:${i}`} className="flex items-start gap-2 text-lead py-1 px-2 hover:bg-paper rounded">
          <span className="text-micro px-inline py-hair rounded bg-ok-soft text-ok shrink-0">{POSITION_INJECT_KIND_LABEL[p.kind] ?? p.kind}</span>
          <span className="text-xs text-ink-soft flex-1 min-w-0 truncate" title={p.preview}>{p.preview}</span>
          <span className="text-micro text-ink-mute shrink-0">{p.chars} 字</span>
        </div>
      ))}</div>
    </details>
  );

  // zx_20260924 M7: 「本次附件」——**本次任务带了什么件、每件去了哪里**，此前渲染层零处引用（用户看不见）。
  //   `attachments_outcomes` 由引擎在装配那一刻落库（`agent-executor.ts`），与入站登记的 `attachments`
  //   是两回事：前者是**去向**（内联/未内联/失败 + 原因 + 盘上路径），后者是**来件登记**。
  //   **老任务没有此键 ⇒ 空数组 ⇒ 整块不渲染**（不显示"0 个附件"那种编造出来的事实）。
  const atts = parseAttachmentOutcomeViews((ctx as { attachments_outcomes?: unknown }).attachments_outcomes);
  //   与「产出物」相邻（一进一出），折叠形与 M3 的产出物/对话历史一致；折叠头报**件数**——
  //   折叠态下连有几件都看不见就不叫"默认折叠"，叫"默认消失"（同 M3 的由头）。
  const attsBlock = atts.length > 0 && (
    <details className={FOLD_DETAILS_CLASS}>
      <summary className={FOLD_SUMMARY_CLASS}>
        <FoldHead>
          <Paperclip className="w-4 h-4 text-accent shrink-0" />本次附件
          <span className="text-micro font-normal text-ink-mute">（{atts.length} 件）</span>
        </FoldHead>
      </summary>
      <div className="px-4 pb-4 space-y-1">{atts.map((a, i) => (
        <div key={i} className="text-lead py-1 px-2 hover:bg-paper rounded">
          <div className="flex items-center gap-2 min-w-0">
            <span className="text-xs font-mono text-ink-mute shrink-0">{a.family}</span>
            <span className="truncate" title={a.fileName}>{a.fileName}</span>
            {typeof a.bytes === 'number' && <span className="text-micro text-ink-mute shrink-0">{a.bytes} B</span>}
            <span className={`ml-auto shrink-0 text-micro px-inline py-hair rounded-full ${ATT_TONE[a.status]}`}>{ATTACHMENT_STATUS_LABEL[a.status]}</span>
          </div>
          {a.reason && <p className="text-xs text-ink-mute mt-hair break-words">原因：{a.reason}</p>}
          <p className="text-mini text-ink-mute font-mono truncate" title={a.path}>盘上：{a.path}</p>
        </div>
      ))}</div>
    </details>
  );

  // zx_20261107_1 B9: 产出物的树构建/折叠/分页摆法已整体搬进 `TaskArtifacts`（渲染点见下方）；
  //   判据仍在本页——`delivs`/`delivTotal`/`delivExhausted`/`delivMoreBusy` 与两个开关按 props 传入。

  // zx_20261205_3 A2：策略暂停且已用 ≥ 上限时，先给「提高上限并恢复」的出口（UI 在 PolicyPauseBanner）。
  const policyResume = pauseReasonCode === 'policy_paused' ? policyResumeView(tokensUsed, Number(settings['policy.budget_tokens']) || 3_000_000) : null;

  // ── S12 首屏三问：口径唯一真源 main/task-first-screen.ts（纯函数，零 IO），页面只喂事实、只画。
  // ── S3 三实：耗时/成本/产出/改动四槽位——页面按真源喂原始事实，缺者留 null（⇒「未采集」）。
  //   耗时：created_at → 终态用 updated_at，在跑至当前时刻；
  //   成本：displayTokens（token 直出口径，用户 2026-12-08 裁定 A）；
  //   产出：delivTotal（既有交付物真源）；改动：本页无 `git status --porcelain` 真源 ⇒ null（未采集，不编数）。
  //   库内时间是 UTC 无 `Z` 串 ⇒ 必须过 parseDbTime（经 elapsedMsBetweenDbTimes），否则按本地时区差 8 小时。
  const firstScreenTerminal = statusView.flags.isCompleted || statusView.flags.isArchived || statusView.flags.isFailed;
  // zx_20261210_1 S3（I2）：耗时口径＝**执行耗时**（首个 executing 事件起），不再把排队/等待算进去
  //   （真标本：15:14 建单、16:04 才开跑，旧口径显示 56 分钟而真实执行约 7 分钟）。
  //   从未开跑 ⇒ 无执行起点，回落建单时刻（此时“耗时”就是排队至今，语义如实）。
  const firstScreenElapsedMs = elapsedMsBetweenDbTimes(execStartedAt ?? task.created_at, firstScreenTerminal ? task.updated_at : null, Date.now());
  // zx_20261209_2 S2「显」：指定模型未被采用（降档）⇒ 首屏显著徽标，不再只藏在「为什么选它」折叠里。
  const modelDowngrade = modelDowngradeView(modelSelection);
  const firstScreen = decideFirstScreen({ title: task.title, status: task.status, execState: execState?.state ?? null, nextAction: taskNextAction, pauseReason: pauseReasonCode || null, acceptance: { verified: acceptanceCheck?.verified ?? null, reason: acceptanceCheck?.reason ?? null, criteriaTotal: acceptanceCheck?.criteria_total ?? null }, children: { running: runningChildrenCount, total: familyChildren.length }, progressText: stepInfo || null, spend: { elapsedMs: firstScreenElapsedMs, tokens: typeof displayTokens === 'number' && displayTokens > 0 ? displayTokens : null }, yield: { deliverables: typeof delivTotal === 'number' ? delivTotal : null, filesChanged: null } });
  // 两枚事实 chip 取不到就「未采集」（不可知须显式标注）。
  const execChipText = selfRemote.nodeId ? '远端执行' : execState?.state ? '本机执行' : '执行：未采集';
  const ledgerChipText = !!stepsLedger || (typeof displayTokens === 'number' && displayTokens > 0) ? '账：真实累计' : '账：未采集';
  // zx_20261220_1 S5/S6：首屏唯一投影（六态 ≤7 行；进度/预算水位/模型/暂停原因去重一词一义）。
  const taskHeadline = buildTaskHeadlineView({ status: task.status, firstScreen, nextAction: taskNextAction, goalInfo, depInfo, effBudgetTok, taskEstimate, liveStatus, stepsLedger, familyChildren, injectionSummary, curRatio, pauseReasonCode, pauseNote, awaitingInput, autoResume: task.autoResume, completionQuality, completionEngine: (ctx as { engine_quality?: { score?: unknown; via?: unknown } }).engine_quality ?? null, delivs, failureReason: (ctx as { failure_reason?: unknown }).failure_reason, modelText: modelChipText(modelSelection) ?? undefined, modelTitle: modelChipTitle(modelSelection) ?? undefined, efficiency: (ctx as { completion_efficiency?: { stepsUsed?: number | null; ratio?: number | null; waste?: { wastedSteps?: number; denied?: number; tool_error?: number; build_failed?: number; repeat_call?: number } | null } | null }).completion_efficiency ?? null, archiveReason: statusView.flags.isArchived ? (archiveReason || '未填写理由') : null, conclusion: statusView.flags.isCompleted && typeof completionQuality?.feedback === 'string' ? completionQuality.feedback.trim() || null : null });
  // 完成摘要（TaskCompletionDigest）仍读既有 coreInfoFacts 的结论/目标两项（completionDigestProps 同源）。
  const coreInfoFacts: CoreInfoFacts = {
    nextStep: taskNextAction.action?.label || statusView.nextAction || undefined,
    model: modelChipText(modelSelection) ?? undefined,
    steps: stepsLedger?.used != null ? `本轮 ${stepsLedger.used} 步` : undefined,
    budgetWater: typeof curRatio === 'number' ? `已用 ${Math.round(curRatio * 100)}%` : undefined,
    pauseReason: pauseReasonText || pauseNote || undefined,
    needYou: firstScreen.needYou.text || undefined,
    failureReason: typeof (ctx as { failure_reason?: unknown }).failure_reason === 'string' ? String((ctx as { failure_reason?: unknown }).failure_reason).trim() || undefined : undefined,
    // zx_20261214_1 B0（M25）：结论用真实结论文本（finalize 摘要），不再拿质量分冒充；
    //   完成质量/目标达成在同一块补齐，证据段交付报告不再重复这两项。
    conclusion: statusView.flags.isCompleted && typeof completionQuality?.feedback === 'string'
      ? completionQuality.feedback.trim() || undefined
      : undefined,
    deliverables: typeof delivTotal === 'number' ? `${delivTotal} 件` : undefined,
    quality: statusView.flags.isCompleted && typeof completionQuality?.score === 'number'
      ? `★${completionQuality.score} 分${completionQuality?.via === 'finalize_task' ? '（自评）' : ''}`
      : undefined,
    goal: statusView.flags.isCompleted
      ? (goalInfo?.goal ? String(goalInfo.goal) : (completionNotAchieved ? '未达成' : '已达成'))
      : undefined,
    archiveReason: statusView.flags.isArchived ? archiveReason || '未填写理由' : undefined,
  };
  // ── S11 四段默认展开态由状态机定（不读历史）：结论段常开，执行中开过程，已收口/归档开证据。
  const stageProcessOpen = statusView.flags.isRunningNow;
  const stageEvidenceOpen = statusView.flags.isCompleted || statusView.flags.isArchived || (statusView.flags.isPaused && !!acceptanceCheck && (acceptanceCheck.verified === false ? ((acceptanceCheck.failed ?? []).length > 0 || (acceptanceCheck.criteria_total ?? 0) > 0) : acceptanceFailed));
  // ── S12 暂停/策略横幅置于动作条之上：暂停态 横幅 → 三问条 → 动作条（理由先于动作，孙子·先胜后战）。
  const pauseBanner = statusView.flags.isPaused && !awaitingInput ? (policyResume ? (
    <PolicyPauseBanner view={policyResume} onWriteLimit={async (next) => {
      // zx_20261212_1 P2（A-F6）：暂停横幅「提高上限」此前只写 `policy.budget_tokens`，而执行硬闸读的是
      //   任务级 `budget.max_tokens_per_task`（resolveTaskBudget 优先读它）⇒ 调了预算仍立即再停。
      //   这里改为**同时**写任务级 token 预算（硬闸真源 + GUI 水位读数）与 policy 预算（策略预算口径）。
      await tasks.context(task.id, { max_tokens_per_task: next });
      await invoke('settings:set', 'policy.budget_tokens', String(next));
    }} onResume={() => handleResume(task.id)} onMessage={setActionMsg} disabled={actionLocked} />
  ) : (
    <div className="p-2 mb-3 bg-warn-soft border border-warn/30 rounded-control"><div className="flex items-center gap-2"><span className="w-2 h-2 rounded-full bg-warn animate-pulse"/><span className="text-lead text-warn font-medium">{pausedBannerHeadline({ reason: pauseReasonCode, reasonLabel: pauseReasonText, failed: (acceptanceCheck?.failed ?? []).length, total: acceptanceCheck?.criteria_total ?? 0, autoResume: task.autoResume ?? null })}</span><span className="text-xs text-warn">{pausedBannerHint(pauseReasonCode, task.autoResume ?? null)}</span>{(acceptanceFailed || (!!acceptanceCheck && acceptanceCheck.verified === false && (acceptanceCheck.failed ?? []).some((f: any) => (f as { waived?: boolean }).waived !== true))) && <button type="button" onClick={() => document.getElementById('acceptance-check')?.scrollIntoView({ behavior: 'smooth', block: 'start' })} className="text-xs px-2 py-1 bg-surface border border-warn/30 text-warn rounded hover:bg-warn-soft">查看验收块</button>}<button onClick={()=>handleResume(task.id)} disabled={actionLocked} className="ml-auto flex items-center gap-1 px-2 py-1 bg-accent text-paper rounded text-xs hover:bg-accent/90 disabled:opacity-50 disabled:cursor-not-allowed"><RotateCcw className="w-3 h-3"/>{task.autoResume?.due ? '立即恢复（接管）' : '恢复'}</button></div>
      {pauseNote && <p className="mt-2 text-xs text-warn whitespace-pre-wrap break-words bg-warn-soft/60 rounded p-2">{pauseNote}</p>}
      <div className="flex items-center gap-2 mt-2"><input value={bannerReply} onChange={e=>setBannerReply(e.target.value)} onKeyDown={e=>{if(e.key==='Enter')handleResumeWithNote(task.id);}} className="flex-1 px-2 py-1 border border-warn/30 rounded text-xs bg-surface" placeholder="附言（可选）：告诉它恢复后要注意什么，随本次恢复注入执行"/><button onClick={()=>handleResumeWithNote(task.id)} disabled={!bannerReply.trim()||actionLocked} className="shrink-0 px-2 py-1 bg-ok text-paper rounded text-xs hover:bg-ok disabled:opacity-50 disabled:cursor-not-allowed">附言并恢复</button></div></div>
  )) : null;

  // ── S2（方案 §5 S2 / H4「判断先于底账」）：结论段的档案组内容 ────────────────────────
  //   需求理解卡 / 建议下一步 / 子任务目的 都是**回看用**的底账，判读「这是什么任务」时不必先看；
  //   它们在结论段段尾收进**一个**默认折叠组（`TaskArchiveFold`），与「完成摘要 / 任务目标」两个判断块分层。
  //   定义在 `return` 之前、段内只留注入点，是为了让段头「N 块」数的是**并列判断块**，
  //   而不是把档案内容也算成首屏并列块（L3 数字同源：段头 N == 真实并列子块数）。
  const requirementCard = (ctx as unknown as { requirement_card?: string }).requirement_card;
  const conclusionArchive = (
    <>
      {requirementCard && (
        <div>
          <div className="flex items-center gap-1 text-mini font-medium text-ink-soft"><ClipboardList className="w-3.5 h-3.5 shrink-0" />需求理解卡</div>
          <pre className="mt-1 whitespace-pre-wrap break-words font-mono text-mini leading-relaxed text-ink-soft">{requirementCard}</pre>
        </div>
      )}
      {showSuggest && (
        <div>
          <div className="text-mini text-ink-soft">{suggestText}</div>
          <div className="mt-1 flex flex-wrap items-center gap-2">
            {statusView.flags.isFailed && <button type="button" onClick={() => handleResume(task!.id)} disabled={actionLocked} className="text-micro px-2 py-1 bg-accent text-paper rounded hover:bg-accent/90 disabled:opacity-50 disabled:cursor-not-allowed">恢复（保留对话）</button>}
            {statusView.flags.isFailed && <button type="button" onClick={() => { setShowRunEvidence(true); document.getElementById('run-evidence')?.scrollIntoView({ behavior: 'smooth', block: 'start' }); }} className="text-micro px-2 py-1 bg-sidebar text-sidebar-ink rounded hover:bg-sidebar">查看运行证据</button>}
            <button type="button" onClick={() => handleRetry(task!.id)} disabled={actionLocked} className="text-micro px-2 py-1 bg-accent text-paper rounded hover:bg-accent/90 disabled:opacity-50 disabled:cursor-not-allowed">重试（清空重跑）</button>
          </div>
        </div>
      )}
      {childPurpose && (
        <div>
          <div className="flex items-center gap-1 text-mini font-medium text-ink-soft"><Target className="w-3.5 h-3.5 shrink-0" />子任务目的<span className="text-micro font-normal text-ink-mute">（四因·目的因）</span></div>
          <p className="text-mini text-ink-soft">{childPurpose}</p>
          <div className="mt-1 flex flex-wrap gap-x-4 gap-y-inline">
            {childFourCauses.map((c) => (
              <span key={c.cause} title={c.basis} className={`text-micro ${c.state === 'missing' ? 'text-warn' : 'text-ink-mute'}`}>
                {c.label.split('（')[0]}：{c.state === 'carried' ? '已在条目' : c.state === 'runtime' ? '运行期承担' : '缺'}
              </span>
            ))}
          </div>
        </div>
      )}
    </>
  );

  return (
    <div>
      {/* zx_20261110_1 B5: 归档理由内嵌输入（替代 window.prompt）——顶层归档与子任务「放弃」共用一块 */}
      {archivePrompt && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/30 p-4" role="dialog" aria-modal="true">
          <div className="bg-surface rounded-card shadow-raise w-full max-w-md p-4 space-y-3">
            <p className="text-lead font-medium">归档须写明放弃理由</p>
            <p className="text-xs text-ink-mute">该子任务停在「验收未判 / 验收失败」。理由会显示在任务详情里，供之后回看。</p>
            <textarea
              autoFocus
              rows={3}
              value={archivePrompt.reason}
              onChange={(e) => setArchivePrompt((p) => (p ? { ...p, reason: e.target.value } : p))}
              placeholder="例如：判据与任务目标无关，已由人工新开任务重做"
              className="w-full border rounded-control p-2 text-lead resize-none focus:outline-none focus:ring-2 focus:ring-accent/30"
            />
            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setArchivePrompt(null)} className="px-3 py-inline text-lead border rounded-control text-ink-soft hover:bg-paper">取消</button>
              <button type="button" onClick={() => void confirmArchivePrompt()} disabled={!archivePrompt.reason.trim()} className="px-3 py-inline text-lead bg-accent text-paper rounded-control hover:bg-accent/90 disabled:opacity-50">确认归档</button>
            </div>
          </div>
        </div>
      )}
      <div className="flex items-center gap-3 mb-6">
        <button aria-label="返回" onClick={() => navigate('/tasks')} className="p-1 hover:bg-paper rounded"><ArrowLeft className="w-5 h-5"/></button>
        <h2 className="font-display text-lead font-semibold">{projectName}</h2>
        <span className="text-lead text-ink-mute">· {taskList.length} 个任务</span>
        <div className="flex-1"/>
        <button aria-label="刷新" onClick={() => { void (async () => { await loadProject(); if (task?.id) await selectTask(task.id); reloadPlanMilestones(); })(); }} title="刷新任务与方案里程碑" className="p-1.5 hover:bg-paper rounded"><RefreshCw className="w-4 h-4"/></button>
        {/* zx_20261208_4 S6「折叠层级可控」：两档展开——仅看结论 / 展开全部。
            按页面持久化（`wa.collapseMode.TaskDetailPage`），下次进来自动复原；
            再点一次当前档位 = 取消接管（回到「按状态机默认展开」，清掉快照键）。 */}
        <div role="group" aria-label="展开档：仅看结论 / 展开全部" className="flex items-center rounded-control border overflow-hidden">
          {COLLAPSE_MODE_OPTIONS.map((opt) => {
            const pressed = isModePressed(collapseMode, opt.mode);
            return (
              <button
                key={opt.mode}
                type="button"
                aria-pressed={pressed}
                title={pressed ? `${opt.hint}（再点一次恢复按状态展开）` : opt.hint}
                onClick={() => setCollapseMode(pressed ? null : opt.mode)}
                className={`px-2 py-inline text-micro whitespace-nowrap ${pressed ? 'bg-accent text-paper' : 'bg-surface text-ink-soft hover:bg-paper'}`}
              >
                {opt.label}
              </button>
            );
          })}
        </div>
        <button onClick={() => { setCreateCtx({ mode: 'child' }); setNewTask({ title: '', description: '', acceptance_criteria: '', planTaskId: '', deadlineAt: '', permissionScope: '', deliverableFormat: '' }); setShowCreate(true); }} title="为当前任务新建子任务" className="flex items-center gap-1 px-3 py-inline bg-accent text-paper rounded-control text-lead hover:bg-accent/90"><Plus className="w-3.5 h-3.5"/>新建子任务</button>
      </div>
      {error && <p className="text-bad text-lead mb-4">{error}</p>}
      {/* G2 (2026-09-04_2 整改): 动作"两态"回执——被拒原因显式透出（乐观先行 + 真实回执/失败原因） */}
      {actionMsg && (
        <div className="flex items-center gap-2 mb-4 px-3 py-2 bg-warn-soft border border-warn/30 rounded-control text-lead text-warn">
          <AlertTriangle className="w-4 h-4 shrink-0 text-warn" />
          <span className="flex-1">{actionMsg}</span>
          <button aria-label="关闭" type="button" onClick={() => setActionMsg('')} className="text-warn hover:text-warn"><X className="w-4 h-4" /></button>
        </div>
      )}

      {/* 任务详情：S11 四段分组 + S12 首屏三问 */}
      <div className="space-y-4">
        <TaskStageNav />
        {task ? (
          <>
            {/* S2（方案 §5 S2）：标准页头——眉题项目名 / 标题任务名 / 一句主张「此刻状态 + 凭什么 + 下一步」。
               标题从结论段上移到页头，结论段不再重复一遍大标题（保留目标与完成摘要）。 */}
            <PageHeader
              eyebrow={projectName || '任务'}
              title={task.title}
              claim={[
                taskNextAction.headline,
                taskNextAction.detail,
                taskNextAction.action ? `下一步：${taskNextAction.action.label}` : null,
              ].filter((x): x is string => typeof x === 'string' && x.length > 0).join(' · ')}
            />
            {/* ── 首屏动作区（段外，S1 起来到结论段之前）：暂停态 横幅 → 三问条 → 动作条；
                 其他态 三问条 → 动作条。第一块回答「要不要我动手」，再往下看「这是什么任务」。 ── */}
            <ActiveHoursNote status={task?.status} rhythm={projRhythm} nowMs={nowTick} />
            {pauseBanner}
            {/* zx_20261220_1 S6：首屏唯一状态卡（六态 ≤7 行；去重一词一义）+ 运行参数折叠区（模型/预算编辑收进一次点击之后）。
                completed 的摘要只由结论段 TaskCompletionDigest 承担，故首屏卡只留 what/where。 */}
            {taskHeadline && (<>
              <TaskHeadlineCard view={taskHeadline} badgeLabel={statusView.label} badgeToneClass={statusView.tone} execChip={execChipText} ledgerChip={ledgerChipText} onlyKeys={statusView.flags.isCompleted ? ['what', 'where'] : undefined} onAction={handleCoreAction} />
              <ModelDowngradeBadge view={modelDowngrade} />
              <TaskToolsFold tools={taskHeadline.tools}>
                <TaskModelOverrideCard taskId={task.id} recorded={modelSelection} />
                <div id="stage-budget" tabIndex={-1}>
                  <TaskBudgetSeat task={task} projectBudget={projBudgetRef.current ?? undefined} ctxForm={ctxForm} setCtxForm={setCtxForm} onSaveContext={handleSaveContext} live={liveExecMetrics} costUsed={costUsed} costMax={costMax} costUsageRatio={costUsageRatio} costBand={costBand} costSrcLabel={costSrcLabel} costNoCapKnown={costNoCapKnown} costGateReason={costGateReason} costEstimate={costEstimate} archetypeOverride={archetypeOverride} onArchetypeOverride={handleArchetypeOverride} archetypeOptions={ARCHETYPE_OVERRIDE_OPTIONS} />
                </div>
              </TaskToolsFold>
              <TaskBudgetPauseBanner task={task} onDone={() => void selectTask(task.id)} />
            </>)}
            {/* ── 结论段：这是什么任务（完成摘要 / 主标题 / 目标 / 完成报告）── */}
            <TaskStageSection id="stage-conclusion" title="结论" icon={<Target className="w-4 h-4" />} summary="这是什么任务" defaultOpen={stageOpenFor(collapseMode, 'stage-conclusion', true)} openKey={collapseMode ?? 'auto'}>
                <div className="flex items-start justify-between mb-3">
                  <div>
                    <div className="flex items-center gap-2 mb-1 flex-wrap"><button type="button" onClick={(e) => { e.stopPropagation(); void copyTaskId(task.id); }} title={`任务 ID：${task.id}（点击复制完整 ID）`} className="font-mono text-micro text-ink-mute hover:text-accent shrink-0">{task.id.slice(0, 8)}</button><button aria-label="该任务活动时间线" type="button" onClick={(e) => { e.stopPropagation(); navigate(`/activity?obj=${task.id}`); }} title="该任务活动时间线" className="shrink-0 p-0.5 text-ink-mute hover:text-accent"><History className="w-4 h-4" /></button>{showEvidence && ctx.verification_fix ? (<button type="button" onClick={(e) => { e.stopPropagation(); const src = String(ctx.verification_fix_of || ''); if (src) navigate(`/tasks/${src}`); }} title={ctx.verification_fix_of_title ? `引擎验收发现问题后自动立项的修复任务——修复自：${String(ctx.verification_fix_of_title)}（点击跳到来源任务）` : '引擎验收发现问题后自动立项的修复任务（来源任务标题未记录）'} className="shrink-0 text-micro px-inline py-hair rounded-full border border-accent/30 bg-accent-soft text-accent hover:bg-accent-soft">修复自：{ctx.verification_fix_of_title ? `${String(ctx.verification_fix_of_title).slice(0, 18)}${String(ctx.verification_fix_of_title).length > 18 ? '…' : ''}` : String(ctx.verification_fix_of || '').slice(0, 8)}</button>) : null}{showEvidence && (positionView ? (positionView.missing ? <span title={`原指派岗位 ${positionView.id} 已被删除——执行时不注入岗位知识与经验`} className="shrink-0 text-micro px-inline py-hair rounded-full border border-bad/30 bg-bad-soft text-bad">岗位：已删除</span> : <span title={positionView.enabled ? `指派岗位：${positionView.name}${positionSuggestionApi.matchSourceLabel ? ` · ${positionSuggestionApi.matchSourceLabel}` : ''}` : '岗位已停用——执行时不注入岗位知识与经验，重新启用后恢复'} className={`shrink-0 text-micro px-inline py-hair rounded-full border ${positionView.enabled ? 'border-ok/30 bg-ok-soft text-ok' : 'border-line-strong bg-paper text-ink-mute'}`}>岗位：{positionView.name}{positionView.enabled ? '' : '（已停用）'}</span>) : <span title="该任务未指派岗位——执行时不注入岗位知识与经验" className="shrink-0 text-micro px-inline py-hair rounded-full border border-dashed border-line-strong bg-surface text-ink-mute">未指派岗位</span>)}{showEvidence && ownMs[0]?<button type="button" onClick={(e)=>{e.stopPropagation();navigate(`/tasks/${String(ownMs[0].plan_task_id)}`);}} className="text-micro px-inline py-hair rounded bg-ok-soft text-ok hover:bg-ok-soft shrink-0" title={`所属方案里程碑 ${ownMs[0].milestone}：${ownMs[0].status}`}>方案 {ownMs[0].milestone}: {ownMs[0].status==='done'?'已落地':ownMs[0].status==='doing'?'进行中':'待实施'}</button>:null}{showEvidence && modelDowngrade && (<span data-first-screen-badge="model-downgraded" title={modelDowngrade.title} className="cursor-help text-micro px-inline py-hair rounded-full border border-warn/30 bg-warn-soft text-warn font-medium">⚠ {modelDowngrade.label}：{modelDowngrade.requested} → {modelDowngrade.actual}</span>)}{execBadgeView && !statusView.flags.isPaused && <span data-first-screen-badge="exec" title={`执行态由引擎按「状态词 + 是否有真执行体 + 排队作业」派生${execState?.reason ? `：${execState.reason}` : ''}`} className={`cursor-help text-micro px-inline py-hair rounded-full border font-medium ${execBadgeView.tone}`}>{execBadgeView.label}</span>}{showEvidence && execLine && !statusView.flags.isPaused && <span className="text-mini text-ink-mute">{execLine}</span>}{execState?.state === 'ghost' && <button type="button" disabled={submitting || actionCooldown} onClick={() => void handleReleaseAndRequeue(task.id)} title="状态写着在跑、实则无执行体——先真断再放回待执行队列" className="text-micro px-inline py-hair rounded border border-bad/30 bg-surface text-bad hover:bg-bad-soft disabled:opacity-50">释放并重排</button>}{acceptanceFailed && <span data-first-screen-badge="acceptance-failed" title={`账上验收有 ${(acceptanceCheck!.failed ?? []).filter(f => (f as { waived?: boolean }).waived !== true).length} 条判据未达成（共 ${acceptanceCheck!.criteria_total ?? 0} 条）——「已完成」不等于「已验收」，详见下方验收块`} className="cursor-help text-micro px-inline py-hair rounded-full border border-bad/30 bg-bad-soft text-bad font-medium">✗ 验收 {(acceptanceCheck!.failed ?? []).filter(f => (f as { waived?: boolean }).waived !== true).length} 条未达</span>}{acceptanceWaivedCount > 0 && <span data-first-screen-badge="acceptance-waived" title={`用户已逐条豁免 ${acceptanceWaivedCount} 条未达验收（理由见下方验收块）`} className="cursor-help text-micro px-inline py-hair rounded-full border border-warn/30 bg-warn-soft text-warn font-medium">⚑ 豁免 {acceptanceWaivedCount} 条</span>}{showEvidence && archetypeLabel&&<span className="text-xs px-inline py-hair rounded bg-accent-soft text-accent cursor-help" title={[`形态：${archetypeLabel}`, archetypeSourceLabel&&`来源：${archetypeSourceLabel}`, archetypeReason&&`依据：${archetypeReason}`].filter(Boolean).join('\n')}>形态：{archetypeLabel}{archetypeSourceLabel?` · ${archetypeSourceLabel}`:''}</span>}{showEvidence && deferredItems.length>0&&<span title={deferredItems.map((s,i)=>`${i+1}. ${s}`).join('\n')} className="cursor-help text-micro px-inline py-hair rounded-full border border-warn/30 bg-warn-soft text-warn font-medium">未落地 {deferredItems.length} 条</span>}{showEvidence && childrenAfterCompletion>0&&<span title={`父任务已完成；这 ${childrenAfterCompletion} 个子任务在父任务完成之后才创建——父的验收结论不会因此重算`} className="cursor-help text-micro px-inline py-hair rounded-full border border-line-strong bg-paper text-ink-soft font-medium">后补子任务 {childrenAfterCompletion} 个 · 父结论未重算</span>}{showEvidence && archetypeSource === 'fallback' && (statusView.flags.isPaused || statusView.flags.isFailed) && <span className="text-mini px-inline py-hair rounded bg-warn-soft text-warn">形态由长度兜底判定，可能偏窄<button type="button" onClick={() => setShowContext(true)} className="ml-1 underline text-accent">切换任务形态</button><span className="text-warn/80">（仅影响后续运行，不改历史账）</span></span>}<button type="button" onClick={() => setShowEvidence(v => !v)} className="text-micro px-inline py-hair rounded-full border border-line bg-paper text-ink-soft hover:text-accent" title="证据类徽标：预估/优先级/质量/目标/拒绝/步数/预算/成本">{showEvidence ? '证据收起' : '证据展开'}</button>{showEvidence && (<>{taskEstimate?.basedOn ? <span title={taskEstimate.basedOn < 3 ? `样本不足（${taskEstimate.basedOn}），预估仅供参考` : `基于 ${taskEstimate.basedOn} 个相似历史任务预估`} className="text-xs px-inline py-hair rounded-full bg-accent-soft text-accent">预估 {formatTokens(taskEstimate.tokens)} / {taskEstimate.steps}步{taskEstimate.basedOn < 3 ? '（样本不足）' : ''}</span> : null}{PRIORITY_LABEL[task.priority] && <span className="text-xs text-warn font-medium">{PRIORITY_LABEL[task.priority]}</span>}{completionQuality&&<span title={(snapshotActive ? '归档时快照 · ' : '') + (completionQuality.feedback||'') + (completionVia === 'finalize_task' ? ' · 自评（引擎六维复算另记 engine_quality）' : '')} className={`cursor-help text-xs px-inline py-hair rounded-full font-medium ${(completionQuality.score||0)>=80?'bg-ok-soft text-ok':(completionQuality.score||0)>=60?'bg-warn-soft text-warn':(completionQuality.score||0)>=40?'bg-warn-soft text-warn':'bg-bad-soft text-bad'}`}>★{completionQuality.score}分{completionVia === 'finalize_task' ? '（自评）' : ''}</span>}{completionNotAchieved && <span title="分数是收口质量分，不等于目标达成（goal_achieved=false 或 [过早结束]）" className="cursor-help text-micro px-inline py-hair rounded-full border border-warn/30 bg-warn-soft text-warn font-medium">{((completionQuality?.goal_evidence === 'acceptance_passed' || completionQuality?.goal_evidence === 'acceptance_passed_with_waivers') && completionQuality?.premature === true) ? '验收已过·被迫收尾' : '目标未达成'}</span>}{denialSummary && Number(denialSummary.total) > 0 && <span title={`本轮工具被拒 ${denialSummary.total} 次：${Object.entries(denialSummary.byKind || {}).map(([k, n]) => `${k} ${n}`).join(' / ')}`} className="cursor-help text-micro px-inline py-hair rounded-full border border-warn/30 bg-warn-soft text-warn">工具拒绝 {denialSummary.total} 次</span>}{estBiasPct != null && estBiasPct >= 100 && <span title={`实际用量 vs 开工预估（自评）：偏差 +${Math.round(estBiasPct)}%——预估仅供参考`} className="cursor-help text-micro px-inline py-hair rounded-full border border-warn/30 bg-warn-soft text-warn">预估偏差 +{Math.round(estBiasPct)}%</span>}{stepsLedger && <span title={`本轮步数 ${stepsLedger.used}${stepsLedger.estimate ? `（估算 ${stepsLedger.estimate}）` : ''}${stepsLedger.grants ? `，续额 ${stepsLedger.grants} 次` : ''}`} className="cursor-help text-micro px-inline py-hair rounded-full border border-line bg-paper text-ink-soft">步数 {stepsLedger.used}{stepsLedger.estimate ? `/${stepsLedger.estimate}` : ''}</span>}{autoCompletedNoOutput && <span title="该任务被直接标记完成但未产出真实成果（update_task_status 工具），未经 finalize 成果门禁——请人工复核" className="cursor-help text-micro px-inline py-hair rounded-full border border-bad/30 bg-bad-soft text-bad font-medium">⚠ 未达成果门禁</span>}{statusView.flags.isCompleted&&delivTotal===0&&retiredCount>0&&<span title={`当前没有在册成果；旧成果可能在重试时被软退休（文件保留）。已退休 ${retiredCount} 个。`} className="cursor-help text-micro px-inline py-hair rounded-full border border-warn/30 bg-warn-soft text-warn font-medium">⚠ 当前无成果（退休 {retiredCount}）</span>}{budgetWater.waterPct!=null&&<span data-budget-water="1" title={`预算水位：已用 ${formatTokens(execView.tokensUsed)} / 上限 ${formatTokens(effBudgetTok)}${execView.live?'（运行中实时）':''} · 本次 ${execView.stepsUsed} 步 · 累计调用 ${execView.callsTotal} 次${execView.runsTotal>1?` / 重跑 ${execView.runsTotal} 次`:''}`} className={`text-xs px-inline py-hair rounded-full ${budgetToneOf(budgetWater.waterPct)}`}>水位 {Math.round(budgetWater.waterPct*100)}% · {execView.stepsUsed} 步{execView.live?' · 运行中':''}</span>}</>)}</div>
                    {acceptancePreflightWarn && (
                      <div className="mt-1 flex items-start gap-inline rounded border border-warn/30 bg-warn-soft px-2 py-1 text-mini text-warn">
                        <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-hair" />
                        <span>
                          验收口径可能不可满足：{acceptancePreflightWarn.reason}
                          可在「任务管理」行尾铅笔修改验收标准；验收基线事实在「项目详情 → 验收基线事实」维护。
                        </span>
                      </div>
                    )}
                    {runBuild && (
                      <p className={`mt-1 text-mini ${staleRunBuild ? 'text-warn' : 'text-ink-mute'}`}>
                        引擎 {runBuild}
                        {staleRunBuild ? `（旧引擎；当前源码 ${engineBuildInfo?.sourceBuild ?? '未知'}，重启桌面后新任务生效）` : ''}
                      </p>
                    )}
                  </div>
                </div>
      {/* S6（方案 §4.3.5）：完成态首屏三段摘要——顺序/文案/参数词边界都封在组件内，页内只决定"放哪"：
          页头之后、所有横幅与任务头部之前（非完成态不渲染，执行期不受影响）。 */}
      {statusView.flags.isCompleted && (
        <TaskCompletionDigest {...completionDigestProps({ deliverables: delivs, deliverablesTotal: delivTotal, acceptanceCheck, acceptanceWaivedCount, conversationCount: convTotal, stepCount: stepsLedger?.used ?? 0, tokens: displayTokens ?? 0, completionEfficiency: (ctx as { completion_efficiency?: unknown }).completion_efficiency, qualityScore: completionQuality?.score ?? null, qualityVia: completionQuality?.via ?? null, conclusion: coreInfoFacts.conclusion ?? null, goal: coreInfoFacts.goal ?? null, cost: costEstimate?.cost ?? null, onOpenDeliverables: () => navigate('/deliverables'), onOpenFirstDeliverable: delivs[0] ? () => navigate(`/deliverables?open=${delivs[0]!.id}`) : undefined, onOpenProcess: () => document.getElementById('completion-process-fold')?.scrollIntoView({ behavior: 'smooth', block: 'start' }) })} />
      )}
              {/* S2：需求理解卡（回看用底账）已收进段尾档案折叠组，不再与判断块平铺同层 */}
              {/* S2：终态「建议下一步」卡（确定性规则）已收进段尾档案折叠组 */}
              {/* Phase A (2026-08-28 zx_1): 任务目标显性化（核心目标/成功标准/待调查项/主要矛盾） */}
              {goalInfo && (goalInfo.goal || goalInfo.principalContradiction) && (
                <TaskGoalCard
                  goal={{ goalInfo, task }}
                  edit={{ showGoalEdit, setShowGoalEdit, goalEditText, setGoalEditText, handleSaveGoal }}
                />
              )}

              {/* zx_20261206_1 S12：完成态「交付报告」下移证据段——结论段保持紧凑，
                  保证三问条在 1440×900 首屏可见（S12 的硬指标优先于"完成报告归结论"的软映射）。 */}

              {/* S2（方案 §5 S2）：档案组是结论段的**最后一块**，默认折叠——判断（完成摘要 / 任务目标）在前，底账在后。 */}
              <TaskArchiveFold summary="（需求理解卡 / 建议下一步 / 子任务目的）">{conclusionArchive}</TaskArchiveFold>

            </TaskStageSection>
                {/* zx_20261111_3「显」：第一行——此刻是什么 / 凭什么 / 下一步点哪个 */}
                {/* zx_20261128_1 §37：暂停态的**恢复动作只留一处**——下面那条暂停横幅才是动作点
                    （它会按因由给出「恢复 / 立即恢复（接管）」这类只有它说得出的标签，旁边还有附言入口）。
                    此处 ① 退为纯上下文：「此刻是什么」，不再摆第二个做同一件事的按钮。 */}
                <div id="stage-wait" className="mb-3" tabIndex={-1}><NextActionBar action={taskNextAction} onAction={statusView.flags.isPaused && !awaitingInput ? undefined : handleTaskNextAction} /></div>
                {/* zx_20261121_3 M2「用·地」：本任务沉淀的岗位经验就地看/批——决定发生在它产生的地方。
                    读失败如实显示（不当作「没有经验」）；无候选则整块不渲染。 */}
                {pendingLessons && (lessonsErr !== null || (lessonsOk ? lessonsOk.count > 0 : false)) && (
                  <div id="task-lesson-card" className="mb-3 rounded-card border border-accent/25 bg-accent-soft p-3">
                    <div className="flex items-center justify-between gap-2">
                      <h4 className="font-display text-lead font-semibold text-ink">这次任务沉淀的岗位经验</h4>
                      <span className="text-xs text-ink-soft tnum">
                        {lessonsOk ? `${lessonsOk.count} 条待确认` : '读取失败'}
                      </span>
                    </div>
                    {lessonsErr ? (
                      <p className="mt-1 text-xs text-bad">读取失败：{lessonsErr.error}（不当作「没有经验」，可稍后重试）</p>
                    ) : (
                      <ul className="mt-2 space-y-2">
                        {(lessonsOk?.items ?? []).map((l) => (
                          <li key={l.id} className="rounded-control border border-line bg-surface p-2">
                            <p className="text-lead leading-relaxed text-ink whitespace-pre-wrap break-words">{l.content}</p>
                            <div className="mt-inline flex flex-wrap items-center gap-2 text-mini text-ink-soft">
                              <span>{l.positionName}</span>
                              {l.reusable
                                ? <span className="rounded-full bg-accent-soft px-inline py-hair text-accent">可迁移</span>
                                : <span className="rounded-full bg-paper px-inline py-hair text-ink-mute">仅本单</span>}
                              <span className="font-mono text-mini">{l.id}</span>
                              <span className="ml-auto flex gap-inline">
                                <Button size="sm" variant="primary" loading={lessonBusy === l.id}
                                  onClick={() => void decideTaskLesson(l.id, 'accepted')}>采纳</Button>
                                <Button size="sm" variant="secondary" disabled={lessonBusy === l.id}
                                  onClick={() => void decideTaskLesson(l.id, 'rejected')}>忽略</Button>
                                <Button size="sm" variant="ghost" onClick={() => navigate('/positions')}>编辑后再采纳</Button>
                              </span>
                            </div>
                          </li>
                        ))}
                      </ul>
                    )}
                    {lessonNotice && <p className="mt-inline text-xs text-ink-soft">{lessonNotice}</p>}
                  </div>
                )}
                {completionOverride && (
                  <div className="mb-3 p-2 bg-accent-soft border border-accent/25 rounded-control text-xs text-accent">
                    <span className="font-medium">覆盖完成</span>
                    {completionOverride.reason ? `：${completionOverride.reason}` : '：未填覆盖原因'}
                    <span className="text-accent">
                      （原验收 {completionOverride.previous_acceptance?.passed_total ?? 0}/{completionOverride.previous_acceptance?.criteria_total ?? 0}，未重判）
                    </span>
                  </div>
                )}
                {awaitingInput && <div className="p-3 mb-3 bg-warn-soft border border-warn/30 rounded-control">
                  <div className="flex items-start gap-2 flex-wrap"><span className="mt-inline w-2 h-2 rounded-full bg-warn animate-pulse shrink-0"/><span className="text-lead font-medium text-warn shrink-0">等待你的回复</span>{awaitType !== 'ask_user' && <span className="text-micro px-inline py-hair rounded-full bg-warn-soft/70 text-warn">{AWAIT_TYPE_LABEL[awaitType] || awaitType}</span>}</div>
                  {awaitDisplayQ && <p className="mt-inline text-lead leading-relaxed text-warn whitespace-pre-wrap break-words">{awaitDisplayQ}</p>}
                  {awaitRecommend && <p data-await-recommendation className="mt-inline px-2 py-1 rounded bg-warn-soft/70 text-xs text-warn whitespace-pre-wrap break-words"><span className="font-medium">建议：</span>{awaitRecommend}</p>}
                  {!awaitIsApproval && awaitDisplayOpts.length > 0 && (awaitMulti ? (<div className="mt-2">{/* zx_20261216_4 S6：多选 ask_user 渲染复选框 +「确认所选」组合回复（单选分支原样保留） */}<ul className="space-y-inline">{awaitDisplayOpts.map((o, i) => (<li key={i}><label className="flex items-start gap-2 text-xs px-2.5 py-inline rounded-control bg-warn-soft/60 text-warn hover:bg-warn-soft cursor-pointer"><input type="checkbox" data-await-multi-option={i} checked={awaitPicked.includes(o)} onChange={(e) => setAwaitPicked((prev) => e.target.checked ? [...prev.filter((x) => x !== o), o] : prev.filter((x) => x !== o))} className="mt-0.5" /><span className="whitespace-pre-wrap break-words">{o}</span></label></li>))}</ul><button type="button" data-await-multi-confirm onClick={() => { setReplyText(awaitDisplayOpts.filter((o) => awaitPicked.includes(o)).join(' + ')); setShowReply(true); }} disabled={awaitPicked.length === 0 || actionLocked} className="mt-2 text-xs px-2 py-1 bg-warn text-paper rounded hover:bg-warn disabled:opacity-50 disabled:cursor-not-allowed">确认所选（{awaitPicked.length} 项）</button></div>) : (<ul className="mt-2 space-y-inline">{awaitDisplayOpts.map((o, i) => (<li key={i}><button type="button" onClick={() => { setReplyText(o); setShowReply(true); }} className="w-full text-left text-xs px-2.5 py-inline rounded-control bg-warn-soft/60 text-warn hover:bg-warn hover:text-paper transition-colors whitespace-pre-wrap break-words">{o}</button></li>))}</ul>))}
                  {awaitIsApproval && <div className="mt-2 flex gap-inline">
                    <button type="button" onClick={() => handleDecision(task.id, 'allow')} disabled={actionLocked} className="text-xs px-2 py-1 bg-ok text-paper rounded hover:bg-ok disabled:opacity-50 disabled:cursor-not-allowed">允许</button>
                    <button type="button" onClick={() => handleDecision(task.id, 'deny')} disabled={actionLocked} className="text-xs px-2 py-1 bg-surface border border-bad/30 text-bad rounded hover:bg-bad-soft disabled:opacity-50 disabled:cursor-not-allowed">拒绝</button>
                  </div>}
                  {/* zx_20261208_2 S2：卡在「仅读」时就在横幅里改——改完再回复并恢复，回复本身不写权限列。 */}
                  <div className="mt-2"><TaskScopeEditor taskId={task.id} value={task.permission_scope} onSaved={() => loadProject()} /></div>
                  <button type="button" onClick={() => { setReplyText(awaitMulti && awaitPicked.length > 0 ? awaitDisplayOpts.filter((o) => awaitPicked.includes(o)).join(' + ') : ''); setShowReply(true); }} disabled={actionLocked} className="mt-2 text-xs px-2 py-1 bg-ok text-paper rounded hover:bg-ok disabled:opacity-50 disabled:cursor-not-allowed">回复并恢复</button>
                </div>}
                {/* zx_20260930 M11-5: `stabilizing` 兜底横幅。此态由 `project-engine.updateStatus` 的「烹小鲜」
                    冷却检测写入（窗口内状态变更超阈值 ⇒ 自动操作停止、等人工确认）。**引擎侧不给它出口**：
                    自愈超时扫描与调度器的超时回收都刻意不含它（见 `EXEC_STALE_STATUSES`），因为它是"等人"的
                    暂态而非"卡死"。唯一的出口在这条横幅上——此前 GUI 两处词表都没有这个取值，用户看到的是
                    原始 key `stabilizing` 且**没有任何按钮**，任务就此永久停住。 */}
                {statusView.flags.isStabilizing && <div className="p-2 mb-3 bg-warn-soft border border-warn/30 rounded-control"><div className="flex items-center gap-2"><span className="w-2 h-2 rounded-full bg-warn animate-pulse"/><span className="text-lead text-warn font-medium">稳定观察中（自动操作已停止）</span><span className="text-xs text-warn">{stabilizingChanges > 0 ? `近期状态变更 ${stabilizingChanges} 次，超过冷却阈值——` : ''}任务在短时间内反复改状态，引擎已按「烹小鲜」原则停下手，等人工确认后再继续。它不会自己超时恢复，需要一个明确出口。</span><button onClick={()=>handleStatus(task.id,'pending')} disabled={actionLocked} title="确认无异常，放回队列等下一轮调度自动拉起" className="ml-auto flex items-center gap-1 px-2 py-1 bg-warn text-paper rounded text-xs hover:bg-warn disabled:opacity-50 disabled:cursor-not-allowed"><Play className="w-3 h-3"/>确认并放回队列</button></div></div>}
                {/* D3: 暂停中状态提示（非等待输入的手动暂停），带恢复入口 */}
                {/* zx_20260915 P0-1(§10.3-5 renderer 是词表第二落点): 暂停横幅按 `pause_reason` **分型**——
                    先前只有一句话「执行已挂起，可恢复继续」，而「收口无产出证据」是**事实**判定（不是可
                    随手续跑的挂起），用户据此无从知道该补产出还是该点完成。 */}
                <div data-task-action-bar className="flex flex-wrap items-center gap-2 mt-3 pt-3 border-t">
                  {actionLayout?.primary && (() => {
                    const k = actionLayout.primary;
                    return (
                      <button type="button" data-task-action="primary" onClick={() => runTaskAction(k)} disabled={actionLocked} title={actionTitle(k, task.status)} className={`flex items-center gap-1 px-3 py-1 text-paper rounded text-xs disabled:opacity-50 disabled:cursor-not-allowed whitespace-nowrap ${PRIMARY_TONE[k] ?? 'bg-accent hover:bg-accent/90'}`}>
                        {ACTION_ICON[k]}{ACTION_LABEL[k]}
                      </button>
                    );
                  })()}
                  {actionLayout && actionLayout.secondary.length > 0 && (
                    <button type="button" onClick={() => setShowActionMenu((v) => !v)} className="flex items-center gap-1 px-3 py-1 bg-paper text-ink-soft rounded text-xs hover:bg-line" title="更多操作：次要动作在折叠内，仍可执行">
                      <ChevronDown className={`w-3 h-3 transition-transform ${showActionMenu ? 'rotate-180' : ''}`} />更多操作
                    </button>
                  )}
                  {showActionMenu && actionLayout && (
                    <div className="flex flex-wrap items-center gap-2 basis-full pl-1" data-task-action-secondary>
                      {actionLayout.secondary.map((k) => (
                        <button key={k} type="button" onClick={() => runTaskAction(k)} disabled={actionLocked} title={actionTitle(k, task.status)} className="flex items-center gap-1 px-3 py-1 bg-paper border text-ink-soft rounded text-xs hover:bg-paper disabled:opacity-50 disabled:cursor-not-allowed whitespace-nowrap">
                          {ACTION_ICON[k]}{ACTION_LABEL[k]}
                        </button>
                      ))}
                    </div>
                  )}
                  {actionLayout && actionLayout.danger.length > 0 && (
                    <div className="ml-auto flex items-center gap-2" data-task-action-danger>
                      {actionLayout.danger.map((k) => (
                        <button key={k} type="button" onClick={() => runTaskAction(k)} disabled={actionLocked} title={actionTitle(k, task.status)} className="flex items-center gap-1 px-3 py-1 bg-bad-soft border border-bad/30 text-bad rounded text-xs hover:bg-bad-soft disabled:opacity-50 disabled:cursor-not-allowed whitespace-nowrap">
                          {ACTION_ICON[k]}{ACTION_LABEL[k]}
                        </button>
                      ))}
                    </div>
                  )}
                </div>
                {/* Phase C: 执行中追加输入内联框 */}
                {showInject && (statusView.flags.isRunningNow||statusView.flags.isCompleted) && <div className="flex items-center gap-2 mt-2"><input value={injectText} onChange={e=>setInjectText(e.target.value)} onKeyDown={e=>{if(e.key==='Enter'){handleInject(task.id, task.status);}}} className="flex-1 px-2 py-1 border rounded text-xs" placeholder={statusView.flags.isCompleted ? '输入要追加的内容，回车提交（任务重新打开并带此输入继续）' : '输入要注入的提示，回车提交（任务将软中断并带此输入继续）'}/><button onClick={()=>handleInject(task.id, task.status)} disabled={!injectText.trim()} className="px-2 py-1 bg-accent text-paper rounded text-xs hover:bg-accent disabled:opacity-50">{statusView.flags.isCompleted ? '继续' : '注入'}</button></div>}

            {/* ── 过程段：怎么来的（派发 / 进度 / 子任务 / 里程碑 / 日志 / 流水）── */}
            <TaskStageSection id="stage-exec" title="过程" icon={<History className="w-4 h-4" />} summary="怎么来的" defaultOpen={stageOpenFor(collapseMode, 'stage-exec', stageProcessOpen)} openKey={collapseMode ?? 'auto'}>
                {/* zx_20261018_3 D11/D13: 执行期实时块在**操作栏下方**、不限高不块内滚动。
                    zx_20261107_1 B9: 摆法整体搬进 `TaskProgress`；"何时算执行中/实时值怎么来"仍在本页。 */}
                <TaskProgress
                  status={task.status}
                  streamingReasoning={streamingReasoning}
                  showThinking={showThinking}
                  onToggleThinking={() => setShowThinking(!showThinking)}
                  thinkingSince={thinkingSince}
                  thinkingSec={thinkingSec}
                  streamingText={streamingText} streamingTool={streamingTool}
                  liveStatus={liveStatus}
                  liveToolNames={liveToolNames}
                  liveWaterPct={liveWaterPct}
                  liveBias={liveBias}
                  estimate={taskEstimate ? { tokens: taskEstimate.tokens, steps: taskEstimate.steps } : null}
                  heartbeatFresh={hbFresh}
                  heartbeat={heartbeat}
                />
                <TaskSubFold title="执行明细" hint="派发/子任务/里程碑/日志/文件/事件/对话" summary="每类块仍可单独折叠">
                <TaskDispatchMeta dispatch={{ dispatchDecision, dispatchView, dispatchPreview }} remoteNameOf={remoteNameOf} remoteArtifacts={(ctx as { remote_artifacts?: unknown }).remote_artifacts} />
                <TaskDispatchPreviewCard taskId={task.id} remoteNameOf={remoteNameOf} onReload={loadProject} />
                {/* zx_20261106_3 B5「见」: 本任务自身的外派状态 + 远端进度——与子任务徽标同一套措辞
                    （`orchestrationLabel`/`remoteProgressView` 一处真源），进度超 120s 如实标「可能失联」。 */}
                {selfRemote.nodeId && (
                  <div className="mt-2 flex flex-wrap items-center gap-inline text-mini" title="远端进度只在读回时抄；超 120s 未更新即标「可能失联」">
                    <span className="font-medium text-ink-soft">协同运行</span>
                    <span className="px-inline py-hair rounded-full font-medium bg-accent-soft text-accent">
                      {orchestrationLabel({ nodeId: selfRemote.nodeId }, task.status, remoteNameOf)}
                    </span>
                    {selfRemote.requestId && !selfRemote.resultAt && (() => {
                      if (!selfRemotePulled) return <span className="px-inline py-hair rounded bg-paper text-ink-mute">远端进度：尚未读回</span>;
                      const pv = remoteProgressView(selfRemoteProgress, Date.now());
                      if (!pv) return <span className="px-inline py-hair rounded bg-paper text-ink-mute">对方尚未上报进度</span>;
                      return (
                        <>
                          <span className={`px-inline py-hair rounded ${pv.stale ? 'bg-warn-soft text-warn' : 'bg-accent-soft text-accent'}`}>
                            {pv.stepText} · {pv.ago}{pv.stale ? ' · 可能失联' : ''}
                          </span>
                          {pv.note && <span className="px-inline py-hair rounded bg-paper text-ink-mute truncate max-w-[24rem]" title={pv.note}>{pv.note}</span>}
                        </>
                      );
                    })()}
                  </div>
                )}
                {/* 操作按钮 —— 主/次/危三层由 `taskActionLayout(task.status)` 派生（页面不再按状态各写一遍）。
                    zx_20261018_3 D7 的约束仍在：暂停态的主操作就是「恢复」，同一坐标不可能换成反向动作；
                    所有动作在提交期 + 700ms 冷却内统一禁用（`actionLocked`），`beginAction` 另用同步 ref 挡第二击。 */}
              {/* Phase B (2026-08-28 zx_1): 执行健康度（目标偏离/失败风险/复杂度升级/早停实时信号）
                  zx_20261107_1 B7: 默认折叠——头部条数常显，展开看逐条信号。 */}
              {signalStream.length>0 && (
                <details className={FOLD_DETAILS_CLASS}>
                  <summary className={FOLD_SUMMARY_CLASS}>
                    <FoldHead><AlertTriangle className="w-4 h-4 text-warn"/>执行健康度 ({signalStream.length})</FoldHead>
                  </summary>
                  <div className="px-4 pb-4 space-y-inline max-h-60 overflow-y-auto">
                    {signalStream.map((s,i) => {
                      const isDeviation = s.type === 'task.goal_deviation';
                      const sigType = String(s.signalType || '');
                      const level = String(s.level || '');
                      const label = isDeviation ? '目标偏离' : sigType === 'risk' ? (level === 'high' ? '失败风险' : '风险提示') : sigType === 'complexity' ? '复杂度升级' : sigType === 'sufficiency' ? '早停提示' : sigType;
                      const colorCls = isDeviation || level === 'high' ? 'border-bad/30 bg-bad-soft text-bad' : level === 'medium' ? 'border-warn/30 bg-warn-soft text-warn' : 'border-line bg-paper text-ink-soft';
                      const msg = String(s.message || s.reason || '');
                      return (
                        <div key={i} className={`border-l-2 pl-3 py-1 ${colorCls}`}>
                          <div className="flex items-center gap-2 text-xs">
                            <span className="font-medium shrink-0">{label}</span>
                            {msg && <span className="truncate flex-1" title={msg}>{msg.slice(0, 160)}</span>}
                            {isDeviation && statusView.flags.isRunningNow && <button onClick={() => handleInjectDirect(task.id, `请回正聚焦核心目标：${goalInfo?.goal || ''}。偏离原因：${msg}，请立即纠正方向。`)} className="shrink-0 px-2 py-hair bg-bad text-paper rounded text-micro hover:bg-bad" title="软中断当前执行并注入回正指令">一键回正</button>}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </details>
              )}

              {/* C2 (2026-09-04): 子任务族验收（全子状态/质量/token/结论） */}
              {familyChildren.length>0 && (
                <TaskChildrenCard
                  children={{ familyChildren, familyRows, familyDigest, famProgress }}
                  live={{ childProg, stepStream, childStatus, childResume, childArchive }}
                  remote={{ openRemote, setOpenRemote, remoteNameOf, remoteReceiptOf, remoteResultNote, remoteAttemptsLabel, orchestrationLabel }}
                  actions={{ navigate, toggleChildCollapse, syncFamilyMilestones, selectionReasonOf, digestLineText, ACCEPTANCE_SOURCE_LABEL }}
                />
              )}

              {/* B1 (2026-09-03_1): 方案里程碑（规划↔实施追踪） */}
              <div id="stage-milestones" tabIndex={-1}>
                <TaskMilestones
                  board={{ planMilestones, projPlans }}
                  actions={{ setMilestone, bindLanding, createImplTask, startAllImplTasks, batchBusy, batchProgress, createMsg, createMsgTone }}
                  link={{ task, linkPlan, rescanBusy, rescanMsg, rescanPlanMilestones, schemeDocStale }}
                />
              </div>

              {/* zx_20261107_1 B9: 实时执行流 + 工具时间线摆法搬进 `TaskLogs`（含自动滚到底部的 ref）。 */}
              <TaskLogs stepStream={stepStream} executingNow={executingNow} />
              {/* zx_20261130_5 S3：后台作业卡——等的是哪个 job/命令/是否 leftover，一眼可见、可停。 */}
              <TaskBackgroundJobs taskId={task.id} status={task.status} pauseReason={pauseReasonCode} />

              {/* Phase B: 记忆注入可视化（任务识别依据透出，可纠偏）
                  zx_20260924 §2c UI-1: **本块已上移**至「本次附件」之上、「产出物」之前，并改为默认折叠
                  （见 `memBlock`）。此处不再就地渲染——同一块只保留**一个**落点。 */}

              <TaskFileStream fileStream={fileStream} fileTotal={fileTotal} executingNow={executingNow} />

              <TaskEventTimeline events={events} show={showEvents} onToggle={() => setShowEvents((v) => !v)} />

              {/* zx_20261128_1 片 13：「对话历史」卡 → `components/task/TaskConversationCard.tsx` */}
              <TaskConversationCard
                list={{ convs, convTotal, convExhausted, convMoreBusy }}
                fold={{ showConvs, setShowConvs }}
                actions={{ loadMoreConvs }}
              />
              </TaskSubFold>
            </TaskStageSection>
            {/* ── 证据段：凭什么算完成（校验 / 验收 / 复盘 / 交付物）── */}
            <TaskStageSection id="stage-accept" title="证据" icon={<Check className="w-4 h-4" />} summary="凭什么算完成" defaultOpen={stageOpenFor(collapseMode, 'stage-accept', stageEvidenceOpen)} openKey={collapseMode ?? 'auto'}>
              {/* S3：记忆注入块置于证据段顶部（块自带 #stage-memory 锚点），"为什么系统记得这个"一步可达。 */}
              {memBlock}
              {/* zx_20261206_1 S12：完成态「交付报告」从结论段下移至此（结论段保持紧凑，三问条首屏可见）。 */}
              {statusView.flags.isCompleted && (
                <TaskCompletionReport
                  report={{ completionNotAchieved, completionQuality, goalInfo, delivTotal, outputValidations, retrospective, finalizeChecks }}
                />
              )}

              {/* Phase A (2026-08-28 zx_2): 产出物验证结果透出（交付质量可见）。
                  zx_20261107_1 B7: 默认折叠——条数在标题常显。 */}
              {outputValidations && outputValidations.length>0 && (
                <TaskValidationCard outputValidations={outputValidations} />
              )}

              {/* zx_20260906_2 批2 (2026-09-06): 验收标准逐条核对——finalize 验收证据可复盘(通过项/拒收项逐条+理由，非只一句 PASS) */}
              {/* zx_20260910_3 M1(名实相符): 未核验的载荷同样有 checked_at，必须显式展示"未核验+原因"而非空白
                  (此前恒空=无法区分"没跑到"与"没标准"，正是本轮 G1 的病象) */}
              {acceptanceVisible && acceptanceCheck && (
                <div>
                  {/* zx_20261208_1 S4（艾宾浩斯·收口即复现）：当屏回显——通过项带命令+退出码，
                      未通过项带失败原文；逐条细节仍在下方 TaskAcceptance 卡里。 */}
                  <AcceptanceEcho check={acceptanceCheck} />
                  <TaskAcceptance
                    check={{ acceptanceCheck, acceptanceVisible, acceptanceFromSnapshot }}
                    waiver={{ acceptanceWaivedCount, waiverByCriterion, setWaiveTarget, setWaiveReason }}
                    draft={{ criteriaDraft, setCriteriaDraft, suggestedCriteria, handleSaveCriteria }}
                    flags={{ task, actionLocked }}
                    rejudge={{ onRejudge: () => void handleRejudge(task.id), busy: actionLocked }}
                  />
                </div>
              )}
              {/* zx_20261105_1 M3: 归档时本就没有验收账 ⇒ 如实说"无"，不留白也不编造 */}
              {statusView.flags.isArchived && !acceptanceVisible && (
                <Section padded={false} className="p-4">
                  <h4 className="font-medium mb-inline text-lead flex items-center gap-1"><Target className="w-4 h-4 text-ink-mute"/>验收标准核对 <span className="text-ink-mute font-normal">· 归档时快照</span></h4>
                  <p className="text-xs text-ink-mute">归档时无验收账（该任务被归档前没有落过验收结论）。</p>
                </Section>
              )}

              {/* zx_20261128_1 片 11：运行证据 / 本次扬弃小结 / 任务复盘 三卡 → `components/task/TaskReviewCards.tsx` */}
              <div>
                {/* zx_20261217_2 S4：标准卡五维小表（旧任务无此账 ⇒ 「未按标准卡评分」，不补 0、不编分）。
                    S7：与复盘卡组同容器（证据段顶层子块守米勒 ≤7，rr_zx_20261206_6 AST 快照钉）。 */}
                <TaskRubricCard ctx={ctx} />
                <TaskReviewCards
                  evidence={{ runtimeEvidence, showRunEvidence, setShowRunEvidence }}
                  digest={{ digest, digestLineText }}
                  retro={{ retrospective }}
                  flags={{ taskStatus: task.status }}
                />
              </div>

              {/* 产出物（zx_20260923_1 M3: 由「产出物验证」之上**移来此处**——「事件时间线」之上） */}
              <div id="stage-artifacts" tabIndex={-1}>
                <TaskArtifacts
                  currentTaskId={task.id}
                  items={delivs}
                  total={delivTotal}
                  exhausted={delivExhausted}
                  moreBusy={delivMoreBusy}
                  showAcceptance={showAccD}
                  drawerEnabled={drawerOn}
                  claimed={claimedArtifacts}
                  note={artifactsNote}
                  onBackfill={() => void handleBackfillArtifacts()}
                  backfillBusy={backfillBusy}
                  onLoadMore={loadMoreDelivs}
                  onPreview={handlePreviewDeliv}
                  onOpenDrawer={(did) => openDeliv(did)}
                  onNavigateTask={(tid) => navigate(`/tasks/${tid}`)}
                />
              </div>

            </TaskStageSection>
            {/* ── 收尾段：为什么关、归到哪（元信息 / 关单 / 依赖岗位 / 花费 / 上下文账 / 注入账单）── */}
            <TaskStageSection id="stage-close" title="收尾" icon={<Archive className="w-4 h-4 text-ink-mute" />} summary="为什么关、归到哪" defaultOpen={stageOpenFor(collapseMode, 'stage-close', false)} openKey={collapseMode ?? 'auto'}>
                    <TaskSubFold title="收尾底账" hint="元信息/依赖/预算" summary="元信息 · 关单 · 依赖 · 花费">
                    <TaskMetaStrip
                      meta={{ task, archiveReason, archivedAt, matchedInfo, engineDecomposed, runBuild, staleRunBuild, completionQuality, acceptance: acceptanceCheck }}
                      ledger={{ tokenBreakdown, executionMetrics: (ctx as { execution_metrics?: unknown }).execution_metrics }}
                    />
                    <TaskCloseMeta
                      ledger={{ preludeTokens, sideTokensCe, bgReviewTokens }}
                      model={{ modelSelection, PIN_SOURCE_LABEL }}
                      close={{ completionVia, completionViaNote, estimateMissingNote, finalizeChecks, milestonesWithoutChildTasks }}
                    />
                    {/* zx_20261208_5 S1「双栏」：两个已有读数并排（自评 vs 引擎复算），缺一侧写「未采集」。
                        没有完成账（`qualityPairText === null`）⇒ 不渲染，不拿空行冒充"已标注"。 */}
                    {qualityPairText && (
                      <div
                        className="text-meta text-ink-mute px-1"
                        title="自评＝finalize_task 收口方给的分；复算＝引擎 assessCompletionQuality 落地的分（取自持久化完成事件）。缺一侧即「未采集」——不补 0、不借 band 反推。"
                      >
                        完成质量：{qualityPairText}
                      </div>
                    )}                {/* 统计 + 元信息（zx_20261107_1 B9：摆法见 `TaskHeader`，数字仍由本页算） */}
                <TaskHeader
                  stats={{ tokens: displayTokens, executing: executingNow, conversations: convTotal, deliverables: delivTotal, version: task.aggregate_version || 0 }}
                  retiredCount={retiredCount}
                  meta={{
                    createdAt: task.created_at,
                    updatedAt: task.updated_at,
                    sourceLabel: taskSourceLabel(task.source),
                    dependsOn: depIds.map((did) => ({ id: did, label: taskNameOf(did) })),
                    parent: task.parent_task_id ? { id: task.parent_task_id, label: taskNameOf(task.parent_task_id) } : null,
                    stepInfo: stepInfo || null,
                  }}
                  onNavigateTask={(tid) => navigate(`/tasks/${tid}`)}
                  onOpenDeliverables={() => navigate('/deliverables')}
                />
              {/* 任务依赖关系 DAG（M3-4：常驻——新增前置的入口须"无前置时也在"，否则改不了空任务） */}
              {(
                <TaskDepsCard TASK_POSITION_SOURCE_LABEL={TASK_POSITION_SOURCE_LABEL} depCandidates={depCandidates} depIds={depIds} depInfo={depInfo} deadDepIds={deadDepIds} depPickId={depPickId} depPickerOpen={depPickerOpen} depSaving={depSaving} dispatchKnowledge={dispatchKnowledge} dispatchKnowledgeFrom={dispatchKnowledgeFrom} handleResume={handleResume} navigate={navigate} pausedDep={pausedDep} posOptions={posOptions} posSaving={posSaving} positionSource={positionSource} positionStep={positionStep} positionView={positionView} saveDeps={saveDeps} savePosition={savePosition} setDepPickId={setDepPickId} setDepPickerOpen={setDepPickerOpen} task={task} taskNameOf={taskNameOf} positionSuggestionView={positionSuggestionApi.view} onAdoptSuggestion={positionSuggestionApi.adopt} adoptingSuggestion={positionSuggestionApi.adopting} matchSourceLabel={positionSuggestionApi.matchSourceLabel} />
              )}

              </TaskSubFold>

              {/* zx_20261115_3 M6「简」：上下文与成本——七源分账 + 注入摘要（只读派生；三态分家） */}
              {/* zx_20261206_2 §5 S5「一张总账」：注入账单明细并入同一张卡（独立卡已内嵌，避免两卡分居） */}
              <TaskContextLedger ledger={contextLedger} taskId={task.id} error={contextLedgerError} injections={injectionSummary} roiBudget={roiBudget} compress={contextCompress} entryFold={(ctx as { entry_fold?: { mode?: string; folded?: number; foldedChars?: number } }).entry_fold} taskStatus={task.status} costCache={buildCostCacheViewFromTaskContext(ctx)} />

              {/* 相似任务面板（zx_20261107_1 B7: 默认折叠——条数在标题常显） */}
              {similarTasks.length > 0 && (
                <details className={FOLD_DETAILS_CLASS}>
                  <summary className={FOLD_SUMMARY_CLASS}>
                    <FoldHead><TrendingUp className="w-4 h-4 text-accent"/>相似任务 ({similarTasks.length})</FoldHead>
                  </summary>
                  <div className="px-4 pb-4 space-y-1">
                    {similarTasks.map((s: Record<string, unknown>, i: number) => (
                      <div key={i} className="flex items-center justify-between text-lead py-inline border-b last:border-0">
                        <span className="text-xs truncate flex-1">{s.title as string}</span>
                        <span className="text-xs text-ink-mute mx-2">{s.status as string}</span>
                        <span className="text-xs text-accent font-medium">{(Number(s.similarity) * 100).toFixed(0)}%</span>
                      </div>
                    ))}
                  </div>
                </details>
              )}

              {/* S3：记忆注入块已上移至证据段顶部（`#stage-memory`），此处不再渲染（同一块只留一个落点）。 */}

              {/* zx_20261113_1 B3「用」: 岗位注入——与「记忆注入」同族（上下文里放了什么）。 */}
              {posInjectBlock}

              {/* zx_20260924 M7: 本次附件（去向）——与「记忆注入」同族（上下文里放了什么），族尾对着「产出物」成"一进一出" */}
              {attsBlock}

            </TaskStageSection>
          </>
        ) : !error ? <Section padded={false} className="p-6"><SkeletonText lines={5} /></Section> : (
          <Section padded={false} className="p-12 text-center text-ink-mute"><p className="text-lead mb-gap">选择任务查看详情</p></Section>
        )}
      </div>

      {showCreate && (
        <div className="fixed inset-0 bg-black/30 flex items-center justify-center z-50" onClick={() => setShowCreate(false)}>
          <div className="bg-surface rounded-card shadow-raise p-6 w-full max-w-3xl max-h-[88vh] overflow-y-auto" onClick={e => e.stopPropagation()}>
            <h3 className="font-display text-lead font-semibold mb-gap">{createCtx.mode === 'archive' ? '以原题面新建' : '新建子任务'}</h3>
            {/* zx_20261217_2 S6：模型字段——默认「自动（推荐：top1）」，选候选即写本任务的任务级覆盖（建单同段落库）。 */}
            <ModelRecommendField title={newTask.title} description={newTask.description} value={newTaskModel} onChange={setNewTaskModel} />
            {/* zx_20261105_1 M9: 两条来路的父级说清楚——照原题面新建挂回原任务原来的父级，不是挂在归档任务下；
                原任务始终 `archived`（终态不可覆写），此处只是另起一单。 */}
            {createCtx.mode === 'archive'
              ? <div className="flex items-center gap-2 px-3 py-2 bg-accent-soft rounded"><GitBranch className="w-3.5 h-3.5 text-accent"/><span className="text-xs text-accent">原父级：{createCtx.parentTitle || '（项目根级）'} · 取自归档任务「{task?.title || ''}」，原任务仍为已归档</span></div>
              : <div className="flex items-center gap-2 px-3 py-2 bg-accent-soft rounded"><GitBranch className="w-3.5 h-3.5 text-accent"/><span className="text-xs text-accent">父任务（当前）：{task?.title || ''}</span></div>}
            <div className="space-y-3"><div><label className="block text-lead font-medium mb-1">标题*</label><input value={newTask.title} onChange={e=>setNewTask({...newTask,title:e.target.value})} className="w-full px-3 py-2 border rounded-control text-lead focus:outline-none focus:ring-2 focus:ring-accent" placeholder="子任务标题"/></div><div><label className="block text-lead font-medium mb-1">描述</label><textarea value={newTask.description} onChange={e=>setNewTask({...newTask,description:e.target.value})} className="w-full px-3 py-2 border rounded-control text-lead focus:outline-none focus:ring-2 focus:ring-accent leading-relaxed resize-y" rows={7}/></div>{/* zx_20261124_2「岗·单」：父任务无岗位时给建议（只建议；点击才成为显式指派） */}{suggestedPositions.length>0&&<div className="rounded-control border border-accent/30 bg-accent-soft/50 px-3 py-2"><p className="text-xs text-accent">建议岗位（只建议，不自动指派）</p><div className="mt-inline flex flex-wrap gap-inline">{suggestedPositions.map(s=><button key={s.positionId} type="button" onClick={()=>setPickedPositionId(s.positionId)} title={s.reason} className={`text-xs px-2 py-1 rounded border ${pickedPositionId===s.positionId?'border-accent/30 bg-accent text-paper':'border-accent/30 text-accent hover:bg-accent-soft'}`}>{s.name}{s.matched.length>0?` · ${s.matched.slice(0,3).join('、')}`:''}</button>)}</div></div>}{pickedPositionId&&<div className="flex items-center gap-2 rounded-control border border-ok/30 bg-ok-soft/50 px-3 py-2 text-xs text-ok"><span>已选岗位：{suggestedPositions.find(s=>s.positionId===pickedPositionId)?.name ?? posOptions.find(p=>p.id===pickedPositionId)?.name ?? '已选'}</span><button type="button" onClick={()=>setPickedPositionId('')} className="px-2 py-hair rounded border border-ok/30 text-ok hover:bg-ok-soft">取消</button></div>}<div><label className="block text-lead font-medium mb-1">验收标准</label><textarea value={newTask.acceptance_criteria} onChange={e=>setNewTask({...newTask,acceptance_criteria:e.target.value})} className="w-full px-3 py-2 border rounded-control text-lead focus:outline-none focus:ring-2 focus:ring-accent leading-relaxed resize-y" rows={5} placeholder="完成标准（可选，finalize 前会逐条核对）"/><div className="mt-2 grid grid-cols-1 gap-2 sm:grid-cols-3"><div><label className="block text-xs text-ink-mute mb-1">截止时间（契约）</label><input value={newTask.deadlineAt} onChange={e=>setNewTask({...newTask,deadlineAt:e.target.value})} placeholder="如 2026-12-31 18:00" className="w-full px-2 py-inline border rounded-control text-xs"/></div><div><label className="block text-xs text-ink-mute mb-1">权限边界（契约）</label><input value={newTask.permissionScope} onChange={e=>setNewTask({...newTask,permissionScope:e.target.value})} placeholder="仅读 / 仅方案 / 可写" className="w-full px-2 py-inline border rounded-control text-xs"/></div><div><label className="block text-xs text-ink-mute mb-1">产出格式（契约）</label><input value={newTask.deliverableFormat} onChange={e=>setNewTask({...newTask,deliverableFormat:e.target.value})} placeholder="如 Markdown 报告 / diff" className="w-full px-2 py-inline border rounded-control text-xs"/></div></div>{createSuggestions.length>0&&<div className="mt-2 rounded-control border border-accent/30 bg-accent-soft/50 px-3 py-2"><div className="flex items-center justify-between gap-2"><span className="text-xs text-accent">判据候选（点击「采用」才写入；不采用则照常记为未设验收标准）</span><button type="button" onClick={()=>adoptCreateCriteria(createSuggestions)} className="shrink-0 text-xs px-2 py-hair rounded bg-accent text-paper hover:bg-accent">全部采用</button></div><ul className="mt-inline space-y-1">{createSuggestions.map(c=><li key={c} className="flex items-center gap-2 text-xs text-accent"><span className="flex-1 break-all">{c}</span><button type="button" onClick={()=>adoptCreateCriteria([c])} className="shrink-0 px-2 py-hair rounded border border-accent/30 text-accent hover:bg-accent-soft">采用</button></li>)}</ul></div>}</div>{/* zx_20260909_1 M4(Z1): 新建子任务即选"关联方案"——选中一步落 scheme_ref 先于自动动工; 空=继承父方案(默认) */}{linkOnZ && projPlans.length>0 && <div><label className="block text-lead font-medium mb-1">🔗 关联方案（规划）</label><select value={newTask.planTaskId} onChange={e=>setNewTask({...newTask,planTaskId:e.target.value})} className="w-full px-3 py-2 border rounded-control text-lead bg-surface focus:outline-none focus:ring-2 focus:ring-accent"><option value="">继承父方案（默认）</option>{projPlans.map(pl=><option key={pl.id} value={pl.id}>{pl.title}（{statusText(TASK_STATUS_LABEL, pl.status)}）</option>)}</select></div>}</div>
            <div className="flex justify-end gap-2 mt-6"><button onClick={()=>setShowCreate(false)} className="px-4 py-2 border rounded-control text-lead hover:bg-paper">取消</button><button onClick={handleCreate} disabled={!newTask.title || creating} className="px-4 py-2 bg-accent text-paper rounded-control text-lead hover:bg-accent/90 disabled:opacity-50">{creating ? '创建中…' : createCtx.mode === 'archive' ? '创建任务' : '创建子任务'}</button></div>
          </div>
        </div>
      )}

      {showReply && (
        <div className="fixed inset-0 bg-black/30 flex items-center justify-center z-50" onClick={() => setShowReply(false)}>
          <div className="bg-surface rounded-card shadow-raise p-6 w-full max-w-md" onClick={e => e.stopPropagation()}>
            <h3 className="font-display text-lead font-semibold mb-gap">回复任务{awaitMulti ? '（多选：已勾选组合已预填，可手改）' : ''}</h3>
            <div className="space-y-3"><div><label className="block text-lead font-medium mb-1">回复内容</label><textarea value={replyText} onChange={e=>setReplyText(e.target.value)} className="w-full px-3 py-2 border rounded-control text-lead focus:outline-none focus:ring-2 focus:ring-accent" rows={3} placeholder={awaitMulti ? '已按勾选组合预填（A + B），可手改后点「回复并恢复」' : '输入回复内容后点击恢复即可继续任务'} /></div></div>
            <div className="flex justify-end gap-2 mt-6"><button onClick={()=>setShowReply(false)} className="px-4 py-2 border rounded-control text-lead hover:bg-paper">取消</button><button onClick={()=>handleReply(task!.id)} disabled={!replyText.trim() || actionLocked} className="px-4 py-2 bg-accent text-paper rounded-control text-lead hover:bg-accent/90 disabled:opacity-50 disabled:cursor-not-allowed">回复并恢复</button></div>
          </div>
        </div>
      )}

      {/* zx_20261118_2 M5「豁」/ zx_20261210_1 S3（I8）：豁免弹窗抽成组件（含「全部豁免并收口」）。 */}
      {waiveTarget && task && (
        <AcceptanceWaiveDialog
          criteria={waiveTarget.criteria}
          allUnwaived={(acceptanceCheck?.failed ?? []).filter((f: any) => (f as { waived?: boolean }).waived !== true).map((f: any) => String(f.criterion ?? '').trim()).filter(Boolean)}
          reason={waiveReason}
          onReason={setWaiveReason}
          onCancel={() => setWaiveTarget(null)}
          onWaive={(criteria, andComplete) => void handleWaiveAcceptance(task.id, criteria, andComplete)}
          disabled={actionLocked}
        />
      )}

      {delivPreview && (
        <Portal>
        <div className={`fixed inset-0 bg-black/30 flex items-center justify-center z-[100]${delivPreviewFull ? ' p-0' : ''}`} onClick={closeDelivPreview}>
          <div className={`bg-surface shadow-raise flex flex-col ${delivPreviewFull ? 'w-screen h-screen max-w-none max-h-screen rounded-none' : 'rounded-card w-full max-w-5xl max-h-[80vh]'}`} onClick={e => e.stopPropagation()}>
            <div className="flex items-center justify-between p-4 border-b">
              <h3 className="font-display font-semibold">{delivPreview.name} <span className="text-xs text-ink-mute ml-2">{delivPreview.type}</span></h3>
              <div className="flex items-center gap-2">
                {delivPreview.filePath && <span className="text-xs text-ink-mute font-mono truncate max-w-md">{delivPreview.filePath}</span>}
                {delivPreviewFull
                  ? <button aria-label="退出全屏" onClick={() => setDelivPreviewFull(false)} title="退出全屏" className="p-1 hover:bg-paper rounded"><Minimize2 className="w-4 h-4 text-ink-mute" /></button>
                  : <button aria-label="全屏预览" onClick={() => setDelivPreviewFull(true)} title="全屏预览" className="p-1 hover:bg-paper rounded"><Maximize2 className="w-4 h-4 text-ink-mute" /></button>}
                <button aria-label="关闭预览" onClick={closeDelivPreview} title="关闭预览" className="p-1 hover:bg-paper rounded"><X className="w-5 h-5" /></button>
              </div>
            </div>
            <div className="flex-1 overflow-auto p-4">
              {/* zx_20260913 M2-6(G8 复发点): 此为预览判据的**第二落点**——只认 'doc' 会让 code 成果
                  经新增的 code 预览入口打开后永不显示"磁盘已缺失"，名实不符。收敛到共享 isPreviewType。 */}
              {delivPreview.fileExists === false && isPreviewType(delivPreview.type) && (
                <div className="mb-gap px-3 py-2 rounded bg-warn-soft border border-warn/30 text-xs text-warn">
                  磁盘文件已缺失/被移动——当前展示的是{delivPreview.version && delivPreview.version > 1 ? `版本历史快照 v${delivPreview.version}` : '既有快照'}，非实时文件内容。
                </div>
              )}
              {delivPreview.content ? <div className={`text-lead text-ink-soft${delivPreviewFull ? ' max-w-6xl mx-auto' : ''}`}><MarkdownSubset source={delivPreview.content} /></div> : <div className="text-center text-ink-mute py-8"><p className="text-lead">(无内容)</p>{delivPreview.filePath && <p className="text-xs mt-2">文件路径: {delivPreview.filePath}</p>}</div>}
            </div>
          </div>
        </div>
        </Portal>
      )}
    </div>
  );
}

/**
 * zx_20261208_1 S4（艾宾浩斯·遗忘曲线：收口时即复现，不留待日后翻找）：
 * 验收**回显条**——挂在「验收标准核对」卡之上，让每一个「通过」当屏就能回答「凭什么」：
 *   · 通过项：账上物化的命令原文 + 退出码（`exit_code` 不明显示 `-`，**不编 0**）；
 *   · 未通过项：命令原文 + 退出码 + 失败输出尾首行（逐字取自 `output_tail`，只截显示长度）。
 *
 * 数据源：`payload.items[]`（逐条核对项，含 `passed`/`command`/`exit_code`/`output_tail`）。
 * 说明：`payload.passed` 是**判据文本数组**（不是条目），故通过项一律从 `items` 里取。
 * 逐条明细仍由 `TaskAcceptance` 负责，这里只做首屏摘要（同一段证据不印两遍）。
 */
function AcceptanceEcho({ check }: { check: any }): ReactElement | null {
  const items: any[] = Array.isArray(check?.items) ? check.items : [];
  const failed: any[] = Array.isArray(check?.failed) ? check.failed : [];
  const hasCmd = (x: any): boolean => String(x?.command ?? '').trim().length > 0;
  const passedEv = items.filter((x) => x?.passed === true && hasCmd(x));
  const failedEv = failed.filter(hasCmd);
  if (passedEv.length === 0 && failedEv.length === 0) return null;
  const exitTxt = (x: any): string => (x?.exit_code === null || x?.exit_code === undefined ? '-' : String(x.exit_code));
  return (
    <div className="mb-3 rounded border bg-paper px-3 py-2 text-xs text-ink-soft">
      <div className="flex flex-wrap items-center gap-2">
        <span className="font-medium">验收回显</span>
        <span className="text-ink-mute">
          通过 {passedEv.length} 条带命令与退出码 · 未通过 {failedEv.length} 条带失败原文
        </span>
      </div>
      <ul className="mt-1 space-y-0.5">
        {passedEv.slice(0, 3).map((x, i) => (
          <li key={`p${i}`} className="truncate">
            <span className="text-ok">✓</span>{' '}
            <span className="font-mono break-all">{String(x.command)}</span>{' '}
            <span className="text-ink-mute">退出码 {exitTxt(x)}</span>
          </li>
        ))}
        {failedEv.slice(0, 3).map((x, i) => (
          <li key={`f${i}`} className="truncate text-bad">
            <span>✗</span>{' '}
            <span className="font-mono break-all">{String(x.command)}</span>{' '}
            <span className="text-ink-mute">退出码 {exitTxt(x)}</span>
            {x.output_tail ? <span className="text-ink-mute"> · {String(x.output_tail).split('\n')[0]?.slice(0, 120)}</span> : null}
          </li>
        ))}
      </ul>
    </div>
  );
}
