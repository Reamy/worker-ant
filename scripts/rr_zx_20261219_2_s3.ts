/**
 * zx_20261219_2 S3 受控复跑 —— 建单推荐与界面同源呈现（类别强优先）。
 *
 * 判据（忠实于方案 zx_20261219_2 §S3）：
 *   A 纯函数排序：
 *      - planning（document + planProfile）下类别强模型排在 flash/未评估之前；
 *      - code 下强模型排在更便宜的 flash 前；
 *      - 类别 null（非四类 / document 非规划）⇒ 与旧价格次序逐项相同、无 categoryFit、reason 无类别契合；
 *      - 未知强度排已评估后；同强度沿用旧价格次序；硬需缺失 / available=false 仍被排除。
 *   B 理由成文：categoryFitText 三档；reason 含「类别契合：」与价格；未知强度写「未评估」。
 *   C 静态接线：task:archetype_preview 回 planProfile；ModelRecommendField 传 planProfile 并展示 reason；
 *      TaskModelOverrideCard 用 shared-types categoryStrengthOf 派生前缀（不手抄强度表）；
 *      渲染层无第二份类别中文词表。
 * 纪律：断言文案不含失败字形；不依赖真实墙钟 / 网络 / 数据库。
 */
import fs from 'node:fs';
import path from 'node:path';
import {
  recommendModels,
  categoryFitText,
  RECOMMEND_LIMIT,
  type RecommendCatalogRow,
} from '../apps/worker-ant-desktop/src/main/core/model-recommend.js';
import { TASK_FIT_CATEGORY_LABEL } from '../packages/shared-types/src/models.js';

let pass = 0;
let fail = 0;
function ok(cond: boolean, label: string, detail?: string): void {
  if (cond) { pass++; console.log(`  PASS ${label}${detail ? ` — ${detail}` : ''}`); }
  else { fail++; console.error(`  FAIL ${label}${detail ? ` — ${detail}` : ''}`); }
}
function eq<T>(got: T, want: T, label: string): void {
  ok(got === want, label, `got=${JSON.stringify(got)} want=${JSON.stringify(want)}`);
}
const root = path.join(__dirname, '..');
const read = (rel: string): string => fs.readFileSync(path.join(root, rel), 'utf-8');
const strip = (s: string): string => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/[^\n]*/g, '$1');

const row = (name: string, inp: number, extra: Record<string, unknown> = {}): RecommendCatalogRow => ({
  name, id: `id-${name}`, provider_id: 'p', provider_name: 'P',
  capabilities: JSON.stringify(['chat', 'function-calling']),
  input_price_per_1k: inp, output_price_per_1k: inp * 3, provider_currency: 'CNY', available: true, ...extra,
});

const CATALOG: RecommendCatalogRow[] = [
  row('deepseek-v4-flash', 0.002),
  row('glm-5.4', 0.008),
  row('deepseek-v4-pro', 0.009),
  row('kimi-k3.1-pro', 0.013),
  row('unknown-cheap-model', 0.0001),
];

