/**
 * zx_20261217_2 S6「建任务模型推荐：按类别 top-3 + 理由 + 价格」受控回归。
 *
 * 覆盖：
 *   A 推荐确定性：同一目录与形态输入 ⇒ 推荐顺序逐字节相同；输入顺序打乱 ⇒ 顶层顺序不变（排序全序）。
 *   B 硬需能力过滤：硬需不足（缺 function-calling / 缺 vision）不进候选；软需缺项不排除但排序靠后；
 *     明确不可用（available=false）不进候选。
 *   C 价格：缺失 ⇒ 字段为 null 且排序不崩（未知价不是 0 价）；0 是合法「免费」价，不写成 null；
 *     币种缺失 ⇒ null（不默认 CNY）；理由一行、价格两个数字。
 *   D 表单选择 → 覆盖值：`auto` ⇒ null（清除）；模型名 ⇒ 原名（trim）。
 *   E 覆盖落库往返（S5 `writeTaskModelOverride` / `readTaskModelOverride`，内存库）：
 *     选择候选 ⇒ 任务级覆盖写入正确；选回「自动」⇒ 覆盖被清除；兄弟键不动。
 *   F 静态口径：推荐只由 `recommendModels` 一处算；能力判据复用既有（derive/compare/CAPABILITY_DEMAND）；
 *     表单默认「自动」；详情页理由复用 `formatModelSelectionReason`（无第二份文案）。
 *
 * 运行：pnpm tsx scripts/rr_zx_20261217_2_s6.ts（或经 pnpm rr:all 自动纳入）。
 */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import {
  AUTO_MODEL_CHOICE,
  RECOMMEND_LIMIT,
  modelChoiceToOverride,
  priceSummaryText,
  recommendModels,
  recommendWhyText,
  weightedPriceOf,
  type RecommendCatalogRow,
} from '../apps/worker-ant-desktop/src/main/core/model-recommend.js';
import { readTaskModelOverride, writeTaskModelOverride } from '../apps/worker-ant-desktop/src/main/core/model-preference.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

let pass = 0;
let fail = 0;
function ok(name: string, cond: boolean, detail?: string): void {
  if (cond) {
    pass++;
    console.log(`✅ ${name}`);
  } else {
    fail++;
    console.log(`❌ ${name}${detail ? ` — ${detail}` : ''}`);
  }
}
function eq(actual: unknown, expected: unknown, name: string): void {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  ok(name, a === e, `actual=${a} expected=${e}`);
}

/** 「code」形态的需求能力：chat + function-calling + code（见 `deriveModelCapabilities`）。 */
const CATALOG: RecommendCatalogRow[] = [
  {
    name: 'm-full-cheap', id: 'id-cheap', provider_id: 'p2', provider_name: '云乙',
    capabilities: JSON.stringify(['chat', 'function-calling', 'code']),
    input_price_per_1k: 0.001, output_price_per_1k: 0.002, provider_currency: 'USD', available: true,
  },
  {
    name: 'm-full-mid', id: 'id-mid', provider_id: 'p1', provider_name: '云甲',
    capabilities: ['chat', 'function-calling', 'code'],
    input_price_per_1k: 0.002, output_price_per_1k: 0.008, provider_currency: 'CNY', available: true,
  },
  {
    name: 'm-no-fc', id: 'id-nofc', provider_id: 'p3', provider_name: '云丙',
    capabilities: ['chat', 'code'],
    input_price_per_1k: 0.0001, output_price_per_1k: 0.0002, provider_currency: 'USD', available: true,
  },
  {
    name: 'm-no-code', id: 'id-nocode', provider_id: 'p4', provider_name: '云丁',
    capabilities: ['chat', 'function-calling'],
    input_price_per_1k: 0.0001, output_price_per_1k: 0.0002, provider_currency: 'USD', available: true,
  },
  {
    name: 'm-no-price', id: 'id-noprice', provider_id: 'p5', provider_name: '云戊',
    capabilities: ['chat', 'function-calling', 'code'], available: true,
  },
  {
    name: 'm-unavailable', id: 'id-unavail', provider_id: 'p6', provider_name: '云己',
    capabilities: ['chat', 'function-calling', 'code'],
    input_price_per_1k: 0, output_price_per_1k: 0, provider_currency: 'CNY', available: false,
  },
];

