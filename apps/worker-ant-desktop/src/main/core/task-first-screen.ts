/**
 * zx_20261206_1 S10「三问契约」（康德·现象与本体之界 / 维特根斯坦·意义即用法 / 白谦慎·宁直率毋安排）：
 *   任务详情首屏先回答**三句话**——这是什么任务（what）/ 现在到哪一步（where）/ 要不要你动手（needYou）。
 *   本轮**只定口径，不接 UI**（先有口径，再有界面）。
 *
 * 判据来源（一律复用既有真源，不另造词表）：
 *   · 状态词与首行：`core/next-action.ts` 的 `nextActionForTask`（入参已由调用方算好并传入）；
 *   · 暂停成因的人话：`core/pause-reason.ts` 的 `pauseReasonLabel`；
 *   · 终态判定：`core/status-terms.ts` 的 `isTerminalStatus`；
 *   · 验收成因的人话与「有题未判成」：`core/acceptance-check.ts` 的 `UNVERIFIED_REASON_LABEL` / `isUnjudgedReason`。
 *
 * 三条纪律：
 *   ① **纯函数、零 IO**：不读库、不读时钟、不引 electron/better-sqlite3；同一入参恒得同一答案。
 *   ② **取不到就说取不到**：任一字段没有真值 ⇒ `text='未采集'` 并进 `unknown[]`；
 *      **禁止**"进行中""状态正常"这类填充词冒充答案（"没读到"≠"一切正常"）。
 *   ③ **needYou 句式封闭**：正常态只用三种之一——
 *      `不需要你动手，正在跑`（calm） / `需要你：<动作>`（act） / `被卡住：<原因>`（warn），
 *      便于测试断言，也便于用户一眼分辨"要不要我动手"。
 */

import { parseDbTime } from '@worker-ant/shared-types';
import { nextActionForTask, type NextAction } from './next-action.js';
import { pauseReasonLabel } from './pause-reason.js';
import { isTerminalStatus } from './status-terms.js';
import {
  UNVERIFIED_REASON_LABEL,
  isUnjudgedReason,
  type AcceptanceUnverifiedReason,
} from './acceptance-check.js';

/** 三问的基调：安静（无需动手）/ 要你动手 / 被卡住（需关注）。 */
export type FirstScreenTone = 'calm' | 'act' | 'warn';

/**
 * 三实之一「花了多少」（zx_20261208_5 S3）：耗时与成本并排两槽位。
 *
 * 口径（用户 2026-12-08 裁定 **A**）：
 *   · 耗时 = `wa_tasks.created_at` → 终态事件 `at`；在跑任务至当前时刻；
 *   · 成本 = **token 直出**（不折算金额，不引价目表）。
 * 取不到者一律 `null`，由 `FirstScreenBar` 渲染「未采集」——**缺数据填数字即假账**。
 */
export interface FirstScreenSpend {
  /** 耗时（毫秒）；`null` ⇒ 未采集 */
  elapsedMs: number | null;
  /** token 用量（`exec.metrics` / usage 账）；`null` ⇒ 未采集 */
  tokens: number | null;
  /** 耗时槽位文案（如 `3 分 12 秒`）；`null` ⇒ 组件渲染「未采集」 */
  elapsedText: string | null;
  /** 成本槽位文案（token 直出，如 `12,345 tokens`）；`null` ⇒ 组件渲染「未采集」 */
  costText: string | null;
}

/**
 * 三实之一「留下什么」（zx_20261208_5 S3）：产出件数与改动文件数并排两槽位。
 *
 * 口径（用户 2026-12-08 裁定 **A**）：
 *   · 产出件数 = `countNewDeliverablesSince`（E5 既有真源，不另造词表）；
 *   · 改动文件数 = `git status --porcelain` 行数（与 S_final 收口同一口径）。
 * 取不到者一律 `null`，由 `FirstScreenBar` 渲染「未采集」。
 */
export interface FirstScreenYield {
  /** 新增交付物件数；`null` ⇒ 未采集 */
  deliverables: number | null;
  /** 改动文件数（`git status --porcelain` 行数）；`null` ⇒ 未采集 */
  filesChanged: number | null;
  /** 产出槽位文案（如 `3 件`）；`null` ⇒ 组件渲染「未采集」 */
  deliverablesText: string | null;
  /** 改动槽位文案（如 `5 个`）；`null` ⇒ 组件渲染「未采集」 */
  filesChangedText: string | null;
}

