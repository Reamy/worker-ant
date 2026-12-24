# 浏览器代发（受控 CDP）— 设计与操作手册

> 轮次：`zx_20261127_1`（2026-11-27）。面向：使用「工蚁代发」的本人 / 维护引擎的开发者。
> 一句话：**工蚁只在你手动打开并已登录的独立浏览器里，按你逐次确认，点击/填写白名单站点；不读 Cookie/密码，不绕验证码。**

---

## 1. 能力边界

| 做                                                                                                                                            | 不做                                       |
| --------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------ |
| 连本机 `127.0.0.1:<port>` 的 Chrome（CDP）                                                                                                    | 连远端 CDP、扫端口、连非本机地址           |
| 操作独立 profile 的窗口（`data/browser-profile`）                                                                                             | 操作你的日常浏览器窗口                     |
| 读页面正文（含同源 iframe）、开页、截图、点击、填写、按键、滚动、等待                                                                         | 读 Cookie / localStorage / 密码 / 历史记录 |
| 白名单缺省：`zhihu.com` / `juejin.cn` / `okjike.com` / `toutiao.com` / `mp.weixin.qq.com` / `baijiahao.baidu.com`（**设置页可配**；env 兜底） | 任意站点、`file://`、`http://`             |
| 遇验证码/滑块/实名/登录墙立即停手                                                                                                             | 识别验证码、绕滑块、模拟指纹、批量注册     |
| 每次动作审计 + 发布前逐次确认                                                                                                                 | 无确认的自动发布                           |

---

## 2. 组成

```
core/browser/policy.ts   纯判据：端口/白名单、URL、发布词、停手标记（零依赖，rr 可直引）
core/browser/cdp.ts      最小 CDP 客户端：/json/version·list·new + WS + evaluate/navigate/screenshot/click/fill/key
core/tools/browser.ts    六个工具 + 三闸 + 白名单复核 + 停手 + 审计 + 逐次确认
```

工具：`browser_status` / `browser_launch` / `browser_open` / `browser_read` / `browser_screenshot` / `browser_act`。

- **zx_20261222_5 原语补齐**：`browser_act` 新增 `scroll`（window / selector 滚入视口）与 `wait`（等待毫秒或 selector/文本出现，有界 ≤30s）；`press` 新增 `PageDown/PageUp/ArrowDown/ArrowUp/Home/End/Space`；`browser_read` 可选 `selector` 读元素文本（同源 iframe 内亦可找）；`click/fill/upload/close/read` 支持同源 iframe（跨域跳过），`pageInfo` 正文含同源 iframe 文本。仍不接受任意 JS；动作前后复核白名单与停手线。

- **zx_20261222_6 输入安全 + iframe 选择器 + 字段快照**：`browser_read({fields:true})` 返回可见可交互元素快照（tag/id/class/placeholder/role/contenteditable/rect/所在 frame/唯一 selector）；`selector` 支持 `iframe#id >>> inner`（仅同源 iframe）；`fill` 输入前校验目标可见/可编辑且聚焦后 `activeElement` 属于目标，不可见（如 `textarea#title` 0 高度）直接拒且**不发送任何输入**；`type` 可选 `selector` 先聚焦目标，无 selector 时校验当前 active 可编辑；登录墙停手词补「使用账号登录 / 微信扫一扫 / 选择公众平台账号登录」。

