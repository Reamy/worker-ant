/**
 * zx_20261217_2 S4（管子·度量衡 / 毛泽东·实践论）：**把标准卡接进真实执行链**。
 *
 * 病根：S3 的 `eval-rubric.ts` 是标准层（纯函数、零 IO），但「判卷 → 提案 → 采纳 → 复评」
 *   这条闭环还没人用它——标准卡躺在标准层，质量分仍走 `assessCompletionQuality` 的老公式。
 *
 * 本模块只做**桥接**（一进两出）：
 *   ① 进：`rubricDimsFromEvidence` —— 从**既有证据**（`assessCompletionQuality` 已经在手里的
 *      交付物计数/大小、对话条数、步数/token、是否过早结束、`context_json.acceptance_check`、
 *      本 run 产出计数）算出五维子分。**不新增取数路径**（不提新表、不多开 SELECT）。
 *   ② 出（影子）：`buildQualityRubricRecord` → `{ version, dims, total, band, coverage }`，
 *      由 `applyQualityRubric` 落进 `context_json.quality_rubric`（带版本，旧账仍可追溯）。
 *   ③ 出（硬闸）：开关 `engine.quality_rubric`（**缺省关**，读口 `readBoolSettingDefaultOff`）
 *      为 on 且 total 非空时，以 rubric 总分**替换基础分**；CAP0–CAP3 压降由调用方原样后置。
 *      off ⇒ 逐字返回原分（**既有 0–100 分与 CAP 压降一字不动**，可一键回滚）。
 *
 * 三条纪律：
 *   ① **确定性**：同一份证据输入 ⇒ 同子分同总分（无时钟、无随机、无 LLM）；rr 两次运行逐字比对；
 *   ② **不编分**：形态未知 ⇒ 不落账、不改分（返回 null）；`total: null`（缺必需维度）⇒ 不改分；
 *   ③ **低分带缺口**：`band === 'low'` 时 `rubricGapOf` 产出 `rubric_gap`（维度/得分/阈值/证据指针），
 *      供自省提案附上——提案侧再加「反例必填」闸，没有反例不许立项。
 */
import type Database from 'better-sqlite3';
import {
  RUBRIC_DIMENSIONS,
  RUBRIC_DIMENSION_SPECS,
  RUBRIC_ARCHETYPES,
  RUBRIC_VERSION,
  scoreRubric,
  type RubricArchetype,
  type RubricBandName,
  type RubricDimensionId,
  type RubricSource,
} from './eval-rubric.js';
import { readBoolSettingDefaultOff, type BoolSettingDb } from './settings-bool.js';

/** 开关键（**缺省关** ⇒ 读口必须 `readBoolSettingDefaultOff`；键亦登记进 `BOOL_SETTING_KEYS`）。 */
export const QUALITY_RUBRIC_SETTING_KEY = 'engine.quality_rubric';

/** `context_json` 里的落账键（旁挂，不动 `completion_quality`）。 */
export const QUALITY_RUBRIC_CONTEXT_KEY = 'quality_rubric';

/** 开关是否开启（缺省关：只有明确说开才算开；读失败按关，与缺省同向）。 */
export function qualityRubricEnabled(db: unknown): boolean {
  try {
    return readBoolSettingDefaultOff(db as BoolSettingDb, QUALITY_RUBRIC_SETTING_KEY);
  } catch {
    return false;
  }
}

/** `context_json.acceptance_check` 的**证据视图**（只取判卷需要的三个数）。 */
export interface AcceptanceEvidence {
  criteriaTotal: number;
  passedTotal: number;
  failed: number;
}

/**
 * 从 `context_json` 里取验收证据（只读、不判 verdict——verdict 与压降判据仍是 `acceptanceVerdictOf` 那一处）。
 * 没有验收账 / 形状不全 ⇒ `null`（**缺测 ≠ 失败**）。
 */
export function acceptanceEvidenceOf(ctx: unknown): AcceptanceEvidence | null {
  if (!ctx || typeof ctx !== 'object') return null;
  const ac = (ctx as { acceptance_check?: Record<string, unknown> }).acceptance_check;
  if (!ac || typeof ac !== 'object') return null;
  const total = Number((ac as { criteria_total?: unknown }).criteria_total);
  const passed = Number((ac as { passed_total?: unknown }).passed_total);
  if (!Number.isFinite(total) || total <= 0) return null;
  const failedRaw = (ac as { failed?: unknown }).failed;
  const failed = Array.isArray(failedRaw)
    ? failedRaw.length
    : Math.max(0, (Number.isFinite(passed) ? total - passed : total));
  return {
    criteriaTotal: Math.max(0, Math.floor(total)),
    passedTotal: Math.max(0, Math.min(Math.floor(Number.isFinite(passed) ? passed : 0), Math.floor(total))),
    failed: Math.max(0, Math.floor(failed)),
  };
}

