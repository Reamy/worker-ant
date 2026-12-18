/**
 * zx_20261202_8: 「新建团队包」弹层——选本机岗位/模板 + 填 manifest，提交到团队共享库。
 *
 * 依赖默认由 main 的 `deriveBundleMcpServers` 预填（所选岗位 `mcp_json` 并集），作者可增删；
 * 提交是**显式动作**（关掉弹层什么都不发生）。团队包的安装/卸载在 TeamLibraryPage 的专用栏。
 */
import { useEffect, useState } from 'react';
import { Plus, X } from 'lucide-react';
import {
  team as teamApi,
  type BundleTemplateSteps,
  type LocalTeamItem,
  type ShareBundleInput,
} from '../lib/ipc';

export default function BundleCreateDialog({
  positions,
  templates,
  skills,
  busy,
  onClose,
  onSubmit,
}: {
  positions: LocalTeamItem[];
  templates: LocalTeamItem[];
  skills: LocalTeamItem[];
  busy: boolean;
  onClose: () => void;
  onSubmit: (input: ShareBundleInput) => Promise<void>;
}) {
  const [name, setName] = useState('');
  const [version, setVersion] = useState('1.0.0');
  const [description, setDescription] = useState('');
  const [minAppVersion, setMinAppVersion] = useState('');
  const [selectedPositions, setSelectedPositions] = useState<Set<string>>(new Set());
  const [selectedTemplates, setSelectedTemplates] = useState<Set<string>>(new Set());
  // zx_20261218_10：团队包可包含本机技能（导入落目标项目待审批草案）。
  const [selectedSkills, setSelectedSkills] = useState<Set<string>>(new Set());
  // zx_20261203_3：所选模板的步骤 + 逐步角色（模板 id → 每步岗位名；null = 显式继承/自动）。
  const [templateSteps, setTemplateSteps] = useState<BundleTemplateSteps[]>([]);
  const [roles, setRoles] = useState<Record<string, Array<string | null>>>({});
  const [mcpServers, setMcpServers] = useState<string[]>([]);
  const [mcpInput, setMcpInput] = useState('');
  // 作者手动增删过依赖后，切换岗位选择不再用默认值覆盖（避免把用户输入冲掉）。
  const [mcpTouched, setMcpTouched] = useState(false);
  const [loadingDefaults, setLoadingDefaults] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  // 选择变化 ⇒ 重新取依赖默认值（所选岗位 mcp_json 并集）；取不到不影响手填。
  useEffect(() => {
    if (mcpTouched) return;
    let alive = true;
    const ids = [...selectedPositions];
    if (ids.length === 0) {
      setMcpServers([]);
      return;
    }
    setLoadingDefaults(true);
    void teamApi
      .bundleDefaults(ids)
      .then((r) => {
        if (alive) setMcpServers(r.mcpServers);
      })
      .catch(() => {
        /* 读不到默认值 ⇒ 作者可手填；不阻断提交 */
      })
      .finally(() => {
        if (alive) setLoadingDefaults(false);
      });
    return () => {
      alive = false;
    };
  }, [selectedPositions, mcpTouched]);

  // zx_20261203_3：选择变化 ⇒ 取所选模板的步骤（供逐步骤选角色）；读不到不阻断打包。
  useEffect(() => {
    const ids = [...selectedTemplates];
    if (ids.length === 0) {
      setTemplateSteps([]);
      return;
    }
    let alive = true;
    void teamApi
      .bundleTemplateSteps(ids)
      .then((r) => {
        if (!alive) return;
        setTemplateSteps(r.templates);
        // 初次取到：用模板已有的 position 预填（null = 继承/自动）；不覆盖作者已改的值。
        setRoles((cur) => {
          const next = { ...cur };
          for (const t of r.templates) {
            if (!next[t.id]) next[t.id] = t.steps.map((s) => s.position ?? null);
          }
          return next;
        });
      })
      .catch(() => {
        /* 步骤读不到 ⇒ 不显示角色区；模板照常打包（无角色 = 继承/自动） */
      });
    return () => {
      alive = false;
    };
  }, [selectedTemplates]);

  function toggle(set: Set<string>, id: string): Set<string> {
    const next = new Set(set);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    return next;
  }

  function addMcp(): void {
    const v = mcpInput.trim();
    if (!v) return;
    setMcpServers((cur) => (cur.includes(v) ? cur : [...cur, v]));
    setMcpTouched(true);
    setMcpInput('');
  }

  // 角色选项 = 本包已选岗位名（`LocalTeamItem.title` 即岗位名）。
  const selectedPositionNames = positions
    .filter((p) => selectedPositions.has(p.localId))
    .map((p) => p.title.trim())
    .filter(Boolean);

  function setRole(templateId: string, index: number, value: string): void {
    setRoles((cur) => {
      const next = { ...cur };
      const arr = [...(next[templateId] ?? [])];
      while (arr.length <= index) arr.push(null);
      // 空选项 = 显式「继承/自动」（null），不是"没改"。
      arr[index] = value.trim() || null;
      next[templateId] = arr;
      return next;
    });
  }

  const canSubmit = name.trim() !== '' && selectedPositions.size + selectedTemplates.size + selectedSkills.size > 0 && !busy;

  async function submit(): Promise<void> {
    setError(null);
    try {
      const templateRoles: Record<string, Array<string | null>> = {};
      for (const id of selectedTemplates) {
        const arr = roles[id];
        if (arr && arr.length > 0) templateRoles[id] = arr;
      }
      await onSubmit({
        name: name.trim(),
        version: version.trim() || '1.0.0',
        description: description.trim(),
        ...(minAppVersion.trim() ? { minAppVersion: minAppVersion.trim() } : {}),
        requiresMcpServers: mcpServers,
        positionIds: [...selectedPositions],
        templateIds: [...selectedTemplates],
        skillIds: [...selectedSkills],
        templateRoles,
      });
      onClose();
    } catch (e) {
      setError((e as Error).message);
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4" role="dialog" aria-modal="true">
      <div className="absolute inset-0 bg-black/30" onClick={onClose} />
      <div className="relative w-full max-w-2xl max-h-[85vh] overflow-y-auto rounded-control bg-surface shadow-xl border border-line">
        <div className="sticky top-0 bg-surface px-4 py-3 border-b border-line flex items-start justify-between gap-3">
          <div className="min-w-0">
            <h3 className="text-sm font-semibold text-ink">新建团队包</h3>
            <p className="text-micro text-ink-mute mt-0.5">
              把一组本机岗位/模板/技能打成一个可安装单元；装的人得到的是资产，启用/派活/技能审批仍由他显式做。
            </p>
          </div>
          <button aria-label="关闭" onClick={onClose} className="p-1 rounded hover:bg-paper shrink-0" title="关闭">
            <X className="w-4 h-4 text-ink-mute" />
          </button>
        </div>

        <div className="px-4 py-3 space-y-3">
          {error && (
            <p className="text-xs text-bad bg-bad-soft border border-bad/30 rounded px-2 py-1.5">{error}</p>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
            <label className="text-xs text-ink-soft sm:col-span-2">
              名称
              <input
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="如：电商运营小队"
                className="mt-0.5 w-full text-xs px-2 py-1.5 rounded border border-line bg-surface text-ink"
              />
            </label>
            <label className="text-xs text-ink-soft">
              版本
              <input
                value={version}
                onChange={(e) => setVersion(e.target.value)}
                placeholder="1.0.0"
                className="mt-0.5 w-full text-xs px-2 py-1.5 rounded border border-line bg-surface text-ink"
              />
            </label>
          </div>

          <label className="block text-xs text-ink-soft">
            说明
            <textarea
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              rows={2}
              className="mt-0.5 w-full text-xs px-2 py-1.5 rounded border border-line bg-surface text-ink"
            />
          </label>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div>
              <div className="text-xs font-medium text-ink-soft mb-1">
                岗位（{selectedPositions.size}/{positions.length}）
              </div>
              {positions.length === 0 ? (
                <p className="text-mini text-ink-mute">本机还没有岗位——先到「岗位」页创建或沉淀。</p>
              ) : (
                <ul className="max-h-40 overflow-y-auto rounded border border-line divide-y divide-line">
                  {positions.map((p) => (
                    <li key={p.localId}>
                      <label className="flex items-start gap-2 px-2 py-1.5 text-xs text-ink-soft cursor-pointer hover:bg-paper">
                        <input
                          type="checkbox"
                          checked={selectedPositions.has(p.localId)}
                          onChange={() => setSelectedPositions((s) => toggle(s, p.localId))}
                          className="mt-0.5"
                        />
                        <span className="min-w-0">
                          <span className="block truncate" title={p.title}>{p.title}</span>
                          {p.subtitle && <span className="block text-micro text-ink-mute truncate">{p.subtitle}</span>}
                        </span>
                      </label>
                    </li>
                  ))}
                </ul>
              )}
            </div>

            <div>
              <div className="text-xs font-medium text-ink-soft mb-1">
                模板（{selectedTemplates.size}/{templates.length}）
              </div>
              {templates.length === 0 ? (
                <p className="text-mini text-ink-mute">本机还没有任务模板。</p>
              ) : (
                <ul className="max-h-40 overflow-y-auto rounded border border-line divide-y divide-line">
                  {templates.map((t) => (
                    <li key={t.localId}>
                      <label className="flex items-start gap-2 px-2 py-1.5 text-xs text-ink-soft cursor-pointer hover:bg-paper">
                        <input
                          type="checkbox"
                          checked={selectedTemplates.has(t.localId)}
                          onChange={() => setSelectedTemplates((s) => toggle(s, t.localId))}
                          className="mt-0.5"
                        />
                        <span className="min-w-0">
                          <span className="block truncate" title={t.title}>{t.title}</span>
                          {t.subtitle && <span className="block text-micro text-ink-mute truncate">{t.subtitle}</span>}
                        </span>
                      </label>
                    </li>
                  ))}
                </ul>
              )}
            </div>

            <div>
              <div className="text-xs font-medium text-ink-soft mb-1">
                技能（{selectedSkills.size}/{skills.length}）
              </div>
              {skills.length === 0 ? (
                <p className="text-mini text-ink-mute">本机还没有已批准的技能。</p>
              ) : (
                <ul className="max-h-40 overflow-y-auto rounded border border-line divide-y divide-line">
                  {skills.map((sk) => (
                    <li key={sk.localId}>
                      <label className="flex items-start gap-2 px-2 py-1.5 text-xs text-ink-soft cursor-pointer hover:bg-paper">
                        <input
                          type="checkbox"
                          checked={selectedSkills.has(sk.localId)}
                          onChange={() => setSelectedSkills((s) => toggle(s, sk.localId))}
                          className="mt-0.5"
                        />
                        <span className="min-w-0">
                          <span className="block truncate" title={sk.title}>{sk.title}</span>
                          {sk.subtitle && <span className="block text-micro text-ink-mute truncate">{sk.subtitle}</span>}
                        </span>
                      </label>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </div>

          {/* zx_20261203_3：逐步骤角色——谁做哪一步。角色只能选本包已选岗位。 */}
          {templateSteps.filter((t) => selectedTemplates.has(t.id)).map((tpl) => (
            <div key={tpl.id} className="rounded border border-line">
              <div className="px-2 py-1 text-xs font-medium text-ink-soft border-b border-line">
                {tpl.name}（{tpl.steps.length} 步）
              </div>
              <ul className="divide-y divide-line">
                {tpl.steps.map((step, index) => {
                  const current = roles[tpl.id]?.[index] ?? '';
                  const options = selectedPositionNames;
                  const showCurrent = current !== '' && !options.includes(current);
                  return (
                    <li key={index} className="px-2 py-1.5 flex items-center gap-2 text-xs">
                      <span className="min-w-0 flex-1 truncate text-ink-soft" title={step.title}>
                        {index + 1}. {step.title || '(未命名步骤)'}
                      </span>
                      <select
                        value={current}
                        onChange={(e) => setRole(tpl.id, index, e.target.value)}
                        className="text-xs px-1.5 py-1 rounded border border-line bg-surface text-ink-soft shrink-0"
                        title="这一步归哪个岗位；空 = 继承/自动"
                      >
                        <option value="">继承/自动</option>
                        {options.map((n) => (
                          <option key={n} value={n}>{n}</option>
                        ))}
                        {showCurrent && <option value={current}>{current}（不在本包，请换）</option>}
                      </select>
                    </li>
                  );
                })}
              </ul>
            </div>
          ))}
          {selectedTemplates.size > 0 && selectedPositionNames.length === 0 && (
            <p className="text-mini text-warn bg-warn-soft border border-warn/30 rounded px-2 py-1">
              还没有选岗位：角色位需要岗位；请先在上方勾选本包岗位，否则角色只能「继承/自动」。
            </p>
          )}
          {selectedTemplates.size > 0 && selectedPositionNames.length > 0 && (
            <p className="text-micro text-ink-mute">
              角色只能选本包已选岗位；单步模板不能设角色（`task:create` 需要 ≥2 步才会拆解）。
            </p>
          )}

          <div>
            <div className="text-xs font-medium text-ink-soft mb-1">
              依赖的 MCP server{loadingDefaults ? '（读取默认值…）' : ''}
            </div>
            <div className="flex flex-wrap items-center gap-1 mb-1">
              {mcpServers.length === 0 && <span className="text-mini text-ink-mute">无硬依赖</span>}
              {mcpServers.map((m) => (
                <span key={m} className="inline-flex items-center gap-1 text-mini px-1.5 py-0.5 rounded bg-paper border border-line text-ink-soft">
                  {m}
                  <button
                    aria-label={`移除 ${m}`}
                    onClick={() => {
                      setMcpServers((cur) => cur.filter((x) => x !== m));
                      setMcpTouched(true);
                    }}
                    title="移除"
                  >
                    <X className="w-3 h-3" />
                  </button>
                </span>
              ))}
            </div>
            <div className="flex items-center gap-1">
              <input
                value={mcpInput}
                onChange={(e) => setMcpInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    addMcp();
                  }
                }}
                placeholder="输入 MCP server 名后回车/添加"
                className="flex-1 text-xs px-2 py-1 rounded border border-line bg-surface text-ink"
              />
              <button
                onClick={addMcp}
                className="flex items-center gap-1 text-mini px-2 py-1 rounded bg-paper text-ink-soft hover:bg-paper"
              >
                <Plus className="w-3 h-3" />添加
              </button>
            </div>
            <p className="text-micro text-ink-mute mt-1">
              默认取所选岗位的 mcp_json 并集，可增删；安装时缺依赖会整包拒（注册表读不到则如实告警后放行）。
            </p>
          </div>

          <label className="block text-xs text-ink-soft">
            最低应用版本（可选）
            <input
              value={minAppVersion}
              onChange={(e) => setMinAppVersion(e.target.value)}
              placeholder="如 0.10.0；留空 = 不限"
              className="mt-0.5 w-full text-xs px-2 py-1.5 rounded border border-line bg-surface text-ink"
            />
          </label>
        </div>

        <div className="sticky bottom-0 bg-surface px-4 py-3 border-t border-line flex items-center justify-end gap-2">
          <button
            onClick={onClose}
            disabled={busy}
            className="text-xs px-3 py-1.5 rounded bg-paper text-ink-soft disabled:opacity-50"
          >
            取消
          </button>
          <button
            onClick={() => void submit()}
            disabled={!canSubmit}
            className="text-xs px-3 py-1.5 rounded bg-accent-soft text-accent disabled:opacity-50"
          >
            {busy ? '分享中…' : '分享团队包'}
          </button>
        </div>
      </div>
    </div>
  );
}
