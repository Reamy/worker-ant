/**
 * zx_20261217_2 S3（管子·度量衡 / 康德·可公开讨论的标准）：**评价标准卡**——
 * 把「什么样的结果才算好」写成**可衡量、可验证、可版本化**的指标。
 *
 * 病根：质量分（0–100）与采纳闸（四件齐）都已存在，但「好」的定义仍藏在
 *   `agent-executor.ts` 的 `assessCompletionQuality` 隐式判据里——没有按任务类别可读、
 *   可复核的标准卡：同一个 95 分，对 code 与 conversation 意味着什么，没人说得清。
 *
 * 本模块只做**标准层**（方案 §6，纯新增、不改执行链）：
 *   ① `RUBRIC_DIMENSIONS`：五维（正确性 / 完整性 / 可追溯 / 效率 / 可靠性），
 *      每维写清 `metric`（指标定义）、`source`（取数来源）、`bands`（分带阈值）、
 *      `required`（缺失时是否「不编分」）、`how`（计算口径）；
 *   ② `RUBRIC_WEIGHTS`：八形态各一套权重，**每套和为 1**；
 *   ③ `scoreRubric({ archetype, dims })`：缺必需维度 ⇒ `total: null` + `missing`
 *      （**绝不编分**）；非必需维度缺失 ⇒ `coverage < 1`，总分按**剩余权重归一**；
 *   ④ `rubricFor(archetype, overrides)`：全局 < 项目 < 岗位 < 任务 四级覆盖合并，
 *      未覆盖时回落全局缺省（内置默认 + 全局层）；纯函数，谁传什么一目了然。
 *
 * 三条纪律：
 *   ① **零 import、零 IO、零时钟**（与 `quality-gate.ts` 同形；main / rr 双侧可直引）；
 *   ② **不另立第二套分带阈值**：`qualityBandOf` 仍是分带唯一真源，
 *      `RUBRIC_TOTAL_BANDS`（80 / 60）与 `QUALITY_BANDS` **同值**——零 import 纪律下
 *      不 import 常量，改由 rr 断言两者严格相等（改一处即红）；
 *   ③ **不建镜像表、不新增列**：存储键只导出常量/纯函数（见下 RUBRIC_SETTINGS_KEY 等），
 *      读写由 S4 在调用方完成——本模块不碰数据库。
 */

/** 标准卡版本（落账时随分携带：标准调整后旧账仍可追溯、可对比）。 */
export const RUBRIC_VERSION = '2026-12-17.1';

/** 五维（唯一真源，顺序即呈现顺序）。 */
export const RUBRIC_DIMENSIONS = [
  'correctness',
  'completeness',
  'traceability',
  'efficiency',
  'reliability',
] as const;

export type RubricDimensionId = (typeof RUBRIC_DIMENSIONS)[number];

/**
 * 八形态（与 `task-archetype.ts` 的 `TaskArchetype` 同集）。
 * 零 import 纪律下不引那边类型；rr 断言两边集合逐项相等（缺一即红）。
 */
export const RUBRIC_ARCHETYPES = [
  'code',
  'research',
  'document',
  'analysis',
  'configuration',
  'conversation',
  'ui',
  'design',
] as const;

export type RubricArchetype = (typeof RUBRIC_ARCHETYPES)[number];

/** 每维分数的**取数来源**（质料）：这张分数从哪条既有账上读。 */
export type RubricSource = 'acceptance' | 'event_log' | 'rr_run' | 'deliverable' | 'budget';

export const RUBRIC_SOURCES: readonly RubricSource[] = [
  'acceptance',
  'event_log',
  'rr_run',
  'deliverable',
  'budget',
];

/** 分带阈值（high > mid；0–100 分制）。 */
export interface RubricBands {
  high: number;
  mid: number;
}

export type RubricBandName = 'high' | 'mid' | 'low';

/** 单个维度的定义（形式 + 作用域）。 */
export interface RubricDimensionSpec {
  id: RubricDimensionId;
  label: string;
  /** 指标定义（这一维量的是什么，可复核）。 */
  metric: string;
  /** 取数来源（acceptance / event_log / rr_run / deliverable / budget）。 */
  source: RubricSource;
  /** 分带阈值：`>= high` 高带、`>= mid` 中带、其余低带。 */
  bands: RubricBands;
  /** 必需维度：缺失 ⇒ `total: null`（不编分）；非必需缺失 ⇒ 按剩余权重归一。 */
  required: boolean;
  /** 计算口径（怎么把原始数据算成 0–100 的子分）。 */
  how: string;
}

