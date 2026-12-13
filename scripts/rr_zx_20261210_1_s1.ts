/**
 * zx_20261210_1 S1 受控回归：通知可达（ask_user + 完成推送）。
 *
 * 覆盖：
 *   A 目标解析（真调 `resolveImNotifyTargets`）：GUI 任务无 origin ⇒ 回落最近一条 1:1 私聊；
 *   B ask_user 接线：执行体不再以 `ctx.channel && ctx.externalUser` 为前提；接线层含目标回落、
 *     意图账（sent/skipped+no_target/error）与失败 outbox；
 *   C 完成推送：完成类 kind=`task_completed`；人工「标记完成」同样推一条；
 *   D 记账行为（真调 `pushImNotify` 对真库表）：无适配器 ⇒ error + outbox；无目标 ⇒ skipped no_target；
 *   E build 钉（`checkBuildPins`）。
 *
 * 纪律：不碰开发库；临时目录在 data/ 下、跑完删除；断言文案不含失败字形。
 */
import fs from 'node:fs';
import path from 'node:path';
import { checkBuildPins } from './lib/rr-pins.js';
import { initDatabase } from '../apps/worker-ant-desktop/src/main/database.js';
import { pushImNotify, resolveImNotifyTargets } from '../apps/worker-ant-desktop/src/main/core/im/im-notify.js';

let pass = 0;
let fail = 0;
function ok(cond: boolean, label: string, detail?: string): void {
  if (cond) { pass++; console.log(`  ok ${label}${detail ? ` — ${detail}` : ''}`); }
  else { fail++; console.error(`  FAIL ${label}${detail ? ` — ${detail}` : ''}`); }
}
function eq(actual: unknown, expect: unknown, label: string): void {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expect);
  ok(a === e, label, `${a} vs ${e}`);
}

const ROOT = path.join(__dirname, '..');
const rd = (p: string): string => fs.readFileSync(path.join(ROOT, p), 'utf-8');

async function main(): Promise<void> {
  checkBuildPins(ok);

  const exe = rd('apps/worker-ant-desktop/src/main/core/agent-executor.ts');
  const idx = rd('apps/worker-ant-desktop/src/main/index.ts');
  const pipc = rd('apps/worker-ant-desktop/src/main/ipc/project.ipc.ts');

  console.log('\n【A】目标解析：GUI 任务回落最近 1:1 私聊');
  const dataDir = fs.mkdtempSync(path.join(ROOT, 'data', 'tmp_s1_rr_'));
  const db = initDatabase(dataDir) as unknown as Parameters<typeof pushImNotify>[0];
  try {
    db.prepare("INSERT INTO wa_projects (id, name, status) VALUES ('p1','p','active')").run();
    db.prepare("INSERT INTO wa_im_channels (id, channel_type, status) VALUES ('w','wechat','active')").run();
    db.prepare("INSERT INTO wa_im_conversations (id, channel_id, external_user_id, direction, created_at, message_json) VALUES ('c1','w','ownerX','inbound',datetime('now'),'{\"chat_type\":\"direct\"}')").run();
    db.prepare("INSERT INTO wa_tasks (id, project_id, title, status, context_json) VALUES ('g1','p1','GUI任务','completed','{}')").run();
    const ts = resolveImNotifyTargets(db, 'g1', true);
    ok(ts.length === 1 && ts[0]!.externalUserId === 'ownerX' && ts[0]!.channelType === 'wechat',
      '无 origin 的 GUI 任务 → 目标=最近 1:1 私聊（ownerX）', JSON.stringify(ts));

    console.log('\n【D】记账行为（真调 pushImNotify）');
    await pushImNotify(db, 'g1', '✅ 任务已完成', 'task_completed');
    const row = db.prepare("SELECT outcome, detail FROM wa_im_notify_log WHERE task_id='g1' AND kind='task_completed' ORDER BY at DESC LIMIT 1").get() as { outcome?: string; detail?: string } | undefined;
    ok(row?.outcome === 'error' && String(row?.detail).includes('targets=0/1'),
      '无适配器 ⇒ 意图账 error 且计入 0/1（不静默）', JSON.stringify(row));
    const ob = db.prepare("SELECT kind FROM wa_im_outbox WHERE task_id='g1' ORDER BY rowid DESC LIMIT 1").get() as { kind?: string } | undefined;
    eq(ob?.kind, 'task_completed', '失败落 outbox（kind 与意图账同源）');

    db.prepare("DELETE FROM wa_im_conversations").run();
    db.prepare("INSERT INTO wa_tasks (id, project_id, title, status, context_json) VALUES ('g2','p1','无目标任务','completed','{}')").run();
    await pushImNotify(db, 'g2', '✅ 任务已完成', 'task_completed');
    const skipped = db.prepare("SELECT outcome, detail FROM wa_im_notify_log WHERE task_id='g2' AND kind='task_completed' ORDER BY at DESC LIMIT 1").get() as { outcome?: string; detail?: string } | undefined;
    ok(skipped?.outcome === 'skipped' && String(skipped?.detail).includes('no_target'),
      '无目标 ⇒ skipped + no_target（必落账）', JSON.stringify(skipped));
  } finally {
    try { fs.rmSync(dataDir, { recursive: true, force: true }); } catch { /* 清理失败不影响断言 */ }
  }

  console.log('\n【B】ask_user 接线');
  ok(exe.includes('ctx.sendImAskUser({') && !/if\s*\(ctxJson\.channel\s*&&\s*ctxJson\.externalUser\)/.test(exe),
    '执行体不再以 channel/externalUser 为前提（GUI 任务也交接线层裁定）');
  ok(exe.includes("String(ctxJson.channel ?? '')") && exe.includes("String(ctxJson.externalUser ?? '')"),
    '执行体把空值如实交给接线层（不自行早退）');
  ok(idx.includes('resolveImNotifyTargets(db, taskId, true)'), '接线层用统一目标解析回落');
  ok(idx.includes("kind: 'ask_user', outcome: 'skipped', detail: 'no_target'"), '无目标落 skipped+no_target');
  ok(/kind: 'ask_user', outcome: 'sent'/.test(idx), '成功落 sent');
  ok(/kind: 'ask_user', outcome: 'error'/.test(idx) && idx.includes('enqueueImOutbox'), '失败落 error + outbox 补发');

  console.log('\n【C】完成推送');
  ok(idx.includes("'task_completed'") && idx.includes('pushImNotify(db, taskId, message, kind)'),
    '完成/进度分流：完成类 kind=task_completed');
  ok(pipc.includes("pushImNotify(db, id, buildTaskNotice(db, id, 'completed').message, 'task_completed')"),
    '人工「标记完成」同样推 IM（kind=task_completed）');
  ok(/if \(task\.status !== 'completed'\)/.test(pipc), '幂等完成不重复推送');

  console.log(`\n汇总：${pass} 通过 / ${fail} 失败`);
  if (fail > 0) process.exit(1);
}

void main();
