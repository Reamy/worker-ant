/**
 * zx_20260910_3 M1 (2026-09-10)「名实相符」：验收核对的结局账实。
 *
 * 病根（G1，真库实证）：`checkAcceptanceCriteria` 此前用**同一个 `null`** 承载四种互斥结局——
 * 无模型 / LLM 未吐 JSON / 核对异常 / **真通过**；而落库只在"真通过"那一支。调用方无从分辨，
 * 一律记 `[PASS] 验收标准已核对达成` ⇒ 132 任务里 `acceptance_check` 写入数 **0**、
 * `acceptance_verified=1` **0**，却有 3 条"验收达成"的痕（名与实脱钩）。
 *
 * 治法（维特根斯坦§243「私人语言不可能」——意义即用法，四种结局必须各有其名；
 *       道德经·七十一章「知不知，上；不知知，病」——没核验就如实记"没核验"，不冒名通过）：
 *   1. 结局拆为可判定的判别式联合 `AcceptanceOutcome`（M1a）；
 *   2. **四个出口都落账**，载荷带 `verified` 布尔——让"没核验"与"核验通过"不再共用无名返回值；
 *   3. `isAcceptanceVerified` 是全系统**唯一**的"这份验收算不算验过"判据，供下游各读点共用（M1c），
 *      防"只加记录不改下游 ⇒ 下游按 checked_at 认已验证 ⇒ 把冒名 PASS 换成冒名 ✓"（头重脚轻）。
 *
 * 本模块只依赖 `better-sqlite3` 类型，不引 electron／不引 ai，供受控回归跑真实现。
 */
import type Database from 'better-sqlite3';
// zx_20261118_2 M5「豁」：用户逐条豁免的纯判据（零依赖）。引擎只读、只套用；写口在 GUI。
import { applyAcceptanceWaivers, type AcceptanceWaiverItem } from './acceptance-waiver.js';

/** 单条验收标准的 LLM 原始结论 */
export interface AcceptanceCheckItem {
  criterion?: string;
  passed?: boolean;
  reason?: string;
  /**
   * zx_20261105_1 M1：该结论引用的证据（`run:<id>`、文件路径、会话行任取）。
   * 运行类判据**必须**至少引用一条本任务账上的 `run:<id>`——没有就强制 `passed:false`。
   * 旧模型输出没有这个键 ⇒ 为空，非运行类判据不受影响（fail-open）。
   */
  evidence_refs?: string[];
  /** 由 `enforceEvidenceBoundChecks` 落下：这条是"缺运行证据"被降级的，不是模型自判未过 */
  evidence_missing?: boolean;
  /**
   * zx_20261118_2 M5：用户已对这**一条未达项**作出豁免裁定。
   * ⚠ 只加标记、**不改 `passed`**——豁免是"人担了这条"，不是"模型判它过了"；
   * 账上仍留 `passed:false` 供复盘，`waived_total` 单独计数。
   */
  waived?: boolean;
  /**
   * zx_20261208_3「映」（艾宾浩斯·收口当屏即时复现）：该条目绑定的**执行证据原文**。
   * 由 `attachCommandEvidence` 在落账时从 `run:<id>` 物化——命令、退出码、输出尾。
   * 为何在落账时物化而非展示时再查：`wa_task_runtime_evidence` 默认只取最近 20 条，
   * 留到事后查会让「凭什么通过」在证据被挤掉后变成空引用——结论与证据须同刻落定、永不失联。
   * 旧载荷 / 未绑定 run 的条目（纯文档判据）无此三键 ⇒ 读点一律容忍缺席。
   */
  command?: string;
  exit_code?: number | null;
  output_tail?: string;
}

/**
 * 未取得结论的成因（互斥且可判定）。
 *
 * zx_20260915 P0-2(a)（维特根斯坦·意义即用法）增 `'no_criteria'`：**「没设验收标准」也是一种结局**，
 * 且与"验过了"必须**不同名**。此前它连一种结局都不是——`if (acceptanceCriteria.trim())` 直接跳过，
 * 于是真库 150/162（93%）任务既无标准、也无任何一笔账，界面上与"完成 + 95 分"长得一样。
 *
 * zx_20260916 M1（维特根斯坦「家族相似」不得混名 / 道德经·七十一章「知不知，上」）增
 * `'no_user_criteria'`：**「用户没许诺判据，但引擎已代拟并逐条自核」**与 `'no_criteria'`
 * （**无人许诺、也无从代拟**）是**两回事**，各有其名。真库实测：completed 且
 * `acceptance_criteria` 为空者 **151 条**，而账上仅 2 笔——账本第一笔就是"无人许诺"。
 * 规划类任务本职即产出方案，"方案已写入指定路径"这类判据**客观存在且可机检**，
 * 缺的只是"有人把它落成判据"这一动作。
 */
export type AcceptanceUnverifiedReason = 'no_model' | 'no_json' | 'error' | 'empty_checks' | 'no_criteria' | 'no_user_criteria' | 'output_insufficient' | 'criteria_path_missing' | 'criteria_echo_missing';

/** 判据的**来源**（`criteria_source`）。`declared`＝用户/上游许诺；`engine_proposed`＝引擎代拟。 */
export type AcceptanceCriteriaSource = 'declared' | 'engine_proposed';

/** 代拟判据的逐条自核结论。`basis` 记**代拟依据**——凭空无据者不得入列（见 `proposeAcceptanceCriteria`）。 */
export interface ProposedCriterionCheck {
  criterion: string;
  /** 该判据是从任务自身何处派生的（标题/描述/在册产出物）——"凭空代拟"的反证锚点 */
  basis: string;
  passed: boolean;
  note?: string;
}

/** zx_20261208_3「映」：条目绑定的执行证据原文（命令 / 退出码 / 输出尾）。落账时物化，供收口当屏回显。 */
export interface CommandEvidenceView {
  /** 绑定的执行命令原文（未绑定 run 的纯文档判据无此键） */
  command?: string;
  /** 该命令的退出码（`null` = 不明，如被守卫拒绝/超时无退出码） */
  exit_code?: number | null;
  /** 该命令的输出尾（逐字保留；未通过项据此看失败原文） */
  output_tail?: string;
}

/** 单条核对项的展示形态（`payload.items[]`）。**只展示**，判据与计数仍走 `passed/failed` 旧形。 */
export interface AcceptanceCheckItemView extends CommandEvidenceView {
  criterion: string;
  passed: boolean;
  reason?: string;
  evidence_refs?: string[];
  /** zx_20261118_2 M5：用户已豁免这一条（`passed` 仍为 false，不伪造通过） */
  waived?: boolean;
}

/** 落 `ctxJson.acceptance_check` 的载荷。`verified` 是下游唯一的"算不算验过"判据 */
export interface AcceptanceCheckPayload {
  checked_at: string;
  verified: boolean;
  criteria_total: number;
  passed_total: number;
  /**
   * zx_20261218_2 B2（M-22）：**判据文本条数**（`splitCriteriaLines(criteria).length`）——
   * 未核验早退（`criteria_path_missing` 等）仍保持 `criteria_total: 0`（不得伪造 0/0 达成），
   * 但面板/看板需要知道"实际有 N 条判据未判" ⇒ 另记此键（仅 >0 出现；旧载荷无）。
   */
  declared_criteria_total?: number;
  passed: string[];
  failed: Array<{ criterion: string; reason: string; evidence_refs?: string[]; waived?: boolean } & CommandEvidenceView>;
  /**
   * zx_20261118_2 M5：用户已豁免的未达项数（>0 才出现；旧载荷无此键）。
   * `passed_total` 仍是**模型判过**的条数，不把豁免并进去——豁免与通过是两本账。
   */
  waived_total?: number;
  /** zx_20261109_1 B5：逐条明细（含证据引用）。旧载荷没有此键 ⇒ 读点须容忍缺席。 */
  items?: AcceptanceCheckItemView[];
  /**
   * zx_20261109_1 B5：判据回显缺失计数（仅 `criteria_echo_missing` 时出现）。
   * = 模型没给判据文本且无法按输入次序回填的条数 + 输入有而模型少回的条数。
   */
  criteria_echo_missing?: number;
  /** 仅 `verified=false` 时出现：说明"为什么没核验" */
  reason?: AcceptanceUnverifiedReason;
  /** A_20261205_5：`reason==='error'` 时的异常分型/截断消息（可追痕；旧载荷无此键）。 */
  error?: { kind: string; message: string };
  /**
   * 判据来源。**仅 `'engine_proposed'` 时出现**——缺席即"用户/上游许诺"（存量载荷亦如此，
   * 故读点一律走 `criteriaSourceOf`，不各自判 `undefined`）。沿用本文件既有形态
   * （`AcceptanceSummary.reason` 亦"仅一种状态出现"），不为此给存量载荷加迁移。
   */
  criteria_source?: AcceptanceCriteriaSource;
  /** 代拟的判据文本（`criteria_source==='engine_proposed'` 时出现） */
  proposed?: string[];
  /** 代拟判据的逐条自核结论（同上）。**自核 ≠ 验收**——`verified` 恒为 false */
  proposed_checked?: ProposedCriterionCheck[];
  /** zx_20261105_1 M1：因"缺运行证据"被强制降级的条目数（>0 才出现；旧读者忽略） */
  evidence_missing?: number;
  /**
   * zx_20261109_1 B4：判据引用、但在工作目录中**不存在**的路径（仅 `criteria_path_missing` 时出现）。
   * 与 `reason` 配套：成因是"题指着不存在的东西"（判据缺陷），不是"交付缺陷"。
   */
  criteria_path_missing?: string[];
  /**
   * zx_20261110_2 B6：**多命中、不解析**的判据引用（仅 `criteria_path_missing` 时出现）。
   * 与 `criteria_path_missing` 并存（它们同样"没解析成功"），但成因不同：
   * 那边是"哪里都没有"，这边是"有好几个候选，不知道指的是哪一个"——不猜。
   */
  ambiguous_paths?: string[];
  /**
   * zx_20261110_2 B6：判据引用最终**落到了哪个真实文件**、**凭什么来源**解析成功
   * （`own` / `working_dir` / `project_deliverable:<taskId>`）。只收**非 own** 的成功解析——
   * own 是旧口径的常态，不必逐条上账；跨任务/快照解析才是本轮要"核得清"的增量。
   */
  criteria_path_resolved?: Array<{ ref: string; resolved_as: string; resolved_from: string }>;
}

/**
 * `criteria_source` 的唯一读点。**缺席一律读作 `'declared'`**——
 * 存量载荷（含 zx_20260915 及更早）本就没有该键，含义正是"由任务上写的判据核验"。
 * 各读点不得自己判 `undefined`（防"同一判据两处手抄"）。
 */
export function criteriaSourceOf(ac: AcceptanceCheckLike | undefined): AcceptanceCriteriaSource {
  return ac?.criteria_source === 'engine_proposed' ? 'engine_proposed' : 'declared';
}

/** 验收核对的四种结局 */
export type AcceptanceOutcome =
  | { ran: true; passed: true }
  | { ran: true; passed: false; block: string }
  | { ran: false; reason: AcceptanceUnverifiedReason };

/** 成因码 → 人可读短语（供 `[WARN]` 文案与面板展示） */
export const UNVERIFIED_REASON_LABEL: Record<AcceptanceUnverifiedReason, string> = {
  no_model: '无可用模型',
  no_json: '模型未输出可解析的核对结论',
  error: '核对过程异常',
  // zx_20261105_1 M1：模型确实回了数组，但一条核对项都没有。空数组不是"全部通过"，
  //   而是一笔没有内容的账——与"有题没判成"同列，不得冒名 0/0 达成。
  empty_checks: '模型未给出任何核对项（空判据）',
  no_criteria: '未设验收标准',
  no_user_criteria: '无人许诺判据（引擎已代拟，代拟≠许诺）',
  // zx_20260920_1 M3（面二）: 本 run 在「产出内容不充分」闸上就 return 了，**从未进入验收判定**。
  //   与上五码都不同名：既不是没模型/没吐 JSON/异常，也不是"无人许诺判据"（判据可能就是有的，只是这轮没走到）。
  output_insufficient: '产出内容不充分，未进入验收判定',
  // zx_20261109_1 B4：判据引用了工作目录中不存在的路径（真库标本 `b8310097`：判据写 `.wxml`，
  //   仓库实为 Vue `.vue`）。不冒充通过，也不冒充未达成。
  // zx_20261221_2 B6（M-17）：文案不再武断判据缺陷——可能是判据路径笔误（如写 `main/index.ts`），
  //   也可能是交付尚未产出该文件（如 S1 首轮 rr 脚本未创建）；两可如实说，判卷仍按未核记账。
  criteria_path_missing: '判据引用的路径在仓库中不存在（可能是判据路径笔误，或交付尚未产出该文件）',
  // zx_20261109_1 B5：模型回了核对项，但没给判据文本、又无法按输入判据次序一一回填（真库标本
  //   `d75a21ae`：`criteria_total=5`、`passed_total=5` 而 `passed:[]`——计数与明细打架）。
  //   与 `empty_checks` 的区别：那边**一条都没有**，这边有结论但说不清对应哪条判据。
  criteria_echo_missing: '模型回话的核对项无法与输入判据一一对应（判据回显缺失）',
};

