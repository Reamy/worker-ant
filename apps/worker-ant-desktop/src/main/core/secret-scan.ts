/**
 * zx_20261124_3 批1「闸」——提交/推送前密钥闸（零 electron，rr 可直跑真实现）。
 *
 * 病根（怡寿里 2026-11-24 真标本 `73312451`）：执行体用 `execute_command` 跑了
 *   `cd backend && git add ... && git commit ...`，把两个探针脚本里的明文开发库口令带进提交。
 *   创建/编辑文件本身不拦（那是"表态/产出"），但 `git commit` / `git push` 是**会改变世界**的动作，
 *   必须在执行前扫一遍 staged diff / 待推送提交。
 *
 * 纪律：
 *   · 只认确定性模式 + 保守高熵启发式，不用 LLM。
 *   · `redacted` 只留前 2 + `***` + 后 2；拒绝文案、运行证据、日志都**不得**出现完整口令。
 *   · 读不到 staged diff（非 git / git 报错）⇒ `ok:false`，调用方 **fail closed**。
 *   · 本模块零 electron、零 DB 依赖；git 调用用 execFileSync（不经 shell，避免注入）。
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
// 引号感知切段：与 tool-guards 的 `execute_command` 多段解析同一份，不另写一套。
import { splitShellSegments } from './tool-guards.js';
// zx_20261215_1 B1（M-14）：两步提交模板与 git-write-policy 同读一处真源。
import { COMMIT_TWO_STEP_TEMPLATE, COMMIT_NO_COMBO_HINT } from './git-write-policy.js';

export type SecretKind = 'password_arg' | 'password_key' | 'private_key' | 'cloud_key' | 'high_entropy';

export interface SecretHit {
  /** 1 起；`scanForSecrets(text)` 内是文本行号，diff 解析后是文件行号 */
  line: number;
  kind: SecretKind;
  /** 只留前 2 + *** + 后 2；绝不返回完整值 */
  redacted: string;
}

export interface FileSecretHit extends SecretHit {
  file: string;
}

/**
 * `-p` 口令参数：`-p` 必须是独立旗标（前面不是单词/斜杠/短横），排除常见同前缀选项
 * （`-partition` / `-profile` / `-port` / `-package` / `-plugin` / `-plot` / `-prefix`）与
 * 文件名形态（`plans/finance-optimization-plan-2.md` 这类路径/扩展名）；token 内仍需至少
 * 一个数字或 `@+`。`-p***` 不命中。
 */
const PASSWORD_ARG_RE =
  /(?<![\w/-])-p(?!lan\b|artition|rofile|ort\b|ackage|lugin|lot\b|refix)(?![A-Za-z0-9@+._/-]*\.(?:md|json|ya?ml|txt|log|ts|js|java|py|xml|properties)\b)(?=[A-Za-z0-9@+._-]*[0-9@+])[A-Za-z0-9@+._-]{8,}/g;
