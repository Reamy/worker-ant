/**
 * zx_20261217_2 S2（孙子·先胜后战 / 维特根斯坦·意义即使用）: **IM 一句话定时意图解析**——
 *   纯函数、零 IO、零时钟（`now` 由调用方传入）。
 *
 * 病根：IM 侧此前只有"建单/启动/查询"三类意图；用户说「每天早上九点提醒我汇总日报」只会被
 *   当成一条普通消息——基础设施（`wa_schedules` + 触发器，S1 工具面）齐了，**IM 入口没接**。
 *
 * 四条边界（方案 §5.2，逐条钉死）：
 *   ① **无定时词 ⇒ 不是定时意图**（`ok:false, reason:'no_schedule_word'`）：交回既有 `decideImIntent`
 *      路由，不抢建单——「今天天气不错」「帮我写个报告」照旧走原路。
 *   ② **有复现词但缺钟点 ⇒ 澄清而非默认**（`reason:'missing_clock'` + 两个候选钟点）：绝不偷偷默认 9:00。
 *      （绝对日词「今天/明天/后天」必须与钟点同现才算定时意图——否则「今天天气不错」会误判。）
 *   ③ **词表一处真源**：中文时间词表只在本文件出现；路由/回执只消费解析结果，不写第二套正则。
 *   ④ **人话时间一处出**：确认卡/启用回执/高危文案的时间显示（`label`）也由本模块统一给。
 *
 * ⚠ 纯函数、零 IO、零时钟：受控回归（`scripts/rr_zx_20261217_2_s2.ts`）直引跑真实现。
 */

/** 缺省时区（与 `wa_projects.cron_timezone` 的 DDL 缺省一致：Asia/Shanghai）。 */
export const IM_SCHEDULE_DEFAULT_TIMEZONE = 'Asia/Shanghai';

export type ScheduleIntentKind = 'cron' | 'interval' | 'once';

/** 解析成功：可直接喂给 `createSchedule`（`prompt` 已剥掉时间短语）。 */
export interface ScheduleIntentOk {
  ok: true;
  kind: ScheduleIntentKind;
  cron?: string;
  intervalSeconds?: number;
  /** 一次性执行时刻（ISO 8601 UTC）。 */
  runAt?: string;
  timezone: string;
  /** 到点要干的活（时间短语已剥离、去口头前缀）。 */
  prompt: string;
  /** 人话时间：「每天 09:00」。 */
  label: string;
  /** 命中的时间原文（留痕/调试用）。 */
  timeText: string;
  confidence: 'high';
}

export type ScheduleIntentFailReason =
  | 'no_schedule_word'
  | 'missing_clock'
  | 'invalid_clock'
  | 'past_time'
  | 'empty_prompt';

/** 澄清卡：两个候选钟点，**不默认 9:00**。 */
export interface ScheduleIntentClarify {
  question: string;
  options: string[];
}

export interface ScheduleIntentFail {
  ok: false;
  reason: ScheduleIntentFailReason;
  clarify?: ScheduleIntentClarify;
}

export type ParsedScheduleIntent = ScheduleIntentOk | ScheduleIntentFail;

// ─────────────────────────────────────────────────────────────
// 中文数字 / 钟点 / 时区 小工具（纯函数）
// ─────────────────────────────────────────────────────────────

const CN_DIGITS: Record<string, number> = {
  零: 0, 〇: 0, 一: 1, 壹: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9,
};

/** 阿拉伯数字或「0–99 的中文数字」（十/十一/二十/二十三）→ 数。认不出 ⇒ `null`。 */
export function parseCnInt(raw: string): number | null {
  const s = String(raw ?? '').trim();
  if (!s) return null;
  if (/^\d+$/.test(s)) return Number(s);
  const idx = s.indexOf('十');
  if (idx >= 0) {
    const leftRaw = s.slice(0, idx);
    const rightRaw = s.slice(idx + 1);
    const left = leftRaw === '' ? 1 : (CN_DIGITS[leftRaw] ?? null);
    const right = rightRaw === '' ? 0 : (CN_DIGITS[rightRaw] ?? null);
    if (left === null || right === null) return null;
    return left * 10 + right;
  }
  if (s.length === 1 && s in CN_DIGITS) return CN_DIGITS[s];
  return null;
}

