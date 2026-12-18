/**
 * 执行策略纯函数（zx_20261018_1 批九「收」）。
 *
 * 从 `agent-executor.ts` **原样抽出**（零行为变化）：计价币种、探索/配额判据、
 * 循环身份与游程、D3 处置粒度、预算档位与两档保留名单、金额上限承诺。
 *
 * ⚠ 本模块**零 import、不碰 DB**——受控回归可直跑真实现（不在断言里另抄一份判据）。
 *   `agent-executor.ts` 保留同名导出（旧调用点不裂，同 `acceptance-check` 范式）。
 */
// zx_20260904_7 (2026-09-04): 成本统一按人民币(CNY)计费展示——模型单价按 provider 币种（与"模型管理"列表同口径）
export const USD_TO_CNY_RATE = 7.2; // 仅对 USD 计价的模型生效（可校准）
// 国内厂商价按 CNY；OpenAI/Anthropic/Google 等按 USD
const CNY_PROVIDER_RE = /deepseek|qwen|zhipu|glm|moonshot|doubao|bytedance|minimax|stepfun|kimi|baichuan|hunyuan|ernie|yiyan|lingyi/i;
export function modelPriceInUsd(modelName: string): boolean { return !CNY_PROVIDER_RE.test(modelName || ''); }
export function cnyFactor(modelName: string): number { return modelPriceInUsd(modelName) ? USD_TO_CNY_RATE : 1; }

// ── 探索类调用的判据（zx_20260916_1 M2：单一真源）────────────────────────────────
// 原为 `runTaskExecution` 内部的局部 const/箭头函数；上提到模块作用域并导出，使受控回归能跑**真实现**
// （不另抄一份判据）。上提后语义不变，三处消费点：工具循环检测、D3 命令高频探索闸、A3 工具配额。
// 只读探索工具：连续多次调用(不同参数)属正常探索，不参与"同工具循环"检测
export const EXPLORATION_TOOLS = new Set(['read_file', 'list_files', 'search_content', 'file_retrieval', 'get_current_time']);
// 只读型 bash 命令（目录/文件探索）：与 EXPLORATION_TOOLS 一视同仁，避免 find/ls/cat 枚举大型源码被误判为死循环。
// 不含 python3/node/git/echo——它们可能有副作用或真死循环，仍参与循环检测。
// zx_20261215_3 B3（M-09）：`sed`/`awk` 的只读读文件形态（`sed -n … file`、`awk '…' file`）同样是探索——
//   它们早在 bash 白名单 `SAFE_READONLY_COMMANDS` 里可执行，却没在这里计数，导致模型靠 `sed -n`/`awk`
//   绕过探索配额（S2 在 40 次告警后仍大量放行）。写形 `sed -i`/带输出重定向仍由 bash 白名单拒绝，判据不放宽。
// zx_20261218_1 S4（M-01）：改钉——**单文件只读** `sed -n '<行号范围>p' <单个文件>` 与 `head/tail` 同豁免
//   （`isExplicitSingleFileRead` 补认这一支）；sed 的写回（`-i`）/多文件/复杂脚本（`-e`/`-f`/`w`/`r`/`e`/`s`）
//   仍计配额；`awk` 仍不豁免。本集合（探索分类）一字未动——豁免只在 `isExplicitSingleFileRead` 一处。
export const READ_ONLY_BASH_CMDS = new Set(['cat', 'head', 'tail', 'wc', 'ls', 'find', 'tree', 'pwd', 'grep', 'file', 'du', 'df', 'diff', 'which', 'whoami', 'date', 'env', 'uname',
  // zx_20261105_1 M6：只读内省也是探测（与 bash 白名单同批增补）。
  'javap', 'stat', 'shasum', 'md5sum',
  // zx_20261215_3 B3：只读读文件形态的 sed/awk（与 SAFE_READONLY_COMMANDS 同尺）。
  'sed', 'awk']);

/**
 * zx_20261105_1 M6：构建/运行命令**一律不计探索次数**。
 *
 * 文案（`makeNonExplorationCappedTool` 的拒绝语）已承诺"跑测试/构建/git 提交等收尾命令照常放行"；
 * 这些命令本就不在 `READ_ONLY_BASH_CMDS` 里，本集合把这条承诺变成**显式判据**——防未来有人
 * 把 `java`/`node` 当成只读探测补进集合，让"收尾"悄悄改吃探索额度。
 */
export const BUILD_RUN_COMMANDS = new Set([
  'mvn', 'gradle', 'npm', 'pnpm', 'yarn', 'make', 'cmake', 'javac', 'java', 'python', 'python3', 'node', 'docker',
]);

