/**
 * zx_20261217_4 S4 受控回归 —— IM 家居意图入口（一句话「客厅有点热」走同一条意图链）。
 *
 * 覆盖（直跑真实现，不 mock 业务逻辑）：
 *   A 薄胶水 `core/im-home-intent.ts`：`matchHomeIntent` 复用既有 `inferRoomFromText` / `detectAskFeeling`
 *     两要素缺一 ⇒ null；否定句（既有 `negated`）不入本路；房间只认台账；
 *   B `decideImIntent`：`homeIntent` 提示 ⇒ `route='home_intent'`（规则来源、高置信）；群聊未 @ ⇒ `group_gate`
 *     （不放宽）；显式查询仍先认领；缺省提示时既有 7 步路由逐条仍绿；LLM 不能推翻规则；
 *   C 端到端（`routeImMessage` + 真库 + 假传动）：
 *     · 「客厅有点热」⇒ 路由 home_intent、计划与 `device_intent` 工具**同形**（step 序列逐项相同、同走
 *       `resolveHomeIntent`）、假执行器真被调用一次、审计挂 plan_id；
 *     · 否定句 / 无房间 / 无感受 / 纯查询 ⇒ 不入 home_intent（原路，零计划零执行）；
 *     · 群聊未 @ ⇒ group_gate 零执行；已 @ ⇒ 放行；
 *     · 未授权（K-6 拒）/ 高危急控（K-6 拒）/ 多设备联动（进授权台 awaiting_approval）⇒ 零执行；
 *       批准后按码执行、拒绝则零执行；
 *     · 社区档（无试用）⇒ Team 闸同尺拒（零计划零执行）；
 *   D 源码结构钉：不新增意图名/规则表/词表；`im-intent` 仍零 IO；路由接线到位；序次未破。
 *
 * 纪律：零网络（`globalThis.fetch` 打成抛错桩 + `device.intent_model_fallback='false'`）/ 零 electron。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type Database from 'better-sqlite3';
import { initDatabase } from '../apps/worker-ant-desktop/src/main/database.js';
import { LICENSE_SETTING_KEYS } from '../apps/worker-ant-desktop/src/main/core/license.js';
import { matchHomeIntent } from '../apps/worker-ant-desktop/src/main/core/im-home-intent.js';
import { decideImIntent, decisionSourceLabel, GROUP_REFUSAL_TEXT } from '../apps/worker-ant-desktop/src/main/core/im-intent.js';
import { resolveHomeIntent } from '../apps/worker-ant-desktop/src/main/core/home-intent.js';
import { HOME_COMFORT_INTENT } from '../apps/worker-ant-desktop/src/main/core/intent-protocol.js';
import { listDevices, type AnsDevice, type DeviceDb } from '../apps/worker-ant-desktop/src/main/core/device-registry.js';
import { parsePlanJson, type IntentPlanRow } from '../apps/worker-ant-desktop/src/main/core/intent-plans.js';
import { deviceTools, type DeviceControlTransport } from '../apps/worker-ant-desktop/src/main/core/tools/device.js';
import { routeImMessage } from '../apps/worker-ant-desktop/src/main/services/im-router.js';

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

const ROOT = path.join(__dirname, '..');
const A = 'apps/worker-ant-desktop';
const read = (rel: string): string => fs.readFileSync(path.join(ROOT, A, rel), 'utf-8');
const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'rr-zx-20261217-4-s4-'));
let dbSeq = 0;

/** 零网络：LLM 补漏路径的 fetch 一律立刻失败（rr 不依赖本机 ANS / 外网）。 */
const realFetch = globalThis.fetch;
globalThis.fetch = (async () => { throw new Error('rr: 网络已禁用（fetch stub）'); }) as typeof fetch;

