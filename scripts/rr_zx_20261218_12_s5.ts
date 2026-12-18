/**
 * rr_zx_20261218_12_s5 —— 里程碑 S5「IM 通知「少而准」：文案约束 + 同任务非终态短窗冷却（core）」受控回归。
 *
 * 依据：`plans/improve/zx_20261218_12.md` §8（S5）。守五组事：
 *   A **格式化**（纯函数直引真源 `core/im/task-notice-format.ts`）：
 *     - 正常形态（≤3 要点、未超长）逐字不变（`truncated=false`）；
 *     - 长正文（> 1500 字）⇒ `truncated=true`、长度 ≤ 上限、含一行结论、≤3 条要点、保留下一步/结尾账、
 *       截断标记与 `im-text.ts` 的 `TRUNCATION_MARKER` 同源；
 *     - 要点 >3 条 ⇒ 只留 3 条；无下一步候选 ⇒ 输出里**不出现**「下一步」行（不编）；空要点 ⇒ 不出现空行；
 *     - `maxChars` 可覆盖（两侧标本：短原文不动 / 长原文截）。
 *   B **冷却判据**（纯函数 `decideTaskNoticeCooldown`）：
 *     - 同 `taskId` 窗内 3 条非终态 ⇒ 仅 1 条 `suppress:false`、其余 `suppress:true`；
 *     - 终态白名单 `FINAL_NOTICE_KINDS`（`task_completed`/`task_failed`/`awaiting_input`）窗内必 `suppress:false`；
 *     - 不同 `taskId` / 不同 `kind` ⇒ 不合并；窗外（含边界 `now-at === windowMs`）⇒ 不合并；
 *       `windowMs=0` ⇒ 不合并（两侧标本：有基线 / 无基线）；`skipped`/`error` 行与 `suppressed=1` 行**不刷新窗口**。
 *   C **意图账端到端**（内存库直调 `recordNotifyIntent` / `finishNotifyIntent` / `readTaskNoticeCooldownMs`）：
 *     - 同任务 3 条 `notification` ⇒ DB 落 3 行、`suppressed` = [0,1,1]、被合掉的 `detail='task_cooldown'`（不静默吞）；
 *     - 窗口键 `im.task_notice_cooldown_ms` 缺省 120000、`0`=关、坏值回缺省；
 *     - 终态（`task_completed`/`awaiting_input`）在窗内不被任务级冷却合掉；
 *     - `skipped`/`error` 不占用窗口（与既有项目级聚并同一把尺 `NON_WINDOW_OUTCOMES`）。
 *   D **真实样本**：`data/worker-ant-server.db` 实查的 5 条 `sent` 文本（只读取常量）：`compactTaskNoticeText`
 *     产出仍含任务标题与结论关键词（截断不丢关键信息）。
 *   E **静态接线**：`task-notice.ts` 引 `compactTaskNoticeText`（只对 completed/failed 收形）；
 *     `im-notify-log.ts` 引 `decideTaskNoticeCooldown`/`TASK_NOTICE_COOLDOWN_SETTING_KEY`；
 *     `im-notify.ts` 传 setting（窗口）并区分 `'task_cooldown'` 记因；
 *     **反证**：无 `wa_im_outbox` 写入改动（四文件无 `INSERT INTO wa_im_outbox`，`enqueueImOutbox(` 调用点恒 3 处）。
 *
 * 纪律：真源直 import（改签名即编译期红）；不写网、不碰 electron；断言文案不含「通过/失败」字形。
 */
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { checkBuildPins, stripKeepingLines } from './lib/rr-pins.js';
import {
  compactTaskNoticeText,
  decideTaskNoticeCooldown,
  parseTaskNoticeCooldownMs,
  FINAL_NOTICE_KINDS,
  NOTICE_NON_WINDOW_OUTCOMES,
  TASK_NOTICE_COOLDOWN_SETTING_KEY,
  TASK_NOTICE_COOLDOWN_DEFAULT_MS,
  TASK_NOTICE_MAX_CHARS,
  TASK_NOTICE_MAX_POINTS,
  type TaskNoticeCooldownRow,
} from '../apps/worker-ant-desktop/src/main/core/im/task-notice-format.js';
import { TRUNCATION_MARKER } from '../apps/worker-ant-desktop/src/main/core/im/im-text.js';
import {
  recordNotifyIntent,
  finishNotifyIntent,
  readTaskNoticeCooldownMs,
} from '../apps/worker-ant-desktop/src/main/core/im/im-notify-log.js';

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

const ROOT = path.join(__dirname, '..');
const read = (rel: string): string => fs.readFileSync(path.join(ROOT, rel), 'utf-8');
/** 去注释（保留行数）——静态断言只看真代码，不看注释里的字样。 */
const code = (rel: string): string => stripKeepingLines(read(rel)).join('\n');
const countOf = (hay: string, needle: string): number => hay.split(needle).length - 1;