- **zx_20261223_5 选择器命中语义（E8）**：`browser_read selector=…` 命中时回包为 `{ ok:true, found:true, tag, matches, text, text_length, blockers }`——`ok:true`/`found:true` 即元素存在；`<img>`/`<br>` 等无文本元素 `text` 为空但**仍算命中**，看 `matches`（全部同源文档命中数）而非 `text` 是否为空判断「有没有找到」；找不到仍返回 `{ error: "找不到元素：<selector>" }`。`iframe#id >>> inner` 形式 `matches` 为 1。
- **zx_20261223_5 媒体/多图/封面实测结论（E8，21:42/22:00 两轮）**：公众号正文图连续 `browser_act upload`（不传 selector）→ wait 2–3s → 用 `div.ProseMirror img` / `img[src*="mmbiz"]` 的 `matches` 核对（0→2→4 / 1→2）。公众号封面：先 `click text=拖拽或选择封面`（B7 自动滚入视口）→ 展开来源菜单「从正文选择 / 从图片库选择 / 微信扫码上传 / 一键生成封面」→ `click text=从正文选择` → 「选择图片」面板（正文图缩略图 + 下一步/取消）→ 选缩略图 → `click text=下一步` → `click text=确认` → 封面区出现「更换封面」/ `[class*="cover"] img` matches≥1；再 `click text=保存为草稿`（逐次确认）后历史版本新增手动保存。**无弹层时勿继续 upload**（不传 selector 命中正文图片 input，会把图插进正文）。百家号多图：点 `[class*="insertimage"]` 弹层 → `upload files:[…]`（弹层控件支持 multiple）→ 点确定；正文 iframe 可能是 `#ueditor_0` 或 `#ueditor_1`，以 `fields:true` 返回的 selector 为准。百家号封面：`click text=选择封面` 弹层 → upload → `click text=确定 (1)` → 封面区变「编辑 / 更换」即成功。头条号图文：工具栏 17 个无文本按钮中**第 12 个 = 图片**（B7 前点击无反应，B7 后正常弹出「添加图片」弹层 → `upload files:[…]` 多图 → 点确定，`.ProseMirror img` matches 4）；先传正文图后封面区出现「编辑替换」→ `click text=编辑替换` 打开封面抽屉 → 点 `text=上传图片` 后才出现 file input → upload → `click text=确定` → 封面替换成功（截图可见 hero-card 缩略图）。点击前已自动 scrollIntoView（见下条）。
- **zx_20261223_5 click 前自动滚入视口（B7/E8）**：`browser_act click` 在计算点击坐标前对目标元素调用 `scrollIntoView({ block:"center", inline:"nearest" })`（`text=` 与 CSS 两条路径）——页面下方/折叠区控件（如封面入口）此前坐标落在视口外，click 回 `ok` 却无效果；仍用真实鼠标事件派发，不改为 JS `el.click()`。
- **zx_20261223_3 富文本正文（M-05）**：`browser_act fill` 新增可选 `format: "markdown"`——受限 Markdown（`#`/`##`/`###` 标题、`-`/`*` 无序列表、`1.` 有序列表、`>` 引用、`**粗体**`、`` `行内代码` ``、`[文字](https://…)`）先**转义 HTML** 再按固定标签生成安全 HTML。
  **读回校验（zx_20261223_4 B4/E6）**：`fill` 写入后对同一 selector 重试读回 3 次（120ms 间隔）；仍不命中时读当前焦点（`activeElement`，递归同源 iframe）的文本作兜底（回包 `fill.read_via:"active"`）——只认刚聚焦的输入目标，不扫其它字段，避免 DOM 重排造成的假阴性也不放过写错字段。
  **zx_20261223_4 修正（E1/E2 实测后）**：插入先试固定脚本 `execCommand('insertHTML')`；若读回文本命中但 Markdown 要求的结构标签缺失，再试全选 + 合成 `ClipboardEvent('paste')`（`DataTransfer` 带 `text/html`+`text/plain`，ProseMirror 类编辑器走这条路）；`fill.rich:true` 仅在**文本命中且所需语义标签（h1–h3/strong/code/ul/ol/blockquote）都在 DOM** 时成立，否则 `rich:false` 并回 `tags_missing`，回包带 `strategy`（`inserthtml`/`paste`/`plain`）；两策略都写不进文本才降级纯文本。实测（2026-12-23）：百家号（UEditor）全格式保留；头条号 h1/strong/ul 保留、h2/code 变样式文本；公众号 ProseMirror 的 insertHTML 会把结构折叠成单段纯文本（此前误报 `rich:true`，本轮已改为如实体检）。校验/焦点/零副作用规则与普通 `fill` 相同。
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

**白名单桌面可配（zx_20261222_4）**：设置 → 高级设置 →「浏览器代发」组内新增「允许域名白名单」，保存到 `wa_settings['publish.browser_origins']`（逗号或换行分隔；`https://` / `*.` 自动归一；留空=使用缺省名单；非法项在界面列出且不保存）。优先级：**DB 设置（GUI）> 环境变量 `WA_BROWSER_ORIGINS` > 缺省名单**；`browser_*` 每次调用时读取，保存后即时生效。白名单仍只允许 https 与精确域名/子域后缀匹配，三闸、逐次确认、停手线不变。缺省已含头条号 / 微信公众号 / 百家号；真实编辑器（富文本/封面上传/扫码登录）需用户登录后按平台实测，遇验证码/实名/登录墙仍 `needs_human` 停手。