/**
 * 首屏答案：三问（what / where / needYou）+ 三实（spend / yield）固定槽位。
 * `unknown` 如实列出不可判项，顺序固定 `what → where → needYou → spend → yield`。
 * 三实是**固定槽位**——`spend` / `yield` 对象**恒存在**，只是内部字段可 `null`，
 * 缺数据不塌陷、不隐藏，由组件渲染「未采集」。
 */
export interface FirstScreenAnswer {
  /** 这是什么任务 */
  what: { text: string; evidence?: string };
  /** 现在到哪一步 */
  where: { text: string; evidence?: string };
  /** 要不要你动手——正常态句式封闭为三种之一 */
  needYou: { text: string; reason?: string; tone: FirstScreenTone };
  /** 这单花了多少：耗时 / 成本（token 直出） */
  spend: FirstScreenSpend;
  /** 这单留下什么：产出件数 / 改动文件数 */
  yield: FirstScreenYield;
  /** 不可判项（取不到真值者），不得用填充词顶替 */
  unknown: Array<'what' | 'where' | 'needYou' | 'spend' | 'yield'>;
}

/** 验收读数的窄面（页面已从 `context_json.acceptance_check` 取好）。 */
export interface FirstScreenAcceptance {
  verified?: boolean | null;
  /** `AcceptanceUnverifiedReason`（或未知原文） */
  reason?: string | null;
  criteriaTotal?: number | null;
}

/** 子任务读数（页面按 familyChildren 算好；`total` 未知可给 `null`）。 */
export interface FirstScreenChildren {
  running?: number | null;
  total?: number | null;
}

/**
 * 三问入参——**页面已经算好的事实**，本函数不取数。
 *
 * `nextAction` 传 `nextActionForTask` 的返回（首选）；缺省时按 `status`/`execState` 现场派生，
 * 使本函数在只有状态词的调用点也可用（派生与页面同一函数，不另造首行）。
 */
export interface FirstScreenInput {
  /** 任务标题（what 的唯一真值来源）。 */
  title?: string | null;
  /** 任务状态词（`wa_tasks.status`）。 */
  status?: string | null;
  /** `task:get.execState`：`live|queued|ghost|idle|terminal`。 */
  execState?: string | null;
  /** `nextActionForTask` 的返回；`null`/缺省 ⇒ 按 status/execState 派生。 */
  nextAction?: NextAction | null;
  /** 暂停成因**原文**（`context_json.pause_reason`，如 `children_incomplete`）；由 `pauseReasonLabel` 转人话。 */
  pauseReason?: string | null;
  /** 验收读数（已完成任务的复核依据）。 */
  acceptance?: FirstScreenAcceptance | null;
  /** 子任务读数（作 where 的证据）。 */
  children?: FirstScreenChildren | null;
  /** 进度文案（如 `第 3/5 步`），作 where 的证据。 */
  progressText?: string | null;
  /** 取数失败的人话原因；非空 ⇒ where/needYou 判为不可判。 */
  loadError?: string | null;
  /**
   * 三实「花了多少」的原始事实（页面按真源算好，本函数只格式化；不取数）。
   * 缺省/字段取不到 ⇒ 对应槽位 `null` ⇒ 渲染「未采集」。
   */
  spend?: {
    /** 耗时（毫秒）：`created_at` → 终态事件 `at`（在跑至当前时刻）。 */
    elapsedMs?: number | null;
    /** token 用量（`exec.metrics` / usage 账）。 */
    tokens?: number | null;
  } | null;
  /**
   * 三实「留下什么」的原始事实（页面按真源算好，本函数只格式化；不取数）。
   * 缺省/字段取不到 ⇒ 对应槽位 `null` ⇒ 渲染「未采集」。
   */
  yield?: {
    /** 新增交付物件数（`countNewDeliverablesSince`）。 */
    deliverables?: number | null;
    /** 改动文件数（`git status --porcelain` 行数）。 */
    filesChanged?: number | null;
  } | null;
}

