/**
 * zx_20261014_4 批二（罗尔斯·无知之幕 / 管子·度量衡 / 毛选·没有调查没有发言权）:
 * 「门」的**配对**与**凭据**——一台外部 AI 终端如何**进门**。
 *
 * 病根：批一开了门（默认关）、挂了门牌，但**进门无路**——门牌只**指路**（`pairing.endpoint`），
 *   真要走进来得有一套"申请 → 人批 → 拿凭据 → 出示凭据"的账。本轮把这条账建起来。
 *
 * 三条纪律：
 *   ① **凭据不经用户手**（罗尔斯·无知之幕）：用户只做一个动作——**点同意**；凭据由端点**直发终端**，
 *      不落桌面、不给用户抄。故 `approve` 不把明文回 IPC，终端的凭据只从 `pairStatus` 那条**轮询**路取。
 *   ② **只存 hash**（`secret_hash`）——明文入内存一次（`pendingDelivery`）、送达即弃；库中**永不落明文**。
 *   ③ **只回一次**（`delivered_at` 落地）——第二次轮询不再回凭据（免得凭据在链路上反复漂）。
 *
 * ⚠ **零 electron / 零 better-sqlite3**（只用 `node:crypto` + 最小库接口 `TerminalDb`）⇒ rr 直引跑真实现。
 * ⚠ 短码 `pair_code` 是**给人核对的**（6 位数字），**不是**凭据；凭据是 `key.secret`（32 字节随机）。
 * ⚠ 进程重启会丢掉"批准了但还没送达"的内存凭据 ⇒ 该次配对**作废**（终端拿到 `credentials_lost`）。
 *   这是"库只存 hash"的**必然后果**：明文不存在，**不能**"补发同一把钥匙"。zx_20261022_3 批五给的是
 *   **重新签发**（`reissueTerminalCredential`）：旧钥匙作废、铸一把新钥匙，仍不落库、仍只回一次。
 *   ——「救回」不等于「找回」，如是不假装能补发原来那把（毛选·没有调查没有发言权）。
 */
import { createHash, randomBytes, randomInt, randomUUID, timingSafeEqual } from 'node:crypto';
// zx_20261029_2 M4：配对通知里说清"这台终端获准后能做什么"——**人话词表只取能力白名单那一份**
//   （`EXTERNAL_CAPABILITY_LABEL`），不在此手抄列表；`external-calls` 不反向引本模块（无环）。
import {
  DEFAULT_TERMINAL_CAPABILITIES,
  EXTERNAL_CAPABILITY_LABEL,
  isExternalCapability,
  type ExternalCapability,
} from './external-calls.js';
// zx_20261030_1 M5「限」：批准前的**有效终端**容量闸（只拦新增；已批准的不回收）。
import { resolveLicenseTier } from './license.js';
import { capacityRefusal, countApprovedTerminals } from './tier-capacity.js';
// zx_20261106_3 B7：双模协商（意图优先、指令兜底）的判据**只此一份**（零依赖纯函数，不与本模块成环）。
import { negotiateTerminalMode, type TerminalNegotiation } from './terminal-negotiation.js';
// zx_20261121_2 M1「授·界」：授权边界（设备范围/频率/联动）的读写与缺省。
import { defaultGrant, parseGrant, type TerminalGrant } from './external-grant.js';
// zx_20261201_1 S1（F1 形制 / O5 默认收窄）：形制与通道的**词表在 shared-types**，
//   本文件只**存事实**（`kind` / `channels_json`）并按形制给"默认值"（桥接在 `terminal-kind.ts`）。
//   ⚠ 端自报 `kind` 只影响默认值与文案，**不作为放行依据**（放行仍看 `capabilities_json`）。
import {
  defaultCapsForKind,
  describeEndKind,
  normalizeEndChannels,
  normalizeTerminalKind,
  type EndChannel,
  type TerminalKind,
} from './terminal-kind.js';

/** 只用到的库接口——使本模块可脱 better-sqlite3，在受控回归里跑真逻辑（同 `settings-bool.ts` 范式）。 */
export interface TerminalDb {
  prepare(sql: string): {
    run(...args: unknown[]): unknown;
    get(...args: unknown[]): unknown;
    all(...args: unknown[]): unknown[];
  };
}

export type TerminalStatus = 'pending' | 'approved' | 'rejected' | 'revoked';

/** 库行形状（**门内之物**——`secret_hash`/`pair_code` 不外露，见 `TerminalPublic`）。 */
export interface TerminalRow {
  id: string;
  name: string;
  status: TerminalStatus;
  pair_code: string;
  key_prefix: string | null;
  secret_hash: string | null;
  capabilities_json: string;
  /**
   * 授权到期时刻（DB 格式 UTC 串；`NULL` = 长期有效）。zx_20261018_1 批一（庄子·不预设 / 管子·度量衡）：
   *   批准**不再等于永久**——默认 90 天（`GRANT_TTL_DAYS_DEFAULT`），到期即 `grant_expired` 403，须重新批准。
   */
  grant_expires_at: string | null;
  /** zx_20261121_2 M1：授权边界（设备范围/频率/联动）——老库缺列按缺省兜底。 */
  scope_json?: string | null;
  rate_json?: string | null;
  linkage_allowed?: number | null;
  last_remote_addr: string | null;
  last_seen_at: string | null;
  /**
   * zx_20261023_5 批四：申请来路——`remote`（终端自己敲门）或 `lan`（工蚁 mDNS 浏览到后由用户发起）。
   * 老库/老夹具无此列 ⇒ 读时按 `remote` 兜底（列迁移见 `database.ts`）。
   */
  source?: string | null;
  /** zx_20261106_3 B7：发现时门牌自报的意图（JSON 字符串数组；老库缺列按未声明兜底）。 */
  card_intents_json?: string | null;
  /**
   * zx_20261201_1 S1（F1）：端自报的**形制**（`glasses`/`earbuds`/…，真源 `shared-types/terminals`）。
   * 老库缺列 / 端未自报 ⇒ 读时归一为 `other`（行为与今天**逐字一致**，不静默收紧存量）。
   */
  kind?: string | null;
  /** zx_20261201_1 S1（F1）：端自报的**通道**（JSON 字符串数组：sight/voice/display/haptic/motion）。 */
  channels_json?: string | null;
  /**
   * zx_20261201_1 S1（F2）：端所属**主人**——缺省 `local`（一个人，多个端）。
   * ⚠ 主人是**归属**，不是权限继承：同一 owner 下的端各有各的凭据与 scope（方案 §9.1 三条不可让渡）。
   */
  owner_id?: string | null;
  created_at: string;
  approved_at: string | null;
  revoked_at: string | null;
  delivered_at: string | null;
}

