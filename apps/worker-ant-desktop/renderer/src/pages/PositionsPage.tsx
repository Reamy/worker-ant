import { useEffect, useState } from 'react';
// zx_20261128_3 P2（UI-3）：卡片/分段统一走共用原语。
import { Section } from '../components/ui/Card';
import { useNavigate } from 'react-router-dom';
import { Briefcase, Check, Clock, Download, Plus, RefreshCw, Save, Send, Trash2, Upload, X } from 'lucide-react';
import {
  invoke,
  positions as positionsIpc,
  positionRoutines as routinesIpc,
  tasks as tasksIpc,
  type PositionDetail,
  type PositionListRow,
  type PositionProfile,
  type PositionCoverageView,
  type PositionWriteBody,
  type RoutineBoard,
  type RoutineListRow,
  type RoutineSuggestion,
  type PositionSkill,
} from '../lib/ipc';
// zx_20261120_3 M4/M6：技能状态词表（纯模块，不进主进程链）。
import { POSITION_SKILL_STATUS_LABEL } from '../../../src/main/core/position-skill-meta.js';
// zx_20261113_1 B4「晋」: 晋升目标与来源词表取 main 侧同一份（不在页面手抄第二套中文名）。
import {
  POSITION_CATEGORY_LABEL,
  POSITION_LESSON_SOURCE_LABEL,
  POSITION_PROMOTE_TARGET_LABEL,
  type PositionLessonPromoteTarget,
} from '../../../src/main/core/positions.js';
import { confirmDialog, promptDialog } from '../lib/dialog';
import { routineSkipLabel, routineStatusLabel } from '../lib/routine-view';
// zx_20261218_12 S4「岗·零」：技能草案资格解释与一键生成回执（纯模块；文案与两侧判据同源，页面不手抄第二份）。
import {
  skillDraftabilityViewOf,
  skillDraftReceiptOf,
  type SkillDraftabilityReportLike,
  type SkillDraftEnsureResultLike,
} from '../lib/position-skill-draft-view';
// zx_20261121_3 M5：页头 / 按钮 / 三态统一走共用原语（一处形状），逻辑与文案保持原样。
import { PageHeader, Button, EmptyState, ErrorState, Skeleton } from '../components/ui';

interface FormState {
  name: string;
  category: string;
  description: string;
  rules: string;
  skills: string;
  knowledge: string;
  /** zx_20261115_1 M1：工具白名单（每行一个工具名；空＝沿用任务形态默认面）。 */
  tools: string;
  /** MCP 白名单（每行一个名称；空＝项目全部可用）。 */
  mcp: string;
  /** 沙箱档：空＝继承项目；只能调严。 */
  sandboxScope: '' | 'strict' | 'workspace' | 'off';
  /** 参与跨机派单。 */
  participate: boolean;
  enabled: boolean;
}

const EMPTY_FORM: FormState = {
  name: '',
  category: 'custom',
  description: '',
  rules: '',
  skills: '',
  knowledge: '',
  tools: '',
  mcp: '',
  sandboxScope: '',
  participate: true,
  enabled: true,
};

function splitLines(raw: string): string[] {
  return raw.split('\n').map((s) => s.trim()).filter(Boolean);
}

function toBody(f: FormState): PositionWriteBody {
  return {
    name: f.name.trim(),
    category: f.category.trim(),
    description: f.description.trim(),
    rules: splitLines(f.rules),
    skills: splitLines(f.skills),
    knowledge: splitLines(f.knowledge),
    tools: splitLines(f.tools),
    mcp: splitLines(f.mcp),
    sandboxScope: f.sandboxScope,
    participate: f.participate,
    enabled: f.enabled,
  };
}

function formOf(d: PositionDetail): FormState {
  const p = d.position;
  return {
    name: p.name,
    category: p.category,
    description: p.description,
    rules: p.rules.join('\n'),
    skills: p.skills.join('\n'),
    knowledge: p.knowledge.join('\n'),
    tools: p.tools.join('\n'),
    mcp: p.mcp.join('\n'),
    sandboxScope: p.sandboxScope,
    participate: p.participate,
    enabled: p.enabled,
  };
}

const inputCls = 'w-full px-3 py-2 border rounded-control text-sm focus:outline-none focus:ring-2 focus:ring-accent';


/** zx_20261124_2「一眼·见」：经验时效与建议的展示词（唯一一处；词表第二落点）。 */
const LESSON_FRESHNESS_LABEL: Record<string, string> = {
  fresh: '新鲜', aging: '渐旧', stale: '久未用', unverified: '未验证',
};
const LESSON_FRESHNESS_CLASS: Record<string, string> = {
  fresh: 'bg-ok-soft text-ok',
  aging: 'bg-accent-soft text-accent',
  stale: 'bg-warn-soft text-warn',
  unverified: 'bg-paper text-ink-soft',
};

