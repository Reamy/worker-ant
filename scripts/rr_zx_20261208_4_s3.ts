/**
 * zx_20261208_4 S3 受控回归 —— IM **阶段推送**（从"被问才答"到"跃迁才说"）。
 *
 * 钉住的是**判据**，不是文案：只跑真实现（`core/im-progress-push.ts` 纯判据 +
 * `core/im/progress-push.ts` 接线），零 electron、零网络、零墙钟（`now` 注入）。
 *
 * 三条必测（方案 §5 S3 验收判据 3）：
 *   B. **同阶段不重推**——同一 `stage|detail` 第二次到达 ⇒ `same_stage`，发送口调用次数不增；
 *   C. **超上限转汇总**——第 7 条不再是进展，而是一条"后续不再逐条推送"的汇总（且只发一次）；
 *   D. **证据缺失不推送且记录原因**——取不到任务行/任务名/状态 ⇒ 不推，且 `recordSkip` 真被调用。
 *
 * 另外钉住：只推四类跃迁（中间日志/未知阶段一律不推）、终态不被节流压掉、
 * 上限/节流两个常量可读、接线在四个真实出口（开始/需你确认/完成/失败）、
 * `sendImMedia` 计数不增（不新开出站端口）。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  MAX_PUSH_PER_TASK,
  PUSH_MIN_INTERVAL_MS,
  PROGRESS_SKIP_LABEL,
  PROGRESS_STAGES,
  PROGRESS_PUSH_KIND,
  STAGE_LABEL,
  applyPush,
  emptyProgressState,
  progressKey,
  renderProgress,
  renderSummary,
  shouldPush,
  shouldThrottle,
  type ProgressStage,
} from '../apps/worker-ant-desktop/src/main/core/im-progress-push.js';
import {
  __resetProgressPushLedger,
  dbProgressPushDeps,
  progressPushLedgerOf,
  pushTaskProgress,
  type ProgressPushDeps,
} from '../apps/worker-ant-desktop/src/main/core/im/progress-push.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

let pass = 0;
let fail = 0;
const ok = (cond: boolean, msg: string, extra = ''): void => {
  if (cond) { pass++; console.log(`  PASS ${msg}`); }
  else { fail++; console.log(`  FAIL ${msg}${extra ? ` — ${extra}` : ''}`); }
};
const eq = (a: unknown, b: unknown, msg: string): void => {
  const sa = JSON.stringify(a);
  const sb = JSON.stringify(b);
  ok(sa === sb, msg, `实际=${sa} 期望=${sb}`);
};
const RD = (rel: string): string => fs.readFileSync(path.join(ROOT, rel), 'utf-8');

const T0 = 1_700_000_000_000;

// ── 假 deps：发送口与记账口都记账，用来数"到底说了几次" ──────────────
interface Recorder {
  deps: ProgressPushDeps;
  sent: Array<{ taskId: string; message: string; kind: string }>;
  skips: Array<{ taskId: string; stage: ProgressStage; reason: string; detail: string }>;
}
function recorder(opts: { evidence?: { title?: string | null; status?: string | null } | null; now?: () => number; maxPerTask?: number } = {}): Recorder {
  const sent: Recorder['sent'] = [];
  const skips: Recorder['skips'] = [];
  const deps: ProgressPushDeps = {
    lookupEvidence: () => (opts.evidence === undefined ? { title: '把设备列表页改成三态', status: 'executing' } : opts.evidence),
    push: (taskId, message, kind) => { sent.push({ taskId, message, kind }); },
    recordSkip: (taskId, stage, reason, detail) => { skips.push({ taskId, stage, reason, detail }); },
    now: opts.now ?? (() => T0),
    maxPerTask: opts.maxPerTask,
  };
  return { deps, sent, skips };
}

// ═════════════ A 常量与词表（可读、可机检） ═════════════
console.log('\n=== A 常量与词表：上限/节流/四类跃迁一处真源 ===');
ok(MAX_PUSH_PER_TASK === 6, 'A1 MAX_PUSH_PER_TASK = 6（方案建议值）', String(MAX_PUSH_PER_TASK));
ok(PUSH_MIN_INTERVAL_MS === 90_000, 'A2 PUSH_MIN_INTERVAL_MS = 90s（与 PAUSE_NOTIFY_COOLDOWN_MS 同尺）', String(PUSH_MIN_INTERVAL_MS));
eq(PROGRESS_STAGES, ['started', 'need_confirm', 'completed', 'failed'], 'A3 只这四类跃迁（中间日志不在词表内）');
ok(Object.keys(STAGE_LABEL).length === 4, 'A4 四阶段都有面向用户的标签');
ok(PROGRESS_PUSH_KIND.failed === 'task_failed', 'A5 失败的 kind 仍是 task_failed（既有 5 分钟聚并窗照旧生效）');
ok(PROGRESS_PUSH_KIND.need_confirm === 'pause_needed', 'A6 需确认的 kind 仍是 pause_needed（既有门控照旧）');
ok(Object.keys(PROGRESS_SKIP_LABEL).length === 5, 'A7 五种"没说"的原因各有标签（不静默）');

// ═════════════ A′ 四类之外一律不推（P4：阶段而非流） ═════════════
console.log('\n=== A′ 只推四类跃迁：中间日志与未知阶段一律不推 ===');
{
  const v = shouldPush({ stage: 'tool_call' as unknown as ProgressStage, now: T0, evidence: { title: 'X', status: 'executing' } });
  eq(v.push, false, 'A8 未知阶段(tool_call)不推');
  ok(!v.push && v.reason === 'stage_not_pushable', 'A9 原因记为 stage_not_pushable（可入账）');
  const started = shouldPush({ stage: 'started', now: T0, evidence: { title: 'X', status: 'executing' } });
  ok(started.push === true, 'A10 四类之内(started)照推');
  const s = renderProgress({ stage: 'started', now: T0, evidence: { title: 'X', status: 'executing' } });
  ok(s.includes('X') && !s.includes('executing'), 'A11 文案带任务名、不带内部状态词');
}

// ═════════════ B 同阶段不重推 ═════════════
console.log('\n=== B 同阶段不重推：同一 stage|detail 只推一次，发送口调用次数不增 ===');
{
  __resetProgressPushLedger();
  const r = recorder();
  const v1 = pushTaskProgress(r.deps, 'task-B1', 'started');
  const v2 = pushTaskProgress(r.deps, 'task-B1', 'started');
  ok(v1.push === true && r.sent.length === 1, 'B1 首次 started 真发一条');
  eq(v2.push, false, 'B2 第二次 started 不推');
  ok(!v2.push && v2.reason === 'same_stage', 'B3 原因记为 same_stage');
  eq(r.sent.length, 1, 'B4 发送口仍只被调用 1 次（没有第二份）');
  ok(r.skips.some((s) => s.reason === 'same_stage'), 'B5 跳过原因已入账（recordSkip 被调用）');
  // 同一事实不同因由 = 新事实：续跑→再完成必须照推（不能被阶段去重吞掉）
  const c1 = pushTaskProgress(r.deps, 'task-B1', 'completed', 'run-1');
  const c2 = pushTaskProgress(r.deps, 'task-B1', 'completed', 'run-1');
  const c3 = pushTaskProgress(r.deps, 'task-B1', 'completed', 'run-2');
  ok(c1.push && !c2.push && c3.push === true, 'B6 同 run 的完成只推一次，换 run 的新完成照推');
  eq(progressPushLedgerOf('task-B1')?.count, 3, 'B7 账上逐条条数 = started + run-1 + run-2');
}

// ═════════════ C 超上限转汇总（P6 诚实） ═════════════
console.log('\n=== C 超上限转汇总：第 7 条换成一条汇总，并说明"后续不再逐条推送" ===');
{
  __resetProgressPushLedger();
  const r = recorder();
  // 用互不相同的 detail 构造 6 条**真进展**（每次都是新事实），第 7 次才触发上限
  for (let i = 1; i <= MAX_PUSH_PER_TASK; i += 1) {
    pushTaskProgress(r.deps, 'task-C1', 'failed', `err-${i}`, { message: `失败 ${i}` });
  }
  eq(r.sent.length, MAX_PUSH_PER_TASK, `C1 上限内真发 ${MAX_PUSH_PER_TASK} 条`);
  ok(r.sent.every((s) => !s.message.includes('后续不再逐条推送')), 'C2 上限内的都是进展，不是汇总');
  const seventh = pushTaskProgress(r.deps, 'task-C1', 'completed', 'run-9', { message: '✅ 已完成' });
  ok(seventh.push === true && seventh.summary === true, 'C3 第 7 条转为汇总（仍发一条，不静默）');
  eq(r.sent.length, MAX_PUSH_PER_TASK + 1, 'C4 汇总真发出去了（发送口 +1）');
  ok(r.sent[MAX_PUSH_PER_TASK]!.message.includes('后续不再逐条推送'), 'C5 汇总里明说"后续不再逐条推送"');
  ok(r.sent[MAX_PUSH_PER_TASK]!.message.includes(String(MAX_PUSH_PER_TASK)), 'C6 汇总里带具体条数（给数不给形容词）');
  ok(!r.sent[MAX_PUSH_PER_TASK]!.message.includes('已完成——'), 'C7 汇总**不冒充**那条被省掉的进展（不假装说了）');
  const eighth = pushTaskProgress(r.deps, 'task-C1', 'started');
  eq(eighth.push, false, 'C8 汇总之后再来的跃迁不推');
  ok(!eighth.push && eighth.reason === 'limit_reached', 'C9 原因记为 limit_reached');
  eq(r.sent.length, MAX_PUSH_PER_TASK + 1, 'C10 汇总只发一次（发送口不再增长）');
  const state = progressPushLedgerOf('task-C1');
  ok(state?.summarized === true && state?.count === MAX_PUSH_PER_TASK, 'C11 汇总不占"逐条"额度（count 仍是上限值）');
}

// ═════════════ D 证据缺失不推送且记录原因（P6） ═════════════
console.log('\n=== D 证据缺失（拿不到状态）：不推送，且原因入账 ===');
{
  __resetProgressPushLedger();
  const gone = recorder({ evidence: null });
  const v = pushTaskProgress(gone.deps, 'task-D1', 'completed', 'run-1');
  eq(v.push, false, 'D1 任务行取不到 ⇒ 不推');
  ok(!v.push && v.reason === 'no_evidence' && v.detail === 'task_row_missing', 'D2 原因记为 no_evidence/task_row_missing');
  eq(gone.sent.length, 0, 'D3 发送口零调用（没有瞎推一条）');
  eq(gone.skips.length, 1, 'D4 跳过原因真入账一次');

  __resetProgressPushLedger();
  const noStatus = recorder({ evidence: { title: '有名字但没状态', status: '' } });
  const v2 = pushTaskProgress(noStatus.deps, 'task-D2', 'started');
  ok(!v2.push && v2.reason === 'no_evidence' && v2.detail === 'status_unavailable', 'D5 拿不到状态 ⇒ 不推（原因 status_unavailable）');
  eq(noStatus.sent.length, 0, 'D6 发送口零调用');

  __resetProgressPushLedger();
  const noTitle = recorder({ evidence: { title: '   ', status: 'executing' } });
  const v3 = pushTaskProgress(noTitle.deps, 'task-D3', 'need_confirm', '要部署吗');
  ok(!v3.push && v3.reason === 'no_evidence' && v3.detail === 'title_missing', 'D7 拿不到任务名 ⇒ 不推（不编假名）');

  // 抛错也算"取不到"（不阻断主流程，但如实记因）
  __resetProgressPushLedger();
  const thrown = recorder();
  thrown.deps.lookupEvidence = () => { throw new Error('db locked'); };
  const v4 = pushTaskProgress(thrown.deps, 'task-D4', 'failed', 'boom');
  ok(!v4.push && v4.reason === 'no_evidence', 'D8 取证据抛错 ⇒ 按证据缺失处置（不抛给调用方）');
  eq(thrown.sent.length, 0, 'D9 发送口零调用');
}

// ═════════════ E 节流：只压"开始"，终态与"需确认"永不压 ═════════════
console.log('\n=== E 节流窗：只压 started（结果与需确认必须到达） ===');
{
  const state = { ...emptyProgressState(), count: 1, lastPushedAt: T0 };
  ok(shouldThrottle(state, 'started', T0 + 1_000) === true, 'E1 started 在 90s 窗内 ⇒ 节流');
  ok(shouldThrottle(state, 'started', T0 + PUSH_MIN_INTERVAL_MS) === false, 'E2 满窗即可推（边界不算窗内）');
  ok(shouldThrottle(state, 'completed', T0 + 1_000) === false, 'E3 completed 不被节流压掉');
  ok(shouldThrottle(state, 'failed', T0 + 1_000) === false, 'E4 failed 不被节流压掉');
  ok(shouldThrottle(state, 'need_confirm', T0 + 1_000) === false, 'E5 need_confirm 不被节流压掉（它挡着用户）');
  ok(shouldThrottle(emptyProgressState(), 'started', T0) === false, 'E6 从未推过 ⇒ 不节流');

  __resetProgressPushLedger();
  const r = recorder({ now: () => T0 });
  pushTaskProgress(r.deps, 'task-E1', 'started');
  const again = pushTaskProgress(r.deps, 'task-E1', 'need_confirm', '要发布吗');
  ok(again.push === true, 'E7 开始后 0 秒的"需你确认"照推（不被 started 的窗挡住）');
}

// ═════════════ E′ 文案：四句都说得出"是什么事 + 哪件任务" ═════════════
console.log('\n=== E′ 文案：一句一件事，带任务名，超长截断不吞尾巴 ===');
{
  const longTitle = `设备列表页三态与申请适配入口重排并补上「待真账号验证」的证据列（第 ${'很长'.repeat(20)} 号）`;
  const ev = { title: longTitle, status: 'executing' };
  ok(longTitle.length > 48, 'E′0 标本任务名确实超上限（否则截断断言是空的）');
  for (const stage of PROGRESS_STAGES) {
    const s = renderProgress({ stage, now: T0, evidence: ev, detail: '因为接口 502' });
    const needDetail = stage !== 'started'; // 「已开跑」不带因由（那是过程信号，一句话说完）
    ok(
      s.includes('…') && s.length < 200 && (!needDetail || s.includes('因为接口 502')),
      `E′ ${stage} 文案：任务名截断、因由保留`,
      s,
    );
  }
  const summary = renderSummary({ seen: ['started|', 'completed|run-1'], count: 2, lastPushedAt: T0, summarized: false });
  ok(summary.includes('2 条') && summary.includes('已说过：已开跑 · 已完成'), 'E′9 汇总列出"已说过哪几类"（不让人猜）');
  eq(applyPush(emptyProgressState(), { key: progressKey('started'), summary: false }, T0).count, 1, 'E′10 applyPush 逐条 +1');
}

// ═════════════ F 接线在册：四个真实出口 + 不新开出站端口 ═════════════
console.log('\n=== F 接线在册：开始/需确认/完成/失败都过判据；sendImMedia 计数不增 ===');
{
  const claim = RD('apps/worker-ant-desktop/src/main/core/exec-claim.ts');
  ok(claim.includes("pushTaskProgress(") && claim.includes("'started'"), 'F1 认领（开始）接入判据');
  const terminal = RD('apps/worker-ant-desktop/src/main/core/task-terminal.ts');
  ok(terminal.includes("'failed'") && terminal.includes('pushTaskProgress('), 'F2 失败唯一出口接入判据');
  const notify = RD('apps/worker-ant-desktop/src/main/core/im/im-notify.ts');
  ok(notify.includes("'need_confirm'"), 'F3 需你确认（介入暂停）接入判据');
  const aiTask = RD('apps/worker-ant-desktop/src/main/core/jobs/ai-task.ts');
  ok(aiTask.includes("'completed'") && aiTask.includes('due.runKey'), 'F4 完成（后置账）接入判据，且以 run 身份作去重键');

  // 不新开出站端口：`sendImMedia`（发件通路）在任何被改文件里都不许新增调用
  const sendMediaFiles = [
    'apps/worker-ant-desktop/src/main/core/im-progress-push.ts',
    'apps/worker-ant-desktop/src/main/core/im/progress-push.ts',
    'apps/worker-ant-desktop/src/main/core/exec-claim.ts',
    'apps/worker-ant-desktop/src/main/core/task-terminal.ts',
    'apps/worker-ant-desktop/src/main/core/jobs/ai-task.ts',
  ];
  const mediaHits = sendMediaFiles.map((f) => (RD(f).match(/sendImMedia/g) || []).length).reduce((a, b) => a + b, 0);
  eq(mediaHits, 0, 'F5 新增/改动文件里 sendImMedia 零调用（不新开出站端口）');
  // 判据模块不许自己发网络/读库（纯）：零 import
  const pureSrc = RD('apps/worker-ant-desktop/src/main/core/im-progress-push.ts');
  ok(!/^\s*import\s/m.test(pureSrc), 'F6 判据模块零 import（纯函数，rr 可裸跑）');
  ok(!pureSrc.includes('Date.now()'), 'F7 判据模块不读墙钟（now 由调用方传入）');
  const wiringSrc = RD('apps/worker-ant-desktop/src/main/core/im/progress-push.ts');
  ok(!wiringSrc.includes("from './im-notify.js'"), 'F8 接线层不 import 发信模块（无引用环；发送经 deps 注入）');
}

// ═════════════ G 上限/节流常量在源码里可读且带注释 ═════════════
console.log('\n=== G 常量可读且带注释（验收判据 2） ===');
{
  const src = RD('apps/worker-ant-desktop/src/main/core/im-progress-push.ts');
  ok(/\/\*\*[\s\S]*?\*\/\s*export const MAX_PUSH_PER_TASK/.test(src), 'G1 MAX_PUSH_PER_TASK 上方有说明注释');
  ok(/\/\*\*[\s\S]*?\*\/\s*export const PUSH_MIN_INTERVAL_MS/.test(src), 'G2 PUSH_MIN_INTERVAL_MS 上方有说明注释');
  ok(src.includes('90 秒') || src.includes('90_000'), 'G3 节流窗的数值依据写在注释里（不是裸数字）');
}

console.log(`\nPASS rr_zx_20261208_4_s3: ${pass} 通过 / ${fail} 失败\n`);
if (fail > 0) process.exitCode = 1;
