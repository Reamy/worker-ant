/**
 * rr_zx_20261218_12_s6 —— 里程碑 S6「模型下拉只列可用模型：任务详情 + 建单二级下拉（renderer/core，M-15）」受控回归。
 *
 * 依据：`plans/improve/zx_20261218_12.md` §9（S6）。守五组事：
 *   A **单一可用性判据**（真源直引 `core/model-recommend.ts`）：
 *     - `isModelAvailableRow`：`available:true` ⇒ true、`available:false` ⇒ false、缺字段/旧数据 ⇒ true（不误杀）、
 *       非对象 ⇒ false（不可列）；
 *     - `availableCatalogRows`：输入 3 行（`available:true`、`available:false`、缺字段）⇒ 输出含 `true` 与缺字段、
 *       排除 `available:false`、**顺序保持**、不改原数组；非数组 ⇒ `[]`；全 false ⇒ `[]`；
 *     - `recommendModels` 仍不选 `available:false`（同判据反证），缺字段行仍可被推荐（旧数据不误杀）。
 *   B **静态接线 · TaskModelOverrideCard**：catalog 构造走 `availableCatalogRows`（去重保留）、不再把 `/models`
 *     原始数组直接塞进下拉（无 `catalog.map(`）；`catalogOptions` 保留当前不可用覆盖值作为 extra（`extras.push({ name: cur`）；
 *     「已隐藏」提示文案在；读写通道/来源词表/`applied=false` 口径未改；取数端点未改。
 *   C **静态接线 · ModelRecommendField**：二级下拉使用同一 helper（`availableCatalogRows(catalog)` → `usableCatalog.map(`）；
 *     哨兵 `__other__` 保留；标签「其他…（可用模型）」（旧「全目录」字样已不在）；无可用模型时不出空 option 列表（改为如实提示）。
 *   D **全不可用边界（反）**：`available` 全 false ⇒ 下拉只有「不指定」+ 当前值（若有）+ 如实提示，不出空 option 列表；
 *     不手动编候选（无硬编码模型名，隐藏数由长度差派生）。
 *   E **构建钉**：`checkBuildPins`。
 *
 * 纪律：真源直 import（改签名即编译期红）；不写网、不碰 electron；静态断言只看活代码（去注释）。
 */
import fs from 'node:fs';
import path from 'node:path';
import { checkBuildPins, stripKeepingLines } from './lib/rr-pins.js';
import {
  availableCatalogRows,
  isModelAvailableRow,
  recommendModels,
  type RecommendCatalogRow,
} from '../apps/worker-ant-desktop/src/main/core/model-recommend.js';

let pass = 0;
let fail = 0;
function ok(cond: boolean, label: string, detail?: string): void {
  if (cond) { pass++; console.log(`  ok ${label}${detail ? ` — ${detail}` : ''}`); }
  else { fail++; console.error(`  FAIL ${label}${detail ? ` — ${detail}` : ''}`); }
}
function eq(actual: unknown, expect: unknown, label: string): void {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expect);
  ok(a === e, label, `${a} vs ${e}`);
}

const ROOT = path.join(__dirname, '..');
const A = 'apps/worker-ant-desktop';
const read = (rel: string): string => fs.readFileSync(path.join(ROOT, rel), 'utf-8');
/** 去注释（保留行结构）——静态断言只看活代码，不把注释里的字面量算成实现。 */
const code = (rel: string): string => stripKeepingLines(read(rel)).join('\n');

const CARD = `${A}/renderer/src/components/task/TaskModelOverrideCard.tsx`;
const FIELD = `${A}/renderer/src/components/task/ModelRecommendField.tsx`;
const CORE = `${A}/src/main/core/model-recommend.ts`;

/** 硬编码模型名探测（「不手动编候选」的静态反证）。 */
const HARDCODED_MODEL_RE = /(deepseek|gpt-|claude|kimi|glm-|qwen|llama)/i;

