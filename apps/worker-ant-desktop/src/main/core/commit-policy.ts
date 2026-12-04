/**
 * zx_20261202_5 S1（A2）——**提交意图的唯一判据**（零依赖，rr 可直跑）。
 *
 * 病根（真标本 zx_20261202_1 批一）：子任务提示词明令「**不得** git add/commit/push」，
 *   finalize 的提交门禁却用 `/(提交|commit|\bgit\b)/` 判「题面要求提交」——**否定句也命中**，
 *   于是硬拦收口并回一句「请 git add … && git commit …」。子任务被迫提交；多个子任务共享
 *   工作树与 index ⇒ `e5dcdd2f` 含 S1 的文件、`8b47cafa` 含 S2 的文件（归属错乱）。
 *
 * 本模块把「题面有没有要求提交」收成三态：
 *   · required    —— 明确要求/裸提及（保持旧行为：门禁可硬拦）；
 *   · forbidden   —— 明确禁止（「不得/不要/禁止…git commit」「由父任务统一提交」等）⇒ 门禁只登记、不拦；
 *   · unspecified —— 完全没提 git/提交 ⇒ 门禁不介入。
 *
 * 优先级：**明确的肯定指令 > 否定 > 裸提及**。
 *   「请提交本任务文件，但不要提交他人改动」⇒ required（整体是要提交的）；
 *   「不得 git commit」⇒ forbidden；
 *   「本项目使用 git」⇒ required（裸提及，保持旧行为，不擅自放宽）。
 */

export type CommitIntent = 'required' | 'forbidden' | 'unspecified';

/** 否定词（中文）——只认确定性模式，不做语义猜测。 */
const NEG_ZH = /(?:不得|不要|禁止|请勿|勿|不可|不允许|严禁|不必|无需|不需要|不执行|不做|不进行|不提交|不\s+git|不\s*commit|不\s*提交)/;
/** 否定句里与 git/提交同段（不跨句）才作数。 */
const NEG_TARGET_ZH = /(?:git|commit|提交)/i;
/** 否定词在目标**之后**的写法：「git commit 全部禁止」「提交被禁止」。 */
const NEG_AFTER_ZH = /(?:git|commit|提交)[^。！？；\n]{0,12}(?:禁止|不得|不要|不允许|严禁|勿)/i;
/** 「提交由父任务统一做」——是交接，不是要求本任务提交。 */
const NEG_HANDOFF_ZH = /(?:提交|commit)[^。！？；\n]{0,10}(?:由父任务|父任务统一|由主任务|由编排父)/;

/** 英文否定：do not commit / commit is forbidden。 */
const NEG_EN = /\b(?:do\s+not|don't|must\s+not|never|no)\s+(?:git\s+)?commit\b|\bcommit\s+(?:is\s+)?(?:forbidden|not\s+allowed)\b/i;

/** 中文肯定指令：请/务必/必须/最后/完成后/收尾时 + 提交/commit。`请勿`不算请。 */
const POS_ZH = /(?:请(?!勿)|务必|必须|最后|完成后|收尾时|提交时)[^。！？；\n]{0,12}(?:提交|commit)|(?:提交|commit)[^。！？；\n]{0,6}(?:变更|代码|改动|本任务的文件)/;
/** 英文肯定：please commit / must commit / commit the changes。 */
const POS_EN = /\b(?:please|must|need\s+to|should)\s+(?:git\s+)?commit\b|\bcommit\s+the\s+changes\b/i;

/** 裸提及（保持旧行为：旧门禁对任何 `提交|commit|git` 都按“要求提交”处理）。 */
const BARE = /(?:提交|commit|\bgit\b)/i;

/**
 * 判定题面的提交意图。
 * 只做**同句**窗口内的否定/肯定匹配：跨句的「不要…。请提交…」按两件事分别看。
 */
export function commitIntentOf(
  title: string | null | undefined,
  description: string | null | undefined,
): CommitIntent {
  const text = `${title ?? ''}\n${description ?? ''}`;
  const positive = POS_ZH.test(text) || POS_EN.test(text);
  // 否定：否定词与目标同句，或目标后紧跟禁止词，或明确“由父任务统一提交”。
  const negative = (NEG_ZH.test(text) && NEG_TARGET_ZH.test(text))
    || NEG_AFTER_ZH.test(text)
    || NEG_HANDOFF_ZH.test(text)
    || NEG_EN.test(text);

  if (positive) return 'required';
  if (negative) return 'forbidden';
  return BARE.test(text) ? 'required' : 'unspecified';
}

/**
 * 结构化策略优先于题面文本：
 *   · `parent` / `forbid` ⇒ forbidden（提交不由本任务做）；
 *   · `self`             ⇒ required（本任务自己提交）；
 *   · 其它/缺省          ⇒ 回落 `commitIntentOf`。
 * 只接受这三个确定值，拼错的策略不猜（按缺省处理）。
 */
export function resolveCommitIntent(
  text: { title?: string | null; description?: string | null },
  commitPolicy?: unknown,
): CommitIntent {
  const p = typeof commitPolicy === 'string' ? commitPolicy.trim().toLowerCase() : '';
  if (p === 'parent' || p === 'forbid') return 'forbidden';
  if (p === 'self') return 'required';
  return commitIntentOf(text.title, text.description);
}
