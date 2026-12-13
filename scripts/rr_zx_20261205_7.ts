/**
 * zx_20261205_7「齐·扫·闸」受控回归。
 *
 * A collectMilestones：无声明时按标题/排期表推断号段；S 方案正文里的旧 M9 不再被收
 * B pruneUndeclaredPendingMilestones：只删 pending+无落地+不在 found；doing/done/有落地不碰
 * C plan:backfill 接线：文档 0 份或 found 为空时不清理
 * D finalize：leftover/running 仍有既存阻断；已结束作业摘要进 checks（停止/非零退出可见）
 * E build pin _7
 */
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { checkBuildPins, stripKeepingLines } from './lib/rr-pins.js';

let pass = 0;
let fail = 0;
function ok(cond: boolean, label: string, detail?: string): void {
  if (cond) {
    pass++;
    console.log(`  ok ${label}`);
  } else {
    fail++;
    console.error(`  FAIL ${label}${detail ? ` — ${detail}` : ''}`);
  }
}
const root = path.join(__dirname, '..');
const readCode = (p: string): string => stripKeepingLines(fs.readFileSync(path.join(root, p), 'utf-8')).join('\n');
const A = 'apps/worker-ant-desktop';

async function main(): Promise<void> {
  console.log('\n【A】collectMilestones 号段推断');
  {
    const { collectMilestones } = await import('../apps/worker-ant-desktop/src/main/core/task-accounting.js');
    const noDecl = ['### S1 基线', '### S2 动作面', '正文：与 M9 `daily_cap` 的豁免不同'].join('\n');
    const got = [...collectMilestones(noDecl)].sort();
    ok(got.includes('S1') && got.includes('S2') && !got.includes('M9'), 'A1 无声明 + S 标题 ⇒ 只收 S，不收正文 M9', got.join(','));
    const withDecl = ['> 里程碑编号：S1–S9', '### S1 基线', '### S9 校准', '正文：与 M9 不同'].join('\n');
    const got2 = [...collectMilestones(withDecl)].sort();
    ok(got2.length === 2 && got2[0] === 'S1' && got2[1] === 'S9' && !got2.includes('M9'), 'A2 声明 S1–S9 + 正文 M9 ⇒ 只收 S1/S9', got2.join(','));
    const mDoc = ['### M1 旧方案', '### M2 旧方案'].join('\n');
    const got3 = [...collectMilestones(mDoc)].sort();
    ok(got3.join(',') === 'M1,M2', 'A3 纯 M 标题 ⇒ 推断 M（不误判 S）', got3.join(','));
  }

  console.log('\n【B】pruneUndeclaredPendingMilestones');
  {
    const { pruneUndeclaredPendingMilestones } = await import('../apps/worker-ant-desktop/src/main/core/task-accounting.js');
    const db = new DatabaseSync(':memory:') as unknown as Parameters<typeof pruneUndeclaredPendingMilestones>[0];
    (db as unknown as { exec(s: string): void }).exec('CREATE TABLE wa_plan_milestones (plan_task_id TEXT, milestone TEXT, status TEXT, implemented_by_task_id TEXT, updated_at TEXT)');
    const ins = (db as unknown as { prepare(s: string): { run(...a: unknown[]): unknown } }).prepare('INSERT INTO wa_plan_milestones VALUES (?,?,?,?,?)');
    ins.run('p', 'S1', 'pending', null, '');
    ins.run('p', 'S2', 'pending', '', '');
    ins.run('p', 'M9', 'pending', null, '');
    ins.run('p', 'S3', 'doing', null, '');
    ins.run('p', 'S4', 'pending', 'task-4', '');
    const pruned = pruneUndeclaredPendingMilestones(db, 'p', ['S1', 'S2']);
    ok(pruned.join(',') === 'M9', 'B1 只删 M9（pending+无落地+不在 found）', pruned.join(','));
    const left = (db as unknown as { prepare(s: string): { all(...a: unknown[]): unknown[] } })
      .prepare('SELECT milestone,status FROM wa_plan_milestones ORDER BY milestone').all() as Array<{ milestone: string; status: string }>;
    ok(left.some((r) => r.milestone === 'S3' && r.status === 'doing'), 'B2 doing 不碰');
    ok(left.some((r) => r.milestone === 'S4' && r.status === 'pending'), 'B3 有落地任务不碰');
    ok(left.some((r) => r.milestone === 'S1') && left.some((r) => r.milestone === 'S2'), 'B4 found 内的 pending 不碰');
  }

  console.log('\n【C】plan:backfill 接线');
  {
    const admin = readCode(`${A}/src/main/ipc/admin.ipc.ts`);
    const bf = readCode(`${A}/src/main/core/plan-milestone-backfill.ts`);
    // zx_20261206_1 S19：回填抽到唯一实现；断言按**符号**重定向到新真源（不是放宽）。
    ok(/backfillPlanMilestones\(/.test(admin), 'C0 手工回填委托唯一实现');
    ok(/pruneUndeclaredPendingMilestones\(db, planTaskId, found\)/.test(bf), 'C1 重扫调用对账');
    ok(/docCount > 0 && found\.size > 0/.test(bf), 'C2 零文档/零取号不清理（无证据不删）');
    const ui = readCode(`${A}/renderer/src/hooks/useMilestoneBoard.ts`);
    ok(/prunedNote/.test(ui) && /清理未声明 pending/.test(ui), 'C3 回执显示清理项');
  }

  console.log('\n【D】finalize 后台作业账');
  {
    const cf = readCode(`${A}/src/main/core/tools/control-finalize.ts`);
    ok(/blockingBackgroundJobs\(db, taskId\)/.test(cf), 'D1 running/leftover 仍阻断（既有闸）');
    ok(/listBackgroundJobs\(db, \{ taskId, limit: 10 \}\)/.test(cf), 'D2 已结束作业也读');
    ok(/本任务后台作业 \$\{jobs\.length\} 个/.test(cf), 'D3 摘要进 checks');
    ok(/已停止\/非零退出/.test(cf), 'D4 停止/非零退出逐条可见');
  }

  checkBuildPins(ok, { distDir: path.join(root, 'apps/worker-ant-desktop/dist') });

  console.log(`\n结果: ${pass} 通过, ${fail} 失败`);
  if (fail > 0) process.exit(1);
}

main().catch((e) => { console.error(e); process.exit(1); });
