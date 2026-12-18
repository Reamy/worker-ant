/**
 * zx_20261217_4 S3 受控回归 —— 设备控制失败收口（有界重试 + 降级口径 + 通知 + 溯源）。
 *
 * 覆盖（直跑真实现，不 mock 业务逻辑）：
 *   A 纯判据（`core/device-retry.ts`）：三档归类（transient/permanent/unknown）、唯一话术真源
 *      `controlFailureView`（detail 原样）、`readbackConfirmsApplied`、失败通知 5 分钟冷却；
 *   B 临时失败（假传动首败次成）⇒ 假传动计数=2、最终 ok:true/retried:true、每次尝试各一行审计（attempt 1/2）；
 *   C 永久失败（HTTP 403）⇒ 计数=1、retried:false、reason/next 来自 `controlFailureView`；
 *   D unknown（文本认不出）⇒ 不重试（计数=1）；
 *   F cloud 回读确认已生效 ⇒ 不再发第二次（假传动计数=1）；
 *   G miio 回读未生效 ⇒ 照常重试；mqtt 不回读（不猜）；
 *   H 自动化规则同源：失败账 `wa_device_rule_runs.detail` 带 attempt 与 next，不抛；
 *   E 重试耗尽 ⇒ 恰好一条 `device.control_failed` 事件（wa_event_log 可查 + 聚合 device/deviceId）
 *      + 每次尝试各一行审计 + 5 分钟内同一设备再失败不重复通知；
 *   I 源码接线（事件类型与聚合映射同步、database 迁移列、notification 订阅、唯一话术真源）。
 *
 * 纪律：零网络（假传动）/ 零 electron；时钟注入（不以真墙钟为判据，除 B/E 的 300ms 退避真实等待）；
 *      断言文案不含失败字形以外的伪造。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type Database from 'better-sqlite3';
import { initDatabase } from '../apps/worker-ant-desktop/src/main/database.js';
import {
  CONTROL_RETRY_BACKOFF_MS,
  CONTROL_RETRY_MAX,
  DEVICE_CONTROL_FAILURE_NOTIFY_COOLDOWN_MS,
  classifyControlFailure,
  controlFailureView,
  readbackConfirmsApplied,
  shouldNotifyControlFailure,
} from '../apps/worker-ant-desktop/src/main/core/device-retry.js';
import { runDeviceControl, type DeviceControlTransport } from '../apps/worker-ant-desktop/src/main/core/tools/device.js';
import {
  deviceLiveStateOf,
  getDevice,
  listDeviceActions,
  type DeviceDb,
} from '../apps/worker-ant-desktop/src/main/core/device-registry.js';
import { eventBus } from '../apps/worker-ant-desktop/src/main/core/event-bus.js';
import { EventStore } from '../apps/worker-ant-desktop/src/main/core/event-store.js';
import { subscribeDeviceNotifications } from '../apps/worker-ant-desktop/src/main/core/notification-core.js';
import {
  createRule,
  listRuleRuns,
  runTimeRules,
} from '../apps/worker-ant-desktop/src/main/core/device-automation.js';

let pass = 0;
let fail = 0;
function ok(cond: boolean, label: string, detail?: string): void {
  if (cond) { pass += 1; console.log(`  ok ${label}${detail ? ` — ${detail}` : ''}`); }
  else { fail += 1; console.error(`  FAIL ${label}${detail ? ` — ${detail}` : ''}`); }
}
function eq(actual: unknown, expect: unknown, label: string): void {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expect);
  ok(a === e, label, `${a} vs ${e}`);
}

const root = path.join(__dirname, '..');
const A = 'apps/worker-ant-desktop';
const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'rr-zx-20261217-4-s3-'));
let dbSeq = 0;
function mkdb(): Database.Database {
  return initDatabase(path.join(tmpRoot, `db-${++dbSeq}`));
}
/** 夹具：直接落一行 `wa_devices`（与生产同表同列；可控/已授权默认开）。 */
function addDevice(db: Database.Database, id: string, over: { protocol?: string; address?: string; name?: string; kind?: string } = {}): void {
  db.prepare(
    `INSERT INTO wa_devices (id, name, kind, kind_class, protocol, address, port, capabilities_json, controllable, authorized, status_json)
     VALUES (?, ?, ?, ?, ?, ?, 8080, '[]', 1, 1, '{}')`,
  ).run(id, over.name ?? id, over.kind ?? 'light', over.kind ?? 'light', over.protocol ?? 'http', over.address ?? `http://${id}.local`);
}
/** 假传动：按序回放响应，并计「真被调用了几次」（不触网）。 */
function fakeTransport(seq: Array<{ ok: boolean; result: string }>): { calls: number; transport: DeviceControlTransport } {
  const st = { calls: 0 } as { calls: number; transport: DeviceControlTransport };
  st.transport = async () => {
    const r = seq[Math.min(st.calls, seq.length - 1)];
    st.calls += 1;
    return r;
  };
  return st;
}
function num(db: Database.Database, sql: string, ...args: unknown[]): number {
  return Number((db.prepare(sql).get(...args) as { c?: number } | undefined)?.c ?? 0);
}
function auditRows(db: Database.Database, deviceId: string): Array<{ attempt: number; result: string }> {
  return db.prepare('SELECT attempt, result FROM wa_device_actions WHERE device_id = ? ORDER BY attempt ASC').all(deviceId) as Array<{ attempt: number; result: string }>;
}
const flush = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

