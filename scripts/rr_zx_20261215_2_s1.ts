// zx_20261215_2 S1 受控回归（主线一·定时任务）：cron/interval 到点判定纯函数引擎直跑真实现。
//
// 覆盖（全部直跑 schedule-engine.ts 真实现，不 mock）：
//   · G1 parseCron：合法（`*/5 * * * *`）解析成功；非法（`61 * * * *`、段数错、步进 0）回 ok:false；
//       区间/列表/步进字段展开正确；dow 的 7 归一到 0。
//   · G2 nextRunAfter：`0 9 * * 1` 在周一 08:00 ⇒ 下周一/当天 09:00；跨周、分钟步进、dom 命中。
//   · G3 advance：`*/5` 下 10:03 ⇒ 10:05（**不是 10:08**，回到 cron 网格）；恰在触发点 10:05 ⇒ 10:10（同分不重复）。
//   · G4 isDue：nextRunAt<=now ⇒ true；nextRunAt>now ⇒ false。
//   · G5 dom/dow「任一命中」：`0 9 13 * 1`（每月 13 号 **或** 每周一）两侧各命中一次。
//   · G6 interval 等价推进 + WA_SCHEDULES_DDL 可建表可读写（rr 夹具同引这一份 DDL，不手抄）。
//   · G7 静态 grep 口径：schedule-engine.ts 四处导出函数（parseCron/nextRunAfter/advance/isDue）在位。
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  parseCron,
  nextRunAfter,
  advance,
  isDue,
  intervalSecondsToCron,
  WA_SCHEDULES_DDL,
} from '../apps/worker-ant-desktop/src/main/core/schedule-engine.js';

let pass = 0;
let fail = 0;
function ok(cond: boolean, label: string, detail?: string): void {
  if (cond) {
    pass += 1;
    console.log(`  ok ${label}${detail ? ` — ${detail}` : ''}`);
  } else {
    fail += 1;
    console.error(`  FAIL ${label}${detail ? ` — ${detail}` : ''}`);
  }
}
function eq(actual: unknown, expect: unknown, label: string): void {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expect);
  ok(a === e, label, `${a} vs ${e}`);
}

/** 本地时区构造 Date（month 1-based，便于对照人读标本）。 */
const dt = (y: number, m: number, d: number, hh: number, mm: number, ss = 0): Date =>
  new Date(y, m - 1, d, hh, mm, ss, 0);
/** 断言两个时刻相等（失败时把两侧的人读时刻一并打出）。 */
function eqTime(actual: Date, expect: Date, label: string): void {
  const a = actual.getTime();
  const e = expect.getTime();
  ok(a === e, label, `${actual.toISOString()}(${a}) vs ${expect.toISOString()}(${e})`);
}

function groupG1(): void {
  // 合法
  const ok5 = parseCron('*/5 * * * *');
  ok(ok5.ok, 'G1-1 parseCron("*/5 * * * *") 合法');
  if (ok5.ok) {
    eq([...ok5.field.minutes].sort((a, b) => a - b), [0, 5, 10, 15, 20, 25, 30, 35, 40, 45, 50, 55],
      'G1-2 */5 分钟段展开为 0,5,10,…,55');
  }
  // 非法：分钟越界
  const bad61 = parseCron('61 * * * *');
  ok(!bad61.ok, 'G1-3 parseCron("61 * * * *") 回错（61 越界）', bad61.ok ? '' : bad61.error);
  // 非法：段数不对
  const badLen = parseCron('0 9 * *');
  ok(!badLen.ok, 'G1-4 parseCron 段数非 5 回错', badLen.ok ? '' : badLen.error);
  // 非法：步进 0
  const badStep = parseCron('*/0 * * * *');
  ok(!badStep.ok, 'G1-5 parseCron 步进 0 回错', badStep.ok ? '' : badStep.error);

  // dom 的 */5 从 1 起步（非 0）
  const domStep = parseCron('0 0 */5 * *');
  if (domStep.ok) {
    eq([...domStep.field.daysOfMonth].sort((a, b) => a - b), [1, 6, 11, 16, 21, 26, 31],
      'G1-6 dom 的 */5 从 1 起步={1,6,11,16,21,26,31}');
  } else ok(false, 'G1-6 dom */5 应解析成功', domStep.error);

  // dow 的 7 归一到 0（0/7 同为周日）
  const dow = parseCron('0 9 * * 7');
  if (dow.ok) {
    ok(dow.field.daysOfWeek.has(0) && !dow.field.daysOfWeek.has(7),
      'G1-7 dow 的 7 归一为 0（与 Date.getDay 对齐）',
      `daysOfWeek=${[...dow.field.daysOfWeek].join(',')}`);
  } else ok(false, 'G1-7 dow=7 应解析成功', dow.error);

  // 区间 + 列表
  const range = parseCron('15-20,45 9 * * 1');
  if (range.ok) {
    eq([...range.field.minutes].sort((a, b) => a - b), [15, 16, 17, 18, 19, 20, 45],
      'G1-8 区间+列表展开 {15..20,45}');
  } else ok(false, 'G1-8 区间+列表应解析成功', range.error);
}

