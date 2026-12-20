import { useState, useEffect, useRef } from 'react';
// zx_20261128_3 P2（UI-3）：卡片/分段统一走共用原语。
import { Section } from '../components/ui/Card';
import { confirmDialog } from '../lib/dialog';
import { invoke, projects as projectsApi, admin, skills, knowledge as knowledgeApi } from '../lib/ipc';
import { useLiveQuery } from '../lib/useLiveQuery';
import { FreshnessPill } from '../components/FreshnessPill';
import { Brain, RefreshCw, Star, Trash2, Search, ThumbsDown, Plus, X, Pencil, FileText } from 'lucide-react';
import { formatDbTime } from '../lib/deliverable-view';
// zx_20261121_3 M5：页头 / 按钮 / 三态统一走共用原语（一处形状），逻辑与文案保持原样。
import { PageHeader, Button, EmptyState, ErrorState, Skeleton, Pill } from '../components/ui';
// zx_20261130_2 S1（M1）「会遗忘」可见：三态人话名引 main 侧真源——阈值 0.75/0.35 与本页无关，
//   本页只认 `m.decay`（main 侧 `decayView` 组装好的强度/半衰期/锚点/三态）；这里不重算任何衰减公式。
import { DECAY_STATE_LABEL, type DecayState } from '../../../src/main/core/memory-decay.js';
// zx_20260920_1 M7: 星号阈值引真源（同 ProjectDetailPage）——基线抬到 0.6 后 `> 0.5` 会让每条新记忆默认亮星。
import { MEM_IMPORTANCE_DEFAULT } from '../../../src/main/core/memory-constants.js';
// zx_20260930 M8: 哨兵取值（归档/墓碑）的中文名**不在这里手抄**——分级词表唯一真源在 core/memory-lifecycle.ts。
// zx_20261108_1 B4: **来源词表**同引这一份（`MEM_SOURCE_LABEL`），页面不再直接上屏 `agent_execution` 这类英文原值。
import { MEM_GRADES, MEM_SOURCE_LABEL, MEM_TYPE_ARCHIVED, MEM_TYPE_DELETED, MEM_TYPE_LABEL } from '../../../src/main/core/memory-lifecycle.js';
// zx_20261107_1 B4: 注入 ROI 的形状取 main 侧真源（仅类型，打包期擦除），不在本页手抄镜像。
import type { InjectionRoiView } from '../../../src/main/core/memory-injection-stats.js';
// zx_20261108_1 B4: 列表行/详情/容量的形状同取 main 侧零依赖真源（仅类型，打包期擦除）。
import type { MemoryAdminRow, MemoryCapacity, MemoryDetail, MemoryListResult, MemoryMutation } from '../../../src/main/core/memory-admin.js';
// zx_20261130_2 S3（M3）「迁」：三中心迁移候选的形状与方向中文名取 main 侧真源（仅类型/常量引用）。
import { MIGRATION_DIRECTION_LABEL, type MigrationResult } from '../../../src/main/core/knowledge-migration.js';
// zx_20261218_12 S2「记忆回执效果上屏」：回执效果卡的视图纯函数 / 形状 / 空态文案同出零依赖
//   `memory-feedback-view.ts`（不把主进程依赖拖进渲染包；0 回执走「尚无回执」空态，不拿数字 0 冒充）。
import { feedbackEffectCardOf, type MemoryFeedbackEffectLike } from '../../../src/main/core/memory-feedback-view.js';

interface InjectionStats { injected: number; distinctMemories: number; usedTimes: number; completed: number; failed: number; pending: number; charsInjected: number; hitRate: number; failedShare: number; wasteChars: number; }
interface ProjectItem { id: string; name: string; }
interface HealthData { total: number; typeCounts: Record<string, number>; avgConfidence: number; conflictCount: number; exemplarCount: number; prospectCount: number; draftCount: number; tripleCount: number; }
interface SkillDraft { id: string; name: string; description: string; steps: string[]; }
type Notice = { kind: 'ok' | 'err'; text: string } | null;

const PAGE_SIZE = 50;
/** 新增/修订可选类型：哨兵（归档/墓碑）走生命周期动作，不经人工写口。 */
const TYPE_OPTIONS = Object.entries(MEM_TYPE_LABEL).filter(([k]) => k !== MEM_TYPE_ARCHIVED && k !== MEM_TYPE_DELETED);
const SOURCE_OPTIONS = Object.entries(MEM_SOURCE_LABEL);

/**
 * 衰减三态 → Pill 色（S1）。颜色是**表现层的事**，三态名仍取 `DECAY_STATE_LABEL` 的唯一一份。
 * `faded` 用 `neutral` 而非 `bad`：衰减是自然变旧，**不是错误**，更不是"该删了"（墓碑纪律不变）。
 */
const DECAY_TONE: Record<DecayState, 'ok' | 'warn' | 'neutral'> = { fresh: 'ok', aging: 'warn', faded: 'neutral' };
/** 细进度条的填充色——与上面 Pill 同一套三态，不新增视觉原语。 */
const DECAY_BAR: Record<DecayState, string> = { fresh: 'bg-ok', aging: 'bg-warn', faded: 'bg-ink-mute' };

/**
 * 列表里的「强度」一格（S1）：一个 Pill（三态名 + 数值）＋ 一条细进度条。
 *
 * ⚠ 数值与三态**都读 `decay`**（main 侧 `decayView` 的产出）：本组件只做百分比与着色，
 *   不重算 `0.5 ** (age/halfLife)`——渲染层重算公式＝第二处落到同一件事上。
 */
function StrengthCell({ decay }: { decay: NonNullable<MemoryAdminRow['decay']> }) {
  const pct = Math.max(1, Math.min(100, Math.round(decay.strength * 100)));
  const title = `强度 ${decay.strength.toFixed(2)} · 有效半衰期 ${decay.halfLifeDays.toFixed(1)} 天 · 已过 ${decay.ageDays.toFixed(1)} 天 · ` +
    `最近使用 ${decay.lastUsedAt ?? '（未记）'}`;
  return (
    <span className="inline-flex items-center gap-1.5" title={title}>
      <Pill tone={DECAY_TONE[decay.state]}>强度 {decay.strength.toFixed(2)} · {DECAY_STATE_LABEL[decay.state]}</Pill>
      <span className="w-14 h-1 rounded-full bg-line overflow-hidden" aria-hidden="true">
        <span className={`block h-full ${DECAY_BAR[decay.state]}`} style={{ width: `${pct}%` }} />
      </span>
    </span>
  );
}

