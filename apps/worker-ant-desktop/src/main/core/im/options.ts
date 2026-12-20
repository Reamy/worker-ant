/**
 * 选项渲染/解析的唯一真源。
 *
 * 「[等待用户输入] 问题 [选项: A / B]」这串文本在四处被生产（ask_user 落库会话、门禁落库会话、
 * ask_user 发 IM、门禁发 IM）、在三处被解析（审批队列匹配、DB 回退扫描、启动重建）。
 * 此前渲染用了 `, ` / ` | ` / ` / ` 三种分隔，解析又各按一种 split ——
 * 用户看到的「A / B」与匹配用的 `,` 不是同一套，单字母选项只能靠 includes 偶然命中。
 * 本模块收口为一套规则：渲染一律 ` / `，解析接受 ` / | , 、 ; ；`（历史数据均仍可解析）。
 */

/** 选项分隔符：一个或多个 / | , 、 ; ； ｜ 及其两侧空白（全角「｜」见 zx_20261214_3 M6） */
export const OPTION_SEP_RE = /\s*[/|,、;；｜]\s*/;

/** 从 `[选项: A / B]` 中提取选项原文；无标记时视为整段即选项原文。
 *  zx_20260930 M3-e: 一并导出——调用方要能先问"这段文本里**有没有**选项块"
 *  （`parseOptions` 把"整段即选项原文"当合法入参，若不先问就把问题正文切成选项了）。
 *  标记本身的真源也只此一处，读点不再手抄 `'[选项:'`。 */
export const OPTION_BLOCK_RE = /\[选项[:：]\s*([^\]]*)\]/;

/**
 * 把「一条选项里塞了多行」的形状拆成逐条（zx_20261118_2 M1）。
 *
 * 病根（真库标本 S6）：`b50aa9e4` 的 `awaiting_input.options` 是**一个元素**
 * `'A. …\nB. …\nC. …\nD. …'`。GUI 的 `<button>` 不保空白，`\n` 被折叠成空格 ⇒
 * 四个候选在页面上连成一行；IM/门禁的 `formatOptions` 也会把整串当一个选项。
 *
 * 只按**换行**拆：逗号/竖线/顿号是选项**分隔符**（`parseOptions` 负责那些），
 * 在这里顺手拆会把一条选项的正文切断。空行与纯空白丢弃；已分开的数组原样返回。
 */
/**
 * 分号/逗号后紧跟**大写选项标号**（`B.` / `C、` / `D：`）时拆条。
 *
 * zx_20261202_5 补（真标本 `25ba26a8`「收入与提现手续费核实」）：模型把四个候选写成
 *   `A. …；B. …；C. …；D. …` **同一行**，旧实现只按换行拆 ⇒ 落成一个元素，
 *   GUI 的 `<button>` 把四个候选连成一行。只认「分隔符 + 大写字母 + 标点」，
 *   不拆中文括号内的普通分号（如「（a；b）」）。
 */
const INLINE_OPTION_SEP_RE = /[;；、,，|｜]\s*(?=(?:[A-Z]|\d{1,2}|[一二三四五六七八九十]{1,3})\s*[.、:：)）])/g;

function splitInlineOptions(line: string): string[] {
  return line.split(INLINE_OPTION_SEP_RE).map((s) => s.trim()).filter(Boolean);
}

export function normalizeOptionItems(options: readonly string[]): string[] {
  return options
    .flatMap((o) => String(o ?? '').split(/\r?\n/))
    .flatMap((line) => splitInlineOptions(line))
    .map((s) => s.trim())
    .filter(Boolean);
}

