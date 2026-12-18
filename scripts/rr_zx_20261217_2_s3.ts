// zx_20261217_2 S3 受控回归：评价标准卡——把「什么叫好」写成可衡量、可验证的指标。
//
// 覆盖（直跑真实现，不 mock 业务逻辑）：
//   · A 八形态与权重：形态集合与 `TaskArchetype`（ARCHETYPE_BUDGETS 键）逐项相等；
//       每套权重各和为 1、每维权重 > 0、键集 = RUBRIC_DIMENSIONS；
//   · B 五维定义：`metric` / `source` / `bands` 非空，`bands.high > bands.mid`；`required` 为布尔；
//       `RUBRIC_TOTAL_BANDS` 与 `QUALITY_BANDS` 严格相等（不另立第二套阈值），
//       `rubricBandOf` 与 `qualityBandOf` 边值逐点同判；
//   · C scoreRubric：全分/零分/缺必需维度（total:null + missing 分类）/
//       非必需缺失（coverage < 1 且按剩余权重归一，≠ 当 0 分压低）/ 越界夹取 / dimBands / 覆盖层改 required；
//   · D rubricFor 四级覆盖：任务 > 岗位 > 项目 > 全局；逐层回落全局缺省；逐字段合并；
//       权重覆盖后归一；非法阈值不生效；未知名形态抛出；
//   · E 存储键与纯函数 parseRubricOverride（字符串 JSON / 垃圾丢字段 / 非法 JSON ⇒ null）；
//   · F 静态口径：模块零 import、零 IO、零时钟；阈值只引 RUBRIC_TOTAL_BANDS，不硬编码数字分带。
import fs from 'node:fs';
import path from 'node:path';
import {
  RUBRIC_VERSION,
  RUBRIC_DIMENSIONS,
  RUBRIC_ARCHETYPES,
  RUBRIC_SOURCES,
  RUBRIC_DIMENSION_SPECS,
  RUBRIC_WEIGHTS,
  RUBRIC_TOTAL_BANDS,
  RUBRIC_SETTINGS_KEY,
  RUBRIC_PROJECT_CONTEXT_KEY,
  RUBRIC_POSITION_SETTINGS_PREFIX,
  rubricPositionSettingKey,
  rubricBandOf,
  rubricFor,
  scoreRubric,
  parseRubricOverride,
  type RubricBands,
  type RubricDimensionId,
} from '../apps/worker-ant-desktop/src/main/core/eval-rubric.js';
import { QUALITY_BANDS, qualityBandOf } from '../apps/worker-ant-desktop/src/main/core/quality-gate.js';
import { ARCHETYPE_BUDGETS } from '../apps/worker-ant-desktop/src/main/core/task-archetype.js';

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
const near = (a: number, b: number, eps = 1e-9): boolean => Math.abs(a - b) <= eps;
const sumWeights = (w: Record<string, number>): number =>
  Object.values(w).reduce((a, b) => a + b, 0);

const ROOT = path.join(__dirname, '..');
const RUBRIC_SRC = readSrc('apps/worker-ant-desktop/src/main/core/eval-rubric.ts');
function readSrc(rel: string): string {
  return fs.readFileSync(path.join(ROOT, rel), 'utf-8');
}

// ─────────────────────────────────────────────────────────────
// A｜八形态与权重：集合一致、每套和为 1
function sectionA(): void {
  console.log('\n=== A 八形态与权重（每套和为 1） ===');
  const truth = Object.keys(ARCHETYPE_BUDGETS).sort();
  eq([...RUBRIC_ARCHETYPES].sort(), truth, 'A-1 形态集合与 TaskArchetype（ARCHETYPE_BUDGETS 键）逐项相等');
  eq([...RUBRIC_ARCHETYPES].sort(), Object.keys(RUBRIC_WEIGHTS).sort(), 'A-2 RUBRIC_WEIGHTS 键集 = RUBRIC_ARCHETYPES');
  eq(RUBRIC_ARCHETYPES.length, 8, 'A-3 八形态');

  for (const arch of RUBRIC_ARCHETYPES) {
    const w = RUBRIC_WEIGHTS[arch];
    eq(Object.keys(w).sort(), [...RUBRIC_DIMENSIONS].sort(), `A-4 ${arch} 权重键集 = 五维`);
    const sum = sumWeights(w);
    ok(near(sum, 1, 1e-9), `A-5 ${arch} 权重和为 1`, `sum=${sum}`);
    ok(RUBRIC_DIMENSIONS.every((id) => w[id] > 0), `A-6 ${arch} 每维权重 > 0`, JSON.stringify(w));
  }
}

