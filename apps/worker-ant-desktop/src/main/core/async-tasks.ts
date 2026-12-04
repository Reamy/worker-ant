/**
 * zx_20261201_1 S4（F8 异步任务面 / O2 在途配额）——**端交完就走**的那一面。
 *
 * 病根（方案 §4 G4）：`POST /invoke {capability:'task_request'}` 是**同步**的——端要一直连着等到
 *   任务跑完才拿到回包。耳机/戒指的连接与电量撑不住这种等待（真机上就是"说了没反应"）。
 *
 * 三件事（方案 §10 S4 判据 1/2/3/5 逐条对应）：
 *   ① **提交即返回**：`submit()` 只落一条"已受理"记录并把 `task_id` 交回去，**不等**执行。
 *      耗时与任务时长无关（判据 1 的机检点：本函数**不是** async，也没 await 任何执行器）。
 *   ② **幂等**：同 `request_id` 重提 ⇒ **同一个 `task_id`**（端断线重试不该在账上多出一件活的副本）。
 *   ③ **配额**：在途件数按**形制**派生（手机 3 / 耳机 1 / 戒指 1，可配），超了就是 429 `busy`，
 *      且**响应体形状与旧同步面一致**（`{error:'busy', detail}`）——老调用方的解析逻辑不用改。
 *
 * 归属（判据 5）：查进度只该查**自己交的**；别人/别端来查 ⇒ 403 `not_your_task` **并留痕**。
 *
 * ⚠ 旧同步 `task_request` 一行不动（判据 4）：本模块是新路由 `/api/v1/tasks` 的实现，
 *   不替换、不包装 `external-calls.ts` 的旧路径。
 */

import { normalizeTerminalKind } from '@worker-ant/shared-types';

/** 端交来的一件活的三态（与 `END_FEEDBACK_STATES` 同口径，但这里是**任务生命周期**）。 */
export const ASYNC_TASK_STATES = ['queued', 'running', 'done', 'failed', 'cancelled'] as const;
export type AsyncTaskState = (typeof ASYNC_TASK_STATES)[number];

export function isAsyncTaskState(v: unknown): v is AsyncTaskState {
  return typeof v === 'string' && (ASYNC_TASK_STATES as readonly string[]).includes(v);
}

/**
 * 在途配额（方案 §10 S4 判据 3 的三个数字）——**按形制**，默认值即真源。
 *
 * 为什么手机 3、耳机/戒指 1：手机的屏能看进度、能取消，允许排三件；耳机/戒指一次只该挂一件
 *   （它们的回执是一声"成了/没成"，挂三件就没法说清是哪件）。
 * 表外形制（`other`/`speaker`/`wall`/`glasses`）取 1：**没有屏就得一件一件来**。
 */
export const ASYNC_INFLIGHT_LIMITS: Readonly<Record<string, number>> = {
  phone: 3,
  earbuds: 1,
  ring: 1,
  other: 1,
  glasses: 1,
  speaker: 1,
  wall: 1,
};

/** 某形制允许的同时在途件数（认不出 ⇒ 1，宁严不松）。 */
export function inflightLimitForKind(
  kind: string | null | undefined,
  limits: Readonly<Record<string, number>> = ASYNC_INFLIGHT_LIMITS,
): number {
  const k = normalizeTerminalKind(kind);
  const n = limits[k];
  return typeof n === 'number' && Number.isInteger(n) && n >= 0 ? n : 1;
}

/** 一件异步任务在端口侧的**最小可见形状**。 */
export interface AsyncTaskView {
  taskId: string;
  state: AsyncTaskState;
  /** 终态/中途的一句话摘要（没有就不给，不编）。 */
  summary?: string;
}

/**
 * 任务引擎的注入面（生产＝`main/index.ts` 里接真引擎；回归喂假）。
 *
 * `create` 必须是**同步返回 `taskId`** 的：把"建任务"和"跑任务"分开，是本模块最核心的一条
 *   ——判据 1 的"提交耗时与任务时长无关"就是靠这个签名守住的（没有 Promise 可等待）。
 */
