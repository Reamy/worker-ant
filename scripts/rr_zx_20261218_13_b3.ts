/**
 * rr_zx_20261218_13_b3 —— 修复轮 B3（M-25）：模型下拉「先过滤可用性、再按名去重」。
 *
 * 正例：同名模型「不可用在前 / 可用在前」两向 ⇒ 均保留可用行；
 * 反例：同名全不可用 ⇒ 不保留；空名/非对象跳过；非数组 ⇒ []；顺序保持；
 * 现网形状夹具（3 组重名 + 5 个可用含 glm-5.4）⇒ 输出 5 个可用、含 glm-5.4；
 * 静态：TaskModelOverrideCard 用 availableUniqueModelRows 且不再自做 seen.add；ModelRecommendField 同 helper；
 * helper 内部先 availableCatalogRows 过滤再 seen.has 去重。
 */
import fs from 'node:fs';
import path from 'node:path';
import { checkBuildPins, stripKeepingLines } from './lib/rr-pins.js';
import { availableUniqueModelRows } from '../apps/worker-ant-desktop/src/main/core/model-recommend.js';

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

const ROOT = path.join(__dirname, '..');
const A = 'apps/worker-ant-desktop';
const code = (rel: string): string => stripKeepingLines(fs.readFileSync(path.join(ROOT, rel), 'utf8')).join('\n');

function groupA(): void {
  console.log('\n【A】availableUniqueModelRows 两侧标本');
  const unavailFirst = [
    { name: 'glm-5.4', provider: 'A', available: false },
    { name: 'glm-5.4', provider: 'B', available: true },
    { name: 'deepseek-v4-flash', provider: 'C', available: true },
  ];
  const out1 = availableUniqueModelRows(unavailFirst);
  eq(out1.map((r) => `${r.name}|${r.provider}`), ['glm-5.4|B', 'deepseek-v4-flash|C'],
    'A1 ★同名不可用在前 ⇒ 保留可用行（旧实现丢 glm-5.4）');
  const availFirst = [
    { name: 'glm-5.4', provider: 'B', available: true },
    { name: 'glm-5.4', provider: 'A', available: false },
    { name: 'deepseek-v4-flash', provider: 'C', available: true },
  ];
  eq(availableUniqueModelRows(availFirst).map((r) => `${r.name}|${r.provider}`), ['glm-5.4|B', 'deepseek-v4-flash|C'],
    'A2 同名可用在前 ⇒ 保留第一条可用、顺序保持');
  eq(availableUniqueModelRows([{ name: 'x', available: false }, { name: 'x', available: false }]), [],
    'A3 同名全不可用 ⇒ 不保留');
  eq(availableUniqueModelRows([{ name: 'a', available: true }, { name: 'a', available: true }]).length, 1,
    'A4 同名两条都可用 ⇒ 只留一条');
  eq(availableUniqueModelRows([{ name: '', available: true }, { available: true }, { name: 'ok', available: true }] as never),
    [{ name: 'ok', available: true }], 'A5 空名/缺名跳过（不抛）');
  eq(availableUniqueModelRows(null), [], 'A6 null ⇒ []');
  eq(availableUniqueModelRows(undefined), [], 'A7 undefined ⇒ []');
  eq(availableUniqueModelRows([null, 42, 'x', { name: 'ok', available: true }] as never), [{ name: 'ok', available: true }],
    'A8 非对象行跳过');

  // 现网形状：deepseek-v4-pro / glm-5.4 / kimi-k3.1-pro 各 2 行（一可用一不可用），另有 deepseek-v4-flash / nomic...
  const liveShape = [
    { name: 'glm-5.4', available: false },
    { name: 'deepseek-v4-pro', available: true },
    { name: 'kimi-k3.1-pro', available: true },
    { name: 'glm-5.4', available: true },
    { name: 'deepseek-v4-flash', available: true },
    { name: 'nomic-embed-text-v2-moe:latest', available: true },
    { name: 'deepseek-v4-pro', available: false },
    { name: 'kimi-k3.1-pro', available: false },
    { name: 'gpt-5.5', available: false },
  ];
  const outLive = availableUniqueModelRows(liveShape).map((r) => r.name).sort();
  eq(outLive, ['deepseek-v4-flash', 'deepseek-v4-pro', 'glm-5.4', 'kimi-k3.1-pro', 'nomic-embed-text-v2-moe:latest'],
    'A9 ★现网形状 109→5 可用全部保留（含 glm-5.4；旧实现只出 4 个）');
}

function groupB(): void {
  console.log('\n【B】静态接线与 helper 内部顺序');
  const core = code(`${A}/src/main/core/model-recommend.ts`);
  const fn = core.slice(core.indexOf('export function availableUniqueModelRows'));
  ok(fn.includes('availableCatalogRows(rows)') && fn.includes('seen.has(name)') &&
     fn.indexOf('availableCatalogRows(rows)') < fn.indexOf('seen.has(name)'),
    'B1 helper 先过滤可用性再按名去重（顺序钉死）');
  const card = code(`${A}/renderer/src/components/task/TaskModelOverrideCard.tsx`);
  ok(card.includes('availableUniqueModelRows(rawRows)') && !/seen\.add\(name\)/.test(card),
    'B2 任务详情卡改用 helper 且不再自做 seen 去重');
  ok(card.includes('hiddenNames') && card.includes('setCatalogHidden(hiddenNames.size)'), 'B3 隐藏数按 distinct 不可用名派生');
  const field = code(`${A}/renderer/src/components/task/ModelRecommendField.tsx`);
  ok(field.includes('availableUniqueModelRows(catalog)') && field.includes('usableNames'),
    'B4 建单二级下拉同 helper + distinct 隐藏数');
  ok(card.includes("ansProxy.get<AnsModelRow[]>('/api/v1/models?limit=500')") &&
     field.includes("ansProxy.get<AnsModelRow[]>('/api/v1/models?limit=500')"),
    'B5 两处取数端点未改');
}

function main(): void {
  console.log('== zx_20261218_13 B3: 模型下拉先过滤可用性再去重同名 ==');
  checkBuildPins(ok);
  groupA();
  groupB();
  console.log(`\n[rr_zx_20261218_13_b3] ${pass} passed, ${fail} failed`);
  process.exit(fail === 0 ? 0 : 1);
}

main();
