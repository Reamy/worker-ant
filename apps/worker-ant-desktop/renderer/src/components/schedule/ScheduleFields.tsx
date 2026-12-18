/**
 * zx_20261216_3：定时任务表单共用控件（SchedulesPage 新建/编辑 + TasksPage 新建任务「定时执行」+ 编辑任务「定时计划」）。
 *
 * 全部使用中文人话：
 *   · TaskPrioritySelect：普通 / 优先 / 紧急 / 最高（与任务表单同一份 TASK_PRIORITY_OPTIONS）；
 *   · OnceDateTimePicker：年 / 月 / 日 / 时 / 分 下拉（中文单位，不依赖浏览器 locale 的 datetime-local）；
 *   · MultiSelectDropdown：下拉多选（星期 / 每月几号）；
 *   · CronBuilder：重复方式下拉（每天 / 工作日 / 每周 / 每月 / 自定义 cron 高级）+ 时/分下拉 + 人话预览；
 *   · ScheduleKindFields：三形态统一切换区（一次性 / 每隔几分钟 / 按周期重复）。
 */
import { useEffect, useRef, useState } from 'react';
import { ChevronDown } from 'lucide-react';
import {
  MONTH_DAY_OPTIONS,
  TASK_PRIORITY_OPTIONS,
  WEEKDAY_OPTIONS,
  WEEKDAY_ORDER,
  browserTimezone,
  buildCron,
  composeLocalDateTimeInput,
  daysInMonth,
  defaultOnceLocalInput,
  describeCron,
  formatChineseDateTime,
  formatChineseDateTimeInZone,
  parseCronForBuilder,
  parseLocalDateTimeInput,
  priorityLabel,
  timezoneLabel,
  timezoneOptions,
  type CronBuilderState,
} from '../../lib/schedule-form';

const INPUT_CLS = 'w-full rounded-control border border-line bg-paper px-2.5 py-1.5 text-sm focus:outline-none focus:ring-2 focus:ring-accent';
const LABEL_CLS = 'mb-1 block text-xs text-ink-soft';

export function TaskPrioritySelect({
  value,
  onChange,
  className = INPUT_CLS,
}: {
  value: number;
  onChange: (value: number) => void;
  className?: string;
}) {
  const v = Math.trunc(Number(value) || 0);
  const has = TASK_PRIORITY_OPTIONS.some((o) => o.value === v);
  const opts = has ? TASK_PRIORITY_OPTIONS : [...TASK_PRIORITY_OPTIONS, { value: v, label: priorityLabel(v) }];
  return (
    <select value={v} onChange={(e) => onChange(Number(e.target.value))} className={className}>
      {opts.map((o) => (
        <option key={o.value} value={o.value}>{o.label}</option>
      ))}
    </select>
  );
}

export function MultiSelectDropdown({
  label,
  options,
  values,
  onChange,
  order = [],
}: {
  label: string;
  options: Array<{ value: number; label: string }>;
  values: number[];
  onChange: (next: number[]) => void;
  order?: readonly number[];
}) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', onDown);
    return () => document.removeEventListener('mousedown', onDown);
  }, [open]);

  const ordered = order.length > 0
    ? order.filter((v) => values.includes(v))
    : options.filter((o) => values.includes(o.value)).map((o) => o.value);
  const labels = ordered
    .map((v) => options.find((o) => o.value === v)?.label)
    .filter((x): x is string => Boolean(x));
  const summary = labels.length === 0
    ? '请选择'
    : labels.length <= 4
      ? labels.join('、')
      : `${labels.slice(0, 3).join('、')} 等 ${labels.length} 项`;

  const toggle = (v: number) => {
    onChange(values.includes(v) ? values.filter((x) => x !== v) : [...values, v]);
  };

  return (
    <div className="relative" ref={ref}>
      <label className={LABEL_CLS}>{label}</label>
      <button
        type="button"
        aria-haspopup="listbox"
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
        className={`${INPUT_CLS} flex items-center justify-between gap-2 text-left`}
      >
        <span className={labels.length === 0 ? 'text-ink-mute' : 'text-ink'}>{summary}</span>
        <ChevronDown className="h-3.5 w-3.5 shrink-0 text-ink-mute" aria-hidden="true" />
      </button>
      {open && (
        <div
          role="listbox"
          aria-multiselectable="true"
          className="absolute z-30 mt-1 max-h-64 w-full min-w-[180px] overflow-y-auto rounded-control border border-line bg-surface p-1 shadow-card"
        >
          <div className="flex items-center justify-between border-b border-line px-2 py-1 text-xs">
            <button type="button" className="text-accent hover:underline" onClick={() => onChange(options.map((o) => o.value))}>全选</button>
            <button type="button" className="text-ink-mute hover:text-ink" onClick={() => onChange([])}>清空</button>
          </div>
          {options.map((o) => (
            <label key={o.value} className="flex cursor-pointer items-center gap-2 rounded px-2 py-1 text-sm hover:bg-paper">
              <input type="checkbox" checked={values.includes(o.value)} onChange={() => toggle(o.value)} />
              <span>{o.label}</span>
            </label>
          ))}
        </div>
      )}
    </div>
  );
}

