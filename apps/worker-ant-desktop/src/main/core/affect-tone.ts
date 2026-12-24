/**
 * zx_20261223_1 S2「用户情绪 → 回执语气（情商）」——**项目级反馈情绪 → 回执开场一句**的唯一判据真源。
 *
 * 病根（实读）：
 *   ① `core/task-notice.ts` 的语气档（`level`）只由 DB 状态派生——用户上一轮的反馈
 *      （认可 / 打回）**从不影响下一次回执的语气**；`core/` 全量搜「情商|empathy」0 命中。
 *   ② `core/feedback-ingest.ts` 已把每条反馈落成 `feedback.ingested` 事件（payload 带
 *      `kind` / `at` / `projectId` / `taskId`），但下游只双喂技能统计与自演进提案，
 *      **没有一路喂回 `task-notice`**。
 *
 * 治法（艾宾浩斯《记忆》：情绪信号会遗忘——给一个 TTL，过期即回中性）：
 *   - `affectOfFeedback({ kind, at }, nowMs, ttlMs)`：最近一条反馈 `kind` 为 praise/rework
 *     且距今 ≤ 7 天 ⇒ 对应情绪档；否则 `neutral`（缺/坏/过期/未知 kind 一律中性）。
 *   - `AFFECT_LEAD` / `affectLeadOf(affect)`：三档开场一句（neutral ⇒ `null`），
 *     **不含任何状态词**——状态词仍只由 `task-notice.ts` 现查 DB 得出（不谎报）。
 *   - `latestFeedbackAffect(db, { projectId, nowMs })`：**只读** `wa_event_log` 里**同一项目**
 *     最近一条 `feedback.ingested`（payload.`projectId` 相等；时刻取 `payload.at ?? occurred_at`）。
 *
 * 作用域明确为**项目级**：feedback 通常在任务完成后才给，按 taskId 找「该任务的下一次通知」
 * 恒无命中；跨项目 feedback 不得影响本任务（payload.projectId 不等即跳过）。
 *
 * 纪律（设计红线）：
 *   - 零 electron / 零网络 / 零 LLM / 零写库：只读 `wa_event_log` 一张既有表；
 *     rr 拿内存库可直跑真实现；
 *   - **不另抄词表**：praise / rework 的词面唯一真源在 `feedback-ingest.ts`
 *     （`FEEDBACK_PRAISE_WORDS` / `FEEDBACK_REWORK_WORDS`）；本模块只读 import，不复制字面量；
 *   - 取不到 / 缺表 / 坏 JSON / 异常 ⇒ 一律 `neutral`（少说胜过编一句，且保证默认输出逐字不变）；
 *   - 不取墙钟：`nowMs` 由调用方传入（rr 不依赖真实时间）。
 */

import {
  FEEDBACK_EVENT_TYPE,
  FEEDBACK_PRAISE_WORDS,
  FEEDBACK_REWORK_WORDS,
} from './feedback-ingest.js';

/** 情绪档：认可 / 打回 / 中性（无信号）。 */
export type Affect = 'praise' | 'rework' | 'neutral';

/** 情绪信号的有效期：**7 天**（艾宾浩斯——情绪信号会遗忘；过期即回中性）。 */
export const AFFECT_TTL_MS = 7 * 24 * 3600_000;

/**
 * 三档「开场一句」——`neutral` 为空串（`affectLeadOf(neutral)` ⇒ `null`，通知一个字不碰）。
 *
 * ⚠ 措辞**不含任何状态词**（已完成 / 失败 / 已暂停 / 执行中 / 待执行 / 准备中 / 已归档 / 偏离目标）：
 *   状态词只能由 `task-notice.ts` 现查 DB 得出（同一把尺），情绪只影响开场语气、不改结论。
 */
export const AFFECT_LEAD: Record<Affect, string> = {
  praise: '上一条你给了认可，这回我照你顺手的方式说：',
  rework: '上一轮你打回过，这次我先挑要紧的说：',
  neutral: '',
};

/**
 * 情绪档 ↔ 反馈词面：**只读引用** `feedback-ingest.ts` 的两份词表（G6：别抄第二份）。
 * 本模块不出现任何词面字面量；绑定只为让静态/动态断言能证「同源同一份」。
 */
export const AFFECT_FEEDBACK_WORDS: Record<Exclude<Affect, 'neutral'>, readonly string[]> = {
  praise: FEEDBACK_PRAISE_WORDS,
  rework: FEEDBACK_REWORK_WORDS,
};

/**
 * 情绪档 → 开场一句；`neutral`（或未登记的档）⇒ `null`（调用方据此**一个字都不碰**正文）。
 */
