# 工蚁系统部署指南

> **现行形态**：Electron 桌面端（整个引擎运行在 main 进程内）+ ANS（AI 资源中心，默认 `:27183`）。
> 桌面包由 `electron-builder` 产出 dmg（配置见 `apps/worker-ant-desktop/electron-builder.yml`，启动脚本 `run.sh`）。
> 旧的「三服务 / Docker 三容器（:9410 Web / :9411 Server / :3001 ANS）」形态已于 **2026-08-08 归档**到 `apps/_archive/`，
> 不再维护；对应的 `Dockerfile` / `docker-compose.yml` 已删除。本文只描述现行形态。

## 环境要求

| 依赖               | 版本                                                         |
| ------------------ | ------------------------------------------------------------ |
| Node.js            | v22.21.1+                                                    |
| pnpm               | 9.x+                                                         |
| macOS（打包）      | 13+，Apple Silicon（arm64）                                  |
| Xcode CLT          | 提供 `codesign` / `xcrun notarytool`                         |
| Windows/Linux 打包 | 在 macOS 上交叉构建（`dist:win` / `dist:linux`），产物未签名 |

## 从源码运行

```bash
pnpm install

# 终端 1 —— 启动 ANS（:27183）。必须先起：它把 better-sqlite3 重建为 Node ABI
pnpm dev:ans

# 终端 2 —— 启动桌面端（请在 macOS Terminal.app 中运行，勿用 IDE 终端）
cd apps/worker-ant-desktop && bash run.sh
```

> 两条 ABI 互斥：`run.sh` / `desktop:dev` 会把共享的 `better-sqlite3` 重编为 Electron ABI，
> 而 ANS 需要 Node ABI。故源码态下必须先跑 `pnpm dev:ans`；桌面端的「按需代起」在 dev 下会如实失败。
> 打包版不受影响：ANS 运行时随包在 `Resources/ans-server/`，以 `ELECTRON_RUN_AS_NODE=1` 代起。

## 数据目录

- **dev**：仓库根 `data/`；**生产**：`app.getPath('userData')`（以 `main/index.ts` 顶部注释为准）。
- `data/ans-server.db` —— ANS 库；`data/worker-ant-server.db` —— 桌面工蚁主库（WAL）。
- 另有 `projects/ task_outputs/ notification_payloads/ attachments/ logs/ plugins/` 等子目录。

```bash
# 备份
cp data/ans-server.db data/backups/ans-$(date +%Y%m%d-%H%M).db
cp data/worker-ant-server.db data/backups/wa-$(date +%Y%m%d-%H%M).db

# 恢复
cp data/backups/ans-20260624-1200.db data/ans-server.db
cp data/backups/wa-20260624-1200.db data/worker-ant-server.db
```

> 目录约定：`NOTIFICATION_PAYLOAD_DIR=data/notification_payloads`（推送 `.txt` 落盘）；
> `data/cron_heartbeat.json`（cron 存活心跳，30 分钟阈值）。

## 桌面端打包

```bash
# 1. 构建桌面端 TypeScript（renderer 另行构建）
pnpm --filter @worker-ant/desktop build

# 2. 本地测试产物（未压缩目录，跳过公证）
pnpm --filter @worker-ant/desktop pack
# 输出: apps/worker-ant-desktop/release/mac-arm64/

# 3. 生成 macOS 安装包（走签名 + 公证）
cd apps/worker-ant-desktop && APPLE_KEYCHAIN_PROFILE=worker-ant pnpm dist:mac
# 输出: release/worker-ant-<version>-mac-arm64.dmg / .zip / .zip.blockmap / latest-mac.yml

# 4. 生成 Windows 安装包（x64 NSIS，未签名）
pnpm dist:win
# 输出: release/worker-ant-<version>-win-x64.exe / .exe.blockmap / latest.yml

# 5. 生成 Linux 安装包（x64 AppImage + deb，未签名）
pnpm dist:linux
# 输出: release/worker-ant-<version>-linux-x86_64.AppImage / .blockmap / latest-linux.yml
#       release/worker-ant-<version>-linux-amd64.deb

# 另生成 SHA256SUMS.txt（发布说明用）
```

> 产物名自 zx_20261126_1 起统一为 ASCII `worker-ant-<version>-<os>-<arch>`：electron-updater 的
> GitHubProvider 按 `latest*.yml` 里的 `files[].url` **逐字**找同名 release 资产，中文名会错位。
> 不再需要“复制成 ASCII 再上传”的手工步骤。

