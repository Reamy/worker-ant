/**
 * zx_20260910_3 M3(G3 设置名实相符): **布尔型 setting 的唯一判据**。
 *
 * 病灶有两层，缺一不可修：
 * ① 判据分身——同一条「这个开关开着吗」的规则，主进程与渲染层共写了 33 处
 *    （M0 基线 E11 记「全仓 17 处」，实测漏了渲染层 16 处：只扫了 src/main 而冠以「全仓」之名）。
 *    同一规则写在两处就必然分家（本轮 G2 病根）；33 处里任何一处被单独改动，用户看到的界面
 *    与引擎行为就会不一致。
 * ② 真源只认字面 'false'——而 '0' 是这条判断**自己历史上**产生过的关闭写法：
 *    `deliverable.*` 一族在 zx_20260909_1 M5 实机复核修之前，写端落库的是 '0'/'1'，
 *    至今 `deliverable.show_acceptance` 库值仍是 '0'。于是用户点了「关」，界面照显——
 *    开关名 `show_acceptance` 与其实效脱钩（用户 2026-09-10 裁决：本意是 OFF，修成真 OFF）。
 *
 * 判据语义取「**只有明确说关，才算关**」：'false' 与 '0' 两种历史写法都认；其余一律按开。
 * 与旧判据 `(value ?? 'true') !== 'false'` 在缺省/脏值分支上**逐位等价**，仅把 '0' 由「开」纠正为「关」。
 *
 * 本模块**零依赖**（不引 electron / better-sqlite3 / node:*），故：
 * ① 可被受控回归直接跑真实现（同 pause-settlement / task-accounting 范式）；
 * ② 可被渲染层跨 root 引入——两侧消费**同一份代码**，而不是同一条规则的第二次实现。
 */

/**
 * 布尔 setting 判据。缺省（undefined/null/''/任意非 'false'/'0' 值）视为**开**。
 *
 * 刻意**不设** `defaultTrue` 形参：该形参在「!(v === 'false' || v === '0')」下不参与运算，
 * 是「有参数之名、无参数之实」——本身即本轮要治的病。现存消费的键一律「缺省即开」，
 * 缺省关的键族（ui_dnd / notify_quiet_mute_critical / sound_* / ui_system_notifications）
 * 属**另一条**判据（形如 === '1'），不并入本函数。
 */
export function boolSetting(value: string | undefined | null): boolean {
  return !(value === 'false' || value === '0');
}

/**
 * zx_20261108_1 B5：**缺省关**键族的三态解析——唯一一份。
 *
 * 历史写法有三种开（`'true'`/`'1'`/`'on'`）与三种关（`'false'`/`'0'`/`'off'`），
 * 其余（含空/脏值）如实返回 `'unknown'`，由调用方按该键缺省决定回落方向——
 * **不**在这里替调用方猜"没设置算开还是算关"。
 *
 * 此前渲染层与 main 各手写 `=== 'true' || === '1' || === 'on'`（至少三处），
 * 任一处漏一种写法，界面与引擎就会对同一个库值读出相反结论。
 */
export type TriState = 'true' | 'false' | 'unknown';

export function parseTriState(value: string | undefined | null): TriState {
  const v = String(value ?? '').trim().toLowerCase();
  if (v === 'true' || v === '1' || v === 'on') return 'true';
  if (v === 'false' || v === '0' || v === 'off') return 'false';
  return 'unknown';
}

/**
 * 受 boolSetting 判定的键白名单——**唯一一份**。迁移只能动这些键，故与判据同文件同源，
 * 防「判据一份、名单另一份」再次分家。
 *
 * 刻意**不含**：数值键（im.outbox_retry_min / im.long_running_progress_min /
 * memory.archive_retention_days —— '0' 对其是合法值）、缺省关键族（判据不同）。误改即制造新的名实不符。
 */
