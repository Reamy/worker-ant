/**
 * zx_20261206_1 S15「记忆回执（shadow，只记录不生效）」。
 *
 * ## 为什么先 shadow
 * 回执（「帮上了 / 误导了」）看起来是天然的权重信号，但**未验证的信号当权重就是最贵的错误**
 * （柏拉图洞穴喻：先别把影子当真）。故本轮只写一张独立表、只提供只读计数，
 * **绝不**进入 `memory-decay` 的强度曲线、`memory-manager` 的召回排序或任何注入选择。
 * 切闸（回执真正参与强度/排序）另立里程碑。
 *
 * ## shadow 纪律（回归静态断言）
 * `memory_feedback` / `wa_memory_feedback` 只允许出现在：
 *   · `database.ts`（建表/索引）
 *   · 本文件（写入 + 只读计数 + **回执裁决**）
 *   · IPC 转发（`admin.ipc.ts`）
 *   · rr 套件
 * `memory-manager.ts` / `memory-decay.ts` / `injection-bill.ts` 必须**零命中**。
 *
 * ## zx_20261206_2 §9 S4「回执转正」（R2 / D1）——上面那条纪律的**唯一授权例外**
 * 回执从「只写独立表」转正为**会改变下次注入**（净负降权 + 7 天 / 3 次硬闸），但裁决**只经本文件**
 * 出口（`memoryFeedbackAdjustments`），由检索层（`memory-retrieval.ts`）单点消费：
 *   · 三个「零命中」文件仍为零命中（本文件不反向 import 它们；`memory-manager.ts` 不出现回执表名）；
 *   · 一切生效都以 `memory_feedback_mode` 三态开关兜底：
 *       `on`（缺省）= 转正；`shadow` = **回到今天的行为**（只记账，不降权不闸）；`off` = 完全不记也不读。
 *     脏值不猜，一律回落 `shadow`（「看不懂就不改行为」）。
 */
import crypto from 'node:crypto';
import type Database from 'better-sqlite3';
// 7 天硬闸的\"天\"取自 `memory-decay.ts` 一处真源的 `MEM_HALF_LIFE_DAYS.episodic`（禁裸写 604800）。
//   `dbTimeMs` 同出该模块：库时刻串（无时区 UTC）→ 毫秒，不在这里另写一份解析。
import { dbTimeMs, MEM_HALF_LIFE_DAYS } from './memory-decay.js';

/** 回执取值（唯一词表；IPC 校验与界面按钮共用）。 */
export const MEMORY_FEEDBACK_VERDICTS = ['helped', 'misled'] as const;
export type MemoryFeedbackVerdict = (typeof MEMORY_FEEDBACK_VERDICTS)[number];

/** 表名（数据库迁移与读写同出一处）。 */
export const MEMORY_FEEDBACK_TABLE = 'wa_memory_feedback';

export function isMemoryFeedbackVerdict(raw: unknown): raw is MemoryFeedbackVerdict {
  return typeof raw === 'string' && (MEMORY_FEEDBACK_VERDICTS as readonly string[]).includes(raw);
}

export interface RecordMemoryFeedbackInput {
  memoryId?: unknown;
  taskId?: unknown;
  verdict?: unknown;
}

export type RecordMemoryFeedbackResult =
  | { ok: true; id: string }
  | { ok: false; code: 'BAD_REQUEST' | 'DISABLED'; message: string };

/**
 * 写一条回执。入参非法（缺 id / verdict 不在词表）⇒ 拒绝且**不落库**（返回原因，不抛）。
 * `now` 可注入（回归固定时刻）；缺省用库侧 `datetime('now')`（与本仓其它表同基准）。
 */
