/**
 * zx_20261122_1 M3「自·产」（毛选·没有调查没有发言权 / 道德经·少则得 / 康德·先划界）:
 *   **拒绝留痕 → 自省规则提案**的确定性生产者。
 *
 * 病根：`wa_task_runtime_evidence.deny_reason` 已记下 3,842 条工具拒绝（非法字符 235、重定向 127、探索超限 220+），
 *   但 `rule` 类自进化提案**只有应用器、没有生产者**——「自我优化」停在半环；同一个坑反复犯，只进了项目经验账。
 *
 * 三条纪律：
 *   ① **只从已发生的拒绝归并**：不猜、不做 LLM 总结；同一类 ≥ `minCount` 次才立规（一次失误不立规）；
 *   ② **只产 `pending`，绝不自动应用**：规则改变执行期行为，必须过 `selfEvolve:decide` 人工闸；
 *   ③ **去重**：同 target 已有 pending ⇒ 不重复投；`agent.self_rules` 已有同文本 ⇒ 不重复投。
 *
 * ─ zx_20261208_1 S3「补半环」：上面那句「**只有应用器、没有生产者**」**已是历史**。
 *   本文件现有 9 类**确定性**生产者（全部零 LLM、只产 `pending`）：
 *     ① 工具拒绝（`generateDenialRuleProposals`）
 *     ② 验收判据反复失败（`generateAcceptanceFailureProposals`）
 *     ③ 收口质量分低（`generateQualityLowProposals`）
 *     ④ 岗位经验晋升技能（`generateSkillProposals`，`skill` 类——曾有应用器无生产者，此处已补）
 *     ⑤ 暂停原因（`generatePauseReasonProposals`）
 *     ⑥ 关键约束重复（`generatePrincipalContradictionProposals`）
 *     ⑦ 简化审查发现（`generateSimplificationFindingProposals`）
 *     ⑧ **ask_user 被拒 / 超时**（`produceAskUserRefusalProposals`，S3 新增）
 *     ⑨ **负空间 / 盲区重复登记**（`produceRepeatedRegistrationProposals`，S3 新增）
 *     ⑩ **用户反馈打回**（`produceFeedbackRejectionProposals`，S5 新增——反省记忆里同任务被
 *        用户反复打回 ≥N 次 ⇒ 黑格尔「拒绝即养料」：用户打回是对既有做法的反题，立规修正）
 *   ⑧⑨ 的输入源均为**仓内既有事件/表**，不臆造：
 *     · `wa_event_log` 的 `task.awaiting_input` × `task.answer_recorded`（同 `aggregate_id` + 同 `asked_at` 配对）；
 *     · `wa_memories` 的 `memory_type='negative'|'unknown'`（`register_negative` / `register_unknown` 的落点，
 *       见 `memory-manager.ts` 的 `storeNegative` / `storeUnknown`）。
 *   汇总入口 `produceRuleProposalsFromAllSources`——扫一轮即可看全「发现 → 提案」半环的产出。
 *
 * ⚠ `target = self_rules.<kind>`（非源码树，过 `assertProposalTargetAllowed`）。
 * ⚠ 零 electron / 零网络 / 零 LLM：rr 拿内存库可直跑真实现。
 * ⚠ 每条提案都带**合格反例**（`grep:` 前缀）与**台账三字段**（预期收益 / 影响面 / 回滚点）——
 *   否则 `self-evolve.ts` 的反例必填闸会挡批准、`closureOf()` 必记「开环」。
 */
import type Database from 'better-sqlite3';
import { DEFAULT_SELF_EVOLVE_VERIFY_CMDS, hasAnyProposalFor, readSelfEvolveRules, recordProposal } from './self-evolve.js';
import { proposalDedupeVerdict } from './self-evolve-dedupe.js';
// zx_20261209_1 S5「反馈回流管道」：⑩ 号生产者的输入源是**反省记忆**（feedback-reflection），
//   技能提案的统计口径同源于 `skillFeedbackStats`——一条管道两次喂食（赫布：同病灶同治，不建两套管道）。
//   ⚠ 只 import 本模块的数据面（常量/统计函数），**不 import 摄取写侧**：反馈先入记忆再入提案，
//   提案生产者只读 `wa_memories`，永不直连反馈摄取（设计红线）。
import { FEEDBACK_MEMORY_TYPE, feedbackMemoryIdsForText, skillFeedbackStats } from './feedback-ingest.js';
// RSI-1：质量分带阈值取**一处真源**（`quality-gate.ts` 零依赖，执行期与自省同尺）。
import { QUALITY_BANDS as QUALITY_MID_SRC } from './quality-gate.js';
// zx_20261217_2 S4：低分提案自动附 `rubric_gap`（从近期低分任务的 `context_json.quality_rubric` 读回）。
import { readRubricGapForLowTasks, formatRubricGapLine } from './quality-rubric-chain.js';
// zx_20261128_3 P1-a：简化审计发现（最新报告；快照语义，不套 20 次阈值）。
import { readLatestSimplificationReport } from './simplification-audit.js';
const QUALITY_MID = QUALITY_MID_SRC.mid;

/** 默认窗口（天）。 */
export const DENIAL_SCAN_WINDOW_DAYS = 30;
/** 默认最少次数（同类拒绝达到才立规）。 */
export const DENIAL_SCAN_MIN_COUNT = 20;

/** 有模板的拒绝类型——唯一定处；新增一类须同时补模板与 rr 标本。 */
export const DENIAL_RULE_TEMPLATES: Record<string, string> = {
  illegal_char: '命令里不要用换行、分号、&&、||、管道 | 或 $()；一条命令一次调用；需要管道请改用 bash 工具。',
  redirection: '写文件用 write_file / edit_file，不要用 > 或 >> 重定向。',
  exploration_limit: '盘点优先 read_file / search_content / list_files（不占 shell 探索配额）；shell 留给测试、构建与 git。',
  not_in_whitelist: 'bash 不支持 cd；切目录用 execute_command。白名单外的只读命令先用 ask_user 说明用途，不要反复试。',
};

// ─────────────────────────────────────────────────────────────────────────────
// S3（zx_20261208_1 §5）：**每条 rule 提案都要带「反例 + 台账三字段」**
//
// 为什么：`self-evolve.ts:342` 的 `counter_required`（须带反例才可批准）与 `closureOf()` 要求——
//   ① 反例须以 `assert:` / `err:` / `log:` / `grep:` 开头（`validateCounterEvidence` 是唯一定义处）；
//   ② 台账须有「预期收益 / 影响面 / 回滚点」（`improvement-ledger.ts` 的 `IMPROVEMENT_LEDGER_FIELDS`）。
// 生产者若只投一句规则文本，人工闸会挡批准、闭环判定必记「开环」——等于没产。
// 故把这两件事收成**两个纯函数**，所有生产者同引一份（不各写一遍中文、不各判一次口径）。
// ─────────────────────────────────────────────────────────────────────────────

/** 台账三字段（键名与 `improvement-ledger.ts` 的字段真源同名，对账时可直接取用）。 */
export interface RuleProposalLedger {
  /** 预期收益（要有量或可判定的目标，不写「更好用」） */
  expected_gain: string;
  /** 影响面（哪些行为/模块会变） */
  impact_surface: string;
  /** 回滚点（一条能退回的动作） */
  rollback_point: string;
}

/**
 * 造**合格反例**（保证过 `validateCounterEvidence`）：写清「出现什么就说明这条改进是错的」。
 *
 * 一律用 `grep:` 前缀——本仓的每个信号都能在 `wa_event_log` / `wa_tasks` / `wa_memories` 里直接查到，
 * 不写「注意观察效果」这类机器判不出的空话（那是 `missing_prefix`，闸门直接拒）。
 */
export function ruleCounterEvidenceOf(subject: string, evidenceCount: number): string {
  const n = Math.max(1, Math.floor(Number(evidenceCount) || 1));
  const brief = String(subject ?? '').trim().slice(0, 80) || '同类信号';
  return `grep: 规则生效后 30 天内「${brief}」同类信号仍出现 ≥ ${n} 次（证据表可直接查）= 该规则没拦住，应回滚`;
}

/**
 * 造台账三字段：同一口径，只换信号词与 target。
 *
 * `rollback_point` 说清"怎么退"而不是"退到哪"——规则提案的回滚由 `selfEvolve:decide` 的 `rollback` 动作完成
 * （`applyRuleProposal` 生效时已把旧值存进 `rollback_point`），生产者不另造第二套回滚机制。
 */
export function ruleLedgerOf(signal: string, target: string, evidenceCount: number): RuleProposalLedger {
  const n = Math.max(1, Math.floor(Number(evidenceCount) || 1));
  return {
    expected_gain: `把「${signal}」类反复失误转成执行期规则：以 30 天内同类信号计数下降为目标（当前观测 ${n} 次）`,
    impact_surface: `仅改 agent 自省规则 ${target}；不改源码树、不改人工闸与回滚点`,
    rollback_point: `在 selfEvolve 面板选 rollback ⇒ 恢复 ${target} 的上一版规则文本（applyRuleProposal 已存 previous）`,
  };
}

export type DenialSkipReason = 'below_threshold' | 'pending_exists' | 'rule_exists' | 'no_template' | 'write_failed' | 'terminal_exists' | 'evidence_not_new';

export interface DenialScanResult {
  windowDays: number;
  minCount: number;
  counts: Array<{ kind: string; count: number }>;
  created: Array<{ kind: string; proposalId: string }>;
  skipped: Array<{ kind: string; reason: DenialSkipReason; count: number }>;
}

export interface DenialScanOpts {
  windowDays?: number;
  minCount?: number;
  /** 注入时钟（受控回归用）。 */
  now?: number;
}

function utcSqlText(ms: number): string {
  return new Date(ms).toISOString().slice(0, 19).replace('T', ' ');
}

/** `deny_kind=illegal_char; …` → `illegal_char`；非此形 ⇒ 空串（不猜）。 */
export function parseDenyKind(reason: unknown): string {
  const s = String(reason ?? '');
  const m = /^deny_kind=([a-z0-9_]+);/.exec(s);
  return m?.[1] ?? '';
}

/**
 * 扫描拒绝留痕并投 `rule` 提案。读不到证据表 ⇒ 空结果（不抛）；写入失败只记 `write_failed`。
 */
