/**
 * zx_20261216_3：定时任务表单的纯逻辑（零 React / DOM，rr 可直接 import）。
 *
 * 目标（用户 2026-12-16 反馈）：
 *   · 优先级使用与任务表单一致的中文选项（普通/优先/紧急/最高），不直接暴露 0..3 数字；
 *   · cron 五段不再让用户手写：用「每天 / 工作日 / 每周（多选星期）/ 每月（多选几号）」人话构建，
 *     并保留「自定义 cron（高级）」兜底；旧/复杂 cron 可反解析回显，解析不了的原文保留；
 *   · 一次性时间中文展示与选择（由组件层用年/月/日/时/分下拉承载，这里提供纯转换）。
 */

export interface TaskPriorityOption { value: number; label: string }
export const TASK_PRIORITY_OPTIONS: TaskPriorityOption[] = [
  { value: 0, label: '普通' },
  { value: 1, label: '优先' },
  { value: 2, label: '紧急' },
  { value: 3, label: '最高' },
];

export function priorityLabel(value: number | string | null | undefined): string {
  const v = Math.trunc(Number(value) || 0);
  const hit = TASK_PRIORITY_OPTIONS.find((o) => o.value === v);
  return hit ? hit.label : `自定义（${v}）`;
}

/** 星期选项：cron 周字段口径（0=周日、1=周一…6=周六）；UI 顺序周一…周六、周日。 */
export const WEEKDAY_ORDER = [1, 2, 3, 4, 5, 6, 0] as const;
export const WEEKDAY_OPTIONS: Array<{ value: number; label: string }> = [
  { value: 1, label: '周一' },
  { value: 2, label: '周二' },
  { value: 3, label: '周三' },
  { value: 4, label: '周四' },
  { value: 5, label: '周五' },
  { value: 6, label: '周六' },
  { value: 0, label: '周日' },
];
const WEEKDAY_LABEL: Record<number, string> = Object.fromEntries(WEEKDAY_OPTIONS.map((d) => [d.value, d.label]));

export const MONTH_DAY_OPTIONS: Array<{ value: number; label: string }> = Array.from({ length: 31 }, (_, i) => ({
  value: i + 1,
  label: `${i + 1}日`,
}));

export type CronBuilderMode = 'daily' | 'weekdays' | 'weekly' | 'monthly' | 'custom';

export interface CronBuilderState {
  mode: CronBuilderMode;
  hour: number;
  minute: number;
  weekdays: number[];
  monthDays: number[];
  /** custom 模式下的原始 cron 文本。 */
  custom: string;
}

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

function clampInt(n: unknown, min: number, max: number, fallback: number): number {
  const v = Math.trunc(Number(n));
  if (!Number.isFinite(v)) return fallback;
  return Math.min(max, Math.max(min, v));
}

/** 解析 `*` 以外的逗号/连字符列表（如 `1-5`、`1,3,5`）；含 `*`、`/`、`?` 等返回 null（交给 custom）。 */
function parseSimpleList(field: string, min: number, max: number): number[] | null {
  const raw = String(field ?? '').trim();
  if (!raw || !/^[0-9,\-]+$/.test(raw)) return null;
  const out = new Set<number>();
  for (const part of raw.split(',')) {
    const m = /^(\d+)(?:-(\d+))?$/.exec(part.trim());
    if (!m) return null;
    const a = Number(m[1]);
    const b = m[2] !== undefined ? Number(m[2]) : a;
    if (!Number.isInteger(a) || !Number.isInteger(b) || a < min || b > max || a > b) return null;
    for (let i = a; i <= b; i++) out.add(i);
  }
  return [...out].sort((x, y) => x - y);
}

export function emptyCronBuilderState(): CronBuilderState {
  return { mode: 'daily', hour: 9, minute: 0, weekdays: [1, 2, 3, 4, 5], monthDays: [1], custom: '' };
}

/**
 * 把已有 cron 反解析成构建器状态（编辑回显）。
 * 认得：每天（分 时 星 星 星）、工作日或每周（分 时 星 星 星期列表）、每月（分 时日列表 星 星）。
 * 其余（带月份限定、步进斜杠、问号等）→ `custom` 保留原文，不丢计划。
 */