export function recordMemoryFeedback(
  db: Database.Database,
  input: RecordMemoryFeedbackInput,
): RecordMemoryFeedbackResult {
  const memoryId = typeof input?.memoryId === 'string' ? input.memoryId.trim() : '';
  const taskId = typeof input?.taskId === 'string' ? input.taskId.trim() : '';
  if (!memoryId) return { ok: false, code: 'BAD_REQUEST', message: '缺少 memoryId' };
  if (!taskId) return { ok: false, code: 'BAD_REQUEST', message: '缺少 taskId' };
  if (!isMemoryFeedbackVerdict(input?.verdict)) {
    return { ok: false, code: 'BAD_REQUEST', message: 'verdict 只接受 helped / misled' };
  }
  // zx_20261206_2 §9 S4（R2）: `off` ＝ **完全不记**（用户明确关掉）。此处如实拒绝并说明，
  //   不落库、也不回一个\"像成功了\"的 ok —— 假装记下比不记更坏。
  if (memoryFeedbackMode(db) === 'off') {
    return { ok: false, code: 'DISABLED', message: '回执已关闭（memory_feedback_mode=off）' };
  }
  const id = crypto.randomUUID();
  db.prepare(
    `INSERT INTO ${MEMORY_FEEDBACK_TABLE} (id, memory_id, task_id, verdict, created_at)
     VALUES (?, ?, ?, ?, datetime('now'))`,
  ).run(id, memoryId, taskId, input.verdict);
  return { ok: true, id };
}

export interface MemoryFeedbackStats {
  /** 命中条件的回执总数。 */
  total: number;
  helped: number;
  misled: number;
}

export interface MemoryFeedbackStatsFilter {
  memoryId?: string | null;
  taskId?: string | null;
  /** zx_20261206_1 S15：记忆页按项目筛选时的只读口径（join `wa_memories.project_id`）。 */
  projectId?: string | null;
}

/**
 * 只读计数（shadow 观察）。两个筛选可单用/合用；都不给 ⇒ 全库。
 * 无行 ⇒ `0`（`COUNT(*)` 的真 0，不是"读不到"）。
 */
export function memoryFeedbackStats(
  db: Database.Database,
  filter: MemoryFeedbackStatsFilter = {},
): MemoryFeedbackStats {
  const where: string[] = [];
  const params: unknown[] = [];
  const memoryId = typeof filter.memoryId === 'string' ? filter.memoryId.trim() : '';
  const taskId = typeof filter.taskId === 'string' ? filter.taskId.trim() : '';
  const projectId = typeof filter.projectId === 'string' ? filter.projectId.trim() : '';
  if (memoryId) { where.push('memory_id = ?'); params.push(memoryId); }
  if (taskId) { where.push('task_id = ?'); params.push(taskId); }
  if (projectId) {
    where.push('memory_id IN (SELECT id FROM wa_memories WHERE project_id = ?)');
    params.push(projectId);
  }
  const clause = where.length > 0 ? ` WHERE ${where.join(' AND ')}` : '';
  const row = db.prepare(
    `SELECT COUNT(*) AS total,
            SUM(CASE WHEN verdict = 'helped' THEN 1 ELSE 0 END) AS helped,
            SUM(CASE WHEN verdict = 'misled' THEN 1 ELSE 0 END) AS misled
       FROM ${MEMORY_FEEDBACK_TABLE}${clause}`,
  ).get(...params) as { total?: unknown; helped?: unknown; misled?: unknown } | undefined;
  return {
    total: Number(row?.total) || 0,
    helped: Number(row?.helped) || 0,
    misled: Number(row?.misled) || 0,
  };
}

