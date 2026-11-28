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
import { invoke } from '../lib/ipc';

export interface MilestoneRow { milestone: string; status: string; implemented_by_task_id?: string | null; landing_task_id?: string | null }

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
  projTasks: Array<{ id: string; title: string; status: string }>;
  rescanBusy: boolean;
  rescanMsg: string;
  rescanPlanMilestones: () => Promise<void>;
  setMilestone: (m: string, status: 'pending' | 'doing' | 'done') => Promise<void>;
  bindLanding: (m: string, landingId: string) => Promise<void>;
  linkPlan: (planTaskId: string | null) => Promise<void>;
}

export function useMilestoneBoard(i: MilestoneBoardInputs): MilestoneBoard {
  const { taskId, projectId, reportLoad, reportAction, loadProject } = i;
  const [planMilestones, setPlanMilestones] = useState<MilestoneRow[]>([]);
  const [rescanBusy, setRescanBusy] = useState(false);
  const [rescanMsg, setRescanMsg] = useState('');
  const [projPlans, setProjPlans] = useState<Array<{ id: string; title: string; status: string }>>([]);
  const [projTasks, setProjTasks] = useState<Array<{ id: string; title: string; status: string }>>([]);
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

  useEffect(() => {
    if (!taskId || planMilestones.length === 0) return;
    let cancelled = false;
    invoke<{ tasks: Array<{ id: string; title: string; status: string }> }>('plan:projectTasks', { planTaskId: taskId })
      .then((r) => { if (!cancelled && r) setProjTasks(Array.isArray(r.tasks) ? r.tasks : []); })
      .catch((e) => { if (!cancelled) reportLoad('落地任务候选', e); });
    return () => { cancelled = true; };
  }, [taskId, projectId, planMilestones.length]); // eslint-disable-line react-hooks/exhaustive-deps

  // zx_20261127_11 B4「扫」：让已经完成的方案也能从界面把里程碑补登到板上。
  const rescanPlanMilestones = useCallback(async () => {
    if (!taskId || rescanBusy) return;
    setRescanBusy(true);
    setRescanMsg('');
    try {
      const r = await invoke<{ registered: string[]; linked: number }>('plan:backfill', { planTaskId: taskId });
      const list = Array.isArray(r?.registered) ? r.registered : [];
      const linked = Number(r?.linked) || 0;
      setRescanMsg(list.length > 0
        ? `已扫描到 ${list.length} 枚里程碑：${list.join('/')}${linked > 0 ? `（自动关联落地 ${linked} 个）` : ''}`
        : '本文档未检出里程碑号：请在方案里用 M0–Mn 编号，或在文档里加一行「> 里程碑编号：S0–S4」后重扫');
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
  const bindLanding = useCallback(async (m: string, landingId: string) => {
    if (!taskId || !landingId) return;
    try { await invoke('plan:milestoneSet', { planTaskId: taskId, milestone: m, status: 'done', implementedByTaskId: landingId }); }
    catch (e) { reportAction(e); }
  }, [taskId, reportAction]);

  return { planMilestones, projPlans, projTasks, rescanBusy, rescanMsg, rescanPlanMilestones, setMilestone, bindLanding, linkPlan };
}
