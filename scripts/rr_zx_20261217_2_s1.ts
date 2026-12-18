// zx_20261217_2 S1 受控回归：定时任务工具面——Agent 可建、可查、可停计划。
//
// 覆盖（全部直跑真实现，不 mock 业务逻辑；DB 用真 `initDatabase` 建出的 `wa_schedules` / `wa_tasks` / `wa_audit_events`）：
//   · G1 端到端：schedule_create → schedule_list 可见 → scanOnce 落 source='cron'、status='pending' 的 wa_tasks 行
//       → schedule_cancel 后再次 scanOnce 不再触发（即便到了本该到点的时刻）；
//   · G2 非法输入：非法 cron / 空 prompt / interval 非正整数 / once 时刻不可解析 ⇒ SCHEDULE_INVALID_INPUT，行数不变；
//   · G3 两道闸：同 dedupe_key 连建两次只一行（第二次回 existing）；第 21 条启用计划被拒并给出计数；停用草稿不占额度；
//   · G4 高危内容：删除/推送上线/付款/控设备 ⇒ enabled=0 + requires_approval:true；「汇总日报」不命中；同键高危不重复建；
//   · G5 注册与收窄：TOOL_METAS 三件类目正确；八形态 narrowToolFace 后三件仍在册；toolsChars 增量 < 1000；
//       变更类对账（非只读件全部归入 WORLD_MUTATING_TOOLS，承 rr_zx_20261023_3 C-11 口径）；
//   · G6 留痕：schedule.created / schedule.cancelled 落 wa_audit_events（带 schedule_id / task_id / prompt 摘要）；
//   · G7 静态口径：装配点、dedupe_key 写口、常量一处定义、schedule-risk 零 import、注册表注释数 = 运行期件数、执行体行数棘轮。
import fs from 'node:fs';
import path from 'node:path';
import { initDatabase } from '../apps/worker-ant-desktop/src/main/database.js';
import { scheduleTools, SCHEDULE_MAX_ACTIVE_PER_PROJECT, SCHEDULE_TOOL_NAMES } from '../apps/worker-ant-desktop/src/main/core/tools/schedule.js';
import type { ToolDeps } from '../apps/worker-ant-desktop/src/main/core/tools/deps.js';
import { assessScheduleRisk, SCHEDULE_HIGH_RISK_TERMS } from '../apps/worker-ant-desktop/src/main/core/schedule-risk.js';
import { scheduleDedupeKey, type ScheduleDb } from '../apps/worker-ant-desktop/src/main/core/schedule-store.js';
import { createScheduleTrigger } from '../apps/worker-ant-desktop/src/main/core/schedule-trigger.js';
import { TOOL_METAS } from '../apps/worker-ant-desktop/src/main/core/tool-registry.js';
import { ARCHETYPE_TOOL_CATEGORIES, availableToolNames, narrowToolFace } from '../apps/worker-ant-desktop/src/main/core/task-archetype.js';
import { NON_MUTATING_CONTROL_TOOLS, WORLD_MUTATING_TOOLS, isWorldMutatingTool, mutationGateVerdict } from '../apps/worker-ant-desktop/src/main/core/tools/mutation-gate.js';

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

const ROOT = path.join(__dirname, '..');
const readSrc = (rel: string): string => fs.readFileSync(path.join(ROOT, rel), 'utf-8');

type Bag = Record<string, { description: string; parameters: unknown; execute: (args: never) => Promise<string> }>;

