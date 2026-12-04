/**
 * zx_20261202_1 S4「验·裁·降」：跨节点派发的**回执状态机七态 / 三条硬规则 / 三类失败出路 / 裁决账**
 * （方案 §4.2.2、§4.2.3、§4.2.5）。
 *
 * 方案原文（§4.2.2 状态机）：
 * ```
 * draft → previewed → assigned → running → submitted → verified → accepted
 *                                              ↓            ↓
 *                                           rejected ──→ reassigned / degraded(local) / failed(留痕)
 * ```
 * 方案原文（§4.2.2 硬规则三条）：
 *   ① 回执件必须过 `acceptance-check.ts` 的判据，**不认"我说完成了"**；
 *   ② 远端 `done` **不等于**本地 `completed`（沿用 `node-remote-driver` 的 CAS 收口）；
 *   ③ 每次状态迁移写事件溯源，可与本地任务同图查看。
 * 方案原文（§4.2.3）：「三类失败，三种出路」表 + 「账本要求：裁决记录必须含
 *   '谁验的 / 依据哪条判据 / 证据链接'，避免'嘴上通过'」。
 *
 * ⚠ 本模块**只产判据、账本结构与事件溯源条目**：
 *   · 不读 db、不写库、不跑子进程（acceptance 结果由调用方算好传入）；
 *   · 不取系统时间（`at` 一律入参给）——纯函数才能被受控回归直跑（同 `dispatch-preview` 纪律）；
 *   · 落库由调用方做（桌面端走 `context_json.dispatch_decision`，不新建表）。
 *
 * ⚠ **不新造辩论引擎**：取证（2026-12-02）全仓无 debate 模块 ⇒ `debate` 只是一条**出路码**，
 *   `hasDebate` 由调用方（人工/未来的裁决面）提供；没人在场时确定性落到 `degrade_local`。
 */

// ==================== 1 七态状态机 ====================

/**
 * 七态主链——**逐字**取自方案 §4.2.2 的箭头串（顺序即合法前进方向）。
 * 长度必须为 7（rr F2 钉死）；旁支单列 `DISPATCH_SIDE_STATES`，不混进主链。
 */
export const DISPATCH_STATES = [
  'draft',
  'previewed',
  'assigned',
  'running',
  'submitted',
  'verified',
  'accepted',
] as const;

export type DispatchState = (typeof DISPATCH_STATES)[number];

/** 旁支四态（方案 §4.2.2 箭头串下沿）：`rejected / reassigned / degraded / failed`。 */
export const DISPATCH_SIDE_STATES = ['rejected', 'reassigned', 'degraded', 'failed'] as const;

export type DispatchSideState = (typeof DISPATCH_SIDE_STATES)[number];

/** 状态机值域（主链 + 旁支）。 */
export type DispatchStateAny = DispatchState | DispatchSideState;

/** 全量状态（主链在前、旁支在后；只用于遍历/校验，不参与"合法前进"判定）。 */
export const DISPATCH_ALL_STATES: readonly DispatchStateAny[] = [...DISPATCH_STATES, ...DISPATCH_SIDE_STATES];

/** 状态的人话名（界面/日志/回执共用一处）。 */
export const DISPATCH_STATE_LABEL: Record<DispatchStateAny, string> = {
  draft: '草稿',
  previewed: '已预演',
  assigned: '已派定',
  running: '执行中',
  submitted: '已回执',
  verified: '已核验',
  accepted: '已验收',
  rejected: '被拒收',
  reassigned: '已改派',
  degraded: '已降级本机',
  failed: '已失败',
};

