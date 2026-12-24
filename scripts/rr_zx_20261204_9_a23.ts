/**
 * zx_20261204_9 S2 + S3 受控回归（agent B）。
 *
 * S2「折」：历史重复证据只在**展示口**折叠，不删行、不动判卷索引。
 *   · 同键两条（一空 tail / 一有 tail）⇒ 折叠 1 条且保留有 tail；
 *   · 同一夹具喂 `listRuntimeEvidence` ⇒ 仍 2 条（判卷 `run:<id>` 一条不少）；
 *   · 都无 tail ⇒ 保 rowid 最大；不同 command 不合并；
 *   · 开关关 ⇒ 逐字回原数组；
 *   · `countSuccessfulRuntimeEvidence` 同键只计 1（只影响 ≥1，不改变真假）；
 *   · 源码扫描：无 DELETE/UPDATE `wa_task_runtime_evidence` 的代码路径。
 * S3「标」：`qualityLabel` 两只标本（自评 / 质量）；IPC 与三个展示口接线在册。
 *
 * 纪律：零网络 / 零 electron；夹具用真 DDL；断言文案不含失败/通过字形；
 *   不写只为下一轮的字面量（轮次由文件名派生后做方向性比较，若需要）。
 */
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import {
  RUNTIME_EVIDENCE_DDL,
  listRuntimeEvidence,
  collapseRuntimeEvidenceForDisplay,
} from '../apps/worker-ant-desktop/src/main/core/runtime-evidence.js';
import { countSuccessfulRuntimeEvidence } from '../apps/worker-ant-desktop/src/main/core/readonly-evidence.js';
import { qualityLabel, isSelfAssessedQualityVia } from '../apps/worker-ant-desktop/src/main/core/quality-label.js';
import { stripKeepingLines } from './lib/rr-pins.js';

import { installTaskDetailSourceRedirect } from './lib/task-detail-src.js';
installTaskDetailSourceRedirect();

const ROOT = path.join(__dirname, '..');
const A = 'apps/worker-ant-desktop';

let pass = 0;
let fail = 0;
function ok(cond: boolean, label: string, detail?: string): void {
  if (cond) { pass++; console.log(`  PASS ${label}${detail ? ` — ${detail}` : ''}`); }
  else { fail++; console.error(`  FAIL ${label}${detail ? ` — ${detail}` : ''}`); }
}
function eq(actual: unknown, expect: unknown, label: string): void {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expect);
  ok(a === e, label, `${a} vs ${e}`);
}
function readText(rel: string): string {
  return fs.readFileSync(path.join(ROOT, rel), 'utf-8');
}
/** 注释剥离后的代码（判「是否真有调用/真有写语句」时不读注释）。 */
function readCode(rel: string): string {
  return stripKeepingLines(readText(rel)).join('\n');
}
function walkTs(dirAbs: string, out: string[] = []): string[] {
  for (const ent of fs.readdirSync(dirAbs, { withFileTypes: true })) {
    const abs = path.join(dirAbs, ent.name);
    if (ent.isDirectory()) walkTs(abs, out);
    else if (/\.(ts|tsx)$/.test(ent.name)) out.push(abs);
  }
  return out;
}

/** 取一个 IPC handler 的源码体（到下一个 `ipcMain.handle(` 为止）。 */
function handlerBody(code: string, channel: string): string {
  const marker = `'${channel}'`;
  const start = code.indexOf(marker);
  if (start < 0) return '';
  const next = code.indexOf('ipcMain.handle(', start + marker.length);
  return code.slice(start, next < 0 ? code.length : next);
}

const asBetter = (d: DatabaseSync) => d as unknown as import('better-sqlite3').Database;

/** 直插一行（真 DDL；`created_at` 可控，夹具不受墙钟影响）。 */
function insertRow(
  d: DatabaseSync,
  input: { id: string; taskId: string; tool: string; command: string | null; ok?: number; outputTail: string | null; createdAt: string },
): void {
  d.prepare(
    `INSERT INTO wa_task_runtime_evidence
      (id, task_id, tool, command, ok, exit_code, timed_out, deny_reason, output_path, output_tail, created_at)
     VALUES (?, ?, ?, ?, ?, 0, 0, NULL, NULL, ?, ?)`,
  ).run(input.id, input.taskId, input.tool, input.command, input.ok ?? 1, input.outputTail, input.createdAt);
}

