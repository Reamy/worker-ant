/**
 * S8 · 项目知识体与训练闸门（方案 `plans/improve/zx_20261202_1.md` §4.6）
 *
 * 方案原句：「**结论**：现在谈"训练一个项目小模型"为时过早，缺的不是算法，是**语料与评测**。
 *   本轮只做三件（并入 S8，不单独立项）：
 *     ① 知识体：画像 + 蒸馏卡 + 水印增量，三件在真库可查（复用既有）；
 *     ② 评测集：每个活跃项目抽 20 条"问—答—据"作回归集（人工确认过）；
 *     ③ 立项闸门：仅当某项目评测集 ≥ 200 条、蒸馏卡被复用 ≥ 30 次，才允许讨论"是否值得训练/蒸馏权重"
 *        ——**由你拍板，本方案不预设结论**。」
 *
 * 本文件只做三件事（**只读 + 纯函数**，零 LLM、零网络、零 electron）：
 *   ① `auditKnowledgeBody`：三件逐件 `COUNT(*)`，读不到如实 `available:false`（**不补 0**）；
 *   ② `sampleEvaluationSet`：评测集抽样规则（每项目 20 条 / 窗口 90 天 / 每任务 1 条 / 证据锚点 = 任务）；
 *   ③ `judgeTrainingGate`：≥200 条且 ≥30 次复用才 `allowed`，否则给原因码。
 *
 * 不做什么（方案 §8.2 第 1 条）：**不训练、不蒸馏权重**——本文件没有任何训练入口，
 *   rr K8 用源码断言钉住这一点（"只建闸门，不烧钱"）。
 */

/** 只读库窄面（rr 传内存库即可跑真实现）。 */
export interface GateDb {
  prepare(sql: string): {
    all(...args: unknown[]): unknown[];
    get(...args: unknown[]): unknown;
  };
}

/** 知识体三件（方案 §4.6 第 1 条逐字三件）。 */
export const KNOWLEDGE_BODY_PIECES = ['profile', 'distilled_card', 'watermark'] as const;
export type KnowledgePieceKey = (typeof KNOWLEDGE_BODY_PIECES)[number];

/** 三件的真源表（**不新建表**：都指向既有实现用过的表）。 */
const PIECE_TABLE: Record<KnowledgePieceKey, string> = {
  profile: 'wa_project_profiles',
  distilled_card: 'wa_knowledge_cards',
  watermark: 'wa_knowledge_watermarks',
};

const PIECE_LABEL: Record<KnowledgePieceKey, string> = {
  profile: '项目画像',
  distilled_card: '蒸馏卡',
  watermark: '增量水印',
};

/** 时间列：各表各自的"最近时刻"列（不同表列名不同，逐件写明，不猜）。 */
const PIECE_TIME_COLUMN: Record<KnowledgePieceKey, string> = {
  profile: 'generated_at',
  distilled_card: 'updated_at',
  watermark: 'last_run_at',
};

export interface KnowledgePieceAudit {
  key: KnowledgePieceKey;
  label: string;
  table: string;
  /** 存量为 0 ≠ 读不到；`available:false` 时本字段无意义（读 `reason`） */
  count: number;
  /** 该件最新一行的时刻（DB 原样；空串 = 无行） */
  latestAt: string;
  available: boolean;
  /** 读不到的原因（缺表 / 查询失败）——**不把"没读到"说成"没有"** */
  reason?: string;
}

export interface KnowledgeBodyAudit {
  projectId: string;
  pieces: KnowledgePieceAudit[];
  /** 三件是否都读得到且都 ≥1（方案验收③「可查率 100%」的判据） */
  allPresent: boolean;
  /** 缺的是哪几件（空数组 = 三件齐） */
  missing: KnowledgePieceKey[];
}

function tableExists(db: GateDb, name: string): boolean {
  try {
    const row = db.prepare("SELECT 1 AS ok FROM sqlite_master WHERE type = 'table' AND name = ?").get(name) as
      | { ok?: number }
      | undefined;
    return Number(row?.ok) === 1;
  } catch {
    return false;
  }
}

/** 审计一个项目的知识体三件（逐件独立查，读不到如实标注，不互相连坐）。 */
export function auditKnowledgeBody(db: GateDb, projectId: string): KnowledgeBodyAudit {
  const pid = String(projectId ?? '').trim();
  const pieces: KnowledgePieceAudit[] = [];
  for (const key of KNOWLEDGE_BODY_PIECES) {
    const table = PIECE_TABLE[key];
    const label = PIECE_LABEL[key];
    const timeCol = PIECE_TIME_COLUMN[key];
    if (!pid) {
      pieces.push({ key, label, table, count: 0, latestAt: '', available: false, reason: 'project_id 为空' });
      continue;
    }
    if (!tableExists(db, table)) {
      pieces.push({ key, label, table, count: 0, latestAt: '', available: false, reason: `缺表 ${table}` });
      continue;
    }
    try {
      const row = db
        .prepare(`SELECT COUNT(*) AS c, COALESCE(MAX(${timeCol}), '') AS latest FROM ${table} WHERE project_id = ?`)
        .get(pid) as { c?: number; latest?: string } | undefined;
      const count = Number(row?.c);
      pieces.push({
        key,
        label,
        table,
        count: Number.isFinite(count) && count > 0 ? Math.floor(count) : 0,
        latestAt: typeof row?.latest === 'string' ? row.latest : '',
        available: true,
      });
    } catch (err) {
      pieces.push({
        key, label, table, count: 0, latestAt: '', available: false,
        reason: (err as Error)?.message || String(err),
      });
    }
  }
  const missing = pieces.filter((p) => !p.available || p.count <= 0).map((p) => p.key);
  return { projectId: pid, pieces, allPresent: missing.length === 0, missing };
}

