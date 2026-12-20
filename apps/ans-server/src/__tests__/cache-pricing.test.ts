import { describe, it, expect } from 'vitest';
import { cacheReadPriceOf, getRecommendedConfig } from '../services/recommended-config.js';

describe('cacheReadPriceOf (zx_20261219_3 S3)', () => {
  const cfg = getRecommendedConfig();
  it('查目录中有缓存单价的模型', () => {
    expect(cacheReadPriceOf(cfg, 'deepseek-v4-flash')).toBe(0.00004);
    expect(cacheReadPriceOf(cfg, 'glm-5.4')).toBe(0.002);
    expect(cacheReadPriceOf(cfg, 'kimi-k3.1-pro')).toBe(0.0013);
  });
  it('未知/空/大小写不匹配的模型 ⇒ null（不猜）', () => {
    expect(cacheReadPriceOf(cfg, 'unknown-model-xyz')).toBeNull();
    expect(cacheReadPriceOf(cfg, '')).toBeNull();
    expect(cacheReadPriceOf(cfg, null)).toBeNull();
  });
  it('目录所有已标注缓存价合法且不超过输入价', () => {
    const annotated = (cfg.models ?? []).filter((m) => m.cache_read_price_per_1k !== undefined);
    expect(annotated.length).toBeGreaterThanOrEqual(20);
    for (const m of annotated) {
      expect(m.cache_read_price_per_1k).toBeGreaterThan(0);
      expect(m.cache_read_price_per_1k).toBeLessThanOrEqual(m.input_price_per_1k);
    }
  });
});
