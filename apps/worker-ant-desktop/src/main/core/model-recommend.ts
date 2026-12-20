/**
 * zx_20261217_2 S6「建任务模型推荐」——**按任务类别给 top-3 + 一行理由 + 价格**（纯函数，零 IO）。
 *
 * 病根：建任务那一刻，用户面对「模型」一栏只有空白（或靠记忆手填模型名）。能力词表、能力闸、
 *   模型目录都在册，但**没有任何一处把「这个类别的任务该用谁」说出来**。
 *
 * 口径（与执行侧同尺，不另立第二套）：
 *   ① 需求能力取自 `deriveModelCapabilities(archetype, { hasMedia })`（底线 `chat`/`function-calling` + 形态附加）；
 *   ② 硬需能力（`CAPABILITY_DEMAND[c] === 'hard'`）缺任何一项 ⇒ **不进候选**——与执行侧硬需闸同一分档；
 *      软需能力缺项**不排除**（可续跑），只在排序上靠后（缺得少者优先）；
 *   ③ 明确不可用（`available === false`）⇒ 不进候选（没有 active 端点跑不起来；ANS 目录已派生该布尔）；
 *      判据同源 `isModelAvailableRow`（`availableCatalogRows` 供下拉过滤共用，见 zx_20261218_12 S6）；
 *   ④ 排序键（全序 ⇒ **与输入顺序无关**）：软需缺项数 → 有价优先 → 输入+输出**加权价**升序 →
 *      明确可用优先 → 模型名（码点序）→ `provider_id`；同名模型只留最优那条（覆盖写入按模型名）；
 *   ⑤ 价格/币种**取不到 ⇒ `null`**：不补 0、不默认 CNY（0 是「免费」这个合法价，与「未知」不是一件事）；
 *   ⑥ 纯函数：无随机、无时钟、无环境依赖 ⇒ 同输入必得同输出。
 *
 * 零重依赖纪律：只引 `model-request.ts` / `model-availability.ts`（均零依赖纯模块）——渲染层可直接 import
 *   （与 `model-availability.ts` 同范式），Vite 打包不会带进 main 的重依赖。
 */
import type { TaskArchetype } from './task-archetype.js';
import { CAPABILITY_DEMAND, compareModelCapabilities, deriveModelCapabilities } from './model-request.js';
import { parseModelCapabilities } from './model-availability.js';
import { categoryStrengthOf, TASK_FIT_CATEGORY_LABEL, type TaskFitCategory } from '@worker-ant/shared-types';
import { taskCategoryOf } from './model-category-fit.js';

/** zx_20261219_2 S3：类别契合人话（唯一成文处）：`规划首选（强 5）` / `编码可用（强 3）` / `视觉设计·未评估`。 */
export function categoryFitText(category: TaskFitCategory, strength: number | null): string {
  const label = TASK_FIT_CATEGORY_LABEL[category];
  if (strength === null) return `${label}·未评估`;
  const tier = strength >= 5 ? '首选' : strength >= 3 ? '可用' : '兜底';
  return `${label}${tier}（强 ${strength}）`;
}

/** 推荐条数上限（米勒 7±2：候选固定 3 个；不展示全目录长表）。 */
export const RECOMMEND_LIMIT = 3;

/** 表单「自动」这一档的取值（选它 ⇒ 不写 `context_json.model_override`，走自动选型）。 */
export const AUTO_MODEL_CHOICE = 'auto';

/**
 * 输入+输出**加权**单价的两个权重（常量 ⇒ 可复算、可解释）。
 * 口径：智能体任务的输入 token 通常远多于输出（上下文/文件注入），故输入权重更高；
 *   但仍计入输出价——「输出贵得离谱」的模型不该排前面。
 */
export const RECOMMEND_PRICE_WEIGHTS = { input: 0.7, output: 0.3 } as const;

/**
 * ANS 目录行（`GET /api/v1/models` 的元素）。
 * 币种由调用方从 `/api/v1/models/providers` 的 `currency` 合并进 `provider_currency`（缺 ⇒ 不填/`null`）。
 */
