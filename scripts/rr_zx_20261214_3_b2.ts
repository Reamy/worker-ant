/**
 * zx_20261214_3 B2 受控回归 —— 步数/恢复/协议韧性 + 遥测：M10 + M4 + M17 + M18 + M26。
 *
 * 分组：
 *   M10 累计步续计（steps_total 持久化 + computeStepsTotal）与 attempt 闸分离；step router stepOffset 续号；
 *   M4  `logStepExecution` 真实 duration/toolCallId 落账并通过 getExecutionTrace 读回；纯文本缺省为 0/''；
 *   M17 孤儿暂停附注 60s（派生自 DEFAULT_WATCHDOG.orphanMs）；watchdog idle abort 显式受控暂停；
 *   M18 `repairToolCallHistory` 补缺不改合法配对 + fetch 请求侧重写；`edit_file` 驼峰别名/缺参校验不抛；工具公共 catch；
 *   M26 `data/tmp/**` 判引擎噪声、`deliverablePathVerdict` 拒绝登记、自动登记闸带噪声过滤且根表达式仍恰两处。
 *
 * 纪律：零网络 / 零 electron；断言文案只用 PASS/FAIL（不含失败字形）；含 0→1 正面断言与两侧标本。
 */
import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { stripKeepingLines } from './lib/rr-pins.js';

const ROOT = path.join(__dirname, '..');
const A = 'apps/worker-ant-desktop';

let pass = 0;
let fail = 0;
function ok(cond: boolean, label: string, detail?: string): void {
  if (cond) { pass++; console.log(`  PASS ${label}${detail ? ` — ${detail}` : ''}`); }
  else { fail++; console.error(`  FAIL ${label}${detail ? ` — ${detail}` : ''}`); }
}

function readCode(rel: string): string {
  return stripKeepingLines(fs.readFileSync(path.join(ROOT, rel), 'utf-8')).join('\n');
}

