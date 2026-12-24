/**
 * 工具注册中心 — 统一工具元数据（分类/只读/权限级别/配额）。
 *
 * 借鉴 Claude Code Tool.ts + 归档版 tool-registry.ts：
 *  - 工具实现仍由 agent-executor.buildTools 组装（闭包依赖 ctx/taskId/workingDir），
 *  - 元数据集中在此，供配额/审批/沙箱/过滤统一治理。
 */
import type { Tool } from 'ai';
import { resolveExplorationQuota } from './step-budget.js';
import type { ExploreLedgerSnapshot } from './quota-ledger.js';

export type ToolCategory = 'readonly' | 'write' | 'control' | 'shell' | 'shellReadonly' | 'memory' | 'resource' | 'media' | 'device';
export type PermissionLevel = 'normal' | 'privileged';

export interface ToolQuota {
  soft: number;
  hard: number;
  softMsg: string;
  hardMsg: string;
}

export interface ToolMeta {
  name: string;
  category: ToolCategory;
  /** 只读工具：无写入副作用，可用于 Step1/严格模式 */
  isReadOnly: boolean;
  /** 权限级别：normal 无需审批；privileged 需 ask_user 审批（run_privileged） */
  permissionLevel: PermissionLevel;
  description: string;
  /** 调用配额（软/硬限制 + 提示），缺省表示不限 */
  quota?: ToolQuota;
  /**
   * 共账键：同一 `quotaKey` 的工具**共用一本配额账**（缺省 = 工具名，即各自一本）。
   * ⚠ 与 `quota` 成对：只填 `quotaKey` 而不共享 `quota` 对象，账就归了口径没归。
   */
  quotaKey?: string;
}

/**
 * 探索类 shell 命令的**一本账**（zx_20260916_3 M5 / O-H；D4 已裁定「合为一本账」）。
 *
 * 病根：`execute_command` 与 `bash` 此前**各带一份** `soft:12, hard:20` 且文案各起一个名字
 * （`[配额]` / `[bash配额]`）——同一个约束两本独立账。实测有效探索配额翻倍：日志里 14:08
 * `[bash配额]` 软告警之后，**同一批工作于 15:20 经 `execute_command` 照常继续**。
 * ⇒ 阈值与文案**一处定义**，两条 meta 引用同一个对象（连对象身份都相同，不是"抄得一样"）。
 * 归一后执行体实际可用的探索量 = **20**（原为 12 + 20 = 32）——收紧是 D4 裁定的代价③，见方案 §10.1。
 */
/**
 * zx_20261209_2 S3（F3「度」· 道德经「知止不殆」）：**软告警就点明免费替代**，不必等撞到硬墙才看见。
 *
 * 病根（任务 33f3efdc S1）：软告警只喊"停止探索、去写产出"，模型仍继续狂 grep，四分钟打满 40 次
 * 撞硬拒后才看到 `read_file` / `search_content` 不占本账。等撞墙再改搜法 = 一次往返白花。
 * 故静态 meta 与 `deriveShellExploreQuota` 的软文案**共用这一句**（同源同义，不在两处各抄一份）。
 */
const EXPLORE_FREE_ALT_SOFT = '替代出路：read_file / search_content 不占本配额（盘点优先它们，而不是 grep -r），成果用 write_file 直接写入。';
/**
 * zx_20261218_1 S4（M-01）：**单文件只读豁免**那句话——静态 meta 与派生口两处 `hardMsg` 共用（一处变量，
 * 不在两份文案里各抄一份）。单文件只读 `sed -n '<范围>p' <单个文件>` 与 head/tail 同性质，同免本配额
 * （写回 `-i`/多文件/复杂脚本仍计，判据见 `exec-strategy.ts` 的 `isExplicitSingleFileRead`）。
 */
const SINGLE_FILE_SELFCHECK_NOTE = '单文件自检（wc/stat/file/shasum 单个文件、单文件只读 `sed -n \'<范围>p\'` 单个文件）不占本配额，可用来核对自己的产出；';

