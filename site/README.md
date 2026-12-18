# 工蚁 · 官网落地页（`site/`）

静态单页，**零构建步骤、零外部依赖**（字体走系统栈，离线可用）。文案真源是
`business-plan/materials/landing-page.md`；本目录是它的**可部署形态**。

## 结构

```
site/
├── index.html      # 单页全部内容（九节：Hero / 痛点 / 四根矛 / 原理 / 用例 / 快速开始 / 竞品 / 定价 / FAQ）
├── ads.json        # zx_20261218_15：静态广告下发（桌面端主源 https://workerant.cn/ads.json；GitHub raw 备用）
├── _worker.js      # zx_20261218_15：Pages Advanced Mode 收数端点 POST /api/ads/events（D1 绑定 ADS_DB）
├── _routes.json    # 仅 /api/ads/* 走 _worker.js，其余静态资源仍走 CDN
├── styles.css      # 全部样式（含 prefers-color-scheme 深色模式与响应式）
├── 404.html        # Cloudflare Pages 的兜底页
├── images/demo-wechat-task.gif  # 首屏演示 GIF（38 秒实录，取自 business-plan/materials/images/demo/gif1-wechat-task.gif）
├── brand-icon.png  # 品牌标 128px（取自 apps/worker-ant-desktop/assets/icon.png）
├── favicon-32.png / favicon-16.png / apple-touch-icon.png  # 同源派生
├── robots.txt / sitemap.xml
└── _headers        # Cloudflare Pages 安全响应头
```

## 本地预览

```bash
cd site && python3 -m http.server 8080
# 打开 http://127.0.0.1:8080
```

## 部署（Cloudflare Pages 直传）

```bash
npx wrangler pages deploy site --project-name worker-ant
```

→ 产出 `https://worker-ant.pages.dev`。随后在 Cloudflare 控制台把 `workerant.cn`
绑为该项目的自定义域；`worker-ant.cn` 配 301 永久重定向到 `workerant.cn`。

> 改了 `styles.css` 就同步改 `index.html` 里 `styles.css?v=` 的版本号（当前 `0.13.0`）。
> 原因：自定义域上 Cloudflare 的区域级 Browser Cache TTL 会把 CSS 的浏览器缓存抬到 4 小时，
> `_headers` 里的 1 小时会被覆盖——不换 URL，老访客最长 4 小时仍用旧样式配新 HTML。

## 自动更新源**不在**这里

Cloudflare Pages 单文件上限 **25 MiB**，装不下 110–145 MB 的桌面安装包。当前自动更新的 feed
（`latest-mac.yml` / `latest.yml` / `latest-linux.yml`）与安装包都随 GitHub Release 发布；
本目录只负责落地页与下载入口。后续若迁移 Cloudflare R2（`scripts/publish-updates-r2.mjs`
已备），安装包同样不会放进本目录。配置与发版步骤见 `docs/DEPLOY.md` 的「自动更新」一节。

## ⚠ 诚实纪律（改文案前必读）

落地页**不许承诺产品还没做到的事**（承 `landing-page.md` 首条纪律）：

- 「下载 macOS 版」按钮指向 **GitHub Releases v0.13.0 的真实 dmg**（Apple Silicon，macOS 13+），Release 页附 SHA-256 校验值；zip 作为备用入口。快速开始区同时列出 **Windows x64 安装包**与 **Linux x86_64 AppImage / deb**；Windows / Linux 未做代码签名，页面如实标注。**不放假的下载链接**——页面上的每个下载入口都必须真能下载到已发布的安装包。
- 付费档位：**Pro 与早鸟终身标「已开售」**，链接指向面包多店铺（与桌面端 `core/pricing.ts` 的 `PURCHASE_URL` 同一落点）；**Team 授权包标「已开售」**（¥599/月 · ¥5990/年，每包 ≤20 节点，人工开通）；**企业私有化标「路线图」**。
- **两件事分开说**：授权已开售，安装包**已发布**（macOS 已完成 Developer ID 签名与 Apple 公证；Windows 10/11 与 Linux x86_64 已发布但未签名；Intel Mac 暂未提供）。桌面端自带 14 天团队版试用。
- 主 CTA 是下载安装包；次 CTA 指向 GitHub 源码仓库，「方式二：从源码运行」仍然保留，两条路都可以走。
- **浏览器代发必须写清边界**：已登录会话、三闸默认关、每次发布单独确认、白名单、验证码 / 实名停手；
  不得写成「无人值守全自动发帖」。**自动更新必须写清**：v0.10.0 起生效，v0.9.0 及更早需手动覆盖一次。
