/**
 * zx_20261208_4 S3（《周易》·「几者动之微」/ 维特根斯坦·意义即使用 / 艾宾浩斯·遗忘曲线 / P4 阶段而非流）:
 * IM **阶段推送**的判据一处真源——"从被问才答，到跃迁才说"。
 *
 * ## 病根（方案 §1.4 / §5 S3）
 * IM 侧只在**被问**时才回话：任务**开跑**这一跃迁一声不响，用户离开电脑后不知道"它动没动"，
 * 只能反复追问——既花用户的时间，也花 token。而既有的三条通知路各写一份"什么时候说"：
 *   `index.pushImCompletion`（完成/超长进度）、`task-terminal.notifyFailure`（失败）、
 *   `im/im-notify.markPauseNeeded`（需介入），谁也没有"**该不该说、说过没有、说得太多没有**"的统一判据。
 *
 * ## 本模块只回答三件事（**不 IO、不发网络、不读钟**：`now` 由调用方传入）
 *   ① `shouldPush`     —— 这条跃迁该不该说；
 *   ② `renderProgress` —— 说哪一句（每句带任务名与真状态，不给形容词）；
 *   ③ `shouldThrottle` —— 距上次推送是否还在节流窗内（只压最便宜的那一类：`started`）。
 *
 * ## 三条纪律
 *   · **只推四类跃迁**：开始 / 需你确认 / 完成 / 失败。中间日志、token 流一律不推（P4：阶段而非流）。
 *   · **同一事实不说两遍**：去重键是 `stage|detail`。同一段因由重复到达（失败的"两跳"、完成的重复入队）
 *     只推一次；但"续跑→再完成"是不同的 `detail`（run 身份），**照推**——那是本仓主形态，
 *     按阶段笼统去重会把它静默吞掉（§5 S1 已有的账）。
 *   · **上限与节流**：单任务至多 `MAX_PUSH_PER_TASK` 条；超限**只发一条汇总**，并如实说
 *     "后续不再逐条推送"（P6：不假装、不静默）。
 *
 * ⚠ 本文件**零 import**（同 `im-echo.ts` / `attachment-kinds.ts` 范式）：受控回归直引真实现，
 *   不需要 DB、不需要 electron、不需要墙钟。接线在 `core/im/progress-push.ts`。
 */

// ───────────────────────── 常量（可读、带出处） ─────────────────────────

/**
 * 单任务推送上限 **6 条**。
 *
 * 依据（不是拍脑袋）：一个任务的四类跃迁里最坏情况是「开始 1 + 需你确认 1 + 完成 1 = 3」，
 * 留一倍余量给"确认来回几次 / 失败后修复再完成"，正好 6。超过 6 条时用户读到的已经不是
 * "进展"，而是**噪声**——那时该发一条汇总（`renderSummary`）并如实说明后续不再逐条推。
 * 调大之前请先想清楚：每多一条，用户就要多花一次"这是不是新事"的判断成本（P4）。
 */
export const MAX_PUSH_PER_TASK = 6;

/**
 * 节流窗 **90 秒**。同一任务的两次推送间隔小于它 ⇒ 后一条**在窗内**。
 *
 * 依据：与 `im-notify.ts` 既有的 `PAUSE_NOTIFY_COOLDOWN_MS = 90_000` **同尺**——那边已经用 90s
 * 当"同一件事别连着说两遍"的门槛，这里不另立第二个数（一处口径）。
 * ⚠ 只压 `started`（见 `shouldThrottle`）：结果与"需你确认"是用户**非知道不可**的两类，
 * 被节流压掉等于"事情黄了但你十天后再知道"。
 */
export const PUSH_MIN_INTERVAL_MS = 90_000;

/** 任务名回显上限（字符）。超了截断并明说"…"，不给整段标题淹掉正文。 */
export const PROGRESS_SUBJECT_MAX = 48;

/** 因由回显上限（字符）。失败原因常常很长，IM 一句里塞不下。 */
export const PROGRESS_DETAIL_MAX = 120;

// ───────────────────────── 四类跃迁 ─────────────────────────

/** 只这四类值得打扰用户。其余（中间日志、token 流、工具调用）**不在本词表内 ⇒ 一律不推**。 */
export type ProgressStage = 'started' | 'need_confirm' | 'completed' | 'failed';

/** 四类跃迁的枚举（顺序＝用户读到的自然次序）。 */
export const PROGRESS_STAGES: readonly ProgressStage[] = ['started', 'need_confirm', 'completed', 'failed'];

/** 阶段 → 面向用户的短标签（汇总句与日志共用这一份，勿手抄第二份）。 */
export const STAGE_LABEL: Readonly<Record<ProgressStage, string>> = {
  started: '已开跑',
  need_confirm: '需你确认',
  completed: '已完成',
  failed: '失败',
};

/**
 * 阶段 → 底层 IM 通知 `kind`。
 *
 * **刻意沿用既有 kind**（`pause_needed` / `notification` / `task_failed`）：`kind` 是
 * `wa_im_notify_log` 的聚并键（`IM_AGG_KINDS` 只含 `task_failed`）与补发账的分类列，
 * 换一套新 kind 等于让"任务失败"这条不再进既有的 5 分钟聚并窗——那是**改了语义**，
 * 不是本里程碑要干的事。只有全新的"开始"给一个新 kind。
 */
