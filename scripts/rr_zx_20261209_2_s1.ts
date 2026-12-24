/**
 * zx_20261209_2 S1 受控回归：任务详情耗时按 UTC 解析（F1）。
 *
 * 根因：库内时间列是 UTC 且**不带 `Z`**，页面直接 `Date.parse` 会按本地时区解析 ⇒ 差 8 小时
 *   （真实 11 分 46 秒被算成 8.19 小时）。本套件钉死：
 *   · `elapsedMsBetweenDbTimes` 对无时区串按 UTC 解析（固定时刻，不依赖本机时区/墙钟）；
 *   · 反证不再是 ~8 小时量级；
 *   · ISO 带 `Z` 照常解析；空/非法 → null；在跑用 now、终态用 endedAt；负值夹 0；
 *   · 静态扫描：TaskDetailPage 不再裸 `Date.parse(String(task.created_at/updated_at))`，且已接本函数。
 * 纪律：断言文案不含成功/失败字形；固定时刻，不读墙钟。
 */
import fs from 'node:fs';
import path from 'node:path';
import { checkBuildPins } from './lib/rr-pins.js';
import { elapsedMsBetweenDbTimes } from '../apps/worker-ant-desktop/src/main/core/task-first-screen.js';

import { installTaskDetailSourceRedirect } from './lib/task-detail-src.js';
installTaskDetailSourceRedirect();

let pass = 0;
let fail = 0;
function ok(cond: boolean, label: string, detail?: string): void {
  if (cond) { pass++; console.log(`  ok ${label}${detail ? ` — ${detail}` : ''}`); }
  else { fail++; console.error(`  FAIL ${label}${detail ? ` — ${detail}` : ''}`); }
}

const ROOT = path.join(__dirname, '..');
const PAGE = path.join(ROOT, 'apps/worker-ant-desktop/renderer/src/pages/TaskDetailPage.tsx');
const CORE = path.join(ROOT, 'apps/worker-ant-desktop/src/main/core/task-first-screen.ts');

function main(): void {
  console.log('\n【S1】任务详情耗时按 UTC 解析');
  checkBuildPins(ok);

  // ── 1. 固定时刻：无时区 UTC 串 → now（在跑） ─────────────────────────
  const NOW = Date.parse('2026-12-09T05:02:06Z');
  const running = elapsedMsBetweenDbTimes('2026-12-09 04:50:26', null, NOW);
  ok(running === 700000, '无时区 UTC 串 → now：11 分 40 秒（700000ms）', `实测 ${running}`);
  ok(running !== null && running < 3_600_000, '反证不再是 ~8 小时量级（< 1 小时）', `实测 ${running}`);

  // ── 2. ISO 带 `Z` 照常解析（同一真源两形态）─────────────────────────
  const iso = elapsedMsBetweenDbTimes('2026-12-09T04:50:26Z', null, NOW);
  ok(iso === 700000, 'ISO 带 Z 入参照常解析（700000ms）', `实测 ${iso}`);

  // ── 3. 终态：用 endedAt 而非 now ────────────────────────────────────
  const ended = elapsedMsBetweenDbTimes('2026-12-09 04:50:26', '2026-12-09 05:44:39', NOW);
  ok(ended === 3_253_000, '终态 created→updated：54 分 13 秒（3253000ms）', `实测 ${ended}`);

  // ── 4. 取不到就 null（不补 0）───────────────────────────────────────
  ok(elapsedMsBetweenDbTimes(null, null, NOW) === null, 'created 为空 → null');
  ok(elapsedMsBetweenDbTimes(undefined, null, NOW) === null, 'created undefined → null');
  ok(elapsedMsBetweenDbTimes('', null, NOW) === null, 'created 空串 → null');
  ok(elapsedMsBetweenDbTimes('not-a-time', null, NOW) === null, 'created 非法串 → null');
  ok(elapsedMsBetweenDbTimes('2026-12-09 04:50:26', 'garbage', NOW) === null, 'ended 非法串 → null（不退回 now）');
  ok(elapsedMsBetweenDbTimes('2026-12-09 04:50:26', null, NaN) === null, 'nowMs 非数 → null');

  // ── 5. 负值夹到 0（时钟回拨/串序）─────────────────────────────────
  const negative = elapsedMsBetweenDbTimes('2026-12-09 05:02:06', null, NOW);
  ok(negative === 0, 'end 早于 start → 夹到 0', `实测 ${negative}`);

  // ── 6. 静态接线：页面已删裸 Date.parse、已接本函数 ───────────────────
  const pageText = fs.readFileSync(PAGE, 'utf-8');
  ok(!pageText.includes('Date.parse(String(task.created_at))'), 'TaskDetailPage 不再裸解析 created_at');
  ok(!pageText.includes('Date.parse(String(task.updated_at))'), 'TaskDetailPage 不再裸解析 updated_at');
  ok(pageText.includes('elapsedMsBetweenDbTimes'), 'TaskDetailPage 已调用 elapsedMsBetweenDbTimes');

  // ── 7. 静态真源：纯函数从 parseDbTime 派生（不造第二份时区逻辑）─────────
  const coreText = fs.readFileSync(CORE, 'utf-8');
  ok(/export function elapsedMsBetweenDbTimes/.test(coreText), 'task-first-screen 导出 elapsedMsBetweenDbTimes');
  ok(/import\s*\{[^}]*parseDbTime[^}]*\}\s*from\s*'@worker-ant\/shared-types'/.test(coreText), '耗时解析复用 @worker-ant/shared-types 的 parseDbTime 真源');

  console.log(`\n汇总：${pass} 通过 / ${fail} 失败`);
  if (fail > 0) process.exit(1);
}

main();
