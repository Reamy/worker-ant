/**
 * rr_zx_20261209_1_s5 —— 里程碑 S5「反馈回流管道」的受控回归。
 *
 * 触发来源：`plans/improve/zx_20261209_1.md` §5 S5（反馈→记忆→提案逐跳留痕 / 证据可引用 /
 *   同管道双喂 / IM 入口零新增 / 类型绿）。
 *
 * 纪律（承 rr_zx_20261209_1_s3/s4）：
 *   · **能 import 真实现就不猜文本**：词面分类、摄取、幂等、事件留痕、提案生产者、技能统计
 *     全部跑真函数；库表用生产 `initDatabase` 建，事件流查询用真 SQL 对真表跑；
 *   · 只有「一处真源」「接线在册」「零改动」这类跨文件结构事实才读源码文本；
 *   · **零网络、零 LLM**：MemoryManager 真实现直连（storeText 不触网），事件经真 EventStore 落库。
 *
 * 守六件事（对应方案 §5 S5 六条验收判据）：
 *   C1 模块在位且被引用：`feedback-ingest` 在 main 下 ≥2 处（self-evolve-scan / jobs / index / positions.ipc）
 *   C2 链路留痕：桌面打回事件 → ingestFeedback → 反省记忆行 + `feedback.ingested` 事件落 wa_event_log，
 *      payload.memoryId 与记忆 id 互查；IM 回执同链路；幂等重跑不重复摄取
 *   C3 证据可引用：produceFeedbackRejectionProposals 产 rule 提案，payload.evidence = 反馈记忆 id 数组
 *      （实测每个 id 可回查 wa_memories，记忆行 context_json.evidence.file_path 可回查源行）
 *   C4 同管道双喂：skillFeedbackStats 唯一来源——generateSkillProposals 的 payload.feedbackStats/evidence
 *      与 positions:skills 统计调用处同调一函数（源码 grep + 真跑互证）
 *   C5 IM 入口零新增：git diff --stat 中 services/ 无新增交互入口文件
 *   C6（类型绿由 pnpm typecheck 独立判定，不在本脚本内）
 */
import fs from 'node:fs';
import path from 'node:path';
import { execSync } from 'node:child_process';
import { initDatabase } from '../apps/worker-ant-desktop/src/main/database.js';
import { MemoryManager } from '../apps/worker-ant-desktop/src/main/core/memory-manager.js';
import { EventStore } from '../apps/worker-ant-desktop/src/main/core/event-store.js';
import { eventBus } from '../apps/worker-ant-desktop/src/main/core/event-bus.js';
import {
  FEEDBACK_MEMORY_TYPE,
  FEEDBACK_SOURCE,
  FEEDBACK_LAST_AT_KEY,
  classifyFeedbackText,
  feedbackMemoryApiOf,
  ingestFeedback,
  skillFeedbackStats,
  feedbackMemoryIdsForText,
} from '../apps/worker-ant-desktop/src/main/core/feedback-ingest.js';
import {
  produceFeedbackRejectionProposals,
  generateSkillProposals,
  produceRuleProposalsFromAllSources,
  collectFeedbackReworks,
} from '../apps/worker-ant-desktop/src/main/core/self-evolve-scan.js';
import { ensureSelfEvolveTable } from '../apps/worker-ant-desktop/src/main/core/self-evolve.js';

let pass = 0;
let fail = 0;
function ok(cond: boolean, label: string, detail?: string): void {
  if (cond) { pass++; console.log(`  ok ${label}${detail ? ` — ${detail}` : ''}`); }
  else { fail++; console.error(`  FAIL ${label}${detail ? ` — ${detail}` : ''}`); }
}

const ROOT = path.join(__dirname, '..');
const readSrc = (p: string): string => fs.readFileSync(path.join(ROOT, p), 'utf-8');
const scanSrc = readSrc('apps/worker-ant-desktop/src/main/core/self-evolve-scan.ts');
const jobsSrc = readSrc('apps/worker-ant-desktop/src/main/core/jobs/index.ts');
const indexSrc = readSrc('apps/worker-ant-desktop/src/main/index.ts');
const positionsIpcSrc = readSrc('apps/worker-ant-desktop/src/main/ipc/positions.ipc.ts');
const eventBusSrc = readSrc('apps/worker-ant-desktop/src/main/core/event-bus.ts');

