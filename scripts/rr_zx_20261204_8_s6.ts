/**
 * rr_zx_20261204_8_s6 —— 里程碑 S6「原文落盘 + 句柄 + 取回」的受控回归。
 *
 * 触发来源：`plans/improve/zx_20261204_8.md`
 *   · §1.2 B2（新 `src/main/core/context-payloads.ts` + 表 `wa_context_payloads`）、B3（接 `truncateHistoryTail`）
 *   · §2.3「落盘与句柄」七条（仅本机 / 只留被裁掉的片段 / 句柄永驻 / 正文可驱逐 / 硬上限 / 旧库自动补 / `context:retrieve`）
 *   · §2.6 判据与反例（sha256 相等；存储不可用降级；已 evicted 不得假装可取回）
 *   · §三 S6 行完成判据：**sha256 相等 · 存储不可用降级 · 容量上限与驱逐策略可测**
 *
 * 纪律（承 rr_zx_20261204_8_s1..s5）：
 *   · **能 import 真值就不猜文本**：DAO 全部 import 生产模块，库用 `node:sqlite` 内存库跑真实现；
 *   · sha256 用 `node:crypto` **独立复算**（不用被测模块的 `payloadSha256`），否则"相等"是自说自话；
 *   · 驱逐策略用**构造的 `last_read_at`** 造出先后，再断言"最旧先删"，不靠同秒时间戳碰运气；
 *   · 接线只做**源码断言**（本步不启 Electron），并断言既有 `[历史截断] …` 文案**一字未改**。
 *
 * 本套件守 10 件事：
 *   T0 契约：上限 64 MiB / 可配置范围 / 句柄形状 / `ctx:` 前缀 / clamp / 零网络
 *   T1 落盘与取回：逐字节相等 + **独立复算** sha256 相等 + bytes/chars 一致
 *   T2 幂等：同内容复用句柄（不新增行）/ 异内容新句柄 / 句柄=sha256 前 16 位
 *   T3 驱逐：最旧先删 / 句柄行不删 / evicted 标 1 / 取不回且 text 为空 / 未超限不驱逐
 *   T4 驱逐后复活：同内容再落盘 ⇒ 句柄不变、正文复得
 *   T5 fail-open：存储不可用（prepare 抛）⇒ 各口降级不抛；空文本不落盘
 *   T6 诚实：句柄归一化（`ctx:` / `{handle}`）/ 未找到 / 格式不符 / 校验不符均如实拒
 *   T7 接线：exec-context / database / index / preload / 新 IPC 各自落点齐备，纯函数层未被改坏
 *   T8 开关：`context.payload_store` 缺省开、可关、读失败按开
 *   T9 容量可见：usage 口径与 formatPayloadBytes
 *
 * 跑法：`apps/worker-ant-desktop/node_modules/.bin/tsx scripts/rr_zx_20261204_8_s6.ts`
 */
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { createHash } from 'node:crypto';
import {
  CONTEXT_PAYLOAD_CAP_BYTES,
  CONTEXT_PAYLOAD_CAP_MAX_BYTES,
  CONTEXT_PAYLOAD_CAP_MIN_BYTES,
  CONTEXT_PAYLOAD_HANDLE_PREFIX,
  CONTEXT_PAYLOAD_HANDLE_RE,
  CONTEXT_PAYLOAD_TABLE,
  clampContextPayloadCap,
  contextPayloadStoreEnabled,
  contextPayloadUsage,
  ensureContextPayloadTable,
  evictContextPayloads,
  formatPayloadBytes,
  payloadSha256,
  retrieveContextPayload,
  storeContextPayload,
  type ContextPayloadDb,
} from '../apps/worker-ant-desktop/src/main/core/context-payloads.js';

const nodeRequire = createRequire(__filename);
const { DatabaseSync } = nodeRequire('node:sqlite') as {
  DatabaseSync: new (p?: string) => {
    exec(sql: string): void;
    prepare(sql: string): {
      run(...a: unknown[]): unknown;
      get(...a: unknown[]): unknown;
      all(...a: unknown[]): unknown[];
    };
  };
};

let pass = 0;
let fail = 0;
function ok(cond: boolean, label: string, detail?: string): void {
  if (cond) {
    pass += 1;
    console.log(`  ok ${label}${detail ? ` — ${detail}` : ''}`);
  } else {
    fail += 1;
    console.error(`  FAIL ${label}${detail ? ` — ${detail}` : ''}`);
  }
}
function eq(actual: unknown, expect: unknown, label: string): void {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expect);
  ok(a === e, label, `${a} vs ${e}`);
}