/** 不可判项的统一文案（唯一真源）。 */
export const UNCOLLECTED_TEXT = '未采集';
/** calm 态的封闭句式。 */
export const NEED_YOU_CALM_TEXT = '不需要你动手，正在跑';
/** act / warn 态的句式前缀。 */
export const NEED_YOU_ACT_PREFIX = '需要你：';
export const NEED_YOU_WARN_PREFIX = '被卡住：';

/** 非负整数；NaN/负数/非数 ⇒ 0。 */
function n(v: unknown): number {
  const x = Number(v);
  return Number.isFinite(x) && x > 0 ? Math.floor(x) : 0;
}

/** 验收成因 → 人话（未知原文如实回显，不吞不编）。 */
function acceptanceReasonLabel(reason: string | null | undefined): string {
  const r = String(reason ?? '').trim();
  if (!r) return '';
  return UNVERIFIED_REASON_LABEL[r as AcceptanceUnverifiedReason] || r;
}

/**
 * 两个库内时间列的时长（毫秒）：`createdAt` → `endedAt`；`endedAt` 为空（在跑）用 `nowMs`。
 *
 * zx_20261209_2 S1（F1）：库内时间列是 **UTC 且不带 `Z`**，直接 `Date.parse` 会按本地时区解析
 *   ⇒ 差 8 小时（真实 11 分 40 秒被算成 8.19 小时）。故两端一律走 `parseDbTime`（唯一真源）。
 * 任一解析失败 ⇒ `null`（**不补 0**，缺数据不伪造成某个时长）；负值（时钟回拨/串序）夹到 0。
 */
export function elapsedMsBetweenDbTimes(
  createdAt: string | null | undefined,
  endedAt: string | null | undefined,
  nowMs: number,
): number | null {
  const start = parseDbTime(createdAt);
  if (!start) return null;
  const endMs = endedAt ? parseDbTime(endedAt)?.getTime() : nowMs;
  if (endMs == null || !Number.isFinite(endMs)) return null;
  const diff = endMs - start.getTime();
  return diff < 0 ? 0 : diff;
}

/** 耗时（毫秒）→ 人读文案；取不到（null/NaN/负数）⇒ `null`（不填 0）。 */
function formatElapsed(ms: number | null | undefined): string | null {
  if (ms == null) return null;
  const x = Number(ms);
  if (!Number.isFinite(x) || x < 0) return null;
  const totalSec = Math.floor(x / 1000);
  if (totalSec < 60) return `${totalSec} 秒`;
  const totalMin = Math.floor(totalSec / 60);
  const sec = totalSec % 60;
  if (totalMin < 60) return sec > 0 ? `${totalMin} 分 ${sec} 秒` : `${totalMin} 分`;
  const hour = Math.floor(totalMin / 60);
  const min = totalMin % 60;
  return min > 0 ? `${hour} 小时 ${min} 分` : `${hour} 小时`;
}

/**
 * 构建「花了多少」槽位（口径常量一处：成本 = token 直出，用户 2026-12-08 裁定 A）。
 * 任一字段取不到 ⇒ 对应数字置 `null` 且不生成文案；**取不到就不出现数字**。
 */
function buildSpend(input: FirstScreenInput): FirstScreenSpend {
  const raw = input.spend ?? null;
  const elapsedMs = raw && Number.isFinite(Number(raw.elapsedMs)) ? Math.max(0, Math.floor(Number(raw.elapsedMs))) : null;
  // token 直出口径：>0 才算「采集到」（0 视同未采集，避免与"没跑"混淆）。
  const tokens = raw && Number.isFinite(Number(raw.tokens)) && Number(raw.tokens) > 0 ? Math.floor(Number(raw.tokens)) : null;
  return {
    elapsedMs,
    tokens,
    elapsedText: formatElapsed(elapsedMs),
    costText: tokens !== null ? `${tokens.toLocaleString('en-US')} tokens` : null,
  };
}