export function parseCronForBuilder(cron: string | null | undefined): CronBuilderState {
  const raw = String(cron ?? '').trim();
  const fallback: CronBuilderState = { mode: 'custom', hour: 9, minute: 0, weekdays: [1, 2, 3, 4, 5], monthDays: [1], custom: raw };
  if (!raw) return { ...emptyCronBuilderState(), custom: raw };
  const parts = raw.split(/\s+/);
  if (parts.length !== 5) return fallback;
  const [miRaw, hoRaw, dom, mon, dow] = parts;
  if (!/^\d+$/.test(miRaw) || !/^\d+$/.test(hoRaw)) return fallback;
  const minute = Number(miRaw);
  const hour = Number(hoRaw);
  if (minute < 0 || minute > 59 || hour < 0 || hour > 23) return fallback;
  if (mon !== '*') return fallback;
  if (dom === '*' && dow === '*') {
    return { mode: 'daily', hour, minute, weekdays: [1, 2, 3, 4, 5], monthDays: [1], custom: raw };
  }
  if (dom === '*' && dow !== '*') {
    const vals = parseSimpleList(dow, 0, 7);
    if (!vals) return fallback;
    const norm = [...new Set(vals.map((v) => (v === 7 ? 0 : v)))];
    const canonical = WEEKDAY_ORDER.filter((w) => norm.includes(w));
    if (canonical.length === 0) return fallback;
    const mode: CronBuilderMode = canonical.join(',') === '1,2,3,4,5' ? 'weekdays' : 'weekly';
    return { mode, hour, minute, weekdays: canonical, monthDays: [1], custom: raw };
  }
  if (dom !== '*' && dow === '*') {
    const vals = parseSimpleList(dom, 1, 31);
    if (!vals) return fallback;
    return { mode: 'monthly', hour, minute, weekdays: [1, 2, 3, 4, 5], monthDays: vals, custom: raw };
  }
  return fallback;
}

/** 构建器状态 → cron 五段表达式（`custom` 原样返回）。 */
export function buildCron(state: CronBuilderState): string {
  const hour = clampInt(state.hour, 0, 23, 9);
  const minute = clampInt(state.minute, 0, 59, 0);
  const time = `${minute} ${hour}`;
  switch (state.mode) {
    case 'daily':
      return `${time} * * *`;
    case 'weekdays':
      return `${time} * * 1-5`;
    case 'weekly': {
      const picked = WEEKDAY_ORDER.filter((w) => state.weekdays.includes(w));
      const list = picked.length > 0 ? picked : [1];
      return `${time} * * ${list.join(',')}`;
    }
    case 'monthly': {
      const picked = [...new Set(state.monthDays.map((d) => clampInt(d, 1, 31, 1)))].sort((a, b) => a - b);
      const list = picked.length > 0 ? picked : [1];
      return `${time} ${list.join(',')} * *`;
    }
    case 'custom':
      return String(state.custom ?? '').trim();
    default:
      return `${time} * * *`;
  }
}

/** cron 表达式 → 人话描述（列表/表单预览共用）。 */
export function describeCron(cron: string | null | undefined): string {
  const raw = String(cron ?? '').trim();
  if (!raw) return '未设置周期规则';
  const st = parseCronForBuilder(raw);
  const tm = `${pad2(clampInt(st.hour, 0, 23, 9))}:${pad2(clampInt(st.minute, 0, 59, 0))}`;
  switch (st.mode) {
    case 'daily':
      return `每天 ${tm}`;
    case 'weekdays':
      return `工作日（周一至周五）${tm}`;
    case 'weekly': {
      const labels = WEEKDAY_ORDER.filter((w) => st.weekdays.includes(w)).map((w) => WEEKDAY_LABEL[w]);
      return `每${labels.join('、')} ${tm}`;
    }
    case 'monthly': {
      const days = [...new Set(st.monthDays)].sort((a, b) => a - b);
      return `每月${days.map((d) => `${d}日`).join('、')} ${tm}`;
    }
    default:
      return `自定义规则（${raw}）`;
  }
}

// ── 一次性时间（本地时区） ────────────────────────────────────────────────

export interface LocalDateTimeParts { year: number; month: number; day: number; hour: number; minute: number }

export function daysInMonth(year: number, month: number): number {
  return new Date(year, month, 0).getDate();
}

export function parseLocalDateTimeInput(value: string | null | undefined): LocalDateTimeParts | null {
  const raw = String(value ?? '').trim();
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/.exec(raw);
  if (!m) return null;
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  const hour = Number(m[4]);
  const minute = Number(m[5]);
  if (month < 1 || month > 12 || hour < 0 || hour > 23 || minute < 0 || minute > 59) return null;
  if (day < 1 || day > daysInMonth(year, month)) return null;
  return { year, month, day, hour, minute };
}

