/**
 * zx_20261129_4「意·岗」——受控回归（A 组：自然语言意图与可托付编排）。
 *
 * 本批钉住 A1–A3：
 *   A1 协议：`home.ask` 在册、逐项枚举、自由文本长度上限、多余键不入计划。
 *   A2 解析：规则优先（感受 / 类目+动作 / 离家 / 房间推断），规则不成才走模型，模型步骤按台账 + K-6 复核。
 *   A3 风险：单设备低风险；多设备 / 跨房间 / 超步数 / 高危品类 / 台账查不到 ⇒ 高风险（两只标本）。
 *   S  钉：构建钉、本轮方案在册、静态接线（协议 + 解析链）。
 *
 * 纪律：零网络 / 零墙钟 / 夹具按生产初始化顺序；断言文案不含失败字形；不写"只为下一轮"的字面量。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { checkBuildPins } from './lib/rr-pins.js';
import { withImSubareas } from './lib/rr-im-surface.js';
import {
  approveIntentPlan,
  rejectIntentPlan,
  reclaimExpiredApprovals,
  resolveAwaitingApprovalByCode,
} from '../apps/worker-ant-desktop/src/main/core/intent-plans.js';
import {
  buildIntentApprovalNotice,
  formatIntentApprovalList,
  parseIntentApprovalCommand,
} from '../apps/worker-ant-desktop/src/main/core/im/intent-approval.js';
import {
  HOME_ASK_INTENT,
  HOME_AWAY_INTENT,
  HOME_COMFORT_INTENT,
  intentNames,
  publicIntents,
  validateIntent,
} from '../apps/worker-ant-desktop/src/main/core/intent-protocol.js';
import {
  askFailureMessage,
  detectAskClassActions,
  detectAskFeeling,
  homeComfortRoleOf,
  inferRoomFromText,
  planHomeAsk,
  resolveAskIntent,
} from '../apps/worker-ant-desktop/src/main/core/home-intent.js';
import {
  DEVICE_KIND_CLASSES,
  DEVICE_KIND_CLASS_LABELS,
  deviceKindClassOf,
  kindClassOf,
} from '../apps/worker-ant-desktop/src/main/core/device-kind.js';
import { deriveDeviceKind } from '../apps/worker-ant-desktop/src/main/core/device-discovery.js';
import {
  classifyIntentRisk,
  describeIntentRisk,
  INTENT_RISK_MAX_STEPS,
} from '../apps/worker-ant-desktop/src/main/core/intent-risk.js';
import type { AnsDevice } from '../apps/worker-ant-desktop/src/main/core/device-registry.js';

let pass = 0;
let fail = 0;
function ok(cond: boolean, label: string, detail?: string): void {
  if (cond) { pass++; console.log(`  PASS ${label}${detail ? ` — ${detail}` : ''}`); }
  else { fail++; console.error(`  FAIL ${label}${detail ? ` — ${detail}` : ''}`); }
}
function eq(actual: unknown, expect: unknown, label: string): void {
  const a = JSON.stringify(actual); const e = JSON.stringify(expect);
  ok(a === e, label, `${a} vs ${e}`);
}

const root = path.join(__dirname, '..');
const A = 'apps/worker-ant-desktop';
const RD = (rel: string): string => fs.readFileSync(path.join(root, rel), 'utf-8');

/* ── 夹具（只造判据真正读到的字段）────────────────────────────────────────── */

function dev(p: {
  id: string; name: string; room: string; kind: string; kind_class: string;
  authorized?: boolean; controllable?: boolean; online?: boolean | null; alias?: string;
}): AnsDevice {
  return {
    id: p.id,
    name: p.name,
    alias: p.alias ?? '',
    room: p.room,
    kind: p.kind,
    kind_class: p.kind_class,
    protocol: 'mqtt',
    address: '',
    port: null,
    capabilities: [],
    controllable: p.controllable ?? true,
    authorized: p.authorized ?? true,
    status: null,
    desired: null,
    online: p.online === undefined ? true : p.online,
    first_seen: '',
    last_seen: '',
  };
}

