# 工蚁系统架构文档

> **现行形态（2026-12-24，v0.15.0）**：只有一个应用形态 —— **Electron 桌面端**（整个引擎运行在 main 进程内）+ **ANS**（AI 资源中心，默认 `:27183`）。
> 2026-08-08 之前的「浏览器三服务（:9410 Web / :9411 Server / :3001 ANS）」已归档到 `apps/_archive/`，**勿改勿跑**，本文不再描述。
> 以源码为准。

## 系统组成

```
┌──────────────────────────────────────────────────────────────┐
│                    worker-ant-desktop (Electron)              │
│                                                              │
│  ┌─ renderer (React 19 + Vite + Tailwind v4) ─────────────┐ │
│  │  Dashboard / Projects / Tasks / Positions / Deliverables │ │
│  │  Memories / TeamLibrary / Inbox / IM / Models / ApiKeys  │ │
│  │  Skills / MCP / A2A / Plugins / Templates / Users / …    │ │
│  └──────────────────────────┬───────────────────────────────┘ │
│                             │ preload + IPC（contextBridge）   │
│  ┌─ main 主进程 —— 引擎本体 ─▼───────────────────────────────┐ │
│  │  事件溯源项目/任务引擎 · 调度器（cron/自主模式）             │ │
│  │  Agent 执行循环 · 子代理 · 验收评分 · 产出校验              │ │
│  │  记忆 / 配方 / 知识蒸馏 · 技能与工具注册表 · MCP 客户端池    │ │
│  │  岗位（角色）/ 项目画像与业务知识 · 团队共享库               │ │
│  │  A2A 运行时 · IM 适配器 · 成果交付 · 通知 · 设备/协同        │ │
│  │  ans-client（HMAC + LRU） ———————————┐                    │ │
│  └───────────────────────────────────────┼────────────────────┘ │
└──────────────────────────────────────────┼──────────────────────┘
                                           │ 出站 HMAC 签名
                             ┌─────────────▼─────────────┐
                             │  ANS 资源中心  :27183      │
                             │  模型匹配 / Gateway / 计费  │
                             │  技能同步 / MCP / A2A / 插件 │
                             └─────────────┬─────────────┘
                                           │ OpenAI 兼容
                             ┌─────────────▼─────────────┐
                             │  你的模型端点（BYO Key）    │
                             └───────────────────────────┘
```

- **桌面端**：`apps/worker-ant-desktop`。main 进程持有引擎与数据库；renderer 只做展示与交互；
  preload 暴露受控 IPC。打包版把 ANS 运行时放在 `Resources/ans-server/`，以 `ELECTRON_RUN_AS_NODE=1` 代起。
- **ANS**：`apps/ans-server`，唯一常驻 HTTP 服务，默认 `:27183`。桌面端经 `packages/ans-client`（HMAC）调用。
- **共享包**：`packages/shared-types`（跨端类型）。

### v0.8.0 新增模块（按职责）

| 模块                                                          | 职责                                                                                                   |
| ------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| `core/project-skills.ts` / `skill-registry.ts`                | 项目技能独立表（`(project_id,name)` 唯一）、项目作用域注册、显式提升为全局；解析顺序岗位 > 项目 > 全局 |
| `core/project-experience.ts` / `project-experience-labels.ts` | 零 LLM 项目经验账：规模 p50/p90、工具可靠度、浪费坑、失败因、服务/ROI；≤120 token 注入段               |
| `core/external-grant.ts`                                      | 外部终端授权边界纯判据：设备范围（设备/房间/品类）、滚动频率、是否允许联动                             |
| `core/external-calls.ts`                                      | 门内执行点：`/capabilities` 范围过滤、`/invoke`/`/intent` 范围+频率+联动复核                           |
| `core/device-automation.ts`                                   | 设备联动规则：状态/属性/每日时刻触发，冷却/试运行/运行账；动作仍走 `runDeviceControl`                  |
| `core/remote-workspace.ts` / `core/ops-overview.ts`           | 跨机只读分析工作区（有界/可清理）；运维一页（只读，读不到写原因）                                      |

### v0.9.0 新增模块（按职责）

