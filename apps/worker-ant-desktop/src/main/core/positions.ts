/**
 * zx_20261112_1 B1「岗」: **岗位**的单一真源（DDL + 纯函数 + 有界注入）。
 *
 * 岗位是长期在岗的知识载体，不是一次性子代理：说明 / 规范 / 技能 / 知识四段常驻，
 * 项目可启用、任务可指派；执行期只注入**有界**一段（≤1200 字），收口只生成**候选**经验。
 *
 * 三条纪律：
 *   ① 注入有硬上限：说明 > 规范 > 技能 > 知识 > 经验，超预算就整段不注入（不截半句）。
 *   ② 经验只从「已完成且验收通过」的任务生成候选，且**人工采纳**后才进入注入。
 *   ③ 本模块零 electron / 零网络：rr 用 node:sqlite 内存库直跑真逻辑。
 */
import type Database from 'better-sqlite3';
import { goalEvidenceOf, type AcceptanceCheckLike } from './acceptance-check.js';
// zx_20261112_1 B2: 外派键名只引一处真源（不在本文件手抄 `assigned_node_id`）。走零依赖落点，
//   避免把 node-orchestrate → node-identity 的 node:crypto 链带进渲染层构建。
import { REMOTE_ASSIGN_NODE_KEY } from './remote-assign-key.js';
// zx_20261113_1 B2: 「哪些记忆还活着」只引一处真源——岗位教训读复盘时不得手抄 `!= 'archived'`。
import { MEM_LIVE_SQL } from './memory-lifecycle.js';
// zx_20261127_10 DSP-1：`position.auto_apply_top` 的读口（**缺省关**）。
import { readBoolSettingDefaultOff } from './settings-bool.js';
// zx_20261202_5 S5：能力卡 v2 字段的**类型**（仅 type import，避免运行期反向依赖）。
import type { PositionCardModelBinding, PositionCardDataScope, PositionCardApproval, PositionCardTemplate } from './position-card.js';
// zx_20261127_10 ST-2：三档句读的唯一实现（写侧）。
import { appendActionHint } from './lesson-text.js';

/** 表 DDL 单一真源：`database.ts` 与 rr 夹具同引这一份。 */
export const POSITIONS_DDL = `
  CREATE TABLE IF NOT EXISTS wa_positions (
    id TEXT PRIMARY KEY, name TEXT NOT NULL UNIQUE, category TEXT NOT NULL DEFAULT 'custom',
    description TEXT NOT NULL DEFAULT '',
    skills_json TEXT NOT NULL DEFAULT '[]',
    rules_json TEXT NOT NULL DEFAULT '[]',
    knowledge_json TEXT NOT NULL DEFAULT '[]',
    -- zx_20261115_1 M1「职」：岗位从"四段自由文本"长出**能约束执行**的三项。
    --   每个字段都有唯一读口（见 §M1 表）；无读口的字段不加（维特根斯坦·意义即用法）。
    tools_json TEXT NOT NULL DEFAULT '[]',
    mcp_json TEXT NOT NULL DEFAULT '[]',
    sandbox_scope TEXT NOT NULL DEFAULT '',
    -- zx_20261202_5 S5：能力卡 v2 字段（nullable；没声明就是没声明，不补默认值）。
    duties_json TEXT NOT NULL DEFAULT '[]',
    models_json TEXT NOT NULL DEFAULT '[]',
    data_scope_json TEXT,
    approval_chain_json TEXT NOT NULL DEFAULT '[]',
    deliverable_templates_json TEXT NOT NULL DEFAULT '[]',
    -- 岗位是否参与跨机派单：0 ⇒ 该岗位的任务不出本机（拒因 position-local-only）。
    participate INTEGER NOT NULL DEFAULT 1,
    enabled INTEGER NOT NULL DEFAULT 1,
    builtin INTEGER NOT NULL DEFAULT 0,
    version INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE TABLE IF NOT EXISTS wa_project_positions (
    project_id TEXT NOT NULL, position_id TEXT NOT NULL, enabled INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    PRIMARY KEY (project_id, position_id)
  );
  CREATE TABLE IF NOT EXISTS wa_position_lessons (
    id TEXT PRIMARY KEY, position_id TEXT NOT NULL, task_id TEXT NOT NULL, project_id TEXT NOT NULL,
    content TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'pending',
    -- zx_20261113_1 B2：来源三态—— retrospect（复盘可迁移教训）/ summary（项目摘要降级）/ imported（导入候选）。
    source TEXT NOT NULL DEFAULT 'summary',
    -- 可迁移标记：只有 1 才进入岗位注入与晋升；项目摘要与不可复用教训留档但不冒充岗位规范。
    reusable INTEGER NOT NULL DEFAULT 0,
    -- 晋升去向（rules/skills/knowledge）与时刻；非空即不再作为"经验"重复注入。
    promoted_to TEXT, promoted_at TEXT,
    -- 来源边界：local（本机任务沉淀）/ imported（岗位知识包导入，永不自动采纳）。
    origin TEXT NOT NULL DEFAULT 'local',
    -- zx_20261120_3 M3「积·命」：生命周期四件套（适用条件 / 本机验证时刻 / 被替代 / 退役）。
    applies_to TEXT NOT NULL DEFAULT '',
    verified_at TEXT,
    superseded_by TEXT,
    retired_at TEXT,
    retire_reason TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    decided_at TEXT, decided_by TEXT,
    UNIQUE(position_id, task_id)
  );
  CREATE INDEX IF NOT EXISTS idx_wa_position_lessons_pos_status ON wa_position_lessons(position_id, status);
  -- zx_20261113_1 B6「商」：岗位知识包导入回执（可核对"这次导入了什么"）。
  CREATE TABLE IF NOT EXISTS wa_position_imports (
    id TEXT PRIMARY KEY, position_id TEXT NOT NULL, file_name TEXT NOT NULL DEFAULT '',
    mode TEXT NOT NULL, added_sections INTEGER NOT NULL DEFAULT 0,
    added_lessons INTEGER NOT NULL DEFAULT 0, skipped_lessons INTEGER NOT NULL DEFAULT 0,
    -- zx_20261120_3 M4：包 v2 技能导入回执（一律落 draft）。
    added_skills INTEGER NOT NULL DEFAULT 0, skipped_skills INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
`;

export const POSITION_NAME_MAX = 80;
export const POSITION_CATEGORY_MAX = 40;
export const POSITION_DESCRIPTION_MAX = 800;
export const POSITION_LIST_MAX = 20;
export const POSITION_ITEM_MAX = 200;
export const POSITION_BLOCK_MAX = 1200;
export const POSITION_LESSON_MAX = 300;
export const POSITION_DISPATCH_SUMMARY_MAX = 600;

/**
 * zx_20261115_1 M1：岗位沙箱档（空串 = 继承项目设置）。
 *
 * **单调不放宽**：岗位只能把沙箱**调严**，不能调松——`strict` 可覆盖项目的 `workspace`，
 * 而 `workspace` 不得把项目的 `strict` 放宽回 `workspace`。判据见 `narrowSandboxScope`。
 */
export const POSITION_SANDBOX_SCOPES = ['', 'strict', 'workspace', 'off'] as const;
export type PositionSandboxScope = (typeof POSITION_SANDBOX_SCOPES)[number];
export function isPositionSandboxScope(raw: unknown): raw is PositionSandboxScope {
  return typeof raw === 'string' && (POSITION_SANDBOX_SCOPES as readonly string[]).includes(raw);
}

/** 沙箱档的"严"序（数越大越严）。`off` 最松，`strict` 最严。 */
const SANDBOX_STRICTNESS: Record<Exclude<PositionSandboxScope, ''>, number> = {
  off: 0,
  workspace: 1,
  strict: 2,
};

/**
 * 岗位沙箱档与项目沙箱档的**合成**（唯一判据）：取**更严**者，岗位空串 = 原样继承。
 *
 * 病根预防：若直接拿岗位值覆盖项目值，"岗位设 workspace" 就能把项目的 `strict` 放宽——
 * 那是把安全闸交给一个可被随意编辑的文本字段。故此处只允许**向上**。
 */
export function narrowSandboxScope(
  projectScope: string,
  positionScope: PositionSandboxScope,
): 'strict' | 'workspace' | 'off' {
  const base = (['strict', 'workspace', 'off'] as const).includes(projectScope as 'strict')
    ? (projectScope as 'strict' | 'workspace' | 'off')
    : 'workspace';
  if (!positionScope) return base;
  return SANDBOX_STRICTNESS[positionScope] >= SANDBOX_STRICTNESS[base] ? positionScope : base;
}

/**
 * zx_20261112_1 B5：跨机派来的岗位上下文落 `context_json` 的这个键（**只写这个键，绝不写 `wa_tasks.position_id`**
 * ——那只属本机台账；对端岗位不在本机岗位表里，写成 position_id 会伪造一条本地指派）。
 */
export const DISPATCH_POSITION_KEY = 'dispatch_position';

/** 跨机岗位上下文（`{id,name,version,summary}`；`summary` 已由 `positionDispatchSummary` 去知识/经验）。 */
export interface DispatchPosition {
  id: string;
  name: string;
  version: number;
  summary: string;
  /**
   * zx_20261115_1 M5：派活方岗位的**工具白名单**随单过界。
   *
   * 为什么这条可以过界而知识与经验不行：它是**约束**（只能更窄），不是资产；
   * 远端据此把工具面再收一刀，与派活方的岗位边界一致——否则"岗位限定只读"一到别的机器就失效。
   * 空数组/缺键 ⇒ 远端不收窄（旧载荷字节不变）。
   */
  tools?: string[];
}
export const POSITION_BLOCK_ITEMS = 3;

/**
 * zx_20261115_1 M2「用」：**建议晋升**门槛——同一条可迁移经验被真注入 `N` 次而仍未被采纳晋升时，
 * 页面给一个"建议晋升"标记。**只是建议**：采纳与晋升仍须人点（道德经·功成而不处）。
 * 判据读的是注入账（真发生过的注入），不是"被选进候选"的次数。
 */
export const POSITION_PROMOTE_SUGGEST_MIN = 3;

/**
 * zx_20261124_2「岗·续」：**跨项目复用**即视为可迁移的直接证据——
 * 同一条经验在 ≥N 个不同项目的任务里被真注入过，就够格建议晋升（与 `injectedCount` 二选一）。
 * 仍是**建议**：晋升须人点；样本不足（当前真库为 0）即不触发，不编数。
 */
export const POSITION_CROSS_PROJECT_PROMOTE_MIN = 2;

/**
 * zx_20261124_2「岗·单」：建单岗位建议的**确定性**门槛——任务文本词元覆盖率与命中词元数下限。
 * 两个都满足才给候选（防"写一篇文档"这类泛词误命中）；零 LLM、零 token。
 */
export const POSITION_SUGGEST_MIN_SCORE = 0.12;
export const POSITION_SUGGEST_MIN_HITS = 2;
export const POSITION_SUGGEST_LIMIT = 3;
/**
 * zx_20261203_4 S3：长描述的岗位建议分母上限。
 *
 * 病根（真标本 S0 `b427448e`）：1.4KB 描述有 303 个 token，最接近的 `pos_backend`
 * 命中 10 个词，`10/303 = 0.033` < 0.12 ⇒ 建议恒为空。分母封顶 80 后同一份文本
 * `10/80 = 0.125` 过线；短文本（token 数 ≤ 80）行为逐字不变。
 */
export const POSITION_SUGGEST_MAX_DENOM = 80;

/**
 * zx_20261125_1 批1「岗·配」：**拆解子任务自动配岗**的门槛。
 *
 * 建单建议（上面 0.12）是"给人看的候选"，可以宽；拆解自动配岗会**直接写 `position_id`**，
 * 必须更严：分数、命中词数、以及**领先第二名的边际**三者同时满足才配，否则回退父/默认/无。
 */
export const POSITION_AUTO_MATCH_MIN_SCORE = 0.25;
export const POSITION_AUTO_MATCH_MIN_HITS = 2;
export const POSITION_AUTO_MATCH_MARGIN = 0.08;

/** 相关性排序时的扫描上界（经验再多也不全量读进内存；按最近 50 条取候选再排）。 */
export const POSITION_LESSON_SCAN_MAX = 50;

export const POSITION_LESSON_STATUSES = ['pending', 'accepted', 'rejected'] as const;
/** zx_20261120_3 M3：经验时效四态（纯派生，不落库）。 */
export type LessonFreshness = 'fresh' | 'aging' | 'stale' | 'unverified';
export const LESSON_AGING_DAYS = 90;
export const LESSON_STALE_DAYS = 180;
export type PositionLessonStatus = (typeof POSITION_LESSON_STATUSES)[number];

/**
 * 经验来源词表（唯一一处；页面/画像/回填同引）。
 *   · `retrospective` 复盘结构化教训（可迁移的主源）；
 *   · `summary` 无复盘时的收口摘要（项目为中心，**不可注入、不可晋升**）；
 *   · `imported` 岗位知识包导入（一律 pending，人工采纳后才算数）；
 *   · `task_close` 旧库历史值，语义等同 summary（迁移已归一，保留标签防旧行显示空）。
 */
export const POSITION_LESSON_SOURCES = ['retrospective', 'summary', 'imported', 'task_close', 'project_knowledge'] as const;
export type PositionLessonSource = (typeof POSITION_LESSON_SOURCES)[number];

export const POSITION_LESSON_SOURCE_LABEL: Record<PositionLessonSource, string> = {
  retrospective: '复盘教训',
  summary: '项目摘要',
  imported: '导入候选',
  task_close: '项目摘要',
  project_knowledge: '项目知识',
};
export const POSITION_LESSON_DECISIONS = ['accepted', 'rejected'] as const;
export type PositionLessonDecision = (typeof POSITION_LESSON_DECISIONS)[number];

export function isPositionLessonStatus(raw: unknown): raw is PositionLessonStatus {
  return typeof raw === 'string' && (POSITION_LESSON_STATUSES as readonly string[]).includes(raw);
}

export function isPositionLessonDecision(raw: unknown): raw is PositionLessonDecision {
  return typeof raw === 'string' && (POSITION_LESSON_DECISIONS as readonly string[]).includes(raw);
}

export interface Position {
  id: string;
  name: string;
  category: string;
  description: string;
  skills: string[];
  rules: string[];
  knowledge: string[];
  /** 岗位允许的工具名（空 = 沿用任务形态的默认工具面；非空则**与形态面取交集**）。 */
  tools: string[];
  /** 岗位允许使用的 MCP 名称（空 = 项目全部可用 MCP）。 */
  mcp: string[];
  /** 沙箱档（空串 = 继承项目；只能调严，见 `narrowSandboxScope`）。 */
  sandboxScope: PositionSandboxScope;
  /** zx_20261202_5 S5：能力卡 v2 字段（空数组/null = 未声明，不补默认值）。 */
  duties: string[];
  models: PositionCardModelBinding[];
  dataScope: PositionCardDataScope | null;
  approvalChain: PositionCardApproval[];
  deliverableTemplates: PositionCardTemplate[];
  /** 是否参与跨机派单（false ⇒ 该岗位任务不出本机）。 */
  participate: boolean;
  enabled: boolean;
  builtin: boolean;
  version: number;
  createdAt: string;
  updatedAt: string;
}

export interface PositionListRow extends Position {
  projectCount: number;
  pendingLessons: number;
}

export interface PositionInput {
  name?: unknown;
  category?: unknown;
  description?: unknown;
  skills?: unknown;
  rules?: unknown;
  knowledge?: unknown;
  tools?: unknown;
  mcp?: unknown;
  sandboxScope?: unknown;
  participate?: unknown;
  enabled?: unknown;
}

export interface SanitizedPosition {
  name: string;
  category: string;
  description: string;
  skills: string[];
  rules: string[];
  knowledge: string[];
  tools: string[];
  mcp: string[];
  sandboxScope: PositionSandboxScope;
  participate: boolean;
  enabled: boolean;
}

/** 更新时才有的"原值继承"来源——知识包导入只带三段，不能把其余字段抹成空。 */
export interface PositionSanitizeFallback {
  tools: string[];
  mcp: string[];
  sandboxScope: PositionSandboxScope;
  participate: boolean;
}

export type SanitizeResult =
  | { ok: true; value: SanitizedPosition }
  | { ok: false; code: string; message: string };

export interface PositionLesson {
  id: string;
  positionId: string;
  taskId: string;
  projectId: string;
  content: string;
  status: PositionLessonStatus;
  source: string;
  /** zx_20261113_1 B2：可迁移才进注入/晋升；摘要降级与不可复用教训只留档。 */
  reusable: boolean;
  /** 晋升去向（`rules` / `skills` / `knowledge`）；空串＝未晋升。 */
  promotedTo: string;
  promotedAt: string;
  /** 来源边界：`local` 本机沉淀 / `imported` 岗位知识包导入。 */
  origin: string;
  /** zx_20261120_3 M3：适用条件/触发场景（空=未标注）。 */
  appliesTo: string;
  /** 本机证据时刻（本地候选=收口时刻；导入=NULL，待本机复验）。 */
  verifiedAt: string;
  /** 被哪条新经验替代（空=未替代；被替代不再注入/晋升）。 */
  supersededBy: string;
  /** 退役时刻与原因（空=未退役）。 */
  retiredAt: string;
  retireReason: string;
  createdAt: string;
  decidedAt: string;
  decidedBy: string;
  taskTitle: string;
  projectName: string;
  /** zx_20261115_1 M2：这条经验被**真注入**过多少次（真源=注入账 `source='position'` 的 `lesson:<id>` 行数）。 */
  injectedCount: number;
  /** zx_20261115_1 M2：已达「建议晋升」门槛且仍未晋升（只是建议，仍须人点）。 */
  promoteSuggested: boolean;
  /**
   * zx_20261115_1 M3：这条经验在**多少个不同项目**的任务里被真注入过。
   * 这是"岗位以岗位为中心、跨项目复用"的直接证据（项目侧知识不外流，岗位经验可跨项目）。
   */
  crossProjectCount: number;
  /** zx_20261120_3 M3：注入选择器现场标注的时效（不落库；非注入读面为 undefined）。 */
  freshness?: LessonFreshness;
  /** 最近一次 `outcome=completed` 的注入时刻（真源=注入账）。 */
  lastUsedAt?: string;
  /**
   * zx_20261124_2「岗·积」：**只读建议**——长期（`LESSON_STALE_DAYS`）没有证据且从未跨项目用上，
   * 建议复核或退休。不自动改库；退役仍走 `positions:lessonLifecycle`（人点才动）。
   */
  retireSuggested?: boolean;
  /**
   * zx_20261124_2「岗·积」：已采纳可迁移但 `verified_at` 为空（导入/未经本机任务复验），
   * 只读提示「待复验」。
   */
  needsVerify?: boolean;
}

export interface PositionProjectBinding {
  id: string;
  name: string;
  archived: boolean;
  enabled: boolean;
}

export interface PositionDetail {
  position: Position;
  projects: PositionProjectBinding[];
  lessons: PositionLesson[];
}

export interface PositionScore {
  positionId: string;
  name: string;
  score: number;
  hits: string[];
}

export type PositionWriteResult =
  | { ok: true; position: Position }
  | { ok: false; code: string; message: string };

export interface PositionDb {
  prepare: Database.Database['prepare'];
  exec: Database.Database['exec'];
}