/**
 * 总分带阈值——与 `quality-gate.ts` 的 `QUALITY_BANDS` **同值**（80 / 60）。
 * `qualityBandOf` 仍是分带唯一真源；此处复制数值是零 import 纪律下的唯一折衷，
 * rr 断言 `RUBRIC_TOTAL_BANDS` 与 `QUALITY_BANDS` 严格相等（改一处即红）。
 */
export const RUBRIC_TOTAL_BANDS: RubricBands = { high: 80, mid: 60 };

/**
 * 分带（与 `qualityBandOf` 同判据）：`>= high` 高、`>= mid` 中、其余低；
 * 非有限数（未采集）返回 `null`——**不把缺数读成低分或中带**（缺键 ≠ 坏值）。
 */
export function rubricBandOf(
  score: number | null | undefined,
  bands: RubricBands = RUBRIC_TOTAL_BANDS,
): RubricBandName | null {
  if (score == null || !Number.isFinite(score)) return null;
  if (score >= bands.high) return 'high';
  if (score >= bands.mid) return 'mid';
  return 'low';
}

/**
 * 五维标准卡（唯一真源）。
 *
 * 必需与否的裁量：**正确性、完整性**为必需——结果不对、该做的没做完，就谈不上「好」，
 *   缺这两维宁可不给总分（不编分）；**可追溯、效率、可靠性**为可选——产出物登记、预算、
 *   事件日志在部分任务/早期阶段本就无账，缺测时如实降 `coverage` 并按剩余权重归一。
 *
 * `bands` 一律复用 `QUALITY_BANDS` 的 high/mid 值（80 / 60）——不另立第二套阈值。
 */
export const RUBRIC_DIMENSION_SPECS: Record<RubricDimensionId, RubricDimensionSpec> = {
  correctness: {
    id: 'correctness',
    label: '正确性',
    metric: '验收项通过率（通过项数 / 验收总项数 × 100）',
    source: 'acceptance',
    bands: { high: RUBRIC_TOTAL_BANDS.high, mid: RUBRIC_TOTAL_BANDS.mid },
    required: true,
    how: '取 acceptance-check 的逐项结论：通过项 / 总项 × 100；无验收项 ⇒ 该维缺失（不编分）',
  },
  completeness: {
    id: 'completeness',
    label: '完整性',
    metric: '验收项覆盖率（已交付覆盖的验收条目 / 任务验收总条目 × 100）',
    source: 'acceptance',
    bands: { high: RUBRIC_TOTAL_BANDS.high, mid: RUBRIC_TOTAL_BANDS.mid },
    required: true,
    how: '任务验收条目中被交付物逐条回应/覆盖的占比 × 100；条目缺失不按满覆盖计',
  },
  traceability: {
    id: 'traceability',
    label: '可追溯',
    metric: '产出物登记与证据锚点数（带 file:line / run id 锚点的结论占比 × 100）',
    source: 'deliverable',
    bands: { high: RUBRIC_TOTAL_BANDS.high, mid: RUBRIC_TOTAL_BANDS.mid },
    required: false,
    how: '已登记产出物数 + 结论中的证据锚点数，按验收承诺条数折算为 0–100 占比',
  },
  efficiency: {
    id: 'efficiency',
    label: '效率',
    metric: '步数与 token 相对预算比（预算内完成度 × 100）',
    source: 'budget',
    bands: { high: RUBRIC_TOTAL_BANDS.high, mid: RUBRIC_TOTAL_BANDS.mid },
    required: false,
    how: '实际步数 / 步数上限 与 实际 token / token 预算 取较大者，按「预算内」线性折算 0–100',
  },
  reliability: {
    id: 'reliability',
    label: '可靠性',
    metric: '重试 / 回滚 / 破坏性操作记录（无事故完成度 × 100）',
    source: 'event_log',
    bands: { high: RUBRIC_TOTAL_BANDS.high, mid: RUBRIC_TOTAL_BANDS.mid },
    required: false,
    how: '事件日志中的重试、回滚、失败终态与未经授权的破坏性操作按权重扣分，起始 100',
  },
};

