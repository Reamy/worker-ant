/**
 * zx_20261122_3 M4「回」（王阳明·知行合一 / 艾宾浩斯·遗忘曲线 / 孙武·知彼知己）:
 *   **远端教训回原项目**——跑完的活带回“坑/样板”与模型实绩，但**只产待批候选**，人批准才生效。
 *
 * 病根：跨机任务完成后只回传任务终态、产出清单与一句摘要；远端踩过的坑（验收未达、失败因）
 *   与“这单用了什么模型、花了多少 token/成本”留在对端，原项目下一次派活一无所知。
 *
 * 纪律：
 *   · **只产 pending**：回流知识永不自动进 active（与验收失败落卡同一把尺）；
 *   · **有界**：每次回传 ≤3 条、每条 ≤200 字，落卡再按单卡 ≤60 token 截断；
 *   · **幂等且不复活**：唯一键 `(project_id, kind, source, text)` + `INSERT OR IGNORE`——
 *     用户拒绝过的教训不会被下一次回传改成 pending；
 *   · **开关仍开才收**（项目 `knowledge_travel`）；关掉即“以后不再收”，已有候选不删。
 * 零 electron / 零网络 / 零 LLM：rr 拿内存库直跑真实现。
 */

import { randomUUID } from 'node:crypto';
import { clampCardText, type KnowledgeCardKind } from './knowledge-cards.js';
import { capacityRefusal, countKnowledgeCards, type CapacityDb } from './tier-capacity.js';
import { resolveLicenseTier } from './license.js';
import { MEM_LIVE_SQL } from './memory-lifecycle.js';
import { readDeliveredOutputs } from './task-outcome.js';
import { estimateTokensFromChars } from './token-estimate.js';
import { readProjectTravelEnabled } from './cross-node-knowledge.js';

/** 回传形态：只两类——坑与样板（与知识卡词表同源，不另立一类）。 */
export interface RemoteLesson {
  kind: Extract<KnowledgeCardKind, 'pitfall' | 'recipe'>;
  text: string;
}

export const REMOTE_LESSONS_MAX = 3;
export const REMOTE_LESSON_MAX_CHARS = 200;
/** 回流卡的来源前缀（后缀＝节点 id；同一节点重复回传靠唯一键幂等）。 */
export const CROSS_NODE_SOURCE_PREFIX = 'cross_node:';

type ReadDb = {
  prepare(sql: string): { all(...args: unknown[]): unknown; get(...args: unknown[]): unknown; run(...args: unknown[]): { changes: number } };
};

function oneLine(s: unknown): string {
  return String(s ?? '').replace(/\s+/g, ' ').trim();
}

function clampText(raw: unknown): string {
  const text = oneLine(raw);
  return text.length > REMOTE_LESSON_MAX_CHARS ? `${text.slice(0, REMOTE_LESSON_MAX_CHARS - 1)}…` : text;
}

/** 远端一侧：从**已发生的**任务账里取教训（失败因 / 验收未达 / 复盘 / 完成样板）。有界且确定性。 */
export function buildRemoteLessons(
  db: ReadDb,
  taskId: string,
  opts: { status: string; error?: string; pauseReason?: string },
): RemoteLesson[] {
  const out: RemoteLesson[] = [];
  const seen = new Set<string>();
  const push = (kind: RemoteLesson['kind'], raw: unknown): void => {
    const text = clampText(raw);
    if (text.length < 4) return;
    const key = `${kind}\u0000${text}`;
    if (seen.has(key)) return;
    seen.add(key);
    out.push({ kind, text });
  };

  let title = '';
  try {
    const row = db.prepare('SELECT title FROM wa_tasks WHERE id = ?').get(taskId) as { title?: unknown } | undefined;
    title = oneLine(row?.title);
  } catch { /* 读不到标题也能回传教训 */ }

  if (opts.status !== 'completed') {
    const reason = oneLine(opts.error) || oneLine(opts.pauseReason) || `任务以 ${opts.status} 收口`;
    push('pitfall', `任务「${title || '未命名'}」失败：${reason}`);
  }

  // 验收未达 / 复盘（同一任务上真实落过的记忆；只取 live）。
  try {
    const rows = db.prepare(
      `SELECT content, memory_type FROM wa_memories
        WHERE task_id = ? AND memory_type IN ('acceptance_failure','retrospective') AND ${MEM_LIVE_SQL}
        ORDER BY created_at DESC LIMIT 2`,
    ).all(taskId) as Array<{ content?: unknown; memory_type?: unknown }>;
    for (const r of rows) {
      const kind: RemoteLesson['kind'] = r.memory_type === 'acceptance_failure' ? 'pitfall' : 'recipe';
      push(kind, r.content);
    }
  } catch { /* 旧库缺记忆表 ⇒ 无此项 */ }

  // 完成样板：只取第一件产出（“做过什么、叫什么”，不复制内容）。
  if (opts.status === 'completed') {
    try {
      const first = readDeliveredOutputs(db as never, taskId)[0];
      if (first?.name) push('recipe', `样板：${first.name}（${first.type || '文件'}）`);
    } catch { /* 读不到产出 ⇒ 无此条 */ }
  }

  return out.slice(0, REMOTE_LESSONS_MAX);
}

