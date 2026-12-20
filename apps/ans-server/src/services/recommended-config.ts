/**
 * zx_20261107_1 B6「信」：推荐目录的**唯一读取处**（含币种真源 `provider_currency`）。
 *
 * 病根：`/recommended`、`/providers`、`/optimal` 三个出口各读各的，且**都不回传币种**
 *   ⇒ 界面只能按供应商名再抄一份映射，抄错就是「¥/$」印反。
 *
 * 纪律：
 *   ① 目录文件只在此处读一次并缓存（同一进程内三出口同值）；
 *   ② 币种**只认目录里有的**——查不到回 `null`（用户自建 provider 的 UUID 不在目录里，不臆造）；
 *   ③ 系统 provider 的 id 与目录 id 同源（`syncRecommendedCatalogFromFile` 按 id upsert）。
 */
import { existsSync, readFileSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

export interface RecommendedProvider {
  id: string;
  name: string;
  base_url: string;
  website: string;
  protocol: string;
  api_key_guide: unknown;
  /** zx_20261125_1：供应商范围（cn/global/local）；缺省 ⇒ 桌面按内置映射。 */
  scope?: string;
}

export interface RecommendedModel {
  id: string;
  provider_id: string;
  name: string;
  capabilities: string[];
  context_window: number;
  max_output_tokens: number;
  input_price_per_1k: number;
  output_price_per_1k: number;
  /** zx_20261219_3 S3：输入缓存命中价（每 1k tokens，与 input_price_per_1k 同币种）；缺省/未知 ⇒ 无。 */
  cache_read_price_per_1k?: number;
  description: string;
  /** zx_20261124_1：发布日期（可选，ISO `YYYY-MM-DD`）；缺省 ⇒ 未知，不猜。 */
  released_at?: string;
  /** zx_20261124_1：本轮重点新模型（供桌面「模型配置建议」识别）；缺省 ⇒ false。 */
  highlight?: boolean;
}

export interface RecommendedConfig {
  version?: string;
  updated_at?: string;
  providers: RecommendedProvider[];
  models: RecommendedModel[];
  use_cases: unknown[];
  pricing_note?: string;
  /** 供应商 id → 币种代码（如 `USD` / `CNY`）；缺该键即未知。 */
  provider_currency?: Record<string, string>;
  _note?: unknown;
}

/** zx_20261124_1：`/recommended` 信封里的目录元数据（不含逐模型价格，价格仍走 DB 行）。 */
export interface RecommendedCatalogMeta {
  version: string | null;
  updated_at: string | null;
  pricing_note: string | null;
}

export function catalogMetaOf(config: RecommendedConfig): RecommendedCatalogMeta {
  return {
    version: typeof config.version === 'string' && config.version.trim() ? config.version.trim() : null,
    updated_at: typeof config.updated_at === 'string' && config.updated_at.trim() ? config.updated_at.trim() : null,
    pricing_note: typeof config.pricing_note === 'string' && config.pricing_note.trim() ? config.pricing_note : null,
  };
}

let _cache: RecommendedConfig | null = null;

/**
 * zx_20261129_1「径」：推荐目录在两种布局下都要命中。
 *
 * - dev（`tsx src/index.ts` / vitest）：本文件在 `src/services/` ⇒ `../data` = `src/data/`。
 * - 打包（`ans-server/dist/index.js`）：`../data` = `ans-server/data/`（不存在），
 *   而 stage 脚本把目录放在 `ans-server/dist/data/` ⇒ 回退 `./data/`。
 *
 * 两处都不存在时返回 dev 路径，让调用方按原样抛 ENOENT——不静默落到空目录。
 */
export function resolveRecommendedConfigPath(here: string, exists: (file: string) => boolean = existsSync): string {
  const devPath = resolve(here, '../data/recommended-models.json');
  if (exists(devPath)) return devPath;
  const bundledPath = resolve(here, 'data/recommended-models.json');
  if (exists(bundledPath)) return bundledPath;
  return devPath;
}

export function getRecommendedConfig(): RecommendedConfig {
  if (!_cache) {
    const configPath = resolveRecommendedConfigPath(dirname(fileURLToPath(import.meta.url)));
    _cache = JSON.parse(readFileSync(configPath, 'utf-8')) as RecommendedConfig;
  }
  return _cache;
}

/** 币种：目录里查不到 ⇒ `null`（未知，不猜）。 */
export function providerCurrencyOf(config: RecommendedConfig, providerId: string | null | undefined): string | null {
  if (!providerId) return null;
  const cur = config.provider_currency?.[providerId];
  return typeof cur === 'string' && cur.trim() ? cur : null;
}

/**
 * zx_20261213_4 B2（F1）：供应商**人话名**的唯一派生处（目录 `providers[].name`，如
 * `bytedance` → 「字节跳动豆包（ByteDance / 火山方舟）」）。查不到 ⇒ `null`（不拿 id 冒充名字）。
 *
 * 口径与 `providerCurrencyOf` 同：只认目录里有的，用户自建 provider 的 UUID 不在目录 ⇒ 不臆造。
 */
export function providerNameOf(config: RecommendedConfig, providerId: string | null | undefined): string | null {
  if (!providerId) return null;
  const p = (config.providers ?? []).find((x) => x.id === providerId);
  const name = p?.name;
  return typeof name === 'string' && name.trim() ? name : null;
}

/**
 * zx_20261219_3 S3：按模型名查目录里的**输入缓存命中价**（每 1k tokens，同 input_price_per_1k 币种）。
 * 查不到 / 非有限 / 负数 ⇒ `null`（保守回全价，不猜）。
 */
export function cacheReadPriceOf(config: RecommendedConfig, modelName: string | null | undefined): number | null {
  const name = typeof modelName === 'string' ? modelName.trim() : '';
  if (!name || !Array.isArray(config?.models)) return null;
  const hit = config.models.find((m) => typeof m?.name === 'string' && m.name.trim() === name);
  const v = Number(hit?.cache_read_price_per_1k);
  return hit && hit.cache_read_price_per_1k !== undefined && Number.isFinite(v) && v >= 0 ? v : null;
}
