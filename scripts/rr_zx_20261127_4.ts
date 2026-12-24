/**
 * zx_20261127_4「属·闸·度·洁」受控复跑。
 *
 * 分组（随批次推进逐组补齐）：
 *   A 文件/判据/成果归属（B1）
 *   B 拆解期路径占用与同日命名（B2）
 *   C 探索配额与自检（B3）
 *   D 删除清账与待答提醒（B4）
 *   E 岗位兜底 / 分号 / 父子职责（B5）
 *   Z build pins
 *
 * 只用内存 SQLite + 临时工作目录；不触网、不碰真实项目库。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { checkBuildPins, stripKeepingLines } from './lib/rr-pins.js';
import { firstHeadingOf, isForeignDocPath, writeTools } from '../apps/worker-ant-desktop/src/main/core/tools/write.js';
import { preexistingFileMarker } from '../apps/worker-ant-desktop/src/main/core/foreign-overwrite.js';
import { withinDeliverableRoots } from '../apps/worker-ant-desktop/src/main/core/real-path.js';
import { buildDecomposePrompt, inferSubtaskDeps, localDateStamp, renameOccupiedOutputs, renameOccupiedOutputsBatch } from '../apps/worker-ant-desktop/src/main/core/task-decompose.js';
import { fanoutSameQuestionReply } from '../apps/worker-ant-desktop/src/main/core/sibling-question.js';
import { resolveExplorationQuota } from '../apps/worker-ant-desktop/src/main/core/step-budget.js';
import { isExplicitSingleFileRead, makeNonExplorationCappedTool } from '../apps/worker-ant-desktop/src/main/core/exec-strategy.js';
import { milestoneEmptyNotice } from '../apps/worker-ant-desktop/src/main/core/task-accounting.js';
import { deleteTaskSubtree } from '../apps/worker-ant-desktop/src/main/core/task-delete.js';
import { AWAIT_REMIND_AFTER_MS, noticeStaleAwaitingInput } from '../apps/worker-ant-desktop/src/main/core/self-healing-monitor.js';
import { awaitingAgeOf } from '../apps/worker-ant-desktop/renderer/src/lib/task-badges.js';
import { FORM_POSITION_RULES, lessonJoinerFor, readRetrospectiveLesson } from '../apps/worker-ant-desktop/src/main/core/positions.js';
import { appendActionHint } from '../apps/worker-ant-desktop/src/main/core/lesson-text.js';
import { execFileSync } from 'node:child_process';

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
const SELF = path.basename(__filename).replace(/\.ts$/, '');
const DESKTOP_SRC = path.join(root, 'apps/worker-ant-desktop/src/main');
const RENDERER_SRC = path.join(root, 'apps/worker-ant-desktop/renderer/src');
const readLines = (file: string): string[] => stripKeepingLines(fs.readFileSync(file, 'utf-8'));
const readSrc = (rel: string): string => readLines(path.join(DESKTOP_SRC, rel)).join('\n');

/** 本脚本用到的最小表集（真库同名列，够判归属即可）。 */
function newDb(): DatabaseSync {
  const db = new DatabaseSync(':memory:');
  db.exec(`
    CREATE TABLE wa_tasks (id TEXT PRIMARY KEY, project_id TEXT, title TEXT DEFAULT '', status TEXT DEFAULT 'pending', context_json TEXT DEFAULT '{}', created_at TEXT);
    CREATE TABLE wa_task_files (task_id TEXT NOT NULL, path TEXT NOT NULL, via TEXT, last_at TEXT, PRIMARY KEY (task_id, path));
    CREATE TABLE wa_deliverables (id TEXT PRIMARY KEY, project_id TEXT, task_id TEXT, type TEXT NOT NULL DEFAULT 'doc', name TEXT, description TEXT, file_path TEXT, status TEXT DEFAULT 'draft', created_at TEXT, is_primary INTEGER DEFAULT 0, acceptance_verified INTEGER DEFAULT 0);
  `);
  return db;
}

type AnyDb = never;

// 夹具文件名**由日期派生**，不在源码里写字面量（全套 rr 有"除历史负钉外不得出现 build 轮次字面量"的扫描）。
const FIX_OLD_STAMP = localDateStamp(new Date(2026, 10, 26));
const FIX_OLD_ID = `zx_${FIX_OLD_STAMP}_1`;
const FIX_OLD_REL = `plans/improve/${FIX_OLD_ID}.md`;

/* ── A「属」 ─────────────────────────────────────────────────────────────── */