function groupG2(): void {
  // 周一是 2026-12-14（Date.getDay()===1 恒真，与运行环境时区无关）
  ok(dt(2026, 12, 14, 8, 0).getDay() === 1, 'G2-0 确认标本基准：2026-12-14 是周一');
  eqTime(nextRunAfter('0 9 * * 1', dt(2026, 12, 14, 8, 0)), dt(2026, 12, 14, 9, 0),
    'G2-1 nextRunAfter("0 9 * * 1", 周一08:00) ⇒ 周一09:00');
  // 跨周：周日 23:00 的下一个「周一 09:00」是下周一
  eqTime(nextRunAfter('0 9 * * 1', dt(2026, 12, 13, 23, 0)), dt(2026, 12, 14, 9, 0),
    'G2-2 周日 23:00 ⇒ 下周一 09:00（跨周）');
  // 分钟步进：*/15 在 10:07 ⇒ 10:15
  eqTime(nextRunAfter('*/15 * * * *', dt(2026, 12, 14, 10, 7)), dt(2026, 12, 14, 10, 15),
    'G2-3 */15 分钟步进 10:07 ⇒ 10:15');
  // 边界：恰在触发点（周一 09:00）⇒ 应推下一周（严格大于）
  eqTime(nextRunAfter('0 9 * * 1', dt(2026, 12, 14, 9, 0)), dt(2026, 12, 21, 9, 0),
    'G2-4 恰在触发点（周一09:00）⇒ 严格大于，推下周一');
  // dom 命中（dow 为 *）：每月 1 号 00:00
  eqTime(nextRunAfter('0 0 1 * *', dt(2026, 12, 14, 8, 0)), dt(2027, 1, 1, 0, 0),
    'G2-5 每月1号（dow=*）12/14 ⇒ 次年1/1 00:00');
}

function groupG3(): void {
  // ★核心：advance 回 cron 网格，不是线性加法
  eqTime(advance('*/5 * * * *', dt(2026, 12, 14, 10, 3)), dt(2026, 12, 14, 10, 5),
    'G3-1 ★advance("*/5 * * * *", 10:03) ⇒ 10:05（不是10:08）');
  // ★同分不重复：恰在触发点 ⇒ 下一格
  eqTime(advance('*/5 * * * *', dt(2026, 12, 14, 10, 5)), dt(2026, 12, 14, 10, 10),
    'G3-2 ★advance 恰在触发点（10:05）⇒ 10:10（同分不重复农）');
  // 秒级余数：10:03:30 也算从 10:03 前推，仍去 10:05（不是 10:03 的伪装秒）
  eqTime(advance('*/5 * * * *', dt(2026, 12, 14, 10, 3, 30)), dt(2026, 12, 14, 10, 5),
    'G3-3 秒级余数不吞：10:03:30 ⇒ 10:05');
  // 跨天步进：23:57 ⇒ 次日 00:00
  eqTime(advance('*/5 * * * *', dt(2026, 12, 14, 23, 57)), dt(2026, 12, 15, 0, 0),
    'G3-4 跨天：23:57 ⇒ 次日 00:00');
}

function groupG4(): void {
  const now = dt(2026, 12, 14, 10, 0);
  ok(isDue(dt(2026, 12, 14, 10, 0), now), 'G4-1 isDue(nextRunAt == now) ⇒ true');
  ok(isDue(dt(2026, 12, 14, 9, 59), now), 'G4-2 isDue(nextRunAt < now) ⇒ true');
  ok(!isDue(dt(2026, 12, 14, 10, 1), now), 'G4-3 isDue(nextRunAt > now) ⇒ false');
  ok(!isDue(dt(2026, 12, 15, 0, 0), now), 'G4-4 isDue(nextRunAt 次日) ⇒ false');
}

