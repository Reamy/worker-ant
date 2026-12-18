/**
 * zx_20261029_3 M3（道德经·善行无辙迹 / 毛选·不打无准备之仗）：**后台进程看得见、停得掉、退出带走**。
 *
 * 病根（M0 实测）：工具用 `runShellCommand` 起命令时 `detached: true` 让每条命令自成进程组——
 *   超时杀组因此杀得干净，但命令**正常返回**后留下的孙进程（`npm run dev &`、`tsx watch` 之类）
 *   既不在任何账上，也没有出口可停。用户只能从系统监视器里猜哪个是工蚁起的。
 *
 * 三件事、三处落点，互不越界：
 *   ① **记**：`register/settle/probe` 只写 `wa_background_jobs`（一张表、一份 DDL 真源）；
 *   ② **停**：`stopBackgroundJob` 只认登记表里的 id，杀前复核进程组是否仍在、命令行是否仍对得上；
 *   ③ **带走**：`stopTrackedBackgroundJobs` 在退出口上按登记表收（有界，失败不阻断）。
 *
 * 边界如实：
 *   - 只认 `pgid = pid`（POSIX `detached` 自成一组）；Windows 无进程组语义 ⇒ 登记照记，停止**如实回
 *     `unsupported`**，不假装杀得了。
 *   - 孤儿识别（`scanOrphanServiceChains`）**只报不杀**，且永不自动执行；用户点停才动手，动手前再核一次。
 *   - 本模块零 electron 依赖、可整库注入时钟/探活/ps（同 `settings-bool` / `pause-settlement` 范式），
 *     使受控回归能跑真实现。
 */
