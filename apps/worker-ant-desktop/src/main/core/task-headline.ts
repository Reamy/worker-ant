/**
 * zx_20261220_1 S5：任务详情首屏**单一投影**（纯函数、零 IO、零时钟、零 electron）。
 *
 * 病根：`state-matrix.ts`（5 桶 17 键）与 `renderer/lib/state-core-info.ts`（6 态 12 键）是两套并行的状态表，
 * 同屏挂两张卡 → 状态/步数/预算水位/暂停原因/失败原因重复且词不一致（「暂停原因」vs「暂停因由」）。
 *
 * 本模块给出**唯一**六态首屏规格：每态 ≤ `HEADLINE_MAX_FIELDS`(7) 行、键唯一、词唯一、值缺则「未采集」。
 * 旧模块保留为兼容层（不删不改，既有单测继续绿）；新首屏只消费本模块的答案。
 */
import { UNCOLLECTED_TEXT, type FirstScreenAnswer, type FirstScreenTone } from './task-first-screen.js';
import { pauseReasonLabel, PAUSE_REASON_POLICY_PAUSED } from './pause-reason.js';
import { injectionSourceLabel } from './injection-sources.js';
import { deriveQualityPair } from './quality-recompute.js';
import { qualityPairLabel } from './quality-label.js';
import type { NextAction } from './next-action.js';

export type HeadlineBucket = 'pending' | 'running' | 'paused' | 'completed' | 'failed' | 'archived';

export type HeadlineFieldKey =
  | 'what'
  | 'where'
  | 'needYou'
  | 'nextStep'
  | 'goal'
  | 'deps'
  | 'budget'
  | 'progress'
  | 'runningChildren'
  | 'injectionBudget'
  | 'model'
  | 'pauseReason'
  | 'failureReason'
  | 'retryPath'
  | 'conclusion'
  | 'quality'
  | 'deliverable'
  | 'goalVerdict'
  | 'efficiency'
  | 'archiveReason';

export const HEADLINE_MAX_FIELDS = 7;

/** 完整词表（唯一真源；renderer 不另拼标签）。 */
export const HEADLINE_FIELD_LABEL: Record<HeadlineFieldKey, string> = {
  what: '这是什么',
  where: '到哪一步',
  needYou: '要不要你动手',
  nextStep: '下一步',
  goal: '目标',
  deps: '前置依赖',
  budget: '预算',
  progress: '进度',
  runningChildren: '在途子任务',
  injectionBudget: '注入与预算水位',
  model: '模型',
  pauseReason: '暂停原因',
  failureReason: '失败原因',
  retryPath: '重试路径',
  conclusion: '结论',
  quality: '完成质量',
  deliverable: '产出物',
  goalVerdict: '目标达成',
  efficiency: '效率',
  archiveReason: '归档原因',
};

/** 六态字段序（每桶键唯一且 ≤7；渲染序即本表）。 */
export const HEADLINE_FIELDS: Record<HeadlineBucket, readonly HeadlineFieldKey[]> = {
  pending: ['what', 'goal', 'deps', 'budget', 'needYou', 'nextStep'],
  running: ['what', 'where', 'needYou', 'progress', 'runningChildren', 'injectionBudget', 'model'],
  paused: ['what', 'pauseReason', 'needYou', 'nextStep'],
  failed: ['what', 'failureReason', 'retryPath', 'needYou'],
  completed: ['what', 'where', 'conclusion', 'quality', 'deliverable', 'goalVerdict', 'efficiency'],
  archived: ['what', 'archiveReason', 'deliverable'],
};

/**
 * 旧两套状态表每个键在新投影里的落点（覆盖性对账用；`'stage'` = 归入结论/过程/证据段，不在首屏 7 行内）。
 */
