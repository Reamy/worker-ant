/**
 * zx_20261107_1 B6「信」：**选型结果的结构化载体**——`[选型]` 那行文本由它派生，费用/币种/来源也由它承载。
 *
 * 病根：选型五要素只在 `exec-model-select.ts` 的局部变量里拼成一句文本，落账后**再无结构化字段**；
 *   任务详情页想说"为什么选它"，只能逐字解析一行中文；费用归因也缺少"这一跳是哪家、什么币种"。
 *
 * 三条纪律：
 *   ① **文本与结构同源**：`reason` 由 `formatModelSelectionReason` 一处生成，行长 = `[选型] ` + `reason`
 *      （`rr_zx_20261012_3` C-3a/C-4 逐字钉原文案，本模块不得改一个字）；
 *   ② **坏形状 ⇒ `null`**：读旧账/脏数据时宁可"说不出"，也不拼一个半真半假的选择记录；
 *   ③ **未知不臆造**：币种/价格取不到就是 `null`（不是 `CNY`、不是 0）。
 */

/**
 * zx_20261214_1 B8（M1）：降级通知的**唯一成文处**（纯函数，零 IO）。
 *
 * 病根（2026-12-14 真标本）：换成了**同名模型**（不同供应商/端点）时，旧文案说
 * 「主模型不可用，已切换至 <同一个名字>」——用户读不出发生了什么。判「同名」的基准必须是
 * **用户指定/固定（pinned.requested）的模型**，不是 ANS 首跳返回的那个名字（它可能已被换过）。
 */
export function degradeNoticeText(input: {
  swapped: boolean;
  sameModel: boolean;
  modelName: string;
  where?: string;
  noSwapReason?: string;
  probedUrl?: string;
}): string {
  const model = String(input.modelName ?? '').trim() || '未知';
  const where = String(input.where ?? '').trim();
  if (input.swapped) {
    return input.sameModel
      ? `[降级通知] 主模型端点不可用，已切换到同一模型的其他供应商/端点（${model}${where ? ` · ${where}` : ''}）`
      : `[降级通知] 主模型不可用，已切换至 ${model}${where ? `（${where}）` : ''}`;
  }
  return `[降级通知] ${String(input.noSwapReason ?? '').trim()}（探活打的是 ${String(input.probedUrl ?? '')}/models，未通过不等同于端点已死），仍按 ${model} 继续`;
}

/** 用户指定模型（恢复路 / 任务级 / 项目级 / 全局默认）的落地记录；未指定 ⇒ `null`。 */
export interface ModelSelectionPinned {
  source: 'resume' | 'task' | 'project' | 'default';
  /** 用户/历史指定的模型名。 */
  requested: string;
  /** 本次是否真的用上了（池外 ⇒ `false`，已回落自动选型）。 */
  applied: boolean;
}

/** 指定来源人话词表（渲染层与说明文案共用一份；缺项按原键显示，不臆造）。 */
export const PIN_SOURCE_LABEL: Record<ModelSelectionPinned['source'], string> = {
  resume: '恢复路沿用',
  task: '任务指定',
  project: '项目指定',
  default: '全局默认',
};

/**
 * zx_20261217_2 S5：**无指定**（自动选型）那一态的来源标签——与 `PIN_SOURCE_LABEL` 四态合起来
 * 就是任务详情页的五态「任务指定 / 恢复路沿用 / 项目指定 / 全局默认 / 自动」。
 * 同一个成文处：页面不另拼一份词表（与 `PIN_SOURCE_LABEL` 同源）。
 */
export const PIN_SOURCE_AUTO_LABEL = '自动';

/** 五态来源标签的唯一取词处：有指定 ⇒ `PIN_SOURCE_LABEL[source]`；无指定 ⇒ `PIN_SOURCE_AUTO_LABEL`。 */
export function pinnedSourceLabel(source: ModelSelectionPinned['source'] | null | undefined): string {
  if (!source) return PIN_SOURCE_AUTO_LABEL;
  return PIN_SOURCE_LABEL[source] ?? source;
}