/** 只读库面（`{prepare}`）——派生/解析岗位只查不写；`AccountingDb` 等窄接口可直接传入。 */
export interface PositionReadDb {
  prepare(sql: string): {
    get(...args: unknown[]): unknown;
    all(...args: unknown[]): unknown;
  };
}

/* ── 内置种子 ───────────────────────────────────────────────────────────── */

interface BuiltinSeed {
  id: string;
  name: string;
  category: string;
  description: string;
  rules: string[];
  skills: string[];
}

/** V1 的 13 个内置岗位：每岗给可执行的四段初稿（知识留空，由任务沉淀与人工维护）。 */
const BUILTIN_POSITIONS: BuiltinSeed[] = [
  {
    id: 'pos_pm', name: '项目经理', category: 'management',
    description: '对目标、范围与节奏负责：把事拆清、把风险说早、把收口对账。',
    rules: ['先对齐验收标准再开工，标准不清先问清', '风险与依赖在进展里点名，不埋在细节中', '收口时逐项核对交付与验收结论'],
    skills: ['任务拆解', '进度跟踪', '风险识别'],
  },
  {
    id: 'pos_architect', name: '架构师', category: 'tech',
    description: '定技术路线与边界，让后续实现有据可依、可演进。',
    rules: ['先给边界与取舍理由，再给方案', '不为假设需求提前抽象'],
    skills: ['方案设计', '技术选型', '接口契约'],
  },
  {
    id: 'pos_analyst', name: '分析师', category: 'analysis',
    description: '把数据与事实变成可判断、可追溯的结论。',
    rules: ['结论必须带数据出处与口径', '区分事实、推断与建议'],
    skills: ['数据分析', '指标口径', '归因分析'],
  },
  {
    id: 'pos_designer', name: '设计师', category: 'design',
    description: '把需求变成可用、一致、说得清的界面与流程。',
    rules: ['先保证主路径可用，再谈视觉', '交互文案写清楚下一步'],
    skills: ['交互设计', '信息架构', '可用性检查'],
  },
  {
    id: 'pos_frontend', name: '前端工程师', category: 'tech',
    description: '实现可用的界面与交互，保证状态、错误与空态都说清楚。',
    rules: ['每个交互都有成功、失败、空态', '不把后端判断复制到前端'],
    skills: ['React', '状态管理', '前端构建'],
  },
  {
    id: 'pos_backend', name: '后端工程师', category: 'tech',
    description: '实现稳定、可观测、边界清楚的服务与数据流。',
    rules: ['输入在边界校验，内部信任契约', '失败要带可执行的错误原因'],
    skills: ['API 设计', '数据库', '并发与幂等'],
  },
  {
    id: 'pos_impl', name: '实施', category: 'delivery',
    description: '把方案落到客户环境，确保可运行、可回滚、可交接。',
    rules: ['上线前先演练回滚', '交付件与配置逐项留档'],
    skills: ['环境部署', '配置管理', '交付验收'],
  },
  {
    id: 'pos_qa', name: '测试', category: 'tech',
    description: '用可复现的标本证明行为，覆盖正常与异常两侧。',
    rules: ['每个判据都要有反证标本', '失败必须能定位到具体输入'],
    skills: ['用例设计', '回归测试', '缺陷定位'],
  },
  {
    id: 'pos_ops', name: '运维', category: 'operation',
    description: '让系统持续可观测、可恢复，变更可控。',
    rules: ['变更有回滚方案与观察窗口', '告警要能指向下一步动作'],
    skills: ['监控告警', '故障排查', '备份恢复'],
  },
  {
    id: 'pos_sales', name: '销售', category: 'business',
    description: '把客户问题翻译成可交付的价值，守住承诺边界。',
    rules: ['不承诺未验证的能力', '需求变更回到书面确认'],
    skills: ['需求挖掘', '方案讲解', '商务跟进'],
  },
  {
    id: 'pos_finance', name: '财务', category: 'business',
    description: '把收支、成本与风险记清，账要能对上。',
    rules: ['每个数都有来源与口径', '异常先核对再解释'],
    skills: ['账务核算', '成本分析', '预算管理'],
  },
  {
    id: 'pos_hr', name: '人事', category: 'business',
    description: '把岗位、人员与规则对齐，让协作有据可依。',
    rules: ['职责与权限写清楚', '敏感信息按最小必要处理'],
    skills: ['岗位管理', '招聘协调', '制度落地'],
  },
  {
    id: 'pos_marketing', name: '市场', category: 'business',
    description: '把产品价值讲给对的人，用公开内容建立信任。',
    rules: ['只做公开、可核实的表达', '不用夸大或无法兑现的承诺'],
    skills: ['内容策划', '渠道运营', '数据复盘'],
  },
];

/**
 * zx_20261125_1 B2「岗·谱」：内置岗位扩到覆盖软件生命周期（V2 只补 14 个新增 ID）。
 *   只写工程可执行口径（规范/技能都能约束执行），不写招聘/绩效。
 *   迁移纪律：V2 只遍历自己，绝不遍历 V1——用户删掉的旧内置岗不因本轮迁移复活。
 */
const BUILTIN_POSITIONS_V2: BuiltinSeed[] = [
  {
    id: 'pos_product', name: '产品经理', category: 'product',
    description: '把问题、目标与优先级说清楚，决定做什么、先做什么、不做什么。',
    rules: ['先写清要解决的问题与成功判据，再谈方案', '排序按价值/成本/风险给理由，不按声音大小', '不做需求范围外的顺手改动'],
    skills: ['需求优先级', '范围管理', '验收标准'],
  },
  {
    id: 'pos_ba', name: '需求分析师', category: 'analysis',
    description: '把模糊诉求澄清成可实现、可验收的需求与边界。',
    rules: ['每条需求都要有验收标准与反例', '歧义先列出并让人确认，不自行假设', '区分必须、应该、可以'],
    skills: ['需求澄清', '用例建模', '验收标准'],
  },
  {
    id: 'pos_fullstack', name: '全栈工程师', category: 'tech',
    description: '端到端打通界面、接口与数据，保证一条链路可跑通。',
    rules: ['先打通最小闭环，再补边界与异常', '前后端契约只认一处定义', '每层都留可复现的验证方式'],
    skills: ['前后端联调', '接口契约', '端到端验证'],
  },
  {
    id: 'pos_mobile', name: '移动端工程师', category: 'tech',
    description: '实现 iOS/Android/小程序端的可用体验，处理生命周期与弱网。',
    rules: ['适配小屏与系统深色/权限变化', '弱网、断网、后台回收都要有可恢复路径', '发版前在多档机型/版本上验证'],
    skills: ['移动端 UI', '生命周期', '弱网与离线'],
  },
  {
    id: 'pos_perf', name: '性能工程师', category: 'tech',
    description: '用可复现的标本定位瓶颈，量化延迟、吞吐与容量边界。',
    rules: ['先量基线再改，改动前后同条件对比', '结论给分位数（p50/p90/p99）不只均值', '容量结论写明压测条件与边界'],
    skills: ['压测', '性能剖析', '容量评估'],
  },
  {
    id: 'pos_testdev', name: '自动化测试工程师', category: 'quality',
    description: '把关键路径固化成可重复执行的自动化测试与 CI 门。',
    rules: ['每个自动化用例先能稳定复现失败', '测试不依赖执行顺序与真实墙钟', '失败要能定位到具体输入与断言'],
    skills: ['测试框架', 'CI 流水线', '夹具设计'],
  },
  {
    id: 'pos_security', name: '安全工程师', category: 'security',
    description: '识别威胁面与依赖风险，守住密钥、权限与输入边界。',
    rules: ['密钥不进仓库、不进日志、不进产物', '输入在边界校验，权限按最小必要', '依赖漏洞先评估可利用性再定处置'],
    skills: ['威胁建模', '依赖审计', '密钥与权限'],
  },
  {
    id: 'pos_data', name: '数据工程师', category: 'data',
    description: '把数据从采集、清洗到数仓可用，保证口径一致与可追溯。',
    rules: ['每个指标写清口径与数据来源', 'ETL 可重跑且幂等，失败可补数', 'schema 变更须留迁移与回滚'],
    skills: ['ETL', '数仓建模', '数据质量'],
  },
  {
    id: 'pos_dba', name: '数据库管理员', category: 'data',
    description: '维护模式、索引、备份与恢复，保证数据可靠、查询可控。',
    rules: ['变更前有备份与回滚脚本', '索引按真实查询计划加，不凭感觉', '慢查询与锁等待要有观测'],
    skills: ['模式设计', '索引优化', '备份恢复'],
  },
  {
    id: 'pos_ai', name: 'AI/算法工程师', category: 'data',
    description: '把模型能力落到任务上，用可复现的评估证明效果与代价。',
    rules: ['先有评估集与基线，再谈优化', '训练/评测数据不得泄漏到对方', '报告效果时同时给成本与失败样本'],
    skills: ['模型评估', '数据处理', '实验追踪'],
  },
  {
    id: 'pos_techwriter', name: '技术文档工程师', category: 'docs',
    description: '把 API、配置与操作路径写成可照做的文档。',
    rules: ['每个示例都能直接跑通', '写清前提、成功结果与常见失败', '术语与代码里的命名一致'],
    skills: ['API 文档', '操作指南', '示例校验'],
  },
  {
    id: 'pos_release', name: '发布/版本经理', category: 'delivery',
    description: '管理版本、灰度与回滚，让每次发布可预期、可撤销。',
    rules: ['发布前写清变更、影响面与回滚方案', '灰度按可观测指标放量，不一次性全量', '回滚触发条件与责任人提前约定'],
    skills: ['版本管理', '灰度发布', '回滚演练'],
  },
  {
    id: 'pos_i18n', name: '国际化与可访问性工程师', category: 'quality',
    description: '让界面在多语言与辅助技术下都可用。',
    rules: ['文案不拼接、不写死语序', '日期/数字/货币按 locale 格式化', '键盘可达、对比度与语义标签达标'],
    skills: ['i18n', 'a11y', '多语言验证'],
  },
  {
    id: 'pos_support', name: '客户成功/支持', category: 'support',
    description: '把用户问题分流、复现并跟进到闭环，把共性反馈回传产品。',
    rules: ['先复现再解释，不能复现如实说', '每个问题有归属人与下次跟进时间', '共性问题回传产品并留证据'],
    skills: ['问题分流', '复现与跟进', '反馈归并'],
  },
];

/**
 * 岗位类别中文名：**唯一真源**（renderer 直引，不在页面手抄第二份）。
 * 分类字段本身仍是自由文本；未知值由展示层原样显示，不强行归类。
 */
export const POSITION_CATEGORY_LABEL: Record<string, string> = {
  management: '管理',
  tech: '技术',
  analysis: '分析',
  design: '设计',
  delivery: '交付',
  operation: '运维',
  business: '商务',
  product: '产品',
  quality: '质量',
  security: '安全',
  data: '数据',
  docs: '文档',
  support: '支持',
  custom: '自定义',
};

/** 全部内置岗位名（V1 + V2）：读模型与迁移断言共用。 */
export const BUILTIN_POSITION_NAMES = [...BUILTIN_POSITIONS, ...BUILTIN_POSITIONS_V2].map((p) => p.name);

/** V2 新增的 14 个内置岗位 ID（迁移/测试只认这一组，绝不拿它当 V1 名单用）。 */
export const BUILTIN_POSITION_IDS_V2 = BUILTIN_POSITIONS_V2.map((p) => p.id);

/**
 * 播种内置岗位（幂等，V1）。用 `wa_settings.positions_seed_version` 标记首次播种：
 *   · 重复启动不再 INSERT（用户删掉的内置岗不会被复活）；
 *   · 夹具无 `wa_settings` 时退回 `INSERT OR IGNORE`（仍然不重复插）。
 * 同名用户自定义岗位由 `name UNIQUE` + `OR IGNORE` 保护，不会被覆盖。
 *
 * ⚠ 版本判据用「≥1」而非「==='1'」：V2 迁移会把版本写为 `'2'`，若这里仍按相等判断，
 *   下一次启动会误判「没播过」而重播 V1 ⇒ 用户删掉的旧内置岗复活（违背迁移纪律）。
 */
export function seedBuiltinPositions(db: PositionDb): number {
  const seedVersion = '1';
  try {
    const row = db
      .prepare("SELECT value FROM wa_settings WHERE key = 'positions_seed_version'")
      .get() as { value?: string } | undefined;
    const current = Number.parseInt(String(row?.value ?? ''), 10);
    if (Number.isFinite(current) && current >= 1) return 0;
  } catch {
    // 夹具可能没有 wa_settings；继续按 OR IGNORE 播种。
  }

  let inserted = 0;
  for (const p of BUILTIN_POSITIONS) {
    const r = db
      .prepare(
        `INSERT OR IGNORE INTO wa_positions
           (id, name, category, description, skills_json, rules_json, knowledge_json, enabled, builtin, version)
         VALUES (?, ?, ?, ?, ?, ?, '[]', 1, 1, 1)`,
      )
      .run(p.id, p.name, p.category, p.description, JSON.stringify(p.skills), JSON.stringify(p.rules));
    inserted += r.changes;
  }
  try {
    db.prepare(
      `INSERT INTO wa_settings (key, value) VALUES ('positions_seed_version', ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = datetime('now')`,
    ).run(seedVersion);
  } catch {
    // 无 settings 表也不算失败：上方 OR IGNORE 已保证幂等。
  }
  return inserted;
}

/**
 * zx_20261125_1 B2「岗·谱」：V2 内置岗位迁移——**只插新增 ID，绝不重播 V1**。
 *
 * 版本 `positions_seed_version`：<2（含空/无 settings）时遍历 V2 `INSERT OR IGNORE`，写 `'2'`。
 * 用户此前删掉的 V1 岗位不在遍历名单里，因此不会被复活；V2 岗删掉后同样不再补。
 * 同名用户自定义岗位由 `name UNIQUE` + `OR IGNORE` 保护，不会被覆盖。
 */
export function seedBuiltinPositionsV2(db: PositionDb): number {
  const seedVersion = '2';
  try {
    const row = db
      .prepare("SELECT value FROM wa_settings WHERE key = 'positions_seed_version'")
      .get() as { value?: string } | undefined;
    const current = Number.parseInt(String(row?.value ?? ''), 10);
    if (Number.isFinite(current) && current >= 2) return 0;
  } catch {
    // 夹具可能没有 wa_settings；继续按 OR IGNORE 播种。
  }

  let inserted = 0;
  for (const p of BUILTIN_POSITIONS_V2) {
    const r = db
      .prepare(
        `INSERT OR IGNORE INTO wa_positions
           (id, name, category, description, skills_json, rules_json, knowledge_json, enabled, builtin, version)
         VALUES (?, ?, ?, ?, ?, ?, '[]', 1, 1, 1)`,
      )
      .run(p.id, p.name, p.category, p.description, JSON.stringify(p.skills), JSON.stringify(p.rules));
    inserted += r.changes;
  }
  try {
    db.prepare(
      `INSERT INTO wa_settings (key, value) VALUES ('positions_seed_version', ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = datetime('now')`,
    ).run(seedVersion);
  } catch {
    // 无 settings 表也不算失败：上方 OR IGNORE 已保证幂等。
  }
  return inserted;
}

/* ── 校验与读模型 ───────────────────────────────────────────────────────── */

function fail(code: string, message: string): SanitizeResult {
  return { ok: false, code, message };
}

function normalizeList(raw: unknown, label: string): { ok: true; value: string[] } | { ok: false; code: string; message: string } {
  if (raw == null) return { ok: true, value: [] };
  if (!Array.isArray(raw)) return { ok: false, code: 'LIST_NOT_ARRAY', message: `${label}必须是数组` };
  if (raw.length > POSITION_LIST_MAX) {
    return { ok: false, code: 'LIST_TOO_MANY', message: `${label}最多 ${POSITION_LIST_MAX} 条（当前 ${raw.length} 条）` };
  }
  const out: string[] = [];
  for (const item of raw) {
    if (typeof item !== 'string') return { ok: false, code: 'ITEM_NOT_STRING', message: `${label}每一项都必须是文字` };
    const s = item.trim();
    if (!s) continue;
    if (s.length > POSITION_ITEM_MAX) {
      return { ok: false, code: 'ITEM_TOO_LONG', message: `${label}单条最多 ${POSITION_ITEM_MAX} 字（当前 ${s.length} 字）：${s.slice(0, 30)}…` };
    }
    if (!out.includes(s)) out.push(s);
  }
  return { ok: true, value: out };
}

/**
 * 四段校验：非法**整块拒绝**（不悄悄截断、不丢坏项），调用方据 `code` 给用户看原因。
 * 名称非空且唯一由写入侧 SQL 再判；此处只校验形状与长度。
 */
export function sanitizePosition(input: PositionInput, fallback?: PositionSanitizeFallback): SanitizeResult {
  const name = typeof input.name === 'string' ? input.name.trim() : '';
  if (!name) return fail('NAME_REQUIRED', '岗位名称不能为空');
  if (name.length > POSITION_NAME_MAX) return fail('NAME_TOO_LONG', `岗位名称最多 ${POSITION_NAME_MAX} 字（当前 ${name.length} 字）`);

  const categoryRaw = typeof input.category === 'string' ? input.category.trim() : '';
  if (categoryRaw.length > POSITION_CATEGORY_MAX) {
    return fail('CATEGORY_TOO_LONG', `分类最多 ${POSITION_CATEGORY_MAX} 字（当前 ${categoryRaw.length} 字）`);
  }

  const description = typeof input.description === 'string' ? input.description.trim() : '';
  if (description.length > POSITION_DESCRIPTION_MAX) {
    return fail('DESCRIPTION_TOO_LONG', `说明最多 ${POSITION_DESCRIPTION_MAX} 字（当前 ${description.length} 字）`);
  }

  const rules = normalizeList(input.rules, '规范');
  if (!rules.ok) return rules;
  const skills = normalizeList(input.skills, '技能');
  if (!skills.ok) return skills;
  const knowledge = normalizeList(input.knowledge, '知识');
  if (!knowledge.ok) return knowledge;

  // ── zx_20261115_1 M1：新增四项**缺省继承**（`undefined` ⇒ 沿用 fallback）。
  //   为什么必须继承：`updatePosition` 是全列覆写，而岗位知识包导入只带 规范/技能/知识 三段
  //   （`position-package.ts`）——若这里把缺失项当空，导入一次知识包就会把工具面/沙箱/参与设置静默抹掉。
  //   与 auto-memory `feedback_json_column_overwrite_wipes_siblings` 同族病根。
  const tools = inheritList(input.tools, '工具', fallback?.tools ?? []);
  if (!tools.ok) return tools;
  const mcp = inheritList(input.mcp, 'MCP', fallback?.mcp ?? []);
  if (!mcp.ok) return mcp;

  let sandboxScope: PositionSandboxScope = fallback?.sandboxScope ?? '';
  if (input.sandboxScope !== undefined) {
    const raw = typeof input.sandboxScope === 'string' ? input.sandboxScope.trim() : input.sandboxScope;
    if (!isPositionSandboxScope(raw)) {
      return fail('SANDBOX_SCOPE_INVALID', `沙箱档只能是 strict / workspace / off 或留空（当前 ${String(input.sandboxScope)}）`);
    }
    sandboxScope = raw;
  }

  let participate = fallback?.participate ?? true;
  if (input.participate !== undefined) {
    if (typeof input.participate !== 'boolean') return fail('PARTICIPATE_NOT_BOOLEAN', '参与派单必须是布尔值');
    participate = input.participate;
  }

  let enabled = true;
  if (input.enabled !== undefined) {
    if (typeof input.enabled !== 'boolean') return fail('ENABLED_NOT_BOOLEAN', '启用状态必须是布尔值');
    enabled = input.enabled;
  }

  return {
    ok: true,
    value: {
      name,
      category: categoryRaw || 'custom',
      description,
      skills: skills.value,
      rules: rules.value,
      knowledge: knowledge.value,
      tools: tools.value,
      mcp: mcp.value,
      sandboxScope,
      participate,
      enabled,
    },
  };
}

