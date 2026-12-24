/**
 * 「越界即拒」——变更类工具的**调用时**状态闸（zx_20261023_3 批二）。
 *
 * 实测事故：任务 `0ba7a0d4` 被暂停（16:14:08 本地；库内 UTC 08:14:08）之后，执行体仍能
 * 重启两个 M2 任务、把验收 3/6 的 `1ec0a89a` 标成完成、新建两个任务、改写方案文件、给任务发消息。
 * 根因不是"模型不听话"，而是**变更世界的工具根本不看任务状态**：`update_task_status` /
 * `create_task` / `edit_file` / `register_deliverable` / `send_message_to_task` … 都对 `paused` 一无所知。
 *
 * 两个刻意的边界（承既有裁定「守卫只拦会改变世界的动作，不拦表态」）：
 *  - 只拦**会改变世界**的那批（文件/交付物/任务树/记忆/项目/子代理/设备/MCP/shell；逐件见下表）；
 *  - **不拦表态**：`ask_user`（请求用户）、`escalate_to_human`（请求人类）、`interrupt`（叫停）、
 *    `decide`（只读聚合）——把它们也拒掉，等于暂停中的任务连"我有问题要问/我要停"都说不出口。
 *  - 只读工具一律不受影响：暂停后仍可读盘、读库、看任务——**看**不是越界。
 *
 * 判据只认**任务状态**（起跑判据 `stop-signals.ts` 的同一组状态语义）：`executing/preparing/running`
 * 放行，`paused` / 终态 / 查不到行一律拒。闸在**调用时**读库（不是装配时快照）——同一 run 内
 * 前一步被暂停，后一步就进不来。
 */

/** 会改变世界的工具名——与 `tool-registry.ts` 的 `isReadOnly: false` 对账口径见 rr 套件 E 组。 */
export const WORLD_MUTATING_TOOLS = [
  // write —— 文件 / 交付物 / 项目 / 记忆
  'write_file',
  'edit_file',
  'update_project_terms',
  'update_memory',
  'save_memory',
  'merge_memories',
  'remember_preference',
  'forget_preference',
  'create_deliverable',
  'register_deliverable',
  'mark_exemplar',
  // zx_20261222_4 B3：写推广账本/周账（落 dataDir/promotion/*.jsonl）——属变更类，暂停态须拒。
  'promotion_ledger',
  // control —— 任务树 / 收口 / 计划模式 / 跨任务消息
  'complete_investigation',
  'finalize_task',
  'create_task',
  'update_task_status',
  'enter_plan_mode',
  'exit_plan_mode',
  'send_message_to_task',
  // zx_20261217_2 S1：建/停定时计划会改变世界（写 wa_schedules ⇒ 到点落任务），暂停任务不得建/停。
  'schedule_create',
  'schedule_cancel',
  // zx_20261125_2 B2：让出会改任务上下文并暂停本轮——属变更类，须走状态闸。
  'yield_to_background',
  // shell —— 命令即世界
  'execute_command',
  'bash',
  'git_clone',
  'run_privileged',
  // memory —— 前瞻 / 工作记忆 / 盲区 / 负空间 / 技能草案
  'remember_intent',
  'note_working_context',
  'register_unknown',
  'register_negative',
  'propose_skill',
  // resource —— 子代理 / 协作组 / MCP / 技能执行
  'call_mcp_tool',
  'skill',
  'spawn_subagent',
  'await_subagents',
  'spawn_debate',
  'recruit_swarm',
  // zx_20261127_1「代」：浏览器代发的四个变更件（launch/open/screenshot/act 都会改变浏览器/磁盘）。
  'browser_launch',
  'browser_open',
  'browser_screenshot',
  'browser_act',
  // device —— 控制与意图
  'device_control',
  'device_intent',
] as const;