// ── C1 模块在位且被引用（判据 1 原文：main 下 ≥2 处 = 定义 + 调用方）────────────────────────
console.log('\nC1 模块在位且被引用（判据 1）');
{
  const files = [
    'apps/worker-ant-desktop/src/main/core/self-evolve-scan.ts',
    'apps/worker-ant-desktop/src/main/core/jobs/index.ts',
    'apps/worker-ant-desktop/src/main/index.ts',
    'apps/worker-ant-desktop/src/main/ipc/positions.ipc.ts',
  ];
  const hits = files.filter((f) => readSrc(f).includes('feedback-ingest'));
  ok(hits.length >= 2, 'feedback-ingest 被 main 下 ≥2 个调用方 import（判据 1 原文）', `${hits.length} 个文件：${hits.map((f) => f.split('/').pop()).join(', ')}`);
  ok(scanSrc.includes("from './feedback-ingest.js'"), 'self-evolve-scan 引用同源管道（判据 4 的 grep 落点）');
  ok(scanSrc.includes('skillFeedbackStats(db)'), '技能提案统计走同源函数（skillFeedbackStats 真调用）');
  ok(positionsIpcSrc.includes('skillFeedbackStats(db)'), '技能统计调用处（positions:skills）走同一来源（判据 4）');
  ok(jobsSrc.includes('ingestFeedback'), '摄取作业已注册（jobs/index.ts 调 ingestFeedback）');
  ok(indexSrc.includes('setFeedbackEventEmitter'), '事件发射器已装配（index.ts，跳 1 留痕的接线）');
  ok(eventBusSrc.includes("'feedback.ingested'") && eventBusSrc.includes("'feedback.ingested': { aggregate_type: 'feedback'"), '事件类型 + 聚合映射同步在册（只加 union 不加映射=不落库的静默坑）');
}

