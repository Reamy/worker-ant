/**
 * zx_20261219_2 S1 受控复跑 —— 任务类别与模型类别强度单一真源。
 *
 * 判据（忠实于方案 zx_20261219_2 §S1）：
 *   A 词表与强度表形状：四类闭集/label 非空；所有分数为 0–5 整数；键规范化后唯一；未评估查询返回 null（不是 0）。
 *   B 覆盖：当前 ANS 活跃池 4 个对话模型 + 目录 use_cases 中规划/编码/界面交互·视觉设计的 primary/fallback 模型
 *     都在强度表内（直读 recommended-models.json 比对）。
 *   C 任务类别映射两侧标本：planProfile ⇒ planning；code/ui/design 各自命中；document 非规划/analysis/
 *     configuration/conversation ⇒ null（零回归）。
 *   D 排序：rankModelsByCategory 强度降序、同强稳定、未评估靠后、不改入参；类别 null 原样返回。
 * 纪律：断言文案不含失败字形；不依赖真实墙钟 / 网络 / 数据库。
 */
import fs from 'node:fs';
import path from 'node:path';
import {
  TASK_FIT_CATEGORIES,
  TASK_FIT_CATEGORY_LABEL,
  MODEL_CATEGORY_STRENGTH,
  MODEL_CATEGORY_STRENGTH_MIN,
  MODEL_CATEGORY_STRENGTH_MAX,
  normalizeModelKey,
  categoryStrengthOf,
  type TaskFitCategory,
} from '../packages/shared-types/src/models.js';
import { taskCategoryOf, rankModelsByCategory, rankModelNamesByCategory } from '../apps/worker-ant-desktop/src/main/core/model-category-fit.js';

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

