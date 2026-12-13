/**
 * zx_20261206_1 S14「记忆新鲜度 / 冲突」文案的**唯一判据**（纯函数，零 React、零 IO、零时钟）。
 *
 * 输入是 `tasks:injectionBill` 富化后的条目（字段见 `core/injection-bill-memory.ts` 的 `MemoryFacts`）。
 * 本文件只把**已算好的事实**翻译成一句人话，绝不重算衰减曲线（同一把尺在 main 的 `memory-decay`）。
 *
 * 两条诚实纪律：
 *   · 缺 `age_days`/`half_life_days`/`freshness_pct` 任一 ⇒ 「新鲜度未采集」，不补默认值；
 *   · 冲突只在**对端也在本账单**时并列，采用理由只用可得事实（两端都有年龄才说"较新"），否则「未采集」。
 */
import { memoryIdOfHint } from '../../../src/main/core/injection-vocab.js';

const UNKNOWN_FRESHNESS = '新鲜度未采集';

/** 非负有限数 → number；其它（undefined/字符串/NaN）→ null（不把"没有"当 0）。 */
function finiteOf(raw: unknown): number | null {
  const n = typeof raw === 'number' ? raw : Number(raw);
  return Number.isFinite(n) ? n : null;
}

/** 数字上屏：整数原样，小数留一位（半衰期可能是 3.5）。 */
function showNum(n: number): string {
  return Number.isInteger(n) ? String(n) : String(Math.round(n * 10) / 10);
}

/**
 * 一条记忆的"新鲜度"副标。
 * 有完整三件（年龄/半衰期/百分比）⇒ `新鲜 87%（3 天 / 半衰期 14 天）`；否则 `新鲜度未采集`。
 */
export function freshnessText(item: Record<string, unknown> | null | undefined): string {
  const age = finiteOf(item?.age_days);
  const halfLife = finiteOf(item?.half_life_days);
  const pct = finiteOf(item?.freshness_pct);
  if (age == null || halfLife == null || halfLife <= 0 || pct == null) return UNKNOWN_FRESHNESS;
  return `新鲜 ${Math.round(pct)}%（${Math.round(age)} 天 / 半衰期 ${showNum(halfLife)} 天）`;
}

/** 冲突备注（两条记忆各一份；`conflict` 与 `adopt` 都是一行）。 */
export interface ConflictNote {
  conflict: string;
  adopt: string;
}

/** 短 id（界面并列用；不做哈希，只截断，便于用户在原表里找）。 */
function shortId(id: string): string {
  return id.length > 8 ? id.slice(0, 8) : id;
}

/**
 * 从账单条目里找出**成对**的冲突，并给每条生成备注。
 *
 * 规则（方案 §5 S14 / §4.2(b)）：
 *   · 条目须 `conflict_flag === true` 且 `conflict_with` 非空；
 *   · **对端也必须在本账单**（按 `memory:<id>` 句柄匹配）——否则不并列（不拿不可见的对方编一段"冲突"）；
 *   · 采用理由只用可得事实：两端 `age_days` 都有 ⇒ `采用：较新的一条（差 N 天）`；否则 `采用：未采集`。
 *
 * 返回 `Map<memoryId, ConflictNote>`（同一对的两条各有一份，冲突行的对方短 id 不同）。纯函数，可回归直引。
 */
export function mergeConflictNotes(
  items: ReadonlyArray<Record<string, unknown>>,
): Map<string, ConflictNote> {
  const byId = new Map<string, Record<string, unknown>>();
  for (const it of Array.isArray(items) ? items : []) {
    const id = memoryIdOfHint(it?.source_hint);
    if (id && !byId.has(id)) byId.set(id, it);
  }

  const notes = new Map<string, ConflictNote>();
  for (const [id, it] of byId) {
    if (it.conflict_flag !== true) continue;
    const peerId = typeof it.conflict_with === 'string' ? it.conflict_with.trim() : '';
    if (!peerId || peerId === id) continue;
    const peer = byId.get(peerId);
    if (!peer) continue; // 对端不在本账单 ⇒ 不并列

    const a = finiteOf(it.age_days);
    const b = finiteOf(peer.age_days);
    const adopt = a != null && b != null
      ? `采用：较新的一条（差 ${Math.round(Math.abs(a - b))} 天）`
      : '采用：未采集';
    notes.set(id, { conflict: `冲突：与 ${shortId(peerId)} 并列`, adopt });
    notes.set(peerId, { conflict: `冲突：与 ${shortId(id)} 并列`, adopt });
  }
  return notes;
}

/** 未采集文案（组件如需直接引用时不手抄）。 */
export const FRESHNESS_UNKNOWN_TEXT = UNKNOWN_FRESHNESS;