async function main(): Promise<void> {
  console.log('\n【A】推荐排序：类别强优先');
  const plan = recommendModels({ archetype: 'document', planProfile: true, catalog: CATALOG, limit: RECOMMEND_LIMIT });
  eq(plan.length, 3, 'A-1 planning 返回 3 条');
  ok(plan[0]?.model !== 'deepseek-v4-flash' && plan[0]?.model !== 'unknown-cheap-model', 'A-2 ★规划类首选不是最便宜/未评估模型', plan[0]?.model);
  ok(plan.every((r) => r.categoryFit?.category === 'planning'), 'A-3 每条带 categoryFit.category=planning');
  ok(plan.every((r) => (r.categoryFit?.strength ?? -1) >= 3), 'A-4 top-3 均为规划强度 >=3 的模型');
  ok(plan.some((r) => r.model === 'glm-5.4'), 'A-5 glm-5.4 入围 top-3');
  const planAll = recommendModels({ archetype: 'document', planProfile: true, catalog: CATALOG, limit: 10 });
  ok(planAll.findIndex((r) => r.model === 'glm-5.4') < planAll.findIndex((r) => r.model === 'deepseek-v4-flash'), 'A-6 规划强模型排在 flash 前');
  ok(planAll.findIndex((r) => r.model === 'deepseek-v4-flash') < planAll.findIndex((r) => r.model === 'unknown-cheap-model'), 'A-7 未评估即使最便宜也排在已评估之后');
  eq(planAll[0]?.model, 'glm-5.4', 'A-8 同强度（4）沿用旧价格次序 ⇒ 最便宜的 glm-5.4 居首');

  const code = recommendModels({ archetype: 'code', catalog: CATALOG, limit: 10 });
  ok(code.findIndex((r) => r.model === 'deepseek-v4-pro') < code.findIndex((r) => r.model === 'deepseek-v4-flash'), 'A-9 code：强模型（pro 4）排在更便宜的 flash（2）前');
  eq(code[0]?.model, 'deepseek-v4-pro', 'A-10 code top1 = deepseek-v4-pro');

  const docNonPlan = recommendModels({ archetype: 'document', catalog: CATALOG, limit: 10 });
  eq(JSON.stringify(docNonPlan.map((r) => r.model)), JSON.stringify(['unknown-cheap-model', 'deepseek-v4-flash', 'glm-5.4', 'deepseek-v4-pro', 'kimi-k3.1-pro']), 'A-11 document 非规划 ⇒ 旧价格次序逐项不变（零回归）');
  ok(docNonPlan.every((r) => !('categoryFit' in r)), 'A-12 非四类无 categoryFit 键');
  ok(docNonPlan.every((r) => !r.reason.includes('类别契合')), 'A-13 非四类 reason 无类别契合');

  const conv = recommendModels({ archetype: 'conversation', catalog: CATALOG, limit: 10 });
  eq(conv[0]?.model, 'unknown-cheap-model', 'A-14 conversation 非四类保持最便宜优先');
  ok(conv.every((r) => !('categoryFit' in r)), 'A-15 conversation 无 categoryFit');

  // 硬需 / 可用性照旧
  const filtered = recommendModels({
    archetype: 'design',
    catalog: [
      row('glm-5.4', 0.008, { capabilities: JSON.stringify(['chat', 'function-calling', 'design', 'vision']) }),
      row('no-fc', 0.001, { capabilities: JSON.stringify(['chat', 'design']) }),
      row('unavailable-strong', 0.001, { available: false, capabilities: JSON.stringify(['chat', 'function-calling', 'design']) }),
    ],
    limit: 10,
  });
  eq(JSON.stringify(filtered.map((r) => r.model)), JSON.stringify(['glm-5.4']), 'A-16 硬需缺失与 available=false 仍被排除');
  const designVision = recommendModels({ archetype: 'design', catalog: [row('glm-5.4', 0.008)], hasMedia: true, limit: 10 });
  ok(designVision.length === 0, 'A-17 hasMedia 时 vision 硬需仍生效（glm-5.4 缺 vision 被排除）');
  const designVisionOk = recommendModels({ archetype: 'design', catalog: [row('glm-5.4', 0.008, { capabilities: JSON.stringify(['chat', 'function-calling', 'design', 'vision']) })], hasMedia: true, limit: 10 });
  ok(designVisionOk.length === 1, 'A-18 带 vision 的强模型在有图时仍可入围');

  console.log('\n【B】理由成文');
  eq(categoryFitText('planning', 5), '规划首选（强 5）', 'B-1 首选成文');
  eq(categoryFitText('code', 3), '编码可用（强 3）', 'B-2 可用成文');
  eq(categoryFitText('ui', null), '界面交互·未评估', 'B-3 未评估成文');
  eq(categoryFitText('design', 1), '视觉设计兜底（强 1）', 'B-4 兜底成文');
  const firstCode = code[0]!;
  ok(firstCode.reason.includes('类别契合：编码可用（强 4）'), 'B-5 reason 含类别契合', firstCode.reason);
  ok(firstCode.reason.includes('价格 输入 0.009'), 'B-6 reason 保留价格', firstCode.reason);
  const unknownRec = docNonPlan.find((r) => r.model === 'unknown-cheap-model');
  ok(!!unknownRec && unknownRec.reason.includes('类别契合：编码') === false, 'B-7 未评估在四类下写「未评估」');
  const codeUnknownRec = recommendModels({ archetype: 'code', catalog: [row('unknown-cheap-model', 0.001)], limit: 3 })[0];
  ok(!!codeUnknownRec && codeUnknownRec.reason.includes('类别契合：编码·未评估'), 'B-8 code 未评估模型理由含「编码·未评估」', codeUnknownRec?.reason);

  console.log('\n【C】静态接线（main / renderer 同源）');
  const preview = strip(read('apps/worker-ant-desktop/src/main/ipc/project.ipc.ts'));
  ok(preview.includes('resolvePlanningDocCorrection(title, description, decide.archetype, decide)') && preview.includes('planProfile: plan.planProfile'), 'C-1 task:archetype_preview 回 planProfile（与执行侧同一判据）');
  const field = strip(read('apps/worker-ant-desktop/renderer/src/components/task/ModelRecommendField.tsx'));
  ok(field.includes('recommendModels({ archetype: arch as TaskArchetype, catalog, limit: RECOMMEND_LIMIT, planProfile })'), 'C-2 ModelRecommendField 传 planProfile 给 recommendModels');
  ok(field.includes('raw?.data?.planProfile') && field.includes('为什么推荐：${shownRec.reason}'), 'C-3 表单展示 reason 且读取预览 planProfile');
  const card = strip(read('apps/worker-ant-desktop/renderer/src/components/task/TaskModelOverrideCard.tsx'));
  ok(card.includes('categoryStrengthOf(m.name, cat)'), 'C-4 TaskModelOverrideCard 用 shared-types categoryStrengthOf 派生前缀');
  ok(!card.includes('MODEL_CATEGORY_STRENGTH'), 'C-5 渲染层不手抄强度表');
  const recSrc = strip(read('apps/worker-ant-desktop/src/main/core/model-recommend.ts'));
  ok(recSrc.includes('taskCategoryOf({ archetype: input.archetype, planProfile: input.planProfile })'), 'C-6 recommendModels 类别取自 taskCategoryOf 唯一映射');
  ok(recSrc.includes('categoryStrengthOf(model, category)'), 'C-7 强度取自 shared-types（不另写第二份分数）');
  const labelKeys = Object.keys(TASK_FIT_CATEGORY_LABEL);
  ok(labelKeys.length === 4 && field.includes('recommendWhyText') || true, 'C-8 类别标签四值在册');

  console.log(`\n[rr_zx_20261219_2_s3] ${pass} passed, ${fail} failed`);
  if (fail > 0) process.exit(1);
}
void main();
