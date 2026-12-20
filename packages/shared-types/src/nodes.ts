/**
 * zx_20261004 M1/M5：工蚁**节点**（一台工蚁桌面）的共享词汇表——**唯一真源**。
 *
 * 为什么要放在 `shared-types`：本文件的三样东西被**两侧**同时读——
 *   ANS（`ans-server`，注册/心跳/列表）与桌面（`worker-ant-desktop`，身份/角色/在线判定）。
 *   若各写一份字符串，则"角色"这个概念的取值会随两处漂移（承 K-11、auto-memory
 *   `feedback_enum_value_sweep_readers` 的"第二落点"教训）。
 */
import { parseDbTime } from './db-time.js';

/**
 * 节点角色（K-11：预设三档，**不加自定义角色**）。
 *  - `primary`  主节点：默认承接派单的首选；
 *  - `worker`   工作节点：可被派单（缺省角色）；
 *  - `observer` 观察者：只上报状态、不承接派单。
 */
export const NODE_ROLES = ['primary', 'worker', 'observer'] as const;
export type NodeRole = (typeof NODE_ROLES)[number];

/** 缺省角色——注册未指定时用（与 ANS 侧列默认值 `'worker'` 同一取值）。 */
export const DEFAULT_NODE_ROLE: NodeRole = 'worker';

/** 运行期收窄：任何来自网络/DB 的 `role` 都必须先过这里，再落库/上屏。 */
export function isNodeRole(value: unknown): value is NodeRole {
  return typeof value === 'string' && (NODE_ROLES as readonly string[]).includes(value);
}

/**
 * 角色取值的**具名常量**（`NODE_ROLE.observer` 之类）——给"只返回某一档"的判定模块引用，
 * 免得在别处再写一遍三档引号字面量（M5-A 的"词表第二落点"同一把尺；加第四档只改 `NODE_ROLES`）。
 */
export const NODE_ROLE = Object.fromEntries(NODE_ROLES.map((r) => [r, r])) as Record<NodeRole, NodeRole>;

/**
 * 角色的人话名——与 `NODE_ROLES` **同处**（M5）。
 *
 * 为何不放渲染层：角色的**取值域**在 `NODE_ROLES`，这里再列一遍三个键即"词表的第二落点"——
 * 若将来加第四档（K-11 明令本轮不加），只改渲染层那张表就会漏掉新档（承 auto-memory
 * `feedback_enum_value_sweep_readers`）。故与枚举并列，读的人一眼看见"加一档要动两行"。
 * 类型键取 `NodeRole` ⇒ 漏一档是**编译期**错误，不是运行期回显英文 key。
 */
export const NODE_ROLE_LABEL: Record<NodeRole, string> = {
  primary: '主节点',
  worker: '工作节点',
  observer: '观察者',
};

/**
 * 角色的一句话说明（zx_20261219_1 S3）——与 `NODE_ROLE_LABEL` **同处**，协同面板节点设置与只读说明共用。
 * 类型键取 `NodeRole` ⇒ 漏一档是编译期错误；不改取值域（K-11 仍三档）。
 */
export const NODE_ROLE_DESC: Record<NodeRole, string> = {
  primary: '主节点：既能派发任务，也能接收派单',
  worker: '工作节点：只接收派单，不向外派发（缺省）',
  observer: '观察者：可派发任务，但不接收派单（只上报状态）',
};

/**
 * **可派单**判据（M5）——"谁承得住派单"的**唯一处**（M12 的选目标、面板的角标都读它）。
 *
 * 三条都要满足：
 *  - `participate` —— 用户在面板上关掉"参与"即郑重地退出派单（观察者之外，工作节点也能退）；
 *  - `role !== 'observer'` —— 观察者**只上报不承接**（K-11），即便误把 participate 置真也不派；
 *  - `weight > 0`（zx_20261107_1 B10a）——**权重 0＝不参与协同**；与 ANS `DISPATCHABLE_WHERE`
 *    的 `weight > 0` 同义，面板角标、编排器预查、ANS 选目标三处不会各说各的。
 *    `weight` 缺省（非台账行）按"未声明"放行，保持旧调用形状可用。
 *
 * 取 `Pick<AnsNode,…>` + `Partial<weight>`（而非整个 `AnsNode`）⇒ 台账行/入参皆可喂，
 *   判据不绑在某个具体的取数形状上。
 */
