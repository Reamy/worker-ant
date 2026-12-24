/**
 * zx_20261121_3 M1「用·账」（王阳明·知行合一 / 维特根斯坦·意义即用法 / 道德经·少则得）:
 *   **知识待办的单一读模型**——把「已经攒下来、但还没被人决定」的四类知识收进一处：
 *     ① 待审岗位经验（`wa_position_lessons.status='pending'`）
 *     ② 待批岗位技能草案（`wa_position_skills.status='draft'`）
 *     ③ 可启用候选领域包（`auto_candidate`，按项目聚合）
 *     ④ 待审自进化提案（`wa_self_evolve_proposals.status='pending'`）
 *
 * 三条纪律：
 *   1. **只读**：本模块不写库、不启用、不采纳——所有决定走既有写口（`positions:decideLesson` /
 *      `positions:skillDecide` / `packs:apply` / `admin.selfEvolveDecide`）。
 *   2. **读不到 ≠ 0**：每组独立 try/catch；表缺失/读取失败 ⇒ `status:'error'`，**不回落成「没有待办」**。
 *   3. **有界且计数不截断**：计数用 `COUNT(*)` 精确；展示每项最多 `limit` 条（默认 20，钳在 1..100）。
 *
 * 为何不新增表：四类数据本来就各有真源；再建一张「待办表」只会多一份会漂的镜像（承「一个用途一个词」）。
 *
 * ⚠ **零 electron / 零网络 / 零 LLM / 零 IO**：rr 可拿内存库直跑真实现。
 */
import { normalizeLessonContent } from './lesson-text.js';
import { listSuggestedDomainPacks } from './domain-pack.js';
import { listProposals } from './self-evolve.js';
// zx_20261220_2 S4：待决提案的证据时效复核（只读；缺表/读不到只影响 health 字段，不拖垮第④组）。
import { buildPendingHealth } from './self-evolve-pending-health.js';
// zx_20261122_1 M4「自·见」：已生效规则提案的「批准前后同类拒绝频率」只读复盘。
import { ruleProposalImpact, type RuleProposalImpact } from './self-evolve-impact.js';
// zx_20261130_2 S4/S5（批二 · 闭环）：三类提案同一把尺（ImpactReport）+ 一张改进账（impactSummary）。
//   ⚠ 上面的 `ruleProposalImpact` / `RuleProposalImpact` 是既有证据链，**一行不删、语义不改**：
//     rr_zx_20261122_1 的 F 组断言的正是「读模型带已生效规则 + 影响」这条老路。
import {
  impactSummary,
  proposalImpact,
  type ImpactReport,
  type ImpactSummary,
} from './self-evolve-impact.js';
// zx_20261204_9 S5「方·待」：方案任务完成后的 P/Q 待确认项（只读；读不到 ≠ 0）。
import { listPlanPending, type PlanPendingItem } from './plan-pending.js';
// zx_20261208_1 S6「口径上屏」：未适配厂商的「申请适配」待办（只读读模型；写口在 provider-requests）。
import { listProviderRequests, type ProviderRequest } from './provider-requests.js';

/** 本模块用到的库窄面（只读）——rr 传内存库即可跑真实现。 */
export interface InboxDb {
  prepare(sql: string): {
    all(...args: unknown[]): unknown[];
    get(...args: unknown[]): unknown;
  };
}

/** 一组待办：成功（计数精确、条目有界）或如实失败。 */
export type InboxGroup<T> =
  | { status: 'ok'; count: number; items: T[] }
  | { status: 'error'; error: string };

export interface LessonItem {
  id: string;
  positionId: string;
  positionName: string;
  projectId: string;
  projectName: string;
  taskId: string;
  taskTitle: string;
  /** 全文（调用方自行截断展示；本模型不截断语义）。 */
  content: string;
  createdAt: string;
  reusable: boolean;
  origin: string;
  /** 本机验证过（`verified_at` 非空）。 */
  verified: boolean;
}

export interface SkillItem {
  id: string;
  positionId: string;
  positionName: string;
  name: string;
  description: string;
  /** 步骤摘要（只给前几步，篇幅有界）。 */
  stepsPreview: string;
  sourceLessonId: string;
  createdAt: string;
}

export interface PackProjectRef {
  id: string;
  name: string;
}

export interface PackItem {
  packId: string;
  name: string;
  sourceProjectId: string;
  sourceProjectName: string;
  updatedAt: string;
  /** 该包当前可启用的项目（已忽略的不出现；已启用的项目也已排除）。 */
  projects: PackProjectRef[];
  /** 内容预览（首节摘要，≤120 字）。 */
  sectionPreview: string;
}