/** `undefined` ⇒ 沿用继承值；否则与既有列表同规则校验（整块拒绝，不悄悄截断）。 */
function inheritList(
  raw: unknown,
  label: string,
  fallback: readonly string[],
): { ok: true; value: string[] } | { ok: false; code: string; message: string } {
  if (raw === undefined) return { ok: true, value: [...fallback] };
  return normalizeList(raw, label);
}

function parseStringArray(raw: unknown): string[] {
  if (typeof raw !== 'string' || !raw.trim()) return [];
  try {
    const v = JSON.parse(raw) as unknown;
    if (!Array.isArray(v)) return [];
    return v.filter((x): x is string => typeof x === 'string' && x.trim() !== '');
  } catch {
    return [];
  }
}

/** 解析 JSON 数组（坏串/非数组 ⇒ 空数组；不补默认值）。 */
function parseObjectArray<T>(raw: unknown): T[] {
  if (typeof raw !== 'string' || !raw.trim()) return [];
  try {
    const v = JSON.parse(raw) as unknown;
    if (!Array.isArray(v)) return [];
    return v.filter((x): x is T => !!x && typeof x === 'object' && !Array.isArray(x));
  } catch {
    return [];
  }
}

/** 解析 JSON 对象（坏串/非对象 ⇒ null；"没声明"如实保持 null）。 */
function parseJsonObject<T>(raw: unknown): T | null {
  if (typeof raw !== 'string' || !raw.trim()) return null;
  try {
    const v = JSON.parse(raw) as unknown;
    return v && typeof v === 'object' && !Array.isArray(v) ? (v as T) : null;
  } catch {
    return null;
  }
}

function rowToPosition(raw: Record<string, unknown>): Position {
  return {
    id: String(raw.id ?? ''),
    name: String(raw.name ?? ''),
    category: String(raw.category ?? 'custom'),
    description: String(raw.description ?? ''),
    skills: parseStringArray(raw.skills_json),
    rules: parseStringArray(raw.rules_json),
    knowledge: parseStringArray(raw.knowledge_json),
    tools: parseStringArray(raw.tools_json),
    mcp: parseStringArray(raw.mcp_json),
    sandboxScope: isPositionSandboxScope(raw.sandbox_scope) ? raw.sandbox_scope : '',
    // zx_20261202_5 S5：能力卡 v2 字段（旧行/坏串 ⇒ 空/null，不猜默认值）。
    duties: parseStringArray(raw.duties_json),
    models: parseObjectArray<PositionCardModelBinding>(raw.models_json),
    dataScope: parseJsonObject<PositionCardDataScope>(raw.data_scope_json),
    approvalChain: parseObjectArray<PositionCardApproval>(raw.approval_chain_json),
    deliverableTemplates: parseObjectArray<PositionCardTemplate>(raw.deliverable_templates_json),
    participate: Number(raw.participate ?? 1) !== 0,
    enabled: Number(raw.enabled ?? 1) !== 0,
    builtin: Number(raw.builtin ?? 0) !== 0,
    version: Number(raw.version ?? 1) || 1,
    createdAt: String(raw.created_at ?? ''),
    updatedAt: String(raw.updated_at ?? ''),
  };
}

function rowToLesson(raw: Record<string, unknown>): PositionLesson {
  const status = isPositionLessonStatus(raw.status) ? raw.status : 'pending';
  const injectedCount = Number(raw.injected_count ?? 0) || 0;
  const crossProjectCount = Number(raw.cross_project_count ?? 0) || 0;
  const reusable = Number(raw.reusable ?? 0) === 1;
  const promotedTo = String(raw.promoted_to ?? '');
  return {
    id: String(raw.id ?? ''),
    positionId: String(raw.position_id ?? ''),
    taskId: String(raw.task_id ?? ''),
    projectId: String(raw.project_id ?? ''),
    content: String(raw.content ?? ''),
    status,
    source: String(raw.source ?? ''),
    reusable,
    promotedTo,
    promotedAt: String(raw.promoted_at ?? ''),
    origin: String(raw.origin ?? 'local'),
    appliesTo: String(raw.applies_to ?? ''),
    verifiedAt: String(raw.verified_at ?? ''),
    supersededBy: String(raw.superseded_by ?? ''),
    retiredAt: String(raw.retired_at ?? ''),
    retireReason: String(raw.retire_reason ?? ''),
    createdAt: String(raw.created_at ?? ''),
    decidedAt: String(raw.decided_at ?? ''),
    decidedBy: String(raw.decided_by ?? ''),
    taskTitle: String(raw.task_title ?? ''),
    projectName: String(raw.project_name ?? ''),
    injectedCount,
    // zx_20261124_2：两条达标路径——本岗位注入次数够，或已跨 ≥N 个项目用上（可迁移证据）。
    promoteSuggested: status === 'accepted' && reusable && !promotedTo
      && (injectedCount >= POSITION_PROMOTE_SUGGEST_MIN || crossProjectCount >= POSITION_CROSS_PROJECT_PROMOTE_MIN),
    crossProjectCount,
  };
}

/**
 * zx_20261115_1 M2：按岗位统计每条经验的**真注入次数**（真源=注入账，不另立计数器）。
 *
 * 读不到注入表（老库/夹具未建）⇒ 空表：**不伪造 0，也不因此报错**——页面只是不显示建议标记。
 */
function lessonInjectionCounts(db: PositionDb, positionId: string): Map<string, number> {
  const out = new Map<string, number>();
  try {
    const rows = db
      .prepare(
        `SELECT substr(i.ref_id, 8) AS lesson_id, COUNT(*) AS n
           FROM wa_context_injections i
           JOIN wa_position_lessons l ON i.ref_id = 'lesson:' || l.id
          WHERE i.source = 'position' AND l.position_id = ?
          GROUP BY lesson_id`,
      )
      .all(positionId) as Array<{ lesson_id?: unknown; n?: unknown }>;
    for (const r of rows) {
      const id = String(r.lesson_id ?? '');
      if (id) out.set(id, Number(r.n ?? 0) || 0);
    }
  } catch { /* 注入账不可读 ⇒ 空表 */ }
  return out;
}

/**
 * zx_20261115_1 M3「分」：每条经验被**多少个不同项目**的任务真注入过（唯一读口）。
 *
 * 与 `lessonInjectionCounts` 的分界：那个数"多少次"，这个数"跨几个项目"。
 * 后者才是「岗位以岗位为中心」的可核对证据——同一岗位经验在两个项目的任务里都用上了，
 * 说明它可迁移；只在一个项目里出现，说明它仍属于那个项目的具体情境。**只读注入账，不另立表。**
 */
function lessonCrossProjectCounts(db: PositionDb, positionId: string): Map<string, number> {
  const out = new Map<string, number>();
  try {
    const rows = db
      .prepare(
        `SELECT substr(i.ref_id, 8) AS lesson_id, COUNT(DISTINCT t.project_id) AS n
           FROM wa_context_injections i
           JOIN wa_position_lessons l ON i.ref_id = 'lesson:' || l.id
           JOIN wa_tasks t ON t.id = i.task_id
          WHERE i.source = 'position' AND l.position_id = ?
          GROUP BY lesson_id`,
      )
      .all(positionId) as Array<{ lesson_id?: unknown; n?: unknown }>;
    for (const r of rows) {
      const id = String(r.lesson_id ?? '');
      if (id) out.set(id, Number(r.n ?? 0) || 0);
    }
  } catch { /* 注入账/任务表不可读 ⇒ 空表 */ }
  return out;
}

/** 列表：内置在前，名称升序；带「绑定项目数」与「待确认经验数」。 */
export function listPositions(db: PositionDb): PositionListRow[] {
  const rows = db
    .prepare(
      `SELECT p.*,
              (SELECT COUNT(*) FROM wa_project_positions pp
                WHERE pp.position_id = p.id AND pp.enabled = 1) AS project_count,
              (SELECT COUNT(*) FROM wa_position_lessons l
                WHERE l.position_id = p.id AND l.status = 'pending') AS pending_lessons
         FROM wa_positions p
        ORDER BY p.builtin DESC, p.name ASC`,
    )
    .all() as Array<Record<string, unknown>>;
  return rows.map((r) => ({
    ...rowToPosition(r),
    projectCount: Number(r.project_count ?? 0),
    pendingLessons: Number(r.pending_lessons ?? 0),
  }));
}

export function getPosition(db: PositionReadDb, id: string): Position | null {
  if (!id) return null;
  const row = db.prepare('SELECT * FROM wa_positions WHERE id = ?').get(id) as Record<string, unknown> | undefined;
  return row ? rowToPosition(row) : null;
}

export function getPositionByName(db: PositionReadDb, name: string): Position | null {
  const n = name.trim();
  if (!n) return null;
  const row = db.prepare('SELECT * FROM wa_positions WHERE name = ?').get(n) as Record<string, unknown> | undefined;
  return row ? rowToPosition(row) : null;
}

function listPositionProjects(db: PositionDb, positionId: string): PositionProjectBinding[] {
  const rows = db
    .prepare(
      `SELECT p.id, p.name, p.status, COALESCE(pp.enabled, 0) AS bound
         FROM wa_projects p
         LEFT JOIN wa_project_positions pp
           ON pp.project_id = p.id AND pp.position_id = ?
        WHERE p.status != 'archived'
        ORDER BY p.name ASC`,
    )
    .all(positionId) as Array<Record<string, unknown>>;
  return rows.map((r) => ({
    id: String(r.id ?? ''),
    name: String(r.name ?? ''),
    archived: String(r.status ?? '') === 'archived',
    enabled: Number(r.bound ?? 0) !== 0,
  }));
}

export function listPositionLessons(db: PositionDb, positionId: string, opts: { now?: string } = {}): PositionLesson[] {
  const rows = db
    .prepare(
      `SELECT l.*, COALESCE(t.title, '') AS task_title, COALESCE(p.name, '') AS project_name
         FROM wa_position_lessons l
         LEFT JOIN wa_tasks t ON t.id = l.task_id
         LEFT JOIN wa_projects p ON p.id = l.project_id
        WHERE l.position_id = ?
        ORDER BY CASE l.status WHEN 'pending' THEN 0 ELSE 1 END, l.created_at DESC`,
    )
    .all(positionId) as Array<Record<string, unknown>>;
  // zx_20261115_1 M2/M3：注入次数与跨项目数都从注入账派生后并入（不写冗余列）。
  const counts = lessonInjectionCounts(db, positionId);
  const cross = lessonCrossProjectCounts(db, positionId);
  // zx_20261124_2「岗·积」：时效与逐条建议也在此派生（只读；`now` 可注入）。
  const usage = lessonCompletedUseMap(db, positionId);
  const nowIso = opts.now ?? new Date().toISOString();
  return rows.map((r) => {
    const l = rowToLesson({
      ...r,
      injected_count: counts.get(String(r.id ?? '')) ?? 0,
      cross_project_count: cross.get(String(r.id ?? '')) ?? 0,
    });
    const freshness = lessonFreshness(l, usage.get(l.id), nowIso);
    const active = l.status === 'accepted' && l.reusable && !l.promotedTo && !l.retiredAt && !l.supersededBy;
    return {
      ...l,
      freshness,
      needsVerify: l.status === 'accepted' && l.reusable && !l.verifiedAt,
      retireSuggested: active && freshness === 'stale' && l.crossProjectCount === 0,
    };
  });
}

/**
 * zx_20261126_2 B1「升」：**沉淀队列**——已采纳、可迁移、未退休/未替代/未晋升的经验，
 *   按"真被任务用上"的次数降序（同次数看跨项目数，再看新旧）。
 *
 * 口径与 `promotePositionLesson` 的拒因**同源**：这里能列出来的，就是那边不会被
 *   `NOT_ACCEPTED / NOT_REUSABLE / RETIRED / SUPERSEDED / ALREADY_PROMOTED` 拒掉的；
 *   段满/超长/重复句仍由晋升口逐条如实拒（本函数不预先假装能成）。
 *
 * 只读、零 LLM；`limit` 有界（默认 100）——队列是工作面，不是全量导出。
 */
export const PROMOTION_QUEUE_LIMIT = 100;

export function listPromotionQueue(
  db: PositionDb,
  positionId: string,
  limit = PROMOTION_QUEUE_LIMIT,
): PositionLesson[] {
  const cap = Math.max(1, Math.floor(Number(limit) || 0));
  return listPositionLessons(db, positionId)
    .filter((l) => l.status === 'accepted' && l.reusable && !l.promotedTo && !l.retiredAt && !l.supersededBy)
    .sort((a, b) => {
      if (b.injectedCount !== a.injectedCount) return b.injectedCount - a.injectedCount;
      if (b.crossProjectCount !== a.crossProjectCount) return b.crossProjectCount - a.crossProjectCount;
      return String(b.createdAt ?? '').localeCompare(String(a.createdAt ?? ''));
    })
    .slice(0, cap);
}

/**
 * zx_20261126_2 B1「升」：**批量晋升**——逐条复用 `promotePositionLesson`（四种拒因、去重、≤200 字、段满
 *   全部继承），每条独立事务；部分成功**不回滚**，逐条如实回 `{ok, code, message}`。
 *
 * ⚠ `ids` 上限 50（与 IPC 同一把尺）：队列是工作面，不是批量导入。
 * ⚠ 不在这里做"预检通过才动手"——预检与真晋升两套判据会漂；宁可逐条真试、逐条如实。
 */
export const PROMOTE_LESSONS_BATCH_MAX = 50;

export interface PromoteLessonsBatchResult {
  /** 成功项带 `positionId`（审计按真实归属逐条落，不拿"最后一条"顶替）。 */
  results: Array<{ id: string; ok: boolean; code?: string; message?: string; positionId?: string }>;
  promoted: number;
  skipped: number;
  /** 最后一次成功晋升后的岗位行（无成功 ⇒ `null`）。 */
  position: Position | null;
}

export function promotePositionLessons(
  db: PositionDb,
  ids: readonly string[],
  target: PositionLessonPromoteTarget,
): PromoteLessonsBatchResult {
  const batch = [...new Set((ids ?? []).map((s) => String(s ?? '').trim()).filter(Boolean))].slice(
    0,
    PROMOTE_LESSONS_BATCH_MAX,
  );
  const results: PromoteLessonsBatchResult['results'] = [];
  let promoted = 0;
  let position: Position | null = null;
  for (const id of batch) {
    const r = promotePositionLesson(db, id, target);
    if (r.ok) {
      promoted++;
      position = r.position;
      results.push({ id, ok: true, positionId: r.position.id });
    } else {
      results.push({ id, ok: false, code: r.code, message: r.message });
    }
  }
  return { results, promoted, skipped: batch.length - promoted, position };
}

export function getPositionDetail(db: PositionDb, id: string): PositionDetail | null {
  const position = getPosition(db, id);
  if (!position) return null;
  return {
    position,
    projects: listPositionProjects(db, id),
    lessons: listPositionLessons(db, id),
  };
}

/* ── 写入 ───────────────────────────────────────────────────────────────── */

function isUniqueError(e: unknown): boolean {
  return /UNIQUE constraint failed/i.test(String((e as Error)?.message ?? ''));
}

