/**
 * zx_20261110_2 B5「损」：**上下文压缩的运行段**——从 `agent-executor.ts` 抽出（R-75a 行数额度）。
 *
 * 抽出的判据是"它是不是编排"：这里做的是"取数 → 分段问模型 → 合并 → 落边界"这一整段，
 * 执行体只该留下一句调用。抽到独立模块还有一个如实的好处：**这一段的预算/中止/回退三分**
 * （`budget` / `aborted` / `error`）与纯逻辑（`context-compaction.ts` 的分段与规则摘要）分处两文件，
 * 谁改了哪一半都读得出来。
 *
 * 与 `agent-executor.ts` 的关系：单向依赖（本模块不 import 执行体），执行体 import 本模块的
 * `compactTaskConversations`。**真源只有一份**——`rr_zx_20261110_2_finalize` 直调本模块钉边界语义。
 */
import crypto from 'node:crypto';
import type Database from 'better-sqlite3';
import { createLogger } from './logger.js';
import { createSafeProvider } from './ai-provider.js';
import { sanitizeLoneSurrogates } from './tool-guards.js';
import { estimateTokensFromChars } from './token-estimate.js';
import { planSummaryChunks, buildRuleDigest, mergeCompactionSummaries, COMPACTION_BUDGET_MS, compactionBudgetMs } from './context-compaction.js';
// zx_20261204_1 S5「账」: 辅助 LLM 调用统一记入 ANS。
import { reportAuxLlmResult, auxUsageDetail, auxCostFromUsage, type AuxPricing, type BillingPostClient } from './aux-llm-usage.js';

const logger = createLogger('compaction');

/**
 * zx_20261201_2 B4：压缩摘要的**任务不变量**块。
 *
 * 病根：压缩提示只要求"保留目标/约束/待解决"，摘要可把"任务/目标文件不存在"说成事实
 * （真标本 `9af46f3f` 的 `history_summary`）。不变量块由引擎从 `task_goal`、验收标准、
 * doc 目标文件与状态**确定性生成**，并**始终追加**到 `history_summary`——不依赖模型是否照做。
 */
const TASK_INVARIANT_MARKER = '[任务不变量]';
const TASK_INVARIANT_MAX_CHARS = 2000;
const LATEST_ASK_ROUND_MAX_CHARS = 700;
const LATEST_DECISION_MAX_CHARS = 220;
const LATEST_DECISION_LIMIT = 5;

export function buildTaskInvariantBlock(input: {
  goal?: string | null;
  acceptance?: string | null;
  targetFile?: string | null;
  status?: string | null;
  /**
   * zx_20261202_6 S2-A：用户最新明确裁定（按时间升序；来自 `task.answer_recorded`）。
   * 原始题面/验收是**旧的不变量**；用户中途改的口径必须压过它——否则压缩摘要会把
   * “S0–S5 六段式”（用户 07:08 才确认）静默改回题面的“S1–S4”（真标本 `899a8e67`）。
   */
  latestDecisions?: string[] | null;
  /**
   * zx_20261217_1 B4（修 M-06）：最近一轮 `ask_user` 的**题干 + 选项原文 + 用户裁定**。
   * 病根（真标本 e50f27f6）：压缩只留「用户最新裁定：A + B + E」而把选项定义压丢，
   * 模型不知 A/B/E 各指什么（靠回头翻监控台账才补回语义）。选项语义必须随摘要保留。
   */
  latestAskRound?: string | null;
}): string {
  const lines: string[] = [];
  const goal = String(input.goal ?? '').trim();
  const acceptance = String(input.acceptance ?? '').trim();
  const targetFile = String(input.targetFile ?? '').trim();
  const status = String(input.status ?? '').trim();
  const decisions = (input.latestDecisions ?? [])
    .map((d) => String(d ?? '').trim())
    .filter(Boolean)
    .slice(-LATEST_DECISION_LIMIT);
  if (goal) lines.push(`目标：${goal}`);
  if (acceptance) lines.push(`验收：${acceptance}`);
  if (decisions.length > 0) {
    lines.push('用户最新裁定（优先于原始题面）：');
    for (const d of decisions) lines.push(`- ${d.slice(0, LATEST_DECISION_MAX_CHARS)}`);
  }
  const askRound = String(input.latestAskRound ?? '').trim();
  if (askRound) lines.push(askRound.slice(0, LATEST_ASK_ROUND_MAX_CHARS));
  if (targetFile) lines.push(`目标文件：${targetFile}`);
  if (status) lines.push(`当前状态：${status}`);
  if (lines.length === 0) return '';
  const body = lines.join('\n').slice(0, TASK_INVARIANT_MAX_CHARS);
  return `${TASK_INVARIANT_MARKER}\n${body}`;
}