/**
 * **合法迁移表**（方案 §4.2.2 的唯一权威）。
 *
 * 读法：`STATE_TRANSITIONS[from]` 列出从 `from` 一步可达的目标态；不在此表里的迁移一律非法
 * （`canTransition` 返回 `false`，`nextState` 返回 `E_ILLEGAL_TRANSITION`）——**不静默放行**。
 *
 * 几处刻意的取舍（都有方案原文依据或取证依据）：
 *   · `accepted` / `failed` 是**终态**（方案箭头串到此为止）：`accepted → running` 非法
 *     （否则"已验收"的活会被悄悄重跑）；
 *   · `draft → accepted` 非法：不能跳过"预演/派定/执行/核验"直达验收（方案箭头串无此边）；
 *   · `rejected → reassigned / degraded / failed`：方案箭头串 `rejected ──→ reassigned / degraded(local) / failed`；
 *   · `running → degraded`：权限/环境或验收反复不过时**本机接手**（方案 §4.2.3「降级本机执行」）；
 *   · `degraded → running`：降级后由本机真正开跑（同一状态机，不另造"本机态"）；
 *   · `reassigned → assigned`：改派后回到"已派定"（新目标节点），不另造状态。
 */
export const STATE_TRANSITIONS: Readonly<Record<DispatchStateAny, readonly DispatchStateAny[]>> = {
  draft: ['previewed'],
  previewed: ['assigned', 'rejected'],
  assigned: ['running', 'rejected', 'failed'],
  running: ['submitted', 'rejected', 'degraded', 'failed'],
  submitted: ['verified', 'rejected'],
  verified: ['accepted', 'rejected'],
  accepted: [],
  rejected: ['reassigned', 'degraded', 'failed'],
  reassigned: ['assigned'],
  degraded: ['running'],
  failed: [],
};

/** 该值是否是已知状态（未知值一律不认，防脏数据绕过迁移表）。 */
export function isDispatchState(v: unknown): v is DispatchStateAny {
  return typeof v === 'string' && (DISPATCH_ALL_STATES as readonly string[]).includes(v);
}

/** `from → to` 是否在合法迁移表里（未知态 ⇒ `false`，不抛）。 */
export function canTransition(from: DispatchStateAny, to: DispatchStateAny): boolean {
  if (!isDispatchState(from) || !isDispatchState(to)) return false;
  return (STATE_TRANSITIONS[from] ?? []).includes(to);
}

/**
 * 事件 → 目标态的映射（`nextState` 的判据源）。
 *
 * 一个事件在一个源态上**至多一个**目标态——多目标会让"这次到底走到哪"取决于实现细节，
 * 而状态机的价值恰恰是**没有歧义**。
 */
export const STATE_EVENT_TARGETS: Readonly<Record<DispatchStateAny, Readonly<Record<string, DispatchStateAny>>>> = {
  draft: { preview: 'previewed' },
  previewed: { assign: 'assigned', reject: 'rejected' },
  assigned: { start: 'running', reject: 'rejected', fail: 'failed' },
  running: { submit: 'submitted', reject: 'rejected', degrade: 'degraded', fail: 'failed' },
  submitted: { verify_pass: 'verified', verify_fail: 'rejected' },
  verified: { accept: 'accepted', verify_fail: 'rejected' },
  accepted: {},
  rejected: { reassign: 'reassigned', degrade: 'degraded', fail: 'failed' },
  reassigned: { assign: 'assigned' },
  degraded: { start: 'running' },
  failed: {},
};

/** `nextState` 的结局：要么给目标态，要么给**明确的非法码**（不返回 undefined 让调用方猜）。 */
export type NextStateResult =
  | { ok: true; from: DispatchStateAny; event: string; to: DispatchStateAny }
  | { ok: false; code: 'E_ILLEGAL_TRANSITION'; from: DispatchStateAny; event: string; reason: string };

/**
 * 源态 + 事件 → 目标态（方案 §4.2.2 状态机）。
 *
 * **非法迁移必须显式失败**：`{ok:false, code:'E_ILLEGAL_TRANSITION', reason}`——
 * 静默返回源态会让"这次迁移没发生"与"迁移到同一态"长得一样，账上就再也分不出真假。
 */