export function isExplorationCall(toolName: string, args: unknown): boolean {
  // zx_20261218_3 S2（M-02）：两把 shell 的「只读探索」判据都再或上**只读内联解释器探针**
  //   （`python3 -c` / `node -e`，判据见 `isReadOnlyInlineInterpreterProbe`）——与 `countsTowardToolQuota`
  //   同引这一份，故 `python3 -c` 配额耗尽后与 `grep -rn` 一样被 `exploration_limit` 拒。
  if (EXPLORATION_TOOLS.has(toolName)) return true;
  const cmd = (args as { command?: string } | undefined)?.command?.trim() ?? '';
  if (toolName === 'bash') return isReadOnlyProbeCommand(args) || isProbeScriptCommand(args) || isReadOnlyInlineInterpreterProbe(args);
  if (toolName === 'execute_command') {
    // ① 只读验证命令(如 python3 -m py_compile / --version)不参与循环检测，避免收尾验证被误判为死循环（zx_20260909 #7a 原意）
    if (/^(python3?|node)\s+(-m\s+py_compile|--version|-V|-v)\b/.test(cmd)) return true;
    // ② zx_20260922_1 M1（F3 顺带裁定·取 a）：**只读探测**同样是探索，与 `bash` 走**同一份白名单**。
    //   旧写法只答 ①，于是同一条 `ls -la`：`bash` 判探索、`execute_command` 判"非探索"——换一把 shell 即
    //   绕过探索收敛闸与配额处置（与 F13「换个名字做同一件事」同族）。两支相或后，两把 shell 在
    //   **计数尺**（`exploreCmdN` / `countsTowardToolQuota`）与**处置尺**（`makeNonExplorationCappedTool`）上同判。
    return isReadOnlyProbeCommand(args) || isProbeScriptCommand(args) || isReadOnlyInlineInterpreterProbe(args);
  }
  return false;
}

/**
 * 这条命令是否属"只读探测"（`ls`/`cat`/`find`…）——**按命令本身判，与承载它的 shell 工具无关**。
 * 它是 `isExplorationCall` 的 bash 分支与 A3 配额尺**共用的那一份**白名单判据。
 */
export function isReadOnlyProbeCommand(args: unknown): boolean {
  const cmd = (args as { command?: string } | undefined)?.command?.trim() ?? '';
  const head = cmd.split(/\s+/)[0]?.split('/').pop() ?? '';
  if (BUILD_RUN_COMMANDS.has(head)) return false;
  return READ_ONLY_BASH_CMDS.has(head);
}

/**
 * zx_20261216_1 B3（M-14）：**跑自写探针脚本**也计探索——`write_file _probe_*.py` + `python3 <它>` 曾是
 * 绕过探索配额的路径（S1 前 3.5 分钟写 12 个 `_probe_*.py` 跑了 59 次 bash；撞 40 次配额后又写
 * `_probe_..._grep.py` 继续跑）。只认脚本 basename 以 `_probe` 开头（或落 `data/_sandbox/` 的一次性脚本），
 * 不把正常测试/构建/校验命令算进来（它们照常不计额度）。
 */
export function isProbeScriptCommand(args: unknown): boolean {
  const cmd = (args as { command?: string } | undefined)?.command?.trim() ?? '';
  if (!cmd) return false;
  if (BUILD_RUN_COMMANDS.has(cmd.split(/\s+/)[0]?.split('/').pop() ?? '') === false) return false;
  return /\b(?:python3?|node|tsx|ts-node)\s+(?:[^\s;|&]*\/)?(?:_probe[^\s;|&]*\.(?:py|m?js|cjs|ts))/i.test(cmd)
    || /\b(?:python3?|node|tsx|ts-node)\s+(?:[^\s;|&]*\/)?data\/_sandbox\/[^\s;|&]*\.(?:py|m?js|cjs|ts)\b/i.test(cmd);
}

/**
 * zx_20261218_3 S2（M-02）：**只读内联解释器探针**——`python3 -c '<script>'` / `node -e '<expr>'`（`--eval` 同）。
 *
 * 病根（真事故 `fc4e262d` 监控 M-02，v2 已订正前提）：计数尺与拦截尺**本已同判**（两处都读
 *   `isExplorationCall`）——真因是**分类白名单**：`python3`/`node` 在 `BUILD_RUN_COMMANDS` ⇒
 *   `isReadOnlyProbeCommand` 恒 false，`isProbeScriptCommand` 只认 `_probe*.py`/`data/_sandbox` ⇒
 *   `python3 -c "…"` 被判「非探索」⇒ 既不计入 36、也不被拦，可无限只读查库/扫盘绕过配额
 *   （实况：配额 36/36 打满后 `python3 -c` 仍放行，`grep -rn` 已被 `exploration_limit` 拒）。
 *   本函数补的是**分类判据**（一处），不是再造第二把尺——它经同一个 `isExplorationCall` 被
 *   计数（`countsTowardToolQuota`）与处置（`makeNonExplorationCappedTool`）同引。
 *
 * 只认：解释器（`python`/`python3`/`node`）+ 内联开关（`-c` / `-e` / `--eval`）+ 非空脚本，且
 *   · **单行**：含换行 ⇒ false（多行 `python3 -c` 仍由 `illegal_char` 判据拒，不在此误放）；
 *   · **引号外无 shell 元字符**（`| & ; \` $ > < ( ) { }`）——引号里的 `;`/`|` 是脚本内容（同
 *     `maskQuotedSegments` 口径），引号外的才是管道/重定向/串联。
 *
 * 不归它管的口径（**一字不动**）：
 *   · `python3 <file>` / `node <file>` 的测试/构建脚本仍不计探索（只认既有 `_probe*.py`/`data/_sandbox` 规则）；
 *   · `python3 -m py_compile` 等只读验证仍不计配额（`countsTowardToolQuota` 不含它）；
 *   · 单文件只读豁免（`isExplicitSingleFileRead`：head/tail/cat/grep 单文件/`sed -n`）仍是另一把窄尺，不动。
 */
