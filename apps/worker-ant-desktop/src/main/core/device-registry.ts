/**
 * zx_20261004 M7/M9（庄子·齐物论「道在屎溺／不预设」/ 罗尔斯·同一把尺 / 康德·自由以他人自由为界）:
 * **局域网设备台账 + 控制授权闸 + 审计**的**语义单一真源**。
 *
 * 三件事各自只在这里有一份：
 *   ① **台账**（`wa_devices`）：发现来的设备按 `protocol + address` **幂等**入账（同设备二次发现是**刷新**
 *      不是新增）；能力字段（`kind`/`capabilities`/`controllable`）**一律取设备自述**，本模块不自造
 *      （庄子·不预设——不拿自己的想法替万物立规矩）。
 *   ② **控制闸**（K-6 `deviceControlVerdict`）：`device_control` 能不能执行，**只问这一个函数**——
 *      "他处若另写一份判据，就与这份漂开"（罗尔斯·同一把尺）。未授权只可读、门锁/安防类即便授权也拒（§4 #4）。
 *   ③ **审计**（`wa_device_actions`）：每次控制**含被拒**都留痕（"控制全量留痕"）。
 *
 * ⚠ 本文件**零网络依赖**（不引 electron / 不引 bonjour-service / node-ssdp）——纯 DB 语义，
 *   故受控回归可**直引跑真实现**（同 `node-identity.ts` / `memory-lifecycle.ts` 范式）。
 *   真网络发现是 `device-discovery.ts` 的事，与台账读写**分开**。
 * ⚠ DDL 不在此处：建表在 `database.ts`（同 `wa_service_calls` 范式——那里只建表，语义在这里）。
 */
import { randomUUID } from 'node:crypto';
import { liveStateOf } from './device-diagnostics.js';
import { kindClassOf } from './device-kind.js';
// zx_20261030_1 M5「限」：设备登记容量闸——档位取 `resolveLicenseTier`，上限与话术取 `tier-capacity`。
//   ⚠ 只在**首次插入**分支判；已有行的 UPDATE 路径不受影响（只拦新增，不回收已有）。
import { resolveLicenseTier } from './license.js';
import { capacityRefusal, countDevices } from './tier-capacity.js';

/**
 * 读/写设备台账的最小库接口（`NodeSettingDb`/`AnsSettingDb` 同形）——
 * 使本模块可脱 better-sqlite3 被 rr（`node:sqlite`）直跑。
 */
export interface DeviceDb {
  prepare(sql: string): {
    get(...args: unknown[]): unknown;
    all(...args: unknown[]): unknown[];
    run(...args: unknown[]): unknown;
  };
}

/**
 * 发现协议（`protocol-agnostic` 的落点：同一设备换协议即另一行，故去重键含协议）。
 * `cloud`（zx_20261017_1 批八）= 三方厂商云：地址约定 `<providerId>:<providerDeviceId>`，
 * 传动只经 `defaultDeviceControl` 的 Provider 注册表分支（不另开控制入口）。
 */
export type DeviceProtocol = 'mdns' | 'ssdp' | 'http' | 'mqtt' | 'cloud' | 'miio';

/** 设备台账行（`wa_devices` 的投影；见 `database.ts` 建表注释）。 */
export interface AnsDevice {
  id: string;
  /** 设备**自述**的名（每次发现**会被覆写**——它是设备的自称，不是我们给它的名）。 */
  name: string;
  /**
   * **用户叫它的名**（zx_20261014_1 批二；道德经·名可名非常名）。空串=未起别名。
   * 与 `name` 并存：`name` 是设备的自称，`alias` 是我们的叫法——发现**永不写它**（同 `authorized` 待遇）。
   * "按名使唤"用的是 **`alias || name`**，解析真源见 `resolveDeviceByName`。
   */
  alias: string;
  /**
   * **人指派的房间**（zx_20261018_1 批三）。显式数据：空串＝未分配。
   * 发现带来的房间提示（HA `suggested_area`）只在空串时填入，**绝不覆盖**用户已设值；
   * 匹配一律归一空白后**精确相等**（大小写不敏感），不做子串/模糊。
   */
  room: string;
  /** 设备**自述**的类别（自由串，非枚举——mDNS/SSDP 的自述五花八门，硬套枚举即"预设"）。 */
  kind: string;
  /**
   * **派生**类目（zx_20261029_2 M1；庄子·不预设）：由 `kindClassOf` 计算，**不覆盖** `kind`。
   * 依据只许协议自述与有凭据的 model（见 `core/device-kind.ts`）；认不出 ⇒ `unknown`。
   * 旧行（列建成之前）在 `rowToDevice` 读时按 `kind` 现算兜底，不把空串当"无品类"。
   */
  kind_class: string;
  protocol: DeviceProtocol;
  address: string;
  port: number | null;
  /** 设备**自述**的能力清单（service type / TXT 键派生），不自造。 */
  capabilities: string[];
  /** 是否**具备**可控能力（自述）——与 `authorized` 是两件事：能控 ≠ 许控。 */
  controllable: boolean;
  /** 用户是否**显式授权**控制（K-6）——缺省 false，只读。 */
  authorized: boolean;
  /**
   * 状态快照（自述/查询所得）；未知为 `null`（"不知道"不等于"空对象"）。
   * 含两类**分名**数据（zx_20261018_1 批四）：`last_action/last_ok/last_result`（上次控制）
   * 与 `live`（订阅到的实时状态，投影见 `deviceLiveStateOf`）。
   */
  status: Record<string, unknown> | null;
  /**
   * 设备影子·**期望态**（zx_20261101_2 M2；王阳明·知行合一）——最近一次**成功下发**的动作
   * 与回读核验结果。`null`＝还没有成功下发过（不拿空对象冒充"无期望"）。
   * ⚠ 独立于 `status`（后者记控制快照与实时态）：两类数据分列，互不覆写。
   */
  desired: DeviceDesired | null;
  /**
   * **在线态**（zx_20261015_3 批三；道德经·知止不殆）——**三态**：`null`=未知 / `true`=在 / `false`=不在。
   * ⚠ **只由可用性事件**（HA 的 LWT / `avty` 主题）驱动（唯一写点 `setDeviceOnline`）；
   *   **绝不**从 discovery 载荷推断（retain 会重放旧值 ⇒ "台账里有它" ≠ "它在线"）。
   * ⚠ 与 `last_seen`（"我们何时见过它"）是**两件事**：见过 ≠ 此刻在；设备没说 ⇒ 如实留 `null`，不猜"在"。
   */
  online: boolean | null;
  first_seen: string;
  last_seen: string;
}

