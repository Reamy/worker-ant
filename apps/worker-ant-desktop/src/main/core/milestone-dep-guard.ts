/**
 * zx_20261218_13 B4（M-17）：里程碑建单的「收口任务空依赖」防误跑纯判据（零依赖，renderer 可直引）。
 *
 * 病根（zx_20261218_12 监控）：S8（S_final 收口）因依赖解析失败得到 `dependsOn=[]`，被调度器当
 *   无依赖立刻拉起（此时 S1 还 paused）——串行链被打破。
 * 口径：标题/号看起来是**收口/最终/全量回归**里程碑，且方案还有其它里程碑，却解析不出任何前置依赖
 *   ⇒ 返回 `block:true`（建单前必须人工显式确认，默认不直接建）；
 *   普通里程碑（无收口字样）或确实只有一个里程碑 ⇒ 不拦（不误伤真实无依赖场景）。
 */
export interface FinalMilestoneDepGuardInput {
  milestone: string;
  title: string;
  dependsOn: readonly string[];
  /** 方案板上**除本里程碑外**的其它里程碑数量（>0 才说明应有前置）。 */
  otherMilestoneCount: number;
}

export interface FinalMilestoneDepGuardResult {
  block: boolean;
  reason?: string;
}

const FINAL_HINT_RE = /s_?final|收口|收尾|全量回归/i;

export function finalMilestoneDepGuard(input: FinalMilestoneDepGuardInput): FinalMilestoneDepGuardResult {
  const deps = (input.dependsOn ?? []).map((x) => String(x ?? '').trim()).filter(Boolean);
  if (deps.length > 0) return { block: false };
  if (Number(input.otherMilestoneCount) <= 0) return { block: false };
  if (!FINAL_HINT_RE.test(`${String(input.milestone ?? '')} ${String(input.title ?? '')}`)) return { block: false };
  return {
    block: true,
    reason: `「${String(input.milestone ?? '')}」看起来是收口/最终里程碑，却未解析出前置依赖（方案还有 ${Number(input.otherMilestoneCount)} 个里程碑）——请先检查方案依赖写法（**依赖**：… / 排期表「依赖」列），修正后重新扫描；若确为无依赖，需明确确认后再建单`,
  };
}