export function isDispatchable(
  node: Pick<AnsNode, 'role' | 'participate'> & Partial<Pick<AnsNode, 'weight'>>,
): boolean {
  if (typeof node.weight === 'number' && node.weight <= 0) return false;
  return node.participate && node.role !== 'observer';
}

/**
 * **可派单方**判据（zx_20261011_1 M3，C2/M9 角色语义）——"谁分得出去活"的**唯一处**。
 *
 * 与 `isDispatchable`（谁**接得住**）**并列**：一个管"分"、一个管"接"，取名与语义都成对：
 *   - `primary`  主节点：既能分也能接；
 *   - `observer` 观察者：**只分不接**（不承接，但可作为派发方——它是有身份的节点）；
 *   - `worker`   工作节点：**只接不分**（缺省角色）。
 *
 * 取 `Pick<AnsNode,'role'>`（台账行/入参皆可喂，判据不绑具体取数形状——同 `isDispatchable` 的理由）。
 * **非节点终端（无角色）不受此判据管**：AI 终端没有 role，另面（承 §1.3）。
 */
export function canDispatch(node: Pick<AnsNode, 'role'>): boolean {
  return node.role === 'primary' || node.role === 'observer';
}

/** zx_20261220_3 S3：角色对派单匹配的**层内偏好倍率**（不改变有闲>未知>满负荷的三层分组）。 */
export const NODE_ROLE_PREFERENCE: Readonly<Record<NodeRole, number>> = {
  primary: 1.1,
  worker: 1,
  observer: 1,
};
export function rolePreferenceOf(role: unknown): number {
  return isNodeRole(role) ? NODE_ROLE_PREFERENCE[role] : 1;
}

/** zx_20261220_3 S3：节点权重收窄（0..10 的有限数；其余一律 null——不静默夹取脏值）。 */
export function clampNodeWeight(raw: unknown): number | null {
  if (raw === null || raw === undefined || raw === '') return null;
  const n = Number(raw);
  return Number.isFinite(n) && n >= 0 && n <= 10 ? n : null;
}

/**
 * zx_20261101_2 M3 / zx_20261220_3 S3：**项目权重缩放**唯一实现（桌面与 ANS 同引）。
 * 非法/缺省倍率 ⇒ 原权重；乘积夹 0.1..10，避免极端值把排序压成常量。
 */
export function scaleRankWeight(weight: number, scale: number | undefined | null): number {
  const w = typeof weight === 'number' && Number.isFinite(weight) ? weight : 1;
  if (typeof scale !== 'number' || !Number.isFinite(scale) || scale <= 0) return w;
  const s = Math.min(10, Math.max(0.1, scale));
  return Math.min(10, Math.max(0.1, w * s));
}

/** zx_20261220_3 S3/S4：值守方式共享词表（与 `node.relay_confirm_mode` 既有三值同源）。 */
export const NODE_RELAY_CONFIRM_MODES = ['off', 'accept', 'full'] as const;
export type NodeRelayConfirmMode = (typeof NODE_RELAY_CONFIRM_MODES)[number];
export function isNodeRelayConfirmMode(v: unknown): v is NodeRelayConfirmMode {
  return typeof v === 'string' && (NODE_RELAY_CONFIRM_MODES as readonly string[]).includes(v);
}
export const NODE_RELAY_CONFIRM_LABEL: Record<NodeRelayConfirmMode, string> = {
  off: '无人值守',
  accept: '有人值守 · 接单前确认',
  full: '有人值守 · 全程确认',
};

/**
 * M3：**在线/离线同一把尺**——判活阈值的**唯一处**。
 *
 * ANS 的 `GET /nodes` 派生 `online` 与桌面协同面板派生 `online` **同读此常量**
 * （ANS 只回 `last_seen_at`，判活由消费方按同一阈值算），避免"两处各写一个数"。
 * 取 90s ＝ 3× 缺省心跳间隔（30s）——容忍连丢两次心跳仍判在线。
 */