const T0 = 1_800_000_000_000;
const W = TASK_NOTICE_COOLDOWN_DEFAULT_MS;

/* ═══ A 格式化：compactTaskNoticeText ═══════════════════════════════════════════ */
function sectionA(): void {
  console.log('\n【A】格式化：compactTaskNoticeText（一行结论 / ≤3 要点 / 下一步不编 / 结尾账保留 / 同源截断）');

  // A1 正常形态逐字不变（旧文案零漂移的根据）
  {
    const normal = [
      '✅ 任务「常规任务」已完成（自评 90/100）。',
      '做了什么：',
      '- 要点一',
      '- 要点二',
      '下一步：无需操作，详情见桌面。',
      '任务 ID：abcd1234 · 产出物 2 件',
      '回复可继续追加要求，或到桌面端处理。',
    ].join('\n');
    const r = compactTaskNoticeText(normal);
    ok(r.text === normal && r.truncated === false, 'A1 正常形态（≤3 要点、未超长）逐字不变');
  }

  // A2 长正文（>1500 字）
  {
    const head = '✅ 任务「长文压测任务」已完成（自评 88/100）。';
    const body = `- 要点一：${'甲'.repeat(700)}`;
    const body2 = `- 要点二：${'乙'.repeat(700)}`;
    const body3 = `- 要点三：${'丙'.repeat(700)}`;
    const next = '下一步：无需操作，详情见桌面。';
    const footer = '任务 ID：feed1234 · 产出物 3 件';
    const reply = '回复可继续追加要求，或到桌面端处理。';
    const longMsg = [head, '做了什么：', body, body2, body3, next, footer, reply].join('\n');
    ok(longMsg.length > 1500, 'A2-0 标本原文确 > 1500 字', String(longMsg.length));
    const r = compactTaskNoticeText(longMsg);
    ok(r.truncated === true, 'A2-1 长正文 ⇒ truncated=true');
    ok(r.text.length <= TASK_NOTICE_MAX_CHARS, 'A2-2 产文长度 ≤ TASK_NOTICE_MAX_CHARS', String(r.text.length));
    ok(r.text.split('\n')[0] === head, 'A2-3 首行结论逐字保留');
    const bullets = r.text.split('\n').filter((l) => l.startsWith('- '));
    ok(bullets.length >= 1 && bullets.length <= 3, 'A2-4 要点条数 ≤ 3', String(bullets.length));
    ok(r.text.includes(next), 'A2-5 下一步行保留');
    ok(r.text.includes(footer), 'A2-6 结尾账（任务 ID/产出物）保留');
    ok(r.text.includes(TRUNCATION_MARKER), 'A2-7 截断标记与 im-text.ts 的 TRUNCATION_MARKER 同源');
    const mi = r.text.indexOf(TRUNCATION_MARKER);
    ok(mi > 0 && mi < r.text.indexOf(footer), 'A2-8 截断标记在正文与结尾账之间（结尾账没被截掉）');
  }

  // A3 要点 > 3 条 ⇒ 只留 3 条
  {
    const many = [
      '✅ 任务「多要点任务」已完成。',
      '做了什么：',
      '- 要点一',
      '- 要点二',
      '- 要点三',
      '- 要点四',
      '- 要点五',
      '下一步：无需操作，详情见桌面。',
      '任务 ID：beef0001 · 产出物 0 件',
    ].join('\n');
    const r = compactTaskNoticeText(many);
    const bullets = r.text.split('\n').filter((l) => l.startsWith('- '));
    eq(bullets.length, TASK_NOTICE_MAX_POINTS, 'A3-1 要点 >3 条 ⇒ 恰留 3 条');
    ok(r.text.includes('- 要点三') && !r.text.includes('- 要点四') && !r.text.includes('- 要点五'),
      'A3-2 留下的恰是前 3 条（第 4/5 条收掉）');
    ok(r.truncated === true, 'A3-3 收掉多余要点 ⇒ truncated=true（如实告知）');
  }

  // A4 无下一步候选 ⇒ 不出现「下一步」行（不编）
  {
    const noNext = [
      '✅ 任务「无候选动作任务」已完成。',
      '做了什么：',
      '- 要点一',
      '任务 ID：deadbeef · 产出物 0 件',
    ].join('\n');
    const r = compactTaskNoticeText(noNext);
    ok(!/^下一步[:：]/m.test(r.text), 'A4-1 原文无下一步 ⇒ 产文不出现「下一步：」行（不编）');
    ok(r.text.includes('任务 ID：deadbeef · 产出物 0 件'), 'A4-2 结尾账原样保留');
    ok(r.truncated === false, 'A4-3 未超长未超要点 ⇒ truncated=false');
  }

  // A5 空要点（「做了什么：」头行后没有要点）⇒ 不留悬空头、不出空行
  {
    const emptyPoints = [
      '✅ 任务「空要点任务」已完成。',
      '做了什么：',
      '下一步：无需操作，详情见桌面。',
      '任务 ID：cafebabe · 产出物 0 件',
    ].join('\n');
    const r = compactTaskNoticeText(emptyPoints);
    ok(!r.text.includes('做了什么：'), 'A5-1 空要点 ⇒ 悬空「做了什么：」头行不写');
    ok(!r.text.includes('\n\n'), 'A5-2 空要点 ⇒ 不出现空行');
    ok(r.text.includes('下一步：无需操作，详情见桌面。'), 'A5-3 下一步行保留');
    ok(r.text.includes('任务 ID：cafebabe · 产出物 0 件'), 'A5-4 结尾账保留');
  }

  // A6 maxChars 可覆盖（两侧标本：短原文不动 / 长原文截）
  {
    const short = ['✅ 任务「短篇」已完成。', '做了什么：', '- 一条', '下一步：无需操作，详情见桌面。'].join('\n');
    const r1 = compactTaskNoticeText(short, { maxChars: 300 });
    ok(r1.text === short && r1.truncated === false, 'A6-1 maxChars=300 下短原文原样（不误截）');
    const longLine = ['✅ 任务「限长标本」已完成。', `本轮产出：${'丁'.repeat(600)}`, '下一步：无需操作，详情见桌面。'].join('\n');
    const r2 = compactTaskNoticeText(longLine, { maxChars: 200 });
    ok(r2.truncated === true && r2.text.length <= 200, 'A6-2 maxChars=200 下长原文被截且 ≤200', String(r2.text.length));
    ok(r2.text.includes(TRUNCATION_MARKER), 'A6-3 覆盖上限时截断标记仍同源');
    ok(r2.text.includes('下一步：无需操作，详情见桌面。'), 'A6-4 覆盖上限时下一步行仍在');
  }

  // A7 空串 / 纯空白不炸
  {
    const r = compactTaskNoticeText('');
    ok(r.text === '' && r.truncated === false, 'A7 空串 ⇒ 空串（不抛、不编）');
  }
}

