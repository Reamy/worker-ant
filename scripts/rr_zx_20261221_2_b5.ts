/**
 * rr_zx_20261221_2_b5 —— 修复轮 B5「用户已接受未达后不再被 <60 封顶压分」（M-22 / 18_12 M-23 残余）受控回归。
 *
 * 钉：
 *   A  `completionCapFloors`（真实现 + 真 initDatabase 临时库）：验收 verified=true / passed 2/4（failed 2）的
 *      任务，`acceptanceFailedAccepted` 缺省/false ⇒ cap 45（旧行为）；传 true ⇒ **不按验收未过封顶**（cap 95）；
 *      验收未判成（unjudged）在未确认时仍封 60（反例：不误放宽）；
 *   B  静态接线：control-finalize 的 `acceptedFailedDivergence` 声明在验收块外侧（可在 cap 计算处引用），
 *      `completionCapFloors(...)` 传 `acceptanceFailedAccepted: acceptedFailedDivergence`；agent-executor 的
 *      `completionCapFloors` 签名含 `acceptanceFailedAccepted?: boolean` 且仅在 flag 为真时跳过验收封顶。
 *   C  行为等价：`capScoreByAcceptanceVerdict` 本身不变（failed→45 / unjudged→60）。
 */
import fs from 'node:fs';
import path from 'node:path';
import { initDatabase } from '../apps/worker-ant-desktop/src/main/database.js';
import { completionCapFloors } from '../apps/worker-ant-desktop/src/main/core/agent-executor.js';
import { capScoreByAcceptanceVerdict } from '../apps/worker-ant-desktop/src/main/core/acceptance-check.js';

let pass = 0;
let fail = 0;
function ok(cond: boolean, label: string, detail?: string): void {
  if (cond) { pass++; console.log(`  ok ${label}${detail ? ` — ${detail}` : ''}`); }
  else { fail++; console.error(`  FAIL ${label}${detail ? ` — ${detail}` : ''}`); }
}
const eq = (a: unknown, b: unknown, label: string): void =>
  ok(JSON.stringify(a) === JSON.stringify(b), label, `${JSON.stringify(a)} vs ${JSON.stringify(b)}`);
const ROOT = path.join(__dirname, '..');
const rd = (rel: string): string => fs.readFileSync(path.join(ROOT, rel), 'utf-8');