// ── C2 链路留痕（判据 2：反馈→记忆→提案每跳有事件留痕）────────────────────────────────────
console.log('\nC2 链路留痕：摄取 → 反省记忆 → 事件互查（判据 2）');
const dataDir = fs.mkdtempSync(path.join(path.join(ROOT, 'data'), 'tmp_s5_rr_'));
const db = initDatabase(dataDir);
eventBus.setEventStore(new EventStore(db));
const memory = new MemoryManager(db as unknown as import('better-sqlite3').Database, null as never);
const fbMemory = feedbackMemoryApiOf(memory);
{
  const projectId = 's5-rr';
  db.prepare("INSERT INTO wa_projects (id, name, description, working_dir, status, sandbox_mode) VALUES (?, ?, ?, ?, 'active', 'off')")
    .run(projectId, 'S5 回归', '', '.');
  const taskId = 's5-rr-task-1';
  db.prepare("INSERT INTO wa_tasks (id, project_id, title, description, acceptance_criteria, status, source, context_json) VALUES (?, ?, ?, ?, ?, 'pending', 'rr', '{}')")
    .run(taskId, projectId, 'S5 回归任务：写 report.md', 'report.md 存在', 'report.md 存在');
  const t = new Date(Date.now() - 3_600_000).toISOString(); // 种子时刻：1h 前（窗口内、游标外）
  const seedEvent = (type: string, aggregateId: string, payload: Record<string, unknown>, at: string): void => {
    db.prepare(
      "INSERT INTO wa_event_log (event_id, event_type, aggregate_type, aggregate_id, aggregate_version, payload, metadata, occurred_at) VALUES (?, ?, 'task', ?, 1, ?, '{}', ?)",
    ).run(`rr-${type}-${aggregateId}-${Math.random().toString(36).slice(2, 6)}`, type, aggregateId, JSON.stringify(payload), at);
  };
  // 桌面验收操作事件（真实形状，同 project.ipc.ts / agent-executor 的构造）：人工置失败带因。
  seedEvent('task.status_changed', taskId, { taskId, task_id: taskId, projectId, newStatus: 'failed', new_status: 'failed', error: '产出与判据不符，打回' }, t);
  // 用户答复明确拒绝。
  seedEvent('task.answer_recorded', taskId, { taskId, decision: 'deny', asked_at: t }, t);
  // IM 回执（真实形状，同 im-router.ts 的 inbound INSERT）：词面命中打回。
  //   wa_im_channels 的建表真源不在 database.ts 主 DDL（IM 子树自管），外键要求渠道行先在——
  //   夹具按 PRAGMA table_info 动态构造 INSERT（只填 id + name/channel_type 类必有列，防夹具抄列名漂移）。
  {
    const cols = (db.prepare('PRAGMA table_info(wa_im_channels)').all() as Array<{ name: string }>).map((c) => c.name);
    const pick = (...cands: string[]): string | null => cands.find((c) => cols.includes(c)) ?? null;
    const idCol = pick('id') ?? 'id';
    const hasType = pick('channel_type', 'type', 'adapter');
    const hasName = pick('name', 'title', 'display_name');
    const stmtCols = [idCol, ...(hasType ? [hasType] : []), ...(hasName ? [hasName] : [])];
    const holders = stmtCols.map(() => '?').join(', ');
    db.prepare(`INSERT OR IGNORE INTO wa_im_channels (${stmtCols.join(', ')}) VALUES (${holders})`)
      .run('ch1', ...(hasType ? ['wechat'] : []), ...(hasName ? ['S5 回归渠道'] : []));
    db.prepare("INSERT INTO wa_im_conversations (id, channel_id, external_user_id, message_json, direction, created_at) VALUES (?, 'ch1', 'u1', ?, 'inbound', ?)")
      .run('rr-im-1', JSON.stringify({ text: '这个不对，打回重做', from_user_id: 'u1', chat_type: 'private' }), t);
  }

  const r1 = ingestFeedback({ db, memory: fbMemory }, { emit: eventBus.emit.bind(eventBus), now: Date.now() });
  ok(r1.collected === 3, '三源候选齐收（桌面 failed + 答复拒绝 + IM 打回）', `collected=${r1.collected}`);
  ok(r1.ingested === 3 && r1.memoryIds.length === 3, '三条反省记忆全部写入', `ingested=${r1.ingested}`);
  ok(r1.emitterMissing === false, '事件发射器已注入（emitterMissing=false）');

  // 跳 1：feedback.ingested 真落 wa_event_log（真 EventStore）。
  const evRows = db.prepare(
    "SELECT event_id, aggregate_type, aggregate_id, payload FROM wa_event_log WHERE event_type = 'feedback.ingested' ORDER BY occurred_at ASC",
  ).all() as Array<Record<string, unknown>>;
  ok(evRows.length === 3, '跳 1 留痕：feedback.ingested 三行落 wa_event_log', `rows=${evRows.length}`);
  ok(evRows.every((r) => r.aggregate_type === 'feedback'), '聚合根 = 反馈条目自身（aggregate_type=feedback）');
  // 跳 1 ↔ 跳 2 互查：事件 payload.memoryId ↔ 反省记忆行 id。
  const mutual = evRows.every((r) => {
    const p = JSON.parse(String(r.payload ?? '{}')) as { memoryId?: string };
    return !!p.memoryId && !!db.prepare('SELECT id FROM wa_memories WHERE id = ? AND memory_type = ?').get(p.memoryId, FEEDBACK_MEMORY_TYPE);
  });
  ok(mutual, '跳 1→跳 2 互查：每个事件的 memoryId 都能查到反省记忆行');
  // 跳 2 行本身：类型/来源/幂等键/正文形状。
  const memRows = db.prepare(
    "SELECT id, content, source, valence, context_json FROM wa_memories WHERE memory_type = ? ORDER BY created_at ASC",
  ).all(FEEDBACK_MEMORY_TYPE) as Array<Record<string, unknown>>;
  ok(memRows.length === 3, '跳 2 落账：wa_memories 三行反省记忆（acceptance-memory 同库同模式）');
  ok(memRows.every((m) => String(m.source ?? '') === FEEDBACK_SOURCE), '来源标记 = feedback_ingest');
  ok(memRows.every((m) => String(m.context_json ?? '').includes('feedback:')), '幂等键在位（context_json.evidence.file_path = feedback:<ref>）');
  const imMem = memRows.find((m) => String(m.content ?? '').startsWith('[打回·IM]'));
  ok(!!imMem && String(imMem.content ?? '').includes('这个不对'), 'IM 回执摄取：正文带用户原话（词面命中）');
  const reworkMem = memRows.find((m) => String(m.content ?? '').startsWith('[打回] 任务「S5 回归任务'));
  ok(!!reworkMem && String(reworkMem.valence ?? '') === 'negative', '桌面打回摄取：valence=negative + 正文固定形状（含 taskId8）');

  // 幂等：重跑不重复摄取（游标前推 + already_ingested 双保险）。
  const r2 = ingestFeedback({ db, memory: fbMemory }, { emit: eventBus.emit.bind(eventBus), now: Date.now() });
  ok(r2.ingested === 0, '重跑零重复摄取（幂等）', `ingested=${r2.ingested} skipped=${JSON.stringify(r2.skipped)}`);
  const evAfter = (db.prepare("SELECT COUNT(*) AS c FROM wa_event_log WHERE event_type = 'feedback.ingested'").get() as { c: number }).c;
  ok(evAfter === 3, '事件行不重复（跳 1 无冗余账）', `rows=${evAfter}`);

  // 认可链路：task.completed → [认可] 记忆（valence=positive）。
  //   ⚠ r2 已把游标前推到「当下」——种子的 occurred_at 若落在游标前就查不到（增量语义如实）。
  //   夹具重置游标为空（回看窗兜底全史），旧 ref 由 alreadyIngested 幂等拦——
  //   这同时实证了「游标 + 幂等双保险」里幂等支的独立性。
  db.prepare("UPDATE wa_settings SET value = '' WHERE key = ?").run(FEEDBACK_LAST_AT_KEY);
  seedEvent('task.completed', taskId, { taskId, projectId }, new Date(Date.now() - 1_800_000).toISOString());
  const r3 = ingestFeedback({ db, memory: fbMemory }, { emit: eventBus.emit.bind(eventBus), now: Date.now() });
  ok(r3.ingested === 1, '认可链路：task.completed 摄取一条');
  const praise = db.prepare("SELECT valence, content FROM wa_memories WHERE memory_type = ? AND content LIKE '[认可]%'").get(FEEDBACK_MEMORY_TYPE) as { valence?: string; content?: string } | undefined;
  ok(!!praise && praise.valence === 'positive', '认可记忆 valence=positive（认可/打回分栏可查）');

  // 已完成任务被拉回 pending（打回重做）——EXISTS completed 分支（同样先清游标）。
  db.prepare("UPDATE wa_settings SET value = '' WHERE key = ?").run(FEEDBACK_LAST_AT_KEY);
  db.prepare("INSERT INTO wa_event_log (event_id, event_type, aggregate_type, aggregate_id, aggregate_version, payload, metadata, occurred_at) VALUES ('rr-reopen-1', 'task.status_changed', 'task', ?, 2, ?, '{}', ?)")
    .run(taskId, JSON.stringify({ taskId, newStatus: 'pending', new_status: 'pending', projectId }), new Date(Date.now() - 900_000).toISOString());
  const r4 = ingestFeedback({ db, memory: fbMemory }, { emit: eventBus.emit.bind(eventBus), now: Date.now() });
  ok(r4.ingested === 1, '打回重做链路：completed 后回 pending 摄取一条');
  const reopen = db.prepare("SELECT content FROM wa_memories WHERE memory_type = ? AND content LIKE '%重新拉回待执行%'").get(FEEDBACK_MEMORY_TYPE) as { content?: string } | undefined;
  ok(!!reopen, '打回重做记忆正文如实（已完成任务被重新拉回待执行）');
}

