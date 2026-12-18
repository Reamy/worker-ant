/**
 * rr_zx_20261218_12_s7 —— 里程碑 S7「收口路径与工具面一致性（M-03 / M-04 / M-11 / M-12）」受控回归。
 *
 * 依据：`plans/improve/zx_20261218_12.md` §10（S7）。守五组事：
 *   A **M-04 自动登板同一实现两条收口路**（`autoBoardPlanMilestones`）：
 *     - 真源直引 `core/plan-milestone-backfill.ts` / `core/exec-finalize.ts`，临时库建**根方案任务 + 方案正稿**
 *       （含 `> 里程碑编号：S1–S3`）并真的跑 `finalizeRunClose`（run_close 达标收口）⇒
 *       `wa_plan_milestones` 登 S1–S3 且 `finalize_checks` 有 `方案里程碑已登板` 行；
 *     - 反证：非根子任务 / `scheme_ref_mode='reference'` ⇒ 不登并如实给原因（`[INFO] …`）；
 *     - 重复调用幂等（同号不重复长行）；`finalize_task` 路仍登记同结果；
 *     - 一处实现反证：`control-finalize.ts` 与 `exec-finalize.ts` 都**只调**该函数。
 *   B **M-11 末步强制产出提示如实**：保留集仍 7 件不误列；`stepCapDisabledTools` 按
 *     「`disabledTools` 真实集合 × 排除保留集」派生「已禁用」名单——首次触发列全部被禁非保留工具，
 *     第二次注入不再写「已禁用: 无」（旧形状反证），空集合才允许写「无」；静态接线同源。
 *   C **M-12 收口文案按真实路径说真话**：完成收口路径 `[收口复核]` 不宣告自动续跑；暂停待续跑路径
 *     仍按 `prematurePauseGuidance` 宣告；验收 passed 且 premature ⇒ `[已完成·验收通过·被迫收尾]`
 *     （无「未经验收」）；验收未判/未通过 ⇒ 保留 `[已完成·未经验收]`。
 *   D **M-03 探索配额按既有分档放行**：plan_profile 60 步 hard=48、40 步 32、45 步按 ratio 派生 36；
 *     research/code/document/conversation/analysis 逐值不变。
 *   E **构建钉**：`checkBuildPins`。
 *
 * 纪律：真源直 import（改签名即编译期红）；不写网、不碰 electron；静态断言只看活代码（去注释）。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { checkBuildPins, stripKeepingLines } from './lib/rr-pins.js';
import {
  closeReviewAutoResumeHint,
  buildPrematureCloseNote,
  prematurePauseGuidance,
  resolveExplorationQuota,
  EXPLORATION_HARD_CAP,
  EXPLORATION_QUOTA_RATIO,
  type StepCapContinuation,
} from '../apps/worker-ant-desktop/src/main/core/step-budget.js';
import {
  OUTPUT_ONLY_TOOLS,
  stepCapDisabledTools,
  stepCapDisabledLine,
  disableStepCapExploreTools,
} from '../apps/worker-ant-desktop/src/main/core/exec-step.js';
import {
  autoBoardPlanMilestones,
  shouldAutoBoardPlanMilestones,
} from '../apps/worker-ant-desktop/src/main/core/plan-milestone-backfill.js';
import { finalizeRunClose } from '../apps/worker-ant-desktop/src/main/core/exec-finalize.js';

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
const A = 'apps/worker-ant-desktop';
const read = (rel: string): string => fs.readFileSync(path.join(ROOT, rel), 'utf-8');
/** 去注释（保留行结构）——静态断言只看活代码，不把注释里的字面量算成实现。 */
const code = (rel: string): string => stripKeepingLines(read(rel)).join('\n');

const BF = `${A}/src/main/core/plan-milestone-backfill.ts`;
const CF = `${A}/src/main/core/tools/control-finalize.ts`;
const EF = `${A}/src/main/core/exec-finalize.ts`;
const ES = `${A}/src/main/core/exec-step.ts`;
const EC = `${A}/src/main/core/exec-close.ts`;
const SB = `${A}/src/main/core/step-budget.ts`;

