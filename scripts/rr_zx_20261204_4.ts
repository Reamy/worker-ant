/**
 * zx_20261204_4「省·进·面」受控回归（批一：省）。
 *
 * 本套件先钉 S1/S4 的省侧：
 *   A 逐任务折叠模式覆盖（A/B 用）——覆盖优先、缺省回全局、脏值不猜
 *   B 折叠胶水层两态——shadow 逐字不变 / on 折叠且可回取
 *   C A/B 运行器接线——真执行器、逐任务键、baseline 落盘口
 *
 * 后续批次（进/面）的断言随批追加。
 */
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { buildNotOlderThan, checkBuildPins } from './lib/rr-pins.js';
import {
  FOLD_AB_MODE_KEY,
  makeFoldHandle,
  readToolFoldMode,
} from '../apps/worker-ant-desktop/src/main/core/tool-result-fold.js';
import { wrapToolsWithFold } from '../apps/worker-ant-desktop/src/main/core/tool-result-fold-wire.js';
import { readToolFoldAbSummary, TOOL_FOLD_AB_BASELINE } from '../apps/worker-ant-desktop/src/main/core/tool-fold-ab-summary.js';
import {
  SELF_EVOLVE_DDL,
  SELF_EVOLVE_RULES_KEY,
  SELF_EVOLVE_STATUSES,
  decideProposal,
  ensureSelfEvolveTable,
  quarantineProposal,
} from '../apps/worker-ant-desktop/src/main/core/self-evolve.js';
import { runAutoQuarantine, scanQuarantineCandidates } from '../apps/worker-ant-desktop/src/main/core/self-evolve-quarantine.js';
import { buildSelfEvolveDigest } from '../apps/worker-ant-desktop/src/main/core/self-evolve-digest.js';
import { buildKnowledgeInbox } from '../apps/worker-ant-desktop/src/main/core/knowledge-inbox.js';
import { collectSelfEvolveSignals } from '../apps/worker-ant-desktop/src/main/core/self-evolve-propose-job.js';

import { installTaskDetailSourceRedirect } from './lib/task-detail-src.js';
installTaskDetailSourceRedirect();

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

function mkDb(): DatabaseSync {
  const db = new DatabaseSync(':memory:');
  db.exec(`
    CREATE TABLE wa_settings (key TEXT PRIMARY KEY, value TEXT, updated_at TEXT);
    CREATE TABLE wa_tasks (id TEXT PRIMARY KEY, context_json TEXT DEFAULT '{}');
  `);
  db.prepare("INSERT INTO wa_settings (key, value) VALUES ('engine.tool_result_fold', 'shadow')").run();
  return db;
}

function longText(): string {
  const lines: string[] = [];
  for (let i = 0; i < 300; i++) lines.push(`line ${i}: ${'z'.repeat(30)}`);
  return lines.join('\n');
}

function sectionA(): void {
  const db = mkDb();
  db.prepare("INSERT INTO wa_tasks (id, context_json) VALUES ('t-on', ?)").run(JSON.stringify({ [FOLD_AB_MODE_KEY]: 'on' }));
  db.prepare("INSERT INTO wa_tasks (id, context_json) VALUES ('t-off', ?)").run(JSON.stringify({ [FOLD_AB_MODE_KEY]: 'off' }));
  db.prepare("INSERT INTO wa_tasks (id, context_json) VALUES ('t-bad', ?)").run(JSON.stringify({ [FOLD_AB_MODE_KEY]: 'yolo' }));
  db.prepare("INSERT INTO wa_tasks (id, context_json) VALUES ('t-none', '{}')").run();

  eq(readToolFoldMode(db as never), 'shadow', 'A1 无 taskId 读全局（shadow）');
  eq(readToolFoldMode(db as never, 't-on'), 'on', 'A2 逐任务覆盖 on 优先于全局 shadow');
  eq(readToolFoldMode(db as never, 't-off'), 'off', 'A3 逐任务覆盖 off 优先');
  eq(readToolFoldMode(db as never, 't-bad'), 'shadow', 'A4 非法覆盖回全局（不猜）');
  eq(readToolFoldMode(db as never, 't-none'), 'shadow', 'A5 无覆盖键回全局');
  eq(readToolFoldMode(db as never, 't-missing'), 'shadow', 'A6 任务不存在回全局');

  db.prepare("UPDATE wa_settings SET value = 'on' WHERE key = 'engine.tool_result_fold'").run();
  eq(readToolFoldMode(db as never, 't-bad'), 'on', 'A7 全局 on 时非法覆盖仍回全局');
  eq(readToolFoldMode(db as never, 't-off'), 'off', 'A8 全局 on 时逐任务 off 仍生效');
}

