/**
 * zx_20261218_1 S3 受控回归 —— 估算-预算-步数同尺：估算超预算要如实说。
 *
 * 触发来源：`plans/improve/zx_20261218_1.md` §6.2（设计要点）/ §6.3（验收判据）；
 * 病根：17_4 台账 M-21（估算 40,076,316 tokens / 预算 20,000,000，各说各话无人告知）。
 * 改面：`core/estimate-budget-view.ts`（新增零依赖纯函数）· `core/exec-budget.ts`（旁注，不改预算返回）·
 *   `renderer/src/components/task/TaskBudgetSeat.tsx`（同源一行）。
 *
 * 本套件守 7 件事：
 *   T0 纯函数同尺：40,076,316/20,000,000 ⇒ over_budget 且 line 含估算数+预算数+「超预算」；
 *                  3,000,000/20,000,000 ⇒ ok；缺估算 ⇒ unknown 且 line 一个数字都不编。
 *   T1 边界：步数超上限同判 over_budget · 缺上限不编倍数 · 非正数当缺 · 确定性 · 无估算不显示 0。
 *   T2 零依赖零 IO 静态钉：无 import / require / fs / process / Date。
 *   T3 超预算不改预算（真调 resolveTaskBudget + node:sqlite 夹具）：
 *      同一输入两次返回同值；有无 task_estimate 两侧四字段同值；maxTokens 保持 20,000,000 不加。
 *   T4 如实告知计数 0 → 1：首调写一条 `[预算提示]`（含估算数/预算数/超预算/预算不变）；重复调用不再写；
 *      ok / 缺估算 / 无上限 一律不写。
 *   T5 logger.warn 旁注在位（静态：exec-budget 调 estimateBudgetView 且 over_budget 支路有 logger.warn）。
 *   T6 同源一尺：TaskBudgetSeat.tsx 引入并调用 estimateBudgetView、渲染 `.line`，**不含第二份 ratio 计算**。
 */
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { estimateBudgetView } from '../apps/worker-ant-desktop/src/main/core/estimate-budget-view.js';
import { resolveTaskBudget } from '../apps/worker-ant-desktop/src/main/core/exec-budget.js';
import type { TaskArchetype } from '../apps/worker-ant-desktop/src/main/core/task-archetype.js';

let pass = 0;
let fail = 0;
function ok(cond: boolean, label: string, detail?: string): void {
  if (cond) {
    pass += 1;
    console.log(`  ok ${label}${detail ? ` — ${detail}` : ''}`);
  } else {
    fail += 1;
    console.error(`  FAIL ${label}${detail ? ` — ${detail}` : ''}`);
  }
}
function eq(actual: unknown, expect: unknown, label: string): void {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expect);
  ok(a === e, label, `${a} vs ${e}`);
}

const root = path.join(__dirname, '..');
const read = (rel: string): string => fs.readFileSync(path.join(root, rel), 'utf-8');
const PURE_REL = 'apps/worker-ant-desktop/src/main/core/estimate-budget-view.ts';
const BUDGET_REL = 'apps/worker-ant-desktop/src/main/core/exec-budget.ts';
const SEAT_REL = 'apps/worker-ant-desktop/renderer/src/components/task/TaskBudgetSeat.tsx';

/** 17_4 台账 M-21 真数字：估算 40,076,316 tokens / 步数 287；预算 20,000,000 / max_steps 451。 */
const EST_TOKENS = 40_076_316;
const EST_STEPS = 287;
const BUD_TOKENS = 20_000_000;
const MAX_STEPS = 451;