/**
 * 从 `wa_event_log` 读本任务最近 N 条用户答复（`task.answer_recorded`），按时间升序返回
 * `[asked_at] value`。读不到/坏 JSON/空 value 一律跳过——不编。
 *
 * 为什么读事件而不是 `wa_task_conversations`：答复的权威原文在事件载荷 `payload.value`；
 * 对话行可能被压缩/遮蔽，事件账不受压缩边界影响。与 `exec-evidence.ts` 的 `collectPauseAnswerEvidence`
 * 同源（同一张表、同一事件类型），但本函数只取“最新裁定”，不配对问答。
 */
export function readLatestUserDecisions(db: Database.Database, taskId: string, limit = LATEST_DECISION_LIMIT): string[] {
  try {
    const rows = db.prepare(
      `SELECT payload, occurred_at FROM wa_event_log
        WHERE aggregate_id = ? AND event_type = 'task.answer_recorded'
          AND CASE WHEN json_valid(payload)
                   THEN TRIM(COALESCE(json_extract(payload, '$.value'), ''))
                   ELSE '' END <> ''
        ORDER BY occurred_at DESC LIMIT ?`,
    ).all(taskId, Math.max(1, limit)) as Array<{ payload?: string | null; occurred_at?: string | null }>;
    return rows.reverse().map((r) => {
      try {
        const p = JSON.parse(r.payload || '{}') as { value?: unknown; asked_at?: unknown };
        const value = String(p.value ?? '').trim();
        if (!value) return '';
        const at = String(p.asked_at ?? r.occurred_at ?? '').trim();
        return at ? `[${at}] ${value}` : value;
      } catch {
        return '';
      }
    }).filter(Boolean);
  } catch {
    return [];
  }
}

/**
 * zx_20261217_1 B4（修 M-06）：读最近一轮 `ask_user` 问答（题干 + 选项原文 + 用户裁定）。
 * 题面/选项取最近一条 `task.awaiting_input` 事件（payload 原样）；答复优先取最近 `task.answer_recorded.value`，
 * 空值（历史 IM 作答）时回落后一条 user 会话行（如 `[用户选择: A]`）。读不到如实返回空串，不编。
 */
export function readLatestAskRound(db: Database.Database, taskId: string): string {
  try {
    const qRow = db.prepare(
      "SELECT payload FROM wa_event_log WHERE aggregate_id = ? AND event_type = 'task.awaiting_input' AND json_valid(payload) ORDER BY id DESC LIMIT 1",
    ).get(taskId) as { payload?: string | null } | undefined;
    if (!qRow?.payload) return '';
    const qp = JSON.parse(qRow.payload) as { question?: unknown; options?: unknown; decision_type?: unknown };
    const question = String(qp.question ?? '').trim();
    const optionList = Array.isArray(qp.options) ? qp.options.map((x) => String(x ?? '').trim()).filter(Boolean) : [];
    if (!question && optionList.length === 0) return '';
    let answer = '';
    try {
      const aRow = db.prepare(
        "SELECT payload FROM wa_event_log WHERE aggregate_id = ? AND event_type = 'task.answer_recorded' AND json_valid(payload) ORDER BY id DESC LIMIT 1",
      ).get(taskId) as { payload?: string | null } | undefined;
      if (aRow?.payload) {
        const ap = JSON.parse(aRow.payload) as { value?: unknown };
        answer = String(ap.value ?? '').trim();
      }
    } catch { /* 答复事件读不到 → 回落后一条 user 会话行 */ }
    if (!answer) {
      try {
        const cRow = db.prepare(
          "SELECT content FROM wa_task_conversations WHERE task_id = ? AND role = 'user' ORDER BY rowid DESC LIMIT 1",
        ).get(taskId) as { content?: string | null } | undefined;
        answer = String(cRow?.content ?? '').trim();
      } catch { /* 无会话行 → 只保留题干/选项 */ }
    }
    const lines = ['最近一轮 ask_user 问答（题干+选项原文；解读用户裁定以此为准）：'];
    if (question) lines.push(`问：${question}`);
    if (optionList.length > 0) lines.push(`选项：${optionList.join(' / ')}`);
    if (answer) lines.push(`答：${answer}`);
    return lines.join('\n').slice(0, LATEST_ASK_ROUND_MAX_CHARS);
  } catch {
    return '';
  }
}

