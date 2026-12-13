/**
 * zx_20261211_5 S6「同源」（维特根斯坦·意义即使用 / 管子·度量衡）：
 * **IM 与 GUI 的待办必须同一把尺**——受控回归（rr）。
 *
 * 病根（方案 §5 S6 现状锚点）：
 *   IM 侧答复（`允许设备 <码>` / `拒绝设备 <码>` / `回答 <码> <答案>`）与 GUI 侧批准
 *   （`devices:authorize` / `nodes:answer-question`）分属不同模块，若各算一套待办，
 *   就会出现「IM 答完了、桌面红点还在」或「桌面批过了、IM 还来提醒」——用户要逐端核对。
 *
 * 本脚本钉住两条跨端断言（真实现直跑，零 electron、零网络、内存 SQLite）：
 *   E-1 单真源结构：`core/nav-badges.ts` 的 inbox 计数**只**经 `buildApprovalInbox` 派生
 *       （`grep -c "buildApprovalInbox" nav-badges.ts` ≥ 1；且本文件不出现第二套待办计数 SQL）。
 *   E-2 IM 答复 → GUI 同源：模拟 IM 侧「允许设备 <码>」落库（`setDeviceAuthorized`，IM 路由的
 *       唯一写点）后，`buildApprovalInbox` 中该设备条目**消失**，且 `computeNavBadges().inbox`
 *       **恰好减一**（其余三段不变）。
 *   E-3 GUI 批准 → IM 不再提醒：模拟 GUI 侧批准（同一 `setDeviceAuthorized`）后，
 *       IM 授权提醒的判据 `shouldAskDeviceAuth` 对该设备返回 **false**（`device-auth-push`
 *       的 `onDiscovered` 因此不再入窗、不再发消息）。
 *   E-4 反向同源（GUI 侧待答问题）：模拟 GUI 侧回答（`node.request_answered` 落事件台账）后，
 *       `buildApprovalInbox().questions` 中该单**消失**，`computeNavBadges().inbox` 减一。
 *
 * 运行：`pnpm tsx scripts/rr_zx_20261211_5_s6.ts`（或 `node --import tsx ...`）。
 * 退出码：0 = 全绿；1 = 有断言失败（逐条打印）。
 */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
// zx_20261212_2 收尾：改用 `node:sqlite`——rr 在 Node 下跑，而共享 better-sqlite3 常被
//   桌面 dev 的 electron-rebuild 编成 Electron ABI（NODE_MODULE_VERSION 130 vs 127），
//   直接 import 会 dlopen 失败。`DatabaseSync` 的 exec/prepare/run/get/all 与既有用法同形。
import { DatabaseSync } from 'node:sqlite';
import { checkBuildPins } from './lib/rr-pins.js';

import { buildApprovalInbox } from '../apps/worker-ant-desktop/src/main/core/im/approval-inbox.js';
import { computeNavBadges } from '../apps/worker-ant-desktop/src/main/core/nav-badges.js';
import { shouldAskDeviceAuth } from '../apps/worker-ant-desktop/src/main/core/im/device-auth-push.js';
import { setDeviceAuthorized } from '../apps/worker-ant-desktop/src/main/core/device-registry.js';

type Db = DatabaseSync;
/** 生产函数按 better-sqlite3 的 Database 形参声明；`node:sqlite` 运行时同形，窄转一次即可。 */
const asDb = (db: Db): Parameters<typeof buildApprovalInbox>[0] => db as unknown as Parameters<typeof buildApprovalInbox>[0];

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = join(__dirname, '..');

let failures = 0;
let checks = 0;

/** 断言：cond 为真即通过；否则记一次失败并打印细节（不中断，跑完全部判据）。 */
function ok(cond: boolean, label: string, detail?: unknown): void {
  checks += 1;
  if (cond) {
    console.log(`  ok ${label}`);
  } else {
    failures += 1;
    console.log(`  FAIL ${label}`);
    if (detail !== undefined) console.log(`      实际：${typeof detail === 'string' ? detail : JSON.stringify(detail)}`);
  }
}

