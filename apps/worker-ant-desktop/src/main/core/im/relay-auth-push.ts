/**
 * zx_20261218_14 S5：**跨机派单待确认 → 发一条 IM 通知给本机管理员**（仿 `device-auth-push.ts`）。
 *
 * 三条纪律：
 *   ① 同一 `requestId + stage` 只推 1 条（内存去重 24h；一次派单不会每跳心跳都刷）；
 *   ② 1.5 秒聚合窗口：一次多单合并成一条；最多列 5 条，其余引导「待接单」；
 *   ③ 旁路不阻断：推送失败只记日志，不影响审批/任务流程。
 * ⚠ 零 electron；计时器可注入（rr 不依赖墙钟）。
 */
import { createLogger } from '../logger.js';

const log = createLogger('im-relay-auth');

export const RELAY_AUTH_PUSH_WINDOW_MS = 1500;
export const RELAY_AUTH_PUSH_LIMIT = 5;
const DEDUP_TTL_MS = 24 * 60 * 60_000;

export interface RelayPendingNotice {
  requestId: string;
  stage: 'accept' | 'clarify' | 'complete';
  title?: string;
  summary?: string;
  question?: string;
  category?: string;
  requesterKeyPrefix?: string;
}

export interface RelayAuthPushDeps {
  /** 真发（生产＝`pushImOwnerNotice`）；失败由本模块记录，不抛给流程。 */
  push(message: string, kind: string): Promise<void>;
  setTimer?: (fn: () => void, ms: number) => { unref?: () => void; cancel?: () => void };
  now?: () => number;
  windowMs?: number;
  limit?: number;
  onError?: (err: unknown) => void;
}

export interface RelayAuthPusherHandle {
  onPending(e: RelayPendingNotice): void;
  flush(): void;
}

const shortCode = (id: string): string => String(id ?? '').slice(0, 8);

function lineOf(e: RelayPendingNotice): string {
  const sc = shortCode(e.requestId);
  const title = (e.title || e.summary || '').trim().slice(0, 40);
  const from = e.requesterKeyPrefix ? ` · 来自 ${e.requesterKeyPrefix}` : '';
  if (e.stage === 'accept') {
    return `· 「${title || '跨机任务'}」${from}（码 ${sc}）：回复「接单 ${sc}」接受（可接一个空格再附补充说明），或「拒单 ${sc}」拒绝`;
  }
  if (e.stage === 'clarify') {
    return `· 派单「${title || '跨机任务'}」执行中提问（码 ${sc}）：${(e.question || '（未附问题）').slice(0, 120)} —— 回复「回单 ${sc} <答复>」`;
  }
  return `· 派单「${title || '跨机任务'}」已完成待确认（码 ${sc}）：${(e.summary || '（无摘要）').slice(0, 80)} —— 回复「交单 ${sc}」通过，或「退回 ${sc} [理由]」`;
}

/** 聚合消息文案（唯一真源；rr 直跑断言）。 */
export function buildRelayPendingNotice(items: ReadonlyArray<RelayPendingNotice>, limit = RELAY_AUTH_PUSH_LIMIT): string {
  const lines = ['🔔 有跨机派单待你确认：'];
  for (const e of items.slice(0, limit)) lines.push(lineOf(e));
  if (items.length > limit) lines.push(`…还有 ${items.length - limit} 条，回复「待接单」查看全部。`);
  lines.push('回复「待接单」可随时查看清单。');
  return lines.join('\n');
}

export function createRelayAuthPusher(deps: RelayAuthPushDeps): RelayAuthPusherHandle {
  const windowMs = deps.windowMs ?? RELAY_AUTH_PUSH_WINDOW_MS;
  const limit = deps.limit ?? RELAY_AUTH_PUSH_LIMIT;
  const now = deps.now ?? (() => Date.now());
  const onError = deps.onError ?? ((err: unknown) => log.error({ kind: 'relay_pending', outcome: 'error', error: (err as Error)?.message || String(err) }, '跨机派单通知推送失败'));
  const setTimer = deps.setTimer ?? ((fn: () => void, ms: number) => {
    const t = setTimeout(fn, ms);
    t.unref?.();
    return { cancel: () => clearTimeout(t) };
  });
  const seen = new Map<string, number>();
  let buffer: RelayPendingNotice[] = [];
  let timer: { unref?: () => void; cancel?: () => void } | null = null;

  const prune = (): void => {
    const cutoff = now() - DEDUP_TTL_MS;
    for (const [k, ts] of seen) if (ts < cutoff) seen.delete(k);
  };

  const flush = (): void => {
    if (timer?.cancel) timer.cancel();
    timer = null;
    const batch = buffer;
    buffer = [];
    if (batch.length === 0) return;
    void deps.push(buildRelayPendingNotice(batch, limit), 'relay_pending_admin').catch(onError);
  };

  return {
    onPending(e) {
      if (!e || !e.requestId) return;
      prune();
      const key = `${e.requestId}:${e.stage}`;
      if (seen.has(key)) return;
      seen.set(key, now());
      buffer.push(e);
      if (!timer) timer = setTimer(flush, windowMs);
    },
    flush,
  };
}