export interface AsyncTaskStore {
  /** 建一条任务记录并立刻给编号（**同步**）。 */
  create(input: {
    terminalId: string;
    kind: string;
    requestId: string | null;
    prompt: string;
    acceptance: string | null;
    threadId: string | null;
  }): string;
  /** 查一件的状态（查无 ⇒ null）。 */
  status(taskId: string): AsyncTaskView | null;
  /** 该终端当前在途件数（只数非终态）。 */
  inFlight(terminalId: string): number;
  /** 叫停（真停由执行器负责；这里只落意图）。 */
  cancel?(taskId: string): boolean;
  /** 一件任务属于谁（归属校验的唯一来源）。 */
  ownerOf(taskId: string): string | null;
}

/** 审计留痕（与 `wa_external_calls` 同口径；被拒也留）。 */
export interface AsyncTaskAuditEntry {
  terminalId: string;
  taskId?: string;
  result: 'ok' | 'denied' | 'error';
  reason?: string;
}

export interface AsyncTaskResult {
  status: number;
  body: unknown;
}

export interface AsyncTaskDeps {
  store: AsyncTaskStore;
  audit(entry: AsyncTaskAuditEntry): void;
  /** 该端形制（生产＝`terminalKindOf`）。 */
  kindOf(terminalId: string): string | null | undefined;
  limits?: Readonly<Record<string, number>>;
  /**
   * zx_20261201_3 C4-a：新任务受理后写 thread 事实线（幂等重放不写，避免同一件事两条线）。
   */
  onThreadEvent?(input: { terminalId: string; threadId: string | null; summary: string }): void;
}

/** 端口形状（`inbound-gate` 消费；`submit` 同步，`status` 纯读）。 */
export interface AsyncTaskPort {
  submit(terminalId: string, capabilities: readonly string[], body: unknown): AsyncTaskResult;
  status(terminalId: string, capabilities: readonly string[], taskId: string): AsyncTaskResult;
  cancel(terminalId: string, capabilities: readonly string[], body: unknown): AsyncTaskResult;
}

/** 载荷上限与旧同步面同一口径（`external-calls.TASK_REQUEST_MAX_*` 的数不另写一套口径值）。 */
export const ASYNC_TASK_MAX_PROMPT = 4000;
export const ASYNC_TASK_MAX_ACCEPTANCE = 2000;

function asRecord(v: unknown): Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
}

/**
 * 造一个异步任务端口。
 *
 * 幂等表在**进程内**（`request_id → task_id`）。为什么不做持久化：`request_id` 的意义是
 *   "同一端在本轮连接期内的重试"，跨重启的重复提交本就是两件活；把它做成长期去重反而
 *   会让"用户真的想再跑一遍"永远跑不起来。真正的长账是任务库本身。
 */
