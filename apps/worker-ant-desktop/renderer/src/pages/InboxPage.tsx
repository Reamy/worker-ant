/**
 * zx_20261104_3 M3「联」（维特根斯坦·意义即使用 / 道德经·不出户知天下）:
 * **授权台一屏**——待接入终端 / 待授权设备 / 待答跨机问题，就地办完，不必翻三页。
 *
 * 三条纪律：
 *  ① **看得见 ≠ 办得到**：锁档时仍如实列出待办（"有事等我"是事实），只在动作旁给升级说明——
 *     与主进程写口各自的 Team 闸同一判据（页面不自行推导档位）。
 *  ② **短码原样上屏**：终端核对码 / 设备码 / 单号短码都可直接复制，与 IM「授权待办」互认。
 *  ③ **数据同源**：`approval:inbox` 与 IM 授权台同一份 `buildApprovalInbox`；事件驱动刷新 + 15s 兜底。
 */
// zx_20261128_3 P2（UI-3）：卡片/分段统一走共用原语。
import { Section } from '../components/ui/Card';
import { useEffect, useState } from 'react';
// zx_20261204_10 S5：与 Dashboard 共用的反例输入（唯一校验文案）。
import { ProposalCounterInput } from '../components/task/ProposalCounterInput';
import { useNavigate } from 'react-router-dom';
import { Inbox, RefreshCw, ShieldAlert } from 'lucide-react';
import {
  approvalApi,
  external,
  devices,
  nodes,
  knowledge as knowledgeApi,
  packs,
  positions as positionsApi,
  admin,
  type ApprovalActionGate,
} from '../lib/ipc';
// zx_20261121_3 M3「用·门」：知识待办的形状取 main 真源（仅类型，打包期擦除）。
import type { InboxGroup, KnowledgeInbox } from '../../../src/main/core/knowledge-inbox.js';
import { confirmDialog } from '../lib/dialog';
import { useLiveQuery } from '../lib/useLiveQuery';
import { Button, PageHeader } from '../components/ui';
import { APPROVAL_LIVE_TYPES } from '../lib/approval-live';
// S6（方案 §4.3.4 迁移顺序 4/7）：本页原 15s 兜底轮询改为事件订阅 + 全局唯一 60s 兜底。
import { useAppEvent, useAppEventRefresher } from '../lib/useAppEvents';
import type { PendingTerminalPublic } from '../../../src/main/core/external-terminals.js';
import type { AnsDevice } from '../../../src/main/core/device-registry.js';
import type { NodeDispatchRecord } from '../../../src/main/core/node-dispatch-log.js';
// zx_20261218_14 S5：跨机派单待确认行的形状取 main 真源（仅类型，打包期擦除）。
import type { PendingRelayApproval } from '../../../src/main/core/node-relay-approval.js';

function terminalName(t: PendingTerminalPublic): string {
  return t.name?.trim() || t.id.slice(0, 8);
}

function deviceName(d: AnsDevice): string {
  return d.alias || d.name || d.id.slice(0, 8);
}

function GateNote({ gate }: { gate: ApprovalActionGate }) {
  if (gate.unlocked) return null;
  return (
    <p className="mt-1 flex items-start gap-1 text-mini text-accent">
      <ShieldAlert className="w-3 h-3 mt-0.5 shrink-0" />
      <span>{gate.detail}</span>
    </p>
  );
}

function SectionTitle({ label, count }: { label: string; count: number }) {
  return <h3 className="text-sm font-semibold text-ink-soft mb-2">{label}（{count}）</h3>;
}

/** 文档名只取 basename（renderer 不引 node:path）。 */
function docName(p: string): string {
  const s = String(p ?? '');
  return s.split(/[\\/]/).pop() || s;
}

/** zx_20261210_1 S2：可靠性维度的人话/比率（与自省页同口径，纯展示）。 */
const REL_VERDICT_LABEL: Record<string, string> = { down: '向好', up: '变差', flat: '持平', insufficient: '证据不足' };
const ratePct = (r: number | null | undefined): string => (r == null ? '未采集' : `${(r * 100).toFixed(1)}%`);

