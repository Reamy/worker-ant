import { app, ipcMain, BrowserWindow } from 'electron';
import type Database from 'better-sqlite3';
import crypto from 'node:crypto';
// zx_20261118_1 「回」：完成态回看文件变更的**唯一取数面**（只读事件日志，不新增存储）。
import { collectFileChangeEvents } from '../core/file-change-log.js';
import { runAllInvariants, repairInvariant } from '../core/architectural-invariants.js';
import { getToolFrequencyStats, getFailureClusters } from '../core/observability.js';
import { eventBus } from '../core/event-bus.js';
import type { MemoryManager, MemoryEntry } from '../core/memory-manager.js';
import { projectQualityStats, buildPlanMilestoneLine } from '../core/project-analytics.js';
import { resolveTaskMilestoneLink, backfillDescendantSchemeRef, milestoneTokenRegex, resolvePlanDocRows, isTopLevelPlanDocPath, resolveExistingMilestoneImpl } from '../core/task-accounting.js';
import { backfillPlanMilestones } from '../core/plan-milestone-backfill.js';
// zx_20261205_3「见」：里程碑置状态唯一写实现（保留未传的 implementedBy；零变更报 NOT_FOUND）。
import { setMilestoneStatus } from '../core/milestone-set.js';
// zx_20261202_7 S1：方案里程碑 → 实施任务简报（只读抽取；渲染层「新建实施任务」用）。
import { buildPlanMilestoneBrief, buildPlanMilestoneFallback, pickBestMilestoneBrief, type PlanMilestoneBrief } from '../core/plan-milestone-brief.js';
// zx_20261214_1 B10（M13）：实施建单前幂等补齐方案文档的「里程碑编号」声明（纯函数，见 plan-doc-lint）。
import { ensureMilestoneDeclaration } from '../core/plan-doc-lint.js';
import { filterPickerRows } from '../core/task-picker.js';
import { imChannelEnabledSql } from '../core/im/im-channel-status.js';
// zx_20260914 M2-3①(罗尔斯·同一把尺): doc 探针判据的**唯一实现**（方案原文称之为"第三份手抄"，
//   实测为两处内联拷贝 :52/:176）——本文件改为引用，不再自带副本。
// zx_20260930 M4-1(管子·度量衡): 进一层——**谓词的组合方式**（退休 + 探针 + 归属）也收敛到
//   共享真源，本文件两处读点各自只声明"要哪个范围"，不再手拼 WHERE。
import { countDeliverables, deliverableScopeSql } from '../core/deliverable-lifecycle.js';
// zx_20260920_1 M7: 本文件有 3 处「新建记忆」的 INSERT（GUI 偏好页）+ 1 处降权，刻度统一取自真源。
import { MEM_IMPORTANCE_DEFAULT } from '../core/memory-constants.js';
// zx_20260930 M8: 删除改**落墓碑**（缘由词表 + 写入语句形状 + 读取谓词同出该模块）。
import { MEM_DELETE_REASONS, MEM_LIVE_SQL } from '../core/memory-lifecycle.js';
// zx_20261129_3 B2/B3「我」：用户偏好的第三记忆中心（身份解析 + 独立表读写/候选）。
import { resolveOwnerUserId, rememberDefaultOwner } from '../core/user-identity.js';
import {
  listUserPreferences,
  createUserPreference,
  updateUserPreference,
  retireUserPreference,
  normalizePreferenceContent,
  type UserPreferenceRow,
} from '../core/user-preferences-store.js';
import { learnPreferenceCandidates } from '../core/preference-learn.js';
import { ignoreHabit, ignoredHabitsFor } from '../core/preference-habits-ignore.js';
// zx_20261012_1 批一（M29）: 记忆子系统失败计数快照上屏（如实排障口径；**不新增 GUI 卡片**）。
import { memoryFailureSnapshot } from '../core/memory-failure.js';
// zx_20261018_3 批一: 记忆注入账的读者（`source='memory'` 的明细行 + 主动引用分账）。
import { injectionRoi, memoryInjectionStats, listTaskInjectedMemories, memoryFeedbackEffect } from '../core/memory-injection-stats.js';
// zx_20261206_1 S15「回执（shadow）」：只记录不生效——写独立表 + 只读计数，本文件只做 IPC 转发。
import { recordMemoryFeedback, memoryFeedbackStats } from '../core/memory-feedback.js';
// zx_20261108_1 B4「忆」: 记忆列表服务端筛选 / 单条详情 / 人工写口 / 容量，**实现全在 core**
//   （本文件顶层 import electron ⇒ 受控回归跑不起来；此处只转发，且回归与面板同引那一份）。
import { listMemories, memoryCapacity, memoryDetail, mutateMemory, type MemoryListFilter, type MemoryMutation } from '../core/memory-admin.js';
// zx_20260924_1 M6（F7）: 自省两本账的读取面——审查报表与自愈日志此前只写不读，现由诊断页消费。
import { readLatestSimplificationReport } from '../core/simplification-audit.js';
import { readRecentHealingLogs, logHealthTransitions, logInvariantTransitions } from '../core/self-healing-monitor.js';
// zx_20261022_2 批二: 「卡住」计数须对两种时刻写法用同一把尺（ISO 行此前恒不命中）。
import { utcSql } from '../core/sql-time.js';
// zx_20261016_3 批四（M34）：自产提案的人工闸。**核心零依赖**（只 import better-sqlite3/crypto）
//   ⇒ 判断逻辑全在 core，本层只转发——面板与回归同引那一份（第二落点会漂）。
import { listProposals, decideProposal, PROPOSAL_DECISIONS, verifyAppliedProposal, markUnverifiedIfNoVerifyCmds } from '../core/self-evolve.js';
// zx_20261208_4 S4「效能上屏 + 退役终态」：判定与写口全在 core，本层只转发（本文件顶层 import electron，
//   受控回归跑不起来）。退役的判据/证据/人闸见 `self-evolve-retire.ts`（零 electron，rr 可直跑）。
import { isRetiredStatus, retireProposal, scanRetireCandidates, undoRetire } from '../core/self-evolve-retire.js';
import { impactSummary, proposalImpact } from '../core/self-evolve-impact.js';
// zx_20261222_2 S2：待决提案的最近一次预验证段（解析 apply_result，不新建表、不写库）。
import { parseLatestPreverify } from '../core/self-evolve-preverify.js';
// zx_20261128_2 B3c：回归门真 runner（零 electron；repo root 由本文件传入）。
import { runVerifyCmds } from '../core/self-evolve-verify-runner.js';
// zx_20261122_1 M1「省·账」：模型实绩的只读出口（本文件只做壳；聚合在 core）。
import { collectModelPerformance, collectNodeModelPerformance } from '../core/model-performance.js';
// zx_20261124_1「准·常」：模型配置建议——读台账 / 手动扫码 / 接受后落地。
import {
  applyModelAdvice,
  decideAdviceRecord,
  readAdvisories,
  runModelAdvisorScan,
  type AdviceClient,
} from '../core/model-advisor.js';
import { readBoolSetting, readBoolSettingDefaultOff } from '../core/settings-bool.js';
// zx_20261121_3 M4「见·首」：提案决定后发瞬态线（待办中心/铃铛随之刷新）。
import { emitKnowledgeChanged, emitModelAdvisorChanged } from '../core/refresh-events.js';
// zx_20261125_1 批5「知·我」：项目/岗位/用户三视角只读知识总账 + 用户习惯建议（实现全在 core）。
import { knowledgeLedger, type LedgerScope } from '../core/knowledge-ledger.js';
// zx_20261130_2 S3（M3 · 批三）「迁」：三中心迁移**只读**候选视图（写一律走既有入口）。
import { buildMigrationCandidates } from '../core/knowledge-migration.js';
import { habitSuggestions } from '../core/user-habits.js';
// zx_20261123_1「创·限」：通用 settings:set 若写入创始人模式键，须即时刷新判据（防绕过专用写口）。
import { FOUNDER_MODE_SETTING_KEY, refreshFounderMode } from '../core/founder-mode.js';
// zx_20260930 M14-3（观卦·观国之光）：真健康自检。此前 `admin:health` 只数行数、用
//   `runningTasks > 0` **猜**一个 status——名字叫健康检查、看的却是业务量。
import { runHealthCheck, type HealthReport } from '../core/health-check.js';
import { findRepoRoot } from '../core/ans-supervisor.js';
// zx_20261204_11 A「放」：首屏预检所需的**本机生效口径**（与引擎同一份读口；renderer 不另抄派生规则）。
import { resolvePrecheckLimits } from '../core/precheck-limits.js';
import { readEngineBuildInfo } from '../core/engine-build-info.js';
// zx_20260930 M9: 到 ANS 的签名请求**唯一出路**（三个认证头在此一处构造）。
import { ansSignedRequest, resolveAnsCreds } from '../core/ans-signed-request.js';
// zx_20261022_3 批四: 密钥类设置的**唯一词表**——读口脱敏 / 写口挡回 / 广播脱敏 / 已配置状态同引一份。
import { isSecretMaskValue, isSecretSettingKey, redactedSettingValue, SECRET_SETTING_KEYS } from '../core/secret-settings.js';
// zx_20261023_5 批三: 密钥键的写口改走**加密落库**（`enc:v1:`）；后端不可用即拒，绝不退回明文。
import { writeSecret } from '../core/device-secrets.js';
// zx_20261121_1 M3「属·见」：项目技能提升为全局（显式动作；冲突即拒）。
import { promoteProjectSkillToGlobal } from '../core/project-skills.js';
import { queryLocalSkills } from '../core/local-skills-query.js';
import { querySkillUsageStats, querySkillFunnel } from '../core/skill-usage-stats.js';
import { recordAudit } from '../core/audit-log.js';
// zx_20261104_3 M5「联」: 渠道配置写入闸——归属哪档就在哪档写，清空永远允许。
import { channelSettingRefusal, channelSettingTier } from '../core/device-channel.js';
import { resolveProGate } from '../core/pro-gate.js';
import { resolveTeamGate } from '../core/team-gate.js';
import type { DeviceDb } from '../core/device-registry.js';
import fsSync from 'node:fs';

/**
 * 健康自检里 ANS 探针要打的路径——**受保护**（ANS 侧挂在 `hmacAuth` 下的 `/api/v1/models`）。
 *
 * 刻意**不**打 `/api/v1/health`：那个是公开路由（`ans-server/src/index.ts` 的 `healthRoutes()`），
 * 走它只证明"有人在这个端口上监听"，**证明不了三个认证头还认得**——而"恒 401"恰恰是本轮 M9
 * 花大力气治的那条病。健康检查若用一个测不出身份的路，就是把"路通不通"again 当成"身份对不对"。
 *
 * 常量落**在本文件（发起那一跳的地方）**不在 `core/health-check.ts`：`health-check.ts` 只认
 * 一份 `probeAns` 形参、并不认识任何 URL；把路径写在那儿就成了"一个从不发请求的文件里躺着一个
 * ANS 端点串"，在 `/api/v1/` 完备性扫面上会被当成**漏头**（那条扫描的规矩是：带 `/api/v1/` 串的
 * 文件必须落在签名路上，而签名路上的判据是"这个文件真的发签名请求"）。本文件正是那一跳。
 */
export const ANS_HEALTH_PROBE_PATH = '/api/v1/models';

/** `admin:health` 的外部世界注入（全部可选：不传就如实标"无法判定"，不猜）。 */
export interface AdminHealthDeps {
  /** `cron_heartbeat.json` 的绝对路径——由 `main/index.ts` 注入（本层不解析 dataDir）。 */
  heartbeatFile?: string;
  /** 进程内调度器的惰性取用（`initAdminIpc` 执行时它**尚未构造**，故传 thunk）。 */
  getScheduler?: () => { isRunning(): boolean; lastTickAt(): number } | null;
  /** 磁盘水位要在哪个卷上量。 */
  dataDir?: string;
  /**
   * zx_20261124_1：模型配置建议落地用的 ANS 客户端（惰性取用）。
   * 由 `main/index.ts` 传入 `ipc-handlers.getAnsClient` 的缓存；不传 ⇒ 接受建议时报「未就绪」，不静默。
   */
  getAnsClient?: () => Promise<AdviceClient>;
}

