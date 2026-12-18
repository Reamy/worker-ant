/**
 * IM **通知意图账**（zx_20261012_2 批五 M5）——"这次到底有没有尝试通知、被聚并了几条"的唯一可写账。
 *
 * ## 为什么必须另立一本账（不是抄 `im-outbox` 一份）
 *
 * 真实发送走 `pushImNotify` → 发送真源 `core/im/im-send.ts`（zx_20261106_1 M1 起**静态**引用）。
 * 受控回归跑在 node 里、没有 electron ⇒ 适配器注册表为空，发送会以"渠道适配器未运行"失败——
 * 但**意图**这条事实仍必须落在一本**不依赖 electron** 的表上：`wa_im_notify_log` 记的是
 * "**决定要发**"这一刻。三本账各司其职——意图账（本表，判"有没有想过发"）／
 * `wa_im_outbox`（判"发了没成、待补"）／`wa_im_conversations`（判"真送到"）。
 *
 * ## 结果列（zx_20261106_1 M1）
 *
 * 单行表达「意图 → 结果」：`outcome` ∈ `NOTIFY_OUTCOMES`，`detail` 记原因/目标数。
 * 旧库无此二列时**降级写旧形状**（不因缺列丢通知），旧夹具照常可跑。
 *
 * ## 聚并语义（治的是"一次失败两条通知"）
 *
 * 同一 `(project_id, kind)` 在 `IM_FAIL_AGG_WINDOW_MS` 窗口内至多**真发一条**；其间的计入 `suppressed=1`。
 * 窗口基线是**最近一条真发**（`suppressed = 0`）那行的 `at`——被聚并的行**不**刷新窗口。
 * **没发出去的那次（`skipped`/`error`）不得占用/刷新窗口**：否则一次"无目标可投"就能把
 * 下一次真能送达的失败通知挡在门外。
 */
import crypto from 'node:crypto';
import type { ImDb } from './im-db.js';
import { createLogger } from '../logger.js';
// zx_20261218_12 S5「IM 通知少而准」：任务级短窗冷却的**纯判据**（零 DB、零钟）与窗口键真源。
//   `decideTaskNoticeCooldown` 只管判；本文件负责取行（既有 `wa_im_notify_log`）与落账。
import {
  decideTaskNoticeCooldown,
  parseTaskNoticeCooldownMs,
  NOTICE_NON_WINDOW_OUTCOMES,
  TASK_NOTICE_COOLDOWN_SETTING_KEY,
  TASK_NOTICE_COOLDOWN_DEFAULT_MS,
  type TaskNoticeCooldownRow,
} from './task-notice-format.js';

const log = createLogger('im-notify-log');

/** 聚并窗口：同项目同类型此窗内至多真发一条。 */
export const IM_FAIL_AGG_WINDOW_MS = 5 * 60_000;

/**
 * 参与聚并的类目。其余类目照样入账（留痕），但 `suppressed` 恒 0。
 *
 * zx_20261214_4 S3：把 `model_degrade`（降级选型）与 `admin_notify`（策略通知）也纳入聚并——
 * 故障期同项目 5 分钟窗至多真发一条，其余入账 `suppressed=1`（只降噪，不改发送路径/outbox）。
 * `task_failed` 既有语义零回归（`skipped`/`error` 仍不占用窗口，见 `NON_WINDOW_OUTCOMES`）。
 */
export const IM_AGG_KINDS: readonly string[] = ['task_failed', 'model_degrade', 'admin_notify'];

/** 一条通知意图的**结果**词表（一处真源；renderer/查询按此展示）。 */
export const NOTIFY_OUTCOMES = ['intent', 'sent', 'skipped', 'suppressed', 'error'] as const;
export type NotifyOutcome = (typeof NOTIFY_OUTCOMES)[number];

/**
 * 不占用失败聚并窗口的结果——"没发出去"不等于"发过"。
 * zx_20261218_12 S5：词表收到 `task-notice-format.ts` 的 `NOTICE_NON_WINDOW_OUTCOMES` 一处真源，
 * 项目级聚并与任务级冷却**同一把尺**（`skipped`/`error` 两边都不刷新窗口）。
 */
