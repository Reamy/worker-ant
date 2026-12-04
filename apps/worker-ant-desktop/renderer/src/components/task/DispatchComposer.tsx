/**
 * zx_20261204_8 S3「一句话下达 + 三行预检」——首屏常驻输入 + 预检 + 派发入口（方案 §1.1 A4–A7）。
 *
 * 它的职责只有三件事，边界刻意收紧：
 *   1. **收一句话**（标题必填）+ 可选背景 + 验收判据；
 *   2. **把 `precheck()` 的结果原样印成三行**——文案只经 `precheckLines()` 取，
 *      本文件**不写**任何一行预检文案（写了就是「UI 文案与校验分家」= 方案 §1.2 反例）；
 *   3. 三行全绿且标题非空时，调**既有** `task.create`（A6：`task:create` 零改签名、零新增通道），
 *      建单成功后在同一位置内联 `TaskDispatchPreviewCard`（A7：预演 → 三路决策链路不断）。
 *
 * 不新建页面、不引第三方 UI 库：容器/按钮取 `components/ui` 的既有原子；
 * 输入类控件用原生 `input` / `textarea` / `select` + 既有 token（与 TasksPage 建单弹窗同尺）。
 */
import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { engine, newClientRequestId, projects, tasks, type PrecheckLimits } from '../../lib/ipc';
import { useSettings } from '../../lib/settingsStore';
import {
  canDispatch,
  precheck,
  precheckLines,
  readPrecheckSettingsView,
} from '../../lib/dispatch-precheck';
import { Button, Section } from '../ui';
import { TaskDispatchPreviewCard } from './TaskDispatchPreviewCard';

/** 项目下拉的最小形状（与 `project:list` 返回行同源；只取入口需要的两列 + 状态）。 */
interface ProjectOption { id: string; name: string; status?: string }

