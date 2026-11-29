/**
 * zx_20261129_1「径」：推荐目录在 dev 与打包版两种布局下都要命中。
 *
 * 病根：`getRecommendedConfig()` 原先只试 `../data/`。
 *   - dev：`src/services/../data` = `src/data`（对）
 *   - 打包：`dist/index.js` 的 `../data` = `ans-server/data`（错），
 *     而 stage 脚本把目录放在 `ans-server/dist/data/` ⇒ 500。
 *
 * 本测试只测**路径解析纯函数**，不碰真实文件系统（注入 exists）。
 */
import { describe, it, expect } from 'vitest';
import { resolveRecommendedConfigPath } from '../services/recommended-config.js';

describe('resolveRecommendedConfigPath', () => {
  it('dev 布局：src/services → src/data', () => {
    const here = '/repo/apps/ans-server/src/services';
    const want = '/repo/apps/ans-server/src/data/recommended-models.json';
    expect(resolveRecommendedConfigPath(here, (p) => p === want)).toBe(want);
  });

  it('打包布局：dist → dist/data 回退命中', () => {
    const here = '/app/ans-server/dist';
    const want = '/app/ans-server/dist/data/recommended-models.json';
    expect(resolveRecommendedConfigPath(here, (p) => p === want)).toBe(want);
  });

  it('两处都没有：保留 dev 路径，交给调用方抛 ENOENT', () => {
    const here = '/missing/ans-server/dist';
    expect(resolveRecommendedConfigPath(here, () => false)).toBe('/missing/ans-server/data/recommended-models.json');
  });
});
