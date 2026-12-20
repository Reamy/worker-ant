/**
 * zx_20261219_1 S3 受控复跑 —— 企业协同值守方式与协同面板节点设置。
 *
 * 判据（忠实于方案 zx_20261219_1 §S3）：
 *   V 单一词表：RELAY_CONFIRM_MODE_VIEWS 键集 === RELAY_CONFIRM_MODES；NODE_ROLE_DESC 键集 === NODE_ROLES；
 *     文案非空且各档不同；relayConfirmModeViews() 返回拷贝且顺序稳定。
 *   B 行为不变（两侧标本）：gateBeforeRun off/accept/full；gateAfterRun full hold / accept·off 直回；
 *     askLocallyThenUpstream off 直问上游、full 本地超时回落上游；读写 relay mode 缺省 off、非法拒绝。
 *   R 渲染接通：IPC getRelayConfirm 返回 views；PeersPage 渲染 views、无旧三态字面量；
 *     使用 NODE_ROLE_DESC；权重校验边界（0/10 合法，-1/11/NaN/空串非法）；当前生效仅经共享判据派生；
 *     节点设置分区文案在册。
 * 纪律：断言文案不含失败字形；不依赖真实墙钟；零网络。
 */
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  NODE_ROLE_DESC,
  NODE_ROLE_LABEL,
  NODE_ROLES,
  isDispatchable,
  type AnsNode,
} from '@worker-ant/shared-types';
import {
  RELAY_APPROVALS_DDL,
  RELAY_CONFIRM_MODES,
  RELAY_CONFIRM_MODE_VIEWS,
  askLocallyThenUpstream,
  decideRelayAccept,
  decideRelayComplete,
  gateAfterRun,
  gateBeforeRun,
  readRelayConfirmMode,
  relayConfirmModeViews,
  writeRelayConfirmMode,
  type RelayOutcomeLike,
} from '../apps/worker-ant-desktop/src/main/core/node-relay-approval.js';
import { NODE_WEIGHT_ERR, parseNodeWeightInput, nodeDispatchState } from '../apps/worker-ant-desktop/renderer/src/lib/node-view.js';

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

const mkDb = (): AnyDb => {
  const db = new DatabaseSync(':memory:') as unknown as AnyDb;
  db.exec("CREATE TABLE wa_settings (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at TEXT DEFAULT (datetime('now')))");
  db.exec(RELAY_APPROVALS_DDL);
  return db;
};

const reqOf = (id: string): AnsNodeRequest =>
  ({
    id, category: 'code', payload: { title: '修登录超时', prompt: '修登录超时' },
    requester_key_prefix: 'abcd1234', requester_node_id: 'node-A', target_node_id: 'node-B', status: 'assigned',
  }) as unknown as AnsNodeRequest;

