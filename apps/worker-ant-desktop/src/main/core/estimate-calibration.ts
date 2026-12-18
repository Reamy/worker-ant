/**
 * zx_20261214_2 S4「预估越跑越准」（初版）→ **zx_20261218_14 S6 重做**（管子·度量衡 / 亚里士多德·同类相比 /
 * 巴特莱特·重构 / 老子·知止）：
 *
 * 病根（M-22，2026-12-18 实查）：
 *   ① **维度错配**：初版用 `estBiasPct`（**token** 偏差：`totalTokensUsed / estTokens - 1`，见 `exec-step.ts`）
 *      去乘 **步数**（`applyStepCalibration`）——拿 token 的尺量步数，S5 因此估出 302 步（实跑 79 步，ratio 0.26）。
 *   ② **跨形态混桶**：近 12 单只按同项目取，document 规划任务与 code 收口任务混在一起互相拽。
 *   ③ **均值怕离群**：单条离谱样本（ratio 5.0）能把整桶均值拉飞。
 *
 * 本版三条治法（各一处真源）：
 *   1. **步数用步数尺**：`calibrationFactorOf` 只读 `completion_efficiency.ratio`（实际步数/预估步数），
 *      中位数 → clamp[0.7, 1.5]；**不再读 `estBiasPct`**。
 *   2. **token 用 token 尺**：`tokenCalibrationFactorOf` 只读 `execution_metrics.estBiasPct`
 *      （实际 token/预估 token − 1）→ 中位数 → `1 + pct/100` → clamp[0.7, 1.5]。
 *   3. **同项目 + 同形态（`context_json.archetype`）分桶**：桶内样本不足（<3）⇒ 不校准、原值逐字返回；
 *      **绝不跨形态借样本**。
 *   稳健：先按离群截断（ratio ∈ [0.25, 4]、estBiasPct ∈ [-75, 300]）再取中位数。
 *   守序：无样本/窗口不足 ⇒ factor=1、calibrated=false、原值**逐字**返回（不做 round）；不新增落账表。
 */

/** 「近单」窗口上限：只看最近 12 单（同形态、同项目）。 */
export const CALIBRATION_WINDOW = 12;
/** 窗口下限：少于此数视为「窗口不足」⇒ 系数恒 1。 */
export const CALIBRATION_MIN_SAMPLES = 3;
/** 有界区间的两端（`[0.7, 1.5]`）——步数与 token 两把尺共用同一界。 */
export const CALIBRATION_FACTOR_MIN = 0.7;
export const CALIBRATION_FACTOR_MAX = 1.5;
/** 离群截断（先截再取中位数）：防止单条离谱样本把中位数拽偏（双样本时尤甚）。 */
export const STEP_RATIO_CLAMP_MIN = 0.25;
export const STEP_RATIO_CLAMP_MAX = 4;
export const TOKEN_BIAS_CLAMP_MIN_PCT = -75;
export const TOKEN_BIAS_CLAMP_MAX_PCT = 300;

/** 一条已收口样本：两件事实都可缺（缺就不参与对应那把尺的统计）。 */
export interface BiasSample {
  /** 实际 vs 预估 **token** 偏差%（真源：`execution_metrics.estBiasPct`，>0 超预估）。 */
  estBiasPct?: number | null;
  /** 实际步数 / 预估步数（真源：`completion_efficiency.ratio`；无预估时是 null）。 */
  ratio?: number | null;
}

export interface CalibrationOptions {
  minSamples?: number;
  window?: number;
  /** 当前任务形态（`context_json.archetype`）；缺省在读库口按当前任务行取。 */
  archetype?: string;
}

export interface CalibrationResult {
  /** 几何系数（只步数尺用；1 = 不校准）。 */
  factor: number;
  sampleCount: number;
  medianRatio: number | null;
  calibrated: boolean;
}

export interface TokenCalibrationResult {
  factor: number;
  sampleCount: number;
  medianBiasPct: number | null;
  calibrated: boolean;
}

function finiteOrNull(v: unknown): number | null {
  const n = Number(v);
  return typeof v === 'number' || typeof v === 'string' ? (Number.isFinite(n) ? n : null) : null;
}