export function generateDenialRuleProposals(db: Database.Database, opts: DenialScanOpts = {}): DenialScanResult {
  const windowDays = Math.max(1, Math.floor(Number(opts.windowDays) || DENIAL_SCAN_WINDOW_DAYS));
  const minCount = Math.max(1, Math.floor(Number(opts.minCount) || DENIAL_SCAN_MIN_COUNT));
  const now = Number.isFinite(Number(opts.now)) ? Number(opts.now) : Date.now();
  const since = utcSqlText(now - windowDays * 24 * 60 * 60 * 1000);

  const counts = new Map<string, number>();
  try {
    const rows = db.prepare(
      "SELECT deny_reason FROM wa_task_runtime_evidence WHERE created_at >= ? AND deny_reason LIKE 'deny_kind=%'",
    ).all(since) as Array<{ deny_reason?: unknown }>;
    for (const r of rows) {
      const kind = parseDenyKind(r.deny_reason);
      if (!kind) continue;
      counts.set(kind, (counts.get(kind) ?? 0) + 1);
    }
  } catch {
    return { windowDays, minCount, counts: [], created: [], skipped: [] };
  }

  const result: DenialScanResult = {
    windowDays,
    minCount,
    counts: [...counts.entries()].map(([kind, count]) => ({ kind, count })).sort((a, b) => b.count - a.count || a.kind.localeCompare(b.kind)),
    created: [],
    skipped: [],
  };
  const existingRules = new Set(readSelfEvolveRules(db));

  for (const { kind, count } of result.counts) {
    if (count < minCount) { result.skipped.push({ kind, reason: 'below_threshold', count }); continue; }
    const text = DENIAL_RULE_TEMPLATES[kind];
    if (!text) { result.skipped.push({ kind, reason: 'no_template', count }); continue; }
    const target = `self_rules.${kind}`;
    const dedupe = proposalDedupeVerdict(db, { kind: 'rule', target, text, evidenceCount: count });
    if (dedupe.skip) { result.skipped.push({ kind, reason: dedupe.skip, count }); continue; }
    if (existingRules.has(text)) { result.skipped.push({ kind, reason: 'rule_exists', count }); continue; }
    const rec = recordProposal(db, {
      kind: 'rule',
      target,
      payload: { text, denyKind: kind, windowDays, evidenceCount: count, ...ruleLedgerOf(`工具拒绝（${kind}）`, target, count) },
      source: 'denial_audit',
      counterEvidence: ruleCounterEvidenceOf(`deny_kind=${kind}`, count),
      requireCounter: true,
      verifyCmds: DEFAULT_SELF_EVOLVE_VERIFY_CMDS,
      note: `近 ${windowDays} 天同类工具拒绝 ${count} 次（${kind}）——建议写成执行期规则；批准后才生效。`,
    });
    if (!rec.ok) { result.skipped.push({ kind, reason: 'write_failed', count }); continue; }
    result.created.push({ kind, proposalId: rec.id });
    existingRules.add(text);
  }
  return result;
}

// ─────────────────────────────────────────────────────────────────────────────
// zx_20261127_10 RSI-1「多信号」：把同一个骨架扩到两类**确定性**信号。
//
// 复用上面已经跑通的五步（归并 → 阈值 → 立规 → 只产 pending → 去重），只换信号源：
//   ① `acceptance_fail`：`wa_tasks.context_json.acceptance_check.failed[].criterion` 反复失败；
//   ② `quality_low`：`quality_score` 低于 `QUALITY_BANDS.mid` 的收口。
// 另 3 类（pause_reason / 主官矛盾 / 简化发现）留到 S3 —— 一次改太多难归因。
// ─────────────────────────────────────────────────────────────────────────────

/** 默认窗口（天）——与拒绝扫描同口径。 */
export const SIGNAL_SCAN_WINDOW_DAYS = 30;
/** 默认最少次数——与拒绝扫描同阈值（「一次失误不立规」）。 */
export const SIGNAL_SCAN_MIN_COUNT = 20;

export type SignalKind = 'acceptance_fail' | 'quality_low' | 'skill' | 'pause_reason' | 'principal_contradiction' | 'simplification_finding'
  // S3 新增两类（rule 类）：ask_user 被拒 / 超时；负空间 · 盲区重复登记。
  | 'ask_user_denied' | 'ask_user_timeout' | 'repeated_registration'
  // S5 新增（rule 类）：用户反馈打回（反省记忆里同任务 / 同一 IM 原话被用户反复打回）。
  | 'feedback_rework';
export type SignalSkipReason = 'below_threshold' | 'pending_exists' | 'rule_exists' | 'write_failed' | 'read_failed' | 'limit_exceeded' | 'no_template' | 'terminal_exists' | 'evidence_not_new';

export interface SignalScanResult {
  windowDays: number;
  minCount: number;
  counts: Array<{ kind: SignalKind; key: string; count: number }>;
  created: Array<{ kind: SignalKind; key: string; proposalId: string }>;
  skipped: Array<{ kind: SignalKind; key: string; reason: SignalSkipReason; count: number }>;
}

export interface SignalScanOpts {
  windowDays?: number;
  minCount?: number;
  /** 注入时钟（受控回归用）。 */
  now?: number;
}

/** 稳定短哈希（djb2 → 8 位 hex）：让同一条判据每次落到同一个 target 上，去重才有意义。 */
export function signalKeyHash(text: string): string {
  let h = 5381;
  const s = String(text ?? '');
  for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) >>> 0;
  return h.toString(16).padStart(8, '0');
}

const ACCEPTANCE_RULE_TEXT = (criterion: string): string =>
  `验收判据「${String(criterion).slice(0, 60)}」反复未达成——执行前先逐条自检该判据（附可复核命令与输出），再收口。`;
const QUALITY_RULE_TEXT = (band: number): string =>
  `收口质量分低于 ${band} 的任务反复出现——收口前补齐「做了什么 / 怎么验的 / 还差什么」三段，再 finalize。`;

/**
 * 信号①：**验收判据反复失败**。按 criterion 文本归并（同一句判据才算"同类"，不按任务归并）。
 * 读不到表/坏 JSON ⇒ 空计数（如实返回，不抛）。
 */
export function generateAcceptanceFailureProposals(db: Database.Database, opts: SignalScanOpts = {}): SignalScanResult {
  const windowDays = Math.max(1, Math.floor(Number(opts.windowDays) || SIGNAL_SCAN_WINDOW_DAYS));
  const minCount = Math.max(1, Math.floor(Number(opts.minCount) || SIGNAL_SCAN_MIN_COUNT));
  const now = Number.isFinite(Number(opts.now)) ? Number(opts.now) : Date.now();
  const since = utcSqlText(now - windowDays * 24 * 60 * 60 * 1000);

  const counts = new Map<string, number>();
  try {
    const rows = db.prepare(
      "SELECT context_json FROM wa_tasks WHERE updated_at >= ? AND json_extract(context_json, '$.acceptance_check.failed') IS NOT NULL",
    ).all(since) as Array<{ context_json?: string | null }>;
    for (const r of rows) {
      let acc: { failed?: Array<{ criterion?: unknown; waived?: unknown }> } | undefined;
      try { acc = (JSON.parse(String(r.context_json ?? '{}')) as { acceptance_check?: typeof acc }).acceptance_check; } catch { continue; }
      const failed = Array.isArray(acc?.failed) ? acc!.failed : [];
      for (const f of failed) {
        if (!f || f.waived === true) continue;  // 人工豁免的不算"系统没学会"
        const c = String(f.criterion ?? '').trim();
        if (!c) continue;
        counts.set(c, (counts.get(c) ?? 0) + 1);
      }
    }
  } catch {
    return { windowDays, minCount, counts: [], created: [], skipped: [{ kind: 'acceptance_fail', key: '', reason: 'read_failed', count: 0 }] };
  }

  const result: SignalScanResult = {
    windowDays, minCount,
    counts: [...counts.entries()].map(([key, count]) => ({ kind: 'acceptance_fail' as const, key, count })).sort((a, b) => b.count - a.count),
    created: [], skipped: [],
  };
  const existingRules = new Set(readSelfEvolveRules(db));
  for (const { key, count } of result.counts) {
    if (count < minCount) { result.skipped.push({ kind: 'acceptance_fail', key, reason: 'below_threshold', count }); continue; }
    const target = `self_rules.acceptance_${signalKeyHash(key)}`;
    const text = ACCEPTANCE_RULE_TEXT(key);
    const dedupe = proposalDedupeVerdict(db, { kind: 'rule', target, text, evidenceCount: count });
    if (dedupe.skip) { result.skipped.push({ kind: 'acceptance_fail', key, reason: dedupe.skip, count }); continue; }
    if (existingRules.has(text)) { result.skipped.push({ kind: 'acceptance_fail', key, reason: 'rule_exists', count }); continue; }
    const rec = recordProposal(db, {
      kind: 'rule', target,
      payload: { text, criterion: key, windowDays, evidenceCount: count, signal: 'acceptance_fail', ...ruleLedgerOf(`验收判据反复失败（${key.slice(0, 40)}）`, target, count) },
      source: 'acceptance_audit',
      counterEvidence: ruleCounterEvidenceOf(`acceptance_check.failed 判据「${key.slice(0, 40)}」`, count),
      requireCounter: true,
      verifyCmds: DEFAULT_SELF_EVOLVE_VERIFY_CMDS,
      note: `近 ${windowDays} 天同一条验收判据失败 ${count} 次——建议写成执行期自检规则；批准后才生效。`,
    });
    if (!rec.ok) { result.skipped.push({ kind: 'acceptance_fail', key, reason: 'write_failed', count }); continue; }
    result.created.push({ kind: 'acceptance_fail', key, proposalId: rec.id });
    existingRules.add(text);
  }
  return result;
}

/**
 * 信号②：**收口质量分连击**。按"低于 mid 的收口条数"归并（这是一条全局信号，不按任务）。
 */
