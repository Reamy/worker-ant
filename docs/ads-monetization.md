# 工蚁社区版广告/赞助位：平台调研、选型与运营说明

> 对应方案：`plans/improve/zx_20261218_14.md` §2（S1 落地）。
> 检索日期：**2026-12-18**（各平台资质与政策以官网/联盟协议最新版为准；本文与代码不一致时以代码为准并回填本文）。
> 真源：`apps/ans-server/src/routes/ads.ts`（feed/事件契约与清洗）、`scripts/ans-ads.mjs`（投放/停投/看数）、`apps/worker-ant-desktop/src/main/core/ads/*`（桌面侧策略与账本）、`renderer/src/components/AdCard.tsx`（非侵入卡位）。

## 0. 一句话结论

对 Electron 桌面，**「自营赞助位（ANS 下发）+ CPS 返佣卡片 + 付费去广告（house）」是当前唯一能合法落地且零平台门槛的路径**；第三方程序化广告联盟要么明文禁止桌面、要么只支持移动原生、要么需备案域名/企业主体与商务洽谈。v1 只建自营轨道与可插拔 `AdSource` 适配口，**不加载任何第三方脚本/图片/iframe**。

## 1. 平台对比（检索日期 2026-12-18）

| 平台 / 渠道                                                    | 收益方式                                                                                        | 注册与准入要求                                                                                                                                                                      | Electron 桌面可行性                                                                                                                          | 结论                                 |
| -------------------------------------------------------------- | ----------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------ |
| Google AdSense / AdMob                                         | 按展示/点击（CPC/CPM）                                                                          | AdSense 个人/企业可申请但仅限网站；AdMob 仅 iOS/Android；大陆不投放                                                                                                                 | **不可行**：AdSense 政策明文「不得通过软件应用（含桌面应用）分发 Google 广告」，仅允许网页与经批准的移动 WebView；AdMob 无桌面 SDK           | 排除                                 |
| 穿山甲（Pangle，字节）                                         | 竞价 CPM / CPI                                                                                  | 仅**企业**：营业执照 + 对公账户 + 应用上架商店 + 软著/ICP + 电子签章；个人/个体仅可 CPS                                                                                             | **不可行**：官方 FAQ（2026-11 更新）仅支持移动原生 App（iOS/Android/鸿蒙/Unity），无 PC/H5/Flutter 接入文档                                  | 排除                                 |
| 腾讯优量汇（广点通）                                           | 竞价 CPM                                                                                        | 企业营业执照 + 对公账户 + 开户许可证 + 实名；约 1 工作日审核                                                                                                                        | **不可行**：移动 App 联盟（Android/iOS），无桌面 SDK                                                                                         | 排除                                 |
| 百度联盟（百青藤）                                             | 展示/信息流分成约 60%–85%，月结满 100 元                                                        | 个人可注册「个人网站/个人软件」（个人不能接 APP 业务；2024-06 起不支持个体工商户）；网站需 ICP 备案、域名满 1 月、有收录/流量；**代码必须原样粘贴不可改、不在非配置域名投放属违规** | **谨慎备选**：PC 软件/网页代码位存在，但 Electron 用 `file://` 或未备案域名承载会被判违规；需以已备案 https 域名页面承载并与联盟 AM 书面确认 | 备选（后续轮次，先不提审）           |
| 360 智慧商业                                                   | PC 客户端变现（内容 feed、订阅、分发等分成）                                                    | 以商务对接/企业资质为主                                                                                                                                                             | **备选**：2026 年公开资料明确面向 PC 客户端，但需商务洽谈、无公开自助 SDK                                                                    | 备选（后续轮次）                     |
| Carbon Ads / EthicalAds                                        | 开发者垂类 CPM/赞助（Carbon 约 60% 分成、EthicalAds 70% 分成、$50 起提；Carbon 有终端/TUI SDK） | 邀请制或月 PV 门槛（EthicalAds 约 5 万 PV）                                                                                                                                         | 面向开发者网站/文档/CLI 状态行；桌面应用早期流量不达门槛                                                                                     | 建议用于官网/文档页（非应用内）      |
| ADtention                                                      | 等待态纯文本赞助行；70% 分成；$10 起提                                                          | 开发者自助注册                                                                                                                                                                      | 形态与「长耗时后台/等待态」匹配（纯文本、无脚本侵入）                                                                                        | 适配候选（需尽调条款后接入）         |
| Boost Boss Lumi                                                | Electron SDK，10 类位（加载/空态/横幅等），70% 分成                                             | 自助接入                                                                                                                                                                            | 明确支持 Electron，但为 2025–2026 新入场网络，收益与合规需实测                                                                               | 适配候选（需尽调，不作 v1 唯一来源） |
| GHAN                                                           | 桌面应用交叉推广按有效安装 CPI（约 €12–50/次，70% 分成）                                        | 需有可推广的桌面 App 网络                                                                                                                                                           | 适合多桌面产品互导；当前产品线单一                                                                                                           | 观察                                 |
| **自营赞助 / 直客广告**                                        | 100% 广告费（直签；按周/按曝光/按点击）                                                         | 无平台门槛（自行合同/开票）                                                                                                                                                         | 文字卡片由 ANS 下发，零 SDK、零第三方脚本                                                                                                    | **v1 主渠道**                        |
| **CPS / 推广返佣联盟**（阿里云/腾讯云推广、京东联盟/淘宝客等） | 按成交返佣（CPS）                                                                               | 多数支持个人实名注册（以各平台当期规则为准）                                                                                                                                        | 同为自营卡片 + 外链带追踪参数，无需 SDK；与开发者工具受众匹配                                                                                | **v1 早期主收入**                    |
| **付费去广告（升 Pro / Team）**                                | 订阅/买断（既有价目：Pro ¥99/月、Team ¥599/月）                                                 | 已有离线许可体系（`core/license.ts` + `tier-catalog.ts`）                                                                                                                           | 作为「house 广告」放进同一个位                                                                                                               | **v1 内置 house 位**                 |

