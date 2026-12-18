import { contextBridge, ipcRenderer, webUtils } from 'electron';

/**
 * S6 · 实时事件通道（方案 `plans/improve/zx_20261202_1.md` §4.3.4）
 *
 * 方案原句：「preload 单一 onAppEvent」——整条链路只有**一条** IPC 通道、**一个**订阅入口。
 *
 * 信封形状由 main 侧 `core/app-event-channel.ts` 给出：
 *   `{ type: 白名单类别, key: 订阅键, payload: 原始事件体, at: ISO 时刻 }`
 */
export interface AppEventEnvelopePayload {
  /** 白名单类别（task.updated / node.presence / deliverable.created / approval.needed / device.state） */
  type: string;
  /** 订阅键（tasks / nodes / deliverables / approvals / devices） */
  key: string;
  /** 原始事件体（含原始 `type`/`taskId`/`taskTitle`…） */
  payload: { type: string; taskId?: string; task_id?: string; projectId?: string; newStatus?: string; new_status?: string; [key: string]: unknown };
  /** 事件时刻（ISO 字符串） */
  at: string;
}

/** 通道名：与 main 侧 `APP_EVENT_CHANNEL` **同值**（两处都是字面量 `app:event`，改动须两边一起改）。 */
const APP_EVENT_CHANNEL = 'app:event';

/**
 * **唯一的实时事件订阅入口**（方案 §4.3.4「preload 单一 onAppEvent」）。
 *
 * @returns 退订函数
 */
function onAppEvent(callback: (env: AppEventEnvelopePayload) => void): () => void {
  const handler = (_event: unknown, data: unknown) => callback(data as AppEventEnvelopePayload);
  ipcRenderer.on(APP_EVENT_CHANNEL, handler);
  return () => { ipcRenderer.removeListener(APP_EVENT_CHANNEL, handler); };
}