/* ════════════════════════════════════════════════════════════════════════════
 * zx_20261206_2 §9 S4（R2 / D1）: **三态开关 + 净负降权 + 7 天 / 3 次硬闸**
 *
 * 改前的账（反例 4-2）：回执只写独立表，注入强度 / 排序 / 下次是否注入**三者都不变**——按钮是装饰。
 * 三条口子各司其职：
 *   ① `readMemoryFeedbackMode`      —— 三态的唯一判据（缺省 `on`；**脏值 ⇒ `shadow`**，不猜）。
 *   ② `feedbackAdjustment`          —— **纯函数**裁决（不读库、不读时钟；`records`/`nowMs` 由调用方给），
 *                                     使受控回归直测**生产这一份**而不必造等价物。
 *   ③ `memoryFeedbackAdjustments`   —— 批量读口的唯一出口（一条 SQL；读不到 ⇒ 空表 ⇒ 不降权不闸，fail-open）。
 *
 * 降权与硬闸**不是同一个东西**（别混着调）：
 *   · **净负降权**（软）：冷静期 `FEEDBACK_COOLDOWN_HOURS` 之后，`misled > helped` ⇒ 按差值**等比**下调
 *     `factor = (helped + 1) / (misled + 1)` ∈ (0,1]。写的是比值**不是减法**——差值等比永远到不了 0
 *     （不一步清零：被误导过的记忆仍可能在别的任务上帮上忙）。
 *   · **硬闸**（硬）：最近 `FEEDBACK_GATE_STREAK` 条回执**全是 `misled`**（即 0 次 helped）⇒ 自最后一条起
 *     `FEEDBACK_GATE_DAYS`（= `MEM_HALF_LIFE_DAYS.episodic`，7 天）内**不注入**；到期**恢复为降权而非原强**
 *     （`factor` 照算，绝不因「闸开了」就回到 1）。
 *   · 闸**不另设冷静期**：连续三次「误导了」是用户当场的三次判断，不是一次偶发误点；再等 24h 才拦，
 *     等于明知会再误导还先注一轮。
 * ════════════════════════════════════════════════════════════════════════════ */

/** 只读所需的库面（rr 用最小假宿主即可直测，不必起整个 `Database`）。 */
type ReadDb = Pick<Database.Database, 'prepare'>;

/** 开关键（`wa_settings.key`）。名字即方案口径：`memory_feedback_mode`。 */
export const MEMORY_FEEDBACK_MODE_KEY = 'memory_feedback_mode';

/** 三态词表（唯一一份；读写与界面共用，避免各写一份字面量）。 */
export const MEMORY_FEEDBACK_MODES = ['on', 'shadow', 'off'] as const;
export type MemoryFeedbackMode = (typeof MEMORY_FEEDBACK_MODES)[number];

/** 缺省 `on`（S4 转正）——键缺失 / 空值都按它读。 */
export const MEMORY_FEEDBACK_MODE_DEFAULT: MemoryFeedbackMode = 'on';

/** 脏值回落 `shadow`（= 今天的行为；看不懂的开关不得改行为）。 */
export const MEMORY_FEEDBACK_MODE_FALLBACK: MemoryFeedbackMode = 'shadow';

/** 净负降权的冷静期（小时）：刚点的回执先不计分（柏拉图洞穴喻：先别把影子当真）。 */
export const FEEDBACK_COOLDOWN_HOURS = 24;

/** 硬闸的连续次数（D1 裁定：连续 3 次 `misled` 且 0 次 `helped`）。 */
export const FEEDBACK_GATE_STREAK = 3;

/**
 * 硬闸时长（天）——**由 `MEM_HALF_LIFE_DAYS.episodic` 派生**（情景记忆的半衰期正是一次事件的时效）。
 * 禁裸写 `604800` / `7`：改半衰期表即改闸期，两者不许各说各话。
 */
export const FEEDBACK_GATE_DAYS: number = MEM_HALF_LIFE_DAYS.episodic ?? 7;

/** 天 → 毫秒（本文件唯一的换算点）。 */
const MS_PER_DAY = 86_400_000;
/** 小时 → 毫秒（冷静期换算的唯一一处）。 */
const MS_PER_HOUR = 3_600_000;

/** 纯判据：原始值 → 三态（缺省 / 空 ⇒ `on`；词表外 ⇒ `shadow`）。 */
export function readMemoryFeedbackMode(raw: unknown): MemoryFeedbackMode {
  const v = typeof raw === 'string' ? raw.trim() : '';
  if (!v) return MEMORY_FEEDBACK_MODE_DEFAULT;
  return (MEMORY_FEEDBACK_MODES as readonly string[]).includes(v)
    ? (v as MemoryFeedbackMode)
    : MEMORY_FEEDBACK_MODE_FALLBACK;
}