/**
 * zx_20261109_1 B4：成因码 + 载荷 → 人可读短语（**唯一读点**）。普通码直接取词表；
 * `criteria_path_missing` 额外列出判据里写了但不存在的路径（最多 5 条，其余以「等 N 条」收口）。
 */
export function unverifiedReasonText(ac: AcceptanceCheckLike | undefined): string {
  const reason = ac?.reason;
  const base = reason ? (UNVERIFIED_REASON_LABEL[reason] || '原因未记录') : '原因未记录';
  if (reason === 'criteria_echo_missing') {
    const n = Number(ac?.criteria_echo_missing) || 0;
    return n > 0 ? `${base}：${n} 条判据无法与模型回话一一对应` : base;
  }
  const missing = Array.isArray(ac?.criteria_path_missing)
    ? ac!.criteria_path_missing!.filter((p) => typeof p === 'string' && p.trim())
    : [];
  if (reason !== 'criteria_path_missing' || missing.length === 0) return base;
  const shown = missing.slice(0, 5).join('、');
  // zx_20261110_2 B6：两类成因分开说——「哪里都没有」与「多命中不猜」不是一句"不存在"能混过去的；
  //   另有经其他任务/快照解析成功的那部分也如实点名（"缺 2 条，另有 3 条已解析"比"缺 5 条"更接近事实）。
  const amb = Array.isArray(ac?.ambiguous_paths) ? ac!.ambiguous_paths!.filter((p) => typeof p === 'string' && p.trim()) : [];
  const ambNote = amb.length > 0 ? `（其中 ${amb.length} 条有多个同名候选，不猜指向哪一个）` : '';
  const cross = Array.isArray((ac as { criteria_path_resolved?: unknown })?.criteria_path_resolved)
    ? ((ac as { criteria_path_resolved?: Array<{ resolved_from?: string }> }).criteria_path_resolved ?? [])
      .filter((x) => String(x?.resolved_from ?? '').startsWith('project_deliverable:')).length
    : 0;
  const crossNote = cross > 0 ? `；另有 ${cross} 条已按同项目其他任务登记的产出物解析` : '';
  return `${base}：${shown}${missing.length > 5 ? ` 等 ${missing.length} 条` : ''}${ambNote}${crossNote}`;
}

/**
 * 真核验载荷（`verified: true`）。逐条保留通过项 criterion 文本 + 拒收项 reason，供「验收标准核对」面板复盘。
 * 全系统唯一实现（原在 agent-executor.ts，zx_20260910_3 M1 迁入本模块与未核验载荷并列——
 * 让"真核验"与"没核验"两种载荷在同一处成对定义，谁也不能只改一半）。
 */
/**
 * zx_20261208_1 D1 残留（维特根斯坦「意义即用法」）：这一行是不是**纯标注/标题**、而不是一条判据。
 *
 * 病根：判据文本常以一行说明开头（如 `（实施轮执行）：`、`验收判据：`）。旧实现把它按行算成一条判据，
 * 与模型回话的真判据数对不上 ⇒ `criteria_echo_missing` ⇒ 假暂停（S1 实测 5 条 vs 4 条真判据）。
 *
 * 只丢「光秃秃一个标题/注解」：整行是括号注解，或整行以冒号结尾且冒号前没有命令原文 / 编号标记 /
 * `§` / 反引号 / 句读（成句）。真判据（含命令、`# X1`、`- `、成句）一律保留——反证样本见
 * `rr_zx_20261208_1_fix_b1`。
 */
