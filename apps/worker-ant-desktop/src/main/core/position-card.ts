/**
 * 岗位能力卡 v2（`plans/improve/zx_20261202_1.md` §4.1.2）——把"岗位"从**名字**变成**契约**。
 *
 * ## 为什么要有这张卡
 * 存量的 `wa_positions` 只有四段自由文本 + 少量开关（`description/skills_json/rules_json/knowledge_json/
 * tools_json/mcp_json/sandbox_scope/participate`）。它能描述"这个岗位叫什么"，但**约束不了执行**：
 * 谁来干、能用什么工具、能碰哪些数据、高危动作要谁点头、产出该长什么样——这些以前都散在
 * 调用方的 if 里。岗位卡把它们收成**一张可校验的表**。
 *
 * ## 三条设计纪律（本文件的"为什么"）
 * 1. **不猜默认值**（方案 §5 S1「迁移口径」）。存量记录里没有的字段一律 `null` + 进 `undeclared`。
 *    尤其是 `data_scope`：**绝不**补成 `{project_ids: [], paths: [], deny: []}`——那会被下游读成
 *    "已声明：仅本项目且不禁止任何路径"，把"没声明"伪装成"声明了最小权限"，是**最危险的一种默认值**。
 * 2. **`weight` / `participate` 不写进卡**。它们读节点设置（`node-identity` / `node-heartbeat`）**同一份**；
 *    卡里再存一份就是"同一件事两把尺"（承 `node-heartbeat.ts` 里"档位与接不接活读同一份许可"的教训）。
 *    所以本文件里**根本没有**这两个字段——用类型钉死，而不是靠自觉。
 * 3. **读不到 ≠ 不存在**。模型目录在 ANS 侧（`GET /api/v1/models`）、模板注册表尚未建模，
 *    本进程**没有同步读口**。这时校验记 `unverifiable` 而**不判错**——与 `position-skills.ts`
 *    里"旧库无此表 ⇒ 空（读不到不等于没有技能）"同一条纪律。
 *
 * 零依赖纯模块（不引 electron / better-sqlite3），故 rr 可直跑真实现。
 */

/** 卡上必须齐备的 **7 个**字段（`id`/`name` 是身份，`weight`/`participate` 读节点设置 ⇒ 都不在此列）。 */
export const POSITION_CARD_FIELDS = [
  'duties',
  'tools',
  'skills',
  'models',
  'data_scope',
  'approval_chain',
  'deliverable_templates',
] as const;
export type PositionCardField = (typeof POSITION_CARD_FIELDS)[number];

/** 职责条数上限（§4.1.2：非空，≤ 12 条）。超过就是"什么都管"＝什么都不管。 */
export const POSITION_DUTIES_MAX = 12;

/**
 * 高危动作词表（§4.1.2：高危动作**必须**有审批链）。
 * 只收"真会改变世界"的五类：推远端 / 上线 / 控设备 / 对外收信 / 采纳 RSI 改进。
 */
export const HIGH_RISK_ACTIONS = [
  'git_push',
  'deploy',
  'device_control',
  'external_inbound',
  'rsi_adopt',
] as const;
export type HighRiskAction = (typeof HIGH_RISK_ACTIONS)[number];

/** 按任务类绑模型与预算（`model_ref` 必须在册）。 */
export interface PositionCardModelBinding {
  /** 任务类（如 `code` / `document` / `research`）。 */
  task_class: string;
  /** 模型引用（ANS 侧的模型 id）。 */
  model_ref: string;
}

/**
 * 数据权限边界。
 * `deny` 是**必填**（可为空数组）：它是一个"显式声明"位——写了 `deny: []` 才是"我确认不禁止"，
 * 缺 `deny` 就不是声明而是残缺（校验里会报错）。
 */
export interface PositionCardDataScope {
  /** 允许作业的项目；缺省＝仅当前项目（默认最小）。 */
  project_ids?: string[];
  /** 允许读写的路径前缀（相对项目根）；缺省＝项目内全域但受沙箱档约束。 */
  paths?: string[];
  /** 显式禁止项（路径/字段/动作）。 */
  deny: string[];
}

/** 高危动作的审批人（`approver` 为空串 ＝ 等于没声明）。 */
export interface PositionCardApproval {
  action: string;
  approver: string;
}

/** 产出形态模板绑定（`template_id` 必须存在）。 */
export interface PositionCardTemplate {
  kind: string;
  template_id: string;
}

