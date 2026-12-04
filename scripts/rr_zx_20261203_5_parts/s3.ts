import fs from 'node:fs';
import path from 'node:path';
import type { RrHarness } from '../rr_zx_20261203_5.js';
import { stripKeepingLines } from '../lib/rr-pins.js';
import { probeLeftovers, resolveBackgroundJobId } from '../../apps/worker-ant-desktop/src/main/core/background-jobs.js';

function insJob(db: { prepare: (sql: string) => { run: (...a: unknown[]) => unknown } }, id: string, pgid: number, status = 'leftover'): void {
  db.prepare(
    `INSERT INTO wa_background_jobs (id, project_id, task_id, tool, command, pgid, pid, status)
     VALUES (?, 'p', 't1', 'execute_command', 'true', ?, ?, ?)`,
  ).run(id, pgid, pgid, status);
}

/** S3「等」：收口前后台作业探活 + 短 ID 解析。 */
export function runS3(h: RrHarness): void {
  console.log('\n=== S3 等：收口前后台作业探活 + 短 ID ===');

  // ── 1. probeLeftovers：死组 leftover → exited；活组保持 leftover ──────────────
  {
    const db = h.mkdb();
    insJob(db, '7c7ec6ac-dead-4100-8000-000000000001', 11111, 'leftover');
    insJob(db, '7c7ec6ac-live-4100-8000-000000000002', 22222, 'leftover');
    const changed = probeLeftovers(db, { isAlive: (pgid) => pgid === 22222 });
    h.eq(changed, 1, 'S3-1 探活只改死组：changed=1（0→1 正面断言）');
    const dead = db.prepare('SELECT status FROM wa_background_jobs WHERE id = ?').get('7c7ec6ac-dead-4100-8000-000000000001') as { status?: string };
    const live = db.prepare('SELECT status FROM wa_background_jobs WHERE id = ?').get('7c7ec6ac-live-4100-8000-000000000002') as { status?: string };
    h.eq(dead.status, 'exited', 'S3-2 死组 leftover 转 exited');
    h.eq(live.status, 'leftover', 'S3-3 活组保持 leftover（仍会挡住收口）');
  }

  // ── 2. resolveBackgroundJobId：完整 ID 优先、唯一前缀、歧义、不存在 ──────────
  {
    const db = h.mkdb();
    insJob(db, '7c7ec6ac-aaa-4100-8000-000000000001', 33333, 'exited');
    insJob(db, '7c7ec6ac-bbb-4100-8000-000000000002', 44444, 'exited');
    const exact = resolveBackgroundJobId(db, '7c7ec6ac-aaa-4100-8000-000000000001');
    h.eq('id' in exact ? exact.id : '', '7c7ec6ac-aaa-4100-8000-000000000001', 'S3-4 完整 ID 直取');
    const amb = resolveBackgroundJobId(db, '7c7ec6ac');
    h.ok('error' in amb && amb.error === 'ambiguous', 'S3-5 同前缀两行 => ambiguous（不猜）');
    h.eq('error' in amb && amb.error === 'ambiguous' ? amb.candidates.length : 0, 2, 'S3-6 歧义时交出两个候选');
    const one = resolveBackgroundJobId(db, '7c7ec6ac-aaa');
    h.eq('id' in one ? one.id : '', '7c7ec6ac-aaa-4100-8000-000000000001', 'S3-7 唯一前缀解析为完整 ID');
    const missing = resolveBackgroundJobId(db, 'ffffffff');
    h.ok('error' in missing && missing.error === 'not_found', 'S3-8 不存在的 ID => not_found');
  }

  // ── 3. 静态接线：finalize 先探活、错误给完整 ID；工具用解析口 ─────────────────
  {
    const read = (p: string): string => stripKeepingLines(fs.readFileSync(path.join(h.root, p), 'utf-8')).join('\n');
    const fin = read('apps/worker-ant-desktop/src/main/core/tools/control-finalize.ts');
    const probeIdx = fin.indexOf('probeLeftovers(db)');
    const blockIdx = fin.indexOf('blockingBackgroundJobs(db, taskId)');
    h.ok(probeIdx >= 0, 'S3-9 finalize 在册调用 probeLeftovers');
    h.ok(probeIdx >= 0 && blockIdx > probeIdx, 'S3-10 探活在阻塞判定之前');
    h.ok(fin.includes('${j.id}:${j.status}') && !fin.includes('j.id.slice(0, 8)'), 'S3-11 收口错误给完整 ID，不再只给短 ID');

    const shell = read('apps/worker-ant-desktop/src/main/core/tools/shell.ts');
    h.ok(shell.includes('resolveBackgroundJobId(db, args.jobId)'), 'S3-12 wait/yield 用统一解析口');
    h.ok(shell.includes("candidates: resolved.candidates"), 'S3-13 歧义候选如实回给模型');

    const bg = read('apps/worker-ant-desktop/src/main/core/background-jobs.ts');
    h.ok(bg.includes('export function resolveBackgroundJobId('), 'S3-14 解析口在 background-jobs.ts 一处实现');
  }
}