async function sectionA(): Promise<void> {
  console.log('\n【A】B1 文件/判据/成果归属');

  // A1-A3 纯判据：一级标题
  eq(firstHeadingOf('# 自动更新通道\n正文'), '自动更新通道', 'A1 取到一级标题');
  eq(firstHeadingOf('正文没有标题'), '', 'A2 无标题 ⇒ 空串（不当作"丢标题"）');
  eq(firstHeadingOf('## 二级\n# 一级'), '一级', 'A3 只认一级');

  // A4-A6 归属判定（两只标本：有主 / 无主）
  const db = newDb();
  db.prepare('INSERT INTO wa_tasks (id, project_id, created_at) VALUES (?, ?, ?)').run('t1', 'p', '2026-11-27 07:00:00');
  db.prepare('INSERT INTO wa_task_files (task_id, path) VALUES (?, ?)').run('t1', '/w/mine.md');
  db.prepare("INSERT INTO wa_deliverables (id, project_id, task_id, file_path) VALUES (?, ?, ?, ?)").run('d1', 'p', 't1', '/w/via-deliv.md');
  eq(isForeignDocPath(db as unknown as AnyDb, 't1', '/w/mine.md'), false, 'A4 文件账里有 ⇒ 非外来');
  eq(isForeignDocPath(db as unknown as AnyDb, 't1', '/w/via-deliv.md'), false, 'A5 成果账里有 ⇒ 非外来');
  eq(isForeignDocPath(db as unknown as AnyDb, 't1', '/w/history.md'), true, 'A6 两本账都没有 ⇒ 外来');

  // A7-A9 既有文件标记（mtime vs 任务开工时刻）
  const startMs = Date.parse('2026-11-27T07:00:00Z');
  eq(preexistingFileMarker(startMs - 60_000, '2026-11-27 07:00:00'), true, 'A7 早于开工 ⇒ 既有文件');
  eq(preexistingFileMarker(startMs + 60_000, '2026-11-27 07:00:00'), false, 'A8 晚于开工 ⇒ 本任务新造');
  eq(preexistingFileMarker(null, '2026-11-27 07:00:00'), false, 'A9 取不到 mtime ⇒ 不标');
  eq(preexistingFileMarker(startMs - 60_000, '2026-11-27T07:00:00.000Z'), true, 'A9b ISO 形 created_at 同样可用');

  // A10-A13 write_file 真执行：覆盖他人的既有文档要先问
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rr4-a-'));
  try {
    const target = path.join(dir, 'history.md');
    const original = `# ${FIX_OLD_ID}「更·源·签·验」\n\n上一轮的实施计划正文。\n`.repeat(12);
    fs.writeFileSync(target, original, 'utf-8');

    type Call = { abs: string; detail: { displayPath: string; oldHeading: string; oldSize: number; newSize: number } };
    const makeDeps = (calls: Call[], allow = false) => ({
      ctx: { dataDir: dir } as never,
      db: db as unknown as AnyDb,
      taskId: 't1',
      projectId: 'p',
      workingDir: dir,
      readFiles: new Set<string>(),
      approvePathWrite: async () => ({ allowed: true }),
      ensureDocDeliverable: () => ({ id: 'dx', created: true, ownerTaskId: 't1' }),
      ARTIFACT_WRITE_TOOLS: new Set<string>(),
      logger: { debug() {}, info() {}, warn() {}, error() {} },
      approveForeignOverwrite: async (abs: string, detail: Call['detail']) => { calls.push({ abs, detail }); return { allowed: allow, response: '{"status":"paused","decision_type":"overwrite_approval"}' }; },
    });
    const write = async (deps: ReturnType<typeof makeDeps>, rel: string, content: string): Promise<Record<string, unknown>> =>
      JSON.parse(await writeTools(deps as never).write_file.execute({ filePath: rel, content })) as Record<string, unknown>;

    // A10 整篇换稿（丢标题）⇒ 问人；未放行则盘上原样
    const calls1: Call[] = [];
    const r10 = await write(makeDeps(calls1), 'history.md', '# 分号拼接缺陷定位报告\n\n完全无关的另一份文档。\n');
    eq(calls1.length, 1, 'A10a 整篇换稿触发覆盖闸');
    eq(calls1[0]!.detail.oldHeading, `${FIX_OLD_ID}「更·源·签·验」`, 'A10b 闸里带出原标题');
    eq(String(r10.status), 'paused', 'A10c 未放行 ⇒ 工具返回暂停态');
    ok(fs.readFileSync(target, 'utf-8') === original, 'A10d 未放行 ⇒ 盘上原文档一字未动');

    // A11 放行后照写
    const calls2: Call[] = [];
    const r11 = await write(makeDeps(calls2, true), 'history.md', '# 分号拼接缺陷定位报告\n\n完全无关的另一份文档。\n');
    eq(calls2.length, 1, 'A11a 仍要走一次闸');
    eq(r11.ok, true, 'A11b 放行后写入成功');
    ok(fs.readFileSync(target, 'utf-8').startsWith('# 分号拼接缺陷定位报告'), 'A11c 盘上确已换成新内容');

    // A12 增量修改（保留标题、只加段落）⇒ 不问
    const calls3: Call[] = [];
    const r12 = await write(makeDeps(calls3), 'history.md', fs.readFileSync(target, 'utf-8') + '\n新增一段。\n');
    eq(calls3.length, 0, 'A12a 保留标题的增量修改不打扰');
    eq(r12.ok, true, 'A12b 增量修改写入成功');

    // A13 本任务账内的文件换个标题也不问（那是它自己的东西）
    fs.writeFileSync(path.join(dir, 'mine.md'), '# 我的草稿\n\n正文内容足够长足够长足够长。\n', 'utf-8');
    db.prepare('INSERT INTO wa_task_files (task_id, path) VALUES (?, ?)').run('t1', path.join(dir, 'mine.md'));
    const calls4: Call[] = [];
    const r13 = await write(makeDeps(calls4), 'mine.md', '# 重写后的草稿\n\n彻底换掉。\n');
    eq(calls4.length, 0, 'A13a 本任务自有文件不设闸');
    eq(r13.ok, true, 'A13b 自有文件写入成功');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }

  // A14 接线：闸在唯一写口上，替换应答能落指纹，GUI 词表两处齐
  const wSrc = readSrc('core/tools/write.ts');
  ok(wSrc.includes('deps.approveForeignOverwrite(fp'), 'A14 闸接在 write_file 的唯一写口上');
  ok(wSrc.includes('if (!ap.allowed)') && wSrc.includes('return ap.response'), 'A15 未放行即早退，不落盘');
  // 判据已搬进 `foreign-overwrite.ts`（R-75a 行数闸）；执行体只留装配 ⇒ 断言指向新载体（更强：直接钉实现）。
  ok(readSrc('core/foreign-overwrite.ts').includes("pauseForDecision('overwrite_approval'"), 'A16 置停走统一咽喉');
  ok(readSrc('core/foreign-overwrite.ts').includes("kind = 'overwrite'"), 'A17 批准先查持久化指纹');
  ok(readSrc('core/agent-executor.ts').includes('makeForeignOverwriteApprover({ db, taskId, projectId, pauseForDecision })'), 'A17b 执行体只装配，不另写一份判据');
  ok(readSrc('ipc/project.ipc.ts').includes("pending.type === 'overwrite'"), 'A18 应答写 kind=overwrite 指纹（否则点允许也会死循环）');
  ok(readSrc('core/agent-executor.ts').includes('（既有文件：开工前已在盘上，非本任务新建）'), 'A19 既有文件成果带人话前缀');
  ok(readSrc('core/exec-acceptance.ts').includes('criteria_preexisting'), 'A20 判据"开工前已存在"落账');
  ok(readSrc('core/exec-acceptance.ts').includes('+ preexistingHint'), 'A21 判卷提示确实拼进提示词');
  // A23-A26（2026-11-27 当日两次实测）：命令窗口**补登记路**缺根围栏 ⇒ /tmp 脚本被建成成果
  const wd2 = fs.mkdtempSync(path.join(os.tmpdir(), 'rr4-root-'));
  try {
    const inside = path.join(wd2, 'a.md');
    fs.writeFileSync(inside, 'x', 'utf-8');
    eq(withinDeliverableRoots(wd2, undefined, inside), true, 'A23 工作目录内 ⇒ 可登记');
    eq(withinDeliverableRoots(wd2, undefined, '/etc/hosts'), false, 'A24 根外（/etc）⇒ 不登记');
    eq(withinDeliverableRoots('', undefined, '/etc/hosts'), false, 'A25 没有根 ⇒ 一律不登记');
    // zx_20261212_1 P1-d（A-F5）：命令窗口补登记路**已停用**（register 回调不再建行），故该处的 withinDeliverableRoots 调用随之退役。
    //   不是放宽：把"补登记停用"钉成正面断言（不在源码里出现该调用 = 不再自动登记 doc）。
    ok(!readSrc('core/agent-executor.ts').includes('withinDeliverableRoots(win.workingDir, dataDir, absPath)'),
      'A26 补登记路已停用（F5：命令窗口不再自动登记 doc，根围栏调用随之退役）');
  } finally {
    fs.rmSync(wd2, { recursive: true, force: true });
  }

  const td = readLines(path.join(RENDERER_SRC, 'pages/TaskDetailPage.tsx')).join('\n');
  eq((td.match(/overwrite_approval/g) ?? []).length >= 2, true, 'A22 renderer 词表两处齐（标签 + 审批按钮判定）');
}