export interface RecommendCatalogRow {
  name?: unknown;
  id?: unknown;
  provider_id?: unknown;
  provider_name?: unknown;
  capabilities?: unknown;
  input_price_per_1k?: unknown;
  output_price_per_1k?: unknown;
  provider_currency?: unknown;
  available?: unknown;
}

/**
 * 模型目录行「可用」的**唯一判据**（同源一处）：`available !== false`。
 *   - `available === false` ⇒ 不可用（ANS `/api/v1/models` 已派生：status==='active' ∧ enabled!==0 ∧ endpoint_count>0）；
 *   - `available === true` 或缺字段（旧数据 / 未带该字段的目录）⇒ 按可列处理，**不误杀**；
 *   - 非对象行 ⇒ 不可列。
 * 与 `recommendModels` 内「明确不可用不进候选」同一把尺；下拉过滤与推荐共用它，不另立第二份判据。
 */
export function isModelAvailableRow(row: unknown): boolean {
  if (!row || typeof row !== 'object') return false;
  return (row as { available?: unknown }).available !== false;
}

/**
 * 只留**可用**的目录行（保原顺序、不改行对象）；输入非数组/null/undefined ⇒ `[]`。
 * 下拉候选过滤的唯一入口（`TaskModelOverrideCard` / `ModelRecommendField` 共用）。
 */
export function availableCatalogRows<T>(rows: readonly T[] | null | undefined): T[] {
  const list: readonly T[] = Array.isArray(rows) ? rows : [];
  return list.filter((r) => isModelAvailableRow(r));
}

/**
 * zx_20261218_13 B3（M-25）：**先过滤可用性、再按模型名去重**（保原顺序、不改行对象）。
 *
 * 病根：旧实现先去重再过滤——同名模型若「不可用行排在前面」（现网 `glm-5.4`：2026-12-15
 *  enabled=1/ep=0 的不可用行 created_at 更晚），可用那行会被去重吃掉 ⇒ 5 个可用只出 4 个。
 * 口径：先 `isModelAvailableRow` 过滤，再按 `name`（trim）去重，同名只保留**第一条可用行**。
 * 非对象/空名/缺 name 的行跳过；非数组/null/undefined ⇒ `[]`。
 */
export function availableUniqueModelRows<T extends { name?: unknown }>(rows: readonly T[] | null | undefined): T[] {
  const list = availableCatalogRows(rows);
  const out: T[] = [];
  const seen = new Set<string>();
  for (const row of list) {
    const name = String((row as { name?: unknown })?.name ?? '').trim();
    if (!name || seen.has(name)) continue;
    seen.add(name);
    out.push(row);
  }
  return out;
}

export interface ModelRecommendation {
  /** 模型名（写入 `context_json.model_override` 用的就是它）。 */
  model: string;
  modelId: string;
  providerId: string;
  providerName: string;
  /** 能力匹配（命中/总需求，如 `3/3`）；缺项在 `reason` 里点名。 */
  capabilityMatch: string;
  /** 每 1k tokens 输入价；未知 ⇒ `null`（不补 0）。 */
  inputPricePer1k: number | null;
  outputPricePer1k: number | null;
  /** 币种代码（`USD`/`CNY`…）；未知 ⇒ `null`（不默认 CNY）。 */
  currency: string | null;
  /** 一行理由（能力匹配 + 价格 + 类别契合；不含换行）。 */
  reason: string;
  /** zx_20261219_2 S3：四类任务的类别契合（非四类任务无此键）。 */
  categoryFit?: { category: TaskFitCategory; label: string; strength: number | null };
}

export interface RecommendModelsInput {
  archetype: TaskArchetype;
  catalog: readonly RecommendCatalogRow[] | unknown;
  /** 默认 3（`RECOMMEND_LIMIT`）；非正/非有限 ⇒ 用默认。 */
  limit?: number;
  /** 有图片族附件 ⇒ 硬需 `vision`（与执行侧 `deriveModelCapabilities(archetype, { hasMedia })` 同参）。 */
  hasMedia?: boolean;
  /** zx_20261219_2 S3：规划子档（true ⇒ 类别按 planning 排序；缺省 false）。 */
  planProfile?: boolean;
}

