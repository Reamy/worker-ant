/**
 * zx_20261223_1 S1 受控回归 —— 等待可见与轻提醒（core + renderer）。
 *
 * 覆盖：
 *   A `awaitingWaitingText` 定点：8 分钟 / 3 小时 12 分 / 整 5 小时 / now<askedAt ⇒ 不足 1 分钟 / 非法 ⇒ ''；
 *     阈值常量（30 分钟首档 / 4 小时二档）与旧 `AWAIT_REMIND_AFTER_MS` 同值同源；
 *   B `awaitRemindTierOf`：31 分钟 ⇒ 1、10 分钟 ⇒ 0、4.1 小时 ⇒ 2、到档才升档不回退、非法 askedAt 不提醒；
 *   C `noticeStaleAwaitingInput` 缺省两档：31 分钟写 1 条 ⇒ 同 asked_at 再跑 0 条 ⇒ 4.1 小时升 2 档再写 1 条 ⇒
 *     第三轮 0 条；10 分钟 0 条；换新 asked_at 重新计档；非法 askedAt 不提醒；首档文案不含状态词；二档沿用既有文案原文；
 *   D 开关 `engine.await_remind_early=false` ⇒ 30 分钟档零提醒、4 小时档仍提醒（与现状一致）；
 *     键在 BOOL_SETTING_KEYS 且设置页高级区有中文名（缺省开，不在 ADVANCED_DEFAULT_OFF_KEYS）；
 *   E 兼容：入参带 `afterMs` ⇒ 只按旧语义走（31 分钟不提醒；4.1 小时提醒；幂等键仍 `await_expired_notified`，不写两档键）；
 *   F 静态接线：DetailAction 等待区块引 `awaitingWaitingText`（同一行、不新增 <section、不新增背景色 class、60 秒刷新走共用秒针）；
 *     `task-badges.awaitingAgeOf` 引 `awaitingWaitingText` 且不再手写第二套「已等 ${…}」；列表读数不回归；
 *   Z build pins。
 *
 * 纪律：固定 nowMs 注入（不碰墙钟）；只用内存 SQLite；零网络 / 零 electron。
 */
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { checkBuildPins } from './lib/rr-pins.js';
import { AWAIT_REMIND_FIRST_MS, AWAIT_REMIND_SECOND_MS, awaitRemindTierOf, awaitingWaitingText } from '../apps/worker-ant-desktop/src/main/core/awaiting-clock.js';
import { AWAIT_REMIND_AFTER_MS, noticeStaleAwaitingInput } from '../apps/worker-ant-desktop/src/main/core/self-healing-monitor.js';
import { BOOL_SETTING_KEYS } from '../apps/worker-ant-desktop/src/main/core/settings-bool.js';
import { awaitingAgeOf } from '../apps/worker-ant-desktop/renderer/src/lib/task-badges.js';

let pass = 0;
let fail = 0;
function ok(cond: boolean, label: string, detail?: string): void {
  if (cond) { pass++; console.log(`  ok ${label}${detail ? ` — ${detail}` : ''}`); }
  else { fail++; console.error(`  FAIL ${label}${detail ? ` — ${detail}` : ''}`); }
}
function eq(actual: unknown, expect: unknown, label: string): void {
  const a = JSON.stringify(actual); const e = JSON.stringify(expect);
  ok(a === e, label, `${a} vs ${e}`);
}

const root = path.join(__dirname, '..');
const RENDERER = path.join(root, 'apps/worker-ant-desktop/renderer/src');
const NOW = Date.parse('2026-12-23T12:00:00.000Z');
const iso = (ms: number): string => new Date(ms).toISOString();

/** 最小表集（与真库同名列，够判即可）。`withSettings` 才建 wa_settings（缺表 ⇒ 开关按缺省开，正好当正例）。 */
function makeDb(withSettings = false): DatabaseSync {
  const db = new DatabaseSync(':memory:');
  db.exec(`
    CREATE TABLE wa_tasks (id TEXT PRIMARY KEY, project_id TEXT, title TEXT, status TEXT DEFAULT 'paused', context_json TEXT DEFAULT '{}');
    CREATE TABLE wa_notifications (id TEXT PRIMARY KEY, type TEXT, task_id TEXT, project_id TEXT, title TEXT, body TEXT, created_at TEXT);
  `);
  if (withSettings) db.exec('CREATE TABLE wa_settings (key TEXT PRIMARY KEY, value TEXT)');
  return db;
}

