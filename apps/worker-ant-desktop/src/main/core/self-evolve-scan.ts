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
 * ⚠ `target = self_rules.<kind>`（非源码树，过 `assertProposalTargetAllowed`）；`skill` 类**不产出**（无应用器）。
 * ⚠ 零 electron / 零网络 / 零 LLM：rr 拿内存库可直跑真实现。
 */
import type Database from 'better-sqlite3';
import { DEFAULT_SELF_EVOLVE_VERIFY_CMDS, hasPendingProposalFor, readSelfEvolveRules, recordProposal } from './self-evolve.js';
// RSI-1：质量分带阈值取**一处真源**（`quality-gate.ts` 零依赖，执行期与自省同尺）。
import { QUALITY_BANDS as QUALITY_MID_SRC } from './quality-gate.js';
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

export type DenialSkipReason = 'below_threshold' | 'pending_exists' | 'rule_exists' | 'no_template' | 'write_failed';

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
    if (hasPendingProposalFor(db, target)) { result.skipped.push({ kind, reason: 'pending_exists', count }); continue; }
    if (existingRules.has(text)) { result.skipped.push({ kind, reason: 'rule_exists', count }); continue; }
    const rec = recordProposal(db, {
      kind: 'rule',
      target,
      payload: { text, denyKind: kind, windowDays, evidenceCount: count },
      source: 'denial_audit',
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

export type SignalKind = 'acceptance_fail' | 'quality_low' | 'skill' | 'pause_reason' | 'principal_contradiction' | 'simplification_finding';
export type SignalSkipReason = 'below_threshold' | 'pending_exists' | 'rule_exists' | 'write_failed' | 'read_failed' | 'limit_exceeded' | 'no_template';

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
    if (hasPendingProposalFor(db, target)) { result.skipped.push({ kind: 'acceptance_fail', key, reason: 'pending_exists', count }); continue; }
    if (existingRules.has(text)) { result.skipped.push({ kind: 'acceptance_fail', key, reason: 'rule_exists', count }); continue; }
    const rec = recordProposal(db, {
      kind: 'rule', target,
      payload: { text, criterion: key, windowDays, evidenceCount: count, signal: 'acceptance_fail' },
      source: 'acceptance_audit',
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
  if (hasPendingProposalFor(db, target)) { result.skipped.push({ kind: 'quality_low', key: 'quality', reason: 'pending_exists', count }); return result; }
  if (new Set(readSelfEvolveRules(db)).has(text)) { result.skipped.push({ kind: 'quality_low', key: 'quality', reason: 'rule_exists', count }); return result; }
  const rec = recordProposal(db, {
    kind: 'rule', target,
    payload: { text, band, windowDays, evidenceCount: count, signal: 'quality_low' },
    source: 'quality_audit',
    requireCounter: true,
    verifyCmds: DEFAULT_SELF_EVOLVE_VERIFY_CMDS,
    note: `近 ${windowDays} 天有 ${count} 次收口质量分低于 ${band}——建议写成收口自检规则；批准后才生效。`,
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
    if (hasPendingProposalFor(db, target)) {
      result.skipped.push({ kind: 'skill', key, reason: 'pending_exists', count: 1 });
      continue;
    }
    if (created >= limit) {
      result.skipped.push({ kind: 'skill', key, reason: 'limit_exceeded', count: 1 });
      continue;
    }
    const name = l.content.replace(/\s+/g, ' ').slice(0, 40);
    const rec = recordProposal(db, {
      kind: 'skill',
      target,
      payload: { name, text: l.content, positionId: l.positionId, lessonId: l.lessonId },
      source: 'skill_promotion',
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
    if (hasPendingProposalFor(db, target)) { result.skipped.push({ kind: 'pause_reason', key: reason, reason: 'pending_exists', count }); continue; }
    if (existingRules.has(text)) { result.skipped.push({ kind: 'pause_reason', key: reason, reason: 'rule_exists', count }); continue; }
    const rec = recordProposal(db, {
      kind: 'rule', target,
      payload: { text, pauseReason: reason, windowDays, evidenceCount: count, signal: 'pause_reason' },
      source: 'pause_audit',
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
    if (hasPendingProposalFor(db, target)) { result.skipped.push({ kind: 'principal_contradiction', key: signalKeyHash(text), reason: 'pending_exists', count }); continue; }
    if (existingRules.has(ruleText)) { result.skipped.push({ kind: 'principal_contradiction', key: signalKeyHash(text), reason: 'rule_exists', count }); continue; }
    const rec = recordProposal(db, {
      kind: 'rule', target,
      payload: { text: ruleText, contradiction: text, windowDays, evidenceCount: count, signal: 'principal_contradiction' },
      source: 'contradiction_audit',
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
    if (hasPendingProposalFor(db, target)) { result.skipped.push({ kind: 'simplification_finding', key: signalKeyHash(key), reason: 'pending_exists', count: 1 }); continue; }
    if (existingRules.has(ruleText)) { result.skipped.push({ kind: 'simplification_finding', key: signalKeyHash(key), reason: 'rule_exists', count: 1 }); continue; }
    const rec = recordProposal(db, {
      kind: 'rule', target,
      payload: { text: ruleText, findingType: type, location, severity, signal: 'simplification_finding' },
      source: 'simplification_audit',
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