/**
 * 申请来路（面板据此显示"局域网发现 / A2A 地址发现 / 桌面批量签发"，IM 通知据此说明来由）。
 * zx_20261106_3 B7：新增 `discovery`（按通用 agent card 约定探测到后由用户发起）。
 * zx_20261201_1 S1：新增 `batch`（**桌面一次性签发多端**——不是端自己敲门，也不是局域网发现）。
 * ⚠ 新增值须穷举全部读取谓词（`rowToPublic` / `getTerminalBrief` / `buildPairNotice` /
 *   `approval-inbox` / renderer 两处），承 `feedback_enum_value_sweep_readers`。
 */
export type TerminalSource = 'remote' | 'lan' | 'discovery' | 'batch';

/** 对外可见的终端行（面板用）——**不含** `secret_hash` / `pair_code`。 */
export interface TerminalPublic {
  id: string;
  name: string;
  status: TerminalStatus;
  capabilities: string[];
  key_prefix: string | null;
  last_remote_addr: string | null;
  last_seen_at: string | null;
  created_at: string;
  approved_at: string | null;
  revoked_at: string | null;
  /** 授权到期时刻（DB 格式 UTC 串；“长期”= null）。面板据此显示「授权至 …」或「长期」。 */
  grant_expires_at: string | null;
  /** 凭据是否**已送达**终端（未送达 ⇒ 终端还用不了；用户可据此决定吊销重配）。 */
  delivered: boolean;
  /** 申请来路（`lan`/`discovery` = 工蚁先看见后由用户发起；`remote` = 终端自己敲门）。 */
  source: TerminalSource;
  /** zx_20261201_1 S1：形制（缺列/未自报 ⇒ `other`）。只影响默认值与文案，不是放行依据。 */
  kind: TerminalKind;
  /** zx_20261201_1 S1：通道声明（未自报 ⇒ 按形制缺省；`other` ⇒ 空表）。 */
  channels: EndChannel[];
  /** zx_20261201_1 S1：所属主人（缺省 `local`）——归属，不是权限继承。 */
  owner: string;
  /** zx_20261201_1 S1：形制 + 通道的一行人话（面板/通知直接上屏）。 */
  kind_label: string;
  /** zx_20261106_3 B7：双模协商结果——按**当前已授予的能力**现算（意图优先、指令兜底）。 */
  negotiation: TerminalNegotiation;
  /** zx_20261121_2 M1：授权边界（设备范围/频率/是否允许联动）。 */
  grant: TerminalGrant;
}

/** 来路归一：未知/缺列一律按 `remote`（不因一个展示字段编造来路）。 */
function terminalSourceOf(raw: unknown): TerminalSource {
  return raw === 'lan' ? 'lan' : raw === 'discovery' ? 'discovery' : raw === 'batch' ? 'batch' : 'remote';
}

/** 授权有效期（天）——默认值；`approveTerminal(..., {ttlDays:0})` 可显式改为长期。 */
export const GRANT_TTL_DAYS_DEFAULT = 90;

/**
 * zx_20261014_4 批三: **`pending` 期的对外行**——比 `TerminalPublic` **多一样** `pair_code`。
 *   ⚠ 短码**不是凭据**（凭据只有 `key.secret`）——它是**给人核对**的：终端那头也显示同一个 6 位码，
 *   用户在面板上看着两边对得上，才点"同意"（罗尔斯·无知之幕：门外的人只该看见"足以核对它是谁"的那样，不多一样）。
 *   批准/拒绝之后短码即无用，故**不进** `TerminalPublic`（那本账里它只是噪声）。
 */
export interface PendingTerminalPublic extends TerminalPublic {
  pair_code: string;
}

/** 凭据 secret 的哈希（`sha256` hex）——库中只此一种形态。 */
export function hashTerminalSecret(secret: string): string {
  return createHash('sha256').update(secret).digest('hex');
}

/** 凭据 key（`wt_` + 32 hex）；校验时按前 8 位取行（照 `ans_api_keys` 的 `key_prefix` 范式）。 */
function newTerminalKey(): string {
  return 'wt_' + randomBytes(16).toString('hex');
}

/**
 * 6 位短码（`pending` 期给人核对"来的真是这个东西"；**非**凭据）。
 *
 * zx_20261018_3 批三：改用 `crypto.randomInt`（`Math.random` 是可预测的伪随机——短码虽非凭据，
 *   但它是**配对审批的核对因子**，可猜的码等于把"人核对"这一步架空）；`0–999999` 六位、
 *   左侧补零到 6 位（`000123` 也是合法短码，解析侧本就把码当字符串比对）。
 */
export function generatePairCode(): string {
  return String(randomInt(0, 1_000_000)).padStart(6, '0');
}

/**
 * 批准后、**送达前**暂存于内存的明文凭据。
 * ⚠ 库中**永不落明文**（P-5）；故明文只能活在这里、送达即删。进程重启即失（见文件头注）。
 */
interface PendingDelivery { key: string; secret: string }
const pendingDelivery = new Map<string, PendingDelivery>();

/** 仅供受控回归清场（模块级内存态）。 */
export function __resetTerminalSecretsForTest(): void {
  pendingDelivery.clear();
}

function parseCaps(json: string | null | undefined): string[] {
  try {
    const p = JSON.parse(json || '[]');
    return Array.isArray(p) ? p.filter((x): x is string => typeof x === 'string') : [];
  } catch { return []; }
}