// ═══ A｜推荐确定性 ═══════════════════════════════════════════════════════════
function sectionA(): void {
  console.log('\n【A】同一目录与形态输入 ⇒ 推荐顺序确定');
  const r1 = recommendModels({ archetype: 'code', catalog: CATALOG, limit: 3 });
  const r2 = recommendModels({ archetype: 'code', catalog: CATALOG, limit: 3 });
  eq(JSON.stringify(r1), JSON.stringify(r2), 'A1 ★同输入再算一次 ⇒ 逐字节相同');
  eq(r1.map((r) => r.model), ['m-full-cheap', 'm-full-mid', 'm-no-price'], 'A2 ★top-3 顺序确定（能力全中 → 加权价升序 → 无价在后）');
  eq(r1.length, 3, 'A3 默认给 3 个候选（7±2：固定 3 个）');
  eq(RECOMMEND_LIMIT, 3, 'A4 RECOMMEND_LIMIT 常量 = 3');

  const reversed = [...CATALOG].reverse();
  const r3 = recommendModels({ archetype: 'code', catalog: reversed, limit: 3 });
  eq(r3.map((r) => r.model), r1.map((r) => r.model), 'A5 ★输入顺序打乱 ⇒ 顶层顺序不变（排序全序、无随机）');

  const r10 = recommendModels({ archetype: 'code', catalog: CATALOG, limit: 10 });
  eq(r10.map((r) => r.model), ['m-full-cheap', 'm-full-mid', 'm-no-price', 'm-no-code'], 'A6 limit=10 的全序：软需缺项者排在最后');

  // 理由一行、价格两个数字
  const top = r1[0];
  eq(top.reason, '能力匹配 3/3 · 价格 输入 0.001 / 输出 0.002 USD（每 1k tokens） · 类别契合：编码·未评估', 'A7 ★理由一行（含能力匹配 + 价格两个数字 + 币种 + 类别契合）');
  ok(!!top.categoryFit && top.categoryFit.category === 'code' && top.categoryFit.strength === null, 'A7b 四类任务附 categoryFit（合成目录未评估 ⇒ strength null）');
  ok(!top.reason.includes('\n'), 'A8 理由不含换行（一行）');
  eq(top.capabilityMatch, '3/3', 'A9 能力匹配记为「命中/总需求」');
  eq(top.providerName, '云乙', 'A10 供应商人话名随行带回');
  eq(top.currency, 'USD', 'A11 币种来自目录行（provider_currency）');
}

// ═══ B｜硬需能力过滤 / 可用性 ═══════════════════════════════════════════════
function sectionB(): void {
  console.log('\n【B】硬需能力不足的模型不进候选');
  const r10 = recommendModels({ archetype: 'code', catalog: CATALOG, limit: 10 });
  const names = r10.map((r) => r.model);
  ok(!names.includes('m-no-fc'), 'B1 ★缺硬需 function-calling ⇒ 不进候选（即使最便宜）');
  ok(!names.includes('m-unavailable'), 'B2 明确不可用（available=false）⇒ 不进候选');
  ok(names.includes('m-no-code'), 'B3 缺软需 code ⇒ 仍在候选（可续跑），但排在最后');
  ok(names.indexOf('m-no-code') === names.length - 1, 'B4 软需缺项的模型排在最后');

  // 带图 ⇒ vision 为硬需；目录无视觉模型 ⇒ 0 候选（不降格给一个看不见图的模型）
  const withVision = recommendModels({ archetype: 'ui', catalog: CATALOG, limit: 10, hasMedia: true });
  eq(withVision.length, 0, 'B5 ★hasMedia ⇒ vision 为硬需；目录无视觉模型 ⇒ 0 候选（不降格）');

  // 不给 hasMedia 时 vision 不进需求 ⇒ 同目录仍有候选（ui 缺项为软需）
  const withoutVision = recommendModels({ archetype: 'ui', catalog: CATALOG, limit: 10 });
  ok(withoutVision.length > 0, 'B6 无图 ⇒ 不凭空要 vision（同目录仍有候选）');

  // 软缺项在 reason 里被点名
  const noCode = r10.find((r) => r.model === 'm-no-code');
  ok(!!noCode && noCode.reason.includes('缺 code'), 'B7 软需缺项在理由里点名（不静默）');
}