/* ═══ A 单一可用性判据（纯函数直引真源） ═══════════════════════════════════════ */
function sectionA(): void {
  console.log('\n【A】单一可用性判据：isModelAvailableRow / availableCatalogRows / recommendModels 同尺');

  ok(isModelAvailableRow({ name: 'm-true', available: true }) === true, 'A1 available:true ⇒ 可列');
  ok(isModelAvailableRow({ name: 'm-false', available: false }) === false, 'A2 ★available:false ⇒ 不可列');
  ok(isModelAvailableRow({ name: 'm-missing' }) === true, 'A3 ★缺字段（旧数据）⇒ 按可列处理（不误杀）');
  ok(isModelAvailableRow(null) === false && isModelAvailableRow(undefined) === false &&
     isModelAvailableRow('m') === false && isModelAvailableRow(42) === false,
    'A4 非对象行 ⇒ 不可列（不抛）');

  const rows: Array<{ name: string; available?: unknown }> = [
    { name: 'r-true', available: true },
    { name: 'r-false', available: false },
    { name: 'r-missing' },
  ];
  const snapshot = JSON.stringify(rows);
  const filtered = availableCatalogRows(rows);
  eq(filtered.map((r) => r.name), ['r-true', 'r-missing'], 'A5 ★3 行输入（true / false / 缺字段）⇒ 含 true 与缺字段、排除 false、顺序保持');
  eq(JSON.stringify(rows), snapshot, 'A6 过滤不改原数组（纯函数）');
  eq(availableCatalogRows(null), [], 'A7 非数组输入 ⇒ []（不抛）');
  eq(availableCatalogRows(undefined), [], 'A8 undefined 输入 ⇒ []（不抛）');
  eq(availableCatalogRows([{ name: 'a', available: false }, { name: 'b', available: false }]), [],
    'A9 ★available 全 false ⇒ 空（全不可用边界）');

  // 同判据反证：recommendModels 仍不选 available:false；缺字段行仍可被推荐（旧数据不误杀）。
  const REC_CATALOG: RecommendCatalogRow[] = [
    {
      name: 'm-unavail', id: 'u1', provider_id: 'p1', provider_name: '云甲',
      capabilities: ['chat', 'function-calling', 'code'],
      input_price_per_1k: 0, output_price_per_1k: 0, provider_currency: 'CNY', available: false,
    },
    {
      name: 'm-missing-field', id: 'u2', provider_id: 'p2', provider_name: '云乙',
      capabilities: ['chat', 'function-calling', 'code'],
      input_price_per_1k: 1, output_price_per_1k: 2, provider_currency: 'USD',
    },
    {
      name: 'm-avail', id: 'u3', provider_id: 'p3', provider_name: '云丙',
      capabilities: ['chat', 'function-calling', 'code'],
      input_price_per_1k: 0.5, output_price_per_1k: 1, provider_currency: 'USD', available: true,
    },
  ];
  const recs = recommendModels({ archetype: 'code', catalog: REC_CATALOG, limit: 10 });
  const names = recs.map((r) => r.model);
  ok(!names.includes('m-unavail'), 'A10 ★recommendModels 仍不选 available:false（即使它最便宜；同判据反证）');
  ok(names.includes('m-avail') && names.includes('m-missing-field'),
    'A11 缺字段（旧数据）行仍可被推荐（与 availableCatalogRows 同一把尺，不误杀）');
  eq(names, ['m-avail', 'm-missing-field'], 'A12 推荐顺序按既有全序（可用/缺字段都在，排序未变）');

  const allFalseOnly: RecommendCatalogRow[] = [
    { name: 'x1', id: 'x1', provider_id: 'p', capabilities: ['chat', 'function-calling', 'code'], available: false },
    { name: 'x2', id: 'x2', provider_id: 'p', capabilities: ['chat', 'function-calling', 'code'], available: false },
  ];
  eq(recommendModels({ archetype: 'code', catalog: allFalseOnly, limit: 3 }), [],
    'A13 ★available 全 false ⇒ 推荐也为空（不编候选）');

  const core = code(CORE);
  ok(core.includes('export function isModelAvailableRow(') && core.includes('export function availableCatalogRows') &&
     core.includes('export function availableUniqueModelRows'),
    'A14 core/model-recommend.ts 导出 isModelAvailableRow / availableCatalogRows / availableUniqueModelRows');
  ok(core.includes('if (!isModelAvailableRow(row)) continue;'),
    'A15 ★recommendModels 复用 isModelAvailableRow（消除重复字面量，同源一处）');
  ok(!core.includes('row.available === false'), 'A16 旧重复判据字面量已不在（由 isModelAvailableRow 单点承担）');
}

