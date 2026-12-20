/**
 * zx_20261220_3 S6 受控回归 —— IM 审批台与命令补全（真 routeImMessage + 内存库）。
 *
 * 覆盖：
 *   A matchApprovalReply 多选（单选场景不误判；多选格式/越界不猜）；
 *   B 待审批清单 + 审批 <序号> <选项> 端到端（真路由，落库/入队/回执）；
 *   C 多选 ask_user 经 DB 回退完成（[用户选择: X + Z] 与 answer value）；
 *   D 查看任务（命中/未命中/等待问题选项）；重放失败任务（失败重启/完成拒绝/暂停引导）；
 *   E 多任务审批歧义 → 列候选标题/短码/选项，不再只报数量；审批命令可解歧义。
 * 纪律：断言文案不含失败字形；零网络、不依赖真实墙钟。
 */
import crypto from 'node:crypto';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { routeImMessage } from '../apps/worker-ant-desktop/src/main/services/im-router.js';
import { matchApprovalReply } from '../apps/worker-ant-desktop/src/main/core/im/options.js';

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

const CH = 'wechat-personal';
const SCHEMA = `
CREATE TABLE wa_projects (id TEXT PRIMARY KEY, name TEXT NOT NULL, status TEXT DEFAULT 'active', working_dir TEXT DEFAULT '', context_json TEXT DEFAULT '{}', created_at TEXT DEFAULT (datetime('now')), updated_at TEXT DEFAULT (datetime('now')));
CREATE TABLE wa_tasks (id TEXT PRIMARY KEY, project_id TEXT, title TEXT NOT NULL, description TEXT DEFAULT '', status TEXT DEFAULT 'pending', context_json TEXT DEFAULT '{}', priority INTEGER DEFAULT 0, source TEXT DEFAULT 'user', position_id TEXT NOT NULL DEFAULT '', created_at TEXT DEFAULT (datetime('now')), updated_at TEXT DEFAULT (datetime('now')));
CREATE TABLE wa_task_conversations (id TEXT PRIMARY KEY, task_id TEXT, role TEXT NOT NULL, content TEXT DEFAULT '', token_count INTEGER DEFAULT 0, created_at TEXT DEFAULT (datetime('now')));
CREATE TABLE wa_im_conversations (id TEXT PRIMARY KEY, channel_id TEXT, external_user_id TEXT, direction TEXT DEFAULT 'inbound', message_json TEXT DEFAULT '{}', task_id TEXT, created_at TEXT DEFAULT (datetime('now')), status TEXT DEFAULT 'sent', last_error TEXT DEFAULT '');
CREATE TABLE wa_jobs (id TEXT PRIMARY KEY, type TEXT NOT NULL, payload TEXT DEFAULT '{}', status TEXT DEFAULT 'pending', retry_count INTEGER DEFAULT 0, max_retries INTEGER DEFAULT 3, scheduled_at TEXT, started_at TEXT, completed_at TEXT, error TEXT, created_at TEXT DEFAULT (datetime('now')));
CREATE TABLE wa_settings (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at TEXT DEFAULT (datetime('now')));
`;
function mkDb(): DatabaseSync {
  const d = new DatabaseSync(':memory:');
  (d as unknown as { transaction: unknown }).transaction = (fn: () => void) => () => fn();
  d.exec(SCHEMA);
  d.prepare("INSERT INTO wa_projects (id, name, status) VALUES ('p1', '项目一', 'active')").run();
  return d;
}
function seedTask(db: DatabaseSync, id: string, title: string, status: string, ctx: Record<string, unknown> = {}, user = 'u1'): void {
  db.prepare('INSERT INTO wa_tasks (id, project_id, title, status, context_json) VALUES (?, ?, ?, ?, ?)')
    .run(id, 'p1', title, status, JSON.stringify({ channel: CH, externalUser: user, ...ctx }));
}
function seedAsk(db: DatabaseSync, taskId: string, content: string): void {
  db.prepare("INSERT INTO wa_task_conversations (id, task_id, role, content) VALUES (?, ?, 'system', ?)").run(crypto.randomUUID(), taskId, content);
}
function send(db: DatabaseSync, text: string, from = 'u1'): { replies: string[]; run: () => Promise<void> } {
  const replies: string[] = [];
  db.prepare("INSERT INTO wa_im_conversations (id, channel_id, external_user_id, direction) VALUES (?, 'ch-1', ?, 'inbound')").run(crypto.randomUUID(), from);
  const ctx = { db, channelId: 'ch-1', channelType: CH, sendReply: async (_to: string, t: string) => { replies.push(t); } };
  return { replies, run: () => routeImMessage(ctx as never, from, text, 'p2p', 'ctx-0', undefined) };
}
const taskStatus = (db: DatabaseSync, id: string): string => (db.prepare('SELECT status FROM wa_tasks WHERE id = ?').get(id) as { status: string }).status;
const jobsOf = (db: DatabaseSync, type: string): number => (db.prepare('SELECT COUNT(*) AS c FROM wa_jobs WHERE type = ?').get(type) as { c: number }).c;