/**
 * zx_20261207_1 S3（A1）：模型有时把**两个互斥选项**塞进同一个数组元素，用「；」分隔
 * （真标本 S5：`批准，执行 …；不批准，改用 …`）。`splitInlineOptions` 只认「；」后跟
 * A/1/中文序号，故不拆 ⇒ 渲染成一个长按钮，用户读成“连在一起”。
 *
 * 只在**恰好一个元素**且含「；」/「;」/「|」/「｜」时拆；已有多个元素/带标号的仍交给 `normalizeOptionItems`。
 * 不按逗号拆（选项正文里常有“批准，执行…”这类逗号）。
 * zx_20261214_3 M6：全角「｜」同「；」——模型把多个候选写进同一个 option 字符串时一并拆开。
 */
export function expandSingleCombinedOption(options: readonly string[]): string[] {
  const list = options.map((s) => String(s ?? '')).filter((s) => s.trim() !== '');
  if (list.length !== 1 || !/[;；|｜]/.test(list[0]!)) return list;
  return list[0]!.split(/[;；|｜]/).map((s) => s.trim()).filter(Boolean);
}

/**
 * zx_20261214_3 M6：工具入参（`ask_user` / `escalate_to_human`）的 options 解析**唯一入口**。
 *
 * 此前 `control.ts` 只写 `args.options.split(',')`：模型按「｜」或换行/分号写多个候选时，
 * 整串落成一个元素，GUI 渲染成一行大按钮。现在数组/字符串两侧共用同一套选项规则：
 * - 数组：逐项展平（单元素合并串按 `;；|｜` 拆、行内标号按 `normalizeOptionItems` 拆）。
 * - 字符串：先按「单元素」完整走一遍 `expandSingleCombinedOption` + `normalizeOptionItems`
 *   （覆盖换行/分号/全角｜/带标号的行内分隔）；若仍只剩 1 条，再回落到旧逗号分隔，
 *   使历史调用 `'是,否'` 继续得到两条（不因升级而退化）。
 * - 空/纯空白 ⇒ `null`（调用方据此保持“未给选项”的语义）。
 */
