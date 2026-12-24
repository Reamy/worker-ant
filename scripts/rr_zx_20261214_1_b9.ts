/**
 * zx_20261214_1 B9 受控回归 —— 成本/配额/口径四件（M6/M14/M16/M20）。
 *
 * 钉住四件事：
 *   E-1 预估偏差 `estBiasPct` 落进 `execution_metrics`（完成后详情页可显示，不再只活在执行中）；
 *   Q-1 探索配额按 run 重新起算（不再 `hydrateExploreLedger` 把上一轮计数带回）；
 *   S-1 `rr:all` 汇总把 `skipped(env)` 单列并从“通过”里扣除（不再把未运行记成通过）；
 *   V-1 详情页有「预估偏差 +N%」徽标（≥100% 才出现）。
 *
 * 纪律：零网络 / 零 electron / 零 better-sqlite3（`node:sqlite` 最小 DDL）。
 */
import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';
import { stripKeepingLines } from './lib/rr-pins.js';
import { writeExecutionMetrics } from '../apps/worker-ant-desktop/src/main/core/exec-metrics.js';

import { installTaskDetailSourceRedirect } from './lib/task-detail-src.js';
installTaskDetailSourceRedirect();

const ROOT = path.join(__dirname, '..');

let pass = 0;
let fail = 0;
function ok(cond: boolean, label: string, detail?: string): void {
  if (cond) { pass++; console.log(`  PASS ${label}${detail ? ` — ${detail}` : ''}`); }
  else { fail++; console.error(`  FAIL ${label}${detail ? ` — ${detail}` : ''}`); }
}

function readCode(rel: string): string {
  return stripKeepingLines(fs.readFileSync(path.join(ROOT, rel), 'utf-8')).join('\n');
}

function main(): void {
  console.log('\n【E-1】预估偏差落账');
  const db = new DatabaseSync(':memory:');
  db.exec('CREATE TABLE wa_tasks (id TEXT PRIMARY KEY, context_json TEXT DEFAULT \'{}\');');
  db.prepare('INSERT INTO wa_tasks (id, context_json) VALUES (?, ?)').run('t1', '{}');
  writeExecutionMetrics(db as never, 't1', { archetype: 'code', stepsUsed: 59, totalTokens: 7_300_000, hasDeliverable: true, estBiasPct: 281 });
  const row = db.prepare('SELECT context_json FROM wa_tasks WHERE id = ?').get('t1') as { context_json?: string } | undefined;
  const metrics = JSON.parse(row?.context_json || '{}').execution_metrics || {};
  ok(metrics.estBiasPct === 281, 'E-1a execution_metrics.estBiasPct 落库', `estBiasPct=${metrics.estBiasPct}`);
  writeExecutionMetrics(db as never, 't1', { archetype: 'code', stepsUsed: 60, totalTokens: 7_400_000, hasDeliverable: true });
  const after = JSON.parse((db.prepare('SELECT context_json FROM wa_tasks WHERE id = ?').get('t1') as { context_json?: string }).context_json || '{}').execution_metrics || {};
  ok(after.estBiasPct === 281, 'E-1b 不带该键的后续写入不抹掉既有值', `estBiasPct=${after.estBiasPct}`);

  console.log('\n【Q-1】探索配额按 run 重新起算');
  const ae = readCode('apps/worker-ant-desktop/src/main/core/agent-executor.ts');
  ok(!ae.includes('hydrateExploreLedger('), 'Q-1a 不再跨 run hydrate 探索账');
  const rawQl = fs.readFileSync(path.join(ROOT, 'apps/worker-ant-desktop/src/main/core/quota-ledger.ts'), 'utf-8');
  ok(/探索配额按 run 重新起算/.test(rawQl), 'Q-1b 改动理由在真源模块注释中可查');

  console.log('\n【S-1】rr:all 汇总单列 skipped');
  const rr = fs.readFileSync(path.join(ROOT, 'scripts/run-rr-all.mjs'), 'utf-8');
  ok(/results\.length - failed\.length - skippedEnvList\.length/.test(rr), 'S-1a 失败分支从通过数扣除 skipped');
  ok(/results\.length - skippedEnvList\.length/.test(rr), 'S-1b 全通过分支同样扣除 skipped');
  ok(/跳过\(env\) \$\{skippedEnvList\.length\}/.test(rr), 'S-1c 结果行显式写「跳过(env) N」');

  console.log('\n【V-1】详情页预估偏差徽标');
  const td = readCode('apps/worker-ant-desktop/renderer/src/pages/TaskDetailPage.tsx');
  ok(/预估偏差 \+/.test(td) && /estBiasPct >= 100/.test(td), 'V-1a 完成后可见「预估偏差 +N%」（≥100% 才显示）');

  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail === 0 ? 0 : 1);
}

main();
