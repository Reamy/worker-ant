/**
 * zx_20261202_7 S1：从方案文档抽「某个里程碑」的实施简报。
 *
 * 只做**只读**：给渲染层「新建实施任务」按钮提供标题 / 描述 / 验收草稿。
 * 不碰 DB、不碰 electron；rr 可直跑真实现。
 *
 * 抽取口径（与方案文档实际形状对齐）：
 *   · 标题：`### S0 前置缺陷修复与口径修正` 优先；无 heading 用排期表行 `| S0 | 名称 | ... |`。
 *   · 章节：heading 行之后到下一个 `###`/`##` 之前（有界 6000 字）。
 *   · 验收：**按 `### Sx` 章节作用域**取优先——
 *       ① 独立行 `**Sx 验收判据**` / `**验收判据**`；
 *       ② 行内 `- **验收判据**：`（冒号后可带文字，后续 `- ` bullet 继续收）；
 *       ③ 排期表「完成判据」列（兜底）。
 *     zx_20261205_2 前只认 ① 且扫全文，方案常用的 ② 一律抽不到（9/9 里程碑点不动）。
 *
 * 不猜：找不到标题/表行返回 null；调用方回兜底 `${milestone} 实施`。
 */
import { extractPlanBoundaries } from './plan-boundaries.js';

export interface MilestoneBriefParts {
  title: string;
  section: string;
  acceptance: string;
  /** F6：判据来源（bold/heading/plain/table/空）——回执里说明“判据从哪种写法抽到”。 */
  acceptanceSource?: AcceptanceSource;
  /** 排期表「主要文件」列（没有则空串） */
  mainFiles?: string;
  /** 排期表「回滚方式」列（没有则空串） */
  rollback?: string;
  /** A_20261205_5：章节内 `**依赖**：S1、S2` 抽出的前置里程碑（去自身、去重、保序）。 */
  dependsOn?: string[];
}

export interface PlanMilestoneBrief {
  milestone: string;
  title: string;
  description: string;
  acceptance: string;
  /** F6：判据来源（bold/heading/plain/table/空）。 */
  acceptanceSource?: AcceptanceSource;
  /** 方案文档绝对路径；兜底为空串 */
  docPath: string;
  planTitle: string;
  /** zx_20261203_7 S1-B：方案全局边界（非目标 + 受控仓库）文本；抽不到为空串。 */
  boundaries: string;
  /** A_20261205_5：前置里程碑（一键建单据此写 `depends_on`；缺失=无依赖）。 */
  dependsOn: string[];
}

export const MILESTONE_SECTION_MAX_CHARS = 6000;
export const MILESTONE_ACCEPTANCE_MAX_CHARS = 3000;

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** 一张表里的排期行（标题/完成判据/依赖/主要文件/回滚方式）。 */
interface ScheduleRowMeta {
  title: string;
  acceptance: string;
  dependsOn: string[];
  mainFiles: string;
  rollback: string;
  start: number;
}

function splitTableCells(line: string): string[] {
  const t = String(line ?? '').trim();
  if (!t.startsWith('|')) return [];
  const inner = t.replace(/^\|/, '').replace(/\|$/, '');
  return inner.split('|').map((c) => c.trim());
}

/** 单元格归一：`**S1**` / `` `S1` `` / ` S1 ` 与 `S1` 同形（zx_20261206_3 S2）。 */
function normalizeCell(cell: string): string {
  return String(cell ?? '').replace(/[*`\s]/g, '');
}

function isTableSeparator(cells: string[]): boolean {
  return cells.length > 0 && cells.every((c) => /^:?-{2,}:?$/.test(c.replace(/\s+/g, '')));
}

/** 表头归一：去掉 `**`/反引号/空白与**括号注解**（`完成判据（可机检口径）` 与 `完成判据` 同形）。 */
function normalizeHeader(cell: string): string {
  return String(cell ?? '').replace(/（[^）]*）|\([^)]*\)/g, '').replace(/[*`\s]/g, '');
}

/** 表头按**名字**取列（归一后逐字比）；不按下标，表头顺序可乱。 */
function headerIndexOf(header: string[], names: readonly string[]): number {
  for (const name of names) {
    const i = header.findIndex((h) => normalizeHeader(h) === name);
    if (i >= 0) return i;
  }
  return -1;
}

