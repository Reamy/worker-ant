/**
 * zx_20261118_2 M7「标」：质量分**来自哪把尺**的唯一真源。
 *
 * 病根（真库 S4）：`finalize_task` 写入的 95/80 分是**收口方自评**，不是引擎六维评估；
 * 但通知写「（质量 95/100）」、列表/详情只贴「★95」——同一个分值在三个地方长得像客观分。
 * 用户已定本轮**只强化标注**（不补跑六维），故这里只回答"这个分是谁给的"，不改分值。
 *
 * 零依赖纯模块：main 的 `task-notice.ts` 与 renderer 的 `lib/task-badges.ts` 同引一份，
 * 不在两侧各写一遍 `via === 'finalize_task'`。
 */
// zx_20261208_5 S1：双栏结果类型由 `quality-recompute.ts` 定义（口径在那里，本模块只取类型措辞）。
//   刻意用 `import type`——编译期擦除，运行时不构成 `label ⇄ recompute` 的环。
import type { QualityPair } from './quality-recompute.js';

export function isSelfAssessedQualityVia(via?: string | null): boolean {
  return via === 'finalize_task';
}

/** 通知/列表/详情共用的质量分文案：`自评 95/100` 或 `质量 95/100`。 */
export function qualityLabel(score: number, via?: string | null): string {
  return `${isSelfAssessedQualityVia(via) ? '自评' : '质量'} ${score}/100`;
}

/* ════════════════════════════════════════════════════════════════════════════
 * zx_20261208_5 S1「双栏」：把「自评 / 复算」**两把尺**写成一句话。
 *
 * 上一轮（zx_20261118_2）只回答了"这分谁给的"；本轮并排第二个读数，回答"这分准不准"。
 * 纪律：
 *   · 口径（差值/判读）**只**在 `core/quality-recompute.ts`（本模块只负责措辞）；
 *   · `qualityLabel` 原样不动（zx_20261118_2 的既有断言逐字节依赖它）——
 *     新函数独立导出，不复用改名、不改旧函数体；
 *   · 缺一侧**不补 0**：写「未采集」（与 `task-first-screen.ts` 的 `UNCOLLECTED_TEXT` 同词同义）。
 * ════════════════════════════════════════════════════════════════════════════ */

/**
 * 「未采集」的口径词。
 *
 * 与 `task-first-screen.ts` 的 `UNCOLLECTED_TEXT` **同词同义**；这里不复引那个模块——
 * 它会拖进 `next-action` / `pause-reason` / `acceptance-check` 整条首屏口径链，
 * 而本模块必须能被 renderer 按"纯文案"打包（零依赖是它的既有卖点）。
 */
export const QUALITY_UNCOLLECTED_TEXT = '未采集';

/**
 * 判读词（`QualityPairVerdict` 的人话）。
 *
 * 只述**两读数关系**，**不判谁对谁错**——自评与复算长期背离本身就是要暴露的事实，
 * 给"谁对"的结论是判卷与护栏（S2）的事，不是文案的事。
 */
export const QUALITY_VERDICT_NOTE: Record<QualityPair['verdict'], string> = {
  agree: '一致',
  engine_lower: '引擎低',
  engine_higher: '引擎高',
  no_engine: `复算${QUALITY_UNCOLLECTED_TEXT}`,
  no_self: `自评${QUALITY_UNCOLLECTED_TEXT}`,
};

/**
 * 双栏文案——通知 / 列表徽标 / 详情页**三处同引**这一处措辞。
 *
 * 形态（与方案 §5 S1-3 逐字对齐）：
 *   `自评 95/100 / 复算 72/100 · 差 23（引擎低）`
 *   `自评 95/100 / 复算未采集`            （复算侧缺）
 *   `自评未采集 / 复算 80/100`            （自评侧缺）
 *   `自评未采集 / 复算未采集`             （两侧都缺，界面写「未采集」而不是 0）
 *   `… / 复算 95/100 · 一致`              （两读数相等）
 *
 * `gap` 由 `readQualityPair` 算好带进来；本函数**不重算差值**、也不重判 `verdict`
 * （承"三处调用方只取不写"）。左侧一律复用 `qualityLabel`——"自评 / 质量"的来路措辞
 * 仍只有那一处真源。
 */
export function qualityPairLabel(pair: QualityPair): string {
  const self = pair.self.score === null
    ? `自评${QUALITY_UNCOLLECTED_TEXT}`
    : qualityLabel(pair.self.score, pair.self.via);
  const engine = pair.engine.score === null
    ? `复算${QUALITY_UNCOLLECTED_TEXT}`
    : `复算 ${pair.engine.score}/100`;
  // 差值只在两侧都有读数时才有（`gap === null` ⇒ 不作任何差值措辞，不编数字）
  const tail = pair.gap === null
    ? ''
    : pair.verdict === 'agree'
      ? ` · ${QUALITY_VERDICT_NOTE.agree}`
      : ` · 差 ${Math.abs(pair.gap)}（${QUALITY_VERDICT_NOTE[pair.verdict]}）`;
  return `${self} / ${engine}${tail}`;
}
