import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { projects, knowledge } from '../lib/ipc';
import { useActivity } from '../lib/activity';
import { DELIVERABLE_STATUS_LABEL } from '../lib/deliverable-view';
import { JOB_STATUS_LABEL } from '../lib/status-view';
import { RefreshCw, Activity } from 'lucide-react';
// zx_20261003 M6: 形状取 main 侧**同一份真源**（`project-runtime-summary.ts`）——渲染层不自带第二份写法
//   （同 `ServiceCallCard` 引 `service-call-ledger.js` 的既有做法）。该模块**零 electron/node 内建**，故可被打包。
import type { ProjectRuntimeSummary } from '../../../src/main/core/project-runtime-summary.js';
// zx_20261122_3 M5：旅行账形状同取 main 侧真源（只读类型，运行时无依赖）。
import type { KnowledgeTravelView } from '../../../src/main/core/knowledge-travel.js';

/**
 * zx_20261003 M6（柏拉图·洞穴喻 / 维特根斯坦·意义即用法）: 项目「**运行面**」只读卡。
 *
 * 为什么只有运行面这一半：项目知识全景（`project:knowledgePanorama`）经 M4 补全后有七块——
 *   记忆/图谱/交付物/执行 已由 overview 内联「知识全景」块呈现，**调用账**已由 `ServiceCallCard` 呈现
 *   （两者同取 `describeServiceCalls`），唯独 **运行面（守护/作业的当前存量）此前无任何直观**。
 *   本卡补的正是这块空白——"上屏"到齐，而非为"看起来有"空造块（承方案 M6 约束）。
 *
 * ⚠ **与 `ServiceCallCard` 不是一回事，别合并**：那张是**事件流水**（起过几次），本卡是**当前存量**
 *   （此刻几个在跑）。量尺不同（理由见 `project-runtime-summary.ts` 头注释）。
 * ⚠ **只读**：本卡纯展示、不改判；数据源 `project:knowledgePanorama`（main 侧只读聚合）。
 */

/** 状态徽章配色。未知状态退灰（如实呈现，不硬塞进某个已知档）。 */
function statusCls(status: string): string {
  if (status === 'running') return 'bg-ok-soft text-ok';
  if (status === 'failed') return 'bg-bad-soft text-bad';
  if (status === 'pending') return 'bg-warn-soft text-warn';
  if (status === 'done' || status === 'completed') return 'bg-accent-soft text-accent';
  return 'bg-paper text-ink-mute';
}

/** 一栏（守护 或 作业）：合计 + 按状态分项。空 ⇒ 如实写"未发生"。 */
function FaceColumn({
  title, icon, total, byStatus, labelOf, emptyText,
}: {
  title: string; icon: ReactNode; total: number;
  byStatus: Array<{ status: string; count: number }>;
  labelOf: (s: string) => string; emptyText: string;
}) {
  return (
    <div className="p-3 bg-paper rounded">
      <p className="text-xs text-ink-mute mb-1 flex items-center gap-1">{icon}{title}</p>
      <p className="font-bold">{total} 个</p>
      {total === 0 ? (
        <p className="text-mini text-ink-mute mt-1">{emptyText}</p>
      ) : (
        <div className="mt-1.5 flex items-center gap-1 flex-wrap">
          {byStatus.map((s) => (
            <span key={s.status || '(未登记)'} className={`text-micro px-1.5 py-0.5 rounded-full font-medium ${statusCls(s.status)}`}>
              {labelOf(s.status)} {s.count}
            </span>
          ))}
        </div>
      )}
    </div>
  );
}

