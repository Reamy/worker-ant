/**
 * rr_zx_20261218_13_b2 —— 修复轮 B2（M-23）：确认未判完成的用户裁定持久化 + 续跑不重判/不压分。
 *
 * A 纯判据：isConfirmUnjudgedReply 识别「确认未判完成 / confirm_unjudged」、不误识「重新判卷」；
 *   confirmedUnjudgedDecisionOf 读坏形/缺键 ⇒ null。
 * B 静态接线：task:resume 与 task:respond 都落 ACCEPTANCE_USER_DECISION_KEY；control-finalize 读
 *   confirmedUnjudgedDecisionOf、有 prior 时跳过重判并沿用 unjudged 语义、收口后清该键。
 * C 端到端：夹具带 acceptance_check(verified=false, criteria_echo_missing) + acceptance_user_decision；
 *   finalize_task 不带 confirm_unjudged 参数仍以 acceptance_unjudged 收口、score 不被压到 45/60、
 *   goal_evidence=unjudged、completion_override.kind=acceptance_unjudged、acceptance_user_decision 清理。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { checkBuildPins, stripKeepingLines } from './lib/rr-pins.js';
import { initDatabase } from '../apps/worker-ant-desktop/src/main/database.js';
import { buildTools } from '../apps/worker-ant-desktop/src/main/core/agent-executor.js';
import {
  isConfirmUnjudgedReply, confirmedUnjudgedDecisionOf, ACCEPTANCE_USER_DECISION_KEY,
} from '../apps/worker-ant-desktop/src/main/core/acceptance-check.js';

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
const tmpdir = fs.mkdtempSync(path.join(os.tmpdir(), 'rr-zx-20261218-13-b2-'));
let dbSeq = 0;
function mkdb() {
  const db = initDatabase(path.join(tmpdir, `db-${++dbSeq}`));
  db.prepare("INSERT INTO wa_projects (id, name, working_dir) VALUES ('p','P',?)").run(tmpdir);
  return db;
}
function ctxOf(db: any, taskId: string): Record<string, unknown> {
  return JSON.parse((db.prepare('SELECT context_json FROM wa_tasks WHERE id = ?').get(taskId) as { context_json: string }).context_json || '{}');
}

function groupA(): void {
  console.log('\n【A】纯判据');
  ok(isConfirmUnjudgedReply('确认未判完成（我用 confirm_unjudged=true 收口，证据已在核实底稿）'), 'A1 中文选项文案识别');
  ok(isConfirmUnjudgedReply('确认未判完成（我接受本轮未判完成，按已出判卷结论直接收口）'), 'A2 另一中文选项识别');
  ok(isConfirmUnjudgedReply('confirm_unjudged'), 'A3 英文识别');
  ok(!isConfirmUnjudgedReply('重新判卷（让系统按验收标准逐条核对）'), 'A4 重新判卷不误识');
  ok(!isConfirmUnjudgedReply('好的'), 'A5 普通回复不误识');
  ok(!isConfirmUnjudgedReply(''), 'A6 空串不误识');
  eq(confirmedUnjudgedDecisionOf(null), null, 'A7 null ⇒ null');
  eq(confirmedUnjudgedDecisionOf({}), null, 'A8 缺键 ⇒ null');
  eq(confirmedUnjudgedDecisionOf({ [ACCEPTANCE_USER_DECISION_KEY]: { decision: 'other', reason: 'x' } }), null, 'A9 非 confirm_unjudged ⇒ null');
  eq(confirmedUnjudgedDecisionOf({ [ACCEPTANCE_USER_DECISION_KEY]: { decision: 'confirm_unjudged', reason: '' } }), null, 'A10 缺理由 ⇒ null');
  const d = confirmedUnjudgedDecisionOf({ [ACCEPTANCE_USER_DECISION_KEY]: { decision: 'confirm_unjudged', reason: '用户确认', at: '2026-12-19T00:00:00.000Z', by: 'user' } });
  ok(d?.decision === 'confirm_unjudged' && d.reason === '用户确认', 'A11 合法裁定可读');
}

function groupB(): void {
  console.log('\n【B】静态接线');
  const ipc = stripKeepingLines(fs.readFileSync(path.join(root, A, 'src/main/ipc/project.ipc.ts'), 'utf8')).join('\n');
  const occ = (ipc.match(/ACCEPTANCE_USER_DECISION_KEY/g) || []).length;
  ok(occ >= 2, 'B1 task:resume 与 task:respond 两处都落用户裁定键', `occ=${occ}`);
  ok(ipc.includes('isConfirmUnjudgedReply(reply)'), 'B2 两入口用同一纯判据识别');
  const cf = stripKeepingLines(fs.readFileSync(path.join(root, A, 'src/main/core/tools/control-finalize.ts'), 'utf8')).join('\n');
  ok(cf.includes('confirmedUnjudgedDecisionOf(ctxJson)'), 'B3 control-finalize 读持久化裁定');
  ok(cf.includes('priorUnjudgedAccept') && cf.includes('effectiveConfirmUnjudged'), 'B4 prior 裁定接入生效确认判据');
  ok(/if \(priorUnjudgedAccept\) delete \(ctxJson as Record<string, unknown>\)\[ACCEPTANCE_USER_DECISION_KEY\]/.test(cf) || cf.includes('[ACCEPTANCE_USER_DECISION_KEY]'),
    'B5 收口后清理裁定键');
  ok(cf.includes("kind: 'acceptance_failed_user_accepted'"), 'B6 已判未达的用户接受路径保留（未被本轮删掉）');
}

async function groupC(): Promise<void> {
  console.log('\n【C】端到端：确认未判完成后续跑 finalize 不再重判/压分');
  const db = mkdb();
  const criteria = '判据甲\n判据乙\n判据丙';
  const ctx0 = {
    archetype: 'code',
    acceptance_check: {
      checked_at: '2026-12-19T00:00:00.000Z', verified: false, reason: 'criteria_echo_missing',
      criteria_total: 3, passed_total: 2, passed: ['判据甲', '判据乙'], failed: [],
      criteria_echo_missing: 1,
    },
    acceptance_user_decision: {
      decision: 'confirm_unjudged', reason: '确认未判完成（我接受本轮未判完成）',
      at: '2026-12-19T00:00:00.000Z', by: 'user',
    },
  };
  db.prepare("INSERT INTO wa_tasks (id, project_id, title, description, status, parent_task_id, context_json, acceptance_criteria) VALUES (?, 'p', ?, ?, 'executing', '', ?, ?)")
    .run('t-prior', 'T-prior', '实现 B2 测试', JSON.stringify(ctx0), criteria);
  db.prepare("INSERT INTO wa_task_conversations (id, task_id, role, content, token_count) VALUES ('c1', 't-prior', 'assistant', '已完成实现并验证', 0)").run();
  const outFile = path.join(tmpdir, 'b2-result.md');
  fs.writeFileSync(outFile, '# result\n\n完成 B2 端到端验证。\n', 'utf-8');
  db.prepare("INSERT INTO wa_deliverables (id, project_id, task_id, type, name, status, file_path) VALUES ('d1', 'p', 't-prior', 'doc', 'b2-result.md', 'completed', ?)").run(outFile);
  const tools = buildTools({ db } as never, 't-prior', 'p', tmpdir) as unknown as Record<string, { execute: (a: unknown) => Promise<string> }>;
  const r = JSON.parse(await tools.finalize_task!.execute({ summary: '完成，用户已确认未判完成', quality: 'good' })) as { status?: string; error?: string };
  eq(r.error, undefined, 'C1 finalize 成功（不带 confirm_unjudged 参数，凭持久化裁定）');
  eq(r.status, 'finalized', 'C2 回执 status=finalized（未因未判/已判未达暂停）');
  const ctx = ctxOf(db, 't-prior');
  const q = ctx.completion_quality as { score?: number; goal_evidence?: string; goal_achieved?: boolean } | undefined;
  eq(q?.goal_evidence, 'unjudged', 'C3 goal_evidence=unjudged');
  eq(q?.score, 80, 'C4 完成分 80（未触发 acceptance 封顶 45/60）');
  const ov = ctx.completion_override as { kind?: string; reason?: string; by?: string } | undefined;
  eq(ov?.kind, 'acceptance_unjudged', 'C5 override.kind=acceptance_unjudged');
  eq(ov?.by, 'user', 'C6 override.by=user');
  ok(String(ov?.reason ?? '').includes('确认未判完成'), 'C7 override.reason 保留用户原话', String(ov?.reason ?? ''));
  eq(ctx[ACCEPTANCE_USER_DECISION_KEY], undefined, 'C8 收口后 acceptance_user_decision 已清理');
  const ac = ctx.acceptance_check as { verified?: boolean; reason?: string; criteria_total?: number };
  eq(ac.verified, false, 'C9 账上 acceptance_check 仍为未判（不伪造成通过）');
  eq(ac.reason, 'criteria_echo_missing', 'C10 未判原因保留');
  db.close();
}

async function main(): Promise<void> {
  console.log('== zx_20261218_13 B2: 确认未判完成语义整轮一致 ==');
  checkBuildPins(ok);
  groupA();
  groupB();
  await groupC();
  console.log(`\n[rr_zx_20261218_13_b2] ${pass} passed, ${fail} failed`);
  process.exit(fail === 0 ? 0 : 1);
}

main().catch((e) => { console.error(e); process.exit(1); });
