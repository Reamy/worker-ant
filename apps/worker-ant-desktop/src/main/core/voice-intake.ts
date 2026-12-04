/**
 * zx_20261201_3 C1（语音 → 任务主线闭合）：把一句**口语句**分成“任务 / 问进度 / 叫停 / 不办”。
 *
 * 为什么要这一层：`zx_20261201_1` 的感知上行只把音频转成文本就结束（`sense-ingest.ts` 音频分支
 *   只 `return { text }`），耳机/手机说“帮我整理周报”之后没有下一步。本模块是**唯一的短意图门**：
 *   只判“能不能落到既有 `task.*` 工具面”，不新增第二套 NLU、不跑模型。
 *
 * 边界（承方案 §1 与 §5 原则 1）：
 *   · 端不推理：这里只有确定性正则，模型与工具仍在桌面一处；
 *   · 不编验收标准：`acceptance` 不从话里猜，调用方没给就是没有；
 *   · 不可逆必须确认：命中“发/删/付款”等动词 ⇒ `reversible=false`，上层必须走草稿 + 批准码。
 *
 * 零 electron / 零网络 / 零 DB ⇒ rr 可直跑真实现。
 */

import { TASK_INTENT_MAX_PROMPT } from './intent-protocol.js';

/** 短意图分类结果；`none` 表示“不办”，调用方只回文本。 */
export type VoiceRoute =
  | { kind: 'task'; intent: 'task.start'; prompt: string; acceptance?: string; reversible: boolean }
  | { kind: 'status'; taskIdHint?: string }
  | { kind: 'cancel'; taskIdHint?: string }
  | { kind: 'none'; reason: 'empty' | 'too_long' | 'unrecognized' };

/**
 * 不可逆动作词表——**宁可多确认一次，不可直接执行**。
 *
 * 只列“真的会把东西发出去/花掉钱/删掉东西”的短语；单字“发”不列（“发现/发挥”会误伤）。
 * `取消` 归 `cancel` 意图（在 `classifyVoiceUtterance` 里先判），不在此表。
 */
const IRREVERSIBLE_RE = /(发送|发出|发给|发到|发我|提交|发布|付款|转账|下单|购买|删除|删掉|删了|清空|清除|移除|撤销|寄出|注销|解绑|退订|销毁)/;

const STATUS_RE = /(进度|到哪了|怎么样了|好了吗|跑到哪|状态)/;
const CANCEL_RE = /(取消|停掉|别做了|中止|停止执行)/;

/**
 * “这句话像不像一件要办的事”——**动作信号**门。
 *
 * 没有这道门，「嗯」「今天天气不错」会被当成 `task.start` 真建任务（Review Focus 1 的反面）。
 * 只认能落到既有工具面的动作词；认不出 ⇒ `none/unrecognized`，由上层回“没听懂，请说清要做什么”。
 * 宁可多问一句，也不凭空建单。
 */
const ACTION_RE = /(帮我|请|把|给|整理|写|查|做|生成|总结|记|提醒|发|删|改|翻译|分析|统计|安排|预约|订|买|清理|重启|打开|关闭|找|抓|比较|计算|导出|转换|更新|修复|跑|执行|处理|看看|看一下|确认|跟进|回复|回一下|列|列出|核对|汇总|搜)/;

/**
 * 验收标准的**显式**抽取——只认用户自己说出的“以…为准 / …就算成”，**不编**。
 * 例：「把邮件发出去，对方收到就算成」⇒ acceptance=「对方收到」；
 *     「以对方收到为准」⇒ acceptance=「对方收到」；没这么说 ⇒ 不填（上层回 `need_acceptance`）。
 */
const ACCEPTANCE_RE = /(?:以)?([^。；;，,]{2,40})(?:为准|就算成|即算成|才算成)/;

function normalize(text: unknown): string {
  return String(text ?? '').replace(/\s+/g, ' ').trim();
}

/** 这句话里有没有不可逆动作（供上层与 rr 单独引用；不在两处各写一份词表）。 */
export function isIrreversibleUtterance(text: string): boolean {
  return IRREVERSIBLE_RE.test(normalize(text));
}

/**
 * 话 → 短意图候选。
 *
 * 判序：空白 → 超长 → 问进度 → 叫停 → 任务（带可逆性）。问进度/叫停先于“任务”，
 *   因为“别做了”不该被当成一件新活；“取消订阅”在**任务**语境里仍按叫停处理（保守）。
 */
export function classifyVoiceUtterance(text: string): VoiceRoute {
  const t = normalize(text);
  if (!t) return { kind: 'none', reason: 'empty' };
  if (t.length > TASK_INTENT_MAX_PROMPT) return { kind: 'none', reason: 'too_long' };
  if (CANCEL_RE.test(t)) return { kind: 'cancel' };
  if (STATUS_RE.test(t)) return { kind: 'status' };
  // 认不出动作 ⇒ 不办（闲聊/语气词不能凭空建任务）。
  if (!ACTION_RE.test(t)) return { kind: 'none', reason: 'unrecognized' };
  const acceptance = ACCEPTANCE_RE.exec(t)?.[1]?.trim();
  return {
    kind: 'task', intent: 'task.start', prompt: t,
    ...(acceptance ? { acceptance } : {}),
    reversible: !isIrreversibleUtterance(t),
  };
}

/** “记一下”类轻活（可派端）——与可逆性判断分开，调用方必须先确认可逆。 */
export function isCapturePrompt(text: string): boolean {
  return /(记一下|记录|备忘|帮我记)/.test(normalize(text));
}

/** `onUtterance` 的受理结果（由装配层填；感知端口原样放进响应）。 */
export interface VoiceIntakeOutcome {
  /** 可逆任务已提交时的任务 id。 */
  taskId?: string;
  /** 不可逆：已落草稿，等一次确认。 */
  approvalRequired?: boolean;
  /** 草稿计划 id 与批准码（`approvalRequired` 时才有）。 */
  planId?: string;
  approvalCode?: string;
  /** 没受理/缺信息时的机器可读原因（如 `need_acceptance` / `needs_task_id` / `dispatched_to_end`）。 */
  reason?: string;
  /** zx_20261201_3 C5：轻活已派给某端（端用 `GET /api/v1/end/actions` 取）。 */
  dispatchedTo?: string;
}
