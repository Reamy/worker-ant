/**
 * zx_20261124_1「准·常」：模型配置建议台账的 DDL **唯一真源**。
 *
 * 单独成文件（不塞进 `model-advisor.ts`）的原因：
 *   · `database.ts` 启动建表只需这一段 SQL，不该为此把建议引擎的整条依赖（模型实绩/项目经验）拖进启动路径；
 *   · rr 夹具与生产同引这一份——夹具比生产宽松或乱序，断言就只是自我印证。
 */
export const MODEL_ADVISORIES_DDL = `
CREATE TABLE IF NOT EXISTS wa_model_advisories (
  id TEXT PRIMARY KEY,
  scan_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  provider_id TEXT DEFAULT '',
  model_id TEXT DEFAULT '',
  endpoint_id TEXT DEFAULT '',
  current_json TEXT DEFAULT '{}',
  proposed_json TEXT DEFAULT '{}',
  reason TEXT DEFAULT '',
  apply_mode TEXT DEFAULT 'auto',
  status TEXT DEFAULT 'pending',
  created_at TEXT DEFAULT (datetime('now')),
  decided_at TEXT,
  apply_result TEXT DEFAULT ''
);
CREATE INDEX IF NOT EXISTS idx_wa_model_advisories_status ON wa_model_advisories(status, created_at DESC);
`;
