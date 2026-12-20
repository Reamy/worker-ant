/**
 * zx_20261218_14 S5 受控复跑 —— 跨机接单管理员确认（IM 命令 / 授权台第五段 / 推送 / 面板）。
 *
 * 判据：
 *   P 命令解析：接单/拒单/回单/交单/退回/待接单（含补充/理由/答复/尾部标点/全角空格）；近似句不认领。
 *   F 文案：旧四段输出逐字不变（无 relays）；relays 非空追加第五段与新帮助句；候选/清单/阶段标签。
 *   R 短码解析对接（≥4 位/歧义/不存在）。
 *   U 推送：同 request+stage 去重、窗口聚合、超限折叠、失败不抛（onError）。
 *   K 静态接线：approval-inbox/build + 格式、im-router 分支、im-commands、approval.ipc、nav-badges、
 *     InboxPage、PeersPage、renderer ipc、nodes.ipc。
 * 纪律：断言文案不含失败字形。
 */
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  parseApprovalCommand,
  formatApprovalInbox,
  formatRelayList,
  formatRelayCandidate,
  formatRelayCandidates,
} from '../apps/worker-ant-desktop/src/main/core/im/approval-inbox.js';
import {
  RELAY_APPROVALS_DDL,
  listPendingRelayApprovals,
  gateBeforeRun,
  resolveRelayByCode,
} from '../apps/worker-ant-desktop/src/main/core/node-relay-approval.js';
import {
  RELAY_AUTH_PUSH_WINDOW_MS,
  buildRelayPendingNotice,
  createRelayAuthPusher,
  type RelayPendingNotice,
} from '../apps/worker-ant-desktop/src/main/core/im/relay-auth-push.js';
import type { AnsNodeRequest } from '@worker-ant/shared-types';

type AnyDb = import('better-sqlite3').Database;

let pass = 0;
let fail = 0;
function ok(cond: boolean, label: string, detail?: string): void {
  if (cond) { pass++; console.log(`  PASS ${label}${detail ? ` — ${detail}` : ''}`); }
  else { fail++; console.error(`  FAIL ${label}${detail ? ` — ${detail}` : ''}`); }
}
function eq<T>(got: T, want: T, label: string): void {
  ok(got === want, label, `got=${JSON.stringify(got)} want=${JSON.stringify(want)}`);
}
function jeq(got: unknown, want: unknown, label: string): void {
  eq(JSON.stringify(got), JSON.stringify(want), label);
}

const root = path.join(__dirname, '..');
const read = (rel: string): string => fs.readFileSync(path.join(root, rel), 'utf-8');

console.log('\n【P】命令解析');
jeq(parseApprovalCommand('接单 aaaa1111'), { kind: 'accept_relay', code: 'aaaa1111', supplement: '' }, 'P-1 接单 无补充');
jeq(parseApprovalCommand('接单 aaaa1111 请先跑单测'), { kind: 'accept_relay', code: 'aaaa1111', supplement: '请先跑单测' }, 'P-2 接单 带补充说明');
jeq(parseApprovalCommand('接单 aaaa1111。'), { kind: 'accept_relay', code: 'aaaa1111', supplement: '' }, 'P-3 码尾部句号剥除');
jeq(parseApprovalCommand('　@工蚁 接单　aaaa1111'), { kind: 'accept_relay', code: 'aaaa1111', supplement: '' }, 'P-4 @提及与全角空格归一');
jeq(parseApprovalCommand('拒单 aaaa1111'), { kind: 'reject_relay', code: 'aaaa1111', reason: '' }, 'P-5 拒单 无理由');
jeq(parseApprovalCommand('拒单 aaaa1111 不在职责内'), { kind: 'reject_relay', code: 'aaaa1111', reason: '不在职责内' }, 'P-6 拒单 带理由');
jeq(parseApprovalCommand('回单 aaaa1111 用 SQLite'), { kind: 'answer_relay', code: 'aaaa1111', answer: '用 SQLite' }, 'P-7 回单 带答复');
jeq(parseApprovalCommand('交单 aaaa1111'), { kind: 'complete_relay', code: 'aaaa1111' }, 'P-8 交单');
jeq(parseApprovalCommand('退回 aaaa1111'), { kind: 'return_relay', code: 'aaaa1111', reason: '' }, 'P-9 退回 无理由');
jeq(parseApprovalCommand('退回 aaaa1111 结果不完整'), { kind: 'return_relay', code: 'aaaa1111', reason: '结果不完整' }, 'P-10 退回 带理由');
jeq(parseApprovalCommand('待接单'), { kind: 'list_relays' }, 'P-11 待接单');
jeq(parseApprovalCommand('回单 aaaa1111'), null, 'P-12 回单缺答复不认领');
jeq(parseApprovalCommand('接单'), null, 'P-13 裸接单不认领');
jeq(parseApprovalCommand('接单吧'), null, 'P-14 近似句不认领');
jeq(parseApprovalCommand('请接单 aaaa1111'), null, 'P-15 非句首不认领');
jeq(parseApprovalCommand(''), null, 'P-16 空文本不认领');

