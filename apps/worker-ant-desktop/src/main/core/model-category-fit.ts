/**
 * zx_20261219_2 S1（孙子·因敌制胜 / 管子·度量衡）：**任务类别**映射的唯一纯模块。
 *
 * 只回答两问（零依赖，main 与 renderer 均可直接 import，不拉 electron/DB/网络）：
 *   ① `taskCategoryOf({ archetype, planProfile })` —— 本任务属于四类中的哪一类（不是四类 ⇒ `null`）；
 *   ② `rankModelsByCategory(category, candidates)` —— 给定类别时把候选模型按类别强度稳定排序。
 *
 * 强度分与类别标签的唯一真源在 `@worker-ant/shared-types` 的 `MODEL_CATEGORY_STRENGTH` /
 * `TASK_FIT_CATEGORY_LABEL` —— 本模块不另抄一份分数或中文词表（一个词一个用法）。
 *
 * 映射口径：
 *   · `planProfile` 为真 ⇒ `planning`（规划子档优先，与规划步数/探索配额同一判据）；
 *   · `code` ⇒ `code`；`ui` ⇒ `ui`；`design` ⇒ `design`；
 *   · 其余（`document` 非规划 / `research` 非规划 / `analysis` / `configuration` / `conversation`）
 *     ⇒ `null`：不传类别 ⇒ 旧选型/推荐行为逐字不变（零回归）。
 */
import {
  categoryStrengthOf,
  type TaskFitCategory,
} from '@worker-ant/shared-types';
import type { TaskArchetype } from './task-archetype.js';

export function taskCategoryOf(input: {
  archetype?: TaskArchetype | string | null;
  planProfile?: boolean;
}): TaskFitCategory | null {
  if (input?.planProfile === true) return 'planning';
  switch (input?.archetype) {
    case 'code':
      return 'code';
    case 'ui':
      return 'ui';
    case 'design':
      return 'design';
    default:
      return null;
  }
}

/**
 * 按类别强度稳定排序候选名（不改入参；同强度/同 null 保持入参序；**未评估排在已评估之后**）。
 * 类别为 null 时原样返回（零回归）。
 */
export function rankModelsByCategory<T extends { name?: unknown }>(
  category: TaskFitCategory | null | undefined,
  candidates: readonly T[],
): T[] {
  const list = Array.isArray(candidates) ? [...candidates] : [];
  if (!category) return list;
  const ranked = list.map((item, index) => ({
    item,
    index,
    strength: categoryStrengthOf(item?.name, category),
  }));
  ranked.sort((a, b) => {
    const sa = a.strength === null ? -1 : a.strength;
    const sb = b.strength === null ? -1 : b.strength;
    if (sa !== sb) return sb - sa;
    return a.index - b.index;
  });
  return ranked.map((r) => r.item);
}

/** 按强度排序的模型名列表（供选型/展示用；未评估靠后）。 */
export function rankModelNamesByCategory(
  category: TaskFitCategory | null | undefined,
  names: readonly string[],
): string[] {
  return rankModelsByCategory(category, names.map((name) => ({ name }))).map((x) => String(x.name));
}