/* ═══ S2 展示折叠 ══════════════════════════════════════════════════════════ */
function sectionS2(): void {
  console.log('\n【S2】历史重复证据：展示折叠，判卷不折');
  const d = new DatabaseSync(':memory:');
  d.exec(RUNTIME_EVIDENCE_DDL);
  const T = 'T-S2';
  const ts = '2026-12-04T08:00:00.000Z';
  // 同键两条：先插入空 tail，后插入有 tail（rowid 更大）
  insertRow(d, { id: 's2-empty', taskId: T, tool: 'bash', command: 'pnpm test', outputTail: null, createdAt: ts });
  insertRow(d, { id: 's2-tail', taskId: T, tool: 'bash', command: 'pnpm test', outputTail: 'Tests 12 passed', createdAt: ts });
  // 同键两条都无 tail：保留 rowid 更大者（后插入）
  insertRow(d, { id: 's2-both-empty-a', taskId: T, tool: 'bash', command: 'ls', outputTail: '', createdAt: ts });
  insertRow(d, { id: 's2-both-empty-b', taskId: T, tool: 'bash', command: 'ls', outputTail: null, createdAt: ts });
  // 不同 command ⇒ 不得合并
  insertRow(d, { id: 's2-other', taskId: T, tool: 'bash', command: 'git status', outputTail: 'clean', createdAt: ts });

  const raw = listRuntimeEvidence(asBetter(d), T, 50);
  eq(raw.length, 5, 'S2-1 判卷读口 listRuntimeEvidence 仍返回全部 5 条（不折叠）');
  ok(raw.every((r) => typeof r.rowid === 'number' && r.rowid > 0), 'S2-2 读口显式带出 rowid（折叠取舍有据）');

  const collapsed = collapseRuntimeEvidenceForDisplay(raw, true);
  eq(collapsed.length, 3, 'S2-3 展示折叠：5 条同键重复 ⇒ 3 条（命令 test/ls/status 各一）');
  const testRow = collapsed.find((r) => r.command === 'pnpm test');
  eq(testRow?.id, 's2-tail', 'S2-4 同键一条空 tail 一条有 tail ⇒ 保留有 tail 的那条');
  const lsRow = collapsed.find((r) => r.command === 'ls');
  eq(lsRow?.id, 's2-both-empty-b', 'S2-5 都无 tail ⇒ 保留 rowid 最大的一条');
  ok(collapsed.some((r) => r.id === 's2-other'), 'S2-6 不同 command 不合并');

  eq(raw.length, 5, 'S2-7 折叠不改输入数组（原 5 条仍在）');
  const off = collapseRuntimeEvidenceForDisplay(raw, false);
  eq(off.length, 5, 'S2-8 开关关闭 ⇒ 逐字回折叠前（5 条）');
  ok(off.every((r, i) => r === raw[i]), 'S2-9 开关关闭时数组元素逐引用相同（无改写）');
  eq(collapseRuntimeEvidenceForDisplay(null, true), [], 'S2-10 空输入 ⇒ 空数组（不抛）');

  // 只读计数：同键重复只计 1；不同命令计 2
  eq(countSuccessfulRuntimeEvidence(asBetter(d), T), 3, 'S2-11 只读证据计数按同键去重（test/ls/status = 3）');
  const total = (d.prepare('SELECT COUNT(*) c FROM wa_task_runtime_evidence').get() as { c: number }).c;
  eq(total, 5, 'S2-12 折叠前后证据表行数不变（5 行，未删）');

  // 接线：展示口折叠；判卷口不折
  const ipc = readCode(`${A}/src/main/ipc/project.ipc.ts`);
  ok(handlerBody(ipc, 'task:get').includes('collapseRuntimeEvidenceForDisplay'), 'S2-13 任务详情 IPC 走展示折叠');
  const execEvidence = readCode(`${A}/src/main/core/exec-evidence.ts`);
  // zx_20261214_1 B1（M3）：索引取全量（第三参 0），仍是原件、不折叠——钉更强的形状。
  ok(/runtimeEvidence:\s*listRuntimeEvidence\(db,\s*taskId,\s*0\)/.test(execEvidence), 'S2-14 判卷证据索引仍用 listRuntimeEvidence 原件（全量）');
  ok(!execEvidence.includes('collapseRuntimeEvidenceForDisplay'), 'S2-15 判卷证据索引不引入折叠');
  const acceptance = readCode(`${A}/src/main/core/acceptance-check.ts`);
  ok(!acceptance.includes('collapseRuntimeEvidenceForDisplay'), 'S2-16 验收判据不引入折叠');

  // 静态：折叠/展示/判卷路径一律不得写本表。唯一允许的写是**用户显式删除任务**的级联
  //   （`core/task-delete.ts`，`WHERE task_id = ?`）——那是删任务，不是"S2 清重复"。
  const writes: Array<{ file: string; sql: string }> = [];
  for (const abs of walkTs(path.join(ROOT, A, 'src'))) {
    const code = stripKeepingLines(fs.readFileSync(abs, 'utf-8')).join('\n');
    const re = /\b(?:DELETE\s+FROM|UPDATE)\s+wa_task_runtime_evidence\b[^;`'"]*/gi;
    for (const m of code.matchAll(re)) writes.push({ file: path.relative(path.join(ROOT, A, 'src'), abs), sql: m[0] });
  }
  const nonCascade = writes.filter((w) => w.file !== path.join('main', 'core', 'task-delete.ts'));
  eq(nonCascade, [], 'S2-17 折叠/展示/判卷路径无 DELETE/UPDATE wa_task_runtime_evidence');
  ok(writes.every((w) => /WHERE\s+task_id\s*=\s*\?/i.test(w.sql)), 'S2-18 既存写口只有按任务级联删（WHERE task_id = ?），无全表清理');
}

/* ═══ S3 自评标签 ══════════════════════════════════════════════════════════ */
function sectionS3(): void {
  console.log('\n【S3】自评质量分：两只标本 + 接线');
  eq(qualityLabel(80, 'finalize_task'), '自评 80/100', 'S3-1 收口自评（finalize_task）冠「自评」');
  eq(qualityLabel(80, null), '质量 80/100', 'S3-2 无来路/引擎分按「质量」显示');
  eq(qualityLabel(80, 'run_close'), '质量 80/100', 'S3-3 引擎六维分（run_close）不冒充自评');
  eq(qualityLabel(0, 'finalize_task'), '自评 0/100', 'S3-4 数值原样代入（不改分）');
  ok(isSelfAssessedQualityVia('finalize_task') && !isSelfAssessedQualityVia('run_close'), 'S3-5 来路判据唯一真源两只标本');

  const ipc = readCode(`${A}/src/main/ipc/project.ipc.ts`);
  ok(/task_quality_via/.test(handlerBody(ipc, 'deliverable:list')), 'S3-6 产出物列表 IPC 补 task_quality_via');
  ok(/quality_via/.test(handlerBody(ipc, 'project:deliveryDigest')), 'S3-7 交付单聚合补 quality_via');

  const badges = readCode(`${A}/renderer/src/lib/task-badges.ts`);
  ok(badges.includes('qualityLabel') && badges.includes('quality-label.js'), 'S3-8 renderer 经 task-badges 转出同源 qualityLabel');

  const surfaces = [
    `${A}/renderer/src/pages/DeliverablesPage.tsx`,
    `${A}/renderer/src/components/DeliveryDigestCard.tsx`,
    `${A}/renderer/src/components/task/TaskCompletionDigest.tsx`,
  ];
  for (const rel of surfaces) {
    const code = readCode(rel);
    ok(code.includes('qualityLabel'), `S3-9 ${path.basename(rel)} 使用 qualityLabel`);
    ok(!code.includes("'finalize_task'") && !code.includes('"finalize_task"'), `S3-10 ${path.basename(rel)} 不自写 finalize_task 判据`);
  }
  const detail = readCode(`${A}/renderer/src/pages/TaskDetailPage.tsx`);
  ok(/qualityVia:\s*completionQuality\?\.via\s*\?\?\s*null/.test(detail), 'S3-11 任务详情只传 completionQuality.via');
}

sectionS2();
sectionS3();

console.log(`\n结果：${pass} 通过 / ${fail} 失败`);
if (fail > 0) process.exitCode = 1;