/** 时段词 → 24 小时制。 */
const PERIOD_WORDS = ['凌晨', '清晨', '早上', '早晨', '上午', '中午', '下午', '傍晚', '晚上', '夜里'] as const;

function applyPeriod(hour: number, period?: string): number {
  if (hour === 24) return 0;
  if (!period) return hour;
  if (period === '凌晨' || period === '清晨' || period === '早上' || period === '早晨' || period === '上午') {
    return hour === 12 ? 0 : hour;
  }
  if (period === '中午') return hour >= 1 && hour <= 6 ? hour + 12 : hour;
  if (period === '下午' || period === '傍晚') return hour < 12 ? hour + 12 : hour;
  if (period === '晚上' || period === '夜里') return hour === 12 ? 0 : hour < 12 ? hour + 12 : hour;
  return hour;
}

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

/** 合法的 IANA 时区才采用；空/非法回退缺省（`Asia/Shanghai`）。 */
export function normalizeScheduleTimezone(tz?: string | null): string {
  const t = String(tz ?? '').trim();
  if (!t) return IM_SCHEDULE_DEFAULT_TIMEZONE;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: t }).format(new Date(0));
    return t;
  } catch {
    return IM_SCHEDULE_DEFAULT_TIMEZONE;
  }
}

interface WallParts {
  year: number; month: number; day: number; hour: number; minute: number; second: number;
}

/** 取某时刻在指定时区下的墙上时钟字段。 */
function zonedParts(date: Date, tz: string): WallParts {
  const dtf = new Intl.DateTimeFormat('en-US', {
    timeZone: tz,
    year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit',
    hourCycle: 'h23',
  });
  const out: Record<string, number> = {};
  for (const p of dtf.formatToParts(date)) {
    if (p.type !== 'literal') out[p.type] = Number(p.value);
  }
  return {
    year: out.year ?? 1970, month: out.month ?? 1, day: out.day ?? 1,
    hour: out.hour ?? 0, minute: out.minute ?? 0, second: out.second ?? 0,
  };
}

/** 把「某时区的墙上时间」转成真实 UTC Date（两次迭代收敛偏移，兼容 DST）。 */
function wallToDate(y: number, mo: number, d: number, h: number, mi: number, tz: string): Date {
  const targetUtc = Date.UTC(y, mo - 1, d, h, mi, 0, 0);
  let guess = targetUtc;
  for (let i = 0; i < 3; i++) {
    const p = zonedParts(new Date(guess), tz);
    const shown = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second, 0);
    const offset = shown - guess;
    const next = targetUtc - offset;
    if (next === guess) break;
    guess = next;
  }
  return new Date(guess);
}

/** ISO 时刻 → 该时区下的人话「YYYY-MM-DD HH:mm」（IM 回执展示用）。 */
export function formatWallTime(iso: string, timezone?: string | null): string {
  const d = new Date(String(iso ?? ''));
  if (!Number.isFinite(d.getTime())) return String(iso ?? '');
  const tz = normalizeScheduleTimezone(timezone);
  const p = zonedParts(d, tz);
  return `${p.year}-${pad2(p.month)}-${pad2(p.day)} ${pad2(p.hour)}:${pad2(p.minute)}`;
}

// ─────────────────────────────────────────────────────────────
// 钟点 / 复现词 / 绝对日 的匹配（内部）
// ─────────────────────────────────────────────────────────────

interface ClockHit {
  hour: number;
  minute: number;
  /** 匹配在原文里的起止（含时段前缀与分钟后缀）。 */
  start: number;
  end: number;
  text: string;
}

interface Span {
  start: number;
  end: number;
  text: string;
}