/** 追加不变量块；先剥掉旧块，保证多次压缩不重复。 */
export function appendTaskInvariant(summary: string, block: string): string {
  if (!block) return String(summary ?? '');
  const markerAt = String(summary ?? '').indexOf(`\n${TASK_INVARIANT_MARKER}`);
  const base = markerAt >= 0 ? String(summary).slice(0, markerAt) : String(summary ?? '');
  const trimmed = base.trimEnd();
  return trimmed ? `${trimmed}\n\n${block}` : block;
}

/** 从任务账读"不变量"四件套；读不到就空块（不编）。 */
export function readTaskInvariantBlock(db: Database.Database, taskId: string): string {
  try {
    const row = db.prepare('SELECT acceptance_criteria, status, context_json FROM wa_tasks WHERE id = ?').get(taskId) as
      { acceptance_criteria?: string | null; status?: string | null; context_json?: string | null } | undefined;
    if (!row) return '';
    let ctx: { task_goal?: { goal?: unknown } } = {};
    try { ctx = JSON.parse(row.context_json || '{}'); } catch { ctx = {}; }
    const goal = typeof ctx.task_goal?.goal === 'string' ? ctx.task_goal.goal : '';
    const doc = db.prepare("SELECT file_path FROM wa_deliverables WHERE task_id = ? AND type = 'doc' ORDER BY created_at DESC LIMIT 1").get(taskId) as { file_path?: string | null } | undefined;
    return buildTaskInvariantBlock({
      goal,
      acceptance: row.acceptance_criteria ?? '',
      targetFile: doc?.file_path ?? '',
      status: row.status ?? '',
      latestDecisions: readLatestUserDecisions(db, taskId),
      latestAskRound: readLatestAskRound(db, taskId),
    });
  } catch {
    return '';
  }
}

/** A5: 上下文压缩——用 LLM 将对话压缩为结构化摘要（maxRows 限制**单次**压缩输入规模）。
 *
 *  zx_20260911_4 M5-3（庄子·得鱼忘筌）: 此前 `slice(-maxRows)` 只摘**尾部** maxRows 条，
 *  而边界 compacted_up_to_rowid 落在整块最后一行 ⇒ 中间行被遮蔽却从未进入摘要（静默丢失）。
 *  改为按 maxRows 分段、逐段摘要后合并（`planSummaryChunks`）——"被遮蔽 ⟺ 进入摘要输入"成立；
 *  任一段未产出摘要即整体失败（fail-closed，返回 ''），边界不推进——宁可本轮不压缩，也不静默丢历史。
 *  规则回退分支同样如实（`buildRuleDigest` 逐条覆盖全部行，不再虚报省略行数）。 */
export interface CompactionUsage {
  input: number;
  output: number;
  cacheReadTokens: number | null;
  /** 按传入 pricing 折算的 CNY 成本（无价/无 usage ⇒ null）。 */
  estimated?: boolean;
}