来源：

- Google AdSense 广告展示位置政策（禁止软件应用）：https://support.google.com/adsense/answer/1346295
- 穿山甲常见问题（仅移动原生 App）：https://www.csjdeveloper.com/supportcenter/28652
- 穿山甲资质提交及签约流程：https://www.csjdeveloper.com/supportcenter/5325
- 百度联盟会员注册协议：https://wenku.baidu.com/view/3c8114513369a45177232f60ddccda38366be109.html
- 360 智慧商业联盟合作伙伴大会（PC 客户端变现）：https://ex.chinadaily.com.cn/exchange/partners/82/rss/channel/cn/columns/sz8srm/stories//WS6affac8ae4b0e14252fcc4e6.html
- Carbon Ads SDK：https://github.com/buysellads/carbon-sdk#readme
- EthicalAds：https://www.ethicalads.io/alternative-to-carbon-ads/#opensource
- Best Ad Networks for Software, SaaS and Browser Extensions (2026)：https://extads.dev/best-ad-networks-for-software/
- GHAN 桌面应用交叉推广网络：https://www.ghan.io/index.md

> 说明：穿山甲/优量汇的移动原生限制与 AdSense 的软件应用禁令来自官方页面/政策条文；其余第三方对比（如分成比例、PV 门槛）来自第三方整理文章，**仅作初筛**，接入前须以官方最新文档/书面回复为准。

## 2. 推荐三轨（v1 落地范围）

