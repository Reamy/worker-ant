import { useState, useEffect, useRef } from 'react';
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
// S2（方案 §5 S2 / H4）：结论段段尾的**唯一**档案折叠组。
import { TaskArchiveFold } from '../components/task/TaskArchiveFold';
import { TaskSubFold } from '../components/task/TaskSubFold';
// zx_20261208_4 S6「折叠层级可控」：两档展开（仅看结论 / 展开全部）+ 按页面持久化。
import { COLLAPSE_MODE_OPTIONS, isModePressed, stageOpenFor } from '../lib/collapse-mode';
import { useCollapseMode } from '../lib/useCollapseMode';
// zx_20261220_1 S6：首屏唯一状态卡 + 运行参数折叠区。
import { TaskHeadlineCard } from '../components/task/TaskHeadlineCard';
import { TaskToolsFold } from '../components/task/TaskToolsFold';
// zx_20261214_2 S2：降档从「藏在证据区标题行」升为**首屏显著徽标**。
import { ModelDowngradeBadge } from '../components/task/ModelDowngradeBadge';
import { TaskModelOverrideCard } from '../components/task/TaskModelOverrideCard';
// S2（方案 §5 S2）：标准页头。
import { PageHeader } from '../components/ui/PageHeader';
import { AcceptanceWaiveDialog } from '../components/task/AcceptanceWaiveDialog';
import { TaskChildrenCard } from '../components/task/TaskChildrenCard';
import { TaskDispatchMeta } from '../components/task/TaskDispatchMeta';
import { TaskDispatchPreviewCard } from '../components/task/TaskDispatchPreviewCard';
// S3：记忆注入块（锚点 #stage-memory 由页面给出）。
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
import { TaskRubricCard } from '../components/task/TaskRubricCard';
import { usePositionSuggestion } from '../components/task/usePositionSuggestion';
import { useParams, useNavigate, Link } from 'react-router-dom';
import { confirmDialog, confirmRetireBeforeRetry } from '../lib/dialog';
import { tasks, projects, admin, nodes, invoke, engine, IpcError, newClientRequestId, positions as positionsApi, knowledge as knowledgeApi, type DispatchReasonView, type EngineBuildInfo } from '../lib/ipc';
import { useModelSelectionRefresh } from '../lib/model-selection-refresh';
import { useAppEventRefresher } from '../lib/useAppEvents';
// zx_20261121_3 M2「用·地」：本任务自己的待审经验类型。
import type { InboxGroup, LessonItem } from '../../../src/main/core/knowledge-inbox.js';
// zx_20261120_3 M2「职·见」：岗位来源词表。
import { TASK_POSITION_SOURCE_LABEL } from '../../../src/main/core/positions.js';
// S6（方案 §4.3.4）：秒针改走共用钟。
import { useNowTick } from '../lib/useNowTick';
// S6：外派进度读回抽成 hook。
import { useSelfRemoteProgress } from '../lib/useSelfRemoteProgress';
// S6：完成态摘要的原始输入 ⇒ props 的推导封在组件侧。
import { completionDigestProps } from '../components/task/TaskCompletionDigest';
import { useSettings } from '../lib/settingsStore';
// zx_20261208_5 S1「双栏」：自评 / 引擎复算两把尺并排。
import { qualityPairLabel, deriveQualityPair } from '../lib/task-badges';
import { useDeliverableDrawer } from '../lib/deliverableDrawer';
import { ArrowLeft, Play, Pause, RotateCcw, Plus, RefreshCw, GitBranch, MessageSquare, TrendingUp, AlertTriangle, History, Brain, Edit, Check, Trash2, FileText, Target, X, ChevronDown, ChevronRight, Paperclip, Archive, CopyPlus, Users, Maximize2, Minimize2, ClipboardList } from 'lucide-react';
// zx_20260910_3 M3(G3): 布尔 setting 判据两侧共用同一文件。
import { boolSetting } from '../../../src/main/core/settings-bool.js';
import { useScopePrefill } from '../hooks/useScopePrefill';
// zx_20260913 M2-6(G8 教训): 类型集合判据跨 root 引同一份代码。
import { isPreviewType } from '../../../src/main/core/deliverable-types.js';
// zx_20260915 P0-2(d): 验收未核验成因词表。
import { UNVERIFIED_REASON_LABEL, isUnjudgedReason, type AcceptanceCheckLike } from '../../../src/main/core/acceptance-check.js';
// zx_20260915 P0-1: 暂停成因码同理。
import { pauseReasonLabel, recordedPauseReason, recordedPauseNote } from '../../../src/main/core/pause-reason.js';
// zx_20261113_2 M14：暂停横幅标题/下一步按因由分型。
import { pausedBannerHeadline, pausedBannerHint } from '../lib/pause-banner';
import { mergeStatusEvent } from '../lib/task-status-event';
// zx_20261205_3 A2：策略暂停恢复判据。
import { policyResumeView } from '../lib/policy-resume';
// zx_20261205_3 B2：族同步里程碑的名实判据与执行体。
import { runFamilyMilestoneSync } from '../lib/family-milestone-sync';
import PolicyPauseBanner from '../components/task/PolicyPauseBanner';
// zx_20261208_2 S2「口」：权限边界可改。
import { TaskScopeEditor } from '../components/task/TaskScopeEditor';
import type { AutoResumeBannerView } from '../lib/pause-banner';
// zx_20260914 M2-1：正文「读得动」渲染器。
import MarkdownSubset from '../lib/markdown-subset';
import Portal from '../components/Portal';
// zx_20260913 M3-5/M3-4: 前置阻塞态判据与"序号→id"映射的唯一真源。
import { depBlockInfo } from '../../../src/main/core/dep-graph.js';
// zx_20260916_3 M5（O-F）：引擎代拟消息识别。
import { isEngineDraftedTurn } from '../../../src/main/core/turn-authorship.js';
// zx_20260924 M7(G8/G9 老病): 附件去向词表跨 root 引同一份。
import { parseAttachmentOutcomeViews, ATTACHMENT_STATUS_LABEL, type AttachmentOutcomeStatus } from '../../../src/main/core/attachment-outcome.js';
// zx_20260930 M3-e: 等待输入选项解析跨 root 引真源。
import { OPTION_BLOCK_RE, parseOptions, normalizeOptionItems, expandSingleCombinedOption, buildAwaitingOptionsView } from '../../../src/main/core/im/options.js';
// zx_20260930 M4-4: 任务状态词表唯一真源。
import { TASK_STATUS_LABEL, statusText } from '../lib/status-view';
import { presentTaskStatus } from '../lib/task-status-presentation';
// zx_20261110_2 B7「见」: 执行态徽标与「最后进展 / 已卡多久」展示词表。
import { execBadge, execStateLine, ageMsOf, execStateOnStatusEvent } from '../lib/exec-view';
import { useLiveProgress } from '../hooks/useLiveProgress';
// zx_20261111_3「显」：第一行的唯一真源在 main 纯模块。
import NextActionBar from '../components/NextActionBar';
// zx_20261121_3 M5：共用原语。
import { Button, Section, SkeletonText } from '../components/ui';
import { nextActionForTask, resolveNextActionRoute, type NextActionId } from '../../../src/main/core/next-action.js';
// zx_20261206_1 S12：首屏「三问」唯一口径。
import { decideFirstScreen, elapsedMsBetweenDbTimes } from '../../../src/main/core/task-first-screen.js';
// zx_20261220_1 S5/S6：事实归一。
import { buildTaskHeadlineView } from '../lib/task-headline-facts';
import type { CoreAction, CoreInfoFacts } from '../lib/state-core-info';
// zx_20261107_1 B9: 格式化单源。
import { formatTokens, formatTimeOrRaw, formatMoney, stepsLedgerOf, budgetToneOf } from '../lib/format';
// zx_20261213_3 S5「做准」：步数 / Token / 预算水位只经 `exec-metrics` 一处派生。
import { deriveExecMetricsView, budgetWaterOf, liveMetricsOf } from '../../../src/main/core/exec-metrics.js';
// zx_20261107_1 B9（庄子·庖丁解牛）：任务详情按关节抽成五个只负责"摆"的组件。
import TaskHeader from '../components/task/TaskHeader';
import TaskProgress from '../components/task/TaskProgress';
import TaskArtifacts from '../components/task/TaskArtifacts';
import TaskContextLedger, { type ContextLedgerView, type InjectionSummaryRow, type RoiBudgetView, type ContextCompressStatsView } from '../components/task/TaskContextLedger';
import TaskBudgetSeat from '../components/task/TaskBudgetSeat';
import TaskBudgetPauseBanner from '../components/task/TaskBudgetPauseBanner';
import TaskLogs from '../components/task/TaskLogs';
import TaskBackgroundJobs from '../components/task/TaskBackgroundJobs';
// zx_20260930 M4-2: 列表批次大小与"这一批之后还有没有下一页"同一份。
import { LIST_PAGE_SIZE, pageExhausted } from '../lib/list-page';
// zx_20261011_4 M4: 外派徽标的人话。
import { orchestrationLabel, remoteAttemptsLabel, remoteProgressView, remoteReceiptOf, remoteResultNote, selectionReasonOf, type RemoteTaskBadge } from '../lib/node-view';
import type { NodeRequestProgress } from '../../../../../packages/shared-types/src/nodes.js';
// zx_20261016_3 M33-b（四因·目的因）: 「哪几因叫什么名字、算不算缺」取一处真源。
import { fourCauseOf } from '../../../src/main/core/four-causes.js';
import { buildCostCacheViewFromTaskContext } from '../../../src/main/core/cost-cache-view.js';
// M4「四个账说清」：来路人话与列表页同引一份。
import { taskSourceLabel } from '../lib/task-source';
// zx_20261111_3「显」：改从零依赖的 status-terms.ts 取。
import { isTerminalStatus } from '../../../src/main/core/status-terms.js';
// zx_20261112_1 B4「诊」：动作分层与子任务树的判据都在零依赖纯模块。
import { ACTION_LABEL, actionTitle, taskActionLayout, type TaskActionKey } from '../lib/task-actions';
import { buildTaskTree, flattenTaskTree, familyProgress } from '../lib/task-tree';
// zx_20261030_2 M7「示」: 形态来源/覆盖与 core 同键。仅引类型。
import type { ArchetypeSource, TaskArchetype } from '../../../src/main/core/task-archetype.js';
// zx_20261106_1 M7: 判据来源与 core 同键。仅引类型。
import type { AcceptanceSource } from '../../../src/main/core/task-decompose.js';
// zx_20261107_1 B6: 本次执行的选型记录。
import { PIN_SOURCE_LABEL, modelDowngradeView, modelChipText, modelChipTitle, type ModelSelection } from '../../../src/main/core/model-selection.js';
// zx_20261217_2 S6「建任务模型推荐」。
import { ModelRecommendField } from '../components/task/ModelRecommendField'; import { AUTO_MODEL_CHOICE, modelChoiceToOverride } from '../../../src/main/core/model-recommend.js';