export function DispatchComposer() {
  // 设置读数走唯一真源（`settingsStore`）：main 推送后热更，本组件随之重算第三行。
  const settings = useSettings();
  const navigate = useNavigate();

  const [projectOptions, setProjectOptions] = useState<ProjectOption[]>([]);
  const [projectId, setProjectId] = useState('');
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [criteria, setCriteria] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [createdTaskId, setCreatedTaskId] = useState<string | null>(null);
  const [error, setError] = useState('');
  // zx_20261204_11 A「放」：两键未落库时，成本行用 main 的**生效口径**（引擎缺省）并标「缺省口径」；
  //   取不到 ⇒ 保持 `null`，第三行仍如实「读不到」并禁用（不编一个绿）。
  const [effectiveLimits, setEffectiveLimits] = useState<PrecheckLimits | null>(null);

  useEffect(() => {
    let alive = true;
    engine.precheckLimits()
      .then((r) => { if (alive) setEffectiveLimits(r); })
      .catch(() => { if (alive) setEffectiveLimits(null); });
    return () => { alive = false; };
  }, []);

  // 项目列表：只读一次。读失败不编造项目——依赖行会如实落到「未选项目 ⇒ 不通过」。
  useEffect(() => {
    let alive = true;
    void (async () => {
      try {
        const rows = (await projects.list()) as unknown as ProjectOption[];
        if (!alive) return;
        setProjectOptions(rows);
        setProjectId((prev) => {
          if (prev && rows.some((p) => p.id === prev)) return prev;
          const active = rows.find((p) => p.status === 'active') ?? rows[0];
          return active?.id ?? '';
        });
      } catch { /* 见上：不猜意图，交给三行预检如实拦住 */ }
    })();
    return () => { alive = false; };
  }, []);

  // 三行预检是**派生量**（不是自持 state）：输入一变即重算，界面与派发共用同一份结果。
  const settingsView = readPrecheckSettingsView(settings, effectiveLimits);
  const rows = precheck({
    projectId,
    title,
    description,
    acceptanceCriteria: criteria,
    settings: settingsView.settings,
    defaulted: settingsView.defaulted,
  });
  // 界面文案只从这一处来（方案 §1.2：UI 不得另写一套）。
  const lines = precheckLines(rows);
  const disabled = submitting || !canDispatch(rows, title);

  async function submit(): Promise<void> {
    if (disabled) return;
    setSubmitting(true);
    setError('');
    try {
      // A6：调用既有建单 IPC，签名零改动；`clientRequestId` 保证双击同一次意图只建一单。
      const created = await tasks.create(
        projectId,
        title.trim(),
        description.trim() || undefined,
        undefined,
        criteria.trim(),
        undefined,
        undefined,
        newClientRequestId(),
      );
      const id = String(created?.id ?? '');
      if (!id) throw new Error('建单未返回任务 id');
      setCreatedTaskId(id);
      // 清空句子，保留「已建单 + 预演」作为本次下达的回执。
      setTitle('');
      setDescription('');
      setCriteria('');
    } catch (e) {
      setError((e as Error)?.message || String(e));
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <Section
      className="p-4"
      title="一句话下达"
      description="说清要做什么 + 至少一条判据；三行预检全绿才可提交。提交后先看派发预演，再决定由哪台机器跑。"
    >
      <div className="space-y-2">
        <div className="flex flex-wrap items-center gap-2">
          <select
            value={projectId}
            onChange={(e) => setProjectId(e.target.value)}
            aria-label="项目"
            className="px-2 py-1.5 border rounded-control text-sm bg-surface"
          >
            {projectOptions.length === 0
              ? <option value="">（暂无项目）</option>
              : projectOptions.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          </select>
          <input
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            placeholder="一句话说清要做什么…"
            aria-label="任务标题"
            className="flex-1 min-w-[240px] px-3 py-1.5 border rounded-control text-sm bg-surface focus:outline-none focus:ring-2 focus:ring-accent"
          />
        </div>
        <textarea
          value={description}
          onChange={(e) => setDescription(e.target.value)}
          placeholder="补充背景（可选）"
          aria-label="补充背景"
          rows={2}
          className="w-full px-3 py-2 border rounded-control text-sm bg-surface focus:outline-none focus:ring-2 focus:ring-accent"
        />
        <textarea
          value={criteria}
          onChange={(e) => setCriteria(e.target.value)}
          placeholder="验收判据：逐行一条（空判据不能派发）"
          aria-label="验收判据"
          rows={2}
          className="w-full px-3 py-2 border rounded-control text-sm bg-surface focus:outline-none focus:ring-2 focus:ring-accent"
        />

        {/* 三行预检：label + reason 逐字来自 precheckLines()，不改写、不概括。 */}
        <ul className="space-y-1" aria-label="三行预检">
          {lines.map((line) => (
            <li key={line.key} className="flex items-start gap-2 text-xs">
              <span className={`shrink-0 font-medium ${line.ok ? 'text-ok' : 'text-bad'}`}>{line.ok ? '通过' : '未过'}</span>
              <span className="text-ink-soft">{line.label}</span>
              {line.reason ? <span className="text-bad">{line.reason}</span> : null}
            </li>
          ))}
        </ul>

        <div className="flex items-center gap-2">
          <Button variant="primary" size="sm" loading={submitting} disabled={disabled} onClick={() => void submit()}>
            下达并预检
          </Button>
          {!title.trim()
            ? <span className="text-xs text-ink-mute">先写一句话（标题必填）</span>
            : rows.some((r) => !r.ok) ? <span className="text-xs text-ink-mute">三行未全绿，暂不能下达</span> : null}
        </div>
        {error ? <p className="text-xs text-bad">{error}</p> : null}

        {createdTaskId ? (
          <div className="rounded-control border border-line bg-paper px-3 py-2 text-xs">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-ok font-medium">已下达</span>
              <code className="font-mono text-ink-soft">{createdTaskId.slice(0, 8)}</code>
              <button type="button" className="text-accent hover:underline" onClick={() => navigate(`/tasks/${createdTaskId}`)}>
                打开任务
              </button>
            </div>
            {/* A7：预演卡挂在建单之后（依赖 taskId）；默认折叠，点开才计算，不给首屏添负载。 */}
            <TaskDispatchPreviewCard taskId={createdTaskId} remoteNameOf={() => ''} onReload={() => undefined} />
          </div>
        ) : null}
      </div>
    </Section>
  );
}
