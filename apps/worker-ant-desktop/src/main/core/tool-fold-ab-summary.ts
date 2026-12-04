/**
 * zx_20261204_4 S4「省」：最近一次折叠 A/B 的**只读摘要**。
 *
 * 真源是 `scripts/ab_tool_fold.ts` 写下的 baseline JSON（`data/baseline_zx_20261204_4.json`）。
 * 本模块只读、不猜：文件不在 ⇒ `found:false`（打包版没有这份夹具结果，就如实说没跑过）。
 *
 * 口径（与脚本一致）：
 *   · 逐任务对比 `on` 与 `shadow` 的 totalTokens；deltas = (on-shadow)/shadow；
 *   · `medianDeltaPct` 是**结论尺**（正 = on 更费）；`qualityOk` = 所有跑次的确定性检查与验收均通过；
 *   · 不给"省了 X%"——只有 `on` 的逐次账才算实测；这里只回答"切不切闸"。
 */
import fs from 'node:fs';
import path from 'node:path';

export const TOOL_FOLD_AB_BASELINE = 'baseline_zx_20261204_4.json';

export interface ToolFoldAbSummary {
  found: boolean;
  /** 找不到时的如实原因（给人看）。 */
  reason?: string;
  /** 跑过的任务数（成对计一次）。 */
  tasks?: number;
  /** 成对样本数（任务 × 模式对）。 */
  pairs?: number;
  /** on 相对 shadow 的 totalTokens 中位变化（百分比；正 = 更费）。 */
  medianDeltaPct?: number;
  /** 所有跑次的确定性检查是否全过。 */
  qualityOk?: boolean;
  /** 所有跑次的引擎验收是否都 verified（没有验收结论的跑次不计入失败）。 */
  acceptanceOk?: boolean;
  /** `can_flip` = 中位下降；`keep_shadow` = 没下降或质量有失。 */
  decision?: 'can_flip' | 'keep_shadow';
  /** 结论用的一句话（模板化，不编因果）。 */
  note?: string;
  at?: string;
}

interface RawResult {
  taskIndex?: number;
  mode?: string;
  totalTokens?: number | null;
  deterministicOk?: boolean;
  acceptanceVerified?: boolean | null;
  runError?: string;
}

function median(xs: number[]): number | null {
  if (xs.length === 0) return null;
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 === 1 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
}

export function readToolFoldAbSummary(dataDir: string | null | undefined): ToolFoldAbSummary {
  if (!dataDir) return { found: false, reason: '数据目录未注入' };
  const file = path.join(dataDir, TOOL_FOLD_AB_BASELINE);
  let raw: { results?: RawResult[]; finishedAt?: string } = {};
  try {
    raw = JSON.parse(fs.readFileSync(file, 'utf-8')) as typeof raw;
  } catch {
    return { found: false, reason: `未找到 A/B 结果（${TOOL_FOLD_AB_BASELINE}）——先跑 scripts/ab_tool_fold.ts` };
  }
  const results = Array.isArray(raw.results) ? raw.results : [];
  if (results.length === 0) return { found: false, reason: 'A/B 结果为空（0 次跑次）', at: raw.finishedAt };

  const byTask = new Map<number, { shadow?: RawResult; on?: RawResult }>();
  for (const r of results) {
    const i = Number(r.taskIndex);
    if (!Number.isInteger(i)) continue;
    const slot = byTask.get(i) ?? {};
    if (r.mode === 'shadow') slot.shadow = r;
    if (r.mode === 'on') slot.on = r;
    byTask.set(i, slot);
  }

  const deltas: number[] = [];
  let pairs = 0;
  let qualityOk = true;
  let acceptanceOk = true;
  for (const { shadow, on } of byTask.values()) {
    if (!shadow || !on) continue;
    if (shadow.runError || on.runError) { qualityOk = false; continue; }
    if (shadow.deterministicOk === false || on.deterministicOk === false) qualityOk = false;
    if (shadow.acceptanceVerified === false || on.acceptanceVerified === false) acceptanceOk = false;
    const s = Number(shadow.totalTokens);
    const o = Number(on.totalTokens);
    if (!Number.isFinite(s) || !Number.isFinite(o) || s <= 0) continue;
    pairs += 1;
    deltas.push(((o - s) / s) * 100);
  }

  if (pairs === 0) return { found: false, reason: '没有成对的 shadow/on 样本', at: raw.finishedAt };
  const med = median(deltas);
  const medianDeltaPct = med == null ? undefined : Math.round(med * 10) / 10;
  const canFlip = medianDeltaPct != null && medianDeltaPct < 0 && qualityOk && acceptanceOk;
  return {
    found: true,
    tasks: byTask.size,
    pairs,
    medianDeltaPct,
    qualityOk,
    acceptanceOk,
    decision: canFlip ? 'can_flip' : 'keep_shadow',
    note: canFlip
      ? `on 的 token 中位下降 ${Math.abs(medianDeltaPct!)}%，质量与验收均通过——可以切 on`
      : verdictNote(medianDeltaPct, qualityOk, acceptanceOk),
    at: raw.finishedAt,
  };
}

function verdictNote(medianDeltaPct: number | undefined, qualityOk: boolean, acceptanceOk: boolean): string {
  if (!qualityOk) return '质量检查未全过——保持 shadow，不切 on';
  if (!acceptanceOk) return '验收未全过——保持 shadow，不切 on';
  if (medianDeltaPct == null) return '样本不足——保持 shadow';
  if (medianDeltaPct >= 0) return `token 中位变化 +${medianDeltaPct}%（未下降）——保持 shadow`;
  return `token 中位下降 ${Math.abs(medianDeltaPct)}%——但不满足全部切闸条件，保持 shadow`;
}
