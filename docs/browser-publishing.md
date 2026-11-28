# 浏览器代发（受控 CDP）— 设计与操作手册

> 轮次：`zx_20261127_1`（2026-11-27）。面向：使用「工蚁代发」的本人 / 维护引擎的开发者。
> 一句话：**工蚁只在你手动打开并已登录的独立浏览器里，按你逐次确认，点击/填写白名单站点；不读 Cookie/密码，不绕验证码。**

---

## 1. 能力边界

| 做                                                              | 不做                                       |
| --------------------------------------------------------------- | ------------------------------------------ |
| 连本机 `127.0.0.1:<port>` 的 Chrome（CDP）                      | 连远端 CDP、扫端口、连非本机地址           |
| 操作独立 profile 的窗口（`data/browser-profile`）               | 操作你的日常浏览器窗口                     |
| 读页面正文、开页、截图、点击、填写、按键                        | 读 Cookie / localStorage / 密码 / 历史记录 |
| 白名单：`zhihu.com` / `juejin.cn` / `okjike.com`（可 env 覆盖） | 任意站点、`file://`、`http://`             |
| 遇验证码/滑块/实名/登录墙立即停手                               | 识别验证码、绕滑块、模拟指纹、批量注册     |
| 每次动作审计 + 发布前逐次确认                                   | 无确认的自动发布                           |

---

## 2. 组成

```
core/browser/policy.ts   纯判据：端口/白名单、URL、发布词、停手标记（零依赖，rr 可直引）
core/browser/cdp.ts      最小 CDP 客户端：/json/version·list·new + WS + evaluate/navigate/screenshot/click/fill/key
core/tools/browser.ts    六个工具 + 三闸 + 白名单复核 + 停手 + 审计 + 逐次确认
```

工具：`browser_status` / `browser_launch` / `browser_open` / `browser_read` / `browser_screenshot` / `browser_act`。
主开关关时，六件**整组从工具面移除**（模型看不见，零 token）。

---

## 3. 三道授权闸（缺省全关）

设置路径：**设置 → 高级设置 → 浏览器代发**。

| 键                        | 允许什么                                                     | 缺省 |
| ------------------------- | ------------------------------------------------------------ | ---- |
| `publish.browser_enabled` | 读页 / 开页 / 截图（status、launch、open、read、screenshot） | 关   |
| `publish.browser_act`     | 点击 / 填写 / 按键                                           | 关   |
| `publish.browser_publish` | 点击「发布/提交/发送/回答」类按钮                            | 关   |

读口统一是 `readBoolSettingDefaultOff`（只有 `true`/`1`/`on` 才算开）。
**三层缺一不做**：主开关关 ⇒ 工具不存在；act 关 ⇒ 点击/填写被拒；publish 关 ⇒ 发布类点击被拒。

---

## 4. 逐次确认（发布前弹窗）

第 ③ 道开 **不等于** 可以连续发布。每一次发布类动作还要单独确认：

1. Agent 调 `browser_act`，元素文案命中发布词（或显式 `publish:true`）。
2. 引擎把任务置 `paused`，在任务详情「等待你的回复」横幅弹：
   - **允许这次发布**
   - **拒绝**
     问题里写明：平台 host、动作、按钮文案、页面 URL。
3. 你点「允许这次发布」→ 任务恢复。Agent 必须用**完全相同的参数**重调 `browser_act`。
4. 引擎按**指纹**核对后才点：
   `sha256(taskId | action | url | selector | element_text | key)`
5. **一次确认只放行一次**：允许即删除 pending；再点同一按钮会重新弹确认。
6. 你点「拒绝」⇒ 不点、不重试；答非所问 ⇒ 本次确认作废，要求重新确认。
7. 确认有效期 **10 分钟**；超时或参数变化都作废。

> 实现载体：`context_json.browser_publish_pending` + `context_json.pause_response`；
> 不新增表、不新增 IPC，复用既有 `pauseForDecision` / 任务等待横幅。

---

## 5. 停手线（`needs_human`）

页面正文命中以下任一，立即停手，不重试：

| 类别   | 触发词（示例）                                        |
| ------ | ----------------------------------------------------- |
| 验证类 | 验证码、滑块、人机验证、安全验证、请完成验证、captcha |
| 实名类 | 实名认证、身份认证、身份验证、绑定手机                |
| 登录墙 | 请登录、登录后继续/查看/参与/回答、扫码登录           |

另外：**当前页 URL 出了白名单**（例如你手动在窗口里跳到了别的站）⇒ 任何 act 直接拒。

---

## 5.5 配图上传（`browser_act upload`）

