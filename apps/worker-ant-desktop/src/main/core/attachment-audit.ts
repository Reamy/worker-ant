/**
 * zx_20261201_2 B7：附件**只读审计**（零删除）。
 *
 * 病根：`data/attachments` 只有写入方（IM 入站媒体、任务附件），没有保留/审计读模型，
 * 长期积累无人知道"多少、多大、哪些还被引用、哪些是孤儿"。本轮只做**读**：
 * 统计 + 引用判定 + 按日聚合；**不删任何文件**，保留策略另立并须显式开启。
 */
import fs from 'node:fs';
import path from 'node:path';

export interface AttachmentAuditDay {
  date: string;
  files: number;
  bytes: number;
}

export interface AttachmentAuditValue {
  totalFiles: number;
  totalBytes: number;
  referenced: number;
  orphan: number;
  /** 最老文件的年龄（ms）；空目录 ⇒ null（不编 0）。 */
  oldestAgeMs: number | null;
  byDay: AttachmentAuditDay[];
}

export function auditAttachments(opts: {
  dir: string;
  /** 被任务/成果引用的绝对路径集合（调用方从库内真源取）。 */
  referenced: Iterable<string>;
  nowMs?: number;
}): AttachmentAuditValue {
  const now = opts.nowMs ?? Date.now();
  const refs = new Set<string>();
  for (const p of opts.referenced) refs.add(path.resolve(String(p)));
  const out: AttachmentAuditValue = { totalFiles: 0, totalBytes: 0, referenced: 0, orphan: 0, oldestAgeMs: null, byDay: [] };
  let oldestMtime = Number.POSITIVE_INFINITY;
  let entries: fs.Dirent[] = [];
  try { entries = fs.readdirSync(opts.dir, { withFileTypes: true }); } catch { return out; }
  for (const d of entries) {
    if (!d.isDirectory() || !/^\d{8}$/.test(d.name)) continue;
    const dayDir = path.join(opts.dir, d.name);
    const day: AttachmentAuditDay = { date: d.name, files: 0, bytes: 0 };
    let files: fs.Dirent[] = [];
    try { files = fs.readdirSync(dayDir, { withFileTypes: true }); } catch { continue; }
    for (const f of files) {
      if (!f.isFile()) continue;
      const abs = path.join(dayDir, f.name);
      let st: fs.Stats;
      try { st = fs.statSync(abs); } catch { continue; }
      out.totalFiles += 1;
      out.totalBytes += st.size;
      day.files += 1;
      day.bytes += st.size;
      if (refs.has(path.resolve(abs))) out.referenced += 1;
      else out.orphan += 1;
      if (st.mtimeMs < oldestMtime) oldestMtime = st.mtimeMs;
    }
    out.byDay.push(day);
  }
  out.byDay.sort((a, b) => b.date.localeCompare(a.date));
  out.oldestAgeMs = Number.isFinite(oldestMtime) ? Math.max(0, now - oldestMtime) : null;
  return out;
}
