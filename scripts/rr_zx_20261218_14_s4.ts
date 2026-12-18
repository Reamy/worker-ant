/**
 * zx_20261218_14 S4 受控复跑 —— 跨机派单「接收端管理员确认」core。
 *
 * 判据：
 *   M 设置：缺省/非法 ⇒ off；写读往返。
 *   G 状态机两侧标本：off 直放；accept 等待/批准带补充/拒绝；full 完成 hold/批准回原 outcome/
 *     退回回 error；cancelled 直接回传；not_pending 二次拒绝。
 *   W worker 集成：门等待时不跑不回报、pending 事件只一次；批准后补充传入 runner；
 *     拒绝回传 cancelled；full 完成 hold 后批准才回传；无 gate 行为与旧版一致。
 *   C 澄清：管理员答复返回答案；超时返 null 且行置 rejected；askLocallyThenUpstream 仅 full 问本地、
 *     否则/答不到回落上游。
 *   L 待办读口：只列 pending、按 updated_at 倒序、表缺返空、短码解析（歧义/太短/不存在）。
 *   K 静态接线：worker 事件、event-bus union+map、app-event-channel 归类、main 装配、database 建表、
 *     relayTaskFields 补充注入。
 * 纪律：断言文案不含失败字形。
 */
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  RELAY_APPROVALS_DDL,
  RELAY_APPROVAL_STAGES,
  RELAY_CONFIRM_MODES,
  answerRelayClarify,
  askLocallyThenUpstream,
  decideRelayAccept,
  decideRelayComplete,
  gateAfterRun,
  gateBeforeRun,
  listPendingRelayApprovals,
  readRelayConfirmMode,
  relayApprovalSummary,
  relayApprovalTitle,
  requestAdminClarify,
  resolveRelayByCode,
  writeRelayConfirmMode,
} from '../apps/worker-ant-desktop/src/main/core/node-relay-approval.js';
import { startNodeRequestWorker, nodeRequestEventToLog } from '../apps/worker-ant-desktop/src/main/core/node-request-worker.js';
import { relayTaskFields } from '../apps/worker-ant-desktop/src/main/core/node-request-runner.js';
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

const root = path.join(__dirname, '..');
const read = (rel: string): string => fs.readFileSync(path.join(root, rel), 'utf-8');

function makeDb(): AnyDb {
  const db = new DatabaseSync(':memory:') as unknown as AnyDb;
  db.exec("CREATE TABLE wa_settings (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at TEXT DEFAULT (datetime('now')))");
  db.exec(RELAY_APPROVALS_DDL);
  return db;
}

function reqOf(over: Partial<AnsNodeRequest> = {}): AnsNodeRequest {
  return {
    id: 'req-12345678-abcd',
    category: 'code',
    payload: { title: '修登录超时', prompt: '请修复登录超时问题并跑测试' },
    requester_key_prefix: 'abcd1234',
    requester_node_id: 'node-A',
    target_node_id: 'node-B',
    status: 'assigned',
    result: null,
    question: null,
    answer: null,
    question_status: null,
    selection: null,
    progress: null,
    cancel_requested: false,
    ...over,
  } as AnsNodeRequest;
}

const NOW = Date.parse('2026-12-18T12:00:00.000Z');

console.log('\n【M】设置模式');
const db = makeDb();
eq(readRelayConfirmMode(db as never), 'off', 'M-1 缺省 off（不静默收紧存量）');
db.prepare("INSERT INTO wa_settings (key, value) VALUES ('node.relay_confirm_mode', 'bogus')").run();
eq(readRelayConfirmMode(db as never), 'off', 'M-2 非法值回落 off');
ok(writeRelayConfirmMode(db as never, 'full') === true && readRelayConfirmMode(db as never) === 'full', 'M-3 写 full 后读到 full');
ok(writeRelayConfirmMode(db as never, 'accept') === true && readRelayConfirmMode(db as never) === 'accept', 'M-4 写 accept 后读到 accept');
ok(writeRelayConfirmMode(db as never, 'nope') === false && readRelayConfirmMode(db as never) === 'accept', 'M-5 非法写被拒且原值不变');
ok(RELAY_CONFIRM_MODES.join(',') === 'off,accept,full', 'M-6 模式词表三态在册');

