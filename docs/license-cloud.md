# 云许可取件柜与工蚁管理端（zx_20261220_1）

> 目的：让购买用户在工蚁桌面端完成「选 SKU → 面包多支付 → 填订单号 → 自动取件 → 本地验签激活」，并给所有者一个本地工蚁管理端查看订单、签发/吊销许可、查看广告点击与桌面运行情况。
> 真源：`site/_worker.js`、`scripts/license-d1.sql`、`scripts/license-cloud.mjs`、`apps/worker-ant-desktop/src/main/core/{purchase-skus,license-claim}.ts`、`apps/worker-ant-desktop/src/main/ipc/license.ipc.ts`、`apps/_local-admin/`。

## 1. 边界（K-2：离线签名许可不变）

- **Cloudflare 只做已签好文本的取件柜**：不保存私钥、不验签、不做联网许可校验；无许可仍 fail-open 到 `community` 档，产品照常可用。
- 许可文本由管理端或 `scripts/issue-license.ts` 在本机用私钥签名并**签前自证**；桌面取到文本后仍走本地 `verifyLicense`（内嵌公钥验签 + 到期 + 设备绑定）才激活。
- **吊销只停云端取件**：已激活的离线许可无法远程失效；管理端「吊销取件」只把取件状态置为 `revoked` 并清空云端文本，不收回已激活许可。

## 2. 端点契约（`site/_worker.js`，D1 绑定 `ADS_DB`）

| 方法/路径                           | 鉴权                                          | 说明                                                                                                                                                                                                                                                             |
| ----------------------------------- | --------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------- | -------- | ------- | --------------------------------------------------------------------------------------- |
| `POST /api/license/claim`           | 无（限流）                                    | 体 ≤4KB：`{order_no, fingerprint, sku?}`；`order_no` 4–64 位 `[A-Za-z0-9_-]`，`fingerprint` 形如 `XXXX-XXXX-XXXX-XXXX`；同 `(order_no, fingerprint)` 幂等建 `pending`；同订单 60s 内第 9 个新指纹 ⇒ 429 `TOO_MANY_CLAIMS`；仅 `issued` 状态返回 `license_text`。 |
| `POST /api/license/webhook/mbd`     | 无（预留）                                    | 只入账 `license_orders(source='webhook')`，**不自动签发**；本店未开通闪电支付，`call_back_url` 当前不生效，首版不依赖。                                                                                                                                          |
| `GET/POST /api/admin/orders`        | `Authorization: Bearer <LICENSE_ADMIN_TOKEN>` | 手录/更新订单（`{order_no, sku, amount_fen, note}`）与列订单（带 claims 摘要）。                                                                                                                                                                                 |
| `GET /api/admin/claims?status=`     | 同上                                          | 列出取件（`pending                                                                                                                                                                                                                                               | issued                                                                                                          | rejected | revoked | all`）；**绝不返回 `license_text`全文**，只回`has_license`与`license_sha256` 前 12 位。 |
| `POST /api/admin/claims/:id/issue`  | 同上                                          | 体 `{license_text, tier, expires_at                                                                                                                                                                                                                              | null, note?}`；校验文本形状 `WA-LICENSE-v1.<payload>.<sig>`（≤16384 字）、tier 合法、到期合法；不重签、不验签。 |
| `POST /api/admin/claims/:id/reject` | 同上                                          | 仅 `pending` 可拒；清空文本。                                                                                                                                                                                                                                    |
| `POST /api/admin/claims/:id/revoke` | 同上                                          | 仅 `issued` 可吊销；清空文本并置 `revoked`。                                                                                                                                                                                                                     |
| `GET /api/admin/overview?days=30`   | 同上                                          | 一次返回 claims 四态计数、订单数、近 N 天广告（campaign×surface×day×kind）与桌面使用（实例/24h/7d 活跃/档位/版本/平台/DAU/最近脱敏实例）。                                                                                                                       |

错误码：`INVALID_REQUEST`(400)、`TOO_MANY_CLAIMS`(429)、`LICENSE_DB_UNBOUND`(503)、`ADMIN_DISABLED`(503，未配 token)、`UNAUTHORIZED`(401)、`CLAIM_NOT_FOUND`(404)、`INVALID_STATE`(409)、`LICENSE_STORE_FAILED`/`ADMIN_STORE_FAILED`(500)。