async function sectionB(): Promise<void> {
  const db = mkDb();
  db.prepare("INSERT INTO wa_tasks (id, context_json) VALUES ('b-on', ?)").run(JSON.stringify({ [FOLD_AB_MODE_KEY]: 'on' }));
  const raw = longText();
  const fakeTool = { description: 'fake', parameters: {} as never, execute: async () => raw };

  // on
  {
    const { tools, run } = wrapToolsWithFold({ execute_command: fakeTool as never }, { taskId: 'b-on', mode: 'on' });
    const out = await (tools.execute_command as unknown as { execute: () => Promise<string> }).execute();
    const stats = run!.stats();
    ok(out.length < raw.length, 'B1 on 折叠后更短', `${out.length} < ${raw.length}`);
    ok(out.includes(makeFoldHandle('b-on', 1)), 'B2 on 折叠文本带同源 handle');
    ok(stats.calls === 1 && stats.foldedCalls === 1, 'B3 on 记账：调用 1 / 折叠 1');
    ok(typeof (tools as Record<string, unknown>).retrieve_tool_output === 'object', 'B4 on 注册回取工具');
    const rt = (tools as Record<string, { execute: (a: unknown) => Promise<string> }>).retrieve_tool_output;
    const handle = /h-[a-z0-9-]+-\d{4}/.exec(out)?.[0] ?? '';
    const got = JSON.parse(await rt.execute({ handle })) as { text?: string; totalChars?: number };
    ok(got.text === raw.slice(0, got.text!.length) && got.totalChars === raw.length, 'B5 回取拿到原文（同源）');
  }

  // shadow
  {
    const long = longText();
    const shadowTool = { description: 'fake', parameters: {} as never, execute: async () => long };
    const { tools, run } = wrapToolsWithFold({ execute_command: shadowTool as never }, { taskId: 'b-shadow', mode: 'shadow' });
    const out = await (tools.execute_command as unknown as { execute: () => Promise<string> }).execute();
    ok(out === long, 'B6 shadow 模型看到的与原文逐字相同');
    ok(run!.stats().foldedCalls === 1, 'B7 shadow 仍记"若开启"的折叠次数');
    ok((tools as Record<string, unknown>).retrieve_tool_output === undefined, 'B8 shadow 不注册死工具');
  }

  // off
  {
    const offTool = { description: 'fake', parameters: {} as never, execute: async () => 'x' };
    const { tools } = wrapToolsWithFold({ execute_command: offTool as never }, { taskId: 'b-off', mode: 'off' });
    ok(tools.execute_command === (offTool as never), 'B9 off 原样返回同一工具对象');
  }

  // 非可折工具不包
  {
    const readTool = { description: 'read', parameters: {} as never, execute: async () => 'x' };
    const { tools } = wrapToolsWithFold({ read_file: readTool as never }, { taskId: 'b-on', mode: 'on' });
    ok(tools.read_file === (readTool as never), 'B10 read_file 不在 allowlist，原样透传');
  }
}

function sectionC(): void {
  const ab = fs.readFileSync(path.join(root, 'scripts/ab_tool_fold.ts'), 'utf-8');
  ok(ab.includes('executeTask'), 'C1 A/B 运行器用真执行器');
  ok(ab.includes('FOLD_AB_MODE_KEY') && !ab.includes("'fold_ab_mode'"), 'C2 逐任务键取真源常量（不手抄字面量）');
  ok(ab.includes('baseline_zx_20261204_4.json'), 'C3 默认结果落 baseline');
  ok(ab.includes('no_model'), 'C4 模型不可用如实报 no_model');
  ok(ab.includes("sandbox_mode) VALUES (?, ?, ?, ?, 'active', 'off')"), 'C5 夹具项目沙箱 off（不影响真项目）');
  ok(!/data\/worker-ant-server\.db.*(UPDATE|INSERT|DELETE)/i.test(ab), 'C6 不写开发真库');

  const basePath = path.join(root, 'data', TOOL_FOLD_AB_BASELINE);
  if (fs.existsSync(basePath)) {
    const b = JSON.parse(fs.readFileSync(basePath, 'utf-8')) as { results?: Array<{ mode?: string }> };
    const modes = new Set((b.results ?? []).map((r) => r.mode));
    ok(modes.has('shadow') && modes.has('on'), 'C7 baseline 两只标本都跑过');
  } else {
    console.log('  note baseline 尚未生成（真跑后才有）；本条不判红');
  }
}