| 模块                                                   | 职责                                                                                        |
| ------------------------------------------------------ | ------------------------------------------------------------------------------------------- |
| `core/model-performance.ts`                            | 模型实绩只读派生：单数/成功率/p50·p90 token/均成本；样本 <3 不报成功率、缺数不补 0          |
| `core/self-evolve-scan.ts`                             | 自省提案生产者：30 天 ≥20 次拒绝归并 `rule` 提案，6h 巡检，只产 pending                     |
| `core/self-evolve-impact.ts`                           | 批准前后同类拒绝频率复盘（按天归一；证据不足如实说）                                        |
| `core/knowledge-inbox.ts`                              | 知识待办只读读模型：经验/技能/领域包/提案四组，读不到≠0                                     |
| `renderer/src/lib/theme.ts` + `renderer/src/index.css` | 界面主题三态（system/light/dark）、`@theme` 浅色 token、`:root.wa-dark` 暗色 token 与兼容层 |

### v0.10.0 新增模块（按职责）

| 模块                                                   | 职责                                                                            |
| ------------------------------------------------------ | ------------------------------------------------------------------------------- |
| `core/browser/cdp.ts` / `core/browser/policy.ts`       | 受控 CDP 浏览器代发：独立 profile、平台白名单、三闸判据、停手信号、逐次发布确认 |
| `core/tools/browser.ts`                                | 六个浏览器工具（status / launch / open / read / screenshot / act）与上传围栏    |
| `core/update-feed.ts` + `auto-updater.ts`              | 更新通道门禁：包内 `app-update.yml` 存在才检查；GitHub Releases provider        |
| `core/knowledge-travel.ts` / `cross-node-knowledge.ts` | 知识随任务走：派单带 ≤5 张 / ≤150 token、远端教训回原项目待批、跨机实绩只读     |
| `core/model-advisor.ts` / `model-advisor-schema.ts`    | 模型配置顾问：每日只产建议、接受才落地；建议标「相关非因果」                    |
| `core/node-match.ts` / `capability-dispatch.ts`        | 派发契约：能力/岗位/余力同一把尺；缺岗位只降分不否决                            |
| `renderer/src/components/ui/` 与 `index.css`           | 卡片/区块统一原语、响应式断点、暗色兜底退役、任务详情时间轴                     |

### v0.11.0 新增模块（按职责）

| 模块                                                          | 职责                                                                                         |
| ------------------------------------------------------------- | -------------------------------------------------------------------------------------------- |
| `core/voice-intake.ts` / `core/audio-transcribe.ts`           | 语音入站：转写 → 任务主线；失败如实回退文本，不假装听懂                                      |
| `core/mobile-data.ts`                                         | 手机端数据面：配对 / 看任务 / 审批 / 看成果 / 语音入；审批按终端归属、成果按终端任务归属     |
| `core/team-bundle.ts` / `core/template-apply.ts`              | 团队包 v2：manifest + 岗位 + 工作流模板 + 角色位；导入≠启用；角色缺失回落「继承 / 自动」     |
| `core/remote-artifact.ts` / `core/remote-artifact-landing.ts` | 跨机成果物：sha1 / 字节校验、路径围栏、同名同哈希幂等；缺件以 `artifact_status=partial` 说清 |
| `core/context-compress-view.ts` / `context-compress-wire.ts`  | 上下文确定性压缩：shadow / kept / on 三态；字符账、原文可回取；缺省不改变模型输入            |
| `core/task-scope.ts` / `core/precheck-limits.ts`              | 任务级写作用域（影子缺省）与首屏预检缺省口径；一处派生 `/api` 常量                           |
| `core/self-healing-monitor.ts` / `self-evolve-*.ts`           | 自修与自省：证据去重、方案可开工读模型、提案带反例；仍只产 pending                           |
| `core/sense-ingest.ts` / `services/sense-adopt.ts`            | 感知上行原始捕获与采用：只清 `data/sense/`，采用时复制进 `attachments/`                      |

### v0.12.0 变更（按职责）