/** 一间客厅的三件套（空调/窗帘/灯）+ 一间卧室的灯。 */
function homeDevices(): AnsDevice[] {
  return [
    dev({ id: 'd-ac', name: '客厅空调', room: '客厅', kind: 'climate', kind_class: 'aircon' }),
    dev({ id: 'd-curtain', name: '客厅窗帘', room: '客厅', kind: 'cover', kind_class: 'curtain' }),
    dev({ id: 'd-light', name: '客厅灯', room: '客厅', kind: 'light', kind_class: 'light' }),
    dev({ id: 'd-bed-light', name: '卧室灯', room: '卧室', kind: 'light', kind_class: 'light' }),
  ];
}

/* ── S｜构建钉 / 方案在册 / 静态接线 ──────────────────────────────────────── */

function sectionS(): void {
  console.log('\n【S】构建钉与静态接线');
  checkBuildPins(ok);
  const proto = RD(`${A}/src/main/core/intent-protocol.ts`);
  ok(proto.includes("HOME_ASK_INTENT = 'home.ask'"), 'S1 协议在册 home.ask');
  const home = RD(`${A}/src/main/core/home-intent.ts`);
  ok(home.includes('export function planHomeAsk') && home.includes('export async function resolveAskIntent'),
    'S2 解析链有 planHomeAsk 与 resolveAskIntent');
  ok(home.includes('input.intent === HOME_ASK_INTENT'), 'S3 总解析链 dispatch 到 home.ask');
  const risk = RD(`${A}/src/main/core/intent-risk.ts`);
  ok(risk.includes('export function classifyIntentRisk'), 'S4 风险分级模块在册');
}

/* ── A1｜协议 ───────────────────────────────────────────────────────────── */

function sectionA1(): void {
  console.log('\n【A1】协议：home.ask 在册与形状校验');
  eq(intentNames(), [HOME_COMFORT_INTENT, HOME_AWAY_INTENT, HOME_ASK_INTENT], 'A1-1 意图词表逐项枚举三条');
  ok(publicIntents().some((i) => i.id === HOME_ASK_INTENT), 'A1-2 门外可见清单含 home.ask');

  const good = validateIntent({ intent: HOME_ASK_INTENT, params: { text: '客厅有点热' } });
  ok(good.ok && good.params.text === '客厅有点热', 'A1-3 正标本：text 原样通过');

  const tooLong = validateIntent({ intent: HOME_ASK_INTENT, params: { text: 'x'.repeat(501) } });
  ok(!tooLong.ok && tooLong.body.errors?.some((e) => e.includes('超长')), 'A1-4 text 超 500 字 ⇒ invalid_params（上限生效）');

  const missing = validateIntent({ intent: HOME_ASK_INTENT, params: { room: '客厅' } });
  ok(!missing.ok && missing.body.errors?.some((e) => e.includes('text')), 'A1-5 缺 text ⇒ invalid_params');

  const extra = validateIntent({ intent: HOME_ASK_INTENT, params: { text: '开灯', secret: 'x' } });
  ok(!extra.ok && extra.body.errors?.some((e) => e.includes('secret')), 'A1-6 多余键 ⇒ invalid_params（严格拒绝，不进入计划）');

  const old = validateIntent({ intent: HOME_COMFORT_INTENT, params: { room: '客厅', feeling: 'hot' } });
  ok(old.ok, 'A1-7 旧意图 home.comfort 不受影响');
  ok(intentNames().includes(HOME_AWAY_INTENT), 'A1-8 旧意图 home.away 仍在册');
}

/* ── A2｜解析：规则优先 + 模型兜底 ─────────────────────────────────────── */