function finiteNumberOrNull(v: unknown): number | null {
  return typeof v === 'number' && Number.isFinite(v) ? v : null;
}

function trimmedString(v: unknown): string {
  return typeof v === 'string' ? v.trim() : '';
}

/** 加权单价；**任一价缺失 ⇒ `null`**（不补 0：0 是「免费」这个合法价，与「未知」不是一件事）。 */
export function weightedPriceOf(inputPricePer1k: number | null, outputPricePer1k: number | null): number | null {
  if (inputPricePer1k === null || outputPricePer1k === null) return null;
  return inputPricePer1k * RECOMMEND_PRICE_WEIGHTS.input + outputPricePer1k * RECOMMEND_PRICE_WEIGHTS.output;
}

/**
 * 价格的**唯一成文处**（两个数字；缺失写「未知」，不补 0、不默认 CNY）。
 * 用币种**代码**（`USD`/`CNY`）而非符号——符号是渲染层词表，core 不复制它。
 */
export function priceSummaryText(p: {
  inputPricePer1k?: number | null;
  outputPricePer1k?: number | null;
  currency?: string | null;
}): string {
  const cur = trimmedString(p.currency);
  const inNum = finiteNumberOrNull(p.inputPricePer1k);
  const outNum = finiteNumberOrNull(p.outputPricePer1k);
  const inTxt = inNum === null ? '未知' : String(inNum);
  const outTxt = outNum === null ? '未知' : String(outNum);
  return `输入 ${inTxt} / 输出 ${outTxt}${cur ? ` ${cur}` : '（币种未知）'}（每 1k tokens）`;
}

/** 「为什么推荐」浮层的一行文案（能力匹配 + 价格）——详情页芯片与表单候选共用这一处成文。 */
export function recommendWhyText(p: {
  capabilityMatch?: string | null;
  inputPricePer1k?: number | null;
  outputPricePer1k?: number | null;
  currency?: string | null;
}): string {
  const cap = trimmedString(p.capabilityMatch) || '未知';
  return `能力匹配=${cap} · 价格=${priceSummaryText(p)}`;
}

/** 表单选择值 → 任务级覆盖写入值：`auto`（或空）⇒ `null`（**清除**覆盖）；模型名原样（trim）。 */
export function modelChoiceToOverride(choice: string | null | undefined): string | null {
  const v = trimmedString(choice);
  if (!v || v === AUTO_MODEL_CHOICE) return null;
  return v;
}

interface Scored {
  rec: ModelRecommendation;
  softMissing: number;
  weighted: number | null;
  /** `true` = ANS 目录明说可用；`null`（未声明）排在其后。 */
  avail: boolean | null;
  /** zx_20261219_2 S3：类别强度（未评估 ⇒ -1，排在已评估之后；非四类恒 -1 ⇒ 旧次序不变）。 */
  categoryStrength: number;
}

/**
 * 按任务类别推荐 top-N 模型（纯函数，默认 3 条）。
 * 硬需能力不足 / 明确不可用的模型**不进候选**；价格/币种缺失取 `null` 且排序照常（见文件头 ①–⑥）。
 */
