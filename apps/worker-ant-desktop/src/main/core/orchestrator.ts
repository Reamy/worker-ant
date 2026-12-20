/**
 * zx_20261011_4 M3（道德经·知止 / 维特根斯坦·意义即使用）: 跨机**编排**的左半场——把本机**跑不过来**的就绪
 *   子任务**真派出去**（接手 `planOffloads` 的决策，落成一次真动作）。
 *
 * 病根（`plans/improve/zx_20261011_4.md` §1 N1）：派活的**发送侧**此前只有人手点（「派活」卡 IPC）；
 *   引擎**从不自动派**——本机并发占满时，溢出待办只会干等，网络里闲着的他机永远接不到活。
 *   批一让了位（已外派的不抢跑）、批二能收回（远端回传收口），却**没人真派** ⇒ 两头通了，中间那口气没吹。
 *
 * 知止缺省（承 `planOffloads`）：**只有本机自己跑不过来时才外派**——mode 未开、本机还有空位、
 *   或没有在线可派对端，一律**不外派**（不自足者不外派，不惊扰既有行为）。
 *
 * ⚠ 本模块**不触网、不引 electron**：`io`/`emit`/`listPeers`/`readyTasks`/`teamRefusal`/`now` 皆可注入
 *   （真机装配在 `main/index.ts`；回归喂假）——故受控回归可不出网直跑真逻辑（同 `node-dispatcher.ts` 纪律）。
 * ⚠ **永不抛**：本拍的各种"不做"（未开/未入网/被档位拦/无对端/派发失败）装进 `note` 如实回报，由调用方
 *   （心跳拍）自行决定下一步——**不做**也要说得出理由，不静默。
 * ⚠ 状态载体**不新增**：外派标记仍写 `context_json` 三键（`node-orchestrate` 一处真源），本地任务**仍 `pending`**。
 */
import type Database from 'better-sqlite3';
import { createLogger } from './logger.js';
import { dispatchNodeRequest, type DispatchIo, type DispatchEventSink, type DispatchResult } from './node-dispatcher.js';
import {
  markRemoteAssigned,
  normalizeOrchestrateMode,
  planOffloads,
  readOrchestrateMode,
  remoteAttemptsOf,
  type OrchestrateDb,
  type OrchestrateMode,
} from './node-orchestrate.js';
import { collectNodeEnv, isNodeEnrolled } from './node-heartbeat.js';
import { ensureNodeIdentity, readNodeSetting, NODE_SETTING_KEYS, type NodeSettingDb } from './node-identity.js';
import { fetchNodes, listDispatchablePeers, type NodeLedger } from './node-list.js';
import { projectScanVerdict, resolveMachineConcurrencyLimit, resolveProjectConcurrency } from './task-accounting.js';
import { teamFeatureRefusal, type TeamFeature } from './team-gate.js';
import { resolveLicenseTier, type LicenseSettingDb } from './license.js';
import { isNodeCardCategory, isNodeRole, type AnsNode, type NodeCardCategory } from '@worker-ant/shared-types';
import { routeCategoryForTask } from './task-routing.js';
import { collectUpstreamSummaries, taskParentDispatchBlock } from './collab-dispatch.js';
import {
  buildDispatchPolicy,
  projectHasNodePolicy,
  toWireDispatchPolicy,
  type ProjectDispatchPolicy,
  type ProjectNodePolicyDb,
} from './project-node-policy.js';
import { isProjectDispatchMode, readProjectDispatchModeRaw, resolveProjectDispatchMode } from './project-dispatch-mode.js';
import {
  PEER_COOLDOWN_MS,
  freeRatioOfStatus,
  planCapabilityDispatch,
  peerProfileOf,
  resourceProfileOfStatus,
  type CapabilityReadyTask,
} from './capability-dispatch.js';
import { nodeReliabilityOf } from './node-cluster.js';
import { listNodeDispatchRecords, type DispatchLogDb } from './node-dispatch-log.js';
import { deriveNodeCategories } from './node-card.js';
import { listDevices, type DeviceDb } from './device-registry.js';
import { peerCapabilitySummary } from './capability-vocabulary.js';
import type { NodeMatchProfile, NodeResources } from './node-match.js';
import { requirementsForTask } from './task-capability.js';
import { deriveClassRunning, type ClassRunning } from './node-class-load.js';
import { listPositions, type PositionDb } from './positions.js';