/**
 * 岗位能力卡 v2。
 *
 * ⚠ 刻意**没有** `weight` / `participate`（见文件头纪律 2）。
 */
export interface PositionCardV2 {
  id: string;
  name: string;
  /** 职责范围（做什么）。缺失 ⇒ `null`（不编造）。 */
  duties: string[] | null;
  /** 可用工具名（须在册）。空数组 ⇒ 同时进 `undeclared`（见 `buildPositionCard` 注释）。 */
  tools: string[];
  /** 已批技能名（真源＝`wa_position_skills` 的 `approved` 集合）。空＝当前无已批技能（**已声明**）。 */
  skills: string[];
  /** 按任务类绑模型。缺失 ⇒ `null`。 */
  models: PositionCardModelBinding[] | null;
  /** 数据权限边界。缺失 ⇒ `null`（**不**补最小默认值）。 */
  data_scope: PositionCardDataScope | null;
  /** 高危动作审批链。缺失 ⇒ `null`。 */
  approval_chain: PositionCardApproval[] | null;
  /** 产出形态模板。缺失 ⇒ `null`。 */
  deliverable_templates: PositionCardTemplate[] | null;
  /** 存量记录里**没声明**的字段（按 `POSITION_CARD_FIELDS` 顺序，如实列出；不是错误，是账）。 */
  undeclared: PositionCardField[];
}

/**
 * 卡构造的输入源：**结构化的存量岗位记录**（`Position` 可直接传入）+ 已批技能名。
 *
 * v2 字段在 `wa_positions` 里**还没有列**（本任务不改 DDL），所以它们全是可选的；
 * 有值就用值、没有就如实记 `undeclared`——这就是方案要的"迁移口径：不猜默认值"。
 */
export interface PositionCardSource {
  position: {
    id: string;
    name: string;
    description?: string | null;
    tools?: readonly string[] | null;
    duties?: readonly string[] | null;
    models?: readonly PositionCardModelBinding[] | null;
    dataScope?: PositionCardDataScope | null;
    approvalChain?: readonly PositionCardApproval[] | null;
    deliverableTemplates?: readonly PositionCardTemplate[] | null;
  };
  approvedSkillNames?: readonly string[] | null;
}

/** 清理字符串数组：去空、去空白项、保序（不排序：顺序是作者意图）。 */
function cleanStrings(raw: readonly unknown[] | null | undefined): string[] {
  if (!Array.isArray(raw)) return [];
  return raw.map((v) => (typeof v === 'string' ? v.trim() : '')).filter((v) => v.length > 0);
}

/**
 * 从存量岗位记录 + 已批技能**构造**岗位卡。
 *
 * 判定口径（三条，对应文件头纪律 1）：
 * - `skills`：真源是**已批**技能集合（有审批闸）。空数组＝"当前无已批技能"，是**已声明的事实**
 *   ⇒ 不计入 `undeclared`。
 * - `tools`：取存量列 `tools_json`（默认 `'[]'`）。`'[]'` 同时意味着"无限制"与"从未声明"，
 *   **两者不可区分**；v2 要的是契约 ⇒ 空数组一律记 `undeclared`（值仍给 `[]`，不编造"全部工具"）。
 * - 其余 v2 字段：库中无列 ⇒ 有值用值、无值 `null` + `undeclared`。
 */
