/**
 * zx_20261029_3 M4「列表层四个账说清」的**判据唯一真源**（纯函数，零 React）。
 *
 * 列表一行只贴一个账徽标（互斥优先级：未设验收 > 验收未过 > 待你回复 > 自动派生），
 * 外加「★ 旁自评小字」——两处都按 `completion_quality.via` 的来路分。
 *
 * 抽到 `lib/` 是为了**可喂标本**：受控回归能用正/反标本直接跑判断，
 * 而不是拿 grep 冒充"四个徽标都验过"（本仓反复踩过的"断言名冒充覆盖面"）。
 */

// zx_20261118_2 M7「标」：分数来路的判据在零依赖的 main 模块一处（通知/列表/详情同引）。
// zx_20261204_9 S3：`qualityLabel` 同源转出——成果页/交付单/完成摘要统一“自评 / 质量”文案，
//   页面不另写 `via === 'finalize_task'`（renderer 仍不直接 import main 链的其它模块）。
// zx_20261208_5 S1「双栏」：自评 / 引擎复算两把尺并排——口径在 `core/quality-recompute.ts`、
//   措辞在 `core/quality-label.ts`，本层同样**只取不写**（不自己判 `via`、不自己算差值）。
import { isSelfAssessedQualityVia, qualityLabel, qualityPairLabel } from '../../../src/main/core/quality-label.js';
import { deriveQualityPair } from '../../../src/main/core/quality-recompute.js';
// zx_20261223_1 S1「等待可见与轻提醒」：「已等多久」的**格式化唯一真源**（详情页等待区块同引它）。
//   放在 main 侧零依赖纯模块里 ⇒ 渲染层跨 root 直接引（同 `settings-bool.js` 范式），不写第二套格式。
import { awaitingWaitingText } from '../../../src/main/core/awaiting-clock.js';
export { qualityLabel, qualityPairLabel, deriveQualityPair };

export interface TaskBadgeView {
  status: string;
  acc_total?: number | null;
  acc_passed?: number | null;
  context_digest?: string | null;
}

export interface BadgeSpec {
  text: string;
  cls: string;
  title: string;
}

function ctxOf(t: TaskBadgeView): Record<string, unknown> {
  try { return JSON.parse(t.context_digest || '{}') as Record<string, unknown>; } catch { return {}; }
}

/** paused 且带 awaiting_input / pending_approval = 在等用户回复/审批（不是手动暂停）。 */
export function isAwaitingReplyTask(t: TaskBadgeView): boolean {
  if (t.status !== 'paused') return false;
  const c = ctxOf(t);
  return !!(c.awaiting_input || c.pending_approval);
}

/**
 * zx_20261127_4 B4-c「洁」：这件任务**已经等了多久**（等不到就不说）。
 *
 * 病根：列表只告诉你"已暂停/待回复"，不告诉你"从什么时候开始等"。真标本 `079b84af`
 * 从 15:43 一直等到用户想起来——时间本身是决策信息（等 10 分钟 vs 等 6 小时，处置完全不同）。
 *
 * 只读 `context_json.awaiting_input.asked_at`（`pauseForDecision` 落的同源时刻）；读不到 ⇒ null，
 * **不拿 updated_at 顶替**（那是任意写操作都会变的），也不编。
 * `now` 可注入 ⇒ 受控回归不依赖墙钟。
 *
 * zx_20261223_1 S1：**格式委托 `awaitingWaitingText`**（同 `core/awaiting-clock.ts` 唯一真源，详情页等待区块同引）——
 * 本函数只保留列表的两条策略：非 paused/无 asked_at/非法 ⇒ null、`<10 分钟`不贴徽标。
 */
export function awaitingAgeOf(t: TaskBadgeView, now: number = Date.now()): string | null {
  if (t.status !== 'paused') return null;
  const c = ctxOf(t);
  const askedAt = String((c.awaiting_input as { asked_at?: unknown } | undefined)?.asked_at ?? '').trim();
  if (!askedAt) return null;
  const ms = Date.parse(askedAt);
  if (!Number.isFinite(ms)) return null;
  const mins = Math.floor((now - ms) / 60_000);
  // 「<10 分钟不贴徽标」是**列表**的降噪策略（详情页不套这条），留在这一层；
  // 格式化本身委托 `awaitingWaitingText`（唯一真源，详情页同引）——不在此手写第二套「已等 X」。
  if (!Number.isFinite(mins) || mins < 10) return null;
  return awaitingWaitingText(askedAt, now) || null;
}

/** 一行一个账徽标；没有该说的账就返回 null（不贴空徽标）。 */
export function accountBadgeTask(t: TaskBadgeView): BadgeSpec | null {
  const total = Number(t.acc_total) || 0;
  const passed = Number(t.acc_passed) || 0;
  if (t.status === 'completed' && !(total > 0)) {
    return { text: '未设验收', cls: 'bg-paper text-ink-mute', title: '创建时未设验收标准——「已完成」不等于「已验收」' };
  }
  if (t.status === 'completed' && passed < total) {
    return { text: `验收 ${passed}/${total}`, cls: 'bg-bad-soft text-bad', title: '账上验收有判据未达成——「已完成」不等于「已验收」，详见详情页' };
  }
  if (isAwaitingReplyTask(t)) {
    return { text: '待你回复', cls: 'bg-warn-soft text-warn', title: '任务在等你回复/审批后才会继续' };
  }
  if (ctxOf(t).verification_fix) {
    const ofTitle = String(ctxOf(t).verification_fix_of_title || '').trim();
    return {
      text: '自动派生',
      cls: 'bg-accent-soft text-accent',
      title: ofTitle
        ? `引擎验收发现问题后自动立项的修复任务（修复自：${ofTitle}）`
        : '引擎验收发现问题后自动立项的修复任务',
    };
  }
  return null;
}

/**
 * ★ 旁的「自评」小字：**只有收口自评**（`finalize_task`）才标。
 * `run_close` 是引擎跑真验收后的分，不得冒充自评；没有 quality 就没有这行小字。
 */
export function isSelfAssessedQuality(t: TaskBadgeView): boolean {
  const q = ctxOf(t).completion_quality as { score?: number; via?: string } | undefined;
  return q?.score != null && isSelfAssessedQualityVia(q?.via);
}

/**
 * 列表徽标的**双栏文案**（zx_20261208_5 S1-4）：`自评 95/100 / 复算 72/100 · 差 23（引擎低）`。
 *
 * 数据通路说明（S1-1 落点清单的如实后果）：列表行只带 `context_digest`（账上那一格），
 * **没有事件表**，所以复算侧除"账本身就是引擎所写（`run_close` 等非自评来路）"外一律缺 ⇒
 * 文案写「复算未采集」。**这是要点，不是缺陷**：缺就是缺，页面不猜、不自算差值、不补 0。
 *
 * 没有 `completion_quality`（未完成/老库）⇒ `null`，调用方照旧不贴徽标。
 */
export function qualityPairTextOf(t: TaskBadgeView): string | null {
  const q = ctxOf(t).completion_quality as { score?: number; via?: string } | undefined;
  if (!q || q.score == null) return null;
  return qualityPairLabel(deriveQualityPair(q));
}
