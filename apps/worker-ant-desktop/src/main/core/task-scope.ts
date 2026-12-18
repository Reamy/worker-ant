/**
 * zx_20261204_9 S8「界」：**任务级写作用域**的唯一真源（纯函数、零 electron）。
 *
 * 病根：任务行有 `permission_scope` 一列（`wa_tasks.permission_scope`），但引擎从不读它——
 * 用户在题面写了「仅读 / 只出方案」，agent 仍能 `write_file` 到任意位置。名字在场、约束缺席。
 *
 * 本模块只回答三件事，且每件都**一处实现**：
 *   ① `parseTaskScope`：把自由文本 scope 归成三态（unrestricted / read-only / plans-only）；
 *   ② `checkWriteScope`：给定任务的 scope、目标绝对路径与工作目录，判这一次写能不能落；
 *   ③ `isWriteShapedCommand` / `suggestPermissionScope`：shell 影子判据与建单表单预填词表。
 *
 * 纪律（承全局 §8）：
 *   · **缺省 `unrestricted`**——没写 scope 或写法不认识的任务，行为逐字不变；
 *   · 只对**显式** scope 生效，不强制所有任务写 scope；
 *   · 不拦只读命令、不拦 `read_file`；
 *   · 路径归一本模块只做 `path.resolve`；符号链接逃逸由调用点先过 `realOrResolved`（取真实路径）
 *     负责——本模块刻意不引 `node:fs`，以便渲染层/受控回归直跑真实现。
 *   · renderer 是词表的第二个落点：建单表单**跨 root 引本文件**，不另抄“仅读/仅方案”的词表。
 */
import path from 'node:path';

export type TaskScopeMode = 'unrestricted' | 'read-only' | 'plans-only';

export interface TaskScope {
  mode: TaskScopeMode;
  /** 原始 scope 文本（归一前的用户输入，便于回话/排障引用；空串即未写）。 */
  raw: string;
}

/** `checkWriteScope` 的裁决：放行或带人话原因的拒绝。 */
export type WriteScopeVerdict = { ok: true } | { ok: false; reason: string };

/** 读作用域短语的**唯一**正则表。中文原样、英文小写匹配。 */
const READ_ONLY_RE = /仅读|只读|read-only|no-write/;
const PLANS_ONLY_RE = /仅方案|只写方案|plans-only|plans\//;

/**
 * zx_20261208_2 S1「界」：长题面里的「只读」多半是**叙述**（只读扫描仓库 / 只读查询），
 *   不是权限边界。真标本：`20261208_1新一轮优化规划方案` 的描述 8.4KB，含 4 处「只读扫描/只读查询」，
 *   预填因此得到「仅读」⇒ 方案写不进 plans/，任务两次卡在同一处。
 *
 * 判据（维特根斯坦·意义即用法）：
 *   · 短文本（≤120 字）本身就是一句边界声明（「只读核查报告」）⇒ 认；
 *   · 长文本只在**同一句**里既有「只读/仅读」又有边界语（不改/不写/不修改/勿修改/别动/不得写/边界）时认；
 *     ——「权限」不作边界语：`执行前做权限检查：只读查询…` 是叙述，不是声明。
 *   · 英文 `read-only`/`no-write` 是显式边界词，长文本也认。
 */
const READ_ONLY_BOUNDARY_CUE = /不改|不写|不修改|勿修改|别动|不要动|不得写|禁止写|边界/;
const SHORT_SCOPE_CHARS = 120;

function readOnlyIsBoundary(text: string): boolean {
  const s = text.trim();
  if (!READ_ONLY_RE.test(s.toLowerCase())) return false;
  if (s.length <= SHORT_SCOPE_CHARS) return true;
  if (/read-only|no-write/i.test(s)) return true;
  for (const sentence of s.split(/[。！？；\n]/)) {
    if (READ_ONLY_RE.test(sentence.toLowerCase()) && READ_ONLY_BOUNDARY_CUE.test(sentence)) return true;
  }
  return false;
}

/**
 * 把任务 `permission_scope` 的自由文本归一成三态。
 *
 * 顺序按方案字面：先判**只读**、再判**仅方案**。空/纯空白/不认识 ⇒ `unrestricted`
 * （不认识不是“猜一个更严的”，而是“不改变既有行为”——误收紧比漏收紧更难回滚）。
 */
export function parseTaskScope(permissionScope: string | null | undefined): TaskScope {
  const raw = String(permissionScope ?? '').trim();
  if (!raw) return { mode: 'unrestricted', raw: '' };
  const lower = raw.toLowerCase();
  if (READ_ONLY_RE.test(lower)) return { mode: 'read-only', raw };
  if (PLANS_ONLY_RE.test(lower)) return { mode: 'plans-only', raw };
  return { mode: 'unrestricted', raw };
}