function sectionD(): void {
  // 缺目录 / 空结果：如实说没找到，不猜
  const missing = readToolFoldAbSummary('/nonexistent/wa-ab-dir');
  ok(missing.found === false && typeof missing.reason === 'string' && missing.reason.length > 0, 'D1 无 baseline 时 found=false 且有原因');

  const real = readToolFoldAbSummary(path.join(root, 'data'));
  if (fs.existsSync(path.join(root, 'data', TOOL_FOLD_AB_BASELINE))) {
    ok(real.found === true, 'D2 真 baseline 可读');
    ok(real.pairs === 6, 'D3 6 对样本', String(real.pairs));
    ok(real.qualityOk === true, 'D4 确定性检查全过');
    ok(real.acceptanceOk === true, 'D5 引擎验收全过');
    ok(real.medianDeltaPct != null && real.medianDeltaPct >= 0, 'D6 本轮 token 中位未下降', String(real.medianDeltaPct));
    eq(real.decision, 'keep_shadow', 'D7 不满足切闸 ⇒ 保持 shadow');
    ok(real.note!.includes('保持 shadow'), 'D8 结论文案如实', real.note);
  } else {
    console.log('  note 真 baseline 不在场，D2–D8 不判红');
  }
}

function utcText(ms: number): string {
  return new Date(ms).toISOString().slice(0, 19).replace('T', ' ');
}

function mkSelfDb(): DatabaseSync {
  const db = new DatabaseSync(':memory:');
  db.exec(`
    CREATE TABLE wa_settings (key TEXT PRIMARY KEY, value TEXT, updated_at TEXT);
    CREATE TABLE wa_skills (id TEXT PRIMARY KEY, name TEXT, description TEXT, category TEXT, enabled INTEGER, status TEXT, config TEXT);
    CREATE TABLE wa_task_runtime_evidence (id TEXT PRIMARY KEY, created_at TEXT, deny_reason TEXT, tool TEXT, command TEXT, ok INTEGER);
    CREATE TABLE wa_tasks (id TEXT PRIMARY KEY, status TEXT, updated_at TEXT, quality_score REAL);
    CREATE TABLE wa_self_healing_logs (id TEXT PRIMARY KEY, success INTEGER, created_at TEXT);
  `);
  db.exec(SELF_EVOLVE_DDL);
  ensureSelfEvolveTable(db as never);
  return db;
}