export function createPosition(db: PositionDb, input: PositionInput, nowIso = new Date().toISOString()): PositionWriteResult {
  const clean = sanitizePosition(input);
  if (!clean.ok) return clean;
  const v = clean.value;
  const id = `pos_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
  try {
    db.prepare(
      `INSERT INTO wa_positions
         (id, name, category, description, skills_json, rules_json, knowledge_json,
          tools_json, mcp_json, sandbox_scope, participate, enabled, builtin, version, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 1, ?, ?)`,
    ).run(
      id, v.name, v.category, v.description,
      JSON.stringify(v.skills), JSON.stringify(v.rules), JSON.stringify(v.knowledge),
      JSON.stringify(v.tools), JSON.stringify(v.mcp), v.sandboxScope, v.participate ? 1 : 0,
      v.enabled ? 1 : 0, nowIso, nowIso,
    );
  } catch (e) {
    if (isUniqueError(e)) return { ok: false, code: 'DUPLICATE_NAME', message: `已有同名岗位「${v.name}」` };
    throw e;
  }
  const created = getPosition(db, id);
  if (!created) return { ok: false, code: 'INTERNAL', message: '岗位已写入但读不回来' };
  return { ok: true, position: created };
}

export function updatePosition(db: PositionDb, id: string, input: PositionInput, nowIso = new Date().toISOString()): PositionWriteResult {
  const existing = getPosition(db, id);
  if (!existing) return { ok: false, code: 'NOT_FOUND', message: '岗位不存在' };
  // zx_20261115_1 M1：**原值继承**——入参缺哪一项就沿用现有行，绝不因为"这次没带"而抹成空。
  const clean = sanitizePosition(input, {
    tools: existing.tools,
    mcp: existing.mcp,
    sandboxScope: existing.sandboxScope,
    participate: existing.participate,
  });
  if (!clean.ok) return clean;
  const v = clean.value;
  try {
    db.prepare(
      `UPDATE wa_positions
          SET name = ?, category = ?, description = ?, skills_json = ?, rules_json = ?, knowledge_json = ?,
              tools_json = ?, mcp_json = ?, sandbox_scope = ?, participate = ?,
              enabled = ?, version = version + 1, updated_at = ?
        WHERE id = ?`,
    ).run(
      v.name, v.category, v.description,
      JSON.stringify(v.skills), JSON.stringify(v.rules), JSON.stringify(v.knowledge),
      JSON.stringify(v.tools), JSON.stringify(v.mcp), v.sandboxScope, v.participate ? 1 : 0,
      v.enabled ? 1 : 0, nowIso, id,
    );
  } catch (e) {
    if (isUniqueError(e)) return { ok: false, code: 'DUPLICATE_NAME', message: `已有同名岗位「${v.name}」` };
    throw e;
  }
  const updated = getPosition(db, id);
  if (!updated) return { ok: false, code: 'INTERNAL', message: '岗位已更新但读不回来' };
  return { ok: true, position: updated };
}

/**
 * zx_20261202_5 S5：岗位能力卡 v2 的**最小写口**（只动 duties / approval_chain 两列）。
 *
 * 为什么单独一个写口：完整的 `updatePosition` 是"四段 + 岗位设置"的表单写口，
 *   把 v2 字段塞进去会让"这次没带"与"显式清空"分不开。本口只接受两件显式字段：
 *   · duties：数组或每行一条的文本；
 *   · approval_chain：对象数组（JSON）；坏 JSON/非数组**拒写**，绝不把原值抹成空。
 * 其余 v2 字段（models/data_scope/deliverable_templates）本轮仍只读。
 */
export function updatePositionCard(
  db: PositionDb,
  id: string,
  input: { duties?: unknown; approvalChain?: unknown },
  nowIso = new Date().toISOString(),
): PositionWriteResult {
  const existing = getPosition(db, id);
  if (!existing) return { ok: false, code: 'NOT_FOUND', message: '岗位不存在' };
  const hasDuties = input.duties !== undefined;
  const hasChain = input.approvalChain !== undefined;
  if (!hasDuties && !hasChain) return { ok: false, code: 'INVALID_INPUT', message: '没有可更新的能力卡字段（duties / approvalChain）' };

  let duties = existing.duties;
  if (hasDuties) {
    if (Array.isArray(input.duties)) {
      duties = input.duties.map((x) => (typeof x === 'string' ? x.trim() : '')).filter(Boolean);
    } else if (typeof input.duties === 'string') {
      const raw = input.duties.trim();
      if (!raw) duties = [];
      else if (raw.startsWith('[')) {
        try {
          const arr = JSON.parse(raw) as unknown;
          if (!Array.isArray(arr)) return { ok: false, code: 'INVALID_INPUT', message: 'duties 必须是字符串数组或每行一条' };
          duties = arr.map((x) => (typeof x === 'string' ? x.trim() : '')).filter(Boolean);
        } catch {
          return { ok: false, code: 'INVALID_INPUT', message: 'duties 的 JSON 无法解析' };
        }
      } else {
        duties = raw.split(/\r?\n/).map((x) => x.trim()).filter(Boolean);
      }
    } else {
      return { ok: false, code: 'INVALID_INPUT', message: 'duties 必须是字符串数组或文本' };
    }
  }

  let approvalChain = existing.approvalChain;
  if (hasChain) {
    if (Array.isArray(input.approvalChain)) {
      approvalChain = input.approvalChain.filter((x): x is Record<string, unknown> => !!x && typeof x === 'object' && !Array.isArray(x)) as unknown as typeof existing.approvalChain;
    } else if (typeof input.approvalChain === 'string') {
      const raw = input.approvalChain.trim();
      if (!raw) approvalChain = [];
      else {
        try {
          const arr = JSON.parse(raw) as unknown;
          if (!Array.isArray(arr)) return { ok: false, code: 'INVALID_INPUT', message: 'approval_chain 必须是对象数组（JSON）' };
          approvalChain = arr.filter((x): x is Record<string, unknown> => !!x && typeof x === 'object' && !Array.isArray(x)) as unknown as typeof existing.approvalChain;
        } catch {
          return { ok: false, code: 'INVALID_INPUT', message: 'approval_chain 的 JSON 无法解析' };
        }
      }
    } else {
      return { ok: false, code: 'INVALID_INPUT', message: 'approval_chain 必须是对象数组或 JSON 文本' };
    }
  }

  db.prepare(
    `UPDATE wa_positions SET duties_json = ?, approval_chain_json = ?, version = version + 1, updated_at = ? WHERE id = ?`,
  ).run(JSON.stringify(duties), JSON.stringify(approvalChain), nowIso, id);
  const updated = getPosition(db, id);
  if (!updated) return { ok: false, code: 'INTERNAL', message: '岗位已更新但读不回来' };
  return { ok: true, position: updated };
}

export function setPositionEnabled(db: PositionDb, id: string, enabled: boolean): PositionWriteResult {
  const existing = getPosition(db, id);
  if (!existing) return { ok: false, code: 'NOT_FOUND', message: '岗位不存在' };
  db.prepare(
    `UPDATE wa_positions SET enabled = ?, version = version + 1, updated_at = datetime('now') WHERE id = ?`,
  ).run(enabled ? 1 : 0, id);
  const updated = getPosition(db, id);
  if (!updated) return { ok: false, code: 'INTERNAL', message: '岗位已更新但读不回来' };
  return { ok: true, position: updated };
}

/**
 * 删除岗位。**不删已确认经验**：`wa_position_lessons` 行保留（`position_id` 无外键），
 *   项目绑定随之解除。返回保留的经验条数，页面据此提示「已解除绑定，经验已保留」。
 */
export function deletePosition(db: PositionDb, id: string): { deleted: boolean; unboundProjects: number; keptLessons: number } {
  const existing = getPosition(db, id);
  if (!existing) return { deleted: false, unboundProjects: 0, keptLessons: 0 };
  db.exec('BEGIN');
  try {
    const unbound = db.prepare('DELETE FROM wa_project_positions WHERE position_id = ?').run(id).changes;
    const kept = db.prepare('SELECT COUNT(*) AS n FROM wa_position_lessons WHERE position_id = ?').get(id) as { n?: number } | undefined;
    db.prepare('DELETE FROM wa_positions WHERE id = ?').run(id);
    db.exec('COMMIT');
    return { deleted: true, unboundProjects: unbound, keptLessons: Number(kept?.n ?? 0) };
  } catch (e) {
    try { db.exec('ROLLBACK'); } catch { /* 回滚失败保留原始错误 */ }
    throw e;
  }
}

/** 项目是否启用该岗位（缺行 = 未启用，不猜）。 */
export function setProjectPositionEnabled(db: PositionDb, projectId: string, positionId: string, enabled: boolean): boolean {
  if (!projectId || !positionId) return false;
  db.prepare(
    `INSERT INTO wa_project_positions (project_id, position_id, enabled, created_at)
     VALUES (?, ?, ?, datetime('now'))
     ON CONFLICT(project_id, position_id) DO UPDATE SET enabled = excluded.enabled`,
  ).run(projectId, positionId, enabled ? 1 : 0);
  return true;
}

/**
 * 本项目**可指派**的岗位：岗位自身启用 ∧ 项目绑定启用。
 * 禁用任一即撤下（历史任务不改，下一轮注入自然为空）。
 */
/**
 * zx_20261115_3 M4「传」（道德经「名亦既有，夫亦将知止」）：**项目默认岗位**——只在"恰好一个"时成立。
 *
 * 病根（真库）：362 个任务只有 1 个带岗位；岗位能力卡/经验/注入机器都在，但**建单时人不选** ⇒
 *   缘不起，经验永不现前。默认不是猜：项目绑定里**恰好 1 个启用岗位**是强信号；0 个或 ≥2 个
 *   一律返回 `null`（宁可没有，也不替用户选一个"看起来最像"的）。
 *
 * 复用 `listProjectEnabledPositions`（"能派给谁"的唯一读法）——不另写一份过滤 SQL。
 * 开关 `position.default_from_project` 由**调用方**判（缺省开）；本函数只回答"默认是谁"。
 */
export function defaultPositionForProject(db: PositionReadDb, projectId: string): { id: string; name: string } | null {
  // zx_20261115_3 M4 收口修（真标本：8 个 IM/建单回归套件因夹具无岗位表而"创建任务失败"）：
  //   默认岗位是**加料**，不是建单的必要条件——表缺失/读失败一律当作"没有默认"（null），
  //   绝不把读不到的岗位表变成"这条任务建不出来"。判据仍只有"恰好一个"那一条。
  try {
    const list = listProjectEnabledPositions(db, String(projectId ?? '').trim());
    if (list.length !== 1) return null;
    const only = list[0]!;
    return only.id ? { id: only.id, name: only.name } : null;
  } catch {
    return null;
  }
}

/* ── 建单岗位派生（zx_20261120_3 M1「职·全」） ───────────────────────────── */

/**
 * 岗位来源（任务详情/建单回执上屏的唯一词表）。
 *   explicit       显式指派
 *   parent         继承自父任务
 *   project_default 项目默认（项目恰好一个启用岗位）
 *   routine        岗位例行建单
 *   remote         跨机派来的任务（用 `context_json.dispatch_position`，不写本机 position_id）
 *   none           本单明确无岗位
 *   legacy         旧任务未记录来源（不回溯猜）
 */
export const TASK_POSITION_SOURCES = ['explicit', 'parent', 'project_default', 'routine', 'remote', 'auto_matched', 'none', 'legacy'] as const;
export type TaskPositionSource = (typeof TASK_POSITION_SOURCES)[number];
/**
 * zx_20261127_10 DSP-6「建议采纳闭环」：`position_match.source` 的**人话名**。
 *
 * 与 `TASK_POSITION_SOURCE_LABEL`（任务的岗位**来源**）是两件事：那个答"岗位从哪来"，
 * 这个答"这次匹配是谁定的"——引擎自动 vs 人工采纳，账上必须分得开。
 */
// DSP-6：词表搬到**零依赖模块**（渲染层要引它，而本模块链上有 logger）。
export { POSITION_MATCH_SOURCE_LABEL, positionMatchSourceLabel } from './position-match-labels.js';

/**
 * DSP-6：把一条**建议**落成任务岗位（人工采纳）。
 * 写 `position_id` + `position_source='auto_matched'` + `position_match.source='manual_adopt'`；
 * **不动历史任务**（只动指定任务），也不碰已有岗位之外的东西。
 */
export function adoptPositionSuggestion(
  db: Database.Database,
  opts: { taskId: string; positionId: string },
): { ok: true } | { ok: false; reason: string } {
  const taskId = String(opts.taskId ?? '').trim();
  const positionId = String(opts.positionId ?? '').trim();
  if (!taskId || !positionId) return { ok: false, reason: 'bad_input' };
  try {
    const t = db.prepare('SELECT context_json FROM wa_tasks WHERE id = ?').get(taskId) as { context_json?: string | null } | undefined;
    if (!t) return { ok: false, reason: 'task_not_found' };
    let ctx: Record<string, unknown> = {};
    try { ctx = JSON.parse(String(t.context_json ?? '{}')) as Record<string, unknown>; } catch { ctx = {}; }
    // 只改这两格，兄弟键原样保留（本仓"整份覆写会抹掉兄弟键"的老教训）。
    ctx.position_source = 'auto_matched';
    const pm: Record<string, unknown> = { ...((ctx.position_match as Record<string, unknown>) ?? {}), source: 'manual_adopt' };
    // zx_20261128_2 GUI 目视修：采纳后岗位**真的**换了 ⇒ DSP-7 的「实际差异」也要翻真，
    //   否则界面仍写「与父任务不同（待采纳）」，与事实相反。
    if (pm.parent_diff === true) pm.parent_diff_applied = true;
    if ('parent_suggested_position_id' in pm) delete pm.parent_suggested_position_id;
    // 已采纳 ⇒ 「为什么没采纳」不再成立，清掉，避免详情页继续写「未采纳原因」。
    if ('reason' in pm) delete pm.reason;
    ctx.position_match = pm;
    db.prepare("UPDATE wa_tasks SET position_id = ?, context_json = ?, updated_at = datetime('now') WHERE id = ?")
      .run(positionId, JSON.stringify(ctx), taskId);
    return { ok: true };
  } catch (err) {
    return { ok: false, reason: String((err as Error)?.message ?? err) };
  }
}

export const TASK_POSITION_SOURCE_LABEL: Record<TaskPositionSource, string> = {
  explicit: '显式指派',
  parent: '继承自父任务',
  project_default: '项目默认',
  routine: '岗位例行',
  remote: '跨机派单',
  auto_matched: '自动匹配',
  none: '未指派',
  legacy: '未记录（旧任务）',
};

export interface DerivedTaskPosition {
  positionId: string;
  source: TaskPositionSource;
  parentTaskId?: string;
  /** 项目默认/父/显式命中的岗位名（回执用；读不到为空）。 */
  positionName?: string;
  /** 显式给了但不可用（停用/未绑定/已删）——调用方必须拒绝，不得静默落空。 */
  invalidExplicit?: boolean;
}

export interface DeriveTaskPositionOpts {
  projectId: string;
  explicitPositionId?: string;
  parentTaskId?: string;
  /** 用户显式选了“不指派” ⇒ 不继承、不默认。 */
  explicitNone?: boolean;
  /** 由调用方按 `position.default_from_project` 开关决定；本函数不读设置。 */
  allowProjectDefault?: boolean;
}

/**
 * **所有建单路径的唯一派生**：显式 > 父继承 > 项目默认 > 无。
 *
 * 三条纪律：
 *   ① 显式给了不可用岗位 ⇒ `invalidExplicit:true`，调用方**拒绝**（不降级成父/默认）；
 *   ② 父岗位停用/项目未绑定 ⇒ **不继承**（落 none），不“带病继承”；
 *   ③ 纯读（只查 `wa_tasks` / 岗位表）——不写库、不读设置、不依赖时钟。
 */
/**
 * zx_20261127_10 DSP-1「统一配岗派生」：**所有建单路唯一的配岗派生口**。
 *
 * 病根（盘点稿 DSP-1）：同一个"给任务配岗位"的判断散在 8 处建单路里（GUI 建单 / 计划模式 /
 * create_task / spawn_subagent / 自动拆解 / 修复立项 / 远端回执 / 启动恢复），各写各的"先看谁、再看谁"，
 * 迟早分家。本函数把它们收成一处；**本期行为与 `deriveTaskPosition` 逐字等价**——
 * 不做任何新决策，只做"收敛"，让下一批的 `position.auto_apply_top`（缺省关：只产建议、不写岗位）
 * 有一个唯一落点可改。
 *
 * ⚠ 纪律：新代码**只准**调本函数；`deriveTaskPosition` 退居内部实现（`grep -rn "deriveTaskPosition("`
 *   应只剩定义处一行）。
 */
/** `position.auto_apply_top` 是否打开（**缺省关**；读不到 ⇒ 关）。 */
export function isAutoApplyTopEnabled(db: PositionReadDb): boolean {
  try { return readBoolSettingDefaultOff(db as never, 'position.auto_apply_top'); } catch { return false; }
}

export interface DispatchDraft extends DeriveTaskPositionOpts {
  /** 任务文本（标题+描述）。**给了才**做"建议 / 形态兜底"；不给 ⇒ 行为与 `deriveTaskPosition` 逐字一致。 */
  text?: string;
}

export interface DispatchSuggestion {
  positionId: string;
  name: string;
  score: number;
  matched: string[];
  from: 'keyword' | 'form';
  /** zx_20261128_2 B2：实测可靠性随建议落账（DSP-2 判据②；无样本时 value=0 且带计数）。 */
  reliability?: { value: number; passed: number; completed: number };
}

// 注意：`DispatchPosition` 这个名字已被本项目**另一件事**占用（节点上的岗位卡投影），故此处用 Resolved*。
export interface ResolvedDispatchPosition extends DerivedTaskPosition {
  /** 建议面：**只写不应用**（开关关时这是唯一产物） */
  suggested?: DispatchSuggestion;
  /** 建议是否被采纳（仅当 `position.auto_apply_top` 打开且高置信） */
  applied?: boolean;
  /**
   * zx_20261127_10 DSP-3「落因由」：**为什么没采纳建议 / 为什么回落**。
   * 不命中就必然有因由——"没有理由"和"理由为空"在用户眼里是同一件事，这里必须说清。
   */
  fallback?: { source: 'suggested_not_applied' | 'fallback_parent' | 'fallback_project_default' | 'none'; reason: 'auto_apply_off' | 'below_margin' | 'no_candidate' };
}

/**
 * zx_20261127_10 DSP-1 第三步：**建议与采纳分离**。
 *
 * 关（缺省）⇒ 返回 `suggested` 但 `positionId` 仍是继承/默认岗位 —— 界面给建议，不改世界；
 * 开 ⇒ 与旧行为一致（source=`auto_matched`）。
 */
export function resolveDispatchPosition(db: PositionReadDb, opts: DispatchDraft): ResolvedDispatchPosition {
  const base = deriveTaskPosition(db, opts);
  const text = String(opts.text ?? '').trim();
  const sourceOf = (b: DerivedTaskPosition): 'fallback_parent' | 'fallback_project_default' | 'none' =>
    b.source === 'parent' ? 'fallback_parent' : b.source === 'project_default' ? 'fallback_project_default' : 'none';
  if (!text) return base;
  let suggestion: DispatchSuggestion | undefined;
  let hadCandidates = false;
  try {
    const suggestions = suggestPositionsForTask(db as never, { projectId: opts.projectId, title: text, description: '' });
    hadCandidates = suggestions.length > 0;
    const auto = chooseAutoMatchPosition(suggestions);
    if (auto) {
      suggestion = { positionId: auto.positionId, name: auto.name, score: auto.score, matched: auto.matched.slice(0, 5), from: 'keyword', ...(auto.reliability ? { reliability: auto.reliability } : {}) };
    } else {
      const form = chooseFormFallbackPosition(db, opts.projectId, text);
      if (form) {
        let rel: { value: number; passed: number; completed: number } | undefined;
        try { rel = positionReliability(db, form.positionId); } catch { rel = undefined; }
        suggestion = { positionId: form.positionId, name: form.name, score: 0, matched: [form.category], from: 'form', ...(rel ? { reliability: rel } : {}) };
      }
    }
  } catch { suggestion = undefined; }
  // DSP-3：没建议 ⇒ 如实给因由（有候选但没过闸 = below_margin；压根没候选 = no_candidate）
  const noSuggestionReason: 'below_margin' | 'no_candidate' = hadCandidates ? 'below_margin' : 'no_candidate';
  if (!suggestion) return { ...base, fallback: { source: sourceOf(base), reason: noSuggestionReason } };
  if (!isAutoApplyTopEnabled(db)) {
    return { ...base, suggested: suggestion, applied: false, fallback: { source: 'suggested_not_applied', reason: 'auto_apply_off' } };
  }
  return {
    positionId: suggestion.positionId,
    source: 'auto_matched',
    positionName: suggestion.name,
    ...(base.parentTaskId ? { parentTaskId: base.parentTaskId } : {}),
    suggested: suggestion,
    applied: true,
  };
}

export function deriveTaskPosition(db: PositionReadDb, opts: DeriveTaskPositionOpts): DerivedTaskPosition {
  const projectId = String(opts.projectId ?? '').trim();
  const explicit = String(opts.explicitPositionId ?? '').trim();
  if (explicit) {
    const p = resolveTaskPosition(db, projectId, explicit);
    return p
      ? { positionId: p.id, source: 'explicit', positionName: p.name }
      : { positionId: '', source: 'none', invalidExplicit: true };
  }
  if (opts.explicitNone) return { positionId: '', source: 'none' };
  const parentId = String(opts.parentTaskId ?? '').trim();
  if (parentId) {
    try {
      const row = db.prepare('SELECT position_id FROM wa_tasks WHERE id = ?').get(parentId) as { position_id?: unknown } | undefined;
      const pid = String(row?.position_id ?? '').trim();
      if (pid) {
        const p = resolveTaskPosition(db, projectId, pid);
        // 父岗位停用/项目解绑 ⇒ **不继承也不落默认**（落 none）——不把“父岗已失效”悄悄换成另一个岗。
        return p
          ? { positionId: p.id, source: 'parent', parentTaskId: parentId, positionName: p.name }
          : { positionId: '', source: 'none' };
      }
    } catch { /* 父行读不到 ⇒ 按“父没岗位”走默认；读不到不等于父岗无效 */ }
  }
  if (opts.allowProjectDefault) {
    const def = defaultPositionForProject(db, projectId);
    if (def) return { positionId: def.id, source: 'project_default', positionName: def.name };
  }
  return { positionId: '', source: 'none' };
}

/** 派生结果 → `context_json` 的来源两键（只这两键，不碰兄弟键）。 */
export function positionContextFields(d: DerivedTaskPosition): Record<string, unknown> {
  return {
    position_source: d.source,
    ...(d.parentTaskId ? { position_inherited_from: d.parentTaskId } : {}),
  };
}

/**
 * 从任务上下文读来源（zx_20261120_3 M2「职·见」）——**不回溯猜**：
 *   · 有 `position_source` 词表值 ⇒ 原值；
 *   · 无键但有 `position_id` ⇒ `legacy`（旧任务未记录来源）；
 *   · 无键、无本机岗位、有 `dispatch_position` ⇒ `remote`（跨机派来的）；
 *   · 其余 ⇒ `legacy`。
 */
export function taskPositionSourceOf(
  ctx: Record<string, unknown> | null | undefined,
  hasPositionId: boolean,
): { source: TaskPositionSource; parentTaskId?: string } {
  const o = ctx && typeof ctx === 'object' && !Array.isArray(ctx) ? ctx : {};
  const raw = String((o as Record<string, unknown>).position_source ?? '').trim();
  if ((TASK_POSITION_SOURCES as readonly string[]).includes(raw)) {
    const source = raw as TaskPositionSource;
    const parent = String((o as Record<string, unknown>).position_inherited_from ?? '').trim();
    return source === 'parent' && parent ? { source, parentTaskId: parent } : { source };
  }
  if (hasPositionId) return { source: 'legacy' };
  const dispatch = (o as Record<string, unknown>).dispatch_position;
  if (dispatch && typeof dispatch === 'object' && !Array.isArray(dispatch)) return { source: 'remote' };
  return { source: 'legacy' };
}

export function listProjectEnabledPositions(db: PositionReadDb, projectId: string): Position[] {
  if (!projectId) return [];
  const rows = db
    .prepare(
      `SELECT p.* FROM wa_positions p
         JOIN wa_project_positions pp ON pp.position_id = p.id AND pp.project_id = ?
        WHERE p.enabled = 1 AND pp.enabled = 1
        ORDER BY p.name ASC`,
    )
    .all(projectId) as Array<Record<string, unknown>>;
  return rows.map(rowToPosition);
}

/** zx_20261124_2「岗·单」：建单岗位建议（只读、可解释；不写库、不改任务）。 */
export interface PositionSuggestion {
  positionId: string;
  name: string;
  /** 0..1：任务文本词元被该岗位文本覆盖的比例。 */
  score: number;
  /** 命中的词元（前 5 个，供"为什么是它"上屏）。 */
  matched: string[];
  /** 直接可上屏的一句人话（不编分数）。 */
  reason: string;
  /**
   * zx_20261127_10 DSP-2：**实测可靠性**（借 `node-match.ts` 的双尺结构）。
   * `value = acceptancePassed / taskCompleted`（无样本 ⇒ 0，且如实带上计数）。
   * 权重压在 0.15（方案要求 0.10–0.20），**三道闸原样保留**——它只改排序，不改准入门槛。
   */
  reliability?: { value: number; passed: number; completed: number };
}

/**
 * zx_20261124_2「岗·单」（维特根斯坦·意义即用法）：**任务文本 → 岗位候选**的确定性派生。
 *
 * 职责边界：
 *   · 候选集＝**本项目已启用 ∧ 岗位启用**（与 `listProjectEnabledPositions` 同一把尺）；
 *   · 只做词元覆盖（复用经验相关性同一套 `relevanceTokens`），零 LLM、零 token；
 *   · 未达阈值 ⇒ 空数组（"没算出来"≠"不相关"，也不硬凑一个岗位）；
 *   · **只建议**：不写 `wa_tasks.position_id`，采纳仍走建单的显式指派。
 */
/** DSP-2 的权重（方案要求 0.10–0.20；取中位，且**不**触碰任何闸门常量）。 */
export const POSITION_RELIABILITY_WEIGHT = 0.15;

/**
 * zx_20261127_10 DSP-2：某岗位的**实测可靠性** = 该岗位下已完成任务的验收通过率。
 * 无已完成样本 ⇒ `{ value: 0, passed: 0, completed: 0 }`（**不编**、不按 0.5 填充）。
 */
export function positionReliability(db: PositionReadDb, positionId: string): { value: number; passed: number; completed: number } {
  const id = String(positionId ?? '').trim();
  if (!id) return { value: 0, passed: 0, completed: 0 };
  try {
    const row = db.prepare(
      `SELECT COUNT(*) AS completed,
              COALESCE(SUM(CASE WHEN json_extract(context_json,'$.acceptance_check.verified') = 1 THEN 1 ELSE 0 END), 0) AS passed
         FROM wa_tasks WHERE position_id = ? AND status = 'completed'`,
    ).get(id) as { completed?: number; passed?: number } | undefined;
    const completed = Number(row?.completed ?? 0) || 0;
    const passed = Number(row?.passed ?? 0) || 0;
    return { value: completed > 0 ? Math.round((passed / completed) * 1000) / 1000 : 0, passed, completed };
  } catch { return { value: 0, passed: 0, completed: 0 }; }
}

export function suggestPositionsForTask(
  db: PositionReadDb,
  input: { projectId: string; title?: string; description?: string; limit?: number },
): PositionSuggestion[] {
  const projectId = String(input.projectId ?? '').trim();
  if (!projectId) return [];
  const text = `${String(input.title ?? '').trim()} ${String(input.description ?? '').trim()}`.trim();
  if (!text) return [];
  const taskTokens = relevanceTokens(text);
  if (taskTokens.size === 0) return [];
  const limit = Math.max(1, Number(input.limit) || POSITION_SUGGEST_LIMIT);
  const candidates: PositionSuggestion[] = [];
  for (const p of listProjectEnabledPositions(db, projectId)) {
    const hay = relevanceTokens([
      p.name, p.description, ...p.rules, ...p.skills, ...p.knowledge,
    ].join(' '));
    let hits = 0;
    const matched: string[] = [];
    for (const t of taskTokens) {
      if (!hay.has(t)) continue;
      hits++;
      if (matched.length < 5) matched.push(t);
    }
    // zx_20261203_4 S3：长描述按封顶分母算覆盖率——否则描述越长，同一个岗位越不可能过线。
    // 分母封顶后 base 可能 >1（命中数超过 80）；保留它作排序分，不夹回 1（否则多岗打平、可靠性白算）。
    const base = hits / Math.min(taskTokens.size, POSITION_SUGGEST_MAX_DENOM);
    // 准入闸用**基础分**判（三道闸不因可靠性高就放过低分岗位）；可靠性只参与排序。
    if (hits < POSITION_SUGGEST_MIN_HITS || base < POSITION_SUGGEST_MIN_SCORE) continue;
    const rel = positionReliability(db, p.id);
    // ⚠ 不夹到 1：满覆盖（base=1）时若夹断，两岗会打平、胜出靠名字排序（偶然）——可靠性就白算了。
    const score = Math.round((base + rel.value * POSITION_RELIABILITY_WEIGHT) * 1000) / 1000;
    candidates.push({
      positionId: p.id,
      name: p.name,
      score,
      matched,
      reliability: rel,
      reason: `岗位「${p.name}」命中：${matched.join('、')}${rel.completed > 0 ? `（实测通过率 ${rel.passed}/${rel.completed}）` : ''}`,
    });
  }
  candidates.sort((a, b) => b.score - a.score || a.name.localeCompare(b.name, 'zh'));
  return candidates.slice(0, limit);
}

/**
 * zx_20261125_1 批1「岗·配」：从建单建议里挑**够格自动配岗**的那一个。
 *
 * 规则（三条同时满足；缺一即 `null`，不猜）：
 *   · `top.score >= POSITION_AUTO_MATCH_MIN_SCORE`；
 *   · `top.matched.length >= POSITION_AUTO_MATCH_MIN_HITS`；
 *   · `top.score - second.score >= POSITION_AUTO_MATCH_MARGIN`（无第二名按 0 计）。
 *
 * 只读纯函数：不写库、不改任务；调用方（拆解落行）负责把 `position_id`/`position_source`/
 * `position_match` 落账。候选集已由 `suggestPositionsForTask` 限定为**项目已启用 ∧ 岗位启用**。
 */
/**
 * zx_20261127_4 B5-a「位」：**形态兜底岗位**——关键词打分没命中时，按子任务形态归到同类目的唯一岗位。
 *
 * 病根（真标本 `5816c0c7`）：四个子任务 `position_source` **4/4 全是父岗位「设计师」**，
 * 而其中两个是源码盘点（研究型）、一个是撰写总方案（文档型），项目里明明绑了架构师/分析师/技术文档。
 * 根因是 `chooseAutoMatchPosition` 的三道闸（最低分/最少命中/领先幅度）对中文短标题过严，
 * 低置信一律回父岗位——「回旧行为」对"父岗位恰好合适"是保守，对"四个孩子同一岗"就是失真。
 *
 * 本函数只兜**两种形态**、且只在同类目**恰好一个**启用岗位时命中（多个 ⇒ 不猜，仍回父岗位）。
 * 不新增持久化枚举值：`position_source` 仍写 `auto_matched`，来路记在 `position_match.source='form_fallback'`。
 */
export const FORM_POSITION_RULES: ReadonlyArray<{ re: RegExp; category: string }> = [
  { re: /盘点|调研|梳理|分析|对比|评估|现状|排查|定位缺陷/, category: 'analysis' },
  { re: /撰写|起草|编写|文档|说明书|手册|总方案/, category: 'docs' },
  // zx_20261127_10 DSP-4：从两条硬正则扩成「形态 → 类目」表（≥4 条），覆盖设计/研发/验证三类常见形态。
  { re: /界面|视觉|排版|交互|配色|组件库|设计稿/, category: 'design' },
  { re: /实现|重构|修复|编码|接口开发|功能开发/, category: 'tech' },
  { re: /测试|用例|回归|复现|验证缺陷/, category: 'quality' },
];

/** DSP-4：自定义/别写的类目名归一到规范类目（`analyze` → `analysis`，`文档` → `docs`）。 */
export const FORM_CATEGORY_ALIAS: Record<string, string> = {
  analyze: 'analysis', analyse: 'analysis', 分析: 'analysis',
  文档: 'docs', doc: 'docs', documents: 'docs',
  设计: 'design', tech: 'tech', 研发: 'tech',
  测试: 'quality', qa: 'quality',
};

export function canonicalCategory(raw: string): string {
  const k = String(raw ?? '').trim().toLowerCase();
  return FORM_CATEGORY_ALIAS[k] ?? k;
}

export function chooseFormFallbackPosition(
  db: PositionReadDb,
  projectId: string,
  text: string,
): { positionId: string; name: string; category: string } | null {
  const t = String(text ?? '');
  if (!t) return null;
  for (const rule of FORM_POSITION_RULES) {
    if (!rule.re.test(t)) continue;
    let list: Position[] = [];
    try { list = listProjectEnabledPositions(db, projectId); } catch { return null; }
    const same = list.filter((p) => canonicalCategory(p.category) === rule.category);
    if (same.length === 0) return null;
    if (same.length === 1) return { positionId: same[0]!.id, name: same[0]!.name, category: rule.category };
    // DSP-4：同类目多岗 ⇒ 用 DSP-2 的**实测可靠性**决胜；打平/全无样本 ⇒ 仍"不猜"。
    const scored = same
      .map((p) => ({ p, rel: positionReliability(db, p.id) }))
      .sort((a, b) => b.rel.value - a.rel.value || b.rel.completed - a.rel.completed);
    const [first, second] = scored;
    if (!first || !second) return null;
    if (first.rel.value === second.rel.value) return null;
    return { positionId: first.p.id, name: first.p.name, category: rule.category };
  }
  return null;
}

export function chooseAutoMatchPosition(suggestions: readonly PositionSuggestion[]): PositionSuggestion | null {
  const top = suggestions[0];
  if (!top) return null;
  if (top.score < POSITION_AUTO_MATCH_MIN_SCORE) return null;
  if (top.matched.length < POSITION_AUTO_MATCH_MIN_HITS) return null;
  const second = suggestions[1];
  if (top.score - (second?.score ?? 0) < POSITION_AUTO_MATCH_MARGIN) return null;
  return top;
}

/**
 * zx_20261113_1 B1「联」：项目详情「岗位」卡的**只读投影**。
 *
 * 与 `listProjectEnabledPositions` 的分界：那个回答"**能派给谁**"（只回已启用的），
 * 这个回答"**这个项目有哪些岗位、各自干了多少**"——含未启用项，页面才看得见"为什么派不了"。
 * 计数全在 SQL 里一次取齐，renderer 不再遍历任务自己加。
 *
 * `taskActive` 的"在办"口径取既有非终态词表（pending / executing / running / paused），
 * archived 仍计入 `taskTotal`（它是项目历史的一部分），但不计入"在办"。
 */
export interface ProjectPositionBoardRow {
  id: string;
  name: string;
  category: string;
  enabled: boolean;
  bound: boolean;
  builtin: boolean;
  version: number;
  taskTotal: number;
  taskCompleted: number;
  taskActive: number;
  pendingLessons: number;
  /** zx_20261124_2「一眼·见」：本项目任务**真注入过**的不同经验条数（真源=注入账）。 */
  usedLessons: number;
}

/**
 * zx_20261113_1 B5「像」：岗位画像——**一处派生、只读**。
 *
 * 回答四个问题（岗位页第一屏）：
 *   ① 做过多少（任务总/完成/失败/在办/归档）；
 *   ② 做得怎么样（验收通过数——按 `context_json.acceptance_check` 的 passed==criteria 判定）；
 *   ③ 学到什么（待审/采纳/拒绝/已晋升经验）；
 *   ④ 用了多少（岗位注入账：行数 / est_tokens / 完成 / 失败 / 浪费字数）。
 *
 * 读不到注入账时 `injections.available=false` + 原因——不把"没读到"写成 0。
 */
export interface PositionProfile {
  positionId: string;
  taskTotal: number;
  taskCompleted: number;
  taskFailed: number;
  taskActive: number;
  taskArchived: number;
  acceptancePassed: number;
  projectCount: number;
  lessons: {
    total: number; pending: number; accepted: number; rejected: number; promoted: number;
    /** zx_20261120_3 M3：退役/被替代/待复验/未验证（只统计已采纳可迁移的注入候选）。 */
    retired: number; superseded: number; stale: number; unverified: number;
    /** zx_20261124_2「岗·积」：逐条建议汇总（只读派生，不自动改）。 */
    promoteSuggested: number; retireSuggested: number; needsVerify: number;
  };
  /** zx_20261120_3 M4/M6：可调用技能账（草案/已批准/已拒绝/使用次数）。 */
  skills: { draft: number; approved: number; rejected: number; uses: number; lastUsedAt: string };
  injections: {
    available: boolean;
    reason: string;
    rows: number;
    estTokens: number;
    completed: number;
    failed: number;
    pending: number;
    wasteChars: number;
  };
  lastActive: string;
}

export function positionProfile(db: PositionDb, positionId: string, opts: { now?: string } = {}): PositionProfile | null {
  const pid = String(positionId ?? '').trim();
  if (!pid) return null;
  const position = getPosition(db, pid);
  if (!position) return null;

  const task = db
    .prepare(
      `SELECT COUNT(*) AS total,
              COALESCE(SUM(CASE WHEN status = 'completed' THEN 1 ELSE 0 END), 0) AS completed,
              COALESCE(SUM(CASE WHEN status = 'failed' THEN 1 ELSE 0 END), 0) AS failed,
              COALESCE(SUM(CASE WHEN status IN ('pending','executing','running','paused') THEN 1 ELSE 0 END), 0) AS active,
              COALESCE(SUM(CASE WHEN status = 'archived' THEN 1 ELSE 0 END), 0) AS archived,
              COALESCE(SUM(CASE
                WHEN status = 'completed'
                 AND json_valid(context_json)
                 AND CAST(json_extract(context_json, '$.acceptance_check.criteria_total') AS INTEGER) > 0
                 AND CAST(json_extract(context_json, '$.acceptance_check.passed_total') AS INTEGER)
                   = CAST(json_extract(context_json, '$.acceptance_check.criteria_total') AS INTEGER)
                THEN 1 ELSE 0 END), 0) AS acceptance_passed,
              COALESCE(MAX(COALESCE(updated_at, created_at)), '') AS last_active
         FROM wa_tasks
        WHERE position_id = ?`,
    )
    .get(pid) as Record<string, unknown> | undefined;

  const lesson = db
    .prepare(
      `SELECT COUNT(*) AS total,
              COALESCE(SUM(CASE WHEN status = 'pending' THEN 1 ELSE 0 END), 0) AS pending,
              COALESCE(SUM(CASE WHEN status = 'accepted' THEN 1 ELSE 0 END), 0) AS accepted,
              COALESCE(SUM(CASE WHEN status = 'rejected' THEN 1 ELSE 0 END), 0) AS rejected,
              COALESCE(SUM(CASE WHEN promoted_to IS NOT NULL AND promoted_to <> '' THEN 1 ELSE 0 END), 0) AS promoted,
              COALESCE(SUM(CASE WHEN retired_at IS NOT NULL THEN 1 ELSE 0 END), 0) AS retired,
              COALESCE(SUM(CASE WHEN superseded_by IS NOT NULL AND superseded_by <> '' THEN 1 ELSE 0 END), 0) AS superseded
         FROM wa_position_lessons
        WHERE position_id = ?`,
    )
    .get(pid) as Record<string, unknown> | undefined;

  let injections: PositionProfile['injections'] = {
    available: true, reason: '', rows: 0, estTokens: 0, completed: 0, failed: 0, pending: 0, wasteChars: 0,
  };
  try {
    const inj = db
      .prepare(
        `SELECT COUNT(*) AS rows,
                COALESCE(SUM(ci.est_tokens), 0) AS tokens,
                COALESCE(SUM(CASE WHEN ci.outcome = 'completed' THEN 1 ELSE 0 END), 0) AS completed,
                COALESCE(SUM(CASE WHEN ci.outcome = 'failed' THEN 1 ELSE 0 END), 0) AS failed,
                COALESCE(SUM(CASE WHEN ci.outcome NOT IN ('completed','failed') THEN 1 ELSE 0 END), 0) AS pending,
                COALESCE(SUM(CASE WHEN ci.outcome = 'failed' THEN ci.chars ELSE 0 END), 0) AS waste
           FROM wa_context_injections ci
           JOIN wa_tasks t ON t.id = ci.task_id
          WHERE t.position_id = ? AND ci.source = 'position'`,
      )
      .get(pid) as Record<string, unknown>;
    injections = {
      available: true,
      reason: '',
      rows: Number(inj?.rows) || 0,
      estTokens: Number(inj?.tokens) || 0,
      completed: Number(inj?.completed) || 0,
      failed: Number(inj?.failed) || 0,
      pending: Number(inj?.pending) || 0,
      wasteChars: Number(inj?.waste) || 0,
    };
  } catch (e) {
    injections = {
      available: false,
      reason: (e as Error)?.message || String(e),
      rows: 0, estTokens: 0, completed: 0, failed: 0, pending: 0, wasteChars: 0,
    };
  }

  // zx_20261120_3 M3：时效计数只对「可进注入池」的经验（已采纳/可迁移/未退役/未替代）统计。
  // zx_20261124_2「岗·积」：同一遍顺带汇总逐条建议（只读，不改库）。
  let stale = 0;
  let unverified = 0;
  let promoteSuggested = 0;
  let retireSuggested = 0;
  let needsVerify = 0;
  try {
    const nowIso = opts.now ?? new Date().toISOString();
    const usage = lessonCompletedUseMap(db, pid);
    const injCounts = lessonInjectionCounts(db, pid);
    const crossCounts = lessonCrossProjectCounts(db, pid);
    const rows = db.prepare(
      `SELECT * FROM wa_position_lessons
        WHERE position_id = ? AND status = 'accepted' AND reusable = 1
          AND retired_at IS NULL AND (superseded_by IS NULL OR superseded_by = '')`,
    ).all(pid) as Array<Record<string, unknown>>;
    for (const r of rows) {
      const id = String(r.id ?? '');
      const l = rowToLesson({
        ...r,
        injected_count: injCounts.get(id) ?? 0,
        cross_project_count: crossCounts.get(id) ?? 0,
      });
      const f = lessonFreshness(l, usage.get(l.id), nowIso);
      if (f === 'stale') stale++;
      else if (f === 'unverified') unverified++;
      if (l.promoteSuggested) promoteSuggested++;
      if (!l.verifiedAt) needsVerify++;
      if (f === 'stale' && l.crossProjectCount === 0) retireSuggested++;
    }
  } catch { /* 读不到按 0，不抛 */ }

  // zx_20261120_3 M6：技能账（真源=wa_position_skills；表缺失/读不到按 0，不抛）。
  const skills = { draft: 0, approved: 0, rejected: 0, uses: 0, lastUsedAt: '' };
  try {
    const rows = db.prepare(
      `SELECT status, COUNT(*) AS n, COALESCE(SUM(use_count), 0) AS uses, COALESCE(MAX(last_used_at), '') AS last
         FROM wa_position_skills WHERE position_id = ? GROUP BY status`,
    ).all(pid) as Array<{ status?: unknown; n?: unknown; uses?: unknown; last?: unknown }>;
    for (const r of rows) {
      const s = String(r.status ?? '');
      if (s === 'draft' || s === 'approved' || s === 'rejected') skills[s] += Number(r.n) || 0;
      skills.uses += Number(r.uses) || 0;
      const last = String(r.last ?? '');
      if (last > skills.lastUsedAt) skills.lastUsedAt = last;
    }
  } catch { /* 旧库无表 ⇒ 全 0 */ }

  const projects = listPositionProjects(db, pid).filter((p) => !p.archived && p.enabled);
  return {
    positionId: pid,
    taskTotal: Number(task?.total) || 0,
    taskCompleted: Number(task?.completed) || 0,
    taskFailed: Number(task?.failed) || 0,
    taskActive: Number(task?.active) || 0,
    taskArchived: Number(task?.archived) || 0,
    acceptancePassed: Number(task?.acceptance_passed) || 0,
    projectCount: projects.length,
    lessons: {
      total: Number(lesson?.total) || 0,
      pending: Number(lesson?.pending) || 0,
      accepted: Number(lesson?.accepted) || 0,
      rejected: Number(lesson?.rejected) || 0,
      promoted: Number(lesson?.promoted) || 0,
      retired: Number(lesson?.retired) || 0,
      superseded: Number(lesson?.superseded) || 0,
      stale,
      unverified,
      promoteSuggested,
      retireSuggested,
      needsVerify,
    },
    skills,
    injections,
    lastActive: String(task?.last_active ?? ''),
  };
}

export function listProjectPositionBoard(db: PositionDb, projectId: string): ProjectPositionBoardRow[] {
  const pid = String(projectId ?? '').trim();
  if (!pid) return [];
  const rows = db
    .prepare(
      `SELECT p.id, p.name, p.category, p.enabled, p.builtin, p.version,
              COALESCE(pp.enabled, 0) AS bound,
              COALESCE(t.total, 0) AS task_total,
              COALESCE(t.completed, 0) AS task_completed,
              COALESCE(t.active, 0) AS task_active,
              COALESCE(l.pending, 0) AS pending_lessons,
              COALESCE(u.used, 0) AS used_lessons
         FROM wa_positions p
         LEFT JOIN wa_project_positions pp
           ON pp.position_id = p.id AND pp.project_id = ?
         LEFT JOIN (
           SELECT position_id,
                  COUNT(*) AS total,
                  SUM(CASE WHEN status = 'completed' THEN 1 ELSE 0 END) AS completed,
                  SUM(CASE WHEN status IN ('pending','executing','running','paused') THEN 1 ELSE 0 END) AS active
             FROM wa_tasks
            WHERE project_id = ? AND position_id <> ''
            GROUP BY position_id
         ) t ON t.position_id = p.id
         LEFT JOIN (
           SELECT position_id, COUNT(*) AS pending
             FROM wa_position_lessons
            WHERE project_id = ? AND status = 'pending'
            GROUP BY position_id
         ) l ON l.position_id = p.id
         LEFT JOIN (
           SELECT l.position_id, COUNT(DISTINCT substr(ci.ref_id, 8)) AS used
             FROM wa_context_injections ci
             JOIN wa_tasks t ON t.id = ci.task_id
             JOIN wa_position_lessons l ON l.id = substr(ci.ref_id, 8)
            WHERE ci.source = 'position' AND ci.ref_id LIKE 'lesson:%' AND t.project_id = ?
            GROUP BY l.position_id
         ) u ON u.position_id = p.id
        ORDER BY bound DESC, p.enabled DESC, p.name ASC`,
    )
    .all(pid, pid, pid, pid) as Array<Record<string, unknown>>;
  return rows.map((r) => ({
    id: String(r.id ?? ''),
    name: String(r.name ?? ''),
    category: String(r.category ?? ''),
    enabled: Number(r.enabled) === 1,
    bound: Number(r.bound) === 1,
    builtin: Number(r.builtin) === 1,
    version: Number(r.version) || 1,
    taskTotal: Number(r.task_total) || 0,
    taskCompleted: Number(r.task_completed) || 0,
    taskActive: Number(r.task_active) || 0,
    pendingLessons: Number(r.pending_lessons) || 0,
    usedLessons: Number(r.used_lessons) || 0,
  }));
}

/* ── 经验候选与人工确认 ─────────────────────────────────────────────────── */

/**
 * 收口时写候选（`INSERT OR IGNORE`，`UNIQUE(position_id, task_id)` 保证重跑不重复）。
 * 只写 `pending`；是否采纳由用户决定。返回是否真插入（false = 已有候选或写入失败）。
 */
export function insertPositionLessonCandidate(
  db: PositionDb,
  input: {
    positionId: string;
    taskId: string;
    projectId: string;
    content: string;
    source?: string;
    reusable?: boolean;
    origin?: 'local' | 'imported';
    /** zx_20261120_3 M3：适用条件（导入/桥接可带；空=未标注）。 */
    appliesTo?: string;
    /** zx_20261120_3 M5：显式覆盖验证时刻（项目知识桥接传 null = 未在本机任务验证）。 */
    verifiedAt?: string | null;
  },
): boolean {
  const positionId = String(input.positionId ?? '').trim();
  const taskId = String(input.taskId ?? '').trim();
  const content = String(input.content ?? '').trim().slice(0, POSITION_LESSON_MAX);
  if (!positionId || !taskId || !content) return false;
  const id = `les_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
  const origin = input.origin === 'imported' ? 'imported' : 'local';
  // zx_20261120_3 M3：本地候选在收口时已有本机证据（验收通过），记 verified_at；
  //   导入经验**未在本机验证**，留 NULL，待人工 verify。
  const verifiedAt = input.verifiedAt !== undefined
    ? input.verifiedAt
    : (origin === 'local' ? new Date().toISOString() : null);
  try {
    const r = db.prepare(
      `INSERT OR IGNORE INTO wa_position_lessons
         (id, position_id, task_id, project_id, content, status, source, reusable, origin, verified_at, applies_to)
       VALUES (?, ?, ?, ?, ?, 'pending', ?, ?, ?, ?, ?)`,
    ).run(
      id, positionId, taskId, String(input.projectId ?? ''), content,
      String(input.source ?? 'summary'),
      input.reusable ? 1 : 0,
      origin,
      verifiedAt,
      String(input.appliesTo ?? '').trim().slice(0, 200),
    );
    return r.changes > 0;
  } catch (e) {
    console.warn('[positions] 候选经验写入失败:', (e as Error)?.message || String(e));
    return false;
  }
}