const logger = createLogger('orchestrator');

/** Team 档能力项——多机协同（与协同面板/派活卡同一格）。 */
const ORCHESTRATE_FEATURE: TeamFeature = 'multi_node';

export interface OrchestrateDriveDeps {
  /** 注入 IO（缺省懒建真实现 `makeAnsDispatchIo(db)`，经 `dispatchNodeRequest` 内的解析）。 */
  io?: DispatchIo;
  /** 注入事件出口（缺省懒取 `eventBus.emit`）。 */
  emit?: DispatchEventSink;
  /** 取本机此刻**可派**对端（真机＝`fetchNodes` + `listDispatchablePeers`；回归喂假）。 */
  listPeers?: (nowMs: number) => Promise<AnsNode[]>;
  /**
   * 取某项目**就绪**任务行——**必给**（真源＝`TaskScheduler.getReadyTasks`：依赖满足 ∧ 未外派 ∧ `pending`）。
   *   ⚠ 不由本模块自写一份 SQL：排序/就绪判据都在那处，这两边一漂，外派的顺序就与本地拉起的不一致。
   */
  readyTasks: (projectId: string) => Array<Record<string, unknown>>;
  /** Team 软闸（缺省＝`teamFeatureRefusal(db,'multi_node')`）。返回串即如实拒因；`null` 即放行。 */
  teamRefusal?: () => string | null;
  /** `now` 注入（回归不依赖墙钟；缺省 `Date.now`）。 */
  now?: () => number;
  /** 每拍外派上限覆盖（缺省 `ORCHESTRATE_OVERFLOW_PER_TICK`）。 */
  maxPerTick?: number;
  /** zx_20261220_3 S3：注入本机最近环境快照（真机＝心跳 latestEnv，避免同拍二次采样 CPU）；缺省回落旧采集。 */
  localEnvOf?: () => Record<string, unknown> | null;
  /**
   * 能力模式的对端冷却表（peerNodeId → 冷却截止 epoch ms）。缺省用模块内的一张表——
   *   回归可注入，免得一跑就把上一次失败留下的冷却带进来。
   */
  cooldownUntil?: Map<string, number>;
  /**
   * zx_20261108_1 B1：本机资源画像的取盘目录（磁盘余量按此卷算）。缺省 `process.cwd()`
   *   （旧口径）；真机由启动接线传入真实数据目录，使"本机扛不扛得住"与心跳报的是同一块盘。
   */
  dataDir?: string;
}

/**
 * 能力模式的**失败冷却**：同一对端派发失败后 30 分钟内不再派（防 ping-pong）。
 * 进程内即可——它约束的是"正在跑的这一轮协同"，不要求跨重启延续。
 */
const defaultCapabilityCooldown = new Map<string, number>();

/** 一拍驱动的结局（供 rr 正面断言与日志）。 */
export interface OrchestrateDriveResult {
  /** 本拍读到的编排模式。 */
  mode: OrchestrateMode;
  /** 本机此刻**可派**对端数（N3 预查的读数；未走到预查时为 0）。 */
  peers: number;
  /** 本拍**真的写齐三键**的外派件数（派发出去了但归属没写上 ⇒ 不计）。 */
  offloaded: number;
  /**
   * zx_20261104_3 M1：本拍因父任务状态（失败/归档/完成/缺失）而**没外派**的件数。
   * 与"无溢出"分开记账——父任务接不住结果，不是"本机没有溢出"。
   */
  blockedByParent: number;
  /** **没外派**的如实理由（`''`＝本拍确实派了、或本拍无事可派）；非空即"为什么没派"。 */
  note: string;
}

/** 缺省取对端：本机可派台账（`fetchNodes` 失败时如实回空——不编一份假台账）。 */
/**
 * 本机用户权重（B10a）：设置里的 `node.weight`（`nodes:update` 已把 ANS 收窄后的值镜像进来）。
 * 未设/坏值 ⇒ **1.0**（zx_20261129_3 A4 同尺：与 ANS 列默认 `weight REAL DEFAULT 1.0` 一致；
 *   旧实现回退 5，等于本机凭"没设置"就比已注册的默认权重高五倍——两把尺）。
 * **显式 0 保留**——它表示"不参与协同"，由 `matchNode` 硬否决。
 */