/** 从原文找钟点（先 `HH:mm`，再 `X 点 [半|一刻|三刻|N 分]`）。认不出 `null`；越界回 `'invalid'`。 */
function findClock(s: string): ClockHit | 'invalid' | null {
  const colon = /(\d{1,2})\s*[:：]\s*(\d{1,2})/.exec(s);
  if (colon && colon.index !== undefined) {
    const before = s.slice(Math.max(0, colon.index - 10), colon.index);
    const pm = new RegExp(`(${PERIOD_WORDS.join('|')})\\s*$`).exec(before);
    let hour = Number(colon[1]);
    const minute = Number(colon[2]);
    hour = applyPeriod(hour, pm?.[1]);
    if (!Number.isFinite(hour) || hour < 0 || hour > 23 || minute < 0 || minute > 59) return 'invalid';
    const start = colon.index - (pm ? pm[0].length : 0);
    const end = colon.index + colon[0].length;
    return { hour, minute, start, end, text: s.slice(start, end).trim() };
  }

  const cnNum = '[零〇一二两三四五六七八九十]+';
  const re = new RegExp(
    `(${PERIOD_WORDS.join('|')})?\\s*(\\d{1,2}|${cnNum})\\s*(?:点|時|时)\\s*(?:(半)|(一刻)|(三刻)|((\\d{1,2}|${cnNum})\\s*分?))?`,
  );
  const dm = re.exec(s);
  if (!dm || dm.index === undefined) return null;
  const rawNum = dm[2];
  const h0 = parseCnInt(rawNum);
  if (h0 === null) return null;
  let minute = 0;
  if (dm[3] === '半') minute = 30;
  else if (dm[4] === '一刻') minute = 15;
  else if (dm[5] === '三刻') minute = 45;
  else if (dm[6] !== undefined) {
    const m = parseCnInt(dm[6].replace(/\s*分\s*$/, ''));
    if (m === null || m < 0 || m > 59) return 'invalid';
    minute = m;
  }
  const hour = applyPeriod(h0, dm[1]);
  if (!Number.isFinite(hour) || hour < 0 || hour > 23 || minute < 0 || minute > 59) return 'invalid';
  const start = dm.index;
  const end = dm.index + dm[0].length;
  return { hour, minute, start, end, text: dm[0].trim() };
}

type RecurrenceType = 'daily' | 'weekly' | 'workday' | 'monthly';

interface RecurrenceHit extends Span {
  type: RecurrenceType;
  /** 周几（0=周日），weekly 用。 */
  dow?: number;
  /** 周几原字（「一」…「日」），label 用。 */
  dowChar?: string;
  /** 每月几号，monthly 用。 */
  dom?: number;
  /** 规范的人话前缀（「每天」「每周一」「工作日」「每月 1 号」）。 */
  labelPrefix: string;
}

const WEEKDAY_CHARS: Record<string, { dow: number; char: string }> = {
  一: { dow: 1, char: '一' }, 二: { dow: 2, char: '二' }, 三: { dow: 3, char: '三' },
  四: { dow: 4, char: '四' }, 五: { dow: 5, char: '五' }, 六: { dow: 6, char: '六' },
  日: { dow: 0, char: '日' }, 天: { dow: 0, char: '天' },
  '1': { dow: 1, char: '一' }, '2': { dow: 2, char: '二' }, '3': { dow: 3, char: '三' },
  '4': { dow: 4, char: '四' }, '5': { dow: 5, char: '五' }, '6': { dow: 6, char: '六' },
  '7': { dow: 0, char: '日' },
};

/** 找复现词（每天/每周X/工作日/每月N号），取**最早出现**的一个。 */
function findRecurrence(s: string): RecurrenceHit | null {
  const hits: RecurrenceHit[] = [];

  const monthly = /每\s*个?\s*月\s*(\d{1,2}|[一二两三四五六七八九十]+)\s*[号日]/.exec(s);
  if (monthly && monthly.index !== undefined) {
    const dom = parseCnInt(monthly[1]);
    if (dom !== null && dom >= 1 && dom <= 31) {
      hits.push({
        type: 'monthly', start: monthly.index, end: monthly.index + monthly[0].length,
        text: monthly[0], dom, labelPrefix: `每月 ${dom} 号`,
      });
    }
  }

  const workday = /每?\s*(?:个)?\s*(工作日|周[一1]到(?:周)?[五5]|周[一1]至(?:周)?[五5]|周[一1]-周?[五5])/.exec(s);
  if (workday && workday.index !== undefined) {
    hits.push({
      type: 'workday', start: workday.index, end: workday.index + workday[0].length,
      text: workday[0], labelPrefix: '工作日',
    });
  }

  const weekly = /每\s*(?:周|星期|礼拜)\s*([一二三四五六日天1-7])/.exec(s);
  if (weekly && weekly.index !== undefined) {
    const w = WEEKDAY_CHARS[weekly[1]];
    if (w) {
      hits.push({
        type: 'weekly', start: weekly.index, end: weekly.index + weekly[0].length,
        text: weekly[0], dow: w.dow, dowChar: w.char, labelPrefix: `每周${w.char}`,
      });
    }
  }

  const daily = /每\s*[天日]/.exec(s);
  if (daily && daily.index !== undefined) {
    hits.push({
      type: 'daily', start: daily.index, end: daily.index + daily[0].length,
      text: daily[0], labelPrefix: '每天',
    });
  }

  if (hits.length === 0) return null;
  hits.sort((a, b) => a.start - b.start);
  return hits[0]!;
}

