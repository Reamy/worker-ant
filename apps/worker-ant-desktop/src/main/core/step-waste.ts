/**
 * zx_20261219_4 S4「步级浪费账」（大野耐一·彻底消除浪费 / 管子·度量衡 / 维特根斯坦·意义即用法）。
 *
 * 病根（方案 §2.2）：收口账只报「步数 107/55（1.95×）」与「工具拒绝 N 次」，从没说清
 *   这些步里有多少花在**撞墙**（被拒 / 工具错误 / 构建测试失败 / 同结果重复调用）；
 *   `completion_efficiency` 无 waste 字段、renderer 也不展示。本模块把这笔账做成**零 LLM 的确定性派生**。
 *
 * 口径（全部来自既有账，不新建表、不猜语义；四类互斥、不重复计）：
 *   · `denied`       = `summarizeToolDenials`（wa_task_runtime_evidence 有 deny_reason 的行）总数；
 *   · `tool_error`   = `wa_task_conversations.role='tool'` 里**非 shell 工具**（排除 bash/execute_command/ask_user）
 *                      结果为 JSON 且带 `error` 字符串、且无 `deny_kind` 的行（shell 失败归下一类）；
 *   · `build_failed` = `summarizeCommandFailures`（shell 里测试/构建/类型检查真失败）总数；
 *   · `repeat_call`  = 同一「工具名 + 结果正文前 400 字」在本任务内再次出现（首现不算），
 *                      且该行未归入 denied/tool_error（shell 的错误行不重复计）；
 *   · `wastedSteps`  = min(stepsUsed, denied + tool_error + build_failed + repeat_call)（不超实际步数）；
 *   · `wastedRate`   = wastedSteps / stepsUsed（stepsUsed ≤ 0 ⇒ null，不编 0）。
 *
 * 边界：零 electron / 零网络 / 零 LLM / 零时钟；`buildStepWaste` 纯函数、`wasteForTask` 最小 db 只读口；
 *   脏 JSON/缺表/超长正文一律不抛（归 0 或跳过该行）。
 */

import {
  summarizeToolDenials,
  summarizeCommandFailures,
  type DenialSummary,
  type CommandFailureSummary,
} from './tool-denials.js';

/** 浪费步分类账（落在 `context_json.completion_efficiency.waste`）。 */
export interface StepWasteSummary {
  stepsUsed: number;
  denied: number;
  tool_error: number;
  build_failed: number;
  repeat_call: number;
  wastedSteps: number;
  /** 0..1（四位小数）；stepsUsed ≤ 0 ⇒ null（不编 0）。 */
  wastedRate: number | null;
  /** 拒绝类别分布（来自 DenialSummary.byKind；无拒绝 ⇒ {}）。 */
  byKind: Record<string, number>;
}

export interface BuildStepWasteInput {
  stepsUsed: number;
  denials?: DenialSummary | null;
  commandFailures?: CommandFailureSummary | null;
  /** `wa_task_conversations` 中 `role='tool'` 的 content 原文（按插入序）。 */
  toolRows?: readonly string[] | null;
}

const REPEAT_BODY_MAX = 400;
const SKIP_ERROR_TOOLS = new Set(['ask_user', 'bash', 'execute_command']);

interface ParsedToolRow {
  tool: string;
  isDeny: boolean;
  isError: boolean;
  isShellError: boolean;
  fingerprint: string;
}

function parseToolRow(content: string): ParsedToolRow | null {
  if (typeof content !== 'string') return null;
  const m = /^\s*\[([a-z_0-9]+)\]/.exec(content);
  if (!m) return null;
  const tool = m[1]!;
  const body = content.slice(m[0].length).trim();
  let isDeny = false;
  let rawError = false;
  if (body.startsWith('{')) {
    try {
      const o = JSON.parse(body) as { error?: unknown; deny_kind?: unknown };
      isDeny = typeof o?.deny_kind === 'string' && o.deny_kind.trim() !== '';
      rawError = !isDeny && typeof o?.error === 'string' && o.error.trim() !== '';
    } catch { /* 非完整 JSON（被截断的长行）按普通行处理 */ }
  }
  const isShell = tool === 'bash' || tool === 'execute_command';
  const isError = rawError && !SKIP_ERROR_TOOLS.has(tool);
  const isShellError = rawError && isShell;
  const fp = `${tool}\u0000${body.slice(0, REPEAT_BODY_MAX)}`;
  return { tool, isDeny, isError, isShellError, fingerprint: fp };
}

