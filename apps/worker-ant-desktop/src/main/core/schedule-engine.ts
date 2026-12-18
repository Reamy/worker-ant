/**
 * zx_20261215_2 S1（主线一·定时任务）：**定时计划数据模型 + cron/interval 到点判定引擎（零依赖纯函数）**。
 *
 * 定性（方案 §S1）：只建「定时计划的数据模型 + 到点判定引擎」，**不触发任何任务、不接执行器**。
 *   引擎抽成零依赖纯函数模块——不引 electron / logger / DB 驱动，受控回归（rr）可直跑真实现。
 *   本里程碑的产物是「下一个可被 S2 触发的对象」：S2 的扫描器拿 `next_run_at <= now` 问到期，
 *   到点后调 `advance` 推进下一个 `next_run_at` 并写回 `last_run_at`——「幂等」与「推进」皆有落点可查。
 *
 * 三条纪律：
 *   ① **cron 表驱动 `next_run_at`**：引擎算出 `next_run_at` 后落库，触发器只问「谁 `next_run_at <= now`」，
 *      不每次重算 cron（方案 §S1 决策）。重算只在「推进`advance` / 首算`nextRunAfter`」这一处发生。
 *   ② **cron 与 interval 互斥**：同表两列（`cron` / `interval_seconds`）二选一，不并存两套语义。
 *      interval 场景走 `intervalSecondsToCron` 转成等价 cron 后同一份「到点即动」逻辑——**不另写第二套调度**。
 *   ③ **同源约束**：`WA_SCHEDULES_DDL` 是本表唯一真源，`database.ts`（S2 接入）与 rr 夹具同引这一份，
 *      防「夹具建的表比生产宽/乱序，断言只是自我印证」（承 CLAUDE.md 约定）。
 *
 * 零依赖保证：本文件不 import 任何 electron / logger / DB 驱动；类型与纯函数全部就地，
 *   rr 可 `import {...} from './schedule-engine.js'` 直跑真实现。
 */

/**
 * cron 表达式五段「分 时 日 月 周」解析后的字段。
 *
 * 每段先展开成**有序命中集合**（`ReadonlySet<number>`），`nextRunAfter` 的迭代只做 `has` 判等、
 *   不做二次解析。列取值域：
 *   - `minutes` 0–59
 *   - `hours`   0–23
 *   - `daysOfMonth` 1–31
 *   - `months`  1–12
 *   - `daysOfWeek` 0–7（0 与 7 均为周日；解析时把 7 归一到 0，与 `Date.getDay()` 的 0=周日、1=周一…对齐）
 */
export interface CronField {
  /** 原始表达式（留作报错/审计溯源，不参与匹配）。 */
  source: string;
  minutes: ReadonlySet<number>;
  hours: ReadonlySet<number>;
  daysOfMonth: ReadonlySet<number>;
  months: ReadonlySet<number>;
  daysOfWeek: ReadonlySet<number>;
  /** `日` 段是否为字面 `*`（通配＝不参与日匹配；非 `*` 才与 `dow` 做「任一命中」组合）。 */
  domWildcard: boolean;
  /** `周` 段是否为字面 `*`。 */
  dowWildcard: boolean;
}

/**
 * `parseCron` 的返回：判别联合。
 *   - `ok: true`  ⇒ 解析成功，附 `field`。
 *   - `ok: false` ⇒ 非法（段数不对 / 值越界 / 步进非法），附 `error` 文案。
 *
 * 设计取舍：**非法回错而非 throw**——调用侧（S2 管理页输入校验、rr 负标本）据此区分「用户输错」
 *   「编程错」；改动面最小，不把错误语义混进抛异常这条硬路径。
 */
export type ParseCronResult =
  | { ok: true; field: CronField }
  | { ok: false; error: string };

/**
 * 计划数据模型（新表 `wa_schedules`）的行形状（最小字段集，方案 §S1）。
 *
 * `cron` 与 `interval_seconds` **二选一互斥**：`cron` 非空 ⇒ 走 cron 网格；`interval_seconds`
 *   > 0 ⇒ '每 N 秒'（等价推进，见 `intervalSecondsToCron`），此时 `cron` 应为空串。两者语义不并存。
 */