/* ═══ B 冷却判据：decideTaskNoticeCooldown（纯函数） ════════════════════════════ */
function sectionB(): void {
  console.log('\n【B】同任务非终态短窗冷却：decideTaskNoticeCooldown（纯判据两侧标本）');

  // B1 同 taskId 窗内 3 条非终态 ⇒ 仅 1 条放行
  {
    const rows: TaskNoticeCooldownRow[] = [];
    const seq: boolean[] = [];
    for (const t of [T0, T0 + 1_000, T0 + 2_000]) {
      const v = decideTaskNoticeCooldown({ taskId: 'task-A', kind: 'notification', now: t, windowMs: W, rows });
      seq.push(v.suppress);
      rows.push({ task_id: 'task-A', kind: 'notification', suppressed: v.suppress ? 1 : 0, outcome: 'intent', at: t });
    }
    eq(seq, [false, true, true], 'B1-1 同 taskId 窗内 3 条非终态 ⇒ 仅 1 条 suppress:false、其余 suppress:true');
    eq(seq.filter((s) => !s).length, 1, 'B1-2 suppress:false 恰 1 条');
    const v2 = decideTaskNoticeCooldown({
      taskId: 'task-A', kind: 'notification', now: T0 + 1_500, windowMs: W,
      rows: [{ task_id: 'task-A', kind: 'notification', suppressed: 0, outcome: 'sent', at: T0 }],
    });
    eq(v2, { suppress: true, reason: 'task_cooldown' }, 'B1-3 命中时 reason 恰为 task_cooldown');
  }

  // B2 终态白名单：窗内永不被合
  {
    eq([...FINAL_NOTICE_KINDS], ['task_completed', 'task_failed', 'awaiting_input'],
      'B2-1 FINAL_NOTICE_KINDS 恰 [task_completed, task_failed, awaiting_input]');
    for (const kind of ['task_completed', 'task_failed', 'awaiting_input']) {
      const v = decideTaskNoticeCooldown({
        taskId: 'task-F', kind, now: T0 + 10, windowMs: W,
        rows: [{ task_id: 'task-F', kind, suppressed: 0, outcome: 'sent', at: T0 }],
      });
      ok(v.suppress === false, `B2-2 终态 ${kind} 窗内必不合并`);
    }
  }

  // B3 不同 taskId ⇒ 不合并
  {
    const v = decideTaskNoticeCooldown({
      taskId: 'task-B', kind: 'notification', now: T0 + 10, windowMs: W,
      rows: [{ task_id: 'task-A', kind: 'notification', suppressed: 0, outcome: 'sent', at: T0 }],
    });
    ok(v.suppress === false, 'B3 不同 taskId ⇒ 不合并（任务是键）');
  }

  // B4 不同 kind ⇒ 不合并
  {
    const v = decideTaskNoticeCooldown({
      taskId: 'task-A', kind: 'notification', now: T0 + 10, windowMs: W,
      rows: [{ task_id: 'task-A', kind: 'progress_started', suppressed: 0, outcome: 'sent', at: T0 }],
    });
    ok(v.suppress === false, 'B4 同任务不同 kind ⇒ 不合并');
  }

  // B5 窗外（边界两侧：窗内最后一毫秒合并 / 到点即放行）
  {
    const rows = [{ task_id: 'task-A', kind: 'notification', suppressed: 0, outcome: 'sent', at: T0 }];
    const inside = decideTaskNoticeCooldown({ taskId: 'task-A', kind: 'notification', now: T0 + W - 1, windowMs: W, rows });
    const edge = decideTaskNoticeCooldown({ taskId: 'task-A', kind: 'notification', now: T0 + W, windowMs: W, rows });
    const outside = decideTaskNoticeCooldown({ taskId: 'task-A', kind: 'notification', now: T0 + W + 5000, windowMs: W, rows });
    eq([inside.suppress, edge.suppress, outside.suppress], [true, false, false],
      'B5 窗内最后一毫秒合并；now-at === windowMs 起放行（窗外不合并）');
  }

  // B6 windowMs=0 ⇒ 关（两侧标本：有基线 / 无基线 皆不合并）
  {
    const withRow = decideTaskNoticeCooldown({
      taskId: 'task-A', kind: 'notification', now: T0 + 1, windowMs: 0,
      rows: [{ task_id: 'task-A', kind: 'notification', suppressed: 0, outcome: 'sent', at: T0 }],
    });
    const noRow = decideTaskNoticeCooldown({ taskId: 'task-A', kind: 'notification', now: T0 + 1, windowMs: 0, rows: [] });
    eq([withRow.suppress, noRow.suppress], [false, false], 'B6 windowMs=0 ⇒ 不合并（有基线 / 无基线两只标本）');
    const neg = decideTaskNoticeCooldown({
      taskId: 'task-A', kind: 'notification', now: T0 + 1, windowMs: -5,
      rows: [{ task_id: 'task-A', kind: 'notification', suppressed: 0, outcome: 'sent', at: T0 }],
    });
    ok(neg.suppress === false, 'B6-2 负窗口同样按关（不合并）');
  }

  // B7 skipped / error 不刷新窗口（两侧标本）
  {
    const onlyNonSent = decideTaskNoticeCooldown({
      taskId: 'task-A', kind: 'notification', now: T0 + 1_000, windowMs: W,
      rows: [
        { task_id: 'task-A', kind: 'notification', suppressed: 0, outcome: 'skipped', at: T0 },
        { task_id: 'task-A', kind: 'notification', suppressed: 0, outcome: 'error', at: T0 + 500 },
      ],
    });
    ok(onlyNonSent.suppress === false, 'B7-1 只有 skipped/error 行 ⇒ 无真发基线，不合并');
    const expiredThenSkipped = decideTaskNoticeCooldown({
      taskId: 'task-A', kind: 'notification', now: T0 + 1_000, windowMs: W,
      rows: [
        { task_id: 'task-A', kind: 'notification', suppressed: 0, outcome: 'sent', at: T0 - W - 10 },
        { task_id: 'task-A', kind: 'notification', suppressed: 0, outcome: 'skipped', at: T0 },
      ],
    });
    ok(expiredThenSkipped.suppress === false, 'B7-2 skipped 行不刷新窗口（真发基线已过期 ⇒ 放行）');
    eq([...NOTICE_NON_WINDOW_OUTCOMES], ['skipped', 'error'], 'B7-3 不刷窗结果词表 = [skipped, error]（与既有聚并同尺）');
  }

  // B8 被合掉的行（suppressed=1）不刷新窗口
  {
    const v = decideTaskNoticeCooldown({
      taskId: 'task-A', kind: 'notification', now: T0 + W, windowMs: W,
      rows: [
        { task_id: 'task-A', kind: 'notification', suppressed: 0, outcome: 'sent', at: T0 },
        { task_id: 'task-A', kind: 'notification', suppressed: 1, outcome: 'suppressed', at: T0 + W - 10 },
      ],
    });
    ok(v.suppress === false, 'B8 被合行不刷新窗口（基线仍是最初那条真发，已到点放行）');
  }
}

