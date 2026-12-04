/**
 * zx_20261124_3「界·证·闸」受控复跑。
 *
 * 分组（按方案 §5；本文件先落批1 A/I，其余组随批次追加）：
 *   A「闸」密钥扫描：正/负标本、redaction、临时 git 仓库 staged diff、resolveGitCwd、fail closed。
 *   I「线」接线在册：shell 三个出口都调 secretGateForCommand；finalize 调 scanForSecrets。
 *   K「钉」build 轮次由 checkBuildPins 派生核对（P1–P6）。
 *
 * 纪律：直引生产函数；两侧标本同试；断言文案不含失败字形；不写「只为下一轮」的字面量。
 *   ⚠ 本文件**不得**出现可被 scanForSecrets 命中的字面量口令——测试串一律运行时拼接，
 *   否则提交本文件会被自己的密钥闸拦住（这也是闸生效的正面证据）。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import { checkBuildPins, stripKeepingLines } from './lib/rr-pins.js';
import {
  gitCommitIncludesUnstaged,
  isGitCommitCommand,
  isGitPushCommand,
  redactSecret,
  resolveGitCwd,
  scanFilesForSecrets,
  scanForSecrets,
  scanGitCommit,
  secretGateForCommand,
} from '../apps/worker-ant-desktop/src/main/core/secret-scan.js';
import { shellTools } from '../apps/worker-ant-desktop/src/main/core/tools/shell.js';
import {
  acceptanceOf,
  classifyVerificationIssue,
  createVerificationFixTask,
  matchesWaivedCriterion,
  rewriteSnapshotExpectation,
  waivedCriteriaOf,
} from '../apps/worker-ant-desktop/src/main/core/verification-issues.js';
import { planOnlyScope } from '../apps/worker-ant-desktop/src/main/core/plan-scope.js';
import { isUnmetCompleted, unmetCompletedChildren } from '../apps/worker-ant-desktop/src/main/core/children-gate.js';
import { blockUnmetChildrenCompletion } from '../apps/worker-ant-desktop/src/main/core/unmet-children-gate.js';
import {
  inFlightSiblingIds,
  sameDecompositionBatch,
  SAME_DECOMPOSITION_BATCH_WINDOW_SECONDS,
} from '../apps/worker-ant-desktop/src/main/core/task-siblings.js';
import {
  rejectedCharKind,
  shellRejectAdvice,
  validateReadonlyBashCommand,
} from '../apps/worker-ant-desktop/src/main/core/tool-guards.js';
import { resolveExplorationQuota } from '../apps/worker-ant-desktop/src/main/core/step-budget.js';
import { availableToolNames } from '../apps/worker-ant-desktop/src/main/core/task-archetype.js';
import {
  blockNoOutputCompletion,
  countSuccessfulRuntimeEvidence,
  readonlyEvidence,
} from '../apps/worker-ant-desktop/src/main/core/agent-executor.js';
import { parseWaiverReply, waiverCriteriaForReply } from '../apps/worker-ant-desktop/src/main/core/acceptance-waiver.js';
import { resolveReplyWaiver, writeAcceptanceWaiver } from '../apps/worker-ant-desktop/src/main/ipc/project.ipc.js';
import {
  deliverableTypeForPath,
  snapshotForVersion,
  VERSION_SNAPSHOT_LIMIT,
} from '../apps/worker-ant-desktop/src/main/core/deliverable-types.js';
import {
  captureGitState,
  compareSnapshots,
  parseGitStatusPorcelainZ,
  TRUNCATION_ISSUE_PREFIX,
} from '../apps/worker-ant-desktop/src/main/core/world-snapshot.js';

let pass = 0;
let fail = 0;
function ok(cond: boolean, label: string, detail?: string): void {
  if (cond) { pass++; console.log(`  ok ${label}${detail ? ` — ${detail}` : ''}`); }
  else { fail++; console.error(`  FAIL ${label}${detail ? ` — ${detail}` : ''}`); }
}
function eq(actual: unknown, expect: unknown, label: string): void {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expect);
  ok(a === e, label, `${a} vs ${e}`);
}

const root = path.join(__dirname, '..');
const SELF = path.basename(__filename).replace(/\.ts$/, '');
/** 运行时拼接，避免提交本文件时被自己的密钥闸命中。 */
const FAKE_PWD = ['Abc', '123', '45'].join('');
const FAKE_ARG = '-p' + FAKE_PWD;
const FAKE_KEY_WORD = ['pass', 'word'].join('');
const FAKE_KEY_LINE = FAKE_KEY_WORD + ': ' + JSON.stringify(['Hunter', '2!'].join(''));
const FAKE_AWS = 'AKIA' + '1234567890ABCDEF';
const FAKE_SK = 'sk-' + 'Abcdefghijklmnopqrstuvwx';
const FAKE_PEM = '-----BEGIN ' + 'PRIVATE KEY-----';

function tmpDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}
function git(cwd: string, args: string[]): void {
  execFileSync('git', ['-C', cwd, ...args], { stdio: 'ignore' });
}

/* ── A「闸」 ─────────────────────────────────────────────────────────────── */

