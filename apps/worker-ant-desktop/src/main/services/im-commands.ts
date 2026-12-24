/**
 * zx_20260924_1 M1（柏拉图·各司其职 / 维特根斯坦·意义即使用）:
 * **一条内置 IM 指令 = 名字 + 示例文案 + 匹配谓词**，三者**同一处**。
 *
 * 病根（方案 §1.1 F1）：帮助文案（`im-router.ts` 的 `handleHelp`）是**手写**的一串「示例」，
 * 而真正决定消息走哪条路的是另一个文件里的四个正则 + `handleRememberPreference` 的偏好正则 +
 * `core/im/options.ts` 的审批词——**两份手抄，必然漂移**。实测到的漂移：帮助写「记住：…」，
 * 而偏好谓词六条里**一条都不认**它 ⇒ 用户照帮助输入「记住：每周五出周报」，
 * 落进的是**建任务路**（得到的是「已创建任务」）。这是本仓「说明书与机器各说各话」族的样本之一。
 *
 * 治法：文案与谓词同源——`BUILTIN_IM_COMMANDS` 是帮助那一栏的**唯一产出点**，
 * 也是**路由器谓词的唯一来源**（`im-router.ts` 从这里 import，不再自留一份正则）。
 * 受控回归（`scripts/rr_zx_20260924_1_b1.ts`）把**示例原文**喂真路由器，逐条验证"照帮助做真能成"。
 *
 * ── 为什么下面这三样**刻意不在表内**（混进来会改变语义）──
 *  1. `COMMAND_LIKE_REGEX`（仍在 `im-router.ts`）：它**不是一条指令**，是"这条消息**像**指令"
 *     的**过滤器**（命中它会被挡在 `handleAgentReply` 之外）。一张"用户可用的指令表"里
 *     列一个"被排除项"，名实不符。
 *  2. **纯编号选择**（`handleNumberSelection`，步骤-2）：它是**上下文相关**的应答——同一个「2」
 *     在"项目候选暂存"下选项目、在"审批选项"下选选项、其余情况下选暂停任务列表的第 2 个。
 *     它没有固定的"示例文案"可以写进帮助（写「回复编号」也说不清是哪个列表的编号）。
 *  3. `im_commands` 表驱动的**项目自配关键词**：真源在`wa_projects.context_json.im_commands`，
 *     由 `handleHelp` 的**第二段**（按项目分组）现场投影。它是**每个项目各自的资产**、
 *     随项目增删而变，收进内置表等于把动态数据抄进常量表。
 *
 * ⚠ 本模块**零 electron 依赖**（只 import `core/im/options.ts`），故受控回归可直跑真实现。
 */
import { matchApprovalReply } from '../core/im/options.js';
// zx_20261016_1 批三: 配对审批的**谓词真源**在 `external-terminals.ts`（`parsePairReply`），此处不另抄一份正则。
import { parsePairReply } from '../core/external-terminals.js';
// zx_20261101_1 M1「授」: IM 授权台的谓词真源在 `core/im/approval-inbox.ts`（`parseApprovalCommand`），此处不另抄正则。
import { parseApprovalCommand } from '../core/im/approval-inbox.js';
// zx_20261110_1 B1: 建单判定与 `core/im-intent.ts` 共用同一份词表（`classifyImText`）——
//   软研究词（分析/搜索/写…）单独出现**不授权建单**，不再由本表另立一套 `CREATE_REGEX`。
import { classifyImText } from '../core/im-intent-rules.js';
// zx_20261111_3「证」: 撤销触发词与路由器同一份（一处真源；帮助里的承诺必须真能执行）。
import { UNDO_COMMAND_RE } from '../core/im-echo.js';

// ====== 四个内置动词的谓词（**自 `im-router.ts` 逐字迁入**，语义一字未改）======