export const SHELL_EXPLORE_QUOTA_KEY = 'shell_explore';
export const SHELL_EXPLORE_QUOTA: ToolQuota = {
  soft: 12,
  hard: 20,
  // 无步数上下文的 meta 声明也带免费替代句（与派生口同口径；配额数值不动）。
  softMsg: '[探索配额] 探索类命令已调用 12 次（bash 与 execute_command 共用这一本账；跑测试/构建/git 提交等收尾命令不计入）。硬线 20 次；立即停止探索——用 write_file 直接写入产出文件。' + EXPLORE_FREE_ALT_SOFT,
  hardMsg: '[探索配额告警] 探索类命令已调用 20 次（bash 与 execute_command 共用这一本账；收尾命令不计入），已达上限：探索类调用将被拒绝（跑测试/构建/git 提交等收尾命令照常放行）。替代出路：read_file / search_content 不占本配额（盘点文件优先用它们，而不是 grep -r）；成果用 write_file 直接写入。' + SINGLE_FILE_SELFCHECK_NOTE + '产出里凡**本轮未用命令核实过**的数字，必须标注「未复核」。',
};

/**
 * zx_20261104_1 M4（G4 · 管子·权修「取于民有度」）：探索配额**按本次总步数派生**——唯一派生口。
 *
 * 病根：静态 12/20 对 `analysis`（总步数 18）、`conversation`（10）而言**比总步数还大**，等于没设上限；
 * 探路可以吃掉大半预算，留给收尾（写产出+验证）的步数极少。
 *
 * 比例与上下限的**真源**在 `step-budget.resolveExplorationQuota`（纯函数，rr 与生产跑同一份）；
 * 本函数只负责把派生值落成**带本次数字的文案**——禁在这里抄一份比例表。
 * 静态 `SHELL_EXPLORE_QUOTA` 仍保留给 meta 声明（无步数上下文时用它）；`maxSteps >= 40` 时**不再一律相同**：
 * `code`/`configuration` 按 `EXPLORATION_HARD_CAP` 到 30，其余仍到 20（真源在 `step-budget.ts`）。
 */
export function deriveShellExploreQuota(maxSteps: number, archetype?: string, extraKey?: string, bonus = 0, hardCapOverride = 0): ToolQuota {
  let { soft, hard } = resolveExplorationQuota(maxSteps, archetype);
  // zx_20261213_1 F22：用户显式抬硬的探索上限（`engine.exploration_hard_cap`；0/缺省 = 派生值）。
  const override = Math.max(0, Math.floor(Number(hardCapOverride) || 0));
  if (override > 0) hard = Math.max(hard, override);
  // zx_20261205_3 D1：规划子档只能**抬高**，不能压低子任务自有 archetype 的配额。
  //   S1（code / 75 步）：自有 hard 38，父 plan_profile 36；取 max ⇒ 38，不再被反向压到 36。
  if (extraKey && extraKey !== archetype) {
    const extra = resolveExplorationQuota(maxSteps, extraKey);
    soft = Math.max(soft, extra.soft);
    hard = Math.max(hard, extra.hard);
  }
  // zx_20261205_3 D2：用户附言恢复的有界补额（每次 +12、累计 ≤24；自动续跑不补）。
  const grant = Math.max(0, Math.floor(Number(bonus) || 0));
  if (grant > 0) { soft += grant; hard += grant; }
  const grantNote = grant > 0 ? `（含用户附言恢复补额 ${grant}）` : '';
  // zx_20261209_2 S3：规划/研究派生键的**软**告警也带「宽搜优先 search_content」注记——
  //   与既有 hardMsg 的那句**同源**（一处变量，两句共用），不在软硬文案里各写一份。
  const wideSearchNote = archetype === 'plan_profile' || archetype === 'research'
    ? '规划子任务按 plan_profile 派生；宽搜优先 search_content，不占本账。'
    : '';
  return {
    soft,
    hard,
    // zx_20261209_2 S3（F3）：软告警即点明免费替代——不必等撞硬墙才看见（与静态 meta 共用同一句）。
    softMsg: `[探索配额] 探索类命令已调用 ${soft} 次（bash 与 execute_command 共用这一本账；跑测试/构建/git 提交等收尾命令不计入）。硬线 ${hard} 次${grantNote}；立即停止探索——用 write_file 直接写入产出文件。${EXPLORE_FREE_ALT_SOFT}${wideSearchNote}`,
    // zx_20261119_1 M4「通」：点名**免费替代**——探索配额只管 shell，`read_file` / `search_content` 不占这本账。
    //   旧文案只说"去写产出"，模型随后仍反复用 grep 碰壁（真库标本：同一任务链路 18 次 exploration_limit）。
    // zx_20261127_4 B3-c「度」：加一句"未复核须标注"——真标本 `06f9ecf0` 配额耗尽后凭记忆写了
    //   "自写 spinner 只有 SkillsPage 1 页"（实测 16 页 31 处），产出因此带过时数字而不自知。
    hardMsg: `[探索配额告警] 探索类命令已调用 ${hard} 次${grantNote}（bash 与 execute_command 共用这一本账；收尾命令不计入），已达上限：探索类调用将被拒绝（跑测试/构建/git 提交等收尾命令照常放行）。替代出路：read_file / search_content 不占本配额（盘点文件优先用它们，而不是 grep -r）；成果用 write_file 直接写入。${SINGLE_FILE_SELFCHECK_NOTE}产出里凡**本轮未用命令核实过**的数字，必须标注「未复核」。${wideSearchNote}`,
  };
}

