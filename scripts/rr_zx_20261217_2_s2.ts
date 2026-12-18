// zx_20261217_2 S2 受控回归：IM 一句话建定时任务——解析 → 确认 → 启用。
//
// 覆盖（全部直跑真实现，不 mock 业务逻辑）：
//   · A 解析正负标本（≥12 例正例）：每天 9:00 / 每周一 10:30 / 每隔 30 分钟 / 明天 18:00 /
//       下周一 09:00 / 工作日 08:30 / 每月 1 号 / 晚上 8 点 / 下午 3 点半 / 每周日 / 每隔 2 小时 / 后天 09:30；
//     负例：「今天天气不错」「帮我写个报告」；「每天」缺钟点 ⇒ 澄清（两候选，不默认 9:00）；
//   · B 确认状态机（routeImMessage 端到端）：
//       草稿 enabled=0 → 「确认」后 enabled=1 且 next_run_at 为未来时刻；
//       「取消」后行被删除；超时（30 分钟）草稿被清理并留「已过期」说明；
//   · C 高危 prompt：全程 enabled=0，且产生授权台待办（`pendingHighRiskSchedules` 第四本账）；「确认」也不启用；
//   · D 幂等：同消息重复发送不产生第二条计划，回「已有相同计划（编号 …）」；
//   · E 无定时词 ⇒ 不抢建单（route 交回既有判定、不落计划）；
//   · F 旧回归不打折（im-intent / im-intent-confirmation 纯函数抽查）+ 静态口径（零 import / 单一真源）。
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { routeImMessage } from '../apps/worker-ant-desktop/src/main/services/im-router.js';
import {
  parseScheduleIntent, scheduleHighRiskText, scheduleDuplicateText, scheduleEnabledText,
  scheduleCardMeta, formatWallTime, IM_SCHEDULE_DEFAULT_TIMEZONE,
} from '../apps/worker-ant-desktop/src/main/core/im-schedule-intent.js';
import {
  buildPendingIntent, parseConfirmationReply, intentConfirmationPrompt,
  scheduleConfirmationCard, INTENT_CONFIRMATION_TTL_MS,
} from '../apps/worker-ant-desktop/src/main/core/im-intent-confirmation.js';
import {
  pendingHighRiskSchedules, formatApprovalInbox, formatScheduleApprovalList, MAX_INBOX_ITEMS,
} from '../apps/worker-ant-desktop/src/main/core/im/approval-inbox.js';
import { WA_SCHEDULES_DDL } from '../apps/worker-ant-desktop/src/main/core/schedule-engine.js';
import { decideImIntent } from '../apps/worker-ant-desktop/src/main/core/im-intent.js';
import { buildTaskNotice } from '../apps/worker-ant-desktop/src/main/core/task-notice.js';

let pass = 0;
let fail = 0;
/** `--quiet`：只打失败行与汇总账（给被 stdout 上限截断的终端复核用；不影响判定）。 */
const QUIET = process.argv.includes('--quiet');
function ok(cond: boolean, label: string, detail?: string): void {
  if (cond) {
    pass += 1;
    if (!QUIET) console.log(`  ok ${label}${detail ? ` — ${detail}` : ''}`);
  } else {
    fail += 1;
    console.error(`  FAIL ${label}${detail ? ` — ${detail}` : ''}`);
  }
}
function eq(actual: unknown, expect: unknown, label: string): void {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expect);
  ok(a === e, label, `${a} vs ${e}`);
}

const ROOT = path.join(__dirname, '..');
const readSrc = (rel: string): string => fs.readFileSync(path.join(ROOT, rel), 'utf-8');

// 固定「此刻」：2026-12-17 10:00 Asia/Shanghai（周四）——零时钟可复现。
const FIXED_NOW = new Date('2026-12-17T02:00:00.000Z');
const TZ = 'Asia/Shanghai';