export type LessonDecideResult =
  | { ok: true; lesson: PositionLesson }
  | { ok: false; code: string; message: string };

/**
 * 人工确认：只允许 `pending → accepted/rejected`，已决状态**不回到 pending**。
 * 采纳后进入注入；拒绝后不注入。两种决定都可由调用方落审计。
 */
export function decidePositionLesson(
  db: PositionDb,
  lessonId: string,
  decision: PositionLessonDecision,
  by = '',
  nowIso = new Date().toISOString(),
): LessonDecideResult {
  if (!isPositionLessonDecision(decision)) {
    return { ok: false, code: 'BAD_DECISION', message: '只能采纳或拒绝' };
  }
  const cur = db.prepare('SELECT status FROM wa_position_lessons WHERE id = ?').get(lessonId) as { status?: string } | undefined;
  if (!cur) return { ok: false, code: 'NOT_FOUND', message: '候选经验不存在' };
  if (String(cur.status ?? '') !== 'pending') {
    return { ok: false, code: 'ALREADY_DECIDED', message: '这条经验已经处理过了' };
  }
  const r = db.prepare(
    `UPDATE wa_position_lessons
        SET status = ?, decided_at = ?, decided_by = ?
      WHERE id = ? AND status = 'pending'`,
  ).run(decision, nowIso, String(by ?? ''), lessonId);
  if (r.changes === 0) return { ok: false, code: 'ALREADY_DECIDED', message: '这条经验已经处理过了' };
  const row = db
    .prepare(
      `SELECT l.*, COALESCE(t.title, '') AS task_title, COALESCE(p.name, '') AS project_name
         FROM wa_position_lessons l
         LEFT JOIN wa_tasks t ON t.id = l.task_id
         LEFT JOIN wa_projects p ON p.id = l.project_id
        WHERE l.id = ?`,
    )
    .get(lessonId) as Record<string, unknown> | undefined;
  if (!row) return { ok: false, code: 'INTERNAL', message: '已处理但读不回来' };
  return { ok: true, lesson: rowToLesson(row) };
}