/** 发现器交上来的候选——**只带自述字段**，无授权、无状态（那是台账与授权面的事）。 */
export interface DiscoveredDevice {
  name: string;
  kind: string;
  /**
   * 协议入口**已知**的派生类目（zx_20261029_2 M1）：HA 知道 `device_class`、涂鸦知道 category、
   * 米家知道 model——这些信息落库时不必从 `kind` 反推。缺省 ⇒ 由 `upsertDiscovered` 按
   * `kindClassOf({kind, protocol, capabilities})` 现算（单一写点，见下）。
   */
  kindClass?: string;
  protocol: DeviceProtocol;
  address: string;
  port?: number | null;
  capabilities?: string[];
  controllable?: boolean;
  /**
   * 设备**自述**的房间提示（zx_20261018_1 批三；HA `suggested_area`/`area_id`）。
   * ⚠ 只是提示：入库时**仅在房间为空**时采用；用户已设的房间**永不**被它覆盖。
   */
  roomHint?: string;
}

/**
 * 房间名归一（zx_20261018_1 批三）：去首尾空白 + 内部连续空白压成单空格。
 * 只统一**书写形态**，不改写内容；大小写不敏感比较在匹配处（`devicesInRoom`）做。
 */
export function normalizeRoomName(room: string): string {
  return String(room ?? '').trim().replace(/\s+/g, ' ');
}

/**
 * 一次控制的**发起者**（zx_20261016_2）。
 * `task` = AI 任务里的 `device_control` 工具（`ref` ⇒ task_id）；
 * `panel` = 设备面板手动（无 ref）；`external` = 外部 AI 终端经门（`ref` ⇒ terminal_id）。
 * 空串 `''` = **认不出**（历史行 / 未知来源）——如实不猜，面板据此不渲染来源标签。
 */
export type DeviceActionActorKind = 'task' | 'panel' | 'external' | 'rule' | '';

/** 一条控制审计（`wa_device_actions` 的投影）。 */
export interface DeviceActionRow {
  id: string;
  device_id: string;
  action: string;
  args: Record<string, unknown>;
  /** `ok` / `denied` / `error` —— 被拒也留一行（"全量留痕"含拒绝件）。 */
  result: string;
  task_id: string;
  /** 发起者类别（见 `DeviceActionActorKind`）；`''` ⇒ 认不出。 */
  actor_kind: string;
  /** 发起者的稳定 id（`task` ⇒ task_id，`external` ⇒ terminal_id，其余 ⇒ 空串）。 */
  actor_ref: string;
  /** 意图计划的来路（zx_20261018_1 批五）；`''` ⇒ 非意图路（点按/工具直调）。 */
  plan_id: string;
  /** zx_20261217_4 S3：**第几次尝试**（1 = 首次；2 = 有界重试那一次）。缺列/旧行 ⇒ 1。 */
  attempt: number;
  created_at: string;
}

/**
 * 写库时刻（DB 格式 UTC 串）——与库内 `datetime('now')` **同基准同格式**
 * （SQLite `datetime('now')` 亦为 UTC `YYYY-MM-DD HH:MM:SS`）。注入 `now` 以便受控回归定时刻。
 */
function dbNowUtc(): string {
  return new Date().toISOString().slice(0, 19).replace('T', ' ');
}

