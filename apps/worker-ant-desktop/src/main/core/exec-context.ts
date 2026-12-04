/**
 * zx_20260921 M8（重构·只动形不动义）: `executeTask` 的**上下文装配段**——把"模型开跑前该看见的一切"
 * 组装成 `messages`：系统提示骨架、工具规矩简报、日期/偏好/记忆/张力事实/沙箱/自治/失败模式、预算说明书、
 * 任务类型引导、项目上下文（含工作目录清单/MCP/术语/通知目录）、历史摘要与尾部回放（含 64K 系统提示保护之外
 * 的那一段：摘要与尾部裁剪）。**本段不负责 64K 截断**——那段仍留在调用方，作用于返回的 `messages` 之上。
 *
 * 搬迁来源：`core/agent-executor.ts` 的 `executeTask` 原 `:1390`–`:1577`，**逐行搬运**，只加函数包裹层、
 * 把外部读值提成参数、缩进整体左移两格，并把"就地拼装"收敛成函数末尾的一次返回。
 *
 * **为什么单独成模块**：本段是 `executeTask` 里**唯一**只读外部状态、产出两个新对象（`messages` 数组与
 * `projectCtx` 字符串）而不就地改写任何跨段累加量的一块。切出去不动任何账，是纯装配。
 *
 * **随结果回传的量（形状如实记）**：计划表原写输出 `{ messages, projectCtx }`，实测**还须回传 `summaryOnly`**
 * ——它在本段算出（"有 LLM 摘要且历史尾超预算 ⇒ 仅用摘要"），下游 `context_watermark` 要把它落库
 * （`summaryOnly` 是水位分项之一）。少回传一个只是把变量藏在模块里、下游读不到，属**形状订正**不是放松。
 * zx_20260930 M7-c 又添**第四个**回传量 `lessonsIds`（`<lessons-learned>` 真入文者的 id，供调用方回执）——
 * 同一道理：藏在本模块里，`use_count` / `injected_memory_ids` / `memory_used_ids_run` 就都记不上它。
 * zx_20261018_2 批三再添 `stablePrefixEnd`：稳定前缀在 `messages` 里的结束下标，供调用方算前缀指纹
 * （`core/context-prefix.ts`）并写进 `run_features`。
 *
 * **本模块运行时 `import` 回 `agent-executor.js`**（`buildBudgetContextBlock` / `classifyTaskGuidance` /
 * `truncateCtx` / 三个 `CTX_*_MAX_CHARS` 常量 / `SYSTEM_PROMPT_BASE`）——与 `core/jobs/ai-task.ts` ↔
 * `agent-executor.js`、`core/exec-claim.ts` ↔ `agent-executor.js` 的既有双向引用**同形**（那两个环已长期存在且在跑）。
 * 搬的是**调用点**，这些符号的真源**仍在执行体一处**，本模块**未复制第二份**。
 * 它们只在函数体内被读，不在本模块顶层求值 ⇒ ESM 环里的 TDZ 不会触发。
 *
 * zx_20261018_2 批三「见省」：**块序一处真源**（`CONTEXT_BLOCK_ORDER`）。此前块按"攒到哪写到哪"的顺序
 * push，任何一次条件块挪位都会把稳定前缀悄悄打散——前缀缓存失效既无日志也无判据（名实不符：嘴上说省
 * token，实际每次全量重算）。现在装配只往 `blocks` 收集内容，**物化次序**由常量唯一决定；稳定前缀
 * （`STABLE_PREFIX_BLOCKS`，同一项目、不同任务重跑时应逐字节相同）与任务相关块**不得交错**。
 */
import fs from 'node:fs';
import path from 'node:path';
import type Database from 'better-sqlite3';
import type { CoreMessage } from 'ai';
import { isComplexOrPlanish, type AdaptiveStrategy, type ComplexityLevel, type TaskArchetype } from './task-archetype.js';
import { readBoolSetting } from './settings-bool.js';
import { createLogger } from './logger.js';
import { buildSelfRulesBlock, readSelfEvolveRules } from './self-evolve.js';
// zx_20261201_3 C4-a：同一 thread 的最近结论（有界回放，只含结论）。
import { renderThreadReplay } from './thread-events.js';
// zx_20260930 M5: 失败模式的**类型名**与写侧同引一处（原为写在本文件 SQL 里的裸字面量）。
//   读写分家时两侧各写一个近义串（拼法不同）都"没错"，查询恒空而无人报错——故名字只定义一次。
//   本文件内**不留**该名字的任何副本（连注释里都不写），免得日后有人照着抄成一个串。
import { MEM_TYPE_FAILURE_KNOWLEDGE } from './memory-constants.js';
import { buildToolConstraintBrief } from './tool-guards.js';
import { generateTensionContext, generateContradictionContext, getTensions } from './tension-engine.js';
import { generateFactSnapshot } from './world-snapshot.js';
import { getToolUsageHint } from './feedback-engine.js';
// zx_20261029_1「知」: 项目须知是"模型读工作目录一次生成的代码仓快照"，与术语/画像不同源。
import { loadProjectBrief, renderProjectBrief } from './project-brief.js';
import { extractPlanBoundaries } from './plan-boundaries.js';
import { resolvePlanDocRows } from './task-accounting.js';
// zx_20261112_1 B2「任」: 岗位注入只引岗位模块真源（有界块 + 已采纳经验）。
import {
  DISPATCH_POSITION_KEY,
  POSITION_DISPATCH_SUMMARY_MAX,
  narrowSandboxScope,
  positionBlockDetail,
  selectPositionLessonsForInjection,
  type Position,
  type PositionBlockItem,
  resolveTaskPosition,
  sanitizeDispatchPosition,
} from './positions.js';
// zx_20261120_3 M4「积·技」：已批准岗位技能名（只列名字，步骤按需经 skill 工具取）。
import { approvedPositionSkillNames } from './position-skills.js';
// zx_20261204_2 S4「见」：已批准项目技能进执行上下文（只列名字，步骤由 `skill` 工具按需取）。
import { approvedProjectSkillNames } from './project-skills.js';
import { estimateTokensFromChars } from './token-estimate.js';
// zx_20261122_3 M3「随」: 对端随单带来的项目知识卡（≤5 张 / ≤150 token，零注入当无键）。
import {
  DISPATCH_KNOWLEDGE_CONTEXT_KEY,
  renderDispatchKnowledgeBlock,
  sanitizeDispatchKnowledge,
} from './cross-node-knowledge.js';
import { truncateHistoryTail, contentChars } from './context-compaction.js';
// zx_20261204_8 S6「简·留」：被裁掉的历史原文副本落本机 SQLite，换 `ctx:<handle>` 句柄（fail-open）。
import {
  CONTEXT_PAYLOAD_HANDLE_PREFIX,
  contextPayloadStoreEnabled,
  storeContextPayload,
} from './context-payloads.js';
// zx_20261204_10 S6：S5 压缩层接进历史尾部（默认 shadow，只记账不改模型输入）。
import { compressKeptHistory, readContextCompressMode, writeContextCompressStats } from './context-compress-wire.js';
import {
  buildBudgetContextBlock, classifyTaskGuidance, truncateCtx,
  CTX_HISTORY_TAIL_MAX_CHARS, CTX_MEMORY_MAX_CHARS, CTX_PROJECT_MAX_CHARS, SYSTEM_PROMPT_BASE,
} from './agent-executor.js';
import type { AgentContext } from './agent-executor.js';