// ── T0 纯函数同尺（验收判据 1） ──────────────────────────────────────────
function groupT0(): void {
  console.log('\n=== T0 纯函数同尺：40,076,316/20,000,000 ⇒ over_budget · 3,000,000/20,000,000 ⇒ ok · 缺估算 ⇒ unknown ===');
  const over = estimateBudgetView({
    estimateTokens: EST_TOKENS,
    estimateSteps: EST_STEPS,
    budgetMaxTokens: BUD_TOKENS,
    maxSteps: MAX_STEPS,
  });
  eq(over.level, 'over_budget', 'T0-1 40,076,316 / 20,000,000 ⇒ level=over_budget');
  ok(typeof over.ratio === 'number' && Math.abs(over.ratio - EST_TOKENS / BUD_TOKENS) < 1e-9,
    'T0-2 ratio = 估算/预算（与 40,076,316/20,000,000 同值）', `${over.ratio}`);
  ok(over.line.includes('40,076,316'), 'T0-3 over_budget 的 line 含估算数 40,076,316', over.line);
  ok(over.line.includes('20,000,000'), 'T0-4 over_budget 的 line 含预算数 20,000,000', over.line);
  ok(over.line.includes('超预算'), 'T0-5 over_budget 的 line 含「超预算」', over.line);

  const fine = estimateBudgetView({
    estimateTokens: 3_000_000,
    estimateSteps: 100,
    budgetMaxTokens: BUD_TOKENS,
    maxSteps: MAX_STEPS,
  });
  eq(fine.level, 'ok', 'T0-6 3,000,000 / 20,000,000 ⇒ level=ok');
  const fineT = estimateBudgetView({ estimateTokens: 3_000_000, budgetMaxTokens: BUD_TOKENS });
  ok(Math.abs((fineT.ratio ?? -1) - 3_000_000 / BUD_TOKENS) < 1e-9, 'T0-7 3,000,000 / 20,000,000 的 ratio = 0.15', `${fineT.ratio}`);
  ok(fine.line.includes('3,000,000') && fine.line.includes('20,000,000'), 'T0-8 ok 的 line 同时含估算数与预算数', fine.line);
  ok(!fine.line.includes('超预算'), 'T0-9 ok 的 line 不说「超预算」（如实说在预算内）', fine.line);

  const unknown = estimateBudgetView({ budgetMaxTokens: BUD_TOKENS, maxSteps: MAX_STEPS });
  eq(unknown.level, 'unknown', 'T0-10 缺估算 ⇒ level=unknown');
  eq(unknown.ratio, null, 'T0-11 缺估算 ⇒ ratio=null（不编倍数）');
  ok(!/\d/.test(unknown.line), 'T0-12 缺估算的 line 一个数字都不编（不显示 0）', unknown.line);
  ok(unknown.line.includes('未采集') || unknown.line.includes('无法'), 'T0-13 缺估算的 line 如实说未采集/无法比对', unknown.line);
  eq(estimateBudgetView({ estimateTokens: null, estimateSteps: null, budgetMaxTokens: BUD_TOKENS }).level, 'unknown',
    'T0-14 显式 null 估算 ⇒ unknown');
  eq(estimateBudgetView().level, 'unknown', 'T0-15 空输入 ⇒ unknown');
}

