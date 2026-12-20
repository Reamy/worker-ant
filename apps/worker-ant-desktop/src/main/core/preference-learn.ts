/**
 * zx_20261220_2 S5：**用户偏好/习惯持续学习**（确定性、零 LLM、零网络；只产 `pending` 候选）。
 *
 * 病根：`preferences:autoExtract` 只在偏好页手动点击才跑；两路信号里第②路依赖
 *   `source='user_instruction'` 语义记忆（真库实查 0 行）；`habitSuggestions` 只出建议不落库。
 *   `wa_user_preferences` 18 条全为 2026-11-29 同一秒写入，之后再无新候选。
 *
 * 本模块是**唯一实现**（IPC `preferences:autoExtract` 与每日作业 `preferences-learn` 同调）：
 *   ① assistant 对话模式（原 5 条正则，保留原口径）；
 *   ② 重复 `user_instruction` 语义记忆（≥2 次）；
 *   ③ 复用 `habitSuggestions(db, userId)` 的四类习惯建议（模型/时段/工具/形态）。
 * 每条候选：`source='auto_extract'`、`status='pending'`、`evidence_json` 带
 *   `{ signal, count, ... }`；同主题（`preferenceTopicKey`）不同取值且已有 `accepted` 偏好 ⇒
 *   标 `conflictsWith=<既有 id>`，**不修改、不退役旧条**。
 * 纪律：同内容（accepted/pending/retired）一律跳过（不复活墓碑）；每轮 ≤5 条；
 *   `preferences.auto_learn=false`（缺省开）直接零读写；不自动采纳、不改注入白名单。
 */
import type Database from 'better-sqlite3';
import { readBoolSetting } from './settings-bool.js';
import { MEM_LIVE_SQL } from './memory-lifecycle.js';
import { habitSuggestions } from './user-habits.js';
import { preferenceTopicKey } from './preference-evidence-view.js';
export { preferenceTopicKey } from './preference-evidence-view.js';
import {
  createUserPreference,
  contentKeyOf,
  listUserPreferences,
  normalizePreferenceContent,
  type UserPreferenceRow,
} from './user-preferences-store.js';

/** 设置键：自动学习开关（缺省开；显式 false/0 关）。 */
export const PREFERENCE_AUTO_LEARN_SETTING_KEY = 'preferences.auto_learn';
/** 单轮最多落多少条候选（防一次刷满待确认区）。 */
export const PREFERENCE_LEARN_MAX_PER_RUN = 5;
/** assistant 对话扫描上限（与原实现一致）。 */
export const PREFERENCE_LEARN_CONV_LIMIT = 100;

/** assistant 对话里的「偏好/习惯」句式（与原实现逐字一致，唯一一份）。 */
export const PREFERENCE_ASSISTANT_PATTERNS: readonly RegExp[] = [
  /用户偏好[：:]\s*(.+)/g,
  /偏好[：:]\s*(.+)/g,
  /习惯[：:]\s*(.+)/g,
  /用户.*喜欢\s*(.+)/g,
  /用户.*倾向于\s*(.+)/g,
];

export interface PreferenceLearnDb {
  prepare(sql: string): {
    all(...args: unknown[]): unknown[];
    get(...args: unknown[]): unknown;
    run?(...args: unknown[]): unknown;
  };
}

export interface PreferenceCandidate {
  content: string;
  evidence: Record<string, unknown>;
}

export interface PreferenceLearnResult {
  created: number;
  skipped: number;
  /** 本轮新建的候选中，与既有 accepted 偏好同主题冲突的条数。 */
  conflicts: number;
  createdIds: string[];
}

export interface PreferenceLearnInput {
  userId: string;
  /** 注入时钟（rr 用；缺省当前时刻）。 */
  nowMs?: number;
  /** 单轮上限覆盖（缺省 `PREFERENCE_LEARN_MAX_PER_RUN`）。 */
  maxCandidates?: number;
}

/** 从 habitSuggestions 的 evidence 文案里取「命中样本数」；解析不出 ⇒ null（不编 0）。 */
export function habitEvidenceCount(evidence: string): number | null {
  const s = String(evidence ?? '');
  const m = /(\d+)\s*个[^中]*中\s*(\d+)\s*个/.exec(s);
  if (m?.[2]) {
    const n = Number(m[2]);
    if (Number.isFinite(n) && n >= 0) return Math.floor(n);
  }
  const m2 = /(?:共使用|使用)\s*(\d+)\s*次/.exec(s);
  if (m2?.[1]) {
    const n = Number(m2[1]);
    if (Number.isFinite(n) && n >= 0) return Math.floor(n);
  }
  return null;
}

/** ① assistant 对话句式候选。 */
export function collectAssistantPatternCandidates(db: PreferenceLearnDb): PreferenceCandidate[] {
  let convs: Array<{ content?: unknown; task_id?: unknown }>;
  try {
    convs = db.prepare(
      "SELECT tc.content, tc.task_id FROM wa_task_conversations tc JOIN wa_tasks t ON tc.task_id = t.id " +
      "WHERE t.status = 'completed' AND tc.role = 'assistant' ORDER BY tc.created_at DESC LIMIT " + PREFERENCE_LEARN_CONV_LIMIT,
    ).all() as typeof convs;
  } catch {
    return [];
  }
  const out: PreferenceCandidate[] = [];
  for (const conv of convs) {
    const contentRaw = String(conv.content ?? '');
    const taskId = String(conv.task_id ?? '');
    for (const pattern of PREFERENCE_ASSISTANT_PATTERNS) {
      for (const match of contentRaw.matchAll(pattern)) {
        const content = normalizePreferenceContent(String(match[1] ?? '').slice(0, 200));
        if (content.length < 5) continue;
        out.push({
          content,
          evidence: { signal: 'assistant_pattern', count: 1, task_id: taskId, snippet: contentRaw.slice(0, 80) },
        });
      }
    }
  }
  return out;
}