> 跨平台构建需要下载目标平台的 Electron 与 electron-builder 工具件；国内网络下若超时，可加
> `ELECTRON_MIRROR=https://npmmirror.com/mirrors/electron/ ELECTRON_BUILDER_BINARIES_MIRROR=https://npmmirror.com/mirrors/electron-builder-binaries/`。
> Windows NSIS 在 macOS 上构建依赖 electron-builder 自带的 wine（首次运行需初始化 wine prefix，可能需要重试一次）。

打包后**必须还原 Node ABI**（否则 `pnpm dev:ans` 无法加载原生模块）：

```bash
bash scripts/rebuild-ans-native.sh
```

### 代码签名与公证（macOS 发布必做）

- `electron-builder.yml` 已写死 Developer ID 证书与 `mac.notarize: true`。
  **发布件一律走** `pnpm dist:mac`——它先跑 `scripts/require-notarize-env.mjs`，缺公证凭据直接停，
  不会产出"已签名但未公证"的包（那种包首次打开仍会被 Gatekeeper 拦，且从产物上看不出来）。
  凭据三选一（终端 export 或写进不提交的本地 `.env` 后 source）：
  ① `APPLE_API_KEY` + `APPLE_API_KEY_ID` + `APPLE_API_ISSUER`（推荐）；
  ② `APPLE_ID` + `APPLE_APP_SPECIFIC_PASSWORD` + `APPLE_TEAM_ID=XRZNWLDU86`；
  ③ `xcrun notarytool store-credentials <profile> …` 后 `APPLE_KEYCHAIN_PROFILE=<profile>`。
  实测（2026-10-24，`APPLE_KEYCHAIN_PROFILE=worker-ant`）：公证提交 `023dc2ae-9428-43f1-b980-ddb37bede4ca`
  状态 `Accepted`，票据已装订；DMG/ZIP 内的应用 `spctl --assess` 均为 `accepted / Notarized Developer ID`。
  **注意：DMG 容器本身不经签名/装订**（electron-builder 默认行为），`spctl` 对 `.dmg` 文件会报
  `rejected / no usable signature`；Gatekeeper 判的是挂载后的应用，故不影响首次启动。若要连容器一并签名，
  须另行开启 `dmg.sign` 并对 DMG 单独公证。
- **Windows / Linux**：暂未配置代码签名证书，因此两个平台的安装包均为**未签名**发布。发布说明与下载页必须如实标注
  「Windows SmartScreen 可能提示未知发布者、Linux 包未签名」，不假装签名已完成。

### 发布到 GitHub Releases

```bash
# 自动更新清单（latest*.yml）与 *.blockmap 必须与安装包放进**同一个** release；
# release 不能是草稿/预发布，否则 electron-updater 只看得到上一版。
# 注意：macOS 的 dmg/zip 与 Windows 的 exe 各有独立 *.blockmap；
# Linux AppImage 的块映射内嵌在文件里（latest-linux.yml 记 blockMapSize），**不单独产出**
# AppImage.blockmap——不要往 gh release create 里写一个不存在的文件。
gh release create v0.15.0 \
  release/worker-ant-0.15.0-mac-arm64.dmg \
  release/worker-ant-0.15.0-mac-arm64.dmg.blockmap \
  release/worker-ant-0.15.0-mac-arm64.zip \
  release/worker-ant-0.15.0-mac-arm64.zip.blockmap \
  release/latest-mac.yml \
  release/worker-ant-0.15.0-win-x64.exe \
  release/worker-ant-0.15.0-win-x64.exe.blockmap \
  release/latest.yml \
  release/worker-ant-0.15.0-linux-x86_64.AppImage \
  release/latest-linux.yml \
  release/worker-ant-0.15.0-linux-amd64.deb \
  release/SHA256SUMS.txt \
  --repo Reamy/worker-ant \
  --title "工蚁 v0.15.0 — <一句话主题>" \
  --notes-file <发布说明.md>

# 发布后核对：清单资产确实在最新 release 里
gh release view v0.15.0 --repo Reamy/worker-ant --json assets \
  --jq '.assets[].name' | grep -E '^latest(-mac|-linux)?\.yml$'
```

> ⚠ **发布件一律取本机构建**。`.github/workflows/build.yml` 只上传 Actions artifacts，
> 且公开仓 `actions/secrets` 为空 ⇒ 其 macOS job 恒走 `Package (macOS, unsigned — no signing secrets)`。
> 拿 CI 的 dmg 当发布件，就等于把「已签名 + 公证」这句话变成假的（v0.5.0 的 5 个资产字节数与本地文件逐一相同，即本机构建）。