/** 建最小内存库：只建本脚本用到的三张表（列与 `database.ts` 建表语句同形）。 */
function makeDb(): Db {
  const db = new DatabaseSync(':memory:');
  db.exec(`CREATE TABLE wa_devices (
    id TEXT PRIMARY KEY,
    name TEXT DEFAULT '',
    alias TEXT DEFAULT '',
    room TEXT DEFAULT '',
    kind TEXT DEFAULT 'unknown',
    kind_class TEXT NOT NULL DEFAULT '',
    protocol TEXT NOT NULL,
    address TEXT NOT NULL,
    port INTEGER,
    capabilities_json TEXT DEFAULT '[]',
    controllable INTEGER DEFAULT 0,
    authorized INTEGER DEFAULT 0,
    status_json TEXT,
    desired_json TEXT,
    first_seen TEXT DEFAULT (datetime('now')),
    last_seen TEXT DEFAULT (datetime('now')),
    online INTEGER
  )`);
  db.exec(`CREATE UNIQUE INDEX idx_wa_devices_ident ON wa_devices(protocol, address)`);
  db.exec(`CREATE TABLE wa_external_terminals (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending',
    pair_code TEXT NOT NULL,
    key_prefix TEXT,
    secret_hash TEXT,
    capabilities_json TEXT NOT NULL DEFAULT '[]',
    last_remote_addr TEXT,
    last_seen_at TEXT,
    created_at TEXT DEFAULT (datetime('now')),
    approved_at TEXT,
    revoked_at TEXT,
    delivered_at TEXT,
    grant_expires_at TEXT,
    scope_json TEXT NOT NULL DEFAULT '{}',
    rate_json TEXT NOT NULL DEFAULT '{}',
    linkage_allowed INTEGER NOT NULL DEFAULT 1,
    kind TEXT DEFAULT 'other',
    channels_json TEXT DEFAULT '[]',
    owner_id TEXT DEFAULT 'local'
  )`);
  db.exec(`CREATE TABLE wa_event_log (
    id INTEGER PRIMARY KEY AUTOINCREMENT, event_id TEXT UNIQUE NOT NULL,
    event_type TEXT NOT NULL, aggregate_type TEXT NOT NULL, aggregate_id TEXT NOT NULL,
    aggregate_version INTEGER NOT NULL DEFAULT 1, payload TEXT NOT NULL DEFAULT '{}',
    metadata TEXT DEFAULT '{}', occurred_at TEXT NOT NULL,
    created_at TEXT DEFAULT (datetime('now'))
  )`);
  return db;
}

/** 插一台「可控、未授权、非高危」设备（＝IM 授权台该问的那一类）。 */
function insertControllableDevice(db: Db, id: string, name: string): void {
  db.prepare(
    `INSERT INTO wa_devices (id, name, alias, room, kind, kind_class, protocol, address, port,
       capabilities_json, controllable, authorized, status_json, desired_json, first_seen, last_seen, online)
     VALUES (?, ?, '', '', 'light', 'light', 'mdns', ?, NULL, '[]', 1, 0, NULL, NULL,
       datetime('now'), datetime('now'), NULL)`,
  ).run(id, name, `addr-${id}`);
}

/**
 * 插一条「本机派出、对端正等回答」的跨机问题（`pending` + `asked` + question 非空）。
 * zx_20261212_2 收尾：真源是 `aggregate_type='node_dispatch'` 的两条事件——
 *   dispatched（给出 category/targetNodeId）+ question（`question` 为**字符串**、`options` 数组），
 *   旧 fixture 写成 `node_request` + question 对象，故 `pendingQuestions` 恒 0。
 */