export function generateQualityLowProposals(db: Database.Database, opts: SignalScanOpts = {}): SignalScanResult {
  const windowDays = Math.max(1, Math.floor(Number(opts.windowDays) || SIGNAL_SCAN_WINDOW_DAYS));
  const minCount = Math.max(1, Math.floor(Number(opts.minCount) || SIGNAL_SCAN_MIN_COUNT));
  const now = Number.isFinite(Number(opts.now)) ? Number(opts.now) : Date.now();
  const since = utcSqlText(now - windowDays * 24 * 60 * 60 * 1000);
  const band = QUALITY_MID;

  const result: SignalScanResult = { windowDays, minCount, counts: [], created: [], skipped: [] };
  let count = 0;
  try {
    count = Number((db.prepare(
      'SELECT COUNT(*) AS c FROM wa_tasks WHERE updated_at >= ? AND quality_score IS NOT NULL AND quality_score < ?',
    ).get(since, band) as { c: number }).c) || 0;
  } catch {
    result.skipped.push({ kind: 'quality_low', key: 'quality', reason: 'read_failed', count: 0 });
    return result;
  }
  result.counts.push({ kind: 'quality_low', key: 'quality', count });
  if (count < minCount) { result.skipped.push({ kind: 'quality_low', key: 'quality', reason: 'below_threshold', count }); return result; }
  const target = 'self_rules.quality_low';
  const text = QUALITY_RULE_TEXT(band);
  const dedupe = proposalDedupeVerdict(db, { kind: 'rule', target, text, evidenceCount: count });
  if (dedupe.skip) { result.skipped.push({ kind: 'quality_low', key: 'quality', reason: dedupe.skip, count }); return result; }
  if (new Set(readSelfEvolveRules(db)).has(text)) { result.skipped.push({ kind: 'quality_low', key: 'quality', reason: 'rule_exists', count }); return result; }
  // zx_20261217_2 S4：低分带缺口——从近期低分任务的 `quality_rubric` 账读回缺口（band='low' 才有；
  //   影子模式落下的账即可用；读不到就不带，**不编一个缺口**）。
  const rubricGap = readRubricGapForLowTasks(db, since, band);
  const gapLine = formatRubricGapLine(rubricGap);
  const rec = recordProposal(db, {
    kind: 'rule', target,
    payload: { text, band, windowDays, evidenceCount: count, signal: 'quality_low', ...ruleLedgerOf(`收口质量分低于 ${band}`, target, count), ...(rubricGap ? { rubric_gap: rubricGap } : {}) },
    source: 'quality_audit',
    counterEvidence: ruleCounterEvidenceOf(`quality_score < ${band} 的收口`, count),
    requireCounter: true,
    verifyCmds: DEFAULT_SELF_EVOLVE_VERIFY_CMDS,
    note: `近 ${windowDays} 天有 ${count} 次收口质量分低于 ${band}——建议写成收口自检规则；批准后才生效。${gapLine ? ` ${gapLine}` : ''}`,
  });
  if (!rec.ok) { result.skipped.push({ kind: 'quality_low', key: 'quality', reason: 'write_failed', count }); return result; }
  result.created.push({ kind: 'quality_low', key: 'quality', proposalId: rec.id });
  return result;
}

// ─────────────────────────────────────────────────────────────────────────────
// zx_20261128_2 B3a（RSI-4 生产者）：**已采纳且晋升为技能**的岗位经验 → `skill` 提案。
//
// 病根：`skill` 类有应用器（落 `wa_skills` draft），但**没有任何生产者**——
//   真实库 `kind='skill'` 恒为 0 条；「可产」只在夹具里成立。
// 口径：
//   · 只取 `status='accepted' AND promoted_to='skills' AND origin='local'`（本机人工采纳并已晋升）；
//   · target = `self_skills.<内容+岗位的稳定短哈希>`（同一内容不重复投）；
//   · 每轮最多 `SKILL_PROPOSAL_LIMIT` 条（防一次刷满人工闸）；
//   · 只产 pending，批准后由 `applySkillProposal` 落 draft（**不自动启用**）。
//   · 零 LLM、零网络；读不到表 ⇒ 空结果（不抛）。
// ─────────────────────────────────────────────────────────────────────────────

export const SKILL_PROPOSAL_LIMIT = 5;

export interface SkillProposalSource {
  lessonId: string;
  positionId: string;
  content: string;
}

/** 从已采纳并晋升为技能的经验里取候选（只读；去重与限流在下一层）。 */
export function readPromotedSkillLessons(db: Database.Database, limit = 200): SkillProposalSource[] {
  try {
    const rows = db.prepare(
      "SELECT id, position_id, content FROM wa_position_lessons " +
      "WHERE status = 'accepted' AND promoted_to = 'skills' AND origin = 'local' " +
      "AND (retired_at IS NULL OR retired_at = '') AND content <> '' " +
      "ORDER BY COALESCE(decided_at, created_at) DESC LIMIT ?",
    ).all(Math.max(1, Math.floor(Number(limit) || 200))) as Array<Record<string, unknown>>;
    return rows.map((r) => ({
      lessonId: String(r.id ?? ''),
      positionId: String(r.position_id ?? ''),
      content: String(r.content ?? '').trim(),
    })).filter((r) => r.lessonId && r.positionId && r.content);
  } catch {
    return [];
  }
}

/**
 * 生成 `skill` 类 pending 提案。返回形状与另两类信号同（`SignalScanResult`），便于作业层统一记日志。
 */
export function generateSkillProposals(db: Database.Database, opts: { limit?: number } = {}): SignalScanResult {
  const limit = Math.max(1, Math.floor(Number(opts.limit) || SKILL_PROPOSAL_LIMIT));
  const result: SignalScanResult = { windowDays: 0, minCount: 0, counts: [], created: [], skipped: [] };
  const lessons = readPromotedSkillLessons(db);
  result.counts.push({ kind: 'skill', key: 'promoted_skills', count: lessons.length });
  if (lessons.length === 0) return result;
  let created = 0;
  for (const l of lessons) {
    const key = signalKeyHash(`${l.positionId}\n${l.content}`);
    const target = `self_skills.${key}`;
    const name = l.content.replace(/\s+/g, ' ').slice(0, 40);
    const dedupe = proposalDedupeVerdict(db, { kind: 'skill', target, text: l.content, payload: { name, text: l.content }, evidenceCount: 1 });
    if (dedupe.skip) {
      result.skipped.push({ kind: 'skill', key, reason: dedupe.skip, count: 1 });
      continue;
    }
    if (created >= limit) {
      result.skipped.push({ kind: 'skill', key, reason: 'limit_exceeded', count: 1 });
      continue;
    }
    // zx_20261209_1 S5「同管道双喂」：技能提案的统计与证据**同源于 feedback-ingest 一条管道**——
    //   stats 走 `skillFeedbackStats`（技能页统计调用处同调同一函数），evidence 引用相关反馈记忆 id
    //   （可回查 `wa_memories`，再经 context_json.evidence.file_path 回查源行）。
    const stats = skillFeedbackStats(db).filter((s) => s.name === name);
    const evidence = feedbackMemoryIdsForText(db, name, 5);
    const rec = recordProposal(db, {
      kind: 'skill',
      target,
      payload: {
        name, text: l.content, positionId: l.positionId, lessonId: l.lessonId,
        // 反馈统计（复用次数/反馈提及数——命中率与平均收益无原始账，feedback-ingest 如实不编）。
        feedbackStats: stats,
        // 证据可引用：相关反馈记忆 id 数组（空 = 该技能尚无反馈提及，如实空数组不编造）。
        evidence,
        ...ruleLedgerOf(`岗位经验「${name}」晋升为技能`, target, 1),
      },
      source: 'skill_promotion',
      counterEvidence: ruleCounterEvidenceOf(`wa_skills 中技能「${name}」未被召回/成功率 0`, 1),
      requireCounter: true,
      note: `岗位经验已采纳并晋升为技能——批准后以 draft 落库（不自动启用）。`,
      verifyCmds: DEFAULT_SELF_EVOLVE_VERIFY_CMDS,
    });
    if (!rec.ok) { result.skipped.push({ kind: 'skill', key, reason: 'write_failed', count: 1 }); continue; }
    result.created.push({ kind: 'skill', key, proposalId: rec.id });
    created += 1;
  }
  return result;
}

// ─────────────────────────────────────────────────────────────────────────────
// zx_20261128_3 P1-a（RSI-1 剩余三类信号）
//
// 与 acceptance/quality 同一骨架：归并 → 阈值 → 立规 → 只产 pending → 去重。
// 三类的时间语义**各不相同**，不共用同一个 minCount 解释：
//   · pause_reason：事件日志 30 天里同类暂停 ≥20 次（任务恢复即删 context 键，当前态会漏）；
//   · principal_contradiction：任务关键约束自由文本的**归一化精确重复** ≥20 条（不假装历史事件）；
//   · simplification_finding：最新报告的 high/medium finding（快照，出现即立规）。
// ─────────────────────────────────────────────────────────────────────────────

/** 只对「执行策略可学习」的暂停原因立规；人工动作/编排时序/上游故障不在此列。 */
export const PAUSE_LEARNABLE_REASONS: ReadonlySet<string> = new Set([
  'output_missing',
  'output_insufficient',
  'output_insufficient_but_changed',
  'quality_below_bar',
  'tool_loop',
  'no_progress',
  'acceptance_failed',
  'acceptance_unjudged',
  'exec_timeout',
  'run_timeout',
  'planning_timeout',
  'goal_deviation',
]);

/** 固定模板（不含计数——规则文本一变，`readSelfEvolveRules` 的文本去重就失效）。 */
export const PAUSE_RULE_TEMPLATES: Record<string, string> = {
  output_missing: '收口前先确认产出物真的落盘/登记：没有可复核的成果就不要标记完成，先补产出或如实说明未产出。',
  output_insufficient: '收口前逐条核对成果是否覆盖任务目标；数量/深度不足时先补齐，不要只交最小骨架。',
  output_insufficient_but_changed: '有改动但产出不足：先说明改了哪些文件、各自验证结果，再补足缺口；不要拿"有改动"冒充完成。',
  quality_below_bar: '收口前按「做了什么 / 怎么验的 / 还差什么」三段自检质量；低于质量闸时先补证据再收口。',
  tool_loop: '同一工具/同一参数连续失败两次即停手，换一种做法或先问人；不要重复同一条命令。',
  no_progress: '连续多步没有可核对进展时，先复述当前目标与阻塞点，再决定继续/换路/问人；不要空转。',
  acceptance_failed: '收口前逐条自检验收判据，并附可复核命令与输出；未达的判据要补做或如实登记。',
  acceptance_unjudged: '验收判据必须可判定：动手前先把"怎么算通过"写成可执行的核对步骤，避免收口时无法判卷。',
  exec_timeout: '长任务先拆成可收口的阶段并设置检查点；单轮跑不完就阶段收口，不要硬撑到超时。',
  run_timeout: '预估工作量后先分段执行；接近时限时先保存进展并阶段收口，避免整轮被超时打断。',
  planning_timeout: '规划阶段先给出最小可执行方案再细化；不要在规划上无限展开导致超时。',
  goal_deviation: '执行中定期回看任务目标与成功标准；发现偏离先停下说明，再决定纠偏或换方案。',
};

