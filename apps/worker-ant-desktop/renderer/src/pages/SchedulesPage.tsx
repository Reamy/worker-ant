/**
 * zx_20261215_2 S2（主线一·定时任务）：**定时任务管理页**（`/schedules`）。
 *
 * 它是什么：把「到点自动干活」的计划摆出来——新建 / 启停 / 删除 / 看下次触发与最近一次任务。
 * 到点后主进程扫描器会以 `source='cron'` 落一条 `wa_tasks`（pending），由既有 `task-scheduler`
 * 拾起执行——**本页只配计划**，不另造执行器。
 *
 * 入口约定（为什么不在 `navConfig.ts`）：导航真源仍是 24 项（`rr_zx_20261204_8_s1` 等钉死）——
 *   本页与 `/self-evolve` 同款：**下钻页，不进一级导航**，由「运维 → cron 心跳」卡片进入。
 *
 * 纪律：
 *   · 列表读不到 ⇒ 如实显示错误（不把读不到显示成 0 条）；
 *   · 表单校验：prompt 非空、cron 5 段（主进程 `parseCron` 是唯一真源，页面只做轻量提示）、
 *     「每 N 分钟」为正整数（换算成 `intervalSeconds = N × 60` 传主进程）；
 *   · 新建 interval（「每 N 分钟」）按用户裁定：**新建即到点**——下一扫描跳（≤20s）就会落行；
 *     cron 则取下一格（例如每天 9:00 不会被新建即跑）。
 */