/**
 * 八形态权重（每套和为 1；rr 断言）。
 *
 * 裁量依据（方案 §6.2）：`code` 重正确性 + 可靠性；`document` 重完整性 + 可追溯；
 * `analysis` 重正确性 + 效率；`conversation` 重效率 + 可靠性；`research` 重可追溯（证据锚点）；
 * `configuration` 重可靠性与正确性；`ui` 与 `code` 同侧重；`design` 重完整性与可追溯。
 */
export const RUBRIC_WEIGHTS: Record<RubricArchetype, Record<RubricDimensionId, number>> = {
  code: { correctness: 0.35, completeness: 0.15, traceability: 0.10, efficiency: 0.15, reliability: 0.25 },
  research: { correctness: 0.30, completeness: 0.20, traceability: 0.30, efficiency: 0.15, reliability: 0.05 },
  document: { correctness: 0.15, completeness: 0.35, traceability: 0.30, efficiency: 0.10, reliability: 0.10 },
  analysis: { correctness: 0.35, completeness: 0.15, traceability: 0.20, efficiency: 0.25, reliability: 0.05 },
  configuration: { correctness: 0.35, completeness: 0.15, traceability: 0.10, efficiency: 0.10, reliability: 0.30 },
  conversation: { correctness: 0.20, completeness: 0.10, traceability: 0.05, efficiency: 0.35, reliability: 0.30 },
  ui: { correctness: 0.30, completeness: 0.20, traceability: 0.10, efficiency: 0.15, reliability: 0.25 },
  design: { correctness: 0.20, completeness: 0.30, traceability: 0.20, efficiency: 0.15, reliability: 0.15 },
};

/* ════════════════════════════════════════════════════════════════════════════
 * 存储键（**不建镜像表、不新增列**；本模块只导出键与纯函数，读写由调用方完成）
 *   · 全局缺省：`wa_settings` 键 `quality.rubric.v1`；
 *   · 项目覆盖：`wa_projects.context_json` 键 `quality_rubric`（`json_set` 单键，兄弟键原地保留）；
 *   · 岗位覆盖：`wa_settings` 键 `quality.rubric.position.<positionId>`（`wa_positions` 无 context_json 列）；
 *   · 任务覆盖（S4 写入任务上下文，本里程碑先留参数位）。
 * ════════════════════════════════════════════════════════════════════════════ */

/** 全局缺省（`wa_settings` 键）。 */
export const RUBRIC_SETTINGS_KEY = 'quality.rubric.v1';

/** 项目覆盖（`wa_projects.context_json` 键，单键 json_set）。 */
export const RUBRIC_PROJECT_CONTEXT_KEY = 'quality_rubric';

/** 岗位覆盖（`wa_settings` 键前缀）。 */
export const RUBRIC_POSITION_SETTINGS_PREFIX = 'quality.rubric.position.';

/** 岗位覆盖设置键：`quality.rubric.position.<positionId>`。 */
export function rubricPositionSettingKey(positionId: string): string {
  return `${RUBRIC_POSITION_SETTINGS_PREFIX}${String(positionId ?? '').trim()}`;
}

/** 维度级覆盖（`dims` 里单个维度能改的字段）。 */
export interface RubricDimensionOverride {
  metric?: string;
  source?: RubricSource;
  bands?: Partial<RubricBands>;
  required?: boolean;
  how?: string;
}

/** 一层覆盖值（本身是 JSON；可存 `wa_settings.value` 或 `context_json` 单键）。 */
export interface RubricOverride {
  weights?: Partial<Record<RubricDimensionId, number>>;
  dims?: Partial<Record<RubricDimensionId, RubricDimensionOverride>>;
}

/** 四级覆盖层（未覆盖传 `null` / 省略）。优先级：任务 > 岗位 > 项目 > 全局。 */
export interface RubricOverrideLayers {
  global?: RubricOverride | null;
  project?: RubricOverride | null;
  position?: RubricOverride | null;
  task?: RubricOverride | null;
}

export type RubricLayerName = 'default' | 'global' | 'project' | 'position' | 'task';