async function sectionA(): Promise<void> {
  console.log('\n【A】密钥扫描与提交/推送闸');

  const hits = scanForSecrets([FAKE_ARG, FAKE_KEY_LINE, FAKE_AWS, FAKE_SK, FAKE_PEM].join('\n'));
  ok(hits.some((h) => h.kind === 'password_arg'), 'A1 命令行口令命中');
  ok(hits.some((h) => h.kind === 'password_key'), 'A2 key=value 口令命中');
  ok(hits.some((h) => h.kind === 'cloud_key'), 'A3 云 Key 命中');
  ok(hits.some((h) => h.kind === 'private_key'), 'A4 私钥头命中');
  ok(hits.every((h) => !h.redacted.includes(FAKE_PWD)), 'A5 redaction 不含完整口令');
  eq(redactSecret('Abcdefgh'), 'Ab***gh', 'A6 redaction 形状前2+后2');

  const negatives = [
    '-P3306',
    '-p***',
    '-partition',
    FAKE_KEY_WORD + ': ' + JSON.stringify(''),
    'git log --oneline -5',
    'AKIA',
    'sk-short',
  ].join('\n');
  eq(scanForSecrets(negatives), [], 'A7 负标本零命中');

  // 临时 git 仓库：staged diff 正/负
  const repo = tmpDir('wa-rr-secret-repo-');
  git(repo, ['init', '-q']);
  const cfg = path.join(repo, 'probe.py');
  fs.writeFileSync(cfg, `cmd = [mysql, '${FAKE_ARG}']\n`, 'utf-8');
  git(repo, ['add', 'probe.py']);
  const dirty = scanGitCommit(repo);
  ok(dirty.ok && dirty.hits.length > 0, 'A8 staged diff 命中', dirty.ok ? `${dirty.hits.length} 条` : dirty.error);
  ok(dirty.ok && dirty.hits.every((h) => h.file === 'probe.py'), 'A9 命中文件为 probe.py');
  fs.writeFileSync(cfg, `cmd = [mysql, '-p' + os.environ['WA_DEV_DB_PASSWORD']]\n`, 'utf-8');
  git(repo, ['add', 'probe.py']);
  const clean = scanGitCommit(repo);
  eq(clean.ok ? clean.hits.length : -1, 0, 'A10 干净 staged diff 零命中');

  const nonRepo = tmpDir('wa-rr-secret-nonrepo-');
  const bad = scanGitCommit(nonRepo);
  ok(!bad.ok, 'A11 非 git 目录 fail closed');

  const parent = tmpDir('wa-rr-secret-cwd-');
  fs.mkdirSync(path.join(parent, 'backend'));
  const cwd = resolveGitCwd('cd backend && git commit -m x', parent);
  eq(cwd, path.join(parent, 'backend'), 'A12 cd backend 解析');
  const cwd2 = resolveGitCwd('git -C backend commit -m x', parent);
  eq(cwd2, path.join(parent, 'backend'), 'A13 git -C 解析');

  ok(isGitCommitCommand('git commit -m "a;b"'), 'A14 git commit 含引号分号仍识别');
  ok(!isGitCommitCommand('git log --grep commit'), 'A15 git log 不误判 commit');
  ok(!isGitCommitCommand('git commit-graph write'), 'A16 commit-graph 不误判');
  ok(isGitPushCommand('git push origin HEAD'), 'A17 git push 识别');

  // 闸：临时仓库作为 backend，从父目录 cd 进去提交
  fs.writeFileSync(path.join(parent, 'backend', 'probe.py'), `cmd = '${FAKE_ARG}'\n`, 'utf-8');
  execFileSync('git', ['-C', path.join(parent, 'backend'), 'init', '-q'], { stdio: 'ignore' });
  execFileSync('git', ['-C', path.join(parent, 'backend'), 'add', 'probe.py'], { stdio: 'ignore' });
  const gate = secretGateForCommand('cd backend && git commit -m x', parent);
  ok(gate.blocked && gate.payload?.deny_kind === 'secret_in_commit', 'A18 提交闸命中并给 deny_kind');
  ok(String(gate.payload?.error ?? '').includes('疑似明文凭据'), 'A19 拒绝文案可读');
  const gateClean = secretGateForCommand('git log --oneline -1', parent);
  ok(!gateClean.blocked, 'A20 非提交命令放行');

  const files = scanFilesForSecrets([cfg, path.join(parent, 'backend', 'probe.py')]);
  ok(files.length > 0, 'A21 文件扫描命中');

  // A22/A23：真正走 shellTools.execute_command 的拒绝路径（命令不执行；拒绝证据必须 0→1）。
  let evidenceInserts = 0;
  const stubDb = {
    prepare: (_sql: string) => ({
      run: (..._args: unknown[]) => { evidenceInserts++; return { changes: 1 }; },
      get: (..._args: unknown[]) => undefined,
      all: (..._args: unknown[]) => [],
    }),
  };
  const tools = shellTools({
    db: stubDb,
    taskId: 'rr-task',
    projectId: 'rr-project',
    workingDir: parent,
    pauseForDecision: () => '',
    commandWriteQueue: { enqueue: () => undefined },
  } as never);
  const denied = JSON.parse(await tools.execute_command.execute({ command: 'cd backend && git commit -m x' }) as string);
  ok(denied.deny_kind === 'secret_in_commit', 'A22 execute_command 实际拒绝提交');
  eq(evidenceInserts, 1, 'A23 拒绝证据落一次（0→1）');

  // A26/A27：`git commit -a` / 路径提交会带未 staged 内容——命令解析必须认出来。
  ok(!gitCommitIncludesUnstaged('git commit -m x'), 'A26 普通 commit 不加扫 unstaged');
  ok(gitCommitIncludesUnstaged('git commit -a -m x')
    && gitCommitIncludesUnstaged('git commit -am x')
    && gitCommitIncludesUnstaged('git commit file.py')
    && gitCommitIncludesUnstaged('git commit -- file.py'), 'A27 -a/-am/路径/-- 均识别为含 unstaged');
  const repo2 = tmpDir('wa-rr-secret-unstaged-');
  git(repo2, ['init', '-q']);
  fs.writeFileSync(path.join(repo2, 'clean.py'), 'print(1)\n', 'utf-8');
  fs.writeFileSync(path.join(repo2, 'dirty.py'), 'print(2)\n', 'utf-8');
  git(repo2, ['add', 'clean.py', 'dirty.py']);
  // 先以干净内容入 stage，再把工作树改成含口令的版本 ⇒ 只有 unstaged diff 能看到它。
  fs.writeFileSync(path.join(repo2, 'dirty.py'), `cmd = '${FAKE_ARG}'\n`, 'utf-8');
  const stagedOnly = scanGitCommit(repo2, { includeUnstaged: false });
  const withUnstaged = scanGitCommit(repo2, { includeUnstaged: true });
  eq(stagedOnly.ok ? stagedOnly.hits.length : -1, 0, 'A28 只看 staged ⇒ unstaged 脏文件不误报');
  ok(withUnstaged.ok && withUnstaged.hits.some((h) => h.file === 'dirty.py'), 'A29 加扫 unstaged ⇒ 命中 dirty.py');
  const gateAm = secretGateForCommand(`git -C ${repo2} commit -am x`, process.cwd());
  ok(gateAm.blocked && gateAm.payload?.deny_kind === 'secret_in_commit', 'A30 `commit -am` 走闸被拒');

  // A24/A25：本脚本与扫描器自身不得含可命中的字面量（否则提交它们会被自己的闸拦住）。
  const selfText = fs.readFileSync(path.join(root, 'scripts/rr_zx_20261124_3.ts'), 'utf-8');
  const scannerText = fs.readFileSync(path.join(root, 'apps/worker-ant-desktop/src/main/core/secret-scan.ts'), 'utf-8');
  eq(scanForSecrets(selfText), [], 'A24 本复跑脚本自身零命中');
  eq(scanForSecrets(scannerText), [], 'A25 扫描器源码自身零命中');
}

