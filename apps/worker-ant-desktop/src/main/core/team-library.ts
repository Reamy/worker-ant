/**
 * zx_20261017_1 批六（维特根斯坦·意义即使用 / 道德经·不积）: **团队共享库的本地侧**。
 *
 * 三个纯本地动作（网络只在 `ipc/team.ipc.ts`，本模块零 electron、零 fetch ⇒ rr 直跑真实现）：
 *   · `listLocalItems` —— 本机**可分享**的候选（模板 / 记忆 / 成果元数据 / 领域包 / 项目画像）。只读，不上传。
 *   · `shareItem`      —— 从本地行组装一条**载荷**：模板带 subtasks/keywords；记忆带内容；
 *                         成果**只带元数据**（`file_path` 在此剥掉，不入库、不过网）；
 *                         领域包带包体本身（含 `training:false`）；项目画像带画像 JSON（不含本机路径）。
 *   · `importItem`     —— 把远端条目落到本地各自的真落点；id 一律新发，不覆盖本地行。
 *                         **领域包导入≠启用**：只落 `wa_domain_packs` 资产，不写启用映射。
 *                         **画像导入≠启用**：落 `wa_project_profiles(enabled=0, origin='imported')`，
 *                         且**不覆盖**目标已有画像（同版/异版都如实拒，用户可自行重新生成）。
 *
 * ⚠ 上限（200 字符 / 64KB / 单节点 500 条）**不在此判**：唯一写入口是 ANS，判据也在那儿。
 *   本模块只组装，不另造第二套刻度（改上限只改 `@worker-ant/shared-types` 一处）。
 * ⚠ 导入成果**不带文件**：`file_path` 写 NULL、状态 `draft`——它是"有人分享过这份成果"的
 *   元数据，不是一份可打开的本地文件；假装有文件比没有更坏。
 */
import { randomUUID } from 'node:crypto';
import { isTeamItemKind, type TeamItem, type TeamItemKind } from '@worker-ant/shared-types';
// zx_20261021_3 批三: 领域包的**包内结构**只由 `core/domain-pack.ts` 认（本模块不另写一份解析/节词表）。
// zx_20261113_5 M2：预览的节名也从同一张表取（renderer 不手抄第二份中文节名）。
import { DOMAIN_PACK_SECTION_LABEL, parseDomainPackJson } from './domain-pack.js';
// zx_20261022_3 批八: 画像的结构/校验/落库同出 `core/project-profile.ts`（本模块不另写解析）。
import { insertImportedProfile, parseProjectProfileJson, readProjectProfile } from './project-profile.js';
// zx_20261030_1 M5「限」：用户驱动的记忆导入受档位容量闸（机器写入不在此列——见 §1.4）。
import { resolveLicenseTier } from './license.js';
import { capacityRefusal, countTaskTemplates, countTeamLibraryMemories } from './tier-capacity.js';
// zx_20261115_4 M7「墙」：岗位的分享体与导入体**复用岗位知识包**的同一份构造/解析/落库——
//   团队共享与 Pro 的文件导出走同一把尺，不另写"团队版更宽松/更严格"的第二套规则。
import {
  buildPositionPackage,
  importPositionPackage,
  parsePositionPackage,
} from './position-package.js';
import type { PositionDb as PositionDbLike } from './positions.js';
// zx_20261218_10：技能共享/导入复用项目技能草案写口（校验/占位/永不自动批准同一处）。
import { createProjectSkillDraft } from './project-skills.js';

/** 最小库接口（可脱 better-sqlite3 被 rr 直跑）。 */
export interface TeamLibraryDb {
  prepare(sql: string): {
    get(...args: unknown[]): unknown;
    all(...args: unknown[]): unknown[];
    run(...args: unknown[]): unknown;
  };
}

/** 一列可分享候选（`title` 上屏；`subtitle` 补一句身份）。 */
export interface LocalTeamItem {
  kind: TeamItemKind;
  localId: string;
  title: string;
  subtitle: string;
}

/** 单列候选上限：够界面用，且不让一屏拖出上千行；超了**如实**给 `truncated`。 */
const CANDIDATE_LIMIT = 200;

export interface LocalCandidates {
  templates: LocalTeamItem[];
  memories: LocalTeamItem[];
  deliverables: LocalTeamItem[];
  /** 领域包（zx_20261021_3 批三）：本机 `wa_domain_packs` 资产，与"已启用"无关。 */
  domainPacks: LocalTeamItem[];
  /** 项目画像（zx_20261022_3 批八）：本机各项目已生成的画像（与"当前是否启用"无关）。 */
  profiles: LocalTeamItem[];
  /** 岗位（zx_20261115_4 M7）：本机岗位（四段 + 已采纳经验）——Team 的组织资产。 */
  positions: LocalTeamItem[];
  /** 技能（zx_20261218_10）：本机已批准技能（项目技能 + 全局技能）。 */
  skills: LocalTeamItem[];
  /**
   * 团队包（zx_20261202_8）：v1 **不落本机草稿**——作者在页面内临时组装后直接分享，
   * 故这里恒为空数组；保留槽位让"每个共享类目都有本机候选列"的判据仍可按槽派生。
   */
  bundles: LocalTeamItem[];
  /** 任一列被 `CANDIDATE_LIMIT` 截断 ⇒ true（界面如实说"还有更多"）。 */
  truncated: boolean;
}