- **v0.13.0 新增必须写清边界**：定时任务**错过不补跑**、连续失败 3 次自动停用、IM 侧须确认后启用、高危内容只建草稿待授权；评价标准卡开关 `engine.quality_rubric` **缺省关**（影子先落账，缺必需维度不编分）；模型推荐按规则排序、不宣称「最优」、缺价如实 `null`；记忆回执须人点（`helped` / `misled`）；岗位技能只生成草案、须人批，团队包导入技能落待审批草案；社区版赞助位仅社区档展示、可一键关闭、默认空位、匿名事件五字段（不读 IP / UA / Cookie）、不加载第三方脚本；跨机管理员确认 `node.relay_confirm_mode` 缺省 off；设备控制失败只重试 1 次（仅 transient）；压缩仍只报字符口径、不报 token / 百分比。
- **v0.12.0 起已有必须写清边界**：续传只解决「可续」，源不可达时仍失败，不承诺弱网必成；真实硬闸 `engine.token_gate_on_real_usage` 缺省关；`run_compact` 缺省 off，压缩不报 token / 百分比；端点避让是 10 分钟冷却 + 成功即清，不宣称「不再失败」；看门狗放大有界 3×；IM 双端同源为机检，实机联调未做。
- **v0.11.0 起已有必须写清边界**：语音派活不宣称「全自动」（复杂长语音 / 方言未验证，转写失败回退文本）；
  团队包「导入 ≠ 启用」，角色缺失如实回落；跨机成果物是回传落地、缺件说清，不是「远端说完成就算完成」；
  工具折叠与上下文压缩缺省 shadow，**不写「省 X%」**；美的 / 小米标 `[需真账号验证]`，不宣称已支持。

改动前先读 `business-plan/materials/landing-page.md` 的 `[待落地]` 标注。

## 静态广告下发与统一统计（zx_20261218_15）

- `site/ads.json` 是所有者为社区版用户下发的静态广告内容（桌面端默认拉 `https://workerant.cn/ads.json`，GitHub raw 备用；当前 5 条 CPS campaign 已上线）。改它用 `node scripts/ads-publish.mjs ...`（add/list/pause/resume/validate），再 `node scripts/ads-publish.mjs deploy` 部署官网；GitHub 备用需按仓库纪律提交推送公开仓。**不要把任何密钥写进 `ads.json`**（该文件公网可读）。
- `site/_worker.js` + `_routes.json` 提供统一匿名事件上报 `POST /api/ads/events`（Cloudflare D1 绑定变量名 `ADS_DB`，表 `ad_events` 已建并冒烟通过）；建表 SQL 在 `scripts/ads-events-d1.sql`，创建/绑定/核验/看数步骤见 `docs/ads-monetization.md` §8。
- `site/_headers` 给 `/ads.json` 配了 `Cache-Control: no-cache`；部署命令仍为 `npx wrangler pages deploy site --project-name worker-ant`。
- 仓库根 `wrangler.toml` 为 Pages 项目配置源（`pages_build_output_dir = "site"` + D1 绑定 `ADS_DB` → `worker-ant-ads`）；`wrangler pages deploy` 读取它，无需手工在控制台重复绑定。