export type LessonUpdateResult =
  | { ok: true; lesson: PositionLesson }
  | { ok: false; code: string; message: string };

/**
 * zx_20261113_2 M17：编辑一条经验的内容（人工缩短后再晋升）。
 *
 * 病根（2026-11-13 用户实测）：晋升规则要求单条 ≤ `POSITION_ITEM_MAX`（200 字），
 *   但界面只有「采纳 / 晋升」，没有编辑入口——错误提示「先编辑缩短再晋升」指向一个不存在的操作。
 *
 * 口径：只能编辑**未晋升**的经验（已晋升的段落是独立副本，改源文不会同步，必须先撤回）；
 *   内容非空且 ≤ `POSITION_LESSON_MAX`（300，经验本体的上限）；状态不改（采纳/待审保持原状）。
 */
export function updatePositionLessonContent(
  db: PositionDb,
  lessonId: string,
  content: string,
): LessonUpdateResult {
  const id = String(lessonId ?? '').trim();
  if (!id) return { ok: false, code: 'NOT_FOUND', message: '经验不存在' };
  const row = db.prepare('SELECT * FROM wa_position_lessons WHERE id = ?').get(id) as Record<string, unknown> | undefined;
  if (!row) return { ok: false, code: 'NOT_FOUND', message: '经验不存在（可能已删除）' };
  const lesson = rowToLesson(row);
  if (lesson.promotedTo) {
    return { ok: false, code: 'ALREADY_PROMOTED', message: '这条经验已晋升；改源文不会同步已晋升的段落——先撤回晋升再编辑' };
  }
  const text = String(content ?? '').trim();
  if (!text) return { ok: false, code: 'EMPTY_CONTENT', message: '经验内容不能为空' };
  if (text.length > POSITION_LESSON_MAX) {
    return { ok: false, code: 'TOO_LONG', message: `经验最多 ${POSITION_LESSON_MAX} 字（当前 ${text.length} 字）` };
  }
  db.prepare('UPDATE wa_position_lessons SET content = ? WHERE id = ?').run(text, id);
  const updated = db.prepare('SELECT * FROM wa_position_lessons WHERE id = ?').get(id) as Record<string, unknown>;
  return { ok: true, lesson: rowToLesson(updated) };
}

/* ── 经验晋升（zx_20261113_1 B4「晋」） ─────────────────────────────────── */

export const POSITION_LESSON_PROMOTE_TARGETS = ['rules', 'skills', 'knowledge'] as const;
export type PositionLessonPromoteTarget = (typeof POSITION_LESSON_PROMOTE_TARGETS)[number];

export function isPositionLessonPromoteTarget(raw: unknown): raw is PositionLessonPromoteTarget {
  return typeof raw === 'string' && (POSITION_LESSON_PROMOTE_TARGETS as readonly string[]).includes(raw);
}

export const POSITION_PROMOTE_TARGET_LABEL: Record<PositionLessonPromoteTarget, string> = {
  rules: '规范',
  skills: '技能',
  knowledge: '知识',
};

export type PositionLessonPromoteResult =
  | { ok: true; position: Position; lesson: PositionLesson }
  | { ok: false; code: string; message: string };

/**
 * 把一条**已采纳且可迁移**的经验晋升到岗位四段之一（人工第二次确认）。
 *
 * 四条拒因，全部如实说清、不静默处理：
 *   · 未采纳 / 不可迁移 / 已晋升 ⇒ 不该动；
 *   · 目标段已满（`POSITION_LIST_MAX`）或文本已在段内 ⇒ 不重复追加、不挤掉别人；
 *   · 经验超过单条上限（`POSITION_ITEM_MAX`）⇒ 先缩短再晋升（绝不截半句写进规范）。
 */
export function promotePositionLesson(
  db: PositionDb,
  lessonId: string,
  target: PositionLessonPromoteTarget,
  nowIso = new Date().toISOString(),
): PositionLessonPromoteResult {
  if (!isPositionLessonPromoteTarget(target)) {
    return { ok: false, code: 'BAD_TARGET', message: '只能晋升到规范 / 技能 / 知识' };
  }
  const id = String(lessonId ?? '').trim();
  if (!id) return { ok: false, code: 'NOT_FOUND', message: '经验不存在' };
  const row = db.prepare('SELECT * FROM wa_position_lessons WHERE id = ?').get(id) as Record<string, unknown> | undefined;
  if (!row) return { ok: false, code: 'NOT_FOUND', message: '经验不存在（可能已删除）' };
  const lesson = rowToLesson(row);
  if (lesson.status !== 'accepted') return { ok: false, code: 'NOT_ACCEPTED', message: '只有已采纳的经验才能晋升' };
  if (!lesson.reusable) return { ok: false, code: 'NOT_REUSABLE', message: '这条经验不可迁移（项目摘要或复盘判定不可复用），不能晋升为岗位规范' };
  if (lesson.retiredAt) return { ok: false, code: 'RETIRED', message: '这条经验已退役——先「撤销退役」再晋升' };
  if (lesson.supersededBy) return { ok: false, code: 'SUPERSEDED', message: '这条经验已被新经验替代——先「撤销替代」再晋升' };
  if (lesson.promotedTo) {
    return { ok: false, code: 'ALREADY_PROMOTED', message: `这条经验已晋升到「${POSITION_PROMOTE_TARGET_LABEL[lesson.promotedTo as PositionLessonPromoteTarget] ?? lesson.promotedTo}」` };
  }
  const text = String(lesson.content ?? '').trim();
  if (!text) return { ok: false, code: 'EMPTY_CONTENT', message: '经验内容为空，无法晋升' };
  if (text.length > POSITION_ITEM_MAX) {
    return { ok: false, code: 'LESSON_TOO_LONG', message: `经验 ${text.length} 字，超过单条上限 ${POSITION_ITEM_MAX} 字——先编辑缩短再晋升` };
  }
  const position = getPosition(db, lesson.positionId);
  if (!position) return { ok: false, code: 'POSITION_MISSING', message: '岗位已删除，无法晋升' };
  const section = target === 'rules' ? position.rules : target === 'skills' ? position.skills : position.knowledge;
  if (section.length >= POSITION_LIST_MAX) {
    return { ok: false, code: 'SECTION_FULL', message: `「${POSITION_PROMOTE_TARGET_LABEL[target]}」已满 ${POSITION_LIST_MAX} 条——先删一条再加` };
  }
  if (section.some((s) => s.trim() === text)) {
    return { ok: false, code: 'ALREADY_IN_SECTION', message: `「${POSITION_PROMOTE_TARGET_LABEL[target]}」里已有同一句` };
  }
  const next = [...section, text];
  const col = target === 'rules' ? 'rules_json' : target === 'skills' ? 'skills_json' : 'knowledge_json';
  db.prepare(
    `UPDATE wa_positions SET ${col} = ?, version = version + 1, updated_at = ? WHERE id = ?`,
  ).run(JSON.stringify(next), nowIso, position.id);
  db.prepare(
    `UPDATE wa_position_lessons SET promoted_to = ?, promoted_at = ? WHERE id = ? AND promoted_to IS NULL`,
  ).run(target, nowIso, id);
  const pos = getPosition(db, position.id);
  const updated = db.prepare('SELECT * FROM wa_position_lessons WHERE id = ?').get(id) as Record<string, unknown> | undefined;
  if (!pos || !updated) return { ok: false, code: 'INTERNAL', message: '已晋升但读不回来' };
  return { ok: true, position: pos, lesson: rowToLesson(updated) };
}

/**
 * 撤回晋升：只有目标段**仍含原文**才移除并清 `promoted_to`。
 * 原文已被人工改过 ⇒ 拒绝并说明（宁可让人手工处理，也不按"差不多"删错一句）。
 */
export function unpromotePositionLesson(
  db: PositionDb,
  lessonId: string,
  nowIso = new Date().toISOString(),
): PositionLessonPromoteResult {
  const id = String(lessonId ?? '').trim();
  if (!id) return { ok: false, code: 'NOT_FOUND', message: '经验不存在' };
  const row = db.prepare('SELECT * FROM wa_position_lessons WHERE id = ?').get(id) as Record<string, unknown> | undefined;
  if (!row) return { ok: false, code: 'NOT_FOUND', message: '经验不存在（可能已删除）' };
  const lesson = rowToLesson(row);
  if (!lesson.promotedTo) return { ok: false, code: 'NOT_PROMOTED', message: '这条经验还没有晋升' };
  if (!isPositionLessonPromoteTarget(lesson.promotedTo)) {
    return { ok: false, code: 'BAD_TARGET', message: '晋升去向未知，无法撤回' };
  }
  const position = getPosition(db, lesson.positionId);
  if (!position) return { ok: false, code: 'POSITION_MISSING', message: '岗位已删除，无法撤回' };
  const target = lesson.promotedTo;
  const section = target === 'rules' ? position.rules : target === 'skills' ? position.skills : position.knowledge;
  const text = String(lesson.content ?? '').trim();
  const idx = section.findIndex((s) => s.trim() === text);
  if (idx < 0) {
    return { ok: false, code: 'TEXT_CHANGED', message: `「${POSITION_PROMOTE_TARGET_LABEL[target]}」里的原文已改，无法自动撤回——请手工删除该句` };
  }
  const next = section.filter((_, i) => i !== idx);
  const col = target === 'rules' ? 'rules_json' : target === 'skills' ? 'skills_json' : 'knowledge_json';
  db.prepare(
    `UPDATE wa_positions SET ${col} = ?, version = version + 1, updated_at = ? WHERE id = ?`,
  ).run(JSON.stringify(next), nowIso, position.id);
  db.prepare('UPDATE wa_position_lessons SET promoted_to = NULL, promoted_at = NULL WHERE id = ?').run(id);
  const pos = getPosition(db, position.id);
  const updated = db.prepare('SELECT * FROM wa_position_lessons WHERE id = ?').get(id) as Record<string, unknown> | undefined;
  if (!pos || !updated) return { ok: false, code: 'INTERNAL', message: '已撤回但读不回来' };
  return { ok: true, position: pos, lesson: rowToLesson(updated) };
}