export interface ModelSelection {
  strategySource: string;
  strategy: string;
  model: string;
  endpoint: string;
  capabilityMatch: string;
  /** zx_20261212_2 B9（F26）：ANS 模型行 UUID——记账按它归因，避免同名跨 provider 串行。 */
  modelId?: string;
  /** zx_20261212_2 B10（F19）：供应商标识（如 `bytedance`）——首屏「当前模型」用它说清是哪家。 */
  providerId?: string;
  /** zx_20261213_4 B2（F1）：供应商**人话名**（ANS 目录 `providers[].name`，如「字节跳动豆包」）；缺省 ⇒ 回落 providerId。 */
  providerName?: string;
  /** 人话行体（**不含** `[选型] ` 前缀）——与落账文本逐字相同。 */
  reason: string;
  /** 每 1k tokens 输入价；未知 ⇒ `null`（不补 0）。 */
  inputPricePer1k: number | null;
  /** 每 1k tokens 输出价；未知 ⇒ `null`。 */
  outputPricePer1k: number | null;
  /** 币种代码（`USD`/`CNY`…）；未知 ⇒ `null`（不默认 CNY）。 */
  currency: string | null;
  pinned: ModelSelectionPinned | null;
  /** zx_20261219_2 S2：任务类别契合（四类任务才有；旧账无此键 ⇒ 缺省/undefined）。 */
  categoryFit?: { category: 'planning' | 'code' | 'ui' | 'design'; strength: number | null; preferred: boolean } | null;
  /** zx_20261219_2 S2：成本护栏决策（`swapped`/`skipped_pinned`/`skipped_weaker_category`/`not_needed`）。 */
  cost_guardrail?: 'swapped' | 'skipped_pinned' | 'skipped_weaker_category' | 'not_needed';
}

function finiteOrNull(v: unknown): number | null {
  const n = Number(v);
  return v !== null && v !== undefined && Number.isFinite(n) ? n : null;
}

/**
 * 行体唯一生成处。输入只取五要素，故调用方无法在别处拼出"看起来像"的第二份文案。
 * 逐字契约见 `rr_zx_20261012_3` C-3a / C-4。
 */
export function formatModelSelectionReason(
  sel: Pick<ModelSelection, 'strategySource' | 'strategy' | 'model' | 'endpoint' | 'capabilityMatch'>,
): string {
  return `策略来源=${sel.strategySource} · 策略=${sel.strategy} · 模型=${sel.model}`
    + ` · 端点=${sel.endpoint} · 能力匹配=${sel.capabilityMatch}`;
}

function sanitizePinned(raw: unknown): ModelSelectionPinned | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const o = raw as Record<string, unknown>;
  const source = o.source;
  if (source !== 'resume' && source !== 'task' && source !== 'project' && source !== 'default') return null;
  if (typeof o.requested !== 'string' || !o.requested) return null;
  if (typeof o.applied !== 'boolean') return null;
  return { source, requested: o.requested, applied: o.applied };
}

/**
 * 洗形：五要素必须都是**非空字符串**（缺一格就说不全这次选型）；`reason` 取存档原文（那是当时说的话），
 *   缺席则按现格式重算；价格/币种取不到即 `null`；`pinned` 坏掉只丢该项（"没指定"是合法状态）。
 */
/**
 * zx_20261209_2 S2「显」：指定模型**未被采用**（降档）时的首屏可见视图（纯函数，零 IO）。
 *
 * 病根（zx_20261209_1 F2）：`pinned.applied=false` 已如实记录，但界面只在
 *   `TaskCloseMeta` 的折叠 `<details>` 里显示——用户首屏看不到"我要的模型没跑成"。
 * 口径：只有「确实指定了 ∧ 确实没采用 ∧ requested≠actual」才算降档；其余一律 null
 *   （不拿空对象冒充"已记录"，也不把正常指定说成降档）。
 */
export interface ModelDowngradeView {
  label: string;
  title: string;
  requested: string;
  actual: string;
}

export function modelDowngradeView(sel: ModelSelection | null | undefined): ModelDowngradeView | null {
  if (!sel || !sel.pinned || sel.pinned.applied) return null;
  const requested = sel.pinned.requested;
  const actual = sel.model;
  if (!requested || !actual || requested === actual) return null;
  const source = PIN_SOURCE_LABEL[sel.pinned.source] ?? sel.pinned.source;
  // zx_20261212_2 B10（F20）：只陈述「指定模型未采用」这一事实，不预设降档——实际可能更强
  //   （例如默认 deepseek-flash → 实际 deepseek-v4-pro）。只有能证明更弱时才可另说「降档」。
  return {
    label: '指定模型未采用',
    title: `${source}指定模型 ${requested} 未采用，本次实际使用 ${actual}${sel.endpoint ? `（${sel.endpoint}）` : ''}`,
    requested,
    actual,
  };
}