// ─────────────────────────────────────────────────────────────
// A｜解析正负标本（纯函数，≥12 正例 + 负例 + 缺钟点澄清）
// ─────────────────────────────────────────────────────────────
function sectionA(): void {
  console.log('\n=== A 解析正负标本（parseScheduleIntent，纯函数） ===');
  type Pos = {
    text: string;
    kind: 'cron' | 'interval' | 'once';
    cron?: string;
    intervalSeconds?: number;
    runAt?: string;
    prompt: string;
    label: string;
  };
  const positives: Pos[] = [
    { text: '每天早上九点提醒我汇总日报', kind: 'cron', cron: '0 9 * * *', prompt: '汇总日报', label: '每天 09:00' },
    { text: '每天 9:00 汇总日报', kind: 'cron', cron: '0 9 * * *', prompt: '汇总日报', label: '每天 09:00' },
    { text: '每周一 10:30 开周会', kind: 'cron', cron: '30 10 * * 1', prompt: '开周会', label: '每周一 10:30' },
    { text: '每隔 30 分钟检查一次服务', kind: 'interval', intervalSeconds: 1800, prompt: '检查一次服务', label: '每隔 30 分钟' },
    { text: '明天 18:00 给客户回邮件', kind: 'once', runAt: '2026-12-18T10:00:00.000Z', prompt: '给客户回邮件', label: '明天 18:00' },
    { text: '下周一 09:00 交周报', kind: 'once', runAt: '2026-12-21T01:00:00.000Z', prompt: '交周报', label: '下周一 09:00' },
    { text: '工作日 08:30 汇总昨日数据', kind: 'cron', cron: '30 8 * * 1-5', prompt: '汇总昨日数据', label: '工作日 08:30' },
    { text: '每月 1 号 10:00 生成账单', kind: 'cron', cron: '0 10 1 * *', prompt: '生成账单', label: '每月 1 号 10:00' },
    { text: '每天晚上 8 点提醒我吃药', kind: 'cron', cron: '0 20 * * *', prompt: '吃药', label: '每天 20:00' },
    { text: '每天下午 3 点半 收集数据', kind: 'cron', cron: '30 15 * * *', prompt: '收集数据', label: '每天 15:30' },
    { text: '每周日 20:00 备份笔记', kind: 'cron', cron: '0 20 * * 0', prompt: '备份笔记', label: '每周日 20:00' },
    { text: '每隔 2 小时 检查一次任务', kind: 'interval', intervalSeconds: 7200, prompt: '检查一次任务', label: '每隔 2 小时' },
    { text: '后天 09:30 提交报告', kind: 'once', runAt: '2026-12-19T01:30:00.000Z', prompt: '提交报告', label: '后天 09:30' },
  ];
  eq(positives.length >= 12, true, `A-0 正例标本数 ≥ 12（实得 ${positives.length}）`);
  positives.forEach((p, i) => {
    const r = parseScheduleIntent(p.text, FIXED_NOW, { timezone: TZ });
    ok(r.ok, `A${i + 1} 正例解析成功：「${p.text}」`, r.ok ? '' : `reason=${r.reason}`);
    if (!r.ok) return;
    eq([r.kind, r.cron ?? null, r.intervalSeconds ?? null, r.runAt ?? null], [p.kind, p.cron ?? null, p.intervalSeconds ?? null, p.runAt ?? null], `A${i + 1}b 时间形态正确`);
    eq(r.prompt, p.prompt, `A${i + 1}c prompt 剥离时间短语后 = 「${p.prompt}」`);
    eq(r.label, p.label, `A${i + 1}d 人话时间 = 「${p.label}」`);
    eq(r.timezone, TZ, `A${i + 1}e timezone = ${TZ}`);
  });

  // 负例：无定时词 ⇒ 不是定时意图
  const negatives = ['今天天气不错', '帮我写个报告', '今天', '明天见', '把这份文档整理一下'];
  negatives.forEach((text, i) => {
    const r = parseScheduleIntent(text, FIXED_NOW, { timezone: TZ });
    eq(r.ok ? 'ok' : r.reason, 'no_schedule_word', `A-N${i + 1} 负例 ⇒ no_schedule_word：「${text}」`);
  });

  // 有复现词但缺钟点 ⇒ 澄清（两候选，不默认 9:00）
  const dailyNoClock = parseScheduleIntent('每天', FIXED_NOW, { timezone: TZ });
  ok(!dailyNoClock.ok && dailyNoClock.reason === 'missing_clock', 'A-C1 「每天」缺钟点 ⇒ missing_clock（不默认）');
  if (!dailyNoClock.ok) {
    eq(dailyNoClock.clarify?.options.length, 2, 'A-C2 澄清卡给两个候选钟点');
    ok(!(dailyNoClock.clarify?.options ?? []).some((o) => o.includes('09:00')), 'A-C3 候选里不出现 9:00（不默认 9:00）',
      JSON.stringify(dailyNoClock.clarify?.options));
    ok((dailyNoClock.clarify?.question ?? '').includes('没说几点'), 'A-C4 澄清问句如实说没说几点');
  }
  const weeklyNoClock = parseScheduleIntent('每周一 提醒我开周会', FIXED_NOW, { timezone: TZ });
  ok(!weeklyNoClock.ok && weeklyNoClock.reason === 'missing_clock', 'A-C5 「每周一 提醒我开周会」缺钟点 ⇒ missing_clock');
  if (!weeklyNoClock.ok) {
    ok((weeklyNoClock.clarify?.options ?? []).some((o) => o.startsWith('每周一 ')), 'A-C6 每周一的澄清候选带「每周一」前缀',
      JSON.stringify(weeklyNoClock.clarify?.options));
  }

  // 其它失败口径
  const badClock = parseScheduleIntent('每天 25:00 汇总日报', FIXED_NOW, { timezone: TZ });
  eq(!badClock.ok ? badClock.reason : 'ok', 'invalid_clock', 'A-F1 钟点越界 ⇒ invalid_clock');
  const emptyPrompt = parseScheduleIntent('每天九点', FIXED_NOW, { timezone: TZ });
  eq(!emptyPrompt.ok ? emptyPrompt.reason : 'ok', 'empty_prompt', 'A-F2 只有时间没说干什么 ⇒ empty_prompt');
  const past = parseScheduleIntent('今天 09:00 提交报告', FIXED_NOW, { timezone: TZ });
  eq(!past.ok ? past.reason : 'ok', 'past_time', 'A-F3 今天 09:00（此刻 10:00）⇒ past_time');

  // 时区换算：同一句话在 UTC 时区下 runAt 不同（时间词表依赖时区，不偷偷本地化）
  const shanghai = parseScheduleIntent('明天 18:00 交报告', FIXED_NOW, { timezone: TZ });
  const utc = parseScheduleIntent('明天 18:00 交报告', FIXED_NOW, { timezone: 'UTC' });
  ok(shanghai.ok && utc.ok && shanghai.runAt !== utc.runAt, 'A-Z1 不同时区换算不同 runAt',
    `${shanghai.ok ? shanghai.runAt : '-'} vs ${utc.ok ? utc.runAt : '-'}`);
  eq(formatWallTime('2026-12-18T10:00:00.000Z', TZ), '2026-12-18 18:00', 'A-Z2 formatWallTime 按 Asia/Shanghai 出墙钟');
  eq(formatWallTime('2026-12-18T10:00:00.000Z', 'UTC'), '2026-12-18 10:00', 'A-Z3 formatWallTime 按 UTC 出墙钟');
  eq(IM_SCHEDULE_DEFAULT_TIMEZONE, 'Asia/Shanghai', 'A-Z4 缺省时区 = Asia/Shanghai（与 cron_timezone DDL 同源）');
}

