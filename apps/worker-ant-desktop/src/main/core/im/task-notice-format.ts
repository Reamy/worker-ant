/**
 * zx_20261218_12 S5「IM 通知「少而准」」：任务通知文案的**形态约束**与**同任务短窗冷却判据**。
 *
 * ## 为什么单独立一个纯模块（零 electron / 零网络 / 零 DB）
 *
 * 两件事都要在受控回归（`scripts/rr_zx_20261218_12_s5.ts`）里**直引真实现**喂两侧标本：
 *   ① `compactTaskNoticeText` —— 把 `buildTaskNotice` 产出的 completed/failed 单串收成
 *      「一行结论 + ≤3 要点 + 一句下一步（无候选如实不写）+ 结尾账」；超长按 `im-text.ts`
 *      既有 `clipWithNotice` 的同一枚截断标记（`TRUNCATION_MARKER`）截断并**如实**返回 `truncated=true`。
 *   ② `decideTaskNoticeCooldown` —— 按 `(task_id, kind)` 判「同任务非终态是否在短窗内被合掉」；
 *      **终态白名单 `FINAL_NOTICE_KINDS` 永不被合**，`windowMs<=0` = 关。
 *
 * 判据与接线分开：判据在本文件（可裸跑），接线在 `task-notice.ts`（文案真源）与
 * `im-notify-log.ts` / `im-notify.ts`（意图账与发送入口）。本文件**不碰库、不碰时钟**。
 *
 * ## 与既有冷却/聚并的边界（两道各管各，不重叠）
 *
 *   - 既有项目级聚并：`im-notify-log.ts` `IM_AGG_KINDS` × `IM_FAIL_AGG_WINDOW_MS`(5min)，键 `(project_id, kind)`；
 *     判据在 `recordNotifyIntent` 内，`detail='agg_window'`。本模块**不改**它。
 *   - 既有暂停冷却：`im-notify.ts` `PAUSE_NOTIFY_COOLDOWN_MS`(90s)，进程内 Map，只挡 `markPauseNeeded`；
 *     与 `progress-push.ts` 的单任务 ≤6 条阶段账一样**保留不动**。
 *   - 本模块新增：任务级短窗冷却，键 `(task_id, kind)`，窗口键 `im.task_notice_cooldown_ms`
 *     默认 `TASK_NOTICE_COOLDOWN_DEFAULT_MS`(120000)，`0` = 关；被合掉的行由调用方以
 *     `suppressed=1` + `detail='task_cooldown'` 记入 `wa_im_notify_log`（**不写 outbox、不发请求**）。
 *
 * 注意：终态白名单只约束**本判据**；既有 `IM_AGG_KINDS` 含 `task_failed` 的项目级聚并
 * 是上一轮（zx_20261214_4 S3）已落地语义，本里程碑不拆（两者记因不同：`agg_window` / `task_cooldown`）。
 */

import { clipWithNotice } from './im-text.js';

/** 「做了什么」要点最多保留几条（Miller 7±2 的收紧侧；与 `extractKeyPoints(…, 3)` 同数）。 */
export const TASK_NOTICE_MAX_POINTS = 3;

/** 文案约束的缺省上限（字符，UTF-16 码元，与 `clipWithNotice` 同尺）。超过即截断并如实告知。 */
export const TASK_NOTICE_MAX_CHARS = 1500;

/** 「做了什么」要点段的头行（`buildTaskNotice` 四段式里的第二段）。 */
const POINTS_HEADER = '做了什么：';
/** 「下一步」行的前缀（无候选时**不写**这行，不编）。 */
const NEXT_STEP_PREFIX = '下一步：';
/** 结尾账行前缀（`completionFooter`：任务 ID + 产出物件数）。 */
const FOOTER_PREFIX = '任务 ID：';
/** 要点列表项前缀（`extractKeyPoints` 产出的 `- ` 行）。 */
const BULLET_PREFIX = '- ';

export interface CompactTaskNoticeOptions {
  /** 本条文案的字符上限（缺省 `TASK_NOTICE_MAX_CHARS`）；≤0 / 非数 ⇒ 用缺省。 */
  maxChars?: number;
}

export interface CompactTaskNoticeResult {
  /** 收形（必要时截断）后的单串。 */
  text: string;
  /** 是否真的动过原文（超长截断，或要点多于上限被收掉）。 */
  truncated: boolean;
}