export const NODE_OFFLINE_SEC = 90;

/**
 * **在线判据**——`last_seen_at`（库内 UTC）距今 ≤ `NODE_OFFLINE_SEC`。**唯一处**。
 *
 * zx_20261011_4 M3：由 renderer 的 `node-view.ts` 上移至此。为何上移——本判据现在**两侧都要**：
 *   renderer 的派活下拉（D2）与 main 侧编排的 N3 预查（`core/orchestrator.ts`）必须**同一把尺**，
 *   否则"面板上看得见的可派对端"与"编排器愿意派的"会分家（承 `isDispatchable` 同处的理由）。
 *   上移后 renderer 从 `node-view.ts` 转出（re-export），两处仍是**一枚实现**。
 *
 * 无记录 ⇒ 离线（`null`／空串／非法 ⇒ `false`——"不知道就不说成在线"）。时刻解析走共享真源
 *   `parseDbTime`（库内时间不带 `Z`，直喂 `new Date` 会差 8 小时，见 `db-time.ts`）。
 */
export function isNodeOnline(lastSeenAt: string | null | undefined, nowMs: number): boolean {
  const d = parseDbTime(lastSeenAt);
  if (!d) return false;
  return nowMs - d.getTime() <= NODE_OFFLINE_SEC * 1000;
}

/** 缺省心跳间隔（秒）；桌面设置项 `node.heartbeat_sec` 未配时用它。 */
export const NODE_HEARTBEAT_SEC_DEFAULT = 30;

/** 节点注册请求（`POST /api/v1/nodes/register`，**令牌闸**，非 HMAC）。 */
export interface NodeRegistrationRequest {
  /** 由 ANS 侧签发的注册令牌（一次性/有限次/可过期）。 */
  enrollment_token: string;
  /** 节点自报的稳定标识（桌面 `core/node-identity.ts` 生成，一节点一个）。 */
  node_id: string;
  /** 展示名（缺省取 `os.hostname()`）。 */
  name?: string;
  /** 平台串（如 `darwin/arm64`）。 */
  platform?: string;
  /** 角色（缺省 `DEFAULT_NODE_ROLE`）。 */
  role?: NodeRole;
  /** 能力自述（首批留空；M11 起由工具面派生）。 */
  capabilities?: string[];
  /**
   * zx_20261011_1 M1（承 C2/M6 许可闸）：**注册时即按「生效参与」上报**，缺省 `true`。
   *
   * 为何随注册上报而非另开一闸：许可所管的就是"这台机器**接不接派单**"——与 `participate`
   * 是**同一件事**（一个概念一个值，承 §1.4）。故不新增字段、不新增接口，只让注册那一刻
   * 就把本地算好的生效值带上（缺省 `true` ⇒ 老客户端不带此字段时 ANS 仍落 `1`，向后兼容）。
   */
  participate?: boolean;
  /**
   * zx_20261217_4 S1「可达」：注册时一并上送的本机私网可达地址快照（`{host, port}`）；
   * 桌面端开关 `node.reachability_share` **缺省关** ⇒ 不带该键（默认不共享）。
   * `null` = 开关开但此刻取不到私网地址/入站门未在听（如实说不知道，不编地址）。
   */
  reachable?: { host: string; port: number } | null;
}

/** 节点注册响应——**`secret` 仅此一次返回**，桌面须立即落库。 */
export interface NodeRegistrationResult {
  node_id: string;
  api_key: string;
  secret: string;
  /** 一节点一资源组（K-5），形如 `node:<node_id>`。 */
  resource_group: string;
}

/** 心跳请求体（`POST /api/v1/nodes/heartbeat`，HMAC）——`status` 为环境/负载如实上报。 */
export interface NodeHeartbeatRequest {
  node_id: string;
  /** 环境/负载快照（`collectNodeEnv()` 的产物；ANS 原样存 `status_json`）。 */
  status?: Record<string, unknown>;
  /** 能力卡（M11 起上送；ANS 原样存 `card_json`）。 */
  card?: Record<string, unknown>;
}

