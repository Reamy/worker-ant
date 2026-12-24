import type Database from 'better-sqlite3';
import { createRequire } from 'node:module';
import path from 'node:path';
import fs from 'node:fs';
import crypto from 'node:crypto';
import { TASK_TEMPLATES, LEGACY_TEMPLATE_SEED_HASHES, TEMPLATE_SEED_HASH_SETTING, templateSeedHash } from './core/task-templates.js';
import { PAUSE_REASON_STARTUP_SWEEP } from './core/pause-reason.js';
import { pauseTask } from './core/pause-task.js';
import { ansSeedCreds } from './core/ans-signed-request.js';
// zx_20261012_2 批一（策略可配）: 五个 policy.* 数值键的缺省由 `DEFAULT_POLICIES` 派生（不手抄数字）。
import { policySettingDefaults } from './core/policy-config.js';
// zx_20261005 M7: 试用起算点的键名与读取侧（`license.ts`）**同一处真源**——防"写 a 读 b"（承
//   `feedback_enum_value_sweep_readers` 的「第二落点」教训：本行是该键的**写入落点**，须引常量而非抄字面量）。
import { LICENSE_SETTING_KEYS } from './core/license.js';
// zx_20261016_4（道德经·善闭无关楗而不可开）: 试用起算点改为**两处锚点取早者**——库内那行 + 库外封印文件。
//   裁决是纯函数（`resolveTrialAnchor`），此处只做"取两处 → 写两处"；理由与诚实边界见该模块头注释。
import { TRIAL_ANCHOR_FILENAME, readSeal, resolveTrialAnchor, writeSeal } from './core/license-anchor.js';
// zx_20261018_3 批一: KG 主语一次性回填（纯 SQL，零依赖；rr 可直跑两次验幂等）。
import { backfillTripleSubjects } from './core/memory-kg-subjects.js';
// zx_20261023_4: 种子管理员邮箱与「首启自动登录」判据**同一处真源**——防"写 a 认 b"。
import { SEED_OWNER_EMAIL } from './core/local-owner.js';
// zx_20261029_2 M6「堵空档」：种子管理员同样是一席位——插入前须过本机账号闸
//   （与企业/邀请/自助注册同一扇门，不为"种子"另开一条绕过路径）。
import { resolveLicenseTier } from './core/license.js';
import { assertSeatAvailable, SeatLimitError } from './core/seat-quota.js';
// zx_20261029_2 M1: 设备品类归一的唯一真源（零依赖纯函数；此处只用它做旧行回填）。
import { kindClassOf } from './core/device-kind.js';
// zx_20261029_3 M3: 后台进程登记表的 DDL 真源（rr 夹具同引，防夹具与生产建表漂移）。
// zx_20261204_9 S1：旧库补 `tracking_only` 与回填的 SQL 也取同一份真源（见 background-jobs.ts）。
import {
  BACKGROUND_JOBS_DDL,
  BACKGROUND_JOBS_TRACKING_ONLY_COLUMN,
  BACKGROUND_JOBS_TRACKING_ONLY_BACKFILL,
} from './core/background-jobs.js';
// zx_20261124_1「准·常」：模型配置建议台账的 DDL 真源（单独模块，不把建议引擎的依赖拖进启动路径）。
import { MODEL_ADVISORIES_DDL } from './core/model-advisor-schema.js';
// zx_20261204_8 S6「简·留」：被压缩/被裁掉的**原文副本**留存表（DDL 真源在 core/context-payloads.ts，
//   与 DAO 同源，避免"建表一份、读写真源另一份"）。`CREATE TABLE IF NOT EXISTS` ⇒ 旧库自动补，无数据迁移。
import { CONTEXT_PAYLOAD_DDL } from './core/context-payloads.js';
import { PROJECT_NODES_DDL } from './core/project-node-policy.js';
// zx_20261112_1 B1: 岗位库 DDL 真源与内置种子幂等播种（rr 夹具同引 DDL）。
import { POSITIONS_DDL, seedBuiltinPositions, seedBuiltinPositionsV2 } from './core/positions.js';
// zx_20261120_3 M4「积·技」：岗位可调用技能表（DDL 真源在 position-skills.ts）。
import { POSITION_SKILLS_DDL } from './core/position-skills.js';
// zx_20261121_1 M1「属·表」：项目可调用技能表（DDL 真源在 project-skills.ts；rr 夹具同引）。
import { PROJECT_SKILLS_DDL, migrateLegacyProjectSkills } from './core/project-skills.js';
// zx_20261129_3 B1「我」：用户偏好第三记忆中心（DDL 与旧行迁移真源在 user-preferences-store.ts）。
import { USER_PREFERENCES_DDL, migrateLegacyUserPreferences } from './core/user-preferences-store.js';
// zx_20261120_1 M1: 岗位例行两表 DDL 真源（rr 夹具同引，防夹具与生产建表漂移）。
import { POSITION_ROUTINES_DDL } from './core/position-routines.js';
// zx_20261105_1 M1: 运行证据表 DDL 真源（rr 夹具同引，防夹具与生产建表漂移）。
import { RUNTIME_EVIDENCE_DDL } from './core/runtime-evidence.js';
// zx_20261202_2 O5：旧行时间格式幂等归一（ISO → SQLite 口径；只改格式不改时刻）。
import { normalizeSqlTimestamps } from './core/db-compat.js';
// zx_20261121_2 M4：设备联动规则/运行账 DDL 真源（rr 夹具同引）。
import { DEVICE_AUTOMATION_DDL } from './core/device-automation.js';
// zx_20261215_2 S2（定时任务·同源约束）：`wa_schedules` 表 DDL 真源在 core/schedule-engine.ts（S1 定），
//   此处接入生产建表；rr 夹具同引这一份（防夹具建表与生产漂移）。
import { WA_SCHEDULES_DDL } from './core/schedule-engine.js';
import { ensureAdEventsTable } from './core/ads/ad-store.js';
import { RELAY_APPROVALS_DDL } from './core/node-relay-approval.js';
// zx_20261215_4 S2（M-06）：三类定时机制统一——旧表/项目 cron 幂等迁入统一 wa_schedules + wa_schedule_runs。
import { migrateLegacySchedules } from './core/schedule-sync.js';
import { withTransaction } from './core/db-compat.js';

/**
 * zx_20261128_1 §33（用户 2026-11-28 点名「让真库套件不依赖原生模块」）：
 * 开库改为**惰性**加载驱动，并在**唯一一种情况**下退到 `node:sqlite`：
 *   进程用的 Node ABI 与磁盘上 `better_sqlite3.node` 的 ABI 不符
 *   （= 本机开着 `pnpm desktop:dev` 时，它把共享的 better-sqlite3 重建成了 Electron ABI）。
 *
 * 为什么必须惰性：以前是顶层 `import Database from 'better-sqlite3'`，**模块求值期**就去加载原生模块，
 * 于是任何"只为了拿 DDL/种子"而 import 本文件的 rr 脚本都会在 ABI 不符时当场崩——脚本一行没跑。
 *
 * 边界（不许扩大）：**只**在 ABI 不符时回退。其它加载失败（文件缺失、编译坏了、权限）一律原样抛出，
 * 否则会把真包装问题掩盖成"悄悄用了另一个驱动"。生产（Electron main）ABI 永远相符 ⇒ 该分支不会走到。
 */
let cachedCtor: unknown = null;

function openNodeSqlite(file: string): Database.Database {
  // 动态 import 是异步的，这里用 createRequire 同步取内建模块（node:sqlite 自 Node 22 起为内建）。
  const req = createRequire(import.meta.url);
  const { DatabaseSync } = req('node:sqlite') as { DatabaseSync: new (f: string) => unknown };
  const db = new DatabaseSync(file) as unknown as Database.Database & { exec(sql: string): unknown };
  // 补 better-sqlite3 的 `db.transaction(fn)`（差异只在一处真源：`core/db-compat.ts`）。
  return withTransaction(db) as unknown as Database.Database;
}

function openDefault(file: string): Database.Database {
  // 显式开关：受控回归一律走 node:sqlite（`run-rr-all.mjs` 会给子进程设它），
  //   这样"跑回归"与"本机是否开着 dev 桌面"彻底解耦，不再看 ABI 脸色。
  if (process.env.WA_DB_DRIVER === 'node-sqlite') return openNodeSqlite(file);
  if (cachedCtor) return new (cachedCtor as new (f: string) => Database.Database)(file);
  try {
    const req = createRequire(import.meta.url);
    const m = req('better-sqlite3') as { default?: unknown };
    const Ctor = (m.default ?? m) as new (f: string) => Database.Database;
    const db = new Ctor(file);
    cachedCtor = Ctor;
    return db;
  } catch (e) {
    const msg = String((e as Error)?.message ?? e);
    const isAbiMismatch = /NODE_MODULE_VERSION|was compiled against a different Node\.js version/i.test(msg);
    if (!isAbiMismatch) throw e;
    // ABI 不符：退到 Node 内建 node:sqlite（与本文件用到的库面 prepare/exec 同形）。
    // 只在本进程里生效，不落盘、不改磁盘上的 .node 文件。
    console.warn('[工蚁] better-sqlite3 与本进程 ABI 不符（dev 桌面开着时常见），本次改用 node:sqlite 打开数据库。');
    return openNodeSqlite(file);
  }
}