export const BOOL_SETTING_KEYS: readonly string[] = [
  // zx_20261124_1「准·常」：模型配置建议每日复盘（**缺省即开**；关 ⇒ 作业连取数都不取）。
  'model.advisor_on',
  // zx_20261115_4 M2「岗」：项目绑了 ≥2 个启用岗位时，IM 建单缺岗位先问一次（缺省开）。
  'position.ask_when_multiple',
  // zx_20261124_2「岗·单」：建单无岗位时按任务文本给**建议**（只读、不自动派岗；缺省开）。
  'position.suggest_on',
  // zx_20261125_1「岗·配」：拆解子任务时按文本自动配岗（高置信才配；缺省开，关即回旧行为）。
  'position.auto_match_on',
  // zx_20261127_10 DSP-1（Q2 裁定）：**是否采纳**高置信建议（缺省关，读口 `readBoolSettingDefaultOff`）。
  //   关 ⇒ 只写建议面（`position_suggested` / `position_match`），不写 `position_id`；开 ⇒ 与旧行为一致。
  'position.auto_apply_top',
  // zx_20261120_1 M5：跨机只读代码分析（缺省开；只对「研究类 + 项目有 origin」生效）。
  'node.remote_readonly_code',
  // zx_20261120_1 M7：上下文按效预算（**缺省关**，读口 `readBoolSettingDefaultOff`；进白名单只为设置页可点）。
  'context.roi_budget',
  // zx_20261201_3 C4-b（F11/O3）：任务完成回执走「在场路由 → 端回执 → 桌面兜底」。
  //   `presence.route` **缺省开**（只写回执/走路由，不改 `wa_notifications` 落账）；
  //   `presence.speak_desktop` **缺省关**（不改变“任务完成不自动念”的既有行为，显式开才念）。
  'presence.route',
  'presence.speak_desktop',
  // zx_20261201_3 C5（F12）：轻活可派给最近的端（**缺省关**，读口 `readBoolSettingDefaultOff`）。
  'end.dispatch',
  // zx_20261127_1「代」：浏览器代发三闸——**缺省全关**（读口 `readBoolSettingDefaultOff`；进白名单只为设置页可点）。
  //   ① enabled=只读/开页/截图；② act=点击/填写/按键；③ publish=发布/提交类动作。三道授权缺一不做。
  'publish.browser_enabled',
  'publish.browser_act',
  'publish.browser_publish',
  // zx_20261121_1 M6：项目经验段开工注入（**缺省即开**；≤120 token，从既有 400 预算内替换）。
  'project.experience_inject',
  // zx_20261121_2 M5：设备联动规则运行时（**缺省即开**；Team 档 + `device_control` 闸）。
  'device.automation_on',
  'deliverable.show_acceptance',
  'deliverable.acceptance_on_close',
  'deliverable.probe_disposition',
  'deliverable.primary_prefer_created',
  'engine.completion_gate_no_output',
  'engine.failed_with_reason',
  'engine.children_failed_pause',
  'engine.answer_provenance',
  'deliverable.per_doc_acceptance',
  'deliverable.first_write_v1',
  'deliverable.primary_auto',
  'deliverable.primary_marker',
  'deliverable.show_delivery_digest',
  'deliverable.digest_window_switch',
  'deliverable.task_achievement_summary',
  'deliverable.doc_drawer',
  'memory.outcome_exemplar',
  'memory.receipt_dedup',
  'memory.exemplar_effect_rank',
  'memory.consolidation_idle_skip',
  // zx_20261113_4 B1「成」（道德经·自知者明）：**项目画像首次自动成型**（**缺省即开**）。
  //   开 ⇒ 夜间巩固时，有事实且无画像的项目自动生成一份（确定性、零 LLM、≤200 token）；
  //   关 ⇒ 逐字回 `zx_20261027_3 M6b` 的「不新建，首次由用户点」旧行为（一键回退，非删代码）。
  //   ⚠ 只建「本项目自身事实压缩成的画像」；**外来领域包仍永不自动启用**（那是另一条纪律）。
  'profile_auto_bootstrap',
  // zx_20260930 M7-f：图式重构召回（缺省即开）。关 ⇒ 任务相关记忆回"纯逐字/语义"旧口径，
  //   供与巴特莱特那跳 A/B（两口径的差别只在该段的**条序**，成员集不动）。
  'memory.schema_recall',
  'im.completion_summary',
  'im.notify_to_creator',
  'im.notify_pause_needed',
  'im.busy_ack',
  'im.notice_single_source',
  // zx_20261223_1 S2「用户情绪 → 回执语气」：项目级最近反馈（7 天 TTL）→ 回执开场一句
  //   （**缺省开**，读口 `readBoolSetting`）。开 ⇒ 同项目最近一条反馈为 praise/rework 且 7 天内时，
  //   通知正文在结论行之后多一句情绪开场；关 ⇒ 逐字回现状（一键回退，非删代码）。
  //   只改开场语气，**不动状态词**（状态词仍由 `task-notice.ts` 现查 DB）。
  'im.notice_affect',
  'ui.presence_bar',
  'ui.presence_minimize',
  'ui.tray_presence_menu',
  'ui.stale_running_hint',
  'plan.link_at_create',
  // zx_20261115_3 M4「传」：**项目默认岗位**（缺省即开）。项目绑定里恰好 1 个启用岗位时，
  //   建单未点名岗位 ⇒ 默认指派它（回执明示，可改；用户显式选"不指派"不被覆盖）。
  //   关 ⇒ 逐字回"不选就不指派"的旧行为（一键回退，非删代码）。
  'position.default_from_project',
  // zx_20261023_5 批一（孙子·先为不可胜）：就绪排序的**关键路径优先**（**缺省即开**）。
  //   开 ⇒ 同优先级下依赖链更长的任务先启动；关 ⇒ 逐字回"priority DESC, created_at ASC"旧序。
  'sched.critical_path',
  // zx_20260915 M4/P0-6：暂停/偏离通知面 + 偏离判据的完整输入（两枚皆「缺省即开」）
  'notification.pause_and_deviation',
  'engine.deviation_full_input',
  // zx_20260915 M5/P0-7：shell 拒绝文案如实化 + 工具能力简报注入（缺省即开；关 ⇒ 回旧文案/不注入简报）
  'engine.shell_advice_honest',
  // zx_20260915 M6/P0-9：里程碑主体校验 + 板内幂等（缺省即开；关 ⇒ 回"一律登记、不查重"）
  'engine.milestone_subject_check',
  // zx_20260921 M6（D3）：planning 出口自动拆解（**缺省即开**——本轮主线就是"插头要插上"，
  //   默认关等于生产仍恒零拆解，D3 的"真库零产出"不被消除）。关 ⇒ 逐字回"只回一句请用 create_task"的旧行为。
  'engine.plan_auto_decompose',
  // zx_20261005 M21（K-11）：ANS 桌面端自动托管（**缺省即开**）。关 ⇒ 不代起本机 ANS（用户仍可显式 `ans:start`）。
  'ans_auto_start',
  // zx_20261012_2 批一（策略可配）：执行前策略闸总开关（**缺省即开**）。关 ⇒ 连失败数都不取，
  //   逐字回"无策略检查"的旧行为（一键回退，非删代码）。
  'engine.policy_check',
  // zx_20261013_1 批一（称器于事）：**能力硬需把关**开关（**缺省即开**）。开 ⇒ 最终在用的模型
  //   若缺本任务**硬需**能力（`vision`/`chat`/`function-calling`，真源 `CAPABILITY_DEMAND`）
  //   则**如实拒**（写 `[选型失败]` + 抛），不再让装配层 omit 图片把缺口掩盖过去；
  //   关 ⇒ 逐字回本批前的"只记不拦"旧行为（一键回退，非删代码）。
  'engine.model_capability_gate',
  // zx_20261022_3 批六（知行合一）：**严格备用**开关（**缺省关** = 保持 2026-10-02「可用性优先」裁定）。
  //   开 ⇒ 主模型探活未通过、换到的备用缺本任务**硬需**能力时**如实拒**（写 `[选型失败]` + 抛），
  //   不静默降级；关 ⇒ 照旧继续，但落一行用户可见的 `[降级选型]` 并经 IM 通道告知。
  //   ⚠ 读端**必须**用 `readBoolSettingDefaultOff`——`readBoolSetting`／`boolSetting` 的语义是
  //     「只有明确说关才算关」（缺省即开），拿它读本键会把"没设过"当成"已开启严格模式"。
  //   ⚠ 与 `engine.model_capability_gate` **不是同一把尺**：那个管「选型定稿后最终模型的硬需闸」，
  //     本键只管「探活失败后的**可用性备用**」这一格（该格此前按裁定豁免硬需闸）。
  'engine.capability_strict_fallback',
  // zx_20261014_4 批一（道德经·善闭无关楗而不可开）：**入站门**（外部 AI 终端接入本机）——**缺省关**。
  //   ⚠ 本键是全表**唯一**"缺省关"的一员：`boolSetting` 判据是"只有明确说关才算关"，缺省即开 ——
  //      故它**必须**在 `database.ts` **显式** `ensureSetting('node.external_inbound','false')` 才算真的默认关。
  //      漏了那一行，一台刚装的机器会把入站端口默认敞在局域网上（新病，非旧病）。
  //   仍列本表（而非另立一条判据）是取**同一把尺**：面板与引擎读的是同一个口，不制造第二套开关语义。
  //   反证断言在 `scripts/rr_zx_20261014_4.ts` G-1b（未 seed ⇒ readBoolSetting **为真** ⇒ 证 seed 不可省）。
  'node.external_inbound',
  // zx_20261029_2 M2（庄子·不预设）：**舒适意图的模型兜底**（**缺省即开**）。
  //   开 ⇒ 规则排不出、且房里确有"品类已识别 + 已过 K-6"的设备时，让模型补一份计划并再校验；
  //   关 ⇒ 逐字回"只走规则表"的旧行为（一键回退，非删代码）。仅当 ANS 可用时才可能真正调模型。
  'device.intent_model_fallback',
  // zx_20261029_3 M5（维特根斯坦·语言游戏）：**多段命令逐段校验**（**缺省即开**）。
  //   开 ⇒ `execute_command` 允许 `;`/`&&`/`||` 分段，但每一段都按同一套判据逐段检查
  //   （旧实现只看整串首 token ⇒ `cd /x && sudo …` 被判成"非 sudo"）；
  //   关 ⇒ 逐字回"分隔符一律拒"的旧行为（一键回退，非删代码）。
  'engine.shell_multi_segment',
  // zx_20261119_2 M6「序」：**同仓构建锁**（**缺省即开**）。
  //   开 ⇒ 全仓构建/清理（mvn clean|test|…、gradle clean|build、npm/pnpm/yarn build、tsc -b、
  //   rm -rf target|dist|node_modules）在执行前认领仓内 `.git/wa-build.lock`，有主即拒；
  //   关 ⇒ 逐字回旧行为（不互斥）。只拦"会翻锅"的命令，日常只读与单文件编译不触发。
  'engine.repo_build_lock',
  // zx_20261125_3 B5「限」：明确单文件只读不计探索配额（缺省开；关回旧行为）。
  'engine.explore_quota_file_reads',
  // zx_20261205_2 A5「账」：真实累计 token/费用（**缺省开**；关 = 回旧差分口径，只作应急回滚）。
  'engine.usage_accounting_v2',
  // zx_20261205_2 A5「衡」：预算/费用闸按真实累计判（**缺省关**，读口 `readBoolSettingDefaultOff`）。
  //   关 ⇒ 闸仍按旧口径，真实比例只上屏 + 收口 WARN；先影子观察、确认预算后再开。
  'engine.token_gate_on_real_usage',
  // zx_20261205_3 A3：预算触发时给一步 finalize-only 收尾（缺省开；关 = 立即暂停旧行为）。
  'engine.budget_grace_finalize',
  // zx_20261205_3 D4：规划父任务的父题面未落点 ⇒ 不直接完成，须先补写/确认（缺省开）。
  'engine.parent_prompt_gate',
  // zx_20261205_4 B2/C1：分段检查点（缺省关；到阈值先收口，不一次跑满 max_steps）。
  'engine.segment_checkpoint',
  // zx_20261219_4 S5：步数节奏提示（**缺省开**，读口 `readBoolSetting`；显式 false 可关；只提示不改上限不暂停）。
  'engine.step_pace_advice',
  // zx_20261222_2 S1：执行期同因拒绝熔断与出路提示（**缺省开**，读口 `readBoolSetting`；显式 false 可关；
  //   只提示不改白名单/评分/步数上限/续额策略，`exploration_limit` 不入表）。
  'engine.denial_advice',
  // zx_20261223_1 S1「等待可见与轻提醒」：待答提醒的两档首档（**缺省开**，读口 `readBoolSetting`）。
  //   开 ⇒ 等满 30 分钟先轻声提醒一次（`wa_notifications`），4 小时二档沿用旧文案；
  //   关 ⇒ 逐字回 4 小时单档旧行为（一键回退，非删代码）。只发通知、不自动恢复任何等待中的任务。
  'engine.await_remind_early',
  // zx_20261223_1 S3「追问质量门」：`ask_user` 的追问质量闸（**缺省开**，读口 `readBoolSetting`）。
  //   开 ⇒ 追问必带建议（trim ≥4 字）、选项 ≤4（归一化后）、同一次等待内不重复问同一问题；
  //     不通过即以工具结果回给模型，**不暂停、不写 awaiting_input**（通过才落指纹再照旧暂停）。
  //   关 ⇒ 全部放行，逐字回现状（一键回退，非删代码）。
  'engine.ask_gate',
  // zx_20261220_2 S1：项目技能按任务相关性召回（**缺省开**，读口 `readBoolSetting`；显式 false 回退旧「名字列表」）。
  'engine.skill_recall',
  // zx_20261220_2 S5：用户偏好/习惯持续学习（**缺省开**，读口 `readBoolSetting`；只产 pending 候选、不直接生效）。
  'preferences.auto_learn',
  // zx_20261029_3 M3（道德经·功成身退）：**退出时带走本进程登记过的后台进程组**（**缺省即开**）。
  //   开 ⇒ `stopCore()` 在关库前 SIGTERM→2s→SIGKILL 带走账上仍活的组（shell 秒退、孙进程常驻那类）；
  //   关 ⇒ 一个进程都不碰（让常驻服务在桌面退出后继续跑的用户用这个口）。
  //   ⚠ 只作用于**登记表内**的组——外部进程与开关无关，任何情况下都不会被误杀。
  'engine.kill_background_on_exit',
  // zx_20261125_2 B2「等」：长命令后台作业 + 让出/恢复（**缺省关**；读口 `readBoolSettingDefaultOff`）。
  'engine.background_wait_on',
  // zx_20261128_2 B3b：模型候选改进方案作业（**缺省关**，读口 `readBoolSettingDefaultOff`）。
  //   开 ⇒ 每 24h 让辅助模型基于已发生事实产 ≤3 条候选改进（只落 pending，人工闸不变）。
  'engine.self_evolve_propose_on',
  // zx_20261128_2 B3c：提案应用后的回归门（**缺省关**，读口 `readBoolSettingDefaultOff`）。
  //   开 ⇒ approve 且 applied 后跑 payload.verify_cmds（只认 scripts/rr_*.ts），失败即回滚。
  'engine.self_evolve_verify_on',
  // zx_20261204_4 S5：影响复盘判 `worse` 时自动**隔离**已生效提案（**缺省开**）。
  //   关 ⇒ 只出复盘结论与「建议回滚」，一切状态变更都等人点。隔离可解除，回滚仍只由人点。
  'engine.self_evolve_quarantine_on',
  // zx_20261222_3 B4（M-15）：待决提案预验证作业（**缺省开**；读口 readBoolSetting）。
  //   开 ⇒ 每 24h 串行最多 3 条 pending(holds) 跑既有 rr 并把结果追加 apply_result（不改状态）；
  //   关 ⇒ 作业入口直接返回、不跑任何 rr（同 engine.self_evolve_*_on 范式的停用口）。
  'engine.self_evolve_preverify_on',
  // zx_20261222_3 B4（M-15）：生效提案到期复盘作业（**缺省开**；读口 readBoolSetting）。
  //   开 ⇒ 每 24h 对已满 7 天的 applied/unverified 追加 `[复盘 …]` 段、负向只发候选事件；关 ⇒ 不跑。
  'engine.self_evolve_impact_review_on',
  // zx_20261204_9 S8「界」：任务级写作用域**强制**开关（**缺省关**，读口 `readBoolSettingDefaultOff`）。
  //   关 ⇒ shell 侧写形命令只记 `scope_shadow` 证据、不拒绝（影子期）；开 ⇒ 仅读/仅方案任务的
  //   写形 shell 命令被拒。`write_file`/`edit_file` 的写口本身对显式 scope 恒拒，不受本键影响。
  //   ⚠ 读端**必须**用 `readBoolSettingDefaultOff`——`boolSetting` 缺省即开会把影子期直接变成强制。
  'engine.task_scope_enforce',
  // zx_20261204_9 S2「证」：运行证据去重折叠**展示**开关（**缺省即开**）。
  //   关 ⇒ 运行证据面板按原始行逐条显示；**不删任何历史证据、不改 `run:<id>`**（只影响展示层）。
  'engine.runtime_evidence_collapse',
  // zx_20261204_8 S6「简·留」：被压缩/被裁掉的**原文副本**落本机 SQLite 的开关（**缺省即开**）。
  //   关 ⇒ 不再落盘（装配时不给句柄、提示文案与旧口径一字不差）；**表与既有副本保留不删**——
  //   停用是"以后不记"，不是"把账烧了"。只有这条是整体停用口；64 MiB 是硬上限，不可关闭。
  'context.payload_store',
  // zx_20261217_4 S1「可达」：节点私网可达地址随心跳共享（**缺省关**，读口 `readBoolSettingDefaultOff`）。
  //   关（缺省）⇒ 心跳 payload **不带** `reachable` 键（默认不共享；ANS 台账 reach_addr 清回 NULL）；
  //   开 ⇒ 才带本机私网 IPv4 + 入站门实际监听端口（只私网、不进能力卡与门牌）。
  //   ⚠ 读端**必须**用 `readBoolSettingDefaultOff`——`boolSetting` 缺省即开会把"没设过"读成"已共享"。
  'node.reachability_share',
  // zx_20261217_2 S4「度」：评价标准卡接入执行链（**缺省关**，读口 `readBoolSettingDefaultOff`）。
  //   关（缺省/影子模式）⇒ 只把标准卡记录落账 `context_json.quality_rubric`，**既有 0–100 分与
  //   CAP0–CAP3 压降逐字不变**；开 ⇒ 以 rubric 总分替换基础分，压降逻辑原样后置。
  //   ⚠ 读端**必须**用 `readBoolSettingDefaultOff`——`boolSetting` 缺省即开，会把影子期直接变成硬闸。
  'engine.quality_rubric',
];

