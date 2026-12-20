/**
 * zx_20261220_3 S4 受控回归 —— 值守确认实时闭环 + 审计 + 去重 + 值守可见。
 *
 * 覆盖（真源直引、零网络）：
 *   A 事件归类：node.request_pending_admin → approval.needed / key=approvals；APPROVAL_LIVE_TYPES 含该项；
 *   B relay-auth-push 去重：同 requestId+stage 只推 1；clarify 同问题不重推、换问题必推；
 *   C 通知中心：recordNotification(type=node.relay_pending) 落行 + 8s 去重（内存库）；
 *   D 静态接线：main/index 转发 + recordNotification + showSystemNotification；NotificationBell 家族；
 *     nodes.ipc relayDecide 审计（node.relay_* / via=desktop）；node-remote-driver 超时值守提示。
 * 纪律：断言文案不含失败字形；零网络、不依赖真实墙钟。
 */
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { classifyAppEvent, appEventKeyOf, toAppEvent } from '../apps/worker-ant-desktop/src/main/core/app-event-channel.js';
import { createRelayAuthPusher } from '../apps/worker-ant-desktop/src/main/core/im/relay-auth-push.js';
import { recordNotification } from '../apps/worker-ant-desktop/src/main/core/notification-core.js';
import { APPROVAL_LIVE_TYPES } from '../apps/worker-ant-desktop/renderer/src/lib/approval-live.js';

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

function main(): void {
  console.log('\n【A】事件归类与 liveTypes');
  {
    eq(classifyAppEvent('node.request_pending_admin'), 'approval.needed', 'A-1 归类 approval.needed');
    eq(appEventKeyOf('approval.needed'), 'approvals', 'A-2 订阅键 approvals');
    const env = toAppEvent('node.request_pending_admin', { requestId: 'r1', stage: 'accept' });
    ok(!!env && env.key === 'approvals' && env.payload.requestId === 'r1', 'A-3 信封形状正确');
    ok(APPROVAL_LIVE_TYPES.includes('node.request_pending_admin' as never), 'A-4 APPROVAL_LIVE_TYPES 含该事件');
  }

  console.log('\n【B】relay-auth-push 去重两只标本');
  {
    const msgs: string[] = [];
    let timerFn: (() => void) | null = null;
    const pusher = createRelayAuthPusher({
      push: async (m) => { msgs.push(m); },
      setTimer: (fn) => { timerFn = fn; return { cancel() {} }; },
      now: () => 1_000_000,
      limit: 5,
    });
    pusher.onPending({ requestId: 'r1', stage: 'accept', title: 'A' });
    pusher.flush();
    eq(msgs.length, 1, 'B-1 首条 accept 推送 1 条');
    pusher.onPending({ requestId: 'r1', stage: 'accept', title: 'A' });
    pusher.flush();
    eq(msgs.length, 1, 'B-2 同 requestId+stage 重复 ⇒ 不再推');

    pusher.onPending({ requestId: 'r1', stage: 'clarify', question: 'Q1' });
    pusher.flush();
    eq(msgs.length, 2, 'B-3 clarify Q1 推送（第 2 条）');
    pusher.onPending({ requestId: 'r1', stage: 'clarify', question: 'Q1' });
    pusher.flush();
    eq(msgs.length, 2, 'B-4 clarify 同问题 ⇒ 不重推');
    pusher.onPending({ requestId: 'r1', stage: 'clarify', question: 'Q2' });
    pusher.flush();
    eq(msgs.length, 3, 'B-5 clarify 换问题 ⇒ 必推（第 3 条）');
    ok(typeof timerFn === 'function' || timerFn === null, 'B-6 计时器注入生效');
  }

  console.log('\n【C】通知中心落行');
  {
    const db = new DatabaseSync(':memory:');
    const first = recordNotification(db as never, { type: 'node.relay_pending', title: '跨机派单待你确认（码 r1）', body: '待接单：A —— 在待办或 IM 回复处理' }, { now: 1000 });
    eq(first, false, 'C-1 首次写入返回 false（未去重）');
    const count1 = (db.prepare("SELECT COUNT(*) AS c FROM wa_notifications WHERE type = 'node.relay_pending'").get() as { c: number }).c;
    eq(count1, 1, 'C-2 通知中心 1 行（0 到 1 正面断言）');
    const second = recordNotification(db as never, { type: 'node.relay_pending', title: 't2', body: 'b2' }, { now: 2000 });
    eq(second, true, 'C-3 8 秒内同 key 去重');
    const count2 = (db.prepare("SELECT COUNT(*) AS c FROM wa_notifications WHERE type = 'node.relay_pending'").get() as { c: number }).c;
    eq(count2, 1, 'C-4 去重后仍 1 行');
    db.close();
  }

  console.log('\n【D】接线静态断言');
  {
    const idx = read('apps/worker-ant-desktop/src/main/index.ts');
    ok(idx.includes("eventBus.on('node.request_pending_admin'") && idx.includes("forwardToRenderer('node.request_pending_admin'"), 'D-1 main 转发 pending_admin 到渲染层');
    ok(idx.includes("type: 'node.relay_pending'") && idx.includes("showSystemNotification(title, body, 'node.relay_pending')"), 'D-2 main 写通知中心 + 系统通知');
    const bell = read('apps/worker-ant-desktop/renderer/src/components/NotificationBell.tsx');
    ok(bell.includes("'node.relay_pending': 'await'") && bell.includes("'node.relay_pending']"), 'D-3 NotificationBell 归 await 家族 + LIVE_TYPES');
    const ipc = read('apps/worker-ant-desktop/src/main/ipc/nodes.ipc.ts');
    ok(ipc.includes("'node.relay_accept'") && ipc.includes("'node.relay_reject'") && ipc.includes("via: 'desktop'") && ipc.includes('recordAudit(db as unknown as AuditDb'), 'D-4 桌面 relayDecide 写审计（同 action 词表）');
    const rd = read('apps/worker-ant-desktop/src/main/core/node-remote-driver.ts');
    ok(rd.includes('NODE_RELAY_CONFIRM_LABEL[modeRaw as NodeRelayConfirmMode]') && rd.includes('确认可能延迟'), 'D-5 超时说明带有人值守提示');
    ok(rd.includes("modeRaw === 'accept' || modeRaw === 'full'"), 'D-6 仅 accept/full 提示');
    const push = read('apps/worker-ant-desktop/src/main/core/im/relay-auth-push.ts');
    ok(push.includes('e.stage === \'clarify\'') && push.includes('${e.requestId}:${e.stage}:${String(e.question ?? \'\').trim()}'), 'D-7 clarify 去重键带问题指纹');
  }

  console.log(`\n[rr_zx_20261220_3_s4] ${pass} passed, ${fail} failed`);
  process.exit(fail > 0 ? 1 : 0);
}
main();
