/**
 * zx_20261207_1 S6（用户裁定 B）「入口即折」的**三态闸**与账——唯一读/写口。
 *
 * 为什么要单独一层（与 `context-compress-wire.ts` 同形）：
 *   · 方案 §11（S6）的折叠规则、阈值、白名单都已在别处（`exec-context.foldToolResultAtEntry`、
 *     `context-question-prune.PRUNE_CONSTRAINT_RE`）——本模块**不复制任何判据**；
 *   · 本模块只管三件事：① 读 `engine.entry_fold`（`off` / `shadow` / `on`，缺省 `shadow`）；
 *     ② 把「本段装配/本 run 折了多少」写成账（`context_json.entry_fold`，读改写保留兄弟键）；
 *     ③ 给调用方一个统一口径的计数对象（`shadow` 下的数字是**若开启将省**，见字段注）。
 *
 * 三态语义（裁定 B：影子先行，最安全）：
 *   · `off`    —— 完全不看：工具返回逐字进上下文（回旧行为）；
 *   · `shadow` —— **只算不换**：真跑折叠器与判据，记 `folded / foldedChars`，模型看到的逐字不变；
 *                **不落盘**（影子不制造垃圾）——故 `applied` 恒 0；
 *   · `on`     —— 真替换：先落盘原文拿 `ctx:<handle>`，再把工具返回换成折叠文本；落盘失败 ⇒ 不折（fail-open）。
 *
 * 缺省为什么是 `shadow` 而不是 `on`：入口折叠改的是**模型输入**，没有影子账就先切 on，等于拿真任务试刀。
 * 影子账攒够（`context_json.entry_fold.foldedChars`）再在设置页切 `on`，与 zx_20261204_3 的
 * `engine.tool_result_fold`（缺省 shadow）同一套灰度纪律。
 *
 * ⚠ 缺省值口径：缺行（从未设置）/ 脏值（落在词表外）/ 读失败 **一律 `shadow`**——不猜「用户想开」。
 *   与 `readContextCompressMode`（缺省 `on`）刻意不同：那一层已有影子账在先，这一层还没有。
 */
import type { ContextPayloadDb } from './context-payloads.js';

/** 三态设置的**唯一键**（设置页与 main 同读这一串）。 */
export const ENTRY_FOLD_SETTING_KEY = 'engine.entry_fold';

/** 模式词表（唯一真源；设置页 `as const` 同序）。 */
export const ENTRY_FOLD_MODES = ['off', 'shadow', 'on'] as const;
export type EntryFoldMode = (typeof ENTRY_FOLD_MODES)[number];

/**
 * 唯一的模式收窄口：缺省/脏值/非字符串一律 `shadow`。
 * 大小写与首尾空白先归一（`ON` / ` on ` 都认），避免"看起来设了其实没生效"。
 */
export function parseEntryFoldMode(raw: unknown): EntryFoldMode {
  const v = typeof raw === 'string' ? raw.trim().toLowerCase() : '';
  return (ENTRY_FOLD_MODES as readonly string[]).includes(v) ? (v as EntryFoldMode) : 'shadow';
}

/**
 * 读 `engine.entry_fold`。读失败（表不存在的裸库、db 已关）也回 `shadow`——
 * 影子态不改变模型输入，是**任何异常下最安全**的一档。
 */
export function readEntryFoldMode(db: ContextPayloadDb): EntryFoldMode {
  try {
    const row = db.prepare('SELECT value FROM wa_settings WHERE key = ?').get(ENTRY_FOLD_SETTING_KEY) as
      | { value?: unknown }
      | undefined;
    return parseEntryFoldMode(row?.value);
  } catch {
    return 'shadow';
  }
}

/**
 * 入口折叠账（装配段与 live run 共用同一形状——读方不必猜是哪种来源）。
 *
 * ⚠ 单位口径（三个数字都可断言，不混算）：
 *   · `toolMessages` —— 看过的**工具返回条数**（字符串结果；非工具消息永不入口折）；
 *   · `folded`       —— 触发折叠的条数（`shadow` 下是"若开启将折"）；
 *   · `foldedChars`  —— 折掉的**字符数**（`shadow` 下是"若开启将省"）；
 *   · `applied`      —— 真替换的条数（`shadow` 恒 0、`off` 恒 0）；
 *   · `costSkipped`  —— zx_20261206_2 S7「折前算账」判**更贵**而未折的条数
 *                       （改写成本 ≥ 不折成本；与"太短/约束类/落盘失败"三种不折分开记，
 *                       否则"为什么没折"只能靠猜）。
 */
export interface EntryFoldStats {
  mode: EntryFoldMode;
  toolMessages: number;
  folded: number;
  foldedChars: number;
  applied: number;
  costSkipped: number;
}

/** 全 0 的账（没跑/被关掉时用它，读方不必判 `undefined`）。 */
export function emptyEntryFoldStats(mode: EntryFoldMode): EntryFoldStats {
  return { mode, toolMessages: 0, folded: 0, foldedChars: 0, applied: 0, costSkipped: 0 };
}

/**
 * 把入口折叠账合并进 `context_json.entry_fold`（读改写，保留兄弟键；**永不抛**）。
 *
 * 为什么不另开一张表：这张账按**任务**读（任务详情页/收口自检要看"这个任务入口折了多少"），
 * 与 `context_compress`、`toolFold` 同住 `context_json` 才能一次取齐；写失败只是少一行账，不该阻断装配。
 */
export function writeEntryFoldStats(db: ContextPayloadDb, taskId: string, stats: EntryFoldStats): void {
  try {
    const row = db.prepare('SELECT context_json FROM wa_tasks WHERE id = ?').get(taskId) as
      | { context_json?: unknown }
      | undefined;
    if (!row) return;
    const raw = typeof row.context_json === 'string' ? row.context_json : '{}';
    let ctx: Record<string, unknown> = {};
    try {
      const parsed = JSON.parse(raw) as unknown;
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) ctx = parsed as Record<string, unknown>;
    } catch {
      return;
    }
    ctx.entry_fold = stats;
    db.prepare('UPDATE wa_tasks SET context_json = ? WHERE id = ?').run(JSON.stringify(ctx), taskId);
  } catch {
    /* 账写失败不阻断装配（与 context_compress 同纪律） */
  }
}
