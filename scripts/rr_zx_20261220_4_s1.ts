/**
 * zx_20261220_4 S1 回归 —— 自愈判定按实例与启动序归真。
 *
 * 覆盖：
 *   A `detailTargetMatches` 纯函数边界（目标 id 前缀相似不误配）；
 *   B 启动竞态：6 台守护进程旧 `updated_at` → 未刷心跳 runHealthScan 产账（正面），touch 后 0 行（反侧）；
 *     `tickDaemonHeartbeats` 刷新存活进程心跳（假 runtimeProcesses，不 spawn 真进程）；
 *   C 复验按目标实例：t1→t2 不互相降级；同目标 t1 再发才降 failed（复验复发）；
 *     4 台不同守护同拍 ⇒ pending×3 + skipped_alarm，且无一条含「复验复发」；
 *   D 告警冷却：熔断首次落行（含对策），窗内第二次不新增行（仍返回 skipped_alarm、healFn 未调），
 *     把该行回拨 2 小时后再次落行；
 *   E 静态接线：autoStartDaemons 写心跳、startDaemonHealthCheck 启动即跑一拍 + 60s cadence。
 * 纪律：断言文案不含失败字形；零网络；不依赖真实墙钟（时间用 SQLite datetime('now') 相对式）。
 */
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  tryHeal,
  runHealthScan,
  detailTargetMatches,
  ALARM_REPEAT_COOLDOWN_MS,
  SELF_HEALING_LOGS_DDL,
} from '../apps/worker-ant-desktop/src/main/core/self-healing-monitor.js';
import {
  touchDaemonHeartbeat,
  tickDaemonHeartbeats,
  runtimeProcesses,
} from '../apps/worker-ant-desktop/src/main/core/daemon-supervisor.js';

let pass = 0;
let fail = 0;
function ok(cond: boolean, label: string, detail?: string): void {
  if (cond) { pass++; console.log(`  ok ${label}${detail ? ` — ${detail}` : ''}`); }
  else { fail++; console.error(`  FAIL ${label}${detail ? ` — ${detail}` : ''}`); }
}
function eq(actual: unknown, expect: unknown, label: string): void {
  const a = JSON.stringify(actual); const e = JSON.stringify(expect);
  ok(a === e, label, `${a} vs ${e}`);
}
const root = path.join(__dirname, '..');
const read = (rel: string): string => fs.readFileSync(path.join(root, rel), 'utf-8');

const SCHEMA = `
CREATE TABLE wa_projects (
  id TEXT PRIMARY KEY, name TEXT NOT NULL, description TEXT DEFAULT '',
  status TEXT DEFAULT 'active', context_json TEXT DEFAULT '{}',
  created_at TEXT DEFAULT (datetime('now')), updated_at TEXT DEFAULT (datetime('now'))
);
CREATE TABLE wa_tasks (
  id TEXT PRIMARY KEY, project_id TEXT, title TEXT NOT NULL, description TEXT DEFAULT '',
  status TEXT DEFAULT 'pending', context_json TEXT DEFAULT '{}', priority INTEGER DEFAULT 0,
  depends_on TEXT DEFAULT '', parent_task_id TEXT DEFAULT '', source TEXT DEFAULT 'user',
  acceptance_criteria TEXT DEFAULT '', position_id TEXT DEFAULT '',
  created_at TEXT DEFAULT (datetime('now')), updated_at TEXT DEFAULT (datetime('now'))
);
CREATE TABLE wa_task_conversations (
  id TEXT PRIMARY KEY, task_id TEXT REFERENCES wa_tasks(id),
  role TEXT NOT NULL, content TEXT DEFAULT '', tool_calls TEXT,
  token_count INTEGER DEFAULT 0, created_at TEXT DEFAULT (datetime('now'))
);
CREATE TABLE wa_settings (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at TEXT DEFAULT (datetime('now')));
CREATE TABLE wa_deliverables (id TEXT PRIMARY KEY, project_id TEXT, task_id TEXT, name TEXT,
  type TEXT, status TEXT, updated_at TEXT, created_at TEXT DEFAULT (datetime('now')));
CREATE TABLE wa_jobs (id TEXT PRIMARY KEY, type TEXT, payload TEXT, status TEXT DEFAULT 'pending',
  created_at TEXT DEFAULT (datetime('now')), started_at TEXT, completed_at TEXT, scheduled_at TEXT, error TEXT);
` + SELF_HEALING_LOGS_DDL;

