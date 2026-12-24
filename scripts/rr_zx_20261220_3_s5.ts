/**
 * zx_20261220_3 S5 受控回归 —— IM→桌面事件链补全。
 *
 * 覆盖（真源直引、零网络）：
 *   A resumeWithQuota（真实现 + 内存库 + 注入 emitter）：paused→pending 发 status+answer；已 pending 不重发 status；
 *   B 事件归类：task.answer_recorded / external.intent_decided → approval.needed；APPROVAL_LIVE_TYPES 含三项；
 *   C 静态接线：main 转发/装配、im-router 两处补事件、InboxPage pq liveTypes、TaskDetailPage 重拉+60s 兜底+行数棘轮、
 *     两本账订阅 + 兜底、event-bus union。
 * 纪律：断言文案不含失败字形；零网络、不依赖真实墙钟。
 */
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  setAnswerEmitter,
  setStatusEmitter,
  resumeWithQuota,
} from '../apps/worker-ant-desktop/src/main/core/pause-settlement.js';
import { classifyAppEvent } from '../apps/worker-ant-desktop/src/main/core/app-event-channel.js';
import { APPROVAL_LIVE_TYPES } from '../apps/worker-ant-desktop/renderer/src/lib/approval-live.js';

import { installTaskDetailSourceRedirect } from './lib/task-detail-src.js';
installTaskDetailSourceRedirect();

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
  console.log('\n【A】resumeWithQuota 事件（内存库 + 注入 emitter）');
  {
    const db = new DatabaseSync(':memory:');
    db.exec('CREATE TABLE wa_tasks (id TEXT PRIMARY KEY, project_id TEXT, status TEXT, context_json TEXT, updated_at TEXT)');
    db.prepare('INSERT INTO wa_tasks (id, project_id, status, context_json, updated_at) VALUES (?,?,?,?,datetime(\'now\'))').run('t1', 'p1', 'paused', JSON.stringify({ awaiting_input: { asked_at: '2026-12-20 00:00:00' } }));
    db.prepare('INSERT INTO wa_tasks (id, project_id, status, context_json, updated_at) VALUES (?,?,?,?,datetime(\'now\'))').run('t2', 'p1', 'paused', '{}');
    const statuses: Array<{ type: string; data: Record<string, unknown> }> = [];
    const answers: Array<{ type: string; data: Record<string, unknown> }> = [];
    setStatusEmitter((type, data) => { statuses.push({ type, data }); });
    setAnswerEmitter((type, data) => { answers.push({ type, data }); });

    resumeWithQuota(db as never, 't1', { answer: { source: 'im', decision: 'confirm' } });
    eq(statuses.length, 1, 'A-1 paused→pending 发 1 条 status_changed（0 到 1）');
    eq([statuses[0]?.type, statuses[0]?.data.newStatus, statuses[0]?.data.oldStatus, statuses[0]?.data.reason, statuses[0]?.data.source],
      ['task.status_changed', 'pending', 'paused', 'resume', 'im'], 'A-2 status 事件字段齐全');
    eq(answers.length, 1, 'A-3 带 answer 发 1 条 answer_recorded');
    eq((db.prepare('SELECT status FROM wa_tasks WHERE id = ?').get('t1') as { status: string }).status, 'pending', 'A-4 任务真写回 pending');

    resumeWithQuota(db as never, 't1', { answer: { source: 'im', decision: 'reply' } });
    eq(statuses.length, 1, 'A-5 已是 pending 再恢复 ⇒ 不重发 status_changed');
    eq(answers.length, 2, 'A-6 答复仍记 answer 事件（不吞）');

    resumeWithQuota(db as never, 't2');
    eq(statuses.length, 2, 'A-7 无 answer 的恢复也发 status_changed');
    eq(answers.length, 2, 'A-8 无 answer 不发 answer_recorded');
    setStatusEmitter(null);
    setAnswerEmitter(null);
    db.close();
  }

  console.log('\n【B】事件归类与 liveTypes');
  {
    eq(classifyAppEvent('task.answer_recorded'), 'approval.needed', 'B-1 task.answer_recorded → approval.needed');
    eq(classifyAppEvent('external.intent_decided'), 'approval.needed', 'B-2 external.intent_decided → approval.needed');
    ok(APPROVAL_LIVE_TYPES.includes('task.answer_recorded' as never), 'B-3 liveTypes 含 task.answer_recorded');
    ok(APPROVAL_LIVE_TYPES.includes('external.intent_decided' as never), 'B-4 liveTypes 含 external.intent_decided');
    ok(APPROVAL_LIVE_TYPES.includes('node.request_pending_admin' as never), 'B-5 liveTypes 含 node.request_pending_admin');
  }

  console.log('\n【C】接线静态断言');
  {
    const idx = read('apps/worker-ant-desktop/src/main/index.ts');
    ok(idx.includes("eventBus.on('task.answer_recorded'") && idx.includes("forwardToRenderer('task.answer_recorded'"), 'C-1 main 转发 task.answer_recorded');
    ok(idx.includes("eventBus.on('external.intent_decided'") && idx.includes("forwardToRenderer('external.intent_decided'"), 'C-2 main 转发 external.intent_decided');
    ok(idx.includes('setStatusEmitter((type, data) => eventBus.emit(type, data))'), 'C-3 main 装配 statusEmitter');
    const eb = read('apps/worker-ant-desktop/src/main/core/event-bus.ts');
    ok(eb.includes("'external.intent_decided'"), 'C-4 event-bus union 注册 external.intent_decided');
    const ir = read('apps/worker-ant-desktop/src/main/services/im-router.ts');
    ok(ir.includes("emitTransient('external.intent_decided'") && ir.includes("eventBus.emit('device.status_changed'"), 'C-5 IM 意图审批/设备授权补事件');
    const inbox = read('apps/worker-ant-desktop/renderer/src/pages/InboxPage.tsx');
    ok(inbox.includes('external.intentPending(), [], { debounceMs: 700, liveTypes: APPROVAL_LIVE_TYPES }'), 'C-6 InboxPage pq 带 liveTypes');
    const td = read('apps/worker-ant-desktop/renderer/src/pages/TaskDetailPage.tsx');
    ok(td.includes('useAppEventRefresher(() => { if (id) void loadProject(); })'), 'C-7 TaskDetailPage 全局 60s 兜底');
    ok(td.includes("event.type === 'task.answer_recorded'") && td.includes("ns === 'pending'"), 'C-8 TaskDetailPage answer 与 pending 重拉分支');
    const tdLines = td.split('\n').length;
    ok(tdLines <= 2777, 'C-9 TaskDetailPage 行数 ≤ 2777 棘轮', String(tdLines));
    const nl = read('apps/worker-ant-desktop/renderer/src/components/im/NotifyLedger.tsx');
    const ia = read('apps/worker-ant-desktop/renderer/src/components/im/IntentAuditLedger.tsx');
    ok(nl.includes("useAppEvent('nodes'") && nl.includes('useAppEventRefresher(') && ia.includes("useAppEvent('nodes'") && ia.includes('useAppEventRefresher('), 'C-10 通知账/理解账订阅刷新 + 兜底');
  }

  console.log(`\n[rr_zx_20261220_3_s5] ${pass} passed, ${fail} failed`);
  process.exit(fail > 0 ? 1 : 0);
}
main();
