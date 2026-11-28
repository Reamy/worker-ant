/**
 * zx_20261125_4「替·面·题·序·账」受控复跑。
 *
 * 分组（按方案 §4）：
 *   A「替」edit_file 的 `$` 替换语义（`$&` / `` $` `` / `$'` / `$$` / `$1`）
 *   B「面」research 档的只读 shell
 *   C「题」无验收标准的子任务不再算“验收未达”
 *   D「序」无名方案产出的同产出串行
 *   E「账」完成账不一致可见
 *   F「钉」build 轮次与方案/脚本在册
 *
 * 纪律：直引生产函数；两侧标本同试；断言文案不含失败字形；不写「只为下一轮」的字面量。
 */
import fs from 'node:fs';
import path from 'node:path';
import { checkBuildPins } from './lib/rr-pins.js';
import { applyExactReplace } from '../apps/worker-ant-desktop/src/main/core/tools/edit-replace.js';
import { isUnmetCompleted } from '../apps/worker-ant-desktop/src/main/core/children-gate.js';
import { ARCHETYPE_TOOL_CATEGORIES } from '../apps/worker-ant-desktop/src/main/core/task-archetype.js';
import {
  buildDecomposePrompt,
  inferSubtaskDeps,
  planOutputsOfBatch,
  UNNAMED_PLAN_OUTPUT,
  type DecompositionTemplate,
} from '../apps/worker-ant-desktop/src/main/core/task-decompose.js';
import { completionQualityInconsistency } from '../apps/worker-ant-desktop/src/main/core/task-outcome.js';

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

function sectionBaseline(): void {
  console.log('\n【基】批0 基线 JSON 可复核');
  const p = path.join(root, 'data/baseline_zx_20261125_4.json');
  ok(fs.existsSync(p), '基线 JSON 在册', p);
  if (!fs.existsSync(p)) return;
  const b = JSON.parse(fs.readFileSync(p, 'utf-8')) as {
    incident?: { askUserCount?: unknown; subtasks?: Record<string, { acceptanceReason?: unknown }> };
    editFileCorruption?: { final?: { headingHits?: unknown; bytes?: unknown }; repaired?: { headingHits?: unknown; lines?: unknown } };
  };
  eq(b.incident?.askUserCount, 8, '基线记录 8 次 ask_user');
  eq(b.incident?.subtasks?.['2aee102d-c166-425c-8b6b-4bfb53934c8d']?.acceptanceReason, 'no_criteria', '基线记录子任务 no_criteria');
  eq(b.editFileCorruption?.final?.headingHits, 5, '基线记录 5 份副本');
  eq(b.editFileCorruption?.final?.bytes, 202368, '基线记录污染文件字节数');
  eq(b.editFileCorruption?.repaired?.headingHits, 1, '基线记录修复后单份');
  eq(b.editFileCorruption?.repaired?.lines, 448, '基线记录修复后行数');
}

function sectionA(): void {
  console.log('\n【A】edit_file 的替换串必须逐字落盘');
  const base = 'HEAD\nOLD\nTAIL\n';

  const normal = applyExactReplace(base, 'OLD', 'NEW');
  ok(normal.ok && normal.content === 'HEAD\nNEW\nTAIL\n', 'A1 普通替换命中');

  const amp = applyExactReplace(base, 'OLD', 'A $& B');
  ok(amp.ok && amp.content.includes('A $& B'), 'A2 $& 不展开为匹配原文', amp.ok ? amp.content.split('\n')[1] : '');
  ok(amp.ok && !amp.content.includes('A OLD B'), 'A3 $& 未把 OLD 插回');

  const before = applyExactReplace(base, 'OLD', 'X $` Y');
  ok(before.ok && before.content.includes('X $` Y'), 'A4 $ 反引号 不展开为前缀', before.ok ? before.content.split('\n')[1] : '');
  ok(before.ok && before.content === 'HEAD\nX $` Y\nTAIL\n', 'A5 $ 反引号 未复制 HEAD');

  const after = applyExactReplace(base, 'OLD', "X $' Y");
  ok(after.ok && after.content === "HEAD\nX $' Y\nTAIL\n", 'A6 $ 单引号 未复制 TAIL');

  const dollar = applyExactReplace(base, 'OLD', 'X $$ Y');
  ok(dollar.ok && dollar.content === 'HEAD\nX $$ Y\nTAIL\n', 'A7 $$ 不折叠成单个 $');

  const group = applyExactReplace(base, 'OLD', 'X $1 Y');
  ok(group.ok && group.content === 'HEAD\nX $1 Y\nTAIL\n', 'A8 $1 不被当分组引用');

  const miss = applyExactReplace(base, 'NOPE', 'X');
  ok(!miss.ok && miss.error === 'not_found' && miss.count === 0, 'A9 找不到如实 not_found');

  const multi = applyExactReplace('OLD\nOLD\n', 'OLD', 'X');
  ok(!multi.ok && multi.error === 'not_unique' && multi.count === 2, 'A10 多处如实 not_unique + 计数');

  const empty = applyExactReplace(base, '', 'X');
  ok(!empty.ok && empty.error === 'not_found', 'A11 空 oldString 不插入');

  const src = fs.readFileSync(path.join(root, 'apps/worker-ant-desktop/src/main/core/tools/write.ts'), 'utf-8');
  ok(src.includes('applyExactReplace('), 'A12 write.ts 已接 applyExactReplace');
  ok(!src.includes('content.replace(args.old_string, args.new_string)'), 'A13 旧的 replace 替换串语义不在册');
}