export function readLocalWeight(db: Database.Database): number {
  try {
    const raw = readNodeSetting(db as unknown as NodeSettingDb, NODE_SETTING_KEYS.weight);
    if (raw == null || raw.trim() === '') return 1;
    const n = Number(raw);
    return Number.isFinite(n) ? n : 1;
  } catch {
    return 1;
  }
}

async function defaultListPeers(db: Database.Database, nowMs: number): Promise<AnsNode[]> {
  const localNodeId = ensureNodeIdentity(db as unknown as NodeSettingDb).id;
  const ledger = await fetchNodes(db, localNodeId);
  return listDispatchablePeers(ledger, nowMs);
}

/**
 * 本拍该扫哪些项目——**与调度器同一尺**（`projectScanVerdict`）：被暂停/完成/归档的项目不参与外派，
 *   否则"本机不跑的项目"反而被推给他机，静默越权（承 `zx_20260930 M11-7` 的同一判据）。
 */
function listScannableProjects(
  db: Database.Database,
  now: Date,
): Array<{ id: string; contextJson: string | null }> {
  try {
    const rows = db.prepare('SELECT id, status, context_json FROM wa_projects').all() as Array<{
      id: string;
      status: string;
      context_json: string | null;
    }>;
    return rows
      .filter((r) => {
        try {
          return projectScanVerdict(r, now).scan;
        } catch {
          return false;
        }
      })
      .map((r) => ({ id: r.id, contextJson: r.context_json }));
  } catch {
    return [];
  }
}

/**
 * 子任务的**外派载荷**（真机上 B 端据 `payload.prompt` 建任务，见 `node-request-runner`）。
 *   取**标题 + 描述**拼成的"这件事是什么"；验收标准**另存一栏**（不混进 prompt——B 端要能分辨
 *   "要做什么"与"做到什么算数"，混成一句就分不开了）。
 *   全空（无标题无描述）⇒ 退回 `taskId`（不编一句摘要冒充"派来的内容"）。
 */
function taskDispatchPayload(db: Database.Database, taskId: string): Record<string, unknown> {
  const row = readTaskForDispatch(db, taskId);
  const prompt = [row?.title ?? '', row?.description ?? ''].map((s) => String(s).trim()).filter(Boolean).join('\n\n');
  const acceptance = String(row?.acceptance_criteria ?? '').trim();
  // zx_20261023_5 批一：溢出派发同样带上上游摘要（就绪件可能已有满足的前置）——
  //   远端靠它知道"前置做完了什么"，不靠一条跨机 DAG。
  const upstream = collectUpstreamSummaries(db, taskId);
  return {
    prompt: prompt || taskId,
    ...(acceptance ? { acceptance_criteria: acceptance } : {}),
    ...(upstream.length > 0 ? { upstream } : {}),
  };
}

/** 读外派所需的三个字段（载荷与类目同一次取数——不各查一遍，免得两处看到不同的行）。 */
function readTaskForDispatch(
  db: Database.Database,
  taskId: string,
): { title?: string | null; description?: string | null; acceptance_criteria?: string | null } | undefined {
  try {
    return db
      .prepare('SELECT title, description, acceptance_criteria FROM wa_tasks WHERE id = ?')
      .get(taskId) as { title?: string | null; description?: string | null; acceptance_criteria?: string | null } | undefined;
  } catch {
    return undefined;
  }
}

/**
 * 本件按**任务形态**该派给哪类节点；`null` = 不确定/对话形态 ⇒ 不外派（本地跑）。
 * 类目判据在 `task-routing.ts` 一处，本函数只做"读行 → 问它"。
 */
function taskRouteCategory(db: Database.Database, taskId: string): NodeCardCategory | null {
  const row = readTaskForDispatch(db, taskId);
  return routeCategoryForTask(row?.title, row?.description);
}

