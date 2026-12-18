import { useState, useEffect, useRef } from 'react';
import { useNavigate } from 'react-router-dom';
import { confirmDialog } from '../lib/dialog';
import { projects, tasks as tasksApi, nodes, invoke, newClientRequestId, positions as positionsApi, packs as packsApi, schedules as schedulesApi, type Position, type ScheduleView } from '../lib/ipc';
// zx_20261112_1 B2「任」: 岗位建议打分只引 main 侧纯函数（零 LLM、确定性），不手抄第二份算法。
import { scorePositionsForTask } from '../../../src/main/core/positions.js';
import { useSettings } from '../lib/settingsStore';
import { Plus, Play, Pause, RotateCcw, RefreshCw, Filter, Edit, LayoutList, Columns, ChevronRight, ChevronDown, Check, Trash2, AlertTriangle } from 'lucide-react';
// zx_20260910_3 M3(G3): 布尔 setting 判据**两侧共用同一文件**——渲染层不再自带第二份写法
import { boolSetting } from '../../../src/main/core/settings-bool.js';
// zx_20261204_9 S8「界」：建单表单预填抽成共用 hook（词表仍只在 core/task-scope.ts 一处）。
import { useScopePrefill } from '../hooks/useScopePrefill';
// zx_20261208_2 S2：编辑弹窗判断「作用域模式是否真变」与 core 同一把尺。
import { parseTaskScope } from '../../../src/main/core/task-scope.js';
// zx_20260913 M3-5: 前置阻塞态判据唯一真源（与详情页同尺——renderer 是词表第二落点，不另抄一份）
import { depBlockInfo } from '../../../src/main/core/dep-graph.js';
// 库内时间（UTC 且不带 Z）→ 本地展示 / Date：与产出物各页同一份换算
import { formatDbTime, parseDbTime } from '../lib/deliverable-view';
// zx_20260930 M4-4: 任务状态词表**唯一真源**（此前本文件手抄一份，缺 investigating）
// zx_20261107_1 B9: 状态章色调同源（此前本页 8 键、详情页 12 键，同态两色）
import { TASK_STATUS_LABEL, PROJECT_STATUS_LABEL, statusText, taskStatusPill } from '../lib/status-view';
import { formatTokens } from '../lib/format';
// M4「四个账说清」：来路人话与详情页同引一份
import { taskSourceLabel } from '../lib/task-source';
// M4：账徽标与「自评」小字的判据唯一真源（纯函数，受控回归直接喂标本）
import { accountBadgeTask as accountBadge, awaitingAgeOf, isAwaitingReplyTask as isAwaitingReply, isSelfAssessedQuality } from '../lib/task-badges';
// zx_20261106_3 B5「见」: 「在节点 X 上运行」的判据与措辞一处（与 main 侧远端键名同源）。
import { remoteRunBadgeOf } from '../lib/node-view';
// zx_20261121_3 M5：页头 / 主按钮 / 三态收进共用原语（呈现层，判据与请求原样）
import { PageHeader, Button, EmptyState, ErrorState, Skeleton } from '../components/ui';
import { ScheduleKindFields, TaskPrioritySelect } from '../components/schedule/ScheduleFields';
// zx_20261217_2 S6「建任务模型推荐」：默认「自动（推荐：top1）」+ top-3 候选 + 「其他…（全目录）」，推荐算法只在 core 一处。
import { ModelRecommendField } from '../components/task/ModelRecommendField';
import { AUTO_MODEL_CHOICE, modelChoiceToOverride } from '../../../src/main/core/model-recommend.js';
import { browserTimezone, isoToLocalDateTimeInput, priorityLabel, timezoneLabel } from '../lib/schedule-form';

// zx_20260908 M2(B2a): task:list 派生列——已完成任务成果摘要(deliverable_count/primary_count/acc p-t)
interface Task { id: string; project_id: string; title: string; description?: string; status: string; priority: number; source: string; parent_task_id?: string; depends_on?: string; acceptance_criteria?: string; schedule_id?: string | null; /* zx_20261208_2 S2: 任务级权限边界（建单后此前不可见/不可改） */ permission_scope?: string | null; /* zx_20261028_2 M2: 列表不再带整份 ctx，只带摘录键 */ context_digest?: string; created_at: string; updated_at: string; deliverable_count?: number; primary_count?: number; acc_total?: number | null; acc_passed?: number | null; /* zx_20261112_1 B2: 指派岗位名（读时 JOIN 现取，空=未指派） */ position_name?: string; position_id?: string; }

/** zx_20261205_2 D1：题面 `- ` bullet 数 / 验收条数——只提示，不阻断。 */
const countReqBullets = (text: string): number => (String(text ?? '').match(/^\s*[-*•]\s+/gm) ?? []).length;
const acceptanceCount = (text: string): number => {
  const t = String(text ?? '').trim();
  return t ? (countReqBullets(t) || 1) : 0;
};
interface Project { id: string; name: string; status: string; }


function isStuck(t: Task): boolean { if (!['executing','running','preparing'].includes(t.status)) return false; const d = parseDbTime(t.updated_at); if (!d) return false; return Date.now()-d.getTime()>30*60*1000; }
function getDynamicPriority(t: Task): number|null { const d = getCtx(t).dynamic_priority as number | undefined; return d ?? null; }
function getCtx(t: Task): Record<string, unknown> { try { return JSON.parse(t.context_digest||'{}'); } catch { return {}; } }
function getQualityScore(t: Task): number|null { const q = getCtx(t).completion_quality as { score?: number } | undefined; return q?.score ?? null; }
function getTokensUsed(t: Task): number|null { return (getCtx(t).tokens_used as number) ?? null; }
function getBudgetMax(t: Task): number|null { return (getCtx(t).budget_max_tokens as number) ?? null; }
// C1 (2026-09-03_1): 策略来源 + 卡住/动态优先级解释
const STRATEGY_SOURCE_LABEL: Record<string, string> = { learned: '已学习', natural: '自然选择', default: '默认' };
function getStrategySource(t: Task): string|null { const s = getCtx(t).strategy_source as string|undefined; return s && ['learned','natural','default'].includes(s) ? s : null; }
function getBottleneckExplain(t: Task): string|null {
  const b = getCtx(t).bottleneck_score as { blocking_count?: number; resource_criticality?: number; time_sensitivity?: number; is_principal_contradiction?: boolean } | undefined;
  const dp = getDynamicPriority(t);
  if (!b && dp == null) return null;
  const parts: string[] = [];
  if (b) { parts.push(`阻塞 ${b.blocking_count ?? 0}`); if (b.resource_criticality != null) parts.push(`资源 ${Number(b.resource_criticality).toFixed(2)}`); if (b.time_sensitivity != null) parts.push(`时间敏感 ${Number(b.time_sensitivity).toFixed(2)}`); if (b.is_principal_contradiction) parts.push('主要矛盾'); }
  if (dp != null) parts.push(`动态优先级 ${dp}`);
  return parts.join(' · ');
}

/** zx_20261216_3：一次性时间已改用中文年月日时分下拉（OnceDateTimePicker / isoToLocalDateTimeInput）。 */

const PAGE_STATE_KEY = 'wa_tasks_page_state';
// zx_20261018_3 D8: 折叠集合按项目分开存；没有记录的项目在渲染前用这一个共享空集兜底。
const EMPTY_COLLAPSED: Set<string> = new Set();
function loadPageState(): { pid: string; filter: 'all'|'active'|'completed' } {
  try { const s = localStorage.getItem(PAGE_STATE_KEY); if (s) { const p = JSON.parse(s); if (p && typeof p.pid === 'string') return { pid: p.pid, filter: ['all','active','completed'].includes(p.filter) ? p.filter : 'active' }; } } catch {}
  return { pid: '', filter: 'active' };
}