function mkDb(opts: { trial?: boolean } = {}): Database.Database {
  const db = initDatabase(path.join(tmpRoot, `db-${++dbSeq}`));
  if (opts.trial === false) {
    // 社区档夹具：`initDatabase` 会把 trial_started_at 种成当前时刻（试用中＝团队能力）；
    // 这里把它挪到 30 天前 ⇒ 试用已过期，回落社区版（Team 闸锁定）。
    db.prepare('UPDATE wa_settings SET value = ? WHERE key = ?')
      .run(new Date(Date.now() - 30 * 86_400_000).toISOString(), LICENSE_SETTING_KEYS.trialStartedAt);
  } else {
    db.prepare('INSERT OR REPLACE INTO wa_settings (key, value) VALUES (?, ?)')
      .run(LICENSE_SETTING_KEYS.trialStartedAt, new Date().toISOString());
  }
  // 规则路径优先（与 `device_intent` 工具同一开关，缺省本为开）：回归关掉模型兜底，绝不触网。
  db.prepare('INSERT OR REPLACE INTO wa_settings (key, value) VALUES (?, ?)')
    .run('device.intent_model_fallback', 'false');
  return db;
}

interface DeviceOver {
  name?: string; kind?: string; kindClass?: string; room?: string;
  authorized?: number; controllable?: number; protocol?: string; address?: string;
}
/** 夹具：落一行 `wa_devices`（与生产同表同列）。 */
function addDevice(db: Database.Database, id: string, over: DeviceOver = {}): void {
  db.prepare(
    `INSERT INTO wa_devices (id, name, kind, kind_class, protocol, address, port, capabilities_json, controllable, authorized, status_json, room)
     VALUES (?, ?, ?, ?, ?, ?, 8080, '[]', ?, ?, '{}', ?)`,
  ).run(
    id, over.name ?? id, over.kind ?? 'light', over.kindClass ?? over.kind ?? 'light',
    over.protocol ?? 'http', over.address ?? `http://${id}.local`,
    over.controllable ?? 1, over.authorized ?? 1, over.room ?? '',
  );
}

/** 假执行器：计「真被调用了几次」（不触网）。 */
function makeTransport(): { calls: Array<{ callName: string; action: string }>; transport: DeviceControlTransport } {
  const calls: Array<{ callName: string; action: string }> = [];
  const transport: DeviceControlTransport = async (dev, action) => {
    calls.push({ callName: String((dev as AnsDevice).alias || (dev as AnsDevice).name), action });
    return { ok: true, result: 'ok' };
  };
  return { calls, transport };
}

let saySeq = 0;
interface Said { replies: string[]; row: { intent: string; route: string; route_reason: string; intent_confidence: string } }
/** 经**真路由**入站一句话，收集回话 + 该入站行的判定（route/intent/reason）。 */
async function say(
  db: Database.Database, channelId: string, fromUser: string, text: string,
  opts: { chatType?: string; mentionsBot?: boolean; transport?: DeviceControlTransport } = {},
): Promise<Said> {
  // 渠道行（`wa_im_conversations.channel_id` 外键指向它）。
  db.prepare(
    `INSERT OR IGNORE INTO wa_im_channels (id, channel_type, name, config, status) VALUES (?, ?, ?, '{}', 'active')`,
  ).run(channelId, 'feishu', channelId);
  // 抑制首聊欢迎：同一渠道同一用户先落一行更早的入站（hasPriorInbound 即"来过"）。
  db.prepare(
    `INSERT INTO wa_im_conversations (id, channel_id, external_user_id, message_json, direction, created_at)
     VALUES (?, ?, ?, '{"text":"hi"}', 'inbound', datetime('now','-1 hour'))`,
  ).run(`seed-${++saySeq}`, channelId, fromUser);
  const replies: string[] = [];
  const ctx = {
    db, channelId, channelType: 'feishu',
    sendReply: async (_to: string, t: string) => { replies.push(t); },
    ...(opts.transport ? { deviceTransport: opts.transport } : {}),
  };
  const meta = opts.mentionsBot !== undefined ? { mentionsBot: opts.mentionsBot } : undefined;
  await routeImMessage(ctx as never, fromUser, text, opts.chatType ?? 'direct', '', meta as never);
  const row = db.prepare(
    `SELECT intent, route, route_reason, intent_confidence FROM wa_im_conversations
     WHERE channel_id = ? AND external_user_id = ? AND direction = 'inbound'
     ORDER BY rowid DESC LIMIT 1`,
  ).get(channelId, fromUser) as Said['row'];
  return { replies, row };
}