const logger = createLogger('exec-context');

/**
 * 上下文块序（**唯一定义处**）。顺序即物化顺序，任一块可有 0..N 条 system 消息。
 * 前五项是**稳定前缀**：同一项目、不同任务重跑时应逐字节相同 ⇒ 供应商侧前缀缓存可命中。
 * 其后各项含任务/时间/记忆等易变内容；`history` 由本段末尾特殊物化（要记区间、要裁剪）。
 */
export const CONTEXT_BLOCK_ORDER = [
  // —— 稳定前缀开始 ——
  'system_prompt',
  'tool_brief',
  'user_prefs',
  'project_stable',
  // zx_20261029_1「知」：须知随项目而稳（同仓不同任务逐字节相同），故留在稳定前缀内、紧随项目上下文。
  'project_brief',
  'sandbox',
  // zx_20261027_3 M4「批了就用」：人工批准的自我优化规则——与项目/任务无关，属稳定前缀。
  'self_rules',
  // —— 稳定前缀结束 ——
  // zx_20261112_1 B2「任」: 岗位块随**任务**而变（不同任务指派不同岗位），故在稳定前缀之外。
  'position',
  // zx_20261204_2 S4「见」: 本项目已批准的可调用技能（只列名字，≤5 个；随项目而变）。
  'project_skills',
  // zx_20261122_3 M3「随」: 随单知识（跨机派来的 ≤5 张卡）——同样随任务而变。
  'dispatch_knowledge',
  // zx_20261203_7 S1-C「界」: 所属方案的全局边界（非目标 + 受控仓库）——随任务（scheme_ref）而变。
  'plan_boundaries',
  'autonomy',
  'tension',
  'memory',
  'success',
  'lessons',
  'budget',
  'guidance',
  'planning',
  'task_line',
  'current_date',
  // zx_20261201_3 C4-a：同一 thread 的最近结论（有界；不含附件原文）。
  'thread',
  'history',
] as const;
export type ContextBlock = (typeof CONTEXT_BLOCK_ORDER)[number];

/** 稳定前缀的块名（须是 `CONTEXT_BLOCK_ORDER` 的**严格前缀**；rr 逐项核对）。 */
export const STABLE_PREFIX_BLOCKS = [
  'system_prompt', 'tool_brief', 'user_prefs', 'project_stable', 'project_brief', 'sandbox', 'self_rules',
] as const satisfies readonly ContextBlock[];
const LAST_STABLE_BLOCK: ContextBlock = STABLE_PREFIX_BLOCKS[STABLE_PREFIX_BLOCKS.length - 1];

export interface TaskContextAssembly {
  /** 装配好的对话上下文。调用方**按引用继续推进**（验收标准、需求卡、上游要求、本轮 user 消息都在其后追加）。 */
  messages: CoreMessage[];
  /** 项目上下文全文（`当前任务` 行 + `<project-context>` 内的那份，未截断前）——下游水位要它的字符数。 */
  projectCtx: string;
  /** "有 LLM 摘要且历史尾超预算 ⇒ 仅用摘要不回放整条尾"。下游 `context_watermark` 分项。 */
  summaryOnly: boolean;
  /**
   * zx_20260930 M7-c：本段 `<lessons-learned>` **真推入上下文**的 procedural 记忆 id（0～3 条，空数组=本段未注入）。
   * 消费者在调用方：与 `memoryContext` 的 `accessedIds` 同路回执——`recordAccess` + 并入
   * `injected_memory_ids` 与 `memory_used_ids_run`。本模块**只回传、不落库**（保持纯装配）。
   */
  lessonsIds: string[];
  /**
   * zx_20261113_1 B3「用」：本次岗位块**真进文**的条目（说明/规范/技能/知识/可迁移经验）。
   * 调用方据此写注入账（`source='position'`）与 `context_json.injected_position` 快照；
   * 本模块只回传、不落库（与 `lessonsIds` 同一纪律）。
   */
  positionInjections: PositionBlockItem[];
  /** 岗位块真进文的全文（空串＝未注入）；调用方据此判断是否被预算整段裁掉。 */
  positionText: string;
  /** zx_20261204_2 S4：项目技能块真进文的条目（`ref_id=skill:<name>`；只含名字）。 */
  projectSkillInjections: Array<{ ref_id: string; chars: number }>;
  /** 项目技能块真进文的全文（空串＝未注入）。 */
  projectSkillText: string;
  /**
   * zx_20261115_1 M1：本任务岗位允许的工具名（空数组＝岗位未设白名单，沿用形态默认面）。
   * 调用方（`agent-executor`）用它把工具面**再收一刀**——只做交集，绝不救回形态档外的工具。
   */
  positionTools: string[];
  /**
   * zx_20261018_1 批七「账」：本段装配出的四源字符数（system/memory/knowledge/history），
   * 调用方补上 tools/user/output 即得七源分账。`memory + knowledge` 恰等于 `memoryContext.length`
   * （knowledge 是 memory 块里的一节，**不重复计**）。
   */
  sections: { system: number; memory: number; knowledge: number; history: number };
  /**
   * zx_20261204_8 S7「账」：本段装配**真的落盘了原文副本**的句柄（空数组＝没裁/没落盘/被开关停用）。
   * 调用方据此写注入账单的 `dropped` 侧（`source_hint = ctx:<handle>`）——句柄只在真落盘时出现，
   * 账上没有句柄就不许暗示可取回（与 S6 的 fail-open 同一条纪律）。本模块只回传、不落库。
   */
  contextHandles: Array<{ handle: string; chars: number; bytes: number; dropped: number }>;
  /** 历史段在 `messages` 里的区间 `[start, end)`——全局预算要裁历史时按这个区间从前往后丢。 */
  historyRange: { start: number; end: number; noteIndex: number };
  /**
   * zx_20261018_2 批三：稳定前缀在 `messages` 里的**结束下标**（区间 `[0, stablePrefixEnd)`）。
   * 调用方据此算前缀指纹（只记"前缀是否复用"，**不写"缓存命中"**——那是供应商侧的事实，本机看不到）。
   */
  stablePrefixEnd: number;
}

