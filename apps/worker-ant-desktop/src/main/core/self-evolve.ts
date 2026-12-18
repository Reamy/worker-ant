/**
 * zx_20261016_3 批二 · M34 受控自进化 —— **提案台账 + 源码边界**（闸的存储半边）。
 *
 * 是什么：自产"规则/阈值/技能"这类**能改变引擎行为的东西**，一律先落一行 `pending` 提案，
 *   经人工闸（批四的 IPC + 面板）批准后才生效，且生效前存回滚点。本模块只做**存储与边界**，
 *   不建"自动生成并自动应用"的引擎——那正是红线（roadmap 原文：③ **绝不允许**自动改源码）。
 *
 * 为什么批二就先建它（诚实登记，↔ 方案 §0.4 纪律）：台账的**第一个真生产者**就是批二的自愈对策
 *   （熔断产出的"阈值调整"类对策以 `pending` 进本表）。若把建表推到批四，批二就只能"产对策却没有
 *   落点"，台账也会在建好之后仍是一张空表——那正是本仓反复治过的"做了没用上"。
 *   故：**DDL + 守卫 + 写入（`recordProposal`）** 随批二落地；批四补**读与人工闸**（`listProposals` /
 *   `decideProposal` / IPC / 面板）——已齐。
 *
 * ⚠ 红线守卫（康德·批判·先划界）：目标解析后落在**源码树**（`apps/` `packages/` `scripts/` `.github/`）
 *   ⇒ **拒**，且**落库前就拒**（`pending` 也不许）——不允许先把"改源码"这件事记进账里再说。
 */

// ⚠ **零运行期 import**（同 `four-causes.ts` / `healing-outcome.ts` 纪律）：renderer 要引本模块的
//   词表（`PROPOSAL_DECISIONS`）与判据，故不得 `import 'node:crypto'`——id 取全局 `crypto.randomUUID()`
//   （Node ≥20 的 webcrypto 全局，`agent-executor.ts` 已有先例）。`better-sqlite3` 仅类型引用，打包期擦除。
import type Database from 'better-sqlite3';

/** 提案种类（词表唯一真源）。 */
export const SELF_EVOLVE_KINDS = ['skill', 'rule', 'threshold'] as const;
export type SelfEvolveKind = (typeof SELF_EVOLVE_KINDS)[number];

/**
 * 提案状态（词表唯一真源）：
 * `pending` 待人工 → `approved`/`rejected`；`applied` 已生效（可回滚）；
 * `quarantined` 复盘判坏后**自动停效**（可人工解除，也可人工回滚）；`rolled_back` 账上终结。
 *
 * zx_20261204_4 S5：新增 `quarantined` 时**穷举了全部读点**——本数组、`PROPOSAL_DECISIONS`、
 * `decideProposal` 状态迁移、`proposalImpact`/`impactSummary` 的 `status IN (...)`、待办读模型两处过滤、
 * Dashboard 的状态观感表、以及 rr 对状态集的断言。新增第七态时请再扫一遍这条清单。
 *
 * zx_20261208_1 S4：新增 `unverified`（**未验证**）——提案已生效，但**没有绑定校验命令**，
 *   `verifyAppliedProposal` 跑不出「凭什么通过」。它与 `failed`（跑了、没过、已回滚）分属两件事：
 *   **没跑过 ≠ 跑了没过**。语义落点（同一次穷举，四处）：
 *     · 状态迁移：`decideProposal` 的 `rollback` 允许从 `unverified` 起（生效过就能回滚）；
 *     · 隔离扫描：`self-evolve-quarantine.ts` 的候选集合含 `unverified`（生效过的都要能被自动停效）；
 *     · 影响/计数：`self-evolve-impact.ts` 三处 `status IN (...)`、`self-evolve-digest.ts` 的 ProposalCounts；
 *     · 界面：Dashboard `PROPOSAL_STATUS_META`（穷举 Record ⇒ 漏加即类型报错）。
 */
// zx_20261208_4 S4：新增第八态 `retired`（**退役**）——与 `rolled_back` 是**两条**终态路径：
//   · `rolled_back` = 某次生效被判定"不能要"，恢复旧值、账上终结（一次动作的否定）；
//   · `retired`    = 一条提案被反复证明"没用/变差"，**须人工确认**后**正式退役**，
//                    不再进入候选池（不能被 approve / 不能被自动隔离扫描选中），
//                    但台账行与证据（`retire_evidence`）**保留**，可复查、可恢复（→ `quarantined`）。
//   它不由任何自动路径落定：判据与写口全在 `self-evolve-retire.ts`，写前要求 `confirmed === true`
//   且写入人不是 `system*` / `auto*`（见该模块 `RETIRE_REASON_LABEL` 与人闸）。
export const SELF_EVOLVE_STATUSES = ['pending', 'approved', 'rejected', 'applied', 'unverified', 'quarantined', 'rolled_back', 'retired'] as const;

/** 退役终态的字面量（唯一真源；`self-evolve-retire.ts` 与界面都引它，不各写一份会漂的字符串）。 */
export const RETIRED_STATUS = 'retired';

/**
 * zx_20261128_2 B3：自产提案的**默认回归门**（RSI-3）。
 *
 * **历史（zx_20261208_1 S4 已废止该兜底）**：此前所有生产者都不传 `verify_cmds` ⇒
 * `verifyAppliedProposal` 走「未绑命令 ⇒ 视为通过」，回归门等于不存在。S4 起未绑命令改落显式
 * `unverified`（可见、可筛、不计「已改进」），本常量仍作为自产提案的**默认**回归门命令。
 * 只要有一条确定性 rr 脚本能覆盖自进化模块本身，就足以让门真正开合。
 */
export const DEFAULT_SELF_EVOLVE_VERIFY_CMDS: readonly string[] = ['scripts/rr_zx_20261128_3.ts'];
export type SelfEvolveStatus = (typeof SELF_EVOLVE_STATUSES)[number];

/** 提案台账建表语句（**唯一真源**：生产与受控回归夹具同引此处，夹具不手抄）。 */
export const SELF_EVOLVE_DDL = `
  CREATE TABLE IF NOT EXISTS wa_self_evolve_proposals (
    id TEXT PRIMARY KEY,
    kind TEXT NOT NULL,
    target TEXT NOT NULL,
    payload_json TEXT,
    status TEXT NOT NULL DEFAULT 'pending',
    source TEXT,
    note TEXT,
    created_at TEXT DEFAULT (datetime('now')),
    decided_at TEXT,
    decided_by TEXT,
    rollback_point TEXT,
    apply_result TEXT,
    -- zx_20261204_4 S5：自动隔离的三件账。旧库由 ensureSelfEvolveTable 逐列 ALTER 补上。
    quarantine_point TEXT,
    quarantine_at TEXT,
    quarantine_reason TEXT,
    -- zx_20261204_8 S8「正—反—合」里的「反」：可观测的反例信号（出现即说明这条改进是错的）。
    --   旧库由 ensureSelfEvolveTable 逐列 ALTER 补上，补列后为 NULL（历史行）。
    counter_evidence TEXT,
    counter_kind TEXT,
    -- S8：新提案 = 1（approve 前必须有合格反例）；旧库补列默认 0 ⇒ 历史行，不追溯、不伪造（裁定 Q5）。
    counter_required INTEGER NOT NULL DEFAULT 0,
    -- zx_20261208_4 S4：退役四件账（**证据保留**：退役不删行、不删证据，可复查、可恢复）。
    --   旧库由 ensureSelfEvolveTable 逐列 ALTER 补上，补列后为 NULL（历史行）。
    retire_at TEXT,
    retire_by TEXT,
    retire_reason TEXT,
    -- 建议退役那一刻的**逐窗证据**（连续 N 个观察窗的判定快照，JSON）——退役后仍可复核"凭什么退"。
    retire_evidence TEXT
  );
`;