/* ═══ B 静态接线 · TaskModelOverrideCard ══════════════════════════════════════ */
function sectionB(): void {
  console.log('\n【B】TaskModelOverrideCard：catalog 构造过可用性判据 + 当前不可用覆盖值保留 extra + 隐藏数如实');

  const card = code(CARD);
  ok(card.includes("from '../../../../src/main/core/model-recommend.js'") && card.includes('availableUniqueModelRows'),
    'B1 从 core/model-recommend 引 availableUniqueModelRows（同源判据，不另写第二份）');
  ok(card.includes('availableUniqueModelRows(rawRows)'),
    'B2 ★catalog 构造使用 availableUniqueModelRows（先过滤可用性、再去重同名）');
  ok(!/seen\.add\(name\)/.test(card),
    'B3 去重与过滤同源在 helper（卡片不再自做 seen 去重——防不可用行在前吃掉可用同名行）');
  ok(card.includes("ansProxy.get<AnsModelRow[]>('/api/v1/models?limit=500')") &&
     card.includes("ansProxy.get<AnsProviderRow[]>('/api/v1/models/providers')"),
    'B4 两处取数端点同源不变（`/models?limit=500` + `/models/providers`）');
  ok(!card.includes('catalog.map('), 'B5 ★无未过滤的 `catalog.map(` 旧形状（选项走 catalogOptions.map）');
  ok(card.includes('catalogOptions.map('), 'B6 下拉选项仍来自 catalogOptions（可用目录 + 当前值 extra）');
  ok(card.includes('extras.push({ name: cur') && card.includes('if (cur && !catalog.some((c) => c.name === cur))'),
    'B7 ★当前不可用/不在可用目录的覆盖值保留为 extra（不静默丢弃、可删可见）');
  ok(card.includes('已隐藏 ${catalogHidden} 个不可用模型（未启用或无可用端点）'),
    'B8 ★「已隐藏 N 个不可用模型（未启用或无可用端点）」提示文案在');
  ok(card.includes('hiddenNames') && card.includes('setCatalogHidden(hiddenNames.size)'),
    'B9 隐藏数由 distinct 不可用模型名派生（不手编数字）');
  ok(card.includes('{catalogHidden > 0 && ('), 'B10 隐藏提示仅在 N>0 时渲染（0 不显示）');
  ok(card.includes('<option value="">不指定（跟随项目/全局默认/自动）</option>'),
    'B11 下拉恒有「不指定」首项（即使可用目录为空也不是空 option 列表）');
  ok(card.includes('catalogOptions.length > 0 || catalogHidden > 0'),
    'B12 ★全不可用（catalogOptions 空但 catalogHidden>0）仍出下拉，而不是空 option 列表');
  ok(card.includes('<input') && card.includes('模型目录读不到（可手动输入模型名）'),
    'B13 查询失败/空目录仍走手动输入兜底与「模型目录读不到」提示（不编候选）');
  ok(card.includes('pinnedSourceLabel') && card.includes('tasks.modelOverride.get(') &&
     card.includes('tasks.modelOverride.set(') && card.includes('applied === false'),
    'B14 未改写 task:model_override_get/set、pinnedSourceLabel、applied=false 文案与写入语义');
  ok(!HARDCODED_MODEL_RE.test(card), 'B15 组件内无硬编码模型名（不手动编候选）');
}