/* ── B「界」 ─────────────────────────────────────────────────────────────── */

const REAL_GAP_ISSUE = '待后续批次补齐的运行期证据：调度线程池实际线程数（F10）、tjobconfig 中 14 个 key 的实际 enabled 值、多实例抢锁日志样本';

function scopeDb(): DatabaseSync {
  const db = new DatabaseSync(':memory:');
  db.exec(`CREATE TABLE wa_tasks (
    id TEXT PRIMARY KEY, project_id TEXT, title TEXT DEFAULT '', description TEXT DEFAULT '',
    acceptance_criteria TEXT DEFAULT '', status TEXT DEFAULT 'pending', parent_task_id TEXT DEFAULT ''
  )`);
  return db;
}
function fixDb(): DatabaseSync {
  const db = new DatabaseSync(':memory:');
  db.exec(`CREATE TABLE wa_tasks (
    id TEXT PRIMARY KEY, project_id TEXT, title TEXT DEFAULT '', description TEXT DEFAULT '',
    status TEXT DEFAULT 'pending', priority INTEGER DEFAULT 0, parent_task_id TEXT DEFAULT '',
    depends_on TEXT DEFAULT '', source TEXT DEFAULT 'agent', acceptance_criteria TEXT DEFAULT '',
    context_json TEXT DEFAULT '{}', position_id TEXT DEFAULT '',
    created_at TEXT DEFAULT (datetime('now')), updated_at TEXT DEFAULT (datetime('now'))
  )`);
  return db;
}

function sectionB(): void {
  console.log('\n【B】方案边界继承与修复任务分流');
  const db = scopeDb();
  db.prepare("INSERT INTO wa_tasks (id, project_id, title, description, acceptance_criteria, status) VALUES (?,?,?,?,?,?)")
    .run('8a2577f9-real', 'p', '新后端定时任务调度优化方案规划', '进行分布式改造设计', '1、只出方案，不动代码；2、需要明确当前系统中的计划任务调度是否支持分布式；', 'executing');
  db.prepare("INSERT INTO wa_tasks (id, project_id, title, description, status, parent_task_id) VALUES (?,?,?,?,?,?)")
    .run('child-1', 'p', '梳理新后端调度现状', '只读核查', 'completed', '8a2577f9-real');
  eq(planOnlyScope(db as never, 'child-1'), { id: '8a2577f9-real', title: '新后端定时任务调度优化方案规划' }, 'B1 验收标准里的边界被继承');
  db.prepare("UPDATE wa_tasks SET acceptance_criteria = '' WHERE id = '8a2577f9-real'").run();
  eq(planOnlyScope(db as never, 'child-1'), null, 'B2 清空 acceptance_criteria（描述无边界句）⇒ null');
  db.prepare("INSERT INTO wa_tasks (id, project_id, title, description, acceptance_criteria, status) VALUES (?,?,?,?,?,?)")
    .run('p-plan-only-word', 'p', '分布式改造方案', '编写方案文档并评估', '输出方案文件', 'executing');
  db.prepare("INSERT INTO wa_tasks (id, project_id, title, description, status, parent_task_id) VALUES (?,?,?,?,?,?)")
    .run('child-2', 'p', '子任务', '', 'executing', 'p-plan-only-word');
  eq(planOnlyScope(db as never, 'child-2'), null, 'B3 只有「方案」二字、无边界句 ⇒ null');
  db.close();

  eq(classifyVerificationIssue(REAL_GAP_ISSUE), 'evidence_gap', 'B4 73312451 真问题原文 ⇒ evidence_gap');
  eq(classifyVerificationIssue('未落地：JobLauncher 未加锁'), 'defect', 'B5 JobLauncher 未加锁 ⇒ defect');
  eq(classifyVerificationIssue('接口报错：回调 500'), 'defect', 'B6 强缺陷词优先 ⇒ defect');
  const gap = acceptanceOf([REAL_GAP_ISSUE]);
  ok(!gap.includes('修复已落地'), 'B7 证据缺口验收不写「修复已落地」', gap);
  ok(gap.includes('补齐可复核证据') && gap.includes('只补证') && gap.includes('不改业务代码'), 'B8 证据缺口验收写「补齐可复核证据…只补证」');
  const defect = acceptanceOf(['未落地：JobLauncher 未加锁']);
  ok(defect.includes('修复已落地') && !defect.includes('只补证'), 'B9 缺陷验收保留「修复已落地」');

  const rw = rewriteSnapshotExpectation('backend 除 5 个文件外是否有其它改动');
  ok(rw.includes('报告实际值') && rw.includes('解释偏差') && !rw.includes('5 个文件'), 'B10 文件数快照改写', rw);
  ok(!rewriteSnapshotExpectation('恰好 5 条命令').includes('恰好 5 条'), 'B11 命令数快照改写');
  eq(rewriteSnapshotExpectation('tjobconfig 中 14 个 key 的实际 enabled 值'), 'tjobconfig 中 14 个 key 的实际 enabled 值', 'B12 业务数字不改写');

  const fdb = fixDb();
  const gapFix = createVerificationFixTask({ db: fdb as never, taskId: 'report-1', projectId: 'p', issues: [REAL_GAP_ISSUE], reportTitle: '核实报告' });
  ok(gapFix.description.startsWith('[证据缺口] 1. '), 'B13 证据缺口 description 前缀');
  ok(gapFix.acceptanceCriteria.includes('补齐可复核证据') && !gapFix.acceptanceCriteria.includes('修复已落地'), 'B14 证据缺口验收文案');
  eq(gapFix.dependsOn, 'report-1', 'B15 depends_on = 报告任务');
  const defectFix = createVerificationFixTask({ db: fdb as never, taskId: 'report-2', projectId: 'p', issues: ['未落地：JobLauncher 未加锁'], extraDependsOn: ['sib-a'] });
  ok(defectFix.description.startsWith('[缺陷修复] 1. '), 'B16 缺陷 description 前缀');
  eq(defectFix.dependsOn, 'report-2,sib-a', 'B17 depends_on 含报告任务 + 在途兄弟');
  const cnt = fdb.prepare("SELECT COUNT(*) c FROM wa_tasks WHERE source='agent'").get() as { c: number };
  eq(Number(cnt.c), 2, 'B18 新建 2 行（0→2 正面断言）');

  const ctx = {
    acceptance_check: { failed: [{ criterion: 'backend/ 内无代码改动', reason: 'x', waived: true }, { criterion: '另一条', reason: 'y' }] },
    acceptance_waiver: { items: [{ criterion: 'backend/ 内无代码改动', reason: '用户跳过', by: 'user', at: '' }] },
  };
  eq(waivedCriteriaOf(ctx), ['backend/ 内无代码改动'], 'B19 豁免判据读取');
  ok(matchesWaivedCriterion('backend/ 内无代码改动（git status 显示 2 个未跟踪）', 'backend/ 内无代码改动'), 'B20 报告句子包含 criterion ⇒ 命中');
  ok(!matchesWaivedCriterion('调度线程池实际线程数', 'backend/ 内无代码改动'), 'B21 无关问题不误豁免');
  eq(waivedCriteriaOf('not json'), [], 'B22 坏 JSON ⇒ 空');
  fdb.close();
}

