/**
 * zx_20261204_3 S1「省」：工具结果**分级折叠**——纯函数，零 electron、零网络，rr 可直跑。
 *
 * 病根：工具结果每轮随 messages 原样重发；`shell` 单次 stdout/stderr 已切 3000–5000 字符，
 *   但旧结果仍占着历史；`browser`/`search_content`/长 JSON 无折叠。省 token 的默认手段
 *   若是"少给上下文"，会与质量门禁正面对冲；本模块只折**噪声**，不折证据。
 *
 * 四条纪律：
 *   ① **证据不折**：`error` / `deny_kind` / `requires_privilege` / 验收结论 / `read_file` 原样透传；
 *   ② **不知道就说不知道**：低于阈值、折叠后不更短、解析失败 ⇒ 原样返回（`kind:'none'`）；
 *   ③ **原文可回取**：折叠文本带 handle；原文由 `tool-output-store` 在本 run 内保存；
 *   ④ **一处真源**：可折工具名单、上限、handle 拼法、模式词表都只在这里。
 *
 * ⚠ 本模块**不保存原文**（`foldToolResult` 无副作用）；保存由 `ToolOutputStore` 负责。
 *   `shadow` 模式由调用方决定"只算不换"，本模块只负责算。
 */

/** 三态：关 / 只记账 / 开启。缺省 `shadow`（先实证再切闸）。 */
export const TOOL_FOLD_MODES = ['off', 'shadow', 'on'] as const;
export type ToolFoldMode = (typeof TOOL_FOLD_MODES)[number];

/** 唯一的模式词表收窄口——脏值/缺省一律回 `shadow`（不猜"用户想开"）。 */
export function parseToolFoldMode(raw: unknown): ToolFoldMode {
  const v = typeof raw === 'string' ? raw.trim().toLowerCase() : '';
  return (TOOL_FOLD_MODES as readonly string[]).includes(v) ? (v as ToolFoldMode) : 'shadow';
}

/** 折叠上限（唯一真源）。 */
export const TOOL_FOLD_LIMITS = {
  /** 低于此字符数不折（短结果折了反而增加噪声）。 */
  minChars: 4000,
  /** 保留头/尾各多少行。 */
  headLines: 40,
  tailLines: 40,
  /** 中间额外保留的"关键行"上限（错误/警告/失败等）。 */
  keyLines: 20,
  /** JSON 数组最多保留多少项。 */
  maxJsonArrayItems: 20,
  /** 单次回取的最大字符数（防止一次把全文灌回去）。 */
  maxRetrieveChars: 12000,
  /** 本 run 原文仓上限（字节）。 */
  maxStoreBytesPerRun: 4 * 1024 * 1024,
} as const;

/**
 * 可折工具——**显式 allowlist**（不按类目一刀切，避免把 `read_file` 这类精确内容折掉）。
 * 只放"输出天然是日志/列表/网页文本"的工具；`read_file`/`read_document`/`view_image` 永不在此。
 */
export const FOLDABLE_TOOL_NAMES: ReadonlySet<string> = new Set([
  'execute_command',
  'bash',
  'git_clone',
  'search_content',
  'list_files',
  'file_retrieval',
  'search_web',
  'read_web',
  'browser_read',
]);

/** 折叠文本里出现的 handle 形（唯一拼法）：`h-<taskId 前 8>-<4 位序号>`。 */
export function makeFoldHandle(taskId: string, seq: number): string {
  const prefix = String(taskId ?? '').replace(/[^a-zA-Z0-9]/g, '').slice(0, 8) || 'task';
  const n = Math.max(0, Math.floor(Number(seq) || 0));
  return `h-${prefix}-${String(n).padStart(4, '0')}`;
}

export type FoldKind = 'none' | 'shell' | 'json' | 'text';

export interface FoldOmitted {
  lines?: number;
  items?: number;
  chars?: number;
}

export interface FoldResult {
  /** 给模型看的那份（`shadow` 时调用方仍返回原文）。 */
  text: string;
  rawChars: number;
  foldedChars: number;
  /** `null` = 未折叠（低于阈值/不更短/不可折）。 */
  handle: string | null;
  kind: FoldKind;
  omitted: FoldOmitted;
}

export interface FoldInput {
  toolName: string;
  result: string;
  taskId: string;
  /** 本 run 内递增的序号（只用于 handle，不参与内容判定）。 */
  seq: number;
}

/** 这些键里的长文本可以折（只折"日志/网页正文"这类噪声；error/message 永不折）。 */
const FOLDABLE_TEXT_KEYS = new Set(['stdout', 'stderr', 'content', 'text', 'output', 'log', 'logs']);

/** 关键行判据——只用于"中间还留哪些行"，不改变错误字段本身。 */
const KEY_LINE_RE = /(error|exception|traceback|failed|failure|denied|refused|fatal|warn|TODO|✗|FAIL)/i;

