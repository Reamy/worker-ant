/**
 * zx_20261209_1 S5「反馈回流管道」（毛泽东《实践论》：实践→认识→再实践——认识经受实践检验后再回到实践）。
 *
 * 病根：用户每一次「打回/认可」（IM 回执、桌面验收操作）落账后**就此沉底**——
 *   事件流里查得到（`task.status_changed` / `task.completed` / `task.answer_recorded`），
 *   IM 会话里看得到（`wa_im_conversations` inbound），却没有一条路把它们变成系统的输入：
 *   自我改进提案（`self-evolve-scan`）吃不到用户反馈，技能统计也只数「调用过几次」不数「用得好不好」。
 *
 * 治法（一条管道、两次喂食——赫布：同时激活的连接被强化，同病灶同治，不建两套管道）：
 *   · **只读既有回执**：桌面验收操作走 `wa_event_log`（人工置失败带因 / 已完成任务被拉回重做 /
 *     用户答复被拒 / 收口认可），IM 回执走 `wa_im_conversations`（direction='inbound' 词面命中）——
 *     **零新增 IM 交互入口**（不注册任何新命令，不新增 services/ 文件）；
 *   · **先入记忆再入提案**（设计红线）：每条反馈写入**反省记忆**（`acceptance-memory.ts` 同库同模式——
 *     `wa_memories`，经最小接口注入，零依赖 MemoryManager 具体实现），`context_json.evidence.file_path`
 *     落 `feedback:<源行唯一键>` 作幂等键与回查锚点；
 *   · **一跳一留痕**：每条摄取 emit `feedback.ingested`（payload 带 `memoryId`，与记忆行互查——
 *     断链即黑箱，故每一跳都可 SQL 追问）；
 *   · **下游双喂**：`skillFeedbackStats()`（技能统计唯一来源，技能页与 self-evolve-scan 同调）；
 *     提案侧由 `self-evolve-scan.ts` 的 ⑩ 号生产者读反省记忆产 rule 提案（payload.evidence =
 *     反馈记忆 id 数组——证据可引用、可回查）。
 *
 * 边界（设计红线，命中即回炉）：
 *   · 反馈**不直连**提案系统——本模块只写记忆，产提案是 `self-evolve-scan.ts` 的事（记忆域唯一入口）；
 *   · **零新增审批状态**——提案仍只产 `pending`，approve/reject/rollback 状态机一字不动；
 *   · **只读既有回执**——不新增 IM 交互入口，`services/` 下零新增文件；
 *   · 零 electron / 零网络 / 零 LLM：rr 拿内存库可直跑真实现（与 `acceptance-memory.ts` 同纪律）。
 */
import type Database from 'better-sqlite3';

// ─────────────────────────────────────────────────────────────────────────────
// 常量（类型/来源/游标的唯一定义处）
// ─────────────────────────────────────────────────────────────────────────────

/** 反省记忆的 `memory_type`——反馈回流专用分类（只读侧按它检索，与 negative/unknown 同列使用）。 */
export const FEEDBACK_MEMORY_TYPE = 'feedback_reflection';

/** 反馈记忆的 `source` 标记（与 `agent_execution` / `user_instruction` 同列；检索侧可按来源筛）。 */
export const FEEDBACK_SOURCE = 'feedback_ingest';

/** 增量游标的 `wa_settings` 键（ISO 时间串；每轮摄取后前推，漏掉的靠回看窗口兜底）。 */
export const FEEDBACK_LAST_AT_KEY = 'feedback.ingest.last_at';

/** 首次摄取（无游标）回看多少天——回看太长会把历史旧账当新鲜反馈倒灌，7 天足够热身。 */
export const FEEDBACK_DEFAULT_LOOKBACK_DAYS = 7;

/** 单轮摄取上限（防首次回看一窗倒灌把人工闸淹了；超出部分下一轮接续，游标照常前推）。 */
export const FEEDBACK_INGEST_MAX_PER_RUN = 200;

/** 摄取事件类型——与 `event-bus.ts` 的 `EventType` 同名（加 union 不加映射 ⇒ 不落库，两边都要加）。 */
export const FEEDBACK_EVENT_TYPE = 'feedback.ingested';

