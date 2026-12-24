// zx_20261217_2 S4 受控回归：评价标准卡接入执行链与自我改进闭环（先影子后硬闸）。
//
// 覆盖（直跑真实现，不 mock 业务逻辑）：
//   · A 确定性：同一份证据输入 ⇒ 五维子分与总分两次运行逐字相同；模块零时钟/零随机；
//   · B 影子模式（开关 off）：`assessCompletionQuality` 的既有质量分与 CAP 压降与改动前基线**逐字一致**，
//       同时旁挂落账 `context_json.quality_rubric = { version, dims, total, band, coverage }`；
//   · C 开关 on：总分来自 rubric（`min(95, total)`），CAP0–CAP3 压降仍生效；形态未知/缺必需维度不改分；
//   · D 采纳闸按维度校验：有 rubric 版本而 `before_after` 无维度前后值 ⇒ `missing_before_after`；
//       有维度前后值 ⇒ 放行；旧格式自由文本（无 rubric 版本）仍可通过；
//   · E 端到端：低分任务 ⇒ 带 `rubric_gap` 的提案 ⇒ 立项 ⇒ 补齐四件 ⇒ 采纳 ⇒ 复评总分上升；
//       缺反例不许立项（`missing_counter_evidence`）；
//   · F 开关三件齐：后端 `readBoolSettingDefaultOff` 读口 + `BOOL_SETTING_KEYS` 在册 + `SettingsPage`
//       读写口逐字在册；详情页五维小表与「未按标准卡评分」兜底文案在册；执行体行数棘轮仍守。
import fs from 'node:fs';
import path from 'node:path';
import { initDatabase } from '../apps/worker-ant-desktop/src/main/database.js';
import { assessCompletionQuality } from '../apps/worker-ant-desktop/src/main/core/agent-executor.js';
import { RUBRIC_DIMENSIONS, RUBRIC_DIMENSION_SPECS, RUBRIC_VERSION } from '../apps/worker-ant-desktop/src/main/core/eval-rubric.js';
import {
  QUALITY_RUBRIC_SETTING_KEY,
  QUALITY_RUBRIC_CONTEXT_KEY,
  qualityRubricEnabled,
  rubricDimsFromEvidence,
  buildQualityRubricRecord,
  applyQualityRubric,
  readQualityRubricRecord,
  rubricGapOf,
  parseRubricGap,
  formatRubricGapLine,
  readRubricGapForLowTasks,
  type QualityRubricEvidence,
} from '../apps/worker-ant-desktop/src/main/core/quality-rubric-chain.js';
import { BOOL_SETTING_KEYS } from '../apps/worker-ant-desktop/src/main/core/settings-bool.js';
import {
  judgeAdoption,
  parseDimBeforeAfter,
  formatDimBeforeAfter,
  formatAccountBlock,
  parseAccountBlock,
  type ImprovementAccount,
} from '../apps/worker-ant-desktop/src/main/core/improvement-ledger.js';
import { buildImprovementCards, createImprovementTaskFromCard } from '../apps/worker-ant-desktop/src/main/core/improvement-cards.js';
import { generateQualityLowProposals } from '../apps/worker-ant-desktop/src/main/core/self-evolve-scan.js';
import { recordProposal } from '../apps/worker-ant-desktop/src/main/core/self-evolve.js';

import { installTaskDetailSourceRedirect } from './lib/task-detail-src.js';
installTaskDetailSourceRedirect();

let pass = 0;
let fail = 0;
function ok(cond: boolean, label: string, detail?: string): void {
  if (cond) {
    pass += 1;
    console.log(`  ok ${label}${detail ? ` — ${detail}` : ''}`);
  } else {
    fail += 1;
    console.error(`  FAIL ${label}${detail ? ` — ${detail}` : ''}`);
  }
}
function eq(actual: unknown, expect: unknown, label: string): void {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expect);
  ok(a === e, label, `${a} vs ${e}`);
}

const ROOT = path.join(__dirname, '..');
const readSrc = (rel: string): string => fs.readFileSync(path.join(ROOT, rel), 'utf-8');
const CHAIN_SRC = readSrc('apps/worker-ant-desktop/src/main/core/quality-rubric-chain.ts');
const SETTINGS_PAGE = readSrc('apps/worker-ant-desktop/renderer/src/pages/SettingsPage.tsx');
const SERVICE_SECTION = readSrc('apps/worker-ant-desktop/renderer/src/components/settings/ServiceSection.tsx');
const SETTINGS_BOOL = readSrc('apps/worker-ant-desktop/src/main/core/settings-bool.ts');
const DETAIL_PAGE = readSrc('apps/worker-ant-desktop/renderer/src/pages/TaskDetailPage.tsx');
const RUBRIC_CARD = readSrc('apps/worker-ant-desktop/renderer/src/components/task/TaskRubricCard.tsx');
const EXEC_SRC = readSrc('apps/worker-ant-desktop/src/main/core/agent-executor.ts');