| 项     | 规则                                                                                                                               |
| ------ | ---------------------------------------------------------------------------------------------------------------------------------- |
| 允许根 | `business-plan/materials/images/`（含子目录）与 `data/browser-uploads/`（含子目录）；**realpath 后判根**（防 `..` 与符号链接越界） |
| 扩展名 | `png / jpg / jpeg / gif / webp`（大小写不敏感）                                                                                    |
| 大小   | ≤ **20 MiB**；超出直接拒，不试                                                                                                     |
| 门禁   | 需 `publish.browser_act`；**上传 ≠ 发布**——点「发送/发布」仍需 `publish.browser_publish` + 逐次确认                                |
| 参数   | `{action:"upload", selector?:"input[type=file]", file:"相对工作目录或绝对路径"}`                                                   |
| 审计   | `browser.act`，detail 带 `file_basename` / `file_bytes` / `upload_root` / `ok`（不记全路径）                                       |
| 失败   | 文件不存在/非文件/坏扩展/超大/越界 ⇒ 拒且不调用 CDP；页面提示「上传失败/文件过大/不支持格式」⇒ `ok:false`                          |

点击类工具还支持 **`text=可见文本`** 选择器（如 `text=下一步`、`text=发送`），用于无稳定 class 的平台按钮；
发布词表对 `text=发送` 同样生效。

> 即刻实测（2026-11-27）：发布弹层里已有隐藏 `input[type=file]`；上传 GIF 后弹出「裁切图片」，
> 点 `text=下一步` 后进入 **「发日记」** 编辑器（不是「发布动态」）。**文本动态不接受图片**；
> 图片帖需走日记流程：再点「文字」补正文、再点「发布」。本轮只验证到上传与裁切，未做日记端到端发布。

## 5.6 关闭弹层（`browser_act close`）

- 顺序：`Escape` → 找可见的「关闭 / 取消 / Close / Cancel」控件点一下 → 仍开则**如实报告**，不硬关。
- 返回：`closed` / `strategy`（`escape` / `button` / `none`）；若弹层要求二次确认（「确认删除 / 丢弃」），
  返回 `still_open:true`、`needs_confirmation:true` 与 `prompt_text`——**绝不自动点「确认删除」**。
- 即刻实测（2026-11-27）：Escape 关不掉发布弹层；`[aria-label="关闭"]` 可关；关闭后可能弹
  「确定删除日记草稿么？」→ 用 `click text=确认删除` 丢弃，或 `click text=取消` 保留。

## 6. 审计与产物

| 动作       | `wa_audit_events.action`  | 说明                                                                                     |
| ---------- | ------------------------- | ---------------------------------------------------------------------------------------- |
| 启动浏览器 | `browser.launch`          | port / 可执行文件 / profile 路径 / 浏览器版本                                            |
| 打开页面   | `browser.open`            | url / targetId / 模式（new/navigate）                                                    |
| 截图       | `browser.screenshot`      | url / 路径 / 字节数                                                                      |
| 请求确认   | `browser.publish_request` | 指纹 / 按钮文案 / selector                                                               |
| 执行动作   | `browser.act`             | url / action / selector / text 长度（**不记正文**）/ `confirmed_by_user` / `needs_human` |

截图落 `data/browser-shots/<taskId8>-<ISO>.png`。

---

## 6.5 验收证据面（闸门类判据）

`collectEvidence` 现在纳入**本任务**的两类事件，并渲染进判卷提示词：

| 段                 | 来源                                                                                            | 内容                                                               |
| ------------------ | ----------------------------------------------------------------------------------------------- | ------------------------------------------------------------------ |
| `[暂停与用户答复]` | `wa_event_log`：`task.awaiting_input` + `task.answer_recorded`（按 `asked_at` 配对，最多 5 对） | decision_type / 问题 / 选项 / 用户答复（decision/value/source/at） |
| `[本任务审计]`     | `wa_audit_events`：`actor_ref = taskId` 最近 10 条                                              | action / target / detail（截断） / at                              |

判卷提示词要求：涉发布/提交、暂停等待确认、用户拒绝/允许的判据**必须**以这两段为准；
两段为空时逐字不加，旧证据面不变。这样「闸门触发 + 用户拒绝 + 未发布」不再需要另写证据文件才能验收。

**验证类任务的完成分**：若验收「已核验且全过（criteria_total>0）」且有**验证证据**（`[暂停与用户答复]` 非空，
或审计动作 ∈ `browser.act` / `browser.publish_request` / `browser.screenshot`），
则**不再套用**「无真实产出证据 / 本轮无新增产出」的 45 分封顶（`completionCapFloors` 与 `blockNoOutputCompletion` 同尺）。
只开页/查状态的 `browser.open` / `browser.status` **不算**验证证据；验收未全过或无验收的任务仍按原规则压降。

## 7. 首次使用（runbook）

1. 重启桌面端（当前进程若还是旧代码，看不到新工具与开关）。
2. 设置 → 高级设置 → 浏览器代发：打开 `enabled` 与 `act`。
3. 让 Agent 调 `browser_launch`，或手动起 Chrome：
   ```bash
   "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" \
     --remote-debugging-port=9222 \
     --remote-debugging-address=127.0.0.1 \
     --user-data-dir="$PWD/data/browser-profile"
   ```