/* ── C「证」 ─────────────────────────────────────────────────────────────── */

function evidenceDb(): DatabaseSync {
  const db = new DatabaseSync(':memory:');
  db.exec(`
    CREATE TABLE wa_tasks (id TEXT PRIMARY KEY, project_id TEXT DEFAULT 'p', title TEXT, status TEXT, parent_task_id TEXT DEFAULT '', context_json TEXT DEFAULT '{}', created_at TEXT DEFAULT (datetime('now')), updated_at TEXT DEFAULT (datetime('now')));
    CREATE TABLE wa_task_conversations (id TEXT PRIMARY KEY, task_id TEXT, role TEXT, content TEXT, token_count INTEGER DEFAULT 0, created_at TEXT DEFAULT (datetime('now')));
    CREATE TABLE wa_task_runtime_evidence (id TEXT PRIMARY KEY, task_id TEXT, tool TEXT, command TEXT, ok INTEGER, exit_code INTEGER, timed_out INTEGER DEFAULT 0, deny_reason TEXT, output_path TEXT, output_tail TEXT, created_at TEXT DEFAULT (datetime('now')));
    CREATE TABLE wa_deliverables (id TEXT PRIMARY KEY, task_id TEXT, name TEXT, type TEXT, status TEXT, file_path TEXT);
  `);
  return db;
}

function sectionC(): void {
  console.log('\n【C】只读核验任务的产出判据');
  ok(readonlyEvidence({ fileMutationCount: 0, writeToolCalls: 0, evidenceCount: 3, finalContentChars: 800 }), 'C1 0写 + 3证据 + 800字 ⇒ true');
  ok(!readonlyEvidence({ fileMutationCount: 0, writeToolCalls: 0, evidenceCount: 0, finalContentChars: 800 }), 'C2 无证据 ⇒ false');
  ok(!readonlyEvidence({ fileMutationCount: 1, writeToolCalls: 0, evidenceCount: 3, finalContentChars: 800 }), 'C3 本 run 改过文件 ⇒ false');
  ok(!readonlyEvidence({ fileMutationCount: 0, writeToolCalls: 1, evidenceCount: 3, finalContentChars: 800 }), 'C4 任务史有写类工具 ⇒ false');
  ok(!readonlyEvidence({ fileMutationCount: 0, writeToolCalls: 0, evidenceCount: 3, finalContentChars: 120 }), 'C5 报告过短 ⇒ false');

  const db = evidenceDb();
  db.prepare("INSERT INTO wa_tasks (id,title,status) VALUES (?,?,?)").run('t-readonly', '只读核验', 'completed');
  // zx_20261204_9 S2：计数改为按 `task_id|tool|command|created_at` 去重。C6 的意图是
  //   “3 条不同证据计 3”（不是“3 条同键重复计 3”），故用 3 个不同 command + 同一时刻；
  //   另加 C6b：同键重复行不计第二条（新判据的正面标本）。
  const evAt = '2026-12-04T00:00:00.000Z';
  for (const [i, cmd] of ['git status', 'git status --short', 'git diff'].entries()) {
    db.prepare("INSERT INTO wa_task_runtime_evidence (id,task_id,tool,command,ok,created_at) VALUES (?,?,?,?,?,?)")
      .run(`e${i + 1}`, 't-readonly', 'bash', cmd, 1, evAt);
  }
  eq(countSuccessfulRuntimeEvidence(db as never, 't-readonly'), 3, 'C6 3 条不同证据计 3');
  db.prepare("INSERT INTO wa_task_runtime_evidence (id,task_id,tool,command,ok,created_at) VALUES (?,?,?,?,?,?)")
    .run('e1-dup', 't-readonly', 'bash', 'git status', 1, evAt);
  eq(countSuccessfulRuntimeEvidence(db as never, 't-readonly'), 3, 'C6b 同键重复行不计第二条（去重计数）');
  ok(!blockNoOutputCompletion(db as never, 't-readonly', { archetype: 'code', runMutations: 0, finalContentChars: 800 }), 'C7 只读任务不因无落盘被暂停');
  const checks = JSON.parse((db.prepare('SELECT context_json FROM wa_tasks WHERE id=?').get('t-readonly') as { context_json: string }).context_json).finalize_checks;
  ok(JSON.stringify(checks ?? '').includes('只读核验任务'), 'C8 留痕「只读核验任务」');
  db.prepare("DELETE FROM wa_task_runtime_evidence WHERE task_id='t-readonly'").run();
  ok(blockNoOutputCompletion(db as never, 't-readonly', { archetype: 'code', runMutations: 0, finalContentChars: 800 }), 'C9 无证据 ⇒ 仍暂停');
  db.close();
}

/* ── D「豁」 ─────────────────────────────────────────────────────────────── */

