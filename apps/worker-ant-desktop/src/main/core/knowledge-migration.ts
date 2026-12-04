/**
 * zx_20261130_2 S3（M3 · 批三）「迁」：**三中心迁移全景**。
 *
 * 三个记忆中心各自的真源：
 *   · 项目知识 —— `wa_project_knowledge`（`section` 取 `recipes/criteria/domain` 时为可迁移节）；
 *   · 岗位经验 —— `wa_position_lessons`（带 `verified_at` / `superseded_by` / `retired_at` 生命周期）；
 *   · 用户偏好 —— `wa_user_preferences`（旧库回落 `wa_memories`，由 `user-habits` 的样本口径给出建议）。
 *
 * 既有的 `knowledge-ledger.ts` 回答「**有什么、多少、最近何时**」；本模块回答
 * 「**哪条该从哪个中心搬到哪个中心**」——即迁移**候选**视图。
 *
 * 三条纪律（与 `knowledge-ledger.ts` 同一套）：
 *   1. **只读聚合**：本文件没有任何写库语句（写一律走既有入口：
 *      `positions:captureProjectKnowledge` / `positions:promoteLesson(s)` / 偏好「记住」）。
 *   2. **读不到 ≠ 没有**：任一真源表缺失 / 查询失败 ⇒ 该方向产一条 `available:false` + `reason`，
 *      不回落成「这方向没有候选」。
 *   3. **不自动采纳**：候选只是**建议**，采纳动作由界面调用既有写入口并过人闸。
 *
 * ⚠ 零 electron / 零网络 / 零 LLM：rr 可用 `node:sqlite` 内存库直跑真实现。
 */
import { habitSuggestions } from './user-habits.js';

/**
 * 可迁移节（与 `position-capture.ts` 的 `POSITION_CAPTURE_SECTIONS` **同源**）。
 *
 * ⚠ 这里**镜像**一份而不是 import 那个文件：`position-capture.ts` 引 `node:crypto`，
 *   一旦被渲染层经本模块间接 import 就会把 main 依赖链带进打包（承
 *   `feedback_renderer_must_not_import_main_chain`）。镜像与真源的一致性由
 *   `scripts/rr_zx_20261201_3.ts` 断言（import 两侧比较，不等即失败）。
 */
export const MIGRATION_SOURCE_SECTIONS = ['recipes', 'criteria', 'domain'] as const;
export type MigrationSourceSection = (typeof MIGRATION_SOURCE_SECTIONS)[number];
export const MIGRATION_SOURCE_SECTION_LABEL: Record<MigrationSourceSection, string> = {
  recipes: '配方与样板',
  criteria: '验收与失败',
  domain: '领域与术语',
};

/** 本模块用到的库窄面（只读）——与 `HabitDb` / `LedgerDb` 同形，rr 传内存库即可跑真实现。 */
export interface MigrationDb {
  prepare(sql: string): {
    all(...args: unknown[]): unknown[];
    get(...args: unknown[]): unknown;
  };
}

/* ── 具名常量（阈值/上限各一处，界面与断言共用） ─────────────────────────── */

/** 同一条内容在**几个不同项目**出现过 ⇒ 值得沉淀为岗位经验。 */
export const MIGRATION_PROJECT_THRESHOLD = 2;
/** 同一条内容被注入过**几次** ⇒ 值得沉淀为岗位经验。 */
export const MIGRATION_INJECTION_THRESHOLD = 3;
/** 单个方向最多返回几条候选（界面一屏能看完，不把全库倒出来）。 */
export const MIGRATION_ROW_LIMIT = 20;
/** 候选标题的截断长度（人话预览，不搬全文）。 */
export const MIGRATION_TITLE_MAX = 60;

/* ── 方向 ────────────────────────────────────────────────────────────────── */

export const MIGRATION_DIRECTIONS = [
  'project_to_position',
  'position_to_project',
  'habit_to_user',
] as const;
export type MigrationDirection = (typeof MIGRATION_DIRECTIONS)[number];

export const MIGRATION_DIRECTION_LABEL: Record<MigrationDirection, string> = {
  project_to_position: '项目知识 → 岗位经验',
  position_to_project: '岗位经验 → 项目知识',
  habit_to_user: '任务习惯 → 用户偏好',
};

