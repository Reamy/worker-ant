/**
 * zx_20261208_6 S3-5：**自宿主动作**的外部化判据（纯函数、零依赖）。
 *
 * 病根（zx_20261208_5 F17）：收口回归只剩 `two_node` 的 ABI 环境项时，任务问"是否同意我退出桌面后
 *   重建 ABI"——但任务引擎本身跑在桌面 Electron 进程内，退桌面会连同任务/监控一起终止。
 *   任务不能从内部安全完成"退宿主 → 重建 → 再跑"的编排。
 *
 * 纪律：命中"会终止宿主桌面"的命令时，任务必须**停手**，把动作交给用户在外部 Terminal 执行，
 *   结果从文件回读；不得由任务自己杀宿主。
 */

export interface ExternalActionRequired {
  kind: 'self_host_termination';
  /** 命中的模式（人读） */
  matched: string;
  /** 给 agent/用户看的话 */
  message: string;
  /** 原命令（供用户复制到外部终端） */
  externalCommand: string;
}

const SELF_HOST_PATTERNS: ReadonlyArray<{ re: RegExp; label: string }> = [
  { re: /\bosascript\b[^\n]*\bquit\b/i, label: 'osascript quit' },
  { re: /\bpkill\b[^\n]*\bElectron\b/i, label: 'pkill Electron' },
  { re: /\bkillall\b[^\n]*\bElectron\b/i, label: 'killall Electron' },
];

/**
 * 命中的自宿主终止模式；未命中返回 null。
 * 只认明确的"退桌面"三种写法；`grep Electron`、`kill -9 1234`（不知道 pid 是谁）不误伤。
 */
export function isSelfHostTerminatingCommand(command: string): string | null {
  const text = String(command ?? '');
  for (const p of SELF_HOST_PATTERNS) if (p.re.test(text)) return p.label;
  return null;
}

/** 命中时返回可直接回给模型的载荷；未命中 null。 */
export function externalActionRequired(command: string): ExternalActionRequired | null {
  const matched = isSelfHostTerminatingCommand(command);
  if (!matched) return null;
  return {
    kind: 'self_host_termination',
    matched,
    message: `该命令会终止宿主桌面进程（${matched}），任务自身也会随之停止。请由用户在外部 Terminal.app 执行，完成后把结果文件路径交给任务回读；任务不得自己退宿主。`,
    externalCommand: String(command ?? ''),
  };
}
