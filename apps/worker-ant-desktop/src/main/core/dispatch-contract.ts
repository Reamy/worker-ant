/**
 * zx_20261202_1 S4「契」：跨节点派发的**契约六件**与校验（方案 §4.2.2）。
 *
 * 方案原文（§4.2.2）：「**契约六件**（派发时必带，缺一不派）：输入、产出格式、验收标准、
 *   截止时间、权限边界、回执方式。」——本模块就是这六件的结构 + 校验规则。
 *
 * 病根：跨机派发只带 `prompt/title/description/acceptance_criteria` 四个键，"产出什么格式、
 *   什么时候算过期、它凭什么动我的文件、结果怎么回"四件事**不在纸上**。远端做完只能靠自述，
 *   本机收口时无从判断"这算不算数"。契约六件把"我没说清"变成**派发前就拒绝**。
 *
 * ⚠ 纯函数纪律（方案 §4.2.5「预演只读」「不变量清单」同理）：
 *   · 不读 db、不 prepare、不发事件、不取系统时间（`deadline_at` 由入参给，本模块不 `new Date()`）；
 *   · 不改入参对象（只读 + 新对象回传）。
 *
 * ⚠ 「可机检」的判据**只有一处**：复用 `acceptance-check.ts` 导出的 `isExecutionCommand`
 *   （其内核 `EXEC_COMMAND_RE` 是全仓"执行类命令"的唯一词表），本文件**不另抄一份命令首词表**
 *   （维特根斯坦·意义即用法：同义词表两处即分叉）。
 */
import { isExecutionCommand } from './acceptance-check.js';

/**
 * 契约六件的**字段名**——一处真源（rr F1 按此逐项删一件做用例，界面/账本也读它）。
 * 次序与方案 §4.2.2 的写法一致：输入、产出格式、验收标准、截止时间、权限边界、回执方式。
 */
export const DISPATCH_CONTRACT_FIELDS = [
  'inputs',
  'deliverable_format',
  'acceptance',
  'deadline_at',
  'permission_scope',
  'receipt_via',
] as const;

export type DispatchContractField = (typeof DISPATCH_CONTRACT_FIELDS)[number];

/** 六件的人话名（界面/日志用；机器码仍是字段名）。 */
export const DISPATCH_CONTRACT_FIELD_LABEL: Record<DispatchContractField, string> = {
  inputs: '输入',
  deliverable_format: '产出格式',
  acceptance: '验收标准',
  deadline_at: '截止时间',
  permission_scope: '权限边界',
  receipt_via: '回执方式',
};

/** 契约项的值形态：单行文本 / 多行（按行拼接）/ 缺省。 */
export type ContractValue = string | readonly string[] | null | undefined;

/**
 * 契约六件（方案 §4.2.2 原文）。**字段全部可选**——"可选"不是说可以不带，而是说
 * 调用方可以不给（此时 `validateDispatchContract` 会把它记进 `missing`），
 * 而不是让 TS 逼着调用方编一个假值出来（不猜默认值）。
 */
export interface DispatchContract {
  /** ① 输入：这件活拿什么当起点（文件/仓库/上游摘要/参数）。 */
  inputs?: ContractValue;
  /** ② 产出格式：交付物长什么样（文件/成果登记/代码 diff/报告章节）。 */
  deliverable_format?: ContractValue;
  /** ③ 验收标准：**必须可机检**（命令或可判定的判据）。 */
  acceptance?: ContractValue;
  /** ④ 截止时间：ISO8601 时刻（本模块只校验可解析，不比较墙钟）。 */
  deadline_at?: ContractValue;
  /** ⑤ 权限边界：它能动什么（只读 / 限本仓 / 可执行命令清单）。 */
  permission_scope?: ContractValue;
  /** ⑥ 回执方式：结果怎么回来（`ans-dispatch-result` / `run:<id>` / 人工确认）。 */
  receipt_via?: ContractValue;
}

