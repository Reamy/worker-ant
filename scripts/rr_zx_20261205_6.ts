/**
 * zx_20261205_6「见·真·账」受控回归。
 *
 * A 暂停事件 → 渲染层合并 reason/note + paused reload（不再等手刷）
 * B displayTokens = max(live, ctx)（暂停不丢 live 7.96M）
 * C 后台作业卡在暂停时立即重取
 * D contribution stale/after_files + 验收证据注明“非最终状态”
 * E 验收已过但被迫收尾 ⇒ 「验收已过·被迫收尾」（值不改，只改显示）
 * F finishBackgroundYield/finishRunTimeout 暂停前落 tokens_used/cost_used
 * G 世界模型 data/ WARN 收窄（_probe/logs/db-shm|wal/__pycache__）
 *
 * 判据读去注释后的代码；断言文案不含失败字形。
 */
import fs from 'node:fs';
import path from 'node:path';
import { checkBuildPins, stripKeepingLines } from './lib/rr-pins.js';

import { installTaskDetailSourceRedirect } from './lib/task-detail-src.js';
installTaskDetailSourceRedirect();

let pass = 0;
let fail = 0;
function ok(cond: boolean, label: string, detail?: string): void {
  if (cond) {
    pass++;
    console.log(`  ok ${label}`);
  } else {
    fail++;
    console.error(`  FAIL ${label}${detail ? ` — ${detail}` : ''}`);
  }
}
const root = path.join(__dirname, '..');
const readCode = (p: string): string => stripKeepingLines(fs.readFileSync(path.join(root, p), 'utf-8')).join('\n');
const A = 'apps/worker-ant-desktop';
const R = `${A}/renderer/src`;