export async function compressConversations(
  apiKey: string, baseUrl: string, modelName: string,
  conversations: Array<{ role: string; content: string }>,
  maxRows: number = 40,
  // zx_20261110_2 B5「损」: 总预算截止时刻 + 本 run 的中止信号（用户按暂停即中止压缩）。
  // zx_20261204_1 S5「账」: client 可选——有则把每段压缩的真实 token 记入 ANS（不把辅助调用留成暗账）。
  // zx_20261220_3 S1: pricing 可选——有则 ANS 账折算真实成本；返回累计 usage 供任务 side 账并入。
  opts?: { deadlineAt?: number; signal?: AbortSignal; budgetMs?: number; invariantText?: string; client?: BillingPostClient; pricing?: AuxPricing | null },
): Promise<{ ok: boolean; summary: string; degraded?: 'budget' | 'aborted' | 'error'; usage?: CompactionUsage; costCny?: number | null }> {
  const acc = { input: 0, output: 0, cacheReadTokens: null as number | null, costCny: 0 as number, priced: 0 };
  const usageOf = (): { usage: CompactionUsage; costCny: number | null } => ({
    usage: {
      input: acc.input,
      output: acc.output,
      cacheReadTokens: acc.cacheReadTokens,
      ...(opts?.pricing && acc.priced === 0 && acc.input + acc.output > 0 ? { estimated: true } : {}),
    },
    costCny: opts?.pricing && acc.priced > 0 ? Math.round(acc.costCny * 1_000_000) / 1_000_000 : null,
  });
  try {
    const { generateText } = await import('ai');
    const provider = createSafeProvider({ apiKey, baseURL: baseUrl });

    const parts: string[] = [];
    for (const chunk of planSummaryChunks(conversations, maxRows)) {
      // 总预算/中止**在每段起问前**判一次：已到点或已中止 ⇒ 不再起问，如实回因由（调用方据此不推进边界）。
      if (opts?.signal?.aborted) return { ok: false, summary: '', degraded: 'aborted', ...usageOf() };
      const leftMs = opts?.deadlineAt != null ? opts.deadlineAt - Date.now() : 30_000;
      if (leftMs <= 0) return { ok: false, summary: '', degraded: 'budget', ...usageOf() };
      // zx_20260911_3 M3-5: 落单半代理会让 JSON.stringify 产出非法转义 ⇒ 请求体 400（E13）。
      // 仅在**发送前**净化，落库原文不动。
      const convText = sanitizeLoneSurrogates(chunk.map(c => `[${c.role}] ${(c.content || '').slice(0, 500)}`).join('\n'));

      const compactPrompt = `你是一个上下文压缩助手。请将以下任务对话压缩为结构化摘要。

要求：
1. 保留关键推理理由、决策依据、放弃的方案及原因
2. 结构化事实——目标、已完成操作、关键发现、约束条件、待解决问题
3. 摘要总长度不超过500字
4. 直接输出摘要，不要其他内容

${opts?.invariantText ? `以下为任务不变量（原始目标/验收）与用户最新裁定。若两者冲突，以**用户最新裁定**为准；若仍有冲突，保留两者并明确标注，不得静默取旧值。不确定就原样抄，不得说成"没有任务/目标文件"：\n${opts.invariantText}\n` : ''}
对话记录：
${convText}

请输出压缩结果：`;

      const result = await generateText({
        model: provider.chat(modelName),
        messages: [{ role: 'user', content: compactPrompt }],
        maxTokens: 2000,
        temperature: 0.3,
        // zx_20261110_2 B5：本段等待 = min(既有 30s 单段上限, 总预算剩余)；有中止信号则合并
        //   （`AbortSignal.any` 任一触发即断）——用户暂停能真的吹停压缩，变量名如实写"剩余"。
        abortSignal: opts?.signal
          ? AbortSignal.any([opts.signal, AbortSignal.timeout(Math.min(30_000, leftMs))])
          : AbortSignal.timeout(Math.min(30_000, leftMs)),
      });
      const detail = auxUsageDetail(result.usage);
      acc.input += detail.tokensIn;
      acc.output += detail.tokensOut;
      if (detail.cacheReadTokens !== null) acc.cacheReadTokens = (acc.cacheReadTokens ?? 0) + detail.cacheReadTokens;
      const chunkCost = auxCostFromUsage(result.usage, opts?.pricing, modelName);
      if (chunkCost !== null) { acc.costCny += chunkCost; acc.priced += 1; }
      reportAuxLlmResult(opts?.client, modelName, result, undefined, opts?.pricing);
      const part = (result.text || '').trim();
      if (part.length < 20) return { ok: false, summary: '', ...usageOf() };
      parts.push(part);
    }
    const summary = parts.join('\n').trim();
    if (!summary) return { ok: false, summary: '', ...usageOf() };
    logger.info({ convCount: conversations.length, chunks: parts.length, summaryLen: summary.length }, '上下文压缩完成');
    return { ok: true, summary, ...usageOf() };
  } catch (err) {
    // 因由三分：用户中止 > 总预算用尽 > 其它（其它沿用旧的规则摘要回退，调用方照旧持久化边界）。
    if (opts?.signal?.aborted) {
      logger.info({ convCount: conversations.length }, '上下文压缩因任务中止而放弃（本轮不推进压缩边界）');
      return { ok: false, summary: '', degraded: 'aborted', ...usageOf() };
    }
    if (opts?.deadlineAt != null && Date.now() >= opts.deadlineAt) {
      logger.warn({ convCount: conversations.length, budgetMs: opts?.budgetMs ?? COMPACTION_BUDGET_MS }, '上下文压缩超出总预算，本轮不推进压缩边界');
      return { ok: false, summary: '', degraded: 'budget', ...usageOf() };
    }
    logger.warn({ err }, '上下文压缩失败，回退到规则压缩');
    return { ok: false, summary: buildRuleDigest(conversations), degraded: 'error', ...usageOf() };
  }
}