// ── C3 证据可引用（判据 3：recordProposal 的 evidence 字段可引用反馈记忆 id，类型/字段实测）──
console.log('\nC3 证据可引用：提案 evidence = 反馈记忆 id 数组（判据 3）');
{
  // 提案台账先建表（recordProposal 内部 ensureSelfEvolveTable 亦兜底——显式建一次防断言先于建表跑）。
  ensureSelfEvolveTable(db);
  // 种 3 条同任务打回（模拟摄取产物——与摄取产物同形状：固定正文前缀 + taskId8）。
  const ids: string[] = [];
  for (let i = 0; i < 3; i++) {
    const id = fbMemory.storeText({
      project_id: 's5-rr',
      task_id: 's5-rr-task-1',
      content: `[打回] 任务「S5 回归任务：写 report.md」(a1b2c3d4)：产出与判据不符（第 ${i + 1} 轮）（来源：桌面验收操作；证据：rr-ev-${i}）`,
      type: FEEDBACK_MEMORY_TYPE,
      source: FEEDBACK_SOURCE,
      evidence: { file_path: `feedback:rr-ev-${i}`, verified: true },
      valence: 'negative',
    });
    ids.push(id);
  }
  const collected = collectFeedbackReworks(db, {});
  ok(collected.readOk && collected.candidates.length >= 1, '打回信号归并：同任务 3 轮聚合为一候选', JSON.stringify(collected.candidates.map((c) => ({ key: c.key, count: c.count }))));
  const prod = produceFeedbackRejectionProposals(db, {});
  ok(prod.created.length === 1, '⑩ 号生产者：3 次打回（≥阈值 3）产 1 条 rule 提案', JSON.stringify(prod.created));
  const row = db.prepare("SELECT id, kind, target, status, payload_json, counter_evidence FROM wa_self_evolve_proposals WHERE kind = 'rule' AND target LIKE 'self_rules.feedback_rework_%' ORDER BY created_at DESC LIMIT 1").get() as Record<string, unknown> | undefined;
  ok(!!row, '提案落 wa_self_evolve_proposals（只产 pending，零新增状态）', `target=${row?.target} status=${row?.status}`);
  ok(String(row?.status ?? '') === 'pending', '提案状态 = pending（复用既有状态机，零新增）');
  const payload = JSON.parse(String(row?.payload_json ?? '{}')) as { evidence?: unknown; evidenceCount?: number; signal?: string };
  ok(Array.isArray(payload.evidence) && payload.evidence.length === 3, 'payload.evidence = 反馈记忆 id 数组（字段实测）', JSON.stringify(payload.evidence));
  const evidenceBack = (payload.evidence as string[]).every((id) => !!db.prepare('SELECT content FROM wa_memories WHERE id = ?').get(id));
  ok(evidenceBack, 'evidence 每个 id 都可回查 wa_memories（提案→记忆一跳）');
  const refsBack = (payload.evidence as string[]).every((id) => {
    const m = db.prepare('SELECT context_json FROM wa_memories WHERE id = ?').get(id) as { context_json?: string } | undefined;
    return String(m?.context_json ?? '').includes('feedback:rr-ev-');
  });
  ok(refsBack, '记忆行幂等键可回查源行（记忆→源行一跳，三跳链闭合）');
  ok(String(row?.counter_evidence ?? '').startsWith('grep:'), '反题信号为合格形态（grep: 前缀——人工闸可判）');
  ok(payload.signal === 'feedback_rework' && payload.evidenceCount === 3, 'payload 信号与计数如实（feedback_rework × 3）');
  // 二次跑：同 target 已有 pending ⇒ 不重复投（a1b2c3d4 已建 ⇒ pending_exists；
  // s5-rr-ta 是 C2 摄取的另一批同任务打回、target 不同 ⇒ 各立一条——同 target 去重、异 target 不混并）。
  const prod2 = produceFeedbackRejectionProposals(db, {});
  ok(prod2.skipped.some((s) => s.reason === 'pending_exists') && prod2.created.length <= 1,
    '同 target 去重（pending_exists 跳过；异 target 各立各条）',
    `created=${JSON.stringify(prod2.created)} skippedKeys=${JSON.stringify(prod2.skipped.map((s) => s.reason))}`);
}