1. **轨一 · 自营赞助位（v1 唯一实际展示源）**：ANS `ans_ad_campaigns` 为广告源；桌面经 HMAC 拉 `GET /api/v1/ads/feed`，纯文本卡片（「赞助」标签 + 标题 + ≤120 字正文 + 一个 CTA）；曝光/点击/关闭匿名事件回 `POST /api/v1/ads/events` 入账 `ans_ad_events`。运营用本地脚本 `scripts/ans-ads.mjs`（**不做公开写 API**）。
2. **轨二 · CPS / affiliate 卡片**：本质仍是轨一 campaign（`target_url` 带追踪参数）；个人多可注册、无需 SDK。
3. **轨三 · 第三方 SDK 预留适配口（不默认启用）**：接入 ADtention / Boost Boss / 百度联盟等之前，必须先有平台对 Electron 的书面政策确认、实现 `AdSource` 适配并保留用户关闭权；**默认不加载任何第三方脚本/图片/iframe**。

### 2.1 现实预期

早期社区用户量与活跃时长很小，联盟与程序化广告收益**近似为 0**。本轮先把「位、账、口径、开关」建好且不伤害体验；等量起来再切轨三才有意义。收益数字以 `ans_ad_events` 可核对为准，不夸大。

## 3. 广告位清单

### 3.1 本轮实现

- **空闲态卡片**（`surface='idle_card'`）：应用可见且无用户操作 ≥5 分钟。
- **长后台任务卡片**（`surface='long_task_card'`）：`wa_jobs`（`ai-task`/`resume-ai-task`）或 `wa_background_jobs` 有运行中任务 ≥3 分钟。

### 3.2 后续可选（仅登记，不在本轮实现）

③ 侧栏底一行赞助条（仅展开态、仅社区档）；④ 任务完成回执摘要页脚一行；⑤ 空状态（无项目/无任务）卡片内一句赞助；⑥ 设置页「支持工蚁」区（同时说明如何关闭与如何升级）；⑦ 官网/文档页 EthicalAds / Carbon；⑧ 安装向导末页「支持工蚁」。

### 3.3 明确禁用位

登录/首启引导；「待你管」审批流进行中；弹窗/模态遮罩之上；主操作按钮旁；任何会抢焦点或阻断操作的位置；过场动画插播。

## 4. 频控、档位与开关（桌面侧，真源 `core/ads/ad-policy.ts`）

- **档位**：仅 `community`（免费档）展示；`pro` / `team` / 试用（视同 team）**永不展示**（`resolveLicenseTier(db) === 'community'` 是唯一判据）。
- **总开关**：`ads.enabled`（缺省开）——社区档在设置页「许可与系统」可一键关闭；ANS 另有全局 kill switch（`ans_ads_settings['ads.enabled']='0'` ⇒ feed 返回 `enabled=false, campaigns=[]`）。
- **频控**：最小间隔 10 分钟；每会话 ≤8；每日 ≤20；应用启动 60 秒内不出；不连续同一条；同一 campaign 关闭后 24 小时抑制；卡面 30 秒自动收起（空闲触发态用户有操作则 3 秒后收起）。
- **触发优先级**：先判否决（档位 / 开关 / kill switch / 无 campaign / 启动预热 / 不可见 / 间隔 / 上限），再判触发（空闲 ≥5 分钟 → `idle_card`；否则长任务 ≥3 分钟 → `long_task_card`）。

## 5. 合规与隐私红线

1. **明确标注**：卡面固定带「赞助」标签（`aria-label="赞助内容"`），不伪装系统通知/任务消息；单条广告只有一个 CTA。
2. **不收集用户数据**：上报只有 `{ event_id, campaign_id, surface, kind, occurred_at }` + 服务端从 HMAC 头取的 `key_prefix`；**不传**任务标题/内容/记忆/设备名/路径/主机名/邮箱等任何业务数据。
3. **零第三方执行面**：v1 不加载远程脚本/图片/iframe；内容由 ANS 下发并在本地按长度/字段/URL 协议校验，React 文本渲染（无 `dangerouslySetInnerHTML`）；外链只在 main 校验后 `shell.openExternal`，仅 `https:`、拒 `javascript:/file:/data:`、拒带凭据 URL。
4. **可关与不及扰**：社区档可一键关闭；`×` 立即关闭；「不再显示」对该条 24h 抑制；付费档永不展示；ANS 总开关一键停投。
5. **不做诱导**：关闭按钮与 CTA 同等可点尺寸、不隐藏关闭、不自动跳转、不用假「系统提示」样式。
6. **对外投放前**：与广告主签合同/发票、核实落地页合规（广告法：不得虚假宣传）；第三方联盟接入前取得平台对 Electron 的书面确认。

