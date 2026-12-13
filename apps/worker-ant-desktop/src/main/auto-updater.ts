import pkg from 'electron-updater';
const { autoUpdater } = pkg;
import { app, BrowserWindow, dialog } from 'electron';
import path from 'node:path';
import { updateFeedPresent } from './core/update-feed.js';
import { cleanupUpdateParts, resumableDownload } from './core/resumable-download.js';
import { createElectronNetAdapter } from './core/update-download-net.js';

let updateCheckInterval: ReturnType<typeof setInterval> | null = null;

/** 安装阶段失败时保留的残件保留期；过期由启动清理回收。 */
const UPDATE_PART_MAX_AGE_MS = 14 * 24 * 3600_000;

interface UpdaterProgressLike {
  total: number;
  delta: number;
  transferred: number;
  percent: number;
  bytesPerSecond: number;
}
interface UpdaterDownloadOptionsLike {
  headers?: Record<string, unknown>;
  sha512?: string;
  onProgress?: (info: UpdaterProgressLike) => void;
  cancellationToken?: { cancellationRequested?: boolean; cancelled?: boolean };
}
interface HttpExecutorLike {
  download: (url: URL | string, destination: string, options: UpdaterDownloadOptionsLike) => Promise<string>;
}

function toStringHeaders(headers: Record<string, unknown> | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(headers ?? {})) {
    if (typeof v === 'string') out[k] = v;
    else if (typeof v === 'number') out[k] = String(v);
  }
  return out;
}

/**
 * zx_20261205_1「续」：把 electron-updater 的唯一下载口换成可续传实现。
 *
 * 三平台（mac zip / NSIS exe / AppImage）都只经过 `httpExecutor.download`，故文件选择、
 * sha512 校验、安装与进度事件仍留在更新器内；本层只解决「断了能接上」。
 * 取不到这条内部缝隙时**降级为原生下载**（功能少一项，更新本身不受影响）。
 */
export function installResumableDownloader(updater: unknown): boolean {
  const executor = (updater as { httpExecutor?: Partial<HttpExecutorLike> } | null)?.httpExecutor;
  if (!executor || typeof executor.download !== 'function') {
    console.warn('[更新] 当前 electron-updater 无 httpExecutor.download，续传降级为原生下载');
    return false;
  }
  const partDir = path.join(app.getPath('userData'), 'update-cache');
  const session = (updater as { netSession?: unknown }).netSession;

  void cleanupUpdateParts(partDir, { maxAgeMs: UPDATE_PART_MAX_AGE_MS })
    .then((n) => {
      if (n > 0) console.log(`[更新] 已清理过期下载残件 ${n} 个`);
    })
    .catch(() => {
      /* 清理失败不影响更新 */
    });

  executor.download = async (url, destination, options) => {
    const urlStr = typeof url === 'string' ? url : url.toString();
    let lastTransferred = 0;
    await resumableDownload({
      url: urlStr,
      destination,
      partDir,
      sha512: options?.sha512,
      headers: toStringHeaders(options?.headers),
      onProgress: (p) => {
        const delta = Math.max(0, p.transferred - lastTransferred);
        lastTransferred = p.transferred;
        options?.onProgress?.({
          total: p.total,
          delta,
          transferred: p.transferred,
          percent: p.percent,
          bytesPerSecond: p.bytesPerSecond,
        });
      },
      cancellationToken: options?.cancellationToken,
      adapter: createElectronNetAdapter(session),
      onLog: (line) => console.log(`[更新] ${line}`),
    });
    return destination;
  };

  console.log('[更新] 已启用断点续传下载器');
  return true;
}

/**
 * 是否配置了**真实的更新通道**。
 * electron-builder 只在配置了 `publish` 时才把 `app-update.yml` 打进包（本仓自
 * zx_20261126_1 起配了 generic + R2，见 electron-builder.yml）。无此文件时
 * `checkForUpdates()` 必以 ENOENT 失败，每次启动都刷一条"更新失败"——那是不存在的故障。
 * 故无通道时**不发起检查**，如实说明原因。判据本体在 core/update-feed.ts（可被 rr 直接试）。
 */
function hasUpdateFeed(): boolean {
  return updateFeedPresent({
    isPackaged: app.isPackaged,
    resourcesPath: process.resourcesPath,
  });
}

