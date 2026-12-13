/**
 * zx_20261208_4 S3 接线层（维特根斯坦·意义即使用 / 管子·度量衡·一处真源）:
 * 把 `core/im-progress-push.ts` 的**纯判据**接到**既有 IM 发信路径**上，并保管"每个任务说到哪了"这本账。
 *
 * ## 为什么判据与接线分两个文件
 * 判据（`../im-progress-push.ts`）要能被受控回归**直接调真实现**（零 import、零 DB、零钟）；
 * 接线这半边要碰库（查任务名/状态）与日志，碰了就再也不能在 rr 里裸跑。分开后：
 *   判据有两侧标本钉住，接线只剩"取证据 → 问判据 → 发/记因"三步，一眼能审。
 *
 * ## 三条边界（都不许越过）
 *   · **不发网络、不新开出站端口**：真发仍走既有 `pushImNotify`（`deps.push` 注入，本模块不 import 它，
 *     也就**不会**与 `im/im-notify.ts` 形成引用环）。
 *   · **不改 `im-echo` 语义**：回执那一行仍由 `intentEcho` 一处出；本模块只管"阶段推送"，
 *     不碰回执、不碰撤销窗。
 *   · **超限只发一条汇总**：由判据给（`summary:true`），本模块照发，不自行再补一条。
 *
 * ## 账为什么在这个模块（而不是各调用点各存一份）
 * 上限是**单任务**的：如果开始、完成、失败三处各存一本账，各自都只有 1 条，
 * 「单任务至多 6 条」就永远不会生效（三个 1 加起来才是 3，谁也不知道彼此）。
 * 故账只此一本、按 `taskId` 键；`deps` 每次调用传入（不同调用点有不同发送口，但**账是同一本**）。
 *
 * ⚠ 账在**进程内存**里：重启即清零。这是**有意的诚实**——重启后不知道"说过没有"，
 *   就宁可再说一次（重复一条"已开跑"远好过整个任务一声不响）。不做持久化：
 *   为一本 6 条的账另建一张表＝第二个真源（P1）。
 */
import type { ImDb } from './im-db.js';
import { recordNotifyIntent } from './im-notify-log.js';
import { createLogger } from '../logger.js';
import {
  applyPush,
  emptyProgressState,
  PROGRESS_PUSH_KIND,
  PROGRESS_SKIP_LABEL,
  shouldPush,
  type ProgressEvidence,
  type ProgressSkipReason,
  type ProgressStage,
  type ProgressState,
  type ProgressVerdict,
} from '../im-progress-push.js';

const log = createLogger('im-progress-push');

/** 账的容量上限（防长跑进程里 Map 无界增长）。超了按插入序丢最早的一条——最早的最不可能再被问到。 */
const LEDGER_MAX_TASKS = 500;

/** 每个任务"说到哪了"的唯一一本账。 */
const ledger = new Map<string, ProgressState>();

/** 接线所需的**全部外部能力**（全部注入：回归可喂假实现，生产喂真库真发送）。 */
export interface ProgressPushDeps {
  /** 取账上证据（任务名 + 状态）。查不到/查失败 ⇒ 返回 `null`（判据据此**不推**并记因）。 */
  lookupEvidence(taskId: string): ProgressEvidence | null;
  /** 真发（生产＝`pushImNotify`；`kind` 由判据的 `PROGRESS_PUSH_KIND` 定）。失败不应抛给事件链。 */
  push(taskId: string, message: string, kind: string): void | Promise<void>;
  /** 没推时留痕（生产＝`wa_im_notify_log` 一行 `skipped` + 原因）。 */
  recordSkip?(taskId: string, stage: ProgressStage, reason: ProgressSkipReason, detail: string): void;
  /** 时钟注入口（缺省墙钟；回归喂定值）。 */
  now?(): number;
  /** 覆盖上限/节流窗（只为回归构造两侧标本；生产不传）。 */
  maxPerTask?: number;
  windowMs?: number;
}

/**
 * 走一次"阶段推送"。
 *
 * 返回判据的裁决（`push:false` 时带原因），**不抛**：
 * 推送是旁路，任何异常都只落日志，不阻断任务主流程（与 `pushImNotify` / `notifyFailure` 同口径）。
 *
 * `opts.message`：调用点**已有更完整的一句**时（如完成的智能摘要、失败的带因文案，
 * 都由 `buildTaskNotice` 一处出）用它——不为了"统一"把既有文案换成更短的一句。
 * 汇总句**不接受**覆盖（它是本模块自己的收口话）。
 */