// ─────────────────────────────────────────────────────────────
// 路由夹具（真 routeImMessage + node:sqlite 内存库）
// ─────────────────────────────────────────────────────────────

const IM_SCHEMA = `
CREATE TABLE wa_im_channels (id TEXT PRIMARY KEY, channel_type TEXT NOT NULL, name TEXT DEFAULT '', config TEXT NOT NULL DEFAULT '{}', status TEXT DEFAULT 'active', created_at TEXT DEFAULT (datetime('now')));
CREATE TABLE wa_im_conversations (
  id TEXT PRIMARY KEY, channel_id TEXT, external_user_id TEXT, project_id TEXT,
  message_json TEXT DEFAULT '{}', direction TEXT DEFAULT 'inbound',
  created_at TEXT DEFAULT (datetime('now')),
  status TEXT DEFAULT 'sent', last_error TEXT DEFAULT '', outbox_id TEXT DEFAULT '',
  task_id TEXT DEFAULT '', intent TEXT DEFAULT '', route TEXT DEFAULT '', route_reason TEXT DEFAULT '',
  intent_confidence TEXT DEFAULT '');
CREATE TABLE wa_im_seen (
  channel_id TEXT NOT NULL, external_user_id TEXT NOT NULL, platform_message_id TEXT NOT NULL,
  seen_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (channel_id, external_user_id, platform_message_id));
CREATE TABLE wa_settings (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at TEXT DEFAULT (datetime('now')));
CREATE TABLE wa_users (id TEXT PRIMARY KEY, name TEXT DEFAULT '', role TEXT DEFAULT '', created_at TEXT DEFAULT (datetime('now')));
CREATE TABLE wa_projects (
  id TEXT PRIMARY KEY, name TEXT NOT NULL, description TEXT DEFAULT '',
  status TEXT DEFAULT 'active', cron_schedule TEXT, working_dir TEXT DEFAULT '',
  context_json TEXT DEFAULT '{}', sandbox_mode TEXT DEFAULT 'workspace',
  owner_id TEXT, cron_timezone TEXT DEFAULT 'Asia/Shanghai',
  autonomous_mode TEXT DEFAULT 'off', aggregate_version INTEGER DEFAULT 0,
  created_at TEXT DEFAULT (datetime('now')), updated_at TEXT DEFAULT (datetime('now')));
CREATE TABLE wa_tasks (
  id TEXT PRIMARY KEY, project_id TEXT, title TEXT NOT NULL, description TEXT DEFAULT '',
  status TEXT DEFAULT 'pending', context_json TEXT DEFAULT '{}', workflow_config TEXT DEFAULT '{}',
  priority INTEGER DEFAULT 0, depends_on TEXT DEFAULT '', parent_task_id TEXT DEFAULT '',
  source TEXT DEFAULT 'user', acceptance_criteria TEXT DEFAULT '', aggregate_version INTEGER DEFAULT 0,
  position_id TEXT NOT NULL DEFAULT '',
  created_at TEXT DEFAULT (datetime('now')), updated_at TEXT DEFAULT (datetime('now')));
CREATE TABLE wa_task_conversations (
  id TEXT PRIMARY KEY, task_id TEXT, role TEXT NOT NULL, content TEXT DEFAULT '',
  tool_calls TEXT, token_count INTEGER DEFAULT 0, created_at TEXT DEFAULT (datetime('now')));
CREATE TABLE wa_jobs (
  id TEXT PRIMARY KEY, type TEXT NOT NULL, payload TEXT DEFAULT '{}',
  status TEXT DEFAULT 'pending', retry_count INTEGER DEFAULT 0, max_retries INTEGER DEFAULT 3,
  scheduled_at TEXT, started_at TEXT, completed_at TEXT, error TEXT,
  created_at TEXT DEFAULT (datetime('now')));
${WA_SCHEDULES_DDL}
`;