function sectionD(): void {
  console.log('\n【D】用户「跳过」落成豁免');
  ok(parseWaiverReply('跳过（接受结构证据，直接收尾）').waive, 'D1 跳过 ⇒ waive');
  ok(parseWaiverReply('全部跳过').waive && parseWaiverReply('免了').waive, 'D2 全部跳过/免了 ⇒ waive');
  ok(!parseWaiverReply('继续跑').waive && !parseWaiverReply('好的').waive, 'D3 普通回复不误判');
  const question = '收到最后一项核实（验收标准 3/4 要求「git status 中不出现该文件」「backend/ 内无代码改动」的实际证据）。'
    + '1) 方案文件是否被 git 跟踪（期望 0）：ls -d plans/.git ; git -C backend status --porcelain | grep -c plans '
    + '2) backend 是否有改动（期望：仅 §8.1 已登记的 5 个文件）';
  const failed = ['确认 plans/ 下方案文件未被 git 跟踪（git status 中不出现该文件）', 'backend/ 内无代码改动'];
  const qOne = '验收标准 3/4 要求「git status 中不出现该文件」的实际证据';
  eq(waiverCriteriaForReply({ reply: '跳过（接受结构证据，直接收尾）', lastQuestion: qOne, failed }), [failed[0]], 'D4 只命中问题点名的那条');
  eq(waiverCriteriaForReply({ reply: '跳过', lastQuestion: question, failed }).slice().sort(), failed.slice().sort(), 'D4b 问题同时点名两条 ⇒ 两条都豁免');
  eq(waiverCriteriaForReply({ reply: '全部跳过', lastQuestion: question, failed }), failed, 'D5 全部 ⇒ 两条');
  eq(waiverCriteriaForReply({ reply: '好的', lastQuestion: question, failed }), [], 'D6 无跳过词 ⇒ 空');
  eq(waiverCriteriaForReply({ reply: '跳过', lastQuestion: '', failed }), [], 'D7 无最后问题 ⇒ 空（不猜）');

  // D3：paused 任务 + 回复「跳过」⇒ 写豁免账、不新增任务行（直引生产实现）。
  const wdb = new DatabaseSync(':memory:');
  wdb.exec(`
    CREATE TABLE wa_tasks (id TEXT PRIMARY KEY, project_id TEXT, title TEXT, status TEXT, context_json TEXT, updated_at TEXT);
    CREATE TABLE wa_task_conversations (id TEXT PRIMARY KEY, task_id TEXT, role TEXT, content TEXT, token_count INTEGER DEFAULT 0, created_at TEXT DEFAULT (datetime('now')));
  `);
  const criterion = '确认 plans/ 下方案文件未被 git 跟踪（git status 中不出现该文件）';
  const wctx = {
    pause_reason: 'awaiting_input',
    pause_response: { value: '跳过（接受结构证据，直接收尾）', decision: 'resume', at: 1 },
    acceptance_check: { failed: [{ criterion, reason: '需实跑 git', passed: false }] },
    completion_quality: { score: 45, via: 'update_task_status', feedback: 'x', goal_achieved: false },
  };
  wdb.prepare("INSERT INTO wa_tasks (id,project_id,title,status,context_json,updated_at) VALUES (?,?,?,?,?,datetime('now'))")
    .run('t-waive', 'p', '收口子任务', 'paused', JSON.stringify(wctx));
  wdb.prepare("INSERT INTO wa_task_conversations (id,task_id,role,content) VALUES (?,?,?,?)")
    .run('q1', 't-waive', 'system', '[工具调用] ask_user({"question":"验收标准要求「git status 中不出现该文件」的实际证据"})');
  const hit = resolveReplyWaiver({ db: wdb as never, taskId: 't-waive', ctx: wctx, replies: ['跳过（接受结构证据，直接收尾）'] });
  ok(hit != null && hit.criteria.length === 1 && hit.criteria[0] === criterion, 'D8 resolveReplyWaiver 命中该条判据');
  const written = writeAcceptanceWaiver(wdb as never, 't-waive', hit!.criteria, hit!.reason, 'test');
  ok(written.ok, 'D9 writeAcceptanceWaiver 落库成功');
  const row = JSON.parse((wdb.prepare('SELECT context_json FROM wa_tasks WHERE id=?').get('t-waive') as { context_json: string }).context_json);
  eq(row.acceptance_waiver.items.length, 1, 'D10 豁免账 1 条');
  ok(row.acceptance_waiver.items[0].by === 'user' && row.acceptance_waiver.items[0].reason.includes('跳过'), 'D11 by=user + 保留用户原话');
  ok(row.acceptance_check.failed[0].waived === true, 'D12 failed[].waived=true');
  ok(row.goal_achieved === true && row.completion_quality.goal_evidence === 'acceptance_passed_with_waivers', 'D13 完成账转含豁免');
  eq(Number((wdb.prepare('SELECT COUNT(*) c FROM wa_task_conversations WHERE role=? AND content LIKE ?').get('system', '[人工豁免]%') as { c: number }).c), 1, 'D14 新增恰 1 条 [人工豁免]');
  eq(Number((wdb.prepare('SELECT COUNT(*) c FROM wa_tasks').get() as { c: number }).c), 1, 'D15 没有新增任务行（不派生补证任务）');
  wdb.close();
}

/* ── E「收」 ─────────────────────────────────────────────────────────────── */

function gateDb(): DatabaseSync {
  const db = new DatabaseSync(':memory:');
  db.exec(`
    CREATE TABLE wa_tasks (
      id TEXT PRIMARY KEY, project_id TEXT DEFAULT 'p', title TEXT, status TEXT, parent_task_id TEXT DEFAULT '',
      context_json TEXT DEFAULT '{}', created_at TEXT DEFAULT (datetime('now')), updated_at TEXT DEFAULT (datetime('now'))
    );
    CREATE TABLE wa_task_conversations (id TEXT PRIMARY KEY, task_id TEXT, role TEXT, content TEXT, token_count INTEGER DEFAULT 0, created_at TEXT DEFAULT (datetime('now')));
  `);
  return db;
}