function str(v: unknown): string {
  return typeof v === 'string' ? v : '';
}

function num(v: unknown, fallback: number): number {
  return typeof v === 'number' && Number.isFinite(v) ? v : fallback;
}

function jsonArray(v: unknown): unknown[] {
  if (typeof v !== 'string') return [];
  try {
    const parsed: unknown = JSON.parse(v);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function firstChars(s: string, n: number): string {
  return s.length <= n ? s : s.slice(0, n);
}

/** 本机可分享的候选（三类各一列）。纯本地读，不触网。 */
export function listLocalItems(db: TeamLibraryDb): LocalCandidates {
  const rows = <T>(sql: string): T[] => db.prepare(sql).all() as T[];
  const templates = rows<{ id: string; name: string; category: string }>(
    'SELECT id, name, category FROM wa_task_templates ORDER BY updated_at DESC, created_at DESC LIMIT 201',
  );
  // zx_20261113_5 M1「隐」：**墓碑与空正文不得进候选**。
  //   实测：459 行 `memory_type='deleted'` 的正文被清空，老查询把它们按 importance 排到前列，
  //   界面一眼是「(空记忆)」，还能被分享/导入成正文。谓词用 `memory_type`（与 `MEM_LIVE_SQL`
  //   同款真源字段；不用 `deleted_at`——既有 rr 夹具的 wa_memories 没有该列）。
  const memories = rows<{ id: string; content: string; memory_type: string }>(
    `SELECT id, content, memory_type FROM wa_memories
      WHERE memory_type <> 'deleted'
        AND content IS NOT NULL AND TRIM(content) <> ''
      ORDER BY importance DESC, updated_at DESC LIMIT 201`,
  );
  const deliverables = rows<{ id: string; name: string; type: string; status: string }>(
    'SELECT id, name, type, status FROM wa_deliverables ORDER BY created_at DESC LIMIT 201',
  );
  const domainPacks = rows<{ id: string; name: string; description: string; source_project_name: string }>(
    'SELECT id, name, description, source_project_name FROM wa_domain_packs ORDER BY updated_at DESC, id LIMIT 201',
  );
  // 画像一项目一份：`localId` = `project_id`（PK；分享时据此回查）。
  const profiles = rows<{ project_id: string; project_name: string | null; origin: string; source_project_name: string; generated_at: string }>(
    `SELECT p.project_id, j.name AS project_name, p.origin, p.source_project_name, p.generated_at
       FROM wa_project_profiles p LEFT JOIN wa_projects j ON j.id = p.project_id
      ORDER BY p.generated_at DESC, p.project_id LIMIT 201`,
  );
  // 岗位：只列本机的行（启用与否如实进副标题）——"能不能被团队用"由分享动作决定，不在这里替用户筛。
  // ⚠ 旧库/裸夹具可能还没有 `wa_positions` 表（该表随岗位功能引入）⇒ **读不到就是空**，不抛。
  //   这也是"没有岗位表 ⇒ 没有岗位可分享"的如实表达，不是吞错。
  let positions: Array<{ id: string; name: string; category: string; enabled: number }> = [];
  try {
    positions = rows<{ id: string; name: string; category: string; enabled: number }>(
      'SELECT id, name, category, enabled FROM wa_positions ORDER BY updated_at DESC, id LIMIT 201',
    );
  } catch { /* 表不存在 ⇒ 空候选 */ }
  // 技能（zx_20261218_10）：只列已批准的本地技能（项目技能 + 全局技能）；draft/rejected 不冒充可分享。
  let skills: Array<{ id: string; name: string; description: string; project_name: string; scope: string }> = [];
  try {
    skills = rows<{ id: string; name: string; description: string; project_name: string; scope: string }>(
      `SELECT s.id, s.name, s.description, COALESCE(p.name, '') AS project_name, 'project' AS scope
         FROM wa_project_skills s LEFT JOIN wa_projects p ON p.id = s.project_id
        WHERE s.status = 'approved'
        UNION ALL
       SELECT g.id, g.name, g.description, '' AS project_name, 'global' AS scope
         FROM wa_skills g
        WHERE g.status = 'approved' AND (g.project_id IS NULL OR TRIM(g.project_id) = '')
        ORDER BY name LIMIT 201`,
    );
  } catch { /* 表不存在/旧库 ⇒ 空候选 */ }
  const truncated = templates.length > CANDIDATE_LIMIT || memories.length > CANDIDATE_LIMIT
    || deliverables.length > CANDIDATE_LIMIT || domainPacks.length > CANDIDATE_LIMIT
    || profiles.length > CANDIDATE_LIMIT || positions.length > CANDIDATE_LIMIT
    || skills.length > CANDIDATE_LIMIT;
  return {
    templates: templates.slice(0, CANDIDATE_LIMIT).map((r) => ({
      kind: 'template',
      localId: r.id,
      title: r.name || '(未命名模板)',
      subtitle: r.category,
    })),
    memories: memories.slice(0, CANDIDATE_LIMIT).map((r) => ({
      kind: 'memory',
      localId: r.id,
      title: firstChars(r.content || '(空记忆)', 80),
      subtitle: r.memory_type,
    })),
    deliverables: deliverables.slice(0, CANDIDATE_LIMIT).map((r) => ({
      kind: 'deliverable',
      localId: r.id,
      title: r.name || r.type,
      subtitle: [r.type, r.status].filter(Boolean).join(' · '),
    })),
    domainPacks: domainPacks.slice(0, CANDIDATE_LIMIT).map((r) => ({
      kind: 'domain_pack',
      localId: r.id,
      title: r.name || '(未命名领域包)',
      subtitle: [r.description, r.source_project_name ? `源自 ${r.source_project_name}` : ''].filter(Boolean).join(' · '),
    })),
    profiles: profiles.slice(0, CANDIDATE_LIMIT).map((r) => ({
      kind: 'project_profile',
      localId: r.project_id,
      title: r.project_name || r.project_id,
      subtitle: [
        r.origin === 'imported' ? (r.source_project_name ? `导入自 ${r.source_project_name}` : '导入画像') : '本机生成',
        r.generated_at,
      ].filter(Boolean).join(' · '),
    })),
    positions: positions.slice(0, CANDIDATE_LIMIT).map((r) => ({
      kind: 'position',
      localId: r.id,
      title: r.name || '(未命名岗位)',
      subtitle: [r.category, Number(r.enabled) === 1 ? '' : '已停用'].filter(Boolean).join(' · '),
    })),
    skills: skills.slice(0, CANDIDATE_LIMIT).map((r) => ({
      kind: 'skill',
      localId: r.id,
      title: r.name || '(未命名技能)',
      subtitle: [r.scope === 'global' ? '全局' : `项目：${r.project_name || '未知'}`, r.description].filter(Boolean).join(' · '),
    })),
    // v1 不落本机草稿：团队包在页面内临时组装后直接分享，故候选恒空。
    bundles: [],
    truncated,
  };
}

/** `POST /api/v1/team/items` 的载荷形状：**没有** `source_node_id`（来源由 ANS 从凭据派生）。 */
export interface TeamSharePayload {
  kind: TeamItemKind;
  title: string;
  body: Record<string, unknown>;
}

/** 找不到本地行时如实抛出（IPC 原样上屏，不冒充"分享成功"）。 */
export class TeamLibraryError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'TeamLibraryError';
  }
}