export default function PositionsPage() {
  const navigate = useNavigate();
  const [rows, setRows] = useState<PositionListRow[]>([]);
  const [selectedId, setSelectedId] = useState('');
  const [detail, setDetail] = useState<PositionDetail | null>(null);
  // zx_20261113_1 B5「像」: 岗位画像（只读派生；读不到如实说，不挡详情）。
  const [profile, setProfile] = useState<PositionProfile | null>(null);
  const [profileError, setProfileError] = useState('');
  const [form, setForm] = useState<FormState>(EMPTY_FORM);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [showCreate, setShowCreate] = useState(false);
  const [createForm, setCreateForm] = useState<FormState>(EMPTY_FORM);
  // zx_20261112_1 B2「任」: 派活——岗位固定（不可改），项目只在**该岗位已启用的未归档项目**里选。
  // zx_20261113_2 M17：经验编辑（缩短后再晋升）。
  const [editingLesson, setEditingLesson] = useState<{ id: string; content: string } | null>(null);
  const [showDispatch, setShowDispatch] = useState(false);
  const [dispatchForm, setDispatchForm] = useState({ projectId: '', title: '', description: '', acceptance: '' });
  const [dispatching, setDispatching] = useState(false);
  // zx_20261120_1 M3：例行（到点该做的那件事）+ 建议（只读）+ 绩效看板。
  const [routines, setRoutines] = useState<RoutineListRow[]>([]);
  const [routineSuggestions, setRoutineSuggestions] = useState<RoutineSuggestion[]>([]);
  const [routineBoardData, setRoutineBoardData] = useState<RoutineBoard | null>(null);
  const [routineError, setRoutineError] = useState('');
  const [showRoutine, setShowRoutine] = useState(false);
  const [routineForm, setRoutineForm] = useState({ projectId: '', name: '', cron: '0 9 * * 1', title: '', description: '', acceptance: '' });
  const [routineSaving, setRoutineSaving] = useState(false);
  // 例行完成是否也推 IM（缺省不推，只失败推；开关有读写口，承「承诺开关须有 GUI 口」）。
  const [routineNotify, setRoutineNotify] = useState(false);
  // zx_20261120_3 M6「积·账」：能力页签——可调用技能 + 经验生命周期。
  const [detailTab, setDetailTab] = useState<'overview' | 'skills'>('overview');
  // zx_20261202_5 S5：岗位能力卡 v2（只读视图；缺字段如实列 undeclared，不猜默认值）。
  const [cardView, setCardView] = useState<{ card: Record<string, unknown>; validation: { ok: boolean; missing: string[]; errors: string[]; unverifiable: string[] } } | null>(null);
  const [cardBusy, setCardBusy] = useState(false);
  const [cardError, setCardError] = useState('');
  // zx_20261202_5 S5：能力卡最小写口（duties / approval_chain）；其余字段只读。
  const [cardDuties, setCardDuties] = useState('');
  const [cardChain, setCardChain] = useState('[]');
  const [cardSaving, setCardSaving] = useState(false);
  const [cardMsg, setCardMsg] = useState('');
  const [skills, setSkills] = useState<PositionSkill[]>([]);
  // zx_20261210_1 S2：技能执行侧反馈统计（与技能账同管道；只读展示，不编命中率/收益）。
  const [skillFeedbackStats, setSkillFeedbackStats] = useState<Array<{ name: string; scope: string; feedbackCount: number; lastFeedbackAt: string }>>([]);
  const [skillError, setSkillError] = useState('');
  const [skillSaving, setSkillSaving] = useState(false);
  const [skillForm, setSkillForm] = useState({ name: '', description: '', steps: '' });
  // zx_20261126_2 B1「升」：沉淀队列的批量晋升（勾选 + 目标段；逐条结果如实回显）。
  const [promoTarget, setPromoTarget] = useState<PositionLessonPromoteTarget>('rules');
  const [promoSelected, setPromoSelected] = useState<string[]>([]);
  const [promoBusy, setPromoBusy] = useState(false);
  const [promoFailed, setPromoFailed] = useState<Array<{ id: string; message: string }>>([]);
  // zx_20261129_4 乙：岗位覆盖（只读；读不到如实说「未采集」，不写 0）。
  const [coverage, setCoverage] = useState<PositionCoverageView | null>(null);
  const [coverageError, setCoverageError] = useState('');
  // zx_20261218_12 S4「岗·零」：技能草案资格分诊（只读 `positions:skillDraftability`）+ 一键生成回执。
  //   `skillDraftability === null` 且无错 = 读取中（不编 0）；`readable:false` = 旧库缺表（同样不编 0）。
  const [skillDraftability, setSkillDraftability] = useState<SkillDraftabilityReportLike | null>(null);
  const [skillDraftError, setSkillDraftError] = useState('');
  const [skillDraftBusy, setSkillDraftBusy] = useState(false);
  const [skillDraftReceipt, setSkillDraftReceipt] = useState('');

  /** zx_20261218_12 S4「岗·零」：读技能草案资格分诊（只读；读失败把 message 原样上屏，不静默吞）。 */
  async function loadSkillDraftability(): Promise<void> {
    try {
      const r = await invoke<SkillDraftabilityReportLike>('positions:skillDraftability');
      setSkillDraftability(r);
      setSkillDraftError('');
    } catch (e) {
      setSkillDraftability(null);
      setSkillDraftError((e as Error)?.message || String(e));
    }
  }

  /**
   * zx_20261218_12 S4「岗·零」：一键把「已采纳 ∧ 可复用 ∧ 已晋升为技能」的经验补成技能草案
   * （幂等；只写 draft，永不自动批准）。成功后刷新**既有**草案列表并把 created 条数上屏；
   * 失败把 message 原样上屏（不静默吞）。
   */
  async function ensureSkillDrafts(): Promise<void> {
    if (skillDraftBusy) return;
    setSkillDraftBusy(true);
    setSkillDraftError('');
    setSkillDraftReceipt('');
    try {
      const r = await invoke<SkillDraftEnsureResultLike>('positions:ensureSkillDrafts');
      setSkillDraftReceipt(skillDraftReceiptOf(r));
      await loadSkillDraftability();
      if (detail) {
        await loadDetail(detail.position.id);
        await loadList(detail.position.id);
      } else {
        await loadList();
      }
    } catch (e) {
      setSkillDraftError((e as Error)?.message || String(e));
    } finally {
      setSkillDraftBusy(false);
    }
  }

  async function loadCoverage(): Promise<void> {
    try {
      setCoverage(await positionsIpc.coverage());
      setCoverageError('');
    } catch (e) {
      setCoverageError((e as Error)?.message || String(e));
    }
    // zx_20261218_12 S4「岗·零」：资格解释与覆盖同刷（晋升/采纳会改变「可生成 N 条」）。
    void loadSkillDraftability();
  }

  /** zx_20261202_5 S5：读岗位能力卡 v2（只读；读失败如实显示，不把"读不到"当"没有"）。 */
  async function loadPositionCard(): Promise<void> {
    if (!detail?.position?.id || cardBusy) return;
    setCardBusy(true);
    setCardError('');
    try {
      const r = await positionsIpc.card(detail.position.id);
      setCardView({ card: r.card as Record<string, unknown>, validation: r.validation });
      const card = r.card as Record<string, unknown>;
      setCardDuties(Array.isArray(card.duties) ? (card.duties as string[]).join('\n') : '');
      setCardChain(JSON.stringify(card.approval_chain ?? [], null, 2));
      setCardMsg('');
    } catch (e) {
      setCardView(null);
      setCardError((e as Error)?.message || String(e));
    } finally {
      setCardBusy(false);
    }
  }

  useEffect(() => {
    void loadList();
    void loadCoverage();
    void invoke<{ data?: Record<string, string> }>('settings:getAll')
      .then((res) => setRoutineNotify(res?.data?.['routine.notify_on_success'] === '1'))
      .catch(() => { /* 读不到按缺省（不推） */ });
  }, []);

  useEffect(() => {
    if (!selectedId) return;
    void loadDetail(selectedId);
  }, [selectedId]);

  /** zx_20261202_5 S5：保存能力卡两字段（duties / approval_chain），失败如实显示。 */
  async function savePositionCard(): Promise<void> {
    if (!detail?.position?.id || cardSaving) return;
    setCardSaving(true);
    setCardMsg('');
    try {
      await positionsIpc.updateCard(detail.position.id, { duties: cardDuties, approvalChain: cardChain });
      setCardMsg('已保存');
      await loadPositionCard();
      await loadDetail(detail.position.id);
    } catch (e) {
      setCardMsg(`保存失败：${(e as Error)?.message || String(e)}`);
    } finally {
      setCardSaving(false);
    }
  }

  async function loadList(preferId?: string) {
    setLoading(true);
    setError('');
    try {
      const r = await positionsIpc.list();
      setRows(r.positions);
      void loadCoverage();
      const next = preferId || selectedId || r.positions[0]?.id || '';
      if (next !== selectedId) setSelectedId(next);
      else if (next) await loadDetail(next);
      if (r.positions.length === 0) setDetail(null);
    } catch (e) {
      setError((e as Error).message);
    }
    setLoading(false);
  }

  async function loadDetail(id: string) {
    try {
      const d = await positionsIpc.get(id);
      setDetail(d);
      setForm(formOf(d));
      // 画像与详情分开取：画像读失败只影响画像卡，不把岗位详情整页打空。
      try {
        setProfile(await positionsIpc.profile(id));
        setProfileError('');
      } catch (e) {
        setProfile(null);
        setProfileError((e as Error).message);
      }
      // 技能账与详情分开取：读失败只影响「能力」页签。
      try {
        const sk = await positionsIpc.skills(id);
        setSkills(sk.skills);
        setSkillFeedbackStats(sk.feedbackStats ?? []);
        setSkillError('');
      } catch (e) {
        setSkills([]);
        setSkillFeedbackStats([]);
        setSkillError((e as Error).message);
      }
      void loadRoutines(id, d.projects.filter((p) => p.enabled).map((p) => p.id));
    } catch (e) {
      setError((e as Error).message);
      setDetail(null);
      setProfile(null);
    }
  }

  async function save() {
    if (!detail) return;
    if (!form.name.trim()) {
      setError('岗位名称不能为空');
      return;
    }
    setSaving(true);
    setError('');
    setNotice('');
    try {
      const r = await positionsIpc.update(detail.position.id, toBody(form));
      setDetail({ ...detail, position: r.position });
      setForm(formOf({ ...detail, position: r.position }));
      setNotice('已保存');
      await loadList(r.position.id);
    } catch (e) {
      setError((e as Error).message);
    }
    setSaving(false);
  }

  async function toggle(p: PositionListRow) {
    setError('');
    try {
      await positionsIpc.toggle(p.id, !p.enabled);
      await loadList(p.id);
    } catch (e) {
      setError((e as Error).message);
    }
  }

  async function remove(p: PositionListRow) {
    if (!(await confirmDialog({ title: `确定删除岗位「${p.name}」？已确认的经验会保留，项目绑定将解除。` }))) return;
    setError('');
    setNotice('');
    try {
      const r = await positionsIpc.remove(p.id);
      setNotice(`已删除：解除 ${r.unboundProjects} 个项目绑定，保留 ${r.keptLessons} 条经验`);
      setSelectedId('');
      setDetail(null);
      await loadList('');
    } catch (e) {
      setError((e as Error).message);
    }
  }

  async function toggleProject(projectId: string, enabled: boolean) {
    if (!detail) return;
    setError('');
    try {
      const r = await positionsIpc.projectToggle(detail.position.id, projectId, enabled);
      setDetail({ ...detail, projects: r.projects });
      await loadList(detail.position.id);
    } catch (e) {
      setError((e as Error).message);
    }
  }

  async function decideLesson(id: string, decision: 'accepted' | 'rejected') {
    if (!detail) return;
    setError('');
    try {
      await positionsIpc.decideLesson(id, decision);
      await loadDetail(detail.position.id);
      await loadList(detail.position.id);
    } catch (e) {
      setError((e as Error).message);
    }
  }

  async function promoteLesson(id: string, target: PositionLessonPromoteTarget) {
    if (!detail) return;
    setError('');
    setNotice('');
    try {
      await positionsIpc.promoteLesson(id, target);
      setNotice(`已晋升到「${POSITION_PROMOTE_TARGET_LABEL[target]}」——晋升后不再作为经验重复注入。`);
      await loadDetail(detail.position.id);
      await loadList(detail.position.id);
    } catch (e) {
      setError((e as Error).message);
    }
  }

  // zx_20261126_2 B1「升」：批量晋升——逐条独立（main 侧同一晋升口），部分成功如实汇总。
  async function promoteSelected() {
    if (!detail || promoSelected.length === 0) return;
    setError('');
    setNotice('');
    setPromoFailed([]);
    setPromoBusy(true);
    try {
      const r = await positionsIpc.promoteLessons(promoSelected, promoTarget);
      setPromoSelected([]);
      const failed = r.results.filter((x) => !x.ok).map((x) => ({ id: x.id, message: x.message || x.code || '未晋升' }));
      setPromoFailed(failed);
      setNotice(`已晋升 ${r.promoted} 条到「${POSITION_PROMOTE_TARGET_LABEL[promoTarget]}」${r.skipped > 0 ? `；${r.skipped} 条未晋升（原因见下）` : '。'}`);
      await loadDetail(detail.position.id);
      await loadList(detail.position.id);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setPromoBusy(false);
    }
  }

  // zx_20261113_2 M17：保存经验编辑；晋升上限 200 字由 core 晋升口再判一次。
  async function saveLessonEdit() {
    if (!editingLesson || !detail) return;
    setError('');
    setNotice('');
    try {
      await positionsIpc.updateLesson(editingLesson.id, editingLesson.content);
      setNotice('经验已更新。');
      setEditingLesson(null);
      await loadDetail(detail.position.id);
      await loadList(detail.position.id);
    } catch (e) {
      setError((e as Error).message);
    }
  }

  async function unpromoteLesson(id: string) {
    if (!detail) return;
    setError('');
    setNotice('');
    try {
      await positionsIpc.unpromoteLesson(id);
      setNotice('已撤回晋升——该经验恢复为可注入经验。');
      await loadDetail(detail.position.id);
      await loadList(detail.position.id);
    } catch (e) {
      setError((e as Error).message);
    }
  }

  // zx_20261120_3 M6：能力页签动作（草案/审批/生命周期）。
  async function createSkill() {
    if (!detail) return;
    setSkillSaving(true); setSkillError(''); setNotice('');
    try {
      const steps = skillForm.steps.split('\n').map((s) => s.trim()).filter(Boolean);
      await positionsIpc.skillCreate({
        positionId: detail.position.id,
        name: skillForm.name.trim(),
        description: skillForm.description.trim(),
        steps,
      });
      setNotice(`技能草案「${skillForm.name.trim()}」已创建——批准后才可被任务调用。`);
      setSkillForm({ name: '', description: '', steps: '' });
      await loadDetail(detail.position.id);
    } catch (e) {
      setSkillError((e as Error).message);
    }
    setSkillSaving(false);
  }

  async function decideSkill(id: string, decision: 'approved' | 'rejected') {
    if (!detail) return;
    setSkillError(''); setNotice('');
    try {
      await positionsIpc.skillDecide(id, decision);
      setNotice(decision === 'approved' ? '技能已批准——该岗位的任务可在 list_skills 看到并调用。' : '技能已拒绝。');
      await loadDetail(detail.position.id);
    } catch (e) {
      setSkillError((e as Error).message);
    }
  }

  async function lessonLifecycle(id: string, action: 'applies' | 'verify' | 'retire' | 'unretire' | 'supersede' | 'unsupersede', extra: { appliesTo?: string; reason?: string; byId?: string } = {}) {
    if (!detail) return;
    setError(''); setNotice('');
    try {
      await positionsIpc.lessonLifecycle({ id, action, ...extra });
      setNotice('经验生命周期已更新。');
      await loadDetail(detail.position.id);
    } catch (e) {
      setError((e as Error).message);
    }
  }

  async function addLessonAsSkill(l: { id: string; content: string }) {
    if (!detail) return;
    const name = (await promptDialog({ title: '新增技能', label: '技能名（≤40 字，可用英文/中文）', maxLength: 40 }))?.trim();
    if (!name) return;
    setSkillSaving(true); setSkillError('');
    try {
      await positionsIpc.skillCreate({
        positionId: detail.position.id,
        name,
        description: `来自已采纳经验：${l.content.slice(0, 120)}`,
        steps: [l.content],
        sourceLessonId: l.id,
      });
      setNotice(`已从经验沉淀技能草案「${name}」——批准后才可调用。`);
      await loadDetail(detail.position.id);
      setDetailTab('skills');
    } catch (e) {
      setSkillError((e as Error).message);
    }
    setSkillSaving(false);
  }

  async function exportPack() {
    if (!detail) return;
    setError('');
    setNotice('');
    try {
      const r = await positionsIpc.exportPackage(detail.position.id);
      if (r.cancelled) return;
      setNotice(`已导出 ${r.lessons ?? 0} 条已采纳经验到 ${r.path ?? ''}`);
    } catch (e) {
      setError((e as Error).message);
    }
  }

  async function importPack(mode: 'merge' | 'replace') {
    if (mode === 'replace' && !(await confirmDialog({ title: '用知识包覆盖同名岗位', danger: true, confirmText: '覆盖', body: '会用包里的四段替换同名岗位的现有内容（经验仍只追加候选）。' }))) return;
    setError('');
    setNotice('');
    try {
      const r = await positionsIpc.importPackage(mode);
      if (r.cancelled) return;
      setNotice(`已导入：条目新增 ${r.addedSections ?? 0} · 经验新增 ${r.addedLessons ?? 0}（跳过 ${r.skippedLessons ?? 0}）——导入经验为待审候选，采纳后才注入。`);
      if (r.position?.id) {
        setSelectedId(r.position.id);
        await loadList(r.position.id);
        await loadDetail(r.position.id);
      } else {
        await loadList();
      }
    } catch (e) {
      setError((e as Error).message);
    }
  }

  async function create() {
    if (!createForm.name.trim()) {
      setError('岗位名称不能为空');
      return;
    }
    setSaving(true);
    setError('');
    try {
      const r = await positionsIpc.create(toBody(createForm));
      setShowCreate(false);
      setCreateForm(EMPTY_FORM);
      await loadList(r.position.id);
      setSelectedId(r.position.id);
    } catch (e) {
      setError((e as Error).message);
    }
    setSaving(false);
  }

  // 可派活的项目 = 未归档（listPositionProjects 已在 SQL 里滤掉）∧ 该岗位已启用。
  const dispatchProjects = detail ? detail.projects.filter((p) => p.enabled) : [];

  function openDispatch() {
    setError('');
    setDispatchForm({ projectId: dispatchProjects[0]?.id ?? '', title: '', description: '', acceptance: '' });
    setShowDispatch(true);
  }

  async function submitDispatch() {
    if (!detail) return;
    const title = dispatchForm.title.trim();
    if (!dispatchForm.projectId) { setError('请选择项目'); return; }
    if (!title) { setError('任务标题不能为空'); return; }
    setDispatching(true);
    setError('');
    try {
      const r = await tasksIpc.create(
        dispatchForm.projectId, title, dispatchForm.description.trim(), 0,
        dispatchForm.acceptance.trim(), undefined, undefined, undefined, undefined,
        detail.position.id,
      );
      const newId = String((r as { id?: unknown }).id ?? '');
      setShowDispatch(false);
      if (newId) navigate(`/tasks/${newId}`);
      else await loadDetail(detail.position.id);
    } catch (e) {
      setError((e as Error).message);
    }
    setDispatching(false);
  }

  async function loadRoutines(positionId: string, projectIds: string[]) {
    setRoutineError('');
    try {
      const r = await routinesIpc.list({ positionId });
      setRoutines(r.routines);
    } catch (e) {
      setRoutines([]);
      setRoutineError(`例行加载失败：${(e as Error).message}`);
    }
    try {
      setRoutineBoardData(await routinesIpc.board(positionId));
    } catch {
      setRoutineBoardData(null);
    }
    try {
      const groups = await Promise.all(projectIds.map((pid) => routinesIpc.suggestions(positionId, pid)));
      setRoutineSuggestions(groups.flatMap((g) => g.suggestions ?? []));
    } catch {
      setRoutineSuggestions([]);
    }
  }

  function openRoutine(seed?: Partial<{ projectId: string; name: string; title: string; description: string; acceptance: string; cron: string }>) {
    setRoutineForm({
      projectId: seed?.projectId ?? dispatchProjects[0]?.id ?? '',
      name: seed?.name ?? '',
      cron: seed?.cron ?? '0 9 * * 1',
      title: seed?.title ?? '',
      description: seed?.description ?? '',
      acceptance: seed?.acceptance ?? '',
    });
    setShowRoutine(true);
  }

  async function submitRoutine() {
    if (!detail) return;
    if (!routineForm.projectId) { setError('请选择项目'); return; }
    if (!routineForm.name.trim()) { setError('例行名称不能为空'); return; }
    if (!routineForm.title.trim()) { setError('任务标题不能为空'); return; }
    if (!routineForm.cron.trim()) { setError('cron 表达式不能为空'); return; }
    setRoutineSaving(true);
    setError('');
    try {
      await routinesIpc.create({
        position_id: detail.position.id,
        project_id: routineForm.projectId,
        name: routineForm.name.trim(),
        cron: routineForm.cron.trim(),
        title: routineForm.title.trim(),
        description: routineForm.description.trim(),
        acceptance_criteria: routineForm.acceptance.trim(),
      });
      setShowRoutine(false);
      setNotice('例行已创建——到点会自动建单；也可点「立刻跑一次」先试。');
      await loadDetail(detail.position.id);
    } catch (e) {
      setError((e as Error).message);
    }
    setRoutineSaving(false);
  }

  async function toggleRoutine(r: RoutineListRow) {
    try {
      await routinesIpc.update(r.id, { enabled: !(r.enabled === 1) });
      if (detail) await loadRoutines(detail.position.id, dispatchProjects.map((p) => p.id));
    } catch (e) {
      setError((e as Error).message);
    }
  }

  async function removeRoutine(r: RoutineListRow) {
    if (!(await confirmDialog({ title: `删除例行「${r.name}」？历史任务与运行记录会保留。` }))) return;
    try {
      await routinesIpc.remove(r.id);
      setNotice('例行已删除（历史任务保留）。');
      if (detail) await loadRoutines(detail.position.id, dispatchProjects.map((p) => p.id));
    } catch (e) {
      setError((e as Error).message);
    }
  }

  async function toggleRoutineNotify(next: boolean) {
    setRoutineNotify(next); // 乐观写；失败回滚（界面诚实）
    try {
      await invoke('settings:set', 'routine.notify_on_success', next ? '1' : '0');
    } catch (e) {
      setRoutineNotify(!next);
      setError(`开关保存失败：${(e as Error).message}`);
    }
  }

  async function runRoutineNow(r: RoutineListRow) {
    try {
      const res = await routinesIpc.runNow(r.id);
      if (res.ok) {
        setNotice(`已建单：${res.taskId.slice(0, 8)}（去任务页查看）`);
        if (res.taskId) navigate(`/tasks/${res.taskId}`);
      } else {
        setError(`未跑：${routineSkipLabel(res.skipped) || res.reason}`);
      }
      if (detail) await loadRoutines(detail.position.id, dispatchProjects.map((p) => p.id));
    } catch (e) {
      setError((e as Error).message);
    }
  }

  // zx_20261121_3 M5：首屏三态同形（载入骨架 / 读失败可重试 / 空态给出口），读不到不冒充"没有岗位"。
  const loadingFirst = loading && rows.length === 0;
  // zx_20261218_12 S4「岗·零」：资格解释句 + 「生成技能草案」按钮两侧（文案与判据同源于 `lib/position-skill-draft-view`）。
  const skillDraftView = skillDraftabilityViewOf(skillDraftability, { busy: skillDraftBusy });
  const enabledCount = rows.filter((p) => p.enabled).length;
  const pendingLessonTotal = rows.reduce((n, p) => n + (p.pendingLessons || 0), 0);
  // 一句主张只用页面已有事实（岗位数 / 启用数 / 待确认经验数），不编数字。
  const positionClaim = loadingFirst
    ? '正在读取岗位列表。'
    : error && rows.length === 0
      ? '岗位列表读取失败，可在下方重试。'
      : rows.length === 0
        ? '还没有岗位——新建后可指派任务。'
        : `共 ${rows.length} 个岗位，${enabledCount} 个启用${pendingLessonTotal > 0 ? `，${pendingLessonTotal} 条经验待确认` : ''}。`;

  const header = (
    <PageHeader
      eyebrow="项目管理"
      title="岗位"
      claim={positionClaim}
      actions={<Button variant="ghost" size="sm" aria-label="刷新岗位列表" title="刷新" icon={<RefreshCw className="w-4 h-4" />} onClick={() => void loadList()} />}
      primaryAction={
        <Button variant="primary" icon={<Plus className="w-3.5 h-3.5" />} onClick={() => { setCreateForm(EMPTY_FORM); setShowCreate(true); }}>新建岗位</Button>
      }
    />
  );

  if (loadingFirst) {
    return (
      <div>
        {header}
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-3 sm:gap-4">
          <div className="space-y-2">
            {Array.from({ length: 5 }).map((_, i) => <Skeleton key={i} className="h-16 w-full" />)}
          </div>
          <div className="lg:col-span-2"><Skeleton className="h-72 w-full" /></div>
        </div>
      </div>
    );
  }

  // zx_20261126_2 B1：沉淀队列——与 main 侧 `listPromotionQueue` 同一筛选（已采纳 ∧ 可迁移 ∧ 未晋升/未退休/未替代）。
  const promotionQueue = (detail?.lessons ?? []).filter(
    (l) => l.status === 'accepted' && l.reusable && !l.promotedTo && !l.retiredAt && !l.supersededBy,
  );

  return (
    <div>
      {header}

      {/* zx_20261129_4 乙：岗位覆盖（只读；读不到如实说「未采集」，不写 0）。 */}
      <Section padded={false} className="p-3 mb-3">
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-mini text-ink-soft">
          <span className="text-ink-mute">岗位覆盖</span>
          {coverage ? (
            <>
              <span>
                带岗 {coverage.tasks.total != null && coverage.tasks.withPosition != null && coverage.tasks.total > 0
                  ? `${Math.round((coverage.tasks.withPosition / coverage.tasks.total) * 100)}%`
                  : '未采集'}
                {coverage.tasks.withPosition != null && coverage.tasks.total != null && `（${coverage.tasks.withPosition}/${coverage.tasks.total}）`}
              </span>
              <span>建议待采纳 {coverage.suggestions.pendingAdopt ?? '未采集'}</span>
              <span>技能 草案 {coverage.skills.draft ?? '未采集'} · 已批 {coverage.skills.approved ?? '未采集'}</span>
              <span>经验 已采纳 {coverage.lessons.accepted ?? '未采集'} · 待审 {coverage.lessons.pending ?? '未采集'}</span>
            </>
          ) : (
            <span className="text-ink-mute">{coverageError ? `未采集：${coverageError}` : '读取中…'}</span>
          )}
        </div>
        {/* zx_20261218_12 S4「岗·零」：技能 0 的解释与一键生成——
            覆盖行旁补「可生成 N 条（未采纳 a / 未晋升 c / 未标可复用 b）」资格解释句 + 次要按钮「生成技能草案」；
            eligible = 0 时按钮 disabled、文案为「暂无可生成草案（原因：未采纳 a / 未晋升 c）」；
            文案与两侧判据同源于 `lib/position-skill-draft-view.ts`（页面不手抄第二份）；只补这一行，不重做覆盖率行/草案列表/逐条沉淀。 */}
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 mt-2 text-mini text-ink-soft">
          {skillDraftError ? (
            <span className="text-warn">技能草案分诊：{skillDraftError}</span>
          ) : !skillDraftView.ready ? (
            <span className="text-ink-mute">{skillDraftView.explainText}</span>
          ) : (
            <>
              <span>{skillDraftView.explainText}</span>
              <button
                type="button"
                onClick={() => void ensureSkillDrafts()}
                disabled={skillDraftView.disabled}
                title={skillDraftView.disabledReason || '把已晋升为「技能」的经验补成技能草案（幂等，只写 draft，待你审批）'}
                className="px-2 py-0.5 border rounded-control hover:bg-paper disabled:opacity-50 disabled:cursor-not-allowed"
              >{skillDraftBusy ? '生成中…' : skillDraftView.buttonLabel}</button>
              {skillDraftReceipt && <span className="text-ok">{skillDraftReceipt}</span>}
            </>
          )}
        </div>
      </Section>

      {/* zx_20261121_3 M5：读失败走 ErrorState（原文原因 + 重试）；有列表时的失败是操作失败，分开说。 */}
      {error && rows.length === 0 && <div className="mb-3"><ErrorState title="岗位列表读取失败" reason={error} onRetry={() => void loadList()} /></div>}
      {error && rows.length > 0 && <div className="mb-3"><ErrorState title="操作失败" reason={error} /></div>}
      {notice && <p className="text-ok text-sm mb-3">{notice}</p>}

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-3 sm:gap-4">
        <div className="space-y-2">
          {rows.length === 0 && !error && (
            <EmptyState
              compact
              icon={<Briefcase className="w-8 h-8" />}
              title="暂无岗位"
              description="长期在岗的知识载体：说明 / 规范 / 技能 / 知识四段常驻，任务可指派，收口经验需人工确认。"
              action={<Button variant="primary" size="sm" onClick={() => { setCreateForm(EMPTY_FORM); setShowCreate(true); }}>新建岗位</Button>}
            />
          )}
          {rows.map((p) => (
            <button
              key={p.id}
              onClick={() => setSelectedId(p.id)}
              className={`w-full text-left bg-surface rounded-control border p-3 hover:border-accent/30 ${selectedId === p.id ? 'border-accent ring-1 ring-accent/25' : ''}`}
            >
              <div className="flex items-center gap-2">
                <Briefcase className="w-4 h-4 text-accent flex-shrink-0" />
                <span className="font-medium text-sm truncate">{p.name}</span>
                {p.builtin && <span className="text-micro px-1.5 py-0.5 rounded bg-paper text-ink-mute">内置</span>}
                {/* zx_20261125_1 B2：类别中文名取 main 侧唯一词表（未知值原样显示，不强行归类）。 */}
                {p.category && <span className="text-micro px-1.5 py-0.5 rounded bg-paper text-ink-mute">{POSITION_CATEGORY_LABEL[p.category] ?? p.category}</span>}
                <span className={`ml-auto text-micro px-1.5 py-0.5 rounded ${p.enabled ? 'bg-ok-soft text-ok' : 'bg-paper text-ink-mute'}`}>{p.enabled ? '启用' : '停用'}</span>
              </div>
              <div className="tnum flex items-center gap-2 mt-1 text-mini text-ink-mute">
                <span>绑定 {p.projectCount} 个项目</span>
                {p.pendingLessons > 0 && <span className="text-warn">待确认经验 {p.pendingLessons}</span>}
              </div>
            </button>
          ))}
        </div>

        <div className="lg:col-span-2">
          {!detail ? (
            <EmptyState
              title="选择左侧岗位查看详情"
              description="点左侧任一岗位，这里显示它的说明、规范、技能与知识。"
              action={rows.length > 0
                ? <Button variant="secondary" size="sm" onClick={() => setSelectedId(rows[0].id)}>打开第一个岗位</Button>
                : <Button variant="primary" size="sm" onClick={() => { setCreateForm(EMPTY_FORM); setShowCreate(true); }}>新建岗位</Button>}
            />
          ) : (
            <>
            {/* zx_20261120_3 M6「能力」页签：本机积累全档可用；带走/共享是 Pro/Team 的另一道闸。 */}
            <div className="flex items-center gap-1 mb-2">
              <button onClick={() => setDetailTab('overview')} className={`px-3 py-1 rounded-control text-xs font-medium ${detailTab === 'overview' ? 'bg-accent text-paper' : 'bg-paper text-ink-soft hover:bg-line'}`}>概览</button>
              <button onClick={() => setDetailTab('skills')} className={`px-3 py-1 rounded-control text-xs font-medium ${detailTab === 'skills' ? 'bg-accent text-paper' : 'bg-paper text-ink-soft hover:bg-line'}`}>能力（技能 / 生命周期）</button>
              <span className="text-micro text-ink-mute ml-1">本机积累全档可用；带走（Pro）与团队共享（Team）是另一道闸。</span>
            </div>
            <div className={detailTab === 'skills' ? 'hidden' : 'space-y-4'}>
              {/* zx_20261202_5 S5：岗位能力卡 v2（只读；没声明就显示 null + undeclared）。 */}
              {(cardView || cardError) && (
                <Section padded={false} className="p-4">
                  <div className="flex items-center justify-between mb-2">
                    <h3 className="font-semibold">岗位能力卡 v2</h3>
                    <div className="flex items-center gap-2">
                      {cardView && (
                        <span className={`text-micro px-1.5 py-0.5 rounded ${cardView.validation.ok ? 'bg-ok-soft text-ok' : 'bg-warn-soft text-warn'}`}>
                          {cardView.validation.ok ? '校验通过' : `缺 ${cardView.validation.missing.length} 项`}
                        </span>
                      )}
                      <button type="button" onClick={() => { setCardView(null); setCardError(''); }} className="text-micro px-2 py-0.5 border rounded hover:bg-paper">关闭</button>
                    </div>
                  </div>
                  {cardError ? (
                    <p className="text-xs text-bad">读取失败：{cardError}（不把“读不到”当成“没有能力卡”）</p>
                  ) : cardView && (
                    <div className="space-y-2 text-xs">
                      {([
                        ['职责 duties', 'duties'],
                        ['工具 tools', 'tools'],
                        ['技能 skills', 'skills'],
                        ['模型 models', 'models'],
                        ['数据权限 data_scope', 'data_scope'],
                        ['审批链 approval_chain', 'approval_chain'],
                        ['产出模板 deliverable_templates', 'deliverable_templates'],
                      ] as const).map(([label, key]) => {
                        const v = cardView.card[key];
                        const empty = v == null || (Array.isArray(v) && v.length === 0);
                        return (
                          <div key={key} className="flex items-start gap-2">
                            <span className="w-40 shrink-0 text-ink-mute">{label}</span>
                            <span className={`flex-1 min-w-0 break-words ${empty ? 'text-warn' : 'text-ink-soft'}`} title={empty ? '未声明（不猜默认值）' : JSON.stringify(v)}>
                              {empty ? '未声明' : Array.isArray(v) ? `${v.length} 项` : '已声明'}
                            </span>
                          </div>
                        );
                      })}
                      <div className="flex items-start gap-2">
                        <span className="w-40 shrink-0 text-ink-mute">缺失 undeclared</span>
                        <span className={`flex-1 min-w-0 break-words ${(cardView.card.undeclared as unknown[] | undefined)?.length ? 'text-warn' : 'text-ok'}`}>
                          {((cardView.card.undeclared as string[] | undefined) ?? []).join('、') || '无'}
                        </span>
                      </div>
                      {(cardView.validation.missing.length > 0 || cardView.validation.errors.length > 0 || cardView.validation.unverifiable.length > 0) && (
                        <div className="text-mini text-ink-mute">
                          {cardView.validation.missing.length > 0 && <span className="mr-2 text-warn">缺失：{cardView.validation.missing.join('、')}</span>}
                          {cardView.validation.errors.length > 0 && <span className="mr-2 text-bad">错误：{cardView.validation.errors.join('；')}</span>}
                          {cardView.validation.unverifiable.length > 0 && <span>无法核验：{cardView.validation.unverifiable.join('、')}（注册表读不到，不判错）</span>}
                        </div>
                      )}
                      {/* zx_20261202_5 S5：最小写口——只编辑 duties / approval_chain；其余字段只读。 */}
                      <details className="rounded-control border border-line bg-paper/60 px-3 py-2">
                        <summary className="cursor-pointer select-none text-mini text-ink-soft">编辑 duties / approval_chain（其余字段只读）</summary>
                        <div className="mt-2 space-y-2">
                          <div>
                            <label className="block text-mini text-ink-mute mb-1">duties（每行一条）</label>
                            <textarea value={cardDuties} onChange={(e) => setCardDuties(e.target.value)} rows={4} className="w-full px-2 py-1.5 border rounded-control text-xs font-mono" />
                          </div>
                          <div>
                            <label className="block text-mini text-ink-mute mb-1">approval_chain（JSON 对象数组，如 [&quot;action&quot;:&quot;git_push&quot;,&quot;approver&quot;:&quot;owner&quot;]）</label>
                            <textarea value={cardChain} onChange={(e) => setCardChain(e.target.value)} rows={5} className="w-full px-2 py-1.5 border rounded-control text-xs font-mono" />
                          </div>
                          <div className="flex items-center gap-2">
                            <button type="button" onClick={() => void savePositionCard()} disabled={cardSaving} className="text-xs px-2 py-1 rounded bg-accent text-paper hover:bg-accent/90 disabled:opacity-50">{cardSaving ? '保存中…' : '保存能力卡'}</button>
                            {cardMsg && <span className={`text-mini ${cardMsg.startsWith('保存失败') ? 'text-bad' : 'text-ok'}`}>{cardMsg}</span>}
                          </div>
                        </div>
                      </details>
                    </div>
                  )}
                </Section>
              )}
              <Section padded={false} className="p-4">
                <div className="flex items-center justify-between mb-3">
                  <div className="flex items-center gap-2">
                    <h3 className="font-semibold">{detail.position.name}</h3>
                    <span className="tnum text-micro text-ink-mute">v{detail.position.version}</span>
                    {detail.position.category && <span className="text-micro px-1.5 py-0.5 rounded bg-paper text-ink-mute">{POSITION_CATEGORY_LABEL[detail.position.category] ?? detail.position.category}</span>}
                    {detail.position.builtin && <span className="text-micro px-1.5 py-0.5 rounded bg-paper text-ink-mute">内置</span>}
                  </div>
                  <div className="flex items-center gap-2">
                    {detail.position.enabled && dispatchProjects.length === 0 && <span className="text-mini text-warn">先在下方「项目启用」勾选一个项目</span>}
                    <button
                      type="button"
                      onClick={() => void loadPositionCard()}
                      disabled={cardBusy}
                      title="查看岗位能力卡 v2（7 字段齐备率 / 缺失如实列出 / 高危动作审批链校验）"
                      className="text-xs px-2 py-1 rounded bg-paper hover:bg-line disabled:opacity-50"
                    >{cardBusy ? '读取中…' : '能力卡 v2'}</button>
                    <button
                      onClick={openDispatch}
                      disabled={!detail.position.enabled || dispatchProjects.length === 0}
                      title={!detail.position.enabled ? '岗位已停用——先启用岗位' : dispatchProjects.length === 0 ? '没有可派活的项目——先在下方「项目启用」勾选一个项目' : '用该岗位新建一个任务（岗位固定，不可改）'}
                      className="flex items-center gap-1 text-xs px-2 py-1 rounded bg-ok text-paper hover:bg-ok disabled:opacity-50 disabled:cursor-not-allowed"
                    ><Send className="w-3 h-3" />派活</button>
                    <button onClick={() => void toggle({ ...detail.position, projectCount: 0, pendingLessons: 0 })} className="text-xs px-2 py-1 rounded bg-paper hover:bg-line">{detail.position.enabled ? '停用' : '启用'}</button>
                    <button aria-label="删除" onClick={() => void remove({ ...detail.position, projectCount: 0, pendingLessons: 0 })} className="p-1.5 hover:bg-bad-soft rounded" title="删除"><Trash2 className="w-4 h-4 text-bad" /></button>
                  </div>
                </div>
                {/* zx_20261113_1 B6「商」: 知识包搬运（Pro）——导出/合并导入/覆盖导入；本机使用不挂闸。 */}
                <div className="flex items-center gap-1.5 flex-wrap mb-3 text-mini">
                  <button onClick={() => void exportPack()} className="flex items-center gap-1 px-2 py-1 rounded border text-ink-soft hover:bg-paper" title="导出岗位四段 + 已采纳经验（Pro 能力）">
                    <Download className="w-3 h-3" />导出知识包
                  </button>
                  <button onClick={() => void importPack('merge')} className="flex items-center gap-1 px-2 py-1 rounded border text-ink-soft hover:bg-paper" title="合并导入：只补缺失条目与经验，不覆盖本机已有内容（Pro 能力）">
                    <Upload className="w-3 h-3" />导入（合并）
                  </button>
                  <button onClick={() => void importPack('replace')} className="px-2 py-1 rounded border border-warn/30 text-warn hover:bg-warn-soft" title="覆盖导入：用包里的四段替换同名岗位现有内容（经验仍只追加候选；Pro 能力）">
                    覆盖导入
                  </button>
                  <span className="text-ink-mute">导入经验一律为待审候选；本机生成/注入/晋升不挂闸。</span>
                </div>

                {/* zx_20261113_1 B5「像」: 第一屏画像——做过多少 / 做得怎么样 / 学到什么 / 用了多少。
                    无任务时如实写"还没有指派过任务"，不拿 0 冒充"一切正常"。 */}
                {profileError && (
                  <div className="mb-3 text-mini text-warn bg-warn-soft border border-warn/30 rounded px-2 py-1">
                    画像加载失败：{profileError}（岗位详情仍可编辑）
                  </div>
                )}
                {profile && (
                  <div className="mb-3 rounded-control border bg-paper/70 px-3 py-2 text-sm">
                    {profile.taskTotal === 0 ? (
                      <p className="text-ink-mute">还没有指派过任务——先在下方「项目启用」勾选项目，建单时选这个岗位。</p>
                    ) : (
                      <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
                        <span>做过 <b>{profile.taskTotal}</b> 件</span>
                        <span>完成 {profile.taskCompleted}</span>
                        <span className={profile.taskFailed > 0 ? 'text-bad' : ''}>失败 {profile.taskFailed}</span>
                        {profile.taskActive > 0 && <span>在办 {profile.taskActive}</span>}
                        <span>验收通过 {profile.acceptancePassed}</span>
                        <span>经验 采纳 {profile.lessons.accepted} · 待审 {profile.lessons.pending}{profile.lessons.promoted > 0 ? ` · 已晋升 ${profile.lessons.promoted}` : ''}</span>
                        {(profile.lessons.promoteSuggested > 0 || profile.lessons.retireSuggested > 0 || profile.lessons.needsVerify > 0) && (
                          <span className="text-ink-soft">
                            {[
                              profile.lessons.promoteSuggested > 0 ? `建议晋升 ${profile.lessons.promoteSuggested}` : '',
                              profile.lessons.retireSuggested > 0 ? `建议退休 ${profile.lessons.retireSuggested}` : '',
                              profile.lessons.needsVerify > 0 ? `待复验 ${profile.lessons.needsVerify}` : '',
                            ].filter(Boolean).join(' · ')}
                          </span>
                        )}
                        <span className="text-ink-soft">
                          注入 {profile.injections.rows} 条 · {profile.injections.estTokens} token
                          {profile.injections.rows > 0 ? `（完成 ${profile.injections.completed} / 失败 ${profile.injections.failed}）` : ''}
                        </span>
                        {!profile.injections.available && <span className="text-warn">注入账不可用：{profile.injections.reason}</span>}
                        {profile.lastActive && <span className="text-ink-mute">最近活跃 {profile.lastActive}</span>}
                      </div>
                    )}
                    <p className="text-micro text-ink-mute mt-1">
                      口径：任务/验收来自本机任务账；注入来自 wa_context_injections（source=position）；只读派生，不另算。
                    </p>
                  </div>
                )}

                <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                  <div>
                    <label className="block text-xs font-medium mb-1">名称 *</label>
                    <input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} className={inputCls} />
                  </div>
                  <div>
                    <label className="block text-xs font-medium mb-1">分类</label>
                    <input value={form.category} onChange={(e) => setForm({ ...form, category: e.target.value })} className={inputCls} placeholder="如 tech / business" />
                  </div>
                  <div className="md:col-span-2">
                    <label className="block text-xs font-medium mb-1">说明（一句：这个岗位负责什么）</label>
                    <textarea value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} rows={2} className={inputCls} />
                  </div>
                  <div>
                    <label className="block text-xs font-medium mb-1">规范（每行一条，最多 20 条）</label>
                    <textarea value={form.rules} onChange={(e) => setForm({ ...form, rules: e.target.value })} rows={4} className={inputCls} placeholder="先对齐验收标准再开工" />
                  </div>
                  <div>
                    <label className="block text-xs font-medium mb-1">技能（每行一条）</label>
                    <textarea value={form.skills} onChange={(e) => setForm({ ...form, skills: e.target.value })} rows={4} className={inputCls} placeholder="任务拆解" />
                  </div>
                  <div className="md:col-span-2">
                    <label className="block text-xs font-medium mb-1">知识（每行一条；手工维护，不跨机）</label>
                    <textarea value={form.knowledge} onChange={(e) => setForm({ ...form, knowledge: e.target.value })} rows={3} className={inputCls} />
                  </div>
                  {/* zx_20261115_1 M1「职」：岗位从"自由文本"长出**能约束执行**的三项 + 派单开关。
                      每个勾选/输入都对应一个真读口；空值一律等于"沿用默认"，不会悄悄改变既有行为。 */}
                  <div>
                    <label className="block text-xs font-medium mb-1">允许的工具（每行一个；留空＝按任务形态默认）</label>
                    <textarea value={form.tools} onChange={(e) => setForm({ ...form, tools: e.target.value })} rows={3} className={inputCls} placeholder="read_file" />
                    <p className="text-micro text-ink-mute mt-1">只能收窄：只保留这里列出的工具，且不会把任务形态挡掉的工具加回来。</p>
                  </div>
                  <div>
                    <label className="block text-xs font-medium mb-1">允许的 MCP（每行一个；留空＝项目全部）</label>
                    <textarea value={form.mcp} onChange={(e) => setForm({ ...form, mcp: e.target.value })} rows={3} className={inputCls} placeholder="github" />
                    <p className="text-micro text-ink-mute mt-1">只能收窄：只列白名单内的 MCP，不会把项目里没有的加进来。</p>
                  </div>
                  <div>
                    <label className="block text-xs font-medium mb-1">沙箱档（只能调严，不能放宽）</label>
                    <select
                      value={form.sandboxScope}
                      onChange={(e) => setForm({ ...form, sandboxScope: e.target.value as FormState['sandboxScope'] })}
                      className={inputCls}
                    >
                      <option value="">跟随项目</option>
                      <option value="strict">严格（最严）</option>
                      <option value="workspace">仅工作目录</option>
                      <option value="off">不限制</option>
                    </select>
                    <p className="text-micro text-ink-mute mt-1">取「岗位」与「项目」中更严者——选「不限制」也不会把项目的严格档放宽。</p>
                  </div>
                  <div>
                    <label className="block text-xs font-medium mb-1">跨机派单</label>
                    <label className="flex items-center gap-2 text-sm mt-2">
                      <input type="checkbox" checked={form.participate} onChange={(e) => setForm({ ...form, participate: e.target.checked })} />
                      <span>该岗位的任务可派给其他工蚁</span>
                    </label>
                    <p className="text-micro text-ink-mute mt-1">取消后，指派到该岗位的任务只在本机执行（拒因：该岗位已设为不参与跨机派单）。</p>
                  </div>
                </div>
                <div className="flex items-center justify-between mt-3">
                  <span className="text-mini text-ink-mute">注入上限 1200 字；执行时只取说明 / 前 3 条规范 / 前 3 条技能 / 前 3 条知识 / 最近 3 条已采纳经验。</span>
                  <button onClick={() => void save()} disabled={saving} className="flex items-center gap-1 px-3 py-1.5 bg-accent text-paper rounded-control text-sm hover:bg-accent/90 disabled:opacity-50"><Save className="w-3.5 h-3.5" />{saving ? '保存中…' : '保存'}</button>
                </div>
              </Section>

              <Section padded={false} className="p-4">
                <h4 className="text-sm font-semibold mb-2">项目启用</h4>
                {detail.projects.length === 0 ? (
                  <p className="text-xs text-ink-mute">还没有未归档项目。岗位只在已启用的项目里可被指派。</p>
                ) : (
                  <div className="space-y-1.5">
                    {detail.projects.map((p) => (
                      <label key={p.id} className="flex items-center gap-2 text-sm">
                        <input type="checkbox" checked={p.enabled} onChange={(e) => void toggleProject(p.id, e.target.checked)} />
                        <span className="truncate">{p.name}</span>
                      </label>
                    ))}
                  </div>
                )}
              </Section>

              {/* zx_20261120_1 M3「例·见」：到点该做的那件事——例行列表 / 建议（只读）/ 绩效看板。
                  档位口径：本机例行全档可用；跨机执行仍走既有 multi_node，不新增闸。 */}
              <Section padded={false} className="p-4">
                <div className="flex items-center justify-between mb-2">
                  <h4 className="text-sm font-semibold flex items-center gap-1.5"><Clock className="w-4 h-4 text-accent" />例行（到点该做的那件事）</h4>
                  <label className="flex items-center gap-1 text-mini text-ink-mute mr-auto ml-3" title="缺省只在失败时推 IM；勾选后完成也推">
                    <input type="checkbox" checked={routineNotify} onChange={(e) => void toggleRoutineNotify(e.target.checked)} />
                    完成也推 IM
                  </label>
                  <button
                    onClick={() => openRoutine()}
                    disabled={!detail.position.enabled || dispatchProjects.length === 0}
                    title={dispatchProjects.length === 0 ? '先在「项目启用」勾选一个项目' : '按 cron 到点自动建一条任务'}
                    className="flex items-center gap-1 text-xs px-2 py-1 rounded bg-accent text-paper hover:bg-accent/90 disabled:opacity-50 disabled:cursor-not-allowed"
                  ><Plus className="w-3 h-3" />新建例行</button>
                </div>
                {routineError && <p className="text-mini text-warn bg-warn-soft border border-warn/30 rounded px-2 py-1 mb-2">{routineError}</p>}

                {routineBoardData && (
                  <div className="mb-3 rounded-control border bg-paper/70 px-3 py-2 text-sub text-ink-soft flex flex-wrap gap-x-4 gap-y-1">
                    <span>例行 <b>{routineBoardData.routine.tasks}</b> 件（完成 {routineBoardData.routine.completed} · 验收通过 {routineBoardData.routine.acceptance_passed}）</span>
                    <span>临时 {routineBoardData.adhoc.tasks} 件（完成 {routineBoardData.adhoc.completed} · 验收通过 {routineBoardData.adhoc.acceptance_passed}）</span>
                    <span>平均 token {routineBoardData.routine.avg_tokens == null ? '未记录' : routineBoardData.routine.avg_tokens}</span>
                    <span>平均步数 {routineBoardData.routine.avg_steps == null ? '未记录' : routineBoardData.routine.avg_steps}</span>
                    <span>平均时长（估算）{routineBoardData.routine.avg_duration_ms == null ? '未记录' : `${Math.round(routineBoardData.routine.avg_duration_ms / 60000)} 分钟`}</span>
                  </div>
                )}

                {routines.length === 0 ? (
                  <p className="text-xs text-ink-mute">还没有例行——把每月/每周重复的活建成例行，到点自动建单；建成普通任务，照常拆解、执行、验收。</p>
                ) : (
                  <div className="space-y-2">
                    {routines.map((r) => (
                      <div key={r.id} className="rounded-control border p-2.5">
                        <div className="flex items-center justify-between gap-2">
                          <div className="min-w-0">
                            <div className="flex items-center gap-2 flex-wrap">
                              <span className="font-medium text-sm truncate">{r.name}</span>
                              <span className={`text-micro px-1.5 py-0.5 rounded ${r.enabled === 1 ? 'bg-ok-soft text-ok' : 'bg-paper text-ink-mute'}`}>{r.enabled === 1 ? '启用' : '停用'}</span>
                              <span className="text-micro text-ink-mute">{r.project_name || '项目已删除'}</span>
                            </div>
                            <p className="text-mini text-ink-mute mt-0.5">
                              cron <code className="bg-paper px-1 rounded">{r.cron}</code> · {r.title}
                            </p>
                            <p className="text-mini mt-0.5 text-ink-mute">
                              上次：{r.last_run_status ? routineStatusLabel(r.last_run_status) : '从未触发'}
                              {r.last_run_reason ? `（${routineSkipLabel(r.last_run_reason)}）` : ''}
                            </p>
                          </div>
                          <div className="flex items-center gap-1 flex-shrink-0">
                            <button onClick={() => void runRoutineNow(r)} disabled={r.enabled !== 1} title="立刻跑一次（仍不叠单）" className="text-xs px-2 py-1 rounded bg-ok text-paper hover:bg-ok disabled:opacity-50">立刻跑</button>
                            <button onClick={() => void toggleRoutine(r)} className="text-xs px-2 py-1 rounded bg-paper hover:bg-line">{r.enabled === 1 ? '停用' : '启用'}</button>
                            <button aria-label="删除例行（历史任务保留）" onClick={() => void removeRoutine(r)} className="p-1.5 hover:bg-bad-soft rounded" title="删除例行（历史任务保留）"><Trash2 className="w-4 h-4 text-bad" /></button>
                          </div>
                        </div>
                      </div>
                    ))}
                  </div>
                )}

                {routineSuggestions.length > 0 && (
                  <div className="mt-3 rounded-control border border-accent/15 bg-accent-soft/50 p-2.5">
                    <p className="text-mini text-accent mb-1">近 90 天有同类任务反复出现——设为例行？（只建议，不自动建）</p>
                    <div className="space-y-1">
                      {routineSuggestions.map((s) => (
                        <div key={`${s.project_id}:${s.title}`} className="flex items-center justify-between gap-2 text-sub">
                          <span className="truncate">{s.title} · {s.runs} 次 · 最近 {s.last_run_at?.slice(0, 10)}</span>
                          <button
                            onClick={() => openRoutine({ projectId: s.project_id, name: s.title.slice(0, 20), title: s.title, cron: '0 9 * * 1' })}
                            className="text-mini px-2 py-0.5 rounded border border-accent/25 text-accent hover:bg-accent-soft"
                          >设为例行</button>
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </Section>

              <Section padded={false} className="p-4">
                <h4 className="text-sm font-semibold mb-2">经验（复盘可迁移教训优先；采纳后注入，晋升后并入岗位四段）</h4>
                {/* zx_20261126_2 B1「升」：沉淀队列——把"已采纳但没进岗位本体"的积压一次看清并批量收成。
                    逐条仍走同一个晋升口；去重/段满/超长/已晋升逐条如实拒，不整体回滚。 */}
                {promotionQueue.length > 0 && (
                  <div className="mb-3 rounded-control border border-accent/25 bg-accent-soft/40 px-3 py-2">
                    <div className="flex items-center gap-2 flex-wrap text-mini text-ink-soft">
                      <span className="font-medium">沉淀队列：{promotionQueue.length} 条可晋升</span>
                      {promotionQueue.some((l) => l.promoteSuggested) && (
                        <span className="text-accent">（其中建议晋升 {promotionQueue.filter((l) => l.promoteSuggested).length} 条）</span>
                      )}
                      <span className="text-ink-mute">· 按“真被任务用上”的次数排序</span>
                      <span className="ml-auto flex items-center gap-1">
                        <button
                          onClick={() => setPromoSelected(promoSelected.length === promotionQueue.length ? [] : promotionQueue.map((l) => l.id))}
                          className="px-2 py-0.5 border rounded bg-surface hover:bg-paper"
                        >{promoSelected.length === promotionQueue.length ? '全不选' : '全选'}</button>
                        <span className="text-ink-mute">晋升到</span>
                        {(['rules', 'skills', 'knowledge'] as const).map((t) => (
                          <button key={t} onClick={() => setPromoTarget(t)}
                            className={`px-1.5 py-0.5 border rounded ${promoTarget === t ? 'bg-accent text-paper border-accent' : 'bg-surface text-ink-soft hover:bg-paper'}`}
                          >{POSITION_PROMOTE_TARGET_LABEL[t]}</button>
                        ))}
                        <button
                          onClick={() => void promoteSelected()}
                          disabled={promoBusy || promoSelected.length === 0}
                          className="px-2 py-0.5 rounded bg-accent text-paper disabled:opacity-50 hover:bg-accent/90"
                        >{promoBusy ? '晋升中…' : `晋升选中（${promoSelected.length}）`}</button>
                      </span>
                    </div>
                    {promoFailed.length > 0 && (
                      <ul className="mt-1.5 space-y-0.5 text-mini text-warn">
                        {promoFailed.slice(0, 5).map((f) => <li key={f.id}>未晋升：{f.message}</li>)}
                        {promoFailed.length > 5 && <li className="text-ink-mute">另有 {promoFailed.length - 5} 条未列出</li>}
                      </ul>
                    )}
                  </div>
                )}
                {detail.lessons.length === 0 ? (
                  <p className="text-xs text-ink-mute">暂无经验候选——指派岗位的任务完成且验收通过后，这里会出现待审候选。</p>
                ) : (
                  <div className="space-y-2">
                    {detail.lessons.map((l) => (
                      <div key={l.id} className={`rounded-control border p-3 ${l.status === 'pending' ? 'border-warn/30 bg-warn-soft' : 'bg-paper'}`}>
                        <div className="flex items-start justify-between gap-3">
                          <div className="min-w-0">
                            {editingLesson?.id === l.id ? (
                              <div className="space-y-1">
                                <textarea value={editingLesson.content} onChange={(e) => setEditingLesson({ ...editingLesson, content: e.target.value })} rows={4} className="w-full px-2 py-1 border rounded text-sm" />
                                <div className="flex items-center gap-2 text-mini text-ink-mute">
                                  <span className={editingLesson.content.trim().length > 200 ? 'text-warn' : ''}>{editingLesson.content.trim().length} 字{editingLesson.content.trim().length > 200 ? '（晋升需 ≤200）' : ''}</span>
                                  <button onClick={() => void saveLessonEdit()} className="px-2 py-0.5 bg-accent text-paper rounded text-xs">保存</button>
                                  <button onClick={() => setEditingLesson(null)} className="px-2 py-0.5 border rounded text-xs">取消</button>
                                </div>
                              </div>
                            ) : (
                              <p className="text-sm whitespace-pre-wrap">{l.content}</p>
                            )}
                            {!editingLesson && l.content.trim().length > 200 && !l.promotedTo && (
                              <p className="text-mini text-warn mt-1">当前 {l.content.trim().length} 字，超过晋升单条上限 200 字——先「编辑」缩短。</p>
                            )}
                            {/* zx_20261115_1 M2「用」：经验**真被任务用上**的次数与晋升建议。
                                次数取自注入账（不是"选进候选"）；建议只是建议，采纳与晋升仍须人点。 */}
                            {l.injectedCount > 0 && (
                              <p className="text-mini text-ink-mute mt-1">
                                已被 {l.injectedCount} 个任务用上
                                {l.crossProjectCount > 1 && `，跨 ${l.crossProjectCount} 个项目（可迁移的直接证据）`}
                              </p>
                            )}
                            {l.promoteSuggested && (
                              <p className="text-mini text-accent mt-0.5">已反复用上，建议晋升到「规范/技能/知识」——仍由你决定。</p>
                            )}
                            <div className="flex items-center gap-1.5 flex-wrap mt-1">
                              <span className={`text-micro px-1.5 py-0.5 rounded ${l.source === 'retrospective' ? 'bg-accent-soft text-accent' : 'bg-paper text-ink-mute'}`}>
                                {(POSITION_LESSON_SOURCE_LABEL as Record<string, string>)[l.source] ?? l.source}
                              </span>
                              {!l.reusable && <span className="text-micro px-1.5 py-0.5 rounded bg-warn-soft text-warn" title="项目摘要或复盘判定不可复用——只留档，不注入、不可晋升">不可迁移</span>}
                              {l.origin === 'imported' && <span className="text-micro px-1.5 py-0.5 rounded bg-accent-soft text-accent">导入候选</span>}
                              {l.freshness && (
                                <span className={`text-micro px-1.5 py-0.5 rounded ${LESSON_FRESHNESS_CLASS[l.freshness] ?? 'bg-paper text-ink-soft'}`} title="时效：证据时刻距今天数（90/180 天档）">
                                  {LESSON_FRESHNESS_LABEL[l.freshness] ?? l.freshness}
                                </span>
                              )}
                              {l.retireSuggested && <span className="text-micro px-1.5 py-0.5 rounded bg-warn-soft text-warn" title="长期未用上且从未跨项目——建议人工复核或退休">建议复核/退休</span>}
                              {l.needsVerify && <span className="text-micro px-1.5 py-0.5 rounded bg-accent-soft text-accent" title="未在本机任务上验证（导入或项目知识桥接）">待复验</span>}
                              <span className="text-mini text-ink-mute">
                                {/* zx_20261115_1 M3：删任务/删项目后如实说"已删除"，不显示裸 id 假装还在。 */}
                                来源：{l.taskTitle || (l.taskId ? '任务已删除' : '任务')} · {l.projectName || (l.projectId ? '项目已删除' : '项目')} · {l.createdAt}
                              </span>
                            </div>
                          </div>
                          {l.status === 'pending' ? (
                            <div className="flex items-center gap-1.5 flex-shrink-0">
                              <button onClick={() => setEditingLesson({ id: l.id, content: l.content })} className="px-2 py-1 border rounded text-xs hover:bg-paper">编辑</button>
                              <button onClick={() => void decideLesson(l.id, 'accepted')} className="flex items-center gap-1 px-2 py-1 bg-ok text-paper rounded text-xs hover:bg-ok"><Check className="w-3 h-3" />采纳</button>
                              <button aria-label="关闭" onClick={() => void decideLesson(l.id, 'rejected')} className="px-2 py-1 border rounded text-xs hover:bg-paper"><X className="w-3 h-3" /></button>
                            </div>
                          ) : l.status === 'accepted' ? (
                            l.promotedTo ? (
                              <div className="flex items-center gap-1.5 flex-shrink-0">
                                <span className="text-micro px-1.5 py-0.5 rounded bg-ok-soft text-ok">
                                  已晋升：{(POSITION_PROMOTE_TARGET_LABEL as Record<string, string>)[l.promotedTo] ?? l.promotedTo}
                                </span>
                                <button onClick={() => void unpromoteLesson(l.id)} className="px-2 py-1 border rounded text-xs hover:bg-paper">撤回晋升</button>
                              </div>
                            ) : l.reusable ? (
                              <div className="flex items-center gap-1 flex-shrink-0">
                                <label className="flex items-center gap-0.5 text-micro text-ink-mute cursor-pointer" title="加入上方沉淀队列的批量晋升">
                                  <input
                                    type="checkbox"
                                    checked={promoSelected.includes(l.id)}
                                    onChange={(e) => setPromoSelected((prev) => e.target.checked ? [...prev, l.id] : prev.filter((x) => x !== l.id))}
                                  />选
                                </label>
                                <button onClick={() => setEditingLesson({ id: l.id, content: l.content })} className="px-2 py-1 border rounded text-xs hover:bg-paper">编辑</button>
                                <span className="text-micro text-ink-mute">晋升到</span>
                                {(['rules', 'skills', 'knowledge'] as const).map((t) => (
                                  <button key={t} onClick={() => void promoteLesson(l.id, t)} className="px-1.5 py-1 border rounded text-micro text-ink-soft hover:bg-paper">
                                    {POSITION_PROMOTE_TARGET_LABEL[t]}
                                  </button>
                                ))}
                                {l.needsVerify && (
                                  <button onClick={() => void lessonLifecycle(l.id, 'verify')} className="px-2 py-1 border rounded text-xs hover:bg-paper">标记已验证</button>
                                )}
                                {l.retireSuggested && !l.retiredAt && (
                                  <button onClick={() => void lessonLifecycle(l.id, 'retire', { reason: '长期未用上，人工复核后退休' })} className="px-2 py-1 border rounded text-xs hover:bg-paper">退休</button>
                                )}
                              </div>
                            ) : (
                              <span className="text-micro px-1.5 py-0.5 rounded bg-line text-ink-mute flex-shrink-0">已采纳·不可迁移</span>
                            )
                          ) : (
                            <span className="text-micro px-1.5 py-0.5 rounded bg-line text-ink-mute flex-shrink-0">已拒绝</span>
                          )}
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </Section>
            </div>
            {detailTab === 'skills' && (
              <div className="space-y-4">
                <Section padded={false} className="p-4">
                  <div className="flex items-center justify-between mb-2">
                    <h4 className="text-sm font-semibold">可调用技能</h4>
                    <span className="text-micro text-ink-mute">只有「已批准」会出现在任务的 list_skills，并可被 skill 工具调用</span>
                  </div>
                  {skillError && <p className="text-mini text-warn bg-warn-soft border border-warn/30 rounded px-2 py-1 mb-2">{skillError}</p>}
                  <div className="grid grid-cols-1 md:grid-cols-3 gap-2 mb-2">
                    <input value={skillForm.name} onChange={(e) => setSkillForm({ ...skillForm, name: e.target.value })} className={inputCls} placeholder="技能名（≤40 字）" />
                    <input value={skillForm.description} onChange={(e) => setSkillForm({ ...skillForm, description: e.target.value })} className={inputCls} placeholder="一句话说明" />
                    <button onClick={() => void createSkill()} disabled={skillSaving || !skillForm.name.trim() || !skillForm.steps.trim()} className="px-3 py-1.5 bg-accent text-paper rounded-control text-xs hover:bg-accent/90 disabled:opacity-50">沉淀为技能草案</button>
                  </div>
                  <textarea value={skillForm.steps} onChange={(e) => setSkillForm({ ...skillForm, steps: e.target.value })} rows={3} className={inputCls} placeholder="步骤（每行一步；批准后作为提示词型技能内容）" />
                  <div className="mt-3 space-y-1.5">
                    {skills.length === 0 ? (
                      <p className="text-xs text-ink-mute">暂无岗位技能。可从已采纳经验「沉淀为技能」，或在这里直接写一份草案。</p>
                    ) : skills.map((s) => (
                      <div key={s.id} className="flex items-start gap-2 rounded border px-2 py-1.5 text-xs">
                        <div className="flex-1 min-w-0">
                          <div className="flex items-center gap-1.5 flex-wrap">
                            <span className="font-medium">{s.name}</span>
                            <span className={`text-micro px-1.5 py-0.5 rounded ${s.status === 'approved' ? 'bg-ok-soft text-ok' : s.status === 'rejected' ? 'bg-line text-ink-mute' : 'bg-warn-soft text-warn'}`}>{POSITION_SKILL_STATUS_LABEL[s.status]}</span>
                            <span className="text-micro text-ink-mute">用过 {s.useCount} 次{s.lastUsedAt ? ` · 最近 ${s.lastUsedAt}` : ''}</span>
                            {(() => {
                              const f = skillFeedbackStats.find((x) => x.scope === 'position' && x.name === s.name);
                              return f && f.feedbackCount > 0
                                ? <span className="text-micro text-ink-mute">· 反馈提及 {f.feedbackCount} 次{f.lastFeedbackAt ? ` · 最近 ${f.lastFeedbackAt}` : ''}</span>
                                : null;
                            })()}
                          </div>
                          {s.description && <p className="text-ink-mute truncate" title={s.description}>{s.description}</p>}
                          <p className="text-micro text-ink-mute truncate" title={s.steps.join(' → ')}>{s.steps.join(' → ')}</p>
                        </div>
                        {s.status === 'draft' && (
                          <div className="flex items-center gap-1 flex-shrink-0">
                            <button onClick={() => void decideSkill(s.id, 'approved')} className="px-2 py-1 bg-ok text-paper rounded text-mini hover:bg-ok">批准</button>
                            <button onClick={() => void decideSkill(s.id, 'rejected')} className="px-2 py-1 border rounded text-mini hover:bg-paper">拒绝</button>
                          </div>
                        )}
                      </div>
                    ))}
                  </div>
                </Section>
                <Section padded={false} className="p-4">
                  <h4 className="text-sm font-semibold mb-1">经验生命周期</h4>
                  <p className="text-mini text-ink-mute mb-2">
                    口径：≥{90} 天未复验/未成功使用为「老化」，≥{180} 天为「待复验」；退役/被替代不再注入与晋升。机器不替人改写已采纳内容。
                  </p>
                  {profile && (
                    <div className="text-mini bg-paper border rounded px-2 py-1 mb-2 flex flex-wrap gap-x-3">
                      <span>待复验 {profile.lessons.stale}</span>
                      <span>未验证 {profile.lessons.unverified}</span>
                      <span>已替代 {profile.lessons.superseded}</span>
                      <span>已退役 {profile.lessons.retired}</span>
                      <span>可调用技能 {profile.skills.approved}（草案 {profile.skills.draft}）</span>
                    </div>
                  )}
                  {detail.lessons.filter((l) => l.status === 'accepted').length === 0 ? (
                    <p className="text-xs text-ink-mute">还没有已采纳经验。先去「概览」采纳候选。</p>
                  ) : detail.lessons.filter((l) => l.status === 'accepted').map((l) => (
                    <div key={l.id} className="rounded border px-2 py-1.5 mb-1.5 text-xs">
                      <p className="text-ink">{l.content}</p>
                      <div className="flex items-center gap-1.5 flex-wrap mt-1 text-micro text-ink-mute">
                        {l.appliesTo ? <span className="px-1.5 py-0.5 rounded bg-accent-soft text-accent">适用：{l.appliesTo}</span> : <span>适用条件未标注</span>}
                        {l.retiredAt && <span className="px-1.5 py-0.5 rounded bg-line text-ink-soft">已退役{l.retireReason ? `：${l.retireReason}` : ''}</span>}
                        {l.supersededBy && <span className="px-1.5 py-0.5 rounded bg-warn-soft text-warn">已被替代</span>}
                        {!l.verifiedAt && <span className="px-1.5 py-0.5 rounded bg-warn-soft text-warn">未在本机验证</span>}
                        <button onClick={async () => {
                          const text = await promptDialog({ title: '适用条件', label: '≤200 字；空=清除', defaultValue: l.appliesTo || '', maxLength: 200 });
                          if (text !== null) void lessonLifecycle(l.id, 'applies', { appliesTo: text });
                        }} className="px-1.5 py-0.5 border rounded hover:bg-paper">适用条件</button>
                        <button onClick={() => void lessonLifecycle(l.id, 'verify')} className="px-1.5 py-0.5 border rounded hover:bg-paper">标记已验证</button>
                        <button onClick={async () => {
                          if (l.retiredAt) { void lessonLifecycle(l.id, 'unretire'); return; }
                          const reason = await promptDialog({ title: '退役该经验', label: '原因（≤200 字；空=无原因）', maxLength: 200 });
                          if (reason !== null) void lessonLifecycle(l.id, 'retire', { reason });
                        }} className="px-1.5 py-0.5 border rounded hover:bg-paper">{l.retiredAt ? '撤销退役' : '退役'}</button>
                        <button onClick={async () => {
                          if (l.supersededBy) { void lessonLifecycle(l.id, 'unsupersede'); return; }
                          const byId = await promptDialog({ title: '指定替代经验', label: '用哪条已采纳经验的 id 替代它？（可在「概览」经验列表的「来源」行核对）', maxLength: 60 });
                          if (byId && byId.trim()) void lessonLifecycle(l.id, 'supersede', { byId: byId.trim() });
                        }} className="px-1.5 py-0.5 border rounded hover:bg-paper">{l.supersededBy ? '撤销替代' : '标记被替代'}</button>
                        <button onClick={() => void addLessonAsSkill(l)} className="px-1.5 py-0.5 border rounded hover:bg-paper" title="生成技能草案；批准后才可调用">沉淀为技能</button>
                      </div>
                    </div>
                  ))}
                </Section>
              </div>
            )}
            </>
          )}
        </div>
      </div>

      {showCreate && (
        <div className="fixed inset-0 bg-black/30 flex items-center justify-center z-50" onClick={() => setShowCreate(false)}>
          <div className="bg-surface rounded-card shadow-lg p-5 w-full max-w-lg max-h-[85vh] overflow-y-auto" onClick={(e) => e.stopPropagation()}>
            <div className="flex items-center justify-between mb-3">
              <h3 className="text-lg font-bold">新建岗位</h3>
              <button aria-label="关闭" onClick={() => setShowCreate(false)} className="p-1 hover:bg-paper rounded"><X className="w-4 h-4" /></button>
            </div>
            <div className="space-y-3">
              <div><label className="block text-xs font-medium mb-1">名称 *</label><input value={createForm.name} onChange={(e) => setCreateForm({ ...createForm, name: e.target.value })} className={inputCls} placeholder="如 数据分析师" /></div>
              <div><label className="block text-xs font-medium mb-1">分类</label><input value={createForm.category} onChange={(e) => setCreateForm({ ...createForm, category: e.target.value })} className={inputCls} placeholder="custom" /></div>
              <div><label className="block text-xs font-medium mb-1">说明</label><textarea value={createForm.description} onChange={(e) => setCreateForm({ ...createForm, description: e.target.value })} rows={2} className={inputCls} /></div>
              <div><label className="block text-xs font-medium mb-1">规范（每行一条）</label><textarea value={createForm.rules} onChange={(e) => setCreateForm({ ...createForm, rules: e.target.value })} rows={3} className={inputCls} /></div>
              <div><label className="block text-xs font-medium mb-1">技能（每行一条）</label><textarea value={createForm.skills} onChange={(e) => setCreateForm({ ...createForm, skills: e.target.value })} rows={3} className={inputCls} /></div>
              <div><label className="block text-xs font-medium mb-1">知识（每行一条）</label><textarea value={createForm.knowledge} onChange={(e) => setCreateForm({ ...createForm, knowledge: e.target.value })} rows={2} className={inputCls} /></div>
            </div>
            <div className="flex justify-end gap-2 mt-5">
              <button onClick={() => setShowCreate(false)} className="px-4 py-2 border rounded-control text-sm hover:bg-paper">取消</button>
              <button onClick={() => void create()} disabled={saving || !createForm.name.trim()} className="px-4 py-2 bg-accent text-paper rounded-control text-sm hover:bg-accent/90 disabled:opacity-50">{saving ? '创建中…' : '创建'}</button>
            </div>
          </div>
        </div>
      )}

      {showRoutine && detail && (
        <div className="fixed inset-0 bg-black/30 flex items-center justify-center z-50" onClick={() => setShowRoutine(false)}>
          <div className="bg-surface rounded-card shadow-lg p-5 w-full max-w-lg max-h-[85vh] overflow-y-auto" onClick={(e) => e.stopPropagation()}>
            <div className="flex items-center justify-between mb-3">
              <h3 className="text-lg font-bold">新建例行</h3>
              <button aria-label="关闭" onClick={() => setShowRoutine(false)} className="p-1 hover:bg-paper rounded"><X className="w-4 h-4" /></button>
            </div>
            <p className="text-xs text-ink-mute mb-3">到点自动建一条普通任务（岗位固定为「{detail.position.name}」）；上一单没结束就跳过并留痕，不叠单。</p>
            <div className="space-y-3">
              <div>
                <label className="block text-xs font-medium mb-1">项目 *（只列该岗位已启用的项目）</label>
                <select value={routineForm.projectId} onChange={(e) => setRoutineForm({ ...routineForm, projectId: e.target.value })} className={inputCls}>
                  {dispatchProjects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
                </select>
              </div>
              <div><label className="block text-xs font-medium mb-1">例行名称 *（本岗位内唯一）</label><input value={routineForm.name} onChange={(e) => setRoutineForm({ ...routineForm, name: e.target.value })} className={inputCls} placeholder="如 每周报销审核" /></div>
              <div>
                <label className="block text-xs font-medium mb-1">触发（cron）*</label>
                <div className="flex flex-wrap gap-1 mb-1">
                  {[
                    ['每天 9:00', '0 9 * * *'],
                    ['每周一 9:00', '0 9 * * 1'],
                    ['每月 1 日 9:00', '0 9 1 * *'],
                  ].map(([label, expr]) => (
                    <button key={expr} type="button" onClick={() => setRoutineForm({ ...routineForm, cron: expr })} className="text-mini px-2 py-0.5 rounded border hover:bg-paper">{label}</button>
                  ))}
                </div>
                <input value={routineForm.cron} onChange={(e) => setRoutineForm({ ...routineForm, cron: e.target.value })} className={inputCls} placeholder="0 9 * * 1" />
                <p className="text-micro text-ink-mute mt-1">分 时 日 月 周；多条用换行或分号分隔。到期由调度器触发。</p>
              </div>
              <div><label className="block text-xs font-medium mb-1">任务标题 *</label><input value={routineForm.title} onChange={(e) => setRoutineForm({ ...routineForm, title: e.target.value })} className={inputCls} placeholder="审核销售部本周报销单" /></div>
              <div><label className="block text-xs font-medium mb-1">描述</label><textarea value={routineForm.description} onChange={(e) => setRoutineForm({ ...routineForm, description: e.target.value })} rows={3} className={inputCls} placeholder="背景、范围、约束" /></div>
              <div><label className="block text-xs font-medium mb-1">验收标准</label><textarea value={routineForm.acceptance} onChange={(e) => setRoutineForm({ ...routineForm, acceptance: e.target.value })} rows={2} className={inputCls} placeholder="可核对的一条条判据" /></div>
            </div>
            {error && <p className="text-bad text-xs mt-3">错误：{error}</p>}
            <div className="flex justify-end gap-2 mt-5">
              <button onClick={() => setShowRoutine(false)} className="px-4 py-2 border rounded-control text-sm hover:bg-paper">取消</button>
              <button onClick={() => void submitRoutine()} disabled={routineSaving || !routineForm.name.trim() || !routineForm.title.trim() || !routineForm.projectId} className="px-4 py-2 bg-accent text-paper rounded-control text-sm hover:bg-accent/90 disabled:opacity-50">{routineSaving ? '创建中…' : '创建'}</button>
            </div>
          </div>
        </div>
      )}

      {showDispatch && detail && (
        <div className="fixed inset-0 bg-black/30 flex items-center justify-center z-50" onClick={() => setShowDispatch(false)}>
          <div className="bg-surface rounded-card shadow-lg p-5 w-full max-w-lg max-h-[85vh] overflow-y-auto" onClick={(e) => e.stopPropagation()}>
            <div className="flex items-center justify-between mb-3">
              <h3 className="text-lg font-bold">派活</h3>
              <button aria-label="关闭" onClick={() => setShowDispatch(false)} className="p-1 hover:bg-paper rounded"><X className="w-4 h-4" /></button>
            </div>
            <p className="text-xs text-ink-mute mb-3">岗位固定为「{detail.position.name}」——建成普通任务，复用既有拆解 / 调度 / 验收流程；执行时注入该岗位的说明 / 规范 / 技能 / 知识与已采纳经验（≤1200 字）。</p>
            <div className="space-y-3">
              <div>
                <label className="block text-xs font-medium mb-1">项目 *</label>
                <select value={dispatchForm.projectId} onChange={(e) => setDispatchForm({ ...dispatchForm, projectId: e.target.value })} className={inputCls}>
                  {dispatchProjects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
                </select>
              </div>
              <div><label className="block text-xs font-medium mb-1">标题 *</label><input value={dispatchForm.title} onChange={(e) => setDispatchForm({ ...dispatchForm, title: e.target.value })} className={inputCls} placeholder="要做的事" /></div>
              <div><label className="block text-xs font-medium mb-1">描述</label><textarea value={dispatchForm.description} onChange={(e) => setDispatchForm({ ...dispatchForm, description: e.target.value })} rows={3} className={inputCls} placeholder="背景、范围、约束" /></div>
              <div><label className="block text-xs font-medium mb-1">验收标准</label><textarea value={dispatchForm.acceptance} onChange={(e) => setDispatchForm({ ...dispatchForm, acceptance: e.target.value })} rows={3} className={inputCls} placeholder="可核对的一条条判据" /></div>
            </div>
            {error && <p className="text-bad text-xs mt-3">错误：{error}</p>}
            <div className="flex justify-end gap-2 mt-5">
              <button onClick={() => setShowDispatch(false)} className="px-4 py-2 border rounded-control text-sm hover:bg-paper">取消</button>
              <button onClick={() => void submitDispatch()} disabled={dispatching || !dispatchForm.title.trim() || !dispatchForm.projectId} className="px-4 py-2 bg-ok text-paper rounded-control text-sm hover:bg-ok disabled:opacity-50">{dispatching ? '创建中…' : '创建并打开'}</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