/** 纯函数：按既有账构造浪费步分类账（同输入恒同输出、不抛）。 */
export function buildStepWaste(input: BuildStepWasteInput): StepWasteSummary {
  const stepsUsed = Math.max(0, Math.floor(Number(input.stepsUsed) || 0));
  const denials = input.denials ?? null;
  const denied = Math.max(0, Math.floor(Number(denials?.total) || 0));
  const byKind: Record<string, number> = {};
  for (const [k, v] of Object.entries(denials?.byKind ?? {})) {
    const n = Math.max(0, Math.floor(Number(v) || 0));
    if (n > 0) byKind[k] = n;
  }
  const buildFailed = Math.max(0, Math.floor(Number(input.commandFailures?.total) || 0));
  let toolError = 0;
  let repeat = 0;
  const seen = new Set<string>();
  for (const row of input.toolRows ?? []) {
    const p = parseToolRow(row);
    if (!p) continue;
    const wasSeen = seen.has(p.fingerprint);
    seen.add(p.fingerprint);
    // 互斥优先级：denied（对话里的 deny_kind 行不计数——denied 以 runtime_evidence 单源计）；
    //   shell 错误行归 build_failed（commandFailures，单源）不在此计，也不计重复；
    //   非 shell 工具错误归 tool_error；其余同结果体再次出现归 repeat_call。
    if (p.isDeny || p.isShellError) continue;
    if (p.isError) { toolError++; continue; }
    if (wasSeen) repeat++;
  }
  // 对话里带 deny_kind 的拒绝行与 runtime_evidence 的 denied 同源；若 runtime evidence 缺失（如非 shell 工具）
  // 且对话有 deny_kind 行，不重复计 —— 保持 denied = DenialSummary.total 的单一口径。
  const rawWasted = denied + toolError + buildFailed + repeat;
  const wastedSteps = stepsUsed > 0 ? Math.min(stepsUsed, rawWasted) : rawWasted;
  const wastedRate = stepsUsed > 0 ? Math.round((wastedSteps / stepsUsed) * 10000) / 10000 : null;
  return {
    stepsUsed,
    denied,
    tool_error: toolError,
    build_failed: buildFailed,
    repeat_call: repeat,
    wastedSteps,
    wastedRate,
    byKind,
  };
}

/** 收口行文案（与 two 出口共享；全 0/无账 ⇒ 空串不出行）。 */
export function wasteCheckLine(w: StepWasteSummary | null | undefined): string {
  if (!w) return '';
  const total = w.denied + w.tool_error + w.build_failed + w.repeat_call;
  if (total <= 0 || w.stepsUsed <= 0) return '';
  const rate = w.wastedRate != null ? `，占 ${Math.round(w.wastedRate * 100)}%` : '';
  return `[INFO] 浪费步：拒绝 ${w.denied} · 工具错误 ${w.tool_error} · 构建/测试失败 ${w.build_failed} · 重复结果 ${w.repeat_call}；合计 ${w.wastedSteps} 步${rate}（重复按同工具同结果体计，仅记账不改评分）。`;
}

/** 最小只读库口（与 tool-denials 同形，可互传）。 */
export interface WasteDb {
  prepare(sql: string): { all(...args: unknown[]): unknown[]; get(...args: unknown[]): unknown };
}

/**
 * 从既有库账派生浪费账（`wasteCheckLine` 与 `completion_efficiency.waste` 共用这一处取数）：
 *   denials ← summarizeToolDenials；commandFailures ← summarizeCommandFailures；
 *   toolRows ← `wa_task_conversations WHERE task_id=? AND role='tool' ORDER BY rowid`。
 * 读不到任何一项 ⇒ 该项按 0（不抛）。
 */
export function wasteForTask(
  db: WasteDb,
  taskId: string,
  ctxJson?: unknown,
): StepWasteSummary {
  let stepsUsed = 0;
  try {
    const ctx = (ctxJson && typeof ctxJson === 'object' ? ctxJson : {}) as Record<string, unknown>;
    const em = (ctx.execution_metrics && typeof ctx.execution_metrics === 'object' ? ctx.execution_metrics : {}) as Record<string, unknown>;
    stepsUsed = Number(em.stepsUsed) || Number(ctx.steps_total) || 0;
  } catch { stepsUsed = 0; }
  if (stepsUsed <= 0) {
    try {
      const row = db.prepare('SELECT context_json FROM wa_tasks WHERE id = ?').get(taskId) as { context_json?: string | null } | undefined;
      const ctx = JSON.parse(String(row?.context_json ?? '{}')) as Record<string, unknown>;
      const em = (ctx.execution_metrics && typeof ctx.execution_metrics === 'object' ? ctx.execution_metrics : {}) as Record<string, unknown>;
      stepsUsed = Number(em.stepsUsed) || Number(ctx.steps_total) || 0;
    } catch { stepsUsed = 0; }
  }
  let denials: DenialSummary | null = null;
  try { denials = summarizeToolDenials(db as never, taskId); } catch { denials = null; }
  let commandFailures: CommandFailureSummary | null = null;
  try { commandFailures = summarizeCommandFailures(db as never, taskId); } catch { commandFailures = null; }
  let toolRows: string[] = [];
  try {
    const rows = db.prepare("SELECT content FROM wa_task_conversations WHERE task_id = ? AND role = 'tool' ORDER BY rowid").all(taskId) as Array<{ content?: string | null }>;
    toolRows = rows.map((r) => String(r.content ?? '')).filter((s) => s.length > 0);
  } catch { toolRows = []; }
  return buildStepWaste({ stepsUsed, denials, commandFailures, toolRows });
}