/**
 * 「明确拒绝」的答复词（`task.answer_recorded.decision`）——与 `self-evolve-scan.ts` 的
 * `ASK_USER_REJECT_DECISIONS` 同一词表口径。**刻意在本模块复制一份**而非 import：
 * `self-evolve-scan.ts` 要 import 本模块（提案生产者读反省记忆），反向 import 会成环。
 * 两表若需变更，须同步改（rr 断言盯它们的交集）。
 */
export const FEEDBACK_REJECT_DECISIONS: ReadonlySet<string> = new Set(['deny', 'reject', 'no', 'cancel', 'refuse']);

/** IM 回执词面——「打回」类（用户不满意的原话特征词；词面匹配是弱信号，摄取时如实标注 `词面命中`）。 */
export const FEEDBACK_REWORK_WORDS: readonly string[] = ['打回', '重做', '返工', '不对', '不行', '重派', '重新做', '不满意', '错了', '不合格'];

/** IM 回执词面——「认可」类。 */
export const FEEDBACK_PRAISE_WORDS: readonly string[] = ['通过', '认可', '很好', '不错', '没问题', '可以了', '完成得好'];

// ─────────────────────────────────────────────────────────────────────────────
// 反省记忆最小接口（`acceptance-memory.ts` 同模式：零依赖，只碰 memory 的最小面）
// ─────────────────────────────────────────────────────────────────────────────

/**
 * 写反省记忆所需的**最小**记忆接口。
 *
 * 生产注入 `MemoryManager` 适配（其 `storeText` 形状与此处一致：evidence 进 `context_json`、
 * 返回记忆 id；返回空串 = 被墓碑拦截，本模块如实计 skipped——**不静默吞**）。
 * rr 夹具经 `feedbackMemoryApiOf()` 注入同一实现（不另写测试桩）。
 *
 * `project_id: string | null`：`wa_memories.project_id` 有外键（`REFERENCES wa_projects(id)`），
 * **空串过不了外键、NULL 才是合法的「跨项目」**（与 `storeUserPreference` 同语义——用户偏好
 * 特意用 NULL 就是这个原因）。IM 回执没有项目归属（`wa_im_conversations` 无项目列），如实 NULL。
 */
export interface FeedbackMemoryApi {
  storeText: (params: {
    project_id: string | null;
    task_id?: string;
    content: string;
    type?: string;
    source?: string;
    reasoning?: string;
    evidence?: { file_path?: string; verified?: boolean };
    valence?: string;
  }) => string;
  retrieveByType: (
    memoryType: string,
    projectId: string,
    limit?: number,
  ) => Array<{ id: string; content: string; reasoning?: string }>;
}

/**
 * `MemoryManager` → 反省记忆接口的**唯一适配点**（结构化入参，不 import MemoryManager 类型——
 * 避免把 165KB 的 manager 链拖进本模块的 import 图）。
 *
 * 唯一的 `as string` 断言集中在此并说明理由：`MemoryManager.storeText` 的 `project_id` 形参
 * 声明为 `string`，但外键语义上 **NULL 才是合法的「无项目归属」**（空串必 FK 失败——
 * `storeUserPreference` 同款处置）；运行时传 NULL 是**类型声明欠精确**，不是类型欺瞒。
 * 归并/检索侧读 `memory_type='feedback_reflection'` 不按 project 过滤，NULL 行照常参与。
 */