/** 远端一侧：本单真实模型/token/成本（缺项不补 0；全缺 ⇒ null）。 */
export function readRemoteMetrics(
  db: ReadDb,
  taskId: string,
): { model?: string; totalTokens?: number; cost?: number } | null {
  type Row = { context_json?: unknown };
  let row: Row | undefined;
  try {
    row = db.prepare('SELECT context_json FROM wa_tasks WHERE id = ?').get(taskId) as Row | undefined;
  } catch { return null; }
  let ctx: Record<string, unknown> = {};
  try {
    const parsed: unknown = JSON.parse(String(row?.context_json ?? '{}'));
    ctx = parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : {};
  } catch { return null; }
  const num = (v: unknown): number | null => {
    if (v === null || v === undefined || v === '') return null;
    const n = typeof v === 'number' ? v : Number(v);
    return Number.isFinite(n) ? n : null;
  };
  const em = (ctx.execution_metrics ?? {}) as Record<string, unknown>;
  const ce = (ctx.cost_estimate ?? {}) as Record<string, unknown>;
  const model = typeof ctx.last_model === 'string' && ctx.last_model.trim() ? ctx.last_model.trim() : '';
  const totalTokens = num(em.totalTokens);
  const cost = num(ce.cost);
  const out: { model?: string; totalTokens?: number; cost?: number } = {};
  if (model) out.model = model;
  if (totalTokens !== null && totalTokens > 0) out.totalTokens = totalTokens;
  if (cost !== null && cost >= 0) out.cost = cost;
  return Object.keys(out).length > 0 ? out : null;
}

/** 发起端一侧：不信任回传——白名单/非空/单行/≤200 字/≤3 条/去重。 */
export function sanitizeRemoteLessons(raw: unknown): RemoteLesson[] {
  if (!Array.isArray(raw)) return [];
  const out: RemoteLesson[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const rec = item as Record<string, unknown>;
    const kind = rec.kind === 'pitfall' || rec.kind === 'recipe' ? rec.kind : '';
    if (!kind) continue;
    if (typeof rec.text !== 'string') continue;
    const text = clampText(rec.text);
    if (text.length < 4) continue;
    const key = `${kind}\u0000${text}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ kind, text });
    if (out.length >= REMOTE_LESSONS_MAX) break;
  }
  return out;
}

/**
 * 发起端收口时**写入原项目**的 pending 候选。返回新写入行数（0→1 正面计数可断言）。
 * 门闸：项目 `knowledge_travel` 仍开才收；关/读不到 ⇒ 0（不报错）。
 * 不复活：`INSERT OR IGNORE`——用户已拒绝/已采纳的同一行不被改回 pending。
 */
export function ingestRemoteLessons(
  db: ReadDb,
  input: { projectId: string; taskId: string; nodeId: string; lessons: readonly RemoteLesson[] },
): number {
  const projectId = String(input.projectId ?? '');
  const nodeId = String(input.nodeId ?? '').trim();
  if (!projectId || !nodeId || input.lessons.length === 0) return 0;
  if (!readProjectTravelEnabled(db, projectId).enabled) return 0;
  const source = `${CROSS_NODE_SOURCE_PREFIX}${nodeId}`;
  let written = 0;
  const ins = db.prepare(
    `INSERT OR IGNORE INTO wa_knowledge_cards (id, project_id, kind, text, source, confidence, tokens, status, updated_at)
     VALUES (?, ?, ?, ?, ?, 0.5, ?, 'pending', datetime('now'))`,
  );
  for (const lesson of input.lessons) {
    const clamped = clampCardText(lesson.text);
    if (!clamped.text) continue;
    try {
      const existing = db.prepare(
        'SELECT 1 AS hit FROM wa_knowledge_cards WHERE project_id = ? AND kind = ? AND source = ? AND text = ?',
      ).get(projectId, lesson.kind, source, clamped.text);
      if (!existing) {
        const verdict = capacityRefusal(
          resolveLicenseTier(db as never),
          'maxKnowledgeCardsPerProject',
          countKnowledgeCards(db as unknown as CapacityDb, projectId),
        );
        if (!verdict.ok) {
          console.warn(`[cross-node-lessons] ${verdict.note}`);
          continue;
        }
      }
      written += ins.run(randomUUID(), projectId, lesson.kind, clamped.text, source, estimateTokensFromChars(clamped.text.length)).changes;
    } catch { /* 单条写失败不拖累其余；也不拦远端收口 */ }
  }
  return written;
}
