/**
 * zx_20261208_1 S1「一屏一事」：设置页的**选项词表**（原住 `SettingsPage.tsx` 模块顶部，S1 原样搬出）。
 *
 * 为什么搬出来：分区拆成 `components/settings/*` 后，多个分区组件都要读同一张表
 * （成果展示 / IM 通知 / 主题 / 高级区）。留在页面里就得「页面 import 分区、分区又 import 页面」，
 * 那是循环依赖；而各自抄一份又是**第二份词表**（P8 易简：同一事实只允许一个真源）。
 * 故词表下沉到本文件：页面与六个分区组件**都从这里引**。
 *
 * 本次搬迁**只搬家不改字**：键名、中文名、说明句、白名单派生逻辑逐字保留
 * （`rr_zx_20261107_1_settings` 等历史守护脚本盯的正是这些字面量）。
 */
import { BOOL_SETTING_KEYS } from '../../../src/main/core/settings-bool.js';
import type { ThemeChoice } from './theme';

/** 成果展示开关组：`deliverable.*`（此前无 GUI 只能 DB 直改，本组让其真实可点）。 */
export const DELIV_OPTS: Array<{ key: string; label: string; desc: string; mainConsumed?: boolean }> = [
  { key: 'show_delivery_digest', label: '本阶段成果交付单', desc: '项目详情顶部成果交付单卡（里程碑/主要成果/已验收/高质）。' },
  { key: 'digest_window_switch', label: '交付单时间窗切换', desc: '交付单 全部/近30/近7 切换条（false=回 all-time）。' },
  { key: 'primary_marker', label: '★主要成果标记', desc: '产出物页/抽屉/交付单的 ★ 置主与展示。' },
  { key: 'primary_auto', label: 'finalize 自动置 primary', desc: '验收全过后自动把最新 doc 置主要成果（人工仍可撤）。主进程消费，下一任务收口生效。', mainConsumed: true },
  { key: 'show_acceptance', label: '验收徽标(✓已验收)', desc: '产出物列表/交付单/抽屉的验收证据透出；false 时两入口(list/digest/preview)一致隐藏。' },
  { key: 'per_doc_acceptance', label: '验收按产出物逐条显示', desc: '同一任务多 doc 各显各的 ✓（验收后才补的 doc 不显）；关=回落整任务扇出。主进程消费，下一收口生效。', mainConsumed: true },
  { key: 'task_achievement_summary', label: '任务列表成果摘要', desc: '任务列表行「成果N·✓验收p/t·★主」chip。' },
  { key: 'doc_drawer', label: '就地成果详情抽屉', desc: '交付单/最近产出物/任务详情/命令面板点 doc 就地展开版本流·验收·溯源。' },
];

/** IM 通知开关组：`im.*`（此前无 GUI 只能 DB 直改）。 */
export const IM_OPTS: Array<{ key: string; label: string; desc: string }> = [
  { key: 'notify_to_creator', label: '关键通知只发给任务创建人', desc: '完成/失败通知投给任务创建人（无 IM 来源的任务回落最近 1:1 私聊）。关=回落旧「全渠道广播」（多渠道部署会把通知发给非创建人）。' },
  { key: 'notify_pause_needed', label: '需人工介入暂停时通知', desc: 'agent 判定需人介入的暂停（硬暂停/无进展/内容不充分/partial 悬置）推 ⚠️ 给创建人；用户主动暂停（GUI/托盘）不推。' },
];

/** 主题三选一（默认跟随系统；只影响本机界面，不改任何配置与数据）。 */
export const THEME_OPTIONS: Array<{ value: ThemeChoice; label: string; desc: string }> = [
  { value: 'system', label: '跟随系统', desc: '随系统的浅色/深色设置自动切换' },
  { value: 'light', label: '浅色', desc: '墨与纸（浅）' },
  { value: 'dark', label: '深色', desc: '夜·度（暗）' },
];

/**
 * 布尔开关三张名单，与 main `BOOL_SETTING_KEYS` 同一把尺：
 *   ① EXPOSED：本页有专属开关行（每行有自己的标题与说明，用户点得到）；
 *   ② ELSEWHERE：在他页有专属入口（设备页 / 协同页）——此处**不再摆第二个开关**；
 *   ③ ADVANCED：其余全部，收进「高级设置」区（键名 + 中文名 + 开关，一个不少）。
 * 三者并集必须**恰等于**白名单——不满足即意味着新增了一个无处可点的开关。
 */