export interface WaSchedule {
  id: string;
  project_id: string;
  /** cron 表达式文本（5 段：分 时 日 月 周）；与 `interval_seconds` 互斥，二选一为空。 */
  cron: string;
  /** 每 N 秒触发一次；`NULL`/`<=0` 表示「非 interval 计划」（走 `cron`）。 */
  interval_seconds: number | null;
  /** 计划形态，缺省 `'cron'`；`'interval'` 用 `interval_seconds` 推进；`'once'` 只触发一次（next_run_at 即执行时刻）。 */
  kind: 'cron' | 'interval' | 'once';
  /** 到点农的活（正现场 token）。 */
  prompt: string;
  /** 可选验收（到点任务带上）。 */
  acceptance: string;
  /** 0 / 1 启停。 */
  enabled: 0 | 1;
  /** 上次触发时刻（ISO 文本，UTC）；从未触发为 `NULL`。 */
  last_run_at: string | null;
  /** 下次触发时刻（ISO 文本，UTC）；由引擎算好落库，扫描器只问「`next_run_at <= now`」。 */
  next_run_at: string | null;
  created_at: string;
  updated_at: string;
  // ── zx_20261215_4 S2（M-06 统一调度）：三类计划共用同一张表 ──
  /** 计划归属：通用计划 / 项目级 cron / 岗位例行（旧行缺省 generic）。 */
  owner_kind: 'generic' | 'project' | 'routine';
  /** 归属对象 id（项目 id / 岗位 id；generic 为空）。 */
  owner_id: string;
  /** 岗位例行 id（同一例行的多条 cron 表达式共享此键；generic/project 为空）。 */
  routine_id: string;
  /** 动作类型：prompt / project_task / project_command / project_resume / routine。 */
  action_kind: string;
  /** 计划名（例行的 name / 项目计划留空）。 */
  name: string;
  /** 到点建任务时的标题（项目模板/例行）；generic 为空。 */
  title: string;
  /** 到点建任务时的描述（项目模板/例行）；generic 为空。 */
  description: string;
  /** 项目级 cron_run_command 的命令原文；其它类型为空。 */
  command: string;
  /** 岗位 id（例行的 position_id；其它为空）。 */
  position_id: string;
  /** 到点建任务的优先级。 */
  priority: number;
  /** IANA 时区（如 Asia/Shanghai）；空串 = 沿用系统本地时区（旧行为）。 */
  timezone: string;
  created_by: string;
  /** 同步去重键（`owner_kind:owner_id:expr`）；generic 为空串。 */
  dedupe_key: string;
}

/**
 * `wa_schedules` 表 DDL **唯一真源**。
 *
 * - `database.ts`（S2 接入生产初始化）与 rr 夹具**同引这一份**，防「夹具建的表比生产宽/乱序」的自我印证。
 * - 本碑（S1）**不执行**迁移——`database.ts` 的挂接是 S2 的事；此处只定义表结构供 rr 夹具建内存库直跑。
 * - `next_run_at` 走索引：扫描器按 `enabled=1 AND next_run_at <= now` 取到期计划，读面高频，必须可走索引。
 * - ⚠ 本 DDL 是模板字符串，注释内**不得出现反引号**（会提前闭合模板串，承 database.ts 同款警告）。
 */