function insertPendingQuestion(db: Db, requestId: string, question: string): void {
  const base = { category: '跨机任务', targetNodeId: 'node-remote-1' };
  db.prepare(
    `INSERT INTO wa_event_log (event_id, event_type, aggregate_type, aggregate_id, aggregate_version, payload, metadata, occurred_at)
     VALUES (?, 'node.request_dispatched', 'node_dispatch', ?, 1, ?, '{}', datetime('now'))`,
  ).run(`evt-disp-${requestId}`, requestId, JSON.stringify({ ...base, requestPayload: { goal: question } }));
  db.prepare(
    `INSERT INTO wa_event_log (event_id, event_type, aggregate_type, aggregate_id, aggregate_version, payload, metadata, occurred_at)
     VALUES (?, 'node.request_question', 'node_dispatch', ?, 1, ?, '{}', datetime('now'))`,
  ).run(`evt-q-${requestId}`, requestId, JSON.stringify({ ...base, question, options: ['A', 'B'] }));
}

/** 模拟 GUI 侧回答：落一条 `node.request_answered`（与 GUI `nodes:answer-question` 同形）。 */
function answerQuestion(db: Db, requestId: string, answer: string): void {
  const payload = JSON.stringify({ requestId, answer });
  db.prepare(
    `INSERT INTO wa_event_log (event_id, event_type, aggregate_type, aggregate_id, aggregate_version, payload, metadata, occurred_at)
     VALUES (?, 'node.request_answered', 'node_dispatch', ?, 1, ?, '{}', datetime('now'))`,
  ).run(`evt-ans-${requestId}`, requestId, payload);
}

/** 读源码文本（结构判据用）。 */
function readSrc(rel: string): string {
  return readFileSync(join(ROOT, rel), 'utf8');
}