// ═══ C｜价格缺失 ⇒ null 且排序不崩 ═══════════════════════════════════════════
function sectionC(): void {
  console.log('\n【C】价格缺失 ⇒ 字段 null、排序不崩；0 价不写成 null；币种不默认 CNY');

  const r10 = recommendModels({ archetype: 'code', catalog: CATALOG, limit: 10 });
  const noPrice = r10.find((r) => r.model === 'm-no-price');
  ok(!!noPrice, 'C1 无价模型仍是候选（排序不崩）');
  eq(noPrice?.inputPricePer1k, null, 'C2 ★价格缺失 ⇒ inputPricePer1k = null（不补 0）');
  eq(noPrice?.outputPricePer1k, null, 'C3 ★价格缺失 ⇒ outputPricePer1k = null');
  eq(noPrice?.currency, null, 'C4 ★币种缺失 ⇒ currency = null（不默认 CNY）');
  eq(noPrice?.reason, '能力匹配 3/3 · 价格 输入 未知 / 输出 未知（币种未知）（每 1k tokens） · 类别契合：编码·未评估', 'C5 缺价在理由里如实写「未知」（并保留类别契合）');

  ok(r10.indexOf(noPrice as never) === 2, 'C6 无价模型排在有价模型之后（未知价不是 0 价）');

  // 0 是合法价（免费），不应被当成「缺失」
  const zeroRec = recommendModels({
    archetype: 'document',
    catalog: [{ name: 'zero-price', capabilities: ['chat', 'function-calling'], input_price_per_1k: 0, output_price_per_1k: 0 }],
  });
  eq(zeroRec.length, 1, 'C7 免费模型可入围（document 形态只需底线能力）');
  eq(zeroRec[0]?.inputPricePer1k, 0, 'C8 ★真 0 价保留 0（不冒充「未知」）');
  eq(zeroRec[0]?.currency, null, 'C9 币种未给 ⇒ null（不默认 CNY）');

  // 可用性作次序键：同价同能力时，明确可用者在前
  const docRecs = recommendModels({
    archetype: 'document',
    catalog: [
      { name: 'doc-unknown-avail', capabilities: ['chat', 'function-calling'], input_price_per_1k: 0.01, output_price_per_1k: 0.02 },
      { name: 'doc-avail', capabilities: ['chat', 'function-calling'], input_price_per_1k: 0.01, output_price_per_1k: 0.02, provider_currency: 'CNY', available: true },
    ],
  });
  eq(docRecs.map((r) => r.model), ['doc-avail', 'doc-unknown-avail'], 'C10 可用性作次序键（明确可用在前）');
  eq(docRecs[1]?.currency, null, 'C11 未声明币种 ⇒ null');

  // 加权价公式可复算
  eq(weightedPriceOf(0.001, 0.002), 0.001 * 0.7 + 0.002 * 0.3, 'C12 加权价 = 输入*0.7 + 输出*0.3（常量公开可复算）');
  eq(weightedPriceOf(null, 0.002), null, 'C13 任一边缺价 ⇒ 加权价 null');
  eq(priceSummaryText({ inputPricePer1k: 0.001, outputPricePer1k: 0.002, currency: 'USD' }), '输入 0.001 / 输出 0.002 USD（每 1k tokens）', 'C14 价格成文一处（两个数字）');
  eq(recommendWhyText({ capabilityMatch: '3/3', inputPricePer1k: 0.001, outputPricePer1k: 0.002, currency: 'USD' }), '能力匹配=3/3 · 价格=输入 0.001 / 输出 0.002 USD（每 1k tokens）', 'C15 「为什么推荐」浮层文案成文一处');

  // 坏输入不抛
  eq(recommendModels({ archetype: 'code', catalog: null }).length, 0, 'C16 catalog 非数组 ⇒ 空候选（不抛）');
  eq(recommendModels({ archetype: 'code', catalog: [{ name: '' }, { name: 'bad', capabilities: 'not-json' }] }).length, 0, 'C17 脏行/坏 capabilities ⇒ 不进候选（不抛）');
  eq(recommendModels({ archetype: 'code', catalog: CATALOG, limit: 0 }).length, 3, 'C18 limit 非法 ⇒ 回落默认 3');
  eq(recommendModels({ archetype: 'code', catalog: CATALOG, limit: 2 }).length, 2, 'C19 limit=2 生效');
}

