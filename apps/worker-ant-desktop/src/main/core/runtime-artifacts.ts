/**
 * zx_20261220_5 S3（老子·知止 / 大野耐一·消除浪费）：运行副产物的**有界留存**。
 *
 * 真盘实测（2026-12-20）：`data/reasoning-probe` 525 文件 / 527 MB（435 个 >7 天 / 350 MB）；
 * `data/background_jobs` 347 个 `.log` / 95 MB（186 个 >7 天 / 92 MB），而 DB 仅 181 行还引用日志
 * （≥166 个孤儿文件）；`wa_world_snapshots` 47 行 / 3.4 MB 属已删除任务。
 *
 * 三个清理函数只动**可再生的运行副产物**：
 *   · `pruneReasoningProbes` —— 推理探针形状指纹（非业务数据），按 7 天 + 总量上限，**活跃任务**永不删；
 *   · `pruneBackgroundJobLogs` —— 终态后台作业 stdout/stderr 日志，`running/leftover` 行引用的文件永不删；
 *   · `pruneOrphanWorldSnapshots` —— 只删任务已不存在的世界快照孤儿行。
 *
 * ⚠ 零 electron；文件系统与时钟可注入 ⇒ rr 用临时目录 + fs.utimesSync 造旧时间，不依赖墙钟。
 */
import fs from 'node:fs';
import path from 'node:path';

/** 最小库接口（better-sqlite3 / node:sqlite 均按结构满足）。 */
export interface RuntimeArtifactDb {
  prepare(sql: string): {
    run(...args: unknown[]): unknown;
    get(...args: unknown[]): unknown;
    all(...args: unknown[]): unknown[];
  };
}

/** 只声明用到的 fs 面（rr 可注入假实现；缺省真 FS）。 */
export interface PruneFs {
  readdirSync(dir: string): string[];
  statSync(p: string): { isFile(): boolean; size: number; mtimeMs: number };
  unlinkSync(p: string): void;
}

export interface PruneResult { files: number; bytes: number }

function clampKeepDays(v: number | undefined, fallback = 7): number {
  const n = Number(v);
  return Number.isFinite(n) ? Math.max(1, Math.floor(n)) : fallback;
}

/**
 * 清理 `data/reasoning-probe/*.jsonl`：
 *   ① 跳过 `activeTaskIds` 里的任务文件（正在跑的任务探针保留）；
 *   ② 删 mtime 早于 `keepDays` 天的；
 *   ③ 剩余总量超过 `maxTotalBytes` 时从最旧删到线下（活跃文件不参与删除）。
 * 目录不存在/读失败返回 `{files:0,bytes:0}`（不抛）。
 */
export function pruneReasoningProbes(
  dataDir: string,
  opts: {
    keepDays?: number;
    maxTotalBytes?: number;
    activeTaskIds?: Set<string>;
    nowMs?: number;
    fsImpl?: Pick<PruneFs, 'readdirSync' | 'statSync' | 'unlinkSync'>;
  } = {},
): PruneResult {
  const fsi = opts.fsImpl ?? fs;
  const keepDays = clampKeepDays(opts.keepDays);
  const nowMs = Number.isFinite(opts.nowMs) ? Number(opts.nowMs) : Date.now();
  const maxTotalBytes = Number.isFinite(Number(opts.maxTotalBytes)) && Number(opts.maxTotalBytes) > 0
    ? Number(opts.maxTotalBytes)
    : 150 * 1024 * 1024;
  const dir = path.join(dataDir, 'reasoning-probe');
  let names: string[];
  try {
    names = fsi.readdirSync(dir).filter((n) => n.endsWith('.jsonl'));
  } catch {
    return { files: 0, bytes: 0 };
  }
  const cutoff = nowMs - keepDays * 86_400_000;
  const entries: Array<{ full: string; size: number; mtimeMs: number }> = [];
  for (const name of names) {
    const tag = name.slice(0, -'.jsonl'.length);
    if (opts.activeTaskIds?.has(tag)) continue;
    const full = path.join(dir, name);
    try {
      const st = fsi.statSync(full);
      if (!st.isFile()) continue;
      entries.push({ full, size: Number(st.size) || 0, mtimeMs: Number(st.mtimeMs) || 0 });
    } catch { /* 单个文件 stat 失败跳过 */ }
  }
  let files = 0;
  let bytes = 0;
  const remaining: Array<{ full: string; size: number; mtimeMs: number }> = [];
  for (const e of entries) {
    if (e.mtimeMs < cutoff) {
      try { fsi.unlinkSync(e.full); files++; bytes += e.size; } catch { /* 删不掉留给下次 */ }
    } else {
      remaining.push(e);
    }
  }
  let total = remaining.reduce((a, e) => a + e.size, 0);
  if (total > maxTotalBytes) {
    remaining.sort((a, b) => a.mtimeMs - b.mtimeMs);
    for (const e of remaining) {
      if (total <= maxTotalBytes) break;
      try {
        fsi.unlinkSync(e.full);
        files++;
        bytes += e.size;
        total -= e.size;
      } catch { /* 删不掉继续下一份 */ }
    }
  }
  return { files, bytes };
}