const NON_WINDOW_OUTCOMES: readonly NotifyOutcome[] = NOTICE_NON_WINDOW_OUTCOMES as readonly NotifyOutcome[];

export interface NotifyIntent {
  projectId?: string | null;
  taskId?: string;
  kind: string;
  /** 注入时钟（受控回归可喂定值）；缺省取墙钟毫秒。窗口与此同基准。 */
  now?: number;
  /** 登记时的结果（缺省 `intent`；无目标等"根本没发"的情形直接记 `skipped`）。 */
  outcome?: NotifyOutcome;
  /** 结果原因/目标数（人读，不记通知正文）。 */
  detail?: string;
  /**
   * zx_20261218_12 S5：任务级短窗冷却窗口（毫秒）。`0` = 关。
   * 调用方（`pushImNotify`）读 `im.task_notice_cooldown_ms` 后传入；缺省走 `readTaskNoticeCooldownMs`。
   */
  windowMs?: number;
}

/**
 * 读「同任务非终态短窗冷却」窗口（毫秒）——键 `im.task_notice_cooldown_ms`（一处真源）。
 *
 * 缺省/读不到/坏值 ⇒ `TASK_NOTICE_COOLDOWN_DEFAULT_MS`（120000）；`0` ⇒ 关。
 * `pushImNotify` 传 setting 走这一口（也可直接传 `windowMs` 给 `recordNotifyIntent`）。
 */
export function readTaskNoticeCooldownMs(db: ImDb): number {
  try {
    const r = db.prepare('SELECT value FROM wa_settings WHERE key = ?').get(TASK_NOTICE_COOLDOWN_SETTING_KEY) as
      | { value?: string }
      | undefined;
    return parseTaskNoticeCooldownMs(r?.value);
  } catch {
    return TASK_NOTICE_COOLDOWN_DEFAULT_MS;
  }
}

function shortId(id: string): string {
  return id ? id.slice(0, 8) : '';
}

/**
 * 登记一次"决定要发"的通知意图，并回答**本次是否被聚并**。
 *
 * 返回 `{ suppressed: true, id, reason }` ⇒ 调用方应**跳过发送**；
 * `false` ⇒ 应继续发送（发送完成后用 `finishNotifyIntent` 回填结果）。
 * 表缺席/缺列（老库、旧夹具）⇒ 退化为 `{ suppressed: false, id: null }`（不聚并照发，绝不因记账失败吞通知）。
 *
 * zx_20261218_12 S5：在项目级聚并（`IM_AGG_KINDS` × 5min，`reason='agg_window'`）之外，
 * 增加按 `(task_id, kind)` 的任务级短窗冷却（纯判据 `decideTaskNoticeCooldown`，
 * `reason='task_cooldown'`；窗口 `windowMs` 缺省读 `im.task_notice_cooldown_ms`，`0`=关）。
 * 被合掉的行照样**落一行** `wa_im_notify_log`（`suppressed=1`），不静默吞。
 * 终态白名单 `FINAL_NOTICE_KINDS` 永不被任务级冷却合掉；当前结果本身是 `skipped`/`error`
 * （没真正发出去）也不进冷却判断——它不占用窗口。
 */
