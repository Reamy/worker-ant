/**
 * zx_20261128_1 §14 第 3 步：方案里程碑板 `useMilestoneBoard`。
 *
 * 与前面两个 hook 的区别：它**自带状态与取数**（三个 effect + 四个写口），不是纯派生。
 * 这是 UI-7 的真实瓶颈所在——`TaskDetailPage` 里每张卡的"数据怎么来"都写在页面上，
 * 所以卡搬不走。把取数与写口收进 hook，`TaskMilestones` 才有可能只接一个 props。
 *
 * 纪律：行为**原样搬自**页面（含原有注释与 eslint-disable 说明），不改逻辑；
 * 报错钩子（`reportLoad`/`reportAction`）与 `loadProject` 由调用方注入，hook 不自己造第二套提示。
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { invoke, tasks, newClientRequestId } from '../lib/ipc';
import { implBriefRefusal } from '../lib/milestone-brief-guard';
// zx_20261218_13 B4（M-17）：收口/最终里程碑解析出空依赖时的防误跑判据（纯模块，可直测）。
import { finalMilestoneDepGuard } from '../../../src/main/core/milestone-dep-guard.js';
import { planBatchTargets } from '../lib/milestone-batch';
import { confirmDialog } from '../lib/dialog';
import { useSchemeDocStale, type SchemeDocStaleView } from './useSchemeDocStale';
// zx_20261205_3 B1：里程碑变更事件驱动刷新（主进程已 emit，此前只有交付单卡订阅）。
import { useActivity } from '../lib/activity';

export interface MilestoneRow {
  milestone: string;
  status: string;
  implemented_by_task_id?: string | null;
  landing_task_id?: string | null;
  implemented_title?: string | null;
  /** zx_20261212_1 P1-e（A-F19）：本板同名实施子任务（任意状态，只读带出）——板子标「已建」、不再给「开始实施」防重复建单。 */
  existing_impl_id?: string | null;
  existing_impl_title?: string | null;
  existing_impl_status?: string | null;
  /** A_20261205_5：落地任务**当前状态**（读模型 JOIN；里程碑 doing 但任务可能已 paused）。 */
  implementation_status?: string | null;
  /** zx_20261204_10 S2：落地任务验收三态（读模型 JOIN，非本表列）。 */
  acceptance_verified?: number | boolean | null;
  acceptance_reason?: string | null;
  acceptance_criteria?: string | null;
  /** zx_20261204_10 S4：落地任务收口原因 / 目标达成（用于「未达成收口」提示）。 */
  close_reason?: string | null;
  goal_achieved?: number | boolean | null;
}

export interface MilestoneBoardInputs {
  taskId?: string | null;
  projectId?: string | null;
  reportLoad: (what: string, e: unknown) => void;
  reportAction: (e: unknown) => void;
  loadProject: () => void | Promise<void>;
}

export interface MilestoneBoard {
  planMilestones: MilestoneRow[];
  projPlans: Array<{ id: string; title: string; status: string }>;
  rescanBusy: boolean;
  rescanMsg: string;
  /** zx_20261203_4 S1：新建实施任务的回执提示（后补子任务/未指派岗位/建议岗位）。 */
  createMsg: string;
  /** zx_20261208_1 D6：回执语气——`warn` = 空目标/全拒（建出 0 条），界面须显著呈现，不能只当小字。 */
  createMsgTone: 'info' | 'warn';
  /** zx_20261203_4 S5：题面快照 stale（状态与读写一起挂在本 hook，避免页面行数膨胀）。 */
  schemeDocStale: SchemeDocStaleView | null;
  applySchemeDocStale: (data: unknown) => void;
  rescanPlanMilestones: () => Promise<void>;
  /** zx_20261205_3 B1：手动刷新/同步后立即重载里程碑板（100ms 防抖）。 */
  reloadPlanMilestones: () => void;
  setMilestone: (m: string, status: 'pending' | 'doing' | 'done') => Promise<void>;
  bindLanding: (m: string, landingId: string, landingTitle?: string) => Promise<void>;
  linkPlan: (planTaskId: string | null) => Promise<void>;
  /** zx_20261202_7 S2：按方案文档建一个实施任务，并把它绑定到该里程碑（doing）。 */
  createImplTask: (m: string) => Promise<boolean>;
  /** zx_20261206_1 S18：「开始实施」批量建单（pending + 无落地任务；自然序串行）。 */
  startAllImplTasks: () => Promise<void>;
  batchBusy: boolean;
  batchProgress: string;
}