// ─────────────────────────────────────────────────────────────
// 夹具（与改动前基线采集脚本同一份证据输入）

interface Fixture {
  tag: string;
  archetype: string;
  steps: number;
  tokens: number;
  budget: number;
  maxSteps: number;
  deliverableBytes: number;
  assistantConvs: number;
  toolWrite: boolean;
  acceptance?: { total: number; passed: number; failed: number };
  runArtifacts?: { mutations: number; newDeliverables: number };
  quality?: string;
}

/** 改动前（无 rubric 钩子）实跑采得的基线：off 开关时必须逐字一致。 */
const BASELINE: Record<string, { score: number; feedback: string }> = {
  good: { score: 95, feedback: '质量: excellent (本任务登记1条(1KB), 4步, 1K tokens)' },
  acceptance_failed: { score: 45, feedback: '质量: acceptable (本任务登记1条(1KB), 4步, 1K tokens [验收未通过，评分压降<60])' },
  no_output: { score: 45, feedback: '质量: acceptable (本任务登记0条, 6步, 1K tokens [无真实产出证据，评分压降<60] [本轮无新增产出，评分压降<60])' },
  mid: { score: 90, feedback: '质量: excellent (本任务登记1条(1KB), 8步, 60K tokens)' },
};

const FIXTURES: Fixture[] = [
  { tag: 'good', archetype: 'code', steps: 4, tokens: 1000, budget: 100000, maxSteps: 50, deliverableBytes: 1200, assistantConvs: 3, toolWrite: true, acceptance: { total: 3, passed: 3, failed: 0 }, runArtifacts: { mutations: 1, newDeliverables: 1 } },
  { tag: 'acceptance_failed', archetype: 'code', steps: 4, tokens: 1000, budget: 100000, maxSteps: 50, deliverableBytes: 1200, assistantConvs: 3, toolWrite: true, acceptance: { total: 3, passed: 1, failed: 2 }, runArtifacts: { mutations: 1, newDeliverables: 1 } },
  { tag: 'no_output', archetype: 'code', steps: 6, tokens: 1000, budget: 100000, maxSteps: 50, deliverableBytes: 0, assistantConvs: 2, toolWrite: false, runArtifacts: { mutations: 0, newDeliverables: 0 } },
  { tag: 'mid', archetype: 'code', steps: 8, tokens: 60000, budget: 100000, maxSteps: 50, deliverableBytes: 1200, assistantConvs: 2, toolWrite: true, runArtifacts: { mutations: 1, newDeliverables: 1 } },
];

interface FixtureRunResult {
  res: { score: number; feedback: string };
  record: ReturnType<typeof readQualityRubricRecord>;
  rawCtx: Record<string, unknown>;
}

function runFixture(f: Fixture): FixtureRunResult {
  const dir = fs.mkdtempSync(path.join(ROOT, 'data', `tmp_s4_rr_${f.tag}_`));
  const db = initDatabase(dir) as any;
  db.prepare("INSERT INTO wa_projects (id, name, status) VALUES ('p1', 'S4 标准卡回归项目', 'active')").run();
  const ctx: Record<string, unknown> = {};
  if (f.acceptance) {
    ctx.acceptance_check = {
      checked_at: '2026-12-17T00:00:00.000Z',
      criteria_total: f.acceptance.total,
      passed_total: f.acceptance.passed,
      failed: Array.from({ length: f.acceptance.failed }, (_, i) => ({ criterion: `c${i}`, passed: false, reason: 'no' })),
    };
  }
  db.prepare("INSERT INTO wa_tasks (id, project_id, title, description, status, context_json) VALUES ('t1', 'p1', 't', 'd', 'completed', ?)")
    .run(JSON.stringify(ctx));
  if (f.quality !== undefined) {
    db.prepare("INSERT INTO wa_settings (key, value) VALUES ('engine.quality_rubric', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(f.quality);
  }
  if (f.deliverableBytes > 0) {
    const fp = path.join(dir, 'out.md');
    fs.writeFileSync(fp, 'x'.repeat(f.deliverableBytes));
    db.prepare("INSERT INTO wa_deliverables (id, task_id, project_id, type, name, file_path, status) VALUES ('d1', 't1', 'p1', 'doc', 'out', ?, 'completed')").run(fp);
  }
  if (f.toolWrite) {
    db.prepare("INSERT INTO wa_task_conversations (id, task_id, role, content) VALUES ('c-tool', 't1', 'tool', ?)")
      .run('[write_file]\n{"ok":true,"path":"out.md"}');
  }
  for (let i = 0; i < f.assistantConvs; i += 1) {
    db.prepare("INSERT INTO wa_task_conversations (id, task_id, role, content) VALUES (?, 't1', 'assistant', 'ok')").run(`c-a-${i}`);
  }
  const res = assessCompletionQuality(db, 't1', f.steps, f.tokens, f.budget, f.maxSteps, dir, f.archetype, f.runArtifacts);
  let rawCtx: Record<string, unknown> = {};
  try {
    rawCtx = JSON.parse((db.prepare('SELECT context_json FROM wa_tasks WHERE id = ?').get('t1') as { context_json?: string })?.context_json || '{}');
  } catch { rawCtx = {}; }
  try { db.exec('PRAGMA foreign_keys = OFF'); } catch { /* ignore */ }
  try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ }
  return { res, record: readQualityRubricRecord(rawCtx), rawCtx };
}