export function recommendModels(input: RecommendModelsInput): ModelRecommendation[] {
  const demand = deriveModelCapabilities(input.archetype, { hasMedia: input.hasMedia === true });
  const rows = Array.isArray(input.catalog) ? (input.catalog as RecommendCatalogRow[]) : [];
  const rawLimit = Number(input.limit);
  const limit = Number.isFinite(rawLimit) && rawLimit > 0 ? Math.floor(rawLimit) : RECOMMEND_LIMIT;
  const category = taskCategoryOf({ archetype: input.archetype, planProfile: input.planProfile });

  const scored: Scored[] = [];
  for (const row of rows) {
    if (!row || typeof row !== 'object') continue;
    const model = trimmedString(row.name);
    if (!model) continue;
    // 明确不可用 ⇒ 不进候选（没有 active 端点，选了也跑不起来）；判据同源 `isModelAvailableRow`。
    if (!isModelAvailableRow(row)) continue;
    const caps = parseModelCapabilities(row.capabilities);
    const cmp = compareModelCapabilities(demand, { capabilities: caps });
    const missing = cmp ? cmp.missing : demand.slice();
    const hardMissing = missing.filter((c) => CAPABILITY_DEMAND[c] === 'hard');
    // 硬需能力不足 ⇒ 不进候选（与执行侧硬需闸同一分档，不放宽）。
    if (hardMissing.length > 0) continue;
    const softMissing = missing.filter((c) => CAPABILITY_DEMAND[c] !== 'hard');
    const inputPricePer1k = finiteNumberOrNull(row.input_price_per_1k);
    const outputPricePer1k = finiteNumberOrNull(row.output_price_per_1k);
    const currency = trimmedString(row.provider_currency) || null;
    const strength = category ? categoryStrengthOf(model, category) : null;
    const rec: ModelRecommendation = {
      model,
      modelId: trimmedString(row.id),
      providerId: trimmedString(row.provider_id),
      providerName: trimmedString(row.provider_name),
      capabilityMatch: `${demand.length - missing.length}/${demand.length}`,
      inputPricePer1k,
      outputPricePer1k,
      currency,
      reason: '',
      ...(category ? { categoryFit: { category, label: TASK_FIT_CATEGORY_LABEL[category], strength } } : {}),
    };
    const absent = softMissing.length > 0 ? `（缺 ${softMissing.join('、')}）` : '';
    const fitTxt = category ? ` · 类别契合：${categoryFitText(category, strength)}` : '';
    rec.reason = `能力匹配 ${rec.capabilityMatch}${absent} · 价格 ${priceSummaryText({ inputPricePer1k, outputPricePer1k, currency })}${fitTxt}`;
    scored.push({
      rec,
      softMissing: softMissing.length,
      weighted: weightedPriceOf(inputPricePer1k, outputPricePer1k),
      avail: row.available === true ? true : null,
      categoryStrength: strength === null ? -1 : strength,
    });
  }

  scored.sort((a, b) => {
    // ⓪ zx_20261219_2 S3：四类任务先按类别强度降序（已评估在前；非四类/全未评估 ⇒ 恒等，旧次序不变）
    if (a.categoryStrength !== b.categoryStrength) return b.categoryStrength - a.categoryStrength;
    // ① 能力匹配：软需缺项少者优先
    if (a.softMissing !== b.softMissing) return a.softMissing - b.softMissing;
    // ② 有价优先（价格未知不是 0 价，不冒充最便宜）
    const aUnknown = a.weighted === null ? 1 : 0;
    const bUnknown = b.weighted === null ? 1 : 0;
    if (aUnknown !== bUnknown) return aUnknown - bUnknown;
    if (aUnknown === 0 && bUnknown === 0 && a.weighted !== b.weighted) {
      return (a.weighted as number) - (b.weighted as number);
    }
    // ③ 可用性：明确可用者在前（未声明 ⇒ 其后）
    const aAvail = a.avail === true ? 0 : 1;
    const bAvail = b.avail === true ? 0 : 1;
    if (aAvail !== bAvail) return aAvail - bAvail;
    // ④ 确定性 tie-break（全序 ⇒ 与输入顺序无关）
    if (a.rec.model !== b.rec.model) return a.rec.model < b.rec.model ? -1 : 1;
    if (a.rec.providerId !== b.rec.providerId) return a.rec.providerId < b.rec.providerId ? -1 : 1;
    return 0;
  });

  // 同名模型只留排序最前的那条（任务级覆盖**按模型名**写，同名两条会写出歧义）。
  const out: ModelRecommendation[] = [];
  const seen = new Set<string>();
  for (const s of scored) {
    if (seen.has(s.rec.model)) continue;
    seen.add(s.rec.model);
    out.push(s.rec);
    if (out.length >= limit) break;
  }
  return out;
}