console.log('\n【G】接单/完成状态机');
const d1 = makeDb();
const r1 = reqOf({ id: 'acc-00000001' });
eq(gateBeforeRun(d1 as never, r1, 'off', { nowMs: NOW }).action, 'run', 'G-1 off 直接放行');
const b1 = gateBeforeRun(d1 as never, r1, 'accept', { nowMs: NOW });
ok(b1.action === 'wait' && b1.firstTime === true, 'G-2 accept 首次等待且 firstTime=true');
const b2 = gateBeforeRun(d1 as never, r1, 'accept', { nowMs: NOW + 1 });
ok(b2.action === 'wait' && b2.firstTime === false, 'G-3 再问仍等待且 firstTime=false');
eq(listPendingRelayApprovals(d1 as never).length, 1, 'G-4 待办读口列出 1 条');
const pending0 = listPendingRelayApprovals(d1 as never)[0]!;
ok(pending0.stage === 'accept' && pending0.shortCode === 'acc-0000' && pending0.title === '修登录超时'
  && pending0.requesterKeyPrefix === 'abcd1234' && pending0.summary.includes('修复登录超时'), 'G-5 行带派活方/类目/标题/摘要/短码');
eq(decideRelayAccept(d1 as never, 'acc-00000001', 'approved', '  先跑单测  ', NOW + 2).ok, true, 'G-6 批准成功（补充去空白）');
const b3 = gateBeforeRun(d1 as never, r1, 'accept', { nowMs: NOW + 3 });
ok(b3.action === 'run' && b3.supplement === '先跑单测', 'G-7 批准后放行且带补充说明');
eq(decideRelayAccept(d1 as never, 'acc-00000001', 'approved', 'x', NOW + 4).reason, 'not_pending', 'G-8 已决定行二次拒绝 not_pending');
const r2 = reqOf({ id: 'rej-00000002' });
gateBeforeRun(d1 as never, r2, 'accept', { nowMs: NOW });
ok(decideRelayAccept(d1 as never, 'rej-00000002', 'rejected', '本次不接', NOW + 5).ok, 'G-9 拒绝成功');
const bRej = gateBeforeRun(d1 as never, r2, 'accept', { nowMs: NOW + 6 });
ok(bRej.action === 'reject' && bRej.reason === '本次不接', 'G-10 拒绝后 gate 返 reject + 理由');
// 补充超长截断
const r3 = reqOf({ id: 'clip-00000003' });
gateBeforeRun(d1 as never, r3, 'accept', { nowMs: NOW });
decideRelayAccept(d1 as never, 'clip-00000003', 'approved', '长'.repeat(3000), NOW + 7);
const bClip = gateBeforeRun(d1 as never, r3, 'accept', { nowMs: NOW + 8 });
ok(bClip.action === 'run' && (bClip.supplement ?? '').length === 2000, 'G-11 补充截断 2000 字');