type AnyDb = import('better-sqlite3').Database;

function mkDb(): AnyDb {
  const d = new DatabaseSync(':memory:');
  d.exec(IM_SCHEMA);
  d.prepare("INSERT INTO wa_settings (key, value) VALUES ('im.busy_ack', 'false')").run();
  d.prepare("INSERT INTO wa_projects (id, name, status) VALUES ('p1', 'S2 IM 定时回归项目', 'active')").run();
  return d as unknown as AnyDb;
}

const SEED_JSON = '{"seed":true}';
const scheduleRows = (db: AnyDb) =>
  db.prepare('SELECT id, project_id, cron, interval_seconds, kind, prompt, enabled, next_run_at, timezone, dedupe_key, title FROM wa_schedules ORDER BY rowid')
    .all() as Array<Record<string, any>>;
const scheduleCount = (db: AnyDb): number => scheduleRows(db).length;

function wire(db: AnyDb, channelId: string, channelType: string) {
  const replies: string[] = [];
  const ictx = { db, channelId, channelType, sendReply: async (_to: string, t: string) => { replies.push(t); } };
  return {
    replies,
    handler: (from: string, text: string, chatType = 'direct', meta: Record<string, unknown> = {}) => {
      // 回访用户种子行（抑制首聊欢迎，不占 replies[0]）
      db.prepare("INSERT INTO wa_im_conversations (id, channel_id, external_user_id, message_json, direction) VALUES (?,?,?,?,'inbound')")
        .run(`seed-${Math.random().toString(36).slice(2)}`, channelId, from, SEED_JSON);
      return routeImMessage(ictx as never, from, text, chatType, '', meta as never);
    },
  };
}