/** `password: "..."` / `passwd=...` / `pwd: '...'` */
const PASSWORD_KEY_RE = /(?:\b(?:password|passwd|pwd)\s*[:=]\s*)(["'])([^"']{6,})\1/gi;
// 运行时拼接：本文件自身也要能通过 scanForSecrets（否则提交扫描器会被自己的闸拦住）。
const PRIVATE_KEY_RE = new RegExp('-----BEGIN ' + '(?:RSA |EC |OPENSSH )?' + 'PRIVATE KEY-----');
const CLOUD_KEY_RE = /\b(?:AKIA[0-9A-Z]{16}|sk-[A-Za-z0-9]{20,})\b/g;
/** 保守高熵：只扫引号内的长串；纯 hex / UUID 排除（提交 hash、UUID 不是凭据）。 */
const QUOTED_TOKEN_RE = /["']([^"'\s]{24,80})["']/g;
const HEX_RE = /^[0-9a-f]{24,80}$/i;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/**
 * zx_20261125_3 B1「闸」：路径形状的长串不按高熵凭据报。
 * 真标本：`JAVA_HOME="/Library/Java/JavaVirtualMachines/temurin-17.jdk/Contents/Home"`
 * 被 `QUOTED_TOKEN_RE` + 高熵规则命中，误报为 `secret_in_commit`。
 * 只跳过 high_entropy；password/private/cloud key 规则仍照常。
 */
const PATH_LIKE_RE = /^(?:[A-Za-z]:[\\/]|\/|\.{1,2}[\\/]|~[\\/]|[A-Za-z0-9._-]+\/)/;

/**
 * zx_20261222_1 W3（M-37）：**文件名形**与**时间戳修订号**不按高熵凭据报。
 * 真标本（A_20261221_1 S5 收口，12-22）：
 *   · `P1_adapter_20261222_090321_ef464b.txt`（回归日志里的推送文件名）被误报 high_entropy；
 *   · `2026-12-22T10:08:29-weight-0510a292`（有界自动调回的 revision id）被误报 high_entropy。
 *   两类都不携带密钥熵（一个是 `.txt/.json` 等扩展名的产物名、一个是 ISO 时间戳 + 短后缀）；
 *   只跳过 high_entropy，password/private/cloud key 仍照扫整行（真凭据不为误报让路）。
 */
const FILENAME_LIKE_RE = /^[A-Za-z0-9][A-Za-z0-9._-]*\.(?:txt|log|json|jsonl|md|csv|ya?ml|py|ts|tsx|js|jsx|html|pdf|png|jpg|jpeg|sh|patch|diff)$/;
const TIMESTAMP_ID_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2})?(?:[-_.][A-Za-z0-9_-]+)*$/;

/**
 * zx_20261203_6 S3「鉴」：**结构化串不按高熵凭据报**。
 * 真标本（怡寿里 S6）：测试里一行 CSV 模板串 `"withdrawNo,feeAmount,paidAmount\nW2026…"`
 * 含大写/小写/数字/符号 ⇒ 命中 `high_entropy`，逼模型把单号改成 `W-A` 才提交成功。
 * 真凭据极少以逗号/分号/花括号/方括号分隔，也不会带 `\n`/`\t` 转义；这些字符出现即视为
 * 结构化数据（CSV/JSON/模板），只跳过 high_entropy——password/private/cloud key 规则照常。
 */
const STRUCTURED_RE = /[,;{}\[\]]/;
const ESCAPE_SEQ_RE = /\\[nrt]/;

function looksStructuredToken(token: string): boolean {
  return STRUCTURED_RE.test(token) || ESCAPE_SEQ_RE.test(token);
}

/** 脱敏：前 2 + *** + 后 2。长度 <=4 时全遮。 */
export function redactSecret(raw: string): string {
  const s = String(raw ?? '');
  if (s.length <= 4) return '***';
  return `${s.slice(0, 2)}***${s.slice(-2)}`;
}

function pushHit(out: SecretHit[], line: number, kind: SecretKind, value: string): void {
  const redacted = redactSecret(value);
  const key = `${line}|${kind}|${redacted}`;
  if (out.some((h) => `${h.line}|${h.kind}|${h.redacted}` === key)) return;
  out.push({ line, kind, redacted });
}

/**
 * 扫一段文本（配置/脚本/证据）。只返回命中，不做 IO。
 * 行号按 `\n` 切分后的 1 起行号。
 */