export function buildPositionCard(src: PositionCardSource): PositionCardV2 {
  const p = src?.position;
  const undeclared: PositionCardField[] = [];

  const duties = cleanStrings(p?.duties);
  if (duties.length === 0) undeclared.push('duties');

  const tools = cleanStrings(p?.tools);
  if (tools.length === 0) undeclared.push('tools');

  // skills 恒为「已声明」（见上）；空数组不记 undeclared。
  const skills = cleanStrings(src?.approvedSkillNames);

  const models = Array.isArray(p?.models)
    ? p.models
        .filter((m): m is PositionCardModelBinding => !!m && typeof m === 'object')
        .map((m) => ({ task_class: String(m.task_class ?? '').trim(), model_ref: String(m.model_ref ?? '').trim() }))
    : null;
  if (!models || models.length === 0) undeclared.push('models');

  const scope = p?.dataScope && typeof p.dataScope === 'object'
    ? {
        ...(Array.isArray(p.dataScope.project_ids) ? { project_ids: cleanStrings(p.dataScope.project_ids) } : {}),
        ...(Array.isArray(p.dataScope.paths) ? { paths: cleanStrings(p.dataScope.paths) } : {}),
        deny: cleanStrings(p.dataScope.deny),
      }
    : null;
  if (!scope) undeclared.push('data_scope');

  const chain = Array.isArray(p?.approvalChain)
    ? p.approvalChain
        .filter((c): c is PositionCardApproval => !!c && typeof c === 'object')
        .map((c) => ({ action: String(c.action ?? '').trim(), approver: String(c.approver ?? '').trim() }))
    : null;
  if (!chain || chain.length === 0) undeclared.push('approval_chain');

  const templates = Array.isArray(p?.deliverableTemplates)
    ? p.deliverableTemplates
        .filter((t): t is PositionCardTemplate => !!t && typeof t === 'object')
        .map((t) => ({ kind: String(t.kind ?? '').trim(), template_id: String(t.template_id ?? '').trim() }))
    : null;
  if (!templates || templates.length === 0) undeclared.push('deliverable_templates');

  return {
    id: String(p?.id ?? '').trim(),
    name: String(p?.name ?? '').trim(),
    duties: duties.length > 0 ? duties : null,
    tools,
    skills,
    models: models && models.length > 0 ? models : null,
    data_scope: scope,
    approval_chain: chain && chain.length > 0 ? chain : null,
    deliverable_templates: templates && templates.length > 0 ? templates : null,
    // 顺序对齐 POSITION_CARD_FIELDS（剔除 skills）——账要能逐行读，不按"发现的顺序"。
    undeclared: POSITION_CARD_FIELDS.filter((f) => undeclared.includes(f)),
  };
}

/**
 * 校验用的**在册注册表**（由调用方注入，本模块不自己去查库/查网）。
 *
 * `knownModels` / `knownTemplateIds` 允许为 `null`：表示**本进程没有同步读口**
 * （模型目录在 ANS 的 `GET /api/v1/models`；交付模板注册表尚未建模）。
 * 这时不核验、记 `unverifiable`——不判错，也不假装核过。
 */
export interface PositionCardRefs {
  knownTools: readonly string[];
  knownSkills: readonly string[];
  knownModels: readonly string[] | null;
  knownTemplateIds: readonly string[] | null;
}

/** 校验结果：`missing`＝齐备率缺口，`errors`＝硬错误（每条以字段名开头），`unverifiable`＝本进程核不了的。 */
export interface PositionCardValidation {
  /** 齐备 ∧ 无硬错误。`unverifiable` 不影响 ok（读不到 ≠ 不存在）。 */
  ok: boolean;
  missing: PositionCardField[];
  errors: string[];
  unverifiable: PositionCardField[];
}

/**
 * 校验岗位卡（7 字段齐备率 + 在册校验 + 高危动作必须审批）。
 *
 * 判据逐条：
 * - `duties`：非空、每条非空、≤ 12 条；
 * - `tools`：非空（空＝未声明）；每个名字在 `knownTools` 里；
 * - `skills`：每个名字在 `knownSkills` 里（空数组合法——见 `buildPositionCard`）；
 * - `models`：`task_class`/`model_ref` 非空；`model_ref` 在 `knownModels` 里（注册表可读时）；
 * - `data_scope`：`deny` 必须是数组（缺 `deny` 视为残缺，不视为"不禁止"）；
 * - `approval_chain`：`action`/`approver` 非空；卡里声明了的高危动作（出现在 `tools`）**必须**有链；
 * - `deliverable_templates`：`kind`/`template_id` 非空；`template_id` 在 `knownTemplateIds` 里（可读时）。
 */
