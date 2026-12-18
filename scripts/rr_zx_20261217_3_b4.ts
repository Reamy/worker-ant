/**
 * zx_20261217_3 B4 受控回归：判型 / 质量 / 估算口径复核（M-18、M-24、M-21、M-20）。
 *
 * 覆盖：
 *   · G1 `ui` 关键词收窄「可用性」：S6 真题面「可用性排序」不再判 ui；界面可用性/可用性测试仍判 ui；
 *   · G2 达成判据 contract：premature ⇒ goal_achieved=false（既定性，M-24 复核不改）；验收全过且非 premature ⇒ true；
 *   · G3 估算加权口径未动：estimateTaskBudget 对 2 样本仍按加权均值（M-21 复核：历史重任务样本偏高属既有口径）；
 *   · G4 R-75a 行数仍 <4000。
 */
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { checkBuildPins, stripKeepingLines } from './lib/rr-pins.js';
import { classifyArchetypeKeywordDetailed } from '../apps/worker-ant-desktop/src/main/core/task-archetype.js';
import { goalAchievedOf } from '../apps/worker-ant-desktop/src/main/core/task-outcome.js';
import { estimateTaskBudget } from '../apps/worker-ant-desktop/src/main/core/agent-executor.js';

let pass = 0;
let fail = 0;
function ok(cond: boolean, label: string, detail?: string): void {
  if (cond) { pass++; console.log(`  ok ${label}${detail ? ` — ${detail}` : ''}`); }
  else { fail++; console.error(`  FAIL ${label}${detail ? ` — ${detail}` : ''}`); }
}

const root = path.join(__dirname, '..');
const A = 'apps/worker-ant-desktop';
const CODE = (rel: string): string => stripKeepingLines(fs.readFileSync(path.join(root, rel), 'utf-8')).join('\n');

function groupG1(): void {
  console.log('\n【G1】ui 关键词「可用性」收窄（M-18）');
  const wrong = '按能力匹配排序 → 价格 → 可用性排序；返回推荐列表与一行理由。';
  const r1 = classifyArchetypeKeywordDetailed(wrong);
  ok(!r1 || r1.archetype !== 'ui', 'G1-1 工程词「可用性排序」不判 ui', r1 ? r1.archetype : 'null');
  const okPos = classifyArchetypeKeywordDetailed('做可用性测试：检查按钮悬停反馈与无障碍键盘操作');
  ok(!!okPos && okPos.archetype === 'ui', 'G1-2 可用性测试/界面行为仍判 ui', okPos?.archetype);
  const okPos2 = classifyArchetypeKeywordDetailed('改善界面可用性问题');
  ok(!!okPos2 && okPos2.archetype === 'ui', 'G1-3 界面可用性问题仍判 ui', okPos2?.archetype);
  const designPos = classifyArchetypeKeywordDetailed('统一视觉配色与版式规范');
  ok(!!designPos && designPos.archetype === 'design', 'G1-4 视觉设计形态不受影响', designPos?.archetype);
}

function groupG2(): void {
  console.log('\n【G2】达成判据 contract（M-24 复核）');
  ok(goalAchievedOf(true, 0, 95, 'acceptance_passed', true) === false, 'G2-1 premature=true ⇒ goal_achieved=false（计入被迫收尾）');
  ok(goalAchievedOf(true, 0, 95, 'acceptance_passed', false) === true, 'G2-2 验收全过且非 premature ⇒ true');
  ok(goalAchievedOf(true, 0, 95, 'acceptance_failed', false) === false, 'G2-3 验收未过 ⇒ false');
  const cf = CODE(`${A}/src/main/core/tools/control-finalize.ts`);
  // zx_20261217_5 B1（M-19）：premature 派生改走 `finalizePrematureOf(budgetCapReached(ctxJson), finEvidence)`
  //   ——预算触顶但验收全过（含豁免）不再算 premature（更强新真源：验收全过⇒达成；预算触顶且未全过仍 premature）。
  ok(cf.includes('const finPremature = finalizePrematureOf(budgetCapReached(ctxJson), finEvidence);'), 'G2-4 finalize 的 premature 走 finalizePrematureOf（预算触顶且未验收全过）');
  const tr = CODE(`${A}/src/main/core/completion-truth.ts`);
  ok(tr.includes("q?.premature === true || q?.goal_achieved === false"), 'G2-5 展示口径同源读 premature/goal_achieved');
}

function groupG3(): void {
  console.log('\n【G3】估算加权口径未动（M-21/M-20 复核）');
  const db = new DatabaseSync(':memory:');
  db.exec(`CREATE TABLE wa_tasks (id TEXT PRIMARY KEY, title TEXT, description TEXT, acceptance_criteria TEXT, context_json TEXT, status TEXT DEFAULT 'completed')`);
  const ins = db.prepare('INSERT INTO wa_tasks (id,title,description,acceptance_criteria,context_json) VALUES (?,?,?,?,?)');
  ins.run('est-w', '新任务', '', '', '{}');
  ins.run('w1', '样本1', '', '', JSON.stringify({ tokens_used: 1000, execution_metrics: { stepsUsed: 10 } }));
  ins.run('w2', '样本2', '', '', JSON.stringify({ tokens_used: 2000, execution_metrics: { stepsUsed: 30 } }));
  const r = estimateTaskBudget(db as never, { taskId: 'est-w', similar: [{ id: 'w1', similarity: 0.5 }, { id: 'w2', similarity: 0.25 }] });
  ok(r.status === 'estimated' && r.tokens === 1333 && r.steps === 17 && r.basedOn === 2, 'G3-1 加权均值口径与旧账一致（1333/17/2）', `${r.tokens}/${r.steps}/${r.basedOn}`);
  const exe = CODE(`${A}/src/main/core/agent-executor.ts`);
  ok(exe.includes('weightedTokens += tokens * w') && exe.includes('const w = s.similarity'), 'G3-2 估算仍按相似度加权均值（不改历史口径）');
  const sb = CODE(`${A}/src/main/core/step-budget.ts`);
  ok(sb.includes('Math.ceil(estSteps * 1.5)'), 'G3-3 maxSteps 仍取估算步数 ×1.5 上限');
}

function groupG4(): void {
  console.log('\n【G4】R-75a');
  const lines = fs.readFileSync(path.join(root, `${A}/src/main/core/agent-executor.ts`), 'utf-8').split('\n').length;
  ok(lines < 4000, 'G4-1 执行体 < 4000 行', `lines=${lines}`);
}

async function main(): Promise<void> {
  console.log('== zx_20261217_3 B4: 判型/质量/估算口径（M-18/M-24/M-21/M-20）==');
  checkBuildPins(ok);
  groupG1();
  groupG2();
  groupG3();
  groupG4();
  console.log(`\n[rr_zx_20261217_3_b4] ${pass} passed, ${fail} failed`);
  process.exit(fail === 0 ? 0 : 1);
}

void main();
