/**
 * zx_20261204_9 S5「方·待」（维特根斯坦·意义即用法 / 道德经·知止）:
 *   **方案任务完成后，P/Q 待确认项的只读读模型**——让「方案里还没被裁定的问题」在待办页看得见。
 *
 * 三条纪律（与 `knowledge-inbox` 同形）：
 *   1. **只读**：不写任何表、不写 `wa_approvals`、不改任务状态；决定仍由人做（点进任务/文档核对）。
 *   2. **读不到 ≠ 0**：缺表、文档被删/改名、文档过大读不了 ⇒ `status:'error'`（带路径），
 *      只有「确实查过、确实没有待确认项」才是 `ok/0`。
 *   3. **计数精确、展示有界**：`count` 是抽到的全部条目数；`items` 只切前 `limit` 条（缺省 20，钳 1..100）。
 *
 * 文档来源**只借** `task-accounting.resolvePlanDocRows`（自有 doc 优先、无自有下钻子任务），
 * 不在本模块另写一份子树遍历。候选任务＝**已完成的根任务**且标题命中既有词表 `isPlanOrImplTask`；
 * 同一文档全局只抽一次（同一路径被多个交付物行登记时不重复）。
 *
 * ⚠ 零 electron / 零网络 / 零 LLM；只做 fs 只读 + db 只读。
 */
import fs from 'node:fs';
import { isPlanOrImplTask, resolvePlanDocRows } from './task-accounting.js';

/** 本模块用到的库窄面（只读）——rr 传内存库/受限库即可跑真实现。 */
export interface PlanPendingDb {
  prepare(sql: string): {
    all(...args: unknown[]): unknown[];
    get(...args: unknown[]): unknown;
  };
}

export interface PlanPendingItem {
  /** 方案任务 id（父任务优先；点击跳到该任务详情核对）。 */
  taskId: string;
  taskTitle: string;
  /** 方案文档绝对路径（来源 `resolvePlanDocRows`）。 */
  docPath: string;
  /** 条目原文（已去列表符与加粗标记，保留编号，如 `P1 …`）。 */
  item: string;
}

/** 成功（计数精确、条目有界）或如实失败——与 `knowledge-inbox` 的 `InboxGroup` 结构一致。 */
export type PlanPendingGroup =
  | { status: 'ok'; count: number; items: PlanPendingItem[] }
  | { status: 'error'; error: string };

export interface PlanPendingOpts {
  /** 最多展示多少条；缺省 20，钳在 1..100。 */
  limit?: number;
}

export const PLAN_PENDING_DEFAULT_LIMIT = 20;
export const PLAN_PENDING_MAX_LIMIT = 100;
/** 单份方案文档读取上限（防误登记的大文件拖垮待办页）。 */
const MAX_DOC_BYTES = 2 * 1024 * 1024;
/** 只扫 markdown（方案文档；证据/代码类交付物不在此读）。 */
const PLAN_DOC_RE = /\.(md|markdown)$/i;
/**
 * 只读「方案文档」：路径在 plans/（含 business-plan/）下，或文件名本身带方案/规划/排期/plan。
 *
 * 真库标本（2026-12-04）：plan 类父任务的子树交付物里混着别的仓库的 `参考项目/.../README.md`
 * 等陈旧路径（已不存在）；若对它们也 stat/read，一条历史残留就会把整组打成 error，
 * 待确认项反而全看不见。**窄化到方案文档**既是语义（只问方案里的取舍），也是对真实存量的必要护栏。
 */
