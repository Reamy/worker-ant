/**
 * zx_20261022_3 批九：一条用量条（S1 分区化时从 `SettingsPage.tsx` 原样搬来，行为一字未改）。
 *
 * `limit === 0` = 不限（不画进度，避免「0 上限」的误读）；颜色只在**达到上限**时转红——
 * 不到上限就只是「用了多少」，不是告警。数字全部由 main 侧 `core/tier-usage.ts` 给，本组件只画。
 */
export default function UsageBar({ label, used, limit }: { label: string; used: number; limit: number }) {
  const unlimited = limit === 0;
  const reached = !unlimited && used >= limit;
  const pct = unlimited ? 0 : Math.min(100, Math.round((used / Math.max(1, limit)) * 100));
  return (
    <div>
      <div className="flex justify-between text-xs">
        <span className="text-ink-mute">{label}</span>
        <span className={`tnum ${reached ? 'font-medium text-bad' : 'text-ink-soft'}`}>
          {unlimited ? `${used}（不限）` : `${used}/${limit}`}
        </span>
      </div>
      {!unlimited && (
        <div className="h-1.5 bg-paper rounded mt-1 overflow-hidden">
          <div className={`h-full rounded ${reached ? 'bg-bad' : 'bg-accent'}`} style={{ width: `${pct}%` }} />
        </div>
      )}
    </div>
  );
}