export default function MemoriesPage() {
  const [items, setItems] = useState<MemoryAdminRow[]>([]);
  const [counts, setCounts] = useState<Array<{memory_type:string;cnt:number}>>([]);
  const [health, setHealth] = useState<HealthData | null>(null);
  const [injStats, setInjStats] = useState<InjectionStats | null>(null);
  const [roi, setRoi] = useState<InjectionRoiView | null>(null);
  // zx_20261130_2 S3（M3）：三中心迁移候选（只读；`null` = 还没读到，不当成「0 条」）。
  const [migrations, setMigrations] = useState<MigrationResult | null>(null);
  const [drafts, setDrafts] = useState<SkillDraft[]>([]);
  const [typeFilter, setTypeFilter] = useState('');
  const [projFilter, setProjFilter] = useState('');
  const [sourceFilter, setSourceFilter] = useState('');
  const [timeFrom, setTimeFrom] = useState('');
  const [timeTo, setTimeTo] = useState('');
  const [projList, setProjList] = useState<ProjectItem[]>([]);
  const [search, setSearch] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');
  const [keywordMode, setKeywordMode] = useState<'fts' | 'like' | 'none'>('none');
  const [page, setPage] = useState(0);
  const [total, setTotal] = useState(0);
  const [notice, setNotice] = useState<Notice>(null);
  const [capacity, setCapacity] = useState<MemoryCapacity | null>(null);
  // zx_20261206_1 S15：回执 shadow 的只读计数（0 不显示；null = 读不到，不冒充 0）。
  const [feedbackPending, setFeedbackPending] = useState<number | null>(null);
  // zx_20261218_12 S2：回执效果（只读 IPC `memory:feedbackEffect` 直取 `memoryFeedbackEffect` 结果；
  //   null = 还没读到/读不到，不冒充「0 回执」）。
  const [feedbackEffect, setFeedbackEffect] = useState<MemoryFeedbackEffectLike | null>(null);
  /** zx_20261115_1 M7：辅助块读失败的**逐块**原因（空对象 = 都读到了）。 */
  const [auxFailures, setAuxFailures] = useState<Record<string, string>>({});
  const markFail = (label: string, e: unknown): void => {
    setAuxFailures((prev) => (label in prev ? prev : { ...prev, [label]: (e as Error)?.message || String(e) }));
  };
  const clearFail = (label: string): void => {
    setAuxFailures((prev) => (label in prev ? Object.fromEntries(Object.entries(prev).filter(([k]) => k !== label)) : prev));
  };

  // zx_20261108_1 B4: 搜索改**服务端**取数（此前只在当前页 50 条里过滤 ⇒ 全库第 51 条起永远搜不到）。
  //   防抖 300ms 避免逐键打库；换筛选条件即回第 1 页（否则旧页码可能落在新结果集之外）。
  useEffect(() => {
    const t = setTimeout(() => setDebouncedSearch(search.trim()), 300);
    return () => clearTimeout(t);
  }, [search]);
  useEffect(() => { setPage(0); }, [typeFilter, projFilter, sourceFilter, debouncedSearch, timeFrom, timeTo]);

  useEffect(() => { loadProjects(); loadHealth(); loadDrafts(); void loadMigrations(); }, []);

  // zx_20261206_1 S15：只读计数——回执在生效前只观察；按当前项目筛选，读不到不冒充 0。
  useEffect(() => {
    let alive = true;
    invoke<{ total?: number }>('memory:feedbackStats', projFilter ? { projectId: projFilter } : {})
      .then((r) => { if (alive) setFeedbackPending(typeof r?.total === 'number' ? r.total : 0); })
      .catch(() => { if (alive) setFeedbackPending(null); });
    return () => { alive = false; };
  }, [projFilter]);

  // zx_20261218_12 S2：回执效果读口——只调只读 IPC（main 侧 `memoryFeedbackEffect` 原样返回，不重算第二份）；
  //   读不到如实记在 fail 列表（不当作「0 回执」）。
  async function loadFeedbackEffect() {
    try {
      const e = await invoke<MemoryFeedbackEffectLike>('memory:feedbackEffect');
      setFeedbackEffect(e);
      clearFail('回执效果');
    } catch (e) { markFail('回执效果', e); }
  }
  useEffect(() => { void loadFeedbackEffect(); }, []);

  // A1/A2 (2026-09-04_2): useLiveQuery 统一保鲜 —— 记忆列表随 memory_injected（命中当前项目筛选）自动刷新；
  // 无常·保鲜：超 90s 无事件即提示"可能已过期"
  const q = useLiveQuery(async () => {
    const d = await admin.memories({
      type: typeFilter || undefined,
      projectId: projFilter || undefined,
      source: sourceFilter || undefined,
      keyword: debouncedSearch || undefined,
      timeFrom: timeFrom || undefined,
      timeTo: timeTo || undefined,
      offset: page * PAGE_SIZE,
      limit: PAGE_SIZE,
    });
    return d;
  }, [typeFilter, projFilter, sourceFilter, debouncedSearch, timeFrom, timeTo, page], {
    liveTypes: ['task.memory_injected', 'memory.changed'],
    match: (e) => !projFilter || e.projectId === projFilter,
    debounceMs: 900,
    onRefreshed: () => { void loadHealth(); void loadInjectionStats(); void loadInjectionRoi(); },
  });
  // zx_20261018_3 批一: 注入账是本筛选项目（或全部）的一笔实数——与上面的列表同一刷新节奏。
  useEffect(() => { void loadInjectionStats(); void loadInjectionRoi(); }, [projFilter]);
  useEffect(() => {
    if (q.data) {
      setItems((q.data as MemoryListResult).list || []);
      setCounts(q.data.counts || []);
      setTotal(q.data.total || 0);
      setKeywordMode((q.data as MemoryListResult).keywordMode || 'none');
    }
  }, [q.data]);

  async function loadProjects() { try { const d = await projectsApi.list() as unknown as ProjectItem[]; setProjList(d); clearFail('项目'); } catch (e) { markFail('项目', e); } }
  async function loadHealth() { try { const h = await admin.memoryHealth(); setHealth(h); clearFail('索引健康'); } catch (e) { markFail('索引健康', e); } }
  // 只认最后一次请求：快速切换项目筛选时，旧响应不得覆盖新项目的结果。
  const injSeq = useRef(0);
  async function loadInjectionStats() {
    const seq = ++injSeq.current;
    try {
      const s = await admin.memoryInjectionStats(projFilter || undefined);
      if (seq === injSeq.current) { setInjStats(s); clearFail('注入统计'); }
    } catch (e) { if (seq === injSeq.current) markFail('注入统计', e); }
  }
  // zx_20261107_1 B4: 注入 ROI——同一序号纪律（快速切项目时旧响应不得覆盖新项目）。
  const roiSeq = useRef(0);
  async function loadInjectionRoi() {
    const seq = ++roiSeq.current;
    try {
      const v = await admin.injectionRoi(projFilter || undefined);
      if (seq === roiSeq.current) { setRoi(v); clearFail('注入 ROI'); }
    } catch (e) { if (seq === roiSeq.current) markFail('注入 ROI', e); }
  }
  async function loadDrafts() { try { const d = await skills.listDrafts(); setDrafts((d as unknown as { drafts: SkillDraft[] }).drafts || []); clearFail('技能草案'); } catch (e) { markFail('技能草案', e); } }
  async function loadCapacity() { try { setCapacity(await admin.memoryCapacity()); } catch (e) { setNotice({ kind: 'err', text: `容量读取失败：${(e as Error).message}` }); } }
  // zx_20261130_2 S3（M3）「迁」：三中心迁移候选——只读聚合，读失败如实记在 fail 列表、不补「0 条」。
  async function loadMigrations() {
    try {
      const r = await knowledgeApi.migrations();
      setMigrations(r);
      clearFail('迁移全景');
    } catch (e) { markFail('迁移全景', e); }
  }

  /** 写后统一刷新：列表 + 健康 +（若容量已展开）容量。 */
  async function refreshAfterWrite() {
    await q.reload();
    void loadHealth();
    if (capacity) void loadCapacity();
  }

  async function handleDelete(id: string) {
    if (!(await confirmDialog({ title: '确定遗忘此记忆？正文将清除，只在「墓碑」审计面留痕（不可恢复）。' }))) return;
    try {
      await admin.deleteMemory(id);
      setNotice({ kind: 'ok', text: '已遗忘该记忆（可在「墓碑」筛选中查看留痕）' });
      if (detail?.memory.id === id) setDetailId(null);
      await refreshAfterWrite();
    } catch (e) { setNotice({ kind: 'err', text: `遗忘失败：${(e as Error).message}` }); }
  }
  async function handleDownweight(id: string) {
    if (!(await confirmDialog({ title: '确定降权此记忆？将降低其可信度（保留内容）。' }))) return;
    try { await admin.downweightMemory(id); setNotice({ kind: 'ok', text: '已降权' }); await refreshAfterWrite(); }
    catch (e) { setNotice({ kind: 'err', text: `降权失败：${(e as Error).message}` }); }
  }
  async function handleMarkExemplar(id: string) {
    try { await admin.markExemplar(id); setNotice({ kind: 'ok', text: '已标记为通用智慧样例' }); await refreshAfterWrite(); }
    catch (e) { setNotice({ kind: 'err', text: `标记失败：${(e as Error).message}` }); }
  }
  async function handleApproveDraft(draftId: string) { try { await skills.approve(draftId); loadDrafts(); } catch {} }
  async function handleRejectDraft(draftId: string) { try { await skills.reject(draftId); loadDrafts(); } catch {} }

  // ===== zx_20261108_1 B4: 详情抽屉（来源 / 证据 / 注入历史 / 改账历史）=====
  const [detailId, setDetailId] = useState<string | null>(null);
  const [detail, setDetail] = useState<MemoryDetail | null>(null);
  const [detailError, setDetailError] = useState('');
  const [editContent, setEditContent] = useState('');
  const [editType, setEditType] = useState('');
  const [editImportance, setEditImportance] = useState('');
  const [saving, setSaving] = useState(false);

  async function openDetail(id: string) {
    setDetailId(id); setDetail(null); setDetailError('');
    try {
      const d = await admin.memoryDetail(id);
      setDetail(d);
      setEditContent(d.memory.content || '');
      setEditType(d.memory.memory_type || '');
      setEditImportance(String(d.memory.importance ?? MEM_IMPORTANCE_DEFAULT));
    } catch (e) { setDetailError(`详情读取失败：${(e as Error).message}`); }
  }

  async function handleRevise() {
    if (!detail) return;
    const m = detail.memory;
    const patch: MemoryMutation = { op: 'revise', id: m.id };
    let changed = false;
    const content = editContent.trim();
    if (content && content !== m.content) { patch.content = content; changed = true; }
    if (editType && editType !== m.memory_type) { patch.type = editType; changed = true; }
    const imp = Number(editImportance);
    if (Number.isFinite(imp) && imp !== m.importance) { patch.importance = imp; changed = true; }
    if (!changed) { setDetailError('没有要修改的字段'); return; }
    setSaving(true); setDetailError('');
    try {
      await admin.memoryMutate(patch);
      setNotice({ kind: 'ok', text: '已保存修订' });
      await openDetail(m.id);
      await refreshAfterWrite();
    } catch (e) { setDetailError(`保存失败：${(e as Error).message}`); }
    finally { setSaving(false); }
  }

  // ===== zx_20261108_1 B4: 手动新增 =====
  const [addOpen, setAddOpen] = useState(false);
  const [addContent, setAddContent] = useState('');
  const [addProject, setAddProject] = useState('');
  const [addType, setAddType] = useState('episodic');
  const [addImportance, setAddImportance] = useState(String(MEM_IMPORTANCE_DEFAULT));

  async function handleAdd() {
    const content = addContent.trim();
    if (!content) { setNotice({ kind: 'err', text: '记忆内容不能为空' }); return; }
    setSaving(true);
    try {
      await admin.memoryMutate({
        op: 'add',
        content,
        projectId: addProject || null,
        type: addType,
        importance: Number(addImportance),
      });
      setAddOpen(false);
      setAddContent('');
      setNotice({ kind: 'ok', text: '已新增记忆（来源：手动新增）' });
      await refreshAfterWrite();
    } catch (e) { setNotice({ kind: 'err', text: `新增失败：${(e as Error).message}` }); }
    finally { setSaving(false); }
  }

  function signals(m: MemoryAdminRow): { conflict: boolean; deep: boolean; volatile: boolean; verified: boolean; sublated: boolean } {
    try {
      const ctx = JSON.parse(m.context_json || '{}') as Record<string, unknown>;
      const app = ctx.applicability as { stability?: string } | undefined;
      const ev = ctx.evidence as { verified?: boolean; file_path?: string } | undefined;
      return {
        conflict: !!(ctx.conflict_flag || ctx.potential_conflict),
        deep: ctx.processing_depth === 'deep',
        volatile: app?.stability === 'volatile',
        verified: !!(ev?.verified || ev?.file_path),
        sublated: !!ctx.sublated,
      };
    } catch { return { conflict: false, deep: false, volatile: false, verified: false, sublated: false }; }
  }

  // zx_20261019 实机 E2E 修: 类型词表**不在本页手抄**——取 `core/memory-lifecycle.ts` 的唯一一份
  //   （此前本页与 ProjectDetailPage 各一份，两份都漏 `acceptance_failure`/`panorama` ⇒ 显示英文原始键）。
  const SENTINEL_LABEL: Record<string, string> = Object.fromEntries(MEM_GRADES.map(g => [g.grade, g.label]));
  const typeLabel = (t: string) => MEM_TYPE_LABEL[t] || SENTINEL_LABEL[t] || t;
  // zx_20260930 M8: 归档/墓碑的颜色（**颜色是表现层的事**，不进领域模块）——沿用分级词表的 grade 键，名字从那边取。
  const typeColors: Record<string, string> = { episodic:'bg-accent-soft text-accent', semantic:'bg-ok-soft text-ok', procedural:'bg-accent-soft text-accent', preference:'bg-warn-soft text-warn', prospective:'bg-accent-soft text-accent', retrospective:'bg-accent-soft text-accent', limiting_belief:'bg-bad-soft text-bad', failure_knowledge:'bg-bad-soft text-bad', subagent_experience:'bg-ok-soft text-ok', acceptance_failure:'bg-warn-soft text-warn', archetype_correction:'bg-accent-soft text-accent', panorama:'bg-accent-soft text-accent', negative:'bg-bad-soft text-bad', unknown:'bg-paper text-ink-soft', archived:'bg-paper text-ink-mute', deleted:'bg-line text-ink-soft' };
  const valenceLabel = (v: string|undefined) => v === 'positive' ? '✓正' : v === 'negative' ? '✗负' : '';
  const valenceColor = (v: string|undefined) => v === 'positive' ? 'text-ok' : v === 'negative' ? 'text-bad' : 'text-ink-mute';
  /** 墓碑/归档是 `memory_type` 列上的**哨兵取值**，与 `episodic` 等类型挤在一列 ⇒ 名字从分级词表取，不手抄。 */
  const isTombstone = (m: MemoryAdminRow) => m.memory_type === MEM_TYPE_DELETED;
  const hasFilters = !!(projFilter || sourceFilter || debouncedSearch || timeFrom || timeTo);
  // C1 (2026-09-03_2): 记忆冲突批量处理（接线 superseded 语义，零新机制）
  // zx_20261212_1 P1-b（A-F13）：改**全库冲突一次性扬弃**——旧实现只处理当前分页 items，且冲突<2 静默 return，
  //   29 条冲突散落多页时「按了等于没按」。main 侧新增 all:true 分支按 conflict_with 成对保留高重要性者。
  const [resolveMsg, setResolveMsg] = useState('');
  const [resolving, setResolving] = useState(false);
  const resolveConflicts = async () => {
    if (resolving) return;
    setResolving(true);
    setResolveMsg('扬弃中…');
    try {
      const r = await invoke('memory:resolveConflicts', { all: true }) as { resolved?: number; ok?: boolean };
      setResolveMsg(`已扬弃 ${Number(r?.resolved ?? 0)} 条冲突记忆（每组保留最高重要性一条）`);
    } catch (e) {
      setResolveMsg(`扬弃失败：${(e as Error).message || String(e)}`);
    } finally {
      setResolving(false);
      await q.reload(); await loadHealth();
    }
  };

  // zx_20261121_3 M5：一句主张只用页面已有事实（总条数 / 冲突条数 / 当前筛选），不编数字。
  const loadingFirst = q.loading && q.data == null;
  const memoryClaim = loadingFirst
    ? '正在读取记忆列表。'
    : q.error
      ? '记忆列表读取失败，可在下方重试。'
      : hasFilters
        ? `当前筛选命中 ${total} 条记忆。`
        : health && health.conflictCount > 0
          ? `共 ${total} 条记忆，其中 ${health.conflictCount} 条冲突待处理。`
          : `共 ${total} 条记忆。`;

  const header = (
    <PageHeader
      eyebrow="记忆"
      title="系统记忆"
      claim={memoryClaim}
      actions={
        <>
          {feedbackPending != null && feedbackPending > 0 && (
            <span
              className="text-micro px-1.5 py-0.5 rounded-full border border-warn/30 bg-warn-soft text-warn"
              title="回执只记录、不参与记忆强度/召回排序（shadow）；生效前只观察"
            >
              待观察 {feedbackPending} 条
            </span>
          )}
          <FreshnessPill q={q} />
          <Button
            variant="ghost"
            size="sm"
            aria-label="刷新记忆列表"
            title="刷新"
            icon={<RefreshCw className="w-4 h-4" />}
            onClick={() => { void q.reload(); void loadHealth(); void loadDrafts(); void loadFeedbackEffect(); if (capacity) void loadCapacity(); }}
          />
        </>
      }
      primaryAction={<Button variant="primary" icon={<Plus className="w-3.5 h-3.5" />} onClick={() => setAddOpen(true)}>新增记忆</Button>}
    />
  );

  if (loadingFirst) {
    return (
      <div>
        {header}
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 mb-4">
          {Array.from({ length: 8 }).map((_, i) => <Skeleton key={i} className="h-16 w-full" />)}
        </div>
        <div className="space-y-2">
          {Array.from({ length: 5 }).map((_, i) => <Skeleton key={i} className="h-24 w-full" />)}
        </div>
      </div>
    );
  }
  return (
    <div>
      {header}

      {/* zx_20261108_1 B4: 写口结果**当面上屏**（成功/失败都不静默）。 */}
      {notice && (
        <div className={`mb-3 rounded-control border px-3 py-2 text-xs flex items-center justify-between gap-3 ${notice.kind === 'ok' ? 'bg-ok-soft border-ok/30 text-ok' : 'bg-bad-soft border-bad/30 text-bad'}`}>
          <span>{notice.text}</span>
          <button aria-label="关闭" onClick={() => setNotice(null)} className="p-0.5 hover:bg-surface/60 rounded"><X className="w-3.5 h-3.5"/></button>
        </div>
      )}

      {/* Phase C (2026-08-28 zx_1): 记忆健康度概览（元认知监控——让系统记忆质量可见） */}
      {/* zx_20261121_3 M5：指标卡一处形状——纸面 + 线；数字等宽，颜色只表语义。 */}
      {/* zx_20261219_1 S4：首屏只保留 4 张最可行动的指标卡（≤7±2），其余 4 项收进「更多指标」折叠（数值仍可达）。 */}
      {health && (
        <div className="mb-4 space-y-2">
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-3" data-memory-primary-metrics>
            <div className="rounded-card border border-line bg-surface p-3"><p className="font-mono text-lg font-medium tnum text-ink">{health.total}</p><p className="text-mini text-ink-mute">总记忆</p></div>
            <div className="rounded-card border border-line bg-surface p-3"><p className="font-mono text-lg font-medium tnum text-accent">{health.avgConfidence}%</p><p className="text-mini text-ink-mute">平均可信度</p></div>
            <div className="rounded-card border border-line bg-surface p-3"><p className={`font-mono text-lg font-medium tnum ${health.conflictCount>0?'text-bad':'text-ink'}`}>{health.conflictCount}</p><p className="text-mini text-ink-mute">冲突记忆</p></div>
            <div className="rounded-card border border-line bg-surface p-3"><p className="font-mono text-lg font-medium tnum text-accent">{health.draftCount}</p><p className="text-mini text-ink-mute">待审批技能草案</p></div>
          </div>
          <details className="rounded-control border border-line bg-surface px-3 py-1.5">
            <summary className="cursor-pointer text-mini text-ink-mute">更多指标</summary>
            <div className="mt-1.5 flex items-center gap-4 flex-wrap text-mini text-ink-mute tnum">
              <span>通用智慧样例 <b className="text-warn">{health.exemplarCount}</b></span>
              <span>前瞻记忆 <b className="text-ink">{health.prospectCount}</b></span>
              <span>知识图谱三元组 <b className="text-ok">{health.tripleCount}</b></span>
              <span>记忆类型数 <b className="text-ink-mute">{Object.keys(health.typeCounts).length}</b></span>
            </div>
          </details>
        </div>
      )}

      {/* zx_20261219_1 S4：注入账 + 回执效果合为同一条「记忆效果」扁平带（字段与空态语义原样保留）。 */}
      {(injStats || feedbackEffect) && (
        <Section padded={false} className="tnum px-3 py-2 mb-4 flex items-center gap-3 sm:gap-4 flex-wrap text-xs" data-memory-effect-strip>
          {/* zx_20261018_3 批一: 注入账（`wa_context_injections` 的读者）——注入与主动引用**分账**，不再混为一谈。 */}
          {injStats && (
            <>
              <span className="font-medium text-ink-soft">记忆注入账{projFilter ? '（当前项目）' : '（全部项目）'}</span>
              <span className="text-ink-mute">注入 <b className="text-ink">{injStats.injected}</b> 次</span>
              <span className="text-ink-mute">覆盖 <b className="text-ink">{injStats.distinctMemories}</b> 条</span>
              <span className="text-ink-mute">主动引用 <b className="text-ink">{injStats.usedTimes}</b> 次</span>
              {/* zx_20261101_2 M5: 注入效果账——字数、命中率、失败任务占比，"这段记忆值不值"可核对。 */}
              <span className="text-ink-mute">已注入 <b className="text-ink">{injStats.charsInjected}</b> 字</span>
              <span className="text-ink-mute">命中率 <b className={injStats.hitRate < 0.2 && injStats.injected > 0 ? 'text-warn' : 'text-ink'}>{(injStats.hitRate * 100).toFixed(0)}%</b>{injStats.distinctMemories > 0 ? <span className="text-ink-mute">（{injStats.usedTimes}/{injStats.distinctMemories} 条）</span> : null}</span>
              <span className="text-ink-mute">失败任务占比 <b className={injStats.failedShare > 0.3 ? 'text-bad' : 'text-ink'}>{(injStats.failedShare * 100).toFixed(0)}%</b></span>
              <span className="text-ink-mute">结局：完成 {injStats.completed} · 失败 {injStats.failed} · 待定 {injStats.pending}{injStats.wasteChars > 0 ? ` · 白注入 ${injStats.wasteChars} 字` : ''}</span>
              {injStats.injected > 0 && injStats.hitRate < 0.2 && (
                <span className="text-warn">命中偏低：可缩短记忆正文、降低记忆预算，或清理长期未被引用的条目。</span>
              )}
            </>
          )}
          {injStats && feedbackEffect && <span className="hidden sm:inline-block w-px h-4 bg-line" aria-hidden="true" />}
          {/* zx_20261218_12 S2「回执效果」卡：`memoryFeedbackEffect` 的只读上屏（被回执 / 被降权 / 被闸 / 最近回执）。
              0 回执 ⇒ `card.empty === true` 走「尚无回执」空态（**不**渲染数字 0 冒充「已统计为 0」）；
              数字与时刻逐项取 main 侧返回值，这里不重算第二份。 */}
          {feedbackEffect && (() => {
            const card = feedbackEffectCardOf(feedbackEffect);
            return (
              <>
                <span className="font-medium text-ink-soft">回执效果</span>
                {card.empty ? (
                  <span className="text-ink-mute" data-feedback-effect-empty="true">{card.emptyLabel}</span>
                ) : (
                  card.items.map((it) => (
                    <span key={it.key} className="text-ink-mute">{it.label} <b className="text-ink">{it.value}</b></span>
                  ))
                )}
                <span className="text-micro text-ink-mute">只读：不自动改权重（模式 {card.mode}）</span>
              </>
            );
          })()}
        </Section>
      )}

      {/* zx_20261130_2 S3（M3）「迁」：三中心迁移全景——**只读候选**；采纳一律走既有写入口（本块不写库、不自动迁移）。
          `available:false` 行原样显示原因（缺表 / 缺用户），不折成「没有可迁移内容」。 */}
      {migrations && (migrations.summary.total === 0 && migrations.candidates.length === 0 ? (
        <div className="mb-4 rounded-control border border-line bg-paper px-3 py-1.5 text-mini text-ink-mute flex items-center gap-2 flex-wrap" data-memory-migration-empty>
          <span className="font-medium text-ink-soft">三中心迁移全景</span>
          <span>候选 0 条（项目→岗位 0 · 岗位→项目 0 · 习惯→偏好 0）——三中心之间目前没有值得搬的内容。</span>
          <button type="button" onClick={() => void loadMigrations()} className="underline">刷新</button>
        </div>
      ) : (
        <Section padded={false} className="p-3 mb-4">
          <div className="flex items-center justify-between mb-2 flex-wrap gap-2">
            <span className="text-xs font-medium text-ink-soft">三中心迁移全景</span>
            <span className="text-micro text-ink-mute">
              候选 {migrations.summary.total} 条（项目→岗位 {migrations.summary.project_to_position} · 岗位→项目 {migrations.summary.position_to_project} · 习惯→偏好 {migrations.summary.habit_to_user}）
              <button type="button" onClick={() => void loadMigrations()} className="ml-2 underline">刷新</button>
            </span>
          </div>
          {migrations.candidates.length === 0 ? (
            <p className="text-mini text-ink-mute">暂无迁移候选——三中心之间目前没有值得搬的内容。</p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-mini tnum">
                <thead>
                  <tr className="text-ink-mute text-left">
                    <th className="py-1 pr-3 font-normal">方向</th>
                    <th className="py-1 pr-3 font-normal">内容</th>
                    <th className="py-1 pr-3 font-normal">证据</th>
                    <th className="py-1 pr-3 font-normal">风险</th>
                    <th className="py-1 font-normal">采纳去向</th>
                  </tr>
                </thead>
                <tbody>
                  {migrations.candidates.map((c) => (
                    <tr key={c.key} className={c.available ? 'text-ink-soft' : 'text-ink-mute'}>
                      <td className="py-1 pr-3 whitespace-nowrap">{MIGRATION_DIRECTION_LABEL[c.direction]}</td>
                      <td className="py-1 pr-3">{c.title}</td>
                      <td className="py-1 pr-3 text-micro font-mono">
                        {c.available ? JSON.stringify(c.evidence) : `不可用：${c.reason ?? '原因未知'}`}
                      </td>
                      <td className="py-1 pr-3 text-micro text-ink-mute">{c.risk}</td>
                      <td className="py-1 text-micro text-ink-mute">
                        {c.direction === 'project_to_position'
                          ? '岗位页「从项目知识沉淀」'
                          : c.direction === 'position_to_project'
                            ? '项目页补进项目知识（人工确认）'
                            : '习惯建议处点「记住」'}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Section>
      ))}

      {/* zx_20261107_1 B4: 注入 ROI——来源合计当面可核；每任务明细归团队版审计视图（锁定则如实说）。只读。 */}
      {roi && (
        <Section padded={false} className="p-3 mb-4">
          <div className="flex items-center justify-between mb-2 flex-wrap gap-2">
            <span className="text-xs font-medium text-ink-soft">注入 ROI（按来源）{projFilter ? ' · 当前项目' : ' · 全部项目'}</span>
            <span className="text-micro text-ink-mute">只读：不自动降权、不删记忆</span>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-mini tnum">
              <thead>
                <tr className="text-ink-mute text-left">
                  <th className="py-1 pr-3 font-normal">来源</th>
                  <th className="py-1 pr-3 font-normal">注入</th>
                  <th className="py-1 pr-3 font-normal">字数</th>
                  <th className="py-1 pr-3 font-normal">约 token</th>
                  <th className="py-1 pr-3 font-normal">完成 / 失败 / 待定</th>
                  <th className="py-1 pr-3 font-normal">成功率</th>
                  <th className="py-1 font-normal">白注入字数</th>
                </tr>
              </thead>
              <tbody>
                {roi.summary.sources.map((s) => (
                  <tr key={s.source} className={s.injections === 0 ? 'text-ink-mute' : 'text-ink-soft'}>
                    <td className="py-1 pr-3">{s.label}</td>
                    <td className="py-1 pr-3">{s.injections}</td>
                    <td className="py-1 pr-3">{s.chars}</td>
                    <td className="py-1 pr-3">{s.estTokens}</td>
                    <td className="py-1 pr-3">{s.completed} / {s.failed} / {s.pending}</td>
                    <td className="py-1 pr-3">{(s.successRate * 100).toFixed(0)}%</td>
                    <td className={`py-1 ${s.wasteChars > 0 ? 'text-bad' : ''}`}>{s.wasteChars}</td>
                  </tr>
                ))}
                <tr className="border-t font-medium text-ink">
                  <td className="py-1 pr-3">{roi.summary.totals.label}</td>
                  <td className="py-1 pr-3">{roi.summary.totals.injections}</td>
                  <td className="py-1 pr-3">{roi.summary.totals.chars}</td>
                  <td className="py-1 pr-3">{roi.summary.totals.estTokens}</td>
                  <td className="py-1 pr-3">{roi.summary.totals.completed} / {roi.summary.totals.failed} / {roi.summary.totals.pending}</td>
                  <td className="py-1 pr-3">{(roi.summary.totals.successRate * 100).toFixed(0)}%</td>
                  <td className={`py-1 ${roi.summary.totals.wasteChars > 0 ? 'text-bad' : ''}`}>{roi.summary.totals.wasteChars}</td>
                </tr>
              </tbody>
            </table>
          </div>
          <div className="mt-3 border-t pt-2">
            <div className="text-mini font-medium text-ink-soft mb-1">每任务明细</div>
            {!roi.detail.unlocked ? (
              <p className="text-mini text-warn">{roi.detail.refusal}</p>
            ) : roi.detail.rows.length === 0 ? (
              <p className="text-mini text-ink-mute">暂无注入明细</p>
            ) : (
              <div className="space-y-1">
                {roi.detail.rows.map((t) => (
                  <div key={t.taskId} className="text-mini text-ink-soft flex items-center gap-2 flex-wrap">
                    <span className="text-ink truncate max-w-[16rem]" title={t.title || t.taskId}>{t.title || t.taskId}</span>
                    <span className="text-ink-mute">{t.status}</span>
                    <span>注入 {t.injections}</span>
                    <span>{t.chars} 字</span>
                    <span className="text-ink-mute">完成 {t.completed} · 失败 {t.failed} · 待定 {t.pending}</span>
                    {t.wasteChars > 0 && <span className="text-bad">白注入 {t.wasteChars} 字</span>}
                    <span className="text-ink-mute">{t.bySource.map((x) => `${x.label}×${x.injections}`).join(' · ')}</span>
                  </div>
                ))}
                {roi.detail.truncated && <p className="text-micro text-ink-mute">仅显示最近 {roi.detail.rows.length} 个任务（还有更多）</p>}
              </div>
            )}
          </div>
        </Section>
      )}

      {/* C1 (2026-09-03_2): 冲突记忆批量处理（选最高重要性保留，其余标 superseded + 降权） */}
      {health && health.conflictCount > 1 && (
        <div className="bg-bad-soft border border-bad/30 rounded-control px-3 py-2 mb-4 flex items-center justify-between gap-3">
          <p className="text-xs text-bad">检测到 {health.conflictCount} 条冲突记忆。可一键扬弃其中的低权旧记忆（自动保留最高重要性一条，其余降权并标 superseded，不再注入）。</p>
          <button type="button" onClick={resolveConflicts} disabled={resolving} className="text-xs px-3 py-1 bg-bad text-paper rounded hover:bg-bad shrink-0 disabled:opacity-60">{resolving ? '扬弃中…' : '一键扬弃其余'}</button>
        </div>
      )}
      {resolveMsg && <div className="text-xs text-ink-mute mb-4">{resolveMsg}</div>}

      {/* Phase C (2026-08-28 zx_1): 技能草案待审批（复用已有 skills:listDrafts/approve/reject IPC，前端接线） */}
      {drafts.length > 0 && (
        <Section padded={false} className="p-4 mb-4">
          <h3 className="font-medium mb-2 text-sm flex items-center gap-1"><Brain className="w-4 h-4 text-accent"/>技能草案待审批 ({drafts.length})</h3>
          <div className="space-y-2">
            {drafts.map(d => (
              <div key={d.id} className="flex items-start justify-between gap-2 border-b last:border-0 py-2">
                <div className="flex-1 min-w-0">
                  <p className="text-sm font-medium text-ink-soft">{d.name}</p>
                  <p className="text-xs text-ink-mute truncate" title={d.description}>{d.description}</p>
                  {d.steps.length>0 && <p className="text-micro text-ink-mute mt-0.5">{d.steps.length} 步</p>}
                </div>
                <div className="flex gap-1 shrink-0">
                  <button onClick={()=>handleApproveDraft(d.id)} className="text-micro px-2 py-0.5 bg-ok-soft rounded hover:bg-ok-soft text-ok">批准</button>
                  <button onClick={()=>handleRejectDraft(d.id)} className="text-micro px-2 py-0.5 bg-paper rounded hover:bg-line text-ink-soft">拒绝</button>
                </div>
              </div>
            ))}
          </div>
        </Section>
      )}

      {/* 筛选：搜索（服务端）+ 项目 + 来源 + 时间 + 类型 */}
      <div className="flex gap-2 mb-2 flex-wrap items-center">
        <div className="relative w-[14rem]">
          <Search className="w-3.5 h-3.5 absolute left-2 top-1/2 -translate-y-1/2 text-ink-mute" />
          <input value={search} onChange={e=>setSearch(e.target.value)} className="w-full pl-7 pr-2 py-1.5 border rounded-control text-xs focus:outline-none focus:ring-2 focus:ring-accent" placeholder="搜索记忆内容（全库）..." />
        </div>
        <select value={projFilter} onChange={e => setProjFilter(e.target.value)} className="px-2 py-1.5 border rounded-control text-xs bg-surface">
          <option value="">全部项目</option>
          {projList.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
        </select>
        <select value={sourceFilter} onChange={e => setSourceFilter(e.target.value)} className="px-2 py-1.5 border rounded-control text-xs bg-surface">
          <option value="">全部来源</option>
          {sourceFilter && !MEM_SOURCE_LABEL[sourceFilter] && <option value={sourceFilter}>{sourceFilter}</option>}
          {SOURCE_OPTIONS.map(([k, label]) => <option key={k} value={k}>{label}</option>)}
        </select>
        <label className="text-mini text-ink-mute flex items-center gap-1">创建自
          <input type="date" value={timeFrom} onChange={e=>setTimeFrom(e.target.value)} className="px-1.5 py-1 border rounded-control text-xs" />
        </label>
        <label className="text-mini text-ink-mute flex items-center gap-1">至
          <input type="date" value={timeTo} onChange={e=>setTimeTo(e.target.value)} className="px-1.5 py-1 border rounded-control text-xs" />
        </label>
        {hasFilters && <button onClick={() => { setProjFilter(''); setSourceFilter(''); setTimeFrom(''); setTimeTo(''); setSearch(''); }} className="text-mini text-accent hover:underline">清除筛选</button>}
        <span className="tnum text-mini text-ink-mute ml-auto">共 {total} 条{debouncedSearch ? `（搜索：全库）` : ''}</span>
      </div>
      {debouncedSearch && keywordMode === 'like' && (
        <p className="text-micro text-warn mb-2">全文索引不可用，已按「内容包含」匹配（LIKE）——结果可能少于全文检索。</p>
      )}

      <div className="flex gap-2 mb-4 flex-wrap items-center">
        <button onClick={() => setTypeFilter('')} className={`px-3 py-1 rounded-control text-xs font-medium ${typeFilter === '' ? 'bg-accent text-paper' : 'bg-paper text-ink-soft hover:bg-line'}`}>全部{typeFilter === '' ? ` (${total})` : ''}</button>
        {counts.map(c => (
          <button key={c.memory_type} onClick={() => setTypeFilter(c.memory_type)} className={`px-3 py-1 rounded-control text-xs font-medium ${typeFilter === c.memory_type ? 'bg-accent text-paper' : 'bg-paper text-ink-soft hover:bg-line'}`}>
            {typeLabel(c.memory_type)} ({c.cnt})
          </button>
        ))}
      </div>

      {/* zx_20261115_1 M7「真」：**读失败不得伪装成"暂无记忆"**。
          此前 `q.error` 全页从未使用、四个辅助加载是空 `catch {}` ⇒ 库读失败时用户看到的是"没有数据"，
          进而以为自己的记忆丢了。现在：列表读失败如实说失败并可重试；辅助块各自点名哪一块没读到。 */}
      {Object.keys(auxFailures).length > 0 && (
        <div className="mb-3 rounded-control border border-warn/30 bg-warn-soft px-3 py-2 text-sub text-warn">
          部分数据没读到：{Object.entries(auxFailures).map(([k, v]) => `${k}（${v}）`).join('；')}。
          <button onClick={() => { void loadProjects(); void loadHealth(); void loadDrafts(); void loadInjectionStats(); void loadInjectionRoi(); void loadFeedbackEffect(); }} className="ml-2 underline">重试</button>
        </div>
      )}
      {q.error ? (
        <ErrorState title="记忆列表读取失败" reason={String(q.error)} onRetry={() => void q.reload()} />
      ) : items.length===0?<EmptyState
        title={hasFilters ? '没有匹配的记忆' : '暂无记忆'}
        description={hasFilters ? '当前筛选条件下没有结果——试试清空筛选。' : '任务收口时沉淀的经验会出现在这里，也可手动新增。'}
        action={hasFilters
          ? <Button variant="secondary" size="sm" onClick={() => { setProjFilter(''); setSourceFilter(''); setTimeFrom(''); setTimeTo(''); setSearch(''); }}>清除筛选</Button>
          : <Button variant="primary" size="sm" onClick={() => setAddOpen(true)}>新增记忆</Button>}
      />:<div className="space-y-2">{items.map(m=>{const tomb=isTombstone(m);const s=signals(m);return (
        <div key={m.id} className={`rounded-control border p-4 ${tomb?'bg-paper border-line':'bg-surface'}`}>
          <div className="flex items-start justify-between mb-1">
            <div className="tnum flex items-center gap-2 flex-wrap">
              <Brain className={`w-4 h-4 ${tomb?'text-ink-mute':'text-accent'}`}/>
              <span className={`text-micro px-1.5 py-0.5 rounded ${typeColors[m.memory_type||''] || 'bg-paper'}`}>{typeLabel(m.memory_type||'')}</span>
              {m.project_name ? <span className="text-xs text-ink-mute">{m.project_name}</span> : (!tomb && m.cross_project ? <span className="text-micro px-1.5 py-0.5 rounded bg-accent-soft text-accent">跨项目经验</span> : null)}
              {!tomb&&<span className="text-xs text-ink-mute" title={m.source}>{m.source_label || '未知来源'}</span>}
              {/* 墓碑只在审计面出现：只留 时刻/缘由/指纹，不再显示来源、评分与各类信号（正文已清空，它们无所依附）。 */}
              {!tomb&&<>{s.conflict&&<span className="text-micro px-1.5 py-0.5 rounded bg-bad-soft text-bad font-medium">冲突</span>}{s.deep&&<span className="text-micro px-1.5 py-0.5 rounded bg-accent-soft text-accent">深加工</span>}{s.verified&&<span className="text-micro px-1.5 py-0.5 rounded bg-ok-soft text-ok">已验证</span>}{s.volatile&&<span className="text-micro px-1.5 py-0.5 rounded bg-warn-soft text-warn">易变</span>}{s.sublated&&<span className="text-micro px-1.5 py-0.5 rounded bg-ok-soft text-ok">已扬弃</span>}{m.is_exemplar?<span className="text-micro px-1.5 py-0.5 rounded bg-warn-soft text-warn">★样例</span>:null}<span className={`text-micro ${valenceColor(m.valence)}`}>{valenceLabel(m.valence)}</span>{m.decay?<StrengthCell decay={m.decay}/>:null}<div className="flex items-center gap-1"><Star className={`w-3 h-3 ${(m.importance||0)>MEM_IMPORTANCE_DEFAULT?'text-warn fill-warn':'text-ink-mute'}`}/><span className="text-xs text-ink-mute">{m.importance?.toFixed(1)}</span></div>{(m.injected_count||0)>0&&<span className="text-micro text-ink-mute">注入{m.injected_count}次</span>}{(m.use_count||0)>0&&<span className="text-micro text-ink-mute">引用{m.use_count}次</span>}{((m.success_count||0)+(m.failure_count||0))>0&&<span className="text-micro text-ink-mute">实践{m.success_count||0}成/{m.failure_count||0}败</span>}</>}
            </div>
            <div className="flex gap-1 shrink-0">
              <button aria-label="详情（来源 / 注入历史 / 改账）" onClick={()=>void openDetail(m.id)} title="详情（来源 / 注入历史 / 改账）" className="p-1 hover:bg-accent-soft rounded"><FileText className="w-3.5 h-3.5 text-accent"/></button>
              {!tomb&&<><button aria-label="标记为通用智慧样例" onClick={()=>handleMarkExemplar(m.id)} title="标记为通用智慧样例" className="p-1 hover:bg-warn-soft rounded"><Star className="w-3.5 h-3.5 text-warn"/></button><button aria-label="降权（降低可信度）" onClick={()=>handleDownweight(m.id)} title="降权（降低可信度）" className="p-1 hover:bg-warn-soft rounded"><ThumbsDown className="w-3.5 h-3.5 text-warn"/></button><button aria-label="遗忘（落墓碑，可审计）" onClick={()=>handleDelete(m.id)} title="遗忘（落墓碑，可审计）" className="p-1 hover:bg-bad-soft rounded"><Trash2 className="w-3.5 h-3.5 text-bad"/></button></>}
            </div>
          </div>
          {tomb
            ? <div className="text-xs text-ink-soft flex items-center gap-2 flex-wrap"><span className="font-medium">正文已清除</span><span className="px-1.5 py-0.5 rounded bg-line text-ink-soft">{m.deleted_reason||'（缘由未记）'}</span><span className="text-micro text-ink-mute">删除于 {formatDbTime(m.deleted_at||m.created_at)}</span></div>
            : <p className="text-sm text-ink-soft">{m.content?.slice(0,300)}{(m.content?.length||0)>300?'...':''}</p>}
          <div className="tnum flex items-center gap-3 mt-1 flex-wrap">
            {!tomb&&<p className="text-xs text-ink-mute">{formatDbTime(m.created_at)}</p>}
            {!tomb&&m.last_used_at&&<span className="text-micro text-ink-mute">最近访问:{formatDbTime(m.last_used_at)}</span>}
            {!tomb&&m.similar_to&&(()=>{try{const sim=JSON.parse(m.similar_to)as string[];return sim.length>0?<span className="text-micro text-accent">关联{sim.length}条相似记忆</span>:null;}catch{return null;}})()}
          </div>
        </div>);})}</div>}
      {/* 分页（总数取服务端筛选后的 total，与列表同一套 WHERE） */}
      {total > PAGE_SIZE && (
        <div className="flex items-center justify-center gap-3 mt-4 text-sm">
          <button onClick={() => setPage(Math.max(0, page - 1))} disabled={page === 0} className="px-3 py-1 border rounded hover:bg-paper disabled:opacity-40">上一页</button>
          <span className="tnum text-ink-mute">第 {page + 1} / {Math.ceil(total / PAGE_SIZE)} 页（共 {total} 条）</span>
          <button onClick={() => setPage(Math.min(Math.ceil(total / PAGE_SIZE) - 1, page + 1))} disabled={page >= Math.ceil(total / PAGE_SIZE) - 1} className="px-3 py-1 border rounded hover:bg-paper disabled:opacity-40">下一页</button>
        </div>
      )}

      {/* zx_20261108_1 B4: 容量与索引健康——放**次级区域**（默认折叠，不挤首屏；展开才取数）。 */}
      <details
        className="mt-6 bg-surface rounded-control border p-3"
        onToggle={(e) => {
          const open = (e.currentTarget as HTMLDetailsElement).open;
          if (open && !capacity) void loadCapacity();
        }}
      >
        <summary className="text-xs font-medium text-ink-soft cursor-pointer select-none">容量与索引健康（按类型 / 来源 / 项目 · FTS · 重复候选）</summary>
        {!capacity ? (
          <p className="text-mini text-ink-mute mt-2">展开后读取…</p>
        ) : (
          <div className="tnum mt-3 space-y-3 text-mini text-ink-soft">
            <div className="flex items-center gap-3 sm:gap-4 flex-wrap">
              <span>总记忆 <b className="text-ink">{capacity.total}</b></span>
              <span>活记忆 <b className="text-ink">{capacity.live}</b></span>
              <span>正文 <b className="text-ink">{capacity.chars}</b> 字</span>
              <span className={capacity.fts.available ? 'text-ink-soft' : 'text-bad'}>
                FTS：{capacity.fts.available ? `索引 ${capacity.fts.indexed} 条 · 未索引 ${capacity.fts.missing} · 孤行 ${capacity.fts.orphaned}` : `不可用${capacity.fts.error ? `（${capacity.fts.error}）` : ''}`}
              </span>
            </div>
            <div>
              <p className="text-ink-mute mb-1">按类型</p>
              <div className="flex flex-wrap gap-x-4 gap-y-1">
                {capacity.byType.map(t => <span key={t.type}>{t.label} <b className="text-ink">{t.count}</b>（活 {t.live}）</span>)}
              </div>
            </div>
            <div>
              <p className="text-ink-mute mb-1">按来源（活记忆）</p>
              <div className="flex flex-wrap gap-x-4 gap-y-1">
                {capacity.bySource.map(s => <span key={s.source}>{s.label} <b className="text-ink">{s.count}</b></span>)}
              </div>
            </div>
            <div>
              <p className="text-ink-mute mb-1">按项目（活记忆）</p>
              <div className="flex flex-wrap gap-x-4 gap-y-1">
                {capacity.byProject.map(p => <span key={p.projectId ?? '__cross__'}>{p.projectName || (p.projectId ? p.projectId : '跨项目/无项目')} <b className="text-ink">{p.count}</b></span>)}
              </div>
            </div>
            <div>
              <p className="text-ink-mute mb-1">可合并候选（正文完全相同，只读建议）</p>
              {capacity.mergeCandidates.length === 0 ? <p className="text-ink-mute">无</p> : (
                <div className="space-y-1">
                  {capacity.mergeCandidates.map((c, i) => (
                    <div key={i} className="flex items-center gap-2">
                      <span className="text-ink">×{c.count}</span>
                      <span className="truncate max-w-[36rem]" title={c.preview}>{c.preview}</span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        )}
      </details>

      {/* ===== 详情抽屉 ===== */}
      {detailId && (
        <div className="fixed inset-0 z-40 flex justify-end bg-black/20" onClick={() => setDetailId(null)}>
          <div className="w-[34rem] max-w-full h-full bg-surface shadow-xl overflow-y-auto p-4" onClick={(e) => e.stopPropagation()}>
            <div className="flex items-center justify-between mb-3">
              <h3 className="text-sm font-bold text-ink">记忆详情</h3>
              <button aria-label="关闭" onClick={() => setDetailId(null)} className="p-1 hover:bg-paper rounded"><X className="w-4 h-4"/></button>
            </div>
            {detailError && <p className="text-xs text-bad mb-2">{detailError}</p>}
            {!detail ? (
              <p className="text-xs text-ink-mute">读取中…</p>
            ) : (
              <div className="space-y-4 text-xs text-ink-soft">
                <div className="flex flex-wrap gap-2 items-center">
                  <span className={`text-micro px-1.5 py-0.5 rounded ${typeColors[detail.memory.memory_type] || 'bg-paper'}`}>{detail.memory.type_label}</span>
                  <span className="text-ink-mute">来源：<b className="text-ink">{detail.memory.source_label}</b></span>
                  <span className="text-ink-mute">项目：{detail.memory.project_id ? (detail.memory.project_name || detail.memory.project_id) : '跨项目经验（无项目归属）'}</span>
                </div>
                <div className="text-mini text-ink-mute flex flex-wrap gap-x-4 gap-y-1">
                  <span>创建 {formatDbTime(detail.memory.created_at)}</span>
                  <span>更新 {detail.memory.updated_at ? formatDbTime(detail.memory.updated_at) : '（未更新）'}</span>
                  <span>注入 {detail.roi.injected} 次 · 约 {detail.roi.chars} 字</span>
                  <span>结局：完成 {detail.roi.completed} · 失败 {detail.roi.failed} · 待定 {detail.roi.pending}</span>
                  <span>引用 {detail.memory.use_count} 次 · 实践 {detail.memory.success_count} 成 / {detail.memory.failure_count} 败</span>
                </div>

                {/* zx_20261130_2 S1：强度 / 有效半衰期 / 最近使用 / 衰减态——四行读数全来自 main 侧 `decayView`。 */}
                {detail.memory.decay ? (
                  <div className="tnum flex flex-wrap gap-x-4 gap-y-1 text-mini">
                    <span className="text-ink-mute">强度 <b className="text-ink">{detail.memory.decay.strength.toFixed(2)}</b></span>
                    <span className="text-ink-mute">有效半衰期 <b className="text-ink">{detail.memory.decay.halfLifeDays.toFixed(1)}</b> 天</span>
                    <span className="text-ink-mute">最近使用 <b className="text-ink">{detail.memory.decay.lastUsedAt ? formatDbTime(detail.memory.decay.lastUsedAt) : '（未记）'}</b></span>
                    <span className="text-ink-mute">衰减态 <Pill tone={DECAY_TONE[detail.memory.decay.state]}>{DECAY_STATE_LABEL[detail.memory.decay.state]}</Pill></span>
                  </div>
                ) : (
                  <p className="text-mini text-ink-mute">强度未知（衰减视图读取失败，不显示为 0）</p>
                )}

                {/* zx_20261130_2 S2（M3）「谁把我改了」：重构痕迹——仅 ≥1 次重构时显示，0 次不占版面。
                    数据全来自 main 侧 `memoryDetail`（`reconsolidatedCount` / `reconsolidatedFrom`），渲染层不重算。 */}
                {detail.reconsolidatedCount >= 1 && (
                  <div>
                    <p className="text-ink-mute mb-1">重构痕迹</p>
                    <p className="text-mini text-ink">经 {detail.reconsolidatedCount} 次重构
                      {detail.reconsolidatedFrom.length > 0 && (
                        <> · 最近由 <span className="font-medium">#{detail.reconsolidatedFrom[detail.reconsolidatedFrom.length - 1]!.id}</span>
                          {detail.reconsolidatedFrom[detail.reconsolidatedFrom.length - 1]!.contentPreview
                            ? <>（{detail.reconsolidatedFrom[detail.reconsolidatedFrom.length - 1]!.contentPreview}…）</>
                            : <span className="text-ink-mute">（源记忆已进墓碑）</span>} 改写</>
                      )}
                    </p>
                    {detail.reconsolidatedFrom.length > 0 && (
                      <ul className="mt-1 space-y-0.5">
                        {detail.reconsolidatedFrom.map((src) => (
                          <li key={src.id} className="text-micro text-ink-mute tnum">
                            #{src.id}
                            {src.tombstoned
                              ? <span className="text-warn"> · 源记忆已进墓碑</span>
                              : <> · {src.contentPreview}{src.at ? ` · ${formatDbTime(src.at)}` : ''}</>}
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>
                )}

                <div>
                  <p className="text-ink-mute mb-1">正文</p>
                  {detail.memory.memory_type === MEM_TYPE_DELETED
                    ? <p className="text-ink-soft">正文已清除（墓碑）——缘由：{detail.memory.deleted_reason || '（未记）'}；删除于 {detail.memory.deleted_at ? formatDbTime(detail.memory.deleted_at) : '（未记）'}</p>
                    : <p className="whitespace-pre-wrap bg-paper rounded-control p-2 text-ink">{detail.memory.content}</p>}
                </div>

                {detail.evidence && (
                  <div>
                    <p className="text-ink-mute mb-1">证据</p>
                    <pre className="bg-paper rounded-control p-2 text-micro overflow-x-auto whitespace-pre-wrap text-ink-soft">{JSON.stringify(detail.evidence, null, 2)}</pre>
                  </div>
                )}

                <div>
                  <p className="text-ink-mute mb-1">注入历史（最近 {detail.injections.length} 条）</p>
                  {detail.injections.length === 0 ? <p className="text-ink-mute">尚无注入记录</p> : (
                    <div className="space-y-1">
                      {detail.injections.map((r) => (
                        <div key={r.id} className="flex items-center gap-2 flex-wrap text-micro text-ink-soft">
                          <span className="text-ink truncate max-w-[14rem]" title={r.task_title || r.task_id}>{r.task_title || r.task_id}</span>
                          <span>{r.source_label}</span>
                          <span>{r.chars} 字 / 约 {r.est_tokens} token</span>
                          <span className={r.outcome === 'failed' ? 'text-bad' : r.outcome === 'completed' ? 'text-ok' : 'text-ink-mute'}>{r.outcome || '待定'}</span>
                          <span className="text-ink-mute">{formatDbTime(r.updated_at || r.created_at)}</span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                <div>
                  <p className="text-ink-mute mb-1">改账历史（人工新增/修订/遗忘）</p>
                  {detail.history.length === 0 ? <p className="text-ink-mute">无人工改账记录</p> : (
                    <div className="space-y-1">
                      {detail.history.map((h) => (
                        <div key={h.id} className="text-micro text-ink-soft flex items-center gap-2 flex-wrap">
                          <span className="text-ink">{h.action}</span>
                          <span>{h.actor_kind}{h.actor_ref ? `（${h.actor_ref}）` : ''}</span>
                          <span className="text-ink-mute">{formatDbTime(h.created_at)}</span>
                          <span className="text-ink-mute truncate max-w-[18rem]" title={JSON.stringify(h.detail)}>{JSON.stringify(h.detail)}</span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                {detail.memory.memory_type !== MEM_TYPE_DELETED && (
                  <div className="border-t pt-3">
                    <p className="text-ink-mute mb-1 flex items-center gap-1"><Pencil className="w-3 h-3"/>修订</p>
                    <textarea value={editContent} onChange={(e)=>setEditContent(e.target.value)} rows={5} className="w-full border rounded-control p-2 text-xs focus:outline-none focus:ring-2 focus:ring-accent" />
                    <p className="text-micro text-ink-mute mt-1">改正文即视为「{MEM_SOURCE_LABEL.user_correction}」（来源将记为 {MEM_SOURCE_LABEL.user_correction}）；只改类型/重要度不动来源。</p>
                    <div className="flex items-center gap-2 mt-2 flex-wrap">
                      <select value={editType} onChange={(e)=>setEditType(e.target.value)} className="px-2 py-1 border rounded-control text-xs bg-surface">
                        {TYPE_OPTIONS.map(([k, label]) => <option key={k} value={k}>{label}</option>)}
                      </select>
                      <label className="text-mini text-ink-mute flex items-center gap-1">重要度
                        <input type="number" step="0.1" min="0" max="1" value={editImportance} onChange={(e)=>setEditImportance(e.target.value)} className="w-20 px-2 py-1 border rounded-control text-xs" />
                      </label>
                      <button onClick={() => void handleRevise()} disabled={saving} className="px-3 py-1 bg-accent text-paper rounded-control text-xs hover:bg-accent/90 disabled:opacity-50">保存修订</button>
                      <button onClick={() => void handleDelete(detail.memory.id)} className="px-3 py-1 bg-bad-soft text-bad rounded-control text-xs hover:bg-bad-soft">遗忘此记忆</button>
                    </div>
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      )}

      {/* ===== 新增记忆 ===== */}
      {addOpen && (
        <div className="fixed inset-0 z-40 flex items-center justify-center bg-black/20" onClick={() => setAddOpen(false)}>
          <div className="w-[30rem] max-w-[92vw] bg-surface shadow-xl rounded-card p-4" onClick={(e) => e.stopPropagation()}>
            <div className="flex items-center justify-between mb-3">
              <h3 className="text-sm font-bold text-ink">新增记忆</h3>
              <button aria-label="关闭" onClick={() => setAddOpen(false)} className="p-1 hover:bg-paper rounded"><X className="w-4 h-4"/></button>
            </div>
            <div className="space-y-2">
              <textarea value={addContent} onChange={(e)=>setAddContent(e.target.value)} rows={5} placeholder="要记住的内容…" className="w-full border rounded-control p-2 text-xs focus:outline-none focus:ring-2 focus:ring-accent" />
              <div className="flex items-center gap-2 flex-wrap">
                <select value={addProject} onChange={(e)=>setAddProject(e.target.value)} className="px-2 py-1 border rounded-control text-xs bg-surface">
                  <option value="">跨项目（无项目归属）</option>
                  {projList.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
                </select>
                <select value={addType} onChange={(e)=>setAddType(e.target.value)} className="px-2 py-1 border rounded-control text-xs bg-surface">
                  {TYPE_OPTIONS.map(([k, label]) => <option key={k} value={k}>{label}</option>)}
                </select>
                <label className="text-mini text-ink-mute flex items-center gap-1">重要度
                  <input type="number" step="0.1" min="0" max="1" value={addImportance} onChange={(e)=>setAddImportance(e.target.value)} className="w-20 px-2 py-1 border rounded-control text-xs" />
                </label>
              </div>
              <p className="text-micro text-ink-mute">来源将记为「手动新增」，并写一条审计（谁在何时新增）。</p>
              {notice?.kind === 'err' && <p className="text-mini text-bad">{notice.text}</p>}
              <div className="flex justify-end gap-2 pt-1">
                <button onClick={() => setAddOpen(false)} className="px-3 py-1.5 border rounded-control text-xs hover:bg-paper">取消</button>
                <button onClick={() => void handleAdd()} disabled={saving} className="px-3 py-1.5 bg-accent text-paper rounded-control text-xs hover:bg-accent/90 disabled:opacity-50">保存</button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>);
}
