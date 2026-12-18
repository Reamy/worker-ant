/**
 * zx_20260920_1 M1（庄子·无用之用 / 金刚经·不住相）: 由 `agent-executor.ts` 的 `buildTools()`
 * **机械搬迁**而来——工具体**逐字节未改**，只把原来靠外层闭包取到的名字，改为从 `deps` 解构。
 * 搬迁纪律：**工具名 / 参数 schema / execute 行为 / 返回形状一律不动**；此处不新增、不删除任何工具。
 * 依赖面（9 项）由 `ToolDeps` 声明式给出，不再依赖隐式闭包。
 */
import type { ToolDeps } from './deps.js';
import type Database from 'better-sqlite3';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { boolSetting, readBoolSetting } from '../settings-bool.js';
import { computeDiff } from '../file-diff.js';
import { eventBus } from '../event-bus.js';
import { recordTaskFile } from '../task-file-ledger.js';
import { jsonSchema } from 'ai';
import { setDeliverableStatus, promoteTaskFileDeliverables, autoAssignPrimary, selectProbeDeliverables, disposeProbeDeliverables, readAcceptanceCheck, docNotProbe, findDeliverableByPath, createDeliverable, isServiceType, isDocPath, isModuleFilePath, isNonDeliverableNoisePath } from '../deliverable-lifecycle.js';
// zx_20261116_1 M6：产出物登记的路径围栏——根 = 项目工作目录 + 数据目录（附件根），越界拒绝。
import { isInsideAnyRoot, isInsideRoot } from '../path-fence.js';
// zx_20261118_2 M3：同一个围栏管**自动登记**（write_file/edit_file）——`/tmp` 临时件不再成为成果。
import { realOrResolved } from '../real-path.js';
// zx_20261124_3 批6（道德经·知不知上）：版本快照的截断口径（≤50KB 原样、>50KB 前 30KB+尾 10KB）。
//   真源在零依赖的 `deliverable-types`（与扩展名判型同处），write_file/edit_file 共用这一份，不再各写一个 50_000。
import { snapshotForVersion } from '../deliverable-types.js';
// zx_20261125_4 批一「替」：精确替换的**唯一实现**——不得再用 `content.replace(old, new)` 的替换串语义
//   （`$&`/`` $` ``/`$'`/`$$`/`$n` 会把 new_string 当指令展开，真标本整份文档被复制成 5 份）。
import { applyExactReplace } from './edit-replace.js';
// zx_20261129_3 B2「我」：偏好读写走第三记忆中心（身份三轮解析 + 独立表），不再直插 semantic 记忆。
import { resolveOwnerUserId } from '../user-identity.js';
import { createUserPreference, listUserPreferences, retireUserPreference } from '../user-preferences-store.js';
// zx_20261204_9 S8「界」：任务级写作用域的唯一解析/裁决（缺省 unrestricted ⇒ 既有任务零变化）。
import { parseTaskScope, checkWriteScope, taskScopeDenialHint } from '../task-scope.js';
import { recordRuntimeEvidence } from '../runtime-evidence.js';

/**
 * zx_20261002 M17-①（管子·度量衡 / 维特根斯坦「意义即用法」）: 「先读后改」的**一处真源**。
 *
 * 病根：`edit_file` 原先只在 old_string **没找到**时给一句 `hint: '请用 read_file 确认文件内容后重试'`——
 *   那是"改失败了"之后的重试建议，**不是**"改之前必须读"的门禁。一个从没看过文件内容的模型可以直接
 *   `edit_file`，靠猜 old_string。ClaudeCode 的规则是：**未读过的文件不许改**。
 *
 * 本常量**同时**是：① `edit_file.description` 里模型读到的规则句；② 门禁拒绝时回给模型的 error；
 *   ③ `agent-executor.ts` 系统提示词里的那条铁律。三处引用**同一个字符串**——
 *   各写一份就是"提示词说一套、门禁判另一套"（把判据与实现拆成两处的老形状）。
 */
export const EDIT_FILE_READ_FIRST = '先读后改：修改文件前必须先用 read_file 读过该文件；本任务内新建/改写过的文件（write_file）视为已知，无需再读';

/**
 * 成果登记的根集合（项目工作目录 + 数据目录），**已取真实路径**。
 *
 * 三个调用点同源：`register_deliverable` 的写口围栏、`write_file`/`edit_file` 的自动登记围栏。
 * 各处自拼 `[workingDir, ctx.dataDir].filter(...)` 就是"改一处忘另一处"的形状——根少一个，
 * 另一处仍放行，而差异在用户眼里只能表现为"有时登记有时不登记"。
 */
function deliverableRoots(workingDir: string, dataDir: string | undefined): string[] {
  return [workingDir, dataDir]
    .filter((r): r is string => typeof r === 'string' && r.trim().length > 0)
    .map(realOrResolved);
}

/**
 * zx_20261206_1 S20：跨任务同名成果覆盖守卫。
 *
 * 病根（本任务标本）：规划任务的 `plans/improve/zx_20261205_7.md` 被另一轮用同名整篇覆盖，
 *   成果行仍指向旧任务，终稿随后只剩文件系统。写入前先问：这个路径是否已登记为**另一任务**的成果？
 *   是 ⇒ 明确拒绝（含两任务 id），不静默覆盖；同任务仍按既有流程走。
 * 查询失败不阻断（不把“查不到”当成“无主”的断言，只在这一跳静默）。
 */
export function crossTaskDeliverableRefusal(
  db: Database.Database,
  projectId: string,
  fp: string,
  taskId: string,
): { error: string; ownerTaskId: string } | null {
  try {
    const existing = findDeliverableByPath(db, { projectId, filePath: fp });
    const owner = String(existing?.task_id ?? '');
    if (owner && owner !== taskId) {
      // zx_20261206_5 S1「同父续写」：同一父方案下的兄弟任务（S1–S7 串行实施）必须能续写同一批文件，
      //   否则每换一个任务都要人工把成果 task_id 转一次（会夺原属主、打断整条链）。
      //   口径：owner 与 writer 的 parent_task_id **非空且相等** ⇒ 放行；父关系查不到/为空/不同父 ⇒ 仍拒。
      let sameParent = false;
      let historicalHandover = false;
      try {
        const rows = db.prepare('SELECT id, parent_task_id, status, context_json FROM wa_tasks WHERE id IN (?, ?)')
          .all(owner, taskId) as Array<{ id: string; parent_task_id?: string | null; status?: string | null; context_json?: string | null }>;
        if (rows.length === 2) {
          const byId = new Map(rows.map((r) => [r.id, r]));
          const o = byId.get(owner);
          const w = byId.get(taskId);
          const po = String(o?.parent_task_id ?? '');
          const pt = String(w?.parent_task_id ?? '');
          sameParent = po !== '' && po === pt;
          if (!sameParent) {
            // zx_20261207_2 S5（I1「承」）：旧方案**已完成**任务的成果，新方案的**实施任务**（带 `scheme_ref`）
            //   必须能续写——否则每轮实施都要人工到成果页删旧归属（S6 实测）。owner 仍不变、`changed_by` 留痕。
            let hasSchemeRef = false;
            try {
              const c = JSON.parse(String(w?.context_json ?? '{}')) as { scheme_ref?: { plan_task_id?: unknown } };
              hasSchemeRef = !!c?.scheme_ref?.plan_task_id;
            } catch { hasSchemeRef = false; }
            historicalHandover = String(o?.status ?? '') === 'completed' && hasSchemeRef;
          }
        }
      } catch { sameParent = false; historicalHandover = false; /* 表/列缺失 ⇒ fail-closed，保持旧夹具的拒绝 */ }
      if (!sameParent && !historicalHandover) {
        return {
          error: `该文件已登记为任务 ${owner.slice(0, 8)} 的成果${existing?.name ? `（${existing.name}）` : ''}；跨任务覆盖已被拒绝。请先改名，或在成果页解除归属后再写。同一父方案下的兄弟任务、以及旧方案已完成的成果（当前任务带 scheme_ref）可直接续写，其它跨任务覆盖仍拒绝。`,
          ownerTaskId: owner,
        };
      }
    }
  } catch { /* 读不到归属不阻断写 */ }
  return null;
}

