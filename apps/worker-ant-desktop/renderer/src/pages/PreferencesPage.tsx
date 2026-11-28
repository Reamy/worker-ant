import { PageHeader } from '../components/ui';
// zx_20261128_3 P2（UI-3）：卡片/分段统一走共用原语。
import { Section } from '../components/ui/Card';
import { useState, useEffect } from 'react';
import { notifyDialog, confirmDialog } from '../lib/dialog';
import { invoke } from '../lib/ipc';
import { habitSuggestions as fetchHabitSuggestions, legacyPreferenceCount, claimLegacyPreferences, knowledge, type HabitSuggestion, type ScopeLedger } from '../lib/ipc';
import { currentUserId } from '../lib/current-user';
import { getThemeChoice, setTheme, type ThemeChoice } from '../lib/theme';
import { Link } from 'react-router-dom';
import { Settings, Save, Plus, Trash2, RefreshCw, Brain, Wand2, Edit, Sparkles, Scan, AlertCircle, UserX, NotebookText, Lightbulb } from 'lucide-react';
import { formatDbTime, parseDbTime } from '../lib/deliverable-view';

interface Preference { id: string; content: string; reasoning?: string; source: string; importance: number; created_at: string; updated_at?: string; }

/**
 * zx_20261125_1 批5「知·我」：界面偏好**以 DB 为权威**（换 user-data-dir 不丢），
 * localStorage `wa_preferences` 只作首屏/离线快照。主题另与 `lib/theme` 的 `wa.theme` 快照同源。
 */
const UI_PREF_SETTING_KEYS = {
  theme: 'ui.theme',
  language: 'ui.language',
  pageSize: 'ui.page_size',
} as const;

const UI_PREF_KEYS = {
  theme: { label: '主题', options: ['system', 'light', 'dark'], default: 'system' },
  language: { label: '语言', options: ['zh-CN', 'en'], default: 'zh-CN' },
  pageSize: { label: '列表每页条数', options: ['10', '20', '50'], default: '20' },
};

/** localStorage 快照键（旧版偏好页就写这一个；保留键名以免旧值丢失）。 */
const UI_PREF_SNAPSHOT_KEY = 'wa_preferences';
/** 习惯"忽略"只记本地（不写库、不影响别的设备）。 */
const HABIT_IGNORED_KEY = 'wa_habit_ignored';

const SOURCE_LABELS: Record<string, string> = {
  user_instruction: 'Agent记录', user_manual: '手动添加', auto_extract: '自动提取',
  user_correction: '用户修正', agent_execution: '任务执行', user_onboarding: '引导采集',
};

const STALE_DAYS = 30;
function getStaleDays(prefs: Preference[]): number {
  if (prefs.length === 0) return Infinity;
  // 库内时间列是 UTC 且不带 Z——补 Z 的解析只此一份（lib/deliverable-view 的 parseDbTime），本页不再另抄
  const times = prefs.map(p => parseDbTime(p.updated_at || p.created_at)?.getTime()).filter((t): t is number => typeof t === 'number');
  if (times.length === 0) return Infinity;
  return (Date.now() - Math.max(...times)) / (1000 * 60 * 60 * 24);
}

/** 读旧快照（坏值当空；不因坏 JSON 让整页崩）。 */
function readSnapshot(): Record<string, string> {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(UI_PREF_SNAPSHOT_KEY) || '{}');
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    const out: Record<string, string> = {};
    for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
      if (typeof v === 'string') out[k] = v;
    }
    return out;
  } catch { return {}; }
}

/** 只接受词表内的值；旧版的 `auto` 归一为 `system`（同一语义，不新增取值）。 */
function normalizeUiPrefs(raw: Record<string, string>): Record<string, string> {
  const themeRaw = raw.theme === 'auto' ? 'system' : raw.theme;
  const theme = themeRaw === 'light' || themeRaw === 'dark' || themeRaw === 'system' ? themeRaw : '';
  const language = raw.language === 'en' || raw.language === 'zh-CN' ? raw.language : '';
  const pageSize = raw.pageSize === '10' || raw.pageSize === '20' || raw.pageSize === '50' ? raw.pageSize : '';
  const out: Record<string, string> = {};
  if (theme) out.theme = theme;
  if (language) out.language = language;
  if (pageSize) out.pageSize = pageSize;
  return out;
}