function rowToPublic(r: TerminalRow): TerminalPublic {
  const capabilities = parseCaps(r.capabilities_json);
  // zx_20261201_1 S1：形制/通道/主人一律**读时归一**（老库缺列 ⇒ `other` / 形制缺省通道 / `local`）。
  const kind = normalizeTerminalKind(r.kind);
  const channels = normalizeEndChannels(parseCaps(r.channels_json), kind);
  const owner = String(r.owner_id ?? '').trim() || 'local';
  return {
    id: r.id,
    name: r.name,
    status: r.status,
    capabilities,
    kind,
    channels,
    owner,
    kind_label: describeEndKind(kind, channels),
    key_prefix: r.key_prefix,
    last_remote_addr: r.last_remote_addr,
    last_seen_at: r.last_seen_at,
    created_at: r.created_at,
    approved_at: r.approved_at,
    revoked_at: r.revoked_at,
    grant_expires_at: r.grant_expires_at ?? null,
    delivered: !!r.delivered_at,
    source: terminalSourceOf(r.source),
    negotiation: negotiateTerminalMode({
      cardIntents: parseCaps(r.card_intents_json),
      grantedCapabilities: capabilities,
    }),
    grant: parseGrant(r),
  };
}

/** 读一台终端的授权边界；不存在 ⇒ null（不编缺省冒充“这台终端在”）。 */
export function readTerminalGrant(db: TerminalDb, terminalId: string): TerminalGrant | null {
  try {
    const row = db.prepare('SELECT * FROM wa_external_terminals WHERE id = ?').get(String(terminalId ?? '').trim()) as TerminalRow | undefined;
    return row ? parseGrant(row) : null;
  } catch { return null; }
}

/** 写授权边界（调用方已用 `validateGrant` 校验）；不存在/写失败 ⇒ false。 */
export function writeTerminalGrant(db: TerminalDb, terminalId: string, grant: TerminalGrant): boolean {
  try {
    const r = db.prepare(
      'UPDATE wa_external_terminals SET scope_json = ?, rate_json = ?, linkage_allowed = ? WHERE id = ?',
    ).run(
      JSON.stringify(grant.scope),
      JSON.stringify(grant.rate),
      grant.linkageAllowed ? 1 : 0,
      String(terminalId ?? '').trim(),
    ) as { changes?: number };
    return (r.changes ?? 0) > 0;
  } catch { return false; }
}

/** DB 格式 UTC 串（与库内 `datetime('now')` 同基准同格式）——本文件的时刻**只此一处**。 */
function dbNowUtc(at: Date = new Date()): string {
  return at.toISOString().slice(0, 19).replace('T', ' ');
}

/**
 * 终端申请进门：建一条 `pending` 行，回 `pairing_id` + `pair_code`（后者给人在面板上核对）。
 *
 * zx_20261023_5 批四：`opts.source` 记来路（`lan` = 工蚁浏览到后由用户发起）。
 *   ⚠ 来源列是**旁挂**写的（先按原样 INSERT、再 UPDATE）：老库/回归夹具可能没有该列，
 *   缺列时只丢"来路标签"，配对本身照常成立——不因一个展示字段拦住进门。
 */
export function createPairRequest(
  db: TerminalDb,
  name: string,
  remoteAddr?: string,
  opts: {
    source?: TerminalSource;
    cardIntents?: readonly string[];
    /** zx_20261201_1 S1：端自报的形制（缺省/表外 ⇒ `other`）。类型 `unknown`：来的是网络值。 */
    kind?: unknown;
    /** zx_20261201_1 S1：端自报的通道（缺省 ⇒ 按形制缺省，见 `terminal-kind.ts`）。 */
    channels?: unknown;
    /** zx_20261201_1 S1：所属主人（缺省 `local`）。 */
    owner?: string | null;
  } = {},
): { pairingId: string; pairCode: string; kind: TerminalKind } {
  const pairingId = randomUUID();
  const pairCode = generatePairCode();
  const kind = normalizeTerminalKind(opts.kind);
  const channels = normalizeEndChannels(opts.channels, kind);
  const owner = String(opts.owner ?? '').trim() || 'local';
  db.prepare(
    `INSERT INTO wa_external_terminals (id, name, status, pair_code, capabilities_json, last_remote_addr, last_seen_at)
     VALUES (?, ?, 'pending', ?, '[]', ?, datetime('now'))`,
  ).run(pairingId, name, pairCode, remoteAddr ?? null);
  if (opts.source === 'lan' || opts.source === 'discovery' || opts.source === 'batch') {
    try {
      db.prepare(`UPDATE wa_external_terminals SET source = ? WHERE id = ?`).run(opts.source, pairingId);
    } catch { /* 缺列（老库/老夹具）：来路标签如实缺失，配对不受影响 */ }
  }
  // zx_20261201_1 S1：形制/通道/主人**旁挂写**（同 `source` 范式）——老库缺列时只丢声明，
  //   读口按 `other`/形制缺省通道/`local` 兜底，配对本身照常成立（存量行为逐字不变）。
  try {
    db.prepare(`UPDATE wa_external_terminals SET kind = ?, channels_json = ?, owner_id = ? WHERE id = ?`)
      .run(kind, JSON.stringify(channels), owner, pairingId);
  } catch { /* 缺列（老库/老夹具）：形制未声明，读口按 other 兜底 */ }
  if (Array.isArray(opts.cardIntents) && opts.cardIntents.length > 0) {
    // zx_20261106_3 B7：门牌声明的意图随申请落库——协商结果读时现算，不留一份会漂的快照。
    try {
      db.prepare(`UPDATE wa_external_terminals SET card_intents_json = ? WHERE id = ?`)
        .run(JSON.stringify(opts.cardIntents.filter((x): x is string => typeof x === 'string')), pairingId);
    } catch { /* 缺列（老库/老夹具）：协商按"未声明意图"兜底（走 invoke），不影响配对 */ }
  }
  return { pairingId, pairCode, kind };
}

/**
 * 同一地址**同时挂着的**待批申请上限——门外的人不能靠反复申请把待批列表与 IM 推送淹掉
 *   （每一张都会给主人推一条核对消息；无上限即一条无凭据端点就能把主人的 IM 刷屏）。
 * ⚠ 只对**带地址**的申请生效：真机经 `node:http` 总带 `remoteAddress`；回归/离线构造不带即不设限。
 */
export const MAX_PENDING_PAIRS_PER_ADDR = 3;

/** 配对申请的**如实结局**——超上限是拒因，不假装建了一张。 */
export type PairRequestResult =
  | { ok: true; pairingId: string; pairCode: string; kind: TerminalKind }
  | { ok: false; reason: 'too_many_pending' };