async function sectionA2(): Promise<void> {
  console.log('\n【A2】解析：规则优先、模型兜底、复用 K-6');
  const devices = homeDevices();

  eq(detectAskFeeling('客厅有点热'), 'hot', 'A2-1 感受识别：热');
  eq(detectAskFeeling('好冷'), 'cold', 'A2-2 感受识别：冷');
  eq(detectAskFeeling('把灯打开'), null, 'A2-3 没有感受词就不硬套感受');
  eq(detectAskClassActions('把客厅灯关了'), [{ role: 'light', action: 'turn_off' }], 'A2-4 类目+动作：关灯');
  eq(detectAskClassActions('拉开客厅窗帘'), [{ role: 'curtain', action: 'open' }], 'A2-5 类目+动作：拉开窗帘');
  eq(inferRoomFromText(devices, '客厅有点热'), '客厅', 'A2-6 从句子推断房间（用台账房间名精确匹配）');
  eq(inferRoomFromText(devices, '随便说点什么'), '', 'A2-7 推断不出就如实空串');

  const hot = planHomeAsk(devices, '客厅', '客厅有点热');
  ok(hot.ok, 'A2-8 规则：客厅有点热 ⇒ 可执行计划');
  if (hot.ok) {
    const names = hot.steps.map((s) => s.call_name);
    ok(names.includes('客厅空调') && names.includes('客厅窗帘'), 'A2-9 舒适规则命中空调与窗帘', names.join('、'));
    ok(!names.includes('卧室灯'), 'A2-10 不越出房间');
  }

  const lightOff = planHomeAsk(devices, '客厅', '把客厅灯关了');
  ok(lightOff.ok && lightOff.steps.some((s) => s.call_name === '客厅灯' && s.action === 'turn_off'),
    'A2-11 类目动作：关灯落到客厅灯');

  const away = planHomeAsk(devices, '', '我出门了');
  ok(away.ok && away.steps.some((s) => s.call_name === '客厅灯' && s.action === 'turn_off'),
    'A2-12 离家规则：关灯');

  const unauth = [dev({ id: 'x', name: '客厅灯', room: '客厅', kind: 'light', kind_class: 'light', authorized: false })];
  const denied = planHomeAsk(unauth, '客厅', '把灯关了');
  ok(!denied.ok && (denied.skipped ?? []).some((s) => s.call_name === '客厅灯'), 'A2-13 未授权设备进 skipped，不静默丢');

  // 异步解析：房间推断 + 规则成功。
  const deps = { listDevices: () => devices };
  const r1 = await resolveAskIntent({ intent: HOME_ASK_INTENT, params: { text: '客厅有点热' } }, deps);
  ok(r1.ok && r1.source === 'rule', 'A2-14 异步解析：句子自带房间 ⇒ 规则成功');

  const r2 = await resolveAskIntent({ intent: HOME_ASK_INTENT, params: { text: '随便说点什么' } }, deps);
  ok(!r2.ok && r2.reason === 'room_required', 'A2-15 推断不出房间 ⇒ room_required（不猜）');

  const r3 = await resolveAskIntent({ intent: HOME_ASK_INTENT, params: { text: '客厅随便说点什么' } }, deps);
  ok(!r3.ok && r3.reason === 'no_rule_match', 'A2-16 有房间但规则排不出 ⇒ no_rule_match（无模型时不假装）');

  const r4 = await resolveAskIntent(
    { intent: HOME_ASK_INTENT, params: { text: '客厅随便说点什么' } },
    { ...deps, askModelPlan: async () => ({ ok: true, steps: [{ call_name: '客厅灯', action: 'turn_on' }] }) },
  );
  ok(r4.ok && r4.source === 'model' && r4.steps[0]!.call_name === '客厅灯', 'A2-17 规则不成 ⇒ 模型兜底补一手');

  const r5 = await resolveAskIntent(
    { intent: HOME_ASK_INTENT, params: { text: '客厅随便说点什么' } },
    { ...deps, askModelPlan: async () => ({ ok: true, steps: [{ call_name: '不存在的设备', action: 'turn_on' }] }) },
  );
  ok(!r5.ok && (r5.skipped ?? []).some((s) => s.call_name === '不存在的设备'), 'A2-18 模型编造设备 ⇒ 略过并记因，不执行');

  ok(askFailureMessage('room_required').includes('房间'), 'A2-19 失败原因有可行动的人话');
  sectionA3();
}

/* ── A3｜风险分级 ───────────────────────────────────────────────────────── */

