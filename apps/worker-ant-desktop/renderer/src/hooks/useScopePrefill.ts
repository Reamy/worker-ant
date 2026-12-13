/**
 * zx_20261204_9 S8「界」：建单表单的「权限边界」预填——两页（任务页 / 任务详情）共用这一份。
 *
 * 为什么抽成 hook：两处表单都要同一套「仅读/仅方案」预填，且任务详情页有 2405 行棘轮
 * （`rr_zx_20261128_1`/`_3`），把这段逻辑留在页面里会把页面顶过闸。词表仍由
 * `core/task-scope.ts` 的 `suggestPermissionScopeFromFields` 一处给出（验收标准优先于描述）；本 hook 只做“何时预填”。
 *
 * 纪律：
 *   · 只在字段为空且本次表单会话首次命中时预填；用户手动填写/清空后不再覆盖；
 *   · 关闭表单重置标记，下次打开重新按题面判断；
 *   · 不改变提交逻辑，不静默写库。
 */
import { useEffect, useRef, type Dispatch, type SetStateAction } from 'react';
import { suggestPermissionScopeFromFields } from '../../../src/main/core/task-scope.js';

export interface ScopePrefillTask {
  description: string;
  acceptance_criteria: string;
  permissionScope: string;
}

export function useScopePrefill<T extends ScopePrefillTask>(
  showCreate: boolean,
  newTask: T,
  setNewTask: Dispatch<SetStateAction<T>>,
): void {
  const prefilledRef = useRef(false);
  useEffect(() => {
    if (!showCreate) { prefilledRef.current = false; return; }
    if (prefilledRef.current || newTask.permissionScope.trim()) return;
    // zx_20261208_2 S1：验收标准优先——长描述里的「只读扫描仓库」不再压掉显式的「不动代码」。
    const suggestion = suggestPermissionScopeFromFields({
      description: newTask.description,
      acceptance: newTask.acceptance_criteria,
    });
    if (!suggestion) return;
    prefilledRef.current = true;
    setNewTask((prev) => (prev.permissionScope.trim() ? prev : { ...prev, permissionScope: suggestion }));
  }, [showCreate, newTask.description, newTask.acceptance_criteria, newTask.permissionScope, setNewTask]);
}