export function useMilestoneBoard(i: MilestoneBoardInputs): MilestoneBoard {
  const { taskId, projectId, reportLoad, reportAction, loadProject } = i;
  const [planMilestones, setPlanMilestones] = useState<MilestoneRow[]>([]);
  const [rescanBusy, setRescanBusy] = useState(false);
  const [rescanMsg, setRescanMsg] = useState('');
  const [createMsg, setCreateMsg] = useState('');
  // zx_20261208_1 D6：回执语气与文案同放——「已建 0 个」时界面必须一眼看见未建原因。
  const [createMsgTone, setCreateMsgTone] = useState<'info' | 'warn'>('info');
  const { schemeDocStale, applySchemeDocStale } = useSchemeDocStale();
  // 切任务时清掉上一单的建单回执，避免把 S0 的提示带到 S1。
  useEffect(() => { setCreateMsg(''); setCreateMsgTone('info'); }, [taskId]);
  const [projPlans, setProjPlans] = useState<Array<{ id: string; title: string; status: string }>>([]);
  const [planTick, setPlanTick] = useState(0);
  // zx_20261205_3 B1：100ms 防抖重载——引擎 finalize / GUI 同步 / 手动置状态都走同一事件。
  const reloadTimer = useRef<number | undefined>(undefined);
  const reloadPlanMilestones = useCallback(() => {
    if (reloadTimer.current !== undefined) window.clearTimeout(reloadTimer.current);
    reloadTimer.current = window.setTimeout(() => {
      reloadTimer.current = undefined;
      setPlanTick((x) => x + 1);
    }, 100);
  }, []);
  const { subscribe } = useActivity();
  useEffect(() => subscribe((e) => {
    if (e.type !== 'project.milestone_changed') return;
    const raw = e.raw as { planTaskId?: string; projectId?: string };
    if (raw.planTaskId) {
      if (taskId && raw.planTaskId !== taskId) return;
    } else if (raw.projectId) {
      if (projectId && raw.projectId !== projectId) return;
    } else {
      return;
    }
    reloadPlanMilestones();
  }), [subscribe, taskId, projectId, reloadPlanMilestones]);
  useEffect(() => () => {
    if (reloadTimer.current !== undefined) window.clearTimeout(reloadTimer.current);
  }, []);

  // B1 (2026-09-03_1): 方案里程碑加载 + 手动置状态(planTick 供绑定落地后本地重载)
  useEffect(() => {
    if (!taskId) return;
    let cancelled = false;
    invoke<{ milestones: MilestoneRow[] }>('plan:milestones', { planTaskId: taskId })
      .then((r) => { if (!cancelled && r) setPlanMilestones(Array.isArray(r.milestones) ? r.milestones : []); })
      .catch((e) => { if (!cancelled) reportLoad('方案里程碑', e); });
    return () => { cancelled = true; };
  }, [taskId, planTick]); // eslint-disable-line react-hooks/exhaustive-deps

  // zx_20260909 续跑: 加载同项目"方案(规划)任务"清单(关联方案候选 / 解析关联标题) + 同项目任务(方案面板"选落地任务"候选)
  useEffect(() => {
    if (!projectId) return;
    let cancelled = false;
    invoke<{ plans: Array<{ id: string; title: string; status: string }> }>('plan:projectPlans', { projectId })
      .then((r) => { if (!cancelled && r) setProjPlans(Array.isArray(r.plans) ? r.plans : []); })
      .catch((e) => { if (!cancelled) reportLoad('关联方案候选', e); });
    return () => { cancelled = true; };
  }, [projectId]); // eslint-disable-line react-hooks/exhaustive-deps

  // zx_20261127_11 B4「扫」：让已经完成的方案也能从界面把里程碑补登到板上。
  const rescanPlanMilestones = useCallback(async () => {
    if (!taskId || rescanBusy) return;
    setRescanBusy(true);
    setRescanMsg('');
    try {
      const r = await invoke<{ registered: string[]; linked: number; docCount: number; pruned?: string[] }>('plan:backfill', { planTaskId: taskId });
      const list = Array.isArray(r?.registered) ? r.registered : [];
      const linked = Number(r?.linked) || 0;
      const docCount = Number(r?.docCount) || 0;
      const pruned = Array.isArray(r?.pruned) ? r.pruned : [];
      // zx_20261130_3 M2「说得清」：按「有没有读到文档」分因——零文档 ≠ 文档无号，不再把两种情形合成一句。
      const prunedNote = pruned.length > 0 ? `；清理未声明 pending ${pruned.length} 个：${pruned.join('/')}` : '';
      setRescanMsg(list.length > 0
        ? `已扫描到 ${list.length} 枚里程碑：${list.join('/')}${linked > 0 ? `（自动关联落地 ${linked} 个）` : ''}${prunedNote}`
        : docCount === 0
          ? '本任务及其子任务均未挂任何方案文档，无法扫描里程碑——请先把方案文档登记为本任务或子任务的交付物后重扫'
          : `已扫描 ${docCount} 份方案文档，但未检出里程碑号：请在文档里用 M0–Mn 编号，或加一行「> 里程碑编号：S0–S4」后重扫`);
      setPlanTick((x) => x + 1);
    } catch (e) { reportAction(e); } finally { setRescanBusy(false); }
  }, [taskId, rescanBusy, reportAction]);

  const setMilestone = useCallback(async (m: string, status: 'pending' | 'doing' | 'done') => {
    if (!taskId) return;
    setPlanMilestones((prev) => prev.map((x) => (x.milestone === m ? { ...x, status } : x)));
    try { await invoke('plan:milestoneSet', { planTaskId: taskId, milestone: m, status }); } catch (e) { reportAction(e); }
  }, [taskId, reportAction]);

  // zx_20260909 续跑: 关联/解除方案(scheme_ref.plan_task_id 写于本任务; 子任务创建继承; finalize/动工自动落地)
  const linkPlan = useCallback(async (planTaskId: string | null) => {
    if (!taskId) return;
    try { await invoke('plan:linkPlan', { taskId, planTaskId }); } catch (e) { reportAction(e); }
    await loadProject();
  }, [taskId, reportAction, loadProject]);

  // 方案面板: 手动"选落地任务"(同项目任意任务, 不限于子任务) → 置 done + 绑定 implemented
  const bindLanding = useCallback(async (m: string, landingId: string, landingTitle?: string) => {
    if (!taskId || !landingId) return;
    try {
      await invoke('plan:milestoneSet', { planTaskId: taskId, milestone: m, status: 'done', implementedByTaskId: landingId });
      // zx_20261130_5 S6-c：绑定成功后**就地乐观更新**（旧实现只发 IPC，不刷新本地行，
      //   界面要退出重进才看到落地任务/已落地状态）。随后 planTick 再向服务端取一次真值。
      setPlanMilestones((prev) => prev.map((x) => (x.milestone === m
        ? { ...x, status: 'done', implemented_by_task_id: landingId, ...(landingTitle ? { implemented_title: landingTitle } : {}) }
        : x)));
      setPlanTick((x) => x + 1);
    } catch (e) { reportAction(e); }
  }, [taskId, reportAction]);

  // zx_20261202_7 S2：方案板「新建实施任务」——简报从方案文档抽，创建走既有 `task:create`；
  //   成功后立即置 doing + 绑定实施任务，防同一里程碑重复建单。
  // zx_20261206_1 S18：抽成单条核心，单条按钮与「开始实施」批量按钮走**同一条**判据。
  type CreateOneResult =
    | { kind: 'created'; milestone: string; id: string; title: string; depIds: string[]; notes: string[] }
    | { kind: 'skipped'; milestone: string; reason: string }
    | { kind: 'failed'; milestone: string; error: string };
  const createOneImplTask = useCallback(async (m: string, implOf: (ms: string) => string | null): Promise<CreateOneResult> => {
    if (!taskId || !projectId) return { kind: 'failed', milestone: m, error: '缺少任务或项目' };
    try {
      const brief = await invoke<{
        title: string; description: string; acceptance?: string; dependsOn?: string[];
        /** F6：main 回传的候选裁决诊断——拒建时如实告诉用户“取的是哪份文档、候选几份、缺什么”。 */
        pickedDoc?: string; docCount?: number; candidateDocs?: string[]; missingAcceptance?: boolean; acceptanceSource?: string;
      }>('plan:milestoneBrief', { planTaskId: taskId, milestone: m });
      // zx_20261204_10 S2：空判据不建单——否则又会出现“任务已完成、验收永远判不了”的九单同款。
      //   拒绝理由写进可见回执（`createMsg`），用户知道下一步该补什么。
      const refusal = implBriefRefusal(brief.acceptance);
      if (refusal) {
        // F6：补候选诊断。不同模型/不同轮次的方案文档格式差异大，只说“缺判据”无法定位是哪份文档遮住了定稿。
        const diag = brief.pickedDoc
          ? `（取文档 ${brief.pickedDoc}${brief.docCount ? `；候选 ${brief.docCount} 份` : ''}${brief.acceptanceSource ? `；判据来源 ${brief.acceptanceSource}` : ''}）`
          : '';
        return { kind: 'skipped', milestone: m, reason: `${refusal}${diag}` };
      }
      // A_20261205_5：前置里程碑必须先有落地任务，才允许建本任务。
      //   引擎此前不继承依赖：S3 于 07:39 先于 S2 建单并立刻开跑（依赖只在 description 散文里）。
      // zx_20261206_1 S18：批量时 `implOf` 读**本批已建**的实时映射（不是初始板快照），
      //   否则同批 S10→S11 会因 S10 尚未进 state 而误判“前置未建”。
      const depMs = Array.from(new Set((brief.dependsOn ?? []).map((x) => String(x || '').trim()).filter((x) => x && x !== m)));
      // zx_20261218_13 B4（M-17）：收口/最终里程碑若解析出空依赖（方案还有其它里程碑），默认不直接建单
      //   （S8 旧病：空 depends_on 被调度器当无依赖立刻拉起）；需显式确认才落单。
      const otherMilestones = planMilestones.filter((x) => x.milestone !== m).length;
      const depGuard = finalMilestoneDepGuard({ milestone: m, title: brief.title, dependsOn: depMs, otherMilestoneCount: otherMilestones });
      if (depGuard.block) {
        const proceed = await confirmDialog({
          title: `${depGuard.reason}\n\n仍要按「无前置依赖」创建吗？`,
        });
        if (!proceed) return { kind: 'skipped', milestone: m, reason: depGuard.reason || '收口里程碑空依赖，已取消建单' };
      }
      const depIds = depMs.map((d) => String(implOf(d) || '').trim());
      const missingDep = depMs.filter((_d, i) => !depIds[i]);
      if (missingDep.length > 0) {
        return { kind: 'skipped', milestone: m, reason: `前置 ${missingDep.join('、')} 尚未建实施任务` };
      }
      // zx_20261203_4 S1：实施任务挂到方案任务下（第 6 参 parentTaskId），既保留 scheme_ref，又继承岗位。
      // zx_20261217_2 热修（M-17）：依赖随建单一并写入（原子落库），不再等建单后 update——防调度 1s 窗口抢跑。
      const created = await tasks.create(
        projectId, brief.title, brief.description, 0, brief.acceptance || undefined,
        taskId, taskId, newClientRequestId(),
        undefined, undefined, undefined,
        depIds.filter(Boolean).length > 0 ? { depends_on: depIds.filter(Boolean).join(',') } : undefined,
      );
      const receipt = created as {
        parentCompleted?: boolean;
        hint?: string;
        positionHint?: string;
        positionSuggestion?: { name?: string };
      };
      const notes: string[] = [];
      if (receipt.parentCompleted && receipt.hint) notes.push(receipt.hint);
      if (receipt.positionSuggestion?.name) notes.push(`建议岗位：${receipt.positionSuggestion.name}（可在任务详情采纳）`);
      else if (receipt.positionHint) notes.push(receipt.positionHint);
      const newId = String((created as { id?: unknown }).id ?? '');
      if (!newId) return { kind: 'failed', milestone: m, error: '创建实施任务失败：未返回任务 ID' };
      // A_20261205_5：依赖写进 `depends_on`（调度器 `hasUnmetDependencies` 据此让路），
      //   而不是只留在 description 散文里。写失败如实回执，但仍保留已建任务。
      const depIdsToWrite = depIds.filter(Boolean);
      if (depIdsToWrite.length > 0) {
        try {
          await tasks.update(newId, { depends_on: depIdsToWrite.join(',') });
        } catch (e) {
          notes.push(`依赖写入失败——请在任务详情「前置依赖」里手工补 ${depMs.join('、')}（${(e as Error)?.message || String(e)}）`);
        }
      }
      try {
        // zx_20261208_6 S2-4：建单只登 pending；实际开跑由 exec-claim 置 doing（避免无依赖者未跑就显示"进行中"）。
        await invoke('plan:milestoneSet', { planTaskId: taskId, milestone: m, status: 'pending', implementedByTaskId: newId });
      } catch (e) {
        notes.push(`里程碑状态同步失败（${(e as Error)?.message || String(e)}）`);
      }
      return { kind: 'created', milestone: m, id: newId, title: brief.title, depIds: depIdsToWrite, notes };
    } catch (e) {
      return { kind: 'failed', milestone: m, error: (e as Error)?.message || String(e) };
    }
  }, [taskId, projectId, planMilestones]);

  const applyCreated = useCallback((r: Extract<CreateOneResult, { kind: 'created' }>): void => {
    // 就地乐观更新：任务已真实创建，行应立即从“待实施”变“进行中 + 落地任务”。
    setPlanMilestones((prev) => prev.map((x) => (x.milestone === r.milestone
      ? { ...x, status: 'pending', implemented_by_task_id: r.id, implemented_title: r.title }
      : x)));
  }, []);

  const createImplTask = useCallback(async (m: string) => {
    if (!taskId || !projectId) return false;
    setCreateMsg('');
    setCreateMsgTone('info');
    const implOf = (ms: string): string | null => planMilestones.find((x) => x.milestone === ms)?.implemented_by_task_id ?? null;
    const r = await createOneImplTask(m, implOf);
    if (r.kind === 'skipped') { setCreateMsg(`${m}：${r.reason}`); setCreateMsgTone('warn'); return false; }
    if (r.kind === 'failed') { reportAction(new Error(r.error)); setCreateMsg(`${m}：${r.error}`); setCreateMsgTone('warn'); return false; }
    if (r.notes.length > 0) setCreateMsg(`${m}：${r.notes.join('；')}`);
    applyCreated(r);
    setPlanTick((x) => x + 1);
    await loadProject();
    return true;
  }, [taskId, projectId, planMilestones, createOneImplTask, applyCreated, loadProject, reportAction]);

  const [batchBusy, setBatchBusy] = useState(false);
  const [batchProgress, setBatchProgress] = useState('');
  // zx_20261206_1 S18：一次性为所有「待实施 + 无落地任务」的里程碑建单。
  //   逐条串行（依赖需要前序新 id），每条复用 `createOneImplTask` 的判据；部分失败不静默。
  const startAllImplTasks = useCallback(async () => {
    // F6：缺上下文不再静默 return——旧行为让“点了没反应”与“建单失败”看起来一模一样。
    if (!taskId || !projectId) {
      setCreateMsgTone('warn');
      setCreateMsg('缺少任务或项目上下文，无法建实施任务——请刷新任务详情后重试。');
      return;
    }
    if (batchBusy) return;
    const targets = planBatchTargets(planMilestones);
    if (targets.length === 0) {
      setCreateMsgTone('warn');
      setCreateMsg('没有待实施的里程碑（全部已完成/进行中，或已有落地任务）——本次未建任何任务。');
      return;
    }
    if (!(await confirmDialog({
      title: '开始实施',
      // zx_20261212_2 B10（F2/F5）：确认前先说清「会逐条校验、可能跳过」，以及时段外会先搁置——
      //   旧文案宣告“将创建 N 个”，实际可能建 0 个，用户点完以为在跑。
      body: `将按方案顺序尝试创建 ${targets.length} 个实施任务：${targets.join('、')}。\n确认后逐条校验：空判据、缺前置依赖或建单失败的会被跳过，并在回执里逐条说明；已有落地任务的里程碑不会被重复建单。\n若当前不在项目活跃时段，建出的任务会先搁置（手点「执行」可立即启动）。`,
    }))) return;
    setBatchBusy(true);
    setCreateMsg('');
    setCreateMsgTone('info');
    const implMap = new Map<string, string>();
    for (const row of planMilestones) {
      if (row.implemented_by_task_id) implMap.set(row.milestone, row.implemented_by_task_id);
    }
    const created: string[] = [];
    const skipped: string[] = [];
    const failed: string[] = [];
    try {
      for (let i = 0; i < targets.length; i++) {
        const m = targets[i]!;
        setBatchProgress(`建单中 ${i + 1}/${targets.length}…`);
        const r = await createOneImplTask(m, (ms) => implMap.get(ms) ?? null);
        if (r.kind === 'created') {
          created.push(m);
          implMap.set(m, r.id);
          applyCreated(r);
        } else if (r.kind === 'skipped') {
          skipped.push(`${m}（${r.reason}）`);
        } else {
          failed.push(`${m}（${r.error}）`);
        }
      }
    } finally {
      setBatchBusy(false);
      setBatchProgress('');
      const parts: string[] = [`已建 ${created.length} 个${created.length > 0 ? `：${created.join('、')}` : ''}`];
      if (skipped.length > 0) parts.push(`跳过 ${skipped.length} 个：${skipped.join('；')}`);
      if (failed.length > 0) parts.push(`失败 ${failed.length} 个：${failed.join('；')}`);
      // F6：0 建出时把**第一条根因**置顶。级联全拒的表象是“7 条都失败”，真因往往只有第一条；
      //   不置顶的话用户会以为要逐个补，实际只需修第一条。
      if (created.length === 0) {
        const first = skipped[0] ?? failed[0] ?? '';
        if (first) parts.unshift(`根因：${first}`);
        if (skipped.length > 1) parts.push(`其余 ${skipped.length - 1} 条多为「前置未建」的级联跳过——修好首条后重试即可`);
      }
      // D6：一条都没建出来（目标非空但全被拒）必须显著——原因已逐条列出，语气切 warn 让界面加亮。
      setCreateMsgTone(created.length === 0 ? 'warn' : 'info');
      setCreateMsg(parts.join('；'));
      setPlanTick((x) => x + 1);
      await loadProject();
    }
  }, [taskId, projectId, batchBusy, planMilestones, createOneImplTask, applyCreated, loadProject]);

  return { planMilestones, projPlans, rescanBusy, rescanMsg, createMsg, createMsgTone, schemeDocStale, applySchemeDocStale, rescanPlanMilestones, reloadPlanMilestones, setMilestone, bindLanding, linkPlan, createImplTask, startAllImplTasks, batchBusy, batchProgress };
}