// ─────────────────────────────────────────────────────────────
function sectionA(): void {
  console.log('\n[A] 失败分类与唯一话术真源（纯函数，零 IO）');
  const timeoutText = '请求失败：The operation was aborted due to timeout';
  const t = classifyControlFailure({ ok: false, result: timeoutText });
  eq(t.kind, 'transient', 'A-1 超时 ⇒ transient');
  eq(t.retryable, true, 'A-2 transient 可重试');
  eq(t.backoffMs, CONTROL_RETRY_BACKOFF_MS, 'A-3 退避 300ms');
  eq(CONTROL_RETRY_MAX, 1, 'A-4 只重试 1 次（有界）');
  eq(CONTROL_RETRY_BACKOFF_MS, 300, 'A-5 退避 = 300ms');

  for (const [text, label] of [
    ['请求失败：fetch failed', 'conn_failed'],
    ['HTTP 503 Service Unavailable', 'http_5xx'],
    ['设备忙（busy）', 'device_busy'],
  ] as const) {
    const c = classifyControlFailure({ ok: false, result: text });
    ok(c.kind === 'transient' && c.retryable === true, `A-6 transient（${label}）: ${text}`, c.rule);
  }

  for (const text of [
    'HTTP 403 Forbidden',
    'HTTP 404 Not Found',
    '该设备未自述控制端口，无法经 HTTP 下发命令。',
    '云设备「x」的 Provider「tuya」未注册，拒绝下发（不会退回 HTTP 误发）。',
    '地址 8.8.8.8 非局域网地址（私网/链路本地/.local），出于安全**拒绝出站**。',
    '本机未安装 MQTT 客户端（`mqtt`）——该设备暂不可经本机控制（如实告知，不假装成功）。',
    '该设备自述不具备可控能力（只读设备），无法下发控制命令。',
    '设备不存在：d-x（先用 list_devices 查名/id）',
  ]) {
    const c = classifyControlFailure({ ok: false, result: text });
    ok(c.kind === 'permanent' && c.retryable === false && c.backoffMs === null,
      `A-7 permanent 不重试: ${text}`, `${c.kind}/${c.rule}`);
  }

  const u = classifyControlFailure({ ok: false, result: '设备回了一句我们看不懂的话' });
  eq(u.kind, 'unknown', 'A-8 认不出 ⇒ unknown');
  eq(u.retryable, false, 'A-9 unknown 不重试（宁可少发一次，不双控）');
  eq(classifyControlFailure({ ok: false, result: '' }).kind, 'unknown', 'A-10 空文本 ⇒ unknown（不猜）');

  // 唯一话术真源
  const view = controlFailureView(t, { ok: false, result: timeoutText });
  eq(view.ok, false, 'A-11 视图 ok:false');
  eq(view.retried, true, 'A-12 transient 且走完重试 ⇒ retried:true');
  ok(view.reason.includes('已重试 1 次仍失败'), 'A-13 reason 说清「已重试 1 次仍失败」', view.reason);
  ok(view.next.length > 0 && view.next.includes('重试'), 'A-14 next 给出可行动的下一步', view.next);
  eq(view.detail, timeoutText, 'A-15 detail 原样保留传动原文（不重写）');

  const permRaw = { ok: false, result: 'HTTP 403 Forbidden' };
  const permView = controlFailureView(classifyControlFailure(permRaw), permRaw);
  eq(permView.retried, false, 'A-16 permanent 视图 retried:false');
  ok(permView.reason.includes('未再重试'), 'A-17 permanent reason 说清「未再重试」', permView.reason);
  ok(permView.next.includes('4xx'), 'A-18 permanent next 指向可行动下一步（参数/拒收）', permView.next);
  eq(permView.detail, permRaw.result, 'A-19 permanent detail 原样');

  const unkRaw = { ok: false, result: '设备回了一句我们看不懂的话' };
  const unkView = controlFailureView(classifyControlFailure(unkRaw), unkRaw);
  eq(unkView.retried, false, 'A-20 unknown 视图 retried:false');
  ok(unkView.next.includes('核对'), 'A-21 unknown next 指向「去面板核对实况」', unkView.next);

  // 回读确认已生效
  eq(readbackConfirmsApplied({ ok: true, state: { state: 'on' } }, 'turn_on'), true, 'A-22 回读 ON + turn_on ⇒ 已生效');
  eq(readbackConfirmsApplied({ ok: true, state: { state: 'off' } }, 'turn_on'), false, 'A-23 回读 OFF + turn_on ⇒ 未生效');
  eq(readbackConfirmsApplied({ ok: true, state: { power: 1 } }, 'turn_on'), true, 'A-24 回读 power=1 + turn_on ⇒ 已生效');
  eq(readbackConfirmsApplied({ ok: true, state: { state: 'off' } }, 'turn_off'), true, 'A-25 回读 OFF + turn_off ⇒ 已生效');
  eq(readbackConfirmsApplied({ ok: true, state: { switch: { state: 'on' } } }, 'turn_on'), true, 'A-26 嵌套一层也能认');
  eq(readbackConfirmsApplied({ ok: false, state: { state: 'on' } }, 'turn_on'), false, 'A-27 回读本身失败 ⇒ 不算已生效');
  eq(readbackConfirmsApplied({ ok: true, state: { foo: 'bar' } }, 'turn_on'), false, 'A-28 认不出极性 ⇒ false（不猜）');
  eq(readbackConfirmsApplied({ ok: true, state: { state: 'on' } }, 'play_music'), false, 'A-29 认不出动作极性 ⇒ false');
  eq(readbackConfirmsApplied({ ok: true, state: { state: 'on' } }, 'set', { state: 'on' }), true, 'A-30 set + 参数极性 ⇒ 可判');
  eq(readbackConfirmsApplied(null, 'turn_on'), false, 'A-31 无回读结论 ⇒ false');

  // 通知冷却
  eq(DEVICE_CONTROL_FAILURE_NOTIFY_COOLDOWN_MS, 300_000, 'A-32 同设备冷却 = 5 分钟');
  eq(shouldNotifyControlFailure(null, 1_000), true, 'A-33 第一次失败总要说');
  eq(shouldNotifyControlFailure(1_000, 1_000 + 299_999), false, 'A-34 冷却内不再通知');
  eq(shouldNotifyControlFailure(1_000, 1_000 + 300_000), true, 'A-35 满 5 分钟可再通知');
}