const ctxOf = (askedAt: string): string => JSON.stringify({
  pause_reason: 'awaiting_input',
  awaiting_input: { question: '请指定产出路径', asked_at: askedAt },
});
function addTask(db: DatabaseSync, id: string, askedAt: string, title = '等我的'): void {
  db.prepare("INSERT INTO wa_tasks (id, project_id, title, status, context_json) VALUES (?, 'p', ?, 'paused', ?)").run(id, title, ctxOf(askedAt));
}
const nCount = (db: DatabaseSync): number => Number((db.prepare('SELECT COUNT(*) c FROM wa_notifications').get() as { c: number }).c);
const nTitle = (db: DatabaseSync, idx = 0): string =>
  String((db.prepare('SELECT title FROM wa_notifications ORDER BY rowid LIMIT 1 OFFSET ?').get(idx) as { title: string } | undefined)?.title ?? '');
const nBody = (db: DatabaseSync, idx = 0): string =>
  String((db.prepare('SELECT body FROM wa_notifications ORDER BY rowid LIMIT 1 OFFSET ?').get(idx) as { body: string } | undefined)?.body ?? '');
const ctxAfter = (db: DatabaseSync, id: string): Record<string, unknown> =>
  JSON.parse(String((db.prepare('SELECT context_json FROM wa_tasks WHERE id = ?').get(id) as { context_json: string }).context_json ?? '{}')) as Record<string, unknown>;

function sectionA(): void {
  console.log('\n【A】awaitingWaitingText 定点 + 阈值常量');
  eq(awaitingWaitingText('2026-12-23T09:00:00Z', Date.parse('2026-12-23T09:08:00Z')), '已等 8 分钟', 'A-1 8 分钟 ⇒ 已等 8 分钟');
  eq(awaitingWaitingText('2026-12-23T09:00:00Z', Date.parse('2026-12-23T12:12:00Z')), '已等 3 小时 12 分', 'A-2 跨小时 ⇒ 已等 3 小时 12 分');
  eq(awaitingWaitingText('2026-12-23T09:00:00Z', Date.parse('2026-12-23T14:00:00Z')), '已等 5 小时', 'A-3 整小时不带「0 分」⇒ 已等 5 小时');
  eq(awaitingWaitingText('2026-12-23T09:00:00Z', Date.parse('2026-12-23T08:59:00Z')), '已等不足 1 分钟', 'A-4 now < askedAt ⇒ 已等不足 1 分钟');
  eq(awaitingWaitingText('2026-12-23T09:00:00Z', Date.parse('2026-12-23T09:00:30Z')), '已等不足 1 分钟', 'A-5 不足 1 分钟 ⇒ 已等不足 1 分钟');
  eq(awaitingWaitingText('not-a-date', NOW), '', 'A-6 askedAt 非法 ⇒ 空串（界面不渲染）');
  eq(awaitingWaitingText('', NOW), '', 'A-7 askedAt 空 ⇒ 空串');
  eq(awaitingWaitingText('2026-12-23T09:00:00Z', Date.parse('2026-12-25T10:00:00Z')), '已等 2 天', 'A-8 ≥48 小时沿用旧列表口径（天）');
  eq(AWAIT_REMIND_FIRST_MS, 30 * 60_000, 'A-9 首档阈值 = 30 分钟');
  eq(AWAIT_REMIND_SECOND_MS, 4 * 60 * 60_000, 'A-10 二档阈值 = 4 小时');
  eq(AWAIT_REMIND_AFTER_MS, AWAIT_REMIND_SECOND_MS, 'A-11 旧常量 AWAIT_REMIND_AFTER_MS 与二档同值同源');
}

function sectionB(): void {
  console.log('\n【B】awaitRemindTierOf 判档（到档才升档、不回退）');
  const asked31 = iso(NOW - 31 * 60_000);
  eq(awaitRemindTierOf({ askedAt: asked31, nowMs: NOW, notifiedTier: 0 }), 1, 'B-1 31 分钟 ⇒ 1 档');
  eq(awaitRemindTierOf({ askedAt: iso(NOW - 10 * 60_000), nowMs: NOW, notifiedTier: 0 }), 0, 'B-2 10 分钟 ⇒ 0 档');
  eq(awaitRemindTierOf({ askedAt: iso(NOW - Math.round(4.1 * 3_600_000)), nowMs: NOW, notifiedTier: 0 }), 2, 'B-3 4.1 小时 ⇒ 2 档');
  eq(awaitRemindTierOf({ askedAt: asked31, nowMs: NOW, notifiedTier: 1 }), 1, 'B-4 已提醒 1 档、未到 4 小时 ⇒ 仍 1（不重复升档）');
  eq(awaitRemindTierOf({ askedAt: asked31, nowMs: NOW, notifiedTier: 2 }), 2, 'B-5 已提醒 2 档 ⇒ 保持 2（不回退）');
  eq(awaitRemindTierOf({ askedAt: iso(NOW - Math.round(4.1 * 3_600_000)), nowMs: NOW, notifiedTier: 1 }), 2, 'B-6 已提醒 1 档 + 到 4 小时 ⇒ 升 2');
  eq(awaitRemindTierOf({ askedAt: 'garbage', nowMs: NOW, notifiedTier: 0 }), 0, 'B-7 askedAt 非法 ⇒ 0 档（不提醒）');
  eq(awaitRemindTierOf({ askedAt: asked31, nowMs: NOW }), 1, 'B-8 notifiedTier 缺省 ⇒ 按 0 计');
}