/** 一条候选：固定字段（界面按 `direction` + `key` 定位，不看标题）。 */
export interface MigrationCandidate {
  direction: MigrationDirection;
  /** 稳定键（`p2p:<section>:<hash8>` / `ptp:<lessonId>` / `h2u:<habitId>`）。 */
  key: string;
  title: string;
  /** 证据（原样展示，可核）；形状随方向不同，故为开放对象。 */
  evidence: Record<string, unknown>;
  /** 风险提示：为何必须人工确认（不自动采纳）。 */
  risk: string;
  available: boolean;
  /** `available:false` 时的原因（缺表 / 读失败 / 缺用户 id）。 */
  reason?: string;
}

export interface MigrationSummary {
  project_to_position: number;
  position_to_project: number;
  habit_to_user: number;
  /** 各行之和（**同源计数**：等于 `candidates.length`，不另算一遍）。 */
  total: number;
}

export interface MigrationResult {
  candidates: MigrationCandidate[];
  summary: MigrationSummary;
}

export interface MigrationOpts {
  /** 用户偏好方向的归属用户；缺省 ⇒ `habit_to_user` 如实 `available:false`。 */
  userId?: string;
}

/* ── 小工具 ──────────────────────────────────────────────────────────────── */

function errText(e: unknown): string {
  return (e as Error)?.message || String(e);
}

function tableExists(db: MigrationDb, name: string): boolean {
  try {
    const row = db
      .prepare("SELECT 1 AS ok FROM sqlite_master WHERE type = 'table' AND name = ?")
      .get(name) as { ok?: number } | undefined;
    return Number(row?.ok) === 1;
  } catch {
    return false;
  }
}

function text(v: unknown): string {
  return typeof v === 'string' ? v : v == null ? '' : String(v);
}

function hasValue(v: unknown): boolean {
  return text(v).trim().length > 0;
}

/** 单行化 + 折叠空白：判断「同一条内容」用（换行/多空格不当成两条）。 */
function normalizeContent(raw: unknown): string {
  return text(raw).replace(/\s+/g, ' ').trim();
}

/** FNV-1a 32 位 → 8 位十六进制（稳定键用，零依赖、不引 node:crypto）。 */
function shortHash(input: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < input.length; i += 1) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(16).padStart(8, '0');
}

/** 标题 = 内容前 `MIGRATION_TITLE_MAX` 字（超出加省略号）。 */
function titleOf(content: string): string {
  return content.length > MIGRATION_TITLE_MAX
    ? `${content.slice(0, MIGRATION_TITLE_MAX)}…`
    : content;
}

/** 某方向的「读不到」占位行（一条，不崩、不补 0）。 */
function unavailableCandidate(direction: MigrationDirection, reason: string): MigrationCandidate {
  return {
    direction,
    key: `${direction}:unavailable`,
    title: `${MIGRATION_DIRECTION_LABEL[direction]}（读不到）`,
    evidence: {},
    risk: '真源不可读，无法给出候选——先修复数据源，不要据此认为「没有可迁移内容」。',
    available: false,
    reason,
  };
}

/* ── 方向 ①：项目知识 → 岗位经验 ─────────────────────────────────────────── */

/**
 * 从 `wa_project_knowledge` 的可迁移节里找「**跨项目复现** 或 **被注入多次**」的内容。
 *
 * 判据（两者取或）：
 *   · 同一内容出现在 ≥ `MIGRATION_PROJECT_THRESHOLD` 个不同项目；
 *   · 同一内容累计被注入 ≥ `MIGRATION_INJECTION_THRESHOLD` 次（注入表缺 ⇒ 只用跨项目一条判据，
 *     `injectionsAvailable:false` 如实标出，不把「没读到注入数」当成 0）。
 *
 * ⚠ 注入账的 `ref_id` 对 `knowledge` 落的是**节名**而非行 id，故注入次数只能归属到「该节在该项目
 *   只有一条内容」的对；一节多条内容时归属不唯一 ⇒ 该对本条不计注入（`ambiguousPairs` 如实标出），
 *   不把整节的注入数摊到每一条内容头上（那是虚假证据）。
 */