/** 构建「留下什么」槽位：产出件数 / 改动文件数（后者口径 = `git status --porcelain` 行数）。 */
function buildYield(input: FirstScreenInput): FirstScreenYield {
  const raw = input.yield ?? null;
  // ≥0 都算采集到（0 件/0 文件是事实，不是缺数据）；null/NaN ⇒ 未采集。
  const deliverables = raw && Number.isFinite(Number(raw.deliverables)) && Number(raw.deliverables) >= 0 ? Math.floor(Number(raw.deliverables)) : null;
  const filesChanged = raw && Number.isFinite(Number(raw.filesChanged)) && Number(raw.filesChanged) >= 0 ? Math.floor(Number(raw.filesChanged)) : null;
  return {
    deliverables,
    filesChanged,
    deliverablesText: deliverables !== null ? `${deliverables} 件` : null,
    filesChangedText: filesChanged !== null ? `${filesChanged} 个` : null,
  };
}

/**
 * where 的证据串：进度 → 子任务 → 验收（都能取到就按此序拼接，取不到者不出现）。
 * `undefined` = 没有任何可引用的证据（不给"看起来像证据"的填充）。
 */
function buildWhereEvidence(input: FirstScreenInput): string | undefined {
  const parts: string[] = [];

  const progress = String(input.progressText ?? '').trim();
  if (progress) parts.push(progress);

  const c = input.children;
  if (c) {
    const total = n(c.total);
    const running = n(c.running);
    if (total > 0) parts.push(`子任务 ${running}/${total}`);
    else if (running > 0) parts.push(`子任务 ${running} 个在跑`);
  }

  const acc = input.acceptance;
  if (acc && typeof acc === 'object') {
    const total = n(acc.criteriaTotal);
    if (acc.verified === true) {
      parts.push(total > 0 ? `验收 ${total} 条判据已核验` : '验收已核验');
    } else {
      const reason = acceptanceReasonLabel(acc.reason);
      if (reason) parts.push(`验收：${reason}`);
      else if (total > 0) parts.push(`验收 ${total} 条判据未核验`);
    }
  }

  return parts.length > 0 ? parts.join(' · ') : undefined;
}

/**
 * 三问的唯一决策函数。
 *
 * 基调优先级（次序即判据，调用方不得自行改序）：
 *   · 暂停 → 需用户答复（awaiting_input 等 act）则 act，其余 warn（含 `children_incomplete`）；
 *   · 失败 → warn；
 *   · 已完成但有题未判成 → act（复核验收）；
 *   · next-action 阻塞 → warn；要你动手 → act；正常/等待/完成 → calm；
 *   · 状态取不到 / 无法识别 → 该字段 `未采集` 并入 `unknown[]`。
 */
