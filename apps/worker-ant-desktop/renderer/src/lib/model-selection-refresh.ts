/**
 * zx_20261213_4 B2（F1）：任务详情执行期「当前模型」的**轻量补读**——从页面搬出来，守住页面行数棘轮。
 *
 * 病根：`model_selection` 在 executing 之后才落库，页面旧实现只在整页加载时读一次 ⇒
 *   若页面先打开、执行后选型，整段执行期 chip 空白。补读点有两个：
 *   ① 状态翻到 executing/running：重置尝试计数并补读一次（重试轮可能换了模型）；
 *   ② `task.step_model` 事件（选型已定稿）：当前**没有选型**，或**这一步换了路**（重试升档 / 闪档回落）
 *      时补读——zx_20261214_2 S3 放宽的口径，普通按档路由不补读（见 `shouldRefetchOnStepModel`）。
 *
 * 只读取型（`task:modelSelection`），最多 3 次；失败静默（不打断执行视图）。
 * 用 ref 读「当前有没有选型」：事件订阅 effect 只依赖任务 id，闭包里的 state 会停在挂载时。
 */
import { useRef } from 'react';
import { tasks } from './ipc';
import {
  shouldRefetchOnStepModel,
  type ModelSelection,
  type StepModelSwapSignal,
} from '../../../src/main/core/model-selection.js';

const MAX_TRIES = 3;

export function useModelSelectionRefresh(
  taskId: string | undefined,
  current: ModelSelection | null,
  apply: (s: ModelSelection) => void,
): { onExecuting: () => void; onStepModel: (evt?: StepModelSwapSignal | null) => void } {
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
    // zx_20261214_2 S3：把这一步事件本身交给 `shouldRefetchOnStepModel` 判——「还没选型」与
    //   「已有选型但这一步换了路」两种都要补读，其余（普通按档路由）不补读（守 MAX_TRIES 棘轮）。
    onStepModel: (evt?: StepModelSwapSignal | null) => {
      if (shouldRefetchOnStepModel(currentRef.current, evt)) tryFetch();
    },
  };
}
