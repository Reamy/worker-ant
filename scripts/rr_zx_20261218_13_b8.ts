/**
 * rr_zx_20261218_13_b8 —— 修复轮 B8（M-29）：微信主动推送配额提醒不丢 + outbox sent 清 last_error。
 *
 * A WechatAdapter.sendReply 行为：
 *   - 低配额（used=4/limit=5）发送成功 ⇒ 文本含提醒、warned=true（仅一次：下一条同窗口不再带）；
 *   - 低配额发送失败（ret=-2 / 配额提示）⇒ warned 保持 false，下一次成功仍带提醒；
 *   - 剩余 >1 ⇒ 不带提醒；已耗尽（used=limit）⇒ 抛 conditionMissing 且不发 apiPost。
 * B outbox：retryOutboxEntry / retryImOutbox 成功置 sent 时清 last_error（不再残留配额错误）。
 * C 静态：wechat-adapter 的 warned=true 在 apiPost 成功之后分支；im-outbox 两处 sent UPDATE 含 last_error = NULL。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { checkBuildPins, stripKeepingLines } from './lib/rr-pins.js';
import { WechatAdapter } from '../apps/worker-ant-desktop/src/main/services/wechat-adapter.js';
import { initDatabase } from '../apps/worker-ant-desktop/src/main/database.js';
import { retryOutboxEntry, retryImOutbox } from '../apps/worker-ant-desktop/src/main/core/im/im-outbox.js';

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

const ROOT = path.join(__dirname, '..');
const A = 'apps/worker-ant-desktop';
const REMINDER = '主动推送配额即将用完';

function makeAdapter(quota: { used: number; limit: number; warned: boolean }): { adapter: any; sent: Array<Record<string, unknown>> } {
  const adapter = new WechatAdapter({} as never, 'ch1', {}, os.tmpdir()) as any;
  adapter.token = { token: 't', base_url: 'http://x', account_id: 'bot', scanner_user_id: 'u', saved_at: '' };
  adapter.pushQuota = new Map([['u1', { ...quota, lastUserMsgAt: 0 }]]);
  const sent: Array<Record<string, unknown>> = [];
  adapter.apiPost = async (_path: string, body: { msg: Record<string, unknown> }) => {
    sent.push(body.msg);
    return { ret: 0 };
  };
  return { adapter, sent };
}
const textOf = (msg: Record<string, unknown>): string =>
  String(((msg?.item_list as any[])?.[0]?.text_item as any)?.text ?? '');

async function groupA(): Promise<void> {
  console.log('\n【A】WechatAdapter 配额提醒（成功才置 warned）');
  {
    const { adapter, sent } = makeAdapter({ used: 4, limit: 5, warned: false });
    await adapter.sendReply('u1', 'hello');
    ok(textOf(sent[0]!).includes(REMINDER), 'A1 低配额成功发送 ⇒ 文本含配额提醒');
    eq(adapter.pushQuota.get('u1').warned, true, 'A2 发送成功后 warned=true');
    eq(adapter.pushQuota.get('u1').used, 5, 'A3 无 remain 字段 ⇒ 本地 used 4→5');
  }
  {
    const { adapter, sent } = makeAdapter({ used: 4, limit: 5, warned: false });
    adapter.apiPost = async () => ({ ret: -2, err_msg: 'network error' });
    let threw = false;
    try { await adapter.sendReply('u1', 'hello'); } catch { threw = true; }
    ok(threw, 'A4 发送失败（ret=-2）会抛错');
    eq(adapter.pushQuota.get('u1').warned, false, 'A5 ★失败不置 warned（提醒未被吞掉）');
    ok(!sent.length, 'A6 失败时未记录出站');
    // 下一次成功仍带提醒
    let captured: Record<string, unknown> | null = null;
    adapter.apiPost = async (_p: string, body: { msg: Record<string, unknown> }) => { captured = body.msg; return { ret: 0 }; };
    await adapter.sendReply('u1', 'hello');
    ok(textOf(captured!).includes(REMINDER), 'A7 ★失败后下次成功仍带提醒');
    eq(adapter.pushQuota.get('u1').warned, true, 'A8 此时成功后才置 warned=true');
  }
  {
    const { adapter } = makeAdapter({ used: 4, limit: 5, warned: false });
    adapter.apiPost = async () => ({ ret: -1, err_msg: 'quota exceeded' });
    let threw = false;
    try { await adapter.sendReply('u1', 'hello'); } catch { threw = true; }
    ok(threw, 'A9 配额类失败会抛错');
    eq(adapter.pushQuota.get('u1').warned, false, 'A10 配额类失败也不置 warned');
  }
  {
    const { adapter, sent } = makeAdapter({ used: 2, limit: 5, warned: false });
    await adapter.sendReply('u1', 'hello');
    ok(!textOf(sent[0]!).includes(REMINDER), 'A11 剩余 3 条（>1）不带提醒');
    eq(adapter.pushQuota.get('u1').warned, false, 'A12 未提醒时 warned 仍 false');
  }
  {
    const { adapter, sent } = makeAdapter({ used: 5, limit: 5, warned: false });
    let threw = false;
    try { await adapter.sendReply('u1', 'hello'); } catch { threw = true; }
    ok(threw && sent.length === 0, 'A13 配额已耗尽 ⇒ 抛 conditionMissing 且不发 apiPost');
  }
}

async function groupB(): Promise<void> {
  console.log('\n【B】outbox 成功置 sent 时清 last_error');
  const tmpdir = fs.mkdtempSync(path.join(os.tmpdir(), 'rr-zx-20261218-13-b8-'));
  const db = initDatabase(path.join(tmpdir, 'b8.db'));
  db.prepare("INSERT INTO wa_im_channels (id, channel_type, name, config, status) VALUES ('ch1','wechat-personal','微信','{}','running')").run();
  const ins = (id: string, status: string) => {
    db.prepare("INSERT INTO wa_im_outbox (id, channel_id, external_user_id, task_id, kind, message, attempts, status, created_at, next_retry_at, last_error) VALUES (?, 'ch1', 'u1', 't1', 'notification', 'hello', 0, ?, datetime('now'), 0, '旧错误：主动推送配额已耗尽')")
      .run(id, status);
  };
  ins('o-manual', 'blocked_quota');
  const r = await retryOutboxEntry(db as never, 'o-manual', { send: async () => true });
  ok(r.ok === true && r.status === 'sent', 'B1 手动补发成功 ⇒ status=sent');
  const row1 = db.prepare("SELECT status, last_error FROM wa_im_outbox WHERE id='o-manual'").get() as { status: string; last_error: string | null };
  eq(row1.status, 'sent', 'B2 状态 sent');
  eq(row1.last_error, null, 'B3 ★手动补发成功 ⇒ last_error 清空（不再残留旧错）');

  ins('o-auto', 'pending');
  await retryImOutbox(db as never, 10, { now: Date.now(), send: async () => true });
  const row2 = db.prepare("SELECT status, last_error FROM wa_im_outbox WHERE id='o-auto'").get() as { status: string; last_error: string | null };
  eq(row2.status, 'sent', 'B4 自动补发成功 ⇒ status=sent');
  eq(row2.last_error, null, 'B5 ★自动补发成功 ⇒ last_error 清空');
  db.close();
}

function groupC(): void {
  console.log('\n【C】静态接线');
  const wa = stripKeepingLines(fs.readFileSync(path.join(ROOT, A, 'src/main/services/wechat-adapter.ts'), 'utf8')).join('\n');
  ok(wa.includes('warnQuotaThisSend') && wa.includes('if (warnQuotaThisSend) quota.warned = true;'),
    'C1 warned 仅在发送成功后的配额更新段置位');
  ok(!/if \(quota && !quota\.warned[^\n]*\)\s*\{[^}]*quota\.warned = true/s.test(wa.split('const msg =')[0]!),
    'C2 发送前不再置 warned（反证）');
  const ob = stripKeepingLines(fs.readFileSync(path.join(ROOT, A, 'src/main/core/im/im-outbox.ts'), 'utf8')).join('\n');
  ok(ob.includes('function markOutboxSent(') && ob.includes("last_error = NULL") &&
     (ob.match(/markOutboxSent\(db, id, (?:false|true)\)/g) || []).length === 2,
    'C3 sent 统一走 markOutboxSent（含清 last_error；两处调用均在册）');
}

async function main(): Promise<void> {
  console.log('== zx_20261218_13 B8: 微信配额提醒不丢 + outbox sent 清错 ==');
  checkBuildPins(ok);
  await groupA();
  await groupB();
  groupC();
  console.log(`\n[rr_zx_20261218_13_b8] ${pass} passed, ${fail} failed`);
  process.exit(fail === 0 ? 0 : 1);
}

main().catch((e) => { console.error(e); process.exit(1); });
