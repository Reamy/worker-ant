/**
 * zx_20261204_3 S1/S2「省」：把纯折叠器接到 `buildTools` 出口的唯一胶水层。
 *
 * 为什么单独一层：`tool-result-fold.ts` 要保持零 `ai` 依赖（rr 直跑）；`agent-executor.ts`
 *   的 `buildTools` 已经很长，不宜再塞折叠细节。本模块只做三件事：
 *   ① 给可折工具包 `execute`（一处包全部）；
 *   ② 维护本 run 的计数与原文仓；
 *   ③ `on` 时补 `retrieve_tool_output`（与折叠共用同一个仓）。
 *
 * 纪律：
 *   · `off` ⇒ 原样返回工具对象（逐字旧行为）；
 *   · `shadow` ⇒ 只计数，返回原文（模型看到的与旧实现逐字相同）；
 *   · `on` ⇒ 返回折叠文本；原文进仓。
 *   · 非字符串结果（未来若有图片/结构化返回）一律原样透传，不折。
 */
import type { Tool } from 'ai';
import {
  FOLDABLE_TOOL_NAMES,
  foldToolResult,
  readToolFoldMode,
  type FoldSettingDb,
  type ToolFoldMode,
} from './tool-result-fold.js';
import { ToolOutputStore } from './tool-output-store.js';
import { makeRetrieveTool } from './tools/tool-output.js';
// zx_20261207_1 S6（裁定 A）「入口即折」：live 工具返回进上下文之前的折叠与句柄回取。
import { entryFoldStatsOf, wrapToolsWithEntryFold } from './entry-fold-run.js';
import type { ContextPayloadDb } from './context-payloads.js';
// zx_20261216_4 S3「步级上下文瘦身」：步级归因的折叠快照形状（纯类型，运行期擦除）。
import type { StepFoldSnapshot } from './injection-bill.js';

export interface ToolFoldRunStats {
  mode: ToolFoldMode;
  /** 可折工具的调用次数。 */
  calls: number;
  /** 实际产生折叠文本的次数。 */
  foldedCalls: number;
  /** 可折工具结果的原始字符数合计。 */
  rawChars: number;
  /** 折叠后（`shadow` 时为"若开启"的假定值）字符数合计。 */
  foldedChars: number;
  storeEntries: number;
  storeBytes: number;
  evicted: number;
}

export interface ToolFoldRun {
  mode: ToolFoldMode;
  store: ToolOutputStore;
  stats(): ToolFoldRunStats;
}

/** 挂在工具对象上的非枚举键——调用方据此拿到本 run 的计数（不污染工具面）。 */
export const TOOL_FOLD_RUN = Symbol('worker-ant.tool-fold-run');

interface RunState {
  mode: ToolFoldMode;
  store: ToolOutputStore;
  calls: number;
  foldedCalls: number;
  rawChars: number;
  foldedChars: number;
}

/**
 * 包一层可折工具。返回**新对象**（不修改入参）；`off` 时原样返回同一个对象。
 */
export function wrapToolsWithFold<T extends Record<string, Tool>>(
  tools: T,
  opts: { taskId: string; mode: ToolFoldMode },
): { tools: T; run: ToolFoldRun | null } {
  if (opts.mode === 'off') return { tools, run: null };

  const state: RunState = {
    mode: opts.mode,
    store: new ToolOutputStore(),
    calls: 0,
    foldedCalls: 0,
    rawChars: 0,
    foldedChars: 0,
  };
  const run: ToolFoldRun = {
    mode: state.mode,
    store: state.store,
    stats(): ToolFoldRunStats {
      const s = state.store.stats();
      return {
        mode: state.mode,
        calls: state.calls,
        foldedCalls: state.foldedCalls,
        rawChars: state.rawChars,
        foldedChars: state.foldedChars,
        storeEntries: s.entries,
        storeBytes: s.bytes,
        evicted: s.evicted,
      };
    },
  };

  const out: Record<string, Tool> = {};
  let seq = 0;

  for (const [name, tool] of Object.entries(tools)) {
    const original = (tool as unknown as { execute?: (...a: unknown[]) => unknown })?.execute;
    if (!FOLDABLE_TOOL_NAMES.has(name) || typeof original !== 'function') {
      out[name] = tool;
      continue;
    }
    const bound = original.bind(tool);
    out[name] = {
      ...tool,
      execute: async (...args: unknown[]) => {
        const raw = await bound(...args);
        if (typeof raw !== 'string') return raw;
        state.calls++;
        state.rawChars += raw.length;
        const folded = foldToolResult({ toolName: name, result: raw, taskId: opts.taskId, seq: ++seq });
        if (!folded.handle) {
          state.foldedChars += raw.length;
          return raw;
        }
        state.foldedCalls++;
        state.foldedChars += folded.text.length;
        if (state.mode === 'shadow') return raw;
        state.store.put(folded.handle, raw);
        return folded.text;
      },
    } as Tool;
  }

  // `on` 时才注册回取工具——与折叠共用同一个仓；`off/shadow` 不注册（不给模型一个永远取不到的死工具）。
  if (state.mode === 'on') out.retrieve_tool_output = makeRetrieveTool(state.store);

  Object.defineProperty(out, TOOL_FOLD_RUN, { value: run, enumerable: false, configurable: false });
  return { tools: out as T, run };
}