/** 注入用 accepted 经验（最近 3 条；**不筛可迁移**，供人工审阅/兼容旧套）。 */
export function listAcceptedLessons(db: PositionDb, positionId: string, limit = POSITION_BLOCK_ITEMS): PositionLesson[] {
  const rows = db
    .prepare(
      `SELECT * FROM wa_position_lessons
        WHERE position_id = ? AND status = 'accepted'
        ORDER BY COALESCE(decided_at, created_at) DESC
        LIMIT ?`,
    )
    .all(positionId, limit) as Array<Record<string, unknown>>;
  return rows.map(rowToLesson);
}

/**
 * zx_20261113_1 B3「用」：**真正进入注入**的经验选择器。
 *
 * 与 `listAcceptedLessons` 的分界：那个是"人采纳过什么"（含项目摘要/不可迁移/已晋升），
 * 这个只回答"哪些有资格进岗位块"——`accepted ∧ reusable=1 ∧ 未晋升`。
 * 项目摘要（reusable=0）与不可复用复盘**永远不被选中**：岗位不是项目流水账。
 */
/* ── 经验生命周期（zx_20261120_3 M3「积·命」） ─────────────────────────── */

export type LessonLifecycleResult =
  | { ok: true }
  | { ok: false; code: 'NOT_FOUND' | 'BAD_INPUT' | 'BAD_STATE' | 'INTERNAL'; message: string };

/**
 * 时效四态（纯函数，`nowIso` 注入，不读墙钟）：
 *   证据时刻 = max(verified_at, 最近一次 completed 注入时刻)；
 *   ≥180 天 stale、≥90 天 aging；verified_at 空 unverified；其余 fresh。
 */
export function lessonFreshness(
  lesson: Pick<PositionLesson, 'verifiedAt'>,
  lastCompletedUseAt: string | null | undefined,
  nowIso: string,
): LessonFreshness {
  const verified = Date.parse(String(lesson.verifiedAt ?? ''));
  if (!Number.isFinite(verified)) return 'unverified';
  const used = lastCompletedUseAt ? Date.parse(lastCompletedUseAt) : NaN;
  const evidence = Number.isFinite(used) ? Math.max(verified, used) : verified;
  const now = Date.parse(String(nowIso ?? ''));
  if (!Number.isFinite(now)) return 'unverified';
  const days = (now - evidence) / 86_400_000;
  if (days >= LESSON_STALE_DAYS) return 'stale';
  if (days >= LESSON_AGING_DAYS) return 'aging';
  return 'fresh';
}

/** 每条经验最近一次「注入且结局完成」的时刻（真源=注入账 `lesson:<id>`；不另立计数器）。 */
export function lessonCompletedUseMap(db: PositionDb, positionId: string): Map<string, string> {
  const out = new Map<string, string>();
  try {
    const rows = db.prepare(
      `SELECT substr(ci.ref_id, 8) AS lid, MAX(ci.updated_at) AS at
         FROM wa_context_injections ci
         JOIN wa_position_lessons l ON l.id = substr(ci.ref_id, 8)
        WHERE ci.source = 'position' AND ci.ref_id LIKE 'lesson:%' AND ci.outcome = 'completed'
          AND l.position_id = ?
        GROUP BY ci.ref_id`,
    ).all(positionId) as Array<{ lid?: unknown; at?: unknown }>;
    for (const r of rows) {
      const id = String(r.lid ?? '').trim();
      const at = String(r.at ?? '').trim();
      if (id && at) out.set(id, at);
    }
  } catch { /* 注入账缺表/缺列 ⇒ 空（时效退化为只看 verified_at，不抛） */ }
  return out;
}

function lifecycleLesson(db: PositionDb, id: string): PositionLesson | null {
  const row = db.prepare('SELECT * FROM wa_position_lessons WHERE id = ?').get(String(id ?? '').trim()) as Record<string, unknown> | undefined;
  return row ? rowToLesson(row) : null;
}

export function setLessonApplies(db: PositionDb, lessonId: string, appliesTo: string): LessonLifecycleResult {
  const text = String(appliesTo ?? '').trim();
  if (text.length > 200) return { ok: false, code: 'BAD_INPUT', message: `适用条件最多 200 字（当前 ${text.length}）` };
  if (!lifecycleLesson(db, lessonId)) return { ok: false, code: 'NOT_FOUND', message: '经验不存在（可能已删除）' };
  try {
    db.prepare('UPDATE wa_position_lessons SET applies_to = ? WHERE id = ?').run(text, String(lessonId).trim());
    return { ok: true };
  } catch (e) {
    return { ok: false, code: 'INTERNAL', message: (e as Error)?.message || String(e) };
  }
}

export function verifyLesson(db: PositionDb, lessonId: string, nowIso = new Date().toISOString()): LessonLifecycleResult {
  if (!lifecycleLesson(db, lessonId)) return { ok: false, code: 'NOT_FOUND', message: '经验不存在（可能已删除）' };
  try {
    db.prepare('UPDATE wa_position_lessons SET verified_at = ? WHERE id = ?').run(nowIso, String(lessonId).trim());
    return { ok: true };
  } catch (e) {
    return { ok: false, code: 'INTERNAL', message: (e as Error)?.message || String(e) };
  }
}

export function retireLesson(db: PositionDb, lessonId: string, reason: string, nowIso = new Date().toISOString()): LessonLifecycleResult {
  const why = String(reason ?? '').trim();
  if (why.length > 200) return { ok: false, code: 'BAD_INPUT', message: `退役原因最多 200 字（当前 ${why.length}）` };
  if (!lifecycleLesson(db, lessonId)) return { ok: false, code: 'NOT_FOUND', message: '经验不存在（可能已删除）' };
  try {
    db.prepare('UPDATE wa_position_lessons SET retired_at = ?, retire_reason = ? WHERE id = ?')
      .run(nowIso, why, String(lessonId).trim());
    return { ok: true };
  } catch (e) {
    return { ok: false, code: 'INTERNAL', message: (e as Error)?.message || String(e) };
  }
}

export function unretireLesson(db: PositionDb, lessonId: string): LessonLifecycleResult {
  if (!lifecycleLesson(db, lessonId)) return { ok: false, code: 'NOT_FOUND', message: '经验不存在（可能已删除）' };
  try {
    db.prepare("UPDATE wa_position_lessons SET retired_at = NULL, retire_reason = '' WHERE id = ?").run(String(lessonId).trim());
    return { ok: true };
  } catch (e) {
    return { ok: false, code: 'INTERNAL', message: (e as Error)?.message || String(e) };
  }
}

/** `oldId` 被 `byId` 替代：同岗位、by 已采纳且未退役/未替代；被替代者不再注入/晋升。 */
export function supersedeLesson(db: PositionDb, oldId: string, byId: string): LessonLifecycleResult {
  const oldL = lifecycleLesson(db, oldId);
  const byL = lifecycleLesson(db, byId);
  if (!oldL || !byL) return { ok: false, code: 'NOT_FOUND', message: '经验不存在（可能已删除）' };
  if (oldL.id === byL.id) return { ok: false, code: 'BAD_INPUT', message: '不能用自己替代自己' };
  if (oldL.positionId !== byL.positionId) return { ok: false, code: 'BAD_INPUT', message: '只能在同一岗位内替代' };
  if (oldL.status !== 'accepted' || byL.status !== 'accepted') {
    return { ok: false, code: 'BAD_STATE', message: '只有已采纳的经验才能标记替代' };
  }
  if (byL.retiredAt || byL.supersededBy) {
    return { ok: false, code: 'BAD_STATE', message: '替代者已退役/已被替代，不能再承担替代' };
  }
  try {
    db.prepare('UPDATE wa_position_lessons SET superseded_by = ? WHERE id = ?').run(byL.id, oldL.id);
    return { ok: true };
  } catch (e) {
    return { ok: false, code: 'INTERNAL', message: (e as Error)?.message || String(e) };
  }
}

export function unsupersedeLesson(db: PositionDb, lessonId: string): LessonLifecycleResult {
  if (!lifecycleLesson(db, lessonId)) return { ok: false, code: 'NOT_FOUND', message: '经验不存在（可能已删除）' };
  try {
    db.prepare('UPDATE wa_position_lessons SET superseded_by = NULL WHERE id = ?').run(String(lessonId).trim());
    return { ok: true };
  } catch (e) {
    return { ok: false, code: 'INTERNAL', message: (e as Error)?.message || String(e) };
  }
}

export function selectPositionLessonsForInjection(
  db: PositionDb,
  positionId: string,
  limit = POSITION_BLOCK_ITEMS,
  query = '',
  nowIso = new Date().toISOString(),
): PositionLesson[] {
  const pid = String(positionId ?? '').trim();
  if (!pid) return [];
  const text = String(query ?? '').trim();
  // 无任务文本 ⇒ **逐字节沿用**今日的时间序（旧调用方行为不变；旧断言不动）。
  const scan = text ? Math.max(limit, POSITION_LESSON_SCAN_MAX) : limit;
  const rows = db
    .prepare(
      `SELECT * FROM wa_position_lessons
        WHERE position_id = ? AND status = 'accepted' AND reusable = 1
          AND (promoted_to IS NULL OR promoted_to = '')
          AND retired_at IS NULL
          AND (superseded_by IS NULL OR superseded_by = '')
        ORDER BY COALESCE(decided_at, created_at) DESC
        LIMIT ?`,
    )
    .all(pid, scan) as Array<Record<string, unknown>>;
  const usage = lessonCompletedUseMap(db, pid);
  const lessons = rows.map((r) => {
    const l = rowToLesson(r);
    const lastUsedAt = usage.get(l.id);
    return { ...l, ...(lastUsedAt ? { lastUsedAt } : {}), freshness: lessonFreshness(l, lastUsedAt, nowIso) };
  });
  if (!text) return lessons;
  // 有文本 ⇒ 词面相关性为主；`stale/unverified` 减 0.1（不静默丢弃，只是排在后面）。
  const scored = lessons
    .map((l, i) => ({
      l, i,
      s: lessonRelevance(l.content, text) - ((l.freshness === 'stale' || l.freshness === 'unverified') ? 0.1 : 0),
    }))
    .sort((a, b) => b.s - a.s || a.i - b.i)
    .slice(0, limit)
    .map((x) => x.l);
  return scored;
}

/** 相关性词元：拉丁词（≥2 字符）+ 中日韩**二元组**（单字不成词，避免"的/了"这类噪声满命中）。 */
function relevanceTokens(raw: string): Set<string> {
  const s = String(raw ?? '').toLowerCase();
  const out = new Set<string>();
  for (const m of s.matchAll(/[a-z0-9_]{2,}/g)) out.add(m[0]);
  for (const run of s.match(/[㐀-鿿぀-ヿ가-힯]+/g) ?? []) {
    if (run.length === 1) { out.add(run); continue; }
    for (let i = 0; i + 1 < run.length; i++) out.add(run.slice(i, i + 2));
  }
  return out;
}

/**
 * zx_20261115_1 M2「用」：**经验与任务文本的相关性**（纯函数，零 IO、零时钟）。
 *
 * 口径：`query` 的词元中有多少出现在 `content` 里（覆盖率 0..1）。任务文本为空 ⇒ 恒 0，
 * 调用方据此回退时间序——**不把"没算出来"当成"不相关"**。
 */
export function lessonRelevance(content: string, query: string): number {
  const q = relevanceTokens(query);
  if (q.size === 0) return 0;
  const c = relevanceTokens(content);
  let hit = 0;
  for (const t of q) if (c.has(t)) hit++;
  return hit / q.size;
}

/* ── 有界注入与建议打分（纯函数） ────────────────────────────────────────── */

interface BlockSource {
  name: string;
  description: string;
  rules: string[];
  skills: string[];
  knowledge: string[];
}

function buildBoundedBlock(head: string, sections: Array<[string, string]>, maxChars: number): string {
  const lines: string[] = [];
  let used = 0;
  const push = (line: string): boolean => {
    const add = lines.length === 0 ? line.length : line.length + 1;
    if (used + add > maxChars) return false;
    lines.push(line);
    used += add;
    return true;
  };
  if (!push(head)) return '';
  for (const [label, body] of sections) {
    if (!body.trim()) continue;
    // 超预算即整段停：低优先级不得越过更高优先级挤进预算。
    if (!push(`${label}：${body}`)) break;
  }
  return lines.join('\n');
}

/** 注入条目类型（与注入账 `source='position'` 的 `ref_id` 前缀同词）。 */
export const POSITION_BLOCK_ITEM_KINDS = ['description', 'rule', 'skill', 'knowledge', 'lesson'] as const;
export type PositionBlockItemKind = (typeof POSITION_BLOCK_ITEM_KINDS)[number];

export interface PositionBlockItem {
  kind: PositionBlockItemKind;
  /** 稳定身份：说明→`description`；规范/技能/知识→`<kind>:<内容哈希>`；经验→`lesson:<id>`。 */
  refId: string;
  /** 该条目**正文**字数（不含标签与分隔符；块总长另由 `text.length` 回答）。 */
  chars: number;
  /** 前 80 字，供任务详情直接上屏（不二次解析块文本）。 */
  preview: string;
}

export interface PositionBlockDetail {
  text: string;
  items: PositionBlockItem[];
}

/** 纯 JS FNV-1a（positions.ts 被 renderer 以值方式引用，不能引 node:crypto）。 */
function stableHash(text: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(16).padStart(8, '0');
}

type BlockLesson = Pick<PositionLesson, 'content' | 'status'> & { id?: string; freshness?: LessonFreshness; appliesTo?: string };

/**
 * 岗位注入块的**条目级**版本（≤1200 字）。优先级：说明 > 规范 > 技能 > 知识 > 经验（各最多 3 条）。
 * 返回的 `items` 只含**真进了文本**的条目（预算整段截断时，后面的不记——注入账不写"没进文"的账）。
 * `positionBlock` 保留为纯文本兼容壳；执行期的新调用点用本函数。
 */
export function positionBlockDetail(
  position: BlockSource,
  lessons: ReadonlyArray<BlockLesson> = [],
  maxChars = POSITION_BLOCK_MAX,
  availableSkills: readonly string[] = [],
): PositionBlockDetail {
  const name = String(position.name ?? '').trim();
  if (!name) return { text: '', items: [] };
  const accepted = lessons
    .filter((l) => l.status === 'accepted' && String(l.content ?? '').trim())
    .slice(0, POSITION_BLOCK_ITEMS);

  const sections: Array<{
    label: string;
    kind: PositionBlockItemKind;
    joiner: string;
    items: Array<{ text: string; refId: string }>;
  }> = [
    {
      label: '说明', kind: 'description', joiner: '',
      items: String(position.description ?? '').trim()
        ? [{ text: String(position.description).trim(), refId: 'description' }]
        : [],
    },
    {
      label: '规范', kind: 'rule', joiner: '；',
      items: position.rules.slice(0, POSITION_BLOCK_ITEMS).filter((t) => t.trim())
        .map((t) => ({ text: t.trim(), refId: `rule:${stableHash(t.trim())}` })),
    },
    {
      label: '技能', kind: 'skill', joiner: '、',
      items: position.skills.slice(0, POSITION_BLOCK_ITEMS).filter((t) => t.trim())
        .map((t) => ({ text: t.trim(), refId: `skill:${stableHash(t.trim())}` })),
    },
    {
      label: '知识', kind: 'knowledge', joiner: '；',
      items: position.knowledge.slice(0, POSITION_BLOCK_ITEMS).filter((t) => t.trim())
        .map((t) => ({ text: t.trim(), refId: `knowledge:${stableHash(t.trim())}` })),
    },
    {
      label: '经验', kind: 'lesson', joiner: '；',
      items: accepted.map((l) => {
        // zx_20261120_3 M3：旧了/未在本机验证的，注入时**明说**（不静默丢，也不冒充新鲜）。
        const prefix = l.freshness === 'stale' ? '[待复验] ' : l.freshness === 'unverified' ? '[未验证] ' : '';
        // zx_20261204_2 S5-C：适用条件**显形**（不硬过滤——真库 0 条标本，硬过滤会变成无据猜测）。
        const applies = String(l.appliesTo ?? '').trim();
        const text = `${prefix}${String(l.content).trim()}${applies ? `（适用：${applies}）` : ''}`;
        return { text, refId: `lesson:${l.id ?? stableHash(text)}` };
      }),
    },
  ];

  const head = `【岗位】${name}`;
  const lines: string[] = [head];
  let used = head.length;
  const items: PositionBlockItem[] = [];
  for (const section of sections) {
    if (section.items.length === 0) continue;
    const line = `${section.label}：${section.items.map((i) => i.text).join(section.joiner)}`;
    if (used + 1 + line.length > maxChars) break;
    lines.push(line);
    used += 1 + line.length;
    for (const item of section.items) {
      items.push({
        kind: section.kind,
        refId: item.refId,
        chars: item.text.length,
        preview: item.text.slice(0, 80),
      });
    }
  }
  // zx_20261120_3 M4：可调用技能只列**名字**（步骤在 skill 工具里按需取，不预占上下文）。
  if (availableSkills.length > 0) {
    const line = `可调用技能（用 skill 工具）：${availableSkills.slice(0, 10).join('、')}`;
    if (used + 1 + line.length <= maxChars) lines.push(line);
  }
  return { text: lines.join('\n'), items };
}

/**
 * 岗位注入块（≤1200 字，纯文本）。优先级：说明 > 规范 > 技能 > 知识 > 经验（各最多 3 条）。
 * `lessons` 由调用方按「最近在前」传入，本函数不读库。**兼容壳**：执行期用 `positionBlockDetail`。
 */
export function positionBlock(
  position: BlockSource,
  lessons: ReadonlyArray<BlockLesson> = [],
  maxChars = POSITION_BLOCK_MAX,
): string {
  return positionBlockDetail(position, lessons, maxChars).text;
}

/**
 * 跨机派发摘要（≤600 字）：只有说明 + 至多 3 条规范。
 * **绝不包含** `knowledge` 与岗位经验——知识与经验不出本机。
 */
export function positionDispatchSummary(position: BlockSource, maxChars = POSITION_DISPATCH_SUMMARY_MAX): string {
  const name = String(position.name ?? '').trim();
  if (!name) return '';
  return buildBoundedBlock(
    `【岗位】${name}`,
    [
      ['说明', position.description],
      ['规范', position.rules.slice(0, POSITION_BLOCK_ITEMS).join('；')],
    ],
    maxChars,
  );
}

/**
 * 洗跨机岗位上下文：`{id,name,version,summary}` 四字段齐全才认；`summary` 再截到上限。
 * 坏形 ⇒ `null`（调用方不落键——"读不懂的对端岗位"不注入）。
 */