/** 仅需 prepare().run()/.get()/.all() 的最小库接口——使本模块可脱 better-sqlite3，在受控回归里跑真逻辑 */
export interface BoolSettingDb {
  prepare(sql: string): {
    run(...args: unknown[]): unknown;
    get(...args: unknown[]): unknown;
    all(...args: unknown[]): unknown[];
  };
}

/**
 * 读一条布尔 setting 的当前值（缺省即开）。取数这一半与上面的判据同源同文件，
 * 使调用点不必各自手抄 `SELECT value FROM wa_settings WHERE key = ?` + `!== 'false'`；
 * 读失败按"开"（与缺省同向，不因读不到就静默关掉一条引擎行为）。
 */
export function readBoolSetting(db: BoolSettingDb, key: string): boolean {
  try {
    const row = db.prepare('SELECT value FROM wa_settings WHERE key = ?').get(key) as { value?: string } | undefined;
    return boolSetting(row?.value);
  } catch { return true; }
}

/**
 * 读一条「**缺省关**」布尔 setting：只有明确说开（'true'/'1'/'on'）才算开。
 *
 * 为什么另立一条而不给 `readBoolSetting` 加 `defaultTrue` 形参：形参会把「判据」这一层再次分家
 * （上面 `boolSetting` 的注释已记：有参数之名、无参数之实的形参正是 G3 要治的病）。两条判据
 * 各有明确的语义名，读调用点即知缺省是本还是末。
 *
 * 三写法全收（'1'/on 是本仓其它缺省关键族的既有写法，见 device-mqtt / device-homeassistant），
 * 使本函数对历史写法不挑食；读失败按「关」（与缺省同向，严格模式不会被读失败悄悄点开）。
 */