export function sanitizeModelSelection(raw: unknown): ModelSelection | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const o = raw as Record<string, unknown>;
  const keys = ['strategySource', 'strategy', 'model', 'endpoint', 'capabilityMatch'] as const;
  for (const k of keys) {
    if (typeof o[k] !== 'string' || !(o[k] as string)) return null;
  }
  const base = {
    strategySource: o.strategySource as string,
    strategy: o.strategy as string,
    model: o.model as string,
    endpoint: o.endpoint as string,
    capabilityMatch: o.capabilityMatch as string,
  };
  const reason = typeof o.reason === 'string' && o.reason ? o.reason : formatModelSelectionReason(base);
  const currency = typeof o.currency === 'string' && o.currency ? o.currency : null;
  const cfRaw = o.categoryFit as { category?: unknown; strength?: unknown; preferred?: unknown } | null | undefined;
  const cfCat = cfRaw && typeof cfRaw.category === 'string' && ['planning', 'code', 'ui', 'design'].includes(cfRaw.category)
    ? (cfRaw.category as 'planning' | 'code' | 'ui' | 'design') : null;
  const categoryFit = cfCat && cfRaw
    ? {
        category: cfCat,
        strength: typeof cfRaw.strength === 'number' && Number.isFinite(cfRaw.strength) ? cfRaw.strength : null,
        preferred: cfRaw.preferred === true,
      }
    : undefined;
  const cgRaw = typeof o.cost_guardrail === 'string' ? o.cost_guardrail : '';
  const costGuardrail = ['swapped', 'skipped_pinned', 'skipped_weaker_category', 'not_needed'].includes(cgRaw)
    ? (cgRaw as ModelSelection['cost_guardrail']) : undefined;
  return {
    ...base,
    reason,
    modelId: typeof o.modelId === 'string' ? o.modelId : '',
    providerId: typeof o.providerId === 'string' ? o.providerId : '',
    // zx_20261213_4 B2（F1）：旧账无此键 ⇒ 空串（渲染层回落 providerId，不编名字）。
    providerName: typeof o.providerName === 'string' ? o.providerName : '',
    inputPricePer1k: finiteOrNull(o.inputPricePer1k),
    outputPricePer1k: finiteOrNull(o.outputPricePer1k),
    currency,
    pinned: o.pinned === null || o.pinned === undefined ? null : sanitizePinned(o.pinned),
    ...(categoryFit ? { categoryFit } : {}),
    ...(costGuardrail ? { cost_guardrail: costGuardrail } : {}),
  };
}

/**
 * zx_20261213_4 B2（F1/F2）：首屏「当前模型」chip 的**唯一成文处**（渲染层只摆，不另拼一份）。
 *
 * - 文案：`模型：<模型> · <供应商>`；供应商优先人话名，缺名回落 id，两样都没有就只写模型
 *   ——不拿空串占位，也不把「云端」当供应商。
 * - 标题：端点 / 策略（含来源）/ 能力匹配 / 为什么选它，一次给全（hover 可读，不藏卖点）。
 *
 * 纯函数、零依赖：rr 直跑真实现，渲染层与测试同源。
 */
export function modelChipText(sel: ModelSelection | null | undefined): string | null {
  if (!sel || !sel.model) return null;
  const provider = String(sel.providerName || sel.providerId || '').trim();
  return `模型：${sel.model}${provider ? ` · ${provider}` : ''}`;
}

export function modelChipTitle(sel: ModelSelection | null | undefined): string {
  if (!sel) return '';
  const src = PIN_SOURCE_LABEL[sel.pinned?.source as keyof typeof PIN_SOURCE_LABEL] ?? sel.strategySource;
  const lines = [
    `端点：${sel.endpoint || '未采集'} · 策略：${sel.strategy || '未采集'}（${src || '未知来源'}） · 能力匹配：${sel.capabilityMatch || '未采集'}`,
  ];
  if (sel.reason) lines.push(`为什么选它：${sel.reason}`);
  if (sel.pinned) {
    // zx_20261213_3 S4：降档理由**复用 `modelDowngradeView` 成文一处**——不再在此另拼一份
    //   「未采用/实际使用」措辞（含端点括号），改口径只需改 `modelDowngradeView`。
    //   applied=已采用是正向事实（非降档理由），原样陈述；requested===actual 时 modelDowngradeView
    //   返回 null ⇒ 不追加，与「不拿正常指定冒充降档」同一口径。
    const downgrade = modelDowngradeView(sel);
    if (downgrade) {
      lines.push(downgrade.title);
    } else if (sel.pinned.applied) {
      lines.push(`${PIN_SOURCE_LABEL[sel.pinned.source] ?? sel.pinned.source}指定模型 ${sel.pinned.requested} 已采用`);
    }
  }
  return lines.join('\n');
}