function clamp(n: number, lo: number, hi: number): number {
  return n < lo ? lo : n > hi ? hi : n;
}

function clampFactor(n: number): number {
  return clamp(n, CALIBRATION_FACTOR_MIN, CALIBRATION_FACTOR_MAX);
}

/** 中位数：偶数个取中间两数平均。调用方保证非空。 */
export function medianOf(nums: ReadonlyArray<number>): number {
  const sorted = [...nums].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 1) return sorted[mid]!;
  return (sorted[mid - 1]! + sorted[mid]!) / 2;
}

function resolveMinMax(options: CalibrationOptions): { minSamples: number; window: number } {
  const minSamples = Math.max(1, Math.floor(Number(options.minSamples) || CALIBRATION_MIN_SAMPLES));
  const window = Math.max(1, Math.floor(Number(options.window) || CALIBRATION_WINDOW));
  return { minSamples, window };
}

/**
 * **步数**校准系数——只读 `ratio`（步数比值），中位数后 clamp[0.7, 1.5]。
 * 样本不足 / 无有效 ratio ⇒ factor=1、calibrated=false。
 * ⚠ 不再读 `estBiasPct`（那是 token 的尺，去 `tokenCalibrationFactorOf`）。
 */
export function calibrationFactorOf(samples: ReadonlyArray<BiasSample>, options: CalibrationOptions = {}): CalibrationResult {
  const { minSamples, window } = resolveMinMax(options);
  const picked = (samples || []).slice(0, window);
  const ratios = picked
    .map((s) => finiteOrNull(s?.ratio))
    .filter((v): v is number => v !== null && v > 0)
    .map((v) => clamp(v, STEP_RATIO_CLAMP_MIN, STEP_RATIO_CLAMP_MAX));
  const sampleCount = ratios.length;
  const medianRatio = sampleCount > 0 ? medianOf(ratios) : null;
  if (sampleCount < minSamples || medianRatio === null) {
    return { factor: 1, sampleCount, medianRatio, calibrated: false };
  }
  const factor = clampFactor(medianRatio);
  return { factor, sampleCount, medianRatio, calibrated: factor !== 1 };
}

/**
 * **token** 校准系数——只读 `estBiasPct`（token 偏差%），离群截断后取中位数 → `1 + pct/100` → clamp[0.7, 1.5]。
 */
export function tokenCalibrationFactorOf(samples: ReadonlyArray<BiasSample>, options: CalibrationOptions = {}): TokenCalibrationResult {
  const { minSamples, window } = resolveMinMax(options);
  const picked = (samples || []).slice(0, window);
  const biases = picked
    .map((s) => finiteOrNull(s?.estBiasPct))
    .filter((v): v is number => v !== null)
    .map((v) => clamp(v, TOKEN_BIAS_CLAMP_MIN_PCT, TOKEN_BIAS_CLAMP_MAX_PCT));
  const sampleCount = biases.length;
  const medianBiasPct = sampleCount > 0 ? medianOf(biases) : null;
  if (sampleCount < minSamples || medianBiasPct === null) {
    return { factor: 1, sampleCount, medianBiasPct, calibrated: false };
  }
  const factor = clampFactor(1 + medianBiasPct / 100);
  return { factor, sampleCount, medianBiasPct, calibrated: factor !== 1 };
}

/**
 * 把步数系数叠到加权均值步数上。`calibrated === false` ⇒ **原样返回 `meanSteps`**（连 round 都不重做）。
 */
export function applyStepCalibration(
  meanSteps: number,
  samples: ReadonlyArray<BiasSample>,
  options: CalibrationOptions = {},
): { steps: number; calibration: CalibrationResult } {
  const calibration = calibrationFactorOf(samples, options);
  const base = Number(meanSteps) || 0;
  if (!calibration.calibrated || base <= 0) return { steps: meanSteps, calibration };
  return { steps: Math.max(1, Math.round(base * calibration.factor)), calibration };
}