/**
 * 读当前模式（`wa_settings.memory_feedback_mode`）。
 * 读不到设置（旧库无表 / 桩缺方法）⇒ 按**缺省 `on`**：转正是方案缺省，读不到不等于关。
 */
export function memoryFeedbackMode(db: ReadDb): MemoryFeedbackMode {
  try {
    const row = db.prepare('SELECT value FROM wa_settings WHERE key = ?').get(MEMORY_FEEDBACK_MODE_KEY) as
      | { value?: unknown }
      | undefined;
    return readMemoryFeedbackMode(row?.value);
  } catch {
    return MEMORY_FEEDBACK_MODE_DEFAULT;
  }
}

/** 一条回执的只读投影（`created_at` 是库侧 `datetime('now')` 串；解析交给 `dbTimeMs`）。 */
export interface MemoryFeedbackRecord {
  verdict: string;
  created_at: string;
}

/** 裁决结果（检索层单点消费：`blocked` 决定\"这条这次不注入\"，`factor` 决定\"降多少权\"）。 */
export interface MemoryFeedbackAdjustment {
  mode: MemoryFeedbackMode;
  /** 命中硬闸且**仍在闸期内** ⇒ 本次不注入。 */
  blocked: boolean;
  /** 净负降权因子 ∈ (0,1]；1 = 不降权。 */
  factor: number;
  /** 过了冷静期、被计入降权的 counts（账：让\"为什么降\"可解释）。 */
  helped: number;
  misled: number;
  /** `'MISLED_GATE'` = 连续三次误导的闸曾触发（`blocked` 说明是否仍在闸期内）；未触发为 `null`。 */
  code: 'MISLED_GATE' | null;
  /** 闸到期时刻（毫秒）；未触发为 `null`。 */
  gateUntilMs: number | null;
}

/**
 * 纯函数裁决：给定一条记忆的全部回执与「此刻」，算它这次该不该注入、降多少权。
 *
 * 纪律：
 *   1. `mode !== 'on'` ⇒ **原样不动**（`shadow` 回到今天的行为；`off` 连读都不读——调用方已短路）。
 *   2. verdict 词表外的行丢弃（不猜）；`created_at` 解析不出的行丢弃（不编时刻）。
 *   3. 排序按时刻升序，「最近 3 条」= 时刻最新的 3 条（同刻并列时以入参序稳定）。
 */
export function feedbackAdjustment(
  records: readonly MemoryFeedbackRecord[],
  opts: { nowMs: number; mode?: MemoryFeedbackMode },
): MemoryFeedbackAdjustment {
  const mode = opts.mode ?? MEMORY_FEEDBACK_MODE_DEFAULT;
  const untouched: MemoryFeedbackAdjustment = {
    mode, blocked: false, factor: 1, helped: 0, misled: 0, code: null, gateUntilMs: null,
  };
  if (mode !== 'on') return untouched;

  const rows = records
    .map((r) => ({
      verdict: r.verdict === 'misled' ? ('misled' as const) : r.verdict === 'helped' ? ('helped' as const) : null,
      ms: dbTimeMs(r.created_at),
    }))
    .filter((r): r is { verdict: 'misled' | 'helped'; ms: number } => r.verdict !== null && !Number.isNaN(r.ms))
    .sort((a, b) => a.ms - b.ms);
  if (rows.length === 0) return untouched;

  const nowMs = opts.nowMs;

  // ① 净负降权：只统计**过了冷静期**的回执（刚点的不计分）
  const mature = rows.filter((r) => nowMs - r.ms >= FEEDBACK_COOLDOWN_HOURS * MS_PER_HOUR);
  const helped = mature.filter((r) => r.verdict === 'helped').length;
  const misled = mature.filter((r) => r.verdict === 'misled').length;
  const factor = misled > helped ? (helped + 1) / (misled + 1) : 1;

  // ② 硬闸：最近 FEEDBACK_GATE_STREAK 条全是 misled（⇒ 0 次 helped），自最后一条起 GATE_DAYS 内不注入
  const last = rows.slice(-FEEDBACK_GATE_STREAK);
  if (last.length === FEEDBACK_GATE_STREAK && last.every((r) => r.verdict === 'misled')) {
    const gateUntilMs = last[last.length - 1]!.ms + FEEDBACK_GATE_DAYS * MS_PER_DAY;
    return {
      mode,
      blocked: nowMs < gateUntilMs,
      factor,
      helped,
      misled,
      code: 'MISLED_GATE',
      gateUntilMs,
    };
  }
  return { mode, blocked: false, factor, helped, misled, code: null, gateUntilMs: null };
}