function sectionC(): void {
  console.log('\n【C】两档提醒（缺省）：30 分钟首档 ⇒ 4 小时二档 ⇒ 到顶不再写');
  const db = makeDb();
  const askedAt = iso(NOW - 31 * 60_000);
  addTask(db, 't1', askedAt);

  const r1 = noticeStaleAwaitingInput(db as never, { now: NOW });
  eq(r1.notified, ['t1'], 'C-1 31 分钟 ⇒ 首档写 1 条通知');
  eq(nCount(db), 1, 'C-2 通知表确实落 1 行');
  eq(nTitle(db, 0), '有一条在等你，已等 31 分钟', 'C-3 首档标题：有一条在等你，已等 N 分钟');
  const firstBody = nBody(db, 0);
  ok(firstBody.includes('请指定产出路径'), 'C-4 首档正文带问题原文', firstBody);
  ok(!/已完成|失败|已暂停/.test(nTitle(db, 0) + firstBody), 'C-5 首档通知不含状态词（已完成/失败/已暂停）', nTitle(db, 0) + ' | ' + firstBody);
  const c1 = ctxAfter(db, 't1');
  eq([c1.await_remind_tier, c1.await_remind_asked_at], [1, askedAt], 'C-6 幂等键落盘：tier=1 + asked_at=本次 asked_at');
  eq(noticeStaleAwaitingInput(db as never, { now: NOW }).notified, [], 'C-7 同 asked_at 再跑不再写');
  eq(nCount(db), 1, 'C-8 重复扫描不叠通知');

  // 4.1 小时 ⇒ 升 2 档
  const now2 = Date.parse(askedAt) + Math.round(4.1 * 3_600_000);
  eq(awaitRemindTierOf({ askedAt, nowMs: now2, notifiedTier: 1 }), 2, 'C-9 4.1 小时 ⇒ 升 2 档');
  eq(noticeStaleAwaitingInput(db as never, { now: now2 }).notified, ['t1'], 'C-10 4.1 小时 ⇒ 二档再写 1 条');
  eq(nCount(db), 2, 'C-11 通知共 2 行');
  eq(nTitle(db, 1), '有一个问题等了你 4 小时', 'C-12 二档沿用既有文案原文（标题）');
  eq(nBody(db, 1), '任务「等我的」仍停在等待回复，未自动处理。问题：请指定产出路径', 'C-13 二档沿用既有文案原文（正文）');
  const c2 = ctxAfter(db, 't1');
  eq([c2.await_remind_tier, c2.await_remind_asked_at], [2, askedAt], 'C-14 幂等键升到 tier=2');
  eq(noticeStaleAwaitingInput(db as never, { now: now2 }).notified, [], 'C-15 第三轮 0 条');
  eq(nCount(db), 2, 'C-16 第三次扫描不叠通知');
  eq(noticeStaleAwaitingInput(db as never, { now: now2 + 3_600_000 }).notified, [], 'C-17 同 asked_at 再晚一小时仍 0 条（每笔等待最多 2 次）');

  // 换新 asked_at ⇒ 重新计档
  const askedNew = iso(now2 - 31 * 60_000);
  db.prepare("UPDATE wa_tasks SET context_json = json_set(context_json, '$.awaiting_input.asked_at', ?) WHERE id = 't1'").run(askedNew);
  eq(noticeStaleAwaitingInput(db as never, { now: now2 }).notified, ['t1'], 'C-18 换新 asked_at ⇒ 重新计档（首档再提醒 1 条）');
  eq(nCount(db), 3, 'C-19 通知共 3 行');
  eq(nTitle(db, 2), '有一条在等你，已等 31 分钟', 'C-20 新一笔等待从首档重新开始');
  eq(noticeStaleAwaitingInput(db as never, { now: now2 }).notified, [], 'C-21 新 asked_at 同刻再跑不再写');

  // 反例：10 分钟
  const db10 = makeDb();
  addTask(db10, 't10', iso(NOW - 10 * 60_000));
  eq(noticeStaleAwaitingInput(db10 as never, { now: NOW }).notified, [], 'C-22 距今 10 分钟 ⇒ 0 条');
  eq(nCount(db10), 0, 'C-23 距今 10 分钟 ⇒ 通知 0 行');

  // 边界：askedAt 非法
  const dbBad = makeDb();
  addTask(dbBad, 'tbad', 'not-a-date');
  eq(noticeStaleAwaitingInput(dbBad as never, { now: NOW }).notified, [], 'C-24 askedAt 非法 ⇒ 不提醒');
  eq(nCount(dbBad), 0, 'C-25 askedAt 非法 ⇒ 通知 0 行');
  eq(awaitingWaitingText('not-a-date', NOW), '', 'C-26 askedAt 非法 ⇒ awaitingWaitingText 空串（不渲染）');
}