function parseJson<T>(raw: unknown, fallback: T): T {
  if (typeof raw !== 'string' || raw.length === 0) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

/** DB 行 → `AnsDevice`（一处投影，读写两侧同形）。 */
function rowToDevice(row: Record<string, unknown>): AnsDevice {
  const kind = String(row.kind ?? 'unknown');
  const protocol = row.protocol as DeviceProtocol;
  const capabilities = parseJson<string[]>(row.capabilities_json, []);
  // 旧行（`kind_class` 建成之前）列值为空串 ⇒ 读时按自述现算，不把"没算过"当成"无品类"。
  const storedClass = String(row.kind_class ?? '').trim();
  return {
    id: String(row.id),
    name: String(row.name ?? ''),
    alias: String(row.alias ?? ''),
    room: String(row.room ?? ''),
    kind,
    kind_class: storedClass || kindClassOf({ kind, protocol, capabilities }),
    protocol,
    address: String(row.address ?? ''),
    port: typeof row.port === 'number' ? row.port : null,
    capabilities,
    controllable: Number(row.controllable) === 1,
    authorized: Number(row.authorized) === 1,
    status: row.status_json == null ? null : parseJson<Record<string, unknown>>(row.status_json, {}),
    desired: row.desired_json == null ? null : parseJson<DeviceDesired | null>(row.desired_json, null),
    // 三态：`NULL`/缺列 ⇒ `null`（未知）；`1` ⇒ true；`0` ⇒ false。**不**把"没这列"读成"不在"。
    online: row.online == null ? null : Number(row.online) === 1,
    first_seen: String(row.first_seen ?? ''),
    last_seen: String(row.last_seen ?? ''),
  };
}

const DEVICE_COLUMNS = 'id, name, alias, room, kind, kind_class, protocol, address, port, capabilities_json, controllable, authorized, status_json, desired_json, online, first_seen, last_seen';

/** 按**去重键**（`protocol + address`）取行——幂等 upsert 的查找面，也是"同一设备"的唯一判据。 */
export function findDeviceByIdentity(db: DeviceDb, protocol: string, address: string): AnsDevice | null {
  const row = db.prepare(`SELECT ${DEVICE_COLUMNS} FROM wa_devices WHERE protocol = ? AND address = ?`).get(protocol, address) as Record<string, unknown> | undefined;
  return row ? rowToDevice(row) : null;
}

/**
 * 模块级容量拒绝计数（zx_20261030_1 M5）——设备页据此显示「因上限未登记 N 台」。
 * 只数**本次进程**内被容量闸挡下的首次发现；已有行更新从不计入。进程重启归零（这是运行期观测量，非史实）。
 */
let deviceCapacityRefusalCount = 0;
let lastDeviceCapacityRefusalAt: string | null = null;

/** 设备容量闸的拒绝读数（供 IPC 透出；无拒绝时 `count:0, lastAt:null`）。 */
export function getDeviceCapacityRefusals(): { count: number; lastAt: string | null } {
  return { count: deviceCapacityRefusalCount, lastAt: lastDeviceCapacityRefusalAt };
}

/** 仅供受控回归清场（模块级内存态）。 */
export function __resetDeviceCapacityRefusalsForTest(): void {
  deviceCapacityRefusalCount = 0;
  lastDeviceCapacityRefusalAt = null;
}

/**
 * 幂等入账：按 `protocol + address` 去重。
 *  - **首次**见到 ⇒ 新增一行（`id` 新生成，`authorized` **恒从 false 起**——发现不等于授权）；
 *  - **再次**见到 ⇒ **刷新**自述字段与 `last_seen`，**绝不**覆盖 `authorized`（用户意志不被发现冲掉）
 *    与 `first_seen`（首见时刻是史实）。
 *
 * zx_20261030_1 M5「限」：首次插入前过**容量闸**（上限由 `TIER_LIMITS[tier].maxDevices` 派生）。
 *   到顶 ⇒ **不 INSERT**、记一次模块级拒绝计数、返回 `null`（调用方跳过这一台）；**已有行一条不删**，
 *   更新路径（下面 `existing` 分支）完全不受闸影响。`undefined/null` 库（无许可表）⇒ `resolveLicenseTier`
 *   照常退 `community`，与生产同一把尺。
 */
export function upsertDiscovered(db: DeviceDb, dev: DiscoveredDevice, now?: string): AnsDevice | null {
  const t = now ?? dbNowUtc();
  const caps = JSON.stringify(dev.capabilities ?? []);
  const controllable = dev.controllable ? 1 : 0;
  const roomHint = normalizeRoomName(dev.roomHint ?? '').slice(0, 32);
  // 派生类目**唯一写点**：协议入口已知就用它（HA device_class / 涂鸦 category / 米家 model），
  // 否则按自述现算；空串即"没给"，绝不让空串落库冒充品类。
  const kindClass = String(dev.kindClass ?? '').trim()
    || kindClassOf({ kind: dev.kind, protocol: dev.protocol, capabilities: dev.capabilities ?? [] });
  const existing = findDeviceByIdentity(db, dev.protocol, dev.address);
  if (existing) {
    // ⚠ 这条 UPDATE 只盖**自述**字段——`alias` 与 `authorized`/`first_seen` 一样**不在其中**：
    //   发现只刷新"设备是什么"，不覆盖"我们叫它什么"与"我们准不准它"（zx_20261014_1 批二）。
    // ⚠ `room` 只在**空串**时采用自述提示（zx_20261018_1 批三）：用户已指派的房间是显式数据，
    //   发现不得覆盖——提示只是提示。
    db.prepare(`UPDATE wa_devices SET name = ?, kind = ?, kind_class = ?, port = ?, capabilities_json = ?, controllable = ?,
      room = CASE WHEN TRIM(COALESCE(room, '')) = '' AND ? <> '' THEN ? ELSE room END,
      last_seen = ? WHERE id = ?`)
      .run(dev.name, dev.kind, kindClass, dev.port ?? null, caps, controllable, roomHint, roomHint, t, existing.id);
  } else {
    // zx_20261030_1 M5：首次插入前过容量闸（到顶 ⇒ 不落库、计入拒绝数；已有行更新不走这里）。
    const verdict = capacityRefusal(resolveLicenseTier(db), 'maxDevices', countDevices(db));
    if (!verdict.ok) {
      deviceCapacityRefusalCount += 1;
      lastDeviceCapacityRefusalAt = t;
      return null;
    }
    // 首见：`alias` 落**空串**（新设备还没有我们的叫法——不从自述名顺手抄一个，那是两件事混作一件）；
    //   `online` 落 **NULL**（刚发现不等于在线——如实"未知"，等可用性事件来改）；
    //   `room` 落自述提示（有则用，无则空串＝未分配——**不**编一个房间）。
    // `desired_json` 落 NULL（新设备还没有过成功下发——不编一个空期望）。
    db.prepare(`INSERT INTO wa_devices (${DEVICE_COLUMNS}) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, NULL, NULL, NULL, ?, ?)`)
      .run(randomUUID(), dev.name, '', roomHint, dev.kind, kindClass, dev.protocol, dev.address, dev.port ?? null, caps, controllable, t, t);
  }
  return findDeviceByIdentity(db, dev.protocol, dev.address);
}

/** 全部设备台账（最近见到在前）。 */
export function listDevices(db: DeviceDb): AnsDevice[] {
  const rows = db.prepare(`SELECT ${DEVICE_COLUMNS} FROM wa_devices ORDER BY last_seen DESC`).all() as Array<Record<string, unknown>>;
  return rows.map(rowToDevice);
}

/**
 * 台账里**非空**房间的去重集合（zx_20261018_1 批三）——`/capabilities.rooms` 与面板筛选的唯一真源。
 * 大小写不敏感去重（保留首个书写形态），排序后返回；空串（未分配）**不入集合**。
 */
export function listRooms(db: DeviceDb): string[] {
  const rows = db.prepare("SELECT room FROM wa_devices WHERE TRIM(COALESCE(room, '')) <> ''").all() as Array<Record<string, unknown>>;
  const byKey = new Map<string, string>();
  for (const r of rows) {
    const name = normalizeRoomName(String(r.room ?? ''));
    if (!name) continue;
    const key = name.toLowerCase();
    if (!byKey.has(key)) byKey.set(key, name);
  }
  return [...byKey.values()].sort();
}

/**
 * 某房间内的设备（zx_20261018_1 批三）。匹配 = **归一空白 + 大小写不敏感后精确相等**，
 * 不做子串/模糊（`客厅1`/`大客厅` 不是 `客厅`）；空查询 ⇒ 空数组（不把"没问房间"当成"全部"）。
 */
export function devicesInRoom(db: DeviceDb, room: string): AnsDevice[] {
  const key = normalizeRoomName(room).toLowerCase();
  if (!key) return [];
  return listDevices(db).filter((d) => normalizeRoomName(d.room).toLowerCase() === key);
}

/** 按 id 取一行；不存在 ⇒ `null`（不把"没找到"当成"空设备"）。 */
export function getDevice(db: DeviceDb, id: string): AnsDevice | null {
  const row = db.prepare(`SELECT ${DEVICE_COLUMNS} FROM wa_devices WHERE id = ?`).get(id) as Record<string, unknown> | undefined;
  return row ? rowToDevice(row) : null;
}

/**
 * 按名解析的结果（zx_20261014_1 批三）。`ok:false` 时**不猜**：
 *   `ambiguous` 并列候选交调用方去挑（私人语言不成立——名字若不能唯一指向，就得让命名者自己选）；
 *   `not_found` 候选为空（不把"查无此名"当成"随便一台"）。
 */
export type DeviceResolveResult =
  | { ok: true; device: AnsDevice }
  | { ok: false; reason: 'not_found' | 'ambiguous'; candidates: AnsDevice[] };

/**
 * zx_20261014_1 批三（维特根斯坦·意义即用法）: **按名使唤**的唯一解析口——工具与面板"用名字控制"都问它。
 *
 * 次序：**id**（uuid，精确、不经归一）→ **别名**（trim 归一 + 大小写不敏感精确）→ **自述名**（同归一）。
 * 别名优先于自述名：别名是用户**刻意的指派**，比设备自称更权威（名可名非常名）。
 * 同一档命中多台 ⇒ `ambiguous` **并列候选**，绝不替用户猜一个；两档皆空 ⇒ `not_found`。
 */
export function resolveDeviceByName(db: DeviceDb, key: string): DeviceResolveResult {
  const k = key.trim();
  if (!k) return { ok: false, reason: 'not_found', candidates: [] };
  const byId = getDevice(db, k);
  if (byId) return { ok: true, device: byId };
  const norm = (s: string) => s.trim().toLowerCase();
  const kk = norm(k);
  const all = listDevices(db);
  const aliasHits = all.filter((d) => d.alias !== '' && norm(d.alias) === kk);
  if (aliasHits.length === 1) return { ok: true, device: aliasHits[0] };
  if (aliasHits.length > 1) return { ok: false, reason: 'ambiguous', candidates: aliasHits };
  const nameHits = all.filter((d) => d.name !== '' && norm(d.name) === kk);
  if (nameHits.length === 1) return { ok: true, device: nameHits[0] };
  if (nameHits.length > 1) return { ok: false, reason: 'ambiguous', candidates: nameHits };
  return { ok: false, reason: 'not_found', candidates: [] };
}

/** 改**授权开关**（M9 UI 的唯一写点）。返回改后的行；设备不存在 ⇒ `null`。 */
export function setDeviceAuthorized(db: DeviceDb, id: string, authorized: boolean, now?: string): AnsDevice | null {
  const row = db.prepare('SELECT id FROM wa_devices WHERE id = ?').get(id) as { id?: string } | undefined;
  if (!row?.id) return null;
  db.prepare('UPDATE wa_devices SET authorized = ?, last_seen = ? WHERE id = ?').run(authorized ? 1 : 0, now ?? dbNowUtc(), id);
  return getDevice(db, id);
}

/**
 * 改**别名**（"我叫它什么"，zx_20261014_1 批二的唯一写点）。返回改后的行；设备不存在 ⇒ `null`。
 * `''`（或纯空白）⇒ **清除别名**，此后回到设备的自述名——清除是**合法操作**，不是错误。
 *
 * ⚠ 长度上限 64：别名要进提示语与候选列表，不限长则一句话会被撑爆（只管截断，不改写内容）。
 * ⚠ **发现永不调用它**（`upsertDiscovered` 的 UPDATE 里没有 `alias`）——这条纪律是本列存在的理由。
 * ⚠ 刻意**不**动 `last_seen`：那是"最近见到该设备"（在场事实），改名不是见到它——写了即伪造在场。
 *   （`setDeviceAuthorized` 会顺手刷 `last_seen`，那是既有行为，不在本轮改动面内。）
 */
export function setDeviceAlias(db: DeviceDb, id: string, alias: string): AnsDevice | null {
  const row = db.prepare('SELECT id FROM wa_devices WHERE id = ?').get(id) as { id?: string } | undefined;
  if (!row?.id) return null;
  db.prepare('UPDATE wa_devices SET alias = ? WHERE id = ?').run(alias.trim().slice(0, 64), id);
  return getDevice(db, id);
}

/**
 * 改**房间**（zx_20261018_1 批三的唯一写点）。返回改后的行；设备不存在 ⇒ `null`。
 * `''`（或纯空白）⇒ **清除房间**（回到"未分配"）——清除是合法操作，不是错误。
 *
 * ⚠ 这是**人的指派**：发现路径（`upsertDiscovered`）只在空串时填提示，**永不**调用它覆盖已有值。
 * ⚠ 长度上限 32（房间名要上屏、进意图参数，不限长则一句话会被撑爆；只截断，不改写内容）。
 * ⚠ 刻意**不动 `last_seen`**：改名/改房间都不是"见到它"——写了即伪造在场（同 `setDeviceAlias`）。
 */
export function setDeviceRoom(db: DeviceDb, id: string, room: string): AnsDevice | null {
  const row = db.prepare('SELECT id FROM wa_devices WHERE id = ?').get(id) as { id?: string } | undefined;
  if (!row?.id) return null;
  db.prepare('UPDATE wa_devices SET room = ? WHERE id = ?').run(normalizeRoomName(room).slice(0, 32), id);
  return getDevice(db, id);
}

/**
 * 写**在线态**（zx_20261015_3 批三的唯一写点；道德经·知止不殆）。返回改后的行；设备不存在 ⇒ `null`。
 *
 * ⚠ **只由可用性事件驱动**（HA 的 LWT / `avty` 主题）——调用方**绝不**从 discovery 载荷推在线
 *   （retain 会重放旧值；"台账里有它" ≠ "它在线"，承 `zx_20261014_1` §四.4 教训）。
 * ⚠ **三态如实**：`online=true`（在）/ `false`（不在）/ `null`（未知）都可写——认不出载荷即**不写**，留旧值。
 * ⚠ **不动 `last_seen`**：那是"我们何时见过它"（历史），在线态是"它此刻在不在"（当下）——两件事，各写各的列。
 */
export function setDeviceOnline(db: DeviceDb, id: string, online: boolean | null, _now?: string): AnsDevice | null {
  const row = db.prepare('SELECT id FROM wa_devices WHERE id = ?').get(id) as { id?: string } | undefined;
  if (!row?.id) return null;
  db.prepare('UPDATE wa_devices SET online = ? WHERE id = ?').run(online == null ? null : online ? 1 : 0, id);
  return getDevice(db, id);
}

/**
 * 写**状态快照**（控制所得）。设备不存在 ⇒ `null`。
 * ⚠ 一次控制**不抹**订阅来的 `live`（zx_20261018_1 批四）：两者在 `status_json` 里**分名共存**，
 *   写控制快照若整体覆写，设备刚报的状态会因一次命令而凭空消失（读-改-写只此一处反向亦然）。
 */
export function setDeviceStatus(db: DeviceDb, id: string, status: Record<string, unknown>, now?: string): AnsDevice | null {
  const dev = getDevice(db, id);
  if (!dev) return null;
  const merged: Record<string, unknown> = {
    ...status,
    ...(dev.status && 'live' in dev.status ? { live: dev.status.live } : {}),
  };
  db.prepare('UPDATE wa_devices SET status_json = ?, last_seen = ? WHERE id = ?').run(JSON.stringify(merged), now ?? dbNowUtc(), id);
  return getDevice(db, id);
}

// ==================== 实时状态（zx_20261018_1 批四；道德经·知之为知之） ====================

/**
 * 设备**实时状态**（订阅到的上行消息），存在 `status_json.live`。
 * ⚠ 与 `status_json.last_action/last_ok/last_result`（**上次控制快照**）**分名**：一个是"它此刻说自己在什么状态"，
 *   一个是"我们上次让它做了什么"——两件事，不互相冒充（`device_status` 同时给出）。
 */
export interface DeviceLiveState {
  /** 主状态原文（不解析、不改写——设备说什么就是什么）。 */
  state: string;
  /** 属性主题的 JSON 对象（无 ⇒ `{}`）。 */
  attributes: Record<string, unknown>;
  /** 最近一次采集（上行消息或直查）的落库时刻（DB 格式 UTC）。 */
  at: string;
  /**
   * 来源类别：`state` / `attributes` = MQTT 上行主题（设备自己报的）；
   * `provider` = zx_20261027_3 M1 云 Provider / miIO **直查**的快照（面板如实标来源，不冒充上行）。
   */
  source: 'state' | 'attributes' | 'provider';
  /** 属性主题坏 JSON 的如实原因；成功解析后清除。 */
  attributes_error?: string;
}

/**
 * 从 `status_json` 投影出实时状态；没有 `live` ⇒ `null`（"没收到过"≠"空状态"）。
 * zx_20261022_3 批三: 实现移到**零依赖**的 `device-diagnostics.ts`——渲染层也要读 live，
 *   不能为了一个投影把 `node:crypto` 拉进渲染包（面板与 main 仍同一份实现）。
 */
export function deviceLiveStateOf(status: Record<string, unknown> | null): DeviceLiveState | null {
  return liveStateOf(status);
}

/**
 * 更新实时状态（**读-改-写**，只动 `status_json.live`）。
 * ⚠ **不抹** `last_action/last_ok/last_result`（一次上行消息不是一次控制），
 *   ⚠ **不动 `last_seen`**：收到状态不等于"见到设备"（同 `setDeviceOnline` 的纪律）。
 */
export function setDeviceLiveState(
  db: DeviceDb,
  id: string,
  patch: {
    source: DeviceLiveState['source'];
    state?: string;
    attributes?: Record<string, unknown>;
    /** `''` ⇒ 清除此前的属性解析错误（成功即清）。 */
    attributes_error?: string;
    /**
     * zx_20261126_2 C1「真」：平台**明确**的在线态。`true/false` 才写 `wa_devices.online`；
     *   `null`/缺省 = 不碰（查询失败、不支持、"平台没说"都走这条），未知不被写成离线。
     */
    online?: boolean | null;
  },
  now?: string,
): AnsDevice | null {
  const dev = getDevice(db, id);
  if (!dev) return null;
  const prev = deviceLiveStateOf(dev.status);
  const live: DeviceLiveState = {
    state: patch.state !== undefined ? String(patch.state) : (prev?.state ?? ''),
    attributes: patch.attributes !== undefined ? patch.attributes : (prev?.attributes ?? {}),
    at: now ?? dbNowUtc(),
    source: patch.source,
  };
  const err = patch.attributes_error !== undefined ? patch.attributes_error : (prev?.attributes_error ?? '');
  if (err) live.attributes_error = err;
  const status: Record<string, unknown> = { ...(dev.status ?? {}), live };
  if (patch.online === true || patch.online === false) {
    db.prepare('UPDATE wa_devices SET status_json = ?, online = ? WHERE id = ?')
      .run(JSON.stringify(status), patch.online ? 1 : 0, id);
  } else {
    db.prepare('UPDATE wa_devices SET status_json = ? WHERE id = ?').run(JSON.stringify(status), id);
  }
  return getDevice(db, id);
}

/**
 * 属性主题载荷落库：合法 JSON 对象 ⇒ 并入 `live.attributes` 并清除错误；
 * 坏 JSON/非对象 ⇒ **保留上一条属性**、只记 `attributes_error`（不崩、不拿空对象抹掉旧值）。
 */
export function setDeviceLiveAttributes(db: DeviceDb, id: string, payload: string, now?: string): AnsDevice | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(String(payload ?? ''));
  } catch {
    return setDeviceLiveState(db, id, { source: 'attributes', attributes_error: '属性主题载荷不是合法 JSON' }, now);
  }
  if (parsed == null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return setDeviceLiveState(db, id, { source: 'attributes', attributes_error: '属性主题载荷不是 JSON 对象' }, now);
  }
  return setDeviceLiveState(db, id, { source: 'attributes', attributes: parsed as Record<string, unknown>, attributes_error: '' }, now);
}

