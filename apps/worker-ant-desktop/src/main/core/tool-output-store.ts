/**
 * zx_20261204_3 S1「省」：**本 run 工具输出原文仓**——有界、可回取、进程结束即失。
 *
 * 为什么必须有它：折叠只改"模型这一轮看到的那份"；若原文不在了，模型遇到"被折掉的堆栈"
 *   就只能重跑命令（有副作用）或凭记忆猜。仓只活在当前 run 内，**不落盘**——工具输出可能含
 *   密钥/隐私，落盘会把"省 token"换成"多一处泄露面"。
 *
 * 纪律：
 *   · 有界：默认 4 MiB/run，超限按插入顺序逐出最旧（并如实记 `evicted`）；
 *   · 不猜：`get` 未命中回 `null`，调用方据此说"已不可回取"；
 *   · 不串味：handle 由 `tool-result-fold.makeFoldHandle` 带 taskId 前缀，跨 run 不重名。
 */
import { TOOL_FOLD_LIMITS } from './tool-result-fold.js';

export interface ToolOutputStoreStats {
  entries: number;
  bytes: number;
  evicted: number;
}

export class ToolOutputStore {
  private readonly map = new Map<string, string>();
  private bytes = 0;
  private evicted = 0;
  private readonly limitBytes: number;

  constructor(limitBytes: number = TOOL_FOLD_LIMITS.maxStoreBytesPerRun) {
    const n = Number(limitBytes);
    this.limitBytes = Number.isFinite(n) && n > 0 ? Math.floor(n) : TOOL_FOLD_LIMITS.maxStoreBytesPerRun;
  }

  /** 存一条原文；超上限时逐出最旧。返回是否真的存入（空串不存）。 */
  put(handle: string, raw: string): boolean {
    const key = String(handle ?? '').trim();
    if (!key || typeof raw !== 'string' || raw.length === 0) return false;
    const bytes = Buffer.byteLength(raw, 'utf8');
    if (bytes > this.limitBytes) {
      // 单条就超上限：不存（存了也会立刻被逐出，且会把仓清空）。
      this.evicted++;
      return false;
    }
    if (this.map.has(key)) this.delete(key);
    while (this.bytes + bytes > this.limitBytes && this.map.size > 0) {
      const oldest = this.map.keys().next().value as string | undefined;
      if (oldest === undefined) break;
      this.delete(oldest);
      this.evicted++;
    }
    this.map.set(key, raw);
    this.bytes += bytes;
    return true;
  }

  /** 取原文；未命中/已逐出/进程重启后 ⇒ `null`（调用方如实说"不可回取"）。 */
  get(handle: string): string | null {
    return this.map.get(String(handle ?? '').trim()) ?? null;
  }

  has(handle: string): boolean {
    return this.map.has(String(handle ?? '').trim());
  }

  /** 删一条（回取后不删；保留给测试与显式清理）。 */
  delete(handle: string): boolean {
    const key = String(handle ?? '').trim();
    const raw = this.map.get(key);
    if (raw === undefined) return false;
    this.bytes -= Buffer.byteLength(raw, 'utf8');
    this.map.delete(key);
    return true;
  }

  stats(): ToolOutputStoreStats {
    return { entries: this.map.size, bytes: this.bytes, evicted: this.evicted };
  }
}