function sectionE(): void {
  console.log('\n【E】父任务收口闸：已完成但验收未达');
  ok(isUnmetCompleted({ goal_achieved: 0, acceptance_check: { failed: [{ criterion: 'a', reason: 'x' }] } }), 'E1 goal=0 + 未豁免 failed ⇒ 未达');
  ok(!isUnmetCompleted({ goal_achieved: 1, acceptance_check: { failed: [{ criterion: 'a', reason: 'x' }] } }), 'E2 goal=1 ⇒ 不算未达');
  ok(!isUnmetCompleted({ goal_achieved: 0, completion_quality: { goal_evidence: 'acceptance_passed_with_waivers' } }), 'E3 含豁免凭据 ⇒ 不算未达');
  ok(!isUnmetCompleted({ goal_achieved: 0, acceptance_check: { failed: [{ criterion: 'a', waived: true }] }, acceptance_waiver: { items: [{ criterion: 'a' }] } }), 'E4 failed 全豁免 ⇒ 不算未达');
  ok(!isUnmetCompleted('not-json'), 'E5 坏 JSON ⇒ 不算未达（不猜）');
  ok(isUnmetCompleted({ goal_achieved: 0 }), 'E6 goal=0 且无 failed 明细 ⇒ 仍拦（交人工核验）');

  const db = gateDb();
  db.prepare("INSERT INTO wa_tasks (id,title,status,parent_task_id,context_json) VALUES (?,?,?,?,?)")
    .run('c1', '未达子', 'completed', 'p1', JSON.stringify({ goal_achieved: 0, acceptance_check: { failed: [{ criterion: 'a', reason: 'x' }] } }));
  db.prepare("INSERT INTO wa_tasks (id,title,status,parent_task_id,context_json) VALUES (?,?,?,?,?)")
    .run('c2', '达成子', 'completed', 'p1', JSON.stringify({ goal_achieved: 1 }));
  eq(unmetCompletedChildren(db as never, 'p1').map((r) => r.id), ['c1'], 'E7 父下恰 1 个未达子');
  db.prepare("UPDATE wa_tasks SET context_json=? WHERE id='c1'").run(JSON.stringify({
    goal_achieved: 1,
    completion_quality: { goal_evidence: 'acceptance_passed_with_waivers' },
    acceptance_check: { failed: [{ criterion: 'a', waived: true }] },
    acceptance_waiver: { items: [{ criterion: 'a', reason: '用户豁免' }] },
  }));
  eq(unmetCompletedChildren(db as never, 'p1'), [], 'E8 子豁免后 ⇒ 父闸放行');

  const bdb = gateDb();
  bdb.prepare("INSERT INTO wa_tasks (id,title,status,context_json) VALUES (?,?,?,?)").run('p-block', '父', 'executing', '{}');
  bdb.prepare("INSERT INTO wa_tasks (id,title,status,parent_task_id,context_json) VALUES (?,?,?,?,?)")
    .run('c-unmet', '未达子', 'completed', 'p-block', JSON.stringify({ goal_achieved: 0, acceptance_check: { failed: [{ criterion: 'a', reason: 'x' }] } }));
  ok(blockUnmetChildrenCompletion(bdb as never, 'p-block'), 'E9 父闸拦下并返回 true');
  const parent = bdb.prepare('SELECT status, context_json FROM wa_tasks WHERE id=?').get('p-block') as { status: string; context_json: string };
  eq(parent.status, 'paused', 'E10 父任务置 paused');
  eq(JSON.parse(parent.context_json).pause_reason, 'children_unmet', 'E11 暂停原因 children_unmet');
  ok(String((bdb.prepare("SELECT content FROM wa_task_conversations WHERE task_id='p-block' AND role='system'").get() as { content: string }).content).includes('[未收口]'), 'E12 留痕 [未收口]');
  bdb.close();
  db.close();
}

/* ── F「序」 ─────────────────────────────────────────────────────────────── */

function sectionF(): void {
  console.log('\n【F】同父 pending 兄弟 fence');
  const db = gateDb();
  const add = (id: string, status: string, parent: string, created: string, ctx: Record<string, unknown> = {}): void => {
    db.prepare('INSERT INTO wa_tasks (id,title,status,parent_task_id,created_at,context_json) VALUES (?,?,?,?,?,?)')
      .run(id, id, status, parent, created, JSON.stringify(ctx));
  };
  add('self', 'executing', 'p', '2026-11-24 08:25:08');
  add('a1', 'pending', 'p', '2026-11-24 08:22:42', { auto_decomposed: true });
  add('a2', 'pending', 'p', '2026-11-24 08:22:43', { auto_decomposed: true });
  add('a3', 'pending', 'p', '2026-11-24 08:22:44', { auto_decomposed: true });
  add('ex', 'executing', 'p', '2026-11-24 08:25:11');
  add('pa', 'paused', 'p', '2026-11-24 08:22:42', { auto_decomposed: true });
  add('fa', 'failed', 'p', '2026-11-24 08:22:42', { auto_decomposed: true });
  add('ar', 'archived', 'p', '2026-11-24 08:22:42', { auto_decomposed: true });
  add('plain-old', 'pending', 'p', '2026-11-20 01:00:00');
  eq(inFlightSiblingIds(db as never, 'self').slice().sort(), ['a1', 'a2', 'a3', 'ex'], 'F1 同批 3 pending + 1 executing 恰返回 4');
  eq(SAME_DECOMPOSITION_BATCH_WINDOW_SECONDS, 300, 'F2 窗口常量 300s');
  const anchor = { created_at: '2026-11-24 08:25:08' };
  ok(sameDecompositionBatch(anchor, { created_at: '2026-11-24 08:30:08' }), 'F3 差 300s 同批');
  ok(!sameDecompositionBatch(anchor, { created_at: '2026-11-24 08:30:09' }), 'F4 差 301s 不同批');
  ok(sameDecompositionBatch(anchor, { created_at: '2026-11-20 00:00:00', auto_decomposed: 1 }), 'F5 候选带拆解标记同批');
  ok(!sameDecompositionBatch({ created_at: '2026-11-24 08:25:08', auto_decomposed: true }, { created_at: '2026-11-20 00:00:00' }), 'F6 标记只认候选行');
  ok(!sameDecompositionBatch(anchor, { created_at: null }), 'F7 时刻缺失不猜');
  db.close();
}

/* ── G「器」 ─────────────────────────────────────────────────────────────── */