function sectionA3(): void {
  console.log('\n【A3】风险分级：低/高两只标本');
  const devices = homeDevices();
  const one = classifyIntentRisk([{ call_name: '客厅灯', action: 'turn_off' }], devices);
  eq(one.level, 'low', 'A3-1 单设备单房间 ⇒ 低风险');

  const two = classifyIntentRisk([
    { call_name: '客厅灯', action: 'turn_off' },
    { call_name: '客厅空调', action: 'turn_off' },
  ], devices);
  ok(two.level === 'high' && two.reasons.includes('multi_device'), 'A3-2 两台设备 ⇒ 高风险（multi_device）');

  const cross = classifyIntentRisk([
    { call_name: '客厅灯', action: 'turn_off' },
    { call_name: '卧室灯', action: 'turn_off' },
  ], devices);
  ok(cross.level === 'high' && cross.reasons.includes('cross_room'), 'A3-3 跨房间 ⇒ 高风险（cross_room）');

  const many = Array.from({ length: INTENT_RISK_MAX_STEPS + 1 }, () => ({ call_name: '客厅灯', action: 'turn_on' }));
  ok(classifyIntentRisk(many, devices).reasons.includes('too_many_steps'), 'A3-4 超步数 ⇒ 高风险（too_many_steps）');

  const lockDevices = [dev({ id: 'l', name: '大门锁', room: '客厅', kind: 'lock', kind_class: 'lock' })];
  ok(classifyIntentRisk([{ call_name: '大门锁', action: 'turn_on' }], lockDevices).reasons.includes('high_risk_device'),
    'A3-5 高危品类 ⇒ 高风险（即便计划里有它）');

  const unresolved = classifyIntentRisk([{ call_name: '查无此设备', action: 'turn_on' }], devices);
  ok(unresolved.level === 'high' && unresolved.reasons.includes('unresolved_device'), 'A3-6 台账查不到 ⇒ 高风险（保守）');

  ok(describeIntentRisk(two).includes('多台设备'), 'A3-7 人话说明可用（面板/IM 共用）');
}

/* ── A4/A5｜计划状态机 / 二次确认 / 幂等 / 审计 / IM ─────────────────────── */

