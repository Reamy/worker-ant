/**
 * zx_20261216_1 B1 受控回归：里程碑板污染（M-23/M-27）+ 验收判据带入/partial 不标 done（M-16）。
 *
 * 覆盖：
 *   · G1 filterImplMilestones 纯判据（实施任务只认板上既有号；规划任务自身全保留）
 *   · G2 collectMilestones + filterImplMilestones 真标本：S4 报告正文「M7 回退面测试」不得新登
 *   · G3 真标本：A_20261215_1 方案文档（声明 S1–S5）仍可正常取号
 *   · A1 extractMilestoneBrief：`**S1 验收判据**` + Markdown 表格 → 判据含表内各行（含「本地提交」行）
 *   · W1 接线：finalize_task 的 writeMilestoneDone 挪到 `finScore < 60`（paused_partial）早退之后
 *   · W2 接线：登记段调用 filterImplMilestones（实施任务不新登）
 *
 * 纪律：直引生产实现；node:sqlite 内存库；`checkBuildPins(ok)`；断言文案不含失败字形。
 */
import fs from 'node:fs';
import path from 'node:path';
import { checkBuildPins, stripKeepingLines } from './lib/rr-pins.js';
import {
  collectMilestones,
  filterImplMilestones,
  writeMilestoneDone,
} from '../apps/worker-ant-desktop/src/main/core/task-accounting.js';
import { extractMilestoneBrief } from '../apps/worker-ant-desktop/src/main/core/plan-milestone-brief.js';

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
  console.log('\n【G1】filterImplMilestones 纯判据');
  const board = new Set(['S1', 'S2', 'S3', 'S4', 'S5']);
  const r1 = filterImplMilestones(new Set(['S4', 'M7', 'S6']), board, false);
  eq(r1.kept, ['S4'], 'G1-1 实施任务（ownerIsSelf=false）只保留板上既有号');
  eq(r1.dropped, ['M7', 'S6'], 'G1-2 不在板上的 M7/S6 被丢弃');
  const r2 = filterImplMilestones(new Set(['M7']), new Set(), true);
  eq(r2.kept, ['M7'], 'G1-3 规划任务自身（ownerIsSelf=true）不筛，按原号保留');
  eq(r2.dropped, [], 'G1-4 规划任务自身无丢弃');
}

function groupG2(): void {
  console.log('\n【G2】真标本：S4 报告正文「M7 回退面测试」');
  const s4Report = [
    '# A股智能投资顾问 · S4 盈利目标可实现性校验与口径收敛 实施报告',
    '',
    '3. **今日目标块未追加三层块**：该出口被 `test_a20260924_m7.py` 逐字节锁死，',
    '   如需覆盖该出口，须另立里程碑并同步改 M7 回退面测试。',
  ].join('\n');
  const found = collectMilestones(s4Report);
  ok(found.has('M7'), 'G2-1 旧取号确实扫出 M7（复现病根）', JSON.stringify([...found]));
  const r = filterImplMilestones(found, new Set(['S1', 'S2', 'S3', 'S4', 'S5']), false);
  ok(!r.kept.includes('M7'), 'G2-2 实施任务过滤后 M7 不进入登记集合', JSON.stringify(r.kept));
  ok(r.dropped.includes('M7'), 'G2-3 M7 被如实记入 dropped');
}

function groupG3(): void {
  console.log('\n【G3】真标本：A_20261215_1 方案声明号段');
  const plan = [
    '> 里程碑编号：S1–S5',
    '',
    '### S1 名称与数量单源根治',
    '### S2 价值为主·两新/新质核心标的进攻引擎',
  ].join('\n');
  const found = collectMilestones(plan);
  ok(found.has('S1') && found.has('S2'), 'G3-1 规划文档正常取到 S1/S2', JSON.stringify([...found]));
  ok(!found.has('S6'), 'G3-2 声明范围外不取号');
}

