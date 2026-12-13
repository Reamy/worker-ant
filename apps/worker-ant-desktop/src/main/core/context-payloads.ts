/**
 * zx_20261204_8 S6「简·留」——**原文落盘 / 句柄 / 取回**（事项二，裁定 Q3 授权后的边界）。
 *
 * 方案出处：`plans/improve/zx_20261204_8.md`
 *   · §1.2 B2（新表 + DAO）
 *   · §2.3「落盘与句柄」（位置 / 内容 / 句柄 / 正文 / 容量上限 / 升级 / 取回，七条写死）
 *   · §2.6 判据与反例（`retrieve(handle)` 内容 sha256 与原文相等；存储不可用 ⇒ 降级原样返回）
 *   · §三 S6 行（完成判据：sha256 相等 / 存储不可用降级 / 容量上限与驱逐策略可测）
 *
 * 病根（为什么要有这一层）：上一轮之前的压缩只有「摘要」与「整段丢弃」两种结局——
 *   丢掉的证据不可追，用户想核对「它到底省略了什么」只能重跑。本层把**被裁掉的原文副本**
 *   留在**本机** SQLite（不上传、不进 ANS、不进任何网络请求），换成一个可引用的**句柄**：
 *   账上写了句柄 ⇒ 就能取回；取不回时**如实说**取不回（正文被驱逐 / 校验不符），绝不假装。
 *
 * 四条硬纪律（改本文件前先读）：
 *   ① **fail-open**：任何异常（建表失败 / 写盘失败 / 库被锁 / 记录损坏）⇒ 调用方拿到 `null`
 *      或 `ok:false`，**绝不抛**；上下文装配不因"留副本失败"而中断，也不因此替换任何文本。
 *   ② **句柄永驻、正文可驱逐**：驱逐只抹 `text` 并标 `evicted=1`，`handle` 行永不删——
 *      "账上写了就能取回"的承诺不靠删账来兑现（§2.3 正文）。
 *   ③ **取回即可自证**：`retrieveContextPayload` 返回前**重算 sha256** 与落盘记录比对，
 *      不一致 ⇒ `ok:false` + 原因（不返回「看着像原文」的坏副本）。
 *   ④ **容量硬上限**：`CONTEXT_PAYLOAD_CAP_BYTES` 是本机留存的硬上限（用户裁定 P1 = 64 MiB）；
 *      `clampContextPayloadCap` 把可配置值夹进 `[MIN, MAX]`，**没有"关掉上限"这一档**。
 *      唯一的整体停用口是 setting `context.payload_store`（停用即不落盘，**表与数据保留不删**）。
 *
 * 依赖方向：本文件只依赖 `node:crypto` 与 `./settings-bool.js`（无 electron、无 ai SDK、无 IO）。
 */
import { createHash } from 'node:crypto';
import { readBoolSetting, type BoolSettingDb } from './settings-bool.js';
// 句柄形状 / 前缀的真源（零依赖模块）：本文件**本地也要用**，故再 `import` 一份（`export {}` 不带入作用域）。
import { CONTEXT_PAYLOAD_HANDLE_PREFIX, CONTEXT_PAYLOAD_HANDLE_RE } from './context-handle-view.js';

/** 表名（单一真源；`database.ts` 与回归都引用它，不各写一份字面量）。 */
export const CONTEXT_PAYLOAD_TABLE = 'wa_context_payloads';

/**
 * 容量上限（裁定 P1，用户 2026-12-04 当场给出 **64 MiB**）。
 *
 * 口径说明：只算**正文**字节（`SUM(bytes) WHERE evicted=0`），句柄行本身的开销不计入——
 * 句柄永驻，若把它计进容量，"账"会随时间单边吃掉额度。64 MiB ≈ 数千条压缩片段（磁盘可控）。
 */
export const CONTEXT_PAYLOAD_CAP_BYTES = 64 * 1024 * 1024;

