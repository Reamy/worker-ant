import fs from 'node:fs';
import path from 'node:path';

/**
 * 发行包里是否存在**真实的更新通道**（zx_20261126_1）。
 *
 * electron-builder 只在配置了 `publish` 时才把 `app-update.yml` 打进
 * `Contents/Resources/`；没有这个文件时 `checkForUpdates()` 必以 ENOENT 失败。
 * 判据刻意只看**包内清单文件**，不看配置里的 URL——配了 URL 但桶里没有 feed
 * 仍然是“没有通道”，不能让启动日志说假话。
 *
 * 抽成纯函数（不 import electron）以便 rr 直接试三态。
 */
export function updateFeedPresent(opts: {
  isPackaged: boolean;
  resourcesPath: string;
  exists?: (file: string) => boolean;
}): boolean {
  if (!opts.isPackaged) return false;
  const exists = opts.exists ?? fs.existsSync;
  return exists(path.join(opts.resourcesPath, 'app-update.yml'));
}
