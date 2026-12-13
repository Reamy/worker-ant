/**
 * zx_20261208_1 S6「口径上屏」（维特根斯坦·意义即用法 / 道德经·知止 / 王阳明·知行合一）:
 *   **「申请适配」的唯一落点**——把"未适配厂商可申请适配（不承诺工期）"从**一句文案**变成
 *   **一条留得住的待办**（待办页 `providerRequests` 组，与知识待办同一读模型聚合）。
 *
 * 病根（G8 的真实缺口）：未适配厂商此前只有一句 `unsupportedProviderResult()` 的文案，
 *   用户看完就没了——没有落点、没有凭据、下次也不记得谁申请过。弹一个 toast 就消失，
 *   等于"说了等于没说"（维特根斯坦：意义即用法——话有没有用，看它之后能做什么）。
 *
 * 四条纪律：
 *   ① **文案不写第二份**：条目里的 `note` **取自**厂商目录原文（`providerCatalogEntry().note`）；
 *      目录里没有这家厂商时，整句直接取 `unsupportedProviderResult(id).result`（P8）。
 *   ② **登记 ≠ 适配**：对**已适配**厂商申请适配是本机逻辑错误 ⇒ 明确拒（`ALREADY_SUPPORTED`），
 *      不落一条"自相矛盾"的待办。
 *   ③ **幂等**：同一 `provider_id` 只留一行（唯一索引）；重复点"申请适配"回既有那条
 *      （`created:false`），**不刷出一串重复待办**。
 *   ④ **不承诺工期**：本模块**不写**任何"预计交付时间"，只记"谁在什么时候申请过什么"。
 *
 * ⚠ 零 electron / 零网络 / 零 LLM：rr 可拿内存库直跑真实现（与 `knowledge-inbox` 同形）。
 * ⚠ 本模块**只**读写 `wa_provider_requests` 一张表；不改厂商目录、不改设备/账号任何行。
 */
import { randomUUID } from 'node:crypto';
import {
  E_PROVIDER_UNSUPPORTED,
  providerCatalogEntry,
  unsupportedProviderResult,
} from './providers/provider-catalog.js';

/** 本模块用到的库窄面——rr 传内存库即可跑真实现。 */
export interface ProviderRequestDb {
  prepare(sql: string): {
    run(...args: unknown[]): unknown;
    all(...args: unknown[]): unknown[];
    get(...args: unknown[]): unknown;
  };
}

/** 一条「申请适配」待办（界面/待办页可直接上屏）。 */
export interface ProviderRequest {
  id: string;
  /** 厂商 id（登记表里的 id，或用户自由输入的名称）。 */
  providerId: string;
  /** 人话名称（目录里有的用厂商自称；没有的用具名「」包裹的输入原文）。 */
  providerLabel: string;
  /** 申请理由/口径原文——**取自目录或 `unsupportedProviderResult().result`**，本模块不另写。 */
  note: string;
  /** 机器可读错误码：恒为 `E_PROVIDER_UNSUPPORTED`（与 main 的唯一错误码同源）。 */
  code: string;
  createdAt: string;
}

/** 成功（计数精确、条目有界）或如实失败——与 `knowledge-inbox` 的 `InboxGroup` 结构一致。 */
export type ProviderRequestGroup =
  | { status: 'ok'; count: number; items: ProviderRequest[] }
  | { status: 'error'; error: string };

export interface ProviderRequestListOpts {
  /** 最多展示多少条；缺省 20，钳在 1..100。 */
  limit?: number;
}

export const PROVIDER_REQUEST_DEFAULT_LIMIT = 20;
export const PROVIDER_REQUEST_MAX_LIMIT = 100;

/** 申请写口的结果：成功（`created:false` = 已经申请过，回既有那条）或明确失败。 */
export type ProviderRequestResult =
  | { ok: true; request: ProviderRequest; created: boolean }
  | { ok: false; code: string; message: string };

interface ProviderRequestRow {
  id: string;
  provider_id: string;
  provider_label: string;
  note: string;
  code: string;
  created_at: string;
}

const REQUEST_COLUMNS = 'id, provider_id, provider_label, note, code, created_at';

function clampLimit(v: unknown): number {
  const n = Math.floor(Number(v));
  if (!Number.isFinite(n) || n <= 0) return PROVIDER_REQUEST_DEFAULT_LIMIT;
  return Math.min(PROVIDER_REQUEST_MAX_LIMIT, Math.max(1, n));
}

function errText(e: unknown): string {
  return (e as Error)?.message || String(e);
}

function tableExists(db: ProviderRequestDb, name: string): boolean {
  try {
    const row = db.prepare("SELECT 1 AS ok FROM sqlite_master WHERE type = 'table' AND name = ?").get(name) as
      | { ok?: number }
      | undefined;
    return Number(row?.ok) === 1;
  } catch {
    return false;
  }
}

function rowToRequest(row: ProviderRequestRow): ProviderRequest {
  return {
    id: String(row.id ?? ''),
    providerId: String(row.provider_id ?? ''),
    providerLabel: String(row.provider_label ?? ''),
    note: String(row.note ?? ''),
    code: String(row.code ?? E_PROVIDER_UNSUPPORTED),
    createdAt: String(row.created_at ?? ''),
  };
}