export function createAsyncTaskPort(deps: AsyncTaskDeps): AsyncTaskPort {
  const limits = deps.limits ?? ASYNC_INFLIGHT_LIMITS;
  /** `request_id`（含 terminalId 前缀）⇒ taskId；只在**成功受理**后写入。 */
  const idem = new Map<string, string>();

  const denied = (terminalId: string, reason: string, status: number, extra: Record<string, unknown> = {}): AsyncTaskResult => {
    deps.audit({ terminalId, result: 'denied', reason });
    return { status, body: { error: reason, ...extra } };
  };

  /** 能力闸：没授 `task_request` ⇒ 403（与旧面同一把尺，不另立第二套判据）。 */
  const canRequest = (capabilities: readonly string[]): boolean => capabilities.includes('task_request');

  const submit = (terminalId: string, capabilities: readonly string[], body: unknown): AsyncTaskResult => {
    if (!canRequest(capabilities)) return denied(terminalId, 'capability_not_granted', 403);
    const b = asRecord(body);
    const prompt = typeof b.prompt === 'string' ? b.prompt.trim() : '';
    if (!prompt) return { status: 400, body: { error: 'prompt_required' } };
    if (prompt.length > ASYNC_TASK_MAX_PROMPT) return { status: 400, body: { error: 'prompt_too_long', limit: ASYNC_TASK_MAX_PROMPT } };
    const acceptanceRaw = typeof b.acceptance === 'string' ? b.acceptance.trim() : '';
    if (acceptanceRaw.length > ASYNC_TASK_MAX_ACCEPTANCE) {
      return { status: 400, body: { error: 'acceptance_too_long', limit: ASYNC_TASK_MAX_ACCEPTANCE } };
    }
    const requestId = typeof b.request_id === 'string' && b.request_id.trim() ? b.request_id.trim() : null;
    const threadId = typeof b.thread_id === 'string' && b.thread_id.trim() ? b.thread_id.trim() : null;
    const kind = normalizeTerminalKind(deps.kindOf(terminalId));

    // ② 幂等：同端同 request_id ⇒ 直接回原 task_id（不新建、不重复占配额）。
    if (requestId) {
      const key = `${terminalId}|${requestId}`;
      const prev = idem.get(key);
      if (prev) {
        const view = deps.store.status(prev);
        deps.audit({ terminalId, taskId: prev, result: 'ok', reason: 'idempotent_replay' });
        return { status: 200, body: { task_id: prev, state: view?.state ?? 'queued', idempotent: true } };
      }
    }

    // ③ 在途配额（按形制）。响应体**形状**与旧同步面一致：`{error:'busy', detail}`。
    const limit = inflightLimitForKind(kind, limits);
    const used = deps.store.inFlight(terminalId);
    if (used >= limit) {
      deps.audit({ terminalId, result: 'denied', reason: 'busy' });
      return {
        status: 429,
        body: {
          error: 'busy',
          detail: `同一终端同时在途上限 ${limit} 件（${kind}）`,
          limit,
          used,
        },
      };
    }

    // ① 提交即返回：`store.create` 同步给编号，**不等**执行。
    let taskId: string;
    try {
      taskId = deps.store.create({
        terminalId,
        kind,
        requestId,
        prompt,
        acceptance: acceptanceRaw || null,
        threadId,
      });
    } catch {
      deps.audit({ terminalId, result: 'error', reason: 'enqueue_failed' });
      return { status: 503, body: { error: 'enqueue_failed' } };
    }
    if (requestId) idem.set(`${terminalId}|${requestId}`, taskId);
    deps.audit({ terminalId, taskId, result: 'ok' });
    try {
      deps.onThreadEvent?.({ terminalId, threadId, summary: prompt.slice(0, 80) });
    } catch { /* 事实线写失败不影响已受理的任务 */ }
    return { status: 200, body: { task_id: taskId, state: 'queued' } };
  };

  const status = (terminalId: string, capabilities: readonly string[], taskId: string): AsyncTaskResult => {
    if (!canRequest(capabilities)) return denied(terminalId, 'capability_not_granted', 403);
    const id = String(taskId ?? '').trim();
    if (!id) return { status: 400, body: { error: 'task_id_required' } };
    const owner = deps.store.ownerOf(id);
    // 查无此事：与"不是你的"分开说（前者 404，后者 403）——但两者都留痕。
    if (owner === null) return denied(terminalId, 'task_not_found', 404);
    // ⑤ 归属：只读自己交的。
    if (owner !== terminalId) return denied(terminalId, 'not_your_task', 403);
    const view = deps.store.status(id);
    if (!view) return denied(terminalId, 'task_not_found', 404);
    return { status: 200, body: { task_id: view.taskId, state: view.state, ...(view.summary ? { summary: view.summary } : {}) } };
  };

  const cancel = (terminalId: string, capabilities: readonly string[], body: unknown): AsyncTaskResult => {
    if (!canRequest(capabilities)) return denied(terminalId, 'capability_not_granted', 403);
    const b = asRecord(body);
    const id = typeof b.task_id === 'string' ? b.task_id.trim() : '';
    if (!id) return { status: 400, body: { error: 'task_id_required' } };
    const owner = deps.store.ownerOf(id);
    if (owner === null) return denied(terminalId, 'task_not_found', 404);
    if (owner !== terminalId) return denied(terminalId, 'not_your_task', 403);
    const ok = deps.store.cancel ? deps.store.cancel(id) : false;
    if (!ok) return { status: 409, body: { error: 'not_cancellable' } };
    deps.audit({ terminalId, taskId: id, result: 'ok', reason: 'cancelled' });
    return { status: 200, body: { task_id: id, state: 'cancelled' } };
  };

  return { submit, status, cancel };
}
