/**
 * zx_20261216_4 S1 形态判据与告警真源收敛（B / 修 M-01）受控回归。
 *
 * 真标本 `e50f27f6`（20261216_4 规划任务）：题面初判 raw=`code`（reason=`实施/落地方案=编码执行`）→
 *   `resolvePlanningDocCorrection` 纠 `document`；题面交付模板里含 `pnpm rr:all` / `git log` 等命令字样 ⇒
 *   旧判据 `capabilityNeedsOf(text).shell && (explicitShell || !docOutput) && !hasFullShell` 判 true ⇒
 *   误报「能力需求与形态不一致」；且判型日志（`task-archetype.ts:733`）在纠偏前先打 `archetype=code` 噪声。
 *
 * 覆盖（直跑生产函数，不 mock；两只标本：正例静默 + 反例仍报）：
 *   G1 正例（规划文档题面）⇒ 初判 code → 最终 document、docOutput=true、explicitShell=true（确有命令字样）、
 *      但 reportShellMismatch=false（告警静默）。
 *   G2 反例（非文档 + 能力需 shell + 该形态无完整 shell）⇒ reportShellMismatch=true（两枚）；
 *      对照：非文档但不需要 shell ⇒ 不报（证伪「一律不报」）。
 *   G3 判据单一真源：`reportShellMismatch` 定义只在 `archetype-align.ts`、消费只在 `agent-executor.ts`；
 *      执行体不另写第二份判据（不引 `capabilityNeedsOf`）。
 *   G4 判型日志后移：`task-archetype.ts` 不再打 info 级初判形态；`agent-executor.ts` 在
 *      `resolveArchetypeStage` 之后记最终 `stage.archetype`（带 rawArchetype / decision 溯源）。
 */
import fs from 'node:fs';
import path from 'node:path';
import { stripKeepingLines } from './lib/rr-pins.js';
import {
  ARCHETYPE_TOOL_CATEGORIES,
  capabilityNeedsOf,
  classifyArchetypeDetailed,
  hasExplicitShellSignal,
  isPlanProfileTask,
  isPlanningDocTitle,
  resolvePlanningDocCorrection,
  type ArchetypeDecision,
} from '../apps/worker-ant-desktop/src/main/core/task-archetype.js';
import { resolveArchetypeStage } from '../apps/worker-ant-desktop/src/main/core/archetype-align.js';

let pass = 0;
let fail = 0;
function ok(cond: boolean, label: string, detail?: string): void {
  if (cond) { pass++; console.log(`  ok ${label}${detail ? ` — ${detail}` : ''}`); }
  else { fail++; console.error(`  FAIL ${label}${detail ? ` — ${detail}` : ''}`); }
}
const eq = (actual: unknown, expect: unknown, label: string): void =>
  ok(JSON.stringify(actual) === JSON.stringify(expect), label, `${JSON.stringify(actual)} vs ${JSON.stringify(expect)}`);

const ROOT = path.join(__dirname, '..');
const A = 'apps/worker-ant-desktop';
const readCode = (rel: string): string =>
  stripKeepingLines(fs.readFileSync(path.join(ROOT, rel), 'utf-8')).join('\n');

/** 递归列 `src/main` 下的 .ts 源文件（相对项目根的 posix 路径）。 */
function listMainSources(): string[] {
  const base = path.join(ROOT, A, 'src/main');
  const out: string[] = [];
  const walk = (dir: string): void => {
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      const abs = path.join(dir, ent.name);
      if (ent.isDirectory()) walk(abs);
      else if (/\.tsx?$/.test(ent.name)) out.push(path.relative(ROOT, abs).split(path.sep).join('/'));
    }
  };
  walk(base);
  return out;
}

/** 与执行体同序走一遍「初判 → 规划文档纠偏 → 形态定案」，返回三段留痕。 */
function runPipeline(
  title: string,
  description: string,
  pinnedDecision?: ArchetypeDecision,
): {
  decision: ArchetypeDecision;
  resolved: ReturnType<typeof resolvePlanningDocCorrection>;
  stage: ReturnType<typeof resolveArchetypeStage>;
} {
  const text = `${title} ${description}`;
  const decision: ArchetypeDecision = pinnedDecision ?? classifyArchetypeDetailed(text);
  const rawArchetype = decision.archetype;
  const pinned = !!pinnedDecision;
  const capabilityPinned = decision.source === 'capability';
  const calibrated = rawArchetype; // rr 无历史成功率夹具 ⇒ 校准不改变初判
  const resolved = resolvePlanningDocCorrection(title, description, calibrated, decision);
  const stage = resolveArchetypeStage({ title, description, decision: resolved.decision, calibrated, rawArchetype, pinned, capabilityPinned });
  return { decision, resolved, stage };
}