/**
 * 带闸的配对申请（**生产入口**＝`createPairingPort().requestPair`）：同一地址在待批件数达上限即如实拒。
 * ⚠ 上限只数 `status='pending'`——已批准/已拒绝的不再占额度（拒绝过的终端可以再来一次）。
 */
export function createPairRequestGuarded(
  db: TerminalDb,
  name: string,
  remoteAddr?: string,
  opts: {
    maxPendingPerAddr?: number;
    source?: TerminalSource;
    cardIntents?: readonly string[];
    /** 门外来的 JSON：类型上只能说"不知道"，归一在 `createPairRequest` 一处。 */
    kind?: unknown;
    channels?: unknown;
    owner?: string | null;
  } = {},
): PairRequestResult {
  if (remoteAddr) {
    const max = opts.maxPendingPerAddr ?? MAX_PENDING_PAIRS_PER_ADDR;
    let pending = 0;
    try {
      const row = db
        .prepare("SELECT COUNT(*) AS c FROM wa_external_terminals WHERE status = 'pending' AND last_remote_addr = ?")
        .get(remoteAddr) as { c?: unknown } | undefined;
      pending = Number(row?.c ?? 0);
    } catch {
      pending = 0; // 数不出来不因此拦（真故障会由下面的 INSERT 如实报出，而不是伪造成"太多"）
    }
    if (pending >= max) return { ok: false, reason: 'too_many_pending' };
  }
  return {
    ok: true,
    ...createPairRequest(db, name, remoteAddr, {
      ...(opts.source ? { source: opts.source } : {}),
      ...(opts.cardIntents ? { cardIntents: opts.cardIntents } : {}),
      ...(opts.kind !== undefined ? { kind: opts.kind } : {}),
      ...(opts.channels !== undefined ? { channels: opts.channels } : {}),
      ...(opts.owner !== undefined ? { owner: opts.owner } : {}),
    }),
  };
}

/**
 * zx_20261201_1 S1（F2 一主多端配对）：**一次签发，多端各一份**。
 *
 * 病（方案 §4 G5）：现有流程是"一端一码一批"，四台端要走四遍 6 位码；而"共享一把钥匙"与
 *   三条既有纪律冲突（只存 hash / 只回一次 / 重启作废）。
 *
 * 治法：批量**只批量建 pending 行**——每端一条行、一个短码、一个 `pairing_id`，
 *   批准时**各铸各的凭据**（`approveTerminal` 逐条调，`secret` 各自 `randomBytes(32)`）。
 *   ⚠ 反证即判据：批量签发**不得**产出"同一把 secret 的多份派发"——那等于一个戒指因配对就
 *   拿到手机的权限面（方案 §9.1 第 2 条"权限不继承"）。
 *
 * 上限：与单端申请同一把尺（先过 Team 容量闸的"有效终端数"由 `approveTerminal` 把关；
 *   这里只拦"一次要求太多"的荒诞入参，避免一次点击把待批列表刷满）。
 */
export const MAX_BATCH_PAIR_ENDS = 8;

export interface BatchPairEndInput {
  name: string;
  /** 形制（缺省 `other`）；同批各端可以不同形制（一副耳机 + 一枚戒指）。 */
  kind?: string | null;
  /** 通道（缺省按形制缺省）。 */
  channels?: unknown;
}

export interface BatchPairIssued {
  name: string;
  pairingId: string;
  pairCode: string;
  kind: TerminalKind;
  channels: EndChannel[];
}

export type BatchPairResult =
  | { ok: true; owner: string; ends: BatchPairIssued[] }
  | { ok: false; reason: 'no_ends' | 'too_many_ends'; limit?: number };

export function createBatchPairRequests(
  db: TerminalDb,
  ends: readonly BatchPairEndInput[],
  opts: { owner?: string | null; source?: TerminalSource } = {},
): BatchPairResult {
  const list = (Array.isArray(ends) ? ends : []).filter((e) => String(e?.name ?? '').trim().length > 0);
  if (list.length === 0) return { ok: false, reason: 'no_ends' };
  if (list.length > MAX_BATCH_PAIR_ENDS) return { ok: false, reason: 'too_many_ends', limit: MAX_BATCH_PAIR_ENDS };
  const owner = String(opts.owner ?? '').trim() || 'local';
  const issued: BatchPairIssued[] = [];
  for (const end of list) {
    const kind = normalizeTerminalKind(end.kind);
    const channels = normalizeEndChannels(end.channels, kind);
    const r = createPairRequest(db, String(end.name).trim(), undefined, {
      source: opts.source ?? 'lan',
      kind,
      channels,
      owner,
    });
    issued.push({ name: String(end.name).trim(), pairingId: r.pairingId, pairCode: r.pairCode, kind, channels });
  }
  return { ok: true, owner, ends: issued };
}

/**
 * 读一台端的**形制**（不存在/缺列 ⇒ `other`）。
 *
 * 给"批准时按形制取默认能力"用（IPC 与 IM 两条批准路同引这一处，不各写一份）。
 */
export function terminalKindOf(db: TerminalDb, terminalId: string): TerminalKind {
  try {
    const row = db.prepare('SELECT kind FROM wa_external_terminals WHERE id = ?').get(String(terminalId ?? '').trim()) as
      | { kind?: unknown }
      | undefined;
    return normalizeTerminalKind(row?.kind);
  } catch {
    // 缺列（老库/老夹具）：形制未声明 ⇒ `other`（默认能力＝今天的全局缺省）。
    return normalizeTerminalKind(undefined);
  }
}

/**
 * 批准**新端**时的默认能力：**按形制派生**（方案 §8.1 O5）。
 *
 * 只用于"用户没指定能力"的那一路（IPC 未传 `capabilities` / IM 回一句话批准）。
 * 用户显式勾选（含显式空集＝只配对）永远优先——默认值再聪明也不越过人的选择。
 */
export function defaultCapabilitiesForTerminal(db: TerminalDb, terminalId: string): ExternalCapability[] {
  return defaultCapsForKind(terminalKindOf(db, terminalId));
}