/** 一眼就该原样透传的标记（出现即不折，避免把权限/验收/询问折没）。 */
const NEVER_FOLD_MARKERS = /"?(requires_privilege|deny_kind|paused_partial|awaiting_input|acceptance_verdict|verdict)"?\s*:/;

function none(result: string, kind: FoldKind = 'none'): FoldResult {
  return { text: result, rawChars: result.length, foldedChars: result.length, handle: null, kind, omitted: {} };
}

function tryParseJson(text: string): unknown {
  const t = text.trim();
  if (!t.startsWith('{') && !t.startsWith('[')) return undefined;
  try {
    return JSON.parse(t) as unknown;
  } catch {
    return undefined;
  }
}

/** 按行折叠：头 + 关键行 + 尾，中间用一句省略标注。 */
function foldText(raw: string, handle: string, kind: FoldKind): { text: string; omitted: FoldOmitted } {
  const lines = raw.split('\n');
  const total = lines.length;
  const { headLines, tailLines, keyLines } = TOOL_FOLD_LIMITS;

  // 单行超长（压缩过的 JSON/日志一行到底）：按字符折，保留头尾。
  if (total <= 1) {
    const head = raw.slice(0, 2400);
    const tail = raw.slice(-1200);
    const omitted = Math.max(0, raw.length - head.length - tail.length);
    return {
      text: `[已折叠：原文 ${raw.length} 字符（单行）；可用 retrieve_tool_output("${handle}") 回取原文]\n${head}\n[... 省略 ${omitted} 字符 ...]\n${tail}`,
      omitted: { chars: omitted },
    };
  }

  if (total <= headLines + tailLines + keyLines) {
    // 行数不多，折了也省不了多少；交给调用方判"不更短 ⇒ 不折"。
    return { text: raw, omitted: {} };
  }

  const keep = new Set<number>();
  for (let i = 0; i < Math.min(headLines, total); i++) keep.add(i);
  for (let i = Math.max(0, total - tailLines); i < total; i++) keep.add(i);

  let keyAdded = 0;
  for (let i = headLines; i < total - tailLines && keyAdded < keyLines; i++) {
    if (!keep.has(i) && KEY_LINE_RE.test(lines[i]!)) {
      keep.add(i);
      keyAdded++;
    }
  }

  const kept = [...keep].sort((a, b) => a - b);
  const out: string[] = [];
  let omittedLines = 0;
  let prev = -1;
  for (const idx of kept) {
    if (prev >= 0 && idx > prev + 1) {
      const gap = idx - prev - 1;
      omittedLines += gap;
      out.push(`[... 省略 ${gap} 行 ...]`);
    }
    out.push(lines[idx]!);
    prev = idx;
  }
  const note = `[已折叠：原文 ${raw.length} 字符 / ${total} 行；省略 ${omittedLines} 行；可用 retrieve_tool_output("${handle}") 回取原文]`;
  return { text: `${note}\n${out.join('\n')}`, omitted: { lines: omittedLines } };
}

/** 折叠 JSON 里的长文本字段与长数组；返回是否真的变短。 */
function foldJson(parsed: unknown, handle: string): { value: unknown; changed: boolean; omitted: FoldOmitted } {
  if (parsed == null || typeof parsed !== 'object') return { value: parsed, changed: false, omitted: {} };
  const omitted: FoldOmitted = { lines: 0, items: 0, chars: 0 };
  let changed = false;

  const foldField = (holder: Record<string, unknown>, key: string): void => {
    const v = holder[key];
    if (typeof v !== 'string' || v.length < TOOL_FOLD_LIMITS.minChars) return;
    const f = foldText(v, handle, 'shell');
    if (f.text.length >= v.length) return;
    holder[key] = f.text;
    omitted.lines = (omitted.lines ?? 0) + (f.omitted.lines ?? 0);
    omitted.chars = (omitted.chars ?? 0) + (f.omitted.chars ?? 0);
    changed = true;
  };

  const foldArray = (holder: Record<string, unknown>, key: string): void => {
    const v = holder[key];
    if (!Array.isArray(v) || v.length <= TOOL_FOLD_LIMITS.maxJsonArrayItems) return;
    const shown = v.slice(0, TOOL_FOLD_LIMITS.maxJsonArrayItems);
    holder[key] = shown;
    holder[`${key}_folded`] = {
      total: v.length,
      shown: shown.length,
      note: `数组已折叠：原 ${v.length} 项，显示前 ${shown.length} 项；可用 retrieve_tool_output("${handle}") 回取原文`,
    };
    omitted.items = (omitted.items ?? 0) + (v.length - shown.length);
    changed = true;
  };

  if (Array.isArray(parsed)) {
    if (parsed.length > TOOL_FOLD_LIMITS.maxJsonArrayItems) {
      const shown = parsed.slice(0, TOOL_FOLD_LIMITS.maxJsonArrayItems);
      return {
        value: { items: shown, items_folded: { total: parsed.length, shown: shown.length, note: `数组已折叠：原 ${parsed.length} 项，显示前 ${shown.length} 项；可用 retrieve_tool_output("${handle}") 回取原文` } },
        changed: true,
        omitted: { items: parsed.length - shown.length },
      };
    }
    return { value: parsed, changed: false, omitted: {} };
  }

  const holder = parsed as Record<string, unknown>;
  for (const key of Object.keys(holder)) {
    if (FOLDABLE_TEXT_KEYS.has(key)) foldField(holder, key);
    else if (key === 'files' || key === 'items' || key === 'results' || key === 'rows') foldArray(holder, key);
  }
  return { value: holder, changed, omitted };
}