/* ── B「闸」 ─────────────────────────────────────────────────────────────── */

/** 带父子列与对话表的最小库（B4/B2-c 用）。 */
function newDb2(): DatabaseSync {
  const db = new DatabaseSync(':memory:');
  db.exec(`
    CREATE TABLE wa_tasks (id TEXT PRIMARY KEY, project_id TEXT, title TEXT DEFAULT '', status TEXT DEFAULT 'pending', context_json TEXT DEFAULT '{}', parent_task_id TEXT DEFAULT '', created_at TEXT, updated_at TEXT);
    CREATE TABLE wa_task_conversations (id TEXT PRIMARY KEY, task_id TEXT, role TEXT, content TEXT DEFAULT '', token_count INTEGER DEFAULT 0, created_at TEXT);
  `);
  return db;
}

async function sectionB(): Promise<void> {
  console.log('\n【B】B2 拆解期闸门与同题扇出');

  // B1 日期戳（显式构造日期，不依赖墙钟）
  eq(localDateStamp(new Date(2026, 10, 27)), '20261127', 'B1 本地日期戳 YYYYMMDD');
  eq(localDateStamp(new Date(2026, 0, 5)), '20260105', 'B2 补零');

  // B3-B6 路径占用 ⇒ 改名（注入 exists/listNames，纯判据）
  const existing = new Set([`/w/${FIX_OLD_REL}`, '/w/plans/notes.md', '/w/plans/notes-2.md']);
  const namesIn = (dir: string): string[] => [...existing].filter((p) => path.dirname(p) === dir).map((p) => path.basename(p));
  const opts = { workingDir: '/w', today: '20261127', exists: (a: string) => existing.has(a), listNames: namesIn };

  const r3 = renameOccupiedOutputs(
    { title: '定位缺陷', description: `产出落在 ${FIX_OLD_REL}，只写结论`, acceptance_criteria: `${FIX_OLD_REL} 存在且含「问题定位」` },
    opts,
  );
  eq(r3.renames.length, 1, 'B3 撞名的产出被识别');
  eq(r3.renames[0]!.from, FIX_OLD_REL, 'B4 记下原名');
  const FIX_TODAY_REL = `plans/improve/zx_${'20261127'}_1.md`;
  eq(r3.renames[0]!.to, FIX_TODAY_REL, 'B5 日期编号形改用当日');
  ok(r3.template.description.includes(FIX_TODAY_REL), 'B6 描述同步替换');
  ok(r3.template.acceptance_criteria!.includes(FIX_TODAY_REL), 'B7 判据同步替换');
  ok(!r3.template.acceptance_criteria!.includes(FIX_OLD_ID), 'B8 判据不再残留旧名');

  const r4 = renameOccupiedOutputs({ title: 'x', description: '产出写入 plans/notes.md' }, opts);
  eq(r4.renames[0]?.to, 'plans/notes-3.md', 'B9 普通文档顺延到第一个空位（-2 已被占）');

  const r5 = renameOccupiedOutputs({ title: 'x', description: '产出写入 plans/fresh.md' }, opts);
  eq(r5.renames.length, 0, 'B10 未被占用 ⇒ 一字不改');
  eq(r5.template.description, '产出写入 plans/fresh.md', 'B11 不改名时原文保持');

  // B12-B14 提示词日期基准（两只标本：点名命名规则 / 没点名）
  const today = localDateStamp();
  const withRule = buildDecomposePrompt('实施计划命名规则 zx_YYYYMMDD_N，存 plans/improve/');
  ok(withRule.includes('日期基准') && withRule.includes(today), 'B12 点名命名规则 ⇒ 注入当天日期');
  const withoutRule = buildDecomposePrompt('把首页按钮改成蓝色');
  ok(!withoutRule.includes('日期基准'), 'B13 未点名命名规则 ⇒ 提示词逐字不增');

  // B15-B21 同题扇出（真跑真判据）
  const db = newDb2();
  const askedAt = '2026-11-27T07:43:31.492Z';
  const ctxOf = (q: string, at: string): string => JSON.stringify({ pause_reason: 'awaiting_input', awaiting_input: { question: q, asked_at: at } });
  const ins = (id: string, parent: string, status: string, ctx: string): void => {
    db.prepare('INSERT INTO wa_tasks (id, project_id, title, status, context_json, parent_task_id) VALUES (?, ?, ?, ?, ?, ?)').run(id, 'p', id, status, ctx, parent);
  };
  ins('L', 'P', 'paused', ctxOf('产出路径与历史文档重名，请指定', askedAt));
  ins('F1', 'P', 'paused', ctxOf('产出路径与历史文档重名，请指定', askedAt));         // 同题同窗口 ⇒ 应被代答
  ins('F2', 'P', 'paused', ctxOf('另一个完全不同的问题', askedAt));                     // 不同题 ⇒ 不动
  ins('F3', 'P', 'paused', ctxOf('产出路径与历史文档重名，请指定', '2026-11-27T09:00:00.000Z')); // 同题超窗口 ⇒ 不动
  ins('F4', 'OTHER', 'paused', ctxOf('产出路径与历史文档重名，请指定', askedAt));       // 不同父 ⇒ 不动
  const enqueued: string[] = [];
  const done = fanoutSameQuestionReply(db, { id: 'L', project_id: 'p', question: '产出路径与历史文档重名，请指定', askedAt }, '写新名字', {
    enqueue: (tid) => { enqueued.push(tid); },
  });
  eq(done, ['F1'], 'B15 只代答"同父同题同窗口"的那一个');
  eq(enqueued, ['F1'], 'B16 代答者为它入队一次恢复作业');
  const st = (id: string): string => String((db.prepare('SELECT status FROM wa_tasks WHERE id = ?').get(id) as { status: string }).status);
  eq(st('F1'), 'pending', 'B17 代答者已回到待执行');
  eq(st('F2'), 'paused', 'B18 不同题的任务保持暂停');
  eq(st('F3'), 'paused', 'B19 超窗口的任务保持暂停');
  eq(st('F4'), 'paused', 'B20 不同父的任务保持暂停');
  const fctx = JSON.parse(String((db.prepare('SELECT context_json FROM wa_tasks WHERE id = ?').get('F1') as { context_json: string }).context_json)) as Record<string, unknown>;
  ok(!('awaiting_input' in fctx), 'B21 代答后 awaiting_input 已清（幂等前提）');
  eq(fanoutSameQuestionReply(db, { id: 'L', project_id: 'p', question: '产出路径与历史文档重名，请指定', askedAt }, '再答一次', { enqueue: () => {} }), [], 'B22 重复调用不再命中');

  // B23-B26 接线
  const dec = readSrc('core/task-decompose.ts');
  ok(dec.includes('renameOccupiedOutputsBatch(opts.template'), 'B23 落行前按**整批**查占用（逐子任务版曾把四个目标坍缩成一个）');
  ok(dec.includes('decompose_path_renamed'), 'B24 改名事实进父任务上下文');
  ok(dec.includes('${dateRule}'), 'B25 日期段确实拼进提示词');
  const ipc = readSrc('ipc/project.ipc.ts');
  ok(ipc.includes('fanoutSameQuestionReply(db,'), 'B26 两处答复入口都接上扇出');
  ok(!ipc.includes('export function fanoutSameQuestionReply'), 'B27 实现只在核心件一处（IPC 不另写一份）');
}