| 模块                                                           | 职责                                                                           |
| -------------------------------------------------------------- | ------------------------------------------------------------------------------ |
| `core/update-download*.ts` / `auto-updater.ts`                 | 自动更新断点续传：`.part` + `Range`、指数退避、跨重启、下完校 sha512；差分关闭 |
| `core/exec-metrics.ts`                                         | 真实用量账：`callsTotal` / `runsTotal`，界面标「累计 N 次调用 / M 次重跑」     |
| `core/effective-budget.ts` / `budget-gate.ts`                  | 生效预算三级真源（任务 > 项目 > 全局策略）+ 预算暂停建议值；真实硬闸缺省关     |
| `core/model-avoid.ts` / `exec-model-select.ts`                 | 端点避让：看门狗中止后冷却 10 分钟、成功即清、全避让回落；选型带 `excludeUrls` |
| `core/exec-watchdog.ts`                                        | 看门狗随上下文体量放大（20K tokens≈80K chars 起算，有界 3×）                   |
| `core/task-first-screen.ts` / `components/task/FirstScreenBar` | 任务详情首屏三问 + 当前模型 chip（人话名、执行期刷新）                         |
| `core/im/outbound-envelope.ts`                                 | IM 出站信封：任务名 / 阶段 / 可回复项三件套，每条消息一屏可答                  |
| `core/task-id-suggest.ts` / `core/plan-doc-lint.ts`            | 任务 ID 近似提示；方案文档 lint 与验收词表同源                                 |

### v0.13.0 变更（按职责）

| 模块                                                                                                                     | 职责                                                                                                                                     |
| ------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------- |
| `core/schedule-engine.ts` / `schedule-store.ts` / `schedule-trigger.ts` / `schedule-sync.ts` / `schedule-risk.ts`        | 统一调度：`wa_schedules` 单表、cron/interval/once、20s 扫描 CAS、错过不补跑、连续失败 3 次停用、通用/项目/岗位例行同源、高危内容风险闸   |
| `core/im-schedule-intent.ts` / `im-intent-confirmation.ts`                                                               | IM 一句话建定时任务：中文时间词表、缺钟点澄清、确认后启用、高危转授权台                                                                  |
| `core/eval-rubric.ts` / `quality-rubric-chain.ts`                                                                        | 8 形态 × 5 维评价标准卡（四级覆盖、版本化、缺必需维度不编分）；`engine.quality_rubric` 缺省关，影子落账 / 硬闸可回滚                     |
| `core/model-recommend.ts` / `model-availability.ts`                                                                      | 建单 top-3 模型推荐（能力/价格规则）、可用模型判据（下拉与推荐同尺）                                                                     |
| `core/memory-receipt.ts` / `memory-feedback-view.ts`                                                                     | 任务终态记忆回执（`helped`/`misled`）、记忆页效果上屏、零回执不冒充 0                                                                    |
| `core/position-skills.ts` + 岗位页 / `project-skills.ts`                                                                 | 岗位经验 → 技能草案（须人批）；团队共享库、团队包 v3 支持技能（落待审批草案）                                                            |
| `core/skill-usage-stats.ts` / `local-skills-query.ts`                                                                    | 总览技能使用 Top 10；本地技能 `UNION ALL` 分页（修 `wa_project_skills` 缺 `category` 列）                                                |
| `core/ads/ad-policy.ts` / `ad-store.ts` / `ad-feed.ts` / `ad-runtime.ts` + `site/_worker.js` + `scripts/ads-publish.mjs` | 社区版赞助位：档位/频控/开关、官网静态 JSON 主 + GitHub raw 备 + ANS 兼容、匿名事件五字段（D1 幂等）、本地待报队列                       |
| `core/node-relay-approval.ts` + `im/approval-inbox.ts`                                                                   | 跨机接单管理员确认（`node.relay_confirm_mode` 缺省 off；accept / clarify / complete 三阶段）                                             |
| `core/node-heartbeat.ts`（`reachable`）/ `node-probe.ts`                                                                 | 节点可达地址共享（`node.reachability_share` 缺省关）、按需拉卡免手填                                                                     |
| `core/device-retry.ts` + `tools/device.ts` + `notification-service.ts`                                                   | 设备控制失败归类（transient/permanent/unknown）、仅 transient 重试 1 次、人话下一步、同设备 5 分钟冷却通知、`device.control_failed` 溯源 |
| `core/context-compress.ts`                                                                                               | 确定性压缩 3 类 → 6 类（新增 search / listing / json；未知 fail-open 逐字节原样；不报 token / 百分比）                                   |
| `core/estimate-calibration.ts` / `estimate-budget-view.ts` / `exec-budget.ts`                                            | 预估按「同项目 + 同形态」分桶校准（离群截断 + 中位数）；估算-预算-步数同尺展示（不自动改预算）                                           |
| `core/step-budget.ts` / `exec-step.ts` / `task-scheduler.ts`                                                             | 只读提示 20/40/60 三级升级；探索配额单文件只读 `sed -n` 同豁免；在途作业活体判定同源、终态不覆写                                         |
| `renderer/src/assets/loading.mp4` + `App.tsx`                                                                            | 启动加载页：WA 动画完整播一次后循环等待                                                                                                  |
| `core/im/task-notice-format.ts`                                                                                          | IM 通知少而准：超 1500 字截断（保护结论/要点/下一步）、同任务非终态短窗冷却 120s、终态白名单                                             |

