/**
 * zx_20261122_3 M1「契」（维特根斯坦·意义即使用 / 道德经·少则得 / 管子·度量衡）:
 *   **项目知识随任务跨机**的契约层——出站怎么挑、接收端怎么洗、双方共用哪把尺。
 *
 * 病根：多机协同是团队版旗舰，但知识只在本机。项目知识册明文“不外流”，派单只带
 *   `dispatch_position`（岗位名+说明+规范）与 `upstream`（前置摘要）；远端在一张白纸上跑，
 *   本地已经蒸馏好的 ≤5 张卡（坑/验收/配方）一张也带不过去。
 *
 * 本模块只做**纯契约**（零 electron / 零网络 / 零 LLM）：
 *   · 出站：从**本机已 active 的卡**里按任务形态/关键词挑 ≤5 张（复用 `selectKnowledgeCardsForInject`
 *     同一把尺），并把项目目录与 home 做确定性脱敏；
 *   · 接收端：**不信任发送端**，逐张白名单校验、单卡 60 / 总量 150 token，超限整张丢弃；
 *   · 门闸：Team 档 + 每项目显式开关（缺省关），关永远允许（撤销不挂闸）。
 *
 * ⚠ 只搬“卡”（已蒸馏、已批准、单行 ≤60 token），不搬项目正文、路径、凭据；
 *   脱敏只做两项确定性替换（项目 `working_dir` / 用户 home），不猜其它路径。
 * ⚠ 无卡 / 未开 / 档位锁 ⇒ 返回空数组；调用方据此**不写** `knowledge` 键（旧载荷逐字节不变）。
 */

import os from 'node:os';
import { randomUUID } from 'node:crypto';
import type { LicenseSettingDb, ResolveLicenseOpts } from './license.js';
import { teamFeatureRefusal, TEAM_FEATURE_LABEL } from './team-gate.js';
import {
  CARD_INJECT_MAX_ITEMS,
  CARD_INJECT_MAX_TOKENS,
  KNOWLEDGE_CARD_KINDS,
  KNOWLEDGE_CARD_KIND_LABEL,
  cardOutcomeStats,
  clampCardText,
  listActiveKnowledgeCards,
  selectKnowledgeCardsForInject,
  type KnowledgeCardKind,
} from './knowledge-cards.js';
import { classifyArchetypeKeyword } from './task-archetype.js';
import { estimateTokensFromChars } from './token-estimate.js';
import { INJECTION_SOURCE } from './injection-sources.js';

/** Team 能力键：项目知识随任务跨机。 */
export const KNOWLEDGE_TRAVEL_FEATURE = 'cross_node_knowledge' as const;

/** 派单载荷键（线上）——与既有 `position/upstream` 同层级，旧对端忽略未知键。 */
export const DISPATCH_KNOWLEDGE_PAYLOAD_KEY = 'knowledge' as const;
/** 接收端上下文键（落 `context_json`，读者＝`exec-context` 的随单知识块）。 */
export const DISPATCH_KNOWLEDGE_CONTEXT_KEY = 'dispatch_knowledge' as const;
/** 随单知识的来源节点（仅当真有卡时写；界面据此说「来自对端」）。 */
export const DISPATCH_KNOWLEDGE_FROM_KEY = 'dispatch_knowledge_from' as const;

/** 出站注入账来源（`wa_context_injections.source`）。 */
export const KNOWLEDGE_TRAVEL_SOURCE = 'dispatch_knowledge' as const;

/** 与本地注入同一把尺：≤5 张、≤150 token、单卡 ≤60。 */
export const DISPATCH_KNOWLEDGE_MAX_ITEMS = CARD_INJECT_MAX_ITEMS;
export const DISPATCH_KNOWLEDGE_MAX_TOKENS = CARD_INJECT_MAX_TOKENS;

/** 线上形态：只两个字段，不带上本机卡 id（对端没有那张卡，id 只会成为第二份事实）。 */
export interface DispatchKnowledgeCard {
  kind: KnowledgeCardKind;
  text: string;
}

/** 门闸三态（供派单、预览、界面同引）。 */
export interface KnowledgeTravelGate {
  teamUnlocked: boolean;
  /** 锁定时的如实拒因（人话，直接上屏）；解锁时为 null。 */
  teamReason: string | null;
  projectEnabled: boolean;
  /** 项目开关读不到（旧库/坏行）——此时按“关”处置，但如实告知。 */
  projectReadable: boolean;
  carryable: boolean;
  reason: 'ok' | 'no-project' | 'team-locked' | 'project-off' | 'unreadable';
}

type ReadDb = {
  prepare(sql: string): { all(...args: unknown[]): unknown; get(...args: unknown[]): unknown };
};