/** 造一份真库 + 工具面（真 initDatabase 建表；项目行先种好）。 */
function freshDb(tag: string): { db: ScheduleDb & { exec: (sql: string) => unknown }; tools: Bag; done: () => void } {
  const dir = fs.mkdtempSync(path.join(ROOT, 'data', `tmp_s1_rr_${tag}_`));
  const db = initDatabase(dir) as unknown as ScheduleDb & { exec: (sql: string) => unknown };
  db.prepare("INSERT INTO wa_projects (id, name, status) VALUES ('p1', 'S1 工具面回归项目', 'active')").run();
  const deps = { db, ctx: {}, taskId: 'task-s1-rr', projectId: 'p1', workingDir: dir } as unknown as ToolDeps;
  const tools = scheduleTools(deps) as Bag;
  return {
    db,
    tools,
    done: () => {
      try { db.exec('PRAGMA foreign_keys = OFF'); } catch { /* ignore */ }
      try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ }
    },
  };
}

const parse = (s: string): Record<string, unknown> => JSON.parse(s) as Record<string, unknown>;
const countSchedules = (db: ScheduleDb): number =>
  Number((db.prepare('SELECT COUNT(*) AS c FROM wa_schedules').get() as { c: number }).c);
const countEnabled = (db: ScheduleDb, pid = 'p1'): number =>
  Number((db.prepare('SELECT COUNT(*) AS c FROM wa_schedules WHERE project_id = ? AND enabled = 1').get(pid) as { c: number }).c);
const countCronTasks = (db: ScheduleDb): number =>
  Number((db.prepare("SELECT COUNT(*) AS c FROM wa_tasks WHERE source = 'cron'").get() as { c: number }).c);