/** 该 scope 是否对写动作有限制（shell 影子/强制、证据记账共用这一问）。 */
export function isRestrictedScope(scope: TaskScope): boolean {
  return scope.mode !== 'unrestricted';
}

/**
 * zx_20261218_3 S2（M-01）：任务写范围的**三态口径**（`TaskScopeMode` 的对外名字）。
 *
 * 拒绝文案（`tool-guards.ts` 的 `shellRejectAdvice` 与 `tools/write.ts` 的 `TASK_SCOPE_HINT`）
 * 共用这一份口径，才知道「本任务到底能写到哪」——**不在文案里各写一份**。
 * `unrestricted` 即「可写」，不叫 `unrestricted` 以免文案说「本任务写范围是 unrestricted」。
 */
export type WriteScopeKind = 'read-only' | 'plans-only' | 'read-write';

/** 把 `TaskScope` 归一成三态写范围口径（与 `checkWriteScope` 同一套 mode，不再造第二套）。 */
export function writeScopeKindOf(scope: TaskScope): WriteScopeKind {
  return scope.mode === 'unrestricted' ? 'read-write' : scope.mode;
}

/**
 * 任务级 scope 拒绝文案的**原句**（正文逐字保留：既有 rr 与用户可见文本都按它核对）。
 * 移到 `task-scope.ts` 是因为拒绝建议的**一处真源**在这里：`write.ts` 的 `TASK_SCOPE_HINT`
 * 与 `tool-guards.ts` 的 `taskScopeDenialHint` 同读它，不再两处手抄。
 */
export const TASK_SCOPE_BASE_HINT = '任务级权限边界（仅读/仅方案）由建单时的「权限边界」决定；对话回复不会改变它。请在任务详情页或任务管理页的编辑弹窗把「权限边界」改成「仅方案」/「可写」后重试（任务未结束时）；只出方案请选「仅方案」。';

/**
 * zx_20261218_3 S2（M-01）：写范围受限时追加的**出路句**。
 *
 * 病根：`tool-guards` 的 `illegal_char` 拒绝建议「先 write_file 写临时文件（/tmp/x.py）再跑」，
 * 而 `write.ts` 的 scope 拒绝又把 `/tmp` 写拒掉——两份拒绝文案互相把模型引向死路
 * （`wa_task_runtime_evidence` rowid 23978 → 23979 → 23980：多行 `python3 -c` 被判非法 ⇒
 *  `write_file /tmp/zx18_3_probe.py` 被判 scope ⇒ 只好改回单行 `python3 -c` 才走通）。
 * 本句把出路说到**本任务真能走通**的那条：单行内联探针 / 只读工具——不再指 `/tmp`。
 */
export const TASK_SCOPE_RESTRICTED_GUIDANCE = '若上一条 `bash` 拒绝建议你先写脚本再跑：本任务写范围不允许该路径，请改用单行 `python3 -c` / `node -e` 或 `read_file`/`search_content`。';

/**
 * 任务级 scope 拒绝的 **hint**（一处真源，按写范围决定要不要追加出路句）。
 *
 * · `read-only` / `plans-only` ⇒ 原句 + 出路句（写了 `/tmp` 之类的范围外路径时，模型下一手有路可走）；
 * · `read-write` / 缺省（不传）⇒ **只有原句**——与改造前逐字一致，旧调用点与旧 rr 兼容。
 */
export function taskScopeDenialHint(writeScope?: WriteScopeKind): string {
  if (writeScope === 'read-only' || writeScope === 'plans-only') {
    return `${TASK_SCOPE_BASE_HINT} ${TASK_SCOPE_RESTRICTED_GUIDANCE}`;
  }
  return TASK_SCOPE_BASE_HINT;
}

/** `plans-only` 任务唯一允许的写根：`<workingDir>/plans`。 */
export function plansRootOf(workingDir: string): string {
  return path.resolve(workingDir, 'plans');
}

/**
 * `plans-only` 的路径判定：目标是否落在 `<workingDir>/plans` 之下（含根自身）。
 * 用 `path.relative` 而非 `startsWith`——`/a/plans2` 不会被 `/a/plans` 误认成子路径。
 */