async function sectionA45(): Promise<void> {
  console.log('\n【A4/A5】二次确认、幂等、审批窗与 IM 解析');
  // IM 命令解析（纯函数）
  eq(parseIntentApprovalCommand('同意执行 123456'), { kind: 'allow_intent', code: '123456' }, 'A4-1 解析「同意执行 <码>」');
  eq(parseIntentApprovalCommand('拒绝执行 654321'), { kind: 'deny_intent', code: '654321' }, 'A4-2 解析「拒绝执行 <码>」');
  eq(parseIntentApprovalCommand('待确认计划'), { kind: 'list_intents' }, 'A4-3 解析「待确认计划」');
  ok(parseIntentApprovalCommand('今天天气不错') === null, 'A4-4 闲聊不冒充命令');
  ok(formatIntentApprovalList([]).includes('没有待确认'), 'A4-5 空清单如实说没有');

  const { initDatabase } = await import('../apps/worker-ant-desktop/src/main/database.js');
  const { createExternalCapabilityPort } = await import('../apps/worker-ant-desktop/src/main/core/external-calls.js');
  const { getDevice, listDevices, resolveDeviceByName } = await import('../apps/worker-ant-desktop/src/main/core/device-registry.js');
  const { parseGrant } = await import('../apps/worker-ant-desktop/src/main/core/external-grant.js');
  const { LICENSE_SETTING_KEYS } = await import('../apps/worker-ant-desktop/src/main/core/license.js');

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'rr-zx-20261129-4-'));
  const db = initDatabase(path.join(tmp, 'db'));
  try {
    db.prepare('INSERT OR REPLACE INTO wa_settings (key, value) VALUES (?, ?)').run(LICENSE_SETTING_KEYS.trialStartedAt, new Date().toISOString());
    const insDev = db.prepare(`INSERT INTO wa_devices
      (id, name, kind, kind_class, protocol, address, capabilities_json, controllable, authorized, status_json, room)
      VALUES (?, ?, ?, ?, 'mqtt', ?, ?, 1, 1, '{}', ?)`);
    insDev.run('d-light', '客厅灯', 'light', 'light', 'mqtt://light', JSON.stringify(['turn_on', 'turn_off']), '客厅');
    insDev.run('d-ac', '客厅空调', 'climate', 'aircon', 'mqtt://ac', JSON.stringify(['turn_on', 'turn_off', 'set_temperature']), '客厅');
    db.prepare(`INSERT INTO wa_external_terminals
      (id, name, status, pair_code, capabilities_json, approved_at, scope_json, rate_json, linkage_allowed)
      VALUES ('t1', '终端一', 'approved', '123456', ?, datetime('now'), ?, '{}', 1)`)
      .run(JSON.stringify(['intent_control']), JSON.stringify({ mode: 'all', devices: [], rooms: [], kinds: [] }));

    const calls: Array<{ name?: string; action: string }> = [];
    let planner: (input: unknown) => { ok: true; steps: Array<{ call_name: string; action: string; args?: Record<string, unknown> }>; skipped: never[] } = () => ({
      ok: true, steps: [{ call_name: '客厅灯', action: 'turn_on' }], skipped: [],
    });
    const port = createExternalCapabilityPort(db as never, {
      listDevices: () => listDevices(db),
      getGrant: (id) => parseGrant(db.prepare('SELECT * FROM wa_external_terminals WHERE id = ?').get(id) as never),
      resolveDevice: ({ deviceId, name }) => {
        if (deviceId) return getDevice(db, deviceId);
        const r = resolveDeviceByName(db, String(name ?? ''));
        return r.ok ? r.device : null;
      },
      resolveIntentSteps: (input) => planner(input),
      controlDevice: async (inner) => {
        calls.push({ name: inner.name, action: inner.action });
        return { ok: true, deviceId: inner.deviceId ?? '', action: inner.action, result: 'ok' };
      },
    });

    // 低风险：直行
    const low = await port.resolveIntent('t1', ['intent_control'], { intent: 'home.ask', params: { text: '把客厅灯关了', request_id: 'rq-1' } });
    eq(low.status, 200, 'A4-6 低风险 resolve 200');
    const lowBody = low.body as { planId: string };
    ok(!!lowBody.planId, 'A4-7 低风险已落计划');

    // 幂等：同 request_id 回同一计划、计划数不增
    const low2 = await port.resolveIntent('t1', ['intent_control'], { intent: 'home.ask', params: { text: '把客厅灯关了', request_id: 'rq-1' } });
    eq((low2.body as { planId: string }).planId, lowBody.planId, 'A4-8 同 request_id 回同一计划');
    eq((db.prepare("SELECT COUNT(*) n FROM wa_intent_plans WHERE request_id = 'rq-1'").get() as { n: number }).n, 1, 'A4-9 幂等不重复建计划');

    const ex1 = await port.executeIntent('t1', ['intent_control'], { planId: lowBody.planId });
    eq(ex1.status, 200, 'A4-10 低风险可直接执行');
    eq((ex1.body as { status: string }).status, 'executed', 'A4-11 低风险执行成功');
    eq(calls.length, 1, 'A4-12 执行真的传导到设备（零次 vs 一次）');

    // 高风险：多设备 ⇒ awaiting_approval
    planner = () => ({
      ok: true,
      steps: [{ call_name: '客厅灯', action: 'turn_on' }, { call_name: '客厅空调', action: 'set_temperature', args: { temperature: 26 } }],
      skipped: [],
    });
    const high = await port.resolveIntent('t1', ['intent_control'], { intent: 'home.ask', params: { text: '客厅有点热，开灯', request_id: 'rq-2' } });
    eq(high.status, 202, 'A4-13 高风险 resolve 202');
    const hb = high.body as { planId: string; approvalRequired: boolean; approvalCode: string; risk: { reasons: string[] } };
    ok(hb.approvalRequired === true && /^\d{6}$/.test(hb.approvalCode), 'A4-14 回 6 位审批码');
    ok(hb.risk.reasons.includes('multi_device'), 'A4-15 风险理由含 multi_device');
    ok(buildIntentApprovalNotice(
      db.prepare('SELECT * FROM wa_intent_plans WHERE id = ?').get(hb.planId) as never,
      { level: 'high', reasons: ['multi_device'] }, 600,
    ).includes(hb.approvalCode), 'A4-16 推送文案含审批码');

    const ex2 = await port.executeIntent('t1', ['intent_control'], { planId: hb.planId });
    eq(ex2.status, 409, 'A4-17 未批准不可执行');
    eq((ex2.body as { error: string }).error, 'plan_awaiting_approval', 'A4-18 未批准拒因可读');

    eq(approveIntentPlan(db as never, hb.planId, '000000').ok, false, 'A4-19 错码不能批');
    ok(approveIntentPlan(db as never, hb.planId, hb.approvalCode).ok, 'A4-20 对码可批');
    const ex3 = await port.executeIntent('t1', ['intent_control'], { planId: hb.planId });
    eq(ex3.status, 200, 'A4-21 批准后可执行');
    eq((ex3.body as { status: string }).status, 'executed', 'A4-22 批准后执行成功');

    // 拒绝：不可执行
    const h2 = await port.resolveIntent('t1', ['intent_control'], { intent: 'home.ask', params: { text: '都打开', request_id: 'rq-3' } });
    const hb2 = h2.body as { planId: string; approvalCode: string };
    ok(rejectIntentPlan(db as never, hb2.planId, hb2.approvalCode).ok, 'A4-23 拒绝成功');
    const ex4 = await port.executeIntent('t1', ['intent_control'], { planId: hb2.planId });
    eq(ex4.status, 409, 'A4-24 拒绝后不可执行');
    eq((ex4.body as { error: string }).error, 'plan_rejected', 'A4-25 拒绝拒因可读');

    // 审批窗过期：惰性收口为 rejected，按码查不到
    const h3 = await port.resolveIntent('t1', ['intent_control'], { intent: 'home.ask', params: { text: '再开一次', request_id: 'rq-4' } });
    const hb3 = h3.body as { planId: string; approvalCode: string };
    db.prepare("UPDATE wa_intent_plans SET approval_expires_at = '2000-01-01 00:00:00' WHERE id = ?").run(hb3.planId);
    ok(reclaimExpiredApprovals(db as never, new Date()) >= 1, 'A4-26 过期审批被收口');
    eq((db.prepare('SELECT status FROM wa_intent_plans WHERE id = ?').get(hb3.planId) as { status: string }).status, 'rejected', 'A4-27 过期计划落 rejected');
    eq(resolveAwaitingApprovalByCode(db as never, hb3.approvalCode), null, 'A4-28 过期后按码查不到');

    // 静态接线
    const ipc = RD(`${A}/src/main/ipc/external.ipc.ts`);
    ok(ipc.includes("'external:intentPending'") && ipc.includes("'external:intentApprove'") && ipc.includes("'external:intentReject'"),
      'A4-29 桌面 IPC 三个口在册');
    const router = RD(`${A}/src/main/services/im-router.ts`);
    ok(router.includes('handleIntentApprovalReply') && router.includes('intent_approval'),
      'A4-30 IM 路由接了二次确认');
    const idx = RD(`${A}/src/main/index.ts`);
    ok(idx.includes('onApprovalRequired') && idx.includes('buildIntentApprovalNotice'),
      'A4-31 装配层推 IM 通知');
    // S_final（zx_20261211_5）：路由词表已随会话区搬进 `components/im/`（S7 拆分）——按"页面 + 子区"合计判。
    const imPage = withImSubareas(RD(`${A}/renderer/src/pages/IMPage.tsx`));
    ok(imPage.includes("intent_approval: '设备计划确认'"), 'A4-32 路由词表第二落点已补');
  } finally {
    try { db.close(); } catch { /* ignore */ }
  }
}

