/**
 * zx_20261128_1 片 3：任务目标卡（含内联编辑）。
 *
 * **JSX 逐字搬出**；扫描器实测 7 个依赖，按语义分两组（`goal` / `edit`）。
 */
import type { ReactNode } from 'react';
import { Edit, Target } from 'lucide-react';

export interface TaskGoalCardProps {
  goal: { goalInfo: any; task: { id: string } };
  edit: {
    showGoalEdit: boolean; setShowGoalEdit: (v: boolean) => void;
    goalEditText: string; setGoalEditText: (v: string) => void;
    handleSaveGoal: (taskId: string) => void | Promise<void>;
  };
}

export function TaskGoalCard(props: TaskGoalCardProps): ReactNode {
  const { goalInfo, task } = props.goal;
  const { showGoalEdit, setShowGoalEdit, goalEditText, setGoalEditText, handleSaveGoal } = props.edit;
  return (
                  <div className="bg-surface rounded-control border p-4">
                    <h4 className="font-medium mb-2 text-sm flex items-center gap-1"><Target className="w-4 h-4 text-ok"/>任务目标<button onClick={() => { setGoalEditText(goalInfo?.goal || ''); setShowGoalEdit(!showGoalEdit); }} className="ml-auto text-xs text-accent hover:text-accent" title="纠正目标（回写 context_json.task_goal，重启/恢复后生效）"><Edit className="w-3.5 h-3.5 inline"/> 纠正</button></h4>
                    {goalInfo.goal && <p className="text-sm text-ink-soft mb-1"><span className="text-xs text-ink-mute">核心目标：</span>{goalInfo.goal}</p>}
                    {goalInfo.success_criteria && <p className="text-sm text-ink-soft mb-1"><span className="text-xs text-ink-mute">成功标准：</span>{goalInfo.success_criteria}</p>}
                    {goalInfo.principalContradiction && <p className="text-sm text-ink-soft mb-1"><span className="text-xs text-ink-mute">主要矛盾：</span>{goalInfo.principalContradiction}</p>}
                    {goalInfo.investigate.length > 0 && (
                      <div className="text-sm text-ink-soft">
                        <span className="text-xs text-ink-mute">执行前先调查：</span>
                        <ul className="list-disc list-inside mt-0.5 space-y-0.5">
                          {goalInfo.investigate.map((item: any, i: any) => <li key={i} className="text-xs text-ink-soft">{item}</li>)}
                        </ul>
                      </div>
                    )}
                    {showGoalEdit && (
                      <div className="flex items-center gap-2 mt-2">
                        <input value={goalEditText} onChange={e => setGoalEditText(e.target.value)} onKeyDown={e => { if (e.key === 'Enter') handleSaveGoal(task.id); }} className="flex-1 px-2 py-1 border rounded text-xs" placeholder="输入纠正后的核心目标，回车保存"/>
                        <button onClick={() => handleSaveGoal(task.id)} disabled={!goalEditText.trim()} className="px-2 py-1 bg-ok text-paper rounded text-xs hover:bg-ok disabled:opacity-50">保存</button>
                      </div>
                    )}
                  </div>
  );
}