function TimeSelectFields({
  hour,
  minute,
  onChange,
}: {
  hour: number;
  minute: number;
  onChange: (hour: number, minute: number) => void;
}) {
  const pad = (n: number) => String(n).padStart(2, '0');
  return (
    <div className="flex flex-wrap items-end gap-2">
      <div>
        <label className={LABEL_CLS}>小时</label>
        <select
          aria-label="小时"
          className="w-24 rounded-control border border-line bg-paper px-2.5 py-1.5 text-sm focus:outline-none focus:ring-2 focus:ring-accent"
          value={hour}
          onChange={(e) => onChange(Number(e.target.value), minute)}
        >
          {Array.from({ length: 24 }, (_, h) => (
            <option key={h} value={h}>{pad(h)} 时</option>
          ))}
        </select>
      </div>
      <div>
        <label className={LABEL_CLS}>分钟</label>
        <select
          aria-label="分钟"
          className="w-24 rounded-control border border-line bg-paper px-2.5 py-1.5 text-sm focus:outline-none focus:ring-2 focus:ring-accent"
          value={minute}
          onChange={(e) => onChange(hour, Number(e.target.value))}
        >
          {Array.from({ length: 60 }, (_, m) => (
            <option key={m} value={m}>{pad(m)} 分</option>
          ))}
        </select>
      </div>
    </div>
  );
}

/** 周期性规则构建器（替代手写 cron）：每天 / 工作日 / 每周多选 / 每月多选 / 自定义高级。 */
export function CronBuilder({ value, onChange }: { value: string; onChange: (cron: string) => void }) {
  const [state, setState] = useState<CronBuilderState>(() => parseCronForBuilder(value));
  const lastEmittedRef = useRef(value);
  useEffect(() => {
    if (value !== lastEmittedRef.current) {
      lastEmittedRef.current = value;
      setState(parseCronForBuilder(value));
    }
  }, [value]);

  function patch(next: CronBuilderState) {
    setState(next);
    const cron = next.mode === 'custom' ? next.custom.trim() : buildCron(next);
    lastEmittedRef.current = cron;
    onChange(cron);
  }

  function changeMode(mode: CronBuilderState['mode']) {
    const next: CronBuilderState = { ...state, mode };
    if (mode === 'weekly' && next.weekdays.length === 0) next.weekdays = [1];
    if (mode === 'monthly' && next.monthDays.length === 0) next.monthDays = [1];
    if (mode === 'custom' && !next.custom) next.custom = value || buildCron({ ...state, mode: 'daily' });
    patch(next);
  }

  const effectiveCron = state.mode === 'custom' ? state.custom.trim() : buildCron(state);
  return (
    <div className="space-y-2 rounded-control border border-line bg-paper p-3">
      <div>
        <label className={LABEL_CLS}>重复方式（直接选，不用懂 cron）</label>
        <select
          aria-label="重复方式"
          className="w-full rounded-control border border-line bg-surface px-2.5 py-1.5 text-sm focus:outline-none focus:ring-2 focus:ring-accent"
          value={state.mode}
          onChange={(e) => changeMode(e.target.value as CronBuilderState['mode'])}
        >
          <option value="daily">每天</option>
          <option value="weekdays">工作日（周一至周五）</option>
          <option value="weekly">每周（可多选星期几）</option>
          <option value="monthly">每月（可多选几号）</option>
          <option value="custom">自定义 cron（高级）</option>
        </select>
      </div>
      {state.mode === 'weekly' && (
        <MultiSelectDropdown
          label="每周哪几天执行（可多选）"
          options={WEEKDAY_OPTIONS}
          values={state.weekdays}
          order={WEEKDAY_ORDER}
          onChange={(weekdays) => patch({ ...state, weekdays })}
        />
      )}
      {state.mode === 'monthly' && (
        <MultiSelectDropdown
          label="每月哪几天执行（可多选）"
          options={MONTH_DAY_OPTIONS}
          values={state.monthDays}
          onChange={(monthDays) => patch({ ...state, monthDays })}
        />
      )}
      {state.mode !== 'custom' && (
        <TimeSelectFields
          hour={state.hour}
          minute={state.minute}
          onChange={(hour, minute) => patch({ ...state, hour, minute })}
        />
      )}
      {state.mode === 'custom' && (
        <div>
          <label className={LABEL_CLS}>cron 表达式（5 段：分 时 日 月 周，高级用户）</label>
          <input
            className="w-full max-w-xs rounded-control border border-line bg-surface px-2.5 py-1.5 font-mono text-sm focus:outline-none focus:ring-2 focus:ring-accent"
            value={state.custom}
            onChange={(e) => patch({ ...state, custom: e.target.value })}
            placeholder="0 9 * * 1-5"
          />
        </div>
      )}
      <p className="text-xs text-ink-soft">
        实际规则：<span className="font-medium text-ink">{describeCron(effectiveCron)}</span>
        {state.mode !== 'custom' && <span className="ml-2 font-mono text-micro text-ink-mute">（cron：{effectiveCron || '—'}）</span>}
      </p>
    </div>
  );
}

