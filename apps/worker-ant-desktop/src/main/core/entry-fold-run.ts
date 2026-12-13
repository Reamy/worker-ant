/**
 * zx_20261207_1 S6（用户裁定 A+B）「入口即折」接在 **live 工具返回**上的唯一胶水层。
 *
 * 为什么需要这一层：`exec-context.foldToolResultAtEntry` 管的是**历史回放**（续跑时把旧工具行折掉）；
 * 而 S6 的本意是「工具返回**进入上下文之前**」那一刀——即 live 路径：`execute()` 刚返回、AI SDK
 * 还没把它写进 messages 的那一刻。两条路共用**同一个**折叠器与判据（本文件不复制任何规则）。
 *
 * 三态（`engine.entry_fold`，缺省 `shadow`——裁定 B「影子先行，最安全」）：
 *   · `off`    —— 原样返回**同一对象**（逐字回旧行为）；
 *   · `shadow` —— 只跑折叠器记账（`folded / foldedChars` = "若开启将省"），**返回原文**、**不落盘**；
 *   · `on`     —— 先落盘原文拿 `ctx:<handle>`，再把工具返回换成折叠文本；落盘失败 ⇒ 原样（fail-open）。
 *
 * 纪律：
 *   · 非字符串结果（图片/结构化返回）一律原样透传，不折；
 *   · `retrieve_*` 两把回取工具自身不再入口折（回取的原文就是证据，折了等于二次丢弃）；
 *   · `on` 才注册 `retrieve_context_payload`（与折叠共用同一个本机原文仓）——`off/shadow` 不注册，
 *     不给模型一把"永远取不到"的死工具；
 *   · **永不抛**：任何异常 ⇒ 原文返回（折不了不能拖垮任务）。
 */
import type { Tool } from 'ai';
import {
  contextPayloadStoreEnabled,
  storeContextPayload,
  type ContextPayloadDb,
} from './context-payloads.js';
import { foldToolResultAtEntry } from './exec-context.js';
import { emptyCacheReadings, readCacheReadings, type CacheReadings } from './fold-cache-math.js';
import {
  emptyEntryFoldStats,
  readEntryFoldMode,
  writeEntryFoldStats,
  type EntryFoldMode,
  type EntryFoldStats,
} from './entry-fold-wire.js';
import { makeContextRetrieveTool } from './context-payload-tool.js';

/** 挂在工具对象上的非枚举键——调用方据此拿到本 run 的入口折叠账（不污染工具面）。 */
export const ENTRY_FOLD_RUN = Symbol('worker-ant.entry-fold-run');

export interface EntryFoldRun {
  mode: EntryFoldMode;
  stats(): EntryFoldStats;
  /**
   * zx_20261206_2 S7：喂入**上一步的 provider usage**——折前算账要知道"这条工具返回之后
   * 还有多少稳定前缀会因折叠失效"。`cache_read_tokens` 就是那段前缀的真实规模（token）；
   * 读不到 ⇒ 保持 0（判据退化为"折了必须更短"，与改前一致）。
   */
  noteUsage(usage: unknown): void;
  /** 最近一次读入的 cache 读数（收口落账用；不可得时三项为 null，**不补 0**）。 */
  cacheReadings(): CacheReadings;
}

interface RunState {
  mode: EntryFoldMode;
  stats: EntryFoldStats;
  /** 折了会失效的稳定前缀（字符）：由 `cache_read_tokens × 4` 折算，缺省 0。 */
  stablePrefixChars: number;
  readings: CacheReadings;
}

/** 回取工具自身不入口折（它们回的就是原文证据）。 */
const NEVER_ENTRY_FOLD_TOOLS: ReadonlySet<string> = new Set([
  'retrieve_tool_output',
  'retrieve_context_payload',
]);

/**
 * 给**全部**工具包一层入口折叠。返回新对象（不修改入参）；`off` 且无需挂回取工具时原样返回同一对象。
 *
 * @param tools  `finalizeToolFace(...)` 的产物（工具面上的每个值须是 AI SDK 的 `Tool`）
 * @param opts   `db` 用于读三态设置与落盘原文；`projectId` 落到副本行上便于按项目清理
 */