// ─────────────────────────────────────────────────────────────
// B｜五维定义 + 分带同源（不另立第二套阈值）
function sectionB(): void {
  console.log('\n=== B 五维定义（metric / source / bands 非空；high > mid） ===');
  eq([...RUBRIC_DIMENSIONS], ['correctness', 'completeness', 'traceability', 'efficiency', 'reliability'], 'B-1 五维顺序与取名');
  eq(RUBRIC_VERSION, '2026-12-17.1', 'B-2 版本号 = 2026-12-17.1');

  for (const id of RUBRIC_DIMENSIONS) {
    const spec = RUBRIC_DIMENSION_SPECS[id];
    ok(!!spec, `B-3 ${id} 有定义`);
    eq(spec.id, id, `B-4 ${id}.id 对齐`);
    ok(typeof spec.label === 'string' && spec.label.trim().length > 0, `B-5 ${id}.label 非空`, spec.label);
    ok(typeof spec.metric === 'string' && spec.metric.trim().length > 0, `B-6 ${id}.metric 非空`, spec.metric);
    ok(typeof spec.source === 'string' && spec.source.length > 0 && RUBRIC_SOURCES.includes(spec.source), `B-7 ${id}.source 合法非空`, spec.source);
    ok(typeof spec.how === 'string' && spec.how.trim().length > 0, `B-8 ${id}.how 非空`, spec.how);
    ok(typeof spec.required === 'boolean', `B-9 ${id}.required 是布尔`, String(spec.required));
    const b = spec.bands as RubricBands;
    ok(!!b && Number.isFinite(b.high) && Number.isFinite(b.mid), `B-10 ${id}.bands 非空且为有限数`, JSON.stringify(b));
    ok(b.high > b.mid, `B-11 ${id}.bands.high > bands.mid`, `${b.high} > ${b.mid}`);
    ok(b.high === QUALITY_BANDS.high && b.mid === QUALITY_BANDS.mid, `B-12 ${id}.bands 复用 QUALITY_BANDS 值`, `${b.high}/${b.mid}`);
  }
  ok(RUBRIC_DIMENSIONS.some((id) => RUBRIC_DIMENSION_SPECS[id].required), 'B-13 至少一个必需维度');
  ok(RUBRIC_DIMENSIONS.some((id) => !RUBRIC_DIMENSION_SPECS[id].required), 'B-14 至少一个非必需维度');

  eq(RUBRIC_TOTAL_BANDS, QUALITY_BANDS, 'B-15 RUBRIC_TOTAL_BANDS 与 QUALITY_BANDS 严格相等（零 import 纪律下的同值断言）');
  const samples: Array<number | null | undefined> = [100, 80, 79.9, 60, 59.9, 0, 59, 81, 79, undefined, null, NaN];
  const parity = samples.map((s) => [rubricBandOf(s), s != null && Number.isFinite(s) ? qualityBandOf(s) : null]);
  ok(parity.every(([a, b]) => a === b), 'B-16 rubricBandOf 与 qualityBandOf 边值逐点同判', JSON.stringify(parity));
  eq(rubricBandOf(95, { high: 90, mid: 70 }), 'high', 'B-17 rubricBandOf 可传自定义 bands（维度子分带用）');
  eq(rubricBandOf(75, { high: 90, mid: 70 }), 'mid', 'B-18 rubricBandOf 自定义 mid 带');
  eq(rubricBandOf(NaN), null, 'B-19 rubricBandOf 非有限数 ⇒ null（不读成低分）');
}