/** 可配置范围下界（再小会频繁驱逐，句柄虽在但几乎都取不回，等于把承诺做空）。 */
export const CONTEXT_PAYLOAD_CAP_MIN_BYTES = 8 * 1024 * 1024;

/** 可配置范围上界（硬上限：不允许配置到"文件大到需要冻结磁盘"的量级）。 */
export const CONTEXT_PAYLOAD_CAP_MAX_BYTES = 512 * 1024 * 1024;

/**
 * 句柄形状 / `ctx:` 前缀的真源在 `./context-handle-view.ts`（零依赖，renderer 也能读），
 * 此处**import 后原样 re-export**——不另写字面量（一个形状只能有一个值）。
 */
export { CONTEXT_PAYLOAD_HANDLE_PREFIX, CONTEXT_PAYLOAD_HANDLE_RE, describeHandleRetrieval } from './context-handle-view.js';

/**
 * 建表 DDL（**幂等**：旧库由 `CREATE TABLE IF NOT EXISTS` 自动补，无数据迁移——§2.3「升级」）。
 *
 * 列释义：
 *   · `handle`      —— 句柄（PK），**永驻**；
 *   · `sha256`      —— 落盘正文的 sha256（取回时重算比对，防"假恢复"）；同内容复用同一行；
 *   · `bytes`       —— 正文字节数（UTF-8；容量口径用它，不用 `length(text)`）；
 *   · `chars`       —— 正文字符数（给人看的口径）；
 *   · `text`        —— 正文副本；被驱逐后置 `''`（**行不删**）；
 *   · `evicted`     —— 0/1；1 ⇒ 正文已驱逐，界面**不显示「可取回」**；
 *   · `created_at` / `last_read_at` —— `datetime('now')`（UTC，与库内其它表同基准同格式，字符串可比较）；
 *   · `project_id`  —— 归属项目（只用于审计与容量分布，不参与取回判据）。
 */
export const CONTEXT_PAYLOAD_DDL = `CREATE TABLE IF NOT EXISTS ${CONTEXT_PAYLOAD_TABLE} (
    handle TEXT PRIMARY KEY,
    sha256 TEXT NOT NULL,
    bytes INTEGER NOT NULL DEFAULT 0,
    chars INTEGER NOT NULL DEFAULT 0,
    project_id TEXT NOT NULL DEFAULT '',
    text TEXT NOT NULL DEFAULT '',
    evicted INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    last_read_at TEXT NOT NULL DEFAULT (datetime('now'))
  )`;

/** `sha256` 唯一索引：同内容只留一行（幂等复用句柄，省磁盘）。 */
export const CONTEXT_PAYLOAD_SHA_INDEX_DDL =
  `CREATE UNIQUE INDEX IF NOT EXISTS idx_wa_context_payloads_sha ON ${CONTEXT_PAYLOAD_TABLE}(sha256)`;

/** 驱逐扫描索引：按 `last_read_at` 最旧先驱逐（§2.3「正文」）。 */
export const CONTEXT_PAYLOAD_LRU_INDEX_DDL =
  `CREATE INDEX IF NOT EXISTS idx_wa_context_payloads_lru ON ${CONTEXT_PAYLOAD_TABLE}(evicted, last_read_at)`;

/**
 * 本模块要求的最小库接口（**结构型**，不绑 better-sqlite3 具体类型）。
 *
 * 与 `settings-bool.ts` 的 `BoolSettingDb` 同风格：使回归能直接喂 `node:sqlite` 的内存库，
 * 跑的是**真实现**而不是为测试复刻一份判据。
 */
export interface ContextPayloadDb extends BoolSettingDb {
  exec?(sql: string): unknown;
  prepare(sql: string): {
    run(...args: unknown[]): unknown;
    get(...args: unknown[]): unknown;
    all(...args: unknown[]): unknown[];
  };
}

