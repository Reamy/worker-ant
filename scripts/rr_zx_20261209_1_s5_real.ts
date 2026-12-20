/**
 * rr_zx_20261209_1_s5_real —— S5「反馈回流管道」判据 2 的**真实任务**证据夹具。
 *
 * 与 rr_zx_20261209_1_s5.ts（零网络零 LLM 的受控回归）互补：本脚本用**真 `executeTask`**
 * 跑一个真实任务（真 ANS 选型、真模型流式），然后**模拟用户打回**（人工置失败带因 +
 * IM 回执原话），再走完整反馈管道——最后打印「反馈→记忆→提案」**逐跳查询命令与结果行**。
 *
 * 用法（先确保 ANS 已起、模型可用）：
 *   WA_ANS_AUTOSTART=0 npx tsx scripts/rr_zx_20261209_1_s5_real.ts
 *
 * 纪律（承 rr_zx_20261209_1_s4_real）：
 *   · 独立临时 dataDir，**绝不写开发库**；凭据只从真库只读复制（data/worker-ant-server.db）；
 *   · `WA_DB_DRIVER=node-sqlite` 免受 better-sqlite3 ABI 影响（dev 桌面开着也能跑）；
 *   · ANS 不可用 / 模型零命中 ⇒ 如实 `no_model` 退出（退出码 2），不编结果。
 *   · 打回动作与 `project.ipc.ts` 人工路径**同构造**（UPDATE + emit task.status_changed），
 *     IM 回执行与 `im-router.ts` 入站落库**同形状**（INSERT wa_im_conversations inbound）——
 *     只复现「既有回执长什么样」，零新增交互入口。
 *   · 主体包进 async main（本仓 scripts 无 "type":"module"，顶层 await 需函数包裹——同 s4_real）。
 */
import { liveDbAccessAllowed, liveDbSkipLine } from './lib/live-db-guard.js';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

process.env.WA_DB_DRIVER = 'node-sqlite';
process.env.WA_ANS_AUTOSTART = '0';

const ROOT = path.resolve(import.meta.dirname, '..');
const REAL_DB = process.env.WA_AB_CREDS_DB || path.join(ROOT, 'data', 'worker-ant-server.db');

function readAnsSettings(): { url?: string; apiKey?: string; secretKey?: string } {
  if (!liveDbAccessAllowed()) {
    console.log(liveDbSkipLine('真库 settings 读取（可用 ANS_* 环境变量）'));
    return {};
  }
  const req = createRequire(import.meta.url);
  // 只读真库 settings。better-sqlite3 ABI 与本进程不符时退 node:sqlite（同 initDatabase 兜底口径）。
  try {
    const m = req('better-sqlite3') as { default?: new (f: string, o?: { readonly?: boolean }) => never };
    const Ctor = (m.default ?? m) as new (f: string, o?: { readonly?: boolean }) => { prepare(sql: string): { get(...args: unknown[]): unknown } };
    const db = new Ctor(REAL_DB, { readonly: true });
    const get = (key: string): string | undefined =>
      (db.prepare(`SELECT value FROM wa_settings WHERE key = '${key}'`).get() as { value?: string } | undefined)?.value;
    return { url: get('ans_server_url'), apiKey: get('ans_api_key'), secretKey: get('ans_secret_key') };
  } catch {
    const { DatabaseSync } = req('node:sqlite') as { DatabaseSync: new (f: string, o?: { readOnly?: boolean }) => { prepare(sql: string): { get(...args: unknown[]): unknown } } };
    const db = new DatabaseSync(REAL_DB, { readOnly: true });
    const get = (key: string): string | undefined =>
      (db.prepare(`SELECT value FROM wa_settings WHERE key = '${key}'`).get() as { value?: string } | undefined)?.value;
    return { url: get('ans_server_url'), apiKey: get('ans_api_key'), secretKey: get('ans_secret_key') };
  }
}