export interface ProposalItem {
  id: string;
  kind: string;
  target: string;
  note: string;
  createdAt: string;
  /** 提案状态（pending / applied / rolled_back …）——界面据此说清「待批 / 已生效 / 已回滚」。 */
  status?: string;
  /** zx_20261204_10 S5：反例必填闸三字段——Inbox 批准时可直接补写反例（不必跳 Dashboard）。 */
  counterRequired?: number | null;
  counterEvidence?: string | null;
  counterKind?: string | null;
  /** 已生效的 rule 提案：批准前后同类拒绝频率；不适用 ⇒ 缺席（不是 0）。 */
  impact?: RuleProposalImpact;
  /**
   * zx_20261130_2 S4：三类提案**同一把尺**的影响报告（rule / skill / threshold 都有；
   * 算不出 ⇒ `verdict:'insufficient'` 且带 `reason`，**不缺席也不冒充 flat**）。
   */
  impactReport?: ImpactReport;
  /**
   * zx_20261130_2 S5：**建议**回滚（只读标记）。
   *
   * 只有 `impactReport.verdict === 'worse'` 才置 `true`；本模块**不改提案状态、不调
   * `decideProposal`**——「回滚」仍然必须由人在审批台点（人闸不动，方案 §聚焦点二 边界）。
   */
  recommendRollback?: true;
  /** zx_20261204_4 S5：被自动/人工隔离的提案（可解除、也可回滚）。 */
  quarantined?: true;
  /** 为什么被隔离（给人看的一句话）。 */
  quarantineReason?: string;
  /** 最近一次隔离时刻（DB 口径，UTC）。 */
  quarantineAt?: string;
  /**
   * zx_20261220_2 S4：待决提案的证据时效复核（`buildPendingHealth` 同源投影）。
   * 只读；`verdict` 三态 holds / insufficient / unknown，`text` 直接给人看。
   */
  health?: { ageDays: number | null; verdict: 'holds' | 'insufficient' | 'unknown'; text: string };
  /**
   * zx_20261222_2 S2：待决提案的**最近一次预验证**（`buildPendingHealth` 同源投影）。
   * 无记录 ⇒ `null`（界面说「未跑」，不说「通过」）；只读。
   */
  preverify?: { at: string; verdict: 'ok' | 'failed' | 'skipped' } | null;
}

export interface KnowledgeInbox {
  lessons: InboxGroup<LessonItem>;
  skills: InboxGroup<SkillItem>;
  packs: InboxGroup<PackItem>;
  proposals: InboxGroup<ProposalItem>;
  /** 已生效/已回滚的 rule 提案（不是待办，但要能看「批准前后同类拒绝」）。 */
  rulesInEffect: InboxGroup<ProposalItem>;
  /**
   * zx_20261130_2 S5「一张改进账」：**三类**已生效/已回滚提案同尺上屏
   * （rule / skill / threshold 各带 `impactReport`；`worse` 的带 `recommendRollback`）。
   */
  improvements: InboxGroup<ProposalItem>;
  /**
   * zx_20261204_9 S5「方·待」：**已完成的方案任务**里还没裁定的 P/Q 条目（只读读模型）。
   * 不是知识资产——不进上面的知识待办计数；读不到同样如实 `error`，不冒充「没有」。
   */
  planPending: InboxGroup<PlanPendingItem>;
  /**
   * zx_20261208_1 S6「口径上屏」：**「申请适配」待办**（未适配厂商的申请落点，G8 的真实缺口）。
   * `note` 是厂商目录原文 / `unsupportedProviderResult().result`——本组**不另写文案**。
   * 读不到同样如实 `error`（缺表 ≠ 没有申请）；不计入知识待办计数（它问的是厂商适配，不是知识资产）。
   */
  providerRequests: InboxGroup<ProviderRequest>;
  /**
   * zx_20261130_2 S5：改进账汇总（四类分布 + 按类摊开）。
   * 读不到 ⇒ `status:'error'`，**不回落成「全 0」**（全 0 的意思是「查过了，确实一条都没有」）。
   */
  impactSummary: ImpactSummaryGroup;
}

/** 改进账汇总的读口：成功给 `summary`，失败如实给 `error`（与 `InboxGroup` 同一纪律）。 */
export type ImpactSummaryGroup =
  | { status: 'ok'; summary: ImpactSummary }
  | { status: 'error'; error: string };