export const WA_SCHEDULES_DDL = `
CREATE TABLE IF NOT EXISTS wa_schedules (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL DEFAULT '',
  cron TEXT NOT NULL DEFAULT '',
  interval_seconds INTEGER,
  kind TEXT NOT NULL DEFAULT 'cron',
  prompt TEXT NOT NULL DEFAULT '',
  acceptance TEXT NOT NULL DEFAULT '',
  enabled INTEGER NOT NULL DEFAULT 1,
  last_run_at TEXT,
  next_run_at TEXT,
  created_at TEXT DEFAULT (datetime('now')),
  updated_at TEXT DEFAULT (datetime('now')),
  -- zx_20261215_4 S2（M-06）：三类计划统一到同一张表
  owner_kind TEXT NOT NULL DEFAULT 'generic',
  owner_id TEXT NOT NULL DEFAULT '',
  routine_id TEXT NOT NULL DEFAULT '',
  action_kind TEXT NOT NULL DEFAULT 'prompt',
  name TEXT NOT NULL DEFAULT '',
  title TEXT NOT NULL DEFAULT '',
  description TEXT NOT NULL DEFAULT '',
  command TEXT NOT NULL DEFAULT '',
  position_id TEXT NOT NULL DEFAULT '',
  priority INTEGER NOT NULL DEFAULT 0,
  timezone TEXT NOT NULL DEFAULT '',
  created_by TEXT NOT NULL DEFAULT '',
  dedupe_key TEXT NOT NULL DEFAULT '',
  -- cron 与 interval_seconds 互斥：不得同时非空（都空视为未设定，允许草稿行）
  CHECK (NOT (cron <> '' AND interval_seconds IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS idx_wa_schedules_due ON wa_schedules(enabled, next_run_at);
`;

/**
 * 统一运行账 `wa_schedule_runs`（zx_20261215_4 S2 / M-06）。
 *
 * - 旧 `wa_position_routine_runs` 迁入本表（保留原 id 与字段语义）；generic/project 计划的
 *   每次到点（fired/failed/skipped）也记在同一张表——「一套运行账」。
 * - `period_key`：例行按 `periodKeyOf` 期次桶；其它计划取到点槽位（due 的 ISO 时刻）。
 * - 唯一索引在迁移函数 `ensureScheduleSchema` 中创建（旧库先 ALTER 列再加索引）。
 */
export const WA_SCHEDULE_RUNS_DDL = `
CREATE TABLE IF NOT EXISTS wa_schedule_runs (
  id TEXT PRIMARY KEY,
  schedule_id TEXT NOT NULL DEFAULT '',
  routine_id TEXT NOT NULL DEFAULT '',
  task_id TEXT NOT NULL DEFAULT '',
  period_key TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'created',
  reason TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_wa_schedule_runs_schedule ON wa_schedule_runs(schedule_id, created_at);
CREATE INDEX IF NOT EXISTS idx_wa_schedule_runs_task ON wa_schedule_runs(task_id);
CREATE INDEX IF NOT EXISTS idx_wa_schedule_runs_routine ON wa_schedule_runs(routine_id, created_at);
`;

/**
 * 解析一段字段值。支持：全范围（`*`）、步进（星号后跟斜杠再跟步长）、区间（`a-b`）、
 *   区间步进（`a-b/步长`）、列表（逗号分隔）、单值。
 *
 * 返回有序命中集合；任一子项越界、步进非法、空段 ⇒ `null`（由 `parseCron` 转成 `ok:false`）。
 *
 * 步进语义（与主流 cron 一致）：步进从字段**最小值**起每步取一值（minute=0、hour=0、dom=1、
 *   month=1、dow=0），而不是从 0 硬套——dom 的步进「每 5」时 = 1,6,11,16,21,26,31。
 */
function parseSegment(seg: string, min: number, max: number): ReadonlySet<number> | null {
  const cleaned = seg.trim();
  if (!cleaned) return null;
  const out = new Set<number>();
  // dow 段把 7 归一到 0（0 与 7 同为周日），与 `Date.getDay()` 对齐。
  const normalize = (v: number): number => (v === 7 && min === 0 && max === 7 ? 0 : v);
  for (const item of cleaned.split(',')) {
    const piece = item.trim();
    if (!piece) return null;
    const slash = piece.indexOf('/');
    const base = slash >= 0 ? piece.slice(0, slash) : piece;
    const stepStr = slash >= 0 ? piece.slice(slash + 1) : null;
    let step = 1;
    if (stepStr !== null) {
      step = Number(stepStr);
      if (!Number.isInteger(step) || step < 1) return null;
    }
    let lo: number;
    let hi: number;
    if (base === '*' || base === '') {
      lo = min;
      hi = max;
    } else if (base.includes('-')) {
      const dash = base.indexOf('-');
      lo = Number(base.slice(0, dash));
      hi = Number(base.slice(dash + 1));
      if (!Number.isInteger(lo) || !Number.isInteger(hi)) return null;
    } else {
      lo = Number(base);
      hi = lo;
      if (!Number.isInteger(lo)) return null;
    }
    if (lo < min || hi > max || lo > hi) return null;
    for (let v = lo; v <= hi; v += step) out.add(normalize(v));
  }
  if (out.size === 0) return null;
  return out;
}