async function main(): Promise<void> {
  console.log('\n【A】matchApprovalReply 多选判定');
  {
    eq(matchApprovalReply(['X', 'Y', 'Z'], '1、3', { multiSelect: true }), { kind: 'multi', selections: [{ index: 0, text: 'X' }, { index: 2, text: 'Z' }] }, 'A-1 「1、3」多选命中 X+Z');
    eq(matchApprovalReply(['X', 'Y', 'Z'], '1,3', { multiSelect: true })?.kind, 'multi', 'A-2 半角逗号多选');
    eq(matchApprovalReply(['X', 'Y', 'Z'], 'X + Z', { multiSelect: true })?.kind, 'multi', 'A-3 选项文本 + 号多选');
    eq(matchApprovalReply(['X', 'Y', 'Z'], '选项1 选项3', { multiSelect: true })?.kind, 'multi', 'A-4 「选项N」写法多选');
    eq(matchApprovalReply(['X', 'Y', 'Z'], '1、9', { multiSelect: true }), null, 'A-5 越界整体不猜');
    eq(matchApprovalReply(['X', 'Y', 'Z'], '是', { multiSelect: true }), { kind: 'confirm' }, 'A-6 多选下确认词仍生效');
    eq(matchApprovalReply(['X', 'Y', 'Z'], '1、3'), null, 'A-7 单选模式不误判多选（旧行为不变）');
    eq(matchApprovalReply(['X', 'Y', 'Z'], '2'), { kind: 'option', index: 1, text: 'Y' }, 'A-8 单选编号仍为 option');
    eq(matchApprovalReply(['X', 'Y', 'Z'], '1、1', { multiSelect: true }), { kind: 'option', index: 0, text: 'X' }, 'A-9 重复同一项收敛为单选');
  }

  console.log('\n【B】待审批清单 + 审批 <序号> <选项>（真路由）');
  {
    const db = mkDb();
    seedTask(db, 'aaaaaaaa-1111', '发布报告', 'paused', {}, 'ub1');
    seedAsk(db, 'aaaaaaaa-1111', '[等待用户输入] 确认发布？ [选项: 发布 / 取消]');
    const s1 = send(db, '待审批', 'ub1');
    await s1.run();
    ok(s1.replies.length === 1 && s1.replies[0]!.includes('待审批') && s1.replies[0]!.includes('发布报告') && s1.replies[0]!.includes('确认发布？') && s1.replies[0]!.includes('发布 / 取消'), 'B-1 待审批列标题/问题/选项', s1.replies[0]);

    const jobsBefore = jobsOf(db, 'resume-ai-task');
    const s2 = send(db, '审批 1 发布', 'ub1');
    await s2.run();
    eq(taskStatus(db, 'aaaaaaaa-1111'), 'pending', 'B-2 审批命令恢复任务（paused→pending）');
    eq(jobsOf(db, 'resume-ai-task') - jobsBefore, 1, 'B-3 入队 resume-ai-task 0→1');
    ok(s2.replies[0]!.includes('收到回复'), 'B-4 回执收到回复', s2.replies[0]);
    const conv = db.prepare("SELECT content FROM wa_task_conversations WHERE task_id = ? AND role = 'user' ORDER BY rowid DESC LIMIT 1").get('aaaaaaaa-1111') as { content: string };
    ok(conv.content.includes('[用户选择: 发布]'), 'B-5 落账 [用户选择: 发布]', conv.content);

    seedTask(db, 'bbbbbbbb-9999', '另一任务', 'paused', {}, 'ub2');
    seedAsk(db, 'bbbbbbbb-9999', '[等待用户输入] 确认？ [选项: 发布 / 取消]');
    const s3 = send(db, '审批 1 不存在选项', 'ub2');
    await s3.run();
    ok(s3.replies[0]?.includes('对不上') && s3.replies[0]?.includes('发布 / 取消'), 'B-6 非法选项如实拒绝并列可选', s3.replies[0]);
  }

  console.log('\n【C】多选 ask_user 经 DB 回退完成');
  {
    const db = mkDb();
    seedTask(db, 'bbbbbbbb-2222', '多选确认', 'paused', { awaiting_input: { question: '选哪些？', multiSelect: true } }, 'uc');
    seedAsk(db, 'bbbbbbbb-2222', '[等待用户输入] 选哪些？ [选项: X / Y / Z]');
    const r = send(db, '1、3', 'uc');
    await r.run();
    eq(taskStatus(db, 'bbbbbbbb-2222'), 'pending', 'C-1 多选回复恢复任务');
    const conv = db.prepare("SELECT content FROM wa_task_conversations WHERE task_id = ? AND role = 'user' ORDER BY rowid DESC LIMIT 1").get('bbbbbbbb-2222') as { content: string };
    ok(conv.content.includes('[用户选择: X + Z]'), 'C-2 多选落账 X + Z', conv.content);
    const row = db.prepare('SELECT context_json FROM wa_tasks WHERE id = ?').get('bbbbbbbb-2222') as { context_json: string };
    const answer = (JSON.parse(row.context_json) as { pause_response?: { decision?: string; value?: string } }).pause_response;
    eq([answer?.decision, answer?.value], ['option', 'X + Z'], 'C-3 answer 账 decision=option value=X + Z');
  }

  console.log('\n【D】查看任务 / 重放失败任务');
  {
    const db = mkDb();
    seedTask(db, 'cccccccc-3333', '周报整理', 'paused', {}, 'ud1');
    seedAsk(db, 'cccccccc-3333', '[等待用户输入] 目录选哪个？ [选项: 下载 / 桌面]');
    db.prepare("INSERT INTO wa_task_conversations (id, task_id, role, content) VALUES (?, ?, 'assistant', '[完成] 已整理 3 个文件')").run(crypto.randomUUID(), 'cccccccc-3333');
    const v1 = send(db, '查看任务 周报', 'ud1');
    await v1.run();
    ok(v1.replies[0]?.includes('周报整理') && v1.replies[0]?.includes('等待回复：目录选哪个？') && v1.replies[0]?.includes('选项：下载 / 桌面'), 'D-1 查看任务命中：状态/等待问题/选项', v1.replies[0]);
    const v2 = send(db, '查看任务 不存在xyz', 'ud2');
    await v2.run();
    ok(v2.replies[0]?.includes('没找到匹配'), 'D-2 查看任务未命中如实说', v2.replies[0]);

    seedTask(db, 'dddddddd-4444', '坏掉的构建任务', 'failed', {}, 'ud3');
    const r1 = send(db, '重放 坏掉的构建', 'ud3');
    await r1.run();
    eq([taskStatus(db, 'dddddddd-4444'), jobsOf(db, 'resume-ai-task')], ['pending', 1], 'D-3 重放失败任务重启并保留对话（pending + job 0→1）');
    ok(r1.replies[0]?.includes('已重放'), 'D-4 回执已重放', r1.replies[0]);

    seedTask(db, 'eeeeeeee-5555', '已完成任务', 'completed', {}, 'ud4');
    const r2 = send(db, '重放 已完成任务', 'ud4');
    await r2.run();
    ok(r2.replies[0]?.includes('无需重放') && taskStatus(db, 'eeeeeeee-5555') === 'completed', 'D-5 完成态任务拒绝重放且状态不变', r2.replies[0]);
    seedTask(db, 'ffffffff-6666', '暂停任务A', 'paused', {}, 'ud5');
    const r3 = send(db, '重放 暂停任务A', 'ud5');
    await r3.run();
    ok(r3.replies[0]?.includes('继续+任务名') && taskStatus(db, 'ffffffff-6666') === 'paused', 'D-6 暂停任务引导用继续（不擅自重启）', r3.replies[0]);
  }

  console.log('\n【E】多任务审批歧义 → 列候选可解歧义');
  {
    const db = mkDb();
    seedTask(db, '11111111-aaaa', '任务甲', 'paused', {}, 'ue');
    seedAsk(db, '11111111-aaaa', '[等待用户输入] 甲要确认吗？ [选项: 是 / 否]');
    seedTask(db, '22222222-bbbb', '任务乙', 'paused', {}, 'ue');
    seedAsk(db, '22222222-bbbb', '[等待用户输入] 乙要确认吗？ [选项: 是 / 否]');
    const amb = send(db, '是', 'ue');
    await amb.run();
    ok(amb.replies[0]?.includes('2 个待审批任务') && amb.replies[0]?.includes('任务甲') && amb.replies[0]?.includes('任务乙') && amb.replies[0]?.includes('审批 <序号或短码>'), 'E-1 歧义回执列候选标题+引导命令', amb.replies[0]);
    eq([taskStatus(db, '11111111-aaaa'), taskStatus(db, '22222222-bbbb')], ['paused', 'paused'], 'E-2 歧义不猜、不恢复任何任务');

    const pick = send(db, '审批 2 是', 'ue');
    await pick.run();
    eq([taskStatus(db, '11111111-aaaa'), taskStatus(db, '22222222-bbbb')], ['paused', 'pending'], 'E-3 审批 2 只恢复第二个任务');
  }

  console.log(`\n[rr_zx_20261220_3_s6] ${pass} passed, ${fail} failed`);
  process.exit(fail > 0 ? 1 : 0);
}
main().catch((e) => { console.error(e); process.exit(1); });