/* ═══ C 意图账端到端：recordNotifyIntent / finishNotifyIntent ═══════════════════ */
const NOTIFY_SCHEMA = `CREATE TABLE wa_im_notify_log (id TEXT PRIMARY KEY, project_id TEXT DEFAULT '', task_id TEXT DEFAULT '',
  kind TEXT NOT NULL, suppressed INTEGER DEFAULT 0, outcome TEXT DEFAULT '', detail TEXT DEFAULT '', at INTEGER NOT NULL);
CREATE TABLE wa_settings (key TEXT PRIMARY KEY, value TEXT);`;
const mkdb = (): DatabaseSync => { const d = new DatabaseSync(':memory:'); d.exec(NOTIFY_SCHEMA); return d; };

function notifyRows(d: DatabaseSync): Array<{ task_id: string; kind: string; suppressed: number; outcome: string; detail: string; at: number }> {
  return d.prepare('SELECT task_id, kind, suppressed, outcome, detail, at FROM wa_im_notify_log ORDER BY at ASC, rowid ASC').all() as never;
}
function setSetting(d: DatabaseSync, key: string, value: string): void {
  d.prepare('INSERT OR REPLACE INTO wa_settings (key, value) VALUES (?, ?)').run(key, value);
}

function sectionC(): void {
  console.log('\n【C】意图账端到端：同任务短窗冷却落账（suppressed=1 + detail=task_cooldown，不静默吞）');

  // C1 同任务 3 条 notification ⇒ 1 条放行、2 条被合；被合行仍落一行
  {
    const d = mkdb();
    const r1 = recordNotifyIntent(d as never, { projectId: 'p1', taskId: 'tk1', kind: 'notification', outcome: 'intent', now: T0, windowMs: W });
    finishNotifyIntent(d as never, r1.id, 'sent', 'targets=1');
    const r2 = recordNotifyIntent(d as never, { projectId: 'p1', taskId: 'tk1', kind: 'notification', outcome: 'intent', now: T0 + 1_000, windowMs: W });
    if (r2.suppressed) finishNotifyIntent(d as never, r2.id, 'suppressed', r2.reason === 'task_cooldown' ? 'task_cooldown' : 'agg_window');
    const r3 = recordNotifyIntent(d as never, { projectId: 'p1', taskId: 'tk1', kind: 'notification', outcome: 'intent', now: T0 + 2_000, windowMs: W });
    if (r3.suppressed) finishNotifyIntent(d as never, r3.id, 'suppressed', r3.reason === 'task_cooldown' ? 'task_cooldown' : 'agg_window');

    eq([r1.suppressed, r2.suppressed, r3.suppressed], [false, true, true],
      'C1-1 同 taskId 窗内 3 条非终态 ⇒ 仅 1 条 suppress:false、其余 suppress:true');
    eq([r2.reason, r3.reason], ['task_cooldown', 'task_cooldown'], 'C1-2 被合原因词 = task_cooldown（区别于 agg_window）');
    const rows = notifyRows(d);
    eq(rows.length, 3, 'C1-3 被合掉的行照样落 wa_im_notify_log（3 行，不静默吞）');
    eq(rows.map((r) => r.suppressed), [0, 1, 1], 'C1-4 suppressed 列 = [0,1,1]');
    eq(rows.map((r) => r.detail), ['targets=1', 'task_cooldown', 'task_cooldown'], 'C1-5 被合行 detail 记 task_cooldown');
    eq(rows.map((r) => r.outcome), ['sent', 'suppressed', 'suppressed'], 'C1-6 被合行 outcome=suppressed（意图→结果同一行）');
  }

  // C2 终态不被任务级冷却合掉（task_completed / awaiting_input 不在 IM_AGG_KINDS，项目聚并不介入）
  {
    const d = mkdb();
    const a1 = recordNotifyIntent(d as never, { projectId: 'p2', taskId: 'tk2', kind: 'task_completed', outcome: 'intent', now: T0 });
    finishNotifyIntent(d as never, a1.id, 'sent', 'targets=1');
    const a2 = recordNotifyIntent(d as never, { projectId: 'p2', taskId: 'tk2', kind: 'task_completed', outcome: 'intent', now: T0 + 1_000 });
    const b1 = recordNotifyIntent(d as never, { projectId: 'p2', taskId: 'tk3', kind: 'awaiting_input', outcome: 'intent', now: T0 });
    finishNotifyIntent(d as never, b1.id, 'sent', 'targets=1');
    const b2 = recordNotifyIntent(d as never, { projectId: 'p2', taskId: 'tk3', kind: 'awaiting_input', outcome: 'intent', now: T0 + 1_000 });
    eq([a2.suppressed, b2.suppressed], [false, false], 'C2 终态 task_completed / awaiting_input 窗内不被合（终态白名单）');
  }

  // C3 不同 taskId ⇒ 不合并
  {
    const d = mkdb();
    const x1 = recordNotifyIntent(d as never, { projectId: 'p3', taskId: 'tkA', kind: 'notification', outcome: 'intent', now: T0, windowMs: W });
    finishNotifyIntent(d as never, x1.id, 'sent', 'targets=1');
    const x2 = recordNotifyIntent(d as never, { projectId: 'p3', taskId: 'tkB', kind: 'notification', outcome: 'intent', now: T0 + 500, windowMs: W });
    ok(x1.suppressed === false && x2.suppressed === false, 'C3 不同 taskId ⇒ 不合并（各发各的）');
  }

  // C4 windowMs=0（经参数与经 setting 两条路）⇒ 关
  {
    const d = mkdb();
    const z1 = recordNotifyIntent(d as never, { projectId: 'p4', taskId: 'tkC', kind: 'notification', outcome: 'intent', now: T0, windowMs: 0 });
    finishNotifyIntent(d as never, z1.id, 'sent', 'targets=1');
    const z2 = recordNotifyIntent(d as never, { projectId: 'p4', taskId: 'tkC', kind: 'notification', outcome: 'intent', now: T0 + 500, windowMs: 0 });
    ok(z1.suppressed === false && z2.suppressed === false, 'C4-1 windowMs=0 经参数 ⇒ 不合并');

    const d2 = mkdb();
    const s1 = recordNotifyIntent(d2 as never, { projectId: 'p5', taskId: 'tkD', kind: 'notification', outcome: 'intent', now: T0 });
    finishNotifyIntent(d2 as never, s1.id, 'sent', 'targets=1');
    setSetting(d2, TASK_NOTICE_COOLDOWN_SETTING_KEY, '0');
    const s2 = recordNotifyIntent(d2 as never, { projectId: 'p5', taskId: 'tkD', kind: 'notification', outcome: 'intent', now: T0 + 500 });
    ok(readTaskNoticeCooldownMs(d2 as never) === 0 && s2.suppressed === false, 'C4-2 setting=0 ⇒ 窗口关（缺省 windowMs 不合并）');

    const d3 = mkdb();
    const t1 = recordNotifyIntent(d3 as never, { projectId: 'p6', taskId: 'tkE', kind: 'notification', outcome: 'intent', now: T0 });
    finishNotifyIntent(d3 as never, t1.id, 'sent', 'targets=1');
    const t2 = recordNotifyIntent(d3 as never, { projectId: 'p6', taskId: 'tkE', kind: 'notification', outcome: 'intent', now: T0 + 500 });
    ok(t2.suppressed === true && t2.reason === 'task_cooldown', 'C4-3 缺省（无线键）⇒ 120000 生效（同任务窗内被合）');
  }

  // C5 窗口键与解析（缺省/0/正常/坏值）
  {
    ok(TASK_NOTICE_COOLDOWN_SETTING_KEY === 'im.task_notice_cooldown_ms', 'C5-1 窗口键 = im.task_notice_cooldown_ms（一处真源）');
    ok(TASK_NOTICE_COOLDOWN_DEFAULT_MS === 120_000, 'C5-2 缺省窗口 = 120000 毫秒');
    eq(
      [parseTaskNoticeCooldownMs(undefined), parseTaskNoticeCooldownMs('0'), parseTaskNoticeCooldownMs('45000'), parseTaskNoticeCooldownMs('abc'), parseTaskNoticeCooldownMs('')],
      [120_000, 0, 45_000, 120_000, 120_000],
      'C5-3 解析：缺省/0/正常/坏值/空串（坏值回缺省，不悄悄关掉）',
    );
    const d = mkdb();
    eq(readTaskNoticeCooldownMs(d as never), 120_000, 'C5-4 无 setting 行 ⇒ readTaskNoticeCooldownMs=120000');
    setSetting(d, TASK_NOTICE_COOLDOWN_SETTING_KEY, '45000');
    eq(readTaskNoticeCooldownMs(d as never), 45_000, 'C5-5 setting=45000 ⇒ 读回 45000');
    setSetting(d, TASK_NOTICE_COOLDOWN_SETTING_KEY, 'oops');
    eq(readTaskNoticeCooldownMs(d as never), 120_000, 'C5-6 setting 坏值 ⇒ 读回缺省 120000');
  }

  // C6 skipped / error 不占用窗口（与既有非窗结果同尺）
  {
    const d = mkdb();
    recordNotifyIntent(d as never, { projectId: 'p7', taskId: 'tkG', kind: 'notification', outcome: 'skipped', now: T0 });
    const n1 = recordNotifyIntent(d as never, { projectId: 'p7', taskId: 'tkG', kind: 'notification', outcome: 'intent', now: T0 + 500, windowMs: W });
    ok(n1.suppressed === false, 'C6-1 前一行 skipped 不占用窗口（下一次仍可发）');
    recordNotifyIntent(d as never, { projectId: 'p7', taskId: 'tkH', kind: 'notification', outcome: 'error', now: T0 });
    const n2 = recordNotifyIntent(d as never, { projectId: 'p7', taskId: 'tkH', kind: 'notification', outcome: 'intent', now: T0 + 500, windowMs: W });
    ok(n2.suppressed === false, 'C6-2 前一行 error 不占用窗口（没发出去不等于发过）');
  }

  // C7 被合掉的行不刷新窗口（真发基线到期后即放行）
  {
    const d = mkdb();
    const f1 = recordNotifyIntent(d as never, { projectId: 'p8', taskId: 'tkI', kind: 'notification', outcome: 'intent', now: T0, windowMs: W });
    finishNotifyIntent(d as never, f1.id, 'sent', 'targets=1');
    const f2 = recordNotifyIntent(d as never, { projectId: 'p8', taskId: 'tkI', kind: 'notification', outcome: 'intent', now: T0 + W - 10, windowMs: W });
    ok(f2.suppressed === true, 'C7-1 窗末被合（反证：判据真在生效）');
    const f3 = recordNotifyIntent(d as never, { projectId: 'p8', taskId: 'tkI', kind: 'notification', outcome: 'intent', now: T0 + W, windowMs: W });
    ok(f3.suppressed === false, 'C7-2 到点放行（被合行没刷新窗口，基线仍是 T0 那条真发）');
  }
}