function isBareHeadingLine(line: string): boolean {
  const s = line.trim();
  if (!s) return false;
  // ① 整行就是一个括号注解（可带结尾冒号）：`（实施轮执行）：` / `(impl):`
  if (/^（[^）]{0,20}）[：:]?$/.test(s) || /^\([^)]{0,20}\)[：:]?$/.test(s)) return true;
  // ② 整行以冒号结尾，且冒号前没有可执行命令原文 / 编号 / `§` / 反引号 / 成句内容。
  if (!/[：:]$/.test(s)) return false;
  const body = s.replace(/[：:]$/, '').trim();
  if (!body) return true;
  // 编号/列表标记 ⇒ 真判据（`# 1)`、`1.`、`- `、`# B1`）
  if (/^(?:#+\s*)?(?:\d{1,2}[.)、]|[-*•]\s+)/.test(s)) return false;
  if (/^(?:#+\s*)?[A-Z]\d{1,2}\b/.test(s)) return false;
  // `§` 或反引号命令原文 ⇒ 真判据
  if (/§/.test(body) || /`[^`]+`/.test(body)) return false;
  // 句中含已知命令首词 ⇒ 真判据（不要求行首：`运行 grep … 并核对：`）
  if (/\b(?:grep|rg|cat|ls|find|sed|awk|head|tail|wc|python3?|node|pnpm|npm|npx|yarn|tsx|vitest|jest|pytest|mvn|gradle|java|go|cargo|make|bash|sh|git)\b/.test(body)) return false;
  // 含句读标点 = 成句，不是标题
  // zx_20261215_3 B2（M-08）：括号里的注解不算句读——`受控回归新增标本（rr 直跑真实现，不 mock）：`
  //   的逗号在括号内，整行仍是纯小标题，不得因此被留成独立判据。先剔除中英文括号组再判句读，
  //   括号外的成句标点照旧保留（反证：`核对（甲），再确认：` 仍算真判据）。
  const bare = body.replace(/（[^）]*）/g, '').replace(/\([^)]*\)/g, '');
  if (/[，。；！？、,;!?]/.test(bare)) return false;
  return true;
}

/**
 * zx_20261109_1 B5：把任务上的验收标准文本拆成**有序判据行**（按换行；去空白、丢空行）。
 * 模型回话缺 `criterion` 时按这个次序回填——次序即输入次序，不重排、不猜语义。
 */
export function splitCriteriaLines(criteria: string | null | undefined): string[] {
  const lines = String(criteria ?? '')
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter(Boolean)
    // zx_20261208_1 D1 残留：纯标注/标题行不是判据（见 `isBareHeadingLine`），先丢再分组。
    .filter((s) => !isBareHeadingLine(s));
  if (lines.length === 0) return [];
  // zx_20261207_1 S2：方案里的验收常是「# 1) … + 命令 + # 当前…」的代码块。旧实现把**每一行**
  //   都当一条判据（S1 被拆成 22 条），模型只回 7 条主判据 ⇒ deficit ⇒ criteria_echo_missing。
  //   现在按**编号/列表标记**分组：`# 1)` / `1)` / `1.` / `- ` / `* ` 起新条，
  //   其后的命令、注释（如 `# 当前…`）并入所属判据；无任何标记时保留旧口径（逐行）。
  // zx_20261208_1 D1：另认**字母编号头** `# B1` / `#A3` / `## G7`（`#` + 单大写字母 + 1–2 位数字）。
  //   否则这类主判据被当普通行并入上一条 ⇒ 条数虚少/错位 ⇒ criteria_echo_missing 假暂停。
  //   不误伤：`x86`/`grep`/`bash` 无 `#`；`# 期望`/`# 当前`（`#` 后为中文/小写）不匹配 ⇒ 并入所属判据。
  // zx_20261208_6 S1-1：再认**圆圈号** `①–⑳`（可带 `#` 前缀）。zx_20261208_5 的 S1/S2 判据写成
  //   `# ① 标题` + 下一行命令；旧 MARKER 不认圆圈号 ⇒ 6 条被判成 12 条 ⇒ criteria_echo_missing。
  //   圆圈号只作分组标记，行文本原样保留（不吞内容）。
  const MARKER = /^(?:(?:#+\s*)?(?:\d{1,2}[.)、]|[①-⑳]|[-*•]\s+)|#+\s*[A-Z]\d{1,2}\b)/;
  if (!lines.some((l) => MARKER.test(l))) return lines;
  const first = lines.findIndex((l) => MARKER.test(l));
  const out: string[] = [];
  // 首个标记前的头部（`**Sx 验收判据**` / ```bash）并入**第 1 条**，不单独成条。
  let cur: string[] = lines.slice(0, first);
  const body = lines.slice(first);
  for (let i = 0; i < body.length; i++) {
    const line = body[i]!;
    if (i > 0 && MARKER.test(line) && cur.length > 0) {
      out.push(cur.join('\n'));
      cur = [];
    }
    cur.push(line);
  }
  if (cur.length > 0) out.push(cur.join('\n'));
  return out;
}

/** 回填结果（`alignChecksToCriteria`）。 */
export interface CriteriaAlignment {
  /** 按输入次序回填文本后的条目（缺 `criterion` 且对得上的已补齐） */
  checks: AcceptanceCheckItem[];
  /** 判据总数（有输入次序时取 `max(输入条数, 模型条数)`） */
  criteriaTotal: number;
  /** 回显缺失总数 = 仍无判据文本的条目 + 输入有而模型少回的条数 */
  echoMissing: number;
  /** 回填后仍无判据文本的条目数（模型多回、且对应不上输入） */
  unfilled: number;
  /** 输入有而模型少回的条数 */
  deficit: number;
}

/**
 * zx_20261109_1 B5（G12 · 维特根斯坦「意义即用法」）：**模型回话 → 输入判据**的对齐。
 *
 * 规则（zx_20261215_3 B2 · M-08 增强）：
 *   ① 模型已给出非空 `criterion` 的条目，先按**归一化文本同一性**（trim + 折叠空白）对未用的输入判据
 *      做全等匹配；无全等时，允许**唯一**一条「互为子串且较短者 ≥4 字」的未用输入判据（多处命中不猜）；
 *   ② 只有仍无 `criterion` 的条目，才按输入次序从**尚未被匹配占用**的判据里依次补上（只补文本，不改判）；
 *   ③ 对不上任何输入判据的非空文本原样保留（不重写、不猜测）；
 *   ④ 没有输入次序时原样返回（旧行为）。仍有条目补不出文本、或输入比模型多 ⇒ 记 `echoMissing`，
 *      由调用方落 `criteria_echo_missing`（条数对不上就不许说"全过"）。
 */
export function alignChecksToCriteria(
  checks: AcceptanceCheckItem[],
  criteriaOrder?: readonly string[] | null,
): CriteriaAlignment {
  const order = Array.isArray(criteriaOrder)
    ? criteriaOrder.map((s) => String(s ?? '').trim()).filter(Boolean)
    : [];
  if (order.length === 0) {
    return { checks, criteriaTotal: checks.length, echoMissing: 0, unfilled: 0, deficit: 0 };
  }
  const norm = (s: string): string => s.replace(/\s+/g, ' ').trim();
  const orderNorm = order.map(norm);
  const used = new Array<boolean>(order.length).fill(false);
  // 第一遍：非空 criterion 条目先按文本与未用的输入判据配对（顺序错配不再误判回显缺失）。
  const out: AcceptanceCheckItem[] = [];
  for (const c of checks) {
    const raw = String(c.criterion ?? '');
    const text = raw.trim();
    if (!text) { out.push(c); continue; }
    const nt = norm(text);
    let matched = -1;
    if (nt) {
      for (let i = 0; i < order.length; i++) {
        if (!used[i] && orderNorm[i] === nt) { matched = i; break; }
      }
      if (matched < 0 && nt.length >= 4) {
        const hits: number[] = [];
        for (let i = 0; i < order.length; i++) {
          if (used[i]) continue;
          const no = orderNorm[i]!;
          if (no.length >= 4 && (nt.includes(no) || no.includes(nt))) hits.push(i);
        }
        if (hits.length === 1) matched = hits[0]!;
      }
    }
    if (matched >= 0) used[matched] = true;
    out.push(text === c.criterion ? c : { ...c, criterion: text });
  }
  // 第二遍：无 criterion 的条目才按未用输入判据的输入次序补齐。
  let cursor = 0;
  const aligned = out.map((c) => {
    if (String(c.criterion ?? '').trim()) return c;
    while (cursor < order.length && used[cursor]) cursor++;
    if (cursor >= order.length) return c;
    const fill = order[cursor]!;
    used[cursor] = true;
    cursor++;
    return { ...c, criterion: fill };
  });
  const unfilled = aligned.filter((c) => !String(c.criterion ?? '').trim()).length;
  const deficit = Math.max(0, order.length - aligned.length);
  return {
    checks: aligned,
    criteriaTotal: Math.max(order.length, aligned.length),
    echoMissing: unfilled + deficit,
    unfilled,
    deficit,
  };
}

/** zx_20261208_3「映」：把条目的执行证据原文（命令/退出码/输出尾）复制进展示形。**仅在有值时出现**。 */
function commandEvidenceOf(c: AcceptanceCheckItem): CommandEvidenceView {
  return {
    ...(typeof c.command === 'string' && c.command.trim() ? { command: c.command } : {}),
    ...(c.exit_code !== undefined ? { exit_code: c.exit_code } : {}),
    ...(typeof c.output_tail === 'string' && c.output_tail ? { output_tail: c.output_tail } : {}),
  };
}

/** 条目 → 展示视图（`payload.items[]`）。 */
function toCheckItemView(c: AcceptanceCheckItem): AcceptanceCheckItemView {
  const criterion = String(c.criterion ?? '').trim();
  const reason = String(c.reason ?? '').trim();
  const refs = Array.isArray(c.evidence_refs)
    ? c.evidence_refs.map((r) => String(r ?? '').trim()).filter(Boolean)
    : [];
  return {
    criterion: criterion || '未命名',
    passed: c.passed !== false,
    ...(reason ? { reason } : {}),
    ...(refs.length > 0 ? { evidence_refs: refs } : {}),
    ...(c.waived ? { waived: true } : {}),
    ...commandEvidenceOf(c),
  };
}

/** 拒收项 → `failed[]` 条目（保留证据引用；zx_20261109_1 B5）。 */
function toFailedEntry(c: AcceptanceCheckItem): { criterion: string; reason: string; evidence_refs?: string[]; waived?: boolean } & CommandEvidenceView {
  const refs = Array.isArray(c.evidence_refs)
    ? c.evidence_refs.map((r) => String(r ?? '').trim()).filter(Boolean)
    : [];
  return {
    criterion: String(c.criterion ?? '').trim() || '未命名',
    reason: String(c.reason ?? '').trim() || '未说明',
    ...(refs.length > 0 ? { evidence_refs: refs } : {}),
    ...(c.waived ? { waived: true } : {}),
    ...commandEvidenceOf(c),
  };
}

export function buildAcceptanceCheckPayload(
  checks: Array<{ criterion?: string; passed?: boolean; reason?: string; evidence_refs?: string[]; evidence_missing?: boolean; waived?: boolean } & CommandEvidenceView>,
  checkedAt: string = new Date().toISOString(),
  criteriaOrder?: string[] | null,
  /** zx_20261110_2 B6：判据路径的**非 own** 解析结果（跨任务/快照）——真核验载荷也带这笔账。 */
  extra?: { criteriaPathResolved?: Array<{ ref: string; resolved_as: string; resolved_from: string }> },
): AcceptanceCheckPayload {
  const aligned = alignChecksToCriteria(checks, criteriaOrder);
  const evidenceMissing = aligned.checks.filter((c) => c.evidence_missing === true).length;
  const items = aligned.checks.map(toCheckItemView);
  const failedAll = aligned.checks.filter((c) => c.passed === false);
  const failed = failedAll.map(toFailedEntry);
  // zx_20261118_2 M5：豁免是**用户裁定**，与模型判过（passed_total）分开记；
  //   failed[] 条目保留 `waived:true`，UI 据此把「✗ 未达」与「⚑ 已豁免」分列。
  const waivedTotal = aligned.checks.filter((c) => c.waived === true).length;
  // zx_20261110_2 B6：**非 own** 的判据路径解析账（跨任务/快照）与结论同载——结论之外，
  //   还要答得出"这条题指向的文件到底是哪一个、凭什么认定它就是这个"。
  const resolvedEvidence = (extra?.criteriaPathResolved ?? [])
    .filter((r) => r && typeof r.ref === 'string' && r.ref.trim() && typeof r.resolved_as === 'string' && r.resolved_as.trim())
    .map((r) => ({ ref: r.ref, resolved_as: r.resolved_as, resolved_from: String(r.resolved_from ?? '') }))
    .filter((r) => r.resolved_from);
  // zx_20261109_1 B5：条数对不上 ⇒ **不许说验过**（真库标本 `d75a21ae` 的 `5/5 + passed:[]` 即此）。
  //   能对应的条目照实计入 `passed/failed`，对不上的单独列进 `failed`（原因写"判据回显缺失"）。
  if (aligned.echoMissing > 0) {
    const counted = aligned.checks.filter((c) => String(c.criterion ?? '').trim());
    const countedPassed = counted.filter((c) => c.passed !== false);
    const unfilledEntries = aligned.checks
      .filter((c) => !String(c.criterion ?? '').trim())
      .map(() => ({ criterion: '未命名', reason: '判据回显缺失：模型未给出判据文本，无法与输入判据对应' }));
    return {
      checked_at: checkedAt,
      verified: false,
      reason: 'criteria_echo_missing',
      criteria_total: aligned.criteriaTotal,
      passed_total: countedPassed.length,
      passed: countedPassed.map((c) => String(c.criterion ?? '').trim()).filter(Boolean),
      failed: [...failed, ...unfilledEntries],
      items,
      criteria_echo_missing: aligned.echoMissing,
      ...(evidenceMissing > 0 ? { evidence_missing: evidenceMissing } : {}),
      ...(waivedTotal > 0 ? { waived_total: waivedTotal } : {}),
      ...(resolvedEvidence.length > 0 ? { criteria_path_resolved: resolvedEvidence } : {}),
    };
  }
  return {
    checked_at: checkedAt,
    // zx_20261105_1 M1：`verified` **由结论派生**——此前硬编码 true，于是空数组被记成
    //   "0/0 已达成"，模型一个拒收项都不给也照样算验过。没有条目 = 没有结论。
    //   ⚠ 它表示"这轮真判过"（无论通过/拒收），**不是**"全部通过"：全通过与否由
    //   `failed.length === 0` 在载荷里表达，`acceptanceVerdictOf` 再据 passed/total 分 passed/failed。
    //   若把 verified 同时当"全过"，拒收载荷会掉进 not_checked，压分与失败暂停全部失效。
    verified: aligned.checks.length > 0,
    criteria_total: aligned.criteriaTotal,
    passed_total: aligned.checks.length - failedAll.length,
    passed: aligned.checks.filter((c) => c.passed !== false).map((c) => String(c.criterion ?? '').trim()).filter(Boolean),
    failed,
    items,
    ...(evidenceMissing > 0 ? { evidence_missing: evidenceMissing } : {}),
    ...(waivedTotal > 0 ? { waived_total: waivedTotal } : {}),
    ...(resolvedEvidence.length > 0 ? { criteria_path_resolved: resolvedEvidence } : {}),
  };
}

/**
 * zx_20261030_2 M4（墨经·「举，拟实也」/ 维特根斯坦·意义即用法）: **验收未达的摘要**，
 * 判据与理由**同价**——不把「因为什么没过」丢在账本里。
 *
 * 病根（§1.6 D5）：`payload.failed[]` 早已带 `{criterion, reason}`，但记忆与 pitfall 卡都只取
 * `criterion` 拼一串判据名 ⇒ 下一棒只看到"哪几条没过"，看不到"为何没过"，于是只能重犯同一错。
 *
 * 格式固定（**一处真源**，两个写口共用同一个字符串）：`判据（原因）`，多条以 `；` 连接；
 * 最多 `max` 条，其余以 `另 N 条` 收口；criterion/reason 为空分别记 `未命名`/`（未说明）`——
 * 与 `buildAcceptanceCheckPayload` 的既有默认一致。
 */
export function summarizeAcceptanceFailures(
  failed: ReadonlyArray<{ criterion?: string; reason?: string }>,
  max = 3,
): string {
  const items = failed.map((f) => {
    const criterion = String(f.criterion ?? '').trim() || '未命名';
    const reason = String(f.reason ?? '').trim() || '未说明';
    return `${criterion}（${reason}）`;
  });
  if (items.length === 0) return '';
  const shown = items.slice(0, Math.max(0, max));
  const rest = items.length - shown.length;
  return rest > 0 ? `${shown.join('；')}；另 ${rest} 条` : shown.join('；');
}

/**
 * 未核验载荷。`criteria_total: 0` 是刻意的——面板不得显示一个假的 "0/0 已达成"，
 * 而要显示"未核验 + 原因"；下游也只认 `verified` 而非计数。
 */
export function buildUnverifiedCheckPayload(
  reason: AcceptanceUnverifiedReason,
  checkedAt: string = new Date().toISOString(),
  extra?: {
    criteriaPathMissing?: string[];
    ambiguousPaths?: string[];
    criteriaPathResolved?: Array<{ ref: string; resolved_as: string; resolved_from: string }>;
    /** A_20261205_5：仅 `reason==='error'` 时随载荷落库。 */
    errorDetail?: { kind: string; message: string };
    /** zx_20261218_2 B2（M-22）：判据文本条数（>0 才出现；`criteria_total` 仍保持 0）。 */
    declaredCriteriaTotal?: number;
  },
): AcceptanceCheckPayload {
  const missing = (extra?.criteriaPathMissing ?? []).filter((p) => typeof p === 'string' && p.trim());
  const ambiguous = (extra?.ambiguousPaths ?? []).filter((p) => typeof p === 'string' && p.trim());
  const resolved = (extra?.criteriaPathResolved ?? [])
    .filter((r) => r && typeof r.ref === 'string' && r.ref.trim() && typeof r.resolved_as === 'string' && r.resolved_as.trim());
  const declaredTotal = Math.max(0, Math.floor(Number(extra?.declaredCriteriaTotal) || 0));
  return {
    checked_at: checkedAt,
    verified: false,
    reason,
    criteria_total: 0,
    passed_total: 0,
    ...(declaredTotal > 0 ? { declared_criteria_total: declaredTotal } : {}),
    passed: [],
    failed: [],
    ...(reason === 'criteria_path_missing' && missing.length > 0 ? { criteria_path_missing: missing } : {}),
    ...(reason === 'criteria_path_missing' && ambiguous.length > 0 ? { ambiguous_paths: ambiguous } : {}),
    ...(resolved.length > 0 ? { criteria_path_resolved: resolved } : {}),
    ...(reason === 'error' && extra?.errorDetail ? { error: extra.errorDetail } : {}),
  };
}

/** 代拟的输入。**纯数据**——调用方取好再传，本模块不碰库、不碰 FS（故 rr 可直跑真实现）。 */
export interface ProposeCriteriaInput {
  title?: string | null;
  description?: string | null;
  /**
   * **已在册、且已按探针尺滤过**的产出物。探针滤除由调用方用 `selectProbeDeliverables`/`docNotProbe`
   * 那把**唯一的尺**完成——本模块**刻意不复刻**一份探针正则（同判据两处手抄即分叉之源）。
   */
  deliverables: Array<{ name?: string | null; type?: string | null; status?: string | null; file_path?: string | null }>;
  /** 路径存在性探针。**由调用方注入**（本模块零 FS 依赖）。缺省视为"无法核实"，如实记 passed=false。 */
  pathExists?: (p: string) => boolean;
  /**
   * 相对路径解析基准（zx_20261022_1 批三）。**由调用方注入**（本模块零 FS/零 cwd 依赖）。
   * 生产注入 `p => path.isAbsolute(p) ? p : path.join(workingDir, p)`——`workingDir` 取
   * `wa_projects.working_dir`。缺省 ⇒ 相对字面量不解析（如实记"无法核实"，不按 cwd 猜）。
   */
  resolveRelative?: (p: string) => string;
  /**
   * zx_20261119_2 M4：项目工作目录找不到时的**子仓候选**（有界，调用方注入）。
   * 只在 `resolveRelative` 的结果不存在时才试；不注入则行为逐字不变。
   */
  resolveRelativeCandidates?: (p: string) => Array<{ path: string; label?: string }>;
}

/** 代拟的产物：判据文本 + 逐条自核结论（形状与 `AcceptanceCheckPayload.proposed*` 一致）。 */
export interface ProposedCriteria {
  proposed: string[];
  checked: ProposedCriterionCheck[];
}

/** 描述里显式写出的路径字面量（含扩展名者方算"指定路径"，避免把普通词当路径）。 */
// zx_20261105_1 M7：扩展名后加边界——此前 `docs/b.json` 会被截成 `docs/b.js`（`js|json` 前缀命中最短项），
//   候选/指定路径判据都会把文件名写错（同一正则两处消费，修在这里一处）。
const PATH_LITERAL_RE = /(?:[A-Za-z0-9_][A-Za-z0-9_./\\-]*\/)?[A-Za-z0-9_-]+\.(?:json|tsx|jsx|yaml|md|py|ts|js|yml|txt|sql|csv)(?![A-Za-z0-9_])/g;

const basenameOf = (p: string): string => p.split(/[\\/]/).pop() || p;

/** zx_20261105_1 M7：判据候选上限——有依据的才入列，**不凑数**。 */
export const CRITERIA_SUGGESTION_LIMIT = 5;

/** 反引号里**显式写出**的命令——命令类候选的唯一依据（不猜、不改写命令）。 */
const CMD_LITERAL_RE = /`([^`\n]{1,80})`/g;

/** 可识别的命令首词。只有命令被反引号明确写出且首词在此，才产出候选。 */
const SUGGESTIBLE_COMMAND_HEADS = new Set([
  'npm', 'pnpm', 'yarn', 'npx', 'mvn', 'gradle', 'make', 'cmake', 'javac', 'java',
  'python', 'python3', 'node', 'tsc', 'tsx', 'vitest', 'jest', 'pytest', 'cargo', 'go',
  'docker', 'bash', 'sh', 'curl',
]);

/** 结果词：须同时有「页面/接口/响应/返回」语境与引号内关键字，才产出候选。 */
const RESULT_KEYWORD_RE = /(?:页面|接口|API|响应|返回)[^。；\n]{0,24}?[「“"]([^」”"]{2,40})[」”"]/g;

/**
 * zx_20261105_1 M7：从任务文本推导**判据候选**（创建时展示给人看，点「采用」前不算用户判据）。
 *
 * 纯函数、零 FS/DB——三条规则各自只在文本里找得到**显式依据**时才产出：
 *   ① 路径/文件名（含扩展名的路径字面量、调用方给的产出物名）⇒「产出文件 `x` 存在且非空」；
 *   ② 反引号里写出的可识别命令 ⇒「命令 `x` 退出码为 0」（不编造命令）；
 *   ③ 「页面/接口/返回」+ 引号关键字 ⇒「页面/接口返回包含 `x`」。
 * 无依据返回空数组——候选不是许诺，更不许为凑数编造。
 */
export function suggestCriteriaFromText(
  title?: string | null,
  description?: string | null,
  deliverableNames?: Array<string | null | undefined>,
): string[] {
  const text = `${title ?? ''} ${description ?? ''}`;
  const out: string[] = [];
  const push = (criterion: string): void => {
    if (!criterion || out.includes(criterion) || out.length >= CRITERIA_SUGGESTION_LIMIT) return;
    out.push(criterion);
  };

  for (const p of text.match(PATH_LITERAL_RE) ?? []) push(`产出文件 \`${p}\` 存在且非空`);
  for (const n of deliverableNames ?? []) {
    const name = String(n ?? '').trim();
    if (name) push(`产出文件 \`${name}\` 存在且非空`);
  }

  for (const m of text.matchAll(CMD_LITERAL_RE)) {
    const cmd = String(m[1] ?? '').trim();
    const head = cmd.split(/\s+/)[0]?.split('/').pop()?.toLowerCase() ?? '';
    if (SUGGESTIBLE_COMMAND_HEADS.has(head)) push(`命令 \`${cmd}\` 退出码为 0`);
  }

  for (const m of text.matchAll(RESULT_KEYWORD_RE)) {
    const kw = String(m[1] ?? '').trim();
    if (kw) push(`页面/接口返回包含 \`${kw}\``);
  }

  return out;
}

/** `context_json.proposed_acceptance` 键名（写口在 control/resource 工具，读口在 IPC 详情）。 */
export const PROPOSED_ACCEPTANCE_KEY = 'proposed_acceptance';

/** 从 `context_json` 读引擎登记的候选判据；坏账/缺键一律空数组（不猜）。 */
export function readProposedAcceptance(ctxJson?: string | null): string[] {
  if (!ctxJson) return [];
  try {
    const parsed = JSON.parse(ctxJson) as Record<string, unknown>;
    const raw = parsed?.[PROPOSED_ACCEPTANCE_KEY];
    if (!Array.isArray(raw)) return [];
    return raw.map((x) => String(x ?? '').trim()).filter(Boolean).slice(0, CRITERIA_SUGGESTION_LIMIT);
  } catch {
    return [];
  }
}

/**
 * zx_20261105_1 M7（维特根斯坦·意义即用法）：建单幂等**重放**的回执。
 *
 * 重放的行原样返回（`id` 等键一个不少），只读附判据候选；已有用户判据 ⇒ 候选为空。
 * 抽成具名纯函数，since rr 脚本以「源码切片 + 真库」执行建单去重窗口——
 * 切片里保持纯 JS（不再夹 TypeScript 断言），重放语义由本函数单独可测。
 */
export function buildCreateReplay(hit: unknown): Record<string, unknown> {
  const row = (hit && typeof hit === 'object' && !Array.isArray(hit) ? hit : {}) as Record<string, unknown>;
  return {
    ...row,
    suggestedCriteria: String(row.acceptance_criteria ?? '').trim()
      ? []
      : suggestCriteriaFromText(String(row.title ?? ''), String(row.description ?? '')),
  };
}

/**
 * 代拟验收判据（zx_20260916 M1）。
 *
 * 病根：规划类任务本职即产出方案，"方案写入指定路径""收口前不得越界实施"这类判据
 * **客观存在且可机检**，却无人把它落成 `acceptance_criteria` ⇒ 收口时如实记 `no_criteria`。
 * 账诚实了，却是"无人许诺"的一笔空账（真库 151 条 completed 无判据）。
 *
 * 本条**只解决"有人把它写下来并自核"**，**不解决"它算不算验过"**——故调用方产出的载荷
 * `verified` 恒为 `false`（道德经·七十一章「知不知，上」：引擎拟题 + 引擎判卷 = 自证，
 * 不得包装成"验收通过"；维特根斯坦「意义即用法」：判据须落成**可复核的文本**，
 * 不能只在模型上下文里"心里有数"）。
 *
 * 两条代拟规则，**各自只在任务自身找得到依据时才产出**（凭空代拟即编造，宁可返回空）：
 *   ① 产出落盘   —— 依据：在册产出物的 `file_path`（每份一条，上限 3）
 *   ② 指定路径   —— 依据：标题/描述里**显式写出**的路径字面量（上限 3）
 * 两条皆无依据 ⇒ 返回空 ⇒ 调用方**回落 `no_criteria`**（不得为凑数编判据）。
 *
 * ⚠ 规划方案原列的第三条「未越界实施（确认前无文件改动）」**已就地删除**，理由是可查性而非价值：
 *   它的唯一诚实输入是 `executeTask` 内的**运行期内存计数** `fileMutationCount`（`agent-executor.ts:3466`），
 *   而收口实际走的是 finalize 路（真库 `c731c640` 的 `finalize_checks` 含 `[INFO] 未设验收标准` 可证），
 *   该计数**不在其作用域**内；落库的替代品 `file.*` 事件则被本仓**明文否决**过当判据
 *   （`agent-executor.ts:269-272`：「emit 失败被 `.catch(()=>{})` 吞——以它为判据＝以'事件恰好没丢'为判据」）。
 *   更没有失实更坏的是**误报**：本仓规划任务的产出**就是那份方案文档**，实测 `c731c640` 有 10 次 `file.*`
 *   却全部落在在册产出物上——按"改动数 == 0"判，会把**唯一那个合题的任务**记成未达成。
 *   故按"判据须能被合法数据满足"收窄，不回填。若日后要恢复，须先给出一个**收口时可读**的越界口径。
 */
export function proposeAcceptanceCriteria(input: ProposeCriteriaInput): ProposedCriteria {
  const text = `${input.title ?? ''} ${input.description ?? ''}`;
  const probe = input.pathExists;
  const checked: ProposedCriterionCheck[] = [];
  const push = (criterion: string, basis: string, passed: boolean, note?: string) => {
    if (checked.some((c) => c.criterion === criterion)) return; // 去重：同一条判据只落一次
    checked.push({ criterion, basis, passed, note });
  };
  const filePaths = input.deliverables
    .map((d) => ({ name: String(d.name ?? '').trim(), fp: String(d.file_path ?? '').trim() }))
    .filter((d) => d.fp);

  // ① 产出落盘：在册产出物（调用方已滤探针）。无探针 ⇒ 如实记"未能核实"，**不记 passed**
  for (const d of filePaths.slice(0, 3)) {
    const exists = probe ? probe(d.fp) : false;
    push(`产出物已落盘：${basenameOf(d.fp)}`, `在册产出物「${d.name || basenameOf(d.fp)}」的 file_path`,
      exists, !probe ? '未能核实（未注入路径探针）' : exists ? undefined : `未在路径上找到：${d.fp}`);
  }

  // ② 指定路径：文本里显式写出的路径字面量。**判据落在"在册产出物的 file_path 是否落在该路径上"**——
  //   刻意不 `fs.existsSync(字面量)`：那是相对进程 cwd 解析的，而本任务的工作目录是**被分析的那个仓库**，
  //   一字面量在 cwd 下必不存在 ⇒ 会把每条"指定路径"判成未达成（真库 c731c640 即此形）。
  //   以"在册产出物"为证据源，既与 cwd 无关，也与①同源（同一份已滤探针的清单）。
  const literal = [...new Set((text.match(PATH_LITERAL_RE) ?? []))].slice(0, 3);
  for (const p of literal) {
    const hit = filePaths.find((d) => d.fp === p || d.fp.endsWith(`/${p}`) || d.fp.endsWith(`\\${p}`));
    // zx_20261022_1 批三（毛选·实践论 / 判据须能被合法数据满足）：未命中在册行时，按**项目工作目录**
    //   解析该字面量再探一次。原实现只认在册行 ⇒ 文件真落盘也不算，该判据在"登记没走到这条任务"
    //   （工程级查重把行留在别的任务名下）时**恒不可达**（真库标本 `c731c640`）。
    //   仍不直接 `fs.existsSync(字面量)`——那按进程 cwd 解析，既有注释已证伪；基准由调用方注入。
    const resolved = hit ? hit.fp : (input.resolveRelative ? input.resolveRelative(p) : '');
    // zx_20261119_2 M4：主路径不存在时才试子仓候选；未注入候选 ⇒ tried=0，文案与旧行为逐字一致。
    let finalResolved = resolved;
    let subRepoLabel = '';
    let tried = 0;
    if (probe && !(resolved && probe(resolved)) && input.resolveRelativeCandidates) {
      const cands = input.resolveRelativeCandidates(p);
      tried = cands.length;
      const found = cands.find((c) => c.path !== resolved && probe(c.path));
      if (found) { finalResolved = found.path; subRepoLabel = String(found.label ?? ''); }
    }
    const exists = finalResolved && probe ? probe(finalResolved) : false;
    push(`产出写入指定路径：${p}`, '任务文本中显式写出的路径字面量', exists,
      !probe ? '未能核实（未注入路径探针）'
        : exists ? (subRepoLabel ? `位于子仓 ${subRepoLabel}` : undefined)
          : hit ? `文件不在路径上：${hit.fp}`
            : finalResolved ? `在册产出物中没有落在该路径上的文件，且项目工作目录下不存在该路径：${finalResolved}${tried > 0 ? `（另查 ${tried} 个子仓候选未命中）` : ''}`
              : tried > 0 ? `在册产出物中没有落在该路径上的文件；已查 ${tried} 个子仓候选未命中`
                : '在册产出物中没有落在该路径上的文件（未注入工作目录基准，相对路径无法解析）');
  }

  // ③ zx_20261105_1 M7：两条证据规则都无产出时，才采用文本候选作**进一步提示**。
  //   候选未执行核实 ⇒ `passed=false` 且 note 说明成因；它们仍不是自核结论、更不是"已达成"。
  //   有任一条证据规则产出时**不掺入**候选——运行期代拟保持既有口径不变。
  if (checked.length === 0) {
    for (const c of suggestCriteriaFromText(input.title, input.description)) {
      push(c, '任务文本中显式写出的路径/命令/结果词', false, '仅为候选：引擎未执行核实');
    }
  }

  return { proposed: checked.map((c) => c.criterion), checked };
}

/**
 * 代拟载荷（`criteria_source:'engine_proposed'`）。
 *
 * **核心不变量：`verified` 恒为 `false`** ⇒ `isAcceptanceVerified` 必返回 false ⇒
 * 下游绝不据此打 ✓ / 徽标 / 配方。自核结论放在 `proposed_checked` **而非** `passed/failed`——
 * 那不是"验收结果"，是"引擎对自己代拟项的核对"，两者**不得同名**（承 zx_20260915 四结局分列之义）。
 *
 * `criteria_total`/`passed_total` 沿用"未核验不报计数"的既有语义，保持 0——
 * 面板据此不会显示一个假的 "N/N 已达成"。
 */
export function buildProposedCheckPayload(
  criteria: ProposedCriteria,
  checkedAt: string = new Date().toISOString(),
): AcceptanceCheckPayload {
  return {
    checked_at: checkedAt,
    verified: false,
    reason: 'no_user_criteria',
    criteria_source: 'engine_proposed',
    criteria_total: 0,
    passed_total: 0,
    passed: [],
    failed: [],
    proposed: criteria.proposed,
    proposed_checked: criteria.checked,
  };
}

/**
 * 扫出文本中所有**括号配平**的 `[...]` 候选跨度（字符串字面量内的 `[` `]` 不计深度，`\` 转义不误闭合该串）。
 * 逐起点枚举是刻意的：单次贪婪/非贪婪都只能给出一个跨度，而"数组之外的括号"（前置 `[分析]`／后置 `[附注]`）
 * 会让那个跨度含入非 JSON 文本 ⇒ 解析必败（E22）。候选枚举 + 逐个试解析才对这些真实输出成立。
 */
function bracketBalancedSpans(text: string): string[] {
  const spans: string[] = [];
  for (let i = 0; i < text.length; i++) {
    if (text[i] !== '[') continue;
    let depth = 0;
    let inStr = false;
    let esc = false;
    for (let j = i; j < text.length; j++) {
      const ch = text[j];
      if (inStr) {
        if (esc) esc = false;
        else if (ch === '\\') esc = true;
        else if (ch === '"') inStr = false;
        continue;
      }
      if (ch === '"') inStr = true;
      else if (ch === '[') depth++;
      else if (ch === ']') {
        depth--;
        if (depth === 0) { spans.push(text.slice(i, j + 1)); break; }
      }
    }
  }
  return spans;
}

/**
 * 条目定型（**外部输入边界**净化）。`passed` 只认布尔；字符串 `"true"/"false"` 与 `1/0` 归一到布尔。
 * 病根（与 G1 同源、方向相反）：模型吐 `"passed":"false"` 时 `c.passed === false` 为假 ⇒ 拒收项被计**通过**。
 * 缺 `passed` 字段的旧语义（计通过）保持不变——不借净化之机改判。
 */
function normalizeCheckItem(raw: unknown): AcceptanceCheckItem {
  const it = (raw ?? {}) as Record<string, unknown>;
  const refs = Array.isArray(it.evidence_refs)
    ? it.evidence_refs.map((r) => String(r ?? '').trim()).filter(Boolean)
    : undefined;
  return {
    criterion: it.criterion as string | undefined,
    passed: coercePassed(it.passed),
    reason: it.reason as string | undefined,
    ...(refs && refs.length > 0 ? { evidence_refs: refs } : {}),
  };
}

function coercePassed(v: unknown): boolean | undefined {
  if (typeof v === 'boolean') return v;
  if (v === 1) return true;
  if (v === 0) return false;
  if (typeof v === 'string') {
    const s = v.trim().toLowerCase();
    if (s === 'true') return true;
    if (s === 'false') return false;
  }
  return undefined;
}

/**
 * 从 LLM 原始文本提取逐条核对结论。提取/解析失败一律返回 `null`（**不抛**）——
 * 调用方据此落 `no_json` 结局，而不是把异常咽掉当作"通过"。
 *
 * zx_20260910_3 M1b（E22 修复）：原用**贪婪** `text.match(/\[[\s\S]*\]/)`——任何位于数组之外的前置 `[` 或
 * 后置 `]` 都让匹配区间含入非 JSON 文本，6 种真实模型输出里 3 种解析必败，且静默降级为冒名 `[PASS]`。
 * 改为括号配平候选枚举（见上），并对候选做**仅限边界**的尾逗号容错。
 * 对象包裹（`{"checks":[…]}`）中的数组**字面存在**于文本中 ⇒ 作为候选跨度自然被取到（**不解读键名**、不猜语义）；
 * 文本里根本没有可解析的数组时 → `null` → 如实记 `no_json`，不编造。
 */
export function parseAcceptanceChecks(text: string): AcceptanceCheckItem[] | null {
  if (!text) return null;
  for (const span of bracketBalancedSpans(text)) {
    try {
      const parsed = JSON.parse(span.replace(/,\s*([\]}])/g, '$1')) as unknown;
      if (Array.isArray(parsed)) return parsed.map(normalizeCheckItem);
    } catch { /* 非 JSON 或非数组 → 试下一候选跨度 */ }
  }
  return null;
}