/** zx_20261218_10：读一条可分享的本地技能（项目技能优先，再全局技能）——只认 approved 且有步骤。 */
export function readShareableSkill(db: TeamLibraryDb, localId: string): { name: string; description: string; steps: string[]; scope: 'project' | 'global'; projectId: string } {
  const id = String(localId ?? '').trim();
  if (!id) throw new TeamLibraryError('缺少技能 id');
  try {
    const row = db.prepare(
      `SELECT s.id, s.name, s.description, s.steps_json, s.status, s.project_id
         FROM wa_project_skills s WHERE s.id = ?`,
    ).get(id) as { id?: string; name?: string; description?: string; steps_json?: string; status?: string; project_id?: string } | undefined;
    if (row?.id) {
      if (String(row.status ?? '') !== 'approved') throw new TeamLibraryError('只有已批准的项目技能才能分享');
      const steps = jsonArray(row.steps_json).filter((s): s is string => typeof s === 'string' && s.trim() !== '');
      if (steps.length === 0) throw new TeamLibraryError('技能没有步骤内容，不能分享');
      return {
        name: str(row.name), description: str(row.description), steps,
        scope: 'project', projectId: str(row.project_id),
      };
    }
  } catch (e) {
    if (e instanceof TeamLibraryError) throw e;
  }
  try {
    const row = db.prepare(
      `SELECT id, name, description, config, status FROM wa_skills
        WHERE id = ? AND (project_id IS NULL OR TRIM(project_id) = '')`,
    ).get(id) as { id?: string; name?: string; description?: string; config?: string; status?: string } | undefined;
    if (row?.id) {
      if (String(row.status ?? '') !== 'approved') throw new TeamLibraryError('只有已批准的全局技能才能分享');
      let steps: string[] = [];
      try {
        const cfg = JSON.parse(String(row.config ?? '{}')) as { instructions?: unknown };
        if (Array.isArray(cfg.instructions)) steps = cfg.instructions.filter((s): s is string => typeof s === 'string' && s.trim() !== '');
      } catch { /* 坏 config ⇒ 空步骤 ⇒ 下方拒 */ }
      if (steps.length === 0) throw new TeamLibraryError('技能没有步骤内容，不能分享');
      return { name: str(row.name), description: str(row.description), steps, scope: 'global', projectId: '' };
    }
  } catch (e) {
    if (e instanceof TeamLibraryError) throw e;
  }
  throw new TeamLibraryError(`技能不存在：${id}`);
}

/**
 * 从本地行组装共享载荷。
 * ⚠ 成果**绝不**带 `file_path`（不传文件；只在团队库留"曾经有这份成果"的元数据）。
 */