type AbsoluteDayType = 'today' | 'tomorrow' | 'dayafter' | 'nextweek';

interface AbsoluteDayHit extends Span {
  type: AbsoluteDayType;
  dow?: number;
  dowChar?: string;
  labelPrefix: string;
}

/** 找绝对日（今天/明天/后天/下周X），取最早出现的一个。 */
function findAbsoluteDay(s: string): AbsoluteDayHit | null {
  const hits: AbsoluteDayHit[] = [];
  const rel: Array<[RegExp, AbsoluteDayType, string]> = [
    [/今天/, 'today', '今天'],
    [/明天/, 'tomorrow', '明天'],
    [/后天/, 'dayafter', '后天'],
  ];
  for (const [re, type, word] of rel) {
    const m = re.exec(s);
    if (m && m.index !== undefined) {
      hits.push({ type, start: m.index, end: m.index + m[0].length, text: m[0], labelPrefix: word });
    }
  }
  const next = /下\s*(?:周|星期|礼拜)\s*([一二三四五六日天1-7])/.exec(s);
  if (next && next.index !== undefined) {
    const w = WEEKDAY_CHARS[next[1]];
    if (w) {
      hits.push({
        type: 'nextweek', start: next.index, end: next.index + next[0].length,
        text: next[0], dow: w.dow, dowChar: w.char, labelPrefix: `下周${w.char}`,
      });
    }
  }
  if (hits.length === 0) return null;
  hits.sort((a, b) => a.start - b.start);
  return hits[0]!;
}

/** 去掉若干片段后，把剩下的文字清成「到点要干的活」。 */
function extractPrompt(raw: string, spans: Span[]): string {
  const sorted = [...spans].sort((a, b) => b.start - a.start);
  let rest = raw;
  for (const sp of sorted) rest = `${rest.slice(0, sp.start)} ${rest.slice(sp.end)}`;
  let p = rest.replace(/[ \t]+/g, ' ').trim();
  p = p.replace(/^[，,。.:：、;；!！?？\s]+/, '').replace(/[，,。.:：、;；\s]+$/, '');
  for (let i = 0; i < 5; i++) {
    const next = p.replace(/^(的|地|提醒我|提醒一下|提醒|帮我|帮忙|请帮我|请|麻烦|记得|给我|到点|然后|一下)\s*/, '');
    if (next === p) break;
    p = next;
    p = p.replace(/^[，,。.:：、;；\s]+/, '');
  }
  return p.replace(/[，,。.:：、;；\s]+$/, '').trim();
}

/** 复现词缺钟点 → 澄清卡文案（两候选，不默认 9:00）。 */
function buildClarify(prefix: string): ScheduleIntentClarify {
  const a = `${prefix} 08:00`;
  const b = `${prefix} 20:00`;
  return {
    question:
      `「${prefix}」还没说几点——请补一个钟点，例如「${a} 要干的事」或「${b} 要干的事」。我不会替你猜钟点。`,
    options: [a, b],
  };
}

// ─────────────────────────────────────────────────────────────
// 入口：parseScheduleIntent
// ─────────────────────────────────────────────────────────────

/**
 * 解析一句 IM 文本是否是「建定时任务」的意图。
 *
 * @param rawText 用户原话（机器人 mention 已由路由剥离）
 * @param now     调用方传入的「此刻」（零时钟：本函数不调 Date.now）
 * @param opts.timezone IANA 时区（缺省 `Asia/Shanghai`）
 */