/**
 * 批量裁决（**唯一读口**）：一条 `IN (...)` 查完本批候选的回执，再逐条走纯函数。
 *
 * 读不到（表不存在 / 桩缺 `all` / SQL 报错）⇒ 返回空表 ⇒ 调用方按「不降权、不闸」处理（fail-open）：
 *   回执账坏掉不许让召回一起坏——那是把记账事故升级成注入事故。
 * `off` ⇒ 连库都不查（用户明确关掉：不记也不读），但仍返回等价的\"不裁决\"表，免得调用方分叉。
 */
export function memoryFeedbackAdjustments(
  db: ReadDb,
  memoryIds: readonly string[],
  nowMs: number,
  mode?: MemoryFeedbackMode,
): Map<string, MemoryFeedbackAdjustment> {
  const ids = [...new Set(memoryIds.map((x) => String(x ?? '').trim()).filter((x) => x !== ''))];
  const out = new Map<string, MemoryFeedbackAdjustment>();
  if (ids.length === 0) return out;

  const effectiveMode = mode ?? memoryFeedbackMode(db);
  if (effectiveMode !== 'on') {
    const untouched: MemoryFeedbackAdjustment = {
      mode: effectiveMode, blocked: false, factor: 1, helped: 0, misled: 0, code: null, gateUntilMs: null,
    };
    for (const id of ids) out.set(id, untouched);
    return out;
  }

  let rows: Array<{ memory_id: string; verdict: string; created_at: string }> = [];
  try {
    const placeholders = ids.map(() => '?').join(',');
    rows = db.prepare(
      `SELECT memory_id, verdict, created_at FROM ${MEMORY_FEEDBACK_TABLE} WHERE memory_id IN (${placeholders})`,
    ).all(...ids) as Array<{ memory_id: string; verdict: string; created_at: string }>;
  } catch {
    return out;
  }

  const byId = new Map<string, MemoryFeedbackRecord[]>();
  for (const r of rows) {
    const key = String(r.memory_id ?? '');
    if (!key) continue;
    const list = byId.get(key);
    const record: MemoryFeedbackRecord = { verdict: String(r.verdict ?? ''), created_at: String(r.created_at ?? '') };
    if (list) list.push(record);
    else byId.set(key, [record]);
  }
  for (const id of ids) {
    out.set(id, feedbackAdjustment(byId.get(id) ?? [], { nowMs, mode: effectiveMode }));
  }
  return out;
}

/** 单条便捷读口（= `memoryFeedbackAdjustments` 的 1 元特例；不存在时给\"不裁决\"）。 */
export function memoryFeedbackAdjustmentFor(
  db: ReadDb,
  memoryId: string,
  nowMs: number,
  mode?: MemoryFeedbackMode,
): MemoryFeedbackAdjustment {
  return memoryFeedbackAdjustments(db, [memoryId], nowMs, mode).get(String(memoryId)) ?? {
    mode: mode ?? MEMORY_FEEDBACK_MODE_DEFAULT,
    blocked: false, factor: 1, helped: 0, misled: 0, code: null, gateUntilMs: null,
  };
}
