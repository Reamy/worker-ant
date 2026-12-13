/**
 * zx_20261209_2 F6 受控回归：方案 → 实施任务的**候选裁决与跨格式判据抽取**。
 *
 * 病根（2026-12-09 实测，任务 33f3efdc 点「开始实施（7）」0 建出）：
 *   · 不同模型/不同轮次的方案文档，判据标签写成纯文本 `验收判据：`（03_里程碑拆分.md）或粗体
 *     `**验收判据**：`（定稿），旧解析器只认粗体 ⇒ 草稿判据抽取为空；
 *   · 多份候选只按「章节最长」裁决 ⇒ 草稿（2185 字）压过定稿（2168 字）⇒ S1 空判据被拒 ⇒
 *     S2–S6、S_final 因「前置未建」级联跳过 ⇒ 整批 0 任务。
 *
 * 纪律：直引生产纯函数；断言文案不含失败字形；`checkBuildPins(ok)`；不钉“只为下一轮”的字面量。
 */
import fs from 'node:fs';
import { checkBuildPins } from './lib/rr-pins.js';
import {
  buildPlanMilestoneBrief,
  extractMilestoneBrief,
  pickBestMilestoneBrief,
  type PlanMilestoneBrief,
} from '../apps/worker-ant-desktop/src/main/core/plan-milestone-brief.js';
import { planBatchTargets, compareMilestone, milestoneSortKey } from '../apps/worker-ant-desktop/renderer/src/lib/milestone-batch.js';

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

const CANDIDATE_NOTE = '核查口径：由评审人目检。'; // 不是任何已认的判据标签：用于复现“长草稿无判据”

function briefOf(markdown: string, ms: string, doc: string): PlanMilestoneBrief | null {
  return buildPlanMilestoneBrief({ planTitle: '测试方案', milestone: ms, markdown, docPath: `/repo/${doc}`, relDocPath: doc });
}

function groupPlainLabel(): void {
  console.log('\n【A】跨格式判据：纯文本标签（真标本 03_里程碑拆分.md 的写法）');
  const md = [
    '### S1 任务详情五状态卡',
    '',
    '目标：首屏可见状态关键字段。',
    '',
    '验收判据：',
    '1. `grep -rn StateMatrixCard` 命中 >= 2 处；',
    '2. `pnpm --filter @worker-ant/desktop-renderer typecheck` 退出码 0。',
    '',
    '依赖：无前序里程碑（链起点）。',
  ].join('\n');
  const parts = extractMilestoneBrief(md, 'S1');
  ok(!!parts, 'A1 纯文本标签章节可命中');
  ok(!!parts && parts.acceptance.includes('StateMatrixCard') && parts.acceptance.includes('typecheck'),
    'A2 纯文本 `验收判据：` 下的编号列表被收进判据', parts?.acceptance ?? '');
  eq(parts?.acceptanceSource, 'plain', 'A3 判据来源标记为 plain');
  eq(parts?.dependsOn, [], 'A4 `依赖：无前序…` 解析为空依赖');
}

function groupEnglishDoD(): void {
  console.log('\n【B】跨格式判据：英文 Definition of Done / Depends on');
  const md = [
    '### M2 验收判卷一处真源',
    '',
    'Definition of Done:',
    '- `pnpm test` exits 0;',
    '- grep finds exactly one implementation.',
    '',
    'Depends on: M1',
  ].join('\n');
  const parts = extractMilestoneBrief(md, 'M2');
  ok(!!parts, 'B1 英文标签章节可命中');
  ok(!!parts && parts.acceptance.includes('exits 0'), 'B2 `Definition of Done:` 被识别为判据', parts?.acceptance ?? '');
  eq(parts?.dependsOn, ['M1'], 'B3 `Depends on: M1` 被识别为依赖');
}