export default function InboxPage() {
  const navigate = useNavigate();
  const q = useLiveQuery(() => approvalApi.inbox(), [], {
    liveTypes: APPROVAL_LIVE_TYPES,
    debounceMs: 700,
  });
  const [busy, setBusy] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [answers, setAnswers] = useState<Record<string, string>>({});
  // zx_20261218_14 S5：跨机派单每行输入（补充说明 / 答复 / 退回理由），键 `${requestId}:${stage}`。
  const [relayText, setRelayText] = useState<Record<string, string>>({});

  // zx_20261121_3 M3「用·门」：知识待办（经验 / 技能 / 领域包 / 提案）——只读读模型，决定走既有写口。
  const kq = useLiveQuery(() => knowledgeApi.inbox(50), [], {
    liveTypes: ['knowledge.changed'],
    debounceMs: 700,
  });
  const [kbusy, setKbusy] = useState<string | null>(null);
  const [kerr, setKerr] = useState<string | null>(null);
  // zx_20261204_10 S5：待审提案的「批准前当场补反例」草稿（按提案 id；不批准不落库）。
  const [counterDrafts, setCounterDrafts] = useState<Record<string, string>>({});
  const [selectedLessons, setSelectedLessons] = useState<Set<string>>(new Set());
  const [packTargets, setPackTargets] = useState<Record<string, string>>({});

  // zx_20261129_4 甲：待确认的设备计划（高风险多设备计划问一声；批准后终端才可执行）。
  const pq = useLiveQuery(() => external.intentPending(), [], { debounceMs: 700, liveTypes: APPROVAL_LIVE_TYPES });

  async function decideIntent(planId: string, code: string, kind: 'approve' | 'reject'): Promise<void> {
    setBusy(`${kind}:${planId}`); setErr(null);
    try {
      if (kind === 'approve') await external.intentApprove(planId, code);
      else await external.intentReject(planId, code);
      await Promise.all([q.reload(), pq.reload()]);
    } catch (e) {
      setErr((e as Error)?.message || String(e));
    } finally { setBusy(null); }
  }

  // S6（方案 §4.3.4「迁移顺序：… → InboxPage → …」，删轮询不并存）：
  //   原「漏事件/崩溃恢复后最迟 15s 对齐」的三连 reload 轮询已删。现在：
  //   · 快路径 = `approvals` 键（等待输入/知识待办/设备计划/未读都归这一类）；
  //   · 最终一致 = 全局唯一 60s 兜底（`useAppEventRefresher`），不再由本页自开时钟。
  const reloadAll = () => { void q.reload(); void kq.reload(); void pq.reload(); };
  useAppEvent('approvals', reloadAll);
  useAppEventRefresher(reloadAll);

  async function act(key: string, fn: () => Promise<unknown>) {
    setBusy(key);
    setErr(null);
    try {
      await fn();
      await q.reload();
    } catch (e) {
      setErr((e as Error)?.message || String(e));
    } finally {
      setBusy(null);
    }
  }

  /** 知识动作：成功刷新两份账（授权台 + 知识待办）；失败如实上屏，不乐观移除。 */
  async function kact(key: string, fn: () => Promise<unknown>) {
    setKbusy(key);
    setKerr(null);
    try {
      await fn();
      await Promise.all([q.reload(), kq.reload()]);
    } catch (e) {
      setKerr((e as Error)?.message || String(e));
    } finally {
      setKbusy(null);
    }
  }

  /** 勾选批量采纳：只对勾选项生效；逐条走既有写口，失败的逐条列出（不静默）。 */
  async function acceptSelectedLessons() {
    const ids = [...selectedLessons];
    if (ids.length === 0) return;
    if (!(await confirmDialog({ title: `采纳 ${ids.length} 条岗位经验`, confirmText: '采纳', body: '采纳后才会用于后续任务。' }))) return;
    setKbusy('lessons-batch');
    setKerr(null);
    const failed: string[] = [];
    for (const id of ids) {
      try { await positionsApi.decideLesson(id, 'accepted'); }
      catch (e) { failed.push(`${id.slice(0, 8)}：${(e as Error)?.message || String(e)}`); }
    }
    setSelectedLessons(new Set());
    await Promise.all([q.reload(), kq.reload()]);
    if (failed.length > 0) setKerr(`部分未采纳：${failed.join('；')}`);
    setKbusy(null);
  }

  const data = q.data;
  const ki: KnowledgeInbox | null = kq.data;
  const groupCount = (g: InboxGroup<unknown> | undefined): number => (g?.status === 'ok' ? g.count : 0);
  // 「方案待确认」（planPending）**不计入** knowledgeTotal/knowledgeError：它问的是方案里的取舍，
  //   不是可采纳的知识资产；该组在下方自带精确计数与错误行（error 时不显示 0）。
  const knowledgeTotal = ki ? groupCount(ki.lessons) + groupCount(ki.skills) + groupCount(ki.packs) + groupCount(ki.proposals) : 0;
  const knowledgeError = ki ? [ki.lessons, ki.skills, ki.packs, ki.proposals].some((g) => g.status === 'error') : false;
  // zx_20261130_2 S5「一张改进账」：汇总读口（读不到 ⇒ null，页面如实说读不到，不显示全 0）。
  const impSummary = ki?.impactSummary.status === 'ok' ? ki.impactSummary.summary : null;
  // 三类同尺的逐条改进：rule 已在上面「已生效的自省规则」逐条复盘，这里只列技能 / 阈值，避免同一行出现两遍。
  const otherImprovements = ki?.improvements.status === 'ok'
    ? ki.improvements.items.filter((p) => p.kind !== 'rule')
    : [];

  // zx_20261219_1 S4「待办总览」：先回答「到底有几件要我点头」；空组收成一行/隐藏，错误组仍常驻可见。
  const inboxGroups: Array<{ key: string; label: string; count: number; error: boolean }> = [
    { key: 'plans', label: '设备计划', count: pq.data?.plans.length ?? 0, error: !!pq.error },
    { key: 'terminals', label: '待接入终端', count: data?.counts.terminals ?? 0, error: false },
    { key: 'devices', label: '待授权设备', count: data?.counts.devices ?? 0, error: false },
    { key: 'questions', label: '待答跨机问题', count: data?.counts.questions ?? 0, error: false },
    { key: 'relays', label: '待确认跨机派单', count: data?.counts.relays ?? 0, error: false },
    { key: 'knowledge', label: '知识待办', count: knowledgeTotal, error: !!kq.error || knowledgeError || !!kerr },
  ];
  const inboxPendingGroups = inboxGroups.filter((g) => g.count > 0);
  const inboxHasError = inboxGroups.some((g) => g.error);
  const inboxLoading = kq.loading || pq.loading;
  const inboxAllClear = inboxPendingGroups.length === 0 && !inboxHasError && !inboxLoading;

  return (
    <div>
      <PageHeader
        eyebrow="协同"
        title={<span className="inline-flex items-center gap-2"><Inbox className="w-5 h-5 text-accent" />待办</span>}
        claim="有事等你点头的都汇总在这：设备接入、外部终端、跨机问题、知识待办——就地办完，不必翻三页。"
        actions={
          <>
            {data && (
              <span className="whitespace-nowrap text-xs text-ink-mute">
                授权 {data.counts.total} 件{ki ? ` · 知识 ${knowledgeTotal} 条` : ''}
              </span>
            )}
            <Button variant="ghost" size="sm" aria-label="刷新" onClick={() => { void q.reload(); void kq.reload(); }}
              icon={<RefreshCw className={`w-4 h-4 ${q.loading ? 'animate-spin' : ''}`} />}>
              刷新
            </Button>
          </>
        }
      />

      {err && (
        <div className="mb-3 rounded-control border border-bad/30 bg-bad-soft px-3 py-2 text-xs text-bad">{err}</div>
      )}
      {q.error && (
        <div className="mb-3 rounded-control border border-bad/30 bg-bad-soft px-3 py-2 text-xs text-bad">
          读不到授权台：{q.error}
        </div>
      )}
      {q.loading && data == null && (
        <div className="flex justify-center py-12">
          <div className="animate-spin h-8 w-8 border-2 border-accent border-t-transparent rounded-full" />
        </div>
      )}

      {data && (
        <div className="space-y-6">
          {/* zx_20261219_1 S4：一屏总览（只列非零分组；全清/读取中/有失败各有明确一句话）。 */}
          <Section padded={false} className="px-3 py-2" data-inbox-summary>
            <div className="flex items-center gap-3 flex-wrap text-xs">
              <span className="font-medium text-ink-soft">待办总览</span>
              {inboxAllClear ? (
                <span className="text-ink-mute">当前没有需要你点头的待办</span>
              ) : inboxPendingGroups.length > 0 ? (
                inboxPendingGroups.map((g, i) => (
                  <span key={g.key} className="inline-flex items-center gap-1.5 text-ink">
                    {i > 0 && <span className="text-line-strong" aria-hidden="true">·</span>}
                    <span>{g.label} <b className="tnum">{g.count}</b></span>
                  </span>
                ))
              ) : inboxLoading ? (
                <span className="text-ink-mute">正在核对待办…</span>
              ) : (
                <span className="text-warn">有待办组读取失败，详见下方</span>
              )}
              {inboxPendingGroups.length > 0 && inboxHasError && <span className="text-warn">（另有分组读取失败）</span>}
            </div>
          </Section>

          {/* ── 待确认的设备计划（zx_20261129_4 甲）────────────────── */}
          {((pq.data?.plans.length ?? 0) > 0 || !!pq.error || (pq.data == null && pq.loading)) && (
          <Section padded={false} className="p-4">
            <SectionTitle label="待确认的设备计划" count={pq.data?.plans.length ?? 0} />
            <p className="text-mini text-ink-mute">高风险的多设备计划会先问一声；批准后终端才可执行。也可在 IM 回「同意执行 &lt;码&gt;」。</p>
            {pq.error && <p className="mt-1 text-xs text-bad">读不到待确认计划：{pq.error}</p>}
            {pq.data && pq.data.plans.length === 0 ? (
              <p className="mt-1 text-xs text-ink-mute">没有待确认的设备计划。</p>
            ) : (
              <div className="mt-2 space-y-2">
                {(pq.data?.plans ?? []).map((p) => (
                  <div key={p.id} className="flex items-start gap-2 text-xs py-1.5 px-2 rounded bg-paper">
                    <div className="flex-1 min-w-0">
                      <div className="text-ink">
                        「{p.text || '（未附原句）'}」<span className="ml-2 font-mono text-ink-mute">码 {p.approvalCode}</span>
                      </div>
                      <div className="text-ink-mute truncate" title={p.steps}>计划：{p.steps}</div>
                      <div className="text-warn">风险：{p.risk.message || '—'}</div>
                    </div>
                    <button
                      type="button"
                      disabled={busy !== null}
                      onClick={() => void decideIntent(p.id, p.approvalCode, 'approve')}
                      className="shrink-0 text-micro px-1.5 py-0.5 bg-ok-soft text-ok rounded hover:bg-ok-soft disabled:opacity-40"
                    >
                      同意执行
                    </button>
                    <button
                      type="button"
                      disabled={busy !== null}
                      onClick={() => void decideIntent(p.id, p.approvalCode, 'reject')}
                      className="shrink-0 text-micro px-1.5 py-0.5 bg-paper text-ink-soft rounded hover:bg-line disabled:opacity-40"
                    >
                      拒绝
                    </button>
                  </div>
                ))}
              </div>
            )}
          </Section>
          )}

          {/* ── 待接入终端 ─────────────────────────────────────── */}
          {(data.counts.terminals > 0 || !data.gates.terminals.unlocked) && (
          <Section padded={false} className="p-4">
            <SectionTitle label="待接入终端" count={data.counts.terminals} />
            <GateNote gate={data.gates.terminals} />
            {data.counts.terminals === 0 ? (
              <p className="text-xs text-ink-mute mt-1">没有待接入的终端。</p>
            ) : (
              <div className="mt-2 space-y-2">
                {data.terminals.map((t) => {
                  const sourceLabel = t.source === 'lan' ? '局域网发现' : t.source === 'discovery' ? 'A2A 地址发现' : '';
                  const where = [t.last_remote_addr, sourceLabel].filter((x) => x && x.trim() !== '').join(' / ');
                  return (
                    <div key={t.id} className="flex items-center gap-2 text-xs py-1.5 px-2 rounded bg-paper">
                      <span className="flex-1 min-w-0 truncate text-ink" title={t.name}>
                        「{terminalName(t)}」{where ? <span className="text-ink-mute">（{where}）</span> : null}
                        <span className="ml-2 text-ink-mute font-mono">核对码 {t.pair_code}</span>
                      </span>
                      <button
                        type="button"
                        disabled={busy !== null || !data.gates.terminals.unlocked}
                        title={data.gates.terminals.unlocked ? '批准接入（凭据只回终端一次）' : data.gates.terminals.detail}
                        onClick={() => void act(`approve:${t.id}`, () => external.approve(t.id))}
                        className="shrink-0 text-micro px-1.5 py-0.5 bg-ok-soft text-ok rounded hover:bg-ok-soft disabled:opacity-40"
                      >
                        同意接入
                      </button>
                      <button
                        type="button"
                        disabled={busy !== null}
                        onClick={() => void act(`reject:${t.id}`, () => external.reject(t.id))}
                        className="shrink-0 text-micro px-1.5 py-0.5 bg-paper text-ink-soft rounded hover:bg-line disabled:opacity-40"
                      >
                        拒绝接入
                      </button>
                    </div>
                  );
                })}
              </div>
            )}
          </Section>
          )}

          {/* ── 待授权设备 ─────────────────────────────────────── */}
          {(data.counts.devices > 0 || !data.gates.devices.unlocked) && (
          <Section padded={false} className="p-4">
            <SectionTitle label="待授权设备" count={data.counts.devices} />
            <GateNote gate={data.gates.devices} />
            {data.counts.devices === 0 ? (
              <p className="text-xs text-ink-mute mt-1">没有待授权的设备。</p>
            ) : (
              <div className="mt-2 space-y-2">
                {data.devices.map((d) => {
                  const extra = [d.room, d.kind_class || d.kind].filter((x) => x && x.trim() !== '').join(' / ');
                  return (
                    <div key={d.id} className="flex items-center gap-2 text-xs py-1.5 px-2 rounded bg-paper">
                      <span className="flex-1 min-w-0 truncate text-ink" title={d.name}>
                        「{deviceName(d)}」{extra ? <span className="text-ink-mute">（{extra}）</span> : null}
                        <span className="ml-2 text-ink-mute font-mono">码 {d.id.slice(0, 8)}</span>
                      </span>
                      <button
                        type="button"
                        disabled={busy !== null || !data.gates.devices.unlocked}
                        title={data.gates.devices.unlocked ? '允许控制' : data.gates.devices.detail}
                        onClick={() => void act(`allow:${d.id}`, () => devices.authorize(d.id, true))}
                        className="shrink-0 text-micro px-1.5 py-0.5 bg-ok-soft text-ok rounded hover:bg-ok-soft disabled:opacity-40"
                      >
                        允许控制
                      </button>
                      <button
                        type="button"
                        disabled={busy !== null}
                        onClick={() => void act(`deny:${d.id}`, () => devices.authorize(d.id, false))}
                        className="shrink-0 text-micro px-1.5 py-0.5 bg-paper text-ink-soft rounded hover:bg-line disabled:opacity-40"
                      >
                        保持只读
                      </button>
                    </div>
                  );
                })}
              </div>
            )}
          </Section>
          )}

          {/* ── 待答跨机问题 ───────────────────────────────────── */}
          {(data.counts.questions > 0 || !data.gates.questions.unlocked) && (
          <Section padded={false} className="p-4">
            <SectionTitle label="待答跨机问题" count={data.counts.questions} />
            <GateNote gate={data.gates.questions} />
            {data.counts.questions === 0 ? (
              <p className="text-xs text-ink-mute mt-1">没有待答的跨机问题。</p>
            ) : (
              <div className="mt-2 space-y-3">
                {data.questions.map((r: NodeDispatchRecord) => {
                  const options = r.question?.options ?? [];
                  return (
                    <div key={r.requestId} className="rounded bg-paper px-2 py-1.5">
                      <div className="text-xs text-ink break-words">
                        <span className="text-ink-mute mr-1">码 {r.requestId.slice(0, 8)} · {r.category || '跨机任务'}{r.targetNodeId ? ` · ${r.targetNodeId.slice(0, 8)}` : ''}</span>
                        <div className="mt-0.5">{r.question?.question}</div>
                        {options.length > 0 && (
                          <div className="mt-0.5 text-ink-mute">可选：{options.join(' / ')}</div>
                        )}
                      </div>
                      <div className="mt-1.5 flex items-center gap-2">
                        <input
                          value={answers[r.requestId] ?? ''}
                          onChange={(e) => setAnswers((p) => ({ ...p, [r.requestId]: e.target.value }))}
                          placeholder="输入答案…"
                          className="flex-1 min-w-0 text-xs border border-line-strong rounded px-2 py-1"
                        />
                        <button
                          type="button"
                          disabled={busy !== null || !data.gates.questions.unlocked || !(answers[r.requestId] ?? '').trim()}
                          title={data.gates.questions.unlocked ? '发回答应' : data.gates.questions.detail}
                          onClick={() => void act(`answer:${r.requestId}`, async () => {
                            await nodes.answerQuestion(r.requestId, (answers[r.requestId] ?? '').trim());
                            setAnswers((p) => { const next = { ...p }; delete next[r.requestId]; return next; });
                          })}
                          className="shrink-0 text-micro px-2 py-1 bg-accent-soft text-accent rounded hover:bg-accent-soft disabled:opacity-40"
                        >
                          回答
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </Section>
          )}

          {/* ── 待确认的跨机派单（zx_20261218_14 S5）────────────── */}
          {(data.counts.relays > 0 || !data.gates.relays.unlocked) && (
          <Section padded={false} className="p-4">
            <SectionTitle label="待确认的跨机派单" count={data.counts.relays} />
            <GateNote gate={data.gates.relays} />
            {data.counts.relays === 0 ? (
              <p className="text-xs text-ink-mute mt-1">当前没有待确认的跨机派单。</p>
            ) : (
              <div className="mt-2 space-y-3">
                {(data.relays ?? []).map((r: PendingRelayApproval) => {
                  const key = `${r.requestId}:${r.stage}`;
                  const txt = relayText[key] ?? '';
                  const setTxt = (v: string) => setRelayText((p) => ({ ...p, [key]: v }));
                  const clearTxt = () => setRelayText((p) => { const next = { ...p }; delete next[key]; return next; });
                  const stageLabel = r.stage === 'accept' ? '待确认接单' : r.stage === 'clarify' ? '执行中提问' : '待确认完成';
                  const locked = busy !== null || !data.gates.relays.unlocked;
                  const decide = (decision: 'approved' | 'rejected', text: string) =>
                    act(`relay:${key}:${decision}`, async () => {
                      await nodes.relayDecide({ requestId: r.requestId, stage: r.stage, decision, text });
                      clearTxt();
                    });
                  return (
                    <div key={key} className="rounded bg-paper px-2 py-1.5 space-y-1.5">
                      <div className="text-xs text-ink break-words">
                        <div className="flex items-center gap-2 flex-wrap text-ink-mute">
                          <span className="font-mono">码 {r.shortCode}</span>
                          <span className="text-micro px-1.5 py-0.5 rounded bg-surface border border-line text-ink-soft">{stageLabel}</span>
                          {r.category && <span>{r.category}</span>}
                          {r.requesterKeyPrefix && <span>来自 {r.requesterKeyPrefix}</span>}
                        </div>
                        {r.stage === 'clarify' ? (
                          <div className="mt-0.5">{r.question || '（未附问题）'}</div>
                        ) : r.stage === 'complete' ? (
                          <div className="mt-0.5">{r.outcomeSummary || r.title || '（无摘要）'}</div>
                        ) : (
                          <div className="mt-0.5">
                            <span className="font-medium">{r.title || '（无标题）'}</span>
                            {r.summary && <span className="text-ink-mute"> — {r.summary}</span>}
                          </div>
                        )}
                      </div>
                      {r.stage === 'clarify' ? (
                        <div className="flex items-center gap-2">
                          <input
                            value={txt}
                            onChange={(e) => setTxt(e.target.value)}
                            placeholder="输入答复…"
                            className="flex-1 min-w-0 text-xs border border-line-strong rounded px-2 py-1"
                          />
                          <button
                            type="button"
                            disabled={locked || !txt.trim()}
                            title={data.gates.relays.unlocked ? '回复管理员答复' : data.gates.relays.detail}
                            onClick={() => void decide('approved', txt.trim())}
                            className="shrink-0 text-micro px-2 py-1 bg-accent-soft text-accent rounded disabled:opacity-40"
                          >
                            回复
                          </button>
                        </div>
                      ) : (
                        <>
                          <div className="flex items-center gap-2">
                            <input
                              value={txt}
                              onChange={(e) => setTxt(e.target.value)}
                              placeholder={r.stage === 'accept' ? '补充要求 / 拒绝理由（可选）' : '退回理由（可选）'}
                              className="flex-1 min-w-0 text-xs border border-line-strong rounded px-2 py-1"
                            />
                          </div>
                          <div className="flex items-center gap-2">
                            {r.stage === 'accept' ? (
                              <>
                                <button
                                  type="button"
                                  disabled={locked}
                                  title={data.gates.relays.unlocked ? '接受接单（可附补充要求）' : data.gates.relays.detail}
                                  onClick={() => void decide('approved', txt.trim())}
                                  className="shrink-0 text-micro px-2 py-1 bg-ok-soft text-ok rounded disabled:opacity-40"
                                >
                                  接受接单
                                </button>
                                <button
                                  type="button"
                                  disabled={locked}
                                  onClick={() => void decide('rejected', txt.trim())}
                                  className="shrink-0 text-micro px-2 py-1 bg-surface border border-line text-ink-soft rounded disabled:opacity-40"
                                >
                                  拒绝
                                </button>
                              </>
                            ) : (
                              <>
                                <button
                                  type="button"
                                  disabled={locked}
                                  title={data.gates.relays.unlocked ? '确认完成并回传结果' : data.gates.relays.detail}
                                  onClick={() => void decide('approved', '')}
                                  className="shrink-0 text-micro px-2 py-1 bg-ok-soft text-ok rounded disabled:opacity-40"
                                >
                                  确认完成
                                </button>
                                <button
                                  type="button"
                                  disabled={locked}
                                  onClick={() => void decide('rejected', txt.trim())}
                                  className="shrink-0 text-micro px-2 py-1 bg-surface border border-line text-ink-soft rounded disabled:opacity-40"
                                >
                                  退回
                                </button>
                              </>
                            )}
                          </div>
                        </>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </Section>
          )}

          {/* ── 知识待办（zx_20261121_3 M3）─────────────────────── */}
          {(!ki || knowledgeError || knowledgeTotal > 0 || !!kerr || !!kq.error || kq.loading) && (
          <Section id="knowledge" padded={false} className="p-4">
            <div className="flex items-center justify-between gap-2">
              <SectionTitle label="知识待办" count={knowledgeTotal} />
              {kq.loading && <span className="text-mini text-ink-mute">刷新中…</span>}
            </div>
            <p className="-mt-1 mb-2 text-mini text-ink-mute">
              已学到的东西不会自动生效：采纳 / 启用 / 批准之后才会用于后续任务。
            </p>
            {kerr && <div className="mb-2 rounded border border-bad/30 bg-bad-soft px-2 py-1 text-xs text-bad">{kerr}</div>}
            {knowledgeError && <div className="mb-2 rounded border border-warn/30 bg-warn-soft px-2 py-1 text-xs text-warn">知识待办有一组读取失败——下方如实标出，不当作「没有」。</div>}
            {!ki ? (
              <p className="text-xs text-ink-mute">{kq.error ? `读不到知识待办：${kq.error}` : '知识待办载入中…'}</p>
            ) : (
              <div className="space-y-4">
                {/* ① 待审岗位经验 */}
                <div>
                  <div className="flex items-center gap-2">
                    <h4 className="text-xs font-semibold text-ink-soft">待审岗位经验（{groupCount(ki.lessons)}）</h4>
                    {ki.lessons.status === 'ok' && selectedLessons.size > 0 && (
                      <button type="button" disabled={kbusy !== null} onClick={() => void acceptSelectedLessons()}
                        className="ml-auto text-micro px-2 py-0.5 rounded bg-accent text-paper hover:bg-accent/90 disabled:opacity-50">
                        {kbusy === 'lessons-batch' ? '处理中…' : `批量采纳 ${selectedLessons.size} 条`}
                      </button>
                    )}
                  </div>
                  {ki.lessons.status === 'error' ? (
                    <p className="mt-1 text-xs text-bad">读取失败：{ki.lessons.error}（不当作「没有」）</p>
                  ) : ki.lessons.count === 0 ? (
                    <p className="mt-1 text-xs text-ink-mute">没有待审的岗位经验。</p>
                  ) : (
                    <div className="mt-1.5 space-y-1.5">
                      {ki.lessons.items.map((l) => (
                        <div key={l.id} className="flex gap-2 rounded bg-paper px-2 py-1.5 text-xs">
                          <input type="checkbox" className="mt-0.5 shrink-0" checked={selectedLessons.has(l.id)}
                            onChange={(e) => setSelectedLessons((prev) => {
                              const next = new Set(prev);
                              if (e.target.checked) next.add(l.id); else next.delete(l.id);
                              return next;
                            })} />
                          <div className="flex-1 min-w-0">
                            <p className="text-ink whitespace-pre-wrap break-words">{l.content}</p>
                            <p className="mt-0.5 text-mini text-ink-mute">
                              {l.positionName} · {l.projectName || '未知项目'} · {l.taskTitle || l.taskId.slice(0, 8)}
                              {l.reusable ? '' : ' · 仅本单'}
                            </p>
                          </div>
                          <div className="shrink-0 flex gap-1 self-start">
                            <button type="button" disabled={kbusy !== null}
                              onClick={() => void kact(`la:${l.id}`, () => positionsApi.decideLesson(l.id, 'accepted'))}
                              className="px-2 py-0.5 rounded bg-accent text-paper hover:bg-accent/90 disabled:opacity-50">采纳</button>
                            <button type="button" disabled={kbusy !== null}
                              onClick={() => void kact(`lr:${l.id}`, () => positionsApi.decideLesson(l.id, 'rejected'))}
                              className="px-2 py-0.5 rounded border border-line-strong text-ink-soft hover:bg-paper disabled:opacity-50">忽略</button>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                {/* ② 待批岗位技能草案 */}
                <div>
                  <h4 className="text-xs font-semibold text-ink-soft">待批岗位技能（{groupCount(ki.skills)}）</h4>
                  {ki.skills.status === 'error' ? (
                    <p className="mt-1 text-xs text-bad">读取失败：{ki.skills.error}（不当作「没有」）</p>
                  ) : ki.skills.count === 0 ? (
                    <p className="mt-1 text-xs text-ink-mute">没有待批的技能草案。</p>
                  ) : (
                    <div className="mt-1.5 space-y-1.5">
                      {ki.skills.items.map((s) => (
                        <div key={s.id} className="rounded bg-paper px-2 py-1.5 text-xs">
                          <div className="flex items-center gap-2">
                            <span className="font-medium text-ink">{s.name}</span>
                            <span className="text-mini text-ink-mute">{s.positionName}</span>
                            <span className="ml-auto shrink-0 flex gap-1">
                              <button type="button" disabled={kbusy !== null}
                                onClick={() => void kact(`sa:${s.id}`, () => positionsApi.skillDecide(s.id, 'approved'))}
                                className="px-2 py-0.5 rounded bg-accent text-paper hover:bg-accent/90 disabled:opacity-50">批准</button>
                              <button type="button" disabled={kbusy !== null}
                                onClick={() => void kact(`sr:${s.id}`, () => positionsApi.skillDecide(s.id, 'rejected'))}
                                className="px-2 py-0.5 rounded border border-line-strong text-ink-soft hover:bg-paper disabled:opacity-50">驳回</button>
                            </span>
                          </div>
                          {s.description && <p className="mt-0.5 text-ink-soft whitespace-pre-wrap break-words">{s.description}</p>}
                          {s.stepsPreview && <p className="mt-0.5 text-mini text-ink-mute">步骤：{s.stepsPreview}</p>}
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                {/* ③ 可启用候选领域包 */}
                <div>
                  <h4 className="text-xs font-semibold text-ink-soft">可启用的领域包（{groupCount(ki.packs)}）</h4>
                  {ki.packs.status === 'error' ? (
                    <p className="mt-1 text-xs text-bad">读取失败：{ki.packs.error}（不当作「没有」）</p>
                  ) : ki.packs.count === 0 ? (
                    <p className="mt-1 text-xs text-ink-mute">没有待启用的候选包。</p>
                  ) : (
                    <div className="mt-1.5 space-y-1.5">
                      {ki.packs.items.map((p) => {
                        const pid = packTargets[p.packId] ?? p.projects[0]?.id ?? '';
                        return (
                          <div key={p.packId} className="rounded bg-paper px-2 py-1.5 text-xs">
                            <div className="flex items-center gap-2">
                              <span className="font-medium text-ink">{p.name}</span>
                              <span className="text-mini text-ink-mute">来自 {p.sourceProjectName || '未知项目'}</span>
                            </div>
                            {p.sectionPreview && <p className="mt-0.5 text-ink-soft">{p.sectionPreview}</p>}
                            <div className="mt-1 flex flex-wrap items-center gap-1">
                              <span className="text-mini text-ink-mute">启用到</span>
                              <select value={pid} onChange={(e) => setPackTargets((prev) => ({ ...prev, [p.packId]: e.target.value }))}
                                className="text-mini border border-line-strong rounded px-1 py-0.5 bg-surface max-w-[12rem]">
                                {p.projects.map((x) => <option key={x.id} value={x.id}>{x.name || x.id.slice(0, 8)}</option>)}
                              </select>
                              <button type="button" disabled={kbusy !== null || !pid}
                                onClick={() => void kact(`pa:${p.packId}`, () => packs.apply(pid, p.packId))}
                                className="px-2 py-0.5 rounded bg-accent text-paper hover:bg-accent/90 disabled:opacity-50">启用</button>
                              <button type="button" disabled={kbusy !== null}
                                onClick={() => void kact(`pd:${p.packId}`, () => packs.dismiss(p.packId))}
                                className="px-2 py-0.5 rounded border border-line-strong text-ink-soft hover:bg-paper disabled:opacity-50">忽略</button>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>

                {/* ④ 待审自进化提案 */}
                <div>
                  <h4 className="text-xs font-semibold text-ink-soft">待审自产提案（{groupCount(ki.proposals)}）</h4>
                  {ki.proposals.status === 'error' ? (
                    <p className="mt-1 text-xs text-bad">读取失败：{ki.proposals.error}（不当作「没有」）</p>
                  ) : ki.proposals.count === 0 ? (
                    <p className="mt-1 text-xs text-ink-mute">没有待审提案。</p>
                  ) : (
                    <div className="mt-1.5 space-y-1.5">
                      {ki.proposals.items.map((p) => (
                        <div key={p.id} className="flex items-center gap-2 rounded bg-paper px-2 py-1.5 text-xs">
                          <div className="flex-1 min-w-0">
                            <p className="text-ink break-words">{p.note || p.target}</p>
                            <p className="text-mini text-ink-mute font-mono">{p.kind} · {p.target}</p>
                            {p.health && <p className="text-mini text-ink-mute">{p.health.text}</p>}
                            {/* zx_20261204_10 S5：反例必填闸的提案就地可写——不逼用户跳 Dashboard。 */}
                            {Number(p.counterRequired ?? 0) === 1 && (
                              <div className="mt-1">
                                <ProposalCounterInput
                                  value={counterDrafts[p.id] ?? ''}
                                  onChange={(v) => setCounterDrafts((prev) => ({ ...prev, [p.id]: v }))}
                                  stored={p.counterEvidence}
                                  kind={p.counterKind}
                                />
                              </div>
                            )}
                          </div>
                          <div className="shrink-0 flex gap-1">
                            <button type="button" disabled={kbusy !== null}
                              onClick={() => void kact(`pra:${p.id}`, () => admin.selfEvolveDecide(p.id, 'approve', undefined, counterDrafts[p.id]))}
                              className="px-2 py-0.5 rounded border border-ok/30 text-ok hover:bg-ok-soft disabled:opacity-50">批准</button>
                            <button type="button" disabled={kbusy !== null}
                              onClick={() => void kact(`prr:${p.id}`, () => admin.selfEvolveDecide(p.id, 'reject'))}
                              className="px-2 py-0.5 rounded border border-line-strong text-ink-soft hover:bg-paper disabled:opacity-50">拒绝</button>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                {/* ⑤ 方案待确认（zx_20261204_9 S5）：只读展示方案里的 P/Q 待确认项；
                    点击跳任务详情核对，不替用户裁定。读失败如实标出错，不显示 0。 */}
                <div>
                  <h4 className="text-xs font-semibold text-ink-soft">
                    方案待确认（{ki.planPending.status === 'ok' ? ki.planPending.count : '—'}）
                  </h4>
                  {ki.planPending.status === 'error' ? (
                    <p className="mt-1 text-xs text-bad">读取失败：{ki.planPending.error}（不当作「没有」）</p>
                  ) : ki.planPending.count === 0 ? (
                    <p className="mt-1 text-xs text-ink-mute">没有待确认的方案条目。</p>
                  ) : (
                    <div className="mt-1.5 space-y-1.5">
                      {ki.planPending.items.map((p, i) => (
                        <button
                          key={`${p.taskId}:${p.docPath}:${i}`}
                          type="button"
                          onClick={() => navigate(`/tasks/${p.taskId}`)}
                          className="w-full text-left rounded bg-paper px-2 py-1.5 text-xs hover:bg-accent-soft"
                          title={`打开任务核对：${p.docPath}`}
                        >
                          <p className="text-ink break-words">{p.item}</p>
                          <p className="mt-0.5 text-mini text-ink-mute">
                            任务：{p.taskTitle || p.taskId.slice(0, 8)} · {docName(p.docPath)}
                          </p>
                        </button>
                      ))}
                      {ki.planPending.count > ki.planPending.items.length && (
                        <p className="text-mini text-ink-mute">
                          仅显示前 {ki.planPending.items.length} 条（共 {ki.planPending.count} 条）。
                        </p>
                      )}
                    </div>
                  )}
                </div>

                {/* ⑤·b 申请适配（zx_20261208_1 S6「口径上屏」）：未适配厂商的申请**落得住**——
                    不是弹一个 toast 就消失。条目文案是厂商目录原文 / unsupportedProviderResult().result，
                    本页**不改写**（P8）；「已受理」即撤回该条，不承诺工期。 */}
                <div>
                  <h4 className="text-xs font-semibold text-ink-soft">
                    申请适配（{ki.providerRequests.status === 'ok' ? ki.providerRequests.count : '—'}）
                  </h4>
                  {ki.providerRequests.status === 'error' ? (
                    <p className="mt-1 text-xs text-bad">读取失败：{ki.providerRequests.error}（不当作「没有」）</p>
                  ) : ki.providerRequests.count === 0 ? (
                    <p className="mt-1 text-xs text-ink-mute">还没有申请适配的厂商（设备页 ›「厂商目录（三态）」可就地申请）。</p>
                  ) : (
                    <div className="mt-1.5 space-y-1.5">
                      {ki.providerRequests.items.map((r) => (
                        <div key={r.id} className="rounded bg-paper px-2 py-1.5 text-xs">
                          <div className="flex items-center gap-2">
                            <span className="flex-1 min-w-0 text-ink break-words">{r.providerLabel}</span>
                            <span className="shrink-0 text-micro px-1.5 py-0.5 rounded bg-warn-soft text-warn">未适配</span>
                            <span className="shrink-0 font-mono text-micro text-ink-mute">{r.code}</span>
                            <button
                              type="button"
                              disabled={kbusy !== null}
                              onClick={() => void kact(`prq:${r.id}`, () => devices.providerRequestDelete(r.id))}
                              title="已受理 / 不再需要：从待办移除（不删厂商目录）"
                              className="shrink-0 px-2 py-0.5 rounded border border-line-strong text-ink-soft hover:bg-paper disabled:opacity-50"
                            >
                              已受理
                            </button>
                          </div>
                          <p className="mt-0.5 text-mini text-ink-mute break-words">{r.note}</p>
                          <p className="mt-0.5 text-micro text-ink-mute">申请于 {r.createdAt}（UTC）· 不承诺工期</p>
                        </div>
                      ))}
                      {ki.providerRequests.count > ki.providerRequests.items.length && (
                        <p className="text-mini text-ink-mute">
                          仅显示前 {ki.providerRequests.items.length} 条（共 {ki.providerRequests.count} 条）。
                        </p>
                      )}
                    </div>
                  )}
                </div>

                {/* ⑥ 已生效的自省规则：不是待办，只做「批准前后同类拒绝」复盘 */}
                <div>
                  <h4 className="text-xs font-semibold text-ink-soft">生效过 / 已隔离的自省规则（{groupCount(ki.rulesInEffect) ?? 0}）</h4>
                  {ki.rulesInEffect.status === 'error' ? (
                    <p className="mt-1 text-xs text-bad">读取失败：{ki.rulesInEffect.error}（不当作「没有」）</p>
                  ) : ki.rulesInEffect.count === 0 ? (
                    <p className="mt-1 text-xs text-ink-mute">还没有生效的自省规则。</p>
                  ) : (
                    <div className="mt-1.5 space-y-1.5">
                      {ki.rulesInEffect.items.map((p) => {
                        const i = p.impact;
                        const verdict = i?.verdict === 'better' ? '好转' : i?.verdict === 'worse' ? '变差' : i?.verdict === 'flat' ? '持平' : '证据不足';
                        return (
                          <div key={p.id} className="rounded bg-paper px-2 py-1.5 text-xs">
                            <div className="flex items-center gap-2">
                              <span className="flex-1 min-w-0 text-ink break-words">{p.note || p.target}</span>
                              <span className={`shrink-0 text-micro px-1.5 py-0.5 rounded ${p.status === 'rolled_back' ? 'bg-line text-ink-soft' : p.status === 'quarantined' || p.status === 'unverified' ? 'bg-warn-soft text-warn' : 'bg-accent-soft text-accent'}`}>
                                {p.status === 'rolled_back' ? '已回滚' : p.status === 'quarantined' ? '已隔离' : p.status === 'unverified' ? '未验证' : '已生效'}
                              </span>
                              {p.status === 'applied' && i?.verdict === 'worse' && (
                                <button type="button" disabled={kbusy !== null}
                                  onClick={() => void kact(`prb:${p.id}`, () => admin.selfEvolveDecide(p.id, 'rollback'))}
                                  className="shrink-0 px-2 py-0.5 rounded border border-warn/30 text-warn hover:bg-warn-soft disabled:opacity-50">建议回滚</button>
                              )}
                              {p.status === 'quarantined' && (
                                <>
                                  <button type="button" disabled={kbusy !== null}
                                    onClick={() => void kact(`prr:${p.id}`, () => admin.selfEvolveDecide(p.id, 'release'))}
                                    className="shrink-0 px-2 py-0.5 rounded border border-ok/30 text-ok hover:bg-ok-soft disabled:opacity-50">解除隔离</button>
                                  <button type="button" disabled={kbusy !== null}
                                    onClick={() => void kact(`prb:${p.id}`, () => admin.selfEvolveDecide(p.id, 'rollback'))}
                                    className="shrink-0 px-2 py-0.5 rounded border border-warn/30 text-warn hover:bg-warn-soft disabled:opacity-50">回滚</button>
                                </>
                              )}
                            </div>
                            {p.quarantined && p.quarantineReason ? (
                              <p className="mt-0.5 text-mini text-warn">隔离原因：{p.quarantineReason}</p>
                            ) : null}
                            {i ? (
                              <p className={`mt-0.5 text-mini ${i.verdict === 'worse' ? 'text-bad' : i.verdict === 'better' ? 'text-ok' : 'text-ink-mute'}`}>
                                同类拒绝：批准前 {i.windowDays} 天 {i.before} 次（{i.beforePerDay.toFixed(1)}/天）→ 批准后 {i.daysSince.toFixed(1)} 天 {i.after} 次（{i.afterPerDay.toFixed(1)}/天）· {verdict}
                              </p>
                            ) : (
                              <p className="mt-0.5 text-mini text-ink-mute">影响尚不可算（未满观察期或缺少证据）。</p>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>

                {/* ⑦ 改进账（zx_20261130_2 S5）：三类提案同一把尺；worse 只给「建议回滚」，回滚仍过人闸 */}
                <div>
                  <h4 className="text-xs font-semibold text-ink-soft">改进账 · 三类提案同一把尺</h4>
                  {ki.impactSummary.status === 'error' ? (
                    <p className="mt-1 text-xs text-bad">读不到改进账：{ki.impactSummary.error}（不当作「没有改进」）</p>
                  ) : impSummary ? (
                    <p className="mt-1 text-xs text-ink-soft">
                      改进账：变好 {impSummary.better} / 无变化 {impSummary.flat} / 变坏 {impSummary.worse} / 样本不足 {impSummary.insufficient}
                      <span className="ml-1 text-mini text-ink-mute">
                        （共 {impSummary.total} 条已生效 · 规则 {impSummary.byKind.rule.total} 条{impSummary.byKind.rule.worse > 0 ? `（${impSummary.byKind.rule.worse} 条变坏）` : ''} · 技能 {impSummary.byKind.skill.total} 条 · 阈值 {impSummary.byKind.threshold.total} 条；样本不足 ≠ 无变化）
                      </span>
                    </p>
                  ) : null}
                  {impSummary?.reliability && (
                    <p className="mt-1 text-xs text-ink-soft" data-eval-reliability>
                      可靠性（v{impSummary.reliability.version}）：失败率趋势 {REL_VERDICT_LABEL[impSummary.reliability.failureTrend.verdict] ?? impSummary.reliability.failureTrend.verdict}
                      （{ratePct(impSummary.reliability.failureTrend.before.rate)} → {ratePct(impSummary.reliability.failureTrend.after.rate)}）
                      · 重试成本 {impSummary.reliability.retryCost.retrySteps} 步
                      {impSummary.reliability.retryCost.costTotal == null ? '（成本未知价）' : ` / ¥${impSummary.reliability.retryCost.costTotal.toFixed(4)}`}
                      · 打回率 {ratePct(impSummary.reliability.reworkRate.rate)}
                    </p>
                  )}
                  {ki.improvements.status === 'error' ? (
                    <p className="mt-1 text-xs text-bad">读取失败：{ki.improvements.error}（不当作「没有改进」）</p>
                  ) : otherImprovements.length === 0 ? (
                    <p className="mt-1 text-xs text-ink-mute">还没有已生效的技能 / 阈值类改进（规则类的复盘见上方一节）。</p>
                  ) : (
                    <div className="mt-1.5 space-y-1.5">
                      {otherImprovements.map((p) => {
                        const r = p.impactReport;
                        const verdictLabel = r?.verdict === 'better' ? '好转' : r?.verdict === 'worse' ? '变差' : r?.verdict === 'flat' ? '持平' : '证据不足';
                        const reasonLabel = r?.reason === 'no_signal_source' ? '本机没有可查的信号真源'
                          : r?.reason === 'no_before_sample' ? '批准前没有同类样本'
                          : r?.reason === 'too_early' ? '未满观察期'
                          : r?.reason === 'bad_payload' ? '提案载荷读不出计数键' : '';
                        return (
                          <div key={p.id} className="rounded bg-paper px-2 py-1.5 text-xs">
                            <div className="flex items-center gap-2">
                              <span className="shrink-0 text-micro px-1.5 py-0.5 rounded bg-line text-ink-soft font-mono">{p.kind}</span>
                              <span className="flex-1 min-w-0 text-ink break-words">{p.note || p.target}</span>
                              <span className={`shrink-0 text-micro px-1.5 py-0.5 rounded ${p.status === 'rolled_back' ? 'bg-line text-ink-soft' : p.status === 'quarantined' || p.status === 'unverified' ? 'bg-warn-soft text-warn' : 'bg-accent-soft text-accent'}`}>
                                {p.status === 'rolled_back' ? '已回滚' : p.status === 'quarantined' ? '已隔离' : p.status === 'unverified' ? '未验证' : '已生效'}
                              </span>
                              {p.status === 'applied' && p.recommendRollback && (
                                <button type="button" disabled={kbusy !== null}
                                  onClick={() => void kact(`irb:${p.id}`, () => admin.selfEvolveDecide(p.id, 'rollback'))}
                                  className="shrink-0 px-2 py-0.5 rounded border border-warn/30 text-warn hover:bg-warn-soft disabled:opacity-50">建议回滚</button>
                              )}
                              {p.status === 'quarantined' && (
                                <>
                                  <button type="button" disabled={kbusy !== null}
                                    onClick={() => void kact(`irr:${p.id}`, () => admin.selfEvolveDecide(p.id, 'release'))}
                                    className="shrink-0 px-2 py-0.5 rounded border border-ok/30 text-ok hover:bg-ok-soft disabled:opacity-50">解除隔离</button>
                                  <button type="button" disabled={kbusy !== null}
                                    onClick={() => void kact(`irb:${p.id}`, () => admin.selfEvolveDecide(p.id, 'rollback'))}
                                    className="shrink-0 px-2 py-0.5 rounded border border-warn/30 text-warn hover:bg-warn-soft disabled:opacity-50">回滚</button>
                                </>
                              )}
                            </div>
                            <p className="text-mini text-ink-mute font-mono break-all">{p.target}</p>
                            {p.quarantined && p.quarantineReason ? (
                              <p className="mt-0.5 text-mini text-warn">隔离原因：{p.quarantineReason}</p>
                            ) : null}
                            {r ? (
                              <p className={`mt-0.5 text-mini ${r.verdict === 'worse' ? 'text-bad' : r.verdict === 'better' ? 'text-ok' : 'text-ink-mute'}`}>
                                {r.before == null || r.after == null ? (
                                  <>{r.metricLabel}：{reasonLabel || '读不到真源'} · {verdictLabel}</>
                                ) : (
                                  <>{r.metricLabel}：批准前 {r.windowDays} 天 {r.before} 次（{(r.beforePerDay ?? 0).toFixed(1)}/天）→ 批准后 {r.daysSince.toFixed(1)} 天 {r.after} 次（{(r.afterPerDay ?? 0).toFixed(1)}/天）· {verdictLabel}{reasonLabel ? `（${reasonLabel}）` : ''}</>
                                )}
                              </p>
                            ) : (
                              <p className="mt-0.5 text-mini text-ink-mute">影响尚不可算（未生效或时间不可解析）。</p>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              </div>
            )}
          </Section>
          )}

          <p className="text-mini text-ink-mute">
            {'同一份待办也支持在 IM 私聊里办：回复「授权待办」查看，「同意接入 <核对码>」/「允许设备 <码>」/「回答 <码> <答案>」。'}
          </p>
        </div>
      )}
    </div>
  );
}