export function parseScheduleIntent(
  rawText: string,
  now: Date | number = new Date(0),
  opts: { timezone?: string | null } = {},
): ParsedScheduleIntent {
  const text = String(rawText ?? '').replace(/\s+/g, ' ').trim();
  const timezone = normalizeScheduleTimezone(opts.timezone);
  const nowDate = now instanceof Date ? now : new Date(now);
  if (!text) return { ok: false, reason: 'no_schedule_word' };

  // ── 1) interval：每隔 N 分钟/小时（含「每半小时」「每小时」）──
  const intervalRe = /每\s*隔?\s*(半|\d+|[零〇一二两三四五六七八九十]+)?\s*(分钟|分|小时|钟头|秒钟|秒)/;
  const im = intervalRe.exec(text);
  if (im && im.index !== undefined) {
    const numRaw = im[1];
    const unit = im[2]!;
    let amount: number | null;
    if (numRaw === undefined || numRaw === '') amount = 1;
    else if (numRaw === '半') amount = 0.5;
    else amount = parseCnInt(numRaw);
    if (amount !== null && amount > 0) {
      const unitSec = unit === '小时' || unit === '钟头' ? 3600 : unit === '秒钟' || unit === '秒' ? 1 : 60;
      const intervalSeconds = Math.round(amount * unitSec);
      if (intervalSeconds > 0) {
        const span: Span = { start: im.index, end: im.index + im[0].length, text: im[0] };
        const prompt = extractPrompt(text, [span]);
        if (!prompt) return { ok: false, reason: 'empty_prompt' };
        const label = intervalSeconds % 3600 === 0
          ? `每隔 ${intervalSeconds / 3600} 小时`
          : intervalSeconds % 60 === 0
            ? `每隔 ${intervalSeconds / 60} 分钟`
            : `每隔 ${intervalSeconds} 秒`;
        return {
          ok: true, kind: 'interval', intervalSeconds, timezone, prompt, label,
          timeText: span.text, confidence: 'high',
        };
      }
    }
  }

  // ── 2) 复现词（每天/每周X/工作日/每月N号）──
  const rec = findRecurrence(text);
  if (rec) {
    const clock = findClock(text);
    if (clock === null) {
      return { ok: false, reason: 'missing_clock', clarify: buildClarify(rec.labelPrefix) };
    }
    if (clock === 'invalid') return { ok: false, reason: 'invalid_clock' };

    let cron = '';
    if (rec.type === 'daily') cron = `${clock.minute} ${clock.hour} * * *`;
    else if (rec.type === 'weekly') cron = `${clock.minute} ${clock.hour} * * ${rec.dow}`;
    else if (rec.type === 'workday') cron = `${clock.minute} ${clock.hour} * * 1-5`;
    else cron = `${clock.minute} ${clock.hour} ${rec.dom} * *`;

    const prompt = extractPrompt(text, [rec, { start: clock.start, end: clock.end, text: clock.text }]);
    if (!prompt) return { ok: false, reason: 'empty_prompt' };

    return {
      ok: true, kind: 'cron', cron, timezone, prompt,
      label: `${rec.labelPrefix} ${pad2(clock.hour)}:${pad2(clock.minute)}`,
      timeText: `${rec.text} ${clock.text}`.trim(), confidence: 'high',
    };
  }

  // ── 3) 绝对日（今天/明天/后天/下周X）——必须带钟点，否则不是定时意图 ──
  const abs = findAbsoluteDay(text);
  if (abs) {
    const clock = findClock(text);
    if (clock === null) return { ok: false, reason: 'no_schedule_word' };
    if (clock === 'invalid') return { ok: false, reason: 'invalid_clock' };

    const wp = zonedParts(nowDate, timezone);
    let addDays = 0;
    if (abs.type === 'tomorrow') addDays = 1;
    else if (abs.type === 'dayafter') addDays = 2;
    else if (abs.type === 'nextweek') {
      const curDow = new Date(Date.UTC(wp.year, wp.month - 1, wp.day)).getUTCDay();
      addDays = ((abs.dow! - curDow + 7) % 7) || 7;
    }
    const base = new Date(Date.UTC(wp.year, wp.month - 1, wp.day + addDays));
    const target = wallToDate(
      base.getUTCFullYear(), base.getUTCMonth() + 1, base.getUTCDate(),
      clock.hour, clock.minute, timezone,
    );
    if (target.getTime() <= nowDate.getTime()) return { ok: false, reason: 'past_time' };

    const prompt = extractPrompt(text, [abs, { start: clock.start, end: clock.end, text: clock.text }]);
    if (!prompt) return { ok: false, reason: 'empty_prompt' };

    return {
      ok: true, kind: 'once', runAt: target.toISOString(), timezone, prompt,
      label: `${abs.labelPrefix} ${pad2(clock.hour)}:${pad2(clock.minute)}`,
      timeText: `${abs.text} ${clock.text}`.trim(), confidence: 'high',
    };
  }

  // ── 4) 无定时词 ⇒ 不是定时意图，交回既有路由 ──
  return { ok: false, reason: 'no_schedule_word' };
}