export const LEGACY_KEY_PLACEMENT: Record<string, HeadlineFieldKey | 'stage'> = {
  // state-matrix.ts（5 桶 17 键）
  goal: 'goal',
  deps: 'deps',
  budget: 'budget',
  steps: 'progress',
  runningChildren: 'runningChildren',
  injectionBudget: 'injectionBudget',
  budgetWater: 'injectionBudget',
  pauseReason: 'pauseReason',
  pauseNote: 'pauseReason',
  autoResume: 'pauseReason',
  resumeEntry: 'nextStep',
  quality: 'quality',
  deliverable: 'deliverable',
  override: 'stage',
  goalVerdict: 'goalVerdict',
  failureReason: 'failureReason',
  retryPath: 'retryPath',
  // state-core-info.ts（6 态 12 键）
  nextStep: 'nextStep',
  model: 'model',
  needYou: 'needYou',
  conclusion: 'conclusion',
  deliverables: 'deliverable',
  archiveReason: 'archiveReason',
};

const BUCKET_OF_STATUS: Record<string, HeadlineBucket> = {
  pending: 'pending',
  planning: 'running',
  preparing: 'running',
  investigating: 'running',
  executing: 'running',
  running: 'running',
  paused: 'paused',
  stabilizing: 'paused',
  completed: 'completed',
  archived: 'archived',
  failed: 'failed',
};

export type HeadlineActionId = 'adjustBudget' | 'openMilestones' | 'openDeliverables' | 'resume';

export interface HeadlineActionHint {
  id: HeadlineActionId;
  label: string;
}

export interface HeadlineField {
  key: HeadlineFieldKey;
  label: string;
  text: string;
  /** 取不到真值 ⇒ false 且 text 恒为「未采集」（不补 0、不编） */
  known: boolean;
  /** 可选证据（如三问的 evidence） */
  evidence?: string;
  /** 需要你动手时的语气（仅 needYou 行可能有） */
  tone?: FirstScreenTone;
  /** 可直达的既有动作（仅下一步/needYou 行可能有） */
  action?: HeadlineActionHint;
}

export interface TaskHeadlineView {
  bucket: HeadlineBucket;
  fields: HeadlineField[];
  /** 运行参数折叠区摘要（不在 7 行首屏内；模型/预算只此一处，不再与首屏字段重复） */
  tools: {
    modelText: string | null;
    /** 模型 hover 明细（与 modelText 同一 modelSelection 真源；缺则 null） */
    modelTitle: string | null;
    budgetText: string | null;
    /** 预算水位句（TaskToolsFold 摘要用；缺则 null） */
    waterText: string | null;
  };
  /** 原样透传下一页动作（页面只走既有 handlerTaskNextAction，不在卡里重算） */
  nextAction: NextAction | null;
}

export interface TaskHeadlineInput {
  status: string;
  firstScreen: FirstScreenAnswer;
  nextAction?: NextAction | null;
  goalInfo?: { goal?: unknown } | null;
  depInfo?: { total?: number | null; state?: string | null; remaining?: number | null } | null;
  effBudgetTok?: number | null;
  taskEstimate?: { basedOn?: number | null; tokens?: number | null; steps?: number | null } | null;
  liveStatus?: { step?: unknown } | null;
  stepsLedger?: { used?: number | null; estimate?: number | null } | null;
  familyChildren?: ReadonlyArray<{ status?: string; title?: string }> | null;
  injectionSummary?: ReadonlyArray<{ source?: string; tokens?: number }> | null;
  curRatio?: number | null;
  pause?: { code?: string | null; note?: string | null; awaitingInput?: boolean; autoResume?: { due?: boolean | null; grants?: number | null; limit?: number | null } | null } | null;
  completionQuality?: Record<string, unknown> | null;
  completionEngine?: { score?: unknown; via?: unknown } | null;
  delivs?: ReadonlyArray<{ name?: string; is_primary?: unknown; acceptance_verified?: unknown }> | null;
  failureReason?: unknown;
  modelText?: string | null;
  modelTitle?: string | null;
  /** 完成态效率（completion_efficiency；旧任务无 ⇒ null，不编 0） */
  efficiency?: { stepsUsed?: number | null; ratio?: number | null; waste?: { wastedSteps?: number; denied?: number; tool_error?: number; build_failed?: number; repeat_call?: number } | null } | null;
  archiveReason?: string | null;
  conclusion?: string | null;
}