function sectionD(): void {
  console.log('\n【D】开关 engine.await_remind_early=false ⇒ 只有 4 小时档');
  const dbOff = makeDb(true);
  dbOff.prepare("INSERT INTO wa_settings (key, value) VALUES ('engine.await_remind_early', 'false')").run();
  const asked = iso(NOW - 31 * 60_000);
  addTask(dbOff, 's1', asked);

  eq(noticeStaleAwaitingInput(dbOff as never, { now: NOW }).notified, [], 'D-1 开关关 ⇒ 30 分钟档零提醒');
  eq(nCount(dbOff), 0, 'D-2 开关关 ⇒ 通知 0 行');
  const now2 = Date.parse(asked) + Math.round(4.1 * 3_600_000);
  eq(noticeStaleAwaitingInput(dbOff as never, { now: now2 }).notified, ['s1'], 'D-3 开关关 ⇒ 4 小时档仍提醒（与现状一致）');
  eq(nCount(dbOff), 1, 'D-4 开关关 ⇒ 通知 1 行');
  eq(nTitle(dbOff, 0), '有一个问题等了你 4 小时', 'D-5 开关关 ⇒ 沿用旧文案原文');
  const c = ctxAfter(dbOff, 's1');
  eq(c.await_expired_notified, asked, 'D-6 开关关 ⇒ 幂等键落旧键 await_expired_notified');
  eq(noticeStaleAwaitingInput(dbOff as never, { now: now2 }).notified, [], 'D-7 开关关 ⇒ 同 asked_at 幂等');
  eq(nCount(dbOff), 1, 'D-8 开关关 ⇒ 重复扫描不叠通知');

  ok(BOOL_SETTING_KEYS.includes('engine.await_remind_early'), 'D-9 engine.await_remind_early 在 BOOL_SETTING_KEYS 白名单');
  const optsSrc = fs.readFileSync(path.join(RENDERER, 'lib/settings-options.ts'), 'utf-8');
  ok(optsSrc.includes("'engine.await_remind_early':"), 'D-10 设置页高级区中文名表含该键（用户可见文案同源）');
  const defaultOffBlock = optsSrc.slice(optsSrc.indexOf('ADVANCED_DEFAULT_OFF_KEYS'), optsSrc.indexOf('ADVANCED_GROUPS'));
  ok(!defaultOffBlock.includes('await_remind_early'), 'D-11 该键缺省开（不在 ADVANCED_DEFAULT_OFF_KEYS）');
}

function sectionE(): void {
  console.log('\n【E】兼容：入参带 afterMs ⇒ 只按旧语义走');
  const dbOld = makeDb();
  const asked = iso(NOW - 31 * 60_000);
  addTask(dbOld, 'o1', asked);
  eq(noticeStaleAwaitingInput(dbOld as never, { now: NOW, afterMs: 4 * 3_600_000 }).notified, [], 'E-1 带 afterMs ⇒ 31 分钟不提醒（不走首档）');
  eq(nCount(dbOld), 0, 'E-2 带 afterMs ⇒ 通知 0 行');
  const now2 = Date.parse(asked) + Math.round(4.1 * 3_600_000);
  eq(noticeStaleAwaitingInput(dbOld as never, { now: now2, afterMs: AWAIT_REMIND_AFTER_MS }).notified, ['o1'], 'E-3 带 afterMs + 4.1 小时 ⇒ 旧语义提醒 1 条');
  eq(nCount(dbOld), 1, 'E-4 通知 1 行');
  eq(nTitle(dbOld, 0), '有一个问题等了你 4 小时', 'E-5 旧语义文案原文不变');
  const c = ctxAfter(dbOld, 'o1');
  eq(c.await_expired_notified, asked, 'E-6 幂等键仍用 await_expired_notified');
  ok(!Object.prototype.hasOwnProperty.call(c, 'await_remind_tier'), 'E-7 带 afterMs 不写两档幂等键');
  eq(noticeStaleAwaitingInput(dbOld as never, { now: now2, afterMs: AWAIT_REMIND_AFTER_MS }).notified, [], 'E-8 旧语义幂等（同 asked_at 不再写）');
  eq(nCount(dbOld), 1, 'E-9 旧语义重复扫描不叠通知');
}