// ═══ D｜表单选择 → 覆盖值 ════════════════════════════════════════════════════
function sectionD(): void {
  console.log('\n【D】表单选择 → 任务级覆盖写入值');
  eq(AUTO_MODEL_CHOICE, 'auto', 'D1 「自动」档取值 = auto');
  eq(modelChoiceToOverride(AUTO_MODEL_CHOICE), null, 'D2 ★选「自动」⇒ 不写覆盖（null）');
  eq(modelChoiceToOverride(''), null, 'D3 空选择 ⇒ null（按自动办）');
  eq(modelChoiceToOverride('   '), null, 'D4 空白选择 ⇒ null');
  eq(modelChoiceToOverride('m-full-cheap'), 'm-full-cheap', 'D5 ★选候选 ⇒ 覆盖值 = 模型名');
  eq(modelChoiceToOverride('  m-full-cheap  '), 'm-full-cheap', 'D6 覆盖值 trim');
}

// ═══ E｜覆盖落库往返（S5 写手）═══════════════════════════════════════════════
function sectionE(): void {
  console.log('\n【E】选择候选 ⇒ 任务级覆盖写入；选回「自动」⇒ 覆盖被清除（内存库真跑）');
  const db = new DatabaseSync(':memory:');
  db.exec('CREATE TABLE wa_tasks (id TEXT PRIMARY KEY, context_json TEXT)');
  db.prepare('INSERT INTO wa_tasks (id, context_json) VALUES (?, ?)').run('t1', JSON.stringify({ goal: { text: 'g' } }));
  const typed = db as unknown as Parameters<typeof writeTaskModelOverride>[0];

  const picked = recommendModels({ archetype: 'code', catalog: CATALOG, limit: 3 })[0];
  ok(writeTaskModelOverride(typed, 't1', modelChoiceToOverride(picked.model) as string), 'E1 写入覆盖成功');
  eq(readTaskModelOverride(typed, 't1'), picked.model, 'E2 ★选择候选后任务级覆盖写入正确（= top1 模型名）');

  const row = db.prepare('SELECT context_json FROM wa_tasks WHERE id = ?').get('t1') as { context_json: string };
  const parsed = JSON.parse(row.context_json) as Record<string, unknown>;
  eq(parsed.model_override, picked.model, 'E3 落 `context_json.model_override` 单键');
  eq(JSON.stringify(parsed.goal), JSON.stringify({ text: 'g' }), 'E4 兄弟键 goal 逐字保留');

  ok(writeTaskModelOverride(typed, 't1', modelChoiceToOverride(AUTO_MODEL_CHOICE)), 'E5 选回「自动」⇒ 走清除（写 null）');
  eq(readTaskModelOverride(typed, 't1'), null, 'E6 ★选回「自动」后覆盖被清除');
  const row2 = db.prepare('SELECT context_json FROM wa_tasks WHERE id = ?').get('t1') as { context_json: string };
  eq(JSON.stringify((JSON.parse(row2.context_json) as Record<string, unknown>).goal), JSON.stringify({ text: 'g' }), 'E7 清除覆盖同样不动兄弟键');
  eq((JSON.parse(row2.context_json) as Record<string, unknown>).model_override, undefined, 'E8 键已删（不是留空串）');
}

// ═══ F｜静态口径 ═════════════════════════════════════════════════════════════
function readSrc(rel: string): string {
  return readFileSync(join(ROOT, rel), 'utf-8');
}