const TITLE_HEADERS = ['名称', '标题', '内容', '里程碑名称', '里程碑', '主题'] as const;
const ACCEPT_HEADERS = ['完成判据', '验收判据', '验收标准', '完成标准', '验收条件', '验收要点'] as const;
const DEP_HEADERS = ['依赖', '前置依赖', '前置', 'depends_on', 'dependsOn'] as const;
const FILE_HEADERS = ['主要文件', '文件'] as const;
const ROLLBACK_HEADERS = ['回滚方式', '回滚'] as const;
const EMPTY_CRITERIA = new Set(['', '—', '-', '–', '无', 'n/a', 'N/A']);

/** 里程碑号前缀（`S1` → `S`，`M2` → `M`）；取不到时按 S（旧行为）。 */
function milestonePrefixOf(ms: string): string {
  return /^[A-Za-z]+/.exec(String(ms ?? '').trim())?.[0] ?? 'S';
}

/**
 * 依赖段 → 里程碑号数组。
 *
 * zx_20261207_5 S3（泛化）：前缀由**本里程碑自己的号**派生（S 板抽 S 号、M 板抽 M 号），
 *   不再写死 `S`；括号是注记（`S3（与 S4 并行）` 里的 S4 是并行项、不是前置），在首个括号处截断。
 */
function dependencyTokens(raw: string, self: string): string[] {
  const out: string[] = [];
  const head = String(raw ?? '').split(/[（(]/)[0] ?? '';
  const re = new RegExp(`\\b${milestonePrefixOf(self)}\\d{1,2}\\b`, 'gi');
  for (const tok of head.matchAll(re)) {
    const id = tok[0];
    if (id.toUpperCase() !== String(self).toUpperCase() && !out.includes(id)) out.push(id);
  }
  return out;
}
/** 状态词不是标题（防 `| S1 | false |` 这类证据表被当成排期表）。 */
const STATUS_TITLE_RE = /^(?:true|false|done|pending|doing|completed|进行中|待实施|已落地|已完成|未完成)$/i;

/**
 * 在一份 Markdown 里找 `| Sx | … |` 的**排期表**行。
 *
 * 只认两类表：
 *   ① 有表头且表头含 名称/标题/内容 之一（`§三` 实施步骤表）；
 *   ② 没有表头的单行（兼容旧口径 `| S2 | 手续费补齐 | … |`）。
 * **不认**证据表（如 `任务 | verified`）——否则标题会被取成 `false`。
 */
function findScheduleRow(lines: string[], ms: string): ScheduleRowMeta | null {
  let i = 0;
  while (i < lines.length) {
    if (!/^\s*\|/.test(lines[i]!)) { i++; continue; }
    const rows: Array<{ cells: string[]; line: number }> = [];
    while (i < lines.length && /^\s*\|/.test(lines[i]!)) {
      rows.push({ cells: splitTableCells(lines[i]!), line: i });
      i++;
    }
    const header = rows.length >= 2 && isTableSeparator(rows[1]!.cells) ? rows[0]!.cells : null;
    const data = header ? rows.slice(2) : rows;
    for (const row of data) {
      if (normalizeCell(row.cells[0] ?? '') !== normalizeCell(ms)) continue;
      if (!header) {
        // 兼容旧口径：无表头单行取第二列；状态词不认。
        const title = String(row.cells[1] ?? '').trim();
        if (!title || STATUS_TITLE_RE.test(title)) continue;
        return { title, acceptance: '', dependsOn: [], mainFiles: '', rollback: '', start: row.line };
      }
      // 有表头但不是排期表（无标题列）⇒ 这张表不认，继续找下一张。
      const titleIdx = headerIndexOf(header, TITLE_HEADERS);
      if (titleIdx < 0) break;
      const title = String(row.cells[titleIdx] ?? '').trim();
      if (!title || STATUS_TITLE_RE.test(title)) break;
      const acceptIdx = headerIndexOf(header, ACCEPT_HEADERS);
      const depIdx = headerIndexOf(header, DEP_HEADERS);
      const fileIdx = headerIndexOf(header, FILE_HEADERS);
      const rollbackIdx = headerIndexOf(header, ROLLBACK_HEADERS);
      const acceptance = acceptIdx >= 0 ? String(row.cells[acceptIdx] ?? '').trim() : '';
      const depsRaw = depIdx >= 0 ? String(row.cells[depIdx] ?? '').trim() : '';
      return {
        title,
        acceptance: EMPTY_CRITERIA.has(acceptance) ? '' : acceptance,
        dependsOn: dependencyTokens(depsRaw, ms),
        mainFiles: fileIdx >= 0 ? String(row.cells[fileIdx] ?? '').trim() : '',
        rollback: rollbackIdx >= 0 ? String(row.cells[rollbackIdx] ?? '').trim() : '',
        start: row.line,
      };
    }
  }
  return null;
}

/**
 * zx_20261205_2 B1：**章节内**取验收判据。
 *
 * 接受两种人类常见写法（同一章节内，先到先得）：
 *   ① 独立行 `**Sx 验收判据**` / `**验收判据**`；
 *   ② 行内 `- **验收判据**：`（冒号后的文字算第一条，后续列表项继续收）。
 * 不跨章节、不吃别的里程碑的判据；空判据返回空串（调用方仍拒绝建单）。
 */

/** 列表项文字（`- ` / `* ` / `1.` / `1)` / `1、` / `（1）` / `①`… / `一、`）；非列表项返回 null。 */
function listItemText(line: string): string | null {
  const t = String(line ?? '');
  let m = /^\s*[-*]\s+(.+?)\s*$/.exec(t);
  if (m) return m[1]!;
  m = /^\s*\d{1,2}[.)、]\s*(.+?)\s*$/.exec(t);
  if (m) return m[1]!;
  m = /^\s*[（(]\d{1,2}[)）]\s*(.+?)\s*$/.exec(t);
  if (m) return m[1]!;
  // zx_20261207_5 S2（泛化）：方案常用 ①②③ 编号（真标本 A_20261207_1 S1–S12 全是此形）。
  //   圆圈号保留在文字前——它是判据的顺序与审计锚点，不是装饰。
  m = /^\s*([①②③④⑤⑥⑦⑧⑨⑩⑪⑫⑬⑭⑮⑯⑰⑱⑲⑳])\s*(.+?)\s*$/.exec(t);
  if (m) return `${m[1]} ${m[2]}`;
  // 中文序号列举（`一、` / `（一）`）：判据块内同样是列表项。
  m = /^\s*[一二三四五六七八九十]{1,3}[、.．]\s*(.+?)\s*$/.exec(t);
  if (m) return m[1]!;
  m = /^\s*[（(][一二三四五六七八九十]{1,3}[)）]\s*(.+?)\s*$/.exec(t);
  if (m) return m[1]!;
  return null;
}

