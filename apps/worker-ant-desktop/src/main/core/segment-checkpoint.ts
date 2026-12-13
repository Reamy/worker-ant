/**
 * zx_20261205_4 B2/C1「段」：**分段检查点**的纯判据。
 *
 * 病根：4M 预算只够 ~45–50 个重工具步，而 max_steps 给 75/80/88；
 *   一个 run 跑满会二次放大 token。到阈值就提示"先收口本段"，
 *   把剩余工作交给里程碑/子任务，而不是在同一个 run 里硬跑满。
 *
 * 判据（先到先算）：
 *   · 普通任务：步数 ≥ 60% maxSteps，或真实 token ≥ 50% maxTokens；
 *   · 规划任务（plan_profile）：步数 ≥ 20（且不超过 maxSteps），或 token ≥ min(2M, 50% maxTokens)。
 *
 * 纯函数、零依赖；是否真的收窄工具/写会话由 exec-step 接线。
 */
export interface SegmentCheckpointInput {
  enabled: boolean;
  planProfile: boolean;
  stepCount: number;
  maxSteps: number;
  tokensUsed: number;
  maxTokens: number;
  alreadyAdvised?: boolean;
}

export interface SegmentCheckpointVerdict {
  hit: boolean;
  reason: 'steps' | 'tokens' | null;
  /** 人话阈值（如 `36/60 步` / `2.0M/4.0M token`）。 */
  label: string;
}

export function segmentCheckpointVerdict(input: SegmentCheckpointInput): SegmentCheckpointVerdict {
  if (!input.enabled || input.alreadyAdvised) return { hit: false, reason: null, label: '' };
  const steps = Math.max(0, Number(input.stepCount) || 0);
  const maxSteps = Math.max(0, Number(input.maxSteps) || 0);
  const tokens = Math.max(0, Number(input.tokensUsed) || 0);
  const maxTokens = Math.max(0, Number(input.maxTokens) || 0);
  const stepThreshold = input.planProfile
    ? Math.max(1, Math.min(20, maxSteps > 0 ? maxSteps : 20))
    : Math.max(1, Math.ceil(maxSteps * 0.6));
  if (maxSteps > 0 && steps >= stepThreshold) {
    return { hit: true, reason: 'steps', label: `${steps}/${stepThreshold} 步` };
  }
  const tokenThreshold = input.planProfile
    ? Math.min(2_000_000, maxTokens > 0 ? Math.floor(maxTokens / 2) : 2_000_000)
    : (maxTokens > 0 ? Math.floor(maxTokens / 2) : 0);
  if (tokenThreshold > 0 && tokens >= tokenThreshold) {
    const fmt = (n: number): string => `${Math.round(n / 100_000) / 10}M`;
    return { hit: true, reason: 'tokens', label: `${fmt(tokens)}/${fmt(tokenThreshold)} token` };
  }
  return { hit: false, reason: null, label: '' };
}
