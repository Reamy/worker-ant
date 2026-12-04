/**
 * zx_20261204_3 S8/S9「队」：**项目级组队计划**面板——建议、理由、备选、采纳、实绩一屏。
 *
 * 纪律：
 *   · 只呈现 main 的 `nodes:teamPlan/teamImpact` 回包；界面不自算匹配分/成功率。
 *   · 采纳**只改角色/权重**（不派发任务）；每条失败逐条上屏。
 *   · 数据不足就说"样本不足/未知"，不补 0、不硬给建议。
 */
import { useCallback, useEffect, useState } from 'react';
import { AlertTriangle, Check, RefreshCw, Users } from 'lucide-react';
import {
  nodes as nodesApi,
  type DispatchBoardPayload,
  type TeamPlanApplyResult,
  type TeamPlanImpact,
  type TeamPlanPayload,
} from '../../lib/ipc';
import { confirmDialog } from '../../lib/dialog';

function pct(v: number | null): string {
  return v == null ? '样本不足（<3）' : `${Math.round(v * 100)}%`;
}

export function TeamPlanPanel({ projectId, compact = false }: { projectId?: string; compact?: boolean }) {
  const [payload, setPayload] = useState<TeamPlanPayload | null>(null);
  const [impact, setImpact] = useState<TeamPlanImpact | null>(null);
  const [board, setBoard] = useState<DispatchBoardPayload | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  const load = useCallback(async () => {
    setBusy('load'); setMsg(null);
    try {
      const [plan, imp, b] = await Promise.all([
        nodesApi.teamPlan(projectId ? { projectId } : {}),
        nodesApi.teamImpact().catch(() => null),
        nodesApi.dispatchBoard().catch(() => null),
      ]);
      setPayload(plan);
      setImpact(imp);
      setBoard(b);
    } catch (e) {
      setMsg({ ok: false, text: (e as Error)?.message || '读取组队计划失败' });
    } finally { setBusy(null); }
  }, [projectId]);
  useEffect(() => { void load(); }, [load]);

  const nameOf = (id: string): string => payload?.nodes.find((n) => n.id === id)?.name ?? id.slice(0, 8);
  const statusOf = (taskId: string): string => {
    if (!board) return '未知（未读到协同板）';
    if (board.eligible.some((i) => i.taskId === taskId)) return '可派';
    if (board.waiting.some((i) => i.taskId === taskId)) return '等待依赖';
    if (board.dead.some((i) => i.taskId === taskId)) return '上游已死';
    if (board.local.some((i) => i.taskId === taskId)) return '建议留本机';
    return '不在待派板（可能已在执行/已完成）';
  };

  const plan = payload?.plan;
  const applicableRoles = plan?.roleChanges.filter((c) => c.applicable) ?? [];
  const applicableWeights = plan?.weightChanges.filter((c) => c.applicable) ?? [];
  const canAdopt = applicableRoles.length + applicableWeights.length > 0;

  async function adopt() {
    if (!plan || !canAdopt) return;
    const body = [
      applicableRoles.length > 0 ? `角色：${applicableRoles.map((c) => `${nameOf(c.nodeId)} ${c.from}→${c.to}`).join('；')}` : '',
      applicableWeights.length > 0 ? `权重：${applicableWeights.map((c) => `${nameOf(c.nodeId)} ${c.from}→${c.to}`).join('；')}` : '',
    ].filter(Boolean).join('\n');
    if (!(await confirmDialog({ title: '采纳组队建议', body: `${body}\n\n只改角色/权重，不自动派发任务。`, confirmText: '采纳' }))) return;
    setBusy('apply'); setMsg(null);
    try {
      const r: TeamPlanApplyResult = await nodesApi.teamApply({
        roleChanges: applicableRoles.map((c) => ({ nodeId: c.nodeId, to: c.to })),
        weightChanges: applicableWeights.map((c) => ({ nodeId: c.nodeId, to: c.to })),
      });
      const failed = r.failed.length > 0 ? `；失败 ${r.failed.length} 条：${r.failed.map((f) => `${nameOf(f.nodeId)} ${f.message}`).join('；')}` : '';
      setMsg({ ok: r.failed.length === 0, text: `已采纳 ${r.applied.length} 条${failed}` });
      await load();
    } catch (e) {
      setMsg({ ok: false, text: (e as Error)?.message || '采纳失败' });
    } finally { setBusy(null); }
  }

  return (
    <div className="rounded-control border border-line bg-surface px-4 py-3">
      <div className="flex items-center gap-2 mb-1.5 flex-wrap">
        <Users className="w-4 h-4 text-accent" />
        <span className="text-sm font-medium text-ink">协同组队</span>
        {impact && (
          <span className="text-micro text-ink-mute">
            已采纳 {impact.adoptions} 次 · 外派 {impact.total} 单（成 {impact.done} / 败 {impact.error} / 在途 {impact.pending}） · 成功率 {pct(impact.successRate)} · 平均耗时 {impact.avgDurationMs == null ? '无样本' : `${Math.round(impact.avgDurationMs / 1000)}s`}
          </span>
        )}
        <div className="ml-auto flex items-center gap-1.5">
          <button onClick={() => void load()} disabled={busy != null}
            className="text-mini px-2 py-0.5 rounded border border-line-strong text-ink-soft hover:bg-paper disabled:opacity-50 inline-flex items-center gap-1">
            <RefreshCw className={`w-3.5 h-3.5 ${busy === 'load' ? 'animate-spin' : ''}`} />刷新
          </button>
          <button onClick={() => void adopt()} disabled={busy != null || !canAdopt}
            className="text-mini px-2.5 py-0.5 rounded bg-accent text-paper hover:bg-accent disabled:opacity-50 inline-flex items-center gap-1"
            title={!canAdopt ? '没有可采纳的角色/权重变更' : '只改角色/权重，不自动派发'}>
            <Check className="w-3.5 h-3.5" />{busy === 'apply' ? '采纳中…' : '采纳建议'}
          </button>
        </div>
      </div>

      {msg && <div className={`mb-2 text-mini ${msg.ok ? 'text-ok' : 'text-warn'}`}>{msg.text}</div>}
      {payload?.error && (
        <p className="text-mini text-warn bg-warn-soft border border-warn/30 rounded px-2 py-1 mb-2">
          台账读不到：{payload.error}
        </p>
      )}
      {plan && plan.warnings.length > 0 && (
        <ul className="mb-2 text-mini text-ink-mute list-disc pl-4">
          {plan.warnings.map((w) => <li key={w}>{w}</li>)}
        </ul>
      )}

      {!payload && busy === 'load' && <p className="text-mini text-ink-mute">正在读取节点与待派任务…</p>}
      {payload && payload.nodes.length === 0 && !payload.error && (
        <p className="text-mini text-ink-mute">没有可用的工蚁节点——先在「协同」页入网，并把「参与协同」打开。</p>
      )}

      {plan && plan.assignments.length > 0 && (
        <div className="overflow-x-auto mb-2">
          <table className="w-full text-mini">
            <thead>
              <tr className="text-ink-mute text-left">
                <th className="py-1 pr-3 font-medium">任务</th>
                <th className="py-1 pr-3 font-medium">推荐节点</th>
                <th className="py-1 pr-3 font-medium">分数</th>
                <th className="py-1 pr-3 font-medium">为什么</th>
                <th className="py-1 pr-3 font-medium">此刻</th>
                {!compact && <th className="py-1 font-medium">备选</th>}
              </tr>
            </thead>
            <tbody>
              {plan.assignments.map((a) => (
                <tr key={a.taskId} className="border-t border-line align-top">
                  <td className="py-1 pr-3 text-ink">{a.taskTitle}</td>
                  <td className="py-1 pr-3 text-ink-soft">{nameOf(a.nodeId)}</td>
                  <td className="py-1 pr-3 text-ink-mute tnum">{a.score}</td>
                  <td className="py-1 pr-3 text-ink-mute">{a.reason}</td>
                  <td className="py-1 pr-3 text-ink-mute">{statusOf(a.taskId)}</td>
                  {!compact && <td className="py-1 text-ink-mute">{a.alternatives.length > 0 ? a.alternatives.map((x) => `${nameOf(x.nodeId)} ${x.score}`).join(' / ') : '—'}</td>}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {plan && plan.unassigned.length > 0 && (
        <div className="mb-2">
          <p className="text-mini font-medium text-ink-soft mb-1">未分配（不硬凑）</p>
          <ul className="text-mini text-ink-mute list-disc pl-4">
            {plan.unassigned.map((u) => <li key={u.taskId}>{plan.assignments.find((a) => a.taskId === u.taskId)?.taskTitle ?? u.taskId.slice(0, 8)}：{u.reason}</li>)}
          </ul>
        </div>
      )}

      {(plan?.roleChanges.length ?? 0) + (plan?.weightChanges.length ?? 0) > 0 && (
        <div className="grid gap-2 sm:grid-cols-2">
          <div>
            <p className="text-mini font-medium text-ink-soft mb-1">角色建议</p>
            {plan?.roleChanges.length === 0 && <p className="text-mini text-ink-mute">无</p>}
            <ul className="text-mini text-ink-mute space-y-0.5">
              {(plan?.roleChanges ?? []).slice(0, 5).map((c) => (
                <li key={`r-${c.nodeId}`} className="flex items-start gap-1">
                  <span className={c.applicable ? 'text-ink-soft' : 'text-warn'}>{nameOf(c.nodeId)}</span>
                  <span>{c.from} → {c.to}</span>
                  <span className="text-ink-mute">（{c.why}）</span>
                  {!c.applicable && <span className="text-warn">需主节点</span>}
                </li>
              ))}
            </ul>
            {(plan?.roleChanges.length ?? 0) > 5 && (
              <details className="mt-1">
                <summary className="cursor-pointer text-mini text-accent">另 {plan!.roleChanges.length - 5} 条（点开）</summary>
                <ul className="mt-1 text-mini text-ink-mute space-y-0.5">
                  {plan!.roleChanges.slice(5).map((c) => (
                    <li key={`r-more-${c.nodeId}`} className="flex items-start gap-1">
                      <span className={c.applicable ? 'text-ink-soft' : 'text-warn'}>{nameOf(c.nodeId)}</span>
                      <span>{c.from} → {c.to}</span>
                      <span className="text-ink-mute">（{c.why}）</span>
                      {!c.applicable && <span className="text-warn">需主节点</span>}
                    </li>
                  ))}
                </ul>
              </details>
            )}
          </div>
          <div>
            <p className="text-mini font-medium text-ink-soft mb-1">权重建议</p>
            {plan?.weightChanges.length === 0 && <p className="text-mini text-ink-mute">无</p>}
            <ul className="text-mini text-ink-mute space-y-0.5">
              {plan?.weightChanges.map((c) => (
                <li key={`w-${c.nodeId}`} className="flex items-start gap-1">
                  <span className={c.applicable ? 'text-ink-soft' : 'text-warn'}>{nameOf(c.nodeId)}</span>
                  <span>{c.from} → {c.to}</span>
                  <span className="text-ink-mute">（{c.why}）</span>
                  {!c.applicable && <span className="text-warn">需主节点</span>}
                </li>
              ))}
            </ul>
          </div>
        </div>
      )}

      {plan && plan.assignments.length === 0 && plan.unassigned.length === 0 && payload.nodes.length > 0 && (
        <p className="text-mini text-ink-mute inline-flex items-center gap-1">
          <AlertTriangle className="w-3.5 h-3.5 text-warn" />本项目暂无可派任务——建单后回来生成组队建议。
        </p>
      )}
    </div>
  );
}
