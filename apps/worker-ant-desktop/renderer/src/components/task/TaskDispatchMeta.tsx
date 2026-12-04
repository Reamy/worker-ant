/**
 * zx_20261128_1 片 7：派单元信息段 —— 派单理由三行、本次建单的派发结局、随单知识预览。
 * **整块原样搬出**（JSX 与注释逐字未改）；依赖面实测 4 个（去掉 map 参数后 3 个），一组 props。
 */
import type { ReactNode } from 'react';
import { TaskRemoteArtifactsCard } from './TaskRemoteArtifactsCard';

export interface TaskDispatchMetaProps {
  dispatch: { dispatchDecision: any; dispatchView: any; dispatchPreview: any };
  /** 节点名解析（原页面闭包，扫描器漏了这一处；编译抓出来的） */
  remoteNameOf: (id: string) => string;
  /** zx_20261204_2 S3：跨机回传成果物账（无该键 ⇒ 卡片不渲染）。 */
  remoteArtifacts?: unknown;
}

export function TaskDispatchMeta(props: TaskDispatchMetaProps): ReactNode {
  const { dispatchDecision, dispatchView, dispatchPreview } = props.dispatch;
  const { remoteNameOf, remoteArtifacts } = props;
  return (
    <>
                  {/* zx_20261023_5 批一（意义即使用）: 派单理由三行——与真派共用同一把尺
                      （`decideCreateDispatch`），界面说什么就是派发器判什么，不另立一套"看着能派"。 */}
                  {dispatchView && (
                    <div className="mt-2 flex flex-wrap items-center gap-1.5 text-mini" title="判据与真派同一把尺（collab-dispatch.decideCreateDispatch）">
                      <span className="font-medium text-ink-soft">协同派单</span>
                      <span className={`px-1.5 py-0.5 rounded-full font-medium ${dispatchView.eligible ? 'bg-ok-soft text-ok' : 'bg-paper text-ink-soft'}`}>
                        {dispatchView.eligible ? '可外派' : dispatchView.label}
                      </span>
                      {dispatchView.lines.map((l: any) => (
                        <span key={l.key} className="px-1.5 py-0.5 rounded bg-paper text-ink-mute">{l.label}：{l.value}</span>
                      ))}
                    </div>
                  )}
                  {/* zx_20261112_2 B1：**这次建单实际怎么处置的**——已派给谁 / 留在本机的原因 / 外派未成。
                      旧任务无此账 ⇒ 不渲染（不把"当时没记"说成"没派"）。 */}
                  {dispatchDecision && (
                    <div className="mt-1 flex flex-wrap items-center gap-1.5 text-mini" title="建单当刻的派发结局（落 context_json.dispatch_decision）">
                      <span className="font-medium text-ink-soft">派发结局</span>
                      {dispatchDecision.ok ? (
                        <span className="px-1.5 py-0.5 rounded-full font-medium bg-ok-soft text-ok">
                          {dispatchDecision.mode === 'readonly-remote'
                            ? `已派给 ${dispatchDecision.nodeId ? (remoteNameOf(dispatchDecision.nodeId) || dispatchDecision.nodeId.slice(0, 8)) : '（未记目标）'} 做只读分析${dispatchDecision.repoUrl ? `（${dispatchDecision.repoUrl}${dispatchDecision.repoRef ? ` @ ${dispatchDecision.repoRef.slice(0, 8)}` : ''}）` : ''}`
                            : `已外派给 ${dispatchDecision.nodeId ? (remoteNameOf(dispatchDecision.nodeId) || dispatchDecision.nodeId.slice(0, 8)) : '（未记目标）'}`}
                        </span>
                      ) : (
                        <span className={`px-1.5 py-0.5 rounded-full font-medium ${dispatchDecision.attempted ? 'bg-warn-soft text-warn' : 'bg-paper text-ink-soft'}`}>
                          {dispatchDecision.attempted ? `外派未成：${dispatchDecision.label}` : `留在本机：${dispatchDecision.label}`}
                        </span>
                      )}
                    </div>
                  )}
                  {/* zx_20261122_3 M5「账·见」：这单真派出去时**会带出什么**（与真发同一函数；只读预览）。 */}
                  {dispatchPreview && (() => {
                    const g = dispatchPreview.gate;
                    const label = g.carryable
                      ? `将带出 ${dispatchPreview.cards.length} 张（≤150 token）`
                      : g.reason === 'project-off' ? '本项目未开启随单知识'
                        : g.reason === 'team-locked' ? '团队版能力未解锁'
                          : g.reason === 'unreadable' ? '开关读不到（按关处置）'
                            : g.reason === 'no-project' ? '无项目上下文，不带'
                              : '不带';
                    return (
                      <details className="mt-1 text-mini text-ink-mute">
                        <summary className="cursor-pointer select-none">随单知识：{label}</summary>
                        {dispatchPreview.cards.length > 0 ? (
                          <ul className="mt-1 space-y-0.5 pl-4">
                            {dispatchPreview.cards.map((c: any, i: any) => (
                              <li key={`${c.kind}-${i}`} className="list-disc">
                                <span className="text-ink-mute">【{c.kindLabel}】</span>{c.text}
                              </li>
                            ))}
                          </ul>
                        ) : <p className="mt-1 text-ink-mute">{g.teamReason ?? '当前无可带出的知识卡。'}</p>}
                      </details>
                    );
                  })()}
                  <TaskRemoteArtifactsCard data={remoteArtifacts} />
    </>
  );
}