function sectionB(): void {
  console.log('\n【B】research 档可跑只读 shell');
  const research = ARCHETYPE_TOOL_CATEGORIES.research;
  const document = ARCHETYPE_TOOL_CATEGORIES.document;
  const code = ARCHETYPE_TOOL_CATEGORIES.code;
  ok(research.includes('shellReadonly'), 'B1 research 含 shellReadonly');
  ok(!research.includes('shell'), 'B2 research 仍不含完整 shell');
  ok(document.includes('shellReadonly'), 'B3 document 的只读 shell 未回退');
  ok(code.includes('shell') && code.includes('shellReadonly'), 'B4 code 两档 shell 均在');
  ok(research.includes('readonly') && research.includes('write'), 'B5 research 的读/写底线未动');

  const src = fs.readFileSync(path.join(root, 'apps/worker-ant-desktop/src/main/core/task-archetype.ts'), 'utf-8');
  ok(/maybeCapabilityUpgrade[\s\S]{0,400}includes\('shell'\)/.test(src), 'B6 能力升级仍按完整 shell 判（不因只读 shell 停掉）');
}

function sectionC(): void {
  console.log('\n【C】无题子任务不再算“验收未达”');
  const at = '2026-11-25T09:12:49.731Z';
  const noCriteria = {
    goal_achieved: 0,
    acceptance_check: { checked_at: at, verified: false, reason: 'no_criteria', criteria_total: 0, passed_total: 0, passed: [], failed: [] },
    completion_quality: { score: 45, goal_achieved: false, goal_evidence: 'score_only' },
  };
  ok(!isUnmetCompleted(noCriteria), 'C1 no_criteria + 0 题 不拦');

  const failed = {
    goal_achieved: 0,
    acceptance_check: { checked_at: at, verified: true, criteria_total: 2, passed_total: 1, failed: [{ criterion: 'x' }] },
    completion_quality: { score: 45, goal_achieved: false, goal_evidence: 'acceptance_failed' },
  };
  ok(isUnmetCompleted(failed), 'C2 有题未过 仍拦');

  const waived = {
    goal_achieved: 0,
    acceptance_check: { checked_at: at, verified: true, criteria_total: 2, passed_total: 1, failed: [{ criterion: 'x', waived: true }] },
    completion_quality: { score: 45, goal_achieved: false, goal_evidence: 'acceptance_failed' },
  };
  ok(!isUnmetCompleted(waived), 'C3 未达项已豁免 不拦');

  const waiverList = {
    goal_achieved: 0,
    acceptance_check: { checked_at: at, verified: true, criteria_total: 2, passed_total: 1, failed: [{ criterion: 'x' }] },
    acceptance_waiver: { items: [{ criterion: 'x', reason: '历史遗留' }] },
    completion_quality: { score: 45, goal_achieved: false, goal_evidence: 'acceptance_failed' },
  };
  ok(!isUnmetCompleted(waiverList), 'C4 豁免清单命中 不拦');

  const unjudged = {
    goal_achieved: 0,
    acceptance_check: { checked_at: at, verified: false, reason: 'no_model', criteria_total: 2 },
    completion_quality: { score: 45, goal_achieved: false, goal_evidence: 'unjudged' },
  };
  ok(isUnmetCompleted(unjudged), 'C5 有题未判成 仍拦');

  const noCheckedAt = {
    goal_achieved: 0,
    acceptance_check: { verified: false, reason: 'no_criteria', criteria_total: 0 },
    completion_quality: { score: 45, goal_achieved: false, goal_evidence: 'score_only' },
  };
  ok(isUnmetCompleted(noCheckedAt), 'C6 未落 checked_at 不按无题豁免');

  const achieved = { goal_achieved: 1, completion_quality: { goal_achieved: true, goal_evidence: 'acceptance_passed' } };
  ok(!isUnmetCompleted(achieved), 'C7 已达成 不拦');
}