/**
 * 解析并校验 cron 五段表达式（分 时 日 月 周）。
 *
 * 支持语法：全范围、步进、区间、列表、单值，以及区间步进。
 * 非法（段数不为 5 / 值越界 / 步进 < 1）⇒ `{ ok: false, error }`，**不 throw**。
 */
export function parseCron(expr: string): ParseCronResult {
  const src = String(expr ?? '').trim();
  const parts = src.split(/\s+/).filter((p) => p.length > 0);
  if (parts.length !== 5) {
    return { ok: false, error: `cron 需 5 段（分 时 日 月 周），实得 ${parts.length} 段：${JSON.stringify(src)}` };
  }
  const [minSeg, hourSeg, domSeg, monSeg, dowSeg] = parts;
  const minute = parseSegment(minSeg, 0, 59);
  if (!minute) return { ok: false, error: `分钟段非法：${JSON.stringify(minSeg)}（取值 0–59）` };
  const hour = parseSegment(hourSeg, 0, 23);
  if (!hour) return { ok: false, error: `小时段非法：${JSON.stringify(hourSeg)}（取值 0–23）` };
  const dom = parseSegment(domSeg, 1, 31);
  if (!dom) return { ok: false, error: `日段非法：${JSON.stringify(domSeg)}（取值 1–31）` };
  const mon = parseSegment(monSeg, 1, 12);
  if (!mon) return { ok: false, error: `月段非法：${JSON.stringify(monSeg)}（取值 1–12）` };
  const dow = parseSegment(dowSeg, 0, 7);
  if (!dow) return { ok: false, error: `周段非法：${JSON.stringify(dowSeg)}（取值 0–7，0/7=周日）` };

  return {
    ok: true,
    field: {
      source: src,
      minutes: minute,
      hours: hour,
      daysOfMonth: dom,
      months: mon,
      daysOfWeek: dow,
      domWildcard: domSeg.trim() === '*',
      dowWildcard: dowSeg.trim() === '*',
    },
  };
}

/** 把 `string | CronField` 归一成已解析字段；非法表达式在此 throw（编程错而非输入错）。 */
function toField(cron: string | CronField): CronField {
  if (typeof cron === 'string') {
    const r = parseCron(cron);
    if (!r.ok) throw new Error(`无效 cron：${r.error}`);
    return r.field;
  }
  return cron;
}

/** 日匹配（DOM / DOW 任一命中，方案「标准任一命中」语义）。 */
function dayMatches(field: CronField, d: Date): boolean {
  const domHit = field.daysOfMonth.has(d.getDate());
  const dowHit = field.daysOfWeek.has(d.getDay());
  if (!field.domWildcard && !field.dowWildcard) return domHit || dowHit;
  if (!field.domWildcard) return domHit;
  if (!field.dowWildcard) return dowHit;
  return true;
}

/**
 * 给定 cron 与起始时刻 `from`，算**严格在 `from` 之后**的下一次触发时刻（本地时区、秒/毫秒归零）。
 *
 * 覆盖：步进、区间、列表；`日`/`周` 同场按「任一命中」。迭代从 `from` 的**下一分钟**起步，
 *   逐「月 → 日 → 时 → 分」匹配，任一维不中即跳到该维下一候选，命中即返回。
 *
 * 防死循环：合法 cron 在 8 年内必有一击；非法组合（如「二月 31 日」这类不存在的日期）在 8 年上限后果断 throw，
 *   不无限空转。
 */