/**
 * 判据标签的人类常见写法（`**验收标准**` 在实际方案里比 `**验收判据**` 更常见）。
 *
 * zx_20261209_2 F6（泛化）：不同模型/不同轮次生成的方案，判据标签写法差异极大——
 *   · 粗体（`**验收判据**：`）与纯文本行（`验收判据：`，真标本 `zx_20261209_1/03_里程碑拆分.md`）并存；
 *   · 中文除验收/完成外，还有 验收清单/验收方式/完成条件/通过标准/判定标准/检查项；
 *   · 英文方案写 `Definition of Done / Acceptance Criteria / DoD`。
 * 只认粗体是“模型格式差异 → 空判据 → 拒建单”的直接病根（见本轮 F6 基线）。
 */
// zx_20261211_5 实施期热修：真标本 `zx_20261211_5.md` 9 个里程碑全写 `- 验收（机检）：`，
//   标签表无单独的「验收」⇒ 9/9 判据为空 ⇒「开始实施」建出 0 个任务。补 `验收` 兜底；
//   放在末尾，让 `验收判据/验收标准…` 等更具体的标签先命中。
const ACCEPT_LABELS_CN = '验收判据|验收标准|验收条件|验收要点|验收清单|验收方式|完成判据|完成标准|完成条件|通过标准|判定标准|检查项|判据|验收';
const ACCEPT_LABELS_EN = 'Definition\\s+of\\s+Done|Acceptance\\s+Criteria|DoD';
const ACCEPT_LABELS = `${ACCEPT_LABELS_CN}|${ACCEPT_LABELS_EN}`;
/** 标签后的括号注解（`验收判据（可机检）`）不算标签的一部分。 */
const LABEL_ANNOTATION = '(?:[（(][^）)]*[）)])?';

/** 判据来源（进回执：让人知道“判据是从哪种写法抽到的、哪份文档抽不到”）。 */
export type AcceptanceSource = 'bold' | 'heading' | 'plain' | 'table' | '';

