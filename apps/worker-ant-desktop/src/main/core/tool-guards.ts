/**
 * zx_20260911_3 B 线：工具层「沉默错误」的三处判据收敛。
 *
 * 抽为不依赖 electron 的模块，使受控回归能**直接跑真实现**而非复刻判据
 * （承 task-accounting.ts 的同一约定：复刻的断言只是自我印证）。
 *
 * E11 `matches:0` 把「路径不对」与「确实没有」合成同一个符号（维特根斯坦·私人语言批判）；
 * E12 `command.split('|')` 把 shell 的管道与 regex 的交替混为一个符号（语言游戏）；
 * E13 落单 UTF-16 半代理让 JSON.stringify 产出非法转义、压缩请求 400。
 */
import fsp from 'node:fs/promises';
import path from 'node:path';
import type { Stats } from 'node:fs';
// 多段层要在**每一段**上复跑同一个意图分类器（见 `evaluateMultiSegment`）——分类规则只此一处。
import { classifyBashCommand } from './sandbox.js';
// zx_20261218_3 S2（M-01）：拒绝建议要按**任务写范围**说话——口径真源在 `task-scope.ts`（此处只取类型）。
import type { WriteScopeKind } from './task-scope.js';

/**
 * E12 引号感知的管道切分：shell 里**只有引号外的裸 `|` 才是管道**。
 *
 * 此前 `command.split('|')` 把 `grep -n "a\|b" file` 切成两段，段首 token 成了 `"a\|b"`
 * 这类碎片 → 查 SAFE 白名单必不在 → 用户收到「不在只读白名单」而命令其实完全只读。
 * 规则：单/双引号内的 `|` 与转义 `\|` 均不切分；引号状态与反斜杠转义按 shell 通行语义跟踪。
 * **切分方式**改变，`SAFE` 命令集与其余拦截规则**一字不动**（方案 §六 红线）。
 */
export function splitShellPipes(command: string): string[] {
  const segs: string[] = [];
  let cur = '';
  let quote: '"' | "'" | null = null;
  for (let i = 0; i < command.length; i++) {
    const ch = command[i]!;
    if (quote) {
      cur += ch;
      if (ch === '\\' && quote === '"') {
        if (i + 1 < command.length) { cur += command[i + 1]!; i++; }
      } else if (ch === quote) {
        quote = null;
      }
      continue;
    }
    if (ch === '"' || ch === "'") { quote = ch; cur += ch; continue; }
    if (ch === '\\') { cur += ch; if (i + 1 < command.length) { cur += command[i + 1]!; i++; } continue; }
    if (ch === '|') { segs.push(cur); cur = ''; continue; }
    cur += ch;
  }
  segs.push(cur);
  return segs;
}

/** 只读 shell 命令白名单（单一真源；改此集合即改行为，须有方案依据） */
export const SAFE_READONLY_COMMANDS = new Set([
  'cat', 'head', 'tail', 'wc', 'ls', 'find', 'tree', 'pwd', 'grep', 'awk', 'sed', 'echo', 'sort', 'uniq',
  // zx_20261206_3 S3：`tr` 是纯 stdin→stdout 过滤器（`-d`/`-s` 均不写盘），
  //   验收判据里 `… | tr '\n' ' '` 此前被白名单挡回。
  'tr',
  'file', 'du', 'df', 'diff', 'which', 'whoami', 'date', 'env', 'uname', 'git', 'python3', 'node',
  // zx_20261105_1 M6：验证者要能内省产物（字节码/文件元信息/校验和），此前一律被白名单挡回。
  'javap', 'stat', 'shasum', 'md5sum',
  // zx_20261204_9 S7「器」：`test` 是 shell 内建、只读判断（-f/-e/-d/-s/-x…均不写盘）——
  //   验收判据此前被迫走 `execute_command`。只放命令名，不特判参数。
  'test',
  // zx_20261215_1 B1（M-14）：`cut` 是纯 stdin→stdout 过滤器（无写文件参数），
  //   `ps` 只读进程表；`sqlite3`/`tsx` 会写盘或执行任意代码，**刻意不收录**（仍拒）。
  'cut', 'ps',
]);

/**
 * zx_20261105_1 M6：**子命令式**只读内省——裸命令本身可写，只有特定子命令是只读的。
 *
 * `jar cf/uf` 会写盘、`unzip` 不给 `-l` 会解压落盘 ⇒ **不得**把 `jar`/`unzip` 加进上面的集合
 * （那会把写能力一并放行）。只按子命令放行：`jar tf|t|--list`（仅列内容）、
 * `unzip -l…`（仅列出；unzip 语义里带 `-l` 即不落盘）。
 *
 * zx_20261124_3 批5「器」：再按**子命令**放行三类只读内省（不把裸命令整条放行）：
 *   · `java -version` / `--version`（只报版本）；**不**放行 `java -jar`（会执行任意代码）；
 *   · `mvn -v` / `--version`（只报版本）；**不**放行 `mvn package/test`（构建/测试仍走 execute_command）；
 *   · `redis-cli ping` / `redis-cli -n <db> ping`（只为看连通性）。
 * **刻意不**放行 `redis-cli SET/FLUSHALL/KEYS`：写命令不必说；`KEYS *` 扫生产键列表的代价同样不由只读闸背书。
 * 病根（真标本 2026-11-24）：核验任务要回答 `javap`/ShedLock 类问题、要探 Redis db 连通性，全被白名单挡回。
 */
export function isReadonlyIntrospectionCommand(segment: string): boolean {
  const s = segment.trim();
  const head = s.split(/\s+/)[0]?.split('/').pop()?.toLowerCase() ?? '';
  if (head === 'jar') return /^jar\s+(?:tf|t|--list)(?:\s|$)/.test(s);
  if (head === 'unzip') return /^unzip\s+-[A-Za-z]*l[A-Za-z]*(?:\s|$)/.test(s);
  if (head === 'java') return /^java\s+(?:-version|--version)(?:\s|$)/.test(s);
  if (head === 'mvn') return /^mvn\s+(?:-v|--version)(?:\s|$)/.test(s);
  if (head === 'redis-cli') return /^redis-cli\s+(?:-n\s+\d+\s+)?ping(?:\s|$)/i.test(s);
  return false;
}

const DESTROY_PATTERNS = ['rm -rf', 'mkfs', 'dd if=', 'chmod 777'];

/** 两把 shell 工具的判别式（字符表按它索引）。 */
export type ShellTool = 'execute_command' | 'bash';

/**
 * zx_20260915 M5/P0-7：**被拒字符**的单一真源——判定与「工具能力简报」都读它，不各写一份。
 *
 * ⚠ 刻意是**两张表**而非「一份 BASE + 两次增减」：两把工具的按字符拒绝集**本就不同**——
 * `execute_command` 拒 `$`，而 `bash` 的 `$` 由**另一条**判据（`$(`/`${}`，见 `validateReadonlyBashCommand`）
 * 单独拦、单独的 `$` 是放行的。若强行并成一份含 `$` 的集合，`bash` 下 `echo $HOME` 会从**放行**变**拒绝**，
 * 那是实打实的行为变更（越本节 §7.3 红线），且与既有断言「白名单命令照常放行」相抵。
 * 「一处真源」在这里的正确形态是**两张表同处一文件、由同一条判定读取**，而不是把两把工具并成一把。
 */
export const SHELL_REJECT_CHARS: Record<ShellTool, readonly string[]> = {
  execute_command: [';', '&', '|', '`', '$', '\n'],
  bash: ['\n', ';', '&', '`'],
};

/**
 * zx_20261029_3 M5（维特根斯坦·语言游戏）：多段命令的**分隔符**与段数上限——
 * 切分与工具能力简报**同读这两个常量**，不各写一份（写死段数=下一轮必假的哑雷）。
 */
export const MULTI_SEGMENT_SEPARATORS = ['&&', '||', ';'] as const;
export const MAX_SHELL_SEGMENTS = 8;

/**
 * zx_20261215_1 B1（M-14）：子任务提交的**两步可执行模板**（单处真源）。
 * `git-write-policy` 与 `secret-scan` 两处拒绝文案及能力简报同读这一句：先单独 add，再单独路径限定 commit。
 * 判据本身不放宽——组合同一条命令仍被两道闸分别拒。
 */