export function readBoolSettingDefaultOff(db: BoolSettingDb, key: string): boolean {
  try {
    const row = db.prepare('SELECT value FROM wa_settings WHERE key = ?').get(key) as { value?: string } | undefined;
    return parseTriState(row?.value) === 'true';
  } catch { return false; }
}

/**
 * zx_20261208_5 S2-1：读一条 setting 的**原始串**（`null` = 没这行 / 读失败 / 非串）。
 *
 * 为什么需要它：布尔判据 `parseTriState` 把 `'off'` 与 `'0'` 都归为 `'false'`——二态开关足够，
 * **三态不够**：这两写法在布尔判据下同形，却语义相反（`off` = 不算不裁，`0` = 算但不裁）。
 * 故三态读口须拿到原始写法自己映射；取数仍收在本文件（settings 读取一处真源），
 * 调用方**不得**手抄 `SELECT value FROM wa_settings`。
 */
export function readSettingRaw(db: BoolSettingDb, key: string): string | null {
  try {
    const row = db.prepare('SELECT value FROM wa_settings WHERE key = ?').get(key) as { value?: string } | undefined;
    return typeof row?.value === 'string' ? row.value : null;
  } catch { return null; }
}

/**
 * G3 库值规范化（随启动一次性迁移，标记 `migration.bool_setting_normalize` 守护）：
 * 把白名单键的 `'0'→'false'` / `'1'→'true'` 做**同义改写**（不改语义，只改写法），
 * 使库值与判据的口径一致——此后 DB 里「关」只有一种写法。
 *
 * 为什么只改写法而非直接改语义：'1' 在 boolSetting 下本就判为开，改写为 'true' 仍是开（零行为变化）；
 * '0' 在 boolSetting 下判为关，改写为 'false' 仍是关（零行为变化）。故本迁移**在判据口径下是恒等的**，
 * 它的作用是让「库值」与「判据」不再有两套说法，而不是替用户改设置。
 *
 * 真库实证（M0）：白名单内唯一非规范值即 deliverable.show_acceptance='0'，故首发生效行数预期 = 1。
 */
export function normalizeBooleanSettingValues(db: BoolSettingDb, marker = 'migration.bool_setting_normalize'): number {
  try {
    const done = db.prepare('SELECT 1 FROM wa_settings WHERE key = ?').get(marker);
    if (done) return 0;
    let changed = 0;
    for (const key of BOOL_SETTING_KEYS) {
      const row = db.prepare('SELECT value FROM wa_settings WHERE key = ?').get(key) as { value?: string } | undefined;
      if (!row) continue;
      if (row.value === '0' || row.value === '1') {
        db.prepare('UPDATE wa_settings SET value = ? WHERE key = ?').run(row.value === '0' ? 'false' : 'true', key);
        changed++;
      }
    }
    db.prepare('INSERT OR IGNORE INTO wa_settings (key, value) VALUES (?, ?)').run(marker, 'done');
    return changed;
  } catch { return 0; /* 规范化失败不阻断启动 */ }
}