export function scanForSecrets(text: string, opts?: { kinds?: readonly SecretKind[] }): SecretHit[] {
  const out: SecretHit[] = [];
  const lines = String(text ?? '').split('\n');
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    const ln = i + 1;
    for (const m of line.matchAll(PASSWORD_ARG_RE)) {
      if (m[0]) pushHit(out, ln, 'password_arg', m[0]);
    }
    for (const m of line.matchAll(PASSWORD_KEY_RE)) {
      if (m[2]) pushHit(out, ln, 'password_key', m[2]);
    }
    if (PRIVATE_KEY_RE.test(line)) pushHit(out, ln, 'private_key', ['-----BEGIN ', 'PRIVATE KEY-----'].join(''));
    for (const m of line.matchAll(CLOUD_KEY_RE)) {
      if (m[0]) pushHit(out, ln, 'cloud_key', m[0]);
    }
    for (const m of line.matchAll(QUOTED_TOKEN_RE)) {
      const token = m[1] ?? '';
      if (HEX_RE.test(token) || UUID_RE.test(token)) continue;
      if (PATH_LIKE_RE.test(token) && !/[=:]/.test(token)) continue;
      // zx_20261203_6 S3：CSV/JSON/模板等结构化长串不是凭据（真标本见 looksStructuredToken 注释）。
      if (looksStructuredToken(token)) continue;
      // zx_20261222_1 W3（M-37）：产物文件名形 / 时间戳修订号形不是凭据（见上方正则注释）。
      if (FILENAME_LIKE_RE.test(token) || TIMESTAMP_ID_RE.test(token)) continue;
      // zx_20261216_1 B3（M-21）：中文文件名/报告名不是凭据——真标本 S3/S5：
      //   `"A股智能投资顾问_20261215_S3震荡做T做深与反量化公式实施报告.md"` 因含大小写/数字/符号被判
      //   high_entropy，逼模型把文件名拆成 REPORT_TOKENS 绕路。真凭据为 ASCII；含 CJK 一律跳过 high_entropy
      //   （password/private/cloud key 规则照扫整行，不放宽）。
      if (/[㐀-鿿]/.test(token)) continue;
      const hasUpper = /[A-Z]/.test(token);
      const hasLower = /[a-z]/.test(token);
      const hasDigit = /[0-9]/.test(token);
      const hasSymbol = /[^A-Za-z0-9]/.test(token);
      if (hasUpper && hasLower && hasDigit && hasSymbol) pushHit(out, ln, 'high_entropy', token);
    }
  }
  // zx_20261212_2 B2（F13）：可只取某一类命中——diff 扫描对「整行重写」只把**新增片段**交给
  //   high_entropy，而 password/private/cloud key 仍扫整行（真凭据不为误报让路）。
  return opts?.kinds ? out.filter((h) => opts.kinds!.includes(h.kind)) : out;
}

/** 真凭据规则：修改行即使「整行重写」也照扫整行；只有 high_entropy 走新增片段。 */
const NON_ENTROPY_KINDS = ['password_arg', 'password_key', 'private_key', 'cloud_key'] as const;

/**
 * 解析 `git diff -U0` 的新增行；文件行号按 `@@ +newStart` 推进。
 *
 * zx_20261212_2 B2（F13）：修改一行会在 diff 里表现为 `-旧行` + `+新行`。旧实现对 `+` 行**整行**
 *   跑 high_entropy ⇒ 删掉行首 `<h3>` 就让整条 4KB JSX 旧内容被当「新内容」误报。
 *   现在同一 hunk 内按序配对 `-`/`+`：真凭据仍扫整行；high_entropy 只报**旧行没有的片段**。
 */
