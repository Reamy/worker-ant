/**
 * S6（方案 `plans/improve/zx_20261202_1.md` §4.3.4「每迁一处，删一处 setInterval，不并存」）：
 * **本任务已外派且未回传 ⇒ 有界读回远端进度**这一小块，从 `TaskDetailPage` 抽出来。
 *
 * 为什么抽：任务详情页有**行数棘轮**（`rr_zx_20261128_1` R7 / `rr_zx_20261128_3` P4-5 都钉 ≤2353 行），
 *   而这块逻辑与页面其余状态无关——只吃"外派单 id / 是否已回传"，吐"远端进度 / 是否读到过"。
 *   抽成 hook 后页面只需一行，棘轮不靠删注释、挪空行去应付。
 *
 * 迁移前后语义**逐条对齐**（承 `zx_20261106_3 B5`，见原页内注释）：
 *   · 有外派单且未回传 ⇒ 挂载先读一次（`nodes:dispatch-result`，读回时 main 顺手刷新进度缓存）；
 *   · 之后由 `nodes` 键事件驱动（外派派出/收口/提问/作答都归 `node.presence` 类）——原 15s 轮询已删；
 *   · 收口/无外派 ⇒ 立刻清空进度并置 `pulled=false`，不拿陈旧进度装活；
 *   · 读回失败 ⇒ 保留上次进度（`pulled` 如实反映"还没读到"）。
 */

import { useEffect } from 'react';
import { nodes } from './ipc';
import { useAppEvent } from './useAppEvents';
import type { NodeRequestProgress } from '../../../../../packages/shared-types/src/nodes.js';

/** 页面从 `context_json` 派生的三键（本 hook 只关心后两键） */
export interface SelfRemoteRef {
  /** `assigned_request_id`：外派单 id（空串=没外派） */
  requestId: string;
  /** `remote_result_at`：远端结果落地时刻（非空=已回传，不再读） */
  resultAt: string;
}

/**
 * 订阅并读回远端进度。
 *
 * @param selfRemote 外派单引用（页面从任务的 `context_json` 现算）
 * @param setProgress 进度写回（`null` = 没有进度可显示）
 * @param setPulled   是否读到过（false ⇒ 界面如实显示"尚未读回"）
 */
export function useSelfRemoteProgress(
  selfRemote: SelfRemoteRef,
  setProgress: (p: NodeRequestProgress | null) => void,
  setPulled: (v: boolean) => void,
): void {
  const { requestId, resultAt } = selfRemote;

  // 首读 + 状态归零：外派单变了或已回传 ⇒ 立刻按事实清空（effect 的依赖即"单子/回传时刻"）
  useEffect(() => {
    if (!requestId || resultAt) { setProgress(null); setPulled(false); return undefined; }
    let cancelled = false;
    setPulled(false);
    void nodes.dispatchResult(requestId)
      .then((r) => {
        if (cancelled) return;
        if (r?.request) { setProgress(r.request.progress ?? null); setPulled(true); }
      })
      .catch(() => { /* 读回失败保留上次进度；`pulled` 如实反映"还没读到" */ });
    return () => { cancelled = true; };
    // setProgress/setPulled 是 useState 的 setter（引用稳定），不列入依赖以免每次渲染重跑
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [requestId, resultAt]);

  // 快路径：`nodes` 键有变化就读一次（无外派单或已回传时是空操作）
  useAppEvent('nodes', () => {
    if (!requestId || resultAt) return;
    void nodes.dispatchResult(requestId)
      .then((r) => {
        if (r?.request) { setProgress(r.request.progress ?? null); setPulled(true); }
      })
      .catch(() => { /* 读回失败保留上次进度 */ });
  }, Boolean(requestId) && !resultAt);
}