/** 信号①：暂停原因反复出现（30 天事件日志；含已恢复的暂停）。 */
export function generatePauseReasonProposals(db: Database.Database, opts: SignalScanOpts = {}): SignalScanResult {
  const windowDays = Math.max(1, Math.floor(Number(opts.windowDays) || SIGNAL_SCAN_WINDOW_DAYS));
  const minCount = Math.max(1, Math.floor(Number(opts.minCount) || SIGNAL_SCAN_MIN_COUNT));
  const now = Number.isFinite(Number(opts.now)) ? Number(opts.now) : Date.now();
  const since = utcSqlText(now - windowDays * 24 * 60 * 60 * 1000);
  const result: SignalScanResult = { windowDays, minCount, counts: [], created: [], skipped: [] };
  const counts = new Map<string, number>();
  try {
    const rows = db.prepare(
      "SELECT COALESCE(json_extract(payload, '$.new_status'), json_extract(payload, '$.newStatus')) AS st, " +
      "json_extract(payload, '$.reason') AS reason FROM wa_event_log " +
      "WHERE event_type = 'task.status_changed' AND json_valid(payload) AND datetime(occurred_at) >= datetime(?)",
    ).all(since) as Array<{ st?: unknown; reason?: unknown }>;
    for (const r of rows) {
      if (String(r.st ?? '') !== 'paused') continue;
      const reason = String(r.reason ?? '').trim();
      if (!PAUSE_LEARNABLE_REASONS.has(reason)) continue;
      counts.set(reason, (counts.get(reason) ?? 0) + 1);
    }
  } catch {
    result.skipped.push({ kind: 'pause_reason', key: '', reason: 'read_failed', count: 0 });
    return result;
  }
  result.counts = [...counts.entries()].map(([key, count]) => ({ kind: 'pause_reason' as const, key, count })).sort((a, b) => b.count - a.count);
  const existingRules = new Set(readSelfEvolveRules(db));
  for (const { key: reason, count } of result.counts) {
    if (count < minCount) { result.skipped.push({ kind: 'pause_reason', key: reason, reason: 'below_threshold', count }); continue; }
    const text = PAUSE_RULE_TEMPLATES[reason];
    if (!text) { result.skipped.push({ kind: 'pause_reason', key: reason, reason: 'no_template', count }); continue; }
    const target = `self_rules.pause_${reason}`;
    const dedupe = proposalDedupeVerdict(db, { kind: 'rule', target, text, evidenceCount: count });
    if (dedupe.skip) { result.skipped.push({ kind: 'pause_reason', key: reason, reason: dedupe.skip, count }); continue; }
    if (existingRules.has(text)) { result.skipped.push({ kind: 'pause_reason', key: reason, reason: 'rule_exists', count }); continue; }
    const rec = recordProposal(db, {
      kind: 'rule', target,
      payload: { text, pauseReason: reason, windowDays, evidenceCount: count, signal: 'pause_reason', ...ruleLedgerOf(`暂停原因「${reason}」反复出现`, target, count) },
      source: 'pause_audit',
      counterEvidence: ruleCounterEvidenceOf(`暂停 reason=${reason}`, count),
      requireCounter: true,
      note: `近 ${windowDays} 天同类暂停「${reason}」${count} 次——建议写成执行期规则；批准后才生效。`,
      verifyCmds: DEFAULT_SELF_EVOLVE_VERIFY_CMDS,
    });
    if (!rec.ok) { result.skipped.push({ kind: 'pause_reason', key: reason, reason: 'write_failed', count }); continue; }
    result.created.push({ kind: 'pause_reason', key: reason, proposalId: rec.id });
    existingRules.add(text);
  }
  return result;
}

/** 信号②：任务关键约束（自由文本）的归一化精确重复。 */
export function generatePrincipalContradictionProposals(db: Database.Database, opts: SignalScanOpts = {}): SignalScanResult {
  const windowDays = Math.max(1, Math.floor(Number(opts.windowDays) || SIGNAL_SCAN_WINDOW_DAYS));
  const minCount = Math.max(1, Math.floor(Number(opts.minCount) || SIGNAL_SCAN_MIN_COUNT));
  const now = Number.isFinite(Number(opts.now)) ? Number(opts.now) : Date.now();
  const since = utcSqlText(now - windowDays * 24 * 60 * 60 * 1000);
  const result: SignalScanResult = { windowDays, minCount, counts: [], created: [], skipped: [] };
  const counts = new Map<string, number>();
  try {
    const rows = db.prepare(
      "SELECT context_json FROM wa_tasks WHERE updated_at >= ? AND json_valid(context_json) " +
      "AND json_extract(context_json, '$.principal_contradiction') IS NOT NULL",
    ).all(since) as Array<{ context_json?: unknown }>;
    for (const r of rows) {
      try {
        const raw = (JSON.parse(String(r.context_json ?? '{}')) as { principal_contradiction?: unknown }).principal_contradiction;
        const text = String(raw ?? '').trim().replace(/\s+/g, ' ');
        if (text.length < 4) continue;
        counts.set(text, (counts.get(text) ?? 0) + 1);
      } catch { /* 单行坏 JSON 跳过，不拖垮整批 */ }
    }
  } catch {
    result.skipped.push({ kind: 'principal_contradiction', key: '', reason: 'read_failed', count: 0 });
    return result;
  }
  result.counts = [...counts.entries()].map(([key, count]) => ({ kind: 'principal_contradiction' as const, key, count })).sort((a, b) => b.count - a.count);
  const existingRules = new Set(readSelfEvolveRules(db));
  for (const { key: text, count } of result.counts) {
    if (count < minCount) { result.skipped.push({ kind: 'principal_contradiction', key: signalKeyHash(text), reason: 'below_threshold', count }); continue; }
    const target = `self_rules.contradiction_${signalKeyHash(text)}`;
    const ruleText = `同类任务反复出现同一关键约束：「${text.slice(0, 120)}」——开工前先把它写进任务目标，收口时逐条核对是否解除。`;
    const dedupe = proposalDedupeVerdict(db, { kind: 'rule', target, text: ruleText, evidenceCount: count });
    if (dedupe.skip) { result.skipped.push({ kind: 'principal_contradiction', key: signalKeyHash(text), reason: dedupe.skip, count }); continue; }
    if (existingRules.has(ruleText)) { result.skipped.push({ kind: 'principal_contradiction', key: signalKeyHash(text), reason: 'rule_exists', count }); continue; }
    const rec = recordProposal(db, {
      kind: 'rule', target,
      payload: { text: ruleText, contradiction: text, windowDays, evidenceCount: count, signal: 'principal_contradiction', ...ruleLedgerOf(`关键约束重复（${text.slice(0, 40)}）`, target, count) },
      source: 'contradiction_audit',
      counterEvidence: ruleCounterEvidenceOf(`context_json.principal_contradiction = ${text.slice(0, 40)}`, count),
      requireCounter: true,
      note: `近 ${windowDays} 天同一关键约束出现 ${count} 次——建议写成执行期规则；批准后才生效。`,
      verifyCmds: DEFAULT_SELF_EVOLVE_VERIFY_CMDS,
    });
    if (!rec.ok) { result.skipped.push({ kind: 'principal_contradiction', key: signalKeyHash(text), reason: 'write_failed', count }); continue; }
    result.created.push({ kind: 'principal_contradiction', key: signalKeyHash(text), proposalId: rec.id });
    existingRules.add(ruleText);
  }
  return result;
}

/** 信号③：架构简化审查发现（最新报告的快照；high/medium 才立规）。 */
export function generateSimplificationFindingProposals(db: Database.Database): SignalScanResult {
  const result: SignalScanResult = { windowDays: 0, minCount: 1, counts: [], created: [], skipped: [] };
  try {
    const exists = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'wa_simplification_reports'").get();
    if (!exists) {
      result.skipped.push({ kind: 'simplification_finding', key: '', reason: 'read_failed', count: 0 });
      return result;
    }
  } catch {
    result.skipped.push({ kind: 'simplification_finding', key: '', reason: 'read_failed', count: 0 });
    return result;
  }
  const report = readLatestSimplificationReport(db);
  if (!report) return result;  // 表在但没报告 = 无数据（不当作"架构没问题"，也不立规）
  result.counts.push({ kind: 'simplification_finding', key: 'latest_report', count: report.findings.length });
  const existingRules = new Set(readSelfEvolveRules(db));
  const seen = new Set<string>();
  for (const f of report.findings) {
    const type = String((f as { type?: unknown }).type ?? '').trim();
    const location = String((f as { location?: unknown }).location ?? '').trim();
    const severity = String((f as { severity?: unknown }).severity ?? '').trim();
    const suggestion = String((f as { suggestion?: unknown }).suggestion ?? '').trim();
    if (!type || !location) continue;
    const key = `${type}\n${location}`;
    if (seen.has(key)) continue;
    seen.add(key);
    if (severity === 'low') { result.skipped.push({ kind: 'simplification_finding', key: signalKeyHash(key), reason: 'below_threshold', count: 1 }); continue; }
    const target = `self_rules.simplification_${signalKeyHash(key)}`;
    const ruleText = `架构简化审查发现「${type} @ ${location}」：${suggestion || '先确认是否仍存在，再删除或合并'}——改动前先复核，并在同一轮补上删除/合并证据。`;
    const dedupe = proposalDedupeVerdict(db, { kind: 'rule', target, text: ruleText, evidenceCount: 1 });
    if (dedupe.skip) { result.skipped.push({ kind: 'simplification_finding', key: signalKeyHash(key), reason: dedupe.skip, count: 1 }); continue; }
    if (existingRules.has(ruleText)) { result.skipped.push({ kind: 'simplification_finding', key: signalKeyHash(key), reason: 'rule_exists', count: 1 }); continue; }
    const rec = recordProposal(db, {
      kind: 'rule', target,
      payload: { text: ruleText, findingType: type, location, severity, signal: 'simplification_finding', ...ruleLedgerOf(`简化审查发现（${type} @ ${location}）`, target, 1) },
      source: 'simplification_audit',
      counterEvidence: ruleCounterEvidenceOf(`简化审查报告仍报 ${type} @ ${location}`, 1),
      requireCounter: true,
      note: `最新架构简化审查报告有一项 ${severity} 发现（${type} @ ${location}）——建议写成执行期规则；批准后才生效。`,
      verifyCmds: DEFAULT_SELF_EVOLVE_VERIFY_CMDS,
    });
    if (!rec.ok) { result.skipped.push({ kind: 'simplification_finding', key: signalKeyHash(key), reason: 'write_failed', count: 1 }); continue; }
    result.created.push({ kind: 'simplification_finding', key: signalKeyHash(key), proposalId: rec.id });
    existingRules.add(ruleText);
  }
  return result;
}

