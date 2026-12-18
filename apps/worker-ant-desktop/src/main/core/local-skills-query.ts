/**
 * zx_20261218_9：本地技能（全局 + 项目）分页查询的**唯一实现**（零 electron，rr 可直跑真实现）。
 *
 * 病根：`admin.ipc.ts` 的 `skills:list` 两条 SQL 硬写 `LIMIT 100` / `LIMIT 200` 且无 offset/total，
 *   超过上限的技能永远看不到；两表拼接也无统一排序。
 * 改法：`wa_skills`（全局）+ `wa_project_skills`（项目）`UNION ALL` 按 `created_at DESC` 统一排序，
 *   支持 `limit/offset` 并返回 `total/limit/offset/has_more`；无参数时保持旧调用「全量」语义（不再截 100/200）。
 */

export interface SkillListPageInput {
  limit?: unknown;
  offset?: unknown;
}

export interface SkillListPage {
  limit: number | null;
  offset: number;
}

export const SKILL_LIST_MAX_LIMIT = 200;

/** 解析分页入参：limit 缺省/非法 ⇒ null（全量）；有效值夹在 1..200；offset 非负。 */
export function parseSkillListPage(input?: SkillListPageInput | null): SkillListPage {
  const rawOffset = Number(input?.offset);
  const offset = Number.isFinite(rawOffset) && rawOffset > 0 ? Math.floor(rawOffset) : 0;
  const rawLimit = input?.limit;
  if (rawLimit === undefined || rawLimit === null || String(rawLimit).trim() === '') return { limit: null, offset };
  const n = Number(rawLimit);
  if (!Number.isFinite(n) || n <= 0) return { limit: null, offset };
  return { limit: Math.min(Math.floor(n), SKILL_LIST_MAX_LIMIT), offset };
}

export interface SkillListDb {
  prepare(sql: string): { all(...args: unknown[]): unknown[]; get(...args: unknown[]): unknown };
}

export interface LocalSkillsPageResult {
  skills: Array<Record<string, unknown>>;
  total: number;
  limit: number | null;
  offset: number;
  has_more: boolean;
}

const SKILLS_UNION_SQL = `
  SELECT id, name, description, category, status, created_at,
         '' AS project_id, '' AS project_name, 'global' AS scope
    FROM wa_skills
   WHERE status != 'draft' AND (project_id IS NULL OR TRIM(project_id) = '')
  UNION ALL
  -- zx_20261218_11：wa_project_skills 生产表没有 category 列（旧查询写 s.category 必抛 no such column ⇒ 本地技能恒空）；
  --   项目技能统一以空串占位，全局技能保留自身 category，UNION 列数/类型对齐。
  SELECT s.id, s.name, s.description, '' AS category, s.status, s.created_at,
         s.project_id, COALESCE(p.name, '') AS project_name, 'project' AS scope
    FROM wa_project_skills s
    LEFT JOIN wa_projects p ON p.id = s.project_id
   WHERE s.status != 'draft'
  ORDER BY created_at DESC
`;

export function queryLocalSkills(db: SkillListDb, input?: SkillListPageInput | null): LocalSkillsPageResult {
  const page = parseSkillListPage(input);
  const totalRow = db.prepare(
    `SELECT (
       (SELECT COUNT(*) FROM wa_skills WHERE status != 'draft' AND (project_id IS NULL OR TRIM(project_id) = ''))
       + (SELECT COUNT(*) FROM wa_project_skills WHERE status != 'draft')
     ) AS c`,
  ).get() as { c?: number } | undefined;
  const total = Number(totalRow?.c) || 0;
  const skills = (
    page.limit === null
      ? db.prepare(SKILLS_UNION_SQL).all()
      : db.prepare(`${SKILLS_UNION_SQL} LIMIT ? OFFSET ?`).all(page.limit, page.offset)
  ) as Array<Record<string, unknown>>;
  return {
    skills,
    total,
    limit: page.limit,
    offset: page.offset,
    has_more: page.offset + skills.length < total,
  };
}