const RUNNING_STATUSES = new Set(['planning', 'preparing', 'investigating', 'executing', 'running']);

function n(v: unknown): number {
  const x = Number(v);
  return Number.isFinite(x) && x > 0 ? Math.floor(x) : 0;
}
function posInt(v: unknown): number | null {
  const x = Number(v);
  return Number.isFinite(x) && x > 0 ? Math.floor(x) : null;
}
function nonNegNum(v: unknown): number | null {
  if (v === null || v === undefined || v === '') return null;
  const x = Number(v);
  return Number.isFinite(x) && x >= 0 ? x : null;
}
function clip(s: string, max: number): string {
  const t = String(s ?? '').trim();
  return t.length > max ? `${t.slice(0, max)}…` : t;
}
function joinParts(parts: Array<string | null | undefined>): string | null {
  const out = parts.map((p) => (typeof p === 'string' ? p.trim() : '')).filter((p) => p !== '');
  return out.length > 0 ? out.join(' · ') : null;
}

function field(key: HeadlineFieldKey, text: string | null | undefined, extra: Partial<HeadlineField> = {}): HeadlineField {
  const t = typeof text === 'string' ? text.trim() : '';
  const known = t !== '' && t !== UNCOLLECTED_TEXT;
  return { key, label: HEADLINE_FIELD_LABEL[key], text: known ? t : UNCOLLECTED_TEXT, known, ...extra };
}

function depsText(dep: TaskHeadlineInput['depInfo']): string | null {
  if (!dep || dep.total == null) return null;
  const total = n(dep.total);
  const state = String(dep.state ?? '');
  const remaining = n(dep.remaining);
  if (total === 0 || state === 'met') return '无未完成前置——可直接执行';
  if (state === 'waiting') return `未完成 ${remaining}/${total}——满足后自动出发`;
  if (state === 'dead') return `有永不可满足的前置（未完成 ${remaining}/${total}）——须人工处置或解除依赖`;
  if (state === 'unresolved') return `有前置在库中查不到（共 ${total}）——不阻塞调度，请核对 id`;
  return `前置 ${total} 项（未完成 ${remaining}）`;
}

function budgetText(f: TaskHeadlineInput): string | null {
  const limit = posInt(f.effBudgetTok);
  const est = f.taskEstimate && n(f.taskEstimate.basedOn) > 0 ? f.taskEstimate : null;
  return joinParts([
    limit != null ? `上限 ${limit} token` : null,
    est ? `预估 ${n(est.tokens)} token · ${n(est.steps)} 步（基于 ${n(est.basedOn)} 单）` : null,
  ]);
}

function progressText(f: TaskHeadlineInput): string | null {
  const liveStep = posInt(f.liveStatus?.step);
  const used = posInt(f.stepsLedger?.used);
  const estimate = posInt(f.stepsLedger?.estimate);
  return joinParts([
    liveStep != null ? `第 ${liveStep} 步` : null,
    used != null ? `本轮已走 ${used} 步` : null,
    estimate != null ? `估算 ${estimate} 步` : null,
  ]);
}

function childrenText(f: TaskHeadlineInput): string | null {
  const children = Array.isArray(f.familyChildren) ? f.familyChildren : [];
  const runningTitles = children.filter((c) => RUNNING_STATUSES.has(String(c?.status ?? ''))).map((c) => String(c?.title ?? '').trim()).filter(Boolean);
  if (runningTitles.length > 0) {
    const head = runningTitles.slice(0, 2).map((t) => `「${clip(t, 12)}」`).join('');
    return runningTitles.length > 2 ? `${head}等 ${runningTitles.length} 个在跑` : `${head}在跑`;
  }
  if (children.length > 0) return `共 ${children.length} 个子任务，当前无一在跑`;
  return '无子任务';
}