// ─────────────────────────────────────────────────────────────
// B｜确认状态机（端到端）
// ─────────────────────────────────────────────────────────────
async function sectionB(): Promise<void> {
  console.log('\n=== B 确认状态机：草稿 → 确认启用 / 取消删除 / 超时清理 ===');

  // B1 草稿 enabled=0 → 回确认卡 → 「确认」启用且 next_run_at 为未来
  {
    const db = mkDb();
    const w = wire(db, 'ch-b1', 'feishu');
    await w.handler('u-b1', '每天早上九点提醒我汇总日报');
    const rows = scheduleRows(db);
    eq(rows.length, 1, 'B1-1 解析成功落一条计划草稿');
    const row = rows[0]!;
    eq([row.enabled, row.kind, row.cron, row.prompt], [0, 'cron', '0 9 * * *', '汇总日报'], 'B1-2 草稿 enabled=0 / cron 0 9 * * * / prompt=汇总日报');
    eq(row.project_id, 'p1', 'B1-3 落到可用项目');
    ok(typeof row.dedupe_key === 'string' && row.dedupe_key.length === 40, 'B1-4 落 dedupe_key（sha1 40 位）', String(row.dedupe_key));
    const card = w.replies[0] ?? '';
    ok(card.includes('我理解你想建定时任务') && card.includes('每天 09:00 · 汇总日报'), 'B1-5 确认卡含时间 + 摘要', card);
    ok(card.includes('回复「确认」启用') && card.includes('回复「取消」放弃'), 'B1-6 确认卡给两个出口');
    ok(card.includes('时区：Asia/Shanghai'), 'B1-7 确认卡含时区');
    ok(card.includes('下次触发：') && card.includes('计划编号：'), 'B1-8 确认卡含算好的 next_run_at 与编号');
    const conv = db.prepare("SELECT route, route_reason FROM wa_im_conversations WHERE direction='inbound' AND message_json <> ? ORDER BY rowid DESC LIMIT 1").get(SEED_JSON) as { route: string; route_reason: string };
    eq(conv.route, 'confirmation', 'B1-9 入站行 route=confirmation（审计可查）');
    ok(String(conv.route_reason).includes('定时'), 'B1-10 理由说明是定时意图解析', conv.route_reason);

    // 「确认」→ enabled=1 且 next_run_at 为未来时刻
    const before = Date.now();
    await w.handler('u-b1', '确认');
    const after = scheduleRows(db)[0]!;
    eq(after.enabled, 1, 'B1-11 「确认」后 enabled=1');
    const nra = new Date(String(after.next_run_at)).getTime();
    ok(Number.isFinite(nra) && nra > before, 'B1-12 「确认」后 next_run_at 为未来时刻', `${after.next_run_at} > ${new Date(before).toISOString()}`);
    eq(new Date(String(after.next_run_at)).getUTCHours(), 1, 'B1-13 下次触发按 Asia/Shanghai 09:00 对齐（UTC 01:00）');
    ok((w.replies[1] ?? '').includes('已启用定时计划'), 'B1-14 启用回执到场', w.replies[1] ?? '');
    eq(scheduleCount(db), 1, 'B1-15 全程只有一条计划（未重复建）');
  }

  // B2 「取消」→ 行被删除
  {
    const db = mkDb();
    const w = wire(db, 'ch-b2', 'dingtalk');
    await w.handler('u-b2', '每周一 10:30 开周会');
    eq(scheduleRows(db).length, 1, 'B2-1 先落一条草稿');
    eq(scheduleRows(db)[0]!.cron, '30 10 * * 1', 'B2-2 每周一 10:30 ⇒ cron 30 10 * * 1');
    await w.handler('u-b2', '取消');
    eq(scheduleCount(db), 0, 'B2-3 「取消」后行被删除');
    ok((w.replies[1] ?? '').includes('已取消'), 'B2-4 取消回执如实', w.replies[1] ?? '');
  }

  // B3 超时（30 分钟未确认）⇒ 草稿被清理并留「已过期」说明
  {
    const db = mkDb();
    const w = wire(db, 'ch-b3', 'wechat');
    await w.handler('u-b3', '每天 9:00 汇总日报');
    eq(scheduleRows(db).length, 1, 'B3-1 先落一条草稿');
    const realNow = Date.now;
    try {
      Date.now = () => realNow() + INTENT_CONFIRMATION_TTL_MS + 60_000; // 快进 31 分钟
      await w.handler('u-b3', '确认');
    } finally {
      Date.now = realNow;
    }
    eq(scheduleCount(db), 0, 'B3-2 超时后草稿被清理（行已删除）');
    ok((w.replies[1] ?? '').includes('已过期'), 'B3-3 留一条「已过期」说明', w.replies[1] ?? '');
  }
}

// ─────────────────────────────────────────────────────────────
// C｜高危 prompt：全程 enabled=0 + 授权台待办
// ─────────────────────────────────────────────────────────────
async function sectionC(): Promise<void> {
  console.log('\n=== C 高危 prompt：enabled 恒为 0，且产生授权台待办 ===');
  const db = mkDb();
  const w = wire(db, 'ch-c1', 'feishu');
  await w.handler('u-c1', '每天九点删除生产数据库');
  const rows = scheduleRows(db);
  eq(rows.length, 1, 'C-1 高危计划仍落一条草稿（不阻断建计划）');
  const row = rows[0]!;
  eq([row.enabled, row.prompt, row.cron], [0, '删除生产数据库', '0 9 * * *'], 'C-2 草稿 enabled=0 / prompt 剥时间 / cron 正确');
  const reply0 = w.replies[0] ?? '';
  ok(reply0.includes('该计划含高危动作') && reply0.includes('已转授权台'), 'C-3 回执：该计划含高危动作，已转授权台', reply0);
  ok(reply0.includes('即使回复「确认」也不会启用'), 'C-4 回执明说「确认」也不会启用');

  // 授权台待办（第四本账）
  const todo = pendingHighRiskSchedules(db);
  eq(todo.length, 1, 'C-5 授权台待办产生 1 条（pendingHighRiskSchedules）');
  eq(todo[0]?.id, row.id, 'C-6 待办指向该草稿 id');
  ok((todo[0]?.risk_labels ?? []).some((x) => x.includes('删除')), 'C-7 待办带高危类别标签', JSON.stringify(todo[0]?.risk_labels));
  const inboxText = formatApprovalInbox({ terminals: [], devices: [], questions: [], schedules: todo });
  ok(inboxText.includes('待确认的高危定时计划（1）') && inboxText.includes('删除生产数据库'), 'C-8 授权待办文案列出该计划', inboxText);
  ok(formatScheduleApprovalList([]) === '待确认的高危定时计划：无。', 'C-9 空账文案如实');

  // 「确认」也不启用
  await w.handler('u-c1', '确认');
  eq(scheduleRows(db)[0]!.enabled, 0, 'C-10 回复「确认」后 enabled 仍为 0（恒不启用）');
  eq(pendingHighRiskSchedules(db).length, 1, 'C-11 授权台待办仍在（未被「确认」消费）');
  ok((w.replies[1] ?? '').includes('该计划含高危动作') && (w.replies[1] ?? '').includes('已转授权台'), 'C-12 「确认」改回「已转授权台」口径', w.replies[1] ?? '');

  // 负标本：普通内容不产生授权台待办
  const db2 = mkDb();
  const w2 = wire(db2, 'ch-c2', 'feishu');
  await w2.handler('u-c2', '每天 9:00 汇总日报');
  eq(pendingHighRiskSchedules(db2).length, 0, 'C-13 普通计划（汇总日报）不产生授权台待办');
}