/**
 * 装配模型开跑前的上下文。**纯读 + 纯拼装**：只写本函数自己新建的对象（`messages` 数组 / `projectCtx`
 * 字符串 / `lessonsIds` 数组 / `blocks` 容器），不改任何任务行、不落库（唯一的例外是段内既有的
 * `dynamic import('./sandbox.js')` 与 `fs.readdirSync` 读目录）。zx_20260930 M7-c 添了第三个回传量
 * `lessonsIds`——它同样只是**新数组**，记账（`recordAccess` + 两个 union）由调用方做。
 */
/**
 * zx_20261203_7 S1-C：读方案任务的第一份可读文档（有界 ≤2MB）；无/不可读 ⇒ null。
 *
 * 取文档口与方案回填同源（`resolvePlanDocRows`），不另造一套"方案文档在哪"的判据。
 */
function readPlanMarkdown(db: Database.Database, planTaskId: string): string | null {
  try {
    for (const row of resolvePlanDocRows(db, planTaskId)) {
      const p = row.file_path;
      if (!p) continue;
      try {
        const st = fs.statSync(p);
        if (!st.isFile() || st.size > 2 * 1024 * 1024) continue;
        return fs.readFileSync(p, 'utf-8');
      } catch { continue; }
    }
  } catch { /* 取文档失败 ⇒ 不加边界块 */ }
  return null;
}