/** 启动/恢复类动词的**整句开头**（裸「开始」也算——它走"列编号"分支）。 */
export const START_REGEX = /^(开始|启动|执行|运行|run|start|resume)/i;
/** 查询类**子串**（不限于整句开头：是否算"纯查询"由 `core/im-intent-rules.ts` 的分类决定）。 */
export const QUERY_REGEX = /(查看|查询|进展|状态|情况|告诉|status|progress|list|show|get|帮助|help)/i;
/** 「帮助」的**认领式**：整句匹配，不吃带"帮助"的自由文本（zx_20260911_4 M3-1，零新增命令词）。 */
export const HELP_REGEX = /^(帮助|help)[!！。.?？\s]*$/i;
// zx_20261112_1 B3「答」: 暂停/继续的**整句开头**谓词（与 `START_REGEX` 同形，不认子串）。
//   冲突已核对：「继续/恢复」不在确认词表（`CONFIRM_RE`/`CANCEL_RE`）、`HELP_REGEX`、`START_REGEX` 内；
//   「取消」仍只属于确认问句的答复，本表**不抢**。
export const PAUSE_REGEX = /^(暂停|停下)/i;
export const RESUME_REGEX = /^(继续|恢复)/i;

/**
 * 「暂停/继续 + 任务名」→ `{ action, query }`；不是这两个动词 → `null`。
 * 任务名部分去掉引导标点、引号与 `@项目` mention（项目归属由路由层另判，不在名字里猜）。
 */
/**
 * zx_20261112_2 B2：**非句首**的暂停/继续（「把刚才那个任务暂停」「那个任务继续」）。
 *
 * 病根：旧判据只锚句首 ⇒ 这类句子既不命中暂停/继续，也不在指令样表里 ⇒ 落进 `handleAgentReply`
 *   当成"用户回复"写进在途任务并**重启执行**——一句暂停变成一次重启。
 *
 * 保守取法：只认两种明确形状——`把/将 … 暂停|继续`，或`…任务/它 暂停|继续`。
 *   单纯的「继续」仍归确认/回复链（执行中的任务可能真在等用户说"继续"）。
 */
const EMBEDDED_PAUSE_BY_RE = /^(?:请|麻烦)?(?:把|将)\s*(.{1,24}?)\s*(?:暂停|停下|停下来|停一下)$/;
const EMBEDDED_RESUME_BY_RE = /^(?:请|麻烦)?(?:把|将)\s*(.{1,24}?)\s*(?:继续|恢复)(?:执行|跑|做|工作)?$/;
const EMBEDDED_PAUSE_TASK_RE = /^(.{1,24}?(?:任务|它))\s*(?:暂停|停下|停下来|停一下)$/;
const EMBEDDED_RESUME_TASK_RE = /^(.{1,24}?(?:任务|它))\s*(?:继续|恢复)(?:执行|跑|做|工作)?$/;

/** 任务名清洗：去掉引导词/引号/`@项目`/指代词与"任务"后缀；清成空串 = 让用户按编号选。 */
function cleanTaskQuery(rest: string): string {
  return rest
    .replace(/^[\s：:，,、+]+/, '')
    .replace(/[""“”「『」』]/g, '')
    .replace(/@[^\s@，。,\.！!？?：:；;、]+/g, '')
    .replace(/^(?:刚才|刚刚|那个|这个|该|上面的?|前面的?)+/, '')
    .replace(/^任务[：:，,\s]*/, '')
    .replace(/(?:这个|那个)?任务$/, '')
    .replace(/^[\s：:，,、+]+|[\s。！!？?]+$/g, '')
    .trim();
}

export function parseTaskPauseResume(msgText: string): { action: 'pause' | 'resume'; query: string } | null {
  let action: 'pause' | 'resume' | null = null;
  let rest = '';
  if (PAUSE_REGEX.test(msgText)) { action = 'pause'; rest = msgText.replace(PAUSE_REGEX, ''); }
  else if (RESUME_REGEX.test(msgText)) { action = 'resume'; rest = msgText.replace(RESUME_REGEX, ''); }
  if (!action) {
    const text = msgText.trim();
    const byPause = EMBEDDED_PAUSE_BY_RE.exec(text) ?? EMBEDDED_PAUSE_TASK_RE.exec(text);
    if (byPause) { action = 'pause'; rest = byPause[1] ?? ''; }
    else {
      const byResume = EMBEDDED_RESUME_BY_RE.exec(text) ?? EMBEDDED_RESUME_TASK_RE.exec(text);
      if (byResume) { action = 'resume'; rest = byResume[1] ?? ''; }
    }
  }
  if (!action) return null;
  return { action, query: cleanTaskQuery(rest) };
}
// 建任务判定（zx_20261110_1 B1）：已收进 `core/im-intent-rules.ts` 的 `classifyImText`，
//   本文件不再保留第二套 `CREATE_REGEX`——帮助表的「创建任务」行与路由器共用同一份词表。