/** 清除实时状态（可用性判"不在"时用）：删掉 `live` 键，使旧 state **不再冒充在线**。 */
export function clearDeviceLiveState(db: DeviceDb, id: string): AnsDevice | null {
  const dev = getDevice(db, id);
  if (!dev) return null;
  if (!dev.status || !('live' in dev.status)) return dev;
  const status: Record<string, unknown> = { ...dev.status };
  delete status.live;
  db.prepare('UPDATE wa_devices SET status_json = ? WHERE id = ?').run(JSON.stringify(status), id);
  return getDevice(db, id);
}

/**
 * 可用性事件的**唯一落点**（zx_20261018_1 批四）：写在线态；判"不在"时**同时清掉 live**。
 * ⚠ 判"在"（`true`）**不**恢复旧 state——旧值已不代表此刻，等设备自己再报（不猜）。
 * ⚠ 认不出的载荷不应调用本函数（调用方按 `haAvailabilityOnline` 三态决定写不写）。
 */
export function applyAvailability(db: DeviceDb, id: string, online: boolean, now?: string): AnsDevice | null {
  const dev = setDeviceOnline(db, id, online, now);
  if (!dev) return null;
  if (online === false) return clearDeviceLiveState(db, id) ?? dev;
  return dev;
}

// ==================== 设备影子（zx_20261101_2 M2；王阳明·知行合一） ====================