/**
 * zx_20261201_3 C2（O5 收口）：批准时**实际采用**的能力清单。
 *
 * 判据只此一处：用户显式传了数组（含空数组 `[]`＝只配对不授予）⇒ 原样采用；
 * 未传 ⇒ 按该端**形制**取默认（手机含 `task_request`、眼镜不含 `device_control`、老端 `other` 回全局缺省）。
 *
 * 为什么抽出来：上一轮 `defaultCapsForKind` / `defaultCapabilitiesForTerminal` 只被 rr 调用，
 *   批准路径仍用全局 `DEFAULT_TERMINAL_CAPABILITIES`——纯函数有测试、生产不用，等于没接。
 *   现在 IPC 只调本函数，判据可被 rr 直跑。
 */
export function approveCapabilitiesFor(
  db: TerminalDb,
  terminalId: string,
  explicit?: readonly string[],
): ExternalCapability[] {
  if (Array.isArray(explicit)) return explicit.filter(isExternalCapability);
  return defaultCapabilitiesForTerminal(db, terminalId);
}

/** 一台终端的登记摘要（拒绝时据来源判断要不要进静默名单；`null` = 查无此人）。 */
export function getTerminalBrief(
  db: TerminalDb,
  terminalId: string,
): { name: string; address: string | null; source: TerminalSource } | null {
  let row: { name?: unknown; last_remote_addr?: unknown; source?: unknown } | undefined;
  try {
    row = db.prepare('SELECT name, last_remote_addr, source FROM wa_external_terminals WHERE id = ?').get(terminalId) as
      | { name?: unknown; last_remote_addr?: unknown; source?: unknown }
      | undefined;
  } catch {
    // 缺 `source` 列（老库/老夹具）：退回两列查询——来源如实按 `remote` 读。
    row = db.prepare('SELECT name, last_remote_addr FROM wa_external_terminals WHERE id = ?').get(terminalId) as
      | { name?: unknown; last_remote_addr?: unknown }
      | undefined;
  }
  if (!row) return null;
  const address = typeof row.last_remote_addr === 'string' && row.last_remote_addr ? row.last_remote_addr : null;
  return {
    name: String(row.name ?? ''),
    address,
    source: terminalSourceOf(row.source),
  };
}

/** 全部终端（含各态），新的在前——面板"已授权终端"区块用。 */
export function listTerminals(db: TerminalDb): TerminalPublic[] {
  const rows = db.prepare('SELECT * FROM wa_external_terminals ORDER BY created_at DESC, id DESC').all() as TerminalRow[];
  return rows.map(rowToPublic);
}

/**
 * zx_20261016_2（维特根斯坦·意义即用法 / 罗尔斯·同一把尺）: 控制留痕行的「外部终端引用」——
 *   `terminal_id` ⇒ 终端名，**读时现查**（与 `taskRefsOf` **同一把尺**：不留渲染快照、查无不进 map）。
 *   ⚠ **逐条查**（非动态 `IN (?)` 拼占位符，承 `zx_20261003` §7）；条数 = 审计条数（默认 ≤ 50），代价可忽略。
 */
export function terminalNamesOf(db: TerminalDb, ids: string[]): Map<string, string> {
  const out = new Map<string, string>();
  const stmt = db.prepare('SELECT name FROM wa_external_terminals WHERE id = ?');
  for (const id of new Set(ids)) {
    if (!id) continue;
    const row = stmt.get(id) as { name?: unknown } | undefined;
    if (!row) continue; // 查无此终端 ⇒ 不造名（调用方据此如实回退 id 前缀）
    out.set(id, String(row.name ?? ''));
  }
  return out;
}

/** 仅 `pending` 终端，早的在前——面板"待审批"区块用（先来先看）。带短码（见 `PendingTerminalPublic`）。 */
export function listPendingTerminals(db: TerminalDb): PendingTerminalPublic[] {
  const rows = db.prepare("SELECT * FROM wa_external_terminals WHERE status = 'pending' ORDER BY created_at ASC, id ASC").all() as TerminalRow[];
  return rows.map((r) => ({ ...rowToPublic(r), pair_code: r.pair_code }));
}

/**
 * 批准一台终端：铸发凭据（库只存 hash），明文入内存待终端轮询取走。
 * 只对 `pending` 行有效（重复批/批已否行 ⇒ 如实回 `not_pending`，不静默改状态）。
 *
 * `opts.ttlDays`：授权有效期（天），缺省 `GRANT_TTL_DAYS_DEFAULT`；显式 `0`（或负数）⇒ **长期有效**（`NULL`）。
 * `opts.now`：注入时刻（rr 用；生产不传）。到期时刻与 `verifyTerminal` 的判据**同一基准**（DB 格式 UTC）。
 */
export function approveTerminal(
  db: TerminalDb,
  pairingId: string,
  capabilities: string[] = [],
  opts: { ttlDays?: number; now?: Date; grant?: TerminalGrant } = {},
): { ok: true } | { ok: false; reason: string } {
  const row = db.prepare('SELECT * FROM wa_external_terminals WHERE id = ?').get(pairingId) as TerminalRow | undefined;
  if (!row) return { ok: false, reason: 'not_found' };
  if (row.status !== 'pending') return { ok: false, reason: `not_pending:${row.status}` };
  // zx_20261030_1 M5「限」：批准＝一台**有效**终端新增。到上限即如实拒（`capacity:` 前缀，调用方原样上屏）；
  //   已批准的终端一条不动——`not_pending:*` 的既有判定先于本闸，不把"重复批"误报成容量问题。
  const verdict = capacityRefusal(resolveLicenseTier(db), 'maxExternalTerminals', countApprovedTerminals(db));
  if (!verdict.ok) return { ok: false, reason: `capacity:${verdict.note}` };
  const key = newTerminalKey();
  const secret = randomBytes(32).toString('hex');
  const caps = (Array.isArray(capabilities) ? capabilities : []).filter((c): c is string => typeof c === 'string');
  const now = opts.now ?? new Date();
  const ttlDays = opts.ttlDays ?? GRANT_TTL_DAYS_DEFAULT;
  const expiresAt = ttlDays > 0 ? dbNowUtc(new Date(now.getTime() + ttlDays * 86_400_000)) : null;
  const grant = opts.grant ?? defaultGrant();
  db.prepare(
    `UPDATE wa_external_terminals SET status='approved', key_prefix=?, secret_hash=?, capabilities_json=?, approved_at=?, grant_expires_at=?, scope_json=?, rate_json=?, linkage_allowed=? WHERE id=?`,
  ).run(
    key.slice(0, 8), hashTerminalSecret(secret), JSON.stringify(caps), dbNowUtc(now), expiresAt,
    JSON.stringify(grant.scope), JSON.stringify(grant.rate), grant.linkageAllowed ? 1 : 0, pairingId,
  );
  pendingDelivery.set(pairingId, { key, secret });
  return { ok: true };
}

