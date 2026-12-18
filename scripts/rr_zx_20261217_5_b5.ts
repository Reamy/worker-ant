/**
 * zx_20261217_5 B5 受控回归：口径、注释、噪声与数据/提示清理。
 *
 * 覆盖：
 *   A M-06 position-coverage 头注更新为复核实测数字（不再把 17% 当当前真值）。
 *   B M-01 形态日志字段改名 `calibratedBefore`（避免与最终 archetype 自相矛盾）。
 *   C M-22 等待中后台作业仍活告知语：`leftoverWaitNotice`（自动恢复、无需操作；不再说保持暂停）；
 *     task-scheduler 接线同一函数。
 *   D M-29 im-notify 无来源会话跳过降为 info。
 *   E M-30 `updatedMilestoneContext` 重算旧字段（S1–S7 残留 → 空；缺子任务如实列出；无键不改）。
 *   F M-28 `claimedArtifactReceipt` 汇总新登记 / 沿用既有归属 / 其他跳过；两出口接线。
 *   G M-05/M-23 规划引导串含源码/git log 核实要求与 UI 基线回归要求；agent-executor < 4000 行。
 *
 * 纪律：零网络 / 零 electron；不以真实墙钟为判据；断言文案不含失败字形。
 */
import fs from 'node:fs';
import path from 'node:path';
import { checkBuildPins, stripKeepingLines } from './lib/rr-pins.js';
import { leftoverWaitNotice } from '../apps/worker-ant-desktop/src/main/core/background-jobs.js';
import { updatedMilestoneContext } from '../apps/worker-ant-desktop/src/main/core/plan-milestone-backfill.js';
import { claimedArtifactReceipt } from '../apps/worker-ant-desktop/src/main/core/task-artifacts.js';

let pass = 0;
let fail = 0;
function ok(cond: boolean, label: string, detail?: string): void {
  if (cond) { pass++; console.log(`  ok ${label}${detail ? ` — ${detail}` : ''}`); }
  else { fail++; console.error(`  FAIL ${label}${detail ? ` — ${detail}` : ''}`); }
}
function eq<T>(actual: T, expected: T, label: string): void {
  ok(actual === expected, label, `actual=${String(actual)} expected=${String(expected)}`);
}
const ROOT = path.join(__dirname, '..');
const CODE = (rel: string): string =>
  stripKeepingLines(fs.readFileSync(path.join(ROOT, rel), 'utf-8')).join('\n');
const MAIN = 'apps/worker-ant-desktop/src/main/core';

function sectionA(): void {
  console.log('\n【A】M-06 岗位覆盖头注');
  const pc = fs.readFileSync(path.join(ROOT, `${MAIN}/position-coverage.ts`), 'utf-8');
  ok(pc.includes('2026-12-17 复核实测') && pc.includes('663') && pc.includes('287') && pc.includes('98.1%'),
    'A1 头注含 2026-12-17 复核实测数字（663/287/98.1%）');
  ok(pc.includes('勿把本头注当当前真值'), 'A2 明示数字会变、勿当头注真值');
}

function sectionB(): void {
  console.log('\n【B】M-01 形态日志字段');
  const ae = CODE(`${MAIN}/agent-executor.ts`);
  ok(ae.includes('calibratedBefore: calibrated'), 'B1 日志字段改名 calibratedBefore（与最终 archetype 区分）');
  ok(ae.includes('rawArchetype') && ae.includes("'任务类型(最终形态)'"), 'B2 仍保留 rawArchetype 与最终形态日志');
  ok(!ae.includes('archetype, rawArchetype, calibrated, source: decision.source'), 'B3 旧自相矛盾键名已移除');
}

function sectionC(): void {
  console.log('\n【C】M-22 leftover 等待告知语');
  const msg = leftoverWaitNotice('job-123', 'leftover', 'node scripts/run-rr-all.mjs --keep');
  ok(msg.includes('[后台作业仍在运行]') && msg.includes('job-123') && msg.includes('leftover'), 'C1 保留作业号/状态');
  ok(msg.includes('退出后将自动恢复') && msg.includes('无需操作'), 'C2 明示退出后自动恢复、无需操作', msg);
  ok(!msg.includes('任务保持暂停') && !msg.includes('请到「活动 → 后台进程」停止它'), 'C3 去掉误导性的「保持暂停/请停止它」');
  ok(msg.includes('如需中止可到「活动 → 后台进程」停止'), 'C4 仍给中途中止路径');
  const sched = CODE(`${MAIN}/task-scheduler.ts`);
  ok(sched.includes('leftoverWaitNotice(r.job_id, r.status, r.command)'), 'C5 task-scheduler 接线同一话术函数');
  ok(!sched.includes('任务保持暂停；请到'), 'C6 task-scheduler 旧文案已移除');
}

