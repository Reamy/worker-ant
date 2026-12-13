import fs from 'node:fs';
import path from 'node:path';
import type { RrHarness } from '../rr_zx_20261203_5.js';
import { stripKeepingLines } from '../lib/rr-pins.js';
// 直引生产实现：被删/改名即编译期失败（承本仓“直引真源”纪律）。
import { advanceProgressAt } from '../../apps/worker-ant-desktop/renderer/src/lib/exec-view.js';
import { nextActionForTask, STALL_AFTER_MS } from '../../apps/worker-ant-desktop/src/main/core/next-action.js';

/** S1「显」：详情页进展时刻实时化 + 父等子首行。 */
export function runS1(h: RrHarness): void {
  console.log('\n=== S1 显：详情页进展时刻实时化 ===');

  // ── 1. advanceProgressAt 纯函数：只前进、不倒退、坏时刻不覆盖 ──────────────────
  const ev = '2026-12-03T04:50:30.000Z';
  const later = '2026-12-03T04:51:00.000Z';
  const earlier = '2026-12-03T04:50:00.000Z';
  h.eq(advanceProgressAt(null, ev), ev, '无旧值时采用事件时刻');
  h.eq(advanceProgressAt(undefined, ev), ev, '旧值为 undefined 时采用事件时刻');
  h.eq(advanceProgressAt(later, ev), later, '旧事件不倒退（prev 较新保留）');
  h.eq(advanceProgressAt(earlier, ev), ev, '新事件推进（0→1 前进断言）');
  h.eq(advanceProgressAt(earlier, 'not-a-time'), earlier, '坏事件时刻不覆盖已有值');
  h.eq(advanceProgressAt(ev, ev), ev, '时刻相等时保留');

  // ── 2. nextActionForTask：父 stalled 但子任务在跑 ⇒ 说“等子” ──────────────────
  const base = { status: 'executing' as const, execState: 'live' as const, progressAgeMs: STALL_AFTER_MS };
  const waiting = nextActionForTask({ ...base, runningChildren: 2 });
  h.eq(waiting.key, 'task.waiting_children', 'stalled + 2 个子任务在跑 ⇒ waiting_children');
  h.ok(waiting.headline.includes('2'), 'waiting_children 首行点明子任务数', waiting.headline);
  h.eq(nextActionForTask({ ...base, runningChildren: 0 }).key, 'task.stalled', 'stalled + 无子在跑 ⇒ 既有 stalled');
  h.eq(nextActionForTask({ ...base, runningChildren: null }).key, 'task.stalled', 'stalled + 子数未知 ⇒ 既有 stalled');
  h.eq(nextActionForTask({ ...base, runningChildren: 2, progressAgeMs: 1000 }).key, 'task.running', '未到阈值不误报等子');

  // ── 3. 静态扫面：接线在 hook 一处（先剥注释，按语句形状而非行号） ────────────
  const detailPath = path.join(h.root, h.A, 'renderer/src/pages/TaskDetailPage.tsx');
  const hookPath = path.join(h.root, h.A, 'renderer/src/hooks/useLiveProgress.ts');
  const naPath = path.join(h.root, h.A, 'src/main/core/next-action.ts');

  const hookCode = stripKeepingLines(fs.readFileSync(hookPath, 'utf-8')).join('\n');
  h.ok(hookCode.includes('advanceProgressAt'), 'hook 推进 lastProgressAt 的唯一纯函数在册');
  h.ok(hookCode.includes("type === 'task.step_finished'"), 'step_finished 事件推进');
  h.ok(hookCode.includes("type === 'task.heartbeat'"), 'heartbeat 事件推进');
  h.ok(/type === 'task\.status_changed'[\s\S]{0,80}?executing/.test(hookCode), 'status_changed(executing/running) 推进');

  const detailCode = stripKeepingLines(fs.readFileSync(detailPath, 'utf-8')).join('\n');
  h.ok(detailCode.includes('useLiveProgress(activeTaskId, task?.status, setLastProgressAt)'), '详情页接上 useLiveProgress');
  h.ok(
    detailCode.includes('progressAgeMs: ageMsOf(lastProgressAt, nowTick)'),
    '详情页仍用 ageMsOf(lastProgressAt, nowTick) 计算进展时长',
  );
  h.ok(
    detailCode.includes('const runningChildrenCount = familyChildren.filter((c) => presentTaskStatus(c.status).flags.isRunningNow).length'),
    '详情页把在跑子任务数按呈现真源 isRunningNow 算一处',
  );
  h.ok(
    /runningChildren: runningChildrenCount,/.test(detailCode),
    '详情页把在跑子任务数喂给 nextActionForTask',
  );

  const naCode = stripKeepingLines(fs.readFileSync(naPath, 'utf-8')).join('\n');
  h.ok(naCode.includes('runningChildren'), 'next-action 读取 runningChildren');
  h.ok(naCode.includes('task.waiting_children'), 'next-action 有 waiting_children 分型');
}