export const COMMIT_TWO_STEP_TEMPLATE =
  '两步分开执行：新文件先 `git add -- <你的文件...>`，再 `git commit -m "<说明>" -- <你的文件...>`。';
export const COMMIT_NO_COMBO_HINT = '同一条命令里不要用 `&&`/`;` 组合这两步。';

/**
 * zx_20261215_3 B3：本轮监控里高频撞到的**不支持形态**速查与可执行出路（单处真源）。
 *
 * 病根（zx_20261215_2 全轮 7 个子任务合计 23 次拒绝）：`bash`/`execute_command` 的拒绝文案只说了
 * "哪条不对"，没给出全局速查，模型在同一形态上反复重试——变量赋值 `D=...; ls $D`、`while`、`xargs`、
 * `sh <script>`、多行 `python3 -c`、`execute_command` 的 `|` 管道。
 * 只补**提示**、不改任何判据/白名单：拒绝仍按原规则拒绝，出路一次说清。
 * 两处工具 `description`（`tools/shell.ts`）与多条拒绝文案同读这一常量，避免文案漂移。
 */
/**
 * zx_20261223_2 B4（修 M-12 残余）：**直接执行 shell 解释器**的拒绝文案单处真源。
 *
 * 旧文案只指 `ask_user→run_privileged`；真标本（S2 首步 `bash -c "grep -rn …"`）里模型只是想跑单条只读
 * `grep`，被拒后多绕一步。保留原「特权」出路不动，**追加**单条只读/读文件的直接出路（不改任何拒绝判据）。
 */
export const SHELL_INTERPRETER_MESSAGE_BASE =
  '禁止直接执行shell解释器。请使用 ask_user 请求批准，用户批准后 run_privileged 执行。'
  + '只是单条只读命令时直接写（如 `grep -n x f`），不要套 `bash -c`/`sh -c`；读文件用 `read_file` / `search_content`。';

export const SHELL_UNSUPPORTED_FORMS_HINT =
  '不支持的形态速查：变量赋值（如 `D=...; ls $D`）、`while`、`xargs`、`sh <脚本>`（直接执行 shell 解释器）、'
  + '多行 `python3 -c`（含换行/heredoc）、以及 `execute_command` 里的 `|` 管道。'
  + '替代出路：读文件用 `read_file`，或单条只读命令 `sed -n`/`grep`/`cat`；'
  // zx_20261218_3 S2（M-01）：**去掉「写 /tmp/x.py 临时文件」的硬指引**——它与任务写范围打架
  //   （仅方案任务只可写 `plans/**`、仅读任务不可写；`write.ts` 的 scope 拒绝会把 `/tmp` 拒掉 ⇒
  //   两份拒绝文案互相把模型引向死路）。改为按**本任务可写范围**说话，并给出不必写文件的单行内联出路。
  //   既有字面量（`python3 -c`/`python3 <file>`/`node <file>`/`heredoc`/`write_file`/`read_file`/`sed -n`/`cd`）全部保留。
  + '确需脚本文件时用 `write_file` 写到**本任务可写范围**（仅方案任务通常只可写 `plans/**`、仅读任务不可写），再 `python3 <file>` / `node <file>`；'
  + '单行只读探针直接用 `python3 -c` / `node -e`（不必写脚本文件）；'
  + '管道只用单条只读 `bash` 命令；不要 `cd` 到其他目录。';

/**
 * zx_20261214_3 M9：段数超限的**唯一文案与拒绝载荷**（`bash` 与 `execute_command` 两路共用）。
 *
 * 病根：超 8 段被归成 `deny_kind=illegal_char`（类别名不副实，经验账把它记成“含非法字符”），
 * 且旧文案只说“请拆成多次单独调用”，模型/用户不知道上限从哪来、该改哪一刀。
 * 现统一为 `segment_limit`，报出段数、分隔符集合、上限与可执行分流（校验类改脚本/替代工具）。
 */
export function segmentLimitMessage(segmentCount: number): string {
  const seps = MULTI_SEGMENT_SEPARATORS.map((s) => `「${s}」`).join('/');
  return `命令共 ${segmentCount} 段（按 ${seps} 切分），超过单次上限 ${MAX_SHELL_SEGMENTS} 段。`
    + `请拆成多次单独调用；校验类多条 grep/echo 可写成单个脚本或用 read_file/search_content 代替。`;
}

export function segmentLimitPayload(segmentCount: number): Record<string, unknown> {
  return { error: segmentLimitMessage(segmentCount), deny_kind: 'segment_limit', segmentCount };
}

/**
 * 引号感知的分段：只切引号外的 `;` / `&&` / `||`。
 *
 * 为什么不能简单 `split(/;|&&|\|\|/)`：`git commit -m "a;b"` 里的分号是**字符串内容**，
 * 切开后段首 token 成 `b"`，判据从此读的不是同一条命令。与 `splitShellPipes` 同一套引号/转义跟踪。
 * 单个 `&`、单个 `|` **不是**分隔符——它们留给字符层去拒（后台 `cmd &`、管道），
 * 免得"支持分段"顺手把这两样也放开了。
 */
export function splitShellSegments(command: string): string[] {
  const segs: string[] = [];
  let cur = '';
  let quote: '"' | "'" | null = null;
  for (let i = 0; i < command.length; i++) {
    const ch = command[i]!;
    if (quote) {
      cur += ch;
      if (ch === '\\' && quote === '"') {
        if (i + 1 < command.length) { cur += command[i + 1]!; i++; }
      } else if (ch === quote) {
        quote = null;
      }
      continue;
    }
    if (ch === '"' || ch === "'") { quote = ch; cur += ch; continue; }
    if (ch === '\\') { cur += ch; if (i + 1 < command.length) { cur += command[i + 1]!; i++; } continue; }
    if (ch === ';') { segs.push(cur); cur = ''; continue; }
    if ((ch === '&' || ch === '|') && command[i + 1] === ch) { segs.push(cur); cur = ''; i++; continue; }
    cur += ch;
  }
  segs.push(cur);
  return segs;
}

/**
 * 段内的被拒字符（引号感知）。与 `firstRejectedShellChar` 的分工：
 * 后者是**整串字符层**（`engine.shell_advice_honest` 那条文案判据仍读它，语义不动）；
 * 本函数只在多段层的**每一段**上跑，故引号内的分隔符得以放行——
 * 但双引号内的 `$`/反引号**仍然生效**（shell 在双引号里照样展开），故只有单引号是全字面量。
 */
export function firstRejectedCharInSegment(seg: string, tool: ShellTool): string | null {
  const set = new Set(SHELL_REJECT_CHARS[tool]);
  let quote: '"' | "'" | null = null;
  for (let i = 0; i < seg.length; i++) {
    const ch = seg[i]!;
    if (quote === "'") { if (ch === "'") quote = null; continue; }
    if (quote === '"') {
      if (ch === '\\') { i++; continue; }
      if (ch === '"') { quote = null; continue; }
      if (set.has(ch) && (ch === '$' || ch === '`' || ch === '\n')) return ch;
      continue;
    }
    if (ch === '"' || ch === "'") { quote = ch; continue; }
    if (ch === '\\') { i++; continue; }
    if (set.has(ch)) return ch;
  }
  return null;
}

/**
 * zx_20261206_3 S3：引号感知的重定向扫描。
 *
 * 病根：`sed -n '/<\/TaskStageSection>/p'` 与 `awk '… printf "a -> b" …'` 里的 `>` 在引号内是
 * **字符串内容**，不是 shell 重定向；旧实现 `/>|>>/.test(sCheck)` 一律判成写文件。
 * 只认引号外的裸 `>`；`2>&1` / `2>/dev/null` 仍由 `stripSafeRedirections` 先剥。
 */
export function hasUnquotedRedirection(command: string): boolean {
  const s = String(command ?? '');
  let quote: '"' | "'" | null = null;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i]!;
    if (quote === "'") { if (ch === "'") quote = null; continue; }
    if (quote === '"') {
      if (ch === '\\') { i++; continue; }
      if (ch === '"') quote = null;
      continue;
    }
    if (ch === '"' || ch === "'") { quote = ch; continue; }
    if (ch === '\\') { i++; continue; }
    if (ch === '>') return true;
  }
  return false;
}