/**
 * zx_20261105_1 M1（维特根斯坦·意义即用法）: **这条判据的意义是否必须由"真的跑过"来支撑**。
 *
 * 确定性词表分两类（任一命中即算运行类）：
 *   · 动作类：运行/执行/启动/重启/编译/构建/打包/部署/迁移/建表/导入/导出/调用/请求/查询/测试；
 *   · 结果类：退出码/不报错/无报错/有值/显示/返回/端口/接口/数据库/落库/字段/页面/日志。
 * 未命中者一律 fail-open（如「报告包含三节」——纯文档判据不因没有运行记录被降级）。
 *
 * 这是**粗尺**，不是语义理解：宁可漏拦（fail-open），不可把纯文档判据误降。它的价值只在
 * "该跑的没跑却判通过"这一种形态上——真库标本 `16074137` 的「重启后端不报错」正命中两表。
 */
const RUNTIME_ACTION_RE = /运行|执行|启动|重启|编译|构建|打包|部署|迁移|建表|导入|导出|调用|请求|查询|测试/;
const RUNTIME_RESULT_RE = /退出码|不报错|无报错|有值|显示|返回|端口|接口|数据库|落库|字段|页面|日志/;

/**
 * zx_20261117_1 M3「证」：**结果类**判据——必须由"真的跑出这个结果"的执行证据支撑。
 *
 * 与上面的粗尺分开：`criterionNeedsRuntime` 仍决定"要不要证据"；本词表决定"要不要**执行类**证据"。
 * 真标本（标本 04）：判据 3「H2 测试**全绿**」被 `grep -c "@Test"` 的 run 绑定——grep 只证明"有测试类"，
 * 不证明"跑过且全绿"。只对下列结果词收紧，避免把「测试使用 H2」这类静态判据也逼着重跑。
 */