// full: afterRun
const d2 = makeDb();
const r4 = reqOf({ id: 'full-00000004' });
const outcomeDone = { status: 'done' as const, result: { taskId: 't-1', summary: '已修复' } };
eq(gateAfterRun(d2 as never, r4, outcomeDone, 'accept').action, 'report', 'G-12 accept 模式下完成直接回传');
const a1 = gateAfterRun(d2 as never, r4, outcomeDone, 'full', { nowMs: NOW });
ok(a1.action === 'hold' && a1.firstTime === true, 'G-13 full 完成先 hold');
const a2 = gateAfterRun(d2 as never, r4, outcomeDone, 'full', { nowMs: NOW + 1 });
ok(a2.action === 'hold' && a2.firstTime === false, 'G-14 再次 hold 且 firstTime=false');
const pendComplete = listPendingRelayApprovals(d2 as never)[0]!;
ok(pendComplete.stage === 'complete' && pendComplete.outcomeSummary === '已修复', 'G-15 待办含完成确认与结果摘要');
ok(decideRelayComplete(d2 as never, 'full-00000004', 'approved', '', NOW + 2).ok, 'G-16 交单成功');
const a3 = gateAfterRun(d2 as never, r4, outcomeDone, 'full', { nowMs: NOW + 3 });
ok(a3.action === 'report' && a3.outcome.status === 'done' && a3.outcome.result.taskId === 't-1', 'G-17 交单后回传原 outcome');
const r5 = reqOf({ id: 'ret-00000005' });
gateAfterRun(d2 as never, r5, { status: 'error', result: { taskId: 't-2', error: 'boom' } }, 'full', { nowMs: NOW });
decideRelayComplete(d2 as never, 'ret-00000005', 'rejected', '结果不完整', NOW + 4);
const aRej = gateAfterRun(d2 as never, r5, { status: 'error', result: { taskId: 't-2', error: 'boom' } }, 'full', { nowMs: NOW + 5 });
ok(aRej.action === 'report' && aRej.outcome.status === 'error'
  && aRej.outcome.result.error === 'admin_rejected_completion' && aRej.outcome.result.reason === '结果不完整'
  && aRej.outcome.result.taskId === 't-2', 'G-18 退回后回传 error(admin_rejected_completion) + 理由');
eq(gateAfterRun(d2 as never, reqOf({ id: 'cxl-00000006' }), { status: 'cancelled', result: {} }, 'full').action, 'report', 'G-19 cancelled 不经完成确认直接回传');
eq(decideRelayComplete(d2 as never, 'nope', 'approved').reason, 'not_pending', 'G-20 不存在的单 not_pending');

console.log('\n【W】worker 集成（假 io/runner/门）');
async function runWorkerScenario(mode: 'off' | 'accept' | 'full'): Promise<void> {
  const wdb = makeDb();
  if (mode !== 'off') writeRelayConfirmMode(wdb as never, mode);
  const req = reqOf({ id: `wrk-${mode}-000001` });
  let runnerCalls = 0;
  let lastSupplement: string | undefined;
  const reports: Array<{ id: string; report: { status: string; result?: Record<string, unknown> } }> = [];
  const events: Array<{ type: string; stage?: string }> = [];
  const worker = startNodeRequestWorker({
    nodeId: 'node-B',
    io: {
      list: async () => [req], // 模拟 ANS：直到 report 才从 assigned 消失
      report: async (id, report) => { reports.push({ id, report: report as never }); return {}; },
    },
    runner: (async (_req, _tools, _arch, _progress, _cancelled, runOpts) => {
      runnerCalls++;
      lastSupplement = runOpts?.supplement;
      return { status: 'done', result: { taskId: 't-w', summary: '完成' } };
    }) as never,
    gate: mode === 'off' ? undefined : {
      beforeRun: (r) => gateBeforeRun(wdb as never, r, readRelayConfirmMode(wdb as never), { nodeId: 'node-B' }),
      afterRun: (r, o) => gateAfterRun(wdb as never, r, o, readRelayConfirmMode(wdb as never), { nodeId: 'node-B' }),
    },
    onEvent: (e) => { events.push({ type: e.type, ...(e as { stage?: string }).stage ? { stage: (e as { stage?: string }).stage } : {} }); },
  });
  if (mode === 'off') {
    await worker.poll();
    ok(runnerCalls === 1 && reports.length === 1 && reports[0]!.report.status === 'done', `W-${mode}-1 无门/off 行为与旧版一致（跑 1 次、回传 1 次）`);
    return;
  }
  await worker.poll();
  ok(runnerCalls === 0 && reports.length === 0, `W-${mode}-1 ${mode} 首轮不跑不回报`);
  const pEv = events.filter((e) => e.type === 'node.request_pending_admin' && e.stage === 'accept');
  eq(pEv.length, 1, `W-${mode}-2 接单待确认事件恰好 1 次`);
  await worker.poll();
  eq(events.filter((e) => e.type === 'node.request_pending_admin' && e.stage === 'accept').length, 1, `W-${mode}-3 再轮不重复发 pending 事件`);
  eq(runnerCalls, 0, `W-${mode}-4 未批仍不跑`);
  decideRelayAccept(wdb as never, req.id, 'approved', '请附测试报告');
  await worker.poll();
  ok(runnerCalls === 1 && lastSupplement === '请附测试报告', `W-${mode}-5 批准后跑 1 次且补充传入 runner`);
  if (mode === 'accept') {
    ok(reports.length === 1 && reports[0]!.report.status === 'done', 'W-accept-6 回传 done');
    return;
  }
  // full: 跑完 hold，不回传
  eq(reports.length, 0, 'W-full-6 完成先 hold 不回报');
  eq(events.filter((e) => e.type === 'node.request_pending_admin' && e.stage === 'complete').length, 1, 'W-full-7 完成待确认事件 1 次');
  await worker.poll();
  eq(reports.length, 0, 'W-full-8 未交单仍不回报');
  decideRelayComplete(wdb as never, req.id, 'approved');
  await worker.poll();
  ok(reports.length === 1 && reports[0]!.report.status === 'done', 'W-full-9 交单后回传 done');
}

