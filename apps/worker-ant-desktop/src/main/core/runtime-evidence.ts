/**
 * zx_20261105_1 M1（佛学·缘起 / 王阳明·知行合一）：**运行证据**——判卷可引用的执行留痕。
 *
 * 病根（真库标本 `16074137`）：判卷只看"模型有没有说没通过"，不看"这件事到底跑没跑"。
 * 该任务判据含「重启后端不报错」，全会话却只有 `read_file/list_files/search_content`，
 * 从未重启、从未执行命令，账上仍是 `verified:true, 2/2`。
 *
 * 治法：把每次真正落到 shell 的动作（成功/失败/超时/被守卫拒绝）记进独立表，判卷条目的
 * `evidence_refs` 只能引用本任务账上的 `run:<id>`。独立表而非 `context_json`：
 * 后者是高频读改写热点，每步一条 JSON 写入既放大覆写兄弟键的风险，也无法按任务检索。
 *
 * 纪律：写入 best-effort（证据缺失不得拖垮执行）；命令脱敏并截断；只读函数失败返回空集。
 * 本模块零 electron 依赖，rr 可直跑真实现。
 */
import type Database from 'better-sqlite3';
import crypto from 'node:crypto';

/** 建表真源——`database.ts` 与 rr 夹具**同引这一份**（防夹具与生产建表漂移）。 */
export const RUNTIME_EVIDENCE_DDL = `
  CREATE TABLE IF NOT EXISTS wa_task_runtime_evidence (
    id TEXT PRIMARY KEY,
    task_id TEXT NOT NULL,
    tool TEXT NOT NULL,
    command TEXT,
    ok INTEGER NOT NULL,
    exit_code INTEGER,
    timed_out INTEGER NOT NULL DEFAULT 0,
    deny_reason TEXT,
    output_path TEXT,
    output_tail TEXT,
    created_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_rt_ev_task ON wa_task_runtime_evidence(task_id, created_at);
`;

export interface RuntimeEvidenceRow {
  id: string;
  task_id: string;
  tool: string;
  command: string | null;
  ok: number;
  exit_code: number | null;
  timed_out: number;
  deny_reason: string | null;
  output_path: string | null;
  output_tail: string | null;
  created_at: string;
  /**
   * SQLite 隐式行号（zx_20261204_9 S2）。本表列里没有它，`listRuntimeEvidence` 显式带出；
   * 仅用于同键重复行里挑"真正的那一条"（都无 tail 时取最大），不参与任何判卷判据。
   */
  rowid?: number;
}

export interface RecordRuntimeEvidenceInput {
  taskId: string;
  tool: string;
  command?: string;
  ok: boolean;
  exitCode?: number | null;
  timedOut?: boolean;
  denyReason?: string;
  /**
   * zx_20261105_1 M6：拒绝类别（`exploration_limit` / `illegal_char` / `not_in_whitelist` / `destructive`）。
   * 不新增列——落库时并入 `deny_reason` 前缀（`deny_kind=<kind>; <原因>`），任务详情「运行证据」照现有格式可见。
   */
  denyKind?: string;
  outputPath?: string;
  outputTail?: string;
}

const COMMAND_LIMIT = 500;
const TAIL_LIMIT = 2000;

/**
 * 命令脱敏：把显式口令/令牌值换成 `***`（保留键名以便判卷知道跑的是什么），
 * 再对常见密钥前缀做遮蔽。只在**落库**这一层做，模型可见的工具回话逐字节不变。
 */