export function affectLeadOf(affect: Affect): string | null {
  if (affect !== 'praise' && affect !== 'rework') return null;
  const lead = AFFECT_LEAD[affect];
  return typeof lead === 'string' && lead ? lead : null;
}

/**
 * 一条反馈 → 情绪档（**纯函数**：不碰 DB、不读墙钟）。
 *
 * 判据：
 *   - `kind` 必须是 `'praise'` 或 `'rework'`（其余字符串/缺失 ⇒ `neutral`，不猜）；
 *   - `at` 必须可解析为时刻，且 `0 ≤ nowMs - at ≤ ttlMs`（过期 / 未来时刻 ⇒ `neutral`）；
 *   - `ttlMs` 缺省 `AFFECT_TTL_MS`（7 天）。
 */
export function affectOfFeedback(
  input: { kind?: string; at?: string },
  nowMs: number,
  ttlMs: number = AFFECT_TTL_MS,
): Affect {
  const kind = String(input?.kind ?? '');
  if (kind !== 'praise' && kind !== 'rework') return 'neutral';
  const atMs = Date.parse(String(input?.at ?? ''));
  if (!Number.isFinite(atMs) || !Number.isFinite(nowMs) || !Number.isFinite(ttlMs)) return 'neutral';
  const age = nowMs - atMs;
  if (age < 0 || age > ttlMs) return 'neutral';
  return kind;
}

/**
 * 只读 `wa_event_log` 所需的最小库接口（`task-notice.TaskNoticeDb` 天然同形，可直接传入）。
 */
export interface AffectReadDb {
  prepare(sql: string): {
    all(...args: unknown[]): unknown[];
  };
}

/**
 * **项目级**最近一条反馈 → 情绪档（只读；异常一律 `neutral`，不抛）。
 *
 * 取数：`wa_event_log` 里 `event_type = 'feedback.ingested'` 的行，只看 payload.`projectId`
 * 与入参**相等**者（跨项目反馈不得影响本任务）；时刻按 `payload.at ?? occurred_at` 取最近一条，
 * 再交给同文件的 `affectOfFeedback` 判 TTL（**同一把尺**）。
 *
 * 边界：`projectId` 为空 / 无记录 / 无 `wa_event_log` 表 / 缺列 / 坏 JSON / 任何异常 ⇒ `neutral`。
 */
export function latestFeedbackAffect(
  db: AffectReadDb,
  opts: { projectId?: string | null; nowMs: number; ttlMs?: number },
): Affect {
  const projectId = String(opts?.projectId ?? '').trim();
  if (!projectId) return 'neutral';
  const nowMs = Number(opts?.nowMs);
  if (!Number.isFinite(nowMs)) return 'neutral';
  try {
    const rows = db
      .prepare('SELECT payload, occurred_at FROM wa_event_log WHERE event_type = ?')
      .all(FEEDBACK_EVENT_TYPE) as Array<{ payload?: unknown; occurred_at?: unknown }>;
    let best: { atMs: number; kind: string; at: string } | null = null;
    for (const row of rows) {
      let p: Record<string, unknown> | null = null;
      try {
        const parsed = JSON.parse(String(row?.payload ?? '{}')) as unknown;
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) p = parsed as Record<string, unknown>;
      } catch {
        continue; // 坏 JSON：跳过这一笔（不阻断、不猜）
      }
      if (!p) continue;
      // 项目级作用域：payload.projectId 不等即跳过（空串/未写的行也不进任何项目）。
      if (String(p.projectId ?? '') !== projectId) continue;
      // 时刻：payload.at 优先，缺/坏则退 occurred_at；两者都不可解析 ⇒ 跳过这一笔。
      let atRaw = '';
      let atMs = Number.NaN;
      for (const cand of [typeof p.at === 'string' ? p.at : '', String(row?.occurred_at ?? '')]) {
        if (!cand) continue;
        const t = Date.parse(cand);
        if (Number.isFinite(t)) { atRaw = cand; atMs = t; break; }
      }
      if (!Number.isFinite(atMs)) continue;
      // 取最近一条（同一时刻先到者胜，结果确定）。
      if (!best || atMs > best.atMs) best = { atMs, kind: String(p.kind ?? ''), at: atRaw };
    }
    if (!best) return 'neutral';
    return affectOfFeedback({ kind: best.kind, at: best.at }, nowMs, opts.ttlMs ?? AFFECT_TTL_MS);
  } catch {
    return 'neutral'; // 缺表 / 缺列 / 查询失败 ⇒ 中性（不抛、不改既有输出）
  }
}
