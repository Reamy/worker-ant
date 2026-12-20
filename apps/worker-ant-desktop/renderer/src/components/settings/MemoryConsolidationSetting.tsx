/**
 * zx_20261220_3 S_final：记忆巩固每轮 LLM 调用上限（0–50，0=纯规则不调 LLM，缺省 12）。
 *
 * 自持读写（`settings:get`/`settings:set`）——设置页已接近 1200 行趋势线（rr_zx_20261208_1_s1 C7-1），
 * 把这一项独立成薄组件，避免把页面顶过线；键名/默认值/解析器仍同引 `core/settings-keys.ts` 一处。
 */
import { useEffect, useState } from 'react';
import { invoke } from '../../lib/ipc';
import {
  MEMORY_CONSOLIDATION_MAX_CALLS_KEY,
  MEMORY_CONSOLIDATION_MAX_CALLS_DEFAULT,
  parseMemoryConsolidationMaxCallsSetting,
} from '../../../../src/main/core/settings-keys.js';

export default function MemoryConsolidationSetting() {
  const [value, setValue] = useState(String(MEMORY_CONSOLIDATION_MAX_CALLS_DEFAULT));
  const [err, setErr] = useState('');
  useEffect(() => {
    void (async () => {
      try {
        const raw = await invoke<string | null>('settings:get', MEMORY_CONSOLIDATION_MAX_CALLS_KEY);
        setValue(String(parseMemoryConsolidationMaxCallsSetting(raw)));
      } catch { /* 读不到保持缺省 12 */ }
    })();
  }, []);
  const commit = async (raw: string) => {
    const prev = value;
    const v = String(parseMemoryConsolidationMaxCallsSetting(raw));
    setValue(v);
    setErr('');
    try {
      await invoke('settings:set', MEMORY_CONSOLIDATION_MAX_CALLS_KEY, v);
    } catch (e) {
      setValue(prev);
      setErr((e as Error)?.message || '保存失败');
    }
  };
  return (
    <div className="mt-4 pt-4 border-t flex items-center justify-between gap-3 sm:gap-4">
      <div>
        <p className="text-sm font-medium">
          记忆巩固每轮 LLM 调用上限
          <span className="ml-1 text-meta px-1 py-0.5 rounded bg-warn-soft text-warn align-middle">主进程</span>
        </p>
        <p className="text-xs text-ink-mute mt-0.5">
          后台记忆巩固（间隔重复/再巩固/抽象/技能等）每小时一轮的 LLM 调用预算。缺省 12；可填 0–50（0 = 纯规则不调 LLM）；空/非法按 12 处理。下一轮巩固生效。
        </p>
        {err && <p className="text-xs text-bad mt-0.5">未保存：{err}</p>}
      </div>
      <input
        type="number"
        min={0}
        max={50}
        step="1"
        value={value}
        onChange={(e) => setValue(e.target.value)}
        onBlur={(e) => void commit(e.target.value)}
        className="w-24 px-2 py-1 border rounded text-sm text-right"
      />
    </div>
  );
}