function injectionBudgetText(f: TaskHeadlineInput): string | null {
  const injs = (Array.isArray(f.injectionSummary) ? f.injectionSummary : []).filter((r) => r && typeof r.source === 'string');
  const injTotal = injs.reduce((s, r) => s + n(r.tokens), 0);
  const injPart = injTotal > 0
    ? `注入 ${injTotal} token（${injs.slice(0, 3).map((r) => `${injectionSourceLabel(String(r.source))} ${n(r.tokens)}`).join(' · ')}）`
    : null;
  const ratio = nonNegNum(f.curRatio);
  const limit = posInt(f.effBudgetTok);
  const waterPart = joinParts([
    ratio != null ? `预算水位 ${Math.round(ratio * 100)}%` : null,
    limit != null ? `上限 ${limit} token` : null,
  ]);
  return joinParts([injPart, waterPart]);
}

function pauseReasonText(f: TaskHeadlineInput): string {
  const p = f.pause ?? {};
  const code = String(p.code ?? '').trim();
  const reason = code ? `${pauseReasonLabel(code)}（原文 ${code}）` : '因未记录';
  const note = String(p.note ?? '').trim();
  const auto = p.autoResume ?? null;
  const autoText = auto && auto.due === true
    ? `撞步数上限，将自动续跑（第 ${n(auto.grants)}/${n(auto.limit)} 次）——手动「恢复」会接管并作废本次续跑`
    : null;
  return (joinParts([reason, note ? `附注：${clip(note, 80)}` : null, autoText]) ?? reason);
}

function resumeEntryText(f: TaskHeadlineInput): string {
  const p = f.pause ?? {};
  if (p.awaitingInput === true) return '回复本页下方「等待你的回复」横幅即恢复';
  if (String(p.code ?? '') === PAUSE_REASON_POLICY_PAUSED) return '顶部暂停横幅「提高上限并恢复」';
  return '顶部暂停横幅「恢复 / 附言并恢复」';
}

function qualityText(f: TaskHeadlineInput): string | null {
  const q = f.completionQuality && typeof f.completionQuality === 'object' ? (f.completionQuality as { score?: unknown; via?: unknown }) : null;
  if (!q || q.score == null) return null;
  const engine = f.completionEngine && typeof f.completionEngine === 'object' ? (f.completionEngine as { score?: unknown; via?: unknown }) : null;
  return qualityPairLabel(deriveQualityPair({ score: q.score, via: q.via } as never, engine ? { score: engine.score, via: engine.via } as never : null));
}

function deliverableText(f: TaskHeadlineInput): { text: string | null; known: boolean } {
  const delivs = Array.isArray(f.delivs) ? f.delivs : [];
  const primary = delivs.find((d) => Number(d.is_primary) === 1) ?? delivs[0] ?? null;
  const name = String(primary?.name ?? '').trim();
  if (!name) return { text: null, known: false };
  const verified = primary && typeof primary.acceptance_verified === 'number' ? Number(primary.acceptance_verified) === 1 : null;
  return {
    text: `主要成果「${clip(name, 24)}」${verified === true ? '（已验收）' : verified === false ? '（未验收）' : ''}`,
    known: true,
  };
}

function goalVerdictText(f: TaskHeadlineInput): string | null {
  const q = f.completionQuality as { goal_achieved?: unknown; premature?: unknown; goal_evidence?: unknown } | null | undefined;
  if (!q) return null;
  const achieved = q.goal_achieved;
  const premature = q.premature === true;
  const evidence = String(q.goal_evidence ?? '');
  if (achieved === true || achieved === 1) return '已达成';
  if (achieved === false || achieved === 0) {
    return premature && (evidence === 'acceptance_passed' || evidence === 'acceptance_passed_with_waivers')
      ? '验收已过·被迫收尾'
      : '未达成';
  }
  if (premature) return '被迫收尾（达成未判定）';
  return null;
}

function efficiencyText(f: TaskHeadlineInput): string | null {
  const e = f.efficiency;
  if (!e || typeof e !== 'object') return null;
  const used = posInt(e.stepsUsed);
  const ratio = nonNegNum(e.ratio);
  const w = e.waste && typeof e.waste === 'object' ? e.waste : null;
  const head = used != null ? `步数 ${used}${ratio != null ? `（${ratio.toFixed(2)}× 估算）` : ''}` : null;
  const waste = w && posInt(w.wastedSteps) != null
    ? `撞墙 ${n(w.wastedSteps)} 步（拒绝 ${n(w.denied)} · 错误 ${n(w.tool_error)} · 构建失败 ${n(w.build_failed)} · 重复 ${n(w.repeat_call)}）`
    : null;
  return joinParts([head, waste]);
}