function groupA1(): void {
  console.log('\n【A1】extractMilestoneBrief：验收判据表（M-16）');
  const md = [
    '### S1 名称与数量单源根治 + 出口过度阻断归因',
    '',
    '- **目标**：把名称/数量收敛到唯一出生地。',
    '- **依赖：** 无（串行链首站）。',
    '',
    '**S1 验收判据**',
    '',
    '| # | 判据 | 判法（可执行） |',
    '|---|---|---|',
    '| 1 | 名称归一 | 重放 12-08/12-09 存疑卡，`君正股份` 落库数 = 0 |',
    '| 2 | 数量单源 | 注入「指令 qty > sellable_qty」1 例被拒 |',
    '| 5 | 本里程碑有对应本地提交（git log --oneline -1 可查，且提交只含本里程碑文件、不含他人半成品） | `git log --oneline -1` 含「S1」 |',
    '',
    '- 收口纪律：「本里程碑完成后只 git add 本里程碑涉及的文件…」',
  ].join('\n');
  const brief = extractMilestoneBrief(md, 'S1');
  ok(!!brief, 'A1-0 章节识别成功');
  const acc = String(brief?.acceptance ?? '');
  ok(acc.includes('名称归一'), 'A1-1 验收判据含表格第 1 行');
  ok(acc.includes('数量单源'), 'A1-2 验收判据含表格第 2 行');
  ok(acc.includes('本里程碑有对应本地提交'), 'A1-3 验收判据含「本地提交」行（旧实现丢的那条）');
  ok(!acc.includes('收口纪律'), 'A1-4 表格后字段行不被吞入判据');
}

function groupW1(): void {
  console.log('\n【W1】接线：partial 暂停不得把里程碑标 done');
  const src = CODE(`${A}/src/main/core/tools/control-finalize.ts`);
  const iPartial = src.indexOf('if (finScore < 60)');
  const iWrite = src.indexOf('writeMilestoneDone(db, taskId, ctxJson');
  const iFinal = src.indexOf("status: 'finalized'");
  ok(iPartial >= 0, 'W1-1 找到 finScore < 60 早退分支');
  ok(iWrite >= 0, 'W1-2 找到 writeMilestoneDone 调用');
  ok(iPartial >= 0 && iWrite > iPartial, 'W1-3 writeMilestoneDone 位于 paused_partial 早退之后（partial 不标 done）');
  ok(iWrite >= 0 && iFinal > iWrite, 'W1-4 writeMilestoneDone 位于 finalized 返回之前（成功路照常回写）');
}

function groupW2(): void {
  console.log('\n【W2】接线：登记段用 filterImplMilestones（实施任务不新登）');
  const src = CODE(`${A}/src/main/core/tools/control-finalize.ts`);
  ok(/filterImplMilestones\(found, boardKnown, ownerTaskId === taskId\)/.test(src),
    'W2-1 登记段按 filterImplMilestones 过滤');
  ok(/ownerTaskId !== taskId[\s\S]{0,400}SELECT milestone FROM wa_plan_milestones WHERE plan_task_id = \?/.test(src),
    'W2-2 实施任务板主从 wa_plan_milestones 读既有号集合');
  // 纯函数落地与 wiring 一致：writeMilestoneDone 本身仍只在 done 时写
  const db = { prepare: () => ({ get: () => undefined, run: () => ({ changes: 0 }) }) };
  const r = writeMilestoneDone(db as never, 't-x', {});
  eq(r, null, 'W2-3 writeMilestoneDone 无 link 时返回 null（不抛）');
}

async function main(): Promise<void> {
  console.log('== zx_20261216_1 B1: 里程碑板污染 + 验收判据/状态闭环 ==');
  checkBuildPins(ok);
  groupG1();
  groupG2();
  groupG3();
  groupA1();
  groupW1();
  groupW2();
  console.log(`\n[rr_zx_20261216_1_b1] ${pass} passed, ${fail} failed`);
  process.exit(fail === 0 ? 0 : 1);
}

void main();