// ─────────────────────────────────────────────────────────────────────────────
// zx_20261208_1 S3「补半环」：再补两类**确定性**生产者（rule 类）
//
// 病根（S3 前的现状）：`rule` 类的触发面只覆盖「工具拒绝 / 验收失败 / 质量低 / 暂停原因 / 关键约束 / 简化发现」，
//   而**人机边界上的两类反复失误**根本没进提案：
//     ① `ask_user` 反复**被拒**（越权提问 / 问法不对）与反复**超时**（干等没人答）——`wa_event_log` 里
//        两笔账都在（`task.awaiting_input` × `task.answer_recorded`，按 `aggregate_id` + `asked_at` 配对），
//        却从没被归并成立规；
//     ② `register_negative` / `register_unknown` 同一件事被**反复登记**——说明「记了但没用上」，
//        正是「同一个坑反复犯」的另一面（落点见 `memory-manager.ts` 的 `storeNegative` / `storeUnknown`，
//        读 `wa_memories.memory_type='negative'|'unknown'`）。
//
// 纪律（与前七类完全一致）：只读既有事件/表 → 归并 → 阈值 → 立规 → 只产 `pending` → 去重；
//   零 LLM、零网络；读不到表 ⇒ 如实空结果（不抛、不臆造事件名）。
// ─────────────────────────────────────────────────────────────────────────────

/** ask_user 信号的窗口（天）——与其它信号同口径。 */
export const ASK_USER_SCAN_WINDOW_DAYS = 30;

/**
 * ask_user 阈值取 **5**（不是其它信号的 20），理由须说清：
 *   人工介入点本身低频（全库 `task.awaiting_input` 也只有数百条量级），按 20 判等于**永不触发**；
 *   同一决策类型被拒 / 超时 5 次，已足够说明「这个问法/这个决策点反复卡住」，该立规了。
 */
export const ASK_USER_SCAN_MIN_COUNT = 5;

/** 多久没答复算「超时」：24h 内无配对答复 ⇒ 按超时计（只对**已过窗**的问题判，不猜未来）。 */
export const ASK_USER_TIMEOUT_HOURS = 24;

/** `task.answer_recorded.decision` 里的「明确拒绝」词（与 `project.ipc` 的 `task:respond` decision 同源：`deny`）。 */
export const ASK_USER_REJECT_DECISIONS: ReadonlySet<string> = new Set(['deny', 'reject', 'no', 'cancel', 'refuse']);

/** ask_user 的两种坏结局。 */
export type AskUserOutcome = 'denied' | 'timeout';

/** 两类结局各一条固定规则文本（不含计数——文本一变，`readSelfEvolveRules` 的文本去重就失效）。 */
export const ASK_USER_RULE_TEMPLATES: Record<AskUserOutcome, string> = {
  denied: '发出 ask_user 前先自查权限边界与已答复内容：同类问题被人工拒绝过的，不要换个说法再问一遍；能自己定的就带着默认值往下走。',
  timeout: '问人之前先给出「不答复时的默认处置」：同类问题长期无人答复的，按默认值继续并说明依据，不要整轮干等。',
};

/** 一个「同类决策点反复被拒/超时」的归并结果。 */
export interface AskUserRefusalCandidate {
  /** 归并键：`<outcome>:<决策类型>` */
  key: string;
  outcome: AskUserOutcome;
  decisionType: string;
  count: number;
  /** 样本问题（只取一条供人读；不参与归并键，避免问句措辞差异把同类拆散） */
  sampleQuestion: string;
}

interface AskUserAskRow {
  taskId: string;
  askedAt: string;
  decisionType: string;
  question: string;
}

/**
 * 只读归并 `ask_user` 的结局（被拒 / 超时）。
 *
 * 判据全是**可查的事实**，不做推测：
 *   · 有配对答复且 `decision ∈ ASK_USER_REJECT_DECISIONS` ⇒ `denied`；
 *   · 有配对答复但是别的 decision（allow/option/resume/confirm/reply…）⇒ 已答复，不计；
 *   · 无配对答复且 `asked_at` 已过 `ASK_USER_TIMEOUT_HOURS` ⇒ `timeout`；
 *   · 无配对答复但还年轻 ⇒ 仍在等，不计（不猜未来）。
 *
 * 答复侧读不到 ⇒ 整体 `readOk:false`（否则会把「已答复」误算成「超时」，宁可如实报读失败）。
 */
export function collectAskUserRefusals(
  db: Database.Database,
  opts: SignalScanOpts = {},
): { windowDays: number; readOk: boolean; candidates: AskUserRefusalCandidate[] } {
  const windowDays = Math.max(1, Math.floor(Number(opts.windowDays) || ASK_USER_SCAN_WINDOW_DAYS));
  const now = Number.isFinite(Number(opts.now)) ? Number(opts.now) : Date.now();
  const since = utcSqlText(now - windowDays * 24 * 60 * 60 * 1000);
  const timeoutBeforeMs = now - ASK_USER_TIMEOUT_HOURS * 60 * 60 * 1000;

  let asks: AskUserAskRow[];
  try {
    const rows = db.prepare(
      "SELECT COALESCE(aggregate_id, '') AS tid, payload FROM wa_event_log " +
      "WHERE event_type = 'task.awaiting_input' AND json_valid(payload) AND datetime(occurred_at) >= datetime(?)",
    ).all(since) as Array<{ tid?: unknown; payload?: unknown }>;
    asks = [];
    for (const r of rows) {
      let p: Record<string, unknown>;
      try { p = JSON.parse(String(r.payload ?? '{}')) as Record<string, unknown>; } catch { continue; }
      const askedAt = String(p.asked_at ?? '').trim();
      if (!askedAt) continue;  // 没有 asked_at 就无法与答复配对 ⇒ 不猜
      asks.push({
        taskId: String(r.tid ?? p.task_id ?? ''),
        askedAt,
        decisionType: String(p.decision_type ?? p.decisionType ?? '').trim(),
        question: String(p.question ?? '').trim(),
      });
    }
  } catch {
    return { windowDays, readOk: false, candidates: [] };
  }

  const answers = new Map<string, string>();
  try {
    const rows = db.prepare(
      "SELECT COALESCE(aggregate_id, '') AS tid, payload FROM wa_event_log " +
      "WHERE event_type = 'task.answer_recorded' AND json_valid(payload) AND datetime(occurred_at) >= datetime(?)",
    ).all(since) as Array<{ tid?: unknown; payload?: unknown }>;
    for (const r of rows) {
      let p: Record<string, unknown>;
      try { p = JSON.parse(String(r.payload ?? '{}')) as Record<string, unknown>; } catch { continue; }
      const askedAt = String(p.asked_at ?? '').trim();
      if (!askedAt) continue;
      answers.set(`${String(r.tid ?? p.task_id ?? '')}|${askedAt}`, String(p.decision ?? '').trim().toLowerCase());
    }
  } catch {
    return { windowDays, readOk: false, candidates: [] };
  }

  const agg = new Map<string, AskUserRefusalCandidate>();
  for (const a of asks) {
    const decision = answers.get(`${a.taskId}|${a.askedAt}`);
    let outcome: AskUserOutcome | null = null;
    if (decision !== undefined) {
      if (ASK_USER_REJECT_DECISIONS.has(decision)) outcome = 'denied';
    } else {
      const askedMs = Date.parse(a.askedAt);
      if (Number.isFinite(askedMs) && askedMs <= timeoutBeforeMs) outcome = 'timeout';
    }
    if (!outcome) continue;
    const decisionType = a.decisionType || '(未标类型)';
    const key = `${outcome}:${decisionType}`;
    const cur = agg.get(key);
    if (cur) cur.count += 1;
    else agg.set(key, { key, outcome, decisionType, count: 1, sampleQuestion: a.question.slice(0, 120) });
  }
  return {
    windowDays,
    readOk: true,
    candidates: [...agg.values()].sort((x, y) => y.count - x.count || x.key.localeCompare(y.key)),
  };
}

/**
 * 生产者①：**`ask_user` 反复被拒 / 超时 → 执行期规则**。
 *
 * 只产 `pending`；同 target 已有 pending ⇒ 跳过；规则文本已存在 ⇒ 跳过（与其它生产者同五步）。
 * 每条带合格反例（`grep:`）与台账三字段——否则人工闸挡批准。
 */
export function produceAskUserRefusalProposals(db: Database.Database, opts: SignalScanOpts = {}): SignalScanResult {
  const minCount = Math.max(1, Math.floor(Number(opts.minCount) || ASK_USER_SCAN_MIN_COUNT));
  const collected = collectAskUserRefusals(db, opts);
  const windowDays = collected.windowDays;
  const result: SignalScanResult = { windowDays, minCount, counts: [], created: [], skipped: [] };
  if (!collected.readOk) {
    result.skipped.push({ kind: 'ask_user_denied', key: '', reason: 'read_failed', count: 0 });
    return result;
  }
  result.counts = collected.candidates.map((c) => ({
    kind: (c.outcome === 'denied' ? 'ask_user_denied' : 'ask_user_timeout') as SignalKind,
    key: c.key,
    count: c.count,
  }));

  const existingRules = new Set(readSelfEvolveRules(db));
  for (const c of collected.candidates) {
    const kind: SignalKind = c.outcome === 'denied' ? 'ask_user_denied' : 'ask_user_timeout';
    if (c.count < minCount) { result.skipped.push({ kind, key: c.key, reason: 'below_threshold', count: c.count }); continue; }
    const text = ASK_USER_RULE_TEMPLATES[c.outcome];
    const target = `self_rules.ask_user_${c.outcome}_${signalKeyHash(c.key)}`;
    const dedupe = proposalDedupeVerdict(db, { kind: 'rule', target, text, evidenceCount: c.count });
    if (dedupe.skip) { result.skipped.push({ kind, key: c.key, reason: dedupe.skip, count: c.count }); continue; }
    if (existingRules.has(text)) { result.skipped.push({ kind, key: c.key, reason: 'rule_exists', count: c.count }); continue; }
    const label = c.outcome === 'denied' ? '被人工拒绝' : '等待答复超时';
    const rec = recordProposal(db, {
      kind: 'rule', target,
      payload: {
        text,
        decisionType: c.decisionType,
        sampleQuestion: c.sampleQuestion,
        outcome: c.outcome,
        windowDays,
        evidenceCount: c.count,
        signal: kind,
        ...ruleLedgerOf(`ask_user ${label}（${c.decisionType}）`, target, c.count),
      },
      source: 'ask_user_audit',
      counterEvidence: ruleCounterEvidenceOf(`决策类型「${c.decisionType}」${label}`, c.count),
      requireCounter: true,
      verifyCmds: DEFAULT_SELF_EVOLVE_VERIFY_CMDS,
      note: `近 ${windowDays} 天同类决策点「${c.decisionType}」${label} ${c.count} 次——建议写成执行期规则；批准后才生效。`,
    });
    if (!rec.ok) { result.skipped.push({ kind, key: c.key, reason: 'write_failed', count: c.count }); continue; }
    result.created.push({ kind, key: c.key, proposalId: rec.id });
    existingRules.add(text);
  }
  return result;
}