## 6. 运维：`scripts/ans-ads.mjs`

```bash
# 新增一条 house 广告（升级 Pro 去广告）
node scripts/ans-ads.mjs add \
  --title "升级专业版 · 不展示赞助内容" \
  --body "专业版解锁 8 并发、不限项目与全部 Pro 能力" \
  --cta "查看定价" --url "https://workerant.cn/#pricing" \
  --surfaces idle_card,long_task_card --note "house"

node scripts/ans-ads.mjs list
node scripts/ans-ads.mjs pause <id>          # 暂停某条
node scripts/ans-ads.mjs resume <id>
node scripts/ans-ads.mjs kill off            # 全局停投（feed 返回空）
node scripts/ans-ads.mjs kill on
node scripts/ans-ads.mjs stats --since 2026-12-18
# 通用：--db <path>（缺省 data/ans-server.db）
```

字段上限与 `routes/ads.ts` 的清洗同口径：`title ≤60`、`body ≤120`、`cta ≤10`、`url` 必须 `https://` 且无凭据段/≤500；`starts_at`/`ends_at` 为 ISO 时间（可空=不限）；`surfaces` 空=全位，否则逗号列表。

## 7. 接口契约（HMAC 保护，挂 ANS `hmacApi` 组）

### 7.1 `GET /api/v1/ads/feed?surface=<id>`

- `surface`：空或 1–32 位 `a-z0-9_,-`；非法 ⇒ `400`。
- 200：`{ data: { enabled: boolean, campaigns: AdCampaignPublic[], invalid: number } }`
- `campaigns` 只含 `enabled=1`、时间窗内、`surfaces` 匹配的 top 20（`weight DESC, id ASC`）；每条 `{ id, title, body, cta_label, target_url, weight }`；不合规行被跳过并计 `invalid`。

### 7.2 `POST /api/v1/ads/events`

- 体：`{ events: Array<{ event_id, campaign_id, surface, kind: 'impression'|'click'|'dismiss', occurred_at }> }`；单批最多 50 条（超限 `400`）。
- 200：`{ data: { accepted, ignored, invalid } }`；`event_id` 幂等（重复计 `ignored`）、未知 `campaign_id` 计 `ignored`；非法字段/枚举/`occurred_at` 晚于 now+5 分钟计 `invalid`。
- `key_prefix` 由服务端取 `x-api-key` 前 8 位，不接受请求体提供。

## 8. 静态下发与统一统计（zx_20261218_15）：官网为主 + GitHub 备用 + Cloudflare Worker 收数

> 面向**自行下载工蚁桌面**的用户（未配置 ANS 凭据）：桌面端不再依赖 ANS 拉广告，而是从公开静态 JSON 拉取；所有者只需在自己的电脑上改 `site/ads.json` 并部署/推送，用户端自动更新。

### 8.1 桌面端取源与上报（已实现）