// ====== zx_20261220_3 S6：任务查看 / 待审批 / 重放 / 审批 谓词（唯一真源）======

/** 「查看任务+任务名/短码」——把查询下钻到具体任务（不是全局计数）。 */
export const VIEW_TASK_REGEX = /^(?:查看任务|任务详情|查任务)(?:[:：\s+]+)(.+)$/;
export function parseViewTaskQuery(msgText: string): string | null {
  const m = VIEW_TASK_REGEX.exec(String(msgText ?? '').trim());
  return m && m[1] ? m[1].trim() : null;
}

/** 「待审批 / 待回复 / 待我审批 / 待审批任务」整句。 */
export const PENDING_APPROVAL_REGEX = /^(?:待审批|待回复|待我审批|待审批任务)[?？。！!\s]*$/;
export function isPendingApprovalListCommand(msgText: string): boolean {
  return PENDING_APPROVAL_REGEX.test(String(msgText ?? '').trim());
}

/** 「重放/重跑/重试/重新执行 + 任务名/短码」。 */
export const REPLAY_TASK_REGEX = /^(?:重放|重跑|重试|重新执行)(?:[:：\s+]+)(.+)$/;
export function parseReplayTaskQuery(msgText: string): string | null {
  const m = REPLAY_TASK_REGEX.exec(String(msgText ?? '').trim());
  return m && m[1] ? m[1].trim() : null;
}

/** 「审批/处理 + 序号或短码 + 选项/是/否」。 */
export const TASK_APPROVAL_REGEX = /^(?:审批|处理)[\s:：]+(\S+)[\s]+([\s\S]+)$/;
export function parseTaskApprovalCommand(msgText: string): { target: string; reply: string } | null {
  const m = TASK_APPROVAL_REGEX.exec(String(msgText ?? '').trim());
  return m && m[1] && m[2] ? { target: m[1].trim(), reply: m[2].trim() } : null;
}

// ====== 偏好类谓词（**唯一一份**；`handleRememberPreference` 与本表共用）======

/**
 * 偏好内容的**最短长度**守卫：`记住：ab` 这种两字残句不落库（不是偏好，是手滑）。
 * 与既有六条保持一致——不是新加的尺度。
 */
export const PREFERENCE_MIN_CHARS = 3;

/**
 * 偏好类谓词表（顺序即判定顺序：**首个命中者胜**）。
 *
 * zx_20260924_1 M1 / 用户裁定 J-5：**补上 `^记住[：:]\s*(.+)`**。依据是"用户实际会说的话"
 * （维特根斯坦·意义即使用）：帮助里写的例子就是这个形状，而它此前**一条都不匹配**。
 * 取 (a) 补谓词、**不改帮助文案**——改文案只是把病藏起来（`记住：X` 仍会落成建任务）。
 *
 * ⚠ 新谓词**追加在末位**：既有输入的首个命中者不变（行为对既有用例逐字兼容）。
 */
export const PREFERENCE_PATTERNS: readonly RegExp[] = [
  /记住我偏好[：:]\s*(.+)/i,
  /记住.*偏好[：:]\s*(.+)/i,
  /我的偏好[是：:]\s*(.+)/i,
  /我的习惯[是：:]\s*(.+)/i,
  /我习惯\s*(.+)/i,
  /我喜欢\s*(.+)/i,
  /^记住[：:]\s*(.+)/, // ← M1 就地订正（J-5）
];

/**
 * 偏好类消息 → 该记住的**内容**（已 trim）；不是偏好（或内容过短）→ `null`。
 *
 * 这是"路由器认不认这条偏好"的**唯一实现**：`handleRememberPreference` 调它落库，
 * 本表 `BUILTIN_IM_COMMANDS` 的「记住偏好」行也调它——**同一份谓词**，结构上不可能再漂。
 *
 * ⚠ 返回值**未截断**（`handleRememberPreference` 落库前再 `slice(0, 200)`）——
 *   截断是**落库侧**的容量约定，不是"算不算偏好"的判据，两者混在一处会让本函数名实不符。
 */
export function matchRememberPreference(msgText: string): string | null {
  for (const pattern of PREFERENCE_PATTERNS) {
    const m = msgText.match(pattern);
    if (m && m[1]) {
      const content = m[1].trim();
      return content.length >= PREFERENCE_MIN_CHARS ? content : null;
    }
  }
  return null;
}

