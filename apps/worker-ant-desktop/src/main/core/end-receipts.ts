/**
 * zx_20261201_3 C4-b（F11 在场路由 / F7 三态触觉）：**端回执的落账与拉取**。
 *
 * 病根：上一轮 `presence-deliver` 只返回 `end_delivery_pending`——“待端拉取”没有任何地方可拉；
 *   三态震动编码也只有一张表，没有生产下发口。
 *
 * 本模块把“端该收到什么”落成 `wa_end_receipts`：端 `GET /api/v1/receipts` 拉取、`ack` 后不再返回。
 *   · `text` 是**耳形态**（≤80 字，去路径；与 `deliverable-shape.shapeFor('ear')` 同源）；
 *   · `haptic` 取 `shared-types` 的三态唯一表（本模块不重写编码）；
 *   · 未 ack 的按端最多保留 200 条（有界；超出淘汰最旧）；已 ack 且超 30 天才清。
 *
 * 零 electron / 零网络；rr 直跑真实现。
 */
import { randomUUID } from 'node:crypto';
import type { HapticPattern } from '@worker-ant/shared-types';

export type EndReceiptState = 'done' | 'waiting' | 'failed';

/** 每端未 ack 回执的**上限**（防无界增长；超出淘汰最旧，保留最近 200 条）。 */
export const END_RECEIPT_MAX_UNACKED = 200;

export interface EndReceiptDb {
  prepare(sql: string): {
    get(...args: unknown[]): unknown;
    all(...args: unknown[]): unknown[];
    run(...args: unknown[]): { changes?: number };
  };
}

export interface EndReceiptRow {
  id: string;
  terminalId: string;
  taskId: string;
  state: EndReceiptState;
  text: string;
  haptic: HapticPattern;
  createdAt: string;
  ackedAt: string | null;
}

function parseHaptic(raw: unknown): HapticPattern {
  try {
    const o = JSON.parse(String(raw ?? '{}')) as Partial<HapticPattern>;
    const buzzes = Math.max(0, Math.floor(Number(o.buzzes ?? 0)));
    const ms = Math.max(0, Math.floor(Number(o.ms ?? 0)));
    const gapMs = Math.max(0, Math.floor(Number(o.gapMs ?? 0)));
    return { buzzes, ms, gapMs };
  } catch {
    return { buzzes: 0, ms: 0, gapMs: 0 };
  }
}

/** 落一条端回执；返回 id。 */
export function appendEndReceipt(
  db: EndReceiptDb,
  r: { terminalId: string; taskId: string; state: EndReceiptState; text: string; haptic: HapticPattern },
): string {
  const id = randomUUID();
  const terminalId = String(r.terminalId);
  db.prepare(
    'INSERT INTO wa_end_receipts (id, terminal_id, task_id, state, text, haptic_json) VALUES (?, ?, ?, ?, ?, ?)',
  ).run(id, terminalId, String(r.taskId), r.state, String(r.text).slice(0, 200), JSON.stringify(r.haptic));
  // 有界：同一端未 ack 最多保留最近 200 条（端长期不拉取也不让表无限长；超出淘汰最旧）。
  try {
    db.prepare(
      `DELETE FROM wa_end_receipts
        WHERE terminal_id = ? AND acked_at IS NULL
          AND id NOT IN (
            SELECT id FROM wa_end_receipts
             WHERE terminal_id = ? AND acked_at IS NULL
             ORDER BY created_at DESC, rowid DESC LIMIT ?
          )`,
    ).run(terminalId, terminalId, END_RECEIPT_MAX_UNACKED);
  } catch { /* 上限清理失败不影响本次入队 */ }
  return id;
}

/** 本端未 ack 的回执（旧→新；有界）。 */
export function listUnackedReceipts(db: EndReceiptDb, terminalId: string, limit = 20): EndReceiptRow[] {
  const id = String(terminalId ?? '').trim();
  if (!id) return [];
  const rows = db.prepare(
    'SELECT id, terminal_id, task_id, state, text, haptic_json, created_at, acked_at FROM wa_end_receipts WHERE terminal_id = ? AND acked_at IS NULL ORDER BY created_at ASC LIMIT ?',
  ).all(id, Math.max(1, Math.floor(limit))) as Array<Record<string, unknown>>;
  return rows.map((r) => ({
    id: String(r.id ?? ''),
    terminalId: String(r.terminal_id ?? id),
    taskId: String(r.task_id ?? ''),
    state: (String(r.state ?? 'done') as EndReceiptState),
    text: String(r.text ?? ''),
    haptic: parseHaptic(r.haptic_json),
    createdAt: String(r.created_at ?? ''),
    ackedAt: r.acked_at == null ? null : String(r.acked_at),
  }));
}

/** ack 一条回执；只认本端（别端 ⇒ `not_found`，不泄露存在性）。 */
export function ackEndReceipt(db: EndReceiptDb, terminalId: string, receiptId: string): 'ok' | 'not_found' | 'already_acked' {
  const id = String(receiptId ?? '').trim();
  const tid = String(terminalId ?? '').trim();
  if (!id || !tid) return 'not_found';
  const row = db.prepare('SELECT terminal_id, acked_at FROM wa_end_receipts WHERE id = ?').get(id) as
    | { terminal_id?: string; acked_at?: string | null }
    | undefined;
  if (!row || String(row.terminal_id ?? '') !== tid) return 'not_found';
  if (row.acked_at) return 'already_acked';
  const res = db.prepare("UPDATE wa_end_receipts SET acked_at = datetime('now') WHERE id = ? AND terminal_id = ? AND acked_at IS NULL").run(id, tid);
  return Number(res.changes ?? 0) > 0 ? 'ok' : 'already_acked';
}

/** 清理：只删**已 ack 且超期**的回执（未 ack 的由每端 200 条上限兜底）。返回删除条数。 */
export function pruneEndReceipts(db: EndReceiptDb, nowMs: number, maxAgeDays = 30): number {
  const cutoff = new Date(nowMs - maxAgeDays * 86_400_000).toISOString().slice(0, 19).replace('T', ' ');
  const res = db.prepare('DELETE FROM wa_end_receipts WHERE acked_at IS NOT NULL AND created_at <= ?').run(cutoff);
  return Number(res.changes ?? 0);
}

/** 门内回执端口（`inbound-gate` 消费的窄面）。 */
export interface EndReceiptPort {
  list(terminalId: string): { status: number; body: unknown };
  ack(terminalId: string, receiptId: string): { status: number; body: unknown };
}

export function createEndReceiptPort(db: EndReceiptDb): EndReceiptPort {
  return {
    list: (terminalId) => ({
      status: 200,
      body: {
        receipts: listUnackedReceipts(db, terminalId).map((r) => ({
          id: r.id, task_id: r.taskId, state: r.state, text: r.text, haptic: r.haptic, created_at: r.createdAt,
        })),
      },
    }),
    ack: (terminalId, receiptId) => {
      const r = ackEndReceipt(db, terminalId, receiptId);
      if (r === 'ok') return { status: 200, body: { ok: true } };
      if (r === 'already_acked') return { status: 409, body: { error: 'already_acked' } };
      return { status: 404, body: { error: 'not_found' } };
    },
  };
}