/** 一次性执行时间：年 / 月 / 日 / 时 / 分 中文下拉（本地时区）。 */
export function OnceDateTimePicker({
  value,
  onChange,
  label = '执行时间（本地时区）',
}: {
  value: string;
  onChange: (localDateTime: string) => void;
  label?: string;
}) {
  const fallbackParts = parseLocalDateTimeInput(defaultOnceLocalInput())!;
  const parsed = parseLocalDateTimeInput(value);
  useEffect(() => {
    if (!parseLocalDateTimeInput(value)) onChange(defaultOnceLocalInput());
    // 只在挂载/值变为空时预填一次，避免覆盖用户输入
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const base = parsed ?? fallbackParts;
  const nowYear = new Date().getFullYear();
  const yearSet = new Set<number>();
  for (let y = nowYear - 1; y <= nowYear + 5; y++) yearSet.add(y);
  yearSet.add(base.year);
  const years = [...yearSet].sort((a, b) => a - b);
  const maxDay = daysInMonth(base.year, base.month);
  const setPart = (patch: Partial<typeof base>) => onChange(composeLocalDateTimeInput({ ...base, ...patch }));

  return (
    <div className="space-y-1.5">
      <label className={LABEL_CLS}>{label}</label>
      <div className="flex flex-wrap items-end gap-2">
        <select aria-label="年" className="w-28 rounded-control border border-line bg-paper px-2 py-1.5 text-sm" value={base.year} onChange={(e) => setPart({ year: Number(e.target.value) })}>
          {years.map((y) => <option key={y} value={y}>{y} 年</option>)}
        </select>
        <select aria-label="月" className="w-24 rounded-control border border-line bg-paper px-2 py-1.5 text-sm" value={base.month} onChange={(e) => setPart({ month: Number(e.target.value) })}>
          {Array.from({ length: 12 }, (_, i) => i + 1).map((m) => <option key={m} value={m}>{m} 月</option>)}
        </select>
        <select aria-label="日" className="w-24 rounded-control border border-line bg-paper px-2 py-1.5 text-sm" value={base.day} onChange={(e) => setPart({ day: Number(e.target.value) })}>
          {Array.from({ length: maxDay }, (_, i) => i + 1).map((d) => <option key={d} value={d}>{d} 日</option>)}
        </select>
        <select aria-label="时" className="w-24 rounded-control border border-line bg-paper px-2 py-1.5 text-sm" value={base.hour} onChange={(e) => setPart({ hour: Number(e.target.value) })}>
          {Array.from({ length: 24 }, (_, h) => h).map((h) => <option key={h} value={h}>{String(h).padStart(2, '0')} 时</option>)}
        </select>
        <select aria-label="分" className="w-24 rounded-control border border-line bg-paper px-2 py-1.5 text-sm" value={base.minute} onChange={(e) => setPart({ minute: Number(e.target.value) })}>
          {Array.from({ length: 60 }, (_, m) => m).map((m) => <option key={m} value={m}>{String(m).padStart(2, '0')} 分</option>)}
        </select>
      </div>
      <p className="text-xs text-ink-soft">将在此时间执行：<span className="font-medium text-ink">{formatChineseDateTime(composeLocalDateTimeInput(base))}</span></p>
    </div>
  );
}

/** 定时时区选择（用户补充：定时任务缺少显式时区，避免时间算错/看不见基准）。 */
export function ScheduleTimezoneSelect({
  value,
  onChange,
  label = '时区（周期规则按此时区解释）',
}: {
  value: string;
  onChange: (tz: string) => void;
  label?: string;
}) {
  const localTz = browserTimezone();
  const opts = timezoneOptions(localTz);
  const selected = String(value ?? '').trim();
  const has = opts.some((o) => o.value === selected);
  const nowText = formatChineseDateTimeInZone(new Date(), selected || localTz);
  return (
    <div className="space-y-1">
      <label className={LABEL_CLS}>{label}</label>
      <div className="flex flex-wrap items-center gap-2">
        <select
          aria-label="时区"
          className="w-full max-w-md rounded-control border border-line bg-surface px-2.5 py-1.5 text-sm focus:outline-none focus:ring-2 focus:ring-accent"
          value={selected}
          onChange={(e) => onChange(e.target.value)}
        >
          {!has ? <option value={selected}>{timezoneLabel(selected, localTz)}</option> : null}
          {opts.map((o) => (
            <option key={o.value || '__local__'} value={o.value}>{o.label}</option>
          ))}
        </select>
        <span className="text-xs text-ink-mute">此时区当前时间：{nowText}</span>
      </div>
      <p className="text-xs text-ink-mute">
        每天 / 工作日 / 每周 / 每月 / 每隔几分钟都按此时区计算下次触发时间；一次性定时按上面选择的年月日时分（本机时区）换算为绝对时刻执行。
      </p>
    </div>
  );
}

/** 定时触发形态统一区：一次性定时 / 每隔几分钟 / 按周期重复 + 时区。 */
export function ScheduleKindFields({
  kind,
  setKind,
  runAt,
  setRunAt,
  intervalMinutes,
  setIntervalMinutes,
  cron,
  setCron,
  timezone,
  setTimezone,
}: {
  kind: 'once' | 'interval' | 'cron';
  setKind: (k: 'once' | 'interval' | 'cron') => void;
  runAt: string;
  setRunAt: (v: string) => void;
  intervalMinutes: string;
  setIntervalMinutes: (v: string) => void;
  cron: string;
  setCron: (v: string) => void;
  timezone: string;
  setTimezone: (v: string) => void;
}) {
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-4 text-xs text-ink-soft">
        <label className="flex items-center gap-1.5">
          <input type="radio" checked={kind === 'once'} onChange={() => setKind('once')} /> 一次性定时
        </label>
        <label className="flex items-center gap-1.5">
          <input type="radio" checked={kind === 'interval'} onChange={() => setKind('interval')} /> 每隔几分钟
        </label>
        <label className="flex items-center gap-1.5">
          <input type="radio" checked={kind === 'cron'} onChange={() => setKind('cron')} /> 按周期重复（每天 / 每周 / 每月）
        </label>
      </div>
      {kind === 'once' && <OnceDateTimePicker value={runAt} onChange={setRunAt} />}
      {kind === 'interval' && (
        <div>
          <label className={LABEL_CLS}>每隔多少分钟执行一次</label>
          <div className="flex items-center gap-2">
            <input
              type="number"
              min={1}
              step={1}
              className="w-32 rounded-control border border-line bg-paper px-2.5 py-1.5 text-sm"
              value={intervalMinutes}
              onChange={(e) => setIntervalMinutes(e.target.value)}
            />
            <span className="text-xs text-ink-soft">分钟</span>
          </div>
        </div>
      )}
      {kind === 'cron' && <CronBuilder value={cron} onChange={setCron} />}
      <ScheduleTimezoneSelect value={timezone} onChange={setTimezone} />
    </div>
  );
}