async function sectionM10(): Promise<void> {
  console.log('\n【M10】累计步续计与 attempt 闸分离');
  const { computeStepsTotal, computeStepsOffset } = await import(`../${A}/src/main/core/exec-step.js`);
  ok(computeStepsTotal(0, 1) === 1, 'M10-1a 无基线时第 1 步 = 1（旧行为）');
  ok(computeStepsTotal(33, 1) === 34, 'M10-1b 基线 33 + 当前 1 = 34（恢复不回到 1）');
  ok(computeStepsTotal(90, 2) === 92, 'M10-1c 基线 90 + 当前 2 = 92');
  ok(computeStepsTotal(NaN, -5) === 0, 'M10-1d 非法/负数按 0（不编假数）');
  ok(computeStepsOffset(176, 0) === 176, 'M10-1e pending 恢复：prior=176、本 run 起始 count=0 ⇒ 偏移 176（续号）');
  ok(computeStepsOffset(33, 33) === 0, 'M10-1f 后台让位恢复：prior=33、起始 count=33 ⇒ 偏移 0（不双计）');
  ok(computeStepsOffset(0, 0) === 0, 'M10-1g 真 retry：prior=0 ⇒ 偏移 0（归零）');
  ok(computeStepsTotal(computeStepsOffset(33, 33), 34) === 34, 'M10-1h 让位恢复第一步累计=34（不是 67）');
  ok(computeStepsTotal(computeStepsOffset(176, 0), 1) === 177, 'M10-1i pending 恢复第一步累计=177');

  // 最小 DB 模拟 context_json.steps_total 跨 resume 保存/读取
  const db = new DatabaseSync(':memory:');
  db.exec(`CREATE TABLE wa_tasks (id TEXT PRIMARY KEY, context_json TEXT DEFAULT '{}');
           CREATE TABLE wa_event_log (id INTEGER PRIMARY KEY AUTOINCREMENT, event_id TEXT, event_type TEXT, aggregate_type TEXT,
             aggregate_id TEXT, payload TEXT DEFAULT '{}', occurred_at TEXT DEFAULT '');
           CREATE TABLE wa_tasks2 (id TEXT PRIMARY KEY, context_json TEXT DEFAULT '{}');`);
  db.prepare('INSERT INTO wa_tasks (id, context_json) VALUES (?, ?)').run('t-m10', JSON.stringify({ steps_total: computeStepsTotal(0, 33) }));
  const saved = JSON.parse((db.prepare("SELECT context_json FROM wa_tasks WHERE id = 't-m10'").get() as { context_json: string }).context_json) as { steps_total?: number };
  ok(saved.steps_total === 33, 'M10-2a 第 1 run 落盘 steps_total=33（0→33）', String(saved.steps_total));
  ok(computeStepsTotal(saved.steps_total, 2) === 35, 'M10-2b 恢复后第 2 run 第 2 步 = 35（不是 2）');
  ok(computeStepsTotal(0, 2) === 2, 'M10-2c 真 retry 无基线时从 2 起（对照：归零重置）');

  const { carryRetryContext } = await import(`../${A}/src/main/core/task-accounting.js`);
  const carried = carryRetryContext({ steps_total: 33, attachments: ['a.md'] } as Record<string, unknown>);
  ok(!('steps_total' in carried) && carried.attachments !== undefined, 'M10-3 真 retry 的 carryRetryContext 丢弃 steps_total（保留用户输入）');

  const ae = readCode(`${A}/src/main/core/agent-executor.ts`);
  const es = readCode(`${A}/src/main/core/exec-step.ts`);
  const smr = readCode(`${A}/src/main/core/step-model-router.ts`);
  const routing = readCode(`${A}/src/main/core/exec-step-routing.ts`);
  ok(/let stepCount = countStepsSinceLastPending\(db, taskId\)/.test(ae), 'M10-s1 当前 attempt 计数仍是 countStepsSinceLastPending');
  ok(/stepsPriorTotal = Number\(prevCtx\.steps_total\) \|\| 0/.test(ae) && /stepsTotalBase = computeStepsOffset\(stepsPriorTotal, stepCount\)/.test(ae), 'M10-s2 执行体按 prior−起始count 折算偏移（pending/让位两径均不双计）');
  ok(/stepsCapReached\(maxSteps, stepCount\)/.test(ae) && /assessCompletionQuality\(db, taskId, stepCount,/.test(ae), 'M10-s3 maxSteps/质量评估仍只认 attempt 步（未喂累计）');
  ok(/step: computeStepsTotal\(d\.stepsTotalBase \?\? 0, d\.stepCount\)/.test(es), 'M10-s4 step_finished.step 使用累计步号');
  ok(/ctxJson\.steps_total = computeStepsTotal\(d\.stepsTotalBase \?\? 0, d\.stepCount\)/.test(es), 'M10-s5 每步回写 context_json.steps_total');
  ok(/d\.stepCount\+\+;/.test(es), 'M10-s6 attempt 计数器自增仍在（d.stepCount++）');
  ok(/d\.stepCount % 5 === 0/.test(es) && /d\.maxSteps - d\.stepCount/.test(es), 'M10-s7 每 5 步提示/末步预留仍按 attempt 步');
  const cumulativeCount = (ae.match(/stepsUsed: computeStepsTotal\(stepsTotalBase, stepCount\)/g) ?? []).length;
  ok(cumulativeCount === 7, 'M10-s8 writeExecutionMetrics/收口效率/mergeClose 共 7 处均传累计步', `count=${cumulativeCount}`);
  ok(!/writeExecutionMetrics\(db, taskId, \{[\s\S]{0,320}?stepsUsed: stepCount\b/.test(ae), 'M10-s9 writeExecutionMetrics 无残留 attempt-only stepsUsed');
  ok(/stepOffset: stepsPriorTotal/.test(ae) && /stepOffset: opts\.stepOffset/.test(routing) && /stepOffset\?: number/.test(smr), 'M10-s10 step-model-router 续号接线（用累计 prior 透传）');

  // step router 真跑：stepOffset=33 ⇒ 首次结算 step=33，再一步 34，reset 回 33
  const { createStepRoutedModel } = await import(`../${A}/src/main/core/step-model-router.js`);
  const fakeModel = {
    provider: 'fake', modelId: 'fake-pro', specificationVersion: 'v1', defaultObjectGenerationMode: 'tool',
    doGenerate: async () => { throw new Error('not used'); },
    doStream: async () => ({
      stream: new ReadableStream({
        start(c) {
          c.enqueue({ type: 'stream-start' });
          c.enqueue({ type: 'text-delta', textDelta: 'x' });
          c.enqueue({ type: 'finish', finishReason: 'stop', usage: { promptTokens: 10, completionTokens: 5 } });
          c.close();
        },
      }),
    }),
  };
  const routed = createStepRoutedModel({
    pro: { model: fakeModel as never, name: 'fake-pro', price: { input: 1, output: 1 } },
    flash: { model: null, name: null, price: null },
    stepOffset: 33,
    onDecision: (rec) => { decisions.push(rec); },
  });
  const decisions: Array<{ step: number }> = [];
  const consume = async (h: typeof routed, text: string): Promise<void> => {
    const res = await h.model.doStream({ prompt: [{ role: 'user', content: [{ type: 'text', text }] }] } as never);
    const reader = (res.stream as ReadableStream).getReader();
    while (!(await reader.read()).done) { /* drain */ }
  };
  await consume(routed, 'hi-1');
  await consume(routed, 'hi-2');
  ok(routed.ledger[0]?.step === 34 && routed.ledger[1]?.step === 35, 'M10-4a 路由步号续接：基线 33 ⇒ 下一步 34 → 35', routed.ledger.map((r) => r.step).join(','));
  routed.reset();
  await consume(routed, 'hi-3');
  ok(routed.ledger[0]?.step === 34, 'M10-4b reset 后回到基线之后的第一步 34');
  db.close();
}

async function sectionM4(): Promise<void> {
  console.log('\n【M4】step_executed 真实 duration/toolCallId');
  const { logStepExecution, getExecutionTrace } = await import(`../${A}/src/main/core/observability.js`);
  const db = new DatabaseSync(':memory:');
  db.exec(`CREATE TABLE wa_event_log (
    id INTEGER PRIMARY KEY AUTOINCREMENT, event_id TEXT UNIQUE NOT NULL,
    event_type TEXT NOT NULL, aggregate_type TEXT NOT NULL, aggregate_id TEXT NOT NULL,
    aggregate_version INTEGER NOT NULL DEFAULT 1, payload TEXT NOT NULL DEFAULT '{}',
    metadata TEXT DEFAULT '{}', occurred_at TEXT NOT NULL,
    created_at TEXT DEFAULT (datetime('now')))`);
  const logDb = db as never;
  logStepExecution(logDb, 'task-1', 'proj-1', { toolName: 'edit_file', toolCallId: 'call-1', duration: 1234, tokens: 42 });
  const row = db.prepare("SELECT payload FROM wa_event_log WHERE event_type = 'agent.step_executed'").get() as { payload: string };
  const p = JSON.parse(row.payload) as { durationMs?: number; toolCallId?: string; tokens?: number };
  ok(p.durationMs === 1234 && p.toolCallId === 'call-1' && p.tokens === 42, 'M4-1a 事件 payload 落真实 durationMs/toolCallId（正面）', JSON.stringify(p));
  const tr = getExecutionTrace(logDb, 'task-1');
  ok(tr.length === 1 && tr[0]?.durationMs === 1234 && tr[0]?.toolCallId === 'call-1', 'M4-1b getExecutionTrace 透传 durationMs/toolCallId');

  logStepExecution(logDb, 'task-1', 'proj-1', { toolName: '（无工具）', tokens: 3 });
  const rows = db.prepare("SELECT payload FROM wa_event_log WHERE event_type = 'agent.step_executed' ORDER BY id ASC").all() as Array<{ payload: string }>;
  const p2 = JSON.parse(rows[1]!.payload) as { durationMs?: number; toolCallId?: string };
  ok(p2.durationMs === 0 && p2.toolCallId === '', 'M4-2 缺省仍 0/空（对照：不把未提供当非零）');

  const es = readCode(`${A}/src/main/core/exec-step.ts`);
  ok(/let stepDurationMs = 0;/.test(es) && /stepDurationMs = Math\.max\(0, now - d\.lastStepTs\)/.test(es), 'M4-s1 耗时在 lastStepTs 更新前捕获');
  ok(/duration: stepDurationMs, toolCallId: stepToolCallIds/.test(es), 'M4-s2 logStepExecution 传真实 duration/toolCallId');
  ok((es.match(/logStepExecution\(/g) ?? []).length === 1, 'M4-s3 每步仍只有一个 logStepExecution 调用点');
  db.close();
}

async function sectionM17(): Promise<void> {
  console.log('\n【M17】看门狗孤儿文案 60s 与 idle abort 显式受控暂停');
  const { pauseForWatchdogOrphan, finishWatchdogIdleAbort } = await import(`../${A}/src/main/core/pause-task.js`);
  const { DEFAULT_WATCHDOG } = await import(`../${A}/src/main/core/exec-watchdog.js`);
  ok(DEFAULT_WATCHDOG.orphanMs === 60_000, 'M17-1a 缺省 orphanMs=60000');
  const db = new DatabaseSync(':memory:');
  db.exec(`CREATE TABLE wa_tasks (id TEXT PRIMARY KEY, project_id TEXT, title TEXT, status TEXT, context_json TEXT, updated_at TEXT DEFAULT '');
           CREATE TABLE wa_task_conversations (id TEXT PRIMARY KEY, task_id TEXT, role TEXT, content TEXT, token_count INTEGER DEFAULT 0, created_at TEXT DEFAULT '');
           CREATE TABLE wa_settings (key TEXT PRIMARY KEY, value TEXT);`);
  db.prepare("INSERT INTO wa_settings (key, value) VALUES ('im.notify_pause_needed', 'false')").run();
  db.prepare("INSERT INTO wa_tasks (id, project_id, status, context_json) VALUES ('t-orphan', 'p', 'executing', '{}')").run();
  pauseForWatchdogOrphan(db as never, 't-orphan', 185_000);
  const r1 = db.prepare("SELECT status, context_json FROM wa_tasks WHERE id = 't-orphan'").get() as { status: string; context_json: string };
  const c1 = JSON.parse(r1.context_json) as { pause_reason?: string; pause_note?: string };
  ok(r1.status === 'paused' && c1.pause_reason === 'ai_sdk_unavailable', 'M17-1b 孤儿仍落 paused/ai_sdk_unavailable（兼容旧行为）');
  ok(String(c1.pause_note || '').includes('60s 未被观测') && !String(c1.pause_note || '').includes('30s 未被观测'), 'M17-1c 附注为 60s（派生自常量，不再是 30s）', String(c1.pause_note || '').slice(0, 100));

  db.prepare("INSERT INTO wa_tasks (id, project_id, status, context_json) VALUES ('t-idle', 'p', 'executing', '{}')").run();
  const res = finishWatchdogIdleAbort(db as never, 't-idle', 7);
  const r2 = db.prepare("SELECT status, context_json FROM wa_tasks WHERE id = 't-idle'").get() as { status: string; context_json: string };
  const c2 = JSON.parse(r2.context_json) as { pause_reason?: string; pause_note?: string };
  ok(r2.status === 'paused' && c2.pause_reason === 'run_timeout', 'M17-2a idle abort 落受控暂停 paused/run_timeout（不是 SDK 失败重试）');
  ok(String(c2.pause_note || '').includes('watchdog_idle_timeout') && String(c2.pause_note || '').includes('不是 AI SDK 报错'), 'M17-2b 暂停附注写明看门狗真因');
  const conv = db.prepare("SELECT COUNT(*) AS c FROM wa_task_conversations WHERE task_id = 't-idle' AND role = 'system' AND content LIKE '[看门狗中止]%'").get() as { c: number };
  ok(conv.c === 1, 'M17-2c 写入一条系统说明（0→1）');
  ok(res.runTimedOut === true && res.steps === 7, 'M17-2d 返回 runTimedOut 供 handler 收尾（不自动重试）');

  const ae = readCode(`${A}/src/main/core/agent-executor.ts`);
  const pt = readCode(`${A}/src/main/core/pause-task.ts`);
  ok(/reasonMsg === 'watchdog_idle_timeout'\) return finishWatchdogIdleAbort\(/.test(ae), 'M17-s1 执行体 catch 有显式 watchdog_idle_timeout 分支');
  ok(/DEFAULT_WATCHDOG\.orphanMs \/ 1000/.test(pt) && !/中止发出后 30s 未被观测/.test(pt), 'M17-s2 孤儿附注秒数派生自 DEFAULT_WATCHDOG.orphanMs');
  db.close();
}

async function sectionM18(): Promise<void> {
  console.log('\n【M18】tool_calls 协议韧性 + edit_file 参数校验/别名');
  const { repairToolCallHistory, createReasoningAwareFetch } = await import(`../${A}/src/main/core/ai-reasoning.js`);
  type AnyMsg = Record<string, unknown>;
  const valid: AnyMsg[] = [
    { role: 'system', content: 's' },
    { role: 'assistant', content: null, tool_calls: [{ id: 'c1', type: 'function', function: { name: 'f', arguments: '{}' } }] },
    { role: 'tool', tool_call_id: 'c1', content: 'ok' },
    { role: 'user', content: 'next' },
  ];
  const r0 = repairToolCallHistory(valid);
  ok(r0.repaired === 0 && r0.messages === valid, 'M18-1a 合法配对零改动（repaired=0，原对象返回）');

  const broken: AnyMsg[] = [
    { role: 'assistant', content: null, tool_calls: [{ id: 'c1' }, { id: 'c2' }] },
    { role: 'tool', tool_call_id: 'c1', content: 'r1' },
    { role: 'user', content: 'next' },
  ];
  const r1 = repairToolCallHistory(broken);
  const out1 = r1.messages as AnyMsg[];
  ok(r1.repaired === 1 && out1.length === 4, 'M18-1b 缺 c2 结果补 1 条占位（0→1）', `repaired=${r1.repaired}`);
  ok(out1[0] === broken[0] && out1[1] === broken[1] && out1[3] === broken[2], 'M18-1c 既有消息顺序/身份不变');
  const synth = out1[2] as { role?: string; tool_call_id?: string; content?: string };
  let synthErr = '';
  try { synthErr = String((JSON.parse(String(synth.content)) as { error?: string }).error ?? ''); } catch { synthErr = ''; }
  ok(synth.role === 'tool' && synth.tool_call_id === 'c2' && synthErr.includes('占位'), 'M18-1d 占位为 role=tool + 正确 tool_call_id + 合法 JSON 错误', synthErr);

  const noneAfter: AnyMsg[] = [
    { role: 'assistant', tool_calls: [{ id: 'x1' }] },
    { role: 'user', content: 'u' },
  ];
  const r2 = repairToolCallHistory(noneAfter);
  const out2 = r2.messages as AnyMsg[];
  ok(r2.repaired === 1 && (out2[1] as { tool_call_id?: string })?.tool_call_id === 'x1' && (out2[2] as { role?: string })?.role === 'user',
    'M18-1e 缺全部 tool 消息时在 assistant 后补占位、user 仍在后');

  let sent: AnyMsg | null = null;
  const wrapped = createReasoningAwareFetch({
    baseFetch: (async (_input: unknown, init?: { body?: unknown }) => {
      sent = JSON.parse(String(init?.body ?? '{}')) as AnyMsg;
      return new Response('{}', { status: 200 });
    }) as unknown as typeof fetch,
  });
  await wrapped('http://example.invalid/v1/chat', { method: 'POST', body: JSON.stringify({ model: 'm', messages: broken }) });
  const sentMsgs = (sent as { messages?: AnyMsg[] } | null)?.messages ?? [];
  ok(sentMsgs.length === 4 && (sentMsgs[2] as { tool_call_id?: string })?.tool_call_id === 'c2', 'M18-2 fetch 重写请求体时应用历史守卫');

  const { normalizeEditFileArgs } = await import(`../${A}/src/main/core/tools/write.js`);
  const alias = normalizeEditFileArgs({ filePath: 'a.txt', oldString: 'OLD', newString: 'NEW' });
  ok(alias.ok === true && alias.old_string === 'OLD' && alias.new_string === 'NEW', 'M18-3a edit_file 接受驼峰别名 oldString/newString');
  const missing = normalizeEditFileArgs({ filePath: 'a.txt', newString: 'NEW' });
  ok(missing.ok === false && String(missing.error).includes('old_string'), 'M18-3b 缺 old_string 返回错误文案（不抛）');
  const empty = normalizeEditFileArgs({ filePath: 'a.txt', old_string: '', new_string: 'NEW' });
  ok(empty.ok === false, 'M18-3c 空 old_string 判非法');
  const noFile = normalizeEditFileArgs({ old_string: 'OLD', new_string: 'NEW' });
  ok(noFile.ok === false && String(noFile.error).includes('filePath'), 'M18-3d 缺 filePath 判非法');

  const { guardToolExecutes } = await import(`../${A}/src/main/core/exec-step.js`);
  const bag: Record<string, { execute: (...a: unknown[]) => Promise<unknown> }> = {
    boom: { execute: async () => { throw new Error('boom'); } },
    normal: { execute: async () => 'fine' },
  };
  const wrappedCount = guardToolExecutes(bag as Record<string, unknown>);
  const boomOut = String(await bag.boom.execute());
  let boomErr = '';
  try { boomErr = String((JSON.parse(boomOut) as { error?: string }).error ?? ''); } catch { boomErr = ''; }
  ok(wrappedCount === 2 && boomErr.includes('boom'), 'M18-4a 工具公共 catch 将抛错转 JSON error（不中断 SDK 配对）');
  ok((await bag.normal.execute()) === 'fine', 'M18-4b 正常工具返回值不变');

  const es = readCode(`${A}/src/main/core/exec-step.ts`);
  const ar = readCode(`${A}/src/main/core/ai-reasoning.ts`);
  const wr = readCode(`${A}/src/main/core/tools/write.ts`);
  const ae = readCode(`${A}/src/main/core/agent-executor.ts`);
  ok(/repairToolCallHistory\(body\.messages\)/.test(ar) && /repaired\.repaired > 0/.test(ar), 'M18-s1 ai-reasoning fetch 请求重写接上历史守卫');
  ok(/const norm = normalizeEditFileArgs\(args\)/.test(wr) && /if \(!norm\.ok\) return JSON\.stringify\(\{ error: norm\.error \}\)/.test(wr), 'M18-s2 edit_file execute 先归一校验');
  ok(/guardToolExecutes\(face\)/.test(ae), 'M18-s3 buildTools 入口接工具公共 catch');
  ok(/toolCalls\.length === 0 \? true : \(toolResults\.length === toolCalls\.length/.test(es), 'M18-s4 exec-step 缺 tool 结果判 toolOk=false');
  ok(/missingToolResultCount/.test(es) && /工具未返回结果（已补记错误占位）/.test(es), 'M18-s5 缺结果计入失败并补占位/证据');
}

async function sectionM26(): Promise<void> {
  console.log('\n【M26】data/tmp 临时件不登记为交付物');
  const { isEngineDataArtifact, isNonDeliverableNoisePath } = await import(`../${A}/src/main/core/deliverable-lifecycle.js`);
  const { deliverablePathVerdict } = await import(`../${A}/src/main/core/tools/write.js`);
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'rr-b2-work-'));
  const data = fs.mkdtempSync(path.join(os.tmpdir(), 'rr-b2-data-'));
  try {
    const tmpPy = path.join(data, 'tmp', 'x.py');
    const attach = path.join(data, 'attachments', 'a.md');
    const workFile = path.join(work, 'main.py');
    ok(isEngineDataArtifact(tmpPy, data) === true, 'M26-1a data/tmp/x.py 判引擎数据（真）');
    ok(isEngineDataArtifact(attach, data) === false, 'M26-1b data/attachments/a.md 非引擎数据（假，对照）');
    ok(isEngineDataArtifact(workFile, data) === false, 'M26-1c 工作目录内文件非引擎数据（假）');
    ok(isNonDeliverableNoisePath(tmpPy, data) === true && isNonDeliverableNoisePath(attach, data) === false, 'M26-1d 组合噪声判据同尺');

    const vTmp = deliverablePathVerdict(work, data, tmpPy);
    ok(vTmp.ok === false && vTmp.error.includes('data/tmp'), 'M26-2a deliverablePathVerdict 拒绝 tmp 噪声并点名 data/tmp', vTmp.ok ? '' : vTmp.error);
    const vAttach = deliverablePathVerdict(work, data, attach);
    ok(vAttach.ok === true, 'M26-2b 附件根内路径仍通过（对照）');
    const vWork = deliverablePathVerdict(work, data, workFile);
    ok(vWork.ok === true, 'M26-2c 工作目录内路径仍通过（对照）');

    const wr = readCode(`${A}/src/main/core/tools/write.ts`);
    const rootExpr = /isInsideAnyRoot\(realOrResolved\(fp\), deliverableRoots\(workingDir, ctx\.dataDir\)\)/g;
    ok((wr.match(rootExpr) ?? []).length === 2, 'M26-s1 自动登记根表达式原样仍恰 2 处');
    const noiseGates = /isInsideAnyRoot\(realOrResolved\(fp\), deliverableRoots\(workingDir, ctx\.dataDir\)\) && !isNonDeliverableNoisePath\(realOrResolved\(fp\), ctx\.dataDir\)/g;
    ok((wr.match(noiseGates) ?? []).length === 2, 'M26-s2 write_file/edit_file 两处自动登记闸均加噪声过滤');
    ok(/isNonDeliverableNoisePath\(real, dataDir\)/.test(wr), 'M26-s3 deliverablePathVerdict 复用统一噪声判据');
  } finally {
    fs.rmSync(work, { recursive: true, force: true });
    fs.rmSync(data, { recursive: true, force: true });
  }
}

async function main(): Promise<void> {
  process.env.WA_LOG_SYNC_ONLY = process.env.WA_LOG_SYNC_ONLY || '1';
  await sectionM10();
  await sectionM4();
  await sectionM17();
  await sectionM18();
  await sectionM26();
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail === 0 ? 0 : 1);
}

main().catch((e) => {
  console.error(`  FAIL 未捕获异常 — ${(e as Error)?.message ?? String(e)}`);
  console.log('\n0 passed, 1 failed');
  process.exit(1);
});