function resolveTimezone(tz: string | undefined | null): string | undefined {
  const t = String(tz ?? '').trim();
  if (!t) return undefined;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: t }).format(new Date());
    return t;
  } catch {
    return undefined;
  }
}

interface ZonedParts {
  year: number; month: number; day: number; hour: number; minute: number; second: number;
}

/** 取某时刻在指定 IANA 时区下的日历字段（小时采用 h23 避免 24 点歧义）。 */
function zonedParts(date: Date, tz: string): ZonedParts {
  const dtf = new Intl.DateTimeFormat('en-US', {
    timeZone: tz,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  });
  const out: Record<string, number> = {};
  for (const p of dtf.formatToParts(date)) {
    if (p.type !== 'literal') out[p.type] = Number(p.value);
  }
  return {
    year: out.year ?? 1970,
    month: out.month ?? 1,
    day: out.day ?? 1,
    hour: out.hour ?? 0,
    minute: out.minute ?? 0,
    second: out.second ?? 0,
  };
}

/** 把「某时区的墙上时间」转成真实 UTC Date（两次迭代收敛偏移，兼容 DST 附近）。 */
function zonedWallToDate(wall: ZonedParts, tz: string): Date {
  const targetUtc = Date.UTC(wall.year, wall.month - 1, wall.day, wall.hour, wall.minute, 0, 0);
  let guess = targetUtc;
  for (let i = 0; i < 3; i++) {
    const p = zonedParts(new Date(guess), tz);
    const shownUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second, 0);
    // offset = 墙上时间 - UTC 时刻（如上海 +8h）；目标 UTC = 目标墙上时间 - offset
    const offset = shownUtc - guess;
    const next = targetUtc - offset;
    if (next === guess) break;
    guess = next;
  }
  return new Date(guess);
}

/**
 * 时区版 `nextRunAfter`（zx_20261215_4 S2）：以 `tz` 的墙上时钟做日历迭代，返回真实 UTC 时刻。
 * 语义与本地版逐条同构（严格 > from、dom/dow 任一命中、8 年上限防死循环）。
 */
function nextRunAfterInTz(field: CronField, from: Date, tz: string): Date {
  const start = zonedParts(from, tz);
  // 墙上时间起点：from 在目标时区的下一分钟（秒归零）
  const w = new Date(Date.UTC(start.year, start.month - 1, start.day, start.hour, start.minute + 1, 0, 0));
  const limitYear = start.year + 8;
  const dayMatchesWall = (): boolean => {
    const domHit = field.daysOfMonth.has(w.getUTCDate());
    const dowHit = field.daysOfWeek.has(w.getUTCDay());
    if (!field.domWildcard && !field.dowWildcard) return domHit || dowHit;
    if (!field.domWildcard) return domHit;
    if (!field.dowWildcard) return dowHit;
    return true;
  };
  let guard = 0;
  while (w.getUTCFullYear() <= limitYear && guard < 1_000_000) {
    guard += 1;
    const month = w.getUTCMonth() + 1;
    if (!field.months.has(month)) {
      w.setUTCDate(1);
      w.setUTCMonth(month); // 0-based 下月
      w.setUTCHours(0, 0, 0, 0);
      continue;
    }
    if (!dayMatchesWall()) {
      w.setUTCDate(w.getUTCDate() + 1);
      w.setUTCHours(0, 0, 0, 0);
      continue;
    }
    const hour = w.getUTCHours();
    if (!field.hours.has(hour)) {
      w.setUTCHours(hour + 1, 0, 0, 0);
      continue;
    }
    const minute = w.getUTCMinutes();
    if (!field.minutes.has(minute)) {
      w.setUTCMinutes(minute + 1, 0, 0);
      continue;
    }
    const candidate = zonedWallToDate(
      {
        year: w.getUTCFullYear(),
        month: w.getUTCMonth() + 1,
        day: w.getUTCDate(),
        hour: w.getUTCHours(),
        minute: w.getUTCMinutes(),
        second: 0,
      },
      tz,
    );
    if (candidate.getTime() > from.getTime()) return candidate;
    // DST 回拨等边界：候选不大于 from，再向前推一分钟
    w.setUTCMinutes(w.getUTCMinutes() + 1, 0, 0);
  }
  throw new Error(`cron ${JSON.stringify(field.source)} 在 8 年内无下一触发（含不存在日期组合的风险）`);
}

