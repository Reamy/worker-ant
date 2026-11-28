/**
 * zx_20261122_3 M5「账·见」（管子·度量衡 / 维特根斯坦·意义即使用）:
 *   **项目知识旅行账**——带出去几张、回来几条、采纳没有、涉及几个节点，一屏可核对。
 *
 * 只读、不新增表：
 *   · 带出：`wa_context_injections.source='dispatch_knowledge'`（出站时逐卡记，唯一键幂等）
 *     经 `wa_tasks.project_id` 归属到本项目；结局取任务终态（完成/失败）。
 *   · 回流：`wa_knowledge_cards.source LIKE 'cross_node:%'`（发起端收口时落 pending 候选）。
 *   · 门闸：项目开关 + Team 能力，同引 `cross-node-knowledge.ts` 一处判据。
 *
 * 纪律：**读不到 ≠ 0**——两个块各自带 `ok/reason`，界面据此说“读不到”，不冒充“没有”。
 * 零 electron / 零网络 / 零 LLM：rr 拿内存库直跑真实现。
 */

import type { LicenseSettingDb, ResolveLicenseOpts } from './license.js';
import { KNOWLEDGE_CARD_KIND_LABEL } from './knowledge-cards.js';
import { CROSS_NODE_SOURCE_PREFIX } from './cross-node-lessons.js';
import { resolveKnowledgeTravel, type KnowledgeTravelGate } from './cross-node-knowledge.js';

type ReadDb = {
  prepare(sql: string): { all(...args: unknown[]): unknown; get(...args: unknown[]): unknown };
};

export interface TravelCardRow {
  refId: string;
  kind: string;
  kindLabel: string;
  text: string;
  injected: number;
  completed: number;
  failed: number;
}

export interface TravelReturnedRow {
  id: string;
  kind: string;
  kindLabel: string;
  text: string;
  status: string;
  nodeId: string;
  createdAt: string;
}

export interface KnowledgeTravelView {
  projectId: string;
  toggle: Pick<KnowledgeTravelGate, 'teamUnlocked' | 'teamReason' | 'projectEnabled' | 'projectReadable' | 'carryable' | 'reason'>;
  carried:
    | { ok: true; total: number; tasks: number; completed: number; failed: number; cards: TravelCardRow[] }
    | { ok: false; reason: string };
  returned:
    | { ok: true; pending: number; active: number; other: number; nodes: number; recent: TravelReturnedRow[] }
    | { ok: false; reason: string };
}

const KIND_LABEL = (kind: string): string =>
  (KNOWLEDGE_CARD_KIND_LABEL as Record<string, string>)[kind] ?? kind;

function readCarried(db: ReadDb, projectId: string): KnowledgeTravelView['carried'] {
  try {
    const rows = db.prepare(
      `SELECT ci.ref_id AS ref_id,
              COUNT(*) AS injected,
              SUM(CASE WHEN t.status = 'completed' THEN 1 ELSE 0 END) AS completed,
              SUM(CASE WHEN t.status = 'failed' THEN 1 ELSE 0 END) AS failed
         FROM wa_context_injections ci
         JOIN wa_tasks t ON t.id = ci.task_id
        WHERE ci.source = 'dispatch_knowledge' AND t.project_id = ?
        GROUP BY ci.ref_id
        ORDER BY injected DESC, ci.ref_id ASC`,
    ).all(projectId) as Array<{ ref_id?: unknown; injected?: unknown; completed?: unknown; failed?: unknown }>;
    const cards: TravelCardRow[] = [];
    let total = 0;
    let completed = 0;
    let failed = 0;
    for (const r of rows) {
      const refId = String(r.ref_id ?? '');
      const injected = Number(r.injected) || 0;
      total += injected;
      completed += Number(r.completed) || 0;
      failed += Number(r.failed) || 0;
      let kind = '';
      let text = '';
      try {
        const c = db.prepare('SELECT kind, text FROM wa_knowledge_cards WHERE id = ?').get(refId) as
          | { kind?: unknown; text?: unknown }
          | undefined;
        kind = String(c?.kind ?? '');
        text = String(c?.text ?? '');
      } catch { /* 卡已删/旧库：保留 id 与计数，不编文本 */ }
      cards.push({ refId, kind, kindLabel: KIND_LABEL(kind), text, injected, completed, failed });
    }
    const tasksRow = db.prepare(
      `SELECT COUNT(DISTINCT ci.task_id) AS n
         FROM wa_context_injections ci JOIN wa_tasks t ON t.id = ci.task_id
        WHERE ci.source = 'dispatch_knowledge' AND t.project_id = ?`,
    ).get(projectId) as { n?: unknown } | undefined;
    return { ok: true, total, tasks: Number(tasksRow?.n) || 0, completed, failed, cards: cards.slice(0, 10) };
  } catch (e) {
    return { ok: false, reason: (e as Error)?.message || 'read-failed' };
  }
}