const RUNTIME_EXEC_RESULT_RE = /全绿|全部通过|退出码|BUILD SUCCESS|构建成功|编译通过|测试通过|运行通过/;

/** 执行类命令前缀——纯 `grep|cat|ls|find|sed|awk` 不算"跑过"。 */
// zx_20261127_2 B5：补 `tsx|vitest|jest|pytest`（本仓/本项目的测试入口；仍只认首词，不猜参数）。
// zx_20261217_5 B1（M-17）：直接调用仓库内二进制（`apps/.../node_modules/.bin/tsx scripts/...`）同样是执行类；
//   旧正则只认首词 `tsx` ⇒ 这种真跑过 rr 的命令被当非执行 run，导致应能绑定的证据被拒。
const EXEC_COMMAND_RE = /^(?:cd\s+[^&]+&&\s*)?(?:(?:mvn|gradle|npm|pnpm|yarn|npx|tsx|vitest|jest|pytest|node|python3?|bash|sh|java|go|cargo|make)\b|(?:\.{0,2}\/)?(?:[A-Za-z0-9_.@-]+\/)*node_modules\/\.bin\/(?:tsx|vitest|jest|pytest)\b)/i;

/**
 * zx_20261208_1 S4：判据里「命令原文」的**首词白名单**（确定性，不猜）。
 * 只认本仓/本机真会跑的那些入口；`cd x && cmd` 的写法也认（与本文件 `EXEC_COMMAND_RE` 同口径）。
 */
const CRITERION_COMMAND_RE = /^(?:cd\s+[^\s&]+\s*&&\s*)?(grep|rg|cat|ls|find|sed|awk|head|tail|wc|python3?|node|pnpm|npm|npx|yarn|tsx|vitest|jest|pytest|mvn|gradle|java|go|cargo|make|bash|sh|git)\b/;
export function criterionNeedsRuntime(text: string | null | undefined): boolean {
  const s = String(text ?? '');
  // zx_20261208_1 S4（《管子》「法者，程式也」）：判据里写着**可执行命令原文** ⇒ 必须有运行证据，
  //   不看自然语言怎么描述。原文是「程式」，措辞只是解释——判据的硬度以原文为准。
  if (criterionCommandOf(s)) return true;
  return RUNTIME_ACTION_RE.test(s) || RUNTIME_RESULT_RE.test(s);
}

/** 该判据是否要求"执行结果"（而不只是"存在/配置"）。 */
export function criterionNeedsExecutionResult(text: string | null | undefined): boolean {
  const s = String(text ?? '');
  // S4：命令原文本身是执行类（编译/测试/运行）⇒ 同样要求执行类证据，不靠结果词猜。
  if (isExecutionCommand(criterionCommandOf(s))) return true;
  return RUNTIME_EXEC_RESULT_RE.test(s);
}

/**
 * zx_20261208_1 S4：《管子》「法者，程式也」——判据里的**命令原文**优先于自然语言描述。
 *
 * 从判据文本里取**第一条可执行命令原文**，确定性、不猜语义（认不出就 `null`）：
 *   · 先看代码片段（` ```…``` ` 与 `` `…` `` 同法），再看逐行（去掉 `# 1)` / `- ` 这类列表标记）；
 *   · 只认**已知命令首词**（grep/rg/python3 -c/pnpm/tsx/…）；散文里恰好以这些词开头且无空格的极少，
 *     且要求单行 ≤ 200 字，避免把一整段说明当命令；
 *   · 命中后把连续空白归一为一个空格（可复跑的原文，不夹带排版）。
 *
 * 用途：判据是否需要运行证据、是否要求**执行类**证据——都以这条原文为准（见上面两个谓词）。
 */