/**
 * 拒因 → IPC 错误形状（**唯一一处**；`external.ipc.ts` 原样转调）。
 *
 * zx_20261030_1 M8：`capacity:` 是 core 侧的**分因前缀**（给代码分流、给断言钉形状），不是给人看的——
 *   上屏前在此剥掉，用户只看到「社区版外部终端已达上限（已用 4/1）。…」；
 *   此前它经 IPC 兜底分支原样漏进提示条，用户看到的第一句是 `capacity:`。
 * 住在 core（纯函数、不引 electron）⇒ 受控回归可直跑真实现。
 */
export function terminalReasonToError(reason: string): { code: string; message: string } {
  if (reason === 'not_found') return { code: 'NOT_FOUND', message: '该申请/终端不存在' };
  if (reason === 'already_delivered') return { code: 'INVALID_STATE', message: '该终端的凭据已送达（终端手上有能用的钥匙）——若要换一把，请先吊销再重新配对' };
  if (reason.startsWith('capacity:')) return { code: 'CAPACITY_REACHED', message: reason.slice('capacity:'.length) };
  if (reason.startsWith('not_pending')) return { code: 'INVALID_STATE', message: `该申请已不是待批状态（${reason.split(':')[1] ?? ''}）` };
  if (reason.startsWith('not_approved')) return { code: 'INVALID_STATE', message: `该终端不是已授权状态（${reason.split(':')[1] ?? ''}）` };
  return { code: 'INTERNAL', message: reason };
}

/** 拒绝一台终端（只对 `pending` 行有效）。 */
export function rejectTerminal(db: TerminalDb, pairingId: string): { ok: true } | { ok: false; reason: string } {
  const row = db.prepare('SELECT * FROM wa_external_terminals WHERE id = ?').get(pairingId) as TerminalRow | undefined;
  if (!row) return { ok: false, reason: 'not_found' };
  if (row.status !== 'pending') return { ok: false, reason: `not_pending:${row.status}` };
  db.prepare(`UPDATE wa_external_terminals SET status='rejected' WHERE id=?`).run(pairingId);
  return { ok: true };
}

/** 吊销一台**已批准**终端：其凭据**立即**失效（`verifyTerminal` 查 `status`），并弃掉未送达的明文。 */
export function revokeTerminal(db: TerminalDb, terminalId: string): { ok: true } | { ok: false; reason: string } {
  const row = db.prepare('SELECT * FROM wa_external_terminals WHERE id = ?').get(terminalId) as TerminalRow | undefined;
  if (!row) return { ok: false, reason: 'not_found' };
  if (row.status !== 'approved') return { ok: false, reason: `not_approved:${row.status}` };
  db.prepare(`UPDATE wa_external_terminals SET status='revoked', revoked_at=datetime('now') WHERE id=?`).run(terminalId);
  pendingDelivery.delete(terminalId);
  return { ok: true };
}

/**
 * zx_20261022_3 批五（王阳明·知行合一 / 管子·度量衡）: **重新签发**未送达终端的凭据。
 *
 * 病：批准后进程重启 ⇒ 明文只在内存，随进程而失，`pairStatus` 只能如实回 `credentials_lost`；
 *   用户手头只剩「吊销 + 重新配对」一条路（终端那头还得再走一次核对码）。
 *
 * 治法：**旧钥匙立即作废**（`key_prefix`/`secret_hash` 一并换掉）、铸一把新钥匙、明文放回内存待取。
 *   仍守 `zx_20261014_4` 的硬约束——**库中永不落明文**；用户点一下才发生，不自动补发。
 *
 * 只对 `approved` 且 **`delivered_at IS NULL`** 生效：
 *   - 已送达 ⇒ 终端手上有一把能用的钥匙，换掉它等于把一台**好好能用**的终端踢出门
 *     （真要换，吊销后重新配对，用户是知情的）；如实回 `already_delivered`。
 *   - 未批准/已吊销 ⇒ `not_approved:*`（不静默改状态）。
 */
export function reissueTerminalCredential(
  db: TerminalDb,
  terminalId: string,
): { ok: true; message: string } | { ok: false; reason: string } {
  const row = db.prepare('SELECT * FROM wa_external_terminals WHERE id = ?').get(terminalId) as TerminalRow | undefined;
  if (!row) return { ok: false, reason: 'not_found' };
  if (row.status !== 'approved') return { ok: false, reason: `not_approved:${row.status}` };
  if (row.delivered_at) return { ok: false, reason: 'already_delivered' };
  const key = newTerminalKey();
  const secret = randomBytes(32).toString('hex');
  // `delivered_at` 本已是 NULL；显式写一次，防止将来有别的路径提前写了它而这里"以为没送达"。
  db.prepare(
    `UPDATE wa_external_terminals SET key_prefix = ?, secret_hash = ?, delivered_at = NULL WHERE id = ?`,
  ).run(key.slice(0, 8), hashTerminalSecret(secret), terminalId);
  pendingDelivery.set(terminalId, { key, secret });
  return { ok: true, message: '旧凭据已作废；新凭据将在终端下次轮询时送达。' };
}

/** 终端轮询配对结果的四种态；`approved` 时**首次**给凭据、之后只报"已送达"。 */
export type PairStatusResult =
  | { status: 'unknown' }
  | { status: 'pending' }
  | { status: 'rejected' }
  | { status: 'revoked' }
  | { status: 'approved'; credentials?: { key: string; secret: string }; note?: 'credentials_lost' };

/**
 * 终端轮询取凭据（**免凭据**端点，靠 `pairing_id` + `pair_code` 双因子自证——两者都对才算问的是自己那单）。
 * 短码不符一律当 `unknown`（不泄露"这单存在"）。
 */