function readReturned(db: ReadDb, projectId: string): KnowledgeTravelView['returned'] {
  try {
    const recentRows = db.prepare(
      `SELECT id, kind, text, source, status, created_at
         FROM wa_knowledge_cards
        WHERE project_id = ? AND source LIKE ?
        ORDER BY rowid DESC LIMIT 5`,
    ).all(projectId, `${CROSS_NODE_SOURCE_PREFIX}%`) as Array<{
      id?: unknown; kind?: unknown; text?: unknown; source?: unknown; status?: unknown; created_at?: unknown;
    }>;
    const counts = db.prepare(
      `SELECT status, COUNT(*) AS n FROM wa_knowledge_cards
        WHERE project_id = ? AND source LIKE ? GROUP BY status`,
    ).all(projectId, `${CROSS_NODE_SOURCE_PREFIX}%`) as Array<{ status?: unknown; n?: unknown }>;
    let pending = 0;
    let active = 0;
    let other = 0;
    for (const c of counts) {
      const n = Number(c.n) || 0;
      const s = String(c.status ?? '');
      if (s === 'pending') pending += n;
      else if (s === 'active') active += n;
      else other += n;
    }
    const nodes = new Set<string>();
    const recent: TravelReturnedRow[] = recentRows.map((r) => {
      const source = String(r.source ?? '');
      const nodeId = source.startsWith(CROSS_NODE_SOURCE_PREFIX) ? source.slice(CROSS_NODE_SOURCE_PREFIX.length) : '';
      if (nodeId) nodes.add(nodeId);
      const kind = String(r.kind ?? '');
      return {
        id: String(r.id ?? ''),
        kind,
        kindLabel: KIND_LABEL(kind),
        text: String(r.text ?? ''),
        status: String(r.status ?? ''),
        nodeId,
        createdAt: String(r.created_at ?? ''),
      };
    });
    return { ok: true, pending, active, other, nodes: nodes.size, recent };
  } catch (e) {
    return { ok: false, reason: (e as Error)?.message || 'read-failed' };
  }
}

/** 读某项目的知识旅行账（只读）。两块各自可失败——读不到如实报因，不冒充 0。 */
export function describeKnowledgeTravel(
  db: LicenseSettingDb & ReadDb,
  projectId: string,
  opts: ResolveLicenseOpts = {},
): KnowledgeTravelView {
  const pid = String(projectId ?? '');
  const gate = resolveKnowledgeTravel(db, pid, opts);
  return {
    projectId: pid,
    toggle: {
      teamUnlocked: gate.teamUnlocked,
      teamReason: gate.teamReason,
      projectEnabled: gate.projectEnabled,
      projectReadable: gate.projectReadable,
      carryable: gate.carryable,
      reason: gate.reason,
    },
    carried: pid ? readCarried(db, pid) : { ok: false, reason: 'no-project' },
    returned: pid ? readReturned(db, pid) : { ok: false, reason: 'no-project' },
  };
}
