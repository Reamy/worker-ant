/**
 * zx_20260920_1 M1（庄子·无用之用 / 金刚经·不住相）: 由 `agent-executor.ts` 的 `buildTools()`
 * **机械搬迁**而来——工具体**逐字节未改**，只把原来靠外层闭包取到的名字，改为从 `deps` 解构。
 * 搬迁纪律：**工具名 / 参数 schema / execute 行为 / 返回形状一律不动**；此处不新增、不删除任何工具。
 * 依赖面（6 项）由 `ToolDeps` 声明式给出，不再依赖隐式闭包。
 */
import type { ToolDeps } from './deps.js';
import path from 'node:path';
import { readBoolSetting, readBoolSettingDefaultOff } from '../settings-bool.js';
import { jsonSchema } from 'ai';
import { runShellCommand, truncationNote } from '../shell-exec.js';
import { resolveCommandTimeoutMs } from '../command-timeout.js';
// zx_20261125_2 B2「等」：长命令后台作业（start/wait/yield）+ 日志尾部。
import { startBackgroundCommand, waitBackgroundJob, getBackgroundJob, resolveBackgroundJobId, readBackgroundLogTail, backgroundLogPath, findLiveBackgroundJob } from '../background-jobs.js';
// zx_20261113_2 M3「通」：网络失败分类与「责任应用」提示（一处真源，零依赖）。
import { networkNoteFor } from '../network-diagnosis.js';

import { validateReadonlyBashCommand, sanitizeLoneSurrogates, searchPathForPattern, paginateReadFile, shellRejectPayload, shellRejectPayloadForChar, buildToolConstraintBrief, evaluateMultiSegment, SHELL_UNSUPPORTED_FORMS_HINT, SHELL_INTERPRETER_MESSAGE_BASE } from '../tool-guards.js';
// zx_20261223_2 B5（M-20）：命令写盘归因窗口——测试编排命令跳过；窗口前已存在的未跟踪文件快照排除。
import { isTestOrchestrationCommand, snapshotUntrackedFiles } from '../command-write-queue.js';
// zx_20261119_2 M6「序」：同仓全仓构建/清理的互斥锁（只锁会"翻锅"的命令）。
import { isRepoWideBuildCommand, buildLockRoot, acquireBuildLock, releaseBuildLock } from '../repo-build-lock.js';
// zx_20261029_3 M3：四个工具在**唯一执行口** `runShellCommand` 前后登记后台进程（账不是闸，失败不阻断）。
import { makeShellHooks, leftoverNote } from '../background-jobs.js';
// zx_20261105_1 M1：每次真正落到 shell 的动作（成功/失败/超时/被守卫拒绝）留一条运行证据。
//   只写旁路账，**不改**任何工具的参数 schema 与返回字符串。
import { recordRuntimeEvidence, evidenceIdOf } from '../runtime-evidence.js';
import { isGitCommitCommand, readHead, duplicateMilestoneCommitHint } from '../git-commit-hint.js';
// zx_20261124_3 批1「闸」：提交/推送前扫 staged diff / 待推送提交，命中明文凭据即拒（fail closed）。
import { secretGateForCommand } from '../secret-scan.js';
// zx_20261202_5 S1（A2）：git 写操作形状闸——子任务禁止裸 commit/-a，任何任务禁止 --amend。
import { gitWriteRefusal } from '../git-write-policy.js';
// zx_20261208_6 S3-5：退宿主桌面的命令不得由任务自己执行，交用户外部 Terminal。
import { externalActionRequired } from '../external-action.js';
// zx_20261204_9 S8「界」：任务级写作用域——先影子（scope_shadow）、用户显式开 `engine.task_scope_enforce` 后才拒。
import { parseTaskScope, isWriteShapedCommand, writeScopeKindOf } from '../task-scope.js';

