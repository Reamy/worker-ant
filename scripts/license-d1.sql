-- zx_20261220_1 S1：云许可取件柜 D1 建表脚本（与 ad_events / desktop_installs 同库 worker-ant-ads，绑定 ADS_DB）。
-- 用法（仓库根）：
--   npx wrangler d1 execute worker-ant-ads --remote --file scripts/license-d1.sql
-- 只存订单号 / SKU / 金额 / 机器指纹 / 已签名许可文本与取件状态；不存 IP/UA/邮箱/姓名/私钥。
-- 许可验签仍在桌面本地离线完成（Cloudflare 只做取件柜）。
CREATE TABLE IF NOT EXISTS license_orders (
  order_no TEXT PRIMARY KEY,
  sku TEXT NOT NULL DEFAULT '',
  amount_fen INTEGER NOT NULL DEFAULT 0,
  state TEXT NOT NULL DEFAULT 'paid',
  source TEXT NOT NULL DEFAULT 'manual',
  note TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS license_claims (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  order_no TEXT NOT NULL,
  fingerprint TEXT NOT NULL,
  sku TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'issued', 'rejected', 'revoked')),
  license_text TEXT NOT NULL DEFAULT '',
  tier TEXT NOT NULL DEFAULT '',
  expires_at TEXT,
  note TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (order_no, fingerprint)
);

CREATE INDEX IF NOT EXISTS idx_license_claims_status ON license_claims(status, created_at);
CREATE INDEX IF NOT EXISTS idx_license_claims_order ON license_claims(order_no);