export function pushTaskProgress(
  deps: ProgressPushDeps,
  taskId: string,
  stage: ProgressStage,
  detail = '',
  opts: { message?: string } = {},
): ProgressVerdict {
  const tid = String(taskId ?? '').trim();
  const now = deps.now?.() ?? Date.now();
  if (!tid) {
    return { push: false, reason: 'no_evidence', detail: 'empty_task_id' };
  }
  if (!deps.lookupEvidence) {
    // 接线漏了证据源 ⇒ 与"取不到"同样处置（不推），但这条是**接线缺陷**，必须留痕。
    log.error({ taskId: tid.slice(0, 8), stage }, '阶段推送缺少证据源，按证据缺失处置');
    return { push: false, reason: 'no_evidence', detail: 'deps_lookup_missing' };
  }
  let evidence: ProgressEvidence | null = null;
  try {
    evidence = deps.lookupEvidence(tid);
  } catch (err) {
    evidence = null;
    log.warn({ taskId: tid.slice(0, 8), stage, error: (err as Error)?.message || String(err) }, '取任务证据失败，按证据缺失处置');
  }

  const state = ledger.get(tid) ?? emptyProgressState();
  const verdict = shouldPush(
    { stage, now, evidence, detail, state },
    { maxPerTask: deps.maxPerTask, windowMs: deps.windowMs },
  );

  if (!verdict.push) {
    try {
      deps.recordSkip?.(tid, stage, verdict.reason, verdict.detail);
    } catch (err) {
      log.warn({ taskId: tid.slice(0, 8), stage, error: (err as Error)?.message || String(err) }, '阶段推送跳过原因未入账');
    }
    log.info(
      { taskId: tid.slice(0, 8), stage, outcome: 'skipped', reason: verdict.reason, detail: verdict.detail, said: PROGRESS_SKIP_LABEL[verdict.reason] },
      '阶段推送跳过',
    );
    return verdict;
  }

  const message = verdict.summary ? verdict.message : (opts.message || verdict.message);
  ledger.set(tid, applyPush(state, verdict, now));
  if (ledger.size > LEDGER_MAX_TASKS) {
    const oldest = ledger.keys().next().value;
    if (oldest !== undefined) ledger.delete(oldest);
  }

  try {
    const sent = deps.push(tid, message, PROGRESS_PUSH_KIND[stage] ?? 'progress');
    void Promise.resolve(sent).catch((err: unknown) => {
      log.error(
        { taskId: tid.slice(0, 8), stage, outcome: 'error', error: (err as Error)?.message || String(err) },
        '阶段推送发送失败（账已记，不重试——补发由 outbox 一条路负责）',
      );
    });
  } catch (err) {
    log.error(
      { taskId: tid.slice(0, 8), stage, outcome: 'error', error: (err as Error)?.message || String(err) },
      '阶段推送发送异常',
    );
  }
  return verdict;
}

/**
 * 生产用 deps：证据取 `wa_tasks`（任务名 + 状态），skip 记 `wa_im_notify_log` 一行 `skipped`。
 *
 * 只要求 `ImDb` 的最小面（`prepare().get`）——受控回归可用 `node:sqlite` 或假库直跑。
 */
export function dbProgressPushDeps(
  db: ImDb,
  push: ProgressPushDeps['push'],
  extra: { now?: () => number; maxPerTask?: number; windowMs?: number } = {},
): ProgressPushDeps {
  return {
    lookupEvidence(taskId: string): ProgressEvidence | null {
      const row = db
        .prepare('SELECT title, status FROM wa_tasks WHERE id = ?')
        .get(taskId) as { title?: string | null; status?: string | null } | undefined;
      if (!row) return null;
      return { title: row.title ?? '', status: row.status ?? '' };
    },
    push,
    recordSkip(taskId: string, stage: ProgressStage, reason: ProgressSkipReason, detail: string): void {
      let projectId = '';
      try {
        const row = db
          .prepare('SELECT project_id FROM wa_tasks WHERE id = ?')
          .get(taskId) as { project_id?: string | null } | undefined;
        projectId = String(row?.project_id ?? '');
      } catch {
        /* 取项目失败只影响归组，不影响"为什么没推"这条事实 */
      }
      recordNotifyIntent(db, {
        projectId,
        taskId,
        kind: PROGRESS_PUSH_KIND[stage] ?? 'progress',
        outcome: 'skipped',
        // 一行里三样都留：阶段、原因码、人话标签（+ 判据给的细节）——事后不必再拼一遍。
        detail: `progress:${stage}:${reason}:${PROGRESS_SKIP_LABEL[reason]}${detail ? `(${detail})` : ''}`,
      });
    },
    now: extra.now,
    maxPerTask: extra.maxPerTask,
    windowMs: extra.windowMs,
  };
}

/** 受控回归用：清账（每个标本从头开始）。生产**不调用**。 */
export function __resetProgressPushLedger(): void {
  ledger.clear();
}

/** 受控回归用：读某任务的账（断言上限/去重/节流都靠它，不靠日志猜）。 */
export function progressPushLedgerOf(taskId: string): ProgressState | undefined {
  return ledger.get(taskId);
}