### v0.15.0 变更（按职责）

- **renderer**：任务详情页由单体拆为壳 + 区块组件 + `useTaskDetailState` 状态 hook；任务详情主数据先渲染、附属读取并行；总览 `loadAll` 并行发射只读 IPC + 同 tab 并发合并；每步成本/缓存与档位明细上屏；等待可见与轻提醒、情绪→回执语气、追问质量门。
- **main/core**：执行期同因拒绝短路与出路提示、截断步不终局与文档完成门、温度按模型钳制、provider 配额短期熔断、缓存读数跨轮累计、临时探针文件不入交付物、自省提案跨终态去重与证据时效、方案里程碑取号与文档 lint；健康检查交互档 `quick_check(1)` + 15s 缓存。
- **浏览器代发**：`core/browser/cdp.ts` 增同源 iframe 选择器、`scroll`/`wait`/更多按键、`probeSelector`（found/tag/matches）、多文件 upload、`fillHtmlSelector`（受限 Markdown→安全 HTML、失败降级 `rich:false`）、点击命中测试 `hitOk/coveredBy`；`core/tools/browser.ts` 发布闸、逐次确认、允许后原样回放（`browser/replay-hint.ts`）与白名单动态读取。
- **推广运营**：新增 `promotion-ledger.ts`（append/update/list/week 11 列）、`promotion-guard.ts`（禁词/边界预检）、模板 `promotion_push` / `promotion_patrol` / `promotion_metrics`、技能 `promotion_ops`；推广账本落 `<dataDir>/promotion/`（JSONL + weekly Markdown），不新增表。
- **可观测与验证**：全量 rr 674 套件；新增性能套件 `rr_zx_20261224_1_b4_perf`、推广/操作卡/点击命中测试等多套回归；诚实边界不变（购买签发仍人工、匿名统计 5 字段/可关、浏览器代发三闸与逐次确认等）。

### v0.14.0 变更（按职责）