/** 合并后的标准卡（`scoreRubric` 的输入之一）。 */
export interface ResolvedRubric {
  archetype: RubricArchetype;
  version: string;
  /** 总分带阈值（与 `RUBRIC_TOTAL_BANDS` 同值，随卡携带便于旧账对照）。 */
  bands: RubricBands;
  dims: Record<RubricDimensionId, RubricDimensionSpec>;
  weights: Record<RubricDimensionId, number>;
  /** 实际生效的最高覆盖层（都未覆盖 ⇒ `'default'`）。 */
  winningLayer: RubricLayerName;
  /** 实际贡献过字段的层，按优先级升序：`['default', ...]`。 */
  appliedLayers: RubricLayerName[];
}

function isDimensionId(v: unknown): v is RubricDimensionId {
  return typeof v === 'string' && (RUBRIC_DIMENSIONS as readonly string[]).includes(v);
}

function isRubricArchetype(v: unknown): v is RubricArchetype {
  return typeof v === 'string' && (RUBRIC_ARCHETYPES as readonly string[]).includes(v);
}

function isRubricSource(v: unknown): v is RubricSource {
  return typeof v === 'string' && (RUBRIC_SOURCES as readonly string[]).includes(v);
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === 'object' && !Array.isArray(v);
}

function finiteNumber(v: unknown): number | null {
  return typeof v === 'number' && Number.isFinite(v) ? v : null;
}

/**
 * 把**任意来源的 JSON**（字符串或已解析对象）洗成合法的 `RubricOverride`（纯函数、零 IO）。
 * 非法的键/值一律丢弃；洗净后无任何有效字段 ⇒ 返回 `null`（不把垃圾当覆盖）。
 */
export function parseRubricOverride(raw: unknown): RubricOverride | null {
  let obj: unknown = raw;
  if (typeof obj === 'string') {
    const s = obj.trim();
    if (!s) return null;
    try {
      obj = JSON.parse(s);
    } catch {
      return null;
    }
  }
  if (!isPlainObject(obj)) return null;

  const out: RubricOverride = {};
  const rawWeights = obj.weights;
  if (isPlainObject(rawWeights)) {
    const weights: Partial<Record<RubricDimensionId, number>> = {};
    for (const id of RUBRIC_DIMENSIONS) {
      const w = finiteNumber(rawWeights[id]);
      if (w !== null && w >= 0) weights[id] = w;
    }
    if (Object.keys(weights).length > 0) out.weights = weights;
  }

  const rawDims = obj.dims;
  if (isPlainObject(rawDims)) {
    const dims: Partial<Record<RubricDimensionId, RubricDimensionOverride>> = {};
    for (const id of RUBRIC_DIMENSIONS) {
      const d = rawDims[id];
      if (!isPlainObject(d)) continue;
      const one: RubricDimensionOverride = {};
      if (typeof d.metric === 'string' && d.metric.trim()) one.metric = d.metric.trim();
      if (isRubricSource(d.source)) one.source = d.source;
      if (typeof d.how === 'string' && d.how.trim()) one.how = d.how.trim();
      if (typeof d.required === 'boolean') one.required = d.required;
      if (isPlainObject(d.bands)) {
        const bands: Partial<RubricBands> = {};
        const high = finiteNumber(d.bands.high);
        const mid = finiteNumber(d.bands.mid);
        if (high !== null) bands.high = high;
        if (mid !== null) bands.mid = mid;
        if (Object.keys(bands).length > 0) one.bands = bands;
      }
      if (Object.keys(one).length > 0) dims[id] = one;
    }
    if (Object.keys(dims).length > 0) out.dims = dims;
  }

  return out.weights || out.dims ? out : null;
}

function cloneSpec(spec: RubricDimensionSpec): RubricDimensionSpec {
  return { ...spec, bands: { ...spec.bands } };
}

function cloneDims(): Record<RubricDimensionId, RubricDimensionSpec> {
  const out = {} as Record<RubricDimensionId, RubricDimensionSpec>;
  for (const id of RUBRIC_DIMENSIONS) out[id] = cloneSpec(RUBRIC_DIMENSION_SPECS[id]);
  return out;
}

function cloneWeights(arch: RubricArchetype): Record<RubricDimensionId, number> {
  return { ...RUBRIC_WEIGHTS[arch] };
}