export function nextState(from: DispatchStateAny, event: string): NextStateResult {
  const ev = String(event ?? '').trim();
  if (!isDispatchState(from)) {
    return { ok: false, code: 'E_ILLEGAL_TRANSITION', from, event: ev, reason: `源态「${String(from)}」不在七态+旁支值域内` };
  }
  const to = STATE_EVENT_TARGETS[from][ev];
  if (!to) {
    const known = Object.keys(STATE_EVENT_TARGETS[from]);
    return {
      ok: false,
      code: 'E_ILLEGAL_TRANSITION',
      from,
      event: ev,
      reason: known.length > 0
        ? `「${DISPATCH_STATE_LABEL[from]}」不接受事件「${ev}」（只认：${known.join(' / ')}）`
        : `「${DISPATCH_STATE_LABEL[from]}」已是终态，不接受任何事件`,
    };
  }
  return { ok: true, from, event: ev, to };
}

// ==================== 2 事件溯源条目（硬规则三） ====================

/**
 * 一次状态迁移的**事件溯源条目**（方案 §4.2.2 硬规则三：「每次状态迁移写事件溯源，
 * 可与本地任务同图查看」）。
 *
 * 六字段缺一不可：`from / to / event / at / actor / evidence`（外加聚合键 `task_id`，
 * 与本地 `wa_event_log` 的 `aggregate_id` 同口径 ⇒ 同一张图里能与本地任务并看）。
 * `evidence` 允许为空串（如实记"没附证据"），但**键必须在**——"没写这个键"与"写了空"
 * 是两回事，读点要能分辨。
 */
export interface DispatchTransitionEntry {
  task_id: string;
  from: DispatchStateAny;
  to: DispatchStateAny;
  event: string;
  /** ISO8601；**由调用方给**（本模块不取系统时间）。 */
  at: string;
  /** 谁推动的这次迁移：`local-scheduler` / `node:<id>` / `user:<id>` / `acceptance-check`。 */
  actor: string;
  /** 证据引用：`run:<id>` / `node-request:<id>` / 文件路径；没有就空串（不编）。 */
  evidence: string;
}

/** 构造条目（**只产结构、不校验合法性**；要校验请用 `recordTransition`）。 */
export function buildTransitionEntry(input: {
  taskId: string;
  from: DispatchStateAny;
  to: DispatchStateAny;
  event: string;
  at: string;
  actor: string;
  evidence?: string | null;
}): DispatchTransitionEntry {
  return {
    task_id: String(input.taskId ?? ''),
    from: input.from,
    to: input.to,
    event: String(input.event ?? '').trim(),
    at: String(input.at ?? ''),
    actor: String(input.actor ?? '').trim() || 'unknown',
    evidence: String(input.evidence ?? '').trim(),
  };
}

/**
 * 记一次迁移：**先验合法性再产条目**（非法迁移 ⇒ `{ok:false, code:'E_ILLEGAL_TRANSITION'}`，
 * **不产条目**——把非法迁移也记进溯源，等于给错误发身份证）。
 */
export function recordTransition(input: {
  taskId: string;
  from: DispatchStateAny;
  to: DispatchStateAny;
  event: string;
  at: string;
  actor: string;
  evidence?: string | null;
}): { ok: true; entry: DispatchTransitionEntry } | { ok: false; code: 'E_ILLEGAL_TRANSITION'; reason: string } {
  if (!canTransition(input.from, input.to)) {
    return {
      ok: false,
      code: 'E_ILLEGAL_TRANSITION',
      reason: `「${DISPATCH_STATE_LABEL[input.from] ?? String(input.from)}」→「${DISPATCH_STATE_LABEL[input.to] ?? String(input.to)}」不在合法迁移表内`,
    };
  }
  return { ok: true, entry: buildTransitionEntry(input) };
}

// ==================== 3 三条硬规则的判据 ====================