/** 真标本 `e50f27f6` 题面形状（25k 原题面裁关键片段：含「实施方案计划」误吞句 + `pnpm rr:all` / `git log` 命令字样）。 */
const PLAN_TITLE = '20261216_4新一轮功能优化规划方案';
const PLAN_DESC = [
  '请完成 20261216_4 新一轮功能优化规划方案，只出规划方案，不动代码，不动手实施。',
  '1. 里程碑名称以 S 开头后带数字（S1、S2…）并追加收口里程碑 S_final；',
  '2. 每个 S 的「验收判据」再加一条：「本里程碑有对应本地提交（git log --oneline -1 可查，且提交只含本里程碑文件）」；',
  '3. 文档末尾加收口里程碑 S_final「收口：全量回归」，描述=「全部里程碑完成后跑 pnpm rr:all 至全绿 + 核对全部里程碑已本地提交」；',
  '4. 项目实施方案计划存放于目录 plans/improve/ 下，命名规则 zx_4位年2位月2位日_当日方案序号；',
  '5. 文档含 grep -c "串行" 可机检的字样。',
].join('\n');

function groupG1(): void {
  console.log('\n【G1】正例：规划文档题面（真标本 e50f27f6 形状）⇒ 告警静默');
  const text = `${PLAN_TITLE} ${PLAN_DESC}`;
  const { decision, resolved, stage } = runPipeline(PLAN_TITLE, PLAN_DESC);

  // 复现纠偏前判型（真标本日志里的 code 噪声来源）
  eq(decision.archetype, 'code', 'G1-1 初判为 code（「实施…方案」误吞，复现 e50f27f6 的 raw）');
  ok(decision.reason.includes('实施/落地方案'), 'G1-2 初判理由 = 实施/落地方案=编码执行', decision.reason);
  eq(resolved.archetype, 'document', 'G1-3 resolvePlanningDocCorrection 把规划文档标题纠成 document');
  eq(stage.archetype, 'document', 'G1-4 最终 archetype=document');

  // 题面确含真命令字样（证明静默不是因为没命中命令）
  ok(hasExplicitShellSignal(text), 'G1-5 题面含显式命令字样（pnpm rr:all / git log）——与真标本同形');
  ok(capabilityNeedsOf(text).shell, 'G1-6 capabilityNeedsOf(text).shell=true（旧判据由此误报）');
  eq(stage.docOutput, true, 'G1-7 docOutput=true（规划文档产出任务）');
  eq(stage.explicitShell, true, 'G1-8 explicitShell=true（模板/交付要求里的命令字样）');
  eq(ARCHETYPE_TOOL_CATEGORIES.document.includes('shell'), false, 'G1-9 document 工具面无完整 shell（hasFullShell=false）');
  eq(stage.reportShellMismatch, false, 'G1-10 ★ 正例静默：reportShellMismatch=false（修复前为 true 误报）');
}

function groupG2(): void {
  console.log('\n【G2】反例：非文档 + 能力需 shell + 形态无完整 shell ⇒ 仍报');
  // 反例 A：用户手动钉住 research（无完整 shell），题面要跑命令
  const t1 = '调研构建脚本';
  const d1 = '调研项目构建脚本，运行 `pnpm test` 看输出，汇总一下现状。';
  const r1 = runPipeline(t1, d1, { archetype: 'research', source: 'manual', reason: '用户手动指定' });
  eq(r1.stage.archetype, 'research', 'G2-1 反例A 形态=research（无完整 shell）');
  eq(r1.stage.docOutput, false, 'G2-2 反例A 非文档产出（docOutput=false）');
  ok(capabilityNeedsOf(`${t1} ${d1}`).shell, 'G2-3 反例A 能力需 shell（运行/pnpm）');
  eq(ARCHETYPE_TOOL_CATEGORIES.research.includes('shell'), false, 'G2-4 research 工具面无完整 shell');
  eq(r1.stage.reportShellMismatch, true, 'G2-5 ★ 反例仍报：reportShellMismatch=true');

  // 反例 B：用户手动钉住 document 但非规划文档产出，题面要跑命令
  const t2 = '整理接口说明';
  const d2 = '整理接口说明，运行 `pnpm test` 并记下输出。';
  const r2 = runPipeline(t2, d2, { archetype: 'document', source: 'manual', reason: '用户手动指定' });
  eq(r2.stage.archetype, 'document', 'G2-6 反例B 形态=document');
  eq(r2.stage.docOutput, false, 'G2-7 反例B 非规划文档产出（docOutput=false）');
  eq(isPlanningDocTitle(t2), false, 'G2-8 反例B 标题非规划/文档意图');
  eq(isPlanProfileTask(`${t2} ${d2}`), false, 'G2-9 反例B 非 planProfile');
  eq(r2.stage.reportShellMismatch, true, 'G2-10 ★ 反例仍报：reportShellMismatch=true');

  // 对照（证伪「一律不报」）：非文档但题面根本不需要 shell ⇒ 不报
  const t3 = '调研现有模块划分';
  const d3 = '调研现有目录结构，梳理一下模块划分。';
  const r3 = runPipeline(t3, d3, { archetype: 'research', source: 'manual', reason: '用户手动指定' });
  eq(r3.stage.docOutput, false, 'G2-11 对照 非文档产出');
  ok(!capabilityNeedsOf(`${t3} ${d3}`).shell, 'G2-12 对照 题面不需要 shell 能力');
  eq(r3.stage.reportShellMismatch, false, 'G2-13 对照 无 shell 需求 ⇒ 不报（不是无差别关闭告警）');
}

