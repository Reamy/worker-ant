/**
 * zx_20261203_4 S5：题面快照 vs 当前方案文档的**只读** stale 判据。
 *
 * 病根（真标本 S0 `b427448e`）：任务描述是创建时从方案文档抽的快照；方案文档后来按 A1
 * 改了 P1 口径，任务行仍写旧题面。界面必须能说「题面可能过时」，但不改任务描述、不回溯改账。
 *
 * 判据：scheme_ref.plan_task_id → resolvePlanDocRows 的第一份可读文档 → 文件 mtime 晚于
 * 任务 created_at（留 1s 容差）即 stale。读不到文档/解析失败 ⇒ null（读不到 ≠ 过时）。
 */
import fs from 'node:fs';
import type Database from 'better-sqlite3';
import { resolvePlanDocRows } from './task-accounting.js';

export interface SchemeDocStaleView {
  stale: boolean;
  docPath: string;
  docMtime: string;
  taskCreatedAt: string;
}

/** DB 的 `created_at` 是 UTC（`YYYY-MM-DD HH:MM:SS`），按 UTC 解析，不按本地时区。 */
function parseDbUtc(s: string): number | null {
  const raw = String(s ?? '').trim();
  if (!raw) return null;
  const iso = raw.includes('T') ? raw : raw.replace(' ', 'T') + 'Z';
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? ms : null;
}

export function schemeDocStaleOf(
  db: Database.Database,
  task: { id?: string; created_at?: string | null; context_json?: string | null },
): SchemeDocStaleView | null {
  try {
    const ctx = JSON.parse(String(task.context_json ?? '{}')) as { scheme_ref?: { plan_task_id?: unknown } };
    const planId = typeof ctx.scheme_ref?.plan_task_id === 'string' ? ctx.scheme_ref.plan_task_id.trim() : '';
    if (!planId) return null;
    const docs = resolvePlanDocRows(db, planId);
    const doc = docs.find((d) => !!d.file_path);
    if (!doc?.file_path) return null;
    const createdMs = parseDbUtc(String(task.created_at ?? ''));
    if (createdMs == null) return null;
    const st = fs.statSync(doc.file_path);
    const mtimeMs = Number(st.mtimeMs) || 0;
    return {
      stale: mtimeMs > createdMs + 1000,
      docPath: String(doc.file_path),
      docMtime: new Date(mtimeMs).toISOString(),
      taskCreatedAt: new Date(createdMs).toISOString(),
    };
  } catch {
    return null;
  }
}