/* ── 夹具 schema：逐列照抄 database.ts DDL（与 rr_zx_20261027_1 同一份；被查的列一列不缺） ── */
const SCHEMA = `
CREATE TABLE wa_settings (key TEXT PRIMARY KEY, value TEXT DEFAULT '');
CREATE TABLE wa_projects (id TEXT PRIMARY KEY, name TEXT NOT NULL, description TEXT DEFAULT '',
  status TEXT DEFAULT 'active', cron_schedule TEXT, working_dir TEXT DEFAULT '',
  context_json TEXT DEFAULT '{}', sandbox_mode TEXT DEFAULT 'workspace', owner_id TEXT,
  cron_timezone TEXT DEFAULT 'Asia/Shanghai', autonomous_mode TEXT DEFAULT 'off',
  aggregate_version INTEGER DEFAULT 0,
  created_at TEXT DEFAULT (datetime('now')), updated_at TEXT DEFAULT (datetime('now')));
CREATE TABLE wa_tasks (id TEXT PRIMARY KEY, project_id TEXT DEFAULT 'p', parent_task_id TEXT DEFAULT '',
  title TEXT DEFAULT '', description TEXT DEFAULT '', status TEXT DEFAULT 'pending', priority INTEGER DEFAULT 0,
  context_json TEXT DEFAULT '{}', depends_on TEXT DEFAULT '', source TEXT DEFAULT 'test',
  acceptance_criteria TEXT DEFAULT '', quality_score REAL, aggregate_version INTEGER DEFAULT 0,
  created_at TEXT DEFAULT (datetime('now')), updated_at TEXT DEFAULT (datetime('now')));
CREATE TABLE wa_deliverables (id TEXT PRIMARY KEY, project_id TEXT, task_id TEXT, type TEXT NOT NULL,
  name TEXT DEFAULT '', description TEXT DEFAULT '', file_path TEXT, registry_id TEXT,
  status TEXT DEFAULT 'draft', is_primary INTEGER DEFAULT 0, acceptance_verified INTEGER DEFAULT 0,
  created_at TEXT DEFAULT (datetime('now')), updated_at TEXT DEFAULT (datetime('now')));
CREATE TABLE wa_task_conversations (id TEXT PRIMARY KEY, task_id TEXT, role TEXT NOT NULL,
  content TEXT DEFAULT '', tool_calls TEXT, token_count INTEGER DEFAULT 0,
  created_at TEXT DEFAULT (datetime('now')));
CREATE TABLE wa_plan_milestones (id TEXT PRIMARY KEY, project_id TEXT, plan_task_id TEXT NOT NULL,
  milestone TEXT NOT NULL, status TEXT DEFAULT 'pending', implemented_by_task_id TEXT,
  updated_at TEXT DEFAULT (datetime('now')));
CREATE UNIQUE INDEX idx_wa_plan_milestones_uniq ON wa_plan_milestones(plan_task_id, milestone);
CREATE TABLE wa_event_log (id INTEGER PRIMARY KEY AUTOINCREMENT, event_id TEXT UNIQUE NOT NULL,
  event_type TEXT NOT NULL, aggregate_type TEXT NOT NULL, aggregate_id TEXT NOT NULL,
  aggregate_version INTEGER NOT NULL DEFAULT 1, payload TEXT NOT NULL DEFAULT '{}',
  metadata TEXT DEFAULT '{}', occurred_at TEXT NOT NULL, created_at TEXT DEFAULT (datetime('now')));
CREATE TABLE wa_jobs (id TEXT PRIMARY KEY, type TEXT NOT NULL, payload TEXT DEFAULT '{}',
  status TEXT DEFAULT 'pending', retry_count INTEGER DEFAULT 0, max_retries INTEGER DEFAULT 3,
  scheduled_at TEXT, started_at TEXT, completed_at TEXT, error TEXT,
  created_at TEXT DEFAULT (datetime('now')));
CREATE TABLE wa_im_channels (id TEXT PRIMARY KEY, channel_type TEXT DEFAULT '', status TEXT);
CREATE TABLE wa_im_conversations (id TEXT PRIMARY KEY, channel_id TEXT, external_user_id TEXT,
  message_json TEXT, direction TEXT, created_at TEXT DEFAULT (datetime('now')));
CREATE TABLE wa_im_notify_log (id TEXT PRIMARY KEY, project_id TEXT DEFAULT '', task_id TEXT DEFAULT '',
  kind TEXT NOT NULL, suppressed INTEGER DEFAULT 0, outcome TEXT DEFAULT '', detail TEXT DEFAULT '',
  at INTEGER NOT NULL);
CREATE TABLE wa_memories (
  id TEXT PRIMARY KEY, project_id TEXT, task_id TEXT, content TEXT NOT NULL,
  embedding TEXT, memory_type TEXT DEFAULT 'episodic', importance REAL DEFAULT 0.5,
  reasoning TEXT DEFAULT '', source TEXT DEFAULT 'agent_execution', user_id TEXT DEFAULT '',
  valence TEXT DEFAULT 'neutral', context_json TEXT DEFAULT '{}', is_exemplar INTEGER DEFAULT 0,
  exemplar_type TEXT, exemplar_context TEXT, use_count INTEGER DEFAULT 0, last_used_at TEXT,
  similar_to TEXT DEFAULT '', last_reinforced_at TEXT, success_count INTEGER DEFAULT 0,
  failure_count INTEGER DEFAULT 0, updated_at TEXT, created_at TEXT DEFAULT (datetime('now')),
  deleted_at TEXT, deleted_reason TEXT DEFAULT '', deleted_fingerprint TEXT DEFAULT ''
);
`;