import { useCallback, useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { PageHeader, Button, Section, EmptyState } from '../components/ui';
import { confirmDialog, notifyDialog } from '../lib/dialog';
import { schedules as scheduleIpc, projects as projectsApi, positions as positionsApi, type ScheduleView, type Position } from '../lib/ipc';
import { formatDbTime } from '../lib/deliverable-view';
import { browserTimezone, describeCron, formatChineseDateTime, isoToLocalDateTimeInput, priorityLabel, timezoneLabel } from '../lib/schedule-form';
import { ScheduleKindFields, TaskPrioritySelect } from '../components/schedule/ScheduleFields';
import { Clock, Plus, RefreshCw, Trash2, Play, Pause, Pencil } from 'lucide-react';

/** 形态展示：cron 用人话描述（每天/工作日/每周/每月；复杂规则才回显原文）；一次性用中文时间。 */
function scheduleExprLabel(s: ScheduleView): string {
  if (s.kind === 'once') {
    const at = s.next_run_at || s.last_run_at;
    const local = isoToLocalDateTimeInput(at);
    return local ? `一次性 · ${formatChineseDateTime(local)}` : '一次性（已执行）';
  }
  if (s.kind === 'interval') {
    const sec = Number(s.interval_seconds ?? 0);
    if (sec > 0 && sec % 60 === 0) return `每 ${sec / 60} 分钟`;
    return `每 ${sec} 秒`;
  }
  return describeCron(s.cron);
}

const OWNER_LABEL: Record<string, string> = {
  generic: '通用计划',
  project: '项目 cron',
  routine: '岗位例行',
};

interface ProjectOption { id: string; name: string; status?: string }

export default function SchedulesPage() {
  const navigate = useNavigate();
  const [items, setItems] = useState<ScheduleView[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [busyId, setBusyId] = useState('');
  const [projects, setProjects] = useState<ProjectOption[]>([]);
  const [positions, setPositions] = useState<Position[]>([]);

  // 新建 / 编辑表单（zx_20261215_5：支持调整通用计划，含一次性；zx_20261216_2 B2：补全标题/描述/项目/岗位/优先级）
  const [showForm, setShowForm] = useState(false);
  const [editingId, setEditingId] = useState('');
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [projectId, setProjectId] = useState('');
  const [positionId, setPositionId] = useState('');
  const [priority, setPriority] = useState(0);
  const [timezone, setTimezone] = useState(() => browserTimezone());
  const [prompt, setPrompt] = useState('');
  const [acceptance, setAcceptance] = useState('');
  const [kind, setKind] = useState<'cron' | 'interval' | 'once'>('interval');
  const [cron, setCron] = useState('0 9 * * *');
  const [intervalMinutes, setIntervalMinutes] = useState('1');
  const [runAt, setRunAt] = useState('');
  const [formError, setFormError] = useState('');
  const [creating, setCreating] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const d = await scheduleIpc.list();
      setItems(d.items ?? []);
    } catch (e) {
      setError((e as Error).message || '读不到定时计划');
    }
    setLoading(false);
  }, []);

  useEffect(() => { void load(); }, [load]);
  useEffect(() => {
    projectsApi.list()
      .then((r) => {
        const list = Array.isArray(r) ? r as unknown as ProjectOption[] : [];
        setProjects(list);
      })
      .catch(() => { /* 项目列表读不到不阻断计划列表；编辑表单项目下拉留空 */ });
  }, []);
  // 表单所属项目变化/打开时加载该项目可指派岗位（不指派也可保存）。
  useEffect(() => {
    if (!showForm || !projectId) { setPositions([]); return; }
    let cancelled = false;
    positionsApi.forProject(projectId)
      .then((r) => { if (!cancelled) setPositions(Array.isArray(r.positions) ? r.positions : []); })
      .catch(() => { if (!cancelled) setPositions([]); });
    return () => { cancelled = true; };
  }, [showForm, projectId]);
  // 表单先打开、项目列表后到时，补一个默认项目（仅新建且未选项目时）。
  useEffect(() => {
    if (showForm && !editingId && !projectId && projects.length > 0) {
      setProjectId(projects.find((p) => p.status === 'active')?.id || projects[0]!.id);
    }
  }, [showForm, editingId, projectId, projects]);

  function resetForm() {
    setEditingId('');
    setTitle('');
    setDescription('');
    setProjectId(projects.find((p) => p.status === 'active')?.id || projects[0]?.id || '');
    setPositionId('');
    setPriority(0);
    setTimezone(browserTimezone());
    setPrompt('');
    setAcceptance('');
    setKind('interval');
    setCron('0 9 * * *');
    setIntervalMinutes('1');
    setRunAt('');
    setFormError('');
  }
  function openCreate() {
    resetForm();
    setShowForm(true);
  }
  function openEdit(s: ScheduleView) {
    resetForm();
    setEditingId(s.id);
    setTitle(s.title || '');
    setDescription(s.description || '');
    setProjectId(s.project_id || projects.find((p) => p.status === 'active')?.id || projects[0]?.id || '');
    setPositionId(s.position_id || '');
    setPriority(Math.trunc(Number(s.priority) || 0));
    setTimezone(s.timezone || '');
    setPrompt(s.prompt || s.title || '');
    setAcceptance(s.acceptance || '');
    setKind(s.kind === 'once' ? 'once' : s.kind === 'cron' ? 'cron' : 'interval');
    setCron(s.cron || '0 9 * * *');
    const sec = Number(s.interval_seconds ?? 0);
    setIntervalMinutes(sec >= 60 && sec % 60 === 0 ? String(sec / 60) : '1');
    setRunAt(s.kind === 'once' ? isoToLocalDateTimeInput(s.next_run_at) : '');
    setShowForm(true);
  }
  async function handleSubmit() {
    setFormError('');
    const p = prompt.trim();
    if (!p) { setFormError('请先写清楚到点要干的活（prompt 不能为空）'); return; }
    if (!projectId) { setFormError('请选择所属项目（到点任务落在该项目下）'); return; }
    const base = {
      title: title.trim(),
      description: description.trim(),
      projectId,
      positionId: positionId.trim(),
      priority: Math.max(0, Math.trunc(Number(priority) || 0)),
      prompt: p,
      acceptance: acceptance.trim(),
      timezone: timezone.trim(),
    };
    let input: { prompt: string; title: string; description: string; projectId: string; positionId: string; priority: number; acceptance: string; timezone: string; kind: 'cron' | 'interval' | 'once'; cron?: string; intervalSeconds?: number; runAt?: string; enabled?: boolean };
    if (kind === 'once') {
      if (!runAt) { setFormError('请选择一次性执行时间'); return; }
      const d = new Date(runAt);
      if (!Number.isFinite(d.getTime())) { setFormError('一次性执行时间格式无效'); return; }
      input = { ...base, kind: 'once', runAt: d.toISOString(), enabled: true };
    } else if (kind === 'interval') {
      const mins = Number(intervalMinutes);
      if (!Number.isInteger(mins) || mins <= 0) { setFormError('「每隔几分钟」需为正整数'); return; }
      input = { ...base, kind: 'interval', intervalSeconds: mins * 60 };
    } else {
      if (!cron.trim()) { setFormError('请填写自定义 cron 表达式（或选择每天/工作日/每周/每月）'); return; }
      input = { ...base, kind: 'cron', cron: cron.trim() };
    }
    setCreating(true);
    try {
      if (editingId) await scheduleIpc.update(editingId, input);
      else await scheduleIpc.create(input);
      resetForm();
      setShowForm(false);
      await load();
    } catch (e) {
      setFormError((e as Error).message || (editingId ? '保存失败' : '新建失败'));
    }
    setCreating(false);
  }

  async function handleToggle(s: ScheduleView) {
    setBusyId(s.id);
    try {
      await scheduleIpc.toggle(s.id, s.enabled ? false : true);
      await load();
    } catch (e) {
      notifyDialog({ title: '操作失败', tone: 'error', body: (e as Error).message });
    }
    setBusyId('');
  }

  async function handleDelete(s: ScheduleView) {
    if (!(await confirmDialog({ title: `确定删除定时计划「${s.prompt.slice(0, 30)}」？` }))) return;
    setBusyId(s.id);
    try {
      await scheduleIpc.remove(s.id);
      await load();
    } catch (e) {
      notifyDialog({ title: '操作失败', tone: 'error', body: (e as Error).message });
    }
    setBusyId('');
  }

  return (
    <div className="p-5">
      <PageHeader
        eyebrow="下达 · 定时任务"
        title="定时任务"
        claim="到点自动干活的计划都在这里（统一调度）：通用计划可在此新建/启停；项目 cron 与岗位例行由项目/岗位页配置后同表展示。主进程每 20 秒扫一次，到点就按计划动作执行。"
        next="先新建一条「每 N 分钟」的计划试试：新建即到点，半分钟内就能在任务列表看到它落出来的任务行。"
        actions={
          <Button variant="secondary" size="sm" icon={<RefreshCw className="h-3.5 w-3.5" />} onClick={() => void load()} loading={loading}>
            刷新
          </Button>
        }
        primaryAction={
          <Button variant="primary" size="sm" icon={<Plus className="h-3.5 w-3.5" />} onClick={() => (showForm ? (resetForm(), setShowForm(false)) : openCreate())}>
            {showForm ? '收起表单' : '新建计划'}
          </Button>
        }
      />

      {showForm && (
        <Section title={editingId ? '编辑定时计划' : '新建定时计划'} description="支持一次性定时 / 每隔几分钟 / 按周期重复（每天、工作日、每周、每月）；一次性触发一次后自动停用。可调整标题、任务描述、所属项目、分配岗位、优先级等全部任务信息。" className="mb-4">
          <div className="space-y-3">
            <div className="grid gap-3 sm:grid-cols-2">
              <div>
                <label className="mb-1 block text-xs text-ink-soft">标题（任务标题）</label>
                <input
                  className="w-full rounded-card border border-line bg-paper px-3 py-1.5 text-sm"
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                  placeholder="留空则用下方提示词生成任务标题"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs text-ink-soft">优先级</label>
                <TaskPrioritySelect
                  value={priority}
                  onChange={setPriority}
                  className="w-40 rounded-card border border-line bg-paper px-3 py-1.5 text-sm focus:outline-none focus:ring-2 focus:ring-accent"
                />
              </div>
            </div>
            <div>
              <label className="mb-1 block text-xs text-ink-soft">任务描述</label>
              <textarea
                className="w-full rounded-card border border-line bg-paper px-3 py-2 text-sm"
                rows={4}
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                placeholder="到点创建任务时原样带入的完整任务说明"
              />
            </div>
            <div className="grid gap-3 sm:grid-cols-2">
              <div>
                <label className="mb-1 block text-xs text-ink-soft">所属项目</label>
                <select
                  className="w-full rounded-card border border-line bg-paper px-3 py-1.5 text-sm"
                  value={projectId}
                  onChange={(e) => { setProjectId(e.target.value); setPositionId(''); }}
                >
                  <option value="">请选择项目</option>
                  {projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
                </select>
              </div>
              <div>
                <label className="mb-1 block text-xs text-ink-soft">分配岗位</label>
                <select
                  className="w-full rounded-card border border-line bg-paper px-3 py-1.5 text-sm"
                  value={positionId}
                  onChange={(e) => setPositionId(e.target.value)}
                >
                  <option value="">不指定岗位</option>
                  {positions.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
                  {/* 编辑旧计划时：若其岗位不在当前项目可指派列表里，仍保留现值可选，避免静默丢失 */}
                  {positionId && !positions.some((p) => p.id === positionId) ? (
                    <option value={positionId}>{items.find((x) => x.id === editingId)?.position_name || positionId}</option>
                  ) : null}
                </select>
              </div>
            </div>
            <div>
              <label className="mb-1 block text-xs text-ink-soft">到点要干的活（prompt，必填）</label>
              <textarea
                className="w-full rounded-card border border-line bg-paper px-3 py-2 text-sm"
                rows={3}
                value={prompt}
                onChange={(e) => setPrompt(e.target.value)}
                placeholder="例如：检查 data/task_outputs 下的心跳文件，把结果写进摘要"
              />
            </div>
            <ScheduleKindFields
              kind={kind}
              setKind={setKind}
              runAt={runAt}
              setRunAt={setRunAt}
              intervalMinutes={intervalMinutes}
              setIntervalMinutes={setIntervalMinutes}
              cron={cron}
              setCron={setCron}
              timezone={timezone}
              setTimezone={setTimezone}
            />
            <div>
              <label className="mb-1 block text-xs text-ink-soft">验收标准（可选）</label>
              <input
                className="w-full rounded-card border border-line bg-paper px-3 py-1.5 text-sm"
                value={acceptance}
                onChange={(e) => setAcceptance(e.target.value)}
                placeholder="留空则不附带验收标准"
              />
            </div>
            {formError && <p className="text-xs text-bad">{formError}</p>}
            <div className="flex items-center gap-2">
              <Button variant="primary" size="sm" loading={creating} onClick={() => void handleSubmit()}>
                {editingId ? '保存' : '创建'}
              </Button>
              <Button variant="ghost" size="sm" onClick={() => { resetForm(); setShowForm(false); }}>取消</Button>
            </div>
          </div>
        </Section>
      )}

      <Section title="计划列表" description={loading ? '读取中…' : error ? '读不到（见下方原因）' : `共 ${items.length} 条`}>
        {error ? (
          <p className="text-sm text-bad">读不到定时计划：{error}</p>
        ) : !loading && items.length === 0 ? (
          <EmptyState
            icon={<Clock className="h-5 w-5" />}
            title="还没有定时计划"
            description="写一句话 + 定个时间——到点主进程会把它落成一条任务。"
            action={
              <Button variant="secondary" size="sm" icon={<Plus className="h-3.5 w-3.5" />} onClick={openCreate}>
                新建计划
              </Button>
            }
          />
        ) : (
          <div className="divide-y divide-line">
            {items.map((s) => {
              const shownTitle = s.title || s.prompt;
              const projectLabel = s.project_name || s.project_id || '未指定项目';
              const positionLabel = s.position_name || s.position_id || '不指定岗位';
              return (
              <div key={s.id} className="flex flex-col gap-2 py-3 sm:flex-row sm:items-start sm:justify-between">
                <div className="min-w-0 space-y-1">
                  <div className="flex items-center gap-2">
                    <span className={`inline-block h-2 w-2 rounded-full ${s.enabled ? 'bg-accent' : 'bg-line-strong'}`} />
                    <span className="text-micro px-1.5 py-0.5 rounded border border-line text-ink-soft shrink-0">
                      {OWNER_LABEL[s.owner_kind ?? 'generic'] ?? s.owner_kind}
                    </span>
                    <span className="text-sm font-medium text-ink line-clamp-1" title={shownTitle}>{shownTitle}</span>
                    {s.priority > 0 ? <span className="text-micro text-warn shrink-0">优先级：{priorityLabel(s.priority)}</span> : null}
                  </div>
                  {s.description ? (
                    <p className="text-xs text-ink-soft line-clamp-2 whitespace-pre-line" title={s.description}>{s.description}</p>
                  ) : null}
                  <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-ink-soft">
                    <span>项目：{projectLabel}</span>
                    <span>岗位：{positionLabel}</span>
                    <span className="font-mono">{scheduleExprLabel(s)}</span>
                    <span>{s.enabled ? '启用中' : '已停用'}</span>
                    <span>时区：{timezoneLabel(s.timezone)}</span>
                    <span>上次触发：{s.last_run_at ? formatDbTime(s.last_run_at) : '未触发'}</span>
                    <span>下次触发：{s.next_run_at ? formatDbTime(s.next_run_at) : '—'}</span>
                    {s.last_task ? (
                      <button
                        className="text-accent hover:underline"
                        onClick={() => navigate(`/tasks/${s.last_task!.id}`)}
                        title="最近一次由本计划促发的任务"
                      >
                        最近任务：{s.last_task.id.slice(0, 8)}（{s.last_task.status}）
                      </button>
                    ) : (
                      <span className="text-ink-mute">还没有促发过任务</span>
                    )}
                  </div>
                </div>
                <div className="flex shrink-0 items-center gap-1.5">
                  {(s.owner_kind ?? 'generic') === 'generic' ? (
                    <>
                      <Button
                        variant="secondary"
                        size="sm"
                        icon={<Pencil className="h-3.5 w-3.5" />}
                        disabled={busyId === s.id}
                        onClick={() => openEdit(s)}
                      >
                        编辑
                      </Button>
                      {s.kind === 'once' && !s.enabled ? (
                        <span className="text-xs text-ink-mute">已执行</span>
                      ) : (
                        <Button
                          variant="secondary"
                          size="sm"
                          icon={s.enabled ? <Pause className="h-3.5 w-3.5" /> : <Play className="h-3.5 w-3.5" />}
                          loading={busyId === s.id}
                          onClick={() => void handleToggle(s)}
                        >
                          {s.enabled ? '停用' : '启用'}
                        </Button>
                      )}
                      <Button
                        variant="danger"
                        size="sm"
                        icon={<Trash2 className="h-3.5 w-3.5" />}
                        disabled={busyId === s.id}
                        onClick={() => void handleDelete(s)}
                      >
                        删除
                      </Button>
                    </>
                  ) : (
                    <span className="text-xs text-ink-mute">
                      {s.owner_kind === 'project' ? '在项目页管理' : '在岗位页管理'}
                    </span>
                  )}
                </div>
              </div>
              );
            })}
          </div>
        )}
      </Section>
    </div>
  );
}