/** 建表（**唯一入口**：生产启动、`recordProposal`、受控回归都走这里）。 */
export function ensureSelfEvolveTable(db: Database.Database): void {
  try {
    db.exec(SELF_EVOLVE_DDL);
  } catch { /* 建不出来不阻断启动；写入侧对缺表另有一层 try 兜底 */ }
  // 旧库补列：SQLite 没有 `ADD COLUMN IF NOT EXISTS`，重复列的错误按「已经补过」忽略。
  for (const col of ['quarantine_point', 'quarantine_at', 'quarantine_reason']) {
    try { db.exec(`ALTER TABLE wa_self_evolve_proposals ADD COLUMN ${col} TEXT`); } catch { /* 已存在 */ }
  }
  // S8：反例三列。`counter_required` 补列带非空默认 0 —— 旧库已存在的每一行因此成为「历史行」，
  //   闸门对它们不生效（裁定 Q5：不追溯、不伪造反例）；新提案由 `recordProposal` 显式写 1。
  for (const col of ['counter_evidence', 'counter_kind']) {
    try { db.exec(`ALTER TABLE wa_self_evolve_proposals ADD COLUMN ${col} TEXT`); } catch { /* 已存在 */ }
  }
  try { db.exec('ALTER TABLE wa_self_evolve_proposals ADD COLUMN counter_required INTEGER NOT NULL DEFAULT 0'); } catch { /* 已存在 */ }
  // zx_20261208_4 S4：退役四列（同上，重复列按「已补过」忽略）。
  for (const col of ['retire_at', 'retire_by', 'retire_reason', 'retire_evidence']) {
    try { db.exec(`ALTER TABLE wa_self_evolve_proposals ADD COLUMN ${col} TEXT`); } catch { /* 已存在 */ }
  }
}

/**
 * **源码树前缀**——目标落在这里即**拒**（红线：绝不自动改源码）。
 * 与仓库目录结构同一把尺；改目录结构须同步此表（本表是这一条红线的唯一真源）。
 * ⚠ 一律**小写**——比较前目标已折叠大小写（见 `assertProposalTargetAllowed`）。
 */
export const SOURCE_TREE_PREFIXES: readonly string[] = ['apps/', 'packages/', 'scripts/', '.github/'];

/**
 * 红线守卫：这条提案的目标**允不允许**动？
 *
 * 判据取"目标**是不是源码树里的路径**"：相对路径看前缀，绝对路径看是否含源码树段。
 * 非路径型目标（如 `policy.cascade_fail_threshold` 这类设置键）放行——那是本闸**允许**动的对象。
 *
 * 反证标本（批四 rr）：`target='apps/worker-ant-desktop/src/main/core/agent-executor.ts'` ⇒ 被拒。
 */