// ── C4 同管道双喂（判据 4：技能统计与提案证据出自同一模块）───────────────────────────────
console.log('\nC4 同管道双喂：技能统计与提案证据同源（判据 4）');
{
  // 种岗位技能账（recordPositionSkillUse 的真源表形状）+ 已晋升岗位经验。
  db.prepare("INSERT INTO wa_position_skills (id, position_id, name, description, steps_json, status, source_lesson_id, use_count, last_used_at, created_at, updated_at, approved_at) VALUES ('sk1', 'pos1', '代码审查', '审查代码', '[]', 'approved', '', 3, '2026-12-09 10:00:00', '2026-12-01', '2026-12-09', '2026-12-02')")
    .run();
  db.prepare("INSERT INTO wa_position_lessons (id, project_id, position_id, task_id, content, status, promoted_to, origin, created_at) VALUES ('ls1', 's5-rr', 'pos1', 's5-rr-task-1', '代码审查', 'accepted', 'skills', 'local', '2026-12-01')")
    .run();
  // 反馈记忆提及该技能（词面关联）。
  fbMemory.storeText({
    project_id: null, content: '[认可·IM] 用户原话：「代码审查这个技能很好」（来源：IM 回执；证据：rr-im-sk）',
    type: FEEDBACK_MEMORY_TYPE, source: FEEDBACK_SOURCE, evidence: { file_path: 'feedback:rr-im-sk', verified: true }, valence: 'positive',
  });
  const stats = skillFeedbackStats(db);
  const hit = stats.find((s) => s.name === '代码审查');
  ok(!!hit && hit.useCount === 3 && hit.scope === 'position', 'skillFeedbackStats 读既有 use_count 真账（复用次数）', JSON.stringify(hit));
  ok(hit?.feedbackCount === 1, '反馈提及数走同一反省记忆（同管道）', `feedbackCount=${hit?.feedbackCount}`);
  ok(stats.every((s) => typeof s.name === 'string' && Number.isFinite(s.useCount)), '统计形状固定（name/scope/status/useCount/feedbackCount——无原始账的指标不出假数）');

  const skill = generateSkillProposals(db, {});
  ok(skill.created.length === 1, '技能提案真产（promoted lesson → skill 类 pending）', JSON.stringify(skill.created));
  const srow = db.prepare("SELECT payload_json FROM wa_self_evolve_proposals WHERE kind = 'skill' ORDER BY created_at DESC LIMIT 1").get() as { payload_json?: string } | undefined;
  const sp = JSON.parse(String(srow?.payload_json ?? '{}')) as { feedbackStats?: unknown; evidence?: unknown };
  ok(Array.isArray(sp.feedbackStats) && (sp.feedbackStats as Array<{ name: string }>).some((s) => s.name === '代码审查'), '技能提案 payload.feedbackStats 同源 skillFeedbackStats（同管道双喂）');
  ok(Array.isArray(sp.evidence) && (sp.evidence as string[]).every((id) => !!db.prepare('SELECT id FROM wa_memories WHERE id = ? AND memory_type = ?').get(id, FEEDBACK_MEMORY_TYPE)), '技能提案 evidence 可引用反馈记忆 id（与打回提案同一取数口）');
  ok(feedbackMemoryIdsForText(db, '代码审查', 5).length === 1, 'feedbackMemoryIdsForText 同源取数口真跑');
}