export function redactCommand(raw: string): string {
  return raw
    .replace(/(--?(?:password|passwd|token|secret|api[-_]?key)(?:=|\s+))("[^"]*"|'[^']*'|\S+)/gi, '$1***')
    .replace(/\b([A-Za-z0-9_]*(?:PASSWORD|PASSWD|TOKEN|SECRET|API_KEY))=("[^"]*"|'[^']*'|\S+)/g, '$1=***')
    .replace(/\b(sk|ak)_[A-Za-z0-9_-]{8,}/g, '$1_***')
    .replace(/\bsk-[A-Za-z0-9_-]{8,}/g, 'sk-***');
}

export function evidenceIdOf(row: Pick<RuntimeEvidenceRow, 'id'>): string {
  return `run:${row.id}`;
}

/**
 * 拒绝原因的落库形态：`deny_kind=<kind>; <原因>`（无 kind 时原样截断）。
 * **只**影响证据账；工具回给模型的 JSON 不经此函数（模型可见文案逐字节不变）。
 */
export function denyReasonText(reason: unknown, kind?: unknown): string | null {
  if (reason == null && kind == null) return null;
  const text = reason == null ? '' : String(reason);
  const k = kind == null ? '' : String(kind).trim();
  return ((k ? `deny_kind=${k}; ` : '') + text).slice(0, COMMAND_LIMIT);
}

/** 只 INSERT；写失败返回 null（证据缺失不得拖垮执行）。返回原始行 id（引用时经 `evidenceIdOf`）。 */
/** 写证据所需的最小库接口——`background-jobs.ts` 的 `BackgroundDb` 可直接满足，无需强转。 */
export interface RuntimeEvidenceDb {
  prepare(sql: string): { run(...args: unknown[]): unknown };
}

export function recordRuntimeEvidence(db: RuntimeEvidenceDb, input: RecordRuntimeEvidenceInput): string | null {
  try {
    const id = crypto.randomUUID();
    db.prepare(
      `INSERT INTO wa_task_runtime_evidence
        (id, task_id, tool, command, ok, exit_code, timed_out, deny_reason, output_path, output_tail, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      id,
      input.taskId,
      String(input.tool || 'unknown'),
      input.command == null ? null : redactCommand(String(input.command)).slice(0, COMMAND_LIMIT),
      input.ok ? 1 : 0,
      input.exitCode == null ? null : input.exitCode,
      input.timedOut ? 1 : 0,
      denyReasonText(input.denyReason, input.denyKind),
      input.outputPath == null ? null : String(input.outputPath),
      input.outputTail == null ? null : String(input.outputTail).slice(-TAIL_LIMIT),
      new Date().toISOString(),
    );
    return id;
  } catch {
    return null; // 表不存在/写盘失败：判卷少一条证据，不阻断执行
  }
}

/**
 * 本任务的运行证据，按时间倒序；读失败返回空集（不抛）。
 *
 * zx_20261214_1 B1（M3）：`limit <= 0` ⇒ **全量**（不拼 LIMIT）。验收索引必须与判卷提示词
 * 同一集合——旧实现固定只取最近 20 条，提示词里的会话行却带着更早的 `[run:<id>]`，判卷模型
 * 引用了库里真实存在、但落在 20 条窗口外的 run，就被判「不在本任务账上」。展示口仍显式传 50/20。
 */
export function listRuntimeEvidence(db: Database.Database, taskId: string, limit = 20): RuntimeEvidenceRow[] {
  try {
    // `rowid` 显式带出：本表列里没有它，但展示折叠需要它做同键同刻的稳定取舍。
    const sql = 'SELECT rowid AS rowid, * FROM wa_task_runtime_evidence WHERE task_id = ? ORDER BY created_at DESC, rowid DESC';
    if (limit <= 0) return db.prepare(sql).all(taskId) as RuntimeEvidenceRow[];
    return db.prepare(`${sql} LIMIT ?`).all(taskId, Math.max(1, limit)) as RuntimeEvidenceRow[];
  } catch {
    return [];
  }
}

/**
 * zx_20261204_9 S2「折」：**展示层**只读折叠——同一命令被重复记账时，详情页不再并排摆两行。
 *
 * 键：`task_id|tool|command|created_at`（`command` 的 null 归一为空串）。同键保留
 * `output_tail` 非空的那条；都空则保留 `rowid` 最大的一条（无 rowid 时按输入序第一条——
 * `listRuntimeEvidence` 已按 `created_at DESC, rowid DESC` 排过，首条即最大）。
 *
 * 纪律（不可越界）：
 *   · **纯函数**：不改输入数组/行、不删库、不碰 `wa_task_runtime_evidence` 的行；
 *   · 只给**展示口**用（`task:get.runtimeEvidence`）。判卷索引（`exec-evidence.ts` /
 *     `acceptance-check.ts`）仍走 `listRuntimeEvidence` 原件，`run:<id>` 一条不少；
 *   · `enabled=false`（开关 `engine.runtime_evidence_collapse` 关）⇒ 逐字回原数组，一键回退。
 */
export function collapseRuntimeEvidenceForDisplay(
  rows: readonly RuntimeEvidenceRow[] | null | undefined,
  enabled = true,
): RuntimeEvidenceRow[] {
  const input = rows ?? [];
  if (!enabled) return [...input];
  const groups = new Map<string, RuntimeEvidenceRow[]>();
  for (const r of input) {
    const key = [r.task_id, r.tool, r.command ?? '', r.created_at].join('\u0000');
    const bucket = groups.get(key);
    if (bucket) bucket.push(r);
    else groups.set(key, [r]);
  }
  const out: RuntimeEvidenceRow[] = [];
  for (const bucket of groups.values()) {
    if (bucket.length === 1) { out.push(bucket[0]!); continue; }
    const withTail = bucket.filter((r) => (r.output_tail ?? '').trim() !== '');
    const pool = withTail.length > 0 ? withTail : bucket;
    // 多条都有 tail 时取 rowid 最大；无 rowid 时 reduce 稳定返回首条（输入已按 rowid DESC）。
    out.push(pool.reduce((best, r) => (Number(r.rowid ?? -Infinity) > Number(best.rowid ?? -Infinity) ? r : best)));
  }
  return out;
}

const oneLine = (s: string, max: number): string => s.replace(/\s+/g, ' ').trim().slice(0, max);

/**
 * 固定格式、可反证：`[运行证据 run:<id>] tool=… ok=… exit=… timedOut=… cmd=… tail=…`，
 * 被守卫拒绝者以 `deny=<原因>` 代替退出码/输出。判卷提示词引用 `run:<id>` 即引这一段。
 */
/** A_20261205_5 D：测试/编译类命令（只有这类才做「编辑后未复测」判定）。 */
const TEST_COMMAND_RE = /(?:^|[\s;&|])(?:python3?\s+)?(?:[^\s]*\/)?(?:test_[^\s]+\.py|pytest|py_compile|tsc|vitest|npm\s+test|pnpm[^\n]*\btest\b)/;

function _epochOf(isoish: string | null | undefined): number {
  const s = String(isoish || '').trim();
  if (!s) return NaN;
  // SQLite 的 `created_at` 是 UTC `YYYY-MM-DD HH:MM:SS`（无时区）；补 `T`/`Z` 再解析，
  // 不能直接 Date.parse（会被当本地时区，陈旧判定整体偏移 8 小时）。
  const t = Date.parse(s.includes('T') ? s : s.replace(' ', 'T') + 'Z');
  return Number.isFinite(t) ? t : NaN;
}

export function renderRuntimeEvidence(
  rows: readonly RuntimeEvidenceRow[] | null | undefined,
  opts?: { staleBefore?: string },
): string {
  const staleMs = _epochOf(opts?.staleBefore);
  return (rows ?? []).map((r) => {
    const head = `[运行证据 ${evidenceIdOf(r)}] tool=${r.tool} ok=${r.ok ? 1 : 0}`;
    const at = r.created_at ? ` at=${r.created_at}` : '';
    // A_20261205_5 D：编辑后未复测的绿测不能替本轮作证（真标本 S2：08:23 绿、08:24 又改）。
    const stale = Number.isFinite(staleMs) && TEST_COMMAND_RE.test(r.command ?? '')
      && _epochOf(r.created_at) < staleMs;
    const staleTag = stale ? ' [陈旧：早于最后交付修改，不能作为本轮通过证据]' : '';
    if (r.deny_reason) return `${head}${at} deny=${oneLine(r.deny_reason, 300)} cmd=${oneLine(r.command ?? '', 300)}${staleTag}`;
    const exit = r.exit_code == null ? '-' : String(r.exit_code);
    return `${head}${at} exit=${exit} timedOut=${r.timed_out ? 1 : 0} cmd=${oneLine(r.command ?? '', 300)} tail=${oneLine(r.output_tail ?? '', TAIL_LIMIT)}${staleTag}`;
  }).join('\n');
}
