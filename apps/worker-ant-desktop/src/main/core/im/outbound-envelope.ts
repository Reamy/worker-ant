/**
 * zx_20261211_5 S5「一屏可答」（乔布斯·简洁即终极复杂 / 维特根斯坦·意义即使用 / 毛选·实事求是）:
 * **任务相关出站 IM 消息的「三件套」唯一拼装处**——任务名、阶段、可回复项。
 *
 * ## 病根
 * 出站消息分散在 task-notice / im-notify / progress-push / approval-inbox / im-media /
 * im-router 等多处**各自拼句**。同一条任务消息，有的说「任务「X」已完成」、有的只说
 * 「✅ 已完成：X」、有的压根不说任务名，用户各自猜：「哪个任务、到哪一步、我还能回什么」。
 * 收口不靠「把十处文案改成同一句」，而是**结构上只此一处**能把这三件套拼齐：
 * 各产出点只传事实（任务名、阶段词、正文、选项），本函数负责把它们摆成一条
 * 能一屏答三问的消息。选项超过 4 个时合并为一条汇总并给出「回复编号查看更多」的出口。
 *
 * ## 三件套（本函数一字不落保证）
 *   ① 任务名——正文没自带「任务「…」」头时，本函数补一行头；空名则如实写「名称未取到」，
 *      不编一个假名字（照 im-progress-push.ts 的「取不到就明说」纪律）。
 *   ② 阶段——同样进头行；正文自带头时不重复（头行与正文各带一次就是两遍）。
 *   ③ 可回复项——恒在末尾出一行「回复…」（没有选项就给通用出口，见 `renderReplyLine`）。
 *
 * ## 长结果不硬截
 * 本函数**不截断半点正文**：截断与「超限如实告知」是另一件事，归 `im-text.ts` 的
 * `fitOutboundText` 一处管。各产出点应「摘要 + 取件地址」先行，确需截断时把成品交给
 * `fitOutboundText`（它才知渠道上限、才贴「已截断/未截断」逐字实话）——本函数绝不抢它的话。
 *
 * ⚠ 零 electron 依赖（只引 `options.ts` 的 `formatOptions`，那也零依赖）：受控回归直引真实现。
 */

import { formatOptions } from './options.js';

/** 内联选项上限：≤4 个逐字列出；>4 个合并为一条汇总 + 「回复编号查看更多」出口（Miller 7±2 的收紧侧）。 */
export const MAX_INLINE_OPTIONS = 4;

/** 选项 >4 时的**出口话术**（回归与产出点共用这几个字，勿手抄第二份）。 */
export const REPLY_MORE_HINT = '回复编号查看更多';

/** 无选项、无明确出口时的兜底——「我还能回什么」的**通用且恒真**答案（可追加要求、可去桌面）。 */
export const DEFAULT_REPLY_HINT = '回复可继续追加要求，或到桌面端处理。';

/** 出站消息的「三件套」事实入参。各产出点只传事实，不拼句。 */
export interface OutboundEnvelopeInput {
  /** 任务名（人话）；空/未取到 ⇒ 如实写「名称未取到」，不编名字。 */
  taskName?: string | null;
  /** 阶段（人话：已开跑 / 需你确认 / 已完成 / 失败 / 已暂停…）。 */
  stage: string;
  /** 正文事实（摘要 / 取件地址 / 失败原因…）；已自带「任务「…」」头则不再重复补头。 */
  body?: string | null;
  /** 可回复项（沿用 options.ts 的 A/B 形态）；>4 合并汇总 + 「回复编号查看更多」。 */
  options?: readonly string[] | null;
  /** 无选项时的「查看全部」出口（如「待授权设备」）；与 options 共存时作为补充出口。 */
  replyMoreHint?: string | null;
}

/**
 * 拼「可回复」那一行——三件套的第三件。
 *
 * 分支（判定只有「有没有选项」「超没超 4 个」两件事，不猜平台脾气）：
 *   - 0 个 + 有 `replyMoreHint` ⇒ `回复「hint」查看全部。`
 *   - 0 个 + 无 ⇒ 通用出口（`DEFAULT_REPLY_HINT`，恒说「回复」二字，满足「每条必含可回复提示」）。
 *   - 1..4 个 ⇒ `回复 A / B / C`（沿用 `formatOptions` 的 ` / ` 单一形态）。
 *   - >4 个 ⇒ 合并成一条汇总，并给出 `${REPLY_MORE_HINT}` 出口。
 */
export function renderReplyLine(
  options?: readonly string[] | null,
  replyMoreHint?: string | null,
): string {
  const opts = (options ?? []).map((s) => String(s).trim()).filter(Boolean);
  if (opts.length > MAX_INLINE_OPTIONS) {
    return `${REPLY_MORE_HINT}：本条含 ${opts.length} 个选项（${formatOptions(opts.slice(0, MAX_INLINE_OPTIONS))}…）。`;
  }
  if (opts.length > 0) {
    return `回复 ${formatOptions(opts)}${replyMoreHint ? `；或回复「${replyMoreHint}」查看全部` : ''}`;
  }
  if (replyMoreHint) return `回复「${replyMoreHint}」查看全部。`;
  return DEFAULT_REPLY_HINT;
}

/**
 * 出站消息的唯一拼装处：任务名 + 阶段 + 正文 + 可回复项。
 *
 * 输出形状（头行只在正文不自带任务头时出现；正文、可回复行恒在）：
 *   任务「name」 · stage
 *   body
 *   replyLine
 *
 * 头行去重：正文若已自带「任务「name」」或「任务（…」起点（如 task-notice 的
 * `任务「X」已完成…`），本函数**不重复**补一行头——那是同一句说两遍，读者反而要多扫一眼。
 * 此时任务名与阶段已由正文保证，本函数只补第三件（可回复项）。
 */
export function buildOutboundEnvelope(input: OutboundEnvelopeInput): string {
  const name = String(input.taskName ?? '').trim();
  const body = String(input.body ?? '').trim();
  const stage = String(input.stage ?? '').trim();

  const parts: string[] = [];
  const nameInBody = name ? body.includes(`「${name}」`) : false;
  const hasTaskPrefix = /^任务[「（(]/.test(body);
  if (!nameInBody && !hasTaskPrefix) {
    parts.push(`任务${name ? `「${name}」` : '（名称未取到）'} · ${stage}`);
  }
  if (body) parts.push(body);
  parts.push(renderReplyLine(input.options, input.replyMoreHint));
  return parts.join('\n');
}