/* ═══ D 真实样本（data/worker-ant-server.db 实查 5 条 sent 文本） ═══════════════ */
interface Sample { id: string; title: string; keyword: string; text: string }
const REAL_SENT_SAMPLES: Sample[] = [
  {
    id: 'outbox#243 notification 370字',
    title: 'S1 节点可达快照',
    keyword: '未达成目标',
    text: [
      '⚠️ 任务「S1 节点可达快照：心跳上送私网可达地址，ANS 台账增列」已收口，但未达成目标（步数/预算触顶，被迫结束）。',
      '本轮产出（未达目标）：zx_20261217_4 S1 受控回归 —— 节点可达快照：心跳上送私网可达地址，ANS 台账增列 reach_addr。',
      '* 覆盖（直跑真实现，不 mock 业务逻辑）：',
      'A 采集与判定：pickReachableHost / computeReachable 与 isPrivateAddress 同尺（私网通过、',
      '公网/回环拒）；无可用地址 ⇒ null（不写 127.0.0.1、不编默认）；collectNodeEnv 开关…',
      '下一步：到桌面任务详情查看收口报告，补足后可点「继续」追加要求。',
      '任务 ID：c8e98e49 · 产出物 3 件',
      '回复可继续追加要求，或到桌面端处理。',
    ].join('\n'),
  },
  {
    id: 'outbox#232 task_completed 341字',
    title: 'S_final 全量回归',
    keyword: '已完成',
    text: [
      '✅ 任务「S_final 全量回归 + 串行链闭合自检」已完成（质量 95/100 / 复算 95/100 · 一致）。',
      '做了什么：',
      '- S_final 全量回归与串行链闭合自检完成：pnpm rr:all 实跑退出码 0、0 失败（终态 run id 1eb10ad8-583c-4f43-bc9b-42b281fb…',
      '- desktop+renderer typecheck/build 通过；',
      '- 串行链 9 笔逐笔 git show --name-only 留痕写入 plans/improve/zx_20261216_41_S_final_回填.md；',
      '下一步：无需操作，详情见桌面。',
      '任务 ID：404513e0 · 产出物 2 件',
      '回复可继续追加要求，或到桌面端处理。',
    ].join('\n'),
  },
  {
    id: 'outbox#228 task_completed 267字',
    title: 'S3 步级上下文瘦身',
    keyword: '已完成',
    text: [
      '✅ 任务「S3 步级上下文瘦身（A 主线核心 / 以现行注入与折叠链为基线）」已完成（自评 80/100 / 复算未采集）。',
      '做了什么：',
      '- 📄 主要成果：zx_20261216_4_S3_账本.md v4（✓已验收 3/3）',
      '- zx_20261216_4 S3 账本（步级上下文瘦身 · A 主线核心） 里程碑编号：S3 · 方案：plans/improve/zx_20261216_4.md §S3 · 日…',
      '下一步：无需操作，详情见桌面。',
      '任务 ID：6c88805e · 产出物 6 件',
      '回复可继续追加要求，或到桌面端处理。',
    ].join('\n'),
  },
  {
    id: 'outbox#145 notification 339字',
    title: '提交B4收口批次',
    keyword: '已完成',
    text: [
      '✅ 任务「提交B4收口批次」已完成（自评 80/100）。',
      '做了什么：',
      '- 收口批次已提交并核验，全部证据出自 run:de6a3fa8-1a06-47f0-bb13-0393699406ab（background job fb6b7b97，exit 0）…',
      '- ① git log --oneline -1 → 418bf875 zx_20261208_5 S_final 收口全量回归（口径对齐：…），含指定题面；',
      '- 本任务原始提交 93dbfc39 zx_20261208_5 S_final 收口全量回归（10 文件 +1193/−12，逐个点名 add，未用 git add -A）。',
      '下一步：无需操作，详情见桌面。',
      '任务 ID：1f543f2e · 产出物 0 件',
    ].join('\n'),
  },
  {
    id: 'outbox#178 notification 49字',
    title: 'S2 任务详情首屏',
    keyword: '仍在执行',
    text: '⏳ 任务「S2 任务详情首屏「一屏答三问」」仍在执行（已 15 分钟），完成或需你回复时会再通知。',
  },
];