console.log('\n【F】文案与旧输出兼容');
const emptyOld = '当前没有待接入的终端、待授权的设备，也没有待答的跨机问题。';
eq(formatApprovalInbox({ terminals: [], devices: [], questions: [], schedules: [], relays: [] } as never), emptyOld, 'F-1 全空（含 relays 空）逐字仍是旧首行');
const qFake = { requestId: 'q-0001', category: 'code', question: { question: '用哪个分支？' } } as never;
const noRelayText = formatApprovalInbox({ terminals: [], devices: [], questions: [qFake], schedules: [], relays: [] } as never);
ok(!noRelayText.includes('待确认的跨机派单') && noRelayText.endsWith('回复「同意接入 <核对码>」/「拒绝接入 <核对码>」/「允许设备 <码>」/「拒绝设备 <码>」/「回答 <码> <答案>」。'),
  'F-2 无 relays 时不含第五段且帮助句与旧版逐字相同');
const rAccept = { requestId: 'aaaa1111-0000', shortCode: 'aaaa1111', stage: 'accept', decision: 'pending', category: 'code', requesterKeyPrefix: 'abcd1234', title: '修登录超时', summary: '请修复登录超时', supplement: '', question: '', note: '', outcomeSummary: '', createdAt: '', updatedAt: '' } as const;
const rClarify = { ...rAccept, requestId: 'bbbb2222-0000', shortCode: 'bbbb2222', stage: 'clarify', question: '用哪个数据库？' } as const;
const rComplete = { ...rAccept, requestId: 'cccc3333-0000', shortCode: 'cccc3333', stage: 'complete', outcomeSummary: '已修复并测试通过' } as const;
ok(formatRelayCandidate(rAccept as never).includes('待确认接单') && formatRelayCandidate(rAccept as never).includes('来自 abcd1234'), 'F-3 接单候选行含阶段/来源');
ok(formatRelayCandidate(rClarify as never).includes('执行中提问') && formatRelayCandidate(rClarify as never).includes('用哪个数据库？'), 'F-4 澄清候选行含问题');
ok(formatRelayCandidate(rComplete as never).includes('待确认完成') && formatRelayCandidate(rComplete as never).includes('已修复并测试通过'), 'F-5 完成候选行含结果摘要');
eq(formatRelayList([]), '待确认的跨机派单：无。', 'F-6 空清单文案');
const eight = Array.from({ length: 8 }, (_, i) => ({ ...rAccept, requestId: `x${i}xxxxxxx-0000`, shortCode: `x${i}xxxxxxx` }));
const list8 = formatRelayList(eight as never);
ok(list8.includes('待确认的跨机派单（8）') && list8.includes('…还有 1 条'), 'F-7 超上限折叠提示');
ok(formatRelayCandidates([rAccept as never]).includes('匹配到 1 条'), 'F-8 歧义候选文案');
const withRelay = formatApprovalInbox({ terminals: [], devices: [], questions: [], schedules: [], relays: [rAccept] } as never);
ok(withRelay.includes('待确认的跨机派单（1）') && withRelay.includes('接单 <码> [补充]') && withRelay.includes('退回 <码> [理由]'), 'F-9 relays 非空追加第五段与新帮助句');