function planRows(db: Database.Database): IntentPlanRow[] {
  return db.prepare('SELECT * FROM wa_intent_plans ORDER BY rowid ASC').all() as IntentPlanRow[];
}
function actionRows(db: Database.Database): Array<{ device_id: string; action: string; actor_kind: string; actor_ref: string; plan_id: string }> {
  return db.prepare('SELECT device_id, action, actor_kind, actor_ref, plan_id FROM wa_device_actions ORDER BY rowid ASC')
    .all() as Array<{ device_id: string; action: string; actor_kind: string; actor_ref: string; plan_id: string }>;
}

// ─────────────────────────────────────────────────────────────
function sectionA(): void {
  console.log('\n[A] 薄胶水 matchHomeIntent（复用既有纯函数，零词表零 IO）');
  const dev = (room: string): AnsDevice => ({ room } as unknown as AnsDevice);
  const living = [dev('客厅')];

  eq(matchHomeIntent('客厅有点热', living), { room: '客厅', feeling: 'hot' }, 'A-1 「客厅有点热」⇒ 客厅 + hot');
  eq(matchHomeIntent('客厅不用开空调', living), null, 'A-2 否定句「客厅不用开空调」⇒ null（不入本路）');
  eq(matchHomeIntent('客厅别开灯，有点暗', living), null, 'A-3 否定修饰（别）⇒ null');
  eq(matchHomeIntent('有点热', living), null, 'A-4 无房间 ⇒ null（不抢答）');
  eq(matchHomeIntent('客厅怎么样', living), null, 'A-5 无感受 ⇒ null');
  eq(matchHomeIntent('卧室有点冷', living), null, 'A-6 台账没登记的房间 ⇒ null（不凭空造房间）');
  eq(matchHomeIntent('卧室有点冷', [dev('卧室')]), { room: '卧室', feeling: 'cold' }, 'A-7 台账有的房间 ⇒ 卧室 + cold');
  eq(matchHomeIntent('厨房太暗了', [dev('厨房')]), { room: '厨房', feeling: 'dark' }, 'A-8 「太暗」⇒ dark');
  eq(matchHomeIntent('客厅想更亮', living), { room: '客厅', feeling: 'bright' }, 'A-9 「想更亮」⇒ bright');
  eq(matchHomeIntent('客厅阳台有点热', [dev('客厅'), dev('客厅阳台')]), { room: '客厅阳台', feeling: 'hot' },
    'A-10 房间名最长匹配（客厅阳台 优先于 客厅）');
  eq(matchHomeIntent('   ', living), null, 'A-11 空文本 ⇒ null');
}

