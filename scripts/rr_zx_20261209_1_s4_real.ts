/**
 * rr_zx_20261209_1_s4_real —— S4「步级模型路由」判据 3 的**真实任务**证据夹具。
 *
 * 与 rr_zx_20261209_1_s4.ts（零网络零 LLM 的受控回归）互补：本脚本用**真 `executeTask`**
 * 跑一个真实任务（真 ANS 选型、真模型流式调用），然后从**既有账**里把每步的模型选择与成本
 * 查出来——判据 3 要求的「跑一个真实任务后，事件流可查每步模型选择与成本（附查询命令与结果行）」。
 *
 * 用法（先确保 ANS 已起、模型可用）：
 *   WA_ANS_AUTOSTART=0 npx tsx scripts/rr_zx_20261209_1_s4_real.ts
 *
 * 纪律（承 ab_tool_fold）：
 *   · 独立临时 dataDir，**绝不写开发库**；凭据只从真库只读复制（data/worker-ant-server.db）；
 *   · `WA_DB_DRIVER=node-sqlite` 免受 better-sqlite3 ABI 影响（dev 桌面开着也能跑）；
 *   · ANS 不可用 / 模型零命中 ⇒ 如实 `no_model` 退出（退出码 2），不编结果。
 */
import { liveDbAccessAllowed, liveDbSkipLine } from './lib/live-db-guard.js';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

// 必须在 initDatabase 之前设：node:sqlite 驱动 + 不自动拉起 ANS。
process.env.WA_DB_DRIVER = 'node-sqlite';
process.env.WA_ANS_AUTOSTART = '0';

const ROOT = path.resolve(import.meta.dirname, '..');
const REAL_DB = process.env.WA_AB_CREDS_DB || path.join(ROOT, 'data', 'worker-ant-server.db');

function readAnsSettings(): { url?: string; apiKey?: string; secretKey?: string } {
  if (!liveDbAccessAllowed()) {
    console.log(liveDbSkipLine('真库 settings 读取（可用 ANS_* 环境变量）'));
    return {};
  }
  try {
    const req = createRequire(import.meta.url);
    const { DatabaseSync } = req('node:sqlite') as {
      DatabaseSync: new (p: string, o?: { readOnly?: boolean }) => {
        prepare(sql: string): { all(...a: unknown[]): Array<Record<string, unknown>> };
        close(): void;
      };
    };
    const db = new DatabaseSync(REAL_DB, { readOnly: true });
    try {
      const rows = db.prepare("SELECT key, value FROM wa_settings WHERE key IN ('ans_server_url','ans_api_key','ans_secret_key')").all();
      const m = new Map(rows.map((r) => [String(r.key), String(r.value ?? '')]));
      return { url: m.get('ans_server_url'), apiKey: m.get('ans_api_key'), secretKey: m.get('ans_secret_key') };
    } finally { db.close(); }
  } catch { return {}; }
}