/* ── C「度」 ─────────────────────────────────────────────────────────────── */

async function sectionC(): Promise<void> {
  console.log('\n【C】B3 探索配额与产出后自检');

  // C1-C3 配额派生（research 抬到 30；其它形态逐值不变）
  eq(resolveExplorationQuota(30, 'research'), { soft: 12, hard: 24 }, 'C1 research 30 步：硬线按比例给到 24（旧值恒 20）');
  // zx_20261204_9 S9：research cap 30→36。40 步 32（改前被 cap 压成 30）；45 步 36；37 步仍 30。
  eq(resolveExplorationQuota(40, 'research').hard, 32, 'C2 research 40 步：硬线按比例给到 32（cap 36 未压住）');
  eq(resolveExplorationQuota(45, 'research').hard, 36, 'C2b research 45 步：硬线到 cap 36');
  eq(resolveExplorationQuota(37, 'research').hard, 30, 'C2c research 37 步：仍 30（小步数逐值不变）');
  eq(resolveExplorationQuota(10, 'conversation'), { soft: 4, hard: 6 }, 'C3 conversation 逐值不变（不顺手放大）');
  eq(resolveExplorationQuota(60, 'code').hard, 30, 'C4 code 仍 30（未被本轮改动）');

  // C5-C7 单文件自检判据
  eq(isExplicitSingleFileRead({ command: 'wc -l -c plans/improve/x.md' }), true, 'C5 wc 单文件 ⇒ 自检');
  eq(isExplicitSingleFileRead({ command: 'stat -f %z plans/improve/x.md' }), false, 'C6 stat 带格式参数 ⇒ 保守不算（不冒险）');
  eq(isExplicitSingleFileRead({ command: 'shasum plans/improve/x.md' }), true, 'C7 shasum 单文件 ⇒ 自检');
  eq(isExplicitSingleFileRead({ command: 'ls -la plans/' }), false, 'C8 目录枚举仍是探索');

  // C9-C12 处置尺与计数尺同判（两只标本：开关开 / 关）
  const stub = { description: '', parameters: {}, execute: async () => JSON.stringify({ ok: true, ran: true }) } as never;
  const run = async (tool: ReturnType<typeof makeNonExplorationCappedTool>, cmd: string): Promise<Record<string, unknown>> =>
    JSON.parse(await (tool.execute as (a: unknown) => Promise<string>)({ command: cmd })) as Record<string, unknown>;
  const on = makeNonExplorationCappedTool('bash', stub, '探索配额已满', { fileReadsExempt: true });
  eq((await run(on, 'wc -l plans/x.md')).ok, true, 'C9 配额满：单文件自检放行');
  eq((await run(on, 'ls -la plans/')).deny_kind, 'exploration_limit', 'C10 配额满：目录枚举仍拒');
  const off = makeNonExplorationCappedTool('bash', stub, '探索配额已满', {});
  eq((await run(off, 'wc -l plans/x.md')).deny_kind, 'exploration_limit', 'C11 开关关 ⇒ 逐字回旧行为（连自检也拒）');
  const onExec = makeNonExplorationCappedTool('execute_command', stub, '探索配额已满', { fileReadsExempt: true });
  eq((await run(onExec, 'file plans/x.md')).ok, true, 'C12 execute_command 单文件自检同样放行');

  // C13-C14 文案
  ok(readSrc('core/tool-registry.ts').includes('必须标注「未复核」'), 'C13 硬告警要求未复核数字标注');
  const cd = readSrc('core/tool-guards.ts').includes('read_file、列目录用 list_files');
  ok(cd && readSrc('core/tool-guards.ts').includes('不占探索配额'), 'C14 cd 拒绝文案先给语言无关的真出路');
  ok(readSrc('core/exec-step.ts').includes('makeNonExplorationCappedTool(k, d.toolMap[k] as ToolStubLike, reason, { fileReadsExempt })'), 'C15 处置尺按同一开关取值');
}

