/**
 * zx_20261201_1 S5 生产接线（F9 手机带屏端）——**手机要看的两个只读面**。
 *
 * §18.9 第 5 项收口：手机壳此前只有静态入口，`审批`/`看成果`没有面向终端的读口。
 *   本模块补两个**只读**端点（`GET /api/v1/approvals`、`GET /api/v1/deliverables`）：
 *   · 审批面＝**该终端自己**的 `awaiting_approval` 计划（IntentPlan；批准仍走 `/intent/execute`）；
 *   · 成果面＝**该终端交的任务**派生出的成果（按 `context_json.terminal_id` 归属，不发别人的）。
 *
 * 三条纪律：
 *   ① **只读**：两路都不改库；批准/看全文仍需 `/intent/execute` 或桌面。
 *   ② **归属**：审批按 `terminal_id` 过滤、成果按 `terminal_id` 关联，**绝不**把别人的计划/成果列给它。
 *   ③ **能力闸**：与任务面同一把尺（`task_request` 或 `intent_control`），未授 ⇒ 403 且如实说。
 *
 * 零 electron：只认一个窄 DB 面；rr 用 node:sqlite 直跑真实现。
 */

import type { AsyncTaskResult } from './async-tasks.js';

/** 本模块用到的最小 DB 面。 */
export interface MobileDataDb {
  prepare(sql: string): {
    all(...args: unknown[]): unknown[];
    get(...args: unknown[]): unknown;
  };
}

export interface MobileDataPort {
  approvals(terminalId: string, capabilities: readonly string[]): AsyncTaskResult;
  deliverables(terminalId: string, capabilities: readonly string[]): AsyncTaskResult;
}

function parseJson(raw: unknown): Record<string, unknown> {
  try {
    const o = JSON.parse(String(raw ?? '{}'));
    return o && typeof o === 'object' && !Array.isArray(o) ? (o as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

export function createMobileDataPort(deps: { db: MobileDataDb }): MobileDataPort {
  const { db } = deps;
  const allowed = (caps: readonly string[]): boolean =>
    caps.includes('task_request') || caps.includes('intent_control');

  const approvals = (terminalId: string, capabilities: readonly string[]): AsyncTaskResult => {
    if (!allowed(capabilities)) return { status: 403, body: { error: 'capability_not_granted' } };
    const rows = db.prepare(
      `SELECT id, params_json, approval_code, approval_expires_at, risk_json, created_at
         FROM wa_intent_plans
        WHERE terminal_id = ? AND status = 'awaiting_approval'
        ORDER BY created_at DESC LIMIT 20`,
    ).all(terminalId) as Array<{
      id?: string; params_json?: string; approval_code?: string;
      approval_expires_at?: string; risk_json?: string; created_at?: string;
    }>;
    return {
      status: 200,
      body: {
        plans: rows.map((r) => ({
          plan_id: r.id ?? '',
          approval_code: r.approval_code ?? '',
          expires_at: r.approval_expires_at ?? null,
          risk: parseJson(r.risk_json),
          params: parseJson(r.params_json),
          created_at: r.created_at ?? null,
        })),
      },
    };
  };

  const deliverables = (terminalId: string, capabilities: readonly string[]): AsyncTaskResult => {
    if (!allowed(capabilities)) return { status: 403, body: { error: 'capability_not_granted' } };
    const rows = db.prepare(
      `SELECT d.id, d.name, d.type, d.status, d.created_at, d.is_primary
         FROM wa_deliverables d
         JOIN wa_tasks t ON t.id = d.task_id
        WHERE json_extract(t.context_json, '$.terminal_id') = ?
        ORDER BY d.created_at DESC LIMIT 50`,
    ).all(terminalId) as Array<{
      id?: string; name?: string; type?: string; status?: string;
      created_at?: string; is_primary?: number;
    }>;
    return {
      status: 200,
      body: {
        deliverables: rows.map((r) => ({
          id: r.id ?? '',
          name: r.name ?? '',
          type: r.type ?? '',
          status: r.status ?? '',
          primary: Number(r.is_primary ?? 0) === 1,
          created_at: r.created_at ?? null,
        })),
      },
    };
  };

  return { approvals, deliverables };
}