export const EXPOSED_BOOL_KEYS: readonly string[] = [
  ...DELIV_OPTS.map((o) => `deliverable.${o.key}`),
  ...IM_OPTS.map((o) => `im.${o.key}`),
  'engine.policy_check',
  'sched.critical_path',
  'engine.model_capability_gate',
  'engine.capability_strict_fallback',
  // zx_20261217_2 S4：标准卡接入执行链（**缺省关**；关=影子模式只落账，开=rubric 总分替换基础分）。
  'engine.quality_rubric',
  // zx_20261217_4 S1「可达」：节点私网可达地址随心跳共享（**缺省关**；关 ⇒ 心跳不带地址，开 ⇒ 带）。
  'node.reachability_share',
  'engine.plan_auto_decompose',
  'engine.shell_multi_segment',
  'engine.kill_background_on_exit',
  // zx_20261113_4 B1「成」：项目画像首次自动成型（缺省即开；关 ⇒ 回「首次由用户点」旧行为）
  'profile_auto_bootstrap',
  // zx_20261115_4 M2「岗」：`position.default_from_project` 曾只列在本表里 ⇒ 被排除出高级区、
  //   却没有任何专属控件 ⇒ **用户点不到**。今同族两枚一并落到高级区「岗位」组，本表不再收录。
];

export const ELSEWHERE_BOOL_KEYS: readonly string[] = [
  'device.intent_model_fallback', // 设备页「意图模型兜底」
  'node.external_inbound', // 协同页「外部终端入站」——真起真停走 external:setInbound，不能只写库
];

export const ADVANCED_BOOL_KEYS: readonly string[] = BOOL_SETTING_KEYS.filter(
  (k) => !EXPOSED_BOOL_KEYS.includes(k) && !ELSEWHERE_BOOL_KEYS.includes(k),
);

/** 高级区里**缺省关**的键——读口必须与引擎同一把 `parseTriState`（不能用 `boolSetting`）。 */
export const ADVANCED_DEFAULT_OFF_KEYS = new Set([
  'context.roi_budget',
  'presence.speak_desktop', // 桌面口播缺省关
  'end.dispatch', // 端接活缺省关
  'engine.background_wait_on',
  'publish.browser_enabled', // 浏览器代发三闸缺省全关
  'publish.browser_act',
  'publish.browser_publish',
  'engine.self_evolve_propose_on', // RSI 候选与回归门缺省关
  'engine.self_evolve_verify_on',
  'engine.task_scope_enforce', // 任务级写作用域强制缺省关（影子期）
  'engine.token_gate_on_real_usage', // 真实累计闸缺省关
  'engine.segment_checkpoint', // 分段检查点缺省关
]);

export const ADVANCED_GROUPS: Array<{ label: string; prefix: string }> = [
  { label: '交付与展示', prefix: 'deliverable.' },
  { label: '引擎行为', prefix: 'engine.' },
  { label: '记忆', prefix: 'memory.' },
  { label: 'IM 通知', prefix: 'im.' },
  { label: '岗位', prefix: 'position.' },
  { label: '项目经验', prefix: 'project.' },
  { label: '浏览器代发', prefix: 'publish.' },
  { label: '在场与回执', prefix: 'presence.' },
  { label: '端接活', prefix: 'end.' },
  { label: '界面与常驻', prefix: 'ui.' },
  { label: '其它', prefix: '' },
];

export const advancedGroupOf = (key: string): string =>
  ADVANCED_GROUPS.find((g) => !!g.prefix && key.startsWith(g.prefix))?.label ?? '其它';