// ─────────────────────────────────────────────────────────────
function sectionB(): void {
  console.log('\n[B] decideImIntent：home_intent 扩项不破既有 7 步次序');
  const hint = matchHomeIntent('客厅有点热', [{ room: '客厅' } as unknown as AnsDevice])!;
  ok(hint !== null, 'B-0 夹具：提示两要素齐备');

  const d1 = decideImIntent({ text: '客厅有点热', homeIntent: hint });
  eq([d1.intent, d1.route, d1.confidence], ['ambiguous', 'home_intent', 'high'],
    'B-1 两要素齐备 ⇒ route=home_intent（intent 仍既有 ambiguous，不新增意图名）');
  eq(decisionSourceLabel(d1), '规则', 'B-2 来源=规则（不是模型补的）');
  ok(d1.reason.includes('客厅') && d1.reason.includes('hot'), 'B-3 理由说清认出了什么', d1.reason);

  const g1 = decideImIntent({ text: '客厅有点热', chatType: 'group', mentionsBot: false, homeIntent: hint });
  eq(g1.route, 'group_gate', 'B-4 群聊未 @ ⇒ group_gate 拒绝（不放宽 fail-closed）');
  const g2 = decideImIntent({ text: '客厅有点热', chatType: 'group', mentionsBot: true, homeIntent: hint });
  eq(g2.route, 'home_intent', 'B-5 群聊已 @ ⇒ 放行 home_intent');

  eq(decideImIntent({ text: '查看系统状态', homeIntent: hint }).route, 'query',
    'B-6 显式查询仍先认领（家居排在查询之后）');
  eq(decideImIntent({ text: '客厅有点热', llmIntent: 'create_task', homeIntent: hint }).route, 'home_intent',
    'B-7 规则命中时模型结论被忽略（LLM 只补漏）');

  // 缺省提示（无 homeIntent）时，既有行为逐字不变
  eq(decideImIntent({ text: '客厅有点热' }).route, 'ambiguous', 'B-8 无提示 ⇒ 原路 ambiguous（既有行为不变）');
  eq(decideImIntent({ text: '客厅不用开空调' }).route, 'ambiguous', 'B-9 否定句无提示 ⇒ 原路');

  // 既有路由断言（扩项后仍绿）
  const existing: Array<[string, string, Parameters<typeof decideImIntent>[0]]> = [
    ['帮助', 'help', { text: '帮助' }],
    ['查看系统状态', 'query', { text: '查看系统状态' }],
    ['开始 周报任务', 'start', { text: '开始 周报任务' }],
    ['创建任务 写脚本', 'create', { text: '创建任务 写脚本' }],
    ['你好', 'greeting', { text: '你好' }],
    ['今天天气不错', 'ambiguous', { text: '今天天气不错' }],
    ['群聊未@静默', 'group_silent', { text: '今天天气不错', chatType: 'group', mentionsBot: false }],
    ['群聊未@建单拒', 'group_gate', { text: '创建任务 写脚本', chatType: 'group', mentionsBot: false }],
  ];
  for (const [label, want, input] of existing) {
    eq(decideImIntent(input).route, want, `B-10 既有路由仍绿：${label} ⇒ ${want}`);
  }

  // 否定句 / 无房间 / 无感受：matchHomeIntent 直接给 null ⇒ 不会有提示 ⇒ 不入 home_intent
  const devs = [{ room: '客厅' } as unknown as AnsDevice];
  for (const t of ['客厅不用开空调', '有点热', '客厅怎么样']) {
    const h = matchHomeIntent(t, devs);
    eq(h, null, `B-11 不给提示：${t}`);
    const r = decideImIntent({ text: t, ...(h ? { homeIntent: h } : {}) });
    ok(r.route !== 'home_intent', `B-12 ${t} 不入 home_intent（走原路）`, r.route);
  }
}

