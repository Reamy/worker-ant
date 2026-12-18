/**
 * zx_20260920_1 M1（维特根斯坦「意义即用法」/ 管子·度量衡）: `buildTools()` 里那 57 个工具定义
 * 原先靠**隐式闭包**取用外层作用域的名字——搬进 `core/tools/*.ts` 后，这些名字必须**显式**给出。
 *
 * 本文件是那份**依赖面清单**：既让"工具体逐字节照搬、只把取值方式改成解构"成为可能，
 * 也让每个工具**实际依赖什么**从"读完整函数才能知道"变成"看这一份就知道"。
 *
 * ⚠ 对 `agent-executor.js` 的引用**一律 `import type`**（编译期擦除）⇒ 本文件与该模块**不构成运行时循环依赖**；
 * 而 `core/tools/*.ts` 只从本文件取**类型**、运行时值全由 `deps` 形参注入，故同样无环。
 */
import type Database from 'better-sqlite3';
import type * as AE from '../agent-executor.js';
import type { CommandWriteQueue } from '../command-write-queue.js';
import type { SufficiencyBreaker } from '../output-validator.js';
import type { DeviceControlTransport } from './device.js';

export interface ToolDeps {
  // ---- 任务上下文（原 buildTools 的三个形参 + ctx）----
  ctx: AE.AgentContext;
  db: Database.Database;
  taskId: string;
  projectId: string;
  workingDir: string;

  /**
   * zx_20261204_9 S8「界」：任务行 `wa_tasks.permission_scope` 的**原值**（读不到按 `null`）。
   * 唯一解析入口是 `core/task-scope.ts` 的 `parseTaskScope`——写口/shell 都只认那一次归一。
   * 可选：受控回归的既有夹具不传 ⇒ 按 `unrestricted`（既有任务行为逐字不变）。
   */
  permissionScope?: string | null;

  /**
   * zx_20261002 M17-①（管子·度量衡）「先读后改」的**共享状态**：本任务内**模型已知内容**的文件集
   * （`read_file` 读过的、`write_file` 自建的/改写的）。键一律 `path.resolve` 归一——
   * 读侧与门禁侧**同一把尺**，否则 `/a/./b.txt` 与 `/a/b.txt` 会被当成两个文件。
   *
   * 同一份 Set 由 `read_file`（入册方）与 `edit_file`（门禁方）共享 ⇒ 这就是"提示词与门禁同源"的载体，
   * 也是「新增持久化枚举值须穷举读取谓词」里那类"两处各写一份就漂"的老形状之反例。
   */
  readFiles: Set<string>;

  /**
   * zx_20261027_1 M4（道德经·知不知，上）：本任务内**只读到部分内容**的文件集（键同为 `path.resolve`）。
   *
   * 与 `readFiles` 的区别是"读没读"与"读全没读全"——`read_file` 分页/超限截断时入册，之后读到末尾即出册。
   * 用途只有一个：收口时把"本次有文件只读了一部分"如实说出来（尤其核验类任务，"没看到"不等于"没有"）。
   * 可选字段：受控回归的既有夹具不建这份集，读侧用 `?.` 兼容。
   */
  truncatedReads?: Set<string>;

  /**
   * zx_20261214_3 B4（M12）：本任务内每文件**已读行区间**（键同为 `path.resolve`；1-based 闭区间）。
   *
   * 与 `truncatedReads` 的区别：后者只说"没读全"，这里记"读到哪几段、总共多少行"——
   * 显式 `offset/limit` 的定向切片是读到一段，不是"只读了部分内容"的灾情；多段拼起来覆盖全文即出册。
   * 越界读（`startLine === 0`）不更新覆盖、不清标记。收口据此给出「已读 X–Y / 共 N 行；续读 offset=…」。
   * 可选：旧夹具不建这份 Map ⇒ 读侧退回 `page.truncated` 语义。
   */
  readCoverage?: Map<string, { totalLines: number; ranges: Array<[number, number]> }>;