async function main(): Promise<void> {
  console.log('\n【V】单一词表');
  {
    const viewKeys = Object.keys(RELAY_CONFIRM_MODE_VIEWS).sort();
    eq(JSON.stringify(viewKeys), JSON.stringify([...RELAY_CONFIRM_MODES].sort()), 'V-1 值守方式视图键集 === RELAY_CONFIRM_MODES');
    const views = relayConfirmModeViews();
    eq(JSON.stringify(views.map((v) => v.value)), JSON.stringify([...RELAY_CONFIRM_MODES]), 'V-2 relayConfirmModeViews 顺序与枚举一致');
    ok(views.every((v) => v.label.trim().length > 0 && v.summary.trim().length > 0 && v.description.trim().length > 0), 'V-3 三档 label/summary/description 均非空');
    eq(new Set(views.map((v) => v.label)).size, views.length, 'V-4 三档标签互不相同');
    ok(views[0]!.label === '无人值守' && views.some((v) => v.label.includes('有人值守') && v.value === 'accept') && views.some((v) => v.label.includes('全程确认') && v.value === 'full'),
      'V-5 无人值守 / 有人值守·接单前 / 有人值守·全程 三标签在册');
    ok(views.find((v) => v.value === 'off')!.description.includes('180') && views.find((v) => v.value === 'accept')!.description.includes('接单') && views.find((v) => v.value === 'full')!.description.includes('交单'),
      'V-6 说明写明真实边界（off 等待上限 / accept 接单前 / full 完成交单）');
    // 返回拷贝：改返回值不污染源
    views[0]!.label = '篡改';
    ok(RELAY_CONFIRM_MODE_VIEWS.off.label === '无人值守' && relayConfirmModeViews()[0]!.label === '无人值守', 'V-7 relayConfirmModeViews 返回安全拷贝');

    eq(JSON.stringify(Object.keys(NODE_ROLE_DESC).sort()), JSON.stringify([...NODE_ROLES].sort()), 'V-8 NODE_ROLE_DESC 键集 === NODE_ROLES');
    ok(Object.values(NODE_ROLE_DESC).every((d) => typeof d === 'string' && d.trim().length > 0) && new Set(Object.values(NODE_ROLE_DESC)).size === NODE_ROLES.length, 'V-9 角色说明非空且互不相同');
    ok(NODE_ROLE_DESC.primary.includes('派发') && NODE_ROLE_DESC.observer.includes('不接收派单') && NODE_ROLE_DESC.worker.includes('只接收派单'), 'V-10 角色说明与能力语义一致');
    ok(NODE_ROLE_LABEL.primary === '主节点' && NODE_ROLE_LABEL.worker === '工作节点' && NODE_ROLE_LABEL.observer === '观察者', 'V-11 既有角色人话名未漂');
  }

  console.log('\n【B】门禁行为不变（两侧标本）');
  {
    const db = mkDb();
    eq(readRelayConfirmMode(db as never), 'off', 'B-1 缺省模式仍为 off（不静默收紧存量）');
    ok(writeRelayConfirmMode(db as never, 'bogus') === false && readRelayConfirmMode(db as never) === 'off', 'B-2 非法模式拒绝且不改值');
    ok(writeRelayConfirmMode(db as never, 'full') === true && readRelayConfirmMode(db as never) === 'full', 'B-3 合法写入 full 可回读');

    const rOff = reqOf('off-0000-1111-2222-333333333333');
    eq(gateBeforeRun(db as never, rOff, 'off', { nowMs: 1000 }).action, 'run', 'B-4 off 直接接单（run）');

    const rAcc = reqOf('acc-0000-1111-2222-333333333333');
    const first = gateBeforeRun(db as never, rAcc, 'accept', { nowMs: 1000 });
    ok(first.action === 'wait' && first.firstTime === true, 'B-5 accept 首见 pending ⇒ wait');
    const second = gateBeforeRun(db as never, rAcc, 'accept', { nowMs: 2000 });
    ok(second.action === 'wait' && second.firstTime === false, 'B-6 accept 仍 pending ⇒ wait 且非首见');
    ok(decideRelayAccept(db as never, rAcc.id, 'approved', '先跑单测', 3000).ok, 'B-7 管理员接单并附补充');
    const run = gateBeforeRun(db as never, rAcc, 'accept', { nowMs: 4000 });
    ok(run.action === 'run' && run.supplement === '先跑单测', 'B-8 批准后放行且带补充说明');

    const rRej = reqOf('rej-0000-1111-2222-333333333333');
    gateBeforeRun(db as never, rRej, 'accept', { nowMs: 1000 });
    ok(decideRelayAccept(db as never, rRej.id, 'rejected', '不在职责内', 2000).ok, 'B-9 管理员拒单');
    const rej = gateBeforeRun(db as never, rRej, 'accept', { nowMs: 3000 });
    ok(rej.action === 'reject' && rej.reason === '不在职责内', 'B-10 拒绝后返回 reject 与原因');

    const done: RelayOutcomeLike = { status: 'done', result: { summary: '已修复' } };
    const rFull = reqOf('full-0000-1111-2222-333333333333');
    const afterOff = gateAfterRun(db as never, rFull, done, 'off', { nowMs: 1000 });
    ok(afterOff.action === 'report', 'B-11 off 完成直接回传');
    const afterAcc = gateAfterRun(db as never, rFull, done, 'accept', { nowMs: 1000 });
    ok(afterAcc.action === 'report', 'B-12 accept 完成直接回传');
    const afterFull = gateAfterRun(db as never, rFull, done, 'full', { nowMs: 1000 });
    ok(afterFull.action === 'hold' && afterFull.firstTime === true, 'B-13 full 完成先 hold 待交单');
    ok(decideRelayComplete(db as never, rFull.id, 'approved', '', 2000).ok, 'B-14 管理员交单');
    const afterFull2 = gateAfterRun(db as never, rFull, done, 'full', { nowMs: 3000 });
    ok(afterFull2.action === 'report' && afterFull2.outcome.status === 'done', 'B-15 交单后回传原 outcome');
    const rBack = reqOf('back-0000-1111-2222-333333333333');
    gateAfterRun(db as never, rBack, done, 'full', { nowMs: 1000 });
    ok(decideRelayComplete(db as never, rBack.id, 'rejected', '结果不完整', 2000).ok, 'B-16 管理员退回');
    const afterBack = gateAfterRun(db as never, rBack, done, 'full', { nowMs: 3000 });
    ok(afterBack.action === 'report' && afterBack.outcome.status === 'error' && (afterBack.outcome.result as { error?: string }).error === 'admin_rejected_completion',
      'B-17 退回回传 error/admin_rejected_completion');
  }
  {
    const db = mkDb();
    let upstreamCalls = 0;
    // off：不先问本机，直接问上游
    writeRelayConfirmMode(db as never, 'off');
    const offAns = await askLocallyThenUpstream({
      db: db as never, requestId: 'q-off', question: '用哪个库？', timeoutMs: 1,
      askUpstream: async () => { upstreamCalls++; return '上游答复'; },
      now: () => 0, sleep: async () => {},
    });
    ok(offAns === '上游答复' && upstreamCalls === 1, 'B-18 off 提问直接问上游');
    // full：先问本机（无人答⇒超时 null）再回落上游
    writeRelayConfirmMode(db as never, 'full');
    let pendingNotified = 0;
    let t = 0;
    const fullAns = await askLocallyThenUpstream({
      db: db as never, requestId: 'q-full', question: '用哪个库？', timeoutMs: 2, pollMs: 1,
      onPending: () => { pendingNotified++; },
      askUpstream: async () => { upstreamCalls++; return '上游兜底'; },
      now: () => { t += 1; return t; }, sleep: async () => {},
    });
    ok(pendingNotified === 1 && upstreamCalls === 2 && fullAns === '上游兜底', 'B-19 full 先问本机（通知待确认），本地超时回落上游');
  }

  console.log('\n【R】渲染接通与校验（两侧标本）');
  {
    eq(parseNodeWeightInput('0').ok, true, 'R-1 权重 0 合法（表示不参与协同）');
    eq(parseNodeWeightInput('10').ok, true, 'R-2 权重 10 合法');
    eq(parseNodeWeightInput('2.5').ok ? (parseNodeWeightInput('2.5') as { value: number }).value : -1, 2.5, 'R-3 权重小数合法');
    for (const bad of ['-1', '11', 'abc', '', '  ']) {
      const r = parseNodeWeightInput(bad);
      ok(r.ok === false && r.reason === NODE_WEIGHT_ERR, `R-4 非法权重「${bad}」被拒并给出统一文案`);
    }
    const now = 100_000;
    const seen = new Date(now - 1000).toISOString();
    const base = { participate: true, weight: 5, last_seen_at: seen } as Pick<AnsNode, 'role' | 'participate' | 'weight' | 'last_seen_at'>;
    ok(nodeDispatchState({ ...base, role: 'primary' }, now).dispatchable === true && nodeDispatchState({ ...base, role: 'primary' }, now).label === '可派单', 'R-5 在线主节点/工作节点可派单');
    ok(nodeDispatchState({ ...base, role: 'observer' }, now).label === '不派单（观察者只分不接）', 'R-6 观察者在线 ⇒ 不派单且说明原因');
    ok(nodeDispatchState({ ...base, role: 'worker', participate: false }, now).label === '不派单（未开启接收派单）', 'R-7 参与关闭 ⇒ 不派单且说明原因');
    ok(nodeDispatchState({ ...base, role: 'worker', weight: 0 }, now).label === '不派单（权重为 0）', 'R-8 权重 0 ⇒ 不派单且说明原因');
    ok(nodeDispatchState({ ...base, role: 'worker', last_seen_at: new Date(now - 10 * 60_000).toISOString() }, now).label === '离线（不可派）', 'R-9 离线 ⇒ 离线（不可派）');
    ok(isDispatchable({ role: 'observer', participate: true, weight: 5 }) === false && isDispatchable({ role: 'worker', participate: true, weight: 0 }) === false,
      'R-10 共享判据 isDispatchable 仍与展示一致');
  }
  {
    const peers = read('apps/worker-ant-desktop/renderer/src/pages/PeersPage.tsx');
    ok(peers.includes('relayViews.map') && peers.includes('v.label') && peers.includes('v.summary') && peers.includes('v.description'),
      'R-11 PeersPage 渲染 IPC 下发的值守方式 views');
    ok(!peers.includes('不拦截（默认）') && !peers.includes('接单前问我') && !peers.includes('接单/提问/完成都问我'),
      'R-12 PeersPage 不再写第二份值守方式字面量表（旧标签已移除）');
    ok(peers.includes('NODE_ROLE_DESC[role]') && peers.includes('NODE_ROLE_DESC[node.role]'), 'R-13 PeersPage 使用共享角色说明');
    ok(peers.includes('parseNodeWeightInput(weight)') && peers.includes('if (!parsedWeight.ok)'), 'R-14 保存前调用权重校验，非法不发 PATCH');
    ok(peers.includes('nodeDispatchState(node, nowMs)') && peers.includes('dispatchState.label'), 'R-15 当前生效预览由共享判据派生');
    ok(peers.includes('节点档位') && peers.includes('同步到协同网络') && peers.includes('本机协同设置') && peers.includes('值守方式') && peers.includes('企业场景'),
      'R-16 节点设置两分区、值守方式与企业场景说明在册');
    ok(peers.includes('getRelayConfirm()') && peers.includes('setRelayConfirm(mode)'), 'R-17 值守方式读写仍走既有 IPC');
    const nv = read('apps/worker-ant-desktop/renderer/src/lib/node-view.ts');
    ok(/function nodeDispatchState[\s\S]{0,600}isNodeOnline\(node\.last_seen_at, nowMs\)[\s\S]{0,400}isDispatchable\(node\)/.test(nv),
      'R-18 nodeDispatchState 调用共享 isNodeOnline + isDispatchable（不复制判据）');
    const nodesIpc = read('apps/worker-ant-desktop/src/main/ipc/nodes.ipc.ts');
    ok(nodesIpc.includes('views: relayConfirmModeViews()') && nodesIpc.includes('relayConfirmModeViews'), 'R-19 nodes:getRelayConfirm 返回 views');
    const rIpc = read('apps/worker-ant-desktop/renderer/src/lib/ipc.ts');
    ok(rIpc.includes('RelayConfirmModeView') && rIpc.includes('views: RelayConfirmModeView[]'), 'R-20 渲染层 IPC 类型含 views');
    const shared = read('packages/shared-types/src/nodes.ts');
    ok(shared.includes('NODE_ROLE_DESC') && shared.includes('主节点：既能派发任务'), 'R-21 角色说明落共享真源');
    const relayCore = read('apps/worker-ant-desktop/src/main/core/node-relay-approval.ts');
    ok(relayCore.includes('RELAY_CONFIRM_MODE_VIEWS') && relayCore.includes('relayConfirmModeViews'), 'R-22 值守方式词表落 main 单源');
  }

  console.log(`\n[rr_zx_20261219_1_s3] ${pass} passed, ${fail} failed`);
  if (fail > 0) process.exit(1);
}
void main();