function groupDependencyLabels(): void {
  console.log('\n【C】依赖标签扩形：`前置：`');
  const md = [
    '### S3 注入分槽',
    '',
    '**验收判据**：',
    '- grep INJECTION_SLOTS 命中。',
    '',
    '前置：S2（串行链闸）。',
  ].join('\n');
  const parts = extractMilestoneBrief(md, 'S3');
  eq(parts?.dependsOn, ['S2'], 'C1 `前置：S2` 被识别为依赖');
}

function groupCandidateMasking(): void {
  console.log('\n【D】候选裁决：长草稿无判据不得压过短定稿有判据');
  const longNoAcceptance = [
    '### S1 任务详情五状态卡',
    '',
    ...Array.from({ length: 40 }, (_, i) => `补充说明第 ${i + 1} 行：这一行让草稿比定稿更长，但没有可机检判据。`),
    '',
    CANDIDATE_NOTE,
  ].join('\n');
  const shortWithAcceptance = [
    '### S1 任务详情五状态卡',
    '',
    '**验收判据**：',
    '- `grep -rn StateMatrixCard` 命中 >= 2 处。',
  ].join('\n');
  const longBrief = briefOf(longNoAcceptance, 'S1', 'draft.md')!;
  const shortBrief = briefOf(shortWithAcceptance, 'S1', 'final.md')!;
  ok(longBrief.description.length > shortBrief.description.length, 'D1 夹具形态：无判据草稿确实更长',
    `${longBrief.description.length} vs ${shortBrief.description.length}`);
  ok(!String(longBrief.acceptance).trim(), 'D2 夹具形态：长草稿判据为空');
  const picked = pickBestMilestoneBrief([longBrief, shortBrief])!;
  eq(picked.docPath, '/repo/final.md', 'D3 裁决取有判据的短定稿，而非最长草稿');
  ok(String(picked.acceptance).trim().length > 0, 'D4 被裁决候选判据非空');
}

function groupFieldFallback(): void {
  console.log('\n【E】字段级回退：判据取 A、依赖从 B 补');
  const a = briefOf([
    '### S2 导航组级折叠',
    '',
    '**验收判据**：',
    '- key 落 settingsStore。',
  ].join('\n'), 'S2', 'a.md')!;
  const b = briefOf([
    '### S2 导航组级折叠',
    '',
    '依赖：S1（串行）。',
  ].join('\n'), 'S2', 'b.md')!;
  const picked = pickBestMilestoneBrief([a, b])!;
  eq(picked.docPath, '/repo/a.md', 'E1 判据可用者优先');
  eq(picked.dependsOn, ['S1'], 'E2 依赖从另一候选补齐');
}

function groupTopLevelPreference(): void {
  console.log('\n【G】同档内顶层终稿优先于子目录草稿');
  const finalDoc = briefOf([
    '### S1 任务详情五状态卡',
    '',
    '**验收判据**：',
    '- grep StateMatrixCard 命中 >= 2。',
  ].join('\n'), 'S1', 'plans/improve/round.md')!;
  const draftDoc = briefOf([
    '### S1 任务详情五状态卡',
    '',
    '**验收判据**：',
    '- grep StateMatrixCard 命中 >= 2。',
    '',
    ...Array.from({ length: 30 }, (_, i) => `草稿补充第 ${i + 1} 行（更长，但不应压过终稿）。`),
  ].join('\n'), 'S1', 'plans/improve/round/draft.md')!;
  ok(draftDoc.description.length > finalDoc.description.length, 'G1 夹具形态：草稿更长');
  const picked = pickBestMilestoneBrief([draftDoc, finalDoc], { isPreferred: (c) => !c.docPath.includes('/round/') })!;
  eq(picked.docPath, '/repo/plans/improve/round.md', 'G2 同档内取顶层终稿，而非更长草稿');
}