export function scanUnifiedDiff(diff: string): FileSecretHit[] {
  const out: FileSecretHit[] = [];
  let file = '';
  let newLine = 0;
  let minus: string[] = [];
  let plus: Array<{ line: number; text: string }> = [];
  const flush = (): void => {
    if (file) {
      plus.forEach((p, i) => {
        const old = minus[i];
        if (old === undefined) {
          for (const h of scanForSecrets(p.text)) out.push({ ...h, line: p.line, file });
          return;
        }
        for (const h of scanForSecrets(p.text, { kinds: NON_ENTROPY_KINDS })) out.push({ ...h, line: p.line, file });
        // high_entropy：同一 hunk 内旧行已有的同样片段不算「新增」。这样「删掉行首 <h3> 导致整行重写」
        //   不会把 4KB 旧 JSX 全当新内容；真正新加的高熵串（旧行没有）仍会命中。
        const plusEntropy = scanForSecrets(p.text, { kinds: ['high_entropy'] });
        if (plusEntropy.length > 0) {
          const oldTokens = new Set(scanForSecrets(old, { kinds: ['high_entropy'] }).map((h) => h.redacted));
          for (const h of plusEntropy) if (!oldTokens.has(h.redacted)) out.push({ ...h, line: p.line, file });
        }
      });
    }
    minus = [];
    plus = [];
  };
  for (const raw of String(diff ?? '').split('\n')) {
    if (raw.startsWith('+++ ')) {
      flush();
      const p = raw.slice(4).replace(/\t.*$/, '').trim().replace(/^"(.*)"$/, '$1');
      file = p === '/dev/null' ? '' : p.replace(/^b\//, '');
      newLine = 0;
      continue;
    }
    if (raw.startsWith('@@ ')) {
      flush();
      const m = /\+(\d+)/.exec(raw);
      newLine = m ? Number(m[1]) : 0;
      continue;
    }
    if (!file) continue;
    if (raw.startsWith('+') && !raw.startsWith('+++')) {
      plus.push({ line: newLine, text: raw.slice(1) });
      newLine++;
      continue;
    }
    if (raw.startsWith('-') && !raw.startsWith('---')) { minus.push(raw.slice(1)); continue; }
    if (raw.startsWith(' ')) { flush(); newLine++; }
  }
  flush();
  return out;
}

interface GitRun {
  ok: boolean;
  stdout: string;
  stderr: string;
}

function runGit(cwd: string, args: string[]): GitRun {
  try {
    const stdout = execFileSync('git', ['-C', cwd, ...args], {
      encoding: 'utf-8',
      stdio: ['ignore', 'pipe', 'pipe'],
      maxBuffer: 16 * 1024 * 1024,
    });
    return { ok: true, stdout: String(stdout ?? ''), stderr: '' };
  } catch (e) {
    const err = e as { stdout?: unknown; stderr?: unknown; message?: unknown };
    return {
      ok: false,
      stdout: typeof err.stdout === 'string' ? err.stdout : '',
      stderr: typeof err.stderr === 'string' ? err.stderr : String(err.message ?? 'git 调用失败'),
    };
  }
}

function isGitRepo(cwd: string): GitRun {
  return runGit(cwd, ['rev-parse', '--is-inside-work-tree']);
}

/**
 * staged diff（`git commit` 前）。非 git / git 报错 ⇒ ok:false，调用方 fail closed。
 *
 * `git commit -a` / `git commit <path>` 会提交**未 staged** 的工作树内容 ⇒ 由调用方按命令
 * 传 `includeUnstaged:true`，再扫 `git diff`（否则只扫 cached 会被这两类写法绕过）。
 */
export function scanGitCommit(
  cwd: string,
  opts?: { includeUnstaged?: boolean },
): { ok: true; hits: FileSecretHit[] } | { ok: false; error: string } {
  const repo = isGitRepo(cwd);
  if (!repo.ok || repo.stdout.trim() !== 'true') {
    return { ok: false, error: `无法确认 git 仓库：${(repo.stderr || repo.stdout || cwd).trim().slice(0, 200)}` };
  }
  const diffs: string[] = [];
  const cached = runGit(cwd, ['diff', '--cached', '-U0', '--no-color']);
  if (!cached.ok) return { ok: false, error: `读取 staged diff 失败：${cached.stderr.trim().slice(0, 200)}` };
  diffs.push(cached.stdout);
  if (opts?.includeUnstaged) {
    const unstaged = runGit(cwd, ['diff', '-U0', '--no-color']);
    if (!unstaged.ok) return { ok: false, error: `读取 unstaged diff 失败：${unstaged.stderr.trim().slice(0, 200)}` };
    diffs.push(unstaged.stdout);
  }
  const seen = new Set<string>();
  const hits: FileSecretHit[] = [];
  for (const d of diffs) {
    for (const h of scanUnifiedDiff(d)) {
      const k = `${h.file}|${h.line}|${h.kind}|${h.redacted}`;
      if (seen.has(k)) continue;
      seen.add(k);
      hits.push(h);
    }
  }
  return { ok: true, hits };
}

/**
 * 该 `git commit` 命令是否会提交**未 staged** 的内容：
 * `-a` / `--all`（含 `-am` 这类短选项簇）或带路径参数（`git commit <path>` / `git commit -- <path>`）。
 * 只用于决定是否加扫 unstaged；不是权限判据。
 */
export function gitCommitIncludesUnstaged(command: string): boolean {
  for (const seg of splitShellSegments(command)) {
    const words = shellWords(seg.trim());
    const gi = words.findIndex((w) => w === 'git' || /[\\/]git$/.test(w));
    if (gi < 0) continue;
    let i = gi + 1;
    // 跳过 git 全局选项，定位子命令
    while (i < words.length) {
      const w = words[i]!;
      if (w === '-C' || w === '-c') { i += 2; continue; }
      if (w === '--git-dir' || w === '--work-tree' || w === '--namespace' || w === '--config-env') { i += 2; continue; }
      if (w.startsWith('-')) { i++; continue; }
      break;
    }
    if (words[i] !== 'commit') continue;
    i++;
    const takesValue = new Set(['-m', '--message', '-F', '--file', '-C', '--reuse-message', '-c', '--reedit-message', '-t', '--template', '--author', '--date', '--fixup', '--squash', '--cleanup', '--trailer', '--pathspec-from-file']);
    while (i < words.length) {
      const w = words[i]!;
      if (w === '--') return true; // 后面是 pathspec
      if (takesValue.has(w)) { i += 2; continue; }
      if (w === '--all') return true;
      if (w.startsWith('--')) { i++; continue; }
      if (w.startsWith('-')) {
        // 短选项簇：`-am` / `-va` 等含 a 即全量提交；`-m` 自身不含 a
        if (/^-[^-]*a/.test(w)) return true;
        if (w === '-m' || w === '-F' || w === '-C' || w === '-c' || w === '-t') { i += 2; continue; }
        i++;
        continue;
      }
      return true; // 第一个非选项 token = 路径
    }
  }
  return false;
}

/** 待推送提交（`git push` 前）。上游不存在时退 `HEAD~20..HEAD`，仍失败则 fail closed。 */
export function scanGitPush(cwd: string): { ok: true; hits: FileSecretHit[]; range: string } | { ok: false; error: string } {
  const repo = isGitRepo(cwd);
  if (!repo.ok || repo.stdout.trim() !== 'true') {
    return { ok: false, error: `无法确认 git 仓库：${(repo.stderr || repo.stdout || cwd).trim().slice(0, 200)}` };
  }
  let range = '@{u}..HEAD';
  let diff = runGit(cwd, ['diff', range, '-U0', '--no-color']);
  if (!diff.ok) {
    range = 'HEAD~20..HEAD';
    diff = runGit(cwd, ['diff', range, '-U0', '--no-color']);
  }
  if (!diff.ok) return { ok: false, error: `读取待推送 diff 失败：${diff.stderr.trim().slice(0, 200)}` };
  return { ok: true, hits: scanUnifiedDiff(diff.stdout), range };
}

/** 引号感知的 argv 切分（只用于 git 子命令/路径识别；不执行）。 */
function shellWords(segment: string): string[] {
  const out: string[] = [];
  for (const m of segment.matchAll(/"[^"]*"|'[^']*'|\S+/g)) {
    const raw = m[0] ?? '';
    out.push(raw.replace(/^(["'])(.*)\1$/, '$2'));
  }
  return out;
}

interface GitSegmentInfo {
  sub: string;
  dashC?: string;
}

/** 从单个段里取 git 子命令与 `-C` 目录；不是 git 段返回 null。 */
function gitSegmentInfo(segment: string): GitSegmentInfo | null {
  const words = shellWords(segment.trim());
  const gi = words.findIndex((w) => w === 'git' || /[\\/]git$/.test(w));
  if (gi < 0) return null;
  let dashC: string | undefined;
  let i = gi + 1;
  while (i < words.length) {
    const w = words[i]!;
    if (w === '-C') { dashC = words[i + 1]; i += 2; continue; }
    if (w === '-c') { i += 2; continue; }
    if (w.startsWith('--git-dir=') || w.startsWith('--work-tree=') || w.startsWith('--namespace=') || w.startsWith('--config-env=')) { i++; continue; }
    if (w === '--git-dir' || w === '--work-tree' || w === '--namespace' || w === '--config-env') { i += 2; continue; }
    if (w.startsWith('-')) { i++; continue; }
    return { sub: w, dashC };
  }
  return { sub: '', dashC };
}

export function isGitCommitCommand(command: string): boolean {
  return splitShellSegments(command).some((seg) => gitSegmentInfo(seg)?.sub === 'commit');
}

export function isGitPushCommand(command: string): boolean {
  return splitShellSegments(command).some((seg) => gitSegmentInfo(seg)?.sub === 'push');
}

/**
 * zx_20261125_3 B1「闸」：同一条命令里 `git add` 之后又 `git commit`/`git push`。
 *
 * 病根（真标本 `63869998`）：`secretGateForCommand` 在执行**前**只扫 `git diff --cached`；
 * 同命令里的 `git add` 尚未执行 ⇒ 暂存区为空 ⇒ 闸放行 ⇒ 随后 add+commit 绕过。
 * 故组合形状直接拒，要求分两次；第二次 `git commit` 会逐字扫描已暂存 diff。
 */
export function hasGitAddBeforeCommitOrPush(command: string): boolean {
  let sawAdd = false;
  for (const seg of splitShellSegments(command)) {
    const gi = gitSegmentInfo(seg);
    if (!gi) continue;
    if (gi.sub === 'add') { sawAdd = true; continue; }
    if (sawAdd && (gi.sub === 'commit' || gi.sub === 'push')) return true;
  }
  return false;
}

/** 解析命令实际落到的仓库目录：支持 `cd backend && git commit` 与 `git -C backend commit`。 */
export function resolveGitCwd(command: string, workingDir: string): string {
  let cwd = workingDir;
  for (const seg of splitShellSegments(command)) {
    const words = shellWords(seg.trim());
    if (words[0] === 'cd' && words[1]) {
      cwd = path.resolve(cwd, words[1]);
      continue;
    }
    const gi = gitSegmentInfo(seg);
    if (!gi || (gi.sub !== 'commit' && gi.sub !== 'push')) continue;
    return gi.dashC ? path.resolve(cwd, gi.dashC) : cwd;
  }
  return cwd;
}

function payloadForHits(verb: string, hits: FileSecretHit[], hint: string): Record<string, unknown> {
  const shown = hits.slice(0, 3).map((h) => `${h.file}:${h.line} ${h.kind} ${h.redacted}`).join('；');
  return {
    error: `${verb}被密钥闸拦截：发现 ${hits.length} 处疑似明文凭据（${shown}${hits.length > 3 ? ' 等' : ''}）。`,
    deny_kind: 'secret_in_commit',
    hits: hits.slice(0, 10),
    hint,
  };
}

/**
 * 三个 shell 出口共用的闸：只对 `git commit` / `git push` 生效。
 * 返回 `blocked:false` 表示放行；`blocked:true` 时 payload 可直接 JSON 回给模型。
 */
export function secretGateForCommand(
  command: string,
  workingDir: string,
): { blocked: boolean; payload?: Record<string, unknown> } {
  const cwd = resolveGitCwd(command, workingDir);
  const hint = '请改用环境变量（如 WA_DEV_DB_PASSWORD），或由人工在引擎外提交/改写该行；run_privileged 同样先过本闸，不能绕过。';
  // zx_20261125_3 B1（P0）：组合命令先拒——执行前的 staged diff 扫不到同命令里尚未执行的 `git add`。
  // zx_20261215_1 B1（M-14）：判据不放宽；文案与 git-write-policy 同读两步模板，模型直接照做。
  if (hasGitAddBeforeCommitOrPush(command)) {
    return {
      blocked: true,
      payload: {
        error: `提交/推送被密钥闸拦截：同一条命令里不要组合 \`git add\` 与 \`git commit\`/\`git push\`。${COMMIT_TWO_STEP_TEMPLATE}${COMMIT_NO_COMBO_HINT}`,
        deny_kind: 'secret_in_commit',
        hint: `${COMMIT_TWO_STEP_TEMPLATE}${COMMIT_NO_COMBO_HINT}第二次单独的 \`git commit\` 会逐字扫描已暂存 diff；${hint}`,
      },
    };
  }
  if (isGitCommitCommand(command)) {
    const r = scanGitCommit(cwd, { includeUnstaged: gitCommitIncludesUnstaged(command) });
    if (!r.ok) {
      return {
        blocked: true,
        payload: {
          error: `提交被密钥闸拦截：${r.error}。为安全起见未执行提交；请在 git 仓库内提交，或显式用 git -C <repo> 指明目录。`,
          deny_kind: 'secret_in_commit',
          hint,
        },
      };
    }
    if (r.hits.length > 0) return { blocked: true, payload: payloadForHits('提交', r.hits, hint) };
    return { blocked: false };
  }
  if (isGitPushCommand(command)) {
    const r = scanGitPush(cwd);
    if (!r.ok) {
      return {
        blocked: true,
        payload: {
          error: `推送被密钥闸拦截：${r.error}。为安全起见未执行推送；请先确认仓库与上游分支。`,
          deny_kind: 'secret_in_commit',
          hint,
        },
      };
    }
    if (r.hits.length > 0) return { blocked: true, payload: payloadForHits('推送', r.hits, hint) };
    return { blocked: false };
  }
  return { blocked: false };
}

/**
 * zx_20261218_4 B3（M-19①）：finalize 告警用的**新增片段口径**扫描——不把已跟踪文件里的既有高熵行误报成本任务改动。
 *
 * 规则：未跟踪/新加文件 ⇒ 全文 `scanForSecrets`；已跟踪文件 ⇒ `git diff HEAD -U0 -- <rel>` 交
 *   `scanUnifiedDiff`（high_entropy 只报新增片段）；无论 diff 是否为空，**始终**全文再扫非熵真凭据
 *   （password_arg/password_key/private_key/cloud_key，不放宽）；非 git 仓/读不到 ⇒ 回落全文扫（不静默）。
 */
export function scanForSecretsInTaskWrites(absPath: string, maxBytes = 200_000): FileSecretHit[] {
  const out: FileSecretHit[] = [];
  try {
    const st = fs.statSync(absPath);
    if (!st.isFile() || st.size > maxBytes) return out;
    const text = fs.readFileSync(absPath, 'utf-8');
    const full = (kinds?: readonly SecretKind[]): FileSecretHit[] =>
      scanForSecrets(text, kinds ? { kinds } : undefined).map((h) => ({ ...h, file: absPath }));
    const NON_ENTROPY: readonly SecretKind[] = ['password_arg', 'password_key', 'private_key', 'cloud_key'];
    const rootRun = runGit(path.dirname(absPath), ['rev-parse', '--show-toplevel']);
    const root = rootRun.ok ? rootRun.stdout.trim() : '';
    // macOS 上 `/var/folders` 等路径可能是符号链接（git 报真实路径 `/private/var/...`）——两侧都用 realpath 再比。
    let realRoot = root;
    let realFile = absPath;
    try { realRoot = fs.realpathSync(root); } catch { /* 用原值 */ }
    try { realFile = fs.realpathSync(absPath); } catch { /* 用原值 */ }
    const rel = realRoot ? path.relative(realRoot, realFile).replace(/\\/g, '/') : '';
    if (!root || !rel || rel.startsWith('..')) return full();
    const stRun = runGit(root, ['status', '--porcelain', '--', rel]);
    const code = stRun.ok ? (stRun.stdout.split('\n')[0] ?? '').slice(0, 2) : '';
    if (code === '??' || /A/.test(code)) return full();
    let addedHits: FileSecretHit[] = [];
    if (stRun.ok) {
      const diff = runGit(root, ['diff', 'HEAD', '-U0', '--', rel]);
      if (diff.ok && diff.stdout.trim()) {
        addedHits = scanUnifiedDiff(diff.stdout)
          .filter((h) => h.file === rel || h.file.endsWith('/' + rel) || rel.endsWith('/' + h.file))
          .map((h) => ({ ...h, file: absPath }));
      }
    }
    const seen = new Set<string>();
    for (const h of [...addedHits, ...full(NON_ENTROPY)]) {
      const key = `${h.line}|${h.kind}|${h.redacted}`;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(h);
    }
    return out;
  } catch { return out; }
}

/** finalize 告警用：扫本任务写过的文件；只读、只报，不阻断。 */
export function scanFilesForSecrets(paths: string[], maxBytes = 200_000): FileSecretHit[] {
  const out: FileSecretHit[] = [];
  for (const p of paths.slice(0, 80)) {
    try {
      const st = fs.statSync(p);
      if (!st.isFile() || st.size > maxBytes) continue;
      const text = fs.readFileSync(p, 'utf-8');
      for (const h of scanForSecrets(text)) out.push({ ...h, file: p });
    } catch { /* 读不到不报，finalize 只做 best-effort */ }
  }
  return out;
}
