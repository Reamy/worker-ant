import fs from 'node:fs';
import path from 'node:path';
import type { RrHarness } from '../rr_zx_20261203_5.js';
import { stripKeepingLines } from '../lib/rr-pins.js';
import { clearTerminalPauseKeys, clearTerminalPauseKeysInDb } from '../../apps/worker-ant-desktop/src/main/core/pause-settlement.js';
import { rewriteStalledNoteOnAutoResume } from '../../apps/worker-ant-desktop/src/main/core/pause-reason.js';

/** S5「净」：终态清理 + 停摆文案与自动恢复对齐。 */
export function runS5(h: RrHarness): void {
  console.log('\n=== S5 净：终态清理 + 停摆文案 ===');

  // ── 1. 纯函数：只清等待两键，不动 pause_note ────────────────────────────────
  {
    const ctx: Record<string, unknown> = {
      awaiting_input: { question: 'q', asked_at: '2026-12-03T06:24:49.398Z' },
      pending_approval: { kind: 'path' },
      pause_note: '[停摆] 旧说明',
      task_goal: { goal: 'g' },
    };
    h.eq(clearTerminalPauseKeys(ctx), true, 'S5-1 有等待键 => 返回 true（0→1 正面断言）');
    h.ok(!('awaiting_input' in ctx), 'S5-2 awaiting_input 已清');
    h.ok(!('pending_approval' in ctx), 'S5-3 pending_approval 已清');
    h.eq(ctx.pause_note, '[停摆] 旧说明', 'S5-4 pause_note 保留（历史说明不在此清）');
    h.eq(ctx.task_goal, { goal: 'g' }, 'S5-5 兄弟键不被波及');
    h.eq(clearTerminalPauseKeys(ctx), false, 'S5-6 无等待键 => 返回 false（不谎报清过）');
  }

  // ── 2. DB 读改写口：只改 context_json，不抛 ────────────────────────────────
  {
    const db = h.mkdb();
    const ctx = {
      awaiting_input: { question: 'q' },
      pending_approval: { kind: 'privilege' },
      pause_note: '[停摆] 旧说明',
      task_goal: { goal: 'g' },
    };
    db.prepare("INSERT INTO wa_tasks (id, project_id, title, description, status, context_json) VALUES ('t1','p','T','','completed',?)").run(JSON.stringify(ctx));
    h.eq(clearTerminalPauseKeysInDb(db, 't1'), true, 'S5-7 终态清理落库返回 true');
    const row = db.prepare("SELECT context_json FROM wa_tasks WHERE id='t1'").get() as { context_json: string };
    const after = JSON.parse(row.context_json) as Record<string, unknown>;
    h.ok(!('awaiting_input' in after), 'S5-8 落库后 awaiting_input 不存在');
    h.ok(!('pending_approval' in after), 'S5-9 落库后 pending_approval 不存在');
    h.eq(after.pause_note, '[停摆] 旧说明', 'S5-10 落库后 pause_note 仍在');
    h.eq(clearTerminalPauseKeysInDb(db, 'no-such-task'), false, 'S5-11 任务不存在 => false，不抛');
  }

  // ── 3. 停摆说明改写：只认 [停摆] 前缀 ──────────────────────────────────────
  {
    h.eq(
      rewriteStalledNoteOnAutoResume('[停摆] 本任务不会自动恢复', '后台作业已退出，任务已由调度自动续跑。'),
      '[已自动恢复] 后台作业已退出，任务已由调度自动续跑。',
      'S5-12 [停摆] 说明改写为 [已自动恢复]',
    );
    h.eq(rewriteStalledNoteOnAutoResume('[其他] 说明', 'x'), null, 'S5-13 非 [停摆] 说明不覆盖');
    h.eq(rewriteStalledNoteOnAutoResume(null, 'x'), null, 'S5-14 无说明不覆盖');
  }

  // ── 4. 静态接线：五个终态写口清理、两条自动恢复路径改写 ────────────────────
  {
    const read = (p: string): string => stripKeepingLines(fs.readFileSync(path.join(h.root, p), 'utf-8')).join('\n');
    const A = 'apps/worker-ant-desktop/src/main/core';
    h.ok(read(`${A}/tools/control-finalize.ts`).includes('clearTerminalPauseKeys(ctxJson'), 'S5-15 finalize 写口清理');
    h.ok(read(`${A}/exec-finalize.ts`).includes('clearTerminalPauseKeysInDb(db, taskId)'), 'S5-16 run_close 写口清理');
    h.ok(read(`${A}/agent-executor.ts`).includes('clearTerminalPauseKeysInDb(db, taskId)'), 'S5-17 finalize_task 写口清理');
    h.ok(read(`${A}/tools/control.ts`).includes('clearTerminalPauseKeys(tctx)'), 'S5-18 update_task_status 写口清理');
    h.ok(read(`${A}/finalize-by-human.ts`).includes('clearTerminalPauseKeys(ctx)'), 'S5-19 人工收口写口清理');
    h.ok(read(`${A}/task-scheduler.ts`).includes('rewriteStalledNoteOnAutoResume('), 'S5-20 后台作业恢复路径改写停摆说明');
    h.ok(read(`${A}/jobs/ai-task.ts`).includes('rewriteStalledNoteOnAutoResume('), 'S5-21 子任务定局恢复父任务路径改写停摆说明');
  }
}