export function assertProposalTargetAllowed(target: string): { ok: true } | { ok: false; reason: string } {
  const raw = String(target ?? '').trim();
  if (!raw) return { ok: false, reason: 'empty_target' };
  const p = raw.replace(/\\/g, '/');
  // ⚠ **大小写不敏感**：macOS 默认卷（APFS/HFS+）大小写不敏感 ⇒ `Apps/x.ts` 与 `apps/x.ts` 是**同一个文件**。
  //   若按原样比较，大写一个字母就绕过了这道红线（"拒得掉"是假象）。故一律折叠大小写后再判。
  const rel = p.replace(/^\.\//, '').toLowerCase();
  for (const pre of SOURCE_TREE_PREFIXES) {
    if (rel === pre.slice(0, -1) || rel.startsWith(pre)) return { ok: false, reason: 'source_mutation_forbidden' };
  }
  // 绝对路径：把每一段拆开看有没有源码树目录段（`/abs/…/worker-ant/apps/…`）。
  if (rel.startsWith('/')) {
    const segs = rel.split('/').filter(Boolean);
    for (let i = 0; i < segs.length; i++) {
      const cur = `${segs[i]}/`;
      if (SOURCE_TREE_PREFIXES.includes(cur)) return { ok: false, reason: 'source_mutation_forbidden' };
      if (segs[i] === '.github') return { ok: false, reason: 'source_mutation_forbidden' };
    }
  }
  return { ok: true };
}

export interface SelfEvolveProposal {
  id: string;
  kind: string;
  target: string;
  payload_json: string | null;
  status: string;
  source: string | null;
  note: string | null;
  created_at: string;
  decided_at: string | null;
  decided_by: string | null;
  rollback_point: string | null;
  apply_result: string | null;
  /** zx_20261204_4 S5：隔离时「停效前那一刻」的有效值（解除隔离时据此恢复）。 */
  quarantine_point?: string | null;
  /** 最近一次自动/人工隔离的时刻（解除后仍保留，用作防抖冷却）。 */
  quarantine_at?: string | null;
  /** 为什么被隔离（给人看的一句话）。 */
  quarantine_reason?: string | null;
  /** zx_20261204_8 S8：反例信号原文（形如 `assert: …` / `err: …` / `log: …` / `grep: …`）。 */
  counter_evidence?: string | null;
  /** S8：反例信号种类（取自前缀，`assert` | `err` | `log` | `grep`）。 */
  counter_kind?: string | null;
  /** S8：1 = 须带合格反例才可 approve（新提案）；0/null = 历史行，闸门不追溯（裁定 Q5）。 */
  counter_required?: number | null;
  /**
   * zx_20261208_4 S4：退役三件账 + 逐窗证据。
   *   `retire_at` 有值即说明"这条提案已被人工确认退役"；`retire_evidence` 是当时的判定快照，
   *   退役后仍可复查"凭什么退"（证据保留，不随状态变化被抹掉）。
   */
  retire_at?: string | null;
  retire_by?: string | null;
  retire_reason?: string | null;
  retire_evidence?: string | null;
}

// ─────────────────────────────────────────────────────────────────────────────
// S8 · 「正—反—合」的反例闸与闭环判定（纯函数，零 IO——rr 可直接 import 断言）
// ─────────────────────────────────────────────────────────────────────────────

/**
 * 反例信号的可观测前缀（唯一真源）。**自然语言空话（「注意观察效果」）没有前缀 ⇒ 拒收**——
 * 方案 §3.2「防形式主义」：反例必须是**能被机器/日志判出来**的东西。
 */
export const COUNTER_EVIDENCE_KINDS = ['assert', 'err', 'log', 'grep'] as const;
export type CounterEvidenceKind = (typeof COUNTER_EVIDENCE_KINDS)[number];

/** 反例正文（去掉前缀与空白后）的最小长度——低于此视为空话（方案 §3.2 阈值 `[待确认 P2]`，取方案建议值 8）。 */
export const COUNTER_EVIDENCE_MIN_CHARS = 8;

/** 反例校验不合格的原因码（唯一词表；界面与 rr 都读它，不各写一份中文）。 */
export type CounterEvidenceReject = 'empty' | 'missing_prefix' | 'too_short';

export const COUNTER_EVIDENCE_REJECT_LABEL: Record<CounterEvidenceReject, string> = {
  empty: '反例为空',
  missing_prefix: `反例须以可观测信号开头（${COUNTER_EVIDENCE_KINDS.map((k) => `${k}:`).join(' / ')}）`,
  too_short: `反例正文不足 ${COUNTER_EVIDENCE_MIN_CHARS} 字（写清「出现什么就说明这条改进是错的」）`,
};

/** 反例校验结果。`ok:true` 时 `kind` 为前缀推出的信号种类、`text` 为归一化后的原文。 */
export type CounterEvidenceVerdict =
  | { ok: true; kind: CounterEvidenceKind; text: string }
  | { ok: false; reason: CounterEvidenceReject; text: string };

/**
 * 校验一条反例（**唯一判据**：写库、人工闸、闭环判定三处同引本函数，不各写一份正则）。
 *
 * 规则（方案 §3.2）：
 *   ① 去空白后为空 ⇒ `empty`；
 *   ② 必须以 `assert:` / `err:` / `log:` / `grep:` 开头（大小写不敏感）⇒ 否则 `missing_prefix`；
 *   ③ 前缀后的正文去空白后 ≥ {@link COUNTER_EVIDENCE_MIN_CHARS} 字 ⇒ 否则 `too_short`。
 */
export function validateCounterEvidence(input: unknown): CounterEvidenceVerdict {
  const raw = String(input ?? '').trim();
  if (!raw) return { ok: false, reason: 'empty', text: '' };
  const m = /^(assert|err|log|grep)\s*[:：]\s*([\s\S]*)$/i.exec(raw);
  if (!m) return { ok: false, reason: 'missing_prefix', text: raw };
  const kind = m[1]!.toLowerCase() as CounterEvidenceKind;
  const body = m[2]!.trim();
  if (body.length < COUNTER_EVIDENCE_MIN_CHARS) return { ok: false, reason: 'too_short', text: raw };
  return { ok: true, kind, text: `${kind}: ${body}` };
}

/** 人工闸对反例的判定结果。 */
export interface CounterGateVerdict {
  ok: boolean;
  /** 判定采用的反例原文（`ok:true` 且有值时，调用方应把它落库） */
  text?: string;
  kind?: CounterEvidenceKind;
  /** 失败原因码（`counter_evidence_required` / `counter_evidence_<CounterEvidenceReject>`） */
  reason?: string;
  /** 给人看的一句话（界面直接用） */
  detail?: string;
}

/**
 * **反例必填闸**：这条提案现在能不能 approve？
 *
 * 只对 `counter_required = 1` 的提案（新提案）强制；历史行（旧库补列默认 0）**不追溯**（裁定 Q5）。
 * `incoming` 允许在批准时补写（人工当场给出反例），补写的合规反例会随本次批准一并落库。
 *
 * ⚠ 本函数**不改状态机语义**：它只回答「能不能批」，批不动就留 `pending` 并如实回因由。
 */
export function counterGateOf(
  row: Pick<SelfEvolveProposal, 'counter_required' | 'counter_evidence'>,
  incoming?: unknown,
): CounterGateVerdict {
  const required = Number(row.counter_required ?? 0) === 1;
  const incomingText = String(incoming ?? '').trim();
  const current = incomingText || String(row.counter_evidence ?? '').trim();
  if (!current) {
    if (!required) return { ok: true };
    return {
      ok: false,
      reason: 'counter_evidence_required',
      detail: '缺反例：没写「出现什么就说明这条改进是错的」（以 assert:/err:/log:/grep: 开头）',
    };
  }
  const v = validateCounterEvidence(current);
  if (!v.ok) {
    return {
      ok: false,
      reason: `counter_evidence_${v.reason}`,
      detail: `反例不合格（${COUNTER_EVIDENCE_REJECT_LABEL[v.reason]}）；本条不得批准`,
    };
  }
  return { ok: true, text: v.text, kind: v.kind };
}

/** 闭环缺件的原因码（唯一词表；界面与 rr 同读）。 */
export type ClosureMissing = 'payload' | 'counter_evidence' | 'rollback_point' | 'verify_cmds' | 'verify_evidence';

export const CLOSURE_MISSING_LABEL: Record<ClosureMissing, string> = {
  payload: '缺提案载荷',
  counter_evidence: '缺反例',
  rollback_point: '缺回滚点（或「无需回滚」标记）',
  // zx_20261208_1 S4：没绑定命令（无可跑之物）与「有命令但没跑」是两件事，界面各说各的。
  verify_cmds: '未绑校验命令 ⇒ 未验证（unverified）',
  verify_evidence: '缺回归门实跑证据',
};

/** 闭环判定结果：`closed` 才算「已改进」；`open` 必须带缺件清单（不只给一个「开环」）。 */
export interface ClosureVerdict {
  state: 'closed' | 'open';
  missing: ClosureMissing[];
  /** 人读一句话 */
  text: string;
}

/**
 * **闭环判定**（方案 §3.3「闭环定义（收紧）」）——`closed` 当且仅当四件齐：
 *   ① 提案有载荷（`payload_json` 里有除 `verify_cmds` 外的实字段）；
 *   ② 反例非空**且格式合格**；
 *   ③ 回滚点非空，或载荷里显式标了 `no_rollback: true`（「无需回滚」的显式标记，不是默认放过）；
 *   ④ `verify_cmds` 有**实跑证据**（`apply_result` 里出现 `回归门通过：…`——由
 *      `verifyAppliedProposal` 在真跑成功后才写）。
 *
 * 缺任一 ⇒ `open`，界面只能显示「开环」，**不得计作「已改进」**。
 */
export function closureOf(row: SelfEvolveProposal): ClosureVerdict {
  const missing: ClosureMissing[] = [];
  let payload: Record<string, unknown> = {};
  try {
    const parsed = JSON.parse(String(row.payload_json ?? '{}')) as unknown;
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) payload = parsed as Record<string, unknown>;
  } catch { payload = {}; }
  const hasPayload = Object.entries(payload).some(
    ([k, v]) => k !== 'verify_cmds' && (typeof v === 'string' ? v.trim().length > 0 : v !== null && v !== undefined),
  );
  if (!hasPayload) missing.push('payload');
  if (!validateCounterEvidence(row.counter_evidence).ok) missing.push('counter_evidence');
  const noRollbackNeeded = payload.no_rollback === true;
  if (!String(row.rollback_point ?? '').trim() && !noRollbackNeeded) missing.push('rollback_point');
  const verifyCmds = sanitizeVerifyCmds(payload.verify_cmds);
  const ranVerify = /回归门通过/.test(String(row.apply_result ?? ''));
  // S4：没命令 ⇒ 缺「可跑的判据」；有命令但没跑 ⇒ 缺「实跑证据」。两者界面文案不同（见 CLOSURE_MISSING_LABEL）。
  if (verifyCmds.length === 0) missing.push('verify_cmds');
  else if (!ranVerify) missing.push('verify_evidence');
  const state: ClosureVerdict['state'] = missing.length === 0 ? 'closed' : 'open';
  return {
    state,
    missing,
    text: state === 'closed'
      ? '闭环：三段齐（提案 / 反例 / 回滚点）且有回归门实跑证据'
      : `开环：${missing.map((m) => CLOSURE_MISSING_LABEL[m]).join('、')}`,
  };
}

/**
 * 落一条 **`pending`** 提案（**唯一写入口**：只此一处 INSERT）。
 *
 * ⚠ 守卫在**写之前**判：目标落源码树 ⇒ **不落库**、返回 `{ok:false, reason:'source_mutation_forbidden'}`。
 *   调用方（自愈熔断支）对 `ok:false` 只记审计日志——不静默、也不把它当"已提案"。
 */