const root = path.join(__dirname, '..');
const read = (rel: string): string => fs.readFileSync(path.join(root, rel), 'utf-8');

/** 独立复算 sha256（**不用**被测模块的 payloadSha256——否则"相等"是同义反复）。 */
const sha256Of = (s: string): string => createHash('sha256').update(s, 'utf8').digest('hex');

/** 造一个真内存库（跑的是生产 DAO，不是复刻判据）。 */
function freshDb(): ContextPayloadDb {
  const d = new DatabaseSync(':memory:');
  d.exec(`CREATE TABLE wa_settings (key TEXT PRIMARY KEY, value TEXT NOT NULL)`);
  return d as unknown as ContextPayloadDb;
}

/** 造一个"存储不可用"的库：任何 prepare 都抛（模拟库被删/被锁/磁盘故障）。 */
const brokenDb = {
  prepare(): never {
    throw new Error('boom-prepare');
  },
} as unknown as ContextPayloadDb;

const log = (t: string): void => console.log(`\n=== ${t} ===`);

console.log('\n########## zx_20261204_8 S6 · 原文落盘 + 句柄 + 取回 ##########');

// ── T0 契约 ─────────────────────────────────────────────────────────────
log('T0 契约：64 MiB 硬上限 / 可配置范围 / 句柄形状 / 零网络');
eq(CONTEXT_PAYLOAD_CAP_BYTES, 64 * 1024 * 1024, 'T0-1 上限 = 64 MiB（用户裁定 P1）');
eq(CONTEXT_PAYLOAD_CAP_MIN_BYTES, 8 * 1024 * 1024, 'T0-2 可配置下界 = 8 MiB');
eq(CONTEXT_PAYLOAD_CAP_MAX_BYTES, 512 * 1024 * 1024, 'T0-3 可配置上界 = 512 MiB');
ok(
  CONTEXT_PAYLOAD_CAP_MIN_BYTES < CONTEXT_PAYLOAD_CAP_BYTES && CONTEXT_PAYLOAD_CAP_BYTES < CONTEXT_PAYLOAD_CAP_MAX_BYTES,
  'T0-4 缺省值落在可配置范围内',
);
eq(CONTEXT_PAYLOAD_TABLE, 'wa_context_payloads', 'T0-5 表名与方案 §1.2 B2 一致');
eq(CONTEXT_PAYLOAD_HANDLE_PREFIX, 'ctx:', 'T0-6 账单引用前缀 = `ctx:`');
ok(CONTEXT_PAYLOAD_HANDLE_RE.test('p-0123456789abcdef'), 'T0-7 句柄 `p-<16hex>` 合形', 'p-0123456789abcdef');
ok(CONTEXT_PAYLOAD_HANDLE_RE.test('p-0123456789abcdef-2'), 'T0-8 计数器后缀合形', 'p-0123456789abcdef-2');
ok(!CONTEXT_PAYLOAD_HANDLE_RE.test('p-XYZ'), 'T0-9 非法句柄不合形', 'p-XYZ');
eq(clampContextPayloadCap(1), CONTEXT_PAYLOAD_CAP_MIN_BYTES, 'T0-10 过小值夹到下界');
eq(clampContextPayloadCap(10 * 1024 * 1024 * 1024), CONTEXT_PAYLOAD_CAP_MAX_BYTES, 'T0-11 过大值夹到上界');
eq(clampContextPayloadCap(Number.NaN), CONTEXT_PAYLOAD_CAP_BYTES, 'T0-12 非法值回落缺省（没有"无上限"这一档）');
eq(clampContextPayloadCap('16777216'), 16 * 1024 * 1024, 'T0-13 字符串数值可读');