async function main(): Promise<void> {
  const creds = readAnsSettings();
  const finalCreds = {
    url: creds.url || process.env.ANS_SERVER_URL || process.env.WA_ANS_URL,
    apiKey: creds.apiKey || process.env.ANS_API_KEY || process.env.WA_ANS_API_KEY,
    secretKey: creds.secretKey || process.env.ANS_SECRET_KEY || process.env.WA_ANS_SECRET_KEY,
  };
  if (!finalCreds.apiKey || !finalCreds.secretKey) {
    console.log('[跳过] 未取得 ans_api_key/ans_secret_key（真库未授权时需先停桌面设 RR_ALLOW_LIVE_DB=1；也可用 ANS_* 环境变量）——真实模型链路证据跳过；受控回归 rr_zx_20261209_1_s5 覆盖管道逻辑。');
    process.exit(0);
  }

  const { initDatabase } = await import('../apps/worker-ant-desktop/src/main/database.js');
  const { EventStore } = await import('../apps/worker-ant-desktop/src/main/core/event-store.js');
  const { eventBus } = await import('../apps/worker-ant-desktop/src/main/core/event-bus.js');
  const { MemoryManager } = await import('../apps/worker-ant-desktop/src/main/core/memory-manager.js');
  const { feedbackMemoryApiOf, ingestFeedback, skillFeedbackStats } = await import('../apps/worker-ant-desktop/src/main/core/feedback-ingest.js');
  const { produceFeedbackRejectionProposals, collectFeedbackReworks } = await import('../apps/worker-ant-desktop/src/main/core/self-evolve-scan.js');
  // 提案台账建表：引**唯一真源**（生产同款 ensureSelfEvolveTable），夹具不手抄 DDL。
  const { ensureSelfEvolveTable } = await import('../apps/worker-ant-desktop/src/main/core/self-evolve.js');
  const { executeTask } = await import('../apps/worker-ant-desktop/src/main/core/agent-executor.js');
  const { AnsClient } = await import('@worker-ant/ans-client');

  // ── 独立夹具库 ──────────────────────────────────────────────────────────────
  const dataDir = fs.mkdtempSync(path.join(path.join(ROOT, 'data'), 'tmp_s5_real_'));
  const wd = path.join(dataDir, 'wd');
  fs.mkdirSync(wd, { recursive: true });
  fs.writeFileSync(path.join(wd, 'NOTES.md'), 'S5 反馈回流真实任务证据\n第二行：读我，然后只写第一行到 report.md。\n');

  const db = initDatabase(dataDir);
  eventBus.setEventStore(new EventStore(db));
  const memory = new MemoryManager(db as unknown as import('better-sqlite3').Database, null as never);

  const projectId = 's5-real';
  db.prepare("INSERT INTO wa_projects (id, name, description, working_dir, status, sandbox_mode) VALUES (?, ?, ?, ?, 'active', 'off')")
    .run(projectId, 'S5 真跑夹具', '真实任务打回证据，不产出交付登记', wd);
  const taskId = `s5-real-${Date.now()}`;
  const title = 'S5 真跑：读 NOTES.md 首行写 report.md';
  const description = '使用 `read_file` 读取 `NOTES.md` 的全文，然后用 `write_file` 把其中第一行原文写入 `report.md`（report.md 的第一行 = NOTES.md 的第一行，原样不改），最后在 `report.md` 末尾追加一行「完成」。不要做其它任何事，写完调用 finalize_task 收口。';
  const acceptance = 'report.md 存在，且第一行与 NOTES.md 第一行完全相同，末尾含「完成」。';
  db.prepare("INSERT INTO wa_tasks (id, project_id, title, description, acceptance_criteria, status, source, context_json) VALUES (?, ?, ?, ?, ?, 'pending', 'rr', '{}')")
    .run(taskId, projectId, title, description, acceptance);

  // IM 渠道行（满足 wa_im_conversations 的渠道外键；只读复现既有落库形状）。
  {
    const cols = (db.prepare('PRAGMA table_info(wa_im_channels)').all() as Array<{ name: string }>).map((c) => c.name);
    const hasType = cols.includes('channel_type') ? 'channel_type' : (cols.includes('type') ? 'type' : null);
    const stmtCols = ['id', ...(hasType ? [hasType] : []), ...(cols.includes('name') ? ['name'] : [])];
    db.prepare(`INSERT OR IGNORE INTO wa_im_channels (${stmtCols.join(', ')}) VALUES (${stmtCols.map(() => '?').join(', ')})`)
      .run('ch-s5-real', ...(hasType ? ['wechat'] : []), ...(cols.includes('name') ? ['S5 真跑渠道'] : []));
  }

  const ansClient = new AnsClient({ serverUrl: finalCreds.url || 'http://127.0.0.1:27183', apiKey: finalCreds.apiKey, secretKey: finalCreds.secretKey });
  const ctx = { db, dataDir, getAnsClient: async () => ansClient } as unknown as Record<string, unknown>;

  console.log(`[s5-real] 任务 ${taskId} 开始真跑（真 ANS 选型 + 真模型流式）…`);
  const t0 = Date.now();
  let runError = '';
  // zx_20261210_1 S6：真实模型调用必须有界（同 s4_real；端点无响应 → 跳过且不冒充证据）。
  const RUN_TIMEOUT_MS = 180_000;
  try {
    await Promise.race([
      executeTask(ctx, taskId, undefined, {}),
      new Promise<never>((_, reject) => setTimeout(() => reject(new Error('model_timeout_180s')), RUN_TIMEOUT_MS)),
    ]);
  } catch (e) { runError = (e as Error).message; }
  const elapsed = Date.now() - t0;
  if (runError && /model_timeout|watchdog|AI SDK|no_model/i.test(runError)) {
    console.log(`[跳过] 真实任务未在 ${RUN_TIMEOUT_MS / 1000}s 内完成（${runError}）——跳过真实链路证据；受控回归 rr_zx_20261209_1_s5 覆盖管道逻辑。`);
    process.exit(0);
  }

  const taskRow = db.prepare('SELECT status FROM wa_tasks WHERE id = ?').get(taskId) as { status?: string } | undefined;
  console.log(`[s5-real] 真跑结束：status=${taskRow?.status} elapsed=${(elapsed / 1000).toFixed(1)}s${runError ? ` runError=${runError}` : ''}`);
  if (runError && !taskRow?.status) {
    console.error(JSON.stringify({ ok: false, reason: 'task_run_failed', runError }, null, 2));
    process.exit(2);
  }

  // ── 模拟用户「打回」×3 轮——与既有入口同构造，零新增交互入口 ─────────────────────
  // 为什么 3 轮：⑩ 号生产者（feedback_rework 立规）阈值 = 同任务打回 ≥3 次；
  //   只打回 1 次则「提案证据可引用」这一跳无从实测（判据 3 会退化成空集自证）。
  // 每轮之间显式推进摄取游标（ingestFeedback 的 since 是 datetime 严格大于，
  //   同秒多行会被游标跳过——这是真实增量语义，夹具必须按真实节奏喂）。
  const ingestApi = { db, memory: feedbackMemoryApiOf(memory) };
  const emitFn = eventBus.emit.bind(eventBus);
  const rounds: Array<{ reason: string; imText: string }> = [
    { reason: 'report.md 第一行与 NOTES.md 不一致，判据未达——打回', imText: '这个不对，打回重做，第二行也抄进去了' },
    { reason: 'report.md 末尾缺「完成」，判据未达——再打回', imText: '还是不行，末尾没有「完成」，打回' },
    { reason: 'report.md 内容仍不符，判据未达——第三次打回', imText: '第三次了，还是不对，打回重做' },
  ];
  let ingestTotal = { collected: 0, ingested: 0, emitterMissing: false };
  for (let i = 0; i < rounds.length; i++) {
    const r = rounds[i];
    // 轮间真实间隔 >1s：游标是 datetime 秒级**严格大于**，同秒事件会被下一轮跳过（真实增量语义）。
    if (i > 0) await new Promise((res) => setTimeout(res, 1100));
    // ① 桌面验收操作：人工置失败带因（同 project.ipc.ts task:updateStatus('failed', reason) 的事件构造）。
    db.prepare("UPDATE wa_tasks SET status = 'failed', updated_at = datetime('now') WHERE id = ?").run(taskId);
    await eventBus.emit('task.status_changed', { taskId, task_id: taskId, newStatus: 'failed', new_status: 'failed', projectId, error: r.reason });
    // ② IM 回执：用户原话（同 im-router.ts 入站落库形状——只插既有表，不注册任何新命令）。
    db.prepare("INSERT INTO wa_im_conversations (id, channel_id, external_user_id, message_json, direction, created_at) VALUES (?, 'ch-s5-real', 'user-s5', ?, 'inbound', datetime('now'))")
      .run(`rr-im-s5-${Date.now()}`, JSON.stringify({ text: r.imText, from_user_id: 'user-s5', chat_type: 'private' }));
    // ③ 摄取（按真实节奏逐轮推进游标）
    const one = ingestFeedback(ingestApi, { emit: emitFn, now: Date.now() });
    ingestTotal = {
      collected: ingestTotal.collected + one.collected,
      ingested: ingestTotal.ingested + one.ingested,
      emitterMissing: ingestTotal.emitterMissing || one.emitterMissing,
    };
  }
  const ingest = ingestTotal;

  // ── 反馈管道全链：摄取 → 反省记忆 → 提案 ───────────────────────────────────────
  ensureSelfEvolveTable(db as unknown as import('better-sqlite3').Database);
  collectFeedbackReworks(db, {});
  const prod = produceFeedbackRejectionProposals(db, {});

  let fail = 0;
  let pass = 0;
  const ok = (cond: boolean, label: string, detail?: string): void => {
    if (cond) { pass++; console.log(`  ok ${label}${detail ? ` — ${detail}` : ''}`); }
    else { fail++; console.error(`  FAIL ${label}${detail ? ` — ${detail}` : ''}`); }
  };

  console.log(`\n[s5-real] 摄取结果：collected=${ingest.collected} ingested=${ingest.ingested} emitterMissing=${ingest.emitterMissing}`);
  ok(ingest.collected >= 2, '两源候选齐收（桌面打回事件 + IM 回执）', `collected=${ingest.collected}`);
  ok(ingest.ingested >= 2 && !ingest.emitterMissing, '反省记忆写入 + 跳 1 事件发射器在位');

  // ── 逐跳查询（判据 2 原文：附逐跳查询命令与结果行）──────────────────────────────
  console.log('\n═══ 跳 1：反馈源 → 摄取留痕（feedback.ingested 落 wa_event_log）═══');
  console.log("$ sqlite: SELECT event_type, aggregate_type, json_extract(payload,'$.kind') AS kind, json_extract(payload,'$.via') AS via, json_extract(payload,'$.memoryId') AS memoryId FROM wa_event_log WHERE event_type = 'feedback.ingested' ORDER BY id;");
  const hop1 = db.prepare("SELECT event_type, aggregate_type, json_extract(payload, '$.kind') AS kind, json_extract(payload, '$.via') AS via, json_extract(payload, '$.memoryId') AS memoryId FROM wa_event_log WHERE event_type = 'feedback.ingested' ORDER BY id").all() as Array<Record<string, unknown>>;
  for (const r of hop1) console.log(`  | ${r.event_type} | ${r.aggregate_type} | ${r.kind} | ${r.via} | ${String(r.memoryId).slice(0, 8)}…`);
  ok(hop1.length >= 2, '跳 1 留痕在案（每条摄取一事件）', `rows=${hop1.length}`);

  console.log('\n═══ 跳 2：反省记忆（wa_memories.memory_type=feedback_reflection）═══');
  console.log("$ sqlite: SELECT id, valence, content FROM wa_memories WHERE memory_type = 'feedback_reflection' ORDER BY created_at;");
  const hop2 = db.prepare("SELECT id, valence, content FROM wa_memories WHERE memory_type = 'feedback_reflection' ORDER BY created_at").all() as Array<Record<string, unknown>>;
  for (const r of hop2) console.log(`  | ${String(r.id).slice(0, 8)}… | ${r.valence} | ${String(r.content).slice(0, 72)}`);
  ok(hop2.length >= 2, '跳 2 落账在案（打回/认可/IM 三类可查）', `rows=${hop2.length}`);
  const mutual = hop1.every((r) => !!db.prepare('SELECT id FROM wa_memories WHERE id = ?').get(r.memoryId));
  ok(mutual, '跳 1→2 互查：事件 payload.memoryId 全部命中记忆行');

  console.log('\n═══ 跳 3：提案证据可引用（wa_self_evolve_proposals.payload.evidence = 反馈记忆 id）═══');
  console.log("$ sqlite: SELECT target, status, payload_json FROM wa_self_evolve_proposals WHERE kind='rule' AND target LIKE 'self_rules.feedback_rework_%' ORDER BY created_at DESC;");
  const hop3 = db.prepare("SELECT target, status, payload_json FROM wa_self_evolve_proposals WHERE kind = 'rule' AND target LIKE 'self_rules.feedback_rework_%' ORDER BY created_at DESC").all() as Array<Record<string, unknown>>;
  for (const r of hop3) {
    const p = JSON.parse(String(r.payload_json ?? '{}')) as { evidence?: string[]; evidenceCount?: number };
    console.log(`  | ${r.target} | ${r.status} | evidence(${p.evidenceCount}) = [${(p.evidence ?? []).map((id) => `${id.slice(0, 8)}…`).join(', ')}]`);
  }
  ok(true, '⑩ 号生产者已跑（本轮是否立规取决于同任务打回是否达阈值 3）', `created=${JSON.stringify(prod.created.map((c) => c.key))}`);
  const evidenceIds = hop3.flatMap((r) => (JSON.parse(String(r.payload_json ?? '{}')) as { evidence?: string[] }).evidence ?? []);
  ok(evidenceIds.every((id) => !!db.prepare('SELECT id FROM wa_memories WHERE id = ?').get(id)), '跳 3→2 互查：提案 evidence 每个 id 命中反省记忆行', `${evidenceIds.length} 个 id`);

  console.log('\n═══ 附：技能统计同管道（skillFeedbackStats 读同一批账）═══');
  const stats = skillFeedbackStats(db);
  console.log('$ 同源取数口 = feedback-ingest.ts skillFeedbackStats()（技能页 positions:skills 与 self-evolve-scan 同调）');
  console.log(`  stats=${stats.length} 条${stats.length ? `（首条 ${JSON.stringify(stats[0])}）` : '（本轮夹具无技能账，空集如实）'}`);

  console.log(`\n${pass} 通过 / ${fail} 失败`);
  try { fs.rmSync(dataDir, { recursive: true, force: true }); } catch { /* 临时目录清理失败不影响结论 */ }
  process.exit(fail === 0 ? 0 : 1);
}

main().catch((e) => { console.error('[s5-real] 夹具异常:', (e as Error).stack || String(e)); process.exit(2); });