// ─────────────────────────────────────────────────────────────
// C｜scoreRubric：缺必需 ⇒ 不编分；缺非必需 ⇒ 归一
function sectionC(): void {
  console.log('\n=== C scoreRubric：缺维规则 ===');
  const full: Partial<Record<RubricDimensionId, number>> = {
    correctness: 100, completeness: 100, traceability: 100, efficiency: 100, reliability: 100,
  };
  const s1 = scoreRubric({ archetype: 'code', dims: full });
  eq(s1.total, 100, 'C-1 全维满分 ⇒ total=100');
  eq(s1.band, 'high', 'C-2 全维满分 ⇒ band=high');
  eq(s1.coverage, 1, 'C-3 全维满分 ⇒ coverage=1');
  eq(s1.missing, [], 'C-4 全维满分 ⇒ missing=[]');
  eq(s1.missingRequired, [], 'C-5 全维满分 ⇒ missingRequired=[]');
  eq(s1.version, RUBRIC_VERSION, 'C-6 分数带版本号');
  eq(s1.archetype, 'code', 'C-7 回显形态');

  const zeros: Partial<Record<RubricDimensionId, number>> = {
    correctness: 0, completeness: 0, traceability: 0, efficiency: 0, reliability: 0,
  };
  const s0 = scoreRubric({ archetype: 'code', dims: zeros });
  eq(s0.total, 0, 'C-8 全维零分 ⇒ total=0');
  eq(s0.band, 'low', 'C-9 全维零分 ⇒ band=low');

  // 缺必需维度（correctness）⇒ total:null 且 missing 列出所缺维度
  const missReq = scoreRubric({ archetype: 'code', dims: { completeness: 90, traceability: 90, efficiency: 90, reliability: 90 } });
  eq(missReq.total, null, 'C-10 缺必需维度 correctness ⇒ total=null（不编分）');
  eq(missReq.band, null, 'C-11 缺必需维度 ⇒ band=null');
  ok(missReq.missing.includes('correctness'), 'C-12 missing 列出所缺维度 correctness', JSON.stringify(missReq.missing));
  eq(missReq.missingRequired, ['correctness'], 'C-13 missingRequired 只列必需缺项');
  ok(missReq.coverage < 1, 'C-14 缺必需维度时 coverage 仍如实 < 1', String(missReq.coverage));

  const missTwo = scoreRubric({ archetype: 'document', dims: { traceability: 80, efficiency: 80, reliability: 80 } });
  eq(missTwo.total, null, 'C-15 缺两个必需维度 ⇒ total=null');
  eq(missTwo.missing, ['correctness', 'completeness'], 'C-16 missing 按 RUBRIC_DIMENSIONS 顺序列出两项');
  eq(missTwo.missingRequired, ['correctness', 'completeness'], 'C-17 missingRequired 两项');

  // 非必需缺失（efficiency）⇒ coverage < 1 且按剩余权重归一
  const codeW = RUBRIC_WEIGHTS.code;
  const dimsNoEff = { correctness: 90, completeness: 70, traceability: 80, reliability: 60 };
  const missOpt = scoreRubric({ archetype: 'code', dims: dimsNoEff });
  const remainW = codeW.correctness + codeW.completeness + codeW.traceability + codeW.reliability;
  const expectNorm = Math.round(((codeW.correctness * 90 + codeW.completeness * 70 + codeW.traceability * 80 + codeW.reliability * 60) / remainW) * 100) / 100;
  const expectAsZero = Math.round((codeW.correctness * 90 + codeW.completeness * 70 + codeW.traceability * 80 + codeW.reliability * 60)) / 100;
  ok(missOpt.coverage < 1, 'C-18 非必需缺失 efficiency ⇒ coverage < 1', String(missOpt.coverage));
  ok(near(missOpt.coverage, Math.round((remainW) * 10000) / 10000, 1e-4), 'C-19 coverage = 剩余权重/全部权重', `${missOpt.coverage} vs ${Math.round(remainW * 10000) / 10000}`);
  eq(missOpt.total, expectNorm, 'C-20 总分按剩余权重归一（不把缺测当 0 分）');
  ok(missOpt.total !== expectAsZero, 'C-21 归一后的总分 ≠「缺测当 0 分」压低的分数', `${missOpt.total} vs ${expectAsZero}`);
  eq(missOpt.missing, ['efficiency'], 'C-22 missing = [efficiency]（非必需缺项也如实列）');
  eq(missOpt.missingRequired, [], 'C-23 missingRequired 为空（无必需缺项）');
  ok(near(missOpt.total as number, 90 * codeW.correctness / remainW + 70 * codeW.completeness / remainW + 80 * codeW.traceability / remainW + 60 * codeW.reliability / remainW, 0.01), 'C-24 归一公式逐项复算一致');

  // null / undefined / NaN 一律算缺失
  const messy = scoreRubric({ archetype: 'code', dims: { correctness: 100, completeness: 100, traceability: null, efficiency: NaN, reliability: undefined } });
  eq(messy.missing, ['traceability', 'efficiency', 'reliability'], 'C-25 null/NaN/undefined 都算缺失');
  eq(messy.coverage, Math.round(((codeW.correctness + codeW.completeness)) * 10000) / 10000, 'C-26 缺非必需三维时 coverage 只计已采权重');
  eq(messy.total, 100, 'C-27 已采维度均满分 ⇒ 归一后仍为 100');

  // 全缺失
  const none = scoreRubric({ archetype: 'code', dims: {} });
  eq(none.total, null, 'C-28 全缺失 ⇒ total=null');
  eq(none.coverage, 0, 'C-29 全缺失 ⇒ coverage=0');
  eq(none.missing, [...RUBRIC_DIMENSIONS], 'C-30 全缺失 ⇒ missing=五维');

  // 越界夹取（0–100）
  const clampedHigh = scoreRubric({ archetype: 'code', dims: { ...full, correctness: 150 } });
  eq(clampedHigh.total, 100, 'C-31 超过 100 的维度分夹到 100');
  const clampedLow = scoreRubric({ archetype: 'code', dims: { ...zeros, correctness: -20 } });
  ok(clampedLow.total === 0, 'C-32 负分夹到 0', String(clampedLow.total));

  // 子分带按各自 bands
  const mixed = scoreRubric({ archetype: 'code', dims: { correctness: 85, completeness: 65, traceability: 70, efficiency: 50, reliability: 90 } });
  eq(mixed.dimBands.correctness, 'high', 'C-33 正确性 85 ⇒ 子分带 high（≥80）');
  eq(mixed.dimBands.completeness, 'mid', 'C-34 完整性 65 ⇒ 子分带 mid（60–79）');
  eq(mixed.dimBands.efficiency, 'low', 'C-35 效率 50 ⇒ 子分带 low（<60）');

  // 加权总分与 band 的关系
  const codeMid = scoreRubric({ archetype: 'code', dims: full });
  eq(codeMid.band, 'high', 'C-36 100 分落 high');
  const lowScore = scoreRubric({ archetype: 'code', dims: { correctness: 50, completeness: 50, traceability: 50, efficiency: 50, reliability: 50 } });
  eq(lowScore.total, 50, 'C-37 全 50 分 ⇒ total=50（权重和为 1）');
  eq(lowScore.band, 'low', 'C-38 total=50 ⇒ band=low');

  // 覆盖层把 correctness.required 改 false ⇒ 缺它不再「不编分」，而按剩余权重归一
  const relaxed = scoreRubric({
    archetype: 'code',
    dims: { completeness: 100, traceability: 100, efficiency: 100, reliability: 100 },
    overrides: { task: { dims: { correctness: { required: false } } } },
  });
  ok(relaxed.total !== null, 'C-39 覆盖层把 correctness.required 改 false ⇒ 缺它可给分', String(relaxed.total));
  ok(relaxed.coverage < 1, 'C-40 此时 coverage 仍 < 1', String(relaxed.coverage));

  // 传入已合并 rubric（避免重复合并）
  const rub = rubricFor('document');
  const viaRubric = scoreRubric({ archetype: 'document', dims: { correctness: 80, completeness: 80, traceability: 80, efficiency: 80, reliability: 80 }, rubric: rub });
  eq(viaRubric.total, 80, 'C-41 传入 rubric 时用该卡权重打分（全 80 ⇒ 80）');
  eq(viaRubric.band, 'high', 'C-42 80 分落 high（边界闭区间）');
}