// zx_20261105_1 M4: 子任务行可带子代理结构化结论。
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
  permission_scope?: string | null;
  context_json?: string; context_digest?: string; aggregate_version?: number; created_at: string; updated_at: string;
  autoResume?: AutoResumeBannerView | null; }
interface ConvItem { id: string; role: string; content: string; tool_calls?: string; token_count?: number; created_at: string; }
interface DelivItem { id: string; name: string; type: string; status: string; file_path?: string; created_at: string; is_primary?: number; acceptance_verified?: number;
  owner_task_id?: string | null; owner_task_title?: string | null; other_writers?: Array<{ id: string; title: string }>; }
interface ArchivedSnapshotView {
  acceptance_check?: AcceptanceCheckLike;
  completion_quality?: Record<string, unknown> & { score?: number; feedback?: string; via?: string };
  quality_score?: number;
  archived_at?: string;
  archive_reason?: string;
}

const PRIORITY_LABEL: Record<number, string> = { 0:'普通', 1:'优先', 2:'紧急', 3:'最高' };
const AWAIT_TYPE_LABEL: Record<string, string> = { ask_user:'询问', path_approval:'路径审批', privilege_approval:'特权审批', pending_confirmation:'待确认事项', overwrite_approval:'覆盖审批' };
const ATT_TONE: Record<AttachmentOutcomeStatus, string> = { inlined:'bg-ok-soft text-ok', omitted:'bg-paper text-ink-soft', failed:'bg-bad-soft text-bad' };

const ARCHETYPE_SOURCE_LABEL: Record<ArchetypeSource, string> = {
  keyword: '关键词命中', family: '相似度判定', fallback: '长度兜底',
  semantic: '语义识别', calibrated: '历史校准', node: '节点指定', manual: '手动指定',
  capability: '能力升级',
};
const ACCEPTANCE_SOURCE_LABEL: Record<AcceptanceSource, string> = {
  model: '模型判据', model_repaired: '模型判据（补写）',
  derived_parent: '派生判据（随父）', derived_generic: '派生判据（自动）',
  missing: '未设判据', intentional_empty: '空判据（有意）',
};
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

const ACCEPTANCE_REASON_LABEL: Record<string, string> = UNVERIFIED_REASON_LABEL;

interface DigestInfo {
  taskId: string; status: string; steps: number; deviations: number; signals: number; memoryInjections: number;
  goalIdentified: boolean; quality: number | null; feedback?: string | null; tokens: number;
}
interface FamilyDigestSum { steps: number; deviations: number; signals: number; memoryInjections: number; failed: number; lowQuality: number }