function insertProposal(db: DatabaseSync, id: string, kind: string, target: string, payload: Record<string, unknown>, status = 'pending'): void {
  db.prepare('INSERT INTO wa_self_evolve_proposals (id, kind, target, payload_json, status, source, note) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .run(id, kind, target, JSON.stringify(payload), status, 'rr', `测试提案 ${id}`);
}

function readRules(db: DatabaseSync): string[] {
  const row = db.prepare('SELECT value FROM wa_settings WHERE key = ?').get(SELF_EVOLVE_RULES_KEY) as { value?: string } | undefined;
  if (!row?.value) return [];
  try { return JSON.parse(row.value) as string[]; } catch { return []; }
}

function sectionE(): void {
  const db = mkSelfDb();
  insertProposal(db, 'p-rule', 'rule', 'self_rules.ab', { text: 'A/B 测试规则', denyKind: 'ab' });
  const a1 = decideProposal(db as never, { id: 'p-rule', decision: 'approve' });
  ok(a1.ok && a1.status === 'applied', 'E1 rule 批准后 applied');
  ok(readRules(db).includes('A/B 测试规则'), 'E2 rule 真写入生效清单');

  const q1 = quarantineProposal(db as never, { id: 'p-rule', reason: '复盘判坏' });
  ok(q1.ok && q1.status === 'quarantined', 'E3 自动隔离后 quarantined');
  ok(!readRules(db).includes('A/B 测试规则'), 'E4 隔离后规则真停效');
  const qrow = db.prepare("SELECT quarantine_point, quarantine_reason FROM wa_self_evolve_proposals WHERE id='p-rule'").get() as { quarantine_point?: string; quarantine_reason?: string };
  ok((qrow.quarantine_point ?? '').includes('A/B 测试规则'), 'E5 隔离点记下停效前的正文');
  eq(qrow.quarantine_reason, '复盘判坏', 'E6 隔离原因原样落库');

  const rel = decideProposal(db as never, { id: 'p-rule', decision: 'release' });
  ok(rel.ok && rel.status === 'applied', 'E7 解除隔离回到 applied');
  ok(readRules(db).includes('A/B 测试规则'), 'E8 解除后规则重新生效');

  const rb = decideProposal(db as never, { id: 'p-rule', decision: 'rollback' });
  ok(rb.ok && rb.status === 'rolled_back', 'E9 回滚终结为 rolled_back');
  ok(!readRules(db).includes('A/B 测试规则'), 'E10 回滚后规则移除');

  const badRelease = decideProposal(db as never, { id: 'p-rule', decision: 'release' });
  eq(badRelease.reason, 'bad_state', 'E11 非隔离态不能解除');

  insertProposal(db, 'p-pending', 'rule', 'self_rules.pending', { text: 'x' });
  const badQ = quarantineProposal(db as never, { id: 'p-pending', reason: 'x' });
  eq(badQ.reason, 'bad_state', 'E12 未生效提案不能被隔离');

  // threshold：停效=恢复旧值（未设置 ⇒ 删键），解除=写回停效前的值。
  insertProposal(db, 'p-thr', 'threshold', 'engine.ab_test_threshold', { suggested: '5' });
  const ta = decideProposal(db as never, { id: 'p-thr', decision: 'approve' });
  ok(ta.ok && ta.status === 'applied', 'E13 threshold 批准后 applied');
  eq((db.prepare("SELECT value FROM wa_settings WHERE key='engine.ab_test_threshold'").get() as { value?: string })?.value, '5', 'E14 threshold 真写入设置');
  const tq = quarantineProposal(db as never, { id: 'p-thr', reason: '复盘判坏' });
  ok(tq.ok, 'E15 threshold 可隔离');
  ok(!db.prepare("SELECT value FROM wa_settings WHERE key='engine.ab_test_threshold'").get(), 'E16 隔离后恢复旧值（未设置=删键）');
  const tr = decideProposal(db as never, { id: 'p-thr', decision: 'release' });
  ok(tr.ok, 'E17 threshold 可解除隔离');
  eq((db.prepare("SELECT value FROM wa_settings WHERE key='engine.ab_test_threshold'").get() as { value?: string })?.value, '5', 'E18 解除后写回停效前的值');
}

function sectionF(): void {
  const now = Date.parse('2026-12-04T00:00:00Z');
  const decided = now - 10 * 24 * 60 * 60 * 1000;
  const db = mkSelfDb();
  // 先批准，再把 decided_at 拨到 10 天前（影响窗口按它算）。
  insertProposal(db, 'p-worse', 'rule', 'self_rules.worse', { text: '会变坏的规则', denyKind: 'worse_kind' });
  decideProposal(db as never, { id: 'p-worse', decision: 'approve' });
  db.prepare("UPDATE wa_self_evolve_proposals SET decided_at = ? WHERE id='p-worse'").run(utcText(decided));
  // 批准前 30 天 10 次，批准后 10 天 30 次 ⇒ 明显 worse。
  const ev = db.prepare("INSERT INTO wa_task_runtime_evidence (id, created_at, deny_reason, ok) VALUES (?, ?, 'deny_kind=worse_kind;', 0)");
  for (let i = 0; i < 10; i++) ev.run(`b${i}`, utcText(decided - 30 * 86400_000 + i * 86400_000));
  for (let i = 0; i < 30; i++) ev.run(`a${i}`, utcText(decided + 1 + i * 8 * 3600_000));

  const scan = scanQuarantineCandidates(db as never, { now });
  ok(scan.candidates.some((c) => c.id === 'p-worse'), 'F1 变坏提案进入候选', JSON.stringify(scan.skipped));
  const run = runAutoQuarantine(db as never, { now, by: 'system:auto' });
  ok(run.wrote && run.applied.some((a) => a.id === 'p-worse'), 'F2 自动隔离真执行');
  eq((db.prepare("SELECT status FROM wa_self_evolve_proposals WHERE id='p-worse'").get() as { status: string }).status, 'quarantined', 'F3 状态落到 quarantined');
  ok(!readRules(db).includes('会变坏的规则'), 'F4 隔离后规则停效');

  const again = scanQuarantineCandidates(db as never, { now });
  ok(!again.candidates.some((c) => c.id === 'p-worse'), 'F5 已隔离的提案不再重复候选');

  // 反向标本：证据不足 / 未变坏 ⇒ 不候选。
  insertProposal(db, 'p-young', 'rule', 'self_rules.young', { text: '刚生效', denyKind: 'young' });
  decideProposal(db as never, { id: 'p-young', decision: 'approve' });
  const young = scanQuarantineCandidates(db as never, { now });
  ok(!young.candidates.some((c) => c.id === 'p-young'), 'F6 证据不足不隔离');
}

function sectionG(): void {
  const now = Date.parse('2026-12-04T00:00:00Z');
  const db = mkSelfDb();
  insertProposal(db, 'd1', 'rule', 'self_rules.d1', { text: 'd1', denyKind: 'd1' }, 'quarantined');
  db.prepare("UPDATE wa_self_evolve_proposals SET quarantine_at = ?, quarantine_reason = '测试隔离' WHERE id='d1'").run(utcText(now - 86400_000));
  const dig = buildSelfEvolveDigest(db as never, { now });
  ok(dig.proposals.ok && dig.proposals.value.pending === 0 && dig.proposals.value.quarantined >= 0, 'G1 提案计数可读');
  ok(dig.quarantined.ok && dig.quarantined.value.some((q) => q.id === 'd1'), 'G2 隔离清单可读');
  ok(dig.impact.ok, 'G3 影响汇总可读');
  ok(dig.denials.ok && dig.denials.value.thisWeek !== undefined, 'G4 周环比可读');
  ok(dig.qualityMedian.ok, 'G5 质量中位可读');
  ok(dig.healing.ok, 'G6 自愈账可读');
  ok((dig.note ?? '').includes('不存历史快照'), 'G7 无快照的格如实说明');
}

function sectionH(): void {
  const db = mkSelfDb();
  insertProposal(db, 'h1', 'rule', 'self_rules.h1', { text: 'h1', denyKind: 'h1' }, 'quarantined');
  db.prepare("UPDATE wa_self_evolve_proposals SET quarantine_reason = '原因H' WHERE id='h1'").run();
  const ki = buildKnowledgeInbox(db as never, { limit: 20 });
  const inImprovements = ki.improvements.status === 'ok' && ki.improvements.items.some((p) => p.id === 'h1' && p.quarantined === true && p.quarantineReason === '原因H');
  const inRules = ki.rulesInEffect.status === 'ok' && ki.rulesInEffect.items.some((p) => p.id === 'h1' && p.status === 'quarantined');
  ok(inImprovements, 'H1 改进账含隔离项与原因');
  ok(inRules, 'H2 已生效规则组含隔离项');
}

function sectionI(): void {
  const jobs = fs.readFileSync(path.join(root, A, 'src/main/core/jobs/index.ts'), 'utf-8');
  ok(jobs.includes("scheduler.register('self-evolve-quarantine'") && jobs.includes('runAutoQuarantine'), 'I1 自动隔离作业在册');
  const job = fs.readFileSync(path.join(root, A, 'src/main/core/self-evolve-propose-job.ts'), 'utf-8');
  ok(job.includes('collectModelPerformance') && job.includes('listNodeDispatchRecords') && job.includes('teamPlanImpact'), 'I8 提案证据扩到模型/跨机实绩');
  const sig = collectSelfEvolveSignals(mkSelfDb() as never, { now: Date.parse('2026-12-04T00:00:00Z') });
  ok(Array.isArray(sig.modelPerformance) && sig.modelPerformance.length === 0, 'I9 无模型实绩时如实空数组');
  eq(sig.dispatchPerformance, undefined, 'I10 无派发账时不带该段');
  const sb = fs.readFileSync(path.join(root, A, 'src/main/core/settings-bool.ts'), 'utf-8');
  ok(sb.includes("'engine.self_evolve_quarantine_on'"), 'I2 自动隔离开关在册（缺省开）');
  const admin = fs.readFileSync(path.join(root, A, 'src/main/ipc/admin.ipc.ts'), 'utf-8');
  ok(admin.includes("'selfEvolve:digest'"), 'I3 周报 IPC 在册');
  ok(admin.includes("'release'"), 'I4 解除隔离决策在 IPC 类型里');
  const inbox = fs.readFileSync(path.join(root, A, 'renderer/src/pages/InboxPage.tsx'), 'utf-8');
  ok(inbox.includes('已隔离') && inbox.includes("'release'"), 'I5 待办页可见并可解除');
  const ops = fs.readFileSync(path.join(root, A, 'renderer/src/pages/OpsPage.tsx'), 'utf-8');
  ok(ops.includes('自省周报'), 'I6 运维页有周报入口');
  ok(fs.existsSync(path.join(root, A, 'src/main/core/self-evolve-quarantine.ts')), 'I7 隔离模块文件在场');
}

function sectionJ(): void {
  const pages = ['DashboardPage', 'TaskDetailPage', 'ProjectDetailPage', 'DeliverablesPage', 'InboxPage', 'PeersPage', 'DevicesPage', 'SettingsPage'];
  const missing: string[] = [];
  for (const p of pages) {
    const t = fs.readFileSync(path.join(root, A, 'renderer/src/pages', `${p}.tsx`), 'utf-8');
    const empty = /EmptyState|还没有|没有匹配|暂无|选择任务查看详情/.test(t);
    const loading = /Skeleton|载入中|读取中|刷新中|加载中/.test(t);
    const err = /ErrorState|读取失败|error/.test(t);
    if (!empty) missing.push(`${p}:空`);
    if (!loading) missing.push(`${p}:载`);
    if (!err) missing.push(`${p}:错`);
  }
  ok(missing.length === 0, 'J1 高频 8 页三态齐（空/载/错）', missing.join(' '));

  const dash = fs.readFileSync(path.join(root, A, 'renderer/src/pages/DashboardPage.tsx'), 'utf-8');
  ok(dash.includes('scorecard.slice(0, 3)'), 'J2 首页记分卡只留三格');
  ok(dash.includes('<details') && dash.includes('系统状态 · 调度 · 成果 · 瓶颈 · 资源 · 最近任务 · DAG'), 'J3 首页诊断区收进可展开');
  ok(dash.includes('还没有项目') && dash.includes('Skeleton'), 'J4 首页空态与载入态同形');

  const td = fs.readFileSync(path.join(root, A, 'renderer/src/pages/TaskDetailPage.tsx'), 'utf-8');
  ok(td.includes('showEvidence') && td.includes('证据展开'), 'J5 任务详情证据徽标默认收起');
  ok(td.includes('SkeletonText'), 'J6 任务详情有载入骨架');

  // 视觉 token：8 页不写死色值/字号；实时面不新增自开轮询。
  for (const p of pages) {
    const raw = fs.readFileSync(path.join(root, A, 'renderer/src/pages', `${p}.tsx`), 'utf-8');
    // 注释剥离后再判（注释里提到 setInterval 不算自开轮询）。
    const code = raw.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
    ok(!/#[0-9a-fA-F]{6}\b/.test(code), `J7 ${p} 无硬编码 6 位色值`);
    ok(!/text-\[[0-9]+px\]/.test(code), `J8 ${p} 无散写字号`);
    ok(!/setInterval\s*\(/.test(code), `J9 ${p} 无自开轮询`);
  }
}

async function main(): Promise<void> {
  sectionA();
  await sectionB();
  sectionC();
  sectionD();
  sectionE();
  sectionF();
  sectionG();
  sectionH();
  sectionI();
  sectionJ();

  checkBuildPins(ok, { distDir: path.join(root, A, 'dist') });
  {
    const self = path.basename(__filename).replace(/\.ts$/, '').replace(/^rr_/, '');
    const src = fs.readFileSync(path.join(root, A, 'src/main/core/agent-executor.ts'), 'utf-8');
    const tag = /build:\s*'(zx_\d{8}(?:_\d+)?)'/.exec(src)?.[1] ?? '';
    ok(buildNotOlderThan(tag, self), 'build 不早于本套件轮次', `${tag} vs ${self}`);
    ok(fs.existsSync(path.join(root, 'plans/improve', `${self}.md`)), '本轮方案文件在场');
  }

  console.log(`\n${pass} passed, ${fail} failed`);
  if (fail > 0) process.exitCode = 1;
}

void main();
