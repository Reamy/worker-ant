/**
 * zx_20261215_1 B2 受控回归：改动证据去噪（M-08）+ 末步强制产出（M-09）。
 *
 * 覆盖：
 *   · G1 isRuntimeNoisePath 两侧标本（运行时数据件噪声 vs 工作区真实改动）
 *   · G2 classifyChangeEvidence 过滤运行时噪声（仅噪声 ⇒ none；噪声+源码 ⇒ 只数源码）
 *   · G3 decideNoOutputDisposition 附注不再被运行时噪声灌满
 *   · W1 静态接线：exec-step 末步强制产出保留集不含 read_file / execute_command
 *   · W2 静态接线：collectChangeEvidence 兜底路同样过滤噪声
 */
import fs from 'node:fs';
import path from 'node:path';
import { stripKeepingLines } from './lib/rr-pins.js';
import {
  isRuntimeNoisePath,
  classifyChangeEvidence,
  decideNoOutputDisposition,
} from '../apps/worker-ant-desktop/src/main/core/output-change-evidence.js';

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
const A = 'apps/worker-ant-desktop';
const CODE = (rel: string): string => stripKeepingLines(fs.readFileSync(path.join(root, rel), 'utf-8')).join('\n');

function groupG1(): void {
  console.log('\n【G1】isRuntimeNoisePath 两侧标本');
  for (const p of [
    'data/worker-ant-server.db-wal',
    'data/ans-server.db-wal',
    'data/worker-ant-server.db',
    'data/worker-ant-server.db-shm',
    'data/monitor_20261214_4/state.json',
    'data/reasoning-probe/cdc12813-9013.jsonl',
    'data/logs/worker-ant.2026-12-15.1.log',
    'data/task_outputs/cdc12813/read_file_1.json',
    'data/tmp/check.py',
    'data/baseline_zx_20261215_1.json',
    'data/cron_heartbeat.json',
  ]) ok(isRuntimeNoisePath(p) === true, `G1 噪声命中：${p}`);
  for (const p of [
    'src/a.ts',
    'apps/worker-ant-desktop/src/main/core/exec-model-select.ts',
    'plans/improve/zx_20261215_1.md',
    'data/report.md',
    'data/custom-output.json',
    '',
  ]) ok(isRuntimeNoisePath(p) === false, `G1 非噪声（不误伤）：${p || '(空)'}`);
  ok(isRuntimeNoisePath('data\\logs\\x.log') === true, 'G1 反斜杠归一后仍判噪声');
}

function groupG2(): void {
  console.log('\n【G2】classifyChangeEvidence 过滤运行时噪声');
  const WD = '/wd';
  const since = 1_000_000;
  const noiseOnly = classifyChangeEvidence({
    root: WD,
    files: [
      { abs: path.join(WD, 'data/worker-ant-server.db-wal'), rel: 'data/worker-ant-server.db-wal', size: 1, mtimeMs: since + 10 },
      { abs: path.join(WD, 'data/ans-server.db-wal'), rel: 'data/ans-server.db-wal', size: 1, mtimeMs: since + 9 },
      { abs: path.join(WD, 'data/monitor_20261214_4/state.json'), rel: 'data/monitor_20261214_4/state.json', size: 1, mtimeMs: since + 8 },
      { abs: path.join(WD, 'data/reasoning-probe/a.jsonl'), rel: 'data/reasoning-probe/a.jsonl', size: 1, mtimeMs: since + 7 },
    ] as never,
  }, since, 0);
  eq(noiseOnly.kind, 'none', 'G2-1 仅运行时数据件 ⇒ none（不算改动）');
  eq(noiseOnly.total, 0, 'G2-2 total 为 0');

  const mixed = classifyChangeEvidence({
    root: WD,
    files: [
      { abs: path.join(WD, 'data/worker-ant-server.db-wal'), rel: 'data/worker-ant-server.db-wal', size: 1, mtimeMs: since + 10 },
      { abs: path.join(WD, 'src/a.ts'), rel: 'src/a.ts', size: 1, mtimeMs: since + 5 },
      { abs: path.join(WD, 'src/b.ts'), rel: 'src/b.ts', size: 1, mtimeMs: since + 3 },
      { abs: path.join(WD, 'old.ts'), rel: 'old.ts', size: 1, mtimeMs: since - 50 },
    ] as never,
  }, since, 2);
  eq(mixed.kind, 'changed', 'G2-3 噪声 + 源码 ⇒ changed');
  eq(mixed.total, 2, 'G2-4 只数源码两件');
  eq(mixed.files, ['src/a.ts', 'src/b.ts'], 'G2-5 列表不含运行时噪声且按 mtime 新→旧');

  const note = decideNoOutputDisposition(mixed, { steps: 87 }).note;
  ok(note.includes('src/a.ts') && !note.includes('db-wal'), 'G2-6 附注只列真实改动文件', note);
}

function groupW1(): void {
  console.log('\n【W1】末步强制产出保留集不含 read_file；execute_command 仅收尾窄口');
  const src = CODE(`${A}/src/main/core/exec-step.ts`);
  const m = /const OUTPUT_ONLY_TOOLS = new Set\(\[([^\]]*)\]\);/.exec(src);
  const list = m ? m[1]! : '';
  ok(!!m, 'W1-1 末步 OUTPUT_ONLY_TOOLS 定义在册');
  ok(/write_file/.test(list) && /edit_file/.test(list) && /finalize_task/.test(list), 'W1-2 保留产出/收尾工具（write_file/edit_file/finalize_task）');
  // zx_20261217_3 B2（M-30/M-31）改钉：execute_command 改为仅收尾白名单窄口（typecheck/build/rr/git 提交），
  //   不再整体禁用（S6 真标本：末步预留禁掉 execute_command ⇒ 构建/提交都做不了）；read_file 仍禁。
  ok(!/read_file/.test(list), 'W1-3a 不再保留 read_file（M-09）', list.trim());
  ok(/execute_command/.test(list) && /isStepCapClosingCommand\(cmd\)/.test(src) && /deny_kind: 'step_cap_tool'/.test(src),
    'W1-3b execute_command 仅保留收尾白名单窄口（zx_20261217_3 B2 改钉）');
  ok(/new Set<string>\(BUDGET_WARN_TOOLS\)/.test(src), 'W1-4 预算 95% 档仍读导出名单（未被改动波及）');
}

function groupW2(): void {
  console.log('\n【W2】collectChangeEvidence 兜底路同样过滤噪声');
  const src = CODE(`${A}/src/main/core/output-change-evidence.ts`);
  const n = (src.match(/filter\(\(r\) => !isRuntimeNoisePath\(r\)\)/g) ?? []).length;
  ok(n >= 2, 'W2-1 classify 与 collect 两路均过滤运行时噪声', `count=${n}`);
  ok(/export function isRuntimeNoisePath\(/.test(src), 'W2-2 isRuntimeNoisePath 导出可单测');
}

function main(): void {
  console.log('== zx_20261215_1 B2: 改动证据去噪与末步强制产出 ==');
  groupG1();
  groupG2();
  groupW1();
  groupW2();
  console.log(`\n[rr_zx_20261215_1_b2] ${pass} passed, ${fail} failed`);
  process.exit(fail === 0 ? 0 : 1);
}

main();