// ─────────────────────────────────────────────────────────────
// D｜幂等：同消息重复发送不产生第二条计划
// ─────────────────────────────────────────────────────────────
async function sectionD(): Promise<void> {
  console.log('\n=== D 幂等：同消息重复发送不产生第二条计划 ===');
  const db = mkDb();
  const w = wire(db, 'ch-d1', 'feishu');
  // 两次发送各有各的平台消息 id（平台每次投递的 id 不同）⇒ 走「消息级」去重之外的真路径：dedupe_key 幂等。
  await w.handler('u-d1', '每天 9:00 汇总日报', 'direct', { messageId: 'd1-m1' });
  const id1 = String(scheduleRows(db)[0]?.id ?? '');
  await w.handler('u-d1', '每天 9:00 汇总日报', 'direct', { messageId: 'd1-m2' });
  const rows = scheduleRows(db);
  eq(rows.length, 1, 'D-1 同消息重复发送后仍只有 1 条计划');
  eq(rows[0]?.id, id1, 'D-2 仍是同一条（编号不漂移、不删了再造）');
  ok((w.replies[1] ?? '').includes('已有相同计划（编号'), 'D-3 重复消息回「已有相同计划（编号 …）」', w.replies[1] ?? '');
  eq(scheduleRows(db)[0]?.enabled, 0, 'D-4 幂等命中不偷偷启用');

  // 已启用的同一计划再说一遍 ⇒ 仍不建第二条
  const db2 = mkDb();
  const w2 = wire(db2, 'ch-d2', 'feishu');
  await w2.handler('u-d2', '每天 9:00 汇总日报');
  await w2.handler('u-d2', '确认');
  const enabledId = String(scheduleRows(db2)[0]?.id ?? '');
  await w2.handler('u-d3', '每天 9:00 汇总日报');
  eq(scheduleRows(db2).length, 1, 'D-5 已启用计划被别人再说一遍也不建第二条');
  ok((w2.replies[2] ?? '').includes('已有相同计划（编号') && (w2.replies[2] ?? '').includes('已启用'), 'D-6 回「已有相同计划（编号 …）… 已启用」', w2.replies[2] ?? '');
  eq(String(scheduleRows(db2)[0]?.id ?? ''), enabledId, 'D-7 已启用计划的 id 不变');
}

// ─────────────────────────────────────────────────────────────
// E｜无定时词 ⇒ 不抢建单（交回既有路由）
// ─────────────────────────────────────────────────────────────
async function sectionE(): Promise<void> {
  console.log('\n=== E 无定时词 ⇒ 交回既有路由，不建计划 ===');
  const origFetch = globalThis.fetch;
  // 零真网：模型补漏一步直接失败（如实落到「模型不可用」），只验证没被定时意图抢走。
  globalThis.fetch = (async () => { throw new Error('rr-no-net'); }) as typeof fetch;
  try {
    const db = mkDb();
    const w = wire(db, 'ch-e1', 'feishu');
    await w.handler('u-e1', '帮我写个报告');
    eq(scheduleCount(db), 0, 'E-1 「帮我写个报告」不落任何定时计划');
    ok(!(w.replies[0] ?? '').includes('定时任务'), 'E-2 不回定时确认卡', w.replies[0] ?? '');
    const db2 = mkDb();
    const w2 = wire(db2, 'ch-e2', 'feishu');
    await w2.handler('u-e2', '今天天气不错');
    eq(scheduleCount(db2), 0, 'E-3 「今天天气不错」不落任何定时计划');
    ok(!(w2.replies[0] ?? '').includes('定时任务'), 'E-4 「今天天气不错」不回定时确认卡', w2.replies[0] ?? '');
  } finally {
    globalThis.fetch = origFetch;
  }

  // 缺钟点 ⇒ 澄清卡（端到端），不建计划、不默认钟点
  const db3 = mkDb();
  const w3 = wire(db3, 'ch-e3', 'feishu');
  await w3.handler('u-e3', '每天');
  eq(scheduleCount(db3), 0, 'E-5 「每天」缺钟点不建计划（不默认 9:00）');
  const reply = w3.replies[0] ?? '';
  ok(reply.includes('还没说几点'), 'E-6 端到端回澄清卡', reply);
  ok(reply.includes('08:00') && reply.includes('20:00'), 'E-7 澄清卡给两个候选钟点');
  ok(!reply.includes('09:00'), 'E-8 澄清卡不出现 9:00（不默认）');

  // 群聊未 @ ⇒ 不抢建（inGroupNoMention）
  const db4 = mkDb();
  const w4 = wire(db4, 'ch-e4', 'feishu');
  await w4.handler('u-e4', '每天 9:00 汇总日报', 'group', {});
  eq(scheduleCount(db4), 0, 'E-9 群聊未 @ 机器人 ⇒ 不建定时计划');
}

