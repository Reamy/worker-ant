/**
 * 岗位经验正文的**文本规矩**——`zx_20261127_10` §1.2 的 ST-1 / ST-2 落点。
 *
 * 病根（用户两次实报）：`readRetrospectiveLesson` 曾把分隔符硬编码成 `'；下次怎么做：'`，而
 * `lesson` 本身常以「。」收尾 ⇒ 呈现为「…教训**。；**下次怎么做：…」。写侧已修（不再补「；」），
 * 但**存量**（含导入包、他机数据）里仍是旧串，且 lesson 以「；」结尾时新的两档规则仍会拼出
 * 「；。下次怎么做」。
 *
 * ST-1 管**读**：`normalizeLessonContent` 在渲染/打包前把旧串归一（与 `scripts/backfill-lesson-sep.mjs`
 *   的规则同源——那里是写库，这里是读时兜底，两处同一套字符规则）。
 * ST-2 管**写**：`appendActionHint` 三档句读（已有句末标点 / 以「；」收尾 / 其余），保证任何输入
 *   都不会产生以「；」开头的连接词。
 *
 * 零依赖、纯字符串：受控回归可直跑真实现。
 */
export const LESSON_SEP = '；下次怎么做：';
export const LESSON_HINT = '下次怎么做：';
const SENTENCE_END = /[。！？；.!?;]$/;
const HARD_END = /[。！？.!?]$/;
const SEMI_END = /[；;]$/;

/**
 * 读时归一化：`；下次怎么做：` 之前已有句末标点 ⇒ 删掉这个「；」；否则换成「。」。
 * 与回填脚本 `fixOne()` **逐条同规则**（那条改库、这条改展示，规则只能有一套）。
 */
export function normalizeLessonContent(content: string): string {
  const s = String(content ?? '');
  if (!s.includes(LESSON_SEP)) return s;
  const parts = s.split(LESSON_SEP);
  let out = parts[0] ?? '';
  for (let i = 1; i < parts.length; i++) {
    out += (SENTENCE_END.test(out) ? '' : '。') + LESSON_HINT + parts[i];
  }
  return out;
}

/**
 * 写时拼接：`lesson` + 连接词 + `action`（三档句读，**永不产生「；下次怎么做」**）。
 *  - `lesson` 以 `。！？.!?` 收尾 ⇒ 直连「下次怎么做：」；
 *  - `lesson` 以 `；;` 收尾 ⇒ **把尾部那个分号换成「。」** 再连（旧串里的「；」就在这里被收掉）；
 *  - 其余 ⇒ 补一个「。」再连。
 */
export function appendActionHint(lesson: string, action: string): string {
  const l = String(lesson ?? '').trim();
  const a = String(action ?? '').trim();
  if (!a) return l;
  if (HARD_END.test(l)) return `${l}${LESSON_HINT}${a}`;
  if (SEMI_END.test(l)) return `${l.slice(0, -1)}。${LESSON_HINT}${a}`;
  return `${l}。${LESSON_HINT}${a}`;
}
