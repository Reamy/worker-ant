/**
 * zx_20261213_2 B4（F8）：**同名里程碑重复提交**的软提示。
 *
 * 病根：S1 恢复后又以同名 message 补提交一次（1cbceecc + d53a3b2d），一条里程碑出现两笔同名提交。
 * 纪律：只提示、不硬拦——同名补提交有时是合法的；把「建议 amend / 换说明」直接说给执行体。
 * 只对 `git commit` 生效；读 HEAD 失败一律静默（提示不得影响命令本身）。
 */
import { execFileSync } from 'node:child_process';

export interface HeadInfo {
  hash: string;
  subject: string;
}

/** 粗略识别一条命令是否含 `git commit`（提示用，不承担权限判据）。 */
export function isGitCommitCommand(command: string): boolean {
  return /\bgit\b[^\n;&|]*\bcommit\b/.test(String(command ?? '')) && !/\bcommit-tree\b/.test(String(command ?? ''));
}

export function readHead(cwd: string): HeadInfo | null {
  try {
    const hash = execFileSync('git', ['-C', cwd, 'rev-parse', 'HEAD'], { encoding: 'utf-8' }).trim();
    const subject = execFileSync('git', ['-C', cwd, 'log', '-1', '--format=%s'], { encoding: 'utf-8' }).trim();
    return hash ? { hash, subject } : null;
  } catch { return null; }
}

/** 提交前后 HEAD 变了、但主题与上一笔相同且是 `zx_…` 里程碑提交 ⇒ 返回提示。 */
export function duplicateMilestoneCommitHint(before: HeadInfo | null, after: HeadInfo | null): string | null {
  if (!before || !after || before.hash === after.hash) return null;
  if (!/^zx_\d{8}/.test(after.subject)) return null;
  if (after.subject !== before.subject) return null;
  return `[提示] 本任务已有同名里程碑提交（${after.subject}）；如只是补充内容，建议用 git commit --amend；如确需新提交请换说明。`;
}