export function initAutoUpdater(opts: { beforeInstall?: () => Promise<void> } = {}): void {
  // 配置更新源（electron-builder publish 配置）
  autoUpdater.autoDownload = false; // 用户可选择是否下载
  autoUpdater.allowDowngrade = false;
  // zx_20261205_1：弱网下差分下载（不可续的多段 Range 小请求）先失败再回退只会白等，
  //   全量续传的可预测性优先（代价：不再省流量）。
  autoUpdater.disableDifferentialDownload = true;
  installResumableDownloader(autoUpdater);

  autoUpdater.on('checking-for-update', () => {
    sendToRenderer('update:status', { status: 'checking' });
  });

  autoUpdater.on('update-available', (info) => {
    sendToRenderer('update:status', { status: 'available', version: info.version });
    const win = BrowserWindow.getAllWindows()[0];
    if (!win) return;

    dialog.showMessageBox(win, {
      type: 'info',
      title: '发现新版本',
      message: `工蚁 ${info.version} 可用`,
      detail: `当前版本将更新到 ${info.version}。是否立即下载？`,
      buttons: ['立即下载', '稍后提醒'],
      defaultId: 0,
    }).then(({ response }) => {
      if (response === 0) {
        sendToRenderer('update:status', { status: 'downloading' });
        autoUpdater.downloadUpdate().catch((err) => {
          console.error('[更新] 下载失败:', err.message);
        });
      }
    });
  });

  autoUpdater.on('update-not-available', () => {
    sendToRenderer('update:status', { status: 'up-to-date' });
  });

  autoUpdater.on('download-progress', (progress) => {
    sendToRenderer('update:progress', { percent: progress.percent });
    setDockProgress(progress.percent / 100);
  });

  autoUpdater.on('update-downloaded', () => {
    sendToRenderer('update:status', { status: 'downloaded' });
    setDockProgress(null);
    const win = BrowserWindow.getAllWindows()[0];
    if (!win) return;

    dialog.showMessageBox(win, {
      type: 'info',
      title: '更新已下载',
      message: '新版本已下载完成，重启应用以完成更新。',
      buttons: ['立即重启', '稍后'],
      defaultId: 0,
    }).then(async ({ response }) => {
      if (response !== 0) return;
      // zx_20261129_2：先把收尾做完，再让 Squirrel 正常退出/安装；
      // 否则 before-quit 的 preventDefault 会让 ShipIt 一直等应用退出。
      try {
        await opts.beforeInstall?.();
      } catch (e) {
        console.error('[更新] 安装前收尾失败（继续尝试安装）:', (e as Error).message);
      }
      try {
        autoUpdater.quitAndInstall(false, true);
        // 兜底：若 Electron 退出序列再次卡住，强制退出让 ShipIt 继续安装。
        const force = setTimeout(() => {
          console.error('[更新] quitAndInstall 8s 未退出，强制结束以让 ShipIt 安装');
          app.exit(0);
        }, 8000);
        force.unref?.();
      } catch (e) {
        console.error('[更新] quitAndInstall 失败:', (e as Error).message);
        sendToRenderer('update:error', { message: (e as Error).message });
      }
    });
  });

  autoUpdater.on('error', (err) => {
    console.error('[更新] 错误:', err.message);
    setDockProgress(null);
    sendToRenderer('update:error', { message: err.message });
  });
}

export function checkForUpdates(): { started: boolean; reason?: string } {
  if (!hasUpdateFeed()) {
    return { started: false, reason: '未配置更新通道（发行版尚未挂接发布源），已跳过检查' };
  }
  autoUpdater.checkForUpdates().catch((err) => {
    console.error('[更新] 检查失败:', err.message);
  });
  return { started: true };
}

export function startPeriodicUpdateCheck(intervalMinutes = 240): void {
  // 启动时立即检查一次；无通道则如实说明并**不装定时器**（免得每轮空刷）
  const first = checkForUpdates();
  if (!first.started) {
    console.log(`[更新] ${first.reason}`);
    return;
  }
  // 定期检查（默认每4小时）
  updateCheckInterval = setInterval(() => { checkForUpdates(); }, intervalMinutes * 60_000);
}

export function stopPeriodicUpdateCheck(): void {
  if (updateCheckInterval) {
    clearInterval(updateCheckInterval);
    updateCheckInterval = null;
  }
}

function sendToRenderer(channel: string, data: unknown): void {
  const win = BrowserWindow.getAllWindows()[0];
  if (win) {
    win.webContents.send(channel, data);
  }
}

/** Dock / 任务栏进度：`null` 清除。失败不影响下载本身。 */
function setDockProgress(percent: number | null): void {
  const win = BrowserWindow.getAllWindows()[0];
  if (!win) return;
  try {
    win.setProgressBar(percent === null ? -1 : Math.max(0, Math.min(1, percent)));
  } catch {
    /* 非关键：某些平台/桌面环境不支持 */
  }
}