type AnyDb = import('better-sqlite3').Database;
const mkdb = (): AnyDb => { const d = new DatabaseSync(':memory:'); d.exec(SCHEMA); return d as unknown as AnyDb; };

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'rr-zx12-s7-'));
const planDir = path.join(tmp, 'plans', 'improve');
fs.mkdirSync(planDir, { recursive: true });
const PLAN_DOC = path.join(planDir, 'zx_20261218_99.md');
fs.writeFileSync(PLAN_DOC, [
  '# zx_20261218_99 临时方案（S7 夹具）',
  '',
  '> 里程碑编号：S1–S3',
  '',
  '### S1 甲段',
  '目标：甲。验收判据：可机检。反例：改前不满足。',
  '',
  '### S2 乙段',
  '目标：乙。验收判据：可机检。',
  '',
  '### S3 丙段',
  '目标：丙。验收判据：可机检。',
  '',
].join('\n'), 'utf-8');

const addTask = (db: AnyDb, id: string, status: string, o: { parent?: string; description?: string; title?: string } = {}): void => {
  db.prepare(`INSERT INTO wa_tasks (id, project_id, parent_task_id, title, description, status, source, context_json)
              VALUES (?, 'p', ?, ?, ?, ?, 'test', '{}')`)
    .run(id, o.parent ?? '', o.title ?? id, o.description ?? '', status);
};
const addPlanDoc = (db: AnyDb, id: string, taskId: string, filePath: string): void => {
  db.prepare(`INSERT INTO wa_deliverables (id, project_id, task_id, type, name, file_path, status)
              VALUES (?, 'p', ?, 'doc', '方案', ?, 'draft')`).run(id, taskId, filePath);
};
const milestonesOf = (db: AnyDb, planTaskId: string): string[] =>
  (db.prepare('SELECT milestone FROM wa_plan_milestones WHERE plan_task_id = ? ORDER BY milestone').all(planTaskId) as Array<{ milestone: string }>)
    .map((r) => r.milestone);
const ctxOf = (db: AnyDb, taskId: string): Record<string, unknown> =>
  JSON.parse((db.prepare('SELECT context_json FROM wa_tasks WHERE id = ?').get(taskId) as { context_json?: string } | undefined)?.context_json || '{}');
const statusOf = (db: AnyDb, taskId: string): string =>
  String((db.prepare('SELECT status FROM wa_tasks WHERE id = ?').get(taskId) as { status?: string } | undefined)?.status ?? '');
const checksOf = (db: AnyDb, taskId: string): string[] => {
  const fc = ctxOf(db, taskId).finalize_checks;
  return Array.isArray(fc) ? fc.map((x) => String(x)) : [];
};

/** run_close 收口调用（与 rr_zx_20261027_1 B-1 同一最小入参；达标收口路径）。 */
async function runClose(db: AnyDb, taskId: string, title = '20261218 临时规划'): Promise<{ content: string; steps: number }> {
  return finalizeRunClose({
    db, ctx: { dataDir: tmp } as never, taskId, projectId: 'p', workingDir: tmp,
    archetype: 'research', adaptiveStrategy: { modelStrategy: 'x', temperature: 0 },
    fileMutationCount: 1, finalContent: '', stepCount: 1,
    qualityScore: { score: 80, feedback: '' }, closeVerdict: 'not_checked',
    closeTotal: 0, closeFailedN: 0, closeAcceptance: undefined,
    title, modelName: 'm', maxSteps: 10,
    totalTokensUsed: 0, toolCallCount: 1, rawCost: 0,
  } as never);
}

