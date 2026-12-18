// zx_20261215_2 S2 手动冒烟（真时钟）：主进程 20s 扫描循环 +「每 1 分钟」interval 计划 ⇒ 30s 内出 cron 任务行。
//
// 复现口径（无 GUI 可点时用**同一实现、同一参数**）：
//   · renderer 管理页新建「每 1 分钟」计划 → 传给 main 的入参即 { kind:'interval', intervalSeconds:60 }；
//   · main 侧 `schedule:create` 调的是 `createSchedule(db, input)`（此处直调同一函数）；
//   · 扫描循环按生产同款挂法：`setTimeout(5s) + setInterval(20s)`（调度周期 `SCHEDULE_SCAN_INTERVAL_MS`）；
//   · 判据：**30s 内** `wa_tasks` 出现 `source='cron'` / `status='pending'` / `context_json.schedule_id` 命中本计划的任务行。
//
// 跑法：WA_DB_DRIVER=node-sqlite apps/worker-ant-desktop/node_modules/.bin/tsx scripts/smoke-zx_20261215_2_s2.ts
import fs from 'node:fs';
import path from 'node:path';
import { initDatabase } from '../apps/worker-ant-desktop/src/main/database.js';
import { createSchedule, type ScheduleDb } from '../apps/worker-ant-desktop/src/main/core/schedule-store.js';
import { SCHEDULE_SCAN_INTERVAL_MS, createScheduleTrigger } from '../apps/worker-ant-desktop/src/main/core/schedule-trigger.js';

const ROOT = path.join(__dirname, '..');

async function main(): Promise<void> {
  const dir = fs.mkdtempSync(path.join(ROOT, 'data', 'tmp_s2_smoke_'));
  const db = initDatabase(dir) as unknown as ScheduleDb;
  let timer: NodeJS.Timeout | null = null;
  let firstTimer: NodeJS.Timeout | null = null;
  try {
    db.prepare("INSERT INTO wa_projects (id, name, status) VALUES ('p1', '冒烟项目', 'active')").run();

    // ① renderer「新建一条每 1 分钟计划」→ 同一入参、同一函数
    const t0 = Date.now();
    const plan = createSchedule(db, { prompt: '每1分钟冒烟：落一枚 cron 任务行', kind: 'interval', intervalSeconds: 60 });
    console.log(`[smoke] 计划已建：id=${plan.id} next_run_at=${plan.next_run_at} kind=${plan.kind}`);
    console.log(`[smoke] 新建即到点？ ${plan.next_run_at === new Date(t0).toISOString() || Math.abs(new Date(plan.next_run_at!).getTime() - t0) < 1000}`);

    // ② 生产同款挂法：5s 后首次扫 + 之后每 20s 一跳
    const trigger = createScheduleTrigger({ db });
    const tick = () => {
      try { trigger.scanOnce(); } catch (e) { console.error('[smoke] scan 失败', (e as Error).message); }
    };
    firstTimer = setTimeout(tick, 5_000);
    timer = setInterval(tick, SCHEDULE_SCAN_INTERVAL_MS);

    // ③ 每秒看一次库，最多等 30s
    const deadline = t0 + 30_000;
    let row: { id?: string; status?: string; source?: string; context_json?: string } | undefined;
    for (;;) {
      row = db
        .prepare("SELECT id, status, source, context_json FROM wa_tasks WHERE source='cron' ORDER BY created_at ASC LIMIT 1")
        .get() as typeof row;
      if (row?.id) break;
      if (Date.now() > deadline) break;
      await new Promise((r) => setTimeout(r, 1_000));
    }
    const elapsed = Date.now() - t0;
    if (!row?.id) {
      console.error(`[smoke] FAIL：30s 内未出现 source='cron' 的任务行（elapsed=${elapsed}ms）`);
      process.exitCode = 1;
      return;
    }
    const ctx = JSON.parse(String(row.context_json ?? '{}')) as Record<string, unknown>;
    const sched = db.prepare('SELECT last_run_at, next_run_at FROM wa_schedules WHERE id = ?').get(plan.id) as
      | { last_run_at?: string; next_run_at?: string }
      | undefined;
    console.log(`[smoke] ok 30s 内落出 cron 任务行：task=${row.id} status=${row.status} source=${row.source} elapsed=${elapsed}ms`);
    console.log(`[smoke] context_json=${JSON.stringify(ctx)}`);
    console.log(`[smoke] schedule last_run_at=${sched?.last_run_at} next_run_at=${sched?.next_run_at}`);
    const okAll =
      elapsed <= 30_000 &&
      row.source === 'cron' &&
      row.status === 'pending' &&
      ctx.schedule_id === plan.id &&
      ctx.cron === true &&
      !!sched?.last_run_at &&
      new Date(sched?.next_run_at ?? 0).getTime() > Date.now();
    console.log(`[smoke] ${okAll ? 'PASS' : 'FAIL'}（elapsed=${elapsed}ms ≤ 30000 · source=cron · pending · schedule_id 命中 · next_run_at 已推进）`);
    if (!okAll) process.exitCode = 1;
  } finally {
    if (firstTimer) clearTimeout(firstTimer);
    if (timer) clearInterval(timer);
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ }
  }
}

void main();