{
  const src = read('apps/worker-ant-desktop/src/main/core/context-payloads.ts');
  const code = src.replace(/\/\*[\s\S]*?\*\//g, '').split('\n').filter((l) => !l.trim().startsWith('//')).join('\n');
  const netHits = ['fetch(', 'axios', 'http.request', 'https.request', 'net.connect'].filter((n) => code.includes(n));
  eq(netHits, [], 'T0-14 模块零网络（数据不出机是 USP，§2.3「位置」）');
  ok(code.includes("from 'node:crypto'"), 'T0-15 唯一外部依赖是 node:crypto');
}

// ── T1 落盘与取回（sha256 相等） ─────────────────────────────────────────
log('T1 落盘与取回：逐字节相等 + 独立复算 sha256 相等');
const db = freshDb();
const original = 'diff --git a/x.ts b/x.ts\n@@ -1,3 +1,4 @@\n+新增一行\n 上下文\n-删除一行\n';
const stored = storeContextPayload(db, { text: original, projectId: 'proj-1' });
ok(stored !== null, 'T1-1 落盘成功（返回句柄而非 null）');
const handle = stored?.handle ?? '';
ok(CONTEXT_PAYLOAD_HANDLE_RE.test(handle), 'T1-2 句柄合形', handle);
eq(stored?.sha256, sha256Of(original), 'T1-3 落盘记录的 sha256 = 独立复算值');
eq(stored?.bytes, Buffer.byteLength(original, 'utf8'), 'T1-4 bytes = UTF-8 字节数');
eq(stored?.chars, original.length, 'T1-5 chars = 字符数');
eq(stored?.reused, false, 'T1-6 首次落盘非复用');

const got = retrieveContextPayload(db, handle);
ok(got.ok, 'T1-7 取回成功');
eq(got.text, original, 'T1-8 取回文本**逐字节**等于原文');
eq(got.sha256, sha256Of(original), 'T1-9 取回内容 sha256 与原文相等（§2.6 判据）');
eq(got.sha256, payloadSha256(original), 'T1-10 与模块自身散列口径一致');
eq(got.evicted, false, 'T1-11 未驱逐');
{
  const u = contextPayloadUsage(db);
  eq(u.liveRows, 1, 'T1-12 用量：正文本 1 条');
  eq(u.usedBytes, Buffer.byteLength(original, 'utf8'), 'T1-13 用量：已用字节 = 原文字节');
  eq(u.rows, 1, 'T1-14 用量：行数 1');
  eq(u.capBytes, CONTEXT_PAYLOAD_CAP_BYTES, 'T1-15 用量：上限如实给 64 MiB');
}

// ── T2 幂等 ─────────────────────────────────────────────────────────────
log('T2 幂等：同内容复用句柄 / 异内容新句柄 / 句柄即 sha256 前 16 位');
const again = storeContextPayload(db, { text: original, projectId: 'proj-2' });
eq(again?.reused, true, 'T2-1 同内容再落盘标记复用');
eq(again?.handle, handle, 'T2-2 同内容复用同一句柄');
eq(contextPayloadUsage(db).rows, 1, 'T2-3 同内容不新增行（省磁盘）');
eq(handle, `p-${sha256Of(original).slice(0, 16)}`, 'T2-4 句柄 = `p-` + sha256 前 16 位');
const other = '另一份原文：不算重复。';
const storedB = storeContextPayload(db, { text: other, projectId: 'proj-1' });
ok(!!storedB && storedB.handle !== handle, 'T2-5 异内容得不同句柄', String(storedB?.handle));
eq(contextPayloadUsage(db).rows, 2, 'T2-6 异内容新增一行');
eq(storedB?.handle, `p-${sha256Of(other).slice(0, 16)}`, 'T2-7 第二份句柄同形');

// ── T3 驱逐策略 ─────────────────────────────────────────────────────────
log('T3 驱逐：按 last_read_at 最旧先抹正文 / 句柄行不删 / evicted 标 1');
const db3 = freshDb();
const oldText = 'A'.repeat(1000);
const newText = 'B'.repeat(1000);
const hA = storeContextPayload(db3, { text: oldText })?.handle ?? '';
const hB = storeContextPayload(db3, { text: newText })?.handle ?? '';
// 用**构造的** last_read_at 造出先后，避免同秒时间戳让 LRU 判据不可测。
db3.prepare(`UPDATE ${CONTEXT_PAYLOAD_TABLE} SET last_read_at = ? WHERE handle = ?`).run('2020-01-01 00:00:00', hA);
db3.prepare(`UPDATE ${CONTEXT_PAYLOAD_TABLE} SET last_read_at = ? WHERE handle = ?`).run('2030-01-01 00:00:00', hB);
eq(evictContextPayloads(db3, 10 * 1024 * 1024), 0, 'T3-1 未超限不驱逐');
const evictedCount = evictContextPayloads(db3, 1000);
eq(evictedCount, 1, 'T3-2 超限时驱逐到 ≤ 上限（只驱逐够用的条数）');
{
  const rA = retrieveContextPayload(db3, hA);
  ok(!rA.ok, 'T3-3 被驱逐的句柄取不回');
  eq(rA.evicted, true, 'T3-4 被驱逐标记 evicted=true（界面不得显示可取回）');
  eq(rA.text, '', 'T3-5 取不回时 text 为空（不给半份原文）');
  ok(String(rA.reason ?? '').includes('驱逐'), 'T3-6 原因如实写"已驱逐"', String(rA.reason ?? ''));
  const rB = retrieveContextPayload(db3, hB);
  ok(rB.ok, 'T3-7 最旧先删 ⇒ 较新的 B 仍可取回');
  eq(rB.text, newText, 'T3-8 B 的原文逐字节未变');
}
{
  const u = contextPayloadUsage(db3);
  eq(u.rows, 2, 'T3-9 句柄永驻：行数仍为 2（驱逐不删账）');
  eq(u.evictedRows, 1, 'T3-10 已驱逐 1 条');
  eq(u.liveRows, 1, 'T3-11 正文在 1 条');
  eq(u.usedBytes, 1000, 'T3-12 已用字节只算正文在的（驱逐后回落到 1000）');
}

// ── T4 驱逐后复活 ───────────────────────────────────────────────────────
log('T4 驱逐后复活：同内容再落盘 ⇒ 句柄不变、正文复得');
const revived = storeContextPayload(db3, { text: oldText });
eq(revived?.handle, hA, 'T4-1 复活仍是原句柄（句柄永驻）');
eq(revived?.reused, true, 'T4-2 标记为复用');
{
  const r = retrieveContextPayload(db3, hA);
  ok(r.ok, 'T4-3 复活后取回成功');
  eq(r.text, oldText, 'T4-4 复活后原文逐字节相等');
  eq(contextPayloadUsage(db3).evictedRows, 0, 'T4-5 evicted 标记被清（此刻确实有原文）');
}

// ── T5 fail-open ────────────────────────────────────────────────────────
log('T5 fail-open：存储不可用 ⇒ 各口降级不抛 / 空文本不落盘');
let threw = false;
let storeNull: unknown = 'unset';
try {
  storeNull = storeContextPayload(brokenDb, { text: 'x' });
} catch {
  threw = true;
}
ok(!threw, 'T5-1 落盘在存储不可用时**不抛**');
eq(storeNull, null, 'T5-2 落盘降级返回 null（调用方据此不写句柄、不改文本）');
let retrieveThrew = false;
try {
  const r = retrieveContextPayload(brokenDb, 'p-0123456789abcdef');
  ok(!r.ok, 'T5-3 取回在存储不可用时 ok=false');
  ok(String(r.reason ?? '').length > 0, 'T5-4 取回降级给出可读原因', String(r.reason ?? ''));
  eq(r.text, '', 'T5-5 降级时 text 为空');
} catch {
  retrieveThrew = true;
}
ok(!retrieveThrew, 'T5-6 取回在存储不可用时**不抛**');
{
  const u = contextPayloadUsage(brokenDb);
  eq([u.ok, u.rows, u.liveRows, u.usedBytes], [false, 0, 0, 0], 'T5-7 用量降级全零且 ok=false（界面据此说「读不到」，不把 0 当真实）');
  ok(String(u.error ?? '').length > 0, 'T5-7b 降级给出可读原因', String(u.error ?? ''));
  eq(u.capBytes, CONTEXT_PAYLOAD_CAP_BYTES, 'T5-8 用量降级仍如实给上限');
  eq(evictContextPayloads(brokenDb, 1), 0, 'T5-9 驱逐降级返回 0');
  eq(ensureContextPayloadTable(brokenDb), false, 'T5-10 建表失败如实返回 false');
}
eq(storeContextPayload(freshDb(), { text: '' }), null, 'T5-11 空文本不落盘（不写空行占账）');

// ── T6 句柄归一化与诚实拒绝 ──────────────────────────────────────────────
log('T6 诚实：句柄归一化 / 未找到 / 格式不符 / 校验不符');
const db6 = freshDb();
const body6 = '需要被取回的原文 —— 含中文与 emoji 🐜';
const h6 = storeContextPayload(db6, { text: body6 })?.handle ?? '';
eq(retrieveContextPayload(db6, `ctx:${h6}`).text, body6, 'T6-1 带 `ctx:` 前缀可取回（账单卡写法）');
eq(retrieveContextPayload(db6, { handle: h6 }).text, body6, 'T6-2 `{ handle }` 对象入参可取回（§2.3 形态）');
eq(retrieveContextPayload(db6, `  ${h6}  `).text, body6, 'T6-3 前后空白被归一化');
{
  const r = retrieveContextPayload(db6, 'p-0000000000000000');
  ok(!r.ok, 'T6-4 未找到的句柄如实拒');
  ok(String(r.reason ?? '').includes('未找到'), 'T6-5 原因写"未找到"而不是含糊其辞', String(r.reason ?? ''));
  const r2 = retrieveContextPayload(db6, 'not-a-handle');
  ok(!r2.ok && String(r2.reason ?? '').includes('格式不符'), 'T6-6 格式不符单独给出原因', String(r2.reason ?? ''));
  const r3 = retrieveContextPayload(db6, '');
  ok(!r3.ok && String(r3.reason ?? '').includes('为空'), 'T6-7 空句柄如实拒', String(r3.reason ?? ''));
}
// 篡改正文：模拟损坏副本 ⇒ 校验不符，不返回"看着像原文"的坏副本
db6.prepare(`UPDATE ${CONTEXT_PAYLOAD_TABLE} SET text = ? WHERE handle = ?`).run('被篡改的内容', h6);
{
  const r = retrieveContextPayload(db6, h6);
  ok(!r.ok, 'T6-8 正文被篡改 ⇒ 不予取回');
  ok(String(r.reason ?? '').includes('校验不符'), 'T6-9 原因写"校验不符"', String(r.reason ?? ''));
  eq(r.text, '', 'T6-10 校验不符时不返回任何文本');
}

// ── T7 接线 ─────────────────────────────────────────────────────────────
log('T7 接线：exec-context / database / index / preload / 新 IPC');
const execCtx = read('apps/worker-ant-desktop/src/main/core/exec-context.ts');
ok(execCtx.includes('storeContextPayload(db'), 'T7-1 装配层真调落盘（不是只 import）');
// zx_20261206_1 S16：按问裁剪后回放数组是 `prunedReplay`；仍只留被裁掉的那段（索引与 dropped 同源）。
ok(execCtx.includes('prunedReplay.slice(0, dropped)'), 'T7-2 只留**被裁掉的那段**（§2.3「内容」）');
ok(execCtx.includes('CONTEXT_PAYLOAD_HANDLE_PREFIX}${historyHandle}'), 'T7-3 提示里带 `ctx:<handle>`');
ok(
  execCtx.includes('[历史截断] 早期 ${dropped} 条对话超出历史预算已省略（保留最近 ${kept.length} 条）；确需细节请针对性 read_file 或查看任务详情。'),
  'T7-4 既有 `[历史截断] …` 文案一字未改（fail-open 时不改变装配产物）',
);
ok(execCtx.includes('contextPayloadStoreEnabled(db)'), 'T7-5 落盘受 `context.payload_store` 开关约束');
ok(/if \(historyHandle\)/.test(execCtx) || execCtx.includes('historyHandle\n          ?'), 'T7-6 无句柄时不暗示可取回');
{
  const comp = read('apps/worker-ant-desktop/src/main/core/context-compaction.ts');
  ok(comp.includes('{ kept: T[]; dropped: number }'), 'T7-7 纯函数签名保留 `{kept, dropped}`（B3 不破坏既有契约）');
  ok(!comp.includes('context-payloads'), 'T7-8 纯函数层不引 DAO（仍可脱库直跑）');
}
{
  const dbsrc = read('apps/worker-ant-desktop/src/main/database.ts');
  ok(dbsrc.includes("import { CONTEXT_PAYLOAD_DDL } from './core/context-payloads.js'"), 'T7-9 建表 DDL 与 DAO 同源引入');
  ok(dbsrc.includes('db.exec(CONTEXT_PAYLOAD_DDL)'), 'T7-10 启动时建表（旧库自动补，无数据迁移）');
  const iDdl = dbsrc.indexOf('db.exec(CONTEXT_PAYLOAD_DDL)');
  const iEnsure = dbsrc.indexOf('const ensureSetting');
  ok(iDdl > 0 && iEnsure > iDdl, 'T7-11 建表在 `CREATE TABLE` 段、早于默认设置写入', `${iDdl} < ${iEnsure}`);
}
{
  const idx = read('apps/worker-ant-desktop/src/main/index.ts');
  ok(idx.includes('initContextPayloadsIpc(db)'), 'T7-12 main 启动注册新 IPC');
  ok(idx.includes("from './ipc/context-payloads.ipc.js'"), 'T7-13 静态引入');
}
{
  const ipc = read('apps/worker-ant-desktop/src/main/ipc/context-payloads.ipc.ts');
  ok(ipc.includes("ipcMain.handle('context:retrieve'"), 'T7-14 取回通道名与方案 §2.3 一致');
  ok(ipc.includes("ipcMain.handle('context:payloadUsage'"), 'T7-15 容量口径通道存在');
  ok(ipc.includes('retrieveContextPayload(pdb, arg)'), 'T7-16 通道直接走 DAO（不在 IPC 层复刻判据）');
}
{
  const pre = read('apps/worker-ant-desktop/src/preload/index.ts');
  ok(pre.includes("ipcRenderer.invoke('context:retrieve', handle)"), 'T7-17 preload 暴露取回口');
  const types = read('apps/worker-ant-desktop/src/preload/types.ts');
  ok(types.includes('retrieveContextPayload(handle: string)'), 'T7-18 renderer 侧类型齐备');
}
{
  const sb = read('apps/worker-ant-desktop/src/main/core/settings-bool.ts');
  ok(sb.includes("'context.payload_store'"), 'T7-19 停用开关登记进 `BOOL_SETTING_KEYS`（缺省即开族）');
}

// ── T8 开关 ─────────────────────────────────────────────────────────────
log('T8 开关：`context.payload_store` 缺省开 / 可关 / 读失败按开');
{
  const db8 = freshDb();
  eq(contextPayloadStoreEnabled(db8), true, 'T8-1 缺省（无 setting 行）⇒ 开');
  db8.prepare('INSERT INTO wa_settings (key, value) VALUES (?, ?)').run('context.payload_store', 'false');
  eq(contextPayloadStoreEnabled(db8), false, 'T8-2 明确写 false ⇒ 关');
  db8.prepare('UPDATE wa_settings SET value = ? WHERE key = ?').run('true', 'context.payload_store');
  eq(contextPayloadStoreEnabled(db8), true, 'T8-3 写 true ⇒ 开');
  db8.prepare('UPDATE wa_settings SET value = ? WHERE key = ?').run('0', 'context.payload_store');
  eq(contextPayloadStoreEnabled(db8), false, 'T8-4 `0` 视为关（与 `boolSetting` 同判据）');
  eq(contextPayloadStoreEnabled(brokenDb), true, 'T8-5 读失败按开（不因读不到就静默关掉一条行为）');
}
// 停用不改数据：表与副本保留
{
  const db8b = freshDb();
  const hh = storeContextPayload(db8b, { text: '停用前后都在' })?.handle ?? '';
  db8b.prepare('INSERT INTO wa_settings (key, value) VALUES (?, ?)').run('context.payload_store', 'false');
  eq(contextPayloadStoreEnabled(db8b), false, 'T8-6 停用后开关为关');
  eq(contextPayloadUsage(db8b).rows, 1, 'T8-7 停用不删数据（表与副本保留）');
  eq(retrieveContextPayload(db8b, hh).text, '停用前后都在', 'T8-8 停用后既有句柄仍可取回（停用=以后不记，不是烧账）');
}

// ── T9 容量可见 ─────────────────────────────────────────────────────────
log('T9 容量可见：usage 口径 / 可读格式化');
eq(formatPayloadBytes(0), '0 B', 'T9-1 0 字节');
eq(formatPayloadBytes(1024), '1.0 KiB', 'T9-2 千字节口径');
eq(formatPayloadBytes(64 * 1024 * 1024), '64.0 MiB', 'T9-3 上限显示为人类可读的 64.0 MiB');
{
  const u = contextPayloadUsage(freshDb());
  ok(u.ok, 'T9-4a 空库读成功（ok=true，与「读不到」分开）');
  ok(u.rows === 0 && u.liveRows === 0 && u.evictedRows === 0, 'T9-4 空库用量为零');
  ok([u.rows, u.liveRows, u.evictedRows, u.usedBytes, u.usedChars, u.capBytes].every((n) => typeof n === 'number' && n >= 0),
    'T9-5 用量字段全为非负数值（不返回 undefined/串）');
  eq(u.rows, u.liveRows + u.evictedRows, 'T9-6 行数恒等于"正文在 + 已驱逐"（账目自洽）');
}

console.log(`\n[rr_zx_20261204_8_s6] ${pass} passed, ${fail} failed`);
if (fail > 0) process.exit(1);