export function composeLocalDateTimeInput(parts: LocalDateTimeParts): string {
  const year = clampInt(parts.year, 1970, 2999, 2026);
  const month = clampInt(parts.month, 1, 12, 1);
  const day = clampInt(parts.day, 1, daysInMonth(year, month), 1);
  const hour = clampInt(parts.hour, 0, 23, 9);
  const minute = clampInt(parts.minute, 0, 59, 0);
  return `${year}-${pad2(month)}-${pad2(day)}T${pad2(hour)}:${pad2(minute)}`;
}

export function localInputFromDate(d: Date): string {
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}T${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

/** 默认一次性执行时间：当前时间 + 1 小时（整分）。 */
export function defaultOnceLocalInput(now: Date = new Date()): string {
  const d = new Date(now.getTime() + 60 * 60 * 1000);
  d.setSeconds(0, 0);
  return localInputFromDate(d);
}

export function isoToLocalDateTimeInput(iso?: string | null): string {
  if (!iso) return '';
  let raw = String(iso).trim();
  if (!raw) return '';
  // 兼容 SQLite `datetime('now')` 的 UTC 裸格式（无 Z）——补成 UTC 再转本地，避免被当本地时间多偏 8 小时。
  if (/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}/.test(raw)) raw = `${raw.replace(' ', 'T')}Z`;
  const d = new Date(raw);
  if (!Number.isFinite(d.getTime())) return '';
  return localInputFromDate(d);
}

/** `YYYY-MM-DDTHH:mm` → `2026年12月17日 09:40`；空串返回空串，坏格式原样回显。 */
export function formatChineseDateTime(value: string | null | undefined): string {
  const raw = String(value ?? '').trim();
  if (!raw) return '';
  const p = parseLocalDateTimeInput(raw);
  if (!p) return raw;
  return `${p.year}年${p.month}月${p.day}日 ${pad2(p.hour)}:${pad2(p.minute)}`;
}

// ── 时区（用户 2026-12-16 补充：定时任务缺少显式时区） ─────────────────────

const COMMON_TIMEZONE_LABEL: Record<string, string> = {
  'Asia/Shanghai': '北京时间（UTC+8）',
  'Asia/Hong_Kong': '香港时间（UTC+8）',
  'Asia/Singapore': '新加坡时间（UTC+8）',
  'Asia/Tokyo': '东京时间（UTC+9）',
  'UTC': 'UTC（协调世界时）',
  'Europe/London': '伦敦时间',
  'America/New_York': '纽约时间',
  'Australia/Sydney': '悉尼时间',
};

export function browserTimezone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'Asia/Shanghai';
  } catch {
    return 'Asia/Shanghai';
  }
}

export function timezoneLabel(tz: string | null | undefined, localTz: string = browserTimezone()): string {
  const t = String(tz ?? '').trim();
  if (!t) return `跟随本机时区（${localTz}）`;
  const label = COMMON_TIMEZONE_LABEL[t];
  return label ? `${label} · ${t}` : t;
}

export interface TimezoneOption { value: string; label: string }
export function timezoneOptions(localTz: string = browserTimezone()): TimezoneOption[] {
  const out: TimezoneOption[] = [{ value: '', label: `跟随本机时区（${localTz}）` }];
  const seen = new Set<string>(['']);
  // 本机时区优先列在显式选项首位（便于用户确认与固定）
  if (localTz) {
    out.push({ value: localTz, label: `${timezoneLabel(localTz, localTz)}${COMMON_TIMEZONE_LABEL[localTz] ? '' : '（本机时区）'}` });
    seen.add(localTz);
  }
  for (const [tz, label] of Object.entries(COMMON_TIMEZONE_LABEL)) {
    if (seen.has(tz)) continue;
    seen.add(tz);
    out.push({ value: tz, label: `${label} · ${tz}` });
  }
  return out;
}

/** 把绝对时刻按指定时区（空=本机）格式化为中文 `YYYY年M月D日 HH:mm`（纯函数，now 可注入）。 */
export function formatChineseDateTimeInZone(date: Date, tz?: string | null): string {
  const t = String(tz ?? '').trim();
  let parts: Intl.DateTimeFormatPart[];
  try {
    parts = new Intl.DateTimeFormat('en-US', {
      timeZone: t || undefined,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    }).formatToParts(date);
  } catch {
    // 非法时区名：退回本地格式化，不抛
    return formatChineseDateTime(localInputFromDate(date));
  }
  const pick = (type: string): string => parts.find((p) => p.type === type)?.value ?? '';
  return `${pick('year')}年${Number(pick('month'))}月${Number(pick('day'))}日 ${pick('hour')}:${pick('minute')}`;
}