// ─────────────────────────────────────────────────────────────
// D｜rubricFor：四级覆盖优先级（任务 > 岗位 > 项目 > 全局）
function sectionD(): void {
  console.log('\n=== D rubricFor：四级覆盖（任务 > 岗位 > 项目 > 全局） ===');

  const base = rubricFor('code');
  eq(base.winningLayer, 'default', 'D-1 未覆盖 ⇒ winningLayer=default（回落全局缺省）');
  eq(base.appliedLayers, ['default'], 'D-2 未覆盖 ⇒ appliedLayers=[default]');
  eq(base.weights, RUBRIC_WEIGHTS.code, 'D-3 未覆盖 ⇒ 权重 = 内置 code 权重');
  eq(base.bands, RUBRIC_TOTAL_BANDS, 'D-4 未覆盖 ⇒ 总分带阈值 = RUBRIC_TOTAL_BANDS');
  eq(base.version, RUBRIC_VERSION, 'D-5 标准卡带版本');
  eq(base.dims.correctness.bands, RUBRIC_DIMENSION_SPECS.correctness.bands, 'D-6 未覆盖 ⇒ 维度定义 = 内置定义');

  // 返回值是深拷贝（改它不污染下一次）
  base.dims.correctness.bands.high = 1;
  base.weights.correctness = 0.99;
  const fresh = rubricFor('code');
  eq(fresh.dims.correctness.bands.high, 80, 'D-7 返回值深拷贝（改 dims 不污染内置）');
  eq(fresh.weights.correctness, RUBRIC_WEIGHTS.code.correctness, 'D-8 返回值深拷贝（改权重不污染内置）');

  const bandOverride = (high: number) => ({ dims: { correctness: { bands: { high } } } });
  // 四级各给不同阈值：任务 97 > 岗位 83 > 项目 86 ？⚠ 逐层「后者覆盖前者」，不比较大小
  const layers = {
    global: bandOverride(91),
    project: bandOverride(86),
    position: bandOverride(83),
    task: bandOverride(97),
  };
  const all = rubricFor('code', layers);
  eq(all.dims.correctness.bands.high, 97, 'D-9 四层齐 ⇒ 取任务层（任务最高优先级）');
  eq(all.dims.correctness.bands.mid, 60, 'D-10 未改的 bands.mid 保留上一层值（逐字段合并）');
  eq(all.dims.correctness.bands, { high: 97, mid: 60 }, 'D-11 任务层高阈值生效且 mid 原样保留');
  eq(all.winningLayer, 'task', 'D-12 winningLayer=task');
  eq(all.appliedLayers, ['default', 'global', 'project', 'position', 'task'], 'D-13 appliedLayers 按优先级升序记录');

  const noTask = rubricFor('code', { ...layers, task: null });
  eq(noTask.dims.correctness.bands.high, 83, 'D-14 去任务层 ⇒ 取岗位层（岗位 > 项目 > 全局）');
  eq(noTask.winningLayer, 'position', 'D-15 winningLayer=position');

  const onlyProject = rubricFor('code', { project: layers.project });
  eq(onlyProject.dims.correctness.bands.high, 86, 'D-16 仅项目层 ⇒ 取项目层');
  eq(onlyProject.winningLayer, 'project', 'D-17 winningLayer=project');

  const onlyGlobal = rubricFor('code', { global: layers.global });
  eq(onlyGlobal.dims.correctness.bands.high, 91, 'D-18 仅全局层 ⇒ 取全局层');
  eq(onlyGlobal.winningLayer, 'global', 'D-19 winningLayer=global');

  const empty = rubricFor('code', { global: null, project: null, position: null, task: null });
  eq(empty.dims.correctness.bands.high, 80, 'D-20 全 null ⇒ 回落全局缺省（80）');
  eq(empty.winningLayer, 'default', 'D-21 全 null ⇒ winningLayer=default');

  // 其他形态：未覆盖也各自回落该形态的内置权重
  const docDefault = rubricFor('document');
  eq(docDefault.weights, RUBRIC_WEIGHTS.document, 'D-22 document 未覆盖 ⇒ 用 document 内置权重');
  ok(docDefault.weights.completeness > docDefault.weights.correctness, 'D-23 document 权重侧重完整性（方案 §6.2）');

  // 逐字段合并：四层各改一侧字段，四侧都生效
  const fields = rubricFor('code', {
    global: { dims: { correctness: { metric: '全局改写的指标' } } },
    project: { dims: { correctness: { source: 'rr_run' } } },
    position: { dims: { correctness: { required: false } } },
    task: { dims: { correctness: { how: '任务层改写的计算口径' } } },
  });
  eq(fields.dims.correctness.metric, '全局改写的指标', 'D-24 全局层 metric 生效（未被后层覆盖）');
  eq(fields.dims.correctness.source, 'rr_run', 'D-25 项目层 source 生效');
  eq(fields.dims.correctness.required, false, 'D-26 岗位层 required 生效');
  eq(fields.dims.correctness.how, '任务层改写的计算口径', 'D-27 任务层 how 生效');
  eq(fields.dims.completeness, RUBRIC_DIMENSION_SPECS.completeness, 'D-28 未被覆盖的维度保持内置定义');

  // 权重覆盖 ⇒ 归一（保持和为 1，不改相对大小）
  const wOver = rubricFor('code', { task: { weights: { correctness: 0.5 } } });
  const sum = sumWeights(wOver.weights);
  ok(near(sum, 1, 1e-9), 'D-29 权重覆盖后合计归一到 1', String(sum));
  ok(wOver.weights.correctness > RUBRIC_WEIGHTS.code.correctness, 'D-30 任务层把 correctness 权重调高生效', String(wOver.weights.correctness));
  ok(
    near(wOver.weights.completeness / wOver.weights.traceability, RUBRIC_WEIGHTS.code.completeness / RUBRIC_WEIGHTS.code.traceability, 1e-9),
    'D-31 归一不改未被覆盖维度的相对比例',
  );
  eq(wOver.winningLayer, 'task', 'D-32 权重覆盖也记入 winningLayer');

  // 垃圾权重（全 0）⇒ 整体作废，回到基线权重
  const wZero = rubricFor('code', { task: { weights: { correctness: 0, completeness: 0, traceability: 0, efficiency: 0, reliability: 0 } } });
  eq(wZero.weights, RUBRIC_WEIGHTS.code, 'D-33 全 0 权重覆盖作废 ⇒ 回到基线权重');
  ok(near(sumWeights(wZero.weights), 1, 1e-9), 'D-34 作废后权重和仍为 1');

  // 非法阈值（high ≤ mid）不生效 ⇒ 保留上一层
  const badBands = rubricFor('code', { task: { dims: { correctness: { bands: { high: 50, mid: 60 } } } } });
  eq(badBands.dims.correctness.bands, { high: 80, mid: 60 }, 'D-35 非法阈值 high ≤ mid 不生效（保留上一层）');
  eq(badBands.winningLayer, 'default', 'D-36 只有非法字段的层不算生效');

  // 未知名形态 ⇒ 抛出（不编一套权重）
  let threw = false;
  try {
    rubricFor('not-an-archetype');
  } catch {
    threw = true;
  }
  ok(threw, 'D-37 未知名形态 ⇒ 抛出（不编分）');

  // 覆盖可改变 required 的语义在 scoreRubric 的体现（配合 C-39）
  const strictAgain = rubricFor('code');
  eq(strictAgain.dims.correctness.required, true, 'D-38 缺省下 correctness 仍是必需维度');
}