export function isReadOnlyInlineInterpreterProbe(args: unknown): boolean {
  const raw = (args as { command?: string } | undefined)?.command?.trim() ?? '';
  if (!raw) return false;
  if (/[\n\r]/.test(raw)) return false;
  if (/[|><;&`$(){}]/.test(maskQuotedSegments(raw))) return false;
  const words = splitShellWords(raw);
  const head = (words[0] ?? '').split('/').pop() ?? '';
  const flag = words[1] ?? '';
  const script = words[2] ?? '';
  if (!script.trim()) return false;
  if (head === 'python' || head === 'python3') return flag === '-c';
  if (head === 'node') return flag === '-e' || flag === '--eval';
  return false;
}

/**
 * zx_20261125_3 B5「限」：**明确单文件只读**——只用于 A3 探索配额的窄豁免，不改循环检测。
 *
 * 真标本：子任务 3 有 17 次 `exploration_limit`，多为 `head/cat/grep` 单个文件被拒；模型改用
 * `python3` 绕过。本判据只认五条命令、单个文件、无递归/glob/管道/重定向；`ls/find/grep -r` 仍计配额。
 * 纯函数、零 IO：文件/目录靠 basename 含 `.` 保守判定（无扩展名文件不豁免，宁可多计）。
 *
 * zx_20261218_1 S4（M-01）：补认**单文件只读 `sed -n '<行号范围>p' <单个文件>`**（与 head/tail 同性质；
 *   真标本 12/36 次探索是它，50 秒打满硬线）。只认 `-n` + 纯行号范围脚本 + 恰好一个文件操作数，
 *   写回/多文件/复杂脚本仍计配额（判据见 `isReadonlySedRangePrint`）；`awk` 仍不豁免。
 */
export function isExplicitSingleFileRead(args: unknown): boolean {
  const raw = (args as { command?: string } | undefined)?.command?.trim() ?? '';
  if (!raw) return false;
  // zx_20261203_6 S2-A：只对**引号外**判 shell 元字符——引号里的 `|`/`;`/`$` 是 grep 模式或参数值，
  //   不是管道/分隔符（真标本：`grep -n "a\|b" file` 曾被当成管道拒掉）。
  if (/[|><;&`$()\n]/.test(maskQuotedSegments(raw))) return false;
  // 按"引号内容算一个词"分词：`grep "a|b" f` ⇒ ['grep','a|b','f']。
  const words = splitShellWords(raw);
  const head = (words[0] ?? '').split('/').pop() ?? '';
  // zx_20261218_1 S4（M-01）：单文件只读 `sed -n '<行号范围>[p]' <单个文件>` 与 head/tail 同豁免。
  //   只认 `-n` + 纯行号范围脚本 + 恰好一个文件操作数；`-i`/`-e`/`-f`/写回命令/多文件/通配一律不豁免。
  if (head === 'sed') return isReadonlySedRangePrint(words.slice(1));
  // zx_20261127_4 B3-b：补上"产出后自检"用的四条元数据命令（`stat` 看大小/mtime、`file` 看类型、
  //   `shasum`/`md5sum` 看内容指纹）——它们同样是**单文件**、无递归、无通配，与 `wc` 同性质。
  if (!['cat', 'head', 'tail', 'wc', 'grep', 'stat', 'file', 'shasum', 'md5sum'].includes(head)) return false;
  if (head === 'grep' && words.slice(1).some((w) => /^(?:-r|-R|--include|--exclude|--recursive)/.test(w))) return false;
  // zx_20261203_6 S2-A：带值选项（`-A 120` / `-e pat` / `head -n 50`）的值不是操作数；
  //   否则 `grep -A 120 <单文件>` 会把 `120` 误当操作数 ⇒ 单文件被判成"多操作数"而计配额。
  const valueOpts: Record<string, Set<string>> = {
    head: new Set(['-n', '-c', '--lines', '--bytes']),
    tail: new Set(['-n', '-c', '--lines', '--bytes']),
    grep: new Set(['-A', '-B', '-C', '-m', '-e', '-f', '--max-count', '--after-context', '--before-context', '--context', '--regexp', '--file']),
    stat: new Set(['-c', '--format']),
    shasum: new Set(['-a', '--algorithm']),
    md5sum: new Set(['-a', '--algorithm']),
    cat: new Set<string>(),
    wc: new Set<string>(),
    file: new Set<string>(),
  };
  const takesValue = valueOpts[head] ?? new Set<string>();
  const operands: string[] = [];
  let patternViaOption = false;
  for (let i = 1; i < words.length; i++) {
    const w = words[i]!;
    if (w.startsWith('--') && w.includes('=')) {
      if (/^--(?:regexp|file)=/.test(w)) patternViaOption = true;
      continue;
    }
    if (takesValue.has(w)) {
      if (w === '-e' || w === '--regexp' || w === '-f' || w === '--file') patternViaOption = true;
      i++; // 吞掉选项值
      continue;
    }
    if (w.startsWith('-') && w !== '-') continue; // 无值开关
    operands.push(w);
  }
  const target = head === 'grep'
    ? (patternViaOption ? (operands.length === 1 ? operands[0]! : '') : (operands.length === 2 ? operands[1]! : ''))
    : (operands.length === 1 ? operands[0]! : '');
  return isSingleFileOperand(target);
}