// 拒绝场景（accept）
async function runRejectScenario(): Promise<void> {
  const wdb = makeDb();
  writeRelayConfirmMode(wdb as never, 'accept');
  const req = reqOf({ id: 'wrk-rej-000001' });
  let runnerCalls = 0;
  let report: { status: string; result?: Record<string, unknown> } | null = null;
  const worker = startNodeRequestWorker({
    nodeId: 'node-B',
    io: {
      list: async () => (report ? [] : [req]),
      report: async (_id, r) => { report = r as never; return {}; },
    },
    runner: (async () => { runnerCalls++; return { status: 'done', result: {} }; }) as never,
    gate: {
      beforeRun: (r) => gateBeforeRun(wdb as never, r, readRelayConfirmMode(wdb as never), { nodeId: 'node-B' }),
      afterRun: (r, o) => gateAfterRun(wdb as never, r, o, readRelayConfirmMode(wdb as never), { nodeId: 'node-B' }),
    },
  });
  await worker.poll();
  decideRelayAccept(wdb as never, req.id, 'rejected', '不在职责内');
  await worker.poll();
  ok(runnerCalls === 0 && report !== null && report.status === 'cancelled'
    && report.result?.error === 'admin_rejected' && report.result?.reason === '不在职责内',
    'W-rej-1 拒绝后不跑并回传 cancelled(admin_rejected) + 理由');
}

