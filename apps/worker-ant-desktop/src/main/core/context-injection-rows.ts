/**
 * zx_20261204_2 S4「账」：上下文块**是否真进了 messages** 的判据（纯函数，零 IO）。
 *
 * 病根（R-75a）：`agent-executor` 有 <4000 行净代码闸；岗位与项目技能两处“块仍在文里才记账”
 * 若各写一遍，既超行数又留两份判据。抽出后：一处判据、调用点各一行。
 *
 * 语义：块全文精确等于某条 system 消息的 content ⇒ 真进文；被预算整段裁掉 ⇒ 不在。
 * 只认字符串内容（与既有岗位块判据逐字一致），不猜数组/多段。
 */
export function blockStillInMessages(
  text: string,
  messages: ReadonlyArray<{ content?: unknown }>,
): boolean {
  if (!text) return false;
  return messages.some((m) => typeof m.content === 'string' && m.content === text);
}

/** 块真进文 ⇒ 返回注入行；否则空数组（“被裁掉”不写“注入过”的空账）。 */
export function keptBlockRows<T>(
  text: string,
  rows: readonly T[],
  messages: ReadonlyArray<{ content?: unknown }>,
): T[] {
  return blockStillInMessages(text, messages) ? [...rows] : [];
}