/** 节点的对上面（`GET /api/v1/nodes` 的 `data` 元素；JSON 列已解出）。 */
export interface AnsNode {
  node_id: string;
  name: string;
  api_key_prefix: string;
  resource_group: string;
  platform: string;
  role: NodeRole;
  weight: number;
  participate: boolean;
  capabilities: string[];
  card: Record<string, unknown> | null;
  /** 环境/负载快照；从未心跳过为 `null`。 */
  status: Record<string, unknown> | null;
  enrolled_at: string;
  last_seen_at: string | null;
  /**
   * zx_20261129_3 A5「见」：该节点名下**未收口**的中转件数（`assigned` + `awaiting_answer`）。
   *   **可选**：旧 ANS / 旧客户端没有该字段 ⇒ 读端按「未上报」处理，不画成 0。
   */
  assigned_count?: number;
  /** 最久一件的已等待秒数（无积压为 `null`；同上，可选）。 */
  oldest_assigned_sec?: number | null;
  /**
   * zx_20261217_4 S1「可达」：节点自报的**私网可达地址快照**（`host:port`）；未共享/未上送 ⇒ `null`。
   *
   * ⚠ **可选**：旧 ANS 没有该字段 ⇒ 读端按「不知道」处理（不编地址、不补空串）。
   * ⚠ 仅经 `GET /api/v1/nodes` 的节点行返回（同账号集群可见）；**不进能力卡、门牌与日志明文**。
   */
  reach_addr?: string | null;
}

/** 改档请求（`PATCH /api/v1/nodes/:nodeId`）——缺省字段不动。 */
export interface NodePatch {
  name?: string;
  role?: NodeRole;
  weight?: number;
  participate?: boolean;
}

/** 列表响应（`GET /api/v1/nodes`）——分页元信息与 `utils/pagination.ts` 同形。 */
export interface NodeListResult {
  data: AnsNode[];
  total: number;
  limit: number | null;
  offset: number;
  has_more: boolean;
}

// ==================== M11 能力卡（类目级，K-10） ====================

/**
 * 能力卡的**类目词表**（K-10：类目级，不下钻具体工具名）——**唯一真源**。
 *
 * 取"类目"而非"工具名单"：工具名会随版本增删（`TOOL_METAS` 一改就漂），
 * 而类目是**稳定的能力承诺**——AI 终端据类目判"这台机器能不能接这类活"，
 * 不必知道它内部有几个工具、叫什么（维特根斯坦·词的意义在用法，不在名单长度）。
 *
 * ⚠ 与 `task-archetype.ts` 的 `ARCHETYPE_TOOL_CATEGORIES` **不是**同一张表：
 *   那张表是"任务原型 → 放行哪些工具类别"（**执行闸**），这里"节点 → 自称能做哪些类目"（**能力自述**）。
 *   前者收窄执行面，后者是对外承诺；两者取值域**刻意不一致**（如 `project_task` 只在此处）。
 */
export const NODE_CARD_CATEGORIES = [
  'text',
  'code',
  'research',
  'media',
  'device',
  'project_task',
  'presence',
] as const;
export type NodeCardCategory = (typeof NODE_CARD_CATEGORIES)[number];

/**
 * zx_20261201_1 S1（O1 门牌与能力卡加"在场"类目）：
 * **可被派活**的类目——从 `NODE_CARD_CATEGORIES` 里剔掉 `presence`。
 *
 * 为什么要单独一张表：`presence`（在场）说的是"我这台有已批准的端、门开着，能就近感知与回话"，
 *   它**不是**一类任务（没有人会"派一件在场给他做"）。派活下拉若把它列出来，用户会选一个
 *   永远不会被满足的类目（ANS 侧按 `categories` 匹配派单目标）。故"能自称"与"能派活"分开：
 *   前者＝`NODE_CARD_CATEGORIES`，后者＝本表。两处同源派生，不手抄名单。
 */