/** 重复登记窗口（天）——负空间/盲区是长尾记忆，窗口放宽到 90 天。 */
export const REGISTRATION_SCAN_WINDOW_DAYS = 90;

/**
 * 重复登记阈值取 **3**：同一句「试过失败 / 不知道」被登记三次，说明「记了但没用上」；
 * 不到三次算偶发，再往上是噪声（会在人工闸堆成狼来了）。
 */
export const REGISTRATION_SCAN_MIN_COUNT = 3;

/** 覆盖的记忆类型（`register_negative` / `register_unknown` 的落点）。 */
export const REGISTRATION_MEMORY_TYPES = ['negative', 'unknown'] as const;
export type RegistrationMemoryType = (typeof REGISTRATION_MEMORY_TYPES)[number];

/** 两类登记各一条固定规则文本（只换内容片段，不换纪律）。 */
export const REGISTRATION_RULE_TEMPLATES: Record<RegistrationMemoryType, (text: string) => string> = {
  negative: (t) => `同一「试过失败」做法被反复登记：「${t.slice(0, 60)}」——开工前先读负空间提醒；命中就换做法，不要重试。`,
  unknown: (t) => `同一知识盲区被反复登记：「${t.slice(0, 60)}」——登记后要给出替代路径（换工具 / 升级人工），不要反复试探。`,
};

/**
 * 生产者②：**负空间 / 盲区被重复登记 → 执行期规则**。
 *
 * 归并口径：`memory_type + 归一化后的 content`（只归一空白，不降大小写——中文为主，保留原文）。
 * 只读 `wa_memories`（`deleted_at` 已软删的不算）；读不到表 ⇒ `read_failed` 空结果。
 */
export function produceRepeatedRegistrationProposals(db: Database.Database, opts: SignalScanOpts = {}): SignalScanResult {
  const windowDays = Math.max(1, Math.floor(Number(opts.windowDays) || REGISTRATION_SCAN_WINDOW_DAYS));
  const minCount = Math.max(1, Math.floor(Number(opts.minCount) || REGISTRATION_SCAN_MIN_COUNT));
  const now = Number.isFinite(Number(opts.now)) ? Number(opts.now) : Date.now();
  const since = utcSqlText(now - windowDays * 24 * 60 * 60 * 1000);
  const result: SignalScanResult = { windowDays, minCount, counts: [], created: [], skipped: [] };

  const counts = new Map<string, { type: RegistrationMemoryType; text: string; count: number }>();
  try {
    const rows = db.prepare(
      "SELECT memory_type, content FROM wa_memories WHERE memory_type IN ('negative','unknown') " +
      "AND (deleted_at IS NULL OR deleted_at = '') AND datetime(updated_at) >= datetime(?)",
    ).all(since) as Array<{ memory_type?: unknown; content?: unknown }>;
    for (const r of rows) {
      const type = String(r.memory_type ?? '').trim() as RegistrationMemoryType;
      if (!(REGISTRATION_MEMORY_TYPES as readonly string[]).includes(type)) continue;
      const text = String(r.content ?? '').trim().replace(/\s+/g, ' ');
      if (text.length < 4) continue;  // 太短的登记无法立规（也无法与别条区分）
      const key = `${type}\n${text}`;
      const cur = counts.get(key);
      if (cur) cur.count += 1;
      else counts.set(key, { type, text, count: 1 });
    }
  } catch {
    result.skipped.push({ kind: 'repeated_registration', key: '', reason: 'read_failed', count: 0 });
    return result;
  }

  const ordered = [...counts.entries()]
    .map(([key, v]) => ({ key, ...v }))
    .sort((a, b) => b.count - a.count || a.key.localeCompare(b.key));
  result.counts = ordered.map((o) => ({ kind: 'repeated_registration' as const, key: signalKeyHash(o.key), count: o.count }));

  const existingRules = new Set(readSelfEvolveRules(db));
  for (const o of ordered) {
    const keyHash = signalKeyHash(o.key);
    if (o.count < minCount) { result.skipped.push({ kind: 'repeated_registration', key: keyHash, reason: 'below_threshold', count: o.count }); continue; }
    const target = `self_rules.memory_repeat_${keyHash}`;
    const text = REGISTRATION_RULE_TEMPLATES[o.type](o.text);
    const dedupe = proposalDedupeVerdict(db, { kind: 'rule', target, text, evidenceCount: o.count });
    if (dedupe.skip) { result.skipped.push({ kind: 'repeated_registration', key: keyHash, reason: dedupe.skip, count: o.count }); continue; }
    if (existingRules.has(text)) { result.skipped.push({ kind: 'repeated_registration', key: keyHash, reason: 'rule_exists', count: o.count }); continue; }
    const typeLabel = o.type === 'negative' ? '负空间（试过失败）' : '知识盲区';
    const rec = recordProposal(db, {
      kind: 'rule', target,
      payload: {
        text,
        memoryType: o.type,
        content: o.text.slice(0, 200),
        windowDays,
        evidenceCount: o.count,
        signal: 'repeated_registration',
        ...ruleLedgerOf(`${typeLabel}重复登记（${o.text.slice(0, 40)}）`, target, o.count),
      },
      source: 'registration_audit',
      counterEvidence: ruleCounterEvidenceOf(`wa_memories 里同一${typeLabel}仍被重复登记`, o.count),
      requireCounter: true,
      verifyCmds: DEFAULT_SELF_EVOLVE_VERIFY_CMDS,
      note: `近 ${windowDays} 天同一${typeLabel}被登记 ${o.count} 次——说明记了没用上，建议写成执行期规则；批准后才生效。`,
    });
    if (!rec.ok) { result.skipped.push({ kind: 'repeated_registration', key: keyHash, reason: 'write_failed', count: o.count }); continue; }
    result.created.push({ kind: 'repeated_registration', key: keyHash, proposalId: rec.id });
    existingRules.add(text);
  }
  return result;
}

// ─────────────────────────────────────────────────────────────────────────────
// zx_20261209_1 S5「反馈回流管道」：⑩ 号**确定性**生产者（rule 类）——
// 「用户打回」作为一类**反题信号**（黑格尔：拒绝即养料——用户的每一次拒绝都是对既有做法的否定，
//   把否定的内容收进来，做法才走向具体）。
//
// 输入源：**反省记忆**（`wa_memories.memory_type='feedback_reflection'`，valence='negative'）——
//   由 `feedback-ingest.ts` 的 `ingestFeedback()` 从既有 IM 回执与桌面验收操作事件摄取落账
//   （先入记忆再入提案，本生产者**只读记忆、永不直连摄取**——记忆域唯一入口，链路可逐跳回查）。
//
// 归并口径（两条，与其它生产者同一五步纪律）：
//   ① 同一任务被反复打回：正文固定形状 `[打回…] 任务「…」<taskId8>：…` 提取 taskId8 聚合；
//   ② 同一 IM 原话被反复发出：`[打回·IM]` 行按归一化原话（去空白取前 60 字）聚合。
//
// ⚠ 零 LLM、零网络；读不到表 ⇒ 如实空结果（不抛、不臆造）。
// ─────────────────────────────────────────────────────────────────────────────

/** 反馈打回信号的窗口（天）——与其它信号同口径。 */
export const FEEDBACK_REWORK_SCAN_WINDOW_DAYS = 30;

/**
 * 反馈打回阈值取 **3**（低于 deny/登记类的 5/20），理由须说清：
 *   打回是**用户亲手付出成本**的否定（读完了产出才打回 / 亲口说了不满意），其证据强度
 *   高于一次工具拒绝——同一件事被 3 位不同轮次的用户裁决否掉，已足够立规；按 20 判等于永不触发。
 */
export const FEEDBACK_REWORK_MIN_COUNT = 3;

/** 两条归并口径各一条固定规则文本（不含计数——文本一变，`readSelfEvolveRules` 的文本去重就失效）。 */
export const FEEDBACK_REWORK_RULE_TEMPLATES = {
  task: (title: string) =>
    `任务「${title.slice(0, 40)}」类工作被用户反复打回——重派时先在回复里写明上一轮被判不合格的具体点与本轮修正方式，不要原样重跑；收口前先复述用户上次打回的理由并逐条对照。`,
  im: () =>
    `用户在 IM 反复表达同一不满——下次产出前先确认这条不满对应的验收口径（拿具体判据对齐再动手），不要按自己的理解各做各的。`,
} as const;

/** 归并后的打回候选（key → 计数 + 证据记忆 id 列表）。 */
export interface FeedbackReworkCandidate {
  /** 归并键：`rework_task:<taskId8>` / `rework_im:<hash8>`。 */
  key: string;
  /** 归并口径：task（同任务反复打回）/ im（同一 IM 原话）。 */
  via: 'task' | 'im';
  /** 任务的 8 位短 id（im 口径为空串）。 */
  taskId8: string;
  /** 任务标题（im 口径为空串）。 */
  taskTitle: string;
  /** IM 原话样本（task 口径为空串）。 */
  imSample: string;
  /** 打回次数。 */
  count: number;
  /** 证据 = 反馈记忆 id 数组（**可回查** `wa_memories`，判据 3 的实测落点）。 */
  feedbackIds: string[];
}

/**
 * 归并反省记忆里的打回信号（**只读**；读不到表 ⇒ `readOk:false` 空结果，不抛）。
 */