export interface KnowledgeInboxOpts {
  /** 每项最多展示多少条；缺省 20，钳在 1..100。 */
  limit?: number;
  /** 证据时效复核的固定时钟（rr 用；缺省取当前时刻）。 */
  nowMs?: number;
}

export const KNOWLEDGE_INBOX_DEFAULT_LIMIT = 20;
export const KNOWLEDGE_INBOX_MAX_LIMIT = 100;
/** 候选包聚合时每个项目最多取多少条建议（有界；与展示上限无关）。 */
const PACK_SUGGEST_PER_PROJECT = 50;
/** 内容预览上限（字）。 */
const PREVIEW_CHARS = 120;

function clampLimit(v: unknown): number {
  const n = Math.floor(Number(v));
  if (!Number.isFinite(n) || n <= 0) return KNOWLEDGE_INBOX_DEFAULT_LIMIT;
  return Math.min(KNOWLEDGE_INBOX_MAX_LIMIT, Math.max(1, n));
}

function errText(e: unknown): string {
  return (e as Error)?.message || String(e);
}

function okGroup<T>(count: number, items: T[]): InboxGroup<T> {
  return { status: 'ok', count, items };
}

function errGroup<T>(e: unknown): InboxGroup<T> {
  return { status: 'error', error: errText(e) };
}

function tableExists(db: InboxDb, name: string): boolean {
  try {
    const row = db.prepare("SELECT 1 AS ok FROM sqlite_master WHERE type = 'table' AND name = ?").get(name) as
      | { ok?: number }
      | undefined;
    return Number(row?.ok) === 1;
  } catch {
    return false;
  }
}

function countOf(db: InboxDb, sql: string, ...params: unknown[]): number {
  const row = db.prepare(sql).get(...params) as { c?: unknown } | undefined;
  const n = Number(row?.c);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
}

function preview(text: string): string {
  const t = String(text ?? '').replace(/\s+/g, ' ').trim();
  if (t.length <= PREVIEW_CHARS) return t;
  return `${t.slice(0, PREVIEW_CHARS)}…`;
}

/* ── ① 待审岗位经验 ─────────────────────────────────────────── */

const LESSON_SELECT = `
  SELECT l.id AS id, l.position_id AS position_id, l.content AS content,
         l.created_at AS created_at, l.reusable AS reusable, l.origin AS origin,
         l.verified_at AS verified_at,
         COALESCE(p.name, l.position_id) AS position_name,
         l.project_id AS project_id, COALESCE(pr.name, '') AS project_name,
         l.task_id AS task_id, COALESCE(t.title, '') AS task_title
    FROM wa_position_lessons l
    LEFT JOIN wa_positions p ON p.id = l.position_id
    LEFT JOIN wa_projects pr ON pr.id = l.project_id
    LEFT JOIN wa_tasks t ON t.id = l.task_id`;

function mapLesson(r: Record<string, unknown>): LessonItem {
  return {
    id: String(r.id ?? ''),
    positionId: String(r.position_id ?? ''),
    positionName: String(r.position_name ?? ''),
    projectId: String(r.project_id ?? ''),
    projectName: String(r.project_name ?? ''),
    taskId: String(r.task_id ?? ''),
    taskTitle: String(r.task_title ?? ''),
    // zx_20261127_10 ST-1：读时归一化——存量（含导入包/他机数据）里的「。；」不再露给用户。
    content: normalizeLessonContent(String(r.content ?? '')),
    createdAt: String(r.created_at ?? ''),
    reusable: Number(r.reusable) === 1,
    origin: String(r.origin ?? ''),
    verified: String(r.verified_at ?? '') !== '',
  };
}

function groupLessons(db: InboxDb, limit: number, where: string, params: unknown[]): InboxGroup<LessonItem> {
  if (!tableExists(db, 'wa_position_lessons')) return errGroup(new Error('缺少表 wa_position_lessons'));
  const count = countOf(db, `SELECT COUNT(*) AS c FROM wa_position_lessons l WHERE ${where}`, ...params);
  const rows = db.prepare(`${LESSON_SELECT} WHERE ${where} ORDER BY l.created_at DESC, l.id DESC LIMIT ?`)
    .all(...params, limit) as Array<Record<string, unknown>>;
  return okGroup(count, rows.map(mapLesson));
}

/* ── ② 待批岗位技能草案 ─────────────────────────────────────── */