/**
 * 待办读口（**只读**）：计数精确、条目有界。
 *
 * ⚠ **读不到 ≠ 0**：缺表/读失败 ⇒ `status:'error'`，不回落成"没有申请"——
 *   与 `knowledge-inbox` 的其余组同一把尺（0 的意思是"查过了，确实一条都没有"）。
 */
export function listProviderRequests(db: ProviderRequestDb, opts: ProviderRequestListOpts = {}): ProviderRequestGroup {
  if (!tableExists(db, 'wa_provider_requests')) {
    return { status: 'error', error: '缺少表 wa_provider_requests' };
  }
  try {
    const limit = clampLimit(opts.limit);
    const total = db.prepare('SELECT COUNT(*) AS c FROM wa_provider_requests').get() as { c?: unknown } | undefined;
    const rows = db
      .prepare(`SELECT ${REQUEST_COLUMNS} FROM wa_provider_requests ORDER BY created_at DESC, id DESC LIMIT ?`)
      .all(limit) as ProviderRequestRow[];
    return { status: 'ok', count: Number(total?.c ?? 0) || 0, items: rows.map(rowToRequest) };
  } catch (e) {
    return { status: 'error', error: errText(e) };
  }
}

/** 某厂商是否已申请过（幂等判据一处；界面按钮据此说"已申请"）。 */
export function findProviderRequest(db: ProviderRequestDb, providerId: string): ProviderRequest | null {
  const key = String(providerId ?? '').trim();
  if (!key) return null;
  try {
    const row = db.prepare(`SELECT ${REQUEST_COLUMNS} FROM wa_provider_requests WHERE provider_id = ?`).get(key) as
      | ProviderRequestRow
      | undefined;
    return row ? rowToRequest(row) : null;
  } catch {
    return null;
  }
}

/**
 * 申请适配（**唯一写口**）。
 *
 * 判序：缺 id ⇒ 拒；已适配厂商 ⇒ 拒（`ALREADY_SUPPORTED`）；已申请过 ⇒ 回既有那条（`created:false`）；
 * 否则落一行（`note` 取自目录原文 / `unsupportedProviderResult().result`）。
 */
export function requestProviderAdaptation(
  db: ProviderRequestDb,
  input: { providerId?: unknown; note?: unknown } = {},
): ProviderRequestResult {
  const providerId = typeof input.providerId === 'string' ? input.providerId.trim() : '';
  if (!providerId) return { ok: false, code: 'INVALID_REQUEST', message: '缺少厂商 id 或名称' };

  const entry = providerCatalogEntry(providerId);
  if (entry && entry.status === 'supported') {
    // 登记 ≠ 适配 的另一面：**已适配**的厂商申请适配没有意义——直接说清，不落矛盾待办。
    return {
      ok: false,
      code: 'ALREADY_SUPPORTED',
      message: `${entry.label}（${entry.id}）在本机已适配：${entry.note}`,
    };
  }

  const existing = findProviderRequest(db, providerId);
  if (existing) return { ok: true, request: existing, created: false };

  // 口径原文：目录 note 优先；自由输入的厂商走 `unsupportedProviderResult().result`（不写第二份文案）。
  const fallback = unsupportedProviderResult(providerId);
  const noteRaw = typeof input.note === 'string' && input.note.trim() ? input.note.trim() : '';
  const note = noteRaw || entry?.note || fallback.result;
  const providerLabel = entry?.label ?? `厂商「${providerId}」`;
  const id = randomUUID();
  try {
    db.prepare(
      'INSERT INTO wa_provider_requests (id, provider_id, provider_label, note, code) VALUES (?, ?, ?, ?, ?)',
    ).run(id, providerId, providerLabel, note, fallback.code);
    const saved = findProviderRequest(db, providerId);
    if (!saved) return { ok: false, code: 'INTERNAL', message: '写入后未能读回刚落的申请记录' };
    return { ok: true, request: saved, created: true };
  } catch (e) {
    return { ok: false, code: 'INTERNAL', message: errText(e) };
  }
}

/** 撤回 / 已受理：删一行（只在用户显式动作时调）。查无 ⇒ 明确 NOT_FOUND。 */
export function deleteProviderRequest(
  db: ProviderRequestDb,
  id: unknown,
): { ok: true; id: string } | { ok: false; code: string; message: string } {
  const key = typeof id === 'string' ? id.trim() : '';
  if (!key) return { ok: false, code: 'INVALID_REQUEST', message: '缺少申请 id' };
  try {
    const changes = Number((db.prepare('DELETE FROM wa_provider_requests WHERE id = ?').run(key) as { changes?: number } | undefined)?.changes ?? 0);
    if (changes <= 0) return { ok: false, code: 'NOT_FOUND', message: `申请记录不存在：${key}` };
    return { ok: true, id: key };
  } catch (e) {
    return { ok: false, code: 'INTERNAL', message: errText(e) };
  }
}