- 发布说明须列出 **SHA-256 校验值**与系统要求（macOS 13+ / arm64、Windows 10/11 x64、Linux x86_64），并如实写明
  Windows / Linux 安装包**未做代码签名**。
- 公开仓源码由 `scripts/publish-oss.ts` 从 `git archive HEAD` 导出后生成**快照提交**，与本地提交历史不一一对应。
  日常发版用 `--append`（把本次导出树叠在远端 `main` 之上，提交正文自动列出自上一枚公开提交 `Local-Head`
  以来的变更），tag 须打在**这一枚公开提交**上；`--push --force` 只在需要整体替换时用（会孤儿化历史）。

### 自动更新（GitHub Releases 更新源，zx_20261126_1 起）

**分工**：官网（Cloudflare Pages，`workerant.cn`）只做落地页与下载入口；自动更新的 feed
（`latest*.yml`）、安装包与 `*.blockmap` 都放在同一个 GitHub Release 里。
（2026-11-26 决策：Cloudflare 账号尚未启用 R2 且开通需现场绑卡，先用零成本的 GitHub 打通；
R2 作为后续备选保留，见本节末尾。）

配置真源是 `apps/worker-ant-desktop/electron-builder.yml` 的：

```yaml
publish:
  provider: github
  owner: Reamy
  repo: worker-ant
```

electron-builder 把它写进包内 `Contents/Resources/app-update.yml`；客户端门禁
（`src/main/core/update-feed.ts`）只在**包内存在该清单**时才发起检查。运行期
electron-updater 的 GitHubProvider 走 `releases.atom` 与 `releases/latest` 取最新**正式**
release（不消耗 GitHub API 配额），再按 `latest*.yml` 里的文件名下载资产。由此有三条硬约束：

1. **资产名必须与 yml 里的 `files[].url` 逐字一致**（故产物名统一 ASCII `worker-ant-<version>-…`，见打包一节）。
2. 清单与安装包必须在**同一个 release**，且 release **不能是草稿/预发布**（`/releases/latest` 会跳过它们）。
3. tag 用默认的 `v<version>`（`v0.15.0`），与 yml 的 `version` 对应。

**每次发版**：按上一节命令把 `latest*.yml` 与 `*.blockmap` 一并交给 `gh release create`
（示例已包含），发布后核对：

```bash
gh release view v0.15.0 --repo Reamy/worker-ant --json assets \
  --jq '.assets[].name' | grep -E '^latest(-mac|-linux)?\.yml$'
```

**断点续传（zx_20261205_1 起）**：下载走 `autoUpdater.httpExecutor.download` 的自定义实现：

- 残件 `.part` + `.meta.json` 落 `<userData>/update-cache/`，键为包 `sha512`；
- 断流 / 5xx / 429 / 空闲超时自动指数退避重试；杀进程或重启应用后，再点「检查更新 → 立即下载」
  也从断点继续；
- 下完**先本地校 sha512** 才交给更新器安装；失败时残件保留（启动清理 14 天以上的旧件）；
- GitHub 资产 302 到约 1 小时过期的签名地址，故**每次重试都从原始资产 URL 重新起跳**
  （签名地址不落盘）；
- 差分下载已关闭（不可续的多段 Range 小请求在弱网下会先失败再回退）；全量续传优先。

**如实边界**：

- macOS 更新用 **zip**（不是 dmg），并依赖已有的 Developer ID 签名 + 公证；zip 未签名/未公证时
  Squirrel 会拒绝安装。
- Windows 安装包未签名：自动更新仍可执行，但 SmartScreen 可能提示未知发布者。
- Linux 仅 **AppImage** 可自动更新；`deb` 装的用户只能手动下载新版。
- 中国大陆访问 `github.com` / release 资产可能慢或不可达，只能实测，不能承诺；自动更新已内置
  断点续传与自动重试（可跨应用重启），但**源本身不可达时仍无法完成下载**；这也是后续迁移 R2
  的主要动机。
- **存量 0.9.0 收不到更新**：它的包内没有 `app-update.yml`（配置在其后启用）。自动更新从下一个
  用本配置构建的版本（0.10.0 起）才生效。对外不得说“老用户已可自动升级”。
- 只有**真正发布过含清单的 release** 后才可对外称“自动更新已启用”；release 缺 `latest*.yml`
  时客户端只会报“找不到更新信息”（门禁只保证“不刷假故障”，不保证“源可用”）。

#### 备选：Cloudflare R2（脚本已备，未启用）