// ─────────────────────────────────────────────────────────────
// E｜存储键与 parseRubricOverride
function sectionE(): void {
  console.log('\n=== E 存储键（不建镜像表）与 parseRubricOverride ===');
  eq(RUBRIC_SETTINGS_KEY, 'quality.rubric.v1', 'E-1 全局键 = quality.rubric.v1');
  eq(RUBRIC_PROJECT_CONTEXT_KEY, 'quality_rubric', 'E-2 项目 context_json 键 = quality_rubric（单键 json_set）');
  eq(RUBRIC_POSITION_SETTINGS_PREFIX, 'quality.rubric.position.', 'E-3 岗位键前缀 = quality.rubric.position.');
  eq(rubricPositionSettingKey('pos-42'), 'quality.rubric.position.pos-42', 'E-4 rubricPositionSettingKey 拼键');

  eq(parseRubricOverride(''), null, 'E-5 空串 ⇒ null');
  eq(parseRubricOverride('{坏 JSON'), null, 'E-6 非法 JSON ⇒ null（不抛）');
  eq(parseRubricOverride(42), null, 'E-7 非对象 ⇒ null');
  eq(parseRubricOverride({ weights: {} }), null, 'E-8 无有效字段 ⇒ null');
  eq(parseRubricOverride({ unknown: 1 }), null, 'E-9 未知键全丢 ⇒ null');

  const parsed = parseRubricOverride({
    weights: { correctness: 0.5, bogus: 0.5, completeness: -1 },
    dims: {
      correctness: { metric: '  自定义指标  ', source: 'not-a-source', bands: { high: 92, mid: 61 }, required: false },
      completeness: { source: 'rr_run', bands: { high: 'x' } },
      bogus: { metric: 'x' },
    },
  });
  eq(parsed?.weights, { correctness: 0.5 }, 'E-10 weights 只认五维且非负（负数与未知维丢弃）');
  eq(
    [parsed?.dims?.correctness?.metric, parsed?.dims?.correctness?.bands, parsed?.dims?.correctness?.required, parsed?.dims?.correctness?.source],
    ['自定义指标', { high: 92, mid: 61 }, false, undefined],
    'E-11 dims.correctness 洗净（trim、丢弃非法 source）',
  );
  eq(parsed?.dims?.completeness, { source: 'rr_run' }, 'E-12 dims.completeness 只保留合法 source（非法 bands 丢弃）');
  ok(!parsed?.dims?.bogus, 'E-13 dims 未知维丢弃');

  // JSON 字符串形态（wa_settings.value / context_json 子键的真实来路）
  const fromJson = parseRubricOverride(JSON.stringify({ dims: { efficiency: { bands: { high: 88 } } } }));
  eq(fromJson?.dims?.efficiency?.bands, { high: 88 }, 'E-14 JSON 字符串入参可用');
  const applied = rubricFor('analysis', { task: fromJson });
  eq(applied.dims.efficiency.bands, { high: 88, mid: 60 }, 'E-15 parse 后的覆盖可直喂 rubricFor');
}

