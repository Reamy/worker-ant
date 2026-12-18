export interface ElectronAPI {
  platform: string;
  isElectron: boolean;
  /**
   * S6（方案 §4.3.4）：**唯一**实时事件订阅入口——一条 IPC 通道、一个回调。
   * 信封：`{ type: 白名单类别, key: 订阅键, payload: 原始事件体, at: ISO }`。
   * @returns 退订函数
   */
  onAppEvent(callback: (event: { type: string; key: string; payload: { type: string; taskId?: string; task_id?: string; projectId?: string; newStatus?: string; new_status?: string; [key: string]: unknown }; at: string }) => void): () => void;
  invoke(channel: string, ...args: unknown[]): Promise<unknown>;
  invoke(channel: string, arg1: unknown, arg2: unknown): Promise<unknown>;
  /**
   * zx_20261204_8 S6「简·留」：按句柄取回被压缩/被裁掉的原文副本（仅本机 SQLite）。
   * 入参可带 `ctx:` 前缀；`ok:false` 时 `text` 为空，`reason` 如实说明（未找到 / 已驱逐 / 校验不符）。
   */
  retrieveContextPayload(handle: string): Promise<{
    ok: boolean; handle: string; text: string; sha256: string; evicted: boolean; reason?: string;
  }>;
  /** zx_20261204_8 S6：原文留存容量口径（`capBytes` 为硬上限，设置页显示「上限 / 已用」）。 */
  getContextPayloadUsage(): Promise<{
    ok: boolean; error?: string;
    rows: number; liveRows: number; evictedRows: number; usedBytes: number; usedChars: number; capBytes: number;
  }>;
  /** zx_20261204_11 D：清空本机已存原文正文（句柄保留、置 evicted）。 */
  clearContextPayloads(): Promise<{ cleared: number }>;
  getToken(): Promise<string | null>;
  /** zx_20261125_1 批5：当前用户身份（与 getToken 同源 `_cachedToken`；无 token ⇒ user=null）。 */
  me(): Promise<{ user: { id: string; email: string; name: string; role: string } | null }>;
  getRefreshToken(): Promise<string | null>;
  setToken(token: string): Promise<void>;
  setRefreshToken(token: string): Promise<void>;
  clearTokens(): Promise<void>;
  openOAuth(provider: string): Promise<void>;
  onOAuthCallback(callback: (data: { token: string; refreshToken?: string }) => void): void;
  showNotification(title: string, body: string): Promise<void>;
  openDirectoryDialog(): Promise<string | null>;
  openFileDialog(): Promise<string | null>;
  saveFileDialog(defaultName: string): Promise<string | null>;
  /** zx_20261013_1 批二(K7): 多选文件对话框；取消返回 `[]`（GUI 挂件据此判长度） */
  openFilesDialog(): Promise<string[]>;
  /** zx_20261013_1 批二(K7): 拖入的 `File` → 盘上绝对路径（`webUtils.getPathForFile`，Electron ≥32 的唯一口） */
  getPathForFile(file: File): string;
  /** zx_20260911_5 M3-3: 在系统文件管理器中显示本地路径（main 侧仅接受本地绝对路径） */
  showItemInFolder(filePath: string): Promise<unknown>;
  /** zx_20261215_2 S2（定时任务）：定时计划管理面四个通道（`schedule:list/create/toggle/delete`）。 */
  scheduleList(): Promise<unknown>;
  scheduleCreate(input: unknown): Promise<unknown>;
  scheduleToggle(id: string, enabled?: boolean): Promise<unknown>;
  scheduleDelete(id: string): Promise<unknown>;
  /** 未配置更新通道时返回 {started:false, reason}（如实说明），而非静默/报假错 */
  checkForUpdates(): Promise<{ started: boolean; reason?: string }>;
  onUpdateStatus(callback: (data: { status: string; percent?: number; message?: string; version?: string }) => void): () => void;
  onSystemResume(callback: () => void): void;
  onTaskEvent(callback: (event: { type: string; taskId?: string; task_id?: string; projectId?: string; newStatus?: string; new_status?: string; [key: string]: unknown }) => void): () => void;
}

declare global {
  interface Window {
    electronAPI?: ElectronAPI;
  }
}