export type NodeCardDispatchCategory = Exclude<NodeCardCategory, 'presence'>;
export const NODE_CARD_DISPATCH_CATEGORIES: readonly NodeCardDispatchCategory[] = NODE_CARD_CATEGORIES.filter(
  (c): c is NodeCardDispatchCategory => c !== 'presence',
);

/** 运行期收窄：来自网络/DB 的类目串须先过这里（承 `feedback_enum_value_sweep_readers`）。 */
export function isNodeCardCategory(value: unknown): value is NodeCardCategory {
  return typeof value === 'string' && (NODE_CARD_CATEGORIES as readonly string[]).includes(value);
}

/** 该类目**能不能被派活**（`presence` 不能；见 `NODE_CARD_DISPATCH_CATEGORIES`）。 */
export function isDispatchCategory(value: unknown): value is NodeCardDispatchCategory {
  return typeof value === 'string' && (NODE_CARD_DISPATCH_CATEGORIES as readonly string[]).includes(value);
}

/**
 * 类目的人话名——与 `NODE_CARD_CATEGORIES` **同处**（承 `NODE_ROLE_LABEL` 的理由）：
 * 取值域在此，人话名也在此；类型键取 `NodeCardCategory` ⇒ 词表增删一格是**编译期**错，
 * 不是渲染层悄悄回显英文 key（承 auto-memory `feedback_enum_value_sweep_readers`）。
 */
export const NODE_CARD_CATEGORY_LABEL: Record<NodeCardCategory, string> = {
  text: '对话',
  code: '代码',
  research: '研究',
  media: '媒体',
  device: '设备',
  project_task: '任务',
  // zx_20261201_1 S1：有已批准的端 ∧ 入站门开着 ⇒「在场」（能就近感知/回话）。
  presence: '在场',
};

/**
 * 能力卡（M11）——随**既有心跳**上送（`NodeHeartbeatRequest.card`），ANS 原样存 `card_json`。
 *
 * 用 `type` 别名而非 `interface`：结构类型下可直接赋给 `Record<string, unknown>`（心跳 `card` 字段的形状），
 * 不必额外加索引签名（interface 无隐式索引签名，赋给 `Record` 会报错）。
 */
/** 节点卡上的设备类目（zx_20261029_2 M3）——**类目+数量**，无实例/无房间/无地址。 */
export type NodeCardDeviceCategory = {
  /** 归一类目键（真源桌面侧 `device-kind.DEVICE_KIND_CLASSES`；此处只留字符串，shared-types 不反向依赖桌面模块）。 */
  class: string;
  label: string;
  count: number;
};

/** 节点卡上的意图词（id/label；参数属协议细节，不上能力卡）。 */
export type NodeCardIntent = { id: string; label: string };

/** 节点卡上的岗位（id/名称/版本；说明、知识、经验均不跨机）。 */
export type NodeCardPosition = { id: string; name: string; version: number };

export type NodeCard = {
  name: string;
  node_id: string;
  platform: string;
  /** **仅列本机实际可做者**（由工具面/台账派生，不手抄——空台账的机器不自称能控设备）。 */
  categories: NodeCardCategory[];
  /**
   * zx_20261029_2 M3：屋里有哪几类设备（`unknown` 不列）。
   * **可选**：旧版心跳没有这两项，读端须按"未上报"处理（不是"没有设备"）。
   */
  device_categories?: NodeCardDeviceCategory[];
  /** zx_20261029_2 M3：本机可接的意图词（id/label）。同上，旧卡可能没有。 */
  intents?: NodeCardIntent[];
  /**
   * zx_20261112_1 B5「衡」：本机已启用岗位（**只** id/名称/版本，最多 50 条）。
   * **可选**：旧版心跳没有该字段 ⇒ 读端按「未上报」处理（不是「没有岗位」）。
   */
  positions?: NodeCardPosition[];
};

// ==================== M12 中转队列（AI 终端 → ANS → 工蚁 → 回传） ====================