/** 一层覆盖施加到可变副本上；返回**是否真的改到了至少一个字段**。 */
function applyLayer(
  layer: RubricOverride | null | undefined,
  dims: Record<RubricDimensionId, RubricDimensionSpec>,
  weights: Record<RubricDimensionId, number>,
  weightOverridden: { value: boolean },
): boolean {
  if (!layer) return false;
  let touched = false;

  if (layer.weights) {
    for (const id of RUBRIC_DIMENSIONS) {
      const w = finiteNumber(layer.weights[id]);
      if (w !== null && w >= 0) {
        weights[id] = w;
        weightOverridden.value = true;
        touched = true;
      }
    }
  }

  if (layer.dims) {
    for (const id of RUBRIC_DIMENSIONS) {
      const d = layer.dims[id];
      if (!d) continue;
      const spec = dims[id];
      if (typeof d.metric === 'string' && d.metric.trim()) {
        spec.metric = d.metric.trim();
        touched = true;
      }
      if (isRubricSource(d.source) && d.source !== spec.source) {
        spec.source = d.source;
        touched = true;
      }
      if (typeof d.how === 'string' && d.how.trim()) {
        spec.how = d.how.trim();
        touched = true;
      }
      if (typeof d.required === 'boolean' && d.required !== spec.required) {
        spec.required = d.required;
        touched = true;
      }
      if (d.bands) {
        const high = finiteNumber(d.bands.high);
        const mid = finiteNumber(d.bands.mid);
        const nextHigh = high !== null ? high : spec.bands.high;
        const nextMid = mid !== null ? mid : spec.bands.mid;
        // 非法阈值（high ≤ mid）不生效：保留上一层，不把尺子改坏。
        if (nextHigh > nextMid && (nextHigh !== spec.bands.high || nextMid !== spec.bands.mid)) {
          spec.bands = { high: nextHigh, mid: nextMid };
          touched = true;
        }
      }
    }
  }

  return touched;
}

/**
 * 合并标准卡：内置默认 < 全局 < 项目 < 岗位 < 任务（**后列覆盖前列，逐字段**）。
 *
 * - 未覆盖任何一层 ⇒ 回落全局缺省（内置默认 + 全局层），`winningLayer` 如实标注；
 * - 权重被覆盖后若合计 ≠ 1 ⇒ **按同比例归一**（不改相对大小）；合计 ≤ 0 的垃圾覆盖整体作废；
 * - 未知名形态 ⇒ 抛出（**不编一套权重**——形态判型错了应当暴露，而不是悄悄给分）。
 */
export function rubricFor(
  archetype: string,
  overrides?: RubricOverrideLayers | null,
): ResolvedRubric {
  if (!isRubricArchetype(archetype)) {
    throw new Error(`eval-rubric: 未知任务形态「${String(archetype)}」`);
  }
  const dims = cloneDims();
  const weights = cloneWeights(archetype);
  const appliedLayers: RubricLayerName[] = ['default'];
  const winning: RubricLayerName[] = [];

  const layered: Array<[RubricLayerName, RubricOverride | null | undefined]> = [
    ['global', overrides?.global ?? null],
    ['project', overrides?.project ?? null],
    ['position', overrides?.position ?? null],
    ['task', overrides?.task ?? null],
  ];

  const weightOverridden = { value: false };
  const baselineWeights = cloneWeights(archetype);
  for (const [name, layer] of layered) {
    const touched = applyLayer(layer, dims, weights, weightOverridden);
    if (touched) {
      appliedLayers.push(name);
      winning.push(name);
    }
  }

  if (weightOverridden.value) {
    let sum = 0;
    for (const id of RUBRIC_DIMENSIONS) sum += weights[id];
    if (!Number.isFinite(sum) || sum <= 0) {
      // 垃圾权重覆盖（全 0 / 负值已被挡，但总和仍可能为 0）：整体作废，回到基线。
      for (const id of RUBRIC_DIMENSIONS) weights[id] = baselineWeights[id];
    } else if (Math.abs(sum - 1) > 1e-9) {
      for (const id of RUBRIC_DIMENSIONS) weights[id] = weights[id] / sum;
    }
  }

  // 兜底：任何情况下权重都不得和 ≠ 1（内置表已断言和为 1；归一后理论上精确）。
  const finalSum = RUBRIC_DIMENSIONS.reduce((a, id) => a + weights[id], 0);
  if (!Number.isFinite(finalSum) || finalSum <= 0) {
    for (const id of RUBRIC_DIMENSIONS) weights[id] = baselineWeights[id];
  }

  return {
    archetype,
    version: RUBRIC_VERSION,
    bands: { ...RUBRIC_TOTAL_BANDS },
    dims,
    weights,
    winningLayer: winning.length > 0 ? winning[winning.length - 1] : 'default',
    appliedLayers,
  };
}