/** 回执件（远端自报 + 本机回执自洽核对结论的窄面）。 */
export interface ReceiptLike {
  /** 远端自报状态：`done` / `error` / `cancelled` / `pending`… */
  status?: string;
  /**
   * 回执自洽核对结论（沿用 `node-receipt.ts` 的 `ReceiptVerdict`：`passed` / `partial` / `failed`）。
   * `failed` = 任务号对不上 / 终态非法 ⇒ **不记完成**；`partial` = 自洽但缺项 ⇒ 记完成并标档。
   */
  verdict?: string;
  /** 缺了哪几项（仅供展示，不参与本模块判定）。 */
  missing?: readonly string[];
  /** 远端回传的本地任务号（应等于本地任务 id）。 */
  task_id?: string;
}

/**
 * 已算好的验收结论（`acceptance-check.ts` 语义的窄面；**本模块不跑子进程**）。
 * `ok` ⇔ 验收判据全过（`decideAcceptanceOutcome` 的 `{ran:true, passed:true}`，
 * 或远端收口处的等价结论 `receipt.verdict !== 'failed'`）。
 */
export interface AcceptanceResultLike {
  ok: boolean;
  /** 依据哪条判据（人可读；裁决账 `basis` 直接取它）。 */
  basis?: string;
  /** 证据引用（`run:<id>` / `node-request:<id>`）。 */
  evidence_ref?: string;
}

/** 回执核验结局（`state` 是"这步能到的最远状态"）。 */
export interface ReceiptVerification {
  ok: boolean;
  /** `verified` = 回执与验收都过；`submitted` = 卡在"已回执"（不能算核过）。 */
  state: 'verified' | 'submitted';
  code?: 'E_RECEIPT_REJECTED';
  reason: string;
  /** zx_20261204_2 S3：回执自洽但成果物缺件（仍 `ok`，不触发改派/失败）。 */
  partial?: boolean;
}

/**
 * 硬规则一（方案 §4.2.2）：「回执件必须过 `acceptance-check.ts` 的判据，**不认"我说完成了"**」。
 *
 * 四道闸，任一不过即 `E_RECEIPT_REJECTED`（停在 `submitted`，绝不进 `verified`）：
 *   ① 有没有回执件（没回执 = 只有一句自述）；
 *   ② 回执自报状态是不是 `done`（远端说失败/在市就谈不上完成）；
 *   ③ 回执自洽核对是不是 `failed`（任务号不对/终态非法）；
 *   ④ 验收结论是不是 `ok`（`acceptance-check` 非 0 / 无结论 ⇒ 不通过）。
 */
export function verifyReceipt(
  receipt: ReceiptLike | null | undefined,
  acceptanceResult: AcceptanceResultLike | null | undefined,
): ReceiptVerification {
  if (!receipt) {
    return { ok: false, state: 'submitted', code: 'E_RECEIPT_REJECTED', reason: '无回执件（不认自述完成）' };
  }
  const status = String(receipt.status ?? '').trim();
  if (status !== 'done') {
    return { ok: false, state: 'submitted', code: 'E_RECEIPT_REJECTED', reason: `远端未回报 done（当前：${status || '未报'}）` };
  }
  const verdict = String(receipt.verdict ?? '').trim();
  if (verdict === 'failed') {
    const miss = (receipt.missing ?? []).filter((x) => String(x ?? '').trim());
    return {
      ok: false,
      state: 'submitted',
      code: 'E_RECEIPT_REJECTED',
      reason: `回执自洽核对未通过${miss.length > 0 ? `（缺 ${miss.join('、')}）` : ''}`,
    };
  }
  if (!acceptanceResult || acceptanceResult.ok !== true) {
    return { ok: false, state: 'submitted', code: 'E_RECEIPT_REJECTED', reason: '验收判据未通过（acceptance-check 非 0 或无结论）' };
  }
  const partial = (receipt.missing ?? []).some((m) => String(m ?? '').trim() === 'artifacts');
  return {
    ok: true,
    state: 'verified',
    ...(partial ? { partial: true } : {}),
    reason: partial
      ? '回执自洽，但成果物缺件（已标档）'
      : verdict === 'partial'
        ? '回执自洽（缺项已标档）且验收通过'
        : '回执自洽且验收通过',
  };
}