// ─────────────────────────────────────────────────────────────
// IM 回执文案（一处真源；路由只调用，不各写一句）
// ─────────────────────────────────────────────────────────────

/** 确认卡的时间/时区/下次触发/编号一行（确认卡正文在 `im-intent-confirmation.ts`）。 */
export function scheduleCardMeta(args: {
  timezone: string;
  nextRunAt?: string | null;
  scheduleId?: string | null;
}): string {
  const parts: string[] = [`时区：${args.timezone || IM_SCHEDULE_DEFAULT_TIMEZONE}`];
  if (args.nextRunAt) parts.push(`下次触发：${formatWallTime(args.nextRunAt, args.timezone)}`);
  if (args.scheduleId) parts.push(`计划编号：${String(args.scheduleId).slice(0, 8)}`);
  return parts.join(' · ');
}

/** 高危计划回执：即使回复「确认」也不启用，转授权台（词表/判据在 S1 `schedule-risk.ts`）。 */
export function scheduleHighRiskText(args: {
  label: string;
  summary: string;
  riskLabels: string[];
  scheduleId?: string | null;
}): string {
  const hits = args.riskLabels.length > 0 ? `（${args.riskLabels.join('、')}）` : '';
  const idLine = args.scheduleId ? `（编号 ${String(args.scheduleId).slice(0, 8)}）` : '';
  return [
    `该计划含高危动作${hits}，已转授权台；已按草稿保存（未启用）${idLine}。`,
    `计划：「${args.label} · ${args.summary}」`,
    '即使回复「确认」也不会启用——请在桌面端「定时任务」页或 IM「授权待办」二次确认后再启用。',
  ].join('\n');
}

/** 已有相同计划（幂等命中）时的回执。 */
export function scheduleDuplicateText(args: {
  scheduleId: string;
  enabled: boolean;
  label: string;
  summary: string;
}): string {
  const head = `已有相同计划（编号 ${String(args.scheduleId).slice(0, 8)}）：「${args.label} · ${args.summary}」`;
  return args.enabled
    ? `${head}，且已启用；不重复建（要停用请到桌面端「定时任务」页）。`
    : `${head}，仍是草稿（未启用）。回复「确认」启用，回复「取消」放弃。`;
}

/** 确认启用后的回执。 */
export function scheduleEnabledText(args: {
  scheduleId: string;
  label: string;
  summary: string;
  timezone: string;
  nextRunAt?: string | null;
}): string {
  const next = args.nextRunAt ? `，下次触发 ${formatWallTime(args.nextRunAt, args.timezone)}` : '';
  return `✅ 已启用定时计划（编号 ${String(args.scheduleId).slice(0, 8)}）：「${args.label} · ${args.summary}」${next}。`;
}

/** 取消（删草稿）后的回执。 */
export function scheduleCancelledText(): string {
  return '好的，已取消，定时计划草稿已删除，不会启用。';
}

/** 超时（30 分钟未确认）草稿被清理的说明。 */
export function scheduleExpiredText(): string {
  return '该定时计划草稿已过期（30 分钟内未确认），已清理，不会执行；需要的话请重新说一次。';
}

/** 只有时间没说干什么。 */
export function scheduleEmptyPromptText(): string {
  return '这个定时计划还没说要干什么——请说「每天 09:00 要干的事」这样带动作的一句话。';
}

/** 钟点越界 / 一次性时刻已过。 */
export function scheduleInvalidClockText(): string {
  return '这个钟点我不认识（小时 0–23、分钟 0–59）——请再说一次，比如「每天 09:00 汇总日报」。';
}

export function schedulePastTimeText(): string {
  return '这个时间已经过了——请说一个未来的时刻，比如「明天 18:00 要干的事」。';
}
