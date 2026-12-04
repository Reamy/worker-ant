/**
 * zx_20261202_7 S1：从方案文档抽「某个里程碑」的实施简报。
 *
 * 只做**只读**：给渲染层「新建实施任务」按钮提供标题 / 描述 / 验收草稿。
 * 不碰 DB、不碰 electron；rr 可直跑真实现。
 *
 * 抽取口径（与方案文档实际形状对齐）：
 *   · 标题：`### S0 前置缺陷修复与口径修正` 优先；无 heading 用排期表行 `| S0 | 名称 | ... |`。
 *   · 章节：heading 行之后到下一个 `###`/`##` 之前（有界 6000 字）。
 *   · 验收：章节内 `**S0 验收判据**` / `**验收判据**` 之后的 `- ` bullet（有界 3000 字）。
 *
 * 不猜：找不到标题/表行返回 null；调用方回兜底 `${milestone} 实施`。
 */
import { extractPlanBoundaries } from './plan-boundaries.js';

export interface MilestoneBriefParts {
  title: string;
  section: string;
  acceptance: string;
  /** 排期表「主要文件」列（没有则空串） */
  mainFiles?: string;
  /** 排期表「回滚方式」列（没有则空串） */
  rollback?: string;
}

export interface PlanMilestoneBrief {
  milestone: string;
  title: string;
  description: string;
  acceptance: string;
  /** 方案文档绝对路径；兜底为空串 */
  docPath: string;
  planTitle: string;
  /** zx_20261203_7 S1-B：方案全局边界（非目标 + 受控仓库）文本；抽不到为空串。 */
  boundaries: string;
}

export const MILESTONE_SECTION_MAX_CHARS = 6000;
export const MILESTONE_ACCEPTANCE_MAX_CHARS = 3000;

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** 一张表里的排期行（标题/完成判据/主要文件/回滚方式）。 */
interface ScheduleRowMeta {
  title: string;
  acceptance: string;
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

function isTableSeparator(cells: string[]): boolean {
  return cells.length > 0 && cells.every((c) => /^:?-{2,}:?$/.test(c.replace(/\s+/g, '')));
}

/** 表头按**名字**取列（去掉 `**`/反引号/空白后逐字比）；不按下标，表头顺序可乱。 */
function headerIndexOf(header: string[], names: readonly string[]): number {
  for (const name of names) {
    const i = header.findIndex((h) => h.replace(/[*`\s]/g, '') === name);
    if (i >= 0) return i;
  }
  return -1;
}

const TITLE_HEADERS = ['名称', '标题', '内容', '里程碑名称'] as const;
const ACCEPT_HEADERS = ['完成判据', '验收判据', '验收标准'] as const;
const FILE_HEADERS = ['主要文件', '文件'] as const;
const ROLLBACK_HEADERS = ['回滚方式', '回滚'] as const;
const EMPTY_CRITERIA = new Set(['', '—', '-', '–', '无', 'n/a', 'N/A']);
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
      if (row.cells[0] !== ms) continue;
      if (!header) {
        // 兼容旧口径：无表头单行取第二列；状态词不认。
        const title = String(row.cells[1] ?? '').trim();
        if (!title || STATUS_TITLE_RE.test(title)) continue;
        return { title, acceptance: '', mainFiles: '', rollback: '', start: row.line };
      }
      // 有表头但不是排期表（无标题列）⇒ 这张表不认，继续找下一张。
      const titleIdx = headerIndexOf(header, TITLE_HEADERS);
      if (titleIdx < 0) break;
      const title = String(row.cells[titleIdx] ?? '').trim();
      if (!title || STATUS_TITLE_RE.test(title)) break;
      const acceptIdx = headerIndexOf(header, ACCEPT_HEADERS);
      const fileIdx = headerIndexOf(header, FILE_HEADERS);
      const rollbackIdx = headerIndexOf(header, ROLLBACK_HEADERS);
      const acceptance = acceptIdx >= 0 ? String(row.cells[acceptIdx] ?? '').trim() : '';
      return {
        title,
        acceptance: EMPTY_CRITERIA.has(acceptance) ? '' : acceptance,
        mainFiles: fileIdx >= 0 ? String(row.cells[fileIdx] ?? '').trim() : '',
        rollback: rollbackIdx >= 0 ? String(row.cells[rollbackIdx] ?? '').trim() : '',
        start: row.line,
      };
    }
  }
  return null;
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
  const headingRe = new RegExp(`^#{3,4}\\s+${escapeRe(ms)}(?:\\s+(.*))?\\s*$`);

  let headingTitle = '';
  let headingStart = -1;
  for (let i = 0; i < lines.length; i++) {
    const h = headingRe.exec(lines[i]);
    if (h) {
      headingTitle = String(h[1] ?? '').trim();
      headingStart = i;
      break;
    }
  }
  const schedule = findScheduleRow(lines, ms);
  const tableTitle = schedule?.title ?? '';
  // 名称优先取排期表的短名（`| S2 | 手续费补齐 |`），heading 只在无表行时兜底；
  // 章节仍从 heading 取（§5 详设），只有 heading 不存在时才用表行起点。
  const title = tableTitle || headingTitle;
  const start = headingStart >= 0 ? headingStart : (schedule?.start ?? -1);
  const fromHeading = headingStart >= 0;
  if (!title) return null;

  let section = '';
  if (fromHeading) {
    let end = lines.length;
    for (let i = start + 1; i < lines.length; i++) {
      if (/^#{1,4}\s/.test(lines[i])) { end = i; break; }
    }
    section = lines.slice(start + 1, end).join('\n').trim().slice(0, MILESTONE_SECTION_MAX_CHARS);
  }

  // 验收：优先 `**Sx 验收判据**` bullet（更详细），没有再取排期表的「完成判据」列。
  let acceptance = '';
  const acceptRe = new RegExp(`^\\*\\*\\s*(?:${escapeRe(ms)}\\s*)?验收判据\\s*\\*\\*\\s*$`);
  for (let i = 0; i < lines.length; i++) {
    if (!acceptRe.test(lines[i])) continue;
    const bullets: string[] = [];
    for (let j = i + 1; j < lines.length; j++) {
      const line = lines[j]!;
      if (/^#{1,4}\s/.test(line)) break;
      const m = /^\s*[-*]\s+(.+?)\s*$/.exec(line);
      if (m) { bullets.push(m[1]!); continue; }
      if (line.trim() === '') { if (bullets.length > 0) break; continue; }
      if (bullets.length > 0) break;
    }
    acceptance = bullets.join('\n').slice(0, MILESTONE_ACCEPTANCE_MAX_CHARS);
    break;
  }
  if (!acceptance) acceptance = schedule?.acceptance ?? '';

  return {
    title,
    section,
    acceptance,
    ...(schedule?.mainFiles ? { mainFiles: schedule.mainFiles } : {}),
    ...(schedule?.rollback ? { rollback: schedule.rollback } : {}),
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
  const head = `按所属方案任务的 ${ms} 实施。`
    + (doc ? `\n方案文档：${doc}（§5 ${ms}）` : '');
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
    docPath: String(input.docPath ?? ''),
    planTitle,
    boundaries,
  };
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
  };
}