export function shellTools(deps: ToolDeps) {
  const { ctx, db, taskId, projectId, workingDir, pauseForDecision, commandWriteQueue, requestBackgroundYield, permissionScope } = deps;
  // zx_20261218_3 S2（M-01）：**拒绝建议按任务写范围说话**——能取到权限边界就传给 `shellReject*`（可选参），
  //   取不到（permissionScope 缺省/未写）⇒ `parseTaskScope` 归 unrestricted ⇒ `read-write` ⇒ 文案与改造前一致。
  const shellWriteScope = writeScopeKindOf(parseTaskScope(permissionScope));
  // zx_20261210_1 S4（I9）：同一后台作业连续 wait 的计数。达到阈值自动让出本轮，
  //   不再“每 25 秒一轮模型调用”空转烧 token（真标本：一次回归等出 9.45M tokens）。
  const bgWaitCounts = new Map<string, number>();
  const BG_WAIT_AUTO_YIELD = 3;
  // zx_20261105_1 M6：拒绝原因与 `deny_kind` 一并落证据账（传入 payload 时自动取出，字符串照旧）。
  const noteDeny = (tool: string, command: string, reason: unknown): string | null => {
    const o = reason && typeof reason === 'object'
      ? reason as { error?: unknown; message?: unknown; deny_kind?: unknown }
      : null;
    const text = o ? String(o.error ?? o.message ?? '被拒绝') : String(reason ?? '被拒绝');
    const kind = o?.deny_kind == null ? undefined : String(o.deny_kind);
    const id = recordRuntimeEvidence(db, { taskId, tool, command, ok: false, denyReason: text, denyKind: kind });
    return id ? evidenceIdOf({ id }) : null;
  };
  const noteRun = (
    tool: string,
    command: string,
    r: { ok: boolean; exitCode: number | null; timedOut: boolean; stdout: string; stderr: string },
  ): string | null => {
    const id = recordRuntimeEvidence(db, {
      taskId, tool, command, ok: r.ok, exitCode: r.exitCode, timedOut: r.timedOut,
      outputTail: [r.stdout, r.stderr].filter(Boolean).join('\n'),
    });
    return id ? evidenceIdOf({ id }) : null;
  };
  /**
   * zx_20261202_5 S1（A2）：git 写操作形状闸——在执行任何 git 之前跑。
   * 只读 `wa_tasks` 两列；读不到按 root/无策略处理（不因读库抖动把 parent 的收口提交误拒）。
   */
  const gitWriteGuard = (tool: string, command: string): string | null => {
    let isSubtask = false;
    let commitPolicy = '';
    try {
      const row = db.prepare('SELECT parent_task_id, context_json FROM wa_tasks WHERE id = ?').get(taskId) as
        { parent_task_id?: string | null; context_json?: string | null } | undefined;
      isSubtask = !!String(row?.parent_task_id ?? '').trim();
      try {
        const c = JSON.parse(String(row?.context_json || '{}')) as { commit_policy?: unknown };
        commitPolicy = typeof c.commit_policy === 'string' ? c.commit_policy : '';
      } catch { /* 坏 ctx 按无策略 */ }
    } catch { /* 读不到按 root */ }
    const refusal = gitWriteRefusal(command, { isSubtask, commitPolicy });
    if (!refusal) return null;
    noteDeny(tool, command, refusal);
    return JSON.stringify(refusal);
  };
  /**
   * zx_20261204_9 S8「界」：任务级写作用域（shell 侧）。
   *
   * 只在任务 scope **显式受限**（read-only / plans-only）且命令**写形**时介入：
   *   · `engine.task_scope_enforce` 关（缺省）⇒ 记一条 `deny_kind=scope_shadow` 证据后**照常执行**；
   *   · 开 ⇒ 记 `deny_kind=scope` 证据并返回错误、**不执行**。
   * 只读命令（ls/grep/git status/test/pnpm test…）不命中 `isWriteShapedCommand`，零影响。
   */
  const taskScopeGuard = (tool: string, command: string): string | null => {
    const scope = parseTaskScope(permissionScope);
    if (scope.mode === 'unrestricted') return null;
    if (!isWriteShapedCommand(command)) return null;
    const label = scope.mode === 'read-only' ? '仅读' : '仅方案';
    if (readBoolSettingDefaultOff(db, 'engine.task_scope_enforce')) {
      const reason = `本任务权限边界为「${label}」，不允许执行写形命令：${command.slice(0, 200)}`;
      noteDeny(tool, command, { error: reason, deny_kind: 'scope' });
      return JSON.stringify({ error: reason, deny_kind: 'scope' });
    }
    // 影子期命令**确实执行成功**：`ok: true` 才不会把“合法跑过的命令”混进
    // `subagent-result` 的 `ok=0` 局限清单；`deny_kind=scope_shadow` 仍保留为“本会被拒”的观测信号。
    recordRuntimeEvidence(db, {
      taskId, tool, command, ok: true,
      denyReason: `任务写作用域影子：${label}任务的写形命令已执行（未拒绝）`,
      denyKind: 'scope_shadow',
    });
    return null;
  };
  return {
    execute_command: {
      description: '执行通用shell命令（超时默认30s，可用 `timeoutSeconds` 5–300；配额20次；**可 `cd`、可多步写操作**）。开启 `engine.shell_multi_segment` 时可用 `;`/`&&`/`||` 分段（**每一段都逐段检查**）；**不支持 `|` 管道与后台 `&`**——要管道请用 `bash` 工具；`2>/dev/null` 与 `2>&1` 可用（写文件仍用 `write_file`）。⚠ 工作目录**已经是本任务的项目目录**，一般**无需 `cd`**。提交类命令分两条单独执行：先 `git add -- <你的文件...>`，再 `git commit -m "<说明>" -- <你的文件...>`（不要用 `&&`/`;` 组合这两步）。`background=true` 时把命令交给后台并立即返回 jobId（用于长测试/长构建；用 `wait_background_job` 看结果，长作业用 `yield_to_background` 让出本轮；需先开 `engine.background_wait_on`）。 ' + SHELL_UNSUPPORTED_FORMS_HINT,
      parameters: jsonSchema({
        type: 'object' as const,
        properties: {
          command: { type: 'string', description: '要执行的命令' },
          background: { type: 'boolean', description: 'true = 起后台作业并立即返回 jobId（不等待）；缺省 false' },
          timeoutSeconds: { type: 'number', description: '本次最多跑几秒（5–300，缺省 30）；长测试/构建请用 background=true' },
        },
        required: ['command'],
      }),
      execute: async (args: { command: string; background?: boolean; timeoutSeconds?: number }) => {
        // 安全防护：破坏性命令 + shell 解释器直接执行拦截（对齐原版 bash 安全模型）
        // zx_20261208_6 S3-5：先拦"退宿主"——任务引擎在桌面内，退桌面会连任务一起终止。
        const selfHost = externalActionRequired(args.command);
        if (selfHost) {
          noteDeny('execute_command', args.command, { error: selfHost.message, deny_kind: 'self_host_termination' });
          return JSON.stringify({ error: selfHost.message, external_action_required: selfHost });
        }
        const DESTROY = ['rm -rf', 'mkfs', 'dd if=', 'chmod 777', ':(){', 'fork bomb'];
        if (DESTROY.some(p => args.command.includes(p))) {
          noteDeny('execute_command', args.command, { error: '破坏性命令被拦截，禁止执行', deny_kind: 'destructive' });
          return JSON.stringify({ error: '破坏性命令被拦截，禁止执行', deny_kind: 'destructive', hint: '临时文件请创建在 /tmp；沙箱不放行 rm，勿用 rm 清理仓库内临时件（收尾时写回执说明即可）。' });
        }
        // 沙箱意图分类：拦截 Destructive/SystemAdmin 命令（sandbox.ts）
        try {
          const { classifyBashCommand } = await import('../sandbox.js');
          const intent = classifyBashCommand(args.command);
          if (intent === 'Destructive') {
            noteDeny('execute_command', args.command, { error: '破坏性命令被沙箱拦截（rm/mkfs/dd 等）', deny_kind: 'destructive' });
            return JSON.stringify({ error: '破坏性命令被沙箱拦截（rm/mkfs/dd 等）', deny_kind: 'destructive', hint: '临时文件请创建在 /tmp；沙箱不放行 rm，勿用 rm 清理仓库内临时件（收尾时写回执说明即可）。' });
          }
          if (intent === 'SystemAdmin') {
            noteDeny('execute_command', args.command, '系统管理命令被沙箱拦截（sudo/apt/docker 等）');
            return JSON.stringify({ error: '系统管理命令被沙箱拦截（sudo/apt/docker 等）。请用 ask_user→run_privileged 请求批准。' });
          }
        } catch {}
        const cmdName = args.command.trim().split(/\s+/)[0]?.split('/').pop() || '';
        if (['sh', 'bash', 'zsh'].includes(cmdName)) {
          noteDeny('execute_command', args.command, '禁止直接执行 shell 解释器');
          return JSON.stringify({ requires_privilege: true, command: args.command, message: SHELL_INTERPRETER_MESSAGE_BASE });
        }
        // E2 (2026-09-03): 仅放行分组括号 ( )（find 分组/sed 片段等常用），其余分隔符/替换符仍拦截。
        // zx_20260915 M5/P0-7：裸正则删去，改由真源判定（两处**调用**、一处**实现**）；
        // 命中时回的是「指名被拒字符 + 给正解」的如实文案，**不再把语法问题说成权限问题**
        // （旧文案建议 `run_privileged`，把只读命令推向审批通道）。回退开关 `engine.shell_advice_honest`。
        // zx_20261029_3 M5：开关开 ⇒ 逐段判定（语法与权限分开看）；关 ⇒ 逐字回字符层的旧行为。
        //   整串原检查（上面 DESTROY / 整串 classify / 解释器首 token）仍先跑；本层是**加一道**。
        if (readBoolSetting(db, 'engine.shell_multi_segment')) {
          const mv = evaluateMultiSegment(args.command, 'execute_command', workingDir, { writeScope: shellWriteScope });
          if (!mv.ok) {
            noteDeny('execute_command', args.command, mv.payload);
            return JSON.stringify(mv.payload);
          }
        } else {
          const cmdReject = shellRejectPayload(args.command, 'execute_command', workingDir, readBoolSetting(db, 'engine.shell_advice_honest'), { writeScope: shellWriteScope });
          if (cmdReject) {
            noteDeny('execute_command', args.command, cmdReject);
            return JSON.stringify(cmdReject);
          }
        }
        // zx_20261202_5 S1（A2）：先判 git 写形状（amend/子任务裸 commit/-a），再走密钥闸。
        const gitBlocked = gitWriteGuard('execute_command', args.command);
        if (gitBlocked) return gitBlocked;
        // zx_20261124_3 批1「闸」：`git commit`/`git push` 执行前扫 staged diff / 待推送提交。
        //   只拦会改变世界的动作；读不到 diff 时 fail closed（宁可不提交，也不把口令带出去）。
        const secretGate = secretGateForCommand(args.command, workingDir);
        if (secretGate.blocked) {
          noteDeny('execute_command', args.command, secretGate.payload ?? { error: '提交/推送被密钥闸拦截', deny_kind: 'secret_in_commit' });
          return JSON.stringify(secretGate.payload ?? { error: '提交/推送被密钥闸拦截', deny_kind: 'secret_in_commit' });
        }
        // zx_20261204_9 S8「界」：任务写作用域先于构建锁/真执行（影子期只记不拒）。
        const scopeBlocked = taskScopeGuard('execute_command', args.command);
        if (scopeBlocked) return scopeBlocked;
        // zx_20261119_2 M6「序」：全仓构建/清理加**同仓构建锁**——有主即拒（给出路），过期自愈，只删自己那把。
        let buildLock: { repoRoot: string; lockPath: string } | null = null;
        if (readBoolSetting(db, 'engine.repo_build_lock') && isRepoWideBuildCommand(args.command)) {
          const repoRoot = buildLockRoot(workingDir, args.command);
          const got = acquireBuildLock({ repoRoot, taskId, command: args.command });
          if (!got.ok) {
            const h = got.holder;
            noteDeny('execute_command', args.command, { error: '同仓构建被占用', deny_kind: 'build_locked' });
            return JSON.stringify({
              error: `同仓构建进行中（任务 ${h.taskId.slice(0, 8)}，命令：${h.command.slice(0, 80)}，自 ${h.acquiredAt}）。请等其完成，或用 \`git worktree\` 建隔离副本后再构建。`,
              deny_kind: 'build_locked',
              holder: { taskId: h.taskId, command: h.command, acquiredAt: h.acquiredAt, expiresAt: h.expiresAt },
            });
          }
          buildLock = { repoRoot, lockPath: got.lockPath };
        }
        const releaseIfHeld = (): void => {
          if (!buildLock) return;
          releaseBuildLock({ repoRoot: buildLock.repoRoot, taskId, lockPath: buildLock.lockPath });
          buildLock = null;
        };
        // zx_20261125_2 B2「等」：长命令交后台——**复用上面全部安全守卫**，不另开一条无闸通道。
        //   `background=true` 时立即返回 jobId；后台作业由 `wa_background_jobs` 记账，退出时 settle。
        //   命令写文件不进入本 run 的 `commandWriteQueue`（后台作业跨 run）——产出仍用 write_file/register。
        if (args.background === true) {
          if (!readBoolSettingDefaultOff(db, 'engine.background_wait_on')) {
            releaseIfHeld();
            noteDeny('execute_command', args.command, { error: '后台作业未启用：请在 设置 → 高级开关 开启 engine.background_wait_on', deny_kind: 'background_disabled' });
            return JSON.stringify({ error: '后台作业未启用（engine.background_wait_on=false）', deny_kind: 'background_disabled' });
          }
          // zx_20261213_1 F29：同一任务+命令已在跑/leftover ⇒ 复用，不并发起第二份。
          const liveJob = findLiveBackgroundJob(db, taskId, args.command);
          if (liveJob) {
            releaseIfHeld();
            return JSON.stringify({
              ok: true, background: true, jobId: liveJob.id, deduped: true, logPath: liveJob.log_path,
              note: '同一命令已在后台运行：复用该作业，不重复启动。用 wait_background_job 查看结果。',
            });
          }
          const started = startBackgroundCommand(db, {
            projectId, taskId, tool: 'execute_command', command: args.command, cwd: workingDir,
            dataDir: ctx.dataDir, onSettle: releaseIfHeld,
          });
          if (!started.ok) {
            releaseIfHeld();
            return JSON.stringify({ error: started.error, deny_kind: 'background_start_failed' });
          }
          return JSON.stringify({
            ok: true, background: true, jobId: started.jobId, pid: started.pid, logPath: started.logPath,
            note: '后台作业已启动。用 wait_background_job 查看结果；长作业用 yield_to_background 让出本轮（作业退出后自动恢复）。作业退出后 wait 会返回可引用的 run:<id>。',
          });
        }
        // zx_20260917 M4·§6.1-3: 子进程落盘**零登记**是判卷盲的第二个来源。基准时刻取在命令**启动前**，
        // 命令返回后按它盘点——归因窗口＝该条命令自身（不是"最近 N 分钟"，§6.1-3 红线）。
        // zx_20261223_2 B5（M-20）：测试编排命令（rr:all）不开归因窗口；其余命令启动前快照既有未跟踪文件，
        // 窗口内只归因新出现文件与 tracked 文件（外部并发编辑不再被算成任务自有）。
        const skipWriteAttribution = isTestOrchestrationCommand(args.command);
        const preExistingUntracked = skipWriteAttribution ? [] : snapshotUntrackedFiles(workingDir);
        const writeBaselineMs = Date.now();
        // zx_20260916_2 M1: 改走异步外壳——命令跑多久不再等于事件循环被占多久
        // zx_20261213_2 B4（F8）：提交前后 HEAD 对照，给同名里程碑补提交一句软提示。
        const commitHeadBefore = isGitCommitCommand(args.command) ? readHead(workingDir) : null;
        const tracked = makeShellHooks(db, { projectId, taskId, tool: 'execute_command', command: args.command, cwd: workingDir });
        const timeoutMs = resolveCommandTimeoutMs(args.timeoutSeconds);
        const r = await (async () => {
          try { return await runShellCommand(args.command, { cwd: workingDir, timeoutMs, maxBuffer: 1024 * 1024, ...tracked.hooks }); }
          finally { releaseIfHeld(); }
        })();
        const runRef = noteRun('execute_command', args.command, r);
        // zx_20261109_1 B2：只记窗口（同步 O(1)）；盘点与补登记合并到 run 结束前一次（见 `command-write-queue.ts`）。
        if (!skipWriteAttribution) {
          commandWriteQueue.enqueue({ projectId, taskId, workingDir, sinceMs: writeBaselineMs, via: 'execute_command', preExistingUntracked });
        }
        if (!r.ok) {
          const netHint = networkNoteFor(r);
          // zx_20261127_2 B3：超时回执点名后台出口（不自动升级，只把下一手说清）。
          const longCommandHint = r.timedOut
            ? `命令超过 ${Math.round(timeoutMs / 1000)}s 被中止。长测试/构建请用 execute_command({command, background:true})，再用 wait_background_job 取 run:<id>。`
            : undefined;
          return JSON.stringify({ error: r.error, stdout: r.stdout.slice(0, 5000), stderr: r.stderr.slice(0, 5000), ...(netHint ? { network_hint: netHint } : {}), ...(longCommandHint ? { long_command_hint: longCommandHint } : {}), ...(runRef ? { run_id: runRef } : {}) });
        }
        const dupCommitHint = commitHeadBefore ? duplicateMilestoneCommitHint(commitHeadBefore, readHead(workingDir)) : null;
        return r.stdout.slice(0, 10000) + truncationNote(r) + leftoverNote(db, tracked.jobId) + (runRef ? `\n[${runRef}]` : '') + (dupCommitHint ? `\n${dupCommitHint}` : '');
      },
    },
    wait_background_job: {
      description: '等待一个后台作业到终态（最多 25s）。running / leftover（命令已返回但进程组仍活）返回 waiting=true + 末尾输出；exited/stopped 返回 exit_code 与 output_tail。长作业请反复 wait 或 yield_to_background，不要 finalize。',
      parameters: jsonSchema({
        type: 'object' as const,
        properties: {
          jobId: { type: 'string', description: 'execute_command(background:true) 返回的 jobId' },
          timeoutSeconds: { type: 'number', description: '本次最多等几秒（1–25，缺省 25）' },
        },
        required: ['jobId'],
      }),
      execute: async (args: { jobId: string; timeoutSeconds?: number }) => {
        const resolved = resolveBackgroundJobId(db, args.jobId);
        if ('error' in resolved) {
          if (resolved.error === 'ambiguous') {
            return JSON.stringify({ error: `后台作业 ID 前缀不唯一：${args.jobId}`, candidates: resolved.candidates });
          }
          return JSON.stringify({ error: `未找到后台作业：${args.jobId}` });
        }
        const row = getBackgroundJob(db, resolved.id);
        if (!row) return JSON.stringify({ error: `未找到后台作业：${args.jobId}` });
        if (row.task_id !== taskId) return JSON.stringify({ error: '该后台作业不属于当前任务' });
        const timeoutSeconds = Math.max(1, Math.min(25, Math.floor(Number(args.timeoutSeconds) || 25)));
        const after = await waitBackgroundJob(db, resolved.id, timeoutSeconds * 1000, { waitGroupExit: true });
        if (!after) return JSON.stringify({ error: `未找到后台作业：${args.jobId}` });
        const logPath = backgroundLogPath(ctx.dataDir, taskId, resolved.id);
        const outputTail = readBackgroundLogTail(logPath);
        if (after.status === 'running' || after.status === 'leftover') {
          // zx_20261210_1 S4（I9）：连续等待达阈值 ⇒ **自动让出本轮**（写 background_wait + 暂停），
          //   由调度器在作业退出后自动恢复；不再让 agent 每 25s 起一轮模型调用空转。
          const n = (bgWaitCounts.get(after.id) ?? 0) + 1;
          bgWaitCounts.set(after.id, n);
          if (n >= BG_WAIT_AUTO_YIELD && requestBackgroundYield) {
            try {
              const latest = db.prepare('SELECT context_json FROM wa_tasks WHERE id = ?').get(taskId) as { context_json?: string } | undefined;
              const c = JSON.parse(latest?.context_json || '{}') as Record<string, unknown>;
              c.background_wait = { jobId: after.id, label: `连续 ${n} 次等待后自动让出`, startedAt: new Date().toISOString() };
              db.prepare('UPDATE wa_tasks SET context_json = ?, updated_at = datetime(\'now\') WHERE id = ?').run(JSON.stringify(c), taskId);
              bgWaitCounts.delete(after.id);
              requestBackgroundYield(after.id, `连续 ${n} 次等待后自动让出`);
              return JSON.stringify({
                ok: true, jobId: after.id, status: after.status, waiting: true, yielded: true, outputTail, logPath, run_id: null,
                hint: `已连续等待 ${n} 次，本轮已自动让出；作业退出后由调度自动恢复（不再消耗模型轮次）。`,
              });
            } catch { /* 让出失败则退回普通等待，不阻断 */ }
          }
          // zx_20261208_6 S3-1：leftover 不是终态——命令已返回、进程组仍活。继续 wait（每轮保持活动）
          //   或 yield_to_background；绝不据此 finalize（收口闸仍以 blockingBackgroundJobs 为准）。
          return JSON.stringify({
            ok: true, jobId: after.id, status: after.status, waiting: true, outputTail, logPath,
            run_id: null,
            hint: after.status === 'leftover'
              ? '命令已返回但进程组仍活：继续 wait（或 yield_to_background 让出本轮）；作业真正退出前不要 finalize。'
              : '仍在跑：可再等一轮，或调用 yield_to_background 让出本轮（作业退出后自动恢复）。',
          });
        }
        bgWaitCounts.delete(after.id);
        return JSON.stringify({
          ok: after.status === 'exited' && after.exit_code === 0,
          jobId: after.id, status: after.status, exitCode: after.exit_code, waiting: false,
          outputTail, logPath,
          // zx_20261127_2 B1：后台作业到终态时已写入运行证据；这里交出可直接放进 evidence_refs 的 `run:<id>`。
          run_id: after.run_id ? evidenceIdOf({ id: after.run_id }) : null,
          hint: '已到终态：按 outputTail 继续；失败则如实报告。可将 run_id 放进 finalize_task 的 evidence_refs。',
        });
      },
    },
    yield_to_background: {
      description: '让出本轮，等后台作业退出后自动恢复。只能对仍在 running 的 jobId 使用；执行器会暂停本轮并在作业退出后自动 resume。',
      parameters: jsonSchema({
        type: 'object' as const,
        properties: {
          jobId: { type: 'string', description: '仍在 running 的后台作业 id' },
          label: { type: 'string', description: '可选：人读标签（命令摘要）' },
        },
        required: ['jobId'],
      }),
      execute: async (args: { jobId: string; label?: string }) => {
        const resolved = resolveBackgroundJobId(db, args.jobId);
        if ('error' in resolved) {
          if (resolved.error === 'ambiguous') {
            return JSON.stringify({ error: `后台作业 ID 前缀不唯一：${args.jobId}`, candidates: resolved.candidates });
          }
          return JSON.stringify({ error: `未找到后台作业：${args.jobId}` });
        }
        const row = getBackgroundJob(db, resolved.id);
        if (!row) return JSON.stringify({ error: `未找到后台作业：${args.jobId}` });
        if (row.task_id !== taskId) return JSON.stringify({ error: '该后台作业不属于当前任务' });
        // zx_20261210_1 S4（I9）：`leftover`（命令已返回、进程组仍活）同样允许让出——
        //   调度器会在进程组真正退出后自动恢复；旧实现只认 running，逼 agent 反复 wait 空转。
        if (row.status !== 'running' && row.status !== 'leftover') {
          return JSON.stringify({ error: `作业状态为 ${row.status}，无需让出；请用 wait_background_job 读取结果`, status: row.status });
        }
        if (!requestBackgroundYield) return JSON.stringify({ error: '当前环境不支持让出后台作业' });
        try {
          const latest = db.prepare('SELECT context_json FROM wa_tasks WHERE id = ?').get(taskId) as { context_json?: string } | undefined;
          const c = JSON.parse(latest?.context_json || '{}') as Record<string, unknown>;
          c.background_wait = { jobId: resolved.id, label: args.label || '', startedAt: new Date().toISOString() };
          db.prepare("UPDATE wa_tasks SET context_json = ?, updated_at = datetime('now') WHERE id = ?").run(JSON.stringify(c), taskId);
        } catch (e) {
          return JSON.stringify({ error: `记录等待状态失败：${(e as Error).message}` });
        }
        bgWaitCounts.delete(resolved.id);
        requestBackgroundYield(resolved.id, args.label);
        return JSON.stringify({ ok: true, yielded: true, jobId: resolved.id });
      },
    },
    bash: {
      description: '执行**只读**白名单命令（cat/head/tail/wc/ls/find/tree/pwd/grep/awk/sed/sort/uniq/diff/git/python3/node/cut/ps…）。**支持 `|` 管道**；开关 `engine.shell_multi_segment` 开启时**支持只读多段** `;`/`&&`/`||`（每段都按同一白名单逐段检查；以 `cd <当前工作目录>` 开头的等价前缀会被安全剥离，异目录 `cd` 仍拒）。**不支持**单段内 `&`/`cd`/重定向/命令替换。写文件用 write_file，特权命令用 ask_user→run_privileged。 ' + SHELL_UNSUPPORTED_FORMS_HINT,
      parameters: jsonSchema({
        type: 'object' as const,
        properties: { command: { type: 'string', description: '只读命令' } },
        required: ['command'],
      }),
      execute: async (args: { command: string }) => {
        const command = args.command.trim();
        // zx_20261208_6 S3-5：同 execute_command——退宿主命令交用户外部执行。
        const selfHost = externalActionRequired(command);
        if (selfHost) {
          noteDeny('bash', command, { error: selfHost.message, deny_kind: 'self_host_termination' });
          return JSON.stringify({ error: selfHost.message, external_action_required: selfHost });
        }
        // E2 (2026-09-03) 语义模式白名单；zx_20260911_3 M3-4 切分改引号感知（`|` 在 shell 是管道、在 regex 是交替，
        // 此前 split('|') 把 `grep -n "a\|b" f` 切成碎片 → 段首 token 不在白名单 → 只读命令被误拒）。
        // zx_20261119_2 M5：与 `execute_command` 的多段开关同一把尺——开则只读多段放行，关则旧行为。
        const verdict = validateReadonlyBashCommand(command, { allowMultiSegment: readBoolSetting(db, 'engine.shell_multi_segment'), workingDir });
        if (!verdict.ok) {
          // zx_20260915 M5/P0-7：**只**接管字符级那一支——`char` 是 `validateReadonlyBashCommand` 落下的界桩，
          // 有它才换文案；其余七支（破坏性/解释器/$()/sed -i/find -exec/重定向/白名单）原样返回（§7.3 红线）。
          const rejChar = (verdict.payload as { char?: string }).char;
          noteDeny('bash', command, verdict.payload);
          if (rejChar && readBoolSetting(db, 'engine.shell_advice_honest')) {
            return JSON.stringify({ ...verdict.payload, ...shellRejectPayloadForChar(rejChar, 'bash', workingDir, { writeScope: shellWriteScope }) });
          }
          return JSON.stringify(verdict.payload);
        }
        // zx_20261202_5 S1（A2）：先判 git 写形状（amend/子任务裸 commit/-a），再走密钥闸。
        const bashGitBlocked = gitWriteGuard('bash', command);
        if (bashGitBlocked) return bashGitBlocked;
        // zx_20261124_3 批1「闸」：白名单里 `git` 可执行，`bash` 同样可能是提交/推送入口。
        const bashSecretGate = secretGateForCommand(command, workingDir);
        if (bashSecretGate.blocked) {
          noteDeny('bash', command, bashSecretGate.payload ?? { error: '提交/推送被密钥闸拦截', deny_kind: 'secret_in_commit' });
          return JSON.stringify(bashSecretGate.payload ?? { error: '提交/推送被密钥闸拦截', deny_kind: 'secret_in_commit' });
        }
        // zx_20261204_9 S8「界」：bash 白名单本身已挡掉多数写形命令；此处只做同一把尺的兜底。
        const bashScopeBlocked = taskScopeGuard('bash', command);
        if (bashScopeBlocked) return bashScopeBlocked;
        const tracked = makeShellHooks(db, { projectId, taskId, tool: 'bash', command, cwd: workingDir });
        const r = await runShellCommand(command, { cwd: workingDir, timeoutMs: 30_000, maxBuffer: 1024 * 1024, ...tracked.hooks });
        const runRef = noteRun('bash', command, r);
        if (!r.ok) {
          const netHint = networkNoteFor(r);
          return JSON.stringify({ error: r.error, stdout: r.stdout.slice(0, 3000), stderr: r.stderr.slice(0, 3000), ...(netHint ? { network_hint: netHint } : {}), ...(runRef ? { run_id: runRef } : {}) });
        }
        return r.stdout.slice(0, 10000) + truncationNote(r) + leftoverNote(db, tracked.jobId) + (runRef ? `\n[${runRef}]` : '');
      },
    },
    git_clone: {
      description: '克隆git仓库到项目工作目录。',
      parameters: jsonSchema({
        type: 'object' as const,
        properties: {
          repoUrl: { type: 'string', description: '仓库URL' },
          targetDir: { type: 'string', description: '目标目录名（可选）' },
        },
        required: ['repoUrl'],
      }),
      execute: async (args: { repoUrl: string; targetDir?: string }) => {
        if (!/^(https?|git):\/\/.+/.test(args.repoUrl) || /[;&|`$(){}\n]/.test(args.repoUrl)) {
          noteDeny('git_clone', args.repoUrl, 'URL不合法');
          return JSON.stringify({ error: 'URL不合法' });
        }
        const repoName = args.repoUrl.split('/').pop()?.replace('.git', '') || 'repo';
        const targetPath = path.join(workingDir, args.targetDir || repoName);
        if (!path.resolve(targetPath).startsWith(path.resolve(workingDir))) {
          noteDeny('git_clone', args.repoUrl, '路径越界');
          return JSON.stringify({ error: '路径越界' });
        }
        const cloneCmd = `git clone --depth 1 ${args.repoUrl} ${targetPath}`;
        const tracked = makeShellHooks(db, { projectId, taskId, tool: 'git_clone', command: cloneCmd, cwd: workingDir });
        const r = await runShellCommand(cloneCmd, { cwd: workingDir, timeoutMs: 60_000, maxBuffer: 1024 * 1024, ...tracked.hooks });
        noteRun('git_clone', cloneCmd, r);
        if (!r.ok) return JSON.stringify({ error: `clone失败: ${(r.error || '').slice(0, 200)}` });
        return JSON.stringify({ repoUrl: args.repoUrl, targetPath, status: 'cloned' });
      },
    },
    run_privileged: {
      description: '在用户批准后执行需要特权的命令。仅在 ask_user 获得确认后调用。',
      parameters: jsonSchema({
        type: 'object' as const,
        properties: {
          command: { type: 'string', description: '要执行的命令' },
          reason: { type: 'string', description: '执行原因说明' },
        },
        required: ['command'],
      }),
      execute: async (args: { command: string; reason?: string }) => {
        // 破坏性命令拦截
        const DESTROY = ['rm -rf', 'mkfs', 'dd if=', 'chmod 777'];
        if (DESTROY.some(p => args.command.includes(p))) {
          noteDeny('run_privileged', args.command, { error: '破坏性命令被拦截', deny_kind: 'destructive' });
          return JSON.stringify({ error: '破坏性命令被拦截', deny_kind: 'destructive' });
        }
        // 危险删除路径检测（rm -r / 、rm -rf ~ 等，字面 DESTROY 匹配会漏掉不含 -f 的 rm）
        try {
          const { isDangerousRemovalPath } = await import('../sandbox.js');
          const rmMatch = args.command.match(/\brm(?:dir)?\s+(?:-[a-zA-Z]+\s+)*['"]?([^'";|&>\s]+)/);
          if (rmMatch && isDangerousRemovalPath(rmMatch[1])) {
            noteDeny('run_privileged', args.command, { error: `危险删除路径被拦截: ${rmMatch[1]}`, deny_kind: 'destructive' });
            return JSON.stringify({ error: `危险删除路径被拦截: ${rmMatch[1]}`, deny_kind: 'destructive' });
          }
        } catch {}
        // 沙箱意图分类：破坏性命令不可批准（isPrivilegeRequestable）
        try {
          const { classifyBashCommand, isPrivilegeRequestable } = await import('../sandbox.js');
          const intent = classifyBashCommand(args.command);
          if (!isPrivilegeRequestable(intent, args.command)) {
            noteDeny('run_privileged', args.command, { error: '该命令不可通过特权执行（破坏性命令）', deny_kind: 'destructive' });
            return JSON.stringify({ error: '该命令不可通过特权执行（破坏性命令）。', deny_kind: 'destructive' });
          }
        } catch {}
        // zx_20261202_5 S1（A2）：特权通道同样先判 git 写形状。
        const privGitBlocked = gitWriteGuard('run_privileged', args.command);
        if (privGitBlocked) return privGitBlocked;
        // zx_20261124_3 批1「闸」：特权通道也不给提交/推送留旁路——密钥闸在用户审批之前跑。
        const privSecretGate = secretGateForCommand(args.command, workingDir);
        if (privSecretGate.blocked) {
          noteDeny('run_privileged', args.command, privSecretGate.payload ?? { error: '提交/推送被密钥闸拦截', deny_kind: 'secret_in_commit' });
          return JSON.stringify(privSecretGate.payload ?? { error: '提交/推送被密钥闸拦截', deny_kind: 'secret_in_commit' });
        }
        // 持久化权限：命令指纹（前2 token，如 "pip install"）已批准则自动放行，跳过重复询问
        const fingerprint = args.command.trim().split(/\s+/).slice(0, 2).join(' ');
        const alreadyApproved = (() => {
          try {
            return !!db.prepare("SELECT 1 FROM wa_approvals WHERE project_id = ? AND kind = 'command' AND command_fingerprint = ?").get(projectId, fingerprint);
          } catch { return false; }
        })();
        if (!alreadyApproved) {
          // Phase 2: 实时暂停等待用户决策（替代「最近10条对话含"是"」文本匹配）；拒绝追踪移至 task:respond 处理
          try {
            const taskCtx = JSON.parse((db.prepare('SELECT context_json FROM wa_tasks WHERE id = ?').get(taskId) as { context_json: string } | undefined)?.context_json || '{}') as Record<string, unknown>;
            taskCtx.pending_approval = { type: 'privilege', command: args.command, fingerprint };
            db.prepare('UPDATE wa_tasks SET context_json = ? WHERE id = ?').run(JSON.stringify(taskCtx), taskId);
          } catch { /* 记录待审批失败不阻断暂停 */ }
          return pauseForDecision('privilege_approval', `是否批准执行特权命令「${args.command.slice(0, 120)}」？`, null, { command: args.command, reason: args.reason ?? '' });
        }
        // 特权命令（用户已批准）执行：不做文件写隔离——pip/git/npm 需写工作目录外(site-packages/克隆目标)。
        // 破坏性/危险删除已在前置步骤拦截，进程隔离沙箱对特权命令不适用。
        // zx_20260917 M4·§6.1-3: 同 `execute_command`——本工具是最能写的一个（pip/git/npm），
        // 而它此前**零登记**。边界如实：写到**工作目录外**的（site-packages 等）本函数看不见（§6.0bis-d）。
        const skipWriteAttribution = isTestOrchestrationCommand(args.command);
        const preExistingUntracked = skipWriteAttribution ? [] : snapshotUntrackedFiles(workingDir);
        const writeBaselineMs = Date.now();
        // zx_20261029_3 M3：`run_privileged` 是最能起常驻服务的一路（`npm run dev &` 之类——
        //   shell 秒退、进程组由孙进程持有），同样登记；回话里如实补一句"可在活动页查看/停止"。
        const tracked = makeShellHooks(db, { projectId, taskId, tool: 'run_privileged', command: args.command, cwd: workingDir });
        const r = await runShellCommand(args.command, { cwd: workingDir, timeoutMs: 60_000, maxBuffer: 2 * 1024 * 1024, ...tracked.hooks });
        const runRef = noteRun('run_privileged', args.command, r);
        // zx_20261109_1 B2：同 `execute_command`——只记窗口，盘点合并到 run 结束前一次。
        if (!skipWriteAttribution) {
          commandWriteQueue.enqueue({ projectId, taskId, workingDir, sinceMs: writeBaselineMs, via: 'run_privileged', preExistingUntracked });
        }
        if (!r.ok) {
          const netHint = networkNoteFor(r);
          return JSON.stringify({ error: r.error, stdout: r.stdout.slice(0, 5000), stderr: r.stderr.slice(0, 5000), ...(netHint ? { network_hint: netHint } : {}), ...(runRef ? { run_id: runRef } : {}) });
        }
        return r.stdout.slice(0, 10000) + truncationNote(r) + leftoverNote(db, tracked.jobId) + (runRef ? `\n[${runRef}]` : '');
      },
    },
  };
}
