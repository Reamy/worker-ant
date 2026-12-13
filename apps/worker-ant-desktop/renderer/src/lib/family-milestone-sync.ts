/**
 * zx_20261205_3「见」：族同步里程碑的**名实判据**（纯函数，renderer 可直引）。
 *
 * 病根（S1 `661b4022`）：按钮叫「族验收通过」，实际只看 `status=completed && score>=60`，
 * 不看验收账；S1 的 `goal_evidence=none`、没有 `acceptance_check`，仍会被标 done。
 *
 * 三态：
 *   · direct：有验收凭据（passed / passed_with_waivers）⇒ 可直接同步；
 *   · needs_confirm：已完成且未失败，但**无验收账** ⇒ 先问人，确认后才同步；
 *   · skip：未完成 / 验收失败 / 低质（<60）⇒ 不同步。
 */
export type FamilyMilestoneSyncVerdict = 'direct' | 'needs_confirm' | 'skip';

export interface FamilyMilestoneChildLike {
  id: string;
  title?: string | null;
  status?: string | null;
  score?: number | null;
  goalEvidence?: string | null;
  acceptanceSource?: string | null;
}

export function familyMilestoneSyncVerdict(c: FamilyMilestoneChildLike): FamilyMilestoneSyncVerdict {
  if (c.status !== 'completed') return 'skip';
  const evidence = String(c.goalEvidence ?? '');
  if (evidence === 'acceptance_passed' || evidence === 'acceptance_passed_with_waivers') return 'direct';
  if (evidence === 'acceptance_failed') return 'skip';
  if (typeof c.score === 'number' && c.score < 60) return 'skip';
  return 'needs_confirm';
}

export interface FamilyMilestoneSyncPlan {
  direct: FamilyMilestoneChildLike[];
  needsConfirm: FamilyMilestoneChildLike[];
  skip: FamilyMilestoneChildLike[];
}

export function familyMilestoneSyncPlan(children: readonly FamilyMilestoneChildLike[]): FamilyMilestoneSyncPlan {
  const plan: FamilyMilestoneSyncPlan = { direct: [], needsConfirm: [], skip: [] };
  for (const c of children) {
    const v = familyMilestoneSyncVerdict(c);
    if (v === 'direct') plan.direct.push(c);
    else if (v === 'needs_confirm') plan.needsConfirm.push(c);
    else plan.skip.push(c);
  }
  return plan;
}

export interface FamilyMilestoneRow {
  plan_task_id: string;
  milestone: string;
  status: string;
}

export interface FamilyMilestoneSyncDeps {
  children: readonly FamilyMilestoneChildLike[];
  loadMilestones: (childId: string) => Promise<FamilyMilestoneRow[]>;
  setMilestone: (args: { planTaskId: string; milestone: string; status: 'done'; implementedByTaskId: string; note?: string }) => Promise<unknown>;
  confirm: (title: string) => Promise<boolean>;
  onError: (e: unknown) => void;
  reload: () => void;
  refreshChildren: () => void;
  onMessage: (msg: string) => void;
}

/**
 * 族同步的执行体：先判名实（有验收才 direct；无验收先 confirm），逐子逐里程碑写 done，
 * 最后重载板 + 刷新子任务 + 回执。抽到 lib 是为了让页面只留一个薄包装（受控行数棘轮）。
 */
export async function runFamilyMilestoneSync(deps: FamilyMilestoneSyncDeps): Promise<void> {
  const plan = familyMilestoneSyncPlan(deps.children);
  if (plan.direct.length === 0 && plan.needsConfirm.length === 0) {
    deps.onMessage('没有可同步的已完成子任务');
    return;
  }
  if (plan.needsConfirm.length > 0) {
    const names = plan.needsConfirm.map((c) => c.title || c.id.slice(0, 8)).join('、');
    const ok = await deps.confirm(`${names} 未验收（无验收账）。仍要把对应里程碑标 done 吗？\n\n确认后会写入「未验收手动同步」留痕。`);
    if (!ok) return;
  }
  const synced: string[] = [];
  for (const ch of [...plan.direct, ...plan.needsConfirm]) {
    try {
      const milestones = await deps.loadMilestones(ch.id);
      for (const m of milestones) {
        const note = familyMilestoneSyncVerdict(ch) === 'needs_confirm' ? '未验收手动同步（用户确认）' : undefined;
        await deps.setMilestone({
          planTaskId: m.plan_task_id,
          milestone: m.milestone,
          status: 'done',
          implementedByTaskId: ch.id,
          ...(note ? { note } : {}),
        });
        synced.push(m.milestone);
      }
    } catch (e) {
      deps.onError(e);
    }
  }
  deps.reload();
  deps.refreshChildren();
  deps.onMessage(synced.length > 0 ? `已同步 ${synced.length} 枚里程碑：${synced.join('、')}` : '没有可同步的里程碑');
}