export function validatePositionCard(card: PositionCardV2, refs: PositionCardRefs): PositionCardValidation {
  const missing: PositionCardField[] = [];
  const errors: string[] = [];
  const unverifiable: PositionCardField[] = [];
  const knownTools = new Set(refs?.knownTools ?? []);
  const knownSkills = new Set(refs?.knownSkills ?? []);

  // ── duties ────────────────────────────────────────────────────
  if (!Array.isArray(card?.duties) || card.duties.length === 0) {
    missing.push('duties');
  } else {
    if (card.duties.length > POSITION_DUTIES_MAX) {
      errors.push(`duties: 条目超过 ${POSITION_DUTIES_MAX} 条（实测 ${card.duties.length} 条，职责过宽等于没有职责）`);
    }
    const blankAt = card.duties.findIndex((d) => typeof d !== 'string' || d.trim().length === 0);
    if (blankAt >= 0) errors.push(`duties: 第 ${blankAt + 1} 条为空（空条目等于没写）`);
  }

  // ── tools ─────────────────────────────────────────────────────
  const tools = Array.isArray(card?.tools) ? card.tools : [];
  if (tools.length === 0) missing.push('tools');
  for (const t of tools) {
    if (!knownTools.has(t)) errors.push(`tools: 工具「${t}」不在册（岗位不得声明注册表里没有的工具）`);
  }

  // ── skills（空合法：当前无已批技能是已声明的事实） ─────────────
  const skills = Array.isArray(card?.skills) ? card.skills : [];
  for (const s of skills) {
    if (!knownSkills.has(s)) errors.push(`skills: 技能「${s}」未获批或在册（岗位技能须先过审批闸）`);
  }

  // ── models ────────────────────────────────────────────────────
  if (!Array.isArray(card?.models) || card.models.length === 0) {
    missing.push('models');
  } else {
    if (refs?.knownModels == null) {
      unverifiable.push('models');
    } else {
      const known = new Set(refs.knownModels);
      for (const m of card.models) {
        if (!m.task_class) errors.push('models: task_class 为空（按任务类绑模型，缺任务类等于绑不上）');
        if (!m.model_ref) errors.push(`models: task_class「${m.task_class || '?'}」缺 model_ref`);
        else if (!known.has(m.model_ref)) errors.push(`models: model_ref「${m.model_ref}」不在册`);
      }
    }
  }

  // ── data_scope ────────────────────────────────────────────────
  const scope = card?.data_scope ?? null;
  if (!scope) {
    missing.push('data_scope');
  } else {
    if (!Array.isArray(scope.deny)) {
      errors.push('data_scope: 缺 deny（deny 必须是数组；缺省不等于放开，缺就是残缺）');
    }
    if (scope.project_ids !== undefined && !Array.isArray(scope.project_ids)) {
      errors.push('data_scope: project_ids 必须是数组（缺省＝仅本项目）');
    }
    if (scope.paths !== undefined && !Array.isArray(scope.paths)) {
      errors.push('data_scope: paths 必须是数组');
    }
  }

  // ── approval_chain（含"高危动作必须有链"） ─────────────────────
  const chain = Array.isArray(card?.approval_chain) ? card.approval_chain : [];
  if (!Array.isArray(card?.approval_chain) || card.approval_chain.length === 0) {
    missing.push('approval_chain');
  } else {
    for (const c of chain) {
      if (!c.action) errors.push('approval_chain: action 为空');
      if (!c.approver) errors.push(`approval_chain: 动作「${c.action || '?'}」缺 approver（无人点头＝没有链）`);
    }
  }
  // 高危动作的判据：**卡里声明了这类能力**（出现在 tools）就必须有对应链——没能力也就无所谓审批。
  for (const action of HIGH_RISK_ACTIONS) {
    if (!tools.includes(action)) continue;
    if (!chain.some((c) => c.action === action && !!c.approver)) {
      errors.push(`approval_chain: 高危动作「${action}」未声明审批人（高危动作必须有链）`);
    }
  }

  // ── deliverable_templates ─────────────────────────────────────
  const templates = Array.isArray(card?.deliverable_templates) ? card.deliverable_templates : [];
  if (!Array.isArray(card?.deliverable_templates) || card.deliverable_templates.length === 0) {
    missing.push('deliverable_templates');
  } else {
    if (refs?.knownTemplateIds == null) {
      unverifiable.push('deliverable_templates');
    } else {
      const known = new Set(refs.knownTemplateIds);
      for (const t of card.deliverable_templates) {
        if (!t.kind) errors.push('deliverable_templates: kind 为空');
        if (!t.template_id) errors.push(`deliverable_templates: kind「${t.kind || '?'}」缺 template_id`);
        else if (!known.has(t.template_id)) errors.push(`deliverable_templates: 模板「${t.template_id}」不存在`);
      }
    }
  }

  return {
    ok: missing.length === 0 && errors.length === 0,
    missing: POSITION_CARD_FIELDS.filter((f) => missing.includes(f)),
    errors,
    unverifiable: POSITION_CARD_FIELDS.filter((f) => unverifiable.includes(f)),
  };
}