/** 从工具对象取本 run 的折叠计数；未装配 ⇒ `null`（调用方据此不写账）。 */
export function getToolFoldRun(tools: Record<string, unknown>): ToolFoldRun | null {
  const v = (tools as Record<symbol, unknown>)[TOOL_FOLD_RUN];
  return v && typeof (v as ToolFoldRun).stats === 'function' ? (v as ToolFoldRun) : null;
}

/**
 * 生产装配的唯一出口：读设置 → 包可折工具 → 按模式决定是否注册回取工具。
 * 收在这里是为了让 `agent-executor.buildTools` 只留一跳（它也受 4000 行棘轮约束）。
 */
export function finalizeToolFace(
  tools: Record<string, Tool>,
  opts: { db: FoldSettingDb & ContextPayloadDb; taskId: string },
): Record<string, Tool> {
  const { tools: foldedFace, run } = wrapToolsWithFold(tools, { taskId: opts.taskId, mode: readToolFoldMode(opts.db, opts.taskId) });
  // zx_20261207_1 S6（裁定 A）「入口即折」：**live 工具返回**在进入上下文之前那一刀，接在装配唯一出口。
  //   · 三态闸 `engine.entry_fold`（缺省 `shadow`：只记账、模型输入逐字不变）；
  //   · 折叠器/判据/白名单复用 `exec-context.foldToolResultAtEntry` 与 `context-question-prune`，本处不复制；
  //   · `off` ⇒ 原样返回同一工具面；`on` ⇒ 真替换 + 注册 `retrieve_context_payload`（与本机原文仓同源）；
  //   · 接线失败 ⇒ 返回原工具面（fail-open，折不了不能拖垮任务）。
  let face: Record<string, Tool> = foldedFace;
  try {
    face = wrapToolsWithEntryFold(foldedFace, { db: opts.db, taskId: opts.taskId });
  } catch {
    face = foldedFace;
  }
  // zx_20261216_4 S3「步级上下文瘦身」：**修 tool_fold 账恒报 off**。
  //   病根：入口折叠返回的是 `Object.entries` 重建的**新对象**，不复制非枚举符号 ⇒ 挂在 `foldedFace` 上的
  //   `TOOL_FOLD_RUN` 丢了，`toolFoldStatsOf` 只能回退成「off + 全 0」（真库实测 116 条有 entry_fold 的任务
  //   全报 off，而 22 条无 entry_fold 的老任务正常报 on）。这里把**同一份 run** 补挂回新工具面：
  //   `off` 时 `run` 为 null 且 `face === foldedFace`，零变化（逐字旧行为）。
  if (run && face !== foldedFace) {
    Object.defineProperty(face, TOOL_FOLD_RUN, { value: run, enumerable: false, configurable: false });
  }
  return face;
}

/** 本 run 的折叠计数；未装配 ⇒ 全 0（`off` 也写账，读方不必猜"没记"还是"没折"）。 */
export function toolFoldStatsOf(tools: unknown): ToolFoldRunStats {
  return getToolFoldRun(tools as Record<string, unknown>)?.stats() ?? {
    mode: 'off',
    calls: 0,
    foldedCalls: 0,
    rawChars: 0,
    foldedChars: 0,
    storeEntries: 0,
    storeBytes: 0,
    evicted: 0,
  };
}

/**
 * zx_20261216_4 S3「步级上下文瘦身」：**本步折叠命中快照**——把工具结果折叠 + 入口折叠两本账
 * 合成步级归因要的那一行（读方只认这一处，不在调用方各拼一份字段映射）。
 *
 * 未装配（`off`）/ 符号丢失 ⇒ 两本账各自回退成全 0（不编）。
 */
export function stepFoldSnapshotOf(tools: unknown): StepFoldSnapshot {
  const t = toolFoldStatsOf(tools);
  const e = entryFoldStatsOf(tools);
  return {
    toolCalls: t.calls,
    toolFoldedCalls: t.foldedCalls,
    toolRawChars: t.rawChars,
    toolFoldedChars: t.foldedChars,
    entryFolded: e.folded,
    entryApplied: e.applied,
    entryFoldedChars: e.foldedChars,
  };
}
