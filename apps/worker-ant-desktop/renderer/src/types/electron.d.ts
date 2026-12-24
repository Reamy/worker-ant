interface DiffLine {
  type: 'add' | 'del' | 'ctx';
  content: string;
}
interface DiffHunk {
  oldStart: number;
  oldLines: number;
  newStart: number;
  newLines: number;
  lines: DiffLine[];
}
interface TaskEvent {
  type: string;
  taskId?: string;
  task_id?: string;
  projectId?: string;
  newStatus?: string;
  new_status?: string;
  // Phase 1 文件变更
  filePath?: string;
  action?: string;
  content?: string;
  size?: number;
  hunks?: DiffHunk[];
  additions?: number;
  deletions?: number;
  truncated?: boolean;
  deliverableId?: string;
  // Phase 2 决策确认
  decision_type?: string;
  question?: string;
  options?: string[];
  // zx_20261216_4 S6（修 M-05）：多选 ask_user 标记——`task.awaiting_input` 事件顶层字段，
  //   与落库 `context_json.awaiting_input.multiSelect` 同源（单选默认 false）。
  multiSelect?: boolean;
  context?: Record<string, unknown>;
  issue?: string;
  // Phase A 逐步执行流
  step?: number;
  text?: string;
  tokens?: number;
  // D1 (2026-09-04_2) 心跳/任务事件顶层任务名（main 转发 task.heartbeat 携带）
  title?: string;
  totalTokens?: number;
  toolCalls?: string;
  // D2 (2026-09-01) 步骤详情：耗时 / 本步 token 增量 / 工具成败
  duration_ms?: number;
  token_delta?: number;
  toolOk?: boolean;
  // D3 (2026-09-02) token 级流式：本步实时生成文本增量（task.step_streaming 瞬态事件）
  textDelta?: string;
  // CoT (2026-09-03) 推理模型思考过程增量（reasoning_content 旁路提取）
  reasoningDelta?: string;
  // zx_20261211_1 S1：工具调用增量（生成中"正在调用 <tool>"上屏，不等 step_finished）
  toolDelta?: { name?: string; args?: string };
  // Phase B 记忆注入可视化
  memories?: Array<{ id: string; type: string; content: string; confidence: number; tag?: string }>;
  // Phase A (2026-08-28 zx_1) 任务目标显性化
  goal?: string;
  success_criteria?: string;
  investigate?: string[];
  principalContradiction?: string;
  // Phase B (2026-08-28 zx_1) 目标达成监控信号
  reason?: string;
  /** A_20261205_6：暂停事件附言（作业名/摘要）——task.status_changed(paused) 携带。 */
  note?: string;
  level?: string;
  message?: string;
  signalType?: string;
  // zx_20261222_2 S1：进行中浪费快照（task.execution_signal 的 signalType='denial_waste' 附带）——
  //   与 core/step-waste.ts 的 buildStepWaste 同口径 `{ denied, wastedSteps, wastedRate }`。
  denied?: number;
  wastedSteps?: number;
  wastedRate?: number | null;
  // Phase B (2026-08-28 zx_5) 任务执行预估
  steps?: number;
  basedOn?: number;
  // E1 (2026-09-04_2) 累计预算 band（step_finished 附）——预算带质变点
  budgetRatio?: number;
  budgetBand?: number;
  budgetMaxTokens?: number;
  // D1 (2026-09-04_2) 长任务心跳简报（task.heartbeat 瞬态）
  heartbeatElapsedSec?: number;
  // zx_20260904_4 T5 (2026-09-04) 步骤实时上下文水位%（step_finished 附，近似估算）
  contextWaterPct?: number;
  // zx_20260904_7 I1 (2026-09-04) 实际 vs 预估 token 偏差%（step_finished 附）
  estBiasPct?: number;
  progressPct?: number;
  // zx_20260906 批4 (4a/4d): IM 入站消息实时 + 记忆沉淀广播（main 转发 payload 附带）
  channelId?: string;
  channel_id?: string;
  channelType?: string;
  channel_type?: string;
  memory_types?: string[];
  // zx_20260912 M1: 渠道运行期跃迁（channel.status_changed 瞬态）——detail 是这次跃迁的如实说明
  status?: string;
  detail?: string;
  // zx_20260914 M1-3: IM 未读数（`im.unread` 瞬态）——main 单点算出后随既有 `task:event` 通道广播，
  //   托盘角标与导航红点**同一个数**；本字段只被 AppLayout 消费（见其注释）。
  unread?: number;
  // zx_20261004 M4: 节点事件（`node.presence_changed` 持久化 / `node.heartbeat` 瞬态）。
  //   `node.presence_changed` 带 nodeId + node（改档后的台账行）；`node.heartbeat` 带本机负载即时值。
  //   zx_20261007 M2: `busyRatio` → `dispatchFillRatio`（正名：是"我方派单填充率"非机器忙闲）+ 新增 `cpuUsagePercent`。
  nodeId?: string;
  node?: Record<string, unknown>;
  ok?: boolean;
  dispatchFillRatio?: number;
  cpuUsagePercent?: number | null;
  jobsRunning?: number;
  // zx_20261022_3 M1: 机器**槽位**口径（与执行闸同一把尺）——`runningTasks/machineLimit`，
  //   与 `dispatchFillRatio`（派单作业 ÷ 项目缺省并发）是两件事，不合并成一个数。
  slotFillRatio?: number | null;
  runningTasks?: number | null;
  machineLimit?: number;
  lastError?: string | null;
  // zx_20261004 M10: 设备事件（`device.discovered` / `device.status_changed`，两者皆持久化）。
  //   `device` 是落账/改后的台账行（含 id/authorized/status）；`isNew` 仅 `device.discovered` 带（供"新发现"标）。
  deviceId?: string;
  device?: Record<string, unknown>;
  isNew?: boolean;
}