function groupG3(): void {
  console.log('\n【G3】判据单一真源：定义只在 archetype-align.ts，消费只在 agent-executor.ts');
  const files = listMainSources();
  const hits = files.filter((f) => fs.readFileSync(path.join(ROOT, f), 'utf-8').includes('reportShellMismatch'));
  const allow = [
    `${A}/src/main/core/agent-executor.ts`,
    `${A}/src/main/core/archetype-align.ts`,
  ];
  eq(hits.sort(), allow.slice().sort(), 'G3-1 src/main 下含 reportShellMismatch 的文件恰为两处（定义+消费）');

  const alignSrc = fs.readFileSync(path.join(ROOT, `${A}/src/main/core/archetype-align.ts`), 'utf-8');
  const execSrc = fs.readFileSync(path.join(ROOT, `${A}/src/main/core/agent-executor.ts`), 'utf-8');
  ok(/reportShellMismatch\s*=\s*capabilityNeedsOf\(text\)\.shell[\s\S]{0,160}!aligned\.docOutput[\s\S]{0,80}!hasFullShell/.test(alignSrc),
    'G3-2 判据只派生在一个表达式：CAP.shell ∧ !docOutput ∧ !hasFullShell');
  ok(!/capabilityNeedsOf/.test(execSrc), 'G3-3 执行体不引 capabilityNeedsOf（不另写第二份判据）');
  eq((execSrc.match(/reportShellMismatch/g) ?? []).length, 1, 'G3-4 执行体只有一处消费');
  ok(execSrc.includes('if (stage.reportShellMismatch)'), 'G3-5 消费形态 = stage.reportShellMismatch（读 stage，不自行判定）');
}

function groupG4(): void {
  console.log('\n【G4】判型日志后移：只报最终 stage.archetype（保留 raw/decision 溯源）');
  const archeSrc = readCode(`${A}/src/main/core/task-archetype.ts`);
  const execSrc = readCode(`${A}/src/main/core/agent-executor.ts`);

  ok(!/logger\.info\([^\n]*任务类型/.test(archeSrc), 'G4-1 task-archetype 不再打 info 级「任务类型」初判日志（消除纠偏前 code 噪声）');
  ok(/logger\.debug\([^\n]*任务类型\(初判/.test(archeSrc), 'G4-2 初判细节降为 debug 留痕（排查可用）');

  const stageIdx = execSrc.indexOf('const stage = resolveArchetypeStage({');
  const logIdx = execSrc.indexOf("'任务类型(最终形态)'");
  ok(stageIdx >= 0 && logIdx > stageIdx, 'G4-3 执行体在 resolveArchetypeStage 之后才记「任务类型(最终形态)」');
  ok(/logger\.info\(\s*\{[^}]*archetype[^}]*rawArchetype[^}]*source: decision\.source[^}]*reason: decision\.reason[^}]*\},\s*'任务类型\(最终形态\)'/.test(execSrc),
    'G4-4 最终日志带 rawArchetype + decision.source/reason 溯源');
  ok(!/logger\.info\([^\n]*任务类型\(语义修正\)/.test(execSrc), 'G4-5 语义修正不再打预纠偏 info 日志');
}

function main(): void {
  groupG1();
  groupG2();
  groupG3();
  groupG4();
  console.log(`\n合计：pass=${pass} fail=${fail}`);
  if (fail > 0) process.exit(1);
}

main();