export const PROGRESS_PUSH_KIND: Readonly<Record<ProgressStage, string>> = {
  started: 'progress_started',
  need_confirm: 'pause_needed',
  completed: 'notification',
  failed: 'task_failed',
};

// ───────────────────────── 账（调用方持有，本模块只做纯变换） ─────────────────────────

/** 一个任务的推送账。**由调用方持有**（本模块不存状态，回归才能逐个标本隔离）。 */
export interface ProgressState {
  /** 已推过的去重键（`stage|detail`）。 */
  seen: readonly string[];
  /** 已真发出去的**逐条**条数（汇总不计入，汇总本身不是"进展"）。 */
  count: number;
  /** 上次真发时刻（毫秒）；`0` = 从未推过。 */
  lastPushedAt: number;
  /** 超限汇总是否已发（发过就不再发第二次）。 */
  summarized: boolean;
}

export function emptyProgressState(): ProgressState {
  return { seen: [], count: 0, lastPushedAt: 0, summarized: false };
}

/** 不发的原因——**四类之外全覆盖**，每类都给用户/日志一句能懂的话。 */
export type ProgressSkipReason =
  | 'stage_not_pushable'
  | 'no_evidence'
  | 'same_stage'
  | 'throttled'
  | 'limit_reached';

/** 不发原因 → 短标签（日志/意图账共用一处）。 */
export const PROGRESS_SKIP_LABEL: Readonly<Record<ProgressSkipReason, string>> = {
  stage_not_pushable: '不属四类跃迁',
  no_evidence: '拿不到任务名或状态',
  same_stage: '同一事实已推过',
  throttled: '节流窗内',
  limit_reached: '已达单任务推送上限',
};

// ───────────────────────── 输入 / 判定 ─────────────────────────

/**
 * 证据：推送前必须**从账上取到**的两样东西。
 *
 * 为什么必须有证据才推（P6 诚实）：拿不到任务名与状态时，"推一句"只能靠猜——猜错的任务名
 * 比不推更糟（用户会去改错的活）。故取不到 ⇒ **不推**并记下原因。
 */
export interface ProgressEvidence {
  title?: string | null;
  status?: string | null;
}

export interface ProgressInput {
  stage: ProgressStage;
  /** 当前时刻（毫秒）。**由调用方给**——判据不读墙钟。 */
  now: number;
  /** 账上证据；`null` = 查库失败/任务不在了。 */
  evidence?: ProgressEvidence | null;
  /**
   * 因由/身份：失败原因、需确认的问题、完成的 run 身份。**参与去重键**——
   * 同一阶段不同因由是**新事实**（续跑→再完成），同一阶段同一因由是**重放**。
   */
  detail?: string | null;
  state?: ProgressState;
}

export type ProgressVerdict =
  | { push: true; key: string; message: string; summary: boolean }
  | { push: false; reason: ProgressSkipReason; detail: string };

/** 去重键：`stage|detail`。导出让回归能按同一个口径构造标本（不手抄拼接）。 */
export function progressKey(stage: ProgressStage, detail?: string | null): string {
  return `${stage}|${String(detail ?? '').trim()}`;
}

/**
 * 距上次推送是否还在节流窗内。
 *
 * **只压 `started`**：它是"过程信号"里最便宜的一条（用户真正关心的是"要不要我动手"与"结果"）。
 * 终态（`completed` / `failed`）与 `need_confirm` **永不节流**——被压掉就是"事情黄了你晚点才知道"，
 * 那不是不打扰，是不负责。
 */
export function shouldThrottle(
  state: ProgressState,
  stage: ProgressStage,
  now: number,
  windowMs = PUSH_MIN_INTERVAL_MS,
): boolean {
  if (stage !== 'started') return false;
  if (!(state.lastPushedAt > 0)) return false;
  const age = Number(now) - state.lastPushedAt;
  if (!Number.isFinite(age)) return false;
  return age >= 0 && age < windowMs;
}

/**
 * 这条跃迁该不该说。
 *
 * 判定次序（**有讲究，别乱调**）：
 *   ① 阶段在四类之内；② 证据齐（任务名 + 状态）；
 *   ③ **同一事实没说过**（`stage|detail` 已推过 ⇒ 不说）；
 *   ④ 已达上限 ⇒ 若还没发过汇总：**改发一条汇总**（`push:true, summary:true`）；已发过 ⇒ 不说；
 *   ⑤ 节流窗内（只对 `started`）⇒ 不说；
 *   ⑥ 其余 ⇒ 说。
 *
 * ④ 放在 ⑤ 之前：汇总本身是"最后一次说话"，不该被节流窗再压一条。
 */