export function sanitizeDispatchPosition(raw: unknown): DispatchPosition | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const o = raw as Record<string, unknown>;
  if (typeof o.id !== 'string' || o.id.trim() === '') return null;
  if (typeof o.name !== 'string' || o.name.trim() === '') return null;
  if (typeof o.version !== 'number' || !Number.isFinite(o.version)) return null;
  if (typeof o.summary !== 'string') return null;
  // zx_20261115_1 M5：工具白名单过界（形状非法/超限 ⇒ 整键丢弃并**照常收窄**：
  //   远端宁可只给默认面，也不接受一份读不懂的白名单——"读不懂"不等于"不限制"）。
  const toolsRaw = Array.isArray(o.tools) ? o.tools : [];
  const tools = toolsRaw
    .filter((t): t is string => typeof t === 'string' && t.trim() !== '')
    .map((t) => t.trim())
    .filter((t, i, arr) => arr.indexOf(t) === i)
    .slice(0, POSITION_LIST_MAX);
  return {
    id: o.id,
    name: o.name,
    version: o.version,
    summary: o.summary.slice(0, POSITION_DISPATCH_SUMMARY_MAX),
    ...(tools.length > 0 ? { tools } : {}),
  };
}

function scoreKeywords(p: Pick<BlockSource, 'name' | 'skills' | 'knowledge'>): Array<{ word: string; weight: number }> {
  const out: Array<{ word: string; weight: number }> = [];
  if (p.name.trim()) out.push({ word: p.name.trim(), weight: 4 });
  for (const s of p.skills) if (s.trim()) out.push({ word: s.trim(), weight: 2 });
  for (const k of p.knowledge) if (k.trim()) out.push({ word: k.trim(), weight: 1 });
  return out;
}

/**
 * 确定性关键词打分（零 LLM），**只用于建议**，不自动落库。
 * 命中词去重后加权求和；0 分不入结果。排序：分数降序，再按名称。
 */
export function scorePositionsForTask(
  positions: ReadonlyArray<Pick<Position, 'id' | 'name' | 'category' | 'skills' | 'rules' | 'knowledge'>>,
  text: string,
): PositionScore[] {
  const hay = String(text ?? '').toLowerCase();
  if (!hay.trim()) return [];
  const out: PositionScore[] = [];
  for (const p of positions) {
    const hits: string[] = [];
    let score = 0;
    const seen = new Set<string>();
    for (const { word, weight } of scoreKeywords(p)) {
      const w = word.toLowerCase();
      if (w.length < 2 || seen.has(w)) continue;
      if (hay.includes(w)) {
        seen.add(w);
        hits.push(word);
        score += weight;
      }
    }
    const cat = String(p.category ?? '').trim();
    if (cat && cat.length >= 2 && hay.includes(cat.toLowerCase()) && !seen.has(cat.toLowerCase())) {
      hits.push(cat);
      score += 1;
    }
    if (score > 0) out.push({ positionId: p.id, name: p.name, score, hits });
  }
  return out.sort((a, b) => b.score - a.score || a.name.localeCompare(b.name));
}

/* ── 任务指派与收口沉淀 ─────────────────────────────────────────────────── */

/**
 * 建单/派活时的**可指派**判据：岗位存在且启用 ∧ 项目已绑定且启用。
 * 返回 `null` = 不可指派；调用点据此**拒绝建单**，不静默降级成"未指派"（那会让用户以为派上了）。
 */
export function resolveTaskPosition(db: PositionReadDb, projectId: string, positionId: string): Position | null {
  const proj = String(projectId ?? '').trim();
  const pid = String(positionId ?? '').trim();
  if (!proj || !pid) return null;
  const position = getPosition(db, pid);
  if (!position || !position.enabled) return null;
  const row = db
    .prepare('SELECT enabled FROM wa_project_positions WHERE project_id = ? AND position_id = ?')
    .get(proj, pid) as { enabled?: number } | undefined;
  return row && Number(row.enabled) === 1 ? position : null;
}

/**
 * zx_20261203_3「队」：团队工作流每一步的岗位角色解析（**唯一实现**）。
 *
 * 模板里 `position` 存的是**岗位名**（跨机可搬运）；落子任务时按名解析，且要求该岗位
 * 在目标项目里已启用（`resolveTaskPosition` 同尺）。解析不到/未启用 ⇒ 回落调用方给的
 * `fallbackPositionId`（父/默认），并回 `missingRole` 让调用方如实落账——**不静默改绑**。
 */
export function resolveStepPosition(
  db: PositionReadDb,
  opts: { projectId: string; roleName?: string; fallbackPositionId: string },
): { positionId: string; stepRole?: string; missingRole?: string } {
  const role = String(opts.roleName ?? '').trim();
  const fallback = String(opts.fallbackPositionId ?? '').trim();
  if (!role) return { positionId: fallback };
  const byName = getPositionByName(db, role);
  if (!byName) return { positionId: fallback, missingRole: role };
  const usable = resolveTaskPosition(db, opts.projectId, byName.id);
  if (!usable) return { positionId: fallback, missingRole: role };
  return { positionId: usable.id, stepRole: role };
}

export type TaskPositionChange =
  | { ok: true; changed: boolean; from: string; to: string; projectId: string }
  | { ok: false; code: 'NOT_FOUND' | 'TASK_TERMINAL' | 'POSITION_NOT_IN_PROJECT'; message: string };

/**
 * zx_20261115_4 M1「岗」：**补派 / 改派 / 解绑岗位**的唯一判据与写口。
 *
 * 病根：岗位此前只能在建单时选一次，选了空就永远补不上（真库 362 单只有 1 单带岗位）。
 *
 * 三条约束：
 *   ① **终态任务拒改**（`completed` / `archived`）——回写历史岗位会让已沉淀经验的来路失真，
 *      那是账本问题，不是界面问题；
 *   ② 非空值须过 `resolveTaskPosition`（与 `tasks:create` **同一把尺**，不另写一份）；
 *   ③ 值未变 ⇒ 不写（`changed:false`）——"点保存"不该刷出一串空改动。
 *
 * 写口只改 `position_id`（`updated_at` 由调用方按自己的收口形状补），审计由调用方落。
 */
export function applyTaskPositionChange(db: PositionDb, taskId: string, positionId: string): TaskPositionChange {
  const id = String(taskId ?? '').trim();
  if (!id) return { ok: false, code: 'NOT_FOUND', message: '任务不存在' };
  const row = db
    .prepare('SELECT project_id, status, position_id FROM wa_tasks WHERE id = ?')
    .get(id) as { project_id?: string | null; status?: string | null; position_id?: string | null } | undefined;
  if (!row) return { ok: false, code: 'NOT_FOUND', message: '任务不存在' };
  const status = String(row.status ?? '');
  if (status === 'completed' || status === 'archived') {
    return {
      ok: false,
      code: 'TASK_TERMINAL',
      message: '任务已结束（完成/归档）——不能改派岗位：那会改写已沉淀经验的来路',
    };
  }
  const projectId = String(row.project_id ?? '');
  const current = String(row.position_id ?? '').trim();
  const wanted = String(positionId ?? '').trim();
  if (wanted && !resolveTaskPosition(db, projectId, wanted)) {
    return { ok: false, code: 'POSITION_NOT_IN_PROJECT', message: '该岗位未在本项目启用（或已停用/删除），不能指派' };
  }
  if (wanted === current) return { ok: true, changed: false, from: current, to: wanted, projectId };
  try {
    // zx_20261120_3 M2：改派即**显式**——来源改 explicit，并清掉继承来的父 id（读改写，保留兄弟键）。
    //   坏 JSON 不覆盖（宁可来源不更新，也不抹掉附件/目标/方案）。
    db.prepare(
      `UPDATE wa_tasks SET position_id = ?,
         context_json = CASE WHEN json_valid(COALESCE(context_json,'{}'))
           THEN json_remove(json_set(COALESCE(context_json,'{}'), '$.position_source', ?), '$.position_inherited_from')
           ELSE context_json END
       WHERE id = ?`,
    ).run(wanted, wanted ? 'explicit' : 'none', id);
  } catch (e) {
    return { ok: false, code: 'NOT_FOUND', message: `岗位写入失败：${(e as Error)?.message || String(e)}` };
  }
  return { ok: true, changed: true, from: current, to: wanted, projectId };
}

/** 任务收口时读任务行：只取沉淀判据需要的列（本模块不拥有 `wa_tasks` 的其他语义）。 */
interface CloseTaskRow {
  id: string;
  project_id?: string | null;
  status?: string | null;
  position_id?: string | null;
  context_json?: string | null;
}

/** 复盘里可迁移教训的形状（只取 lesson/action/reusable，不搬整段复盘）。 */
export interface RetrospectiveLesson {
  content: string;
  reusable: boolean;
}

/**
 * 读该任务**最近一条活着的复盘记忆**，取出结构化 `lesson`（有 `action` 则附上）。
 * 坏 JSON / 无 lesson / 读不到 ⇒ `null`（调用方回退摘要，不编）。
 *
 * zx_20261113_1 B2：这是岗位与项目的分水岭——项目沉淀"这次发生了什么"，
 * 岗位只取复盘里"下次怎么做"的可迁移部分。
 */
/**
 * zx_20261127_4 B5-b「位」：`lesson` 与 `action` 之间那个连接词——**唯一一处派生**。
 *
 * 病根（用户在「待审岗位经验」里每次都看到）：`lesson` 本身常以「。」收尾，旧实现又硬编码
 * `'；下次怎么做：'`，于是呈现为「…教训**。；**下次怎么做：…」。分号既无文法作用，又把句号顶开。
 *
 * 口径：`lesson` 已有句末标点（。！？；.!?;）⇒ 直接接「下次怎么做：」；否则补一个「。」
 * ——**永不补「；」**。长度判据与拼接共用本函数的返回值，禁两处各写一份。
 */
export function lessonJoinerFor(lesson: string): string {
  // zx_20261127_10 ST-2：字符类里不再把「；」当"已有句末标点"——「；」由 `appendActionHint` 换成「。」。
  return /[。！？.!?]$/.test(String(lesson ?? '').trim()) ? '下次怎么做：' : '。下次怎么做：';
}

export function readRetrospectiveLesson(db: PositionDb, taskId: string): RetrospectiveLesson | null {
  const id = String(taskId ?? '').trim();
  if (!id) return null;
  try {
    const row = db
      .prepare(
        `SELECT context_json FROM wa_memories
          WHERE task_id = ? AND memory_type = 'retrospective' AND ${MEM_LIVE_SQL}
          ORDER BY COALESCE(updated_at, created_at) DESC, rowid DESC
          LIMIT 1`,
      )
      .get(id) as { context_json?: string } | undefined;
    if (!row) return null;
    const ctx = JSON.parse(String(row.context_json ?? '{}')) as {
      retrospective?: { lesson?: unknown; action?: unknown; reusable?: unknown };
    };
    const retro = ctx.retrospective;
    if (!retro || typeof retro.lesson !== 'string') return null;
    const lesson = retro.lesson.trim();
    if (!lesson) return null;
    const action = typeof retro.action === 'string' ? retro.action.trim() : '';
    // zx_20261127_10 ST-2：三档句读收进 `appendActionHint`（lesson 以「；」收尾时把分号换成「。」）。
    //   长度判据直接量最终串——不再单独算 joiner 长度（那是第二把尺）。
    const joined = appendActionHint(lesson, action);
    const canAppend = action !== '' && joined.length <= POSITION_LESSON_MAX;
    return {
      content: (canAppend ? joined : lesson).slice(0, POSITION_LESSON_MAX),
      // `reusable` 以复盘判定为准；旧复盘缺该键时，有可行动建议即视为可迁移（与 memory-manager 的 A4 同尺）。
      reusable: retro.reusable === true || (retro.reusable === undefined && action !== ''),
    };
  } catch {
    return null;
  }
}

/**
 * 收口从**已完成任务**沉淀一条 `pending` 候选经验（不直接注入；同任务重跑不重复）。
 *
 * 四条准入（缺一不写，如实留空）：
 *   ① 任务指派了岗位，且岗位仍在（删岗后不再沉淀）；
 *   ② `status='completed'`（未完成/归档没有"做完的经验"）；
 *   ③ **非外派**——`assigned_node_id` 非空说明这活是他机干的，经验归他机岗位，不在本机账上；
 *   ④ `acceptance_check` 的结局是 `acceptance_passed`（只是"跑完了"不算数），且有人话摘要。
 *
 * zx_20261113_1 B2：来源**两级**——先取复盘结构化 `lesson/action`（可迁移，`source='retrospective'`），
 *   无复盘才回退收口摘要（`source='summary'`、`reusable=0`，留档但不注入/不晋升）。
 */
export type PositionLessonCandidateBuild =
  | {
      ok: true;
      positionId: string;
      projectId: string;
      content: string;
      source: 'retrospective' | 'summary';
      reusable: boolean;
    }
  | { ok: false; reason: string };

/**
 * 候选的**纯派生**（不写库）：四条准入 + 两级来源，全部在这一处。
 * 脚本 dry-run、rr 诊断与真写入共用同一把尺——不另写一套"预览时宽松"的判据。
 */
export function buildPositionLessonCandidate(db: PositionDb, taskId: string): PositionLessonCandidateBuild {
  const id = String(taskId ?? '').trim();
  if (!id) return { ok: false, reason: 'empty_task_id' };
  const row = db
    .prepare('SELECT id, project_id, status, position_id, context_json FROM wa_tasks WHERE id = ?')
    .get(id) as CloseTaskRow | undefined;
  if (!row) return { ok: false, reason: 'task_not_found' };
  const positionId = String(row.position_id ?? '').trim();
  if (!positionId) return { ok: false, reason: 'not_assigned' };
  if (String(row.status ?? '') !== 'completed') return { ok: false, reason: 'not_completed' };
  if (!getPosition(db, positionId)) return { ok: false, reason: 'position_missing' };
  let ctx: Record<string, unknown>;
  try {
    ctx = JSON.parse(String(row.context_json ?? '{}')) as Record<string, unknown>;
  } catch {
    return { ok: false, reason: 'bad_context_json' };
  }
  if (String(ctx[REMOTE_ASSIGN_NODE_KEY] ?? '').trim()) return { ok: false, reason: 'remote_assigned' };
  // zx_20261112_1 B5：这是**对端岗位**交来的活——工作产物归对端的岗位，不在本机岗位账上沉淀经验。
  if (ctx[DISPATCH_POSITION_KEY] !== undefined) return { ok: false, reason: 'remote_position' };
  if (goalEvidenceOf(ctx.acceptance_check as AcceptanceCheckLike | undefined) !== 'acceptance_passed') {
    return { ok: false, reason: 'acceptance_not_passed' };
  }

  const projectId = String(row.project_id ?? '');
  const retro = readRetrospectiveLesson(db, id);
  if (retro) {
    return { ok: true, positionId, projectId, content: retro.content, source: 'retrospective', reusable: retro.reusable };
  }
  const summary = String(ctx.completion_summary ?? '').trim();
  if (!summary) return { ok: false, reason: 'no_summary' };
  return {
    ok: true, positionId, projectId,
    content: summary.slice(0, POSITION_LESSON_MAX),
    source: 'summary',
    reusable: false,
  };
}

/** 收口写候选：派生后 `INSERT OR IGNORE`（同一任务只一条，人工结论不被覆盖）。 */
export function generatePositionLessonCandidate(db: PositionDb, taskId: string): boolean {
  return generatePositionLessonCandidateDetailed(db, taskId).written;
}

/**
 * zx_20261115_4 M3「账」：同上，但把**为什么没写**带回来。
 *
 * 病根：四条准入任一不开就静默 `false`——用户只看到岗位页"暂无经验候选"，
 *   永远不知道是**没派岗**、**没验收**还是**验收没过**。说不出的失败等于没发生。
 *
 * `written=false` 时 `reason` 是既有拒因词（`not_assigned` / `not_completed` / …），
 * 由调用方决定要不要告诉人（**带岗位的任务才说**，否则每单都刷一行噪音）。
 */
export function generatePositionLessonCandidateDetailed(
  db: PositionDb,
  taskId: string,
): { written: boolean; reason?: string } {
  const built = buildPositionLessonCandidate(db, taskId);
  if (!built.ok) return { written: false, reason: built.reason };
  const inserted = insertPositionLessonCandidate(db, {
    positionId: built.positionId,
    taskId: String(taskId).trim(),
    projectId: built.projectId,
    content: built.content,
    source: built.source,
    reusable: built.reusable,
  });
  // `false` = 已有候选（`INSERT OR IGNORE` 命中 UNIQUE）或写入失败——两种都不算"新沉淀"，
  //   但也不是"没资格沉淀"。用 `already` 区分，免得回执把"早就有了"说成"这单没沉淀"。
  return inserted ? { written: true } : { written: false, reason: 'already' };
}

/**
 * 拒因 → 人话（含下一步）。未知词给保底句——**不硬编一个像理由的理由**。
 * 文案在 core 一处，GUI/对话/脚本共用同一份，不各自手抄。
 */
export function explainNoLesson(reason: string): string {
  switch (String(reason ?? '')) {
    case 'not_assigned':
      return '这单没有指派岗位（在任务详情「岗位」里补派后可重跑收口）';
    case 'not_completed':
      return '任务还没完成（未完成没有"做完的经验"）';
    case 'position_missing':
      return '原指派的岗位已被删除（经验仍留在岗位库，但不再新增）';
    case 'remote_assigned':
      return '这单由他机执行——经验归他机的岗位，不在本机沉淀';
    case 'remote_position':
      return '这单是对端岗位交来的——经验归对端岗位，不在本机沉淀';
    case 'acceptance_not_passed':
      return '验收没有通过（"跑完了"不等于"做对了"，先补齐验收结论再收口）';
    case 'no_summary':
      return '没有可用的完成摘要（收口时留下摘要才能沉淀）';
    case 'bad_context_json':
      return '任务上下文损坏（读不出验收与摘要）';
    case 'already':
      return '这单早已沉淀过一条候选（同任务只留一条，人工结论不被覆盖）';
    default:
      return '未满足岗位经验沉淀的条件';
  }
}

/**
 * 复盘落库之后**精炼**同任务的 pending 候选（内容换成可迁移教训）。
 *
 * 为什么不在收口时一步到位：复盘是 `background-review` 的异步 LLM 作业，收口那一刻它还没跑；
 * 收口先落一条摘要候选保证"有账"，复盘完成后再升级内容。**只动 pending**——
 * 已采纳/已拒绝是人工结论，后台不得改写（夏克特·错误归因：机器不能替人改记忆）。
 * 返回是否真改了一行（无候选时退回生成，仍受四条准入约束）。
 */
export function refinePositionLessonFromRetrospective(db: PositionDb, taskId: string): boolean {
  const id = String(taskId ?? '').trim();
  if (!id) return false;
  const retro = readRetrospectiveLesson(db, id);
  if (!retro) return false;
  const row = db
    .prepare("SELECT id FROM wa_position_lessons WHERE task_id = ? AND status = 'pending' LIMIT 1")
    .get(id) as { id?: string } | undefined;
  if (!row?.id) return generatePositionLessonCandidate(db, id);
  const r = db
    .prepare(
      `UPDATE wa_position_lessons
          SET content = ?, source = 'retrospective', reusable = ?
        WHERE id = ? AND status = 'pending'`,
    )
    .run(retro.content, retro.reusable ? 1 : 0, row.id);
  return r.changes > 0;
}