function sectionF(): void {
  console.log('\n【F】静态口径：推荐一处算、能力判据复用、表单默认自动、详情页理由同源');

  const core = readSrc('apps/worker-ant-desktop/src/main/core/model-recommend.ts');
  ok(core.includes('export function recommendModels'), 'F1 新增 core/model-recommend.ts 导出 recommendModels');
  ok(core.includes('deriveModelCapabilities(') && core.includes('compareModelCapabilities(') && core.includes('CAPABILITY_DEMAND'),
    'F2 ★能力判据复用既有（deriveModelCapabilities / compareModelCapabilities / CAPABILITY_DEMAND），不另立第二份');
  ok(!core.includes('provider_currency ??'), 'F3 币种不默认（不改写为 CNY）');

  const field = readSrc('apps/worker-ant-desktop/renderer/src/components/task/ModelRecommendField.tsx');
  ok(field.includes('recommendModels('), 'F4 表单推荐只调 recommendModels（不另算第二份）');
  ok(field.includes('useState<string>(AUTO_MODEL_CHOICE)'), 'F5 ★表单默认「自动」（初值 AUTO_MODEL_CHOICE）');
  // zx_20261218_12 S6 按更强形状改钉：二级下拉标签改为「其他…（可用模型）」，且二级候选必须过同一可用性判据
  //   `availableCatalogRows`（旧字面量「其他…（全目录）」不再出现、未过滤的 `catalog.map(` 不再出现；不删旧断言，收紧为标签+判据双钉）。
  ok(
    field.includes('自动（推荐：') &&
      field.includes('其他…（可用模型）') &&
      !field.includes('其他…（全目录）') &&
      field.includes('availableCatalogRows(') &&
      !field.includes('catalog.map('),
    'F6 ★有「自动（推荐：<top1>）」+「其他…（可用模型）」两档（二级下拉候选经 availableCatalogRows 过滤）',
  );
  ok(field.includes('RECOMMEND_LIMIT'), 'F7 候选数走 RECOMMEND_LIMIT（固定 3）');
  ok(field.includes('为什么推荐') && field.includes('priceSummaryText('), 'F8 「为什么推荐」浮层给能力匹配与价格（成文一处）');
  ok(field.includes("'task:archetype_preview'"), 'F9 任务类别由 main 分类器现算（task:archetype_preview，不手抄关键词表）');

  const card = readSrc('apps/worker-ant-desktop/renderer/src/components/task/TaskModelOverrideCard.tsx');
  ok(card.includes('formatModelSelectionReason(recorded)'), 'F10 ★详情页理由复用 formatModelSelectionReason（与落账 ModelSelection 同源）');
  ok(!card.includes('策略来源='), 'F11 ★详情页组件内无第二份理由文案（无「策略来源=」字面量）');
  ok(card.includes('recommendWhyText('), 'F12 详情页「为什么推荐」浮层走 recommendWhyText（能力匹配 + 价格）');
  ok(card.includes('pinnedSourceLabel'), 'F13 来源标签仍经 pinnedSourceLabel 取词（S5 同源不裂）');

  const main = readSrc('apps/worker-ant-desktop/src/main/ipc/project.ipc.ts');
  ok(main.includes("ipcMain.handle('task:archetype_preview'") && main.includes('classifyArchetypeDetailed('),
    'F14 main 侧有 task:archetype_preview（与执行侧同一分类器）');
  ok(main.includes('writeTaskModelOverride(db, id, model_override.trim())'), 'F15 task:create 可建单即写任务级覆盖（S5 写手）');

  const ipc = readSrc('apps/worker-ant-desktop/renderer/src/lib/ipc.ts');
  ok(ipc.includes('model_override?: string'), 'F16 renderer tasks.create 契约带 model_override（可选，不改既有调用）');

  // zx_20261217_2 S6：两处表单挂载点（TasksPage 新建表单 / TaskDetailPage 子任务表单）——同一组件、同一算法。
  const tasksPage = readSrc('apps/worker-ant-desktop/renderer/src/pages/TasksPage.tsx');
  ok(tasksPage.includes('<ModelRecommendField') && tasksPage.includes('modelChoiceToOverride(newTaskModel)'),
    'F17 ★TasksPage 新建表单挂载 ModelRecommendField，建单交 model_override（选候选 ⇒ 写 S5 任务级覆盖）');
  ok(tasksPage.includes('useState<string>(AUTO_MODEL_CHOICE)'), 'F18 TasksPage 模型字段默认「自动」（初值 AUTO_MODEL_CHOICE）');
  ok(tasksPage.includes('setNewTaskModel(AUTO_MODEL_CHOICE)'), 'F19 TasksPage 建单后重置回「自动」（选回自动 ⇒ 不写覆盖）');

  const detailPage = readSrc('apps/worker-ant-desktop/renderer/src/pages/TaskDetailPage.tsx');
  ok(detailPage.includes('<ModelRecommendField') && detailPage.includes('modelChoiceToOverride(newTaskModel)'),
    'F20 ★TaskDetailPage 子任务表单挂载同一 ModelRecommendField，建单交 model_override');
  ok(detailPage.includes('useState<string>(AUTO_MODEL_CHOICE)'), 'F21 TaskDetailPage 子任务表单默认「自动」');
  ok(detailPage.includes('setNewTaskModel(AUTO_MODEL_CHOICE)'), 'F22 TaskDetailPage 建单后重置回「自动」');
}

function main(): void {
  console.log('== zx_20261217_2 S6: 建任务模型推荐（按类别 top-3 + 理由 + 价格） ==');
  sectionA();
  sectionB();
  sectionC();
  sectionD();
  sectionE();
  sectionF();
  console.log(`\n[rr_zx_20261217_2_s6] ${pass} passed, ${fail} failed`);
  if (fail > 0) process.exit(1);
}

main();