/** 落盘结果（`reused`：同内容已存在 ⇒ 复用旧句柄，未新增行）。 */
export interface ContextPayloadStored {
  handle: string;
  sha256: string;
  bytes: number;
  chars: number;
  reused: boolean;
}

/** 取回结果。`ok:false` 时 `text` 恒为 `''`——不给"半份原文"。 */
export interface ContextPayloadRetrieval {
  ok: boolean;
  handle: string;
  text: string;
  sha256: string;
  /** 正文是否已被驱逐（true ⇒ 界面不得显示「可取回」）。 */
  evicted: boolean;
  /** `ok:false` 的可读原因（未找到 / 已驱逐 / 校验不符 / 读取失败）。 */
  reason?: string;
}

/** 容量与用量（设置页读它显示「上限 / 已用」）。 */
export interface ContextPayloadUsage {
  /** zx_20261204_10 S7：读成功与否——`false` 时界面必须说「读不到」，不得把降级全零显示成「0 条」。 */
  ok: boolean;
  /** `ok:false` 时的可读原因（存储不可用/查询失败）。 */
  error?: string;
  /** 句柄总行数（含已驱逐——句柄永驻，账要如实算）。 */
  rows: number;
  /** 正文仍在的行数。 */
  liveRows: number;
  /** 正文已驱逐的行数。 */
  evictedRows: number;
  /** 正文已用字节（容量口径）。 */
  usedBytes: number;
  /** 正文已用字符。 */
  usedChars: number;
  /** 生效的硬上限（字节）。 */
  capBytes: number;
}

/** 归一化句柄输入：允许调用方带 `ctx:` 前缀或前后空白。 */
export function normalizeContextPayloadHandle(raw: unknown): string {
  let s = typeof raw === 'string' ? raw : String((raw as { handle?: unknown } | null)?.handle ?? '');
  s = s.trim();
  if (s.toLowerCase().startsWith(CONTEXT_PAYLOAD_HANDLE_PREFIX)) s = s.slice(CONTEXT_PAYLOAD_HANDLE_PREFIX.length).trim();
  return s;
}

/** 把可配置的容量值夹进 `[MIN, MAX]`；非法值（NaN/0/负数）回落 `CONTEXT_PAYLOAD_CAP_BYTES`。 */
export function clampContextPayloadCap(value: unknown): number {
  const n = Math.floor(Number(value));
  if (!Number.isFinite(n) || n <= 0) return CONTEXT_PAYLOAD_CAP_BYTES;
  return Math.min(CONTEXT_PAYLOAD_CAP_MAX_BYTES, Math.max(CONTEXT_PAYLOAD_CAP_MIN_BYTES, n));
}

/** 落盘开关（`context.payload_store`，**缺省开**）。停用 ⇒ 不落盘，表与数据保留不删。 */
export function contextPayloadStoreEnabled(db: ContextPayloadDb): boolean {
  return readBoolSetting(db, 'context.payload_store');
}