/** CAS（比较并置位）结局窄面：`ok` ⇔ `UPDATE ... WHERE id=? AND status='pending'` 真的改了行。 */
export interface CasResultLike {
  ok: boolean;
  reason?: string;
}

/** 远端 done → 本地状态的判定结局。 */
export interface RemoteDoneMapping {
  ok: boolean;
  /** 本地能到的最远状态：CAS 未命中就只能停在 `submitted`。 */
  localState: 'submitted' | 'completed';
  code?: 'E_REMOTE_DONE_NOT_COMPLETED';
  reason: string;
}

/**
 * 硬规则二（方案 §4.2.2）：「远端 `done` **不等于**本地 `completed`（沿用 `node-remote-driver` 的 CAS 收口）」。
 *
 * 判据只有一条：**CAS 真的改到了行**（`changes > 0`）才算本地完成；`casResult.ok !== true`
 * ⇒ 停在 `submitted` 并**记原因**（已被别的路处理 / 状态已不是 pending / 写失败）。
 * 取证：`node-remote-driver.ts` 的 `UPDATE wa_tasks SET status='completed' WHERE id=? AND status='pending'`。
 */
export function remoteDoneToLocal(remoteStatus: string, casResult: CasResultLike | null | undefined): RemoteDoneMapping {
  const status = String(remoteStatus ?? '').trim();
  if (status !== 'done') {
    return {
      ok: false,
      localState: 'submitted',
      code: 'E_REMOTE_DONE_NOT_COMPLETED',
      reason: `远端未回报 done（当前：${status || '未报'}），本地不改状态`,
    };
  }
  if (!casResult || casResult.ok !== true) {
    return {
      ok: false,
      localState: 'submitted',
      code: 'E_REMOTE_DONE_NOT_COMPLETED',
      reason: `CAS 未命中（本地任务未由本路置位）${casResult?.reason ? `：${casResult.reason}` : ''}`,
    };
  }
  return { ok: true, localState: 'completed', reason: 'CAS 命中（pending → completed）' };
}

// ==================== 4 裁决账（方案 §4.2.3 账本要求） ====================

/** 裁决种类（与状态的对应：`accepted`/`rejected`/`degraded`/`reassigned`/`failed`）。 */
export type VerdictKind = 'accepted' | 'rejected' | 'degraded' | 'reassigned' | 'failed';

/**
 * 裁决账记录（方案 §4.2.3「账本要求：裁决记录必须含**谁验的 / 依据哪条判据 / 证据链接**，
 * 避免'嘴上通过'」）。
 *
 * 三件是**硬约束**：`verified_by`（谁验的）/ `basis`（依据哪条判据）/ `evidence_ref`（证据链接）
 * ——任一为空即不得判 `accepted`（见 `judgeAcceptedVerdict`）。
 */
export interface VerdictRecord {
  task_id: string;
  verdict: VerdictKind;
  /** 谁验的（`acceptance-check` / `node-receipt` / `user:<id>` / 协调器）。 */
  verified_by: string;
  /** 依据哪条判据（人可读，最好含判据原文片段）。 */
  basis: string;
  /** 证据链接（`run:<id>` / `node-request:<id>` / 文件路径）。 */
  evidence_ref: string;
  /** ISO8601；由调用方给（本模块不取系统时间）。 */
  at: string;
  /**
   * zx_20261204_2 S3：成果物到齐程度。`partial` = 活已接受但件未全到。
   * 不扩 `VerdictKind`（`settleRemoteDone` 只认 `accepted`；新增枚举会把合法收口判成无依据）。
   */
  artifact_status?: 'complete' | 'partial';
}

/** 裁决账三件中缺了哪几件（`E_NO_VERDICT_BASIS` 的明细）。 */
export type VerdictBasisField = 'verified_by' | 'basis' | 'evidence_ref';

/** 裁决账审查结局。 */
export interface VerdictJudgement {
  ok: boolean;
  code?: 'E_NO_VERDICT_BASIS';
  /** 缺的字段（逐项列出，不合并成"依据不全"）。 */
  missing: VerdictBasisField[];
  reason: string;
}