interface TaskRow {
  title?: unknown;
  description?: unknown;
  project_id?: unknown;
  context_json?: unknown;
}

function taskRowOf(db: ReadDb, taskId: string): TaskRow | null {
  try {
    const row = db.prepare('SELECT title, description, project_id, context_json FROM wa_tasks WHERE id = ?').get(taskId) as
      | TaskRow
      | undefined;
    return row ?? null;
  } catch {
    return null;
  }
}

/** 项目开关读取（缺列/坏库 ⇒ `readable:false`，按关处置但不冒充“用户关了”）。 */
export function readProjectTravelEnabled(db: ReadDb, projectId: string): { enabled: boolean; readable: boolean } {
  const pid = String(projectId ?? '');
  if (!pid) return { enabled: false, readable: false };
  try {
    const row = db.prepare('SELECT knowledge_travel FROM wa_projects WHERE id = ?').get(pid) as
      | { knowledge_travel?: unknown }
      | undefined;
    return { enabled: Number(row?.knowledge_travel ?? 0) === 1, readable: row !== undefined };
  } catch {
    return { enabled: false, readable: false };
  }
}

/** 门闸判据（只读；派单、预览、界面同引这一处）。 */
export function resolveKnowledgeTravel(
  db: LicenseSettingDb & ReadDb,
  projectId: string,
  opts: ResolveLicenseOpts = {},
): KnowledgeTravelGate {
  const pid = String(projectId ?? '');
  const teamReason = teamFeatureRefusal(db, KNOWLEDGE_TRAVEL_FEATURE, opts);
  const teamUnlocked = teamReason === null;
  const proj = readProjectTravelEnabled(db, pid);
  const base = {
    teamUnlocked,
    teamReason,
    projectEnabled: proj.enabled,
    projectReadable: proj.readable,
  };
  if (!pid) return { ...base, carryable: false, reason: 'no-project' };
  if (!teamUnlocked) return { ...base, carryable: false, reason: 'team-locked' };
  if (!proj.readable) return { ...base, carryable: false, reason: 'unreadable' };
  if (!proj.enabled) return { ...base, carryable: false, reason: 'project-off' };
  return { ...base, carryable: true, reason: 'ok' };
}

/**
 * 确定性脱敏：只替换两项已知路径——项目 `working_dir`（→ `<项目目录>`）与用户 home（→ `~`）。
 * 两项都要求长度 ≥3，避免把 `/` 这类短串替换得满目疮痍。不猜其它路径。
 */
export function scrubDispatchText(
  raw: string,
  opts: { homeDir?: string; projectDir?: string } = {},
): string {
  let text = String(raw ?? '');
  const projectDir = String(opts.projectDir ?? '').trim();
  const homeDir = String(opts.homeDir ?? '').trim() || os.homedir();
  if (projectDir.length >= 3) text = text.split(projectDir).join('<项目目录>');
  if (homeDir.length >= 3) text = text.split(homeDir).join('~');
  return text;
}

function workingDirOf(db: ReadDb, projectId: string): string {
  try {
    const row = db.prepare('SELECT working_dir FROM wa_projects WHERE id = ?').get(projectId) as
      | { working_dir?: unknown }
      | undefined;
    return String(row?.working_dir ?? '').trim();
  } catch {
    return '';
  }
}

function archetypeOf(row: TaskRow): string {
  try {
    const ctx = JSON.parse(String(row.context_json ?? '{}')) as Record<string, unknown>;
    const a = typeof ctx.node_archetype === 'string' ? ctx.node_archetype.trim() : '';
    if (a) return a;
  } catch { /* 坏 JSON ⇒ 退回关键词分类 */ }
  return String(classifyArchetypeKeyword(`${String(row.title ?? '')} ${String(row.description ?? '')}`) ?? '');
}

/** 出站注入账的引用（`ref_id` = 本机卡 id；`chars` = 该卡渲染行字数）——只在本机记，不上线。 */
export interface DispatchKnowledgeRef {
  ref_id: string;
  chars: number;
}

/** 选卡结果：线上卡 + 本机记账引用（两者同一次构造，不二次解析猜边界）。 */
export interface DispatchKnowledgeSelection {
  cards: DispatchKnowledgeCard[];
  refs: DispatchKnowledgeRef[];
}

/**
 * 选卡（**不看门闸**——预览要能看到“若开启会发什么”；真发由 `buildDispatchKnowledge` 再过闸）。
 * 返回已脱敏、已按预算裁剪的线上卡与记账引用；无任务/无卡 ⇒ 空。
 */