/**
 * zx_20261214_2 S3（执行期换路可感知）：`task.step_model` 事件里**能说明「模型层真的换了路」**的那几格。
 *
 * 为什么需要它（G2）：`task.step_model` 每步都会发，但**绝大多数步只是按档路由**
 * （`hard_default` / `mechanical`：重活走主档、轻活走闪档），任务选型并没有变。若每步都补读一次选型，
 * 就是纯 IPC 浪费（`useModelSelectionRefresh` 的 `MAX_TRIES=3` 棘轮正是为挡这个）。只有**这一路真的
 * 换了模型**的步才值得补读：调用失败后**重试升档**（`upgraded` / `reason='retry_upgrade'`）、
 * 闪档不可得**回落主档**（`fellBack`）。
 */
export interface StepModelSwapSignal {
  /** 步级路由原因（`hard_default` / `mechanical` / `retry_upgrade`）——普通路由**不算**换路。 */
  reason?: unknown;
  /** 想要闪档却不可得、实际走了主档 ⇒ 档位换路。 */
  fellBack?: unknown;
  /** 因失败重试而升档 ⇒ 档位换路。 */
  upgraded?: unknown;
}

/** 该步事件是否**带换路信号**（口径见 `StepModelSwapSignal`：只认真换档，不认普通按档路由）。 */
export function isStepModelSwapSignal(evt: StepModelSwapSignal | null | undefined): boolean {
  if (!evt) return false;
  if (evt.fellBack === true) return true;
  if (evt.upgraded === true) return true;
  return String(evt.reason ?? '') === 'retry_upgrade';
}

/**
 * zx_20261213_3 S4（执行期可刷新）：`task.step_model` 事件是否需要**补读**选型——一处口径，
 * 零依赖纯函数 ⇒ rr 直跑真实现、渲染层 `model-selection-refresh.ts` 与本函数同源。
 *
 * - S4 的窄场景**原样保留**：当前还没有选型（`current == null`）⇒ 必补读；
 * - zx_20261214_2 S3 放宽：已有选型但**这一步发生了换路**（`StepModelSwapSignal`）⇒ 也补读——
 *   否则执行期换了路（端点避让后重跑换路 / `tier2`·`tier3`·`sdk_fallback` 降级换路），chip 会一直
 *   停在「选型定稿那一刻」的模型，与任务真正在用的模型脱节（G2）；
 * - 其余（已有选型 ∧ 普通按档路由）⇒ **不补读**（防「每步事件都重读」的 IPC 浪费，守 `MAX_TRIES` 棘轮）。
 */
export function shouldRefetchOnStepModel(
  current: ModelSelection | null,
  evt?: StepModelSwapSignal | null,
): boolean {
  if (current == null) return true;
  return isStepModelSwapSignal(evt);
}

/**
 * zx_20261214_2 S3（腿一·换路留痕的**唯一写点**）：把**最终在用**的选型写回 `context_json.model_selection`。
 *
 * 口径（刻意一个字都不变）：
 *   · 只 `json_set` **一个键**（`$.model_selection`），**绝不整份覆写** `context_json`——目标/附件/方案等
 *     兄弟键不能被抹（与 `writeInjectionSlotsRecord` 同一把 json_set 纪律）；
 *   · 形状就是 `ModelSelection` 本身，**不追加**「换路时刻 / 换路来源」这类字段——那会变成第二套选型账；
 *   · 为什么「换路」也由这一处落：调用点在**全部换路（`tier2`/`tier3`/`sdk_fallback`/上下文升级）走完之后**，
 *     故写下去的就是任务真正在用的那个模型（落库 `model` ≡ 执行期 `modelResult.model_name`）；
 *   · 写失败返回 `false`、不抛——与上方会话行同一立场（记不上不阻断执行）。
 */
export interface ModelSelectionWriteDb {
  /** 只要求「能 prepare 出一条能 run 的语句」——不绑定具体驱动（better-sqlite3 / node:sqlite 都满足）。 */
  prepare(sql: string): { run(...args: unknown[]): unknown };
}

export function persistModelSelection(
  db: ModelSelectionWriteDb,
  taskId: string,
  selection: ModelSelection,
): boolean {
  try {
    db.prepare(
      "UPDATE wa_tasks SET context_json = json_set(COALESCE(context_json, '{}'), '$.model_selection', json(?)) WHERE id = ?",
    ).run(JSON.stringify(selection), taskId);
    return true;
  } catch {
    return false;
  }
}