function sectionG(): void {
  console.log('\n【G】只读白名单与探索配额');
  const okCmd = (cmd: string): boolean => validateReadonlyBashCommand(cmd).ok;
  ok(okCmd('javap -classpath x Y'), 'G1 javap 放行');
  ok(okCmd('java -version') && okCmd('mvn -v') && okCmd('redis-cli -n 15 ping') && okCmd('redis-cli -n 15 PING'), 'G2 java/mvn/redis-cli 只读内省放行');
  ok(!okCmd('java -jar evil.jar') && !okCmd('mvn package'), 'G3 java -jar / mvn package 仍拒');
  ok(!okCmd('redis-cli SET k v') && !okCmd('redis-cli FLUSHALL') && !okCmd('redis-cli KEYS *'), 'G4 redis-cli 写/键列表仍拒');
  ok(!okCmd('cd backend') && !okCmd('cat a > b') && !okCmd('sed -i "" s/a/b/ f') && !okCmd('find . -name "*.py" -delete'), 'G5 cd/重定向/sed -i/find -delete 仍拒');
  const redir = (() => { const v = validateReadonlyBashCommand('cat a > b'); return v.ok ? '' : String((v.payload as { error?: string }).error ?? ''); })();
  ok(redir.includes('重定向被禁止') && redir.includes('write_file') && redir.includes('execute_command'), 'G6 重定向文案给出替代出路');
  eq(rejectedCharKind('\n'), '换行符', 'G7 字符类别：换行符');
  eq(rejectedCharKind('$'), '变量/命令替换', 'G8 字符类别：$');
  ok(shellRejectAdvice('|', 'execute_command', '/w').includes('bash'), 'G9 execute_command 管道拒绝指向 bash');
  // zx_20261203_6 S2-B：code 档探索硬线 30→40。71 步按 ratio=0.5 派生 hard=ceil(35.5)=36（<40），
  //   故此处从 12/30 重定向为 12/36；这不是放宽——它仍逐值钉住派生结果。
  eq(resolveExplorationQuota(71, 'code'), { soft: 12, hard: 36 }, 'G10 71 步 code ⇒ 12/36（code 硬线 40 起，比例派生 36）');
  eq(resolveExplorationQuota(71, 'document'), { soft: 12, hard: 20 }, 'G11 71 步 document ⇒ 12/20');
  eq(resolveExplorationQuota(40, 'code'), { soft: 12, hard: 20 }, 'G12 40 步 code ⇒ 12/20（不变）');
  eq(resolveExplorationQuota(34, 'code'), { soft: 10, hard: 17 }, 'G13 34 步 code ⇒ 10/17（不变）');
  eq(resolveExplorationQuota(10, 'conversation'), { soft: 4, hard: 6 }, 'G14 10 步 conversation ⇒ 4/6（不变）');
  const docTools = availableToolNames('document');
  ok(docTools.includes('bash') && !docTools.includes('execute_command'), 'G15 document 含只读 bash、不含 execute_command');
  const codeTools = availableToolNames('code');
  ok(codeTools.includes('bash') && codeTools.includes('execute_command'), 'G16 code 两者都含（不回归）');
  const researchTools = availableToolNames('research');
  // zx_20261125_4 批二「面」：这条判据在新轮次被**更强的真源**取代——`research` 补了 `shellReadonly`
  //   （真标本：调研/规划类任务的验收要求 `git status`，旧工具面没有 bash，同一问题追问用户 3 次）。
  //   边界不变：仍**不得**含完整 `execute_command`。按符号改钉，不删不放宽。
  ok(researchTools.includes('bash') && !researchTools.includes('execute_command'), 'G17 research 含只读 bash、仍不含 execute_command（zx_20261125_4 面）');
}

/* ── H「账」 ─────────────────────────────────────────────────────────────── */

async function sectionH(): Promise<void> {
  console.log('\n【H】交付物类型/版本快照/世界快照 git 通道');
  const ten = 'a'.repeat(10_000);
  const s10 = snapshotForVersion(ten);
  ok(!s10.truncated && s10.text === ten, 'H1 10KB 原样');
  const sixty = 'x'.repeat(20_000) + 'y'.repeat(20_000) + 'z'.repeat(20_000);
  const s60 = snapshotForVersion(sixty);
  ok(s60.truncated && s60.text.includes('[truncated 20000 chars]'), 'H2 60KB 截断且省略 20000');
  ok(s60.text.startsWith(sixty.slice(0, 30_000)) && s60.text.endsWith(sixty.slice(-10_000)), 'H3 保留头 30KB + 尾 10KB');
  ok(snapshotForVersion('b'.repeat(VERSION_SNAPSHOT_LIMIT)).truncated === false, 'H4 恰 50KB 不截断');
  ok(snapshotForVersion('b'.repeat(VERSION_SNAPSHOT_LIMIT + 1)).text.includes('[truncated 10001 chars]'), 'H5 50001 截断省略 10001');

  for (const p of ['Main.java', 'x.PY', 'run.sh', 'a.ts', 'q.sql', 'd.yml', 'f.json']) {
    eq(deliverableTypeForPath(p), 'code', `H6 代码/配置判型 ${p}`);
  }
  for (const p of ['README.md', 'a.txt', 'data.csv', 'Makefile', 'LICENSE', '.env', 'foo.unknown', '']) {
    eq(deliverableTypeForPath(p), 'doc', `H7 文档/未知判型 ${JSON.stringify(p)}`);
  }

  const parsed = parseGitStatusPorcelainZ('R  new.txt\0old.txt\0 M a.txt\0?? b.txt\0');
  eq(parsed, ['R  new.txt', ' M a.txt', '?? b.txt'], 'H8 rename 原路径被吞，共 3 条');

  const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'wa-rr-b6a-git-'));
  const gitc = (...args: string[]): void => { execFileSync('git', args, { cwd: repo, stdio: 'pipe' }); };
  gitc('init', '-q');
  fs.writeFileSync(path.join(repo, 'tracked.txt'), 'one\n');
  gitc('-c', 'user.name=t', '-c', 'user.email=t@t', 'add', 'tracked.txt');
  gitc('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'init');
  fs.writeFileSync(path.join(repo, 'tracked.txt'), 'one\ntwo\n');
  const st = await captureGitState(repo);
  ok(st != null && st.gitStatus.some((s) => s.endsWith('tracked.txt') && s.slice(0, 2) === ' M'), 'H9 git 工作树含修改文件');
  ok(!!st && /^[0-9a-f]{40}$/.test(st.gitHead), 'H10 gitHead 40 位 hash');
  const plain = fs.mkdtempSync(path.join(os.tmpdir(), 'wa-rr-b6a-nogit-'));
  eq(await captureGitState(plain), null, 'H11 非 git ⇒ null（回退）');

  const base = { fileCount: 9999, truncated: true, fileHashes: [] as string[], taskStates: [] as string[], deliverableStates: [] as string[] };
  const gitIssues = compareSnapshots({ ...base, gitStatus: [' M a.txt'] }, { ...base, gitStatus: [' M a.txt', ' D b.txt', '?? c.txt'] });
  ok(gitIssues.some((s) => s.includes('[文件删除]') && s.includes('b.txt')), 'H12 git 通道报删除 b.txt');
  ok(gitIssues.some((s) => s.includes('[文件新增]') && s.includes('c.txt')), 'H13 git 通道报新增 c.txt');
  ok(!gitIssues.some((s) => s.startsWith(TRUNCATION_ISSUE_PREFIX)), 'H14 git 有结论 ⇒ 不说样本外未审计');
  ok(!gitIssues.some((s) => s.includes('a.txt')), 'H15 已修改文件不计入增删');
  const fallback = compareSnapshots(base, base);
  ok(fallback.some((s) => s.startsWith(TRUNCATION_ISSUE_PREFIX)), 'H16 非 git 截断 ⇒ 回退截断标记');
  ok(fallback.some((s) => s.includes('样本外未审计')), 'H17 回退保留样本外未审计文案');

  fs.rmSync(repo, { recursive: true, force: true });
  fs.rmSync(plain, { recursive: true, force: true });
}

