/** zx_20261202_5 S8：事件时间线折叠块（从 TaskDetailPage 抽出，压页面行数棘轮）。 */
import { ChevronRight, History } from 'lucide-react';
import { Section } from '../ui/Card';
import { formatTimeOrRaw } from '../../lib/format';

export function TaskEventTimeline({ events, show, onToggle }: {
  events: Array<Record<string, unknown>>;
  show: boolean;
  onToggle: () => void;
}) {
  if (events.length === 0) return null;
  return (
    <Section padded={false} className="p-4">
      <button type="button" onClick={onToggle} className="w-full text-left font-medium text-sm text-ink-mute flex items-center gap-1">
        <ChevronRight className={`w-4 h-4 text-ink-mute shrink-0 transition-transform ${show ? 'rotate-90' : ''}`} />
        <History className="w-4 h-4 shrink-0" />事件时间线 ({events.length})
      </button>
      {show && <div className="space-y-1.5 max-h-60 overflow-y-auto mt-3">
        {events.map((e, i) => {
          const payload = typeof e.payload === 'string' ? (() => { try { return JSON.parse(e.payload as string); } catch { return {}; } })() : (e.payload as Record<string, unknown> || {});
          return (
            <div key={i} className="flex items-start gap-2 text-xs py-1">
              <span className="text-ink-mute flex-shrink-0 w-32">{formatTimeOrRaw(e.occurred_at as string)}</span>
              <span className={`px-1.5 py-0.5 rounded-full text-micro flex-shrink-0 ${(e.event_type as string)?.includes('completed') ? 'bg-ok-soft text-ok' : (e.event_type as string)?.includes('failed') ? 'bg-bad-soft text-bad' : 'bg-accent-soft text-accent'}`}>{e.event_type as string}</span>
              <span className="text-ink-mute truncate">{JSON.stringify(payload).slice(0, 80)}</span>
            </div>
          );
        })}
      </div>}
    </Section>
  );
}