async function main(): Promise<void> {
  console.log('\n【A】暂停事件 → 渲染层');
  {
    const pause = readCode(`${A}/src/main/core/pause-task.ts`);
    ok(/\.\.\.\(effectiveNote \? \{ note: effectiveNote \} : \{\}\)/.test(pause), 'A1 pause 事件带 note');
    ok(/reason,\n\s+\.\.\.\(effectiveNote/.test(pause), 'A2 reason 仍在事件里');
    const page = readCode(`${R}/pages/TaskDetailPage.tsx`);
    ok(/mergeStatusEvent\(prev, activeTaskId, ns, event\.reason, event\.note\)/.test(page), 'A3 页面调用暂停合并纯函数');
    const merge = readCode(`${R}/lib/task-status-event.ts`);
    ok(/c\.pause_reason = String\(reason \|\| ''\)/.test(merge), 'A4 合并 reason 进 pause_reason');
    ok(/ns === 'paused' \|\| ns === 'archived'/.test(page) || /ns === 'archived' \|\| ns === 'paused'/.test(page), 'A5 paused 触发 loadProject');
    ok(/c\.pause_note = String\(note\)/.test(merge) && /delete c\.pause_note/.test(merge), 'A6 note 并入/清空 pause_note');
    // zx_20261208_4 S1：暂停判定改由呈现真源 `presentTaskStatus(...).flags.isPaused` 派生（同一读点仍在）。
    ok(/const pauseNote = statusView\.flags\.isPaused \? recordedPauseNote/.test(page) && /\{pauseNote && <p/.test(page), 'A7 横幅显示 pause_note（既有读点）');
    // 纯函数行为：合并两格、保留兄弟键、非暂停不碰
    const { mergeStatusEvent } = await import('../apps/worker-ant-desktop/renderer/src/lib/task-status-event.js');
    const t0 = { id: 't1', status: 'executing', context_json: JSON.stringify({ keep: 1, pause_reason: 'old' }) };
    const t1 = mergeStatusEvent(t0, 't1', 'paused', 'waiting_background_job', '等待后台作业 x');
    const c1 = JSON.parse(String(t1?.context_json));
    ok(t1?.status === 'paused' && c1.pause_reason === 'waiting_background_job' && c1.pause_note === '等待后台作业 x' && c1.keep === 1, 'A7b 暂停合并保留兄弟键');
    const t2 = mergeStatusEvent(t0, 't1', 'executing', 'whatever');
    ok(t2?.status === 'executing' && JSON.parse(String(t2?.context_json)).pause_reason === 'old', 'A7c 非暂停不碰上下文');
    ok(mergeStatusEvent(t0, 'other', 'paused', 'x') === t0, 'A7d 非当前任务原样返回');
    ok(/ctx\.pause_note = effectiveNote/.test(pause), 'A8 pauseTask 落 $.pause_note');
    const claim = readCode(`${A}/src/main/core/exec-claim.ts`);
    ok(/'\$\.pause_reason', '\$\.pause_note'/.test(claim), 'A9 认领清 pause_reason + pause_note');
  }

  console.log('\n【B】displayTokens');
  {
    const v = readCode(`${R}/hooks/useExecutionView.ts`);
    ok(/const liveTok = liveStatus\?\.totalTokens != null \? Number\(liveStatus\.totalTokens\) : NaN/.test(v), 'B1 取 live');
    ok(/Math\.max\(liveTok, ctxTok\)/.test(v), 'B2 live 与 ctx 取大');
    ok(!/executingNow && liveStatus\?\.totalTokens != null \? Number\(liveStatus\.totalTokens\) : \(tokensUsed \|\| 0\)/.test(v), 'B3 旧“非执行丢 live”写法已移除');
  }

  console.log('\n【C】后台作业卡');
  {
    const card = readCode(`${R}/components/task/TaskBackgroundJobs.tsx`);
    // zx_20261212_1 P1-a（A-F11）：不再只在 paused 时取——任意 status/pauseReason 变化都重取（补 paused→executing）。
    ok(!/if \(status === 'paused'\) void load\(\);/.test(card) && /void load\(\);/.test(card) && /\[status, pauseReason, load\]/.test(card),
      'C1 任意状态变化即刻重取（F11：不再只在 paused 时取）');
    ok(/\[status, pauseReason, load\]/.test(card), 'C2 依赖含 status/pauseReason');
  }

  console.log('\n【D】contribution stale');
  {
    const att = readCode(`${A}/src/main/core/deliverable-attribution.ts`);
    ok(/stale\?: boolean/.test(att) && /after_files\?: number/.test(att), 'D1 形状含 stale/after_files');
    ok(/export function markContributionStale/.test(att), 'D2 标记函数');
    ok(/last_at > datetime\(\?\)/.test(att), 'D3 以 last_at > datetime(at) 为判据（ISO/空格同形比较）');
    const close = readCode(`${A}/src/main/core/exec-close.ts`);
    ok(/markContributionStale\(db, taskId\)/.test(close), 'D4 run close 调用');
    const ev = readCode(`${A}/src/main/core/exec-evidence.ts`);
    ok(/非最终状态/.test(ev) && /after_files/.test(ev), 'D5 验收证据注明非最终状态');
  }

  console.log('\n【E】验收已过·被迫收尾');
  {
    const page = readCode(`${R}/pages/TaskDetailPage.tsx`);
    ok(/验收已过·被迫收尾/.test(page), 'E1 任务头徽标');
    ok(/goal_evidence === 'acceptance_passed'/.test(page) && /premature === true/.test(page), 'E2 判据=验收通过且 premature');
    const ms = readCode(`${R}/components/task/TaskMilestones.tsx`);
    ok(/验收已过·被迫收尾/.test(ms) && /x\.acceptance_verified === 1 && capped/.test(ms), 'E3 里程碑徽标');
    ok(/label: capped \? '未达成收口' : '目标未达成'/.test(ms), 'E4 非验收通过仍显示原口径（反证）');
  }

  console.log('\n【F】让出/超时落用量');
  {
    const sb = readCode(`${A}/src/main/core/exec-stop-branches.ts`);
    ok(/function persistPauseUsage/.test(sb), 'F1 落用量函数');
    ok(/'\$\.tokens_used'/.test(sb) && /'\$\.cost_used'/.test(sb), 'F2 写 tokens_used/cost_used');
    ok(/persistPauseUsage\(db, taskId, usage\);\n\s+pauseTask\(db, \{ taskId, reason: PAUSE_REASON_RUN_TIMEOUT/.test(sb), 'F3 timeout 先落再暂停');
    ok(/persistPauseUsage\(db, taskId, usage\);\n\s+pauseTask\(db, \{ taskId, reason: PAUSE_REASON_WAITING_BACKGROUND_JOB/.test(sb), 'F4 yield 先落再暂停');
    const ae = readCode(`${A}/src/main/core/agent-executor.ts`);
    ok(/finishRunTimeout\(db, taskId, runTimeoutMs, stepCount, logger, \{ tokensUsed: totalTokensUsed, costUsed: totalCostUsed \}\)/.test(ae), 'F5 timeout 调用传累计');
    ok(/finishBackgroundYield\(db, taskId, stepCount, backgroundYield\.take\(\), logger, \{ tokensUsed: totalTokensUsed, costUsed: totalCostUsed \}\)/.test(ae), 'F6 yield 调用传累计');
  }

  console.log('\n【G】世界模型 WARN 收窄');
  {
    const ws = readCode(`${A}/src/main/core/world-snapshot.ts`);
    ok(ws.includes('_probe[^/]*[\\/]'), 'G1 排除 _probe*');
    ok(ws.includes('logs[\\/]'), 'G2 排除 logs/');
    ok(/\.db-\(\?:shm\|wal\)\$/.test(ws), 'G3 排除 db-shm/wal');
    ok(/__pycache__/.test(ws), 'G4 排除 __pycache__');
    ok(/非沙箱文件/.test(ws), 'G5 真生产写入仍 WARN');
  }

  console.log('\n【H】里程碑缺口不把「依赖：Sx」当承诺');
  {
    const { declaredMilestones } = await import('../apps/worker-ant-desktop/src/main/core/task-accounting.js');
    ok(declaredMilestones('S5 费用', '**依赖**：S4\n请实施 S5', ['S']).length === 0, 'H1 依赖行不算声明');
    ok(JSON.stringify(declaredMilestones('S5 费用', '见 S4 的产物', ['S'])) === JSON.stringify(['S4']), 'H2 非依赖行仍算声明（反证）');
    ok(declaredMilestones('S5 费用', '**依赖**：S4', ['S']).length === 0, 'H3 自身/依赖均扣除');
  }

  checkBuildPins(ok, { distDir: path.join(root, 'apps/worker-ant-desktop/dist') });

  console.log(`\n结果: ${pass} 通过, ${fail} 失败`);
  if (fail > 0) process.exit(1);
}

main().catch((e) => { console.error(e); process.exit(1); });