  // ---- 原 buildTools 体内的前置闭包（仍定义在 agent-executor.ts，此处只传引用）----
  // zx_20260930 M3-c: `isModuleFilePath` **已从此处移除**——它的真源挪到零依赖的
  // `core/deliverable-types.ts`，工具体与 IPC 两处**直接引用同一个函数**，
  // 不必再靠注入转发（同一规则不再有"注入的那份"与"直接引用的那份"两说）。
  pauseForDecision: (
    decisionType: string,
    question: string,
    options: string[] | null,
    context: Record<string, unknown>,
    /** zx_20261208_1 D7：推荐选项 + 一句理由（`ask_user` 专用；其它暂停路径可省）。 */
    recommendation?: string | null,
  ) => string;
  /**
   * zx_20261030_2 M3（「止」）：`await_subagents` 的**置停**入口。工具层不直接 import 暂停模块——
   * 保持既有的工具/暂停边界，也让受控回归能注入假实现、直接观察调用形状（因由、无 note）。
   */
  pauseTask: typeof import('../pause-task.js').pauseTask;
  approvePathWrite: (resolvedPath: string) => Promise<{ allowed: boolean; reason?: string; response?: string }>;
  /**
   * zx_20261127_4 B1-a「属」：**整篇覆盖一份不在本任务产出账内的既有文档**之前的确认闸。
   *
   * 与 `approvePathWrite` 同一咽喉（`pauseForDecision`）、同一持久化表（`wa_approvals`，`kind='overwrite'`，
   * 指纹 = 目标文件绝对路径），但语义不同：前者问"能不能往这个目录写"，后者问"能不能把别人的文档换掉"。
   *
   * 可选：受控回归的既有夹具不建这条线，读侧 `?.` 兼容 ⇒ 缺省 **不做闸**（旧行为逐字不变）。
   * 生产由 `agent-executor.ts` 注入，见 `approveForeignOverwrite`。
   */
  approveForeignOverwrite?: (
    absPath: string,
    detail: { displayPath: string; oldHeading: string; oldSize: number; newSize: number },
  ) => Promise<{ allowed: boolean; response?: string }>;
  ensureSkillsLoaded: () => Promise<void>;
  /**
   * zx_20261125_2 B2「等」：`yield_to_background` 的**让出入口**（工具层不直接拿控制器）。
   * 执行器注入的实现会记下待恢复的 jobId 并 abort 本轮；受控回归可注入假实现观察调用形状。
   */
  requestBackgroundYield?: (jobId: string, label?: string) => void;

  /**
   * zx_20261004 M8（承 §3「真网络只走注入」）: 设备控制的**传动**（实际下发命令那一跳）。
   * 缺省走 `device.ts` 内的通用 HTTP 件（真机）；受控回归注入假实现 ⇒ **不触网**。
   */
  controlDevice?: DeviceControlTransport;

  /**
   * zx_20261018_2 批一: `view_image` 的**视觉子调用**（盘上图 → 视觉模型 → 文字观察）。
   * 缺省 ⇒ 工具退回"只给元数据 + 如实说看不了"的旧行为（受控回归的老夹具正是这个形态）。
   * 类型只引 `image-describe.ts` 的函数签名——`import type` 编译期擦除，不新增运行时边。
   */
  describeImage?: (p: string) => Promise<import('../image-describe.js').ImageDescribeResult>;

  // ---- 17 个被工具体引用的文件级助手（全部在 agent-executor.ts 另有引用 ⇒ 原地不动、只传引用）----
  ensureDocDeliverable: typeof AE.ensureDocDeliverable;
  checkAcceptanceCriteria: typeof AE.checkAcceptanceCriteria;
  mergePlanModeContext: typeof AE.mergePlanModeContext;
  syncQualityColumn: typeof AE.syncQualityColumn;
  /**
   * zx_20261109_1 B2：命令窗口写入的 run 级合并队列（同步入队，run 结束前统一盘点）。
   * 由 `buildTools` 每 run 新建一份；受控回归可直接构造 `new CommandWriteQueue()` 注入。
   */
  commandWriteQueue: CommandWriteQueue;
  /**
   * zx_20261109_1 B3：内容充分性旁路 LLM 的 **run 级熔断器**——`finalize_task` 门与 run_close 门
   * 共用同一份（`executeTask` 每 run 新建后经此处注入），首条超时即熔断，后续文件不再各等一次。
   * 受控回归可直接注入 `{ tripped:false }` 观察调用形状。
   */
  sufficiencyBreaker: SufficiencyBreaker;
  interruptTask: typeof AE.interruptTask;
  logger: typeof AE.logger;
  archetypeForFile: typeof AE.archetypeForFile;
  formatInsufficiencyReasons: typeof AE.formatInsufficiencyReasons;
  ARTIFACT_WRITE_TOOLS: typeof AE.ARTIFACT_WRITE_TOOLS;
  realOutputEvidence: typeof AE.realOutputEvidence;
  fileSig: typeof AE.fileSig;
  addSideTokens: typeof AE.addSideTokens;
  addSideUsage: typeof AE.addSideUsage;
  checkMCPRegistrationIntegrity: typeof AE.checkMCPRegistrationIntegrity;
  expectedOutputMiss: typeof AE.expectedOutputMiss;
  docValidationTargets: typeof AE.docValidationTargets;
  assessCompletionQuality: typeof AE.assessCompletionQuality;
  completionCapFloors: typeof AE.completionCapFloors;
}