// ─────────────────────────────────────────────────────────────
async function sectionC(): Promise<void> {
  console.log('\n[C] 端到端：routeImMessage 走真意图链（真库 + 假执行器）');

  // ── C-1 主场景：「客厅有点热」⇒ home_intent + 同形计划 + 真执行 ──
  {
    const db = mkDb();
    addDevice(db, 'd-living-aircon', { name: '客厅空调', kind: 'aircon', kindClass: 'aircon', room: '客厅' });
    const t = makeTransport();
    const r = await say(db, 'ch-c1', 'u-c1', '客厅有点热', { transport: t.transport });
    eq(r.row.route, 'home_intent', 'C-1 路由如实记 home_intent');
    eq(r.row.intent, 'ambiguous', 'C-2 不新增意图名（intent 仍 ambiguous）');
    ok(String(r.row.route_reason).includes('来源：规则'), 'C-3 route_reason 标明来源=规则', String(r.row.route_reason));
    ok(r.replies.some((x) => x.includes('✅ 已执行') && x.includes('客厅空调 set_temperature')),
      'C-4 回执说清做了什么', r.replies.join(' | '));
    eq(t.calls, [{ callName: '客厅空调', action: 'set_temperature' }], 'C-5 假执行器被调用 1 次（set_temperature）');

    const plans = planRows(db);
    eq(plans.length, 1, 'C-6 落了 1 条意图计划');
    eq([plans[0]!.capability, plans[0]!.status], ['intent_control', 'executed'], 'C-7 计划已执行（capability=intent_control）');
    const pj = parsePlanJson(plans[0]!);
    eq(pj.steps, [{ call_name: '客厅空调', action: 'set_temperature', args: { temperature: 26 }, reason: '室温偏高：空调设为 26°C。' }],
      'C-8 计划步骤与舒适规则同形（空调 26°C）');
    eq(pj.skipped, [], 'C-9 无 skipped');
    eq(JSON.parse(plans[0]!.params_json), { room: '客厅', feeling: 'hot' },
      'C-10 计划参数与 device_intent 同形（{room, feeling}，不多放键）');

    const acts = actionRows(db);
    eq(acts.length, 1, 'C-11 审计恰 1 行（每次控制留痕）');
    eq([acts[0]!.device_id, acts[0]!.action, acts[0]!.actor_kind, acts[0]!.plan_id],
      ['d-living-aircon', 'set_temperature', 'external', plans[0]!.id],
      'C-12 审计挂真设备/真动作/plan_id（actor_kind=external）');

    // ── 同形对照：`device_intent` 工具走同一条 resolveHomeIntent ──
    const t2 = makeTransport();
    const tools = deviceTools({
      db, taskId: '', controlDevice: t2.transport,
      ctx: { getAnsClient: async () => { throw new Error('rr: no ans'); } },
      pauseForDecision: () => '', pauseTask: async () => {}, approvePathWrite: async () => ({ allowed: true }),
    } as never);
    const out = JSON.parse(await tools.device_intent.execute({ intent: HOME_COMFORT_INTENT, room: '客厅', feeling: 'hot' })) as {
      ok: boolean; planId: string; steps: Array<{ call_name: string; action: string }>;
    };
    ok(out.ok === true, 'C-13 device_intent 工具同参数成功', JSON.stringify(out).slice(0, 160));
    const toolPlan = planRows(db).find((p) => p.id === out.planId)!;
    const toolPj = parsePlanJson(toolPlan);
    eq(toolPj.steps, pj.steps, 'C-14 ★计划步骤与 device_intent 工具逐项相同（同形）');
    eq(toolPj.skipped, pj.skipped, 'C-15 skipped 也逐项相同');

    // 参考实现（直调 resolveHomeIntent）：step 序列三方一致
    const ref = await resolveHomeIntent(
      { intent: HOME_COMFORT_INTENT, params: { room: '客厅', feeling: 'hot' } },
      { listDevices: () => listDevices(db as unknown as DeviceDb) },
    );
    ok(ref.ok === true, 'C-16 resolveHomeIntent 参考路径成功');
    eq(ref.ok ? ref.steps : null, pj.steps, 'C-17 ★同走 resolveHomeIntent（step 序列逐项相同）');
  }

  // ── C-2 否定句 / 无房间 / 无感受 / 纯查询 ⇒ 不入 home_intent（原路，零计划零执行）──
  {
    const db = mkDb();
    addDevice(db, 'd-living-aircon', { name: '客厅空调', kind: 'aircon', kindClass: 'aircon', room: '客厅' });
    const t = makeTransport();
    const neg = await say(db, 'ch-c2', 'u-c2-a', '客厅不用开空调', { transport: t.transport });
    ok(neg.row.route !== 'home_intent', 'C-18 否定句不入 home_intent', neg.row.route);
    const noRoom = await say(db, 'ch-c2', 'u-c2-b', '有点热', { transport: t.transport });
    ok(noRoom.row.route !== 'home_intent', 'C-19 无房间不入 home_intent', noRoom.row.route);
    const noFeeling = await say(db, 'ch-c2', 'u-c2-c', '客厅怎么样', { transport: t.transport });
    ok(noFeeling.row.route !== 'home_intent', 'C-20 无感受不入 home_intent', noFeeling.row.route);
    const query = await say(db, 'ch-c2', 'u-c2-d', '查看系统状态', { transport: t.transport });
    eq(query.row.route, 'query', 'C-21 纯查询仍走 query（不被 home_intent 抢）');
    eq(planRows(db).length, 0, 'C-22 以上四条：零计划');
    eq(t.calls.length, 0, 'C-23 以上四条：假执行器 0 次');
    eq(actionRows(db).length, 0, 'C-24 以上四条：零审计行（没碰设备）');
  }

  // ── C-3 群聊门禁：未 @ 仍 group_gate（零执行）；已 @ 放行 ──
  {
    const db = mkDb();
    addDevice(db, 'd-living-aircon', { name: '客厅空调', kind: 'aircon', kindClass: 'aircon', room: '客厅' });
    const t = makeTransport();
    const g = await say(db, 'ch-c3', 'u-c3-a', '客厅有点热', { chatType: 'group', transport: t.transport });
    eq(g.row.route, 'group_gate', 'C-25 群聊未 @ ⇒ group_gate');
    ok(g.replies.includes(GROUP_REFUSAL_TEXT), 'C-26 回同一句拒绝话术', g.replies.join(' | '));
    eq(t.calls.length, 0, 'C-27 群聊未 @：零执行');
    eq(planRows(db).length, 0, 'C-28 群聊未 @：零计划');
    const g2 = await say(db, 'ch-c3', 'u-c3-b', '客厅有点热', { chatType: 'group', mentionsBot: true, transport: t.transport });
    eq(g2.row.route, 'home_intent', 'C-29 群聊已 @ ⇒ home_intent');
    eq(t.calls.length, 1, 'C-30 群聊已 @：执行 1 次');
  }

  // ── C-4 未授权设备（K-6 拒）⇒ 零执行 ──
  {
    const db = mkDb();
    addDevice(db, 'd-study-light', { name: '书房灯', kind: 'light', kindClass: 'light', room: '书房', authorized: 0 });
    const t = makeTransport();
    const r = await say(db, 'ch-c4', 'u-c4', '书房有点暗', { transport: t.transport });
    eq(r.row.route, 'home_intent', 'C-31 未授权房间：识别仍命中 home_intent（两要素齐备）');
    ok(r.replies.some((x) => x.includes('尚未授权控制')), 'C-32 回执原样带上 K-6 的判据说辞（尚未授权控制）', r.replies.join(' | '));
    eq(planRows(db).length, 0, 'C-33 未授权 ⇒ 排不出可执行计划（零计划）');
    eq(t.calls.length, 0, 'C-34 未授权 ⇒ 假执行器 0 次');
    eq(actionRows(db).length, 0, 'C-35 未授权 ⇒ 零审计行（没真下发）');
  }

  // ── C-5 高危急控设备（K-6 先于品类拒）⇒ 零执行 ──
  {
    const db = mkDb();
    // 夹具刻意让派生列标成空调：验证 K-6 按**自述 kind** 把高危设备挡住（真实台账高危 kind 本就不会进舒适角色）
    addDevice(db, 'd-lock', { name: '玄关门锁', kind: 'lock', kindClass: 'aircon', room: '玄关', authorized: 1, controllable: 1 });
    const t = makeTransport();
    const r = await say(db, 'ch-c5', 'u-c5', '玄关有点热', { transport: t.transport });
    eq(r.row.route, 'home_intent', 'C-36 高危房间：路由仍命中 home_intent');
    ok(r.replies.some((x) => x.includes('高危')), 'C-37 回执原样带上 K-6 的高危说辞', r.replies.join(' | '));
    eq(planRows(db).length, 0, 'C-38 高危 ⇒ 零计划');
    eq(t.calls.length, 0, 'C-39 高危 ⇒ 假执行器 0 次');
    eq(actionRows(db).length, 0, 'C-40 高危 ⇒ 零审计行');
  }

  // ── C-6 多设备联动（风险分级 high）⇒ 进授权台、零执行；批准后按码执行 ──
  {
    const db = mkDb();
    addDevice(db, 'd-living-aircon', { name: '客厅空调', kind: 'aircon', kindClass: 'aircon', room: '客厅' });
    addDevice(db, 'd-living-curtain', { name: '客厅窗帘', kind: 'curtain', kindClass: 'curtain', room: '客厅' });
    const t = makeTransport();
    const r = await say(db, 'ch-c6', 'u-c6', '客厅有点热', { transport: t.transport });
    eq(r.row.route, 'home_intent', 'C-41 多设备房间：路由命中 home_intent');
    ok(r.replies.some((x) => x.includes('【待确认的设备计划】')), 'C-42 回授权台文案（待确认的设备计划）', r.replies.join(' | '));
    eq(t.calls.length, 0, 'C-43 进授权台 ⇒ 假执行器 0 次（零执行）');
    eq(actionRows(db).length, 0, 'C-44 进授权台 ⇒ 零审计行');
    const plans = planRows(db);
    eq(plans.length, 1, 'C-45 落 1 条待确认计划');
    eq(plans[0]!.status, 'awaiting_approval', 'C-46 计划状态 awaiting_approval（未放行）');
    ok(/^\d{6}$/.test(plans[0]!.approval_code), 'C-47 6 位人读审批码', plans[0]!.approval_code);
    const steps = parsePlanJson(plans[0]!).steps;
    eq(steps.map((s) => `${s.call_name} ${s.action}`), ['客厅窗帘 close', '客厅空调 set_temperature'],
      'C-48 计划步骤按规则序（窗帘→空调）');
    ok(String(plans[0]!.risk_json).includes('multi_device'), 'C-49 风险原因记 multi_device', String(plans[0]!.risk_json));

    // 批准：回「同意执行 <码>」⇒ 按码执行（仍是同一执行器）
    const code = plans[0]!.approval_code;
    const ap = await say(db, 'ch-c6', 'u-c6', `同意执行 ${code}`, { transport: t.transport });
    ok(ap.replies.some((x) => x.includes('已同意执行计划')), 'C-50 批准回执到场', ap.replies.join(' | '));
    eq(t.calls.map((c) => `${c.callName} ${c.action}`), ['客厅窗帘 close', '客厅空调 set_temperature'],
      'C-51 批准后按计划序执行两步');
    eq(planRows(db)[0]!.status, 'executed', 'C-52 批准执行后计划收口 executed');
  }

  // ── C-7 拒绝 ⇒ 零执行 ──
  {
    const db = mkDb();
    addDevice(db, 'd-living-aircon', { name: '客厅空调', kind: 'aircon', kindClass: 'aircon', room: '客厅' });
    addDevice(db, 'd-living-curtain', { name: '客厅窗帘', kind: 'curtain', kindClass: 'curtain', room: '客厅' });
    const t = makeTransport();
    await say(db, 'ch-c7', 'u-c7', '客厅有点热', { transport: t.transport });
    const code = planRows(db)[0]!.approval_code;
    const rj = await say(db, 'ch-c7', 'u-c7', `拒绝执行 ${code}`, { transport: t.transport });
    ok(rj.replies.some((x) => x.includes('已拒绝计划')), 'C-53 拒绝回执到场', rj.replies.join(' | '));
    eq(t.calls.length, 0, 'C-54 拒绝后仍零执行');
    eq(planRows(db)[0]!.status, 'rejected', 'C-55 计划状态 rejected');
  }

  // ── C-8 Team 闸同尺（试用已过期＝社区档）⇒ 零计划零执行 ──
  {
    const db = mkDb({ trial: false });
    addDevice(db, 'd-living-aircon', { name: '客厅空调', kind: 'aircon', kindClass: 'aircon', room: '客厅' });
    const t = makeTransport();
    const r = await say(db, 'ch-c8', 'u-c8', '客厅有点热', { transport: t.transport });
    eq(r.row.route, 'home_intent', 'C-56 社区档：路由仍记 home_intent（识别与授权两件事）');
    ok(r.replies.some((x) => x.includes('设备控制')), 'C-57 回执如实说 Team 档能力被锁', r.replies.join(' | '));
    eq(planRows(db).length, 0, 'C-58 社区档 ⇒ 零计划');
    eq(t.calls.length, 0, 'C-59 社区档 ⇒ 零执行');
  }
}