export function initAdminIpc(db: Database.Database, healthDeps: AdminHealthDeps = {}): void {
  // zx_20261125_3 B2「陈」：当前进程是否早于源码/产物（dev 下可判定；打包版如实 unknown）。
  ipcMain.handle('engine:buildInfo', async () => {
    try {
      const repoRoot = app.isPackaged ? null : findRepoRoot(__dirname);
      return { data: readEngineBuildInfo({ repoRoot, processStartedAtMs: Date.now() - process.uptime() * 1000 }) };
    } catch (err) {
      return { error: { code: 'INTERNAL', message: (err as Error).message } };
    }
  });
  // zx_20260904_7 白屏排查：renderer 渲染错误上报落库（ErrorBoundary + 全局 error/unhandledrejection）
  ipcMain.handle('diag:renderError', async (_event, payload: { url?: string; message?: string; stack?: string }) => {
    try {
      db.exec('CREATE TABLE IF NOT EXISTS wa_renderer_errors (id TEXT PRIMARY KEY, occurred_at TEXT, url TEXT, message TEXT, stack TEXT)');
      const id = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
      db.prepare('INSERT INTO wa_renderer_errors (id, occurred_at, url, message, stack) VALUES (?, datetime(\'now\'), ?, ?, ?)')
        .run(id, String(payload?.url || ''), String(payload?.message || '').slice(0, 1000), String(payload?.stack || '').slice(0, 6000));
      return { data: { ok: true } };
    } catch { return { data: { ok: false } }; }
  });
  // zx_20261224_1 性能：健康报告短缓存（15s）+ 交互档 quick_check；避免每次总览刷新在主线程跑 2s 全量 integrity_check。
  let healthReportCache: { at: number; report: HealthReport } | null = null;
  let healthReportInflight: Promise<HealthReport> | null = null;
  const HEALTH_REPORT_TTL_MS = 15_000;
  const getHealthReport = (): Promise<HealthReport> => {
    const nowMs = Date.now();
    if (healthReportCache && nowMs - healthReportCache.at < HEALTH_REPORT_TTL_MS) return Promise.resolve(healthReportCache.report);
    if (healthReportInflight) return healthReportInflight;
    const p = runHealthCheck({
      db,
      dbCheckMode: 'quick',
      probeAns: async () => {
        const r = await ansSignedRequest(resolveAnsCreds(db), ANS_HEALTH_PROBE_PATH, { timeoutMs: 3000, retries: 0 });
        return { ok: r.ok, status: r.status, detail: r.detail };
      },
      scheduler: healthDeps.getScheduler ? healthDeps.getScheduler() : null,
      heartbeatFile: healthDeps.heartbeatFile ?? null,
      readTextFile: (p: string) => fsSync.readFileSync(p, 'utf8'),
      diskFree: healthDeps.dataDir
        ? () => {
            const s = fsSync.statfsSync(healthDeps.dataDir as string);
            return { total: Number(s.blocks) * Number(s.bsize), free: Number(s.bavail) * Number(s.bsize) };
          }
        : null,
    }).then((r) => {
      healthReportCache = { at: Date.now(), report: r };
      return r;
    }).finally(() => { healthReportInflight = null; });
    healthReportInflight = p;
    return p;
  };
  ipcMain.handle('admin:health', async () => {
    try {
      // zx_20260930 M14-3: **真**健康自检（五面 × 三态 × 一句依据）。
      //   ① ANS：真发一次**受保护**请求（`/api/v1/models` 在 hmacAuth 下）——不是打公开的
      //      `/api/v1/health`，那只能证明"端口有人听"，证明不了三个认证头还认得（M9 的病）。
      //   ② DB：交互档 `PRAGMA quick_check(1)` + 九张必要表在场（全量 integrity_check 见健康报告缓存/离线；真库全量 ~2s）。
      //   ③ 调度器：进程内脉冲优先（`getScheduler`），拿不到才回落 `cron_heartbeat.json`（30 分钟阈值）。
      //   ④ IM：读 `wa_im_channels`，口径引 `imChannelEnabledSql()` 真源。
      //   ⑤ 资源：堆水位 + 磁盘剩余占比（`fs.statfs`）。
      const report: HealthReport = await getHealthReport();

      // zx_20261002 M12-3：五面状态**留档**（值变才写一条）——此前只有当下快照，"病是否变多变少"
      //   无从长期累计。写口是 `self-healing-monitor.logHealthTransitions`（本层顶层 import electron，
      //   受控回归跑不起来 ⇒ SQL 不写在这里）。
      logHealthTransitions(db, report.items);

      // 既有计数字段**保留**（概览卡在用）；`status` 改由真报告派生，不再按业务量猜。
      const projects = db.prepare('SELECT COUNT(*) as c FROM wa_projects').get() as { c: number };
      const tasks = db.prepare('SELECT COUNT(*) as c FROM wa_tasks').get() as { c: number };
      const runningTasks = db.prepare("SELECT COUNT(*) as c FROM wa_tasks WHERE status IN ('executing','running')").get() as { c: number };
      // M6：口径＝「启用中」（非用户停用），与通知目标解析 / ask_user / 启动恢复集**同源**
      // （真源见 core/im/im-channel-status.ts）。degraded/error/pending 也是"在用但不健康"，仍计入。
      const enabled = db.prepare(`SELECT COUNT(*) as c FROM wa_im_channels WHERE ${imChannelEnabledSql()}`).get() as { c: number };

      return { data: {
        status: report.level,
        report,
        projects: projects.c,
        tasks: tasks.c,
        runningTasks: runningTasks.c,
        enabledChannels: enabled.c,
        uptime: process.uptime(),
      }};
    } catch (err) {
      return { error: { code: 'INTERNAL', message: (err as Error).message } };
    }
  });

  // zx_20261127_10 RSI-5：记分卡（只读派生，五格；未采集写 null，绝不写 0）
  ipcMain.handle('metrics:scorecard', async () => {
    try {
      const { computeScorecard } = await import('../core/scorecard.js');
      return { data: computeScorecard(db) };
    } catch (err) { return { error: { code: 'INTERNAL', message: (err as Error).message } }; }
  });

  // zx_20261204_4 S4「省」：折叠的全量实绩账 + 最近一次 A/B 结论。
  //   两段各自 try：一段读不到不拖垮另一段（读不到 ≠ 0）。
  ipcMain.handle('metrics:toolFold', async () => {
    const out: Record<string, unknown> = {};
    try {
      const { toolFoldImpact } = await import('../core/tool-fold-impact.js');
      out.impact = toolFoldImpact(db as unknown as { prepare(sql: string): { all(...a: unknown[]): unknown[] } });
    } catch (err) {
      out.impactError = (err as Error).message;
    }
    try {
      const { readToolFoldAbSummary } = await import('../core/tool-fold-ab-summary.js');
      out.ab = readToolFoldAbSummary(healthDeps.dataDir);
    } catch (err) {
      out.abError = (err as Error).message;
    }
    return { data: out };
  });

  ipcMain.handle('admin:stats', async () => {
    try {
      const totalTokens = db.prepare('SELECT COALESCE(SUM(token_count), 0) as total FROM wa_task_conversations').get() as { total: number };
      // zx_20260930 M8: 「记忆总数」= **活着的**记忆数（不含墓碑）。
      //   不排除则用户删了记忆而总数不变——正是本轮要治的名实不符（删了却像没删）。
      const totalMemories = db.prepare(`SELECT COUNT(*) as c FROM wa_memories WHERE ${MEM_LIVE_SQL}`).get() as { c: number };
      // zx_20260906 批3 (3e): 软退休(重试旧成果)不计入产出物总量
      // zx_20260906_1 3c: 临时脚本(doc 探针)不计入总量
      // zx_20260914 M2-3①(罗尔斯·同一把尺 / 维特根斯坦·家族相似): 探针判据**改引真源 `docNotProbe()`**。
      //   此前是本文件内联拷贝的第三份谓词(且只判 file_path，file_path 为空即放行)——与
      //   project.ipc 的 `COALESCE(file_path, name)` 口径**不同尺**，同一份成果两处计数会分叉。
      //   引真源后两处**逐字同源**；file_path 为空的行改按 name 判(这正是"同一把尺"的含义，非副作用)。
      // zx_20260930 M4-1: 全库总量 ⇒ 取数范围的**真源函数**（范围={} 即"全库、排除退休与探针"）。
      const totalDeliverables = countDeliverables(db);
      return { data: {
        totalTokens: totalTokens.total,
        totalMemories: totalMemories.c,
        totalDeliverables,
      }};
    } catch (err) {
      return { error: { code: 'INTERNAL', message: (err as Error).message } };
    }
  });

  ipcMain.handle('admin:users', async () => {
    try {
      const data = db.prepare('SELECT id, email, name, role, created_at FROM wa_users ORDER BY created_at DESC').all();
      return { data };
    } catch (err) {
      return { error: { code: 'INTERNAL', message: (err as Error).message } };
    }
  });

  // zx_20261108_1 B4: 服务端筛选（关键词/来源/时刻/项目/类型）+ 分页，**实现全在 `core/memory-admin.ts`**。
  //   此前关键词只在渲染层过滤「当前页 50 条」⇒ 全库第 51 条起永远搜不到；
  //   且 `total` 与列表虽已同源（zx_20260930 M8），新筛选维度不得再各自手拼 WHERE。
  //   兼容旧调用：返回仍含 `list`/`counts`/`total`，另给 `items` 别名与 `keywordMode`（fts/like/none）。
  ipcMain.handle('admin:memories', async (_event, input?: Partial<MemoryListFilter>) => {
    try {
      // zx_20260930 M8 纪律保留：**不点名类型 ⇒ 常规列表，不含墓碑**；点名 `type='deleted'` 即墓碑审计面。
      const result = listMemories(db, input ?? {});
      // B4 方案要求的兼容别名 `rows`（既有页面读 `list`，两处同源同一数组，不做第二份取数）。
      return { data: { ...result, rows: result.list } };
    } catch (err) {
      return { error: { code: 'INTERNAL', message: (err as Error).message } };
    }
  });

  // zx_20261108_1 B4: 单条详情——来源人话名 / 项目归属 / 注入历史与 ROI / 人工改账历史。
  ipcMain.handle('admin:memoryDetail', async (_event, id: string) => {
    try {
      const detail = memoryDetail(db, String(id ?? ''));
      if (!detail) return { error: { code: 'NOT_FOUND', message: '记忆不存在' } };
      return { data: detail };
    } catch (err) {
      return { error: { code: 'INTERNAL', message: (err as Error).message } };
    }
  });

  // zx_20261108_1 B4: 人工写口（新增/修订/遗忘）——一律写审计；失败用 `{ok:false,error}` 交流。
  ipcMain.handle('admin:memoryMutate', async (_event, input: MemoryMutation) => {
    try {
      const result = mutateMemory(db, input);
      if (!result.ok) return { error: { code: 'MUTATE_REJECTED', message: result.error } };
      return { data: result };
    } catch (err) {
      return { error: { code: 'INTERNAL', message: (err as Error).message } };
    }
  });

  // zx_20261108_1 B4: 容量与索引健康（只读；按类型/来源/项目 + FTS 健康 + 重复候选）。
  ipcMain.handle('admin:memoryCapacity', async () => {
    try {
      return { data: memoryCapacity(db) };
    } catch (err) {
      return { error: { code: 'INTERNAL', message: (err as Error).message } };
    }
  });

  // 项目健康报告
  ipcMain.handle('admin:projectHealth', async () => {
    try {
      const projects = db.prepare('SELECT * FROM wa_projects WHERE status != ?').all('archived') as Array<Record<string, unknown>>;
      const healths = projects.map((p: Record<string, unknown>) => {
        const tasks = db.prepare('SELECT status, COUNT(*) as cnt FROM wa_tasks WHERE project_id = ? GROUP BY status').all(p.id) as Array<{ status: string; cnt: number }>;
        const total = tasks.reduce((s, t) => s + t.cnt, 0);
        const completed = tasks.filter(t => t.status === 'completed').reduce((s, t) => s + t.cnt, 0);
        const failed = tasks.filter(t => t.status === 'failed').reduce((s, t) => s + t.cnt, 0);
        const score = total === 0 ? 100 : Math.round((completed / total) * 100);
        return { id: p.id, name: p.name, status: p.status, stale: (p.staleness as string) || 'healthy', taskTotal: total, taskCompleted: completed, taskFailed: failed, healthScore: score };
      });
      return { data: healths };
    } catch (err) { return { error: { code: 'INTERNAL', message: (err as Error).message } }; }
  });

  // 使用趋势（近 N 天日历序列补零，含 0 使用日，横轴等距）
  ipcMain.handle('admin:trend', async (_event, { days }: { days?: number }) => {
    try {
      const d = Math.max(1, Math.floor(days || 30));
      const rows = db.prepare(`
        WITH RECURSIVE cal(d) AS (
          SELECT date('now', '-' || (@days - 1) || ' days')
          UNION ALL SELECT date(d, '+1 day') FROM cal WHERE d < date('now')
        ), agg AS (
          SELECT date(created_at) AS d, COUNT(*) AS calls, COALESCE(SUM(token_count),0) AS tokens
          FROM wa_task_conversations
          WHERE created_at >= datetime('now', '-' || @days || ' days')
          GROUP BY date(created_at)
        )
        SELECT cal.d AS date, COALESCE(agg.calls,0) AS calls, COALESCE(agg.tokens,0) AS tokens
        FROM cal LEFT JOIN agg ON agg.d = cal.d
        ORDER BY cal.d ASC
      `).all({ days: d });
      return { data: rows };
    } catch (err) { return { error: { code: 'INTERNAL', message: (err as Error).message } }; }
  });

  // 系统日志
  ipcMain.handle('admin:logs', async (_event, { lines, level }: { lines?: number; level?: string }) => {
    try {
      const fs = await import('node:fs');
      const path = await import('node:path');
      // 日志目录与数据目录同源（打包版 cwd 是 `/`，不能再按 cwd 推）。
      const logDir = healthDeps.dataDir
        ? path.join(healthDeps.dataDir, 'logs')
        : path.resolve(process.cwd(), '../../data/logs');
      const logs: string[] = [];
      try {
        const files = fs.readdirSync(logDir).filter(f => f.endsWith('.log')).sort().reverse();
        const limit = lines || 200;
        for (const file of files) {
          if (logs.length >= limit) break;
          const content = fs.readFileSync(path.join(logDir, file), 'utf-8');
          const linesInFile = content.split('\n').filter(Boolean).reverse();
          for (const line of linesInFile) {
            if (logs.length >= limit) break;
            if (level && !line.includes(`"level":"${level}"`) && !line.includes(`"level":${level}`)) continue;
            logs.push(line);
          }
        }
      } catch { /* no logs */ }
      return { data: logs };
    } catch (err) { return { error: { code: 'INTERNAL', message: (err as Error).message } }; }
  });

  // 运维概览
  ipcMain.handle('admin:overview', async () => {
    try {
      const bottlenecks: Array<Record<string, unknown>> = [];
      const projects = db.prepare("SELECT id, name FROM wa_projects WHERE status = 'active'").all() as Array<{ id: string; name: string }>;
      for (const p of projects) {
        const failed = db.prepare("SELECT COUNT(*) as c FROM wa_tasks WHERE project_id = ? AND status = 'failed'").get(p.id) as { c: number };
        const stuck = db.prepare(`SELECT COUNT(*) as c FROM wa_tasks WHERE project_id = ? AND status IN ('executing','running') AND ${utcSql('updated_at')} < datetime('now','-30 minutes')`).get(p.id) as { c: number };
        if (failed.c > 0 || stuck.c > 0) bottlenecks.push({ projectId: p.id, projectName: p.name, failedTasks: failed.c, stuckTasks: stuck.c });
      }
      const recentTasks = db.prepare("SELECT t.title, t.status, t.updated_at, p.name as project_name FROM wa_tasks t JOIN wa_projects p ON t.project_id = p.id ORDER BY t.updated_at DESC LIMIT 30").all();
      const resourceSummary = projects.map(p => {
        const tokens = db.prepare("SELECT COALESCE(SUM(tc.token_count),0) as total FROM wa_task_conversations tc JOIN wa_tasks t ON tc.task_id = t.id WHERE t.project_id = ?").get(p.id) as { total: number };
        const taskCount = db.prepare("SELECT COUNT(*) as c FROM wa_tasks WHERE project_id = ?").get(p.id) as { c: number };
        return { projectId: p.id, projectName: p.name, totalTokens: tokens.total, taskCount: taskCount.c };
      });
      // 任务依赖 DAG（概览页）
      const projectDeps = projects.map(p => {
        const tasks = db.prepare("SELECT id, title, status, depends_on, parent_task_id, priority FROM wa_tasks WHERE project_id = ? AND status NOT IN ('completed','failed')").all(p.id) as Array<{ id: string; title: string; status: string; depends_on: string | null; parent_task_id: string | null; priority: number }>;
        return { projectId: p.id, projectName: p.name, tasks };
      });
      // zx_20260906 批3 (3d): 成果/M-里程碑/质量 聚合区数据——每活跃项目最近产出物(≤3，排除 retired)、方案里程碑 lean 行、质量均质
      const projectOutcomes = projects.map(p => {
        // zx_20260906_1 3c: 大盘"最近产出物"同样排除临时脚本探针，与统计口径一致
        // zx_20260914 M2-3①: 同上——本处是**第二个内联拷贝**(方案原文只点了 :52 一处，实测两处)，一并引真源。
        //   至此全仓 doc 探针判据只剩 `docNotProbe()` 一处实现，其余皆引用。
        // zx_20260930 M4-1: 范围声明改为共享真源（此处只声明"本项目、排除退休与探针"）。
        const rScope = deliverableScopeSql({ projectId: p.id });
        const recentDeliverables = db.prepare(`SELECT id, name, type, status, created_at FROM wa_deliverables WHERE ${rScope.sql} ORDER BY created_at DESC LIMIT 3`).all(...rScope.params) as Array<{ id: string; name: string; type: string; status: string; created_at: string }>;
        const q = projectQualityStats(db, p.id);
        // zx_20260906_1 3e: milestone 结构化(含 impl)——Dashboard 大盘 M 可点进落地任务（非纯文本）
        const milestoneList = db.prepare("SELECT m.milestone AS ms, m.status AS st, m.plan_task_id AS plan_id, m.implemented_by_task_id AS impl FROM wa_plan_milestones m JOIN wa_tasks pt ON pt.id = m.plan_task_id WHERE pt.project_id = ? ORDER BY m.milestone ASC").all(p.id) as Array<{ ms: string; st: string; plan_id: string; impl: string | null }>;
        return {
          projectId: p.id,
          projectName: p.name,
          recentDeliverables,
          milestoneLine: buildPlanMilestoneLine(db, p.id),
          milestoneList,
          quality: { count: q.count, avg: q.avg, low: q.low },
        };
      });
      return { data: { bottlenecks, recentTasks, resourceSummary, projectDeps, projectOutcomes } };
    } catch (err) { return { error: { code: 'INTERNAL', message: (err as Error).message } }; }
  });

  // A4 (2026-09-03): 「需我处理」聚合——等待你回复/决策 + 近24h 失败待处理
  interface ActionRow { id: string; project_id: string | null; project_name: string | null; title: string; status: string; updated_at: string; }
  ipcMain.handle('tasks:actionNeeded', async () => {
    try {
      const awaiting = db.prepare(`
        SELECT t.id, t.project_id, t.title, t.status, t.updated_at, p.name AS project_name
        FROM wa_tasks t JOIN wa_projects p ON p.id = t.project_id
        WHERE t.status = 'paused'
          AND EXISTS (SELECT 1 FROM wa_task_conversations c WHERE c.task_id = t.id AND c.role = 'system' AND c.content LIKE '[等待用户输入]%')
        ORDER BY t.updated_at DESC`).all() as unknown as ActionRow[];
      const failed = db.prepare(`
        SELECT t.id, t.project_id, t.title, t.status, t.updated_at, p.name AS project_name
        FROM wa_tasks t JOIN wa_projects p ON p.id = t.project_id
        WHERE t.status = 'failed' AND t.updated_at >= datetime('now', '-1 day')
        ORDER BY t.updated_at DESC`).all() as unknown as ActionRow[];
      type ActionItem = ActionRow & { kind: 'await_input' | 'failed'; reason: string };
      const items: ActionItem[] = [
        ...awaiting.map((r) => ({ ...r, kind: 'await_input' as const, reason: '等待你回复/决策' })),
        ...failed.map((r) => ({ ...r, kind: 'failed' as const, reason: '执行失败，待处理' })),
      ].sort((a, b) => String(b.updated_at).localeCompare(String(a.updated_at)));
      return { data: { items, count: items.length } };
    } catch (err) { return { error: { code: 'INTERNAL', message: (err as Error).message } }; }
  });

  // B2 (2026-09-03): 执行事件回放——从 wa_event_log 读回任务步骤/信号，刷新不丢
  ipcMain.handle('events:taskReplay', async (_event, taskId: string) => {
    try {
      const rows = db.prepare(
        "SELECT id, event_type, payload, occurred_at FROM wa_event_log WHERE aggregate_type = 'task' AND aggregate_id = ? ORDER BY id ASC"
      ).all(taskId) as Array<{ id: number; event_type: string; payload: string; occurred_at: string }>;
      const steps: Array<Record<string, unknown>> = [];
      const signals: Array<{ type: string; signalType?: string; level?: string; message: string; occurred_at: string }> = [];
      let stepNo = 0;
      for (const r of rows) {
        let p: Record<string, unknown> = {};
        try { p = JSON.parse(r.payload || '{}') as Record<string, unknown>; } catch { /* payload 非 JSON 跳过 */ }
        if (r.event_type === 'task.step_finished') {
          stepNo++;
          steps.push({
            type: 'task.step_finished',
            step: p.step ?? stepNo,
            text: (p.text as string) || '',
            toolCalls: (p.toolCalls as string) || undefined,
            tokens: p.tokens ?? p.token_delta,
            token_delta: p.token_delta,
            duration_ms: p.duration_ms,
            toolOk: p.toolOk,
          });
        } else if (r.event_type === 'task.goal_deviation' || r.event_type === 'task.execution_signal') {
          signals.push({
            type: r.event_type,
            signalType: (p.signalType as string) || undefined,
            level: (p.level as string) || undefined,
            message: (p.message as string) || (p.reason as string) || '',
            occurred_at: r.occurred_at,
          });
        }
      }
      // zx_20261118_1 「回」：同一次回放带上文件变更（与实时转发的 `{ type, ...payload }` 同形），
      //   完成/失败/暂停后再进详情页也能逐条看改动；取数面收在 core（本层只转发）。
      const fc = collectFileChangeEvents(db, taskId);
      return { data: { steps, signals, files: fc.items, fileTotal: fc.total } };
    } catch (err) { return { error: { code: 'INTERNAL', message: (err as Error).message } }; }
  });

  // C1 (2026-09-03): 项目自适应策略与调参历史可视（数据源 wa_projects.context_json，feedback-engine 写入）
  ipcMain.handle('project:strategy', async (_event, projectId: string) => {
    try {
      const p = db.prepare('SELECT context_json FROM wa_projects WHERE id = ?').get(projectId) as { context_json: string } | undefined;
      const ctx = JSON.parse(p?.context_json || '{}') as Record<string, unknown>;
      const ls = ctx.learned_strategy as { modelStrategy?: string; temperature?: number; maxSteps?: number } | undefined;
      return {
        data: {
          modelStrategy: ls?.modelStrategy || null,
          temperature: typeof ls?.temperature === 'number' ? ls.temperature : null,
          maxSteps: typeof ls?.maxSteps === 'number' ? ls.maxSteps : null,
          updatedAt: (ctx.learned_strategy_updatedAt as string) || null,
          adjustments: Array.isArray(ctx.strategy_adjustments) ? ctx.strategy_adjustments : [],
          history: ctx.strategy_history || {},
          toolUsage: ctx.tool_usage || {},
        },
      };
    } catch (err) { return { error: { code: 'INTERNAL', message: (err as Error).message } }; }
  });

  // D1 (2026-09-03): 瓶颈·主要矛盾接线（复用 getBottleneckSummary，按需重算返回主要矛盾+摘要）
  ipcMain.handle('project:bottleneck', async (_event, projectId: string) => {
    try {
      const { getBottleneckSummary } = await import('../core/bottleneck-analyzer.js');
      const { principalContradictions, summary } = getBottleneckSummary(db, projectId);
      const principals = principalContradictions.map((s) => {
        const row = db.prepare('SELECT title, status FROM wa_tasks WHERE id = ?').get(s.taskId) as { title: string; status: string } | undefined;
        return {
          taskId: s.taskId,
          title: row?.title || '',
          status: row?.status || '',
          blockingCount: s.blockingCount,
          resourceCriticality: s.resourceCriticality,
          timeSensitivity: s.timeSensitivity,
          dynamicPriority: s.dynamicPriority,
          isPrincipalContradiction: s.isPrincipalContradiction,
        };
      });
      return { data: { summary, principals, computedAt: new Date().toISOString() } };
    } catch (err) { return { error: { code: 'INTERNAL', message: (err as Error).message } }; }
  });

  // A1 (2026-09-03_1): 调度/队列只读状态看板（数据源 wa_jobs；只读无副作用）
  ipcMain.handle('scheduler:status', async () => {
    try {
      const countRows = db.prepare('SELECT status, COUNT(*) AS c FROM wa_jobs GROUP BY status').all() as Array<{ status: string; c: number }>;
      const counts: Record<string, number> = { pending: 0, running: 0, done: 0, failed: 0 };
      for (const r of countRows) { if (r.status in counts) counts[r.status] = r.c; }
      const running = db.prepare("SELECT type, started_at, created_at FROM wa_jobs WHERE status = 'running' ORDER BY created_at ASC LIMIT 20").all() as Array<{ type: string; started_at: string | null; created_at: string }>;
      const scheduled = db.prepare("SELECT type, scheduled_at FROM wa_jobs WHERE status = 'pending' AND scheduled_at IS NOT NULL ORDER BY scheduled_at ASC LIMIT 20").all() as Array<{ type: string; scheduled_at: string }>;
      const recent = db.prepare("SELECT type, status, error, created_at, completed_at FROM wa_jobs ORDER BY created_at DESC LIMIT 12").all() as Array<{ type: string; status: string; error: string | null; created_at: string; completed_at: string | null }>;
      return { data: { counts, running, scheduled, recent } };
    } catch (err) { return { error: { code: 'INTERNAL', message: (err as Error).message } }; }
  });

  // B1 (2026-09-03_1): 方案里程碑追踪——查询 + 手动更新（标记 doing/done + 落地任务）
  ipcMain.handle('plan:milestones', async (_event, { planTaskId }: { planTaskId: string }) => {
    try {
      // zx_20261204_10 S2/S4：落地任务的验收三态 + 收口原因（只读派生；不改 wa_plan_milestones 表结构）。
      //   `json_valid` 是真守卫：坏/空 context_json 不进 `json_extract`（后者遇坏 JSON 会抛、拖垮整条看板）。
      //   注释不上 SQL 行内——SQL 列名扫描器（O-1-e）会逐词扫，注释里的词会被误当列名。
      const rows = db.prepare(
        `SELECT pm.milestone, pm.status, pm.implemented_by_task_id, pm.updated_at, t.title AS implemented_title, t.status AS implementation_status,
                CASE WHEN pm.implemented_by_task_id = pm.plan_task_id THEN 1 ELSE 0 END AS implemented_is_plan,
                CASE WHEN json_valid(t.context_json) THEN json_extract(t.context_json, '$.acceptance_check.verified') END AS acceptance_verified,
                CASE WHEN json_valid(t.context_json) THEN json_extract(t.context_json, '$.acceptance_check.reason') END AS acceptance_reason,
                t.acceptance_criteria AS acceptance_criteria,
                CASE WHEN json_valid(t.context_json) THEN json_extract(t.context_json, '$.completion_quality.close_reason') END AS close_reason,
                CASE WHEN json_valid(t.context_json) THEN json_extract(t.context_json, '$.completion_quality.goal_achieved') END AS goal_achieved
           FROM wa_plan_milestones pm LEFT JOIN wa_tasks t ON t.id = pm.implemented_by_task_id
          WHERE pm.plan_task_id = ? ORDER BY pm.milestone ASC`
      ).all(planTaskId) as Array<{ milestone: string; status: string; implemented_by_task_id: string | null; updated_at: string; implemented_title: string | null; implementation_status: string | null; implemented_is_plan: number; acceptance_verified: number | null; acceptance_reason: string | null; acceptance_criteria: string | null; close_reason: string | null; goal_achieved: number | null }>;
      // zx_20261212_1 P1-e（A-F19，用户拍板「本板同名子任务任意状态算已建」）：对未登记实施者的行，只读解析
      //   本板同名实施子任务（任意状态），把 existing_impl_* 带出（不写库）⇒ 板子标「已建」、批量/单条不再给「开始实施」，防重复建单。
      const projId = (db.prepare('SELECT project_id FROM wa_tasks WHERE id = ?').get(planTaskId) as { project_id?: string } | undefined)?.project_id || '';
      const milestones = rows.map((r) => {
        if (String(r.implemented_by_task_id ?? '').trim() || !projId) return r;
        const ex = resolveExistingMilestoneImpl(db, projId, r.milestone, planTaskId);
        return ex ? { ...r, existing_impl_id: ex.id, existing_impl_title: ex.title, existing_impl_status: ex.status } : r;
      });
      return { data: { milestones } };
    } catch (err) { return { error: { code: 'INTERNAL', message: (err as Error).message } }; }
  });
  // zx_20261202_7 S1：从方案文档抽某里程碑的**实施简报**（标题/章节/验收草稿；只读，不写库）。
  //   渲染层「新建实施任务」先取它，再把 title/description/acceptance 交给既有 `task:create`。
  ipcMain.handle('plan:milestoneBrief', async (_event, { planTaskId, milestone }: { planTaskId: string; milestone: string }) => {
    try {
      const plan = db.prepare('SELECT id, project_id, title FROM wa_tasks WHERE id = ?').get(planTaskId) as
        { id: string; project_id?: string | null; title?: string | null } | undefined;
      if (!plan) return { error: { code: 'NOT_FOUND', message: '方案任务不存在' } };
      const ms = String(milestone ?? '').trim();
      if (!ms) return { error: { code: 'BAD_PARAMS', message: '里程碑号不能为空' } };
      const row = db.prepare('SELECT milestone FROM wa_plan_milestones WHERE plan_task_id = ? AND milestone = ?').get(planTaskId, ms);
      if (!row) return { error: { code: 'NOT_FOUND', message: `方案板没有里程碑 ${ms}` } };
      // zx_20261207_5 S1：实施简报要看**全家**方案文档——方案终稿常由规划子任务产出，方案任务自身
      //   只登记附录（真标本 53c24d9b：自有=补充.md，主方案在子任务名下）；只看自有 ⇒ 12 个里程碑
      //   全部抽不到、被「空判据」拒建。候选仍按章节最长取，主方案详设先于附录。
      const docs = resolvePlanDocRows(db, planTaskId, { includeDescendants: true }).filter((d) => !!d.file_path) as Array<{ file_path: string }>;
      let workingDir = '';
      try {
        workingDir = String((db.prepare('SELECT working_dir FROM wa_projects WHERE id = ?').get(plan.project_id) as { working_dir?: string } | undefined)?.working_dir || '');
      } catch { /* 项目目录读不到就回落绝对路径 */ }
      const fs = await import('node:fs');
      const path = await import('node:path');
      const relOf = (p: string): string => {
        if (!workingDir) return p;
        const r = path.relative(workingDir, p);
        return r && !r.startsWith('..') ? r : p;
      };
      const candidates: PlanMilestoneBrief[] = [];
      for (const d of docs) {
        try {
          const content = fs.readFileSync(d.file_path, 'utf-8');
          const brief = buildPlanMilestoneBrief({
            planTitle: String(plan.title ?? ''),
            milestone: ms,
            markdown: content,
            docPath: d.file_path,
            relDocPath: relOf(d.file_path),
          });
          if (brief) candidates.push(brief);
        } catch { /* 单文件读不到就跳过 */ }
      }
      if (candidates.length > 0) {
        // F6：候选裁决统一走纯函数——**判据可用者优先**，不再“只看章节最长”。
        //   旧口径会让一份更啰嗦但判据写法未识别的草稿遮住定稿 ⇒ 空判据拒建 ⇒ 依赖链整批跳过。
        // F6：判据可用者优先；同档内**顶层终稿**优先于子目录中间稿（如 zx_YYYYMMDD_N/ 草稿），
        //   避免把草稿里的“若定稿裁定…亦可”这类未决表述喂给实施任务。
        const picked = pickBestMilestoneBrief(candidates, { isPreferred: (c) => isTopLevelPlanDocPath(c.docPath) })!;
        // zx_20261214_1 B10（M13）：建单前一次性补齐声明行——实施任务不再在 finalize 时回改方案文档。
        try {
          const raw = fs.readFileSync(picked.docPath, 'utf-8');
          const ensured = ensureMilestoneDeclaration(raw);
          if (ensured.changed) fs.writeFileSync(picked.docPath, ensured.text, 'utf-8');
        } catch { /* 补声明失败不阻断建单；finalize 仍会如实提示 */ }
        // 诊断字段随回包给渲染层：取的是哪份文档、候选几份、判据来源、是否缺判据。
        //   失败时用户能直接看到“为什么这条建不出来”，不再只剩一句空判据。
        return {
          data: {
            ...picked,
            pickedDoc: relOf(picked.docPath),
            docCount: docs.length,
            candidateDocs: docs.map((d) => relOf(d.file_path)),
            missingAcceptance: !String(picked.acceptance ?? '').trim(),
          },
        };
      }
      const firstDoc = docs[0]?.file_path ? relOf(docs[0].file_path) : '';
      return {
        data: {
          ...buildPlanMilestoneFallback(String(plan.title ?? ''), ms, firstDoc),
          pickedDoc: firstDoc,
          docCount: docs.length,
          candidateDocs: docs.map((d) => relOf(d.file_path)),
          missingAcceptance: true,
        },
      };
    } catch (err) { return { error: { code: 'INTERNAL', message: (err as Error).message } }; }
  });
  ipcMain.handle('plan:milestoneSet', async (_event, opts: { planTaskId: string; milestone: string; status: 'pending' | 'doing' | 'done'; implementedByTaskId?: string; note?: string }) => {
    try {
      // zx_20261205_3 B3：未传 implementedByTaskId ⇒ 保留原值（手动改状态不再清空落地任务）；
      //   行不存在/零变更 ⇒ NOT_FOUND，不再假成功。
      const r = setMilestoneStatus(db as unknown as Parameters<typeof setMilestoneStatus>[0], opts);
      if (!r.ok) {
        return r.error === 'bad_status'
          ? { error: { code: 'BAD_PARAMS', message: 'status 仅支持 pending/doing/done' } }
          : { error: { code: 'NOT_FOUND', message: '里程碑行不存在' } };
      }
      // zx_20261205_3 B2：无验收账的手动同步要留痕（写进落地任务的 system 会话行）。
      if (opts.note && opts.implementedByTaskId) {
        try {
          db.prepare("INSERT INTO wa_task_conversations (id, task_id, role, content, token_count, created_at) VALUES (?, ?, 'system', ?, 0, datetime('now'))")
            .run(crypto.randomUUID(), opts.implementedByTaskId, `[里程碑同步] ${opts.milestone} → done（${opts.note}）`);
        } catch { /* 留痕失败不阻断同步 */ }
      }
      // zx_20260909 X2①(维特根斯坦·可判定 / 王阳明·知行合一): 里程碑落库后发真实事件——交付单/里程碑卡前端即刷
      // (此前前端虚构订阅 'milestone.done' 主进程从不 emit=死监听, 标 done 不刷新只能靠 task/file 事件兜底)
      try {
        const plan = db.prepare("SELECT project_id FROM wa_plan_milestones WHERE plan_task_id = ? AND milestone = ?").get(opts.planTaskId, opts.milestone) as { project_id?: string } | undefined;
        if (plan?.project_id) {
          eventBus.emit('project.milestone_changed', { projectId: plan.project_id, planTaskId: opts.planTaskId, milestone: opts.milestone, status: opts.status }).catch(() => {});
        }
      } catch { /* 里程碑事件发射失败不阻断 */ }
      return { data: { ok: true, changes: r.changes } };
    } catch (err) { return { error: { code: 'INTERNAL', message: (err as Error).message } }; }
  });

  // B1 (2026-09-04_1): 历史方案里程碑补登记/回填——读 doc 提取 M\d+ 登记，并把已完成实施任务(标题 M\d 前缀)关联回填 done
  ipcMain.handle('plan:backfill', async (_event, { planTaskId }: { planTaskId: string }) => {
    try {
      // zx_20261206_1 S19：扫描/登记/关联/对账抽到 `backfillPlanMilestones` 一处；
      //   GUI「重新扫描方案」与方案任务收口自动登板走**同一份**实现。
      const result = backfillPlanMilestones(db as unknown as Parameters<typeof backfillPlanMilestones>[0], planTaskId);
      if (!result) return { error: { code: 'NOT_FOUND', message: '方案任务不存在' } };
      return { data: result };
    } catch (err) { return { error: { code: 'INTERNAL', message: (err as Error).message } }; }
  });

  // B2 (2026-09-04_1): 某实施任务所属的方案里程碑
  // zx_20260910_2 M2b: 回退分支改走与引擎**同一份判据** task-accounting.resolveTaskMilestoneLink。
  // 此前就地两步 SQL 既不看 ctx.scheme_ref，也无歧义护栏——本项目内 9-10 块板持有同名 M 时一次返回全量，
  // 「族验收通过 → 同步方案里程碑」(TaskDetailPage) 据此逐行 plan:milestoneSet，把别的方案板的同名 M
  // 也置 done 并改写 implemented_by（跨板误标）。
  ipcMain.handle('plan:taskMilestones', async (_event, { taskId }: { taskId: string }) => {
    try {
      const t = db.prepare('SELECT id, title, project_id, parent_task_id, context_json FROM wa_tasks WHERE id = ?').get(taskId) as { id: string; title: string; project_id: string; parent_task_id: string | null; context_json: string | null } | undefined;
      if (!t) return { data: { milestones: [] } };
      // 本任务作为实施者落地的里程碑可有多条（实施锚父一次落地 M0-M8），优先全量呈现
      let rows = db.prepare("SELECT plan_task_id, milestone, status FROM wa_plan_milestones WHERE implemented_by_task_id = ?").all(taskId) as Array<Record<string, unknown>>;
      if (rows.length === 0) {
        const link = resolveTaskMilestoneLink(db, taskId, JSON.parse(t.context_json || '{}'));
        if (link) rows = db.prepare('SELECT plan_task_id, milestone, status FROM wa_plan_milestones WHERE plan_task_id = ? AND milestone = ?').all(link.plan_task_id, link.milestone) as Array<Record<string, unknown>>;
      }
      return { data: { milestones: rows } };
    } catch (err) { return { error: { code: 'INTERNAL', message: (err as Error).message } }; }
  });

  // zx_20260909 续跑(规划→独立实施模型): 关联方案 / 方案面板选落地任务 IPC
  // ① 项目内"方案(规划)任务"清单(持有 ≥1 方案里程碑者为候选方案)——供实施任务"关联方案"
  ipcMain.handle('plan:projectPlans', async (_event, { projectId }: { projectId: string }) => {
    try {
      const plans = db.prepare("SELECT t.id, t.title, t.status, COUNT(m.id) AS mc FROM wa_tasks t JOIN wa_plan_milestones m ON m.plan_task_id = t.id WHERE t.project_id = ? GROUP BY t.id ORDER BY t.updated_at DESC LIMIT 80").all(projectId) as Array<{ id: string; title: string; status: string; mc: number }>;
      return { data: { plans: plans.map((p) => ({ id: p.id, title: (p.title || '').slice(0, 60), status: p.status, milestoneCount: p.mc })) } };
    } catch (err) { return { error: { code: 'INTERNAL', message: (err as Error).message } }; }
  });
  // ② 为任务(实施锚父/单条实施)设置/清除"关联方案"(ctx.scheme_ref.plan_task_id)——子任务创建时继承; finalize/动工据此+标题 M 自动落地
  // zx_20260911_3 M3-1(赫布·同时激活即联结): 事后关联须**向下回填已存在的子树**——此前只写单个任务自身，E3 的 3 个
  // 持有者（6124c592/aac427c2/df334d91）其子树无一被激活，"牌子对不上树"在时间维度上依旧断。回填唯一收敛在
  // task-accounting.backfillDescendantSchemeRef（补缺式；解除仅清本 plan），不在 project.ipc 再写一份。
  ipcMain.handle('plan:linkPlan', async (_event, { taskId, planTaskId }: { taskId: string; planTaskId: string | null }) => {
    try {
      const t = db.prepare('SELECT context_json FROM wa_tasks WHERE id = ?').get(taskId) as { context_json?: string } | undefined;
      if (!t) return { error: { code: 'NOT_FOUND', message: '任务不存在' } };
      const prevPlanId = (() => { try { return (JSON.parse(t.context_json || '{}') as { scheme_ref?: { plan_task_id?: string } }).scheme_ref?.plan_task_id || null; } catch { return null; } })();
      if (planTaskId) {
        const pt = db.prepare('SELECT id FROM wa_tasks WHERE id = ?').get(planTaskId);
        if (!pt) return { error: { code: 'NOT_FOUND', message: '方案任务不存在' } };
        db.prepare("UPDATE wa_tasks SET context_json = json_set(COALESCE(context_json,'{}'), '$.scheme_ref', json(?)) WHERE id = ?").run(JSON.stringify({ plan_task_id: planTaskId }), taskId);
        const backfilled = backfillDescendantSchemeRef(db, taskId, { plan_task_id: planTaskId });
        return { data: { taskId, planTaskId, backfilled } };
      }
      const ctx = JSON.parse(t.context_json || '{}');
      delete ctx.scheme_ref;
      db.prepare('UPDATE wa_tasks SET context_json = ? WHERE id = ?').run(JSON.stringify(ctx), taskId);
      const cleared = backfillDescendantSchemeRef(db, taskId, null, prevPlanId || undefined);
      return { data: { taskId, planTaskId: null, backfilled: 0, cleared } };
    } catch (err) { return { error: { code: 'INTERNAL', message: (err as Error).message } }; }
  });
  // ③ 方案任务同项目任务清单(供方案面板"选落地任务", 任意同项目任务均可, 不限于子任务)
  ipcMain.handle('plan:projectTasks', async (_event, { planTaskId }: { planTaskId: string }) => {
    try {
      const pt = db.prepare('SELECT project_id FROM wa_tasks WHERE id = ?').get(planTaskId) as { project_id?: string } | undefined;
      if (!pt?.project_id) return { data: { tasks: [] } };
      const tasks = db.prepare("SELECT id, title, status FROM wa_tasks WHERE project_id = ? ORDER BY updated_at DESC LIMIT 300").all(pt.project_id) as Array<{ id: string; title: string; status: string }>;
      return { data: { tasks: tasks.map((t) => ({ id: t.id, title: (t.title || '').slice(0, 60), status: t.status })) } };
    } catch (err) { return { error: { code: 'INTERNAL', message: (err as Error).message } }; }
  });

  // ③' zx_20261203_4 S4：**统一任务选择器**只读数据口（落地任务 / 关联方案共用）。
  //   与 `plan:projectTasks` 的区别：带 parent_task_id（树）、短 ID 用于重名辨识、方案模式带里程碑数；
  //   q 搜索返回命中行 + 祖先（保证路径完整）；2000 上限，超限如实回 `truncated`。
  ipcMain.handle('plan:taskPicker', async (_event, { projectId, mode, q }: { projectId: string; mode?: 'landing' | 'plan'; q?: string }) => {
    try {
      const pid = String(projectId ?? '').trim();
      if (!pid) return { error: { code: 'BAD_REQUEST', message: '缺少项目 id' } };
      const m = mode === 'plan' ? 'plan' : 'landing';
      const needle = String(q ?? '').trim();
      const total = (db.prepare('SELECT COUNT(*) AS c FROM wa_tasks WHERE project_id = ?').get(pid) as { c: number }).c;
      interface PickerDbRow {
        id: string; title: string; status: string; parent_task_id: string | null;
        updated_at: string; source: string; milestone_count: number;
      }
      const baseSql = `SELECT t.id, COALESCE(t.title, '') AS title, t.status, t.parent_task_id, t.updated_at, t.source,
        (SELECT COUNT(*) FROM wa_plan_milestones pm WHERE pm.plan_task_id = t.id) AS milestone_count
        FROM wa_tasks t WHERE t.project_id = ?`;
      let rows: PickerDbRow[] = needle
        ? db.prepare(`${baseSql} AND (t.title LIKE ? OR t.id LIKE ?) ORDER BY t.updated_at DESC LIMIT 2000`).all(pid, `%${needle}%`, `${needle}%`) as PickerDbRow[]
        : db.prepare(`${baseSql} ORDER BY t.updated_at DESC LIMIT 2000`).all(pid) as PickerDbRow[];
      // 搜索只回命中行时，祖先不在结果里 ⇒ 按 parent_task_id 逐级补，最多 12 层（防环）。
      const byId = new Map(rows.map((r) => [r.id, r]));
      let guard = 0;
      while (guard++ < 12) {
        const missing = [...new Set(rows.map((r) => String(r.parent_task_id ?? '').trim()).filter((id) => id && !byId.has(id)))];
        if (missing.length === 0) break;
        const ph = missing.map(() => '?').join(',');
        const extra = db.prepare(`${baseSql} AND t.id IN (${ph})`).all(pid, ...missing) as PickerDbRow[];
        if (extra.length === 0) break;
        for (const r of extra) { rows.push(r); byId.set(r.id, r); }
      }
      // 先 q 命中+祖先，再按 plan 收口（顺序不可反；详见 task-picker.filterPickerRows 注释）。
      rows = filterPickerRows(rows, m, needle);
      return {
        data: {
          rows: rows.map((r) => ({
            id: r.id,
            title: (r.title || '').slice(0, 120),
            status: r.status,
            parent_task_id: r.parent_task_id ?? null,
            updated_at: r.updated_at,
            source: r.source || '',
            milestone_count: Number(r.milestone_count) || 0,
          })),
          total: Number(total) || 0,
          truncated: !needle && Number(total) > 2000,
        },
      };
    } catch (err) { return { error: { code: 'INTERNAL', message: (err as Error).message } }; }
  });

  // A1/A2/A3 (2026-09-03_2): 活动/事件中心——分页/筛选/人性化摘要/对象名（数据源 wa_event_log）
  const EVENT_LABEL: Record<string, string> = {
    'task.completed': '任务完成', 'task.failed': '任务失败', 'task.awaiting_input': '任务等待输入', 'task.acceptance_waived': '验收豁免', 'task.status_changed': '任务状态变更',
    'task.step_finished': '任务步骤', 'task.step_streaming': '流式(瞬态)', 'task.memory_injected': '记忆注入', 'task.goal_identified': '目标已识别',
    'task.goal_deviation': '目标偏离', 'task.execution_signal': '执行信号', 'task.estimated': '任务预估',
    'project.status_changed': '项目状态变更', 'deliverable.registered': '交付物注册', 'deliverable.status_changed': '交付物状态变更', 'file.created': '文件创建', 'file.updated': '文件更新', 'file.edited': '文件编辑',
  };
  const eventLabel = (t: string) => EVENT_LABEL[t] ?? t;
  const eventLevel = (t: string) => (t === 'task.failed' || t === 'file.edited' ? 'error' : (t === 'task.awaiting_input' || t === 'task.goal_deviation' ? 'warn' : 'info'));
  ipcMain.handle('events:feed', async (_event, opts?: { offset?: number; limit?: number; type?: string; aggregateType?: string; aggregateId?: string; sinceHours?: number; showNoisy?: boolean }) => {
    try {
      const limit = Math.min(Math.max(opts?.limit ?? 50, 1), 200);
      const offset = Math.max(opts?.offset ?? 0, 0);
      const where: string[] = [];
      const params: unknown[] = [];
      if (opts?.type) { where.push('event_type = ?'); params.push(opts.type); }
      else if (!opts?.showNoisy) { where.push("event_type NOT IN ('task.step_finished','task.estimated','task.memory_injected','task.goal_identified')"); }
      if (opts?.aggregateType) { where.push('aggregate_type = ?'); params.push(opts.aggregateType); }
      if (opts?.aggregateId) { where.push('aggregate_id = ?'); params.push(opts.aggregateId); }
      if (opts?.sinceHours) { where.push("occurred_at >= datetime('now', '-' || ? || ' hours')"); params.push(String(opts.sinceHours)); }
      const wsql = where.length > 0 ? `WHERE ${where.join(' AND ')}` : '';
      const total = (db.prepare(`SELECT COUNT(*) AS c FROM wa_event_log ${wsql}`).get(...params) as { c: number }).c;
      const rows = db.prepare(`SELECT event_type, aggregate_type, aggregate_id, occurred_at, payload FROM wa_event_log ${wsql} ORDER BY occurred_at DESC, id DESC LIMIT ? OFFSET ?`).all(...params, limit, offset) as Array<{ event_type: string; aggregate_type: string; aggregate_id: string; occurred_at: string; payload: string }>;
      // 对象名一次性预取（任务/项目）
      const taskIds = [...new Set(rows.filter(r => r.aggregate_type === 'task' || String(r.aggregate_type).startsWith('task')).map(r => r.aggregate_id))];
      const projIds = [...new Set(rows.filter(r => r.aggregate_type === 'project').map(r => r.aggregate_id))];
      const names = new Map<string, string>();
      if (taskIds.length) { (db.prepare(`SELECT id, title FROM wa_tasks WHERE id IN (${taskIds.map(() => '?').join(',')})`).all(...taskIds) as Array<{ id: string; title: string }>).forEach(t => names.set(t.id, t.title)); }
      if (projIds.length) { (db.prepare(`SELECT id, name FROM wa_projects WHERE id IN (${projIds.map(() => '?').join(',')})`).all(...projIds) as Array<{ id: string; name: string }>).forEach(p => names.set(p.id, p.name)); }
      const items = rows.map((r) => {
        let p: Record<string, unknown> = {};
        try { p = JSON.parse(r.payload || '{}') as Record<string, unknown>; } catch { /* ignore */ }
        let text = '';
        const st = r.event_type;
        if (st === 'task.step_finished') text = `第 ${String(p.step ?? '')} 步${p.duration_ms != null ? ` · ${Number(p.duration_ms)}ms` : ''}${p.toolOk === false ? ' · 工具出错' : ''}`;
        else if (st === 'task.awaiting_input') text = String(p.question || '等待你回复/决策').slice(0, 160);
        else if (st === 'task.acceptance_waived') {
          const crit = Array.isArray(p.criteria) ? p.criteria.map((c) => String(c).slice(0, 40)).join('；') : '';
          text = `豁免 ${Array.isArray(p.criteria) ? p.criteria.length : 0} 条：${crit}${p.reason ? `（理由：${String(p.reason).slice(0, 80)}）` : ''}`;
        }
        else if (st === 'task.goal_identified') text = String(p.goal || '').slice(0, 160);
        else if (st === 'task.goal_deviation' || st === 'task.execution_signal') text = String(p.message || p.reason || '');
        else if (st === 'task.status_changed') text = `状态 → ${String(p.new_status ?? p.status ?? '')}`;
        else if (st === 'project.status_changed') text = `状态 → ${String(p.status ?? p.new_status ?? '')}`;
        else if (st === 'deliverable.registered') text = String(p.name || p.type || '');
        else if (st === 'deliverable.status_changed') text = `「${String(p.name || '')}」状态 → ${String(p.status || '')}${p.via ? `（${String(p.via)}）` : ''}`;
        else if (st === 'task.completed' || st === 'task.failed') text = String(p.title || '');
        else if (st.startsWith('file.')) text = String(p.filePath || p.path || '');
        else if (st === 'task.estimated') text = `预估 ${String(p.tokens ?? '')} tokens`;
        return { event_type: st, label: eventLabel(st), level: eventLevel(st), aggregate_type: r.aggregate_type, aggregate_id: r.aggregate_id, object_name: names.get(r.aggregate_id) || '', occurred_at: r.occurred_at, text: text.slice(0, 200), payload: r.payload };
      });
      return { data: { items, total, offset, limit } };
    } catch (err) { return { error: { code: 'INTERNAL', message: (err as Error).message } }; }
  });

  // ===== 用户偏好 =====
  /**
   * zx_20261129_3 B2「我」：偏好的用户身份解析——显式 userId 优先，否则按三轮次序解析。
   * 解析不到 ⇒ `''`，各写口如实拒绝（不再依赖项目 owner）。
   */
  function resolvePrefUserId(userId: unknown): string {
    const explicit = typeof userId === 'string' ? userId.trim() : '';
    return explicit || resolveOwnerUserId(db as never);
  }

  /** 行 → 渲染层视图（保留 `reasoning` 字段名：界面既有展示不动；候选附带 `status`/`evidence`）。 */
  function prefView(r: UserPreferenceRow): Record<string, unknown> {
    let ev: Record<string, unknown> = {};
    try { ev = JSON.parse(r.evidence_json) as Record<string, unknown>; } catch { /* 坏 JSON ⇒ 空证据 */ }
    return {
      id: r.id, user_id: r.user_id, content: r.content, source: r.source, status: r.status,
      importance: r.importance, created_at: r.created_at, updated_at: r.updated_at,
      evidence: ev, reasoning: typeof ev.reasoning === 'string' ? ev.reasoning : '',
    };
  }

  const noUser = () => ({ error: { code: 'INVALID_REQUEST', message: '未找到用户身份：请先在偏好页将当前账号设为本机用户' } });

  ipcMain.handle('preferences:list', async (_event, input?: { userId?: string }) => {
    try {
      const uid = resolvePrefUserId(input?.userId);
      if (!uid) return { data: [] };
      return { data: listUserPreferences(db as never, uid).map(prefView) };
    } catch (err) { return { error: { code: 'INTERNAL', message: (err as Error).message } }; }
  });

  ipcMain.handle('preferences:create', async (_event, { userId, content, source, importance, reasoning }: { userId?: string; content: string; source?: string; importance?: number; reasoning?: string }) => {
    try {
      const uid = resolvePrefUserId(userId);
      if (!uid) return noUser();
      rememberDefaultOwner(db as never, uid);
      const res = createUserPreference(db as never, {
        userId: uid, content: String(content ?? ''), source, importance,
        ...(reasoning ? { evidence: { reasoning } } : {}),
      });
      if (!res.row) return { error: { code: 'INVALID_REQUEST', message: '偏好内容为空或保存失败' } };
      return { data: prefView(res.row) };
    } catch (err) { return { error: { code: 'INTERNAL', message: (err as Error).message } }; }
  });

  ipcMain.handle('preferences:update', async (_event, { id, content, importance, reasoning }: { id: string; content?: string; importance?: number; reasoning?: string }) => {
    try {
      // 改**内容**即用户纠正 ⇒ 来源改 `user_correction`（B4：该来源已纳入注入白名单，纠正后不会消失）。
      const row = updateUserPreference(db as never, id, {
        ...(content !== undefined ? { content, source: 'user_correction' } : {}),
        ...(importance !== undefined ? { importance } : {}),
      });
      if (!row) return { error: { code: 'INVALID_REQUEST', message: '更新失败（内容为空或与他条重复）' } };
      if (reasoning !== undefined) {
        // 理由写进证据（保留旧字段语义，不改正文）。
        const ev = { reasoning };
        db.prepare("UPDATE wa_user_preferences SET evidence_json = ?, updated_at = datetime('now') WHERE id = ?")
          .run(JSON.stringify(ev), id);
        return { data: prefView({ ...row, evidence_json: JSON.stringify(ev) }) };
      }
      return { data: prefView(row) };
    } catch (err) { return { error: { code: 'INTERNAL', message: (err as Error).message } }; }
  });

  ipcMain.handle('preferences:delete', async (_event, id: string) => {
    try {
      // 第三中心的删除 = `retired` 墓碑（不物理删；旧行仍可回滚）。
      const ok = retireUserPreference(db as never, id);
      return { data: { id, deleted: ok } };
    } catch (err) { return { error: { code: 'INTERNAL', message: (err as Error).message } }; }
  });

  ipcMain.handle('preferences:batch', async (_event, { userId, items }: { userId?: string; items: Array<{ content: string; source: string; importance?: number; reasoning?: string }> }) => {
    try {
      const uid = resolvePrefUserId(userId);
      if (!uid) return noUser();
      rememberDefaultOwner(db as never, uid);
      const ids: string[] = [];
      for (const item of items) {
        const res = createUserPreference(db as never, {
          userId: uid, content: item.content, source: item.source, importance: item.importance,
          ...(item.reasoning ? { evidence: { reasoning: item.reasoning } } : {}),
        });
        if (res.row) ids.push(res.row.id);
      }
      return { data: { ids } };
    } catch (err) { return { error: { code: 'INTERNAL', message: (err as Error).message } }; }
  });

  /**
   * zx_20261129_3 B3「候选制」：自动学习**只产候选**（`pending`），用户采纳后才注入。
   *   两路零 LLM 信号：① 完成任务的助手对话里"偏好/习惯/喜欢"句式；② 用户指令重复 ≥2 次。
   *   不再直接写生效行（旧 E3 的写法让模型的一句转述就变成用户偏好）。
   */
  ipcMain.handle('preferences:autoExtract', async (_event, { userId }: { userId?: string }) => {
    try {
      const uid = resolvePrefUserId(userId);
      if (!uid) return noUser();
      // zx_20261220_2 S5：与每日作业 `preferences-learn` 同一实现（三路确定性信号 + 证据 + 冲突；只产 pending）。
      const r = learnPreferenceCandidates(db as never, { userId: uid });
      return { data: { created: r.created, skipped: r.skipped, extracted: r.created, conflicts: r.conflicts } };
    } catch (err) { return { error: { code: 'INTERNAL', message: (err as Error).message } }; }
  });

  // zx_20261129_3 B3：候选采纳 / 忽略（显式两跳，候选不会自动生效）。
  ipcMain.handle('preferences:accept', async (_event, id: string) => {
    try {
      const row = updateUserPreference(db as never, id, { status: 'accepted' });
      return row ? { data: prefView(row) } : { error: { code: 'INVALID_REQUEST', message: '候选不存在或已停用' } };
    } catch (err) { return { error: { code: 'INTERNAL', message: (err as Error).message } }; }
  });

  ipcMain.handle('preferences:retire', async (_event, id: string) => {
    try {
      const ok = retireUserPreference(db as never, id);
      return { data: { id, retired: ok } };
    } catch (err) { return { error: { code: 'INTERNAL', message: (err as Error).message } }; }
  });

  // zx_20261125_1 批5：旧版占位用户 `'default'` 的**未归属偏好**（真库当前 0 条）。
  //   只认「semantic ∧ project NULL」——其他行（项目记忆/墓碑）不在此账内，也不许被迁走。
  const LEGACY_PREFERENCE_USER_ID = 'default';
  ipcMain.handle('preferences:legacyCount', async () => {
    try {
      const row = db.prepare(
        `SELECT COUNT(*) AS c FROM wa_memories
          WHERE user_id = ? AND memory_type = 'semantic' AND project_id IS NULL AND ${MEM_LIVE_SQL}`,
      ).get(LEGACY_PREFERENCE_USER_ID) as { c?: unknown } | undefined;
      // 第三中心已接管时，迁移可能已把旧行复制到新表（仍挂在占位用户下）——两本账一起数。
      let center = 0;
      try {
        const row2 = db.prepare('SELECT COUNT(*) AS c FROM wa_user_preferences WHERE user_id = ?').get(LEGACY_PREFERENCE_USER_ID) as { c?: unknown } | undefined;
        center = Number(row2?.c) || 0;
      } catch { /* 新表未建 ⇒ 0 */ }
      const n = (Number(row?.c) || 0) + center;
      return { data: { count: Number.isFinite(n) && n > 0 ? Math.floor(n) : 0 } };
    } catch (err) { return { error: { code: 'INTERNAL', message: (err as Error).message } }; }
  });

  // 用户确认后把旧占位 id 的全局偏好改到当前用户；**只改这一种行**，返回实际迁移条数。
  ipcMain.handle('preferences:claimLegacyDefault', async (_event, { userId }: { userId?: unknown }) => {
    try {
      const target = typeof userId === 'string' ? userId.trim() : '';
      if (!target || target === LEGACY_PREFERENCE_USER_ID) {
        return { error: { code: 'INVALID_REQUEST', message: '需要当前登录用户 id（不能是旧占位用户）' } };
      }
      const res = db.prepare(
        `UPDATE wa_memories SET user_id = ?, updated_at = datetime('now')
          WHERE user_id = ? AND memory_type = 'semantic' AND project_id IS NULL AND ${MEM_LIVE_SQL}`,
      ).run(target, LEGACY_PREFERENCE_USER_ID);
      // 新表同迁：逐行 UPDATE；撞 `(user_id, content_key)` 唯一键时保留既有行（不制造重复）。
      //   不用 `UPDATE OR IGNORE`——SQLite 方言会让列存在性扫描把 `OR` 当表名（判据误报）。
      let center = 0;
      try {
        const rows = db.prepare('SELECT id FROM wa_user_preferences WHERE user_id = ?').all(LEGACY_PREFERENCE_USER_ID) as Array<{ id?: unknown }>;
        const upd = db.prepare('UPDATE wa_user_preferences SET user_id = ? WHERE id = ?');
        for (const r of rows) {
          try {
            center += Number(upd.run(target, String(r.id ?? '')).changes) || 0;
          } catch { /* 与目标用户同内容 ⇒ 保留既有行 */ }
        }
      } catch { /* 新表未建 ⇒ 只迁旧表 */ }
      return { data: { claimed: (Number(res.changes) || 0) + center } };
    } catch (err) { return { error: { code: 'INTERNAL', message: (err as Error).message } }; }
  });

  // zx_20261125_1 批5：用户习惯建议（只读派生；样本不足不出；**不写库**）。
  ipcMain.handle('preferences:habits', async (_event, { userId }: { userId?: unknown }) => {
    try {
      // 与偏好读写同一身份解析：无显式 userId 时按三轮次序回落（不再是"缺 id 就报错"）。
      const id = resolvePrefUserId(userId);
      if (!id) return { error: { code: 'INVALID_REQUEST', message: '缺少用户 id（且本机尚无默认用户）' } };
      const list = habitSuggestions(db as never, id);
      const ignored = new Set(ignoredHabitsFor(db as never, id));
      return { data: list.filter((h) => !ignored.has(h.id)) };
    } catch (err) { return { error: { code: 'INTERNAL', message: (err as Error).message } }; }
  });

  // zx_20261220_2 S6：忽略习惯改服务端留痕（wa_settings.preferences.ignored_habits；跨端生效、可回查）。
  ipcMain.handle('preferences:ignoreHabit', async (_event, input?: { userId?: unknown; habitId?: unknown }) => {
    try {
      const uid = resolvePrefUserId(input?.userId);
      if (!uid) return noUser();
      const r = ignoreHabit(db as never, uid, typeof input?.habitId === 'string' ? input.habitId : '');
      if (!r.ok) return { error: r.error };
      return { data: { ids: r.ids } };
    } catch (err) { return { error: { code: 'INTERNAL', message: (err as Error).message } }; }
  });

  // zx_20261125_1 批5：项目/岗位/用户三视角只读知识总账（不新增表、不写库；读不到 available=false）。
  ipcMain.handle('knowledge:ledger', async (_event, input?: { scope?: unknown; id?: unknown }) => {
    try {
      const scope = input?.scope;
      const id = typeof input?.id === 'string' ? input.id.trim() : '';
      if (scope !== 'project' && scope !== 'position' && scope !== 'user') {
        return { error: { code: 'INVALID_REQUEST', message: 'scope 须为 project/position/user' } };
      }
      if (!id) return { error: { code: 'INVALID_REQUEST', message: '缺少 id' } };
      return { data: knowledgeLedger(db as never, scope as LedgerScope, id) };
    } catch (err) { return { error: { code: 'INTERNAL', message: (err as Error).message } }; }
  });

  // zx_20261130_2 S3（M3）：三中心**迁移候选**（只读聚合；写入走既有 positions/preferences 入口）。
  //   与 `knowledge:ledger` 同区域、同鉴权口径：入参 `{ userId? }`，缺用户 ⇒ habit 方向如实不可用。
  ipcMain.handle('knowledge:migrations', async (_event, input?: { userId?: unknown }) => {
    try {
      const explicit = typeof input?.userId === 'string' ? input.userId.trim() : '';
      // 与 `preferences:habits` 同一身份解析：未显式给 userId 时按三轮次序回落，
      //   避免界面调用永远只能拿到 `available:false / no_user`。
      const userId = explicit || resolvePrefUserId(undefined);
      return { data: buildMigrationCandidates(db as never, { userId }) };
    } catch (err) { return { error: { code: 'INTERNAL', message: (err as Error).message } }; }
  });

  ipcMain.handle('admin:toolStats', async () => {
    try {
      // zx_20261002 M16-①（维特根斯坦·意义即使用）: 此前查 `tool_name` 列——`wa_task_conversations` 里
      //   **从来没有这一列**（真列：id/task_id/role/content/tool_calls/token_count/created_at），SQL 一执行
      //   就 `no such column`，被下面的 `catch` 静默吞掉 ⇒ Dashboard 的「工具调用 Top 10」卡片**恒不出现**。
      //   口径还错了一层：`tool_calls` 列装的**不是工具调用**，而是 `{"confidence":{…}}` 这类**答卷置信度**
      //   （全库仅 86 行非空）——从它 `json_extract` 工具名同样是查了"查不到的东西"。
      //
      //   工具调用的**真出处**是执行器 `exec-step.ts:269` 落的 `role='tool'` 行，格式固定为
      //   `[<工具名>] <结果>`（错误结果则是 `[<工具名>] [错误] <原因>`，见 `:253`）。故此处**按该格式拆名**：
      //   `substr(content, 2, instr(content,']')-2)` 取 `[` 与首个 `]` 之间的工具名。`error_count` 只认执行器
      //   自己打的 `[错误]` 记号（工具把错误当值返回 JSON 时不在此列——**如实**，不替它猜）。
      const stats = db.prepare(
        "SELECT substr(content, 2, instr(content, ']') - 2) AS tool_name, COUNT(*) AS call_count, " +
        "SUM(CASE WHEN instr(content, '[错误]') > 0 THEN 1 ELSE 0 END) AS error_count " +
        "FROM wa_task_conversations WHERE role = 'tool' AND content LIKE '[%]%' " +
        "AND created_at > datetime('now','-7 days') GROUP BY tool_name ORDER BY call_count DESC LIMIT 10"
      ).all();
      return { data: { stats, total: (stats as Array<{call_count:number}>).reduce((s,x)=>s+x.call_count,0) } };
    } catch (err) { return { error: { code: 'INTERNAL', message: (err as Error).message } }; }
  });

  ipcMain.handle('admin:skillStats', async () => {
    try {
      // zx_20261218_10：总览「技能使用 Top 10」（近 7 天，与 admin:toolStats 同口径取 role='tool' 的 [skill] 结果行）。
      const data = querySkillUsageStats(db, { days: 7, limit: 10 });
      return { data };
    } catch (err) { return { error: { code: 'INTERNAL', message: (err as Error).message } }; }
  });

  ipcMain.handle('admin:events', async () => {
    try {
      const data = db.prepare('SELECT event_type, aggregate_type, occurred_at, payload FROM wa_event_log ORDER BY occurred_at DESC LIMIT 50').all();
      return { data };
    } catch (err) { return { error: { code: 'INTERNAL', message: (err as Error).message } }; }
  });

  ipcMain.handle('admin:deleteMemory', async (_event, id: string) => {
    try {
      // zx_20260930 M8: 落墓碑（原为物理删）——留 id / 时刻 / 缘由 / 内容指纹，清正文与向量。
      //   由此机器（`background-review` 的 LLM 提取、工作笔记沉淀）**再也提不回同一段内容**：
      //   `storeText` 按指纹拦在本项目内（见 `MemoryManager.storeText`）。
      // zx_20261108_1 B4: 改走人工写口——墓碑之外**补一条审计**（谁删的/何时/缘由），
      //   旧调用方拿到的 `{id, deleted}` 形状不变。
      const r = mutateMemory(db, { op: 'forget', id, reason: MEM_DELETE_REASONS.userMemory });
      return { data: { id, deleted: r.ok } };
    } catch (err) { return { error: { code: 'INTERNAL', message: (err as Error).message } }; }
  });

  // C1 (2026-09-03_2): 记忆冲突批量处理——保留 keepId，其余标 superseded + 降权（复用检索惩罚字段语义，零新机制）
  ipcMain.handle('memory:resolveConflicts', async (_event, { keepId, removeIds, all }: { keepId?: string; removeIds?: string[]; all?: boolean }) => {
    try {
      let resolved = 0;
      const upd = db.prepare('UPDATE wa_memories SET context_json = ?, importance = ?, updated_at = datetime(\'now\') WHERE id = ?');
      // zx_20261212_1 P1-b（A-F13）：全库冲突一次性扬弃——按 conflict_with 成对，保留每组重要性高的，
      //   其余标 superseded + 清冲突标记 + 降权 0.2。不再依赖渲染层当前分页 items（旧实现只处理当前页、冲突<2 静默无效）。
      if (all) {
        type Row = { id: string; importance: number; context_json: string };
        const rows = db.prepare(
          "SELECT id, importance, context_json FROM wa_memories WHERE json_extract(context_json,'$.conflict_flag')=1 OR json_extract(context_json,'$.potential_conflict')=1",
        ).all() as Row[];
        const byId = new Map(rows.map((r) => [r.id, r]));
        const handled = new Set<string>();
        const sorted = [...rows].sort((a, b) => (Number(b.importance) || 0) - (Number(a.importance) || 0));
        for (const r of sorted) {
          if (handled.has(r.id)) continue;
          let c: Record<string, unknown> = {};
          try { c = JSON.parse(r.context_json || '{}'); } catch { c = {}; }
          const peerId = typeof c.conflict_with === 'string' ? c.conflict_with.trim() : '';
          const peer = peerId ? byId.get(peerId) : undefined;
          handled.add(r.id);
          if (peer && !handled.has(peer.id)) {
            handled.add(peer.id);
            let pc: Record<string, unknown> = {};
            try { pc = JSON.parse(peer.context_json || '{}'); } catch { pc = {}; }
            pc.superseded = true;
            pc.superseded_by = r.id;
            delete pc.conflict_flag; delete pc.potential_conflict; delete pc.conflict_with;
            const cur = Number(peer.importance);
            upd.run(JSON.stringify(pc), Math.max(0.05, (Number.isFinite(cur) ? cur : MEM_IMPORTANCE_DEFAULT) - 0.2), peer.id);
            resolved++;
          } else {
            // 无成对 peer（或 peer 已被处理）：仅清本行冲突标记，不降权（没有可扬弃对象）。
            delete c.conflict_flag; delete c.potential_conflict;
            upd.run(JSON.stringify(c), Number.isFinite(Number(r.importance)) ? Number(r.importance) : MEM_IMPORTANCE_DEFAULT, r.id);
          }
        }
        return { data: { ok: true, resolved } };
      }
      const getCtx = db.prepare('SELECT context_json, importance FROM wa_memories WHERE id = ?');
      for (const id of (removeIds ?? [])) {
        if (id === keepId) continue;
        const row = getCtx.get(id) as { context_json: string; importance: number } | undefined;
        const c = row?.context_json ? (JSON.parse(row.context_json) as Record<string, unknown>) : {};
        c.superseded = true;
        c.superseded_by = keepId;
        // 终核整改 (2026-09-03): 冲突已解决——清除 conflict_flag/potential_conflict（让健康卡 conflictCount 真正下降），
        // 保留 superseded（检索惩罚语义 → 不再作为权威注入）；重要性降 0.2
        delete c.conflict_flag;
        delete c.potential_conflict;
        delete c.conflict_with;
        // zx_20260920_1 M7-b: 原式 `Number((c.importance) ?? 0.5) - 0.2` 读的是 **context_json 解析出来的对象**，
        //   而重要度是**列**、从不进 context_json（实测全库 `context_json LIKE '%importance%'` **0 行**）
        //   ⇒ 该式**恒等于 `0.5 - 0.2 = 0.3`**，注释自陈的「降 0.2」从未发生：一条 0.9 的记忆被判负
        //   **直接落到 0.3**（名实不符）。改为**读真列再减**。
        const cur = Number(row?.importance);
        upd.run(JSON.stringify(c), Math.max(0.05, (Number.isFinite(cur) ? cur : MEM_IMPORTANCE_DEFAULT) - 0.2), id);
        resolved++;
      }
      return { data: { ok: true, resolved } };
    } catch (err) { return { error: { code: 'INTERNAL', message: (err as Error).message } }; }
  });

  // Phase B (2026-08-28): 记忆注入可视化透出的纠偏入口——降权坏记忆（设 confidence_penalty）
  ipcMain.handle('admin:downweightMemory', async (_event, id: string) => {
    try {
      const row = db.prepare('SELECT context_json FROM wa_memories WHERE id = ?').get(id) as { context_json: string } | undefined;
      if (!row) return { error: { code: 'NOT_FOUND', message: '记忆不存在' } };
      let ctx: Record<string, unknown> = {};
      try { ctx = JSON.parse(row.context_json || '{}'); } catch { ctx = {}; }
      ctx.confidence_penalty = 0.3;
      db.prepare('UPDATE wa_memories SET context_json = ? WHERE id = ?').run(JSON.stringify(ctx), id);
      return { data: { id, downweighted: true } };
    } catch (err) { return { error: { code: 'INTERNAL', message: (err as Error).message } }; }
  });

  // ===== 架构健康诊断（B4不变量 + C2工具统计 + 失败聚类 + 自省两表）=====
  ipcMain.handle('admin:diagnostics', async () => {
    try {
      const invariants = runAllInvariants(db);
      // zx_20261002 M12-3：不变量结论**留档**（每项"变才写"）——与健康五面同一本账、同一条纪律。
      logInvariantTransitions(db, invariants);
      const toolStats = getToolFrequencyStats(db, 7);
      const failureClusters = getFailureClusters(db, 14);
      // zx_20260924_1 M6（F7）: 自省的两本账（架构简化审查报表 / 自愈日志）此前**只写不读**——
      //   报表只有 SQL 里翻得到、自愈日志连读数都没有。用户裁定**接进诊断页**，且**就接在这里**：
      //   这是唯一的诊断出口，不新造第二个端点（否则就成了"两份诊断"，迟早各说各话）。
      //   读取实现落在各自的 core 模块（不放本文件：本文件顶层 import electron，受控回归跑不起来）。
      const simplification = readLatestSimplificationReport(db);
      const selfHealing = readRecentHealingLogs(db);
      // zx_20261016_3 批四：自产提案台账**并进这个唯一诊断出口**——与上面两本账同一条纪律
      //   （此前的方案写的是另开 `selfEvolve:list`，实做为并入此处：两个读口迟早各说各话，
      //   而"诊断页看到的东西"本该只有一处出处。**动作**仍单开 `selfEvolve:decide`——读与写不同路）。
      const proposals = listProposals(db);
      return { data: { invariants, toolStats, failureClusters, simplification, selfHealing, proposals } };
    } catch (err) { return { error: { code: 'INTERNAL', message: (err as Error).message } }; }
  });

  // zx_20261204_4 S6「进」：自省周报（只读；每格独立报错，读不到不写 0）。
  ipcMain.handle('selfEvolve:digest', async () => {
    try {
      const { buildSelfEvolveDigest } = await import('../core/self-evolve-digest.js');
      return { data: buildSelfEvolveDigest(db) };
    } catch (err) { return { error: { code: 'INTERNAL', message: (err as Error).message } }; }
  });

  /**
   * zx_20261016_3 批四 · M34：自产提案的**人工闸**（读面在 `admin:diagnostics.proposals`）。
   *
   * 为什么只有这四个动作、且**没有**自动应用路径：roadmap 红线是"**绝不允许**自动改源码"，而本闸的
   * 边界是 `self-evolve.decideProposal` 里那道 `assertProposalTargetAllowed`（源码树目标一律拒）。
   * 闸的**判断**全在 core（本层只转发放行——本文件顶层 import electron，受控回归跑不起来）。
   * zx_20261204_4 S5：`release` = 解除自动隔离（只对 `quarantined` 有效）；自动**停效**走
   *   `self-evolve-quarantine` 作业，不走这里——"隔离"与"回滚"仍分开。
   */
  ipcMain.handle('selfEvolve:decide', async (_event, payload: { id: string; decision: 'approve' | 'reject' | 'rollback' | 'release'; by?: string; counterEvidence?: string }) => {
    try {
      if (!PROPOSAL_DECISIONS.includes(payload?.decision)) {
        return { error: { code: 'BAD_PARAMS', message: `decision 仅支持 ${PROPOSAL_DECISIONS.join('/')}` } };
      }
      // S8：批准时可当场补写反例（`counterEvidence`）。判据全在 core 的 `counterGateOf`——
      //   本层只转发，不在 IPC 里另写一份正则（否则界面与闸门迟早各说各话）。
      const r = decideProposal(db, {
        id: String(payload?.id ?? ''),
        decision: payload.decision,
        by: payload?.by,
        ...(payload?.counterEvidence !== undefined ? { counterEvidence: String(payload.counterEvidence) } : {}),
      });
      if (!r.ok) return { error: { code: 'DECIDE_REJECTED', message: r.detail || r.reason || '未生效' } };
      emitKnowledgeChanged('self_evolve.decide', { id: payload.id, decision: payload.decision });
      // zx_20261128_2 B3c：人工闸成功后，若开关开且确为 applied，跑一次回归门；
      //   失败即由 `verifyAppliedProposal` 复用既有回滚分支推 rolled_back（人工闸本身不被绕过）。
      let verify: { ok: boolean; status: string | null; skipped?: string; failedCmd?: string; tail?: string } | null = null;
      if (r.status === 'applied' && readBoolSettingDefaultOff(db, 'engine.self_evolve_verify_on')) {
        try {
          const repoRoot = findRepoRoot(app.getAppPath());
          const vr = await verifyAppliedProposal(db, String(payload.id), (cmds) => runVerifyCmds(cmds, { repoRoot }), { by: payload?.by });
          verify = { ok: vr.ok, status: vr.status, ...(vr.failed ? { failedCmd: vr.failed.cmd, tail: vr.failed.tail } : {}) };
        } catch (err) {
          // 回归门自身出错不推翻人工闸结论，但如实回传。
          verify = { ok: false, status: r.status, skipped: `runner_error: ${(err as Error).message}` };
        }
      } else if (r.status === 'applied') {
        // zx_20261208_1 S4：开关只管「跑不跑」，管不了「有没有东西可跑」——载荷里根本没有
        //   合法 `verify_cmds` 的提案，开关关着也必须落 `unverified`（否则它就顶着 `applied`
        //   混进"已生效"，等于「未绑命令 ⇒ 视为通过」换个地方复活）。
        const st = markUnverifiedIfNoVerifyCmds(db, String(payload.id));
        if (st) verify = { ok: false, status: st };
      }
      return { data: { id: payload.id, status: verify?.status ?? r.status, detail: r.detail ?? '', verify } };
    } catch (err) { return { error: { code: 'INTERNAL', message: (err as Error).message } }; }
  });

  /**
   * zx_20261208_4 S4「效能上屏」：自进化台账 + **效能判定**的唯一读口（自进化页的「效能」列吃这一份）。
   *
   * 三条口径（与方案 P5/P6 同一把尺）：
   *   ① **只消费不重算**：`impact` 原样来自 `proposalImpact()`（`better / worse / flat / insufficient` +
   *      `windowDays` / `daysSince` / `before` / `after`），本层一个字都不改；读不到就是 `null`；
   *   ② **证据不足不许被显示成 0**：`insufficient` 连 `reason`（`too_early` / `no_before_sample` /
   *      `no_signal_source` / `bad_payload`）一起带出去，界面据此显示"证据不足"；
   *   ③ **退役建议只读**：`retire` 来自 `scanRetireCandidates()`（零写库），这里**不触发任何写**——
   *      要真退役必须走下面的 `selfEvolve:retire` 人闸。
   *
   * 单条算不出影响时只让那一行 `impact === null`，不连累整张表（一条坏载荷不该让全表失明）。
   */
  ipcMain.handle('selfEvolve:impact', async (_event, payload?: { limit?: unknown }) => {
    try {
      const rows = listProposals(db, Number(payload?.limit) || 200);
      const scan = scanRetireCandidates(db);
      const retireById = new Map(scan.evaluated.map((v) => [v.id, v] as const));
      const items = rows.map((row) => {
        let impact: unknown = null;
        try {
          impact = proposalImpact(db, row);
        } catch {
          impact = null; // 单条算不出 ⇒ 这一格如实为空，不编判定
        }
        return {
          id: row.id,
          kind: row.kind,
          target: row.target,
          status: row.status,
          note: row.note ?? '',
          createdAt: row.created_at,
          decidedAt: row.decided_at ?? null,
          decidedBy: row.decided_by ?? null,
          quarantineAt: row.quarantine_at ?? null,
          quarantineReason: row.quarantine_reason ?? null,
          retireAt: row.retire_at ?? null,
          retireBy: row.retire_by ?? null,
          retireReason: row.retire_reason ?? null,
          retireEvidence: row.retire_evidence ?? null,
          retired: isRetiredStatus(row.status),
          impact,
          /** 仅「已隔离 / 已退役」行有值：要不要建议退役、为什么（说得出因由才算数）。 */
          retire: retireById.get(row.id) ?? null,
          /** zx_20261222_2 S2：最近一次预验证（无记录 ⇒ null，界面说「未跑」）。 */
          preverify: (() => {
            const pre = parseLatestPreverify(row.apply_result);
            return pre ? { at: pre.at, verdict: pre.verdict } : null;
          })(),
        };
      });
      let summary: unknown = null;
      let summaryError = '';
      try {
        summary = impactSummary(db);
      } catch (err) {
        // 读不到 ≠ 全 0：如实回因，界面显示"读不到"而不是四条 0。
        summaryError = (err as Error).message;
      }
      return {
        data: {
          items,
          summary,
          summaryError,
          retireScan: { scanned: scan.scanned, candidates: scan.candidates.length, error: scan.error ?? '' },
        },
      };
    } catch (err) { return { error: { code: 'INTERNAL', message: (err as Error).message } }; }
  });

  /**
   * zx_20261208_4 S4「退役终态」的**人闸**（唯一写口）。
   *
   * 只有 `payload.confirm === true`（界面点过确认）才落 `retired`；`by` 是 `system*` / `auto*` 一律拒
   * （判据在 core 的 `isAutoActor`，本层不另写一份）。拒绝时状态**原样不动**，并如实回因
   * （`not_eligible:<因由>` / `bad_state` / `needs_human_confirm`）——不做"点了没反应但状态变了"。
   */
  const handleConfirmRetire = async (_event: unknown, payload: { id: string; by?: string; confirm?: boolean; reason?: string }) => {
    try {
      const r = retireProposal(db, {
        id: String(payload?.id ?? ''),
        by: payload?.by,
        confirmed: payload?.confirm === true,
        ...(payload?.reason !== undefined ? { reason: String(payload.reason) } : {}),
      });
      if (!r.ok) return { error: { code: 'RETIRE_REJECTED', message: r.detail || r.reason || '未退役' } };
      emitKnowledgeChanged('self_evolve.retire', { id: payload.id });
      return { data: { id: payload.id, status: r.status ?? 'retired', detail: r.detail ?? '' } };
    } catch (err) { return { error: { code: 'INTERNAL', message: (err as Error).message } }; }
  };
  ipcMain.handle('selfEvolve:retire', handleConfirmRetire);

  /** 撤回退役（`retired` → `quarantined`；**不会**因此重新生效，要生效走 `release`）。同样须人工确认。 */
  ipcMain.handle('selfEvolve:unretire', async (_event, payload: { id: string; by?: string; confirm?: boolean }) => {
    try {
      const r = undoRetire(db, { id: String(payload?.id ?? ''), by: payload?.by, confirmed: payload?.confirm === true });
      if (!r.ok) return { error: { code: 'UNRETIRE_REJECTED', message: r.detail || r.reason || '未恢复' } };
      emitKnowledgeChanged('self_evolve.unretire', { id: payload.id });
      return { data: { id: payload.id, status: r.status ?? 'quarantined', detail: r.detail ?? '' } };
    } catch (err) { return { error: { code: 'INTERNAL', message: (err as Error).message } }; }
  });

  // 架构不变量单项自动修复（仅 autoFixable 项；幂等、单事务；修复后前端重拉 diagnostics）
  // zx_20261119_1 M1「迹」：`ids` 让"先列清单、人工勾选再回填"成为可能（空数组＝一条都不修，不退化成全量）。
  ipcMain.handle('admin:repairInvariant', async (_event, payload: { name: string; ids?: string[] }) => {
    try {
      const ids = Array.isArray(payload?.ids) ? payload!.ids!.map(String) : undefined;
      const res = repairInvariant(db, payload?.name ?? '', ids ? { ids } : undefined);
      return { data: res };
    } catch (err) { return { error: { code: 'INTERNAL', message: (err as Error).message } }; }
  });

  // 系统设置读写
  // zx_20261022_3 批四：**密钥键过界即脱敏**（`secret-settings.ts` 一处真源）。
  //   未配置回 `null`（不拿 `***` 谎称已配置）；主进程内部一律直读 DB，不经这两个口。
  // zx_20261204_11 A「放」：首屏第三行（成本上限）的生效口径。
  //   两键未落库时不再把「引擎有缺省」说成「读不到」——由 main 用引擎同一份读口给出派生/缺省值，
  //   界面据 `*Source` 明写「缺省口径」。只读；读失败回 INTERNAL（界面退回旧严格行为，不编绿）。
  ipcMain.handle('engine:precheckLimits', async () => {
    try {
      return { data: resolvePrecheckLimits(db) };
    } catch (err) {
      return { error: { code: 'INTERNAL', message: (err as Error).message } };
    }
  });

  ipcMain.handle('settings:get', async (_event, key: string) => {
    const row = db.prepare('SELECT value FROM wa_settings WHERE key=?').get(key) as {value:string}|undefined;
    return { data: redactedSettingValue(key, row?.value ?? null) };
  });
  ipcMain.handle('settings:getAll', async () => {
    const rows = db.prepare('SELECT key, value FROM wa_settings').all() as Array<{key:string;value:string}>;
    const map: Record<string,string> = {};
    rows.forEach(r => { const v = redactedSettingValue(r.key, r.value); if (v != null) map[r.key] = v; });
    return { data: map };
  });
  // zx_20261022_3 批四: 只回「是否已配置」布尔——界面据此显示「已配置，留空不改」占位。
  ipcMain.handle('settings:secretStatus', async () => {
    const rows = db.prepare('SELECT key, value FROM wa_settings').all() as Array<{key:string;value:string}>;
    const out: Record<string, boolean> = {};
    for (const k of SECRET_SETTING_KEYS) out[k] = false;
    for (const r of rows) if (isSecretSettingKey(r.key)) out[r.key] = String(r.value ?? '') !== '';
    return { data: out };
  });
  ipcMain.handle('settings:set', async (_event, key: string, value: string) => {
    // 占位符写回 ⇒ 拒（旧界面/漏改调用点不得把真密钥覆盖成 `***`）。
    if (isSecretMaskValue(key, value)) {
      return { error: { code: 'SECRET_MASKED', message: '密钥字段收到占位符，未写入（留空＝不修改）。' } };
    }
    // zx_20261104_3 M5: 渠道配置闸**先于任何写**（明文/密文同一跳）——免得先落半截再报错。
    {
      const proGate = resolveProGate(db);
      const teamGate = resolveTeamGate(db);
      const refusal = channelSettingRefusal(key, {
        proUnlocked: proGate.unlocked,
        teamUnlocked: teamGate.unlocked,
        tierLabel: proGate.tierLabel,
      }, value);
      if (refusal) {
        const code = channelSettingTier(key) === 'team' ? 'TEAM_REQUIRED' : 'PRO_REQUIRED';
        return { error: { code, message: refusal } };
      }
    }
    // zx_20261023_5 批三: 密钥键 → 加密落库；加密后端不可用 ⇒ 如实拒（不悄悄退回明文）。
    if (isSecretSettingKey(key)) {
      const w = writeSecret(db as unknown as DeviceDb, key, value ?? '');
      if (!w.ok) return { error: { code: 'SECRET_WRITE_FAILED', message: w.error } };
    } else {
      db.prepare('INSERT OR REPLACE INTO wa_settings (key,value,updated_at) VALUES (?,?,datetime(\'now\'))').run(key, value);
    }
    // zx_20261123_1「创·限」：通用写口写入该键时同样即时刷新（专用写口之外的第二条路，
    //   判据仍是 core/founder-mode.ts 那一份；打包版 refresh 会把它压回关）。
    if (key === FOUNDER_MODE_SETTING_KEY) refreshFounderMode(db);
    // ANS 配置变更时清除 AnsClient 缓存
    if (key.startsWith('ans_')) {
      const { clearAnsClient } = await import('../ipc-handlers.js');
      clearAnsClient();
    }
    // C1 (2026-09-04_2): 设置变更广播 → renderer settingsStore 热更（免打扰/声音运行中即时生效，不重启）
    // zx_20261022_3 批四：**密钥键的广播同样脱敏**（否则读口堵了、广播又漏出去）。
    const emitted = redactedSettingValue(key, value) ?? '';
    try {
      for (const w of BrowserWindow.getAllWindows()) { if (!w.isDestroyed()) w.webContents.send('settings:changed', { key, value: emitted }); }
    } catch { /* 广播失败不影响主流程 */ }
    return { data: { key, value: emitted } };
  });

  // zx_20261124_1「准·常」：模型配置建议——只读台账 / 手动扫码 / 接受或忽略。
  //   `apply_mode='auto'` 只表示「接受后无需再填 Key」，**不是**系统自行执行；必须用户点接受。
  const readSettingText = (key: string): string => {
    try {
      const row = db.prepare('SELECT value FROM wa_settings WHERE key = ?').get(key) as { value?: unknown } | undefined;
      return typeof row?.value === 'string' ? row.value : '';
    } catch { return ''; }
  };
  const adviceSnapshot = () => ({
    items: readAdvisories(db, 'pending'),
    lastScan: readSettingText('model.advisor.last_scan_at'),
    lastError: readSettingText('model.advisor.last_error'),
    enabled: readBoolSetting(db, 'model.advisor_on'),
  });

  ipcMain.handle('models:advice', async () => {
    try { return { data: adviceSnapshot() }; }
    catch (err) { return { error: { code: 'INTERNAL', message: (err as Error).message } }; }
  });

  ipcMain.handle('models:adviceScan', async () => {
    try {
      const client = healthDeps.getAnsClient ? await healthDeps.getAnsClient() : null;
      if (!client) return { error: { code: 'ANS_UNAVAILABLE', message: 'ANS 客户端未就绪，无法复盘' } };
      const r = await runModelAdvisorScan({ db, client });
      emitModelAdvisorChanged('model_advisor.manual', { count: r.advisories.length, scanId: r.scanId });
      return {
        data: {
          ...adviceSnapshot(),
          lastError: r.lastError || adviceSnapshot().lastError,
          scan: r.result,
        },
      };
    } catch (err) { return { error: { code: 'INTERNAL', message: (err as Error).message } }; }
  });

  ipcMain.handle('models:adviceDecide', async (_event, input?: { id?: unknown; decision?: unknown; apiKey?: unknown }) => {
    try {
      const id = typeof input?.id === 'string' ? input.id : '';
      const decision = input?.decision === 'accept' || input?.decision === 'dismiss' ? input.decision : '';
      if (!id || !decision) return { error: { code: 'INVALID_INPUT', message: '缺少 id 或 decision' } };
      const item = readAdvisories(db, 'all').find((x) => x.id === id);
      if (!item) return { error: { code: 'NOT_FOUND', message: '建议不存在' } };
      if (item.status !== 'pending') {
        return { error: { code: 'ALREADY_DECIDED', message: `建议已处理（${item.status}）` } };
      }
      if (decision === 'dismiss') {
        decideAdviceRecord(db, id, 'dismissed', '用户忽略');
        emitModelAdvisorChanged('model_advisor.dismiss', { id });
        return { data: { applied: false, message: '已忽略', item: { ...item, status: 'dismissed' } } };
      }
      const client = healthDeps.getAnsClient ? await healthDeps.getAnsClient() : null;
      if (!client) return { error: { code: 'ANS_UNAVAILABLE', message: 'ANS 客户端未就绪，未落地' } };
      const apiKey = typeof input?.apiKey === 'string' ? input.apiKey : '';
      const r = await applyModelAdvice(client, item, apiKey);
      if (!r.ok) {
        // 缺 Key 的加端点：保留 pending，等用户补 Key 再点一次（不是失败）。
        if (item.kind === 'add_endpoint' && /API Key/.test(r.message)) {
          return { error: { code: 'NEEDS_KEY', message: r.message } };
        }
        decideAdviceRecord(db, id, 'failed', r.message);
        emitModelAdvisorChanged('model_advisor.failed', { id });
        return { error: { code: 'APPLY_FAILED', message: r.message } };
      }
      // 回读核对：只对端点 priority/weight 调整；核对不上就如实说，不把「已提交」说成「已核对」。
      let verify = '';
      if ((item.kind === 'set_priority' || item.kind === 'set_weight') && item.endpoint_id) {
        try {
          const body = await client.get<{ data?: Array<Record<string, unknown>> }>('/api/v1/models/endpoints');
          const row = (body.data ?? []).find((e) => String(e.id ?? '') === item.endpoint_id);
          if (!row) verify = '；回读未找到该端点，未能核对';
          else {
            const wantP = Number(item.proposed.priority ?? item.current.priority ?? NaN);
            const wantW = Number(item.proposed.weight ?? item.current.weight ?? NaN);
            const okP = !Number.isFinite(wantP) || Number(row.priority) === wantP;
            const okW = !Number.isFinite(wantW) || Math.abs(Number(row.weight) - wantW) < 1e-6;
            verify = okP && okW ? '；回读已核对' : `；回读不一致（P=${row.priority} W=${row.weight}）`;
          }
        } catch { verify = '；回读失败，未能核对'; }
      }
      decideAdviceRecord(db, id, 'applied', `${r.message}${verify}`);
      emitModelAdvisorChanged('model_advisor.apply', { id });
      return { data: { applied: true, message: `${r.message}${verify}`, item: { ...item, status: 'applied' } } };
    } catch (err) { return { error: { code: 'INTERNAL', message: (err as Error).message } }; }
  });


  console.log('[IPC] Admin handlers registered');
}

