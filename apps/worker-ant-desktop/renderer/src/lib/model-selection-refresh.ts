/**
 * zx_20261213_4 B2（F1）：任务详情执行期「当前模型」的**轻量补读**——从页面搬出来，守住页面行数棘轮。
 *
 * 病根：`model_selection` 在 executing 之后才落库，页面旧实现只在整页加载时读一次 ⇒
 *   若页面先打开、执行后选型，整段执行期 chip 空白。补读点有两个：
 *   ① 状态翻到 executing/running：重置尝试计数并补读一次（重试轮可能换了模型）；
 *   ② 首个 `task.step_model` 事件（选型已定稿）：当前没有选型时才补读。
 *
 * 只读取型（`task:modelSelection`），最多 3 次；失败静默（不打断执行视图）。
 * 用 ref 读「当前有没有选型」：事件订阅 effect 只依赖任务 id，闭包里的 state 会停在挂载时。
 */
import { useRef } from 'react';
import { tasks } from './ipc';
import type { ModelSelection } from '../../../src/main/core/model-selection.js';

const MAX_TRIES = 3;

export function useModelSelectionRefresh(
  taskId: string | undefined,
  current: ModelSelection | null,
  apply: (s: ModelSelection) => void,
): { onExecuting: () => void; onStepModel: () => void } {
  const currentRef = useRef<ModelSelection | null>(current);
  currentRef.current = current;
  const triesRef = useRef(0);
  const tryFetch = (): void => {
    if (!taskId || triesRef.current >= MAX_TRIES) return;
    triesRef.current += 1;
    void tasks.modelSelection(taskId).then((r) => {
      if (r?.modelSelection) apply(r.modelSelection);
    }).catch(() => { /* 只读失败不打断执行视图 */ });
  };
  return {
    onExecuting: () => { triesRef.current = 0; tryFetch(); },
    onStepModel: () => { if (!currentRef.current) tryFetch(); },
  };
}