/* ── A6｜界面：说一句 + 待确认计划 ───────────────────────────────────────── */

function sectionA6(): void {
  console.log('\n【A6】界面接线（设备页「说一句」/ 收件箱「待确认的设备计划」）');
  const devPage = RD(`${A}/renderer/src/pages/DevicesPage.tsx`);
  ok(devPage.includes("label: '说一句'") && devPage.includes("'home.ask'") && devPage.includes('text.trim()'),
    'A6-1 设备页有「说一句」场景并提交 text');
  const inbox = RD(`${A}/renderer/src/pages/InboxPage.tsx`);
  ok(inbox.includes('待确认的设备计划') && inbox.includes('intentPending') && inbox.includes('intentApprove'),
    'A6-2 收件箱有待确认区与批准口');
  const ipc = RD(`${A}/renderer/src/lib/ipc.ts`);
  ok(ipc.includes("'external:intentPending'") && ipc.includes("'external:intentApprove'") && ipc.includes("'external:intentReject'"),
    'A6-3 渲染层 IPC 客户端三口径在册');
}

/* ── A7｜品类补全：冰箱 / 净水器 ─────────────────────────────────────────── */

function sectionA7(): void {
  console.log('\n【A7】品类补全：冰箱 / 净水器（可识别，但不进舒适规则）');
  ok(DEVICE_KIND_CLASSES.includes('fridge' as never) && DEVICE_KIND_CLASSES.includes('water_purifier' as never),
    'A7-1 品类表含 fridge / water_purifier');
  eq(DEVICE_KIND_CLASS_LABELS.fridge, '冰箱', 'A7-2 冰箱标签');
  eq(DEVICE_KIND_CLASS_LABELS.water_purifier, '净水器', 'A7-3 净水器标签');
  eq(kindClassOf({ kind: 'refrigerator', protocol: 'mqtt' }), 'fridge', 'A7-4 HA/自述 refrigerator ⇒ fridge');
  eq(kindClassOf({ kind: 'water_purifier', protocol: 'cloud', provider: 'tuya' }), 'water_purifier', 'A7-5 净水器自述 ⇒ water_purifier');
  eq(kindClassOf({ kind: 'my water purifier', protocol: 'mdns' }), 'water_purifier', 'A7-6 关键词兜底认净水器');
  eq(deriveDeviceKind('fridge'), 'fridge', 'A7-7 发现层自述归冰箱');
  eq(deviceKindClassOf({ kind: 'fridge', kind_class: 'fridge' }), 'fridge', 'A7-8 台账派生列优先');
  eq(homeComfortRoleOf({ kind: 'fridge', protocol: 'mqtt' }), null, 'A7-9 冰箱不进入舒适规则角色表');
}