/** `scoreRubric` 的输入：形态 + 各维子分（0–100，缺失传 `null` / `undefined` / 不传）。 */
export interface RubricScoreInput {
  archetype: string;
  dims: Partial<Record<RubricDimensionId, number | null | undefined>>;
  /** 已合并的标准卡（含覆盖）；缺省 ⇒ 用 `rubricFor(archetype)` 全局缺省。 */
  rubric?: ResolvedRubric;
  /** 与 `rubric` 二选一：直接给四级覆盖层（内部走 `rubricFor`）。 */
  overrides?: RubricOverrideLayers | null;
}

export interface RubricScore {
  /** 加权总分（0–100，两位小数）；缺必需维度 ⇒ `null`（**不编分**）。 */
  total: number | null;
  /** 总分带（`high` / `mid` / `low`）；`total: null` ⇒ `null`。 */
  band: RubricBandName | null;
  /**
   * 覆盖率：已采到维度权重 / 全部维度权重（0–1）。
   * `coverage < 1` 表示有维度缺测（非必需缺失时总分按剩余权重归一）。
   */
  coverage: number;
  /** 缺失的维度（按 `RUBRIC_DIMENSIONS` 顺序）。 */
  missing: RubricDimensionId[];
  /** 缺失的**必需**维度（非空 ⇒ `total: null`）。 */
  missingRequired: RubricDimensionId[];
  /** 已采到维度的子分带（每维按自己的 `bands` 判）。 */
  dimBands: Partial<Record<RubricDimensionId, RubricBandName | null>>;
  version: string;
  archetype: string;
}

const round2 = (n: number): number => Math.round(n * 100) / 100;
const round4 = (n: number): number => Math.round(n * 10000) / 10000;

/**
 * 按标准卡打分：**缺必需维度 ⇒ `total: null` + `missing` 清单（不编分）**；
 * 非必需维度缺失 ⇒ `coverage < 1`，总分按**剩余权重归一**（不把缺测当 0 分压低总分）。
 */
export function scoreRubric(input: RubricScoreInput): RubricScore {
  const rubric = input.rubric ?? rubricFor(input.archetype, input.overrides ?? null);
  const dims = input.dims ?? {};

  const missing: RubricDimensionId[] = [];
  const missingRequired: RubricDimensionId[] = [];
  const dimBands: Partial<Record<RubricDimensionId, RubricBandName | null>> = {};
  const scores: Partial<Record<RubricDimensionId, number>> = {};

  let totalWeight = 0;
  let presentWeight = 0;
  for (const id of RUBRIC_DIMENSIONS) {
    const spec = rubric.dims[id];
    const w = rubric.weights[id];
    const weight = Number.isFinite(w) && w > 0 ? w : 0;
    totalWeight += weight;

    const raw = dims[id];
    const value = typeof raw === 'number' && Number.isFinite(raw) ? Math.max(0, Math.min(100, raw)) : null;
    if (value === null) {
      missing.push(id);
      if (spec.required) missingRequired.push(id);
      dimBands[id] = null;
      continue;
    }
    scores[id] = value;
    presentWeight += weight;
    dimBands[id] = rubricBandOf(value, spec.bands);
  }

  const coverage = totalWeight > 0 ? round4(presentWeight / totalWeight) : 0;
  const version = rubric.version;

  if (missingRequired.length > 0 || presentWeight <= 0 || totalWeight <= 0) {
    return {
      total: null,
      band: null,
      coverage,
      missing,
      missingRequired,
      dimBands,
      version,
      archetype: input.archetype,
    };
  }

  let weighted = 0;
  for (const id of RUBRIC_DIMENSIONS) {
    const s = scores[id];
    if (s === undefined) continue;
    const w = rubric.weights[id];
    weighted += (Number.isFinite(w) && w > 0 ? w : 0) * s;
  }
  const total = round2(weighted / presentWeight);

  return {
    total,
    band: rubricBandOf(total, rubric.bands),
    coverage,
    missing,
    missingRequired,
    dimBands,
    version,
    archetype: input.archetype,
  };
}