export function initDatabase(dataDir: string, dbName = 'worker-ant-server.db'): Database.Database {
  // 确保数据目录存在
  if (!fs.existsSync(dataDir)) {
    fs.mkdirSync(dataDir, { recursive: true });
  }

  const dbPath = path.join(dataDir, dbName);
  const db = openDefault(dbPath);
  // `db.exec('PRAGMA …')` 与 better-sqlite3 的 `.pragma(…)` 等价，且 node:sqlite 没有 `.pragma()`
  //   ⇒ 这里用两者通吃的写法（语义不变：仍是"开库即设 WAL + 外键约束"）。
  db.exec('PRAGMA journal_mode = WAL');
  db.exec('PRAGMA foreign_keys = ON');

  // ===== 核心表 =====
  db.exec(`
    CREATE TABLE IF NOT EXISTS wa_users (
      id TEXT PRIMARY KEY, email TEXT UNIQUE NOT NULL, name TEXT DEFAULT '',
      avatar_url TEXT, role TEXT DEFAULT 'viewer', auth_provider TEXT DEFAULT 'authjs',
      created_at TEXT DEFAULT (datetime('now'))
    );
    CREATE TABLE IF NOT EXISTS wa_projects (
      id TEXT PRIMARY KEY, name TEXT NOT NULL, description TEXT DEFAULT '',
      status TEXT DEFAULT 'active', cron_schedule TEXT, working_dir TEXT DEFAULT '',
      context_json TEXT DEFAULT '{}', sandbox_mode TEXT DEFAULT 'workspace',
      owner_id TEXT REFERENCES wa_users(id),
      cron_timezone TEXT DEFAULT 'Asia/Shanghai',
      autonomous_mode TEXT DEFAULT 'off',
      aggregate_version INTEGER DEFAULT 0,
      created_at TEXT DEFAULT (datetime('now')), updated_at TEXT DEFAULT (datetime('now'))
    );
    CREATE TABLE IF NOT EXISTS wa_project_members (
      project_id TEXT REFERENCES wa_projects(id), user_id TEXT REFERENCES wa_users(id),
      role TEXT DEFAULT 'developer', PRIMARY KEY (project_id, user_id)
    );
    CREATE TABLE IF NOT EXISTS wa_tasks (
      id TEXT PRIMARY KEY, project_id TEXT REFERENCES wa_projects(id),
      title TEXT NOT NULL, description TEXT DEFAULT '', status TEXT DEFAULT 'pending',
      context_json TEXT DEFAULT '{}', workflow_config TEXT DEFAULT '{}',
      priority INTEGER DEFAULT 0, depends_on TEXT DEFAULT '', parent_task_id TEXT DEFAULT '',
      source TEXT DEFAULT 'user', acceptance_criteria TEXT DEFAULT '',
      -- zx_20261112_1 B2（王阳明·知行合一）: 任务**指派给哪个岗位**。空串＝未指派（语义单一，
      --   不代表"某个空岗位"）。只存 id，名字由读面 LEFT JOIN wa_positions 现取。
      position_id TEXT NOT NULL DEFAULT '',
      -- zx_20261128_3 P1-c（RSI-6）：建议卡 → 立项任务的幂等键（improvement_card 来源）。
      source_ref TEXT NOT NULL DEFAULT '',
      -- zx_20261201_1 S6（F11 会话接力）：跨端线程键。空串＝不挂任何线程（存量语义不变）。
      thread_id TEXT NOT NULL DEFAULT '',
      -- zx_20261202_5 S6：契约六件里不在别处的三件（nullable = 未声明，不补默认值）。
      deadline_at TEXT,
      permission_scope TEXT,
      deliverable_format TEXT,
      aggregate_version INTEGER DEFAULT 0,
      created_at TEXT DEFAULT (datetime('now')), updated_at TEXT DEFAULT (datetime('now'))
    );
    CREATE TABLE IF NOT EXISTS wa_task_conversations (
      id TEXT PRIMARY KEY, task_id TEXT REFERENCES wa_tasks(id),
      role TEXT NOT NULL, content TEXT DEFAULT '', tool_calls TEXT,
      token_count INTEGER DEFAULT 0, created_at TEXT DEFAULT (datetime('now'))
    );
    CREATE TABLE IF NOT EXISTS wa_memories (
      id TEXT PRIMARY KEY, project_id TEXT REFERENCES wa_projects(id), task_id TEXT,
      content TEXT NOT NULL, embedding TEXT, memory_type TEXT DEFAULT 'episodic',
      importance REAL DEFAULT 0.5, reasoning TEXT DEFAULT '', source TEXT DEFAULT 'agent_execution',
      user_id TEXT DEFAULT '', valence TEXT DEFAULT 'neutral', context_json TEXT DEFAULT '{}',
      is_exemplar INTEGER DEFAULT 0, exemplar_type TEXT, exemplar_context TEXT, updated_at TEXT,
      created_at TEXT DEFAULT (datetime('now'))
    );
    -- zx_20261206_1 S15「记忆回执（shadow）」：只记录、不生效（不参与强度/召回排序）。
    --   独立表，不挂在 wa_memories 上——回执可以被回滚/忽略而不动记忆本体。
    CREATE TABLE IF NOT EXISTS wa_memory_feedback (
      id TEXT PRIMARY KEY, memory_id TEXT NOT NULL, task_id TEXT NOT NULL,
      verdict TEXT NOT NULL, created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS wa_im_channels (
      id TEXT PRIMARY KEY, channel_type TEXT NOT NULL, name TEXT DEFAULT '',
      config TEXT NOT NULL DEFAULT '{}', status TEXT DEFAULT 'active',
      created_at TEXT DEFAULT (datetime('now'))
    );
    CREATE TABLE IF NOT EXISTS wa_im_conversations (
      id TEXT PRIMARY KEY, channel_id TEXT REFERENCES wa_im_channels(id),
      external_user_id TEXT, project_id TEXT, message_json TEXT DEFAULT '{}',
      direction TEXT DEFAULT 'inbound', created_at TEXT DEFAULT (datetime('now')),
      -- zx_20260913 M1-4(海德格尔·在场 / 罗尔斯·同一把尺): 送达态写在「事」本身所在的行上。
      --   历史事实：出站行**只在发送成功后**落库 ⇒ 'sent' 是历史默认值，不伪造历史失败。
      --   status 仅对 direction='outbound' 有语义（界面据此渲染已送达/未送达）；inbound 行不据它说话。
      status TEXT DEFAULT 'sent', last_error TEXT DEFAULT '',
      -- 与 wa_im_outbox 的真关联：补发成功后据此把本行由 failed 翻回 sent（同一把尺）。
      outbox_id TEXT DEFAULT '',
      -- zx_20260930 M2-c(维特根斯坦·意义即使用 / 一实一名): 这一行**属于哪个任务**。
      --   空串的语义是"**本条无归属**"（手工回话/重发/入站寒暄），**不是**"归属为某个空的东西"。
      --   只在**真知道**时才写：出站通知行（sendImCompletionNotice 手里就有 taskId）与
      --   入站回复行（handleAgentReply 落 [IM回复] 那刻已知 task.id）。**不猜**——
      --   宁可少标一行，不可标错一行（故不叫 run_id、不做按时间/关键词的模糊匹配）。
      task_id TEXT DEFAULT '',
      -- zx_20261108_1 B3(维特根斯坦·意义即使用 / 管子·度量衡): IM 理解可核对——
      --   入站行记下「被当成什么（intent）/ 走了哪条路（route）/ 凭什么（route_reason）」。
      --   空串 = 旧行或该条未经意图判定；语义与迁移处的注释同一份（新库走 CREATE，老库走 ALTER）。
      intent TEXT DEFAULT '', route TEXT DEFAULT '', route_reason TEXT DEFAULT '',
      -- zx_20261110_1 B2: 这条理解有多确定（high/medium/low）。medium 的建单/启动**不直接执行**，
      --   先请用户确认——审计与界面据此看出"模型判了、但还没动手"。
      intent_confidence TEXT DEFAULT ''
    );
    CREATE TABLE IF NOT EXISTS wa_deliverables (
      id TEXT PRIMARY KEY, project_id TEXT REFERENCES wa_projects(id), task_id TEXT,
      type TEXT NOT NULL, name TEXT DEFAULT '', description TEXT DEFAULT '',
      file_path TEXT, registry_id TEXT, status TEXT DEFAULT 'draft',
      -- zx_20260924_1 M9-d(维特根斯坦·语言游戏 / 如实命名): 本表**没有 size 列**，且**刻意不加**——
      --   产出物的大小是**盘上文件的事实**（file_path → fs.statSync），不是登记那刻的笔录；
      --   台账里存一份会在文件被改后立刻变成**陈旧值**。故列表"大小"由 main 侧现场 stat
      --   （core/deliverable-size.ts 的 statSizeBytes），历史版本的大小才在 wa_deliverable_versions.size（见其注记）。
      -- ⚠ 本段是**模板字符串内的 SQL** ⇒ 注记里**不得出现反引号**（会提前闭合模板串）。
      created_at TEXT DEFAULT (datetime('now')), updated_at TEXT DEFAULT (datetime('now'))
    );
    CREATE TABLE IF NOT EXISTS wa_jobs (
      id TEXT PRIMARY KEY, type TEXT NOT NULL, payload TEXT DEFAULT '{}',
      status TEXT DEFAULT 'pending', retry_count INTEGER DEFAULT 0, max_retries INTEGER DEFAULT 3,
      scheduled_at TEXT, started_at TEXT, completed_at TEXT, error TEXT,
      created_at TEXT DEFAULT (datetime('now'))
    );
    CREATE TABLE IF NOT EXISTS wa_user_credentials (
      user_id TEXT PRIMARY KEY REFERENCES wa_users(id), password_hash TEXT NOT NULL,
      created_at TEXT DEFAULT (datetime('now'))
    );
    CREATE TABLE IF NOT EXISTS wa_oauth_accounts (
      user_id TEXT REFERENCES wa_users(id), provider TEXT NOT NULL,
      provider_account_id TEXT NOT NULL, created_at TEXT DEFAULT (datetime('now')),
      PRIMARY KEY (provider, provider_account_id)
    );
    CREATE TABLE IF NOT EXISTS wa_knowledge_triples (
      id TEXT PRIMARY KEY, project_id TEXT REFERENCES wa_projects(id),
      subject TEXT NOT NULL, predicate TEXT NOT NULL, object TEXT NOT NULL,
      confidence REAL DEFAULT 0.5, source TEXT DEFAULT 'agent_extraction',
      created_at TEXT DEFAULT (datetime('now'))
    );
    CREATE TABLE IF NOT EXISTS wa_deliverable_versions (
      id TEXT PRIMARY KEY, deliverable_id TEXT REFERENCES wa_deliverables(id),
      file_path TEXT NOT NULL, content_snapshot TEXT NOT NULL,
      -- zx_20260924_1 M9-d / §1.17：**本列是字符数，不是字节数**（写入方是 content.length，见 tools/write.ts）。
      --   列名 size 是历史遗留，按 V-9(b) 裁定**保留不改**，换算只在**展示层**做（DeliverablesPage 版本弹窗）。
      --   实测偏差：中文文档约 1.56 B/字符（v61: 21886 字符 vs 盘上 34167 字节），故不可当字节直读。
      size INTEGER NOT NULL,
      version INTEGER NOT NULL DEFAULT 1, changed_by TEXT,
      created_at TEXT DEFAULT (datetime('now'))
    );
    CREATE TABLE IF NOT EXISTS wa_invite_tokens (
      id TEXT PRIMARY KEY, token TEXT UNIQUE NOT NULL, created_by TEXT REFERENCES wa_users(id),
      created_at TEXT DEFAULT (datetime('now')), expires_at TEXT NOT NULL,
      used_by TEXT, used_at TEXT
    );
    CREATE TABLE IF NOT EXISTS wa_audit_trail (
      id TEXT PRIMARY KEY, task_id TEXT NOT NULL, project_id TEXT,
      event_type TEXT NOT NULL, event_data TEXT DEFAULT '{}',
      created_at TEXT DEFAULT (datetime('now'))
    );
    -- zx_20261017_1 批二（管子·度量衡 / 维特根斯坦·意义即使用）: 团队审计视图的**新账**。
    --   为何**不复用** wa_audit_trail：后者 task_id NOT NULL，装不下"改节点档位 / 激活许可 / 分享库件"
    --   这类**非任务事件**；硬塞一个占位 task_id 就是把两件事混成一本账。
    --   actor_kind: local（本机用户动作）/ node（网络内他机在本机的动作，如中继派活）/ system；
    --   action 是机器可读动词（node.update / node.dispatch / team.library.share / license.activate）。
    --   读写语义单一真源在 core/audit-log.ts（本处只建表）。
    CREATE TABLE IF NOT EXISTS wa_audit_events (
      id TEXT PRIMARY KEY, actor_kind TEXT NOT NULL DEFAULT '', actor_ref TEXT NOT NULL DEFAULT '',
      action TEXT NOT NULL, target_type TEXT NOT NULL DEFAULT '', target_id TEXT NOT NULL DEFAULT '',
      detail_json TEXT NOT NULL DEFAULT '{}', created_at TEXT DEFAULT (datetime('now'))
    );
    CREATE TABLE IF NOT EXISTS wa_event_log (
      id INTEGER PRIMARY KEY AUTOINCREMENT, event_id TEXT UNIQUE NOT NULL,
      event_type TEXT NOT NULL, aggregate_type TEXT NOT NULL, aggregate_id TEXT NOT NULL,
      aggregate_version INTEGER NOT NULL DEFAULT 1, payload TEXT NOT NULL DEFAULT '{}',
      metadata TEXT DEFAULT '{}', occurred_at TEXT NOT NULL,
      created_at TEXT DEFAULT (datetime('now'))
    );
    CREATE TABLE IF NOT EXISTS wa_skills (
      id TEXT PRIMARY KEY, name TEXT UNIQUE NOT NULL, description TEXT DEFAULT '',
      category TEXT DEFAULT 'custom', enabled INTEGER DEFAULT 1, version INTEGER DEFAULT 1,
      config TEXT DEFAULT '{}', created_at TEXT DEFAULT (datetime('now')),
      updated_at TEXT DEFAULT (datetime('now'))
    );
    CREATE TABLE IF NOT EXISTS wa_approvals (
      id TEXT PRIMARY KEY, project_id TEXT NOT NULL,
      command_fingerprint TEXT NOT NULL,
      kind TEXT DEFAULT 'command',
      approved_at TEXT DEFAULT (datetime('now')),
      UNIQUE(project_id, kind, command_fingerprint)
    );
    CREATE TABLE IF NOT EXISTS wa_task_templates (
      id TEXT PRIMARY KEY, name TEXT NOT NULL, category TEXT DEFAULT 'custom',
      description TEXT DEFAULT '', subtasks TEXT DEFAULT '[]', keywords TEXT DEFAULT '[]',
      status TEXT DEFAULT 'active', priority INTEGER DEFAULT 0,
      source TEXT DEFAULT 'user', match_count INTEGER DEFAULT 0,
      created_at TEXT DEFAULT (datetime('now')), updated_at TEXT DEFAULT (datetime('now'))
    );
    -- zx_20261022_3 批十二（信·名实）：**任务自有文件账**。
    --   多 agent 共写一树时，"这行脏是谁写的"没有账就只能全仓判（真标本：任务被 64 项他人改动拦住提交）。
    --   写口只有 write_file / edit_file（tools/write.ts），读面是 core/task-file-ledger.ts 一处真源。
    CREATE TABLE IF NOT EXISTS wa_task_files (
      task_id TEXT NOT NULL,
      path TEXT NOT NULL,
      via TEXT DEFAULT '',
      first_at TEXT DEFAULT (datetime('now')),
      last_at TEXT DEFAULT (datetime('now')),
      PRIMARY KEY (task_id, path)
    );
    CREATE INDEX IF NOT EXISTS idx_wa_task_files_task ON wa_task_files(task_id);
    -- zx_20261028_2 M1（为学日益，为道日损）：世界模型快照**原文**不与任务上下文同居。
    --   病根（真标本 f021a2a4）：ctx 217,629 B 里 198,036 B 是一份从未被比对的 before
    --   （收口路不经过审计，after 恒缺）；全库同类载荷 28.3 MB / 31.3 MB。
    --   ctx 只留引用摘要（ref/timestamp/fileCount/truncated），原文按引用取。
    CREATE TABLE IF NOT EXISTS wa_world_snapshots (
      id TEXT PRIMARY KEY,
      task_id TEXT NOT NULL,
      kind TEXT NOT NULL,
      captured_at TEXT NOT NULL,
      file_count INTEGER NOT NULL DEFAULT 0,
      truncated INTEGER NOT NULL DEFAULT 0,
      payload_json TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    -- zx_20261030_1 M6（大野耐一·现地现物 / 艾宾浩斯·遗忘曲线）: 项目知识**增量水位**。
    --   last_event_id = 本项目已吸收到 wa_event_log.id 的哪一行（缺行 ⇒ 0 ⇒ 首次从全史起读）；
    --   只前移、不回退（语义单一真源 core/knowledge-watermark.ts 的 advanceWatermark）。
    --   wa_event_log **没有 project_id 列**，项目归属由 knowledge-watermark.ts 的
    --   event_projects CTE 一处推导（aggregate_type/aggregate_id → payload/metadata → 任务归属）。
    CREATE TABLE IF NOT EXISTS wa_knowledge_watermarks (
      project_id TEXT PRIMARY KEY,
      last_event_id INTEGER NOT NULL DEFAULT 0,
      last_run_at TEXT NOT NULL DEFAULT (datetime('now')),
      last_event_at TEXT NOT NULL DEFAULT ''
    );
  `);

  // ===== 索引 =====
  db.exec(`
    CREATE INDEX IF NOT EXISTS idx_wa_tasks_project ON wa_tasks(project_id);
    CREATE INDEX IF NOT EXISTS idx_wa_tasks_status ON wa_tasks(status);
    CREATE INDEX IF NOT EXISTS idx_wa_conv_task ON wa_task_conversations(task_id);
    CREATE INDEX IF NOT EXISTS idx_wa_memories_project ON wa_memories(project_id);
    CREATE INDEX IF NOT EXISTS idx_wa_memories_importance ON wa_memories(importance);
    -- zx_20261206_1 S15：回执按记忆 / 按任务两条读法各一索引（shadow 观察口径）。
    CREATE INDEX IF NOT EXISTS idx_wa_memory_feedback_memory ON wa_memory_feedback(memory_id);
    CREATE INDEX IF NOT EXISTS idx_wa_memory_feedback_task ON wa_memory_feedback(task_id);
    CREATE INDEX IF NOT EXISTS idx_wa_jobs_status ON wa_jobs(status);
    CREATE INDEX IF NOT EXISTS idx_wa_jobs_scheduled ON wa_jobs(scheduled_at);
    CREATE INDEX IF NOT EXISTS idx_wa_kg_project ON wa_knowledge_triples(project_id);
    CREATE INDEX IF NOT EXISTS idx_wa_kg_subject ON wa_knowledge_triples(subject);
    CREATE INDEX IF NOT EXISTS idx_wa_kg_object ON wa_knowledge_triples(object);
    CREATE INDEX IF NOT EXISTS idx_wa_deliverables_project ON wa_deliverables(project_id);
    CREATE INDEX IF NOT EXISTS idx_wa_im_conv_channel ON wa_im_conversations(channel_id);
    CREATE INDEX IF NOT EXISTS idx_audit_task ON wa_audit_trail(task_id);
    CREATE INDEX IF NOT EXISTS idx_audit_type ON wa_audit_trail(event_type);
    -- zx_20261017_1 批二: 审计视图按时间倒序分页 / 按动作筛选（两处读法各一索引）。
    CREATE INDEX IF NOT EXISTS idx_audit_events_time ON wa_audit_events(created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_audit_events_action ON wa_audit_events(action, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_event_aggregate ON wa_event_log(aggregate_type, aggregate_id);
    CREATE INDEX IF NOT EXISTS idx_event_type_time ON wa_event_log(event_type, occurred_at);
    CREATE INDEX IF NOT EXISTS idx_event_correlation ON wa_event_log(json_extract(metadata, '$.correlation_id'));
    CREATE INDEX IF NOT EXISTS idx_deliv_versions ON wa_deliverable_versions(deliverable_id, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_wa_world_snapshots_task ON wa_world_snapshots(task_id, kind);
  `);

  // ===== 迁移（兼容旧表无列的情况） =====
  const migrations = [
    "ALTER TABLE wa_tasks ADD COLUMN depends_on TEXT DEFAULT ''",
    "ALTER TABLE wa_projects ADD COLUMN working_dir TEXT DEFAULT ''",
    "ALTER TABLE wa_tasks ADD COLUMN parent_task_id TEXT DEFAULT ''",
    "ALTER TABLE wa_tasks ADD COLUMN source TEXT DEFAULT 'user'",
    "ALTER TABLE wa_tasks ADD COLUMN acceptance_criteria TEXT DEFAULT ''",
    "ALTER TABLE wa_memories ADD COLUMN reasoning TEXT DEFAULT ''",
    "ALTER TABLE wa_memories ADD COLUMN source TEXT DEFAULT 'agent_execution'",
    "ALTER TABLE wa_memories ADD COLUMN updated_at TEXT",
    "ALTER TABLE wa_memories ADD COLUMN user_id TEXT DEFAULT ''",
    "ALTER TABLE wa_memories ADD COLUMN valence TEXT DEFAULT 'neutral'",
    "ALTER TABLE wa_memories ADD COLUMN context_json TEXT DEFAULT '{}'",
    "ALTER TABLE wa_memories ADD COLUMN is_exemplar INTEGER DEFAULT 0",
    "ALTER TABLE wa_memories ADD COLUMN exemplar_type TEXT",
    "ALTER TABLE wa_memories ADD COLUMN exemplar_context TEXT",
    "ALTER TABLE wa_projects ADD COLUMN cron_timezone TEXT DEFAULT 'Asia/Shanghai'",
    "ALTER TABLE wa_projects ADD COLUMN autonomous_mode TEXT DEFAULT 'off'",
    "ALTER TABLE wa_projects ADD COLUMN context_json TEXT DEFAULT '{}'",
    "ALTER TABLE wa_projects ADD COLUMN sandbox_mode TEXT DEFAULT 'workspace'",
    "ALTER TABLE wa_tasks ADD COLUMN aggregate_version INTEGER DEFAULT 0",
    // zx_20261202_5 S6：契约六件之三（旧库补列；新库由 CREATE TABLE 建出）。
    "ALTER TABLE wa_tasks ADD COLUMN deadline_at TEXT",
    "ALTER TABLE wa_tasks ADD COLUMN permission_scope TEXT",
    "ALTER TABLE wa_tasks ADD COLUMN deliverable_format TEXT",
    "ALTER TABLE wa_projects ADD COLUMN aggregate_version INTEGER DEFAULT 0",
    // Phase 1.3: 记忆访问追踪
    "ALTER TABLE wa_memories ADD COLUMN use_count INTEGER DEFAULT 0",
    "ALTER TABLE wa_memories ADD COLUMN last_used_at TEXT",
    // Phase 2.2: 相似记忆关联
    "ALTER TABLE wa_memories ADD COLUMN similar_to TEXT DEFAULT ''",
    // Phase 1.2: 实践反馈
    "ALTER TABLE wa_memories ADD COLUMN last_reinforced_at TEXT",
    // Phase 2.1: 元记忆——实践成败计数（经验可靠性）
    "ALTER TABLE wa_memories ADD COLUMN success_count INTEGER DEFAULT 0",
    "ALTER TABLE wa_memories ADD COLUMN failure_count INTEGER DEFAULT 0",
    // Phase 4 文件审批: wa_approvals 加 kind 区分命令/路径审批
    "ALTER TABLE wa_approvals ADD COLUMN kind TEXT DEFAULT 'command'",
    // Phase A (2026-08-26): 技能草稿——project_id 作用域 + status 审批状态
    "ALTER TABLE wa_skills ADD COLUMN project_id TEXT",
    "ALTER TABLE wa_skills ADD COLUMN status TEXT DEFAULT 'draft'",
    // zx_20260905 批5 (2026-09-05): 质量可聚合口径——completion_quality.score 提升为列(可 SQL 聚合均质/趋势)，并回填存量
    "ALTER TABLE wa_tasks ADD COLUMN quality_score REAL",
    "UPDATE wa_tasks SET quality_score = CAST(JSON_EXTRACT(context_json, '$.completion_quality.score') AS REAL) WHERE context_json LIKE '%completion_quality%' AND quality_score IS NULL",
    // zx_20260906 批1 (2026-09-06): 成果经络——wa_deliverables 补 updated_at（建表曾缺列而多处 SET/SELECT，fresh DB/重置即断；实时库因历史建表含列而正常，此处幂等对齐）
    "ALTER TABLE wa_deliverables ADD COLUMN updated_at TEXT",
    // zx_20260908 M2(B2b): 主要成果标记——wa_deliverables 补 is_primary(0/1，人工可标；项目成果交付单/产出物页星标)
    "ALTER TABLE wa_deliverables ADD COLUMN is_primary INTEGER DEFAULT 0",
    // zx_20260909_1 M3(C1 空性·假名): per-doc 验收位——wa_deliverables 补 acceptance_verified(0/1, 打标时机见 markDocAcceptanceVerified;
    //   展示从"任务 ctx 扇出"改"doc 级如实", 同任务多 doc 各显各的 ✓)
    "ALTER TABLE wa_deliverables ADD COLUMN acceptance_verified INTEGER DEFAULT 0",
    // zx_20261110_2 B6「核」：打标**凭的是什么**——`criteria:<ref>` 表示该成果的验收来自判据路径的
    //   跨任务/快照解析（`markTaskVerifiedVia` 唯一写口）；空/NULL = 走任务级验收账（既有口径）。
    "ALTER TABLE wa_deliverables ADD COLUMN verified_via TEXT",
    // zx_20260912 M3(管子·度量衡 / 王阳明·知行合一): 出站补发账**记因**——此前表只有"未送达 N 条", 答不出"为什么没送到"。
    //   last_error=最近一次失败的真原因(具体原因优先, 无则 NULL 如实显示"原因未记录"); last_attempt_at=最近一次尝试时刻(UTC 秒级)。
    "ALTER TABLE wa_im_outbox ADD COLUMN last_error TEXT",
    "ALTER TABLE wa_im_outbox ADD COLUMN last_attempt_at TEXT",
    // zx_20260913 M1-4(海德格尔·在场 / 罗尔斯·同一把尺): 出站送达回执——此前 wa_im_conversations 无 status 列,
    //   且出站行只在成功时落库 ⇒ 发送失败在对话视图里**静默缺席**(同一件事在补发账有行、在对话里没有两种说法)。
    //   默认值 'sent' 与历史事实一致(历史上只落成功行), 不伪造历史失败; outbox_id 让补发成功能翻转本行。
    "ALTER TABLE wa_im_conversations ADD COLUMN status TEXT DEFAULT 'sent'",
    "ALTER TABLE wa_im_conversations ADD COLUMN last_error TEXT DEFAULT ''",
    "ALTER TABLE wa_im_conversations ADD COLUMN outbox_id TEXT DEFAULT ''",
    // zx_20260924 M4: 出站媒体件的两列（既有库补列；语义见上方建表注释）。
    "ALTER TABLE wa_im_outbox ADD COLUMN media_path TEXT",
    "ALTER TABLE wa_im_outbox ADD COLUMN media_kind TEXT",
    // zx_20261110_1 B7(维特根斯坦·意义即使用): 补发账终态可关闭——关闭时刻与理由留痕（不物理删）。
    "ALTER TABLE wa_im_outbox ADD COLUMN dismissed_at TEXT",
    "ALTER TABLE wa_im_outbox ADD COLUMN dismiss_reason TEXT",
    // zx_20260930 M2-c(维特根斯坦·意义即使用 / 一实一名): 这一行**属于哪个任务**。
    //   语义见上方建表注释：空串=**本条无归属**（不猜）；只在真知道的两处写。
    "ALTER TABLE wa_im_conversations ADD COLUMN task_id TEXT DEFAULT ''",
    // zx_20260930 M8(空性·无常 / 维特根斯坦·一个规则一处): 墓碑三列——删除从「物理删」改「留痕」。
    //   病根：`DELETE FROM wa_memories` 删掉行，"这条被删过"这一事实随之消失 ⇒ 机器下次照样原样重提取。
    //   三列语义单一真源在 `core/memory-lifecycle.ts`（哨兵/缘由词表/指纹算法全在那里），此处只补列。
    //   deleted_fingerprint 存在 ⇒ 内容指纹；写入语句形状唯一，见 memory-lifecycle.ts 的 TOMBSTONE_UPDATE_SQL。
    "ALTER TABLE wa_memories ADD COLUMN deleted_at TEXT",
    "ALTER TABLE wa_memories ADD COLUMN deleted_reason TEXT DEFAULT ''",
    "ALTER TABLE wa_memories ADD COLUMN deleted_fingerprint TEXT DEFAULT ''",
    // zx_20261012_1 批四: 示例项目隔离列——`1` = 一键载入的示例项目（可一键删除、GUI 打「示例」徽标），
    //   真实项目恒 `0`。删除只认 `is_sample=1` 且固定 id，绝不误删用户数据。值域与语义单一真源在
    //   `core/sample-project.ts`（本处只补列，不在此复述判定）。
    "ALTER TABLE wa_projects ADD COLUMN is_sample INTEGER DEFAULT 0",
    // zx_20261122_3 M1「随」: 项目知识随任务跨机开关——`1` = 开启（Team 档才可开），缺省 `0`。
    //   语义单一真源在 `core/cross-node-knowledge.ts`（`readProjectTravelEnabled` 是唯一读口）；
    //   写口 `project:setKnowledgeTravel` 开时过 Team 闸，**关永不挂闸**。
    "ALTER TABLE wa_projects ADD COLUMN knowledge_travel INTEGER DEFAULT 0",
    // zx_20261014_1 批二（道德经·名可名非常名）: 设备别名列——**用户叫它的名**，与 `name`（设备自述名）
    //   并存。语义单一真源在 `core/device-registry.ts`（`setDeviceAlias` 是唯一写点；`upsertDiscovered`
    //   **绝不写它**——发现只刷新自述，不覆盖人的叫法，同 `authorized` 待遇）。
    "ALTER TABLE wa_devices ADD COLUMN alias TEXT DEFAULT ''",
    // zx_20261015_3 批三（道德经·知止不殆）: 设备**在线态**列——`NULL`=未知 / `1`=在 / `0`=不在（**三态**）。
    //   语义单一真源在 `core/device-registry.ts`（`setDeviceOnline` 是唯一写点）；**只由可用性事件（LWT/avty 主题）驱动**，
    //   **绝不**从 discovery 载荷推断在线（retain 会重放旧值）。`last_seen`（"我们何时见过"）**不**冒充"它此刻在"。
    "ALTER TABLE wa_devices ADD COLUMN online INTEGER",
    // zx_20261016_2（维特根斯坦·意义即用法 / 管子·度量衡）: 控制留痕的**发起者**两列——三个控制入口
    //   （任务工具 / 面板手动 / 外部终端经门）此前只有任务那一路留得下"是谁"，另两路长相全同、认不出人。
    //   `actor_kind` ∈ {'task','panel','external'}（空串=历史行/认不出，**如实不猜**）；`actor_ref` = 稳定 id
    //   （`task` ⇒ task_id，`external` ⇒ terminal_id，`panel` ⇒ 空）。语义单一真源在 `core/device-registry.ts`
    //   （`runDeviceControl` 收 `actor` 后一处落账）；面板**读时现查**名字，**不留渲染快照**（承 zx_20261014_3）。
    "ALTER TABLE wa_device_actions ADD COLUMN actor_kind TEXT DEFAULT ''",
    "ALTER TABLE wa_device_actions ADD COLUMN actor_ref TEXT DEFAULT ''",
    // zx_20261018_1 批一（庄子·不预设 / 管子·度量衡）: 外部终端**授权到期**列——批准不再等于永久，
    //   缺省 90 天（语义单一真源 `core/external-terminals.ts` 的 `GRANT_TTL_DAYS_DEFAULT`）。
    //   `NULL` = 长期（显式 `ttlDays:0`）或本轮之前的旧行（旧批准**如实保留为长期**，不回溯判过期——
    //   事前无人承诺过期限，事后加判据等于改契约）。
    "ALTER TABLE wa_external_terminals ADD COLUMN grant_expires_at TEXT",
    // zx_20261018_1 批三（维特根斯坦·意义即用法 / 庄子·不预设）: 设备**房间**列——人在面板上指派的地方名
    //   （显式数据，**不猜**：发现只会填空白，绝不覆盖用户已设值）。空串＝未分配（**不是**"未知房间"，
    //   也**不**拿发现提示冒充）。语义单一真源 `core/device-registry.ts`（`setDeviceRoom` 是唯一写口）。
    "ALTER TABLE wa_devices ADD COLUMN room TEXT DEFAULT ''",
    // zx_20261018_1 批五（王阳明·知行合一 / 维特根斯坦·意义即用法）: 预期计划来路列——审计行与
    //   `wa_intent_plans` 一一对得上（"这件事是按哪份计划做的"）。空串＝非意图路（点按/工具直调）。
    "ALTER TABLE wa_device_actions ADD COLUMN plan_id TEXT DEFAULT ''",
    // zx_20261217_4 S3（管子·度量衡 / 大野耐一·自働化）: 控制审计的**第几次尝试**列——有界重试下
    //   每次尝试各落一行（`attempt=1` 首次、`attempt=2` 重试那一次），审计与事件双溯源可查。
    //   语义单一真源在 `core/device-registry.ts` 的 `recordDeviceAction`（唯一审计写口）。
    "ALTER TABLE wa_device_actions ADD COLUMN attempt INTEGER NOT NULL DEFAULT 1",
    // zx_20261018_3 批一（王阳明·知行合一 / 维特根斯坦·意义即用法）: 注入与使用**分账**。
    //   `use_count` 只记"模型主动取用"（`memory_search` 显式检索）；注入上下文另记这两列——
    //   此前注入直接把 `use_count + 1`，"见过"与"用过"一个数，注入越勤的记忆越像"被用过"。
    "ALTER TABLE wa_memories ADD COLUMN injected_count INTEGER DEFAULT 0",
    "ALTER TABLE wa_memories ADD COLUMN last_injected_at TEXT",
    // zx_20261023_5 批四（维特根斯坦·意义即用法 / 罗尔斯·无知之幕）: 配对申请**来路**——
    //   `remote` = 终端自己敲门（入站门），`lan` = 工蚁 mDNS 浏览到后由用户在面板发起。
    //   面板与 IM 通知据此如实说明"它怎么来的"；缺列时读口按 `remote` 兜底，不影响配对。
    "ALTER TABLE wa_external_terminals ADD COLUMN source TEXT DEFAULT 'remote'",
    // zx_20261106_3 B7（维特根斯坦·意义即用法）: 发现时门牌自报的**意图**列（JSON 字符串数组）。
    //   协商结果**读时现算**（`core/terminal-negotiation.ts`），本列只存事实、不存结论；
    //   缺列/坏 JSON 一律按"未声明意图"兜底（走 invoke），不影响配对。
    "ALTER TABLE wa_external_terminals ADD COLUMN card_intents_json TEXT DEFAULT ''",
    // zx_20261029_2 M1（庄子·不预设）: 设备**派生类目**列——`kind` 是设备自述（原样保留），
    //   `kind_class` 是归一后的可执行品类（唯一计算真源 `core/device-kind.ts`）。
    //   旧行由建表之后的 `backfillDeviceKindClasses` 一次性回填；读口亦按自述兜底，空串不冒充品类。
    "ALTER TABLE wa_devices ADD COLUMN kind_class TEXT NOT NULL DEFAULT ''",
    // zx_20261101_2 M2（王阳明·知行合一）: 设备影子·**期望态**列（独立于 `status_json`）。
    //   `desired_json` 只记"最近一次成功下发"与回读核验（`reported_at` / `verify_error`）；
    //   `status_json` 仍记控制快照与实时态——两类数据分列，互不覆盖（承 zx_20261018_1 批四）。
    //   语义单一真源 `core/device-registry.ts`（`setDeviceDesired` 唯一写口）。
    "ALTER TABLE wa_devices ADD COLUMN desired_json TEXT",
    // zx_20261106_1 M1（道德经·知不知，上 / 维特根斯坦·意义即使用）: 通知意图账**结果列**——
    //   单行表达「意图 → 结果」，词表真源 `NOTIFY_OUTCOMES`（core/im/im-notify-log.ts）。
    //   旧库缺列时写入侧**降级写旧形状**、查询侧回退旧谓词（绝不因缺列丢通知）。
    "ALTER TABLE wa_im_notify_log ADD COLUMN outcome TEXT DEFAULT ''",
    "ALTER TABLE wa_im_notify_log ADD COLUMN detail TEXT DEFAULT ''",
    // zx_20261108_1 B3（维特根斯坦·意义即使用 / 管子·度量衡）: IM 理解可核对——
    //   入站行记下「被当成什么（intent）/ 走了哪条路（route）/ 凭什么（route_reason）」。
    //   空串 = 旧行或该条未经意图判定（上下文分支另有 route，见 `im-intent.ts` 的 ImRoute）。
    "ALTER TABLE wa_im_conversations ADD COLUMN intent TEXT DEFAULT ''",
    "ALTER TABLE wa_im_conversations ADD COLUMN route TEXT DEFAULT ''",
    "ALTER TABLE wa_im_conversations ADD COLUMN route_reason TEXT DEFAULT ''",
    // zx_20261110_1 B2: 置信度落库——medium 的建单/启动先确认再执行，这一列是"为什么没直接做"的证据。
    //   写入侧缺列时降级回三列写（`markInboundDecision`），不因一个可选列丢掉整行理解。
    "ALTER TABLE wa_im_conversations ADD COLUMN intent_confidence TEXT DEFAULT ''",
    // zx_20261112_1 B2（王阳明·知行合一 / 维特根斯坦·意义即使用）: 任务指派岗位列——空串=未指派。
    //   语义单一真源在 `core/positions.ts`（`resolveTaskPosition` 校验可用性，`positionBlock` 出注入块）。
    "ALTER TABLE wa_tasks ADD COLUMN position_id TEXT NOT NULL DEFAULT ''",
    // zx_20261128_3 P1-c：建议卡立项的幂等键（旧库补列；新库由 CREATE TABLE 建出）。
    "ALTER TABLE wa_tasks ADD COLUMN source_ref TEXT NOT NULL DEFAULT ''",
    // zx_20261201_1 S6（F11 会话接力）：`thread_id` —— 同一个"我"在不同端上做的事，挂到**同一条线**上。
    //   空串＝没有跨端线程（桌面自发的任务，今天的行为逐字不变）；有值＝端协议透传进来的线。
    //   判据与回放上限在 `core/presence-router.ts`（`replayThread`），本列只负责"存得住"。
    "ALTER TABLE wa_tasks ADD COLUMN thread_id TEXT NOT NULL DEFAULT ''",
    // zx_20261113_1 B2（托尔文·情景 vs 语义 / 夏克特·错误归因）: 岗位经验**可迁移**标记与来源边界。
    //   项目摘要不冒充岗位规范：source=summary / reusable=0 的候选留档但不注入、不晋升。
    //   老库的 source 列已由 zx_20261112_1 建出（本次不重复加列），只补四个新列 + 旧值归一。
    "ALTER TABLE wa_position_lessons ADD COLUMN reusable INTEGER NOT NULL DEFAULT 0",
    "ALTER TABLE wa_position_lessons ADD COLUMN promoted_to TEXT",
    "ALTER TABLE wa_position_lessons ADD COLUMN promoted_at TEXT",
    "ALTER TABLE wa_position_lessons ADD COLUMN origin TEXT NOT NULL DEFAULT 'local'",
    // zx_20261120_3 M3「积·命」：生命周期列（旧库补列；新库由 POSITIONS_DDL 建出）。
    "ALTER TABLE wa_position_lessons ADD COLUMN applies_to TEXT NOT NULL DEFAULT ''",
    "ALTER TABLE wa_position_lessons ADD COLUMN verified_at TEXT",
    "ALTER TABLE wa_position_lessons ADD COLUMN superseded_by TEXT",
    "ALTER TABLE wa_position_lessons ADD COLUMN retired_at TEXT",
    "ALTER TABLE wa_position_lessons ADD COLUMN retire_reason TEXT NOT NULL DEFAULT ''",
    // zx_20261120_3 M4「积·技」：岗位包导入回执增技能计数（旧库补列；新库由 POSITIONS_DDL 建出）。
    "ALTER TABLE wa_position_imports ADD COLUMN added_skills INTEGER NOT NULL DEFAULT 0",
    "ALTER TABLE wa_position_imports ADD COLUMN skipped_skills INTEGER NOT NULL DEFAULT 0",
    "UPDATE wa_position_lessons SET source = 'summary' WHERE source = 'task_close'",
    // zx_20261115_1 M1「职」: 岗位从四段自由文本长出三项**能约束执行**的设置（工具面 / MCP / 沙箱）
    //   与一项派单开关（参与跨机派单）。缺省值与"未设置"语义一一对应：空数组=沿用默认，空串=继承项目。
    //   每个字段的**唯一读口**写在 `core/positions.ts` 顶部注记与方案 §M1；无读口不加列。
    "ALTER TABLE wa_positions ADD COLUMN tools_json TEXT NOT NULL DEFAULT '[]'",
    "ALTER TABLE wa_positions ADD COLUMN mcp_json TEXT NOT NULL DEFAULT '[]'",
    "ALTER TABLE wa_positions ADD COLUMN sandbox_scope TEXT NOT NULL DEFAULT ''",
    "ALTER TABLE wa_positions ADD COLUMN participate INTEGER NOT NULL DEFAULT 1",
    // zx_20261202_5 S5：岗位能力卡 v2 字段（旧库补列；新库由 POSITIONS_DDL 建出）。
    //   全部 nullable/空数组——"没声明"如实保留，不补默认值（尤其 data_scope 不编最小权限）。
    "ALTER TABLE wa_positions ADD COLUMN duties_json TEXT NOT NULL DEFAULT '[]'",
    "ALTER TABLE wa_positions ADD COLUMN models_json TEXT NOT NULL DEFAULT '[]'",
    "ALTER TABLE wa_positions ADD COLUMN data_scope_json TEXT",
    "ALTER TABLE wa_positions ADD COLUMN approval_chain_json TEXT NOT NULL DEFAULT '[]'",
    "ALTER TABLE wa_positions ADD COLUMN deliverable_templates_json TEXT NOT NULL DEFAULT '[]'",
    // zx_20261127_2 B1「证」（维特根斯坦·意义即用法）: 后台作业也要能被验收引用——
    //   `run_id` = 终态时写入的运行证据原始 id（引用时 `run:<id>`）；`log_path` = 作业日志绝对路径，
    //   settle/stop 时按它读尾部写证据。旧行留 NULL，不回溯编造。
    "ALTER TABLE wa_background_jobs ADD COLUMN run_id TEXT",
    "ALTER TABLE wa_background_jobs ADD COLUMN log_path TEXT",
    // zx_20261204_9 S1「省·证」（维特根斯坦·意义即用法）: 前台命令的登记行与真后台作业分账。
    //   旧库补 `tracking_only` 后按 `COALESCE(log_path,'')=''` 回填 1（此前没日志的多是前台跟踪行）；
    //   `AND tracking_only = 0` 使重复启动不重扫已回填行。SQL 真源在 `background-jobs.ts`，
    //   rr 夹具同引这两条常量（不手抄）。新库由 `BACKGROUND_JOBS_DDL` 直接建出该列。
    BACKGROUND_JOBS_TRACKING_ONLY_COLUMN,
    BACKGROUND_JOBS_TRACKING_ONLY_BACKFILL,
  ];
  for (const sql of migrations) {
    try { db.exec(sql); } catch { /* 列已存在，跳过 */ }
  }

  // zx_20261202_2 O5：归一旧行的 `updated_at` 格式（ISO → `YYYY-MM-DD HH:MM:SS`）。
  //   只改格式、不改时刻；幂等，表/列不存在时静默跳过。
  try { normalizeSqlTimestamps(db as unknown as Parameters<typeof normalizeSqlTimestamps>[0]); } catch { /* 归一失败不阻断启动 */ }

  // ===== 迁移后才能建的索引 =====
  // 凡索引列由上面的 migrations 补出（不在建表语句里），建索引必须排在迁移**之后**——
  //   否则老库/新库都会在建索引那一刻因「no such column」整段抛错（initDatabase 直接失败）。
  //   rr 夹具自带该列，照不出这一类；生产 initDatabase 才会。
  db.exec(`
    -- zx_20260930 M8: 墓碑拦截查询（机器写入侧每写入一次查一次）走这条；
    --   另一处消费是审计面 listTombstones 的 memory_type = 'deleted' 过滤。
    CREATE INDEX IF NOT EXISTS idx_wa_memories_tombstone ON wa_memories(memory_type, deleted_fingerprint);
    -- zx_20261128_3 P1-c：建议卡立项幂等（部分唯一索引，必须带 WHERE，存量空串不冲突）。
    CREATE UNIQUE INDEX IF NOT EXISTS idx_wa_tasks_source_ref
      ON wa_tasks(project_id, source, source_ref) WHERE source_ref <> '';
  `);

  // ===== IM 平台消息 id 去重账（zx_20261108_1 B3）=====
  //   内存 Map 只能挡 30 秒且随重启清零；平台在重启后重投时会再落一行、群里再答一次。
  //   主键 `(channel_id, external_user_id, platform_message_id)` 做**跨进程**判重；
  //   写入侧 `INSERT OR IGNORE` 的 `changes === 0` 即"见过"（见 `im-router.ts` 的 `isSeenPlatformId`）。
  db.exec(`CREATE TABLE IF NOT EXISTS wa_im_seen (
    channel_id TEXT NOT NULL,
    external_user_id TEXT NOT NULL,
    platform_message_id TEXT NOT NULL,
    seen_at TEXT NOT NULL DEFAULT (datetime('now')),
    PRIMARY KEY (channel_id, external_user_id, platform_message_id)
  )`);
  db.exec(`CREATE INDEX IF NOT EXISTS idx_wa_im_seen_at ON wa_im_seen(seen_at)`);
  // 只留 30 天：去重只对"平台重投窗口"有意义，久账无价值且会无限长。
  try { db.prepare("DELETE FROM wa_im_seen WHERE seen_at < datetime('now', '-30 day')").run(); } catch { /* 清理失败不影响启动 */ }

  // zx_20261018_3 批一（维特根斯坦·意义即用法）: 旧三元组主语是项目 id 前 8 位（一串十六进制），
  //   按任务词 `LIKE` 永远搜不到 ⇒ 只写不读。此处把旧行改成项目名（读不到名字的行原样保留）。
  //   ⚠ 必须排在**建表之后**：放进上面 migrations 数组会在 CREATE TABLE 之前跑、被 try/catch 静默吞掉
  //   （zx_20261016_2 的教训）。幂等：改过再跑不命中任何行。
  try { backfillTripleSubjects(db); } catch { /* 老库缺表/缺列如实跳过，不阻断启动 */ }

  // zx_20261029_2 M1（庄子·不预设）: 旧设备的派生类目一次性回填。
  //   ⚠ 必须排在**建表之后**（同上一行的教训：放进 migrations 数组会在 CREATE TABLE 之前跑、被静默吞掉）。
  //   幂等：只取 `kind_class=''` 的行，回填后再跑不命中。反推依据只有自述 kind/protocol/capabilities
  //   （米家 model 未落库，旧米家行保持 `unknown`——如实"未识别"，不按名字猜）。
  try { backfillDeviceKindClasses(db); } catch { /* 老库缺表/缺列如实跳过，不阻断启动 */ }

  // ===== 系统设置表 =====
  db.exec(`CREATE TABLE IF NOT EXISTS wa_settings (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at TEXT DEFAULT (datetime('now')))`);

  // zx_20261218_14 S2：本地广告事件账（建表 DDL 与 ad-store.ts 同源，rr 可直跑）。
  try { ensureAdEventsTable(db); } catch { /* 建表失败不阻断启动；广告是可选面 */ }
  // zx_20261218_14 S4：跨机派单接收端管理员确认台账（DDL 真源 `core/node-relay-approval.ts`）。
  try { db.exec(RELAY_APPROVALS_DDL); } catch { /* 建表失败不阻断启动；确认门默认 off 不受影响 */ }

  // ===== 通知中心表（A3 2026-09-03：wa_event_log 的用户侧物化视图 + 已读状态）=====
  db.exec(`CREATE TABLE IF NOT EXISTS wa_notifications (
    id TEXT PRIMARY KEY,
    event_id TEXT,
    type TEXT NOT NULL,
    task_id TEXT,
    project_id TEXT,
    title TEXT NOT NULL,
    body TEXT,
    read_at TEXT,
    created_at TEXT DEFAULT (datetime('now'))
  )`);
  db.exec(`CREATE INDEX IF NOT EXISTS idx_wa_notifications_created ON wa_notifications(created_at DESC)`);

  // ===== 方案里程碑表（B1 2026-09-03_1：规划↔实施追踪——方案 M0-M6 状态 + 落地任务关联）=====
  db.exec(`CREATE TABLE IF NOT EXISTS wa_plan_milestones (
    id TEXT PRIMARY KEY,
    project_id TEXT,
    plan_task_id TEXT NOT NULL,
    milestone TEXT NOT NULL,
    status TEXT DEFAULT 'pending',
    implemented_by_task_id TEXT,
    updated_at TEXT DEFAULT (datetime('now'))
  )`);
  db.exec(`CREATE UNIQUE INDEX IF NOT EXISTS idx_wa_plan_milestones_uniq ON wa_plan_milestones(plan_task_id, milestone)`);

  // ===== IM 出站失败补发账(A3 zx_20260909_1 M2: 关键通知发送失败落账, 短窗退避重试, 不丢消息)=====
  db.exec(`CREATE TABLE IF NOT EXISTS wa_im_outbox (
    id TEXT PRIMARY KEY,
    channel_id TEXT,
    external_user_id TEXT,
    task_id TEXT,
    kind TEXT DEFAULT 'notification',
    message TEXT DEFAULT '',
    attempts INTEGER DEFAULT 0,
    status TEXT DEFAULT 'pending',
    next_retry_at INTEGER,
    created_at TEXT DEFAULT (datetime('now')),
    last_error TEXT,
    last_attempt_at TEXT,
    -- zx_20260924 M4: 出站媒体件。media_path 非空 ⇒ 这条账发的是"件"不是文本,
    --   补发必须走 sendMedia——否则重试把一件文件退化成一条只有文件名的文字(账上却记"已送达")。
    media_path TEXT,
    media_kind TEXT,
    -- zx_20261110_1 B7: 用户主动关闭（dead/unsupported_media/blocked_quota 三态）。
    --   关闭只改状态、不物理删；这两列留痕，明细仍可查「何时、为何关的」。
    dismissed_at TEXT,
    dismiss_reason TEXT
  )`);
  db.exec(`CREATE INDEX IF NOT EXISTS idx_wa_im_outbox_due ON wa_im_outbox(status, next_retry_at)`);

  // ===== IM 通知意图账（zx_20261012_2 批五 M5: 通知面归位 + 短窗聚并）=====
  //   语义单一真源在 `core/im/im-notify-log.ts`（窗口/类目/判定全在那里），此处只建表。
  //   为什么另立一本账：通知发送在受控回归（无 electron）下**发不出去**，
  //   ⇒ 收不到 `wa_im_conversations`/`wa_im_outbox` 行。"这次到底有没有尝试通知、被聚并了几条"
  //   必须有一本**不依赖 electron** 可写的账，否则"该发没发"这类缺陷在回归里永远照不出
  //   （本仓"三本账"：意图账／outbox 队列／conversations 送达）。
  //   `at` 取毫秒墙钟（与聚并窗口同基准），非库内 UTC 文本时刻。
  //   zx_20261106_1 M1: 增 `outcome`/`detail`——"决定要发"与"最终结果"落在**同一行**；
  //   老库由上面 migrations 补列（写入侧缺列时降级写旧形状）。
  db.exec(`CREATE TABLE IF NOT EXISTS wa_im_notify_log (
    id TEXT PRIMARY KEY,
    project_id TEXT DEFAULT '',
    task_id TEXT DEFAULT '',
    kind TEXT NOT NULL,
    suppressed INTEGER DEFAULT 0,
    outcome TEXT DEFAULT '',
    detail TEXT DEFAULT '',
    at INTEGER NOT NULL
  )`);
  db.exec(`CREATE INDEX IF NOT EXISTS idx_wa_im_notify_log_win ON wa_im_notify_log(project_id, kind, at DESC)`);

  // ===== 项目调用记账(zx_20261002 M11: MCP 调用/A2A 启动/守护进程启动 按 项目+对象+动作+成败+耗时 落一处真源)=====
  //   语义单一真源在 `core/service-call-ledger.ts`（写入/读取/类目词表全在那里），此处只建表。
  //   硬约束两条：**只收账、不据此做决策**（任何调度/选型/熔断路径不得读它）；**禁散落 context_json**。
  //   `created_at` 用与库内其它表同基准的 UTC；同秒并列时读侧按 `rowid`（真插入序）定序，不靠 id。
  db.exec(`CREATE TABLE IF NOT EXISTS wa_service_calls (
    id TEXT PRIMARY KEY,
    project_id TEXT DEFAULT '',
    task_id TEXT DEFAULT '',
    kind TEXT NOT NULL,
    target TEXT DEFAULT '',
    operation TEXT DEFAULT '',
    ok INTEGER DEFAULT 0,
    duration_ms INTEGER DEFAULT 0,
    error TEXT DEFAULT '',
    created_at TEXT DEFAULT (datetime('now'))
  )`);
  db.exec(`CREATE INDEX IF NOT EXISTS idx_wa_service_calls_project ON wa_service_calls(project_id, created_at DESC)`);

  // ===== 后台进程登记表（zx_20261029_3 M3: 看得见、停得掉、退出带走）=====
  //   DDL 真源在 `core/background-jobs.ts` 的 `BACKGROUND_JOBS_DDL`——rr 夹具同引这一份，
  //   避免"夹具建的表比生产宽/乱序，断言只是自我印证"（见 CLAUDE.md 开发约定）。
  db.exec(BACKGROUND_JOBS_DDL);

  // ===== 项目级节点分工（zx_20261101_2 M3: 意义即用法——登记了才算数）=====
  //   DDL 真源在 `core/project-node-policy.ts` 的 `PROJECT_NODES_DDL`（rr 夹具同引这一份）。
  //   未登记 = 跟随全局；登记 `participate=0` = 本项目退出。
  db.exec(PROJECT_NODES_DDL);

  // ===== 岗位（zx_20261112_1 B1: 长期在岗的知识载体）=====
  //   DDL 真源在 `core/positions.ts` 的 `POSITIONS_DDL`（rr 夹具同引这一份）。
  //   内置岗位只播一次（`wa_settings.positions_seed_version` 标记）：V1 13 岗 + V2 14 岗，
  //   V2 只插新增 ID、绝不重播 V1 ⇒ 删掉的内置岗不会被复活。
  db.exec(POSITIONS_DDL);
  seedBuiltinPositions(db);
  seedBuiltinPositionsV2(db);
  // zx_20261120_3 M4：岗位技能表（草案/已批准/已拒绝；批准后才注册进 skill-registry）。
  db.exec(POSITION_SKILLS_DDL);
  // zx_20261121_1 M1：项目技能表（项目归属；批准后才注册进项目作用域）。
  db.exec(PROJECT_SKILLS_DDL);
  // zx_20261129_3 B1：用户偏好独立表（旧 semantic 偏好行在下方迁移；新表优先）。
  db.exec(USER_PREFERENCES_DDL);
  // zx_20261120_3 M3：旧本地经验“收口即验证”——回填 verified_at=created_at（幂等；导入行保持未验证）。
  //   ⚠ 必须排在 POSITIONS_DDL 之后（建表前跑会被 try/catch 吞掉）。
  try {
    db.prepare("UPDATE wa_position_lessons SET verified_at = created_at WHERE verified_at IS NULL AND origin = 'local'").run();
  } catch { /* 老库缺表/缺列如实跳过 */ }

  // ===== 岗位例行（zx_20261120_1 M1: 到点该做的那件事）=====
  //   DDL 真源在 `core/position-routines.ts` 的 `POSITION_ROUTINES_DDL`（rr 夹具同引这一份）。
  db.exec(POSITION_ROUTINES_DDL);

  // ===== 运行证据（zx_20261105_1 M1: 判卷可引用的执行留痕）=====
  //   DDL 真源在 `core/runtime-evidence.ts` 的 `RUNTIME_EVIDENCE_DDL`（rr 夹具同引这一份）。
  db.exec(RUNTIME_EVIDENCE_DDL);
  // zx_20261121_2 M4：设备联动规则 + 运行账（DDL 真源 `device-automation.ts`）。
  db.exec(DEVICE_AUTOMATION_DDL);

  // ===== 定时计划表（zx_20261215_2 S2: 到点促发落任务行的数据源）=====
  //   DDL 真源在 `core/schedule-engine.ts` 的 `WA_SCHEDULES_DDL`（S1 定，rr 夹具同引这一份）。
  //   `IF NOT EXISTS`：旧库自动补表，无数据迁移；cron / interval_seconds 互斥由 CHECK 兜底。
  db.exec(WA_SCHEDULES_DDL);
  // zx_20261215_4 S2（M-06）：补齐统一增量列/运行账表，并把旧岗位例行/项目 cron 幂等迁入统一计划表。
  try {
    migrateLegacySchedules(db as unknown as Parameters<typeof migrateLegacySchedules>[0]);
  } catch (e) {
    console.warn('[工蚁] 定时调度统一迁移跳过:', (e as Error).message);
  }

  // ===== 局域网设备台账 + 控制审计（zx_20261004 M7/M9: K-3 协议无关发现 / K-6 显式授权白名单）=====
  //   语义单一真源在 `core/device-registry.ts`（upsert 去重/控制闸/审计全在那里），此处只建表。
  //   两条硬约束：**去重键 = protocol + address**（唯一索引即是它，"同一设备"只此一判据）；
  //     **authorized 缺省 0**（发现不等于授权——王阳明·知行合一：知道有这台设备 ≠ 能开它）。
  //   zx_20261014_1 批二（道德经·名可名非常名）：`name` 是**设备自述**的名（每次发现**会被覆写**），
  //     `alias` 是**用户叫它的名**（发现**永不写**）——两个名各归其位，不互相冒充。"能不能按名使唤"
  //     看的是 `alias || name`，解析真源在 `core/device-registry.ts` 的 `resolveDeviceByName`。
  //   zx_20261018_1 批三（维特根斯坦·意义即用法）: `room` 是**人指派的房间**（显式数据）。发现最多在
  //     空串时填入设备自述的提示（HA `suggested_area`），**绝不覆盖**用户已设值；空串＝未分配。
  db.exec(`CREATE TABLE IF NOT EXISTS wa_devices (
    id TEXT PRIMARY KEY,
    name TEXT DEFAULT '',
    alias TEXT DEFAULT '',
    room TEXT DEFAULT '',
    kind TEXT DEFAULT 'unknown',
    -- zx_20261029_2 M1: 派生类目（core/device-kind.ts 是唯一计算真源）；旧库由 migration + 建表后回填补齐。
    kind_class TEXT NOT NULL DEFAULT '',
    protocol TEXT NOT NULL,
    address TEXT NOT NULL,
    port INTEGER,
    capabilities_json TEXT DEFAULT '[]',
    controllable INTEGER DEFAULT 0,
    authorized INTEGER DEFAULT 0,
    status_json TEXT,
    -- zx_20261101_2 M2: 设备影子·期望态（与 status_json 分列；语义见 core/device-registry.ts）。
    desired_json TEXT,
    first_seen TEXT DEFAULT (datetime('now')),
    last_seen TEXT DEFAULT (datetime('now')),
    online INTEGER
  )`);
  db.exec(`CREATE UNIQUE INDEX IF NOT EXISTS idx_wa_devices_ident ON wa_devices(protocol, address)`);
  db.exec(`CREATE INDEX IF NOT EXISTS idx_wa_devices_last_seen ON wa_devices(last_seen DESC)`);
  //   控制审计：**每次控制含被拒都落一行**（"控制全量留痕"）；result 记 ok/denied/error。
  //   zx_20261016_2（维特根斯坦·意义即用法 / 管子·度量衡）: `actor_kind`/`actor_ref` 记**是谁发起的**
  //     （`task`/`panel`/`external`；空串=认不出，如实不猜）。语义单一真源在 `core/device-registry.ts`。
  db.exec(`CREATE TABLE IF NOT EXISTS wa_device_actions (
    id TEXT PRIMARY KEY,
    device_id TEXT NOT NULL,
    action TEXT NOT NULL,
    args_json TEXT DEFAULT '{}',
    result TEXT DEFAULT '',
    task_id TEXT DEFAULT '',
    actor_kind TEXT DEFAULT '',
    actor_ref TEXT DEFAULT '',
    -- zx_20261018_1 批五: 意图计划 id（审计行 ⇄ wa_intent_plans 一一对应）；空串＝非意图路。
    plan_id TEXT DEFAULT '',
    -- zx_20261217_4 S3: 第几次尝试（1 = 首次；2 = 有界重试那一次）——每次尝试各一行审计。
    attempt INTEGER NOT NULL DEFAULT 1,
    created_at TEXT DEFAULT (datetime('now'))
  )`);
  db.exec(`CREATE INDEX IF NOT EXISTS idx_wa_device_actions_device ON wa_device_actions(device_id, created_at DESC)`);
  //   zx_20261016_2 批一: **事实回填**（**不是猜测**）——本轮之前**只有**任务工具路把 `task_id` 传进
  //     `runDeviceControl`（面板手动 / 外部终端两路一律不传）⇒ `task_id != ''` ⟺ 该行由任务发起，是**可核事实**。
  //     带 `actor_kind=''` 条件 ⇒ 幂等，且**绝不**覆盖本轮已写下的新行。其余旧行（面板/外部两路）
  //     长相全同、**认不出就留空**（面板据此整段不渲染——不假装认得出）。
  //     ⚠ 排在**建表之后**（不能放进上面 migrations 数组：那里跑在建表之前，新库会因 no such table 被 try/catch 吞掉）。
  db.exec(`UPDATE wa_device_actions SET actor_kind = 'task', actor_ref = task_id WHERE actor_kind = '' AND task_id != ''`);

  // ===== 设备云账号（zx_20261101_2 M1「接」: 一组云账号，而非"一个涂鸦账号"）=====
  //   语义单一真源在 `core/device-cloud-accounts.ts`（CRUD/凭据键/复合 Provider id 都在那里），此处只建表。
  //   · `provider` 是基名（`tuya` / `homeassistant`）；`provider_id` 是**注册表 id**（`tuya` / `tuya@<id>` /
  //     `homeassistant@<id>`）——云设备地址 `<provider_id>:<deviceId>`，UNIQUE 保证一个 id 只有一个账号。
  //   · `config_json` 只放**非密**配置（region / access_id / base_url）；Secret/Token 一律走
  //     `device.cloud.<accountId>.secret|token` 并 `enc:v1:` 加密（`device-secrets.ts`）。
  //   · `last_sync_*` 是**观测值**（上次同步的结果），不是配置；失败要如实留着给界面看。
  db.exec(`CREATE TABLE IF NOT EXISTS wa_device_cloud_accounts (
    id TEXT PRIMARY KEY,
    provider TEXT NOT NULL,
    provider_id TEXT NOT NULL,
    label TEXT NOT NULL,
    config_json TEXT NOT NULL DEFAULT '{}',
    enabled INTEGER NOT NULL DEFAULT 1,
    last_sync_at TEXT,
    last_sync_error TEXT DEFAULT '',
    created_at TEXT DEFAULT (datetime('now')),
    updated_at TEXT DEFAULT (datetime('now'))
  )`);
  db.exec(`CREATE UNIQUE INDEX IF NOT EXISTS idx_wa_device_cloud_accounts_pid ON wa_device_cloud_accounts(provider_id)`);
  db.exec(`CREATE INDEX IF NOT EXISTS idx_wa_device_cloud_accounts_provider ON wa_device_cloud_accounts(provider)`);

  // ===== 「申请适配」待办（zx_20261208_1 S6「口径上屏」: 未适配厂商的申请**留得住**）=====
  //   语义单一真源在 `core/provider-requests.ts`（写口/幂等/文案来源都在那里），此处只建表。
  //   · `provider_id` UNIQUE ⇒ 同一厂商只留一行（重复点"申请适配"回既有那条，不刷重复待办）。
  //   · `note` 存**目录原文**（或 `unsupportedProviderResult().result`）——界面/待办页原样上屏，
  //     本表不生产新文案（P8：同一句话只有一处真源）。
  //   · 不记"预计工期"列：申请适配**不承诺工期**（方案 §4.4 原文），表结构即口径。
  db.exec(`CREATE TABLE IF NOT EXISTS wa_provider_requests (
    id TEXT PRIMARY KEY,
    provider_id TEXT NOT NULL,
    provider_label TEXT NOT NULL,
    note TEXT NOT NULL DEFAULT '',
    code TEXT NOT NULL DEFAULT 'E_PROVIDER_UNSUPPORTED',
    created_at TEXT DEFAULT (datetime('now'))
  )`);
  db.exec(`CREATE UNIQUE INDEX IF NOT EXISTS idx_wa_provider_requests_pid ON wa_provider_requests(provider_id)`);

  // zx_20261014_4 批二（罗尔斯·无知之幕）: **外部 AI 终端**的配对与凭据台账。
  //   `status` 三态之后：pending（已申请待批）→ approved / rejected；approved 之后可 → revoked（吊销）。
  //   ⚠ `secret_hash` **只存 hash 不存明文**（照 `ans_api_keys` 范式；明文只在"送达终端那一次"在手，
  //     见 core/external-terminals.ts 的内存态）。`key_prefix` = 凭据 key 的前 8 位（校验时先按它取行）。
  //   `pair_code` 6 位短码——**pending 期**让用户在桌面端核对"来的真是这个东西"（不是凭据）。
  db.exec(`CREATE TABLE IF NOT EXISTS wa_external_terminals (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending',
    pair_code TEXT NOT NULL,
    key_prefix TEXT,
    secret_hash TEXT,
    capabilities_json TEXT NOT NULL DEFAULT '[]',
    last_remote_addr TEXT,
    last_seen_at TEXT,
    created_at TEXT DEFAULT (datetime('now')),
    approved_at TEXT,
    revoked_at TEXT,
    delivered_at TEXT,
    -- zx_20261018_1 批一: 授权到期（NULL = 长期）；判据在 core/external-terminals.ts。
    grant_expires_at TEXT,
    -- zx_20261121_2 M1: 授权边界（设备范围/频率/是否允许联动）；判据在 core/external-grant.ts。
    --   缺省 all/不限/允许 = 与现状一致，不静默收紧存量授权。
    scope_json TEXT NOT NULL DEFAULT '{}',
    rate_json TEXT NOT NULL DEFAULT '{}',
    linkage_allowed INTEGER NOT NULL DEFAULT 1,
    -- zx_20261201_1 S1（F1/F2）: 端的**形制**与**通道**，以及所属**主人**。
    --   kind 的取值真源在 shared-types/terminals.ts（缺列/表外 ⇒ 读时归一 other，行为与今天一致）；
    --   channels_json 是端自报的通道（JSON 数组）；owner_id 缺省 local（归属，不是权限继承）。
    kind TEXT DEFAULT 'other',
    channels_json TEXT DEFAULT '[]',
    owner_id TEXT DEFAULT 'local'
  )`);
  // 老库补列（幂等；列已存在即跳过）。
  try { db.exec("ALTER TABLE wa_external_terminals ADD COLUMN scope_json TEXT NOT NULL DEFAULT '{}'"); } catch { /* 列已存在 */ }
  try { db.exec("ALTER TABLE wa_external_terminals ADD COLUMN rate_json TEXT NOT NULL DEFAULT '{}'"); } catch { /* 列已存在 */ }
  try { db.exec("ALTER TABLE wa_external_terminals ADD COLUMN linkage_allowed INTEGER NOT NULL DEFAULT 1"); } catch { /* 列已存在 */ }
  // zx_20261201_1 S1：形制/通道/主人三列（老库补列；读口对缺列一律兜底，故"补不上"也不影响启动）。
  try { db.exec("ALTER TABLE wa_external_terminals ADD COLUMN kind TEXT DEFAULT 'other'"); } catch { /* 列已存在 */ }
  try { db.exec("ALTER TABLE wa_external_terminals ADD COLUMN channels_json TEXT DEFAULT '[]'"); } catch { /* 列已存在 */ }
  try { db.exec("ALTER TABLE wa_external_terminals ADD COLUMN owner_id TEXT DEFAULT 'local'"); } catch { /* 列已存在 */ }
  db.exec(`CREATE INDEX IF NOT EXISTS idx_wa_ext_term_prefix ON wa_external_terminals(key_prefix)`);
  db.exec(`CREATE INDEX IF NOT EXISTS idx_wa_ext_term_status ON wa_external_terminals(status, created_at DESC)`);

  // zx_20261014_4 批三（管子·度量衡）: **外部终端经门做的事**留痕——仿 `wa_device_actions`，
  //   `result` 记 ok/denied/error，**被拒也落一行**（白名单外/未获许可/执行失败皆有痕）。
  //   `reason` 记机器可读的判据档位（`capability_not_allowed` / `not_authorized` / …），成功为空串。
  //   `remote_addr` 记来源地址（"这台终端从哪儿来的"）；`terminal_id` 指向 `wa_external_terminals.id`。
  db.exec(`CREATE TABLE IF NOT EXISTS wa_external_calls (
    id TEXT PRIMARY KEY,
    terminal_id TEXT NOT NULL,
    capability TEXT NOT NULL,
    args_json TEXT DEFAULT '{}',
    result TEXT DEFAULT '',
    reason TEXT DEFAULT '',
    remote_addr TEXT DEFAULT '',
    created_at TEXT DEFAULT (datetime('now'))
  )`);
  db.exec(`CREATE INDEX IF NOT EXISTS idx_wa_external_calls_terminal ON wa_external_calls(terminal_id, created_at DESC)`);

  // zx_20261201_3 C4-a（F10 会话接力）：`thread_id` 的**事实线**——端/桌面在同一件事上的结论逐条落这里。
  //   只存结论一句（不存附件原文/路径）；回放上限由 `core/presence-router.replayThread` 一处收紧。
  db.exec(`CREATE TABLE IF NOT EXISTS wa_thread_events (
    id TEXT PRIMARY KEY,
    thread_id TEXT NOT NULL,
    end_id TEXT NOT NULL,
    kind TEXT NOT NULL,
    summary TEXT NOT NULL DEFAULT '',
    attachment_count INTEGER NOT NULL DEFAULT 0,
    created_at TEXT DEFAULT (datetime('now'))
  )`);
  db.exec(`CREATE INDEX IF NOT EXISTS idx_wa_thread_events_thread ON wa_thread_events(thread_id, created_at ASC)`);

  // zx_20261201_3 C4-b（F11/F7）：端回执——端拉取后 ack；未 ack 的永不自动删，已 ack 超 30 天才清。
  db.exec(`CREATE TABLE IF NOT EXISTS wa_end_receipts (
    id TEXT PRIMARY KEY,
    terminal_id TEXT NOT NULL,
    task_id TEXT NOT NULL,
    state TEXT NOT NULL,
    text TEXT NOT NULL DEFAULT '',
    haptic_json TEXT NOT NULL DEFAULT '{}',
    created_at TEXT DEFAULT (datetime('now')),
    acked_at TEXT
  )`);
  db.exec(`CREATE INDEX IF NOT EXISTS idx_wa_end_receipts_terminal ON wa_end_receipts(terminal_id, acked_at, created_at ASC)`);

  // zx_20261201_3 C5（F12 端参与派活）：轻活派给最近的端。**不建子任务**、不进 ANS 台账。
  //   60s TTL；超时 ⇒ `expired` + `end_no_response`，由装配层回落桌面（`fallback_task_id` 只记那条桌面任务）。
  db.exec(`CREATE TABLE IF NOT EXISTS wa_end_actions (
    id TEXT PRIMARY KEY,
    terminal_id TEXT NOT NULL,
    kind TEXT NOT NULL,
    payload_json TEXT NOT NULL DEFAULT '{}',
    status TEXT NOT NULL DEFAULT 'pending',
    created_at TEXT DEFAULT (datetime('now')),
    expires_at TEXT NOT NULL,
    delivered_at TEXT,
    result_json TEXT NOT NULL DEFAULT '{}',
    fallback_task_id TEXT
  )`);
  db.exec(`CREATE INDEX IF NOT EXISTS idx_wa_end_actions_terminal ON wa_end_actions(terminal_id, status, created_at ASC)`);

  // zx_20261023_5 批四（罗尔斯·无知之幕 / 管子·度量衡）: **局域网发现终端**的 24 小时静默名单——
  //   用户对"浏览到的终端"点「忽略」⇒ 24h 内不再出现在待接入列表（防骚扰）。
  //   `identity` = `name|address`（小写）稳定键；`silenced_until` 存 **epoch ms**（本表只由
  //   `core/lan-terminals.ts` 读写，与库内 `datetime('now')` 的字符串时刻**不同基准**，勿混比）。
  db.exec(`CREATE TABLE IF NOT EXISTS wa_lan_terminal_silence (
    identity TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    address TEXT NOT NULL,
    silenced_until INTEGER NOT NULL
  )`);

  // zx_20261018_1 批二（王阳明·知行合一）: **意图计划账**——resolve 与 execute 之间的那本账。
  //   resolve 零副作用，只落一条 `status='planned'`；execute 用一条
  //   `UPDATE ... WHERE status='planned' AND expires_at > now` 认领（并发只有一人拿到）。
  //   语义单一真源在 core/intent-plans.ts（建/取/认领/收口全在那里），此处只建表。
  //   ⚠ 时刻一律与 `datetime('now')` 同基准同格式（UTC `YYYY-MM-DD HH:MM:SS`），字符串比较即可判先后。
  db.exec(`CREATE TABLE IF NOT EXISTS wa_intent_plans (
    id TEXT PRIMARY KEY,
    terminal_id TEXT NOT NULL,
    capability TEXT NOT NULL,
    params_json TEXT NOT NULL DEFAULT '{}',
    plan_json TEXT NOT NULL DEFAULT '{}',
    status TEXT NOT NULL DEFAULT 'planned',
    -- zx_20261029_2 M2: 计划**来路**——'rule'＝确定性规则表，'model'＝规则排不出时请模型补的。
    --   语义单一真源 core/intent-plans.ts；旧行按 'rule' 兜底（本轮之前只有规则路）。
    source TEXT NOT NULL DEFAULT 'rule',
    created_at TEXT DEFAULT (datetime('now')),
    expires_at TEXT NOT NULL,
    executed_at TEXT,
    result_json TEXT NOT NULL DEFAULT '{}',
    -- zx_20261129_4 甲：高风险计划的**二次确认**与**幂等**。
    --   approval_code 6 位人读码（与设备授权码不同命名空间）；approval_expires_at 审批窗止点；
    --   request_id 同终端内幂等键；risk_json 风险分级结果（reasons 可回读）。
    approval_code TEXT NOT NULL DEFAULT '',
    approval_expires_at TEXT,
    request_id TEXT NOT NULL DEFAULT '',
    risk_json TEXT NOT NULL DEFAULT '{}'
  )`);
  // 老库补列：本表建在 migrations 数组**之后**，故 ALTER 只能跟在这里（放前面会被 try/catch 静默吞掉）。
  try { db.exec("ALTER TABLE wa_intent_plans ADD COLUMN source TEXT NOT NULL DEFAULT 'rule'"); } catch { /* 列已存在 */ }
  try { db.exec("ALTER TABLE wa_intent_plans ADD COLUMN approval_code TEXT NOT NULL DEFAULT ''"); } catch { /* 列已存在 */ }
  try { db.exec("ALTER TABLE wa_intent_plans ADD COLUMN approval_expires_at TEXT"); } catch { /* 列已存在 */ }
  try { db.exec("ALTER TABLE wa_intent_plans ADD COLUMN request_id TEXT NOT NULL DEFAULT ''"); } catch { /* 列已存在 */ }
  try { db.exec("ALTER TABLE wa_intent_plans ADD COLUMN risk_json TEXT NOT NULL DEFAULT '{}'"); } catch { /* 列已存在 */ }
  db.exec(`CREATE INDEX IF NOT EXISTS idx_wa_intent_plans_status ON wa_intent_plans(status, expires_at)`);
  db.exec(`CREATE INDEX IF NOT EXISTS idx_wa_intent_plans_terminal ON wa_intent_plans(terminal_id, created_at DESC)`);
  db.exec(`CREATE INDEX IF NOT EXISTS idx_wa_intent_plans_request ON wa_intent_plans(terminal_id, request_id)`);
  db.exec(`CREATE INDEX IF NOT EXISTS idx_wa_intent_plans_approval ON wa_intent_plans(status, approval_expires_at)`);

  // ===== 项目域知识册（zx_20261014_4 批四: 维特根斯坦·不要想，要看／为学日益为道日损）=====
  //   项目知识**结构化的一册**：由四类真源（三元组/交付物/调用账/运行面）**派生**（**零 LLM**、可复现）
  //   ——每项目一册、按 `section` 分行；**唯一键 `(project_id, section)` ⇒ 幂等 upsert**（重复跑不膨胀）。
  //   语义单一真源在 `core/project-knowledge.ts`（派生/写入/读取全在那里），此处只建表。
  //   ⚠ 与 `wa_memories` 里 `memory_type='panorama'` 的**散文**不是一回事：后者靠 LLM 每轮重综合、越写越长；
  //     本表只**派生**既有事实——不花钱、可复现、不臆造（"知"从已发生的事里来，不从想里来）。
  //   `source_ref` 记该节的真源出处（"这行从哪来"，供人与机器复核）；`updated_at` 记"这册何时刷的"。
  db.exec(`CREATE TABLE IF NOT EXISTS wa_project_knowledge (
    id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL,
    section TEXT NOT NULL,
    content TEXT NOT NULL,
    source_ref TEXT DEFAULT '',
    updated_at TEXT DEFAULT (datetime('now'))
  )`);
  db.exec(`CREATE UNIQUE INDEX IF NOT EXISTS idx_wa_project_knowledge_sec ON wa_project_knowledge(project_id, section)`);

  // ===== 项目知识包**导入**（zx_20261022_3 批七: 维特根斯坦·意义即使用 / 孟子·尽心上所过者化）=====
  //   与 `wa_project_knowledge` **刻意分表**：那张是 consolidate 从既有事实**派生并剪枝**的（每次重派生
  //   会清掉本次没派生的节）⇒ 导入内容写进去会被静默抹掉。导入落这里，由 `listProjectKnowledge`
  //   与派生册**合并读取**（读侧一跳，预览/注入/导出同吃一本册）。
  //   `precedence`：0=merge（不压派生，派生是更新的事实）/ 1=replace（显式覆盖，胜派生）。
  //   `source_hash` 记"来自哪一份包"（sha256 原文），与导入账的 `source_hash` 同值可回查。
  //   ⚠ 建表**必须在 `CREATE TABLE` 段**、不得放进上方 migrations 数组。
  //   语义单一真源在 `core/knowledge-import.ts`。
  db.exec(`CREATE TABLE IF NOT EXISTS wa_project_knowledge_imports (
    project_id TEXT NOT NULL,
    section TEXT NOT NULL,
    content TEXT NOT NULL,
    precedence INTEGER NOT NULL DEFAULT 0,
    source_hash TEXT NOT NULL DEFAULT '',
    imported_at TEXT DEFAULT (datetime('now')),
    PRIMARY KEY (project_id, section)
  )`);
  // 导入账（每导一次一行；**只给审计，不参与读册**）：谁在何时从哪个包导了多少节、跳过/冲突各几节。
  //   ⚠ 二次导入"零变化"仍会多一行账——那是"有人导过一次"，不是知识变化（幂等判据看节，不看账）。
  db.exec(`CREATE TABLE IF NOT EXISTS wa_knowledge_imports (
    id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL,
    source_project_id TEXT DEFAULT '',
    source_hash TEXT NOT NULL DEFAULT '',
    mode TEXT NOT NULL DEFAULT 'merge',
    sections INTEGER NOT NULL DEFAULT 0,
    imported INTEGER NOT NULL DEFAULT 0,
    skipped INTEGER NOT NULL DEFAULT 0,
    conflicts INTEGER NOT NULL DEFAULT 0,
    imported_at TEXT DEFAULT (datetime('now'))
  )`);
  db.exec(`CREATE INDEX IF NOT EXISTS idx_wa_knowledge_imports_project ON wa_knowledge_imports(project_id, imported_at DESC)`);

  // ===== 项目画像（zx_20261022_3 批八: 维特根斯坦·意义即使用／孟子·所过者化，所存者神）=====
  //   九节知识书是给"查"的，画像是给"读"的：一屏 200 token 内说清"这个项目此刻是什么"
  //   （术语/验收/配方/教训 + 从已发生事实数出的运行面）。**零 LLM、确定性**：
  //   同输入必得同 JSON（`generated_at` 除外），`source_hash` 只由输入算 ⇒ 书或统计一变即判过期。
  //   `origin`/`source_project_name` 记出处：本机生成者 'local'，从 Team 共享库导入者 'imported'
  //   （导入**缺省不启用**——导入≠启用，启用是本机用户的显式动作）。
  //   ⚠ 与 `wa_project_knowledge_imports` 不同表：那是**节**级知识，这里是整份画像（一份/项目）。
  //   ⚠ 建表**必须在 `CREATE TABLE` 段**、不得放进上方 migrations 数组。
  //   语义单一真源在 `core/project-profile.ts`，此处只建表。
  db.exec(`CREATE TABLE IF NOT EXISTS wa_project_profiles (
    project_id TEXT PRIMARY KEY,
    version INTEGER NOT NULL DEFAULT 1,
    source_hash TEXT NOT NULL DEFAULT '',
    profile_json TEXT NOT NULL,
    generated_at TEXT DEFAULT (datetime('now')),
    enabled INTEGER NOT NULL DEFAULT 1,
    origin TEXT NOT NULL DEFAULT 'local',
    source_project_name TEXT DEFAULT ''
  )`);
  // zx_20261027_3 M6b: 画像**旧版留痕**——自动跟随覆盖前先把上一版归档（同一 `source_hash` 只留一份），
  //   "换了哪一版、什么时候换的"可回溯。主键 `(project_id, source_hash)`：同输入重复归档不增行。
  db.exec(`CREATE TABLE IF NOT EXISTS wa_project_profile_history (
    project_id TEXT NOT NULL,
    source_hash TEXT NOT NULL,
    version INTEGER NOT NULL DEFAULT 1,
    profile_json TEXT NOT NULL,
    generated_at TEXT DEFAULT '',
    replaced_at TEXT DEFAULT (datetime('now')),
    PRIMARY KEY (project_id, source_hash)
  )`);

  // ===== 项目须知（zx_20261029_1「知」: 道德经·不出户知天下 / 毛选·没有调查没有发言权）=====
  //   项目创建时（或详情页手动重跑）读仓一次，由模型归纳成结构化摘要，供后续任务稳定注入。
  //   与画像（库内事实派生）/九节册（零 LLM 派生）分工不同：须知是**代码仓的只读快照**。
  //   `brief_json` 保留最近一次**成功**的版本——一次重跑失败不清空已有认知；
  //   `status` = **最近一次尝试的结局**（pending/running/ready/failed）；注入侧只认 brief_json 非空。
  //   zx_20261111_1「实」：`generated_at` 与 `updated_at` 分账——前者只在成功时前进，后者记每次尝试；
  //     `attempt_model` 记本次尝试模型（选型前失败为空串）。此前失败会把 `status` 强写回 ready、
  //     把 `updated_at` 覆盖成失败时刻 ⇒ 界面把"旧内容 + 新时间 + 旧模型"当成一次成功展示。
  //   ⚠ 建表**必须在 `CREATE TABLE` 段**、不得放进上方 migrations 数组。
  //   语义单一真源在 `core/project-brief.ts`，此处只建表。
  db.exec(`CREATE TABLE IF NOT EXISTS wa_project_briefs (
    project_id TEXT PRIMARY KEY,
    status TEXT NOT NULL DEFAULT 'pending',
    brief_json TEXT NOT NULL DEFAULT '',
    source_hash TEXT NOT NULL DEFAULT '',
    error TEXT NOT NULL DEFAULT '',
    model TEXT NOT NULL DEFAULT '',
    tokens_in INTEGER NOT NULL DEFAULT 0,
    tokens_out INTEGER NOT NULL DEFAULT 0,
    trigger TEXT NOT NULL DEFAULT '',
    generated_at TEXT NOT NULL DEFAULT '',
    attempt_model TEXT NOT NULL DEFAULT '',
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
  )`);
  // 老库补列：本表建在 migrations 数组**之后**，故 ALTER 只能跟在这里（放前面会被 try/catch 静默吞掉）。
  try { db.exec("ALTER TABLE wa_project_briefs ADD COLUMN generated_at TEXT NOT NULL DEFAULT ''"); } catch { /* 列已存在 */ }
  try { db.exec("ALTER TABLE wa_project_briefs ADD COLUMN attempt_model TEXT NOT NULL DEFAULT ''"); } catch { /* 列已存在 */ }
  // 老库回填：只补空值、只认既有 ready 行（不重写历史状态；幂等）。
  db.exec("UPDATE wa_project_briefs SET generated_at = updated_at WHERE status = 'ready' AND generated_at = ''");

  // ===== 领域包（zx_20261021_3 批一: 庄子·指穷于为薪，火传也）=====
  //   `wa_domain_packs` = **可携带资产**（从某项目派生的三节 JSON）；`wa_project_domain_packs` = **启用关系**。
  //   两表刻意分开：导入/共享只落资产（不启用），启用是本机用户的显式动作。
  //   ⚠ 不建外键：`wa_project_knowledge` 亦无外键，删除全走 `deleteProjectCascade` 的显式清理；
  //     且源项目被删时**资产要留下**（已经带走的东西不该随源消失）。
  //   ⚠ 建表**必须在 `CREATE TABLE` 段**、不得放进上方 migrations 数组。
  //   语义单一真源在 `core/domain-pack.ts`，此处只建表。
  db.exec(`CREATE TABLE IF NOT EXISTS wa_domain_packs (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    description TEXT DEFAULT '',
    pack_json TEXT NOT NULL,
    source_project_id TEXT,
    source_project_name TEXT DEFAULT '',
    -- zx_20261030_1 M6（大野耐一·现地现物 / 王阳明·知行合一）: 包**来路**——
    --   'user' = 用户主动生成/导入；'auto_candidate' = 系统按项目知识建议的候选包（**永不自动启用**）。
    --   'dismissed_at' 非空 = 用户已忽略该候选（同一来源项目不再重复建议）。
    --   语义单一真源 core/domain-pack.ts；本处只建列。
    origin TEXT NOT NULL DEFAULT 'user',
    dismissed_at TEXT,
    created_at TEXT DEFAULT (datetime('now')),
    updated_at TEXT DEFAULT (datetime('now'))
  )`);
  // 老库补列：本表建在 migrations 数组**之后**，故 ALTER 只能跟在这里（放前面会被 try/catch 静默吞掉）。
  try { db.exec("ALTER TABLE wa_domain_packs ADD COLUMN origin TEXT NOT NULL DEFAULT 'user'"); } catch { /* 列已存在 */ }
  try { db.exec("ALTER TABLE wa_domain_packs ADD COLUMN dismissed_at TEXT"); } catch { /* 列已存在 */ }
  db.exec(`CREATE TABLE IF NOT EXISTS wa_project_domain_packs (
    project_id TEXT NOT NULL,
    pack_id TEXT NOT NULL,
    applied_at TEXT DEFAULT (datetime('now')),
    PRIMARY KEY (project_id, pack_id)
  )`);
  db.exec(`CREATE INDEX IF NOT EXISTS idx_wa_project_domain_packs_pack ON wa_project_domain_packs(pack_id)`);

  // ===== 已安装团队包登记（zx_20261202_8: 维特根斯坦·意义即使用 / 管子·度量衡）=====
  //   一行 = 一个已装包（`manifest_id` 唯一）；卸载只删登记、不删组件（组件可能已被用户改过）。
  //   `component_json` 记安装时各组件的新行 id / 落点，供卸载回执如实列出。
  //   ⚠ 语义单一真源在 `core/team-bundle.ts`，此处只建表；建表必须在 `CREATE TABLE` 段。
  db.exec(`CREATE TABLE IF NOT EXISTS wa_installed_bundles (
    id TEXT PRIMARY KEY,
    remote_item_id TEXT NOT NULL DEFAULT '',
    manifest_id TEXT NOT NULL,
    name TEXT NOT NULL,
    version TEXT NOT NULL,
    source_node_id TEXT NOT NULL,
    installed_at TEXT DEFAULT (datetime('now')),
    component_json TEXT NOT NULL DEFAULT '[]'
  )`);
  db.exec(`CREATE UNIQUE INDEX IF NOT EXISTS idx_installed_bundles_manifest ON wa_installed_bundles(manifest_id)`);

  // ===== 项目知识蒸馏卡（zx_20261023_5 批二: 维特根斯坦·意义即使用 / 道德经·少则得）=====
  //   知识册按"节"给，卡按"一句"给：从九节册 + 三类记忆 + 已归档产出物标题**确定性**压成小卡
  //   （每张 ≤60 token），注入时按任务形态/关键词只挑 ≤5 张。`status` ∈ active|pending：
  //   验收失败落 pending，**下一次蒸馏才并入 active**（只生成不自动生效）。
  //   ⚠ 语义单一真源在 `core/knowledge-cards.ts`，此处只建表；建表**必须在 `CREATE TABLE` 段**。
  db.exec(`CREATE TABLE IF NOT EXISTS wa_knowledge_cards (
    id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL,
    kind TEXT NOT NULL,
    text TEXT NOT NULL,
    source TEXT NOT NULL DEFAULT '',
    confidence REAL NOT NULL DEFAULT 0.5,
    tokens INTEGER NOT NULL DEFAULT 0,
    status TEXT NOT NULL DEFAULT 'active',
    created_at TEXT DEFAULT (datetime('now')),
    updated_at TEXT DEFAULT (datetime('now'))
  )`);
  db.exec(`CREATE UNIQUE INDEX IF NOT EXISTS idx_wa_knowledge_cards_key ON wa_knowledge_cards(project_id, kind, source, text)`);
  db.exec(`CREATE INDEX IF NOT EXISTS idx_wa_knowledge_cards_project ON wa_knowledge_cards(project_id, status, kind)`);

  // ===== 上下文注入明细账（zx_20261018_1 批七: 管子·度量衡／王阳明·知行合一）=====
  //   「这次任务往上下文里放进了什么、多少字、后来成没成」——一本可回流的账。
  //   `source` ∈ memory|knowledge|domain_pack|project_profile|knowledge_card（批七先记前两源；zx_20261021_3 批一扩
  //   `domain_pack`，zx_20261022_3 批八扩 `project_profile`，zx_20261023_5 批二扩 `knowledge_card`——只加枚举值、不改形状）；`ref_id` 对 memory
  //   是 `wa_memories.id`，对 knowledge 是**节名**（`wa_project_knowledge.section`，与
  //   `PROJECT_KNOWLEDGE_SECTION_LABEL` 同一套稳定 ref id），对 domain_pack 是 `wa_domain_packs.id`，
  //   对 project_profile 是 `profile:<hash12>`（"注入了哪一版画像"可回查），
  //   对 knowledge_card 是卡的稳定 id（`kc-<hash8>`，"本轮注入了哪几张卡"逐张可数）。
  //   **唯一键 `(task_id, source, ref_id)`**：同一任务同一件事重复注入只有一行（R-62）——
  //   resume/多次装配不得把同一笔账记两遍。
  //   `outcome` ∈ pending|completed|failed：注入时记 `pending`，任务收口时**回填**（R-61）。
  //   ⚠ 建表**必须在 `CREATE TABLE` 段**、不得放进上方 migrations 数组——数组先于建表执行（既有的坑）。
  db.exec(`CREATE TABLE IF NOT EXISTS wa_context_injections (
    id TEXT PRIMARY KEY,
    task_id TEXT NOT NULL,
    source TEXT NOT NULL,
    ref_id TEXT NOT NULL,
    chars INTEGER NOT NULL DEFAULT 0,
    est_tokens INTEGER NOT NULL DEFAULT 0,
    outcome TEXT NOT NULL DEFAULT 'pending',
    created_at TEXT DEFAULT (datetime('now')),
    updated_at TEXT DEFAULT (datetime('now'))
  )`);
  db.exec(`CREATE UNIQUE INDEX IF NOT EXISTS idx_wa_context_injections_key ON wa_context_injections(task_id, source, ref_id)`);
  db.exec(`CREATE INDEX IF NOT EXISTS idx_wa_context_injections_ref ON wa_context_injections(source, ref_id, outcome)`);

  // zx_20261124_1「准·常」：模型配置建议台账（只产 pending，人工接受后才落地）。
  db.exec(MODEL_ADVISORIES_DDL);

  // ===== 原文副本留存（zx_20261204_8 S6「简·留」: 兵法·致人而不致于人／管子·度量衡）=====
  //   被压缩/被裁掉的原文片段留在**本机** SQLite（不上传、不进 ANS），换成一个可引用的句柄：
  //   「账上写了句柄 ⇒ 就能取回；取不回（已驱逐）⇒ 如实说取不回」。
  //   · 句柄永驻、正文可驱逐（超 64 MiB 按 `last_read_at` 最旧先抹正文、标 `evicted=1`，行不删）；
  //   · 停用口是 setting `context.payload_store`（停用即不落盘，**表与数据保留不删**）；
  //   · 语义单一真源在 `core/context-payloads.ts`（含索引 DDL 的 `ensureContextPayloadTable`），
  //     此处只建表——索引由 `ensureContextPayloadTable` 幂等补齐（DAO 首次调用即建）。
  db.exec(CONTEXT_PAYLOAD_DDL);

  // 默认 ANS 配置（首次启动写入）
  const ensureSetting = (k: string, v: string) => {
    const exists = db.prepare('SELECT 1 FROM wa_settings WHERE key=?').get(k);
    if (!exists) db.prepare('INSERT INTO wa_settings (key,value) VALUES (?,?)').run(k, v);
  };
  // zx_20260930 M9: 缺省值取 **一处真源**——此前这三行的字面量与读取侧各存一份，
  //   两边漂开即是"首启写进去的身份"与"读出来签名的身份"不一致（恒 401 且看不出为什么）。
  // zx_20261005 M16: 真源换成 `ansSeedCreds()`——它**依构建形态**给值（开发写 dev-key/dev-secret，
  //   生产写空串）。这里必须与 `resolveAnsCreds` 的尾端同源：若生产首启仍写入 dev-key，则
  //   `resolveAnsCreds` 的 `read()` 会读到它、永远落不到尾端形态开关上（形同虚设）。
  const seedCreds = ansSeedCreds();
  ensureSetting('ans_server_url', process.env.ANS_SERVER_URL ?? seedCreds.url);
  ensureSetting('ans_api_key', process.env.ANS_API_KEY ?? seedCreds.apiKey);
  ensureSetting('ans_secret_key', process.env.ANS_SECRET_KEY ?? seedCreds.secretKey);
  // zx_20260907 M1(A1/A2): 记忆归档保留期(0=关闭) / 验收通过→成功配方(exemplar)沉淀
  ensureSetting('memory.archive_retention_days', '90');
  ensureSetting('memory.outcome_exemplar', 'true');
  // zx_20260908 A2(为道日损): 后台巩固对闲置项目(近7天无任务/记忆活动)跳过 LLM 密集 Phase——memory.consolidation_idle_skip(0=关闭)
  ensureSetting('memory.consolidation_idle_skip', 'true');
  // zx_20260908_1 A1/A2(少则得·用法即意义): 同任务 verified receipt 去重归并(非重复新增) / §3 有效样板按被应用证据优先注入
  ensureSetting('memory.receipt_dedup', 'true');
  ensureSetting('memory.exemplar_effect_rank', 'true');
  // zx_20260930 M7-f(巴特莱特·图式重构): 任务相关记忆按"当下任务的需求"重建条序（缺省即开；关 ⇒ 旧口径 A/B）
  ensureSetting('memory.schema_recall', 'true');
  // zx_20260907 M2(B1/B2): 产出物版本起点基线(新建doc落v1,仅新写不补录) / 验收透出(doc已核显徽标)
  ensureSetting('deliverable.first_write_v1', 'true');
  ensureSetting('deliverable.show_acceptance', 'true');
  // zx_20260908 M2(B1/B2): 项目成果交付单凝练视图 / 任务列表成果摘要 / primary 主要成果星标(展示+人工可标)
  ensureSetting('deliverable.show_delivery_digest', 'true');
  ensureSetting('deliverable.task_achievement_summary', 'true');
  ensureSetting('deliverable.primary_marker', 'true');
  // zx_20260908_1 B1/B2(空性·缘起归窗 / 知行合一): 交付单时间窗切换(全部/近30/近7) / finalize 自动落首个 primary(可人工撤)
  ensureSetting('deliverable.digest_window_switch', 'true');
  ensureSetting('deliverable.primary_auto', 'true');
  // zx_20260909_1 M3(C1 维特根斯坦·可判定到具体 doc): per-doc 验收位读位——doc 级各自显 ✓; false 回落旧"任务 ctx 扇出"
  ensureSetting('deliverable.per_doc_acceptance', 'true');
  // zx_20260909_1 M4(Z1 王阳明·为之于未有): 新建任务弹窗显示"关联方案(规划)"下拉(创建即落 scheme_ref); false 隐藏仅留详情页事后关联
  ensureSetting('plan.link_at_create', 'true');
  // zx_20260909 Y1/Y2(空性·如实 / 少则得·克制): IM 完成/失败回话"主要成果摘要化"(false=回旧丢原文) / 入站耗时处理前 busy ack(0=关) /
  // 超长运行一次在场回话(分钟, 0=关)——微信日常在用, 报主要成果不丢半截 markdown, 不刷屏
  ensureSetting('im.completion_summary', 'true');
  ensureSetting('im.busy_ack', 'true');
  ensureSetting('im.long_running_progress_min', '15');
  // zx_20260909_1 M1/M2(域A · 空性·假名/王阳明·致良知): IM 通知目标=任务创建人(false 回落旧"全渠道最近发言路人"广播) /
  // agent 判定需人工介入暂停→推创建人 IM(false 静默) / 出站失败短窗补发(分钟, 0=关)
  ensureSetting('im.notify_to_creator', 'true');
  ensureSetting('im.notify_pause_needed', 'true');
  ensureSetting('im.outbox_retry_min', '10');
  // zx_20260909 X1(黑格尔·整体中成其自身): 就地成果详情抽屉(交付单/最近产出物/任务详情/CommandPalette 点 doc 就地展开版本流·验收·溯源)
  ensureSetting('deliverable.doc_drawer', 'true');
  // zx_20260908 D1/D4: 全局「执行在场条」(任意页可见运行数/最长时长) + 僵尸"运行中"无推进反色提示
  ensureSetting('ui.presence_bar', 'true');
  ensureSetting('ui.stale_running_hint', 'true');
  // zx_20260908_1 D1/D2(如实呈现实时/不展开窗口亦处置): 最小化在场(窗口标题+托盘 tooltip 带运行数) / 托盘运行任务菜单(直达/暂停)
  ensureSetting('ui.presence_minimize', 'true');
  ensureSetting('ui.tray_presence_menu', 'true');
  // zx_20261005 M7(K-4 试用) + zx_20261016_4(补·试用**不可重置**):
  //   14 天全功能试用；此值＝`resolveLicenseState` 判"试用中/已过期"的唯一时间锚（读到非法值/无此行 ⇒
  //   community，兜底判在 `license.ts`，不在此处）。
  //   ⚠ 原实现只用 `ensureSetting` 写**库内一行**（`ensureSetting` 只在缺时插）⇒ **删掉那行**即让下次启动
  //     把"此刻"重算进去 ⇒ 试用永远重置，且经 `team-gate.ts` 顺带白拿全部 Team 能力。
  //   今改为**两处锚点取早者**：库内这行 + 库外封印 `license-anchor.json`；每次启动裁决后**回写两处**，
  //     任一侧被删/被改成未来时刻，都由另一侧顶回（详见 `core/license-anchor.ts` 头注释的诚实边界）。
  const trialSealPath = path.join(dataDir, TRIAL_ANCHOR_FILENAME);
  const trialRow = db.prepare('SELECT value FROM wa_settings WHERE key=?').get(LICENSE_SETTING_KEYS.trialStartedAt) as
    | { value?: string }
    | undefined;
  const trialAnchor = resolveTrialAnchor({
    dbValue: trialRow?.value,
    sealValue: readSeal(trialSealPath),
    now: new Date(),
  });
  // 回写用 `INSERT OR REPLACE`（不是 `ensureSetting` 的"只在缺时插"）——自愈那一跳靠的就是它能把被删的行写回来。
  db.prepare("INSERT OR REPLACE INTO wa_settings (key,value,updated_at) VALUES (?,?,datetime('now'))")
    .run(LICENSE_SETTING_KEYS.trialStartedAt, trialAnchor.startIso);
  if (!writeSeal(trialSealPath, trialAnchor.startIso)) {
    console.warn(`[DB] 试用封印文件写入失败——起算点仅存于库内，可被重置：${trialSealPath}`);
  }
  // zx_20261012_2 批一（策略可配）: 熔断/通知策略的阈值与窗口 + 策略闸开关。
  //   此前这些值全写在 `policy-engine.ts` 源码里、`wa_settings` 无键 ⇒ 用户无处可调。
  //   阈值缺省**由 `DEFAULT_POLICIES` 派生**（`policySettingDefaults()`），此处只登记键、不手抄数字。
  for (const [k, v] of policySettingDefaults()) ensureSetting(k, v);
  ensureSetting('engine.policy_check', 'true');
  // zx_20261014_4 批一（道德经·善闭无关楗而不可开）: **入站门**——**显式缺省关**。
  //   ⚠ 这一行不是"顺手登记"：`boolSetting` 的判据是"只有明确说关才算关"（缺省即开），
  //     漏此行的机器会把入站端口默认敞开在局域网上。反证断言见 `scripts/rr_zx_20261014_4.ts` G-1b。
  ensureSetting('node.external_inbound', 'false');

  // ===== 种子数据：默认管理员 =====
  // zx_20261029_2 M6：种子管理员**同样要过本机账号闸**（`assertSeatAvailable`）。首次安装时
  //   `wa_users` 为空 ⇒ 必过；只有在"种子行被删、且已有成员坐满上限"这种异常态才会被拦——
  //   此时**不造超编账号、也不让启动崩**，如实告警后跳过（与席位闸"只拦新增"同向）。
  const seedAdmin = db.prepare('SELECT id FROM wa_users WHERE email = ?').get(SEED_OWNER_EMAIL);
  let seedAllowed = !!seedAdmin;
  if (!seedAdmin) {
    try {
      assertSeatAvailable(db, resolveLicenseTier(db));
      seedAllowed = true;
    } catch (err) {
      if (err instanceof SeatLimitError) {
        console.warn(`[DB] 默认管理员未创建：${err.message}`);
      } else {
        throw err;
      }
    }
  }
  if (seedAllowed && !seedAdmin) {
    const salt = crypto.randomBytes(16).toString('hex');
    const hash = crypto.createHash('sha256').update(salt + 'admin123').digest('hex');
    const id = crypto.randomUUID();
    db.prepare("INSERT INTO wa_users (id, email, name, role) VALUES (?, ?, ?, 'super_admin')").run(id, SEED_OWNER_EMAIL, '管理员');
    db.prepare('INSERT INTO wa_user_credentials (user_id, password_hash) VALUES (?, ?)').run(id, `${salt}:${hash}`);
    console.log(`[DB] 已创建默认管理员: ${SEED_OWNER_EMAIL} / admin123`);
  }

  // ===== B1: 任务模板种子化（内置模板 source='system'；后续匹配从表读取）=====
  // zx_20261005 M15：由「表空才种子」改为**逐 id `INSERT OR IGNORE`**——否则新增的内置示例模板
  //   只对新库可见，已装用户的库里永远补不上（上手第一跳的"跑出第一个成果"就少了现成素材）。
  // zx_20261222_8 R7-D：从「增不改」升级为「增 + 仅同步未被用户改过的旧种子」：
  //   用 wa_settings['template.seed_hashes'] 记录上次种子内容指纹；行指纹 == 上次种子指纹 / 已知旧版指纹
  //   且 source='system'、status='active' 时才 UPDATE 为新版内容；用户编辑过 / disabled / deleted /
  //   非 system 的行一律保留不动（不覆盖、不复活、不改 source/priority/match_count）。
  const insTpl = db.prepare('INSERT OR IGNORE INTO wa_task_templates (id, name, category, description, subtasks, keywords, status, priority, source) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)');
  const selTpl = db.prepare('SELECT id, name, category, description, subtasks, keywords, status, source FROM wa_task_templates WHERE id = ?');
  const updTpl = db.prepare("UPDATE wa_task_templates SET name = ?, category = ?, description = ?, subtasks = ?, keywords = ?, updated_at = datetime('now') WHERE id = ? AND source = 'system' AND status = 'active'");
  let seedHashes: Record<string, string> = {};
  try {
    const hrow = db.prepare('SELECT value FROM wa_settings WHERE key = ?').get(TEMPLATE_SEED_HASH_SETTING) as { value?: string } | undefined;
    if (hrow?.value) seedHashes = JSON.parse(hrow.value) as Record<string, string>;
  } catch { seedHashes = {}; }
  let seeded = 0;
  let synced = 0;
  for (const tpl of Object.values(TASK_TEMPLATES)) {
    const newHash = templateSeedHash(tpl);
    const r = insTpl.run(tpl.id, tpl.name, tpl.category, tpl.description, JSON.stringify(tpl.subtasks), JSON.stringify(tpl.keywords), 'active', 0, 'system');
    if (r.changes > 0) {
      seeded += r.changes;
      seedHashes[tpl.id] = newHash;
      continue;
    }
    let existing: { id: string; name: string; category: string; description: string; subtasks: string; keywords: string; status: string; source: string } | undefined;
    try { existing = selTpl.get(tpl.id) as typeof existing; } catch { existing = undefined; }
    if (!existing || existing.source !== 'system' || existing.status !== 'active') continue;
    let oldSub: unknown = existing.subtasks;
    let oldKw: unknown = existing.keywords;
    try { oldSub = JSON.parse(existing.subtasks); oldKw = JSON.parse(existing.keywords); } catch { /* 坏 JSON 按原值比指纹，不覆盖 */ }
    const rowHash = templateSeedHash({ name: existing.name, category: existing.category, description: existing.description, subtasks: oldSub as never, keywords: oldKw as never });
    if (rowHash === newHash) {
      seedHashes[tpl.id] = newHash;
      continue;
    }
    const prevHash = seedHashes[tpl.id] || LEGACY_TEMPLATE_SEED_HASHES[tpl.id];
    if (!prevHash || rowHash !== prevHash) continue; // 用户编辑/未知来源：保留
    const u = updTpl.run(tpl.name, tpl.category, tpl.description, JSON.stringify(tpl.subtasks), JSON.stringify(tpl.keywords), tpl.id);
    if (u.changes > 0) {
      synced += u.changes;
      seedHashes[tpl.id] = newHash;
    }
  }
  try {
    db.prepare("INSERT OR REPLACE INTO wa_settings (key, value, updated_at) VALUES (?, ?, datetime('now'))").run(TEMPLATE_SEED_HASH_SETTING, JSON.stringify(seedHashes));
  } catch { /* 设置表缺失不阻断启动 */ }
  if (seeded > 0) console.log('[DB] 已种子化任务模板:', seeded, '/', Object.keys(TASK_TEMPLATES).length);
  if (synced > 0) console.log('[DB] 已同步内置任务模板更新:', synced);

  // 启动时重置残留状态（IM渠道不再重置，由initImIpc的启动恢复逻辑接管）
  // zx_20260917 M1: 逐条走 `pauseTask`（唯一写入口）——批量 UPDATE 落不下「因」，事后无人知道
  // 这批任务是"上一进程残留"还是"用户按了暂停"。注：此处尚无 eventStore，`emit` 内已 try/catch。
  const residual = db.prepare("SELECT id FROM wa_tasks WHERE status IN ('executing','preparing')").all() as Array<{ id: string }>;
  for (const t of residual) {
    pauseTask(db, { taskId: t.id, reason: PAUSE_REASON_STARTUP_SWEEP });
  }

  // zx_20261121_1 M1：旧 `wa_skills.project_id` 行迁入 `wa_project_skills`。
  //   逐行核对通过才删旧行；失败保留旧行，由 `loadSkillsFromDb` 的项目作用域兜底注册。
  try {
    const skillMig = migrateLegacyProjectSkills(db);
    if (skillMig.legacy > 0) {
      console.log('[DB] 项目技能迁移:', skillMig.legacy, '行 →', skillMig.migrated, '行；删除旧行:', skillMig.deleted ? '是' : `否（核对未过 ${skillMig.left} 行）`);
    }
  } catch (e) {
    console.warn('[DB] 项目技能迁移跳过:', (e as Error).message);
  }

  // zx_20261129_3 B1：旧「借住 semantic 记忆」的用户偏好迁入独立表（幂等；旧行不删，可回滚）。
  try {
    const prefMig = migrateLegacyUserPreferences(db);
    if (prefMig.legacy > 0) {
      console.log(
        '[DB] 用户偏好迁移:',
        prefMig.legacy,
        '行 → 新建',
        prefMig.migrated,
        '；已存在跳过',
        prefMig.skipped,
        '；无归属跳过',
        prefMig.unattributed,
      );
    }
  } catch (e) {
    console.warn('[DB] 用户偏好迁移跳过:', (e as Error).message);
  }

  console.log('[DB] 数据库已初始化:', dbPath);
  return db;
}