export function pairStatus(db: TerminalDb, pairingId: string, pairCode: string): PairStatusResult {
  if (!pairingId || !pairCode) return { status: 'unknown' };
  const row = db.prepare('SELECT * FROM wa_external_terminals WHERE id = ?').get(pairingId) as TerminalRow | undefined;
  if (!row || row.pair_code !== pairCode) return { status: 'unknown' };
  if (row.status === 'pending') return { status: 'pending' };
  if (row.status === 'rejected') return { status: 'rejected' };
  if (row.status === 'revoked') return { status: 'revoked' };
  // approved：凭据**只回一次**（`delivered_at` 落地后不再回）。
  if (row.delivered_at) return { status: 'approved' };
  const cred = pendingDelivery.get(pairingId);
  if (!cred) return { status: 'approved', note: 'credentials_lost' };
  db.prepare(`UPDATE wa_external_terminals SET delivered_at = datetime('now') WHERE id = ?`).run(pairingId);
  pendingDelivery.delete(pairingId);
  return { status: 'approved', credentials: { key: cred.key, secret: cred.secret } };
}

export interface VerifiedTerminal { terminalId: string; capabilities: string[] }
export type VerifyResult =
  | { ok: true; terminal: VerifiedTerminal }
  | { ok: false; status: 401 | 403; reason: string };

/**
 * 校验一支凭据（`key.secret`）。
 *   401：缺凭据 / key 不认得 / secret 不符（**不区分**"key 不存在"与"secret 错"，免得成 oracle）。
 *   403：key 认得但**未处于 approved**（pending / rejected / revoked），或**授权已到期**（`grant_expired`）。
 * 成功时**如实记** `last_seen_at` / `last_remote_addr`（"这台终端最后什么时候来过"）。
 *
 * ⚠ 到期判据在 **secret 校验之后、approved 判定之后**：先证"你是这单的持有者"，再谈授权是否还有效；
 *   到期**不**更新 `last_seen_at`（它没被放进来，见没见着是另一回事——"来过但没进来"记在门那一层的新账里）。
 */
export function verifyTerminal(db: TerminalDb, key: string, secret: string, remoteAddr?: string, now?: Date): VerifyResult {
  if (!key || !secret) return { ok: false, status: 401, reason: 'missing_credentials' };
  const row = db.prepare('SELECT * FROM wa_external_terminals WHERE key_prefix = ?').get(key.slice(0, 8)) as TerminalRow | undefined;
  if (!row || !row.secret_hash) return { ok: false, status: 401, reason: 'unknown_key' };
  const a = Buffer.from(row.secret_hash, 'utf8');
  const b = Buffer.from(hashTerminalSecret(secret), 'utf8');
  const same = a.length === b.length && timingSafeEqual(a, b);
  if (!same) return { ok: false, status: 401, reason: 'bad_secret' };
  if (row.status !== 'approved') return { ok: false, status: 403, reason: `not_approved:${row.status}` };
  if (row.grant_expires_at && row.grant_expires_at <= dbNowUtc(now)) {
    return { ok: false, status: 403, reason: 'grant_expired' };
  }
  try {
    db.prepare(`UPDATE wa_external_terminals SET last_seen_at = datetime('now'), last_remote_addr = ? WHERE id = ?`)
      .run(remoteAddr ?? row.last_remote_addr, row.id);
  } catch { /* 记见面时间失败不阻断校验 */ }
  return { ok: true, terminal: { terminalId: row.id, capabilities: parseCaps(row.capabilities_json) } };
}

/**
 * 配对/凭据**端口**——`inbound-gate.handleInboundRequest` 消费的窄面。
 * 定义在此（生产者侧），门模块只按结构消费（`import type`），不反向依赖。
 */
export interface PairingPort {
  /** 带闸的申请（超上限如实拒，不抛）。zx_20261201_1：可带形制/通道声明（缺省即 `other`/形制缺省）。 */
  /**
   * zx_20261201_1 S1：形制/通道声明**原样收 `unknown`**——门外来的是网络 JSON，类型只可能"不知道"；
   *   归一到词表的责任在 `createPairRequestGuarded` 一处（门模块不做第二处判断）。
   */
  requestPair(name: string, remoteAddr?: string, opts?: { kind?: unknown; channels?: unknown }): PairRequestResult;
  pairStatus(pairingId: string, pairCode: string): PairStatusResult;
  verify(key: string, secret: string, remoteAddr?: string): VerifyResult;
}

/** 把一组真实现绑到某个 db 上，供门模块注入（rr 传内存库，生产传主库）。 */
export function createPairingPort(db: TerminalDb): PairingPort {
  return {
    requestPair: (name, remoteAddr, opts) => createPairRequestGuarded(db, name, remoteAddr, {
      ...(opts?.kind !== undefined ? { kind: opts.kind } : {}),
      ...(opts?.channels !== undefined ? { channels: opts.channels } : {}),
    }),
    pairStatus: (pairingId, pairCode) => pairStatus(db, pairingId, pairCode),
    verify: (key, secret, remoteAddr) => verifyTerminal(db, key, secret, remoteAddr),
  };
}

// ══════════════════════════════════════════════════════════════════════════════
// zx_20261016_1「应」批二/批三（周易·乾·文言「同声相应」/ 维特根斯坦·意义即用法 /
//   王阳明·知行合一 / 罗尔斯·无知之幕 / 庄子·不预设）:
//   **有人应门**——申请推得到人（批二·出站）+ 回复即审批（批三·入站）。
//
// ⚠ 下面四件（`buildPairNotice` / `parsePairReply` / `resolvePairTarget`）**都不触网、不碰 electron**，
//   只由 `TerminalDb` 读库（或压根不读）⇒ rr 直引跑真实现（承本文件既有纪律）。
// ⚠ **`pair_code` 不是凭据**：它在通知与回执里出现，只因它是**给人核对**的那一样
//   （门外的人只该看见"足以核对它是谁"的那样，不多一样）——凭据仍只经 `pairStatus` 轮询**直发终端**。
// ══════════════════════════════════════════════════════════════════════════════