/** 把 token 系数叠到加权均值 token 上；未校准 ⇒ 原样返回。 */
export function applyTokenCalibration(
  meanTokens: number,
  samples: ReadonlyArray<BiasSample>,
  options: CalibrationOptions = {},
): { tokens: number; calibration: TokenCalibrationResult } {
  const calibration = tokenCalibrationFactorOf(samples, options);
  const base = Number(meanTokens) || 0;
  if (!calibration.calibrated || base <= 0) return { tokens: meanTokens, calibration };
  return { tokens: Math.max(1, Math.round(base * calibration.factor)), calibration };
}

/**
 * `task_estimate` 里的**校准痕迹**（只在真校准过时写入）。
 * 旧键 `calibrationFactor/calibrationSamples` 只代表**步数**那把尺（兼容旧读者）；
 * token 用 `tokenCalibrationFactor/tokenCalibrationSamples`；再加 `calibrationSignal/calibrationBucket`。
 */
export interface CalibrationTrace {
  calibrated: true;
  calibrationFactor?: number;
  calibrationSamples?: number;
  tokenCalibrationFactor?: number;
  tokenCalibrationSamples?: number;
  calibrationSignal?: 'step_ratio' | 'token_bias';
  calibrationBucket?: string;
  calibrationNote?: string;
}

/** 旧导出：只折**步数**校准痕迹（未校准返 `{}`）。 */
export function calibrationTraceOf(calibration: CalibrationResult): CalibrationTrace | Record<string, never> {
  if (!calibration.calibrated || calibration.medianRatio === null) return {};
  const ratio = Math.round(calibration.medianRatio * 100) / 100;
  return {
    calibrated: true,
    calibrationFactor: calibration.factor,
    calibrationSamples: calibration.sampleCount,
    calibrationSignal: 'step_ratio',
    calibrationNote: `已按步数比值中位校准：近 ${calibration.sampleCount} 单步数比值中位 ${ratio}，步数×${calibration.factor}`,
  };
}

function buildTrace(step: CalibrationResult, token: TokenCalibrationResult, bucket: string): Partial<CalibrationTrace> {
  if (!step.calibrated && !token.calibrated) return {};
  const notes: string[] = [];
  const out: Partial<CalibrationTrace> = { calibrated: true, calibrationBucket: bucket };
  if (step.calibrated && step.medianRatio !== null) {
    const r = Math.round(step.medianRatio * 100) / 100;
    out.calibrationFactor = step.factor;
    out.calibrationSamples = step.sampleCount;
    out.calibrationSignal = 'step_ratio';
    notes.push(`步数×${step.factor}（本形态近 ${step.sampleCount} 单步数比值中位 ${r}）`);
  }
  if (token.calibrated && token.medianBiasPct !== null) {
    const pct = Math.round(token.medianBiasPct);
    const sign = pct >= 0 ? '+' : '';
    out.tokenCalibrationFactor = token.factor;
    out.tokenCalibrationSamples = token.sampleCount;
    if (!out.calibrationSignal) out.calibrationSignal = 'token_bias';
    notes.push(`token×${token.factor}（同桶 token 偏差中位 ${sign}${pct}%）`);
  }
  out.calibrationNote = `已按本形态(${bucket})校准：${notes.join('；')}`;
  return out;
}

/** 读库所需的最小接口（只认 `prepare().get/all`，便于受控回归喂内存库）。 */
interface CalibrationDb {
  prepare(sql: string): { get(...args: unknown[]): unknown; all(...args: unknown[]): unknown[] };
}

/**
 * 取「本项目 + 同形态」近单样本——**唯一读库口**。
 *
 * 口径：
 *   · 同 `project_id`、`status='completed'`、排除本任务；
 *   · `context_json.archetype` 必须等于目标形态（`options.archetype` 缺省由当前任务行取；
 *     当前形态未知 ⇒ 返回 `[]`——**绝不跨形态借样本**）；
 *   · 按 `updated_at` 倒序扫描（最多 200 行，内存按形态过滤）取最近 `window` 条带任一信号的样本。
 * 守序：坏 JSON 跳过；表/列缺失 ⇒ `[]`（不 catch 成"0 偏差"）。
 */