function groupRealIncident(): void {
  console.log('\n【F】本次真文档复现（在场时）：7 枚里程碑均有可用判据');
  const finalDoc = 'plans/improve/zx_20261209_1.md';
  const draftDoc = 'plans/improve/zx_20261209_1/03_里程碑拆分.md';
  if (!fs.existsSync(finalDoc) || !fs.existsSync(draftDoc)) {
    console.log(`  · 标本不在当前树（${finalDoc} / ${draftDoc}），仅由 A–E 夹具覆盖`);
    return;
  }
  const docs = [finalDoc, draftDoc].map((p) => ({ path: p, md: fs.readFileSync(p, 'utf-8') }));
  for (const ms of ['S1', 'S2', 'S3', 'S4', 'S5', 'S6', 'S_final']) {
    const candidates = docs
      .map((d) => buildPlanMilestoneBrief({ planTitle: '20261209_1', milestone: ms, markdown: d.md, docPath: `/repo/${d.path}`, relDocPath: d.path }))
      .filter((x): x is PlanMilestoneBrief => !!x);
    const picked = pickBestMilestoneBrief(candidates, { isPreferred: (c) => c.docPath.endsWith(`/${finalDoc}`) });
    ok(!!picked && String(picked.acceptance).trim().length > 0, `F-${ms} 有可用判据`,
      picked ? `${picked.docPath} 判据 ${String(picked.acceptance).length} 字（来源 ${picked.acceptanceSource || '空'}）` : '无候选');
    // 本次事故的核心：S1 不得再被 03 草稿遮住 ⇒ 终稿优先后必须取定稿。
    if (ms === 'S1') ok(!!picked && picked.docPath.endsWith(`/${finalDoc}`), 'F-S1 优先取顶层定稿（不被子目录草稿遮蔽）',
      picked?.docPath ?? '无候选');
  }
}

function groupFinalLast(): void {
  console.log('\n【H】收口里程碑排序：S_final 排在同前缀最后（批量不再先跑收口单）');
  ok(milestoneSortKey('S_final') !== null, 'H1 S_final 有排序键（不再落到 localeCompare）');
  ok(compareMilestone('S_final', 'S1') > 0 && compareMilestone('S_final', 'S6') > 0, 'H2 S_final 排在 S1/S6 之后');
  eq(milestoneSortKey('不是号'), null, 'H3 非字母数字号仍为 null（不误收）');
  const rows = ['S1', 'S2', 'S3', 'S4', 'S5', 'S6', 'S_final'].map((m) => ({ milestone: m, status: 'pending', implemented_by_task_id: null }));
  eq(planBatchTargets(rows), ['S1', 'S2', 'S3', 'S4', 'S5', 'S6', 'S_final'], 'H4 批量目标顺序：收口单最后');
  // 模拟批量：按目标顺序逐条判前置是否已建；收口单必须在前 6 条建完后才处理。
  const impl = new Map<string, string>();
  const created: string[] = [];
  const skipped: string[] = [];
  for (const m of planBatchTargets(rows)) {
    const num = /^S(\d+)$/.exec(m)?.[1];
    const deps = m === 'S_final'
      ? ['S1', 'S2', 'S3', 'S4', 'S5', 'S6']
      : (num && Number(num) > 1 ? [`S${Number(num) - 1}`] : []);
    const missing = deps.filter((d) => !impl.has(d));
    if (missing.length > 0) { skipped.push(`${m}: 缺 ${missing.join('、')}`); continue; }
    impl.set(m, `${m}-id`);
    created.push(m);
  }
  eq(skipped, [], 'H5 批量模拟无跳过（旧排序下 S_final 会因前置未建被跳过）');
  ok(created.includes('S_final'), 'H6 S_final 被建出');
}

function main(): void {
  checkBuildPins(ok);
  groupPlainLabel();
  groupEnglishDoD();
  groupDependencyLabels();
  groupCandidateMasking();
  groupFieldFallback();
  groupTopLevelPreference();
  groupRealIncident();
  groupFinalLast();
  console.log(`\n汇总：${pass} 通过 / ${fail} 失败`);
  if (fail > 0) process.exit(1);
}

main();
