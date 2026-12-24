# API 文档

> **现行形态（2026-12-24，v0.15.0）**：**Electron 桌面端（引擎在 main 进程内）+ ANS（`:27183`）**。
> 桌面端**不暴露 HTTP API**；桌面与 ANS 之间是进程内的 `ans-client` 调用。
> 本文只描述 ANS 的 HTTP 接口。旧的 `worker-ant-server`（`:9411`）已于 2026-08-08 归档到
> `apps/_archive/`，其接口不再提供，本文不再列出。

## 认证

ANS 使用 **HMAC-SHA256** 签名认证（不是 JWT）。`packages/ans-client` 每次请求自动带上：

```
X-Api-Key:   <api key>
X-Timestamp: <毫秒时间戳>
X-Signature: HMAC-SHA256(secret, timestamp + body)
```

时间戳超出窗口的请求会被拒。除健康检查与 Swagger 外，下文的资源管理与网关接口都需要签名。

Swagger: `http://localhost:27183/docs`

### 健康检查

```
GET /api/v1/health
→ { status: "ok", timestamp: "..." }
```

## AI 模型管理

```
GET    /api/v1/models/providers          # 供应商列表
POST   /api/v1/models/providers          # 创建 { name, base_url? }
GET    /api/v1/models/providers/:id      # 供应商详情
PUT    /api/v1/models/providers/:id      # 更新 { name, base_url? }
DELETE /api/v1/models/providers/:id      # 禁用

GET    /api/v1/models                    # 模型列表（含 catalog 元数据 / providers 范围 / released_at / highlight）
POST   /api/v1/models                    # 创建 { provider_id, name, capabilities, ... }
PUT    /api/v1/models/:id                # 更新
DELETE /api/v1/models/:id                # 禁用

GET    /api/v1/models/endpoints          # 全部活跃端点的只读快照（桌面模型配置顾问一次取全；不回传 api_key）
GET    /api/v1/models/:modelId/endpoints # 端点列表
POST   /api/v1/models/:modelId/endpoints # 创建 { url, api_key, priority?, weight? }
PUT    /api/v1/models/endpoints/:id      # 更新
DELETE /api/v1/models/endpoints/:id      # 禁用
POST   /api/v1/models/endpoints/:id/test # 真实调用路径探测（v0.12.0：按产品 chat 路径兜底，不再固定探针误报 401）

POST   /api/v1/models/optimal            # 最优匹配；响应含 provider_name（人话名）
       { strategy?, capabilities?, maxCostPer1k?, preferredProvider?, minContextWindow?,
         excludeUrls?, allowExcludeFallback?, taskCategory?, preferredModels? }
       # v0.14.0：taskCategory ∈ planning|code|ui|design 时按任务类别强度取器，回包追加
       #   categoryFit?: { category, strength, preferred }；preferredModels 用于任务级/全局指定必达
       #   目录缓存单价回包字段 cache_read_price_per_1k（缺省 null，不补 0）
```

> v0.12.0 起 `/models/optimal` 接受 `excludeUrls`（端点避让；全部避让时回落并标 `urlFallback`），
> 响应主/降级链均带 `provider_name`。`allowExcludeFallback:false` 时保持硬排除。

## 技能 / MCP / A2A

```
GET/POST/PUT/DELETE /api/v1/skills/...
POST                /api/v1/skills/optimal

GET/POST/PUT/DELETE /api/v1/mcp/...
POST                /api/v1/mcp/optimal
POST                /api/v1/mcp/:id/health-check

GET/POST/PUT/DELETE /api/v1/a2a/...
POST                /api/v1/a2a/optimal
POST                /api/v1/a2a/:id/health-check
```

## AI Gateway

```
GET  /api/v1/gateway/providers
POST /api/v1/gateway/chat
     { messages, strategy?, capabilities?, maxCostPer1k?, preferredProvider?, project_id? }
```

Gateway 与 `/models/optimal` 使用**同一把上下文尺**：`minContextWindow` 在两处都生效，不会因走网关而绕过。

## 计费

```
GET  /api/v1/billing/records             # ?project_id= &days=30
POST /api/v1/billing/records             # 写入记录
GET  /api/v1/billing/usage               # 按模型统计 ?days=30
GET  /api/v1/billing/usage/by-project    # 按项目统计
```

## API Key 管理

```
GET    /api/v1/auth/api-keys             # 列表
POST   /api/v1/auth/api-keys             # 创建 { name?, resource_groups? } → { api_key, secret }
PUT    /api/v1/auth/api-keys/:prefix     # 更新资源组 { resource_groups }
DELETE /api/v1/auth/api-keys/:prefix     # 吊销
```

## 节点 / 权益 / 团队