/**
 * 一拍编排：**本机跑不过来**的就绪子任务，逐个派给网络里的他机。
 *
 * 前置闸（任一不过 ⇒ 直接返回，`note` 说明是哪一道）：
 *   ① `mode !== 'auto'`（缺省 `off`，不惊扰既有行为）；
 *   ② 本机未入网（没有身份就没有读回凭据，派出去也收不回）；
 *   ③ Team 软闸未开（多机协同属团队版能力）。
 * 预查（N3）：本机可派对端为空 ⇒ 不外派（免得造一张**永远没人接**的悬空单）。
 * 逐个外派：`planOffloads` 挑出溢出件 → **按任务形态取类目**（`task-routing`；判不出/对话形态 ⇒
 *   留本地跑，不硬派）→ `dispatchNodeRequest`（`requireTarget: true`：无合格对端即 409、不落悬空单）
 *   → `ok` 且知去向 ⇒ 写齐三键；`!ok`（角色不许/无目标/提交失败）⇒ **不外派**、本地跑（如实记日志，不假装派了）。
 *
 * ⚠ **永不抛**：整拍包在 try 内，异常退化成"本拍不派"并存 `note`。
 */
export async function driveOrchestration(
  db: Database.Database,
  deps: OrchestrateDriveDeps,
): Promise<OrchestrateDriveResult> {
  const odb = db as unknown as OrchestrateDb;
  const mode = (() => {
    try {
      return readOrchestrateMode(odb);
    } catch {
      return 'off' as OrchestrateMode;
    }
  })();

  const globalResolved = normalizeOrchestrateMode(mode);
  const nowMs = deps.now ? deps.now() : Date.now();
  const projects = listScannableProjects(db, new Date(nowMs));

  // 项目显式模式 > 全局缺省：只要任一项目显式开了外派（overflow/capability），
  //   即使全局缺省是 `off` 也要继续；否则全局 `off` 就是一拍都不扫（用户的总闸）。
  const hasProjectIntent = projects.some((p) => {
    const m = readProjectDispatchModeRaw(p.contextJson);
    return isProjectDispatchMode(m) && m !== 'off';
  });
  if (globalResolved === 'off' && !hasProjectIntent) {
    return { mode, peers: 0, offloaded: 0, blockedByParent: 0, note: `mode=${mode}（未开外派）` };
  }

  try {
    if (!isNodeEnrolled(db as unknown as NodeSettingDb)) return { mode, peers: 0, offloaded: 0, blockedByParent: 0, note: 'not-enrolled' };

    const refusal = deps.teamRefusal
      ? deps.teamRefusal()
      : teamFeatureRefusal(db as unknown as LicenseSettingDb, ORCHESTRATE_FEATURE);
    if (refusal) return { mode, peers: 0, offloaded: 0, blockedByParent: 0, note: `team-gate: ${refusal}` };

    // zx_20261124_1「准·常」：许可档位必须与**本拍注入的时刻**同源。
    //   旧实现另取 `new Date()` ⇒ 回归夹具把试用起算点写死在某日后，随着真实日期推移会
    //   在「试用期满 14 天」那一刻无端变红（判据依赖真实墙钟）。生产 `deps.now` 缺省即 `Date.now`，
    //   故行为不变；回归则与 `NOW` 同尺。
    const tier = resolveLicenseTier(db as unknown as LicenseSettingDb, { now: new Date(nowMs) });

    let peers: AnsNode[];
    try {
      peers = deps.listPeers ? await deps.listPeers(nowMs) : await defaultListPeers(db, nowMs);
    } catch (e) {
      return { mode, peers: 0, offloaded: 0, blockedByParent: 0, note: `list-peers-failed: ${(e as Error)?.message || String(e)}` };
    }
    // N3 预查：没有可派的他机就不外派——派出去也没人接，只会留一张悬空单（知止）。
    if (peers.length === 0) return { mode, peers: 0, offloaded: 0, blockedByParent: 0, note: 'no-dispatchable-peer' };

    // 能力画像/可靠性台账**按需**构建：只在真有项目解析为 capability 时才读设备与出站台账——
    //   溢出模式不碰这些表（缺表不该让整拍溢出外派连带失败）。一拍只建一次，各项目共用。
    const localNodeId = ensureNodeIdentity(db as unknown as NodeSettingDb).id;
    const cooldown = deps.cooldownUntil ?? defaultCapabilityCooldown;
    interface CapabilityContext {
      peerProfiles: NodeMatchProfile[];
      categories: NodeMatchProfile['categories'];
      intents: string[];
      deviceClasses: NodeMatchProfile['deviceClasses'];
      /** 本机资源面（与心跳/对端同一 `resourceProfileOfStatus` 派生）；采集失败 ⇒ `null`（中性）。 */
      localResources: NodeResources | null;
      /**
       * zx_20261126_2 A1：本机余力——与对端**同一把尺**（`freeRatioOfStatus`，分母 `machine_limit`）。
       *   `null` = 快照读不到（未知按中性 0.5）。**不再**用项目并发槽 `available/limit` 参与跨机比较：
       *   项目槽与机器槽是两个分母，拿它们比强弱会把"本机闲着"说成"本机更能干"。
       */
      localFreeRatio: number | null;
      /** B5：本机六类目在跑数；读不到 ⇒ `null`（未知，不加不减）。 */
      classRunning: ClassRunning | null;
      /** B5：本机机器并发上限（与执行闸同源）；取不到 ⇒ `null`。 */
      machineLimit: number | null;
      /** B5：本机已启用岗位 id（与心跳卡同源）；读不到 ⇒ 空数组（不假装有岗位）。 */
      positionIds: string[];
    }
    let capCtx: CapabilityContext | null | undefined;
    const capabilityContext = (): CapabilityContext | null => {
      if (capCtx !== undefined) return capCtx;
      try {
        let records: ReturnType<typeof listNodeDispatchRecords> = [];
        try {
          records = listNodeDispatchRecords(db as unknown as DispatchLogDb, 200);
        } catch { /* 台账不可读 ⇒ 可靠性未知（按中性计分），不因此拒派 */ }
        const localSummary = peerCapabilitySummary(listDevices(db as unknown as DeviceDb));
        // B1：本机资源面与对端**同引** `resourceProfileOfStatus`；采集失败 ⇒ 中性（不装空闲、也不拒派）。
        // zx_20261126_2 A1：同一份快照再取**余力**——`freeRatioOfStatus` 读的正是快照里的
        //   `free_slots/machine_limit/running_tasks`，与对端心跳走同一个函数、同一个分母。
        const localEnv = (() => {
          try {
            const injected = deps.localEnvOf?.();
            if (injected) return injected;
            return collectNodeEnv(db as unknown as NodeSettingDb, deps.dataDir ? { dataDir: deps.dataDir } : {});
          } catch (e) {
            logger.warn({ err: e }, '本机资源画像采集失败，按未知中性计');
            return null;
          }
        })();
        const localResources = localEnv
          ? resourceProfileOfStatus(localEnv as unknown as Record<string, unknown>)
          : null;
        const localFreeRatio = localEnv
          ? freeRatioOfStatus(localEnv as unknown as Record<string, unknown>)
          : null;
        // B5：本机侧与对端**同一套口径**——类目在跑数（同三态）、机器上限（同执行闸）、岗位公示（同卡）。
        //   任一项取不到就留 null/空（未知），不编一个像真的值。
        const machineLimit = (() => {
          try { return resolveMachineConcurrencyLimit(db).limit; } catch { return null; }
        })();
        const positionIds = (() => {
          try {
            return listPositions(db as unknown as PositionDb).filter((p) => p.enabled).map((p) => p.id);
          } catch { return []; }
        })();
        capCtx = {
          peerProfiles: peers.map((n) => peerProfileOf(n, nowMs, nodeReliabilityOf(records, n.node_id))),
          categories: deriveNodeCategories(db as unknown as DeviceDb),
          intents: localSummary.intents.map((i) => i.id),
          deviceClasses: localSummary.device_categories.map((d) => d.class),
          localResources,
          localFreeRatio,
          classRunning: deriveClassRunning(db),
          machineLimit,
          positionIds,
        };
      } catch (e) {
        logger.warn({ err: e }, '能力画像构建失败，本拍能力模式不派（溢出模式不受影响）');
        capCtx = null;
      }
      return capCtx;
    };

    let offloaded = 0;
    let offered = 0;
    let blockedByParent = 0;
    /** 真正尝试派出的件数（过了决策器/溢出挑选）——与"选中但不可路由"分开记账。 */
    let attempted = 0;
    /** 本拍是否至少进过一次能力模式（用于"没有合适的对端"的如实归因）。 */
    let sawCapability = false;
    /** 能力画像建不起来（设备/出站台账不可读）而跳过的项目数——如实记账，不混成"无溢出"。 */
    let capabilityFailed = 0;

    for (const project of projects) {
      let running: number;
      let available: number;
      let limit: number;
      try {
        ({ running, available, limit } = resolveProjectConcurrency(db, project.id));
      } catch {
        continue;
      }
      let ready: Array<Record<string, unknown>>;
      try {
        ready = deps.readyTasks(project.id);
      } catch (e) {
        logger.warn({ err: e, projectId: project.id }, '取就绪任务失败，本项目本拍不外派');
        continue;
      }

      const projectTargeted = projectHasNodePolicy(db as unknown as ProjectNodePolicyDb, project.id);
      const resolution = resolveProjectDispatchMode({
        projectMode: readProjectDispatchModeRaw(project.contextJson),
        globalMode: mode,
        tier,
        enrolled: true,
        onlinePeers: peers.length,
        hasDivision: projectTargeted,
      });
      if (resolution.mode === 'off') {
        logger.debug({ projectId: project.id, reason: resolution.reason }, '本项目本拍不外派');
        continue;
      }

      // zx_20261110_1 B3：项目登记了分工 ⇒ 溢出路与能力路都带同一份 policy（候选收窄 + 权重倍率），
      //   与建单路 `buildDispatchPolicy` 同一把尺。读不到/无分工 ⇒ `null`（退回既有全局池，不把活卡在本机）。
      const ledgerForPolicy: NodeLedger = { nodes: peers, localNodeId };
      const policyCache = new Map<NodeCardCategory, ProjectDispatchPolicy | null>();
      const policyOf = (category: NodeCardCategory): ProjectDispatchPolicy | null => {
        if (!projectTargeted) return null;
        const cached = policyCache.get(category);
        if (cached !== undefined) return cached;
        let policy: ProjectDispatchPolicy | null = null;
        try {
          policy = buildDispatchPolicy(db as unknown as ProjectNodePolicyDb, project.id, category, ledgerForPolicy, nowMs);
        } catch (e) {
          logger.warn({ projectId: project.id, category, err: (e as Error)?.message }, '项目分工读取失败，退回按全局池派发');
          policy = null;
        }
        policyCache.set(category, policy);
        return policy;
      };

      if (resolution.mode === 'overflow') {
        const taskIds = planOffloads({
          ready,
          localOccupied: running,
          available,
          // zx_20261115_1 M4：传**项目解析后的有效模式**，不是全局模式。
          //   病根：全局 `off`/`capability` + 项目显式 `overflow` 时，外层已按 `resolution.mode`
          //   判到 overflow，内层却拿全局模式归一成非 overflow ⇒ 恒返回空，项目级设置等于没设。
          mode: resolution.mode,
          ...(deps.maxPerTick !== undefined ? { maxPerTick: deps.maxPerTick } : {}),
        });
        offered += taskIds.length;

        for (const taskId of taskIds) {
          // zx_20261104_3 M1：父任务接不住结果（失败/归档/完成/行缺失）⇒ 不外派。
          //   与建单路径同一判据（`parentDispatchBlock`）；暂停等待态照常放行。
          const parentBlock = taskParentDispatchBlock(db, taskId);
          if (parentBlock) {
            blockedByParent++;
            logger.info({ taskId, reason: parentBlock }, '父任务状态不允许外派，本件留本地');
            continue;
          }
          // 类目按**任务形态**取（真源 `task-routing`）；判不出/对话形态 ⇒ 留本地跑，不猜一个类目硬派。
          const category = taskRouteCategory(db, taskId);
          if (!category) {
            logger.info({ taskId }, '任务形态不可路由，本件不外派（本地跑）');
            continue;
          }
          attempted++;
          const policy = policyOf(category);
          let r: DispatchResult;
          try {
            r = await dispatchNodeRequest(
              db,
              {
                category,
                payload: taskDispatchPayload(db, taskId),
                requireTarget: true,
                ...(policy ? { policy: toWireDispatchPolicy(policy) } : {}),
              },
              { ...(deps.io !== undefined ? { io: deps.io } : {}), ...(deps.emit !== undefined ? { emit: deps.emit } : {}) },
            );
          } catch (e) {
            logger.warn({ err: e, taskId }, '外派调用异常，本件不外派（本地跑）');
            continue;
          }
          // `!ok` ⇒ 不外派、本地跑（如实）：角色不许 / 未入网 / 提交失败——都不假装派了。
          if (!r.ok || !r.targetNodeId) {
            logger.info({ taskId, note: r.note }, '外派未成，本件留给本地调度器');
            continue;
          }
          // zx_20261104_3 M2：把 ANS 的择机快照一起落 context（任务详情可答"为什么派给它"）。
          if (markRemoteAssigned(db, taskId, { nodeId: r.targetNodeId, requestId: r.requestId }, undefined, { category, selection: r.selection })) {
            offloaded++;
            logger.info({ taskId, nodeId: r.targetNodeId, requestId: r.requestId }, '子任务已外派他机');
          } else {
            // 派发出去了却写不上归属（任务行没了/写失败）⇒ 本地不认领，如实告警（不静默：可能重复执行）。
            logger.warn({ taskId, requestId: r.requestId }, '外派已提交但他机归属写失败，本地仍待办（可能重复执行）');
          }
        }
        continue;
      }

      // ===== capability：能力优先（不看本机有没有空位，只看谁更匹配）=====
      const cap = capabilityContext();
      if (!cap) { capabilityFailed++; continue; }
      sawCapability = true;
      // B10a：本机权重取用户设置（`nodes:update` 修改本机时已镜像进 settings），
      //   不再硬编码 5——否则用户把本机权重调低/设为 0 对派发毫无影响（说了点不到）。
      //   未设/坏值回落 5（中性）；显式 0 保留为"不参与协同"。
      const localRole = (() => {
        try {
          const raw = readNodeSetting(db as unknown as NodeSettingDb, NODE_SETTING_KEYS.role);
          return isNodeRole(raw) ? raw : 'worker';
        } catch { return 'worker'; }
      })();
      const localProfile: NodeMatchProfile = {
        nodeId: localNodeId,
        isLocal: true,
        online: true,
        categories: cap.categories,
        intents: cap.intents,
        deviceClasses: cap.deviceClasses,
        freeRatio: cap.localFreeRatio,
        role: localRole,
        weight: readLocalWeight(db),
        reliability: null,
        // B1：本机资源面取自**同一份**采集快照（与心跳同源）；采集失败才为 null（中性 0.5）。
        resources: cap.localResources,
        // B5：本机也走同一套岗位加成/类目压力——否则"本机有岗位、对端没有"时本机反被低估。
        positions: cap.positionIds,
        classRunning: cap.classRunning,
        machineLimit: cap.machineLimit,
      };
      const attempts = new Map<string, number>();
      const capabilityReady: CapabilityReadyTask[] = [];
      for (const row of ready) {
        const id = typeof row.id === 'string' ? row.id : '';
        if (!id) continue;
        attempts.set(id, remoteAttemptsOf(row.context_json as string | Buffer | null | undefined).length);
        capabilityReady.push({
          id,
          ...(typeof row.title === 'string' ? { title: row.title } : {}),
          requirements: requirementsForTask({
            title: row.title,
            description: row.description,
            contextJson: row.context_json as string | null | undefined,
            // B5：任务点名岗位（`wa_tasks.position_id`，就绪行来自 `SELECT *` 故在场）。
            positionId: row.position_id,
          }),
        });
      }
      // zx_20261110_1 B3：项目有分工 ⇒ 候选池先按 policy 收窄（取本拍涉及类目的并集），再进能力决策器；
      //   无分工/策略全读失败 ⇒ 全局池（fail-open，不把活卡死在本机）。
      const capabilityPeers = (() => {
        if (!projectTargeted) return cap.peerProfiles;
        const categorySet = new Set<NodeCardCategory>();
        for (const t of capabilityReady) {
          for (const c of t.requirements.categories) if (isNodeCardCategory(c)) categorySet.add(c);
        }
        const policies = [...categorySet].map((c) => policyOf(c)).filter((p): p is ProjectDispatchPolicy => p !== null);
        if (policies.length === 0) return cap.peerProfiles;
        const allowed = new Set<string>();
        for (const p of policies) for (const id of p.candidateNodeIds) allowed.add(id);
        return cap.peerProfiles.filter((pp) => allowed.has(pp.nodeId));
      })();
      const decisions = planCapabilityDispatch({
        mode: resolution.mode,
        ready: capabilityReady,
        local: localProfile,
        peers: capabilityPeers,
        attempts,
        cooldownUntil: cooldown,
        now: nowMs,
        // zx_20261220_3 S3：项目分工权重倍率进入能力模式评分（按类目取 policy）。
        weightScaleFor: (nodeId, category) => policyOf(category)?.weightScale[nodeId],
        ...(deps.maxPerTick !== undefined ? { maxPerTick: deps.maxPerTick } : {}),
      });
      offered += decisions.length;

      for (const d of decisions) {
        const parentBlock = taskParentDispatchBlock(db, d.taskId);
        if (parentBlock) {
          blockedByParent++;
          logger.info({ taskId: d.taskId, reason: parentBlock }, '父任务状态不允许外派，本件留本地');
          continue;
        }
        attempted++;
        const policy = policyOf(d.category);
        let r: DispatchResult;
        try {
          r = await dispatchNodeRequest(
            db,
            {
              category: d.category,
              payload: taskDispatchPayload(db, d.taskId),
              targetNodeId: d.peerNodeId,
              requireTarget: true,
              ...(policy ? { policy: toWireDispatchPolicy(policy) } : {}),
            },
            { ...(deps.io !== undefined ? { io: deps.io } : {}), ...(deps.emit !== undefined ? { emit: deps.emit } : {}) },
          );
        } catch (e) {
          cooldown.set(d.peerNodeId, nowMs + PEER_COOLDOWN_MS);
          logger.warn({ err: e, taskId: d.taskId, nodeId: d.peerNodeId }, '能力派发调用异常，本件不外派（本地跑）');
          continue;
        }
        if (!r.ok || !r.targetNodeId) {
          cooldown.set(d.peerNodeId, nowMs + PEER_COOLDOWN_MS);
          logger.info({ taskId: d.taskId, nodeId: d.peerNodeId, note: r.note }, '能力派发未成，该对端进入冷却');
          continue;
        }
        cooldown.delete(d.peerNodeId);
        // 派发理由随尝试账落 context（`remote_attempts[].reason`）：任务详情可答"为何改派/为何选它"。
        if (markRemoteAssigned(
          db,
          d.taskId,
          { nodeId: r.targetNodeId, requestId: r.requestId },
          undefined,
          { category: d.category, reason: d.reason, selection: r.selection, ...(d.remotePositionReported ? { positionId: d.positionId, positionMissing: d.remotePositionMissing } : {}) },
        )) {
          offloaded++;
          logger.info({ taskId: d.taskId, nodeId: r.targetNodeId, requestId: r.requestId, reason: d.reason }, '子任务已按能力优先外派');
        } else {
          logger.warn({ taskId: d.taskId, requestId: r.requestId }, '能力派发已提交但他机归属写失败，本地仍待办（可能重复执行）');
        }
      }
    }

    // 四种"没派成"分开说：父任务接不住（不该派）/ 无溢出（没事可派）/ 形态不可路由（不该派、留本机）/
    //   真尝试了却没成。父任务拦下不能混成 `no-overflow`——那会让用户以为"本机没有溢出"。
    const note = offloaded > 0
      ? ''
      : attempted > 0
        ? `offload-failed (${attempted})`
        : blockedByParent > 0
          ? `parent-blocked (${blockedByParent})`
          : offered > 0
            ? `unrouted (${offered})`
            : sawCapability
              ? 'capability-no-fit'
              : capabilityFailed > 0
                ? `capability-context-failed (${capabilityFailed})`
                : 'no-overflow';
    return { mode, peers: peers.length, offloaded, blockedByParent, note };
  } catch (e) {
    logger.warn({ err: e }, '编排驱动异常，本拍不外派');
    return { mode, peers: 0, offloaded: 0, blockedByParent: 0, note: `drive-failed: ${(e as Error)?.message || String(e)}` };
  }
}