/**
 * 设备影子·**期望态**（`wa_devices.desired_json` 的投影）。
 * ⚠ 只记"最近一次**成功下发**"：下发失败时 `ok:false` 仍可能短暂出现（回读前），
 *   但调用方只在成功分支写它；`verify_error` 才表示"下了但核不出来"。
 */
export interface DeviceDesired {
  action: string;
  args: Record<string, unknown>;
  /** 下发时刻（DB 格式 UTC，与 `live.at` 同基准——两者可比较先后）。 */
  at: string;
  actor: { kind: DeviceActionActorKind; ref: string };
  /** 传动是否成功（`runDeviceControl` 的成功分支才写本结构，故正常恒 `true`）。 */
  ok: boolean;
  result: string;
  /** 回读核验成功时刻（≈ `live.at`，DB 格式 UTC）；与 `verify_error` 互斥。 */
  reported_at?: string;
  /** 回读核验失败原因（超时/未实现/设备没答）；有值 ⇒ 不判"相符与否"。 */
  verify_error?: string;
}

/**
 * 影子投影（**纯函数**）：期望态 + 实况及其来源 + 相符判定。
 * `match` 三态：`true` 相符 / `false` 不符 / `null` **判不了**——
 *   无期望、下发未成功、回读核验失败、实况早于本次下发、动作不在可判词表内，任一成立即 `null`（不猜）。
 */