function actionFor(bucket: HeadlineBucket): HeadlineActionHint | null {
  if (bucket === 'pending') return { id: 'openMilestones', label: '看里程碑' };
  if (bucket === 'running') return { id: 'adjustBudget', label: '调预算' };
  if (bucket === 'paused' || bucket === 'failed') return { id: 'resume', label: '恢复' };
  return null;
}

/**
 * 首屏唯一投影：状态不认识 ⇒ null（整卡不渲染，不猜）；未知字段写「未采集」，不补 0。
 */
export function buildTaskHeadline(f: TaskHeadlineInput): TaskHeadlineView | null {
  const bucket = BUCKET_OF_STATUS[String(f?.status ?? '').trim()];
  if (!bucket) return null;
  const fs = f.firstScreen;
  const action = actionFor(bucket);
  const needYouField = (withAction: boolean): HeadlineField =>
    field('needYou', fs?.needYou?.text, {
      tone: fs?.needYou?.tone,
      ...(withAction && action ? { action } : {}),
    });
  const whatField = field('what', fs?.what?.text, fs?.what?.evidence ? { evidence: fs.what.evidence } : {});
  const whereField = field('where', fs?.where?.text, fs?.where?.evidence ? { evidence: fs.where.evidence } : {});

  const raw: Record<HeadlineFieldKey, HeadlineField> = {
    what: whatField,
    where: whereField,
    needYou: needYouField(bucket === 'running' || bucket === 'failed'),
    nextStep: field('nextStep', (() => {
      if (bucket === 'paused') return resumeEntryText(f);
      return f.nextAction?.action?.label || f.nextAction?.headline || null;
    })(), bucket === 'pending' || bucket === 'paused' ? (action ? { action } : {}) : {}),
    goal: field('goal', clip(String(f.goalInfo?.goal ?? ''), 60) || null),
    deps: field('deps', depsText(f.depInfo)),
    budget: field('budget', budgetText(f)),
    progress: field('progress', progressText(f)),
    runningChildren: field('runningChildren', childrenText(f)),
    injectionBudget: field('injectionBudget', injectionBudgetText(f)),
    model: field('model', f.modelText),
    pauseReason: field('pauseReason', pauseReasonText(f)),
    failureReason: field('failureReason', typeof f.failureReason === 'string' ? clip(f.failureReason, 100) || null : null),
    retryPath: field('retryPath', '「恢复（保留对话）」继续跑 · 「重试（清空重跑）」从零再来（本页操作栏）'),
    conclusion: field('conclusion', clip(String(f.conclusion ?? ''), 160) || null),
    quality: field('quality', qualityText(f)),
    deliverable: (() => {
      const d = deliverableText(f);
      return field('deliverable', d.text);
    })(),
    goalVerdict: field('goalVerdict', goalVerdictText(f)),
    efficiency: field('efficiency', efficiencyText(f)),
    archiveReason: field('archiveReason', String(f.archiveReason ?? '').trim() || '未填写理由'),
  };

  const keys = HEADLINE_FIELDS[bucket];
  if (keys.length > HEADLINE_MAX_FIELDS) throw new Error(`task-headline: bucket ${bucket} over cap`);
  const fields = keys.map((k) => raw[k]);
  const modelText = String(f.modelText ?? '').trim() || null;
  const modelTitle = String(f.modelTitle ?? '').trim() || null;
  const budText = budgetText(f);
  const ratio = nonNegNum(f.curRatio);
  const limit = posInt(f.effBudgetTok);
  const waterText = ratio != null ? `水位 ${Math.round(ratio * 100)}%${limit != null ? ` / 上限 ${limit} token` : ''}` : (limit != null ? `上限 ${limit} token` : null);
  return {
    bucket,
    fields,
    tools: { modelText, modelTitle, budgetText: budText, waterText },
    nextAction: f.nextAction ?? null,
  };
}