---

## 4. 逐次确认（发布前弹窗）

第 ③ 道开 **不等于** 可以连续发布。每一次发布类动作还要单独确认：

1. Agent 调 `browser_act`，元素文案命中发布词（或显式 `publish:true`）。
2. 引擎把任务置 `paused`，在任务详情「等待你的回复」横幅弹：
   - **允许这次发布**
   - **拒绝**
     问题里写明：平台 host、动作、按钮文案、页面 URL。
3. 你点「允许这次发布」→ 任务恢复。Agent 必须用**完全相同的参数**（同一 action/selector/targetId/publish）重调 `browser_act`；**不要改写 selector**（如把长 CSS 改成 `text=…`），改参数会因指纹变化再次暂停。
4. 引擎按**指纹**核对后才点：
   `sha256(taskId | action | url | selector | element_text | key)`
5. **一次确认只放行一次**：允许即删除 pending；再点同一按钮会重新弹确认。
6. 你点「拒绝」⇒ 不点、不重试；答非所问 ⇒ 本次确认作废，要求重新确认。
7. 确认有效期 **10 分钟**；超时或参数变化都作废。

> 实现载体：`context_json.browser_publish_pending` + `context_json.pause_response`；
> 不新增表、不新增 IPC，复用既有 `pauseForDecision` / 任务等待横幅。

**恢复时自动带入原被确认参数（zx_20261223_6）**：用户点「允许这次发布」后，`resume-ai-task` 会在恢复消息前自动注入 `[待回放]` 横幅——内容是从 `browser_publish_pending` 原样重建的 `browser_act({...})` 参数（action / selector / targetId / publish / key，逐字保留原 selector），并提示模型原样重放、不要先重读 fields 换 selector。用户点「拒绝」则注入「不要重试」提示。无 pending / 答复早于 pending / 回复未明确允许或拒绝 → 不注入。**指纹校验与放行判据不变**（仍须同参 + 用户允许才放行一次）。

### 4.1 受控正式发布口径（zx_20261223_3）

- 公众号操作卡里的「绝不点 发表/群发/发布」是 **2026-12-22 仅存草稿实测** 的口径，不是永久禁令。
- **正式对外发布**只在用户显式要求、且 `publish.browser_publish` 已打开时进行：保存 / 发布 / 发送 / 更新等按钮都会触发第 4 节逐次确认，用户点「允许这次发布」后必须用**完全相同的参数**重调 `browser_act`；群发类动作（如订阅号群发需管理员扫码）遇扫码/验证一律停手交用户。
- 通用步骤：`browser_read({fields:true})` 看字段与按钮 → `fill` 标题/正文（长文可用 `format:"markdown"` 插入受限 Markdown 富文本；`rich:false` 表示已降级纯文本）→ `browser_act upload` 图片（封面/多图先用 fields 找对应 `input[type=file]`）→ 保存草稿或发布 → 从页面/列表取永久链接 → `promotion_ledger append` 记账。
- 多平台入口：头条号 `mp.toutiao.com`、微信公众号 `mp.weixin.qq.com`、知乎 `zhihu.com`、掘金 `juejin.cn`、即刻 `web.okjike.com`、百家号 `baijiahao.baidu.com`。**已实测（2026-12-23）**：头条号（图文/微头条）、微信公众号（图文）、百家号（图文）的存草稿+正文+多图+封面；**知乎/掘金/即刻编辑器尚未实测**：先用 `fields:true` 的 selector，不写死；遇登录/验证码/滑块/实名/扫码立即 `needs_human` 停手，任何 `browser_*` 报错立即停手原样回报。
- **发布后指标回写**：`promotion_ledger` 用 `append` 记首次发布，后续每日读数用 `action=update` 按 id 或 url 回写指标（不重复 append）；数据巡检模板 `promotion_metrics` 负责读取各平台后台并回写。
- **点击命中测试（zx_20261224_1 B3）**：`browser_act click` 点击前用 `elementFromPoint` 校验目标中心点是否被其它元素遮挡；若被遮挡则不点击并返回 `{ ok:false, error:"点击目标被其它元素遮挡，本次未点击", covered_by }`。遇到先关闭/收起遮挡层（如展开的侧栏/浮层）或用可见入口再试，不把 `ok:true` 当业务生效。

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