async function groupG1(): Promise<void> {
  console.log('\n=== G1 端到端：create → list → scanOnce 落 cron 任务行 → cancel → 不再触发 ===');
  const { db, tools, done } = freshDb('g1');
  try {
    const created = parse(await tools.schedule_create.execute({
      prompt: '每分钟心跳：写一枚心跳文件', acceptance: '文件在盘上', kind: 'interval', intervalSeconds: 60, title: '心跳',
    } as never));
    eq(created.status, 'created', 'G1-1 schedule_create 回 status=created');
    eq(created.enabled, 1, 'G1-2 普通内容默认启用（enabled=1）');
    ok(typeof created.id === 'string' && created.id.length > 0, 'G1-3 返回计划 id', String(created.id));
    ok(!('requires_approval' in created), 'G1-4 普通内容不带 requires_approval');
    const id = String(created.id);

    const listed = parse(await tools.schedule_list.execute({} as never));
    const row = (listed.items as Array<Record<string, unknown>>).find((r) => r.id === id);
    ok(!!row, 'G1-5 schedule_list 可见刚建的计划');
    eq(
      Object.keys(row ?? {}).sort(),
      ['cron', 'enabled', 'id', 'interval', 'kind', 'last_run_at', 'last_task', 'next_run_at', 'prompt', 'title'],
      'G1-6 列表是裁剪视图（10 个字段，不把整行 30 列塞给模型）',
    );
    eq([row?.title, row?.prompt, row?.kind, row?.interval], ['心跳', '每分钟心跳：写一枚心跳文件', 'interval', 60], 'G1-7 视图字段取值正确');
    eq(row?.last_task, null, 'G1-8 未促发前 last_task=null');

    // interval 新建即到点 ⇒ 下一跳落行
    const trigger = createScheduleTrigger({ db });
    const r1 = trigger.scanOnce(new Date(Date.now() + 1000));
    eq([r1.due, r1.fired, r1.failed], [1, 1, 0], 'G1-9 scanOnce 到点促发：due=1 fired=1 failed=0');
    const taskId = r1.taskIds[0]!;
    const task = db
      .prepare("SELECT id, status, source, description, acceptance_criteria, project_id, context_json FROM wa_tasks WHERE id = ?")
      .get(taskId) as Record<string, unknown>;
    eq([task.source, task.status], ['cron', 'pending'], "G1-10 落出的 wa_tasks 行 source='cron' 且 status='pending'");
    eq([task.description, task.acceptance_criteria, task.project_id], ['每分钟心跳：写一枚心跳文件', '文件在盘上', 'p1'], 'G1-11 任务行带上 prompt / acceptance / 项目');
    eq(JSON.parse(String(task.context_json)).schedule_id, id, 'G1-12 任务行 context_json.schedule_id 指回计划');

    const listed2 = parse(await tools.schedule_list.execute({} as never));
    const row2 = (listed2.items as Array<Record<string, unknown>>).find((r) => r.id === id);
    eq((row2?.last_task as { id?: string } | null)?.id, taskId, 'G1-13 促发后列表 last_task 指向该任务行');
    ok(!!row2?.last_run_at, 'G1-14 促发后 last_run_at 已写');

    const cancelled = parse(await tools.schedule_cancel.execute({ id, reason: 'rr 验证停用' } as never));
    eq([cancelled.status, cancelled.enabled, cancelled.id], ['cancelled', 0, id], 'G1-15 schedule_cancel 软停用：status=cancelled enabled=0');
    eq(countSchedules(db), 1, 'G1-16 停用不删行（wa_schedules 仍 1 行）');
    eq(countCronTasks(db), 1, 'G1-17 已促发的任务行保留作历史（仍 1 条）');

    // 即便到了本该到点的时刻（+120s），停用的计划也不再触发
    const r2 = trigger.scanOnce(new Date(Date.now() + 120_000));
    eq([r2.due, r2.fired, r2.taskIds.length], [0, 0, 0], 'G1-18 cancel 后再次 scanOnce：due=0 fired=0（不再触发）');
    eq(countCronTasks(db), 1, 'G1-19 没有新的 cron 任务行');

    // 列表过滤
    const on = parse(await tools.schedule_list.execute({ enabled: true } as never));
    eq(on.count, 0, 'G1-20 enabled=true 过滤后 0 条');
    const off = parse(await tools.schedule_list.execute({ enabled: false } as never));
    eq(off.count, 1, 'G1-21 enabled=false 过滤后 1 条');
    const other = parse(await tools.schedule_list.execute({ projectId: 'p-other' } as never));
    eq(other.count, 0, 'G1-22 projectId 过滤生效');
    const lim = parse(await tools.schedule_list.execute({ limit: 1 } as never));
    eq([(lim.items as unknown[]).length, lim.count], [1, 1], 'G1-23 limit 生效且 count 仍报总数');

    // 停用不存在的 id / 缺 id
    const nf = parse(await tools.schedule_cancel.execute({ id: 'nope' } as never));
    eq((nf.error as { code?: string })?.code, 'SCHEDULE_NOT_FOUND', 'G1-24 停用不存在的 id ⇒ SCHEDULE_NOT_FOUND');
    const noId = parse(await tools.schedule_cancel.execute({} as never));
    eq((noId.error as { code?: string })?.code, 'SCHEDULE_INVALID_INPUT', 'G1-25 缺 id ⇒ SCHEDULE_INVALID_INPUT');
  } finally { done(); }
}

