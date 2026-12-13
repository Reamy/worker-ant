/**
 * zx_20261205_4 A3：`engine.run_compact` 三态的唯一读口。
 *
 * `off`（缺省）⇒ 旧单次 `streamText({maxSteps})`，逐字回旧行为；
 * `shadow` ⇒ 走外层逐步循环 + 只记账，不替换 messages；
 * `on` ⇒ 外层逐步循环 + 真替换（先落盘原文拿句柄）。
 *
 * 缺省必须是 `off`：没有影子 A/B 证据前，不改变生产执行语义。
 */
import type { RunCompactMode } from './run-compact.js';

export const RUN_COMPACT_SETTING_KEY = 'engine.run_compact';
export const RUN_COMPACT_MODES: readonly RunCompactMode[] = ['off', 'shadow', 'on'];

export interface RunCompactSettingDb {
  prepare(sql: string): { get(...args: unknown[]): unknown };
}

export function readRunCompactMode(db: RunCompactSettingDb): RunCompactMode {
  try {
    const row = db.prepare('SELECT value FROM wa_settings WHERE key = ?').get(RUN_COMPACT_SETTING_KEY) as { value?: unknown } | undefined;
    const v = String(row?.value ?? '').trim().toLowerCase();
    return (RUN_COMPACT_MODES as readonly string[]).includes(v) ? (v as RunCompactMode) : 'off';
  } catch {
    return 'off';
  }
}