// ─────────────────────────────────────────────────────────────
async function sectionB(): Promise<void> {
  console.log('\n[B] 临时失败（假传动首败次成）⇒ 有界重试 1 次、最终 ok');
  const db = mkdb();
  try {
    addDevice(db, 'd-retry');
    eventBus.setEventStore(new EventStore(db));
    const ddb = db as unknown as DeviceDb;
    const ft = fakeTransport([
      { ok: false, result: '请求失败：The operation was aborted due to timeout' },
      { ok: true, result: 'HTTP 200 ok' },
    ]);
    const t0 = Date.now();
    const out = await runDeviceControl(ddb, { deviceId: 'd-retry', action: 'turn_on' }, ft.transport);
    const elapsed = Date.now() - t0;
    const o = out as { ok: boolean; retried?: boolean; attempts?: number; result: string };
    eq(ft.calls, 2, 'B-1 ★假传动计数 = 2（首败次成：只重试 1 次）');
    eq(o.ok, true, 'B-2 最终 ok:true');
    eq(o.retried, true, 'B-3 ★retried:true');
    eq(o.attempts, 2, 'B-4 attempts = 2');
    ok(elapsed >= CONTROL_RETRY_BACKOFF_MS - 5, 'B-5 重试前确有一次退避（≥300ms）', `elapsed=${elapsed}ms`);
    eq(auditRows(db, 'd-retry').map((r) => r.attempt), [1, 2], 'B-6 ★每次尝试各一行审计（attempt 1,2）');
    eq(auditRows(db, 'd-retry').map((r) => r.result), ['error', 'ok'], 'B-7 第 1 次 error、第 2 次 ok');
    eq(num(db, "SELECT COUNT(*) c FROM wa_event_log WHERE event_type='device.control_failed'"), 0, 'B-8 重试后成功 ⇒ 不发失败事件');
    const acts = listDeviceActions(ddb, 'd-retry', 10);
    ok(acts.length === 2 && acts.every((a) => typeof a.attempt === 'number'), 'B-9 审计读口带 attempt、共 2 行');
    eq(getDevice(ddb, 'd-retry')?.status?.last_ok, true, 'B-10 状态快照 last_ok=true');
  } finally {
    eventBus.setEventStore(null as unknown as EventStore);
    try { db.close(); } catch { /* ignore */ }
  }
}