- **广告源顺序**：`wa_settings['ads.feed_url']`（可选覆盖，须 https）→ **官网** `https://workerant.cn/ads.json` → **GitHub 备用** `https://raw.githubusercontent.com/Reamy/worker-ant/main/site/ads.json` → 本机已配置 ANS 凭据时回退 ANS feed → 上次持久化缓存（离线/stale 可用）。
- 每个请求附带 `?t=<分钟>` 破 CDN 缓存；5 秒超时、不重试、响应体 ≤256KB；**失败安静**（不弹窗，缓存视图继续可用）。
- 缓存 TTL 30 分钟（内存 + `wa_settings['ads.feed_cache']` 持久化）。**新增/修改广告后**：用户重启桌面立即生效；不重启则最迟约 30 分钟内下次刷新生效。
- 静态 `site/ads.json` 字段（与 ANS feed 共用同一清洗器 `sanitizeFeedCampaigns`）：
  ```json
  {
    "version": 1,
    "enabled": true,
    "updated_at": "2026-12-18T00:00:00.000Z",
    "campaigns": [
      {
        "id": "aliyun-cps-001",
        "title": "标题（≤60 字）",
        "body": "正文（≤120 字，可空）",
        "cta_label": "了解（≤10 字）",
        "target_url": "https://…（必须 https、无凭据、≤500 字符）",
        "weight": 1,
        "surfaces": "idle_card,long_task_card",
        "starts_at": "2026-12-18T00:00:00.000Z",
        "ends_at": "2027-01-01T00:00:00.000Z",
        "enabled": true,
        "note": "仅本地备注，桌面忽略"
      }
    ]
  }
  ```
  - 顶层 `enabled:false` = 全局停投（所有客户端不出广告）；单条 `enabled:false` = 暂停该条；`surfaces` 空/缺省 = 全部位；`starts_at/ends_at` 可空（桌面端按当前时间过滤）。
- **统一匿名事件上报**：桌面端把曝光/点击/关闭（白名单五字段 `event_id/campaign_id/surface/kind/occurred_at`，**不含用户/任务/IP/UA 等任何标识**）POST 到 `https://workerant.cn/api/ads/events`（可用 `ads.events_url` 覆盖）；静态端点失败且本机配置了 ANS 凭据时回退 ANS `/api/v1/ads/events`；都失败则保留本地待报（最多 1000 行，下次刷新重试）。
  - **点击即时上报（zx_20261219_1 S1 修复）**：`ads:open` 记录 click 后立即触发 flush，不再等下一次曝光/30 分钟 feed 刷新才顺带上报（此前点完即关应用会丢 click）。`ads:tick` 在档位/开关早退**之前**若发现本地待报事件也会补报，断网/503 遗留事件在应用可见时每 30s 有一次重试机会；停用广告或换档不吞已发生事件。
  - 核对：部署并绑定 D1 后，`node scripts/ads-publish.mjs stats` 看按 campaign 的曝光/点击/关闭/CTR；或 Cloudflare 控制台 → D1 `worker-ant-ads` → `SELECT kind, COUNT(*) FROM ad_events GROUP BY kind`。若只有 impression 无 click：确认桌面端为含本修复的构建，并检查 D1 绑定与 `ad_events` 表已建。

### 8.2 如何更新广告（所有者操作）

```bash
# 1) 编辑 site/ads.json（脚本与校验同源）
node scripts/ads-publish.mjs add \
  --title "阿里云 · 云服务器活动" \
  --body "新用户轻量应用服务器与对象存储优惠，点击查看官方活动页" \
  --cta "查看活动" \
  --url "https://你的联盟推广链接" \
  --surfaces idle_card,long_task_card --weight 3 --note "cps-aliyun"
node scripts/ads-publish.mjs validate
node scripts/ads-publish.mjs list
node scripts/ads-publish.mjs pause <id>     # 暂停某条（enabled:false）
node scripts/ads-publish.mjs resume <id>    # 恢复

# 2) 发布官网主源（Cloudflare Pages 直传；需先能 wrangler 登录）
node scripts/ads-publish.mjs deploy
#   等价于：npx wrangler pages deploy site --project-name worker-ant

# 3) GitHub 备用源：把 site/ads.json 提交并推送到公开仓 main（遵循仓库推送纪律：合并批次、避开工作时间）
```

- `site/_headers` 已给 `/ads.json` 配 `Cache-Control: no-cache`；桌面端另带分钟级 `?t=` 参数，两者叠加让更新尽快见效。
- 校验失败时脚本会逐条列出原因并退出非 0；**不要绕过校验**手改坏文件（桌面端会丢弃坏条目，但该条不会展示）。
- 部署后用 `curl -fsS https://workerant.cn/ads.json | head -c 300` 与 `curl -fsS https://raw.githubusercontent.com/Reamy/worker-ant/main/site/ads.json | head -c 300` 确认两源都已更新；GitHub raw 有短时缓存（通常数分钟），官网 `no-cache` 即时。