// ── T1 边界 ─────────────────────────────────────────────────────────────
function groupT1(): void {
  console.log('\n=== T1 边界：步数同尺 · 缺上限不编倍数 · 非正数当缺 · 确定性 ===');
  // 步数超上限 ⇒ 同判 over_budget（步数与 Token 同一把尺）。
  const stepOver = estimateBudgetView({ estimateTokens: 3_000_000, estimateSteps: 600, budgetMaxTokens: BUD_TOKENS, maxSteps: MAX_STEPS });
  eq(stepOver.level, 'over_budget', 'T1-1 Token 在预算内但步数 600 > 451 ⇒ over_budget');
  ok(stepOver.line.includes('超预算') && stepOver.line.includes('451'), 'T1-2 步数超上限的 line 含「超预算」与步数上限', stepOver.line);

  // 两把尺都在预算内 ⇒ ok；ratio 取两把中较大者。
  const both = estimateBudgetView({ estimateTokens: 3_000_000, estimateSteps: 400, budgetMaxTokens: BUD_TOKENS, maxSteps: MAX_STEPS });
  eq(both.level, 'ok', 'T1-3 两把都未超 ⇒ ok');
  ok(Math.abs((both.ratio ?? -1) - Math.max(3_000_000 / BUD_TOKENS, 400 / MAX_STEPS)) < 1e-9,
    'T1-4 ratio = max(Token ratio, 步数 ratio)', `${both.ratio}`);

  // 只有估算、没有上限 ⇒ 无法比对（unknown），但如实保留估算真数、不编倍数。
  const noBudget = estimateBudgetView({ estimateTokens: 3_000_000, budgetMaxTokens: null, maxSteps: null });
  eq(noBudget.level, 'unknown', 'T1-5 有估算但两把上限都无 ⇒ unknown（无法比对）');
  eq(noBudget.ratio, null, 'T1-6 无上限 ⇒ ratio=null（不编倍数）');
  ok(noBudget.line.includes('3,000,000') && noBudget.line.includes('未设'), 'T1-7 无上限的 line 保留估算真数并说「未设」', noBudget.line);

  // 估算为 0 / 负数 / NaN / '' ⇒ 一律视作缺（不把 0 当估算）。
  eq(estimateBudgetView({ estimateTokens: 0, budgetMaxTokens: BUD_TOKENS }).level, 'unknown', 'T1-8 estimateTokens=0 ⇒ 当缺（unknown）');
  eq(estimateBudgetView({ estimateTokens: -1, budgetMaxTokens: BUD_TOKENS }).level, 'unknown', 'T1-9 estimateTokens=-1 ⇒ 当缺');
  eq(estimateBudgetView({ estimateTokens: Number.NaN, budgetMaxTokens: BUD_TOKENS }).level, 'unknown', 'T1-10 estimateTokens=NaN ⇒ 当缺');

  // 确定性：同输入两次逐字节相同。
  const a = estimateBudgetView({ estimateTokens: EST_TOKENS, estimateSteps: EST_STEPS, budgetMaxTokens: BUD_TOKENS, maxSteps: MAX_STEPS });
  const b = estimateBudgetView({ estimateTokens: EST_TOKENS, estimateSteps: EST_STEPS, budgetMaxTokens: BUD_TOKENS, maxSteps: MAX_STEPS });
  eq(JSON.stringify(a), JSON.stringify(b), 'T1-11 同输入两次输出逐字节相同（确定性）');
}