/**
 * zx_20261029_2 M1（庄子·不预设）: 把旧设备的派生类目补齐。
 *
 * 只处理 `kind_class=''` 的行（幂等）；依据只有已落库的**自述** `kind`/`protocol`/`capabilities_json`。
 * 米家旧行的 model 未落库 ⇒ 保持 `unknown`（如实"未识别"，**不**按名字猜）；有 token 的新发现会补上。
 * 返回回填行数（受控回归据此做 0→N 的正面断言）。
 */
export function backfillDeviceKindClasses(db: Database.Database): number {
  const rows = db.prepare(
    "SELECT id, kind, protocol, capabilities_json FROM wa_devices WHERE kind_class IS NULL OR TRIM(kind_class) = ''",
  ).all() as Array<{ id: string; kind: string | null; protocol: string | null; capabilities_json: string | null }>;
  if (rows.length === 0) return 0;
  const upd = db.prepare('UPDATE wa_devices SET kind_class = ? WHERE id = ?');
  let n = 0;
  // 逐行普通写（幂等：只碰空值行）；不开事务——启动路径单次、失败可重入，且便于受控回归直跑。
  for (const row of rows) {
    let capabilities: string[] = [];
    try {
      const parsed = JSON.parse(String(row.capabilities_json ?? '[]'));
      if (Array.isArray(parsed)) capabilities = parsed.filter((c): c is string => typeof c === 'string');
    } catch {
      capabilities = [];
    }
    const kindClass = kindClassOf({
      kind: String(row.kind ?? 'unknown'),
      protocol: String(row.protocol ?? ''),
      capabilities,
    });
    upd.run(kindClass, row.id);
    n += 1;
  }
  return n;
}
