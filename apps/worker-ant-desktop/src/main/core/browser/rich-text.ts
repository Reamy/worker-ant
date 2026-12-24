/**
 * zx_20261223_3 B1（M-05）：**受限 Markdown → 安全 HTML 富文本**（零依赖纯函数，rr 可直引）。
 *
 * 只服务 `browser_act fill format:"markdown"`：把一份结构简单的稿子转成可插入 contenteditable
 * 编辑器的 HTML，让公众号/头条图文/知乎专栏/掘金/百家号的长文排版不再只能整段纯文本。
 *
 * 安全边界：
 *   ① **先转义 HTML** 再套受限语法 ⇒ 文案里写 `<script>` 只会成为可见文本，不会成为节点；
 *   ② 链接只认 `http(s)://`（其余按普通文字保留），`javascript:` / `data:` 不会被转成 `<a>`；
 *   ③ 只产出固定标签：h1–h3 / p / br / ul / ol / li / blockquote / strong / code / a。
 * 不声称覆盖完整 Markdown（无表格/图片/嵌套列表/斜体）——文案写稿够用即可。
 */

export function escapeHtml(raw: string): string {
  return String(raw ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/** 行内受限语法：`code`、**bold**、[text](http(s)://url)。输入必须已转义。 */
function inlineFormat(escaped: string): string {
  return escaped
    .replace(/`([^`\n]+)`/g, '<code>$1</code>')
    .replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>')
    .replace(/\[([^\]\n]+)\]\((https?:\/\/[^\s)]+)\)/g, (_m, label: string, url: string) => `<a href="${url}">${label}</a>`);
}

const HEADING_RE = /^\s{0,3}(#{1,3})\s+(.+?)\s*#*\s*$/;
const UL_RE = /^\s{0,3}[-*]\s+/;
const OL_RE = /^\s{0,3}\d+\.\s+/;
const QUOTE_RE = /^\s{0,3}>\s?/;

/** 受限 Markdown → 安全 HTML。空串返回空串；不合法链接降级为原文字。 */
export function markdownToSafeHtml(md: string): string {
  const lines = String(md ?? '').replace(/\r\n?/g, '\n').split('\n');
  const out: string[] = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i]!;
    if (!line.trim()) { i++; continue; }
    const h = HEADING_RE.exec(line);
    if (h) {
      const lvl = h[1]!.length;
      out.push(`<h${lvl}>${inlineFormat(escapeHtml(h[2]!.trim()))}</h${lvl}>`);
      i++;
      continue;
    }
    if (UL_RE.test(line)) {
      const items: string[] = [];
      while (i < lines.length && UL_RE.test(lines[i]!)) {
        items.push(`<li>${inlineFormat(escapeHtml(lines[i]!.replace(UL_RE, '').trim()))}</li>`);
        i++;
      }
      out.push(`<ul>${items.join('')}</ul>`);
      continue;
    }
    if (OL_RE.test(line)) {
      const items: string[] = [];
      while (i < lines.length && OL_RE.test(lines[i]!)) {
        items.push(`<li>${inlineFormat(escapeHtml(lines[i]!.replace(OL_RE, '').trim()))}</li>`);
        i++;
      }
      out.push(`<ol>${items.join('')}</ol>`);
      continue;
    }
    if (QUOTE_RE.test(line)) {
      const quotes: string[] = [];
      while (i < lines.length && QUOTE_RE.test(lines[i]!)) {
        quotes.push(inlineFormat(escapeHtml(lines[i]!.replace(QUOTE_RE, '').trim())));
        i++;
      }
      out.push(`<blockquote>${quotes.join('<br>')}</blockquote>`);
      continue;
    }
    // 普通段落：连续非空且不以块级语法开头的行为一段（行间以 <br> 连接）。
    const paras: string[] = [];
    while (i < lines.length) {
      const cur = lines[i]!;
      if (!cur.trim() || HEADING_RE.test(cur) || UL_RE.test(cur) || OL_RE.test(cur) || QUOTE_RE.test(cur)) break;
      paras.push(inlineFormat(escapeHtml(cur.trim())));
      i++;
    }
    if (paras.length > 0) out.push(`<p>${paras.join('<br>')}</p>`);
    else i++; // 防御：任何无法归类的行都不死循环
  }
  return out.join('');
}

/**
 * zx_20261223_4 B1（E1/E2）：从受限 Markdown 提取**应被保留的语义标签**（h1–h3 / strong / code / ul / ol / blockquote）。
 * 用于 `fill.rich` 真判定：文本在 + 这些标签在 ⇒ 才算富文本真的保留。
 * 刻意不要求 p / br：各平台块级容器不同（ProseMirror 用 section/p、UEditor 用 p），不把容器差异当失败。
 */
export function markdownRichTags(md: string): string[] {
  const text = String(md ?? '').replace(/\r\n?/g, '\n');
  const tags = new Set<string>();
  for (const line of text.split('\n')) {
    const h = HEADING_RE.exec(line);
    if (h) { tags.add(`h${h[1]!.length}`); continue; }
    if (UL_RE.test(line)) { tags.add('ul'); continue; }
    if (OL_RE.test(line)) { tags.add('ol'); continue; }
    if (QUOTE_RE.test(line)) { tags.add('blockquote'); continue; }
  }
  if (/\*\*([^*\n]+)\*\*/.test(text)) tags.add('strong');
  if (/`([^`\n]+)`/.test(text)) tags.add('code');
  return [...tags];
}

/** 去掉受限 Markdown 标记后的纯文本（用于读回校验与降级回退）。 */
export function markdownToPlainText(md: string): string {
  return String(md ?? '')
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((l) => l
      .replace(HEADING_RE, '$2')
      .replace(UL_RE, '')
      .replace(OL_RE, '')
      .replace(QUOTE_RE, '')
      .replace(/`([^`\n]+)`/g, '$1')
      .replace(/\*\*([^*\n]+)\*\*/g, '$1')
      .replace(/\[([^\]\n]+)\]\((https?:\/\/[^\s)]+)\)/g, '$1')
      .trim())
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}
