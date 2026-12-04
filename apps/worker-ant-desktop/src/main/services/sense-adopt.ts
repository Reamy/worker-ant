/**
 * zx_20261201_3 C3（F3/F4 采用件登记）：把 `data/sense/` 里**被任务采用**的原始捕获复制进
 * `data/attachments/<UTC日期>/`，并登记到任务的 `context_json.attachments`。
 *
 * 为什么必须单独一层：感知上行的原始件只落 `data/sense/`（隐私专用根，24h 清理）；
 *   任务要的是 `data/attachments/` 的附件生命周期。两条根**不能混**——否则保留期清理会误删用户附件，
 *   或不清理会让隐私件无限留存。本模块是“从 sense 根**复制**到 attachments 根”的唯一入口。
 *
 * 三条纪律：
 *   ① **归属**：只接受**本终端**交的任务（`context_json.terminal_id` 必须对得上），否则整批拒；
 *   ② **只认本端件**：文件 basename 必须以 `${terminalId}-` 开头，且不得含路径分隔符/`..`（防穿越）；
 *   ③ **复制不搬移**：源件留在 `data/sense/`，由 `sense-retention` 按保留期清理；这里只复制。
 *
 * 零 electron；`node:fs` + 两个既有服务（`task-attachments` / `pending-media`）都在主进程内可用。
 */
import fs from 'node:fs';
import path from 'node:path';

import { importLocalAttachments } from './task-attachments.js';
import { appendTaskAttachments } from './pending-media.js';

export interface SenseAdoptDb {
  prepare(sql: string): {
    get(...args: unknown[]): unknown;
    run(...args: unknown[]): { changes?: number };
  };
}

export type SenseAdoptResult =
  | { ok: true; adopted: number; failures: Array<{ file: string; error: string }> }
  | { ok: false; reason: 'not_your_task' | 'no_files' };

/** 在 `data/sense/<日期>/` 下找一件属于本端的源件（只看最近 3 个日期目录；保留期 24h，够用）。 */
function findSenseFile(dataDir: string, terminalId: string, basename: string): string | null {
  const root = path.join(dataDir, 'sense');
  let days: string[] = [];
  try {
    days = fs.readdirSync(root).filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d)).sort().reverse().slice(0, 3);
  } catch {
    return null;
  }
  for (const day of days) {
    const p = path.join(root, day, basename);
    try {
      if (fs.statSync(p).isFile()) return p;
    } catch { /* 不在这一天 */ }
  }
  return null;
}

/**
 * 采用一批 sense 件到任务。**永不抛**；逐件独立成败（一件失败不吞整批）。
 */
export function adoptSenseFiles(input: {
  db: SenseAdoptDb;
  dataDir: string;
  terminalId: string;
  taskId: string;
  files: readonly string[];
  now?: Date;
  channelType?: string;
}): SenseAdoptResult {
  const files = (Array.isArray(input.files) ? input.files : []).map((f) => String(f ?? '').trim()).filter(Boolean);
  if (files.length === 0) return { ok: false, reason: 'no_files' };

  // ① 归属：只认本端交的任务（读不到/坏 JSON ⇒ 拒，不猜）。
  let owner = '';
  try {
    const row = input.db.prepare('SELECT context_json FROM wa_tasks WHERE id = ?').get(input.taskId) as { context_json?: string } | undefined;
    const ctx = JSON.parse(String(row?.context_json ?? '{}')) as Record<string, unknown>;
    owner = typeof ctx.terminal_id === 'string' ? ctx.terminal_id.trim() : '';
  } catch {
    owner = '';
  }
  if (!owner || owner !== input.terminalId) return { ok: false, reason: 'not_your_task' };

  const entries: Array<Record<string, unknown>> = [];
  const failures: Array<{ file: string; error: string }> = [];
  for (const raw of files) {
    const basename = path.basename(raw);
    // ② 只认本端件 + 防穿越（不接受任何带路径的输入）。
    if (basename !== raw || raw.includes('..') || !basename.startsWith(`${input.terminalId}-`)) {
      failures.push({ file: raw, error: 'not_your_sense_file' });
      continue;
    }
    const src = findSenseFile(input.dataDir, input.terminalId, basename);
    if (!src) {
      failures.push({ file: raw, error: 'sense_file_not_found' });
      continue;
    }
    const imported = importLocalAttachments(input.dataDir, [src], {
      channelType: input.channelType ?? 'end',
      ...(input.now ? { now: input.now } : {}),
    });
    entries.push(...imported.entries);
    failures.push(...imported.failures.map((f) => ({ file: basename, error: f.error })));
  }
  // `appendTaskAttachments` 的签名绑 better-sqlite3 的 `Database`；本模块只用到 `prepare().get/run`
  //   这一窄面（生产是 better-sqlite3，rr 是 node:sqlite）——形状兼容，故在此收窄转型。
  if (entries.length > 0) {
    appendTaskAttachments(input.db as unknown as Parameters<typeof appendTaskAttachments>[0], input.taskId, entries);
  }
  return { ok: true, adopted: entries.length, failures };
}