export function shouldPush(
  input: ProgressInput,
  opts: { maxPerTask?: number; windowMs?: number } = {},
): ProgressVerdict {
  const stage = input.stage;
  if (!PROGRESS_STAGES.includes(stage)) {
    return { push: false, reason: 'stage_not_pushable', detail: `stage=${String(stage)}` };
  }

  // ② 证据齐不齐——拿不到就如实不推（不猜任务名、不编状态）。
  const ev = input.evidence;
  const title = String(ev?.title ?? '').trim();
  const status = String(ev?.status ?? '').trim();
  if (!ev) return { push: false, reason: 'no_evidence', detail: 'task_row_missing' };
  if (!title) return { push: false, reason: 'no_evidence', detail: 'title_missing' };
  if (!status) return { push: false, reason: 'no_evidence', detail: 'status_unavailable' };

  const state = input.state ?? emptyProgressState();
  const key = progressKey(stage, input.detail);

  // ③ 同一事实不说两遍（含"失败的因由相同"这类双跳重放）。
  if (state.seen.includes(key)) {
    return { push: false, reason: 'same_stage', detail: `key=${key}` };
  }

  // ④ 上限：还能说话就换成一条汇总（P6：超限也要说一声，不是静默闭嘴）。
  const max = opts.maxPerTask ?? MAX_PUSH_PER_TASK;
  if (state.count >= max) {
    if (!state.summarized) {
      return { push: true, key: `${key}#summary`, message: renderSummary(state, max), summary: true };
    }
    return { push: false, reason: 'limit_reached', detail: `count=${state.count} max=${max}` };
  }

  // ⑤ 节流（只压 started）。
  if (shouldThrottle(state, stage, input.now, opts.windowMs)) {
    const age = Math.max(0, Number(input.now) - state.lastPushedAt);
    return {
      push: false,
      reason: 'throttled',
      detail: `age=${age}ms window=${opts.windowMs ?? PUSH_MIN_INTERVAL_MS}ms`,
    };
  }

  // ⑥ 说。
  return { push: true, key, message: renderProgress(input), summary: false };
}

/**
 * 推出去之后的新账（**纯变换**，返回新对象，不改入参）。
 *
 * 汇总**不占逐条额度**（`count` 不加）：否则"第 7 条"会被记成进展，而它其实只是收口句。
 */
export function applyPush(
  state: ProgressState,
  verdict: { key: string; summary: boolean },
  now: number,
): ProgressState {
  return {
    seen: [...state.seen, verdict.key],
    count: verdict.summary ? state.count : state.count + 1,
    lastPushedAt: Number(now),
    summarized: state.summarized || verdict.summary,
  };
}

// ───────────────────────── 说哪一句 ─────────────────────────

/** 短串截断：超限截到上限并加"…"（不静默丢尾巴，也不让尾巴淹掉正文）。 */
function clip(s: string | null | undefined, max: number): string {
  const t = String(s ?? '').replace(/\s+/g, ' ').trim();
  if (t.length <= max) return t;
  return `${t.slice(0, max)}…`;
}

/** 任务名回显：取不到就**如实说取不到**（不编"任务 ab12cd"这种假名）。 */
function subjectOf(evidence: ProgressEvidence | null | undefined): string {
  const t = clip(evidence?.title, PROGRESS_SUBJECT_MAX);
  return t ? `「${t}」` : '（任务名未取到）';
}

/**
 * 这条跃迁说哪一句。
 *
 * 四句各自只说一件事：**开跑了 / 要你动手 / 成了 / 没成**。不带形容词、不带内部词（"stage"、
 * "run_id" 一律不出现），因为读它的人是在手机上、可能刚被吵醒（霍普金斯·可测量：给事不给形容词）。
 */
export function renderProgress(input: ProgressInput): string {
  const who = subjectOf(input.evidence);
  const detail = clip(input.detail, PROGRESS_DETAIL_MAX);
  switch (input.stage) {
    case 'started':
      return `▶ 已开跑：${who}`;
    case 'need_confirm':
      return detail ? `⏸ 需你确认：${who}——${detail}` : `⏸ 需你确认：${who}`;
    case 'completed':
      return detail ? `✅ 已完成：${who}——${detail}` : `✅ 已完成：${who}`;
    case 'failed':
      return detail ? `❌ 失败：${who}——${detail}` : `❌ 失败：${who}`;
    default:
      // 类型上不可达；运行时被喂了别的值也不编一句话出来（由 shouldPush 先拦）。
      return `${who}`;
  }
}

/**
 * 超限汇总那一句：**先认账再收口**——已经推了几条、上限几条、之后不再逐条推、
 * 已经说过哪几类、去哪里看进展。四件事缺一件用户就要猜。
 */
export function renderSummary(state: ProgressState, max = MAX_PUSH_PER_TASK): string {
  const said = [...new Set(state.seen.map((k) => k.split('|')[0] ?? ''))]
    .filter((s): s is ProgressStage => (PROGRESS_STAGES as readonly string[]).includes(s))
    .map((s) => STAGE_LABEL[s]);
  const tail = said.length > 0 ? `已说过：${said.join(' · ')}。` : '';
  return `📮 本任务已推 ${state.count} 条阶段消息（上限 ${max} 条），后续不再逐条推送；${tail}进展请到任务详情查看。`;
}
