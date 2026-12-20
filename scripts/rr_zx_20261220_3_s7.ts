/**
 * zx_20261220_3 S_final 补丁回归 —— `memory.consolidation_llm_max_calls` 接入设置页（数值项）与解析同源。
 *
 * 覆盖：
 *   A `parseMemoryConsolidationMaxCallsSetting` 纯函数边界（空/非法/越界回落 12；0/50 合法；小数取整）；
 *   B `readMemoryConsolidationMaxCalls` 与设置键/解析器同源（内存库）；
 *   C 设置页接线静态断言（ServiceSection 数值输入 0–50 与文案；SettingsPage 读/写用同一 key + parser；键字面量唯一真源在 settings-keys）。
 * 纪律：断言文案不含失败字形；零网络、不依赖真实墙钟。
 */
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  MEMORY_CONSOLIDATION_MAX_CALLS_KEY,
  MEMORY_CONSOLIDATION_MAX_CALLS_DEFAULT,
  parseMemoryConsolidationMaxCallsSetting,
} from '../apps/worker-ant-desktop/src/main/core/settings-keys.js';
import {
  MEMORY_CONSOLIDATION_MAX_CALLS_KEY as BUDGET_KEY,
  DEFAULT_MEMORY_CONSOLIDATION_MAX_CALLS,
  readMemoryConsolidationMaxCalls,
} from '../apps/worker-ant-desktop/src/main/core/memory-llm-budget.js';

let pass = 0;
let fail = 0;
function ok(cond: boolean, label: string, detail?: string): void {
  if (cond) { pass++; console.log(`  ok ${label}${detail ? ` — ${detail}` : ''}`); }
  else { fail++; console.error(`  FAIL ${label}${detail ? ` — ${detail}` : ''}`); }
}
function eq(actual: unknown, expect: unknown, label: string): void {
  const a = JSON.stringify(actual); const e = JSON.stringify(expect);
  ok(a === e, label, `${a} vs ${e}`);
}
const root = path.join(__dirname, '..');
const read = (rel: string): string => fs.readFileSync(path.join(root, rel), 'utf-8');

function main(): void {
  console.log('\n【A】parseMemoryConsolidationMaxCallsSetting 边界');
  {
    eq(MEMORY_CONSOLIDATION_MAX_CALLS_DEFAULT, 12, 'A-1 缺省 12');
    eq([
      parseMemoryConsolidationMaxCallsSetting(''),
      parseMemoryConsolidationMaxCallsSetting(undefined),
      parseMemoryConsolidationMaxCallsSetting(null),
      parseMemoryConsolidationMaxCallsSetting('abc'),
      parseMemoryConsolidationMaxCallsSetting(-1),
      parseMemoryConsolidationMaxCallsSetting(51),
      parseMemoryConsolidationMaxCallsSetting(Infinity),
    ], [12, 12, 12, 12, 12, 12, 12], 'A-2 空/非法/越界一律回落 12');
    eq([
      parseMemoryConsolidationMaxCallsSetting('0'),
      parseMemoryConsolidationMaxCallsSetting(0),
      parseMemoryConsolidationMaxCallsSetting('50'),
      parseMemoryConsolidationMaxCallsSetting('7'),
      parseMemoryConsolidationMaxCallsSetting('7.9'),
      parseMemoryConsolidationMaxCallsSetting(3),
    ], [0, 0, 50, 7, 7, 3], 'A-3 0/50 合法，小数向下取整');
  }

  console.log('\n【B】读口同源');
  {
    eq(BUDGET_KEY, MEMORY_CONSOLIDATION_MAX_CALLS_KEY, 'B-1 memory-llm-budget 键与 settings-keys 同值');
    eq(DEFAULT_MEMORY_CONSOLIDATION_MAX_CALLS, 12, 'B-2 读口缺省 12');
    const db = new DatabaseSync(':memory:');
    db.exec('CREATE TABLE wa_settings (key TEXT PRIMARY KEY, value TEXT)');
    eq(readMemoryConsolidationMaxCalls(db as never), 12, 'B-3 未设置 ⇒ 12');
    db.prepare('INSERT OR REPLACE INTO wa_settings (key, value) VALUES (?, ?)').run(MEMORY_CONSOLIDATION_MAX_CALLS_KEY, '7');
    eq(readMemoryConsolidationMaxCalls(db as never), 7, 'B-4 设置 7 ⇒ 7');
    db.prepare('INSERT OR REPLACE INTO wa_settings (key, value) VALUES (?, ?)').run(MEMORY_CONSOLIDATION_MAX_CALLS_KEY, '0');
    eq(readMemoryConsolidationMaxCalls(db as never), 0, 'B-5 设置 0 ⇒ 0（纯规则）');
    db.prepare('INSERT OR REPLACE INTO wa_settings (key, value) VALUES (?, ?)').run(MEMORY_CONSOLIDATION_MAX_CALLS_KEY, '999');
    eq(readMemoryConsolidationMaxCalls(db as never), 12, 'B-6 越界 999 ⇒ 回落 12（与 UI 同尺）');
    db.close();
  }

  console.log('\n【C】设置页接线静态断言');
  {
    const ss = read('apps/worker-ant-desktop/renderer/src/components/settings/ServiceSection.tsx');
    ok(ss.includes('<MemoryConsolidationSetting />'), 'C-1 ServiceSection 在「执行时限」卡渲染独立数值组件');
    const mc = read('apps/worker-ant-desktop/renderer/src/components/settings/MemoryConsolidationSetting.tsx');
    ok(mc.includes('记忆巩固每轮 LLM 调用上限') && mc.includes('commit'), 'C-2 组件含该数值项与提交口');
    ok(/min=\{0\}[\s\S]{0,200}max=\{50\}[\s\S]{0,200}value=\{value\}/.test(mc), 'C-3 输入范围 0–50 且绑定 state');
    ok(mc.includes('0 = 纯规则不调 LLM') && mc.includes('缺省 12'), 'C-4 说明文案含缺省与 0 语义');
    ok(mc.includes('parseMemoryConsolidationMaxCallsSetting') && mc.includes('invoke(\'settings:set\', MEMORY_CONSOLIDATION_MAX_CALLS_KEY, v)') && mc.includes("invoke<string | null>('settings:get', MEMORY_CONSOLIDATION_MAX_CALLS_KEY)"), 'C-5 组件读/写用同一 key 与解析器');
    ok(mc.includes("'settings:set'") && mc.includes('setValue(prev)'), 'C-6 写失败回滚并提示');
    const keyLiteral = `'${MEMORY_CONSOLIDATION_MAX_CALLS_KEY}'`;
    const sk = read('apps/worker-ant-desktop/src/main/core/settings-keys.ts');
    ok(sk.includes(keyLiteral), 'C-7 键字面量真源在 settings-keys');
    ok(!read('apps/worker-ant-desktop/src/main/core/memory-llm-budget.ts').includes(keyLiteral), 'C-8 memory-llm-budget 不再手抄键字面量');
    ok(!mc.includes(keyLiteral), 'C-9 组件不手抄键字面量');
    ok(read('apps/worker-ant-desktop/renderer/src/pages/SettingsPage.tsx').split('\n').length < 1200, 'C-10 SettingsPage 行数仍 < 1200（趋势线不抬）');
  }

  console.log(`\n[rr_zx_20261220_3_s7] ${pass} passed, ${fail} failed`);
  process.exit(fail > 0 ? 1 : 0);
}
main();