function sectionD(): void {
  console.log('\n【D】无名方案产出进同产出串行');
  const t = (title: string, description: string): DecompositionTemplate => ({ title, description, acceptance_criteria: 'x' });

  // ① 只给描述、不写文件名的三个兄弟（真事故形状）
  const batch1 = [
    t('基线固证', '在 plans/ 下新建方案文件（如 plans/基线.md），盘点目录。'),
    t('可行性调研', '将调研结果整理为对比表写入 plans/ 方案文件的「可行性分析」章节。'),
    t('授权方案', '在 plans/ 方案文件中规划老人与家属授权链路。'),
  ];
  const outs1 = planOutputsOfBatch(batch1);
  eq(outs1[0], ['plans/基线.md'], 'D1 显式路径保留');
  eq(outs1[1], ['plans/基线.md'], 'D2 泛称归到整批唯一的显式路径');
  eq(outs1[2], ['plans/基线.md'], 'D3 第二个泛称同样归到该路径');
  const d1 = inferSubtaskDeps(batch1);
  eq(d1.templates[1]?.dependsOn, [1], 'D4 第二个兄弟依赖第一个');
  eq(d1.templates[2]?.dependsOn, [1, 2], 'D5 第三个兄弟依赖前两个');

  // ② 整批没有显式路径 ⇒ 泛称共用哨兵
  const batch2 = [
    t('方案甲', '在 plans/ 方案文件中规划甲。'),
    t('方案乙', '在 plans/ 方案文件中规划乙。'),
  ];
  eq(planOutputsOfBatch(batch2)[0], [UNNAMED_PLAN_OUTPUT], 'D6 无显式路径时用哨兵');
  eq(inferSubtaskDeps(batch2).templates[1]?.dependsOn, [1], 'D7 哨兵产出串行');

  // ③ 两个显式不同文件 ⇒ 不串行
  const batch3 = [
    t('方案甲', '写入 plans/甲.md 完成甲。'),
    t('方案乙', '写入 plans/乙.md 完成乙。'),
  ];
  eq(planOutputsOfBatch(batch3), [['plans/甲.md'], ['plans/乙.md']], 'D8 显式不同路径各自独立');
  eq(inferSubtaskDeps(batch3).templates[1]?.dependsOn, undefined, 'D9 显式不同路径不串行');

  // ④ 与 plans 无关的文档不套哨兵
  const batch4 = [t('报告', '写入 docs/report.md 完成报告。'), t('说明', '写入 README.md 补充说明。')];
  eq(planOutputsOfBatch(batch4), [['docs/report.md'], ['README.md']], 'D10 非 plans 文档不套哨兵');

  const prompt = buildDecomposePrompt('把一个规划拆成若干子任务');
  ok(prompt.includes('方案/文档类子任务必须在 description 里写出唯一产出文件路径'), 'D11 拆解提示词含唯一产出路径硬规则');

  const src = fs.readFileSync(path.join(root, 'apps/worker-ant-desktop/src/main/core/task-decompose.ts'), 'utf-8');
  ok(src.includes('planOutputsOfBatch(') && src.includes('UNNAMED_PLAN_OUTPUT'), 'D12 接线在册（推断走新真源）');
}

function sectionE(): void {
  console.log('\n【E】完成账不一致可见');
  eq(completionQualityInconsistency({ goal_achieved: false, goal_evidence: 'acceptance_passed_with_waivers' }),
    '完成账不一致：goal_evidence=acceptance_passed_with_waivers 但 goal_achieved=false（且未标 premature）——凭据与结论互相否认',
    'E1 真标本形状命中');
  eq(completionQualityInconsistency({ goal_achieved: true, goal_evidence: 'acceptance_passed_with_waivers' }), null, 'E2 一致账不命中');
  eq(completionQualityInconsistency({ goal_achieved: false, goal_evidence: 'score_only' }), null, 'E3 score_only 不命中');
  eq(completionQualityInconsistency({ goal_achieved: false, goal_evidence: 'acceptance_passed', premature: true }), null, 'E4 premature 不命中');
  eq(completionQualityInconsistency(null), null, 'E5 无账不命中');

  const src = fs.readFileSync(path.join(root, 'apps/worker-ant-desktop/src/main/core/tools/control-finalize.ts'), 'utf-8');
  ok(src.includes('completionQualityInconsistency(ctxJson.completion_quality)'), 'E6 finalize 已接一致性告警');
}

function sectionF(): void {
  console.log('\n【F】build 轮次与方案/脚本在册');
  const distDir = path.join(root, 'apps/worker-ant-desktop/dist');
  checkBuildPins(ok, fs.existsSync(distDir) ? { distDir } : {});
}

function main(): void {
  console.log(`\n=== ${SELF} 受控复跑开始 ===`);
  sectionBaseline();
  sectionA();
  sectionB();
  sectionC();
  sectionD();
  sectionE();
  sectionF();
  console.log(`\n=== ${SELF} 受控复跑结束 ===`);
  console.log(`通过: ${pass}  失败: ${fail}${fail + pass === 0 ? '  （0 断言）' : ''}`);
  console.log(`结果: pass=${pass} fail=${fail}`);
  if (fail > 0) process.exit(1);
}

main();