/** 五维子分（`null` = 该维无证据/未测量，**不当 0 分**）。 */
export type RubricDimScores = Partial<Record<RubricDimensionId, number | null>>;

/** `scoreRubric` 的落账形态（**恰好五个键**：version / dims / total / band / coverage）。 */
export interface QualityRubricRecord {
  version: string;
  dims: Record<RubricDimensionId, number | null>;
  total: number | null;
  band: RubricBandName | null;
  coverage: number;
}

/** 打分输入：**全是 `assessCompletionQuality` 手里已有的证据**（不新增取数路径）。 */
export interface QualityRubricEvidence {
  /** 任务形态（`task-archetype.ts` 的八形态之一；未知/缺省 ⇒ 不评分）。 */
  archetype?: string | null;
  /** 本任务名下登记的产出物条数（`wa_deliverables` 计数）。 */
  deliverableCount: number;
  /** 最新产出物字节数（0 = 无/不可读）。 */
  deliverableSize: number;
  /** assistant 对话条数。 */
  conversations: number;
  /** 本轮步数。 */
  stepCount: number;
  /** 本轮 token 用量。 */
  tokensUsed: number;
  /** 本轮 token 预算（0 = 未设预算）。 */
  budgetTokens: number;
  /** 步数上限（0 = 未设上限）。 */
  maxSteps: number;
  /** 是否「过早结束」（预算/步数撞顶）。 */
  wasPremature: boolean;
  /** 验收证据（来自 `context_json.acceptance_check`；无账 ⇒ null）。 */
  acceptance?: AcceptanceEvidence | null;
  /** 本 run 文件改写数（`runArtifacts.mutations`；缺省 ⇒ 不解此判）。 */
  runMutations?: number | null;
  /** 本 run 新登记产出物数。 */
  newDeliverables?: number | null;
}

const clamp100 = (n: number): number => Math.max(0, Math.min(100, Math.round(n)));
const isArchetype = (v: unknown): v is RubricArchetype =>
  typeof v === 'string' && (RUBRIC_ARCHETYPES as readonly string[]).includes(v);

/**
 * 五维子分（**确定性口径**，每维的算法即 `RUBRIC_DIMENSION_SPECS[id].how` 的落地）：
 *
 * - `correctness`（必需，取数=acceptance）：有验收账 ⇒ 通过率 ×100；无验收账但有产出物 ⇒ 60（有产出未验收）；
 *   连产出物都没有 ⇒ 20。**永不缺**（缺它总分只可能是 null，等于把整张卡掷掉）。
 * - `completeness`（必需，取数=deliverable）：产出物 40 + 有实质大小 20（>800B）/10（>0B）
 *   + 对话 20（≥3 条）/10（≥1 条）+ 自然收尾 20。
 * - `traceability`（可选，取数=deliverable）：产出物登记 50 + 对话留痕 30 + 本轮写入/新登记 20。
 * - `efficiency`（可选，取数=budget）：**0 步 = 未测量 ⇒ null**（不让「没跑」冒充高效）；
 *   步数 1–5 ⇒ 50 / 6–15 ⇒ 35 / ≥16 ⇒ 20；token 用一半以内 50 / 用完以内 30 / 超 10。
 * - `reliability`（可选，取数=event_log）：非过早结束 70（过早 20）+ 验收无失败 30
 *   （有失败 0 / 无验收账 10）。
 */