export function parseToolOptionsInput(raw: string | string[] | undefined | null): string[] | null {
  if (raw == null) return null;
  if (Array.isArray(raw)) {
    if (raw.every((s) => String(s ?? '').trim() === '')) return null;
    const out = normalizeOptionItems(expandSingleCombinedOption(raw));
    return out.length > 0 ? out : null;
  }
  const text = String(raw);
  const trimmed = text.trim();
  if (trimmed === '') return null;
  // zx_20261216_1 B3（M-22）：模型把选项写成 JSON 数组字符串（`'["A…","B…","C…"]'`）时，旧实现只按逗号 split
  //   ⇒ 落成 3 条带 `["` / `"]` / 引号残缺的选项（真库标本 S4 ask_user options）。先按 JSON 数组解析，
  //   解析失败再回落到原文本规则（不改变历史「A,B」逗号写法）。
  if (trimmed.startsWith('[') && trimmed.endsWith(']')) {
    try {
      const arr = JSON.parse(trimmed) as unknown;
      if (Array.isArray(arr) && arr.every((x) => typeof x === 'string')) {
        const items = arr.map((x) => String(x).trim()).filter(Boolean);
        const out = normalizeOptionItems(expandSingleCombinedOption(items));
        return out.length > 0 ? out : null;
      }
    } catch { /* 非法 JSON 数组 ⇒ 回落文本规则 */ }
  }
  const structured = normalizeOptionItems(expandSingleCombinedOption([text]));
  if (structured.length > 1) return structured;
  const legacy = text.split(',')
    .map((s) => s.trim().replace(/^["'\[]+|["'\]]+$/g, '').trim())
    .filter(Boolean);
  return legacy.length > 0 ? legacy : null;
}

/**
 * zx_20261202_5 补（真标本 `25ba26a8` 第二次报障）：**裸标号选项与正文列表去重/合并**。
 *
 * 模型常把候选既写进 `question` 正文（`- B1：只记录…`），又作为 `options: ['B1','B2',…]`
 * 单独下发。GUI 先按正文渲染一遍（带说明），再按 options 渲染第二组按钮（只有标号）——
 * 用户看到“选项重复、第二组空白”。
 *
 * 本函数只在 **全部 options 都是裸标号**（`B1` / `A` / `2`）且正文里能找到同标号行时：
 *   · 把正文里的这些行**移除**（避免第一组重复）；
 *   · 把按钮文案**补成** `B1：只记录…`（第二组不再空白）。
 * 任一条件不满足 ⇒ 原样返回（不改写正文、不猜标号含义）。
 */
export interface AwaitingOptionsView {
  question: string;
  options: string[];
}

const BARE_LABEL_RE = /^(?:[A-Za-z]{1,2}\d{0,3}|\d{1,3})$/;

function bareLabelOf(s: string): string | null {
  const t = String(s ?? '').trim().replace(/[.、:：)）]$/, '');
  return BARE_LABEL_RE.test(t) ? t.toUpperCase() : null;
}

export function buildAwaitingOptionsView(
  question: string | null | undefined,
  options: readonly string[] | null | undefined,
): AwaitingOptionsView {
  const q = String(question ?? '');
  const opts = normalizeOptionItems(options ?? []);
  if (!q || opts.length === 0) return { question: q, options: opts };
  const labels = opts.map(bareLabelOf);
  if (labels.some((l) => l === null)) return { question: q, options: opts }; // 已有说明，不动

  const lines = q.split('\n');
  const used = new Set<number>();
  const enriched = opts.map((o, i) => {
    const label = labels[i]!;
    const re = new RegExp(`^\\s*(?:[-*•]\\s*)?${label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*[:：.、)]\\s*(.+)$`, 'i');
    for (let j = 0; j < lines.length; j += 1) {
      if (used.has(j)) continue;
      const m = re.exec(lines[j]!);
      if (m) {
        used.add(j);
        return `${label}：${m[1]!.trim()}`;
      }
    }
    return o;
  });
  if (used.size === 0) return { question: q, options: opts }; // 正文没写候选 ⇒ 保留原样

  const kept = lines.filter((_, idx) => !used.has(idx));
  // 去掉被删行留下的连续空行（最多保留一个空行），不重排其余内容。
  const cleaned = kept.join('\n').replace(/\n{3,}/g, '\n\n').trimEnd();
  return { question: cleaned, options: enriched };
}

/** 渲染选项为唯一展示形态：`A / B`（展示、落库、发 IM 共用） */
export function formatOptions(opts: readonly string[]): string {
  return opts
    .map((o) => String(o).trim())
    .filter(Boolean)
    .join(' / ');
}

/**
 * 解析选项文本为数组。入参可以是整条 `[等待用户输入] 问题 [选项: A / B]`，
 * 也可以是仅选项原文（如 `A / B`）——两种都还原成同一数组。
 */
export function parseOptions(text: string): string[] {
  const m = OPTION_BLOCK_RE.exec(text || '');
  const raw = m ? m[1] : text || '';
  return raw
    .split(OPTION_SEP_RE)
    .map((s) => s.trim())
    .filter(Boolean);
}

/** 渲染暂停类系统消息（ask_user 与门禁共用同一形态，横幅/审批匹配只认一处） */
export function formatAwaitingInputMessage(question: string, options: readonly string[]): string {
  const list = options.filter((o) => String(o).trim());
  return list.length > 0
    ? `[等待用户输入] ${question} [选项: ${formatOptions(list)}]`
    : `[等待用户输入] ${question}`;
}

// ====== 审批回复判定（队列路径与 DB 回退路径的唯一真源）======

/** 一条回复对某组审批选项的语义。`option` 携带命中的下标与选项原文。 */
export type ApprovalReply =
  | { kind: 'confirm' }
  | { kind: 'reject' }
  | { kind: 'option'; index: number; text: string }
  /** zx_20261220_3 S6：多选 ask_user——仅在调用方声明 multiSelect=true 时可能返回。 */
  | { kind: 'multi'; selections: Array<{ index: number; text: string }> };

/** zx_20261220_3 S6：多选 token 解析（支持编号/字母/「选项N」）。 */
function parseSelectionToken(tok: string, opts: readonly string[]): number | null {
  const s = tok.trim();
  if (!s) return null;
  const direct = parseOptionPrefix(s, opts.length);
  if (direct !== null) return direct;
  const m = /^(?:选项|option)\s*([A-Za-z]|\d{1,2})$/i.exec(s);
  if (m) return parseOptionPrefix(m[1]!, opts.length);
  const idx = opts.findIndex((o) => o === s || (s.length >= 2 && (o.includes(s) || s.includes(o))));
  return idx >= 0 ? idx : null;
}

/** zx_20261220_3 S6：多选回复（"1、3" / "1,3" / "A+C" / "选项A 选项B"）→ 多选裁决；不合法整体不猜。 */
function parseMultiSelect(msg: string, opts: readonly string[]): ExtractionResult {
  const parts = msg.split(/\s*[、,，;；+]\s*|\s+/).map((x) => x.trim()).filter(Boolean);
  if (parts.length < 2) return null;
  const idxs: number[] = [];
  for (const part of parts) {
    const i = parseSelectionToken(part, opts);
    if (i === null) return null;
    if (!idxs.includes(i)) idxs.push(i);
  }
  if (idxs.length === 1) return { kind: 'option', index: idxs[0]!, text: opts[idxs[0]!]! };
  if (idxs.length < 2) return null;
  return { kind: 'multi', selections: idxs.map((index) => ({ index, text: opts[index]! })) };
}
type ExtractionResult = ApprovalReply | null;

const CONFIRM_RE = /^(是|yes|y|可以|确认|approve|同意|运行|ok|好|批准|批准执行|执行|确定)[!！。.]*$/i;
const REJECT_RE = /^(否|no|n|不|不行|不可以|取消|cancel|拒绝|别|stop)[!！。.]*$/i;

/** 「1」「1.」「(1)」「A」「A、」→ 0 基下标；越界或非编号 → null */
function parseOptionPrefix(msg: string, count: number): number | null {
  const m = /^[（(]?\s*([A-Za-z]|\d{1,2})\s*[)）.、:：]?\s*$/.exec(msg);
  if (!m) return null;
  const tok = m[1]!;
  const n = /^\d+$/.test(tok) ? Number(tok) : tok.toUpperCase().charCodeAt(0) - 64;
  if (!Number.isFinite(n) || n < 1 || n > count) return null;
  return n - 1;
}

/**
 * 判定一条 IM 回复的审批语义。队列路径与 DB 回退路径共用这一份——
 * 此前队列只认 `msgText.includes(option)`（用户按编号回「1」不命中），
 * 回退又只认选项文字且对确认一票否决，两条路对同一条回复给出不同答案。
 * 判定次序：确认 → 拒绝 → 编号/字母前缀 → 选项文本（长选项整句仍可命中）。
 */
export function matchApprovalReply(
  options: readonly string[],
  msgText: string,
  replyOpts: { multiSelect?: boolean } = {},
): ApprovalReply | null {
  const msg = (msgText || '').trim();
  if (!msg) return null;
  if (CONFIRM_RE.test(msg)) return { kind: 'confirm' };
  if (REJECT_RE.test(msg)) return { kind: 'reject' };
  const opts = options.map((o) => String(o).trim()).filter(Boolean);
  if (opts.length === 0) return null;
  const idx = parseOptionPrefix(msg, opts.length);
  if (idx !== null) return { kind: 'option', index: idx, text: opts[idx]! };
  if (replyOpts.multiSelect === true) {
    const exact = opts.findIndex((o) => o === msg);
    if (exact >= 0) return { kind: 'option', index: exact, text: opts[exact]! };
    const multi = parseMultiSelect(msg, opts);
    if (multi) return multi;
  }
  const hit = opts.findIndex((o) => msg.includes(o) || o.includes(msg));
  if (hit >= 0) return { kind: 'option', index: hit, text: opts[hit]! };
  return null;
}