export function shareItem(db: TeamLibraryDb, kind: TeamItemKind, localId: string): TeamSharePayload {
  // zx_20261202_8：团队包不走单件分享（否则会落到成果兜底，发出一条假成果）。
  if (kind === 'bundle') throw new TeamLibraryError('团队包请走「新建团队包」入口（不走单件分享）');
  if (kind === 'template') {
    const row = db
      .prepare('SELECT id, name, category, description, subtasks, keywords FROM wa_task_templates WHERE id = ?')
      .get(localId) as
      | { name: string; category: string; description: string; subtasks: string; keywords: string }
      | undefined;
    if (!row) throw new TeamLibraryError(`模板不存在：${localId}`);
    return {
      kind,
      title: firstChars(row.name || '(未命名模板)', 200),
      body: {
        name: row.name,
        category: row.category,
        description: row.description,
        subtasks: jsonArray(row.subtasks),
        keywords: jsonArray(row.keywords),
      },
    };
  }
  if (kind === 'memory') {
    const row = db
      .prepare('SELECT content, memory_type, importance, reasoning FROM wa_memories WHERE id = ?')
      .get(localId) as { content: string; memory_type: string; importance: number; reasoning: string } | undefined;
    if (!row) throw new TeamLibraryError(`记忆不存在：${localId}`);
    // zx_20261113_5 M1：空正文（典型是删除后的墓碑）**不冒充可分享**——发出去别人也只能收到空壳。
    if (!str(row.content).trim()) throw new TeamLibraryError(`记忆内容为空，不能分享：${localId}`);
    return {
      kind,
      title: firstChars(row.content, 200),
      body: {
        content: row.content,
        memory_type: row.memory_type,
        importance: row.importance,
        reasoning: row.reasoning,
      },
    };
  }
  if (kind === 'domain_pack') {
    const row = db
      .prepare('SELECT name, description, pack_json, source_project_name FROM wa_domain_packs WHERE id = ?')
      .get(localId) as { name: string; description: string; pack_json: string; source_project_name: string } | undefined;
    if (!row) throw new TeamLibraryError(`领域包不存在：${localId}`);
    const pack = parseDomainPackJson(row.pack_json);
    // 坏包不冒充可分享：发出去别人也导入不了，等于把损坏转嫁给下一个节点。
    if (!pack || pack.sections.length === 0) throw new TeamLibraryError(`领域包内容不可用：${localId}（包体损坏或为空）`);
    return {
      kind,
      title: firstChars(row.name || pack.name || '(未命名领域包)', 200),
      // 体 = 包本身（含 version/sections/training:false/omitted_sections）；名与描述取库里行（用户可改过）。
      // B3：v2 业务域须随包同行——本白名单是手抄的，漏一字段即静默丢失（`business` 缺席时不补空壳）。
      body: {
        version: pack.version,
        name: row.name || pack.name,
        description: row.description || pack.description,
        sections: pack.sections,
        source: pack.source,
        derived_at: pack.derived_at,
        training: false,
        omitted_sections: pack.omitted_sections,
        ...(pack.business ? { business: pack.business } : {}),
      },
    };
  }
  if (kind === 'position') {
    // zx_20261115_4 M7「墙」：体 = 岗位知识包本身（四段 + **仅已采纳**经验）。
    //   复用 `buildPositionPackage`——与 Pro 的文件导出**同一份构造**，不另写一套读法
    //   （两套读法迟早分家，届时"文件带得走、团队带不走"会变成说不清的 bug）。
    const built = buildPositionPackage(db as unknown as PositionDbLike, localId);
    if (!built.ok) throw new TeamLibraryError(`岗位不可分享：${built.message}`);
    const pkg = built.value.package;
    return {
      kind,
      title: firstChars(pkg.position.name || '(未命名岗位)', 200),
      body: {
        kind: pkg.kind,
        version: pkg.version,
        exportedAt: pkg.exportedAt,
        position: pkg.position,
        // 只带**可被采纳**的经验；待审/已拒的属于某台机器的私账，不该随团队流出去。
        lessons: pkg.lessons,
        // zx_20261204_2 S5-B：可调用技能随团队包一起走（导入侧固定落 draft，不绕过审批）。
        positionSkills: pkg.positionSkills,
      },
    };
  }

  if (kind === 'skill') {
    const sk = readShareableSkill(db, localId);
    return {
      kind,
      title: firstChars(sk.name || '(未命名技能)', 200),
      body: { name: sk.name, description: sk.description, steps: sk.steps },
    };
  }

  if (kind === 'project_profile') {
    // `localId` = 项目 id（画像一项目一份）。
    const stored = readProjectProfile(db as never, localId);
    // 无画像/坏 JSON 不冒充可分享：发出去别人也只能判成坏包。
    if (!stored) throw new TeamLibraryError(`项目画像不存在或已损坏：${localId}`);
    const row = db.prepare('SELECT name FROM wa_projects WHERE id = ?').get(localId) as { name?: string } | undefined;
    const projectName = str(row?.name) || localId;
    return {
      kind,
      title: firstChars(projectName, 200),
      // 体只带画像本身与出处项目名——**不含**本机路径、不含本机项目 id 之外的隐私面。
      body: {
        version: stored.profile.version,
        profile: stored.profile,
        source_project_name: projectName,
      },
    };
  }

  const row = db
    .prepare('SELECT type, name, description, status, project_id, task_id FROM wa_deliverables WHERE id = ?')
    .get(localId) as
    | { type: string; name: string; description: string; status: string; project_id: string | null; task_id: string | null }
    | undefined;
  if (!row) throw new TeamLibraryError(`成果不存在：${localId}`);
  return {
    kind: 'deliverable',
    title: firstChars(row.name || row.type || '(未命名成果)', 200),
    // 只共享元数据——`file_path` 刻意不查、不带。
    body: {
      type: row.type,
      name: row.name,
      description: row.description,
      status: row.status,
    },
  };
}