/* ═══ A M-04：自动登板同一实现两条收口路 ═══════════════════════════════════════ */
async function sectionA(): Promise<void> {
  console.log('\n【A】M-04：run_close 收口路自动登板（同一实现 autoBoardPlanMilestones / 同一 gate）');

  // ── A1 正：根方案任务 + 方案正稿 ⇒ 模拟 run_close 达标收口 ⇒ 登 S1–S3 + finalize_checks 有账行 ──
  const db = mkdb();
  addTask(db, 't-plan', 'executing', { description: '按 plans/improve/zx_20261218_99.md 实施本轮规划方案' });
  addPlanDoc(db, 'd-plan', 't-plan', PLAN_DOC);
  const res = await runClose(db, 't-plan');
  eq(statusOf(db, 't-plan'), 'completed', 'A1 run_close 达标收口标 completed');
  eq(res.steps, 1, 'A2 返回形状与搬迁前一致（steps 原样）');
  eq(milestonesOf(db, 't-plan'), ['S1', 'S2', 'S3'],
    'A3 ★run_close 收口把方案里程碑登板 S1–S3（此前这一路 wa_plan_milestones 0 行）');
  const chk = checksOf(db, 't-plan');
  ok(chk.some((l) => l.includes('方案里程碑已登板')), 'A4 ★finalize_checks 有「方案里程碑已登板」行',
    chk.filter((l) => l.includes('方案里程碑')).join(' | ').slice(0, 140));
  ok(chk.some((l) => l.includes('[INFO] 方案里程碑已登板 3 枚：S1、S2、S3')), 'A5 账行文案与 finalize_task 路同形（3 枚：S1、S2、S3）');

  // ── A6 幂等：同一任务重复调用 autoBoardPlanMilestones ⇒ 同号不重复长行 ──
  const again = autoBoardPlanMilestones(db as never, 't-plan');
  ok(again.ok === true, 'A6 重复调用仍 ok=true（不报错）');
  eq(again.registered, ['S1', 'S2', 'S3'], 'A7 重复调用 registered 仍 S1–S3（回填结果一致）');
  eq(milestonesOf(db, 't-plan'), ['S1', 'S2', 'S3'], 'A8 ★重复调用幂等：板上仍恰 3 行（INSERT OR IGNORE 不重复长行）');

  // ── A9 反：非根子任务 ⇒ 不登并给原因 ──
  const db2 = mkdb();
  addTask(db2, 't-root', 'executing', { description: '根方案任务（本轮不收口）' });
  addTask(db2, 't-sub', 'executing', {
    parent: 't-root', description: '按 plans/improve/zx_20261218_99.md 做中间稿',
  });
  addPlanDoc(db2, 'd-sub', 't-sub', PLAN_DOC);
  await runClose(db2, 't-sub', '中间稿');
  eq(milestonesOf(db2, 't-sub'), [], 'A9 ★非根子任务不登板（板 0 行）');
  ok(checksOf(db2, 't-sub').some((l) => l.includes('非根方案任务')),
    'A10 ★非根子任务在 finalize_checks 里如实给原因（非根方案任务：…）',
    checksOf(db2, 't-sub').filter((l) => l.includes('方案')).join(' | ').slice(0, 120));

  // ── A11 反：scheme_ref_mode='reference' ⇒ 不登并给原因 ──
  const db3 = mkdb();
  addTask(db3, 't-ref', 'executing', { description: '按 plans/improve/zx_20261218_99.md 实施（引用模式）' });
  addPlanDoc(db3, 'd-ref', 't-ref', PLAN_DOC);
  const refRes = autoBoardPlanMilestones(db3 as never, 't-ref', { schemeRefMode: 'reference' });
  ok(refRes.ok === false, 'A11 ★reference 模式不登板（ok=false）');
  ok(String(refRes.reason ?? '').includes('reference'), 'A12 原因如实点名 reference（写进 reason）', String(refRes.reason ?? ''));
  ok(refRes.infoLine.startsWith('[INFO] ') && refRes.infoLine.includes('reference'),
    'A13 原因同样进 infoLine（两条收口路同一行文案）', refRes.infoLine);
  eq(milestonesOf(db3, 't-ref'), [], 'A14 ★reference 模式板上 0 行（只引用、不登记）');

  // ── A15 同 gate 反证：既有 gate 契约未变 ──
  eq(shouldAutoBoardPlanMilestones({ isRootPlan: true }).ok, true, 'A15 根方案任务可登板');
  eq(shouldAutoBoardPlanMilestones({ isRootPlan: false }).ok, false, 'A16 非根不登板');
  eq(shouldAutoBoardPlanMilestones({ isRootPlan: true, schemeRefMode: 'reference' }).ok, false, 'A17 reference 不登板');

  // ── A18 finalize_task 路（control-finalize 调同一函数）仍登记同结果 ──
  const db4 = mkdb();
  addTask(db4, 't-fin', 'executing', { description: '按 plans/improve/zx_20261218_99.md 实施' });
  addPlanDoc(db4, 'd-fin', 't-fin', PLAN_DOC);
  const finRes = autoBoardPlanMilestones(db4 as never, 't-fin', { schemeRefMode: null });
  ok(finRes.ok === true, 'A18 finalize_task 路（同函数，schemeRefMode=null）仍登板');
  eq(milestonesOf(db4, 't-fin'), ['S1', 'S2', 'S3'], 'A19 同结果：finalize_task 路登 S1–S3');
  eq(finRes.infoLine, again.infoLine, 'A20 两条收口路账行逐字同形（同一实现出的同一行文案）');

  // ── A21 一处实现反证（静态）：control-finalize 与 exec-finalize 都只调 autoBoardPlanMilestones ──
  const cf = code(CF);
  const ef = code(EF);
  const bf = code(BF);
  ok(cf.includes('autoBoardPlanMilestones('), 'A21 ★control-finalize 调 autoBoardPlanMilestones');
  ok(ef.includes('autoBoardPlanMilestones('), 'A22 ★exec-finalize 调 autoBoardPlanMilestones');
  ok(!cf.includes('shouldAutoBoardPlanMilestones(') && !cf.includes('backfillPlanMilestones('),
    'A23 ★control-finalize 不再自己拼 gate/回填（只调该函数）');
  ok(!ef.includes('shouldAutoBoardPlanMilestones(') && !ef.includes('backfillPlanMilestones('),
    'A24 ★exec-finalize 不再自己拼 gate/回填（只调该函数）');
  ok(bf.includes('export function autoBoardPlanMilestones('), 'A25 autoBoardPlanMilestones 导出在 plan-milestone-backfill');
  ok(bf.includes('shouldAutoBoardPlanMilestones({ isRootPlan, schemeRefMode: opts.schemeRefMode })')
    && bf.includes('const bf = backfillPlanMilestones(db, taskId);'),
    'A26 该函数内部复用既有 gate 与回填（不另造判据）');
  ok(ef.includes("mergeFinalizeChecks(c.finalize_checks, [ab.infoLine], ctx.runId)"),
    'A27 ★run_close 路把账行 mergeFinalizeChecks 进 finalize_checks（带 run 前缀）');
  ok(ef.indexOf("SET status = 'completed'") < ef.indexOf('autoBoardPlanMilestones('),
    'A28 run_close 路先标 completed、后自动登板（只有真完成才登板）');
}