/**
 * 把一条任务通知单串收成「一行结论 + ≤3 要点 + 下一步 + 结尾账」的形态。
 *
 * 规则（全部确定性，不猜、不编）：
 *   1. **首行结论**逐字保留（`✅ 任务「…」已完成…` 一类）；
 *   2. `做了什么：` 头行之后连续的 `- ` 列表项**最多保留 3 条**；多于 3 条时收掉尾巴并置 `truncated=true`；
 *   3. `做了什么：` 头行后面**没有任何要点** ⇒ 整条头行不写（不留悬空标题、不留空行）；
 *   4. **不新增**「下一步」行：原文有就逐字保留，没有就不出现（无候选不编）；
 *   5. 「下一步」行及其之后的结尾账（注入记忆行 / 定时来源行 / `任务 ID：…` / 可回复行）
 *      作为**受保护尾部**逐字保留；只压中间正文；
 *   6. 总长超过 `maxChars` ⇒ 中间正文按 `im-text.ts` 的 `clipWithNotice` 截断（截断标记同源、
 *      标记在额度内）并返回 `truncated=true`；头 + 尾自身就超限的极端情形退化为整串同源截断。
 *
 * 正常形态（≤3 要点、长度未超）返回**逐字等于原文**的 `text`（`truncated=false`），
 * 故 `buildTaskNotice` 接入后既有文案断言零漂移。
 */
export function compactTaskNoticeText(
  message: string,
  opts: CompactTaskNoticeOptions = {},
): CompactTaskNoticeResult {
  const raw = String(message ?? '');
  if (!raw) return { text: '', truncated: false };
  const maxChars =
    typeof opts.maxChars === 'number' && Number.isFinite(opts.maxChars) && opts.maxChars > 0
      ? Math.floor(opts.maxChars)
      : TASK_NOTICE_MAX_CHARS;

  const lines = raw.split('\n');
  const head = lines[0] ?? '';
  const rest = lines.slice(1);

  // ── 1) 要点限 3 + 空要点不留悬空头 ─────────────────────────────────────────
  const kept: string[] = [];
  let droppedPoints = 0;
  let i = 0;
  while (i < rest.length) {
    const line = rest[i] ?? '';
    if (line.trim() === POINTS_HEADER) {
      let j = i + 1;
      const bullets: string[] = [];
      while (j < rest.length && (rest[j] ?? '').startsWith(BULLET_PREFIX)) {
        bullets.push(rest[j] ?? '');
        j += 1;
      }
      if (bullets.length === 0) {
        // 空要点：不留悬空「做了什么：」、也不插空行。
        i = j;
        continue;
      }
      kept.push(line);
      for (const b of bullets.slice(0, TASK_NOTICE_MAX_POINTS)) kept.push(b);
      droppedPoints += Math.max(0, bullets.length - TASK_NOTICE_MAX_POINTS);
      i = j;
      continue;
    }
    kept.push(line);
    i += 1;
  }

  // ── 2) 拆出受保护尾部（下一步行起，或仅结尾账行起）──────────────────────────
  let splitAt = kept.findIndex((l) => l.startsWith(NEXT_STEP_PREFIX));
  if (splitAt < 0) splitAt = kept.findIndex((l) => l.startsWith(FOOTER_PREFIX));
  const middleLines = splitAt >= 0 ? kept.slice(0, splitAt) : kept;
  const tailLines = splitAt >= 0 ? kept.slice(splitAt) : [];
  const middle = middleLines.join('\n');
  const tail = tailLines.join('\n');

  const assemble = (mid: string): string => {
    const parts: string[] = [head];
    if (mid) parts.push(mid);
    if (tail) parts.push(tail);
    return parts.join('\n');
  };

  const whole = assemble(middle);
  if (whole.length <= maxChars) {
    return { text: whole, truncated: droppedPoints > 0 };
  }

  // ── 3) 超长：保住头与尾部，只压中间正文（截断标记与 im-text.ts 同源）─────────
  const tailCost = tail ? tail.length + 1 : 0;
  const budget = maxChars - head.length - tailCost - (middle ? 1 : 0);
  if (middle && budget > 0) {
    const clipped = clipWithNotice(middle, budget);
    return { text: assemble(clipped), truncated: true };
  }
  // 头或尾自身就顶破上限（极端形态）：整串同源截断，仍如实告知。
  return { text: clipWithNotice(whole, maxChars), truncated: true };
}

/** 同任务短窗冷却的窗口键（一处真源；`im-notify-log` 读 setting、`im-notify` 传窗口都走它）。 */
export const TASK_NOTICE_COOLDOWN_SETTING_KEY = 'im.task_notice_cooldown_ms';

/** 窗口缺省值：同任务同类目非终态 120 秒内至多真发一条；`0` = 关。 */
export const TASK_NOTICE_COOLDOWN_DEFAULT_MS = 120_000;

/**
 * **终态白名单**——这三种通知是「用户该看到的那一条」，**永不被任务级冷却合掉**。
 * 与 `im-notify.ts` 各处实际发送的 kind 同字面量（`task_completed` / `task_failed` / `awaiting_input`）。
 */
export const FINAL_NOTICE_KINDS: readonly string[] = ['task_completed', 'task_failed', 'awaiting_input'];