// ─────────────────────────────────────────────────────────────
async function sectionC(): Promise<void> {
  console.log('\n[C] 永久失败 ⇒ 一次也不重试；reason/next 来自唯一话术真源');
  const db = mkdb();
  try {
    addDevice(db, 'd-perm');
    eventBus.setEventStore(new EventStore(db));
    const ddb = db as unknown as DeviceDb;
    const permRaw = { ok: false, result: 'HTTP 403 Forbidden' };
    const ft = fakeTransport([permRaw]);
    const out = await runDeviceControl(ddb, { deviceId: 'd-perm', action: 'turn_on' }, ft.transport);
    const o = out as { ok: boolean; retried?: boolean; reason?: string; next?: string; result: string; failure_kind?: string; attempts?: number };
    eq(ft.calls, 1, 'C-1 ★假传动计数 = 1（永久失败不重试）');
    eq(o.ok, false, 'C-2 ok:false');
    eq(o.retried, false, 'C-3 ★retried:false');
    eq(o.failure_kind, 'permanent', 'C-4 failure_kind=permanent');
    eq(o.attempts, 1, 'C-5 attempts=1');
    const view = controlFailureView(classifyControlFailure(permRaw), permRaw);
    eq(o.reason, view.reason, 'C-6 ★reason 来自唯一话术真源 controlFailureView');
    eq(o.next, view.next, 'C-7 ★next 来自唯一话术真源 controlFailureView');
    eq(o.result, permRaw.result, 'C-8 result 原样保留传动返回');
    eq(auditRows(db, 'd-perm').map((r) => r.attempt), [1], 'C-9 审计只 1 行（attempt=1）');
    eq(auditRows(db, 'd-perm').map((r) => r.result), ['error'], 'C-10 审计如实记 error');
    const evs = db.prepare("SELECT aggregate_type, aggregate_id, payload FROM wa_event_log WHERE event_type='device.control_failed'").all() as Array<{ aggregate_type: string; aggregate_id: string; payload: string }>;
    eq(evs.length, 1, 'C-11 仍失败 ⇒ 恰好一条 device.control_failed 事件（溯源可查）');
    eq(evs[0]?.aggregate_type, 'device', 'C-12 聚合类型 device（EVENT_AGGREGATE_MAP 已同步注册）');
    eq(evs[0]?.aggregate_id, 'd-perm', 'C-13 聚合根 = deviceId');
    const p = JSON.parse(evs[0]?.payload ?? '{}') as Record<string, unknown>;
    eq(p.reason, view.reason, 'C-14 事件 reason 与回执同句（同一真源）');
    eq(p.next, view.next, 'C-15 事件 next 与回执同句');
  } finally {
    eventBus.setEventStore(null as unknown as EventStore);
    try { db.close(); } catch { /* ignore */ }
  }
}

// ─────────────────────────────────────────────────────────────
async function sectionD(): Promise<void> {
  console.log('\n[D] unknown（认不出失败类型）⇒ 不重试');
  const db = mkdb();
  try {
    addDevice(db, 'd-unknown');
    eventBus.setEventStore(new EventStore(db));
    const ddb = db as unknown as DeviceDb;
    const raw = { ok: false, result: '设备回了一句我们看不懂的话' };
    const ft = fakeTransport([raw, { ok: true, result: '不该被发出去' }]);
    const out = await runDeviceControl(ddb, { deviceId: 'd-unknown', action: 'turn_on' }, ft.transport);
    const o = out as { ok: boolean; retried?: boolean; reason?: string; next?: string; failure_kind?: string; attempts?: number };
    eq(ft.calls, 1, 'D-1 ★unknown ⇒ 假传动计数 = 1（不重试）');
    eq(o.ok, false, 'D-2 ok:false');
    eq(o.retried, false, 'D-3 retried:false');
    eq(o.failure_kind, 'unknown', 'D-4 failure_kind=unknown');
    eq(o.attempts, 1, 'D-5 attempts=1');
    const view = controlFailureView(classifyControlFailure(raw), raw);
    eq(o.reason, view.reason, 'D-6 reason 来自唯一话术真源');
    eq(o.next, view.next, 'D-7 next 来自唯一话术真源');
    eq(auditRows(db, 'd-unknown').map((r) => r.attempt), [1], 'D-8 审计只 1 行');
  } finally {
    eventBus.setEventStore(null as unknown as EventStore);
    try { db.close(); } catch { /* ignore */ }
  }
}