/** Phase A (2026-08-26): 记忆衍生技能草稿审批 IPC。 */
export function initSkillIpc(db: Database.Database, memory: MemoryManager): void {
  ipcMain.handle('skills:listDrafts', async (_event, { projectId }: { projectId?: string }) => {
    try {
      const drafts = memory.listSkillDrafts(projectId || undefined, 50);
      return { data: { drafts } };
    } catch (err) { return { error: { code: 'INTERNAL', message: (err as Error).message } }; }
  });

  ipcMain.handle('skills:approve', async (_event, { draftId }: { draftId: string }) => {
    try {
      const result = await memory.approveSkill(draftId);
      if (!result) return { error: { code: 'NOT_FOUND', message: '技能草案不存在或已处理' } };
      return { data: result };
    } catch (err) { return { error: { code: 'INTERNAL', message: (err as Error).message } }; }
  });

  ipcMain.handle('skills:reject', async (_event, { draftId }: { draftId: string }) => {
    try {
      const rejected = memory.rejectSkill(draftId);
      return { data: { rejected } };
    } catch (err) { return { error: { code: 'INTERNAL', message: (err as Error).message } }; }
  });

  ipcMain.handle('skills:list', async (_event, input?: { limit?: unknown; offset?: unknown }) => {
    try {
      // zx_20261121_1 M3：全局 + 项目两张表并列，scope/project 字段如实上屏。
      // zx_20261218_9：改为 queryLocalSkills 统一 UNION 排序 + limit/offset/total/has_more（去掉旧 100/200 硬上限）；无参仍全量。
      return { data: queryLocalSkills(db as never, input) };
    } catch (err) { return { error: { code: 'INTERNAL', message: (err as Error).message } }; }
  });

  // zx_20261220_2 S2：技能「注入→调用→成败」只读漏斗（需求：一次问清零调用技能）。
  ipcMain.handle('skills:funnel', async (_event, input?: { projectId?: unknown; days?: unknown }) => {
    try {
      const projectId = typeof input?.projectId === 'string' ? input.projectId.trim() : '';
      const days = Number(input?.days);
      const data = querySkillFunnel(db as never, {
        ...(projectId ? { projectId } : {}),
        ...(Number.isFinite(days) && days > 0 ? { days } : {}),
      });
      return { data };
    } catch (err) { return { error: { code: 'INTERNAL', message: (err as Error).message } }; }
  });

  ipcMain.handle('skills:promote', async (_event, { id }: { id: string }) => {
    try {
      const before = db.prepare('SELECT project_id FROM wa_project_skills WHERE id = ?').get(id) as { project_id?: string } | undefined;
      const r = promoteProjectSkillToGlobal(db as never, id);
      if (!r.ok) {
        return { error: { code: r.code === 'DUPLICATE' ? 'CONFLICT' : r.code, message: r.message } };
      }
      try {
        recordAudit(db, {
          actorKind: 'local',
          action: 'skill.promote_global',
          targetType: 'skill',
          targetId: r.skill.id,
          detail: { name: r.skill.name, fromProject: before?.project_id ?? '' },
        });
      } catch { /* 审计写失败不改变提升结局 */ }
      return { data: { skill: r.skill } };
    } catch (err) { return { error: { code: 'INTERNAL', message: (err as Error).message } }; }
  });

  console.log('[IPC] Skill handlers registered');
}