/**
 * zx_20261206_5 S2「续写留痕」：哪些文件在更新时入版本快照（`changed_by` 由此可回溯）。
 *
 * 旧口径只记 `.md/.txt/.py`；S1–S7 改的是 `.ts/.tsx`，兄弟续写在版本表里看不到——
 * “还有谁写过”只剩 git，不再有成果侧的痕。快照仍由 `snapshotForVersion` 截断（≤50KB 原样）。
 */
const VERSION_SNAPSHOT_EXTS = new Set(['.md', '.txt', '.py', '.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs']);
function isVersionSnapshotPath(fp: string): boolean {
  return VERSION_SNAPSHOT_EXTS.has(path.extname(fp).toLowerCase());
}

/**
 * zx_20261125_2 B5「根」：**agent 侧交付物写口的唯一根围栏**。
 *
 * 病根：`register_deliverable` 早已判根（zx_20261116_1 M6），但 `create_deliverable` 没有——
 * 模型换一个工具名就能把 `/tmp/probe...` 登记成成果（真库标本：子任务 `cb5c6602` 的 3 条 `/tmp` 交付物）。
 * 本函数把「根 = 项目工作目录 + 数据目录」收成一处，两个工具共用；GUI 手工 `deliverable:create` 不走这里
 * （用户手工登记属另一条口径，本轮不动）。
 */
export type DeliverablePathVerdict = { ok: true } | { ok: false; error: string };
export function deliverablePathVerdict(
  workingDir: string,
  dataDir: string | undefined,
  filePath: string,
): DeliverablePathVerdict {
  const roots = deliverableRoots(workingDir, dataDir);
  const real = realOrResolved(filePath);
  if (roots.length === 0 || !roots.some((root) => isInsideRoot(real, root))) {
    return {
      ok: false,
      error: `产出物路径越出项目工作目录与数据目录（已拒绝登记）：${filePath}；请写到项目内，或先挂为附件`,
    };
  }
  // zx_20261214_3 B2（M26）：数据目录内的引擎噪声/临时件（如 data/tmp/**、构建缓存）不是产出物。
  if (isNonDeliverableNoisePath(real, dataDir)) {
    return {
      ok: false,
      error: `该路径属于引擎数据/临时噪声（如 data/tmp、构建缓存），不可登记为产出物：${filePath}`,
    };
  }
  return { ok: true };
}

/**
 * zx_20261214_3 B2（M18）：`edit_file` 入参归一与校验（纯函数，rr 可直跑）。
 * 接受官方 `old_string`/`new_string` 及常见驼峰别名 `oldString`/`newString`；
 * 缺参/非串/空串 ⇒ 返回错误文案（调用方转 JSON error 字符串），**绝不抛**。
 */
export type EditFileArgVerdict =
  | { ok: true; filePath: string; old_string: string; new_string: string }
  | { ok: false; error: string };

export function normalizeEditFileArgs(args: unknown): EditFileArgVerdict {
  const a = (args && typeof args === 'object' ? args : {}) as Record<string, unknown>;
  if (typeof a.filePath !== 'string' || a.filePath.trim() === '') {
    return { ok: false, error: 'edit_file 需要字符串 filePath' };
  }
  const oldRaw = typeof a.old_string === 'string' && a.old_string.length > 0 ? a.old_string : a.oldString;
  const newRaw = typeof a.new_string === 'string' && a.new_string.length > 0 ? a.new_string : a.newString;
  if (typeof oldRaw !== 'string' || oldRaw.length === 0 || typeof newRaw !== 'string' || newRaw.length === 0) {
    return { ok: false, error: 'edit_file 需要字符串 old_string 与 new_string（均不能为空；亦接受 oldString/newString 别名）' };
  }
  return { ok: true, filePath: a.filePath, old_string: oldRaw, new_string: newRaw };
}

/**
 * zx_20261127_4 B1-a：文档的一级标题（`# xxx` 首个命中）。无标题 ⇒ `''`（不当作"丢标题"处理）。
 * 导出供受控回归直接断言，免得在夹具里复刻一份正则。
 */
export function firstHeadingOf(text: string): string {
  const m = /^#[ \t]+(.+?)[ \t]*$/m.exec(String(text ?? ''));
  return m ? m[1]!.trim() : '';
}

/**
 * zx_20261127_4 B1-a：**"这份文件不是本任务造的"**——本任务文件账与成果账都没有它。
 *
 * 只回答归属，不回答"该不该拦"：拦不拦由 `lostHeading || shrunk` 那两条形状判据决定。
 * 两本账任一命中即"有主"（`recordTaskFile` 在 write/edit 成功后写，成果由 `ensureDocDeliverable` 写）。
 */
export function isForeignDocPath(
  db: Database.Database,
  taskId: string,
  absPath: string,
): boolean {
  try {
    const own = db.prepare(
      `SELECT 1 AS hit FROM wa_task_files WHERE task_id = ? AND path = ?
       UNION ALL
       SELECT 1 AS hit FROM wa_deliverables WHERE task_id = ? AND file_path = ?
       LIMIT 1`,
    ).get(taskId, absPath, taskId, absPath);
    return !own;
  } catch {
    // 老库缺表 ⇒ 判不了归属 ⇒ **不拦**（宁可漏一次闸，也不让写文件因为账读不到而失败）
    return false;
  }
}

/**
 * zx_20261208_2 S3「口」：任务级 scope 拒绝的**可执行出路**。
 * 真标本：任务卡在「仅读」，模型让用户回复 A「放开写权限」——但对话回复不写
 * `wa_tasks.permission_scope`，用户回两次仍被同一把闸拒绝。这里只说真出路。
 *
 * zx_20261218_3 S2（M-01）：文案改由 `task-scope.ts` 的 `taskScopeDenialHint` 出（**一处真源**）——
 *   `write_file`/`edit_file` 走到这里必是受限 scope（`checkWriteScope` 只在 read-only/plans-only 时拒），
 *   故取受限口径（原句 + 「改用单行 `python3 -c` / `node -e` 或 `read_file`/`search_content`」出路句），
 *   与 `tool-guards` 的 shell 拒绝建议**同说一句话**：两边不再互相把模型引向 `/tmp` 死路。
 *   可写/缺省口径见 `taskScopeDenialHint()`（只剩原句，与改造前逐字一致）。
 */