// ─────────────────────────────────────────────────────────────
async function sectionF(): Promise<void> {
  console.log('\n[F] cloud 回读确认已生效 ⇒ 不再发第二次');
  const db = mkdb();
  try {
    addDevice(db, 'd-cloud', { protocol: 'cloud', address: 'tuya:dev-1' });
    eventBus.setEventStore(new EventStore(db));
    const ddb = db as unknown as DeviceDb;
    const ft = fakeTransport([{ ok: false, result: '请求失败：ETIMEDOUT' }, { ok: true, result: '不该被发出去' }]);
    const rbCalls: string[] = [];
    const out = await runDeviceControl(ddb, {
      deviceId: 'd-cloud', action: 'turn_on',
      readback: async (dev) => { rbCalls.push(dev.id); return { ok: true, state: { state: 'on' } }; },
    }, ft.transport);
    const o = out as { ok: boolean; retried?: boolean; attempts?: number; result: string };
    eq(ft.calls, 1, 'F-1 ★回读已生效 ⇒ 假传动计数 = 1（不再发第二次）');
    eq(rbCalls.length, 1, 'F-2 回读恰问 1 次');
    eq(o.ok, true, 'F-3 回读确认已达成 ⇒ ok:true');
    eq(o.retried, false, 'F-4 没有重发 ⇒ retried:false');
    eq(o.attempts, 1, 'F-5 attempts=1');
    ok(o.result.includes('回读确认设备已处于目标状态'), 'F-6 result 如实写「下发未收到确认；回读确认已生效」', o.result);
    eq(num(db, "SELECT COUNT(*) c FROM wa_event_log WHERE event_type='device.control_failed'"), 0, 'F-7 已生效 ⇒ 不发失败事件');
    const live = deviceLiveStateOf(getDevice(ddb, 'd-cloud')!.status);
    eq((live?.attributes as Record<string, unknown> | undefined)?.state, 'on', 'F-8 回读状态写进 live（同一份规范化）');
    eq(auditRows(db, 'd-cloud').map((r) => r.attempt), [1], 'F-9 审计只 1 行（没有第二次尝试）');
  } finally {
    eventBus.setEventStore(null as unknown as EventStore);
    try { db.close(); } catch { /* ignore */ }
  }
}

// ─────────────────────────────────────────────────────────────
async function sectionG(): Promise<void> {
  console.log('\n[G] miio 回读未生效 ⇒ 照常重试；mqtt 不回读（不猜）');
  const db = mkdb();
  try {
    addDevice(db, 'd-miio', { protocol: 'miio', address: '192.168.1.9' });
    addDevice(db, 'd-mqtt', { protocol: 'mqtt', address: '192.168.1.10' });
    eventBus.setEventStore(new EventStore(db));
    const ddb = db as unknown as DeviceDb;

    // miio：回读说还是 off ⇒ 未生效 ⇒ 重试一次（次成）
    const ft1 = fakeTransport([{ ok: false, result: '请求失败：超时' }, { ok: true, result: 'udp ok' }]);
    const out1 = await runDeviceControl(ddb, {
      deviceId: 'd-miio', action: 'turn_on',
      readback: async () => ({ ok: true, state: { state: 'off' } }),
    }, ft1.transport);
    eq(ft1.calls, 2, 'G-1 回读未生效 ⇒ 照常重试（假传动计数 = 2）');
    eq((out1 as { ok: boolean }).ok, true, 'G-2 重试次成 ⇒ ok:true');
    eq((out1 as { retried?: boolean }).retried, true, 'G-3 retried:true');

    // mqtt：无直查入口 ⇒ 不回读（注入的 reader 不该被问）
    let rbCalled = 0;
    const ft2 = fakeTransport([{ ok: false, result: '请求失败：超时' }, { ok: true, result: 'published' }]);
    const out2 = await runDeviceControl(ddb, {
      deviceId: 'd-mqtt', action: 'turn_on',
      readback: async () => { rbCalled += 1; return { ok: true, state: { state: 'on' } }; },
    }, ft2.transport);
    eq(rbCalled, 0, 'G-4 mqtt 不做回读（无直查，不猜）');
    eq(ft2.calls, 2, 'G-5 mqtt 临时失败照常有界重试 1 次');
    eq((out2 as { ok: boolean }).ok, true, 'G-6 mqtt 重试后成功');
  } finally {
    eventBus.setEventStore(null as unknown as EventStore);
    try { db.close(); } catch { /* ignore */ }
  }
}

