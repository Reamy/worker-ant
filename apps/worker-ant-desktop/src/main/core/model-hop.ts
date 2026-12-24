/**
 * zx_20261222_1 W1（M-12 / M-26 / M-28）：换路跳的**纯函数**应用层。
 *
 * 病根：`sdk_fallback` 跨 provider 降级（如 bytedance kimi-k3.1-pro → deepseek 官方
 * `deepseek-v4-flash`）只改了 `model_name`/`url`/`api_key`/`capabilities`，而
 * `provider_id`/`provider_name`/`input_price_per_1k`/`output_price_per_1k` 仍是旧家
 * ⇒ 详情页显示「deepseek-v4-flash · 字节跳动豆包」，步级 cost 按旧家价虚高。
 *
 * 本模块零依赖（rr 可直跑真实现）：URL host → 供应商身份表 + `applyEndpointHop`。
 * 边界：只改换路的应用语义；`exec-model-select` 的选型/回验/落账仍留在原模块。
 */
export interface EndpointHop {
  url?: string;
  api_key?: string;
  model_name?: string;
  capabilities?: unknown;
  context_window?: unknown;
  // zx_20261107_1 B6：降级/沿用换路时，费用与供应商身份必须**随跳走**——否则账上仍按上一跳的价归因。
  input_price_per_1k?: unknown;
  output_price_per_1k?: unknown;
  /** zx_20261219_3 S3：缓存命中价随跳走（换路后仍按真实缓存价计费）。 */
  cache_read_price_per_1k?: unknown;
  provider_id?: unknown;
  /** zx_20261222_1 W1：供应商人话名随跳走（缺则按 URL host 派生）。 */
  provider_name?: unknown;
  provider_currency?: unknown;
  /** zx_20261222_1 W1：模型行 id 随跳走。 */
  model_id?: unknown;
}

export interface ProviderIdentity {
  provider_id?: string;
  provider_name?: string;
}

const HOST_PROVIDER_IDENTITY: ReadonlyArray<readonly [string, ProviderIdentity]> = [
  ['api.deepseek.com', { provider_id: 'deepseek', provider_name: 'DeepSeek（深度求索）' }],
  ['api.openai.com', { provider_id: 'openai', provider_name: 'OpenAI' }],
  ['api.anthropic.com', { provider_id: 'anthropic', provider_name: 'Anthropic' }],
  ['generativelanguage.googleapis.com', { provider_id: 'google', provider_name: 'Google Gemini' }],
  ['api.x.ai', { provider_id: 'xai', provider_name: 'xAI (Grok)' }],
  ['api.mistral.ai', { provider_id: 'mistral', provider_name: 'Mistral AI' }],
  ['dashscope.aliyuncs.com', { provider_id: 'qwen', provider_name: '阿里云通义千问（Qwen）' }],
  ['open.bigmodel.cn', { provider_id: 'zhipu', provider_name: '智谱AI（Zhipu AI）' }],
  ['api.moonshot.cn', { provider_id: 'moonshot', provider_name: 'Moonshot AI（月之暗面 / Kimi）' }],
  ['ark.cn-beijing.volces.com', { provider_id: 'bytedance', provider_name: '字节跳动豆包（ByteDance / 火山方舟）' }],
  ['api.minimaxi.com', { provider_id: 'minimax', provider_name: 'MiniMax（稀宇科技）' }],
  ['api.stepfun.com', { provider_id: 'stepfun', provider_name: '阶跃星辰（StepFun）' }],
  ['api.hunyuan.cloud.tencent.com', { provider_id: 'tencent', provider_name: '腾讯混元（Tencent Hunyuan）' }],
  ['api.longcat.chat', { provider_id: 'longcat', provider_name: '美团 LongCat（龙猫）' }],
  ['openrouter.ai', { provider_id: 'openrouter', provider_name: 'OpenRouter（聚合网关）' }],
];