| 项                             | 规则                                                                                                                                                                                                                                                                                                                                                  |
| ------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 允许根                         | `business-plan/materials/images/`（含子目录）与 `data/browser-uploads/`（含子目录）；**realpath 后判根**（防 `..` 与符号链接越界）                                                                                                                                                                                                                    |
| 扩展名                         | `png / jpg / jpeg / gif / webp`（大小写不敏感）                                                                                                                                                                                                                                                                                                       |
| 大小                           | ≤ **20 MiB**；超出直接拒，不试                                                                                                                                                                                                                                                                                                                        |
| 门禁                           | 需 `publish.browser_act`；**上传 ≠ 发布**——点「发送/发布」仍需 `publish.browser_publish` + 逐次确认                                                                                                                                                                                                                                                   |
| 参数                           | `{action:"upload", selector?:"input[type=file]", file:"相对工作目录或绝对路径"}` 或 `{action:"upload", files:["…","…"]}`（与 file 二选一，≤10 张）                                                                                                                                                                                                    |
| 缺省 selector（zx_20261223_4） | 未传 selector 时先列页面全部 `input[type=file]`（含同源 iframe）并**优先选接受图片的控件**（accept 空 / `*/*` / `image/*` / 图片扩展名）；若只发现明确非图片控件（如 `video/*`）⇒ 不盲传，返回 `ok:false` + `candidates`（index/accept）提示先打开图片上传入口或传 selector；回包带 `file_input_index` / `file_input_accept`                          |
| 多文件（zx_20261223_5）        | `upload` 用 `files:["路径1","路径2"]`（与 `file` 二选一，≤10 张）逐件走同根/扩展/≤20MiB 校验（任一件非法整批拒且不碰页面）；所选 `input[type=file]` 须带 `multiple`（缺省选择时看 `candidates[].multiple`），否则 `ok:false` 提示逐张上传；单文件旧回包字段不变，多文件回 `files_count` / `files`（basename 列表）/ `file_bytes_list` / `total_bytes` |
| 审计                           | `browser.act`，detail 带 `file_basename` / `file_bytes` / `upload_root` / `ok`（不记全路径）                                                                                                                                                                                                                                                          |
| 失败                           | 文件不存在/非文件/坏扩展/超大/越界 ⇒ 拒且不调用 CDP；页面提示「上传失败/文件过大/不支持格式」⇒ `ok:false`                                                                                                                                                                                                                                             |

公众号图片上传实测（2026-12-22）：可直接 `browser_act upload`（引擎找页面 `input[type=file]` 并设文件），无需先点菜单「图片 → 本地上传」；菜单文本 `text=本地上传` 可能不可点击，点不到时直接改用 upload。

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
4. 在弹出的窗口里**手动登录**目标平台（知乎 / 掘金 / 即刻 / 头条号 / 微信公众号 / 百家号；扫码或短信），登录后**不要关窗**。公众号后台是扫码登录，`detectBrowserBlocker` 会识别「扫码登录」并停手，需你在窗口里扫码。
5. （可选）在 设置 → 高级设置 → 浏览器代发 →「允许域名白名单」调整允许域名（留空=缺省）；保存后即时生效。
6. 需要代发时再打开 `publish.browser_publish`。Agent 点发布 → 你在任务横幅点「允许这次发布」。
7. 发完把 `publish.browser_publish` 关回（一次授权一次发布）。

环境变量（可选）：

| 变量                 | 缺省                  | 说明                                                                                                |
| -------------------- | --------------------- | --------------------------------------------------------------------------------------------------- |
| `WA_BROWSER_PORT`    | `9222`                | CDP 端口（1024–65535）                                                                              |
| `WA_BROWSER_ORIGINS` | 6 平台缺省域（见 §1） | 逗号分隔；允许 `https://a.com/` / `*.a.com` 写法；**GUI 设置 `publish.browser_origins` 优先于 env** |
| `WA_BROWSER_BIN`     | 自动探测              | Chrome/Chromium/Edge 可执行文件                                                                     |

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