// ─────────────────────────────────────────────────────────────
async function sectionH(): Promise<void> {
  console.log('\n[H] 自动化规则同源：失败账 detail 带 attempt 与 next，不抛');
  const db = mkdb();
  try {
    addDevice(db, 'd-rule', { protocol: 'mqtt', address: '192.168.1.12' });
    const now = new Date('2026-12-17T12:00:00');
    const c = createRule(db as never, {
      name: '每天开灯',
      trigger: { type: 'time', at: '12:00', days: [] },
      action: { type: 'device', deviceId: 'd-rule', action: 'turn_on' },
      cooldownSec: 30,
    });
    if (!c.ok) throw new Error(c.message);
    const view = controlFailureView(classifyControlFailure({ ok: false, result: '请求失败：超时' }), { ok: false, result: '请求失败：超时' });
    const runs = await runTimeRules(db as never, async () => ({
      ok: false, result: '请求失败：超时', reason: view.reason, next: view.next, attempts: 2, retried: true,
    }), { now });
    const r = runs.find((x) => x.ruleId === c.rule.id);
    eq(r?.result, 'error', 'H-1 规则失败记 error，不抛');
    eq(r?.next, view.next, 'H-2 运行结果带 next（唯一话术）');
    const rows = listRuleRuns(db as never, c.rule.id, 5);
    const detail = rows[0]?.detail as Record<string, unknown> | undefined;
    eq(detail?.attempt, 2, 'H-3 ★失败账 detail.attempt = 2（第几次尝试）');
    eq(detail?.next, view.next, 'H-4 ★失败账 detail.next = 唯一话术真源的下一步');
    eq(detail?.reason, view.reason, 'H-5 失败账 detail.reason 同源');
    // 抛错支：不冒泡，detail 也带 attempt/next（留空如实）。次日同一时刻再触发（同分钟只跑一次 + 冷却 30s 都已过）
    const threw = await runTimeRules(db as never, async () => { throw new Error('boom'); }, { now: new Date(now.getTime() + 24 * 3600_000) });
    eq(threw.find((x) => x.ruleId === c.rule.id)?.result, 'error', 'H-6 抛错记 error 不冒泡');
    const rows2 = listRuleRuns(db as never, c.rule.id, 5);
    ok((rows2[0]?.detail as Record<string, unknown> | undefined)?.attempt === 1, 'H-7 抛错支 detail.attempt=1（如实）');
  } finally {
    try { db.close(); } catch { /* ignore */ }
  }
}