function main(): void {
  checkBuildPins(ok);
  console.log('zx_20261211_5 S6 IM 与 GUI 状态同源 · 受控回归\n');

  // ── E-1 单真源结构钉住 ────────────────────────────────────────────────
  console.log('E-1 单真源结构（徽标不自行扫表）');
  const navSrc = readSrc('apps/worker-ant-desktop/src/main/core/nav-badges.ts');
  const refCount = (navSrc.match(/buildApprovalInbox/g) ?? []).length;
  ok(refCount >= 1, 'nav-badges.ts 引用 buildApprovalInbox ≥ 1', `实际 ${refCount}`);
  ok(
    /import\s*\{[^}]*buildApprovalInbox[^}]*\}\s*from\s*'\.\/im\/approval-inbox\.js'/.test(navSrc),
    'nav-badges.ts 从 im/approval-inbox.js 导入 buildApprovalInbox',
  );
  // 徽标侧不得自建待办 SQL（不出现对 wa_devices / wa_external_terminals 的直接计数）。
  ok(
    !/FROM\s+wa_devices/i.test(navSrc) && !/FROM\s+wa_external_terminals/i.test(navSrc),
    'nav-badges.ts 不直接扫 wa_devices / wa_external_terminals（待办只经 buildApprovalInbox）',
  );

  // ── E-2 IM 答复 → GUI 同源（设备授权） ────────────────────────────────
  console.log('\nE-2 IM 答复「允许设备 <码>」→ inbox 条目消失 + inbox 计数减一');
  {
    const db = makeDb();
    insertControllableDevice(db, 'dev-aaaa1111', '客厅灯');
    insertControllableDevice(db, 'dev-bbbb2222', '书房灯');

    const before = buildApprovalInbox(asDb(db));
    const badgeBefore = computeNavBadges(asDb(db));
    ok(before.devices.length === 2, '答复前 inbox.devices 有 2 台待授权', before.devices.length);
    ok(badgeBefore.inbox === 2, '答复前 nav.inbox = 2', badgeBefore.inbox);

    // IM 侧「允许设备 dev-aaaa」的唯一写点：setDeviceAuthorized(id, true)。
    const target = before.devices.find((d) => d.id === 'dev-aaaa1111');
    ok(!!target, '待办中能找到目标设备 dev-aaaa1111');
    const updated = setDeviceAuthorized(asDb(db), 'dev-aaaa1111', true);
    ok(updated?.authorized === true, 'IM 答复后该设备 authorized=true', updated?.authorized);

    const after = buildApprovalInbox(asDb(db));
    const badgeAfter = computeNavBadges(asDb(db));
    ok(
      !after.devices.some((d) => d.id === 'dev-aaaa1111'),
      '答复后 buildApprovalInbox 中该设备条目消失',
      after.devices.map((d) => d.id),
    );
    ok(after.devices.length === 1, '答复后 inbox.devices 剩 1 台', after.devices.length);
    ok(badgeAfter.inbox === badgeBefore.inbox - 1, 'computeNavBadges().inbox 恰好减一', {
      before: badgeBefore.inbox,
      after: badgeAfter.inbox,
    });
    // 其余三段不受影响（同源不等于串味）。
    ok(
      after.terminals.length === before.terminals.length && after.questions.length === before.questions.length,
      '其余两段（terminals/questions）件数不变',
    );
    db.close();
  }

  // ── E-3 GUI 批准 → IM 不再提醒 ────────────────────────────────────────
  console.log('\nE-3 GUI 批准 → IM 不再产生该待办提醒');
  {
    const db = makeDb();
    insertControllableDevice(db, 'dev-cccc3333', '卧室灯');
    const dev = buildApprovalInbox(asDb(db)).devices[0];
    ok(!!dev, '待办中能找到待授权设备 dev-cccc3333');
    ok(shouldAskDeviceAuth(dev) === true, '批准前 IM 提醒判据 shouldAskDeviceAuth = true（会提醒）');

    // GUI 侧批准（devices:authorize 的唯一写点，与 IM 侧同一函数）。
    setDeviceAuthorized(asDb(db), 'dev-cccc3333', true);
    const afterDev = buildApprovalInbox(asDb(db)).devices.find((d) => d.id === 'dev-cccc3333');
    ok(afterDev === undefined, 'GUI 批准后该设备已不在待办（无待办可提醒）');
    // 即便拿批准后的行再问一次，判据也必须为 false —— IM 侧不会入窗、不会发消息。
    const row = db.prepare('SELECT controllable, authorized, kind FROM wa_devices WHERE id = ?').get('dev-cccc3333') as
      | { controllable: number; authorized: number; kind: string }
      | undefined;
    ok(!!row, '能读回批准后的设备行');
    ok(
      shouldAskDeviceAuth({ controllable: !!row!.controllable, authorized: !!row!.authorized, kind: row!.kind }) === false,
      'GUI 批准后 shouldAskDeviceAuth = false（IM 不再提醒）',
    );
    db.close();
  }

  // ── E-4 反向同源：GUI 回答 → 待答问题消失 + 计数减一 ──────────────────
  console.log('\nE-4 GUI 回答跨机问题 → inbox.questions 条目消失 + inbox 计数减一');
  {
    const db = makeDb();
    insertPendingQuestion(db, 'req-1111aaaa', '要部署到哪个环境？');
    insertPendingQuestion(db, 'req-2222bbbb', '是否继续下一步？');

    const before = buildApprovalInbox(asDb(db));
    const badgeBefore = computeNavBadges(asDb(db));
    ok(before.questions.length === 2, '回答前 inbox.questions 有 2 条待答', before.questions.length);
    ok(badgeBefore.inbox === 2, '回答前 nav.inbox = 2', badgeBefore.inbox);

    answerQuestion(db, 'req-1111aaaa', '生产环境');
    const after = buildApprovalInbox(asDb(db));
    const badgeAfter = computeNavBadges(asDb(db));
    ok(
      !after.questions.some((q) => q.requestId === 'req-1111aaaa'),
      'GUI 回答后该问题条目消失',
      after.questions.map((q) => q.requestId),
    );
    ok(after.questions.length === 1, '回答后 inbox.questions 剩 1 条', after.questions.length);
    ok(badgeAfter.inbox === badgeBefore.inbox - 1, 'computeNavBadges().inbox 恰好减一', {
      before: badgeBefore.inbox,
      after: badgeAfter.inbox,
    });
    db.close();
  }

  // ── 汇总 ──────────────────────────────────────────────────────────────
  console.log(`\n共 ${checks} 项判据，失败 ${failures} 项。`);
  if (failures > 0) {
    console.log('结果：FAIL');
    process.exit(1);
  }
  console.log('结果：PASS（IM 与 GUI 待办同源）');
}

main();