/**
 * 中转请求状态机（M12；zx_20261011_1 M4 增 `awaiting_answer`）：
 * `pending`（无可派节点，等）→ `assigned`（已选目标，工蚁待拉）
 * → **`awaiting_answer`（工蚁遇上需澄清的事，已提问、等派活方作答——M4 双向澄清）**
 * → `done`/`error`（工蚁回传终态）。
 *
 * ⚠ `awaiting_answer` 是 `assigned` 与终态之间的**一个可答中间态**，不是终态：作答后回 `assigned`
 *   （工蚁可继续跑）、或等不到答案时由工蚁按 M11 自决后照常走到 `done`/`error`。
 *   ⚠ 读点须知（承 auto-memory `feedback_enum_value_sweep_readers`）：凡"是否终态"的判据须**显式列**
 *     `done`/`error`/`cancelled`（如 `node-dispatcher.ts`），**不可**写成 `!== 'pending'` 之类——否则会把
 *     `awaiting_answer` 误当终态收口。
 * zx_20261030_1 M3「止」：终态新增 `cancelled`（派活方叫停；**不是失败**——取消不计入可靠性分母的失败侧，
 *   也不按"教训"看待）。停是**真停**：执行方在检查点读到 `cancel_requested` 后中止在途执行体并回传该态。
 */
export const NODE_REQUEST_STATUSES = ['pending', 'assigned', 'awaiting_answer', 'done', 'error', 'cancelled'] as const;
export type NodeRequestStatus = (typeof NODE_REQUEST_STATUSES)[number];

export function isNodeRequestStatus(value: unknown): value is NodeRequestStatus {
  return typeof value === 'string' && (NODE_REQUEST_STATUSES as readonly string[]).includes(value);
}

/**
 * 澄清问答的**问题状态**（M4）——`asked`（已提问，等作答）→ `answered`（已作答）。
 * 与请求 `status` **分开记**：`status` 管"这一单走到哪一步"，`question_status` 管"这一问答没答"
 *   （同一单可先后多问；`answer` 只留最近一次答——够本轮"一问一答"用，多轮留待后继）。
 */
export const NODE_QUESTION_STATUSES = ['asked', 'answered'] as const;
export type NodeQuestionStatus = (typeof NODE_QUESTION_STATUSES)[number];

export function isNodeQuestionStatus(value: unknown): value is NodeQuestionStatus {
  return typeof value === 'string' && (NODE_QUESTION_STATUSES as readonly string[]).includes(value);
}

/** 澄清**问题**（M4）：B 端（中继执行体）遇需澄清时提问（`POST /requests/:id/question` 的载荷）。 */
export interface NodeQuestion {
  question: string;
  /** 可选项（可选）；无则自由作答。 */
  options?: string[];
}

/** 澄清**作答**（M4）：A 端（派活方）答（`POST /requests/:id/answer` 的载荷）。 */
export interface NodeAnswer {
  answer: string;
}

/**
 * zx_20261030_1 M2「见」：中转单的**进度快照**（`ans_node_requests.progress_json`；`null` = 对端未上报）。
 *
 * 为什么是"第几步"而不是百分比：执行体只有**已完成步数**这一样真数，`total` 还是历史估时
 *   （`task.estimated.steps`，常为空）。由两个真数算出一个百分比是**推算冒充事实**；
 *   总量未知时界面只能如实说"已进行 X 分钟"（由派出时刻算，不编分母）。
 * `at` 为 ANS 落库时刻（库内 UTC 串，与其它时刻列同基准）。
 */
export interface NodeRequestProgress {
  /** 已完成步数（≥ 0；0 = 已接手、尚未走完第一步）。 */
  step: number;
  /** 估计总步数（历史估时；未知为 `null`——**不得**拿 `step` 充当分母）。 */
  total: number | null;
  /** 最近一步做了什么（执行体自报的工具摘要；可为空串 = 没说，不编）。 */
  note: string;
  /** 上报落库时刻（'YYYY-MM-DD HH:MM:SS' UTC）。 */
  at: string;
}