function sectionD(): void {
  console.log('\n【D】真实样本：5 条实查 sent 文本过 compactTaskNoticeText（截断不丢任务标题与结论关键词）');
  eq(REAL_SENT_SAMPLES.length, 5, 'D0 真实样本恰 5 条');
  for (const s of REAL_SENT_SAMPLES) {
    const r = compactTaskNoticeText(s.text);
    ok(r.text.includes(s.title), `D1 ${s.id} 仍含任务标题「${s.title}」`);
    ok(r.text.includes(s.keyword), `D2 ${s.id} 仍含结论关键词「${s.keyword}」`);
    ok(r.text.length <= TASK_NOTICE_MAX_CHARS, `D3 ${s.id} 产文 ≤ 上限`);
  }
}

/* ═══ E 静态接线 + 反证 ═══════════════════════════════════════════════════════════ */
function sectionE(): void {
  console.log('\n【E】静态接线：task-notice / im-notify-log / im-notify + 无 wa_im_outbox 写入改动（反证）');
  const fmt = code('apps/worker-ant-desktop/src/main/core/im/task-notice-format.ts');
  const tn = code('apps/worker-ant-desktop/src/main/core/task-notice.ts');
  const logsrc = code('apps/worker-ant-desktop/src/main/core/im/im-notify-log.ts');
  const notify = code('apps/worker-ant-desktop/src/main/core/im/im-notify.ts');

  ok(/import\s*\{\s*clipWithNotice\s*\}\s*from\s*'\.\/im-text\.js'/.test(fmt), 'E1 纯模块引 im-text 的 clipWithNotice（截断标记同源）');
  ok(!/from\s*'electron'/.test(fmt) && !/node:(http|https|net)/.test(fmt), 'E2 纯模块零 electron / 零网络');
  ok(/export function compactTaskNoticeText\(/.test(fmt), 'E3 导出 compactTaskNoticeText');
  ok(/export function decideTaskNoticeCooldown\(/.test(fmt), 'E4 导出 decideTaskNoticeCooldown');
  ok(/export const FINAL_NOTICE_KINDS[^=]*=\s*\['task_completed',\s*'task_failed',\s*'awaiting_input'\]/.test(fmt),
    'E5 终态白名单字面量 = [task_completed, task_failed, awaiting_input]');
  ok(/export const TASK_NOTICE_COOLDOWN_SETTING_KEY\s*=\s*'im\.task_notice_cooldown_ms'/.test(fmt),
    'E6 窗口键真源 = im.task_notice_cooldown_ms');

  ok(/import\s*\{\s*compactTaskNoticeText\s*\}\s*from\s*'\.\/im\/task-notice-format\.js'/.test(tn),
    'E7 task-notice.ts 引用 compactTaskNoticeText');
  ok(/compactTaskNoticeText\(message\)\.text/.test(tn), 'E8 task-notice.ts 对最终 message 收形');
  ok(/if\s*\(kind === 'completed' \|\| kind === 'failed'\)/.test(tn), 'E9 仅 completed/failed 分支收形（paused/awaiting_input 逐字保持）');

  ok(/decideTaskNoticeCooldown/.test(logsrc), 'E10 im-notify-log.ts 引用 decideTaskNoticeCooldown');
  ok(/TASK_NOTICE_COOLDOWN_SETTING_KEY/.test(logsrc), 'E11 im-notify-log.ts 引用 TASK_NOTICE_COOLDOWN_SETTING_KEY');
  ok(/NOTICE_NON_WINDOW_OUTCOMES/.test(logsrc), 'E12 skipped/error 不刷窗词表来自 task-notice-format 一处真源');

  ok(/TASK_NOTICE_COOLDOWN_SETTING_KEY/.test(notify), 'E13 im-notify.ts 读 setting 窗口键');
  ok(/windowMs:\s*parseTaskNoticeCooldownMs\(/.test(notify), 'E14 im-notify.ts 把 setting 窗口传给 recordNotifyIntent');
  ok(notify.includes("'task_cooldown'"), 'E15 im-notify.ts 区分 task_cooldown 记因');
  ok(notify.includes("'agg_window'"), 'E16 im-notify.ts 保留既有 agg_window 记因');

  // 反证：无 wa_im_outbox 写入改动（四文件不写 outbox；enqueueImOutbox 调用点恒 3 处）
  const outboxWrite = /INSERT\s+INTO\s+wa_im_outbox/i;
  ok(!outboxWrite.test(fmt) && !outboxWrite.test(tn) && !outboxWrite.test(logsrc) && !outboxWrite.test(notify),
    'E17 反证：四个改动文件均无 INSERT INTO wa_im_outbox');
  eq(countOf(notify, 'enqueueImOutbox('), 3, 'E18 反证：im-notify.ts 的 enqueueImOutbox( 调用点仍为 3 处（未新增写 outbox）');
}

/* ═══ 主入口 ═══════════════════════════════════════════════════════════════════ */
function main(): void {
  sectionA();
  sectionB();
  sectionC();
  sectionD();
  sectionE();
  checkBuildPins(ok);
  console.log(`\n[rr_zx_20261218_12_s5] ${pass} passed, ${fail} failed`);
  if (fail > 0) process.exitCode = 1;
}

main();