export interface DeviceShadow {
  desired: DeviceDesired | null;
  /** 实况采集时刻（`live.at`）；无实况 ⇒ `null`。 */
  reportedAt: string | null;
  /** 实况来源（`state`/`attributes`=上行，`provider`=直查）；无实况 ⇒ `null`。 */
  reportedSource: DeviceLiveState['source'] | null;
  match: boolean | null;
}

/** 动作 → 期望实况词（小写）。表外动作 ⇒ `null`（判不了，如实承认）。 */
const EXPECTED_STATE_TOKENS: Record<string, readonly string[]> = {
  turn_on: ['on', 'open', 'opening', 'true'],
  on: ['on', 'open', 'opening', 'true'],
  turn_off: ['off', 'closed', 'closing', 'false'],
  off: ['off', 'closed', 'closing', 'false'],
  open: ['open', 'opening', 'true'],
  close: ['closed', 'closing', 'false'],
};

/** 期望词表（导出供面板/rr 复用；表外 ⇒ `null`）。 */
export function expectedStateTokensFor(action: string): readonly string[] | null {
  const key = String(action ?? '').trim().toLowerCase();
  return EXPECTED_STATE_TOKENS[key] ?? null;
}

/**
 * 实况 → 可比词（小写）。只取**明确单值**：`live.state` 与属性里的 `state` 键。
 * ⚠ 多开关嵌套值（涂鸦 `values.switch_1`）**不猜**——分不清是哪一个开关 ⇒ `null`。
 */
export function reportedStateTokensOf(live: DeviceLiveState | null): string[] | null {
  if (!live) return null;
  const tokens = new Set<string>();
  const push = (v: unknown): void => {
    if (typeof v === 'string' && v.trim()) tokens.add(v.trim().toLowerCase());
  };
  push(live.state);
  push(live.attributes?.state);
  return tokens.size > 0 ? [...tokens] : null;
}

/** 影子投影（纯函数；读 `desired` 与 `status.live`，不触库）。 */
export function deviceShadow(dev: AnsDevice): DeviceShadow {
  const live = deviceLiveStateOf(dev.status);
  const desired = dev.desired ?? null;
  let match: boolean | null = null;
  // 只在"这次下发成功 ∧ 回读没报错 ∧ 实况不早于下发"时判——否则实况可能是旧的，判了就是冤案。
  if (desired && desired.ok && !desired.verify_error && live && live.at >= desired.at) {
    const expected = expectedStateTokensFor(desired.action);
    const actual = reportedStateTokensOf(live);
    if (expected && actual) match = actual.some((t) => expected.includes(t));
  }
  return {
    desired,
    reportedAt: live?.at ?? null,
    reportedSource: live?.source ?? null,
    match,
  };
}

/** 读当前期望态（无 ⇒ `null`，不编一个空结构）。 */
export function getDeviceDesired(db: DeviceDb, id: string): DeviceDesired | null {
  return getDevice(db, id)?.desired ?? null;
}

/**
 * 写**期望态**（读-改-写：只动 `desired_json`，保留该 JSON 内的兄弟键）。
 * 设备不存在 ⇒ `null`。`at` 缺省取 DB 格式 UTC（与 `live.at` 同基准）。
 */
export function setDeviceDesired(
  db: DeviceDb,
  id: string,
  patch: {
    action: string;
    args?: Record<string, unknown>;
    actor?: { kind: DeviceActionActorKind; ref?: string };
    ok?: boolean;
    result?: string;
    at?: string;
  },
): AnsDevice | null {
  const dev = getDevice(db, id);
  if (!dev) return null;
  const prev = dev.desired ?? ({} as DeviceDesired);
  const next: DeviceDesired = {
    ...prev,
    action: String(patch.action ?? ''),
    args: patch.args ?? {},
    at: patch.at ?? dbNowUtc(),
    actor: { kind: patch.actor?.kind ?? '', ref: patch.actor?.ref ?? '' },
    ok: patch.ok === true,
    result: String(patch.result ?? ''),
  };
  // 新期望必须重新核验：旧的 `reported_at`/`verify_error` 说的是**上一条**指令，
  //   留到新指令上会把"上次回读超时"冒充成"这次没核过"，或让旧时刻被判成这次的实况。
  delete next.reported_at;
  delete next.verify_error;
  db.prepare('UPDATE wa_devices SET desired_json = ? WHERE id = ?').run(JSON.stringify(next), id);
  return getDevice(db, id);
}

/**
 * 记录回读核验结果（读-改-写，只动 `desired_json` 的 `reported_at`/`verify_error`）。
 * 两键**互斥**：成功写 `reported_at` 即清错误；失败写 `verify_error` 即清时刻（不留自相矛盾的影子）。
 */
export function markDeviceDesiredVerify(
  db: DeviceDb,
  id: string,
  patch: { reported_at?: string; verify_error?: string },
): AnsDevice | null {
  const dev = getDevice(db, id);
  if (!dev?.desired) return dev;
  const next: DeviceDesired = { ...dev.desired };
  if (patch.verify_error !== undefined) {
    if (patch.verify_error) {
      next.verify_error = patch.verify_error;
      delete next.reported_at;
    } else {
      delete next.verify_error;
    }
  }
  if (patch.reported_at !== undefined) {
    next.reported_at = patch.reported_at;
    delete next.verify_error;
  }
  db.prepare('UPDATE wa_devices SET desired_json = ? WHERE id = ?').run(JSON.stringify(next), id);
  return getDevice(db, id);
}