async function groupG2(): Promise<void> {
  console.log('\n=== G2 非法输入 ⇒ SCHEDULE_INVALID_INPUT，不落坏行 ===');
  const { db, tools, done } = freshDb('g2');
  try {
    const before = countSchedules(db);
    const bad: Array<[Record<string, unknown>, string]> = [
      [{ prompt: '干活', kind: 'cron', cron: '61 * * * *' }, 'G2-1 cron 分钟 61 越界'],
      [{ prompt: '干活', kind: 'cron', cron: 'not a cron' }, 'G2-2 cron 不可解析'],
      [{ prompt: '干活', kind: 'cron', cron: '' }, 'G2-3 cron 空'],
      [{ prompt: '   ', kind: 'cron', cron: '0 9 * * *' }, 'G2-4 prompt 空白'],
      [{ prompt: '', kind: 'interval', intervalSeconds: 60 }, 'G2-5 prompt 空'],
      [{ prompt: '干活', kind: 'interval', intervalSeconds: 0 }, 'G2-6 interval=0'],
      [{ prompt: '干活', kind: 'interval', intervalSeconds: -5 }, 'G2-7 interval 负数'],
      [{ prompt: '干活', kind: 'interval', intervalSeconds: 1.5 }, 'G2-8 interval 非整数'],
      [{ prompt: '干活', kind: 'once', runAt: 'not-a-date' }, 'G2-9 once 时刻不可解析'],
    ];
    for (const [args, label] of bad) {
      const r = parse(await tools.schedule_create.execute(args as never));
      const err = r.error as { code?: string; message?: string } | undefined;
      ok(err?.code === 'SCHEDULE_INVALID_INPUT' && typeof err.message === 'string' && err.message.length > 0, label, `${err?.code}: ${err?.message}`);
    }
    eq(countSchedules(db), before, 'G2-10 全部非法输入后 wa_schedules 行数不变');
    // 校验真源仍是 validateScheduleDraft：工具面不另造第二套（静态钉）
    const src = readSrc('apps/worker-ant-desktop/src/main/core/tools/schedule.ts');
    ok(/validateScheduleDraft\(args\)/.test(src), 'G2-11 工具面入参先过 validateScheduleDraft（唯一真源）');
    ok(!/parseCron\(/.test(src), 'G2-12 工具面不直接调 parseCron（不另造第二套 cron 校验）');
  } finally { done(); }
}

async function groupG3(): Promise<void> {
  console.log('\n=== G3 幂等闸 + 数量闸 ===');
  const { db, tools, done } = freshDb('g3');
  try {
    const same = { prompt: '每天九点巡检', kind: 'cron', cron: '0 9 * * *', timezone: 'Asia/Shanghai' } as never;
    const a = parse(await tools.schedule_create.execute(same));
    const b = parse(await tools.schedule_create.execute(same));
    eq([a.status, b.status], ['created', 'existing'], 'G3-1 同 dedupe_key 连建两次：第一次 created、第二次 existing');
    eq(b.id, a.id, 'G3-2 第二次返回的是既有计划 id');
    eq(countSchedules(db), 1, 'G3-3 wa_schedules 只产生一行');
    const key = scheduleDedupeKey({ prompt: '每天九点巡检', kind: 'cron', cron: '0 9 * * *', intervalSeconds: null, timezone: 'Asia/Shanghai', projectId: 'p1' });
    eq((db.prepare('SELECT dedupe_key FROM wa_schedules WHERE id = ?').get(String(a.id)) as { dedupe_key: string }).dedupe_key, key, 'G3-4 落库的 dedupe_key = sha1(prompt|kind|cron|intervalSeconds|timezone|projectId)');
    eq(key.length, 40, 'G3-5 dedupe_key 是 40 位 sha1 hex');
    // 写法差异（cron 多空格 / prompt 首尾空格）归一后仍是同一个键
    const c = parse(await tools.schedule_create.execute({ prompt: '  每天九点巡检  ', kind: 'cron', cron: ' 0 9 * * * ', timezone: 'Asia/Shanghai' } as never));
    eq([c.status, c.id], ['existing', a.id], 'G3-6 归一后同键（空格差异不产生第二条）');
    eq(countSchedules(db), 1, 'G3-7 仍只有一行');
    // 不同 prompt ⇒ 新行
    const d = parse(await tools.schedule_create.execute({ prompt: '每天十点巡检', kind: 'cron', cron: '0 10 * * *' } as never));
    eq([d.status, countSchedules(db)], ['created', 2], 'G3-8 不同键正常新建');

    // 数量闸：每项目启用上限 20
    eq(SCHEDULE_MAX_ACTIVE_PER_PROJECT, 20, 'G3-9 SCHEDULE_MAX_ACTIVE_PER_PROJECT = 20');
    const { db: db2, tools: t2, done: done2 } = freshDb('g3b');
    try {
      for (let i = 1; i <= 20; i += 1) {
        const r = parse(await t2.schedule_create.execute({ prompt: `巡检第 ${i} 号`, kind: 'cron', cron: '0 9 * * *' } as never));
        if (r.status !== 'created') { ok(false, `G3-10 第 ${i} 条应建成`, JSON.stringify(r)); break; }
      }
      eq(countEnabled(db2), 20, 'G3-10 前 20 条启用计划全部建成');
      const r21 = parse(await t2.schedule_create.execute({ prompt: '巡检第 21 号', kind: 'cron', cron: '0 9 * * *' } as never));
      const err = r21.error as { code?: string; message?: string } | undefined;
      eq(err?.code, 'SCHEDULE_LIMIT_REACHED', 'G3-11 第 21 条被拒：SCHEDULE_LIMIT_REACHED');
      ok(/20/.test(String(err?.message)), 'G3-12 拒绝文案给出当前计数（含 20）', String(err?.message));
      eq(countSchedules(db2), 20, 'G3-13 第 21 条未落行');
      // 停用草稿不占额度：上限处仍可建 enabled=false 的草稿
      const draft = parse(await t2.schedule_create.execute({ prompt: '巡检草稿', kind: 'cron', cron: '0 9 * * *', enabled: false } as never));
      eq([draft.status, draft.enabled], ['created', 0], 'G3-14 上限处仍可建停用草稿（enabled=false 不占额度）');
      eq(countEnabled(db2), 20, 'G3-15 启用计数仍为 20');
      // 停用一条后额度释放
      const first = (db2.prepare("SELECT id FROM wa_schedules WHERE prompt = '巡检第 1 号'").get() as { id: string }).id;
      await t2.schedule_cancel.execute({ id: first } as never);
      const after = parse(await t2.schedule_create.execute({ prompt: '巡检第 22 号', kind: 'cron', cron: '0 9 * * *' } as never));
      eq(after.status, 'created', 'G3-16 停用一条后可再建（额度释放）');
      eq(countEnabled(db2), 20, 'G3-17 启用计数回到 20');
    } finally { done2(); }
  } finally { done(); }
}

async function groupG4(): Promise<void> {
  console.log('\n=== G4 高危内容不自动启用（enabled=0 + requires_approval）===');
  // 纯函数正负标本
  const pos: Array<[string, string]> = [
    ['每天九点删除生产数据库', '删除'],
    ['每天九点 git push 到 origin', 'git push'],
    ['每周一推送上线新版本', '推送上线'],
    ['每天十点部署到生产环境', '部署'],
    ['每月 1 号付款给供应商', '付款'],
    ['每天晚上八点打开客厅台灯', '控设备'],
    ['每天九点采纳自我改进建议', '采纳改进'],
    ['每小时开放端口 8080 对外收信', '对外收信'],
  ];
  for (const [text, label] of pos) ok(assessScheduleRisk(text).highRisk, `G4-1 正标本命中：${label}`, text);
  const neg = ['汇总日报', '每天九点汇总日报并发送给我', '整理本周笔记', '写一份周报', '打开日报看看'];
  for (const text of neg) ok(!assessScheduleRisk(text).highRisk, `G4-2 负标本不命中：${text}`);
  eq(assessScheduleRisk('').highRisk, false, 'G4-3 空串不命中（空 prompt 由 validateScheduleDraft 另拒）');
  ok(SCHEDULE_HIGH_RISK_TERMS.some((t) => t.category === 'git_push') && SCHEDULE_HIGH_RISK_TERMS.some((t) => t.category === 'deploy')
    && SCHEDULE_HIGH_RISK_TERMS.some((t) => t.category === 'device_control') && SCHEDULE_HIGH_RISK_TERMS.some((t) => t.category === 'external_inbound')
    && SCHEDULE_HIGH_RISK_TERMS.some((t) => t.category === 'rsi_adopt'), 'G4-4 词表语义对齐 position-card HIGH_RISK_ACTIONS 五类');
  const riskSrc = readSrc('apps/worker-ant-desktop/src/main/core/schedule-risk.ts');
  eq((riskSrc.match(/^import\s/mg) ?? []).length, 0, 'G4-5 schedule-risk.ts 零 import（纯函数、零 IO）');

  const { db, tools, done } = freshDb('g4');
  try {
    const r = parse(await tools.schedule_create.execute({ prompt: '每天九点删除生产数据库并推送上线', kind: 'cron', cron: '0 9 * * *', title: '危险计划' } as never));
    eq(r.enabled, 0, 'G4-6 高危 prompt 建出的计划 enabled=0');
    eq(r.requires_approval, true, 'G4-7 返回 requires_approval:true');
    ok(typeof r.guidance === 'string' && r.guidance.length > 0, 'G4-8 带一句指引', String(r.guidance));
    ok(Array.isArray(r.risk_hits) && (r.risk_hits as string[]).length >= 2, 'G4-9 risk_hits 列出命中类别', JSON.stringify(r.risk_hits));
    eq(r.status, 'created', 'G4-10 高危仍是「建成」（草稿），不是拒绝');
    const row = db.prepare('SELECT enabled FROM wa_schedules WHERE id = ?').get(String(r.id)) as { enabled: number };
    eq(row.enabled, 0, 'G4-11 库内行 enabled=0');
    // 即便调用方显式传 enabled:true，高危也强制 false
    const forced = parse(await tools.schedule_create.execute({ prompt: '每天九点删除生产数据库并推送上线', kind: 'cron', cron: '0 9 * * *', enabled: true } as never));
    eq([forced.status, forced.enabled, forced.requires_approval], ['existing', 0, true], 'G4-12 同键高危再建（即便 enabled:true）⇒ 回既有草稿，仍 enabled=0 + requires_approval');
    eq(countSchedules(db), 1, 'G4-13 同键高危不重复建');
    // 高危草稿不会被触发器拾起
    const trig = createScheduleTrigger({ db });
    eq(trig.scanOnce(new Date(Date.now() + 86_400_000)).fired, 0, 'G4-14 高危草稿不会被 scanOnce 触发');
    // 负标本：普通内容照常启用
    const safe = parse(await tools.schedule_create.execute({ prompt: '每天九点汇总日报', kind: 'cron', cron: '0 9 * * *' } as never));
    eq([safe.enabled, safe.requires_approval], [1, undefined], 'G4-15 「汇总日报」照常启用、不带 requires_approval');
  } finally { done(); }
}

function groupG5(): void {
  console.log('\n=== G5 注册 / 八形态收窄 / toolsChars / 变更类对账 ===');
  const metaOf = (n: string) => TOOL_METAS.find((m) => m.name === n);
  eq([metaOf('schedule_list')?.category, metaOf('schedule_list')?.isReadOnly, metaOf('schedule_list')?.permissionLevel], ['readonly', true, 'normal'], 'G5-1 schedule_list：readonly / isReadOnly:true / normal');
  for (const n of ['schedule_create', 'schedule_cancel']) {
    eq([metaOf(n)?.category, metaOf(n)?.isReadOnly, metaOf(n)?.permissionLevel], ['control', false, 'normal'], `G5-2 ${n}：control / isReadOnly:false / normal`);
  }
  eq([...SCHEDULE_TOOL_NAMES].every((n) => !!metaOf(n)), true, 'G5-3 SCHEDULE_TOOL_NAMES 三件全部在册');

  const archetypes = Object.keys(ARCHETYPE_TOOL_CATEGORIES);
  eq(archetypes.length, 8, 'G5-4 八形态在册');
  const bag: Record<string, unknown> = Object.fromEntries(SCHEDULE_TOOL_NAMES.map((n) => [n, 1]));
  for (const a of archetypes) {
    const face = narrowToolFace(a as never, bag);
    eq(face.kept.sort(), [...SCHEDULE_TOOL_NAMES].sort(), `G5-5 ${a}：narrowToolFace 后三件仍在册`);
    eq(face.removed, [], `G5-6 ${a}：三件无一被移除`);
    ok(SCHEDULE_TOOL_NAMES.every((n) => availableToolNames(a as never).includes(n)), `G5-7 ${a}：availableToolNames 含三件`);
  }

  // toolsChars 增量：装配前后的 JSON 体积差（与 agent-executor 的 toolsChars 同一口径：JSON.stringify(tools).length）
  const { tools, done } = freshDb('g5');
  try {
    const base = { read_file: { description: 'x', parameters: { type: 'object' } } };
    const without = JSON.stringify(base).length;
    const withS = JSON.stringify({ ...base, ...tools }).length;
    const delta = withS - without;
    ok(delta < 1000, 'G5-8 toolsChars 增量 < 1000', `delta=${delta}`);
    ok(delta > 0, 'G5-9 增量为正（三件真的在工具面上）', `delta=${delta}`);
    console.log(`  [toolsChars] 三件增量 = ${delta} chars`);
  } finally { done(); }

  // 变更类对账（承 rr_zx_20261023_3 C-1/C-11/C-13 口径）
  ok(isWorldMutatingTool('schedule_create') && isWorldMutatingTool('schedule_cancel'), 'G5-10 create/cancel 归入变更类（暂停任务不得建/停计划）');
  ok(!isWorldMutatingTool('schedule_list'), 'G5-11 list 只读、不入变更类');
  eq([mutationGateVerdict('paused', 'schedule_create').ok, mutationGateVerdict('paused', 'schedule_cancel').ok], [false, false], 'G5-12 暂停态建/停计划被拒');
  eq([mutationGateVerdict('executing', 'schedule_create').ok, mutationGateVerdict('paused', 'schedule_list').ok], [true, true], 'G5-13 在途态放行；暂停态仍可 list');
  const nonReadonly = TOOL_METAS.filter((m) => !m.isReadOnly).length;
  eq(WORLD_MUTATING_TOOLS.length, nonReadonly - NON_MUTATING_CONTROL_TOOLS.length, 'G5-14 变更类清单与注册表非只读件数对账');
  const stateSet = new Set(TOOL_METAS.filter((m) => !m.isReadOnly).map((m) => m.name));
  const covered = new Set<string>([...WORLD_MUTATING_TOOLS, ...NON_MUTATING_CONTROL_TOOLS]);
  eq([...stateSet].filter((n) => !covered.has(n)), [], 'G5-15 注册表非只读工具逐成员有归属');
}

async function groupG6(): Promise<void> {
  console.log('\n=== G6 留痕：schedule.created / schedule.cancelled ===');
  const { db, tools, done } = freshDb('g6');
  try {
    const r = parse(await tools.schedule_create.execute({ prompt: '每天九点汇总日报', kind: 'cron', cron: '0 9 * * *' } as never));
    await tools.schedule_cancel.execute({ id: String(r.id), reason: '验证留痕' } as never);
    const rows = db
      .prepare("SELECT action, target_type, target_id, actor_ref, detail_json FROM wa_audit_events WHERE action IN ('schedule.created', 'schedule.cancelled') ORDER BY action")
      .all() as Array<Record<string, string>>;
    eq(rows.map((x) => x.action), ['schedule.cancelled', 'schedule.created'], 'G6-1 两条审计事件都在（created + cancelled）');
    const created = rows.find((x) => x.action === 'schedule.created')!;
    eq([created.target_type, created.target_id, created.actor_ref], ['schedule', String(r.id), 'task-s1-rr'], 'G6-2 created：target=schedule/<id>，actor_ref=建计划的任务');
    const detail = JSON.parse(created.detail_json) as Record<string, unknown>;
    eq([detail.schedule_id, detail.task_id, detail.prompt], [String(r.id), 'task-s1-rr', '每天九点汇总日报'], 'G6-3 created 明细带 schedule_id / task_id / prompt 摘要');
    const cancelled = rows.find((x) => x.action === 'schedule.cancelled')!;
    eq(JSON.parse(cancelled.detail_json).reason, '验证留痕', 'G6-4 cancelled 明细带 reason');
  } finally { done(); }
}

function groupG7(): void {
  console.log('\n=== G7 静态口径（装配 / 写口 / 常量一处 / 注释数 / 棘轮）===');
  const ex = readSrc('apps/worker-ant-desktop/src/main/core/agent-executor.ts');
  ok(/import \{ scheduleTools \} from '\.\/tools\/schedule\.js'/.test(ex), 'G7-1 agent-executor 引入 scheduleTools');
  ok(/\.\.\.scheduleTools\(deps\)/.test(ex), 'G7-2 buildTools 装配点展开 ...scheduleTools(deps)');
  ok(ex.split('\n').length < 4000, 'G7-3 agent-executor 行数仍守 R-75a < 4000', `lines=${ex.split('\n').length}`);

  const store = readSrc('apps/worker-ant-desktop/src/main/core/schedule-store.ts');
  ok(/dedupeKey\?: string/.test(store), 'G7-4 ScheduleCreateInput 含 dedupeKey 字段');
  ok(/export function scheduleDedupeKey\(/.test(store), 'G7-5 scheduleDedupeKey 一处定义并导出');
  ok(/dedupe_key\)\s*\n\s*VALUES \([^\n]*datetime\('now'\), datetime\('now'\), \?\)/.test(store), 'G7-6 createSchedule INSERT 写 dedupe_key 列');
  ok(!/CREATE (UNIQUE )?INDEX|CREATE TABLE/.test(readSrc('apps/worker-ant-desktop/src/main/core/tools/schedule.ts')), 'G7-7 工具面不新建表/索引');

  const coreDir = path.join(ROOT, 'apps/worker-ant-desktop/src/main/core');
  let defs = 0;
  const walk = (dir: string): void => {
    for (const f of fs.readdirSync(dir)) {
      const p = path.join(dir, f);
      const st = fs.statSync(p);
      if (st.isDirectory()) walk(p);
      else if (p.endsWith('.ts')) defs += (fs.readFileSync(p, 'utf8').match(/export const SCHEDULE_MAX_ACTIVE_PER_PROJECT\b/g) ?? []).length;
    }
  };
  walk(coreDir);
  eq(defs, 1, 'G7-8 SCHEDULE_MAX_ACTIVE_PER_PROJECT 全 core 只定义一处');

  const reg = readSrc('apps/worker-ant-desktop/src/main/core/tool-registry.ts');
  const claimed = Number((reg.match(/(\d+) 个工具的元数据表/) ?? [])[1]);
  eq(claimed, TOOL_METAS.length, 'G7-9 注册表注释声明的件数 = 运行期 TOOL_METAS.length（承 rr_zx_20260914_2 口径）');
  ok(fs.existsSync(path.join(ROOT, 'apps/worker-ant-desktop/src/main/core/schedule-risk.ts')), 'G7-10 schedule-risk.ts 在位');
  ok(fs.existsSync(path.join(ROOT, 'apps/worker-ant-desktop/src/main/core/tools/schedule.ts')), 'G7-11 tools/schedule.ts 在位');
}

async function main(): Promise<void> {
  console.log('== zx_20261217_2 S1: 定时任务工具面——Agent 可建、可查、可停 ==');
  await groupG1();
  await groupG2();
  await groupG3();
  await groupG4();
  groupG5();
  await groupG6();
  groupG7();
  console.log(`\n[rr_zx_20261217_2_s1] ${pass} passed, ${fail} failed`);
  process.exit(fail === 0 ? 0 : 1);
}

void main();
