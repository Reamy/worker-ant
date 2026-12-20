# 桌面端基本信息匿名上报（zx_20261219_1 S2）

> 目的：所有者可在 Cloudflare D1 查看工蚁桌面端**真实启动使用的匿名安装实例**数量、许可档位分布、版本/平台分布、最近一次使用时间与按日活跃。
> 真源：`site/_worker.js`（`POST /api/desktop/usage` 校验 + D1 写入）、`scripts/desktop-usage-d1.sql`（建表）、
> `apps/worker-ant-desktop/src/main/core/desktop-usage-report.ts`（桌面采集/调度）、
> `apps/worker-ant-desktop/src/main/ipc/usage-report.ipc.ts` + `renderer/src/components/settings/LicenseSection.tsx`（状态/开关）、
> `scripts/desktop-stats.mjs`（看数）。

## 1. 上报什么（仅 5 个白名单字段，请求体 ≤4KB）

| 字段           | 说明                                                                                | 校验                                               |
| -------------- | ----------------------------------------------------------------------------------- | -------------------------------------------------- |
| `install_id`   | 本机首次上报时生成的随机 UUID v4，存 `wa_settings['usage_report.install_id']`       | UUID v4 形状；**不是**主机名/MAC/设备指纹/许可主体 |
| `app_version`  | 桌面端版本（`app.getVersion()`，如 `0.13.0`）                                       | semver-ish，≤32 字符                               |
| `platform`     | 系统（`darwin` / `win32` / `linux`）                                                | 枚举                                               |
| `arch`         | 架构（`x64` / `arm64` / `ia32` / `arm`）                                            | 枚举                                               |
| `license_tier` | 当前生效许可档位（`community` / `pro` / `team`，由 main `resolveLicenseTier` 归一） | 枚举                                               |

**不采集/不落库**：IP、User-Agent、Cookie、主机名、许可文本/被许可人、账号、项目/任务/文件内容、设备信息。多余字段被忽略。
（Cloudflare 边缘按其自身常规日志策略可能看到连接元数据；本端点代码不读取也不落库。）

## 2. 何时上报 / 如何关闭

- **仅安装版（`app.isPackaged === true`）**：启动后约 8 秒首次上报，此后每 6 小时一次；timer `unref`，不阻断启动/退出。
- 开发环境（`pnpm desktop:dev` / `run.sh`）**不上报**；也可设环境变量 `WA_USAGE_REPORT=0` 临时禁用。
- **设置页可关**：设置 → 许可与系统 → 「匿名使用统计」开关（`wa_settings['usage_report.enabled']`，缺省开，写 `'true'`/`'false'`）。
  关闭后立即停止后续上报；D1 中已有历史行不会自动删除（见 §6 删除 SQL）。
- 失败处理：5s 超时、不重试排队；失败安静返回原因，下次启动/周期再报；不弹窗、不影响任务与界面。

## 3. 部署（所有者执行；首次/更新 worker 时）

```bash
# 1) 建表（复用 Cloudflare D1 库 worker-ant-ads，绑定变量名 ADS_DB）
node scripts/desktop-stats.mjs init
# 等价：npx wrangler d1 execute worker-ant-ads --remote --file scripts/desktop-usage-d1.sql

# 2) 部署官网/Worker（_routes.json 已 include /api/ads/* 与 /api/desktop/*）
node scripts/ads-publish.mjs deploy
# 等价：npx wrangler pages deploy site --project-name worker-ant

# 3) 冒烟（用一次性 UUID；响应期望 {"data":{"accepted":true}}）
curl -sS -X POST https://workerant.cn/api/desktop/usage \
  -H 'content-type: application/json' \
  --data '{"install_id":"00000000-0000-4000-8000-000000000000","app_version":"0.14.0","platform":"darwin","arch":"arm64","license_tier":"community"}'
```

- 未绑定 D1 ⇒ `503 {"error":{"code":"DESKTOP_DB_UNBOUND",...}}`；写失败 ⇒ `500 {"error":{"code":"DESKTOP_STORE_FAILED",...}}`；非法字段 ⇒ `400`；体过大 ⇒ `413`；`GET` ⇒ `405`；`OPTIONS` ⇒ `204`。
- 冒烟后可删测试行：`DELETE FROM desktop_installs WHERE install_id='00000000-0000-4000-8000-000000000000';` 与 `DELETE FROM desktop_usage_days WHERE install_id='00000000-0000-4000-8000-000000000000';`（Cloudflare 控制台或 `wrangler d1 execute ... --remote --command`）。

## 4. 看数

```bash
node scripts/desktop-stats.mjs stats            # 默认近 30 天
node scripts/desktop-stats.mjs stats --days 7
```

输出：总实例数、近 24h / 7d / N 天活跃实例、最近使用时间、按许可档位分布（含各档最近使用）、按版本、按平台/架构、按日活跃（`desktop_usage_days`）、最近使用 Top 10（`install_id` 前 8 位脱敏）。
不提供公网读 API；数据仅所有者本机经 `wrangler` 查询（需 `npx wrangler login`）。

等价 D1 SQL（Cloudflare 控制台）：

```sql
SELECT license_tier, COUNT(*) AS installs, MAX(last_seen) AS last_used
FROM desktop_installs GROUP BY license_tier ORDER BY installs DESC;
SELECT COUNT(*) AS total,
  SUM(CASE WHEN last_seen >= datetime('now','-1 day') THEN 1 ELSE 0 END) AS active_24h
FROM desktop_installs;
SELECT day, COUNT(*) AS dau FROM desktop_usage_days ORDER BY day DESC LIMIT 30;
```

## 5. 表结构（`scripts/desktop-usage-d1.sql`）

- `desktop_installs`：`install_id` 主键；`first_seen` / `last_seen`（UTC `datetime('now')`）；`first_version` / `app_version` / `platform` / `arch` / `license_tier`（最近一次）；`report_count`（累计上报次数，每次 upsert +1）。
- `desktop_usage_days`：`(install_id, day)` 主键（UTC `date('now')`）；重复同日上报 `INSERT OR IGNORE` 不重复计数；用于按日活跃。

## 6. 隐私与口径边界

- **实例数 ≠ 下载数**：本统计是「安装并启动过、上报成功的匿名实例数」；GitHub Release 资产下载量请看 Release 页 `download_count`。重装/清数据/多副本会产生新实例；同一机器多设备各自独立。
- 卸载后行仍保留（`last_seen` 不再更新，可按 `last_seen` 判断流失）；不自动删除。
- 如需清空某实例或全部历史：Cloudflare 控制台执行
  `DELETE FROM desktop_installs WHERE install_id='<id>'; DELETE FROM desktop_usage_days WHERE install_id='<id>';`；全量清空用 `DELETE FROM desktop_installs; DELETE FROM desktop_usage_days;`。
- 不上报任务/项目/用户/文件任何内容；不用于广告追踪或跨站画像；无用户标识可反查个人。
- v0.14.0 打包版起生效（v0.13.0 构建不含本功能）；真机验证以该打包版启动后由 `desktop-stats.mjs stats` 回读——开发环境不写入，rr 以注入 fetch/DB 覆盖。