/* ═══ C 静态接线 · ModelRecommendField ════════════════════════════════════════ */
function sectionC(): void {
  console.log('\n【C】ModelRecommendField：二级下拉用同一 helper + 标签「其他…（可用模型）」+ 哨兵 __other__ 保留');

  const field = code(FIELD);
  ok(field.includes("from '../../../../src/main/core/model-recommend.js'") && field.includes('availableUniqueModelRows'),
    'C1 从 core/model-recommend 引 availableUniqueModelRows（同一 helper）');
  ok(field.includes('availableUniqueModelRows(catalog)'), 'C2 ★二级下拉候选过 availableUniqueModelRows(catalog) 同一判据');
  ok(field.includes('usableCatalog.map('), 'C3 ★二级下拉选项来自过滤后的 usableCatalog');
  ok(!/\{\s*catalog\.map\(/.test(field) && field.includes('usableCatalog.map('),
    'C4 ★无 JSX 直接 `{catalog.map(` 选项（选项来自 usableCatalog；catalog 仅用于 hidden 统计）');
  ok(field.includes('其他…（可用模型）') && !field.includes('其他…（全目录）'),
    'C5 ★标签「其他…（可用模型）」（旧「其他…（全目录）」已不在）');
  ok(field.includes("const OTHER_CHOICE = '__other__'") && field.includes('value={OTHER_CHOICE}') &&
     field.includes('if (v === OTHER_CHOICE)'),
    'C6 ★哨兵 `__other__` 保留（选它即开二级下拉）');
  ok(field.includes('usableCatalog.length > 0 ? (') && field.includes('data-model-recommend-other-empty') &&
     field.includes('没有可选的可用模型'),
    'C7 ★无可用模型时二级下拉不出空 option 列表，改为如实提示');
  ok(field.includes('已隐藏 ${catalogHidden} 个不可用模型（未启用或无可用端点）'),
    'C8 隐藏数如实上屏文案（与任务详情卡同句）');
  ok(field.includes('usableNames') && field.includes('usableCatalog.map'), 'C9 隐藏数由 distinct 可用模型名派生（不手编数字）');
  ok(field.includes('recommendModels({ archetype: arch as TaskArchetype, catalog, limit: RECOMMEND_LIMIT, planProfile })'),
    'C10 推荐仍由 recommendModels 一处算（S3 起同传 planProfile 以取类别强模型）');
  ok(field.includes('{catalogHidden > 0 && ('), 'C11 隐藏提示仅在 N>0 时渲染');
  ok(!HARDCODED_MODEL_RE.test(field), 'C12 组件内无硬编码模型名（不手动编候选）');
  ok(!field.includes('从全目录选择…') && !field.includes('其他模型（全目录）'),
    'C13 旧「全目录」措辞的占位/aria 文案已同步为可用模型');
}

/* ═══ D 全不可用边界（反） ════════════════════════════════════════════════════ */
function sectionD(): void {
  console.log('\n【D】available 全 false ⇒ 只有「不指定」+ 当前值（若有）+ 如实提示；不编候选');

  const allFalse = [
    { name: 'a', provider: 'p' },
    { name: 'b', provider: 'p' },
  ].map((r) => ({ ...r, available: false }));
  eq(availableCatalogRows(allFalse), [], 'D1 全 false ⇒ 可用目录为空');

  const card = code(CARD);
  // 下拉条件 =「extras 有项 || 有被隐藏的行」⇒ 全 false（hidden>0）仍出 select；select 恒含「不指定」首项。
  ok(card.includes('catalogOptions.length > 0 || catalogHidden > 0 ? (') &&
     card.includes('<option value="">不指定（跟随项目/全局默认/自动）</option>') &&
     card.includes('catalogOptions.map((m) =>'),
    'D2 ★任务详情下拉在全不可用时仍出「不指定」+（当前值若有）而不是空 option 列表');
  ok(card.includes('if (cur && !catalog.some((c) => c.name === cur)) extras.push({ name: cur, provider: \'\' });'),
    'D3 当前覆盖值（若有）恒保留为可见 extra（即使它已不可用）');
  ok(card.includes('已隐藏 ${catalogHidden} 个不可用模型（未启用或无可用端点）'),
    'D4 全不可用时如实显示隐藏数量（N = 被过滤行数）');

  const field = code(FIELD);
  ok(field.includes('usableCatalog.length > 0 ? (') && field.includes('没有可选的可用模型'),
    'D5 ★建单二级下拉在全不可用时不出空列表（不渲染空 select，改如实提示）');

  // 候选不手编：两个文件都没有硬编码模型名，且可用性/隐藏数都来自判据与长度差。
  ok(!HARDCODED_MODEL_RE.test(card) && !HARDCODED_MODEL_RE.test(field),
    'D6 ★不手动编候选（无硬编码模型名）');
  ok(card.includes('availableUniqueModelRows(rawRows)') && field.includes('availableUniqueModelRows(catalog)'),
    'D7 两处可用性一律经判据 helper（没有第二份过滤逻辑）');
}

/* ═══ E 构建钉 ══════════════════════════════════════════════════════════════ */
function sectionE(): void {
  console.log('\n【E】构建钉');
  checkBuildPins(ok);
}

function main(): void {
  console.log('== zx_20261218_12 S6: 模型下拉只列可用模型（任务详情 + 建单二级下拉） ==');
  sectionA();
  sectionB();
  sectionC();
  sectionD();
  sectionE();
  console.log(`\n[rr_zx_20261218_12_s6] ${pass} passed, ${fail} failed`);
  if (fail > 0) process.exit(1);
}

main();