/** 校验结局（**三项分开**：缺项、错误、以及"齐备与否"本身）。 */
export interface DispatchContractValidation {
  /** `complete && errors.length === 0`。 */
  ok: boolean;
  /** 六件是否**齐备**（与 `ok` 分开：齐备也可能带 `errors`）。 */
  complete: boolean;
  /** 缺了哪几件（逐项列出，不合并成一句"契约不全"）。 */
  missing: DispatchContractField[];
  /** 齐备但仍不合格的成因（如"验收标准不可机检"、"截止时间无法解析"）。 */
  errors: string[];
  /** 凭哪几行判为"可机检"（供界面/账本核对，不写空话）。 */
  machineCheckableLines: string[];
}

/** 「验收标准不可机检」的固定文案前缀——**一处真源**，rr 与界面都按它认。 */
export const CONTRACT_ACCEPTANCE_NOT_CHECKABLE = '验收标准不可机检';
/** 「截止时间无法解析」的固定文案前缀。 */
export const CONTRACT_DEADLINE_UNPARSABLE = '截止时间无法解析为 ISO 时刻';

/**
 * 可机检词表（**只用于"验收标准是否落成了判据"这一个问题**）。
 *
 * 刻意宽松：宁可把"看起来像判据"的句子放进来（fail-open），也不把明确可判定的句子判死——
 * 真正的验收执行仍由 `acceptance-check.ts` 负责，这里只回答"有没有写成能验的样子"。
 * 与 `isExecutionCommand` 的分工：命令类判据走它（唯一词表），非命令类判据走本词表。
 */
const MACHINE_CHECKABLE_RE =
  /退出码|exit\s*code|存在且非空|非空|不存在|包含|计数|条数|行数|长度|≥|≤|>=|<=|==|=\s*0|通过\s*\/|全绿|typecheck|rr:all|测试通过|grep|test\s+-[fd]|diff\b|json|yml|yaml|\.md|\.ts\b|\.py\b/i;