/**
 * 三件的空值判据（**一处真源**）：去空白后为空即视为缺席。
 * 只认字符串形态——把 `null` / 数字 / 对象塞进来的调用方，本模块一律按"没写"处理（不猜语义）。
 */
function basisFieldText(v: unknown): string {
  return typeof v === 'string' ? v.trim() : '';
}

/**
 * 能不能据此判 `accepted`（方案 §4.2.3「避免嘴上通过」）。
 *
 * 规则：
 *   · `verdict` 不是 `accepted` ⇒ 本函数不适合它（返回 `ok:false` 并说明，不是"通过"）；
 *   · `verified_by` / `basis` / `evidence_ref` 任一为空 ⇒ `{ok:false, code:'E_NO_VERDICT_BASIS', missing:[...]}`。
 */
export function judgeAcceptedVerdict(record: VerdictRecord | null | undefined): VerdictJudgement {
  if (!record) {
    return { ok: false, code: 'E_NO_VERDICT_BASIS', missing: ['verified_by', 'basis', 'evidence_ref'], reason: '无裁决记录（没有账就没有验收）' };
  }
  if (record.verdict !== 'accepted') {
    return {
      ok: false,
      missing: [],
      reason: `裁决为「${String(record.verdict)}」，不是 accepted（本判据只审 accepted 的账）`,
    };
  }
  const missing: VerdictBasisField[] = [];
  if (!basisFieldText(record.verified_by)) missing.push('verified_by');
  if (!basisFieldText(record.basis)) missing.push('basis');
  if (!basisFieldText(record.evidence_ref)) missing.push('evidence_ref');
  if (missing.length > 0) {
    const label: Record<VerdictBasisField, string> = { verified_by: '谁验的', basis: '依据哪条判据', evidence_ref: '证据链接' };
    return {
      ok: false,
      code: 'E_NO_VERDICT_BASIS',
      missing,
      reason: `裁决账缺 ${missing.map((m) => label[m]).join('、')}（三者缺一不得判 accepted）`,
    };
  }
  return { ok: true, missing: [], reason: '裁决账三件齐备' };
}

// ==================== 5 组合收口：远端 done 的完整判定 ====================

/** 远端 done 的**完整收口结局**（四道闸依次过，终点由最靠后的一道决定）。 */
export interface RemoteDoneSettlement {
  ok: boolean;
  /** 本地能到的最远状态；`accepted` 需要"回执过 + CAS 命中 + 裁决账三件齐"。 */
  localState: 'submitted' | 'verified' | 'accepted';
  code?: 'E_RECEIPT_REJECTED' | 'E_REMOTE_DONE_NOT_COMPLETED' | 'E_NO_VERDICT_BASIS';
  reason: string;
}

/**
 * **远端 `done` 收口的唯一判据**（硬规则一 + 二 + 裁决账一起过一遍）。
 *
 * 次序是刻意的（先证"这份回执算不算数"、再证"本地真的置上位了"、最后证"账说得清"）：
 *   ① `verifyReceipt` 不过 ⇒ 停 `submitted` + `E_RECEIPT_REJECTED`（**假完成在这里被挡下**）；
 *   ② `remoteDoneToLocal` 不过 ⇒ 停 `submitted` + `E_REMOTE_DONE_NOT_COMPLETED`；
 *   ③ 裁决账三件不齐 ⇒ 只能到 `verified` + `E_NO_VERDICT_BASIS`（**能核过，但不敢说验收**）；
 *   ④ 全过 ⇒ `accepted`。
 */