function digestLineText(d: { status: string; steps: number; deviations: number; signals: number; memoryInjections: number; quality?: number | null; failed?: number }): string {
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

const POSITION_INJECT_KIND_LABEL: Record<string, string> = {
  description: '说明',
  rule: '规范',
  skill: '技能',
  knowledge: '知识',
  lesson: '经验',
};

export const TITLE_ROW_BADGES = [
  'status',
  'exec',
  'acceptance-failed',
  'acceptance-waived',
  'model-downgraded',
  'release-ghost',
] as const;

function jumpToStage(anchorId: string): void {
  const el = document.getElementById(anchorId);
  if (!el) return;
  const fold = el.closest('details');
  if (fold && !fold.open) fold.open = true;
  el.scrollIntoView({ behavior: 'smooth', block: 'start' });
}

/**
 * 任务详情页的**全部状态与逻辑**收纳（zx_20261221_1 S1 扁平化重构）。
 *
 * 为什么单独成 hook：原 `TaskDetailPage.tsx` 是 2765 行单体、115 处状态声明、23 处副作用钩子。
 * 本节把「任务实体 + 事件归约 + 全部动作」下沉到这一处，区块组件（`pages/task-detail/*.tsx`）
 * 通过 `TaskDetailState` 单对象订阅，壳（`TaskDetailPage.tsx`）只做编排与弹窗。
 *
 * 不变量（承方案边界，此处逐条保留）：
 *   · `onTaskEvent` 订阅语义与载荷不变（下游区块按原分发逻辑读同一批事件）；
 *   · 8 枚 `stage-*` 锚点与 `TaskStageNav` 的 8 项 STAGES 不变（锚点散落各区块，goroutine 仍在本页跳转）；
 *   · `collapseMode` 两档展开 + `stageOpenFor` 状态机、`scrollTop` 恢复、暂停横幅/验收块/动作条/证据开关
 *     全部按原样保留（状态与判据仍在此处，区块只负责画）。
 *   · 不改 IPC 载荷形状、不改 core、不改既有 `components/task/*` 实现。
 */
export function useTaskDetailState() {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const settings = useSettings();
  const drawerOn = boolSetting(settings['deliverable.doc_drawer']);
  const showAccD = boolSetting(settings['deliverable.show_acceptance']);
  const linkOnZ = boolSetting(settings['plan.link_at_create']);
  const { open: openDeliv } = useDeliverableDrawer();
  const { collapseMode, setCollapseMode } = useCollapseMode('TaskDetailPage');
  const [projectName, setProjectName] = useState('');
  const [projRhythm, setProjRhythm] = useState<{ start: number; end: number } | null>(null);
  const projBudgetRef = useRef<{ max_tokens_per_task?: number; max_cost_usd_per_task?: number } | null>(null);
  const [taskList, setTaskList] = useState<TaskItem[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [task, setTask] = useState<TaskItem | null>(null);
  const statusView = presentTaskStatus(task?.status);
  const [modelSelection, setModelSelection] = useState<ModelSelection | null>(null);
  const modelRefresh = useModelSelectionRefresh(id, modelSelection, setModelSelection);
  const [archivedSnap, setArchivedSnap] = useState<ArchivedSnapshotView | null>(null);
  const [archiveReason, setArchiveReason] = useState<string | null>(null);
  const [archivedAt, setArchivedAt] = useState<string | null>(null);
  const [convs, setConvs] = useState<ConvItem[]>([]);
  const [delivs, setDelivs] = useState<DelivItem[]>([]);
  const [claimedArtifacts, setClaimedArtifacts] = useState<Array<{ path: string | null; name: string; ownerTaskId: string | null; claimedByTaskId: string | null; deliverableId: string | null; exists: boolean }>>([]);
  const [artifactsNote, setArtifactsNote] = useState('');
  const [backfillBusy, setBackfillBusy] = useState(false);
  const [contextLedger, setContextLedger] = useState<ContextLedgerView | null>(null);
  const [contextLedgerError, setContextLedgerError] = useState('');
  const [injectionSummary, setInjectionSummary] = useState<InjectionSummaryRow[]>([]);
  const [roiBudget, setRoiBudget] = useState<RoiBudgetView | null>(null); const [contextCompress, setContextCompress] = useState<ContextCompressStatsView | null>(null);
  function applyClaimedArtifacts(d: { claimedArtifacts?: typeof claimedArtifacts; artifactsNote?: string }): void {
    setClaimedArtifacts(d.claimedArtifacts || []);
    setArtifactsNote(String(d.artifactsNote || ''));
  }
  function applyContextLedger(d: { contextLedger?: ContextLedgerView | null; contextLedgerError?: string; injectionSummary?: InjectionSummaryRow[]; roiBudget?: RoiBudgetView | null; contextCompress?: ContextCompressStatsView | null }): void {
    setContextLedger(d.contextLedger ?? null);
    setContextLedgerError(String(d.contextLedgerError || ''));
    setInjectionSummary(Array.isArray(d.injectionSummary) ? d.injectionSummary : []);
    setRoiBudget(d.roiBudget ?? null); setContextCompress(d.contextCompress ?? null);
  }
  const [convTotal, setConvTotal] = useState(0);
  const [delivTotal, setDelivTotal] = useState(0);
  const [convExhausted, setConvExhausted] = useState(true);
  const [delivExhausted, setDelivExhausted] = useState(true);
  const [convMoreBusy, setConvMoreBusy] = useState(false); const [delivMoreBusy, setDelivMoreBusy] = useState(false);
  const [retiredCount, setRetiredCount] = useState(0);
  const [dispatchView, setDispatchView] = useState<DispatchReasonView | null>(null);
  const [dispatchDecision, setDispatchDecision] = useState<{ attempted: boolean; ok: boolean; reason: string; label: string; nodeId?: string; mode?: 'readonly-remote'; repoUrl?: string; repoRef?: string; at: string } | null>(null);
  const [selfRemoteProgress, setSelfRemoteProgress] = useState<NodeRequestProgress | null>(null);
  const [selfRemotePulled, setSelfRemotePulled] = useState(false);
  const [execState, setExecState] = useState<{ state: string; reason: string } | null>(null);
  const [execStartedAt, setExecStartedAt] = useState<string | null>(null);
  const [lastProgressAt, setLastProgressAt] = useState<string | null>(null);
  const [stuckMs, setStuckMs] = useState<number | null>(null);
  const [pendingJobAgeMs, setPendingJobAgeMs] = useState<number | null>(null);
  const [childrenAfterCompletion, setChildrenAfterCompletion] = useState(0);
  const [positionView, setPositionView] = useState<{ id: string; name: string; enabled: boolean; missing?: boolean } | null>(null);
  const [positionSource, setPositionSource] = useState<{ source: string; parentTaskId?: string } | null>(null);
  const [positionStep, setPositionStep] = useState<{ role: string; missing?: boolean } | null>(null);
  // zx_20261122_3 M3「随」：跨机派来的任务——随单知识（main 已清洗并带人话类目名）。
  const [dispatchKnowledge, setDispatchKnowledge] = useState<Array<{ kind: string; kindLabel: string; text: string }>>([]);
  const [dispatchKnowledgeFrom, setDispatchKnowledgeFrom] = useState<string | null>(null);
  const [dispatchPreview, setDispatchPreview] = useState<{
    gate: { teamUnlocked: boolean; teamReason: string | null; projectEnabled: boolean; projectReadable: boolean; carryable: boolean; reason: string };
    cards: Array<{ kind: string; kindLabel: string; text: string }>;
  } | null>(null);
  const [pendingLessons, setPendingLessons] = useState<InboxGroup<LessonItem> | null>(null);
  const lessonsOk = pendingLessons && 'count' in pendingLessons ? pendingLessons : null;
  const lessonsErr = pendingLessons && 'error' in pendingLessons ? pendingLessons : null;
  const [lessonBusy, setLessonBusy] = useState('');
  const [lessonNotice, setLessonNotice] = useState('');
  const [posOptions, setPosOptions] = useState<Array<{ id: string; name: string }>>([]);
  const [suggestedPositions, setSuggestedPositions] = useState<Array<{ positionId: string; name: string; score: number; matched: string[]; reason: string }>>([]);
  const [pickedPositionId, setPickedPositionId] = useState('');
  const [posSaving, setPosSaving] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [showCreate, setShowCreate] = useState(false);
  const [createCtx, setCreateCtx] = useState<{ mode: 'child' | 'archive'; projectId?: string; parentTaskId?: string | null; parentTitle?: string }>({ mode: 'child' });
  const [newTask, setNewTask] = useState({ title: '', description: '', acceptance_criteria: '', planTaskId: '', deadlineAt: '', permissionScope: '', deliverableFormat: '' }); useScopePrefill(showCreate, newTask, setNewTask); const [newTaskModel, setNewTaskModel] = useState<string>(AUTO_MODEL_CHOICE);
  const [criteriaDraft, setCriteriaDraft] = useState('');
  const [suggestedCriteria, setSuggestedCriteria] = useState<string[]>([]);
  const [createSuggestions, setCreateSuggestions] = useState<string[]>([]);
  const [creating, setCreating] = useState(false);
  const createReqIdRef = useRef('');
  useEffect(() => { if (showCreate) createReqIdRef.current = newClientRequestId(); }, [showCreate]);
  useEffect(() => { if (!showCreate) { setPickedPositionId(''); setSuggestedPositions([]); } }, [showCreate]);
  useEffect(() => {
    if (!showCreate) { setCreateSuggestions([]); return; }
    const timer = window.setTimeout(() => {
      tasks.suggestCriteria(newTask.title, newTask.description)
        .then((rows) => setCreateSuggestions(Array.isArray(rows) ? rows : []))
        .catch(() => setCreateSuggestions([]));
    }, 300);
    return () => window.clearTimeout(timer);
  }, [showCreate, newTask.title, newTask.description]);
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
  const [replyText, setReplyText] = useState(''); const [awaitPicked, setAwaitPicked] = useState<string[]>([]);
  const [waiveTarget, setWaiveTarget] = useState<{ criteria: string[] } | null>(null);
  const [waiveReason, setWaiveReason] = useState('');
  const [bannerReply, setBannerReply] = useState('');
  const [submitting, setSubmitting] = useState(false);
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
  const [showActionMenu, setShowActionMenu] = useState(false); const [showEvidence, setShowEvidence] = useState(false);
  const [collapsedChildren, setCollapsedChildren] = useState<Set<string>>(new Set());
  const [fileStream, setFileStream] = useState<Array<Record<string, unknown>>>([]);
  const [fileTotal, setFileTotal] = useState(0);
  const [stepStream, setStepStream] = useState<Array<Record<string, unknown>>>([]);
  const [liveStatus, setLiveStatus] = useState<Record<string, unknown> | null>(null);
  const [heartbeat, setHeartbeat] = useState<{ ts: number; elapsedSec: number; tokens: number } | null>(null);
  const [memoryInjection, setMemoryInjection] = useState<Array<Record<string, unknown>>>([]);
  const [familyChildren, setFamilyChildren] = useState<Array<{ id: string; title: string; status: string; parent_task_id?: string | null; score?: number | null; tokens?: number | null; acceptanceSource?: AcceptanceSource | null; remote?: RemoteTaskBadge | null; isSubagent?: boolean; subagentResult?: SubagentResultView | null; archiveReason?: string | null; archivedAt?: string | null; goalAchieved?: number | null; goalEvidence?: string | null; positionDiff?: { applied: boolean; suggestedPositionId: string | null } | null }>>([]);
  const [openRemote, setOpenRemote] = useState<string | null>(null);
  const [nodeNames, setNodeNames] = useState<Record<string, string>>({});
  const childIdsRef = useRef<Array<{ id: string; title: string }>>([]);
  const [childProg, setChildProg] = useState<{ id: string; title: string; status: string; step?: number; text?: string } | null>(null);
  useEffect(() => { childIdsRef.current = familyChildren.map((c) => ({ id: c.id, title: c.title })); }, [familyChildren]);
  const [ownMs, setOwnMs] = useState<Array<{ plan_task_id: string; milestone: string; status: string }>>([]);
  const [goalInfo, setGoalInfo] = useState<{ goal: string; success_criteria: string; investigate: string[]; principalContradiction: string } | null>(null);
  const [signalStream, setSignalStream] = useState<Array<Record<string, unknown>>>([]);
  const [liveWaste, setLiveWaste] = useState<{ denied: number; wastedSteps: number; wastedRate: number | null } | null>(null);
  const [delivPreview, setDelivPreview] = useState<{ name: string; type: string; content: string; filePath?: string; fileExists?: boolean; version?: number } | null>(null);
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
  const [thinkingSince, setThinkingSince] = useState(0);
  const nowTick = useNowTick(1_000, statusView.flags.isRunningNow);
  const [streamingText, setStreamingText] = useState('');
  const [streamingReasoning, setStreamingReasoning] = useState(''); const [streamingTool, setStreamingTool] = useState<{ name: string; args: string } | null>(null);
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
  const [showThinking, setShowThinking] = useState(true);
  const [showConvs, setShowConvs] = useState(false);
  const [showEvents, setShowEvents] = useState(false);
  const [runtimeEvidence, setRuntimeEvidence] = useState<RuntimeEvidenceView[]>([]);
  const [showRunEvidence, setShowRunEvidence] = useState(false);

  useEffect(() => { if (id) loadProject({ preserveScroll: false }); }, [id]); // eslint-disable-line react-hooks/exhaustive-deps
  useAppEventRefresher(() => { if (id) void loadProject(); });

  const activeTaskId = task?.id || id; useLiveProgress(activeTaskId, task?.status, setLastProgressAt);
  useEffect(() => {
    setFileStream([]);
    setFileTotal(0);
    setStepStream([]);
    setLiveStatus(null);
    setMemoryInjection([]);
    setGoalInfo(null);
    setSignalStream([]);
    setLiveWaste(null);
    setHeartbeat(null);
    if (!window.electronAPI?.onTaskEvent || !activeTaskId) return;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const unsubscribe = window.electronAPI.onTaskEvent((event) => {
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
      if (event.taskId === activeTaskId || event.task_id === activeTaskId) {
        if (event.type === 'task.status_changed' && presentTaskStatus(event.newStatus ?? event.new_status).flags.isExecuting) {
          setStepStream([]);
          setLiveStatus(null);
          setMemoryInjection([]);
          setGoalInfo(null);
          setSignalStream([]);
          setLiveWaste(null);
          setHeartbeat(null);
          setThinkingSince(Date.now());
          clearStreamBuf();
          setStreamingText('');
          setStreamingReasoning(''); setStreamingTool(null);
        }
        if (event.type === 'task.heartbeat') {
          setHeartbeat({ ts: Date.now(), elapsedSec: Number(event.heartbeatElapsedSec) || 0, tokens: Number(event.tokens) || 0 });
          return;
        }
        if (event.type === 'task.status_changed' && event.taskId === activeTaskId) {
          const ns = String(event.newStatus || event.new_status || '');
          if (ns) {
            if (ns === 'executing' || ns === 'running') modelRefresh.onExecuting();
            setTask(prev => mergeStatusEvent(prev, activeTaskId, ns, event.reason, event.note));
            const es = execStateOnStatusEvent(ns);
            if (es) setExecState(es);
            if (ns !== 'executing' && ns !== 'running') { clearStreamBuf(); setStreamingText(''); setStreamingReasoning(''); setStreamingTool(null); }
            if (ns === 'completed' || ns === 'failed' || ns === 'archived' || ns === 'paused' || ns === 'pending') {
              if (timer) clearTimeout(timer);
              timer = setTimeout(() => void loadProject(), 300);
            }
          }
          return;
        }
        if (event.type === 'task.answer_recorded') {
          if (timer) clearTimeout(timer);
          timer = setTimeout(() => void loadProject(), 200);
          return;
        }
        if (event.type === 'task.step_streaming') {
          const delta = String(event.textDelta || '');
          if (delta) streamTextBufRef.current = (streamTextBufRef.current + delta).slice(-4000);
          const rdelta = String(event.reasoningDelta || '');
          if (rdelta) streamReasoningBufRef.current = (streamReasoningBufRef.current + rdelta).slice(-8000); const td = event.toolDelta; if (td && td.name) setStreamingTool({ name: String(td.name), args: String(td.args || '') });
          if (streamFlushTimerRef.current === undefined) {
            streamFlushTimerRef.current = window.setTimeout(flushStreamBuf, 100);
          }
          return;
        }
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
        if (event.type === 'task.step_model') { modelRefresh.onStepModel(event); return; }
        if (event.type === 'task.step_finished') {
          setStepStream(prev => [...prev.slice(-199), { ...event, ts: Date.now() }]);
          setLiveStatus({ step: event.step, totalTokens: event.totalTokens, toolCalls: event.toolCalls, text: event.text, duration_ms: event.duration_ms, token_delta: event.token_delta, toolOk: event.toolOk, budgetRatio: event.budgetRatio, budgetBand: event.budgetBand, budgetMaxTokens: event.budgetMaxTokens, contextWaterPct: event.contextWaterPct, estBiasPct: event.estBiasPct });
          setThinkingSince(Date.now());
          clearStreamBuf();
          setStreamingText('');
          setStreamingReasoning(''); setStreamingTool(null);
          return;
        }
        if (event.type === 'task.memory_injected') {
          setMemoryInjection(Array.isArray(event.memories) ? event.memories as Record<string, unknown>[] : []);
          return;
        }
        if (event.type === 'task.goal_identified') {
          setGoalInfo({
            goal: String(event.goal || ''),
            success_criteria: String(event.success_criteria || ''),
            investigate: Array.isArray(event.investigate) ? event.investigate as string[] : [],
            principalContradiction: String(event.principalContradiction || ''),
          });
          return;
        }
        if (event.type === 'task.estimated') {
          setTaskEstimate({ tokens: Number(event.tokens) || 0, steps: Number(event.steps) || 0, basedOn: Number(event.basedOn) || 0 });
          return;
        }
        if (event.type === 'task.goal_deviation' || event.type === 'task.execution_signal') {
          if (event.type === 'task.execution_signal' && event.signalType === 'denial_waste') {
            setLiveWaste({
              denied: Number(event.denied) || 0,
              wastedSteps: Number(event.wastedSteps) || 0,
              wastedRate: event.wastedRate == null ? null : Number(event.wastedRate),
            });
            return;
          }
          setSignalStream(prev => [...prev.slice(-99), { ...event, ts: Date.now() }]);
          return;
        }
        if (event.type === 'task.awaiting_input') {
          if (timer) clearTimeout(timer);
          timer = setTimeout(() => loadProject(), 300);
          return;
        }
      }
    });
    return () => { if (timer) clearTimeout(timer); clearStreamBuf(); unsubscribe(); };
  }, [activeTaskId]);

  useEffect(() => {
    const st = task?.status;
    if (!task?.id) return;
    if (st === 'running' || st === 'executing' || st === 'pending' || st === 'planning' || st === 'preparing') return;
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

  useEffect(() => {
    if (!task?.id || !statusView.flags.isPending) { setDispatchView(null); return; }
    let cancelled = false;
    tasks.dispatchReason(task.id)
      .then((r) => { if (!cancelled) setDispatchView(r); })
      .catch(() => { if (!cancelled) setDispatchView(null); });
    return () => { cancelled = true; };
  }, [task?.id, task?.status]);

  const selfRemote = (() => {
    try {
      const c = JSON.parse(task?.context_json || '{}') as Record<string, unknown>;
      const s = (k: string): string => (typeof c[k] === 'string' ? (c[k] as string) : '');
      return { nodeId: s('assigned_node_id'), requestId: s('assigned_request_id'), resultAt: s('remote_result_at') };
    } catch { return { nodeId: '', requestId: '', resultAt: '' }; }
  })();
  useSelfRemoteProgress(selfRemote, setSelfRemoteProgress, setSelfRemotePulled);

  const refreshChildren = async () => {
    if (!task?.id) return;
    try {
      const r = await invoke<{ children: Array<{ id: string; title: string; status: string; parent_task_id?: string | null; score?: number | null; tokens?: number | null; acceptanceSource?: AcceptanceSource | null; remote?: RemoteTaskBadge | null; isSubagent?: boolean; subagentResult?: SubagentResultView | null; archiveReason?: string | null; archivedAt?: string | null; goalAchieved?: number | null; goalEvidence?: string | null }> }>('tasks:children', { id: task.id });
      setFamilyChildren(Array.isArray(r?.children) ? r.children : []);
    } catch (e) { reportLoad('子任务', e); }
  };
  useEffect(() => { refreshChildren(); }, [task?.id]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    nodes.list().then((r) => {
      const m: Record<string, string> = {};
      for (const n of r.nodes) m[n.node_id] = n.name || '';
      setNodeNames(m);
    }).catch(() => { /* 取不到就回落 nodeId 前缀 */ });
  }, []);
  const remoteNameOf = (id: string): string => nodeNames[id] ?? '';
  const refreshChildrenRef = useRef<() => void>(() => {});
  refreshChildrenRef.current = () => { void refreshChildren(); };
  const childResume = async (cid: string) => { try { await invoke('task:resume', { id: cid }); } catch (e) { reportAction(e); } refreshChildren(); };
  const childStatus = async (cid: string, status: string) => {
    try { await invoke('task:updateStatus', { id: cid, status }); } catch (e) { reportAction(e); }
    refreshChildren();
  };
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

  useEffect(() => {
    if (!task?.id) return;
    let cancelled = false;
    invoke<{ milestones: Array<{ plan_task_id: string; milestone: string; status: string }> }>('plan:taskMilestones', { taskId: task.id })
      .then((r) => { if (!cancelled && r) setOwnMs(Array.isArray(r.milestones) ? r.milestones : []); })
      .catch(() => {});
    return () => { cancelled = true; };
  }, [task?.id]);
  const [digest, setDigest] = useState<DigestInfo | null>(null);
  useEffect(() => {
    if (!task?.id) return;
    if (!statusView.flags.isTerminal) return;
    let cancelled = false;
    invoke<DigestInfo>('tasks:digest', { id: task.id }).then((r) => { if (!cancelled && r) setDigest(r); }).catch(() => {});
    return () => { cancelled = true; };
  }, [task?.id, task?.status]);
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

  function applyExecState(d: { execState?: { state: string; reason: string } | null; lastProgressAt?: string | null; stuckMs?: number | null; pendingJobAgeMs?: number | null }) {
    setExecState(d.execState ?? null);
    setLastProgressAt(d.lastProgressAt ?? null);
    setStuckMs(typeof d.stuckMs === 'number' ? d.stuckMs : null);
    setPendingJobAgeMs(typeof d.pendingJobAgeMs === 'number' ? d.pendingJobAgeMs : null);
    const after = (d as { childrenCreatedAfterCompletion?: unknown }).childrenCreatedAfterCompletion;
    setChildrenAfterCompletion(typeof after === 'number' ? after : 0);
  }

  async function loadPendingLessons(taskId: string): Promise<void> {
    const tid = String(taskId || '').trim();
    if (!tid) { setPendingLessons(null); return; }
    try {
      setPendingLessons(await knowledgeApi.forTask(tid));
    } catch (e) {
      setPendingLessons({ status: 'error', error: (e as Error)?.message || String(e) });
    }
  }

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
    const scrollEl = typeof document !== 'undefined' ? document.getElementById('app-scroll') : null;
    const prevScrollTop = opts.preserveScroll === false ? null : (scrollEl?.scrollTop ?? null);
    try {
      if (!task) setLoading(true);
      const convLimit = Math.max(LIST_PAGE_SIZE, convs.length);
      const delivLimit = Math.max(LIST_PAGE_SIZE, delivs.length);
      const taskData = await tasks.get(id!, { convLimit, convOffset: 0, delivLimit, delivOffset: 0 }) as unknown as { task: TaskItem; conversations: ConvItem[]; conversationsTotal?: number; deliverables: DelivItem[]; deliverablesTotal?: number; retiredCount?: number; archivedSnapshot?: ArchivedSnapshotView | null; archiveReason?: string | null; archivedAt?: string | null; runtimeEvidence?: RuntimeEvidenceView[]; suggestedCriteria?: string[]; retrospective?: Array<{ content: string; created_at: string; structured?: { plan?: string; delta?: string; lesson?: string; action?: string; reusable?: boolean } }>; modelSelection?: ModelSelection | null; execState?: { state: string; reason: string } | null; lastProgressAt?: string | null; stuckMs?: number | null; pendingJobAgeMs?: number | null; position?: { id: string; name: string; enabled: boolean } | null; positionSource?: { source: string; parentTaskId?: string } | null; positionStep?: { role: string; missing?: boolean } | null; dispatchDecision?: { attempted: boolean; ok: boolean; reason: string; label: string; nodeId?: string; mode?: 'readonly-remote'; repoUrl?: string; repoRef?: string; at: string } | null; autoResume?: AutoResumeBannerView | null; dispatchKnowledge?: Array<{ kind: string; kindLabel: string; text: string }>; dispatchKnowledgeFrom?: string | null };
      if (taskData.task) {
        setTask({ ...taskData.task, autoResume: taskData.autoResume ?? null });
        setExecStartedAt((taskData as { execStartedAt?: string | null }).execStartedAt ?? null);
        applyExecState(taskData);
        setModelSelection(taskData.modelSelection ?? null);
        setDispatchDecision(taskData.dispatchDecision ?? null); setDispatchKnowledge(taskData.dispatchKnowledge ?? []); setDispatchKnowledgeFrom(taskData.dispatchKnowledgeFrom ?? null);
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
        setConvTotal(Number(taskData.conversationsTotal) || 0);
        setDelivTotal(Number(taskData.deliverablesTotal) || 0);
        setConvExhausted(pageExhausted((taskData.conversations || []).length, Number(taskData.conversationsTotal) || 0));
        setDelivExhausted(pageExhausted((taskData.deliverables || []).length, Number(taskData.deliverablesTotal) || 0));
        setRetiredCount(Number(taskData.retiredCount) || 0);
        setRetrospective(taskData.retrospective || []);
        setSelectedId(taskData.task.id);
        void loadPendingLessons(taskData.task.id);
        try {
          const tctx = JSON.parse(taskData.task.context_json || '{}');
          const tg = tctx.task_goal as { goal?: string; success_criteria?: string; investigate?: string[] } | undefined;
          setGoalInfo(tg ? { goal: tg.goal || '', success_criteria: tg.success_criteria || '', investigate: Array.isArray(tg.investigate) ? tg.investigate : [], principalContradiction: (tctx.principal_contradiction as string) || '' } : null);
          const te = tctx.task_estimate as { tokens?: number; steps?: number; basedOn?: number } | undefined;
          setTaskEstimate(te && te.basedOn ? { tokens: te.tokens || 0, steps: te.steps || 0, basedOn: te.basedOn } : null);
          const injected = Array.isArray(tctx.injected_memories) ? tctx.injected_memories as Array<Record<string, unknown>> : [];
          if (injected.length > 0) setMemoryInjection(prev => (prev.length > 0 ? prev : injected));
        } catch { setGoalInfo(null); setTaskEstimate(null); }
        setLoading(false);
        const pid = taskData.task.project_id; const tid = taskData.task.id;
        void Promise.allSettled([
          knowledgeApi.dispatchPreview(tid).then(setDispatchPreview).catch(() => setDispatchPreview(null)),
          projects.get(pid).then((projRaw) => { const proj = projRaw as Record<string, unknown>; setProjectName((proj.name as string) || pid); setProjRhythm(rhythmOfProject(proj)); projBudgetRef.current = projectBudgetOf(proj); }).catch((e) => reportLoad('项目', e)),
          tasks.listAll(taskData.task.project_id).then((rows) => setTaskList(rows as unknown as TaskItem[])).catch((e) => reportLoad('任务列表', e)),
          tasks.events(tid).then((ev) => setEvents((ev as Array<Record<string, unknown>>) || [])).catch((e) => { setEvents([]); reportLoad('运行事件', e); }),
          tasks.context(tid).then((ctxRaw) => { const ctx = ctxRaw as Record<string, unknown>; setCtxForm({ max_tokens_per_task: String(ctx.max_tokens_per_task || ''), max_cost_usd_per_task: String(ctx.max_cost_usd_per_task || '') }); }).catch((e) => reportLoad('运行参数', e)),
          tasks.similar(tid, pid).then((sim) => setSimilarTasks((sim as Array<Record<string, unknown>>) || [])).catch((e) => { setSimilarTasks([]); reportLoad('相似任务', e); }),
        ]);
      }
    } catch (e) { setError((e as Error).message); } finally {
      setLoading(false);
      if (prevScrollTop != null) {
        requestAnimationFrame(() => {
          const el = document.getElementById('app-scroll');
          if (el && Math.abs(el.scrollTop - prevScrollTop) > 1) el.scrollTop = prevScrollTop;
        });
      }
    }
  }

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
      void e;
    }
  }

  const [actionMsg, setActionMsg] = useState('');
  const actionTimerRef = useRef<number | undefined>(undefined);
  const reportAction = (e: unknown): void => {
    const m = e instanceof Error ? e.message : String(e);
    setActionMsg(m ? `操作未生效 · ${m}` : '操作未生效');
    if (actionTimerRef.current !== undefined) window.clearTimeout(actionTimerRef.current);
    actionTimerRef.current = window.setTimeout(() => setActionMsg(''), 6000);
  };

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
  const positionSuggestionApi = usePositionSuggestion({ task, posOptions, currentPositionId: positionView?.id, reload: selectTask, onError: reportAction });
  const reportLoad = (what: string, e: unknown): void => {
    const m = (e instanceof Error ? e.message : String(e)).trim();
    setActionMsg(`${what}加载失败 · ${m || '未知错误（已记录）'}`);
    if (actionTimerRef.current !== undefined) window.clearTimeout(actionTimerRef.current);
    actionTimerRef.current = window.setTimeout(() => setActionMsg(''), 6000);
  };

  const { planMilestones, projPlans, rescanBusy, rescanMsg, createMsg, createMsgTone, schemeDocStale, applySchemeDocStale, rescanPlanMilestones, reloadPlanMilestones, setMilestone, bindLanding, linkPlan, createImplTask, startAllImplTasks, batchBusy, batchProgress } = useMilestoneBoard({
    taskId: task?.id, projectId: task?.project_id, reportLoad, reportAction, loadProject,
  });

  const syncFamilyMilestones = async () => { if (task?.id) await runFamilyMilestoneSync({ children: familyChildren, loadMilestones: (cid) => invoke<{ milestones: Array<{ plan_task_id: string; milestone: string; status: string }> }>('plan:taskMilestones', { taskId: cid }).then((r) => r?.milestones || []), setMilestone: (args) => invoke('plan:milestoneSet', args), confirm: (title) => confirmDialog({ title }), onError: reportAction, reload: reloadPlanMilestones, refreshChildren, onMessage: (msg) => { setActionMsg(msg); if (actionTimerRef.current !== undefined) window.clearTimeout(actionTimerRef.current); actionTimerRef.current = window.setTimeout(() => setActionMsg(''), 6000); } }); };
  useEffect(() => () => { if (actionTimerRef.current !== undefined) window.clearTimeout(actionTimerRef.current); }, []);

  async function selectTask(taskId: string) {
    setSelectedId(taskId);
    try {
      const data = await tasks.get(taskId, { convLimit: LIST_PAGE_SIZE, convOffset: 0, delivLimit: LIST_PAGE_SIZE, delivOffset: 0 }) as unknown as { task: TaskItem; conversations: ConvItem[]; conversationsTotal?: number; deliverables: DelivItem[]; deliverablesTotal?: number; retiredCount?: number; archivedSnapshot?: ArchivedSnapshotView | null; archiveReason?: string | null; archivedAt?: string | null; runtimeEvidence?: RuntimeEvidenceView[]; suggestedCriteria?: string[]; modelSelection?: ModelSelection | null; execState?: { state: string; reason: string } | null; lastProgressAt?: string | null; stuckMs?: number | null; pendingJobAgeMs?: number | null; position?: { id: string; name: string; enabled: boolean } | null; positionSource?: { source: string; parentTaskId?: string } | null; positionStep?: { role: string; missing?: boolean } | null; dispatchDecision?: { attempted: boolean; ok: boolean; reason: string; label: string; nodeId?: string; mode?: 'readonly-remote'; repoUrl?: string; repoRef?: string; at: string } | null; autoResume?: AutoResumeBannerView | null; dispatchKnowledge?: Array<{ kind: string; kindLabel: string; text: string }>; dispatchKnowledgeFrom?: string | null };
      setTask({ ...data.task, autoResume: data.autoResume ?? null }); setExecStartedAt((data as { execStartedAt?: string | null }).execStartedAt ?? null); setModelSelection(data.modelSelection ?? null); setDispatchDecision(data.dispatchDecision ?? null); setDispatchKnowledge(data.dispatchKnowledge ?? []); setDispatchKnowledgeFrom(data.dispatchKnowledgeFrom ?? null); setPositionView(data.position ?? null); setPositionSource(data.positionSource ?? null); setPositionStep(data.positionStep ?? null); applySchemeDocStale(data); setConvs(data.conversations||[]); setDelivs(data.deliverables||[]); setRetiredCount(Number(data.retiredCount)||0);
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
      void Promise.allSettled([
        knowledgeApi.dispatchPreview(taskId).then(setDispatchPreview).catch(() => setDispatchPreview(null)),
        tasks.events(taskId).then((ev) => setEvents((ev as Array<Record<string, unknown>>) || [])).catch((e) => { setEvents([]); reportLoad('运行事件', e); }),
        tasks.context(taskId).then((ctxRaw) => { const ctx = ctxRaw as Record<string, unknown>; setCtxForm({ max_tokens_per_task: String(ctx.max_tokens_per_task || ''), max_cost_usd_per_task: String(ctx.max_cost_usd_per_task || '') }); }).catch((e) => reportLoad('运行参数', e)),
      ]);
    } catch (e) { reportAction(e); }
  }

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
  async function handleStatus(taskId: string, status: string) {
    if (!beginAction()) return;
    const completing = presentTaskStatus(status).flags.isCompleted;
    if (completing) {
      setActionMsg('正在核验验收判据（最多约 3 分钟，请勿重复点击）…');
      if (actionTimerRef.current !== undefined) window.clearTimeout(actionTimerRef.current);
    }
    try {
      try {
        await tasks.updateStatus(taskId, status);
      } catch (e) {
        if (presentTaskStatus(status).flags.isCompleted && (e as { code?: string }).code === 'ACCEPTANCE_UNMET' && (await confirmDialog({ title: `${(e as Error).message}\n\n仍要标记完成吗？` }))) {
          await tasks.updateStatus(taskId, 'completed', { confirmUnmet: true });
        } else {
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
  async function handleArchive(taskId: string) {
    if (!(await confirmDialog({ title: '确定归档（放弃）此任务？归档即弃——它不再参与完成/失败统计，也不阻塞父任务收口。' }))) return;
    if (!beginAction()) return;
    try {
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
    if (task?.status === 'completed' && !(await confirmDialog({ title: '任务已完成。确定重新执行？这会退休当前成果并重跑整轮。' }))) return;
    if (!(await confirmRetireBeforeRetry(delivTotal || delivs.length))) return;
    if (!beginAction()) return; try { await tasks.retry(taskId); await loadProject(); } catch (e) { reportAction(e); } finally { endAction(); }
  }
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
      const msg = (e as Error)?.message || String(e);
      if (!/验收还有|未达且未豁免|ACCEPTANCE_UNMET/.test(msg)) { reportAction(e); return; }
      setWaiveTarget(null); setWaiveReason(''); setActionMsg(`豁免并收口未完成：${msg}`);
      if (actionTimerRef.current !== undefined) window.clearTimeout(actionTimerRef.current);
      actionTimerRef.current = window.setTimeout(() => setActionMsg(''), 8000);
    } finally { endAction(); }
  }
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
  async function handleResumeWithNote(taskId: string) { const text = bannerReply.trim(); if (!text) return; await submitPauseOp(async () => { await tasks.resume(taskId, text); setBannerReply(''); }); }
  async function handleDecision(taskId: string, decision: 'allow' | 'deny' | 'option', value?: string) { await submitPauseOp(() => tasks.respond(taskId, decision, value)); }
  async function handleDownweightMemory(memId: string) { try { await admin.downweightMemory(memId); setMemoryInjection(prev => prev.filter(m => m.id !== memId)); } catch (e) { reportAction(e); } }
  async function handleDeleteMemory(memId: string) { if (!(await confirmDialog({ title: '确定删除此记忆？' }))) return; try { await admin.deleteMemory(memId); setMemoryInjection(prev => prev.filter(m => m.id !== memId)); } catch (e) { reportAction(e); } }
  async function handleInterrupt(taskId: string) {
    if (!(await confirmDialog({ title: '确定中止此任务的当前执行？' }))) return;
    if (!beginAction()) return;
    try { await tasks.interrupt(taskId); setShowInject(false); setInjectText(''); await loadProject(); } catch (e) { reportAction(e); } finally { endAction(); }
  }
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
  async function handleSaveCriteria(taskId: string, value?: string) {
    const text = (value ?? criteriaDraft).trim();
    if (!text || !beginAction()) return;
    try { await tasks.update(taskId, { acceptance_criteria: text }); setCriteriaDraft(''); await loadProject(); }
    catch (e) { reportAction(e); } finally { endAction(); }
  }
  async function handleSaveGoal(taskId: string) { const text = goalEditText.trim(); if (!text) return; try { const existing = goalInfo; await tasks.context(taskId, { task_goal: { goal: text, success_criteria: existing?.success_criteria || '', investigate: existing?.investigate || [] } }); setShowGoalEdit(false); setGoalInfo(prev => prev ? { ...prev, goal: text } : { goal: text, success_criteria: '', investigate: [], principalContradiction: '' }); } catch (e) { reportAction(e); } }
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
      const projectId = createCtx.mode === 'archive' && createCtx.projectId ? createCtx.projectId : task.project_id;
      const parentId = createCtx.mode === 'archive' ? (createCtx.parentTaskId ?? undefined) : task.id;
      const created = await tasks.create(projectId, newTask.title, newTask.description, undefined, newTask.acceptance_criteria || undefined, parentId, newTask.planTaskId || undefined, reqId, undefined, pickedPositionId || undefined, pickedPositionId ? true : undefined, {
        deadline_at: newTask.deadlineAt || undefined,
        permission_scope: newTask.permissionScope || undefined,
        deliverable_format: newTask.deliverableFormat || undefined,
        model_override: modelChoiceToOverride(newTaskModel) ?? undefined,
      });
      if (createCtx.mode === 'archive') {
        const newId = String((created as { id?: string }).id ?? '');
        setActionMsg(newId ? `已按原题面新建任务 ${newId.slice(0, 8)}（原任务仍为已归档）` : '已按原题面新建任务（原任务仍为已归档）');
        if (actionTimerRef.current !== undefined) window.clearTimeout(actionTimerRef.current);
        actionTimerRef.current = window.setTimeout(() => setActionMsg(''), 8000);
      }
      const createdHint = created as { parentCompleted?: boolean; hint?: string } | undefined;
      if (createdHint?.parentCompleted && createdHint.hint) {
        setActionMsg(createdHint.hint);
        if (actionTimerRef.current !== undefined) window.clearTimeout(actionTimerRef.current);
        actionTimerRef.current = window.setTimeout(() => setActionMsg(''), 8000);
      }
      setShowCreate(false); setNewTask({title:'',description:'',acceptance_criteria:'',planTaskId:'',deadlineAt:'',permissionScope:'',deliverableFormat:''}); setNewTaskModel(AUTO_MODEL_CHOICE); setCreateCtx({ mode: 'child' }); setPickedPositionId(''); loadProject();
    } catch (e) { reportAction(e); } finally { setCreating(false); }
  }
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
  const acceptancePreflightWarn = (() => {
    const p = (ctx as { acceptance_preflight?: { level?: string; reason?: string; phrases?: string[] } }).acceptance_preflight;
    return p?.level === 'warn' ? p : null;
  })();
  const [engineBuildInfo, setEngineBuildInfo] = useState<EngineBuildInfo | null>(null);
  useEffect(() => { engine.buildInfo().then(setEngineBuildInfo).catch(() => setEngineBuildInfo(null)); }, []);
  const runBuild = (ctx as { run_features?: { build?: string } }).run_features?.build ?? '';
  const staleRunBuild = !!(runBuild && engineBuildInfo?.sourceBuild && runBuild !== engineBuildInfo.sourceBuild);
  const denialSummary = (ctx as { tool_denials?: { total?: number; byKind?: Record<string, number> } }).tool_denials || null;
  const stepsLedger = stepsLedgerOf(ctx);
  const liveExecMetrics = liveMetricsOf(liveStatus);
  const execView = deriveExecMetricsView(ctx, liveExecMetrics);
  const estBiasPct = execView.estBiasPct;
  const deferredItems: string[] = Array.isArray((ctx as { verification_deferred_items?: unknown }).verification_deferred_items)
    ? ((ctx as { verification_deferred_items?: unknown }).verification_deferred_items as unknown[]).filter((x): x is string => typeof x === 'string')
    : [];
  const ctxWm = (ctx as unknown as { context_watermark?: { waterPct?: number; approxTokens?: number } }).context_watermark;
  const liveWaterPct = liveStatus && typeof liveStatus.contextWaterPct === 'number' ? Number(liveStatus.contextWaterPct) : (ctxWm?.waterPct ?? null);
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
  const liveBias = execView.estBiasLive ? execView.estBiasPct : null;
  const snapshotActive = statusView.flags.isArchived && !!archivedSnap;
  type CompletionQualityView = {
    score?: number; feedback?: string; via?: string;
    goal_evidence?: 'acceptance_passed' | 'acceptance_passed_with_waivers' | 'acceptance_failed' | 'score_only' | 'none' | 'unjudged';
    premature?: boolean;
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
  const qualityPairText = completionQuality
    ? qualityPairLabel(deriveQualityPair(completionQuality, (ctx as { engine_quality?: { score?: unknown; via?: unknown } }).engine_quality ?? null))
    : null;
  // 未达目标 ⇒ 完成卡（TaskCompletionDigest / TaskCompletionReport）标题切
  //   「收口报告（未达目标）」并转琥珀。口径与 IM/父任务回传同源（`premature` 或 `goal_achieved===false`）。
  const completionNotAchieved = completionQuality
    ? (completionQuality.premature === true || completionQuality.goal_achieved === false)
    : false;
  const COMPLETION_VIA_NOTE: Record<string, string> = {
    finalize_task: '由 finalize_task 工具收口判定 —— 本分是「收口方自评」基线，叠加与 run_close 同尺的四道封顶（低于 60 即置暂停、不标完成）；引擎六维复算另记 context_json.engine_quality，不参与本分',
    run_close: '由引擎收口（run_close）判定 —— 本分经引擎六维评估',
    update_task_status: '由 update_task_status 工具判定（编排用出口，未经 finalize 收口门禁）',
  };
  const completionVia = completionQuality?.via;
  const completionViaNote = completionVia
    ? (COMPLETION_VIA_NOTE[completionVia] ?? COMPLETION_VIA_NOTE[completionVia.split(':')[0]!] ?? '')
    : '';
  const estimateMissingNote = (() => {
    const te = (ctx as { task_estimate?: { basedOn?: unknown; note?: unknown } }).task_estimate;
    return te && Number(te.basedOn) === 0 && typeof te.note === 'string' && te.note ? te.note : null;
  })();
  const milestonesWithoutChildTasks: string[] = (() => {
    const raw = (ctx as { milestones_without_child_tasks?: unknown }).milestones_without_child_tasks;
    return Array.isArray(raw) ? raw.filter((x): x is string => typeof x === 'string') : [];
  })();
  const autoCompletedNoOutput = !!(ctx as { auto_completed_without_output?: unknown }).auto_completed_without_output;
  const childPurpose = typeof (ctx as { purpose?: unknown }).purpose === 'string'
    ? (ctx as { purpose: string }).purpose.trim() : '';
  const childFourCauses = childPurpose
    ? fourCauseOf({
      acceptance_criteria: task?.acceptance_criteria,
      purpose: childPurpose,
      dependsOn: String(task?.depends_on ?? '').split(',').filter(Boolean),
    })
    : [];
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
  const engineDecomposed = (!matchedInfo && ctx?.auto_decomposed === true && familyChildren.length > 0)
    ? { count: familyChildren.length }
    : null;
  const budgetUsage = ctx?.budget_usage_ratio as number | undefined;
  const tokensUsed = ctx?.tokens_used as number | undefined;
  const costUsed = ctx?.cost_used as number | undefined;
  const costMax = ctx?.budget_max_cost as number | undefined;
  const costUsageRatio = ctx?.cost_usage_ratio as number | undefined;
  const costGateActive = ctx?.cost_gate_active as boolean | undefined;
  const costSrc = ctx?.cost_budget_src as 'task' | 'project' | 'none' | undefined;
  const costSrcLabel = costSrc === 'task' ? '（任务级）' : costSrc === 'project' ? '（项目级）' : '';
  const costNoCapKnown = costSrc === 'none' || (costMax != null && costMax <= 0);
  const costGateReason = (ctx?.cost_gate_reason as 'active' | 'no_cap' | 'no_price' | undefined)
    ?? (costGateActive === true ? 'active' : costNoCapKnown ? 'no_cap' : costMax != null && costMax > 0 ? 'no_price' : undefined);
  const costEstimate = ctx?.cost_estimate as { cost?: number; tokens?: number; inputTokens?: number; outputTokens?: number; model?: string; sideTokens?: number } | undefined;
  const preludeUsage = (ctx as { prelude_usage?: { tokens?: number } }).prelude_usage;
  const preludeTokens = preludeUsage && typeof preludeUsage.tokens === 'number' ? preludeUsage.tokens : null;
  const sideTokensCe = costEstimate?.sideTokens;
  const bgReviewUsage = (ctx as { bg_review_usage?: { estTokens?: number } }).bg_review_usage;
  const bgReviewTokens = bgReviewUsage && typeof bgReviewUsage.estTokens === 'number' ? bgReviewUsage.estTokens : null;
  const effectiveBudget = ctx?.budget_max_tokens as number | undefined;
  const archetypeLabel = ctx?.archetype_label as string | undefined;
  const archetypeSource = ctx?.archetype_source as ArchetypeSource | undefined;
  const archetypeSourceLabel = archetypeSource && ARCHETYPE_SOURCE_LABEL[archetypeSource] ? ARCHETYPE_SOURCE_LABEL[archetypeSource] : '';
  const archetypeReason = typeof ctx?.archetype_reason === 'string' ? (ctx.archetype_reason as string) : '';
  const archetypeOverride = ARCHETYPE_OVERRIDE_OPTIONS.some(o => o.value === ctx?.archetype_override)
    ? (ctx.archetype_override as string)
    : '';
  const finalizeChecks = ctx?.finalize_checks as string[] | undefined;
  const outputValidations = ctx?.output_validations as Array<{ file: string; sufficient: boolean; confidence: number; missingAspects?: string[]; suggestion?: string }> | undefined;
  const { acceptanceCheck, acceptanceFromSnapshot, acceptanceVisible, waiverByCriterion, acceptanceWaivedCount, acceptanceFailed } = useAcceptanceView({ ctx, snapshotActive, archivedSnap });
  const awaitStruct = (ctx as { awaiting_input?: { question?: string; options?: string[]; decision_type?: string; recommendation?: string } }).awaiting_input;
  const awaitMarker = (() => {
    const hits = convs.filter(c => c.role === 'system' && (c.content || '').startsWith('[等待用户输入]'));
    return hits.length > 0 ? (hits[hits.length - 1]!.content || '') : '';
  })();
  const awaitingInput = statusView.flags.isPaused && (!!awaitStruct?.question || !!awaitMarker);
  const pauseReasonCode = statusView.flags.isPaused ? recordedPauseReason(task?.context_json) : '';
  const pauseReasonText = pauseReasonLabel(pauseReasonCode);
  const completionOverride = (() => {
    if (!statusView.flags.isCompleted) return null;
    try {
      const o = JSON.parse(task?.context_json || '{}').completion_override as
        { by?: string; reason?: string; previous_acceptance?: { passed_total?: number; criteria_total?: number } } | undefined;
      return o && typeof o === 'object' ? o : null;
    } catch { return null; }
  })();
  const pauseNote = statusView.flags.isPaused ? recordedPauseNote(task?.context_json) : '';
  const stabilizingChanges = (() => {
    if (!statusView.flags.isStabilizing) return 0;
    const changes = (ctx as { status_changes?: Array<{ at?: string }> } | undefined)?.status_changes;
    return Array.isArray(changes) ? changes.length : 0;
  })();
  const awaitQ = awaitStruct?.question
    ? awaitStruct.question
    : (awaitMarker ? awaitMarker.replace(/^\[等待用户输入\]\s*/, '').replace(/\s*\[选项:.*$/, '').trim() : '');
  const rawAwaitOpt = awaitStruct?.options?.length
    ? awaitStruct.options
    : (OPTION_BLOCK_RE.test(awaitMarker) ? parseOptions(awaitMarker) : []);
  const awaitOpt = normalizeOptionItems(expandSingleCombinedOption(rawAwaitOpt));
  const awaitView = buildAwaitingOptionsView(awaitQ, awaitOpt);
  const awaitDisplayQ = awaitView.question;
  const awaitDisplayOpts = awaitView.options;
  const awaitRecommend = String(awaitStruct?.recommendation ?? '').trim();
  const awaitType = awaitStruct?.decision_type || 'ask_user'; const awaitMulti = (ctx as { awaiting_input?: { multiSelect?: boolean } }).awaiting_input?.multiSelect === true;
  const awaitIsApproval = awaitType === 'path_approval' || awaitType === 'privilege_approval' || awaitType === 'overwrite_approval';
  const tctxScore = (ctx as { completion_quality?: { score?: number } | { score?: number } }).completion_quality;
  const acceptanceWaivedPass = completionQuality?.goal_evidence === 'acceptance_passed_with_waivers';
  const lowQuality = statusView.flags.isCompleted && !acceptanceWaivedPass && tctxScore && typeof tctxScore.score === 'number' ? tctxScore.score < 60 : false;
  const hasUnfulfilled = !!(ctx as { deliverable_unfulfilled?: unknown }).deliverable_unfulfilled || lowQuality;
  const showSuggest = statusView.flags.isSettledOutcome && !awaitingInput;
  const suggestText = statusView.flags.isFailed
    ? '执行失败：建议先"恢复(保留对话)"继续；若需从零再来可用"重试(清空重跑)"。'
    : hasUnfulfilled
      ? '存在未达交付（低质/产出未落盘）：建议"重新执行"复核产出，或核对扬弃小结/产出物。'
      : '任务已完成：可"重新执行"复核，或查看本次扬弃小结与产出物。';
  const { thinkingSec, execBadgeView, execLine, liveToolNames, executingNow, displayTokens, hbFresh, liveBudgetRatio, liveBudgetMax, effBudgetTok } = useExecutionView({
    task, execState, liveStatus, nowTick, thinkingSince, lastProgressAt, stuckMs, pendingJobAgeMs, heartbeat, streamingText, tokensUsed, effectiveBudget, ctxForm,
  });
  const budgetWater = budgetWaterOf(execView.tokensUsed, effBudgetTok);
  const curRatio = liveBudgetRatio != null ? liveBudgetRatio : (budgetUsage != null ? Number(budgetUsage) : (effBudgetTok > 0 && displayTokens > 0 ? Math.min(1, displayTokens / effBudgetTok) : null));
  const BAND_OF = (r: number): number => (r >= 0.98 ? 5 : r >= 0.95 ? 4 : r >= 0.75 ? 3 : r >= 0.60 ? 2 : 1);
  const curBand = curRatio == null ? 0 : BAND_OF(curRatio);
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

  const taskNameOf = (id?: string | null): string => {
    if (!id) return '';
    return taskList.find((t) => t.id === id)?.title || `${id.slice(0, 8)}...`;
  };
  const depIds = String(task?.depends_on || '').split(',').map((s) => s.trim()).filter(Boolean);
  const depInfo = depBlockInfo(
    depIds,
    (id) => taskList.find((t) => t.id === id)?.status,
    (id) => taskNameOf(id),
    (id) => taskList.find((t) => t.id === id)?.context_digest,
  );
  const pausedDep = depIds.find((id) => presentTaskStatus(taskList.find((t) => t.id === id)?.status).flags.isPaused);
  const deadDepIds = depIds.filter((id) => {
    const df2 = presentTaskStatus(taskList.find((t) => t.id === id)?.status).flags;
    return df2.isFailed || df2.isArchived;
  });
  const runningChildrenCount = familyChildren.filter((c) => presentTaskStatus(c.status).flags.isRunningNow).length;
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
    pendingLessonCount: lessonsOk ? lessonsOk.count : null,
  });
  function handleTaskNextAction(aid: NextActionId): void {
    if (!task) return;
    if (aid === 'review_lesson') {
      document.getElementById('task-lesson-card')?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      return;
    }
    const route = resolveNextActionRoute(aid, task.status);
    if (route === 'reply') setShowReply(true);
    else if (route === 'start') void handleStatus(task.id, 'running');
    else if (route === 'resume') void handleResume(task.id);
  }
  function handleCoreAction(action: CoreAction): void {
    if (!task) return;
    switch (action) {
      case 'resume': void handleResume(task.id); break;
      case 'adjustBudget': jumpToStage('stage-budget'); break;
      case 'openMilestones': jumpToStage('stage-milestones'); break;
      case 'openDeliverables': jumpToStage('stage-artifacts'); break;
    }
  }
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
  const atts = parseAttachmentOutcomeViews((ctx as { attachments_outcomes?: unknown }).attachments_outcomes);
  const policyResume = pauseReasonCode === 'policy_paused' ? policyResumeView(tokensUsed, Number(settings['policy.budget_tokens']) || 3_000_000) : null;
  const firstScreenTerminal = statusView.flags.isCompleted || statusView.flags.isArchived || statusView.flags.isFailed;
  // zx_20261221_2 B9 热修（用户 13:44 报错）：task 为 null 时（首载/任务不存在/切路由）本 hook 早于壳的
  //   `if (!selectedTask)` 守卫求值；此处曾 `task!.created_at` / `task!.title` 直接解引用 ⇒ TypeError。
  //   一律以 `task ? … : null/0` 守卫，不在空任务时构造首屏投影。
  const firstScreenElapsedMs = task ? elapsedMsBetweenDbTimes(execStartedAt ?? task.created_at, firstScreenTerminal ? task.updated_at : null, Date.now()) : 0;
  const modelDowngrade = modelDowngradeView(modelSelection);
  const firstScreen = task ? decideFirstScreen({ title: task.title, status: task.status, execState: execState?.state ?? null, nextAction: taskNextAction, pauseReason: pauseReasonCode || null, acceptance: { verified: acceptanceCheck?.verified ?? null, reason: acceptanceCheck?.reason ?? null, criteriaTotal: acceptanceCheck?.criteria_total ?? null }, children: { running: runningChildrenCount, total: familyChildren.length }, progressText: stepInfo || null, spend: { elapsedMs: firstScreenElapsedMs, tokens: typeof displayTokens === 'number' && displayTokens > 0 ? displayTokens : null }, yield: { deliverables: typeof delivTotal === 'number' ? delivTotal : null, filesChanged: null } }) : null;
  const execChipText = selfRemote.nodeId ? '远端执行' : execState?.state ? '本机执行' : '执行：未采集';
  const ledgerChipText = !!stepsLedger || (typeof displayTokens === 'number' && displayTokens > 0) ? '账：真实累计' : '账：未采集';
  const taskHeadline = task && firstScreen ? buildTaskHeadlineView({ status: task.status, firstScreen, nextAction: taskNextAction, goalInfo, depInfo, effBudgetTok, taskEstimate, liveStatus, stepsLedger, familyChildren, injectionSummary, curRatio, pauseReasonCode, pauseNote, awaitingInput, autoResume: task.autoResume, completionQuality, completionEngine: (ctx as { engine_quality?: { score?: unknown; via?: unknown } }).engine_quality ?? null, delivs, failureReason: (ctx as { failure_reason?: unknown }).failure_reason, modelText: modelChipText(modelSelection) ?? undefined, modelTitle: modelChipTitle(modelSelection) ?? undefined, efficiency: (ctx as { completion_efficiency?: { stepsUsed?: number | null; ratio?: number | null; waste?: { wastedSteps?: number; denied?: number; tool_error?: number; build_failed?: number; repeat_call?: number } | null } | null }).completion_efficiency ?? null, archiveReason: statusView.flags.isArchived ? (archiveReason || '未填写理由') : null, conclusion: statusView.flags.isCompleted && typeof completionQuality?.feedback === 'string' ? completionQuality.feedback.trim() || null : null }) : null;
  const coreInfoFacts: CoreInfoFacts = {
    nextStep: taskNextAction.action?.label || statusView.nextAction || undefined,
    model: modelChipText(modelSelection) ?? undefined,
    steps: stepsLedger?.used != null ? `本轮 ${stepsLedger.used} 步` : undefined,
    budgetWater: typeof curRatio === 'number' ? `已用 ${Math.round(curRatio * 100)}%` : undefined,
    pauseReason: pauseReasonText || pauseNote || undefined,
    needYou: firstScreen?.needYou.text || undefined,
    failureReason: typeof (ctx as { failure_reason?: unknown }).failure_reason === 'string' ? String((ctx as { failure_reason?: unknown }).failure_reason).trim() || undefined : undefined,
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
  const stageProcessOpen = statusView.flags.isRunningNow;
  const stageEvidenceOpen = statusView.flags.isCompleted || statusView.flags.isArchived || (statusView.flags.isPaused && !!acceptanceCheck && (acceptanceCheck.verified === false ? ((acceptanceCheck.failed ?? []).length > 0 || (acceptanceCheck.criteria_total ?? 0) > 0) : acceptanceFailed));
  const requirementCard = (ctx as unknown as { requirement_card?: string }).requirement_card;
  /** 产出物类型是否可走内容预览（纯函数 `isPreviewType` 来自 main/core 纯模块；经本 hook 转出，壳不直接引 main/core）。 */

  return {
    // 路由与顶层
    id, navigate, settings, drawerOn, showAccD, linkOnZ, openDeliv, collapseMode, setCollapseMode,
    // 任务实体
    task, setTask, loading, error, statusView, projectName, projRhythm, projBudgetRef, taskList, selectedId,
    modelSelection, modelRefresh, archivedSnap, archiveReason, archivedAt,
    // 列表与分页
    convs, delivs, convTotal, delivTotal, convExhausted, delivExhausted, convMoreBusy, delivMoreBusy,
    claimedArtifacts, artifactsNote, backfillBusy, retiredCount,
    contextLedger, contextLedgerError, injectionSummary, roiBudget, contextCompress,
    // 派单与协同
    dispatchView, dispatchDecision, dispatchKnowledge, dispatchKnowledgeFrom, dispatchPreview,
    selfRemoteProgress, selfRemotePulled, selfRemote, remoteNameOf,
    // 执行态
    execState, execStartedAt, lastProgressAt, stuckMs, pendingJobAgeMs, childrenAfterCompletion,
    positionView, positionSource, positionStep,
    // 岗位经验
    pendingLessons, lessonsOk, lessonsErr, lessonBusy, lessonNotice,
    posOptions, suggestedPositions, pickedPositionId, setPickedPositionId, posSaving, positionSuggestionApi,
    // 建单
    showCreate, setShowCreate, createCtx, setCreateCtx, newTask, setNewTask, newTaskModel, setNewTaskModel, createSuggestions,
    criteriaDraft, setCriteriaDraft, suggestedCriteria, creating,
    // 运行参数与事件
    stepInfo, events, showContext, setShowContext, ctxForm, setCtxForm, similarTasks,
    showReply, setShowReply, replyText, setReplyText, awaitPicked, setAwaitPicked,
    waiveTarget, setWaiveTarget, waiveReason, setWaiveReason, bannerReply, setBannerReply,
    submitting, actionCooldown, actionLocked,
    showInject, setShowInject, injectText, setInjectText,
    showActionMenu, setShowActionMenu, showEvidence, setShowEvidence,
    collapsedChildren, toggleChildCollapse,
    fileStream, fileTotal, stepStream, liveStatus, heartbeat, memoryInjection, signalStream, liveWaste,
    familyChildren, openRemote, setOpenRemote, nodeNames, childProg,
    ownMs, goalInfo,
    delivPreview, setDelivPreview, delivPreviewFull, setDelivPreviewFull, closeDelivPreview, isPreviewType,
    retrospective, taskEstimate, showGoalEdit, setShowGoalEdit, goalEditText, setGoalEditText,
    thinkingSince, nowTick, streamingText, streamingReasoning, streamingTool,
    showThinking, setShowThinking, showConvs, setShowConvs, showEvents, setShowEvents,
    runtimeEvidence, showRunEvidence, setShowRunEvidence,
    digest, familyDigest, archivePrompt, setArchivePrompt,
    actionMsg, setActionMsg, budgetFlash,
    depPickerOpen, setDepPickerOpen, depPickId, setDepPickId, depSaving, saveDeps,
    planMilestones, projPlans, rescanBusy, rescanMsg, createMsg, createMsgTone, schemeDocStale,
    rescanPlanMilestones, reloadPlanMilestones, setMilestone, bindLanding, linkPlan, createImplTask, startAllImplTasks, batchBusy, batchProgress,
    acceptanceCheck, acceptanceFromSnapshot, acceptanceVisible, waiverByCriterion, acceptanceWaivedCount, acceptanceFailed,
    thinkingSec, execBadgeView, execLine, liveToolNames, executingNow, displayTokens, hbFresh, liveBudgetRatio, liveBudgetMax, effBudgetTok,
    // 派生
    ctx, acceptancePreflightWarn, engineBuildInfo, runBuild, staleRunBuild, denialSummary, stepsLedger,
    liveExecMetrics, execView, estBiasPct, deferredItems, ctxWm, liveWaterPct, tokenBreakdown, liveBias,
    completionQuality, qualityPairText, completionNotAchieved, completionVia, completionViaNote,
    estimateMissingNote, milestonesWithoutChildTasks, autoCompletedNoOutput, childPurpose, childFourCauses, matchedInfo, engineDecomposed,
    budgetUsage, tokensUsed, costUsed, costMax, costUsageRatio, costGateActive, costSrc, costSrcLabel, costNoCapKnown, costGateReason, costEstimate,
    preludeTokens, sideTokensCe, bgReviewTokens, effectiveBudget, archetypeLabel, archetypeSource, archetypeSourceLabel, archetypeReason, archetypeOverride,
    finalizeChecks, outputValidations,
    awaitStruct, awaitingInput, awaitQ, awaitDisplayQ, awaitDisplayOpts, awaitRecommend, awaitType, awaitMulti, awaitIsApproval,
    lowQuality, hasUnfulfilled, showSuggest, suggestText, stabilizingChanges,
    pauseReasonCode, pauseReasonText, pauseNote, completionOverride,
    budgetWater, curRatio, curBand, costBand,
    taskNameOf, depIds, depInfo, pausedDep, deadDepIds, runningChildrenCount, taskNextAction,
    actionLayout, familyTree, familyRows, famProgress, depCandidates,
    policyResume, modelDowngrade, firstScreen, execChipText, ledgerChipText, taskHeadline, coreInfoFacts,
    stageProcessOpen, stageEvidenceOpen, posInjected, atts, requirementCard,
    // 动作
    loadProject, refreshDeliverablesLight, selectTask, loadMoreConvs, loadMoreDelivs, copyTaskId,
    refreshChildren, childResume, childStatus, childArchive, confirmArchivePrompt,
    handleStatus, handleArchive, handleRetry, handleReleaseAndRequeue, submitPauseOp, handleResume, handleReply,
    handleWaiveAcceptance, handleRejudge, handleResumeWithNote, handleDecision, handleDownweightMemory,
    handleDeleteMemory, handleInterrupt, handleInject, handleInjectDirect, handleSaveCriteria, handleSaveGoal,
    handleBackfillArtifacts, handleDelete, handleAttachFiles, handleCreate, handleArchiveDraft, handleSaveContext,
    handleArchetypeOverride, handlePreviewDeliv, handleTaskNextAction, handleCoreAction, runTaskAction,
    savePosition, decideTaskLesson, syncFamilyMilestones, adoptCreateCriteria,
    // 常量（区块复用）
    PRIORITY_LABEL, AWAIT_TYPE_LABEL, ATT_TONE, ARCHETYPE_OVERRIDE_OPTIONS, POSITION_INJECT_KIND_LABEL,
    ACCEPTANCE_SOURCE_LABEL, TASK_POSITION_SOURCE_LABEL, PIN_SOURCE_LABEL, digestLineText,
  };
}

export type TaskDetailState = ReturnType<typeof useTaskDetailState>;