import { defaultModelHealth } from '../lib/model-default-health';
import { PageHeader } from '../components/ui';
// zx_20261128_3 P2（UI-3）：卡片/分段统一走共用原语。
import { Section } from '../components/ui/Card';
import { useState, useEffect, type ReactNode } from 'react';
import { confirmDialog } from '../lib/dialog';
import { ansProxy, invoke, projects as projectsApi } from '../lib/ipc';
// zx_20261124_1「准·常」：模型配置建议——事件驱动刷新（扫码/接受/忽略后即刷）。
import { useLiveQuery } from '../lib/useLiveQuery';
import { parseCapabilities } from '../lib/model-caps';
// zx_20261107_1 B9: 成本/token 展示与全站同尺（币种真源仍待 B6 从推荐目录取）
import { formatMoney, formatTokens } from '../lib/format';
// zx_20261011_5: 端点增删改后作废首启缓存——否则"配好模型"后首启判据/首屏 banner 仍按旧态（缺模型）拦人/提示。
import { invalidateNeedsSetup } from '../lib/firstRun';
// zx_20261108_1 B5：动作路径的可见结果——删除/切换/测试/指南失败不再静默吞掉。
import { ActionFeedback, useActionFeedback, messageOf } from '../lib/action-feedback';
import { Cpu, RefreshCw, Plus, Trash2, Link, Pencil, ChevronRight, ChevronDown, Lightbulb, X, Scale } from 'lucide-react';
// zx_20261111_3「显」：第一行的唯一真源在 main 纯模块；"能不能跑"的判据复用 `model-availability`
//   （`hasChat` = 有可用端点且能力含 chat——首启判据用的同一把尺，不在这里另判一次）。
import NextActionBar from '../components/NextActionBar';
import { nextActionForModels, type NextActionId } from '../../../src/main/core/next-action.js';
import { deriveModelAvailability } from '../../../src/main/core/model-availability.js';
// zx_20261112_1 B4「诊」：单模型徽标的唯一真源在 `lib/model-availability`（五因一字不差地说清）；
//   测试结果的一句话文案在 `lib/probe-models`（成功带延迟、失败带原因）。
import { describeModelAvailability } from '../lib/model-availability';
import { endpointTestLine } from '../lib/probe-models';
// zx_20261122_1 M2「省·实」：模型实绩的形状取 main 真源（仅类型，打包期擦除）。
import type { ModelPerfView, NodeModelPerfView } from '../../../src/main/core/model-performance.js';

interface ModelStats { call_count?: number; success_rate?: number | null; avg_latency_ms?: number | null; total_cost?: number; total_tokens?: number; }
interface Model { id: string; name: string; provider_id?: string; provider_name?: string; capabilities?: string; context_window?: number; max_output_tokens?: number; input_price_per_1k?: number; output_price_per_1k?: number; enabled?: number; status?: string; description?: string; source?: string; has_endpoint?: boolean; available?: boolean; endpoint_count?: number; stats?: ModelStats; quality_score?: number | null; }
interface Provider { id: string; name: string; base_url?: string; enabled?: number; status?: string; available?: boolean; available_models?: number; stats?: ModelStats; /** zx_20261107_1 B6: 币种真源（ANS `/providers` 由推荐目录 `provider_currency` 派生；自建 provider 为 null）。 */ currency?: string | null; }
interface Endpoint { id: string; url?: string; priority?: number; weight?: number; status?: string; api_key?: string; health_status?: string; last_latency_ms?: number; health_check_at?: string; }
interface EpTestResult { success: boolean; latency_ms: number; error: string | null; at: string; }
/** zx_20261107_1 B6: ANS `/models/recommended` 的**真实信封**——元数据是 `data` 的兄弟键，故经 `getRaw` 取。 */
interface RecUseCase { scenario: string; primary: string; fallback?: string; note?: string; }
interface RecEnvelope { data?: Array<Record<string, unknown>>; use_cases?: RecUseCase[]; provider_currency?: Record<string, string>; }
/** zx_20261125_1 批4「域」：建议范围页签——与 main `MODEL_ADVISOR_SCOPES` 同值、同次序。 */
type AdvisorScopeTab = 'all' | 'cn' | 'global' | 'local';
const ADVISOR_SCOPE_TABS: Array<{ id: AdvisorScopeTab; label: string }> = [
  { id: 'all', label: '全部' },
  { id: 'cn', label: '中国' },
  { id: 'global', label: '全球' },
  { id: 'local', label: '本地' },
];
const ADVISOR_SETTING_SCOPE = 'model.advisor_scope';
/** zx_20261124_1：模型配置建议（main 台账的渲染形状；类型只用于本页，擦除）。 */
interface AdviceItem {
  id: string;
  kind: 'add_endpoint' | 'set_priority' | 'set_weight' | 'enable_model' | 'enable_provider' | 'info';
  provider_id: string;
  /** 批4：main 读台账时按 provider_id 重算后下发（四值，含 unknown）。旧数据可能缺 ⇒ 视作 unknown。 */
  provider_scope?: 'cn' | 'global' | 'local' | 'unknown';
  model_id: string;
  endpoint_id: string;
  current: Record<string, unknown>;
  proposed: Record<string, unknown>;
  reason: string;
  apply_mode: 'auto' | 'needs_key' | 'info';
  status: string;
}
interface AdviceSnapshot { items: AdviceItem[]; lastScan: string; lastError: string; enabled: boolean; }
const ADVICE_KIND_LABEL: Record<AdviceItem['kind'], string> = {
  add_endpoint: '建议加端点',
  set_priority: '调整优先级',
  set_weight: '调整权重',
  enable_model: '建议启用',
  enable_provider: '建议启用供应商',
  info: '说明',
};
function fmtAdviceValue(v: Record<string, unknown>): string {
  const keys = Object.keys(v);
  if (keys.length === 0) return '—';
  return keys.map((k) => `${k}=${String(v[k])}`).join(' · ');
}

// ── 词表**单源**（zx_20260929 M6-3）────────────────────────────────────────────
// 本页此前**手抄三份**镜像（`CAPABILITIES` / `PROVIDER_CAP_HINTS` / `MODEL_NAME_HINTS`），
// 与真源 `packages/shared-types/src/models.ts` **已经互相漂开**——`deepseek-r1` 是否带
// `function-calling`、`gpt-4o` 的正则、泛化 `qwen`/`deepseek`/`llama` 规则**只有这边有**；
// 更麻烦的是真源那份当时**无任何生产读者**（只在册、不在路）：本机真库里的
// `qwen3.5:9b` / `qwen3-omni-flash` / `deepseek-v4-*` **只有这边的手抄泛化规则兜得住**。
// 故改为**直引真源**（renderer 可跨 root import 纯模块，`zx_20260916_3` E-1 已有先例），
// 三份手抄表**全部删除**，并把真源此前只被手抄表用到的 `mistral` / 泛化规则**并回真源**。
import {
  MODEL_CAPABILITY_META,
  MODEL_NAME_CAPABILITY_HINTS,
  PROVIDER_CAPABILITY_HINTS,
} from '../../../../../packages/shared-types/src/models.js';

// 展示序：core → advanced → specialized（同 `MODEL_CAPABILITY_META.category`；`sort` 稳定，
// 同类内保持真源的键序）。旧表是手排的，故本页按钮/下拉的**次序会变**——文案一字未改。
const CATEGORY_ORDER = { core: 0, advanced: 1, specialized: 2 } as const;

const CAPABILITIES = (
  Object.entries(MODEL_CAPABILITY_META) as Array<[
    string,
    { label: string; description: string; category: keyof typeof CATEGORY_ORDER },
  ]>
)
  .sort((a, b) => CATEGORY_ORDER[a[1].category] - CATEGORY_ORDER[b[1].category])
  .map(([value, m]) => ({ value, label: m.label, desc: m.description }));

// zx_20261215_2 S5（同源约束加固）：能力值 → 中文标签的**唯一查表**，与上面 `CAPABILITIES` 同源
//   （`MODEL_CAPABILITY_META.label`）——S4 闭集扩 `ui`/`design` 后，新增两值的中文标签自动来自真源：
//   · `ui` → 「界面交互」
//   · `design` → 「视觉设计」
//   本页**不手抄第二份词表**。能力 chip 走这一个函数；表里没有的值如实回原值（不静默吞）。
const CAPABILITY_BY_VALUE: Record<string, { label: string; desc: string }> = Object.fromEntries(
  CAPABILITIES.map(c => [c.value, { label: c.label, desc: c.desc }]),
);
function capabilityLabel(value: string): string {
  return CAPABILITY_BY_VALUE[value]?.label ?? value;
}
function capabilityTitle(value: string): string {
  const m = CAPABILITY_BY_VALUE[value];
  return m?.desc ? `${value} · ${m.desc}` : value;
}

// 真源 `PROVIDER_CAPABILITY_HINTS` 与本表同名同义，直接改引（旧手抄表缺 `openrouter`）。
const PROVIDER_CAP_HINTS: Record<string, string[]> = PROVIDER_CAPABILITY_HINTS;

// 真源用 `add`/`remove`，本页用 `caps`；`remove` 见下方 `suggestedOf`。
const MODEL_NAME_HINTS: { pattern: RegExp; caps: string[]; remove?: string[]; tip: string }[] =
  MODEL_NAME_CAPABILITY_HINTS.map((h) => ({ pattern: h.pattern, caps: h.add, remove: h.remove, tip: h.tip }));