4. 在弹出的窗口里**手动登录**知乎 / 掘金 / 即刻（扫码或短信），登录后**不要关窗**。
5. 需要代发时再打开 `publish.browser_publish`。Agent 点发布 → 你在任务横幅点「允许这次发布」。
6. 发完把 `publish.browser_publish` 关回（一次授权一次发布）。

环境变量（可选）：

| 变量                 | 缺省                             | 说明                                             |
| -------------------- | -------------------------------- | ------------------------------------------------ |
| `WA_BROWSER_PORT`    | `9222`                           | CDP 端口（1024–65535）                           |
| `WA_BROWSER_ORIGINS` | `zhihu.com,juejin.cn,okjike.com` | 逗号分隔；允许 `https://a.com/` / `*.a.com` 写法 |
| `WA_BROWSER_BIN`     | 自动探测                         | Chrome/Chromium/Edge 可执行文件                  |

---

## 8. 排障

| 现象                               | 先看                                            | 处置                                                       |
| ---------------------------------- | ----------------------------------------------- | ---------------------------------------------------------- |
| `browser_status` 返回 `ok:false`   | 提示里的启动命令                                | 端口被占 / 浏览器未起 / profile 目录不可写                 |
| 工具根本不在（Agent 说没有）       | `publish.browser_enabled`                       | 打开后用「恢复/新一轮」让工具面重建                        |
| 点击被拒 `requires_publish_switch` | `publish.browser_publish`                       | 打开后重试                                                 |
| 一直被要求确认                     | 参数是否与上次完全一致（selector/按钮文案/URL） | 用相同参数重调；或重新走一次确认                           |
| 填了但编辑器是空的                 | `filled` / `editor_text` 返回                   | 富文本编辑器可能需先点进编辑区；换 selector，或逐段 `type` |
| 出现验证码/登录墙                  | `needs_human`                                   | 在窗口里手动完成，再让 Agent 继续                          |

---

## 9. 回归与验证

- 套件：`scripts/rr_zx_20261127_1.ts`（内置假 CDP 服务，HTTP+WS）。
- 覆盖：白名单正反、发布词与时间戳、停手三类、三闸缺省关、主开关关整组移除、status/open/read/act 请求形状、
  发布闸、**逐次确认正/反/一次性**、填写模式与读回、修饰键、审计字段、设置页第二落点、工具注册、build pins。
- 真机冒烟：`scripts/smoke-browser-cdp.ts` —— 用**真 Chrome（headless）+ 真 CDP** 跑本地页面：
  普通 input、contenteditable、真鼠标点击、读回、按键、截图。
  ```bash
  apps/worker-ant-desktop/node_modules/.bin/tsx scripts/smoke-browser-cdp.ts
  ```
- 即刻首验/回归：`scripts/smoke-jike-publish.ts`（需人工登录；缺省只填不发送）
  ```bash
  apps/worker-ant-desktop/node_modules/.bin/tsx scripts/smoke-jike-publish.ts            # 填 + 读回核对
  apps/worker-ant-desktop/node_modules/.bin/tsx scripts/smoke-jike-publish.ts --apply    # 逐字复核后发送
  apps/worker-ant-desktop/node_modules/.bin/tsx scripts/smoke-jike-publish.ts --verify   # 只验证最新动态
  ```
- 全量：`pnpm rr:all`（需先 `pnpm dev:ans` 且 better-sqlite3 为 Node ABI）。

> 真机冒烟暴露并修掉一个真问题：contenteditable 读回文本里的换行是 `\n`，而期望侧曾压成空格再 `includes`
> ⇒ 把"已写入"误判为失败，回落 `execCommand` 又写一遍（重复）。现改为**两侧同一把尺**（空白归一后比较全文）。

---

## 10. 已知限制（诚实登记）

1. **已做一次即刻真实首验（2026-11-27）**：2B.1 文本逐字发布成功（`status=NORMAL`，`pictures=[]`）。
   实测选择器：创建动态 `button[aria-label="创建动态"]`；编辑器 `div[role="textbox"][contenteditable="true"]`；
   发送＝按钮文本「发送」（空内容时 disabled）。配图上传已补（见 §5.5）；**仍缺**：即刻「发日记」图片帖的端到端发布（文字步骤）、话题选择、多平台回归、视频。
2. 富文本编辑器（知乎/掘金）可能需要组合键或逐字输入；即刻网页端表单较简单，作为首验对象。
3. 端口/白名单仍用 env，没有 GUI 输入框。
4. 确认弹窗复用任务等待横幅，不是独立模态框。
5. 不保证平台不触发风控；遇验证即停，不做规避。
6. 关闭弹层已加 `close` 动作（Escape → 关闭/取消控件 → 需确认时只报告）；即刻实测 Escape 无效、`[aria-label="关闭"]` 有效。
7. 验收证据面已纳入 `[暂停与用户答复]` / `[本任务审计]`；闸门类任务不再依赖另写证据文件（rr 覆盖；B10 起 5/5 + 验证审计不再被「无产出」压降）。