隐私：不落库 IP / UA / Cookie / 邮箱 / 姓名；指纹为桌面既有机器哈希；任何端点不返回其他用户数据。

## 3. D1 建表（`scripts/license-d1.sql`）

- `license_orders(order_no PK, sku, amount_fen, state, source, note, created_at, updated_at)`
- `license_claims(id PK AUTOINCREMENT, order_no, fingerprint, sku, status CHECK IN pending/issued/rejected/revoked, license_text, tier, expires_at, note, created_at, updated_at, UNIQUE(order_no, fingerprint))`

## 4. 部署（所有者本机，显式命令）

```bash
# 1) D1 建表（顺序：广告 / 桌面使用 / 许可）
node scripts/license-cloud.mjs db-init

# 2) 写管理端 token（不要放进命令行参数；用环境变量或 stdin）
WA_ADMIN_TOKEN='<强随机串>' node scripts/license-cloud.mjs set-token
# 或：printf '%s\n' '<强随机串>' | node scripts/license-cloud.mjs set-token

# 3) 部署官网 Worker（含 /api/license/* 与 /api/admin/* 路由）
#    ⚠ 实测：Pages secret 需要一次**新的部署**才会绑定到线上 Worker——先 set-token 再 deploy
#    （若已先 deploy，set-token 后须再执行一次 deploy）。
node scripts/license-cloud.mjs deploy

# 4) 只读冒烟（不写 D1；admin-auth-guard 应为 401）
node scripts/license-cloud.mjs smoke --base https://workerant.cn
```

等价 wrangler 命令：
`npx wrangler d1 execute worker-ant-ads --remote --file scripts/license-d1.sql`；
`npx wrangler pages secret put LICENSE_ADMIN_TOKEN --project-name worker-ant`（stdin 传值）。

## 5. 工蚁管理端（独立 Electron 应用，不进公开仓）

```bash
pnpm admin     # 自动 admin:build 后起本地 Electron 窗口（仅所有者本机）
```

配置放本机 `data/admin.env`（已 gitignore；也可用环境变量覆盖）：

```bash
WA_ADMIN_WORKER_URL=https://workerant.cn
WA_ADMIN_TOKEN=...        # 与第 4 步写入的 LICENSE_ADMIN_TOKEN 相同
MBD_X_TOKEN=...           # 旧版面包多 Developer Key（仅用于订单核验；不配则手录订单兜底）
# 可选：WA_ADMIN_SIGNING_KEY=data/license-signing-key.pem
```

- 私钥与所有凭据只在主进程使用；渲染层 `contextIsolation + sandbox + nodeIntegration:false`，`connect-src 'none'`，仅经 preload 白名单 `adminApi` 通信。
- 七页签：总览 / 订单与待签发 / 签发确认 / 已签发 / **收入明细** / **广告管理** / 广告与运营。收入明细按已支付订单汇总：已支付订单数、总收入、平均客单价、明细覆盖；按方案/来源/本地日期汇总 + 逐单清单（金额统一以元展示，时间统一本地时区）。
- 展示词表唯一真源 `apps/_local-admin/src/labels.ts`（档位直引桌面 `TIER_LABEL`；来源/订单状态/取件状态/系统/架构/广告位置/支付渠道统一中文），经 `admin:config` 下发给渲染层，所有页面同信息同词（如 `community → 社区版`、`manual → 手动录入`、`paid → 已支付`、`idle_card → 空闲卡片`）。
- macOS 启动日志中的 `error messaging the mach port for IMKCFRunLoopWakeUpReliable` 是系统 InputMethodKit 已知无害噪声（非本应用异常）；`scripts/run-local-admin.mjs` 仅过滤该行，其余 stderr 原样透传。
- 签发流程：选待签发取件 → 选 SKU（默认取件或订单的 SKU）→ 到期（早鸟留空=永久，Team ≤20 指纹）→ 本地签名自证 → 上传 Worker → 写本地台账 `data/admin-issued.jsonl`（不含许可文本/私钥）；早鸟另写 `data/early-bird-redemptions.jsonl` 名额账（满 100 席拒签）。
- 订单核验（旧版面包多作品店）：官方开放文档 `https://mbd.pub/open_doc/` 的 API base 为 `https://x.mbd.pub/api/`：
  - `GET https://x.mbd.pub/api/order-detail?order_id=<订单号>`（Header `x-token: <MBD_X_TOKEN>`）核验单笔订单；核验为已支付（`state=success`）时按 `urlkey` 映射本地 SKU（忽略 base64 尾部 `=`）并**自动记入订单台账**（`source=verify`），总览订单数随之更新；
  - `GET https://x.mbd.pub/api/order-list?limit=100&page=1` 由管理端「同步面包多订单」按钮拉取全部订单入账（`source=sync`）。**实测该旧接口对部分账号/近期订单返回 0 单**，故同步会再对本地取件（claims）里的订单号逐个调 `order-detail` 复核补入；仍为 0 时界面如实说明上游返回 0 单与本地台账数量，不谎报全量同步（也可直接用订单号「核验」自动入账）。
  - 旧域名 `x.mianbaoduo.com` 已停止解析（2026-12-20 实测 ENOTFOUND），不再使用。凭据只发往 `x.mbd.pub`，不入日志、不回显、不传 Worker/渲染层。
