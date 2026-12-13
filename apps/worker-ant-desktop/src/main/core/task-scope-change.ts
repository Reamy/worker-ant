/**
 * zx_20261208_2 S2「口」：**任务权限边界**的唯一写口（纯 core、零 electron）。
 *
 * 病根（真标本 `c25b831d-…`）：`wa_tasks.permission_scope` 在建单时被预填成「仅读」，
 *   此后既无 GUI 展示也无 IPC 可改；`ask_user` 的答复只进会话，不写这一列 ⇒ 用户回复 A 两次，
 *   引擎每次重跑仍读到「仅读」、写 `plans/improve/zx_20261208_1.md` 仍被拒。
 *   模型让用户「去任务/项目设置里改」，但那个设置根本不存在。
 *
 * 本模块只回答一件事：把某任务的权限边界改成用户显式给出的值，并如实返回改没改。
 *   · 终态（completed/archived）拒改——与岗位改派同一条纪律：改写历史来路会让沉淀失真；
 *   · 同值不写库、不落审计（「点保存」不该刷出一串空改动）；
 *   · 空串 = 清除（unrestricted）；非空原样存，解析仍只归 `task-scope.ts` 的 `parseTaskScope`。
 */
export type TaskScopeChangeCode = 'NOT_FOUND' | 'TASK_TERMINAL' | 'WRITE_FAILED';

export interface TaskScopeChangeResult {
  ok: boolean;
  changed: boolean;
  from: string;
  to: string;
  code?: TaskScopeChangeCode;
  message?: string;
}

/** 本模块用到的库窄面——rr 可传 node:sqlite 内存库。 */
export interface TaskScopeChangeDb {
  prepare(sql: string): {
    get(...args: unknown[]): unknown;
    run(...args: unknown[]): unknown;
  };
}

export function applyTaskScopeChange(
  db: TaskScopeChangeDb,
  taskId: string,
  raw: string | null | undefined,
): TaskScopeChangeResult {
  const id = String(taskId ?? '').trim();
  if (!id) return { ok: false, changed: false, from: '', to: '', code: 'NOT_FOUND', message: '任务不存在' };

  let row: { status?: string | null; permission_scope?: string | null } | undefined;
  try {
    row = db.prepare('SELECT status, permission_scope FROM wa_tasks WHERE id = ?').get(id) as
      | { status?: string | null; permission_scope?: string | null }
      | undefined;
  } catch (e) {
    return { ok: false, changed: false, from: '', to: '', code: 'WRITE_FAILED', message: `权限边界读取失败：${(e as Error)?.message || String(e)}` };
  }
  if (!row) return { ok: false, changed: false, from: '', to: '', code: 'NOT_FOUND', message: '任务不存在' };

  const status = String(row.status ?? '');
  if (status === 'completed' || status === 'archived') {
    return {
      ok: false,
      changed: false,
      from: String(row.permission_scope ?? '').trim(),
      to: String(raw ?? '').trim(),
      code: 'TASK_TERMINAL',
      message: '任务已结束（完成/归档）——不能改权限边界：那会改写历史来路',
    };
  }

  const from = String(row.permission_scope ?? '').trim();
  const to = String(raw ?? '').trim();
  if (from === to) return { ok: true, changed: false, from, to };

  try {
    db.prepare("UPDATE wa_tasks SET permission_scope = ?, updated_at = datetime('now') WHERE id = ?").run(to || null, id);
  } catch (e) {
    return { ok: false, changed: false, from, to, code: 'WRITE_FAILED', message: `权限边界写入失败：${(e as Error)?.message || String(e)}` };
  }
  return { ok: true, changed: true, from, to };
}