// ─────────────────────────────────────────────────────────────
// F｜旧回归不打折 + 静态口径（纯函数零 import / 单一真源）
// ─────────────────────────────────────────────────────────────
function sectionF(): void {
  console.log('\n=== F 旧回归（im-intent / im-intent-confirmation） + 静态口径 ===');

  // im-intent-confirmation 旧行为逐条不变
  const p = buildPendingIntent('create', '  帮我安排一个周报  ', 1000);
  eq(p.expiresAt, 1000 + INTENT_CONFIRMATION_TTL_MS, 'F-1 确认 TTL 仍为 30 分钟');
  eq(p.summary, '帮我安排一个周报', 'F-2 create 摘要仍压成一行');
  ok(intentConfirmationPrompt('create', '周报').includes('我理解你想建单') && intentConfirmationPrompt('create', '周报').includes('回复「确认」执行'), 'F-3 create 文案不变');
  ok(intentConfirmationPrompt('start', '周报').includes('我理解你想启动'), 'F-4 start 文案不变');
  ok(intentConfirmationPrompt('schedule', '每天 09:00 · 汇总日报') === '我理解你想建定时任务：「每天 09:00 · 汇总日报」。回复「确认」启用，回复「取消」放弃。', 'F-5 schedule 文案按方案 §5.2 措辞');
  eq([parseConfirmationReply('确认'), parseConfirmationReply('取消。'), parseConfirmationReply('确认执行')], ['confirm', 'cancel', null], 'F-6 确认词表不改（整句匹配）');
  const card = scheduleConfirmationCard({ label: '每天 09:00', summary: '汇总日报', metaLine: '时区：Asia/Shanghai' });
  ok(card.startsWith('我理解你想建定时任务：「每天 09:00 · 汇总日报」。') && card.includes('时区：Asia/Shanghai'), 'F-7 确认卡 = 方案文案 + 元信息行');
  eq(
    scheduleCardMeta({ timezone: TZ, nextRunAt: '2026-12-18T01:00:00.000Z', scheduleId: 'abcdef1234567890' }),
    '时区：Asia/Shanghai · 下次触发：2026-12-18 09:00 · 计划编号：abcdef12',
    'F-8 确认卡元信息（时区 / 下次触发 / 编号）',
  );
  ok(scheduleHighRiskText({ label: '每天 09:00', summary: '删除生产数据库', riskLabels: ['删除 / 清空 / 破坏性操作'], scheduleId: 'abcdef1234567890' }).includes('已转授权台'), 'F-9 高危回执含「已转授权台」');
  ok(scheduleDuplicateText({ scheduleId: 'abcdef1234567890', enabled: false, label: '每天 09:00', summary: '汇总日报' }).includes('已有相同计划（编号 abcdef12）'), 'F-10 幂等回执含编号');
  ok(scheduleEnabledText({ scheduleId: 'abcdef1234567890', label: '每天 09:00', summary: '汇总日报', timezone: TZ, nextRunAt: '2026-12-18T01:00:00.000Z' }).includes('下次触发 2026-12-18 09:00'), 'F-11 启用回执含下次触发');

  // im-intent 旧判定抽查（无定时词的消息不受影响）
  eq(decideImIntent({ text: '查看系统状态' }).route, 'query', 'F-12 「查看系统状态」仍判查询');
  eq(decideImIntent({ text: '帮助' }).route, 'help', 'F-13 「帮助」仍判帮助');
  eq(decideImIntent({ text: '开始 周报任务' }).route, 'start', 'F-14 「开始 …」仍判启动');
  eq(decideImIntent({ text: '今天天气不错' }).route, 'ambiguous', 'F-15 「今天天气不错」仍落待澄清（不建单）');
  eq(decideImIntent({ text: '每天 9:00 汇总日报', chatType: 'group', mentionsBot: false }).route, 'group_silent', 'F-16 群聊未 @ 仍静默');

  // 静态口径：解析模块纯函数零 IO 零时钟
  const intentSrc = readSrc('apps/worker-ant-desktop/src/main/core/im-schedule-intent.ts');
  eq((intentSrc.match(/^import\s/mg) ?? []).length, 0, 'F-17 im-schedule-intent.ts 零 import（纯函数）');
  ok(!/Date\.now\s*\(/.test(intentSrc), 'F-18 im-schedule-intent.ts 不调 Date.now（now 由调用方传入）');
  ok(!/node:fs|node:path|electron/.test(intentSrc), 'F-19 im-schedule-intent.ts 零 IO / 零 electron');

  // 单一真源：高危判据只认 S1 schedule-risk；路由不另写高危词表
  const routerSrc = readSrc('apps/worker-ant-desktop/src/main/services/im-router.ts');
  ok(/import \{ assessScheduleRisk \} from '\.\.\/core\/schedule-risk\.js'/.test(routerSrc), 'F-20 路由复用 S1 schedule-risk（单一真源）');
  ok(!/删除\|清空/.test(routerSrc), 'F-21 路由不另写高危词表');
  ok(routerSrc.includes('handleScheduleIntent(') && routerSrc.includes('handleScheduleConfirmation('), 'F-22 定时意图入口与确认分支真的接线');
  ok(routerSrc.includes('toggleSchedule(') && routerSrc.includes('deleteSchedule('), 'F-23 启用/删除复用 schedule-store（不另写 SQL 落库）');
  ok(routerSrc.includes('pendingIntentConfirmations.set(') && routerSrc.includes('buildPendingIntent(\'schedule\''), 'F-24 定时确认态走既有待确认 Map（确认分支认领）');

  // 授权台第四本账接线
  const inboxSrc = readSrc('apps/worker-ant-desktop/src/main/core/im/approval-inbox.ts');
  ok(inboxSrc.includes("import { assessScheduleRisk } from '../schedule-risk.js'"), 'F-25 授权台复用同一判据（不另写词表）');
  ok(inboxSrc.includes('pendingHighRiskSchedules') && inboxSrc.includes('schedules: pendingHighRiskSchedules(db)'), 'F-26 buildApprovalInbox 含第四本账');
  eq(MAX_INBOX_ITEMS, 7, 'F-27 授权台每段上限仍为 7（Miller 7±2）');

  // 确认态扩展
  const confSrc = readSrc('apps/worker-ant-desktop/src/main/core/im-intent-confirmation.ts');
  ok(/export type PendingIntentKind = 'create' \| 'start' \| 'schedule'/.test(confSrc), 'F-28 PendingIntentKind 增 schedule');
}

// ─────────────────────────────────────────────────────────────
// G｜运行回执：定时任务的完成通知带一行来源
// ─────────────────────────────────────────────────────────────
function sectionG(): void {
  console.log('\n=== G 运行回执：定时任务完成通知带来源行 ===');
  const db = mkDb();
  db.prepare(
    `INSERT INTO wa_schedules (id, project_id, cron, kind, prompt, acceptance, enabled, next_run_at, timezone, title)
     VALUES ('sched-g1', 'p1', '0 9 * * *', 'cron', '汇总日报', '', 1, '2026-12-18T01:00:00.000Z', 'Asia/Shanghai', '汇总日报')`,
  ).run();
  db.prepare(
    "INSERT INTO wa_tasks (id, project_id, title, status, source, context_json) VALUES ('task-g1', 'p1', '汇总日报', 'completed', 'cron', ?)",
  ).run(JSON.stringify({ schedule_id: 'sched-g1' }));
  const notice = buildTaskNotice(db as never, 'task-g1', 'completed');
  ok(notice.message.includes('来自定时计划《汇总日报》'), 'G-1 定时任务回执含来源行「来自定时计划《标题》」', notice.message);
  ok(notice.message.includes('下次 2026-12-18 09:00'), 'G-2 来源行含下次触发（按计划时区）', notice.message);

  db.prepare(
    "INSERT INTO wa_tasks (id, project_id, title, status, source, context_json) VALUES ('task-g2', 'p1', '普通任务', 'completed', 'user', '{}')",
  ).run();
  const normal = buildTaskNotice(db as never, 'task-g2', 'completed');
  ok(!normal.message.includes('来自定时计划'), 'G-3 普通任务回执不带来源行（旧文案不变）');
}

async function main(): Promise<void> {
  console.log('== zx_20261217_2 S2: IM 一句话建定时任务——解析 → 确认 → 启用 ==');
  sectionA();
  await sectionB();
  await sectionC();
  await sectionD();
  await sectionE();
  sectionF();
  sectionG();
  console.log(`\n[rr_zx_20261217_2_s2] ${pass} passed, ${fail} failed`);
  // ⚠ 用 `process.exitCode` 而非 `process.exit()`：stdout 为管道时是异步写，立刻 exit 会丢尾部日志（含汇总账）。
  process.exitCode = fail === 0 ? 0 : 1;
}

void main();