export function rubricDimsFromEvidence(ev: QualityRubricEvidence): RubricDimScores {
  const hasDeliverable = ev.deliverableCount > 0;
  const acc = ev.acceptance ?? null;

  // ① correctness（必需）
  const correctness = acc && acc.criteriaTotal > 0
    ? clamp100((acc.passedTotal / acc.criteriaTotal) * 100)
    : hasDeliverable ? 60 : 20;

  // ② completeness（必需）
  let completeness = 0;
  if (hasDeliverable) completeness += 40;
  completeness += ev.deliverableSize > 800 ? 20 : ev.deliverableSize > 0 ? 10 : 0;
  completeness += ev.conversations >= 3 ? 20 : ev.conversations >= 1 ? 10 : 0;
  completeness += ev.wasPremature ? 0 : 20;
  completeness = clamp100(completeness);

  // ③ traceability（可选）
  let traceability = 0;
  traceability += hasDeliverable ? 50 : 0;
  traceability += ev.conversations >= 1 ? 30 : 0;
  traceability += (Number(ev.runMutations ?? 0) > 0 || Number(ev.newDeliverables ?? 0) > 0 || ev.deliverableCount >= 2) ? 20 : 0;
  traceability = clamp100(traceability);

  // ④ efficiency（可选）：**0 步 = 未测量 ⇒ null**（不让「没跑」冒充高效；
  //    步数未测量时整维记 null，不拿 token 侧半份折算凑出一个「看起来量过了」的高分）
  let efficiency: number | null = null;
  if (ev.stepCount > 0) {
    const stepPart = ev.stepCount <= 5 ? 50 : ev.stepCount <= 15 ? 35 : 20;
    // 未设预算 ⇒ token 侧缺测，仅按步数侧计（仍属已测量）
    const tokenPart = ev.budgetTokens <= 0
      ? 0
      : ev.tokensUsed < ev.budgetTokens * 0.5 ? 50 : ev.tokensUsed < ev.budgetTokens ? 30 : 10;
    efficiency = clamp100(stepPart + tokenPart);
  }

  // ⑤ reliability（可选）
  let reliability = ev.wasPremature ? 20 : 70;
  reliability += acc ? (acc.failed === 0 ? 30 : 0) : 10;
  reliability = clamp100(reliability);

  return { correctness, completeness, traceability, efficiency, reliability };
}

/**
 * 按标准卡打分并收成落账记录（**恰好五键**：`version / dims / total / band / coverage`）。
 *
 * 形态未知 ⇒ `null`（**不编一套权重**——形态判型错了应当暴露，不是悄悄给分）。
 * `dims` 五维齐全（无数值的维如实写 `null`，**不补 0**）。
 */
export function buildQualityRubricRecord(ev: QualityRubricEvidence): QualityRubricRecord | null {
  if (!isArchetype(ev.archetype)) return null;
  const dimScores = rubricDimsFromEvidence(ev);
  const scored = scoreRubric({ archetype: ev.archetype, dims: dimScores });
  const dims = {} as Record<RubricDimensionId, number | null>;
  for (const id of RUBRIC_DIMENSIONS) {
    const v = dimScores[id];
    dims[id] = typeof v === 'number' && Number.isFinite(v) ? v : null;
  }
  return {
    version: scored.version ?? RUBRIC_VERSION,
    dims,
    total: scored.total,
    band: scored.band,
    coverage: scored.coverage,
  };
}

/** 把 rubric 记录写进 `wa_tasks.context_json.quality_rubric`（只动这一个键；失败不抛）。 */
export function writeQualityRubricRecord(db: Database.Database, taskId: string, record: QualityRubricRecord): boolean {
  try {
    const row = db.prepare('SELECT context_json FROM wa_tasks WHERE id = ?').get(taskId) as { context_json?: string } | undefined;
    let ctx: Record<string, unknown> = {};
    try {
      const parsed = JSON.parse(row?.context_json || '{}');
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) ctx = parsed as Record<string, unknown>;
    } catch { ctx = {}; }
    ctx[QUALITY_RUBRIC_CONTEXT_KEY] = record;
    db.prepare('UPDATE wa_tasks SET context_json = ? WHERE id = ?').run(JSON.stringify(ctx), taskId);
    return true;
  } catch { return false; }
}

/** 读 `context_json.quality_rubric`（形状不对 ⇒ null；**不把缺键读成 0 分**）。 */
export function readQualityRubricRecord(ctx: unknown): QualityRubricRecord | null {
  if (!ctx || typeof ctx !== 'object') return null;
  const raw = (ctx as Record<string, unknown>)[QUALITY_RUBRIC_CONTEXT_KEY];
  if (!raw || typeof raw !== 'object') return null;
  const o = raw as Record<string, unknown>;
  if (typeof o.version !== 'string' || !o.version) return null;
  const dimsRaw = o.dims;
  const dims = {} as Record<RubricDimensionId, number | null>;
  for (const id of RUBRIC_DIMENSIONS) {
    const v = dimsRaw && typeof dimsRaw === 'object' ? (dimsRaw as Record<string, unknown>)[id] : undefined;
    dims[id] = typeof v === 'number' && Number.isFinite(v) ? v : null;
  }
  return {
    version: o.version,
    dims,
    total: typeof o.total === 'number' && Number.isFinite(o.total) ? o.total : null,
    band: o.band === 'high' || o.band === 'mid' || o.band === 'low' ? o.band : null,
    coverage: typeof o.coverage === 'number' && Number.isFinite(o.coverage) ? o.coverage : 0,
  };
}