// ====== 内置指令表（帮助那一栏的**唯一产出点**）======

export interface BuiltinImCommand {
  /** 帮助里的显示名（第一列）。 */
  name: string;
  /** 帮助里的示例文案（第二列）——用户照它输入就该能用。 */
  example: string;
  /**
   * 受控回归用的**具体**输入。示例里带 `…` 占位时（「记住：…」）只能是这一条；
   * 其余各条**恰等于**示例中第一个「…」里的原文（回归会逐条核对这个相等性 ⇒ 文案与受测输入同源）。
   */
  probe: string;
  /**
   * 判定谓词 = **路由器真正用的那一份**（不是另抄一份正则）。
   * ⚠ 谓词可能**宽于**示例（如「系统状态」的 `QUERY_REGEX` 也认"进展"）——那是路由器的真实语义，
   *   帮助承诺的是"照示例输入能用"，不是"只有示例能用"。
   * ⚠ 审批回复的 `match` 是**词**级判据（`options.ts` 的 `matchApprovalReply` 空选项集）；
   *   它**生效**还取决于"本渠道本用户确有悬置的待审批项"（队列路 / DB 回退路）——
   *   帮助文案说的就是这个前提下的可用输入。无待审批项时，一句「是」会落到问候/兜底。
   */
  match: (text: string) => boolean;
}

/**
 * 内置指令表（**顺序即帮助里的展示顺序**）。
 *
 * ⚠ 改这里的 `example` 就是改用户看到的帮助文案——**一处改，两处生效**（这正是本模块存在的理由）。
 */
export const BUILTIN_IM_COMMANDS: readonly BuiltinImCommand[] = [
  {
    name: '创建任务',
    example: '「创建任务+标题」；可在标题后加「@项目」「@岗位」',
    probe: '创建任务+标题',
    match: (s) => classifyImText(s).kind === 'create',
  },
  {
    name: '启动任务',
    example: '「开始+任务名」；或先「开始」再回复编号',
    probe: '开始+任务名',
    match: (s) => START_REGEX.test(s),
  },
  {
    // zx_20261112_1 B3「答」: 暂停/继续各一条——示例即帮助文案，谓词与路由同一份。
    name: '暂停任务',
    example: '「暂停+任务名」；或先「暂停」再回复编号',
    probe: '暂停+任务名',
    match: (s) => PAUSE_REGEX.test(s),
  },
  {
    name: '继续任务',
    example: '「继续+任务名」；或先「继续」再回复编号',
    probe: '继续+任务名',
    match: (s) => RESUME_REGEX.test(s),
  },
  {
    // zx_20261111_3「证」: 建单回执里承诺的纠正路径——**帮助表必须真有这一条**（承诺过的动作要能点到）。
    //   谓词取 `core/im-echo.ts` 的同一份正则，不在这里另写一份「撤销|撤回」。
    name: '撤销刚建的任务',
    example: '「撤销」或「撤回」',
    probe: '撤销',
    match: (s) => UNDO_COMMAND_RE.test(s),
  },
  {
    name: '系统状态',
    example: '「查看系统状态」',
    probe: '查看系统状态',
    match: (s) => QUERY_REGEX.test(s),
  },
  {
    name: '审批回复',
    example: '回「是」/「否」，或选项编号/文本',
    probe: '是',
    // 审批词的真源在 `core/im/options.ts`，**此处不另写一份**确认/拒绝词表。
    match: (s) => matchApprovalReply([], s) !== null,
  },
  {
    name: '记住偏好',
    example: '「记住：…」',
    probe: '记住：每周五出周报',
    match: (s) => matchRememberPreference(s) !== null,
  },
  {
    // zx_20261016_1 批三: 外部终端申请接入时，用户可在 IM 里**直接审批**（不必回电脑前面板）。
    //   ⚠ 生效前提：**本机确有待批的接入申请**（名字不带核对码、待批多条时列候选）。
    name: '接入审批',
    example: '「同意接入 …」；或「拒绝接入 …」（…＝核对码）',
    probe: '同意接入 123456',
    match: (s) => parsePairReply(s) !== null,
  },
  {
    // zx_20261101_1 M1「授」: 设备授权与跨机问答的 IM 授权台（团队版能力；**仅 1:1 私聊**受理）。
    //   ⚠ 生效前提：本机有**待授权设备**或**待答的跨机问题**；短码歧义时列候选、不猜。
    name: '授权待办',
    example: '「授权待办」（含待接入终端 / 待授权设备 / 待答问题 / 待确认跨机派单）；「允许设备 …」/「拒绝设备 …」/「回答 … …」/「接单 <码> [补充]」/「拒单 <码>」/「回单 <码> <答复>」/「交单 <码>」/「退回 <码>」/「待接单」',
    probe: '授权待办',
    match: (s) => parseApprovalCommand(s) !== null,
  },
  {
    // zx_20261220_3 S6：把「查看」下钻到具体任务（标题/编号/短码）——回答进度、等待原因与最近一步。
    name: '查看任务',
    example: '「查看任务 周报」',
    probe: '查看任务 周报',
    match: (s) => parseViewTaskQuery(s) !== null,
  },
  {
    // zx_20261220_3 S6：列本渠道待审批任务（标题 + 问题 + 选项 + 序号），配合「审批 <序号> <选项>」。
    name: '待审批任务',
    example: '「待审批」（另可用「审批 1 选项」处理指定待审批任务）',
    probe: '待审批',
    match: (s) => isPendingApprovalListCommand(s) || parseTaskApprovalCommand(s) !== null,
  },
  {
    // zx_20261220_3 S6：「重放」= 重启失败任务（保留对话，等价于人工恢复入口；不新建任务）。
    name: '重放失败任务',
    example: '「重放 周报」',
    probe: '重放 周报',
    match: (s) => parseReplayTaskQuery(s) !== null,
  },
];