console.log('\n【R】短码解析（与状态机对接）');
const db = new DatabaseSync(':memory:') as unknown as AnyDb;
db.exec("CREATE TABLE wa_settings (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at TEXT DEFAULT (datetime('now')))");
db.exec(RELAY_APPROVALS_DDL);
const req = { id: 'aaaa1111-2222-3333-4444-555555555555', category: 'code', payload: { title: '修登录超时', prompt: '修登录超时' }, requester_key_prefix: 'abcd1234', requester_node_id: 'node-A', target_node_id: 'node-B', status: 'assigned' } as unknown as AnsNodeRequest;
gateBeforeRun(db as never, req, 'accept', { nowMs: 1000 });
ok(resolveRelayByCode(db as never, 'aaaa', 'accept').kind === 'ok', 'R-1 4 位前缀命中唯一待确认行');
eq(resolveRelayByCode(db as never, 'abc', 'accept').kind, 'not_found', 'R-2 <4 位不解析');
eq(resolveRelayByCode(db as never, 'aaaa', 'clarify').kind, 'not_found', 'R-3 按阶段过滤（clarify 无行）');
eq(resolveRelayByCode(db as never, 'zzzz', 'accept').kind, 'not_found', 'R-4 不存在返 not_found');
ok(listPendingRelayApprovals(db as never).length === 1, 'R-5 读口列出该行');