// ─────────────────────────────────────────────────────────────
// F｜静态口径：零 import / 零 IO / 零时钟 / 阈值不硬编码
function sectionF(): void {
  console.log('\n=== F 静态口径：零 import / 零 IO / 零时钟 ===');
  eq((RUBRIC_SRC.match(/^import\s/mg) ?? []).length, 0, 'F-1 eval-rubric.ts 零 import（纯函数，main/rr 双侧可直引）');
  ok(!/node:fs|node:path|electron|better-sqlite3|node:sqlite/.test(RUBRIC_SRC), 'F-2 eval-rubric.ts 零 IO / 零 electron / 零 sqlite');
  ok(!/Date\.now\s*\(|new Date\s*\(/.test(RUBRIC_SRC), 'F-3 eval-rubric.ts 零时钟');
  ok(!/process\.|console\./.test(RUBRIC_SRC), 'F-4 eval-rubric.ts 不碰 process / console（纯函数）');
  ok(!/bands:\s*\{\s*high:\s*\d/.test(RUBRIC_SRC), 'F-5 维度 bands 不硬编码数字（一律引 RUBRIC_TOTAL_BANDS）');
  ok(RUBRIC_SRC.includes("export const RUBRIC_DIMENSIONS"), 'F-6 导出 RUBRIC_DIMENSIONS');
  ok(RUBRIC_SRC.includes("export const RUBRIC_WEIGHTS"), 'F-7 导出 RUBRIC_WEIGHTS');
  ok(RUBRIC_SRC.includes("export const RUBRIC_VERSION"), 'F-8 导出 RUBRIC_VERSION');
  ok(RUBRIC_SRC.includes("export function scoreRubric"), 'F-9 导出 scoreRubric');
  ok(RUBRIC_SRC.includes("export function rubricFor"), 'F-10 导出 rubricFor');
  ok(!/CREATE TABLE|ALTER TABLE|INSERT INTO|UPDATE wa_/.test(RUBRIC_SRC), 'F-11 不建表不写库（不建镜像表）');

  // 形态集合真源对齐：rr 里用到的 ARCHETYPE_BUDGETS 与 RUBRIC_ARCHETYPES 必须同集（A-1 已断言，此处留痕）
  ok(Object.keys(ARCHETYPE_BUDGETS).length === 8, 'F-12 TaskArchetype 真源仍为八形态');
}

function main(): void {
  console.log('== zx_20261217_2 S3: 评价标准卡——把「什么叫好」写成可衡量、可验证的指标 ==');
  sectionA();
  sectionB();
  sectionC();
  sectionD();
  sectionE();
  sectionF();
  console.log(`\n[rr_zx_20261217_2_s3] ${pass} passed, ${fail} failed`);
  process.exitCode = fail === 0 ? 0 : 1;
}

void main();