function sectionD(): void {
  console.log('\n【D】M-29 im-notify 跳过日志降级');
  const n = CODE(`${MAIN}/im/im-notify.ts`);
  ok(/log\.info\(\{\s*taskId: shortId\(taskId\),\s*kind: 'primary_deliverable',\s*outcome: 'skipped',\s*detail: 'no_origin_session'\s*\}/.test(n),
    'D1 no_origin_session 跳过日志为 log.info');
  ok(!/log\.warn\(\{\s*taskId: shortId\(taskId\),\s*kind: 'primary_deliverable',\s*outcome: 'skipped',\s*detail: 'no_origin_session'\s*\}/.test(n),
    'D2 不再用 log.warn 记该预期跳过');
}

function sectionE(): void {
  console.log('\n【E】M-30 规划 context 旧字段刷新');
  const stale = { plan_milestones_registered: true, milestones_without_child_tasks: ['S1', 'S2', 'S3', 'S4', 'S5', 'S6', 'S7'] };
  const titles = ['S1 节点可达快照', 'S2 按需拉卡免手填', 'S3 设备控制失败收口', 'S4 IM 家居意图入口', 'S5 收口：全量回归'];
  const next = updatedMilestoneContext(stale, ['S1', 'S2', 'S3', 'S4', 'S5'], titles);
  eq(JSON.stringify(next.milestones_without_child_tasks), '[]', 'E1 全部有同名子任务 ⇒ 刷为 []');
  ok(next.plan_milestones_registered === true, 'E2 其它键原样保留');
  const partial = updatedMilestoneContext(stale, ['S1', 'S2'], ['S1 节点可达快照']);
  eq(JSON.stringify(partial.milestones_without_child_tasks), '["S2"]', 'E3 缺同名子任务的如实列出');
  const noKey = { plan_milestones_registered: true };
  eq(updatedMilestoneContext(noKey, ['S1'], []), noKey, 'E4 无该字段 ⇒ 原样返回不改');
  const bf = CODE(`${MAIN}/plan-milestone-backfill.ts`);
  ok(bf.includes('updatedMilestoneContext(ctx, board, titles)') && bf.includes('UPDATE wa_tasks SET context_json = ? WHERE id = ?'),
    'E5 backfill 回填后写回刷新值');
}

function sectionF(): void {
  console.log('\n【F】M-28 交付物对账汇总回执');
  const r1 = claimedArtifactReceipt({
    created: 3,
    skipped: [{ path: 'a', reason: 'registered' }, { path: 'b', reason: 'registered' }, { path: 'c', reason: 'probe' }],
    ids: ['1', '2', '3'],
    plan: { projectId: 'p', candidates: [], entries: [] },
  });
  ok(!!r1 && r1.includes('[产出对账]') && r1.includes('新登记 3 件'), 'F1 含新登记数', r1 ?? '');
  ok(!!r1 && r1.includes('沿用既有交付物归属 2 件') && r1.includes('不夺归属') && r1.includes('wa_task_files'),
    'F2 如实说明沿用既有归属不夺归属');
  ok(!!r1 && r1.includes('跳过 1 件'), 'F3 其它跳过数如实列出');
  const r2 = claimedArtifactReceipt({
    created: 0, skipped: [{ path: 'c', reason: 'probe' }], ids: [],
    plan: { projectId: 'p', candidates: [], entries: [] },
  });
  eq(r2, null, 'F4 无新登记且无沿用归属 ⇒ null（不刷空话）');
  const r3 = claimedArtifactReceipt({
    created: 0, skipped: [{ path: 'a', reason: 'registered' }], ids: [],
    plan: { projectId: 'p', candidates: [], entries: [] },
  });
  ok(!!r3 && r3.includes('新登记 0 件') && r3.includes('沿用既有交付物归属 1 件'), 'F5 仅沿用归属也出回执（账面完整）');
  const ef = CODE(`${MAIN}/exec-finalize.ts`);
  const ae = CODE(`${MAIN}/agent-executor.ts`);
  ok(ef.includes('claimedArtifactReceipt(bf)') && ae.includes('claimedArtifactReceipt(bf)'), 'F6 finalize_task / run_close 两出口同源调用');
}

function sectionG(): void {
  console.log('\n【G】M-05/M-23 规划引导加固 + 行数');
  const ae = CODE(`${MAIN}/agent-executor.ts`);
  ok(ae.includes('写方案硬要求（zx_20261217_5 B5）'), 'G1 规划引导串含本轮硬要求');
  ok(ae.includes('每条「缺口」必须实读当前源码/符号并核对近期 git log') && ae.includes('已落地复核'),
    'G2 要求实读源码+git log 核实、已落地项不得列待实施');
  ok(ae.includes('rr_zx_20261208_1_s1') && ae.includes('rr_zx_20261202_5_s7') && ae.includes('renderer 页面'),
    'G3 要求涉 renderer 里程碑验收含既有 UI 基线回归');
  const lines = fs.readFileSync(path.join(ROOT, `${MAIN}/agent-executor.ts`), 'utf-8').split('\n').length;
  ok(lines < 4000, 'G4 执行体仍 < 4000 行', `lines=${lines}`);
}

function main(): void {
  console.log('== zx_20261217_5 B5: 口径/注释/噪声/数据清理 ==');
  checkBuildPins(ok);
  sectionA();
  sectionB();
  sectionC();
  sectionD();
  sectionE();
  sectionF();
  sectionG();
  console.log(`\n[rr_zx_20261217_5_b5] ${pass} passed, ${fail} failed`);
  if (fail > 0) process.exit(1);
}

main();