| 模块                                                                                                                              | 职责                                                                                                                                                                               |
| --------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `core/purchase-skus.ts` / `core/license-claim.ts` / `ipc/license.ipc.ts` / `renderer/.../LicenseSection.tsx`                      | 桌面内购买与自助激活：5 SKU 卡、受控收银台（仅 `mbd.pub` https）、订单号取件（5s 轮询、5 分钟超时）、本地验签激活、手动粘贴折叠兜底                                                |
| `site/_worker.js` + `scripts/license-cloud.mjs` / `license-d1.sql`                                                                | Cloudflare 取件柜与订单/管理接口（`/api/license/claim`、`/api/admin/*`；D1 `license_orders` / `license_claims`；不存私钥、不验签）                                                 |
| `core/task-category-models` / `model-category-fit.ts` / `model-recommend.ts` + ANS `optimal-model.ts` / `node-ranking.ts`         | 任务类别 × 模型类别强度单一真源；按类取器；指定模型必达；建单 top-3 带类别契合；推荐目录 2.4.0                                                                                     |
| `core/provider-usage.ts` / `model-cost.ts` / `cost-cache-view.ts` / `cache-fold-policy.ts`                                        | 真实缓存/推理读数采集；缓存友好折叠 + 稳定前缀含工具指纹；缓存折扣计价与上屏                                                                                                       |
| `core/output-budget.ts` / `core/step-context-ledger.ts` / `core/step-waste.ts` / `core/repeat-read.ts` / `core/step-pace.ts`      | 输出上限与截断记账；步级上下文来源账与步龄折叠；浪费步分类；同参只读重复/步数节奏提示                                                                                              |
| `core/quality-engine.ts` / `core/quality-recompute.ts`                                                                            | 完成质量引擎六维/标准卡复算进入 finalize 主路径；自评/复算双栏与差值入 `eval-pair`                                                                                                 |
| `core/skill-recall.ts` / `core/skill-usage-stats.ts`                                                                              | 技能按需召回（名称 + 一句用途）；技能体检漏斗（近 30 天注入/调用/失败/零调用）                                                                                                     |
| `core/self-evolve-dedupe.ts` / `core/self-evolve-pending-health.ts`                                                               | 自省提案跨终态去重 + 证据增量闸；待决证据时效只读复核                                                                                                                              |
| `core/preference-learn.ts` / `preference-evidence-view.ts` / `preference-habits-ignore.ts`                                        | 偏好/习惯每日候选（只落 pending）、证据/冲突视图、忽略习惯服务端留痕                                                                                                               |
| `core/desktop-usage-report.ts` / `ipc/usage-report.ipc.ts` / `scripts/desktop-stats.mjs` / `desktop-usage-d1.sql`                 | 打包版匿名使用统计（5 字段、缺省开、可关）与 D1 看数                                                                                                                               |
| `core/task-headline.ts` + `components/task/TaskHeadlineCard` / `TaskToolsFold`                                                    | 任务详情首屏单一投影 + 单卡（六态 ≤7 行、一词一义）；旧三卡保留兼容导出                                                                                                            |
| `core/deliverable-version-view.ts` / `core/runtime-artifacts.ts`                                                                  | 产出物版本历史按需取正文；探针/后台日志留存治理与删任务清世界快照孤儿                                                                                                              |
| 自愈/调度/IM 闭环（`self-healing-monitor.ts` / `schedule-store.ts` / `im-outbox.ts` / `im-commands.ts` / `app-event-channel.ts`） | 自愈按实例/启动序归真；孤儿调度运行账收口；`end-action-reaper` 空转治理；IM 配额受阻 24h 窗口、启动/入站复活、托盘可见；IM↔桌面事件链与审批命令补全；懒加载失效自恢复 + 友好错误页 |

## 技术栈

| 层            | 技术                                        |
| ------------- | ------------------------------------------- |
| 运行时        | Node.js ≥ v22.21.1                          |
| 语言          | TypeScript strict                           |
| 桌面壳        | Electron 33                                 |
| 引擎 / 数据   | better-sqlite3（WAL，事件溯源）             |
| AI Agent      | Vercel AI SDK v4 + 自建 Agent Loop + 子代理 |
| AI 资源中心   | ElysiaJS + ans-client（HMAC）               |
| GUI           | React 19 + Vite + Tailwind CSS v4           |
| 认证          | jose (JWT) + bcrypt（+ 可选 OAuth）         |
| IM            | 微信 / QQ / 飞书 / 钉钉 / 企业微信          |
| 包管理 / 构建 | pnpm workspace · tsup · turbo               |

## 数据模型（SQLite）

- `data/worker-ant-server.db` —— 桌面工蚁主库。核心表域：
  - 认证：`wa_users` / `wa_user_credentials` / `wa_oauth_accounts`
  - 项目与任务：`wa_projects` / `wa_project_members` / `wa_tasks` / `wa_task_conversations` / `wa_task_files` / `wa_task_templates`
  - 事件溯源：`wa_event_log` / `wa_audit_events` / `wa_audit_trail`
  - 成果：`wa_deliverables` / `wa_deliverable_versions`
  - 记忆与知识：`wa_memories` / `wa_knowledge_triples` / `wa_knowledge_cards` / `wa_project_knowledge` / `wa_domain_packs`
  - IM 与通知：`wa_im_channels` / `wa_im_conversations` / `wa_im_outbox` / `wa_notifications`
  - 执行与协同：`wa_jobs` / `wa_approvals` / `wa_external_calls` / `wa_devices` / `wa_device_actions` / `wa_external_terminals`
  - 调度与协同确认（v0.13.0）：`wa_schedules` / `wa_relay_approvals`
  - 技能与记忆（v0.13.0）：`wa_project_skills` / `wa_position_skills` / `wa_position_lessons` / `wa_memory_feedback` / `wa_installed_bundles`
  - 广告（v0.13.0）：`wa_ad_events`（桌面本地匿名事件账）
  - v0.14.0：偏好/习惯忽略清单与候选仍走既有 `wa_settings` / `wa_user_preferences`；技能调用漏斗/步级账从既有表派生（不新造第二份真源）；许可取件账在 Cloudflare D1 `license_orders` / `license_claims`，本地不存许可明文台账
  - 配置：`wa_settings` / `wa_skills`