/** Phase C (2026-08-28 zx_1): 记忆健康度聚合 + 样例标记 IPC（不新增机制，透出已有健康度 + 复用已有干预）。 */
export function initMemoryIpc(db: Database.Database, memory: MemoryManager): void {
  ipcMain.handle('admin:memoryHealth', async (_event, { projectId }: { projectId?: string }) => {
    try {
      let sql = `SELECT * FROM wa_memories WHERE ${MEM_LIVE_SQL}`;
      const params: unknown[] = [];
      if (projectId) { sql += ' AND project_id = ?'; params.push(projectId); }
      const rows = db.prepare(sql).all(...params) as Array<MemoryEntry & { is_exemplar?: number }>;

      const typeCounts: Record<string, number> = {};
      let conflictCount = 0;
      let exemplarCount = 0;
      let prospectCount = 0;
      let confidenceSum = 0;
      let confidenceN = 0;
      for (const m of rows) {
        typeCounts[m.memory_type] = (typeCounts[m.memory_type] || 0) + 1;
        if (m.is_exemplar) exemplarCount++;
        if (m.memory_type === 'prospective') prospectCount++;
        try {
          const ctx = JSON.parse(m.context_json || '{}') as { conflict_flag?: boolean; potential_conflict?: boolean };
          if (ctx.conflict_flag || ctx.potential_conflict) conflictCount++;
        } catch { /* 忽略非法 context_json */ }
        try {
          confidenceSum += memory.confidenceOf(m);
          confidenceN++;
        } catch { /* 单条计算失败跳过 */ }
      }
      const avgConfidence = confidenceN > 0 ? Math.round((confidenceSum / confidenceN) * 100) : 0;
      // zx_20261121_1 M2：草案已迁到 wa_project_skills；两表之和才是“待审批”的真数。
      const draftCount =
        (db.prepare("SELECT COUNT(*) as c FROM wa_skills WHERE status = 'draft'").get() as { c: number }).c +
        (db.prepare("SELECT COUNT(*) as c FROM wa_project_skills WHERE status = 'draft'").get() as { c: number }).c;
      const tripleCount = (db.prepare('SELECT COUNT(*) as c FROM wa_knowledge_triples').get() as { c: number }).c;

      return { data: {
        total: rows.length,
        typeCounts,
        avgConfidence,
        conflictCount,
        exemplarCount,
        prospectCount,
        draftCount,
        tripleCount,
      }};
    } catch (err) { return { error: { code: 'INTERNAL', message: (err as Error).message } }; }
  });

  ipcMain.handle('admin:markExemplar', async (_event, id: string) => {
    try {
      const row = db.prepare('SELECT id FROM wa_memories WHERE id = ?').get(id) as { id: string } | undefined;
      if (!row) return { error: { code: 'NOT_FOUND', message: '记忆不存在' } };
      memory.markExemplar(id, 'good');
      return { data: { id, marked: true } };
    } catch (err) { return { error: { code: 'INTERNAL', message: (err as Error).message } }; }
  });

  // zx_20261012_1 批一（M29）: 记忆子系统失败计数快照——空白即"一路无失败"，非 0 即如实告知坏在哪一环。
  ipcMain.handle('memory:failures', async () => {
    try {
      return { data: { failures: memoryFailureSnapshot() } };
    } catch (err) { return { error: { code: 'INTERNAL', message: (err as Error).message } }; }
  });

  // zx_20261018_3 批一: 注入账的读口——"注入 N 次 / 主动引用 M 次"从此有页面在念它。
  //   不传 projectId ⇒ 全库口径；传则按项目归集（与 `knowledge:stats` 同一套归法）。
  ipcMain.handle('memory:injectionStats', async (_event, input?: { projectId?: unknown }) => {
    try {
      const projectId = typeof input?.projectId === 'string' && input.projectId ? input.projectId : undefined;
      return { data: memoryInjectionStats(db, projectId) };
    } catch (err) { return { error: { code: 'INTERNAL', message: (err as Error).message } }; }
  });

  // zx_20261107_1 B4: 注入 ROI——来源合计全档可看；每任务明细先过 Team「审计视图」闸再查库。
  //   只读：不改写任何注入行、不降权、不删记忆。
  ipcMain.handle('memory:injectionRoi', async (_event, input?: { projectId?: unknown; limit?: unknown }) => {
    try {
      const projectId = typeof input?.projectId === 'string' && input.projectId ? input.projectId : undefined;
      const limit = typeof input?.limit === 'number' ? input.limit : undefined;
      return { data: injectionRoi(db, db, projectId, { limit }) };
    } catch (err) { return { error: { code: 'INTERNAL', message: (err as Error).message } }; }
  });

  // zx_20261218_12 S1「任务记忆回执：收口那一刻问一句」：本任务注入过的记忆 Top N（只读）。
  //   只读 `wa_context_injections`（source='memory'）+ LEFT JOIN `wa_memories`；
  //   旧库缺表 ⇒ `readable:false`（不抛、不把读不到当 0 条）。卡片回执区消费这一读口。
  ipcMain.handle('memory:taskInjectedMemories', async (_event, input?: { taskId?: unknown; limit?: unknown }) => {
    try {
      const taskId = typeof input?.taskId === 'string' ? input.taskId.trim() : '';
      if (!taskId) return { error: { code: 'BAD_REQUEST', message: '缺少 taskId' } };
      const limit = typeof input?.limit === 'number' ? input.limit : undefined;
      return { data: listTaskInjectedMemories(db, taskId, limit) };
    } catch (err) { return { error: { code: 'INTERNAL', message: (err as Error).message } }; }
  });

  // zx_20261206_1 S15「回执（shadow，只记录不生效）」：写一条「帮上了 / 误导了」。
  //   本轮不参与强度/排序；写入失败如实回错，不静默吞。
  ipcMain.handle('memory:feedback', async (_event, input?: { memoryId?: unknown; taskId?: unknown; verdict?: unknown }) => {
    try {
      const r = recordMemoryFeedback(db, input ?? {});
      if (!r.ok) return { error: { code: r.code, message: r.message } };
      return { data: { ok: true, id: r.id } };
    } catch (err) { return { error: { code: 'INTERNAL', message: (err as Error).message } }; }
  });

  // 只读计数（shadow 观察口径）；无筛选 ⇒ 全库。返回真 0，不是"读不到"。
  ipcMain.handle('memory:feedbackStats', async (_event, input?: { memoryId?: unknown; taskId?: unknown; projectId?: unknown }) => {
    try {
      const memoryId = typeof input?.memoryId === 'string' ? input.memoryId : undefined;
      const taskId = typeof input?.taskId === 'string' ? input.taskId : undefined;
      const projectId = typeof input?.projectId === 'string' ? input.projectId : undefined;
      return { data: memoryFeedbackStats(db, { memoryId, taskId, projectId }) };
    } catch (err) { return { error: { code: 'INTERNAL', message: (err as Error).message } }; }
  });

  // zx_20261218_12 S2「记忆回执效果上屏」：**既有唯一出口** `memoryFeedbackEffect` 的只读 IPC——
  //   原样返回该函数结果（含 `lastFeedbackAt`），**不在这里重算第二份**；无入参（全库口径）。
  ipcMain.handle('memory:feedbackEffect', async () => {
    try {
      return { data: memoryFeedbackEffect(db) };
    } catch (err) { return { error: { code: 'INTERNAL', message: (err as Error).message } }; }
  });

  // zx_20261122_1 M1「省·账」：模型实绩（只读、无闸）——从既有 last_model/执行账派生，不新增表。
  ipcMain.handle('models:performance', async (_event, input?: { projectId?: unknown; windowDays?: unknown }) => {
    try {
      const projectId = typeof input?.projectId === 'string' && input.projectId ? input.projectId : null;
      const windowDays = typeof input?.windowDays === 'number' ? input.windowDays : undefined;
      return { data: collectModelPerformance(db, { projectId, windowDays }) };
    } catch (err) { return { error: { code: 'INTERNAL', message: (err as Error).message } }; }
  });

  // zx_20261122_3 M7「实」：跨机实绩（按节点，只读）——数据源是远端回传的 metrics；无则不报假 0。
  ipcMain.handle('models:nodePerformance', async (_event, input?: { windowDays?: unknown }) => {
    try {
      const windowDays = typeof input?.windowDays === 'number' ? input.windowDays : undefined;
      return { data: collectNodeModelPerformance(db, { windowDays }) };
    } catch (err) { return { error: { code: 'INTERNAL', message: (err as Error).message } }; }
  });

  console.log('[IPC] Memory health handlers registered');
}