contextBridge.exposeInMainWorld('electronAPI', {
  platform: process.platform,
  isElectron: true,

  // 通用 IPC 调用（替代 HTTP fetch）
  invoke: (channel: string, ...args: unknown[]): Promise<unknown> =>
    ipcRenderer.invoke(channel, ...args),

  /**
   * zx_20261204_8 S6「简·留」：按句柄取回被压缩/被裁掉的**原文副本**（仅本机）。
   * 入参可带 `ctx:` 前缀（账单卡里就长这样）；`ok:false` 时 `text` 为空 + `reason` 如实说明。
   */
  retrieveContextPayload: (handle: string): Promise<{
    ok: boolean; handle: string; text: string; sha256: string; evicted: boolean; reason?: string;
  }> => ipcRenderer.invoke('context:retrieve', handle),

  /** zx_20261204_8 S6：原文留存的容量口径（上限 / 已用 / 条数），设置页只读展示。 */
  getContextPayloadUsage: (): Promise<{
    ok: boolean; error?: string;
    rows: number; liveRows: number; evictedRows: number; usedBytes: number; usedChars: number; capBytes: number;
  }> => ipcRenderer.invoke('context:payloadUsage'),

  /** zx_20261204_11 D：清空本机已存原文**正文**（句柄行保留、置 evicted；不可撤销）。 */
  clearContextPayloads: (): Promise<{ cleared: number }> => ipcRenderer.invoke('context:payloadClear'),

  // Auth token management (via safeStorage in main process)
  getToken: (): Promise<string | null> => ipcRenderer.invoke('auth:getToken'),
  // zx_20261125_1 批5：当前用户身份（与 getToken 同源；无 token ⇒ { user: null }）。
  me: (): Promise<{ user: { id: string; email: string; name: string; role: string } | null }> =>
    ipcRenderer.invoke('auth:me'),
  getRefreshToken: (): Promise<string | null> => ipcRenderer.invoke('auth:getRefreshToken'),
  setToken: (token: string): Promise<void> => ipcRenderer.invoke('auth:setToken', token),
  setRefreshToken: (token: string): Promise<void> => ipcRenderer.invoke('auth:setRefreshToken', token),
  clearTokens: (): Promise<void> => ipcRenderer.invoke('auth:clearTokens'),

  // OAuth via system browser
  openOAuth: (provider: string): Promise<void> => ipcRenderer.invoke('oauth:open', provider),
  onOAuthCallback: (callback: (data: { token: string; refreshToken?: string }) => void): void => {
    ipcRenderer.on('oauth:callback', (_event, data) => callback(data));
  },

  // 原生文件对话框
  openDirectoryDialog: (): Promise<string | null> => ipcRenderer.invoke('dialog:openDirectory'),
  openFileDialog: (): Promise<string | null> => ipcRenderer.invoke('dialog:openFile'),
  saveFileDialog: (defaultName: string): Promise<string | null> => ipcRenderer.invoke('dialog:saveFile', defaultName),
  // zx_20261013_1 批二(K7)：多选文件（GUI 挂件选文件）。取消返回 `[]`（非 null——调用点只需判长度）。
  openFilesDialog: (): Promise<string[]> => ipcRenderer.invoke('dialog:openFiles'),

  // zx_20261013_1 批二(K7)：把**拖入的 File** 还原成其**盘上绝对路径**。
  //   渲染层 `File.path`（Electron 老属性）自 Electron 32 起被移除，官方替代即 `webUtils.getPathForFile`
  //   —— 这是唯一能拿到拖拽文件真实路径的口（`File.name` 只有裸名，无法定位盘上件）。
  //   仅在此处经 preload 暴露：渲染层不可直接 import electron。
  getPathForFile: (file: File): string => webUtils.getPathForFile(file),

  // zx_20260911_5 M3-3: 成果本地直达——在系统文件管理器中显示该路径（仅本地绝对路径）
  showItemInFolder: (filePath: string): Promise<unknown> => ipcRenderer.invoke('shell:showItemInFolder', filePath),

  // 自动更新
  checkForUpdates: (): Promise<void> => ipcRenderer.invoke('update:check'),
  onUpdateStatus: (
    callback: (data: { status: string; percent?: number; message?: string; version?: string }) => void,
  ): (() => void) => {
    const onStatus = (_event: Electron.IpcRendererEvent, data: { status: string; version?: string }) => callback(data);
    const onProgress = (_event: Electron.IpcRendererEvent, data: { percent?: number }) =>
      callback({ status: 'downloading', ...data });
    const onError = (_event: Electron.IpcRendererEvent, data: { message?: string }) => callback({ status: 'error', ...data });
    ipcRenderer.on('update:status', onStatus);
    ipcRenderer.on('update:progress', onProgress);
    ipcRenderer.on('update:error', onError);
    return () => {
      ipcRenderer.removeListener('update:status', onStatus);
      ipcRenderer.removeListener('update:progress', onProgress);
      ipcRenderer.removeListener('update:error', onError);
    };
  },

  // 系统事件
  onSystemResume: (callback: () => void): void => {
    ipcRenderer.on('system:resume', () => callback());
  },

  /**
   * S6：**唯一**实时事件订阅口（方案 §4.3.4）。渲染层新代码一律用它 + `lib/appEvents.ts` 的 store。
   */
  onAppEvent,

  /**
   * 任务事件实时推送（历史入口，**保留**）。
   *
   * S6 改造（方案 §4.3.4「一条通道」）：**不再是第二套推送源**——实体改为 `onAppEvent` 的派生视图：
   * 订阅同一条通道，把信封里的原始 `payload` 原样交给回调（payload 里带原始 `type`，
   * 故既有 8 处消费点按 `event.type === 'task.completed'` 等判据的写法语义完全不变）。
   */
  onTaskEvent: (callback: (event: { type: string; taskId?: string; task_id?: string; projectId?: string; newStatus?: string; new_status?: string; [key: string]: unknown }) => void): (() => void) => {
    return onAppEvent((env) => callback(env.payload));
  },

  // A2 (2026-09-03): 原生通知点击 → 渲染进程聚焦/导航任务详情
  onTaskFocus: (callback: (data: { type?: string; taskId?: string }) => void): (() => void) => {
    const handler = (_event: unknown, data: unknown) => callback(data as { type?: string; taskId?: string });
    ipcRenderer.on('notif:focus-task', handler);
    return () => { ipcRenderer.removeListener('notif:focus-task', handler); };
  },

  // 原生桌面通知
  showNotification: (title: string, body: string): Promise<void> =>
    ipcRenderer.invoke('notifications:show', title, body),

  // zx_20261215_2 S2（定时任务）：定时计划管理面（schedule:list/create/toggle/delete）。
  //   通道名与 main 侧 `ipc/schedule.ipc.ts` 一一对应；renderer 的 `lib/ipc.ts` schedules.* 消费同一组。
  scheduleList: (): Promise<unknown> => ipcRenderer.invoke('schedule:list'),
  scheduleCreate: (input: unknown): Promise<unknown> => ipcRenderer.invoke('schedule:create', input),
  scheduleToggle: (id: string, enabled?: boolean): Promise<unknown> =>
    ipcRenderer.invoke('schedule:toggle', id, enabled),
  scheduleUpdate: (id: string, patch: unknown): Promise<unknown> => ipcRenderer.invoke('schedule:update', id, patch),
  scheduleDelete: (id: string): Promise<unknown> => ipcRenderer.invoke('schedule:delete', id),

  // C1 (2026-09-04_2): 设置变更实时推送（免打扰/声音运行中即时生效）
  onSettingsChanged: (callback: (data: { key: string; value: string }) => void): void => {
    ipcRenderer.on('settings:changed', (_event, data) => callback(data as { key: string; value: string }));
  },
});