/** 由 URL host 派生供应商身份（未知 host ⇒ `{}`，不编）。 */
export function providerIdentityFromUrl(url: string): ProviderIdentity {
  try {
    const host = new URL(String(url || '').trim()).host.toLowerCase();
    for (const [suffix, id] of HOST_PROVIDER_IDENTITY) {
      if (host === suffix || host.endsWith(`.${suffix}`)) return { ...id };
    }
  } catch { /* 坏 URL ⇒ 不派生 */ }
  return {};
}

const META_KEYS = [
  'input_price_per_1k', 'output_price_per_1k', 'cache_read_price_per_1k',
  'provider_id', 'provider_name', 'provider_currency', 'model_id',
] as const;

/**
 * 把一跳换路应用到 `modelResult` 上。
 *
 * - 常规（`replaceMeta !== true`）：旧语义逐字保留——有值的键才覆盖，缺失保持前值
 *   （`tier2`/`tier3`/成本护栏沿用）。
 * - 跨 provider 降级（`replaceMeta === true`）：hop 未带的身份/价格键**不保留上一跳旧值**
 *   （旧 provider 的价不应记到新家头上）；`provider_id`/`provider_name` 缺失时按 URL host 派生，
 *   仍缺则删除；价格缺失删除（让 `ModelSelection` 如实 null「没有这个数」）。
 */
export function applyEndpointHop(
  modelResult: Record<string, unknown>,
  hop: EndpointHop,
  apiKeyPolicy: 'reuse' | 'drop',
  opts: { replaceMeta?: boolean } = {},
): void {
  modelResult.url = hop.url || modelResult.url;
  modelResult.model_name = hop.model_name || modelResult.model_name;
  modelResult.api_key = hop.api_key || (apiKeyPolicy === 'reuse' ? modelResult.api_key : '') || '';
  if (Array.isArray(hop.capabilities)) modelResult.capabilities = hop.capabilities;
  else delete modelResult.capabilities;
  if (hop.context_window !== undefined) modelResult.context_window = hop.context_window;

  const replaceMeta = opts.replaceMeta === true;
  for (const k of META_KEYS) {
    if (hop[k] !== undefined) {
      modelResult[k] = hop[k];
    } else if (replaceMeta) {
      delete modelResult[k];
    }
  }
  if (replaceMeta && modelResult.provider_id === undefined && modelResult.provider_name === undefined) {
    const derived = providerIdentityFromUrl(String(hop.url || modelResult.url || ''));
    if (derived.provider_id) modelResult.provider_id = derived.provider_id;
    if (derived.provider_name) modelResult.provider_name = derived.provider_name;
  } else if (replaceMeta) {
    const derived = providerIdentityFromUrl(String(hop.url || modelResult.url || ''));
    if (modelResult.provider_id === undefined && derived.provider_id) modelResult.provider_id = derived.provider_id;
    if (modelResult.provider_name === undefined && derived.provider_name) modelResult.provider_name = derived.provider_name;
  }
}

/** 账户级故障备用跳（`mr.fallback`）的形状（zx_20261222_1 W1）：身份与价格随跳走。 */
export interface SdkFallbackCfg {
  url?: string;
  api_key?: string;
  model_name?: string;
  capabilities?: string[];
  provider_id?: string;
  provider_name?: string;
  model_id?: string;
  input_price_per_1k?: number;
  output_price_per_1k?: number;
  cache_read_price_per_1k?: number;
  provider_currency?: string;
}

/** 把 `mr.fallback` 收成可落库的 `retryCtx.sdk_fallback`（保留身份与价格；undefined 键不落）。 */
export function sdkFallbackRecordFrom(cfg: SdkFallbackCfg): Record<string, unknown> {
  const rec: Record<string, unknown> = {
    url: cfg.url, api_key: cfg.api_key || '', model_name: cfg.model_name, capabilities: cfg.capabilities,
  };
  for (const k of ['provider_id', 'provider_name', 'model_id', 'input_price_per_1k', 'output_price_per_1k', 'cache_read_price_per_1k', 'provider_currency'] as const) {
    if (cfg[k] !== undefined) rec[k] = cfg[k];
  }
  return rec;
}