/* ── I「线」 ─────────────────────────────────────────────────────────────── */

function sectionI(): void {
  console.log('\n【I】接线在册');
  const shell = stripKeepingLines(fs.readFileSync(path.join(root, 'apps/worker-ant-desktop/src/main/core/tools/shell.ts'), 'utf-8')).join('\n');
  const fin = stripKeepingLines(fs.readFileSync(path.join(root, 'apps/worker-ant-desktop/src/main/core/tools/control-finalize.ts'), 'utf-8')).join('\n');
  const n = (shell.match(/secretGateForCommand/g) ?? []).length;
  ok(n >= 4, 'I1 shell 三出口 + import 均接 secretGateForCommand', `${n} 处`);
  ok(shell.includes('noteDeny(\'execute_command\'') && shell.includes('noteDeny(\'bash\'') && shell.includes('noteDeny(\'run_privileged\''), 'I2 三出口都落拒绝证据');
  ok(fin.includes('scanForSecrets'), 'I3 finalize 接 scanForSecrets');

  const ipc = stripKeepingLines(fs.readFileSync(path.join(root, 'apps/worker-ant-desktop/src/main/ipc/project.ipc.ts'), 'utf-8')).join('\n');
  ok(ipc.includes('parseWaiverReply') && ipc.includes('waiverCriteriaForReply') && ipc.includes('writeAcceptanceWaiver'), 'I4 reply 豁免接线在册');
  ok(ipc.includes('goal_achieved') && ipc.includes('goalAchieved'), 'I5 族卡投影 goal_achieved → goalAchieved');
  const ae = stripKeepingLines(fs.readFileSync(path.join(root, 'apps/worker-ant-desktop/src/main/core/agent-executor.ts'), 'utf-8')).join('\n');
  // zx_20261127_4：`code 算真产出` 的判据随 `isRealDeliverableRow` 搬进 `deliverable-lifecycle.ts`
  //   （执行体 4000 行闸），断言随之**重定向到新载体**并两处同时钉——不是放宽（类型推断仍在执行体）。
  const dlc = stripKeepingLines(fs.readFileSync(path.join(root, 'apps/worker-ant-desktop/src/main/core/deliverable-lifecycle.ts'), 'utf-8')).join('\n');
  ok(ae.includes('deliverableTypeForPath(o.absPath)') && dlc.includes("r.type === 'code'"), 'I6 交付物类型推断 + code 算真产出');
  ok(fin.includes('draft 交付物'), 'I7 finalize draft 告警');
  const ef = stripKeepingLines(fs.readFileSync(path.join(root, 'apps/worker-ant-desktop/src/main/core/exec-finalize.ts'), 'utf-8')).join('\n');
  ok(ef.includes('blockUnmetChildrenCompletion'), 'I8 exec-finalize 接未达子闸');
  const pb = stripKeepingLines(fs.readFileSync(path.join(root, 'apps/worker-ant-desktop/renderer/src/lib/pause-banner.ts'), 'utf-8')).join('\n');
  ok(pb.includes('PAUSE_REASON_CHILDREN_UNMET'), 'I9 暂停横幅含 children_unmet 文案');
  ok(fs.existsSync(path.join(root, 'apps/worker-ant-desktop/src/main/core/unmet-children-gate.ts')), 'I10 未达子闸模块在册');
}

/* ── J「界」反证 ─────────────────────────────────────────────────────────── */

function sectionJ(): void {
  console.log('\n【J】反证：不新增表 / agent 无豁免写口 / 执行体行数');
  const newModules = ['secret-scan.ts', 'readonly-evidence.ts', 'unmet-children-gate.ts'];
  for (const f of newModules) {
    const src = fs.readFileSync(path.join(root, 'apps/worker-ant-desktop/src/main/core', f), 'utf-8');
    ok(!/CREATE\s+TABLE/i.test(src), `J1 ${f} 不建表`);
  }
  const control = stripKeepingLines(fs.readFileSync(path.join(root, 'apps/worker-ant-desktop/src/main/core/tools/control.ts'), 'utf-8')).join('\n');
  ok(!/waiv/i.test(control), 'J2 finalize_task 工具面无 waiver 参数');
  const fin = stripKeepingLines(fs.readFileSync(path.join(root, 'apps/worker-ant-desktop/src/main/core/tools/control-finalize.ts'), 'utf-8')).join('\n');
  ok(!/acceptance_waiver\s*=/.test(fin), 'J3 finalize 不写 acceptance_waiver（只读已豁免判据）');
  const ipc = stripKeepingLines(fs.readFileSync(path.join(root, 'apps/worker-ant-desktop/src/main/ipc/project.ipc.ts'), 'utf-8')).join('\n');
  ok(/acceptance_waiver\s*=/.test(ipc), 'J4 豁免写口仍在 project.ipc（用户路径）');
  const aeLines = fs.readFileSync(path.join(root, 'apps/worker-ant-desktop/src/main/core/agent-executor.ts'), 'utf-8').split('\n').length;
  ok(aeLines < 4000, 'J5 agent-executor 行数 < 4000（R-75a）', `${aeLines} 行`);
}

/* ── K「钉」 ─────────────────────────────────────────────────────────────── */

function sectionK(): void {
  console.log('\n【K】build 轮次与方案/脚本在册');
  const distDir = path.join(root, 'apps/worker-ant-desktop/dist');
  checkBuildPins(ok, fs.existsSync(distDir) ? { distDir } : {});
}

async function main(): Promise<void> {
  console.log(`\n=== ${SELF} 受控复跑开始 ===`);
  await sectionA();
  sectionB();
  sectionC();
  sectionD();
  sectionE();
  sectionF();
  sectionG();
  await sectionH();
  sectionI();
  sectionJ();
  sectionK();
  console.log(`\n=== ${SELF} 受控复跑结束 ===`);
  console.log(`通过: ${pass}  失败: ${fail}${fail + pass === 0 ? '  （0 断言）' : ''}`);
  console.log(`结果: pass=${pass} fail=${fail}`);
  if (fail > 0) process.exit(1);
}

main();