async function main(): Promise<void> {
  console.log('\n【A】词表与强度表形状');
  eq(TASK_FIT_CATEGORIES.join(','), 'planning,code,ui,design', 'A-1 四类闭集');
  for (const c of TASK_FIT_CATEGORIES) {
    ok(typeof TASK_FIT_CATEGORY_LABEL[c] === 'string' && TASK_FIT_CATEGORY_LABEL[c].length > 0, `A-2 类别 ${c} 标签非空`);
  }
  let totalScores = 0;
  let badScore = 0;
  let badKey = 0;
  for (const [k, v] of Object.entries(MODEL_CATEGORY_STRENGTH)) {
    if (k !== normalizeModelKey(k) || !k) badKey++;
    for (const [cat, score] of Object.entries(v ?? {})) {
      totalScores++;
      if (!(TASK_FIT_CATEGORIES as readonly string[]).includes(cat)) badScore++;
      if (typeof score !== 'number' || !Number.isInteger(score) || score < MODEL_CATEGORY_STRENGTH_MIN || score > MODEL_CATEGORY_STRENGTH_MAX) badScore++;
    }
  }
  ok(Object.keys(MODEL_CATEGORY_STRENGTH).length >= 20, 'A-3 强度表覆盖足够模型', `entries=${Object.keys(MODEL_CATEGORY_STRENGTH).length}`);
  eq(badKey, 0, 'A-4 所有键已是规范化形式（无大小写/空白重复）');
  eq(badScore, 0, 'A-5 所有分数均为 0–5 整数且在四类闭集内', `scores=${totalScores}`);
  eq(categoryStrengthOf('no-such-model-xyz', 'planning'), null, 'A-6 未评估模型 ⇒ null');
  eq(categoryStrengthOf('glm-5.4', 'not-a-category'), null, 'A-7 坏类别 ⇒ null');
  eq(categoryStrengthOf('', 'planning'), null, 'A-8 空名 ⇒ null');
  eq(categoryStrengthOf('  GLM-5.4 ', 'ui'), categoryStrengthOf('glm-5.4', 'ui'), 'A-9 大小写/空白归一后同值');
  ok(categoryStrengthOf('glm-5.4', 'ui') !== 0, 'A-10 已评估模型不返回 0 假弱（值非零）');

  console.log('\n【B】覆盖：活跃池 + use_cases 重点模型');
  const catalog = JSON.parse(fs.readFileSync(path.join(root, 'apps/ans-server/src/data/recommended-models.json'), 'utf-8')) as {
    models?: Array<{ name?: string }>;
    use_cases?: Array<{ scenario?: string; primary?: string | string[]; fallback?: string | string[] }>;
  };
  const activePool = ['deepseek-v4-flash', 'glm-5.4', 'kimi-k3.1-pro', 'deepseek-v4-pro'];
  for (const m of activePool) {
    const hasAll = TASK_FIT_CATEGORIES.every((c) => categoryStrengthOf(m, c) !== null);
    ok(hasAll, `B-1 活跃池模型 ${m} 四类均有强度分`);
  }
  const asNames = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : typeof v === 'string' ? [v] : []);
  const wantedScenarios = ['规划', '复杂编码', '界面交互', '视觉设计'];
  let checked = 0;
  for (const uc of catalog.use_cases ?? []) {
    const sc = String(uc.scenario ?? '');
    if (!wantedScenarios.some((w) => sc.includes(w))) continue;
    for (const name of [...asNames(uc.primary), ...asNames(uc.fallback)]) {
      checked++;
      const known = TASK_FIT_CATEGORIES.some((c) => categoryStrengthOf(name, c) !== null);
      ok(known, `B-2 use_cases 重点模型 ${name}（${sc}）在强度表内`);
    }
  }
  ok(checked >= 6, 'B-3 至少核对 6 个 use_cases 重点模型', `checked=${checked}`);
  const allCatalogNames = (catalog.models ?? []).map((m) => String(m.name ?? '')).filter(Boolean);
  ok(allCatalogNames.length > 30, 'B-4 目录模型直读正常', `models=${allCatalogNames.length}`);

  console.log('\n【C】任务类别映射两侧标本');
  eq(taskCategoryOf({ archetype: 'document', planProfile: true }), 'planning', 'C-1 规划子档（document）⇒ planning');
  eq(taskCategoryOf({ archetype: 'research', planProfile: true }), 'planning', 'C-2 规划子档（research）⇒ planning');
  eq(taskCategoryOf({ archetype: 'code' }), 'code', 'C-3 code ⇒ code');
  eq(taskCategoryOf({ archetype: 'ui' }), 'ui', 'C-4 ui ⇒ ui');
  eq(taskCategoryOf({ archetype: 'design' }), 'design', 'C-5 design ⇒ design');
  eq(taskCategoryOf({ archetype: 'document' }), null, 'C-6 document 非规划 ⇒ null（零回归）');
  eq(taskCategoryOf({ archetype: 'research' }), null, 'C-7 research 非规划 ⇒ null');
  eq(taskCategoryOf({ archetype: 'analysis' }), null, 'C-8 analysis ⇒ null');
  eq(taskCategoryOf({ archetype: 'configuration' }), null, 'C-9 configuration ⇒ null');
  eq(taskCategoryOf({ archetype: 'conversation' }), null, 'C-10 conversation ⇒ null');
  eq(taskCategoryOf({ archetype: 'document', planProfile: false }), null, 'C-11 planProfile=false 不误判');
  eq(taskCategoryOf({ archetype: 'code', planProfile: true }), 'planning', 'C-12 planProfile 优先于 archetype');

  console.log('\n【D】rankModelsByCategory 排序稳定性');
  const cands = [
    { name: 'deepseek-v4-flash' },
    { name: 'glm-5.4' },
    { name: 'unknown-model-x' },
    { name: 'kimi-k3.1-pro' },
    { name: 'deepseek-v4-pro' },
  ];
  const snap = JSON.stringify(cands);
  const rankedPlan = rankModelsByCategory('planning', cands);
  eq(rankedPlan[rankedPlan.length - 1]?.name, 'unknown-model-x', 'D-1 未评估排在最后');
  ok(rankedPlan[0]?.name !== 'deepseek-v4-flash', 'D-2 规划类不把 flash 排第一');
  ok(rankedPlan.findIndex((x) => x.name === 'glm-5.4') < rankedPlan.findIndex((x) => x.name === 'deepseek-v4-flash'), 'D-3 规划强（glm-5.4）排在 flash 前');
  eq(JSON.stringify(cands), snap, 'D-4 不改入参');
  const ties = [{ name: 'unknown-tie-a' }, { name: 'unknown-tie-b' }, { name: 'unknown-tie-c' }];
  eq(JSON.stringify(rankModelsByCategory('planning', ties)), JSON.stringify(ties), 'D-5 全未评估 ⇒ 保持入参序（稳定）');
  const uiRanked = rankModelNamesByCategory('ui', ['deepseek-v4-flash', 'glm-5.4', 'kimi-k3.1-pro']);
  eq(uiRanked[0], 'glm-5.4', 'D-6 ui 类 glm-5.4 居首');
  const nullRanked = rankModelsByCategory(null, cands);
  eq(JSON.stringify(nullRanked), snap, 'D-7 类别 null ⇒ 原样返回（零回归）');

  console.log(`\n[rr_zx_20261219_2_s1] ${pass} passed, ${fail} failed`);
  if (fail > 0) process.exit(1);
}
void main();
