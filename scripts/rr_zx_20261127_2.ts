/**
 * zx_20261127_2「证·等·豁」受控复跑：后台作业证据入账 / 验收拒收回执 / 长命令时限 / 人工收口护栏 / 目标摘要。
 *
 * 分组：
 *   A 后台作业运行证据（真起短命令 → settle 写账 → wait 返回 run:<id> → 验收可绑定）
 *   B 验收拒收回执（只读 run / 伪造 run / 执行 run / 子任务 run）
 *   C 长命令时限纯函数与接线
 *   D 人工收口护栏（未豁免 → 拦；已豁免/确认 → 放行）
 *   E 判据口径（EXEC_COMMAND_RE 双侧）与 create_task 文案
 *   F 目标摘要上限
 *   G build pins
 *
 * 仅用内存 SQLite；A 组会真起一个 `printf` 短命令（不触网、不碰用户进程）。
 * 脚本按 CJS 运行（仓根无 type=module），异步段收在 `main()` 里。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { checkBuildPins, stripKeepingLines } from './lib/rr-pins.js';
import {
  BACKGROUND_JOBS_DDL,
  getBackgroundJob,
  settleBackgroundJob,
  startBackgroundCommand,
  waitBackgroundJob,
} from '../apps/worker-ant-desktop/src/main/core/background-jobs.js';
import {
  RUNTIME_EVIDENCE_DDL,
  evidenceIdOf,
  recordRuntimeEvidence,
} from '../apps/worker-ant-desktop/src/main/core/runtime-evidence.js';
import {
  enforceEvidenceBoundChecks,
  isExecutionCommand,
  RUNTIME_EVIDENCE_REQUIRED_REASON,
  suggestCriteriaFromText,
} from '../apps/worker-ant-desktop/src/main/core/acceptance-check.js';
import {
  COMMAND_TIMEOUT_DEFAULT_MS,
  COMMAND_TIMEOUT_MAX_MS,
  COMMAND_TIMEOUT_MIN_MS,
  resolveCommandTimeoutMs,
} from '../apps/worker-ant-desktop/src/main/core/command-timeout.js';
import { unwaivedFailedCriteria } from '../apps/worker-ant-desktop/src/main/core/acceptance-waiver.js';
import { humanCompleteGate } from '../apps/worker-ant-desktop/src/main/core/human-complete-gate.js';
import {
  clipPreludeText,
  GOAL_TEXT_MAX_CHARS,
  SUCCESS_CRITERIA_MAX_CHARS,
} from '../apps/worker-ant-desktop/src/main/core/prelude-limits.js';

import { installTaskDetailSourceRedirect } from './lib/task-detail-src.js';
installTaskDetailSourceRedirect();

let pass = 0;
let fail = 0;
function ok(cond: boolean, label: string, detail?: string): void {
  if (cond) { pass++; console.log(`  ok ${label}${detail ? ` — ${detail}` : ''}`); }
  else { fail++; console.error(`  FAIL ${label}${detail ? ` — ${detail}` : ''}`); }
}
function eq(actual: unknown, expect: unknown, label: string): void {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expect);
  ok(a === e, label, `${a} vs ${e}`);
}

const root = path.join(__dirname, '..');
const SELF = path.basename(__filename).replace(/\.ts$/, '');
const DESKTOP_SRC = path.join(root, 'apps/worker-ant-desktop/src/main');
const readLines = (file: string): string[] => stripKeepingLines(fs.readFileSync(file, 'utf-8'));

function newDb(withEvidence = true): DatabaseSync {
  const db = new DatabaseSync(':memory:');
  db.exec(BACKGROUND_JOBS_DDL);
  if (withEvidence) db.exec(RUNTIME_EVIDENCE_DDL);
  return db;
}

/* ── A「证」 ─────────────────────────────────────────────────────────────── */