function projectToPositionCandidates(db: MigrationDb, limit: number): MigrationCandidate[] {
  const direction: MigrationDirection = 'project_to_position';
  if (!tableExists(db, 'wa_project_knowledge')) {
    return [unavailableCandidate(direction, '缺少表 wa_project_knowledge')];
  }
  const injectionsAvailable = tableExists(db, 'wa_context_injections') && tableExists(db, 'wa_tasks');
  const placeholders = MIGRATION_SOURCE_SECTIONS.map(() => '?').join(',');

  let rows: unknown[];
  try {
    rows = db
      .prepare(
        `SELECT project_id AS pid, section AS sec, content AS c, updated_at AS at
           FROM wa_project_knowledge
          WHERE section IN (${placeholders})`,
      )
      .all(...MIGRATION_SOURCE_SECTIONS);
  } catch (e) {
    return [unavailableCandidate(direction, errText(e))];
  }

  type Group = {
    section: string;
    content: string;
    projects: Set<string>;
    latestAt: string;
    rows: Array<{ projectId: string; section: string }>;
  };
  const groups = new Map<string, Group>();
  /** `project|section` → 该节在该项目里出现的**不同内容**集合（判断注入数能否唯一归属）。 */
  const pairContents = new Map<string, Set<string>>();
  for (const raw of rows) {
    const r = raw as Record<string, unknown>;
    const section = text(r.sec).trim();
    const content = normalizeContent(r.c);
    if (!section || !content) continue;
    const pid = text(r.pid).trim();
    const groupKey = `${section}|${content}`;
    const g = groups.get(groupKey) ?? {
      section,
      content,
      projects: new Set<string>(),
      latestAt: '',
      rows: [],
    };
    if (pid) g.projects.add(pid);
    const at = text(r.at);
    if (at > g.latestAt) g.latestAt = at;
    g.rows.push({ projectId: pid, section });
    groups.set(groupKey, g);
    if (pid) {
      const pairKey = `${pid}|${section}`;
      const set = pairContents.get(pairKey) ?? new Set<string>();
      set.add(content);
      pairContents.set(pairKey, set);
    }
  }

  const out: MigrationCandidate[] = [];
  for (const g of [...groups.values()].sort((a, b) => b.projects.size - a.projects.size || a.content.localeCompare(b.content))) {
    const projects = g.projects.size;
    // 注入账的 `ref_id` 对 `knowledge` 是**节名**（不是行 id），所以「某节被注入几次」只能归属到内容
    // **唯一**的那一对 (项目, 节)；该节在该项目有多条内容时归属不唯一 ⇒ 不计入本条（`ambiguousPairs` 如实标）。
    let injections = 0;
    let ambiguousPairs = 0;
    if (injectionsAvailable) {
      for (const row of g.rows) {
        if (!row.projectId) continue;
        const pairSize = pairContents.get(`${row.projectId}|${row.section}`)?.size ?? 0;
        if (pairSize !== 1) {
          if (pairSize > 1) ambiguousPairs += 1;
          continue;
        }
        try {
          const hit = db
            .prepare(
              `SELECT COUNT(*) AS c
                 FROM wa_context_injections ci
                 JOIN wa_tasks t ON t.id = ci.task_id
                WHERE ci.source = 'knowledge' AND ci.ref_id = ? AND t.project_id = ?`,
            )
            .get(row.section, row.projectId) as { c?: unknown } | undefined;
          const n = Number(hit?.c);
          if (Number.isFinite(n) && n > 0) injections += Math.floor(n);
        } catch {
          // 单条统计失败：本次按已累计的数，不中断其它分组（也不补一个假数）。
        }
      }
    }
    const qualifies =
      projects >= MIGRATION_PROJECT_THRESHOLD ||
      (injectionsAvailable && injections >= MIGRATION_INJECTION_THRESHOLD);
    if (!qualifies) continue;
    out.push({
      direction,
      key: `p2p:${g.section}:${shortHash(g.content)}`,
      title: titleOf(g.content),
      evidence: {
        section: g.section,
        sectionLabel:
          MIGRATION_SOURCE_SECTION_LABEL[g.section as MigrationSourceSection] ?? g.section,
        projects,
        injections,
        injectionsAvailable,
        injectionsUnambiguous: ambiguousPairs === 0,
        ambiguousPairs,
        projectIds: [...g.projects].sort(),
        latestAt: g.latestAt,
        contentChars: g.content.length,
      },
      risk: '项目专有语境可能被当成通用规范：采纳前请确认该做法换项目仍成立（实体/成果/服务类事实不进岗位）。',
      available: true,
    });
    if (out.length >= limit) break;
  }
  return out;
}

/* ── 方向 ②：岗位经验 → 项目知识 ─────────────────────────────────────────── */

/**
 * 找「**待本机复验**（`verified_at` 空）或 **已陈旧**（`superseded_by` / `retired_at` 非空）」
 * 且**尚未晋升**（`promoted_to` 空）的岗位经验 ⇒ 反哺提示。
 *
 * 跳过已晋升的（`promoted_to` 非空）：它已经变成规则/技能/岗位知识，再提示一次就是重复账。
 */