function groupSkills(db: InboxDb, limit: number): InboxGroup<SkillItem> {
  if (!tableExists(db, 'wa_position_skills')) return errGroup(new Error('缺少表 wa_position_skills'));
  const count = countOf(db, "SELECT COUNT(*) AS c FROM wa_position_skills WHERE status = 'draft'");
  const rows = db.prepare(
    `SELECT s.id AS id, s.position_id AS position_id, s.name AS name, s.description AS description,
            s.steps_json AS steps_json, s.source_lesson_id AS source_lesson_id, s.created_at AS created_at,
            COALESCE(p.name, s.position_id) AS position_name
       FROM wa_position_skills s
       LEFT JOIN wa_positions p ON p.id = s.position_id
      WHERE s.status = 'draft'
      ORDER BY s.created_at DESC, s.id DESC
      LIMIT ?`,
  ).all(limit) as Array<Record<string, unknown>>;
  return okGroup(
    count,
    rows.map((r) => ({
      id: String(r.id ?? ''),
      positionId: String(r.position_id ?? ''),
      positionName: String(r.position_name ?? ''),
      name: String(r.name ?? ''),
      description: String(r.description ?? ''),
      stepsPreview: stepsPreview(r.steps_json),
      sourceLessonId: String(r.source_lesson_id ?? ''),
      createdAt: String(r.created_at ?? ''),
    })),
  );
}

/** 步骤 JSON → 一句摘要（只取前 3 条；坏 JSON 如实给空，不猜）。 */
function stepsPreview(raw: unknown): string {
  try {
    const arr = JSON.parse(String(raw ?? '[]'));
    if (!Array.isArray(arr)) return '';
    return arr.slice(0, 3).map((x) => String(x)).filter(Boolean).join(' → ').slice(0, PREVIEW_CHARS);
  } catch {
    return '';
  }
}

/* ── ③ 可启用候选领域包（按项目聚合） ───────────────────────── */

function groupPacks(db: InboxDb, limit: number): InboxGroup<PackItem> {
  if (!tableExists(db, 'wa_projects') || !tableExists(db, 'wa_domain_packs') || !tableExists(db, 'wa_project_domain_packs')) {
    return errGroup(new Error('缺少项目/领域包相关表'));
  }
  const projects = db.prepare('SELECT id, name FROM wa_projects ORDER BY name ASC, id ASC').all() as Array<{
    id?: unknown;
    name?: unknown;
  }>;
  const byPack = new Map<string, PackItem>();
  for (const p of projects) {
    const pid = String(p.id ?? '');
    if (!pid) continue;
    const projectName = String(p.name ?? '');
    let rows: ReturnType<typeof listSuggestedDomainPacks>;
    try {
      rows = listSuggestedDomainPacks(
        db as unknown as Parameters<typeof listSuggestedDomainPacks>[0],
        pid,
        PACK_SUGGEST_PER_PROJECT,
      );
    } catch (e) {
      return errGroup(e);
    }
    for (const row of rows) {
      const cur = byPack.get(row.id);
      const ref = { id: pid, name: projectName };
      if (cur) {
        if (!cur.projects.some((x) => x.id === pid)) cur.projects.push(ref);
        continue;
      }
      const first = row.preview?.[0];
      byPack.set(row.id, {
        packId: row.id,
        name: row.name,
        sourceProjectId: String(row.source_project_id ?? ''),
        sourceProjectName: String(row.source_project_name ?? ''),
        updatedAt: String(row.updated_at ?? ''),
        projects: [ref],
        sectionPreview: first ? preview(`${first.label}：${first.snippet}`) : '',
      });
    }
  }
  const items = [...byPack.values()]
    .sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)) || a.packId.localeCompare(b.packId))
    .slice(0, limit);
  return okGroup(byPack.size, items);
}

/* ── ④ 待审自进化提案 ───────────────────────────────────────── */