import { execFileSync, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
// zx_20261127_2 B1「证」：后台作业到终态也要留下可引用的运行证据（与前台同一本账）。
import { recordRuntimeEvidence } from './runtime-evidence.js';

/** 表 DDL 唯一真源：`database.ts` 与 rr 夹具同引这一份（夹具比生产宽松或乱序，断言就只是自我印证）。 */
export const BACKGROUND_JOBS_DDL = `
CREATE TABLE IF NOT EXISTS wa_background_jobs (
  id TEXT PRIMARY KEY,
  project_id TEXT DEFAULT '',
  task_id TEXT DEFAULT '',
  tool TEXT NOT NULL,
  command TEXT NOT NULL,
  cwd TEXT DEFAULT '',
  pgid INTEGER,
  pid INTEGER,
  started_at TEXT DEFAULT (datetime('now')),
  ended_at TEXT,
  exit_code INTEGER,
  status TEXT DEFAULT 'running',
  -- zx_20261127_2 B1：作业到终态时写入的运行证据原始 id（引用时拼 run:<id>）。
  run_id TEXT,
  -- 日志绝对路径：settle/stop 时按它读尾部写证据；旧行可为 NULL。
  log_path TEXT,
  -- zx_20261204_9 S1：1 = 只是前台命令的进程跟踪行（不走后台作业面板、不另写运行证据）。
  --   由调用点显式传（makeShellHooks=true / startBackgroundCommand=false），**不按命令名或 log_path 猜**。
  tracking_only INTEGER NOT NULL DEFAULT 0,
  leftover_probe_at TEXT,
  stopped_at TEXT,
  stop_signal TEXT
);
CREATE INDEX IF NOT EXISTS idx_wa_background_jobs_started ON wa_background_jobs(started_at DESC);
`;

/**
 * zx_20261204_9 S1：旧库补列 + 回填的迁移 SQL **唯一真源**。
 * `database.ts` 的 migrations 数组与 rr 夹具同引这两条（夹具手抄 SQL 就只是自我印证）。
 * 回填按 `COALESCE(log_path,'')=''` 认「此前没有日志 → 前台跟踪行」；`AND tracking_only = 0`
 * 使重复启动不重扫已回填行（幂等）。
 */
export const BACKGROUND_JOBS_TRACKING_ONLY_COLUMN =
  'ALTER TABLE wa_background_jobs ADD COLUMN tracking_only INTEGER NOT NULL DEFAULT 0';
export const BACKGROUND_JOBS_TRACKING_ONLY_BACKFILL =
  "UPDATE wa_background_jobs SET tracking_only = 1 WHERE COALESCE(log_path, '') = '' AND tracking_only = 0";

/** `running` = 命令在途；`leftover` = 命令已落幕但进程组仍活；`exited` = 组已不在；
 *  `stopped` = 用户/退出路径停掉；`unsupported` = 未曾起得来（spawn 失败），如实登记不假装在跑。 */
export type BackgroundJobStatus = 'running' | 'leftover' | 'exited' | 'stopped' | 'unsupported';

export interface BackgroundJobRow {
  id: string;
  project_id: string;
  task_id: string;
  tool: string;
  command: string;
  cwd: string;
  pgid: number | null;
  pid: number | null;
  started_at: string;
  ended_at: string | null;
  exit_code: number | null;
  status: BackgroundJobStatus;
  /** zx_20261127_2 B1：终态后写入的运行证据原始 id（引用时 `run:<id>`）；未到终态/写失败为 null。 */
  run_id: string | null;
  /** 作业日志绝对路径（settle 时读尾部写证据）；旧行/无日志为 null。 */
  log_path: string | null;
  /** zx_20261204_9 S1：1 = 前台命令的进程跟踪行（不上后台作业面板、不重复写运行证据）。 */
  tracking_only: number;
  leftover_probe_at: string | null;
  stopped_at: string | null;
  stop_signal: string | null;
}

/** 仅需 prepare().run()/.get()/.all() 的最小库接口——使本模块可脱 better-sqlite3 跑真逻辑。 */
export interface BackgroundDb {
  prepare(sql: string): {
    run(...args: unknown[]): unknown;
    get(...args: unknown[]): unknown;
    all(...args: unknown[]): unknown[];
  };
}

export interface GroupAliveDeps {
  /** 进程组是否仍活（负 pgid 发 0 号信号）。可注入以便受控回归。 */
  isAlive?: (pgid: number) => boolean;
  /** 该进程组的命令行（复核用）；取不到返回 null（不猜）。 */
  groupCommand?: (pgid: number) => string | null;
  killGroup?: (pgid: number, signal: NodeJS.Signals) => void;
  sleep?: (ms: number) => Promise<void>;
  platform?: NodeJS.Platform;
  /** SIGTERM 之后的宽限（ms），再 SIGKILL。 */
  graceMs?: number;
}

const POSIX = process.platform !== 'win32';

/**
 * 负 pgid 发 0 号信号：进程组里只要还有一个活口就不抛。EPERM 说明「活着但不归我」——仍算活。
 *
 * ⚠ 红线：`0` / 负数 / 非数在 POSIX 语义里不是"某个组"——`kill(0, sig)` 广播给**调用者自己的**进程组，
 *   负数除 -1 外不可移植。账上一旦出现这种值（解析缺陷、外部写入），探活会恒真、停止会带走
 *   工蚁自己或整台机器。故非正整数一律按"不是活组"处置，**不发任何信号**。
 */
export function defaultIsAlive(pgid: number): boolean {
  if (!Number.isFinite(pgid) || pgid <= 0) return false;
  try {
    process.kill(-pgid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'EPERM';
  }
}

function defaultKillGroup(pgid: number, signal: NodeJS.Signals): void {
  if (!Number.isFinite(pgid) || pgid <= 0) return;
  try { process.kill(-pgid, signal); } catch { /* 已退出 */ }
}

/** 命令行取「该组内第一个进程的 command」；解析失败返回 null（不猜）。 */
function defaultGroupCommand(pgid: number): string | null {
  try {
    const out = execFileSync('ps', ['-eo', 'pgid=,command='], { encoding: 'utf-8', timeout: 3000 });
    for (const line of out.split('\n')) {
      const m = line.match(/^\s*(\d+)\s+(.*)$/);
      if (m && Number(m[1]) === pgid) return m[2].trim();
    }
    return null;
  } catch { return null; }
}

const realSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

function toInt(v: unknown): number | null {
  // ⚠ `Number(null) === 0`、`Number('') === 0`：裸 cast 会把"没有值"变成"进程组 0"，
  //   而 pgid 0 在 POSIX 里正是**本进程组**——探活恒真、停止会把自己带走（实测踩中，见方案 M3）。
  if (v == null || v === '') return null;
  const n = typeof v === 'number' ? v : Number(v);
  return Number.isFinite(n) ? n : null;
}

function viewRow(raw: Record<string, unknown>): BackgroundJobRow {
  return {
    id: String(raw.id ?? ''),
    project_id: String(raw.project_id ?? ''),
    task_id: String(raw.task_id ?? ''),
    tool: String(raw.tool ?? ''),
    command: String(raw.command ?? ''),
    cwd: String(raw.cwd ?? ''),
    pgid: toInt(raw.pgid),
    pid: toInt(raw.pid),
    started_at: String(raw.started_at ?? ''),
    ended_at: raw.ended_at == null ? null : String(raw.ended_at),
    exit_code: toInt(raw.exit_code),
    status: (raw.status as BackgroundJobStatus) ?? 'running',
    run_id: raw.run_id == null ? null : String(raw.run_id),
    log_path: raw.log_path == null ? null : String(raw.log_path),
    // 老库未迁移时 `raw.tracking_only` 为 undefined ⇒ 0（真后台作业），绝不把「读不到」当 1。
    tracking_only: Number(raw.tracking_only) === 1 ? 1 : 0,
    leftover_probe_at: raw.leftover_probe_at == null ? null : String(raw.leftover_probe_at),
    stopped_at: raw.stopped_at == null ? null : String(raw.stopped_at),
    stop_signal: raw.stop_signal == null ? null : String(raw.stop_signal),
  };
}

/** 登记一行（命令**启动前**调用：id 先定，spawn 成功后再补 pid/pgid）。 */
/**
 * zx_20261213_1 F29：同一任务 + 同一命令的**在跑/leftover** 后台作业——起新作业前先复用。
 *   真标本：S_final 为取证据连起两个 `rr:all`，24 个并发作业抢资源、结果发毛。
 *   已 exited/stopped 的历史行不复用（那是旧账）。
 */
export function findLiveBackgroundJob(db: BackgroundDb, taskId: string, command: string): BackgroundJobRow | null {
  try {
    const raw = db.prepare(
      "SELECT * FROM wa_background_jobs WHERE task_id = ? AND command = ? AND status IN ('running','leftover') ORDER BY started_at DESC LIMIT 1",
    ).get(taskId, command) as Record<string, unknown> | undefined;
    return raw ? viewRow(raw) : null;
  } catch { return null; }
}

export function registerBackgroundJob(
  db: BackgroundDb,
  job: {
    id?: string;
    projectId?: string;
    taskId?: string;
    tool: string;
    command: string;
    cwd?: string;
    pid?: number | null;
    pgid?: number | null;
    /** zx_20261127_2 B1：日志绝对路径；settle/stop 时读尾部写运行证据。 */
    logPath?: string;
    /** zx_20261204_9 S1：true = 前台命令的进程跟踪行（不写运行证据、不上后台作业面板）。 */
    trackingOnly?: boolean;
  },
): string {
  const id = job.id || randomUUID();
  db.prepare(
    `INSERT INTO wa_background_jobs (id, project_id, task_id, tool, command, cwd, pgid, pid, status, log_path, tracking_only)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'running', ?, ?)`,
  ).run(
    id,
    job.projectId ?? '',
    job.taskId ?? '',
    job.tool,
    job.command,
    job.cwd ?? '',
    job.pgid ?? null,
    job.pid ?? null,
    job.logPath ?? null,
    job.trackingOnly === true ? 1 : 0,
  );
  return id;
}

/** spawn 成功后补进程号（POSIX 下 `detached` 使 `pgid = pid`）。 */
export function attachBackgroundPid(db: BackgroundDb, id: string, pid: number | undefined): void {
  if (pid == null) return;
  db.prepare('UPDATE wa_background_jobs SET pid = ?, pgid = ? WHERE id = ?').run(pid, POSIX ? pid : null, id);
}

/**
 * zx_20261127_2 B1「证」：把后台作业终态写成一条**可引用的运行证据**。
 *
 * 病根（真标本 `39827145`）：`mvn test` 五类 30 例在后台作业 `73079965` 跑通（exit 0），
 * 但 `wa_task_runtime_evidence` 里没有它 —— 验收器只认执行类 `run:<id>`，于是
 * 「后台跑过」被判成「没跑过」，模型只能反复前台重试直到 `run_timeout`。
 *
 * 纪律：
 *   - 幂等：行上已有 `run_id` 直接返回，不重复记账（`wait` 可被多次调用）。
 *   - 表不存在/写失败 ⇒ 返回 null（旧 rr 夹具只建 `wa_background_jobs`，不能因此弄红）。
 *   - `stopped` / `unsupported` 如实 ok=false 并带 `deny_kind`；**绝不**把没跑起来写成成功。
 *
 * 返回**原始证据 id**；引用时由调用方拼 `run:<id>`（与 `evidenceIdOf` 同形）。
 */
export function recordBackgroundJobEvidence(
  db: BackgroundDb,
  row: BackgroundJobRow,
  finalStatus: BackgroundJobStatus,
  exitCode: number | null,
): string | null {
  if (row.run_id) return row.run_id;
  const stopped = finalStatus === 'stopped';
  const unsupported = finalStatus === 'unsupported';
  const tail = row.log_path ? readBackgroundLogTail(row.log_path) : '';
  return recordRuntimeEvidence(db, {
    taskId: row.task_id,
    tool: row.tool,
    command: row.command,
    ok: !stopped && !unsupported && exitCode === 0,
    exitCode,
    timedOut: false,
    ...(stopped ? { denyReason: '后台作业被停止', denyKind: 'background_stopped' } : {}),
    ...(unsupported ? { denyReason: '后台作业未启动成功', denyKind: 'background_unsupported' } : {}),
    ...(row.log_path ? { outputPath: row.log_path } : {}),
    ...(tail ? { outputTail: tail } : {}),
  });
}

/**
 * 命令落幕：判进程组是否仍在。
 *   - 组已散 ⇒ `exited`；
 *   - 组仍活 ⇒ `leftover`（这正是"命令返回了、后台还活着"的病态，用户此前看不见）；
 *   - 没拿到 pid（spawn 失败）⇒ `unsupported`，如实登记"没跑起来"。
 *
 * zx_20261127_2 B1：四个出口收敛为「先判终态 → 先写证据 → 一次 UPDATE（status/exit/run_id）」。
 * 顺序是判据的一部分：`waitBackgroundJob` 看到终态时，`run_id` 必须已经在行上。
 */
export function settleBackgroundJob(
  db: BackgroundDb,
  id: string,
  result: { exitCode: number | null },
  deps: GroupAliveDeps = {},
): void {
  const raw = db.prepare('SELECT * FROM wa_background_jobs WHERE id = ?').get(id) as Record<string, unknown> | undefined;
  if (!raw) return;
  const row = viewRow(raw);
  // zx_20261215_3 B1（M-13 根因）：`leftover` 行仍要让孩子进程 close 落 `exit_code`/`ended_at`——
  //   否则行先被判 leftover（前台跟踪行或探针）后真退出时收不到终态账，证据 `run:` 失真。
  //   `stopped` / `unsupported` / `exited` 仍早退（终态已定，不再覆盖）。
  if (row.status !== 'running' && row.status !== 'leftover') return;
  const pgid = toInt(row.pgid);
  const pid = toInt(row.pid);
  // 没拿到 pid（spawn 失败）⇒ unsupported；Windows 无进程组语义 ⇒ exited；组活 ⇒ leftover；否则 exited。
  const finalStatus: BackgroundJobStatus = pid == null
    ? 'unsupported'
    : pgid == null
      ? 'exited'
      : ((deps.isAlive ?? defaultIsAlive)(pgid) ? 'leftover' : 'exited');
  // zx_20261204_9 S1：前台命令的证据已由 `noteRun` 写过一条；跟踪行再写就成了第二条。
  const runId = row.tracking_only === 1 ? null : recordBackgroundJobEvidence(db, row, finalStatus, result.exitCode);
  db.prepare(
    `UPDATE wa_background_jobs SET status = ?, ended_at = datetime('now'), exit_code = ?,
       run_id = COALESCE(run_id, ?),
       leftover_probe_at = CASE WHEN ? = 'leftover' THEN datetime('now') ELSE leftover_probe_at END
     WHERE id = ?`,
  ).run(finalStatus, result.exitCode, runId, finalStatus, id);
}

/**
 * zx_20261125_2 B2「等」：后台作业的**日志路径**——一处约定，工具/等待/人工排查共用。
 * `dataDir` 缺省时落系统临时目录；文件名带 taskId 与 jobId，避免同机并发串档。
 */
export function backgroundLogPath(dataDir: string | undefined, taskId: string, jobId: string): string {
  const base = dataDir && dataDir.trim() ? dataDir : os.tmpdir();
  return path.join(base, 'background_jobs', `${taskId || 'task'}-${jobId}.log`);
}

/** 读日志尾部（有界；不整文件读入，防 77MB 的 mvn 日志把主进程读炸）。 */
export function readBackgroundLogTail(logPath: string, maxChars = 8000): string {
  try {
    const st = fs.statSync(logPath);
    if (st.size <= 0) return '';
    const bytes = Math.min(st.size, Math.max(1024, maxChars * 4));
    const buf = Buffer.alloc(bytes);
    const fd = fs.openSync(logPath, 'r');
    try { fs.readSync(fd, buf, 0, bytes, st.size - bytes); } finally { fs.closeSync(fd); }
    return buf.toString('utf-8').slice(-maxChars);
  } catch { return ''; }
}

/** 按 id 读一行（工具层 `wait_background_job` 用；读不到返回 null，不编）。 */
export function getBackgroundJob(db: BackgroundDb, id: string): BackgroundJobRow | null {
  const raw = db.prepare('SELECT * FROM wa_background_jobs WHERE id = ?').get(id) as Record<string, unknown> | undefined;
  return raw ? viewRow(raw) : null;
}

/**
 * zx_20261203_5 S3「等」：后台作业 ID 解析的**唯一口**。
 *
 * 病根：`finalize_task` 的错误只给 8 位短 ID，而 `wait_background_job` / `yield_to_background`
 * 此前只认完整 ID ⇒ 模型按短 ID 重试必然“未找到”，把“已死作业”误当成“不存在”。
 *   · 完整 ID 优先（既有行为逐字不变）；
 *   · 否则按**唯一前缀**解析；多个命中 ⇒ 如实交候选，不猜；
 *   · 空/不存在 ⇒ `not_found`。
 */
export type BackgroundJobIdResolution =
  | { id: string }
  | { error: 'ambiguous'; candidates: Array<{ id: string; status: string; command: string }> }
  | { error: 'not_found' };

export function resolveBackgroundJobId(db: BackgroundDb, idOrPrefix: string): BackgroundJobIdResolution {
  const raw = String(idOrPrefix ?? '').trim();
  if (!raw) return { error: 'not_found' };
  const exact = db.prepare('SELECT id FROM wa_background_jobs WHERE id = ?').get(raw) as { id?: unknown } | undefined;
  if (exact?.id != null && String(exact.id)) return { id: String(exact.id) };
  const rows = db.prepare(
    "SELECT id, status, command FROM wa_background_jobs WHERE id LIKE ? || '%' ORDER BY started_at DESC, rowid DESC LIMIT 20",
  ).all(raw) as Array<{ id?: unknown; status?: unknown; command?: unknown }>;
  if (rows.length === 1 && rows[0]?.id != null) return { id: String(rows[0].id) };
  if (rows.length > 1) {
    return {
      error: 'ambiguous',
      candidates: rows.map((r) => ({ id: String(r.id ?? ''), status: String(r.status ?? ''), command: String(r.command ?? '') })),
    };
  }
  return { error: 'not_found' };
}

/**
 * zx_20261125_2 B2「等」：**起一个后台作业**（不等待）。
 *
 * 与 `runShellCommand` 的区别：那条命令 30s 必返；本函数 `spawn(detached)` + `unref()`，
 * 立即把 `jobId/logPath` 回给模型，退出时由 `settleBackgroundJob` 落账。
 * 登记失败 **fail closed**（不启未入账的进程）；spawn 失败落 `unsupported`，如实说没跑起来。
 */
export interface StartBackgroundInput {
  projectId: string;
  taskId: string;
  tool: string;
  command: string;
  cwd: string;
  dataDir?: string;
  /** 日志目录覆盖（受控回归用；生产走 `backgroundLogPath`）。 */
  logDir?: string;
  onSettle?: (exitCode: number | null) => void;
}

export type StartBackgroundResult =
  | { ok: true; jobId: string; pid: number | null; logPath: string }
  | { ok: false; error: string };

export function startBackgroundCommand(db: BackgroundDb, input: StartBackgroundInput): StartBackgroundResult {
  const jobId = randomUUID();
  const logPath = input.logDir
    ? path.join(input.logDir, `${input.taskId || 'task'}-${jobId}.log`)
    : backgroundLogPath(input.dataDir, input.taskId, jobId);
  let fd: number | null = null;
  try {
    fs.mkdirSync(path.dirname(logPath), { recursive: true });
    fd = fs.openSync(logPath, 'a');
  } catch (e) {
    return { ok: false, error: `后台作业日志无法创建：${(e as Error).message}` };
  }
  try {
    registerBackgroundJob(db, {
      id: jobId, projectId: input.projectId, taskId: input.taskId,
      tool: input.tool, command: input.command, cwd: input.cwd, logPath,
      // zx_20261204_9 S1：真后台作业显式标 0（不靠「有 log_path」倒推），`run:<id>` 照旧写入。
      trackingOnly: false,
    });
  } catch (e) {
    try { fs.closeSync(fd); } catch { /* 已关 */ }
    return { ok: false, error: `后台作业登记失败（不启未入账进程）：${(e as Error).message}` };
  }
  let child: ReturnType<typeof spawn>;
  const outFd = fd as number;
  try {
    child = spawn(input.command, {
      cwd: input.cwd,
      shell: true,
      detached: process.platform !== 'win32',
      stdio: ['ignore', outFd, outFd],
    });
  } catch (e) {
    try { settleBackgroundJob(db, jobId, { exitCode: null }); } catch { /* 已终态 */ }
    try { fs.closeSync(fd); } catch { /* 已关 */ }
    return { ok: false, error: `后台作业启动失败：${(e as Error).message}` };
  }
  child.unref();
  let closed = false;
  const finish = (exitCode: number | null): void => {
    if (closed) return;
    closed = true;
    try { settleBackgroundJob(db, jobId, { exitCode }); } catch { /* 不阻断 */ }
    try { input.onSettle?.(exitCode); } catch { /* 不阻断 */ }
    try { if (fd != null) fs.closeSync(fd); } catch { /* 已关 */ }
  };
  child.on('spawn', () => { try { attachBackgroundPid(db, jobId, child.pid ?? undefined); } catch { /* 不阻断 */ } });
  child.on('close', (code) => finish(code));
  child.on('error', () => finish(null));
  return { ok: true, jobId, pid: child.pid ?? null, logPath };
}

const BACKGROUND_TERMINAL = new Set<BackgroundJobStatus>(['exited', 'stopped', 'unsupported', 'leftover']);

/**
 * zx_20261125_2 B2「等」：等一个后台作业到终态（有界）。
 *
 * `leftover`（命令已落幕、组仍活）也算终态：命令的退出码已经可读，不能无限等它把孙进程收完。
 * 到时限仍未终态 ⇒ 返回当前行（`status='running'`），由调用方如实回 `waiting`，可再等或让出。
 */
export async function waitBackgroundJob(
  db: BackgroundDb,
  id: string,
  timeoutMs: number,
  deps: { sleep?: (ms: number) => Promise<void>; isAlive?: (pgid: number) => boolean; platform?: NodeJS.Platform; waitGroupExit?: boolean } = {},
): Promise<BackgroundJobRow | null> {
  const sleep = deps.sleep ?? realSleep;
  const deadline = Date.now() + Math.max(0, timeoutMs);
  for (;;) {
    const row = getBackgroundJob(db, id);
    if (!row) return null;
    // zx_20261208_6 S3-1：`leftover`（命令已返回、进程组仍活）在 `waitGroupExit` 下**不是终态**——
    //   先探活把"组已散"如实改 exited；仍活则继续等，直到超时后把 leftover 交回去（调用方据此
    //   每轮保持活动，不被看门狗误判 idle）。缺省 false：既有调用方逐字不变。
    if (row.status === 'leftover' && deps.waitGroupExit) {
      probeLeftovers(db, { isAlive: deps.isAlive, platform: deps.platform });
      const next = getBackgroundJob(db, id);
      if (!next) return null;
      if (next.status !== 'leftover') return next;
    } else if (BACKGROUND_TERMINAL.has(row.status)) {
      return row;
    }
    if (Date.now() >= deadline) return row;
    await sleep(250);
  }
}

/**
 * zx_20261212_2 B7（F31）：探针把 `leftover/running` 收敛为 `exited` 时，**刷新已写证据**。
 *
 * 病根：后台作业先落 `leftover` 证据（ok=false / exit_code=null），随后进程组散掉由探针改成
 *   `exited`，但证据行**从未更新** ⇒ 验收只看到一条“失败/未知”的执行 run，即使日志已 0 失败。
 * 只认**明确的成功标记**（rr:all 汇总「0 失败」/ 通用 `RR_ALL_OK`）；没有标记就不臆造成功。
 */
function refreshEvidenceAfterProbeExit(db: BackgroundDb, row: BackgroundJobRow): void {
  // zx_20261212_2 B8 订正：运行证据是**追加式账本**（既有写口只有按任务级联删，禁止 UPDATE）。
  //   退出时另写一条终态证据，并把作业的 run_id 指过去；旧 leftover 行保留为历史。
  try {
    const tail = row.log_path ? readBackgroundLogTail(row.log_path) : '';
    const success = /RR_ALL_OK|结果：\d+ 通过 \/ 0 失败|0 failed\b/i.test(tail);
    if (!success) return;
    const id = recordRuntimeEvidence(db as unknown as Parameters<typeof recordRuntimeEvidence>[0], {
      taskId: row.task_id,
      tool: row.tool,
      command: row.command,
      ok: true,
      exitCode: row.exit_code,
      ...(row.log_path ? { outputPath: row.log_path } : {}),
      ...(tail ? { outputTail: tail } : {}),
    });
    if (id) db.prepare('UPDATE wa_background_jobs SET run_id = ? WHERE id = ?').run(id, row.id);
  } catch { /* 证据追加失败不阻断探针 */ }
}

/**
 * 对账一遍未终结的行（启动时/打开面板时跑）：
 *   running ∧ 组已散 ⇒ exited（进程已随上次会话退出，结束时刻未知，`ended_at` 保持 NULL 不编）。
 *   running ∧ 组仍活 ∧ `tracking_only = 1` ⇒ leftover（`leftover_probe_at` 记检出时刻）：
 *     只限**前台命令的跟踪行**——命令已返回、留下的孙进程仍在组里，这才是 leftover 的语义。
 *   running ∧ 组仍活 ∧ `tracking_only = 0` ⇒ **保持 running**（zx_20261215_3 B1 / M-07）：
 *     真后台作业在跑时组本来就活着，探针不得把它误标 leftover（会被调度器当"命令已返回"）；
 *     它的终态由子进程 close 经 `settleBackgroundJob` 落账。
 *   leftover ∧ 组已散 ⇒ exited（`leftover_probe_at` 保留——它曾遗留过，这是账上的事实；
 *     legacy 真后台 leftover 行（老库存量）仍走这一路收敛）。
 * 返回状态发生变化的行数（计数器类断言据此判 0→N，不只看"不抛"）。
 */
export function probeLeftovers(db: BackgroundDb, deps: GroupAliveDeps = {}): number {
  if ((deps.platform ?? process.platform) === 'win32') return 0;
  const rows = db.prepare(
    `SELECT * FROM wa_background_jobs WHERE status IN ('running','leftover') AND pgid IS NOT NULL`,
  ).all() as Array<Record<string, unknown>>;
  const isAlive = deps.isAlive ?? defaultIsAlive;
  let changed = 0;
  for (const raw of rows) {
    const row = viewRow(raw);
    const pgid = row.pgid as number;
    const alive = isAlive(pgid);
    if (alive && row.status === 'running' && row.tracking_only === 1) {
      db.prepare(
        `UPDATE wa_background_jobs SET status = 'leftover', leftover_probe_at = datetime('now') WHERE id = ?`,
      ).run(row.id);
      changed++;
    } else if (!alive && row.status === 'running') {
      db.prepare(`UPDATE wa_background_jobs SET status = 'exited' WHERE id = ?`).run(row.id);
      refreshEvidenceAfterProbeExit(db, row);
      changed++;
    } else if (!alive && row.status === 'leftover') {
      db.prepare(`UPDATE wa_background_jobs SET status = 'exited' WHERE id = ?`).run(row.id);
      refreshEvidenceAfterProbeExit(db, row);
      changed++;
    }
  }
  return changed;
}

export interface BackgroundJobView extends BackgroundJobRow {
  /** 能否整组归属/停止：POSIX 且拿到 pgid。win32 / spawn 失败 ⇒ false，界面据此如实标注。 */
  group_attributable: boolean;
}

/**
 * zx_20261130_5 S3：**后台作业状态 → 等待动作**的唯一判据。
 *
 * `leftover` 的语义是**命令已返回、进程组仍活**（不是终态）；旧调度器把它当“作业结束”自动 resume，
 * 端到端任务于是在 `pnpm rr:all` 还没真正退出时继续并完成。当前语义：
 *   exited / stopped（用户停） ⇒ resume；leftover / unsupported ⇒ 继续等 + 通知；running ⇒ 等。
 */
export type BackgroundWaitVerdict = 'resume' | 'wait' | 'wait-leftover' | 'wait-unsupported';

export function backgroundWaitVerdict(status: string | null | undefined): BackgroundWaitVerdict {
  switch (String(status ?? '')) {
    case 'exited':
    case 'stopped':
      return 'resume';
    case 'leftover':
      return 'wait-leftover';
    case 'unsupported':
      return 'wait-unsupported';
    default:
      return 'wait';
  }
}

/** 该状态是否阻塞任务收口（running/leftover 仍占着进程组）。 */
export function isBlockingBackgroundStatus(status: string | null | undefined): boolean {
  return status === 'running' || status === 'leftover';
}

/**
 * zx_20261217_5 B5（M-22）：等待中后台作业仍活（`leftover`/`unsupported`）时的**唯一告知语**。
 *
 * 长作业（如 `pnpm rr:all --keep`）让出等待后进程组仍活是正常等待态；旧文案说「任务保持暂停；请…停止它」
 * 与 `[让出等待] … 退出后自动恢复` 互相打架、易被读成卡死。现明示「已让出本轮等待，退出后自动恢复、无需操作」，
 * 仅在真需中止时给可选中止路径。
 */
export function leftoverWaitNotice(jobId: string, status: string, command?: string | null): string {
  const cmd = String(command ?? '').slice(0, 180);
  return `[后台作业仍在运行] ${jobId} 状态=${status}（命令已返回、进程组仍活）${cmd ? `：${cmd}` : ''}。任务已让出本轮等待其退出，退出后将自动恢复，无需操作（如需中止可到「活动 → 后台进程」停止）。`;
}

/** 本任务仍在跑/遗留的后台作业（finalize/update_task_status 的收口闸）。 */
export function blockingBackgroundJobs(db: BackgroundDb, taskId: string): BackgroundJobView[] {
  try {
    return listBackgroundJobs(db, { taskId, limit: 100 }).filter((j) => isBlockingBackgroundStatus(j.status));
  } catch {
    return [];
  }
}

export function listBackgroundJobs(
  db: BackgroundDb,
  opts: { limit?: number; projectId?: string; taskId?: string } = {},
): BackgroundJobView[] {
  const limit = Math.min(Math.max(opts.limit ?? 100, 1), 500);
  const where: string[] = [];
  const params: unknown[] = [];
  if (opts.projectId) { where.push('project_id = ?'); params.push(opts.projectId); }
  if (opts.taskId) { where.push('task_id = ?'); params.push(opts.taskId); }
  // zx_20261204_9 S1：后台作业面板只列「真后台作业」+ 仍在跑/遗留的行。
  //   已退出的前台跟踪行（tracking_only=1 ∧ exited/stopped/unsupported）不再冒充后台作业上屏；
  //   running/leftover 仍可见（用户要能看到/停掉前台命令留下的常驻组）。
  where.push("(tracking_only = 0 OR status IN ('running','leftover'))");
  const wsql = `WHERE ${where.join(' AND ')}`;
  const rows = db.prepare(
    `SELECT * FROM wa_background_jobs ${wsql} ORDER BY started_at DESC, rowid DESC LIMIT ?`,
  ).all(...params, limit) as Array<Record<string, unknown>>;
  return rows.map((r) => {
    const row = viewRow(r);
    return { ...row, group_attributable: row.pgid != null && row.pgid > 0 && row.pid != null };
  });
}

/** 某行的遗留尾巴（供工具回话如实补一句）；无遗留返回空串。 */
export function leftoverNote(db: BackgroundDb, id: string): string {
  try {
    const row = db.prepare('SELECT status FROM wa_background_jobs WHERE id = ?').get(id) as { status?: string } | undefined;
    if (row?.status === 'leftover') return '\n（后台进程仍在运行，已登记：可在「活动中心 → 后台进程」查看/停止）';
  } catch { /* 读不到就不添话，不阻断工具回话 */ }
  return '';
}

export interface StopResult {
  ok: boolean;
  status: BackgroundJobStatus | 'unsupported';
  message: string;
  signal?: string;
}

/** 复核"这组还是不是当初那组"：命令行含原命令首 token 才算。（取不到命令行时按登记表信任，但如实记在消息里） */
function commandStillMatches(pgid: number, original: string, groupCommand: (pgid: number) => string | null): { ok: boolean; note: string } {
  const line = groupCommand(pgid);
  if (line == null) return { ok: true, note: '（未能取到该组命令行，按登记表处置）' };
  const first = original.trim().split(/\s+/)[0] ?? '';
  if (!first) return { ok: true, note: '' };
  const base = first.split('/').pop() ?? first;
  if (line.includes(first) || line.includes(base)) return { ok: true, note: '' };
  return { ok: false, note: '' };
}

/** 停一行**登记表内**的进程。只接受 leftover/running；其余态如实回"无需停止"。 */
export async function stopBackgroundJob(
  db: BackgroundDb,
  id: string,
  deps: GroupAliveDeps = {},
): Promise<StopResult> {
  const raw = db.prepare('SELECT * FROM wa_background_jobs WHERE id = ?').get(id) as Record<string, unknown> | undefined;
  if (!raw) return { ok: false, status: 'exited', message: '未登记的进程 id（只停登记表内的进程）' };
  const row = viewRow(raw);
  const platform = deps.platform ?? process.platform;
  if (platform === 'win32') return { ok: false, status: 'unsupported', message: 'Windows 下无法整组停止（未执行任何杀动作）' };
  if (row.pgid == null || row.pgid <= 0) return { ok: false, status: row.status, message: '该行未记录有效进程组，无法整组停止' };
  if (row.status !== 'leftover' && row.status !== 'running') {
    return { ok: false, status: row.status, message: `当前状态为 ${row.status}，无需停止` };
  }
  const isAlive = deps.isAlive ?? defaultIsAlive;
  const killGroup = deps.killGroup ?? defaultKillGroup;
  const groupCommand = deps.groupCommand ?? defaultGroupCommand;
  const sleep = deps.sleep ?? realSleep;
  const graceMs = deps.graceMs ?? 2000;
  if (!isAlive(row.pgid)) {
    // zx_20261204_9 S1：前台跟踪行不另写证据（命令返回时 `noteRun` 已写过）。
    const runId = row.tracking_only === 1 ? null : recordBackgroundJobEvidence(db, row, 'exited', row.exit_code);
    db.prepare(`UPDATE wa_background_jobs SET status = 'exited', run_id = COALESCE(run_id, ?) WHERE id = ?`).run(runId, row.id);
    return { ok: false, status: 'exited', message: '进程组已不存在（无需动手）' };
  }
  const check = commandStillMatches(row.pgid, row.command, groupCommand);
  if (!check.ok) {
    return { ok: false, status: row.status, message: '命令行已变化，疑非同一进程组，未执行杀动作' };
  }
  killGroup(row.pgid, 'SIGTERM');
  await sleep(graceMs);
  let signal: 'SIGTERM' | 'SIGKILL' = 'SIGTERM';
  if (isAlive(row.pgid)) {
    killGroup(row.pgid, 'SIGKILL');
    signal = 'SIGKILL';
    await sleep(200);
  }
  if (isAlive(row.pgid)) {
    return { ok: false, status: 'leftover', message: '已发送 SIGKILL 但仍存活，请到系统监视器处理', signal };
  }
  // zx_20261204_9 S1：前台跟踪行被停也不另写证据（同上）。
  const runId = row.tracking_only === 1 ? null : recordBackgroundJobEvidence(db, row, 'stopped', row.exit_code);
  db.prepare(
    `UPDATE wa_background_jobs SET status = 'stopped', stopped_at = datetime('now'), stop_signal = ?,
       ended_at = COALESCE(ended_at, datetime('now')), run_id = COALESCE(run_id, ?) WHERE id = ?`,
  ).run(signal, runId, row.id);
  return { ok: true, status: 'stopped', message: `已停止进程组 ${row.pgid}${check.note}`, signal };
}

/**
 * 退出口：把登记表里**仍在跑/仍遗留**的组一并带走（有界：SIGTERM 一次宽限后统一 SIGKILL）。
 * 失败不阻断退出（调用方 catch 后照常 `hardExit`）。返回处置行数。
 */
export async function stopTrackedBackgroundJobs(
  db: BackgroundDb,
  deps: GroupAliveDeps = {},
): Promise<number> {
  const platform = deps.platform ?? process.platform;
  if (platform === 'win32') return 0;
  // `pgid > 0` 与 `defaultIsAlive` 的守卫同源：账上即使混进 0/负数也绝不进杀名单。
  const rows = (db.prepare(
    `SELECT * FROM wa_background_jobs WHERE status IN ('running','leftover') AND pgid IS NOT NULL AND pgid > 0`,
  ).all() as Array<Record<string, unknown>>).map(viewRow);
  if (rows.length === 0) return 0;
  const isAlive = deps.isAlive ?? defaultIsAlive;
  const killGroup = deps.killGroup ?? defaultKillGroup;
  const sleep = deps.sleep ?? realSleep;
  const graceMs = deps.graceMs ?? 2000;

  const targets = rows.filter((r) => isAlive(r.pgid as number));
  for (const r of targets) killGroup(r.pgid as number, 'SIGTERM');
  if (targets.length > 0) await sleep(graceMs);
  const survivors = targets.filter((r) => isAlive(r.pgid as number));
  for (const r of survivors) killGroup(r.pgid as number, 'SIGKILL');
  if (survivors.length > 0) await sleep(200);

  let n = 0;
  for (const r of targets) {
    const pgid = r.pgid as number;
    if (isAlive(pgid)) continue; // 仍活着就如实留在账上，不谎报已停
    const signal = survivors.includes(r) ? 'SIGKILL' : 'SIGTERM';
    // zx_20261204_9 S1：前台跟踪行被退出带走时同样不另写证据。
    const runId = r.tracking_only === 1 ? null : recordBackgroundJobEvidence(db, r, 'stopped', r.exit_code);
    db.prepare(
      `UPDATE wa_background_jobs SET status = 'stopped', stopped_at = datetime('now'), stop_signal = ?,
         ended_at = COALESCE(ended_at, datetime('now')), run_id = COALESCE(run_id, ?) WHERE id = ?`,
    ).run(signal, runId, r.id);
    n++;
  }
  return n;
}

/** 清理已终结的旧行（保留期同既有日志套路）；**不删未结束行**（running/leftover 一律留着）。 */
export function pruneBackgroundJobs(db: BackgroundDb, keepDays = 7): number {
  const r = db.prepare(
    `DELETE FROM wa_background_jobs WHERE status IN ('exited','stopped','unsupported')
       AND started_at < datetime('now', ?)`,
  ).run(`-${Math.max(1, Math.floor(keepDays))} days`) as { changes?: number } | undefined;
  return Number(r?.changes ?? 0);
}

// ══════════════════════════════════════════════════════════════════════
// 孤儿服务链：只报不杀（用户点击才动手，动手前再核命令行）
// ══════════════════════════════════════════════════════════════════════

export interface OrphanServiceChain {
  pid: number;
  pgid: number;
  started_at: string;
  command: string;
  reason: string;
}

/** `ps -eo pid=,pgid=,lstart=,command=` 的解析（lstart 固定五段，命令取余下全文）。 */
export function parsePsLines(out: string): Array<{ pid: number; pgid: number; started_at: string; command: string }> {
  const rows: Array<{ pid: number; pgid: number; started_at: string; command: string }> = [];
  for (const line of out.split('\n')) {
    const m = line.match(/^\s*(\d+)\s+(\d+)\s+(\w{3}\s+\w{3}\s+\d+\s+[\d:]+\s+\d{4})\s+(.+)$/);
    if (!m) continue;
    rows.push({ pid: Number(m[1]), pgid: Number(m[2]), started_at: m[3].replace(/\s+/g, ' '), command: m[4].trim() });
  }
  return rows;
}

export interface ScanOrphanDeps {
  repoRoot?: string | null;
  platform?: NodeJS.Platform;
  /** 注入 ps 输出（受控回归用；缺省真跑 ps）。 */
  psOutput?: string;
  /** 登记表内的 pgid（这些不算孤儿）。 */
  trackedPgids?: ReadonlySet<number>;
  /** 本进程自己的 pgid（不算孤儿）。缺省自 ps 里找。 */
  selfPgid?: number;
}

function readPs(platform: NodeJS.Platform): string | null {
  if (platform === 'win32') return null;
  try {
    return execFileSync('ps', ['-eo', 'pid=,pgid=,lstart=,command='], { encoding: 'utf-8', timeout: 3000 });
  } catch { return null; }
}

/**
 * 「命令行含本仓路径 ∧ 含 ans-server / tsx watch ∧ 不在登记表」⇒ 疑似此前遗留。
 * **本函数不执行任何杀动作**——返回数据供界面展示（F 组断言据此钉"只报不杀"）。
 */
export function scanOrphanServiceChains(deps: ScanOrphanDeps = {}): OrphanServiceChain[] {
  const platform = deps.platform ?? process.platform;
  if (platform === 'win32') return [];
  const repoRoot = deps.repoRoot ?? null;
  if (!repoRoot) return [];
  const out = deps.psOutput ?? readPs(platform);
  if (out == null) return [];
  const tracked = deps.trackedPgids ?? new Set<number>();
  const rows = parsePsLines(out);
  const selfPgid = deps.selfPgid ?? rows.find((r) => r.pid === process.pid)?.pgid;
  const marker = /ans-server|tsx\s+watch/;
  return rows
    // `pgid/pid > 0`：内核线程一类的 ps 行带 0，不能进"可疑可停"名单（同 defaultIsAlive 的红线）。
    .filter((r) => r.pgid > 0 && r.pid > 0)
    .filter((r) => r.command.includes(repoRoot) && marker.test(r.command))
    .filter((r) => !tracked.has(r.pgid))
    .filter((r) => r.pgid !== selfPgid)
    .map((r) => ({ ...r, reason: '登记表外 · 疑似此前遗留（点停止才会动手）' }));
}

/** 停一条**孤儿链**：先按同样规则重扫，pid/pgid 与命令行都对得上才动手。 */
export async function stopOrphanServiceChain(
  db: BackgroundDb,
  target: { pid: number; pgid: number },
  deps: ScanOrphanDeps & GroupAliveDeps = {},
): Promise<StopResult> {
  const platform = deps.platform ?? process.platform;
  if (platform === 'win32') return { ok: false, status: 'unsupported', message: 'Windows 下无法整组停止（未执行任何杀动作）' };
  const tracked = deps.trackedPgids ?? trackedPgidsOf(db);
  const current = scanOrphanServiceChains({ ...deps, trackedPgids: tracked });
  const hit = current.find((r) => r.pid === target.pid && r.pgid === target.pgid);
  if (!hit) return { ok: false, status: 'exited', message: '复核未命中（进程已退出或命令行已变化），未执行杀动作' };
  const isAlive = deps.isAlive ?? defaultIsAlive;
  const killGroup = deps.killGroup ?? defaultKillGroup;
  const sleep = deps.sleep ?? realSleep;
  const graceMs = deps.graceMs ?? 2000;
  if (!isAlive(hit.pgid)) return { ok: false, status: 'exited', message: '进程组已不存在（无需动手）' };
  killGroup(hit.pgid, 'SIGTERM');
  await sleep(graceMs);
  let signal: 'SIGTERM' | 'SIGKILL' = 'SIGTERM';
  if (isAlive(hit.pgid)) { killGroup(hit.pgid, 'SIGKILL'); signal = 'SIGKILL'; await sleep(200); }
  if (isAlive(hit.pgid)) return { ok: false, status: 'leftover', message: '已发送 SIGKILL 但仍存活，请到系统监视器处理', signal };
  return { ok: true, status: 'stopped', message: `已停止疑似遗留进程组 ${hit.pgid}`, signal };
}

/** 登记表里未终结行的 pgid 集合（孤儿识别的排除集）。 */
export function trackedPgidsOf(db: BackgroundDb): Set<number> {
  const rows = db.prepare(
    `SELECT DISTINCT pgid FROM wa_background_jobs WHERE status IN ('running','leftover') AND pgid IS NOT NULL`,
  ).all() as Array<{ pgid?: unknown }>;
  const out = new Set<number>();
  for (const r of rows) {
    const n = toInt(r.pgid);
    if (n != null && n > 0) out.add(n);
  }
  return out;
}

/**
 * 工具侧 hooks 工厂（`shell.ts` 四个工具共用）：
 * 先登记（命令尚未起，`pid` 空），spawn 成功后补 `pid/pgid`，落幕时 settle。
 * 任一步失败都**不阻断命令本身**——登记是账，不是闸。
 */
export function makeShellHooks(
  db: BackgroundDb,
  ctx: { projectId: string; taskId: string; tool: string; command: string; cwd: string },
): { jobId: string; hooks: { onSpawn: (info: { pid: number | undefined }) => void; onSettle: (info: { exitCode: number | null }) => void } } {
  const jobId = randomUUID();
  try {
    // zx_20261204_9 S1：四个前台工具共用此工厂 ⇒ 一律 tracking_only=1（证据只由 `noteRun` 写一条）。
    registerBackgroundJob(db, { id: jobId, ...ctx, trackingOnly: true });
  } catch { /* 建表缺失等 ⇒ 退化为不登记，命令照跑 */ }
  return {
    jobId,
    hooks: {
      onSpawn: ({ pid }) => { try { attachBackgroundPid(db, jobId, pid); } catch { /* 不阻断 */ } },
      onSettle: ({ exitCode }) => { try { settleBackgroundJob(db, jobId, { exitCode }); } catch { /* 不阻断 */ } },
    },
  };
}
