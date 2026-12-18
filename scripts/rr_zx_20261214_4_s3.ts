/**
 * zx_20261214_4 S3 受控回归：降级/策略通知纳入聚并与冷却——故障期不刷屏。
 *
 * 覆盖：
 *   · G1 model_degrade：同项目 5 分钟窗内连续两次 recordNotifyIntent ⇒ 第一次 suppressed=false、第二次 suppressed=true；
 *        两条都入账（1 条 suppressed=0 + 1 条 suppressed=1）。
 *   · G2 admin_notify：同项目窗内两条 ⇒ 只真发第一条（用户拍板：缺省开聚并）。
 *   · G3 窗口边界：now - last.at == IM_FAIL_AGG_WINDOW_MS 时不再聚并（窗口判据为严格 <）；
 *        被聚并的行不刷新窗口（窗基线仍是最近一条 suppressed=0 的真发行）。
 *   · G4 聚并按 (project, kind) 分账：不同项目各自真发；同项目不同类目不互压。
 *   · G5 task_failed 语义零回归：仍聚并；`skipped`/`error` 仍不占用窗口（下一次真发照常放行）。
 *   · G6 未纳入聚并的类目（如 pause_needed）仍不聚并。
 *   · G7 静态口径：IM_AGG_KINDS 恰 ['task_failed','model_degrade','admin_notify']；
 *        exec-model-select.ts 两处调用点 kind 已就位；聚并判定只在 im-notify-log.ts 内（发送路径未改）。
 */
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  recordNotifyIntent,
  IM_AGG_KINDS,
  IM_FAIL_AGG_WINDOW_MS,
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

const root = path.join(__dirname, '..');
const A = 'apps/worker-ant-desktop';
const read = (rel: string): string => fs.readFileSync(path.join(root, rel), 'utf-8');

const SCHEMA = `
CREATE TABLE wa_im_notify_log (id TEXT PRIMARY KEY, project_id TEXT DEFAULT '', task_id TEXT DEFAULT '',
  kind TEXT NOT NULL, suppressed INTEGER DEFAULT 0, outcome TEXT DEFAULT '', detail TEXT DEFAULT '',
  at INTEGER NOT NULL);
`;

type AnyDb = { prepare: (sql: string) => { run: (...a: unknown[]) => unknown; all: (...a: unknown[]) => unknown[]; get: (...a: unknown[]) => unknown } };
const mkdb = (): AnyDb => { const d = new DatabaseSync(':memory:'); d.exec(SCHEMA); return d as unknown as AnyDb; };

const rows = (db: AnyDb): Array<{ kind: string; suppressed: number; outcome: string; project_id: string }> =>
  db.prepare('SELECT kind, suppressed, outcome, project_id FROM wa_im_notify_log ORDER BY at, rowid').all() as Array<
    { kind: string; suppressed: number; outcome: string; project_id: string }
  >;