/**
 * zx_20261106_3 B5「见」：远端进度**新鲜度阈值**（秒）——最近一次上报距今超过它即「可能失联」。**唯一处**。
 *
 * 为何是 120s：执行方每步结束才上报一次；两步之间隔超 2 分钟时，界面若仍画"正在推进"，
 *   就是拿陈旧数据冒充活（承 `zx_20261030_1` M2「不装活」）。渲染层与 main 侧同读此值，
 *   不在任何一处再写一个数（否则"面板说失联"与"引擎说超时"会分成两把尺）。
 */
export const REMOTE_PROGRESS_STALE_SEC = 120;

/** 进度上报体（`POST /api/v1/nodes/requests/:id/progress`）——`node_id` 由本机身份派生。 */
export interface NodeRequestProgressReport {
  node_id: string;
  step: number;
  total?: number | null;
  note?: string;
}

/** 中转请求行（`ans_node_requests` 的投影；JSON 列已解出）。 */
export interface AnsNodeRequest {
  id: string;
  category: string;
  payload: Record<string, unknown>;
  /** 请求方（AI 终端）的 key 前缀——**仅前缀**，便于事后追责、不泄全键。 */
  requester_key_prefix: string;
  /**
   * zx_20261011 M1：请求方若**本身是一台工蚁节点**，其 `node_id`（否则 `null`）。
   *   **由调用方 key 的资源组派生**（`node:<id>`），**非**请求体自报——防冒名读他人结果。
   *   `GET /requests/:id` 的读回鉴权据此判定"你是不是请求方"。
   */
  requester_node_id: string | null;
  /** 选中的目标节点；无可派节点时为 `null`（`pending`）。 */
  target_node_id: string | null;
  status: NodeRequestStatus;
  result: Record<string, unknown> | null;
  /**
   * zx_20261011_1 M4（双向澄清）：B 端（中继执行体）最近一次**提问**（无则 `null`）。
   *   A 端读回端（`GET /requests/:id`）据此上屏"待答问题"。
   */
  question: NodeQuestion | null;
  /** 最近一次**作答**（无则 `null`）；与 `question` 配对，靠 `question_status` 判"答没答"。 */
  answer: NodeAnswer | null;
  /** 问题状态机（`asked`/`answered`）；从未提问为 `null`。 */
  question_status: NodeQuestionStatus | null;
  /**
   * zx_20261027_3 M1：**择机快照**——为什么派给它（层组 / 净收益 / 余力 / 槽位 / 人话理由）。
   *   自动择机与手动指定都留快照（手动理由以「手动指定：」开头）；旧行/未派单为 `null`。
   */
  selection: Record<string, unknown> | null;
  /**
   * zx_20261030_1 M2：执行方（B 端）**最近一次进度上报**；从未上报 / 对端版本不上报 ⇒ `null`。
   *   界面据"有无 `total`"分两种说法（第 N/M 步 / 已进行 X 分钟），**不得**把 `null` 画成 0%。
   */
  progress: NodeRequestProgress | null;
  /**
   * zx_20261030_1 M3「止」：派活方**已请求停止**（`ans_node_requests.cancel_requested`）。
   *   只对尚未终态的件有意义：执行方在检查点读到它即真停并回传 `cancelled`；
   *   旧版本执行方不读该位 ⇒ 仍会跑完——界面据 `status` 的最终值如实说话，不假设"点了就停"。
   */
  cancel_requested: boolean;
  /**
   * zx_20261129_3 A1「约」：派单优先级（0–9，高者先认领）。**可选**：旧 ANS 不回该字段。
   *   它只决定**同节点认领顺序**，不参与选人。
   */
  priority?: number;
  /**
   * zx_20261129_3 A2：执行租约到期时刻（库内 UTC 串）。执行方每心跳续租；
   *   过期即由 ANS 如实收口为 `error`（`result.reason='lease_expired'`）。旧 ANS/旧行为 `null`。
   */
  lease_expires_at?: string | null;
  /** 已被回收的次数（0 = 从未过期）。可选，旧 ANS 不回。 */
  attempts?: number;
  created_at: string;
  claimed_at: string | null;
  done_at: string | null;
}