/* ═══ B M-11：末步强制产出提示如实 ═══════════════════════════════════════════ */
function sectionB(): void {
  console.log('\n【B】M-11：末步强制产出「已禁用」= 当前真实被禁用的非保留工具集合');

  const RESERVED = ['ask_user', 'create_deliverable', 'edit_file', 'execute_command', 'finalize_task', 'register_deliverable', 'write_file'];
  eq([...OUTPUT_ONLY_TOOLS].sort(), RESERVED, 'B1 保留集仍恰 7 件（逐值未变）');
  ok(!OUTPUT_ONLY_TOOLS.has('read_file'), 'B2 read_file 不在保留集（末步仍禁用）');

  // 工具表：4 件非保留探索工具 + 7 件保留工具
  const toolMap: Record<string, unknown> = {};
  for (const t of ['read_file', 'bash', 'grep', 'search_content', ...RESERVED]) toolMap[t] = { name: t };

  // ── 首次触发：禁掉全部非保留工具 ──
  const disabled = new Set<string>();
  const calls: Array<{ tool: string; reason: string }> = [];
  const removed1 = disableStepCapExploreTools({
    toolMap, disabledTools: disabled, disableToolGracefully: (tool, reason) => calls.push({ tool, reason }),
  });
  eq(removed1.slice().sort(), ['bash', 'grep', 'read_file', 'search_content'],
    'B3 ★首次触发禁掉全部非保留工具（read_file/bash/grep/search_content）');
  eq(calls.length, 4, 'B4 每件被禁工具一条 graceful 告知（0→4）');
  ok(calls.every((c) => c.reason.includes('已禁用')), 'B5 告知文案如实说已禁用');
  ok(RESERVED.every((t) => !disabled.has(t)), 'B6 ★保留 7 件不被禁（不误伤产出/收尾能力）');

  const now1 = stepCapDisabledTools({ toolMap, disabledTools: disabled });
  eq(now1.slice().sort(), ['bash', 'grep', 'read_file', 'search_content'],
    'B7 首次「已禁用」名单 = 全部被禁非保留工具');
  const line1 = stepCapDisabledLine(now1);
  ok(line1.startsWith('已禁用: ') && line1.includes('read_file') && !line1.includes('已禁用: 无'),
    'B8 ★首次触发提示含真实禁用工具 read_file，不是「已禁用: 无」', line1);
  ok(RESERVED.every((t) => !line1.includes(t)), 'B9 ★保留 7 件不误列进「已禁用」名单', line1);

  // ── 第二次注入（旧病根）：本轮新增为空，但真实禁用集合仍含 read_file ──
  const removed2 = disableStepCapExploreTools({
    toolMap, disabledTools: disabled, disableToolGracefully: (tool, reason) => calls.push({ tool, reason }),
  });
  eq(removed2, [], 'B10 第二次触发本轮新增为空（已禁的不重复加）');
  const now2 = stepCapDisabledTools({ toolMap, disabledTools: disabled });
  ok(now2.includes('read_file'), 'B11 ★第二次注入仍读到真实禁用集合（含 read_file）');
  const line2 = stepCapDisabledLine(now2);
  ok(!line2.includes('已禁用: 无'), 'B12 ★第二次注入提示不再写「已禁用: 无」', line2);
  const oldLine = `已禁用: ${removed2.join(', ') || '无'}`;
  eq(oldLine, '已禁用: 无', 'B13 反证：旧形状（只报本轮新增）第二次必写成「已禁用: 无」（假话标本）');
  ok(line2 !== oldLine, 'B14 ★新文案与旧病根形状不同（同一时刻的新旧自证）');

  // ── 保留 7 件永不误列（即使它们出现在 disabledTools 里） ──
  const mixed = new Set<string>(['read_file', 'write_file', 'finalize_task', 'execute_command']);
  eq(stepCapDisabledTools({ toolMap, disabledTools: mixed }), ['read_file'],
    'B15 ★保留 7 件不误列：disabledTools 里的 write_file/finalize_task/execute_command 不进「已禁用」');

  // ── 空集合才允许写「无」 ──
  eq(stepCapDisabledTools({ toolMap, disabledTools: new Set() }), [], 'B16 无禁用 ⇒ 集合为空');
  eq(stepCapDisabledLine([]), '已禁用: 无', 'B17 ★只有空集合才允许写「已禁用: 无」');

  // ── 静态接线（活代码） ──
  const src = code(ES);
  ok(src.includes('const disabledNow = stepCapDisabledTools({ toolMap: d.toolMap, disabledTools: d.disabledTools })'),
    'B18 ★接线：提示前用 disabledTools 真实集合派生 disabledNow');
  ok(src.includes('disableStepCapExploreTools({ toolMap: d.toolMap, disabledTools: d.disabledTools, disableToolGracefully: d.disableToolGracefully })'),
    'B19 禁用循环走同一导出函数（逻辑一处）');
  ok(src.includes('${stepCapDisabledLine(disabledNow)}'), 'B20 ★提示模板用 stepCapDisabledLine(disabledNow)');
  // 只钉「末步强制产出」那一行（预算/分段检查点的 `已禁用: ${removed.join…}` 是别处既有口径，不在本里程碑范围）。
  const stepCapLine = src.split('\n').find((l) => l.includes('[末步强制产出]')) ?? '';
  ok(stepCapLine.length > 0 && stepCapLine.includes('stepCapDisabledLine(disabledNow)'),
    'B21a 末步强制产出提示行确用 disabledNow 新形状');
  ok(!stepCapLine.includes('removed.join'),
    'B21 ★末步强制产出提示行不再用 removed.join（旧形状只报本轮新增 ⇒ 第二次写成「无」）');
  ok(src.includes("保留: ${[...OUTPUT_ONLY_TOOLS].join(', ')}"),
    'B22 「保留」名单仍读同一 7 件真源');
  ok(src.includes('!OUTPUT_ONLY_TOOLS.has(k) && input.disabledTools.has(k)'),
    'B23 ★派生判据 = 非保留 ∧ disabledTools.has（与真实拒绝同尺）');
}