async function sectionA(): Promise<void> {
  console.log('\n【A】后台作业运行证据');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rr3-a-'));
  const db = newDb(true);
  try {
    const started = startBackgroundCommand(db as never, {
      projectId: 'p', taskId: 't-evidence', tool: 'execute_command',
      command: `node -e "console.log('bg-evidence')"`, cwd: dir, logDir: dir,
    });
    ok(started.ok, 'A1 后台作业可启动', started.ok ? started.jobId : started.error);
    if (!started.ok) return;
    const row = await waitBackgroundJob(db as never, started.jobId, 8000);
    eq(row?.status, 'exited', 'A2 短命令到 exited');
    eq(row?.exit_code, 0, 'A3 退出码 0');
    ok(!!row?.run_id, 'A4 settle 后作业行带 run_id', String(row?.run_id));
    ok(!!row?.log_path, 'A5 作业行带 log_path', String(row?.log_path));

    const evRows = db.prepare('SELECT * FROM wa_task_runtime_evidence WHERE task_id = ?').all('t-evidence') as Array<Record<string, unknown>>;
    eq(evRows.length, 1, 'A6 恰一条运行证据');
    const ev = evRows[0] ?? {};
    eq(ev.ok, 1, 'A7 证据 ok=1');
    eq(ev.exit_code, 0, 'A8 证据 exit=0');
    eq(ev.command, `node -e "console.log('bg-evidence')"`, 'A9 证据命令与原命令逐字一致');
    ok(String(ev.output_tail ?? '').includes('bg-evidence'), 'A10 证据带日志尾', String(ev.output_tail ?? '').slice(0, 80));
    eq(row?.run_id, String(ev.id ?? ''), 'A11 作业行 run_id 与证据原始 id 同源');

    // 幂等：再 settle 一次（已终态，早退）不得重复写证据
    settleBackgroundJob(db as never, started.jobId, { exitCode: 0 });
    const evCount = (db.prepare('SELECT COUNT(*) c FROM wa_task_runtime_evidence WHERE task_id = ?').get('t-evidence') as { c: number }).c;
    eq(evCount, 1, 'A12 重复 settle 不重复写证据');

    // 验收绑定：结果类判据引用后台 run 应该通过
    const runId = evidenceIdOf({ id: String(row?.run_id) });
    const check = { criterion: '命令 `mvn test` 退出码为 0', passed: true, reason: '后台作业实测' , evidence_refs: [runId] };
    const enforced = enforceEvidenceBoundChecks([check], new Set([runId]), {
      own: new Map([[runId, { tool: 'execute_command', command: `node -e "console.log('bg-evidence')"`, ok: true, exitCode: 0 }]]),
    });
    eq([enforced[0]!.passed, enforced[0]!.evidence_missing], [true, undefined], 'A13 后台执行 run 可绑定结果类判据');

    // 旧夹具兼容：无证据表时 settle 不得抛、run_id 留空
    const bare = newDb(false);
    try {
      const b = startBackgroundCommand(bare as never, {
        projectId: 'p', taskId: 't-bare', tool: 'execute_command',
        command: "printf 'bare\\n'", cwd: dir, logDir: dir,
      });
      ok(b.ok, 'A14 无证据表时后台作业仍可启动');
      if (b.ok) {
        const r2 = await waitBackgroundJob(bare as never, b.jobId, 8000);
        eq(r2?.status, 'exited', 'A15 无证据表时仍到 exited');
        eq(r2?.run_id, null, 'A16 无证据表时 run_id 如实为空（不编）');
      }
    } finally {
      bare.close();
    }

    // 工具回执形状：wait_background_job 必须把 run_id 交出去
    const shell = readLines(path.join(DESKTOP_SRC, 'core/tools/shell.ts')).join('\n');
    ok(shell.includes('run_id: after.run_id') || shell.includes('run_id: after.run_id ?? null'), 'A17 wait_background_job 回执含 run_id');
  } finally {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

/* ── B「明」 ─────────────────────────────────────────────────────────────── */

async function sectionB(): Promise<void> {
  console.log('\n【B】验收拒收回执');
  const db = newDb(true);
  try {
    const execId = recordRuntimeEvidence(db as never, {
      taskId: 't-b', tool: 'execute_command', command: 'mvn -o -B -f backend/pom.xml test', ok: true, exitCode: 0,
    });
    const grepId = recordRuntimeEvidence(db as never, {
      taskId: 't-b', tool: 'bash', command: 'grep -E "Tests run" data/log', ok: true, exitCode: 0,
    });
    ok(!!execId && !!grepId, 'B0 证据夹具落账');
    const execRun = evidenceIdOf({ id: String(execId) });
    const grepRun = evidenceIdOf({ id: String(grepId) });
    const childRun = 'run:11111111-2222-3333-4444-555555555555';
    const fakeRun = 'run:99999999-9999-9999-9999-999999999999';
    const evidenceIndex = new Set([execRun, grepRun]);
    const commandIndex = {
      own: new Map([
        [execRun, { tool: 'execute_command', command: 'mvn -o -B -f backend/pom.xml test', ok: true, exitCode: 0 }],
        [grepRun, { tool: 'bash', command: 'grep -E "Tests run" data/log', ok: true, exitCode: 0 }],
      ]),
      tree: new Map([[childRun, { tool: 'execute_command', command: 'npx vitest run', ok: true, exitCode: 0 }]]),
    };
    const crit = '命令 `mvn test` 退出码为 0';
    const base = { criterion: crit, passed: true, reason: '模型称已跑' };
    const enf = (refs: string[]) => enforceEvidenceBoundChecks(
      [{ ...base, evidence_refs: refs }], evidenceIndex, commandIndex,
    )[0]!;

    const noRefs = enf([]);
    eq([noRefs.passed, noRefs.evidence_missing], [false, true], 'B1 无引用 ⇒ 强制降级');
    ok(String(noRefs.reason).includes(RUNTIME_EVIDENCE_REQUIRED_REASON), 'B2 固定原句保留');
    ok(String(noRefs.reason).includes(execRun), 'B3 无引用时列出可用的执行 run', String(noRefs.reason));

    const grepOnly = enf([grepRun]);
    eq([grepOnly.passed, grepOnly.evidence_missing], [false, true], 'B4 只读 run 不成执行证据');
    ok(String(grepOnly.reason).includes('只读命令'), 'B5 点名「只读命令」', String(grepOnly.reason));
    ok(String(grepOnly.reason).includes(execRun) && String(grepOnly.reason).includes('exit=0'), 'B6 候选带 run/exit', String(grepOnly.reason));

    const fake = enf([fakeRun]);
    eq([fake.passed, fake.evidence_missing], [false, true], 'B7 伪造 run 不成证据');
    ok(String(fake.reason).includes('不在本任务账上') && String(fake.reason).includes(execRun), 'B8 点名「不在账上」并列候选', String(fake.reason));

    eq(enf([execRun]).passed, true, 'B9 执行 run ⇒ 通过');
    eq(enf([childRun]).passed, true, 'B10 直接子任务的执行 run ⇒ 父可引用');

    // 非结果类运行判据仍走旧口径：任意本任务 run 都算（不被本轮收窄）
    const nonResult = enforceEvidenceBoundChecks(
      [{ criterion: '接口返回有值', passed: true, reason: 'r', evidence_refs: [grepRun] }], evidenceIndex, commandIndex,
    )[0]!;
    eq(nonResult.passed, true, 'B11 非结果类判据不被收窄');

    // 生产索引必须把 ok/exit 一并带出（否则候选只能显示 exit=-）
    const execAcc = readLines(path.join(DESKTOP_SRC, 'core/exec-acceptance.ts')).join('\n');
    ok(execAcc.includes('ok: r.ok === 1') && execAcc.includes('exitCode: r.exit_code'), 'B12 exec-acceptance 索引带 ok/exit');
  } finally {
    db.close();
  }
}

/* ── C「等」 ─────────────────────────────────────────────────────────────── */

function sectionC(): void {
  console.log('\n【C】长命令时限');
  eq([COMMAND_TIMEOUT_MIN_MS, COMMAND_TIMEOUT_DEFAULT_MS, COMMAND_TIMEOUT_MAX_MS], [5000, 30000, 300000], 'C1 常量口径');
  eq(resolveCommandTimeoutMs(undefined), 30000, 'C2 缺省 30s');
  eq(resolveCommandTimeoutMs(''), 30000, 'C3 空串回落 30s');
  eq(resolveCommandTimeoutMs('abc'), 30000, 'C4 非数回落 30s');
  eq(resolveCommandTimeoutMs(1), 5000, 'C5 低于 5s 钳到 5s');
  eq(resolveCommandTimeoutMs(5), 5000, 'C6 边界 5s');
  eq(resolveCommandTimeoutMs(120), 120000, 'C7 120s 原样');
  eq(resolveCommandTimeoutMs(999), 300000, 'C8 高于 300s 钳到 300s');

  const shell = readLines(path.join(DESKTOP_SRC, 'core/tools/shell.ts')).join('\n');
  const execSeg = shell.slice(shell.indexOf('execute_command: {'), shell.indexOf('wait_background_job: {'));
  ok(execSeg.includes('timeoutSeconds'), 'C9 execute_command schema 有 timeoutSeconds（不含 wait 的）');
  ok(shell.includes('resolveCommandTimeoutMs(args.timeoutSeconds)'), 'C10 execute_command 接线 resolver');
  ok(shell.includes('long_command_hint') && shell.includes('background=true'), 'C11 超时回执点名 background');
  eq((shell.match(/timeoutMs: 30_000/g) ?? []).length, 1, 'C12 仅 bash 仍 30s（execute_command 已改 resolver）');
  ok((shell.match(/timeoutMs: 60_000/g) ?? []).length >= 1, 'C13 run_privileged 仍 60s');
}

/* ── D「豁」 ─────────────────────────────────────────────────────────────── */

function sectionD(): void {
  console.log('\n【D】人工收口护栏');
  const ctxUnwaived = { acceptance_check: { failed: [{ criterion: 'a', reason: 'x' }] } };
  eq(unwaivedFailedCriteria(ctxUnwaived), ['a'], 'D1 未豁免 failed 识别');
  eq(unwaivedFailedCriteria({ acceptance_check: { failed: [{ criterion: 'a', waived: true }] } }), [], 'D2 waived:true 不算');
  eq(unwaivedFailedCriteria({
    acceptance_check: { failed: [{ criterion: 'a' }] },
    acceptance_waiver: { items: [{ criterion: 'a', reason: 'r' }] },
  }), [], 'D3 waiver.items 不算');
  eq(unwaivedFailedCriteria({ acceptance_check: { failed: [] } }), [], 'D4 无 failed 不算');
  eq(unwaivedFailedCriteria(null), [], 'D5 坏 ctx 不算');
  eq(unwaivedFailedCriteria({ acceptance_check: { failed: [{ reason: 'x' }] } }), [''], 'D6 空 criterion 保留（不放宽）');

  const g1 = humanCompleteGate(ctxUnwaived);
  eq([g1.allow, g1.code, g1.failures], [false, 'ACCEPTANCE_UNMET', ['a']], 'D7 未豁免 ⇒ 拦');
  ok(String(g1.message).includes('豁免并收口') && String(g1.message).includes('1 条'), 'D8 文案引导豁免并收口', String(g1.message));
  eq(humanCompleteGate(ctxUnwaived, { confirmUnmet: true }).allow, true, 'D9 人已确认 ⇒ 放行');
  eq(humanCompleteGate({ acceptance_check: { failed: [] } }).allow, true, 'D10 无未达 ⇒ 放行');
  ok(String(humanCompleteGate({ acceptance_check: { failed: [{ reason: 'x' }] } }).message).includes('未命名判据'), 'D11 空 criterion 展示为未命名');

  const ipc = readLines(path.join(DESKTOP_SRC, 'ipc/project.ipc.ts')).join('\n');
  const upd = ipc.slice(ipc.indexOf("ipcMain.handle('task:updateStatus'"), ipc.indexOf("ipcMain.handle('tasks:children'"));
  ok(upd.includes('humanCompleteGate(') && upd.includes('confirmUnmet'), 'D12 IPC 过闸并接 confirmUnmet');
  ok(upd.indexOf('humanCompleteGate(') >= 0 && upd.indexOf('humanCompleteGate(') < upd.indexOf('UPDATE wa_tasks SET status = ?'), 'D13 闸在状态写入之前');

  const children = readLines(path.join(DESKTOP_SRC, 'core/children-gate.ts')).join('\n');
  ok(children.includes('unwaivedFailedCriteria'), 'D14 children-gate 同取判据');

  const rIpc = readLines(path.join(root, 'apps/worker-ant-desktop/renderer/src/lib/ipc.ts')).join('\n');
  ok(rIpc.includes('confirmUnmet'), 'D15 renderer API 透传 confirmUnmet');
  const tasksPage = readLines(path.join(root, 'apps/worker-ant-desktop/renderer/src/pages/TasksPage.tsx')).join('\n');
  const detailPage = readLines(path.join(root, 'apps/worker-ant-desktop/renderer/src/pages/TaskDetailPage.tsx')).join('\n');
  ok(tasksPage.includes('ACCEPTANCE_UNMET') && tasksPage.includes('confirmUnmet: true'), 'D16 任务列表 ✔ 走确认');
  ok(detailPage.includes('ACCEPTANCE_UNMET') && detailPage.includes('confirmUnmet: true'), 'D17 任务详情完成走确认');
}

/* ── E「判」 ─────────────────────────────────────────────────────────────── */

function sectionE(): void {
  console.log('\n【E】判据口径');
  eq(isExecutionCommand('tsx scripts/rr_x.ts'), true, 'E1 tsx 是执行类');
  eq(isExecutionCommand('pytest -q'), true, 'E2 pytest 是执行类');
  eq(isExecutionCommand('npx vitest run'), true, 'E3 npx vitest 是执行类');
  eq(isExecutionCommand('cd backend && pytest -q'), true, 'E4 cd 前缀后 pytest 是执行类');
  eq(isExecutionCommand('grep -n mvn x'), false, 'E5 grep 不是执行类');
  eq(isExecutionCommand('sed -n 1p x'), false, 'E6 sed 不是执行类');
  eq(isExecutionCommand('cat x'), false, 'E7 cat 不是执行类');
  eq(isExecutionCommand('echo npm test'), false, 'E8 echo npm 不是执行类');

  const sugg = suggestCriteriaFromText('跑 `tsx scripts/rr_x.ts` 收口', '');
  ok(sugg.some((s) => s.includes('tsx scripts/rr_x.ts') && s.includes('退出码为 0')), 'E9 建议器识别 tsx 命令', JSON.stringify(sugg));

  const control = readLines(path.join(DESKTOP_SRC, 'core/tools/control.ts')).join('\n');
  ok(control.includes('命令原文') && control.includes('npm run build'), 'E10 create_task 提示写命令原文');
}

/* ── F「名」 ─────────────────────────────────────────────────────────────── */

function sectionF(): void {
  console.log('\n【F】目标摘要上限');
  eq([GOAL_TEXT_MAX_CHARS, SUCCESS_CRITERIA_MAX_CHARS], [300, 300], 'F1 上限 300');
  eq(clipPreludeText('x'.repeat(301), 300).length, 300, 'F2 超长截到 300');
  eq(clipPreludeText(' x ', 300), 'x', 'F3 trim');
  eq(clipPreludeText(null, 300), '', 'F4 非字符串 ⇒ 空串');
  eq(clipPreludeText(123, 300), '', 'F5 数字 ⇒ 空串');
  eq(clipPreludeText('x', 0), 'x', 'F6 max 最少 1');

  const mem = readLines(path.join(DESKTOP_SRC, 'core/memory-manager.ts')).join('\n');
  ok(mem.includes('clipPreludeText(existingGoal.goal') && mem.includes('clipPreludeText(parsed.success_criteria'), 'F7 读缓存/首次写入都走 clip', '');
  ok(mem.includes('GOAL_TEXT_MAX_CHARS') && mem.includes('SUCCESS_CRITERIA_MAX_CHARS'), 'F8 两列都走常量');
  ok(!mem.includes('goal: g.slice(0, 120)') && !mem.includes('String(existingGoal.goal).slice(0, 120)'), 'F9 目标字段不再硬截 120');
}

async function main(): Promise<void> {
  await sectionA();
  await sectionB();
  sectionC();
  sectionD();
  sectionE();
  sectionF();

  console.log('\n【G】build pins');
  checkBuildPins(ok, { distDir: path.join(root, 'apps/worker-ant-desktop/dist') });

  console.log(`\n[${SELF}] ${pass} passed, ${fail} failed`);
  if (fail > 0) process.exit(1);
}

void main().catch((e) => {
  console.error(`\n[${SELF}] 运行失败：${(e as Error).stack ?? (e as Error).message}`);
  process.exit(1);
});