### 8.3 如何开启统一统计（一次性配置：Cloudflare D1）

端点文件：`site/_worker.js`（Cloudflare Pages Advanced Mode，自动识别）+ `site/_routes.json`（只对 `/api/ads/*` 生效，其余静态资源仍走 CDN）+ 建表 SQL `scripts/ads-events-d1.sql`。

1. 本机登录 Wrangler（一次性）：
   ```bash
   npx wrangler login
   ```
2. 创建 D1 数据库（免费额度足够小流量）：
   ```bash
   npx wrangler d1 create worker-ant-ads
   ```
3. **绑定 `ADS_DB`（仓库已内置，无需手工点控制台）**：仓库根 `wrangler.toml` 已声明

   ```toml
   name = "worker-ant"
   compatibility_date = "2026-10-16"
   pages_build_output_dir = "site"

   [[d1_databases]]
   binding = "ADS_DB"
   database_name = "worker-ant-ads"
   database_id = "68cbe029-330b-4d03-bdb5-f067ada9d85a"
   ```

   `wrangler pages deploy site --project-name worker-ant` 会读取仓库根 `wrangler.toml` 并把它作为 Pages 项目配置源，部署时自动绑定 `ADS_DB`。
   - 若你重建了 D1 数据库（新的 `npx wrangler d1 create worker-ant-ads`），把上面的 `database_id` 换成 `npx wrangler d1 list` 显示的新 id，再 `deploy`。
   - 也可以改用/核对 Cloudflare 控制台 → **Workers & Pages → worker-ant → Settings → Bindings**（D1 database bindings；变量名 `ADS_DB` → 库 `worker-ant-ads`，Production + Preview）。

4. 初始化远端表结构：
   ```bash
   node scripts/ads-publish.mjs db-init
   # 等价：npx wrangler d1 execute worker-ant-ads --remote --file scripts/ads-events-d1.sql
   ```
5. 重新部署站点（让新 `_worker.js` 生效）：
   ```bash
   node scripts/ads-publish.mjs deploy
   ```
6. 冒烟验证端点：
   ```bash
   curl -sS -X POST https://workerant.cn/api/ads/events \
     -H 'content-type: application/json' \
     --data '{"events":[{"event_id":"smoke-1","campaign_id":"demo","surface":"idle_card","kind":"impression","occurred_at":"2026-12-18T09:00:00.000Z"}]}'
   # 期望：{"data":{"accepted":1,"ignored":0,"invalid":0}}
   ```
   响应 `503 {"error":{"code":"ADS_DB_UNBOUND",...}}` ⇒ 第 3 步绑定未生效，检查变量名是否为 `ADS_DB` 并重新部署。
7. 查数：
   ```bash
   node scripts/ads-publish.mjs stats
   node scripts/ads-publish.mjs stats --since 2026-12-18
   # 等价 SQL（Cloudflare D1 控制台或 wrangler d1 execute）：
   # SELECT campaign_id,
   #   SUM(CASE WHEN kind='impression' THEN 1 ELSE 0 END) AS impressions,
   #   SUM(CASE WHEN kind='click' THEN 1 ELSE 0 END) AS clicks,
   #   SUM(CASE WHEN kind='dismiss' THEN 1 ELSE 0 END) AS dismisses
   # FROM ad_events GROUP BY campaign_id;
   ```

- 端点约束：仅 `POST /api/ads/events`（`OPTIONS` 204；其它方法 405）；单批 ≤50 条；请求体 ≤64KB；字段与 ANS 端点同白名单；`event_id` 主键 `INSERT OR IGNORE` 幂等；`occurred_at` 晚于当前 5 分钟以上计 invalid；**不存 IP/UA/用户标识**。
- 未绑定 D1 时端点返回 503 ⇒ 桌面端把事件留在本地待报（不丢），绑定好后自动重试上报。
- 兼容性：ANS 自建端点（`/api/v1/ads/events`）仍保留；`scripts/ans-ads.mjs` 继续用于本地 ANS DB 的投放与统计。

