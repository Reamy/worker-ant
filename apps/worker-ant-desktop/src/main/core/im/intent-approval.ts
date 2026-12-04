/**
 * zx_20261129_4 甲「意」：高风险设备计划的 **IM 二次确认**——命令解析与文案的**唯一一份**（纯函数）。
 *
 * 与设备授权台（`approval-inbox.ts`）同一位阶但**真源不同**：那本读 `wa_devices` / 配对行，
 * 本本读 `wa_intent_plans` 的 `awaiting_approval` 行。命令动词刻意区分（「同意执行」vs「同意接入」），
 * 码也是独立命名空间（6 位审批码，不是设备短码），两路不会互相认领。
 *
 * ⚠ 认不出的句子返回 `null`（不冒充命令）；群聊不办（同设备授权台的一把尺）。
 */
import { parsePlanJson, type IntentPlanRow } from '../intent-plans.js';
import { describeIntentRisk, type IntentRisk } from '../intent-risk.js';

export type IntentApprovalCommand =
  | { kind: 'allow_intent'; code: string }
  | { kind: 'deny_intent'; code: string }
  | { kind: 'list_intents' };

const ALLOW_INTENT = /^同意执行(?:[:：\s]+)(\S+)$/;
const DENY_INTENT = /^拒绝执行(?:[:：\s]+)(\S+)$/;
const LIST_INTENTS = /^(待确认计划|待确认的设备计划|设备计划待办)$/;

function normalizeInput(text: string): string {
  return String(text ?? '').replace(/　/g, ' ').trim().replace(/^[@＠]\S+[ \t]*/, '').trim();
}

function stripTrailingPunctuation(code: string): string {
  return code.replace(/[，,。.！!？?；;：:]+$/g, '').trim();
}

/** 解析 IM 文本为意图审批命令；不是命令 ⇒ `null`（交回原管线）。 */
export function parseIntentApprovalCommand(text: string): IntentApprovalCommand | null {
  const s = normalizeInput(text);
  if (!s) return null;
  const allow = s.match(ALLOW_INTENT);
  if (allow) {
    const code = stripTrailingPunctuation(allow[1]);
    return code ? { kind: 'allow_intent', code } : null;
  }
  const deny = s.match(DENY_INTENT);
  if (deny) {
    const code = stripTrailingPunctuation(deny[1]);
    return code ? { kind: 'deny_intent', code } : null;
  }
  if (LIST_INTENTS.test(s)) return { kind: 'list_intents' };
  return null;
}

/** 从计划行里取用户原句（`home.ask` 的 `params.text`；缺则回空串，不编）。 */
export function intentPlanText(plan: Pick<IntentPlanRow, 'params_json'>): string {
  try {
    const p = JSON.parse(plan.params_json || '{}') as { text?: unknown };
    return typeof p.text === 'string' ? p.text : '';
  } catch {
    return '';
  }
}

/** 计划风险（`risk_json` 坏/缺 ⇒ 空风险，不猜）。 */
function intentPlanRisk(plan: Pick<IntentPlanRow, 'risk_json'>): IntentRisk {
  try {
    const r = JSON.parse(plan.risk_json || '{}') as { level?: unknown; reasons?: unknown };
    const reasons = Array.isArray(r.reasons) ? (r.reasons as IntentRisk['reasons']) : [];
    return { level: reasons.length > 0 ? 'high' : 'low', reasons };
  } catch {
    return { level: 'low', reasons: [] };
  }
}

/** 计划步骤的人话摘要（`call_name action`；空则如实说"空计划"，不编）。 */
export function intentPlanStepsText(plan: Pick<IntentPlanRow, 'plan_json'>): string {
  const { steps } = parsePlanJson(plan as IntentPlanRow);
  if (steps.length === 0) return '（空计划）';
  return steps.map((s) => `${s.call_name} ${s.action}`).join('；');
}

/** 单条待确认计划一行（面板/IM 清单共用）。 */
export function formatIntentPlanLine(plan: IntentPlanRow): string {
  const text = intentPlanText(plan) || '（未附原句）';
  const risk = describeIntentRisk(intentPlanRisk(plan));
  return `码 ${plan.approval_code} · 「${text.slice(0, 40)}」 · 风险：${risk || '—'}`;
}

export function formatIntentApprovalList(plans: IntentPlanRow[], limit = 7): string {
  if (plans.length === 0) return '当前没有待确认的设备计划。';
  const lines = [`待确认的设备计划（${plans.length}）`];
  for (const p of plans.slice(0, limit)) lines.push(`· ${formatIntentPlanLine(p)}`);
  if (plans.length > limit) lines.push(`…还有 ${plans.length - limit} 条，回复「待确认计划」查看全部。`);
  lines.push('回复「同意执行 <码>」或「拒绝执行 <码>」。');
  return lines.join('\n');
}

/** 推送文案：一句原文、要做什么、为什么问、怎么答（含时限由调用方给秒）。 */
export function buildIntentApprovalNotice(plan: IntentPlanRow, risk: IntentRisk, ttlSec: number): string {
  const text = intentPlanText(plan) || '（未附原句）';
  const riskText = describeIntentRisk(risk) || '—';
  return [
    `【待确认的设备计划】码 ${plan.approval_code}`,
    `原话：${text}`,
    `计划：${intentPlanStepsText(plan)}`,
    `为什么问：${riskText}`,
    `回复「同意执行 ${plan.approval_code}」或「拒绝执行 ${plan.approval_code}」；${Math.max(1, Math.round(ttlSec / 60))} 分钟内有效。`,
  ].join('\n');
}