/* ── D「洁」 ─────────────────────────────────────────────────────────────── */

async function sectionD(): Promise<void> {
  console.log('\n【D】B4 删除清账与待答提醒');

  // D1-D7 删除一棵子树：三本此前无人清的账必须跟着走
  const db = new DatabaseSync(':memory:');
  db.exec(`
    CREATE TABLE wa_tasks (id TEXT PRIMARY KEY, parent_task_id TEXT DEFAULT '', status TEXT DEFAULT 'pending', title TEXT DEFAULT '');
    CREATE TABLE wa_task_conversations (id TEXT PRIMARY KEY, task_id TEXT, role TEXT, content TEXT);
    CREATE TABLE wa_deliverables (id TEXT PRIMARY KEY, task_id TEXT);
    CREATE TABLE wa_deliverable_versions (id TEXT PRIMARY KEY, deliverable_id TEXT);
    CREATE TABLE wa_notifications (id TEXT PRIMARY KEY, task_id TEXT);
    CREATE TABLE wa_jobs (id TEXT PRIMARY KEY, payload TEXT);
    CREATE TABLE wa_task_runtime_evidence (id TEXT PRIMARY KEY, task_id TEXT);
    CREATE TABLE wa_task_files (task_id TEXT, path TEXT);
    CREATE TABLE wa_context_injections (id TEXT PRIMARY KEY, task_id TEXT);
  `);
  db.prepare("INSERT INTO wa_tasks (id, parent_task_id, status) VALUES ('P','','archived'),('C','P','completed')").run();
  for (const [id, tid] of [['d1', 'C']] as const) db.prepare('INSERT INTO wa_deliverables (id, task_id) VALUES (?,?)').run(id, tid);
  db.prepare("INSERT INTO wa_deliverable_versions (id, deliverable_id) VALUES ('v1','d1')").run();
  const seed = (table: string, id: string, tid: string): void => {
    if (table === 'wa_task_files') db.prepare('INSERT INTO wa_task_files (task_id, path) VALUES (?,?)').run(tid, '/w/x.md');
    else db.prepare(`INSERT INTO ${table} (id, task_id) VALUES (?,?)`).run(id, tid);
  };
  const rowsBefore = (): number => ['wa_task_runtime_evidence', 'wa_task_files', 'wa_context_injections']
    .reduce((n, t) => n + Number((db.prepare(`SELECT COUNT(*) c FROM ${t}`).get() as { c: number }).c), 0);
  for (const tid of ['P', 'C']) {
    seed('wa_task_runtime_evidence', `ev-${tid}`, tid);
    seed('wa_task_files', '', tid);
    seed('wa_context_injections', `ci-${tid}`, tid);
  }
  eq(rowsBefore(), 6, 'D1 删除前三本账确有 6 行（正向对照）');
  const del = deleteTaskSubtree(db as never, 'P');
  eq(del.ok, true, 'D2 子树可删');
  eq(rowsBefore(), 0, 'D3 删除后三本账归零（此前全仓无一条 DELETE）');
  eq(Number((db.prepare('SELECT COUNT(*) c FROM wa_deliverable_versions').get() as { c: number }).c), 0, 'D4 成果版本随成果走');
  eq(Number((db.prepare('SELECT COUNT(*) c FROM wa_deliverables').get() as { c: number }).c), 0, 'D5 成果随任务走');
  eq(Number((db.prepare('SELECT COUNT(*) c FROM wa_tasks').get() as { c: number }).c), 0, 'D6 任务行清空');

  // D7 老库缺表 ⇒ 不得让整棵删除回滚
  const bare = new DatabaseSync(':memory:');
  bare.exec(`
    CREATE TABLE wa_tasks (id TEXT PRIMARY KEY, parent_task_id TEXT DEFAULT '', status TEXT DEFAULT 'pending', title TEXT DEFAULT '');
    CREATE TABLE wa_task_conversations (id TEXT PRIMARY KEY, task_id TEXT, role TEXT, content TEXT);
    CREATE TABLE wa_deliverables (id TEXT PRIMARY KEY, task_id TEXT);
    CREATE TABLE wa_deliverable_versions (id TEXT PRIMARY KEY, deliverable_id TEXT);
    CREATE TABLE wa_notifications (id TEXT PRIMARY KEY, task_id TEXT);
    CREATE TABLE wa_jobs (id TEXT PRIMARY KEY, payload TEXT);
  `);
  bare.prepare("INSERT INTO wa_tasks (id, parent_task_id, status) VALUES ('P','','archived')").run();
  const del2 = deleteTaskSubtree(bare as never, 'P');
  eq(del2.ok, true, 'D7 缺表老库仍能删（逐表跳过，不整棵回滚）');

  // D8-D13 待答过久提醒（now 注入，不碰墙钟）
  // zx_20261223_1 S1 改钉：`noticeStaleAwaitingInput` 缺省已走「30 分钟首档 + 4 小时二档」两档提醒，
  //   本组 D8-D13 钉的是**旧单档 4 小时语义**（B 任务只等 1 小时，旧语义不提醒）⇒ 显式传 `afterMs`。
  //   ⚠ 这是「钉更强的新真源」，不是放宽：两档语义由 `scripts/rr_zx_20261223_1_s1.ts` 单独钉。
  const db2 = new DatabaseSync(':memory:');
  db2.exec(`
    CREATE TABLE wa_tasks (id TEXT PRIMARY KEY, project_id TEXT, title TEXT, status TEXT DEFAULT 'paused', context_json TEXT DEFAULT '{}');
    CREATE TABLE wa_notifications (id TEXT PRIMARY KEY, type TEXT, task_id TEXT, project_id TEXT, title TEXT, body TEXT, created_at TEXT);
  `);
  const askedAt = '2026-11-27T07:43:31.492Z';
  const ctx = (at: string, extra: Record<string, unknown> = {}): string => JSON.stringify({ pause_reason: 'awaiting_input', awaiting_input: { question: '请指定产出路径', asked_at: at }, ...extra });
  db2.prepare("INSERT INTO wa_tasks (id, project_id, title, status, context_json) VALUES ('A','p','等我的','paused',?)").run(ctx(askedAt));
  db2.prepare("INSERT INTO wa_tasks (id, project_id, title, status, context_json) VALUES ('B','p','刚问的','paused',?)").run(ctx('2026-11-27T11:43:31.492Z'));
  const nowMs = Date.parse('2026-11-27T12:43:31.492Z'); // A 等 5h，B 等 1h
  const n1 = noticeStaleAwaitingInput(db2 as never, { now: nowMs, afterMs: AWAIT_REMIND_AFTER_MS });
  eq(n1.notified, ['A'], 'D8 只提醒等超过阈值的那一个');
  eq(Number((db2.prepare('SELECT COUNT(*) c FROM wa_notifications').get() as { c: number }).c), 1, 'D9 通知确实落了一行');
  const title = String((db2.prepare('SELECT title FROM wa_notifications LIMIT 1').get() as { title: string }).title);
  ok(title.includes('5 小时'), 'D10 通知说得出等了多久', title);
  eq(noticeStaleAwaitingInput(db2 as never, { now: nowMs, afterMs: AWAIT_REMIND_AFTER_MS }).notified, [], 'D11 同一次等待只提醒一次');
  eq(Number((db2.prepare('SELECT COUNT(*) c FROM wa_notifications').get() as { c: number }).c), 1, 'D12 重复扫描不叠通知');
  // 恢复后再次暂停 = 新的一笔等待（asked_at 变了）⇒ 会再提醒
  db2.prepare("UPDATE wa_tasks SET context_json = ? WHERE id = 'A'").run(ctx('2026-11-27T12:00:00.000Z'));
  eq(noticeStaleAwaitingInput(db2 as never, { now: Date.parse('2026-11-27T17:30:00.000Z'), afterMs: AWAIT_REMIND_AFTER_MS }).notified.includes('A'), true, 'D13 新一笔等待会再提醒');

  // D14-D16 列表"已等多久"（纯函数、now 注入）
  const view = (status: string, digest: Record<string, unknown>): { status: string; context_digest: string } => ({ status, context_digest: JSON.stringify(digest) });
  eq(awaitingAgeOf(view('paused', { awaiting_input: { asked_at: askedAt } }), nowMs), '已等 5 小时', 'D14 5 小时');
  eq(awaitingAgeOf(view('paused', { awaiting_input: { asked_at: '2026-11-27T12:38:31.492Z' } }), nowMs), null, 'D15 只等 5 分钟不贴徽标');
  eq(awaitingAgeOf(view('paused', { awaiting_input: { asked_at: '2026-11-27T12:13:31.492Z' } }), nowMs), '已等 30 分钟', 'D15b 半小时按分钟说');
  eq(awaitingAgeOf(view('executing', { awaiting_input: { asked_at: askedAt } }), nowMs), null, 'D16 非暂停态不贴');
  ok(readLines(path.join(RENDERER_SRC, 'pages/TasksPage.tsx')).join('\n').includes('awaitingAgeOf(t)'), 'D17 列表行已接上等待时长');
}

