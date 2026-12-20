/**
 * zx_20261220_5 S1 回归 —— IM 配额受阻不丢信、看得见。
 *
 * 覆盖：
 *   A 两把尺：blocked_quota 走 OUTBOX_QUOTA_WAIT_MIN（24h）；3h 仍 blocked_quota 且不发起 send；
 *     25h 才 dead 且 attempts=0、记因不变；普通 pending 超窗仍按 windowMinMinutes 判 dead；
 *   B 双路复活：reviveQuotaBlockedOutboxAll 只复活 blocked_quota（幂等/缺表不抛）；
 *     入站 reviveQuotaBlockedOutbox 仍只复活本人；
 *   C 静态接线：tray 新入口/文案/复位；index 共享一份 outboxStats 喂 dead 与 waiting、启动复活一次；
 *   D 常量出口：OUTBOX_QUOTA_WAIT_MIN=1440；outboxStats 六键不变。
 * 纪律：断言文案不含失败字形；零网络；内存库 + 可注入 now/send。
 */
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  enqueueImOutbox, retryImOutbox, reviveQuotaBlockedOutbox, reviveQuotaBlockedOutboxAll,
  outboxStats, OUTBOX_QUOTA_WAIT_MIN,
} from '../apps/worker-ant-desktop/src/main/core/im/im-outbox.js';
import { ImQuotaError } from '../apps/worker-ant-desktop/src/main/core/im/im-errors.js';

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
const read = (rel: string): string => fs.readFileSync(path.join(root, rel), 'utf-8');
const stripComments = (s: string): string => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');

const DDL = `
CREATE TABLE wa_im_outbox (
  id TEXT PRIMARY KEY, channel_id TEXT, external_user_id TEXT, task_id TEXT,
  kind TEXT DEFAULT 'notification', message TEXT DEFAULT '', attempts INTEGER DEFAULT 0,
  status TEXT DEFAULT 'pending', next_retry_at INTEGER, created_at TEXT DEFAULT (datetime('now')),
  last_error TEXT, last_attempt_at TEXT, media_path TEXT, media_kind TEXT
);
CREATE TABLE wa_im_conversations (
  id TEXT PRIMARY KEY, channel_id TEXT, external_user_id TEXT, message_json TEXT,
  direction TEXT, status TEXT, last_error TEXT, outbox_id TEXT, created_at TEXT DEFAULT (datetime('now'))
);
CREATE TABLE wa_im_channels (id TEXT PRIMARY KEY, channel_type TEXT, name TEXT, status TEXT);
`;
function mkdb(): DatabaseSync {
  const d = new DatabaseSync(':memory:');
  d.exec(DDL);
  return d;
}
const IM_USER = 'o9cq80x7XC8w9TolIfPuHbpTqaZA@im.wechat';
const IM_OTHER = 'o9cq80OTHER@im.wechat';
const ASK = '继续执行? [选项: 继续 / 放弃]';

function rowsOf(db: DatabaseSync): Array<Record<string, unknown>> {
  return db.prepare('SELECT * FROM wa_im_outbox ORDER BY created_at, id').all() as Array<Record<string, unknown>>;
}