/**
 * 配额账 —— **按 `quotaKey` 一本账**（zx_20260916_3 M5 / O-H）。
 *
 * 生产每次 `executeTask` 里 `new` 一个；zx_20261120_2 M3 起，跨恢复由
 * `core/quota-ledger.ts` 的 `readExploreLedger`/`writeExploreLedger` 从
 * `context_json.shell_explore` 续算（此前内存态跨 run 清零，4 次 run 等于 4×20 次额度）。
 * 抽成类是为了让受控回归**直跑真账本**（"值从 0 变 1"这类正面断言只有在真实现上
 * 才算数），而不是在测试里复刻一份计数逻辑。
 */
export class ExploreQuotaLedger {
  private readonly counts = new Map<string, number>();
  private readonly softWarned = new Set<string>();
  /**
   * zx_20261207_2 S3「闸」：本 run 内探索配额被拒次数（熔断用）。
   * 实例每 run `new` 一个 ⇒ 从 0 起；**不**随 `shell_explore` 持久化（额度跨恢复续算，拒绝计数不续）。
   */
  private denials = 0;
  /** 记一次探索配额拒绝，返回本 run 的累计拒绝数。 */
  noteDenial(): number { this.denials += 1; return this.denials; }

  /** 计入一次"吃额度"的调用；返回计入后该账的计数 */
  add(quotaKey: string): number {
    const n = (this.counts.get(quotaKey) || 0) + 1;
    this.counts.set(quotaKey, n);
    return n;
  }

  count(quotaKey: string): number {
    return this.counts.get(quotaKey) || 0;
  }

  /**
   * 从持久化快照恢复（zx_20261120_2 M3「衡」）：跨恢复/重启不重置。
   * 只覆盖快照里有的键；坏值已由 `readExploreLedger` 清洗，这里再做一次防御。
   */
  hydrate(snap: ExploreLedgerSnapshot | null | undefined): void {
    if (!snap) return;
    for (const [k, v] of Object.entries(snap.counts || {})) {
      const n = Math.max(0, Math.floor(Number(v) || 0));
      if (k && n > 0) this.counts.set(k, n);
    }
    for (const k of snap.softWarned || []) if (typeof k === 'string' && k) this.softWarned.add(k);
  }

  /** 当前账快照（供 `writeExploreLedger` 落 `context_json.shell_explore`）。 */
  snapshot(): ExploreLedgerSnapshot {
    return { counts: Object.fromEntries(this.counts), softWarned: [...this.softWarned] };
  }

  /**
   * 该账此刻该触发的动作（动作的落点——写库/禁用工具——留在调用侧）。
   *
   * 软警告**每账至多一次**：原实现靠 `count === soft` 的**恰好相等**来保证只响一次，一旦某一步里
   * 跨过 12（同一步发出多个探索调用）就整条漏掉——与本轮"判据只认恰好那一刻的样子"同一形状，故改为 `>=`
   * 并用 `softWarned` 兜住只响一次。
   * 到硬线时**不再补软告警**：硬告警更强且已说明「一并禁用」，两句同一步发出只是噪音（不是漏报）。
   */
  gate(quotaKey: string, limit: ToolQuota): { softMsg?: string; hard: boolean } {
    const n = this.count(quotaKey);
    if (n >= limit.hard) return { hard: true };
    if (n >= limit.soft && !this.softWarned.has(quotaKey)) {
      this.softWarned.add(quotaKey);
      return { softMsg: limit.softMsg, hard: false };
    }
    return { hard: false };
  }
}