function groupProposals(db: InboxDb, limit: number, nowMs?: number): InboxGroup<ProposalItem> {
  if (!tableExists(db, 'wa_self_evolve_proposals')) return errGroup(new Error('缺少表 wa_self_evolve_proposals'));
  const all = listProposals(db as unknown as Parameters<typeof listProposals>[0], 200);
  const pending = all.filter((p) => String(p.status ?? '') === 'pending');
  // zx_20261220_2 S4：一次构建证据时效复核映射（与待办列表同一把尺；读失败只省略 health，不谎报）。
  let healthById = new Map<string, { ageDays: number | null; verdict: 'holds' | 'insufficient' | 'unknown'; text: string }>();
  // zx_20261222_2 S2：预验证段与 health 同源（同一次 buildPendingHealth 解析 apply_result）。
  let preverifyById = new Map<string, { at: string; verdict: 'ok' | 'failed' | 'skipped' }>();
  try {
    const h = buildPendingHealth(db as never, { nowMs });
    for (const it of h.items) {
      healthById.set(it.id, { ageDays: it.ageDays, verdict: it.verdict, text: it.text });
      if (it.preverify) preverifyById.set(it.id, { at: it.preverify.at, verdict: it.preverify.verdict });
    }
  } catch { /* 复核读不到 ⇒ 不附 health，列表照常 */ }
  return okGroup(
    pending.length,
    pending.slice(0, limit).map((p) => {
      const impact = ruleProposalImpact(db as unknown as Parameters<typeof ruleProposalImpact>[0], p);
      const health = healthById.get(String(p.id ?? ''));
      const preverify = preverifyById.get(String(p.id ?? '')) ?? null;
      return {
        id: String(p.id ?? ''),
        kind: String(p.kind ?? ''),
        target: String(p.target ?? ''),
        note: String(p.note ?? ''),
        createdAt: String(p.created_at ?? ''),
        status: 'pending',
        // zx_20261204_10 S5：反例三字段随待审提案带出（缺省 null，不补 0/不编）。
        counterRequired: p.counter_required == null ? null : Number(p.counter_required),
        counterEvidence: p.counter_evidence == null ? null : String(p.counter_evidence),
        counterKind: p.counter_kind == null ? null : String(p.counter_kind),
        ...(impact ? { impact } : {}),
        ...(health ? { health } : {}),
        // zx_20261222_2 S2：预验证透传（无记录 ⇒ null，界面说「未跑」）。
        preverify,
      };
    }),
  );
}

/**
 * ④ 组的**只取一个数**的读口（S2 用：侧栏「总览」徽标「N 件自进化提案待批」）。
 *
 * 与 ④ 组同一张表、同一条 `status='pending'` 判据——不另开第二套口径；
 * 差别只在「只回数」：④ 组为了上屏按 `limit` 截条目（列表有界），本函数用 `COUNT(*)` **精确计数不截断**。
 * 表缺失/读失败 ⇒ 0（徽标不显示），不冒充「有」，也不冒充「已确认为 0」。
 */
export function pendingProposalCount(db: InboxDb): number {
  if (!tableExists(db, 'wa_self_evolve_proposals')) return 0;
  try {
    return countOf(db, "SELECT COUNT(*) AS c FROM wa_self_evolve_proposals WHERE status = 'pending'");
  } catch {
    return 0;
  }
}

/** 已生效/已回滚的 rule 提案：给「影响复盘」一个上屏处（不是待办，不进待办计数）。 */
function groupRulesInEffect(db: InboxDb, limit: number): InboxGroup<ProposalItem> {
  if (!tableExists(db, 'wa_self_evolve_proposals')) return errGroup(new Error('缺少表 wa_self_evolve_proposals'));
  const all = listProposals(db as unknown as Parameters<typeof listProposals>[0], 200);
  // zx_20261204_4 S5：隔离态也进「生效过」这一组——人要看得到它为什么被停效。
  const rows = all.filter((p) => String(p.kind ?? '') === 'rule' && (p.status === 'applied' || p.status === 'quarantined' || p.status === 'rolled_back'));
  return okGroup(
    rows.length,
    rows.slice(0, limit).map((p) => {
      const impact = ruleProposalImpact(db as unknown as Parameters<typeof ruleProposalImpact>[0], p);
      return {
        id: String(p.id ?? ''),
        kind: String(p.kind ?? ''),
        target: String(p.target ?? ''),
        note: String(p.note ?? ''),
        createdAt: String(p.created_at ?? ''),
        status: String(p.status ?? ''),
        ...(impact ? { impact } : {}),
        ...(p.status === 'quarantined' ? {
          quarantined: true as const,
          quarantineReason: String(p.quarantine_reason ?? ''),
          quarantineAt: String(p.quarantine_at ?? ''),
        } : {}),
      };
    }),
  );
}

/* ── 对外：全量四组 / 单任务 ─────────────────────────────────── */

/**
 * zx_20261130_2 S5：三类已生效提案的**一张改进账**（同尺上屏 + 建议回滚标记）。
 *
 * 与 `groupRulesInEffect` 的关系：那个只给 rule（既有证据链，保留不动）；
 * 本组按 `proposalImpact` 覆盖 rule / skill / threshold，`target` 与 `kind` 原样带上，
 * 界面据此说清「这条是什么类、算出来是变好还是变坏」。
 *
 * 纪律：单条算账失败 ⇒ 该条 `impactReport` 缺省（如实「算不出」）+ 不带 `recommendRollback`
 * （**不猜**它坏），不中断整组。
 */
