/**
 * zx_20261224_1 B_perf 受控复跑：总览/任务详情首屏性能优化。
 *
 * 分组：
 *   A health-check：默认全量 integrity_check 不回归；dbCheckMode=quick 走 quick_check(1) 且依据如实写 quick_check
 *   B admin.ipc：健康报告短缓存 + 交互档 quick 接线（静态）
 *   C DashboardPage：loadAll 并行 + 同 tab in-flight 合并（静态）
 *   D useTaskDetailState：主数据先 setLoading(false)，次要读取 Promise.allSettled 并行，不再串行 await dispatchPreview/项目/列表/事件/参数/相似
 */
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { NEEDED_TABLES, runHealthCheck } from '../apps/worker-ant-desktop/src/main/core/health-check.js';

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
const SELF = path.basename(__filename).replace(/\.ts$/, '');

function makeDb(): DatabaseSync {
  const db = new DatabaseSync(':memory:');
  for (const t of NEEDED_TABLES) {
    if (t === 'wa_im_channels') db.exec('CREATE TABLE wa_im_channels (id TEXT, status TEXT, enabled INTEGER)');
    else db.exec(`CREATE TABLE ${t} (id TEXT)`);
  }
  return db;
}

function dbItemOf(r: { items: Array<{ key: string; level: string; evidence: string }> }) {
  return r.items.find((i) => i.key === 'db')!;
}

async function main(): Promise<void> {
  console.log('\n【A】health-check 档位');
  const db = makeDb();
  try {
    const deps = {
      db: db as never,
      probeAns: async () => ({ ok: true, status: 200, detail: 'ok' }),
      scheduler: { isRunning: () => true, lastTickAt: () => Date.now() },
      heartbeatFile: null,
      readTextFile: null,
      diskFree: null,
      memory: () => ({ heapUsed: 1, rss: 1 }),
    };
    const full = await runHealthCheck(deps as never);
    const dbFull = dbItemOf(full as never);
    eq(dbFull.level, 'ok', 'A1 默认档（full）健康');
    ok(dbFull.evidence.includes('integrity_check=ok') && !dbFull.evidence.includes('quick_check'), 'A2 默认档依据写 integrity_check（旧判据不回归）', dbFull.evidence);
    const quick = await runHealthCheck({ ...deps, dbCheckMode: 'quick' } as never);
    const dbQuick = dbItemOf(quick as never);
    eq(dbQuick.level, 'ok', 'A3 quick 档健康');
    ok(dbQuick.evidence.includes('quick_check=ok') && !dbQuick.evidence.includes('integrity_check=ok'), 'A4 quick 档依据如实写 quick_check（不冒充全量）', dbQuick.evidence);
  } finally { db.close(); }

  console.log('\n【B】admin.ipc 健康缓存 + quick 档接线');
  {
    const src = fs.readFileSync(path.join(root, 'apps/worker-ant-desktop/src/main/ipc/admin.ipc.ts'), 'utf-8');
    ok(src.includes('HEALTH_REPORT_TTL_MS') && src.includes("dbCheckMode: 'quick'") && src.includes('healthReportInflight'), 'B1 admin:health 走 15s 短缓存 + in-flight 合并 + quick 档');
    ok(src.includes('const getHealthReport') && src.includes('await getHealthReport()'), 'B2 admin:health 调用缓存健康报告');
  }

  console.log('\n【C】DashboardPage.loadAll 并行 + 合并');
  {
    const src = fs.readFileSync(path.join(root, 'apps/worker-ant-desktop/renderer/src/pages/DashboardPage.tsx'), 'utf-8');
    ok(src.includes('loadInflightRef') && src.includes("if (cur && cur.tab === tab) return cur.promise"), 'C1 loadAll 同 tab in-flight 合并');
    ok((src.match(/jobs\.push\(run\(/g) ?? []).length >= 9, 'C2 独立 IPC 全部放进并行 jobs');
    ok(src.includes('Promise.all(jobs)'), 'C3 并行等待全部 jobs 后刷新 healthUpdatedAt');
    // 关键调用都在某个 jobs.push(run(...)) 内（并行发射），不是 loadAll 顶层串行 await
    const iLoadAll = src.indexOf('const loadAll = useCallback');
    const inParallelJob = (needle: string): boolean => {
      const i = src.indexOf(needle, iLoadAll);
      return i > iLoadAll && src.lastIndexOf('jobs.push(run(', i) > iLoadAll;
    };
    ok(inParallelJob("const d = await invoke<EventItem[]>('admin:events')"), 'C4 admin:events 在并行 job 内');
    ok(inParallelJob('const ov = await invoke<{bottlenecks'), 'C5 admin:overview 在并行 job 内');
  }

  console.log('\n【D】TaskDetail 首屏提前渲染 + 并行次要读取');
  {
    const src = fs.readFileSync(path.join(root, 'apps/worker-ant-desktop/renderer/src/hooks/useTaskDetailState.ts'), 'utf-8');
    const iLoad = src.indexOf('async function loadProject');
    const iPid = src.indexOf('const pid = taskData.task.project_id', iLoad);
    const iLoadingFalse = src.indexOf('setLoading(false);', iLoad);
    ok(iPid > iLoad && iLoadingFalse > iLoad && iLoadingFalse < iPid, 'D1 主数据就绪即 setLoading(false)（早于次要读取）');
    ok(src.includes('void Promise.allSettled(['), 'D2 次要读取用 Promise.allSettled 并行');
    const seg = src.slice(iLoad, src.indexOf('async function refreshDeliverablesLight', iLoad));
    ok(!seg.includes('const proj = await projects.get('), 'D3 不再串行 await projects.get');
    ok(!seg.includes('const allTasks = await tasks.listAll('), 'D4 不再串行 await tasks.listAll');
    ok(!seg.includes('await knowledgeApi.dispatchPreview('), 'D5 不再串行 await dispatchPreview');
    const iSel = src.indexOf('async function selectTask');
    const selSeg = src.slice(iSel, src.indexOf('async function loadMoreConvs', iSel));
    ok(!selSeg.includes('await knowledgeApi.dispatchPreview(') && !selSeg.includes('const ev = await tasks.events('), 'D6 selectTask 三附属读取并行（不串行）');
  }

  console.log(`\n[${SELF}] ${pass} passed, ${fail} failed`);
  if (fail > 0) process.exit(1);
}

void main().catch((e) => {
  console.error(`\n[${SELF}] 运行失败：${(e as Error).stack ?? (e as Error).message}`);
  process.exit(1);
});