/** 清除期望态（回到"没有期望"；不碰 `status_json`）。 */
export function clearDeviceDesired(db: DeviceDb, id: string): AnsDevice | null {
  const dev = getDevice(db, id);
  if (!dev) return null;
  if (dev.desired == null) return dev;
  db.prepare('UPDATE wa_devices SET desired_json = NULL WHERE id = ?').run(id);
  return getDevice(db, id);
}

/**
 * zx_20261217_4 S3: `wa_device_actions.attempt` 这一列在不在。
 *
 * 生产库由 `database.ts` 的幂等迁移补列（`ALTER TABLE ... ADD COLUMN attempt INTEGER NOT NULL DEFAULT 1`）；
 * 少数既有受控回归夹具自建 DDL 时未必带该列——故按**列存在性**落账 / 投影（缺列 ⇒ 按 `attempt=1`
 * 的旧形状写，不去改别人的夹具，也不因缺列把既有 rr 弄红）。按 db 对象缓存一次（WeakMap）。
 */
const attemptColumnKnown = new WeakMap<object, boolean>();
function hasAttemptColumn(db: DeviceDb): boolean {
  const hit = attemptColumnKnown.get(db as object);
  if (hit !== undefined) return hit;
  let has = false;
  try {
    const cols = db.prepare('PRAGMA table_info(wa_device_actions)').all() as Array<{ name?: unknown }>;
    has = cols.some((c) => String(c?.name ?? '') === 'attempt');
  } catch { has = false; }
  attemptColumnKnown.set(db as object, has);
  return has;
}

/**
 * 落一条**控制审计**，返回其 id。`result` 记 `ok`/`denied`/`error`——**被拒同样留痕**。
 * `actor` 记**发起者**（zx_20261016_2）：`task` 时顺带把 `ref` 也写进 `task_id`（既有列语义不变，
 * `taskRefsOf` 照旧可用）；`panel`/`external` 只写 `actor_kind`/`actor_ref`，`task_id` 留空。
 * zx_20261217_4 S3：`attempt` 记**第几次尝试**——每次尝试各留一行（重试那一行 `attempt=2`）。
 */