export function decideFirstScreen(input: FirstScreenInput): FirstScreenAnswer {
  const unknown: FirstScreenAnswer['unknown'] = [];
  const loadError = String(input.loadError ?? '').trim();
  const status = String(input.status ?? '').trim();

  // 首行：优先用调用方算好的 nextAction；缺省时按 status/execState 现场派生（同一真源函数）。
  const na: NextAction | null =
    input.nextAction ??
    (status ? nextActionForTask({ status, execState: input.execState ?? null }) : null);

  // 状态不可判：取数失败 / 无 status 且无 nextAction / next-action 自报读不到 / 状态词无法识别。
  const stateUnknown = !!loadError || !na || na.key === 'task.other' || na.tone === 'unknown';

  // ── what：这是什么任务（真值只在标题） ────────────────────────────────
  const title = String(input.title ?? '').trim();
  const what: FirstScreenAnswer['what'] = title
    ? { text: title }
    : { text: UNCOLLECTED_TEXT };
  if (!title) unknown.push('what');

  // ── where：现在到哪一步（首行 + 证据） ───────────────────────────────
  let where: FirstScreenAnswer['where'];
  if (stateUnknown) {
    where = { text: UNCOLLECTED_TEXT };
    unknown.push('where');
  } else {
    const evidence = buildWhereEvidence(input);
    where = evidence ? { text: na.headline, evidence } : { text: na.headline };
  }

  // ── needYou：要不要你动手（三种封闭句式 + 不可判） ───────────────────
  let needYou: FirstScreenAnswer['needYou'];
  if (stateUnknown) {
    const reason = loadError || (na?.key === 'task.other' ? '任务状态未识别' : '任务状态未取得');
    needYou = { text: UNCOLLECTED_TEXT, reason, tone: 'warn' };
    unknown.push('needYou');
  } else if (status === 'paused') {
    const label = pauseReasonLabel(input.pauseReason) || '原因未记录';
    if (na.tone === 'act') {
      // 暂停在等用户答复/确认 ⇒ 这是"要你办"，不是"被卡死"。
      needYou = { text: `${NEED_YOU_ACT_PREFIX}${na.action?.label || na.headline}`, reason: label, tone: 'act' };
    } else {
      needYou = { text: `${NEED_YOU_WARN_PREFIX}${label}`, reason: label, tone: 'warn' };
    }
  } else if (status === 'failed') {
    const label = pauseReasonLabel(input.pauseReason) || na.detail || '执行失败';
    needYou = { text: `${NEED_YOU_WARN_PREFIX}${label}`, reason: label, tone: 'warn' };
  } else if (
    (isTerminalStatus(status) || na.key === 'task.completed' || na.key === 'task.archived') &&
    input.acceptance &&
    input.acceptance.verified !== true &&
    isUnjudgedReason(input.acceptance.reason as AcceptanceUnverifiedReason | undefined | null)
  ) {
    // 已完成，但"题在、这轮没判成" ⇒ 需要人复核验收（不当作已交付）。
    needYou = {
      text: `${NEED_YOU_ACT_PREFIX}复核验收`,
      reason: acceptanceReasonLabel(input.acceptance.reason),
      tone: 'act',
    };
  } else if (na.tone === 'blocked') {
    needYou = {
      text: `${NEED_YOU_WARN_PREFIX}${na.headline}`,
      ...(na.detail ? { reason: na.detail } : {}),
      tone: 'warn',
    };
  } else if (na.tone === 'act') {
    needYou = {
      text: `${NEED_YOU_ACT_PREFIX}${na.action?.label || na.headline}`,
      ...(na.detail ? { reason: na.detail } : {}),
      tone: 'act',
    };
  } else {
    // ok / waiting：无需你动手（queued、dep_waiting、running、completed、archived 同归此档）。
    needYou = {
      text: NEED_YOU_CALM_TEXT,
      ...(na.detail ? { reason: na.detail } : {}),
      tone: 'calm',
    };
  }

  // ── 三实：花了多少 / 留下什么（固定槽位，缺数据不塌陷——组件渲染「未采集」） ─────
  //   注：三实与三问取值互不影响；即便 stateUnknown，耗时/产出仍照常构建（能取到就显示）。
  const spend = buildSpend(input);
  const yields = buildYield(input);
  if (spend.elapsedMs === null && spend.tokens === null) unknown.push('spend');
  if (yields.deliverables === null && yields.filesChanged === null) unknown.push('yield');

  return { what, where, needYou, spend, yield: yields, unknown };
}

/**
 * 三实四槽位的展示文案（唯一真源，`FirstScreenBar` 与受控回归共用）。
 *
 * 每项 `text` 已内建「未采集」兜底：取不到 ⇒ `UNCOLLECTED_TEXT`，
 * 因此**槽位数恒为 4**——`全无` 输入时四项 `text` 全为「未采集」，行数不塌陷。
 * `known=false` 供组件着色/弱化，不改变文案。
 */
export interface FirstScreenFactSlot {
  key: 'elapsed' | 'cost' | 'deliverables' | 'filesChanged';
  label: string;
  text: string;
  known: boolean;
}

export function firstScreenFactSlots(answer: Pick<FirstScreenAnswer, 'spend' | 'yield'>): FirstScreenFactSlot[] {
  return [
    { key: 'elapsed', label: '耗时', text: answer.spend.elapsedText ?? UNCOLLECTED_TEXT, known: answer.spend.elapsedText !== null },
    { key: 'cost', label: '成本', text: answer.spend.costText ?? UNCOLLECTED_TEXT, known: answer.spend.costText !== null },
    { key: 'deliverables', label: '产出', text: answer.yield.deliverablesText ?? UNCOLLECTED_TEXT, known: answer.yield.deliverablesText !== null },
    { key: 'filesChanged', label: '改动', text: answer.yield.filesChangedText ?? UNCOLLECTED_TEXT, known: answer.yield.filesChangedText !== null },
  ];
}