- `data/ans-server.db` —— ANS 库。核心表：`ans_ai_providers` / `ans_ai_models` / `ans_model_endpoints` /
  `ans_api_keys` / `ans_nodes` / `ans_skills` / `ans_mcp_servers` / `ans_plugins` / `ans_entitlements` /
  `ans_billing_records` / `ans_audit_logs`；v0.13.0 增 `ans_ad_campaigns` / `ans_ad_events` / `ans_ads_settings`（ANS 广告源），`ans_nodes` 增 `reach_addr`。
- Cloudflare D1 `worker-ant-ads`：`ad_events`（官网静态版匿名广告事件，五字段 + `received_at`；不存 IP/UA/用户标识）、`desktop_installs` / `desktop_usage_days`（匿名使用统计 5 字段，v0.14.0 打包版开始写入）、`license_orders` / `license_claims`（许可取件柜，只存已签好文本/状态，不存私钥）。
- dev 数据目录为仓库根 `data/`；生产为 `app.getPath('userData')`。

## 核心流程

### 任务执行

```
用户派活（桌面端 / IM）
→ 任务入库（pending）→ 调度器认领（running）
→ Agent 执行循环：选模型（出站 HMAC → ANS）→ 工具调用（本机文件/命令/git）
→ 每步写事件（wa_event_log，可暂停/恢复/重放/审计）
→ 产出校验 + 验收评分 → 成果登记（wa_deliverables）
→ 通知 / IM 回执
```

### 模型调用

```
main 进程 → ans-client（HMAC 签名）→ ANS 匹配最优端点（能力/成本/供应商过滤）
→ ANS Gateway 调模型（OpenAI 兼容，主/备双路）→ 计费记录 → 返回结果
```

### IM 入站媒体

```
IM 适配器收消息 → 媒体落盘 data/attachments/<YYYYMMDD UTC>/<件名>
（同名追加 -2/-3，不覆盖）→ 任务上下文引用附件 → 回执确认
```

### Token / 费用记账口径（zx_20261205_2）

- 主循环按 **provider 每步 usage 直接累加**；收口用 `result.usage`（SDK 官方"所有步之和"）对账，不一致以官方值为准并留 WARN。
- `context_json.usage_breakdown` 四源：`main` / `side`（验收/内容校验/目标偏离）/ `prelude`（预读）/ `bg_review`（后台复盘，估算）；`cost_estimate` 仍为主循环账，`all_in_*` 为全口径。
- 上下文水位看**最后一步 `promptTokens`**，不再用"开局快照 + 累计 token"。
- **2026-12-05 之前的账单按旧差分口径**（累计输入被压成最后一步 prompt，少报 10–30 倍），与新账单**不可直接对比**。
- 迁移开关：`engine.usage_accounting_v2`（缺省开；关 = 回旧差分口径）、`engine.token_gate_on_real_usage`（缺省关；闸先按旧口径，真实比例只上屏 + WARN）。

## 安全

| 层级     | 措施                                           |
| -------- | ---------------------------------------------- |
| 桌面↔ANS | HMAC-SHA256 签名 + 时间戳窗口                  |
| 密钥存储 | 环境变量 / DB settings + AES-256-GCM 加密字段  |
| SQL 注入 | 全量参数化查询（better-sqlite3）               |
| 工具执行 | 权限分级 + 越界即拒 + 每步真停                 |
| 设备控制 | 「看见不等于授权」，原始控制须显式勾选         |
| 许可     | 档位化上限 + fail-open（许可服务不可用不阻断） |

> 应用内的注入检测、YOLO 分类器等是启发式检查，**不是**安全边界；真正的边界是操作系统级隔离
> （文件系统权限、网络隔离、专用账户/容器）。详见 [`SECURITY.md`](SECURITY.md)。

## 启动

```bash
pnpm install
pnpm dev:ans                                # 终端 1：ANS :27183
cd apps/worker-ant-desktop && bash run.sh   # 终端 2：桌面端（用 Terminal.app）
```

打包与发布见 [`DEPLOY.md`](DEPLOY.md)。