function groupG5(): void {
  // dom/dow 任一命中：`0 9 13 * 1` = 每月 13 号 **或** 每周一 09:00。
  //   12/10(周四,非13号,非周一) ⇒ 12/13(周日, dom=13 命中, dow 不命中) 09:00 —— dom 单侧命中。
  eqTime(nextRunAfter('0 9 13 * 1', dt(2026, 12, 10, 0, 0)), dt(2026, 12, 13, 9, 0),
    'G5-1 dom/dow 任一命中（dom 单侧）：12/10 ⇒ 12/13 09:00');
  //   12/13 09:30(已过13号) ⇒ 12/14 周一(dow=1 命中, dom=14 不命中) 09:00 —— dow 单侧命中。
  eqTime(nextRunAfter('0 9 13 * 1', dt(2026, 12, 13, 9, 30)), dt(2026, 12, 14, 9, 0),
    'G5-2 dom/dow 任一命中（dow 单侧）：12/13 09:30 ⇒ 12/14 周一 09:00');
}

function groupG6(): void {
  // interval 等价推进：300 秒 ⇒ */5，advance 直跑真实现得 10:05。
  eq(intervalSecondsToCron(300), '*/5 * * * *', 'G6-1 intervalSecondsToCron(300) = "*/5 * * * *"');
  eqTime(advance(intervalSecondsToCron(300), dt(2026, 12, 14, 10, 3)), dt(2026, 12, 14, 10, 5),
    'G6-2 interval 等价推进：advance("*/5", 10:03) ⇒ 10:05');
  eq(intervalSecondsToCron(60), '*/1 * * * *', 'G6-3 intervalSecondsToCron(60) = "*/1 * * * *"（每分）');

  // DDL 真源可建表可读写（rr 夹具同引这一份，不手抄 SQL）。
  const db = new DatabaseSync(':memory:');
  let ddlOk = true;
  let ddlErr = '';
  try {
    db.exec(WA_SCHEDULES_DDL);
  } catch (e) {
    ddlOk = false;
    ddlErr = String(e);
  }
  ok(ddlOk, 'G6-4 WA_SCHEDULES_DDL 可在 node:sqlite 建表', ddlErr);
  if (ddlOk) {
    db.prepare(
      "INSERT INTO wa_schedules (id, project_id, cron, interval_seconds, kind, prompt) VALUES ('s1','p1','0 9 * * 1',NULL,'cron','到点农活')",
    ).run();
    db.prepare(
      "INSERT INTO wa_schedules (id, project_id, cron, interval_seconds, kind, prompt) VALUES ('s2','p1','',300,'interval','每5分钟农活')",
    ).run();
    const row = db.prepare("SELECT cron, interval_seconds, kind FROM wa_schedules WHERE id = 's1'").get() as
      | { cron: string; interval_seconds: number | null; kind: string }
      | undefined;
    eq(row, { cron: '0 9 * * 1', interval_seconds: null, kind: 'cron' }, 'G6-5 cron 计划行读写（interval_seconds NULL）');
    const due = db
      .prepare("SELECT COUNT(*) AS c FROM wa_schedules WHERE enabled = 1 AND next_run_at IS NOT NULL AND next_run_at <= 'x'")
      .get() as { c: number };
    ok(due.c === 0, 'G6-6 idx_wa_schedules_due 列在库（enabled/next_run_at 可查）', `due=${due.c}`);
    // 互斥硬约束：cron 与 interval_seconds 不得同时非空（DDL CHECK 拒绝）
    let bothRejected = false;
    let bothErr = '';
    try {
      db.prepare(
        "INSERT INTO wa_schedules (id, project_id, cron, interval_seconds, kind, prompt) VALUES ('s3','p1','0 9 * * 1',300,'cron','同时给两者')",
      ).run();
    } catch (e) {
      bothRejected = true;
      bothErr = String(e);
    }
    ok(bothRejected, 'G6-7 cron 与 interval_seconds 互斥：同时非空被 CHECK 拒绝', bothErr);
    db.close();
  }
}

function groupG7(): void {
  const f = fs.readFileSync(
    path.join(__dirname, '..', 'apps/worker-ant-desktop/src/main/core/schedule-engine.ts'),
    'utf-8',
  );
  for (const fn of ['parseCron', 'nextRunAfter', 'advance', 'isDue']) {
    ok(f.includes(`export function ${fn}(`), `G7 grep 口径：export function ${fn} 在位`);
  }
  const importsElectron = /from\s+['"]electron['"]/.test(f) || /require\(\s*['"]electron\s*['"]\)/.test(f);
  ok(!importsElectron, 'G7-0 引擎零依赖（不 import/require electron）');
}

function main(): void {
  console.log('== zx_20261215_2 S1: 定时计划数据模型 + cron/interval 到点判定引擎（纯函数） ==');
  groupG1();
  groupG2();
  groupG3();
  groupG4();
  groupG5();
  groupG6();
  groupG7();
  console.log(`\n[rr_zx_20261215_2_s1] ${pass} passed, ${fail} failed`);
  process.exit(fail === 0 ? 0 : 1);
}

main();