// ============================================================
// zx_20261113_5 M2「见」：可读预览——与分享载荷**同一次组装**
// ============================================================
// 为什么在这里：`shareItem` 已经会按 kind 组装出「真正会发出去的东西」。
//   预览若另写一份读法，就会出现"看到的"与"发出去的"两套口径（也正是本轮要治的病）。
//   故 `previewLocalItem` = `shareItem` → `previewTeamBody`；远端由 renderer 交回 body 走同一映射。

export interface TeamPreviewRow {
  label: string;
  value: string;
}

export interface TeamPreviewSection {
  label: string;
  content: string;
}

export interface TeamPreview {
  kind: TeamItemKind;
  title: string;
  /** 元数据行（空值不占行——不编「无」）。 */
  rows: TeamPreviewRow[];
  /** 内容节（每节一段可读正文）。 */
  sections: TeamPreviewSection[];
  /** 非空 = 如实说明（如成果只元数据、包体有节被省略）。 */
  note?: string;
}

function rowsOf(pairs: Array<[string, unknown]>): TeamPreviewRow[] {
  const out: TeamPreviewRow[] = [];
  for (const [label, v] of pairs) {
    if (v === null || v === undefined) continue;
    const value = typeof v === 'string' ? v : String(v);
    if (!value.trim()) continue;
    out.push({ label, value });
  }
  return out;
}

function listText(v: unknown): string {
  if (!Array.isArray(v)) return '';
  return v
    .map((x) => (typeof x === 'string' ? x : JSON.stringify(x)))
    .map((s) => s.trim())
    .filter((s) => s !== '')
    .join('\n');
}

function asRecord(v: unknown): Record<string, unknown> {
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
}

