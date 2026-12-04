/**
 * zx_20261030_1 M4（维特根斯坦·意义即用法 / 老子·知止）: 远端回传的**回执自洽核对**——三选一。
 *
 * 病根：「远端说完成」与本机「验收完成」此前是同一句话（`node-remote-driver.ts` 那句"远端自报完成，
 *   本机未复核"）。边界本身没错，但**一点都没核**与**核了回执**是两件事，面板不该把两者都说成"完成"。
 *
 * 核什么（只读两边已有台账，不重跑、不搬文件）：
 *   - `taskId` 一致：对端回的不是别的活；
 *   - 终态合法：done 路只认 `completed`（`failed`/缺省都是"回执自相矛盾"）；
 *   - 产出清单非空：对端回传里**自报**的产出条数（M4 起执行方随结果附带，仅元数据，不传文件）；
 *   - 事件在本机台账有痕：本机这单确有事件（不是凭空冒出一个结论）。
 *
 * ⚠ 纯函数、零 IO ⇒ 受控回归可直引跑真实现（同 `node-identity.ts` 范式）。
 * ⚠ 「核对通过」也只到**回执自洽**：本机没有独立重跑其产出——措辞不得越过这条线。
 */

export type ReceiptVerdict = 'verified' | 'self-reported' | 'failed';

/** 回执核对结果（落 `result_json.receipt`；界面按 `verdict` 取三档措辞）。 */
export interface RemoteReceipt {
  verdict: ReceiptVerdict;
  /** 缺了哪几项（`taskId` / `terminal` / `outputs` / `summary` / `event`）；`failed` 时亦列明。 */
  missing: string[];
  /** 对端自报的产出条数；无清单 ⇒ `null`（不把"没报"伪造成 0 项）。只读分析记 1（结论即产出）。 */
  outputCount: number | null;
  /** 只读分析的结论字数；非只读 ⇒ `null`。 */
  summaryChars: number | null;
  /** 本次是否为跨机只读分析回执。 */
  readonly: boolean;
  checkedAt: string;
  /** zx_20261204_2 S3：成果物随单落地结果（缺省 = 旧对端没有该键，按原口径）。 */
  artifactReport?: RemoteArtifactReport;
}

/** 随单成果物的落地账（声明/落地/未传/失败四数）。 */
export interface RemoteArtifactReport {
  declared: number;
  landed: number;
  omitted: number;
  failed: number;
}

/** done 路唯一合法终态（error 路不走本核对：它本就按失败收口）。 */
const LEGAL_DONE_TERMINAL = 'completed';

/**
 * 核对一份远端回传。判据次序＝从"这单是不是这单"到"有没有痕"，先证身份再验内容。
 */
export function verifyRemoteReceipt(input: {
  localTaskId: string;
  result: Record<string, unknown> | null;
  /** 本机事件台账里该任务是否有痕（调用方查 `wa_event_log`，查不到⇒false）。 */
  hasLocalEvent: boolean;
  checkedAt: string;
}): RemoteReceipt {
  const r = input.result ?? {};
  const remoteTaskId = typeof r.taskId === 'string' ? r.taskId : '';
  const terminal = typeof r.taskStatus === 'string' ? r.taskStatus : '';
  const outputs = Array.isArray(r.outputs) ? r.outputs : null;
  const outputCount = outputs ? outputs.length : null;
  const readonly = r.readonly === true;
  const summary = readonly && typeof r.summary === 'string' ? r.summary.trim() : '';

  const missing: string[] = [];
  if (!remoteTaskId || remoteTaskId !== input.localTaskId) missing.push('taskId');
  if (terminal !== LEGAL_DONE_TERMINAL) missing.push('terminal');
  // 身份/终态不自洽 ⇒ 不进入"缺项"档：这不是"回执不全"，是"回执说的不是这单/不是完成"。
  if (missing.length > 0) {
    return { verdict: 'failed', missing, outputCount, summaryChars: summary.length || null, readonly, checkedAt: input.checkedAt };
  }

  // zx_20261120_1 M5：只读分析的"产出"就是结论——不必有文件清单；结论至少 20 字才认。
  //   普通任务的旧尺**一行不改**（仍要求 outputs 非空）。
  if (readonly) {
    if (summary.length < 20) missing.push('summary');
    if (!input.hasLocalEvent) missing.push('event');
    return {
      verdict: missing.length === 0 ? 'verified' : 'self-reported',
      missing,
      outputCount: summary.length >= 20 ? 1 : null,
      summaryChars: summary.length || null,
      readonly: true,
      checkedAt: input.checkedAt,
    };
  }

  if (!outputs || outputs.length === 0) missing.push('outputs');
  if (!input.hasLocalEvent) missing.push('event');
  return {
    verdict: missing.length === 0 ? 'verified' : 'self-reported',
    missing,
    outputCount,
    summaryChars: null,
    readonly: false,
    checkedAt: input.checkedAt,
  };
}

/**
 * zx_20261204_2 S3：把“成果物落地结果”追加到**已过身份核对**的回执上。
 *
 * 只改三样：`verdict`（verified → self-reported）、`missing`（补 `artifacts`）、`artifactReport`。
 * **不重跑身份核对**（driving 端先核身份、CAS、落件，再调本函数；再核一次会读两次事件/时序漂移）。
 * `failed` 保持 failed（身份就不符，不必再叠一层缺件）；全到则原样返回。
 */
export function applyArtifactReport(receipt: RemoteReceipt, report: RemoteArtifactReport): RemoteReceipt {
  const short = report.failed > 0 || report.landed < report.declared || report.omitted > 0;
  if (!short) return { ...receipt, artifactReport: report };
  if (receipt.verdict === 'failed') return { ...receipt, artifactReport: report };
  const missing = receipt.missing.includes('artifacts') ? receipt.missing : [...receipt.missing, 'artifacts'];
  return { ...receipt, verdict: 'self-reported', missing, artifactReport: report };
}

/** 缺项 → 人话（`missing` 里的键是机器可读的，面板/会话不吃英文键）。 */
const RECEIPT_MISSING_LABEL: Record<string, string> = {
  taskId: '任务号不符',
  terminal: '终态非法',
  outputs: '无产出清单',
  summary: '无分析结论',
  event: '本机台账无痕',
  artifacts: '成果物未全到',
};

/** 回执核对结论 → 一句人话（会话留痕与面板同一套词，不各说各的）。 */
export function receiptNote(r: RemoteReceipt): string {
  const missing = r.missing.map((m) => RECEIPT_MISSING_LABEL[m] ?? m).join('、');
  if (r.verdict === 'verified') {
    return r.readonly
      ? `只读分析回执（结论 ${r.summaryChars ?? 0} 字）`
      : `回执核对通过（${r.outputCount ?? 0} 项产物）`;
  }
  if (r.verdict === 'self-reported') return `对方自报完成，回执不全（缺：${missing}）`;
  return `回执核对失败（${missing}），不记完成`;
}