/** ② 重复 `user_instruction` 语义记忆候选（≥2 次）。 */
export function collectRepeatedInstructionCandidates(db: PreferenceLearnDb, userId: string): PreferenceCandidate[] {
  let rows: Array<{ content?: unknown }>;
  try {
    rows = db.prepare(
      `SELECT content FROM wa_memories
        WHERE user_id = ? AND memory_type = 'semantic' AND project_id IS NULL
          AND source = 'user_instruction' AND ${MEM_LIVE_SQL}`,
    ).all(userId) as typeof rows;
  } catch {
    return [];
  }
  const counts = new Map<string, { raw: string; n: number }>();
  for (const row of rows) {
    const raw = String(row.content ?? '').trim();
    const key = normalizePreferenceContent(raw);
    if (!key) continue;
    const cur = counts.get(key) ?? { raw, n: 0 };
    cur.n += 1;
    counts.set(key, cur);
  }
  const out: PreferenceCandidate[] = [];
  for (const { raw, n } of counts.values()) {
    if (n < 2) continue;
    const content = normalizePreferenceContent(raw);
    if (!content) continue;
    out.push({ content, evidence: { signal: 'repeated_instruction', count: n, repeats: n, from: 'user_instructions' } });
  }
  return out;
}

/** ③ 习惯建议（复用 `habitSuggestions` 唯一派生；不改其口径）。 */
export function collectHabitCandidates(db: PreferenceLearnDb, userId: string): PreferenceCandidate[] {
  let habits: ReturnType<typeof habitSuggestions>;
  try {
    habits = habitSuggestions(db as never, userId);
  } catch {
    return [];
  }
  const out: PreferenceCandidate[] = [];
  for (const h of habits) {
    const content = normalizePreferenceContent(h.suggestedPreference);
    if (!content) continue;
    const count = habitEvidenceCount(h.evidence);
    out.push({
      content,
      evidence: {
        signal: 'habit',
        count,
        habitId: h.id,
        habitKind: h.kind,
        confidence: h.confidence,
        habitEvidence: h.evidence,
      },
    });
  }
  return out;
}

/** 汇集三类确定性候选（只读；顺序固定：assistant → repeated_instruction → habit）。 */
export function collectPreferenceCandidates(db: PreferenceLearnDb, userId: string): PreferenceCandidate[] {
  return [
    ...collectAssistantPatternCandidates(db),
    ...collectRepeatedInstructionCandidates(db, userId),
    ...collectHabitCandidates(db, userId),
  ];
}

/**
 * 学习并落**候选**（永远只写 `pending`）。
 * 开关 `preferences.auto_learn` 显式关闭 ⇒ 直接空结果（不读不写）。
 */
export function learnPreferenceCandidates(db: PreferenceLearnDb, input: PreferenceLearnInput): PreferenceLearnResult {
  const result: PreferenceLearnResult = { created: 0, skipped: 0, conflicts: 0, createdIds: [] };
  const userId = String(input?.userId ?? '').trim();
  if (!userId) return result;
  if (!readBoolSetting(db as never, PREFERENCE_AUTO_LEARN_SETTING_KEY)) return result;
  const max = Math.max(1, Math.floor(Number(input.maxCandidates) || PREFERENCE_LEARN_MAX_PER_RUN));

  let existing: UserPreferenceRow[];
  try {
    existing = listUserPreferences(db as never, userId, ['accepted', 'pending', 'retired']);
  } catch {
    return result;
  }
  const keys = new Set(existing.map((r) => contentKeyOf(r.content)));
  const acceptedByTopic = new Map<string, UserPreferenceRow>();
  for (const r of existing) {
    if (r.status !== 'accepted') continue;
    const topic = preferenceTopicKey(r.content);
    if (topic && !acceptedByTopic.has(topic)) acceptedByTopic.set(topic, r);
  }

  const candidates = collectPreferenceCandidates(db, userId);
  for (const cand of candidates) {
    if (result.created >= max) break;
    const content = normalizePreferenceContent(cand.content);
    if (!content) continue;
    const key = contentKeyOf(content);
    if (keys.has(key)) { result.skipped += 1; continue; }
    const topic = preferenceTopicKey(content);
    const conflict = topic ? acceptedByTopic.get(topic) : undefined;
    const conflictsWith = conflict && contentKeyOf(conflict.content) !== key ? conflict.id : undefined;
    const evidence: Record<string, unknown> = { ...cand.evidence, ...(conflictsWith ? { conflictsWith } : {}) };
    const res = createUserPreference(db as never, {
      userId,
      content,
      source: 'auto_extract',
      status: 'pending',
      evidence,
    });
    if (res.created && res.row) {
      result.created += 1;
      result.createdIds.push(res.row.id);
      keys.add(key);
      if (conflictsWith) result.conflicts += 1;
    } else {
      result.skipped += 1;
    }
  }
  return result;
}