- 时间显示：管理端所有时刻（数据时刻/请求时间/到期/最近使用/下单时间）均按**本地时区**展示并标注时区（`timefmt.js`）；D1 `date()` 聚合的广告日/DAU 日明确标为「UTC」。到期输入使用本地 `datetime-local`，提交前转 UTC ISO。

## 5.1 团队版逐机签发与订单识别（2026-12-20）

- 团队版采用逐机签发：每台机器用**同一订单号**在桌面端各自取件（`fingerprint` 为各自机器指纹，无需提交指纹表单）；服务端对同订单 `issued` 取件按设备指纹去重并在签发时校验上限（Team 20 / 个人 3，超发返回 `OVER_ISSUE`，不签名不上传），`adminClaimRow` 从许可载荷解析 `devices` 只回数量/列表、绝不return全文。
- 订单同步/核验：旧版面包多接口 base `https://x.mbd.pub/api/`（`order-detail` / `order-list`，超时 30s + 重试 2 次）；`order-list` 可能返回 0 单，管理端会对本地取件订单号逐个 `order-detail` 复核补入；支付渠道 `payway=zfb` 映射支付宝；退款在旧接口中 `state` 仍为 `success`、`payway=refund`，管理端识别为已退款（不计收入，可按需吊销取件），Worker 订单状态支持 `paid|unpaid|refunded`。
- 管理端（`apps/_local-admin/`，不进公开仓）提供总览、订单与待签发、签发确认（实时配额提示与超发拦截）、已签发（按订单聚合）、收入明细（元/本地时区）、广告管理（读写 `site/ads.json` + 部署）与广告运营。

## 6. 桌面端购买与自助激活

1. 设置 → 许可与激活 → 5 张 SKU 卡片（Pro 月/年、早鸟终身、Team 月/年；价格与档位由 `core/pricing.ts` 派生）。
2. 「在桌面内去支付」打开受控 `BrowserWindow`（仅 `mbd.pub` https，无 Node 能力、不注入 preload）；也可用系统浏览器兜底。支付在面包多收银台完成，工蚁不采集支付信息。
3. 支付后填写面包多订单号 →「获取授权」：桌面主进程 `POST /api/license/claim` 建立取件并每 5 秒轮询（最多 5 分钟）；所有者/管理端签发后桌面自动取回文本，**本地验签通过**才激活（`license.activate` 审计，`via=claim`）。
4. 旧的「粘贴许可文本」手动激活保留在折叠区「已有许可文本？手动激活」作为兜底。

## 7. 常见错误与处理

- `503 ADMIN_DISABLED`：还没执行 `set-token` 并重新部署。
- `401 UNAUTHORIZED`：`data/admin.env` 的 `WA_ADMIN_TOKEN` 与云端 secret 不一致。
- `503 LICENSE_DB_UNBOUND`：未执行 `db-init` / 未绑定 D1 `ADS_DB`。
- 桌面取件一直 `pending`：需管理端对应用单签发；员工/所有者可在订单与待签发看到该取件。
- 旧版订单核验失败/未配置：先确认 `MBD_X_TOKEN` 已写入 `data/admin.env`；仍失败则走手录订单（不编造核验成功）。
- 误签发/需要改设备：在「已签发」点「重新签发」覆盖云端文本；旧已激活离线许可不会因吊销而失效（见 §1）。