export function recordNotifyIntent(
  db: ImDb,
  intent: NotifyIntent,
): { suppressed: boolean; id: string | null; reason?: string } {
  const now = intent.now ?? Date.now();
  const projectId = intent.projectId ?? '';
  const taskId = intent.taskId ?? '';
  const { kind } = intent;
  const outcome: NotifyOutcome = intent.outcome ?? 'intent';
  const detail = intent.detail ?? '';
  try {
    let suppressed = false;
    /** 被合掉的原因词：调用方据此写 `detail`（`agg_window` / `task_cooldown` 区分记因）。 */
    let reason: string | undefined;
    if (IM_AGG_KINDS.includes(kind)) {
      // 缺列（旧库/旧夹具）时回退到旧查询——不能因本列缺失把整条通知吞掉。
      try {
        const last = db
          .prepare(`SELECT at FROM wa_im_notify_log WHERE project_id = ? AND kind = ? AND suppressed = 0 AND COALESCE(outcome, '') NOT IN (${NON_WINDOW_OUTCOMES.map(() => '?').join(',')}) ORDER BY at DESC LIMIT 1`)
          .get(projectId, kind, ...NON_WINDOW_OUTCOMES) as { at?: number } | undefined;
        if (last && typeof last.at === 'number' && now - last.at < IM_FAIL_AGG_WINDOW_MS) suppressed = true;
      } catch {
        const last = db
          .prepare('SELECT at FROM wa_im_notify_log WHERE project_id = ? AND kind = ? AND suppressed = 0 ORDER BY at DESC LIMIT 1')
          .get(projectId, kind) as { at?: number } | undefined;
        if (last && typeof last.at === 'number' && now - last.at < IM_FAIL_AGG_WINDOW_MS) suppressed = true;
      }
      if (suppressed) reason = 'agg_window';
    }
    // zx_20261218_12 S5：任务级 `(task_id, kind)` 短窗冷却——既有项目级聚并**之后**再判，
    //   不替换、不弱化既有语义；纯判据不碰 DB，这里只取同任务同类的既有意图行喂它。
    if (!suppressed && taskId && outcome !== 'skipped' && outcome !== 'error') {
      const windowMs = intent.windowMs ?? readTaskNoticeCooldownMs(db);
      if (Number.isFinite(windowMs) && windowMs > 0) {
        let rows: TaskNoticeCooldownRow[] = [];
        try {
          rows = db
            .prepare('SELECT task_id, kind, suppressed, outcome, at FROM wa_im_notify_log WHERE task_id = ? AND kind = ? ORDER BY at DESC LIMIT 50')
            .all(taskId, kind) as TaskNoticeCooldownRow[];
        } catch {
          // 旧库无 outcome 列：降级只取旧形状列（缺列不吞通知）。
          rows = db
            .prepare('SELECT task_id, kind, suppressed, at FROM wa_im_notify_log WHERE task_id = ? AND kind = ? ORDER BY at DESC LIMIT 50')
            .all(taskId, kind) as TaskNoticeCooldownRow[];
        }
        const verdict = decideTaskNoticeCooldown({ taskId, kind, now, windowMs, rows });
        if (verdict.suppress) {
          suppressed = true;
          reason = verdict.reason ?? 'task_cooldown';
        }
      }
    }
    const id = crypto.randomUUID();
    try {
      db.prepare('INSERT INTO wa_im_notify_log (id, project_id, task_id, kind, suppressed, outcome, detail, at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)').run(
        id,
        projectId,
        taskId,
        kind,
        suppressed ? 1 : 0,
        outcome,
        detail,
        now,
      );
    } catch {
      // 旧库/旧夹具没有 outcome/detail 两列：降级写旧形状，**不丢这条意图**。
      db.prepare('INSERT INTO wa_im_notify_log (id, project_id, task_id, kind, suppressed, at) VALUES (?, ?, ?, ?, ?, ?)').run(
        id,
        projectId,
        taskId,
        kind,
        suppressed ? 1 : 0,
        now,
      );
    }
    return suppressed ? { suppressed, id, ...(reason ? { reason } : {}) } : { suppressed, id };
  } catch (err) {
    // zx_20261106_1 M1（私人语言 → 公共账）: 记账失败**不再无声**——按天日志留一行，仍不阻断通知。
    log.error({ taskId: shortId(taskId), kind, outcome, error: (err as Error).message || String(err) }, '通知意图记账失败');
    return { suppressed: false, id: null };
  }
}

/** 发送完成后回填结果。`id === null`（记账失败/旧库降级）时无事可做；失败只记日志。 */
export function finishNotifyIntent(db: ImDb, id: string | null, outcome: NotifyOutcome, detail?: string): void {
  if (!id) return;
  try {
    db.prepare('UPDATE wa_im_notify_log SET outcome = ?, detail = ? WHERE id = ?').run(outcome, detail ?? '', id);
  } catch (err) {
    log.error({ outcome, error: (err as Error).message || String(err) }, '通知意图结果回填失败');
  }
}