type AnyDb = ReturnType<typeof makeDb>;
function makeDb(): DatabaseSync {
  const d = new DatabaseSync(':memory:');
  d.exec(SCHEMA);
  return d;
}
interface LogRow { id: string; anomaly: string; action: string; success: number; outcome: string | null; detail: string | null }
const logsOf = (d: AnyDb, anomaly?: string): LogRow[] => (anomaly
  ? d.prepare('SELECT id, anomaly, action, success, outcome, detail FROM wa_self_healing_logs WHERE anomaly = ? ORDER BY rowid ASC').all(anomaly)
  : d.prepare('SELECT id, anomaly, action, success, outcome, detail FROM wa_self_healing_logs ORDER BY rowid ASC').all()) as unknown as LogRow[];

function main(): void {
  console.log('\n【A】detailTargetMatches 边界');
  {
    ok(detailTargetMatches('target: t1', 't1'), 'A-1 精确匹配');
    ok(detailTargetMatches('target: t1 · 待下轮复验', 't1'), 'A-2 带后缀匹配');
    ok(detailTargetMatches('target: t1 · 守护进程「甲」', 't1'), 'A-3 带实例说明匹配');
    ok(!detailTargetMatches('target: t10 · 别的', 't1'), 'A-4 前缀相似 t10 不误配 t1');
    ok(!detailTargetMatches('target: t1', 't10'), 'A-5 目标 t10 不误配 t1 行');
    ok(!detailTargetMatches(null, 't1'), 'A-6 null 不匹配');
    ok(!detailTargetMatches('只是记了一笔', 't1'), 'A-7 无 target 前缀不匹配');
    ok(!detailTargetMatches('target: t1', ''), 'A-8 空目标不匹配');
  }

  console.log('\n【B】启动竞态：心跳刷新前后 runHealthScan 两侧标本');
  {
    const d1 = makeDb();
    for (let i = 1; i <= 6; i++) {
      d1.prepare("INSERT INTO wa_deliverables (id, name, type, status, updated_at) VALUES (?, ?, 'daemon', 'running', datetime('now','-20 minutes'))")
        .run(`D${i}`, `守护${i}`);
    }
    runHealthScan(d1 as never);
    const before = logsOf(d1, '守护进程无心跳');
    ok(before.length > 0, 'B-1 未刷心跳：6 台旧守护被扫描到并落账（0→N 正面）', `rows=${before.length}`);
    ok(before.every((r) => r.outcome === 'pending_recheck' || r.outcome === 'skipped_alarm'),
      'B-2 未刷心跳侧结果态只有待复验/熔断（无凭空 healed）', before.map((r) => r.outcome).join(','));
    ok(!before.some((r) => (r.detail ?? '').includes('复验复发')),
      'B-3 6 台同拍扫描无一条假「复验复发」（按目标复验 + 熔断冷却）');

    const d2 = makeDb();
    for (let i = 1; i <= 6; i++) {
      d2.prepare("INSERT INTO wa_deliverables (id, name, type, status, updated_at) VALUES (?, ?, 'daemon', 'running', datetime('now','-20 minutes'))")
        .run(`D${i}`, `守护${i}`);
      touchDaemonHeartbeat(d2, `D${i}`);
    }
    const fresh = (d2.prepare("SELECT COUNT(*) c FROM wa_deliverables WHERE type='daemon' AND updated_at >= datetime('now','-1 minutes')").get() as { c: number }).c;
    eq(fresh, 6, 'B-4 6 台守护 touch 后 updated_at 均为当前（0→6）');
    runHealthScan(d2 as never);
    eq(logsOf(d2, '守护进程无心跳').length, 0, 'B-5 已刷心跳：runHealthScan 对 6 台不落任何失联账（反侧）');

    // tickDaemonHeartbeats：用假 runtimeProcesses 条目（不 spawn 真进程）验证一拍刷新
    const d3 = makeDb();
    d3.prepare("INSERT INTO wa_deliverables (id, name, type, status, updated_at) VALUES ('K1', '存活守护', 'daemon', 'running', datetime('now','-30 minutes'))").run();
    runtimeProcesses.clear();
    runtimeProcesses.set('K1', { process: null, startedAt: Date.now() });
    tickDaemonHeartbeats(d3 as never);
    runtimeProcesses.clear();
    const c3 = (d3.prepare("SELECT COUNT(*) c FROM wa_deliverables WHERE id='K1' AND updated_at >= datetime('now','-1 minutes')").get() as { c: number }).c;
    eq(c3, 1, 'B-6 tickDaemonHeartbeats 刷新存活进程心跳（0→1）');

    // 类型不符（非 daemon）不被 touch 误改
    const d4 = makeDb();
    d4.prepare("INSERT INTO wa_deliverables (id, name, type, status, updated_at) VALUES ('M1', 'MCP成果', 'mcp', 'running', datetime('now','-30 minutes'))").run();
    touchDaemonHeartbeat(d4 as never, 'M1');
    const c4 = (d4.prepare("SELECT COUNT(*) c FROM wa_deliverables WHERE id='M1' AND updated_at < datetime('now','-10 minutes')").get() as { c: number }).c;
    eq(c4, 1, 'B-7 touchDaemonHeartbeat 只动 type=daemon 行（mcp 行不被改）');
  }

  console.log('\n【C】复验按目标实例（不张冠李戴）');
  {
    const d = makeDb();
    const r1 = tryHeal(d as never, 't1', '守护进程无心跳', '标记为stale', () => 'healed', 'target: t1 · 守护进程「守一」');
    const r2 = tryHeal(d as never, 't2', '守护进程无心跳', '标记为stale', () => 'healed', 'target: t2 · 守护进程「守二」');
    const rows2 = logsOf(d, '守护进程无心跳');
    eq(r1, 'pending_recheck', 'C-1 t1 首次处置记 pending_recheck');
    eq(r2, 'pending_recheck', 'C-2 t2 处置记 pending_recheck');
    eq(rows2.length, 2, 'C-3 两行各自落账');
    eq(rows2[0]?.outcome, 'pending_recheck', 'C-4 不同目标 t2 不把 t1 降级（反侧：无假复验复发）');
    ok(!(rows2[0]?.detail ?? '').includes('复验复发'), 'C-5 t1 detail 未被写入「复验复发」');

    const r3 = tryHeal(d as never, 't1', '守护进程无心跳', '标记为stale', () => 'healed', 'target: t1 · 守护进程「守一」');
    const rows3 = logsOf(d, '守护进程无心跳');
    eq(rows3.length, 3, 'C-6 同目标 t1 再发一笔落第 3 行');
    eq([r3, rows3[0]?.outcome], ['pending_recheck', 'failed'], 'C-7 同目标复发 ⇒ 上一笔 t1 降 failed');
    ok((rows3[0]?.detail ?? '').includes('复验复发'), 'C-8 降级原因含「复验复发」');
    eq(rows3[1]?.outcome, 'pending_recheck', 'C-9 t2 仍保持待复验（不受 t1 复发牵连）');
  }

  console.log('\n【C2】4 台不同守护同拍扫描：待复验×3 + 熔断，无假复验复发');
  {
    const d = makeDb();
    for (const [id, name] of [['D1', '甲'], ['D2', '乙'], ['D3', '丙'], ['D4', '丁']] as const) {
      d.prepare("INSERT INTO wa_deliverables (id, name, type, status, updated_at) VALUES (?, ?, 'daemon', 'running', datetime('now','-20 minutes'))").run(id, name);
    }
    runHealthScan(d as never);
    const rows = logsOf(d, '守护进程无心跳');
    eq(rows.map((r) => r.outcome), ['pending_recheck', 'pending_recheck', 'pending_recheck', 'skipped_alarm'],
      'C2-1 前三台待复验、第四台触发 24h≥3 熔断（熔断仍按异常类型）');
    ok(!rows.some((r) => (r.detail ?? '').includes('复验复发')), 'C2-2 四行均无假「复验复发」');
    ok(rows[0]?.detail?.includes('守护进程「甲」') === true, 'C2-3 实例信息仍在 detail');
  }

  console.log('\n【D】熔断告警冷却合并');
  {
    eq(ALARM_REPEAT_COOLDOWN_MS, 60 * 60 * 1000, 'D-1 冷却窗常量 60 分钟');
    const d = makeDb();
    for (let i = 0; i < 3; i++) {
      d.prepare("INSERT INTO wa_self_healing_logs (id, anomaly, action, success, outcome) VALUES (?, '测试异常', 'seed', 0, 'recorded')").run(`seed-${i}`);
    }
    let called = false;
    const r1 = tryHeal(d as never, 'x1', '测试异常', '处置', () => { called = true; return 'healed'; }, 'target: x1');
    const rows1 = logsOf(d, '测试异常');
    eq([r1, called], ['skipped_alarm', false], 'D-2 熔断首次返回 skipped_alarm，healFn 未被调');
    eq(rows1.length, 4, 'D-3 首次熔断落 1 行（总数 3→4）');
    ok((rows1[3]?.detail ?? '').includes('对策：'), 'D-4 首次熔断行 detail 含具体对策');
    ok(rows1[3]?.action === 'ALARM_SKIPPED', 'D-5 行 action=ALARM_SKIPPED');

    const r2 = tryHeal(d as never, 'x2', '测试异常', '处置', () => { called = true; return 'healed'; }, 'target: x2');
    eq([r2, logsOf(d, '测试异常').length], ['skipped_alarm', 4], 'D-6 冷却窗内第二次熔断不新增行（仍返回 skipped_alarm）');
    eq(called, false, 'D-7 冷却窗内也未调 healFn');

    d.prepare("UPDATE wa_self_healing_logs SET created_at = datetime('now','-2 hours') WHERE action = 'ALARM_SKIPPED'").run();
    const r3 = tryHeal(d as never, 'x2', '测试异常', '处置', () => 'healed', 'target: x2');
    eq([r3, logsOf(d, '测试异常').length], ['skipped_alarm', 5], 'D-8 超过冷却窗后再次落行（4→5）');
  }

  console.log('\n【E】静态接线');
  {
    const ds = read('apps/worker-ant-desktop/src/main/core/daemon-supervisor.ts');
    ok(/export function touchDaemonHeartbeat\(/.test(ds), 'E-1 daemon-supervisor 导出 touchDaemonHeartbeat');
    ok(/export function tickDaemonHeartbeats\(/.test(ds), 'E-2 daemon-supervisor 导出 tickDaemonHeartbeats');
    const autoBody = ds.slice(ds.indexOf('export function autoStartDaemons('), ds.indexOf('export function startDaemonHealthCheck('));
    const setIdx = autoBody.indexOf('runtimeProcesses.set(');
    const touchIdx = autoBody.indexOf('touchDaemonHeartbeat(db,');
    ok(setIdx >= 0 && touchIdx > setIdx, 'E-3 autoStartDaemons 在 runtimeProcesses.set 之后立即写心跳');
    const hcBody = ds.slice(ds.indexOf('export function startDaemonHealthCheck('));
    const tickIdx = hcBody.indexOf('tickDaemonHeartbeats(db)');
    const ivIdx = hcBody.indexOf('setInterval(');
    ok(tickIdx >= 0 && tickIdx < ivIdx && /60_000/.test(hcBody), 'E-4 startDaemonHealthCheck 启动立即一拍 + 60s cadence');

    const mon = read('apps/worker-ant-desktop/src/main/core/self-healing-monitor.ts');
    ok(/export function detailTargetMatches\(/.test(mon), 'E-5 self-healing-monitor 导出 detailTargetMatches');
    ok(/demoteRecurredPending\(db, anomaly, targetId\)/.test(mon), 'E-6 tryHeal 把 targetId 传入 demoteRecurredPending');
    ok(/ALARM_SKIPPED' AND created_at > datetime\('now', \?\)/.test(mon), 'E-7 冷却查询按 ALARM_SKIPPED + 参数化时间窗');
  }

  console.log(`\n汇总：pass=${pass} fail=${fail}`);
  if (fail > 0) process.exit(1);
}

main();