/**
 * 不刷新（也不占用）冷却窗口的结果词——「没真正发出去」不等于「发过」。
 * 与 `im-notify-log.ts` 的 `NON_WINDOW_OUTCOMES` 同一份真源（那边直接引用本常量）。
 */
export const NOTICE_NON_WINDOW_OUTCOMES: readonly string[] = ['skipped', 'error'];

/**
 * 解析窗口设置原文（字符串）为毫秒数。
 *
 * 缺省/空串/非数 ⇒ `TASK_NOTICE_COOLDOWN_DEFAULT_MS`（120000）；`<=0` ⇒ `0`（关）；
 * 其余按整数毫秒。**坏值回缺省**而非 0——配置写坏不该把冷却悄悄关掉。
 */
export function parseTaskNoticeCooldownMs(raw: unknown): number {
  if (raw === undefined || raw === null) return TASK_NOTICE_COOLDOWN_DEFAULT_MS;
  const s = String(raw).trim();
  if (!s) return TASK_NOTICE_COOLDOWN_DEFAULT_MS;
  const n = Number(s);
  if (!Number.isFinite(n)) return TASK_NOTICE_COOLDOWN_DEFAULT_MS;
  return n <= 0 ? 0 : Math.floor(n);
}

/** 意图账里参与判据的一行（`wa_im_notify_log` 的可选列；缺列旧库按缺省值解释）。 */
export interface TaskNoticeCooldownRow {
  task_id?: string | null;
  kind?: string | null;
  suppressed?: number | null;
  outcome?: string | null;
  at?: number | null;
}

export interface TaskNoticeCooldownInput {
  taskId: string;
  kind: string;
  /** 注入时钟（受控回归喂定值）；判定 `now - at < windowMs`。 */
  now: number;
  /** 窗口毫秒；`<=0` = 关（不合并）。 */
  windowMs: number;
  /** 既有的意图行（可多可少；本函数只看同 `(task_id, kind)` 的真发基线）。 */
  rows: readonly TaskNoticeCooldownRow[];
}

export interface TaskNoticeCooldownVerdict {
  /** `true` ⇒ 本次应跳过发送（调用方记 `suppressed=1` + `detail='task_cooldown'`）。 */
  suppress: boolean;
  /** `suppress=true` 时的原因词（`'task_cooldown'`）。 */
  reason?: string;
}

/**
 * 同 `(task_id, kind)` 短窗冷却判据（**纯函数**：不碰 DB、不读墙钟）。
 *
 * 何时**不**合并（都必须给出 `suppress:false`）：
 *   - 终态白名单 `FINAL_NOTICE_KINDS`（`task_completed`/`task_failed`/`awaiting_input`）——永不被合；
 *   - `windowMs <= 0`（或不有限）= 关；
 *   - 无 `taskId`（无法按任务归组）；
 *   - 无任何**真发基线**行（同 `task_id` + 同 `kind` + `suppressed=0` + `outcome` 不在
 *     `skipped/error` 且 `at` 有效）；
 *   - 最近真发基线在窗外（`now - at >= windowMs`）。
 *
 * 何时合并：同任务同类目、最近一次**真发**（`suppressed=0` 且非 `skipped/error`）在窗内
 * （`now - at < windowMs`）⇒ `suppress:true, reason:'task_cooldown'`。
 * 被合掉的行（`suppressed=1`）**不**刷新窗口；`skipped`/`error` 同样**不**刷新窗口。
 */
export function decideTaskNoticeCooldown(input: TaskNoticeCooldownInput): TaskNoticeCooldownVerdict {
  const taskId = String(input?.taskId ?? '');
  const kind = String(input?.kind ?? '');
  const now = Number(input?.now);
  const windowMs = Number(input?.windowMs);
  if (!taskId || !kind) return { suppress: false };
  if (FINAL_NOTICE_KINDS.includes(kind)) return { suppress: false };
  if (!Number.isFinite(windowMs) || windowMs <= 0) return { suppress: false };
  if (!Number.isFinite(now)) return { suppress: false };

  let last = -Infinity;
  for (const r of input.rows ?? []) {
    if (!r) continue;
    if (String(r.task_id ?? '') !== taskId) continue;
    if (String(r.kind ?? '') !== kind) continue;
    if (Number(r.suppressed ?? 0) !== 0) continue;
    const outcome = String(r.outcome ?? '');
    if (NOTICE_NON_WINDOW_OUTCOMES.includes(outcome)) continue;
    const at = Number(r.at);
    if (!Number.isFinite(at)) continue;
    if (at > last) last = at;
  }
  if (!Number.isFinite(last)) return { suppress: false };
  if (now - last < windowMs) return { suppress: true, reason: 'task_cooldown' };
  return { suppress: false };
}