/** 剥掉段首的分组符/空白：`(sudo x` 的首 token 是 `sudo`，不是 `(sudo`。 */
function stripLeadingGroups(seg: string): string {
  return seg.replace(/^[\s({]+/, '');
}

export interface MultiSegmentFailure {
  /** 出问题的那一段（整串级的失败为空串） */
  segment: string;
  /** 段序号（0-based；整串级为 -1） */
  segmentIndex: number;
  /** 被拒字符（字符层失败时给出，其余为 null） */
  char: string | null;
  advice: string;
  payload: Record<string, unknown>;
}

export type MultiSegmentVerdict = { ok: true; segments: string[] } | ({ ok: false } & MultiSegmentFailure);

/**
 * zx_20261029_3 M5：多段命令的**逐段**判定（纯函数，零 electron）。
 *
 * 病根：`execute_command` 只见整串首 token——`cd /x && sudo apt install x` 的首 token 是 `cd`，
 * 于是「首 token 不是 sudo」被当成「这条命令不是 sudo」。语法（有分隔符）与权限（要 sudo）是两件事。
 *
 * 顺序：整串破坏性 → 切段（引号感知）→ 段数上限 → 逐段
 * `破坏性 → 剥分组符取首 token → 解释器 → classifyBashCommand → 段内被拒字符`。
 * 整串**原检查**（DESTROY/整串 classify/解释器）在调用点仍先跑；本函数是**加一道**，不是替代。
 * 返回值里的 `payload` 与既有拒绝形状一致，调用点直接 `JSON.stringify`。
 */
export function evaluateMultiSegment(command: string, tool: ShellTool, cwd: string, opts?: ShellRejectOptions): MultiSegmentVerdict {
  const fail = (
    segment: string, segmentIndex: number, payload: Record<string, unknown>, advice: string, char: string | null = null,
  ): MultiSegmentVerdict => ({ ok: false, segment, segmentIndex, char, advice, payload });

  if (DESTROY_PATTERNS.some((p) => command.includes(p))) {
    return fail('', -1, { error: '破坏性命令被拦截，禁止执行', deny_kind: 'destructive', hint: '临时文件请创建在 /tmp；沙箱不放行 rm，勿用 rm 清理仓库内临时件（收尾时写回执说明即可）。' }, '破坏性命令被拦截，禁止执行。');
  }
  const segments = splitShellSegments(command).map((s) => s.trim()).filter(Boolean);
  if (segments.length === 0) return fail('', -1, { error: '命令为空。' }, '命令为空。');
  if (segments.length > MAX_SHELL_SEGMENTS) {
    const advice = segmentLimitMessage(segments.length);
    return fail('', -1, segmentLimitPayload(segments.length), advice);
  }

  for (let i = 0; i < segments.length; i++) {
    const seg = segments[i]!;
    if (DESTROY_PATTERNS.some((p) => seg.includes(p))) {
      return fail(seg, i, { error: '破坏性命令被拦截，禁止执行', deny_kind: 'destructive', hint: '临时文件请创建在 /tmp；沙箱不放行 rm，勿用 rm 清理仓库内临时件（收尾时写回执说明即可）。' }, '破坏性命令被拦截，禁止执行。');
    }
    const head = stripLeadingGroups(seg);
    const name = head.split(/\s+/)[0]?.split('/').pop()?.toLowerCase() || '';
    if (['sh', 'bash', 'zsh'].includes(name)) {
      return fail(seg, i, {
        requires_privilege: true,
        command,
        message: SHELL_INTERPRETER_MESSAGE_BASE,
      }, '禁止直接执行 shell 解释器。');
    }
    const intent = classifyBashCommand(head);
    if (intent === 'Destructive') {
      return fail(seg, i, { error: '破坏性命令被沙箱拦截（rm/mkfs/dd 等）', deny_kind: 'destructive', hint: '临时文件请创建在 /tmp；沙箱不放行 rm，勿用 rm 清理仓库内临时件（收尾时写回执说明即可）。' }, '破坏性命令被沙箱拦截。');
    }
    if (intent === 'SystemAdmin') {
      const advice = '系统管理命令被沙箱拦截（sudo/apt/docker 等）。请用 ask_user→run_privileged 请求批准。';
      return fail(seg, i, { error: advice }, advice);
    }
    const ch = firstRejectedCharInSegment(stripSafeRedirections(seg), tool);
    if (ch) {
      const advice = shellRejectAdvice(ch, tool, cwd, opts);
      return fail(seg, i, shellRejectPayloadForChar(ch, tool, cwd, opts), advice, ch);
    }
  }
  return { ok: true, segments };
}

/**
 * zx_20261113_2 M9：去掉**安全的 fd 重定向**（`2>&1` / `1>&2`），仅供**校验**使用；
 * 执行仍用原命令。它们只是合并 stderr/stdout，不引入第二条命令，不该被 `&` 字符闸误伤。
 *
 * zx_20261119_1 M4「通」：再放行**固定 sink** `/dev/null`（`2>/dev/null`、`>/dev/null`）。
 * 病根：它只是丢弃输出，却被 `>` 重定向闸当成"写文件"拦下（真库标本：一次成功任务链路里
 * 15 次 `重定向被禁止`，其中 6 次就是 `2>/dev/null`）。只放行这一个**固定目标**——
 * `> out.txt` / `2> err.log` / `>> log` 一律仍拒，文案不变。
 */
export function stripSafeRedirections(command: string): string {
  return (command || '')
    .replace(/(^|\s)(?:2>&1|1>&2)(?=\s|$)/g, ' ')
    .replace(/(^|\s)(?:[12]?>{1,2}\s*\/dev\/null)(?=\s|$)/g, ' ');
}

/** 该工具**按字符**拒绝的第一个字符（按命令中的出现顺序）；无则 `null`。 */
export function firstRejectedShellChar(command: string, tool: ShellTool): string | null {
  const set = new Set(SHELL_REJECT_CHARS[tool]);
  for (const ch of stripSafeRedirections(command)) if (set.has(ch)) return ch;
  return null;
}

/**
 * 字符的**可见写法**（控制符转可读形式）。只用于**句子内部**——`char` 字段一律存原字符，
 * 否则同一概念又分成"存的是哪一个"两套说法。
 *
 * 反引号与 `\n` 各自刻意用文字/转义写法：它们若原样嵌进「…」或 markdown 代码span，
 * 会把句子/span 提前截断（本轮方案文件里正踩过一次）。
 */
function displayChar(ch: string): string {
  if (ch === '\n') return '\\n';
  if (ch === '`') return '反引号(`)';
  return ch;
}

/**
 * 被拒字符的**类别名**（zx_20261124_3 批5）：把旧文案里笼统的「换行/分隔符/命令替换」
 * 拆成**具体是哪一种**——模型据此才能一眼看出该换哪种写法，而不是继续试另一个分隔符。
 */
export function rejectedCharKind(ch: string): string {
  if (ch === '\n') return '换行符';
  if (ch === ';') return '命令分隔符';
  if (ch === '&') return '后台/连接符';
  if (ch === '|') return '管道符';
  if (ch === '`') return '反引号命令替换';
  if (ch === '$') return '变量/命令替换';
  return '非法字符';
}

/**
 * 该字符的**替代出路**（zx_20261124_3 批5）：指名**真能跑通**的具体写法。
 * 只改"怎么说"，不碰"允不允许"——放行/拒绝仍归各工具与字符表。
 */
export function rejectedCharAlternative(ch: string, tool: ShellTool): string {
  if (ch === '|') {
    // zx_20261120_2 M2「通」：真库标本里 `… 2>&1 | tail -40` 被拒后模型反复重试——
    //   它以为管道是为了看输出，其实本工具**已自动截断**。先撤掉这个动机，再给真出路。
    return tool === 'execute_command'
      ? '本工具不支持管道——输出已自动截断，通常无需 `| tail`；确需管道请在 `bash` 里跑单条只读管道（如 `grep x f | head`）。'
      : '`bash` 支持管道，可直接用（如 `grep x f | head`）。';
  }
  if (ch === '`' || ch === '$') {
    return '不支持命令替换，请直接写出命令本身（读文件用 `read_file`、搜内容用 `search_content`）。';
  }
  if (tool === 'bash') {
    // zx_20261113_2 M9：旧文案只说「拆成多次」，模型会继续用 bash 试——
    //   点名正确工具（execute_command 支持多段），把"猜规矩"变成"读规矩"。
    return '`bash` 只做单条只读命令；要串联多步请改用 `execute_command`（可 `cd`，开关 engine.shell_multi_segment 开启时支持 `;`/`&&` 分段）。';
  }
  return '请拆成多次单独的 `execute_command` 调用；确需串联多步可在设置里开启 engine.shell_multi_segment 后用 `;`/`&&` 分段。';
}

/**
 * zx_20261218_3 S2（M-01）：拒绝文案可接收的**可选**上下文——任务写范围。
 *
 * 缺省不传 ⇒ 文案与改造前一致（旧调用点/旧 rr 兼容）；能取到任务权限边界的调用点
 * （`tools/shell.ts` 的两个工具构造处）传它，拒绝建议才说得清「本任务到底能写到哪」。
 */
export interface ShellRejectOptions {
  writeScope?: WriteScopeKind;
}

/**
 * zx_20261218_3 S2（M-01）：按写范围补一句**可执行的**出路。
 *
 * 只在受限范围（仅读/仅方案）时说：`write_file` 建脚本会被 scope 拒，别把模型的下一手又指向
 * 任务写范围之外的路径。`read-write`/缺省 ⇒ 空串（文案与改造前逐字一致）。
 */
function writeScopeHintFor(writeScope?: WriteScopeKind): string {
  if (writeScope === 'read-only') {
    return '本任务权限边界为「仅读」，不能写文件：`write_file` 建脚本会被拒，请直接用单行 `python3 -c` / `node -e` 或 `read_file`/`search_content`。';
  }
  if (writeScope === 'plans-only') {
    return '本任务权限边界为「仅方案」，`write_file` 只可写 `plans/**`：范围外路径写不进，请写到 `plans/**` 下或直接用单行 `python3 -c` / `node -e`。';
  }
  return '';
}

/**
 * zx_20260915 M5/P0-7：被拒字符的**话术**（指名 + 给正解 + 撤掉误导）。
 *
 * 旧文案「请拆分命令或使用 run_privileged 执行特权命令」把**字符级**的语法问题说成**权限**问题——
 * 用户/模型据此去走审批通道，而命令根本不需要特权，只是用错了分隔符（本节病根：系统让模型猜规矩）。
 * 新文案**不再出现 `run_privileged`**：字符级拒绝与特权无关，特权指引留在它该在的地方
 * （`bash` 白名单拒绝那条、`run_privileged` 工具自身）。
 *
 * zx_20261218_3 S2（M-01）：`opts.writeScope` 可选——给了受限写范围就补一句「本任务写范围不允许该路径」的
 *   出路（与 `tools/write.ts` 的 `TASK_SCOPE_HINT` 同源，两边不互指死路）；缺省不传 ⇒ 文案与改造前一致。
 */
export function shellRejectAdvice(char: string, tool: ShellTool, cwd: string, opts?: ShellRejectOptions): string {
  const d = displayChar(char);
  const toolName = tool === 'execute_command' ? '`execute_command`' : '`bash`';
  const base = `命令含${rejectedCharKind(char)}「${d}」，${toolName} 不接受该字符。`
    + rejectedCharAlternative(char, tool)
    + `当前工作目录**已是项目目录** \`${cwd}\`，一般**无需 \`cd\`**；写文件请用 \`write_file\`/\`edit_file\`。`;
  // zx_20261215_3 B3：bash 字符级拒绝与 execute_command 的管道拒绝附不支持形态速查（只加提示，不改判据）。
  const withHint = tool === 'bash' || char === '|' ? `${base} ${SHELL_UNSUPPORTED_FORMS_HINT}` : base;
  const scopeHint = writeScopeHintFor(opts?.writeScope);
  return scopeHint ? `${withHint} ${scopeHint}` : withHint;
}

/**
 * 判定一次 shell 命令是否**按字符**被拒。注意：本函数**不决定"允不允许"**——
 * 允许集仍归各工具（`bash` 额外放行 `|`、`execute_command` 额外放行 `cd`）；
 * 它只决定「拒了哪个字符、该说什么」。**勿把它当作合并两把工具的依据**。
 */
export function classifyShellReject(
  command: string, tool: ShellTool, cwd: string, opts?: ShellRejectOptions,
): { ok: true } | { ok: false; char: string; advice: string } {
  // zx_20261206_3 S3：改用引号感知判定——引号内的 `;`/`&`/`|` 是字符串内容，不是分隔符。
  //   `firstRejectedShellChar` 保留原语义（整串 oracle），不在此改动。
  const char = firstRejectedCharInSegment(stripSafeRedirections(command), tool);
  if (!char) return { ok: true };
  return { ok: false, char, advice: shellRejectAdvice(char, tool, cwd, opts) };
}

/** 由**已知**被拒字符产出如实 payload（`bash` 支路入口：字符判定已在 `validateReadonlyBashCommand` 内完成）。 */
export function shellRejectPayloadForChar(
  char: string, tool: ShellTool, cwd: string, opts?: ShellRejectOptions,
): Record<string, unknown> {
  const advice = shellRejectAdvice(char, tool, cwd, opts);
  return { error: `命令包含非法字符「${displayChar(char)}」。${advice}`, char, advice, deny_kind: 'illegal_char' };
}

/**
 * 两处调用点共用的拒绝 payload。**未命中字符拒绝时返回 `null`**（调用方据此让其它判据接管）。
 *
 * `honest=false` ⇒ 回到**改动前**的两句原文（回退开关 `engine.shell_advice_honest`）。
 * 旧文案刻意与判据**同处一文件同处一函数**：否则"一键回退"会退化成"两个调用点各手改一次"。
 *
 * zx_20261218_3 S2（M-01）：`opts?.writeScope` 可选，透传给 `shellRejectAdvice`；缺省不传 ⇒ 与改造前一致。
 */
export function shellRejectPayload(
  command: string, tool: ShellTool, cwd: string, honest: boolean, opts?: ShellRejectOptions,
): Record<string, unknown> | null {
  const v = classifyShellReject(command, tool, cwd, opts);
  if (v.ok) return null;
  if (!honest) {
    return {
      error: tool === 'execute_command'
        ? '命令包含非法字符。请拆分命令或使用 run_privileged 执行特权命令。'
        : '命令包含换行/分隔符/命令替换，禁止执行。',
      deny_kind: 'illegal_char',
    };
  }
  return shellRejectPayloadForChar(v.char, tool, cwd, opts);
}

/**
 * zx_20261120_2 M2「通」：**逐调用**探索拒绝的人话（A3 配额耗尽 / D3 高频收敛两处共用一个纯函数）。
 *
 * 病根（F6）：两处内联文案都只说「bash 仍可用」，**没点名**不占本配额的替代
 * （`read_file`/`search_content`/`list_files`）——模型于是继续 `grep -r` 吃同一本账。
 * 只改**怎么说**：判据（何时拒）仍归 `ExploreQuotaLedger.gate` 与 D3 门槛，一字不动。
 *
 * `kind`：`quota` = 配额耗尽（A3）；`converge` = 高频收敛（D3）。数字口径由调用方传入（同源派生）。
 */
export function explorationDenialReason(tool: string, limit: number, kind: 'quota' | 'converge'): string {
  const cause = kind === 'quota' ? `探索配额耗尽(${limit}次)` : `高频探索(≥${limit}次)`;
  return `本次调用属**探索类**（目录/文件枚举、只读探测），已因${cause}拒绝。`
    + `⚠ 这是对**该次调用**的拒绝，**不是**${tool} 被禁用——${tool} 仍可用，跑测试/构建/git 提交等**收尾命令照常放行**，请直接调用。`
    + '替代出路：`read_file` / `search_content` / `list_files` 不占本配额（盘点文件优先用它们，而不是 `grep -r`）。';
}

/**
 * zx_20260915 M5/P0-7：**工具能力与限制简报**——规矩**告诉**模型，别让模型去猜（本条是根治）。
 *
 * 内容**全部派生**：白名单条数取自 `SAFE_READONLY_COMMANDS.size`、被拒字符取自 `SHELL_REJECT_CHARS`，
 * **不手抄**（写死条数＝下一轮必假且换语法外壳即可躲过检查的哑雷）。
 * 注入方式为**独立一条 system 消息**（见 `agent-executor.ts` 内 `SYSTEM_PROMPT_BASE` 之后），
 * 而非写进模板常量——写进常量就得把条数落成字面量，恰与本函数的存在理由相抵。
 */
export function buildToolConstraintBrief(): string {
  const wl = [...SAFE_READONLY_COMMANDS].join('/');
  // 字符列不开 markdown 代码span：反引号自身若被 span 包住会把 span 截断（本仓踩过一次），
  // 故用「」+ 文字写法，模型读起来反而更无歧义。
  const fmt = (t: ShellTool) => SHELL_REJECT_CHARS[t].map((c) => `「${displayChar(c)}」`).join('、');
  return [
    '## 工具能力与限制（依工具而定，勿混用）',
    `- \`bash\` = **只读**白名单命令（共 ${SAFE_READONLY_COMMANDS.size} 条：${wl}），`
      + `另按子命令放行 \`jar tf\` / \`unzip -l\`（仅列内容，不解包）、\`java -version\` / \`mvn -v\` / \`redis-cli ping\`（只读内省：写命令/构建/键列表不放行）；**支持 \`|\` 管道**；`
      + `开关 \`engine.shell_multi_segment\` 开启时**支持只读多段** ${MULTI_SEGMENT_SEPARATORS.map((s) => `「${s}」`).join('/')}（每段逐段检查）；`
      + `单段内按字符不支持 ${SHELL_REJECT_CHARS.bash.filter((c) => c !== ';').map((c) => `「${displayChar(c)}」`).join('、')}；另有命令替换 \`$()\` 与重定向亦不支持。`,
    `- \`execute_command\` = 通用命令（**可 \`cd\`、可写操作**）；**不支持 \`|\` 管道**；`
      + `按字符不支持 ${fmt('execute_command')}。`,
    `- \`execute_command\` 的分段（开关 \`engine.shell_multi_segment\` 开启时）：可用 `
      + `${MULTI_SEGMENT_SEPARATORS.map((s) => `「${s}」`).join('/')} 连接，最多 ${MAX_SHELL_SEGMENTS} 段；`
      + '**每一段**都按同一套判据逐段检查（限制只看首段不算数）。后台 `&`、管道、命令替换、换行仍不支持。',
    '- 两者的工作目录**都已是本任务的项目目录**，一般**无需 `cd`**；写文件一律用 `write_file`/`edit_file`。'
      + '（`bash` 多段开启时，以 `cd <当前工作目录>` 开头的等价前缀会被安全剥离；异目录 `cd` 仍拒。）',
    // zx_20261215_1 B1（M-14）：提交纪律写进简报，避免每个里程碑都撞组合命令双闸。
    `- 提交纪律：子任务提交必须路径限定，${COMMIT_TWO_STEP_TEMPLATE}${COMMIT_NO_COMBO_HINT}勿用 \`-a/--all\` 与 \`--amend\`。`,
    // zx_20261120_2 M2「通」：标本里 5 次 `illegal_char` + 2 次 `not_in_whitelist` 都卡在同一个组合场景——
    //   要 cd 又要管道，两把工具各差一半。此处给出**两边都能跑通**的写法，不是让模型猜。
    '- 组合场景：需要 `cd` + 管道时——在 `execute_command` 里直接 `cd sub && cmd`（输出自动截断，别接 `| tail`），或在 `bash` 里用绝对路径/`-f` 参数避免 `cd`。',
  ].join('\n');
}

export type BashVerdict =
  | { ok: true }
  | { ok: false; payload: Record<string, unknown> };

/**
 * `bash` 工具的**校验**部分（与执行分离，使判据可被受控回归直接验证）。
 *
 * 校验顺序与原实现逐条一致：破坏性 → 换行/分隔符/命令替换 → `$()`/`${}` → 逐段
 * （解释器 → `sed -i` → `find -exec/-delete` → 重定向 → 白名单）。切分改用 `splitShellPipes`。
 */
function validateReadonlyBashSingle(command: string): BashVerdict {
  // zx_20260915 M5/P0-7：字符判定改用真源 `firstRejectedShellChar`（裸正则删除，判据代码只剩一处）。
  // payload 带 `char` 作**界桩**：调用方据此判断"这次拒绝是不是字符级的"，从而决定换不换文案——
  // 本函数其余七支（破坏性/解释器/$()/sed -i/find -exec/重定向/白名单）的文案一字不动（§7.3 红线）。
  // zx_20261113_2 M9：`2>&1`/`1>&2` 只是 fd 合并，不引入第二条命令——校验前去掉，执行仍用原串。
  const check = stripSafeRedirections(command);
  // zx_20261206_3 S3：单段也走引号感知判定（多段路径早已用同一函数）；引号内 `&`/`;` 不误杀。
  const rejCh = firstRejectedCharInSegment(check, 'bash');
  // zx_20261124_3 批5：指名**具体是哪一种**（换行符/命令分隔符/命令替换…）并给出替代出路；
  //   判据（哪些字符拒）仍归 `SHELL_REJECT_CHARS`，此处只改说法。
  if (rejCh) {
    return {
      ok: false,
      payload: {
        error: `命令含${rejectedCharKind(rejCh)}「${displayChar(rejCh)}」，bash 不支持。${rejectedCharAlternative(rejCh, 'bash')} ${SHELL_UNSUPPORTED_FORMS_HINT}`,
        char: displayChar(rejCh),
        deny_kind: 'illegal_char',
      },
    };
  }
  if (/\$\s*\(/.test(command) || /\$\{/.test(command)) {
    // zx_20261218_2 B5（M-12）：补可行动出路——先跑内层再写结果（拆单条），多步改用 execute_command
    //   （`execute_command` 同样拒 `$`，故只让它做多段串联，不引导再写 `$()`）。
    return { ok: false, payload: { error: `命令替换 $()/\${} 禁止执行。请先单独执行内层命令、把结果直接写进命令（拆成单条）；或改用 execute_command 串联多步（不要用 $()）。 ${SHELL_UNSUPPORTED_FORMS_HINT}` } };
  }
  for (const segment of splitShellPipes(command)) {
    const s = segment.trim();
    if (!s) return { ok: false, payload: { error: '管道存在空段，命令非法。' } };
    const sCheck = stripSafeRedirections(s);
    const name = s.split(/\s+/)[0]?.split('/').pop() || '';
    if (['sh', 'bash', 'zsh'].includes(name)) {
      return { ok: false, payload: { requires_privilege: true, command, message: `${SHELL_INTERPRETER_MESSAGE_BASE} ${SHELL_UNSUPPORTED_FORMS_HINT}` } };
    }
    if (name === 'cd') {
      // zx_20261113_2 M9：`cd` 不是特权命令，是「用错了工具」——点名 execute_command。
      // zx_20261120_2 M2「通」：只点名工具仍不够——真库标本在 `bash` 里 `cd backend && mvn …`，
      //   下一跳要立刻能写出**真能执行**的命令；`mvn -f` 是免 `cd` 的通用正解。
      // zx_20261127_4 B3-d「度」：原文案先给 `mvn -f`（只对 Java 仓成立）与 execute_command，真标本
      //   `06f9ecf0` 因此白扔一次调用。改为先给**与语言无关**的两条真出路：读文件用 read_file / 列目录用
      //   list_files（都不占探索配额），确有 shell 需求再走 execute_command。
      return { ok: false, payload: { error: `bash 不支持 cd（本工具只做单条只读命令）。看文件用 read_file、列目录用 list_files（都不占探索配额）；确需在子目录跑 shell 命令时改用 execute_command（它可 cd）；mvn 另可用 -f <module>/pom.xml 免 cd。 ${SHELL_UNSUPPORTED_FORMS_HINT}`, deny_kind: 'not_in_whitelist' } };
    }
    if (name === 'sed' && s.includes(' -i')) return { ok: false, payload: { error: 'sed -i 禁止，用 write_file 修改文件' } };
    if (name === 'find' && /-exec|-delete/.test(s)) return { ok: false, payload: { error: 'find -exec/-delete 禁止' } };
    if (hasUnquotedRedirection(sCheck)) {
      // zx_20261124_3 批5：保留「重定向被禁止」前缀（账目归类按它兜底），后面给出**具体出路**：
      //   写文件 → write_file；确需 shell 重定向 → execute_command（它允许 `>`/`>>`）；只过滤输出 → bash 管道。
      return {
        ok: false,
        payload: {
          error: '重定向被禁止，写文件请用 write_file；确需把输出写入文件请在 execute_command 里执行（它允许 `>`/`>>`）；只想过滤输出可用 bash 管道（如 `grep x f | head`）。',
        },
      };
    }
    if (!SAFE_READONLY_COMMANDS.has(name) && !isReadonlyIntrospectionCommand(s)) {
      // zx_20261217_5 B2（M-20）：测试入口不在 bash 只读白名单——点名正确工具（execute_command 可跑测试），
      //   原句前缀与提示常量逐字保留（护 rr_zx_20260915 断言）。
      const testRunnerHint = /^(vitest|jest|pytest)$/.test(name)
        ? '跑测试请改用 execute_command（如 `pnpm test` / `pnpm exec vitest run`）；`bash` 只做单条只读命令。 '
        : '';
      // zx_20261218_2 B5（M-12）：`npx` 与只读复合 shell（for/while/true 等）反复被拒——
      //   判据/白名单一字不动（刻意**不**把 npx 纳入），只把可行动出路说清。前缀与提示常量保留。
      const whitelistHint = name === 'npx'
        ? '跑本地工具/脚本请改用 execute_command，如 `apps/worker-ant-desktop/node_modules/.bin/<tool>`（如 tsx）或 `pnpm exec <tool>`；`bash` 只做单条只读命令。 '
        : name === 'tsx' || name === 'ts-node'
          ? '跑脚本/校验请改用 execute_command（如 `./apps/worker-ant-desktop/node_modules/.bin/tsx scripts/<脚本>.ts`）；`bash` 只做单条只读命令。 '
          : /^(for|while|until|if|case|true|false)$/.test(name)
            ? 'for/while 等复合 shell 或 `|| true` 这类写法请改用 execute_command（可串联多步），或拆成单条只读命令；`bash` 只做单条只读命令。 '
            : '';
      return { ok: false, payload: { error: `${name} 不在只读白名单。特权命令(安装依赖/启动服务)请用 ask_user→run_privileged。 ${testRunnerHint}${whitelistHint}${SHELL_UNSUPPORTED_FORMS_HINT}`, deny_kind: 'not_in_whitelist' } };
    }
  }
  return { ok: true };
}

export interface ReadonlyBashOptions {
  /**
   * zx_20261119_2 M5：开关 `engine.shell_multi_segment` 开时，`bash` 允许**只读多段**
   * （`;` / `&&` / `||`，每段仍走同一份只读白名单）。关 ⇒ 逐字回到旧行为（分隔符一律拒）。
   */
  allowMultiSegment?: boolean;
  /**
   * zx_20261215_1 B1（M-03）：本任务的项目工作目录。提供时（且多段开关开），
   * 以 `cd <该目录> && …` / `cd <该目录> ; …` 开头的前导等价段会被安全剥离后再逐段校验；
   * 异目录 `cd` 不剥、仍按原提示拒绝。单段纯 `cd` 维持拒绝（最小改动）。
   */
  workingDir?: string;
}

/** 引号感知切出首段与首个分隔符之后的余串（只认 `&&` 与 `;`；`||`/管道不剥）。 */
function splitLeadingSegment(command: string): { first: string; rest: string } | null {
  const s = command;
  let quote: '"' | "'" | null = null;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i]!;
    if (quote) {
      if (ch === '\\' && quote === '"') { i++; continue; }
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'") { quote = ch; continue; }
    if (ch === '\\') { i++; continue; }
    if (ch === ';') return { first: s.slice(0, i), rest: s.slice(i + 1) };
    if (ch === '&' && s[i + 1] === '&') return { first: s.slice(0, i), rest: s.slice(i + 2) };
    if (ch === '|') return null;
  }
  return null;
}

/** 引号感知分词（只为剥离前导 `cd <dir>` 服务）。 */
function quoteAwareWords(segment: string): string[] {
  const out: string[] = [];
  for (const m of segment.matchAll(/"[^"]*"|'[^']*'|\S+/g)) {
    const raw = m[0] ?? '';
    out.push(raw.replace(/^(["'])(.*)\1$/, '$2'));
  }
  return out;
}

/**
 * 安全剥离**等价前导 `cd <workingDir>`**（M-03）：解析后与 workingDir 相同才剥，异目录不剥。
 * 仅在多段校验前调用；连续多个等价 `cd` 也一并剥离。单段纯 `cd` 不在剥离范围（保持拒绝）。
 */
function stripEquivalentLeadingCd(command: string, workingDir: string): string {
  const cwd = path.resolve(workingDir);
  const inside = (target: string): boolean => target === cwd || target.startsWith(cwd + path.sep);
  let current = command;
  while (true) {
    const lead = splitLeadingSegment(current);
    if (!lead) break;
    const words = quoteAwareWords(lead.first.trim());
    if (words.length !== 2 || words[0] !== 'cd') break;
    const target = path.resolve(cwd, words[1]!);
    // zx_20261217_1 B2（修 M-16）：允许 `cd <工作目录内子目录> && <只读命令>`（如 `cd sub && grep …`）——
    //   仅**校验时**剥离前导 cd；原命令仍原样交 shell 执行（工作目录语义不变）。越出工作目录的 cd 仍拒。
    if (!inside(target)) break;
    const rest = lead.rest.trim();
    if (!rest) break;
    current = rest;
  }
  return current;
}

/**
 * zx_20261217_1 B2（修 M-19）：98% 预算硬上限下允许的**收尾提交**窄口判据。
 * 只认单条 `git add` / `git commit`（路径限定）；禁止组合命令/管道/重定向/命令替换/--amend/-A/--all。
 * 其它命令在硬上限下一律拒——预算闸没被取消，只是给「把已完成改动提交入库」留合法出口。
 */
export function isHardCapGitClosingCommand(command: string): boolean {
  const c = String(command ?? '').trim();
  if (!c) return false;
  if (/[\n\r]/.test(c)) return false;
  if (/[;&|<>`]/.test(c) || /\$\(/.test(c) || /\$\{/.test(c)) return false;
  if (/^git\s+add\b/.test(c)) {
    if (/\s(-A|--all)\b/.test(c)) return false;
    const rest = c.replace(/^git\s+add\s*/, '').trim();
    if (!rest) return false;
    const parts = rest.split(/\s+/).filter(Boolean);
    // 至少一个非选项、非单纯的 `.` 路径（路径限定纪律）
    const paths = parts.filter((x) => !x.startsWith('-'));
    if (paths.length === 0 || paths.every((x) => x === '.')) return false;
    return true;
  }
  if (/^git\s+commit\b/.test(c)) {
    if (/--amend\b/.test(c)) return false;
    if (/\s(-a|-am|--all)\b/.test(c)) return false;
    if (!/\s-m\s+\S|\s--message(=|\s+)\S/.test(c)) return false;
    const rest = c.replace(/^git\s+commit\s*/, '').trim();
    return rest.length > 0;
  }
  return false;
}

/**
 * zx_20261217_3 B2（M-30/M-31）：末步预留（剩余步数 ≤ 预留线）对 `execute_command` 的**收尾白名单**。
 *
 * 与 98% 硬上限的 `isHardCapGitClosingCommand` 分开：那条只放行 git add/commit 且被旧断言钉住
 * （`pnpm build` 必须仍拒）；末步预留不是预算耗尽，而是给收尾留的窗口，需要能跑 typecheck/build/rr
 * 与提交（S6 真标本：节点进入末步预留后 execute_command 被一并禁用，只能写 handoff 并 ask_user 求续跑）。
 * 允许唯一前导形态 `cd <无壳元字符路径> && <单条收尾命令>`；其余组合/管道/重定向一律拒。
 */
export function isStepCapClosingCommand(command: string): boolean {
  let c = String(command ?? '').trim();
  if (!c || /[\n\r]/.test(c)) return false;
  const cd = /^cd\s+([^\s;&|<>`$(){}]+)\s*&&\s*(.+)$/.exec(c);
  if (cd) c = cd[2]!.trim();
  if (/[;&|<>`]/.test(c) || /\$\(/.test(c) || /\$\{/.test(c)) return false;
  if (isHardCapGitClosingCommand(c)) return true;
  if (/^(?:pnpm|npx)\s+(?:--filter\s+\S+\s+)?(?:typecheck|build)\b/.test(c)) return true;
  if (/^pnpm\s+rr:all\b/.test(c)) return true;
  if (/^node\s+scripts\/run-rr-all\.mjs\b/.test(c)) return true;
  if (/^(?:pnpm\s+exec\s+tsx\s+|(?:apps\/worker-ant-desktop\/node_modules\/\.bin\/)?tsx\s+)scripts\/rr_zx_[0-9A-Za-z_]+\.ts\b/.test(c)) return true;
  if (/^git\s+(?:status(?:\s+--short)?|log\s+--oneline(?:\s+-\d+)?|diff\s+--stat)\s*$/.test(c)) return true;
  return false;
}

/**
 * `bash` 工具的**校验**部分（与执行分离，使判据可被受控回归直接验证）。
 *
 * zx_20261119_2 M5「通」：多段只读放行——真库一次成功链路里 `illegal_char` 17 次，
 * 多为把「几条只读命令串起来」塞进 `bash`。开关开时按引号感知切成段，**每段**复用同一份
 * 只读判定（解释器/`cd`/`sed -i`/`find -exec`/重定向/白名单一项不少）；任一不满足整串拒。
 * 关 ⇒ 旧路径逐字不变。
 * zx_20261215_1 B1（M-03）：开关开且给了 workingDir 时，先剥离等价前导 `cd <workingDir>` 段。
 */
export function validateReadonlyBashCommand(command: string, opts: ReadonlyBashOptions = {}): BashVerdict {
  if (DESTROY_PATTERNS.some((p) => command.includes(p))) return { ok: false, payload: { error: '破坏性命令被拦截', deny_kind: 'destructive', hint: '临时文件请创建在 /tmp；沙箱不放行 rm，勿用 rm 清理仓库内临时件（收尾时写回执说明即可）。' } };
  const effective = opts.allowMultiSegment && opts.workingDir
    ? stripEquivalentLeadingCd(command, opts.workingDir)
    : command;
  if (opts.allowMultiSegment && /;|&&|\|\|/.test(effective)) {
    const segments = splitShellSegments(effective).map((s) => s.trim()).filter(Boolean);
    if (segments.length > MAX_SHELL_SEGMENTS) {
      return { ok: false, payload: segmentLimitPayload(segments.length) };
    }
    for (const seg of segments) {
      const v = validateReadonlyBashSingle(seg);
      if (!v.ok) return v;
    }
    return { ok: true };
  }
  return validateReadonlyBashSingle(effective);
}

/**
 * E13 落单 UTF-16 半代理净化：落单的高/低代理 → U+FFFD。
 *
 * 压缩输入来自对话正文，可能含被截断的字面转义（如 `\ud83d` 单独出现）。
 * `JSON.stringify` 会把它**原样**写成非法转义，请求体被服务端拒为 400
 * （"unexpected end of hex escape"）⇒ 压缩失败回退、上下文不收敛。
 * 只在**发送前**净化，落库文本不动（如实保留用户/模型原话）。
 */
export function sanitizeLoneSurrogates(s: string): string {
  return String(s ?? '').replace(
    /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g,
    '�',
  );
}

/**
 * zx_20260924_1 M10：`search_content` 的**体积闸**（单一真源）。
 *
 * 500,000 字节是**有意为之的性能闸**（不读超大文件的正文），本轮**阈值一字不动**；
 * 它此前只是 `scanFile` 与 `walkDir` 里两处**裸字面量**，被它挡下的文件**一声不吭**——
 * 于是命中 0 时，「查了但没有」与「根本没查」返回同一个符号（同一句 `matches:0`），
 * 模型据此把"大文件里没有 X"当成结论（真库标本：`mini-mp/openapi.yaml` 659,754 字节，从未被搜过）。
 * 抽为常量后，**阈值判定**与**如实说明**同源，不再各写一份。
 */
export const CONTENT_SEARCH_MAX_FILE_BYTES = 500_000;

/** 体积闸的**人类可读**写法（与上同源派生，不手抄一份「500KB」——两份必然drift）。 */
export const CONTENT_SEARCH_MAX_FILE_LABEL = `${CONTENT_SEARCH_MAX_FILE_BYTES / 1000}KB`;

/** `skipped.samples` 只取**前几条**：如实登记不等于把全量路径塞回上下文（那是另一种不诚实）。 */
export const CONTENT_SEARCH_SKIP_SAMPLES_MAX = 5;

/** 本次**扫描面内**因体积闸被跳过的文件（休谟：缺席须说明缘由）。 */
export interface ContentSearchSkipped {
  /** 跳过几个（**0 表示一个都没跳过**；非"跳过了但没说数量"）。 */
  count: number;
  /** 为何跳过（体积上限，含门槛值本身与替代读法）。 */
  reason: string;
  /** 被跳过的文件**相对路径**（≤ `CONTENT_SEARCH_SKIP_SAMPLES_MAX` 条）。 */
  samples: string[];
}

export interface ContentSearchResult {
  path: string;
  scope: 'file' | 'dir';
  matches: number;
  results: Array<{ file: string; line: string }>;
  /** 本次**没查**什么——零命中时尤其必须给出（"查了没有"与"没查"是两回事）。 */
  skipped: ContentSearchSkipped;
}

/**
 * E11 `search_content` 的**判据本体**（与 electron/工具注册解耦，使受控回归能跑真实现）。
 *
 * 分场（维特根斯坦·语言游戏）：`dirPath` 指**文件** → 扫该文件；指**目录** → 递归（跳过隐藏项与
 * node_modules、深度 ≤12、单文件 < `CONTENT_SEARCH_MAX_FILE_BYTES`）；**不存在** → 明确报错
 * （调用方可区分"路径不对"与"确实没有"）。
 * 此前一律进 `readdirSync`，对文件抛 ENOTDIR 被 `catch {}` 吞成 `matches:0`——两个事实一个符号。
 *
 * zx_20260924_1 M10：**体积闸挡下的文件不再静默**。此前 `≥500KB` 早退**不留痕**，命中 0 时
 * 「查了但没有」与「根本没查」仍是同一个符号（语言游戏：两种游戏共用一套棋子的老病根）。
 * 现把被跳过的文件记进 `skipped`（count/reason/前几条 samples）——**单文件模式一并登记**
 * （`dirPath` 直指大文件时同样静默返回 0 命中，是同一条病根的第二处）。
 * ⚠ 只**如实登记**，不扩能力面：阈值、分页行为、其它工具阈值**一律不动**（超大文件的
 * 索引化/分片搜索属能力扩张，本轮不做）。
 *
 * zx_20260916_2 M2：改 `async` + `fs/promises`。判据（分场规则、深度、体积、跳过项、结果顺序与条数）
 * **一字未动**——只把"同步占住事件循环"换成"每次 I/O 都是一个让出点"。
 * 有意**顺序 await、不 `Promise.all`**：① `maxResults` 提前退出依赖遍历顺序，并发会让命中顺序不确定；
 * ② 该结果直接回给模型，顺序变了就是另一场回归。
 */
export async function searchPathForPattern(opts: {
  pattern: string;
  workingDir: string;
  dirPath?: string;
  fileTypes?: string;
  maxResults?: number;
}): Promise<({ ok: true } & ContentSearchResult) | { ok: false; error: string }> {
  const max = opts.maxResults ?? 30;
  const dp = opts.dirPath
    ? (path.isAbsolute(opts.dirPath) ? opts.dirPath : path.join(opts.workingDir, opts.dirPath))
    : opts.workingDir;
  let dpStat: Stats;
  try { dpStat = await fsp.stat(dp); } catch (e) {
    // 与旧实现同尺：旧是 `existsSync` 门 + try 内 `statSync`——只把**不存在**说成"路径不存在"，
    //   权限错/其它读失败仍抛真因（不把两件事压进同一个符号）。
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return { ok: false, error: `路径不存在: ${dp}` };
    return { ok: false, error: (e as Error).message };
  }
  try {
    const regex = new RegExp(opts.pattern, 'i');
    const exts = opts.fileTypes ? opts.fileTypes.split(',').map((s) => s.trim()) : null;
    const results: Array<{ file: string; line: string }> = [];
    // zx_20260924_1 M10：被体积闸挡下的文件（**唯一记数处**，目录模式与单文件模式共用）。
    const skipReason = `文件 ≥ ${CONTENT_SEARCH_MAX_FILE_BYTES} 字节（${CONTENT_SEARCH_MAX_FILE_LABEL}）超出本工具体积上限，`
      + `已跳过、**未搜索其内容**；需读其内容请改用 \`read_file\`（支持 offset/limit 分页）。`;
    const skippedSamples: string[] = [];
    let skippedCount = 0;
    const noteSkipped = (rel: string): void => {
      skippedCount++;
      if (skippedSamples.length < CONTENT_SEARCH_SKIP_SAMPLES_MAX) skippedSamples.push(rel);
    };
    const skippedOf = (): ContentSearchSkipped => ({ count: skippedCount, reason: skipReason, samples: skippedSamples });
    const scanFile = async (full: string, relBase: string): Promise<void> => {
      if (results.length >= max) return;
      // 相对路径口径与 `results[].file` **同一套**（目录模式 `path.relative(relBase, full)`、
      // 单文件模式 `path.relative(workingDir, dp)`）——同一个返回值里两套口径就是又一处"两处口径不一"。
      const rel = path.relative(relBase, full) || path.basename(full);
      try {
        const st = await fsp.stat(full);
        if (st.size >= CONTENT_SEARCH_MAX_FILE_BYTES) { noteSkipped(rel); return; }
        const lines = (await fsp.readFile(full, 'utf-8')).split('\n');
        for (let i = 0; i < lines.length && results.length < max; i++) {
          if (regex.test(lines[i]!)) {
            results.push({ file: rel, line: `${i + 1}:${lines[i]!.slice(0, 200)}` });
          }
        }
      } catch { /* 单文件不可读：跳过，不影响其它文件 */ }
    };
    if (dpStat.isFile()) {
      await scanFile(dp, opts.workingDir);
      return { ok: true, path: dp, scope: 'file', matches: results.length, results, skipped: skippedOf() };
    }
    const walkDir = async (d: string, depth: number): Promise<void> => {
      if (depth > 12 || results.length >= max) return;
      let names: string[];
      try { names = await fsp.readdir(d); } catch { return; /* 目录不可读：跳过 */ }
      for (const name of names) {
        if (depth > 12 || results.length >= max) return;
        const full = path.join(d, name);
        if (name.startsWith('.') || name === 'node_modules') continue;
        // zx_20261217_1 B5（修 M-12）：归档目录默认不扫（真标本：模型把 `apps/_archive/...` 旧 server 当现行实现写进方案）。
        if (name === '_archive') continue;
        try {
          const st = await fsp.stat(full);
          if (st.isDirectory()) { await walkDir(full, depth + 1); }
          // 体积闸**下移到 `scanFile`**（记 skip 的唯一处）：本条件只留 `fileTypes` 这层**用户显式**过滤——
          // 被它排除的文件**本就不在扫描面内**，记成"跳过"是另一种不诚实（如实 ≠ 见大就报）。
          else if (st.isFile() && (!exts || exts.some((e) => full.endsWith(e)))) {
            await scanFile(full, d);
          }
        } catch { /* 单个条目不可读：跳过 */ }
      }
    };
    await walkDir(dp, 0);
    return { ok: true, path: dp, scope: 'dir', matches: results.length, results, skipped: skippedOf() };
  } catch (e) {
    return { ok: false, error: (e as Error).message };
  }
}

/** `read_file` 单次回传的字符上限（唯一真源）。 */
export const READ_FILE_MAX_CHARS = 50_000;

export interface ReadFilePage {
  /** 回传给模型的内容（必要时含如实说明尾巴）。 */
  text: string;
  /** 全文行数 / 字符数——**无论是否截断都给出**，供调用方自证"我看到的不是全文"。 */
  totalLines: number;
  totalChars: number;
  /** 本次实际返回的首行号（1-based）；空/越界时为 0。 */
  startLine: number;
  /** 本次实际返回的末行号（1-based）；空/越界时为 0。 */
  endLine: number;
  truncated: boolean;
  /** 续读应传的 offset（0-based 行号）；无后续内容时为 null。 */
  nextOffset: number | null;
}

/**
 * zx_20260913 M4-5（名实相符 / 管子·度量衡）：`read_file` 的**分页与截断判据本体**，与 fs 解耦。
 *
 * 旧实现先 `slice(0, 50_000)` **再**按行分页 ⇒ ①「行」与「字符」两把尺错位：超 5 万字符的文件，
 * 其边界之后的行按 `offset` **永远取不到**；② 无参读取超限时**静默截尾**，调用方读到半截却以为拿到全文。
 * 现先取全文、分页在**全文**上进行；无论分页与否，超限一律**如实交代**（总行数/字符数 + 续读 offset）。
 *
 * 返回结构化结果（而非只回字符串），使受控回归能直接断言"边界之后可达"与"超限必交代"。
 */
export function paginateReadFile(
  full: string,
  opts?: { offset?: number; limit?: number; maxChars?: number },
): ReadFilePage {
  const MAX = opts?.maxChars ?? READ_FILE_MAX_CHARS;
  // zx_20261218_2 B5（M-21）：`totalLines` 口径与 `wc -l` / 编辑器行号对齐——末尾换行是**终止符**，
  //   不另算一行（旧 `full.split('\n').length` 使 `foo\n` 多报 1 行：agent-executor 共 3999 行 vs wc -l 3998）。
  //   内容保真：`lines` 去掉末尾空段，但读到文件尾时把原有末尾换行补回（既有逐字断言 `…\n` 原文仍成立）。
  const rawLines = full.split('\n');
  const trailingNewline = full.endsWith('\n');
  const lines = trailingNewline ? rawLines.slice(0, -1) : rawLines;
  const totalLines = full === '' ? 0 : lines.length;
  const totalChars = full.length;
  if (totalLines === 0) {
    return {
      text: '', totalLines: 0, totalChars, startLine: 0, endLine: 0, truncated: false, nextOffset: null,
    };
  }
  const start = Math.max(0, Math.floor(opts?.offset ?? 0));
  const end = opts?.limit != null ? start + Math.max(0, Math.floor(opts.limit)) : totalLines;

  if (start >= totalLines) {
    return {
      text: `[read_file] offset=${start} 已超出文件末尾（文件共 ${totalLines} 行、${totalChars} 字符）。`,
      totalLines, totalChars, startLine: 0, endLine: 0, truncated: false, nextOffset: null,
    };
  }

  const sliceEnd = Math.min(end, totalLines);
  const body = lines.slice(start, sliceEnd).join('\n') + (sliceEnd >= totalLines && trailingNewline ? '\n' : '');

  if (body.length > MAX) {
    const head = body.slice(0, MAX);
    const shown = head.split('\n').length - 1; // 截断处所在行不算完整行
    const nextOffset = start + shown;
    return {
      text: `${head}\n\n[read_file] 超出 ${MAX} 字符上限已截断（文件共 ${totalLines} 行、${totalChars} 字符）——此处仅显示第 ${start + 1}-${nextOffset} 行；续读：offset=${nextOffset}`,
      totalLines, totalChars, startLine: start + 1, endLine: nextOffset, truncated: true, nextOffset,
    };
  }

  const last = Math.min(end, totalLines);
  if (end < totalLines) {
    return {
      text: `${body}\n\n[read_file] 本次为第 ${start + 1}-${last} 行（文件共 ${totalLines} 行、${totalChars} 字符）；续读：offset=${end}`,
      totalLines, totalChars, startLine: start + 1, endLine: last, truncated: true, nextOffset: end,
    };
  }

  return { text: body, totalLines, totalChars, startLine: start + 1, endLine: last, truncated: false, nextOffset: null };
}