function groupA(): void {
  console.log('\n【A】completionCapFloors 验收封顶与用户接受豁免');
  const dir = fs.mkdtempSync(path.join(ROOT, 'data', 'tmp_b5_rr_'));
  const work = fs.mkdtempSync(path.join(ROOT, 'data', 'tmp_b5_work_'));
  const db = initDatabase(dir) as unknown as {
    prepare: (sql: string) => { get: (...a: unknown[]) => unknown; run: (...a: unknown[]) => unknown; all: (...a: unknown[]) => unknown[] };
    exec: (sql: string) => unknown;
  };
  try {
    db.prepare("INSERT INTO wa_projects (id, name, status) VALUES ('p-b5', 'B5 项目', 'active')").run();
    const acc = {
      checked_at: '2026-12-21T05:32:14Z', verified: true, criteria_total: 4, passed_total: 2,
      passed: ['a', 'b'], failed: [{ criterion: 'c', reason: 'x' }, { criterion: 'd', reason: 'y' }],
    };
    const ctx = JSON.stringify({ acceptance_check: acc, completion_override: { kind: 'acceptance_failed_user_accepted', reason: '用户接受', at: 'x', by: 'user' } });
    db.prepare("INSERT INTO wa_tasks (id, project_id, title, status, context_json, parent_task_id, depends_on, priority) VALUES (?,?,?,?,?,?,?,?)")
      .run('T-FAIL', 'p-b5', '验收未达已接受', 'executing', ctx, '', '', 0);
    // 真实产出证据：一条 write_file 工具行（避免被「无真实产出证据」封顶干扰）
    db.prepare("INSERT INTO wa_task_conversations (id, task_id, role, content, token_count) VALUES (?,?,?,?,0)")
      .run('C-1', 'T-FAIL', 'tool', '[write_file]\n{"ok":true,"path":"apps/x.ts","size":100}');

    const base = completionCapFloors(db as never, { taskId: 'T-FAIL', workingDir: work, archetype: 'code', hasDeliverables: true });
    eq(base.cap, 45, 'A-1 未传 acceptanceFailedAccepted ⇒ 仍按验收未过封 45（旧行为）');
    ok(base.typeNote.includes('验收未通过'), 'A-2 旧行为注记仍含验收未通过');

    const accepted = completionCapFloors(db as never, { taskId: 'T-FAIL', workingDir: work, archetype: 'code', hasDeliverables: true, acceptanceFailedAccepted: true } as never);
    eq(accepted.cap, 95, 'A-3 acceptanceFailedAccepted=true ⇒ 不按验收未过封顶（cap 95）');
    ok(!accepted.typeNote.includes('验收未通过，评分压降'), 'A-4 豁免后不挂验收未通过压降注记', accepted.typeNote);

    // 反例：未判成 + 未确认 ⇒ 仍封 60（不误放宽）
    const unj = { checked_at: 'x', verified: false, reason: 'criteria_echo_missing', criteria_total: 0, passed_total: 0, passed: [], failed: [] };
    db.prepare("INSERT INTO wa_tasks (id, project_id, title, status, context_json, parent_task_id, depends_on, priority) VALUES (?,?,?,?,?,?,?,?)")
      .run('T-UNJ', 'p-b5', '验收未判成', 'executing', JSON.stringify({ acceptance_check: unj }), '', '', 0);
    db.prepare("INSERT INTO wa_task_conversations (id, task_id, role, content, token_count) VALUES (?,?,?,?,0)")
      .run('C-2', 'T-UNJ', 'tool', '[write_file]\n{"ok":true,"path":"apps/x.ts","size":100}');
    const unjCap = completionCapFloors(db as never, { taskId: 'T-UNJ', workingDir: work, archetype: 'code', hasDeliverables: true });
    eq(unjCap.cap, 60, 'A-5 未判成且未确认 ⇒ 仍封 60（不误放宽）');
  } finally {
    try { db.exec('PRAGMA foreign_keys = OFF'); } catch { /* ignore */ }
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ }
    try { fs.rmSync(work, { recursive: true, force: true }); } catch { /* ignore */ }
  }
}

function groupB(): void {
  console.log('\n【B】静态接线');
  const ae = rd('apps/worker-ant-desktop/src/main/core/agent-executor.ts');
  ok(/acceptanceFailedAccepted\?: boolean/.test(ae), 'B-1 completionCapFloors 选项含 acceptanceFailedAccepted');
  ok(/!o\.acceptanceUnjudged && !o\.acceptanceFailedAccepted/.test(ae), 'B-2 验收封顶处对 acceptanceFailedAccepted 跳过');
  const cf = rd('apps/worker-ant-desktop/src/main/core/tools/control-finalize.ts');
  ok(/let acceptedFailedDivergence = false;/.test(cf), 'B-3 acceptedFailedDivergence 外层声明');
  ok(/completionCapFloors\(db, \{[\s\S]{0,400}?acceptanceFailedAccepted: acceptedFailedDivergence/.test(cf), 'B-4 control-finalize 向 completionCapFloors 传 acceptanceFailedAccepted');
  // acceptedFailedDivergence 声明需在 `if (acceptanceCriteria.trim())` 之前
  const declAt = cf.indexOf('let acceptedFailedDivergence = false;');
  const ifAt = cf.indexOf('if (acceptanceCriteria.trim()) {');
  ok(declAt > 0 && ifAt > 0 && declAt < ifAt, 'B-5 acceptedFailedDivergence 声明位于验收块之前（不在块内作用域）');
}

function groupC(): void {
  console.log('\n【C】capScoreByAcceptanceVerdict 口径不变');
  eq(capScoreByAcceptanceVerdict(95, 'failed'), 45, 'C-1 failed → 45');
  eq(capScoreByAcceptanceVerdict(95, 'unjudged'), 60, 'C-2 unjudged → 60');
  eq(capScoreByAcceptanceVerdict(80, 'passed'), 80, 'C-3 passed → 原分');
}

function main(): void {
  console.log('\n########## zx_20261221_2 B5 · 用户已接受未达不再被 <60 封顶压分 ##########');
  groupA();
  groupB();
  groupC();
}
main();
console.log(`\n${fail === 0 ? 'PASS' : 'FAIL'} rr_zx_20261221_2_b5: ${pass} 通过 / ${fail} 失败\n`);
process.exit(fail === 0 ? 0 : 1);