/**
 * 折叠一条工具结果。**永不抛**（异常一律按"不折"返回原文——折不了不能拖垮任务）。
 *
 * @returns `handle === null` 表示未折叠；调用方据此决定是否写入原文仓。
 */
export function foldToolResult(input: FoldInput): FoldResult {
  try {
    const result = String(input?.result ?? '');
    const toolName = String(input?.toolName ?? '');
    if (!FOLDABLE_TOOL_NAMES.has(toolName) || result.length < TOOL_FOLD_LIMITS.minChars) return none(result);
    if (NEVER_FOLD_MARKERS.test(result)) return none(result);

    const handle = makeFoldHandle(input.taskId, input.seq);
    const parsed = tryParseJson(result);

    if (parsed !== undefined && parsed !== null && typeof parsed === 'object') {
      const folded = foldJson(parsed, handle);
      if (!folded.changed) return none(result, 'json');
      const text = JSON.stringify(folded.value);
      if (text.length >= result.length) return none(result, 'json');
      return {
        text,
        rawChars: result.length,
        foldedChars: text.length,
        handle,
        kind: 'json',
        omitted: folded.omitted,
      };
    }

    const folded = foldText(result, handle, 'text');
    if (folded.text.length >= result.length) return none(result, 'text');
    return {
      text: folded.text,
      rawChars: result.length,
      foldedChars: folded.text.length,
      handle,
      kind: 'text',
      omitted: folded.omitted,
    };
  } catch {
    const raw = String(input?.result ?? '');
    return none(raw);
  }
}

/** 读设置用的最小库接口（与 DeviceDb 同形，避免本模块拉进 better-sqlite3 类型）。 */
export interface FoldSettingDb {
  prepare(sql: string): { get(...args: unknown[]): unknown };
}

/**
 * zx_20261204_4 S1：A/B 对照任务的**逐任务覆盖**键。
 *
 * 只给受控 A/B 任务用（`context_json.fold_ab_mode`）；普通任务不写这个键，读不到就回到全局设置。
 * 这样同一套执行体能在同一次实验里分别以 `shadow` / `on` 跑，而不用改全局设置、也不用起两份进程。
 */
export const FOLD_AB_MODE_KEY = 'fold_ab_mode';

/** 从任务上下文里取覆盖值；键不存在/不是合法模式 ⇒ `null`（不猜）。 */
function readTaskFoldOverride(db: FoldSettingDb, taskId: string): ToolFoldMode | null {
  try {
    const row = db.prepare('SELECT context_json FROM wa_tasks WHERE id = ?').get(taskId) as
      | { context_json?: string | null }
      | undefined;
    if (!row?.context_json) return null;
    const ctx = JSON.parse(row.context_json) as Record<string, unknown>;
    const raw = ctx[FOLD_AB_MODE_KEY];
    const v = typeof raw === 'string' ? raw.trim().toLowerCase() : '';
    return (TOOL_FOLD_MODES as readonly string[]).includes(v) ? (v as ToolFoldMode) : null;
  } catch {
    return null;
  }
}

/**
 * `engine.tool_result_fold` 的**唯一读取口**；读不到/脏值一律 `shadow`（不猜用户想开）。
 *
 * 给了 `taskId` 时先读逐任务覆盖（仅 A/B 任务会写），没有覆盖再读全局——覆盖只在 A/B 任务上存在，
 * 故普通任务的读取路径与旧实现逐字相同。
 */
export function readToolFoldMode(db: FoldSettingDb, taskId?: string): ToolFoldMode {
  if (taskId) {
    const override = readTaskFoldOverride(db, taskId);
    if (override) return override;
  }
  try {
    const row = db.prepare('SELECT value FROM wa_settings WHERE key = ?').get('engine.tool_result_fold') as
      | { value?: string }
      | undefined;
    return parseToolFoldMode(row?.value);
  } catch {
    return 'shadow';
  }
}

/** 给模型看的折叠说明（取回工具的描述也引用同一句，避免两处文案漂）。 */
export const TOOL_FOLD_RETRIEVE_HINT =
  '工具输出过长时会被折叠为头/尾/关键行，并带 handle；需要原文时用 retrieve_tool_output(handle) 回取（本 run 有效）。';