/**
 * 单文件操作数的**本名判据**（所有被豁免的命令共用这一处）：无扩展名/目录/通配一律保守不豁免。
 * 纯函数、零 IO（不 stat 盘）。
 */
function isSingleFileOperand(target: string): boolean {
  if (!target || target.endsWith('/') || /[*?\[\]]/.test(target)) return false;
  const base = target.split('/').pop() ?? '';
  if (!base || base === '.' || base === '..') return false;
  return base.includes('.');
}

/**
 * zx_20261218_1 S4（M-01）：**单文件只读 `sed -n '<行号范围>[p]' <单个文件>`** 的窄判据
 * （`isExplicitSingleFileRead` 的一支；零 IO 纯函数）。
 *
 * 只认：`-n` + 一个纯行号范围脚本（`N`、`N,M`、`N,$`，可在范围后带 `p`，如 `1,60p`/`181,260p`/`120p`）
 *       + 恰好一个文件操作数（复用 `isSingleFileOperand` 的本名规则）。
 * 其余一律 `false` ⇒ 仍计探索配额：`-i`（写回）、`-e`/`-f`（外部/多脚本）、`s///`/`w`/`r`/`e` 等命令、
 * 多文件、通配、引号外管道/重定向/分号（后者已在调用方 `maskQuotedSegments` 处挡掉）。
 */
const SED_RANGE_PRINT_RE = /^\d+(?:,(?:\d+|\$))?p?$/;

function isReadonlySedRangePrint(args: readonly string[]): boolean {
  let sawN = false;
  let script: string | undefined;
  const operands: string[] = [];
  for (const w of args) {
    if (w.startsWith('-') && w !== '-') {
      if (w === '-n') { sawN = true; continue; }
      return false; // -i / -e / -f / 任何其它选项：不豁免（宁可多计）
    }
    if (script === undefined) { script = w; continue; }
    operands.push(w);
  }
  if (!sawN || script === undefined || !SED_RANGE_PRINT_RE.test(script)) return false;
  if (operands.length !== 1) return false;
  return isSingleFileOperand(operands[0]!);
}

/** 把引号内内容替换成空格，只留下引号外的字符——用于判"是不是真的管道/重定向"。 */
function maskQuotedSegments(cmd: string): string {
  let out = '';
  let quote: '"' | "'" | null = null;
  for (const ch of cmd) {
    if (quote) {
      if (ch === quote) quote = null;
      out += ' ';
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      out += ' ';
      continue;
    }
    out += ch;
  }
  return out;
}

/** 简易 shell 分词：引号内容算一个词（去引号），空白分词。够用于单文件只读判据。 */
function splitShellWords(cmd: string): string[] {
  const out: string[] = [];
  let cur = '';
  let quote: '"' | "'" | null = null;
  for (const ch of cmd) {
    if (quote) {
      if (ch === quote) quote = null;
      else cur += ch;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }
    if (/\s/.test(ch)) {
      if (cur) { out.push(cur); cur = ''; }
      continue;
    }
    cur += ch;
  }
  if (cur) out.push(cur);
  return out;
}