> **2026-12-18 已由维护者完成一次真部署核验（本机 wrangler 登录态）**：
> `node scripts/ads-publish.mjs db-init`（D1 `worker-ant-ads` 建表成功）→ `node scripts/ads-publish.mjs deploy`（Worker bundle + `_routes.json` + `_headers` + `ads.json` 上传成功，`wrangler.toml` 中 `ADS_DB` 生效）→
> `GET https://workerant.cn/ads.json` 返回 200 且 `cache-control: no-cache`；`POST https://workerant.cn/api/ads/events` 返回 `{"data":{"accepted":1,…}}`；同 `event_id` 重放返回 `ignored:1`；`GET` 返回 405；`node scripts/ads-publish.mjs stats` 正常列出 D1 聚合；冒烟行已删除（`ad_events` 记 0 行）。
> **2026-12-18 晚 v0.13.0 发版时复核**：`site/ads.json` 已由所有者配置 5 条 CPS campaign（`ads-publish.mjs validate` 通过）；`node scripts/ads-publish.mjs deploy` 重新部署官网（含 v0.13.0 落地页与 Worker），`GET https://workerant.cn/ads.json` 返回 5 条且 `cache-control: no-cache`；`GET/POST` 非法样本与 `OPTIONS` 复核（405 / invalid=1 / 204）；GitHub 备用源 `site/ads.json` 已随公开提交 `41ad7913` 同步（`contents` API sha = `be8e23f9…` 与本地一致）。

> **zx_20261219_1 S2 补充**：同一 `site/_worker.js` 另提供桌面端基本信息匿名上报 `POST /api/desktop/usage`（`_routes.json` 已 include `/api/desktop/*`），D1 新表 `desktop_installs` / `desktop_usage_days` 见 `scripts/desktop-usage-d1.sql`；部署、隐私边界与看数（`node scripts/desktop-stats.mjs init/stats`）见 `docs/desktop-usage-reporting.md`。

### 8.4 回退/关闭

- 全局停投：`site/ads.json` 顶层 `"enabled": false`（改后 deploy + 推送；用户端最迟 30 分钟/重启生效）；或单条 `pause <id>`。
- 桌面端用户侧：设置 → 许可与系统 →「显示赞助内容（社区版）」关闭（`ads.enabled=false`）。
- 临时切源：在客户端 DB `wa_settings` 设 `ads.feed_url`（如 `https://worker-ant.pages.dev/ads.json`）或 `ads.events_url`；清空即回内置默认。
- 端点故障：桌面端无弹窗；事件留在本地待报队列（最多 1000 条），恢复后自动补报。

> **zx_20261220_1 补充**：同一 Worker/D1 新增云许可取件柜与 `/api/admin/overview` 统计端点；工蚁管理端（`pnpm admin`）的总览/广告与运营页数据与 `scripts/ads-publish.mjs stats`、`scripts/desktop-stats.mjs stats` 同表同口径（详见 `docs/license-cloud.md`）。

## 9. v0.14.0 补充

- 广告点击现在**即时触发**待报事件 flush，并保留周期补报；仍是匿名五字段（`event_id / campaign_id / surface / kind / occurred_at`），不读 IP / UA / Cookie。
- 管理端（所有者本机独立 Electron 应用，`apps/_local-admin/`，不进公开仓）新增「广告管理」页签可读写 `site/ads.json` 并触发部署；公开仓只包含本目录的静态 `ads.json` 与 `_worker.js`。

## 10. v0.15.0 补充（2026-12-24）

- 官网随 v0.15.0 同步部署（`site/index.html` 下载入口指向 v0.15.0 Release，`styles.css?v=0.15.0`）；`ads.json` 5 条 campaign 与 `no-cache` 口径不变；广告统计不读取 IP/UA/Cookie。