function readIgnoredHabits(): string[] {
  try {
    const arr: unknown = JSON.parse(localStorage.getItem(HABIT_IGNORED_KEY) || '[]');
    return Array.isArray(arr) ? arr.filter((x): x is string => typeof x === 'string') : [];
  } catch { return []; }
}

function writeIgnoredHabits(ids: string[]): void {
  try { localStorage.setItem(HABIT_IGNORED_KEY, JSON.stringify(ids)); } catch { /* 存不了就不记 */ }
}

export default function PreferencesPage() {
  const [uiPrefs, setUiPrefs] = useState<Record<string, string>>(() => normalizeUiPrefs(readSnapshot()));
  const [uiSaved, setUiSaved] = useState(false);
  const [uiSaving, setUiSaving] = useState(false);
  const [prefs, setPrefs] = useState<Preference[]>([]);
  const [loading, setLoading] = useState(true);
  const [extracting, setExtracting] = useState(false);
  const [staleDays, setStaleDays] = useState(0);
  const [showAdd, setShowAdd] = useState(false);
  const [addContent, setAddContent] = useState('');
  const [addReasoning, setAddReasoning] = useState('');
  const [editing, setEditing] = useState<Preference | null>(null);
  const [editContent, setEditContent] = useState('');
  const [editReasoning, setEditReasoning] = useState('');
  // zx_20261125_1 批5：当前用户由 `currentUserId()` 异步解析；`undefined` = 未解析完。
  const [userId, setUserId] = useState<string | null>(null);
  const [userResolved, setUserResolved] = useState(false);
  const [legacyCount, setLegacyCount] = useState(0);
  const [habits, setHabits] = useState<HabitSuggestion[]>([]);
  const [ignoredHabits, setIgnoredHabits] = useState<string[]>(() => readIgnoredHabits());
  const [userLedger, setUserLedger] = useState<ScopeLedger | null>(null);

  const load = async (id: string | null = userId) => {
    if (!id) { setPrefs([]); setLoading(false); return; }
    setLoading(true);
    try {
      const data = await invoke<Preference[]>('preferences:list', { userId: id });
      const list = Array.isArray(data) ? data : [];
      setPrefs(list);
      setStaleDays(getStaleDays(list));
    } catch (e) { console.error('[prefs] load failed:', e, 'userId:', id); }
    setLoading(false);
  };

  const loadLegacy = async () => {
    try {
      const res = await legacyPreferenceCount();
      setLegacyCount(Number(res?.count) || 0);
    } catch { /* 读不到就当作没有可展示的旧账（写口仍在，claim 会如实回 0） */ }
  };

  const loadHabits = async (id: string) => {
    try {
      const list = await fetchHabitSuggestions(id);
      const ignored = readIgnoredHabits();
      setHabits((Array.isArray(list) ? list : []).filter(h => !ignored.includes(h.id)));
    } catch { setHabits([]); }
  };

  const loadUserLedger = async (id: string) => {
    try { setUserLedger(await knowledge.ledger('user', id)); } catch { setUserLedger(null); }
  };

  /** DB 值优先；DB 空时才显示旧 localStorage 快照（**不**把旧值写回 DB——保存才写）。 */
  const loadUiPrefs = async () => {
    const snapshot = normalizeUiPrefs(readSnapshot());
    const stored: Record<string, string> = {};
    for (const [key, settingKey] of Object.entries(UI_PREF_SETTING_KEYS)) {
      try {
        const v = await invoke<string | null>('settings:get', settingKey);
        if (typeof v === 'string' && v) stored[key] = v;
      } catch { /* 读不到 DB：该键回落快照 */ }
    }
    const merged: Record<string, string> = {};
    merged.theme = normalizeUiPrefs({ theme: stored.theme ?? snapshot.theme ?? getThemeChoice() }).theme ?? 'system';
    merged.language = normalizeUiPrefs({ ...snapshot, language: stored.language ?? snapshot.language }).language ?? 'zh-CN';
    merged.pageSize = normalizeUiPrefs({ ...snapshot, pageSize: stored.pageSize ?? snapshot.pageSize }).pageSize ?? '20';
    setUiPrefs(merged);
  };

  useEffect(() => {
    let alive = true;
    void (async () => {
      const id = await currentUserId();
      if (!alive) return;
      setUserId(id);
      setUserResolved(true);
      await loadUiPrefs();
      if (id) {
        await Promise.all([
          load(id),
          loadLegacy(),
          loadHabits(id),
          loadUserLedger(id),
        ]);
      } else {
        setLoading(false);
      }
    })();
    return () => { alive = false; };
  }, []);

  // zx_20261125_1 批5：保存界面偏好 = **先落 DB，再同步快照**（localStorage 不再是唯一真源）。
  const saveUiPrefs = async () => {
    setUiSaving(true);
    try {
      const theme = (uiPrefs.theme === 'light' || uiPrefs.theme === 'dark' ? uiPrefs.theme : 'system') as ThemeChoice;
      await setTheme(theme);
      await invoke('settings:set', UI_PREF_SETTING_KEYS.language, uiPrefs.language || 'zh-CN');
      await invoke('settings:set', UI_PREF_SETTING_KEYS.pageSize, uiPrefs.pageSize || '20');
      try { localStorage.setItem(UI_PREF_SNAPSHOT_KEY, JSON.stringify(uiPrefs)); } catch { /* 快照不可用不影响 DB */ }
      setUiSaved(true);
      setTimeout(() => setUiSaved(false), 2000);
    } catch (e) {
      notifyDialog({ title: '界面偏好保存失败', tone: 'error', body: (e as Error).message });
    }
    setUiSaving(false);
  };

  async function handleAdd() {
    if (!addContent || !userId) return;
    try { await invoke('preferences:create', { userId, content: addContent, source: 'user_manual', reasoning: addReasoning }); setShowAdd(false); setAddContent(''); setAddReasoning(''); load(); } catch {}
  }
  async function handleDelete(id: string) {
    if (!(await confirmDialog({ title: '删除这条偏好？' }))) return;
    try { await invoke('preferences:delete', id); load(); } catch {}
  }
  async function handleEdit() {
    if (!editing || !editContent) return;
    try { await invoke('preferences:update', { id: editing.id, content: editContent, reasoning: editReasoning }); setEditing(null); load(); } catch {}
  }
  async function handleAutoExtract() {
    if (!userId) return;
    setExtracting(true);
    try { await invoke('preferences:autoExtract', { userId }); load(); } catch { notifyDialog({ title: '自动提取失败', tone: 'error' }); }
    setExtracting(false);
  }

  async function handleClaimLegacy() {
    if (!userId || legacyCount === 0) return;
    if (!(await confirmDialog({ title: `把 ${legacyCount} 条旧版"未归属"偏好归到当前账号？（只迁移这一类行，不改其他记忆）` }))) return;
    try {
      const res = await claimLegacyPreferences(userId);
      setLegacyCount(0);
      await load(userId);
      notifyDialog({ title: `已归属 ${Number(res?.claimed) || 0} 条` });
    } catch (e) { notifyDialog({ title: '归属失败', tone: 'error', body: (e as Error).message }); }
  }

  async function rememberHabit(h: HabitSuggestion) {
    if (!userId) return;
    try {
      await invoke('preferences:create', { userId, content: h.suggestedPreference, source: 'user_manual', reasoning: h.evidence });
      setHabits(prev => prev.filter(x => x.id !== h.id));
      await Promise.all([load(userId), loadUserLedger(userId)]);
    } catch (e) { notifyDialog({ title: '记住失败', tone: 'error', body: (e as Error).message }); }
  }

  function ignoreHabit(h: HabitSuggestion) {
    const next = [...new Set([...ignoredHabits, h.id])];
    setIgnoredHabits(next);
    writeIgnoredHabits(next);
    setHabits(prev => prev.filter(x => x.id !== h.id));
  }

  return (
    <div>
      <PageHeader eyebrow="运维" title="用户偏好" claim="只影响你这一台怎么用：界面、提醒、自动化偏好，改完即时生效。" />

      {/* zx_20261125_1 批5：没有登录身份 ⇒ 读不了也写不了；界面如实说，不回落占位用户。 */}
      {userResolved && !userId && (
        <div className="max-w-2xl flex items-start gap-3 bg-warn-soft border border-warn/30 rounded-control px-4 py-3 mb-4">
          <UserX className="w-5 h-5 text-warn mt-0.5 flex-shrink-0" />
          <div>
            <p className="text-sm font-medium text-warn">未登录，无法读取/保存偏好</p>
            <p className="text-xs text-warn mt-0.5">偏好按当前登录账号归属；登录后回到本页即可看到已记住的偏好。</p>
          </div>
        </div>
      )}

      {/* UI 偏好 */}
      <div className="max-w-lg space-y-3 mb-8">
        <h3 className="text-sm font-medium text-ink-mute flex items-center gap-1"><Settings className="w-4 h-4"/>界面设置</h3>
        <p className="text-xs text-ink-mute">保存在本机数据库（换数据目录不丢）；浏览器 localStorage 仅作首屏快照。</p>
        {(Object.entries(UI_PREF_KEYS) as [string, { label: string; options: string[]; default: string }][]).map(([key, cfg]) => (
          <Section padded={false} className="p-3">
            <label className="block text-sm font-medium mb-1">{cfg.label}</label>
            <select value={uiPrefs[key] || cfg.default} onChange={e => setUiPrefs((p) => ({ ...p, [key]: e.target.value }))}
              className="w-full px-3 py-2 border rounded-control text-sm">{cfg.options.map(o => <option key={o} value={o}>{o}</option>)}</select>
          </Section>
        ))}
        <button onClick={saveUiPrefs} disabled={uiSaving} className={`flex items-center gap-2 px-4 py-2 rounded-control text-sm font-medium disabled:opacity-50 ${uiSaved ? 'bg-ok text-paper' : 'bg-accent text-paper hover:bg-accent/90'}`}>
          {uiSaved ? '已保存' : <><Save className="w-4 h-4"/>{uiSaving ? '保存中...' : '保存界面偏好'}</>}
        </button>
      </div>

      {/* 旧版未归属偏好（真库当前 0 条；有才显示） */}
      {legacyCount > 0 && (
        <div className="max-w-2xl flex items-start gap-3 bg-accent-soft border border-accent/30 rounded-control px-4 py-3 mb-4">
          <NotebookText className="w-5 h-5 text-accent mt-0.5 flex-shrink-0" />
          <div className="flex-1">
            <p className="text-sm font-medium text-accent">未归属（旧版）{legacyCount} 条偏好</p>
            <p className="text-xs text-accent mt-0.5">旧版未登录状态下保存的偏好，不属于任何账号。确认后可归到当前账号。</p>
          </div>
          <button onClick={handleClaimLegacy} disabled={!userId} className="px-3 py-1.5 border border-accent/30 text-accent rounded text-sm hover:bg-accent-soft disabled:opacity-50 flex-shrink-0">归到当前账号</button>
        </div>
      )}

      {/* 过期提醒 */}
      {!loading && prefs.length > 0 && staleDays > STALE_DAYS && (
        <div className="max-w-2xl flex items-start gap-3 bg-warn-soft border border-warn/30 rounded-control px-4 py-3 mb-4">
          <AlertCircle className="w-5 h-5 text-warn mt-0.5 flex-shrink-0" />
          <div className="flex-1"><p className="text-sm font-medium text-warn">偏好已 {Math.floor(staleDays)} 天未更新</p><p className="text-xs text-warn mt-0.5">你的偏好可能已变化，建议重新设置以获得最佳体验</p></div>
          {/* zx_20261005 M14: 指向**偏好问卷**（`/preferences-wizard`），不是安装向导 `/onboarding`。 */}
          <Link to="/preferences-wizard" className="px-3 py-1.5 border border-warn/30 text-warn rounded text-sm hover:bg-warn-soft flex-shrink-0">重新设置</Link>
        </div>
      )}

      {/* zx_20261125_1 批5：用户知识（只读总账） */}
      {userId && userLedger && (
        <Section padded={false} className="max-w-2xl p-4 mb-4">
          <h3 className="text-sm font-medium text-ink-mute flex items-center gap-1 mb-2"><NotebookText className="w-4 h-4"/>用户知识</h3>
          <div className="flex flex-wrap gap-x-5 gap-y-1.5 text-sm">
            {userLedger.items.map(item => (
              <span key={item.key} className={item.available ? 'text-ink-soft' : 'text-warn'} title={item.available ? undefined : (item.reason || '读不到')}>
                {item.label}：{item.available ? item.count : '读不到'}
                {item.available && item.latestAt ? <span className="text-xs text-ink-mute">（最近 {formatDbTime(item.latestAt)}）</span> : null}
              </span>
            ))}
          </div>
        </Section>
      )}

      {/* zx_20261125_1 批5：习惯建议（只建议；记住才写，忽略只记本地） */}
      {userId && habits.length > 0 && (
        <Section padded={false} className="max-w-2xl p-4 mb-6">
          <h3 className="text-sm font-medium text-ink-mute flex items-center gap-1 mb-1"><Lightbulb className="w-4 h-4"/>习惯建议</h3>
          <p className="text-xs text-ink-mute mb-3">从你的任务记录确定性派生；点"记住"才写入偏好，点"忽略"只在本机隐藏。</p>
          <div className="space-y-2">
            {habits.map(h => (
              <div key={h.id} className="flex items-start justify-between gap-3 border rounded-control px-3 py-2">
                <div className="min-w-0">
                  <p className="text-sm text-ink"><span className="text-ink-mute">{h.label}：</span>{h.value}</p>
                  <p className="text-xs text-ink-mute mt-0.5">{h.evidence} · 置信 {Math.round(h.confidence * 100)}%</p>
                </div>
                <div className="flex gap-1 shrink-0">
                  <button onClick={() => rememberHabit(h)} className="text-xs px-2 py-1 bg-accent-soft text-accent rounded hover:bg-accent/10">记住</button>
                  <button onClick={() => ignoreHabit(h)} className="text-xs px-2 py-1 border rounded text-ink-mute hover:bg-paper">忽略</button>
                </div>
              </div>
            ))}
          </div>
        </Section>
      )}

      {/* Agent 偏好 */}
      <div className="max-w-2xl">
        <div className="flex items-center justify-between mb-4">
          <div>
            <h3 className="text-sm font-medium text-ink-mute flex items-center gap-1"><Brain className="w-4 h-4"/>已记住的偏好 ({prefs.length})</h3>
            <p className="text-xs text-ink-mute mt-0.5">通过偏好设置向导、Agent 对话或自动提取积累</p>
          </div>
          <div className="flex items-center gap-2">
            <button aria-label="刷新" onClick={() => load()} className="p-1.5 hover:bg-paper rounded"><RefreshCw className="w-3.5 h-3.5"/></button>
          </div>
        </div>

        {loading ? <p className="text-sm text-ink-mute py-4">加载中...</p> : prefs.length === 0 ? (
          <Section padded={false} className="p-8 text-center text-ink-mute">
            <Sparkles className="w-14 h-14 mx-auto mb-4 text-warn opacity-60" />
            <p className="text-base font-medium mb-1">{userId ? '尚无用户偏好' : '登录后可查看偏好'}</p>
            <p className="text-sm mb-6">{userId ? '通过引导向导快速设置，或让 Agent 在对话中逐渐了解你' : '偏好按登录账号归属，当前没有可展示的记录'}</p>
            <div className="flex gap-3 justify-center flex-wrap">
              <Link to="/preferences-wizard" className="inline-flex items-center gap-1 px-4 py-2 bg-accent text-paper rounded-control text-sm hover:bg-accent/90"><Sparkles className="w-4 h-4"/>偏好设置向导</Link>
              <button onClick={() => setShowAdd(true)} disabled={!userId} className="inline-flex items-center gap-1 px-4 py-2 border rounded-control text-sm hover:bg-paper disabled:opacity-50"><Plus className="w-4 h-4"/>添加偏好</button>
              <button onClick={handleAutoExtract} disabled={extracting || !userId} className="inline-flex items-center gap-1 px-4 py-2 border rounded-control text-sm hover:bg-paper disabled:opacity-50"><Scan className="w-4 h-4"/>{extracting ? '提取中...' : '自动提取'}</button>
            </div>
            {userId && <p className="text-xs text-ink-mute mt-4">或者通过 IM 对 Agent 说"记住我偏好..."开始积累</p>}
          </Section>
        ) : (
          <div className="space-y-3">
            <div className="flex items-center gap-2 mb-2">
              <button onClick={() => setShowAdd(true)} disabled={!userId} className="text-xs px-2 py-1 bg-accent text-paper rounded hover:bg-accent/90 disabled:opacity-50 flex items-center gap-1"><Plus className="w-3 h-3"/>添加偏好</button>
              <button onClick={handleAutoExtract} disabled={extracting || !userId} className="text-xs px-2 py-1 bg-accent-soft text-accent rounded hover:bg-accent/90 disabled:opacity-50 flex items-center gap-1"><Wand2 className="w-3 h-3"/>{extracting ? '提取中...' : '自动提取'}</button>
            </div>
            {prefs.map(p => (
              <Section padded={false} className="p-4 flex items-start justify-between gap-3 sm:gap-4 hover:bg-paper group">
                <div className="flex-1 min-w-0">
                  <p className="text-sm text-ink-soft">{p.content}</p>
                  <div className="flex gap-2 mt-2 flex-wrap items-center">
                    {p.reasoning && <span className="text-xs text-ink-mute">原因: {p.reasoning}</span>}
                    <span className={`text-micro px-1.5 py-0.5 rounded bg-paper text-ink-soft`}>{SOURCE_LABELS[p.source] || p.source}</span>
                    <span className="text-xs text-ink-mute">{formatDbTime(p.created_at)}</span>
                  </div>
                </div>
                <div className="flex gap-1 opacity-0 group-hover:opacity-100 transition-opacity shrink-0">
                  <button aria-label="编辑" onClick={() => { setEditing(p); setEditContent(p.content); setEditReasoning(p.reasoning || ''); }} className="p-1 hover:bg-accent-soft rounded"><Edit className="w-3 h-3 text-accent"/></button>
                  <button aria-label="删除" onClick={() => handleDelete(p.id)} className="p-1 hover:bg-bad-soft rounded"><Trash2 className="w-3 h-3 text-bad"/></button>
                </div>
              </Section>
            ))}
          </div>
        )}
      </div>

      {/* 添加偏好弹窗 */}
      {showAdd && (
        <div className="fixed inset-0 bg-black/30 flex items-center justify-center z-50" onClick={() => setShowAdd(false)}>
          <div className="bg-surface rounded-card shadow-lg p-6 w-full max-w-md" onClick={e => e.stopPropagation()}>
            <h3 className="text-lg font-bold mb-4">添加偏好</h3>
            <div className="space-y-3">
              <div><label className="text-sm font-medium">偏好内容 *</label><textarea value={addContent} onChange={e => setAddContent(e.target.value)} className="w-full px-3 py-2 border rounded-control text-sm mt-1" rows={3} placeholder="如：用户偏好使用TypeScript+Elysia+Zod做后端开发"/></div>
              <div><label className="text-sm font-medium">原因（可选）</label><input value={addReasoning} onChange={e => setAddReasoning(e.target.value)} className="w-full px-3 py-2 border rounded-control text-sm mt-1" placeholder="如：用户在第3次纠正Agent的框架选择后明确表达"/></div>
            </div>
            <div className="flex justify-end gap-2 mt-4"><button onClick={() => setShowAdd(false)} className="px-4 py-2 border rounded-control text-sm">取消</button><button onClick={handleAdd} disabled={!addContent || !userId} className="px-4 py-2 bg-accent text-paper rounded-control text-sm disabled:opacity-50">保存</button></div>
          </div>
        </div>
      )}

      {/* 编辑偏好弹窗 */}
      {editing && (
        <div className="fixed inset-0 bg-black/30 flex items-center justify-center z-50" onClick={() => setEditing(null)}>
          <div className="bg-surface rounded-card shadow-lg p-6 w-full max-w-md" onClick={e => e.stopPropagation()}>
            <h3 className="text-lg font-bold mb-4">编辑偏好</h3>
            <div className="space-y-3">
              <div><label className="text-sm font-medium">偏好内容</label><textarea value={editContent} onChange={e => setEditContent(e.target.value)} className="w-full px-3 py-2 border rounded-control text-sm mt-1" rows={3}/></div>
              <div><label className="text-sm font-medium">原因（可选）</label><input value={editReasoning} onChange={e => setEditReasoning(e.target.value)} className="w-full px-3 py-2 border rounded-control text-sm mt-1"/></div>
            </div>
            <div className="flex justify-end gap-2 mt-4"><button onClick={() => setEditing(null)} className="px-4 py-2 border rounded-control text-sm">取消</button><button onClick={handleEdit} disabled={!editContent} className="px-4 py-2 bg-accent text-paper rounded-control text-sm disabled:opacity-50">保存</button></div>
          </div>
        </div>
      )}
    </div>
  );
}