export default function KnowledgeFaceCard({ projectId }: { projectId: string }) {
  const [runtime, setRuntime] = useState<ProjectRuntimeSummary | null>(null);
  const [error, setError] = useState<string | null>(null);
  // zx_20261122_3 M5「账·见」：知识旅行账（带出/回流/开关）。
  const [travel, setTravel] = useState<KnowledgeTravelView | null>(null);
  const [travelError, setTravelError] = useState<string | null>(null);
  const [travelBusy, setTravelBusy] = useState(false);

  const load = useCallback(async () => {
    if (!projectId) return;
    try {
      const pano = await projects.knowledgePanorama(projectId);
      setRuntime((pano.runtimeSummary as ProjectRuntimeSummary | undefined) ?? null);
      setError(null);
    } catch (e) { setError((e as Error).message); }
    try {
      setTravel(await knowledge.travel(projectId));
      setTravelError(null);
    } catch (e) { setTravelError((e as Error).message); }
  }, [projectId]);

  useEffect(() => { void load(); }, [load]);

  // 事件驱动刷新：守护启停是 deliverable.*，作业/任务是 task.*，知识沉淀是 knowledge.*——到达即重取。
  const { subscribe } = useActivity();
  useEffect(() => {
    const un = subscribe((e) => {
      const t = e.type;
      if (t.startsWith('deliverable.') || t.startsWith('task.') || t.startsWith('knowledge.')) void load();
    });
    return un;
  }, [subscribe, load]);

  async function toggleTravel(): Promise<void> {
    if (!travel) return;
    setTravelBusy(true);
    try {
      const next = !travel.toggle.projectEnabled;
      await knowledge.setTravel(projectId, next);
      await load();
    } catch (e) {
      // 开被 Team 闸拒：拒因直接上屏（不吞）。
      setTravelError((e as Error).message);
    } finally { setTravelBusy(false); }
  }

  if (!projectId) return null;

  const daemons = runtime?.daemons ?? { total: 0, byStatus: [] };
  const jobs = runtime?.jobs ?? { total: 0, byStatus: [] };

  return (
    <div className="mt-3 bg-surface rounded-control border p-4">
      <div className="flex items-center justify-between mb-2">
        <h3 className="text-sm font-semibold flex items-center gap-1.5 text-ink-soft">
          <Activity className="w-4 h-4 text-ok" />项目运行面
          {runtime && (
            <span className="text-micro font-normal px-1.5 py-0.5 rounded-full bg-ok-soft text-ok border border-ok/30">
              守护 {daemons.total} · 作业 {jobs.total}
            </span>
          )}
        </h3>
        <div className="flex items-center gap-2">
          <span className="text-micro text-ink-mute">守护进程 / 作业队列的<strong>当前存量</strong>（与「外部调用账」的流水是两把尺）</span>
          <button aria-label="刷新" type="button" onClick={() => void load()} title="刷新" className="p-1 rounded hover:bg-paper">
            <RefreshCw className="w-3.5 h-3.5 text-ink-mute" />
          </button>
        </div>
      </div>

      {error && <p className="text-xs text-bad">运行面读取失败：{error}</p>}

      {!error && (
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-sm">
          <FaceColumn
            title="守护进程" icon={<span className="text-micro">🛡</span>}
            total={daemons.total} byStatus={daemons.byStatus}
            labelOf={(s) => DELIVERABLE_STATUS_LABEL[s] ?? (s || '未登记')} emptyText="本项目暂无守护进程。"
          />
          <FaceColumn
            title="作业队列" icon={<span className="text-micro">⛏</span>}
            total={jobs.total} byStatus={jobs.byStatus}
            labelOf={(s) => JOB_STATUS_LABEL[s] ?? (s || '未登记')} emptyText="本项目暂无在册作业（作业表为引擎全局，此处只算 payload 里点了本项目的）。"
          />
        </div>
      )}

      {/* zx_20261122_3 M5「账·见」：团队知识旅行——带出去几张、回来几条、采纳没有。 */}
      <div className="mt-4 pt-3 border-t">
        <div className="flex items-center justify-between gap-2 mb-2">
          <h4 className="text-xs font-semibold text-ink-soft flex items-center gap-1.5">
            <span aria-hidden>⇄</span>团队知识旅行
            {travel && (
              <span className="text-micro font-normal px-1.5 py-0.5 rounded-full bg-paper text-ink-soft">
                带出 {travel.carried.ok ? travel.carried.total : '—'} · 回流 {travel.returned.ok ? travel.returned.pending + travel.returned.active : '—'}
              </span>
            )}
          </h4>
          {travel && (
            travel.toggle.projectEnabled ? (
              <button type="button" onClick={() => void toggleTravel()} disabled={travelBusy}
                className="text-mini px-2 py-0.5 rounded border border-ok/30 text-ok bg-ok-soft disabled:opacity-50">
                {travelBusy ? '处理中…' : '已开启 · 点此关闭'}
              </button>
            ) : travel.toggle.teamUnlocked ? (
              <button type="button" onClick={() => void toggleTravel()} disabled={travelBusy}
                className="text-mini px-2 py-0.5 rounded border border-line text-ink-soft bg-surface hover:bg-paper disabled:opacity-50">
                {travelBusy ? '处理中…' : '开启：随单带出 ≤5 张'}
              </button>
            ) : (
              <span className="text-mini text-ink-mute" title={travel.toggle.teamReason ?? ''}>团队版能力 · 当前未解锁</span>
            )
          )}
        </div>
        <p className="text-micro text-ink-mute mb-2">
          开关默认关；开着才把本项目的<b>已批准知识卡</b>随派单带给其他工蚁（≤5 张 / ≤150 token）。回流只产待批候选，人批准才生效。
        </p>
        {travelError && <p className="text-mini text-bad">旅行账读取失败：{travelError}</p>}
        {!travelError && travel && (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-2 text-mini">
            <div className="p-2 bg-paper rounded">
              <p className="text-ink-mute mb-1">带出（本机 → 其他工蚁）</p>
              {travel.carried.ok ? (
                <>
                  <p className="text-ink-soft">
                    {travel.carried.total} 张 · {travel.carried.tasks} 单
                    {travel.carried.completed + travel.carried.failed > 0 && (
                      <span className="text-ink-mute">（成 {travel.carried.completed} / 败 {travel.carried.failed}）</span>
                    )}
                  </p>
                  {travel.carried.cards.length > 0 ? (
                    <ul className="mt-1 space-y-0.5 text-ink-soft">
                      {travel.carried.cards.slice(0, 3).map((c) => (
                        <li key={c.refId} className="truncate" title={c.text}>
                          【{c.kindLabel || '卡'}】{c.text || c.refId} · {c.injected} 次
                        </li>
                      ))}
                    </ul>
                  ) : <p className="mt-1 text-ink-mute">还没有卡随任务出去过。</p>}
                </>
              ) : <p className="text-bad">读不到：{travel.carried.reason}</p>}
            </div>
            <div className="p-2 bg-paper rounded">
              <p className="text-ink-mute mb-1">回流（其他工蚁 → 本项目）</p>
              {travel.returned.ok ? (
                <>
                  <p className="text-ink-soft">
                    待批 {travel.returned.pending} · 已采纳 {travel.returned.active}
                    {travel.returned.other > 0 && <span className="text-ink-mute"> · 其他 {travel.returned.other}</span>}
                    {travel.returned.nodes > 0 && <span className="text-ink-mute"> · {travel.returned.nodes} 个节点</span>}
                  </p>
                  {travel.returned.recent.length > 0 ? (
                    <ul className="mt-1 space-y-0.5 text-ink-soft">
                      {travel.returned.recent.slice(0, 3).map((r) => (
                        <li key={r.id} className="truncate" title={r.text}>
                          【{r.kindLabel}】{r.text} · {r.status === 'pending' ? '待批' : r.status === 'active' ? '已采纳' : r.status}
                        </li>
                      ))}
                    </ul>
                  ) : <p className="mt-1 text-ink-mute">还没有教训回流。</p>}
                </>
              ) : <p className="text-bad">读不到：{travel.returned.reason}</p>}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
