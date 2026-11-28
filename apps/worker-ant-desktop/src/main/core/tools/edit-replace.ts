/**
 * zx_20261125_4 批一「替」：`edit_file` 的**精确替换**——唯一实现。
 *
 * 病根（真标本：怡寿里 2026-11-25 任务树 `4cfb120b`）：
 *   `edit_file` 原用 `content.replace(old_string, new_string)`。JavaScript 的字符串替换会把
 *   `$&`、`` $` ``、`$'`、`$$`、`$n` 当作**替换指令**：
 *     · `` $` `` = 匹配点之前的全文；`$'` = 匹配点之后的全文；
 *     · `$&` = 匹配到的原文本身。
 *   子任务在新增行里写了一个 Markdown 行内正则 `` `^## 二、分批实施$` ``（`$` 紧挨结束反引号），
 *   于是 `` $` `` 被展开成“整份前缀”，文件从 24,246 B 变 45,802 B，再变 125,172 B，
 *   最终 `plans/老人设备健康数据对接方案.md` 出现 **5 份副本**（2,113 行 / 202,368 B）。
 *   这不是模型写错字，而是**工具把用户内容当成了替换语言**。
 *
 * 治法：不用 `String.prototype.replace` 的替换串语义，改为**显式切片拼接**。
 *   `newString` 一律逐字落盘；`$` 在内容里只是 `$`。
 *
 * 本模块零依赖（不 import logger/fs/db），供 `edit_file` 与 rr 直引同一份实现。
 */

export type ExactReplaceResult =
  | { ok: true; content: string; count: 1 }
  | { ok: false; error: 'not_found' | 'not_unique'; count: number };

/**
 * 精确替换：`oldString` 必须在 `content` 中**恰好出现一次**。
 *
 * - 找不到 ⇒ `{ ok:false, error:'not_found', count:0 }`
 * - 多处 ⇒ `{ ok:false, error:'not_unique', count:N }`（不替调用方猜“替换哪一处”）
 * - 恰一处 ⇒ `{ ok:true, content: 替换后全文, count:1 }`
 *
 * ⚠ `oldString === ''` 明确按“找不到”处理：空串在任何文本里都不是“唯一一段”，
 *   且 `split('')` 的计数会与 `indexOf('')` 的语义分家。调用方不得用空串做“插入到开头”。
 */
export function applyExactReplace(content: string, oldString: string, newString: string): ExactReplaceResult {
  if (oldString.length === 0) return { ok: false, error: 'not_found', count: 0 };
  const count = content.split(oldString).length - 1;
  if (count === 0) return { ok: false, error: 'not_found', count: 0 };
  if (count > 1) return { ok: false, error: 'not_unique', count };
  const at = content.indexOf(oldString);
  return {
    ok: true,
    content: content.slice(0, at) + newString + content.slice(at + oldString.length),
    count: 1,
  };
}