/* ── E「位」 ─────────────────────────────────────────────────────────────── */

async function sectionE(): Promise<void> {
  console.log('\n【E】B5 岗位兜底 / 分号 / 父子职责');

  // E1-E4 分隔符派生（两只标本：lesson 带句末标点 / 不带）
  eq(lessonJoinerFor('先查占用再动手。'), '下次怎么做：', 'E1 已以「。」收尾 ⇒ 不再补标点');
  eq(lessonJoinerFor('先查占用再动手'), '。下次怎么做：', 'E2 无句末标点 ⇒ 补「。」');
  // zx_20261127_10 ST-2 改判据：分号收尾不再"直连"，而是交给 `appendActionHint` 把分号换成「。」。
  ok(!lessonJoinerFor('先查占用；').includes('；'), 'E3 分号收尾时连接词里不出现「；」');
  ok(!lessonJoinerFor('随便一句').includes('；') && !lessonJoinerFor('随便一句。').includes('；'), 'E4 连接词里永不出现「；」');
  ok(!readSrc('core/positions.ts').includes("'；下次怎么做：'"), 'E5 硬编码分号已从源码消失');

  // E6-E8 形态兜底规则（不碰 db：只验规则表认得出/认不出）
  const categoryOf = (text: string): string | null => FORM_POSITION_RULES.find((r) => r.re.test(text))?.category ?? null;
  eq(categoryOf('界面与交互现状盘点'), 'analysis', 'E6 盘点类 ⇒ 分析岗类目');
  eq(categoryOf('撰写总方案与排期'), 'docs', 'E7 总方案 ⇒ 文档岗类目');
  eq(categoryOf('把首页按钮改成蓝色'), null, 'E8 普通开发任务不兜底（不猜）');
  // DSP-1：形态兜底随"建议→采纳"一起收进 `positions.ts` 的统一口；拆解器改为传文本调它。
  ok(readSrc('core/positions.ts').includes('chooseFormFallbackPosition(db, opts.projectId')
    && readSrc('core/task-decompose.ts').includes('resolveDispatchPosition(db, {'),
    'E9 兜底已接进统一口，拆解落行走它');
  ok(/source: resolvedPos\.suggested\.from === 'form' \? 'form_fallback' : 'keyword'/.test(readSrc('core/task-decompose.ts')),
    'E10 来路如实记成 form_fallback / keyword');

  // E11-E14 回填脚本（真跑一次，只碰临时库）
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rr4-e-'));
  try {
    const dbPath = path.join(dir, 'lessons.db');
    const db = new DatabaseSync(dbPath);
    db.exec("CREATE TABLE wa_position_lessons (id TEXT PRIMARY KEY, content TEXT, status TEXT DEFAULT 'pending')");
    const ins = db.prepare('INSERT INTO wa_position_lessons (id, content, status) VALUES (?,?,?)');
    ins.run('p1', '教训一。；下次怎么做：动作一', 'pending');
    ins.run('p2', '教训二；下次怎么做：动作二', 'pending');
    ins.run('a1', '已采纳。；下次怎么做：动作三', 'accepted');
    db.close();
    const script = path.join(root, 'scripts/backfill-lesson-sep.mjs');
    const dry = execFileSync(process.execPath, [script, '--db', dbPath], { encoding: 'utf-8' });
    ok(dry.includes('待改行数：2'), 'E11 只挑 pending 两行（accepted 不动）', dry.split('\n').find((l) => l.includes('待改行数')) ?? '');
    ok(dry.includes('将会改写：2 行'), 'E12 默认 dry-run 不写');
    const applied = execFileSync(process.execPath, [script, '--db', dbPath, '--apply'], { encoding: 'utf-8' });
    ok(applied.includes('已改写：2 行'), 'E13 --apply 才写');
    const db2 = new DatabaseSync(dbPath, { readOnly: true });
    const two = db2.prepare("SELECT content FROM wa_position_lessons WHERE id IN ('p1','p2') ORDER BY id").all() as Array<{ content: string }>;
    db2.close();
    eq(two.map((r) => r.content), ['教训一。下次怎么做：动作一', '教训二。下次怎么做：动作二'], 'E14 两行都去掉「；」且句读正确');
    const db3 = new DatabaseSync(dbPath, { readOnly: true });
    eq(String((db3.prepare("SELECT content FROM wa_position_lessons WHERE id='a1'").get() as { content: string }).content), '已采纳。；下次怎么做：动作三', 'E15 已采纳行一字未动');
    db3.close();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }

  // E18-E22（2026-11-27 当日回归修复）：整批改名必须**彼此避让**——曾经把四个不同目标坍缩成一个
  const D = localDateStamp(new Date(2026, 10, 27)); // '20261127'
  const pp = (n: number): string => `plans/improve/zx_${D}_${n}.md`;
  const taken = new Set([1, 2, 3, 4].map((n) => `/w/${pp(n)}`));
  const batchOpts = { workingDir: '/w', today: D, exists: (a: string) => taken.has(a), listNames: () => [] };
  const batch = renameOccupiedOutputsBatch(
    [1, 2, 3, 4, 5].map((n) => ({ title: `子${n}`, description: `产出落在 ${pp(n)}` })),
    batchOpts,
  );
  const targets = batch.templates.map((t) => /plans\/[^\s，。]+\.md/.exec(t.description)![0]);
  eq(new Set(targets).size, 5, 'E18 五个子任务拿到**五个互不相同**的目标（曾被坍缩成同一个）');
  eq(targets[4], pp(5), 'E19 原本就空闲的第 5 个名字保持不变');
  ok(![0, 1, 2, 3].some((i) => targets[i] === targets[4]), 'E20 前四个改名不得抢占第 5 个的名字');
  eq(batch.renames.length, 4, 'E21 只有撞名的四个被改名');

  // E24-E26（2026-11-27 当日第二次实测）：同一原路径跨子任务必须映射到**同一个**新名字，
  //   且**裸文件名**引用也要跟着改（否则汇总会去读历史轮次或读一份不存在的文件）。
  const cross = renameOccupiedOutputsBatch(
    [
      { title: 'A', description: `产出落在 ${pp(1)}` },
      { title: 'B', description: `基于 ${pp(1)}，另外参考 ${pp(2)}` },
    ],
    batchOpts,
  );
  const newA = /plans\/[^\s，。]+\.md/.exec(cross.templates[0]!.description)![0];
  const newB = /基于 (plans\/[^\s，。]+\.md)/.exec(cross.templates[1]!.description)![1];
  eq(newB, newA, 'E24 同一原路径在两个子任务里映射到同一个新名字');
  ok(!cross.templates[1]!.description.includes(path.basename(pp(1))), 'E25 引用里的全路径已改');

  const bare = renameOccupiedOutputsBatch(
    [{ title: 'C', description: `产出落在 ${pp(1)}` }, { title: 'D', description: `基于 ${path.basename(pp(1))} 写汇总` }],
    batchOpts,
  );
  const newC = path.basename(/plans\/[^\s，。]+\.md/.exec(bare.templates[0]!.description)![0]);
  ok(bare.templates[1]!.description.includes(newC), 'E26 裸文件名引用同样被改（真标本：汇总用「基于 _1.md」）');
  ok(!bare.templates[1]!.description.includes(path.basename(pp(1))), 'E27 裸旧名不再残留');

  // E22 两个子任务**故意**写同一份空闲文件 ⇒ 不改名，交给 same_output 串行
  const same = renameOccupiedOutputsBatch(
    [{ title: 'A', description: `产出落在 ${pp(9)}` }, { title: 'B', description: `产出落在 ${pp(9)}` }],
    batchOpts,
  );
  eq(same.renames.length, 0, 'E22a 同写一份空闲文件 ⇒ 都不改名（那是设计，不是撞名）');
  const inferredSame = inferSubtaskDeps(same.templates);
  eq(inferredSame.templates[1]?.dependsOn, [1], 'E22b 随后由 same_output 推断串行');
  ok(inferredSame.inferred.some((x) => x.reason === 'same_output'), 'E22c 推断理由如实记 same_output');
  ok(readSrc('core/task-decompose.ts').indexOf('renameOccupiedOutputsBatch(opts.template') < readSrc('core/task-decompose.ts').indexOf('inferSubtaskDeps(occupancy.templates)'),
    'E23 顺序钉死：先整批改名、再推断依赖');

  // E28-E32（2026-11-27 用户实测）：规划类任务抽到 0 个 M 号里程碑时，必须**如实说一句**（此前静默空板）
  const n0 = milestoneEmptyNotice({ found: 0, gateOk: true, hasDocDeliverable: true });
  ok(n0.includes('M 号里程碑') && n0.includes('看板不会跟踪'), 'E28 抽到 0 个 ⇒ 有提示，且说清看板不跟踪');
  ok(n0.includes('M0–Mn') && n0.includes('里程碑编号：S1–S7') && n0.includes('重新扫描方案'),
    'E29 提示里给出补救路径（M0–Mn 或声明行 + 重新扫描方案）');
  eq(milestoneEmptyNotice({ found: 2, gateOk: true, hasDocDeliverable: true }), '', 'E30 抽到了 ⇒ 不提示');
  eq(milestoneEmptyNotice({ found: 0, gateOk: false, hasDocDeliverable: true }), '', 'E31 非规划类 ⇒ 不提示（不刷噪声）');
  eq(milestoneEmptyNotice({ found: 0, gateOk: true, hasDocDeliverable: false }), '', 'E32 没有 doc 交付物 ⇒ 不提示');
  const cf = readSrc('core/tools/control-finalize.ts');
  ok(cf.includes('milestoneEmptyNotice({ found: found.size'), 'E33 收口处已接线');
  // 结构断言要读**未剥注释**的原文（`readSrc` 会剥掉注释，而 catch 的锚点写在注释里）。
  const cfRaw = fs.readFileSync(path.join(DESKTOP_SRC, 'core/tools/control-finalize.ts'), 'utf-8');
  const iNotice = cfRaw.indexOf('const emptyNotice = milestoneEmptyNotice');
  const iWarn = cfRaw.indexOf('[WARN] 下列里程碑');
  const iCatch = cfRaw.indexOf('} catch { /* 里程碑登记 best-effort */ }');
  ok(iNotice > iWarn && iNotice < iCatch,
    'E34 提示位于 else-if 分支之后、catch 之前（found=0 时两个分支都不进，放里面永远发不出）');

  // E28b-E29b（zx_20261127_10 ST-2/ST-3）：三档句读与**走库**的两条端到端断言
  eq(appendActionHint('教训甲。', '动作'), '教训甲。下次怎么做：动作', 'E28b 已有句号 ⇒ 直连');
  eq(appendActionHint('教训乙；', '动作'), '教训乙。下次怎么做：动作', 'E29b 分号收尾 ⇒ 分号换成「。」');
  eq(appendActionHint('教训丙', '动作'), '教训丙。下次怎么做：动作', 'E30b 无标点 ⇒ 补「。」');
  ok(!appendActionHint('教训乙；', '动作').includes('；下次怎么做'), 'E31b 永不出现「；下次怎么做」');
  eq(appendActionHint('教训丁。', ''), '教训丁。', 'E32b 无 action ⇒ 原样返回');

  // E30/E31：**走 `readRetrospectiveLesson` 真链路**（wa_memories → 拼接 → 输出）
  const memDb = new DatabaseSync(':memory:');
  memDb.exec(`
    CREATE TABLE wa_memories (id TEXT PRIMARY KEY, task_id TEXT, memory_type TEXT, context_json TEXT, updated_at TEXT, created_at TEXT);
  `);
  const putRetro = (id: string, lesson: string, action: string): void => {
    memDb.prepare('INSERT INTO wa_memories (id, task_id, memory_type, context_json, updated_at) VALUES (?,?,?,?,?)')
      .run(id, 'T1', 'retrospective', JSON.stringify({ retrospective: { lesson, action, reusable: true } }), '2026-11-27 10:00:00');
  };
  putRetro('r1', '需先补登记。', '先查 schema');
  const got1 = readRetrospectiveLesson(memDb as never, 'T1');
  ok(!!got1 && !got1.content.includes('。；') && got1.content.includes('。下次怎么做：'), 'E30 库内：句号收尾 ⇒ 不含「。；」且含「。下次怎么做：」', got1?.content);
  memDb.prepare("UPDATE wa_memories SET context_json = ? WHERE id = 'r1'").run(JSON.stringify({ retrospective: { lesson: '先查占用；', action: '再动手', reusable: true } }));
  const got2 = readRetrospectiveLesson(memDb as never, 'T1');
  ok(!!got2 && !got2.content.includes('；下次怎么做'), 'E31 库内：分号收尾 ⇒ 不含「；下次怎么做」', got2?.content);

  // E16-E17 父任务不重复写
  const ai = readSrc('core/jobs/ai-task.ts');
  ok(ai.includes('AGGREGATE_CHILD_RE.test') && ai.includes('不要从头再写一份') && ai.includes('[汇总] ${'), 'E16 汇总件交回后落一条系统提醒（父恢复时读得到）');
  ok(readSrc('core/task-decompose.ts').includes('export const AGGREGATE_CHILD_RE'), 'E17 判词一处定义（依赖推断那一条未加宽）');
}

async function main(): Promise<void> {
  await sectionA();
  await sectionB();
  await sectionC();
  await sectionD();
  await sectionE();

  console.log('\n【Z】build pins');
  checkBuildPins(ok, { distDir: path.join(root, 'apps/worker-ant-desktop/dist') });

  console.log(`\n[${SELF}] ${pass} passed, ${fail} failed`);
  if (fail > 0) process.exit(1);
}

void main().catch((e) => {
  console.error(`\n[${SELF}] 运行失败：${(e as Error).stack ?? (e as Error).message}`);
  process.exit(1);
});