// ─────────────────────────────────────────────────────────────
async function sectionE(): Promise<void> {
  console.log('\n[E] 重试耗尽：一次事件 + 每次尝试各一行审计 + 同设备 5 分钟冷却');
  const db = mkdb();
  try {
    addDevice(db, 'd-exhaust', { name: '客厅空调' });
    eventBus.setEventStore(new EventStore(db));
    const ddb = db as unknown as DeviceDb;
    let clock = Date.parse('2026-12-17T12:00:00Z');
    const T0 = clock;
    subscribeDeviceNotifications({ db, eventBus, now: () => clock });
    const timeout = { ok: false, result: '请求失败：The operation was aborted due to timeout' };
    const title = '设备控制失败：客厅空调';
    const notifCount = (): number => num(db, "SELECT COUNT(*) c FROM wa_notifications WHERE type='device.control_failed' AND title = ?", title);
    const evCount = (): number => num(db, "SELECT COUNT(*) c FROM wa_event_log WHERE event_type='device.control_failed'");

    // 第 1 次：临时失败、重试后仍失败
    const ft1 = fakeTransport([timeout, timeout]);
    const out = await runDeviceControl(ddb, { deviceId: 'd-exhaust', action: 'turn_on' }, ft1.transport);
    await flush();
    const o = out as { ok: boolean; retried?: boolean; reason?: string; next?: string; attempts?: number; failure_kind?: string };
    eq(ft1.calls, 2, 'E-1 重试耗尽：假传动计数 = 2（首试 + 重试 1 次）');
    eq(o.ok, false, 'E-2 重试耗尽仍失败 ⇒ ok:false');
    eq(o.retried, true, 'E-3 retried:true（确实重试过）');
    eq(o.attempts, 2, 'E-4 attempts=2');
    eq(auditRows(db, 'd-exhaust').map((r) => r.attempt), [1, 2], 'E-5 ★每次尝试各一行审计（含 attempt）');
    eq(auditRows(db, 'd-exhaust').map((r) => r.result), ['error', 'error'], 'E-6 两次尝试都如实记 error');
    eq(auditRows(db, 'd-exhaust').length, 2, 'E-7 审计行数 = 尝试次数');

    // 事件溯源（wa_device_actions 行 + 事件条目双落）
    eq(evCount(), 1, 'E-8 ★恰好一条 device.control_failed 事件');
    const ev = db.prepare("SELECT aggregate_type, aggregate_id, payload FROM wa_event_log WHERE event_type='device.control_failed' LIMIT 1").get() as { aggregate_type: string; aggregate_id: string; payload: string };
    eq(ev.aggregate_type, 'device', 'E-9 事件聚合类型 device');
    eq(ev.aggregate_id, 'd-exhaust', 'E-10 事件聚合根 = deviceId');
    const payload = JSON.parse(ev.payload) as Record<string, unknown>;
    eq(payload.attempts, 2, 'E-11 事件带 attempts=2');
    eq(payload.reason, o.reason, 'E-12 事件 reason 与回执同句（唯一话术真源）');
    eq(payload.next, o.next, 'E-13 事件 next 与回执同句');
    eq(payload.failure_kind, 'transient', 'E-14 事件带 failure_kind=transient');

    // 通知：一条（5 分钟内冷却）
    eq(notifCount(), 1, 'E-15 失败落入一条通知（wa_notifications）');
    const nrow = db.prepare("SELECT body FROM wa_notifications WHERE type='device.control_failed' AND title = ? LIMIT 1").get(title) as { body?: string } | undefined;
    ok((nrow?.body ?? '').includes('下一步：') && (nrow?.body ?? '').includes(o.reason ?? ''), 'E-16 通知正文带 reason + 下一步', String(nrow?.body ?? '').slice(0, 120));

    // 第 2 次：1 分钟后同一设备再失败 ⇒ 不重复通知（事件仍照实一条）
    clock = T0 + 60_000;
    const ft2 = fakeTransport([timeout, timeout]);
    await runDeviceControl(ddb, { deviceId: 'd-exhaust', action: 'turn_on' }, ft2.transport);
    await flush();
    eq(ft2.calls, 2, 'E-17 第二次失败照样走完有界重试（计数=2）');
    eq(notifCount(), 1, 'E-18 ★5 分钟内同一设备再失败 ⇒ 不重复通知');
    eq(evCount(), 2, 'E-19 事件照实每条失败一条（事实不吞）');

    // 第 3 次：冷却满 5 分钟后再失败 ⇒ 可再通知
    clock = T0 + DEVICE_CONTROL_FAILURE_NOTIFY_COOLDOWN_MS + 1;
    const ft3 = fakeTransport([timeout, timeout]);
    await runDeviceControl(ddb, { deviceId: 'd-exhaust', action: 'turn_on' }, ft3.transport);
    await flush();
    eq(notifCount(), 2, 'E-20 冷却满 5 分钟后可再通知一条');
    eq(evCount(), 3, 'E-21 第三次失败同样落事件');
  } finally {
    eventBus.setEventStore(null as unknown as EventStore);
    try { db.close(); } catch { /* ignore */ }
  }
}

// ─────────────────────────────────────────────────────────────
function filesUnder(dir: string): string[] {
  const out: string[] = [];
  for (const ent of fs.readdirSync(path.join(root, dir), { withFileTypes: true })) {
    const rel = `${dir}/${ent.name}`;
    if (ent.isDirectory()) {
      if (ent.name !== 'node_modules' && ent.name !== 'dist') out.push(...filesUnder(rel));
      continue;
    }
    if (/\.(ts|tsx)$/.test(ent.name)) out.push(rel);
  }
  return out;
}