async function runClarifyTests(): Promise<void> {
console.log('\n【C】澄清（本机管理员优先 + 超时回落）');
const cdb = makeDb();
const rClarify = reqOf({ id: 'clr-00000001' });
let clock = 1000;
const answerTimer = requestAdminClarify(cdb as never, rClarify.id, '用哪个数据库？', {
  timeoutMs: 500, pollMs: 100, now: () => clock,
  sleep: async (ms) => {
    clock += ms;
    if (clock === 1200) answerRelayClarify(cdb as never, rClarify.id, 'SQLite', clock);
  },
});
const pendingClarify = listPendingRelayApprovals(cdb as never);
ok(pendingClarify.length === 1 && pendingClarify[0]!.stage === 'clarify' && pendingClarify[0]!.question === '用哪个数据库？', 'C-1 提问落入待办（stage=clarify）');
const ansC = await answerTimer;
eq(ansC, 'SQLite', 'C-2 管理员答复后返回答案');
eq(listPendingRelayApprovals(cdb as never).length, 0, 'C-3 已答复不留在待办');
eq(answerRelayClarify(cdb as never, rClarify.id, 'again').reason, 'not_pending', 'C-4 已回答后再答 not_pending');
// 超时
const cdb2 = makeDb();
let clock2 = 1000;
const timeoutAns = await requestAdminClarify(cdb2 as never, 'clr-00000002', '问题', {
  timeoutMs: 300, pollMs: 100, now: () => clock2, sleep: async (ms) => { clock2 += ms; },
});
eq(timeoutAns, null, 'C-5 超时返回 null');
const timedRow = cdb2.prepare("SELECT decision, note FROM wa_relay_approvals WHERE request_id = 'clr-00000002' AND stage = 'clarify'").get() as { decision: string; note: string };
ok(timedRow.decision === 'rejected' && timedRow.note.includes('超时'), 'C-6 超时行置 rejected 并注明超时');
// askLocallyThenUpstream
const cdb3 = makeDb();
let upstreamCalls = 0;
const up = async () => { upstreamCalls++; return '上游答案'; };
const offAns = await askLocallyThenUpstream({ db: cdb3 as never, requestId: 'clr-00000003', question: 'q', timeoutMs: 100, askUpstream: up });
ok(offAns === '上游答案' && upstreamCalls === 1, 'C-7 off 模式直接问上游');
eq(listPendingRelayApprovals(cdb3 as never).length, 0, 'C-8 off 模式不落待办');
writeRelayConfirmMode(cdb3 as never, 'full');
let clock3 = 1000;
let pendingFired = 0;
const fullAns = await askLocallyThenUpstream({
  db: cdb3 as never, requestId: 'clr-00000004', question: 'q2', timeoutMs: 400, pollMs: 100,
  now: () => clock3,
  sleep: async (ms) => { clock3 += ms; if (clock3 === 1100) answerRelayClarify(cdb3 as never, 'clr-00000004', '本地答案', clock3); },
  onPending: () => { pendingFired++; },
  askUpstream: up,
});
ok(fullAns === '本地答案' && upstreamCalls === 1 && pendingFired === 1, 'C-9 full 模式本地答到则不打扰上游，且通知一次');
// full + 超时 ⇒ 回落上游
let clock4 = 1000;
const fallbackAns = await askLocallyThenUpstream({
  db: cdb3 as never, requestId: 'clr-00000005', question: 'q3', timeoutMs: 200, pollMs: 100,
  now: () => clock4, sleep: async (ms) => { clock4 += ms; }, askUpstream: up,
});
ok(fallbackAns === '上游答案' && upstreamCalls === 2, 'C-10 full 本地超时回落上游');

}

console.log('\n【L】待办读口与短码');
const ldb = makeDb();
eq(listPendingRelayApprovals(ldb as never).length, 0, 'L-1 空表返空');
const bare = new DatabaseSync(':memory:') as unknown as AnyDb;
eq(listPendingRelayApprovals(bare as never).length, 0, 'L-2 缺表返空不抛');
const lr1 = reqOf({ id: 'aaaa1111-0000-0000-0000-000000000001' });
const lr2 = reqOf({ id: 'aaaa2222-0000-0000-0000-000000000002' });
const lr3 = reqOf({ id: 'bbbb3333-0000-0000-0000-000000000003' });
gateBeforeRun(ldb as never, lr1, 'accept', { nowMs: NOW });
gateBeforeRun(ldb as never, lr2, 'accept', { nowMs: NOW + 10 });
gateBeforeRun(ldb as never, lr3, 'accept', { nowMs: NOW + 20 });
const listed = listPendingRelayApprovals(ldb as never);
ok(listed.length === 3 && listed[0]!.requestId.startsWith('bbbb'), 'L-3 按 updated_at 倒序列出');
ok(resolveRelayByCode(ldb as never, 'aaaa1').kind === 'ok' && resolveRelayByCode(ldb as never, 'aaaa').kind === 'ambiguous'
  && resolveRelayByCode(ldb as never, 'abc').kind === 'not_found' && resolveRelayByCode(ldb as never, 'cccc').kind === 'not_found',
  'L-4 短码解析：唯一/歧义/太短/不存在');
ok(resolveRelayByCode(ldb as never, 'aaaa1111。').kind === 'ok', 'L-5 末尾句号剥除后可解析');