// ====== Phase 1.2: 会话派生上下文（模型可见即落库） ======

/** 读取任务可见对话行（rowid 有序），压缩边界之前的旧历史被遮蔽、以摘要替代。 */
function deriveConversationRows(db: Database.Database, taskId: string): {
  summary: string;
  rows: Array<{ rid: number; role: string; content: string }>;
} {
  const taskCtx = (() => { try { return JSON.parse((db.prepare('SELECT context_json FROM wa_tasks WHERE id = ?').get(taskId) as { context_json: string })?.context_json || '{}'); } catch { return {}; } })();
  const compactedUpTo = (taskCtx.compacted_up_to_rowid as number) || 0;
  const summary = (taskCtx.history_summary as string) || '';
  const rows = (db.prepare(
    'SELECT rowid AS rid, role, content FROM wa_task_conversations WHERE task_id = ? AND rowid > ? ORDER BY rowid ASC',
  ).all(taskId, compactedUpTo) as Array<{ rid: number; role: string; content: string }>)
    // zx_20261113_2 M12：`[压缩]` 行是 UI/审计留痕；摘要已由 `history_summary` 单独注入，
    //   再把它当普通会话行喂回模型＝同一段摘要按 resume 次数重复。此处置行仍留档，只是不进上下文。
    .filter((r) => !(r.role === 'system' && (r.content || '').startsWith('[压缩]')));
  return { summary, rows };
}

/** 估算上下文 token 数（按 4 字符/token 粗略估算，与系统提示预算一致）。 */
function estimateContextTokens(rows: Array<{ content?: string }>): number {
  return rows.reduce((s, c) => s + estimateTokensFromChars((c.content || '').length), 0);
}

/** Phase 1.1: 上下文压缩——双阈值触发，保留最近30%尾部，摘要+边界持久化（resume 不再重压）。
 *  zx_20261110_2 B5：本函数**导出**只为受控复跑直调本尊（`rr_zx_20261110_2_finalize` 钉"预算用尽 ⇒
 *  回退规则摘要且**不推进边界**"）——生产调用点仍是 `executeTask` 内那一处，导出不改变接线。 */