/**
 * 78 个工具的元数据表（zx_20260914 M2-5b 订正：原写 `47`，已漂移 9 个；M3-1 新增 `list_skills` → 56+1；
 * zx_20260921 M5 新增 `view_image` / `read_document` → 57+2；zx_20261004 M8 新增
 * `list_devices` / `device_status` / `device_control` → 59+3；zx_20261018_1 批五新增 `device_intent` → 62+1；
 * zx_20261030_2 M3 新增 `await_subagents` → 63+1；zx_20261125_2 B2 新增 `wait_background_job` / `yield_to_background` → 64+2；
 * zx_20261204_3 S2 新增 `retrieve_tool_output` → 73+1；zx_20261217_2 S1 新增 `schedule_create` / `schedule_list` /
 * `schedule_cancel` → 76+3；zx_20261222_4 新增 `promotion_ledger` → 76+1；zx_20261222_5 新增 `promotion_check` → 77+1）。
 *
 * `list_skills` 须在册：`toolRegistry.listReadOnlyNames()` 供 Step1 只读工具集派生（agent-executor），
 * 缺登即被剔出只读步——而「开跑第一步先看看有哪些技能」正是只读步最需要的场景。
 *
 * 本数字**必须等于 `TOOL_METAS.length`**。上一轮曾据"表里少 4 条"立项要来补，
 * 实测是**数错了**——`bash`/`execute_command`/`search_web`/`read_web` 本就在表内，
 * 只是 `name:` 独占一行（多行条目），按单行模式 grep 会漏掉恰好这 4 条。
 * 故 rr 断言**不写死数字**，直接比对运行期的 `TOOL_METAS.length`——写死只是把漂移推迟到下一次。
 *
 * 分类语义：
 *  - readonly 只读查询（读文件/查任务/搜索/列目录/列偏好）
 *  - write   写入修改（写文件/改文件/记忆写入/交付物/偏好）
 *  - control 流程控制与审批（询问用户/完成任务/建任务/计划模式/中断/子代理通信）
 *  - shell   命令执行（execute_command/bash/git_clone/run_privileged）
 *            · `execute_command` = 通用命令（**可 `cd`、可写**）；`engine.shell_multi_segment` 开启时
 *              可用 `;`/`&&`/`||`（逐段检查），**不支持 `|` 管道与后台 `&`**
 *            · `bash`             = **只读**白名单命令；**支持 `|` 管道**；`engine.shell_multi_segment`
 *              开启时可用 `;`/`&&`/`||`（逐段检查），不支持 `&`/`cd`/重定向
 *            · 两者 cwd 均已是任务项目目录（一般无需 `cd`），写文件走 `write_file`/`edit_file`
 *            （zx_20260915 M5/P0-7：分工写进两把工具的 `description`，此处为类目侧的同一口径）
 *  - memory  记忆检索（项目记忆/知识图谱）
 *  - resource 外部资源与多代理（模型/MCP/网络/技能/子代理/辩论/招募）
 *  - media   媒体与文档**内容**按需读（读图 / 抽 PDF 正文）——zx_20260921 M5 新增。
 *            **为何不复用 `readonly`**：`readonly` 是六档全含的底线类目（见 `task-archetype.ts`
 *            `ARCHETYPE_TOOL_CATEGORIES` 前的底线注记），把这两件塞进去等于**六档全在**，
 *            与 `narrowToolFace` 的收窄意图相抵（"到处都在 = 等于没收窄"）。单开一类才能只给该给的档。
 *  - device  局域网设备**读与控**（列台账 / 读状态 / 下控制命令）——zx_20261004 M8 新增。
 *            同 media 之由：不塞进 `readonly`（否则六档全在），单开一类才能只给该给的档
 *            （`task-archetype.ts` 里只给 `configuration` 与 `code` 两档——"配得上/AI 终端"场景）。
 *            ⚠ `device_control` 虽在 `write` 类语义上是写，但 `category` 记 `device`（同 `run_privileged`
 *            那样：`permissionLevel` 与 `category` 是两条轴，不互相顶替）——能否执行另由 K-6 闸裁定。
 */