interface ElectronAPI {
  platform: string;
  isElectron: boolean;
  invoke(channel: string, ...args: unknown[]): Promise<unknown>;
  invoke(channel: string, arg1: unknown, arg2: unknown): Promise<unknown>;
  /**
   * zx_20261204_8 S6「简·留」：按句柄取回被压缩/被裁掉的原文副本（仅本机 SQLite）。
   * 入参可带 `ctx:` 前缀；`ok:false` 时 `text` 为空，`reason` 如实说明（未找到 / 已驱逐 / 校验不符）。
   * S7 账单卡 `ctx:` 分支调用；S9 回归补充声明（此前仅在 preload/types.ts，renderer 侧缺）。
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
  /** zx_20261125_1 批5：当前用户身份（与 getToken 同源；无 token ⇒ user=null）。 */
  me(): Promise<{ user: { id: string; email: string; name: string; role: string } | null }>;
  getRefreshToken(): Promise<string | null>;
  setToken(token: string): Promise<void>;
  setRefreshToken(token: string): Promise<void>;
  clearTokens(): Promise<void>;
  openOAuth(provider: string): Promise<void>;
  onOAuthCallback(callback: (data: { token: string; refreshToken?: string }) => void): void;
  showNotification(title: string, body: string): Promise<void>;
  onSettingsChanged(callback: (data: { key: string; value: string }) => void): void;
  openDirectoryDialog(): Promise<string | null>;
  openFileDialog(): Promise<string | null>;
  saveFileDialog(defaultName: string): Promise<string | null>;
  /** zx_20261013_1 批二(K7): 多选文件对话框；取消返回 `[]` */
  openFilesDialog(): Promise<string[]>;
  /** zx_20261013_1 批二(K7): 拖入的 `File` → 盘上绝对路径（`webUtils.getPathForFile`） */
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
  onTaskEvent(callback: (event: TaskEvent) => void): () => void;
  /**
   * S6（方案 `plans/improve/zx_20261202_1.md` §4.3.4）：**唯一**实时事件订阅入口。
   * 信封 `{ type: 白名单类别, key: 订阅键, payload: 原始事件体, at: ISO }`；
   * 渲染层一般不直接用它，而是经 `lib/appEvents.ts` 的 store（100ms 合并 + 60s 兜底）。
   */
  onAppEvent(callback: (event: { type: string; key: string; payload: TaskEvent; at: string }) => void): () => void;
  // A2 (2026-09-03): 原生通知点击 → 聚焦任务详情导航
  onTaskFocus(callback: (data: { type?: string; taskId?: string }) => void): () => void;
}

declare global {
  interface Window {
    electronAPI?: ElectronAPI;
  }
}

export {};