/**
 * A3 工具配额是否应计入这一次调用（zx_20260916_1 M2）。
 *
 * 口径（§4.1① 的"计数同尺"）：**只有 `bash` / `execute_command` 按"探索类"收窄**——
 * 只读探测（`ls`/`cat`/`find`…）吃额度，**收尾命令一律不吃**（跑测试/构建/git 提交/py_compile 核验）；
 * **其余配了额度的工具每次调用都计**。
 *
 * 两处**仍未并成一次调用**，但原①已不成立（zx_20260922_1 M1 就地订正）：
 * ① ~~它的 `execute_command` 分支答的是另一个问题（只豁免 py_compile/--version）：复用会把额度尺倒过来~~
 *    ——该分支自 M1 起是「循环豁免 ∪ 只读探测」，故对**两把 shell 工具**，本函数与 `isExplorationCall`
 *    **同判**（都等于 `isReadOnlyProbeCommand`，且 `py_compile`/`--version` 在两者上都不计入）。
 *    不合并只因②仍成立：它俩对**非 shell** 工具答的仍不是同一件事（下条反证即为此设）。
 * ② `search_web`(3/5) 与 `read_web`(5/8) 既不在 `EXPLORATION_TOOLS` 里、也不是 shell 工具，
 *    若字面照搬"只计探索类"它们将**永不触发** ⇒ 两道既有闸门被**静默废掉**（不报错、不告警），
 *    违反 §4.2「不取消既有闸门」。故非 shell 配额工具一律逐次计入，未知/未来新增者也默认计入
 *    （默认方向 = 不放松闸门）。
 */
export function countsTowardToolQuota(
  toolName: string,
  args: unknown,
  opts?: { fileReadsExempt?: boolean },
): boolean {
  if (toolName === 'bash' || toolName === 'execute_command') {
    // zx_20261218_3 S2（M-02）：只读内联解释器探针（`python3 -c` / `node -e`）与同类只读探索**同计**——
    //   与 `isExplorationCall` 的 shell 两支引的是**同一份**判据 `isReadOnlyInlineInterpreterProbe`，
    //   不在这里另写第二处判断；`python3 <file>` / `node <file>` 测试构建脚本仍不计。
    if (!isReadOnlyProbeCommand(args) && !isProbeScriptCommand(args) && !isReadOnlyInlineInterpreterProbe(args)) return false;
    // zx_20261125_3 B5：明确单文件只读不计配额；目录枚举/递归仍计。
    if (opts?.fileReadsExempt && isExplicitSingleFileRead(args)) return false;
    return true;
  }
  return true;
}

// ── A1/A3 循环判据的「同一性」与「游程」（zx_20260922 M1/M2）─────────────────────
// 病根（`plans/improve/zx_20260922.md` §1.2，真任务 `a290ae2b` 实机）：判据问的是「你是不是又在用这把
// **工具**」，而它该问的是「你是不是又在做同一件事」。旧写法对非写工具一律 `return toolName`，把
// `git … status --short` / `git … log --oneline -10` / `ls -la …` 这些**互不相同**的命令读成
// 「连续 6 次调用同一工具(bash)」并硬暂停——**四步、十六秒、零产出**。
//
// 承本仓既有手法（同 `pause-reason.ts` 开篇）：抽成**零 import、不碰 DB 的纯函数**并导出，使受控回归
// 能跑**真实现**。旧实现内联在 `executeTask` 巨闭包内，**无导出、无法直调**——这正是本缺陷潜伏至今的
// 原因（rr 覆盖实测 = 0，见方案 §1.7）。
//
// ⚠ 「身份」按**完整调用**取，是刻意**不造**一条贯穿各类工具的统一本质（同「家族相似」）：写工具看
//   文件、shell 看命令、read_file 看路径，硬造通解只会再造一次误判。取完整调用后，「写不同文件属正常
//   批量」的旧特例**自动成立**（不同 filePath ⇒ 不同参数），故该特例可删而语义不丢。

/** 循环游程：**连续多少步**只在重复同一件事。`len = 0` 表示游程已断（此时 `fp` 为空串）。 */
export interface LoopRun {
  /** 命中的调用身份（`toolCallFingerprint` 的产物）；游程断时为空串 */
  readonly fp: string;
  /** 连续步数 */
  readonly len: number;
}

/** 游程已断（起手态 / 被打断后的态）。**冻结**：它是共享常量，任一处改写都会污染所有调用方。 */
export const EMPTY_LOOP_RUN: LoopRun = Object.freeze({ fp: '', len: 0 });

/**
 * 一次调用的**身份**——判「是不是同一件事」只看它，**不看工具名**。
 *
 * ⚠ 返回值**只用于判等**，**不得**直接展示：`write_file` 的 `content` 动辄几十 KB。要展示用
 *   `describeToolCall`（zx_20260922 M4）。
 */
export function toolCallFingerprint(toolName: string, args: unknown): string {
  let argKey: string;
  try { argKey = JSON.stringify(args ?? null) ?? 'null'; } catch { argKey = '(不可序列化)'; }
  return `${toolName}:${argKey}`;
}

/** 从指纹取回**工具名**（`toolCallFingerprint` 的逆）。参数 JSON 里可能含 `:`，故取**首个**分隔。 */
export function fingerprintToolName(fp: string): string {
  const i = fp.indexOf(':');
  return i < 0 ? fp : fp.slice(0, i);
}