export const TOOL_METAS: ToolMeta[] = [
  // readonly
  { name: 'read_file', category: 'readonly', isReadOnly: true, permissionLevel: 'normal', description: '读取文件' },
  // zx_20261204_3 S2「省」：折叠后的原文回取（只读、无副作用；`on` 模式才注册）。
  { name: 'retrieve_tool_output', category: 'readonly', isReadOnly: true, permissionLevel: 'normal', description: '回取本轮被折叠的工具输出原文' },
  // zx_20261217_2 S1：定时计划只读列表（readonly/control 属形态底线 ⇒ 八形态天然可达；rr 断言收窄后在册）。
  { name: 'schedule_list', category: 'readonly', isReadOnly: true, permissionLevel: 'normal', description: '列出定时计划' },
  { name: 'file_retrieval', category: 'readonly', isReadOnly: true, permissionLevel: 'normal', description: '检索文件内容' },
  { name: 'get_current_time', category: 'readonly', isReadOnly: true, permissionLevel: 'normal', description: '获取当前时间' },
  { name: 'list_project_tasks', category: 'readonly', isReadOnly: true, permissionLevel: 'normal', description: '列出项目任务' },
  { name: 'get_project_info', category: 'readonly', isReadOnly: true, permissionLevel: 'normal', description: '获取项目信息' },
  { name: 'task_get', category: 'readonly', isReadOnly: true, permissionLevel: 'normal', description: '获取任务详情' },
  { name: 'search_content', category: 'readonly', isReadOnly: true, permissionLevel: 'normal', description: '搜索文件内容' },
  { name: 'list_files', category: 'readonly', isReadOnly: true, permissionLevel: 'normal', description: '列出目录文件' },
  { name: 'list_agents', category: 'readonly', isReadOnly: true, permissionLevel: 'normal', description: '列出可用子代理' },
  { name: 'list_my_preferences', category: 'readonly', isReadOnly: true, permissionLevel: 'normal', description: '列出用户偏好' },
  // zx_20261222_5 B2：推广文案禁词/边界预检（只读纯文本扫描；六档底线都可用）。
  { name: 'promotion_check', category: 'readonly', isReadOnly: true, permissionLevel: 'normal', description: '推广文案禁词/边界预检（只读；否定语境豁免；返回 errors/warnings）' },

  // media
  { name: 'view_image', category: 'media', isReadOnly: true, permissionLevel: 'normal', description: '查看盘上图片的元数据（尺寸/格式/字节数）' },
  { name: 'read_document', category: 'media', isReadOnly: true, permissionLevel: 'normal', description: '抽取 PDF 正文' },

  // write
  { name: 'write_file', category: 'write', isReadOnly: false, permissionLevel: 'normal', description: '写入文件内容' },
  { name: 'edit_file', category: 'write', isReadOnly: false, permissionLevel: 'normal', description: '精确替换文件片段' },
  { name: 'update_project_terms', category: 'write', isReadOnly: false, permissionLevel: 'normal', description: '更新项目术语' },
  { name: 'update_memory', category: 'write', isReadOnly: false, permissionLevel: 'normal', description: '更新记忆' },
  { name: 'save_memory', category: 'write', isReadOnly: false, permissionLevel: 'normal', description: '保存记忆' },
  { name: 'merge_memories', category: 'write', isReadOnly: false, permissionLevel: 'normal', description: '合并记忆' },
  { name: 'remember_preference', category: 'write', isReadOnly: false, permissionLevel: 'normal', description: '记住用户偏好' },
  { name: 'forget_preference', category: 'write', isReadOnly: false, permissionLevel: 'normal', description: '遗忘用户偏好' },
  { name: 'create_deliverable', category: 'write', isReadOnly: false, permissionLevel: 'normal', description: '创建交付物' },
  { name: 'register_deliverable', category: 'write', isReadOnly: false, permissionLevel: 'normal', description: '注册交付物' },
  { name: 'mark_exemplar', category: 'write', isReadOnly: false, permissionLevel: 'normal', description: '标记范例' },
  // zx_20261222_4 B3：推广发布账本/周账（本地 JSONL；未采集数据不补 0；变更类工具须在 WORLD_MUTATING_TOOLS 同册）。
  { name: 'promotion_ledger', category: 'write', isReadOnly: false, permissionLevel: 'normal', description: '记录/查询推广发布与周账（本地 JSONL；未采集数据不补 0）' },

  // control
  { name: 'ask_user', category: 'control', isReadOnly: false, permissionLevel: 'normal', description: '询问用户（暂停任务）' },
  { name: 'complete_investigation', category: 'control', isReadOnly: false, permissionLevel: 'normal', description: '完成调查' },
  { name: 'finalize_task', category: 'control', isReadOnly: false, permissionLevel: 'normal', description: '完成任务' },
  { name: 'create_task', category: 'control', isReadOnly: false, permissionLevel: 'normal', description: '创建子任务' },
  { name: 'update_task_status', category: 'control', isReadOnly: false, permissionLevel: 'normal', description: '更新任务状态' },
  { name: 'escalate_to_human', category: 'control', isReadOnly: false, permissionLevel: 'normal', description: '升级到人工' },
  { name: 'enter_plan_mode', category: 'control', isReadOnly: false, permissionLevel: 'normal', description: '进入计划模式' },
  { name: 'exit_plan_mode', category: 'control', isReadOnly: false, permissionLevel: 'normal', description: '退出计划模式' },
  { name: 'interrupt', category: 'control', isReadOnly: false, permissionLevel: 'normal', description: '中断任务' },
  { name: 'decide', category: 'control', isReadOnly: false, permissionLevel: 'normal', description: '多代理决策' },
  { name: 'send_message_to_task', category: 'control', isReadOnly: false, permissionLevel: 'normal', description: '向任务发消息' },
  // zx_20261217_2 S1：定时计划建/停。建计划本身是普通写操作（`normal`）——高危内容在 `core/schedule-risk.ts`
  //   内容层另闸（强制草稿 + requires_approval），不抬权限级别；两件同入 `WORLD_MUTATING_TOOLS`（暂停任务不得建/停计划）。
  { name: 'schedule_create', category: 'control', isReadOnly: false, permissionLevel: 'normal', description: '新建定时计划（到点自动落任务；高危内容只建草稿待授权）' },
  { name: 'schedule_cancel', category: 'control', isReadOnly: false, permissionLevel: 'normal', description: '停用定时计划（软停用，保留历史）' },

  // shell
  {
    name: 'execute_command',
    category: 'shell',
    isReadOnly: false,
    permissionLevel: 'normal',
    description: '执行命令',
    // zx_20260916_3 M5: 与 `bash` **同一本账、同一份文案**（D4 裁定）——不是两份抄得一样的定义。
    quota: SHELL_EXPLORE_QUOTA,
    quotaKey: SHELL_EXPLORE_QUOTA_KEY,
  },
  {
    name: 'bash',
    // zx_20261124_3 批5「器」：只读 shell 单独成一类——`document` 核验任务需要 `git status`/`javap`，
    //   但不能因此拿到 `execute_command`（可写/可提交）。`shell` 类仍是通用命令面。
    category: 'shellReadonly',
    isReadOnly: false,
    permissionLevel: 'normal',
    // zx_20261214_1 B11（M7）：能力差异前置到工具描述——`bash` 只做单条只读、不支持 `cd`；
    //   需在子目录跑或要写操作时改用 `execute_command`（此前模型反复用 `cd ... &&` 被拒）。
    description: '执行只读 shell 命令（单条，不支持 cd；需在子目录跑或写操作请改用 execute_command）',
    quota: SHELL_EXPLORE_QUOTA,
    quotaKey: SHELL_EXPLORE_QUOTA_KEY,
  },
  { name: 'git_clone', category: 'shell', isReadOnly: false, permissionLevel: 'normal', description: '克隆仓库' },
  // zx_20261125_2 B2「等」：后台作业的等待与让出（与 execute_command 同一套守卫；等待不写世界）。
  { name: 'wait_background_job', category: 'shellReadonly', isReadOnly: true, permissionLevel: 'normal', description: '等待后台作业到终态并读输出尾部' },
  { name: 'yield_to_background', category: 'control', isReadOnly: false, permissionLevel: 'normal', description: '让出本轮等后台作业退出后自动恢复' },
  { name: 'run_privileged', category: 'shell', isReadOnly: false, permissionLevel: 'privileged', description: '用户批准后执行特权命令' },

  // memory
  { name: 'search_project_memory', category: 'memory', isReadOnly: true, permissionLevel: 'normal', description: '搜索项目记忆' },
  { name: 'search_knowledge_graph', category: 'memory', isReadOnly: true, permissionLevel: 'normal', description: '搜索知识图谱' },
  { name: 'remember_intent', category: 'memory', isReadOnly: false, permissionLevel: 'normal', description: '登记前瞻记忆（未来要做的事）' },
  { name: 'list_intents', category: 'memory', isReadOnly: true, permissionLevel: 'normal', description: '列出待办前瞻记忆' },
  { name: 'note_working_context', category: 'memory', isReadOnly: false, permissionLevel: 'normal', description: '记录任务工作记忆（临时情境）' },
  { name: 'register_unknown', category: 'memory', isReadOnly: false, permissionLevel: 'normal', description: '登记知识盲区' },
  { name: 'list_unknowns', category: 'memory', isReadOnly: true, permissionLevel: 'normal', description: '列出知识盲区' },
  { name: 'register_negative', category: 'memory', isReadOnly: false, permissionLevel: 'normal', description: '登记负空间记忆' },
  { name: 'list_negatives', category: 'memory', isReadOnly: true, permissionLevel: 'normal', description: '列出负空间记忆' },
  { name: 'list_skill_drafts', category: 'memory', isReadOnly: true, permissionLevel: 'normal', description: '列出待审批技能草案' },
  { name: 'propose_skill', category: 'memory', isReadOnly: false, permissionLevel: 'normal', description: '提出技能草案' },

  // resource
  { name: 'find_best_model', category: 'resource', isReadOnly: true, permissionLevel: 'normal', description: '查找最优模型' },
  { name: 'find_mcp_service', category: 'resource', isReadOnly: true, permissionLevel: 'normal', description: '查找 MCP 服务' },
  { name: 'call_mcp_tool', category: 'resource', isReadOnly: false, permissionLevel: 'normal', description: '调用 MCP 工具' },
  {
    name: 'search_web',
    category: 'resource',
    isReadOnly: true,
    permissionLevel: 'normal',
    description: '搜索网络',
    quota: { soft: 3, hard: 5, softMsg: '[搜索配额] 已搜索3次。若结果为空说明网络不可用，直接基于训练知识撰写报告。', hardMsg: '[搜索配额耗尽] 搜索已禁用，必须基于训练知识直接输出。' },
  },
  {
    name: 'read_web',
    category: 'resource',
    isReadOnly: true,
    permissionLevel: 'normal',
    description: '抓取网页内容',
    quota: { soft: 5, hard: 8, softMsg: '[抓取配额] 已抓取5次网页。请聚焦核心内容，避免过度抓取。', hardMsg: '[抓取配额耗尽] 抓取已禁用。请基于已有内容直接产出。' },
  },
  // zx_20261127_1「代」：浏览器代发（主开关关时 buildTools 会把整组从工具面移除）。
  { name: 'browser_status', category: 'resource', isReadOnly: true, permissionLevel: 'normal', description: '检查代发浏览器/CDP 是否可用' },
  { name: 'browser_launch', category: 'resource', isReadOnly: false, permissionLevel: 'normal', description: '启动代发浏览器（独立 profile）' },
  { name: 'browser_open', category: 'resource', isReadOnly: false, permissionLevel: 'normal', description: '在白名单域名内打开页面' },
  { name: 'browser_read', category: 'resource', isReadOnly: true, permissionLevel: 'normal', description: '读取当前页正文与停手信号' },
  { name: 'browser_screenshot', category: 'resource', isReadOnly: false, permissionLevel: 'normal', description: '当前页截图留证' },
  { name: 'browser_act', category: 'resource', isReadOnly: false, permissionLevel: 'normal', description: '点击/填写/按键（受三闸约束）' },
  { name: 'list_skills', category: 'resource', isReadOnly: true, permissionLevel: 'normal', description: '列出可用技能（含来源分类）' },
  { name: 'skill', category: 'resource', isReadOnly: false, permissionLevel: 'normal', description: '执行技能' },
  { name: 'spawn_subagent', category: 'resource', isReadOnly: false, permissionLevel: 'normal', description: '派生子代理' },
  // zx_20261030_2 M3：等待子代理到站（会置任务 paused ⇒ 非只读）。
  { name: 'await_subagents', category: 'resource', isReadOnly: false, permissionLevel: 'normal', description: '等待子代理到站（子全完成后自动恢复）' },
  { name: 'spawn_debate', category: 'resource', isReadOnly: false, permissionLevel: 'normal', description: '发起辩论' },
  { name: 'recruit_swarm', category: 'resource', isReadOnly: false, permissionLevel: 'normal', description: '招募协作组' },

  // device
  { name: 'list_devices', category: 'device', isReadOnly: true, permissionLevel: 'normal', description: '列出局域网设备台账' },
  { name: 'device_status', category: 'device', isReadOnly: true, permissionLevel: 'normal', description: '读取设备授权态与状态快照' },
  // ⚠ `device_control` 的 `category` 是 `device` 而非 `write`（见上方分类语义注记）；能否执行由 K-6
  //   `deviceControlVerdict` 裁定（未授权只可读、门锁/安防即便授权也拒），非本表权限级别所辖。
  { name: 'device_control', category: 'device', isReadOnly: false, permissionLevel: 'normal', description: '控制设备（须先授权）' },
  // zx_20261018_1 批五: 意图路（房间+感受 → 计划 → 执行）。与 `device_control` 同属 `device` 类，
  //   档位面**不新开类目**（conversation 档的工具面不因此放宽）。
  { name: 'device_intent', category: 'device', isReadOnly: false, permissionLevel: 'normal', description: '按房间+感受执行家居舒适意图（home.comfort）' },
];