export async function buildTaskContext(o: {
  ctx: AgentContext;
  db: Database.Database;
  taskId: string;
  projectId: string;
  project: Record<string, unknown> | undefined;
  workingDir: string;
  title: string;
  description: string;
  archetype: TaskArchetype;
  adaptiveStrategy: AdaptiveStrategy;
  complexityLevel: ComplexityLevel;
  userPrefs: string;
  memoryContext: string;
  /** zx_20261101_2 M5：本次记忆预算（自适应；缺省 = `CTX_MEMORY_MAX_CHARS`，旧调用点不变）。 */
  memoryBudgetChars?: number;
  /** 记忆块里「项目域知识」那一节的原文（`buildMemoryContext().knowledgeText`）——分账时从记忆源里拆出来。 */
  memoryKnowledgeText?: string;
  successContext: string;
  subagentSystemPrompt: string | undefined;
  projCtxJson: Record<string, unknown>;
  maxTokens: number;
  maxCost: number;
  costSrc: 'task' | 'project' | 'none';
  costGateActive: boolean;
  historySummary: string;
  recentConversations: Array<{ role: string; content: string }>;
}): Promise<TaskContextAssembly> {
  const {
    ctx, db, taskId, projectId, project, workingDir, title, description, archetype, adaptiveStrategy,
    complexityLevel, userPrefs, memoryContext, memoryKnowledgeText, successContext, subagentSystemPrompt, projCtxJson,
    maxTokens, maxCost, costSrc, costGateActive, historySummary, recentConversations,
    memoryBudgetChars = CTX_MEMORY_MAX_CHARS,
  } = o;

  // 块容器：先把内容按 key 收集，末尾**一次性**按 `CONTEXT_BLOCK_ORDER` 物化。
  //   `add` 的类型是 `ContextBlock` ⇒ 新增块但忘了登记顺序 = 编译期错（不由人肉记序）。
  const blocks = new Map<ContextBlock, string[]>();
  // zx_20261113_1 B3「用」：岗位条目级注入明细（只在岗位块真进文时非空）。
  let positionInjections: PositionBlockItem[] = [];
  let positionText = '';
  let projectSkillInjections: Array<{ ref_id: string; chars: number }> = [];
  let projectSkillText = '';
  /**
   * zx_20261115_1 M1「职」：岗位的**执行约束**（沙箱档 / MCP 白名单 / 工具面）在此一次取定。
   *
   * 次序要紧：MCP 装配（下方 20 余行）与沙箱装配都在岗位块注入之前。若仍等到岗位块那段才读，
   * 前两处只能读到"项目默认"⇒ 岗位设置形同虚设（"做了没用上"的经典形态）。
   *
   * 读不到 / 未指派 ⇒ `null`：沙箱原样继承项目、MCP 不筛、工具面不收——与今日逐字节一致。
   */
  let positionRow: Position | null = null;
  /** zx_20261115_1 M5：本机未指派岗位时，对端随单带来的工具白名单（远端同样收窄）。 */
  let remotePositionTools: string[] = [];
  /** zx_20261201_3 C4-a：本任务挂的 thread（空串＝没有跨端线程，行为与今日逐字一致）。 */
  let threadId = '';
  /** zx_20261203_7 S1-C：本任务关联的方案任务（`scheme_ref.plan_task_id`，空串＝无方案）。 */
  let schemeRefPlanTaskId = '';
  try {
    const prow = db.prepare('SELECT position_id, context_json FROM wa_tasks WHERE id = ?').get(taskId) as
      | { position_id?: string | null; context_json?: string | null }
      | undefined;
    const cj = JSON.parse(String(prow?.context_json ?? '{}')) as Record<string, unknown>;
    threadId = typeof cj.thread_id === 'string' ? cj.thread_id.trim() : '';
    const sr = cj.scheme_ref as { plan_task_id?: unknown } | undefined;
    schemeRefPlanTaskId = typeof sr?.plan_task_id === 'string' ? sr.plan_task_id.trim() : '';
    const pid0 = String(prow?.position_id ?? '').trim();
    if (pid0) positionRow = resolveTaskPosition(db, projectId, pid0);
    if (!positionRow) {
      remotePositionTools = sanitizeDispatchPosition(cj[DISPATCH_POSITION_KEY])?.tools ?? [];
    }
  } catch { positionRow = null; }
  const add = (k: ContextBlock, content: string): void => {
    const arr = blocks.get(k);
    if (arr) arr.push(content); else blocks.set(k, [content]);
  };

  add('system_prompt', SYSTEM_PROMPT_BASE);
  // zx_20260915 M5/P0-7：工具能力与限制简报——**把规矩告诉模型，别让模型去猜**（本条是根治）。
  // 独立一条 system 消息（而非写进 SYSTEM_PROMPT_BASE）：白名单条数由 SAFE_READONLY_COMMANDS 派生，
  // 写进模板常量就得落成字面量，下一轮换集即假（"只为下一轮"的哑雷）。
  // 受 `engine.shell_advice_honest` 门控（关 ⇒ 不注入，判据仍可被回归直调）。
  try {
    if (readBoolSetting(db, 'engine.shell_advice_honest')) {
      add('tool_brief', buildToolConstraintBrief());
    }
  } catch { /* 简报失败不影响执行 */ }
  if (userPrefs) {
    add('user_prefs', userPrefs);
  }

  // 项目上下文注入。**任务行单独拆出**（批三）：`当前任务` 随任务变，留在稳定前缀里会让缓存恒失效；
  //   `projectCtx` 的回传值仍保留完整两段（下游水位按原口径计量），拆出的任务行在 `task_line` 块物化。
  const taskLine = `当前任务: ${title}`;
  let projectCtx = `${taskLine}\n工作目录: ${workingDir}`;
  // 工作目录已有内容（帮助Agent了解目录结构）
  try {
    const dirEntries = fs.readdirSync(workingDir, { withFileTypes: true }).slice(0, 30);
    const dirs = dirEntries.filter(d => d.isDirectory() && !d.name.startsWith('.')).map(d => `${d.name}/`);
    const files = dirEntries.filter(d => d.isFile() && !d.name.startsWith('.')).map(d => d.name);
    if (dirs.length || files.length) {
      projectCtx += `\n目录内容: ${[...dirs.slice(0, 8), ...files.slice(0, 12)].join(', ')}${dirEntries.length > 30 ? '...' : ''}`;
    }
  } catch {}
  // MCP服务感知
  try {
    const mcpList = db.prepare(
      "SELECT d.name FROM wa_deliverables d WHERE d.project_id = ? AND d.type = 'mcp' AND d.status IN ('registered','running')"
    ).all(projectId) as Array<{ name: string }>;
    // zx_20261115_1 M1：岗位设了 MCP 白名单就**只列白名单内的**；未设（空数组）⇒ 项目全部，
    //   与今日逐字节一致。只做收窄，不新增项目里没有的 MCP。
    const allowMcp = positionRow?.mcp ?? [];
    const visible = allowMcp.length > 0 ? mcpList.filter((s) => allowMcp.includes(s.name)) : mcpList;
    if (visible.length > 0) projectCtx += `\n可用的MCP服务: ${visible.map(s => s.name).join(', ')}`;
  } catch {}
  // 语言游戏（项目术语）
  if (projCtxJson.language_game) {
    const lg = projCtxJson.language_game as { terminology?: Record<string,string>; conventions?: string[] };
    if (lg.terminology && Object.keys(lg.terminology).length > 0) {
      projectCtx += '\n项目术语: ' + Object.entries(lg.terminology).map(([k,v]) => `${k}→${v}`).join(', ');
    }
    if (lg.conventions && lg.conventions.length > 0) {
      projectCtx += '\n编码约定: ' + lg.conventions.join('; ');
    }
  }
  // 通知目录
  const notifyDir = process.env.NOTIFICATION_PAYLOAD_DIR || path.join(ctx.dataDir, 'notification_payloads');
  projectCtx += `\n通知目录(F3): ${notifyDir}`;
  // zx_20260904_4 T2 (2026-09-04): 项目上下文上限（目录清单/描述超长不再无限拖首部）
  const projectStable = projectCtx.slice(taskLine.length + 1);
  add('project_stable', truncateCtx(`<project-context>${projectStable}</project-context>`, CTX_PROJECT_MAX_CHARS, '项目上下文'));

  // zx_20261029_1「知」：项目须知（模型读仓一次生成）。**按内容判**——`brief` 来自 `brief_json`，
  //   重跑失败保留上一份成功须知；从未成功过 ⇒ 不出块（不让空壳占位）。渲染侧自带上限，只整行取舍。
  try {
    const stored = loadProjectBrief(db, projectId);
    if (stored?.brief) {
      // zx_20261111_1：注入面标注的是**上次成功**生成时刻，不拿最近一次失败尝试的时间冒充。
      const rendered = renderProjectBrief(stored.brief, stored.generatedAt || stored.updatedAt);
      if (rendered) add('project_brief', `<project-brief>\n${rendered}\n</project-brief>`);
    }
  } catch { /* 须知注入失败不影响执行 */ }

  // 沙箱模式感知（sandbox.getSandboxPrompt）
  try {
    // zx_20261115_1 M1：岗位沙箱档**只能调严**——`narrowSandboxScope` 取两者更严者，
    //   岗位设 `workspace` 不能把项目的 `strict` 放宽（安全闸不交给可随意编辑的文本字段）。
    const sandboxMode = narrowSandboxScope((project?.sandbox_mode as string) || 'workspace', positionRow?.sandboxScope ?? '');
    const { getSandboxPrompt } = await import('./sandbox.js');
    const sandboxPrompt = getSandboxPrompt(sandboxMode);
    if (sandboxPrompt) add('sandbox', sandboxPrompt);
  } catch {}

  // zx_20261027_3 M4「批了就用」：人工批准的自我优化规则真进 system。
  //   超预算**整条丢弃**（`buildSelfRulesBlock` 只整条取舍，绝不截半条），并如实记一行日志。
  try {
    const rules = readSelfEvolveRules(db);
    const block = buildSelfRulesBlock(rules);
    if (block.text) add('self_rules', block.text);
    if (block.dropped > 0) logger.warn(`自我优化规则超出上下文预算，本次丢弃 ${block.dropped} 条（未截半条）`);
  } catch { /* 规则注入失败不影响执行 */ }

  // zx_20261112_1 B2「任」：任务指派的岗位注入（≤1200 字，只取前 3 条已采纳经验）。
  //   未指派 ⇒ 不出块（与既有上下文逐字节相同）；岗位停用 / 项目解绑 ⇒ 下一轮自然为空（历史任务不改）。
  try {
    const trow = db.prepare('SELECT position_id, context_json FROM wa_tasks WHERE id = ?').get(taskId) as
      | { position_id?: string | null; context_json?: string | null }
      | undefined;
    const pid = String(trow?.position_id ?? '').trim();
    if (pid) {
      const position = resolveTaskPosition(db, projectId, pid);
      if (position) {
        // zx_20261113_1 B3：只注入「已采纳 ∧ 可迁移 ∧ 未晋升」的经验；摘要候选永远不进岗位块。
        // zx_20261115_1 M2「用」：按**本次任务文本**挑最相关的经验（无文本回退时间序，行为不变）。
        const detail = positionBlockDetail(
          position,
          selectPositionLessonsForInjection(db, pid, undefined, `${title}\n${description}`),
          undefined,
          approvedPositionSkillNames(db as never, pid),
        );
        if (detail.text) {
          add('position', detail.text);
          positionText = detail.text;
          positionInjections = detail.items;
        }
      }
    } else {
      // zx_20261112_1 B5：本机未指派岗位时，才用**对端派来的岗位摘要**（≤600，名称+说明+规范；
      //   知识/经验从不出本机）。本机已指派 ⇒ 不叠加两套岗位说明。
      // zx_20261113_1 B3：对端摘要不记入本机岗位注入账（它不是本机岗位的知识，记了会污染 ROI）。
      let remote: ReturnType<typeof sanitizeDispatchPosition> = null;
      try {
        const ctxJson = JSON.parse(String(trow?.context_json ?? '{}')) as Record<string, unknown>;
        remote = sanitizeDispatchPosition(ctxJson[DISPATCH_POSITION_KEY]);
      } catch { remote = null; }
      if (remote) {
        const body = remote.summary.trim();
        const block = `${`【岗位·来自对端】${remote.name}`}${body ? `\n${body}` : ''}`;
        add('position', block.slice(0, POSITION_DISPATCH_SUMMARY_MAX + 40));
      }
    }
  } catch { /* 岗位注入失败不影响执行 */ }

  // zx_20261204_2 S4「见」：本项目**已批准**的可调用技能只列名字（不列步骤；步骤由 `skill` 工具按需取）。
  //   预算 ≤120 token、≤5 个名字；超预算**整块跳过**（不截半个名字），并记账给 ROI/账本。
  try {
    if (projectId) {
      const trow = db.prepare('SELECT position_id FROM wa_tasks WHERE id = ?').get(taskId) as { position_id?: string | null } | undefined;
      const pid = String(trow?.position_id ?? '').trim();
      const posNames = new Set(pid ? approvedPositionSkillNames(db as never, pid) : []);
      const names = approvedProjectSkillNames(db as never, projectId)
        .filter((n) => !posNames.has(n))
        .slice(0, 5);
      if (names.length > 0) {
        const line = `【项目技能（用 skill 工具调用）】${names.join('、')}`;
        if (estimateTokensFromChars(line.length) <= 120) {
          add('project_skills', line);
          projectSkillText = line;
          projectSkillInjections = names.map((name) => ({ ref_id: `skill:${name}`, chars: name.length }));
        } else {
          logger.warn({ taskId, count: names.length }, '项目技能块超 120 token ⇒ 整块跳过（不截半个名字）');
        }
      }
    }
  } catch { /* 项目技能注入失败不影响执行 */ }

  // zx_20261122_3 M3「随」：对端随单带来的项目知识卡。
  //   只读本任务 context（**不读**本机项目卡表——远端任务在 relay 项目里，本机卡与它无关）；
  //   块硬预算 ≤150 token，超预算整张丢弃；无键 ⇒ 零注入（旧任务上下文逐字节不变）。
  try {
    const krow = db.prepare('SELECT context_json FROM wa_tasks WHERE id = ?').get(taskId) as
      | { context_json?: string | null }
      | undefined;
    const kctx = JSON.parse(String(krow?.context_json ?? '{}')) as Record<string, unknown>;
    const cards = sanitizeDispatchKnowledge(kctx[DISPATCH_KNOWLEDGE_CONTEXT_KEY]);
    const block = renderDispatchKnowledgeBlock(cards);
    if (block.text) add('dispatch_knowledge', block.text);
  } catch { /* 随单知识注入失败不影响执行 */ }

  // zx_20261203_7 S1-C「界」：所属方案的**全局边界**（非目标 + 受控仓库）。
  //   任务从方案里程碑分节启动时，题面只有那一节；全局非目标（如「不改造老小程序(mp/)」）会漏掉。
  //   真标本 S6 因此把废弃的 mp 当成"三端"之一改了。读不到方案 ⇒ 不加块（逐字回旧）。
  if (schemeRefPlanTaskId) {
    try {
      const md = readPlanMarkdown(db, schemeRefPlanTaskId);
      const bounds = md ? extractPlanBoundaries(md) : null;
      if (bounds?.text) {
        add('plan_boundaries', `<plan-boundaries>\n以下是所属方案的全局边界（所有里程碑适用），本轮不得越界；如确需改动被排除项，先向用户确认：\n${bounds.text}\n</plan-boundaries>`);
      }
    } catch { /* 读不到方案 ⇒ 不加块（行为与旧一致） */ }
  }

  // A1.3: 自治模式感知（autonomous_mode + backlog 链）
  try {
    const autoProj = db.prepare('SELECT autonomous_mode, context_json FROM wa_projects WHERE id = ?').get(projectId) as { autonomous_mode: string; context_json: string } | undefined;
    if (autoProj?.autonomous_mode && autoProj.autonomous_mode !== 'off') {
      const autoCtx = JSON.parse(autoProj.context_json || '{}');
      const backlog = (autoCtx.backlog as string[]) || [];
      const chainDepth = (autoCtx.autonomous_chain_depth as number) || 0;
      const autoParts = [`[自治模式] 当前项目处于自治模式(${autoProj.autonomous_mode})。`];
      if (backlog.length > 0) autoParts.push(`项目待办列表(backlog)剩余${backlog.length}项:\n${backlog.map((b, i) => `${i + 1}. ${b}`).join('\n')}`);
      autoParts.push(`当前自治链深度: ${chainDepth}/3（达到3将停止自动创建任务）。`);
      add('autonomy', autoParts.join('\n'));
    }
  } catch {}

  // C3: 架构张力上下文 + 矛盾论主要矛盾 + 实事求是事实快照
  try {
    const tensionCtx = generateTensionContext(db, projectId);
    if (tensionCtx) add('tension', tensionCtx);
    const contradictionCtx = generateContradictionContext(db, projectId);
    if (contradictionCtx) add('tension', contradictionCtx);
    // zx_20260904_7 优化② (2026-09-04): 张力 position → 可执行引导（数值阈值映射为指令）
    try {
      const tensions = getTensions(db, projectId);
      const guide: string[] = [];
      const ctrl = tensions['autonomy-vs-control']?.position; // 右=人工控制
      if (ctrl != null) {
        if (ctrl >= 70) guide.push('张力[自治vs可控]偏"人工控制"：目标/口径/风险操作不明确时先 ask_user 确认（多一步确认优于自行决策）。');
        else if (ctrl <= 20) guide.push('张力[自治vs可控]偏"Agent自治"：低风险推进可自主决策，仅重大不可逆操作才 ask_user。');
      }
      const qual = tensions['speed-vs-quality']?.position; // 右=高质量
      if (qual != null) {
        if (qual >= 70) guide.push('张力[速度vs质量]偏"高质量"：收尾前确保产出/测试可验证，勿过早 finalize（先 write_file 落产出并自测）。');
        else if (qual <= 30) guide.push('张力[速度vs质量]偏"快速"：聚焦核心目标、减少过度打磨，完成后及时 finalize。');
      }
      if (guide.length > 0) add('tension', `<tension-guide>\n${guide.join('\n')}\n</tension-guide>`);
    } catch { /* 张力引导失败不阻塞 */ }
    const factSnapshot = await generateFactSnapshot(db, projectId);
    if (factSnapshot) add('tension', factSnapshot);
  } catch {}

  if (memoryContext) {
    // zx_20260930 M7-a（米勒/巴德利·工作记忆 + 道德经·知止）: **预算双闸合一**。
    //   此处原有第二道闸 `truncateCtx(memoryContext, CTX_MEMORY_MAX_CHARS, '记忆上下文')`——它按**位**掐尾，
    //   而 `memory-context.ts` 里 `add(...)` 的段序把**最贴当下任务的段**正好放在末尾
    //   （工作记忆/已知盲区/负空间/复盘教训/心中贼/验收失败预警 皆为 high，见 MEM_SECTION_PRIORITY）
    //   ⇒ 预算一满就先把这几段整段掐掉，且掐掉的是**哪几段**用户与模型都无从得知。
    //   真源侧早已按**段优先级**整段取舍，并如实标注「已省略 N 段：…」——那里才是按值的那把尺。
    //   两道闸并存 = 同一条记忆块的预算有**两个**执行点，且后一道按位覆盖前一道的按值结果（方案 §1.4 病根）。
    //   故**撤掉这道闸**：真源产出什么，装配就原样推入。预算真源是 `memory-budget.ts` 的
    //   `memoryBudgetCharsFor`（zx_20261101_2 M5 起随窗口/任务体量自适应；调用方经 `memoryBudgetChars`
    //   传入，缺省仍为 `CTX_MEMORY_MAX_CHARS`），它只在真源侧**生效**；此处仅**审计**越界。
    //   越界只可能来自"保底支"——单段即超上限（`selectMemorySections` 到 `alive.size <= 1` 停手），
    //   生产各段文本上界皆远小于有效预算 ⇒ 生产不可达（rr_zx_20260929 D-2 已把这一支如实钉住）。
    //   故此处如实告警，而非在装配层再按位补一刀（补刀会把"如实越界"改写成"静默截断"，更坏）。
    if (memoryContext.length > memoryBudgetChars) {
      logger.warn(
        { taskId, chars: memoryContext.length, budget: memoryBudgetChars },
        '记忆上下文超出预算（保底支：单段即超上限）——原样推入，不在装配层按位补刀',
      );
    }
    add('memory', memoryContext);
  }
  if (successContext) {
    add('success', successContext);
  }

  // 失败模式感知 + 经验注入（3.2/3.3 实事求是）—— B2 (2026-08-31) 移除范例上下文双注入（保留 buildMemoryContext 内唯一注入）
  // zx_20260930 M7-c（赫布·一起激发的神经元连在一起 / 王阳明·知行合一）: `<lessons-learned>` 是**真入文**的一段
  //   （作为 system 消息推给模型、被模型读过），却**不回执**：既不 `recordAccess`（`use_count`/`last_used_at` 不动），
  //   也不进 `injected_memory_ids`。后果是**被用过却被记成没用过**——强化信号整条丢失，且下个 run 的
  //   `buildMemoryContext` 跨 run 排除集也认不出它们（同一段经验反复被当"新"注入）。
  //   本模块**保持纯读**（不改任务行、不落库），只把"真入文的 id"随结果**回传**，由执行体统一记账
  //   （与 `accessedIds` 同一处理方式，见 TaskContextAssembly.lessonsIds）。
  const lessonsIds: string[] = [];
  try {
    if (ctx.memory) {
      // zx_20260906 批2: lessons-learned 剔除已由 buildMemoryContext 注入的 procedural（全文去重，不重复占 token）。
      // 已入文集合读 context_json.injected_memory_ids（含本 run 与前序 run 的 union，见 buildMemoryContext 持久化）
      const injectedIds = new Set<string>();
      try {
        const pctx = JSON.parse((db.prepare('SELECT context_json FROM wa_tasks WHERE id = ?').get(taskId) as { context_json: string } | undefined)?.context_json || '{}') as { injected_memory_ids?: unknown };
        const arr = pctx.injected_memory_ids;
        if (Array.isArray(arr)) for (const id of arr) injectedIds.add(String(id));
      } catch { /* 忽略 */ }
      const deduped = ctx.memory.retrieveByType('procedural', projectId, 5).filter((m) => !injectedIds.has(String(m.id)));
      const lessons = deduped.slice(0, 3);
      if (lessons.length > 0) {
        add('lessons', `<lessons-learned>\n过往任务中积累的经验：\n${lessons.map(m => `• ${m.content}`).join('\n')}\n</lessons-learned>`);
        // 取**推入的那三条**（`lessons`，非 `deduped`）——与上面 `slice(0, 3)` 同源，与文案里列出的条目逐条对齐。
        for (const m of lessons) lessonsIds.push(String(m.id));
      }
    }
    const failModes = db.prepare('SELECT content FROM wa_memories WHERE project_id = ? AND memory_type = ? ORDER BY created_at DESC LIMIT 3').all(projectId, MEM_TYPE_FAILURE_KNOWLEDGE) as Array<{ content: string }>;
    if (failModes.length > 0) {
      add('lessons', `<failure-awareness>\n本项目的失败模式（避免重蹈覆辙）：\n${failModes.map(f => `• ${f.content.slice(0, 120)}`).join('\n')}\n</failure-awareness>`);
    }
  } catch {}
  // zx_20260910_5 M2 (X4) / zx_20260910_6 M1-M4: 说明书整块提取为可测导出纯函数（见文件上方 buildBudgetContextBlock）。
  // 名可名：说明书必须写规则真实的玩法，且"有没有金额闸"这件事必须在**渲染结果**里可验证，不能只在源码里"看起来有条件"。
  add('budget', buildBudgetContextBlock({ maxTokens, maxCost, costSrc, costGateActive }));

  // 任务类型引导 + 自适应优先工具（6种原型）
  const taskGuidance = classifyTaskGuidance(title + ' ' + description);
  if (taskGuidance) {
    add('guidance', taskGuidance);
  }
  if (adaptiveStrategy.priorityTools.length > 0) {
    add('guidance', `[任务类型: ${adaptiveStrategy.label}] 优先使用工具: ${adaptiveStrategy.priorityTools.join(', ')}`);
  }
  // 意义即使用：注入高失败率工具警示
  try {
    const toolHint = getToolUsageHint(db, projectId, archetype);
    if (toolHint) add('guidance', toolHint);
  } catch {}

  // 规划建议 / 子 Agent 提示
  // D1 (2026-09-03_1): 复杂/规划类任务启动引导——建议先 enter_plan_mode 分解，避免无界探索
  // zx_20261002 M5: 判据由内联改为 `isComplexOrPlanish` **一处真源**——同一把尺现同时供
  //   启动路的"到点即拆"（`ai-task` 处理器）取用，两处不会再各说各话。
  try {
    if (isComplexOrPlanish(complexityLevel, title, description)) {
      add('planning', '建议：本任务较复杂/属规划方案类。若任务目标尚需拆解，请先调用 enter_plan_mode 用 create_task 分解为子任务（可设 depends_on 依赖与优先级），规划完成后 exit_plan_mode 再逐步执行；避免无界探索、空耗预算。');
    }
  } catch { /* 引导失败不影响执行 */ }
  // 子Agent类型 systemPrompt 注入
  if (subagentSystemPrompt) add('planning', subagentSystemPrompt);

  // 任务上下文（批三从原项目上下文拆出，见上）
  add('task_line', taskLine);
  // 当前日期注入（Agent写产出物/报告需准确日期）
  const now = new Date();
  const weekdays = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];
  add('current_date', `<current-date>今天是 ${now.getFullYear()}-${String(now.getMonth()+1).padStart(2,'0')}-${String(now.getDate()).padStart(2,'0')} (${weekdays[now.getDay()]})。在产出物、报告、文件名中使用此准确日期，不要凭记忆猜测。</current-date>`);

  // zx_20261201_3 C4-a：同一 thread 的最近结论（有界、无附件原文）——端切换时接得上话。
  if (threadId) {
    try {
      const replay = renderThreadReplay(db as unknown as Parameters<typeof renderThreadReplay>[0], threadId);
      if (replay) add('thread', replay);
    } catch { /* 回放失败不影响执行 */ }
  }

  // ── 按 `CONTEXT_BLOCK_ORDER` 物化（顺序唯一真源）──────────────────────────────
  const messages: CoreMessage[] = [];
  let stablePrefixEnd = 0;
  for (const key of CONTEXT_BLOCK_ORDER) {
    // `history` 由下方特殊物化：要记区间、要裁剪、要区分摘要/回放两路。
    if (key === 'history') continue;
    for (const content of blocks.get(key) ?? []) messages.push({ role: 'system', content });
    // 稳定前缀边界取**最后一个稳定块的末尾**（该块缺席也不影响边界落在正确位置）。
    if (key === LAST_STABLE_BLOCK) stablePrefixEnd = messages.length;
  }

  // A5: 压缩后的历史摘要优先，替代全量历史（保留最近30%尾部）
  // zx_20261018_1 批七：历史段区间 `[historyStart, historyEnd)`——分账与预算裁剪都要它（不只记账）。
  const historyStart = messages.length;
  let historyNoteIndex = -1;
  // zx_20261204_8 S7「账」：真落盘成功才把句柄回传给调用方（写到注入账单 `dropped` 侧）；空数组＝没有就不编。
  //   作用域提到函数层（不是 else 分支内），否则 summaryOnly 分支下 return 处引用不到（S9 回归发现）。
  const contextHandles: Array<{ handle: string; chars: number; bytes: number; dropped: number }> = [];
  if (historySummary) {
    messages.push({ role: 'system', content: `[任务历史摘要（LLM压缩）]\n${historySummary}` });
  }
  // zx_20260904_3 D2 (2026-09-04): 恢复上下文不重复回放——[系统恢复] 块由下方 taskMessage 唯一注入一次，
  // 跳过历史 DB 里的恢复行，避免旧恢复块被逐轮整段重放成倍放大 token
  // zx_20260904_4 T2 (2026-09-04): 历史较长且有 LLM 摘要 → 仅用摘要，不回放整条尾（长任务省 Token）
  const historyTailChars = recentConversations.reduce((a, c) => a + String(c.content || '').length, 0);
  const summaryOnly = !!historySummary && historyTailChars > CTX_HISTORY_TAIL_MAX_CHARS;
  if (summaryOnly) {
    historyNoteIndex = messages.length;
    messages.push({ role: 'system', content: '[历史压缩] 历史对话较长，已用 LLM 摘要替代逐条回放；确需细节再针对性 read_file。' });
  } else {
    // zx_20260913 M4-4(道德经·知止 / 管子·度量衡): 非 system 历史纳入**同一容量口径**。
    // 此前 `summaryOnly` 只在**已有 LLM 摘要**时生效；无摘要时下面这段逐条回放**无任何上限** ——
    // 长任务（多轮 resume）的历史会在每次 resume 时整条重放，首部无界膨胀。现按 CTX_HISTORY_TAIL_MAX_CHARS
    // **保留尾部 + 如实标注**（不静默掐尾、不整段丢弃）。
    const replay: Array<{ role: 'user' | 'assistant'; content: string }> = [];
    for (const conv of recentConversations) {
      if (conv.role === 'system') continue;
      if (String(conv.content || '').startsWith('[系统恢复]')) continue;
      // tool 结果行无 tool_call_id，AI SDK 会校验失败，转为 user 角色保留内容
      const role = conv.role === 'tool' ? 'user' : conv.role;
      replay.push({ role: role as 'user' | 'assistant', content: conv.content });
    }
    // 裁剪口径外置为纯函数（context-compaction.ts），使回归能直接跑真实现而非复刻判据
    const { kept, dropped } = truncateHistoryTail(replay, CTX_HISTORY_TAIL_MAX_CHARS);
    // zx_20261204_8 S6「简·留」（裁定 Q3）：被裁掉的**原文副本**先落本机 SQLite，账单里给 `ctx:<handle>`。
    //   三条纪律（逐条可在回归里断言）：
    //     ① 只留**被裁掉的那段**（`replay.slice(0, dropped)`），不是整段对话；
    //     ② **fail-open**：停用开关 / 落盘失败 ⇒ `historyHandle` 为空，下面的提示文案与既有
    //        `[历史截断] …` **一字不差**（不因"想留副本"而改文本、更不因失败而中断装配）；
    //     ③ 落盘内容与取回内容是同一份文本（格式 `[role] content` 逐条换行），取回时重算 sha256 比对。
    let historyHandle = '';
    if (dropped > 0) {
      try {
        if (contextPayloadStoreEnabled(db)) {
          const droppedText = replay.slice(0, dropped).map((m) => `[${m.role}] ${m.content}`).join('\n');
          const stored = storeContextPayload(db, {
            text: droppedText,
            projectId,
          });
          if (stored) {
            historyHandle = stored.handle;
            // 尺寸口径：`chars` 用落盘文本长度、`bytes` 用 UTF-8 字节（与 DAO 落账同源）。
            contextHandles.push({ handle: stored.handle, chars: droppedText.length, bytes: stored.bytes, dropped });
          }
        }
      } catch {
        historyHandle = '';
      }
    }
    // zx_20261204_10 S6：kept 尾部里的大段终端/diff/日志先过压缩层。
    //   · shadow（缺省）只记账，`kept` 逐字不变；· on 先落盘原文再换成折叠文本 + `ctx:<handle>`；
    //   · off 不看不写；fail-open 全在 `safeCompress` 与落盘失败分支里。
    const compressMode = readContextCompressMode(db);
    const compressedTail = compressKeptHistory(db, projectId, kept, compressMode, contextHandles);
    if (compressMode !== 'off') writeContextCompressStats(db, taskId, compressedTail.stats);
    if (dropped > 0) {
      historyNoteIndex = messages.length;
      const note = `[历史截断] 早期 ${dropped} 条对话超出历史预算已省略（保留最近 ${kept.length} 条）；确需细节请针对性 read_file 或查看任务详情。`;
      messages.push({
        role: 'system',
        // 句柄只在**真的落盘成功**时出现——账上没有句柄就不许暗示可取回（不假装）。
        content: historyHandle
          ? `${note} 原文副本句柄 ${CONTEXT_PAYLOAD_HANDLE_PREFIX}${historyHandle}（仅本机保存，可按需取回）`
          : note,
      });
    }
    // 形状与 `kept` 同源（压缩层只做「同数组的副本 + 可选替换 content」），故按原类型回注。
    for (const m of compressedTail.kept as unknown as typeof kept) messages.push(m);
  }
  const historyEnd = messages.length;
  // zx_20261018_1 批七：四源分账。`system` 排除记忆消息与历史区间（`memory`/`history` 各自成源）；
  //   `memory + knowledge` 恰等于 `memoryContext.length`（knowledge 是记忆块里的一节，不重复计）。
  let systemChars = 0;
  for (let i = 0; i < historyStart; i++) {
    const m = messages[i];
    if (m.role !== 'system') continue;
    if (typeof m.content === 'string' && m.content === memoryContext) continue;
    systemChars += contentChars(m.content);
  }
  const knowledgeChars = memoryKnowledgeText && memoryContext.includes(memoryKnowledgeText)
    ? memoryKnowledgeText.length
    : 0;
  let historyChars = 0;
  for (let i = historyStart; i < historyEnd; i++) historyChars += contentChars(messages[i].content);
  return {
    messages,
    projectCtx,
    summaryOnly,
    lessonsIds,
    positionInjections,
    positionText,
    projectSkillInjections,
    projectSkillText,
    // zx_20261115_1 M5：本机岗位优先；本机未指派 ⇒ 用对端随单带来的白名单（同样是"只收窄"）。
    positionTools: positionRow?.tools?.length ? positionRow.tools : remotePositionTools,
    sections: {
      system: systemChars,
      memory: Math.max(0, memoryContext.length - knowledgeChars),
      knowledge: knowledgeChars,
      history: historyChars,
    },
    // zx_20261204_8 S7「账」：真落盘的原文副本句柄（调用方写注入账单；空数组＝没有就不编）。
    contextHandles,
    historyRange: { start: historyStart, end: historyEnd, noteIndex: historyNoteIndex },
    stablePrefixEnd,
  };
}