function formatContext(n: number | undefined): string {
  if (!n) return '—';
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(0)}K`;
  return String(n);
}
function parseContext(s: string): number {
  s = s.trim().toUpperCase();
  if (s.endsWith('M')) return Math.round(parseFloat(s) * 1_000_000);
  if (s.endsWith('K')) return Math.round(parseFloat(s) * 1_000);
  return parseInt(s) || 0;
}
/**
 * zx_20261112_1 B4「诊」：模型徽标不再把"看不见的原因"压成最后一档——五因（已禁用/供应商已禁用/
 *   待配置端点/缺 chat 能力/未知）由 `describeModelAvailability` 一处判，本页只补"所属供应商是否启用"
 *   这一行上下文。`available` 缺失（旧 ANS 未返回）如实显示「未返回钥匙状态」，不当成"可用"。
 */
function availabilityOf(m: Model, providers: Provider[], opts?: { requireChat?: boolean }) {
  return describeModelAvailability({
    enabled: m.enabled,
    available: m.available,
    has_endpoint: m.has_endpoint,
    capabilities: m.capabilities,
    providerEnabled: providers.find((p) => p.id === m.provider_id)?.enabled ?? null,
    // zx_20261113_2 M5：默认**不**要求 chat——「配置可用」与「可跑 chat 任务」是两把尺。
    //   只有显式问"能不能跑任务"（筛选 `task-capable`）时才要求 chat。
    requireChat: opts?.requireChat ?? false,
  });
}
/** C2: 供应商可用性状态徽标——已禁用/无可用模型/可用 */
function providerStatusBadge(p: Provider): { label: string; cls: string } {
  if (p.enabled === 0) return { label: '已禁用', cls: 'bg-paper text-ink-mute' };
  if (!p.available_models || p.available_models === 0) return { label: '无可用模型', cls: 'bg-warn-soft text-warn' };
  return { label: '可用', cls: 'bg-ok-soft text-ok' };
}
/**
 * C1: 使用统计展示文案（无数据返回空串则 UI 不显示）。
 * zx_20261107_1 B6: 成本**必须带真实币种**——此前省略币种 ⇒ 落到 `formatMoney` 的 CNY 缺省，
 *   于是 USD 供应商的成本也印 ¥（G8 的 ¥ 写死病）。币种未知（自建 provider）显式传 `null` ⇒ 不印符号。
 */
function fmtStats(s?: ModelStats, currency?: string | null): string {
  if (!s || !(s.call_count ?? 0)) return '';
  const parts = [`${s.call_count} 次调用`];
  if (s.success_rate != null) parts.push(`成功率 ${(s.success_rate * 100).toFixed(0)}%`);
  if (s.avg_latency_ms) parts.push(`均延迟 ${s.avg_latency_ms}ms`);
  if ((s.total_cost ?? 0) > 0) parts.push(`成本 ${formatMoney(s.total_cost, { digits: 4, currency })}`);
  if (s.total_tokens) parts.push(`${formatTokens(s.total_tokens)} tokens`);
  return parts.join(' · ');
}
/** C2: 模型质量分徽标（0-100 色阶；null 无使用数据不显示） */
function qualityBadge(q?: number | null): { label: string; cls: string } | null {
  if (q == null) return null;
  const cls = q >= 80 ? 'bg-ok-soft text-ok' : q >= 60 ? 'bg-ok-soft text-ok' : q >= 40 ? 'bg-warn-soft text-warn' : 'bg-bad-soft text-bad';
  return { label: `质量分 ${q}`, cls };
}

export default function ModelsPage() {
  // zx_20261108_1 B5：动作失败可见（含原因），不再用 `alert`/空 catch 把失败咽掉。
  const fb = useActionFeedback();
  const [tab, setTab] = useState<'providers' | 'models'>('providers');
  const [providers, setProviders] = useState<Provider[]>([]);
  const [models, setModels] = useState<Model[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [showAdd, setShowAdd] = useState(false);
  const [editItem, setEditItem] = useState<Provider | Model | null>(null);
  const [eps, setEps] = useState<Endpoint[]>([]);
  const [epsModelId, setEpsModelId] = useState<string | null>(null);
  const [showEpForm, setShowEpForm] = useState(false);
  const [editEp, setEditEp] = useState<Endpoint | null>(null);
  const [recommended, setRecommended] = useState<RecEnvelope | null>(null);
  // zx_20261107_1 B6: 全局默认模型（`wa_settings['model.default_model']`；空串 = 未指定 ⇒ 自动选型）。
  const [defaultModel, setDefaultModel] = useState('');
  // zx_20261122_1 M2「省·实」：本机模型实绩（只读派生；不新增表）。
  const [perf, setPerf] = useState<ModelPerfView | null>(null);
  const [perfLoading, setPerfLoading] = useState(false);
  const [perfErr, setPerfErr] = useState('');
  // zx_20261122_3 M7「实」：跨机实绩（按节点；只读，无远端 metrics 就如实空态）。
  const [nodePerf, setNodePerf] = useState<NodeModelPerfView | null>(null);
  const [nodePerfErr, setNodePerfErr] = useState('');
  const [perfProjectId, setPerfProjectId] = useState('');
  const [projList, setProjList] = useState<Array<{ id: string; name: string }>>([]);
  // zx_20261124_1「准·常」：模型配置建议（只读台账；接受后才改 ANS）。
  const adviceQ = useLiveQuery<AdviceSnapshot>(
    () => invoke<AdviceSnapshot>('models:advice'),
    [],
    { liveTypes: ['model.advisor.changed'], staleAfterMs: 120_000 },
  );
  const [adviceBusy, setAdviceBusy] = useState('');
  // 批4：默认**收起**（折叠态只在本页，不持久化）；范围页签持久化到 DB。
  const [advisorOpen, setAdvisorOpen] = useState(false);
  const [advisorScope, setAdvisorScope] = useState<AdvisorScopeTab>('all');
  const [adviceKeyFor, setAdviceKeyFor] = useState('');
  const [adviceKey, setAdviceKey] = useState('');
  const [providerGuides, setProviderGuides] = useState<Record<string, Record<string, unknown>>>({});
  const [expandedGuide, setExpandedGuide] = useState<string | null>(null);
  // DataTable 排序
  const [sortBy, setSortBy] = useState<'name' | 'price' | 'context' | 'status'>('name');
  const [sortAsc, setSortAsc] = useState(true);
  // C3 (2026-09-01): 供应商/模型筛选条件（状态/供应商/能力/是否有端点，可组合）
  const [filter, setFilter] = useState<{ status: string; provider: string; cap: string; hasEp: string }>({ status: 'all', provider: '', cap: '', hasEp: 'all' });
  // C4 (2026-09-03): 模型对比——勾选 2-4 个模型并排对比（能力/上下文/价格/质量分/使用统计）
  const [compareSel, setCompareSel] = useState<string[]>([]);
  const toggleCompare = (id: string) => setCompareSel(prev => prev.includes(id) ? prev.filter(x => x !== id) : (prev.length >= 4 ? prev : [...prev, id]));

  useEffect(() => { loadData(); }, [tab]);
  async function loadData() {
    setLoading(true); setError('');
    try {
      // zx_20261111_3「显」：两个 tab 都取模型目录——第一行要回答"本机到底有没有能跑的对话模型"，
      //   在供应商 tab 上拿不到模型时只能沉默（而沉默会被读成"没事"）。
      const [p, m] = [await ansProxy.get<Provider[]>('/api/v1/models/providers'), await ansProxy.get<Model[]>('/api/v1/models')];
      setProviders(p as Provider[]);
      setModels(m as Model[]);
      // zx_20261107_1 B6: 用 `getRaw` 取完整信封——`get` 会剥掉 `data` 之外的 `use_cases`，场景速查因此永空白（G8）。
      try { const rm = await ansProxy.getRaw<RecEnvelope>('/api/v1/models/recommended'); setRecommended(rm); } catch {}
    } catch (e) { setError((e as Error).message); }
    try { const dm = await invoke<string | null>('settings:get', 'model.default_model'); setDefaultModel(dm || ''); } catch {}
    setLoading(false);
  }
  // zx_20261122_1 M2：模型实绩（只读）——项目选择器变化时重取；失败如实上屏，不冒充「没有」。
  async function loadPerf(pid = perfProjectId): Promise<void> {
    setPerfLoading(true);
    setPerfErr('');
    try {
      const d = await invoke<ModelPerfView>('models:performance', { projectId: pid || undefined });
      setPerf(d);
    } catch (e) {
      setPerf(null);
      setPerfErr((e as Error)?.message || String(e));
    } finally {
      setPerfLoading(false);
    }
  }
  useEffect(() => { void loadPerf(); }, [perfProjectId]);
  useEffect(() => {
    void invoke<NodeModelPerfView>('models:nodePerformance')
      .then((d) => { setNodePerf(d); setNodePerfErr(''); })
      .catch((e) => { setNodePerf(null); setNodePerfErr((e as Error)?.message || String(e)); });
  }, []);
  useEffect(() => {
    projectsApi.list()
      .then((rows) => setProjList(rows.map((r) => ({ id: String(r.id ?? ''), name: String(r.name ?? r.id ?? '') })).filter((x) => x.id)))
      .catch(() => { /* 项目列表读不到 ⇒ 只显示全部；不影响实绩 */ });
  }, []);
  async function setProjectDefaultModel(model: string): Promise<void> {
    if (!perfProjectId) return;
    try {
      await projectsApi.modelOverride.set(perfProjectId, model);
      fb.ok(`项目默认模型已设为「${model}」`);
      void loadPerf();
    } catch (e) { fb.fail('「项目默认模型」未保存', e); }
  }

  /** 设/清全局默认模型（空串 ⇒ **删掉这一项**，回落自动选型）。与 `model-preference.ts` 的键逐字一致。 */
  async function setDefaultModelTo(name: string | null) {
    try {
      await invoke('settings:set', 'model.default_model', name || '');
      setDefaultModel(name || '');
      fb.ok(name ? `默认模型已设为「${name}」` : '已清除默认模型（回落自动选型）');
    } catch (e) { fb.fail('「默认模型」未保存', e); }
  }
  // zx_20261124_1「准·常」：手动复盘 / 接受 / 忽略 / 开关。
  //   接受才落地；缺 Key 的加端点先展开输入框，空 Key 由 main 如实拒绝。
  async function scanAdvice(): Promise<void> {
    setAdviceBusy('scan');
    try {
      await invoke('models:adviceScan');
      await adviceQ.reload();
      fb.ok('复盘完成');
    } catch (e) { fb.fail('复盘失败', e); }
    finally { setAdviceBusy(''); }
  }
  async function decideAdvice(item: AdviceItem, decision: 'accept' | 'dismiss'): Promise<void> {
    setAdviceBusy(item.id);
    try {
      await invoke('models:adviceDecide', { id: item.id, decision, apiKey: adviceKey });
      setAdviceKeyFor('');
      setAdviceKey('');
      await adviceQ.reload();
      fb.ok(decision === 'accept' ? '已按建议落地' : '已忽略');
    } catch (e) { fb.fail(decision === 'accept' ? '落地失败' : '忽略失败', e); }
    finally { setAdviceBusy(''); }
  }
  async function toggleAdvisor(on: boolean): Promise<void> {
    try {
      await invoke('settings:set', 'model.advisor_on', on ? 'true' : 'false');
      await adviceQ.reload();
    } catch (e) { fb.fail('「每日复盘」开关未保存', e); }
  }
  // 批4：范围选择写 DB（刷新/重开后保留）；折叠态**不**持久化。
  useEffect(() => {
    void invoke<string | null>('settings:get', ADVISOR_SETTING_SCOPE)
      .then((v) => { if (v && ADVISOR_SCOPE_TABS.some((t) => t.id === v)) setAdvisorScope(v as AdvisorScopeTab); })
      .catch(() => { /* 读不到 ⇒ 用「全部」，不拦页面 */ });
  }, []);
  async function setAdvisorScopeTo(s: AdvisorScopeTab): Promise<void> {
    setAdvisorScope(s);
    try { await invoke('settings:set', ADVISOR_SETTING_SCOPE, s); }
    catch (e) { fb.fail('「建议范围」未保存', e); }
  }

  async function handleDelete(type: string, id: string) {
    if (!(await confirmDialog({ title: '确定删除？' }))) return;
    try { await ansProxy.delete(`/api/v1/${type}/${id}`); loadData(); }
    catch (e) { fb.fail(type === 'providers' ? '「供应商」删除失败' : '「模型」删除失败', e); }
  }
  async function handleToggleProvider(id: string, enabled: boolean) {
    try { await ansProxy.put(`/api/v1/models/providers/${id}`, { enabled: enabled ? 1 : 0 }); loadData(); }
    catch (e) { fb.fail(`「供应商」${enabled ? '启用' : '禁用'}未生效`, e); }
  }
  async function handleToggleModel(id: string, enabled: boolean) {
    try { await ansProxy.put(`/api/v1/models/${id}`, { enabled: enabled ? 1 : 0 }); loadData(); }
    catch (e) { fb.fail(`「模型」${enabled ? '启用' : '禁用'}未生效`, e); }
  }
  async function loadEndpoints(modelId: string) {
    if (epsModelId === modelId) { setEpsModelId(null); setEps([]); return; }
    setEpsModelId(modelId); setEps([]);
    try { const d = await ansProxy.get<Endpoint[]>(`/api/v1/models/${modelId}/endpoints`); setEps(d as Endpoint[]); }
    catch (e) { fb.fail('「端点列表」加载失败', e); }
  }
  async function refreshEndpoints(modelId: string) {
    try { const d = await ansProxy.get<Endpoint[]>(`/api/v1/models/${modelId}/endpoints`); setEps(d as Endpoint[]); }
    catch (e) { fb.fail('「端点列表」刷新失败', e); }
  }
  async function handleDeleteEp(id: string) {
    if (!(await confirmDialog({ title: '确定删除此端点？' }))) return;
    try { await ansProxy.delete(`/api/v1/models/endpoints/${id}`); invalidateNeedsSetup(); setEps(prev => prev.filter(e => e.id !== id)); }
    catch (e) { fb.fail('「端点」删除失败', e); }
  }
  // C4 (2026-09-01): 端点连通性测试——POST /endpoints/:id/test，结果徽标 + 持久化 health 状态
  const [testingEp, setTestingEp] = useState<string | null>(null);
  const [epTest, setEpTest] = useState<Record<string, EpTestResult>>({});
  const [testingModel, setTestingModel] = useState<string | null>(null);
  const [modelTest, setModelTest] = useState<Record<string, EpTestResult>>({});
  async function handleTestEp(id: string, modelId?: string) {
    setTestingEp(id);
    try {
      const d = await ansProxy.post<{ id: string; success: boolean; latency_ms: number; health_status: string; health_check_at: string; error: string | null }>(`/api/v1/models/endpoints/${id}/test`, {});
      const res: EpTestResult = { success: d.success, latency_ms: d.latency_ms, error: d.error, at: d.health_check_at };
      setEpTest(prev => ({ ...prev, [id]: res }));
      if (modelId) setModelTest(prev => ({ ...prev, [modelId]: res }));
      if (epsModelId) refreshEndpoints(epsModelId);
    } catch (e) {
      // 测试请求本身没跑成（网络/鉴权），也要落成一条**可见的失败结果**——不能只剩"转了一圈没反应"。
      const at = new Date().toISOString().slice(0, 19).replace('T', ' ');
      const res: EpTestResult = { success: false, latency_ms: 0, error: messageOf(e), at };
      setEpTest(prev => ({ ...prev, [id]: res }));
      if (modelId) setModelTest(prev => ({ ...prev, [modelId]: res }));
      fb.fail('端点测试未完成', e);
    }
    setTestingEp(null);
  }
  async function testModel(m: Model) {
    setTestingModel(m.id);
    try {
      const d = await ansProxy.get<Endpoint[]>(`/api/v1/models/${m.id}/endpoints`);
      setEps(d as Endpoint[]);
      setEpsModelId(m.id);
      const first = (d as Endpoint[]).find(e => e.status === 'active');
      if (!first?.id) {
        setModelTest(prev => ({ ...prev, [m.id]: { success: false, latency_ms: 0, error: '无可用端点，请先配置', at: new Date().toISOString().slice(0, 19).replace('T', ' ') } }));
      } else {
        await handleTestEp(first.id, m.id);
      }
    } catch (e) {
      const at = new Date().toISOString().slice(0, 19).replace('T', ' ');
      setModelTest(prev => ({ ...prev, [m.id]: { success: false, latency_ms: 0, error: messageOf(e), at } }));
      fb.fail('模型测试未完成', e);
    }
    setTestingModel(null);
  }
  async function loadProviderGuide(providerId: string) {
    if (providerGuides[providerId]) return;
    try {
      const r = await ansProxy.get<Record<string, unknown>>(`/api/v1/models/providers/${providerId}/guide`);
      setProviderGuides(prev => ({ ...prev, [providerId]: r as Record<string, unknown> }));
    } catch (e) { fb.fail('「接入指南」加载失败', e); }
  }

  /**
   * zx_20261107_1 B6: 币种**只从 ANS 的 provider 行取**（真源 = 推荐目录 `provider_currency`）。
   * 查不到 ⇒ `null`（自建 provider/旧 ANS）——不臆造、不按名字子串猜，更不默认 `$` 或 `¥`。
   */
  const currencyOf = (pid?: string): string | null => providers.find(x => x.id === pid)?.currency ?? null;
  /** 价格格：两侧单价同为该 provider 币种；未知币种不印符号（`formatMoney` 对 `null` 的契约）。 */
  const priceCell = (m: Model) => {
    const c = currencyOf(m.provider_id);
    return `${formatMoney(m.input_price_per_1k, { currency: c, digits: 4 })} / ${formatMoney(m.output_price_per_1k, { currency: c, digits: 4 })}`;
  };
  // DataTable 排序：模型列表按列排序
  const sortedModels = [...models].sort((a, b) => {
    let va = 0, vb = 0, ca = '', cb = '';
    if (sortBy === 'name') { ca = (a.description || a.name || ''); cb = (b.description || b.name || ''); }
    else if (sortBy === 'price') { va = a.input_price_per_1k ?? 0; vb = b.input_price_per_1k ?? 0; }
    else if (sortBy === 'context') { va = a.context_window ?? 0; vb = b.context_window ?? 0; }
    else { ca = String(a.status || (a.enabled ? '启用' : '禁用')); cb = String(b.status || (b.enabled ? '启用' : '禁用')); }
    const cmp = sortBy === 'name' || sortBy === 'status' ? ca.localeCompare(cb) : va - vb;
    return sortAsc ? cmp : -cmp;
  });
  const sortedProviders = [...providers].sort((a, b) => (sortAsc ? a.name.localeCompare(b.name) : b.name.localeCompare(a.name)));
  // C3: 筛选匹配——**同一把尺**：用徽标的原因枚举判，不另写一组"看起来差不多"的条件
  //   （旧写法把供应商禁用/缺 chat 的模型筛进"可用"，与徽标自相矛盾）。
  const matchModelFilters = (m: Model) => {
    const av = availabilityOf(m, providers);
    if (filter.status === 'available' && !av.usable) return false;
    // zx_20261113_2 M5：旧「可用」= 能跑 chat；现拆成独立筛选，旧语义仍可达。
    if (filter.status === 'task-capable' && !availabilityOf(m, providers, { requireChat: true }).usable) return false;
    if (filter.status === 'no-endpoint' && av.reason !== 'no_endpoint') return false;
    if (filter.status === 'disabled' && av.reason !== 'disabled') return false;
    if (filter.provider && m.provider_id !== filter.provider) return false;
    if (filter.cap && !parseCapabilities(m.capabilities).includes(filter.cap)) return false;
    if (filter.hasEp === 'yes' && !m.has_endpoint) return false;
    if (filter.hasEp === 'no' && m.has_endpoint) return false;
    return true;
  };
  // C3: 供应商筛选匹配——状态语义与 providerStatusBadge 一致
  const matchProviderFilters = (p: Provider) => {
    if (filter.status === 'available' && !(p.enabled !== 0 && (p.available_models ?? 0) > 0)) return false;
    if (filter.status === 'no-model' && !(p.enabled !== 0 && !(p.available_models ?? 0))) return false;
    if (filter.status === 'disabled' && p.enabled !== 0) return false;
    return true;
  };
  const filteredModels = sortedModels.filter(matchModelFilters);
  const filteredProviders = sortedProviders.filter(matchProviderFilters);
  const isFiltering = filter.status !== 'all' || filter.provider !== '' || filter.cap !== '' || filter.hasEp !== 'all';
  const resetFilter = () => setFilter({ status: 'all', provider: '', cap: '', hasEp: 'all' });

  if (loading) return <div className="flex justify-center py-12"><div className="animate-spin h-8 w-8 border-2 border-accent border-t-transparent rounded-full" /></div>;
  // zx_20261111_3「显」：第一行——"能不能跑"用首启判据同一把尺（`deriveModelAvailability.hasChat`）。
  const modelAvailability = deriveModelAvailability(models);
  const modelNextAction = nextActionForModels({
    loadError: error || null,
    read: error ? 'error' : 'ok',
    readNote: error || null,
    hasChat: modelAvailability.hasChat,
    available: modelAvailability.available,
    catalog: modelAvailability.catalog,
  });
  function handleModelNextAction(aid: NextActionId): void {
    if (aid === 'open_models') { setShowAdd(true); setEditItem(null); }
  }
  // 批4：范围筛与 main `filterAdvicesByScope` 同判据（系统级 info `provider_id=''` 在所有范围保留）。
  //   renderer 不直引该函数：`model-advisor.ts` 顶层 import `node:crypto`，浏览器构建不可用。
  const adviceTotal = adviceQ.data?.items.length ?? 0;
  const adviceShown = (adviceQ.data?.items ?? []).filter(
    (it) => advisorScope === 'all' || it.provider_id === '' || it.provider_scope === advisorScope,
  );
  return (
    <div>
      {/* zx_20261108_1 B5：动作失败在此如实上屏（含原因） */}
      <ActionFeedback note={fb.note} onClose={() => fb.setNote(null)} />
      <div className="flex items-center justify-between mb-6">
        <div>
          <PageHeader eyebrow="资源" title="AI 模型管理" claim="工蚁干活的那只手：端点、价格、能力都在这配；选型按这里的实绩来。" />
          <p className="text-xs text-ink-mute mt-1">
            全局默认模型：{defaultModel
              ? <span className="font-medium text-ink-soft">{defaultModel}</span>
              : <span className="text-ink-mute">未指定（按任务自动选型）</span>}
            {defaultModel && <button onClick={() => setDefaultModelTo(null)} className="ml-2 text-accent hover:underline">取消默认</button>}
            {perf && <span className="text-ink-mute"> · 近 {perf.windowDays} 天 <span className="tnum">{perf.samples.tasks}</span> 单有模型实绩</span>}
          </p>
          {(() => {
            const h = defaultModelHealth(defaultModel, models);
            if (!h.unhealthy) return null;
            return (
              <div className="mt-2 flex items-start gap-2 rounded-control border border-warn/40 bg-warn-soft px-3 py-2 text-xs text-warn">
                <span className="font-medium">默认模型不可用：</span>
                <span className="flex-1">{h.reason}。每单会静默回落其它模型（指定模型未采用）。</span>
                {h.suggestion && (
                  <button type="button" onClick={() => void setDefaultModelTo(h.suggestion)} className="shrink-0 rounded border border-warn/40 px-2 py-0.5 hover:bg-warn-soft">改指可用项：{h.suggestion}</button>
                )}
              </div>
            );
          })()}
        </div>
        <div className="flex items-center gap-2">
          {tab === 'models' && (
            <select value={sortBy} onChange={e => setSortBy(e.target.value as typeof sortBy)} className="px-2 py-1.5 border rounded-control text-sm bg-surface">
              <option value="name">按名称</option>
              <option value="price">按价格</option>
              <option value="context">按上下文窗口</option>
              <option value="status">按状态</option>
            </select>
          )}
          <button onClick={() => setSortAsc(!sortAsc)} className="px-2 py-1.5 border rounded-control text-sm bg-surface hover:bg-paper" title="切换升降序">{sortAsc ? '↑升序' : '↓降序'}</button>
          <button aria-label="刷新" onClick={loadData} className="p-2 hover:bg-paper rounded-control" title="刷新"><RefreshCw className="w-4 h-4" /></button>
          <button onClick={() => { setShowAdd(true); setEditItem(null); }} className="flex items-center gap-1 px-3 py-1.5 bg-accent text-paper rounded-control text-sm hover:bg-accent/90"><Plus className="w-3.5 h-3.5" />添加{tab === 'providers' ? '供应商' : '模型'}</button>
        </div>
      </div>
      {/* zx_20261111_3「显」：第一行——此刻是什么 / 凭什么 / 下一步点哪个 */}
      <div className="mb-3"><NextActionBar action={modelNextAction} onAction={handleModelNextAction} /></div>

      {/* zx_20261124_1「准·常」：模型配置建议——只产 pending；接受后才改 ANS。 */}
      <div className="mb-5 rounded-card border border-line bg-surface p-4">
        <div className="flex flex-wrap items-center justify-between gap-3 mb-2">
          <h3 className="font-display text-sm font-semibold text-ink">
            模型配置建议
            {adviceTotal > 0 && (
              <span className="ml-2 text-micro px-1.5 py-0.5 rounded-full bg-accent text-paper">{adviceTotal} 条待处理</span>
            )}
          </h3>
          <div className="flex items-center gap-2">
            {/* 批4：默认收起；折叠态只在本页，不持久化。 */}
            <button
              onClick={() => setAdvisorOpen((v) => !v)}
              className="flex items-center gap-1 px-2 py-1 rounded-control border border-line-strong text-xs text-ink-soft hover:bg-surface-2"
              title={advisorOpen ? '收起建议' : '展开建议'}
            >
              {advisorOpen ? <ChevronDown className="w-3.5 h-3.5" /> : <ChevronRight className="w-3.5 h-3.5" />}
              {advisorOpen ? '收起' : '展开'}
            </button>
            <label className="flex items-center gap-1 text-xs text-ink-soft cursor-pointer">
              <input
                type="checkbox"
                checked={adviceQ.data?.enabled ?? true}
                onChange={(e) => void toggleAdvisor(e.target.checked)}
              />
              每日复盘
            </label>
            <button
              onClick={() => void scanAdvice()}
              disabled={adviceBusy === 'scan'}
              className="flex items-center gap-1 px-2 py-1 rounded-control border border-line-strong text-xs text-ink-soft hover:bg-surface-2 disabled:opacity-50"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${adviceBusy === 'scan' ? 'animate-spin' : ''}`} />
              立即复盘
            </button>
          </div>
        </div>
        {advisorOpen && (
          <>
        <p className="text-mini text-ink-mute mb-2">
          最近复盘：{adviceQ.data?.lastScan || '尚未运行'} · 只给建议，接受后才改 ANS；priority 决定选谁，weight 只在 balanced 策略下生效。
          复盘只在桌面运行期间发生（启动 12s 后首跑，此后每 24h）。
        </p>
        {/* 批4：范围页签——写 DB `model.advisor_scope`；系统级提示在任何范围都保留。 */}
        <div className="flex flex-wrap items-center gap-1 mb-3">
          {ADVISOR_SCOPE_TABS.map((t) => (
            <button
              key={t.id}
              onClick={() => void setAdvisorScopeTo(t.id)}
              className={`px-2 py-1 rounded-control text-xs border ${
                advisorScope === t.id
                  ? 'bg-accent text-paper border-accent'
                  : 'border-line-strong text-ink-soft hover:bg-surface-2'
              }`}
            >
              {t.label}
            </button>
          ))}
        </div>
        {adviceQ.error ? (
          <p className="text-xs text-bad">读取建议失败：{adviceQ.error}</p>
        ) : adviceQ.data?.lastError ? (
          <p className="text-xs text-warn">上次复盘失败：{adviceQ.data.lastError}（本轮不产建议）</p>
        ) : null}
        {adviceQ.loading && !adviceQ.data ? (
          <p className="text-xs text-ink-mute">读取中…</p>
        ) : adviceShown.length === 0 ? (
          <p className="text-sm text-ink-mute">
            {adviceTotal > 0 ? '该范围内没有建议；切到「全部」查看其余待处理项。' : '没有需要调整的；样本不足时不会硬给建议。'}
          </p>
        ) : (
          <div className="space-y-3">
            {adviceShown.map((it) => {
              const modelLabel = String(it.proposed.model_name ?? it.model_id ?? '—');
              const providerLabel = providers.find((p) => p.id === it.provider_id)?.name || it.provider_id || '—';
              return (
                <div key={it.id} className="rounded-control border border-line p-3">
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className="text-micro px-1.5 py-0.5 rounded-full bg-surface-2 text-ink-soft">
                          {ADVICE_KIND_LABEL[it.kind] ?? it.kind}
                        </span>
                        <span className="text-sm font-medium text-ink">{providerLabel} / {modelLabel}</span>
                        {it.apply_mode === 'needs_key' && (
                          <span className="text-micro px-1.5 py-0.5 rounded-full bg-warn-soft text-warn">需 API Key</span>
                        )}
                      </div>
                      <p className="text-xs text-ink-soft mt-1">{it.reason}</p>
                      {it.kind !== 'info' && (
                        <p className="text-mini text-ink-mute mt-1 font-mono break-all">
                          现值：{fmtAdviceValue(it.current)} → 建议：{fmtAdviceValue(it.proposed)}
                        </p>
                      )}
                    </div>
                    <div className="flex items-center gap-1 flex-shrink-0">
                      {it.kind !== 'info' && (
                        <button
                          onClick={() => {
                            if (it.kind === 'add_endpoint') { setAdviceKeyFor(it.id); setAdviceKey(''); }
                            else void decideAdvice(it, 'accept');
                          }}
                          disabled={adviceBusy === it.id}
                          className="px-2 py-1 text-xs rounded-control bg-accent text-paper hover:bg-accent/90 disabled:opacity-50"
                        >
                          {adviceBusy === it.id ? '处理中…' : '接受'}
                        </button>
                      )}
                      <button
                        onClick={() => void decideAdvice(it, 'dismiss')}
                        disabled={adviceBusy === it.id}
                        className="px-2 py-1 text-xs rounded-control border border-line-strong text-ink-soft hover:bg-surface-2 disabled:opacity-50"
                      >
                        {it.kind === 'info' ? '知道了' : '忽略'}
                      </button>
                    </div>
                  </div>
                  {it.kind === 'add_endpoint' && adviceKeyFor === it.id && (
                    <div className="mt-2 flex flex-wrap items-center gap-2">
                      <input
                        type="password"
                        value={adviceKey}
                        onChange={(e) => setAdviceKey(e.target.value)}
                        placeholder="API Key（必填；获取步骤见供应商行的「配置指南」）"
                        className="flex-1 min-w-[240px] px-2 py-1.5 border border-line-strong rounded-control text-xs bg-surface text-ink"
                      />
                      <button
                        onClick={() => void decideAdvice(it, 'accept')}
                        disabled={adviceBusy === it.id}
                        className="px-2 py-1.5 text-xs rounded-control bg-accent text-paper hover:bg-accent/90 disabled:opacity-50"
                      >
                        添加端点
                      </button>
                      <button
                        onClick={() => { setAdviceKeyFor(''); setAdviceKey(''); }}
                        className="px-2 py-1.5 text-xs rounded-control border border-line-strong text-ink-soft"
                      >
                        取消
                      </button>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
          </>
        )}
      </div>

      {/* zx_20261122_1 M2「省·实」：本机模型实绩——只报四件；相关非因果；不自动改默认。 */}
      <div className="mb-5 rounded-card border border-line bg-surface p-4">
        <div className="flex items-center justify-between gap-3 mb-2">
          <h3 className="font-display text-sm font-semibold text-ink">
            模型实绩（本机任务账 · 近 {perf?.windowDays ?? 90} 天）
          </h3>
          <select value={perfProjectId} onChange={(e) => setPerfProjectId(e.target.value)}
            className="px-2 py-1 border border-line-strong rounded-control text-xs bg-surface text-ink" title="按项目收窄（建议只在同一项目内比较）">
            <option value="">全部项目</option>
            {projList.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          </select>
        </div>
        <p className="text-mini text-ink-mute mb-2">
          从每次执行记下的真实模型与执行账派生；成功率分母不足 3 单、或没有 token/成本时显示「—」。建议只表示相关，不承诺因果。
        </p>
        {perfErr ? (
          <p className="text-xs text-bad">读取失败：{perfErr}（不当作「没有实绩」）</p>
        ) : perfLoading && !perf ? (
          <p className="text-xs text-ink-mute">读取中…</p>
        ) : !perf || perf.rows.length === 0 ? (
          <p className="text-xs text-ink-mute">近 {perf?.windowDays ?? 90} 天还没有带模型名的执行账。</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-xs">
              <thead>
                <tr className="text-left text-ink-mute border-b border-line">
                  <th className="py-1.5 pr-3 font-medium">模型</th>
                  <th className="py-1.5 pr-3 font-medium tnum">任务</th>
                  <th className="py-1.5 pr-3 font-medium tnum">成功率</th>
                  <th className="py-1.5 pr-3 font-medium tnum">p50 token</th>
                  <th className="py-1.5 pr-3 font-medium tnum">p90 token</th>
                  <th className="py-1.5 pr-3 font-medium tnum">均成本</th>
                  <th className="py-1.5 pr-3 font-medium">最近使用</th>
                  <th className="py-1.5 font-medium">设为默认</th>
                </tr>
              </thead>
              <tbody>
                {perf.rows.map((r) => (
                  <tr key={r.model} className="border-b border-line/70 last:border-0">
                    <td className="py-1.5 pr-3 font-mono text-mini text-ink">{r.model}</td>
                    <td className="py-1.5 pr-3 tnum text-ink-soft">{r.tasks}</td>
                    <td className="py-1.5 pr-3 tnum text-ink-soft">{r.successRate === null ? '—（样本不足）' : `${Math.round(r.successRate * 100)}%`}</td>
                    <td className="py-1.5 pr-3 tnum text-ink-soft">{r.tokensP50 === null ? '—' : formatTokens(r.tokensP50)}</td>
                    <td className="py-1.5 pr-3 tnum text-ink-soft">{r.tokensP90 === null ? '—' : formatTokens(r.tokensP90)}</td>
                    <td className="py-1.5 pr-3 tnum text-ink-soft">{r.avgCost === null ? '—' : formatMoney(r.avgCost, { digits: 4 })}</td>
                    <td className="py-1.5 pr-3 text-ink-mute">{r.lastUsedAt ? r.lastUsedAt.slice(5, 16) : '—'}</td>
                    <td className="py-1.5">
                      {perfProjectId ? (
                        <button type="button" onClick={() => void setProjectDefaultModel(r.model)}
                          className="px-2 py-0.5 rounded-control border border-line-strong text-ink-soft hover:bg-paper">本项目默认</button>
                      ) : (
                        <button type="button" onClick={() => void setDefaultModelTo(r.model)}
                          className="px-2 py-0.5 rounded-control border border-line-strong text-ink-soft hover:bg-paper">全局默认</button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {perf?.recommendation && (
          <div className="mt-2 rounded-control border border-accent/25 bg-accent-soft px-3 py-2 text-xs text-ink">
            <span className="font-medium">建议（相关，非因果）：</span>
            {perf.recommendation.reason}
            {perfProjectId && (
              <button type="button" onClick={() => void setProjectDefaultModel(perf.recommendation!.model)}
                className="ml-2 px-2 py-0.5 rounded-control bg-accent text-paper hover:bg-accent/90">设为项目默认</button>
            )}
          </div>
        )}
      </div>

      {/* zx_20261122_3 M7「实」：跨机实绩（按节点）——只报已发生；样本不足与缺数如实说。 */}
      <details className="mb-5 rounded-card border border-line bg-surface p-4">
        <summary className="cursor-pointer select-none text-sm font-semibold text-ink">
          跨机实绩（按节点 · 近 {nodePerf?.windowDays ?? 90} 天）
        </summary>
        <p className="text-mini text-ink-mute mt-2 mb-2">
          从跨机任务的回传指标派生（对端没回传指标就不计入）；样本不足 3 单不报成功率，缺 token/成本显示「—」。相关非因果，不据此自动派单。
        </p>
        {nodePerfErr ? (
          <p className="text-xs text-bad">读取失败：{nodePerfErr}（不当作「没有跨机实绩」）</p>
        ) : !nodePerf || nodePerf.nodes.length === 0 ? (
          <p className="text-xs text-ink-mute">还没有带指标的跨机回执（需要先把任务派给其他工蚁）。</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-xs">
              <thead>
                <tr className="text-left text-ink-mute border-b border-line">
                  <th className="py-1.5 pr-3 font-medium">节点</th>
                  <th className="py-1.5 pr-3 font-medium tnum">任务</th>
                  <th className="py-1.5 pr-3 font-medium tnum">成功率</th>
                  <th className="py-1.5 pr-3 font-medium tnum">p50 token</th>
                  <th className="py-1.5 pr-3 font-medium tnum">p90 token</th>
                  <th className="py-1.5 pr-3 font-medium tnum">均成本</th>
                  <th className="py-1.5 font-medium">最近</th>
                </tr>
              </thead>
              <tbody>
                {nodePerf.nodes.map((r) => (
                  <tr key={r.nodeId} className="border-b border-line/70 last:border-0">
                    <td className="py-1.5 pr-3 font-mono text-mini text-ink">{r.nodeId.slice(0, 8)}</td>
                    <td className="py-1.5 pr-3 tnum text-ink-soft">{r.tasks}</td>
                    <td className="py-1.5 pr-3 tnum text-ink-soft">{r.successRate === null ? '—（样本不足）' : `${Math.round(r.successRate * 100)}%`}</td>
                    <td className="py-1.5 pr-3 tnum text-ink-soft">{r.tokensP50 === null ? '—' : formatTokens(r.tokensP50)}</td>
                    <td className="py-1.5 pr-3 tnum text-ink-soft">{r.tokensP90 === null ? '—' : formatTokens(r.tokensP90)}</td>
                    <td className="py-1.5 pr-3 tnum text-ink-soft">{r.avgCost === null ? '—' : formatMoney(r.avgCost, { digits: 4 })}</td>
                    <td className="py-1.5 text-ink-mute">{r.lastUsedAt ? r.lastUsedAt.slice(5, 16) : '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </details>

      <div className="flex gap-2 mb-4">
        {(['providers', 'models'] as const).map(t => (
          <button key={t} onClick={() => setTab(t)} className={`px-4 py-1.5 rounded-control text-sm font-medium ${tab === t ? 'bg-accent text-paper' : 'bg-paper text-ink-soft hover:bg-line'}`}>{t === 'providers' ? '供应商' : '模型列表'}</button>
        ))}
      </div>

      {/* C3: 供应商/模型筛选栏（条件可组合） */}
      <div className="flex flex-wrap gap-2 mb-4 items-center bg-paper border rounded-control px-3 py-2">
        <select value={filter.status} onChange={e => setFilter(f => ({ ...f, status: e.target.value }))} className="px-2 py-1.5 border rounded-control text-sm bg-surface" title="状态筛选">
          <option value="all">全部状态</option>
          {tab === 'models' ? (
            <>
              <option value="available">可用（配置就绪）</option>
              <option value="task-capable">可跑任务（需 chat）</option>
              <option value="no-endpoint">待配置端点</option>
              <option value="disabled">已禁用</option>
            </>
          ) : (
            <>
              <option value="available">可用</option>
              <option value="no-model">无可用模型</option>
              <option value="disabled">已禁用</option>
            </>
          )}
        </select>
        {tab === 'models' && (
          <>
            <select value={filter.provider} onChange={e => setFilter(f => ({ ...f, provider: e.target.value }))} className="px-2 py-1.5 border rounded-control text-sm bg-surface" title="按供应商筛选">
              <option value="">全部供应商</option>
              {providers.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
            </select>
            <select value={filter.cap} onChange={e => setFilter(f => ({ ...f, cap: e.target.value }))} className="px-2 py-1.5 border rounded-control text-sm bg-surface" title="按能力筛选">
              <option value="">全部能力</option>
              {CAPABILITIES.map(c => <option key={c.value} value={c.value}>{c.label}</option>)}
            </select>
            <select value={filter.hasEp} onChange={e => setFilter(f => ({ ...f, hasEp: e.target.value }))} className="px-2 py-1.5 border rounded-control text-sm bg-surface" title="按端点筛选">
              <option value="all">全部端点</option>
              <option value="yes">有端点</option>
              <option value="no">无端点</option>
            </select>
          </>
        )}
        {isFiltering && <button onClick={resetFilter} className="text-xs px-2 py-1.5 text-accent hover:bg-accent-soft rounded-control">清除筛选</button>}
        <span className="text-xs text-ink-mute ml-auto">共 {(tab === 'models' ? filteredModels : filteredProviders).length} 个{isFiltering && `（过滤）`}</span>
      </div>
      {error && <p className="text-bad text-sm mb-4">错误: {error}</p>}

      {/* 使用场景速查——zx_20261107_1 B6: 按 ANS 真实信封的 `use_cases` 渲染（此前读的是不存在的 `recommended.recommended` ⇒ 永不显示）。 */}
      {tab === 'models' && (recommended?.use_cases?.length ?? 0) > 0 && (
        <details className="mb-4 bg-surface rounded-control border">
          <summary className="px-4 py-2 text-sm font-medium text-ink-soft cursor-pointer hover:bg-paper select-none">使用场景速查（推荐目录，共 {recommended!.use_cases!.length} 项）</summary>
          <div className="px-4 pb-3 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2">
            {recommended!.use_cases!.map((uc, i) => (
              <div key={i} className="border rounded-control p-3 text-sm">
                <p className="font-medium text-ink">{uc.scenario}</p>
                <p className="text-xs text-ink-mute mt-1">
                  <span className="text-accent font-medium">首选：{uc.primary}</span>
                  {uc.fallback ? <><span className="mx-1">|</span><span className="text-ink-mute">备选：{uc.fallback}</span></> : null}
                </p>
                {uc.note ? <p className="text-mini text-ink-mute mt-1">{uc.note}</p> : null}
              </div>
            ))}
          </div>
        </details>
      )}

      {tab === 'providers' ? (
        <div className="space-y-2">
          {filteredProviders.length === 0 && <p className="text-ink-mute text-center py-8">{providers.length === 0 ? '暂无供应商' : '无匹配供应商'}</p>}
          {filteredProviders.map(p => (
            <Section padded={false} className="p-4 flex items-center justify-between">
              <div>
                <h3 className="font-medium">{p.name}</h3>
                <p className="text-xs text-ink-mute font-mono mt-0.5">{p.base_url || '—'}</p>
                {fmtStats(p.stats, p.currency) ? <p className="text-mini text-ink-mute mt-0.5" title="基于该供应商全部模型的真实使用日志">{fmtStats(p.stats, p.currency)}</p> : null}
              </div>
              <div className="flex items-center gap-2">
                {(() => { const b = providerStatusBadge(p); return <span className={`text-xs px-2 py-0.5 rounded-full ${b.cls}`}>{b.label}</span>; })()}
                <span className="text-xs text-ink-mute" title="可用模型数">{p.available_models ?? 0} 可用</span>
                <button onClick={() => handleToggleProvider(p.id, p.enabled !== 1)} className="text-xs px-2 py-0.5 rounded bg-paper hover:bg-line">{p.enabled === 1 ? '禁用' : '启用'}</button>
                <button aria-label="编辑" onClick={() => { setEditItem(p); setShowAdd(true); }} className="p-1 hover:bg-accent-soft rounded" title="编辑"><Pencil className="w-3.5 h-3.5 text-accent" /></button>
                <button aria-label="删除" onClick={() => handleDelete('models/providers', p.id)} className="p-1 hover:bg-bad-soft rounded" title="删除"><Trash2 className="w-3.5 h-3.5 text-bad" /></button>
              </div>
            </Section>
          ))}
        </div>
      ) : (
        <div className="space-y-2">
          {/* C4: 模型对比表（勾选 ≥2 个模型并排对比能力/上下文/价格/质量分/使用统计） */}
          {compareSel.length >= 2 && (() => {
            const sel = models.filter(x => compareSel.includes(x.id));
            if (sel.length < 2) return null;
            const row = (label: string, render: (m: Model) => ReactNode) => (
              <div className="grid py-1.5 border-b border-line items-start gap-2" style={{ gridTemplateColumns: `110px repeat(${sel.length}, 1fr)` }}>
                <span className="text-mini text-ink-mute font-medium pt-0.5">{label}</span>
                {sel.map(m => <div key={m.id} className="text-xs break-words min-w-0">{render(m)}</div>)}
              </div>
            );
            return (
              <Section padded={false} className="border-accent/30 p-3 overflow-x-auto">
                <div className="flex items-center justify-between mb-2">
                  <p className="text-sm font-medium text-ink-soft flex items-center gap-1"><Scale className="w-4 h-4 text-accent" />模型对比（{sel.length} 个）</p>
                  <button onClick={() => setCompareSel([])} className="text-xs text-accent hover:text-accent flex items-center gap-0.5"><X className="w-3 h-3" />清除对比</button>
                </div>
                {row('模型', m => <span className="font-medium">{m.description || m.name}</span>)}
                {row('供应商', m => m.provider_name || m.provider_id || '—')}
                {row('状态', m => { const b = availabilityOf(m, providers); return <span className={`text-micro px-1.5 py-0.5 rounded-full ${b.cls}`} title={b.title}>{b.label}</span>; })}
                {row('能力', m => { const c = parseCapabilities(m.capabilities); return c.length > 0 ? c.join(', ') : '—'; })}
                {row('上下文', m => formatContext(m.context_window))}
                {row('价格/1K', m => priceCell(m))}
                {row('质量分', m => m.quality_score != null ? String(m.quality_score) : '—')}
                {row('使用统计', m => fmtStats(m.stats, currencyOf(m.provider_id)) || '暂无数据')}
              </Section>
            );
          })()}
          {filteredModels.length === 0 && <p className="text-ink-mute text-center py-8">{models.length === 0 ? '暂无模型' : '无匹配模型'}</p>}
          {filteredModels.map(m => {
            const caps = parseCapabilities(m.capabilities);
            const isExpanded = epsModelId === m.id;
            const isRecommended = m.source === 'system';
            const guide = providerGuides[m.provider_id || ''];
            const isGuideExpanded = expandedGuide === m.id;
            return (
              <div key={m.id} className={`bg-surface rounded-control border p-4 ${isRecommended ? 'bg-accent-soft/50' : ''} ${compareSel.includes(m.id) ? 'ring-2 ring-accent/40' : ''}`}>
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-3 flex-1">
                    <button aria-label="查看端点" onClick={() => loadEndpoints(m.id)} className="hover:text-accent"><Cpu className="w-5 h-5 text-accent" /></button>
                    <div className="flex-1 min-w-0">
                      <div className="flex items-center gap-2 flex-wrap">
                        <h3 className="font-medium">{m.description || m.name}</h3>
                        {isRecommended && <span className="text-micro px-1.5 py-0.5 bg-accent text-paper rounded-full">推荐</span>}
                        {/* C5: 端点数量角标 */}
                        <span className={`text-micro px-1.5 py-0.5 rounded-full ${(m.endpoint_count ?? 0) > 0 ? 'bg-ok-soft text-ok border border-ok/30' : 'bg-paper text-ink-mute'}`} title="端点数量">{m.endpoint_count ?? 0} 端点</span>
                      </div>
                      {/* zx_20261210_1 S3（I1）：能力 chips 改 flex-wrap + gap，避免 inline-block 在多行时行高相撞/叠字。 */}
                      <p className="text-xs text-ink-mute flex flex-wrap items-center gap-1">
                        <span>{m.provider_name || m.provider_id || '—'} ·</span>
                        {caps.length > 0
                          ? caps.map(c => <span key={c} title={capabilityTitle(c)} className="text-micro px-1 py-0.5 bg-line rounded leading-none">{capabilityLabel(c)}</span>)
                          : <span>—</span>}
                        <span>·</span>
                        <span title={caps.length === 1 && caps[0] === 'embedding' ? '嵌入模型：上下文/最大输出不参与对话选型，以模型实际能力为准' : undefined}>{formatContext(m.context_window)}</span>
                      </p>
                      {/* C1/C2: 使用统计 + 质量分（源自真实 quality_logs/billing_records 聚合） */}
                      <div className="flex items-center gap-2 flex-wrap mt-1">
                        {(() => { const q = qualityBadge(m.quality_score); return q ? <span className={`text-micro px-1.5 py-0.5 rounded-full ${q.cls}`} title="综合成功率/延迟/token效率的质量分">{q.label}</span> : null; })()}
                        {fmtStats(m.stats, currencyOf(m.provider_id)) ? <span className="text-mini text-ink-mute" title="基于 ANS 记账与质量账的统计（本机直连与网关调用都计入）">{fmtStats(m.stats, currencyOf(m.provider_id))}</span> : <span className="text-mini text-ink-mute" title="没有找到经 ANS 记账的调用；不等于没被用过（旧账或未上报的调用不在内）">暂无经 ANS 记账的调用</span>}
                      </div>
                    </div>
                  </div>
                  <div className="flex items-center gap-2 flex-shrink-0">
                    <p className="text-xs text-ink-mute">{priceCell(m)} /1K</p>
                    {/* zx_20261104_1 M6: 两侧单价均缺 ⇒ 费用无法计量，任务侧费用闸不生效。只提示，不替用户填价。 */}
                    {Number(m.input_price_per_1k || 0) === 0 && Number(m.output_price_per_1k || 0) === 0 && (
                      <span className="text-micro px-1.5 py-0.5 rounded-full bg-warn-soft text-warn border border-warn/30" title="input/output_price_per_1k 均为 0：费用无法计量，使用该模型的任务费用闸不生效（仅 Token 闸）">缺单价·费用闸不生效</span>
                    )}
                    <button aria-label="端点" onClick={() => loadEndpoints(m.id)} className="p-1 hover:bg-accent-soft rounded" title="端点">{isExpanded ? <ChevronDown className="w-4 h-4 text-accent" /> : <ChevronRight className="w-4 h-4 text-accent" />}</button>
                    {(() => { const b = availabilityOf(m, providers); return <span className={`text-xs px-2 py-0.5 rounded-full ${b.cls}`} title={b.title}>{b.label}</span>; })()}
                    {(() => {
                      const r = modelTest[m.id];
                      if (!r) return null;
                      const line = endpointTestLine(r);
                      return <span className={`text-micro px-1.5 py-0.5 rounded-full max-w-[220px] truncate ${line.ok ? 'bg-ok-soft text-ok' : 'bg-bad-soft text-bad'}`} title={`${line.text}${r.at ? ` @ ${r.at}` : ''}`}>{line.text}</span>;
                    })()}
                    {/* zx_20261107_1 B6: 全局默认模型入口（键与 `model-preference.ts` 逐字一致） */}
                    {m.name === defaultModel
                      ? <span className="text-micro px-1.5 py-0.5 bg-accent-soft text-accent rounded-full" title="全局默认模型：未指定项目级覆盖时优先用它">默认</span>
                      : <button onClick={() => setDefaultModelTo(m.name)} className="text-xs px-2 py-0.5 rounded bg-accent-soft text-accent hover:bg-accent-soft" title={`把 ${m.name} 设为全局默认模型`}>设为默认</button>}
                    <button onClick={() => toggleCompare(m.id)} className={`text-xs px-2 py-0.5 rounded flex items-center gap-1 ${compareSel.includes(m.id) ? 'bg-accent text-paper' : 'bg-paper hover:bg-line'}`} title={compareSel.includes(m.id) ? '取消对比' : '加入对比（最多 4 个）'}><Scale className="w-3 h-3" />{compareSel.includes(m.id) ? '已选' : '对比'}</button>
                    <button onClick={() => testModel(m)} disabled={testingModel === m.id} className="text-xs px-2 py-0.5 rounded bg-accent-soft text-accent hover:bg-accent-soft disabled:opacity-50" title="测试首选端点连通性（结果显示在右侧）">{testingModel === m.id ? '测试中...' : '测试连接'}</button>
                    <button onClick={() => handleToggleModel(m.id, m.enabled !== 1)} className="text-xs px-2 py-0.5 rounded bg-paper hover:bg-line">{m.enabled === 1 ? '禁用' : '启用'}</button>
                    <button aria-label="编辑" onClick={() => { setEditItem(m); setShowAdd(true); }} className="p-1 hover:bg-accent-soft rounded" title="编辑"><Pencil className="w-3.5 h-3.5 text-accent" /></button>
                    <button aria-label="删除" onClick={() => handleDelete('models', m.id)} className="p-1 hover:bg-bad-soft rounded" title="删除"><Trash2 className="w-3.5 h-3.5 text-bad" /></button>
                  </div>
                </div>
                {/* 端点列表 */}
                {isExpanded && (
                  <div className="mt-3 pt-3 border-t">
                    <div className="flex items-center justify-between mb-2">
                      <p className="text-xs text-ink-mute">端点 ({eps.length}){(() => { const hs = eps.filter(e => e.health_status === 'ok').length; const hf = eps.filter(e => e.health_status === 'fail').length; if (hs + hf === 0) return null; return <span className="ml-2 font-medium"><span className="text-ok">健康 {hs}</span><span className={hf > 0 ? 'text-bad ml-1' : 'text-ink-mute ml-1'}>{hf > 0 ? `异常 ${hf}` : ''}</span></span>; })()}</p>
                      <button onClick={() => { setShowEpForm(true); setEditEp(null); }} className="text-xs px-2 py-0.5 bg-accent text-paper rounded hover:bg-accent/90"><Plus className="w-3 h-3 inline" /> 添加端点</button>
                    </div>
                    {eps.length === 0 ? (
                      <div className="text-xs text-warn flex items-center gap-2 flex-wrap">
                        待配置端点
                        {isRecommended && (
                          <button className="text-accent hover:text-accent underline" onClick={(e) => {
                            e.stopPropagation();
                            if (isGuideExpanded) { setExpandedGuide(null); return; }
                            setExpandedGuide(m.id);
                            loadProviderGuide(m.provider_id || '');
                          }}>如何获取API Key?</button>
                        )}
                      </div>
                    ) : (
                      <div className="space-y-1">
                        {eps.map(e => (
                          <div key={e.id} className="flex items-center justify-between text-xs py-1.5 px-2 bg-paper rounded">
                            <div className="flex items-center gap-2 flex-1 min-w-0">
                              <span className="font-mono text-ink-mute truncate">{e.url || '—'}</span>
                              <span className={`px-1.5 py-0.5 rounded text-micro ${e.status === 'active' ? 'bg-ok-soft text-ok' : 'bg-paper text-ink-mute'}`}>{e.status || 'active'}</span>
                              {e.health_status && (
                                <span className={`px-1.5 py-0.5 rounded text-micro ${e.health_status === 'ok' ? 'bg-ok-soft text-ok' : 'bg-bad-soft text-bad'}`}>
                                  {e.health_status === 'ok' ? `健康 ${e.last_latency_ms ?? '—'}ms` : '异常'}
                                </span>
                              )}
                              {e.health_check_at && <span className="text-ink-mute flex-shrink-0" title="上次检测">@ {e.health_check_at}</span>}
                            </div>
                            {epTest[e.id] && (() => {
                              const line = endpointTestLine(epTest[e.id]);
                              return <span className={`flex-shrink-0 mx-1 ${line.ok ? 'text-ok' : 'text-bad'}`}>{line.text}</span>;
                            })()}
                            <button onClick={() => handleTestEp(e.id!, epsModelId ?? undefined)} disabled={testingEp === e.id} className="px-1.5 py-0.5 rounded bg-accent-soft text-accent hover:bg-accent-soft disabled:opacity-50 flex-shrink-0">{testingEp === e.id ? '测试中...' : '测试'}</button>
                            <span className="text-ink-mute mx-2 flex-shrink-0">P{e.priority ?? 0} W{e.weight ?? 1}</span>
                            <button aria-label="编辑" onClick={() => { setEditEp(e); setShowEpForm(true); }} className="p-0.5 hover:bg-accent-soft rounded"><Pencil className="w-3 h-3 text-accent" /></button>
                            <button aria-label="删除" onClick={() => handleDeleteEp(e.id!)} className="p-0.5 hover:bg-bad-soft rounded"><Trash2 className="w-3 h-3 text-bad" /></button>
                          </div>
                        ))}
                      </div>
                    )}
                    {isGuideExpanded && guide && (
                      (() => {
                        const apiGuide = (guide as Record<string, unknown>).api_key_guide as Record<string, unknown> | undefined;
                        const steps = apiGuide?.steps as string[] | undefined;
                        const docsUrl = apiGuide?.docs_url as string | undefined;
                        return (
                          <div className="mt-2 p-3 bg-accent-soft border border-accent/25 rounded text-xs">
                            <p className="font-medium text-accent mb-1">{(apiGuide?.title as string) || 'API Key获取指引'}</p>
                            {steps && <ol className="list-decimal list-inside space-y-0.5 text-ink-soft">{steps.map((s, i) => <li key={i}>{s}</li>)}</ol>}
                            {docsUrl && <a href={docsUrl} target="_blank" rel="noopener noreferrer" className="text-accent hover:underline mt-1 inline-block">官方文档 →</a>}
                          </div>
                        );
                      })()
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
      {showAdd && (tab === 'providers' ? (
        <ProviderDialog provider={editItem as Provider | undefined} onClose={() => { setShowAdd(false); setEditItem(null); }} onSuccess={loadData} />
      ) : (
        <ModelDialog model={editItem as Model | undefined} providers={providers} onClose={() => { setShowAdd(false); setEditItem(null); }} onSuccess={loadData} />
      ))}
      {showEpForm && epsModelId && (
        <EndpointDialog modelId={epsModelId} endpoint={editEp} providerUrl={providers.find(p => p.id === models.find(m => m.id === epsModelId)?.provider_id)?.base_url} onClose={() => { setShowEpForm(false); setEditEp(null); }} onSuccess={() => { setShowEpForm(false); setEditEp(null); setEps([]); loadEndpoints(epsModelId); }} />
      )}
    </div>
  );
}

function Modal({ onClose, title, children }: { onClose: () => void; title: string; children: React.ReactNode }) {
  return (
    <div className="fixed inset-0 bg-black/30 flex items-center justify-center z-50" onClick={onClose}>
      <div className="bg-surface rounded-card shadow-lg p-6 w-full max-w-md max-h-[80vh] overflow-y-auto" onClick={e => e.stopPropagation()}>
        <div className="flex items-center justify-between mb-4">
          <h3 className="text-lg font-bold">{title}</h3>
          <button aria-label="关闭" onClick={onClose} className="p-1 hover:bg-paper rounded"><X className="w-4 h-4" /></button>
        </div>
        {children}
      </div>
    </div>
  );
}

function ProviderDialog({ provider, onClose, onSuccess }: { provider?: Provider; onClose: () => void; onSuccess: () => void }) {
  const [name, setName] = useState(provider?.name || '');
  const [baseUrl, setBaseUrl] = useState(provider?.base_url || '');
  const [enabled, setEnabled] = useState(provider?.enabled !== 0); // C5: 启用/禁用开关（创建默认启用）
  const [saving, setSaving] = useState(false);
  // zx_20261108_1 B5：保存失败要留在对话框里说清楚——此前空 catch 让弹窗静默不动。
  const [err, setErr] = useState('');
  const isEdit = !!provider;

  async function submit() {
    if (!name) return;
    setSaving(true); setErr('');
    try {
      if (isEdit) {
        await ansProxy.put(`/api/v1/models/providers/${provider!.id}`, { name, base_url: baseUrl || undefined, enabled: enabled ? 1 : 0 });
      } else {
        await ansProxy.post('/api/v1/models/providers', { name, base_url: baseUrl || undefined });
      }
      onSuccess(); onClose();
    } catch (e) { setErr(messageOf(e)); }
    setSaving(false);
  }

  return (
    <Modal onClose={onClose} title={isEdit ? '编辑供应商' : '添加供应商'}>
      <div className="space-y-3">
        <div><label className="block text-sm font-medium mb-1">名称 *</label><input value={name} onChange={e => setName(e.target.value)} className="w-full px-3 py-2 border rounded-control text-sm focus:outline-none focus:ring-2 focus:ring-accent" placeholder="如 openai" /></div>
        <div><label className="block text-sm font-medium mb-1">Base URL</label><input value={baseUrl} onChange={e => setBaseUrl(e.target.value)} className="w-full px-3 py-2 border rounded-control text-sm focus:outline-none focus:ring-2 focus:ring-accent" placeholder="https://api.openai.com" /></div>
        {isEdit && (
          <label className="flex items-center gap-2 text-sm text-ink-soft">
            <input type="checkbox" checked={enabled} onChange={e => setEnabled(e.target.checked)} className="w-4 h-4 accent-[var(--color-accent)]" />
            启用（关闭后该供应商模型不参与匹配）
          </label>
        )}
        {err && <p className="text-xs text-bad bg-bad-soft border border-bad/30 rounded px-2 py-1 mt-3 whitespace-pre-wrap break-words">{err}</p>}
      </div>
      <div className="flex justify-end gap-2 mt-6">
        <button onClick={onClose} className="px-4 py-2 border rounded-control text-sm hover:bg-paper">取消</button>
        <button onClick={submit} disabled={!name || saving} className="px-4 py-2 bg-accent text-paper rounded-control text-sm hover:bg-accent/90 disabled:opacity-50">{saving ? '保存中...' : '保存'}</button>
      </div>
    </Modal>
  );
}

function ModelDialog({ model, providers, onClose, onSuccess }: { model?: Model; providers: Provider[]; onClose: () => void; onSuccess: () => void }) {
  const [pid, setPid] = useState(model?.provider_id || '');
  const [name, setName] = useState(model?.name || '');
  const [desc, setDesc] = useState(model?.description || '');
  const [caps, setCaps] = useState<string[]>(parseCapabilities(model?.capabilities));
  // zx_20261110_1 B5（G16）：原先新建时预填 `128000/4096/0.035/0.105` 并全量提交——
  //   用户没填也会被当成"这是该模型的事实"入库。现缺值留空（占位符显示「未设置」），提交时只带用户真填的字段。
  const [context, setContext] = useState(model?.context_window ? formatContext(model.context_window) : '');
  const [maxTokens, setMaxTokens] = useState(model?.max_output_tokens ? formatContext(model.max_output_tokens) : '');
  const [inp, setInp] = useState(model?.input_price_per_1k != null ? String(model.input_price_per_1k) : '');
  const [out, setOut] = useState(model?.output_price_per_1k != null ? String(model.output_price_per_1k) : '');
  const [enabled, setEnabled] = useState(model?.enabled !== 0); // C5: 启用/禁用开关（创建默认启用）
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState('');
  const isEdit = !!model;

  const selProviderName = providers.find(p => p.id === pid)?.name || '';
  const providerHint = Object.entries(PROVIDER_CAP_HINTS).find(([k]) => selProviderName.toLowerCase().includes(k))?.[1] || ['chat', 'function-calling', 'streaming'];
  const modelHint = MODEL_NAME_HINTS.find(h => h.pattern.test(name));

  // zx_20260929 M6-3：真源那套规则是 `add` / `remove` 两半——只读 `add` 会把 `remove` 变成死字段，
  //   而 `remove` 正是"这个名字**不是**什么"的那一半（如 `deepseek-r1` 不 `function-calling`）。
  //   故 `remove` 优先于 `add`、也优先于供应商的泛化建议（模型名的裁定比供应商宽泛建议更具体）。
  function suggestedOf(val: string): boolean {
    if (modelHint) {
      if ((modelHint.remove ?? []).includes(val)) return false;
      if (modelHint.caps.includes(val)) return true;
    }
    return providerHint.includes(val);
  }

  function toggleCap(val: string) {
    if (caps.includes(val)) setCaps(caps.filter(c => c !== val));
    else setCaps([...caps, val]);
  }

  async function submit() {
    if (!pid || !name) return;
    // zx_20260930 M15-⑦: ANS 侧 `capabilities` 现为**非空**受限集（EMPTY 会 400）。
    //   以前这里 `catch {}` 把拒绝**吞掉** ⇒ 取消勾选全部能力后点保存，界面毫无反应（既没保存也没报错）。
    if (caps.length === 0) { setErr('至少要选一项能力——"能力为空"的模型无法参与匹配。'); return; }
    setSaving(true); setErr('');
    const body: Record<string, unknown> = { name, provider_id: pid, description: desc, capabilities: caps };
    // zx_20261110_1 B5（G16）：空值**不带**——ANS 侧 `?? 4096` 是它自己的缺省，不能由界面把占位默认值冒充成用户事实。
    //   带 K/M 的写法照旧解析；填了却解析不出数就当场报错，不静默落 0。
    const ctx = context.trim();
    if (ctx) { const n = parseContext(ctx); if (!n) { setErr('上下文窗口请填数字（可带 K/M，如 128K）'); setSaving(false); return; } body.context_window = n; }
    const mt = maxTokens.trim();
    if (mt) { const n = parseContext(mt); if (!n) { setErr('最大输出 tokens 请填数字（可带 K，如 4K）'); setSaving(false); return; } body.max_output_tokens = n; }
    if (inp.trim() && Number.isFinite(Number(inp))) body.input_price_per_1k = Number(inp);
    if (out.trim() && Number.isFinite(Number(out))) body.output_price_per_1k = Number(out);
    try {
      if (isEdit) body.enabled = enabled ? 1 : 0;
      if (isEdit) {
        await ansProxy.put(`/api/v1/models/${model!.id}`, body);
      } else {
        await ansProxy.post('/api/v1/models', body);
      }
      onSuccess(); onClose();
    } catch (e) { setErr((e as Error).message); } // 不再静默：失败要说出来（ANS 的拒绝因在 message 里）
    setSaving(false);
  }

  return (
    <Modal onClose={onClose} title={isEdit ? '编辑模型' : '添加模型'}>
      <div className="space-y-3">
        <div><label className="block text-sm font-medium mb-1">供应商 *</label>
          <select value={pid} onChange={e => setPid(e.target.value)} className="w-full px-3 py-2 border rounded-control text-sm focus:outline-none focus:ring-2 focus:ring-accent bg-surface">
            <option value="">选择供应商...</option>
            {providers.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
          </select>
        </div>
        <div><label className="block text-sm font-medium mb-1">模型名称 *</label><input value={name} onChange={e => setName(e.target.value)} className="w-full px-3 py-2 border rounded-control text-sm focus:outline-none focus:ring-2 focus:ring-accent" placeholder="如 gpt-4o" /></div>
        <div><label className="block text-sm font-medium mb-1">描述</label><input value={desc} onChange={e => setDesc(e.target.value)} className="w-full px-3 py-2 border rounded-control text-sm focus:outline-none focus:ring-2 focus:ring-accent" placeholder="模型说明" /></div>
        <div>
          <label className="block text-sm font-medium mb-1">能力</label>
          <div className="flex flex-wrap gap-1">
            {CAPABILITIES.map(c => {
              const suggested = suggestedOf(c.value);
              const selected = caps.includes(c.value);
              return (
                <button key={c.value} type="button" onClick={() => toggleCap(c.value)} title={c.desc}
                  className={`px-2 py-0.5 rounded text-xs border ${selected ? 'bg-accent-soft border-accent/30 text-accent font-medium' : suggested ? 'bg-warn-soft border-warn/30 text-warn' : 'bg-surface border-line text-ink-mute hover:border-line-strong'}`}>
                  {c.label}{suggested && !selected ? ' *' : ''}
                </button>
              );
            })}
          </div>
          {modelHint && <p className="text-xs mt-1 flex items-center gap-1 text-warn bg-warn-soft px-2 py-1 rounded"><Lightbulb className="w-3 h-3" />{modelHint.tip}（*建议能力）</p>}
          {caps.length > 0 && caps.every(c => c === 'embedding') && (
            <p className="text-xs mt-1 text-accent bg-accent-soft px-2 py-1 rounded">
              嵌入模型：只用于向量/记忆检索，不参与对话选型；上下文/最大输出上限对它不生效，可留空。
            </p>
          )}
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div><label className="block text-sm font-medium mb-1">上下文窗口</label><input value={context} onChange={e => setContext(e.target.value)} className="w-full px-3 py-2 border rounded-control text-sm focus:outline-none focus:ring-2 focus:ring-accent" placeholder="未设置（如 128K）" /></div>
          <div><label className="block text-sm font-medium mb-1">最大输出tokens</label><input value={maxTokens} onChange={e => setMaxTokens(e.target.value)} className="w-full px-3 py-2 border rounded-control text-sm focus:outline-none focus:ring-2 focus:ring-accent" placeholder="未设置（如 4K）" /></div>
          <div><label className="block text-sm font-medium mb-1">输入价格/1K tokens</label><input type="number" step="0.0001" value={inp} onChange={e => setInp(e.target.value)} className="w-full px-3 py-2 border rounded-control text-sm focus:outline-none focus:ring-2 focus:ring-accent" placeholder="未设置" /></div>
          <div><label className="block text-sm font-medium mb-1">输出价格/1K tokens</label><input type="number" step="0.0001" value={out} onChange={e => setOut(e.target.value)} className="w-full px-3 py-2 border rounded-control text-sm focus:outline-none focus:ring-2 focus:ring-accent" placeholder="未设置" /></div>
        </div>
        {isEdit && (
          <label className="flex items-center gap-2 text-sm text-ink-soft">
            <input type="checkbox" checked={enabled} onChange={e => setEnabled(e.target.checked)} className="w-4 h-4 accent-[var(--color-accent)]" />
            启用（关闭后该模型不参与匹配）
          </label>
        )}
      </div>
      {err && <p className="text-xs text-bad bg-bad-soft border border-bad/30 rounded px-2 py-1 mt-3 whitespace-pre-wrap break-words">{err}</p>}
      <div className="flex justify-end gap-2 mt-6">
        <button onClick={onClose} className="px-4 py-2 border rounded-control text-sm hover:bg-paper">取消</button>
        <button onClick={submit} disabled={!pid || !name || saving} className="px-4 py-2 bg-accent text-paper rounded-control text-sm hover:bg-accent/90 disabled:opacity-50">{saving ? '保存中...' : '保存'}</button>
      </div>
    </Modal>
  );
}

function EndpointDialog({ modelId, endpoint, providerUrl, onClose, onSuccess }: { modelId: string; endpoint?: Endpoint | null; providerUrl?: string; onClose: () => void; onSuccess: () => void }) {
  const [url, setUrl] = useState(endpoint?.url || providerUrl || '');
  const [key, setKey] = useState('');
  const [priority, setPriority] = useState(String(endpoint?.priority ?? '0'));
  const [weight, setWeight] = useState(String(endpoint?.weight ?? '1'));
  const [saving, setSaving] = useState(false);
  // zx_20261108_1 B5：保存失败留在对话框里说清楚（含缺 Key 的情形，不再用 alert）。
  const [err, setErr] = useState('');
  const isEdit = !!endpoint;

  async function submit() {
    if (!url) return;
    setSaving(true); setErr('');
    try {
      if (isEdit) {
        const body: Record<string, unknown> = { url, priority: Number(priority), weight: Number(weight) };
        if (key) body.api_key = key;
        await ansProxy.put(`/api/v1/models/endpoints/${endpoint!.id}`, body);
      } else {
        if (!key) { setErr('请提供 API Key'); setSaving(false); return; }
        await ansProxy.post(`/api/v1/models/${modelId}/endpoints`, { url, api_key: key, priority: Number(priority), weight: Number(weight) });
      }
      invalidateNeedsSetup();
      onSuccess();
    } catch (e) { setErr(messageOf(e)); }
    setSaving(false);
  }

  return (
    <Modal onClose={onClose} title={isEdit ? '编辑端点' : '添加端点'}>
      {!isEdit && providerUrl && <p className="text-xs text-accent bg-accent-soft px-3 py-2 rounded mb-3">已自动填入供应商Base URL</p>}
      <div className="space-y-3">
        <div><label className="block text-sm font-medium mb-1">端点URL *</label><input value={url} onChange={e => setUrl(e.target.value)} className="w-full px-3 py-2 border rounded-control text-sm focus:outline-none focus:ring-2 focus:ring-accent font-mono" placeholder="https://api.openai.com/v1" /></div>
        <div><label className="block text-sm font-medium mb-1">API Key {!isEdit && '*'}</label><input type="password" value={key} onChange={e => setKey(e.target.value)} className="w-full px-3 py-2 border rounded-control text-sm focus:outline-none focus:ring-2 focus:ring-accent" placeholder={isEdit ? '留空则不修改' : 'sk-...'} /></div>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div><label className="block text-sm font-medium mb-1">优先级</label><input type="number" value={priority} onChange={e => setPriority(e.target.value)} className="w-full px-3 py-2 border rounded-control text-sm focus:outline-none focus:ring-2 focus:ring-accent" /></div>
          <div><label className="block text-sm font-medium mb-1">权重</label><input type="number" step="0.1" value={weight} onChange={e => setWeight(e.target.value)} className="w-full px-3 py-2 border rounded-control text-sm focus:outline-none focus:ring-2 focus:ring-accent" /></div>
        </div>
      </div>
      {err && <p className="text-xs text-bad bg-bad-soft border border-bad/30 rounded px-2 py-1 mt-3 whitespace-pre-wrap break-words">{err}</p>}
      <div className="flex justify-end gap-2 mt-6">
        <button onClick={onClose} className="px-4 py-2 border rounded-control text-sm hover:bg-paper">取消</button>
        <button onClick={submit} disabled={!url || saving} className="px-4 py-2 bg-accent text-paper rounded-control text-sm hover:bg-accent/90 disabled:opacity-50">{saving ? '保存中...' : '保存'}</button>
      </div>
    </Modal>
  );
}