// ── C5 全源汇总含 ⑩（结构自洽：漏接一整类信号于此可见）──────────────────────────────────
console.log('\nC5 全源汇总含 ⑩');
{
  const summary = produceRuleProposalsFromAllSources(db, {});
  const src = summary.perSource.find((s) => s.source === 'feedback_rework');
  ok(!!src, 'produceRuleProposalsFromAllSources 含 feedback_rework 源', JSON.stringify(summary.perSource.map((s) => s.source)));
  ok(scanSrc.includes('produceFeedbackRejectionProposals(db, opts)') && jobsSrc.includes('produceFeedbackRejectionProposals(db)'), '⑩ 号生产者在 scan 汇总与 scan 作业两处接线（jobs/index.ts）');
}

// ── C6 IM 入口零新增（判据 5：services/ 无新增交互入口文件）────────────────────────────────
console.log('\nC6 IM 入口零新增（判据 5）');
{
  const diff = execSync('git diff --stat -- apps/worker-ant-desktop/src/main/services/ || true', { encoding: 'utf-8', cwd: ROOT });
  const status = execSync('git status --porcelain -- apps/worker-ant-desktop/src/main/services/ || true', { encoding: 'utf-8', cwd: ROOT });
  const newFiles = status.split('\n').filter((l) => l.startsWith('??') || l.startsWith(' A')).filter(Boolean);
  ok(diff.trim() === '' && newFiles.length === 0, 'services/ 零改动零新增（只读既有回执，判据 5 原文）', `diff=${diff.trim() || '(空)'} new=${newFiles.length}`);
}

// ── 清场 + 汇总 ──────────────────────────────────────────────────────────────────────────────
try { fs.rmSync(dataDir, { recursive: true, force: true }); } catch { /* 临时目录清理失败不影响结论 */ }
console.log(`\n${pass} 通过 / ${fail} 失败`);
process.exit(fail === 0 ? 0 : 1);