/**
 * 配对申请的**人话通知**（纯函数——rr 直引断言，承 `device-registry.ts` 零依赖范式）。
 *
 * 为什么文案里**同时给核对码与两条完整命令**：用户在 IM 里点不到"同意"按钮，只能**回一句话**；
 * 这句回话要能被 `parsePairReply` 认出来，就得**照抄**这里的形状（维特根斯坦·意义即用法：
 * 意义即用法——文案若与解析器各说各话，用户照做即失败，那是本仓「说明书与机器各说各话」的老病）。
 */
export function buildPairNotice(o: {
  name: string;
  pairCode: string;
  source?: TerminalSource;
  /**
   * 这台终端**获准后会拿到**的能力类目。配对申请本身只报名字（`POST {name}`），
   * 故缺省＝IM 批准实际授予的那一组（`DEFAULT_TERMINAL_CAPABILITIES`）——文案与实际闸**同源**，
   * 不写"它能做什么"的猜测。
   */
  capabilities?: readonly string[];
  /**
   * zx_20261201_1 S1：端自报的形制（有则写进通知——"它是什么"是核对的一部分）。
   * ⚠ 收窄到 `TerminalKind`：文案只认词表里的七格（表外值在归一那一步已落 `other`），
   *   这里若留 `string`，`describeEndKind` 就得再防御一次（判据两处 ⇒ 迟早漂移）。
   */
  kind?: TerminalKind | null;
  /** zx_20261201_1 S1：端自报的通道（缺省按形制缺省）。 */
  channels?: readonly EndChannel[];
}): string {
  // zx_20261023_5 批四：来路如实写在通知里——"工蚁先看见它"与"它自己敲门"是两种情形。
  // zx_20261106_3 B7：`discovery` = 按通用 agent card 探测到（可能是手工填的地址，不冒充"局域网"）。
  // zx_20261201_1 S1：`batch` = 桌面一次性签发（用户自己点的，不是门外来客）。
  const origin = o.source === 'lan'
    ? '（来自局域网发现）'
    : o.source === 'discovery'
      ? '（来自 A2A 地址发现）'
      : o.source === 'batch'
        ? '（桌面批量签发）'
        : '';
  // zx_20261201_1 S1：形制一行——"眼镜（看得见 / 能说能听 / 有屏）"；`other` 只写"其它端"。
  const kindText = o.kind === undefined || o.kind === null
    ? ''
    : `形制：${describeEndKind(o.kind, o.channels ?? [])}。`;
  // zx_20261029_2 M4：能力类目从**白名单的标签表**派生（不手抄一份），空/表外值一律不计。
  const caps: ExternalCapability[] = (o.capabilities ?? DEFAULT_TERMINAL_CAPABILITIES)
    .filter(isExternalCapability);
  const capText = caps.length
    ? `获准后将授予能力：${caps.map((c) => EXTERNAL_CAPABILITY_LABEL[c]).join('、')}。`
    : '获准后不授予任何能力（仅配对）。';
  return `🤖 有终端请求接入工蚁：「${o.name}」${origin}（核对码 ${o.pairCode}）。${kindText}${capText}批准后可在「协同面板」页撤销。回复「同意接入 ${o.pairCode}」允许，回复「拒绝接入 ${o.pairCode}」拒绝。`;
}

/** 用户 IM 回复解析结果的形状（`code:null` = 没带核对码，靠"当前只有一条待批"来定；见 `resolvePairTarget`）。 */
export interface PairReply {
  kind: 'approve' | 'reject';
  code: string | null;
}

// 两条**整句锚定**的谓词：必须含「接入」二字（否则 `null`——**绝不能**吃掉任务审批的裸「同意」/「是」）。
// 尾部容错标点，允许用户手打句号/感叹号；中段 `\s*` 容忍手机输入法多打的空格。
const PAIR_APPROVE_RE = /^\s*(同意|允许|接受|通过)\s*接入\s*(\d{6})?\s*[!！。.]*\s*$/;
const PAIR_REJECT_RE = /^\s*(拒绝|不许|不接受)\s*接入\s*(\d{6})?\s*[!！。.]*\s*$/;

/**
 * 用户 IM 回复 → 配对审批意图；**不是配对回复**（含裸「同意」「是」）→ `null`。
 *
 * 「不预设」（庄子·齐物论）：本函数**只**认「(同意|拒绝) 接入 [码]」这一种句式，不猜用户还可能是别的意思。
 * 尤其**不含「接入」二字的一律 `null`**——那些仍归任务审批路（`core/im/options.ts` 的 `matchApprovalReply`），
 * 两路语义不混（反证标本见 rr P-2）。
 */
export function parsePairReply(text: string): PairReply | null {
  const t = String(text ?? '');
  const a = t.match(PAIR_APPROVE_RE);
  if (a) return { kind: 'approve', code: a[2] ?? null };
  const r = t.match(PAIR_REJECT_RE);
  if (r) return { kind: 'reject', code: r[2] ?? null };
  return null;
}

/** `resolvePairTarget` 的三态：定到唯一一条 / 多条待批**列候选不猜** / 无待批申请。 */
export type PairTargetResult =
  | { kind: 'ok'; pending: PendingTerminalPublic }
  | { kind: 'ambiguous'; pendings: PendingTerminalPublic[] }
  | { kind: 'none' };

/**
 * 把一条回复**定到**具体是哪张待批申请（庄子·不预设 / 承 `resolveDeviceByName` 歧义列候选不猜）。
 *
 * - **带码**：在待批列表里**恰一条**码相符 ⇒ `ok`；无相符（含码打错、申请已被别处批掉）⇒ `none`——**不猜**。
 * - **无码**：待批恰一条 ⇒ `ok`；**≥2 条** ⇒ `ambiguous`（**列候选，不批**——免得"同意接入"落在错的那台上）；
 *   `0` 条 ⇒ `none`。
 */
export function resolvePairTarget(db: TerminalDb, code: string | null): PairTargetResult {
  const pendings = listPendingTerminals(db);
  if (code) {
    const hits = pendings.filter((p) => p.pair_code === code);
    return hits.length === 1 ? { kind: 'ok', pending: hits[0] } : { kind: 'none' };
  }
  if (pendings.length === 1) return { kind: 'ok', pending: pendings[0] };
  if (pendings.length >= 2) return { kind: 'ambiguous', pendings };
  return { kind: 'none' };
}