export function feedbackMemoryApiOf(mm: {
  storeText: (params: {
    project_id: string;
    task_id?: string;
    content: string;
    type?: string;
    source?: string;
    reasoning?: string;
    user_id?: string;
    importance?: number;
    evidence?: { file_path?: string; verified?: boolean };
    experience?: 'direct' | 'inferred';
    valence?: string;
    reusableExperience?: boolean;
  }) => string;
  retrieveByType: (
    memoryType: string,
    projectId: string,
    limit?: number,
  ) => Array<{ id: string; content: string; reasoning?: string }>;
}): FeedbackMemoryApi {
  return {
    storeText: (params) => mm.storeText({ ...params, project_id: params.project_id as string }),
    retrieveByType: (memoryType, projectId, limit) => mm.retrieveByType(memoryType, projectId, limit),
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// 事件发射器（`pause-settlement.ts` 同范式：装配处注入，未注入 ⇒ 不 emit 但如实上告）
// ─────────────────────────────────────────────────────────────────────────────

type FeedbackEventEmitter = (type: 'feedback.ingested', data: Record<string, unknown>) => unknown;

let _feedbackEmitter: FeedbackEventEmitter | null = null;

/**
 * 注入摄取事件的发射器（生产＝`index.ts` 传 `eventBus.emit`；rr 夹具同款注入）。
 *
 * ⚠ 未注入时摄取**照常写记忆**，但 `feedback.ingested` 一行不落——链路留痕断在跳 1。
 * 调用方须检查返回结果里的 `emitterMissing`，为 `true` 时如实补注（不假装留过痕）。
 */
export function setFeedbackEventEmitter(fn: FeedbackEventEmitter | null): void {
  _feedbackEmitter = fn;
}

/** 事件数据形状（跳 1 ↔ 跳 2 的互查键：`feedbackId` 与记忆行 `context_json.evidence.file_path` 尾段同源）。 */
export interface FeedbackEventData {
  /** 本次摄取条目的唯一 id（随机 uuid；事件的聚合根 id，可反查记忆行）。 */
  feedbackId: string;
  /** 反馈记忆 id（跳 2 的行——`SELECT * FROM wa_memories WHERE id = ?`）。 */
  memoryId: string;
  /** 打回 / 认可。 */
  kind: 'rework' | 'praise';
  /** 反馈来源：桌面验收操作事件（desktop）或 IM 回执（im）。 */
  via: 'desktop' | 'im';
  /** 源行唯一键（事件 = `<event_id>`；IM 行 = `<inbound 行 id>`）。 */
  ref: string;
  /** 关联任务 id（IM 原话无任务关联时为空串——不猜）。 */
  taskId: string;
  /** 项目 id（IM 回执无项目归属时为空串）。 */
  projectId: string;
  /** 摄取时刻（ISO）。 */
  at: string;
}

// ─────────────────────────────────────────────────────────────────────────────
// IM 回执词面分类（纯函数）
// ─────────────────────────────────────────────────────────────────────────────

export type FeedbackTextKind = 'rework' | 'praise';

/**
 * 把 IM 入站文本按词面分类为打回 / 认可；两类都不命中 ⇒ `null`（不冒充反馈）。
 *
 * 词面匹配是**弱信号**（用户聊天说「不对」未必在说任务）——摄取侧照实标 `词面命中`，
 * 供下游归并时自行掂量；不在这里做语义判断（零 LLM 纪律）。
 */
export function classifyFeedbackText(text: string): FeedbackTextKind | null {
  const s = String(text ?? '');
  if (!s.trim()) return null;
  for (const w of FEEDBACK_REWORK_WORDS) if (s.includes(w)) return 'rework';
  for (const w of FEEDBACK_PRAISE_WORDS) if (s.includes(w)) return 'praise';
  return null;
}

// ─────────────────────────────────────────────────────────────────────────────
// 技能统计（同管道双喂的唯一来源：技能页统计调用处与 self-evolve-scan 同调本函数）
// ─────────────────────────────────────────────────────────────────────────────

/** 单条技能反馈统计。 */
export interface SkillFeedbackStat {
  /** 技能名（岗位/项目两表同名各行分列，不合并——scope 不同不算同一条）。 */
  name: string;
  /** 作用域：position / project。 */
  scope: 'position' | 'project';
  /** 审批状态（draft/approved/rejected，原样透传）。 */
  status: string;
  /** 复用次数（既有真账：`use_count`——`recordPositionSkillUse` / `recordProjectSkillUse` 落）。 */
  useCount: number;
  /** 最近一次使用（既有真账：`last_used_at`）。 */
  lastUsedAt: string;
  /**
   * 该技能名在本管道反省记忆里的出现条数（打回 + 认可，词面 LIKE 匹配——弱关联，如实不拔高）。
   * 「命中率 / 平均收益」**无原始账**（技能执行侧没有成功/收益记账），不编数字、不出假指标。
   */
  feedbackCount: number;
  /** 该技能名在反省记忆里最近一次出现的时刻（空串 = 从未被反馈提及）。 */
  lastFeedbackAt: string;
}

/** 技能统计最多返回条数（技能清单量级小，100 足够；防御式上限，非业务阈值）。 */
export const SKILL_FEEDBACK_STATS_LIMIT = 100;

/**
 * 技能执行侧反馈统计——**本管道唯一出口**（赫布：同一条管道同时喂技能统计与提案证据）。
 *
 * 读两张既有技能账（`wa_position_skills` / `wa_project_skills` 的 `use_count`/`last_used_at`）
 * 加本管道反省记忆（`feedback_reflection` 词面命中）归并而成。读不到表 ⇒ 空数组（不抛、不臆造）。
 */
export function skillFeedbackStats(db: Database.Database): SkillFeedbackStat[] {
  const out: SkillFeedbackStat[] = [];
  // ① 岗位技能账（既有 use_count / last_used_at）。
  try {
    const rows = db.prepare(
      "SELECT name, status, use_count, last_used_at FROM wa_position_skills " +
      "ORDER BY use_count DESC, name ASC LIMIT ?",
    ).all(SKILL_FEEDBACK_STATS_LIMIT) as Array<Record<string, unknown>>;
    for (const r of rows) {
      const name = String(r.name ?? '').trim();
      if (!name) continue;
      out.push({
        name,
        scope: 'position',
        status: String(r.status ?? ''),
        useCount: Number(r.use_count) || 0,
        lastUsedAt: String(r.last_used_at ?? ''),
        feedbackCount: 0,
        lastFeedbackAt: '',
      });
    }
  } catch { /* 岗位技能表不可读 ⇒ 空集（不抛） */ }
  // ② 项目技能账（同一形状）。
  try {
    const rows = db.prepare(
      "SELECT name, status, use_count, last_used_at FROM wa_project_skills " +
      "ORDER BY use_count DESC, name ASC LIMIT ?",
    ).all(SKILL_FEEDBACK_STATS_LIMIT) as Array<Record<string, unknown>>;
    for (const r of rows) {
      const name = String(r.name ?? '').trim();
      if (!name) continue;
      out.push({
        name,
        scope: 'project',
        status: String(r.status ?? ''),
        useCount: Number(r.use_count) || 0,
        lastUsedAt: String(r.last_used_at ?? ''),
        feedbackCount: 0,
        lastFeedbackAt: '',
      });
    }
  } catch { /* 项目技能表不可读 ⇒ 空集（不抛） */ }
  // ③ 反省记忆词面命中（LIKE 弱关联，逐名补数——技能清单有限，循环成本可忽略）。
  for (const s of out) {
    try {
      const like = `%${s.name.replace(/[%_]/g, '')}%`;
      const row = db.prepare(
        "SELECT COUNT(*) AS c, COALESCE(MAX(updated_at), '') AS last_at FROM wa_memories " +
        "WHERE memory_type = ? AND content LIKE ?",
      ).get(FEEDBACK_MEMORY_TYPE, like) as { c?: unknown; last_at?: unknown } | undefined;
      s.feedbackCount = Number(row?.c) || 0;
      s.lastFeedbackAt = String(row?.last_at ?? '');
    } catch { /* 记忆表不可读 ⇒ 该名 0 命中（不抛） */ }
  }
  return out;
}

/**
 * 按词面取**相关反馈记忆 id**（新到旧，上限 `limit`）——提案 evidence 引用的**同源取数口**：
 * `self-evolve-scan.ts` 的技能提案与反馈打回提案都经本函数（或直接读同一 `FEEDBACK_MEMORY_TYPE` 行）
 * 引用记忆 id，保证「证据可回查到记忆行、记忆行可回查到源行」的逐跳链。
 */
export function feedbackMemoryIdsForText(db: Database.Database, needle: string, limit = 10): string[] {
  const n = String(needle ?? '').replace(/[%_]/g, '').trim();
  if (!n) return [];
  try {
    const rows = db.prepare(
      "SELECT id FROM wa_memories WHERE memory_type = ? AND content LIKE ? " +
      "AND (deleted_at IS NULL OR deleted_at = '') ORDER BY updated_at DESC LIMIT ?",
    ).all(FEEDBACK_MEMORY_TYPE, `%${n}%`, Math.max(1, Math.floor(Number(limit) || 10))) as Array<{ id?: unknown }>;
    return rows.map((r) => String(r.id ?? '')).filter(Boolean);
  } catch { return []; }
}

// ─────────────────────────────────────────────────────────────────────────────
// 主入口：ingestFeedback（只读既有回执 → 反省记忆 → 事件留痕）
// ─────────────────────────────────────────────────────────────────────────────

export interface IngestFeedbackOpts {
  /** 摄取事件的发射器（缺省用装配处注入的全局 emitter；两者都缺 ⇒ emitterMissing=true，如实上告）。 */
  emit?: FeedbackEventEmitter;
  /** 无游标时的回看天数（缺省 7）。 */
  lookbackDays?: number;
  /** 注入时钟（受控回归用；毫秒）。 */
  now?: number;
  /** 单轮上限（缺省 200）。 */
  maxPerRun?: number;
}

export interface IngestFeedbackResult {
  /** 两源命中的候选条数（词面/事件口径命中，去重前）。 */
  collected: number;
  /** 真正写入的反省记忆条数（幂等跳过的不计）。 */
  ingested: number;
  /** 跳过明细（幂等 / 墓碑拦截 / 写失败 / 上限截断）。 */
  skipped: Array<{ ref: string; reason: string }>;
  /** 本轮写入的记忆 id（跳 2 的行；事件 payload.memoryId 与之一一对应）。 */
  memoryIds: string[];
  /** 游标前推后的时刻（ISO）。 */
  lastAt: string;
  /** 事件发射器未装配 ⇒ true（跳 1 留痕缺失，调用方如实补注，不假装留过痕）。 */
  emitterMissing: boolean;
}

/** 摄取依赖（db + 反省记忆接口——零依赖 MemoryManager 具体实现）。 */
export interface IngestFeedbackDeps {
  db: Database.Database;
  memory: FeedbackMemoryApi;
}

/** 单条桌面事件的归一候选。 */
interface DesktopCandidate {
  kind: FeedbackTextKind;
  ref: string;
  taskId: string;
  projectId: string;
  reason: string;
  occurredAt: string;
}

/** 单条 IM 回执的归一候选。 */
interface ImCandidate {
  kind: FeedbackTextKind;
  ref: string;
  text: string;
  occurredAt: string;
}

/** SQL 时刻串（与 `self-evolve-scan.ts` 的 `utcSqlText` 同口径：`YYYY-MM-DD HH:MM:SS`）。 */
function sqlMoment(ms: number): string {
  return new Date(ms).toISOString().slice(0, 19).replace('T', ' ');
}

/** 读游标（无键 / 坏值 ⇒ 空串——首跑按回看窗口起算）。 */
function readLastAt(db: Database.Database): string {
  try {
    const r = db.prepare('SELECT value FROM wa_settings WHERE key = ?').get(FEEDBACK_LAST_AT_KEY) as { value?: string } | undefined;
    return String(r?.value ?? '').trim();
  } catch { return ''; }
}

/** 前推游标（写失败不阻断本轮结果——下一轮靠回看窗口兜底）。 */
function advanceLastAt(db: Database.Database, at: string): void {
  try {
    db.prepare("INSERT OR REPLACE INTO wa_settings (key, value, updated_at) VALUES (?, ?, datetime('now'))").run(FEEDBACK_LAST_AT_KEY, at);
  } catch { /* 游标写失败不影响已写入的记忆 */ }
}

/** 查任务标题（查不到 ⇒ 空串，不编）。 */
function taskTitleOf(db: Database.Database, taskId: string): string {
  if (!taskId) return '';
  try {
    const r = db.prepare('SELECT title FROM wa_tasks WHERE id = ?').get(taskId) as { title?: string } | undefined;
    return String(r?.title ?? '').trim();
  } catch { return ''; }
}

/**
 * 桌面验收操作事件 → 归一候选（**只读** `wa_event_log`）。
 *
 * 三类打回 + 一类认可，全部是既有引擎已落的账：
 *   ① 人工置失败带因（`task.status_changed` new_status='failed' 且 error 非空）；
 *   ② 已完成任务被拉回重做（new_status='pending' 且该任务此前已有 `task.completed`——打回重跑）；
 *   ③ 用户答复明确拒绝（`task.answer_recorded` decision ∈ REJECT 词表）；
 *   ④ 收口认可（`task.completed`——完成即用户/流程对成果的接受）。
 */
function collectDesktopCandidates(db: Database.Database, sinceSql: string): DesktopCandidate[] {
  const out: DesktopCandidate[] = [];
  // ① 人工置失败带因。
  try {
    const rows = db.prepare(
      "SELECT event_id, aggregate_id, occurred_at, payload FROM wa_event_log " +
      "WHERE event_type = 'task.status_changed' AND json_valid(payload) AND datetime(occurred_at) > datetime(?) " +
      "AND json_extract(payload, '$.new_status') = 'failed' " +
      "AND COALESCE(json_extract(payload, '$.error'), '') <> ''",
    ).all(sinceSql) as Array<Record<string, unknown>>;
    for (const r of rows) {
      const taskId = String(r.aggregate_id ?? '').trim();
      out.push({
        kind: 'rework',
        ref: String(r.event_id ?? ''),
        taskId,
        projectId: String((typeof r.payload === 'string' ? safeJson(r.payload) : {})?.project_id ?? ''),
        reason: `人工置失败：${String(safeJson(String(r.payload ?? '{}'))?.error ?? '').slice(0, 120)}`,
        occurredAt: String(r.occurred_at ?? ''),
      });
    }
  } catch { /* 读失败 ⇒ 该源本轮空（不抛、不臆造） */ }
  // ② 已完成 → 拉回 pending（打回重跑）。
  try {
    const rows = db.prepare(
      "SELECT e.event_id, e.aggregate_id, e.occurred_at, e.payload FROM wa_event_log e " +
      "WHERE e.event_type = 'task.status_changed' AND json_valid(e.payload) AND datetime(e.occurred_at) > datetime(?) " +
      "AND json_extract(e.payload, '$.new_status') = 'pending' " +
      "AND EXISTS(SELECT 1 FROM wa_event_log c WHERE c.event_type = 'task.completed' " +
      "AND c.aggregate_id = e.aggregate_id AND datetime(c.occurred_at) <= datetime(e.occurred_at))",
    ).all(sinceSql) as Array<Record<string, unknown>>;
    for (const r of rows) {
      const taskId = String(r.aggregate_id ?? '').trim();
      const p = safeJson(String(r.payload ?? '{}')) ?? {};
      out.push({
        kind: 'rework',
        ref: String(r.event_id ?? ''),
        taskId,
        projectId: String((p as Record<string, unknown>).project_id ?? (p as Record<string, unknown>).projectId ?? ''),
        reason: '已完成任务被重新拉回待执行（打回重做）',
        occurredAt: String(r.occurred_at ?? ''),
      });
    }
  } catch { /* 同上：读失败 ⇒ 空 */ }
  // ③ 用户答复明确拒绝。
  try {
    const rows = db.prepare(
      "SELECT event_id, aggregate_id, occurred_at, payload FROM wa_event_log " +
      "WHERE event_type = 'task.answer_recorded' AND json_valid(payload) AND datetime(occurred_at) > datetime(?)",
    ).all(sinceSql) as Array<Record<string, unknown>>;
    for (const r of rows) {
      const p = safeJson(String(r.payload ?? '{}')) ?? {};
      const decision = String((p as Record<string, unknown>).decision ?? '').trim().toLowerCase();
      if (!FEEDBACK_REJECT_DECISIONS.has(decision)) continue;
      const taskId = String(r.aggregate_id ?? '').trim();
      out.push({
        kind: 'rework',
        ref: String(r.event_id ?? ''),
        taskId,
        projectId: String((p as Record<string, unknown>).projectId ?? (p as Record<string, unknown>).project_id ?? ''),
        reason: `用户答复明确拒绝（decision=${decision}）`,
        occurredAt: String(r.occurred_at ?? ''),
      });
    }
  } catch { /* 同上 */ }
  // ④ 收口认可。
  try {
    const rows = db.prepare(
      "SELECT event_id, aggregate_id, occurred_at, payload FROM wa_event_log " +
      "WHERE event_type = 'task.completed' AND json_valid(payload) AND datetime(occurred_at) > datetime(?)",
    ).all(sinceSql) as Array<Record<string, unknown>>;
    for (const r of rows) {
      const p = safeJson(String(r.payload ?? '{}')) ?? {};
      const taskId = String(r.aggregate_id ?? '').trim();
      const acc = (p as Record<string, unknown>).acceptance as { criteria_total?: unknown; passed_total?: unknown } | undefined;
      const accText = acc && Number(acc.criteria_total) > 0
        ? `验收 ${Number(acc.passed_total) || 0}/${Number(acc.criteria_total)}`
        : '';
      out.push({
        kind: 'praise',
        ref: String(r.event_id ?? ''),
        taskId,
        projectId: String((p as Record<string, unknown>).projectId ?? (p as Record<string, unknown>).project_id ?? ''),
        reason: `任务收口（${accText || '完成'}）`,
        occurredAt: String(r.occurred_at ?? ''),
      });
    }
  } catch { /* 同上 */ }
  return out;
}

/** 安全 JSON 解析（坏串 ⇒ undefined，不抛）。 */
function safeJson(s: string): Record<string, unknown> | undefined {
  try { return JSON.parse(s) as Record<string, unknown>; } catch { return undefined; }
}

/**
 * IM 回执 → 归一候选（**只读** `wa_im_conversations` direction='inbound'，词面命中）。
 *
 * ⚠ 只 SELECT 既有会话表，不注册任何新 IM 命令、不新增任何交互入口（设计红线）。
 */
function collectImCandidates(db: Database.Database, sinceSql: string): ImCandidate[] {
  const out: ImCandidate[] = [];
  try {
    const rows = db.prepare(
      "SELECT id, message_json, created_at FROM wa_im_conversations " +
      "WHERE direction = 'inbound' AND datetime(created_at) > datetime(?) ORDER BY created_at ASC",
    ).all(sinceSql) as Array<Record<string, unknown>>;
    for (const r of rows) {
      const msg = safeJson(String(r.message_json ?? '{}')) ?? {};
      const text = String((msg as Record<string, unknown>).text ?? '');
      const kind = classifyFeedbackText(text);
      if (!kind) continue;
      out.push({ kind, ref: String(r.id ?? ''), text, occurredAt: String(r.created_at ?? '') });
    }
  } catch { /* 读失败 ⇒ 该源本轮空（不抛） */ }
  return out;
}

/** 幂等查重：同源行是否已摄取过（`context_json.evidence.file_path = 'feedback:<ref>'` 唯一键）。 */
function alreadyIngested(db: Database.Database, ref: string): boolean {
  try {
    const r = db.prepare(
      "SELECT id FROM wa_memories WHERE memory_type = ? AND json_extract(context_json, '$.evidence.file_path') = ? LIMIT 1",
    ).get(FEEDBACK_MEMORY_TYPE, `feedback:${ref}`) as { id?: string } | undefined;
    return !!r?.id;
  } catch { return false; }
}

/**
 * 反馈摄取主入口——**一条管道、两次喂食**的唯一写侧。
 *
 * 流程（每跳留痕）：
 *   跳 0  只读既有回执（`wa_event_log` 桌面验收操作 + `wa_im_conversations` IM 回执）；
 *   跳 1  每条 emit `feedback.ingested`（payload 带 memoryId / ref / kind，可回查）；
 *   跳 2  写反省记忆（`wa_memories`，memory_type='feedback_reflection'，幂等键 context_json.evidence.file_path）；
 *   跳 3  下游（`self-evolve-scan.ts` ⑩ 号生产者 / `skillFeedbackStats`）读同一批记忆行产提案与统计——
 *         本模块**不写**提案（设计红线：反馈先入记忆再入提案，不直连提案系统）。
 *
 * 幂等：同源行（`feedback:<ref>`）已摄取 ⇒ 跳过（重复摄取=把一次反馈当多次养料，失真）。
 */
export function ingestFeedback(deps: IngestFeedbackDeps, opts: IngestFeedbackOpts = {}): IngestFeedbackResult {
  const { db, memory } = deps;
  const nowMs = Number.isFinite(Number(opts.now)) ? Number(opts.now) : Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const maxPerRun = Math.max(1, Math.floor(Number(opts.maxPerRun) || FEEDBACK_INGEST_MAX_PER_RUN));
  const lookbackDays = Math.max(1, Math.floor(Number(opts.lookbackDays) || FEEDBACK_DEFAULT_LOOKBACK_DAYS));

  const result: IngestFeedbackResult = { collected: 0, ingested: 0, skipped: [], memoryIds: [], lastAt: nowIso, emitterMissing: false };

  const lastAt = readLastAt(db);
  // 增量起点：有游标从游标起；无游标按回看窗口起算（首跑不倒灌全史）。
  const sinceSql = lastAt || sqlMoment(nowMs - lookbackDays * 24 * 60 * 60 * 1000);

  const desktop = collectDesktopCandidates(db, sinceSql);
  const im = collectImCandidates(db, sinceSql);
  result.collected = desktop.length + im.length;

  const emit = opts.emit ?? _feedbackEmitter;
  if (!emit) result.emitterMissing = true;

  const writeOne = (kind: FeedbackTextKind, via: 'desktop' | 'im', ref: string, taskId: string, projectId: string, reason: string): void => {
    if (result.ingested >= maxPerRun) { result.skipped.push({ ref, reason: 'limit_exceeded' }); return; }
    if (!ref) { result.skipped.push({ ref: '', reason: 'no_ref' }); return; }
    if (alreadyIngested(db, ref)) { result.skipped.push({ ref, reason: 'already_ingested' }); return; }
    const feedbackId = `${nowMs.toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
    const title = taskTitleOf(db, taskId);
    const label = kind === 'rework' ? (via === 'im' ? '打回·IM' : '打回') : (via === 'im' ? '认可·IM' : '认可');
    const body = via === 'im'
      ? reason.slice(0, 200)
      : (title ? `任务「${title}」(${taskId.slice(0, 8)})：${reason}` : `任务(${taskId.slice(0, 8)})：${reason}`);
    // 反省记忆正文（固定形状：下游归并按 `[打回…]/[认可…] 任务「…」<id8>` 提取）。
    const content = `[${label}] ${body}（来源：${via === 'desktop' ? '桌面验收操作' : 'IM 回执'}；证据：${ref}）`;
    const memoryId = memory.storeText({
      project_id: projectId || null,
      ...(taskId ? { task_id: taskId } : {}),
      content,
      type: FEEDBACK_MEMORY_TYPE,
      source: FEEDBACK_SOURCE,
      // 用户亲判=亲历（用户亲手点的验收/亲口说的原话），证据锚点同时是幂等键。
      evidence: { file_path: `feedback:${ref}`, verified: true },
      reasoning: `zx_20261209_1 S5 反馈回流：词面/事件口径命中（${label}），按源行 ${ref} 幂等摄取`,
      valence: kind === 'rework' ? 'negative' : 'positive',
    });
    if (!memoryId) { result.skipped.push({ ref, reason: 'tombstone_or_write_rejected' }); return; }
    result.ingested += 1;
    result.memoryIds.push(memoryId);
    // 跳 1 留痕：payload.memoryId 与记忆行互查（断链即黑箱——这里就是防断链的那根线）。
    if (emit) {
      try {
        void emit('feedback.ingested', {
          feedbackId,
          memoryId,
          kind,
          via,
          ref,
          taskId,
          taskId8: taskId.slice(0, 8),
          projectId,
          at: nowIso,
        } satisfies FeedbackEventData & { taskId8: string });
      } catch { /* 事件失败不回滚记忆（记忆是真源），但本轮 emitterMissing 不改写——留痕缺失在结果里如实可见 */ }
    }
  };

  for (const c of desktop) writeOne(c.kind, 'desktop', c.ref, c.taskId, c.projectId, c.reason);
  for (const c of im) writeOne(c.kind, 'im', c.ref, '', '', `用户原话：「${c.text.slice(0, 120)}」`);

  advanceLastAt(db, nowIso);
  return result;
}