function sectionI(): void {
  console.log('\n[I] 源码接线（唯一真源 / 事件与聚合同步 / 迁移列 / 通知订阅）');
  const read = (rel: string): string => fs.readFileSync(path.join(root, A, rel), 'utf-8');

  const EB = read('src/main/core/event-bus.ts');
  ok((EB.match(/'device\.control_failed'/g) ?? []).length >= 2, 'I-1 EventType 与 EVENT_AGGREGATE_MAP 两处同步注册 device.control_failed');
  ok(/EVENT_AGGREGATE_MAP[\s\S]*'device\.control_failed':\s*\{\s*aggregate_type:\s*'device',\s*idField:\s*'deviceId'\s*\}/.test(EB),
    'I-2 聚合映射 = { aggregate_type: device, idField: deviceId }');

  const DB = read('src/main/database.ts');
  ok(DB.includes('ALTER TABLE wa_device_actions ADD COLUMN attempt INTEGER NOT NULL DEFAULT 1'), 'I-3 database.ts 幂等迁移补 attempt 列');
  ok(DB.includes('attempt INTEGER NOT NULL DEFAULT 1,'), 'I-4 新库建表也带 attempt 列（fresh DB 同形）');

  const REG = read('src/main/core/device-registry.ts');
  ok(REG.includes('attempt?: number') && REG.includes('plan_id, attempt, created_at'), 'I-5 recordDeviceAction 接受 attempt 并落进 INSERT');
  ok(REG.includes('attempt: withAttempt') && REG.includes('attempt: number;'), 'I-6 审计读口投影带 attempt');

  const DEV = read('src/main/core/tools/device.ts');
  ok(DEV.includes('classifyControlFailure(') && DEV.includes('readbackConfirmsApplied(') && DEV.includes('controlFailureView('),
    'I-7 runDeviceControl 接入三件（归类 / 回读确认 / 唯一话术）');
  eq((DEV.match(/attempt \+= 1/g) ?? []).length, 1, 'I-8 只重试 1 次（device.ts 里 attempt 自增恰 1 处，不是循环）');
  eq((DEV.match(/recordDeviceAction\(ddb,/g) ?? []).length, 3, 'I-9 审计仍只走 recordDeviceAction 唯一入口（被拒 1 + 每次尝试各 1）');
  ok(DEV.includes('STATE_READBACK_PROTOCOLS.has(dev.protocol)'), 'I-10 回读只对 cloud/miio（既有 STATE_READBACK_PROTOCOLS 真源）');

  const NC = read('src/main/core/notification-core.ts');
  ok(NC.includes('export function subscribeDeviceNotifications(') && NC.includes("eventBus.on('device.control_failed'") && NC.includes('shouldNotifyControlFailure('),
    'I-11 notification-core 增设备通知订阅（按设备冷却判据）');
  const NS = read('src/main/core/notification-service.ts');
  ok(NS.includes('subscribeDeviceNotifications({ db, eventBus })') && NS.includes('subscribeDeviceNotifications,'),
    'I-12 notification-service 装配处订阅设备通知（与任务通知同一份核）');

  const DR = read('src/main/core/device-retry.ts');
  ok(!/from\s+'electron'/.test(DR) && !/from\s+'node:/.test(DR) && !/better-sqlite3/.test(DR),
    'I-13 device-retry.ts 零 IO 零 electron（纯函数，rr 可直跑）');
  ok(DR.includes('export const CONTROL_RETRY_MAX = 1') && DR.includes('export const CONTROL_RETRY_BACKOFF_MS = 300'),
    'I-14 有界重试常量（1 次 / 300ms）在唯一真源');
  ok(DR.includes('export const DEVICE_CONTROL_FAILURE_NOTIFY_COOLDOWN_MS = 5 * 60_000'), 'I-15 5 分钟冷却常量在唯一真源');

  // 唯一话术真源：`controlFailureView(` 只在定义处 + 唯一编排调用处出现
  const callers = filesUnder(`${A}/src/main`)
    .filter((f) => fs.readFileSync(path.join(root, f), 'utf-8').includes('controlFailureView('))
    .sort();
  eq(callers, [
    'apps/worker-ant-desktop/src/main/core/device-retry.ts',
    'apps/worker-ant-desktop/src/main/core/tools/device.ts',
  ], 'I-16 ★控制失败话术只有一个真源（定义 + 唯一编排）');

  // 不改写 device-diagnostics.ts（其职责是 live 摘要 / 发现错误聚合 / 探活）
  const DD = read('src/main/core/device-diagnostics.ts');
  ok(!DD.includes('controlFailureView') && !DD.includes('classifyControlFailure'),
    'I-17 device-diagnostics.ts 未被塞进控制失败话术（职责不混）');

  // 面板上屏：失败带「下一步」，重试过如实说
  const PAGE = read('renderer/src/pages/DevicesPage.tsx');
  ok(PAGE.includes('out.next ?') && PAGE.includes('下一步：') && PAGE.includes('out.retried ?'),
    'I-18 设备面板：失败把 next 上屏、重试过如实说（不自造第二份文案）');
}

// ─────────────────────────────────────────────────────────────
async function main(): Promise<void> {
  sectionA();
  await sectionB();
  await sectionC();
  await sectionD();
  await sectionF();
  await sectionG();
  await sectionH();
  await sectionE();
  sectionI();
  console.log(`\n[rr_zx_20261217_4_s3] ${pass} passed, ${fail} failed`);
  if (fail > 0) process.exit(1);
}

void main().catch((e) => {
  console.error('rr 自身异常', e);
  process.exit(1);
});