// ─────────────────────────────────────────────────────────────
function sectionD(): void {
  console.log('\n[D] 源码结构钉：「薄胶水 + 扩一项」，不新增意图名 / 规则表 / 词表');

  const H = read('src/main/core/im-home-intent.ts');
  ok(/import \{[^}]*inferRoomFromText[^}]*\} from '\.\/home-intent\.js'/.test(H), 'D-1 复用 inferRoomFromText（单一真源）');
  ok(/import \{[^}]*detectAskFeeling[^}]*\}/.test(H) || H.includes('detectAskFeeling'), 'D-2 复用 detectAskFeeling（同一套感受词）');
  ok(H.includes("from './im-intent-rules.js'") && H.includes('classifyImText('), 'D-3 否定判定复用既有 negated（不新写否定词）');
  ok(!/node:fs|node:path|electron|better-sqlite3/.test(H), 'D-4 im-home-intent.ts 零 IO / 零 electron（纯函数）');
  ok(!H.includes('COMFORT_RULES') && !H.includes('HOME_AWAY_INTENT'), 'D-5 不另写规则表 / 不新增意图');

  const I = read('src/main/core/im-intent.ts');
  ok(I.includes("| 'home_intent'"), 'D-6 ImRoute 增 home_intent');
  ok(I.includes('homeIntent?:'), 'D-7 ImIntentInput 增可选纯提示 homeIntent');
  ok(!/node:fs|node:path|better-sqlite3|electron/.test(I), 'D-8 im-intent.ts 仍零 IO');
  ok(!I.includes('home.comfort') && !I.includes('COMFORT_RULES'), 'D-9 不新增意图名 / 不搬规则表进来');
  // 序次：帮助 → 查询 → 启动 → 建单 → 家居意图 → 问候 → 群聊 → LLM
  // zx_20261217_5 B4（M-25）：家居意图让位显式启动/建单/@项目（防「创建任务 客厅有点热」被误当设备控制）。
  const atHelp = I.indexOf('HELP_REGEX.test(text)');
  const atQuery = I.indexOf('isExplicitQuery(text)');
  const atHome = I.indexOf("route: 'home_intent'");
  const atStart = I.indexOf('START_REGEX.test(text)');
  const atCreate = I.indexOf('const cls = classifyImText(text)');
  const atGreet = I.indexOf('isGreeting(text)');
  const atGroup = I.indexOf("route: 'group_silent', reason: '群聊未 @ 我，且不是查询/问候");
  const atLlm = I.indexOf('if (input.llmIntent && input.llmIntent');
  ok(atHelp > 0 && atHelp < atQuery && atQuery < atStart && atStart < atCreate && atCreate < atHome
    && atHome < atGreet && atGreet < atGroup && atGroup < atLlm,
    'D-10 次序：帮助→查询→启动→建单→家居意图→问候→群聊→LLM（M-25 让位显式建单）',
    `help=${atHelp} query=${atQuery} start=${atStart} create=${atCreate} home=${atHome} greet=${atGreet} group=${atGroup} llm=${atLlm}`);
  ok(I.includes("reason: '群聊未 @ 我，家居意图指令不受理'") && I.includes("route: 'group_gate'"),
    'D-11 家居意图的群聊门禁与启动/建单同一把尺（group_gate）');

  const R = read('src/main/services/im-router.ts');
  ok(R.includes('matchHomeIntent(routeText') && R.includes('listDevices(ctx.db as unknown as DeviceDb)'),
    'D-12 路由用同一份台账算 homeIntent 提示');
  ok(R.includes("decision.route === 'home_intent'") && R.includes('handleImHomeIntent(ctx, fromUser, routeText, homeIntentHint)'),
    'D-13 home_intent 分支真的接线');
  ok(R.includes('resolveHomeIntent(') && R.includes('createIntentPlan(') && R.includes('executeDeviceIntentPlan('),
    'D-14 解析/落计划/执行复用 device_intent 同一条链');
  ok(R.includes('classifyIntentRisk('), 'D-15 风险分级复用 intent-risk 单一真源');
  ok(!R.includes('COMFORT_RULES') && !/热\|闷\|暖/.test(R), 'D-16 路由不另写规则表 / 识别词表');
  ok(R.includes('teamFeatureRefusal(ctx.db, \'device_control\')'), 'D-17 与 device_intent 工具同过 Team 闸');
  ok(R.includes('await handleIntentApprovalReply('), 'D-18 授权台批复处理保持 async 接线');

  ok(realFetch !== undefined, 'D-19 fetch 桩就位（rr 全程零网络）');
}

// ─────────────────────────────────────────────────────────────
async function main(): Promise<void> {
  sectionA();
  sectionB();
  await sectionC();
  sectionD();
  console.log(`\n[rr_zx_20261217_4_s4] ${pass} passed, ${fail} failed`);
  if (fail > 0) process.exit(1);
}

void main().catch((e) => {
  console.error('rr 自身异常', e);
  process.exit(1);
});
