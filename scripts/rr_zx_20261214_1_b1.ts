/**
 * zx_20261214_1 B1 受控回归 —— 验收证据窗口**同源同窗**（M3）。
 *
 * 钉住三件事：
 *   W-1 `listRuntimeEvidence` 默认仍只取最近 20 条（展示口行为不回归）；
 *   W-2 传 `limit=0` 时取**全量**（25 条全在，且按时间倒序）；
 *   W-3 取证接线：`exec-evidence.ts` 的 `collectEvidence` 必须传 `0`（全量）——判卷提示词里的
 *       `[run:<id>]` 与 `evidenceIndex` 因此同一集合，不再把窗口外的真实 run 判成「不在账上」。
 *
 * 纪律：零网络 / 零 electron / 零 better-sqlite3（`node:sqlite` 自建最小 DDL，字段形状照抄生产）。
 */
import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';
import { stripKeepingLines } from './lib/rr-pins.js';
import { listRuntimeEvidence } from '../apps/worker-ant-desktop/src/main/core/runtime-evidence.js';

const ROOT = path.join(__dirname, '..');

let pass = 0;
let fail = 0;
function ok(cond: boolean, label: string, detail?: string): void {
  if (cond) { pass++; console.log(`  PASS ${label}${detail ? ` — ${detail}` : ''}`); }
  else { fail++; console.error(`  FAIL ${label}${detail ? ` — ${detail}` : ''}`); }
}

function fixtureDb(): DatabaseSync {
  const d = new DatabaseSync(':memory:');
  d.exec(`
    CREATE TABLE wa_task_runtime_evidence (
      id TEXT PRIMARY KEY, task_id TEXT NOT NULL, tool TEXT NOT NULL, command TEXT,
      ok INTEGER NOT NULL, exit_code INTEGER, timed_out INTEGER NOT NULL DEFAULT 0,
      deny_reason TEXT, output_path TEXT, output_tail TEXT, created_at TEXT NOT NULL
    );
  `);
  const ins = d.prepare('INSERT INTO wa_task_runtime_evidence (id, task_id, tool, command, ok, exit_code, timed_out, deny_reason, output_path, output_tail, created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)');
  for (let i = 1; i <= 25; i++) {
    const id = `ev-${String(i).padStart(2, '0')}`;
    const minute = String(i).padStart(2, '0');
    ins.run(id, 't1', 'execute_command', i === 21 ? 'git commit -m "x" -- a.md' : `grep -n x f${i}.ts`, 1, 0, 0, null, null, null, `2026-12-14 10:${minute}:00`);
  }
  return d;
}

function readCode(rel: string): string {
  return stripKeepingLines(fs.readFileSync(path.join(ROOT, rel), 'utf-8')).join('\n');
}

function main(): void {
  const db = fixtureDb();

  console.log('\n【W-1】展示口默认仍取最近 20 条');
  const def = listRuntimeEvidence(db as never, 't1');
  ok(def.length === 20, 'W-1a 默认 limit=20', `count=${def.length}`);
  ok(def[0]?.id === 'ev-25', 'W-1b 倒序首条为最新', `first=${def[0]?.id}`);

  console.log('\n【W-2】limit=0 取全量（25 条）');
  const all = listRuntimeEvidence(db as never, 't1', 0);
  ok(all.length === 25, 'W-2a 全量 25 条', `count=${all.length}`);
  ok(all.some((r) => r.id === 'ev-21' && String(r.command || '').includes('git commit')), 'W-2b 第 21 条（窗口外）commit 证据在集合内', `has21=${all.some((r) => r.id === 'ev-21')}`);

  console.log('\n【W-3】取证接线：collectEvidence 走全量（同源同窗）');
  const ev = readCode('apps/worker-ant-desktop/src/main/core/exec-evidence.ts');
  ok(/listRuntimeEvidence\(db,\s*taskId,\s*0\)/.test(ev), 'W-3a exec-evidence.ts 以 limit=0 取全量');
  const rev = readCode('apps/worker-ant-desktop/src/main/core/runtime-evidence.ts');
  ok(/limit\s*<=\s*0/.test(rev), 'W-3b runtime-evidence.ts 显式支持 limit<=0（全量分支在）');
  ok(!/listRuntimeEvidence\(db,\s*taskId\)\s*,/.test(ev.replace('listRuntimeEvidence(db, taskId, 0)', '')), 'W-3c 无残留默认 20 条的取证调用');

  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail === 0 ? 0 : 1);
}

main();