export default function TasksPage() {
  const navigate = useNavigate();
  // zx_20260908 M2(B2a): 任务列表成果摘要开关（deliverable.task_achievement_summary）
  const settings = useSettings();
  const summaryOn = boolSetting(settings['deliverable.task_achievement_summary']);  // zx_20260909_1 M4(Z1 为之于未有): plan.link_at_create=false 隐藏新建表单"关联方案"下拉(仅留详情页事后关联)
  const linkOn = boolSetting(settings['plan.link_at_create']);
  const [projList, setProjList] = useState<Project[]>([]);
  const [selectedPid, setSelectedPid] = useState(() => loadPageState().pid);
  const [allTasks, setAllTasks] = useState<Task[]>([]);
  // zx_20261203_5 S8「闪」：后台刷新只在**首次无行**时显示骨架；已有行时静默刷新，
  //   避免执行中的 step/status 事件把列表在“骨架 ↔ 行”之间反复闪。
  const allTasksRef = useRef<Task[]>([]);
  // zx_20261018_3 批五「显」: 列表真分页——`tasksTotal` 是服务端全量口径，界面对照"已加载 K / 共 M"。
  const [tasksTotal, setTasksTotal] = useState(0);
  const PAGE_LIMIT = 100;
  // 建单对话框的父任务候选：打开时按页取全本项目任务（弹窗按需取，不让列表页常驻载全量）。
  const [parentCandidates, setParentCandidates] = useState<Task[]>([]);
  const [filter, setFilter] = useState<'all'|'active'|'completed'|'await'>(() => loadPageState().filter);
  const [view, setView] = useState<'list'|'kanban'>('list');
  const [sortBy, setSortBy] = useState<'priority'|'title'|'status'|'date'>('date'); // zx_20260904_6 D7: 默认按时间降序(最近创建在上)
  const [sortAsc, setSortAsc] = useState(false);
  // zx_20261018_3 D8（组5 实机照出）: 折叠状态此前是**全局**一份 + 全局 userCollapsedRef——
  //   在怡寿里手动折叠过之后切到 A股，默认折叠因"用户已手动操作"而不再重算 ⇒ A股全部展开。
  //   现按项目各存一份；手动操作只标记当前项目。
  const [collapsedByPid, setCollapsedByPid] = useState<Record<string, Set<string>>>({});
  const collapsed = (selectedPid && collapsedByPid[selectedPid]) || EMPTY_COLLAPSED;
  const [loading, setLoading] = useState(true);
  // zx_20261121_3 M5：首读失败的因由——`catch` 仍保留上次读到的好行，但**不把读不到显示成空列表**。
  const [loadErr, setLoadErr] = useState<string | null>(null);
  const [showCreate, setShowCreate] = useState(false);
  // zx_20261013_1 批二(K7): attachmentPaths——建任务时一并挂的本地件（绝对路径，main 侧落盘+写 context_json）。
  const [newTask, setNewTask] = useState({ title:'', description:'', priority:0, acceptance_criteria:'', parentTaskId:'', planTaskId:'', attachmentPaths:[] as string[], positionId:'', deadlineAt:'', permissionScope:'', deliverableFormat:'' });
  // zx_20261217_2 S6：新建任务的模型选择——默认「自动」（不写覆盖）；选候选 ⇒ 建单时交 `task:create` 的 `model_override`（S5 任务级覆盖）。
  const [newTaskModel, setNewTaskModel] = useState<string>(AUTO_MODEL_CHOICE);
  // zx_20261215_5：新建任务弹窗「定时执行」——勾选后把当前任务保存为通用定时计划（不立即建任务），
  //   到点由统一调度引擎落成普通任务；一次性（once）/ 每 N 分钟 / cron 五段三选一。
  const [schedEnabled, setSchedEnabled] = useState(false);
  const [schedKind, setSchedKind] = useState<'once'|'interval'|'cron'>('once');
  const [schedRunAt, setSchedRunAt] = useState('');
  const [schedCron, setSchedCron] = useState('0 9 * * *');
  const [schedIntervalMin, setSchedIntervalMin] = useState('60');
  const [schedTimezone, setSchedTimezone] = useState(() => browserTimezone());
  const resetScheduleForm = () => { setSchedEnabled(false); setSchedKind('once'); setSchedRunAt(''); setSchedCron('0 9 * * *'); setSchedIntervalMin('60'); setSchedTimezone(browserTimezone()); };
  // zx_20261216_2 B2（M-29/M-31）：本项目通用定时计划——任务管理页直接可见、可跳转调整、可看最近促发任务。
  const [projectSchedules, setProjectSchedules] = useState<ScheduleView[]>([]);
  const [schedListErr, setSchedListErr] = useState('');
  // zx_20261204_9 S8「界」：与详情页共用同一份预填 hook。
  useScopePrefill(showCreate, newTask, setNewTask);
  // zx_20261112_1 B2「任」: 建单弹窗岗位候选（只列本项目已启用岗位；建议只提示，不自动选）。
  const [positionOptions, setPositionOptions] = useState<Position[]>([]);
  // zx_20261115_3 M4「传」：项目默认岗位（恰好一个启用岗位时才有）——服务端同一派生，界面只预选。
  const [defaultPositionId, setDefaultPositionId] = useState('');
  // 用户**显式**做过岗位选择（含选「不指派」）后，默认不再覆盖它。
  const positionTouchedRef = useRef(false);
  useEffect(() => {
    if (!showCreate || !selectedPid) { setPositionOptions([]); setDefaultPositionId(''); return; }
    let cancelled = false;
    positionsApi.forProject(selectedPid)
      .then((r) => {
        if (cancelled) return;
        setPositionOptions(Array.isArray(r.positions) ? r.positions : []);
        const def = typeof r.defaultId === 'string' ? r.defaultId : '';
        setDefaultPositionId(def);
        // 未显式选过 ⇒ 预选默认；已选过（包括「不指派」）⇒ 不动。
        if (def && !positionTouchedRef.current) setNewTask((prev) => (prev.positionId ? prev : { ...prev, positionId: def }));
      })
      .catch(() => { if (!cancelled) { setPositionOptions([]); setDefaultPositionId(''); } });
    return () => { cancelled = true; };
  }, [showCreate, selectedPid]);
  // zx_20261115_3 M5「传」：按题面命中的候选领域包建议（只读；0 命中不推；启用仍由人点、仍走 Pro 闸）。
  const [packSuggestions, setPackSuggestions] = useState<Array<{ id: string; name: string; hits: string[] }>>([]);
  const [packsBusy, setPacksBusy] = useState(false);
  useEffect(() => {
    if (!showCreate || !selectedPid) { setPackSuggestions([]); return; }
    const text = `${newTask.title} ${newTask.description}`.trim();
    if (text.length < 8) { setPackSuggestions([]); return; }
    let cancelled = false;
    const timer = window.setTimeout(() => {
      packsApi.suggestForTask(selectedPid, text, 2)
        .then((r) => { if (!cancelled) setPackSuggestions(Array.isArray(r?.packs) ? r.packs : []); })
        .catch(() => { if (!cancelled) setPackSuggestions([]); });
    }, 500);
    return () => { cancelled = true; window.clearTimeout(timer); };
  }, [showCreate, selectedPid, newTask.title, newTask.description]);
  async function applySuggestedPack(packId: string): Promise<void> {
    if (!selectedPid || packsBusy) return;
    setPacksBusy(true);
    try {
      const name = packSuggestions.find((p) => p.id === packId)?.name || '领域包';
      const r = await packsApi.apply(selectedPid, packId);
      setPackSuggestions((prev) => prev.filter((p) => p.id !== packId));
      showToast(r?.already ? `「${name}」已在本项目启用` : `已启用「${name}」——该任务的上下文会带上它`, 'success');
    } catch (e) { showToast(`启用领域包失败：${failMsg(e)}`, 'error'); }
    setPacksBusy(false);
  }
  async function dismissSuggestedPack(packId: string): Promise<void> {
    setPackSuggestions((prev) => prev.filter((p) => p.id !== packId));
    try { await packsApi.dismiss(packId); } catch { /* 忽略失败不影响本表单；下次建议会再出现 */ }
  }
  // zx_20260914 M0.6: 在途标志（体验层，挡"已在创建中"）+ 本次表单会话的幂等键（判据层的输入，见 lib/ipc.ts）。
  const [creating, setCreating] = useState(false);
  const createReqIdRef = useRef('');
  // zx_20260909_1 M4(Z1): 新建即选"关联方案(规划)"候选(plan:projectPlans 同项目方案任务)
  const [createPlans, setCreatePlans] = useState<Array<{ id: string; title: string; status: string; milestoneCount: number }>>([]);
  // zx_20261105_1 M7: 判据候选（只提示）——标题/描述变化时防抖取；点「采用」才写入验收标准。
  const [criteriaSuggestions, setCriteriaSuggestions] = useState<string[]>([]);
  useEffect(() => {
    if (!showCreate) { setCriteriaSuggestions([]); return; }
    const timer = window.setTimeout(() => {
      tasksApi.suggestCriteria(newTask.title, newTask.description)
        .then((rows) => setCriteriaSuggestions(Array.isArray(rows) ? rows : []))
        .catch(() => setCriteriaSuggestions([]));
    }, 300);
    return () => window.clearTimeout(timer);
  }, [showCreate, newTask.title, newTask.description]);
  useEffect(() => {
    if (!showCreate || !selectedPid) return;
    let cancelled = false;
    invoke<{ plans: Array<{ id: string; title: string; status: string; milestoneCount: number }> }>('plan:projectPlans', { projectId: selectedPid })
      .then((r) => { if (!cancelled && r) setCreatePlans(Array.isArray(r.plans) ? r.plans : []); }).catch(() => { setCreatePlans([]); });
    // zx_20261018_3 批五「显」: 父任务候选须是**全项目**（列表页只载第一页）——弹窗打开时按页取全；
    //   取不动则退回已加载页，不假装"没有别的父任务"。
    tasksApi.listAll(selectedPid)
      .then((rows) => { if (!cancelled) setParentCandidates(rows as unknown as Task[]); })
      .catch(() => { if (!cancelled) setParentCandidates([]); });
    return () => { cancelled = true; };
  }, [showCreate, selectedPid]);
  // zx_20260914 M0.6: 一次表单会话 = 一次用户意图 ⇒ 打开面板时生成一个键，会话内所有提交共用它。
  useEffect(() => { if (showCreate) createReqIdRef.current = newClientRequestId(); }, [showCreate]);
  const [showEdit, setShowEdit] = useState(false);
  const [editing, setEditing] = useState<Task | null>(null);
  const [editForm, setEditForm] = useState({ title:'', description:'', priority:0, acceptance_criteria:'', positionId:'', permissionScope:'' });
  // zx_20261215_5：编辑任务弹窗的定时计划调整（关联 generic 计划可改/取消；无计划可新增；项目/例行计划只读提示）。
  const [editSchedEnabled, setEditSchedEnabled] = useState(false);
  const [editSchedKind, setEditSchedKind] = useState<'once'|'interval'|'cron'>('once');
  const [editSchedRunAt, setEditSchedRunAt] = useState('');
  const [editSchedCron, setEditSchedCron] = useState('0 9 * * *');
  const [editSchedIntervalMin, setEditSchedIntervalMin] = useState('60');
  const [editSchedTimezone, setEditSchedTimezone] = useState(() => browserTimezone());
  const [editLinkedSchedule, setEditLinkedSchedule] = useState<ScheduleView | null>(null);
  const [editLinkedWasActive, setEditLinkedWasActive] = useState(false);
  const [editLinkedOther, setEditLinkedOther] = useState('');
  const [editSchedLoading, setEditSchedLoading] = useState(false);
  // 模板任务
  const [templates, setTemplates] = useState<Array<Record<string, unknown>>>([]);
  // D4: 列表实时执行进度（task.step_finished 轻量更新，免整表刷新）
  const [progressMap, setProgressMap] = useState<Record<string, { step: number; tokens: number; toolCalls: string }>>({});
  // zx_20261106_3 B5「见」: 节点名解析表（一次取台账；取不到回落 nodeId 前 8 位，不伪造节点名）。
  const [nodeNames, setNodeNames] = useState<Record<string, string>>({});
  useEffect(() => {
    nodes.list().then((r) => {
      const m: Record<string, string> = {};
      for (const n of r.nodes) m[n.node_id] = n.name || '';
      setNodeNames(m);
    }).catch(() => { /* 取不到就回落 nodeId 前缀，不影响列表主流程 */ });
  }, []);
  // 行内动作的「在途」与结果反馈：此前请求失败被 `catch {}` 静默吞掉——用户点了没反应也不知为何。
  // 反馈形状与产出物页同尺（3s 自动消失、成功绿/失败红）；在途期间该行动作不可再点（防重复提交）。
  const [acting, setActing] = useState<string | null>(null);
  const [toast, setToast] = useState<{ msg: string; type: 'success' | 'error' | 'info' } | null>(null);
  const showToast = (msg: string, type: 'success' | 'error' | 'info') => { setToast({ msg, type }); setTimeout(() => setToast(null), 3000); };
  const failMsg = (e: unknown) => (e as Error)?.message || '未知原因';

  useEffect(() => { loadProjects(); loadTemplates(); }, []);
  useEffect(() => { if(selectedPid) loadTasks(); }, [selectedPid]);
  useEffect(() => { if (selectedPid) void loadSchedules(); else { setProjectSchedules([]); setSchedListErr(''); } }, [selectedPid]);
  // 持久化选中项目 + 任务类别，返回任务管理时恢复（避免重置为默认）
  useEffect(() => { try { localStorage.setItem(PAGE_STATE_KEY, JSON.stringify({ pid: selectedPid, filter })); } catch {} }, [selectedPid, filter]);
  // Phase A (2026-08-28 zx_5): 任务列表实时状态——订阅任务状态事件，防抖刷新列表（事上磨练：列表实时）
  // D4 (2026-09-01): 补 task.step_finished/task.memory_injected——step 事件轻量更新进度（免整表刷新），防抖同步
  useEffect(() => {
    if (!window.electronAPI?.onTaskEvent) return;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const unsubscribe = window.electronAPI.onTaskEvent((event) => {
      if (event.projectId && event.projectId !== selectedPid) return;
      // 逐步执行事件：轻量更新该任务进度（第X步/token/工具），较长时间防抖整表同步避免卡顿
      if (event.type === 'task.step_finished' && event.taskId) {
        // 轻量更新进度即可；step 事件不再整表重拉（真标本：执行中每 ~1s 一次，会反复闪）。
        setProgressMap(prev => ({ ...prev, [event.taskId as string]: { step: Number(event.step) || 0, tokens: Number(event.totalTokens) || 0, toolCalls: String(event.toolCalls || '') } }));
        return;
      }
      // 记忆注入：低频事件，短防抖刷新（列表可显示注入状态）
      if (event.type === 'task.memory_injected') {
        if (timer) clearTimeout(timer);
        timer = setTimeout(() => { loadTasks(); }, 300);
        return;
      }
      // 状态变化：任务退出执行 → 清空其进度缓存
      if (event.type === 'task.status_changed' && event.taskId) {
        const ns = String(event.newStatus || event.new_status || '');
        if (ns !== 'executing' && ns !== 'running') {
          setProgressMap(prev => { if (!prev[event.taskId as string]) return prev; const next = { ...prev }; delete next[event.taskId as string]; return next; });
        }
      }
      // zx_20260906_1 4a: 待审批/待回复实时——awaiting_input(门禁/ask_user 暂停)也触发列表刷新，消除"伪滞留"(DB 已 paused 但列表此前停在 executing)
      if (event.type === 'task.awaiting_input') {
        if (timer) clearTimeout(timer);
        timer = setTimeout(() => { loadTasks(); }, 300);
        return;
      }
      // zx_20261106_3 B5「见」: 远端协同事件——改派 / 派出 / 收口都改变「这单在哪台机器上」，
      //   列表须即时跟（不靠手动刷新）。事件无 projectId 的（node.request_*）由上方的宽松闸放行。
      if (event.type === 'task.remote_redispatched' || event.type === 'node.request_dispatched'
        || event.type === 'node.request_result' || event.type === 'node.request_received') {
        if (timer) clearTimeout(timer);
        timer = setTimeout(() => { loadTasks(); }, 300);
        return;
      }
      if (event.type !== 'task.status_changed' && event.type !== 'task.completed' && event.type !== 'task.failed') return;
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => { loadTasks(); }, 300);
    });
    return () => { if (timer) clearTimeout(timer); unsubscribe(); };
  }, [selectedPid]);

  async function loadProjects() { try { const d=await projects.list() as unknown as Project[]; setProjList(d); const exists = d.some(p => p.id === selectedPid); if((!selectedPid || !exists) && d.length>0){const a=d.find(p=>p.status==='active')||d[0]; if(a?.id)setSelectedPid(a.id);} } catch{} }
  // zx_20261018_3 批五「显」: 首屏只取第一页（main 侧缺省 100/硬上限 500）；`append` 为真时续取下一页。
  //   失败时**保留已有行**（不让一次读故障把界面清空），也不把 total 归零（宁可显示上次的"共 M"）。
  async function loadTasks(append = false) {
    // 已有行时的刷新是“后台同步”，不再把整块列表换成骨架（真标本：执行中 step 事件每 ~1s 一次）。
    if (allTasksRef.current.length === 0) setLoading(true);
    try {
      let offset = append ? allTasks.length : 0;
      let acc: Task[] = append ? allTasks : [];
      let total = 0;
      // zx_20261019 缺陷 D3（批五分页的连带）: 父子可能被页边界切开——子任务在新的一侧进了页，
      //   父任务差几条落在下一页 ⇒ 子任务无父行承接被当孤儿提到顶层平铺（用户实机照出：
      //   全部任务底部两个"散行"，且不会自动折叠）。此时**有界地续取下一页**直到父行补齐；
      //   页大小与 offset 口径不变（只补边界那一两页），铺满/取空/5 页仍未补齐即停。
      for (let i = 0; i < 5; i++) {
        const d = await tasksApi.list(selectedPid, { limit: PAGE_LIMIT, offset }) as unknown as {
          rows: Task[]; total: number;
        };
        total = Number(d.total) || 0;
        const rows = d.rows || [];
        acc = [...acc, ...rows];
        offset += rows.length;
        const ids = new Set(acc.map((t) => t.id));
        const missingParent = acc.some((t) => t.parent_task_id && !ids.has(t.parent_task_id));
        if (!missingParent || rows.length === 0 || offset >= total) break;
      }
      setTasksTotal(total);
      setAllTasks(acc);
      allTasksRef.current = acc;
      setLoadErr(null);
    } catch (e) { setLoadErr((e as Error)?.message || '未知原因'); /* 保留上次读到的行（不因一次读故障清空） */ }
    setLoading(false);
  }
  async function loadTemplates() { try { const t = await tasksApi.templates(); setTemplates((t as Array<Record<string, unknown>>) || []); } catch { setTemplates([]); } }
  // zx_20261216_2 B2（M-29）：定时执行创建后只落 wa_schedules、不立即落 wa_tasks；此前任务管理完全看不到。
  //   现按当前项目筛出通用定时计划，直接在任务管理列出（不是任务行，不混入 tasksTotal/筛选）。
  async function loadSchedules() {
    try {
      const d = await schedulesApi.list() as unknown as { items?: ScheduleView[] };
      const all = Array.isArray(d.items) ? d.items : [];
      setProjectSchedules(all.filter((s) => s.project_id === selectedPid && (s.owner_kind ?? 'generic') === 'generic'));
      setSchedListErr('');
    } catch (e) {
      setProjectSchedules([]);
      setSchedListErr((e as Error)?.message || '读不到定时计划');
    }
  }
  async function handleToggleSchedule(s: ScheduleView) {
    try {
      await schedulesApi.toggle(s.id, !s.enabled);
      showToast(s.enabled ? '已停用定时计划' : '已启用定时计划', 'success');
      await loadSchedules();
    } catch (e) { showToast(`操作失败：${failMsg(e)}`, 'error'); }
  }
  function applyTemplate(tplId: string) { const t = templates.find(x => x.id === tplId); if (t) setNewTask({ ...newTask, title: t.name as string, description: t.description as string }); }
  // 一个动作 = 一次在途标记 + 一条明确反馈（成功/失败各自有话说，不再静默）
  async function runAction(key: string, fn: () => Promise<unknown>, okMsg: string, failPrefix: string) {
    if (acting) return;
    setActing(key);
    try { await fn(); showToast(okMsg, 'success'); await loadTasks(); }
    catch (e) { showToast(`${failPrefix}：${failMsg(e)}`, 'error'); }
    finally { setActing(null); }
  }
  async function handleStatus(id: string, status: string) {
    // zx_20261127_2 B4：完成前若有未豁免验收，main 会回 ACCEPTANCE_UNMET；确认后带 confirmUnmet 重试。
    if (status !== 'completed') {
      await runAction(`${id}:status:${status}`, () => tasksApi.updateStatus(id, status), `已置为「${statusText(TASK_STATUS_LABEL, status)}」`, '状态更新失败');
      return;
    }
    if (acting) return;
    setActing(`${id}:status:completed`);
    // zx_20261214_1 B6（A1）：主进程可能先补判验收（最长约 180s）——立即给可见反馈，不再是死按钮。
    showToast('正在核验验收判据（最多约 3 分钟，请勿重复点击）…', 'info');
    try {
      try {
        await tasksApi.updateStatus(id, 'completed');
      } catch (e) {
        if ((e as { code?: string }).code === 'ACCEPTANCE_UNMET' && (await confirmDialog({ title: `${(e as Error).message}\n\n仍要标记完成吗？` }))) {
          await tasksApi.updateStatus(id, 'completed', { confirmUnmet: true });
        } else {
          throw e;
        }
      }
      showToast('已置为「已完成」', 'success');
      await loadTasks();
    } catch (e) {
      showToast(`状态更新失败：${failMsg(e)}`, 'error');
    } finally {
      setActing(null);
    }
  }
  async function handleRetry(id: string) { await runAction(`${id}:retry`, () => tasksApi.retry(id), '已重新开始执行', '重试失败'); }
  async function handleResume(id: string) { await runAction(`${id}:resume`, () => tasksApi.resume(id), '已恢复执行', '恢复失败'); }
  async function handleInterrupt(id: string) { if (!(await confirmDialog({ title: '确定中止此任务的当前执行？' }))) return; await runAction(`${id}:interrupt`, () => tasksApi.interrupt(id), '已中止当前执行', '中止失败'); }
  // zx_20261027_2 M1/M2: 已归档任务同样可删（归档是"弃"，弃了就允许清走）；
  //   删除清的是整棵子树，确认文案须先说出来，不能删完才让用户发现子任务也没了。
  async function handleDelete(id: string) { if (!(await confirmDialog({ title: '确定删除此任务？其全部子任务、对话记录和产出物将被一并清除。' }))) return; await runAction(`${id}:delete`, () => tasksApi.delete(id), '任务已删除', '删除失败'); }
  // zx_20261202_5 S4：任务 ID 可复制——列表/详情按短号指代的前提是用户能拿到完整 UUID。
  async function copyTaskId(id: string): Promise<void> {
    try {
      await navigator.clipboard.writeText(id);
      showToast(`已复制任务 ID：${id}`, 'success');
    } catch {
      showToast('复制失败：当前环境不支持剪贴板', 'error');
    }
  }
  // zx_20260914 M0.6(老子·为之于未有 / 康德·范畴穷尽): 一次点击只该创建一个任务。
  // 此前双击 = 两次并发 IPC = 两行（真库实证 f07ad74a/8d9be3f8 相隔 286ms 各建一份，各自跑完判型/目标/记忆）。
  // 两层：①在途标志挡"已在创建中"（体验）；②本次表单会话的键随提交上送，main 侧查—插幂等（判据）。
  // ②才是兜底——同一 tick 的两次点击 state 来不及变，但两次调用带的是**同一个键**。
  // zx_20261013_1 批二(K7): GUI 挂件——本地**选文件**（多选对话框）与**拖文件**（drag-drop）两条入口，
  //   都只收集盘上**绝对路径**；落盘与写 `context_json.attachments` 一律由 main 侧一条链完成（本层不碰字节）。
  //   去重按路径（同一件拖两次不该落两份账）。
  const addAttachmentPaths = (paths: string[]) => { if (paths.length === 0) return; setNewTask((prev) => ({ ...prev, attachmentPaths: Array.from(new Set([...prev.attachmentPaths, ...paths])) })); };
  const pickAttachments = async () => { try { const picked = await window.electronAPI?.openFilesDialog(); addAttachmentPaths(Array.isArray(picked) ? picked : []); } catch { /* 选文件失败静默——用户可重试 */ } };
  const dropAttachments = (files: FileList | null) => {
    if (!files || files.length === 0) return;
    // 拖入的 `File` 只有裸名，须经 `webUtils.getPathForFile`（preload 暴露）还原盘上路径。
    const paths: string[] = [];
    for (const f of Array.from(files)) { try { const p = window.electronAPI?.getPathForFile?.(f); if (p) paths.push(p); } catch { /* 单件取路径失败跳过 */ } }
    addAttachmentPaths(paths);
  };
  const removeAttachment = (p: string) => setNewTask((prev) => ({ ...prev, attachmentPaths: prev.attachmentPaths.filter((x) => x !== p) }));

  // zx_20261105_1 M7: 「采用」= 人的动作——把候选并入验收标准输入（已有文本不覆盖、不重复）。
  const adoptCriteria = (items: string[]) => setNewTask((prev) => {
    const existing = prev.acceptance_criteria.trim();
    const add = items.filter((c) => c && !existing.includes(c));
    return { ...prev, acceptance_criteria: [existing, ...add].filter(Boolean).join('\n') };
  });

  async function handleCreate() {
    if (creating) return;
    setCreating(true);
    try {
      if (schedEnabled) {
        // zx_20261215_5：只写统一 wa_schedules，不调 task:create（不立即建任务）；到点由 20s 扫描器落普通任务。
        const title = newTask.title.trim();
        const description = newTask.description.trim();
        if (!title) throw new Error('请先填写标题（定时计划用它作为任务标题）');
        const base = {
          projectId: selectedPid,
          prompt: title,
          title,
          description,
          acceptance: newTask.acceptance_criteria.trim(),
          priority: newTask.priority,
          timezone: schedTimezone.trim(),
          ...(newTask.positionId ? { positionId: newTask.positionId } : {}),
        };
        let saved: unknown;
        if (schedKind === 'once') {
          if (!schedRunAt) throw new Error('请选择一次性执行时间');
          const when = new Date(schedRunAt);
          if (!Number.isFinite(when.getTime())) throw new Error('一次性执行时间格式无效');
          if (when.getTime() <= Date.now()) throw new Error('一次性执行时间需晚于当前时间');
          saved = await schedulesApi.create({ ...base, kind: 'once', runAt: when.toISOString() });
        } else if (schedKind === 'interval') {
          const mins = Number(schedIntervalMin);
          if (!Number.isInteger(mins) || mins <= 0) throw new Error('「每隔几分钟」需为正整数');
          saved = await schedulesApi.create({ ...base, kind: 'interval', intervalSeconds: mins * 60 });
        } else {
          const expr = schedCron.trim();
          if (!expr) throw new Error('请填写自定义 cron 表达式（或选择每天/工作日/每周/每月）');
          saved = await schedulesApi.create({ ...base, kind: 'cron', cron: expr });
        }
        const nextAt = ((saved as { item?: { next_run_at?: string | null } })?.item?.next_run_at) || '';
        setShowCreate(false); positionTouchedRef.current = false;
        setNewTask({title:'',description:'',priority:0,acceptance_criteria:'',parentTaskId:'',planTaskId:'',attachmentPaths:[],positionId:'',deadlineAt:'',permissionScope:'',deliverableFormat:''}); setNewTaskModel(AUTO_MODEL_CHOICE);
        setCreatePlans([]); resetScheduleForm();
        showToast(`已保存为定时计划${nextAt ? `（下次触发：${new Date(nextAt).toLocaleString()}）` : ''}——已列在任务管理上方「定时计划」，也可在 运维 → 定时任务 查看`, 'success');
        void loadSchedules();
        return;
      }
      const reqId = createReqIdRef.current || (createReqIdRef.current = newClientRequestId());
      const created = await tasksApi.create(selectedPid, newTask.title, newTask.description, newTask.priority, newTask.acceptance_criteria || undefined, newTask.parentTaskId || undefined, newTask.planTaskId || undefined, reqId, newTask.attachmentPaths.length > 0 ? newTask.attachmentPaths : undefined, newTask.positionId || undefined, positionTouchedRef.current, {
        deadline_at: newTask.deadlineAt || undefined,
        permission_scope: newTask.permissionScope || undefined,
        deliverable_format: newTask.deliverableFormat || undefined,
        // zx_20261217_2 S6：选了候选模型 ⇒ 建单即写 S5 任务级覆盖；「自动」⇒ 不传该键（不覆盖）。
        model_override: modelChoiceToOverride(newTaskModel) ?? undefined,
      }) as unknown as { parentCompleted?: boolean; hint?: string } | undefined;
      setShowCreate(false); positionTouchedRef.current = false; setNewTask({title:'',description:'',priority:0,acceptance_criteria:'',parentTaskId:'',planTaskId:'',attachmentPaths:[],positionId:'',deadlineAt:'',permissionScope:'',deliverableFormat:''}); setNewTaskModel(AUTO_MODEL_CHOICE); setCreatePlans([]); loadTasks();
      // zx_20261117_1 M5「接」：挂到已完成父任务下 ⇒ 如实提示"父结论不会重算"（不拦，只告知）。
      if (created?.parentCompleted && created.hint) showToast(created.hint, 'success');
    } catch(e) { showToast(`创建失败：${failMsg(e)}`, 'error'); } finally { setCreating(false); }
  }
  function resetEditSchedule() {
    setEditSchedEnabled(false);
    setEditSchedKind('once');
    setEditSchedRunAt('');
    setEditSchedCron('0 9 * * *');
    setEditSchedIntervalMin('60');
    setEditSchedTimezone(browserTimezone());
    setEditLinkedSchedule(null);
    setEditLinkedWasActive(false);
    setEditLinkedOther('');
    setEditSchedLoading(false);
  }
  async function openEditTask(t: Task) {
    setEditing(t);
    setEditForm({ title: t.title, description: t.description || '', priority: t.priority, acceptance_criteria: t.acceptance_criteria || '', positionId: t.position_id || '', permissionScope: t.permission_scope || '' });
    resetEditSchedule();
    setShowEdit(true);
    const sid = String((t as Task & { schedule_id?: string | null }).schedule_id ?? '').trim();
    if (!sid) return;
    setEditSchedLoading(true);
    try {
      const d = await schedulesApi.list() as unknown as { items?: ScheduleView[] };
      const sch = (d.items ?? []).find((x) => x.id === sid);
      if (sch) {
        if ((sch.owner_kind ?? 'generic') !== 'generic') {
          setEditLinkedOther(sch.owner_kind === 'project' ? '项目 cron' : '岗位例行');
        } else {
          const active = !!sch.enabled && (sch.kind !== 'once' || !!sch.next_run_at);
          setEditLinkedSchedule(sch);
          setEditLinkedWasActive(active);
          setEditSchedEnabled(active);
          setEditSchedKind(sch.kind);
          setEditSchedCron(sch.cron || '0 9 * * *');
          const sec = Number(sch.interval_seconds ?? 0);
          setEditSchedIntervalMin(sec >= 60 && sec % 60 === 0 ? String(sec / 60) : '1');
          setEditSchedRunAt(sch.kind === 'once' && sch.next_run_at && active ? isoToLocalDateTimeInput(sch.next_run_at) : '');
          setEditSchedTimezone(sch.timezone || '');
        }
      }
    } catch { /* 读不到计划不阻断编辑任务：按无关联显示 */ }
    setEditSchedLoading(false);
  }
  function scheduleInputFromForm(kind: 'once'|'interval'|'cron', title: string, description: string, acceptance: string, priority: number, positionId: string) {
    const base = { prompt: title, title, description, acceptance, priority, timezone: editSchedTimezone.trim(), ...(positionId ? { positionId } : {}) };
    if (kind === 'once') {
      if (!editSchedRunAt) throw new Error('请选择一次性执行时间');
      const when = new Date(editSchedRunAt);
      if (!Number.isFinite(when.getTime())) throw new Error('一次性执行时间格式无效');
      if (when.getTime() <= Date.now()) throw new Error('一次性执行时间需晚于当前时间');
      return { ...base, kind: 'once' as const, runAt: when.toISOString(), enabled: true };
    }
    if (kind === 'interval') {
      const mins = Number(editSchedIntervalMin);
      if (!Number.isInteger(mins) || mins <= 0) throw new Error('「每隔几分钟」需为正整数');
      return { ...base, kind: 'interval' as const, intervalSeconds: mins * 60 };
    }
    const expr = editSchedCron.trim();
    if (!expr) throw new Error('请填写自定义 cron 表达式（或选择每天/工作日/每周/每月）');
    return { ...base, kind: 'cron' as const, cron: expr };
  }
  async function handleUpdate() {
    if (!editing || acting) return;
    setActing('update');
    try {
      // zx_20261115_4 M1「岗」：岗位**只在真改过时**才随包提交——
      //   否则每次改标题都会把一个本来就有的岗位"重写"一次（终态任务还会被 main 拒）。
      const body: { title: string; description: string; priority: number; acceptance_criteria?: string; positionId?: string; permission_scope?: string } = {
        title: editForm.title,
        description: editForm.description,
        priority: editForm.priority,
        acceptance_criteria: editForm.acceptance_criteria || undefined,
      };
      const curPos = String(editing.position_id ?? '');
      if ((editForm.positionId || '') !== curPos) body.positionId = editForm.positionId || '';
      // zx_20261208_2 S2：只在**作用域模式**真变时提交（原文别名不刷空审计）。
      if (parseTaskScope(editing.permission_scope).mode !== parseTaskScope(editForm.permissionScope).mode) {
        body.permission_scope = editForm.permissionScope;
      }
      await tasksApi.update(editing.id, body);
      // zx_20261215_5：定时计划调整（与任务保存同一动作：先存任务，再按需更新/取消/新建计划）
      if (editLinkedSchedule) {
        if (editSchedEnabled) {
          const schedInput = scheduleInputFromForm(
            editSchedKind, editForm.title.trim(), editForm.description.trim(), editForm.acceptance_criteria.trim(),
            editForm.priority, editForm.positionId || editing.position_id || '',
          );
          // 表单型计划（有 title）随任务标题/描述同步；旧 prompt-only 计划保留原 prompt 指令。
          if (editLinkedSchedule.title) schedInput.prompt = editForm.title.trim();
          await schedulesApi.update(editLinkedSchedule.id, schedInput as never);
        } else if (editLinkedWasActive) {
          if (await confirmDialog({ title: '关闭定时执行将删除该定时计划（当前任务保留），继续吗？' })) {
            await schedulesApi.remove(editLinkedSchedule.id);
          } else {
            setActing(null);
            return;
          }
        }
      } else if (!editLinkedOther && !editSchedLoading && editSchedEnabled) {
        const schedInput = scheduleInputFromForm(
          editSchedKind, editForm.title.trim(), editForm.description.trim(), editForm.acceptance_criteria.trim(),
          editForm.priority, editForm.positionId || editing.position_id || '',
        );
        await schedulesApi.create({ projectId: editing.project_id, ...schedInput } as never);
      }
      showToast('任务已更新', 'success');
      setShowEdit(false); setEditing(null); resetEditSchedule(); await loadTasks();
    } catch (e) { showToast(`更新失败：${failMsg(e)}`, 'error'); }
    finally { setActing(null); }
  }

  const activeStatuses = ['pending','planning','preparing','executing','running','paused','failed'];
  // C2 (2026-09-03_3): "放弃"= failed + reason=abandoned_by_user → 排除出活跃清单（可再恢复/重试，见"全部"）
  const isAbandoned = (t: Task): boolean => { try { const c = JSON.parse(t.context_digest || '{}') as { reason?: string }; return c.reason === 'abandoned_by_user'; } catch { return false; } };
  const isActive = (t: Task): boolean => activeStatuses.includes(t.status) && !(t.status === 'failed' && isAbandoned(t));
  // zx_20260904_7 I2: 待回复 = paused 且含 awaiting_input / pending_approval；M4 起判据收进 lib/task-badges（唯一真源）
  const awaitCount = allTasks.filter(isAwaitingReply).length;
  // C1 (2026-09-04): id→title 映射，用于子任务"父:xxx"导航 chip
  const idTitleMap = new Map(allTasks.map((t) => [t.id, t.title]));
  // zx_20260907 M3(D2 复核补): 父任务下拉候选——当前项目内未归档任务(可引用已完成父任务造链)
  const parentOptions = (parentCandidates.length > 0 ? parentCandidates : allTasks)
    .filter((t) => t.project_id === selectedPid && t.status !== 'archived');
  // zx_20261112_1 B2「任」: 岗位建议——标题+描述打分，只列**本项目已启用**岗位里命中词最多的一个；
  //   仅提示，点了才写入（不自动指派）。
  const positionSuggestion = positionOptions.length > 0
    ? scorePositionsForTask(positionOptions, `${newTask.title} ${newTask.description}`)[0] ?? null
    : null;
  const filtered = allTasks.filter(t=>filter==='all'?true:filter==='active'?isActive(t):filter==='await'?isAwaitingReply(t):t.status==='completed')
    .sort((a,b)=>{
      const mul = sortAsc ? 1 : -1;
      if (sortBy==='priority') return (a.priority - b.priority) * mul;
      if (sortBy==='title') return a.title.localeCompare(b.title) * mul;
      if (sortBy==='status') return a.status.localeCompare(b.status) * mul;
      if (sortBy==='date') return ((parseDbTime(a.created_at)?.getTime() ?? 0) - (parseDbTime(b.created_at)?.getTime() ?? 0)) * mul;
      return 0;
    });
  const activeCount = allTasks.filter(isActive).length;

  const toggleSort = (field: typeof sortBy) => {
    if (sortBy === field) setSortAsc(!sortAsc);
    else { setSortBy(field); setSortAsc(false); }
  };
  const toggleCollapse = (id: string) => {
    if (!selectedPid) return;
    userCollapsedRef.current.add(selectedPid);
    setCollapsedByPid(prev => {
      const next = new Set(prev[selectedPid] || []);
      if (next.has(id)) next.delete(id); else next.add(id);
      return { ...prev, [selectedPid]: next };
    });
  };

  // zx_20260908 优化3: 默认折叠"已完成且子子孙孙均已终态(completed/archived)"的任务——避免长列表堆满已完成主任务；
  // 若主任务下仍有未完成任务(非 completed/archived，含 pending/执行中/暂停/failed)则保持展开，不漏看未完成工作。
  // 用户手动折叠/展开后(userCollapsedRef 记下**哪个项目**)不再自动覆盖；项目各自判断。
  const userCollapsedRef = useRef<Set<string>>(new Set());
  useEffect(() => {
    if (!selectedPid || allTasks.length === 0) return;
    if (userCollapsedRef.current.has(selectedPid)) return;
    const childMap = new Map<string, Task[]>();
    for (const t of allTasks) { if (t.parent_task_id) { const l = childMap.get(t.parent_task_id) || []; l.push(t); childMap.set(t.parent_task_id, l); } }
    const hasUnfinishedDesc = (id: string): boolean => {
      for (const c of (childMap.get(id) || [])) {
        if (!['completed', 'archived'].includes(c.status)) return true;
        if (hasUnfinishedDesc(c.id)) return true;
      }
      return false;
    };
    const dflt = new Set<string>();
    for (const t of allTasks) {
      if ((childMap.get(t.id) || []).length === 0) continue;
      if (t.status === 'completed' && !hasUnfinishedDesc(t.id)) dflt.add(t.id);
    }
    setCollapsedByPid(prev => ({ ...prev, [selectedPid]: dflt }));
  }, [allTasks, selectedPid]);

  // 构建任务树：父任务 → 子任务
  const taskTree = (() => {
    const roots: Task[] = [];
    const childrenMap = new Map<string, Task[]>();
    for (const t of filtered) {
      if (t.parent_task_id) {
        const list = childrenMap.get(t.parent_task_id) || [];
        list.push(t); childrenMap.set(t.parent_task_id, list);
      } else {
        roots.push(t);
      }
    }
    // 终核修复（2026-09-03）：活跃子任务的父任务被当前筛选排除（如父已完成而子仍 active/paused）时，
    // 子任务会被 childrenMap 收走却无父行承接 → 出现"计数在(activeCount 全量统计)却看不到"。
    // 把这类"孤儿"子任务提升为独立行（depth0）展示，保证计数与可见一致。
    const idSet = new Set(filtered.map((f) => f.id));
    for (const t of filtered) {
      if (t.parent_task_id && !idSet.has(t.parent_task_id) && !roots.some((r) => r.id === t.id)) roots.push(t);
    }
    // 递归扁平化，带缩进层级
    // zx_20260904_6 D8: 孤儿(祖先被筛选排除)按其隐藏祖先级数保留缩进，不再一律压成 depth0 与 L1 平级
    const orphanDepth = new Map<string, number>();
    for (const t of filtered) {
      if (!t.parent_task_id || idSet.has(t.parent_task_id)) continue;
      if (roots.some((r) => r.id === t.id)) {
        let d = 0;
        let cur = t.parent_task_id as string | undefined;
        let guard = 0;
        while (cur && !idSet.has(cur) && guard < 12) {
          d++; guard++;
          cur = allTasks.find((x) => x.id === cur)?.parent_task_id;
        }
        orphanDepth.set(t.id, Math.max(1, d));
      }
    }
    const flatten = (tasks: Task[], baseDepth: number, forcedDepth?: number): Array<{task: Task; depth: number; hasChildren: boolean}> => {
      const result: Array<{task: Task; depth: number; hasChildren: boolean}> = [];
      for (const t of tasks) {
        const children = childrenMap.get(t.id) || [];
        const depth = forcedDepth ?? (orphanDepth.has(t.id) ? orphanDepth.get(t.id)! : baseDepth);
        result.push({ task: t, depth, hasChildren: children.length > 0 });
        if (!collapsed.has(t.id)) {
          result.push(...flatten(children, depth + 1));
        }
      }
      return result;
    };
    return flatten(roots, 0);
  })();

  // zx_20261121_3 M5：新建任务的唯一入口（页头主行动与空态出口共用，行为与原先逐字一致）。
  const openCreate = () => { positionTouchedRef.current = false; setNewTask(prev => ({ ...prev, positionId: '' })); resetScheduleForm(); setShowCreate(true); };
  // zx_20261121_3 M5：页头一句主张——只由本页已读到的数派生；未读到时如实说"正在读取"。
  const tasksClaim = !selectedPid
    ? '尚未选择项目——先在下方选一个项目'
    : loading && allTasks.length === 0
      ? '正在读取本项目任务…'
      : loadErr && allTasks.length === 0
        ? '任务列表读取失败，原因与重试见下方'
        : `${allTasks.length < tasksTotal ? `已载入 ${allTasks.length}/${tasksTotal} 条` : `共 ${tasksTotal} 条任务`} · 活跃 ${activeCount}${awaitCount > 0 ? ` · 待回复 ${awaitCount}` : ''}`;

  return (
    <div>
      {toast && <div className={`fixed top-4 right-4 z-50 px-4 py-2 rounded shadow-lg text-sm ${toast.type === 'success' ? 'bg-ok text-paper' : toast.type === 'info' ? 'bg-accent text-paper' : 'bg-bad text-paper'}`}>{toast.msg}</div>}
      <PageHeader
        eyebrow="任务"
        title="任务管理"
        claim={tasksClaim}
        actions={<Button size="sm" variant="ghost" onClick={() => { void loadTasks(); void loadSchedules(); }} icon={<RefreshCw className="w-3.5 h-3.5" />} aria-label="刷新">刷新</Button>}
        primaryAction={<Button variant="primary" size="sm" onClick={openCreate} icon={<Plus className="w-3.5 h-3.5" />}>新建任务</Button>}
      />
      {/* zx_20261121_3 M5：已有旧行时的刷新失败也要说清（行仍可见，但它们是上一次读到的） */}
      {loadErr && allTasks.length > 0 && <div className="mb-2"><ErrorState compact reason={loadErr} onRetry={() => void loadTasks()} /></div>}

      {/* 项目选择器 + 过滤器 */}
      <div className="flex items-center gap-3 mb-4">
        <select value={selectedPid} onChange={e=>setSelectedPid(e.target.value)} className="px-3 py-2 border rounded-control text-sm bg-surface focus:outline-none focus:ring-2 focus:ring-accent min-w-[200px]">
          {projList.map(p=><option key={p.id} value={p.id}>{p.name} ({statusText(PROJECT_STATUS_LABEL, p.status)})</option>)}
        </select>
        <div className="flex gap-1 bg-paper rounded-control p-0.5">
          {(['await','active','completed','all']as const).map(f=>f==='await'&&awaitCount===0?null:(<button key={f} onClick={()=>setFilter(f)} className={`px-3 py-1 rounded-control text-xs font-medium transition-colors ${filter===f?'bg-surface shadow text-ink':'text-ink-mute hover:text-ink-soft'}`}>{f==='await'?`待回复(${awaitCount})`:f==='active'?`活跃(${activeCount})`:f==='completed'?'已完成':'全部'}</button>))}
        </div>
        <div className="flex-1"/>
        <div className="flex gap-1 bg-paper rounded-control p-0.5">
          <button aria-label="列表视图" onClick={()=>setView('list')} className={`px-2 py-1 rounded-control text-xs ${view==='list'?'bg-surface shadow text-ink':'text-ink-mute'}`}><LayoutList className="w-3.5 h-3.5 inline"/></button>
          <button aria-label="看板视图" onClick={()=>setView('kanban')} className={`px-2 py-1 rounded-control text-xs ${view==='kanban'?'bg-surface shadow text-ink':'text-ink-mute'}`}><Columns className="w-3.5 h-3.5 inline"/></button>
        </div>
        {/* zx_20261018_3 批五「显」: 分页后如实写"已加载 K / 共 M"，并把未载部分做成一个可达动作 */}
        <span className="text-xs text-ink-mute tnum">{filtered.length} 个任务{allTasks.length < tasksTotal ? `（已加载 ${allTasks.length}/${tasksTotal}）` : ''}</span>
        {allTasks.length < tasksTotal && <button onClick={()=>loadTasks(true)} disabled={loading} className="px-2 py-1 text-xs border rounded-control hover:bg-paper disabled:opacity-50">加载更多</button>}
      </div>

      {/* zx_20261216_2 B2（M-29/M-31）：定时计划不是 wa_tasks 行，此前任务管理看不到；
          这里把本项目通用定时计划独立列在任务列表上方（不混入任务计数/筛选），并给出调整入口与最近任务回链。 */}
      {schedListErr ? (
        <div className="mb-3 rounded-control border border-bad/30 bg-bad-soft/30 px-3 py-2 text-xs text-bad">定时计划读取失败：{schedListErr}</div>
      ) : projectSchedules.length > 0 ? (
        <div className="mb-4 rounded-control border border-line bg-surface p-3">
          <div className="mb-2 flex items-center justify-between gap-2">
            <span className="text-xs font-medium text-ink-soft">定时计划（待触发，共 {projectSchedules.length} 条 — 到点自动创建任务）</span>
            <button className="text-xs text-accent hover:underline" onClick={() => navigate('/schedules')}>管理全部定时任务</button>
          </div>
          <div className="divide-y divide-line">
            {projectSchedules.map((s) => (
              <div key={s.id} className="flex flex-col gap-2 py-2 sm:flex-row sm:items-start sm:justify-between">
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className={`inline-block h-2 w-2 shrink-0 rounded-full ${s.enabled ? 'bg-accent' : 'bg-line-strong'}`} />
                    <button
                      className="truncate text-sm font-medium text-ink hover:text-accent"
                      title="点击到 运维 → 定时任务 查看/调整"
                      onClick={() => navigate('/schedules')}
                    >{s.title || s.prompt}</button>
                    {s.priority > 0 ? <span className="text-micro text-warn shrink-0">优先级：{priorityLabel(s.priority)}</span> : null}
                    <span className="text-micro shrink-0 rounded border border-line px-1.5 py-0.5 text-ink-soft">{s.enabled ? '启用中' : '已停用'}</span>
                  </div>
                  {s.description ? (
                    <p className="mt-0.5 line-clamp-2 whitespace-pre-line text-xs text-ink-soft" title={s.description}>{s.description}</p>
                  ) : null}
                  <div className="mt-1 flex flex-wrap items-center gap-x-4 gap-y-0.5 text-xs text-ink-mute">
                    <span>项目：{s.project_name || (projList.find((p) => p.id === s.project_id)?.name) || s.project_id || '未指定'}</span>
                    <span>岗位：{s.position_name || s.position_id || '不指定岗位'}</span>
                    <span>时区：{timezoneLabel(s.timezone)}</span>
                    <span>下次触发：{s.next_run_at ? formatDbTime(s.next_run_at) : '—'}</span>
                    {s.last_task ? (
                      <button
                        className="text-accent hover:underline"
                        title="最近一次由本计划促发的任务（后续每次到点都会新建一条带 schedule_id 的关联任务）"
                        onClick={() => navigate(`/tasks/${s.last_task!.id}`)}
                      >最近任务：{s.last_task.id.slice(0, 8)}（{s.last_task.status}）</button>
                    ) : <span>尚未到点触发（触发后生成关联任务）</span>}
                  </div>
                </div>
                <div className="flex shrink-0 items-center gap-1.5">
                  <button className="rounded-control border px-2 py-1 text-xs hover:bg-paper" onClick={() => navigate('/schedules')}>调整</button>
                  <button className="rounded-control border px-2 py-1 text-xs hover:bg-paper" onClick={() => void handleToggleSchedule(s)}>{s.enabled ? '停用' : '启用'}</button>
                </div>
              </div>
            ))}
          </div>
        </div>
      ) : null}

      {view==='kanban' ? (
        <div className="overflow-x-auto">
          <div className="flex gap-2 min-w-[900px]">
            {(['pending','planning','preparing','executing','running','paused','failed','completed'] as const).map(status => {
              const colTasks = filtered.filter(t=>t.status===status);
              return (
                <div key={status} className="flex-1 min-w-[120px] bg-paper rounded-control p-2">
                  <div className="flex items-center justify-between mb-2">
                    <span className={`text-xs px-1.5 py-0.5 rounded-full font-medium ${taskStatusPill(status)}`}>{statusText(TASK_STATUS_LABEL, status)}</span>
                    <span className="text-xs text-ink-mute tnum">{colTasks.length}</span>
                  </div>
                  <div className="space-y-1 max-h-[60vh] overflow-y-auto">
                    {colTasks.map(t=>(
                      <div key={t.id} className="bg-surface rounded border p-2 text-xs cursor-pointer hover:shadow-sm" onClick={()=>navigate(`/tasks/${t.id}`)}>
                        <p className="font-medium truncate">{t.title}</p>
                        <div className="flex items-center gap-1 mt-1">
                          {t.priority>0&&<span className="text-warn">P{t.priority}</span>}
                          {isStuck(t)&&<span className="text-bad">●卡住</span>}
                          <span className="text-ink-mute">{taskSourceLabel(t.source)}</span>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      ) : loading ? (
        <div className="space-y-1" role="status" aria-live="polite">
          <span className="sr-only">载入中…</span>
          {Array.from({ length: 6 }).map((_, i) => <Skeleton key={i} className="h-[58px]" />)}
        </div>
      ) : filtered.length === 0 ? (
        loadErr && allTasks.length === 0
          ? <ErrorState reason={loadErr} onRetry={() => void loadTasks()} />
          : <EmptyState title="暂无任务" action={<Button variant="secondary" size="sm" onClick={openCreate}>新建任务</Button>} />
      ) : <div className="space-y-1"><div className="flex items-center gap-2 mb-1 text-xs text-ink-mute px-1"><span className="flex-1 cursor-pointer hover:text-ink-soft" onClick={()=>toggleSort('title')}>任务名称 {sortBy==='title'&&(sortAsc?'↑':'↓')}</span><span className="w-16 text-center cursor-pointer hover:text-ink-soft" onClick={()=>toggleSort('priority')}>优先级 {sortBy==='priority'&&(sortAsc?'↑':'↓')}</span><span className="w-16 text-center cursor-pointer hover:text-ink-soft" onClick={()=>toggleSort('status')}>状态 {sortBy==='status'&&(sortAsc?'↑':'↓')}</span><span className="w-24 text-center cursor-pointer hover:text-ink-soft" onClick={()=>toggleSort('date')}>时间 {sortBy==='date'&&(sortAsc?'↑':'↓')}</span></div>
{taskTree.map(({task:t,depth,hasChildren})=>{
        const stuck=isStuck(t); const dp=getDynamicPriority(t); const quality=getQualityScore(t); const badge=accountBadge(t); const awaitAge=awaitingAgeOf(t); const tokens=getTokensUsed(t); const budgetMax=getBudgetMax(t); const overBudget = budgetMax!=null && tokens!=null && tokens>budgetMax; const prog=progressMap[t.id]; const liveTokens=prog?.tokens ?? tokens; const liveStep=prog?.step;
        // zx_20261106_3 B5「见」: 有外派且未回传 ⇒ 行上说得出「在节点 X 上运行」。
        const remote = remoteRunBadgeOf(getCtx(t), (nid) => nodeNames[nid] ?? '');
        // 该行的动作是否有在途请求（在途即整簇动作不可点，防重复提交）
        const rowBusy = !!acting && acting.startsWith(t.id + ':');
        // zx_20260913 M3-5(名实相符): 前置阻塞态按状态算——与"用户手动暂停"（状态徽标「已暂停」）视觉可分
        // zx_20260917 M3: 同详情页同一把尺——第四个取值函数给前置 `context_json`（`paused` 按因由细分）
        const depInfo = depBlockInfo(String(t.depends_on||'').split(',').map(s=>s.trim()).filter(Boolean), (id)=>allTasks.find(x=>x.id===id)?.status, (id)=>idTitleMap.get(id)||`${id.slice(0,8)}...`, (id)=>allTasks.find(x=>x.id===id)?.context_digest);
        // C1 (2026-09-03_1): 策略来源徽标 + 卡住/动态 tooltip
        const strat = getStrategySource(t); const bottleneckInfo = getBottleneckExplain(t);
        // zx_20260904_6 D8 修(2026-09-04): 整卡按 depth 递增左移(marginLeft)，层级线(border-l)随卡右移——消除"L2 与 L1 视觉平级"
        const ml = depth * 20;
        return (<div key={t.id} className={`bg-surface rounded-control border p-3 hover:shadow-sm transition-shadow cursor-pointer ${depth>0?'border-l-2 border-l-accent/30':''}`} style={{ marginLeft: depth > 0 ? ml : 0 }} onClick={()=>navigate(`/tasks/${t.id}`)}><div className="flex items-center justify-between"><div className="flex-1 min-w-0"><div className="flex items-center gap-2 mb-1 flex-wrap">{hasChildren&&<button aria-label="展开" onClick={e=>{e.stopPropagation();toggleCollapse(t.id);}} className="p-0.5 hover:bg-paper rounded">{collapsed.has(t.id)?<ChevronRight className="w-3.5 h-3.5"/>:<ChevronDown className="w-3.5 h-3.5"/>}
</button>}
<span className="font-medium text-sm truncate">{t.title}
</span>
{/* zx_20261202_5 S4：8 位短 ID（悬浮完整、点击复制）——不改行点击导航。 */}
<button type="button" onClick={(e) => { e.stopPropagation(); void copyTaskId(t.id); }} title={`任务 ID：${t.id}（点击复制完整 ID）`} className="font-mono text-micro text-ink-mute hover:text-accent shrink-0">{t.id.slice(0, 8)}</button>
{t.parent_task_id&&idTitleMap.get(t.parent_task_id)?<button onClick={(e)=>{e.stopPropagation();navigate(`/tasks/${t.parent_task_id}`);}} className="text-micro px-1 py-0.5 rounded bg-warn-soft text-warn hover:bg-warn-soft shrink-0" title={`父任务: ${idTitleMap.get(t.parent_task_id)}`}>↑{String(idTitleMap.get(t.parent_task_id)).slice(0,10)}
</button>:null}
<span className={`text-xs px-1.5 py-0.5 rounded-full shrink-0 ${taskStatusPill(t.status)}`}>{statusText(TASK_STATUS_LABEL, t.status)}
</span>{t.position_name&&<span title={`指派岗位：${t.position_name}（执行时注入其说明/规范/技能/知识与已采纳经验）`} className="text-micro px-1.5 py-0.5 rounded-full shrink-0 bg-ok-soft text-ok">岗：{t.position_name}
</span>}
{/* zx_20261216_2 B2（M-31）：到点促发的任务带 schedule_id，行上明文显示来自哪个定时计划并可回链。 */}
{t.source==='cron'&&t.schedule_id?<button onClick={(e)=>{e.stopPropagation();navigate('/schedules');}} title={`由定时计划促发（${String(t.schedule_id)}）；到点每次新建一条关联任务`} className="text-micro px-1.5 py-0.5 rounded-full shrink-0 bg-accent-soft text-accent">◷ {projectSchedules.find((x)=>x.id===t.schedule_id)?.title||'来自定时计划'}
</button>:null}
{badge&&<span title={badge.title} className={`text-micro px-1 py-0.5 rounded-full shrink-0 ${badge.cls}`}>{badge.text}
</span>}
                {(t.depends_on||'').split(',').map(s=>s.trim()).filter(Boolean).slice(0,3).map(did=>idTitleMap.get(did)?<button key={did} onClick={(e)=>{e.stopPropagation();navigate(`/tasks/${did}`);}} title={`前置任务: ${idTitleMap.get(did)}`} className="text-micro px-1 py-0.5 rounded bg-bad-soft text-bad hover:bg-bad-soft shrink-0">前置:{String(idTitleMap.get(did)).slice(0,10)}
</button>:null)}
{summaryOn&&t.status==='completed'&&(Number(t.deliverable_count)||0)>0&&<span title="本任务及子任务交付的产出物/验收（已完成任务成果回看；计数在 task:list 由子树聚合）" className="text-micro px-1 py-0.5 rounded-full bg-accent-soft text-accent shrink-0 tnum">成果 {t.deliverable_count}
{Number(t.acc_total)>0?` · ✓验收 ${Number(t.acc_passed)||0}/${Number(t.acc_total)}`:''}
{Number(t.primary_count)>0?` · ★主${t.primary_count}`:''}
</span>}<details className="shrink-0 relative" onClick={(e) => e.stopPropagation()}>
                  <summary className="cursor-pointer list-none select-none inline-flex items-center gap-0.5 text-micro text-ink-soft bg-paper border border-line rounded-full px-1.5 py-0.5 hover:border-accent/40 hover:text-accent transition-colors" title="其余判据与统计——默认收起，避免一屏十几个徽标">更多<ChevronDown className="w-3 h-3 text-ink-mute" aria-hidden="true"/></summary>
                  <div className="absolute right-0 top-full z-20 mt-1 flex w-max min-w-[220px] max-w-[560px] flex-wrap items-center gap-1 rounded-control border border-line bg-surface p-2 shadow-card">
                  {depth>0&&<span className="text-micro text-ink-mute bg-paper px-1 rounded">L{depth}
                  </span>}
{remote&&<span title="已外派到这台机器执行——本机不重复跑这单" className="text-micro px-1 py-0.5 rounded-full shrink-0 bg-accent-soft text-accent">{remote.label}
</span>}
{awaitAge&&<span title="从提问时刻算起，尚未收到你的回复——等多久本身就是决策信息" className="text-micro px-1 py-0.5 rounded-full shrink-0 bg-warn-soft text-warn border border-warn/30">{awaitAge}
</span>}
{t.priority>0&&<span className="text-xs text-warn font-medium shrink-0 tnum">P{t.priority}
</span>}
{t.status!=='completed'&&depInfo.state!=='met'&&<span title={depInfo.text} className={`text-micro px-1 py-0.5 rounded-full shrink-0 ${depInfo.state==='dead'?'bg-bad-soft text-bad':depInfo.state==='unresolved'?'bg-paper text-ink-mute':'bg-warn-soft text-warn'}`}>{depInfo.state==='dead'?'前置永不可满足':depInfo.state==='unresolved'?'前置不存在':'⏳等待前置'}
</span>}
{strat&&<span title="模型策略来源" className="text-micro px-1 py-0.5 rounded-full bg-ok-soft text-ok shrink-0">{STRATEGY_SOURCE_LABEL[strat]||strat}
</span>}
{dp!=null&&<span title={bottleneckInfo||'未分析'} className="text-xs text-accent shrink-0">动态{dp}
</span>}
{stuck&&<span title={bottleneckInfo||'未分析'} className="text-xs text-bad shrink-0">●卡住</span>}
{quality!=null&&<span title={`完成质量 ${quality}分${isSelfAssessedQuality(t)?'（自评·未跑引擎六维评估）':''}`} className={`text-micro px-1 py-0.5 rounded-full font-medium tnum ${quality>=80?'bg-ok-soft text-ok':quality>=60?'bg-warn-soft text-warn':quality>=40?'bg-warn-soft text-warn':'bg-bad-soft text-bad'}`}>★{quality}
{isSelfAssessedQuality(t)?'·自评':''}
</span>}
{liveTokens!=null&&<span title={overBudget?'超出预算':'Token消耗'} className={`text-micro px-1 py-0.5 rounded-full tnum ${overBudget?'bg-bad-soft text-bad':'bg-paper text-ink-mute'}`}>{formatTokens(liveTokens)}
{overBudget?' ⚠':''}
</span>}
{liveStep!=null&&<span title={prog?.toolCalls||'最近执行进度'} className="text-micro px-1 py-0.5 rounded-full bg-accent-soft text-accent tnum">⏵第{liveStep}步</span>}

                  </div>
                </details>
</div><p className="text-xs text-ink-mute">{taskSourceLabel(t.source)} · {formatDbTime(t.created_at)}
</p></div><div className={`flex items-center gap-1 ml-2 shrink-0 ${rowBusy?'pointer-events-none opacity-40':''}`} aria-busy={rowBusy} onClick={e=>e.stopPropagation()}>{rowBusy&&<span className="text-micro text-accent animate-pulse">处理中…</span>}
{t.status==='pending'&&<button aria-label="标记完成" onClick={()=>handleStatus(t.id,'completed')} className="p-1 hover:bg-ok-soft rounded" title="标记完成（人工；验收未达会先询问）"><Check className="w-3.5 h-3.5 text-ok"/></button>}{t.status==='pending'&&<button aria-label="执行" onClick={()=>handleStatus(t.id,'running')} className="p-1 hover:bg-ok-soft rounded" title="执行"><Play className="w-3.5 h-3.5 text-ok"/>
</button>}
{(t.status==='executing'||t.status==='running')&&<button aria-label="暂停（立即中止在途，可恢复）" onClick={()=>handleStatus(t.id,'paused')} className="p-1 hover:bg-warn-soft rounded" title="暂停（立即中止在途，可恢复）"><Pause className="w-3.5 h-3.5 text-warn"/>
</button>}
{(t.status==='executing'||t.status==='running')&&<button aria-label="中止（立即中断；同暂停，保留产出可恢复）" onClick={()=>handleInterrupt(t.id)} className="p-1 hover:bg-bad-soft rounded" title="中止（立即中断；同暂停，保留产出可恢复）"><AlertTriangle className="w-3.5 h-3.5 text-bad"/>
</button>}
{(t.status==='paused'||t.status==='failed')&&<button aria-label="恢复（保留对话继续）" onClick={()=>handleResume(t.id)} className="p-1 hover:bg-accent-soft rounded" title="恢复（保留对话继续）"><RotateCcw className="w-3.5 h-3.5 text-accent"/>
</button>}
{t.status==='failed'&&<button aria-label="重试（清空对话从零开始）" onClick={()=>handleRetry(t.id)} className="p-1 hover:bg-accent-soft rounded" title="重试（清空对话从零开始）"><RefreshCw className="w-3.5 h-3.5 text-accent"/>
</button>}
{(t.status==='paused'||t.status==='failed')&&<button aria-label="标记完成" onClick={()=>handleStatus(t.id,'completed')} className="p-1 hover:bg-ok-soft rounded" title="标记完成"><Check className="w-3.5 h-3.5 text-ok"/>
</button>}
{t.status==='completed'&&<button aria-label="重新执行" onClick={()=>handleRetry(t.id)} className="p-1 hover:bg-accent/90 rounded" title="重新执行"><RotateCcw className="w-3.5 h-3.5 text-accent"/>
</button>}
{(t.status==='completed'||t.status==='failed'||t.status==='archived')&&<button aria-label="删除" onClick={()=>handleDelete(t.id)} className="p-1 hover:bg-bad-soft rounded" title="删除"><Trash2 className="w-3.5 h-3.5 text-bad"/>
</button>}
<button aria-label="编辑" onClick={()=>void openEditTask(t)} className="p-1 hover:bg-paper rounded" title="编辑"><Edit className="w-3.5 h-3.5 text-ink-mute"/>
</button></div></div></div>);
      })}</div>}

      {showCreate && <div className="fixed inset-0 bg-black/30 flex items-center justify-center z-50" onClick={()=>setShowCreate(false)}><div className="bg-surface rounded-card shadow-lg p-6 w-full max-w-3xl max-h-[88vh] overflow-y-auto" onClick={e=>e.stopPropagation()}><h3 className="text-lg font-bold mb-4">新建任务</h3><div className="space-y-3">{templates.length>0&&<div><label className="block text-sm font-medium mb-1">任务模板</label><select onChange={e=>applyTemplate(e.target.value)} defaultValue="" className="w-full px-3 py-2 border rounded-control text-sm focus:outline-none focus:ring-2 focus:ring-accent"><option value="" disabled>选择模板（可选）</option>{templates.map((t,i)=><option key={i} value={t.id as string}>{t.name as string} · {t.category as string}
</option>)}
</select></div>}
<div><label className="block text-sm font-medium mb-1">标题*</label><input value={newTask.title} onChange={e=>setNewTask({...newTask,title:e.target.value})} className="w-full px-3 py-2 border rounded-control text-sm focus:outline-none focus:ring-2 focus:ring-accent"/>
</div><div><label className="block text-sm font-medium mb-1">描述</label><textarea value={newTask.description} onChange={e=>setNewTask({...newTask,description:e.target.value})} className="w-full px-3 py-2 border rounded-control text-sm focus:outline-none focus:ring-2 focus:ring-accent leading-relaxed resize-y" rows={7}/>
</div>{packSuggestions.length>0&&<div className="rounded-control border border-ok/30 bg-ok-soft/60 px-3 py-2"><div className="text-xs text-ok mb-1">本项目可用的领域经验包（按题面命中）——启用只影响本项目后续任务的上下文，不会自动改已有任务</div>{packSuggestions.map(p=><div key={p.id} className="flex items-center gap-2 text-xs text-ok py-0.5"><span className="flex-1 truncate" title={p.hits.join('、')}>{p.name}（命中 {p.hits.slice(0,3).join('、')}）</span><button type="button" onClick={()=>void applySuggestedPack(p.id)} disabled={packsBusy} className="shrink-0 px-2 py-0.5 rounded bg-ok text-paper hover:bg-ok disabled:opacity-50">{packsBusy?'处理中…':'启用并用于本项目'}
</button><button type="button" onClick={()=>void dismissSuggestedPack(p.id)} className="shrink-0 px-2 py-0.5 rounded border border-ok/30 text-ok hover:bg-ok-soft">忽略</button></div>)}
</div>}
<div><label className="block text-sm font-medium mb-1">优先级</label><TaskPrioritySelect value={newTask.priority} onChange={(v)=>setNewTask({...newTask,priority:v})} className="w-full px-3 py-2 border rounded-control text-sm bg-surface focus:outline-none focus:ring-2 focus:ring-accent"/></div>
<div><label className="block text-sm font-medium mb-1">验收标准</label><textarea value={newTask.acceptance_criteria} onChange={e=>setNewTask({...newTask,acceptance_criteria:e.target.value})} className="w-full px-3 py-2 border rounded-control text-sm focus:outline-none focus:ring-2 focus:ring-accent leading-relaxed resize-y" rows={5} placeholder="完成标准（可选）"/>
{countReqBullets(newTask.description)>=5&&acceptanceCount(newTask.acceptance_criteria)<=2&&<p className="mt-1 text-mini text-warn">题面有 {countReqBullets(newTask.description)} 条 `- ` 要求，验收只有 {acceptanceCount(newTask.acceptance_criteria)} 条；建议逐条对照后再提交（不阻断）。</p>}
{/* zx_20261202_5 S6：契约六件之三（不填 = 未声明；enforceContract 缺省开时缺一不派，任务仍可留本机执行）。 */}
<div className="mt-2 grid grid-cols-1 gap-2 sm:grid-cols-3">
  <div><label className="block text-xs text-ink-mute mb-1">截止时间（契约）</label><input value={newTask.deadlineAt} disabled={schedEnabled} onChange={e=>setNewTask({...newTask,deadlineAt:e.target.value})} placeholder="如 2026-12-31 18:00" className="w-full px-2 py-1.5 border rounded-control text-xs disabled:opacity-50"/></div>
  <div><label className="block text-xs text-ink-mute mb-1">权限边界（契约）</label><input value={newTask.permissionScope} disabled={schedEnabled} onChange={e=>setNewTask({...newTask,permissionScope:e.target.value})} placeholder="仅读 / 仅方案 / 可写" className="w-full px-2 py-1.5 border rounded-control text-xs disabled:opacity-50"/></div>
  <div><label className="block text-xs text-ink-mute mb-1">产出格式（契约）</label><input value={newTask.deliverableFormat} disabled={schedEnabled} onChange={e=>setNewTask({...newTask,deliverableFormat:e.target.value})} placeholder="如 Markdown 报告 / diff" className="w-full px-2 py-1.5 border rounded-control text-xs disabled:opacity-50"/></div>
</div>
{criteriaSuggestions.length>0&&<div className="mt-2 rounded-control border border-accent/30 bg-accent-soft/50 px-3 py-2"><div className="flex items-center justify-between gap-2"><span className="text-xs text-accent">判据候选（点击「采用」才写入；不采用则照常记为未设验收标准）</span><button type="button" onClick={()=>adoptCriteria(criteriaSuggestions)} className="shrink-0 text-xs px-2 py-0.5 rounded bg-accent text-paper hover:bg-accent">全部采用</button></div><ul className="mt-1.5 space-y-1">{criteriaSuggestions.map(c=><li key={c} className="flex items-center gap-2 text-xs text-accent"><span className="flex-1 break-all">{c}
</span><button type="button" onClick={()=>adoptCriteria([c])} className="shrink-0 px-2 py-0.5 rounded border border-accent/30 text-accent hover:bg-accent-soft">采用</button></li>)}
</ul></div>}
</div>
{/* zx_20261217_2 S6：模型字段——默认「自动（推荐：top1）」，选候选即写本任务的任务级覆盖（建单同段落库）。 */}
<ModelRecommendField title={newTask.title} description={newTask.description} value={newTaskModel} onChange={setNewTaskModel} />
<div><label className="block text-sm font-medium mb-1">父任务（可选）</label><select value={newTask.parentTaskId} disabled={schedEnabled} onChange={e=>setNewTask({...newTask,parentTaskId:e.target.value})} className="w-full px-3 py-2 border rounded-control text-sm bg-surface focus:outline-none focus:ring-2 focus:ring-accent disabled:opacity-50"><option value="">无（独立任务）</option>{parentOptions.map(o=>{const st=statusText(TASK_STATUS_LABEL, o.status); return <option key={o.id} value={o.id}>{(o.title||'').slice(0,40)}
{o.status==='completed'?' ✓':''}（{st}）</option>;})}
</select></div><div><label className="block text-sm font-medium mb-1">岗位（可选）</label><select value={newTask.positionId} onChange={e=>{positionTouchedRef.current=true; setNewTask({...newTask,positionId:e.target.value});}} className="w-full px-3 py-2 border rounded-control text-sm bg-surface focus:outline-none focus:ring-2 focus:ring-accent"><option value="">不指派岗位</option>{positionOptions.map(p=><option key={p.id} value={p.id}>{p.name}
</option>)}
</select>{defaultPositionId&&!positionTouchedRef.current&&<p className="mt-1 text-xs text-ok">项目默认岗位：{positionOptions.find(p=>p.id===defaultPositionId)?.name||defaultPositionId}（已预选，可改；选「不指派岗位」即不指派）</p>}
{positionSuggestion&&positionSuggestion.positionId!==newTask.positionId&&<div className="mt-1.5 flex items-center gap-2 text-xs text-ink-mute"><span>建议：{positionSuggestion.name}（命中 {positionSuggestion.hits.slice(0,3).join('、')}）</span><button type="button" onClick={()=>{positionTouchedRef.current=true; setNewTask({...newTask,positionId:positionSuggestion.positionId});}} className="shrink-0 px-2 py-0.5 rounded border border-accent/30 text-accent hover:bg-accent-soft">采用</button></div>}
{positionOptions.length===0&&<p className="mt-1 text-xs text-ink-mute">本项目没有已启用的岗位——可到「岗位」页启用并绑定本项目。</p>}
</div>{/* zx_20260909_1 M4(Z1): 新建即选"关联方案(规划)"——创建即落 scheme_ref, 先于 ≈10s 自动动工; 仅 link_at_create 开 & 同项目有方案任务 */}
{linkOn && createPlans.length>0 && <div><label className="block text-sm font-medium mb-1">🔗 关联方案（规划）</label><select value={newTask.planTaskId} disabled={schedEnabled} onChange={e=>setNewTask({...newTask,planTaskId:e.target.value})} className="w-full px-3 py-2 border rounded-control text-sm bg-surface focus:outline-none focus:ring-2 focus:ring-accent disabled:opacity-50"><option value="">无（不关联方案）</option>{createPlans.map(p=><option key={p.id} value={p.id}>{(p.title||'').slice(0,40)}（{statusText(TASK_STATUS_LABEL, p.status)} · M{p.milestoneCount}）</option>)}
</select></div>}
{/* zx_20261215_5：定时执行——把当前任务保存成通用定时计划（到点自动落普通任务，不立即执行） */}
<div className="rounded-control border border-line-strong p-3 space-y-2">
  <label className="flex items-center gap-2 text-sm font-medium text-ink cursor-pointer">
    <input type="checkbox" checked={schedEnabled} onChange={e=>setSchedEnabled(e.target.checked)} />
    定时执行（到点自动创建任务，不立即执行）
  </label>
  {schedEnabled && (
    <div className="space-y-2">
      <ScheduleKindFields
        kind={schedKind}
        setKind={setSchedKind}
        runAt={schedRunAt}
        setRunAt={setSchedRunAt}
        intervalMinutes={schedIntervalMin}
        setIntervalMinutes={setSchedIntervalMin}
        cron={schedCron}
        setCron={setSchedCron}
        timezone={schedTimezone}
        setTimezone={setSchedTimezone}
      />
      <p className="text-xs text-ink-mute">到点后由统一调度引擎落成一条普通任务（本次不立即创建）；cron 按系统本地时区解释，一次性计划触发一次后自动停用。</p>
      <div className="rounded-control border border-warn/30 bg-warn-soft/40 px-3 py-2 text-xs text-warn">定时计划会保存：标题、描述、优先级、验收标准、岗位。父任务 / 关联方案 / 附件 / 契约三项不随计划保存（到点创建普通任务后再补）。</div>
    </div>
  )}
</div>
{/* zx_20261013_1 批二(K7): 本地挂件——选/拖文件随建任务一并挂上（件就在手边，路在此接通） */}
<div><label className="block text-sm font-medium mb-1">附件（可选）</label><div onDragOver={e=>e.preventDefault()} onDrop={e=>{e.preventDefault(); if (schedEnabled) return; dropAttachments(e.dataTransfer?.files??null);}} onClick={()=>{ if (schedEnabled) return; void pickAttachments(); }} className={`border-2 border-dashed rounded-control p-3 text-center text-xs text-ink-mute ${schedEnabled ? 'opacity-40 pointer-events-none' : 'hover:border-accent/40 hover:text-accent cursor-pointer'}`}>拖文件到此，或点击选择（图片/文档/音视频）</div>{newTask.attachmentPaths.length>0&&<ul className="mt-2 space-y-1">{newTask.attachmentPaths.map(p=><li key={p} className="flex items-center justify-between gap-2 text-xs bg-paper rounded px-2 py-1"><span className="truncate" title={p}>{p.split(/[\\/]/).pop()}
</span><button type="button" onClick={()=>removeAttachment(p)} className="text-bad hover:text-bad shrink-0">移除</button></li>)}
</ul>}
</div></div><div className="flex justify-end gap-2 mt-6"><button onClick={()=>setShowCreate(false)} className="px-4 py-2 border rounded-control text-sm hover:bg-paper">取消</button><button onClick={handleCreate} disabled={!newTask.title || creating} className="px-4 py-2 bg-accent text-paper rounded-control text-sm hover:bg-accent/90 disabled:opacity-50">{creating ? '创建中…' : schedEnabled ? '保存定时计划' : '创建'}
</button></div></div></div>}
      {showEdit && editing && <div className="fixed inset-0 bg-black/30 flex items-center justify-center z-50" onClick={()=>setShowEdit(false)}><div className="bg-surface rounded-card shadow-lg p-6 w-full max-w-3xl max-h-[88vh] overflow-y-auto" onClick={e=>e.stopPropagation()}><h3 className="text-lg font-bold mb-4">编辑任务</h3><div className="space-y-3"><div><label className="block text-sm font-medium mb-1">标题</label><input value={editForm.title} onChange={e=>setEditForm({...editForm,title:e.target.value})} className="w-full px-3 py-2 border rounded-control text-sm focus:outline-none focus:ring-2 focus:ring-accent"/>
</div><div><label className="block text-sm font-medium mb-1">描述</label><textarea value={editForm.description} onChange={e=>setEditForm({...editForm,description:e.target.value})} className="w-full px-3 py-2 border rounded-control text-sm focus:outline-none focus:ring-2 focus:ring-accent leading-relaxed resize-y" rows={6}/>
</div><div><label className="block text-sm font-medium mb-1">优先级</label><TaskPrioritySelect value={editForm.priority} onChange={(v)=>setEditForm({...editForm,priority:v})} className="w-full px-3 py-2 border rounded-control text-sm bg-surface focus:outline-none focus:ring-2 focus:ring-accent"/></div>
<div><label className="block text-sm font-medium mb-1">验收标准</label><textarea value={editForm.acceptance_criteria} onChange={e=>setEditForm({...editForm,acceptance_criteria:e.target.value})} className="w-full px-3 py-2 border rounded-control text-sm focus:outline-none focus:ring-2 focus:ring-accent leading-relaxed resize-y" rows={4} placeholder="完成标准（可选）"/>
{countReqBullets(editForm.description)>=5&&acceptanceCount(editForm.acceptance_criteria)<=2&&<p className="mt-1 text-mini text-warn">题面有 {countReqBullets(editForm.description)} 条 `- ` 要求，验收只有 {acceptanceCount(editForm.acceptance_criteria)} 条；建议逐条对照后再提交（不阻断）。</p>}
</div><div><label className="block text-sm font-medium mb-1">岗位（可选）</label>{editing.status==='completed'||editing.status==='archived'?<p className="text-xs text-ink-mute">任务已结束（完成/归档）——不能改派岗位：那会改写已沉淀经验的来路。</p>:<><select value={editForm.positionId} onChange={e=>setEditForm({...editForm,positionId:e.target.value})} className="w-full px-3 py-2 border rounded-control text-sm bg-surface focus:outline-none focus:ring-2 focus:ring-accent"><option value="">不指派岗位</option>{positionOptions.map(p=><option key={p.id} value={p.id}>{p.name}
</option>)}
</select>{positionOptions.length===0&&<p className="mt-1 text-xs text-ink-mute">本项目没有已启用的岗位——可到「岗位」页启用并绑定本项目。</p>}
</>}
</div>
<div>
  <label className="block text-sm font-medium mb-1">权限边界</label>
  {editing.status==='completed'||editing.status==='archived'
    ? <p className="text-xs text-ink-mute">任务已结束（完成/归档）——不能改权限边界：那会改写历史来路。</p>
    : <select
        value={parseTaskScope(editForm.permissionScope).mode==='read-only'?'仅读':parseTaskScope(editForm.permissionScope).mode==='plans-only'?'仅方案':''}
        onChange={e=>setEditForm({...editForm,permissionScope:e.target.value})}
        className="w-full px-3 py-2 border rounded-control text-sm bg-surface focus:outline-none focus:ring-2 focus:ring-accent"
      >
        <option value="仅读">仅读（不写任何文件）</option>
        <option value="仅方案">仅方案（只写 plans/）</option>
        <option value="">可写（不受任务级限制）</option>
      </select>}
  <p className="mt-1 text-xs text-ink-mute">任务级写作用域；对话回复不会改变它。只出方案请选「仅方案」。</p>
</div>
{/* zx_20261215_5：编辑任务时调整定时计划（关联 generic 可改/取消；无计划可新增；项目/例行只读提示） */}
{editSchedLoading ? (
  <div className="text-xs text-ink-mute">正在读取关联的定时计划…</div>
) : editLinkedOther ? (
  <div className="rounded-control border border-line bg-paper px-3 py-2 text-xs text-ink-soft">该任务由「{editLinkedOther}」定时计划产生；如需调整触发时间，请到{editLinkedOther === '项目 cron' ? '项目页' : '岗位页'}管理。</div>
) : (
  <div className="rounded-control border border-line-strong p-3 space-y-2">
    <label className="flex items-center gap-2 text-sm font-medium text-ink cursor-pointer">
      <input type="checkbox" checked={editSchedEnabled} onChange={e=>setEditSchedEnabled(e.target.checked)} />
      {editLinkedSchedule ? '定时计划（调整触发设置）' : '定时执行（到点按本任务内容再创建一条新任务）'}
    </label>
    {editLinkedSchedule && !editLinkedWasActive && editLinkedSchedule.kind === 'once' && (
      <p className="text-xs text-ink-mute">原一次性计划已执行；勾选并填写新的执行时间可重新定时（到点再创建一条新任务）。</p>
    )}
    {editLinkedSchedule && editLinkedWasActive && !editSchedEnabled && (
      <p className="text-xs text-warn">取消勾选并保存将删除该定时计划（当前任务保留，不再定时触发）。</p>
    )}
    {!editLinkedSchedule && (
      <p className="text-xs text-ink-mute">到点会按你保存的标题/描述/验收/优先级/岗位再创建一条普通任务；当前任务不自动执行。</p>
    )}
    {editSchedEnabled && (
      <div className="space-y-2">
        <ScheduleKindFields
          kind={editSchedKind}
          setKind={setEditSchedKind}
          runAt={editSchedRunAt}
          setRunAt={setEditSchedRunAt}
          intervalMinutes={editSchedIntervalMin}
          setIntervalMinutes={setEditSchedIntervalMin}
          cron={editSchedCron}
          setCron={setEditSchedCron}
          timezone={editSchedTimezone}
          setTimezone={setEditSchedTimezone}
        />
      </div>
    )}
  </div>
)}
</div><div className="flex justify-end gap-2 mt-6"><button onClick={()=>{setShowEdit(false); resetEditSchedule();}} className="px-4 py-2 border rounded-control text-sm hover:bg-paper">取消</button><button onClick={handleUpdate} disabled={!editForm.title} className="px-4 py-2 bg-accent text-paper rounded-control text-sm hover:bg-accent/90 disabled:opacity-50">保存</button></div></div></div>}
    </div>
  );
}