/** 与夹具同一份证据输入（纯函数侧，用于确定性比对）。 */
function evidenceOf(f: Fixture): QualityRubricEvidence {
  return {
    archetype: f.archetype,
    deliverableCount: f.deliverableBytes > 0 ? 1 : 0,
    deliverableSize: f.deliverableBytes,
    conversations: f.assistantConvs,
    stepCount: f.steps,
    tokensUsed: f.tokens,
    budgetTokens: f.budget,
    maxSteps: f.maxSteps,
    wasPremature: f.maxSteps > 0 && f.steps >= f.maxSteps - 2,
    acceptance: f.acceptance ? { criteriaTotal: f.acceptance.total, passedTotal: f.acceptance.passed, failed: f.acceptance.failed } : null,
    runMutations: f.runArtifacts?.mutations ?? null,
    newDeliverables: f.runArtifacts?.newDeliverables ?? null,
  };
}

// ─────────────────────────────────────────────────────────────
function sectionA(): void {
  console.log('\n=== A 确定性：同一份证据输入 ⇒ 两次运行逐字相同 ===');
  const ev = evidenceOf(FIXTURES[0]);
  const d1 = rubricDimsFromEvidence(ev);
  const d2 = rubricDimsFromEvidence(evidenceOf(FIXTURES[0]));
  eq(d1, d2, 'A-1 五维子分两次运行逐字相同');
  const r1 = buildQualityRubricRecord(ev);
  const r2 = buildQualityRubricRecord(evidenceOf(FIXTURES[0]));
  eq(r1, r2, 'A-2 落账记录两次运行逐字相同');
  ok(!!r1 && r1.total !== null, 'A-3 全证据 ⇒ 总分非空', JSON.stringify(r1?.total));
  eq(Object.keys(r1 ?? {}).sort(), ['band', 'coverage', 'dims', 'total', 'version'], 'A-4 落账记录恰五键（version/dims/total/band/coverage）');
  eq(r1?.version, RUBRIC_VERSION, 'A-5 记录带标准卡版本号');
  eq(Object.keys(r1?.dims ?? {}).sort(), [...RUBRIC_DIMENSIONS].sort(), 'A-6 dims 五维齐全（顺序无关）');
  ok(RUBRIC_DIMENSIONS.every((id) => {
    const v = d1[id];
    return typeof v === 'number' && v >= 0 && v <= 100;
  }), 'A-7 每维子分落在 0–100');
  eq(buildQualityRubricRecord({ ...ev, archetype: 'not-a-archetype' }), null, 'A-8 形态未知 ⇒ null（不编分）');
  const zeroStep = buildQualityRubricRecord({ ...ev, stepCount: 0 });
  ok(!!zeroStep && zeroStep.dims.efficiency === null, 'A-9 0 步 = 未测量 ⇒ efficiency 记 null（不让「没跑」冒充高效）');
  ok(!!zeroStep && zeroStep.coverage < 1, 'A-10 缺非必需维度 ⇒ coverage < 1');
  ok(!/Date\.now|new Date\(|Math\.random|performance\.now/.test(CHAIN_SRC), 'A-11 桥接模块零时钟零随机（确定性）');
}

function sectionB(): void {
  console.log('\n=== B 影子模式（开关 off）：既有质量分与 CAP 压降逐字一致 ===');
  const allOff = FIXTURES.every((f) => {
    const d = fs.mkdtempSync(path.join(ROOT, 'data', 'tmp_s4_rr_sw_'));
    const db = initDatabase(d) as any;
    const off = qualityRubricEnabled(db);
    try { fs.rmSync(d, { recursive: true, force: true }); } catch { /* ignore */ }
    return off === false;
  });
  ok(allOff, 'B-1 未设该键 ⇒ 开关 off（缺省关，不是「缺省即开」）');

  for (const f of FIXTURES) {
    const out = runFixture({ ...f, quality: undefined });
    const base = BASELINE[f.tag]!;
    ok(out.res.score === base.score, `B-2 [${f.tag}] off 模式质量分与基线逐字一致`, `${out.res.score} vs ${base.score}`);
    ok(out.res.feedback === base.feedback, `B-3 [${f.tag}] off 模式 feedback（含 CAP 压降注记）与基线逐字一致`,
      `${JSON.stringify(out.res.feedback)}`);
    const rec = out.record;
    ok(!!rec, `B-4 [${f.tag}] 影子模式仍落账 quality_rubric`);
    ok(!!rec && rec.version === RUBRIC_VERSION && typeof rec.coverage === 'number', `B-5 [${f.tag}] 落账带版本与覆盖度`);
    const rawRec = (out.rawCtx[QUALITY_RUBRIC_CONTEXT_KEY] ?? null) as Record<string, unknown> | null;
    eq(Object.keys(rawRec ?? {}).sort(), ['band', 'coverage', 'dims', 'total', 'version'],
      `B-6 [${f.tag}] context_json.quality_rubric 恰五键`);
  }
  const failed = runFixture({ ...FIXTURES[1], quality: undefined });
  ok(failed.res.score === 45 && failed.res.feedback.includes('[验收未通过，评分压降<60]'),
    'B-7 CAP 压降在 off 模式仍生效（验收未通过 ⇒ 45）');
  const noOut = runFixture({ ...FIXTURES[2], quality: undefined });
  ok(noOut.res.score === 45 && noOut.res.feedback.includes('[无真实产出证据，评分压降<60]'),
    'B-8 CAP 压降在 off 模式仍生效（无真实产出证据 ⇒ 45）');
}

function sectionC(): void {
  console.log('\n=== C 开关 on：总分来自 rubric，且 CAP0–CAP3 压降仍生效 ===');
  const midOff = runFixture({ ...FIXTURES[3], quality: undefined });
  const midOn = runFixture({ ...FIXTURES[3], quality: 'true' });
  const total = midOn.record?.total ?? null;
  ok(total !== null, 'C-1 on 模式仍落账 rubric 总分', String(total));
  ok(midOn.res.score === Math.min(95, total ?? 0), 'C-2 on 模式质量分 = min(95, rubric 总分)',
    `${midOn.res.score} vs ${Math.min(95, total ?? 0)}`);
  ok(midOn.res.score !== midOff.res.score, 'C-3 on 与 off 分数不同（证明分数确实来自 rubric）',
    `${midOn.res.score} vs ${midOff.res.score}`);

  const capOn = runFixture({ ...FIXTURES[1], quality: 'true' });
  ok(capOn.res.score === 45, 'C-4 on 模式 CAP 压降仍生效（验收未通过 ⇒ ≤45）', String(capOn.res.score));
  ok(capOn.res.feedback.includes('[验收未通过，评分压降<60]'), 'C-5 on 模式 CAP 压降注记原样在');
  const capOnTotal = capOn.record?.total ?? null;
  ok(capOnTotal !== null && capOn.res.score === Math.min(95, capOnTotal, 45),
    'C-6 on 模式 = min(95, rubric 总分, CAP) ', `${capOn.res.score} vs min(95, ${capOnTotal}, 45)`);

  const noOutOn = runFixture({ ...FIXTURES[2], quality: 'true' });
  ok(noOutOn.res.score === 45 && noOutOn.res.feedback.includes('[无真实产出证据，评分压降<60]'),
    'C-7 on 模式无产出压降仍生效（CAP0–CAP3 未绕过）');

  // 直接调 applyQualityRubric：off 逐字返回原分；on 以 total 替换；形态未知不改分不落账
  const d = fs.mkdtempSync(path.join(ROOT, 'data', 'tmp_s4_rr_apply_'));
  const db = initDatabase(d) as any;
  try {
    db.prepare("INSERT INTO wa_projects (id, name, status) VALUES ('p1', 'S4', 'active')").run();
    db.prepare("INSERT INTO wa_tasks (id, project_id, title, description, status, context_json) VALUES ('t1', 'p1', 't', 'd', 'completed', '{}')").run();
    const ev = evidenceOf(FIXTURES[3]);
    const off = applyQualityRubric(db, 't1', 73, ev);
    ok(off.score === 73 && off.replaced === false, 'C-8 off 模式逐字返回基础分', JSON.stringify({ score: off.score, replaced: off.replaced }));
    db.prepare("INSERT INTO wa_settings (key, value) VALUES ('engine.quality_rubric', 'true') ON CONFLICT(key) DO UPDATE SET value = 'true'").run();
    const on = applyQualityRubric(db, 't1', 73, ev);
    ok(on.replaced === true && on.score === on.record?.total, 'C-9 on 模式以 rubric 总分替换基础分', `${on.score} vs ${on.record?.total}`);
    const bad = applyQualityRubric(db, 't1', 73, { ...ev, archetype: 'unknown-archetype' });
    ok(bad.score === 73 && bad.replaced === false && bad.record === null, 'C-10 形态未知 ⇒ 不改分、不落账（不编分）');
    const ctxAfter = JSON.parse((db.prepare('SELECT context_json FROM wa_tasks WHERE id = ?').get('t1') as { context_json?: string }).context_json || '{}');
    ok(!!readQualityRubricRecord(ctxAfter), 'C-11 标准卡记录落进 context_json（旁挂，不动 completion_quality）');
    ok(!('completion_quality' in ctxAfter), 'C-12 落账不触碰 completion_quality（既有账形状不变）');
  } finally {
    try { db.exec('PRAGMA foreign_keys = OFF'); } catch { /* ignore */ }
    try { fs.rmSync(d, { recursive: true, force: true }); } catch { /* ignore */ }
  }
}

function sectionD(): void {
  console.log('\n=== D 采纳闸按维度校验（兼容旧自由文本） ===');
  const full: ImprovementAccount = {
    expected_gain: '收口低分占比 -30%',
    impact_surface: 'core/agent-executor.ts（评分基础分来源）',
    shadow_verify: 'rr_zx_20261217_2_s4 off 对比基线',
    before_after: 'correctness: 62→78',
    rollback_point: 'git revert <sha>',
    evidence: 'scripts/rr_zx_20261217_2_s4.ts: B-2',
    observation_days: 7,
  };
  const legacy: ImprovementAccount = { ...full, before_after: '12s → 8s' };

  eq(parseDimBeforeAfter('correctness: 62→78'), [{ dim: 'correctness', before: 62, after: 78 }], 'D-1 解析单个维度前后值');
  eq(parseDimBeforeAfter('correctness: 62→78；completeness: 50→80').length, 2, 'D-2 解析多个维度前后值');
  eq(parseDimBeforeAfter('改善明显'), [], 'D-3 自由文本不被猜成维度（认不出就是认不出）');
  eq(parseDimBeforeAfter('unknown_dim: 1→2'), [], 'D-4 非标准卡维度不认');
  eq(parseDimBeforeAfter(formatDimBeforeAfter([{ dim: 'efficiency', before: 40, after: 75 }])),
    [{ dim: 'efficiency', before: 40, after: 75 }], 'D-5 format/parse 往返一致');

  const legacyPass = judgeAdoption(legacy);
  ok(legacyPass.allowed, 'D-6 旧格式自由文本（无 rubric 版本）仍可通过', legacyPass.text);
  const legacyPassWithRubricFlag = judgeAdoption(legacy, { rubricVersion: RUBRIC_VERSION });
  ok(!legacyPassWithRubricFlag.allowed && legacyPassWithRubricFlag.reasons.includes('missing_before_after'),
    'D-7 有 rubric 版本而 before_after 无维度前后值 ⇒ 拒（missing_before_after）',
    JSON.stringify(legacyPassWithRubricFlag.reasons));
  const accVersionField: ImprovementAccount = { ...legacy, rubric_version: RUBRIC_VERSION };
  const v2 = judgeAdoption(accVersionField);
  ok(!v2.allowed && v2.reasons.includes('missing_before_after'), 'D-8 版本写在账本字段上同样触发维度校验');
  const good = judgeAdoption(full, { rubricVersion: RUBRIC_VERSION });
  ok(good.allowed && good.reasons.length === 0, 'D-9 有维度前后值 + 四件齐 ⇒ 通过', good.text);
  const goodField = judgeAdoption({ ...full, rubric_version: RUBRIC_VERSION });
  ok(goodField.allowed, 'D-10 账本自带 rubric_version 且 before_after 有维度前后值 ⇒ 通过');
  const missingBefore = { ...full, before_after: '' };
  const v3 = judgeAdoption(missingBefore, { rubricVersion: RUBRIC_VERSION });
  ok(!v3.allowed && v3.reasons.includes('missing_before_after'), 'D-11 完全没填 before_after 仍报 missing_before_after（不重复计）');
  const fullText = formatAccountBlock(full);
  eq(judgeAdoption(parseAccountBlock(fullText), { rubricVersion: RUBRIC_VERSION }).allowed, true,
    'D-12 账本块格式化 → 解析 → 采纳闸往返一致');
}

function sectionE(): void {
  console.log('\n=== E 端到端：低分 → 带 rubric_gap 的提案 → 立项 → 补齐四件 → 采纳 → 复评上升 ===');
  const dir = fs.mkdtempSync(path.join(ROOT, 'data', 'tmp_s4_rr_e2e_'));
  const db = initDatabase(dir) as any;
  try {
    db.prepare("INSERT INTO wa_projects (id, name, status) VALUES ('p1', 'S4 端到端项目', 'active')").run();

    // ① 构造低分任务：证据差 ⇒ band=low
    const lowEv: QualityRubricEvidence = {
      archetype: 'code', deliverableCount: 1, deliverableSize: 100, conversations: 1, stepCount: 30,
      tokensUsed: 90000, budgetTokens: 100000, maxSteps: 50, wasPremature: true,
      acceptance: { criteriaTotal: 5, passedTotal: 1, failed: 4 }, runMutations: 0, newDeliverables: 1,
    };
    const lowRec = buildQualityRubricRecord(lowEv);
    ok(!!lowRec && lowRec.band === 'low', 'E-1 低分证据 ⇒ band=low', JSON.stringify({ total: lowRec?.total, band: lowRec?.band }));
    ok(!!lowRec && lowRec.total !== null && lowRec.total! < 60, 'E-2 低分总分 < 60', String(lowRec?.total));
    db.prepare(
      "INSERT INTO wa_tasks (id, project_id, title, description, status, quality_score, context_json, updated_at) " +
      "VALUES ('t-low', 'p1', '低分任务', 'd', 'completed', 40, ?, datetime('now'))",
    ).run(JSON.stringify({ quality_rubric: lowRec }));
    const gapFromRecord = rubricGapOf(lowRec, 'wa_tasks.t-low.context_json.quality_rubric');
    ok(!!gapFromRecord && gapFromRecord.dims.length > 0, 'E-3 band=low ⇒ 缺口（维度/得分/阈值/来源）',
      JSON.stringify(gapFromRecord?.dims?.map((x) => `${x.dim}:${x.score}<${x.threshold}`)));
    ok(!!gapFromRecord && gapFromRecord.dims.every((x) => x.threshold === RUBRIC_DIMENSION_SPECS[x.dim].bands.mid),
      'E-4 缺口阈值取该维 bands.mid（同源，不另写一份）');
    ok(rubricGapOf({ ...lowRec!, band: 'mid' }, 'x') === null, 'E-5 非低分带 ⇒ 不附缺口');

    const gapFromDb = readRubricGapForLowTasks(db, '2000-01-01 00:00:00', 60);
    ok(!!gapFromDb && gapFromDb.dims.length > 0 && gapFromDb.evidence.includes('t-low'),
      'E-6 从近期低分任务读回缺口（证据指针含任务 id）', gapFromDb?.evidence ?? 'null');

    // ② 自省扫描生成带 rubric_gap 的提案
    const scan = generateQualityLowProposals(db, { now: Date.now(), windowDays: 7, minCount: 1 });
    ok(scan.created.length === 1, 'E-7 低分扫描生成一条 pending 提案', JSON.stringify(scan.created));
    const pid = scan.created[0]!.proposalId;
    const pRow = db.prepare('SELECT * FROM wa_self_evolve_proposals WHERE id = ?').get(pid) as Record<string, unknown>;
    let payload: Record<string, unknown> = {};
    try { payload = JSON.parse(String(pRow.payload_json ?? '{}')); } catch { payload = {}; }
    const gap = parseRubricGap(payload.rubric_gap);
    ok(!!gap && gap.dims.length > 0, 'E-8 提案 payload 带 rubric_gap（形状可解析）', JSON.stringify(gap?.dims?.map((x) => x.dim)));
    ok(String(pRow.counter_evidence ?? '').trim().length > 0, 'E-9 提案自带反例原文（counter_evidence 非空）');
    ok(formatRubricGapLine(gap).includes('标准卡缺口'), 'E-10 缺口一句话文案同源');

    // ③ 卡片带 gap + 反例才能立项
    const cards = buildImprovementCards(db, {}).cards;
    const card = cards.find((c) => c.id === `proposal:${pid}`);
    ok(!!card && !!card.rubricGap && card.rubricGap.dims.length > 0, 'E-11 卡片带出 rubric_gap');
    ok(!!card && String(card.counterEvidence ?? '').trim().length > 0, 'E-12 卡片带出反例原文');
    const created = createImprovementTaskFromCard({ db, projectId: 'p1', cardId: `proposal:${pid}` });
    ok(created.ok && created.created, 'E-13 立项成功（根任务 pending）', JSON.stringify(created));
    if (!created.ok) return;
    const tRow = db.prepare('SELECT description, context_json, source, source_ref FROM wa_tasks WHERE id = ?').get(created.id) as Record<string, string>;
    ok(tRow.description.includes('标准卡缺口'), 'E-14 立项描述带缺口（补齐时知道补哪一维）');
    let tCtx: Record<string, unknown> = {};
    try { tCtx = JSON.parse(tRow.context_json || '{}'); } catch { tCtx = {}; }
    ok(!!parseRubricGap(tCtx.rubric_gap) && tCtx.rubric_version === (gap?.version ?? ''),
      'E-15 立项 context 落 rubric_gap + rubric_version');

    // 反例闸：无 counterEvidence 的带缺口提案不许立项
    const noCounter = recordProposal(db, {
      kind: 'rule', target: 'self_rules.quality_low_nocounter',
      payload: { text: '低分无缺口文本', rubric_gap: gap },
      source: 'quality_audit', requireCounter: false,
    });
    ok(noCounter.ok, 'E-16 夹具：无 counterEvidence 的带缺口提案已落库');
    if (noCounter.ok) {
      const rejected = createImprovementTaskFromCard({ db, projectId: 'p1', cardId: `proposal:${noCounter.id}` });
      ok(!rejected.ok && rejected.reason === 'missing_counter_evidence',
        'E-17 缺反例不许立项（missing_counter_evidence）', JSON.stringify(rejected));
    }

    // ④ 补齐四件（先用自由文本 ⇒ 被维度闸拒；再补维度前后值 ⇒ 放行）
    const accountBase = parseAccountBlock(tRow.description);
    const rubricVersion = typeof tCtx.rubric_version === 'string' ? tCtx.rubric_version : '';
    ok(judgeAdoption(accountBase, { rubricVersion }).allowed === false,
      'E-18 立项时的账本（待补占位读回为空）不可采纳');
    const filledFreeText: ImprovementAccount = {
      ...accountBase,
      expected_gain: '低分收口占比下降',
      impact_surface: 'core/quality-rubric-chain.ts',
      shadow_verify: 'rr_zx_20261217_2_s4 E 段',
      before_after: '总分 40 → 78',
      rollback_point: 'git revert HEAD',
      evidence: 'scripts/rr_zx_20261217_2_s4.ts: E-19',
      observation_days: 7,
    };
    const vFree = judgeAdoption(filledFreeText, { rubricVersion });
    ok(!vFree.allowed && vFree.reasons.includes('missing_before_after'),
      'E-19 补齐四件但 before_after 无维度前后值 ⇒ 仍被拒（missing_before_after）', JSON.stringify(vFree.reasons));
    const filled: ImprovementAccount = {
      ...filledFreeText,
      before_after: formatDimBeforeAfter([
        { dim: 'correctness', before: lowRec!.dims.correctness ?? 0, after: 100 },
        { dim: 'completeness', before: lowRec!.dims.completeness ?? 0, after: 90 },
      ]),
    };
    const vFilled = judgeAdoption(filled, { rubricVersion });
    ok(vFilled.allowed, 'E-20 按维度补齐四件 + 反例 ⇒ 采纳闸放行', vFilled.text);
    db.prepare("UPDATE wa_tasks SET status = 'completed', context_json = ? WHERE id = ?")
      .run(JSON.stringify({ ...tCtx, improvement_account: filled }), created.id);

    // ⑤ 复评：同一件任务补齐后证据变好 ⇒ rubric 总分上升
    const improvedEv: QualityRubricEvidence = {
      ...lowEv, deliverableCount: 2, deliverableSize: 1800, conversations: 4, stepCount: 4,
      tokensUsed: 5000, wasPremature: false, acceptance: { criteriaTotal: 5, passedTotal: 5, failed: 0 },
      runMutations: 3, newDeliverables: 2,
    };
    const improvedRec = buildQualityRubricRecord(improvedEv);
    ok(!!improvedRec && improvedRec.total !== null && improvedRec.total! > (lowRec!.total ?? 0),
      'E-21 复评总分上升', `${lowRec!.total} → ${improvedRec?.total}`);
    ok(!!improvedRec && improvedRec.band !== 'low', 'E-22 复评带别不再是 low', String(improvedRec?.band));
    ok(rubricGapOf(improvedRec, '复评') === null, 'E-23 复评不再产缺口（缺口随改善消失）');
  } finally {
    try { db.exec('PRAGMA foreign_keys = OFF'); } catch { /* ignore */ }
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ }
  }
}