/**
 * 把指纹转成**给人看**的一行（zx_20260922 M4）——停因可核。
 *
 * 病根（§1.2）：账上那句「连续 6 次调用 bash」是**名**，抹平了底下六件不同的事 ⇒ 判读者据此去查
 * "模型是不是卡了"，而真相是**判据误报**。误报的余毒不止停一次，还在账上留一条**错因**。
 * 带上指纹后，误报时人**一眼可判**：看见几条不同命令摆在那里，立刻知道是引擎错了。
 *
 * ⚠ 与 `toolCallFingerprint` 是**两个用途**：那个求**判等**（须逐字、可含几十 KB 的 `content`），
 *   这个求**可读**（须短、须去换行）。**不得**混用——`fp` 直接进文案会把账本撑爆。
 */
export function describeToolCall(fp: string, maxLen = 120): string {
  const name = fingerprintToolName(fp);
  const raw = fp.slice(name.length + 1);
  let summary = raw;
  try {
    const a = JSON.parse(raw) as Record<string, unknown> | null;
    if (a && typeof a === 'object' && !Array.isArray(a)) {
      const keys = Object.keys(a);
      // 单键且值为字符串（`bash{command}` / `read_file{filePath}` 这类）⇒ 直接给值，别让 `command=` 喧宾夺主
      const only = keys[0];
      summary = keys.length === 1 && only !== undefined && typeof a[only] === 'string'
        ? String(a[only])
        : keys.map((k) => `${k}=${JSON.stringify(a[k])}`).join(' ');
    }
  } catch { /* 非 JSON（如 "(不可序列化)"）⇒ 原样用 */ }
  summary = summary.replace(/\s+/g, ' ').trim();
  if (summary.length > maxLen) summary = `${summary.slice(0, maxLen)}…`;
  return summary ? `${name}: ${summary}` : name;
}

/**
 * 给定**本步**的调用指纹与上一步的游程，返回本步之后的新游程（zx_20260922 M2）。
 *
 * 计量单位是**步**（模型的一次决策），**不是调用的个数**：
 *   本步去重后**恰 1 件**事、且与上一步那件相同 ⇒ `len + 1`；
 *   恰 1 件但与上一步不同                   ⇒ 起新游程，`len = 1`；
 *   **0 件**（本步全是只读探索）或 **≥2 件不同**的事 ⇒ 打断，`len = 0`。
 *
 * 为何按步不按次：一步内的**并行**调用不是"连续"（同一步里既发生 A 又发生 B，本身即非重复）；而"连续"
 * 也不是调用自身的属性，它由「上一步做了什么」与「这一步做了什么」和合而成。
 *
 * ⚠ 入参在函数内**去重**（幂等）：调用方传原始集合或去重集合都得到同一结果，防"另抄一份判据"。
 * ⚠ 本函数**不设窗口上限**——上限只该有 `toolLoopWarn` / `toolLoopHard` 一处来源。旧实现硬编码窗口 8，
 *   使 A股投顾项目 `warn=10 / hard=17` 的闸门**恒不可达**（静默失效，见方案 §1.5）。
 */
export function advanceLoopRun(stepFps: readonly string[], prev: LoopRun): LoopRun {
  const uniq = [...new Set(stepFps)];
  if (uniq.length !== 1) return EMPTY_LOOP_RUN;
  const fp = uniq[0]!;
  return fp === prev.fp ? { fp, len: prev.len + 1 } : { fp, len: 1 };
}

// ── D3 探索收敛闸的"处置粒度"判据（zx_20260917 M5b·病根④）────────────────────────
// 病根：**同一文件里两把尺**——计数（`:exploreCmdN++`）按**命令的种类**收窄（跑测试/`git commit` 不计数），
// 而禁用动作却按**工具的名字**整工具拉黑（含 `bash`/`execute_command`）⇒ 收尾命令一起被弹回。
// 治法：把"这个工具的**每一次**调用都是探索吗"变成一处可判的事实，禁用动作按它分流。

/**
 * **混合类** shell 工具：同一工具**既可探索也可收尾**（`ls` vs `git commit`）
 * ⇒ 只能**逐调用**判，**不得整工具禁用**。**唯一一处列举**——D3 的计数尺与处置尺都读它，
 * 尺一与尺二因此不可能再分家（本批的靶心）。
 */
export const MIXED_SHELL_TOOLS: ReadonlySet<string> = new Set(['bash', 'execute_command']);

/**
 * D3 的**处置范围**（唯一一处列举）：原本是 `killKeys` 里的行内字面量。含混合类，故**不能**由纯探索集推出。
 * zx_20261217_5 B2（M-02/M-20）：`search_content` **不在**此列——它不占探索配额，是配额文案明示的
 *   免费替代（`tool-registry` 的 hardMsg「替代出路：read_file / search_content 不占本配额」）；旧实现把它
 *   放进收敛处置范围 ⇒ 收敛时把替代出路一并禁用（文案与行为自相矛盾）。收敛只禁 `search_web` + 窄化两把 shell。
 */
export const D3_GATE_TOOLS: readonly string[] = ['search_web', 'execute_command', 'bash'];