export function selectDispatchKnowledgeDetailed(
  db: ReadDb,
  taskId: string,
  opts: { homeDir?: string } = {},
): DispatchKnowledgeSelection {
  const row = taskRowOf(db, taskId);
  if (!row) return { cards: [], refs: [] };
  const projectId = String(row.project_id ?? '');
  if (!projectId) return { cards: [], refs: [] };
  let cards;
  try {
    cards = listActiveKnowledgeCards(db, projectId);
  } catch {
    return { cards: [], refs: [] };
  }
  if (cards.length === 0) return { cards: [], refs: [] };
  let stats;
  try {
    stats = cardOutcomeStats(db, projectId);
  } catch {
    stats = undefined;
  }
  const taskText = `${String(row.title ?? '')}\n${String(row.description ?? '')}`;
  const picked = selectKnowledgeCardsForInject(
    cards,
    archetypeOf(row),
    taskText,
    DISPATCH_KNOWLEDGE_MAX_TOKENS,
    stats,
    DISPATCH_KNOWLEDGE_MAX_ITEMS,
  );
  const projectDir = workingDirOf(db, projectId);
  const out: DispatchKnowledgeCard[] = [];
  const refs: DispatchKnowledgeRef[] = [];
  let used = 0;
  const seen = new Set<string>();
  for (const card of picked) {
    const text = scrubDispatchText(card.text, { homeDir: opts.homeDir, projectDir });
    if (!text.trim()) continue;
    const tokens = estimateTokensFromChars(text.length);
    if (tokens > DISPATCH_KNOWLEDGE_MAX_TOKENS) continue;
    if (used + tokens > DISPATCH_KNOWLEDGE_MAX_TOKENS) continue;
    const key = `${card.kind}\u0000${text}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ kind: card.kind, text });
    refs.push({ ref_id: card.id, chars: `- 【${KNOWLEDGE_CARD_KIND_LABEL[card.kind]}】${text}`.length });
    used += tokens;
    if (out.length >= DISPATCH_KNOWLEDGE_MAX_ITEMS) break;
  }
  return { cards: out, refs };
}

/** 只要线上卡（测试/调用方便利）。 */
export function selectDispatchKnowledge(
  db: ReadDb,
  taskId: string,
  opts: { homeDir?: string } = {},
): DispatchKnowledgeCard[] {
  return selectDispatchKnowledgeDetailed(db, taskId, opts).cards;
}

/** 真发用：门闸可带才选卡。门闸不过 ⇒ 空（调用方据此不写载荷键）。 */
export function buildDispatchKnowledgeDetailed(
  db: LicenseSettingDb & ReadDb,
  taskId: string,
  opts: { homeDir?: string; licenseOpts?: ResolveLicenseOpts } = {},
): DispatchKnowledgeSelection {
  const row = taskRowOf(db, taskId);
  if (!row) return { cards: [], refs: [] };
  const projectId = String(row.project_id ?? '');
  const gate = resolveKnowledgeTravel(db, projectId, opts.licenseOpts ?? {});
  if (!gate.carryable) return { cards: [], refs: [] };
  return selectDispatchKnowledgeDetailed(db, taskId, { homeDir: opts.homeDir });
}

/** 只要线上卡（真发/预览便利）。 */
export function buildDispatchKnowledge(
  db: LicenseSettingDb & ReadDb,
  taskId: string,
  opts: { homeDir?: string; licenseOpts?: ResolveLicenseOpts } = {},
): DispatchKnowledgeCard[] {
  return buildDispatchKnowledgeDetailed(db, taskId, opts).cards;
}

/** 预览：门闸 + 若开启会发的卡（同一函数，保证「预览 = 真发」）。 */
export function previewDispatchKnowledge(
  db: LicenseSettingDb & ReadDb,
  taskId: string,
  opts: { homeDir?: string; licenseOpts?: ResolveLicenseOpts } = {},
): { gate: KnowledgeTravelGate; cards: DispatchKnowledgeCard[] } {
  const row = taskRowOf(db, taskId);
  const projectId = String(row?.project_id ?? '');
  const gate = resolveKnowledgeTravel(db, projectId, opts.licenseOpts ?? {});
  return { gate, cards: row ? selectDispatchKnowledge(db, taskId, { homeDir: opts.homeDir }) : [] };
}

/**
 * 出站注入账（本机）：逐卡一行 `source='dispatch_knowledge'`。
 * 唯一键 `(task_id, source, ref_id)` + `INSERT OR IGNORE`——同一任务重复派单/改派不重复计数。
 * 返回值＝**新写入**行数（0→1 的正面计数由此可断言）；写不进去不拦派单。
 */
export function recordDispatchKnowledgeInjections(
  db: { prepare(sql: string): { run(...args: unknown[]): { changes: number } } },
  taskId: string,
  refs: readonly DispatchKnowledgeRef[],
): number {
  if (!taskId) return 0;
  let written = 0;
  try {
    const ins = db.prepare(
      `INSERT OR IGNORE INTO wa_context_injections (id, task_id, source, ref_id, chars, est_tokens, outcome)
       VALUES (?, ?, ?, ?, ?, ?, 'pending')`,
    );
    for (const r of refs) {
      const chars = Math.max(0, Math.floor(r.chars));
      written += ins.run(randomUUID(), taskId, INJECTION_SOURCE.dispatchKnowledge, r.ref_id, chars, estimateTokensFromChars(chars)).changes;
    }
  } catch {
    return written;
  }
  return written;
}

/**
 * 派单口统一挂载（**唯一一跳**，5 个调用点都经 `dispatchNodeRequest`）：
 * 载荷里带本机任务 id 时，按门闸挑卡并挂上 `knowledge`；无卡/未开/档位锁 ⇒ 原载荷逐字节不变。
 * 永不抛——知识构造失败只是“这次没带”，不该拦派单。
 */
export function withDispatchKnowledge(
  db: LicenseSettingDb & ReadDb,
  payload: Record<string, unknown> | undefined,
  opts: { licenseOpts?: ResolveLicenseOpts } = {},
): { payload: Record<string, unknown> | undefined; originTaskId: string; refs: DispatchKnowledgeRef[] } {
  if (!payload) return { payload, originTaskId: '', refs: [] };
  const origin = typeof payload.origin_task_id === 'string' ? payload.origin_task_id.trim() : '';
  if (!origin) return { payload, originTaskId: '', refs: [] };
  try {
    const built = buildDispatchKnowledgeDetailed(db, origin, { licenseOpts: opts.licenseOpts });
    if (built.cards.length === 0) return { payload, originTaskId: origin, refs: [] };
    return { payload: { ...payload, [DISPATCH_KNOWLEDGE_PAYLOAD_KEY]: built.cards }, originTaskId: origin, refs: built.refs };
  } catch {
    return { payload, originTaskId: origin, refs: [] };
  }
}

const KIND_SET = new Set<string>(KNOWLEDGE_CARD_KINDS);

/**
 * 接收端清洗（**不信任发送端**）：只认白名单 kind + 非空单行文本；单卡按同一把尺截到 ≤60 token；
 * 总量 ≤150 token、≤5 张；超预算**整张丢弃**（不截半张）；坏形一律丢弃，不抛。
 */
export function sanitizeDispatchKnowledge(raw: unknown): DispatchKnowledgeCard[] {
  if (!Array.isArray(raw)) return [];
  const out: DispatchKnowledgeCard[] = [];
  const seen = new Set<string>();
  let used = 0;
  for (const item of raw) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const rec = item as Record<string, unknown>;
    const kind = typeof rec.kind === 'string' ? rec.kind.trim() : '';
    if (!KIND_SET.has(kind)) continue;
    if (typeof rec.text !== 'string') continue;
    const text = rec.text.replace(/\s+/g, ' ').trim();
    if (!text) continue;
    const clamped = clampCardText(text);
    if (!clamped.text) continue;
    if (used + clamped.tokens > DISPATCH_KNOWLEDGE_MAX_TOKENS) continue;
    const key = `${kind}\u0000${clamped.text}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ kind: kind as KnowledgeCardKind, text: clamped.text });
    used += clamped.tokens;
    if (out.length >= DISPATCH_KNOWLEDGE_MAX_ITEMS) break;
  }
  return out;
}

/** 注入块（接收端 exec-context 用）：≤150 token，超预算整张丢弃；空卡 ⇒ 空串（零注入）。 */
export function renderDispatchKnowledgeBlock(cards: readonly DispatchKnowledgeCard[]): {
  text: string;
  tokens: number;
  count: number;
} {
  const lines: string[] = [];
  let used = 0;
  for (const card of cards) {
    const line = `- 【${KNOWLEDGE_CARD_KIND_LABEL[card.kind]}】${card.text}`;
    const t = estimateTokensFromChars(line.length);
    if (used + t > DISPATCH_KNOWLEDGE_MAX_TOKENS) break;
    lines.push(line);
    used += t;
  }
  if (lines.length === 0) return { text: '', tokens: 0, count: 0 };
  const text = `## 随单知识（来自对端项目）\n${lines.join('\n')}`;
  return { text, tokens: estimateTokensFromChars(text.length), count: lines.length };
}

/** 能力键人话名（界面/拒因同引 `team-gate` 那一处）。 */
export function knowledgeTravelFeatureLabel(): string {
  return TEAM_FEATURE_LABEL[KNOWLEDGE_TRAVEL_FEATURE];
}