export function criterionCommandOf(text: string | null | undefined): string | null {
  const s = String(text ?? '');
  if (!s.trim()) return null;
  const spans = [...s.matchAll(/`{1,3}([^`\n]+)`{1,3}/g)].map((m) => String(m[1] ?? '').trim()).filter(Boolean);
  const lines = s
    .split(/\r?\n/)
    .map((l) => l.replace(/^\s*(?:#+\s*)?(?:\d{1,2}[.)、]|[-*•])\s*/, '').trim())
    .filter(Boolean);
  for (const c of [...spans, ...lines]) {
    const one = c.replace(/\s+/g, ' ').trim();
    if (one.length === 0 || one.length > 200) continue;
    if (CRITERION_COMMAND_RE.test(one)) return one;
  }
  return null;
}

/** 该命令是否是执行类（编译/测试/运行），而非只读查看。 */
export function isExecutionCommand(command: string | null | undefined): boolean {
  return EXEC_COMMAND_RE.test(String(command ?? '').trim());
}

/** 运行证据的命令索引（id 形如 `run:<uuid>`）——M3 用于区分"执行 run"与"grep run"。 */
export interface EvidenceCommandMeta {
  tool: string;
  command: string;
  /** zx_20261127_2 B2：候选展示用；缺省/旧调用方不填即显示 `-`。 */
  ok?: boolean;
  exitCode?: number | null;
  /** zx_20261208_3「映」：输出尾（逐字保留），供未通过项回显失败原文。缺省/旧调用方不填即无。 */
  outputTail?: string;
}
export interface EvidenceCommandIndex {
  own?: ReadonlyMap<string, EvidenceCommandMeta>;
  /** zx_20261117_1 M3：直接子任务的执行 run（带归属，供父任务引用） */
  tree?: ReadonlyMap<string, EvidenceCommandMeta>;
}

/**
 * zx_20261214_1 B5（M22）：`pnpm rr:all` 判据的**判卷口径补充**——方案允许“环境套件确需跳过时
 * 逐条记录原因”，但判据原文只写标准命令时，判卷模型会把 `--skip-env` 直接判未达成（S_final 真标本）。
 * 这里只给**判卷提示**加一段口径，不改判据原文、不改账本形状；不含 rr:all 的判据逐字不变。
 */
export const RR_ALL_SKIP_ENV_ADDENDUM =
  '判定口径补充：若判据要求标准 `pnpm rr:all`，而环境依赖套件（*_two_node / ANS 托管）因本机原生模块 ABI '
  + '无法运行（例如桌面运行中），执行 `pnpm rr:all --skip-env` 且回填逐条记录跳过原因，视为满足该判据；'
  + 'skipped 不得顶替 failed（被跳过的套件必须逐条说明，其余套件必须 0 failed）。';

export function acceptancePromptAddendum(criteria: string): string {
  return /pnpm\s+rr:all\b/.test(String(criteria ?? '')) ? RR_ALL_SKIP_ENV_ADDENDUM : '';
}

/** 强制降级时追加的固定文案（判据与文案一处真源）。 */
export const RUNTIME_EVIDENCE_REQUIRED_REASON = '未提供运行证据（需附 run:<id>）';

/** 候选项的一行展示：run id + 命令前 80 字 + 退出码（未知 `-`）。 */
function describeExecutionCandidate(id: string, meta: EvidenceCommandMeta): string {
  const cmd = String(meta.command ?? '').replace(/\s+/g, ' ').trim().slice(0, 80);
  const exit = meta.exitCode == null ? '-' : String(meta.exitCode);
  return `${id} (cmd=${cmd}, exit=${exit})`;
}

/**
 * zx_20261127_2 B2「明」：**降级理由要说清是哪一种**，并给出可引用的执行 run。
 *
 * 真标本 `39827145`：模型引用了两条 `bash grep` 后台日志的 run（都在账上、都是只读），
 * 旧文案统一回「未提供运行证据」——模型无从知道"我引了，但引错了类型"，于是反复前台重试。
 * 本函数只读：不验证是否通过，只回答"为什么没绑上、可以改引哪一条"。
 */
export function describeEvidenceBindingFailure(
  refs: readonly unknown[],
  evidenceIndex: ReadonlySet<string>,
  commandIndex?: EvidenceCommandIndex,
  limit = 3,
): string {
  const runRefs = refs
    .filter((r): r is string => typeof r === 'string' && r.trim().startsWith('run:'))
    .map((r) => r.trim());
  const known = runRefs.filter((r) => evidenceIndex.has(r));
  const execKnown = known.filter((r) => {
    const m = commandIndex?.own?.get(r) ?? commandIndex?.tree?.get(r);
    return !!m && isExecutionCommand(m.command);
  });
  const readonlyCount = known.length - execKnown.length;
  const unknownCount = runRefs.length - known.length;
  const parts: string[] = [];
  if (runRefs.length === 0) parts.push('引用为空');
  if (readonlyCount > 0) parts.push(`引用的 ${readonlyCount} 条本任务 run 均为只读命令，不构成执行证据`);
  if (unknownCount > 0) parts.push(`引用的 ${unknownCount} 条 run 不在本任务账上`);
  const candidates: string[] = [];
  if (commandIndex) {
    const seen = new Set<string>();
    const all: Array<[string, EvidenceCommandMeta]> = [
      ...(commandIndex.own ?? new Map<string, EvidenceCommandMeta>()),
      ...(commandIndex.tree ?? new Map<string, EvidenceCommandMeta>()),
    ];
    for (const [id, meta] of all) {
      if (seen.has(id) || !isExecutionCommand(meta.command)) continue;
      seen.add(id);
      candidates.push(describeExecutionCandidate(id, meta));
      if (candidates.length >= Math.max(1, limit)) break;
    }
  }
  parts.push(candidates.length > 0
    ? `可引用的执行 run：${candidates.join('、')}`
    : '本任务暂无可引用的执行 run；长命令请用 background=true 并 wait_background_job 取 run:<id>');
  return parts.join('；');
}

/**
 * zx_20261105_1 M1（王阳明·知行合一）: **运行类判据必须引用本任务账上的运行证据**。
 *
 * 只处理"模型判通过（`passed === true`）"且命中运行词表的条目：
 *   · `evidence_refs` 为空，或其中**没有一条**是本任务证据集里的 `run:<id>` ⇒ 强制 `passed:false`；
 *   · 非运行类判据、以及模型已判未过的条目，一律原样返回（不改判、不追加）。
 *
 * `evidenceIndex` 由调用方从 `listRuntimeEvidence` 派生（元素形如 `run:<uuid>`）。纯函数，零副作用。
 */
export function enforceEvidenceBoundChecks(
  checks: AcceptanceCheckItem[],
  evidenceIndex: ReadonlySet<string>,
  commandIndex?: EvidenceCommandIndex,
): AcceptanceCheckItem[] {
  return checks.map((c) => {
    if (c.passed !== true || !criterionNeedsRuntime(c.criterion)) return c;
    const refs = Array.isArray(c.evidence_refs) ? c.evidence_refs : [];
    const resultNeeded = criterionNeedsExecutionResult(c.criterion);
    const bound = resultNeeded
      ? refs.some((r) => {
          if (typeof r !== 'string') return false;
          const id = r.trim();
          if (!id.startsWith('run:')) return false;
          // 未传命令索引（旧调用方/旧 rr）⇒ 保持旧口径：任意本任务 run 都算（不把旧断言弄红）。
          if (!commandIndex) return evidenceIndex.has(id);
          const own = commandIndex.own?.get(id);
          if (own && isExecutionCommand(own.command)) return true;
          // zx_20261117_1 M3：父任务可引用**直接子任务**的执行 run（证据串已带归属标签）。
          const tree = commandIndex.tree?.get(id);
          return !!tree && isExecutionCommand(tree.command);
        })
      : refs.some((r) => typeof r === 'string' && evidenceIndex.has(r.trim()));
    if (bound) return c;
    // zx_20261212_2 B3（F15）：模型常写「已达成：…」却给不出 run 证据。旧实现原样保留该句再加
    //   「未提供运行证据」⇒ 同一行自相矛盾。这里去掉开头的主张，并把降级原因说成「证据缺失」。
    const reason = String(c.reason ?? '').trim().replace(/^已达成[：:]\s*/, '');
    // zx_20261127_2 B2：固定原句**结尾保留**（旧断言钉着它），细因与候选追加在前面。
    const detail = `证据缺失（结论未采信）：${describeEvidenceBindingFailure(refs, evidenceIndex, commandIndex)}；${RUNTIME_EVIDENCE_REQUIRED_REASON}`;
    return {
      ...c,
      passed: false,
      evidence_missing: true,
      // zx_20261212_2 B3：降级原因前置——读者先看到「证据缺失」，再看模型的原始说明。
      reason: reason ? `${detail}；${reason}` : detail,
    };
  });
}

/**
 * zx_20261213_1 F30：判据里有命令、模型却没引用执行 run 时，把**命令匹配的已有执行 run 自动绑上**。
 *
 * 病根：每条形如 `pnpm rr:all` 的判据都要求各自 `run:<id>`，agent 便反复重跑同一命令（6+ 次全量）。
 * 口径：只在「条目已判通过 ∧ 无 run 引用 ∧ 判据命令与某条执行 run 前缀匹配」时追加一条；
 *   只认 `isExecutionCommand` 的 run，不把只读 run 当执行证据；不改 passed/理由。
 */
export function bindMatchingCommandEvidence(
  checks: AcceptanceCheckItem[],
  commandIndex?: EvidenceCommandIndex,
): AcceptanceCheckItem[] {
  if (!commandIndex) return checks;
  const norm = (s: unknown): string => String(s ?? '').replace(/\s+/g, ' ').trim();
  const runs: Array<[string, EvidenceCommandMeta]> = [
    ...(commandIndex.own ?? new Map<string, EvidenceCommandMeta>()),
    ...(commandIndex.tree ?? new Map<string, EvidenceCommandMeta>()),
  ].filter(([, m]) => isExecutionCommand(m.command));
  /** zx_20261217_5 B1（M-17）：从判据文本里提到的路径 token（`scripts/rr_*.ts` 等）取候选。 */
  const pathTokensOf = (text: string | null | undefined): string[] => {
    const out: string[] = [];
    for (const m of String(text ?? '').matchAll(/(?:^|[\s`'"(\[])((?:scripts|apps|packages)\/[A-Za-z0-9_.@/-]+\.(?:ts|tsx|mjs|js|json))/g)) {
      const t = String(m[1] ?? '').trim();
      if (t && !out.includes(t)) out.push(t);
    }
    return out;
  };
  return checks.map((c) => {
    if (c.passed !== true) return c;
    const refs = Array.isArray(c.evidence_refs) ? c.evidence_refs : [];
    // zx_20261217_5 B1（M-17）：只有**执行类** run 才算已绑好；只读 run（grep/ls/sed…）不构成执行证据，
    //   仍应按命令/路径补绑同命令的执行 run（只读 run 仍不当执行证据，旧 A3 语义不变）。
    const hasExecRunRef = refs.some((r) => {
      if (typeof r !== 'string') return false;
      const id = r.trim();
      if (!id.startsWith('run:')) return false;
      const m = commandIndex.own?.get(id) ?? commandIndex.tree?.get(id);
      return !!m && isExecutionCommand(m.command);
    });
    if (hasExecRunRef) return c;
    const fromCriterion = criterionCommandOf(c.criterion);
    const fromItem = typeof c.command === 'string' && c.command.trim() ? c.command.trim() : '';
    const want = fromItem || fromCriterion || '';
    const pickBy = (pred: (meta: EvidenceCommandMeta) => boolean): [string, EvidenceCommandMeta] | undefined => {
      const hits = runs.filter(([, m]) => pred(m));
      return hits.find(([, m]) => (m.exitCode ?? 0) === 0) ?? hits[0];
    };
    let hit: [string, EvidenceCommandMeta] | undefined;
    if (want) {
      const w = norm(want);
      hit = pickBy((m) => {
        const r = norm(m.command);
        return r === w || r.startsWith(w) || w.startsWith(r);
      });
    }
    if (!hit) {
      // zx_20261217_5 B1（M-17）：判据里以反引号/路径提到的脚本文件（如 `scripts/rr_zx_..._s1.ts`）——
      //   找命令里真的跑过该文件的执行 run（例如 `tsx scripts/rr_..._s1.ts` 或 `run-rr-all.mjs ... 20261217_4_s1`）。
      const tokens = [
        ...pathTokensOf(c.criterion),
        ...(fromItem ? pathTokensOf(fromItem) : []),
      ];
      if (tokens.length > 0) {
        hit = pickBy((m) => {
          const r = norm(m.command);
          return tokens.some((tok) => r.includes(tok) || r.includes(tok.replace(/^apps\/worker-ant-desktop\//, '')));
        });
      }
      // 再兜底：criterion 命令的最后一枚参数 stem（如 `rr_zx_..._s1`）出现在执行 run 命令里。
      if (!hit && fromCriterion) {
        const stems = norm(fromCriterion).split(/\s+/).map((t) => t.replace(/^['"`]+|['"`]+$/g, ''))
          .filter((t) => /^[A-Za-z0-9_./-]{6,}$/.test(t) && !/^(node|pnpm|npx|tsx|bash|cd|&&|scripts|apps)$/.test(t));
        if (stems.length > 0) {
          hit = pickBy((m) => { const r = norm(m.command); return stems.some((s) => r.includes(s)); });
        }
      }
    }
    if (!hit) return c;
    const ref = String(hit[0]).startsWith('run:') ? String(hit[0]) : `run:${hit[0]}`;
    // 执行 run 置于首位：收口当屏物化证据时取首条对得上的 meta（命令/退出码/输出尾）。
    return { ...c, evidence_refs: [ref, ...refs] };
  });
}

/**
 * zx_20261208_3「映」（艾宾浩斯·遗忘曲线：收口当屏即时复现，不留待翻找）：
 * 给逐条核对结论补上**该条目绑定的执行证据原文**——命令、退出码、输出尾。
 *
 * 为什么在落账时物化、而不是展示时按 `run:<id>` 再查一遍：
 *   `wa_task_runtime_evidence` 的读取默认只取最近 20 条（`listRuntimeEvidence` 的 limit），
 *   留到事后查会让「凭什么通过」在证据被挤出窗口后变成一句空引用——正是「遗忘曲线 / 日后翻找」的病灶。
 *   物化进 `acceptance_check` 快照 ⇒ 结论与证据同刻落定、永不失联，收口当屏即可逐条复现。
 *
 * 取数规则（确定性、不猜）：逐条取 `evidence_refs` 里**第一条**能对上命令索引的 `run:<id>`，
 *   取它的 command/exitCode/outputTail；没有对得上的 run（纯文档判据 / 旧账）则原样返回该条。
 *
 * 纯函数：不改入参、不碰库。`commandIndex` 缺省 ⇒ 逐字原样返回（旧调用点行为不变）。
 */
export function attachCommandEvidence(
  checks: AcceptanceCheckItem[],
  commandIndex?: EvidenceCommandIndex,
): AcceptanceCheckItem[] {
  if (!commandIndex) return checks;
  return checks.map((c) => {
    const refs = Array.isArray(c.evidence_refs) ? c.evidence_refs : [];
    let meta: EvidenceCommandMeta | undefined;
    for (const r of refs) {
      if (typeof r !== 'string' || !r.trim().startsWith('run:')) continue;
      const id = r.trim();
      const m = commandIndex.own?.get(id) ?? commandIndex.tree?.get(id);
      if (m && String(m.command ?? '').trim()) { meta = m; break; }
    }
    if (!meta) return c;
    return {
      ...c,
      command: meta.command,
      exit_code: meta.exitCode ?? null,
      ...(meta.outputTail ? { output_tail: meta.outputTail } : {}),
    };
  });
}

/**
 * 纯决策：给定"模型是否走通"与"LLM 原始文本"→ 结局 + 待落账条目。
 * 四个出口（无模型／未吐 JSON／异常／真通过）全在此判定，agent-executor 只负责取数与落账，不再自己判。
 *
 * zx_20261105_1 M1：可传已解析（并已过 `enforceEvidenceBoundChecks`）的 `checks`，避免二次解析；
 * 解析成功但**零条目** ⇒ `empty_checks`（空数组不是"全部通过"）。
 */
export function decideAcceptanceOutcome(input: {
  kind: 'ok' | 'no_model' | 'exception';
  text: string | null;
  checks?: AcceptanceCheckItem[] | null;
  /** zx_20261109_1 B5：输入判据的有序行（`splitCriteriaLines`）——用于回填与回显缺失判定。 */
  criteriaOrder?: string[] | null;
  /**
   * zx_20261118_2 M5：用户已写下的逐条豁免。只对 `passed:false` 的条目生效；
   * 被豁免者仍留在 `failed[]`（带 `waived:true`），但**不再拼进拒收 block**。
   * 引擎侧只读账上已有豁免——agent 无法在 finalize_task 里自造。
   */
  waivers?: readonly AcceptanceWaiverItem[] | null;
}): { outcome: AcceptanceOutcome; checks: AcceptanceCheckItem[]; criteriaOrder?: string[] } {
  if (input.kind === 'no_model') return { outcome: { ran: false, reason: 'no_model' }, checks: [] };
  if (input.kind === 'exception') return { outcome: { ran: false, reason: 'error' }, checks: [] };
  const parsed = input.checks !== undefined ? input.checks : parseAcceptanceChecks(input.text || '');
  if (!parsed) return { outcome: { ran: false, reason: 'no_json' }, checks: [] };
  if (parsed.length === 0) return { outcome: { ran: false, reason: 'empty_checks' }, checks: [] };
  const order = Array.isArray(input.criteriaOrder)
    ? input.criteriaOrder.map((s) => String(s ?? '').trim()).filter(Boolean)
    : [];
  const aligned = order.length > 0 ? alignChecksToCriteria(parsed, order) : null;
  // zx_20261118_2 M5：先套用户豁免，再判收口——豁免不改 `passed`，只打 `waived` 标记。
  const checks0 = aligned ? aligned.checks : parsed;
  const checks = input.waivers && input.waivers.length > 0
    ? applyAcceptanceWaivers(checks0, input.waivers).checks
    : checks0;
  const withOrder = order.length > 0 ? { criteriaOrder: order } : {};
  if (aligned && aligned.echoMissing > 0) {
    // 条数对不上 / 文本补不齐 ⇒ 这轮**不算判成**（unjudged），绝不冒名全过。
    return { outcome: { ran: false, reason: 'criteria_echo_missing' }, checks, ...withOrder };
  }
  // 已豁免的未达项不再阻断收口；未豁免的仍照旧拒收。
  const failed = checks.filter((c) => c.passed === false && c.waived !== true);
  if (failed.length === 0) return { outcome: { ran: true, passed: true }, checks, ...withOrder };
  const block = JSON.stringify({
    error: `验收标准未达成（${failed.length} 项），请补齐后再 finalize：\n${failed.map((f) => `- ${f.criterion}: ${f.reason || '未说明'}`).join('\n')}`,
    failedAcceptance: failed,
  });
  return { outcome: { ran: true, passed: false, block }, checks, ...withOrder };
}

/**
 * 落账（读改写，只动 `acceptance_check` 一个键，零 schema 变更）。
 * best-effort：落库失败不抛——不因记账失败阻断 finalize。
 *
 * zx_20260923_1 M1（德经·五十四章「善建者不拔」）：**返回值改读回语义**——
 * 返回**账上现在生效的那一笔**（被守卫拦下时即旧账），而非"刚提交的那一笔"。
 * 调用方据此得知"我这笔到底落没落上"，不必自己再读一次库、也无从误以为已落上。
 */
export function persistAcceptanceCheck(
  db: Database.Database,
  taskId: string,
  payload: AcceptanceCheckPayload,
): AcceptanceCheckPayload {
  try {
    const row = db.prepare('SELECT context_json FROM wa_tasks WHERE id = ?').get(taskId) as { context_json?: string } | undefined;
    const ctx = JSON.parse(row?.context_json || '{}') as Record<string, unknown>;
    const prev = ctx.acceptance_check;
    if (!maySupersedeLedger(prev, payload)) {
      // 非结论不得覆盖结论（见 `maySupersedeLedger`）：账上保持原样，如实回传旧账。
      return prev as AcceptanceCheckPayload;
    }
    ctx.acceptance_check = payload;
    db.prepare('UPDATE wa_tasks SET context_json = ? WHERE id = ?').run(JSON.stringify(ctx), taskId);
    return payload;
  } catch { /* 验收证据落库 best-effort */ }
  return payload;
}

/**
 * 结局 → 载荷 → 落账。**四种结局无一例外**都经此落一笔（这正是 G1 的修复点：
 * 此前只有"真通过"那一支落库，另外三种结局静默返回 null ⇒ 台账恒 0）。
 * 抽为单一函数是刻意的——调用方无从在某个出口上"忘记落账"，回归也跑这份真实现而非复刻判据。
 *
 * ⚠ 返回值是**账上生效的那一笔**（可能因守卫仍是旧账）——调用方不得假定它等于本支的载荷。
 */
export function recordAcceptanceOutcome(
  db: Database.Database,
  taskId: string,
  decided: { outcome: AcceptanceOutcome; checks: AcceptanceCheckItem[]; criteriaOrder?: string[] },
  extra?: {
    criteriaPathMissing?: string[];
    ambiguousPaths?: string[];
    criteriaPathResolved?: Array<{ ref: string; resolved_as: string; resolved_from: string }>;
    /** A_20261205_5：仅 `reason==='error'` 时随载荷落库。 */
    errorDetail?: { kind: string; message: string };
    /** zx_20261218_2 B2（M-22）：判据文本条数（未核验载荷另记 `declared_criteria_total`）。 */
    declaredCriteriaTotal?: number;
  },
): AcceptanceCheckPayload {
  // zx_20261109_1 B5：`criteria_echo_missing` 不是"没判过"，而是"判过但对不上题"——
  //   要保留逐条明细与计数（`criteria_total`/`passed_total`），故与真核验同走构建器，只是 `verified:false`。
  const echoMissing = !decided.outcome.ran && decided.outcome.reason === 'criteria_echo_missing';
  // zx_20261110_2 B6：路径解析账（跨任务/快照）跟着**结论**走，四处结局一视同仁。
  const pathExtra = { criteriaPathResolved: extra?.criteriaPathResolved, errorDetail: extra?.errorDetail };
  const payload: AcceptanceCheckPayload = decided.outcome.ran || echoMissing
    ? buildAcceptanceCheckPayload(decided.checks, undefined, decided.criteriaOrder, pathExtra)
    : buildUnverifiedCheckPayload(decided.outcome.reason, undefined, extra);
  return persistAcceptanceCheck(db, taskId, payload);
}

/**
 * 代拟结局 → 载荷 → 落账。与 `recordAcceptanceOutcome` **成对**：两者都只经 `persistAcceptanceCheck`
 * 落库，调用方无从在某一支上"忘记落账"。载荷本身恒 `verified:false`（见 `buildProposedCheckPayload`）。
 *
 * ⚠ 同上一函数：返回值是**账上生效的那一笔**——若账上已有真结论，代拟**不得**把它顶掉。
 */
export function recordProposedCheck(
  db: Database.Database,
  taskId: string,
  criteria: ProposedCriteria,
): AcceptanceCheckPayload {
  const payload = buildProposedCheckPayload(criteria);
  return persistAcceptanceCheck(db, taskId, payload);
}

/** `task.completed` 事件载荷里的验收三态摘要（`AcceptanceCheckPayload` 的窄面）。 */
export interface AcceptanceSummary {
  verified: boolean;
  criteria_total: number;
  passed_total: number;
  /**
   * 仅 `verified=false` 时出现。取值即 `AcceptanceUnverifiedReason` 全量——
   * **此处刻意不再抄一份清单**（zx_20260916 M1 加第五取值时，本行正是漏网的那类"第二份词表"）。
   */
  reason?: AcceptanceUnverifiedReason;
  /** zx_20261109_1 B4：`criteria_path_missing` 时带出的不存在路径（供事件/暂停文案回查） */
  criteria_path_missing?: string[];
  /** zx_20261110_2 B6：多命中、不解析的判据引用（同上，随事件/暂停文案回查） */
  ambiguous_paths?: string[];
  /** zx_20261110_2 B6：**非 own** 的判据路径解析账（事件里能答"这条题落到哪个文件、凭什么"） */
  criteria_path_resolved?: Array<{ ref: string; resolved_as: string; resolved_from: string }>;
  /** zx_20261109_1 B5：`criteria_echo_missing` 时带出的缺失条数（供事件/暂停文案回查） */
  criteria_echo_missing?: number;
  /** zx_20261118_2 M5：用户已豁免的未达项数（>0 才出现） */
  waived_total?: number;
  /** zx_20261218_2 B2（M-22）：判据文本条数（未核验早退时 criteria_total=0，另用此键如实说"N 条未判"） */
  declared_criteria_total?: number;
}

/**
 * 载荷 → 事件摘要。**两个收口出口（finalize :3961 / run_close :4370）共用同一形状**——
 * zx_20260915 P0-2(d)：此前只有 run_close 带验收，同一事件类型在两个出口上形状不同，
 * 下游无法区分「走 finalize、账上就是 no_criteria」与「老生产者压根没这个字段」。
 *
 * 无 `checked_at` ⇒ 返回 `undefined`（"没这笔账"与"账上是未通过"是两回事，不编默认态）。
 */
export function toAcceptanceSummary(ac: AcceptanceCheckLike | undefined): AcceptanceSummary | undefined {
  if (!ac || !ac.checked_at) return undefined;
  // 先取成因码：`isAcceptanceVerified` 是**类型谓词**且其断言型与入参同型，
  // 于是它一旦被调用，`ac` 在其假分支就被窄化成 `never`（`ac.reason` 取不出来）——
  // 这不是写法问题，是"判据的断言型与读点形状是同一个"的必然结果。
  const reason = ac.reason;
  const verified = isAcceptanceVerified(ac);
  const missing = Array.isArray(ac.criteria_path_missing) ? ac.criteria_path_missing.filter((p) => typeof p === 'string' && p.trim()) : [];
  const echoMissing = Number(ac.criteria_echo_missing) || 0;
  // zx_20261110_2 B6：两类路径账随摘要走——事件里既说"缺了什么"，也说"多命中的是哪几条"、
  //   "哪几条是靠别的任务登记才解析出来的"（后者正是事故里被误判成"路径缺失"的那批）。
  const ambiguous = Array.isArray(ac.ambiguous_paths) ? ac.ambiguous_paths.filter((p) => typeof p === 'string' && p.trim()) : [];
  const resolved = Array.isArray(ac.criteria_path_resolved)
    ? ac.criteria_path_resolved.filter((r) => r && typeof r.ref === 'string' && r.ref.trim())
    : [];
  const declaredTotal = Number(ac.declared_criteria_total) || 0;
  return {
    verified,
    criteria_total: Number(ac.criteria_total) || 0,
    passed_total: Number(ac.passed_total) || 0,
    ...(declaredTotal > 0 ? { declared_criteria_total: declaredTotal } : {}),
    ...(Number(ac.waived_total) > 0 ? { waived_total: Number(ac.waived_total) } : {}),
    reason: verified ? undefined : reason,
    ...(!verified && reason === 'criteria_path_missing' && missing.length > 0 ? { criteria_path_missing: missing } : {}),
    ...(!verified && reason === 'criteria_path_missing' && ambiguous.length > 0 ? { ambiguous_paths: ambiguous } : {}),
    ...(resolved.length > 0 ? { criteria_path_resolved: resolved } : {}),
    ...(!verified && reason === 'criteria_echo_missing' && echoMissing > 0 ? { criteria_echo_missing: echoMissing } : {}),
  };
}

/**
 * 读任务的验收标准。**唯一一句 SQL**——finalize 收口与 run_close 收口都从这里取，
 * 不各写一份（zx_20260915 P0-2(b)，防"同一判据两处手抄"）。
 */
export function readTaskAcceptanceCriteria(db: Database.Database, taskId: string): string {
  const row = db.prepare('SELECT acceptance_criteria FROM wa_tasks WHERE id = ?').get(taskId) as { acceptance_criteria?: string } | undefined;
  return row?.acceptance_criteria || '';
}

/** 读点看到的 acceptance_check 形状（宽松——存量数据可能只有部分键） */
export interface AcceptanceCheckLike {
  checked_at?: string;
  verified?: boolean;
  criteria_total?: number;
  passed_total?: number;
  /** zx_20261218_2 B2（M-22）：判据文本条数（旧载荷无此键 ⇒ 0） */
  declared_criteria_total?: number;
  passed?: string[];
  failed?: Array<{ criterion: string; reason: string; evidence_refs?: string[]; waived?: boolean } & CommandEvidenceView>;
  /** zx_20261118_2 M5：用户已豁免的未达项数（旧载荷无此键 ⇒ 0） */
  waived_total?: number;
  /** zx_20261109_1 B5：逐条明细（旧载荷无此键） */
  items?: AcceptanceCheckItemView[];
  reason?: AcceptanceUnverifiedReason;
  /** 仅 `'engine_proposed'` 时出现；读点走 `criteriaSourceOf`，不各自判 `undefined` */
  criteria_source?: AcceptanceCriteriaSource;
  proposed?: string[];
  proposed_checked?: ProposedCriterionCheck[];
  /** zx_20261105_1 M1：缺运行证据被强制降级的条目数（>0 才出现） */
  evidence_missing?: number;
  /** zx_20261109_1 B4：判据引用但仓库不存在的路径（仅 `criteria_path_missing` 时出现） */
  criteria_path_missing?: string[];
  /** zx_20261110_2 B6：多命中、不解析的判据引用（仅 `criteria_path_missing` 时出现） */
  ambiguous_paths?: string[];
  /** zx_20261110_2 B6：非 own 的路径解析账（跨任务/快照；四路结局都可能带） */
  criteria_path_resolved?: Array<{ ref: string; resolved_as: string; resolved_from: string }>;
  /** zx_20261109_1 B5：判据回显缺失条数（仅 `criteria_echo_missing` 时出现） */
  criteria_echo_missing?: number;
}

/**
 * 全系统**唯一**的"这份验收算不算验过"判据（M1c）。各读点一律调它，不再各写各的 `checked_at` 判断。
 * 兼容存量：老数据无 `verified` 字段 → 视为已验证（那时只有"真通过"才落库）；
 * 新数据 `verified=false`（没跑成）→ 一律**不算验过**，下游不得据此打 ✓ / 徽标 / 配方。
 */
export function isAcceptanceVerified(ac: unknown): ac is AcceptanceCheckLike {
  if (!ac || typeof ac !== 'object') return false;
  const a = ac as { checked_at?: unknown; verified?: unknown };
  if (!a.checked_at) return false;
  return a.verified !== false;
}

/**
 * zx_20261208_6 S1-2：完成门禁的**纯判据**（可 rr 直测）。
 *
 * 有判据但本轮未取得核对结论（`ran=false`），且账上也没有已核验结论（`verified=false`），
 * 用户又未显式确认接受"未判完成" ⇒ finalize 必须停下等裁定，不得静默 completed。
 * 已核验的旧账（verified=true）或用户已确认（confirmUnjudged=true）⇒ 放行。
 */
export function needsUnjudgedConfirmation(input: { ran: boolean; verified: boolean; confirmUnjudged?: boolean }): boolean {
  return !input.ran && !input.verified && input.confirmUnjudged !== true;
}

/**
 * zx_20260923_1 M1（道德经·五十四章「善建者不拔，善抱者不脱」）:
 * **一笔新账能不能覆盖账上旧账**——落账的唯一守卫。
 *
 * 病根（真库标本 `a290ae2b` 实证，见方案 §1.1）：`persistAcceptanceCheck` 是**盲覆盖**。
 * 该任务 run-2 落下 `verified:true, criteria_total:10, passed_total:2`（**有结论：8 条未达**），
 * run-3 核对**异常**（`reason:'error'`）后又落一笔，把前者**抹掉**——账面从"有证据说没达成"
 * 洗成"没有证据"，于是 90 分、`completed`、`goal_achieved:true` 一路放行。
 * **一次"没有结论"，拔掉了一条"有结论"。**
 *
 * 规则（**拦"没判成"，不拦"判成了"**）：
 *   · 旧账本**不是结论**（缺席 / `verified:false`）⇒ 一律放行。**任何**新账都比"无账/没判成"强。
 *   · 旧账**是结论**（`verified:true`）⇒ **只有新结论**（`next.verified === true`）可取代它。
 *     故"改好了 → 重判 → 通过"（`failed` → `passed`）这条路**依然走得通**——
 *     守卫拦的是"非结论覆盖结论"，不是"结论更新结论"。
 */
export function maySupersedeLedger(prev: unknown, next: AcceptanceCheckPayload): boolean {
  if (!isAcceptanceVerified(prev)) return true;
  return next.verified === true;
}

/** 验收结论的四态（`acceptanceVerdictOf` 的值域）。**「没题目」与「有题没判成」是两回事**，不得同名。 */
export type AcceptanceVerdict = 'not_checked' | 'unjudged' | 'failed' | 'passed';

/**
 * zx_20260923_1 M2（维特根斯坦「意义即用法」）: **「有题未判成」的成因码**——词表**一处真源**。
 *
 * 与 `'no_criteria'`/`'no_user_criteria'`（**没有题目**：无人许诺判据，也无从代拟）的区别是本质的：
 * 这三个码的含义是「**题目在**（任务上写了验收标准），只是这轮**没判成**」。
 *
 * 为什么单列（承 A4 的**理据边界**，见 `acceptanceVerdictOf` 的长注释）：A4 之所以规定
 * "未核验 ≠ 未通过、不压分"，理由是**不该拿"没有题目"去罚一个规划类任务**——
 * 这条理据**只覆盖"没有题目"**。而"有题没判成"若也走同一条路（不压分**且**照标完成），
 * 就是把"这轮没判成"当成了"判过了"：真库标本 `a290ae2b` 的 `criteria` 长 348 字
 * （题目明明在），核对 `error` 后却被放行标 `completed`（方案 §1.1）。
 *
 * 渲染层是词表的**第二个落点**，故本词表与判定函数**同出一处**，`TaskDetailPage.tsx` 直接引
 * `isUnjudgedReason`，不另抄一份三码清单。
 */
export const UNJUDGED_REASONS: readonly AcceptanceUnverifiedReason[] = ['no_model', 'no_json', 'error', 'empty_checks', 'criteria_path_missing', 'criteria_echo_missing'];

/** 该"没取得结论"的成因是不是「**有题未判成**」（判定与文案共用的唯一读点）。 */
export function isUnjudgedReason(reason: AcceptanceUnverifiedReason | undefined | null): boolean {
  return !!reason && UNJUDGED_REASONS.includes(reason);
}

/**
 * zx_20261218_13 B2（M-23）：用户在 ask_user 里选择「确认未判完成」的**唯一识别口**。
 *
 * 真实选项文案有 `确认未判完成（我用 confirm_unjudged=true 收口…）` / `确认未判完成（我接受本轮未判完成…）`；
 * 也接受英文 `confirm_unjudged`。`重新判卷` 只要不含「确认未判完成」即 false（不误把重判选项当接受）。
 */
export function isConfirmUnjudgedReply(text: unknown): boolean {
  const s = String(text ?? '').trim();
  if (!s) return false;
  if (/重新判卷/.test(s) && !/确认未判完成|confirm[_-]?unjudged/i.test(s)) return false;
  return /确认未判完成|confirm[_-]?unjudged/i.test(s);
}

/** 落 `context_json` 的用户裁定键（`acceptance_user_decision`）——应答当刻写、收口后清。 */
export const ACCEPTANCE_USER_DECISION_KEY = 'acceptance_user_decision';

export interface ConfirmedUnjudgedDecision {
  decision: 'confirm_unjudged';
  /** 用户原话（留痕理由） */
  reason: string;
  at: string;
  by: 'user';
}

/** 读已持久化的「确认未判完成」裁定（坏形/缺键 ⇒ null，不猜）。 */
export function confirmedUnjudgedDecisionOf(ctx: unknown): ConfirmedUnjudgedDecision | null {
  const raw = (ctx && typeof ctx === 'object' ? (ctx as Record<string, unknown>)[ACCEPTANCE_USER_DECISION_KEY] : undefined) as
    | Partial<ConfirmedUnjudgedDecision>
    | undefined;
  if (!raw || typeof raw !== 'object') return null;
  if (raw.decision !== 'confirm_unjudged') return null;
  const reason = String(raw.reason ?? '').trim();
  if (!reason) return null;
  const at = String(raw.at ?? '').trim();
  const by = raw.by === 'user' ? 'user' : 'user';
  return { decision: 'confirm_unjudged', reason, at, by };
}

/** 验收未通过时完成分的压降上限（<60，与 `agent-executor.ts` 的 D1「未达交付」同尺）。 */
export const ACCEPTANCE_FAILED_SCORE_CAP = 45;
/**
 * zx_20261116_3 M3「判」：**有判据但未判成**（`unjudged`）的完成分上限。
 * 用户裁定：未判成不是“没达成”，但也不能拿 95 分冒充达成；封 60、`goal_achieved=false`，
 * 待重判通过后才可恢复。真标本 `9895078f`：0/0 error → 95 分、goal=true。
 */
export const ACCEPTANCE_UNJUDGED_SCORE_CAP = 60;

/**
 * zx_20260916 M1（维特根斯坦「意义即用法」/ 道德经·七十一章「知不知，上」）：
 * **验收结论进完成判定的唯一判据**。完成分、终态、`goal_achieved` 三个出口一律调它，不各自复刻谓词。
 *
 * 病根（§1.1）：验收账记得对、面板也画得出，却**没有一个出口**把"未通过"传导到完成判定上 ⇒
 * 同屏出现「已完成」(绿徽) + `excellent 90分` + 「0 通过 · 8 未达」三种互相否认的口径。
 *
 * 四态之分（承 A4 裁定的**理据边界**）：
 *   · `verified === true` 且 `passed_total < criteria_total` ⇒ `'failed'`。
 *   · `verified === true` 且 `passed_total >= criteria_total` ⇒ `'passed'`。
 *   · `verified !== true` 且成因属 `UNJUDGED_REASONS`（`no_model`/`no_json`/`error`/`empty_checks`）
 *     ⇒ **`'unjudged'`**（zx_20260923_1 M2 新增）——**「有题未判成」**。
 *     题意：题目**在**（任务上写了判据），这轮**没判成**。**不压分**（一以贯之"未核验 ≠ 未通过"），
 *     但**不标完成**——"没判成"绝不能当作"判过了"放行（真库标本 §1.1 正是这样被放行的）。
 *   · 其余（缺省 / `no_criteria` / `no_user_criteria` / `output_insufficient` / 未知码 / 缺 reason）
 *     ⇒ `'not_checked'`——**「没有题目」**：A4 的理据**只覆盖这一支**（不该拿"无人许诺判据"
 *     去罚规划类任务，否则整类被压到 45 分＝另一种失实）。
 *     `output_insufficient` 留在此支是刻意的：该 run 在内容闸上就 return 了，**从未进入验收判定**，
 *     它有自己的处置（置 pending 重跑），且 `rr_zx_20260920_1` 已钉死"它不压分"。
 *
 * ⚠ 边界如实记录：`verified:true` 且 `0/0`（模型返回空数组）按上式读作 `'passed'`。它**不触发**任何
 *   压降或暂停（本判据的下游只对 `'failed'` 动作），故不改判；此边界已记入前轮方案 §十一。
 *   同理 `'unjudged'` **不压分**（`capScoreByAcceptanceVerdict` 只对 `'failed'` 动作，逐字未动），
 *   它的处置在终态层：`exec-finalize.ts` 的 `unjudged` 分支。**两处各司其职，不是两本账**——
 *   压分与否由本函数的值域唯一决定，终态由 `finalizeRunClose` 唯一决定。
 */
export function acceptanceVerdictOf(ac: unknown): AcceptanceVerdict {
  if (!isAcceptanceVerified(ac)) return isUnjudgedReason((ac as AcceptanceCheckLike | undefined)?.reason) ? 'unjudged' : 'not_checked';
  const total = Number(ac.criteria_total) || 0;
  const passed = Number(ac.passed_total) || 0;
  // zx_20261118_2 M5：豁免项也算"已满足"，但它是用户裁定而非模型判过——
  //   明细仍由 `waived_total` 单独可见（verdict 只答"能不能收口"）。
  const waived = Number(ac.waived_total) || 0;
  return passed + waived < total ? 'failed' : 'passed';
}

/**
 * zx_20261221_2 B8（M-28）：**验收结论 × 用户覆盖（completion_override）读侧统一**——展示/统计/复盘
 * 只认本函数，不在各处自行拼「verified + override」。
 *
 * 病根：已完成任务的 `acceptance_check` 与 `completion_override` 并存——S2 `verified:false/0 条` +
 *   `acceptance_unjudged`；S_final `passed 2/4 failed 2` + `acceptance_failed_user_accepted`；
 *   下游只读 `acceptance_check.verified/passed/failed` 会把已完成任务误报为「未验收/验收失败」。
 * 规则：用户明确接受（两种 override）⇒ 读侧结论为 `user_accepted_unjudged` / `user_accepted_failed`；
 *   无 override ⇒ 与 `acceptanceVerdictOf` 逐字一致（passed/failed/unjudged/not_checked）。
 *   不改写账形状、不改写入路径。
 */
export type AcceptanceDisplayVerdict = AcceptanceVerdict | 'user_accepted_unjudged' | 'user_accepted_failed';

export function acceptanceDisplayVerdict(ac: unknown, override: unknown): AcceptanceDisplayVerdict {
  const k = (override && typeof override === 'object' ? (override as { kind?: unknown }).kind : undefined);
  if (k === 'acceptance_unjudged') return 'user_accepted_unjudged';
  if (k === 'acceptance_failed_user_accepted') return 'user_accepted_failed';
  return acceptanceVerdictOf(ac);
}

/** 用户是否已明确接受本轮验收结果（未判成 / 已判未达）——读侧布尔便捷判据。 */
export function acceptanceAcceptedByUser(override: unknown): boolean {
  const k = (override && typeof override === 'object' ? (override as { kind?: unknown }).kind : undefined);
  return k === 'acceptance_unjudged' || k === 'acceptance_failed_user_accepted';
}

/**
 * zx_20261104_1 M1（道德经·七十一章「知不知，上」/ 维特根斯坦「意义即用法」）:
 * **「目标达成」这一步到底拿什么作凭据**——四态一处真源。
 *
 * 与 `acceptanceVerdictOf` 的分工：那边判"验收这一轮是什么结论"（含 `unjudged`/`not_checked` 的区分），
 * 这边只回答"完成账上的 `goal_achieved` 能不能用验收结论背书"：
 *   · `acceptance_passed`：**有题目**（`criteria_total > 0`）且全部通过——唯一可直接背书的凭据。
 *   · `acceptance_failed`：有题目、已核验，但没全过——明确的反证。
 *   · `score_only`：没有可用验收结论（无账 / 无题目 / 未核验 / 未判成 / 0 题目）——只能按质量分推断。
 *   · `none`：连完成账都没有（由调用方按缺省处理；本函数对 `undefined` 载荷给 `none`）。
 *
 * ⚠ `verified:true` 且 `0/0` 落 `score_only`（不是 `acceptance_passed`）：没有题目就没有凭据，
 *   不能拿"空数组全过"冒充"已验收达成"。
 */
export type GoalEvidence = 'acceptance_passed' | 'acceptance_passed_with_waivers' | 'acceptance_failed' | 'score_only' | 'none' | 'unjudged';

export function goalEvidenceOf(ac: AcceptanceCheckLike | undefined | null): GoalEvidence {
  if (!ac || typeof ac !== 'object') return 'none';
  if (!ac.checked_at) return 'none';
  if (isAcceptanceVerified(ac)) {
    const total = Number(ac.criteria_total) || 0;
    const passed = Number(ac.passed_total) || 0;
    // zx_20261118_2 M5：用户豁免的未达项计入"可背书"——但凭据名必须与"全过"分开，
    //   否则完成账上的 `acceptance_passed` 会掩盖"N 条是人担的"这一事实。
    const waived = Number(ac.waived_total) || 0;
    if (total > 0) {
      if (passed >= total) return 'acceptance_passed';
      if (passed + waived >= total) return 'acceptance_passed_with_waivers';
      return 'acceptance_failed';
    }
  }
  // zx_20261116_3 M3「判」：有题未判成是一个**独立的凭据态**，不再混进 `score_only`。
  if (isUnjudgedReason(ac.reason)) return 'unjudged';
  return 'score_only';
}

/**
 * 三态 → 完成分压降。**压降阈值只此一处**（`ACCEPTANCE_FAILED_SCORE_CAP`）——两个消费点
 * （`assessCompletionQuality` 的第 4 条压降、run_close 收口的 `failed` 分支）都调它，
 * 不各写一个 `Math.min(…, 45)`（同判据两处手抄即分叉之源）。
 */
export function capScoreByAcceptanceVerdict(score: number, verdict: AcceptanceVerdict): number {
  if (verdict === 'failed') return Math.min(score, ACCEPTANCE_FAILED_SCORE_CAP);
  // zx_20261116_3 M3「判」：有题未判成同样封 60（用户 2026-11-16 裁定）。
  if (verdict === 'unjudged') return Math.min(score, ACCEPTANCE_UNJUDGED_SCORE_CAP);
  return score;
}