/**
 * 该工具的**每一次**调用是否都是探索——`true` ⇒ 整工具禁用与逐调用判**同义**；`false` ⇒ 只能逐调用判。
 *
 * ⚠ **不得**把 `search_web` 补进 `EXPLORATION_TOOLS` 来实现本函数：`EXPLORATION_TOOLS` 是
 * **循环检测与 A3 配额**的口径，`countsTowardToolQuota` 依赖 `isExplorationCall('search_web') === false`
 * 才能让 3/5、5/8 两张配额闸继续生效（见其注释②与 `rr_zx_20260916_1` 的断言）；合并会把 A3 的尺**倒过来**。
 * 故此处把"非 shell 的纯搜索工具"当作**本函数自己的**第三个事实来源，与上面两个常量并列、各列一次。
 *
 * ⚠ 也**不得**用它冒充"是否属 D3 处置范围"：`read_file`/`list_files` 等纯探索工具**不在**
 * `D3_GATE_TOOLS` 里（D3 有意保留它们作为探索出路），本函数对它们仍如实答 `true`。
 */
export function isExplorationToolAlways(toolName: string): boolean {
  if (EXPLORATION_TOOLS.has(toolName)) return true;
  if (toolName === 'search_web') return true; // 网络搜索无"收尾"用法
  return D3_GATE_TOOLS.includes(toolName) && !MIXED_SHELL_TOOLS.has(toolName);
}

/** `toolMap` 条目的最小形状（它本身是 `Record<string, unknown>`，故按结构表达而非 SDK 类型） */
export interface ToolStubLike {
  description?: string;
  parameters?: unknown;
  execute: (args: unknown, opts?: unknown) => unknown;
}

/**
 * 把**混合类**工具包成"**仅拒探索调用**"的桩（zx_20260917 M5b·病根④）：收尾调用**原样委托**原实现。
 *
 * 与 `disableToolGracefully`（整工具禁用）**并列而非取代**——纯探索工具仍走整工具禁用。
 * ⚠ 调用方须用**独立**的记账集合（不是 `disabledTools`）：本桩之后该工具**仍然可用**，
 * 记进 `disabledTools` 会把"收尾照常"谎报成"整个工具没了"，且会让预算档位等按它分支的逻辑误判。
 */
export function makeNonExplorationCappedTool(
  toolName: string,
  original: ToolStubLike,
  reason: string,
  opts?: { fileReadsExempt?: boolean },
): ToolStubLike {
  return {
    ...original,
    // zx_20261105_1 M6：拒绝载荷带 `deny_kind`（模型可见文案仍是原 `error`，一字未改）——
    //   调用方据此把这次拒绝落运行证据，`limitations` 得以列出真实拒绝原因。
    //
    // zx_20261127_4 B3-b「度」：**处置尺与计数尺同判**。此前计数器（`countsTowardToolQuota`）对
    //   "明确单文件只读"（`isExplicitSingleFileRead`）已豁免，拒绝这里却仍按 `isExplorationCall` 一刀切 ⇒
    //   真标本 `06f9ecf0` 在写完全部界面盘点后，`wc -l -c <自己刚写的文件>` 被以"探索类"拒掉，
    //   模型连自己产出的行数都核对不了（于是产出里留下了"1 页 spinner"这种过时数字）。
    //   现在两处认同一个开关 `engine.explore_quota_file_reads`：开则单文件自检不被拒，关则逐字回旧行为。
    execute: async (args: unknown, opt?: unknown) => {
      const exploratory = isExplorationCall(toolName, args);
      const selfCheck = exploratory && !!opts?.fileReadsExempt && isExplicitSingleFileRead(args);
      return selfCheck ? original.execute.call(original, args, opt) : (exploratory
        ? JSON.stringify({ error: reason, deny_kind: 'exploration_limit' })
        : original.execute.call(original, args, opt));
    },
  };
}

// zx_20260910_5 M1: 预算带位骨架（单一真源）——token 闸与费用闸共用同一档位定义，防判据分身（zx_20260910_3 G5 教训）。
// 98%→5 硬收尾 / 95%→4 禁探索 / 75%→3 收敛(研究/文档类禁搜索) / 60%→2 预警 / 否则 1
export function budgetBandOf(ratio: number): number {
  return ratio >= 0.98 ? 5 : ratio >= 0.95 ? 4 : ratio >= 0.75 ? 3 : ratio >= 0.60 ? 2 : 1;
}

