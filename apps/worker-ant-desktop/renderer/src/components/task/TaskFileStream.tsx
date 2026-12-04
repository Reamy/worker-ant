/** zx_20261202_5 S8：文件变更折叠块（从 TaskDetailPage 抽出，压页面行数棘轮）。 */
import { FileText } from 'lucide-react';
import { FileChangeItem } from './FileChangeItem';
import { FoldHead, FOLD_DETAILS_CLASS, FOLD_SUMMARY_CLASS } from './FoldHead';

export function TaskFileStream({ fileStream, fileTotal, executingNow }: {
  fileStream: Array<Record<string, unknown>>;
  fileTotal: number;
  executingNow: boolean;
}) {
  if (fileStream.length === 0) return null;
  return (
    <details className={FOLD_DETAILS_CLASS}>
      <summary className={FOLD_SUMMARY_CLASS}>
        <FoldHead><FileText className="w-4 h-4 text-accent" />{executingNow ? '实时文件变更' : '文件变更'} ({Math.max(fileStream.length, fileTotal)})</FoldHead>
      </summary>
      <div className="px-4 pb-4">
        {fileTotal > fileStream.length && <div className="text-micro text-ink-mute mb-1">共 {fileTotal} 条，显示最近 {fileStream.length} 条</div>}
        <div className="space-y-2 max-h-80 overflow-y-auto">{fileStream.map((f, i) => <FileChangeItem key={i} f={f} />)}</div>
      </div>
    </details>
  );
}