export function readRecentBiasSamples(
  db: CalibrationDb,
  taskId: string,
  options: CalibrationOptions = {},
): BiasSample[] {
  const { window } = resolveMinMax(options);
  try {
    const self = db.prepare('SELECT project_id, context_json FROM wa_tasks WHERE id = ?').get(taskId) as
      | { project_id?: string | null; context_json?: string | null }
      | undefined;
    const projectId = self?.project_id;
    if (!projectId) return [];
    let wantArchetype = typeof options.archetype === 'string' ? options.archetype.trim() : '';
    if (!wantArchetype) {
      try {
        const selfCtx = JSON.parse(self?.context_json || '{}') as { archetype?: unknown };
        wantArchetype = typeof selfCtx.archetype === 'string' ? selfCtx.archetype.trim() : '';
      } catch { wantArchetype = ''; }
    }
    if (!wantArchetype) return [];
    const rows = db
      .prepare(
        `SELECT context_json FROM wa_tasks
          WHERE project_id = ? AND status = 'completed' AND id != ?
          ORDER BY updated_at DESC LIMIT 200`,
      )
      .all(projectId, taskId) as Array<{ context_json?: string | null }>;
    const out: BiasSample[] = [];
    for (const r of rows) {
      if (out.length >= window) break;
      try {
        const ctx = JSON.parse(r?.context_json || '{}') as {
          archetype?: unknown;
          execution_metrics?: { estBiasPct?: unknown };
          completion_efficiency?: { ratio?: unknown };
        };
        const rowArch = typeof ctx.archetype === 'string' ? ctx.archetype.trim() : '';
        if (rowArch !== wantArchetype) continue;
        const estBiasPct = finiteOrNull(ctx.execution_metrics?.estBiasPct);
        const ratio = finiteOrNull(ctx.completion_efficiency?.ratio);
        if (estBiasPct === null && ratio === null) continue;
        out.push({ estBiasPct, ratio });
      } catch { /* 单条坏 JSON 不毁整批 */ }
    }
    return out;
  } catch {
    return [];
  }
}

/**
 * 一步到位（旧导出兼容，只给步数）：取样本 → 算系数 → 校准后步数。
 */
export function calibrateStepsFromDb(
  db: CalibrationDb,
  taskId: string,
  meanSteps: number,
  options: CalibrationOptions = {},
): { steps: number; samples: BiasSample[]; calibration: CalibrationResult } {
  const samples = readRecentBiasSamples(db, taskId, options);
  const { steps, calibration } = applyStepCalibration(meanSteps, samples, options);
  return { steps, samples, calibration };
}

/** `task_estimate` 的既有三键 + 可选校准键。 */
export type EstimateTrace = { tokens: number; steps: number; basedOn: number } & Partial<CalibrationTrace>;

export interface WriteCalibratedInput {
  db: CalibrationDb;
  taskId: string;
  baseSteps: number;
  /** 加权均值 token（新名；缺省回落 `tokens` 兼容旧调用）。 */
  baseTokens?: number;
  tokens?: number;
  /** 当前任务形态（缺省在读库口按当前任务行取）。 */
  archetype?: string;
  basedOn: number;
  write: (trace: EstimateTrace) => void;
  options?: CalibrationOptions;
}

/**
 * `estimate()` 的**一行接线**：读同形态近单 → 步数/token 各用各的尺 → 写痕 → 返回校准后步数与 token。
 * 未校准 ⇒ 原值逐字返回、痕迹不写校准键（原路径不回归）。
 */
export function writeCalibratedEstimate(input: WriteCalibratedInput): {
  steps: number;
  tokens: number;
  step: CalibrationResult;
  token: TokenCalibrationResult;
} {
  const baseTokens = input.baseTokens !== undefined ? input.baseTokens : (input.tokens ?? 0);
  const opts: CalibrationOptions = { ...(input.options ?? {}), ...(input.archetype ? { archetype: input.archetype } : {}) };
  const samples = readRecentBiasSamples(input.db, input.taskId, opts);
  const { steps, calibration: step } = applyStepCalibration(input.baseSteps, samples, opts);
  const { tokens, calibration: token } = applyTokenCalibration(baseTokens, samples, opts);
  const bucket = typeof opts.archetype === 'string' && opts.archetype.trim() ? opts.archetype.trim() : '';
  input.write({ tokens, steps, basedOn: input.basedOn, ...buildTrace(step, token, bucket) });
  return { steps, tokens, step, token };
}