/**
 * 清理 `data/background_jobs/*.log`：
 *   · 先查 `wa_background_jobs` 中 `status IN ('running','leftover')` 且 `log_path` 非空的行，建**保护集**
 *     （路径按 `path.resolve` 归一）；保护集内文件**永不删**；
 *   · 其余 mtime 早于 `keepDays` 天的 `.log` 删除（对应终态行已不需要日志；DB 行由 `pruneBackgroundJobs` 另清）。
 * 目录/表读不到返回 `{files:0,bytes:0}`（**不**在无法确认保护集时盲删）。
 */
export function pruneBackgroundJobLogs(
  db: RuntimeArtifactDb,
  dataDir: string,
  keepDays = 7,
  opts: { nowMs?: number; fsImpl?: Pick<PruneFs, 'readdirSync' | 'statSync' | 'unlinkSync'> } = {},
): PruneResult {
  const fsi = opts.fsImpl ?? fs;
  const days = clampKeepDays(keepDays);
  const nowMs = Number.isFinite(opts.nowMs) ? Number(opts.nowMs) : Date.now();
  const dir = path.join(dataDir, 'background_jobs');
  let protectedPaths: Set<string>;
  try {
    const rows = db.prepare(
      "SELECT log_path FROM wa_background_jobs WHERE status IN ('running','leftover') AND COALESCE(log_path, '') <> ''",
    ).all() as Array<{ log_path?: string | null }>;
    protectedPaths = new Set(rows.map((r) => path.resolve(String(r.log_path || ''))).filter(Boolean));
  } catch {
    return { files: 0, bytes: 0 };
  }
  let names: string[];
  try {
    names = fsi.readdirSync(dir).filter((n) => n.endsWith('.log'));
  } catch {
    return { files: 0, bytes: 0 };
  }
  const cutoff = nowMs - days * 86_400_000;
  let files = 0;
  let bytes = 0;
  for (const name of names) {
    const full = path.join(dir, name);
    if (protectedPaths.has(path.resolve(full))) continue;
    try {
      const st = fsi.statSync(full);
      if (!st.isFile()) continue;
      if (Number(st.mtimeMs) >= cutoff) continue;
      fsi.unlinkSync(full);
      files++;
      bytes += Number(st.size) || 0;
    } catch { /* 单个文件失败跳过 */ }
  }
  return { files, bytes };
}

/** 删除任务已不存在的世界快照孤儿行（`wa_tasks` 无对应 id）；缺表/异常返回 0。 */
export function pruneOrphanWorldSnapshots(db: RuntimeArtifactDb): number {
  try {
    const r = db.prepare(
      'DELETE FROM wa_world_snapshots WHERE NOT EXISTS (SELECT 1 FROM wa_tasks t WHERE t.id = wa_world_snapshots.task_id)',
    ).run() as { changes?: number } | undefined;
    return Number(r?.changes) || 0;
  } catch {
    return 0;
  }
}