class ToolRegistry {
  private tools = new Map<string, Tool>();
  private metas = new Map<string, ToolMeta>();

  constructor() {
    for (const meta of TOOL_METAS) {
      this.metas.set(meta.name, meta);
    }
  }

  /** 注册工具实现（由 buildTools 组装时调用） */
  registerTool(name: string, tool: Tool): void {
    this.tools.set(name, tool);
  }

  getMeta(name: string): ToolMeta | undefined {
    return this.metas.get(name);
  }

  getQuota(name: string): ToolQuota | undefined {
    return this.metas.get(name)?.quota;
  }

  /** 该工具计入哪本配额账（缺省 = 工具名）——同 key 的工具**共用一本账**。 */
  quotaKeyOf(name: string): string {
    return this.metas.get(name)?.quotaKey ?? name;
  }

  /**
   * 与该工具**同账**的全部在册工具名（含自身）。
   * 硬禁用必须按此**一并禁用**：只禁被调用的那一个，同账的另一半仍能继续吃这本账 —— 账等于没归成一本。
   */
  quotaKeyPeers(name: string): string[] {
    const key = this.quotaKeyOf(name);
    return TOOL_METAS.filter((m) => (m.quotaKey ?? m.name) === key).map((m) => m.name);
  }

  isReadOnly(name: string): boolean {
    return this.metas.get(name)?.isReadOnly ?? false;
  }

  isPrivileged(name: string): boolean {
    return this.metas.get(name)?.permissionLevel === 'privileged';
  }

  /** 列出只读工具名（供 Step1 只读限制） */
  listReadOnlyNames(): string[] {
    return TOOL_METAS.filter(m => m.isReadOnly).map(m => m.name);
  }

  /** 列出所有工具名 */
  listNames(): string[] {
    return TOOL_METAS.map(m => m.name);
  }

  /** 按分类列出工具名 */
  listNamesByCategory(): Record<ToolCategory, string[]> {
    const result: Record<string, string[]> = {};
    for (const meta of TOOL_METAS) {
      (result[meta.category] ??= []).push(meta.name);
    }
    return result as Record<ToolCategory, string[]>;
  }
}

export const toolRegistry = new ToolRegistry();