function sectionF(): void {
  console.log('\n【F】静态接线 + 列表读数不回归');
  const det = fs.readFileSync(path.join(RENDERER, 'pages/task-detail/DetailAction.tsx'), 'utf-8');
  ok(det.includes("from '../../../../src/main/core/awaiting-clock.js'") && det.includes('awaitingWaitingText('),
    'F-1 DetailAction 引 awaitingWaitingText（唯一格式化真源）');
  ok(det.includes('data-await-waiting-age'), 'F-2 等待区块追加已等时长（同一行 span）');
  ok(!/<section\b/.test(det), 'F-3 等待区块不新增 <section（DetailAction 内 0 处）');
  const spanM = /<span className="([^"]*)" data-await-waiting-age>/.exec(det);
  ok(!!spanM && /\btext-mini\b/.test(spanM[1]!) && !/\bbg-/.test(spanM[1]!),
    'F-4 该 span 用 text-mini 且不新增背景色 class', spanM?.[1]);
  const waitLine = det.split('\n').find((l) => l.includes('等待你的回复')) ?? '';
  ok(waitLine.includes('data-await-waiting-age'), 'F-5 「等待你的回复」同一行上追加已等时长');
  ok(det.includes('useNowTick(60_000'), 'F-6 60 秒刷新走共用秒针 useNowTick');
  ok(!/setInterval\s*\(/.test(det), 'F-7 反证：DetailAction 不新增 setInterval');
  ok(det.includes('awaiting_input?.asked_at'), 'F-8 asked_at 取自 context_json.awaiting_input.asked_at（与 task-badges 同源）');

  const badges = fs.readFileSync(path.join(RENDERER, 'lib/task-badges.ts'), 'utf-8');
  ok(badges.includes("from '../../../src/main/core/awaiting-clock.js'") && badges.includes('awaitingWaitingText('),
    'F-9 awaitingAgeOf 引 awaitingWaitingText');
  ok(!/已等 \$\{/.test(badges), 'F-10 task-badges 不再手写第二套「已等 ${…}」格式');
  ok(badges.includes('awaitingWaitingText(askedAt, now)'), 'F-11 awaitingAgeOf 的返回值真来自真源');
  ok(badges.includes('mins < 10'), 'F-12 列表 <10 分钟不贴徽标的降噪策略仍留在本层');

  // 旧 rr D14–D16 同形：列表读数不回归
  const view = (status: string, digest: Record<string, unknown>): { status: string; context_digest: string } => ({ status, context_digest: JSON.stringify(digest) });
  const nowV = Date.parse('2026-11-27T12:43:31.492Z');
  eq(awaitingAgeOf(view('paused', { awaiting_input: { asked_at: '2026-11-27T07:43:31.492Z' } }), nowV), '已等 5 小时', 'F-13 列表 5 小时（旧 D14）');
  eq(awaitingAgeOf(view('paused', { awaiting_input: { asked_at: '2026-11-27T12:38:31.492Z' } }), nowV), null, 'F-14 列表 5 分钟不贴（旧 D15）');
  eq(awaitingAgeOf(view('paused', { awaiting_input: { asked_at: '2026-11-27T12:13:31.492Z' } }), nowV), '已等 30 分钟', 'F-15 列表 30 分钟（旧 D15b）');
  eq(awaitingAgeOf(view('executing', { awaiting_input: { asked_at: '2026-11-27T07:43:31.492Z' } }), nowV), null, 'F-16 非 paused 不贴（旧 D16）');
  eq(awaitingAgeOf(view('paused', { awaiting_input: { asked_at: 'bad' } }), nowV), null, 'F-17 asked_at 非法 ⇒ null');
}

function main(): void {
  sectionA();
  sectionB();
  sectionC();
  sectionD();
  sectionE();
  sectionF();
  console.log('\n【Z】build pins');
  checkBuildPins((cond, label, detail) => ok(cond, label, detail));
  console.log(`\n结果：${pass} 通过 / ${fail} 失败`);
  if (fail > 0) process.exit(1);
}

main();
