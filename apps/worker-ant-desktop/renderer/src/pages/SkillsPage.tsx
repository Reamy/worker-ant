import { PageHeader } from '../components/ui';
// zx_20261128_3 P2（UI-3）：卡片/分段统一走共用原语。
import { Section } from '../components/ui/Card';
import { useState, useEffect } from 'react';
import { notifyDialog, confirmDialog } from '../lib/dialog';
import { ansProxy, skills as skillsIpc, type LocalSkillRow } from '../lib/ipc';
import { Wand2, RefreshCw, Plus, Trash2, Pencil, X, Check, Sparkles } from 'lucide-react';
import type { SkillFunnelResult } from '../../../src/main/core/skill-usage-stats.js';

interface Skill { id: string; name: string; description?: string; category?: string; enabled?: number; status?: string; tags?: string; version?: number; config?: string; }
interface SkillDraft { id: string; name: string; description: string; steps: string[]; projectId?: string; projectName?: string; }

// zx_20261218_9：技能列表分页大小（远端 ANS 与本地技能各自按页加载更多）。
const SKILL_PAGE_SIZE = 20;

export default function SkillsPage() {
  const [skills, setSkills] = useState<Skill[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [showForm, setShowForm] = useState(false);
  const [editItem, setEditItem] = useState<Skill | null>(null);
  // 记忆衍生技能草稿
  const [drafts, setDrafts] = useState<SkillDraft[]>([]);
  // zx_20261121_1 M3：本地技能（全局 + 项目），与 ANS 远端技能分开显示
  const [localSkills, setLocalSkills] = useState<LocalSkillRow[]>([]);
  // DataTable 排序
  const [sortBy, setSortBy] = useState<'name' | 'status' | 'category'>('name');
  const [sortAsc, setSortAsc] = useState(true);
  // zx_20261218_9：远端/本地的分页元数据与「加载更多」状态
  const [remoteTotal, setRemoteTotal] = useState(0);
  const [remoteHasMore, setRemoteHasMore] = useState(false);
  const [loadingMoreRemote, setLoadingMoreRemote] = useState(false);
  const [localTotal, setLocalTotal] = useState(0);
  const [localHasMore, setLocalHasMore] = useState(false);
  const [loadingMoreLocal, setLoadingMoreLocal] = useState(false);
  const [localError, setLocalError] = useState('');
  // zx_20261220_2 S2：技能体检（只读漏斗）——注入/调用/零调用；只提示不写库。
  const [funnel, setFunnel] = useState<SkillFunnelResult | null>(null);
  const [funnelError, setFunnelError] = useState('');

  useEffect(() => { load(); loadDrafts(); loadLocal(); loadFunnel(); }, []);
  async function loadFunnel() {
    setFunnelError('');
    try { setFunnel(await skillsIpc.funnel({ days: 30 })); }
    catch (e) { setFunnelError((e as Error).message || String(e)); }
  }
  async function load() {
    setLoading(true); setError('');
    try {
      const page = await ansProxy.getPaged<Skill>(`/api/v1/skills?limit=${SKILL_PAGE_SIZE}&offset=0`);
      setSkills(page.rows as Skill[]);
      setRemoteTotal(page.total);
      setRemoteHasMore(page.has_more);
    } catch(e) { setError((e as Error).message); }
    setLoading(false);
  }
  async function loadMoreRemote() {
    if (loadingMoreRemote || !remoteHasMore) return;
    setLoadingMoreRemote(true);
    try {
      const page = await ansProxy.getPaged<Skill>(`/api/v1/skills?limit=${SKILL_PAGE_SIZE}&offset=${skills.length}`);
      setSkills((prev) => {
        const seen = new Set(prev.map((x) => x.id));
        return [...prev, ...(page.rows as Skill[]).filter((x) => !seen.has(x.id))];
      });
      setRemoteTotal(page.total);
      setRemoteHasMore(page.has_more);
    } catch (e) { setError((e as Error).message); }
    setLoadingMoreRemote(false);
  }
  async function loadDrafts() { try { const r = await skillsIpc.listDrafts(); setDrafts(r.drafts); } catch {} }
  async function loadLocal() {
    setLocalError('');
    try {
      const r = await skillsIpc.list({ limit: SKILL_PAGE_SIZE, offset: 0 });
      setLocalSkills(r.skills);
      setLocalTotal(r.total ?? r.skills.length);
      setLocalHasMore(!!r.has_more);
    } catch (e) {
      // zx_20261218_11：本地技能读取失败不再静默成空列表（此前 SQL 列不存在被吞掉，界面只剩远端 15 条）。
      setLocalError((e as Error).message);
      setLocalSkills([]); setLocalTotal(0); setLocalHasMore(false);
    }
  }
  async function loadMoreLocal() {
    if (loadingMoreLocal || !localHasMore) return;
    setLoadingMoreLocal(true);
    try {
      const r = await skillsIpc.list({ limit: SKILL_PAGE_SIZE, offset: localSkills.length });
      setLocalSkills((prev) => {
        const seen = new Set(prev.map((x) => x.id));
        return [...prev, ...r.skills.filter((x) => !seen.has(x.id))];
      });
      setLocalTotal(r.total ?? localTotal);
      setLocalHasMore(!!r.has_more);
    } catch (e) { setLocalError((e as Error).message); /* 失败保留当前页 */ }
    setLoadingMoreLocal(false);
  }
  async function handleApprove(id: string) { try { await skillsIpc.approve(id); await loadDrafts(); await loadLocal(); } catch {} }
  async function handleReject(id: string) { try { await skillsIpc.reject(id); await loadDrafts(); } catch {} }
  async function handlePromote(s: LocalSkillRow) {
    if (!(await confirmDialog({ title: `把「${s.name}」提升为全局技能？提升后所有项目都能看到/调用它，本项目不再独占。` }))) return;
    try { await skillsIpc.promote(s.id); await loadLocal(); }
    catch (e) { notifyDialog({ title: '提升为全局失败', tone: 'error', body: (e as Error).message }); }
  }
  async function handleDelete(id: string) { if (!(await confirmDialog({ title: '确定删除？' }))) return; try { await ansProxy.delete(`/api/v1/skills/${id}`); load(); } catch {} }
  async function handleToggle(skill: Skill) { try { await ansProxy.put(`/api/v1/skills/${skill.id}`, { enabled: !skill.enabled }); load(); } catch {} }

  function parseTags(skill: Skill): string[] {
    try { return JSON.parse(skill.tags || '[]') as string[]; } catch { return []; }
  }
  // DataTable 排序
  const sortedSkills = [...skills].sort((a, b) => {
    const ca = sortBy === 'name' ? a.name : sortBy === 'status' ? String(a.status || (a.enabled ? '启用' : '禁用')) : (a.category || '');
    const cb = sortBy === 'name' ? b.name : sortBy === 'status' ? String(b.status || (b.enabled ? '启用' : '禁用')) : (b.category || '');
    const cmp = ca.localeCompare(cb);
    return sortAsc ? cmp : -cmp;
  });

  if (loading) return <div className="flex justify-center py-12"><div className="animate-spin h-8 w-8 border-2 border-accent border-t-transparent rounded-full" /></div>;
  return (
    <div>
      <div className="flex items-center justify-between mb-6">
        <PageHeader eyebrow="资源" title="技能管理" claim="可复用的做法：草稿批准后才进技能库，任务里才调得到。" />
        <div className="flex items-center gap-2">
          <select value={sortBy} onChange={e => setSortBy(e.target.value as typeof sortBy)} className="px-2 py-1.5 border rounded-control text-sm bg-surface">
            <option value="name">按名称</option>
            <option value="category">按分类</option>
            <option value="status">按状态</option>
          </select>
          <button onClick={() => setSortAsc(!sortAsc)} className="px-2 py-1.5 border rounded-control text-sm bg-surface hover:bg-paper" title="切换升降序">{sortAsc ? '↑升序' : '↓降序'}</button>
          <button aria-label="刷新" onClick={() => { void load(); void loadDrafts(); void loadLocal(); void loadFunnel(); }} className="p-2 hover:bg-paper rounded-control" title="刷新"><RefreshCw className="w-4 h-4" /></button>
          <button onClick={() => { setEditItem(null); setShowForm(true); }} className="flex items-center gap-1 px-3 py-1.5 bg-accent text-paper rounded-control text-sm hover:bg-accent/90"><Plus className="w-3.5 h-3.5" />添加技能</button>
        </div>
      </div>
      {error && <p className="text-bad text-sm mb-4">错误: {error}</p>}
      {localError && <p className="text-bad text-sm mb-4">本地技能读取失败: {localError}</p>}

      {drafts.length > 0 && (
        <div className="mb-8">
          <div className="flex items-center gap-2 mb-3">
            <Sparkles className="w-4 h-4 text-warn" />
            <h3 className="text-sm font-semibold text-ink-soft">技能草稿审批（程序性记忆自动提炼，待批准生效）</h3>
          </div>
          <div className="space-y-2">
            {drafts.map(d => (
              <div key={d.id} className="bg-warn-soft rounded-control border border-warn/30 p-4">
                <div className="flex items-start justify-between">
                  <div className="min-w-0 flex-1">
                    <h4 className="font-medium text-sm">{d.name}</h4>
                    <p className="text-xs text-ink-mute mt-0.5">{d.description}{d.projectName ? `（项目：${d.projectName}）` : ''}</p>
                    <ol className="mt-2 space-y-0.5">
                      {d.steps.map((s, i) => <li key={i} className="text-xs text-ink-soft"><span className="text-ink-mute">{i + 1}.</span> {s}</li>)}
                    </ol>
                  </div>
                  <div className="flex items-center gap-2 flex-shrink-0 ml-3">
                    <button onClick={() => handleApprove(d.id)} className="flex items-center gap-1 px-2.5 py-1.5 bg-ok text-paper rounded-control text-xs hover:bg-ok"><Check className="w-3.5 h-3.5" />批准</button>
                    <button onClick={() => handleReject(d.id)} className="flex items-center gap-1 px-2.5 py-1.5 border border-line-strong text-ink-soft rounded-control text-xs hover:bg-paper"><X className="w-3.5 h-3.5" />拒绝</button>
                  </div>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {funnel && funnel.summary.skills > 0 && (
        <Section padded={false} className="p-4 mb-6">
          <div className="flex items-center gap-2 mb-2">
            <Sparkles className="w-4 h-4 text-accent" />
            <h3 className="text-sm font-semibold text-ink-soft">技能体检（本地已批准技能 · 近 {funnel.windowDays} 天）</h3>
          </div>
          <p className="text-sm text-ink-soft">
            已批准 {funnel.summary.skills} · 注入 {funnel.summary.injected} 次 · 调用 {funnel.summary.calls} 次 · 失败 {funnel.summary.errors} 次 · 零调用 {funnel.summary.zeroCall} 项
          </p>
          {funnel.summary.zeroCallSkills.length > 0 && (
            <p className="text-xs text-ink-mute mt-1">
              零调用：{funnel.summary.zeroCallSkills.slice(0, 8).join('、')}{funnel.summary.zeroCallSkills.length > 8 ? ` 等 ${funnel.summary.zeroCallSkills.length} 项` : ''}
            </p>
          )}
          <p className="text-xs text-ink-mute mt-1">仅按注入账与 [skill] 调用行统计，只提示，不改技能状态</p>
        </Section>
      )}
      {funnelError && <p className="text-xs text-warn mb-4">技能体检读取失败：{funnelError}</p>}

      {localSkills.length > 0 && (
        <div className="mb-8">
          <div className="flex items-center gap-2 mb-3">
            <Wand2 className="w-4 h-4 text-accent" />
            <h3 className="text-sm font-semibold text-ink-soft">本地技能（按项目归属）</h3>
            <span className="text-xs text-ink-mute">已显示 {localSkills.length} / 共 {localTotal} 条</span>
          </div>
          <div className="space-y-2">
            {localSkills.map(s => (
              <Section padded={false} className="p-3 flex items-center justify-between gap-3">
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className="font-medium text-sm">{s.name}</span>
                    <span className={`text-micro px-1.5 py-0.5 rounded ${s.scope === 'project' ? 'bg-accent-soft text-accent' : 'bg-paper text-ink-soft'}`}>
                      {s.scope === 'project' ? `项目：${s.project_name || '未知'}` : '全局'}
                    </span>
                    <span className="text-micro px-1.5 py-0.5 rounded bg-paper text-ink-mute">{s.status || '—'}</span>
                  </div>
                  <p className="text-xs text-ink-mute truncate mt-0.5">{s.description || '—'}</p>
                </div>
                {s.scope === 'project' && s.status === 'approved' && (
                  <button onClick={() => void handlePromote(s)} className="text-xs px-2 py-1 rounded bg-accent-soft text-accent hover:bg-accent-soft shrink-0">
                    提升为全局
                  </button>
                )}
              </Section>
            ))}
          </div>
          {localHasMore && (
            <div className="mt-3 text-center">
              <button
                onClick={() => void loadMoreLocal()}
                disabled={loadingMoreLocal}
                className="px-3 py-1.5 border border-line-strong rounded-control text-sm text-ink-soft hover:bg-paper disabled:opacity-50"
              >
                {loadingMoreLocal ? '加载中…' : `加载更多本地技能（还有 ${Math.max(0, localTotal - localSkills.length)} 条）`}
              </button>
            </div>
          )}
        </div>
      )}

      {skills.length === 0 ? <p className="text-ink-mute text-center py-12">暂无技能</p> : (
        <div className="space-y-2">
          {sortedSkills.map(s => {
            const tags = parseTags(s);
            return (
              <Section padded={false} className="p-4 flex items-center justify-between">
                <div className="flex items-center gap-3 min-w-0 flex-1">
                  <Wand2 className="w-5 h-5 text-accent flex-shrink-0" />
                  <div className="min-w-0">
                    <h3 className="font-medium">{s.name}</h3>
                    <p className="text-xs text-ink-mute truncate">{s.description?.slice(0, 80) || '—'}</p>
                    <div className="flex items-center gap-1.5 mt-1 flex-wrap">
                      {s.category && <span className="text-micro px-1.5 py-0.5 rounded bg-paper text-ink-soft">{s.category}</span>}
                      <span className="text-micro text-ink-mute">v{s.version || 1}</span>
                      {tags.map(t => <span key={t} className="text-micro px-1.5 py-0.5 rounded bg-accent-soft text-accent">{t}</span>)}
                    </div>
                  </div>
                </div>
                <div className="flex items-center gap-2 flex-shrink-0">
                  <span className={`text-xs px-2 py-0.5 rounded-full ${s.status === 'active' ? 'bg-ok-soft text-ok' : s.enabled ? 'bg-ok-soft text-ok' : 'bg-paper text-ink-mute'}`}>{s.status || (s.enabled ? '启用' : '禁用')}</span>
                  <button onClick={() => handleToggle(s)} className="text-xs px-2 py-0.5 rounded bg-paper hover:bg-line">{s.enabled ? '禁用' : '启用'}</button>
                  <button aria-label="编辑" onClick={() => { setEditItem(s); setShowForm(true); }} className="p-1 hover:bg-accent-soft rounded" title="编辑"><Pencil className="w-3.5 h-3.5 text-accent" /></button>
                  <button aria-label="删除" onClick={() => handleDelete(s.id)} className="p-1 hover:bg-bad-soft rounded" title="删除"><Trash2 className="w-3.5 h-3.5 text-bad" /></button>
                </div>
              </Section>
            );
          })}
        </div>
      )}
      {skills.length > 0 && (
        <div className="mt-3 flex items-center justify-between">
          <span className="text-xs text-ink-mute">已显示 {skills.length} / 共 {remoteTotal} 条</span>
          {remoteHasMore && (
            <button
              onClick={() => void loadMoreRemote()}
              disabled={loadingMoreRemote}
              className="px-3 py-1.5 border border-line-strong rounded-control text-sm text-ink-soft hover:bg-paper disabled:opacity-50"
            >
              {loadingMoreRemote ? '加载中…' : `加载更多技能（还有 ${Math.max(0, remoteTotal - skills.length)} 条）`}
            </button>
          )}
        </div>
      )}
      {showForm && <SkillDialog skill={editItem} onClose={() => { setShowForm(false); setEditItem(null); }} onSuccess={load} />}
    </div>
  );
}

function SkillDialog({ skill, onClose, onSuccess }: { skill?: Skill | null; onClose: () => void; onSuccess: () => void }) {
  const [name, setName] = useState(skill?.name || '');
  const [desc, setDesc] = useState(skill?.description || '');
  const [category, setCategory] = useState(skill?.category || '');
  const [tagsStr, setTagsStr] = useState(() => {
    try { return (JSON.parse(skill?.tags || '[]') as string[]).join(', '); } catch { return ''; }
  });
  const [saving, setSaving] = useState(false);
  const isEdit = !!skill;

  async function submit() {
    if (!name) return;
    setSaving(true);
    try {
      const tags = tagsStr.split(',').map(t => t.trim()).filter(Boolean);
      const body: Record<string, unknown> = { name, description: desc, category, tags };
      if (isEdit) {
        await ansProxy.put(`/api/v1/skills/${skill!.id}`, body);
      } else {
        await ansProxy.post('/api/v1/skills', body);
      }
      onSuccess(); onClose();
    } catch {}
    setSaving(false);
  }

  return (
    <div className="fixed inset-0 bg-black/30 flex items-center justify-center z-50" onClick={onClose}>
      <div className="bg-surface rounded-card shadow-lg p-6 w-full max-w-md" onClick={e => e.stopPropagation()}>
        <div className="flex items-center justify-between mb-4">
          <h3 className="text-lg font-bold">{isEdit ? '编辑技能' : '添加技能'}</h3>
          <button aria-label="关闭" onClick={onClose} className="p-1 hover:bg-paper rounded"><X className="w-4 h-4" /></button>
        </div>
        <div className="space-y-3">
          <div><label className="block text-sm font-medium mb-1">名称 *</label><input value={name} onChange={e => setName(e.target.value)} className="w-full px-3 py-2 border rounded-control text-sm focus:outline-none focus:ring-2 focus:ring-accent" placeholder="如 code-review" /></div>
          <div><label className="block text-sm font-medium mb-1">描述</label><input value={desc} onChange={e => setDesc(e.target.value)} className="w-full px-3 py-2 border rounded-control text-sm focus:outline-none focus:ring-2 focus:ring-accent" placeholder="技能描述" /></div>
          <div><label className="block text-sm font-medium mb-1">分类</label><input value={category} onChange={e => setCategory(e.target.value)} className="w-full px-3 py-2 border rounded-control text-sm focus:outline-none focus:ring-2 focus:ring-accent" placeholder="如 dev, review" /></div>
          <div><label className="block text-sm font-medium mb-1">标签（逗号分隔）</label><input value={tagsStr} onChange={e => setTagsStr(e.target.value)} className="w-full px-3 py-2 border rounded-control text-sm focus:outline-none focus:ring-2 focus:ring-accent" placeholder="如 dev, code-review" /></div>
        </div>
        <div className="flex justify-end gap-2 mt-6">
          <button onClick={onClose} className="px-4 py-2 border rounded-control text-sm hover:bg-paper">取消</button>
          <button onClick={submit} disabled={!name || saving} className="px-4 py-2 bg-accent text-paper rounded-control text-sm hover:bg-accent/90 disabled:opacity-50">{saving ? '保存中...' : '保存'}</button>
        </div>
      </div>
    </div>
  );
}