function positionToProjectCandidates(db: MigrationDb, limit: number): MigrationCandidate[] {
  const direction: MigrationDirection = 'position_to_project';
  if (!tableExists(db, 'wa_position_lessons')) {
    return [unavailableCandidate(direction, '缺少表 wa_position_lessons')];
  }
  let rows: unknown[];
  try {
    rows = db
      .prepare(
        `SELECT id, position_id, project_id, content, verified_at, superseded_by, retired_at,
                promoted_to, created_at
           FROM wa_position_lessons`,
      )
      .all();
  } catch (e) {
    return [unavailableCandidate(direction, errText(e))];
  }

  const out: MigrationCandidate[] = [];
  for (const raw of rows) {
    const r = raw as Record<string, unknown>;
    const id = text(r.id).trim();
    const content = normalizeContent(r.content);
    if (!id || !content) continue;
    // 已晋升 ⇒ 已落地成别的东西，不再作为「经验」提示反哺。
    if (hasValue(r.promoted_to)) continue;
    const verified = hasValue(r.verified_at);
    const superseded = hasValue(r.superseded_by);
    const retired = hasValue(r.retired_at);
    if (verified && !superseded && !retired) continue;
    out.push({
      direction,
      key: `ptp:${id}`,
      title: titleOf(content),
      evidence: {
        lessonId: id,
        positionId: text(r.position_id),
        projectId: text(r.project_id),
        verified,
        superseded,
        retired,
        at: text(r.created_at),
      },
      risk: verified
        ? '该经验已被替代/退役：反哺前请确认新的做法比旧记录更可靠。'
        : '该经验从未在本机任务上复验：反哺成项目知识前须人工确认（未验证不等于错，也不等于对）。',
      available: true,
    });
    if (out.length >= limit) break;
  }
  return out;
}

/* ── 方向 ③：任务习惯 → 用户偏好 ─────────────────────────────────────────── */

/**
 * 复用 `habitSuggestions(db, userId)`（样本不足时它本身就出不来建议）。
 * 缺 `userId` ⇒ 一条 `available:false`（`reason:'no_user'`），不猜默认用户。
 */
function habitToUserCandidates(db: MigrationDb, userId: string, limit: number): MigrationCandidate[] {
  const direction: MigrationDirection = 'habit_to_user';
  if (!userId) return [unavailableCandidate(direction, 'no_user')];
  if (!tableExists(db, 'wa_tasks') || !tableExists(db, 'wa_projects')) {
    return [unavailableCandidate(direction, '缺少表 wa_tasks / wa_projects')];
  }
  let suggestions: ReturnType<typeof habitSuggestions>;
  try {
    suggestions = habitSuggestions(db, userId);
  } catch (e) {
    return [unavailableCandidate(direction, errText(e))];
  }
  const out: MigrationCandidate[] = [];
  for (const s of suggestions) {
    out.push({
      direction,
      key: `h2u:${s.id}`,
      title: `${s.label}：${s.value}`,
      evidence: {
        kind: s.kind,
        confidence: s.confidence,
        evidence: s.evidence,
        suggestedPreference: s.suggestedPreference,
      },
      risk: '习惯是统计推断而非承诺：记住后它会影响后续任务的默认取值，请确认是长期偏好。',
      available: true,
    });
    if (out.length >= limit) break;
  }
  return out;
}

/* ── 汇总 ────────────────────────────────────────────────────────────────── */

/**
 * `buildMigrationCandidates(db, opts?)`：三方向候选 + 同源汇总。
 *
 * 每个方向独立 try/catch（内部已各自兜住缺表），一个方向读不到不影响其它方向；
 * `summary.total === candidates.length`（同一份数组算的，不另起一遍 SQL）。
 */
export function buildMigrationCandidates(db: MigrationDb, opts: MigrationOpts = {}): MigrationResult {
  const userId = text(opts.userId).trim();
  const candidates: MigrationCandidate[] = [
    ...projectToPositionCandidates(db, MIGRATION_ROW_LIMIT),
    ...positionToProjectCandidates(db, MIGRATION_ROW_LIMIT),
    ...habitToUserCandidates(db, userId, MIGRATION_ROW_LIMIT),
  ];
  const count = (d: MigrationDirection): number => candidates.filter((c) => c.direction === d).length;
  return {
    candidates,
    summary: {
      project_to_position: count('project_to_position'),
      position_to_project: count('position_to_project'),
      habit_to_user: count('habit_to_user'),
      total: candidates.length,
    },
  };
}