```
# 节点注册/心跳/列表/改档/请求分派/令牌台 —— HMAC
POST   /api/v1/nodes/register
POST   /api/v1/nodes/heartbeat
GET    /api/v1/nodes
DELETE /api/v1/nodes/:nodeId
GET    /api/v1/nodes/requests
POST   /api/v1/nodes/requests
GET    /api/v1/nodes/requests/:id
POST   /api/v1/nodes/requests/:id/result     # 执行方回传终态 done|error|cancelled（首写即定，重复不翻案）
POST   /api/v1/nodes/requests/:id/progress   # 执行方跑一步报一步 { node_id, step, total?, note? }；终态后迟到上报原样回既有
POST   /api/v1/nodes/requests/:id/cancel     # 派活方叫停；pending 直置 cancelled，运行中只置 cancel_requested 等对端真停后回传
POST   /api/v1/nodes/requests/:id/question   # 执行方提问（仅 assigned 态）
POST   /api/v1/nodes/requests/:id/answer     # 派活方作答（幂等，回到 assigned）
GET    /api/v1/nodes/enrollment-tokens
POST   /api/v1/nodes/enrollment-tokens
DELETE /api/v1/nodes/enrollment-tokens/:token

# 云端权益（只读，桌面启动时有界拉取，失败 fail-open）
GET    /api/v1/entitlements

# 团队共享库：读任何调用方；写/删只认节点凭据
GET    /api/v1/team/items
POST   /api/v1/team/items
DELETE /api/v1/team/items/:id

# 广告源（HMAC；v0.13.0）——写入口不做成 HTTP API，投放用本地 scripts/ans-ads.mjs
GET    /api/v1/ads/feed?surface=<id>   # → { data: { enabled, campaigns[], invalid } }（仅启用、窗口内、位匹配）
POST   /api/v1/ads/events              # { events: [{ event_id, campaign_id, surface, kind, occurred_at }] } ≤50/批
                                       # kind ∈ impression|click|dismiss；幂等；→ { data: { accepted, ignored, invalid } }
```

> v0.13.0 起 `GET /api/v1/nodes` 的节点行可含 `reach_addr`（`node.reachability_share` 开启时上送的私网 host:port；缺省
> `null`）。普通下载用户（未配置 ANS 凭据）默认改为拉官网静态源 `https://workerant.cn/ads.json`（GitHub raw 备）并
> `POST https://workerant.cn/api/ads/events`（Cloudflare Pages `_worker.js` + D1 `ADS_DB`，五字段同名白名单，
> 不读 IP/UA/Cookie）；ANS 以上两条路由保留兼容。

## 官网 Worker（Cloudflare Pages，`workerant.cn`，v0.13.0 / v0.14.0 / v0.15.0）

官网 `site/_worker.js` + D1 `worker-ant-ads` 提供匿名统计与许可取件；除以下端点外，`/api/admin/*` 均要求
`Authorization: Bearer <LICENSE_ADMIN_TOKEN>`：

```
POST /api/ads/events                    # 匿名广告事件（五字段；D1 ad_events 幂等）
POST /api/desktop/usage                 # 匿名使用统计（v0.14.0 打包版缺省开、可关）：
                                        #   { install_id(UUIDv4), app_version, platform, arch, license_tier } ≤4KB
POST /api/license/claim                 # 许可取件（无鉴权、限流）：{ order_no, fingerprint, sku? }
                                        #   同 (order_no, fingerprint) 幂等建 pending；仅 issued 返回 license_text
POST /api/license/webhook/mbd           # 预留，只入账订单，不自动签发
GET/POST /api/admin/orders              # 手录/更新订单与列订单
GET  /api/admin/claims?status=          # 列出取件（绝不返回 license_text 全文）
POST /api/admin/claims/:id/issue|reject|revoke  # 签发/拒绝/吊销取件
GET  /api/admin/overview?days=30        # claims 四态计数、订单、广告、桌面使用、收入聚合
```

错误码：`INVALID_REQUEST` 400、`TOO_MANY_CLAIMS` 429、`LICENSE_DB_UNBOUND` 503、`ADMIN_DISABLED` 503、
`UNAUTHORIZED` 401、`CLAIM_NOT_FOUND` 404、`INVALID_STATE` 409、`LICENSE_STORE_FAILED` / `ADMIN_STORE_FAILED` 500。
不落库 IP / UA / Cookie / 邮箱 / 姓名；指纹为桌面既有机器哈希；详见 `docs/license-cloud.md` 与
`docs/desktop-usage-reporting.md`。

具体字段以 `http://localhost:27183/docs` 的 Swagger 为准，或以源码
`apps/ans-server/src/routes/` 为准。

## v0.15.0 变更（2026-12-24）

- 桌面端内部 IPC / 工具面新增推广运营能力（`promotion_ledger` 增 `update` 指标回写、`promotion_metrics` 模板、`promotion_check` 预检）；ANS HTTP API 契约不变。
- 任务详情 / 总览性能优化不影响既有 IPC 返回形状（`admin:health` 报告 DB 面交互档依据写 `quick_check=ok`）。
- 浏览器代发工具 `browser_read selector` 追加 `found/tag/matches/text_length`；`browser_act click` 遮挡时返回 `covered_by` 且不点击；`upload` 支持 `files:[…]`；`fill` 支持 `format:"markdown"`；`browser_open` 支持多标签安全导航。