/** `sha256`（UTF-8 十六进制）——本模块唯一的散列口径。 */
export function payloadSha256(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

/**
 * 幂等建表（并补两个索引）。供 `database.ts` 之前就存在的老库、以及回归的内存库使用。
 *
 * fail-open：建表失败返回 `false`（调用方据此判断"本机存储不可用"），**不抛**。
 */
export function ensureContextPayloadTable(db: ContextPayloadDb): boolean {
  try {
    const run = (sql: string): void => {
      if (typeof db.exec === 'function') db.exec(sql);
      else db.prepare(sql).run();
    };
    run(CONTEXT_PAYLOAD_DDL);
    run(CONTEXT_PAYLOAD_SHA_INDEX_DDL);
    run(CONTEXT_PAYLOAD_LRU_INDEX_DDL);
    return true;
  } catch {
    return false;
  }
}

/**
 * 落盘一份**被裁掉的原文副本**，返回句柄。
 *
 * 行为契约（逐条可断言）：
 *   ① 空文本 ⇒ `null`（没有原文就没有副本，不写空行占账）；
 *   ② 同 sha256 已存在 ⇒ **复用旧句柄**（幂等）；若该行正文曾被驱逐，则**复活正文**并清 `evicted`
 *      ——此刻确实有新原文在手，"账上写了就能取回"必须成立；
 *   ③ 新内容 ⇒ `handle = 'p-' + sha256.slice(0,16)`；同前缀被别的内容占用时追加 `-2`/`-3`…（计数器）；
 *   ④ 插入后立即按容量上限驱逐（`evictContextPayloads`），使磁盘占用在写路径上就被夹住；
 *   ⑤ 任何异常 ⇒ `null`（调用方据此"不写句柄、不改文本"）。
 */
export function storeContextPayload(
  db: ContextPayloadDb,
  opts: { text: string; projectId?: string; capBytes?: number },
): ContextPayloadStored | null {
  try {
    const text = typeof opts?.text === 'string' ? opts.text : '';
    if (!text) return null;
    if (!ensureContextPayloadTable(db)) return null;

    const sha256 = payloadSha256(text);
    const bytes = Buffer.byteLength(text, 'utf8');
    const chars = text.length;
    const projectId = String(opts?.projectId ?? '');

    const hit = db
      .prepare(`SELECT handle, evicted FROM ${CONTEXT_PAYLOAD_TABLE} WHERE sha256 = ?`)
      .get(sha256) as { handle?: string; evicted?: number } | undefined;
    if (hit?.handle) {
      if (Number(hit.evicted) === 1) {
        try {
          db.prepare(
            `UPDATE ${CONTEXT_PAYLOAD_TABLE} SET text = ?, evicted = 0, bytes = ?, chars = ?, last_read_at = datetime('now') WHERE handle = ?`,
          ).run(text, bytes, chars, hit.handle);
        } catch {
          /* 复活失败 ⇒ 仍返回句柄（记录在，只是可能取不回），不阻断装配 */
        }
      }
      return { handle: hit.handle, sha256, bytes, chars, reused: true };
    }

    const base = `p-${sha256.slice(0, 16)}`;
    let handle = base;
    let counter = 1;
    while (db.prepare(`SELECT 1 AS x FROM ${CONTEXT_PAYLOAD_TABLE} WHERE handle = ?`).get(handle)) {
      counter += 1;
      handle = `${base}-${counter}`;
      if (counter > 1000) return null; // 病态输入保护：不无限循环
    }

    db.prepare(
      `INSERT INTO ${CONTEXT_PAYLOAD_TABLE} (handle, sha256, bytes, chars, project_id, text, evicted, created_at, last_read_at)
       VALUES (?, ?, ?, ?, ?, ?, 0, datetime('now'), datetime('now'))`,
    ).run(handle, sha256, bytes, chars, projectId, text);

    // 写路径顺带夹住容量（判据「容量上限与驱逐策略可测」）
    try {
      evictContextPayloads(db, Number.isFinite(Number(opts?.capBytes)) ? Number(opts?.capBytes) : CONTEXT_PAYLOAD_CAP_BYTES);
    } catch {
      /* 驱逐失败不撤销已落盘的副本：宁可暂时超一点，也不丢刚写好的原文 */
    }
    return { handle, sha256, bytes, chars, reused: false };
  } catch {
    return null;
  }
}

/**
 * 按句柄取回原文。
 *
 * 诚实口径（§2.6 反例「取回的是压缩后文本（假恢复）」）：
 *   · 命中后**重算 sha256** 与落盘记录比对，不符 ⇒ `ok:false`（不给坏副本）；
 *   · 已驱逐 ⇒ `ok:false` + `evicted:true`，`text` 为空（**不假装可取回**）；
 *   · 未找到 / 读取失败 ⇒ `ok:false` + 可读 `reason`（读不到 ≠ 没有副本，也 ≠ 有副本）。
 *
 * `touch`（缺省 `true`）：命中即刷新 `last_read_at`，使 LRU 驱逐"刚被看过的先留下"。
 */
export function retrieveContextPayload(
  db: ContextPayloadDb,
  handle: unknown,
  opts?: { touch?: boolean },
): ContextPayloadRetrieval {
  const h = normalizeContextPayloadHandle(handle);
  const empty = (reason: string, extra?: Partial<ContextPayloadRetrieval>): ContextPayloadRetrieval => ({
    ok: false,
    handle: h,
    text: '',
    sha256: '',
    evicted: false,
    reason,
    ...extra,
  });
  if (!h) return empty('句柄为空');
  if (!CONTEXT_PAYLOAD_HANDLE_RE.test(h)) return empty(`句柄格式不符（期望 \`p-<16 位十六进制>\`，收到 \`${h}\`）`);
  try {
    if (!ensureContextPayloadTable(db)) return empty('本机原文存储不可用（建表失败）');
    const row = db
      .prepare(`SELECT handle, sha256, text, evicted FROM ${CONTEXT_PAYLOAD_TABLE} WHERE handle = ?`)
      .get(h) as { handle?: string; sha256?: string; text?: string; evicted?: number } | undefined;
    if (!row) return empty(`未找到该句柄的原文记录（${h}）`);

    const recorded = String(row.sha256 ?? '');
    if (Number(row.evicted) === 1 || !row.text) {
      return { ok: false, handle: h, text: '', sha256: recorded, evicted: true, reason: '原文副本已因容量上限被驱逐（句柄仍在，正文已删），不可取回' };
    }

    const text = String(row.text);
    const actual = payloadSha256(text);
    if (recorded && actual !== recorded) {
      return { ok: false, handle: h, text: '', sha256: actual, evicted: false, reason: '副本校验不符（sha256 与落盘记录不一致），不返回疑似损坏的原文' };
    }

    if (opts?.touch !== false) {
      try {
        db.prepare(`UPDATE ${CONTEXT_PAYLOAD_TABLE} SET last_read_at = datetime('now') WHERE handle = ?`).run(h);
      } catch {
        /* 只影响 LRU 顺序，不影响本次取回 */
      }
    }
    return { ok: true, handle: h, text, sha256: actual, evicted: false };
  } catch (e) {
    return empty(`读取失败（fail-open）：${(e as Error)?.message ?? String(e)}`);
  }
}

/**
 * 按容量上限驱逐正文（**只抹正文、不删句柄行**），返回本次驱逐的行数。
 *
 * 口径：`last_read_at` 最旧先删（`ORDER BY last_read_at ASC, created_at ASC`——同刻按创建先后，
 * 保证确定性）；`usedBytes` 只算 `evicted=0` 的 `bytes`。`capBytes` 非法 ⇒ 用 `CONTEXT_PAYLOAD_CAP_BYTES`。
 *
 * ⚠ 这里**不做上下界夹取**：夹取属于"配置读入"的职责（`clampContextPayloadCap`），
 * 驱逐函数接受任意正值，使回归能用极小上限把策略跑出来。
 */
export function evictContextPayloads(db: ContextPayloadDb, capBytes?: number): number {
  try {
    if (!ensureContextPayloadTable(db)) return 0;
    const cap = Number.isFinite(Number(capBytes)) && Number(capBytes) > 0
      ? Math.floor(Number(capBytes))
      : CONTEXT_PAYLOAD_CAP_BYTES;

    const sumRow = db
      .prepare(`SELECT COALESCE(SUM(bytes), 0) AS used FROM ${CONTEXT_PAYLOAD_TABLE} WHERE evicted = 0 AND text <> ''`)
      .get() as { used?: number } | undefined;
    let used = Number(sumRow?.used ?? 0);
    if (used <= cap) return 0;

    const rows = db
      .prepare(
        `SELECT handle, bytes FROM ${CONTEXT_PAYLOAD_TABLE}
         WHERE evicted = 0 AND text <> ''
         ORDER BY last_read_at ASC, created_at ASC`,
      )
      .all() as Array<{ handle?: string; bytes?: number }>;

    let evicted = 0;
    for (const r of rows) {
      if (used <= cap) break;
      const handle = String(r.handle ?? '');
      if (!handle) continue;
      try {
        db.prepare(`UPDATE ${CONTEXT_PAYLOAD_TABLE} SET text = '', evicted = 1 WHERE handle = ?`).run(handle);
        used -= Number(r.bytes ?? 0);
        evicted += 1;
      } catch {
        break; // 单条失败即停：不逐个硬闯，保住已驱逐部分的一致性
      }
    }
    return evicted;
  } catch {
    return 0;
  }
}

/**
 * zx_20261204_11 D「清」：手动清理**正文**（句柄行保留、状态置 `evicted=1`）。
 *
 * 与 `evictContextPayloads` 的区别：那个按容量/最旧自动驱逐；这个是用户显式「清空已存原文」，
 *   清完 `usedBytes=0`、`evictedRows` 增加、`rows` 不变——账仍能解释「哪些句柄曾经有原文」。
 * 只抹正文、不删行；坏库 ⇒ 0（不抛）。
 */
export function clearContextPayloadBodies(db: ContextPayloadDb): number {
  try {
    if (!ensureContextPayloadTable(db)) return 0;
    const r = db
      .prepare(`UPDATE ${CONTEXT_PAYLOAD_TABLE} SET text = '', evicted = 1 WHERE evicted = 0 AND text <> ''`)
      .run() as { changes?: number } | undefined;
    return Math.max(0, Number(r?.changes ?? 0));
  } catch {
    return 0;
  }
}

/**
 * 容量与用量（设置页「上限 / 已用」+ S7 省账可见的数据源）。
 *
 * 读失败 ⇒ 全零 + 上限照给（读不到 ≠ 没上限；不抛）。
 */
export function contextPayloadUsage(db: ContextPayloadDb, capBytes?: number): ContextPayloadUsage {
  const cap = Number.isFinite(Number(capBytes)) && Number(capBytes) > 0
    ? Math.floor(Number(capBytes))
    : CONTEXT_PAYLOAD_CAP_BYTES;
  const zero: ContextPayloadUsage = { ok: false, error: '存储不可用', rows: 0, liveRows: 0, evictedRows: 0, usedBytes: 0, usedChars: 0, capBytes: cap };
  try {
    if (!ensureContextPayloadTable(db)) return zero;
    const row = db
      .prepare(
        `SELECT
           COUNT(*) AS rows,
           COALESCE(SUM(CASE WHEN evicted = 0 AND text <> '' THEN 1 ELSE 0 END), 0) AS liveRows,
           COALESCE(SUM(CASE WHEN evicted = 1 THEN 1 ELSE 0 END), 0) AS evictedRows,
           COALESCE(SUM(CASE WHEN evicted = 0 AND text <> '' THEN bytes ELSE 0 END), 0) AS usedBytes,
           COALESCE(SUM(CASE WHEN evicted = 0 AND text <> '' THEN chars ELSE 0 END), 0) AS usedChars
         FROM ${CONTEXT_PAYLOAD_TABLE}`,
      )
      .get() as Record<string, number> | undefined;
    return {
      ok: true,
      rows: Number(row?.rows ?? 0),
      liveRows: Number(row?.liveRows ?? 0),
      evictedRows: Number(row?.evictedRows ?? 0),
      usedBytes: Number(row?.usedBytes ?? 0),
      usedChars: Number(row?.usedChars ?? 0),
      capBytes: cap,
    };
  } catch (e) {
    return { ...zero, error: (e as Error)?.message || '查询失败' };
  }
}

/** 字节数的可读口径（设置页用，避免界面上出现裸数字）。 */
export function formatPayloadBytes(bytes: number): string {
  const n = Math.max(0, Number(bytes) || 0);
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KiB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MiB`;
}
