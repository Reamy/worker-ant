/**
 * zx_20261220_2 S6：**用户偏好证据与冲突的纯视图函数**（零 electron / 零 IO；renderer 与 main 同引）。
 *
 * · 来源标签唯一一份（`PREFERENCE_SOURCE_LABEL`）——页面不再留第二份会漂的映射；
 * · `preferenceEvidenceSummary` 把 `evidence_json` 解析成一行人话（解析不出只出来源、不编次数）；
 * · `preferenceTopicKey` 与 `preferenceConflictSummary` 识别「同主题、不同取值」的冲突
 *   （启发式：只认「主题：取值」句式，解析不出主题不猜）。
 */
export const PREFERENCE_SOURCE_LABEL: Record<string, string> = {
  user_instruction: 'Agent记录',
  user_manual: '手动添加',
  auto_extract: '自动提取',
  user_correction: '用户修正',
  agent_execution: '任务执行',
  user_onboarding: '引导采集',
};

const EVIDENCE_SIGNAL_LABEL: Record<string, string> = {
  assistant_pattern: '对话句式',
  repeated_instruction: '重复指令',
  habit: '习惯建议',
};

function normText(raw: unknown): string {
  return String(raw ?? '').trim().replace(/\s+/g, ' ');
}

/** 偏好主题键：从「主题：取值」句式里抽出主题短语（归一化，2–30 字）；解析不出 ⇒ `''`（不猜）。 */
export function preferenceTopicKey(content: string): string {
  const s = normText(content);
  if (!s) return '';
  const m = /^(.{2,80}?)[：:]/.exec(s);
  if (!m) return '';
  let topic = m[1]!.trim();
  topic = topic.replace(/^用户偏好/, '').trim();
  topic = topic.replace(/^你的?/, '').trim();
  topic = topic.replace(/^(?:主要|通常|一般|常用|偏好|喜欢|使用的?|偏好的?|常用的?)+/g, '').trim();
  topic = topic.replace(/^的/, '').replace(/是$/, '').trim();
  if (topic.length < 2 || topic.length > 30) return '';
  return topic;
}

function parseEvidence(input: { evidence?: unknown; evidence_json?: unknown }): Record<string, unknown> {
  if (input.evidence && typeof input.evidence === 'object' && !Array.isArray(input.evidence)) {
    return input.evidence as Record<string, unknown>;
  }
  const raw = input.evidence_json;
  if (typeof raw !== 'string' || !raw.trim()) return {};
  try {
    const o = JSON.parse(raw);
    return o && typeof o === 'object' && !Array.isArray(o) ? (o as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

export interface PreferenceEvidenceRowLike {
  source?: unknown;
  evidence?: unknown;
  evidence_json?: unknown;
}

/** 证据细节（不含来源标签；非自动提取/无证据 ⇒ 空串，界面已有来源 chip 时不重复渲染）。 */
export function preferenceEvidenceDetail(row: PreferenceEvidenceRowLike): string {
  const source = String(row.source ?? '').trim();
  if (source !== 'auto_extract') return '';
  const ev = parseEvidence(row);
  const parts: string[] = [];
  const signalRaw = typeof ev.signal === 'string' ? ev.signal.trim() : '';
  const signal = signalRaw ? (EVIDENCE_SIGNAL_LABEL[signalRaw] ?? signalRaw) : '';
  const countNum = Number(ev.count);
  const count = Number.isFinite(countNum) && countNum >= 0 ? Math.floor(countNum) : null;
  if (signal) parts.push(`证据：${signal}${count !== null ? ` ×${count}` : ''}`);
  if (typeof ev.conflictsWith === 'string' && ev.conflictsWith.trim()) parts.push('与已生效偏好冲突');
  return parts.join(' · ');
}

/** 一行证据摘要（自动提取带信号/次数/冲突；其余来源只出来源标签）。 */
export function preferenceEvidenceSummary(row: PreferenceEvidenceRowLike): string {
  const source = String(row.source ?? '').trim();
  const label = PREFERENCE_SOURCE_LABEL[source] ?? source;
  const detail = preferenceEvidenceDetail(row);
  return [label, detail].filter(Boolean).join(' · ');
}

export interface PreferenceConflictRowLike {
  id?: string;
  content?: string;
  status?: string;
}

function clip(s: string, max: number): string {
  return s.length <= max ? s : `${s.slice(0, max)}…`;
}

/**
 * 返回冲突摘要（`''` = 无冲突）：偏好候选/已生效条目与同主题、不同取值的**另一条已生效**偏好。
 * 只认同主题（`preferenceTopicKey` 非空且相等）且正文不同；同文不误报。
 */
export function preferenceConflictSummary(
  row: PreferenceConflictRowLike,
  all: readonly PreferenceConflictRowLike[],
): string {
  const id = String(row.id ?? '');
  const content = normText(row.content);
  const topic = preferenceTopicKey(content);
  if (!topic) return '';
  const status = String(row.status ?? 'accepted');
  if (status !== 'accepted' && status !== 'pending') return '';
  for (const other of all) {
    if (!other || String(other.id ?? '') === id) continue;
    if (String(other.status ?? 'accepted') !== 'accepted') continue;
    const otherContent = normText(other.content);
    if (!otherContent || otherContent === content) continue;
    if (preferenceTopicKey(otherContent) !== topic) continue;
    return `与已生效偏好冲突：「${clip(otherContent, 40)}」`;
  }
  return '';
}