/**
 * zx_20261127_10 RSI-3（Q4 裁定：**回归门只跑 rr 脚本**）：把提案里的验证命令收敛到唯一合法形态。
 *
 * 只接受 `scripts/rr_*.ts` 脚本名（可带/不带 `scripts/` 前缀）；**一律拒绝**跑测试框架与整包类型检查的那类
 * 重命令（Q4 裁定：回归门只跑 rr 脚本，不放进任何其它命令）——它们会跑满整个套件、耗时不可控，且与"改一条规则"不成比例。
 * 未知/非法输入 ⇒ 丢弃该条（**不猜、不改写成别的**）。
 */
export function sanitizeVerifyCmds(input: unknown): string[] {
  const raw = Array.isArray(input) ? input : [];
  const out: string[] = [];
  for (const x of raw) {
    const s = String(x ?? '').trim().replace(/^\.\//, '');
    if (!s) continue;
    const m = /^(?:scripts\/)?(rr_[A-Za-z0-9_.-]+\.ts)$/.exec(s);
    if (!m) continue;
    const norm = `scripts/${m[1]}`;
    if (!out.includes(norm)) out.push(norm);
  }
  return out;
}

export function recordProposal(
  db: Database.Database,
  o: {
    kind: SelfEvolveKind;
    target: string;
    payload?: unknown;
    source?: string;
    note?: string;
    verifyCmds?: unknown;
    /** S8：反例信号原文（合规形态见 `validateCounterEvidence`）。不合格也落库，但闸门会挡批准。 */
    counterEvidence?: unknown;
    /** S8：本提案是否**须带反例才可批准**（真实生产者一律 `true`；历史/测试夹具缺省 `false`） */
    requireCounter?: boolean;
  },
): { ok: true; id: string } | { ok: false; reason: string } {
  const g = assertProposalTargetAllowed(o.target);
  if (!g.ok) return g;
  // RSI-3：验证命令只认 rr 脚本（不合法的一律丢弃，不猜、不改写）。
  const cmds = sanitizeVerifyCmds(o.verifyCmds);
  const basePayload = (o.payload && typeof o.payload === 'object' && !Array.isArray(o.payload)) ? (o.payload as Record<string, unknown>) : {};
  const payload = cmds.length > 0 ? { ...basePayload, verify_cmds: cmds } : basePayload;
  // S8：反例原文归一化（合格才归一；不合格**原样存**——台账要能看见人到底写了什么）。
  const counterRaw = String(o.counterEvidence ?? '').trim();
  const counterVerdict = counterRaw ? validateCounterEvidence(counterRaw) : null;
  const counterText = counterVerdict && counterVerdict.ok ? counterVerdict.text : (counterRaw || null);
  const counterKind = counterVerdict && counterVerdict.ok ? counterVerdict.kind : null;
  const counterRequired = o.requireCounter === true ? 1 : 0;
  try {
    ensureSelfEvolveTable(db);
    const id = crypto.randomUUID();
    db.prepare(
      "INSERT INTO wa_self_evolve_proposals (id, kind, target, payload_json, status, source, note, counter_evidence, counter_kind, counter_required) " +
      "VALUES (?, ?, ?, ?, 'pending', ?, ?, ?, ?, ?)",
    ).run(id, o.kind, o.target, JSON.stringify(payload), o.source ?? null, o.note ?? null, counterText, counterKind, counterRequired);
    return { ok: true, id };
  } catch (err) {
    return { ok: false, reason: `write_failed: ${String(err)}` };
  }
}

/**
 * 同一目标**是否已有待批提案**——**去重守卫**，供"每 10 分钟一跳"的自愈扫描用。
 *
 * 为什么必要：熔断支（同异常 24h ≥3 次）**每一轮扫描都会再次命中**（异常还在，计数只增不减），
 * 若每次都投一条提案，台账十条一屏全是同一件事 ⇒ 人工闸被噪声淹没（"狼来了"）。
 * 故同一 `target` 只要有 `pending` 就不重复记账；已 `rejected` 的不算（那是"被否过"，可以有新理由再投）。
 */
export function hasPendingProposalFor(db: Database.Database, target: string): boolean {
  try {
    const r = db.prepare("SELECT COUNT(*) as c FROM wa_self_evolve_proposals WHERE target = ? AND status = 'pending'").get(target) as { c: number } | undefined;
    return !!r && r.c > 0;
  } catch {
    return false;
  }
}

/**
 * zx_20261218_13 B7（M-26）：同一 `target` 是否**已有任意状态**的提案（pending / applied / rejected /
 * quarantined / rolled_back 均算）。供「同自然周只提醒一次」去重——用户拒绝/回滚后同周不再重发。
 */
export function hasAnyProposalFor(db: Database.Database, target: string): boolean {
  try {
    const r = db.prepare('SELECT COUNT(*) as c FROM wa_self_evolve_proposals WHERE target = ?').get(target) as { c: number } | undefined;
    return !!r && r.c > 0;
  } catch {
    return false;
  }
}

/** 人工闸的三个动作（词表唯一真源，IPC 与面板同引一份，不各写一份字符串）。 */
export const PROPOSAL_DECISIONS = ['approve', 'reject', 'rollback', 'release'] as const;
export type ProposalDecision = (typeof PROPOSAL_DECISIONS)[number];

export interface DecideResult {
  ok: boolean;
  /** 决定后的状态（失败时给当下状态，便于界面如实显示"没动过"）。 */
  status?: SelfEvolveStatus;
  reason?: string;
  /** 给人看的一句话（落 `apply_result`，界面看得见）。 */
  detail?: string;
}

/** `wa_settings` 里某键的**原始值**：`null` = 该键**本就不存在**（与"存在且为空串"是两回事）。 */
function readSettingRaw(db: Database.Database, key: string): string | null {
  const r = db.prepare('SELECT value FROM wa_settings WHERE key = ?').get(key) as { value: string } | undefined;
  return r ? r.value : null;
}

/**
 * zx_20261027_3 M4「批了就用」：**自我优化规则**的唯一设置键。
 * 此前 `rule` 类提案只停在 `approved`（「尚无应用器」）——批了却什么也没发生，
 * 人工闸成了"点了没反应"。现由 `applyProposal` 真写入 JSON 字符串数组，执行期由
 * `buildTaskContext` 注入 system 块（`readSelfEvolveRules` 是唯一读出口）。
 */
export const SELF_EVOLVE_RULES_KEY = 'agent.self_rules';
/** 规则清单上限（条 / 单条字数 / 注入块总字数）——超限**拒写**或**整条丢弃**，不截半条。 */
export const SELF_EVOLVE_MAX_RULES = 10;
export const SELF_EVOLVE_MAX_RULE_CHARS = 600;
export const SELF_RULES_BLOCK_MAX_CHARS = 2000;
export const SELF_RULES_HEADING = '## 自我优化规则（人工批准，须遵守）';

/**
 * 读生效中的自我优化规则（**唯一读出口**；缺表/坏 JSON/非数组一律 `[]`，不抛）。
 * ⚠ 读侧宽容、写侧严格：`applyProposal` 遇到坏值**拒绝覆盖**（坏值可能是手改遗留，静默抹掉=毁数据）。
 */
export function readSelfEvolveRules(db: Database.Database): string[] {
  try {
    const raw = readSettingRaw(db, SELF_EVOLVE_RULES_KEY);
    if (!raw) return [];
    const arr = JSON.parse(raw) as unknown;
    if (!Array.isArray(arr)) return [];
    return arr
      .filter((x): x is string => typeof x === 'string' && x.trim().length > 0)
      .map((x) => x.trim());
  } catch {
    return [];
  }
}

/**
 * 把规则拼成执行期 system 块（纯函数，rr 直测）。
 * 总字数超 `maxChars` ⇒ 从**后往前整条丢弃**并在块尾如实说明丢了几条——
 * 半条规则比没有更危险（模型会照着半句走）。
 */
export function buildSelfRulesBlock(
  rules: readonly string[],
  maxChars = SELF_RULES_BLOCK_MAX_CHARS,
): { text: string; dropped: number } {
  if (rules.length === 0) return { text: '', dropped: 0 };
  const lines = rules.map((r) => `- ${r.replace(/\s+/g, ' ').trim()}`).filter((l) => l.length > 2);
  const kept: string[] = [];
  let used = SELF_RULES_HEADING.length;
  for (const line of lines) {
    if (used + line.length + 1 > maxChars) break;
    kept.push(line);
    used += line.length + 1;
  }
  const dropped = lines.length - kept.length;
  const tail = dropped > 0 ? `\n（另有 ${dropped} 条规则超出上下文预算，本次未注入）` : '';
  if (kept.length === 0) return { text: '', dropped };
  return { text: `${SELF_RULES_HEADING}\n${kept.join('\n')}${tail}`, dropped };
}

/**
 * `rule` 类提案的应用器（zx_20261027_3 M4）：载荷 `{ text }`，真写入 `agent.self_rules` 数组。
 * 拒绝写入的四种情形都**如实带原因**、状态停在 `approved`（不假装生效）：
 *   · 缺 `text`；· 单条超 `SELF_EVOLVE_MAX_RULE_CHARS`；· 已在清单中（去重）；· 已达 `SELF_EVOLVE_MAX_RULES` 条。
 * 另：现有值**不是字符串数组**（手改遗留/坏 JSON）⇒ 拒绝覆盖——写入侧严格，宁可不动也不毁旧值。
 */
function applyRuleProposal(db: Database.Database, row: SelfEvolveProposal): DecideResult & { rollbackPoint?: string } {
  let payload: { text?: unknown } = {};
  try { payload = JSON.parse(row.payload_json || '{}') as { text?: unknown }; } catch { /* 坏载荷按缺 text 处置 */ }
  const text = typeof payload.text === 'string' ? payload.text.trim() : '';
  if (!text) return { ok: false, status: 'approved', detail: '已批准；但提案载荷缺 text，无从应用' };
  if (text.length > SELF_EVOLVE_MAX_RULE_CHARS) {
    return { ok: false, status: 'approved', reason: 'rule_too_long', detail: `已批准；但规则 ${text.length} 字超过上限 ${SELF_EVOLVE_MAX_RULE_CHARS} 字，未生效` };
  }
  const previous = readSettingRaw(db, SELF_EVOLVE_RULES_KEY);
  let existing: string[] = [];
  if (previous !== null) {
    try {
      const parsed = JSON.parse(previous) as unknown;
      if (!Array.isArray(parsed) || parsed.some((x) => typeof x !== 'string')) throw new Error('not_string_array');
      existing = (parsed as string[]).map((x) => x.trim()).filter(Boolean);
    } catch {
      return { ok: false, status: 'approved', reason: 'rules_unreadable', detail: '已批准；但现有规则不是字符串数组，拒绝覆盖（防止毁掉旧值）' };
    }
  }
  if (existing.includes(text)) {
    return { ok: false, status: 'approved', reason: 'rule_duplicated', detail: '已批准；该规则已在生效清单中，未重复写入' };
  }
  if (existing.length >= SELF_EVOLVE_MAX_RULES) {
    return { ok: false, status: 'approved', reason: 'rule_limit', detail: `已批准；但规则已达上限 ${SELF_EVOLVE_MAX_RULES} 条，未生效（请先回滚旧规则）` };
  }
  try {
    const next = [...existing, text];
    db.prepare("INSERT OR REPLACE INTO wa_settings (key, value, updated_at) VALUES (?, ?, datetime('now'))").run(SELF_EVOLVE_RULES_KEY, JSON.stringify(next));
    return {
      ok: true,
      status: 'applied',
      rollbackPoint: JSON.stringify({ setting_key: SELF_EVOLVE_RULES_KEY, previous }),
      detail: `已应用：自我优化规则（现共 ${next.length} 条）`,
    };
  } catch (err) {
    return { ok: false, status: 'approved', reason: `apply_failed: ${String(err)}`, detail: `应用失败：${String(err)}` };
  }
}

/**
 * 应用一条提案（**唯一 apply 实现**；只由 `decideProposal{approve}` 调用——**无任何定时/自动路径**）。
 *
 * ⚠ **`threshold` 与 `rule` 有应用器**（zx_20261027_3 M4 起 `rule` 真写入
 *   `agent.self_rules` 并由执行期注入）。`skill` 仍无真生产者（台账里出现只会是人工投的），
 *   对它**不假装已生效**：回 `approved` 并如实说"尚无应用器"——`applied` 这个状态必须意味着
 *   "引擎行为真的变了"，否则它就成了又一个"标高而实空"。
 *
 * ⚠ **回滚点存的是"旧值本身"**：旧值**不存在** ⇒ 存 `previous: null`，回滚时**删键**（恢复"不存在"），
 *   而不是写回一个等价的默认值——"10 分钟"与"没设过"在账上、在设置页上都不是一回事。
 */
/**
 * zx_20261127_10 RSI-4：`skill` 类提案的**应用器**——批准后在 `wa_skills` 落一条 `draft`。
 *
 * 纪律（与 rule/threshold 同）：只写 `draft`（**不自动启用**）、`source` 留在提案上可追；
 * `rollback_point` 记 `{ skill_id }`，回滚即删那一行（不会碰到既有技能——同名冲突时宁可失败也不覆盖）。
 */
function applySkillProposal(db: Database.Database, row: SelfEvolveProposal): DecideResult & { rollbackPoint?: string } {
  let payload: { name?: unknown; text?: unknown; description?: unknown; steps?: unknown } = {};
  try { payload = JSON.parse(row.payload_json || '{}') as typeof payload; } catch { /* 坏载荷按缺字段处置 */ }
  // 生产者可能只给 `text`（同 rule 类的写法）——技能名优先取 `name`，缺则取 `text`。
  const name = String(payload.name ?? payload.text ?? '').trim().slice(0, 60);
  if (!name) return { ok: false, status: 'approved', detail: '已批准；但提案载荷缺 name，无从落成技能' };
  const id = crypto.randomUUID();
  try {
    db.prepare(
      "INSERT INTO wa_skills (id, name, description, category, enabled, status, config) VALUES (?, ?, ?, 'self_evolve', 0, 'draft', ?)",
    ).run(id, name, String(payload.description ?? '').trim().slice(0, 500), JSON.stringify({ steps: payload.steps ?? [], proposal_id: row.id }));
    return {
      ok: true,
      status: 'applied',
      rollbackPoint: JSON.stringify({ skill_id: id }),
      detail: `已应用：技能「${name}」以 draft 落库（未启用）`,
    };
  } catch (err) {
    return { ok: false, status: 'approved', reason: `apply_failed: ${String(err)}`, detail: `应用失败（同名技能已存在？）：${String(err)}` };
  }
}

/**
 * zx_20261208_4 S4：**候选池口径**（唯一真源）——哪些提案还有资格被 `applyProposal` 选中。
 *
 * 目前只有 `pending` 一种（其余状态要么已经生效过、要么已被否/被隔离/已回滚/已退役）。
 * 特别地：`retired`（退役）**永远**不在候选池里——退役的含义就是"别再自动或半自动地把它拉回来生效"。
 * 界面上的「批准」按钮、`decideProposal` 的 approve 分支、`applyProposal` 自身都读这一个判据，
 * 三处不会各写一份会漂的条件。
 */
export function isApplyCandidate(row: { status?: unknown }): boolean {
  return String(row?.status ?? '') === 'pending';
}

function applyProposal(db: Database.Database, row: SelfEvolveProposal): DecideResult & { rollbackPoint?: string } {
  // 兜底（防御性）：即便调用点漏判，退役/已终结的提案也不会被应用器选中。
  if (!isApplyCandidate(row)) {
    return { ok: false, status: row.status as SelfEvolveStatus, reason: 'not_apply_candidate', detail: `已${row.status === RETIRED_STATUS ? '退役' : '终结'}的提案不再进入候选池，不会被应用` };
  }
  if (row.kind === 'rule') return applyRuleProposal(db, row);
  if (row.kind === 'skill') return applySkillProposal(db, row);  // RSI-4
  if (row.kind !== 'threshold') {
    return { ok: false, status: 'approved', detail: `已批准；但 \`${row.kind}\` 类提案尚无应用器（不假装已生效）` };
  }
  let payload: { suggested?: unknown } = {};
  try { payload = JSON.parse(row.payload_json || '{}') as { suggested?: unknown }; } catch { /* 坏载荷按缺 suggested 处置 */ }
  const suggested = String(payload.suggested ?? '').trim();
  if (!suggested) return { ok: false, status: 'approved', detail: '已批准；但提案载荷缺 suggested，无从应用' };
  try {
    const previous = readSettingRaw(db, row.target);
    db.prepare("INSERT OR REPLACE INTO wa_settings (key, value, updated_at) VALUES (?, ?, datetime('now'))").run(row.target, suggested);
    return {
      ok: true,
      status: 'applied',
      rollbackPoint: JSON.stringify({ setting_key: row.target, previous }),
      detail: `已应用：${row.target} = ${suggested}（原值 ${previous ?? '未设置'}）`,
    };
  } catch (err) {
    return { ok: false, status: 'approved', reason: `apply_failed: ${String(err)}`, detail: `应用失败：${String(err)}` };
  }
}

/**
 * **人工闸**（唯一入口；IPC `selfEvolve:decide` 直通此处）。
 *
 * 状态迁移（其余一律 `bad_state` **原样不动**——不许"点了没反应但状态变了"）：
 *   · `approve`  —— 仅 `pending` ⇒ `applied`（有应用器）/ `approved`（无应用器，如实）；
 *   · `reject`   —— 仅 `pending` ⇒ `rejected`；
 *   · `rollback` —— 仅 `applied` / `unverified`（生效未验证）/ `quarantined` ⇒ `rolled_back`（恢复 `rollback_point` 里的旧值）。
 *
 * ⚠ **红线守卫在 `decide` 再判一次**（与建表写口两处同判据）：写口被绕过（直插 SQL）的源码目标
 *   提案，在这里同样**动不了**——留 `pending` 并回 `source_mutation_forbidden`，由人工显式 `reject`。
 */
export function decideProposal(
  db: Database.Database,
  o: { id: string; decision: ProposalDecision; by?: string; counterEvidence?: string },
): DecideResult {
  const by = (o.by && String(o.by).trim()) || 'user';
  let row: SelfEvolveProposal | undefined;
  try {
    row = db.prepare('SELECT * FROM wa_self_evolve_proposals WHERE id = ?').get(o.id) as SelfEvolveProposal | undefined;
  } catch (err) {
    return { ok: false, reason: `read_failed: ${String(err)}` };
  }
  if (!row) return { ok: false, reason: 'not_found' };

  const setDecided = (status: SelfEvolveStatus, rollbackPoint: string | null, applyResult: string): SelfEvolveStatus => {
    db.prepare(
      "UPDATE wa_self_evolve_proposals SET status = ?, decided_at = datetime('now'), decided_by = ?, rollback_point = COALESCE(?, rollback_point), apply_result = ? WHERE id = ?",
    ).run(status, by, rollbackPoint, applyResult, o.id);
    return status;
  };

  if (o.decision === 'reject') {
    if (row.status !== 'pending') return { ok: false, status: row.status as SelfEvolveStatus, reason: 'bad_state' };
    return { ok: true, status: setDecided('rejected', null, '人工拒绝，未生效'), detail: '已拒绝' };
  }

  // ⚠ **红线守卫只拦"会改变世界"的动作**（`approve` / `rollback` / `release`）——`reject` 在上一支已返回。
  //   拒绝只是一句"不"，不改任何东西；若连拒都拦，被绕过塞进来的坏行就**永远钉在 `pending` 队列里**
  //   清不掉（"待批"变成"待批到永远"）。故守卫放在 `reject` **之后**：拒得掉，动不了。
  const guard = assertProposalTargetAllowed(row.target);
  if (!guard.ok) return { ok: false, status: row.status as SelfEvolveStatus, reason: guard.reason };

  if (o.decision === 'approve') {
    if (row.status !== 'pending') return { ok: false, status: row.status as SelfEvolveStatus, reason: 'bad_state' };
    // zx_20261208_4 S4：候选池判据同源（退役/终结的提案即便状态栏被手改成 pending 也进不来）。
    if (!isApplyCandidate(row)) return { ok: false, status: row.status as SelfEvolveStatus, reason: 'not_apply_candidate' };
    // S8 · **反例必填闸**（方案 §3.2 / 兵法「投之亡地然后存」）：不给「证伪条件」不得批准。
    //   ⚠ 只对 `counter_required = 1` 的新提案生效（历史行默认 0 ⇒ 不追溯，裁定 Q5）；
    //   批准时允许当场补写反例（`counterEvidence`），合规就与本条一并落库。
    //   批不动就**原样留 `pending`** 并如实回因由——不改状态机语义、不静默放过。
    const gate = counterGateOf(row, o.counterEvidence);
    if (!gate.ok) return { ok: false, status: row.status as SelfEvolveStatus, reason: gate.reason, detail: gate.detail };
    if (gate.text && gate.text !== String(row.counter_evidence ?? '').trim()) {
      try {
        db.prepare('UPDATE wa_self_evolve_proposals SET counter_evidence = ?, counter_kind = ? WHERE id = ?')
          .run(gate.text, gate.kind ?? null, o.id);
      } catch { /* 补写失败不阻断批准，但下面的闭环判定仍按库里的真值算（不会假装写了） */ }
    }
    const a = applyProposal(db, row);
    return { ok: a.ok, status: setDecided(a.status ?? 'approved', a.rollbackPoint ?? null, a.detail ?? ''), reason: a.reason, detail: a.detail };
  }

  if (o.decision === 'release') {
    if (row.status !== 'quarantined') return { ok: false, status: row.status as SelfEvolveStatus, reason: 'bad_state' };
    const r = releaseQuarantined(db, row);
    if (!r.ok) return { ok: false, status: row.status as SelfEvolveStatus, reason: r.reason, detail: r.detail };
    db.prepare(
      "UPDATE wa_self_evolve_proposals SET status = 'applied', apply_result = ? WHERE id = ?",
    ).run(r.detail ?? '已解除隔离：恢复停效前的值', o.id);
    return { ok: true, status: 'applied', detail: r.detail };
  }

  // rollback：真生效过（或曾生效未验证 / 曾被隔离）的才谈得上回滚
  // zx_20261208_1 S4：`unverified` 也是"已经生效过了"——它缺的是证据，不是效果；故同样可回滚。
  if (row.status !== 'applied' && row.status !== 'unverified' && row.status !== 'quarantined') {
    return { ok: false, status: row.status as SelfEvolveStatus, reason: 'bad_state' };
  }
  const r = revertAppliedEffect(db, row);
  if (!r.ok) return { ok: false, status: row.status as SelfEvolveStatus, reason: r.reason, detail: r.detail };
  return { ok: true, status: setDecided('rolled_back', null, r.detail ?? ''), detail: r.detail };
}

interface EffectResult { ok: boolean; detail?: string; reason?: string }

/** 回滚/隔离共用：把「生效时改的那点东西」恢复成 `rollback_point` 里的旧值。 */
function revertAppliedEffect(db: Database.Database, row: SelfEvolveProposal): EffectResult {
  let rp: { setting_key?: unknown; previous?: unknown; skill_id?: unknown } = {};
  try { rp = JSON.parse(row.rollback_point || '{}') as typeof rp; } catch { /* 坏回滚点按缺处置 */ }
  // RSI-4：技能类提案的回滚 = 删掉当初落下的那一条 draft（按 id，不动同名既有技能）。
  const skillId = String(rp.skill_id ?? '').trim();
  if (skillId) {
    try {
      db.prepare('DELETE FROM wa_skills WHERE id = ?').run(skillId);
      return { ok: true, detail: `已停效：删除技能 ${skillId.slice(0, 8)}（draft，未启用）` };
    } catch (err) {
      return { ok: false, reason: `rollback_failed: ${String(err)}` };
    }
  }
  const key = String(rp.setting_key ?? '').trim();
  if (!key) return { ok: false, reason: 'no_rollback_point' };
  try {
    const previous = typeof rp.previous === 'string' ? rp.previous : null;
    if (previous === null) db.prepare('DELETE FROM wa_settings WHERE key = ?').run(key);
    else db.prepare("INSERT OR REPLACE INTO wa_settings (key, value, updated_at) VALUES (?, ?, datetime('now'))").run(key, previous);
    return { ok: true, detail: `已停效：${key} 恢复为 ${previous ?? '未设置'}` };
  } catch (err) {
    return { ok: false, reason: `rollback_failed: ${String(err)}` };
  }
}

/**
 * zx_20261204_4 S5「进」：**自动隔离**——把一条 `applied` 提案暂时停效，但账目不终结。
 *
 * 与 `rollback` 的区别（这是本功能最容易被误解的一处）：
 *   · 隔离 = 恢复旧效果 + 状态 `quarantined` + 记下「停效前那一刻」的值（`quarantine_point`）；
 *     人点 `release` 可**原样恢复**，所以它是可逆的。
 *   · 回滚 = 恢复旧效果 + 状态 `rolled_back`，不可再解除。
 *
 * ⚠ 只做「停效」，不做「删除」；技能类本就 `draft` 未启用，只改状态与通知。
 */
export function quarantineProposal(
  db: Database.Database,
  o: { id: string; by?: string; reason: string },
): DecideResult {
  const by = (o.by && String(o.by).trim()) || 'system:auto';
  let row: SelfEvolveProposal | undefined;
  try {
    row = db.prepare('SELECT * FROM wa_self_evolve_proposals WHERE id = ?').get(o.id) as SelfEvolveProposal | undefined;
  } catch (err) {
    return { ok: false, reason: `read_failed: ${String(err)}` };
  }
  if (!row) return { ok: false, reason: 'not_found' };
  if (row.status !== 'applied') return { ok: false, status: row.status as SelfEvolveStatus, reason: 'bad_state' };
  const guard = assertProposalTargetAllowed(row.target);
  if (!guard.ok) return { ok: false, status: row.status as SelfEvolveStatus, reason: guard.reason };

  const point = quarantinePointOf(db, row);
  if (!point.ok) return { ok: false, status: 'applied', reason: point.reason, detail: point.detail };
  const revert = revertAppliedEffect(db, row);
  if (!revert.ok) return { ok: false, status: 'applied', reason: revert.reason, detail: revert.detail };

  const detail = `已自动隔离（${o.reason}）；${revert.detail ?? '效果已停用'}`;
  try {
    db.prepare(
      "UPDATE wa_self_evolve_proposals SET status = 'quarantined', quarantine_point = ?, quarantine_at = datetime('now'), quarantine_reason = ?, apply_result = ? WHERE id = ?",
    ).run(point.point ?? '{}', o.reason, detail, o.id);
    return { ok: true, status: 'quarantined', detail };
  } catch (err) {
    return { ok: false, status: 'applied', reason: `quarantine_failed: ${String(err)}` };
  }
}

/** 隔离前那一刻的有效值——解除隔离时据此恢复（rule 的正文 / threshold 的当前值 / skill 的 id）。 */
function quarantinePointOf(db: Database.Database, row: SelfEvolveProposal): { ok: boolean; point?: string; reason?: string; detail?: string } {
  let payload: Record<string, unknown> = {};
  try { payload = JSON.parse(row.payload_json || '{}') as Record<string, unknown>; } catch { /* 坏载荷按缺字段 */ }
  if (row.kind === 'rule') {
    const text = typeof payload.text === 'string' ? payload.text.trim() : '';
    if (!text) return { ok: false, reason: 'no_payload_text', detail: 'rule 提案缺 text，无法记录隔离点' };
    return { ok: true, point: JSON.stringify({ rule_text: text }) };
  }
  if (row.kind === 'threshold') {
    const key = String(row.target ?? '').trim();
    if (!key) return { ok: false, reason: 'no_target', detail: 'threshold 提案缺 target' };
    return { ok: true, point: JSON.stringify({ setting_key: key, value: readSettingRaw(db, key) }) };
  }
  if (row.kind === 'skill') {
    let rp: { skill_id?: unknown } = {};
    try { rp = JSON.parse(row.rollback_point || '{}') as typeof rp; } catch { /* 缺 id 则只改状态 */ }
    return { ok: true, point: JSON.stringify({ skill_id: String(rp.skill_id ?? '').trim() || null }) };
  }
  return { ok: false, reason: 'unknown_kind', detail: `未知提案类别 ${row.kind}` };
}

/** 解除隔离：把 `quarantine_point` 里的有效值重新落回（rule 追加 / threshold 写值 / skill 只改状态）。 */
function releaseQuarantined(db: Database.Database, row: SelfEvolveProposal): EffectResult {
  let point: { rule_text?: unknown; setting_key?: unknown; value?: unknown; skill_id?: unknown } = {};
  try { point = JSON.parse(row.quarantine_point || '{}') as typeof point; } catch { return { ok: false, reason: 'no_quarantine_point' }; }

  const ruleText = typeof point.rule_text === 'string' ? point.rule_text.trim() : '';
  if (ruleText) {
    const previous = readSettingRaw(db, SELF_EVOLVE_RULES_KEY);
    let existing: string[] = [];
    if (previous !== null) {
      try {
        const parsed = JSON.parse(previous) as unknown;
        if (!Array.isArray(parsed) || parsed.some((x) => typeof x !== 'string')) throw new Error('not_string_array');
        existing = (parsed as string[]).map((x) => x.trim()).filter(Boolean);
      } catch {
        return { ok: false, reason: 'rules_unreadable', detail: '现有规则不是字符串数组，拒绝覆盖' };
      }
    }
    if (existing.includes(ruleText)) return { ok: true, detail: '已解除隔离：该规则本来就在生效清单中' };
    if (existing.length >= SELF_EVOLVE_MAX_RULES) return { ok: false, reason: 'rule_limit', detail: `规则已达上限 ${SELF_EVOLVE_MAX_RULES} 条，无法解除隔离` };
    try {
      db.prepare("INSERT OR REPLACE INTO wa_settings (key, value, updated_at) VALUES (?, ?, datetime('now'))").run(SELF_EVOLVE_RULES_KEY, JSON.stringify([...existing, ruleText]));
      return { ok: true, detail: '已解除隔离：规则重新生效' };
    } catch (err) {
      return { ok: false, reason: `apply_failed: ${String(err)}` };
    }
  }

  const key = String(point.setting_key ?? '').trim();
  if (key) {
    const value = typeof point.value === 'string' ? point.value : null;
    try {
      if (value === null) db.prepare('DELETE FROM wa_settings WHERE key = ?').run(key);
      else db.prepare("INSERT OR REPLACE INTO wa_settings (key, value, updated_at) VALUES (?, ?, datetime('now'))").run(key, value);
      return { ok: true, detail: `已解除隔离：${key} 恢复为 ${value ?? '未设置'}` };
    } catch (err) {
      return { ok: false, reason: `apply_failed: ${String(err)}` };
    }
  }

  // skill：draft 本就未启用，解除隔离只把状态改回 applied。
  return { ok: true, detail: '已解除隔离：技能仍为 draft（未启用）' };
}

/**
 * zx_20261127_10 RSI-3（后半）：**应用后回归门**——`applied` 之后跑一次 `verify_cmds`，失败即回滚。
 *
 * 为什么是独立函数而不是塞进 `decideProposal`：那个人工闸是**全仓唯一入口**且是同步语义，
 * 在里面 await 子进程会把所有调用点变成异步。拆出来之后，IPC 在 approve 成功、状态确为
 * `applied` 时再调它，失败就把状态推到 `rolled_back` 并复用既有回滚分支恢复旧值。
 *
 * `runVerify` 必须**注入**：rr 用假 runner 覆盖成功/失败两态（不真跑子进程），生产由 IPC 注入真 runner。
 * 失败时 `apply_result` 写明**失败的脚本名 + 输出尾**（判据要求的"含失败的 rr 脚本名"）。
 *
 * zx_20261208_1 S4：三条出口不再有"默认通过"——
 *   · 有命令、跑过、ok   ⇒ `applied` + `apply_result` 追加「回归门通过：<命令>」（可复核凭据）；
 *   · 有命令、跑过、不 ok ⇒ `rolled_back` + 失败原文；
 *   · **没有命令**       ⇒ `unverified`（见 `markUnverifiedIfNoVerifyCmds`），绝不当作通过。
 */
export interface VerifyRunResult { ok: boolean; failedCmd?: string; tail?: string; skipped?: string }

/**
 * zx_20261208_1 S4：**未绑校验命令 ⇒ 未验证**（`unverified`）——把"没东西可跑"落成账上的显式状态。
 *
 * 为什么单独一支：回归门开关（`engine.self_evolve_verify_on`）只管"跑不跑"，管不了"有没有东西可跑"。
 *   开关关着时，载荷里根本没有 `verify_cmds` 的提案，若只留在 `applied`，界面就与"跑过且通过"混在一起
 *   ——正是「未绑命令 ⇒ 视为通过」的旧病。故这里**不看开关**：没命令即 `unverified`。
 * 语义：状态改为 `unverified`；`apply_result` **追加**一句人话（不覆盖既有应用留痕）。
 * 返回落定后的状态；非 `applied`（已回滚/已隔离等）或仍有合法命令 ⇒ `null`（不动）。
 */
export function markUnverifiedIfNoVerifyCmds(db: Database.Database, id: string): SelfEvolveStatus | null {
  let row: SelfEvolveProposal | undefined;
  try {
    row = db.prepare('SELECT id, status, payload_json FROM wa_self_evolve_proposals WHERE id = ?').get(id) as SelfEvolveProposal | undefined;
  } catch { return null; }
  if (!row || row.status !== 'applied') return null;
  let cmds: string[] = [];
  try {
    cmds = sanitizeVerifyCmds((JSON.parse(row.payload_json || '{}') as { verify_cmds?: unknown }).verify_cmds);
  } catch { cmds = []; }
  if (cmds.length > 0) return null;  // 有可跑的命令 ⇒ 交由 verifyAppliedProposal 真跑（不在这里代判）
  try {
    db.prepare("UPDATE wa_self_evolve_proposals SET status = 'unverified', apply_result = COALESCE(apply_result,'') || ? WHERE id = ?")
      .run(` · 未绑校验命令 ⇒ 未验证（unverified）：已生效但无可复核证据`, id);
  } catch { /* 落账失败不改内存结论：仍如实回报 unverified 语义 */ }
  return 'unverified';
}

export async function verifyAppliedProposal(
  db: Database.Database,
  id: string,
  runVerify: (cmds: readonly string[]) => Promise<VerifyRunResult>,
  opts: { by?: string } = {},
): Promise<{ ok: boolean; status: SelfEvolveStatus | null; failed?: { cmd: string; tail: string } }> {
  let row: SelfEvolveProposal | undefined;
  try {
    row = db.prepare(
      'SELECT id, kind, target, payload_json, status, source, note, created_at, decided_at, decided_by, rollback_point, apply_result FROM wa_self_evolve_proposals WHERE id = ?',
    ).get(id) as SelfEvolveProposal | undefined;
  } catch { return { ok: false, status: null }; }
  if (!row || row.status !== 'applied') return { ok: false, status: null };
  let cmds: string[] = [];
  try {
    cmds = sanitizeVerifyCmds((JSON.parse(row.payload_json || '{}') as { verify_cmds?: unknown }).verify_cmds);
  } catch { cmds = []; }
  if (cmds.length === 0) {
    // zx_20261208_1 S4（P1 不静默通过）：没有可跑的校验命令 ⇒ **不通过**，落显式 `unverified`。
    //   与 `failed` 严格分开：这里压根没跑（没有可复核对象），`failed` 是跑了没过、已回滚。
    const st = markUnverifiedIfNoVerifyCmds(db, id);
    return { ok: false, status: st ?? (row.status as SelfEvolveStatus) };
  }

  const r = await runVerify(cmds);
  if (r.ok) {
    try {
      db.prepare("UPDATE wa_self_evolve_proposals SET apply_result = COALESCE(apply_result,'') || ? WHERE id = ?")
        .run(` · 回归门通过：${cmds.join('、')}`, id);
    } catch { /* 留痕失败不改结论 */ }
    return { ok: true, status: 'applied' };
  }
  const failed = { cmd: String(r.failedCmd ?? cmds[0] ?? ''), tail: String(r.tail ?? '').slice(0, 400) };
  const rb = decideProposal(db, { id, decision: 'rollback', by: (opts.by && String(opts.by).trim()) || 'verify_gate' });
  const detail = `回归门失败：${failed.cmd}${failed.tail ? ` — ${failed.tail}` : ''}；已回滚（${rb.ok ? '成功' : String(rb.reason ?? '失败')}）`;
  try { db.prepare('UPDATE wa_self_evolve_proposals SET apply_result = ? WHERE id = ?').run(detail, id); } catch { /* 留痕失败不改结论 */ }
  return { ok: false, status: rb.ok ? 'rolled_back' : (row.status as SelfEvolveStatus), failed };
}

/** 读提案（**只读出口**，供批四面板/IPC 用；空集/缺表一律 `[]`，不抛）。 */
export function listProposals(db: Database.Database, limit = 50): SelfEvolveProposal[] {
  const n = Math.max(1, Math.min(200, Math.floor(Number(limit)) || 50));
  try {
    return db.prepare(
      'SELECT * FROM wa_self_evolve_proposals ORDER BY created_at DESC, rowid DESC LIMIT ?',
    ).all(n) as SelfEvolveProposal[];
  } catch {
    return [];
  }
}