export async function compactTaskConversations(
  db: Database.Database, taskId: string,
  apiKey: string, baseUrl: string, modelName: string,
  contextWindow: number,
  // zx_20261110_2 B5「损」: 总预算 + 本 run 的中止信号——压缩不再是无界关键路径。
  // zx_20261204_1 S5「账」: client 透传给底层压缩，逐段记真实 token。
  opts?: { signal?: AbortSignal; budgetMs?: number; client?: BillingPostClient; pricing?: AuxPricing | null },
): Promise<{ summary: string; recentConversations: Array<{ role: string; content: string }>; degraded?: 'budget' | 'aborted'; usage?: CompactionUsage; costCny?: number | null }> {
  const { summary: existingSummary, rows } = deriveConversationRows(db, taskId);
  const invariantText = readTaskInvariantBlock(db, taskId);
  const cw = Number(contextWindow) > 0 ? Number(contextWindow) : 128_000;
  const estimatedTokens = estimateContextTokens(rows);

  // 触发判断：软阈值60% + 硬阈值85% + 轮数>40 + 递减收益检测
  let shouldCompact = rows.length > 40 || estimatedTokens > cw * 0.6;
  if (!shouldCompact) {
    const recentAssist = rows.filter(c => c.role === 'assistant').slice(-5);
    if (recentAssist.length >= 3 && Math.max(...recentAssist.map(c => c.content.length)) < 500) shouldCompact = true;
  }
  if (!shouldCompact || rows.length <= 15) {
    return { summary: existingSummary, recentConversations: rows.map(r => ({ role: r.role, content: r.content })) };
  }

  // 尾部保留：软阈值60%保留30%；硬阈值85%更激进保留10%（最少5条）
  const isHard = estimatedTokens > cw * 0.85;
  const tailCount = Math.max(5, Math.ceil(rows.length * (isHard ? 0.1 : 0.3)));
  // tool 调用/结果成对：边界不得落在 tool 结果行上（否则拆开 [工具调用] 与其结果）
  let boundary = rows.length - tailCount;
  while (boundary > 0 && rows[boundary]?.role === 'tool') boundary--;
  const older = rows.slice(0, boundary);
  // zx_20261110_2 B5：总预算从**进入压缩这一刻**起算（跨 chunk 累计），不按段重计。
  // zx_20261116_3 M6：预算随会话量缩放（224 条 ⇒ 45s），不再固定 25s。
  const budgetMs = opts?.budgetMs ?? compactionBudgetMs(rows.length);
  const comp = await compressConversations(apiKey, baseUrl, modelName, older, 40, {
    deadlineAt: Date.now() + budgetMs,
    signal: opts?.signal,
    budgetMs,
    invariantText,
    client: opts?.client,
    pricing: opts?.pricing,
  });
  // 预算用尽 / 用户中止 ⇒ **回退规则摘要但绝不推进边界**：本轮模型看的是这份临时摘要，
  //   下一轮仍会从同一 boundary 重试压缩（"压了一半就当作压完"会把没进摘要的行永久遮蔽）。
  if (!comp.ok && (comp.degraded === 'budget' || comp.degraded === 'aborted')) {
    const rule = buildRuleDigest(older);
    const transient = [existingSummary.trim(), rule ? `[规则摘要]${rule}` : ''].filter(Boolean).join('\n');
    return {
      summary: appendTaskInvariant(transient || existingSummary, invariantText),
      recentConversations: rows.slice(boundary).map(r => ({ role: r.role, content: r.content })),
      degraded: comp.degraded,
      ...(comp.usage ? { usage: comp.usage, costCny: comp.costCny ?? null } : {}),
    };
  }
  const newSummary = comp.summary;
  if (!newSummary) {
    return { summary: existingSummary, recentConversations: rows.map(r => ({ role: r.role, content: r.content })), ...(comp.usage ? { usage: comp.usage, costCny: comp.costCny ?? null } : {}) };
  }

  // 持久化：边界（最后被遮蔽行 rowid）+ 摘要（context_json）+ [压缩] 会话行（UI/审计可见）
  const lastShadowedRid = older[older.length - 1]!.rid;
  const taskCtx = (() => { try { return JSON.parse((db.prepare('SELECT context_json FROM wa_tasks WHERE id = ?').get(taskId) as { context_json: string })?.context_json || '{}'); } catch { return {}; } })();
  // 省察克治/反者道之动 (zx_20260906_1 2a): 多次 resume 再压缩不再"覆盖旧摘要"——旧摘要(早期意图/关键决策)与本次新摘要**拼接**，
  // 避免多次 resume 后最早期意图逐轮塌缩丢失；超长时截旧保新并标注（早期首段仍优先保留）。
  // zx_20261113_2 M12：重复摘要不再线性拼接；超长仍按既有口径截旧保新。
  const mergedRaw = mergeCompactionSummaries(existingSummary, newSummary);
  const mergedBase = mergedRaw.length > 12_000
    ? `${(existingSummary || '').trim().slice(0, 4000)}\n…[早期记忆保留至此]…\n[续]${(newSummary || '').trim().slice(0, 7800)}`
    : mergedRaw;
  const mergedSummary = appendTaskInvariant(mergedBase, invariantText);
  taskCtx.history_summary = mergedSummary;
  taskCtx.compacted_up_to_rowid = lastShadowedRid;
  db.prepare('UPDATE wa_tasks SET context_json = ? WHERE id = ?').run(JSON.stringify(taskCtx), taskId);
  db.prepare("INSERT INTO wa_task_conversations (id, task_id, role, content, token_count, created_at) VALUES (?, ?, 'system', ?, 0, datetime('now'))")
    .run(crypto.randomUUID(), taskId, `[压缩] ${mergedSummary}`);
  logger.info({ taskId: taskId.slice(0, 8), shadowed: older.length, kept: rows.length - boundary, summaryLen: mergedSummary.length, merged: !!existingSummary?.trim() }, '上下文压缩完成并持久化');

  return { summary: mergedSummary, recentConversations: rows.slice(boundary).map(r => ({ role: r.role, content: r.content })), ...(comp.usage ? { usage: comp.usage, costCny: comp.costCny ?? null } : {}) };
}
