import type Database from 'better-sqlite3';
// zx_20261217_5 B3（M-14）：开库改走驱动解耦入口（WA_DB_DRIVER=node-sqlite / ABI 不符自动退 node:sqlite）。
import { openAnsDatabase } from './driver.js';
import path from 'node:path';
import fs from 'node:fs';
// zx_20261112_2 B4：历史用量账回填（名字 → 唯一 id；幂等）。
import { backfillModelRefs } from '../services/model-ref.js';

const DATA_DIR = path.resolve(process.cwd(), '../../data');

export function initDatabase(dbPath?: string): Database.Database {
  // zx_20261022_3 批二：显式路径（`ANS_DB_PATH`，测试/多实例）时建**它自己的**目录；
  //   不设时行为不变（仍落 DATA_DIR）。只为多起一个实例而改生产默认。
  const target = dbPath ?? path.join(DATA_DIR, 'ans-server.db');
  const dir = path.dirname(target);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }

  const db = openAnsDatabase(target);
  // zx_20261217_5 B3：`.pragma()` 是 better-sqlite3 专有方法；`exec('PRAGMA …')` 两驱动通吃（语义不变）。
  db.exec('PRAGMA journal_mode = WAL');
  db.exec('PRAGMA foreign_keys = ON');

  db.exec(`
    CREATE TABLE IF NOT EXISTS ans_ai_providers (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      base_url TEXT,
      status TEXT DEFAULT 'active',
      source TEXT DEFAULT 'user',
      created_at TEXT DEFAULT (datetime('now')),
      updated_at TEXT DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS ans_ai_models (
      id TEXT PRIMARY KEY,
      provider_id TEXT REFERENCES ans_ai_providers(id),
      name TEXT NOT NULL,
      capabilities TEXT DEFAULT '[]',
      context_window INTEGER DEFAULT 4096,
      max_output_tokens INTEGER DEFAULT 1024,
      input_price_per_1k REAL DEFAULT 0.0,
      output_price_per_1k REAL DEFAULT 0.0,
      status TEXT DEFAULT 'active',
      source TEXT DEFAULT 'user',
      description TEXT DEFAULT '',
      created_at TEXT DEFAULT (datetime('now')),
      updated_at TEXT DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS ans_model_endpoints (
      id TEXT PRIMARY KEY,
      model_id TEXT REFERENCES ans_ai_models(id),
      url TEXT NOT NULL,
      api_key_ref TEXT NOT NULL,
      priority INTEGER DEFAULT 0,
      weight REAL DEFAULT 1.0,
      status TEXT DEFAULT 'active',
      created_at TEXT DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS ans_skills (
      id TEXT PRIMARY KEY,
      name TEXT UNIQUE NOT NULL,
      description TEXT DEFAULT '',
      input_schema TEXT DEFAULT '{}',
      mcp_server_id TEXT,
      tags TEXT DEFAULT '[]',
      status TEXT DEFAULT 'active',
      created_at TEXT DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS ans_mcp_servers (
      id TEXT PRIMARY KEY,
      name TEXT UNIQUE NOT NULL,
      endpoint TEXT NOT NULL,
      transport TEXT DEFAULT 'streamable-http',
      auth_config TEXT DEFAULT '{"type":"none"}',
      status TEXT DEFAULT 'active',
      health_check_at TEXT,
      cached_tools TEXT DEFAULT '[]',
      cached_server_info TEXT DEFAULT '{}',
      created_at TEXT DEFAULT (datetime('now')),
      user_disabled INTEGER NOT NULL DEFAULT 0
    );

    CREATE TABLE IF NOT EXISTS ans_a2a_servers (
      id TEXT PRIMARY KEY,
      name TEXT UNIQUE NOT NULL,
      agent_card_url TEXT NOT NULL,
      capabilities TEXT DEFAULT '[]',
      auth_config TEXT DEFAULT '{"type":"none"}',
      status TEXT DEFAULT 'active',
      health_check_at TEXT,
      created_at TEXT DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS ans_billing_records (
      id TEXT PRIMARY KEY,
      endpoint_id TEXT,
      model_id TEXT,
      project_id TEXT,
      tokens_in INTEGER DEFAULT 0,
      tokens_out INTEGER DEFAULT 0,
      cost REAL DEFAULT 0.0,
      currency TEXT DEFAULT 'USD',
      created_at TEXT DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS ans_audit_logs (
      id TEXT PRIMARY KEY,
      actor TEXT,
      action TEXT,
      resource_type TEXT,
      resource_id TEXT,
      detail TEXT DEFAULT '{}',
      ip TEXT,
      created_at TEXT DEFAULT (datetime('now'))
    );

    -- zx_20261004 M1 副产物：**API Key 表由 schema 拥有**（此前只有 ApiKeyManager 的惰性 DDL）。
    --   病根：initDatabase 里的 ALTER TABLE ans_api_keys ADD COLUMN resource_groups/secret_enc
    --   跑在**建表之前**——ans_api_keys 要到首次 new ApiKeyManager(db) 才存在 ⇒ 那两条 ALTER
    --   在**全新库**上静默失败（catch {}），于是新库的 ans_api_keys 既无 resource_groups 也无
    --   secret_enc：createApiKey 直接 SQLITE_ERROR、HMAC 取不到明文密钥。老库因表已存在而侥幸无碍。
    --   把建表收进 schema（含全部列）即除根；ApiKeyManager 那句 CREATE TABLE IF NOT EXISTS 退化为空操作。
    CREATE TABLE IF NOT EXISTS ans_api_keys (
      id TEXT PRIMARY KEY,
      key_prefix TEXT NOT NULL,
      secret_hash TEXT NOT NULL,
      secret_enc TEXT DEFAULT '',
      name TEXT DEFAULT '',
      status TEXT DEFAULT 'active',
      resource_groups TEXT DEFAULT '[]',
      created_at TEXT DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_ans_api_keys_prefix ON ans_api_keys(key_prefix);

    CREATE TABLE IF NOT EXISTS ans_plugin_marketplaces (
      id TEXT PRIMARY KEY,
      name TEXT UNIQUE NOT NULL,
      source_type TEXT NOT NULL,
      source_url TEXT NOT NULL,
      source_ref TEXT DEFAULT 'main',
      status TEXT DEFAULT 'active',
      auto_refresh INTEGER DEFAULT 1,
      last_refresh_at TEXT,
      created_at TEXT DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS ans_plugins (
      id TEXT PRIMARY KEY,
      marketplace_id TEXT REFERENCES ans_plugin_marketplaces(id),
      name TEXT NOT NULL,
      version TEXT DEFAULT '0.1.0',
      display_name TEXT,
      description TEXT,
      description_zh TEXT,
      author TEXT,
      language TEXT DEFAULT 'en',
      category TEXT,
      tags TEXT DEFAULT '[]',
      source_path TEXT,
      state TEXT DEFAULT 'available',
      installed_version TEXT,
      installed_at TEXT,
      user_config TEXT DEFAULT '{}',
      stars REAL DEFAULT 0,
      install_count INTEGER DEFAULT 0,
      status TEXT DEFAULT 'active',
      created_at TEXT DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS ans_plugin_registrations (
      id TEXT PRIMARY KEY,
      plugin_id TEXT REFERENCES ans_plugins(id),
      resource_type TEXT NOT NULL,
      ans_resource_id TEXT NOT NULL,
      created_at TEXT DEFAULT (datetime('now'))
    );

    CREATE INDEX IF NOT EXISTS idx_ans_plugins_marketplace ON ans_plugins(marketplace_id);
    CREATE INDEX IF NOT EXISTS idx_ans_plugins_state ON ans_plugins(state);
    CREATE INDEX IF NOT EXISTS idx_ans_registrations_plugin ON ans_plugin_registrations(plugin_id);

    CREATE INDEX IF NOT EXISTS idx_ans_billing_created ON ans_billing_records(created_at);
    CREATE INDEX IF NOT EXISTS idx_ans_billing_model ON ans_billing_records(model_id);
    CREATE INDEX IF NOT EXISTS idx_ans_billing_project ON ans_billing_records(project_id);
    CREATE INDEX IF NOT EXISTS idx_ans_audit_created ON ans_audit_logs(created_at);
    CREATE INDEX IF NOT EXISTS idx_ans_models_provider ON ans_ai_models(provider_id);
    CREATE INDEX IF NOT EXISTS idx_ans_endpoints_model ON ans_model_endpoints(model_id);

    -- P0.5: 模型质量日志（实践验证模型选择）
    CREATE TABLE IF NOT EXISTS ans_model_quality_logs (
      id TEXT PRIMARY KEY,
      model_id TEXT REFERENCES ans_ai_models(id),
      project_id TEXT,
      task_type TEXT,
      capability TEXT,
      success INTEGER DEFAULT 1,
      output_accepted INTEGER DEFAULT 1,
      token_efficiency REAL,
      latency_ms INTEGER,
      created_at TEXT DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_ans_quality_model ON ans_model_quality_logs(model_id);
    CREATE INDEX IF NOT EXISTS idx_ans_quality_project ON ans_model_quality_logs(project_id);

    -- zx_20261004 M1：工蚁**节点注册表**（K-5 一节点一 key；K-11 预设三档角色）。
    --   一行 = 一台已注册的工蚁桌面。api_key_prefix 指向 ans_api_keys（key 由注册时签发），
    --   resource_group 恒为 node:<node_id>。JSON 列（capabilities/card/status）原样存、读面解出。
    CREATE TABLE IF NOT EXISTS ans_nodes (
      id TEXT PRIMARY KEY,
      node_id TEXT UNIQUE NOT NULL,
      name TEXT DEFAULT '',
      api_key_prefix TEXT DEFAULT '',
      resource_group TEXT DEFAULT '',
      platform TEXT DEFAULT '',
      role TEXT DEFAULT 'worker',
      weight REAL DEFAULT 1.0,
      participate INTEGER DEFAULT 1,
      capabilities_json TEXT DEFAULT '[]',
      card_json TEXT DEFAULT '{}',
      status_json TEXT DEFAULT '{}',
      enrolled_at TEXT DEFAULT (datetime('now')),
      last_seen_at TEXT,
      status TEXT DEFAULT 'active',
      -- zx_20261217_4 S1「可达」：节点自报的私网可达地址快照（host:port）；未共享/未上送为 NULL
      --   （**不补空串、不编默认**）。仅经 GET /api/v1/nodes 的节点行返回，不进能力卡/门牌/日志。
      reach_addr TEXT DEFAULT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_ans_nodes_status ON ans_nodes(status);
    CREATE INDEX IF NOT EXISTS idx_ans_nodes_last_seen ON ans_nodes(last_seen_at);

    -- zx_20261004 M1：**注册令牌**（K-9 令牌自助注册）。一次性/有限次/可过期。
    CREATE TABLE IF NOT EXISTS ans_enrollment_tokens (
      token TEXT PRIMARY KEY,
      created_by TEXT DEFAULT '',
      note TEXT DEFAULT '',
      max_uses INTEGER DEFAULT 1,
      used_count INTEGER DEFAULT 0,
      expires_at TEXT,
      created_at TEXT DEFAULT (datetime('now'))
    );

    -- zx_20261004 M12：**中转队列**（AI 终端 → ANS → 工蚁 → 回传）。
    --   桌面无监听端口（§1.2）⇒ AI 终端不能直连工蚁，唯一形态是"经 ANS 中转"。
    --   状态机 pending（无可派节点，等）→ assigned（已选目标，工蚁待拉）→ done/error（回传终态）。
    --   target_node_id 为空 = 尚未选到目标（pending）；claimed/done 时刻为审计留痕（M13 可见）。
    CREATE TABLE IF NOT EXISTS ans_node_requests (
      id TEXT PRIMARY KEY,
      category TEXT NOT NULL,
      payload_json TEXT DEFAULT '{}',
      requester_key_prefix TEXT DEFAULT '',
      requester_node_id TEXT,
      target_node_id TEXT,
      status TEXT DEFAULT 'pending',
      result_json TEXT,
      -- zx_20261011_1 M4（双向澄清）：一问一答两列 + 问题状态（'asked'/'answered'）。
      --   B 端提问落 question_json/status='asked' 并把请求转 'awaiting_answer'；A 端作答落 answer_json/status='answered' 并转回 'assigned'。
      question_json TEXT,
      answer_json TEXT,
      question_status TEXT,
      -- zx_20261027_3 M1：择机快照（层组/净收益/余力/槽位/人话理由）——面板与日志可答「为什么派给它」。
      selection_json TEXT,
      -- zx_20261030_1 M2：执行方进度快照 {step,total,note,at}——派活方据此显示「第 3/8 步」。
      --   可空：对端旧版本不上报 ⇒ NULL（界面说"对方未上报进度"，不退化成 0%）。
      progress_json TEXT,
      -- zx_20261030_1 M3：派活方叫停标志（1 = 已请求停止）。执行方在检查点读到即真停并回传 cancelled；
      --   pending 件由 ANS 直接置 cancelled（无需执行方参与）。
      cancel_requested INTEGER DEFAULT 0,
      -- zx_20261129_3 A1「约」：派单优先级（0–9，高者先认领）与执行租约。
      --   lease_expires_at：执行方每次心跳续租；过期由 ANS 惰性收口为 error(lease_expired)。
      --   attempts：被回收次数（0 = 从未过期）。三列均可空/有缺省，旧行 ALTER 后自动补齐。
      priority INTEGER DEFAULT 0,
      lease_expires_at TEXT,
      attempts INTEGER DEFAULT 0,
      created_at TEXT DEFAULT (datetime('now')),
      claimed_at TEXT,
      done_at TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_ans_node_requests_target ON ans_node_requests(target_node_id, status);
    CREATE INDEX IF NOT EXISTS idx_ans_node_requests_status ON ans_node_requests(status);

    -- zx_20261017_1 批六：**团队共享库**（跨节点共享模板/记忆/成果元数据）。
    --   source_node_id 只由调用方凭据派生（routes/team.ts 复用 deriveRequesterNodeId），不信 body；
    --   body_json 原样存、读面解出。成果只共享元数据：file_path 不入库、不过网。
    --   上限（title 200 / body 64KB / 单节点 500 条）真源在 @worker-ant/shared-types 的 team.ts。
    CREATE TABLE IF NOT EXISTS ans_team_items (
      id TEXT PRIMARY KEY,
      kind TEXT NOT NULL,
      title TEXT NOT NULL DEFAULT '',
      body_json TEXT NOT NULL DEFAULT '{}',
      source_node_id TEXT NOT NULL,
      created_at TEXT DEFAULT (datetime('now')),
      updated_at TEXT DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_ans_team_items_kind ON ans_team_items(kind);
    CREATE INDEX IF NOT EXISTS idx_ans_team_items_source ON ans_team_items(source_node_id);

    -- zx_20261023_5 批五：**云端权益（骨架）**。管理员按 API Key 前缀签发一档权益；
    --   桌面启动时 5 秒有界拉取，失败 fail-open 按本地许可运行。只读不写——本表没有 HTTP 写入口，
    --   签发由运维直接落库（含 signature），免得把"谁能改权益"做成又一条可攻击的活口。
    CREATE TABLE IF NOT EXISTS ans_entitlements (
      id TEXT PRIMARY KEY,
      key_prefix TEXT NOT NULL,
      tier TEXT NOT NULL,
      limits_json TEXT NOT NULL DEFAULT '{}',
      features_json TEXT NOT NULL DEFAULT '[]',
      seats INTEGER NOT NULL DEFAULT 1,
      expires_at TEXT,
      signature TEXT NOT NULL DEFAULT '',
      note TEXT DEFAULT '',
      status TEXT DEFAULT 'active',
      issued_at TEXT DEFAULT (datetime('now')),
      updated_at TEXT DEFAULT (datetime('now'))
    );
    CREATE UNIQUE INDEX IF NOT EXISTS idx_ans_entitlements_key ON ans_entitlements(key_prefix);

    -- zx_20261218_14 S1：**自营广告源**（社区版赞助位）。写入口不做成 HTTP API——运维用本地
    --   scripts/ans-ads.mjs 增删启停；桌面经 HMAC 只读拉取 GET /api/v1/ads/feed 并回传匿名事件。
    CREATE TABLE IF NOT EXISTS ans_ad_campaigns (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      body TEXT NOT NULL DEFAULT '',
      cta_label TEXT NOT NULL DEFAULT '了解',
      target_url TEXT NOT NULL,
      weight INTEGER NOT NULL DEFAULT 1,
      surfaces TEXT NOT NULL DEFAULT '',
      starts_at TEXT,
      ends_at TEXT,
      enabled INTEGER NOT NULL DEFAULT 1,
      note TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE TABLE IF NOT EXISTS ans_ad_events (
      id TEXT PRIMARY KEY,
      event_id TEXT NOT NULL UNIQUE,
      campaign_id TEXT NOT NULL,
      key_prefix TEXT NOT NULL DEFAULT '',
      surface TEXT NOT NULL DEFAULT '',
      kind TEXT NOT NULL,
      occurred_at TEXT NOT NULL,
      received_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_ans_ad_events_campaign ON ans_ad_events(campaign_id, kind);
    CREATE INDEX IF NOT EXISTS idx_ans_ad_events_received ON ans_ad_events(received_at);
    -- 全局总开关等（ads.enabled 缺省 '1'）——只由运维脚本写。
    CREATE TABLE IF NOT EXISTS ans_ads_settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL DEFAULT '',
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
  `);

  // 迁移：已有数据库补加列（忽略已存在错误）
  for (const col of ['cached_tools', 'cached_server_info']) {
    try {
      db.exec(`ALTER TABLE ans_mcp_servers ADD COLUMN ${col} TEXT DEFAULT '${col === 'cached_tools' ? '[]' : '{}'}'`);
    } catch {
      /* column already exists */
    }
  }
  // zx_20261217_3 B3（M-23）：用户手动「禁用」与健康检查失败/自动禁用分家——
  //   禁用由用户显式执行，健康检查调度器/健康检查路由不得把用户禁用的服务重新激活。
  try {
    db.exec('ALTER TABLE ans_mcp_servers ADD COLUMN user_disabled INTEGER NOT NULL DEFAULT 0');
  } catch {
    /* column already exists */
  }
  // zx_20261217_4 S1「可达」：节点台账增列 `reach_addr`（私网可达地址快照）。
  //   旧库补列走 `try{ALTER}catch{}` 幂等范式（二次启动不报错）；旧行读出为 NULL（= 不知道，不补空串）。
  //   先 `PRAGMA table_info` 判列存在再 ALTER，免得把真实错误也吞进 catch。
  {
    const hasReachAddr = (db.prepare('PRAGMA table_info(ans_nodes)').all() as Array<{ name?: string }>).some(
      (c) => c.name === 'reach_addr',
    );
    if (!hasReachAddr) {
      db.exec('ALTER TABLE ans_nodes ADD COLUMN reach_addr TEXT DEFAULT NULL');
    }
  }
  // 8.1: 资源隔离字段
  for (const col of ['resource_group']) {
    try {
      db.exec(`ALTER TABLE ans_ai_models ADD COLUMN ${col} TEXT DEFAULT ''`);
    } catch {
      /* ok */
    }
    try {
      db.exec(`ALTER TABLE ans_skills ADD COLUMN ${col} TEXT DEFAULT ''`);
    } catch {
      /* ok */
    }
    try {
      db.exec(`ALTER TABLE ans_mcp_servers ADD COLUMN ${col} TEXT DEFAULT ''`);
    } catch {
      /* ok */
    }
    try {
      db.exec(`ALTER TABLE ans_a2a_servers ADD COLUMN ${col} TEXT DEFAULT ''`);
    } catch {
      /* ok */
    }
    try {
      db.exec(`ALTER TABLE ans_model_endpoints ADD COLUMN ${col} TEXT DEFAULT ''`);
    } catch {
      /* ok */
    }
  }
  try {
    db.exec(`ALTER TABLE ans_api_keys ADD COLUMN resource_groups TEXT DEFAULT '[]'`);
  } catch {
    /* ok */
  }
  // zx_20260930 M9：HMAC 真验签需要**明文** secret（`secret_hash` 是 sha256，不可逆 ⇒ 参与不了 HMAC）。
  //   新增一列存 AES-GCM 加密后的明文（`encryptApiKey`/`decryptApiKey`）。旧行此列为空 ⇒
  //   `hmacAuth` 如实拒绝而不是拿哈希去凑一个永不成立的比较。
  try {
    db.exec(`ALTER TABLE ans_api_keys ADD COLUMN secret_enc TEXT DEFAULT ''`);
  } catch {
    /* ok */
  }

  // v9.0: 推荐模型系统——来源标记
  try {
    db.exec(`ALTER TABLE ans_ai_providers ADD COLUMN source TEXT DEFAULT 'user'`);
  } catch {
    /* ok */
  }
  try {
    db.exec(`ALTER TABLE ans_ai_models ADD COLUMN source TEXT DEFAULT 'user'`);
  } catch {
    /* ok */
  }
  // C1 (2026-09-01): 供应商/模型「启用」开关——独立 enabled 列（区别于 status='disabled' 软删；enabled=0 仍出现在列表可重新启用）
  try {
    db.exec(`ALTER TABLE ans_ai_providers ADD COLUMN enabled INTEGER DEFAULT 1`);
  } catch {
    /* ok */
  }
  try {
    db.exec(`ALTER TABLE ans_ai_models ADD COLUMN enabled INTEGER DEFAULT 1`);
  } catch {
    /* ok */
  }
  try {
    db.exec(`ALTER TABLE ans_ai_models ADD COLUMN description TEXT DEFAULT ''`);
  } catch {
    /* ok */
  }
  // C4 (2026-09-01): 端点测试连通性——健康检查状态（GET {url}/models 探测）
  try {
    db.exec(`ALTER TABLE ans_model_endpoints ADD COLUMN health_check_at TEXT DEFAULT ''`);
  } catch {
    /* ok */
  }
  try {
    db.exec(`ALTER TABLE ans_model_endpoints ADD COLUMN health_status TEXT DEFAULT ''`);
  } catch {
    /* ok */
  }
  try {
    db.exec(`ALTER TABLE ans_model_endpoints ADD COLUMN last_latency_ms INTEGER DEFAULT 0`);
  } catch {
    /* ok */
  }
  try {
    db.exec(`ALTER TABLE ans_billing_records ADD COLUMN currency TEXT DEFAULT 'USD'`);
  } catch {
    /* ok */
  }
  try {
    db.exec(`ALTER TABLE ans_plugins ADD COLUMN user_config TEXT DEFAULT '{}'`);
  } catch {
    /* ok */
  }
  try {
    db.exec(`ALTER TABLE ans_plugins ADD COLUMN stars REAL DEFAULT 0`);
  } catch {
    /* ok */
  }
  try {
    db.exec(`ALTER TABLE ans_plugins ADD COLUMN install_count INTEGER DEFAULT 0`);
  } catch {
    /* ok */
  }
  try {
    db.exec(`ALTER TABLE ans_plugins ADD COLUMN enabled INTEGER DEFAULT 1`);
  } catch {
    /* ok */
  }

  // zx_20261129_3 A1「约」：中转队列的优先级与执行租约（旧库补列；新库由 CREATE TABLE 带出）。
  //   ⚠ 三列都有缺省 ⇒ 旧行读出为 0 / NULL / 0，不需要回填；`lease_expires_at IS NULL` 的
  //   旧 assigned 行由 A2 的惰性回收按 `claimed_at` 判定（见 routes/nodes.ts）。
  for (const [col, ddl] of [
    ['priority', 'INTEGER DEFAULT 0'],
    ['lease_expires_at', 'TEXT'],
    ['attempts', 'INTEGER DEFAULT 0'],
  ] as const) {
    try {
      db.exec(`ALTER TABLE ans_node_requests ADD COLUMN ${col} ${ddl}`);
    } catch {
      /* column already exists */
    }
  }

  // zx_20260930 M15-③：市场刷新的**失败账**。此前失败是 `catch { /* skip */ }`——静默到读不出因果。
  try {
    db.exec(`ALTER TABLE ans_plugin_marketplaces ADD COLUMN last_error TEXT DEFAULT ''`);
  } catch {
    /* ok */
  }
  try {
    db.exec(`ALTER TABLE ans_plugin_marketplaces ADD COLUMN last_error_at TEXT DEFAULT ''`);
  } catch {
    /* ok */
  }

  // zx_20261011 M1：请求方身份（`GET /requests/:id` 读回鉴权用）。可空——旧行/非节点终端为 NULL。
  try {
    db.exec(`ALTER TABLE ans_node_requests ADD COLUMN requester_node_id TEXT`);
  } catch {
    /* ok */
  }

  // zx_20261027_3 M1：择机快照列（旧库补列，`try{ALTER}catch{}` 范式）。
  try {
    db.exec(`ALTER TABLE ans_node_requests ADD COLUMN selection_json TEXT`);
  } catch {
    /* ok */
  }

  // zx_20261030_1 M2：执行方进度快照列（旧库补列，`try{ALTER}catch{}` 范式）。
  try {
    db.exec(`ALTER TABLE ans_node_requests ADD COLUMN progress_json TEXT`);
  } catch {
    /* ok */
  }

  // zx_20261030_1 M3：叫停标志列（旧库补列，`try{ALTER}catch{}` 范式）。
  try {
    db.exec(`ALTER TABLE ans_node_requests ADD COLUMN cancel_requested INTEGER DEFAULT 0`);
  } catch {
    /* ok */
  }

  // zx_20261011_1 M4（双向澄清）：一问一答两列 + 问题状态。旧库补列（`try{ALTER}catch{}` 范式）。
  for (const col of ['question_json', 'answer_json', 'question_status']) {
    try {
      db.exec(`ALTER TABLE ans_node_requests ADD COLUMN ${col} TEXT`);
    } catch {
      /* ok */
    }
  }

  // zx_20261112_2 B4「数」：历史用量账的**一次性回填**——把按**模型名**写的 `model_id`，
  //   在「名字唯一命中一个模型」时改写成该模型的 id。幂等（第二次跑命中 0 行）；孤儿行（无同名模型）
  //   原样保留——它们是真实历史，不硬塞给谁。读端仍只按 id 聚合（单一真源）。
  backfillModelRefs(db);

  return db;
}