/* ═══ C M-12：收口文案按真实路径说真话 ═══════════════════════════════════════ */
function sectionC(): void {
  console.log('\n【C】M-12：收口复核不谎称自动续跑 + 验收通过标签如实');

  // ── C1 收口复核行何时宣告自动续跑 ──
  eq(closeReviewAutoResumeHint({ autoResumeDue: true, willCompleteByRunClose: true }), '',
    'C1 ★按完成收口路径：不宣告「系统将自动续跑」（任务已 completed，调度器不会再来）');
  ok(closeReviewAutoResumeHint({ autoResumeDue: true, willCompleteByRunClose: false }).includes('系统将自动续跑'),
    'C2 ★暂停待续跑路径：仍宣告「系统将自动续跑」');
  eq(closeReviewAutoResumeHint({ autoResumeDue: false, willCompleteByRunClose: false }), '',
    'C3 无续跑额度：不宣告（与 autoResumeDue 同源）');

  // ── C4 暂停待续跑仍按 prematurePauseGuidance 宣告（既有真源不删） ──
  const granted: StepCapContinuation = { grantedSteps: 108, granted: true, grants: 1, limit: 3 };
  ok(prematurePauseGuidance(true, granted).includes('系统将自动续跑'),
    'C4 prematurePauseGuidance(auto=true) 仍宣告自动续跑（文案未删）');
  ok(prematurePauseGuidance(false, granted).includes('已暂停待人工'),
    'C5 prematurePauseGuidance(auto=false) 仍保留人工恢复文案');

  // ── C6 被迫收尾注记：验收 passed ⇒ 验收通过·被迫收尾；未判/未过 ⇒ 保留未经验收 ──
  const passedNote = buildPrematureCloseNote({ verdict: 'passed', passedN: 6, total: 6 });
  ok(passedNote.startsWith('[已完成·验收通过·被迫收尾]'), 'C6 ★验收 passed ⇒ [已完成·验收通过·被迫收尾]', passedNote.slice(0, 40));
  ok(!passedNote.includes('未经验收'), 'C7 ★验收 passed 时不再出现「未经验收」（账上明明判过且通过）');
  ok(passedNote.includes('验收 passed（6/6）'), 'C8 注记带验收实值 passed（6/6）');
  ok(passedNote.includes('目标达成因被迫收尾不宣告'), 'C9 仍不替人宣告目标达成（被迫收尾）');

  for (const v of ['unjudged', 'not_checked', 'failed']) {
    const n = buildPrematureCloseNote({ verdict: v, passedN: 2, total: 6 });
    ok(n.startsWith('[已完成·未经验收]') && !n.includes('验收通过'),
      `C10 ★验收 ${v} ⇒ 保留 [已完成·未经验收]（不把没判过/没过的说成通过）`);
  }

  // ── C11 静态接线 ──
  const ec = code(EC);
  ok(ec.includes('closeReviewAutoResumeHint({ autoResumeDue, willCompleteByRunClose })'),
    'C11 ★exec-close 收口复核行改用 closeReviewAutoResumeHint（同一判定）');
  ok(!ec.includes("autoResumeDue ? '（系统将自动续跑，无需人工恢复）' : ''"),
    'C12 ★旧形状（任何 prematureEnd 都按 autoResumeDue 宣告）已不在');
  ok(ec.includes('const willCompleteByRunClose = runCloseWillComplete({') &&
     ec.includes('qualityScore: qualityScore.score,') && ec.includes('closeVerdict,') && ec.includes('unmetChildren'),
    'C13 按完成收口判定走同源纯判据 runCloseWillComplete（含验收 verdict 与子任务闸；B7 改钉）');
  ok(ec.includes("const pathWord = willCompleteByRunClose ? '按完成收口' : '按未达标准暂停';"),
    'C14 pathWord 也按真实路径说真话（无产出 ⇒ 暂停，不写成按完成收口）');
  ok(ec.includes('buildPrematureCloseNote({ verdict: closeVerdict, passedN: closeTotal - closeFailedN, total: closeTotal })'),
    'C15 ★exec-close 的 prematureNote 走 buildPrematureCloseNote（文案真源一处）');
  ok(ec.includes('shouldAutoResumeOnStepCap({ ...ctxJson, pause_reason: PAUSE_REASON_QUALITY_BELOW_BAR }).due'),
    'C16 autoResumeDue 仍与调度器同一真源 shouldAutoResumeOnStepCap');
  eq((ec.match(/prematurePauseGuidance\(autoResumeDue, capCont\)/g) ?? []).length, 2,
    'C17 两个暂停出口仍同源使用 prematurePauseGuidance（未被删）');
  ok(ec.includes('撞${capWord}上限后${pathWord}'), 'C18 收口复核行既有形状保留（护 rr_zx_20261205_5）');
  ok(ec.includes('步数上限不是终局，以本账为准'), 'C19 收口复核终局口径保留');
  const sb = code(SB);
  ok(sb.includes('[已完成·未经验收]') && sb.includes('[已完成·验收通过·被迫收尾]'),
    'C20 两枚标签同源在 step-budget（buildPrematureCloseNote 一处）');
}

