/**
 * zx_20261128_1 片 9：随单知识预览（`dispatchKnowledge`）——**整块原样搬出**。
 */
import type { ReactNode } from 'react';

export interface TaskKnowledgeCardProps {
  dispatchKnowledge: any[];
  dispatchKnowledgeFrom: any;
}

export function TaskKnowledgeCard({ dispatchKnowledge, dispatchKnowledgeFrom }: TaskKnowledgeCardProps): ReactNode {
  return (
                          <details className="text-mini text-ink-mute">
                            <summary className="cursor-pointer select-none">
                              随单知识 {dispatchKnowledge.length} 张
                              {dispatchKnowledgeFrom ? `（来自 ${dispatchKnowledgeFrom.slice(0, 8)}）` : '（来自对端）'}
                            </summary>
                            <ul className="mt-1 space-y-0.5 pl-4">
                              {dispatchKnowledge.map((c, i) => (
                                <li key={`${c.kind}-${i}`} className="list-disc">
                                  <span className="text-ink-mute">【{c.kindLabel}】</span>{c.text}
                                </li>
                              ))}
                            </ul>
                          </details>
  );
}