function acceptanceFromSection(section: string, ms: string): { text: string; source: AcceptanceSource } {
  const lines = String(section ?? '').split(/\r?\n/);
  // zx_20261206_1 S18：兼容方案里常用的 `**判据**` 写法（不含“验收”二字）；`**验收判据**` 仍先到先得。
  // zx_20261207_5 S2（泛化）：标签扩到 验收标准/验收条件/验收要点/完成判据/完成标准，允许括号注解
  //   和 `#### 验收标准` 标题形——真方案里 `**验收标准**` 36 处、`**验收判据**` 仅 8 处。
  //   只在 `### Sx` 章节内调用本函数，不做全文匹配，避免把正文里的“判据”误当验收标准。
  const markerRe = new RegExp(`^\\s*(?:[-*]\\s*)?\\*\\*\\s*(?:${escapeRe(ms)}\\s*)?(?:${ACCEPT_LABELS})\\s*${LABEL_ANNOTATION}\\s*\\*\\*\\s*[：:]?\\s*(.*)$`, 'i');
  const headingMarkerRe = new RegExp(`^#{1,6}\\s+(?:${escapeRe(ms)}\\s*)?(?:${ACCEPT_LABELS})\\s*${LABEL_ANNOTATION}\\s*[：:]?\\s*(.*)$`, 'i');
  // F6：纯文本标签行（无粗体、无标题）——`验收判据：` / `前置：` 一类模型常见写法。
  //   只认**行首**（可带引用符/列表符），避免正文里“验收判据：见下”之类的引用被误当起点。
  const plainMarkerRe = new RegExp(`^\\s*(?:>\\s*)?(?:[-*]\\s*)?(?:${escapeRe(ms)}\\s*)?(?:${ACCEPT_LABELS})\\s*${LABEL_ANNOTATION}\\s*[：:]\\s*(.*)$`, 'i');
  let start = -1;
  let inline = '';
  let source: AcceptanceSource = '';
  for (let i = 0; i < lines.length; i++) {
    const bold = markerRe.exec(lines[i]!);
    if (bold) { start = i; inline = String(bold[1] ?? '').trim(); source = 'bold'; break; }
    const heading = headingMarkerRe.exec(lines[i]!);
    if (heading) { start = i; inline = String(heading[1] ?? '').trim(); source = 'heading'; break; }
    const plain = plainMarkerRe.exec(lines[i]!);
    if (plain) { start = i; inline = String(plain[1] ?? '').trim(); source = 'plain'; break; }
  }
  if (start < 0) return { text: '', source: '' };
  const out: string[] = [];
  if (inline) out.push(inline);
  // zx_20261206_3 S2：方案常把「可复制命令」写成 fenced code block；块内 `# 1) …` 是注释，
  //   不能当标题提前 break（旧实现因此把整块判据读成空）。fence 内的行原样收入。
  let inFence = false;
  for (let j = start + 1; j < lines.length; j++) {
    const line = lines[j]!;
    const trimmed = line.trim();
    if (inFence) {
      if (/^```/.test(trimmed)) { inFence = false; continue; }
      out.push(line);
      continue;
    }
    if (/^```/.test(trimmed)) { inFence = true; continue; }
    if (/^#{1,4}\s/.test(line)) break;
    // zx_20261207_5 S2：`- **回滚**：…` 一类字段行是**下一个字段**，不是判据——
    //   旧实现只认 bullet，①②③ 行被跳过，第一条 bullet 恰是回滚行，验收被写成「回滚：…」。
    //   加粗标签含「判据/验收」的仍算判据续行。
    const field = /^\s*[-*]\s*\*\*\s*([^*]{1,20}?)\s*\*\*\s*[：:]/.exec(line);
    if (field && !/判据|验收/.test(field[1]!)) {
      if (out.length > 0) break;
      continue;
    }
    const item = listItemText(line);
    if (item !== null) { out.push(item); continue; }
    if (line.trim() === '') { if (out.length > 0) break; continue; }
    if (out.length > 0) break;
  }
  return { text: out.join('\n').trim().slice(0, MILESTONE_ACCEPTANCE_MAX_CHARS), source };
}

/**
 * A_20261205_5：章节内 `**依赖**：S1、S2` → 前置里程碑数组。
 *
 * zx_20261207_5 S3：方案也常用「档期行内联」写法——
 *   `- **档期**：…｜依赖：S1｜优先级 P0`（真标本 A_20261207_1 S2–S12）。
 *   括号是注记（`依赖：S3（与 S4 并行）` 里的 S4 是并行项、不是前置），依赖段在首个括号处截断。
 *
 * 只认**本里程碑章节内**的依赖字段（不扫全文：方案里其它里程碑的依赖不归它）；
 * 去自身、去重、保序；`无`/`—`/空 ⇒ 空数组。找不到即空数组（不猜）。
 */
function dependsOnFromSection(section: string, ms: string): string[] {
  const lines = String(section ?? '').split(/\r?\n/);
  // F6：不同模型/语言写的依赖标签——中文还有 前置/前置任务/依赖项，英文 Depends on/DependsOn。
  //   与判据标签同一思路：只认**字段行/行内字段**，不把正文里的“依赖”当依赖声明。
  const DEP_LABELS = '前置依赖|依赖项|依赖|前置任务|前置|Depends\\s+on|DependsOn';
  const boldRe = new RegExp(`\\*\\*\\s*(?:${DEP_LABELS})\\s*\\*\\*\\s*[：:]\\s*([^\\n]*)`, 'i');
  const inlineRe = new RegExp(`(?:^|[｜|])\\s*(?:[-*]\\s*)?(?:${DEP_LABELS})\\s*[：:]\\s*([^\\n｜|]*)`, 'i');
  for (const line of lines) {
    // 旧口径：加粗字段行 `**依赖**：…`
    const bold = boldRe.exec(line);
    if (bold) return dependencyTokens(bold[1]!, ms);
    // zx_20261207_5 S3（泛化）：行内联写法（行首或 ｜/| 分隔后的「依赖：…」），前缀按本里程碑号派生
    const inline = inlineRe.exec(line);
    if (inline) {
      const out = dependencyTokens(inline[1]!, ms);
      if (out.length > 0) return out;
    }
  }
  return [];
}

/**
 * 从一份 Markdown 里抽某里程碑的标题/章节/验收。
 *
 * 两种来源：`### Sx` 章节（详设）与 `§三` 类排期表（标题/完成判据/主要文件/回滚）。
 * 返回 null = 这份文档里没有该里程碑的 heading 或排期表行（不猜）。
 */
export function extractMilestoneBrief(markdown: string, milestone: string): MilestoneBriefParts | null {
  const ms = String(milestone ?? '').trim();
  if (!ms) return null;
  const lines = String(markdown ?? '').split(/\r?\n/);
  // zx_20261206_3 S2：认三种人写法——`### S1 名称`、`## 六、S1 · 名称`、`## S1 名称`。
  //   S 号必须紧跟（`S1.1` 不会被 `S1` 误命中）；分隔符可为空格或 `· : ： - —`。
  // zx_20261208_1 D6：再认「角括号标签」形——`### S1「一」：名称`（方案常给里程碑加一个
  //   中文短标签，旧分隔符类里没有 `「` ⇒ 整条 heading 认不出 ⇒ title/acceptance 全空 ⇒ 拒绝建单）。
  //   标签本身不是标题：`「一」` 只作锚点吸收，标题仍取其后分隔符之后的正文（`S1「一」名称` 也认）。
  const headingRe = new RegExp(
    // zx_20261207_5 S2（泛化）：分隔符再认 `.`（`### S1. 名称`）；`(?!\\.\\d)` 防 `S1.1` 被 S1 误认。
    `^#{2,4}\\s+(?:(?:[一二三四五六七八九十百0-9]+)[、.．]\\s*)?${escapeRe(ms)}(?!\\.\\d)(?:\\s*「[^」]*」)?(?:(?:\\s*[·:：\\-—.]\\s*|\\s+)(.*))?$`,
  );

  let headingTitle = '';
  let headingStart = -1;
  let headingLevel = 0;
  for (let i = 0; i < lines.length; i++) {
    const h = headingRe.exec(lines[i]);
    if (h) {
      headingTitle = String(h[1] ?? '').trim();
      headingStart = i;
      headingLevel = (lines[i]!.match(/^#+/) ?? [''])[0].length;
      break;
    }
  }
  const schedule = findScheduleRow(lines, ms);
  const tableTitle = schedule?.title ?? '';
  // 名称优先取排期表的短名（`| S2 | 手续费补齐 |`），heading 只在无表行时兜底；
  // 章节仍从 heading 取（§5 详设），只有 heading 不存在时才用表行起点。
  // zx_20261208_6 S2-2：表行第 0 列可能只是里程碑号（表头把「里程碑」当标题列时取到 `**S1**`）——
  //   此时回退 heading 标题，绝不把号本身当标题（否则会拼成 `S1 **S1**`）。
  const tableIsIdOnly = !!tableTitle && normalizeCell(tableTitle) === normalizeCell(ms);
  const title = tableIsIdOnly ? headingTitle : (tableTitle || headingTitle);
  const start = headingStart >= 0 ? headingStart : (schedule?.start ?? -1);
  const fromHeading = headingStart >= 0;
  if (!title) return null;

  let section = '';
  if (fromHeading) {
    // zx_20261206_3 S2：章节到**下一个 level ≤ 本 heading** 的标题为止——
    //   H2 的 `## 六、S1` 要包含内部 `### 6.1/6.2/6.3` 小节，判据行才进得来。
    //   fenced code 内的 `# 1) …` 是注释、不是标题：章节边界扫描必须先跳过 fence。
    let end = lines.length;
    let inFence = false;
    for (let i = start + 1; i < lines.length; i++) {
      const trimmed = lines[i]!.trim();
      if (/^```/.test(trimmed)) { inFence = !inFence; continue; }
      if (inFence) continue;
      const hm = /^(#{1,4})\s/.exec(lines[i]!);
      if (hm && hm[1]!.length <= headingLevel) { end = i; break; }
    }
    section = lines.slice(start + 1, end).join('\n').trim().slice(0, MILESTONE_SECTION_MAX_CHARS);
  }

  // 验收：优先章节内判据（独立行 / 行内 `- **验收判据**：` / 纯文本 `验收判据：`）；没有再取排期表「完成判据」列。
  const acceptanceHit = section ? acceptanceFromSection(section, ms) : { text: '', source: '' as AcceptanceSource };
  let acceptance = acceptanceHit.text;
  let acceptanceSource: AcceptanceSource = acceptanceHit.source;
  if (!acceptance && schedule?.acceptance) { acceptance = schedule.acceptance; acceptanceSource = 'table'; }

  // zx_20261207_5 S3（泛化）：依赖优先取章节内的字段行；章节没有则回退排期表「依赖」列。
  //   两条路都按同一前缀/括号口径解析（`dependencyTokens`），不另立一套。
  const sectionDeps = section ? dependsOnFromSection(section, ms) : [];
  return {
    title,
    section,
    acceptance,
    acceptanceSource,
    ...(schedule?.mainFiles ? { mainFiles: schedule.mainFiles } : {}),
    ...(schedule?.rollback ? { rollback: schedule.rollback } : {}),
    dependsOn: sectionDeps.length > 0 ? sectionDeps : (schedule?.dependsOn ?? []),
  };
}

/** 用一份命中文档构造实施任务简报；未命中返回 null。 */
export function buildPlanMilestoneBrief(input: {
  planTitle: string;
  milestone: string;
  markdown: string;
  docPath: string;
  /** 给任务描述用的相对路径；缺省用 docPath */
  relDocPath?: string;
}): PlanMilestoneBrief | null {
  const ms = String(input.milestone ?? '').trim();
  const parts = extractMilestoneBrief(input.markdown, ms);
  if (!parts) return null;
  const planTitle = String(input.planTitle ?? '').trim();
  const doc = String(input.relDocPath ?? '').trim() || String(input.docPath ?? '').trim();
  // zx_20261203_4 S2：描述首行不再原样写方案任务标题——标题里的「核实/方案规划」会污染
  // 形态/题意判定（真标本 S0 被判 research/核验类）。方案标题仍在返回值 `planTitle` 与
  // `scheme_ref.plan_task_id` 上，界面需要时从方案任务读。
  // zx_20261212_2 B5（F3）：不再写死「§5」——不同方案的里程碑章节不同（本方案在 §三）。
  const head = `按所属方案任务的 ${ms} 实施。`
    + (doc ? `\n方案文档：${doc}（${ms}）` : '');
  const body = parts.section
    ? `\n\n${parts.section}`
    : '\n\n请先读该方案文档，确认改动面与验收判据。';
  // zx_20261204_10 S1：排期表的「主要文件 / 回滚方式」一并写进描述——任务题面不再只有 80 字，
  //   执行体不必先猜改动面；这两列是方案原文，不编。
  const meta = [
    parts.mainFiles ? `主要文件：${parts.mainFiles}` : '',
    parts.rollback ? `回滚方式：${parts.rollback}` : '',
  ].filter(Boolean).join('\n');
  const metaBlock = meta ? `\n\n${meta}` : '';
  // zx_20261203_7 S1-B：把方案**全局边界**（非目标 + 受控仓库）一并写进任务描述——
  //   真标本 S6 题面只有里程碑分节，agent 因此看不到「不改造老小程序(mp/)」这条全局非目标。
  const boundaries = extractPlanBoundaries(input.markdown)?.text ?? '';
  const boundaryBlock = boundaries
    ? `\n\n【方案全局边界（所有里程碑适用）】\n${boundaries}`
    : '';
  return {
    milestone: ms,
    title: `${ms} ${parts.title}`.trim(),
    description: `${head}${body}${metaBlock}${boundaryBlock}`,
    acceptance: parts.acceptance,
    acceptanceSource: parts.acceptanceSource ?? '',
    docPath: String(input.docPath ?? ''),
    planTitle,
    boundaries,
    dependsOn: parts.dependsOn ?? [],
  };
}

/**
 * F6：多份候选文档之间的**唯一裁决**（候选选择从 `admin.ipc` 抽成纯函数，rr 可直测）。
 *
 * 病根：旧实现只按 `description.length` 取最长 ⇒ 一份“更啰嗦但判据写法未被识别”的草稿
 *   可以压过“稍短但判据可机检”的定稿；空判据再被拒绝建单，沿依赖链放大为整批 0 任务
 *   （真标本 2026-12-09：03_里程碑拆分.md 长 2185 字/判据 0，定稿 2168 字/判据 657）。
 *
 * 口径：**判据可用者绝对优先**；同档再比章节长度（长文更可能是详设）；判据皆空时退回最长候选，
 *   由调用方如实拒绝（不在这里伪造判据）。依赖只补空字段、不覆盖已有值——同一方案族文档，
 *   一份没写依赖而另一份写了，取写了的；两份都写就尊重正文。
 */
export interface PickBriefOptions {
  /**
   * 同一档内的优先候选（如**顶层终稿**优先于子目录中间稿）。
   * 只在“都有/都没有判据”的同档内生效——不能让一份草稿因位置优先而遮住唯一有判据的文档。
   */
  isPreferred?: (candidate: PlanMilestoneBrief) => boolean;
}

export function pickBestMilestoneBrief(
  candidates: PlanMilestoneBrief[],
  opts: PickBriefOptions = {},
): PlanMilestoneBrief | null {
  const list = (candidates ?? []).filter(Boolean);
  if (list.length === 0) return null;
  const usable = list.filter((c) => String(c.acceptance ?? '').trim().length > 0);
  const pool = (usable.length > 0 ? usable : list).slice();
  const preferred = opts.isPreferred ?? (() => false);
  pool.sort((a, b) => (Number(preferred(b)) - Number(preferred(a)))
    || b.description.length - a.description.length
    || String(b.acceptance ?? '').length - String(a.acceptance ?? '').length);
  const best = pool[0]!;
  if ((best.dependsOn?.length ?? 0) === 0) {
    const donor = list.find((c) => (c.dependsOn?.length ?? 0) > 0);
    if (donor) best.dependsOn = [...donor.dependsOn!];
  }
  return best;
}

/** 文档里找不到该里程碑时的兜底：不编标题，只给可执行的 ${ms} 实施。 */
export function buildPlanMilestoneFallback(planTitle: string, milestone: string, docPath = ''): PlanMilestoneBrief {
  const ms = String(milestone ?? '').trim();
  const pt = String(planTitle ?? '').trim();
  const doc = String(docPath ?? '').trim();
  return {
    milestone: ms,
    title: `${ms} 实施`,
    description: `按所属方案任务的 ${ms} 实施。`
      + (doc ? `\n方案文档：${doc}` : '')
      + '\n请先读该方案任务的方案文档，确认改动面与验收判据。',
    acceptance: '',
    docPath: doc,
    planTitle: pt,
    boundaries: '',
    dependsOn: [],
  };
}