export function settleRemoteDone(input: {
  remoteStatus: string;
  receipt?: ReceiptLike | null;
  acceptanceResult?: AcceptanceResultLike | null;
  casResult?: CasResultLike | null;
  verdict?: VerdictRecord | null;
}): RemoteDoneSettlement {
  const receiptGate = verifyReceipt(input.receipt ?? null, input.acceptanceResult ?? null);
  if (!receiptGate.ok) {
    return { ok: false, localState: 'submitted', code: 'E_RECEIPT_REJECTED', reason: receiptGate.reason };
  }
  const casGate = remoteDoneToLocal(input.remoteStatus, input.casResult ?? null);
  if (!casGate.ok) {
    return { ok: false, localState: 'submitted', code: 'E_REMOTE_DONE_NOT_COMPLETED', reason: casGate.reason };
  }
  const verdictGate = judgeAcceptedVerdict(input.verdict ?? null);
  if (!verdictGate.ok) {
    return { ok: false, localState: 'verified', code: 'E_NO_VERDICT_BASIS', reason: verdictGate.reason };
  }
  return { ok: true, localState: 'accepted', reason: '回执自洽、CAS 命中、裁决账三件齐备' };
}

// ==================== 6 三类失败 → 三种出路（方案 §4.2.3） ====================

/**
 * 三类失败（方案 §4.2.3 表格三行）。
 *   · `acceptance_failed`——不合格（验收不过，`acceptance-check` 退出非 0）；
 *   · `timeout_or_lost`——超时/失联（超过归属上限或心跳断）；
 *   · `insufficient_permission_or_env`——权限/环境不足（预演已否决但被强派）。
 */
export type FailureKind = 'acceptance_failed' | 'timeout_or_lost' | 'insufficient_permission_or_env';

/**
 * 五种出路（方案 §4.2.3 表右列出现的全部动作）。
 * ⚠ 本仓**无 `lease_expires_at` 列**（取证：`grep -rl "租约" core` 仅命中预演的展示公式），
 *   跨节点"租约"的实际形态＝`context_json` 三键的 `assigned_at` + 超时上限 ⇒
 *   `recycle_lease` 对应既有的「撤归属（`clearRemoteAssigned`）+ 置 `timeout` 尝试账」，
 *   **不新造租约列**（方案 S4「不做：沿用租约」）。
 */
export type FailureRoute = 'reassign' | 'debate' | 'degrade_local' | 'recycle_lease' | 'reject_dispatch';

/** 出路的人话（**一处真源**：`routeFailure().text` 与 `degradeReasonText()` 同取此表）。 */
export const FAILURE_ROUTE_TEXT: Record<FailureRoute, string> = {
  reassign: '改派给另一台节点重跑（附上这次失败的具体证据）',
  debate: '进入辩论裁决（正/反/合），由人拍板走还是退',
  degrade_local: '降级到本机执行（不再等远端，结果仍走本地验收）',
  recycle_lease: '先回收外派归属（撤回租约），把活退回本机调度',
  reject_dispatch: '直接拒派并回执原因（不进入执行态）',
};

/** 失败类的人话（用户可读；`degradeReasonText` 的头部）。 */
export const FAILURE_KIND_TEXT: Record<FailureKind, string> = {
  acceptance_failed: '验收不合格',
  timeout_or_lost: '超时/失联',
  insufficient_permission_or_env: '权限/环境不足',
};

/** 一次失败的路由结论（`route` 是"此刻该做的第一件事"，`chain` 是完整出路）。 */
export interface FailureRouting {
  kind: FailureKind;
  /** 此刻该做的第一件事（链上当前步）。 */
  route: FailureRoute;
  /** 完整出路链（确定性；`route` 是其中一步）。 */
  chain: FailureRoute[];
  /** 当前步在链上的位置（1 基）。 */
  step: number;
  /** 依据（说明为什么这一条，不写空话）。 */
  reason: string;
  /** 用户可读的一句话（"为什么改派/为什么降级"）。 */
  text: string;
}

/**
 * 三类失败 → 三种出路（方案 §4.2.3 表格的**确定性实现**）。纯函数。
 *
 * | 失败类 | 判据 | 出路 |
 * | --- | --- | --- |
 * | 不合格 | `acceptance-check` 退出非 0 | 先重派一次（附证据）→ 再不过 ⇒ 辩论（有人）/ 降级本机 |
 * | 超时/失联 | 超归属上限或心跳断 | 回收租约 → 重派 → 降级本机 |
 * | 权限/环境不足 | 预演已否决但被强派 | 直接拒派并回执原因（不进入 running） |
 *
 * `attempts` 语义＝**同一件已失败的次数**（含本次）；缺省按 1（首次失败）。
 * `hasDebate` 缺省 `false`——**不假设有人在场**（没辩论面时确定性落到降级，不悬空等人）。
 */