/* ── B｜岗位记忆中心做实（确定性程序记忆 / 技能草案 / 覆盖读模型 / 采纳入口）──── */

async function sectionB(): Promise<void> {
  console.log('\n【B】岗位记忆中心做实');
  const { initDatabase } = await import('../apps/worker-ant-desktop/src/main/database.js');
  const { recordDeterministicProceduralMemory, PROCEDURAL_MEMORY_SOURCE } = await import('../apps/worker-ant-desktop/src/main/core/procedural-memory.js');
  const { ensurePositionSkillDraftFromLesson, ensurePositionSkillDraftsFromLessons } = await import('../apps/worker-ant-desktop/src/main/core/position-skills.js');
  const { buildPositionCoverage } = await import('../apps/worker-ant-desktop/src/main/core/position-coverage.js');

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'rr-zx-20261129-4b-'));
  const db = initDatabase(path.join(tmp, 'db'));
  try {
    let posId = (db.prepare('SELECT id FROM wa_positions LIMIT 1').get() as { id?: string } | undefined)?.id ?? '';
    if (!posId) {
      const { createPosition } = await import('../apps/worker-ant-desktop/src/main/core/positions.js');
      const r = createPosition(db as never, { name: '验收岗', category: 'analysis' });
      if (!r.ok) throw new Error(`position fixture: ${r.message}`);
      posId = r.position.id;
    }

    db.prepare("INSERT INTO wa_projects (id, name) VALUES ('p1', '测试项目')").run();
    const insTask = db.prepare(`INSERT INTO wa_tasks (id, project_id, title, description, status, position_id, context_json, created_at, updated_at)
      VALUES (?, 'p1', ?, ?, ?, ?, ?, datetime('now'), datetime('now'))`);
    const okCtx = JSON.stringify({
      acceptance_check: { checked_at: '2026-11-29 00:00:00', verified: true, criteria_total: 2, passed_total: 2 },
      completion_summary: '先备份再迁移，最后跑回归。',
    });
    insTask.run('b-t1', '迁移库', '先备份再迁移', 'completed', posId, okCtx);
    insTask.run('b-t2', '再迁移库', '同样的做法', 'completed', posId, okCtx);
    insTask.run('b-t3', '无岗任务', '不带岗位', 'completed', '', okCtx);
    insTask.run('b-t4', '未过验收', '验收没过', 'completed', posId, JSON.stringify({
      acceptance_check: { checked_at: '2026-11-29 00:00:00', verified: false, criteria_total: 2, passed_total: 1 },
      completion_summary: '没做完。',
    }));

    // B1：一任务一笔；同做法只累加；无岗/未过验收不写
    const r1 = recordDeterministicProceduralMemory(db as never, 'b-t1');
    eq(r1.written, 'created', 'B1-1 完成∧带岗∧验收通过∧有摘要 ⇒ 落 procedural');
    const countRows = () => (db.prepare(
      `SELECT COUNT(*) n FROM wa_memories WHERE memory_type='procedural' AND source=? AND deleted_at IS NULL`,
    ).get(PROCEDURAL_MEMORY_SOURCE) as { n: number }).n;
    eq(countRows(), 1, 'B1-2 恰好一条确定性程序记忆（0→1）');
    eq(recordDeterministicProceduralMemory(db as never, 'b-t1').written, 'skipped', 'B1-3 同一任务第二次不再写');
    eq(countRows(), 1, 'B1-4 同任务不重复落账');
    const r2 = recordDeterministicProceduralMemory(db as never, 'b-t2');
    eq(r2.written, 'bumped', 'B1-5 同岗同做法 ⇒ 只累加成功次数');
    eq(countRows(), 1, 'B1-6 不同任务同做法仍只一行');
    eq((db.prepare(`SELECT success_count c FROM wa_memories WHERE source=? LIMIT 1`).get(PROCEDURAL_MEMORY_SOURCE) as { c: number }).c, 2, 'B1-7 success_count 从 1 变 2');
    eq(recordDeterministicProceduralMemory(db as never, 'b-t3').written, 'skipped', 'B1-8 无岗位不写');
    eq(recordDeterministicProceduralMemory(db as never, 'b-t4').written, 'skipped', 'B1-9 验收未过不写');
    eq(countRows(), 1, 'B1-10 负标本不新增行');

    // B2：已采纳且晋升为技能 ⇒ 幂等草案（draft，不自动批准）
    db.prepare(`INSERT INTO wa_position_lessons (id, position_id, task_id, project_id, content, status, reusable, promoted_to, created_at)
      VALUES ('b-l1', ?, 'b-t1', 'p1', '上线前先跑一遍回归。', 'accepted', 1, 'skills', datetime('now'))`).run(posId);
    ok(ensurePositionSkillDraftFromLesson(db as never, 'b-l1').created, 'B2-1 晋升为技能 ⇒ 生成草案');
    eq(ensurePositionSkillDraftFromLesson(db as never, 'b-l1').reason, 'already', 'B2-2 二次生成幂等');
    const skill = db.prepare("SELECT status, source_lesson_id FROM wa_position_skills WHERE source_lesson_id='b-l1'").get() as { status?: string; source_lesson_id?: string } | undefined;
    eq(skill?.status, 'draft', 'B2-3 草案状态 draft（人工批准前不注册）');
    eq(ensurePositionSkillDraftsFromLessons(db as never).created, 0, 'B2-4 扫表第二次不再新增');

    // B3：覆盖读模型（读得到就报数）
    const cov = buildPositionCoverage(db as never, '2026-11-29T00:00:00.000Z');
    ok((cov.tasks.total ?? 0) >= 4, 'B3-1 任务总数可读');
    ok((cov.tasks.withPosition ?? 0) >= 3, 'B3-2 带岗任务数可读');
    ok((cov.skills.draft ?? 0) >= 1, 'B3-3 技能草案数可读');
    ok((cov.lessons.accepted ?? 0) >= 1, 'B3-4 已采纳经验数可读');
    ok(cov.bySource !== null && (cov.bySource['(none)'] ?? 0) >= 1, 'B3-5 岗位来源分布可读');

    // B3：读不到 ≠ 0（空库无表 ⇒ 全 null）
    const bare = new DatabaseSync(':memory:');
    try {
      const empty = buildPositionCoverage(bare as never);
      eq(empty.tasks.total, null, 'B3-6 表缺失 ⇒ 任务总数为 null（不写 0）');
      eq(empty.skills.draft, null, 'B3-7 表缺失 ⇒ 技能数为 null');
      eq(empty.positions.total, null, 'B3-8 表缺失 ⇒ 岗位数为 null');
    } finally { try { bare.close(); } catch { /* ignore */ } }

    // B4：任务详情的「建议→采纳」入口已存在（复核，不重造）
    const hook = RD(`${A}/renderer/src/components/task/usePositionSuggestion.ts`);
    ok(hook.includes('positionsApi.adoptSuggestion'), 'B4-1 任务详情采纳入口调既有 adoptSuggestion');
    const deps = RD(`${A}/renderer/src/components/task/TaskDepsCard.tsx`);
    ok(deps.includes('采纳') && deps.includes('positionSuggestionView'), 'B4-2 建议面与采纳按钮上屏');
  } finally {
    try { db.close(); } catch { /* ignore */ }
  }
}

function sectionEnd(): void {
  console.log(`\n[rr_zx_20261129_4] ${pass} passed, ${fail} failed`);
  process.exit(fail > 0 ? 1 : 0);
}

function main(): void {
  sectionS();
  sectionA1();
  sectionA2()
    .then(() => sectionA45())
    .then(() => sectionA6())
    .then(() => sectionA7())
    .then(() => sectionB())
    .then(() => sectionEnd())
    .catch((e) => {
      fail++;
      console.error('  FAIL 抛异常', (e as Error)?.message || String(e));
      sectionEnd();
    });
}

main();