async function main(): Promise<void> {
  console.log('\n【A】两把尺：blocked_quota 24h 等待窗 / pending 原窗不变');
  {
    ok(OUTBOX_QUOTA_WAIT_MIN === 24 * 60, 'A-1 OUTBOX_QUOTA_WAIT_MIN = 1440（24h）', String(OUTBOX_QUOTA_WAIT_MIN));

    const db = mkdb();
    enqueueImOutbox(db as never, { channelId: 'ch-real', externalUserId: IM_USER, taskId: 't1', kind: 'ask_user', message: ASK });
    await retryImOutbox(db as never, 10, { send: async () => { throw new ImQuotaError('配额耗尽'); } });
    let r = rowsOf(db)[0]!;
    ok(r.status === 'blocked_quota' && r.attempts === 0, 'A-2 配额受阻标 blocked_quota、attempts=0', `${String(r.status)}/${String(r.attempts)}`);

    db.prepare("UPDATE wa_im_outbox SET created_at = datetime('now','-3 hours')").run();
    let sendCalls = 0;
    await retryImOutbox(db as never, 10, { send: async () => { sendCalls++; return true; } });
    r = rowsOf(db)[0]!;
    ok(r.status === 'blocked_quota' && sendCalls === 0, 'A-3 3h（<24h）仍 blocked_quota，不发起 send（0 次）', `${String(r.status)}/send=${sendCalls}`);

    db.prepare("UPDATE wa_im_outbox SET created_at = datetime('now','-25 hours')").run();
    await retryImOutbox(db as never, 10, { send: async () => { sendCalls++; return true; } });
    r = rowsOf(db)[0]!;
    ok(r.status === 'dead' && r.attempts === 0, 'A-4 25h（>24h）转 dead，attempts 仍 0', `${String(r.status)}/${String(r.attempts)}`);
    ok(/等待条件恢复超时/.test(String(r.last_error || '')), 'A-5 dead 记因保持「等待条件恢复超时…」', String(r.last_error || ''));
    ok(sendCalls === 0, 'A-6 超窗 dead 不发起 send', String(sendCalls));
  }
  {
    const db = mkdb();
    enqueueImOutbox(db as never, { channelId: 'ch-real', externalUserId: IM_USER, taskId: 't2', kind: 'ask_user', message: ASK });
    db.prepare("UPDATE wa_im_outbox SET created_at = datetime('now','-30 minutes')").run();
    let sendCalls = 0;
    await retryImOutbox(db as never, 10, { send: async () => { sendCalls++; return true; } });
    const r = rowsOf(db)[0]!;
    ok(r.status === 'dead' && sendCalls === 0, 'A-7 普通 pending 30min > 10min 窗口 → dead（旧语义不回归）', `${String(r.status)}/send=${sendCalls}`);
    ok(/超过补发窗口/.test(String(r.last_error || '')), 'A-8 普通超窗记因保持「超过补发窗口，未再补发」', String(r.last_error || ''));
  }
  {
    // 窗口调大（用户设 2 天）时，blocked 等待窗取 max —— 不因用户窗口反而缩短
    const db = mkdb();
    enqueueImOutbox(db as never, { channelId: 'ch-real', externalUserId: IM_USER, taskId: 't3', kind: 'ask_user', message: ASK });
    await retryImOutbox(db as never, 10, { send: async () => { throw new ImQuotaError('配额耗尽'); } });
    db.prepare("UPDATE wa_im_outbox SET created_at = datetime('now','-25 hours')").run();
    await retryImOutbox(db as never, 48 * 60, { send: async () => true });
    const r = rowsOf(db)[0]!;
    ok(r.status === 'blocked_quota', 'A-9 window=2880 分钟时 blocked 仍按 max(2880,1440)=2880 判（25h 未死）', String(r.status));
  }

  console.log('\n【B】双路复活：入站只复活本人 / 启动复活全部');
  {
    const db = mkdb();
    enqueueImOutbox(db as never, { channelId: 'ch-real', externalUserId: IM_USER, taskId: 't4', kind: 'ask_user', message: ASK });
    enqueueImOutbox(db as never, { channelId: 'ch-real', externalUserId: IM_OTHER, taskId: 't5', kind: 'ask_user', message: ASK });
    await retryImOutbox(db as never, 10, { send: async () => { throw new ImQuotaError('配额耗尽'); } });
    eq(outboxStats(db as never).blocked_quota, 2, 'B-1 两用户各 1 行 blocked_quota');
    const n1 = reviveQuotaBlockedOutbox(db as never, IM_USER);
    ok(n1 === 1, 'B-2 入站复活只复活本人（1 行）', String(n1));
    const rows = rowsOf(db);
    const mine = rows.find((r) => r.external_user_id === IM_USER)!;
    const other = rows.find((r) => r.external_user_id === IM_OTHER)!;
    ok(mine.status === 'pending' && other.status === 'blocked_quota', 'B-3 本人 pending / 他人仍 blocked_quota', `${String(mine.status)}/${String(other.status)}`);

    const db2 = mkdb();
    enqueueImOutbox(db2 as never, { channelId: 'ch-real', externalUserId: IM_USER, taskId: 't6', kind: 'ask_user', message: ASK });
    enqueueImOutbox(db2 as never, { channelId: 'ch-real', externalUserId: IM_OTHER, taskId: 't7', kind: 'notification', message: 'done' });
    enqueueImOutbox(db2 as never, { channelId: 'ch-real', externalUserId: IM_USER, taskId: 't8', kind: 'notification', message: 'hi' });
    await retryImOutbox(db2 as never, 10, { send: async () => { throw new ImQuotaError('配额耗尽'); } });
    // 把一条 pending 留着对照（直接改状态）
    db2.prepare("UPDATE wa_im_outbox SET status='pending', next_retry_at=1 WHERE task_id='t8'").run();
    const revived = reviveQuotaBlockedOutboxAll(db2 as never);
    eq(revived, 2, 'B-4 reviveQuotaBlockedOutboxAll 复活 2 行 blocked_quota');
    const pendingRows = db2.prepare("SELECT task_id FROM wa_im_outbox WHERE status='pending' ORDER BY task_id").all() as Array<{ task_id: string }>;
    eq(pendingRows.map((r) => r.task_id), ['t6', 't7', 't8'], 'B-5 复活后 3 行均 pending，原 pending 行不动');
    eq(reviveQuotaBlockedOutboxAll(db2 as never), 0, 'B-6 再调幂等返回 0');
    // 复活后可补发成功
    const sent: string[] = [];
    await retryImOutbox(db2 as never, 60, { send: async (row) => { sent.push(row.taskId); return true; } });
    const st = db2.prepare("SELECT task_id, status FROM wa_im_outbox ORDER BY task_id").all() as Array<{ task_id: string; status: string }>;
    ok(st.every((x) => x.status === 'sent'), 'B-7 复活后补发全部 sent（t6/t7/t8）', JSON.stringify(st));
    eq([...sent].sort(), ['t6', 't7', 't8'], 'B-8 补发遍历见三行（次序不钉，同窗等值）');

    const empty = new DatabaseSync(':memory:');
    eq(reviveQuotaBlockedOutboxAll(empty as never), 0, 'B-9 缺表返回 0 不抛');
  }

  console.log('\n【C】静态接线：托盘与启动复活、同源对账');
  {
    const tray = stripComments(read('apps/worker-ant-desktop/src/main/tray.ts'));
    ok(/let _outboxWaiting = 0/.test(tray), 'C-1 tray 持有 _outboxWaiting');
    ok(/if \(_outboxWaiting > 0\) parts\.push\(`出站待送达 \$\{_outboxWaiting\}`\)/.test(tray), 'C-2 tooltip 追加「出站待送达 N」');
    ok(/label: `出站待送达 \$\{_outboxWaiting\} 条 →`/.test(tray), 'C-3 菜单项「出站待送达 N 条 →」');
    ok(/export function updateTrayOutboxWaiting\(n: number, onOpenOutbox\?: \(\) => void\)/.test(tray), 'C-4 updateTrayOutboxWaiting 导出签名');
    ok(/_outboxWaiting = 0;/.test(tray), 'C-5 destroyTray 复位 _outboxWaiting');
    ok(/export function updateTrayOutboxDead\(n: number, onOpenOutbox\?: \(\) => void\)/.test(tray), 'C-6 原 updateTrayOutboxDead 签名保持');

    const idx = stripComments(read('apps/worker-ant-desktop/src/main/index.ts'));
    ok(/import \{[^}]*updateTrayOutboxWaiting[^}]*\} from '\.\/tray\.js'/.test(idx), 'C-7 index 引入 updateTrayOutboxWaiting');
    ok(/import \{[^}]*reviveQuotaBlockedOutboxAll[^}]*\} from '\.\/core\/im\/im-outbox\.js'/.test(idx), 'C-8 index 引入 reviveQuotaBlockedOutboxAll');
    ok(/const stats = outboxStats\(db\);[\s\S]{0,220}?updateTrayOutboxDead\(stats\.dead[\s\S]{0,220}?updateTrayOutboxWaiting\(stats\.pending \+ stats\.blocked_quota/.test(idx),
      'C-9 reconcile 一份 outboxStats 同源喂 dead 与 waiting');
    ok(/const revived = reviveQuotaBlockedOutboxAll\(db\);/.test(idx), 'C-10 启动调一次 reviveQuotaBlockedOutboxAll(db)');
    ok(/if \(min > 0\) \{[\s\S]{0,200}?retryImOutbox\(db, min\)\.catch\(/.test(idx), 'C-11 20s tick 补发调用保持');

    const obx = stripComments(read('apps/worker-ant-desktop/src/main/core/im/im-outbox.ts'));
    ok(/export const OUTBOX_QUOTA_WAIT_MIN = 24 \* 60/.test(obx), 'C-12 im-outbox 导出 24h 等待窗常量');
    ok(/Math\.max\(windowMinMinutes, OUTBOX_QUOTA_WAIT_MIN\)/.test(obx), 'C-13 blocked 封顶取 max(window, 24h)');
    ok(/export function reviveQuotaBlockedOutboxAll\(db: DB\): number/.test(obx), 'C-14 reviveQuotaBlockedOutboxAll 导出');
  }

  console.log('\n【D】outboxStats 六键形状不变');
  {
    const db = mkdb();
    enqueueImOutbox(db as never, { channelId: 'ch-real', externalUserId: IM_USER, taskId: 't9', kind: 'ask_user', message: ASK });
    eq(outboxStats(db as never), { pending: 1, blocked_quota: 0, dead: 0, sent: 0, dismissed: 0, other: 0 }, 'D-1 outboxStats 六键齐全');
  }

  console.log(`\n汇总：pass=${pass} fail=${fail}`);
  if (fail > 0) process.exit(1);
}

main().catch((e) => { console.error(e); process.exit(1); });
