-- zx_20261219_1：桌面端匿名使用统计 D1 建表脚本（与 ad_events 同库 worker-ant-ads，绑定 ADS_DB）。
-- 用法（仓库根）：
--   npx wrangler d1 execute worker-ant-ads --remote --file scripts/desktop-usage-d1.sql
-- 或：node scripts/desktop-stats.mjs init
-- 只存匿名安装 ID + 版本/平台/架构/许可档位 + 首见/最近使用时间；不存 IP/UA/Cookie/主机名/许可主体/任务或用户数据。
CREATE TABLE IF NOT EXISTS desktop_installs (
  install_id TEXT PRIMARY KEY,
  first_seen TEXT NOT NULL DEFAULT (datetime('now')),
  last_seen TEXT NOT NULL DEFAULT (datetime('now')),
  first_version TEXT NOT NULL DEFAULT '',
  app_version TEXT NOT NULL DEFAULT '',
  platform TEXT NOT NULL DEFAULT '',
  arch TEXT NOT NULL DEFAULT '',
  license_tier TEXT NOT NULL DEFAULT '',
  report_count INTEGER NOT NULL DEFAULT 1
);
CREATE INDEX IF NOT EXISTS idx_desktop_installs_last_seen ON desktop_installs(last_seen);
CREATE INDEX IF NOT EXISTS idx_desktop_installs_tier ON desktop_installs(license_tier, last_seen);
CREATE TABLE IF NOT EXISTS desktop_usage_days (
  install_id TEXT NOT NULL,
  day TEXT NOT NULL,
  app_version TEXT NOT NULL DEFAULT '',
  license_tier TEXT NOT NULL DEFAULT '',
  PRIMARY KEY (install_id, day)
);
CREATE INDEX IF NOT EXISTS idx_desktop_usage_days_day ON desktop_usage_days(day);
