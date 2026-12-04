/**
 * zx_20261130_5 S5：受控回归的 better-sqlite3 ABI 预检（只读，不自动重编）。
 *
 * 病根：桌面运行时 electron-rebuild 把共享 better-sqlite3 编成 Electron ABI；系统 node 起 ANS
 * 会 NODE_MODULE_VERSION 不符。端到端任务曾为跑 `pnpm test` 在 node_modules 里 `npm run build-release`
 * 重编为 Node ABI——这会改共享 `.node`，可能打断桌面后续加载。预检只**如实提示**，不改任何文件。
 */
import fs from 'node:fs';
import path from 'node:path';

/** 从 `.node` 二进制里读 `node_register_module_v<NNN>`；读不到返回 null（不猜）。 */
export function readNodeModuleVersion(file) {
  try {
    const buf = fs.readFileSync(file);
    const m = buf.toString('latin1').match(/node_register_module_v(\d+)/);
    return m ? Number(m[1]) : null;
  } catch {
    return null;
  }
}

/** 找本仓桌面侧的 better-sqlite3 二进制（不遍历全盘，只认两个既有落点）。 */
export function resolveBetterSqliteNode(root) {
  const candidates = [
    path.join(root, 'apps/worker-ant-desktop/node_modules/better-sqlite3/build/Release/better_sqlite3.node'),
    path.join(root, 'node_modules/.pnpm/better-sqlite3@11.10.0/node_modules/better-sqlite3/build/Release/better_sqlite3.node'),
  ];
  return candidates.find((p) => fs.existsSync(p)) || null;
}

/**
 * ABI 预检结果：`mismatch=true` 表示当前 node 与二进制 ABI 不同——环境依赖套件会失败，
 * 建议 `--skip-env` 或退出桌面/重建 ABI；`abi=null` 表示读不到（不假装匹配）。
 */
export function abiPreflight(root, currentModules = process.versions.modules) {
  const file = resolveBetterSqliteNode(root);
  if (!file) return { file: null, abi: null, current: String(currentModules), mismatch: null };
  const abi = readNodeModuleVersion(file);
  return { file, abi, current: String(currentModules), mismatch: abi !== null && String(abi) !== String(currentModules) };
}