/* ═══ D M-03：探索配额按既有分档放行 ═════════════════════════════════════════ */
function sectionD(): void {
  console.log('\n【D】M-03：plan_profile 探索硬线 36 → 48（其它原型逐值不变）');

  eq(resolveExplorationQuota(60, 'plan_profile').hard, 48, 'D1 ★plan_profile 60 步 hard=48（ratio 0.8 首次生效）');
  eq(resolveExplorationQuota(40, 'plan_profile').hard, 32, 'D2 ★plan_profile 40 步仍 32（小步数边界不变）');
  eq(resolveExplorationQuota(45, 'plan_profile').hard, 36, 'D3 plan_profile 45 步按 ratio 派生 36（45×0.8=36 < 48）');
  eq(resolveExplorationQuota(41, 'plan_profile').hard, 33, 'D4 plan_profile 41 步按 ratio 派生 33');
  eq(resolveExplorationQuota(60, 'plan_profile').hard,
    Math.min(EXPLORATION_HARD_CAP.plan_profile, Math.ceil(60 * EXPLORATION_QUOTA_RATIO.plan_profile)),
    'D5 60 步 hard 与 ratio×步数 同尺（不是写死常量）');
  eq(EXPLORATION_HARD_CAP.plan_profile, 48, 'D6 EXPLORATION_HARD_CAP.plan_profile = 48');
  eq(EXPLORATION_QUOTA_RATIO.plan_profile, 0.8, 'D7 ratio 仍 0.8（只抬上限，不动比例）');

  // 其它原型逐值不变
  eq(resolveExplorationQuota(60, 'research').hard, 36, 'D8 research 60 步 hard=36 不变');
  eq(resolveExplorationQuota(90, 'research').hard, 36, 'D9 research 90 步 hard=36 不变（上限夹住）');
  eq(resolveExplorationQuota(60, 'code').hard, 30, 'D10 code 60 步 hard=30 不变');
  eq(resolveExplorationQuota(90, 'code').hard, 45, 'D11 code 90 步按比例 45（B6 改钉：cap 48 不压 45；旧 cap 40）');
  eq(resolveExplorationQuota(60, 'document').hard, 20, 'D12 document 60 步 hard=20 不变');
  eq(resolveExplorationQuota(10, 'conversation'), { soft: 4, hard: 6 }, 'D13 conversation 10 步 4/6 不变');
  eq(resolveExplorationQuota(18, 'analysis'), { soft: 5, hard: 9 }, 'D14 analysis 18 步 5/9 不变');
  eq(EXPLORATION_HARD_CAP.research, 36, 'D15 EXPLORATION_HARD_CAP.research 仍 36');
  eq(EXPLORATION_HARD_CAP.code, 48, 'D16 EXPLORATION_HARD_CAP.code = 48（B6 改钉）');

  const sb = code(SB);
  ok(sb.includes('plan_profile: 48'), 'D17 ★step-budget 活代码里 plan_profile 为 48');
  ok(!sb.includes('plan_profile: 36'), 'D18 旧的 plan_profile: 36 已不在');
}

/* ═══ E 构建钉 ══════════════════════════════════════════════════════════════ */
function sectionE(): void {
  console.log('\n【E】构建钉');
  checkBuildPins(ok);
}

async function main(): Promise<void> {
  console.log('== zx_20261218_12 S7: 收口路径与工具面一致性（M-03 / M-04 / M-11 / M-12） ==');
  await sectionA();
  sectionB();
  sectionC();
  sectionD();
  sectionE();
  console.log(`\n[rr_zx_20261218_12_s7] ${pass} passed, ${fail} failed`);
  if (fail > 0) process.exit(1);
}

void main();