// ── T2 零依赖零 IO 静态钉 ───────────────────────────────────────────────
function groupT2(): void {
  console.log('\n=== T2 零依赖零 IO：无 import / require / fs / process / Date ===');
  const src = read(PURE_REL);
  ok(!/^import\s/m.test(src), 'T2-1 无 import 语句（零依赖）');
  ok(!/\brequire\s*\(/.test(src), 'T2-2 无 require（零依赖）');
  ok(!/node:fs|from ['"]fs['"]|\bfs\./.test(src), 'T2-3 不碰 fs（零 IO）');
  ok(!/\bprocess\./.test(src), 'T2-4 不碰 process（零 IO）');
  ok(!/Date\.now|new Date\b/.test(src), 'T2-5 不取当前时间（纯函数确定性）');
  ok(!/db\.|prepare\(|INSERT |SELECT /.test(src), 'T2-6 不碰数据库（零 IO）');
  ok(/export function estimateBudgetView\(/.test(src), 'T2-7 唯一出口 estimateBudgetView 已 export');
}

// ── 真 DB 夹具（node:sqlite 内存库，只建 resolveTaskBudget 用到的两张表） ──
type BudgetDb = Parameters<typeof resolveTaskBudget>[0]['db'];

interface Fixture {
  db: BudgetDb;
  raw: DatabaseSync;
  addTask: (id: string, ctx: Record<string, unknown>) => void;
  /** 系统会话里「超预算」旁注的条数（只数本里程碑写的那种文案）。 */
  overBudgetNotices: (taskId: string) => number;
  messages: (taskId: string) => string[];
}

function makeFixture(): Fixture {
  const raw = new DatabaseSync(':memory:');
  raw.exec('CREATE TABLE wa_tasks (id TEXT PRIMARY KEY, context_json TEXT)');
  raw.exec('CREATE TABLE wa_task_conversations (id TEXT PRIMARY KEY, task_id TEXT, role TEXT, content TEXT, token_count INTEGER, created_at TEXT)');
  return {
    raw,
    db: raw as unknown as BudgetDb,
    addTask(id, ctx) {
      raw.prepare('INSERT INTO wa_tasks (id, context_json) VALUES (?, ?)').run(id, JSON.stringify(ctx));
    },
    overBudgetNotices(taskId) {
      const r = raw.prepare("SELECT COUNT(*) AS n FROM wa_task_conversations WHERE task_id = ? AND role = 'system' AND content LIKE '%开工估算%'").get(taskId) as { n: number };
      return Number(r?.n ?? 0);
    },
    messages(taskId) {
      const rows = raw.prepare("SELECT content FROM wa_task_conversations WHERE task_id = ? AND role = 'system' ORDER BY rowid").all(taskId) as Array<{ content: string }>;
      return rows.map((x) => x.content);
    },
  };
}

function resolveOf(db: BudgetDb, taskId: string): ReturnType<typeof resolveTaskBudget> {
  return resolveTaskBudget({
    db,
    taskId,
    projectBudget: {},
    modeBudget: { tokens: 1_000_000 },
    archetype: 'code' as TaskArchetype,
    inputPricePer1k: 0.001,
    outputPricePer1k: 0.002,
  });
}

// ── T3 超预算不改预算（验收判据 2 上半） ───────────────────────────────
function groupT3(): void {
  console.log('\n=== T3 超预算不改预算：同输入两侧四字段同值 · maxTokens 保持 20,000,000 ===');
  const fx = makeFixture();
  const baseCtx = { max_tokens_per_task: BUD_TOKENS, max_steps: MAX_STEPS };
  fx.addTask('task-over', { ...baseCtx, task_estimate: { tokens: EST_TOKENS, steps: EST_STEPS } });
  fx.addTask('task-same-no-est', { ...baseCtx });
  fx.addTask('task-ok', { ...baseCtx, task_estimate: { tokens: 3_000_000, steps: 100 } });
  fx.addTask('task-none', { ...baseCtx });

  const r1 = resolveOf(fx.db, 'task-over');
  const r2 = resolveOf(fx.db, 'task-over');
  const rNoEst = resolveOf(fx.db, 'task-same-no-est');

  eq(r1, { maxTokens: BUD_TOKENS, maxCost: 0, costSrc: 'none', costGateActive: false },
    'T3-1 超预算任务的 resolveTaskBudget 返回原样（maxTokens 未被加预算）');
  eq(r1, r2, 'T3-2 同一输入两次调用返回同值（同输入同输出）');
  eq(r1, rNoEst, 'T3-3 有无 task_estimate 两侧四字段（maxTokens/maxCost/costSrc/costGateActive）同值');
  eq(resolveOf(fx.db, 'task-ok'), r1, 'T3-4 ok 估算任务返回同值');
  eq(resolveOf(fx.db, 'task-none'), r1, 'T3-5 无估算任务返回同值');
  ok(r1.maxTokens === BUD_TOKENS, 'T3-6 maxTokens 仍是 20,000,000（不擅自加预算）', `${r1.maxTokens}`);
}

// ── T4 如实告知计数 0 → 1（验收判据 2 下半） ───────────────────────────
function groupT4(): void {
  console.log('\n=== T4 如实告知：超预算提示计数 0→1 · 重复调用不重复写 · ok/缺估算不写 ===');
  const fx = makeFixture();
  const baseCtx = { max_tokens_per_task: BUD_TOKENS, max_steps: MAX_STEPS };
  fx.addTask('task-over', { ...baseCtx, task_estimate: { tokens: EST_TOKENS, steps: EST_STEPS } });
  fx.addTask('task-ok', { ...baseCtx, task_estimate: { tokens: 3_000_000, steps: 100 } });
  fx.addTask('task-none', { ...baseCtx });
  fx.addTask('task-step-over', { max_tokens_per_task: BUD_TOKENS, max_steps: 100, task_estimate: { tokens: 3_000_000, steps: EST_STEPS } });

  // 超预算：0 → 1（正面断言）。
  const before = fx.overBudgetNotices('task-over');
  eq(before, 0, 'T4-1 调用前：超预算提示计数 = 0');
  resolveOf(fx.db, 'task-over');
  const after1 = fx.overBudgetNotices('task-over');
  eq(after1, 1, 'T4-2 调用后：超预算提示计数 0 → 1（如实说出一条）');
  const msgs = fx.messages('task-over').filter((m) => m.includes('开工估算'));
  ok(msgs.length === 1, 'T4-3 恰好一条开工估算旁注', `${msgs.length}`);
  const msg = msgs[0] ?? '';
  ok(msg.includes('[预算提示]'), 'T4-4 文案带 [预算提示] 前缀', msg);
  ok(msg.includes('40,076,316'), 'T4-5 文案含估算数 40,076,316', msg);
  ok(msg.includes('20,000,000'), 'T4-6 文案含预算数 20,000,000', msg);
  ok(msg.includes('超预算'), 'T4-7 文案含「超预算」', msg);
  ok(msg.includes('预算不变'), 'T4-8 文案说明「预算不变」（不擅自加预算）', msg);

  // 同任务重复调用不重复写。
  resolveOf(fx.db, 'task-over');
  resolveOf(fx.db, 'task-over');
  eq(fx.overBudgetNotices('task-over'), 1, 'T4-9 同任务重复调用 3 次后计数仍 = 1（同任务同文案只写一次）');

  // ok / 缺估算：一律不写。
  resolveOf(fx.db, 'task-ok');
  resolveOf(fx.db, 'task-ok');
  eq(fx.overBudgetNotices('task-ok'), 0, 'T4-10 估算在预算内（3,000,000/20,000,000）⇒ 不写超预算提示');
  resolveOf(fx.db, 'task-none');
  eq(fx.overBudgetNotices('task-none'), 0, 'T4-11 缺估算 ⇒ 不写超预算提示（也不编数）');

  // 步数超上限同判 over_budget（同尺）⇒ 也如实写一条。
  resolveOf(fx.db, 'task-step-over');
  eq(fx.overBudgetNotices('task-step-over'), 1, 'T4-12 步数估算 287 > 上限 100 ⇒ 同样如实写一条超预算提示');
  const stepMsg = fx.messages('task-step-over').filter((m) => m.includes('开工估算'))[0] ?? '';
  ok(stepMsg.includes('100') && stepMsg.includes('超预算'), 'T4-13 步数超上限文案含步数上限 100 与「超预算」', stepMsg);
}

// ── T5 旁注落点静态钉 ───────────────────────────────────────────────────
function groupT5(): void {
  console.log('\n=== T5 旁注落点：exec-budget 调 estimateBudgetView + logger.warn(level 40) ===');
  const src = read(BUDGET_REL);
  ok(/import\s*\{\s*estimateBudgetView\s*\}\s*from\s*['"]\.\/estimate-budget-view\.js['"]/.test(src),
    'T5-1 exec-budget.ts 从 ./estimate-budget-view.js 引入 estimateBudgetView');
  ok(/import\s*\{\s*createLogger\s*\}\s*from\s*['"]\.\/logger\.js['"]/.test(src), 'T5-2 exec-budget.ts 从 ./logger.js 引入 createLogger');
  ok(/const logger = createLogger\('exec-budget'\)/.test(src), 'T5-3 exec-budget 自建 logger（module=exec-budget）');
  ok(/estimateBudgetView\(\{/.test(src), 'T5-4 resolveTaskBudget 内调 estimateBudgetView（同一把尺）');
  ok(/logger\.warn\(/.test(src), 'T5-5 over_budget 支路有 logger.warn 一条（level 40）');
  ok(/if\s*\(estView\.level === 'over_budget'\)/.test(src), 'T5-6 仅 over_budget 才写提示（ok/unknown 不写）');
  ok(/预算不变，调整请走任务\/项目预算设置/.test(src), 'T5-7 系统提示文案含「预算不变，调整请走任务/项目预算设置」');
  ok(/role = 'system' AND content = \?/.test(src), 'T5-8 写前按（task_id, role=system, content）查重（同任务同文案只写一次）');
  ok(!/maxTokens\s*=/.test(src.slice(src.indexOf('estimateBudgetView('))),
    'T5-9 旁注之后不再改写 maxTokens（不改预算返回）');
}

// ── T6 同源一尺（验收判据 3） ───────────────────────────────────────────
function groupT6(): void {
  console.log('\n=== T6 同源一尺：TaskBudgetSeat 引入并调用 estimateBudgetView · 无第二份 ratio 计算 ===');
  const src = read(SEAT_REL);
  ok(/import\s*\{\s*estimateBudgetView\s*\}\s*from\s*['"]\.\.\/\.\.\/\.\.\/\.\.\/src\/main\/core\/estimate-budget-view\.js['"]/.test(src),
    'T6-1 TaskBudgetSeat.tsx 从 core/estimate-budget-view.js 引入 estimateBudgetView');
  ok(/estimateBudgetView\(\{/.test(src), 'T6-2 TaskBudgetSeat.tsx 调用 estimateBudgetView({...})');
  ok(/estimateTokens:\s*execView\.estimateTokens/.test(src), 'T6-3 估算 Token 取 execView.estimateTokens（同一份真源）');
  ok(/estimateSteps:\s*execView\.estimateSteps/.test(src), 'T6-4 估算步数取 execView.estimateSteps（同一份真源）');
  ok(/budgetMaxTokens:\s*view\.effectiveTokenLimit/.test(src), 'T6-5 预算上限取 view.effectiveTokenLimit（同一份真源）');
  ok(/maxSteps:\s*execView\.maxSteps/.test(src), 'T6-6 步数上限取 execView.maxSteps（经 exec-metrics 单读点，zx_20261218_2 B3）');
  ok(/estBudget\.line/.test(src), 'T6-7 渲染同源纯函数给出的 line（一尺出文案）');
  ok(/data-first-screen-badge="estimate-budget"/.test(src), 'T6-8 该行带首屏标记 estimate-budget');

  // 不含第二份 ratio 计算：组件内不得自算估算/上限或 估算/预算 的比值。
  ok(!/(execView\.estimateTokens|execView\.estimateSteps)\s*\//.test(src), 'T6-9 组件内无 estimateTokens/estimateSteps 的除法');
  ok(!/\/\s*view\.effectiveTokenLimit/.test(src), 'T6-10 组件内无 / effectiveTokenLimit 的除法');
  ok(!/\/\s*(ctx\.max_steps|Number\(ctx\.max_steps\))/.test(src), 'T6-11 组件内无 / max_steps 的除法');
  ok(!/(estimateTokens|estimateSteps)\s*\/\s*(budgetMaxTokens|maxSteps|effective)/.test(src), 'T6-12 组件内无第二份「估算/上限」ratio 计算');
  ok(!/const\s+\w*[Rr]atio\w*\s*=\s*[^;\n]*estimate/i.test(src), 'T6-13 组件内无 ratio 变量由 estimate 现算');
}

function main(): void {
  console.log('\n########## zx_20261218_1 S3 · 估算-预算-步数同尺：估算超预算要如实说 ##########');
  groupT0();
  groupT1();
  groupT2();
  groupT3();
  groupT4();
  groupT5();
  groupT6();
}

main();
console.log(`\n[rr_zx_20261218_1_s3] ${pass} passed, ${fail} failed\n`);
process.exit(fail === 0 ? 0 : 1);