/**
 * zx_20261221_2 B2（M-13）：**计划模式内仍须可用的计划类工具白名单**——`status==='planning'` 时放行。
 *
 * 病根（S1 实证）：`enter_plan_mode` 把状态置 `planning` 后，本闸只放行 `executing/preparing/running`
 *   ⇒ `exit_plan_mode` / `create_task` 自身也被拒（`status_planning`），任务永久卡在 planning。
 *   只放行计划类工具；`write_file`/`bash` 等变更类工具在 planning 下仍拒（不扩大可写面）。
 */
export const PLAN_MODE_TOOLS = ['exit_plan_mode', 'create_task', 'send_message_to_task'] as const;

/** 是否属于「计划模式白名单」工具（planning 态放行依据）。 */
export function isPlanModeTool(toolName: string): boolean {
  return (PLAN_MODE_TOOLS as readonly string[]).includes(toolName);
}

/** 表态类：非只读，但**不改变世界**，暂停期间仍应放行（见本文件头注）。 */
export const NON_MUTATING_CONTROL_TOOLS = ['ask_user', 'escalate_to_human', 'interrupt', 'decide'] as const;

/**
 * zx_20261120_1 M5：远程只读任务的**装配期禁用面**（从任务上下文读，坏形 ⇒ 空数组）。
 * 与运行期 `readonlyRefusal` 共用同一份键名，防两处各读各的。
 */
export function readonlyDenyToolsOf(ctx: Record<string, unknown>): string[] {
  const raw = ctx.readonly_deny_tools;
  return Array.isArray(raw) ? raw.filter((x): x is string => typeof x === 'string' && x.length > 0) : [];
}

/** 只读任务对某个变更类工具的拒绝回执（不在禁用面内 ⇒ `null`）。 */
export function readonlyRefusal(toolName: string, deny: readonly string[]): string | null {
  if (!deny.includes(toolName)) return null;
  return JSON.stringify({ error: '本任务是跨机只读分析：只读工具可用，写文件/登记产出物/执行命令等变更动作被拒绝（未执行）。请用结论作答。', refused: 'readonly_run', tool: toolName });
}

export interface MutationGateVerdict {
  ok: boolean;
  /** 拒绝因由（机器词，进日志/断言的稳定键）：`status_paused` / `status_terminal:<s>` / `status_missing`。 */
  reason?: string;
  /** 回给模型的说明（只在该工具被拒时非空）。 */
  message?: string;
}

/** 该工具是否受闸（不看状态，只看"是不是变更类"）。 */
export function isWorldMutatingTool(toolName: string): boolean {
  return (WORLD_MUTATING_TOOLS as readonly string[]).includes(toolName);
}

/**
 * 调用时判据。`status` 由调用方**当场**从库里读（不得传装配时的快照）。
 * 非变更类工具一律放行——闸的覆盖面只在 `WORLD_MUTATING_TOOLS`。
 */
export function mutationGateVerdict(status: string | null | undefined, toolName: string, readonlyDeny?: readonly string[]): MutationGateVerdict {
  if (readonlyDeny?.includes(toolName)) {
    return { ok: false, reason: 'readonly_run', message: '本任务是跨机只读分析：只读工具可用，写文件/登记产出物/执行命令等变更动作被拒绝（未执行）。请用结论作答。' };
  }
  if (!isWorldMutatingTool(toolName)) return { ok: true };
  if (status === 'executing' || status === 'preparing' || status === 'running') return { ok: true };
  // zx_20261221_2 B2（M-13）：计划模式内计划类工具放行（exit_plan_mode/create_task/send_message_to_task），
  //   其余变更类工具仍在 planning 下拒（给模型留出退出计划模式的唯一活路，打破死锁）。
  if (status === 'planning' && isPlanModeTool(toolName)) return { ok: true };
  const reason =
    !status ? 'status_missing'
    : status === 'paused' ? 'status_paused'
    : status === 'completed' || status === 'failed' || status === 'archived' ? `status_terminal:${status}`
    : `status_${status}`;
  return {
    ok: false,
    reason,
    message: `任务当前状态为 ${status ?? '不存在'}，已暂停或结束：本工具会改变世界，本次调用被拒绝，未执行。请勿重试；等待恢复后由新一轮执行继续。`,
  };
}
