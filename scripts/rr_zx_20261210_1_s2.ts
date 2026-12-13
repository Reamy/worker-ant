/**
 * zx_20261210_1 S2 受控回归：自我改进接线与上屏。
 *
 * 覆盖：
 *   A 作业接线：`eval-pair-reconcile` / `feedback-retire-scan` 在生产作业表注册（含首跑与周期）；
 *   B 写侧真跑：`reconcileQualityPairFeedback` 建 `wa_eval_pairs` 表；`runFeedbackTriggeredRetireScan` 不抛；
 *   C 上屏：自省页/待办页渲染 `reliability`；岗位页消费 `feedbackStats`（含 ipc 类型）。
 *
 * 纪律：不碰开发库；临时目录在 data/ 下、跑完删除；断言文案不含失败字形。
 */
import fs from 'node:fs';
import path from 'node:path';
import { checkBuildPins } from './lib/rr-pins.js';
import { initDatabase } from '../apps/worker-ant-desktop/src/main/database.js';
import { reconcileQualityPairFeedback, runFeedbackTriggeredRetireScan } from '../apps/worker-ant-desktop/src/main/core/self-evolve-eval.js';

let pass = 0;
let fail = 0;
function ok(cond: boolean, label: string, detail?: string): void {
  if (cond) { pass++; console.log(`  ok ${label}${detail ? ` — ${detail}` : ''}`); }
  else { fail++; console.error(`  FAIL ${label}${detail ? ` — ${detail}` : ''}`); }
}

const ROOT = path.join(__dirname, '..');
const rd = (p: string): string => fs.readFileSync(path.join(ROOT, p), 'utf-8');

function main(): void {
  checkBuildPins(ok);
  const jobs = rd('apps/worker-ant-desktop/src/main/core/jobs/index.ts');
  const self = rd('apps/worker-ant-desktop/renderer/src/pages/SelfEvolvePage.tsx');
  const inbox = rd('apps/worker-ant-desktop/renderer/src/pages/InboxPage.tsx');
  const ipc = rd('apps/worker-ant-desktop/renderer/src/lib/ipc.ts');
  const pos = rd('apps/worker-ant-desktop/renderer/src/pages/PositionsPage.tsx');

  console.log('\n【A】作业接线');
  ok(jobs.includes("reconcileQualityPairFeedback, runFeedbackTriggeredRetireScan") || (jobs.includes('reconcileQualityPairFeedback') && jobs.includes('runFeedbackTriggeredRetireScan')),
    '作业模块引入两个 S6 写侧函数');
  ok(jobs.includes("scheduler.register('eval-pair-reconcile'") && jobs.includes("scheduler.enqueue('eval-pair-reconcile'"),
    '双栏对账作业已注册并入队（首跑 + 周期）');
  ok(jobs.includes("scheduler.register('feedback-retire-scan'") && jobs.includes("scheduler.enqueue('feedback-retire-scan'"),
    '反馈触发退役作业已注册并入队（首跑 + 周期）');

  console.log('\n【B】写侧真跑（临时库）');
  const dataDir = fs.mkdtempSync(path.join(ROOT, 'data', 'tmp_s2_rr_'));
  try {
    const db = initDatabase(dataDir) as unknown as Parameters<typeof reconcileQualityPairFeedback>[0];
    const emit = (): void => { /* 事件写入由真事件总线负责；夹具只验函数与建表 */ };
    const r = reconcileQualityPairFeedback(db, { emit, now: Date.now() });
    ok(r.ok === true && r.emitterMissing === false, '双栏对账真跑成功（emitter 在位）', JSON.stringify({ rows: r.rows, inserted: r.inserted, deviations: r.deviations }));
    const t = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='wa_eval_pair_stats'").get() as { name?: string } | undefined;
    ok(t?.name === 'wa_eval_pair_stats', '生产路径会建 wa_eval_pair_stats 表（此前生产库没有）');
    const s = runFeedbackTriggeredRetireScan(db, { emit, now: Date.now() });
    ok(Array.isArray(s.candidates) && s.emitterMissing === false, '反馈触发退役扫描真跑不抛（空窗如实 scanned）', JSON.stringify({ scanned: s.scanned, candidates: s.candidates.length }));
  } finally {
    try { fs.rmSync(dataDir, { recursive: true, force: true }); } catch { /* 清理失败不影响断言 */ }
  }

  console.log('\n【C】上屏与类型');
  ok(self.includes('summary.reliability') && self.includes('data-eval-reliability'), '自省页渲染可靠性维度');
  ok(inbox.includes('impSummary?.reliability') && inbox.includes('data-eval-reliability'), '待办页渲染可靠性维度');
  ok(ipc.includes('feedbackStats?:') && ipc.includes("scope: 'position' | 'project'"), 'positions:skills 类型含 feedbackStats');
  ok(pos.includes('skillFeedbackStats') && pos.includes('反馈提及'), '岗位页消费并展示反馈提及');

  console.log(`\n汇总：${pass} 通过 / ${fail} 失败`);
  if (fail > 0) process.exit(1);
}

main();