async function main(): Promise<void> {
  const T0 = 1_800_000_000_000;

  // ═══ G1｜model_degrade：同项目窗内两条 ⇒ 只真发一条 ═══════════════════════════════
  console.log('\n【G1】model_degrade：同项目 5 分钟窗内连续两次 recordNotifyIntent');
  {
    const db = mkdb();
    const r1 = recordNotifyIntent(db as never, { projectId: 'p1', taskId: 't1', kind: 'model_degrade', now: T0 });
    const r2 = recordNotifyIntent(db as never, { projectId: 'p1', taskId: 't2', kind: 'model_degrade', now: T0 + 1_000 });
    eq(r1.suppressed, false, 'G1-1 ★第一次 model_degrade ⇒ suppressed=false（真发）');
    eq(r2.suppressed, true, 'G1-2 ★同项目窗内第二次 model_degrade ⇒ suppressed=true（聚并，不再真发）');
    ok(typeof r1.id === 'string' && typeof r2.id === 'string', 'G1-3 两次都落账（各有一个意图行 id）');
    const rs = rows(db);
    eq([rs.length, rs.filter((r) => r.suppressed === 0).length, rs.filter((r) => r.suppressed === 1).length], [2, 1, 1],
      'G1-4 ★仍入账两行：1 条 suppressed=0 + 1 条 suppressed=1（聚并 ≠ 静默）');
  }

  // ═══ G2｜admin_notify：缺省开聚并（用户拍板）═════════════════════════════════════
  console.log('\n【G2】admin_notify：同项目窗内两条 ⇒ 只真发一条');
  {
    const db = mkdb();
    const r1 = recordNotifyIntent(db as never, { projectId: 'p1', taskId: 't1', kind: 'admin_notify', now: T0 });
    const r2 = recordNotifyIntent(db as never, { projectId: 'p1', taskId: 't2', kind: 'admin_notify', now: T0 + 30_000 });
    eq([r1.suppressed, r2.suppressed], [false, true],
      'G2-1 ★admin_notify 第一次真发、窗内第二次聚并（suppressed=true）');
    const rs = rows(db);
    eq([rs.length, rs.filter((r) => r.suppressed === 0).length], [2, 1],
      'G2-2 admin_notify 两次均入账、恰 1 条真发');
  }

  // ═══ G3｜窗口边界与被聚并行不刷新窗口 ═══════════════════════════════════════════════
  console.log('\n【G3】窗口边界：满窗放行 + 被聚并行不刷新窗口');
  {
    const db = mkdb();
    recordNotifyIntent(db as never, { projectId: 'pw', taskId: 't1', kind: 'model_degrade', now: T0 }); // 真发，窗基线
    const mid = recordNotifyIntent(db as never, { projectId: 'pw', taskId: 't2', kind: 'model_degrade', now: T0 + 4 * 60_000 });
    eq(mid.suppressed, true, 'G3-1 窗内（4 分钟）第一次被聚并');
    const edge = recordNotifyIntent(db as never, { projectId: 'pw', taskId: 't3', kind: 'model_degrade', now: T0 + IM_FAIL_AGG_WINDOW_MS - 1 });
    eq(edge.suppressed, true, 'G3-2 差 1ms 满窗仍聚并（now - last.at < 窗口）——被聚并行不刷新窗口，窗基线仍是 T0 那条真发');
    const after = recordNotifyIntent(db as never, { projectId: 'pw', taskId: 't4', kind: 'model_degrade', now: T0 + IM_FAIL_AGG_WINDOW_MS });
    eq(after.suppressed, false, 'G3-3 ★满窗（now - last.at == 窗口）⇒ 放行真发（窗口判据严格 <）');
  }

  // ═══ G4｜聚并按 (project, kind) 分账 ════════════════════════════════════════════════
  console.log('\n【G4】聚并按 (project, kind) 分账：不跨项目、不跨类目');
  {
    const db = mkdb();
    const a1 = recordNotifyIntent(db as never, { projectId: 'pa', taskId: 't1', kind: 'model_degrade', now: T0 });
    const a2 = recordNotifyIntent(db as never, { projectId: 'pa', taskId: 't2', kind: 'model_degrade', now: T0 + 1_000 });
    const b1 = recordNotifyIntent(db as never, { projectId: 'pb', taskId: 't3', kind: 'model_degrade', now: T0 + 2_000 });
    const c1 = recordNotifyIntent(db as never, { projectId: 'pa', taskId: 't4', kind: 'admin_notify', now: T0 + 3_000 });
    eq([a1.suppressed, a2.suppressed, b1.suppressed, c1.suppressed], [false, true, false, false],
      'G4-1 不同项目各自真发；同项目不同类目互不聚并（按 (project, kind) 分账）');
  }

  // ═══ G5｜task_failed 既有语义零回归 ════════════════════════════════════════════════
  console.log('\n【G5】task_failed：仍聚并 + skipped/error 仍不占用窗口');
  {
    const db = mkdb();
    const f1 = recordNotifyIntent(db as never, { projectId: 'pf', taskId: 't1', kind: 'task_failed', now: T0 });
    const f2 = recordNotifyIntent(db as never, { projectId: 'pf', taskId: 't2', kind: 'task_failed', now: T0 + 1_000 });
    eq([f1.suppressed, f2.suppressed], [false, true], 'G5-1 task_failed 窗内两条 ⇒ 第一次真发、第二次聚并（既有行为不变）');

    // skipped / error 不占用窗口：先在窗内落一条 skipped + 一条 error，随后真发 intent 必须放行。
    const db2 = mkdb();
    const s = recordNotifyIntent(db2 as never, { projectId: 'pk', taskId: 't1', kind: 'task_failed', outcome: 'skipped', now: T0 });
    const e = recordNotifyIntent(db2 as never, { projectId: 'pk', taskId: 't2', kind: 'task_failed', outcome: 'error', now: T0 + 1_000 });
    const i = recordNotifyIntent(db2 as never, { projectId: 'pk', taskId: 't3', kind: 'task_failed', outcome: 'intent', now: T0 + 2_000 });
    eq([s.suppressed, e.suppressed, i.suppressed], [false, false, false],
      'G5-2 ★skipped/error 不占用窗口 ⇒ 随后 intent 真发不被聚并（task_failed 特例语义零回归）');

    // 同一条特例也适用于新纳入类目（NON_WINDOW_OUTCOMES 为全聚并类目共有语义）。
    const db3 = mkdb();
    recordNotifyIntent(db3 as never, { projectId: 'pm', taskId: 't1', kind: 'model_degrade', outcome: 'error', now: T0 });
    const m = recordNotifyIntent(db3 as never, { projectId: 'pm', taskId: 't2', kind: 'model_degrade', outcome: 'intent', now: T0 + 1_000 });
    eq(m.suppressed, false, 'G5-3 新类目同样：没发出去的那次（error）不占窗');
  }

  // ═══ G6｜非聚并类目仍不聚并 ═══════════════════════════════════════════════════════
  console.log('\n【G6】未纳入聚并的类目（pause_needed 等）仍逐条真发');
  {
    const db = mkdb();
    const p1 = recordNotifyIntent(db as never, { projectId: 'pp', taskId: 't1', kind: 'pause_needed', now: T0 });
    const p2 = recordNotifyIntent(db as never, { projectId: 'pp', taskId: 't2', kind: 'pause_needed', now: T0 + 1_000 });
    eq([p1.suppressed, p2.suppressed], [false, false], 'G6-1 pause_needed 不在 IM_AGG_KINDS ⇒ 两次都 suppressed=false');
  }

  // ═══ G7｜静态口径 ═════════════════════════════════════════════════════════════════
  console.log('\n【G7】静态：IM_AGG_KINDS 三类目 + 调用点 kind 就位');
  {
    eq([...IM_AGG_KINDS], ['task_failed', 'model_degrade', 'admin_notify'],
      'G7-1 ★IM_AGG_KINDS 恰 ["task_failed","model_degrade","admin_notify"]');
    const logSrc = read(`${A}/src/main/core/im/im-notify-log.ts`);
    ok(/IM_AGG_KINDS[^=]*=\s*\['task_failed',\s*'model_degrade',\s*'admin_notify'\]/.test(logSrc),
      'G7-2 源码字面量展开为三类目（grep 可核）');
    const selSrc = read(`${A}/src/main/core/exec-model-select.ts`);
    ok(/pushImNotify\([^)]*'model_degrade'\)/.test(selSrc), 'G7-3 调用点 model_degrade kind 已就位（exec-model-select.ts）');
    ok(/pushImNotify\([^)]*'admin_notify'\)/.test(selSrc), 'G7-4 调用点 admin_notify kind 已就位（exec-model-select.ts）');
    ok(IM_FAIL_AGG_WINDOW_MS === 5 * 60_000, 'G7-5 聚并窗仍为 5 分钟（IM_FAIL_AGG_WINDOW_MS=300000）');
  }

  console.log(`\n[rr_zx_20261214_4_s3] ${pass} passed, ${fail} failed`);
  if (fail > 0) process.exitCode = 1;
}

void main().catch((e) => { console.error(e); process.exit(1); });
