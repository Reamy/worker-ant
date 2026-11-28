/**
 * zx_20261128_1 片 9：产出校验面板。**整块原样搬出**（JSX 与注释逐字未改）。
 */
import type { ReactNode } from 'react';
import { Check } from 'lucide-react';
import { FoldHead, FOLD_DETAILS_CLASS, FOLD_SUMMARY_CLASS } from './FoldHead';

export interface TaskValidationCardProps { outputValidations: any }

export function TaskValidationCard({ outputValidations }: TaskValidationCardProps): ReactNode {
  return (
    <>
                  <details className={FOLD_DETAILS_CLASS}>
                    <summary className={FOLD_SUMMARY_CLASS}>
                      <FoldHead><Check className="w-4 h-4 text-ok"/>产出物验证 ({outputValidations.length})</FoldHead>
                    </summary>
                    <div className="px-4 pb-4 space-y-1.5">
                      {outputValidations.map((v: any, i: any) => (
                        <div key={i} className={`border-l-2 pl-3 py-1 ${v.sufficient ? 'border-ok/30 bg-ok-soft/50' : 'border-bad/30 bg-bad-soft/50'}`}>
                          <div className="flex items-center gap-2 text-xs flex-wrap">
                            <span className={`shrink-0 ${v.sufficient ? 'text-ok' : 'text-bad'}`}>{v.sufficient ? '✓ 充分' : '✗ 不充分'}</span>
                            <span className="font-mono text-ink-soft truncate flex-1" title={v.file}>{v.file}</span>
                            {v.confidence != null && <span className="text-ink-mute shrink-0">置信 {Math.round(v.confidence*100)}%</span>}
                          </div>
                          {v.missingAspects && v.missingAspects.length>0 && <p className="text-xs text-warn mt-0.5">缺失: {v.missingAspects.join('、')}</p>}
                          {v.suggestion && <p className="text-xs text-ink-soft mt-0.5">建议: {v.suggestion}</p>}
                        </div>
                      ))}
                    </div>
                  </details>
    </>
  );
}
