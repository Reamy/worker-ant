/**
 * zx_20261220_5 S2（维特根斯坦·意义即用法 / 乔布斯·简洁）：产出物版本历史的**取数投影**。
 *
 * 病根：`deliverable:preview` 用 `SELECT *` 把某产出物的**全部版本行**（含 `content_snapshot` 正文）
 * 一次返回；真库最大单产出物 150 版 / 7.22 MB 正文，TaskDetailPage 只是要看当前正文也要被整本账拖慢。
 *
 * 两件事分开：
 *   · `listDeliverableVersionMeta` —— 版本**目录**：只给元数据 + main 实算的字节/字符数/截断标，
 *     **绝不 SELECT `content_snapshot`**（零正文出库）；
 *   · `getDeliverableVersionContent` —— 按 `deliverable_id + version` 精确取**一版**正文（点哪版取哪版）。
 *
 * ⚠ 零 electron / 零 better-sqlite3（最小 `prepare` 接口，同 `memory-admin` 范式）⇒ rr 可内存库直跑真实现。
 */

export interface DeliverableVersionMeta {
  id: string;
  version: number;
  /** 库内 `size` 列 = **全文**字符数（截断快照时它大于 `snapshot_chars`）。 */
  size: number;
  created_at: string | null;
  changed_by: string | null;
  /** 快照正文（可能截断）的字符数。 */
  snapshot_chars: number;
  /** 快照正文的 UTF-8 字节数（由 SQLite 按 BLOB 实算，不靠正文回传渲染层再算）。 */
  snapshot_bytes: number;
  /** 快照是否截断（`size > snapshot_chars`）。 */
  truncated: boolean;
}

export interface DeliverableVersionContent extends DeliverableVersionMeta {
  content_snapshot: string;
}

/** 最小库接口（better-sqlite3 / node:sqlite 均按结构满足）。 */
export interface VersionViewDb {
  prepare(sql: string): {
    all(...args: unknown[]): unknown[];
    get(...args: unknown[]): unknown;
  };
}

function num(v: unknown): number {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
}

function rowToMeta(r: Record<string, unknown>): DeliverableVersionMeta {
  const size = num(r.size);
  const snapshotChars = num(r.snapshot_chars);
  const snapshotBytes = num(r.snapshot_bytes);
  const truncatedRaw = r.truncated;
  const truncated = truncatedRaw !== undefined && truncatedRaw !== null
    ? Number(truncatedRaw) === 1
    : size > snapshotChars;
  return {
    id: String(r.id ?? ''),
    version: num(r.version),
    size,
    created_at: r.created_at === undefined || r.created_at === null ? null : String(r.created_at),
    changed_by: r.changed_by === undefined || r.changed_by === null ? null : String(r.changed_by),
    snapshot_chars: snapshotChars,
    snapshot_bytes: snapshotBytes,
    truncated,
  };
}

/**
 * 列某产出物的版本**元数据**（按 version DESC）。**不取正文**。
 * 表缺失/异常返回 `[]`（读不到按空目录处理，不编造行）。
 */
export function listDeliverableVersionMeta(db: VersionViewDb, deliverableId: string): DeliverableVersionMeta[] {
  if (!deliverableId) return [];
  try {
    const rows = db.prepare(
      `SELECT id, version, size, created_at, changed_by,
              LENGTH(content_snapshot) AS snapshot_chars,
              LENGTH(CAST(content_snapshot AS BLOB)) AS snapshot_bytes,
              CASE WHEN size > LENGTH(content_snapshot) THEN 1 ELSE 0 END AS truncated
         FROM wa_deliverable_versions
        WHERE deliverable_id = ?
        ORDER BY version DESC`,
    ).all(deliverableId) as Array<Record<string, unknown>>;
    return rows.map(rowToMeta);
  } catch {
    return [];
  }
}

/**
 * 取某产出物**同一版**的正文快照。`version` 须为正整数；不存在/非法/异常返回 `null`（不抛）。
 */
export function getDeliverableVersionContent(db: VersionViewDb, deliverableId: string, version: number): DeliverableVersionContent | null {
  if (!deliverableId) return null;
  const v = Number(version);
  if (!Number.isInteger(v) || v <= 0) return null;
  try {
    const row = db.prepare(
      `SELECT id, version, size, created_at, changed_by, content_snapshot,
              LENGTH(content_snapshot) AS snapshot_chars,
              LENGTH(CAST(content_snapshot AS BLOB)) AS snapshot_bytes,
              CASE WHEN size > LENGTH(content_snapshot) THEN 1 ELSE 0 END AS truncated
         FROM wa_deliverable_versions
        WHERE deliverable_id = ? AND version = ?
        LIMIT 1`,
    ).get(deliverableId, v) as Record<string, unknown> | undefined;
    if (!row) return null;
    const meta = rowToMeta(row);
    return { ...meta, content_snapshot: String(row.content_snapshot ?? '') };
  } catch {
    return null;
  }
}
