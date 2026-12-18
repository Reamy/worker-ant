/**
 * zx_20261017_1 批六: **团队共享库**的词表与硬边界——ANS 路由与桌面 core **同引这一份**。
 *
 * 上限若两侧各写一套，改一次就要改两处，且必漏一处（承 `feedback_enum_value_sweep_readers`）。
 * 故 kinds / 标题长度 / body 字节数 / 单节点条数只在此处定义；两侧只引用，不复刻。
 */

/**
 * 共享件八类：任务模板 / 记忆 / 成果元数据 / 领域包 / 项目画像（zx_20261022_3 批八）/
 * 岗位（zx_20261115_4 M7：四段 + 已采纳经验——岗位是组织资产，不是个人收藏）/
 * 技能（zx_20261218_10：本机已批准技能可独立共享；导入落目标项目待审批草案）/
 * 团队包（zx_20261202_8：manifest + 一组岗位/模板/技能的可安装单元）。
 * ⚠ 新增一类须穷举全部读取谓词：ANS 路由（kind 校验与拒因文案）、`core/team-library.ts`
 *   （候选/分享/导入三分支）、`ipc/team.ipc.ts`、`renderer/.../TeamLibraryPage.tsx`（列由本表派生）。
 */
export const TEAM_ITEM_KINDS = [
  'template',
  'memory',
  'deliverable',
  'domain_pack',
  'project_profile',
  'position',
  'skill',
  'bundle',
] as const;
export type TeamItemKind = (typeof TEAM_ITEM_KINDS)[number];

export function isTeamItemKind(v: unknown): v is TeamItemKind {
  return typeof v === 'string' && (TEAM_ITEM_KINDS as readonly string[]).includes(v);
}

/** 标题上限（字符数，不含任何隐式截断——超了如实拒）。 */
export const TEAM_ITEM_MAX_TITLE = 200;
/** 载荷上限（`JSON.stringify(body)` 的 UTF-8 字节数）。 */
export const TEAM_ITEM_MAX_BODY_BYTES = 64 * 1024;
/** 团队包载荷上限：一包内含多岗位/模板，64KB 不够；仍远小于单节点总量。 */
export const TEAM_ITEM_MAX_BODY_BYTES_BUNDLE = 512 * 1024;
/** 按类型的载荷上限（缺省 64KB，`bundle` 512KB）。新增类型须在此表落一项（编译期强制）。 */
export const TEAM_ITEM_MAX_BODY_BYTES_BY_KIND: Record<TeamItemKind, number> = {
  template: TEAM_ITEM_MAX_BODY_BYTES,
  memory: TEAM_ITEM_MAX_BODY_BYTES,
  deliverable: TEAM_ITEM_MAX_BODY_BYTES,
  domain_pack: TEAM_ITEM_MAX_BODY_BYTES,
  project_profile: TEAM_ITEM_MAX_BODY_BYTES,
  position: TEAM_ITEM_MAX_BODY_BYTES,
  skill: TEAM_ITEM_MAX_BODY_BYTES,
  bundle: TEAM_ITEM_MAX_BODY_BYTES_BUNDLE,
};
/** 取某类型的载荷上限（ANS 写口唯一调用点；改刻度只改上表）。 */
export function maxBodyBytesForKind(kind: TeamItemKind): number {
  return TEAM_ITEM_MAX_BODY_BYTES_BY_KIND[kind];
}
/** 单节点上限（**每个来源节点**自己的条数，不是全局）。 */
export const TEAM_ITEM_MAX_PER_NODE = 500;

/** 上屏的人话类型名（键类型取 `TeamItemKind` ⇒ 漏一项是编译期错）。 */
export const TEAM_ITEM_KIND_LABEL: Record<TeamItemKind, string> = {
  template: '任务模板',
  memory: '记忆',
  deliverable: '成果',
  domain_pack: '领域包',
  project_profile: '项目画像',
  position: '岗位',
  skill: '技能',
  bundle: '团队包',
};

/** `POST /api/v1/team/items` 的请求体：**没有 `source_node_id`**——来源只由凭据派生。 */
export interface TeamItemInput {
  kind: TeamItemKind;
  title: string;
  body: Record<string, unknown>;
}

/** 落库行（`body` 读面已解出为对象）。 */
export interface TeamItem {
  id: string;
  kind: TeamItemKind;
  title: string;
  body: Record<string, unknown>;
  source_node_id: string;
  created_at: string;
  updated_at: string;
}