/** `applyQualityRubric` 的产出。`score` 在 off 或 `total:null` 时**逐字等于入参 baseScore**。 */
export interface ApplyQualityRubricResult {
  score: number;
  enabled: boolean;
  record: QualityRubricRecord | null;
  /** 分数是否由 rubric 总分替换（off / total:null / 形态未知 ⇒ false）。 */
  replaced: boolean;
}

/**
 * 执行链接入点（`assessCompletionQuality` 旁挂调它一处）：
 *   ① 算记录（形态未知 ⇒ null，**不落账、不改分**）；
 *   ② 落账 `context_json.quality_rubric`（影子模式也落 —— 先记账后硬闸）；
 *   ③ 开关 off ⇒ **逐字返回 baseScore**（既有分数与 CAP 压降不变）；
 *      开关 on 且 `total != null` ⇒ 以 `total` 作**基础分**返回（CAP 由调用方原样后置）。
 */
export function applyQualityRubric(
  db: Database.Database,
  taskId: string,
  baseScore: number,
  ev: QualityRubricEvidence,
): ApplyQualityRubricResult {
  const enabled = qualityRubricEnabled(db);
  const record = buildQualityRubricRecord(ev);
  if (!record) return { score: baseScore, enabled, record: null, replaced: false };
  writeQualityRubricRecord(db, taskId, record);
  if (enabled && record.total !== null) {
    return { score: record.total, enabled, record, replaced: true };
  }
  return { score: baseScore, enabled, record, replaced: false };
}

// ─────────────────────────────────────────────────────────────────────────────
// 低分补齐：`rubric_gap`（维度 / 得分 / 阈值 / 来源 / 证据指针）
// ─────────────────────────────────────────────────────────────────────────────

/** 缺口里的一维（阈值取该维 `bands.mid`——低于它即「低带」）。 */
export interface RubricGapDim {
  dim: RubricDimensionId;
  label: string;
  score: number;
  threshold: number;
  source: RubricSource;
}

/** 低分缺口（`band === 'low'` 才有；随自省提案 payload 落账为 `rubric_gap`）。 */
export interface RubricGap {
  version: string;
  total: number | null;
  band: 'low';
  dims: RubricGapDim[];
  /** 证据指针（从哪笔账读出来的）。 */
  evidence: string;
}

/**
 * 由一份 rubric 记录产缺口：`band !== 'low'` ⇒ `null`（不低分不附缺口）。
 * 维度取「低于本维 mid 阈值」的那几维（没有低于的 ⇒ 取最低两维，保证缺口可操作、不空手）。
 */
export function rubricGapOf(record: QualityRubricRecord | null, evidence: string): RubricGap | null {
  if (!record || record.band !== 'low') return null;
  const all: Array<RubricGapDim & { mid: number }> = [];
  for (const id of RUBRIC_DIMENSIONS) {
    const score = record.dims[id];
    if (typeof score !== 'number' || !Number.isFinite(score)) continue;
    const spec = RUBRIC_DIMENSION_SPECS[id];
    all.push({ dim: id, label: spec.label, score, threshold: spec.bands.mid, source: spec.source, mid: spec.bands.mid });
  }
  let picked = all.filter((d) => d.score < d.mid);
  if (picked.length === 0) picked = [...all].sort((a, b) => a.score - b.score).slice(0, 2);
  picked.sort((a, b) => (a.score - a.mid) - (b.score - b.mid) || a.dim.localeCompare(b.dim));
  return {
    version: record.version,
    total: record.total,
    band: 'low',
    dims: picked.map(({ dim, label, score, threshold, source }) => ({ dim, label, score, threshold, source })),
    evidence,
  };
}

/** 缺口一句话（写进任务描述/提案 note；与 `rubric_gap` 同源，不另写一份口径）。 */
export function formatRubricGapLine(gap: RubricGap | null | undefined): string {
  if (!gap) return '';
  const head = `标准卡缺口（v${gap.version}，低分${gap.total != null ? ` 总分 ${gap.total}` : ''}）：`;
  const body = gap.dims.map((d) => `${d.label}(${d.dim}) ${d.score} < ${d.threshold}`).join(' · ');
  return `${head}${body || '（无维度数据）'} — 证据：${gap.evidence}`;
}

