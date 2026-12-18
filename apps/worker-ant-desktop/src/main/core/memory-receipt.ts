/**
 * zx_20261218_12 S1「任务记忆回执：收口那一刻问一句」的**零依赖**判据与词表。
 *
 * 为什么单列一个零依赖文件：
 *   · renderer（`TaskInjectionBillCard.tsx`）要消费「回执姿态」的纯判据 —— 若直引
 *     `memory-injection-stats.ts`，会把 `team-gate` / `license` 等主进程依赖一并拖进渲染包；
 *   · main 侧 `memory-injection-stats.ts` 的 `listTaskInjectedMemories` 与 `task-notice.ts`
 *     也读同一份判据/截断尺 —— 只此一处实现，不另抄第二份（维特根斯坦·意义即用法）。
 *
 * 边界（方案 §4.2#5）：本文件**不含**任何词表/判据改动 —— `MEMORY_FEEDBACK_VERDICTS`
 * 仍是 `['helped','misled']`（在 `memory-feedback.ts`，本文件不碰）；`FEEDBACK_COOLDOWN_HOURS=24`
 * 与 `FEEDBACK_GATE_STREAK=3` 同样一字不动。这里只决定「什么时候呈回执」「正文怎么截」。
 */

/**
 * 回执姿态的**唯一**状态判据：只有任务进入终态 `completed` / `failed` 才问「记忆有没有用」。
 *
 * `archived` 不算（归档不是收口那一瞬）；`run_in_progress` / `paused` / `pending` / 空串
 * 一律 false —— 不打扰未收口的任务（方案 §4.1 / §4.2#3）。
 */
export const MEMORY_RECEIPT_STATUSES = ['completed', 'failed'] as const;

/** 该任务状态是否应呈「回执」姿态（纯函数；缺省/未知 ⇒ false，不猜）。 */
export function isTaskMemoryReceiptStatus(status: string | null | undefined): boolean {
  return !!status && (MEMORY_RECEIPT_STATUSES as readonly string[]).includes(status);
}

/** 回执清单默认条数（Top 5：够看完，不铺满一屏）。 */
export const TASK_INJECTED_MEMORY_DEFAULT_LIMIT = 5;

/** 记忆正文摘要的最大字数（含省略号）；超过即截。 */
export const INJECTED_MEMORY_EXCERPT_MAX = 60;

/** 回执清单的单条（供「回执」列表与 IM 的 N 条共用同一形状）。 */
export interface InjectedMemoryItem {
  /** `wa_context_injections.ref_id`（= `wa_memories.id`）。 */
  memoryId: string;
  /** 正文截断后的摘要（≤ `INJECTED_MEMORY_EXCERPT_MAX` 字）。 */
  excerpt: string;
  /** 注入时的估算 token（排序键：降序）。 */
  estTokens: number;
}

/**
 * `listTaskInjectedMemories` 的返回形状。
 * `readable:false` = 旧库缺表 / 查询失败 —— **不把读不到当 0 条**（此时 `total` 只是占位 0，
 * 调用方必须先看 `readable`）。
 */
export interface TaskInjectedMemories {
  readable: boolean;
  /** 全量注入条数（供 IM「本次注入记忆 N 条」用，不是只 Top N）。 */
  total: number;
  items: InjectedMemoryItem[];
}

/**
 * 记忆正文 → 摘要：空白折叠后截 `max` 字（超长时末位留省略号，总长仍 ≤ `max`）。
 * 空/非串 ⇒ 空串（不编占位文字）。
 */
export function memoryExcerptOf(content: unknown, max: number = INJECTED_MEMORY_EXCERPT_MAX): string {
  const limit = Number.isFinite(max) && max > 0 ? Math.floor(max) : INJECTED_MEMORY_EXCERPT_MAX;
  const text = String(content ?? '').replace(/\s+/g, ' ').trim();
  if (text.length <= limit) return text;
  return `${text.slice(0, Math.max(0, limit - 1))}…`;
}
