/**
 * zx_20261217_2 S4：任务详情「证据」段的**五维标准卡小表**（维度 / 得分 / 阈值 / 来源）。
 *
 * 三条口径：
 *   ① 只读 `context_json.quality_rubric`（S4 落账，带版本）——**不重算**、不新增取数路径；
 *   ② 旧任务没有这笔账 ⇒ 如实显示「未按标准卡评分」——**不补 0、不编分**；
 *   ③ 维度名/阈值/来源只引 `eval-rubric.ts` 那一份真源（不手抄第二份表）。
 */
import { RUBRIC_DIMENSIONS, RUBRIC_DIMENSION_SPECS } from '../../../../src/main/core/eval-rubric.js';
import { readQualityRubricRecord } from '../../../../src/main/core/quality-rubric-chain.js';

const BAND_LABEL: Record<string, string> = { high: '高带', mid: '中带', low: '低带' };

export function TaskRubricCard({ ctx }: { ctx: unknown }) {
  const rec = readQualityRubricRecord(ctx);
  if (!rec) {
    return (
      <div className="px-4 py-3">
        <h4 className="font-medium text-lead flex items-center gap-1">评价标准卡（五维）</h4>
        <p className="text-xs text-ink-mute mt-1">未按标准卡评分（该任务无标准卡账；不补 0、不编分）。</p>
      </div>
    );
  }
  const bandText = rec.band ? BAND_LABEL[rec.band] ?? rec.band : '未判';
  return (
    <div className="px-4 py-3">
      <h4 className="font-medium text-lead flex items-center gap-1">
        评价标准卡（五维）
        <span className="text-xs font-normal text-ink-mute">v{rec.version} · 总分 {rec.total ?? '—'}（{bandText}）· 覆盖 {Math.round(rec.coverage * 100)}%</span>
      </h4>
      <table className="mt-2 w-full text-xs">
        <thead>
          <tr className="text-ink-mute">
            <th className="text-left font-normal py-0.5">维度</th>
            <th className="text-right font-normal py-0.5">得分</th>
            <th className="text-right font-normal py-0.5">阈值</th>
            <th className="text-left font-normal py-0.5 pl-2">来源</th>
          </tr>
        </thead>
        <tbody>
          {RUBRIC_DIMENSIONS.map((id) => {
            const spec = RUBRIC_DIMENSION_SPECS[id];
            const score = rec.dims[id];
            const isLow = typeof score === 'number' && score < spec.bands.mid;
            return (
              <tr key={id} className="border-t border-line">
                <td className="py-0.5">{spec.label}<span className="text-ink-mute">（{id}）</span>{spec.required ? <span className="text-warn"> *</span> : null}</td>
                <td className={`py-0.5 text-right font-mono ${isLow ? 'text-bad' : ''}`}>{typeof score === 'number' ? score : '—（未测）'}</td>
                <td className="py-0.5 text-right font-mono text-ink-mute">≥{spec.bands.high} / ≥{spec.bands.mid}</td>
                <td className="py-0.5 pl-2 text-ink-mute">{spec.source}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
