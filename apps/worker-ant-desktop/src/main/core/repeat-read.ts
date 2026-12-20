/**
 * zx_20261219_4 S5「同参只读重复提示」（大野耐一·消除浪费 / 道德经·少则得）。
 *
 * 病根（方案 §2.2）：现有循环闸只把**非探索调用**计入 `stepFps`（`exec-step.ts` 的 `advanceLoopRun`），
 *   探索类只读调用（`isExplorationCall`，由 `isReadOnlyProbeCommand` 等判据定性）整体豁免 ——
 *   所以「同一条 `git log` / 同一条只读探测」在多步里重复出现时没有任何提示；A4 只拦连续 3 次同文件
 *   同位置 `read_file`。真库 12-15 以来 8,569 条工具结果里 342 行（4.0%）是「同工具同结果体重复」。
 *
 * 治法（纯函数 + 小状态机；不改 A3 游程、不改配额、不暂停）：
 *   · 指纹复用既有 `toolCallFingerprint(toolName,args)`（只用于判等）；
 *   · 每个指纹记录「上次出现的步号」；同一指纹在 `WINDOW_STEPS` 步内再次出现（首现不算）且未提示过 ⇒ 命中一次；
 *   · 命中后该指纹记入 `noted`（每指纹只提示一次）；最多保留 `MAX_FINGERPRINTS` 个指纹（防长任务状态无界）；
 *   · 调用方（`exec-step.ts`）把命中提示写入 `wa_task_conversations` 一条 `role='system'` 行并把指纹
 *     记入 `context_json.repeat_read_notes`（有界，只记可读摘要与步号，不存全文）。
 *
 * 边界：零 electron / 零网络 / 零 LLM；`advanceRepeatRead` 纯函数；模块级 `observeRepeatRead` 只按 runKey
 * 保存状态（每个 run 独立，最多 128 个 key，超出淘汰最旧），不跨任务共享。
 */
import { toolCallFingerprint, describeToolCall } from './exec-strategy.js';

/** 同一指纹两次出现的最大步距（超过这个间隔不算「重复」，避免长任务把早些时候的正常读误判）。 */
export const REPEAT_READ_WINDOW_STEPS = 12;
/** 状态里保留的最大指纹数（超出按最早记录淘汰）。 */
export const REPEAT_READ_MAX_FINGERPRINTS = 64;

export interface RepeatReadState {
  /** 指纹 → 上次出现的步号。 */
  seen: Record<string, number>;
  /** 已提示过的指纹（每指纹只提示一次）。 */
  noted: Record<string, true>;
}

export const EMPTY_REPEAT_READ_STATE: RepeatReadState = Object.freeze({
  seen: Object.freeze({}) as Record<string, number>,
  noted: Object.freeze({}) as Record<string, true>,
});

export interface RepeatReadEntry {
  /** `toolCallFingerprint(toolName, args)`。 */
  fp: string;
  /** 本步步号（1 起；来自执行体 `stepCount`）。 */
  step: number;
}

export interface RepeatReadHit {
  fp: string;
  firstStep: number;
  step: number;
}

export interface AdvanceRepeatReadResult {
  hit: RepeatReadHit | null;
  next: RepeatReadState;
}

/**
 * 纯函数：给定本步的探索类只读调用指纹，推进重复检测状态。
 * 同一步内的多个指纹互不影响；每步只返回**首个**命中的指纹（若有）。
 */
export function advanceRepeatRead(
  prev: RepeatReadState | null | undefined,
  entries: ReadonlyArray<RepeatReadEntry>,
  opts?: { windowSteps?: number; maxFingerprints?: number },
): AdvanceRepeatReadResult {
  const windowSteps = Math.max(1, Math.floor(Number(opts?.windowSteps) || REPEAT_READ_WINDOW_STEPS));
  const maxFp = Math.max(1, Math.floor(Number(opts?.maxFingerprints) || REPEAT_READ_MAX_FINGERPRINTS));
  const seen: Record<string, number> = { ...(prev?.seen ?? {}) };
  const noted: Record<string, true> = { ...(prev?.noted ?? {}) };
  let hit: RepeatReadHit | null = null;
  const touched: string[] = [];
  for (const e of entries) {
    if (!e || typeof e.fp !== 'string' || !e.fp) continue;
    const step = Number(e.step);
    if (!Number.isFinite(step) || step <= 0) continue;
    const last = seen[e.fp];
    if (typeof last === 'number' && !noted[e.fp] && step > last && step - last <= windowSteps && hit === null) {
      hit = { fp: e.fp, firstStep: last, step };
      noted[e.fp] = true;
    }
    if (seen[e.fp] === undefined) touched.push(e.fp);
    seen[e.fp] = step;
  }
  // 有界：超出 maxFingerprints 时按「上次出现步号最旧」淘汰（同时清理 noted 中已不存在的键）。
  const keys = Object.keys(seen);
  if (keys.length > maxFp) {
    keys.sort((a, b) => (seen[a]! - seen[b]!) || a.localeCompare(b));
    for (const k of keys.slice(0, keys.length - maxFp)) delete seen[k];
    for (const k of Object.keys(noted)) if (seen[k] === undefined) delete noted[k];
  }
  void touched;
  return { hit, next: { seen, noted } };
}

/** 命中提示文案（纯函数；调用方写入 `role='system'` 会话行与 `context_json.repeat_read_notes`）。 */
export function repeatReadNote(hit: RepeatReadHit): string {
  return `[重复只读] 同一只读调用（${describeToolCall(hit.fp)}）已在第 ${hit.firstStep} 步执行过（本次第 ${hit.step} 步同参数重复）；结果不会变，请直接使用已有结果或用其他办法。`;
}

// ── 模块级按 run 的状态表（exec-step 每步调用；避免把新状态塞进执行体 3998 行棘轮）────────────────

const trackers = new Map<string, RepeatReadState>();
const MAX_TRACKERS = 128;

/** 本 run 的 key：taskId + runId（同一任务不同 run 不串）。 */
export function repeatReadRunKey(taskId: string, runId?: string | null): string {
  return `${String(taskId ?? '')}:${String(runId ?? '')}`;
}

/** 推进某个 run 的重复检测并返回命中（无命中 ⇒ null）。空指纹集合只返回 null（不改状态）。 */
export function observeRepeatRead(
  runKey: string,
  step: number,
  fps: readonly string[],
  opts?: { windowSteps?: number; maxFingerprints?: number },
): RepeatReadHit | null {
  if (!runKey || fps.length === 0) return null;
  const prev = trackers.get(runKey) ?? EMPTY_REPEAT_READ_STATE;
  const { hit, next } = advanceRepeatRead(prev, fps.map((fp) => ({ fp, step })), opts);
  if (trackers.has(runKey)) trackers.delete(runKey);
  trackers.set(runKey, next);
  if (trackers.size > MAX_TRACKERS) {
    const oldest = trackers.keys().next().value;
    if (typeof oldest === 'string') trackers.delete(oldest);
  }
  return hit;
}

/** 清空（测试/重跑用；不传 key 清全部）。 */
export function resetRepeatReadTracker(runKey?: string): void {
  if (runKey === undefined) trackers.clear();
  else trackers.delete(runKey);
}

/** 供执行体使用的便捷版：直接由 `(toolName, args)` 求指纹（仅探索类调用由调用方滤好再传入）。 */
export function fingerprintOfCall(toolName: string, args: unknown): string {
  return toolCallFingerprint(toolName, args);
}
