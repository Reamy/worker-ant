/**
 * zx_20261205_3「停」：预算硬停前的**一步收尾宽限**判据。
 *
 * 病根（S1 `661b4022`）：策略在写完最后一个文件后 11ms 硬停，差一步 finalize/验收；
 * band 4/5 本来就有「禁探索 → 只留产出 → finalize」的体面收尾，但策略硬停绕过了它。
 *
 * 判据：开关开 + 本任务**还没用过**宽限 + 本轮已有真实产出（write/edit/交付物）⇒ 给一步；
 * 下一步仍超预算则硬停。无产出 ⇒ 不空转，直接停。
 *
 * 纯函数、零依赖，供 exec-step 与受控回归直跑。
 */
export function shouldGraceFinalize(input: {
  enabled: boolean;
  graceUsed: boolean;
  hasOutputs: boolean;
}): boolean {
  return input.enabled && !input.graceUsed && input.hasOutputs;
}

/** 宽限只允许一次；写在任务 context 里，跨步/跨 run 可审计。 */
export const BUDGET_GRACE_CTX_KEY = 'budget_grace_used';