/** 从 `payload_json` 里读回 `rubric_gap`（形状不全 ⇒ null，**不假装有缺口**）。 */
export function parseRubricGap(raw: unknown): RubricGap | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const o = raw as Record<string, unknown>;
  if (o.band !== 'low') return null;
  if (typeof o.version !== 'string' || !o.version) return null;
  const dimsRaw = Array.isArray(o.dims) ? o.dims : [];
  const dims: RubricGapDim[] = [];
  for (const d of dimsRaw) {
    if (!d || typeof d !== 'object') continue;
    const r = d as Record<string, unknown>;
    const dim = r.dim;
    if (typeof dim !== 'string' || !(RUBRIC_DIMENSIONS as readonly string[]).includes(dim)) continue;
    const score = Number(r.score);
    const threshold = Number(r.threshold);
    if (!Number.isFinite(score) || !Number.isFinite(threshold)) continue;
    const spec = RUBRIC_DIMENSION_SPECS[dim as RubricDimensionId];
    dims.push({
      dim: dim as RubricDimensionId,
      label: typeof r.label === 'string' && r.label ? r.label : spec.label,
      score,
      threshold,
      source: (typeof r.source === 'string' && r.source ? r.source : spec.source) as RubricSource,
    });
  }
  if (dims.length === 0) return null;
  return {
    version: o.version,
    total: typeof o.total === 'number' && Number.isFinite(o.total) ? o.total : null,
    band: 'low',
    dims,
    evidence: typeof o.evidence === 'string' ? o.evidence : '',
  };
}

/**
 * 从近期低分任务里读出缺口（`self-evolve-scan` 的 `generateQualityLowProposals` 用）。
 *
 * 口径：只认**有 rubric 账且 band === 'low'** 的行（影子模式落下的账即可用）；逐维取**最低分**
 * 作为缺口值（同一维多次低分时找最差的那次），证据指针写清任务 id 与账位。读不到 ⇒ null。
 */
export function readRubricGapForLowTasks(db: Database.Database, sinceIso: string, bandLimit: number): RubricGap | null {
  try {
    const rows = db.prepare(
      'SELECT id, context_json FROM wa_tasks WHERE updated_at >= ? AND quality_score IS NOT NULL AND quality_score < ? ORDER BY updated_at DESC LIMIT 100',
    ).all(sinceIso, bandLimit) as Array<{ id?: string; context_json?: string }>;
    let version = '';
    let total: number | null = null;
    const worst = new Map<RubricDimensionId, number>();
    const ids: string[] = [];
    for (const row of rows) {
      let ctx: unknown = null;
      try { ctx = JSON.parse(row.context_json || '{}'); } catch { ctx = null; }
      const rec = readQualityRubricRecord(ctx);
      if (!rec || rec.band !== 'low') continue;
      if (!version) version = rec.version;
      if (total === null && rec.total !== null) total = rec.total;
      if (row.id) ids.push(row.id);
      for (const id of RUBRIC_DIMENSIONS) {
        const v = rec.dims[id];
        if (typeof v !== 'number' || !Number.isFinite(v)) continue;
        const prev = worst.get(id);
        if (prev === undefined || v < prev) worst.set(id, v);
      }
    }
    if (!version || worst.size === 0) return null;
    const dims: RubricGapDim[] = [];
    for (const id of RUBRIC_DIMENSIONS) {
      const score = worst.get(id);
      if (score === undefined) continue;
      const spec = RUBRIC_DIMENSION_SPECS[id];
      if (score < spec.bands.mid) dims.push({ dim: id, label: spec.label, score, threshold: spec.bands.mid, source: spec.source });
    }
    let picked = dims;
    if (picked.length === 0) {
      const all = [...worst.entries()].map(([dim, score]) => {
        const spec = RUBRIC_DIMENSION_SPECS[dim];
        return { dim, label: spec.label, score, threshold: spec.bands.mid, source: spec.source };
      }).sort((a, b) => a.score - b.score).slice(0, 2);
      picked = all;
    }
    if (picked.length === 0) return null;
    return {
      version,
      total,
      band: 'low',
      dims: picked,
      evidence: `wa_tasks.context_json.quality_rubric（${ids.slice(0, 3).join(', ')}${ids.length > 3 ? ` 等 ${ids.length} 条` : ''}）`,
    };
  } catch {
    return null;
  }
}