export function recordDeviceAction(
  db: DeviceDb,
  entry: {
    deviceId: string;
    action: string;
    args?: Record<string, unknown>;
    result: string;
    taskId?: string;
    actor?: { kind: DeviceActionActorKind; ref?: string };
    /** 意图计划 id（zx_20261018_1 批五）——审计行与计划一一对得上。 */
    planId?: string;
    /** zx_20261217_4 S3：第几次尝试（缺省 1 ⇒ 首次 / 未重试）。 */
    attempt?: number;
  },
  now?: string,
): string {
  const id = randomUUID();
  const kind = entry.actor?.kind ?? '';
  const ref = entry.actor?.ref ?? '';
  const attempt = Math.max(1, Math.trunc(Number(entry.attempt ?? 1)) || 1);
  if (hasAttemptColumn(db)) {
    db.prepare('INSERT INTO wa_device_actions (id, device_id, action, args_json, result, task_id, actor_kind, actor_ref, plan_id, attempt, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(id, entry.deviceId, entry.action, JSON.stringify(entry.args ?? {}), entry.result, entry.taskId ?? '', kind, ref, entry.planId ?? '', attempt, now ?? dbNowUtc());
  } else {
    db.prepare('INSERT INTO wa_device_actions (id, device_id, action, args_json, result, task_id, actor_kind, actor_ref, plan_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(id, entry.deviceId, entry.action, JSON.stringify(entry.args ?? {}), entry.result, entry.taskId ?? '', kind, ref, entry.planId ?? '', now ?? dbNowUtc());
  }
  return id;
}

/** 控制审计（可选按设备过滤），最近在前。 */
export function listDeviceActions(db: DeviceDb, deviceId?: string, limit = 50): DeviceActionRow[] {
  const withAttempt = hasAttemptColumn(db);
  const cols = `id, device_id, action, args_json, result, task_id, actor_kind, actor_ref, plan_id, ${withAttempt ? 'attempt, ' : ''}created_at`;
  const rows = (deviceId
    ? db.prepare(`SELECT ${cols} FROM wa_device_actions WHERE device_id = ? ORDER BY created_at DESC LIMIT ?`).all(deviceId, limit)
    : db.prepare(`SELECT ${cols} FROM wa_device_actions ORDER BY created_at DESC LIMIT ?`).all(limit)
  ) as Array<Record<string, unknown>>;
  return rows.map((r) => ({
    id: String(r.id),
    device_id: String(r.device_id),
    action: String(r.action),
    args: parseJson<Record<string, unknown>>(r.args_json, {}),
    result: String(r.result ?? ''),
    task_id: String(r.task_id ?? ''),
    actor_kind: String(r.actor_kind ?? ''),
    actor_ref: String(r.actor_ref ?? ''),
    plan_id: String(r.plan_id ?? ''),
    attempt: withAttempt ? Math.max(1, Number(r.attempt) || 1) : 1,
    created_at: String(r.created_at ?? ''),
  }));
}

/** 留痕行的「任务引用」——人与面板认得出的那两件（机器认的是 `task_id`）。 */
export interface TaskRef {
  /** 任务标题（**此刻**库里的值，非落痕时的快照）。 */
  title: string;
  /** 所属项目名；任务无项目 / 项目已删 ⇒ 空串（如实，不造名）。 */
  projectName: string;
}

/**
 * zx_20261014_3 批一（维特根斯坦·意义即用法 / 罗尔斯·同一把尺）: 留痕要认得出来**是谁在做的**。
 *
 * 面板此前只印 `task_id.slice(0,8)`——一串 uuid 前缀，在人这一侧**不指任何东西**（机器认的名 ≠ 人认的名）。
 * 本函数把 `task_id` 现查成「任务标题 + 所属项目名」，与**设备名**同一把尺（`zx_20261014_1` 批一已如此）。
 *
 * ⚠ **读时现查、不留快照**：标题/项目名**绝不**写进 `wa_device_actions`（名字会变；同 `recordDeviceAction`
 *   拒冗余存设备名的理由）。若在此缓存，改名后留痕就显旧名。
 * ⚠ **查无此任务 ⇒ 不进 map**（不造名、不落空壳）——调用方据此**如实回退** id 前 8 位，不假装它还在。
 * ⚠ **逐条查**（非动态 `IN (?)` 拼占位符）：承 `zx_20261003` §7「占位符错绑 ⇒ 静默为空」的教训；
 *   条数 = 审计条数（默认 ≤ 50），代价可忽略。空/重复 id 在入口滤掉，不发无谓查询。
 */
export function taskRefsOf(db: DeviceDb, taskIds: string[]): Map<string, TaskRef> {
  const refs = new Map<string, TaskRef>();
  const stmt = db.prepare(
    'SELECT t.title AS title, p.name AS project_name FROM wa_tasks t'
    + ' LEFT JOIN wa_projects p ON t.project_id = p.id WHERE t.id = ?',
  );
  for (const id of new Set(taskIds)) {
    if (!id) continue;
    const row = stmt.get(id) as { title?: unknown; project_name?: unknown } | undefined;
    if (!row) continue; // 查无此任务 ⇒ 不造名
    refs.set(id, { title: String(row.title ?? ''), projectName: String(row.project_name ?? '') });
  }
  return refs;
}

// ==================== 控制闸（K-6 · 一处真源） ====================

/**
 * 高危设备类别（§4 边界 #4）：门锁/安防类**即便用户授权也不放行写操作**——本轮仅可读。
 * 只做"允许控制"白名单还不够：把开锁这件事交给一次点击批准，代价与收益不对称（康德·自由以他人自由为界）。
 * 列表是**排除**名单，比对时取设备**自述 kind** 的小写归一，命中即拒。
 */
export const HIGH_RISK_DEVICE_KINDS: ReadonlySet<string> = new Set([
  'lock', 'doorlock', 'door', 'garage', 'gate', 'safe', 'alarm', 'security', 'camera', 'sensor.lock',
]);

export function isHighRiskKind(kind: string): boolean {
  return HIGH_RISK_DEVICE_KINDS.has(kind.trim().toLowerCase());
}

/** 控制闸的裁定——`ok:false` 时 `how` 是**可行动的下一步**（照 `run_privileged` 的引导形状，不自造文案壳）。 */
export type DeviceControlVerdict =
  | { ok: true }
  | { ok: false; reason: 'unknown_device' | 'high_risk' | 'not_controllable' | 'offline' | 'not_authorized'; how: string };

/**
 * 一次控制的**结果形状**（工具返回体 / 面板返回体**同形**；编排在 `tools/device.ts` 的 `runDeviceControl`）。
 * 被拒时不是"光秃秃的 false"：`reason` 是机器可读的判据档位，`how_to_authorize` 是可行动的下一步。
 * 定义在此（零依赖的语义模块）——renderer 侧 `import type` 取它不牵入 main 运行时依赖。
 *
 * zx_20261217_4 S3：非拒绝支追加**可选** `retried` / `reason` / `next` / `failure_kind` / `attempts`
 * （失败收口：是否重试过、失败判据与下一步来自唯一话术真源 `device-retry.controlFailureView`）。
 * 全部可选 ⇒ 既有调用方（只读 `ok`/`result`）零改动。
 */
export type DeviceControlOutcome =
  | {
      ok: boolean; deviceId: string; action: string; result: string;
      /** 是否发生过有界重试（缺省 ⇒ 没重试过）。 */
      retried?: boolean;
      /** 失败时「是什么」（来自 `controlFailureView`，唯一话术真源）；成功时不带。 */
      reason?: string;
      /** 失败时「下一步能做什么」（同上）。 */
      next?: string;
      /** 失败三档之一：`transient` / `permanent` / `unknown`。 */
      failure_kind?: string;
      /** 实际尝试次数（1 = 只发了一次；2 = 重试过一次）。 */
      attempts?: number;
    }
  | { ok: false; denied: true; reason: string; deviceId: string; action: string; error: string; how_to_authorize: string };

/**
 * `device_control` 能不能执行——**只问这一个函数**（判据面亦直跑它，两侧标本）。
 * 次序：不存在 → 高危 → 自述不可控 → 未授权。**每一项都给出下一步**，不返回光秃秃的 false。
 */
export function deviceControlVerdict(dev: AnsDevice | null): DeviceControlVerdict {
  if (!dev) return { ok: false, reason: 'unknown_device', how: '该设备不在台账中——请先到「设备」面板发现/登记它，再重试。' };
  if (isHighRiskKind(dev.kind)) {
    return { ok: false, reason: 'high_risk', how: `「${dev.name}」属门锁/安防类高危设备，本轮**不开放**写操作（只读状态）。如确需控制，请在本机直接操作。` };
  }
  if (!dev.controllable) {
    return { ok: false, reason: 'not_controllable', how: `「${dev.name}」自述不具备可控能力（只读设备），无法下发控制命令。` };
  }
  // zx_20261112_2 B3：**离线设备不再进控制链路**。`online=null`（未知）不拦——未知不等于离线；
  //   只有平台/可用性事件明确说 `false` 才拒，并给可行动的下一步（查供电/网络/刷新）。
  if (dev.online === false) {
    // 在线态来自设备/平台的可用性上报（`applyAvailability`）；刷新列表**不会**凭空改它——文案不承诺"刷新即恢复"。
    return { ok: false, reason: 'offline', how: `「${dev.name}」当前不在线（设备/平台上报为离线）。请确认供电与网络；设备恢复上报后状态会自动变为在线，再重试。` };
  }
  if (!dev.authorized) {
    // zx_20261101_1 M2「授」: 教人**两条路**——在电脑前用面板，不在电脑前用 IM 授权台（团队版）。
    //   短码不在这里算（`shortCode` 的唯一实现在 `im/approval-inbox.ts`；本模块不反向依赖它）：
    //   先让用户回「待授权设备」拿短码，再回「允许设备 <短码>」。
    return { ok: false, reason: 'not_authorized', how: `「${dev.name}」尚未授权控制——请在「设备」面板打开它的「允许控制」开关；也可在 IM 私聊回复「待授权设备」取得短码后回复「允许设备 <短码>」（团队版），再重试。` };
  }
  return { ok: true };
}

// zx_20261112_2 B3「安」：传动分档在**零依赖**模块里（渲染层同引，不引 main 链）。
export { DEVICE_CONTROL_CHANNEL_LABEL, deviceControlChannel, type DeviceControlChannel } from './device-transport.js';