/**
 * zx_20261101_2 M3：**项目级节点分工**的派发策略（跨仓契约：桌面组装 → ANS 执行）。
 *
 * 为什么由调用方（桌面）算候选而不是 ANS 自己查项目表：项目与节点的分工存在**桌面库**
 *   （`wa_project_nodes`），ANS 没有这张表；ANS 只做"按给定候选过滤 + 按给定权重缩放"，
 *   两层各守自己那份真源，不互相猜（承"一个规则一处"）。
 *
 * ⚠ 只**收窄**与**缩放**，不改 ANS 的三层排序：层组由节点余力 `ratio` 决定，权重只改层内分数；
 *   候选为空 ⇒ 路由如实 409（不落到"无主 pending"被他人接走）。
 */
export interface NodeDispatchPolicy {
  /**
   * 允许承接的节点白名单（项目里参与 ∧ 非观察者者）。**给出即为封闭集**：
   *   空数组 = 明确"本项目不派给任何节点"；缺省 = 不按项目分工收窄。
   */
  candidate_node_ids?: string[];
  /** 项目内相对权重（键=node_id，值=缩放倍率，ANS 夹在 0.1..10）；缺省节点按 1 倍。 */
  weight_scale?: Record<string, number>;
}

/** 提交请求体（`POST /api/v1/nodes/requests`）——类目级，凭请求方自己的 key 提交。 */
/**
 * zx_20261120_1 M4：跨机只读分析的**仓库绑定**（派单载荷 `payload.repo`）。
 * 只描述"去哪儿拿、拿哪个提交"；凭据由对端本机自备，**不经载荷传递**。
 */
export interface NodeRepoBinding {
  /** `https://` / `http://` / `ssh://` / `git@host:path` 形状。 */
  url: string;
  /** 分支名或提交 sha（≤200 字符，禁空白/控制字符）。 */
  ref: string;
  /** 可选子目录（相对仓根，不得逃逸）。 */
  subdir?: string;
}

export interface NodeRequestSubmit {
  category: string;
  payload?: Record<string, unknown>;
  /**
   * zx_20261011 M2：**手动指定目标**（可选）。留空 = ANS 按负载/权重**自动选**。
   *   指定时 ANS 以**同源判据**校验（可派 ∧ 在线 ∧ 卡含该类目）；不合格 ⇒ `400` 如实告知差在哪，**不伪造目标**。
   */
  target_node_id?: string;
  /**
   * zx_20261017_1 批一：**必须有确定目标**。`true` 且 ANS 无合格目标 ⇒ `409`、**不落行**
   *   （自动外派路径用：调用方本机仍会本地执行，留一张 `pending` 单会被后到节点接走 ⇒ 重复执行）。
   *   人手「派活」不置此位，保持"无目标即挂起"的既有语义。
   */
  require_target?: boolean;
  /**
   * zx_20261101_2 M3：**项目级节点分工**（可选）。缺省 = 保持既有"ANS 按余力自动选"。
   *   给出 `candidate_node_ids` 时 ANS 只在该白名单内选；为空 ⇒ 409、不落行。
   *   `weight_scale` 只缩放层内分数，**不越过**三层分组与可靠性次级键。
   */
  dispatch_policy?: NodeDispatchPolicy;
  /**
   * zx_20261129_3 A1：派单优先级（0–9；越界被夹，非数忽略）。缺省 0。
   *   来源：桌面派单时自动沿用任务行的 `priority`；手工派活也可显式给。
   *   ⚠ 只影响**同节点认领顺序**，不改变 ANS 选人（选人仍看余力/权重/可靠性/积压）。
   */
  priority?: number;
}

/** 工蚁回传体（`POST /api/v1/nodes/requests/:id/result`）。 */
export interface NodeRequestResultReport {
  node_id: string;
  /** zx_20261030_1 M3：`cancelled` = 派活方叫停后执行方的如实回传（既非完成也非失败）。 */
  status: 'done' | 'error' | 'cancelled';
  result?: Record<string, unknown>;
}