/**
 * zx_20260922_1 M6（F10）: 两档预算闸**实际保留**的工具集合——导出以便受控回归跑**真名单**，
 * 而不是在断言里照抄一份（照抄证的是夹具自己）。
 *
 * - `BUDGET_HARD_STOP_TOOLS`（band ≥ 5，98% 硬上限）：只留产出/收尾 + 求助。
 *   ⚠ `escalate_to_human` **必须在册**：它不读不写不耗上下文，与"禁读禁执行防上下文膨胀"不冲突；
 *   而硬上限正是最需要求助的一刻——此前漏登，真库标本 `a290ae2b` 07:17:40 的求助被亲手挡回。
 * - `BUDGET_WARN_TOOLS`（band ≥ 4，95% 档）：额外保留读/执行/edit_file 以完成当前原子改动，
 *   外加 `create_task`（见下）。
 *
 * ⚠ `create_task` **只在 band 4 保留、band 5 仍禁**（zx_20260923 M4-b）：它不读盘、不执行、不回传
 *   上下文，"把活派出去"恰是预算告警时最该继续的能力。真库标本 `a290ae2b` 的 07:13:45 会话行里，
 *   一个被题面要求"逐里程碑建子任务"的任务，在花到 95% 的那一刻被本名单亲手关掉了 `create_task`，
 *   08:00 又因"没建子任务"被缺口核查拦下——**门是自己关的，锁是自己上的**。硬上限（98%）仍禁：
 *   到那一步系统的要求是收尾，不是再开新摊子。
 *
 * ⚠⚠ `update_task_status` **两档**都必须在册（zx_20261013_2 批二，与上一条**同形复发**）：
 *   它是**收尾工具**（改既定/子任务终态），与 `finalize_task` 同族；而 `finalize_task` 的收口前提恰是
 *   "子任务全终态"⇒ 少了它，band 5 就成了"门是本名单关的、锁也长在本名单上"的**结构死锁**：
 *   `finalize_task` 因"子任务未终态"被拒、`update_task_status` 又不在手上 ⇒ **无路可退**。
 *   真库标本 `7c39678e`（2026-10-13）逐字承认此死锁，唯一逃生口只剩 `escalate_to_human`。
 *   两档都补：band 4（95%）有**同一个洞**（`finalize_task` 也在册），只堵 band 5 会在 band 4 复发。
 *   ⚠ 已复核"它能否被用来改分逃逸质量闸"：**否**——该工具**无任何写分入参**，分一律由
 *   `assessCompletionQuality` 从产出证据算出（`tools/control.ts` 的 `update_task_status.execute`），
 *   且 `selfCompleteBan` 禁止把**当前执行中**的任务自标 `completed`。故无需"band 5 只许置终态不许改分"
 *   的额外围栏。边界仍由 `create_task`/写类工具继续守着（本名单**不放**它们进 band 5）。
 *
 * **不在册的即被禁用**（`disabledTools.add`）。改动这两份名单等于改"预算到顶还能干什么"，勿随手加。
 */
export const BUDGET_HARD_STOP_TOOLS = [
  'write_file', 'create_deliverable', 'register_deliverable', 'finalize_task', 'update_task_status', 'ask_user', 'escalate_to_human',
  // zx_20261216_1 B2（M-15）：98% 档仍保留 edit_file——实施中途被预算闸禁掉 edit_file 会让 4 处补丁落不了盘
  //   （真库标本 S1：94 行调查完、正要 apply 时被拒「工具 edit_file 已禁用」，只能交 partial 底稿）。
  //   read_file/bash 仍禁（防继续读大输出膨胀 context），只留「把当前原子改动写完」。
  // zx_20261217_1 B2（修 M-19）：`execute_command` 逐步放回硬限白名单，但由 exec-step 包一层
  //   「仅放行 git add / git commit 收尾提交」的窄口（`isHardCapGitClosingCommand`）；
  //   其余命令在 98% 档仍被拒——不放任大输出回传，也不让「已完成改动」因无法提交而卡死收口。
  'edit_file',
  'execute_command',
] as const;

export const BUDGET_WARN_TOOLS = [
  'write_file', 'create_deliverable', 'register_deliverable', 'finalize_task', 'update_task_status', 'ask_user', 'escalate_to_human',
  'read_file', 'execute_command', 'bash', 'edit_file', 'create_task',
] as const;

// zx_20260910_6 M1（语言游戏）：金额上限是一场**承诺游戏**——须有许诺者。
// 原三级链 `Number(task) || Number(project) || ARCHETYPE_BUDGETS[archetype].cost` 把
// "用户设的"与"系统凭空兜底的"坍缩成同一个数（真库事故见 PLAN_zx_20260910_6 §0.1），
// 于是一个从无校准依据的常量冒充了用户意图。此处让**来源**成为一等公民：
// 只有任务级或项目级**显式设过**（有限且 >0）才返回 >0，否则如实为 0（= 无金额闸）。
export function resolveCostBudget(
  taskCtx: { max_cost_usd_per_task?: number },
  projBudget: { max_cost_usd_per_task?: number },
): { maxCost: number; src: 'task' | 'project' | 'none' } {
  const t = Number(taskCtx?.max_cost_usd_per_task);
  if (Number.isFinite(t) && t > 0) return { maxCost: t, src: 'task' };
  const p = Number(projBudget?.max_cost_usd_per_task);
  if (Number.isFinite(p) && p > 0) return { maxCost: p, src: 'project' };
  return { maxCost: 0, src: 'none' }; // 没有许诺者 ⇒ 不是上限
}