/** 高级区布尔键的中文名——用户可见文案落在 renderer（词表第二落点）；缺名即由断言弄红。 */
export const ADVANCED_BOOL_LABELS: Record<string, string> = {
  'publish.browser_enabled': '浏览器代发：允许读取/打开页面（缺省关）',
  'publish.browser_act': '浏览器代发：允许点击/填写（缺省关）',
  'publish.browser_publish': '浏览器代发：允许点发布/提交（缺省关；只在你要我代发时打开）',
  'model.advisor_on': '模型配置建议每日复盘（缺省开）',
  'position.default_from_project': '项目只有唯一岗位时建单默认指派它',
  'position.ask_when_multiple': '项目有多个岗位时，IM 建单先问一次派给谁',
  'position.suggest_on': '建单无岗位时按任务内容推荐岗位（只建议，不自动指派）',
  'position.auto_match_on': '拆解子任务时按内容自动匹配岗位（高置信才配，缺省开）',
  'position.auto_apply_top': '直接把高置信的岗位建议写进任务（缺省关：只给建议、不改世界）',
  'project.experience_inject': '项目经验开工注入（≤120 token，缺省开）',
  'device.automation_on': '设备联动规则运行时（缺省开，团队版）',
  'presence.route': '任务完成回执走在场路由（端优先 → 桌面兜底；缺省开）',
  'presence.speak_desktop': '任务完成时在桌面念一句（缺省关；开才出声）',
  'end.dispatch': '把「记一下/查一下/确认一下」派给最近的端（缺省关；60s 不接即回落桌面）',
  'deliverable.acceptance_on_close': '收口时自动验收',
  'deliverable.probe_disposition': '探针文件处置',
  'deliverable.primary_prefer_created': '优先「已创建」置主',
  'deliverable.first_write_v1': '首次写入 v1 口径',
  'engine.completion_gate_no_output': '无产出不得算完成',
  'engine.failed_with_reason': '失败必须带原因',
  'engine.children_failed_pause': '子任务失败即暂停',
  'engine.answer_provenance': '回答标注出处',
  'engine.deviation_full_input': '偏离判据完整输入',
  'engine.shell_advice_honest': 'Shell 拒绝文案如实化',
  'engine.milestone_subject_check': '里程碑主体校验',
  'engine.background_wait_on': '长命令后台等待（缺省关；开后可后台跑测试并让出本轮）',
  'engine.self_evolve_propose_on': '模型候选改进方案（缺省关；开后每 24h 只产待批提案，不自动应用）',
  'engine.self_evolve_verify_on': '提案应用后跑回归门（缺省关；只跑 scripts/rr_*.ts，失败即回滚）',
  'engine.self_evolve_quarantine_on': '影响复盘判坏时自动隔离（缺省开；只停效、可解除，回滚仍由人点）',
  'engine.self_evolve_preverify_on': '待决提案预验证（缺省开；每 24h 最多 3 条待批提案跑既有 rr 并留痕，不改状态、不自动应用）',
  'engine.self_evolve_impact_review_on': '生效提案到期复盘（缺省开；满 7 天追加复盘段，负向只发降权候选、仍由人拍板）',
  'engine.usage_accounting_v2': '真实累计 token/费用（缺省开；关 = 回旧差分口径，仅应急回滚）',
  'engine.token_gate_on_real_usage': '预算/费用闸按真实累计判（缺省关；先影子观察，确认预算后再开）',
  'engine.budget_grace_finalize': '预算触发时给一步只许产出/finalize 的收尾（缺省开；关 = 立即暂停）',
  'engine.parent_prompt_gate': '规划父任务的父题面未落点 ⇒ 先补写/确认再完成（缺省开；关 = 只 WARN）',
  'engine.segment_checkpoint': '分段检查点：普通任务 60% 步/50% token、规划 20 步/2M 时收窄工具并提示收口（缺省关）',
  'engine.step_pace_advice': '步数节奏提示：按开工估算 1.0×/1.5× 各提醒一次「优先收口」（缺省开；只提示、不改上限、不暂停）',
  'engine.denial_advice': '执行期拒绝出路提示：同一类拒绝撞墙到阈值时每类每 run 只提示一次该类的出路（缺省开；只提示，不改白名单/评分/步数上限）',
  'engine.await_remind_early': '待答轻提醒：等满 30 分钟先提醒一次「有一条在等你」（缺省开；4 小时二档沿用旧文案；关 = 只留 4 小时档）',
  'engine.ask_gate': '追问质量门：ask_user 必带建议（≥4 字）、选项最多 4 个、同一问题未答复前不重复问；不合规只回执给模型、不暂停（缺省开；关 = 全部放行）',
  'engine.skill_recall': '项目技能按任务相关性召回：只注入匹配的 top-3（名称 + 一句用途），无匹配不注入（缺省开；关 = 回旧技能名列表）',
  'preferences.auto_learn': '用户偏好/习惯自动学习：每日从任务/习惯派生待确认候选（只产 pending，不直接生效；缺省开）',
  'engine.task_scope_enforce': '任务级写作用域强制（缺省关：只记影子；开后仅读/仅方案任务的写形命令被拒）',
  'engine.runtime_evidence_collapse': '运行证据去重折叠展示（缺省开；只影响展示，不删历史证据）',
  'memory.outcome_exemplar': '按结局取范式',
  'memory.receipt_dedup': '回执去重',
  'memory.exemplar_effect_rank': '范式按实效排序',
  'memory.consolidation_idle_skip': '空闲跳过巩固',
  'memory.schema_recall': '图式重构召回',
  'im.completion_summary': '完成摘要',
  'im.busy_ack': '忙时回执',
  'im.notice_single_source': '通知单一来源',
  'im.notice_affect': '通知情绪开场：项目最近反馈是打回/认可（7 天内）时，回执多一句开场话（缺省开；只改语气，不改状态词）',
  'ui.presence_bar': '常驻状态条',
  'ui.presence_minimize': '状态条最小化',
  'ui.tray_presence_menu': '托盘状态菜单',
  'ui.stale_running_hint': '卡死任务提示',
  'plan.link_at_create': '新建任务时可关联方案',
  'notification.pause_and_deviation': '暂停/偏离通知',
  ans_auto_start: '自动托管本机 ANS',
  'engine.repo_build_lock': '同仓构建互斥（只锁全仓 clean/build）',
  'engine.explore_quota_file_reads': '明确单文件只读不计探索配额（缺省开；目录枚举仍计）',
  'context.roi_budget': '上下文按效预算（仅负收益来源降上限；缺省影子）',
  'context.payload_store': '被压缩的原文副本落本机（缺省开；关＝以后不再记，已存副本保留不删）',
  'node.remote_readonly_code': '跨机只读代码分析（研究类 + 项目有 origin）',
};

/** 高级区在**搜索**里的入口词（搜「高级/布尔/白名单」能把它找出来）。 */
export const ADVANCED_KEYWORDS = '高级设置 开关 布尔 白名单';
