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
import { useCallback, useEffect, useState } from 'react';
import { invoke, tasks, newClientRequestId } from '../lib/ipc';
import { implBriefRefusal } from '../lib/milestone-brief-guard';
import { useSchemeDocStale, type SchemeDocStaleView } from './useSchemeDocStale';

export interface MilestoneRow {
  milestone: string;
  status: string;
  implemented_by_task_id?: string | null;
  landing_task_id?: string | null;
  implemented_title?: string | null;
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
  /** zx_20261203_4 S5：题面快照 stale（状态与读写一起挂在本 hook，避免页面行数膨胀）。 */
  schemeDocStale: SchemeDocStaleView | null;
  applySchemeDocStale: (data: unknown) => void;
  rescanPlanMilestones: () => Promise<void>;
  setMilestone: (m: string, status: 'pending' | 'doing' | 'done') => Promise<void>;
  bindLanding: (m: string, landingId: string, landingTitle?: string) => Promise<void>;
  linkPlan: (planTaskId: string | null) => Promise<void>;
  /** zx_20261202_7 S2：按方案文档建一个实施任务，并把它绑定到该里程碑（doing）。 */
  createImplTask: (m: string) => Promise<boolean>;
}

export function useMilestoneBoard(i: MilestoneBoardInputs): MilestoneBoard {
  const { taskId, projectId, reportLoad, reportAction, loadProject } = i;
  const [planMilestones, setPlanMilestones] = useState<MilestoneRow[]>([]);
  const [rescanBusy, setRescanBusy] = useState(false);
  const [rescanMsg, setRescanMsg] = useState('');
  const [createMsg, setCreateMsg] = useState('');
  const { schemeDocStale, applySchemeDocStale } = useSchemeDocStale();
  // 切任务时清掉上一单的建单回执，避免把 S0 的提示带到 S1。
  useEffect(() => { setCreateMsg(''); }, [taskId]);
  const [projPlans, setProjPlans] = useState<Array<{ id: string; title: string; status: string }>>([]);
  const [planTick, setPlanTick] = useState(0);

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
      const r = await invoke<{ registered: string[]; linked: number; docCount: number }>('plan:backfill', { planTaskId: taskId });
      const list = Array.isArray(r?.registered) ? r.registered : [];
      const linked = Number(r?.linked) || 0;
      const docCount = Number(r?.docCount) || 0;
      // zx_20261130_3 M2「说得清」：按「有没有读到文档」分因——零文档 ≠ 文档无号，不再把两种情形合成一句。
      setRescanMsg(list.length > 0
        ? `已扫描到 ${list.length} 枚里程碑：${list.join('/')}${linked > 0 ? `（自动关联落地 ${linked} 个）` : ''}`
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
  const createImplTask = useCallback(async (m: string) => {
    if (!taskId || !projectId) return false;
    setCreateMsg('');
    try {
      const brief = await invoke<{ title: string; description: string; acceptance?: string }>('plan:milestoneBrief', { planTaskId: taskId, milestone: m });
      // zx_20261204_10 S2：空判据不建单——否则又会出现“任务已完成、验收永远判不了”的九单同款。
      //   拒绝理由写进可见回执（`createMsg`），用户知道下一步该补什么。
      const refusal = implBriefRefusal(brief.acceptance);
      if (refusal) {
        setCreateMsg(`${m}：${refusal}`);
        return false;
      }
      // zx_20261203_4 S1：实施任务挂到方案任务下（第 6 参 parentTaskId），既保留 scheme_ref，又继承岗位。
      const created = await tasks.create(
        projectId, brief.title, brief.description, 0, brief.acceptance || undefined,
        taskId, taskId, newClientRequestId(),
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
      if (notes.length > 0) setCreateMsg(`${m}：${notes.join('；')}`);
      const newId = String((created as { id?: unknown }).id ?? '');
      if (!newId) { reportAction(new Error('创建实施任务失败：未返回任务 ID')); return false; }
      try {
        await invoke('plan:milestoneSet', { planTaskId: taskId, milestone: m, status: 'doing', implementedByTaskId: newId });
      } catch (e) { reportAction(e); }
      // 就地乐观更新：任务已真实创建，行应立即从“待实施”变“进行中 + 落地任务”。
      setPlanMilestones((prev) => prev.map((x) => (x.milestone === m
        ? { ...x, status: 'doing', implemented_by_task_id: newId, implemented_title: brief.title }
        : x)));
      setPlanTick((x) => x + 1);
      await loadProject();
      return true;
    } catch (e) {
      reportAction(e);
      return false;
    }
  }, [taskId, projectId, reportAction, loadProject]);

  return { planMilestones, projPlans, rescanBusy, rescanMsg, createMsg, schemeDocStale, applySchemeDocStale, rescanPlanMilestones, setMilestone, bindLanding, linkPlan, createImplTask };
}