(async () => {
console.log('\n【U】IM 推送（去重 / 聚合 / 失败不抛）');
const item = (over: Partial<RelayPendingNotice> = {}): RelayPendingNotice => ({
  requestId: 'aaaa1111-0000', stage: 'accept', title: '修登录超时', summary: '请修复', category: 'code', requesterKeyPrefix: 'abcd1234', ...over,
});
const noticeText = buildRelayPendingNotice([item(), item({ requestId: 'bbbb2222-0000', stage: 'clarify', question: '用哪个库？' }), item({ requestId: 'cccc3333-0000', stage: 'complete', summary: '已修复' })]);
ok(noticeText.includes('待你确认') && noticeText.includes('接单 aaaa1111') && noticeText.includes('回单 bbbb2222') && noticeText.includes('交单 cccc3333') && noticeText.includes('退回 cccc3333'),
  'U-1 聚合文案按三阶段给出可照做的命令');
const many = Array.from({ length: 6 }, (_, i) => item({ requestId: `m${i}xxxxxxx-0000` }));
ok(buildRelayPendingNotice(many).includes('…还有 1 条，回复「待接单」查看全部。'), 'U-2 超过 5 条折叠为一句');
ok(RELAY_AUTH_PUSH_WINDOW_MS === 1500, 'U-3 聚合窗口 1500ms 在册');

const pushes: Array<{ message: string; kind: string }> = [];
const errors: unknown[] = [];
let capturedTimer: (() => void) | null = null;
let timerCalls = 0;
const pusher = createRelayAuthPusher({
  push: async (message, kind) => { pushes.push({ message, kind }); },
  setTimer: (fn) => { timerCalls++; capturedTimer = fn; return { cancel: () => { capturedTimer = null; } }; },
  onError: (err) => { errors.push(err); },
  now: () => 10_000,
});
pusher.onPending(item());
pusher.onPending(item()); // 同 request+stage ⇒ 去重
pusher.onPending(item({ stage: 'complete', summary: '已完成' })); // 不同 stage ⇒ 入队
eq(timerCalls, 1, 'U-4 窗口内多次 onPending 只起一个计时器');
capturedTimer?.();
await new Promise((r) => setTimeout(r, 0));
eq(pushes.length, 1, 'U-5 窗口到点合并推 1 条');
ok(pushes[0]!.kind === 'relay_pending_admin' && pushes[0]!.message.includes('aaaa1111'), 'U-6 推送 kind 与短码正确');
pusher.onPending(item()); // 同 key 已见（24h 内不再推）
capturedTimer?.();
await new Promise((r) => setTimeout(r, 0));
eq(pushes.length, 1, 'U-7 同 request+stage 去重（再次不推）');
let failingTimer: (() => void) | null = null;
const failing = createRelayAuthPusher({
  push: async () => { throw new Error('boom'); },
  setTimer: (fn) => { failingTimer = fn; return { cancel: () => {} }; },
  onError: (err) => { errors.push(err); },
  now: () => 10_000,
});
failing.onPending(item({ requestId: 'fail9999-0000' }));
failingTimer?.();
await new Promise((r) => setTimeout(r, 0));
eq(errors.length, 1, 'U-8 推送失败进 onError，不向外抛');

console.log('\n【K】静态接线');
const inboxSrc = read('apps/worker-ant-desktop/src/main/core/im/approval-inbox.ts');
const routerSrc = read('apps/worker-ant-desktop/src/main/services/im-router.ts');
const cmdSrc = read('apps/worker-ant-desktop/src/main/services/im-commands.ts');
const approvalIpc = read('apps/worker-ant-desktop/src/main/ipc/approval.ipc.ts');
const navSrc = read('apps/worker-ant-desktop/src/main/core/nav-badges.ts');
const inboxPage = read('apps/worker-ant-desktop/renderer/src/pages/InboxPage.tsx');
const peersPage = read('apps/worker-ant-desktop/renderer/src/pages/PeersPage.tsx');
const rIpc = read('apps/worker-ant-desktop/renderer/src/lib/ipc.ts');
const nodesIpc = read('apps/worker-ant-desktop/src/main/ipc/nodes.ipc.ts');
const mainSrc = read('apps/worker-ant-desktop/src/main/index.ts');
ok(inboxSrc.includes('relays: PendingRelayApproval[]') && inboxSrc.includes('relays: listPendingRelayApprovals(db)') && inboxSrc.includes('inbox.relays ?? []'),
  'K-1 授权台形状含第五段并接读口');
ok(inboxSrc.includes("kind: 'accept_relay'") && inboxSrc.includes("kind: 'return_relay'") && inboxSrc.includes("kind: 'list_relays'"), 'K-2 命令联合含六类新命令');
ok(routerSrc.includes('decideRelayAccept') && routerSrc.includes('decideRelayComplete') && routerSrc.includes('answerRelayClarify')
  && routerSrc.includes('formatRelayList') && routerSrc.includes('scheduleNavBadgesRefresh'), 'K-3 IM 路由真落库 + 刷新徽标');
ok(routerSrc.includes("action = 'node.relay_accept'") && routerSrc.includes('actorKind: \'local\''), 'K-4 审批动作留审计');
ok(cmdSrc.includes('接单 <码> [补充]') && cmdSrc.includes('待接单'), 'K-5 IM 帮助文案含新命令');
ok(approvalIpc.includes('relays: inbox.relays.length') && approvalIpc.includes("relays: gateOf(licDb, ['multi_node', 'approval_inbox'])"),
  'K-6 approval:inbox 计数与闸含 relays');
ok(navSrc.includes('inbox.relays.length'), 'K-7 导航徽标 inbox 计数含 relays');
ok(inboxPage.includes('待确认的跨机派单') && inboxPage.includes('nodes.relayDecide') && inboxPage.includes('data.counts.relays') && inboxPage.includes('data.gates.relays'),
  'K-8 InboxPage 第五段卡片与动作接线');
// zx_20261219_1 S3 改钉更强真源：三态标签词表移入 main `node-relay-approval.ts`（`RELAY_CONFIRM_MODE_VIEWS`），
//   PeersPage 只渲染 IPC 下发的 `views` 且不再持有旧字面量表。
const relayCore = read('apps/worker-ant-desktop/src/main/core/node-relay-approval.ts');
ok(peersPage.includes('getRelayConfirm') && peersPage.includes('setRelayConfirm')
  && peersPage.includes('relayViews.map') && peersPage.includes('v.label') && peersPage.includes('v.summary') && peersPage.includes('v.description')
  && peersPage.includes('值守方式')
  && !peersPage.includes('不拦截（默认）') && !peersPage.includes('接单前问我') && !peersPage.includes('接单/提问/完成都问我'),
  'K-9 PeersPage 值守方式经 IPC views 渲染，旧三态字面量已移出页面');
ok(relayCore.includes('RELAY_CONFIRM_MODE_VIEWS') && relayCore.includes('无人值守') && relayCore.includes('有人值守 · 接单前确认') && relayCore.includes('有人值守 · 全程确认'),
  'K-9b 值守方式唯一词表在 main node-relay-approval.ts');
ok(rIpc.includes('relayDecide:') && rIpc.includes('getRelayConfirm:') && rIpc.includes('setRelayConfirm:'), 'K-10 renderer ipc nodes 三法齐');
ok(nodesIpc.includes("ipcMain.handle('nodes:relayDecide'") && nodesIpc.includes("ipcMain.handle('nodes:getRelayConfirm'") && nodesIpc.includes("ipcMain.handle('nodes:setRelayConfirm'"),
  'K-11 nodes.ipc 三个 relay 处理器在册');
ok(mainSrc.includes('createRelayAuthPusher') && mainSrc.includes('relayAuthPusher.onPending'), 'K-12 main 接推送器');

console.log(`\n[rr_zx_20261218_14_s5] ${pass} passed, ${fail} failed`);
if (fail > 0) process.exit(1);
})();