`scripts/publish-updates-r2.mjs`（根脚本 `pnpm release:updates`）可把 generic feed 发到
R2 自定义域，默认桶 `worker-ant-releases`、前缀 `desktop/stable/`、`dl.workerant.cn`；
默认 dry-run，`--upload` 才外发，`--verify` 回读。启用前提：

1. Cloudflare 控制台开通 R2（需添加付款方式）；
2. 改 `electron-builder.yml` 的 `publish` 为 `{ provider: generic, url: https://dl.workerant.cn/desktop/stable/ }`；
3. 新版本发布后才会切换到 R2——**旧版本永远只认 GitHub 的 latest release**，若还要服务旧版本，
   必须继续在 GitHub 双发，或明确放弃旧版本的自动更新。

> 官网 Pages 单文件上限 25 MiB（0.9.0 安装件 110–145 MB，见 `data/baseline_zx_20261126_1.json`），
> 所以无论用 GitHub 还是 R2，安装包都不放 Pages。

## 官网静态文件与广告源（v0.15.0）

- 官网（Cloudflare Pages 项目 `worker-ant`，`workerant.cn`）除落地页外还承载 `site/ads.json`（社区版赞助位静态源）与
  `site/_worker.js`（`POST /api/ads/events` 匿名事件收数，D1 绑定变量 `ADS_DB`；仓库根 `wrangler.toml` 已声明）。
- 部署命令：`node scripts/ads-publish.mjs deploy`（等价 `npx wrangler pages deploy site --project-name worker-ant --branch main`）。
- 建表 / 冒烟 / 看数 / 停投步骤见 `docs/ads-monetization.md` §8；改广告用 `node scripts/ads-publish.mjs add|pause|resume|validate`，不要把任何密钥写进 `site/ads.json`（公网可读）。
- 发版顺序：**先 `gh release create` 让 v0.15.0 资产就位，再部署官网**——避免站点先指向尚不存在的下载链接。
- v0.15.0 起同一 Worker 还承载 `/api/license/claim` 与 `/api/admin/*`、`/api/desktop/usage`；部署前确认 `LICENSE_ADMIN_TOKEN` secret 已配置（`set-token` 后须一次新部署才绑定）。详见 `docs/license-cloud.md` 与 `docs/desktop-usage-reporting.md`。

## 默认账户

首次启动自动以本机所有者身份登录（无需输入密码），账本如下（亦可用作兜底登录）：

- 邮箱: `admin@worker-ant.local`
- 密码: `admin123`

设置自己的密码或新增第二位用户后，自动登录永久失效，改用邮箱+密码登录。

> ⚠️ 生产环境请立即修改默认密码。

## 策略配置

策略引擎的内置默认规则是唯一真源（见 `apps/worker-ant-desktop/src/main/core/policy-engine.ts`）。
根目录的 `policies.example.yml` 是归档前旧形态的示例，运行时**不再读取**。

## 活库访问铁律（本地开发 / 测试，zx_20261219_2 S6）

桌面主进程的 `data/worker-ant-server.db` 与 ANS 的 `data/ans-server.db` 是 WAL 库；桌面运行时由其它进程打开活库（尤其并行 rr 套件）曾在 macOS 触发 WAL `-shm` 映射页 SIGBUS 闪退。约定：

- **默认不打开活库**：`pnpm rr:all` 给所有子进程设 `RR_ALLOW_LIVE_DB=0`，rr 脚本中的真库旁证段会打印「跳过（活库未授权）」并如实跳过（内存库断言照跑，不把跳过写成通过）。
- 需要真库旁证时：**先退出桌面**，再显式 `node scripts/run-rr-all.mjs --allow-live-db`（或对单个脚本设 `RR_ALLOW_LIVE_DB=1`）。
- 手动运维脚本（`scripts/measure-*.ts` / `repair_*.ts` / `backfill-*.ts` / `cleanup-*.ts` 等）同样会打开活库：请在桌面退出后运行；守卫 helper 在 `scripts/lib/live-db-guard.ts`。

## 云许可取件柜（zx_20261220_1）

官网 Cloudflare Worker（`site/_worker.js`，D1 绑定 `ADS_DB`）除广告与桌面匿名上报外，另承载 `POST /api/license/claim` 与 `/api/admin/*`（管理端 Bearer 保护）。建表 `scripts/license-d1.sql`；部署/设 token/只读冒烟用 `node scripts/license-cloud.mjs db-init|deploy|set-token|smoke`；桌面端购买与自助取件、独立 Electron 管理端（`pnpm admin`，不进公开仓）及 K-2 离线验签边界详见 `docs/license-cloud.md`。