/** 把分享载荷的 body 映射成可读预览。**不读库、不写库**；坏形状只会少几节，不抛。 */
export function previewTeamBody(kind: TeamItemKind, title: string, body: Record<string, unknown>): TeamPreview {
  const out: TeamPreview = { kind, title: str(title), rows: [], sections: [] };
  if (kind === 'template') {
    out.rows = rowsOf([
      ['分类', str(body.category)],
      ['描述', str(body.description)],
    ]);
    const subtasks = listText(body.subtasks);
    if (subtasks) out.sections.push({ label: '子任务', content: subtasks });
    const keywords = listText(body.keywords);
    if (keywords) out.sections.push({ label: '关键词', content: keywords });
    return out;
  }
  if (kind === 'memory') {
    out.rows = rowsOf([
      ['类型', str(body.memory_type)],
      ['重要度', body.importance],
    ]);
    const content = str(body.content);
    if (content) out.sections.push({ label: '内容', content });
    const reasoning = str(body.reasoning);
    if (reasoning) out.sections.push({ label: '理由', content: reasoning });
    return out;
  }
  if (kind === 'domain_pack') {
    const sections = Array.isArray(body.sections) ? body.sections : [];
    const chars = sections.reduce(
      (n, s) => n + str(asRecord(s).content).length,
      0,
    );
    const source = asRecord(body.source);
    out.rows = rowsOf([
      ['节数', sections.length],
      ['字数', chars],
      ['出处项目', str(source.project_name)],
      ['版本', body.version],
    ]);
    for (const s of sections) {
      const sec = asRecord(s);
      const key = str(sec.section);
      const content = str(sec.content);
      if (!content) continue;
      out.sections.push({
        label: DOMAIN_PACK_SECTION_LABEL[key as keyof typeof DOMAIN_PACK_SECTION_LABEL] ?? key,
        content,
      });
    }
    const biz = asRecord(body.business);
    const bizTerms = Array.isArray(biz.terms) ? biz.terms : [];
    const bizRules = Array.isArray(biz.rules) ? biz.rules : [];
    const bizScenes = Array.isArray(biz.scenarios) ? biz.scenarios : [];
    if (bizTerms.length || bizRules.length || bizScenes.length) {
      const lines: string[] = [];
      for (const t of bizTerms) {
        const term = asRecord(t);
        const meaning = str(term.meaning);
        lines.push(`概念：${str(term.term)}${meaning ? ` —— ${meaning}` : ''}`);
      }
      for (const r of bizRules) lines.push(`规则：${str(asRecord(r).rule)}`);
      for (const s of bizScenes) lines.push(`场景：${str(asRecord(s).scenario)}`);
      out.sections.push({ label: '业务域', content: lines.filter((l) => l.trim() !== '概念：').join('\n') });
    }
    const omitted = Array.isArray(body.omitted_sections) ? body.omitted_sections.map((x) => str(x)) : [];
    if (omitted.length) out.note = `超体量上限，未携带的节：${omitted.join(' / ')}`;
    return out;
  }
  if (kind === 'position') {
    // 岗位：四段各占一节，经验单独一节（**只列已采纳**——分享体里本来就只有这些）。
    const pos = asRecord(body.position);
    out.rows = rowsOf([
      ['分类', str(pos.category)],
      ['描述', str(pos.description)],
    ]);
    const rules = listText(pos.rules);
    if (rules) out.sections.push({ label: '规范', content: rules });
    const skills = listText(pos.skills);
    if (skills) out.sections.push({ label: '技能', content: skills });
    const knowledge = listText(pos.knowledge);
    if (knowledge) out.sections.push({ label: '知识', content: knowledge });
    const lessons = Array.isArray(body.lessons)
      ? body.lessons.map((l) => str(asRecord(l).content)).filter((c) => c !== '')
      : [];
    if (lessons.length > 0) out.sections.push({ label: `已采纳经验（${lessons.length} 条）`, content: lessons.join('\n') });
    // zx_20261120_3 M4：可调用技能随包共享；导入一律落 draft（预览如实说“待审批才可调用”）。
    const pskills = Array.isArray(body.positionSkills) ? body.positionSkills : [];
    if (pskills.length > 0) {
      const lines = pskills.map((s) => {
        const o = asRecord(s);
        const desc = str(o.description);
        return `${str(o.name)}${desc ? `：${desc}` : ''}`;
      }).filter((l) => l.trim() !== '');
      if (lines.length > 0) out.sections.push({ label: `可调用技能（${lines.length}）`, content: lines.join('\n') });
    }
    out.note = '导入后四段只补不覆盖；经验一律落为待审候选，技能一律落待审批草案；批准/采纳后才注入或可调用。';
    return out;
  }
  if (kind === 'skill') {
    const steps = Array.isArray(body.steps) ? body.steps.map((x) => str(x)).filter((s) => s.trim() !== '') : [];
    out.rows = rowsOf([
      ['说明', str(body.description)],
      ['步骤数', steps.length],
    ]);
    if (steps.length > 0) out.sections.push({ label: '步骤', content: steps.map((s, i) => `${i + 1}. ${s}`).join('\n') });
    out.note = '导入后落目标项目为待审批草案（不绕过审批）；在「技能」页批准后才可调用。';
    return out;
  }
  if (kind === 'project_profile') {
    const profile = asRecord(body.profile);
    const runtime = asRecord(profile.runtime);
    const tasks = asRecord(runtime.tasks);
    const deliverables = asRecord(runtime.deliverables);
    const calls = asRecord(runtime.calls);
    out.rows = rowsOf([
      ['版本', profile.version],
      ['出处项目', str(body.source_project_name)],
      ['生成时间', str(profile.generatedAt)],
    ]);
    const terms = str(profile.terms);
    if (terms) out.sections.push({ label: '术语', content: terms });
    const acceptance = str(profile.acceptance);
    if (acceptance) out.sections.push({ label: '验收', content: acceptance });
    const recipes = str(profile.recipes);
    if (recipes) out.sections.push({ label: '配方', content: recipes });
    const lessons = Array.isArray(profile.lessons) ? profile.lessons.map((x) => str(x)).filter(Boolean) : [];
    if (lessons.length) out.sections.push({ label: '教训', content: lessons.join('\n') });
    const runtimeLines: string[] = [];
    if (tasks.total !== undefined) runtimeLines.push(`任务 ${str(tasks.total)}（完成 ${str(tasks.completed)} / 失败 ${str(tasks.failed)} / 进行 ${str(tasks.active)}）`);
    if (deliverables.total !== undefined) runtimeLines.push(`成果 ${str(deliverables.total)}`);
    if (calls.total !== undefined) runtimeLines.push(`外部调用 ${str(calls.total)}（成功 ${str(calls.ok)} / 失败 ${str(calls.failed)}）`);
    if (runtimeLines.length) out.sections.push({ label: '运行面', content: runtimeLines.join('\n') });
    return out;
  }
  if (kind === 'bundle') {
    // zx_20261202_8：团队包 = manifest + 一组岗位/模板。**不 import team-bundle**（会与
    //   `importItem` 形成循环依赖），按形状防御性读取；坏形状只少几节，不抛。
    const manifest = asRecord(body.manifest);
    const components = asRecord(body.components);
    const positions = Array.isArray(components.positions) ? components.positions : [];
    const templates = Array.isArray(components.templates) ? components.templates : [];
    const requires = asRecord(manifest.requires);
    const mcp = Array.isArray(requires.mcpServers)
      ? requires.mcpServers.map((x) => str(x)).filter(Boolean)
      : [];
    out.rows = rowsOf([
      ['版本', str(manifest.version)],
      ['标识', str(manifest.id)],
      ['最低应用版本', str(manifest.minAppVersion) || '不限'],
      ['依赖 MCP', mcp.length > 0 ? mcp.join('、') : '无硬依赖'],
    ]);
    const posLines = positions.map((p) => {
      const po = asRecord(p);
      const pos = asRecord(po.position);
      const lessons = Array.isArray(po.lessons) ? po.lessons.length : 0;
      return `${str(pos.name) || '(未命名岗位)'} · ${str(pos.category)} · ${lessons} 条经验`;
    });
    if (posLines.length > 0) {
      out.sections.push({ label: `岗位（${posLines.length}）`, content: posLines.join('\n') });
    }
    const skills = Array.isArray(components.skills) ? components.skills : [];
    // zx_20261218_10：团队包内技能（与岗位/模板同列，导入落目标项目待审批草案）。
    if (skills.length > 0) {
      const lines = skills.map((s) => {
        const so = asRecord(s);
        const desc = str(so.description);
        const steps = Array.isArray(so.steps) ? so.steps.length : 0;
        return `${str(so.name) || '(未命名技能)'}${desc ? ` · ${desc}` : ''}${steps > 0 ? `（${steps} 步）` : ''}`;
      });
      out.sections.push({ label: `技能（${skills.length}）`, content: lines.join('\n') });
    }
    // zx_20261203_3：工作流——每个模板先一行，再逐步列出「步骤 ← 角色（依赖）」。
    if (templates.length > 0) {
      const lines: string[] = [];
      for (const t of templates) {
        const to = asRecord(t);
        const steps = Array.isArray(to.subtasks) ? to.subtasks : [];
        lines.push(`${str(to.name) || '(未命名模板)'} · ${str(to.category)}${steps.length > 0 ? `（${steps.length} 步）` : ''}`);
        steps.forEach((s, index) => {
          const step = asRecord(s);
          const role = str(step.position).trim();
          const deps = Array.isArray(step.dependsOn)
            ? step.dependsOn.map((d) => `#${String(d)}`).join('、')
            : '';
          lines.push(`  ${index + 1}. ${str(step.title) || '(未命名步骤)'} ← ${role || '继承/自动'}${deps ? `（依赖 ${deps}）` : ''}`);
        });
      }
      out.sections.push({ label: `工作流（模板 ${templates.length}）`, content: lines.join('\n') });
    }
    const desc = str(manifest.description);
    if (desc) out.sections.push({ label: '说明', content: desc });
    out.note = '安装 = 原子导入全部组件；缺依赖整包拒；卸载只解绑、不删组件。';
    return out;
  }
  // deliverable：只元数据
  out.rows = rowsOf([
    ['类型', str(body.type)],
    ['状态', str(body.status)],
    ['描述', str(body.description)],
  ]);
  out.note = '成果只共享元数据，不含文件内容。';
  return out;
}

