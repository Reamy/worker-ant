/**
 * zx_20261220_4 S3：懒加载页面包装——动态导入失败时按 `chunkRecovery` 冷却判据尝试自动重载一次；
 * 冷却窗内（或非 chunk 错误）原样抛出，交给 ErrorBoundary 展示友好错误页。
 */
import { lazy, type ComponentType } from 'react';
import { classifyChunkRecovery, isChunkLoadError } from './chunkRecovery';

export function lazyWithChunkRecovery<T extends ComponentType<any>>(
  loader: () => Promise<{ default: T }>,
): ReturnType<typeof lazy<T>> {
  return lazy(async () => {
    try {
      return await loader();
    } catch (err) {
      if (isChunkLoadError(err) && classifyChunkRecovery({ error: err }) === 'reload') {
        // 已触发自动重载：返回永不 resolve 的 Promise，等待页面刷新（不先闪错误页）。
        return new Promise<never>(() => {});
      }
      throw err;
    }
  });
}