function sectionF(): void {
  console.log('\n=== F 开关三件齐 + 详情页五维小表 + 行数棘轮 ===');
  ok(BOOL_SETTING_KEYS.includes('engine.quality_rubric'), 'F-1 键 engine.quality_rubric 在 BOOL_SETTING_KEYS 在册');
  const keyIdx = SETTINGS_BOOL.indexOf(`'${QUALITY_RUBRIC_SETTING_KEY}',`);
  ok(keyIdx > 0, 'F-2 白名单里确有该键字面量');
  const beforeKey = keyIdx > 0 ? SETTINGS_BOOL.slice(Math.max(0, keyIdx - 600), keyIdx) : '';
  ok(beforeKey.includes('缺省关') && beforeKey.includes('readBoolSettingDefaultOff'),
    'F-3 键注释注明缺省关族与 readBoolSettingDefaultOff 读口');
  ok(CHAIN_SRC.includes('readBoolSettingDefaultOff') && !CHAIN_SRC.includes('readBoolSetting('),
    'F-4 后端读口走 readBoolSettingDefaultOff（不是缺省即开的 readBoolSetting）');
  ok(EXEC_SRC.includes('applyQualityRubric(db, taskId, score'), 'F-5 assessCompletionQuality 旁挂 scoreRubric 桥接');
  eq((EXEC_SRC.match(/applyQualityRubric\(/g) ?? []).length, 1, 'F-6 执行体只有一处接入点');
  const execLines = EXEC_SRC.split('\n').length;
  ok(execLines < 4000, 'F-7 agent-executor 行数仍守 R-75a < 4000', `lines=${execLines}`);

  ok(SETTINGS_PAGE.includes(`boolSetting(all['${QUALITY_RUBRIC_SETTING_KEY}'])`),
    'F-8 SettingsPage 读口 boolSetting(all[\'engine.quality_rubric\']) 在册');
  ok(/saveSetting\([^\n]*'engine\.quality_rubric'/.test(SETTINGS_PAGE) && SETTINGS_PAGE.includes("invoke('settings:set', key, value)"),
    'F-9 SettingsPage 写口（经统一 settings:set 写口）在册');
  ok(SETTINGS_PAGE.includes('toggleQualityRubric'), 'F-10 SettingsPage 切换处理器在册');
  ok(SERVICE_SECTION.includes('<Switch on={p.qualityRubric} onToggle={p.toggleQualityRubric}'),
    'F-11 用户可见 Switch 在册');
  ok(SERVICE_SECTION.includes('评价标准卡') && SETTINGS_PAGE.includes('评价标准卡硬闸'),
    'F-12 中文文案在册（用户看得见）');
  ok(readSrc('apps/worker-ant-desktop/renderer/src/lib/settings-options.ts').includes(`'${QUALITY_RUBRIC_SETTING_KEY}'`),
    'F-13 EXPOSED_BOOL_KEYS 收录（三名单并集 == 白名单）');

  ok(DETAIL_PAGE.includes('<TaskRubricCard'), 'F-14 任务详情证据区接入五维小表');
  ok(RUBRIC_CARD.includes('未按标准卡评分') && RUBRIC_CARD.includes('不补 0、不编分'),
    'F-15 旧任务无标准卡账 ⇒ 如实显示「未按标准卡评分」（不补 0、不编分）');
  ok(RUBRIC_CARD.includes('维度') && RUBRIC_CARD.includes('得分') && RUBRIC_CARD.includes('阈值') && RUBRIC_CARD.includes('来源'),
    'F-16 小表四列齐（维度 / 得分 / 阈值 / 来源）');
  ok(RUBRIC_CARD.includes('RUBRIC_DIMENSION_SPECS'), 'F-17 阈值/来源引标准卡真源（不手抄第二份）');
}

sectionA();
sectionB();
sectionC();
sectionD();
sectionE();
sectionF();

console.log(`\n[rr_zx_20261217_2_s4] ${pass} passed, ${fail} failed`);
if (fail > 0) process.exit(1);