function isInsidePlans(absPath: string, workingDir: string): boolean {
  const root = plansRootOf(workingDir);
  const target = path.resolve(absPath);
  const rel = path.relative(root, target);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

/**
 * 任务级写作用域的**唯一裁决点**。
 *
 * `unrestricted` 放行；`read-only` 一律拒；`plans-only` 只放行 `workingDir/plans/**`。
 * 调用点若已有盘上路径，应先 `realOrResolved` 再传入——否则符号链接可指向 `plans/` 之外。
 * 取不到真实路径时按 `path.resolve` 的解析路径判定，**不抛**（写口不因归一失败而失败）。
 */
export function checkWriteScope(scope: TaskScope, absPath: string, workingDir: string): WriteScopeVerdict {
  if (scope.mode === 'unrestricted') return { ok: true };
  if (scope.mode === 'read-only') {
    return {
      ok: false,
      reason: `本任务权限边界为「仅读」，不允许写入文件：${absPath}`,
    };
  }
  if (isInsidePlans(absPath, workingDir)) return { ok: true };
  return {
    ok: false,
    reason: `本任务权限边界为「仅方案」，只能写到 ${plansRootOf(workingDir)}/** 之下：${absPath}`,
  };
}

/** 首 token 即写动作的命令（保守小表；只列“改了盘/改了世界”的常见入口）。 */
const WRITE_COMMANDS = new Set([
  'rm', 'rmdir', 'mv', 'cp', 'mkdir', 'touch', 'chmod', 'chown', 'ln',
  'tee', 'truncate', 'dd',
]);

/** `git <sub>` 中会改工作树/索引/历史的子命令。 */
const GIT_WRITE_SUB = new Set([
  'add', 'commit', 'push', 'checkout', 'reset', 'apply', 'merge', 'rebase',
  'cherry-pick', 'stash', 'pull', 'clone', 'init', 'tag', 'rm', 'mv', 'restore',
]);

/** `npm/pnpm/yarn <sub>` 中会落盘（装依赖）的子命令。 */
const PKG_WRITE_SUB = new Set(['install', 'i', 'add', 'ci', 'uninstall', 'remove']);

/** `sed`/`perl` 的原地写开关（`-i` 可在任意位置，含 `-i.bak`）。 */
function hasInPlaceFlag(tokens: readonly string[]): boolean {
  return tokens.some((t) => /^-[A-Za-z]*i/.test(t) && !t.startsWith('--'));
}

/**
 * 保守判定一条命令是否**写形**（shell 影子/强制判据）。
 *
 * 只回答“形状像写”，不回答“这一次真写到了哪”——后者要执行完才知道。
 * 两边标本：
 *   · 该命中：`rm x` / `git commit -m` / `pnpm install` / `mkdir -p x` / `sed -i` / `tee f`；
 *   · 不该命中：`ls` / `git status` / `pnpm test` / `npm test` / `grep` / `cat f | grep x`。
 *
 * 分段按 shell 大类分隔符切（`&&` `||` `;` `|`），逐段只看**首个命令词**（跳过 `sudo` 与前缀赋值），
 * 避免把 `grep "git commit" f` 这类参数里的字面量当成动作。
 */
export function isWriteShapedCommand(command: string | null | undefined): boolean {
  const cmd = String(command ?? '');
  if (!cmd.trim()) return false;
  const segments = cmd.split(/\s*(?:&&|\|\||;|\|)\s*/);
  for (const segment of segments) {
    const tokens = segment.trim().split(/\s+/).filter(Boolean);
    if (tokens.length === 0) continue;
    let i = 0;
    while (i < tokens.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(tokens[i]!)) i++;
    if ((tokens[i] ?? '') === 'sudo') i++;
    const head = (tokens[i] ?? '').split('/').pop() ?? '';
    if (!head) continue;
    if (WRITE_COMMANDS.has(head)) return true;
    if ((head === 'sed' || head === 'perl') && hasInPlaceFlag(tokens.slice(i + 1))) return true;
    const sub = tokens[i + 1] ?? '';
    if (head === 'git' && GIT_WRITE_SUB.has(sub)) return true;
    if ((head === 'npm' || head === 'pnpm' || head === 'yarn') && PKG_WRITE_SUB.has(sub)) return true;
  }
  return false;
}

/**
 * 建单表单的**预填**词表（只建议、可改、不静默写入）：
 *   含**边界语**的「仅读/只读」⇒ `仅读`；含「只出方案/不动代码/不启动实施」⇒ `仅方案`；否则空串（不预填）。
 *   「边界语」判据见 `readOnlyIsBoundary`——叙述性「只读扫描仓库」不再触发「仅读」。
 */
export function suggestPermissionScope(text: string | null | undefined): string {
  const s = String(text ?? '');
  if (!s.trim()) return '';
  if (readOnlyIsBoundary(s)) return '仅读';
  if (/只出方案|不动代码|不启动实施/.test(s)) return '仅方案';
  return '';
}

/**
 * zx_20261208_2 S1：按**字段来源**预填——验收标准是短字段、显式意图，优先于长描述。
 *
 * 真标本：描述里的「只读扫描仓库 / 只读查询」是执行叙述；验收标准写的是「只出规划方案，不动代码」。
 * 只看拼在一起的长串会被前者的位置压掉后者；按字段分权后得「仅方案」，plans/ 可写。
 * 两字段都判不出 ⇒ 空串（不预填，保持旧默认）。
 */
export function suggestPermissionScopeFromFields(fields: {
  description?: string | null;
  acceptance?: string | null;
}): string {
  const fromAcceptance = suggestPermissionScope(fields.acceptance);
  if (fromAcceptance) return fromAcceptance;
  return suggestPermissionScope(fields.description);
}