export function collectFeedbackReworks(db: Database.Database, opts: SignalScanOpts = {}): {
  windowDays: number;
  readOk: boolean;
  candidates: FeedbackReworkCandidate[];
} {
  const windowDays = Math.max(1, Math.floor(Number(opts.windowDays) || FEEDBACK_REWORK_SCAN_WINDOW_DAYS));
  const now = Number.isFinite(Number(opts.now)) ? Number(opts.now) : Date.now();
  const since = utcSqlText(now - windowDays * 24 * 60 * 60 * 1000);
  const taskAgg = new Map<string, FeedbackReworkCandidate>();
  const imAgg = new Map<string, FeedbackReworkCandidate>();
  try {
    const rows = db.prepare(
      "SELECT id, content, updated_at FROM wa_memories WHERE memory_type = ? AND valence = 'negative' " +
      "AND (deleted_at IS NULL OR deleted_at = '') AND datetime(updated_at) >= datetime(?) " +
      "ORDER BY updated_at ASC",
    ).all(FEEDBACK_MEMORY_TYPE, since) as Array<{ id?: unknown; content?: unknown; updated_at?: unknown }>;
    for (const r of rows) {
      const memId = String(r.id ?? '').trim();
      const content = String(r.content ?? '').trim();
      if (!memId || !content) continue;
      // 口径①：任务打回行（feedback-ingest 固定正文形状：`[打回] 任务「X」abc12345：…`）。
      //   taskId8 = taskId.slice(0, 8)——真实任务 id 未必是纯 hex（如 `s4-real-…`/`s5-rr-ta`），
      //   故字符类放宽到字母数字下划线连字符（`\w-`），长度 4-16——绝不吞中文/冒号（正文分隔符）。
      const m = content.match(/^\[打回\]\s*任务「([^」]+)」\(?([\w-]{4,16})/);
      if (m) {
        const taskId8 = m[2] ?? '';
        const title = m[1] ?? '';
        const key = `rework_task:${taskId8}`;
        const cur = taskAgg.get(key);
        if (cur) { cur.count += 1; cur.feedbackIds.push(memId); }
        else taskAgg.set(key, { key, via: 'task', taskId8, taskTitle: title, imSample: '', count: 1, feedbackIds: [memId] });
        continue;
      }
      // 口径②：IM 打回行（`[打回·IM] 用户原话：「…」`——按归一化原话聚合，同话重复=同一不满反复）。
      const im = content.match(/^\[打回·IM\]\s*用户原话：「([^」]{1,120})」/);
      if (im) {
        const norm = String(im[1] ?? '').replace(/\s+/g, ' ').trim().slice(0, 60);
        if (norm.length < 4) continue; // 太短的原话无法与别条区分（同口径：短登记不立规）
        const key = `rework_im:${signalKeyHash(norm)}`;
        const cur = imAgg.get(key);
        if (cur) { cur.count += 1; cur.feedbackIds.push(memId); }
        else imAgg.set(key, { key, via: 'im', taskId8: '', taskTitle: '', imSample: norm, count: 1, feedbackIds: [memId] });
      }
    }
  } catch {
    return { windowDays, readOk: false, candidates: [] };
  }
  const candidates = [...taskAgg.values(), ...imAgg.values()]
    .sort((a, b) => b.count - a.count || a.key.localeCompare(b.key));
  return { windowDays, readOk: true, candidates };
}

/**
 * 生产者⑩：**用户反馈反复打回 → 执行期规则**（黑格尔反题：拒绝即养料）。
 *
 * 只产 `pending`；同 target 已有 pending ⇒ 跳过；规则文本已存在 ⇒ 跳过（与其它生产者同五步）。
 * 每条带**合格反例**（`grep:`）与台账三字段；`payload.evidence` = 反馈记忆 id 数组——
 * 提案 → 记忆 → 源行（事件/IM 会话行）三跳都可 SQL 回查（链路留痕判据的提案侧落点）。
 */
export function produceFeedbackRejectionProposals(db: Database.Database, opts: SignalScanOpts = {}): SignalScanResult {
  const minCount = Math.max(1, Math.floor(Number(opts.minCount) || FEEDBACK_REWORK_MIN_COUNT));
  const collected = collectFeedbackReworks(db, opts);
  const windowDays = collected.windowDays;
  const result: SignalScanResult = { windowDays, minCount, counts: [], created: [], skipped: [] };
  if (!collected.readOk) {
    result.skipped.push({ kind: 'feedback_rework', key: '', reason: 'read_failed', count: 0 });
    return result;
  }
  result.counts = collected.candidates.map((c) => ({ kind: 'feedback_rework' as const, key: c.key, count: c.count }));
  const existingRules = new Set(readSelfEvolveRules(db));
  for (const c of collected.candidates) {
    if (c.count < minCount) { result.skipped.push({ kind: 'feedback_rework', key: c.key, reason: 'below_threshold', count: c.count }); continue; }
    const keyHash = signalKeyHash(c.key);
    const target = `self_rules.feedback_rework_${keyHash}`;
    const text = c.via === 'task' ? FEEDBACK_REWORK_RULE_TEMPLATES.task(c.taskTitle || c.taskId8) : FEEDBACK_REWORK_RULE_TEMPLATES.im();
    const dedupe = proposalDedupeVerdict(db, { kind: 'rule', target, text, evidenceCount: c.count });
    if (dedupe.skip) { result.skipped.push({ kind: 'feedback_rework', key: c.key, reason: dedupe.skip, count: c.count }); continue; }
    if (existingRules.has(text)) { result.skipped.push({ kind: 'feedback_rework', key: c.key, reason: 'rule_exists', count: c.count }); continue; }
    const signalLabel = c.via === 'task' ? `任务「${(c.taskTitle || c.taskId8).slice(0, 40)}」被用户反复打回` : `用户在 IM 反复表达同一不满`;
    const rec = recordProposal(db, {
      kind: 'rule', target,
      payload: {
        text,
        via: c.via,
        taskId8: c.taskId8,
        taskTitle: c.taskTitle.slice(0, 80),
        imSample: c.imSample.slice(0, 120),
        windowDays,
        evidenceCount: c.count,
        signal: 'feedback_rework',
        // 证据可引用（S5 判据 3 实测落点）：evidence = 反馈记忆 id 数组——
        // 每一个 id 都可 `SELECT content, context_json FROM wa_memories WHERE id = ?` 回查，
        // 记忆行的 context_json.evidence.file_path（feedback:<源行键）再回查事件/IM 源行。
        evidence: c.feedbackIds,
        ...ruleLedgerOf(signalLabel, target, c.count),
      },
      source: 'feedback_ingest',
      counterEvidence: ruleCounterEvidenceOf(`反省记忆里${signalLabel}（feedback_reflection×negative）`, c.count),
      requireCounter: true,
      verifyCmds: DEFAULT_SELF_EVOLVE_VERIFY_CMDS,
      note: `近 ${windowDays} 天${signalLabel} ${c.count} 次（证据：${c.feedbackIds.length} 条反省记忆可回查）——用户打回是对既有做法的否定（反题），立规修正；批准后才生效。`,
    });
    if (!rec.ok) { result.skipped.push({ kind: 'feedback_rework', key: c.key, reason: 'write_failed', count: c.count }); continue; }
    result.created.push({ kind: 'feedback_rework', key: c.key, proposalId: rec.id });
    existingRules.add(text);
  }
  return result;
}

// ─────────────────────────────────────────────────────────────────────────────
// zx_20261218_12 S2「零回执自省」：⑪ 号确定性生产者 ——「久无回执」（只产待办，不改权重）
//
// 病根：`wa_memory_feedback` 实查 0 行 —— 注入天天在发生，回执维度却从未被喂过一口；
//   没有一条确定性信号把「注入了很多、却一条回执都没有」这件事摆到人的待办面上。
//
// 口径（方案 §5.2#3）：
//   · 阈值放 `wa_settings`（键名只在本文件定义一次 = 一处真源；缺省 7 天注入 ≥ 100 且回执 = 0）；
//   · 近窗口内 `wa_context_injections` 的 `source='memory'` 行数 ≥ 阈值 且 同窗 `wa_memory_feedback` = 0
//     ⇒ 产**一条**既有知识待办（`wa_self_evolve_proposals` 的 pending，走 `knowledge.changed` →
//     `approval.needed` 类；不新增事件类别）；
//   · 去重键 = `ISO 自然周`（`2026_w51` 这一形）—— 同周再扫不重复产，次周仍零回执可再提醒一次；
//   · 有回执 ⇒ 不产；注入未到阈值 ⇒ 不产；旧库缺表 ⇒ `readOk:false`、**不抛、不产待办**；
//   · **不自动改任何权重**：只产 pending，人工批准与否都不碰记忆强度/注入/降权判据。
// ─────────────────────────────────────────────────────────────────────────────

/** 阈值键名（`wa_settings.key`）——**一处真源**：页面 / rr 只引这里，不手抄字面量。 */
export const ZERO_FEEDBACK_MIN_INJECTIONS_KEY = 'self_evolve.zero_feedback_min_injections';
/** 观察窗（天）键名——同上，一处真源。 */
export const ZERO_FEEDBACK_WINDOW_DAYS_KEY = 'self_evolve.zero_feedback_window_days';

/** 缺省阈值：近 7 天注入 ≥ 100 次（方案 §5.2#3）。 */
export const ZERO_FEEDBACK_DEFAULT_MIN_INJECTIONS = 100;
/** 缺省观察窗（天）。 */
export const ZERO_FEEDBACK_DEFAULT_WINDOW_DAYS = 7;

/** 零回执待办的规则文本（**固定**，不含计数——文本一变，既有的 `rule_exists` 去重就失效）。 */
export const ZERO_FEEDBACK_RULE_TEXT =
  '记忆注入量已过阈值却长期零回执——任务收口时按两键（帮上了 / 误导了）给本次注入的记忆一句回执，别让回执维度空转。';

export type ZeroFeedbackSkipReason =
  | 'below_threshold' | 'has_feedback' | 'pending_exists' | 'already_proposed' | 'rule_exists' | 'write_failed' | 'read_failed'
  | 'terminal_exists' | 'evidence_not_new';

export interface ZeroFeedbackScanResult {
  windowDays: number;
  minInjections: number;
  /** 近 `windowDays` 天 `source='memory'` 的注入次数。 */
  injections: number;
  /** 同一窗口内的回执行数（> 0 ⇒ 不产）。 */
  feedbacks: number;
  /** ISO 自然周键（`2026-W51`）——去重键的口径来源。 */
  weekKey: string;
  /** 两张账是否都读到了（旧库缺表 ⇒ false；此时不抛也不产）。 */
  readOk: boolean;
  created: Array<{ key: string; proposalId: string }>;
  skipped: Array<{ key: string; reason: ZeroFeedbackSkipReason; count: number }>;
}

/** 读一个正整数设置（缺键 / 非数 / ≤0 ⇒ 用缺省；缺表等异常同样回落缺省，不抛）。 */
function readPositiveSetting(db: Database.Database, key: string, fallback: number): number {
  try {
    const row = db.prepare('SELECT value FROM wa_settings WHERE key = ?').get(key) as { value?: unknown } | undefined;
    const raw = String(row?.value ?? '').trim();
    if (!raw) return fallback;
    const n = Number(raw);
    return Number.isFinite(n) && n > 0 ? Math.floor(n) : fallback;
  } catch {
    return fallback;
  }
}

/**
 * ISO-8601 自然周键（UTC）：`YYYY-Www`（如 `2026-W51`）。
 * 纯函数（注入时钟即可定周）——同周去重的**唯一**键源，界面与 rr 都只认它。
 */
export function isoWeekKeyOf(ms: number): string {
  const d = new Date(Number.isFinite(ms) ? ms : Date.now());
  const utc = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
  const day = utc.getUTCDay() || 7; // 周一 = 1 … 周日 = 7
  utc.setUTCDate(utc.getUTCDate() + 4 - day); // 挪到本周周四（ISO 周归属的周四）
  const yearStart = new Date(Date.UTC(utc.getUTCFullYear(), 0, 1));
  const week = Math.ceil(((utc.getTime() - yearStart.getTime()) / 86_400_000 + 1) / 7);
  return `${utc.getUTCFullYear()}-W${String(week).padStart(2, '0')}`;
}

/**
 * 生产者⑪：**久无回执 → 一条既有知识待办**（确定性、零 LLM）。
 *
 * 只产 `pending`（`kind: 'rule'`，target 在 `self_rules.` 命名空间，过 `assertProposalTargetAllowed`），
 * 带合格反例（`grep:` 前缀）与台账三字段；`payload` 记下窗口 / 注入数 / 周键以便逐项回查。
 * 去重：同自然周 target 已有 pending ⇒ `pending_exists`；规则文本已生效 ⇒ `rule_exists`。
 */
export function detectZeroFeedback(db: Database.Database, opts: SignalScanOpts = {}): ZeroFeedbackScanResult {
  const now = Number.isFinite(Number(opts.now)) ? Number(opts.now) : Date.now();
  const windowDays = Math.max(
    1,
    Math.floor(Number(opts.windowDays) || readPositiveSetting(db, ZERO_FEEDBACK_WINDOW_DAYS_KEY, ZERO_FEEDBACK_DEFAULT_WINDOW_DAYS)),
  );
  const minInjections = Math.max(
    1,
    Math.floor(Number(opts.minCount) || readPositiveSetting(db, ZERO_FEEDBACK_MIN_INJECTIONS_KEY, ZERO_FEEDBACK_DEFAULT_MIN_INJECTIONS)),
  );
  const weekKey = isoWeekKeyOf(now);
  const since = utcSqlText(now - windowDays * 24 * 60 * 60 * 1000);
  const result: ZeroFeedbackScanResult = {
    windowDays, minInjections, injections: 0, feedbacks: 0, weekKey, readOk: false, created: [], skipped: [],
  };

  // ① 两张账都读：注入账（`source='memory'`）与回执账。任一张读不到 ⇒ 如实 read_failed（不抛、不产）。
  try {
    const inj = db.prepare(
      "SELECT COUNT(*) AS n FROM wa_context_injections WHERE source = 'memory' AND datetime(created_at) >= datetime(?)",
    ).get(since) as { n?: unknown } | undefined;
    result.injections = Number(inj?.n) || 0;
    const fb = db.prepare(
      'SELECT COUNT(*) AS n FROM wa_memory_feedback WHERE datetime(created_at) >= datetime(?)',
    ).get(since) as { n?: unknown } | undefined;
    result.feedbacks = Number(fb?.n) || 0;
    result.readOk = true;
  } catch {
    result.skipped.push({ key: weekKey, reason: 'read_failed', count: 0 });
    return result;
  }

  if (result.feedbacks > 0) {
    result.skipped.push({ key: weekKey, reason: 'has_feedback', count: result.feedbacks });
    return result;
  }
  if (result.injections < minInjections) {
    result.skipped.push({ key: weekKey, reason: 'below_threshold', count: result.injections });
    return result;
  }

  const target = `self_rules.zero_feedback_${weekKey.replace(/-/g, '_').toLowerCase()}`;
  const dedupe = proposalDedupeVerdict(db, { kind: 'rule', target, text: ZERO_FEEDBACK_RULE_TEXT, evidenceCount: result.injections });
  if (dedupe.skip === 'pending_exists') {
    result.skipped.push({ key: weekKey, reason: 'pending_exists', count: result.injections });
    return result;
  }
  // zx_20261218_13 B7（M-26）：同周提案若被拒绝/隔离/回滚（非 pending），同周不再重发（「同自然周只提醒一次」）。
  if (hasAnyProposalFor(db, target)) {
    result.skipped.push({ key: weekKey, reason: 'already_proposed', count: result.injections });
    return result;
  }
  if (dedupe.skip) {
    result.skipped.push({ key: weekKey, reason: dedupe.skip, count: result.injections });
    return result;
  }
  if (readSelfEvolveRules(db).includes(ZERO_FEEDBACK_RULE_TEXT)) {
    result.skipped.push({ key: weekKey, reason: 'rule_exists', count: result.injections });
    return result;
  }

  const signalLabel = `近 ${windowDays} 天注入记忆 ${result.injections} 次却零回执`;
  const rec = recordProposal(db, {
    kind: 'rule',
    target,
    payload: {
      text: ZERO_FEEDBACK_RULE_TEXT,
      signal: 'zero_feedback',
      weekKey,
      windowDays,
      injections: result.injections,
      feedbacks: result.feedbacks,
      evidenceCount: result.injections,
      ...ruleLedgerOf(signalLabel, target, result.injections),
    },
    source: 'memory_feedback_audit',
    counterEvidence: ruleCounterEvidenceOf('记忆注入后仍零回执（wa_memory_feedback 同窗 0 行）', result.injections),
    requireCounter: true,
    verifyCmds: DEFAULT_SELF_EVOLVE_VERIFY_CMDS,
    note: `${signalLabel}（≥ 阈值 ${minInjections}）——回执维度在空转，产一条待办提醒（pending，人工决定）；不自动改任何权重。同自然周（${weekKey}）只提醒一次。`,
  });
  if (!rec.ok) {
    result.skipped.push({ key: weekKey, reason: 'write_failed', count: result.injections });
    return result;
  }
  result.created.push({ key: weekKey, proposalId: rec.id });
  return result;
}

/** 一轮全源扫描的汇总（供作业层一行日志看全「发现 → 提案」半环）。 */
export interface RuleProduceSummary {
  /** 本轮新建的 pending 提案（各源合并；`kind` 保留各源自己的词） */
  created: Array<{ kind: string; key: string; proposalId: string }>;
  /** 每源一行：产了几条 / 跳了几条 / 看到几条信号 / 是否读失败（`null` = 该源读失败不区分，不谎报） */
  perSource: Array<{
    source: string;
    created: number;
    skipped: number;
    observed: number;
    readFailed: boolean | null;
  }>;
}

/**
 * **rule 类全源生产者入口**：一次跑齐 9 个确定性生产者（不含 `skill` 类——它有独立应用器与阈值）。
 *
 * 这里是「发现 → 提案」半环的**唯一汇总口**：作业层只需调它一次、记一行日志，
 * 不必逐个 import（少一处漏接就少一整类信号）。
 *
 * 纪律不变：全部只产 `pending`，一条都不自动应用；读不到证据表的源如实记空，不抛。
 */
export function produceRuleProposalsFromAllSources(
  db: Database.Database,
  opts: SignalScanOpts = {},
): RuleProduceSummary {
  const created: RuleProduceSummary['created'] = [];
  const perSource: RuleProduceSummary['perSource'] = [];

  // ① 工具拒绝（形状与其它源不同：kind 是 deny_kind 字符串，故单独归一）。
  const denial = generateDenialRuleProposals(db, { windowDays: opts.windowDays, minCount: opts.minCount, now: opts.now });
  created.push(...denial.created.map((c) => ({ kind: 'denial', key: c.kind, proposalId: c.proposalId })));
  perSource.push({
    source: 'denial',
    created: denial.created.length,
    skipped: denial.skipped.length,
    observed: denial.counts.length,
    // 拒绝扫描读失败时返回的是「三空数组」，与「真的没有拒绝」不可区分 ⇒ 不谎报为 true。
    readFailed: null,
  });

  // ②–⑧ 其余七个源形状一致（SignalScanResult）。
  const others: Array<{ source: string; r: SignalScanResult }> = [
    { source: 'acceptance_fail', r: generateAcceptanceFailureProposals(db, opts) },
    { source: 'quality_low', r: generateQualityLowProposals(db, opts) },
    { source: 'pause_reason', r: generatePauseReasonProposals(db, opts) },
    { source: 'principal_contradiction', r: generatePrincipalContradictionProposals(db, opts) },
    { source: 'simplification_finding', r: generateSimplificationFindingProposals(db) },
    { source: 'ask_user_refusal', r: produceAskUserRefusalProposals(db, opts) },
    { source: 'repeated_registration', r: produceRepeatedRegistrationProposals(db, opts) },
    // zx_20261209_1 S5 ⑩：用户反馈打回（反省记忆 → 规则提案，evidence 引反馈记忆 id）。
    { source: 'feedback_rework', r: produceFeedbackRejectionProposals(db, opts) },
  ];
  for (const { source, r } of others) {
    created.push(...r.created.map((c) => ({ kind: c.kind, key: c.key, proposalId: c.proposalId })));
    perSource.push({
      source,
      created: r.created.length,
      skipped: r.skipped.length,
      observed: r.counts.length,
      readFailed: r.skipped.some((s) => s.reason === 'read_failed'),
    });
  }

  // ⑪ zx_20261218_12 S2：久无回执（近 N 天注入 ≥ 阈值且回执 0 ⇒ 产一条知识待办；同自然周只提醒一次）。
  //   形状与上面七源不同（`created[].key` 是 ISO 周键、`observed` 是注入次数），单独归一。
  const zero = detectZeroFeedback(db, opts);
  created.push(...zero.created.map((c) => ({ kind: 'zero_feedback', key: c.key, proposalId: c.proposalId })));
  perSource.push({
    source: 'zero_feedback',
    created: zero.created.length,
    skipped: zero.skipped.length,
    observed: zero.injections,
    readFailed: zero.readOk ? false : true,
  });
  return { created, perSource };
}