console.log('\n【K】静态接线与注入');
const workerSrc = read('apps/worker-ant-desktop/src/main/core/node-request-worker.ts');
const runnerSrc = read('apps/worker-ant-desktop/src/main/core/node-request-runner.ts');
const mainSrc = read('apps/worker-ant-desktop/src/main/index.ts');
const busSrc = read('apps/worker-ant-desktop/src/main/core/event-bus.ts');
const chanSrc = read('apps/worker-ant-desktop/src/main/core/app-event-channel.ts');
const dbSrc = read('apps/worker-ant-desktop/src/main/database.ts');
const idSrc = read('apps/worker-ant-desktop/src/main/core/node-identity.ts');
const approvalSrc = read('apps/worker-ant-desktop/src/main/core/node-relay-approval.ts');
ok(workerSrc.includes("from './node-relay-approval.js'") && workerSrc.includes('opts.gate.beforeRun') && workerSrc.includes('opts.gate.afterRun') && workerSrc.includes('node.request_pending_admin'),
  'K-1 worker 接门并 emit pending_admin');
ok(workerSrc.includes('runner(req, face.tools, face.archetype, reportProgress, cancelProbe, supplement ? { supplement } : undefined)'),
  'K-2 补充经 runner 第 6 参传入');
ok(runnerSrc.includes('relayTaskFields(req, runOpts?.supplement)') && runnerSrc.includes('[本机管理员补充要求]'), 'K-3 runner 把补充拼入描述');
ok(mainSrc.includes('gateBeforeRun(gateDb') && mainSrc.includes('gateAfterRun(gateDb') && mainSrc.includes('askLocallyThenUpstream')
  && mainSrc.includes('gate: {'), 'K-4 main 装配门与澄清包装');
ok(new RegExp("'node\\.request_pending_admin'").test(busSrc) && busSrc.includes("'node.request_pending_admin': { aggregate_type: 'node_request'"),
  'K-5 event-bus union 与聚合映射同步');
ok(chanSrc.includes("'node.request_pending_admin': 'approval.needed'"), 'K-6 app-event-channel 归 approval.needed');
ok(dbSrc.includes('db.exec(RELAY_APPROVALS_DDL)'), 'K-7 database.ts 建表');
ok(idSrc.includes("relayConfirmMode: 'node.relay_confirm_mode'"), 'K-8 node-identity 键在册');
ok(!/from ['"]electron['"]|better-sqlite3/.test(approvalSrc), 'K-9 审批状态机零 electron 依赖');
const withSup = relayTaskFields(reqOf(), '先写测试');
ok(withSup.description.includes('[本机管理员补充要求]') && withSup.description.endsWith('先写测试'), 'K-10 relayTaskFields 注入补充段');
const noSup = relayTaskFields(reqOf());
ok(!noSup.description.includes('[本机管理员补充要求]'), 'K-11 无补充时描述逐字不变（不加空段）');
ok(relayTaskFields(reqOf(), '   ').description === noSup.description, 'K-12 空白补充不追加段');
ok(relayApprovalTitle(reqOf()).includes('修登录超时') && relayApprovalSummary(reqOf()).includes('修复登录超时'), 'K-13 标题/摘要口径');
ok(RELAY_APPROVAL_STAGES.join(',') === 'accept,clarify,complete', 'K-14 阶段词表三态在册');
const evLog = nodeRequestEventToLog({ type: 'node.request_pending_admin', requestId: 'x', category: 'code', requesterKeyPrefix: 'abcd1234', stage: 'accept' });
ok(evLog.type === 'node.request_pending_admin' && (evLog.data as { stage?: string }).stage === 'accept' && !('type' in evLog.data), 'K-15 事件落库映射透传 stage 且剔除 type');

async function asyncMain(): Promise<void> {
  await runClarifyTests();
  await runWorkerScenario('off');
  await runWorkerScenario('accept');
  await runWorkerScenario('full');
  await runRejectScenario();
  console.log(`\n[rr_zx_20261218_14_s4] ${pass} passed, ${fail} failed`);
  if (fail > 0) process.exit(1);
}
void asyncMain();