/** 评测集抽样规则（方案 §4.6 第 2 条：「每个活跃项目抽 20 条问—答—据…人工确认过」）。 */
export const EVAL_SAMPLE_RULE = {
  /** 每个项目抽多少条 */
  perProject: 20,
  /** 只从最近多少天完成的任务里抽 */
  windowDays: 90,
  /** 单个任务最多抽几条（1 条：避免一个大任务淹没整个评测集） */
  perTask: 1,
  /** 证据锚点：`task:<id>`（答与据由人工确认，本规则只产"问 + 据的指位"） */
  evidenceAnchor: 'task' as const,
};

export interface EvalSample {
  /** 任务 id（证据锚点） */
  taskId: string;
  /** 问句（由任务标题派生） */
  question: string;
  /** 证据指位 `task:<id>`（人工确认时按它回查产出与验收账） */
  evidenceHint: string;
  /** 人工确认状态：规则只产 `pending_human`，不冒充"已确认" */
  status: 'pending_human';
}

/**
 * 按规则抽评测集（只读；确定性：同一库同一时刻同序）。
 *
 * @param now 可注入（判据钉确定性）；缺省当前时刻。
 */
export function sampleEvaluationSet(
  db: GateDb,
  projectId: string,
  rule: typeof EVAL_SAMPLE_RULE = EVAL_SAMPLE_RULE,
  now: Date = new Date(),
): EvalSample[] {
  const pid = String(projectId ?? '').trim();
  if (!pid || !tableExists(db, 'wa_tasks')) return [];
  const since = new Date(now.getTime() - Math.max(0, rule.windowDays) * 24 * 3600 * 1000).toISOString();
  try {
    const rows = db
      .prepare(
        'SELECT id, title FROM wa_tasks WHERE project_id = ? AND status = ? AND updated_at >= ? '
        + 'ORDER BY updated_at DESC, id LIMIT ?',
      )
      .all(pid, 'completed', since, Math.max(1, Math.floor(rule.perProject))) as Array<{ id?: string; title?: string }>;
    return rows
      .map((r) => ({
        taskId: String(r?.id ?? ''),
        question: `关于「${String(r?.title ?? '').trim() || '这个任务'}」，当时是怎么做成的？`,
        evidenceHint: `task:${String(r?.id ?? '')}`,
        status: 'pending_human' as const,
      }))
      .filter((s) => s.taskId.length > 0);
  } catch {
    return [];
  }
}

/** 训练闸门阈值（方案 §4.6 第 3 条：≥200 条评测、≥30 次蒸馏卡复用）。 */
export const EVAL_SET_TARGET = 200;
export const DISTILL_REUSE_TARGET = 30;

export type TrainingGateRejectReason = 'eval_set_too_small' | 'distilled_reuse_too_low';

export const TRAINING_GATE_REJECT_LABEL: Record<TrainingGateRejectReason, string> = {
  eval_set_too_small: `评测集不足 ${EVAL_SET_TARGET} 条`,
  distilled_reuse_too_low: `蒸馏卡复用不足 ${DISTILL_REUSE_TARGET} 次`,
};

export interface TrainingGateVerdict {
  allowed: boolean;
  reasons: TrainingGateRejectReason[];
  /** 人读一句话（界面直接用） */
  text: string;
  thresholds: { evalSetTarget: number; distilledReuseTarget: number };
  actual: { evalSize: number; distilledReuse: number };
}

function toNonNegInt(v: unknown): number {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
}

/**
 * 训练/蒸馏立项闸门。
 *
 * 注意：`allowed=true` 只是"**允许讨论**"，不等于"应当训练"——方案明写「由用户拍板，
 *   本方案不预设结论」。所以返回文案刻意用"可进入讨论"，不用"批准训练"。
 */
export function judgeTrainingGate(input: { evalSize?: unknown; distilledReuse?: unknown }): TrainingGateVerdict {
  const evalSize = toNonNegInt(input?.evalSize);
  const distilledReuse = toNonNegInt(input?.distilledReuse);
  const reasons: TrainingGateRejectReason[] = [];
  if (evalSize < EVAL_SET_TARGET) reasons.push('eval_set_too_small');
  if (distilledReuse < DISTILL_REUSE_TARGET) reasons.push('distilled_reuse_too_low');
  const allowed = reasons.length === 0;
  return {
    allowed,
    reasons,
    text: allowed
      ? `两项达标（评测 ${evalSize} ≥ ${EVAL_SET_TARGET}、复用 ${distilledReuse} ≥ ${DISTILL_REUSE_TARGET}），可进入「是否训练」讨论（最终由人拍板）`
      : `未到闸门：${reasons.map((r) => TRAINING_GATE_REJECT_LABEL[r]).join('；')}`,
    thresholds: { evalSetTarget: EVAL_SET_TARGET, distilledReuseTarget: DISTILL_REUSE_TARGET },
    actual: { evalSize, distilledReuse },
  };
}