const TASK_SCOPE_HINT = taskScopeDenialHint('plans-only');

export function writeTools(deps: ToolDeps) {
  const { ctx, db, taskId, projectId, workingDir, approvePathWrite, ensureDocDeliverable, ARTIFACT_WRITE_TOOLS, logger } = deps;
  return {
    write_file: {
      description: '写入文件内容。自动创建父目录。',
      parameters: jsonSchema({
        type: 'object' as const,
        properties: {
          filePath: { type: 'string', description: '文件路径（可相对working_dir或绝对路径）' },
          content: { type: 'string', description: '文件完整内容' },
        },
        required: ['filePath', 'content'],
      }),
      execute: async (args: { filePath: string; content: string }) => {
        // 硬拒绝：路径遍历 + 非法字符（安全红线，不可审批）
        if (args.filePath.includes('..')) return JSON.stringify({ error: '禁止路径遍历(..)' });
        if (/[;&|`$(){}]/.test(args.filePath)) return JSON.stringify({ error: '路径包含非法字符' });
        if (args.content.length > 500_000) return JSON.stringify({ error: '内容过大(>500KB)，请分段写入' });
        // zx_20261204_9 S8「界」：**先判任务作用域，再弹路径审批**——不然只读任务会被先问一次
        //   “是否允许写入工作目录外路径”，用户点了允许仍要被 scope 拒，白问一次。
        //   归一取真实路径（防符号链接指向 plans/ 之外）；取不到时 checkWriteScope 按解析路径判，不抛。
        const fp = path.isAbsolute(args.filePath) ? args.filePath : path.join(workingDir, args.filePath);
        const taskScope = parseTaskScope(deps.permissionScope);
        if (taskScope.mode !== 'unrestricted') {
          const taskScopeVerdict = checkWriteScope(taskScope, realOrResolved(fp), realOrResolved(workingDir));
          if (!taskScopeVerdict.ok) {
            recordRuntimeEvidence(db, { taskId, tool: 'write_file', command: fp, ok: false, denyReason: taskScopeVerdict.reason, denyKind: 'scope' });
            return JSON.stringify({ error: taskScopeVerdict.reason, deny_kind: 'scope', hint: TASK_SCOPE_HINT });
          }
        }
        // 沙箱路径围栏：软边界(工作目录外普通路径)可审批，硬边界(敏感/TOCTOU)拒绝
        // zx_20260929 M3（J-1）：import 失败 ⇒ **fail-closed 拒写**。原为空 `catch {}`——
        // "沙箱模块没加载上"与"路径没问题"在调用方看来长得一模一样，围栏**整个不上路**而无人察觉。
        let scope;
        try {
          const { enforcePathScope } = await import('../sandbox.js');
          scope = enforcePathScope(args.filePath, workingDir, 'workspace');
        } catch (e) {
          logger.error({ filePath: args.filePath, err: (e as Error).message }, '沙箱模块加载失败：写路径围栏无法校验，按 fail-closed 拒绝写入');
          return JSON.stringify({ error: '路径围栏不可用（沙箱模块加载失败），已拒绝写入' });
        }
        if (!scope.allowed) {
          if (scope.approvable) {
            const ap = await approvePathWrite(scope.resolvedPath);
            if (!ap.allowed) return ap.response ?? JSON.stringify({ error: ap.reason });
          } else {
            return JSON.stringify({ error: scope.reason || '路径被沙箱拦截' });
          }
        }
        const crossOwnerRefusal = crossTaskDeliverableRefusal(db, projectId, fp, taskId);
        if (crossOwnerRefusal) {
          return JSON.stringify({ error: crossOwnerRefusal.error, cross_task_deliverable: true, ownerTaskId: crossOwnerRefusal.ownerTaskId });
        }
        const dir = path.dirname(fp);
        // zx_20260916_2 M2: 本执行块内零同步 I/O（原 `existsSync`+`mkdirSync`/`readFileSync`/`writeFileSync`/`statSync`）。
        //   `mkdir({recursive})` 本就幂等（目录已在时不抛），无须先探存在；存在性判定仍与旧 `existsSync(fp)` 同尺。
        await fsp.mkdir(dir, { recursive: true });
        // 版本快照：更新已有文件时保存旧内容
        const existedBefore = await fsp.stat(fp).then(() => true, () => false);
        let isUpdate = false;
        let prevContent: string | null = null;
        if (existedBefore) {
          try {
            prevContent = await fsp.readFile(fp, 'utf-8');
            // zx_20261124_3 批6：「超 50KB 就不写快照」是版本断档的病灶——改为**始终**写快照，
            //   由 `snapshotForVersion` 决定截断；≤50KB 时它原样返回，行为逐字节不变。
            if (prevContent !== args.content) {
              // zx_20261206_5 S2：代码文件（.ts/.tsx/…）更新也入版本快照，让 changed_by 可回溯；
              //   快照仍由 snapshotForVersion 截断（≤50KB 原样）。
              isUpdate = isVersionSnapshotPath(fp);
            }
          } catch {}
        }
        // zx_20261127_4 B1-a「属」（毛选·没有调查没有发言权）：
        //   病根（真标本 `9a15ffa4`）：`plans/improve/zx_20261126_1.md`（上一轮 225 行实施计划）被一条子任务
        //   整篇换成分号缺陷报告，工具只回 `updated:true`、零确认——历史轮次文档就此从盘上消失。
        //   `isUpdate` 只决定"要不要存旧版快照"，从不决定"要不要问人"。
        //
        // 判据只抓**真的在换掉另一份文档**，不抓正常增量修改（否则每改一次文档都要人点一下）：
        //   · 只对 `.md` / `.txt`（代码文件按既有流程走，不加闸）；
        //   · 只对**不在本任务产出账内**的文件（`wa_task_files` ∪ `wa_deliverables` 本任务行都没有）；
        //   · 且满足其一：旧文档的一级标题不见了（整篇换稿的典型形状）／新内容缩到旧文 40% 以下（丢正文）。
        // 命中 ⇒ 经 `pauseForDecision` 置停等人工（与路径审批同一咽喉、同一持久化表）。
        if (existedBefore && prevContent !== null && deps.approveForeignOverwrite) {
          const ext = path.extname(fp).toLowerCase();
          if ((ext === '.md' || ext === '.txt') && isForeignDocPath(db, taskId, fp)) {
            const oldHeading = firstHeadingOf(prevContent);
            const lostHeading = oldHeading !== '' && !args.content.includes(oldHeading);
            const shrunk = prevContent.length >= 400 && args.content.length < prevContent.length * 0.4;
            if (lostHeading || shrunk) {
              const ap = await deps.approveForeignOverwrite(fp, {
                displayPath: args.filePath,
                oldHeading,
                oldSize: prevContent.length,
                newSize: args.content.length,
              });
              if (!ap.allowed) {
                return ap.response ?? JSON.stringify({ error: '该文件不在本任务产出账内，整篇覆盖需人工确认' });
              }
            }
          }
        }
        await fsp.writeFile(fp, args.content, 'utf-8');
        // zx_20261002 M17-①「先读后改」的**放行与留痕**：模型自己写的文件，内容本就已知 ⇒ 入册、
        //   后续 edit_file 免读（这是「确实无需读全文」那一类的合法放行；`debug` 落一条痕便于事后追为什么放行）。
        deps.readFiles.add(path.resolve(fp));
        // zx_20261022_3 批十二：自有文件账——提交闸/验收证据只认这本账（见 core/task-file-ledger.ts）。
        recordTaskFile(db, taskId, fp, 'write_file');
        logger.debug({ filePath: args.filePath }, '先读后改：write_file 已入册（该文件后续 edit_file 免读）');
        const stat = await fsp.stat(fp);
        // 自动注册 doc 产出物（upsert）
        let deliverableId = '';
        let deliverableOwner = '';
        // zx_20261118_2 M3「名」：**根外写入不建/不改成果行**。
        //   此前 `ensureDocDeliverable` 不判根，`/tmp/commit-msg-*.txt`、`/tmp/wa-*.py` 这类临时件被登记成成果
        //   （怡寿里项目 29 条、3 条还成了主成果），而 GUI 打开又按 `deliverable-path.ts` 的同一根围栏拒绝
        //   ⇒「成果」名不副实。`recordTaskFile` 已在上方照记：提交闸/验收证据要的是"本任务动过这个文件"，
        //   与"它算不算成果"是两件事，故根外也**不**跳过入册。
        //   根 = 项目工作目录 + 数据目录，与 `register_deliverable` 的围栏同一个 `deliverableRoots`。
        if (isInsideAnyRoot(realOrResolved(fp), deliverableRoots(workingDir, ctx.dataDir)) && !isNonDeliverableNoisePath(realOrResolved(fp), ctx.dataDir)) {
          try {
            // zx_20260917 M4·§6.1-4: 登记形状收一处（`ensureDocDeliverable`）——`edit_file` 与子进程落盘读**同一份**。
            // 本处行为逐字不变，只是搬进了那个函数（含"不夺归属"与 forceEmit 的差别）：
            //   · 已有登记行 ⇒ 不夺归属(zx_20260913 M2-2)、重写回 draft、不发 forceEmit；
            //   · 无登记行 ⇒ 新建 doc/draft 并发事件。
            const ensured = ensureDocDeliverable(db, { projectId, taskId, absPath: fp, displayPath: args.filePath, via: 'write_file' });
            deliverableId = ensured.id;
            deliverableOwner = ensured.ownerTaskId ?? '';
            if (isUpdate && prevContent !== null) {
              const versionCount = (db.prepare('SELECT COUNT(*) as c FROM wa_deliverable_versions WHERE deliverable_id = ?').get(deliverableId) as { c: number }).c;
              // zx_20261124_3 批6：存**截断后的快照**，`size` 仍落全文长度（截断与否由 `size > text.length` 判）。
              const snap = snapshotForVersion(prevContent);
              db.prepare('INSERT INTO wa_deliverable_versions (id, deliverable_id, file_path, content_snapshot, size, version, changed_by) VALUES (?, ?, ?, ?, ?, ?, ?)')
                .run(crypto.randomUUID(), deliverableId, fp, snap.text, prevContent.length, versionCount + 1, taskId);
            } else if (!existedBefore && deliverableId) {
              // zx_20260907 M2(B1): 版本"起点基线"——write_file 新建 doc 文件(.md/.txt/.py)且此前无任何版本快照时，
              // 落 v1 基线(内容=首次写入)，补"覆盖已有/edit_file 才快照"留下的第0版缺口(维特根斯坦:可判定事实须有可回溯起点)。
              // 仅对本次新建生效(已存 doc 不补录,不擅改历史)；register_deliverable 后续建行也走"去重已存在"故不重复。
              try {
                const cfgV1 = db.prepare("SELECT value FROM wa_settings WHERE key = 'deliverable.first_write_v1'").get() as { value?: string } | undefined;
                if (boolSetting(cfgV1?.value) && (fp.endsWith('.md') || fp.endsWith('.txt') || fp.endsWith('.py'))) {
                  const vc = (db.prepare('SELECT COUNT(*) as c FROM wa_deliverable_versions WHERE deliverable_id = ?').get(deliverableId) as { c: number }).c;
                  if (vc === 0) {
                    // zx_20261124_3 批6：v1 基线同样走截断口径（≤50KB 原样），size 落全文长度。
                    const v1 = snapshotForVersion(args.content);
                    db.prepare('INSERT INTO wa_deliverable_versions (id, deliverable_id, file_path, content_snapshot, size, version, changed_by) VALUES (?, ?, ?, ?, ?, 1, ?)')
                      .run(crypto.randomUUID(), deliverableId, fp, v1.text, args.content.length, taskId);
                  }
                }
              } catch { /* v1 基线 best-effort */ }
            }
            // zx_20260906_1 3a: 覆盖已有文件即 bump updated_at——"最近变更"如实(不只随状态流转，内容改写也算变更)
            if (existedBefore) {
              db.prepare("UPDATE wa_deliverables SET updated_at = datetime('now') WHERE id = ?").run(deliverableId);
            }
          } catch {}
        }
        // 实时文件变更事件（Phase 1）：新文件→file.created，覆盖→file.updated（带 diff）
        try {
          if (!existedBefore) {
            eventBus.emit('file.created', { taskId, task_id: taskId, projectId, filePath: fp, action: 'created', content: args.content.slice(0, 20_000), size: stat.size, deliverableId: deliverableId || undefined }).catch(() => {});
          } else {
            const diff = computeDiff(prevContent ?? '', args.content);
            eventBus.emit('file.updated', { taskId, task_id: taskId, projectId, filePath: fp, action: 'updated', size: stat.size, hunks: diff.hunks, additions: diff.additions, deletions: diff.deletions, truncated: diff.truncated, deliverableId: deliverableId || undefined }).catch(() => {});
          }
        } catch { /* 事件失败不影响写文件主流程 */ }
        // zx_20261022_1 批五：跨任务命中时把**归属**说出来（不改归属，只不再沉默）。
        const crossOwner = deliverableOwner && deliverableOwner !== taskId;
        return JSON.stringify({
          ok: true, path: fp, size: stat.size, deliverableId: deliverableId || undefined, updated: isUpdate,
          ...(crossOwner ? {
            ownerTaskId: deliverableOwner,
            note: `该文件已登记在任务 ${deliverableOwner} 名下（工程级查重，不夺归属）；本任务名下没有这条产出物的记录。`,
          } : {}),
        });
      },
    },
    edit_file: {
      description: '精确修改已有文件——只替换old_string指定的部分，不覆盖整个文件。修改已有文件必须用此工具。'
        + EDIT_FILE_READ_FIRST + '。',
      parameters: jsonSchema({
        type: 'object' as const,
        properties: {
          filePath: { type: 'string', description: '要修改的文件路径（可相对working_dir或绝对路径）' },
          old_string: { type: 'string', description: '文件中要替换的精确文本（必须在文件中唯一，若匹配多处需扩大上下文）' },
          new_string: { type: 'string', description: '替换后的新文本' },
        },
        required: ['filePath', 'old_string', 'new_string'],
      }),
      execute: async (args: { filePath: string; old_string?: string; new_string?: string; oldString?: string; newString?: string }) => {
        // zx_20261214_3 B2（M18）：缺参/驼峰别名先归一校验——抛错会让 SDK 丢掉 tool-result ⇒ 下一轮 400。
        const norm = normalizeEditFileArgs(args);
        if (!norm.ok) return JSON.stringify({ error: norm.error });
        const editOld = norm.old_string;
        const editNew = norm.new_string;
        if (args.filePath.includes('..')) return JSON.stringify({ error: '禁止路径遍历(..)' });
        // zx_20261204_9 S8「界」：与 write_file 同序——先判任务作用域，再弹路径审批。
        const fp = path.isAbsolute(args.filePath) ? args.filePath : path.join(workingDir, args.filePath);
        const taskScope = parseTaskScope(deps.permissionScope);
        if (taskScope.mode !== 'unrestricted') {
          const taskScopeVerdict = checkWriteScope(taskScope, realOrResolved(fp), realOrResolved(workingDir));
          if (!taskScopeVerdict.ok) {
            recordRuntimeEvidence(db, { taskId, tool: 'edit_file', command: fp, ok: false, denyReason: taskScopeVerdict.reason, denyKind: 'scope' });
            return JSON.stringify({ error: taskScopeVerdict.reason, deny_kind: 'scope', hint: TASK_SCOPE_HINT });
          }
        }
        // 沙箱路径围栏：软边界可审批，硬边界拒绝（与 write_file 一致）
        // zx_20260929 M3（J-1）：同 write_file —— import 失败 ⇒ fail-closed 拒写（原为空 `catch {}`）。
        let scope;
        try {
          const { enforcePathScope } = await import('../sandbox.js');
          scope = enforcePathScope(args.filePath, workingDir, 'workspace');
        } catch (e) {
          logger.error({ filePath: args.filePath, err: (e as Error).message }, '沙箱模块加载失败：写路径围栏无法校验，按 fail-closed 拒绝编辑');
          return JSON.stringify({ error: '路径围栏不可用（沙箱模块加载失败），已拒绝编辑' });
        }
        if (!scope.allowed) {
          if (scope.approvable) {
            const ap = await approvePathWrite(scope.resolvedPath);
            if (!ap.allowed) return ap.response ?? JSON.stringify({ error: ap.reason });
          } else {
            return JSON.stringify({ error: scope.reason || '路径被沙箱拦截' });
          }
        }
        // zx_20261206_1 S20：跨任务同名成果覆盖守卫（与 write_file 同一判据）。
        const crossOwnerEdit = crossTaskDeliverableRefusal(db, projectId, fp, taskId);
        if (crossOwnerEdit) {
          return JSON.stringify({ error: crossOwnerEdit.error, cross_task_deliverable: true, ownerTaskId: crossOwnerEdit.ownerTaskId });
        }
        // zx_20260916_2 M2: 同上——本块零同步 I/O。回话形状逐字保真：`ENOENT` 走旧 `existsSync` 那条回话，
        //   **其余读错误照旧向上抛**（旧实现 `readFileSync` 亦然，不能把权限错说成"文件不存在"）。
        let content: string;
        try {
          content = await fsp.readFile(fp, 'utf-8');
        } catch (e) {
          if ((e as NodeJS.ErrnoException).code === 'ENOENT') return JSON.stringify({ error: `文件不存在: ${fp}`, hint: '创建新文件请用 write_file' });
          throw e;
        }
        // zx_20261002 M17-①「先读后改」门禁：本任务内**没读过**（也没自己写过）的文件，先 read_file 再回来改。
        //   · 键归一与 `read_file` 侧同尺（双方都 `path.resolve`）。
        //   · **不是硬墙**：这是一次**可恢复**的拒绝——照 `hint` 调一次 read_file 即可继续；
        //     新建文件走不到这里（上面 `ENOENT` 已按旧路回话、指向 write_file），本任务用 write_file
        //     写过的文件已入册（模型自己写的内容本就已知）⇒ 正常 `write→edit` 流程不受阻。
        const fkey = path.resolve(fp);
        if (!deps.readFiles.has(fkey)) {
          return JSON.stringify({ error: EDIT_FILE_READ_FIRST, hint: `请先 read_file("${args.filePath}")，再重试本次 edit_file` });
        }
        // zx_20261125_4 批一「替」：替换走纯函数 `applyExactReplace`（切片拼接，不经 `String.replace` 的
        //   `$` 替换语言）。回话文案逐字保留——既有调用方/回归按这两句钉着。
        const replaced = applyExactReplace(content, editOld, editNew);
        if (!replaced.ok) {
          return replaced.error === 'not_found'
            ? JSON.stringify({ error: 'old_string未在文件中找到', hint: '请用 read_file 确认文件内容后重试' })
            : JSON.stringify({ error: `old_string匹配了${replaced.count}处，不唯一`, hint: '请扩大old_string包含更多上下文使其唯一' });
        }
        const newContent = replaced.content;
        // zx_20260917 M4·§6.1-4 写面②（第二只标本 §1.4-Ⅱ 补上的第二个入口）: `edit_file` 此前**不新建登记**——
        //   对**已登记**的文件只做版本快照，对**未登记**的文件什么都不做 ⇒ 活标本 `4870dd0b` 名下
        //   `wa_deliverables` 只有 1 行（`write_file` 产生的探针），而**真交付物 `alert_dashboard.py`
        //   （9 次 edit_file、+233 行）零登记**——判卷因此看不见它。
        //   判据取**来源**（`ARTIFACT_WRITE_TOOLS` 已把 `write_file`/`edit_file` 并列，两者同为"产出性写入"）：
        //   本工具显式改了某文件 ⇒ 与 `write_file` 同尺登记。**不**按文件名长相判（§6.0bis-e）。
        //   ⚠ 位置必须在**下面那段版本快照之前**：登记后"编辑已注册 doc ⇒ 落版本快照"才对**新建行**生效
        //     （与 `write_file` 的 v1 基线同义；否则新建行永远拿不到第 1 版快照）。
        // zx_20261118_2 M3「名」：与 `write_file` 同一个根围栏——根外编辑（`/tmp/...`）**不进成果分支**。
        //   版本快照挂在成果行上（`exDeliv.id`）：根外若照跑这一支，轻则白查一行，重则命中一条历史脏行、
        //   把本轮内容写进一条不属于本轮的成果版本表；登记与快照是同一条因果链，故整块一起跳过。
        //   `recordTaskFile` 在下方照记（提交闸/验收证据需要"本任务动过这个文件"，与"算不算成果"无关）。
        let editedDeliverableId: string | undefined;
        if (isInsideAnyRoot(realOrResolved(fp), deliverableRoots(workingDir, ctx.dataDir)) && !isNonDeliverableNoisePath(realOrResolved(fp), ctx.dataDir)) {
          try {
            editedDeliverableId = ensureDocDeliverable(db, { projectId, taskId, absPath: fp, displayPath: args.filePath, via: 'edit_file' }).id;
          } catch { /* 登记失败不影响编辑主流程 */ }
          // 2026-09-07: edit_file 版本快照——与 write_file 对齐：编辑已注册文档类交付物(.md/.txt/.py、内容确有变化)时
          // 把修改前全文写入 wa_deliverable_versions(版本号递增)，并 bump updated_at 如实"最近变更"(原两者皆缺→"多次编辑却无版本历史")
          // zx_20261124_3 批6：去掉 `<50KB` 写入门，改由 `snapshotForVersion` 截断（≤50KB 逐字节不变）；
          //   `size` 仍落修改前全文长度，GUI 据此判「快照已截断」。
          if (newContent !== content && isVersionSnapshotPath(fp)) {
            try {
              const exDeliv = db.prepare('SELECT id FROM wa_deliverables WHERE project_id = ? AND file_path = ? LIMIT 1').get(projectId, fp) as { id: string } | undefined;
              if (exDeliv) {
                const vc = (db.prepare('SELECT COUNT(*) as c FROM wa_deliverable_versions WHERE deliverable_id = ?').get(exDeliv.id) as { c: number }).c;
                const snap = snapshotForVersion(content);
                db.prepare('INSERT INTO wa_deliverable_versions (id, deliverable_id, file_path, content_snapshot, size, version, changed_by) VALUES (?, ?, ?, ?, ?, ?, ?)')
                  .run(crypto.randomUUID(), exDeliv.id, fp, snap.text, content.length, vc + 1, taskId);
                db.prepare("UPDATE wa_deliverables SET updated_at = datetime('now') WHERE id = ?").run(exDeliv.id);
              }
            } catch { /* 快照失败不影响编辑主流程 */ }
          }
        }
        await fsp.writeFile(fp, newContent, 'utf-8');
        // zx_20261022_3 批十二：自有文件账（与 write_file 同一本账）。
        recordTaskFile(db, taskId, fp, 'edit_file');
        // 实时文件变更事件（Phase 1）：局部编辑 → file.edited（带 diff）
        try {
          const diff = computeDiff(content, newContent);
          eventBus.emit('file.edited', { taskId, task_id: taskId, projectId, filePath: fp, action: 'edited', size: newContent.length, hunks: diff.hunks, additions: diff.additions, deletions: diff.deletions, truncated: diff.truncated, deliverableId: editedDeliverableId }).catch(() => {});
        } catch { /* 事件失败不影响编辑主流程 */ }
        return JSON.stringify({ ok: true, path: fp, replaced: 1, size: newContent.length });
      },
    },
    update_project_terms: {
      description: '更新项目的"语言游戏"词典——添加或修改项目特定的术语、编码约定。',
      parameters: jsonSchema({
        type: 'object' as const,
        properties: {
          terminology: { type: 'string', description: '术语映射JSON，如{"TP":"目标价","DSA":"决策信号分析"}（可选）' },
          conventions: { type: 'string', description: '新增约定，逗号分隔（可选）' },
        },
        required: [],
      }),
      execute: async (args: { terminology?: string; conventions?: string }) => {
        try {
          const proj = db.prepare('SELECT context_json FROM wa_projects WHERE id = ?').get(projectId) as { context_json: string } | undefined;
          const ctx = JSON.parse(proj?.context_json || '{}');
          const lg = (ctx.language_game as Record<string, unknown>) || {};
          if (args.terminology) {
            const terms = JSON.parse(args.terminology) as Record<string, string>;
            const existing = (lg.terminology as Record<string, string>) || {};
            lg.terminology = { ...existing, ...terms };
          }
          if (args.conventions) {
            const convs = args.conventions.split(/[,，]/).map(s => s.trim()).filter(Boolean);
            const existing = (lg.conventions as string[]) || [];
            lg.conventions = Array.from(new Set([...existing, ...convs]));
          }
          ctx.language_game = lg;
          db.prepare('UPDATE wa_projects SET context_json = ?, updated_at = datetime(\'now\') WHERE id = ?').run(JSON.stringify(ctx), projectId);
          return JSON.stringify({ status: 'updated' });
        } catch (e) { return JSON.stringify({ error: (e as Error).message }); }
      },
    },
    remember_preference: {
      description: '记住用户的个人偏好、习惯、风格或经验。用户明确表达"记住..."时调用。跨项目生效。',
      parameters: jsonSchema({
        type: 'object' as const,
        properties: {
          content: { type: 'string', description: '偏好内容，如"用户偏好使用TypeScript+Elysia+Zod做后端开发"' },
          reasoning: { type: 'string', description: '记录原因（可选）' },
        },
        required: ['content'],
      }),
      execute: async (args: { content: string; reasoning?: string }) => {
        // zx_20261129_3 B2：身份三轮解析（项目 owner → 本机默认 → 单用户），无 owner 项目也能记；
        //   写进第三中心（独立表，accepted），不再直插 semantic 记忆。
        const uid = resolveOwnerUserId(db as never, projectId);
        if (!uid) return JSON.stringify({ error: '未找到用户身份：本机尚未确定默认用户（请先在偏好页设一次）' });
        const res = createUserPreference(db as never, {
          userId: uid,
          content: args.content,
          source: 'user_instruction',
          importance: 0.7,
          ...(args.reasoning ? { evidence: { reasoning: args.reasoning } } : {}),
        });
        if (!res.row) return JSON.stringify({ error: '偏好内容为空或保存失败' });
        return JSON.stringify({ status: 'remembered', id: res.row.id });
      },
    },
    save_memory: {
      description: '保存重要信息到项目记忆（如关键决策、发现、约束等）。',
      parameters: jsonSchema({
        type: 'object' as const,
        properties: {
          content: { type: 'string', description: '要保存的记忆内容' },
          type: { type: 'string', description: '记忆类型: episodic/semantic/procedural（可选）' },
          file_path: { type: 'string', description: '证据来源文件路径（可选，提升记忆可信度）' },
          verified: { type: 'boolean', description: '是否已实际验证（可选）' },
          experience: { type: 'string', description: '经验来源: direct(亲历验证)/inferred(推断)（可选，默认自动推导）' },
        },
        required: ['content'],
      }),
      execute: async (args: { content: string; type?: string; file_path?: string; verified?: boolean; experience?: 'direct' | 'inferred' }) => {
        if (!ctx.memory) return JSON.stringify({ error: '记忆管理器不可用' });
        const evidence = args.file_path || args.verified ? { file_path: args.file_path, verified: args.verified } : undefined;
        const memId = ctx.memory.storeText({ project_id: projectId, task_id: taskId, content: args.content, type: args.type as 'episodic' | 'semantic' | 'procedural' | undefined, evidence, experience: args.experience });
        return JSON.stringify({ memoryId: memId, status: 'saved' });
      },
    },
    update_memory: {
      description: '更新已有记忆内容（再巩固），用于修正过时或错误的知识。',
      parameters: jsonSchema({
        type: 'object' as const,
        properties: {
          memoryId: { type: 'string', description: '记忆ID' },
          content: { type: 'string', description: '新的记忆内容' },
          reasoning: { type: 'string', description: '更新原因（可选）' },
        },
        required: ['memoryId', 'content'],
      }),
      execute: async (args: { memoryId: string; content: string; reasoning?: string }) => {
        if (!ctx.memory) return JSON.stringify({ error: '记忆管理器不可用' });
        try { ctx.memory.updateMemory(args.memoryId, args.content, args.reasoning); return JSON.stringify({ memoryId: args.memoryId, status: 'updated' }); }
        catch (e) { return JSON.stringify({ error: (e as Error).message }); }
      },
    },
    merge_memories: {
      description: '合并两条相似记忆为一条高质量记忆。',
      parameters: jsonSchema({
        type: 'object' as const,
        properties: {
          memoryIdA: { type: 'string', description: '第一条记忆ID' },
          memoryIdB: { type: 'string', description: '第二条记忆ID' },
        },
        required: ['memoryIdA', 'memoryIdB'],
      }),
      execute: async (args: { memoryIdA: string; memoryIdB: string }) => {
        if (!ctx.memory) return JSON.stringify({ error: '记忆管理器不可用' });
        try { const merged = ctx.memory.mergeMemories(args.memoryIdA, args.memoryIdB); return JSON.stringify({ mergedId: merged, status: 'merged' }); }
        catch (e) { return JSON.stringify({ error: (e as Error).message }); }
      },
    },
    forget_preference: {
      description: '删除用户已记住的某条偏好(用户要求"忘记..."时调用)。',
      parameters: jsonSchema({
        type: 'object' as const,
        properties: { index: { type: 'number', description: '偏好序号(从list_my_preferences获取)' } },
        required: ['index'],
      }),
      execute: async (args: { index: number }) => {
        // zx_20261129_3 B2：与 `list_my_preferences` / 注入**同一数据源**（第三中心），
        //   否则"列出来的是新表、删的是旧表"——序号对不上，删了等于没删。
        const uid = resolveOwnerUserId(db as never, projectId);
        if (!uid) return JSON.stringify({ error: '未找到用户身份' });
        const prefs = listUserPreferences(db as never, uid, ['accepted']);
        if (args.index < 1 || args.index > prefs.length) return JSON.stringify({ error: `序号${args.index}无效，共${prefs.length}条偏好` });
        const deleted = retireUserPreference(db as never, prefs[args.index - 1]!.id);
        return JSON.stringify({ status: deleted ? 'forgotten' : 'failed', index: args.index });
      },
    },
    mark_exemplar: {
      description: '将记忆标记为成功范例或失败范例（反例），供后续类似任务参考。',
      parameters: jsonSchema({
        type: 'object' as const,
        properties: {
          memoryId: { type: 'string', description: '记忆ID' },
          type: { type: 'string', description: 'good=成功范例, bad=失败反例' },
        },
        required: ['memoryId', 'type'],
      }),
      execute: async (args: { memoryId: string; type: string }) => {
        if (!ctx.memory) return JSON.stringify({ error: '记忆管理器不可用' });
        ctx.memory.markExemplar(args.memoryId, args.type === 'bad' ? 'bad' : 'good');
        return JSON.stringify({ memoryId: args.memoryId, status: 'marked' });
      },
    },
    create_deliverable: {
      description: '创建项目产出物记录(MCP/A2A/UI/文档)。先write_file写入文件，再调用此工具关联。.md/.txt必须用type="doc"。mcp/daemon/a2a/ui 仅用于「独立运行的服务入口」(如 xxx_server.py/main.py)；工具模块(如 tools/xxx.py 被已有 server import)不属于服务入口，登记为 type="doc"。注意：type 只是登记口径(是否服务入口)，与内容校验无关——内容充分性门禁按**扩展名**判型：.md/.txt 按文档校验，.py/.ts 等按代码校验。',
      parameters: jsonSchema({
        type: 'object' as const,
        properties: {
          name: { type: 'string', description: '产出物名称' },
          type: { type: 'string', description: '产出物类型: mcp/a2a/ui/doc/daemon' },
          description: { type: 'string', description: '产出物描述' },
          filePath: { type: 'string', description: '已写入文件的相对路径(可选)' },
        },
        required: ['name', 'type', 'description'],
      }),
      execute: async (args: { name: string; type: string; description: string; filePath?: string }) => {
        // zx_20260930 M3-c: 校验 → 去重 → 落库 → 通报四步收敛为 `createDeliverable`（与 GUI 的
        //   `deliverable:create` IPC **同一个函数**）——此前这里的类型校验是本仓的**唯一**一份，
        //   GUI 那条路一条都没有。归一/存在性判断留在**本处**（须 workingDir 与真实 fs，共享函数不碰盘）。
        let fp = '';
        if (args.filePath) {
          fp = path.isAbsolute(args.filePath) ? args.filePath : path.join(workingDir, args.filePath);
          if (!fs.existsSync(fp)) fp = '';
          if (fp) {
            const verdict = deliverablePathVerdict(workingDir, ctx.dataDir, fp);
            if (!verdict.ok) return JSON.stringify({ error: verdict.error });
          }
        }
        // `pathLabel` 传**模型给的原串**：报错文案引用它（与归一前的旧文案逐字相同），
        // 且即便文件不存在（`fp` 已归零）也照旧按原串判型——`notes.md` 标 mcp 一律拦下。
        const r = createDeliverable(db, {
          projectId, taskId, name: args.name, type: args.type,
          description: args.description, filePath: fp, pathLabel: args.filePath, via: 'create_deliverable',
        });
        if (!r.ok) return JSON.stringify({ error: r.message });
        if (!r.created) {
          // 查重命中：`type` 由 `createDeliverable` 回**行里真实的值**，不回请求值
          //   （zx_20260928 M4「名者，实之宾也」）。
          return JSON.stringify({ deliverableId: r.id, name: r.name, type: r.type, status: r.status, filePath: r.filePath, fileLinked: !!fp, deduplicated: true });
        }
        return JSON.stringify({ deliverableId: r.id, name: r.name, type: r.type, status: r.status, filePath: r.filePath, fileLinked: !!fp });
      },
    },
    register_deliverable: {
      description: '注册产出物记录。先write_file写入文件，再用此工具注册到系统。.md/.txt必须用type="doc"；mcp/daemon/a2a/ui 仅用于「独立运行的服务入口」(如 xxx_server.py)；工具模块(如 tools/xxx.py 被已有 server import)不属于服务入口，登记为 type="doc"。注意：type 只是登记口径(是否服务入口)，与内容校验无关——内容充分性门禁按**扩展名**判型：.md/.txt 按文档校验，.py/.ts 等按代码校验。',
      parameters: jsonSchema({
        type: 'object' as const,
        properties: {
          name: { type: 'string', description: '产出物名称' },
          type: { type: 'string', description: '类型: mcp/a2a/ui/doc/daemon' },
          filePath: { type: 'string', description: '对应的文件路径' },
          description: { type: 'string', description: '产出物描述（可选）' },
        },
        required: ['name', 'type', 'filePath'],
      }),
      execute: async (args: { name: string; type: string; filePath: string; description?: string }) => {
        // zx_20260930 M3-c: 两条结构校验的判据（`isServiceType`/`isDocPath`/`isModuleFilePath`）
        //   与 `create_deliverable`、`deliverable:create` 三处**同一个真源**（`deliverable-types.ts`）。
        //   此前这里是字面析取手抄的第二份，改一处忘另一处就会让三条路各判各的。
        if (isServiceType(args.type)) {
          if (isDocPath(args.filePath)) {
            return JSON.stringify({ error: `文件"${args.filePath}"是文档类型(.md/.txt)，不能标记为type="${args.type}"。请使用type="doc"。` });
          }
          if (isModuleFilePath(args.filePath)) {
            return JSON.stringify({ error: `文件"${args.filePath}"位于模块目录(tools/modules/lib/plugins)，是工具模块而非独立服务入口，不能标记为type="${args.type}"。服务类型仅用于服务入口(如 xxx_server.py)；工具模块请用type="doc"。` });
          }
        }
        const fp = path.isAbsolute(args.filePath) ? args.filePath : path.join(workingDir, args.filePath);
        // zx_20261116_1 M6（净）：产出物只认**项目工作目录**与**数据目录（附件根）**内的文件。
        //   病根：`/tmp/probe-isallblank-20261116/*` 曾被登记成 3 条 completed 成果——登记得进、GUI 的
        //   `deliverable:open` 又会按 `deliverable-path.ts` 的根围栏拒绝（名实不符）。只改 agent 工具；
        //   GUI 手工登记（`deliverable:create`）不在此围栏内。`..` 已在 `write_file` 侧拒绝；此处再按
        //   realpath 判根（防符号链接指向根外）。
        {
          const verdict = deliverablePathVerdict(workingDir, ctx.dataDir, fp);
          if (!verdict.ok) return JSON.stringify({ error: verdict.error });
        }
        // 去重：原为 **task 级**（`WHERE task_id = ? AND file_path = ?`），改为**工程级**共用语句
        //   （zx_20260928 M3）——同一工程下同一 file_path 至多一行产出物。跨任务命中**只返回既有行、
        //   绝不改它的 `task_id`**（不夺归属，承 zx_20260913 M2-2）。
        const existing = findDeliverableByPath(db, { projectId, filePath: fp });
        if (existing) {
          const ex = existing as { id: string; name: string; type: string; status: string };
          // zx_20260928 M4（D5·名实相符）: `type` 回**行里真实的值**（原为 `args.type`——行是 `doc`、
          //   请求是 `daemon` 时会把"另一个值"报成结果；反证标本见 `rr_zx_20260924_1_b9.ts:151` 的夹具形状）。
          // zx_20261022_1 批五（韩非·名实）：`deduplicated:true` 只说"没新建"，没说"这行是谁的"。
          //   跨任务命中时归属**不改**（承 M2-2），但必须如实回传——否则模型以为登记成功、本任务却有 0 行。
          // zx_20261116_2 M1「属」：登记也算一次**文件级贡献**——即使没有 write_file/edit_file，
          //   也把 (taskId, fp) 记入 `wa_task_files`，供产出闸/验收取证按归属计数。owner 仍不夺。
          recordTaskFile(db, taskId, fp, 'register_deliverable');
          const crossOwner = existing.task_id && existing.task_id !== taskId;
          return JSON.stringify({
            ok: true, id: ex.id, name: ex.name, type: ex.type, filePath: fp, deduplicated: true,
            ...(crossOwner ? {
              attributed: true,
              ownerTaskId: existing.task_id,
              note: `该文件已登记在任务 ${existing.task_id} 名下（工程级查重，不夺归属）；本任务已记为参与，产出闸/验收会按共享成果计。`,
            } : {}),
          });
        }
        const id = crypto.randomUUID();
        db.prepare(
          "INSERT INTO wa_deliverables (id, project_id, task_id, type, name, description, file_path, status) VALUES (?, ?, ?, ?, ?, ?, ?, 'draft')"
        ).run(id, projectId, taskId, args.type, args.name, args.description || '', fp);
        // 版本快照
        // zx_20260916_2 M2: 本块零同步 I/O。`stat` 成功即"存在"（与旧 `existsSync` 同尺）。
        // zx_20260928 M4（D3·道德经六十四章「其安易持」——治于未乱）: 本条 INSERT 原**漏了 NOT NULL 列
        //   `file_path`** （`id, deliverable_id, version, content_snapshot, size`）⇒ 每次执行都撞
        //   `NOT NULL constraint failed: wa_deliverable_versions.file_path`，异常被下方**空 `catch {}`** 吞掉，
        //   于是「注册产出物」长期**没有版本基线行**而无人知晓。补齐后列清单与 `write_file` 的 List A 同形：
        //   `(id, deliverable_id, file_path, content_snapshot, size, version, changed_by)`。
        //   `size` 由 `st.size`（**字节**）改 `content.length`（**字符**）——与 `database.ts` 的 schema 注记
        //   「character count, not bytes」及 List A 同尺（存的是**快照本身**的长度）。`st` 查询保留（它判「文件在不在」）。
        try {
          const st = await fsp.stat(fp).catch(() => null);
          if (st) {
            const content = (await fsp.readFile(fp, 'utf-8')).slice(0, 50_000);
            db.prepare(
              'INSERT INTO wa_deliverable_versions (id, deliverable_id, file_path, content_snapshot, size, version, changed_by) VALUES (?, ?, ?, ?, ?, 1, ?)'
            ).run(crypto.randomUUID(), id, fp, content, content.length, taskId);
          }
        } catch (err) {
          // zx_20260928 M4: 原为空 `catch {}`——正是 D3 长期**隐身**的原因（约束失败无声无息、注册照旧"成功"）。
          //   收窄为**如实记录**：仍是 best-effort（不阻断注册），但"版本行没写成"从此有痕。
          logger.warn({ deliverableId: id, filePath: fp, err: (err as Error).message }, '产出物 v1 版本行写入失败（产出物本身已登记，但无版本基线）');
        }
        setDeliverableStatus(db, id, 'draft', 'register_deliverable', { forceEmit: true });
        // 注：ANS 注册交由 deliverable:start/register 的 registerToAns 处理（真实端点+HMAC），
        // 此处不再内联"硬编码假端点 + 无HMAC"的坏注册。
        return JSON.stringify({ ok: true, id, name: args.name, type: args.type, filePath: fp });
      },
    },
  };
}