/** 反引号里写出的命令字面量（与 `acceptance-check.ts` 的 `CMD_LITERAL_RE` 同形，但**只取首词判类**）。 */
const CMD_LITERAL_RE = /`([^`\n]{1,120})`/g;

/**
 * 值 → 文本（数组按行拼接、去首尾空白）。**空值一律视为"没写"**（`''` 与 `null` 同义——
 * "写了空字符串"不是"写了内容"，这与 `decideCreateDispatch` 对空设置的处置同一纪律）。
 */
export function contractValueText(v: ContractValue): string {
  if (v == null) return '';
  if (Array.isArray(v)) return v.map((x) => String(x ?? '').trim()).filter(Boolean).join('\n');
  return String(v).trim();
}

/** 文本 → 判据行（按换行；去空白、丢空行）。 */
function linesOf(text: string): string[] {
  return text
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter(Boolean);
}

/**
 * 这一行验收标准是否**可机检**（方案 §4.2.2「验收标准必须含可执行命令或可机检判据」）。
 *
 * 两类依据，任一命中即算：
 *   ① 反引号里写出了执行类命令（`pnpm typecheck` / `node x.js` / `mvn test`）——
 *      判类复用 `isExecutionCommand`（`grep|cat|ls` 这类**只读查看不算**）；
 *   ② 写了可判定的结果词/形式（退出码 / 存在且非空 / 包含 / 计数 / ≥ / `= 0` / 测试通过…）。
 */
export function isMachineCheckableCriterion(line: string): boolean {
  const s = String(line ?? '').trim();
  if (!s) return false;
  for (const m of s.matchAll(CMD_LITERAL_RE)) {
    if (isExecutionCommand(m[1])) return true;
  }
  return MACHINE_CHECKABLE_RE.test(s);
}

/** 验收标准里**可机检的行**（空数组 = 一句能验的都没有）。 */
export function machineCheckableLines(acceptance: ContractValue): string[] {
  return linesOf(contractValueText(acceptance)).filter(isMachineCheckableCriterion);
}

/**
 * 校验契约六件（方案 §4.2.2「缺一不派」+「验收标准须可机检」）。**纯函数**。
 *
 * 判定次序（固定，便于界面对账）：
 *   ① 逐件查空 —— 空者进 `missing`（六件全缺就给六条，不合并）；
 *   ② 只为**已填**的件做形式校验（没填的报"缺"，不重复报"格式错"）；
 *   ③ `acceptance` 不可机检 ⇒ `errors` 记「验收标准不可机检」；
 *   ④ `deadline_at` 非空但解析不出时刻 ⇒ `errors` 记「截止时间无法解析为 ISO 时刻」（不猜时刻）。
 *
 * ⚠ 只校验"说不说得清"，**不校验"做不做得到"**（能力/余力/权重由 `node-match` 与 S3 预演负责）。
 */
export function validateDispatchContract(c: DispatchContract | null | undefined): DispatchContractValidation {
  const contract = c ?? {};
  const missing: DispatchContractField[] = [];
  for (const f of DISPATCH_CONTRACT_FIELDS) {
    if (!contractValueText(contract[f])) missing.push(f);
  }
  const errors: string[] = [];

  // ③ 验收标准：填了就必须能机检（"看着不错"这种自述不是判据）
  const acceptanceText = contractValueText(contract.acceptance);
  const checkable = acceptanceText ? machineCheckableLines(acceptanceText) : [];
  if (acceptanceText && checkable.length === 0) {
    const head = linesOf(acceptanceText)[0] ?? '';
    errors.push(`${CONTRACT_ACCEPTANCE_NOT_CHECKABLE}（需含可执行命令或可判定判据）：${head.slice(0, 60)}`);
  }

  // ④ 截止时间：填了就必须能解析（解析不出即"说不清什么时候过期"）
  const deadlineText = contractValueText(contract.deadline_at);
  if (deadlineText && !Number.isFinite(Date.parse(deadlineText))) {
    errors.push(`${CONTRACT_DEADLINE_UNPARSABLE}：${deadlineText.slice(0, 40)}`);
  }

  const complete = missing.length === 0;
  return { ok: complete && errors.length === 0, complete, missing, errors, machineCheckableLines: checkable };
}

/** 缺项 → 人话（`缺契约项：输入、截止时间`；空数组 ⇒ `''`）。**一处真源**（回执与界面共用）。 */
export function missingContractText(missing: readonly DispatchContractField[]): string {
  if (!missing || missing.length === 0) return '';
  return `缺契约项：${missing.map((f) => DISPATCH_CONTRACT_FIELD_LABEL[f] ?? f).join('、')}`;
}

/** 校验结局 → 一句话（`ok` 时给"六件齐备且验收可机检"，否则缺项 + 错误）。供日志/回执上屏。 */
export function describeContractValidation(v: DispatchContractValidation): string {
  if (v.ok) return '契约六件齐备，验收标准可机检';
  const parts: string[] = [];
  const miss = missingContractText(v.missing);
  if (miss) parts.push(miss);
  if (v.errors.length > 0) parts.push(v.errors.join('；'));
  return parts.join('；') || '契约不完整';
}

/**
 * 从任务行 + 可选补充字段组一份契约（**只为"能推导的"填值，推不出的留空**——
 * 留空就会被 `validateDispatchContract` 记成缺项，这正是我们要看见的事实）。
 *
 * 纪律（不猜默认值）：
 *   · `inputs` ← 标题 + 描述（这两项客观存在且就是远端执行的起点）；
 *   · `acceptance` ← 任务上的 `acceptance_criteria`（用户/上游写的判据，**不改写**）；
 *   · `receipt_via` ← 调用方给；不给就留空（不同派发路的回执口不同，本模块不替它挑一个）；
 *   · `deliverable_format` / `deadline_at` / `permission_scope` ← 调用方给（`wa_tasks` 无此列，不编）。
 */
export function contractFromTask(
  task: { title?: string | null; description?: string | null; acceptanceCriteria?: string | null },
  extra: Partial<Omit<DispatchContract, 'inputs' | 'acceptance'>> = {},
): DispatchContract {
  const inputs = [String(task.title ?? '').trim(), String(task.description ?? '').trim()].filter(Boolean).join('\n');
  return {
    inputs,
    acceptance: String(task.acceptanceCriteria ?? '').trim(),
    ...extra,
  };
}