function groupImprovements(db: InboxDb, limit: number, nowMs?: number): InboxGroup<ProposalItem> {
  if (!tableExists(db, 'wa_self_evolve_proposals')) return errGroup(new Error('缺少表 wa_self_evolve_proposals'));
  const all = listProposals(db as unknown as Parameters<typeof listProposals>[0], 200);
  const rows = all.filter((p) => p.status === 'applied' || p.status === 'quarantined' || p.status === 'rolled_back');
  return okGroup(
    rows.length,
    rows.slice(0, limit).map((p) => {
      let report: ImpactReport | null = null;
      try {
        report = proposalImpact(db as unknown as Parameters<typeof proposalImpact>[0], p, nowMs !== undefined ? { now: nowMs } : {});
      } catch {
        report = null; // 算不出就说算不出（缺省字段），不编结论、不猜「变坏」
      }
      return {
        id: String(p.id ?? ''),
        kind: String(p.kind ?? ''),
        target: String(p.target ?? ''),
        note: String(p.note ?? ''),
        createdAt: String(p.created_at ?? ''),
        status: String(p.status ?? ''),
        ...(report ? { impactReport: report } : {}),
        ...(report?.verdict === 'worse' ? { recommendRollback: true as const } : {}),
        ...(p.status === 'quarantined' ? {
          quarantined: true as const,
          quarantineReason: String(p.quarantine_reason ?? ''),
          quarantineAt: String(p.quarantine_at ?? ''),
        } : {}),
      };
    }),
  );
}

/** zx_20261130_2 S5：改进账汇总；读不到如实 `error`（不回落成「全 0」）。 */
function readImpactSummary(db: InboxDb): ImpactSummaryGroup {
  if (!tableExists(db, 'wa_self_evolve_proposals')) return { status: 'error', error: '缺少表 wa_self_evolve_proposals' };
  try {
    return { status: 'ok', summary: impactSummary(db as unknown as Parameters<typeof impactSummary>[0]) };
  } catch (e) {
    return { status: 'error', error: errText(e) };
  }
}

/** 全量待办组（含方案待确认与改进账）。每组独立读取；任何一组失败只影响该组。 */
export function buildKnowledgeInbox(db: InboxDb, opts: KnowledgeInboxOpts = {}): KnowledgeInbox {
  const limit = clampLimit(opts.limit);
  const safe = <T>(fn: () => InboxGroup<T>): InboxGroup<T> => {
    try { return fn(); } catch (e) { return errGroup<T>(e); }
  };
  return {
    lessons: safe(() => groupLessons(db, limit, "l.status = 'pending'", [])),
    skills: safe(() => groupSkills(db, limit)),
    packs: safe(() => groupPacks(db, limit)),
    proposals: safe(() => groupProposals(db, limit, opts.nowMs)),
    rulesInEffect: safe(() => groupRulesInEffect(db, limit)),
    // zx_20261204_9 S5「方·待」：方案任务完成后仍未裁定的 P/Q 条目（只读；独立失败，不影响其余组）。
    planPending: safe(() => listPlanPending(db, { limit })),
    // zx_20261208_1 S6「口径上屏」：「申请适配」待办（只读；独立失败，不影响其余组）。
    providerRequests: safe(() => listProviderRequests(db as unknown as Parameters<typeof listProviderRequests>[0], { limit })),
    // zx_20261130_2 S5：三类同尺的一张改进账（只读；建议回滚也是只读标记）。
    improvements: safe(() => groupImprovements(db, limit, opts.nowMs)),
    impactSummary: readImpactSummary(db),
  };
}

/** 某任务自己的待审经验（任务详情就地决定用）。空 taskId ⇒ ok/0（没有任务就没有待办）。 */
export function pendingLessonsForTask(db: InboxDb, taskId: string, limit = KNOWLEDGE_INBOX_DEFAULT_LIMIT): InboxGroup<LessonItem> {
  const tid = String(taskId ?? '').trim();
  if (!tid) return okGroup(0, []);
  try {
    return groupLessons(db, clampLimit(limit), "l.status = 'pending' AND l.task_id = ?", [tid]);
  } catch (e) {
    return errGroup<LessonItem>(e);
  }
}