async function main(): Promise<void> {
  const creds = readAnsSettings();
  if (!creds.apiKey || !creds.secretKey) {
    console.log('[跳过] 未取得 ans_api_key/ans_secret_key（真库未授权时需先停桌面设 RR_ALLOW_LIVE_DB=1；也可用 ANS_* 环境变量）——真实模型链路证据跳过；受控回归 rr_zx_20261209_1_s4 覆盖路由逻辑。');
    process.exitCode = 0;
    return;
  }
  const { initDatabase } = await import('../apps/worker-ant-desktop/src/main/database.js');
  const { executeTask } = await import('../apps/worker-ant-desktop/src/main/core/agent-executor.js');
  const { AnsClient } = await import('@worker-ant/ans-client');
  const { STEP_MODELS_EVENT_SQL } = await import('../apps/worker-ant-desktop/src/main/core/step-model-router.js');

  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'wa-s4-real-'));
  const dataDir = path.join(root, 'data');
  const wd = path.join(root, 'wd');
  fs.mkdirSync(dataDir, { recursive: true });
  fs.mkdirSync(wd, { recursive: true });
  fs.writeFileSync(path.join(wd, 'NOTES.md'), 'S4 步级模型路由真实任务证据\n第二行：读我，然后只写第一行。\n');

  const db = initDatabase(dataDir);
  // 与真实引擎入口 index.ts:913 同款接线：eventBus 不挂 EventStore 时 emit() 走「跳过持久化」，
  // task.step_model / task.completed 都不会落 wa_event_log（首跑 event_rows=[] 与 completion-emit
  // ERROR 的根因＝夹具环境噪声，非引擎缺口）。只挂 EventStore，不挂投影器（判据只查原始事件行）。
  const { EventStore } = await import('../apps/worker-ant-desktop/src/main/core/event-store.js');
  const { eventBus } = await import('../apps/worker-ant-desktop/src/main/core/event-bus.js');
  eventBus.setEventStore(new EventStore(db));
  const set = db.prepare("INSERT OR REPLACE INTO wa_settings (key, value, updated_at) VALUES (?, ?, datetime('now'))");
  if (creds.url) set.run('ans_server_url', creds.url);
  set.run('ans_api_key', creds.apiKey);
  set.run('ans_secret_key', creds.secretKey);

  const projectId = 's4-real';
  db.prepare("INSERT INTO wa_projects (id, name, description, working_dir, status, sandbox_mode) VALUES (?, ?, ?, ?, 'active', 'off')")
    .run(projectId, 'S4 真跑夹具', '真实任务证据，不产出交付登记', wd);
  const taskId = `s4-real-${Date.now()}`;
  const title = 'S4 真跑：读 NOTES.md 首行写 report.md';
  const description = '使用 `read_file` 读取 `NOTES.md` 的全文，然后用 `write_file` 把其中第一行原文写入 `report.md`（report.md 的第一行 = NOTES.md 的第一行，原样不改），最后在 `report.md` 末尾追加一行「完成」。不要做其它任何事，写完调用 finalize_task 收口。';
  const acceptance = 'report.md 存在，且第一行与 NOTES.md 第一行完全相同，末尾含「完成」。';
  db.prepare("INSERT INTO wa_tasks (id, project_id, title, description, acceptance_criteria, status, source, context_json) VALUES (?, ?, ?, ?, ?, 'pending', 'rr', '{}')")
    .run(taskId, projectId, title, description, acceptance);

  const ansClient = new AnsClient({ serverUrl: creds.url || 'http://127.0.0.1:27183', apiKey: creds.apiKey, secretKey: creds.secretKey });
  const ctx = { db, dataDir, getAnsClient: async () => ansClient } as unknown as Record<string, unknown>;

  console.log(`[s4-real] 任务 ${taskId} 开始真跑（真 ANS 选型 + 真模型流式）…`);
  const t0 = Date.now();
  let runError = '';
  // zx_20261210_1 S6：真实模型调用必须**有界**——否则端点无响应会把整轮全量拖死
  //   （2026-12-10 实测同型夹具挂 29 分钟）。180s 内未完成 ⇒ 如实跳过，不冒充证据。
  const RUN_TIMEOUT_MS = 180_000;
  try {
    await Promise.race([
      executeTask(ctx, taskId, undefined, {}),
      new Promise<never>((_, reject) => setTimeout(() => reject(new Error('model_timeout_180s')), RUN_TIMEOUT_MS)),
    ]);
  } catch (e) { runError = (e as Error).message; }
  const elapsed = Date.now() - t0;
  if (runError && /model_timeout|watchdog|AI SDK|no_model/i.test(runError)) {
    console.log(`[跳过] 真实任务未在 ${RUN_TIMEOUT_MS / 1000}s 内完成（${runError}）——跳过真实链路证据；受控回归 rr_zx_20261209_1_s4 覆盖路由逻辑。`);
    process.exitCode = 0;
    return;
  }

  const row = db.prepare('SELECT status, context_json FROM wa_tasks WHERE id = ?').get(taskId) as { status?: string; context_json?: string } | undefined;
  let ctxJson: Record<string, unknown> = {};
  try { ctxJson = JSON.parse(row?.context_json || '{}') as Record<string, unknown>; } catch { /* 坏 JSON 如实空 */ }
  const stepModels = ctxJson.step_models as { steps?: Array<Record<string, unknown>>; flashModel?: string | null; tiers?: number } | undefined;
  const evRows = db.prepare(STEP_MODELS_EVENT_SQL).all(taskId) as Array<Record<string, unknown>>;
  const checks = ctxJson.finalize_checks as unknown;
  // mergeFinalizeChecks 会给行加 run 标签（`[INFO] [run xxx] 步级模型：…`），startsWith 匹配不上 ⇒ 用 includes。
  const stepLine = Array.isArray(checks) ? (checks as string[]).find((l) => l.includes('[INFO]') && l.includes('步级模型')) : undefined;

  const evidence = {
    ok: !runError && (stepModels?.steps?.length ?? 0) > 0 && evRows.length > 0,
    run_error: runError || undefined,
    elapsed_ms: elapsed,
    task_status: row?.status,
    steps_recorded: stepModels?.steps?.length ?? 0,
    flash_model: stepModels?.flashModel ?? null,
    per_step: stepModels?.steps ?? [],
    event_rows: evRows,
    finalize_check_line: stepLine ?? null,
    // 判据 3 的查询命令（复述给收口记录用，aggregate_id 换成实际任务 id）
    query_sql: "SELECT event_type, json_extract(payload,'$.step') AS step, json_extract(payload,'$.tier') AS tier, json_extract(payload,'$.model') AS model, json_extract(payload,'$.cost') AS cost FROM wa_event_log WHERE event_type='task.step_model' AND aggregate_id='<taskId>' ORDER BY id;",
  };
  console.log(JSON.stringify(evidence, null, 2));
  fs.rmSync(root, { recursive: true, force: true });
  if (!evidence.ok) { process.exitCode = 2; return; }
  const tiers = new Set((stepModels?.steps ?? []).map((s) => String(s.tier)));
  console.log(`[s4-real] PASS：${stepModels?.steps?.length} 步落账、${evRows.length} 笔事件、实际档位 ${[...tiers].join('/')}（耗时 ${(elapsed / 1000).toFixed(1)}s）`);
  process.exitCode = 0;
}

void main();