export function routeFailure(input: {
  kind: FailureKind;
  attempts?: number;
  hasDebate?: boolean;
}): FailureRouting {
  const attempts = Math.max(1, Math.floor(Number(input.attempts ?? 1) || 1));
  const hasDebate = input.hasDebate === true;

  if (input.kind === 'insufficient_permission_or_env') {
    // 方案 §4.2.3：「直接拒派并回执原因（**不进入 running**）」——链上只有一步，没有任何"再试"。
    return {
      kind: input.kind,
      route: 'reject_dispatch',
      chain: ['reject_dispatch'],
      step: 1,
      reason: '预演已否决但被强派：权限/环境不满足，不能进入执行态',
      text: degradeReasonText('reject_dispatch'),
    };
  }

  if (input.kind === 'timeout_or_lost') {
    // 方案 §4.2.3：「回收租约 → 重派 → 降级本机；用户可见"为什么降级"」。
    return {
      kind: input.kind,
      route: 'recycle_lease',
      chain: ['recycle_lease', 'reassign', 'degrade_local'],
      step: 1,
      reason: '超过归属上限或心跳已断：先撤归属退回本机调度，再改派，仍不成则降级本机',
      text: degradeReasonText(input.kind),
    };
  }

  // acceptance_failed：第 1 次先重派（附失败证据）；第 2 次起有人在场走辩论，否则降级本机。
  if (attempts <= 1) {
    return {
      kind: 'acceptance_failed',
      route: 'reassign',
      chain: hasDebate ? ['reassign', 'debate', 'degrade_local'] : ['reassign', 'degrade_local'],
      step: 1,
      reason: `验收不合格（第 ${attempts} 次）：先改派一次并附失败证据`,
      text: degradeReasonText('reassign'),
    };
  }
  if (hasDebate) {
    return {
      kind: 'acceptance_failed',
      route: 'debate',
      chain: ['debate', 'degrade_local'],
      step: 1,
      reason: `验收不合格（第 ${attempts} 次）：改派过仍不过，进入辩论裁决`,
      text: degradeReasonText('debate'),
    };
  }
  return {
    kind: 'acceptance_failed',
    route: 'degrade_local',
    chain: ['degrade_local'],
    step: 1,
    reason: `验收不合格（第 ${attempts} 次）：改派过仍不过且无辩论可用，降级本机执行`,
    text: degradeReasonText('degrade_local'),
  };
}

/**
 * **降级/重派的用户可读文案**（方案 §4.2.3「用户可见'为什么降级'」）。
 *
 * 入参既可是失败类（说整条 rationale），也可是单条出路（说这一步做什么）——
 * **两者同取 `FAILURE_ROUTE_TEXT` / `FAILURE_KIND_TEXT` 两张表**，不在这里再写第三份措辞。
 */
export function degradeReasonText(kind: FailureKind | FailureRoute): string {
  const asKind = FAILURE_KIND_TEXT[kind as FailureKind];
  const asRoute = FAILURE_ROUTE_TEXT[kind as FailureRoute];
  if (asKind && asRoute) return `${asKind}：${asRoute}`;
  if (asKind) {
    // 失败类整体说明：把该类的完整出路讲清楚（表格右列的白话版）。
    if (kind === 'acceptance_failed') return '验收不合格：先改派一次（附失败证据），仍不过则辩论或降级本机';
    if (kind === 'timeout_or_lost') return '超时/失联：回收租约 → 重派一次 → 仍不回则降级本机执行（不再空等）';
    return '权限/环境不足：直接拒派并说明原因，不进入执行（避免派出去必然失败）';
  }
  if (asRoute) return asRoute;
  return String(kind);
}