const PLAN_PATH_RE = /(^|\/)(?:plans?|business-plans?)\//i;
const PLAN_NAME_RE = /plan|方案|规划|排期/i;
/** 行首待确认条目：`- Q1 …` / `- **P1 …`。 */
const ITEM_RE = /^-\s+(?:\*\*)?([PQ]\d{1,2})(?:\*\*)?(?=\s|$|[：:、，,。.．])/;
const HEADING_RE = /^#{1,6}\s/;
const CONFIRM_HEADING_RE = /^#{1,6}\s.*待确认/;
const FENCE_RE = /^\s*(```|~~~)/;

function clampLimit(v: unknown): number {
  const n = Math.floor(Number(v));
  if (!Number.isFinite(n) || n <= 0) return PLAN_PENDING_DEFAULT_LIMIT;
  return Math.min(PLAN_PENDING_MAX_LIMIT, Math.max(1, n));
}

function errText(e: unknown): string {
  return (e as Error)?.message || String(e);
}

function tableExists(db: PlanPendingDb, name: string): boolean {
  const row = db.prepare("SELECT 1 AS ok FROM sqlite_master WHERE type = 'table' AND name = ?").get(name) as
    | { ok?: number }
    | undefined;
  return Number(row?.ok) === 1;
}

/**
 * 从一份 markdown 抽「待确认」条目（导出以便 rr 单测抽词规则本身）。
 *
 * 章节优先：文内存在含「待确认」的标题时，只抽该标题下直到下一个标题之间的条目；
 * 无此类标题时退化为全文按行首正则抽（存量方案文档并不都有统一标题层级）。
 * 围栏代码块内的 `#` 与 `- P1` 一律不算。
 */
export function extractPlanPendingItems(markdown: string): string[] {
  const lines = String(markdown ?? '').split(/\r?\n/);
  let inFence = false;
  let inConfirm = false;
  let sawConfirmHeading = false;
  const section: string[] = [];
  const anywhere: string[] = [];
  for (const raw of lines) {
    if (FENCE_RE.test(raw)) {
      inFence = !inFence;
      continue;
    }
    if (inFence) continue;
    if (HEADING_RE.test(raw)) {
      inConfirm = CONFIRM_HEADING_RE.test(raw);
      if (inConfirm) sawConfirmHeading = true;
      continue;
    }
    const m = ITEM_RE.exec(raw);
    if (!m) continue;
    const text = raw
      .replace(/^-\s+/, '')
      .replace(/\*\*/g, '')
      .replace(/\s+/g, ' ')
      .trim();
    if (!text) continue;
    anywhere.push(text);
    if (inConfirm) section.push(text);
  }
  return sawConfirmHeading ? section : anywhere;
}

/** 是否把该交付物当「方案文档」读（扩展名 + 路径/文件名双判据，见上方真库标本）。 */
function isPlanDocPath(filePath: string): boolean {
  if (!PLAN_DOC_RE.test(filePath)) return false;
  if (PLAN_PATH_RE.test(filePath)) return true;
  const base = filePath.split(/[\\/]/).pop() ?? '';
  return PLAN_NAME_RE.test(base);
}

function readPlanDoc(filePath: string): string {
  let st: fs.Stats;
  try {
    st = fs.statSync(filePath);
  } catch (e) {
    throw new Error(`读不到方案文档 ${filePath}：${errText(e)}`);
  }
  if (!st.isFile()) throw new Error(`读不到方案文档 ${filePath}：不是文件`);
  if (st.size > MAX_DOC_BYTES) {
    throw new Error(`方案文档过大未扫描 ${filePath}：${st.size} 字节（上限 ${MAX_DOC_BYTES}）`);
  }
  try {
    return fs.readFileSync(filePath, 'utf-8');
  } catch (e) {
    throw new Error(`读不到方案文档 ${filePath}：${errText(e)}`);
  }
}

/**
 * 全量「方案待确认」读口。
 *
 * 候选任务：`status='completed'` ∧ **根任务**（`parent_task_id` 为 NULL 或 ''）∧ 标题命中
 * `isPlanOrImplTask`；子任务文档由 `resolvePlanDocRows` 下钻覆盖，不再逐个子任务重复遍历。
 * **整组一个 try/catch**：任何一步读不到（缺表/文档消失/过大）都如实回 `status:'error'`，
 * 绝不回落成 `ok/0`。
 */
export function listPlanPending(db: PlanPendingDb, opts: PlanPendingOpts = {}): PlanPendingGroup {
  const limit = clampLimit(opts.limit);
  try {
    if (!tableExists(db, 'wa_tasks')) return { status: 'error', error: '缺少表 wa_tasks' };
    if (!tableExists(db, 'wa_deliverables')) return { status: 'error', error: '缺少表 wa_deliverables' };
    // 只扫**根任务**：方案的执行子任务本就由 `resolvePlanDocRows` 下钻覆盖，再按子任务逐个遍历子树
    //   既重复又慢（真库 97 个规划类任务 ⇒ 每轮数百次递归查询）。根任务的两种存量写法（NULL 与 ''）都认。
    const tasks = db.prepare(
      `SELECT id, title FROM wa_tasks
        WHERE status = 'completed' AND (parent_task_id IS NULL OR parent_task_id = '')
        ORDER BY created_at DESC, id DESC`,
    ).all() as Array<{ id?: unknown; title?: unknown }>;
    const seenDocs = new Set<string>();
    const items: PlanPendingItem[] = [];
    for (const t of tasks) {
      const taskId = String(t.id ?? '');
      if (!taskId) continue;
      const taskTitle = String(t.title ?? '');
      // 词表单一真源：只扫「规划/排期/方案/计划/实施」类任务，避免把任意文档里的 P1/Q1 当待确认。
      if (!isPlanOrImplTask(taskTitle)) continue;
      const rows = resolvePlanDocRows(db as never, taskId);
      for (const row of rows) {
        const docPath = String(row.file_path ?? '').trim();
        if (!docPath || seenDocs.has(docPath) || !isPlanDocPath(docPath)) continue;
        seenDocs.add(docPath);
        const text = readPlanDoc(docPath);
        for (const item of extractPlanPendingItems(text)) {
          items.push({ taskId, taskTitle, docPath, item });
        }
      }
    }
    return { status: 'ok', count: items.length, items: items.slice(0, limit) };
  } catch (e) {
    return { status: 'error', error: errText(e) };
  }
}