export function wrapToolsWithEntryFold<T extends Record<string, unknown>>(
  tools: T,
  opts: { db: ContextPayloadDb; taskId: string; projectId?: string },
): T {
  const mode = readEntryFoldMode(opts.db);
  if (mode === 'off') return tools; // 关：连包装都不做（逐字回旧行为，零开销）。

  const state: RunState = { mode, stats: emptyEntryFoldStats(mode), stablePrefixChars: 0, readings: emptyCacheReadings() };
  const canStore = mode === 'on' && contextPayloadStoreEnabled(opts.db);
  const store = canStore
    ? (text: string): { handle: string } | null => {
        try {
          const stored = storeContextPayload(opts.db, { text, projectId: opts.projectId });
          return stored ? { handle: stored.handle } : null;
        } catch {
          return null; // 落盘失败 ⇒ 不折（fail-open）
        }
      }
    : undefined;

  const out: Record<string, unknown> = {};
  for (const [name, tool] of Object.entries(tools)) {
    const original = (tool as unknown as { execute?: (...a: unknown[]) => unknown })?.execute;
    if (typeof original !== 'function' || NEVER_ENTRY_FOLD_TOOLS.has(name)) {
      out[name] = tool;
      continue;
    }
    const bound = original.bind(tool);
    out[name] = {
      ...(tool as object),
      execute: async (...args: unknown[]) => {
        const raw = await bound(...args);
        if (typeof raw !== 'string') return raw;
        try {
          state.stats.toolMessages += 1;
          // S7：把"被失效前缀"的规模随每次折叠一起交给判据（0 时不传，保持旧行为逐字一致）。
          const costOpts = state.stablePrefixChars > 0
            ? { stablePrefixChars: state.stablePrefixChars }
            : undefined;
          const folded = foldToolResultAtEntry(
            { content: raw },
            {
              ...(store ? { store } : {}),
              ...(costOpts ?? {}),
              onCostDecision: (d) => { if (!d.fold) state.stats.costSkipped += 1; },
            },
          );
          if (!('folded' in folded)) return raw;
          state.stats.folded += 1;
          state.stats.foldedChars += folded.rawChars - folded.foldedChars;
          if (mode === 'on') state.stats.applied += 1;
          // 账写在这里（不等到收口）：折叠是真事件，落到 context_json.entry_fold 才能被任务详情页读到。
          // 影子态也写——`folded/foldedChars` 是「若开启将省」的灰度依据，不留痕就无从判定何时切 `on`。
          try { writeEntryFoldStats(opts.db, opts.taskId, state.stats); } catch { /* 记账失败不影响返回 */ }
          return mode === 'on' ? folded.content : raw;
        } catch {
          return raw;
        }
      },
    } as unknown as Tool;
  }

  // `on` 才注册本机原文回取工具（与入口折叠共用同一个仓）。
  if (mode === 'on') {
    (out as Record<string, Tool>).retrieve_context_payload = makeContextRetrieveTool(opts.db);
  }

  const run: EntryFoldRun = {
    mode,
    stats: () => ({ ...state.stats }),
    noteUsage(usage: unknown): void {
      // 只认有限值：读不到一律保持 0 并保留 null 读数（"账不补 0"）。
      try {
        const r = readCacheReadings(usage);
        state.readings = r;
        state.stablePrefixChars = r.cache_read_tokens !== null ? r.cache_read_tokens * 4 : 0;
      } catch {
        /* 读数失败 ⇒ 判据退化为旧行为 */
      }
    },
    cacheReadings: () => ({ ...state.readings }),
  };
  Object.defineProperty(out, ENTRY_FOLD_RUN, { value: run, enumerable: false, configurable: false });
  return out as T;
}

/** 从工具对象取本 run 的入口折叠账；未装配（`off`）⇒ 用 `off` 的空账（读方不必判 `undefined`）。 */
export function entryFoldStatsOf(tools: unknown): EntryFoldStats {
  const v = (tools as Record<symbol, unknown>)?.[ENTRY_FOLD_RUN];
  if (v && typeof (v as EntryFoldRun).stats === 'function') return (v as EntryFoldRun).stats();
  return emptyEntryFoldStats('off');
}

/**
 * zx_20261206_2 S7：把**一步的 provider usage** 喂给入口折叠器（折前算账 + cache 读数）。
 *
 * 接在 run 的每步收口处（`run-stream-sdk`）：本步 provider 报的 `cache_read_tokens` 即
 * "有多少稳定前缀正被缓存命中"——下一步折工具返回时，这些前缀就是会被写价重刷的那一段。
 * 未装配（`off`）/ 非工具面 ⇒ 静默无操作（不影响执行）。
 */
export function noteEntryFoldUsage(tools: unknown, usage: unknown): void {
  const v = (tools as Record<symbol, unknown>)?.[ENTRY_FOLD_RUN];
  if (v && typeof (v as EntryFoldRun).noteUsage === 'function') {
    try { (v as EntryFoldRun).noteUsage(usage); } catch { /* 读数失败不阻断执行 */ }
  }
}

/** 本 run 最近的 cache 读数（未装配 ⇒ 三项 null + unavailable 标注，**不补 0**）。 */
export function entryFoldCacheReadingsOf(tools: unknown): CacheReadings {
  const v = (tools as Record<symbol, unknown>)?.[ENTRY_FOLD_RUN];
  if (v && typeof (v as EntryFoldRun).cacheReadings === 'function') {
    try { return (v as EntryFoldRun).cacheReadings(); } catch { /* 读失败按不可得处理 */ }
  }
  return emptyCacheReadings();
}