export function nextRunAfter(cron: string | CronField, from: Date, timezone?: string | null): Date {
  const field = toField(cron);
  const tz = resolveTimezone(timezone);
  if (tz) return nextRunAfterInTz(field, from, tz);
  const d = new Date(from.getTime());
  d.setSeconds(0, 0);
  d.setMinutes(d.getMinutes() + 1); // 严格 > from 的下一分钟起点
  const limitYears = 8;
  const limit = new Date(from.getTime());
  limit.setFullYear(limit.getFullYear() + limitYears);

  let guard = 0;
  while (d.getTime() <= limit.getTime() && guard < 1_000_000) {
    guard += 1;
    const month = d.getMonth() + 1; // 1–12
    if (!field.months.has(month)) {
      d.setDate(1); // 先置日 1，避免 31 日 setMonth 溢出
      d.setMonth(month); // 跳到下月（0-based = 当前 1-based）
      d.setHours(0, 0, 0, 0);
      continue;
    }
    if (!dayMatches(field, d)) {
      d.setDate(d.getDate() + 1);
      d.setHours(0, 0, 0, 0);
      continue;
    }
    const hour = d.getHours();
    if (!field.hours.has(hour)) {
      d.setHours(hour + 1, 0, 0, 0);
      continue;
    }
    const minute = d.getMinutes();
    if (!field.minutes.has(minute)) {
      d.setMinutes(minute + 1, 0, 0);
      continue;
    }
    return d;
  }
  throw new Error(`cron ${JSON.stringify(field.source)} 在 ${limitYears} 年内无下一触发（含不存在日期组合的风险）`);
}

/**
 * 触发后推进：从 `lastRunAt` 起算**严格大于它**的下一触发时刻。
 *
 * 语义要点（方案 §S1 验收钉死）：
 *   - **不是** `lastRunAt + interval` 的线性加法——是回到 cron 网格找下一击：步进「每 5 分」在 10:03 命中 ⇒ 10:05。
 *   - 严格大于 `lastRunAt` ⇒ `lastRunAt` 恰在触发点上时推进到**下一格**（10:05 ⇒ 10:10），同秒/同分不重复农。
 *
 * 内部复用 `nextRunAfter`（同一份「到点即动」逻辑），不另起一套推进。
 */
export function advance(cron: string | CronField, lastRunAt: Date, timezone?: string | null): Date {
  return nextRunAfter(cron, lastRunAt, timezone);
}

/**
 * 到点判定：`nextRunAt <= now` 即到期。
 *
 * S2 扫描器以 `enabled=1 AND next_run_at <= now` 取计划后，对每条用本函数复核（双保险，防边界翻车）。
 */
export function isDue(nextRunAt: Date, now: Date): boolean {
  return nextRunAt.getTime() <= now.getTime();
}

/**
 * interval（`interval_seconds`）→ 等价 cron 表达式（方案 §S1 边界：interval 走 `nextRunAfter` 等价推进，
 *   **不另写第二套调度**）。
 *
 * 换算：`N 秒` ⇒ 「每分钟网格、每 N/60 分钟步进一次」（不足 1 分钟按 1 分钟）。S2 对 interval 计划用
 *   `advance(intervalSecondsToCron(sec), lastRunAt)` 即得「上次触发起、严格大于」的下一触发，与 cron 计划同源。
 *
 * 注意：cron 是分钟精度，interval 换算到分钟网格会舍入秒级余数；方案场景「每 N 分钟」下 `interval_seconds`
 *   约定为 60 的整数倍，换算无损。
 */
export function intervalSecondsToCron(seconds: number): string {
  const s = Math.floor(Number(seconds) || 0);
  const minutes = Math.max(1, Math.round(s / 60));
  return `*/${minutes} * * * *`;
}