/**
 * 首聊欢迎里挑出来的 6 条（zx_20261112_1 B3「答」）。按**名字**从表里取——
 *   文案与谓词仍只有一处真源；改表即改欢迎，不另抄一份话术。
 */
export const WELCOME_COMMAND_NAMES = [
  '创建任务',
  '系统状态',
  '启动任务',
  '暂停任务',
  '继续任务',
  '撤销刚建的任务',
] as const;

/**
 * 首条私聊的欢迎语（每渠道每用户终身一次，由路由层的会话行判定）。
 * 只列「照做真能用」的 6 条 + 一句看全部；表里某条被删就少一行，**不补假文案**。
 */
export function buildWelcomeText(): string {
  const lines = ['👋 你好，我是工蚁。你把活儿说出来，我来安排：'];
  for (const name of WELCOME_COMMAND_NAMES) {
    const cmd = BUILTIN_IM_COMMANDS.find((c) => c.name === name);
    if (cmd) lines.push(`· ${cmd.name} — ${cmd.example}`);
  }
  lines.push('回复「帮助」查看全部指令。');
  return lines.join('\n');
}

/**
 * zx_20261222_1 W2（M-19）：**规范项目 IM 命令词**的判定（纯函数，零 DB）。
 *
 * 病根：项目自配命令「A股今日计划」在用户手动发送时，被一个暂停任务的 `ask_user` 选项
 * （选项文案里恰好含「A股今日计划」）经 `matchApprovalReply` 的**子串**匹配吃掉
 * （`options.ts:271` `o.includes(msg)`），成为「用户选择: A股今日计划」——命令从未执行。
 * 路由次序把审批队列/回退排在 `tryImCommand` 之前，于是"命令词=某选项的子串"时必被抢。
 *
 * 本函数从 `context_json.im_commands` 取**当前活跃关键词**，只认**整句去空白后与关键词相等**
 * （不做短串包含：`A股`/`计划` 这类片段不命中；`tryImCommand` 自己的包含匹配仍留作命令分发）。
 * 路由层在步骤 0 审批检查之前先用它判断，命中即先分发规范命令。
 */
export interface ProjectImCommandSpec {
  script?: string;
  label?: string;
  hidden?: boolean;
  timeout_seconds?: number;
}

export function matchProjectImCommandKeyword(
  imCommands: Record<string, ProjectImCommandSpec> | undefined | null,
  msgText: string,
): string | null {
  const raw = String(msgText ?? '').trim();
  if (!raw || !imCommands) return null;
  const keys = Object.keys(imCommands)
    .filter((k) => String(imCommands[k]?.script ?? '').trim().length > 0)
    .map((k) => k.trim())
    .filter(Boolean)
    .sort((a, b) => b.length - a.length);
  for (const k of keys) {
    if (raw === k) return k;
  }
  return null;
}
