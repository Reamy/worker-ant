/**
 * zx_20261125_3 B2「陈」：**引擎构建陈旧可见性**（零 electron 依赖，rr 可直跑）。
 *
 * 真标本（2026-11-25）：桌面进程 13:03 启动；`zx_20261125_2` 15:46 提交；任务 14:22–15:16
 * 全程跑旧引擎（三个任务 `run_features.build=zx_20261125_1`），用户以为新规则已生效。
 * 本模块只做**事实判定**：源码/产物 mtime 是否晚于进程启动；UI 据此提示“请重启”。
 * 不做热更新，也不假装知道运行中进程的真实 build（`loadedBuild` 如实 null）。
 */
import fs from 'node:fs';
import path from 'node:path';

export interface EngineBuildInfo {
  sourceAvailable: boolean;
  sourceBuild: string | null;
  sourceMtimeMs: number | null;
  distMtimeMs: number | null;
  processStartedAtMs: number;
  stale: boolean;
  reason: string;
}

export function isProcessOlderThanFiles(
  processStartedAtMs: number,
  mtimes: Array<number | null | undefined>,
  graceMs = 2000,
): boolean {
  const newest = mtimes.filter((m): m is number => typeof m === 'number' && Number.isFinite(m)).reduce((a, b) => Math.max(a, b), 0);
  return newest > processStartedAtMs + Math.max(0, graceMs);
}

export function parseBuildTagFromSource(text: string): string | null {
  const m = String(text || '').match(/build:\s*'(zx_[0-9_]+)'/);
  return m?.[1] ?? null;
}

function statMtime(file: string): number | null {
  try { return fs.statSync(file).mtimeMs; } catch { return null; }
}

export function readEngineBuildInfo(opts: {
  repoRoot: string | null;
  processStartedAtMs: number;
  graceMs?: number;
  sourceRel?: string;
  distRel?: string;
}): EngineBuildInfo {
  const sourceRel = opts.sourceRel ?? 'apps/worker-ant-desktop/src/main/core/agent-executor.ts';
  const distRel = opts.distRel ?? 'apps/worker-ant-desktop/dist/main/index.js';
  if (!opts.repoRoot) {
    return {
      sourceAvailable: false, sourceBuild: null, sourceMtimeMs: null, distMtimeMs: null,
      processStartedAtMs: opts.processStartedAtMs, stale: false,
      reason: '无源码（打包版或未找到仓库根）；不判定陈旧',
    };
  }
  const sourcePath = path.join(opts.repoRoot, sourceRel);
  const distPath = path.join(opts.repoRoot, distRel);
  const sourceMtimeMs = statMtime(sourcePath);
  const distMtimeMs = statMtime(distPath);
  let sourceBuild: string | null = null;
  try { sourceBuild = parseBuildTagFromSource(fs.readFileSync(sourcePath, 'utf-8')); } catch { /* 读不到如实 null */ }
  const sourceNewer = sourceMtimeMs != null && sourceMtimeMs > opts.processStartedAtMs + Math.max(0, opts.graceMs ?? 2000);
  const distNewer = distMtimeMs != null && distMtimeMs > opts.processStartedAtMs + Math.max(0, opts.graceMs ?? 2000);
  const stale = isProcessOlderThanFiles(opts.processStartedAtMs, [sourceMtimeMs, distMtimeMs], opts.graceMs);
  const reason = stale
    ? [sourceNewer ? '源码在进程启动后更新' : '', distNewer ? '产物在进程启动后更新' : ''].filter(Boolean).join('；')
    : '源码/产物均不晚于进程启动';
  return {
    sourceAvailable: sourceMtimeMs != null,
    sourceBuild,
    sourceMtimeMs,
    distMtimeMs,
    processStartedAtMs: opts.processStartedAtMs,
    stale,
    reason,
  };
}
