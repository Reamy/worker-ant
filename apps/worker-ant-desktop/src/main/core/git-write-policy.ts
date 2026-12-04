/**
 * zx_20261202_5 S1（A2/A3）——**git 写操作形状判据**（零 electron，rr 可直跑）。
 *
 * 病根（真标本 2026-12-02）：
 *   · 子任务被 finalize 门禁逼着提交，多个子任务共享同一工作树/index ⇒ 裸 `git commit`
 *     会把**别人已暂存的文件**一并提交（`8b47cafa` 含 S2 的四个文件）；S1 还在并行下
 *     执行了 `git commit --amend`，把 S1 的回填改进 S5 的提交（`e5dcdd2f`）。
 *
 * 处置（只拦「会改变世界」的 git 写命令，不碰只读 git）：
 *   · 任何任务：`git commit --amend` 一律拒（改写历史会动到并行任务的提交）；
 *   · **子任务**（parent_task_id 非空）：裸 `git commit` 拒，必须带 `-- <paths>` 路径限定；
 *     `-a/--all` 也拒（会把全工作树的改动带上）；
 *   · `commit_policy='parent'|'forbid'` 的任务：`git commit` 一律拒（由父任务统一提交）；
 *   · root/父任务：裸 `git commit` 放行（父任务收口需要 `git add -A && git commit` 的既有路径）。
 *
 * 只做**形状**判断，不读工作树、不猜归属；路径是否正确由调用方按自有文件账给出。
 */
import { splitShellSegments } from './tool-guards.js';

export interface GitWriteRefusal {
  error: string;
  deny_kind: 'git_amend_forbidden' | 'git_commit_needs_pathspec' | 'git_commit_bulk_forbidden' | 'git_commit_forbidden';
  hint: string;
}

export interface GitWriteOptions {
  /** 本任务是否是子任务（`wa_tasks.parent_task_id` 非空）。 */
  isSubtask: boolean;
  /** 本任务的结构化提交策略：self / parent / forbid（缺省/未知按空）。 */
  commitPolicy?: string | null;
}

interface GitSegment {
  sub: string;
  args: string[];
}

/** 引号感知的简易分词（只为本判据服务；引号内的空格不切）。 */
function wordsOf(segment: string): string[] {
  const out: string[] = [];
  const re = /"([^"]*)"|'([^']*)'|(\S+)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(segment)) !== null) out.push(m[1] ?? m[2] ?? m[3] ?? '');
  return out;
}

/** 从一段 shell 里定位 `git` 子命令及其参数（跳过 `-C`/`-c`/`--git-dir` 等全局选项）。 */
function gitSegmentOf(segment: string): GitSegment | null {
  const words = wordsOf(segment.trim());
  const gi = words.findIndex((w) => w === 'git' || /[\\/]git$/.test(w));
  if (gi < 0) return null;
  let i = gi + 1;
  while (i < words.length) {
    const w = words[i]!;
    if (w === '-C' || w === '-c' || w === '--git-dir' || w === '--work-tree' || w === '--namespace' || w === '--config-env') { i += 2; continue; }
    if (w.startsWith('-')) { i += 1; continue; }
    break;
  }
  const sub = words[i];
  if (!sub) return null;
  return { sub, args: words.slice(i + 1) };
}

/** 参数里是否有 `--`（路径限定提交的明确标记）。 */
function hasPathspecSeparator(args: readonly string[]): boolean {
  return args.some((a) => a === '--');
}

/** 是否带 `-a` / `--all` / `-am` 这类“全工作树”选项。 */
function hasBulkFlag(args: readonly string[]): boolean {
  return args.some((a) => {
    if (a === '--all') return true;
    if (!a.startsWith('-') || a.startsWith('--')) return false;
    // 短选项簇：-a / -am / -alm …（只认字母 a，不把 -m 的消息值算进来）
    return /^-[A-Za-z]+$/.test(a) && a.slice(1).includes('a');
  });
}

function refusal(kind: GitWriteRefusal['deny_kind'], error: string, hint: string): GitWriteRefusal {
  return { error, hint, deny_kind: kind };
}

/**
 * 判定一条 shell 命令里的 git 写操作是否被拒。
 * 多段命令逐段看（`&&`/`;`/`|` 由 `splitShellSegments` 切）；**任何一段**命中即整体拒。
 */
export function gitWriteRefusal(command: string, opts: GitWriteOptions): GitWriteRefusal | null {
  const policy = String(opts.commitPolicy ?? '').trim().toLowerCase();
  const forbidCommit = policy === 'parent' || policy === 'forbid';

  for (const segment of splitShellSegments(command)) {
    const git = gitSegmentOf(segment);
    if (!git) continue;
    if (git.sub !== 'commit') continue;

    if (git.args.includes('--amend')) {
      return refusal(
        'git_amend_forbidden',
        '禁止 git commit --amend：改写历史会动到并行任务的提交。请改用普通提交（路径限定）。',
        '用 `git commit -m "<说明>" -- <你的文件...>`；不要 --amend。',
      );
    }
    if (forbidCommit) {
      return refusal(
        'git_commit_forbidden',
        `本任务 commit_policy=${policy}：提交由父任务统一做，本任务不执行 git commit。`,
        '把改动留在地盘上，在 summary 里写明“文件已落盘，由父任务统一提交”。',
      );
    }
    if (!opts.isSubtask) continue; // root/父任务：保持既有裸提交路径
    if (hasBulkFlag(git.args)) {
      return refusal(
        'git_commit_bulk_forbidden',
        '子任务不得使用 git commit -a/--all：会把其他任务已暂存的文件一起提交。',
        '用路径限定：`git commit -m "<说明>" -- <你的文件...>`；新文件先 `git add -- <你的文件...>`。',
      );
    }
    if (!hasPathspecSeparator(git.args)) {
      return refusal(
        'git_commit_needs_pathspec',
        '子任务提交必须路径限定：裸 git commit 会带上其他任务已暂存的文件。',
        '分两条：`git add -- <你的文件...>`，再 `git commit -m "<说明>" -- <你的文件...>`。',
      );
    }
  }
  return null;
}
