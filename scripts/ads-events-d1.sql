-- zx_20261218_15：工蚁统一广告事件端点（Cloudflare Pages Functions + D1）建表脚本。
-- 用法（在仓库根执行）：
--   npx wrangler d1 execute worker-ant-ads --remote --file scripts/ads-events-d1.sql
-- 或：node scripts/ads-publish.mjs db-init
-- 只存匿名事件五字段（无用户标识/IP/UA 落库）；event_id 主键幂等。
CREATE TABLE IF NOT EXISTS ad_events (
  event_id TEXT PRIMARY KEY,
  campaign_id TEXT NOT NULL,
  surface TEXT NOT NULL DEFAULT '',
  kind TEXT NOT NULL CHECK (kind IN ('impression', 'click', 'dismiss')),
  occurred_at TEXT NOT NULL,
  received_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_ad_events_campaign ON ad_events(campaign_id, kind);
CREATE INDEX IF NOT EXISTS idx_ad_events_received ON ad_events(received_at);