/**
 * 本机候选的可读预览。走**既有** `shareItem` 的组装：
 * 分享会被拒的（空记忆 / 坏包 / 坏画像），预览同样如实拒——不另给一条"看得到但发不出"的路。
 */
export function previewLocalItem(db: TeamLibraryDb, kind: TeamItemKind, localId: string): TeamPreview {
  const payload = shareItem(db, kind, localId);
  return previewTeamBody(kind, payload.title, payload.body);
}

function requireBody(item: TeamItem): Record<string, unknown> {
  const body = item?.body;
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw new TeamLibraryError('共享条目缺少可用的 body（ANS 行可能已损坏）');
  }
  return body as Record<string, unknown>;
}

/**
 * 把远端条目落到本地。
 *   template    → `wa_task_templates(source='team_library')`
 *   memory      → `wa_memories(memory_type='semantic', source='team_library')`
 *   deliverable → `wa_deliverables(file_path=NULL, status='draft')`（只元数据）
 *   domain_pack → `wa_domain_packs`（一份新资产；**不**写启用映射，导入≠启用）
 * 返回新行 id 与落点，供界面如实回报。
 */
export function importItem(
  db: TeamLibraryDb,
  item: TeamItem,
  opts: { projectId?: string | null; inTransaction?: boolean } = {},
): { id: string; kind: TeamItemKind; target: string } {
  const kind = item?.kind;
  if (!isTeamItemKind(kind)) throw new TeamLibraryError(`未知的共享类型：${String(kind)}`);
  // zx_20261202_8：团队包是**一组件**安装单元，不走单件导入（否则会落到成果兜底）。
  if (kind === 'bundle') throw new TeamLibraryError('团队包请走「安装团队包」入口（不走单件导入）');
  const body = requireBody(item);
  const projectId = opts.projectId ?? null;
  const id = randomUUID();

  if (kind === 'template') {
    // zx_20261101_1 M4「授」：团队库导入的模板同样算**用户新增**（`source='team_library'` 计入额度），
    //   到顶按本模块既有错误形状拒；已导入的模板一条不删（与记忆分支同形）。
    const verdict = capacityRefusal(resolveLicenseTier(db), 'maxTaskTemplates', countTaskTemplates(db));
    if (!verdict.ok) throw new TeamLibraryError(verdict.note);
    db.prepare(
      'INSERT INTO wa_task_templates (id, name, category, description, subtasks, keywords, status, priority, source) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
    ).run(
      id,
      str(body.name) || item.title,
      str(body.category) || 'shared',
      str(body.description),
      JSON.stringify(Array.isArray(body.subtasks) ? body.subtasks : []),
      JSON.stringify(Array.isArray(body.keywords) ? body.keywords : []),
      'active',
      0,
      'team_library',
    );
    return { id, kind, target: 'wa_task_templates' };
  }

  if (kind === 'domain_pack') {
    // ⚠ `parseDomainPackJson` 收的是**原始 JSON 串**（它自己 `JSON.parse`）；这里 body 已是对象，
    //   必须序列化再交——直接传对象会被 `String()` 成 `[object Object]` 判成坏包（实测踩过）。
    const pack = parseDomainPackJson(JSON.stringify(body));
    if (!pack || pack.sections.length === 0) {
      throw new TeamLibraryError('共享条目不是合法的领域包（缺 sections 或节名未知）');
    }
    const name = (pack.name || item.title || '(未命名领域包)').slice(0, 120);
    const description = pack.description.slice(0, 300);
    // 来源项目 id 是**分享方本机**的 id，跨机无意义 ⇒ 置空；只留项目名作出处。
    // ⚠ **不写** `wa_project_domain_packs`：导入是"把东西放进库"，启用才是"拿到本项目用"。
    db.prepare(
      `INSERT INTO wa_domain_packs (id, name, description, pack_json, source_project_id, source_project_name, created_at, updated_at)
       VALUES (?, ?, ?, ?, NULL, ?, datetime('now'), datetime('now'))`,
    ).run(
      id,
      name,
      description,
      JSON.stringify({ ...pack, name, description, source: { project_id: '', project_name: pack.source.project_name } }),
      pack.source.project_name,
    );
    return { id, kind, target: 'wa_domain_packs' };
  }

  if (kind === 'memory') {
    // zx_20261113_5 M1：空内容不导入——不再回落成 `item.title`（那会把一条空壳"洗"成正文）。
    const content = str(body.content);
    if (!content.trim()) throw new TeamLibraryError('共享条目不是可用的记忆（内容为空）');
    // zx_20261030_1 M5「限」：团队共享库**导入**的记忆总条数（`source='team_library'`）受档位上限约束。
    //   到顶即按本模块既有错误形状拒（`TeamLibraryError`，IPC 原样上屏）；已导入的记忆一条不删。
    const verdict = capacityRefusal(resolveLicenseTier(db), 'maxTeamLibraryMemories', countTeamLibraryMemories(db));
    if (!verdict.ok) throw new TeamLibraryError(verdict.note);
    db.prepare(
      'INSERT INTO wa_memories (id, project_id, task_id, content, memory_type, importance, source, reasoning, updated_at) VALUES (?, ?, NULL, ?, ?, ?, ?, ?, datetime(\'now\'))',
    ).run(
      id,
      projectId,
      content,
      'semantic',
      num(body.importance, 0.5),
      'team_library',
      str(body.reasoning),
    );
    return { id, kind, target: 'wa_memories' };
  }

  if (kind === 'position') {
    // zx_20261115_4 M7「墙」：体即岗位知识包，走**同一份解析与落库**（merge 语义 + 经验一律待审）。
    //   `parsePositionPackage` 会校验 kind/version/条数/长度——坏包如实拒，不把损坏转嫁给下一个节点。
    const parsed = parsePositionPackage(JSON.stringify(body));
    if (!parsed.ok) throw new TeamLibraryError(`共享条目不是合法的岗位知识包：${parsed.message}`);
    const r = importPositionPackage(db as unknown as PositionDbLike, parsed.value, 'merge', '', new Date().toISOString(), {
      inTransaction: opts.inTransaction === true,
    });
    if (!r.ok) throw new TeamLibraryError(`岗位导入失败：${r.message}`);
    return { id: r.value.position.id, kind, target: 'wa_positions' };
  }

  if (kind === 'skill') {
    if (!projectId) throw new TeamLibraryError('导入技能须指定目标项目（技能依附于项目，不落全局库）');
    const name = str(body.name).trim();
    if (!name) throw new TeamLibraryError('共享条目缺少技能名称');
    const stepsRaw = Array.isArray(body.steps) ? body.steps : [];
    const steps = stepsRaw.filter((s): s is string => typeof s === 'string' && s.trim() !== '');
    const r = createProjectSkillDraft(db as never, {
      projectId,
      name,
      description: str(body.description),
      steps,
      source: 'team_library',
    });
    if (!r.ok) {
      if (r.code === 'DUPLICATE') throw new TeamLibraryError(`目标项目已有同名技能「${name}」`);
      throw new TeamLibraryError(r.code === 'NOT_FOUND' ? '目标项目不存在，无法导入技能' : `技能导入失败：${r.message}`);
    }
    return { id: r.skill.id, kind, target: 'wa_project_skills' };
  }

  if (kind === 'project_profile') {
    if (!projectId) throw new TeamLibraryError('导入项目画像须指定目标项目（画像依附于本项目，不落全局库）');
    const exists = db.prepare('SELECT 1 AS ok FROM wa_projects WHERE id = ?').get(projectId) as { ok?: number } | undefined;
    if (!exists) throw new TeamLibraryError(`目标项目不存在：${projectId}`);
    // 体形：`{version, profile, source_project_name}`；也接受直接给画像对象（兼容手工载荷）。
    const profile = parseProjectProfileJson(body.profile ?? body);
    if (!profile) throw new TeamLibraryError('共享条目不是合法的项目画像（版本不符或结构缺失）');
    const outcome = insertImportedProfile(db as never, projectId, profile, {
      sourceProjectName: str(body.source_project_name) || item.title,
    });
    // 不覆盖：同版/异版都如实拒（异版可能含目标项目自己的新事实，覆盖代价高）。
    if (outcome === 'conflict') {
      throw new TeamLibraryError('目标项目已有另一版画像——未覆盖（可先删除/重新生成后再导入）');
    }
    if (outcome === 'skipped') {
      throw new TeamLibraryError('目标项目已有同一版画像（内容相同，无需重复导入）');
    }
    // **不启用**：导入只是把画像放进本项目，启用仍是用户在本机的显式动作。
    return { id: projectId, kind, target: 'wa_project_profiles' };
  }

  db.prepare(
    'INSERT INTO wa_deliverables (id, project_id, task_id, type, name, description, file_path, status) VALUES (?, ?, NULL, ?, ?, ?, NULL, ?)',
  ).run(
    id,
    projectId,
    str(body.type) || 'doc',
    str(body.name) || item.title,
    str(body.description),
    'draft',
  );
  return { id, kind, target: 'wa_deliverables' };
}
