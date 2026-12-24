/**
 * zx_20261122_3 「随·回」受控复跑。
 *
 * 分组：
 *   A 出站契约（选卡/预算/脱敏/门闸三态）
 *   B 派单口统一携带（开关/档位/注入账/载荷键在场）
 *   C 接收端落库与注入（清洗/预算/零注入/不混账）
 *   D 教训与指标回传（两路/幂等/容量/只产 pending）
 *   E 旅行账与界面接线（读不到≠0/预览同源/关永远允许）
 *   F 档位（词表/价目/对照/文档同一键）
 *   G 跨机模型实绩（按节点/样本门槛/缺数不补0）
 *   H 反证与静态（无新表/无 ANS 路由/旧载荷字节不变）
 *   I 构建钉
 *
 * 纪律：断言文案不含失败字形；夹具按生产初始化顺序；不写“只为下一轮”的字面量；
 *       build 由 `checkBuildPins` 派生核对。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type Database from 'better-sqlite3';
import { checkBuildPins, buildNotOlderThan } from './lib/rr-pins.js';
import { initDatabase } from '../apps/worker-ant-desktop/src/main/database.js';

import { installTaskDetailSourceRedirect } from './lib/task-detail-src.js';
installTaskDetailSourceRedirect();

let pass = 0;
let fail = 0;
let skipped = 0;
function ok(cond: boolean, label: string, detail?: string): void {
  if (cond) { pass++; console.log(`  ok ${label}${detail ? ` — ${detail}` : ''}`); }
  else { fail++; console.error(`  FAIL ${label}${detail ? ` — ${detail}` : ''}`); }
}
function eq(actual: unknown, expect: unknown, label: string): void {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expect);
  ok(a === e, label, `${a} vs ${e}`);
}
function skip(label: string): void { skipped++; console.log(`  · SKIP ${label}`); }

const root = path.join(__dirname, '..');
const A = 'apps/worker-ant-desktop';
const SELF = path.basename(__filename).replace(/\.ts$/, '');
const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'rr-zx-20261122-3-'));
let dbSeq = 0;
function mkdb(): Database.Database {
  return initDatabase(path.join(tmpRoot, `db-${++dbSeq}`));
}

function read(rel: string): string {
  return fs.readFileSync(path.join(root, A, rel), 'utf-8');
}

const NOW = Date.parse('2026-11-22T00:00:00Z');

/** 试用态＝团队能力（`license.ts` 的 `kind==='trial'`）；固定时刻，不随墙钟漂。 */
function enableTrial(db: Database.Database): void {
  // zx_20261206_1 回归修：试用起点必须相对**真实当前时刻**。旧写法用固定 NOW（2026-11-22），
  //   14 天试用在 2026-12-06 已过期 ⇒ `toggle.carryable` 假红（真标本：同一套件在 11-22 绿、12-06 红）。
  db.prepare('INSERT OR REPLACE INTO wa_settings (key, value) VALUES (?, ?)')
    .run('license.trial_started_at', new Date().toISOString());
}

function seedProject(db: Database.Database, id: string, travel = 0, workingDir = ''): void {
  db.prepare('INSERT INTO wa_projects (id, name, knowledge_travel, working_dir) VALUES (?, ?, ?, ?)')
    .run(id, `项目-${id}`, travel, workingDir);
}

function seedCard(
  db: Database.Database,
  input: { id: string; projectId: string; kind: string; text: string; tokens?: number; status?: string },
): void {
  const tokens = input.tokens ?? Math.max(1, Math.ceil(input.text.length / 4));
  db.prepare(
    'INSERT INTO wa_knowledge_cards (id, project_id, kind, text, source, confidence, tokens, status) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
  ).run(input.id, input.projectId, input.kind, input.text, 'rr', 0.8, tokens, input.status ?? 'active');
}

function seedTask(db: Database.Database, input: { id: string; projectId: string; title?: string; description?: string }): void {
  db.prepare('INSERT INTO wa_tasks (id, project_id, title, description, status) VALUES (?, ?, ?, ?, ?)')
    .run(input.id, input.projectId, input.title ?? input.id, input.description ?? '', 'pending');
}

// ==================== A：出站契约 ====================
async function runA(): Promise<void> {
  console.log('\n[A] 出站契约');
  let mod: typeof import('../apps/worker-ant-desktop/src/main/core/cross-node-knowledge.js');
  let tok: typeof import('../apps/worker-ant-desktop/src/main/core/token-estimate.js');
  try {
    mod = await import('../apps/worker-ant-desktop/src/main/core/cross-node-knowledge.js');
    tok = await import('../apps/worker-ant-desktop/src/main/core/token-estimate.js');
  } catch (e) { fail++; console.error(`  FAIL 模块在场 — ${(e as Error).message}`); return; }

  const LIC = { now: new Date(NOW), fingerprint: 'AAAA-BBBB-CCCC-DDDD' };

  // 门闸三态（注：新库首启会自动开试用 ⇒ 社区标本须先撤掉试用起算点）
  const com = mkdb();
  com.prepare('DELETE FROM wa_settings WHERE key = ?').run('license.trial_started_at');
  seedProject(com, 'p1', 1);
  eq(mod.resolveKnowledgeTravel(com, 'p1', LIC).reason, 'team-locked', '社区档 ⇒ team-locked');
  ok((mod.resolveKnowledgeTravel(com, 'p1', LIC).teamReason ?? '').includes('项目知识随任务跨机'), '拒因含人话名');

  const teamOff = mkdb();
  enableTrial(teamOff);
  seedProject(teamOff, 'p1', 0);
  eq(mod.resolveKnowledgeTravel(teamOff, 'p1', LIC).reason, 'project-off', '团队能力 + 项目关 ⇒ project-off');

  const team = mkdb();
  enableTrial(team);
  seedProject(team, 'p1', 1);
  const gateOk = mod.resolveKnowledgeTravel(team, 'p1', LIC);
  ok(gateOk.carryable && gateOk.reason === 'ok' && gateOk.projectReadable, '团队能力 + 项目开 ⇒ carryable');

  eq(mod.resolveKnowledgeTravel(team, '', LIC).reason, 'no-project', '无项目 ⇒ no-project');

  const unread = mkdb();
  enableTrial(unread);
  unread.prepare('DROP TABLE wa_projects').run();
  eq(mod.resolveKnowledgeTravel(unread, 'p1', LIC).reason, 'unreadable', '项目表读不到 ⇒ unreadable（按关处置但如实说）');

  // 选卡：无卡 ⇒ 空；有卡 ⇒ 有界且只取 active
  seedTask(team, { id: 't-empty', projectId: 'p1', title: '写代码' });
  eq(mod.selectDispatchKnowledge(team, 't-empty'), [], '无卡 ⇒ 空数组');
  eq(mod.buildDispatchKnowledge(team, 't-empty', { licenseOpts: LIC }), [], '无卡 ⇒ 真发也空');

  seedCard(team, { id: 'k1', projectId: 'p1', kind: 'pitfall', text: '改配置后必须重启服务，否则端口仍旧占用' });
  seedCard(team, { id: 'k2', projectId: 'p1', kind: 'recipe', text: '构建命令用 pnpm --filter desktop build' });
  seedCard(team, { id: 'k3', projectId: 'p1', kind: 'lesson', text: '这条是 pending，不该随单', status: 'pending' });
  seedTask(team, { id: 't1', projectId: 'p1', title: '修复构建脚本', description: 'pnpm build 失败，需要排查配置' });
  const picked = mod.selectDispatchKnowledge(team, 't1');
  ok(picked.length > 0 && picked.length <= mod.DISPATCH_KNOWLEDGE_MAX_ITEMS, '选卡张数有界', String(picked.length));
  ok(!picked.some((c) => c.text.includes('pending')), 'pending 卡不随单');
  ok(picked.every((c) => ['term', 'acceptance', 'recipe', 'lesson', 'pitfall'].includes(c.kind)), '卡类白名单');
  const totalTok = picked.reduce((n, c) => n + tok.estimateTokensFromChars(c.text.length), 0);
  ok(totalTok <= mod.DISPATCH_KNOWLEDGE_MAX_TOKENS, '总量 ≤150 token', String(totalTok));

  // 门禁真发：项目关 ⇒ 空
  const offDb = mkdb();
  enableTrial(offDb);
  seedProject(offDb, 'p1', 0);
  seedCard(offDb, { id: 'k1', projectId: 'p1', kind: 'pitfall', text: '坑' });
  seedTask(offDb, { id: 't1', projectId: 'p1' });
  eq(mod.buildDispatchKnowledge(offDb, 't1', { licenseOpts: LIC }), [], '项目关 ⇒ 真发空');
  eq(mod.previewDispatchKnowledge(offDb, 't1', { licenseOpts: LIC }).cards.length, 1, '预览仍能看到“若开启会发什么”');

  // 脱敏：项目目录与 home 两项确定性替换
  const scrubDb = mkdb();
  enableTrial(scrubDb);
  seedProject(scrubDb, 'p1', 1, '/Users/me/works/proj');
  seedCard(scrubDb, { id: 'k1', projectId: 'p1', kind: 'recipe', text: '在 /Users/me/works/proj 下执行 build；参考 /Users/me/.config/x' });
  seedTask(scrubDb, { id: 't1', projectId: 'p1', title: 'build' });
  const scrubbed = mod.selectDispatchKnowledge(scrubDb, 't1', { homeDir: '/Users/me' })[0]?.text ?? '';
  ok(!scrubbed.includes('/Users/me/works/proj') && scrubbed.includes('<项目目录>'), '项目目录脱敏');
  ok(!scrubbed.includes('/Users/me/.config') && scrubbed.includes('~/.config'), 'home 脱敏');

  // 接收端清洗：坏形/超限/去重
  eq(mod.sanitizeDispatchKnowledge(null), [], '非数组 ⇒ 空');
  eq(mod.sanitizeDispatchKnowledge([{ kind: 'unknown', text: 'x' }]), [], '非白名单类目 ⇒ 丢弃');
  eq(mod.sanitizeDispatchKnowledge([{ kind: 'pitfall', text: 123 }]), [], '非字符串文本 ⇒ 丢弃');
  eq(mod.sanitizeDispatchKnowledge([{ kind: 'pitfall', text: '' }]), [], '空文本 ⇒ 丢弃');
  const longText = '长'.repeat(400);
  const clamped = mod.sanitizeDispatchKnowledge([{ kind: 'pitfall', text: longText }]);
  eq(clamped.length, 1, '超长卡保留一张');
  ok(tok.estimateTokensFromChars(clamped[0]!.text.length) <= 60, '单卡截到 ≤60 token');
  const dupe = mod.sanitizeDispatchKnowledge([
    { kind: 'pitfall', text: '同一句' },
    { kind: 'pitfall', text: '同一句' },
  ]);
  eq(dupe.length, 1, '同卡去重');
  const many = mod.sanitizeDispatchKnowledge(
    Array.from({ length: 12 }, (_, i) => ({ kind: 'pitfall', text: `卡${i}-${'x'.repeat(60)}` })),
  );
  ok(many.length <= mod.DISPATCH_KNOWLEDGE_MAX_ITEMS, '接收端 ≤5 张', String(many.length));
  const manyTok = many.reduce((n, c) => n + tok.estimateTokensFromChars(c.text.length), 0);
  ok(manyTok <= mod.DISPATCH_KNOWLEDGE_MAX_TOKENS, '接收端总量 ≤150 token', String(manyTok));

  // 注入块
  eq(mod.renderDispatchKnowledgeBlock([]).text, '', '无卡 ⇒ 空串');
  const block = mod.renderDispatchKnowledgeBlock(mod.sanitizeDispatchKnowledge([{ kind: 'pitfall', text: '一句坑' }]));
  ok(block.text.includes('随单知识') && block.count === 1 && block.tokens <= 150, '注入块带标题且有界');
}

// ==================== B：派单口统一携带 ====================
async function runB(): Promise<void> {
  console.log('\n[B] 派单口统一携带');
  let dispatcher: typeof import('../apps/worker-ant-desktop/src/main/core/node-dispatcher.js');
  try { dispatcher = await import('../apps/worker-ant-desktop/src/main/core/node-dispatcher.js'); }
  catch (e) { fail++; console.error(`  FAIL 模块在场 — ${(e as Error).message}`); return; }

  function seedNode(db: Database.Database): void {
    const set = (k: string, v: string) => db.prepare('INSERT OR REPLACE INTO wa_settings (key, value) VALUES (?, ?)').run(k, v);
    set('node.id', 'n-local');
    set('node.resource_group', 'node:n-local');
    set('ans_api_key', 'wa_test_key_123456'); // gitleaks:allow — 合成测试夹具，非真实凭据
    set('node.role', 'primary');
  }

  const LIC = { now: new Date(NOW), fingerprint: 'AAAA-BBBB-CCCC-DDDD' };
  const submitted: Array<Record<string, unknown>> = [];
  const emitEvents: Array<Record<string, unknown>> = [];
  const io = {
    submit: async (req: Record<string, unknown>) => {
      submitted.push(JSON.parse(JSON.stringify(req)));
      return { id: 'req-1', category: String(req.category), target_node_id: 'n-peer', status: 'assigned' } as never;
    },
    get: async () => { throw new Error('unused'); },
    answer: async () => { throw new Error('unused'); },
    cancel: async () => { throw new Error('unused'); },
  };

  function fixture(travel: 1 | 0, trial: boolean): Database.Database {
    const db = mkdb();
    if (trial) enableTrial(db); else db.prepare('DELETE FROM wa_settings WHERE key = ?').run('license.trial_started_at');
    seedNode(db);
    seedProject(db, 'p1', travel);
    seedCard(db, { id: 'k1', projectId: 'p1', kind: 'pitfall', text: '改配置后必须重启服务' });
    seedTask(db, { id: 't1', projectId: 'p1', title: '修复配置', description: 'build 失败' });
    return db;
  }

  async function dispatch(db: Database.Database): Promise<Record<string, unknown>> {
    submitted.length = 0; emitEvents.length = 0;
    const r = await dispatcher.dispatchNodeRequest(
      db,
      { category: 'project_task', payload: { origin_task_id: 't1', title: '修复配置', description: 'build 失败' }, requireTarget: true },
      { io: io as never, emit: (type, data) => { emitEvents.push({ type, data }); return undefined; }, licenseOpts: LIC },
    );
    ok(r.ok && r.requestId === 'req-1', '派单成功', r.note);
    return submitted[0] ?? {};
  }

  // 团队能力 + 项目开 ⇒ 必带
  const on = await dispatch(fixture(1, true));
  const onPayload = (on.payload ?? {}) as Record<string, unknown>;
  ok(Array.isArray(onPayload.knowledge) && (onPayload.knowledge as unknown[]).length === 1, '开 ⇒ 载荷带 knowledge（1 张）');
  ok((onPayload.knowledge as Array<{ kind: string }>)[0]?.kind === 'pitfall', '载荷卡类保持');
  ok(!JSON.stringify(onPayload.knowledge).includes('kc-'), '载荷不带上本机卡 id');
  const ev = emitEvents.find((e) => e.type === 'node.request_dispatched') as
    | { data?: { requestPayload?: Record<string, unknown> } }
    | undefined;
  ok(!!(ev?.data?.requestPayload as { knowledge?: unknown[] })?.knowledge, '出站台账记的就是发出去的那份（含知识）');

  const inj = (db: Database.Database) => (db.prepare(
    "SELECT COUNT(*) AS c FROM wa_context_injections WHERE task_id = 't1' AND source = 'dispatch_knowledge'",
  ).get() as { c: number }).c;

  const onDb = fixture(1, true);
  await dispatch(onDb);
  eq(inj(onDb), 1, '真派出 ⇒ 逐卡记一笔出站注入账');
  await dispatch(onDb);
  eq(inj(onDb), 1, '重复派单不重复计（唯一键）');

  // 项目关 ⇒ 不带
  const off = await dispatch(fixture(0, true));
  ok(!('knowledge' in ((off.payload ?? {}) as Record<string, unknown>)), '项目关 ⇒ 载荷不出现 knowledge 键');
  const offDb2 = fixture(0, true);
  await dispatch(offDb2);
  eq(inj(offDb2), 0, '项目关 ⇒ 不记出站注入账');

  // 档位锁 ⇒ 不带
  const locked = await dispatch(fixture(1, false));
  ok(!('knowledge' in ((locked.payload ?? {}) as Record<string, unknown>)), '社区档 ⇒ 载荷不出现 knowledge 键');

  // 无本机任务 id（GUI 手填派活）⇒ 不带、不猜
  submitted.length = 0;
  await dispatcher.dispatchNodeRequest(
    mkdb(),
    { category: 'project_task', payload: { prompt: '自由派活' }, requireTarget: false },
    { io: io as never, emit: () => undefined, licenseOpts: LIC },
  );
  const free = (submitted[0]?.payload ?? {}) as Record<string, unknown>;
  ok(!('knowledge' in free), '无本机任务 id ⇒ 不带知识（不猜项目）');

  // 静态接线：唯一挂载点、唯一记账点
  const src = read('src/main/core/node-dispatcher.ts');
  eq((src.match(/withDispatchKnowledge\(/g) ?? []).length, 1, '派单口只挂载一次');
  ok(/recordDispatchKnowledgeInjections\(db, originTaskId, knowledgeRefs\)/.test(src), '记账点在真派出之后');
  const callers = ['src/main/core/collab-dispatch.ts', 'src/main/core/redispatch.ts', 'src/main/core/orchestrator.ts', 'src/main/ipc/nodes.ipc.ts'];
  for (const f of callers) {
    ok(!read(f).includes('withDispatchKnowledge'), `${f} 不自拼载荷键（统一走派单口）`);
  }
}

// ==================== C：接收端落库与注入 ====================
async function runC(): Promise<void> {
  console.log('\n[C] 接收端落库与注入');
  let runner: typeof import('../apps/worker-ant-desktop/src/main/core/node-request-runner.js');
  try { runner = await import('../apps/worker-ant-desktop/src/main/core/node-request-runner.js'); }
  catch (e) { fail++; console.error(`  FAIL 模块在场 — ${(e as Error).message}`); return; }

  const req = (knowledge: unknown) => ({ payload: { knowledge } }) as never;
  eq(runner.relayKnowledge(req(undefined)), [], '无 knowledge 键 ⇒ 空');
  eq(runner.relayKnowledge(req('bad')), [], '非数组 ⇒ 空');
  const mixed = runner.relayKnowledge(req([
    { kind: 'pitfall', text: '一句坑' },
    { kind: 'unknown', text: '丢弃' },
    { kind: 'recipe', text: 42 },
    { kind: 'lesson', text: '  多  空格  ' },
  ]));
  eq(mixed.length, 2, '坏形逐张丢弃');
  ok(mixed[1]?.text === '多 空格', '接收端折叠空白');

  // 静态接线：写 context 只在有卡时；键名取同一常量
  const src = read('src/main/core/node-request-runner.ts');
  ok(/DISPATCH_KNOWLEDGE_CONTEXT_KEY\]:\s*dispatchKnowledge/.test(src), '落库键取常量（不手抄字面量）');
  ok(/dispatchKnowledge\.length > 0/.test(src), '无卡不写键（旧形状不变）');
  ok(/DISPATCH_KNOWLEDGE_FROM_KEY/.test(src), '来源节点随卡落库');

  // exec-context：块序登记 + 读同一键 + 硬预算渲染
  const ctx = read('src/main/core/exec-context.ts');
  ok(ctx.includes("'dispatch_knowledge'") && ctx.includes('sanitizeDispatchKnowledge('), '执行上下文登记并清洗随单知识');
  ok(/renderDispatchKnowledgeBlock\(cards\)/.test(ctx), '注入块走同一渲染函数');
  ok(ctx.includes('DISPATCH_KNOWLEDGE_CONTEXT_KEY'), '读的是接收端同一键');

  // task:get：main 清洗 + 人话类目名；渲染层不手抄键名
  const ipc = read('src/main/ipc/project.ipc.ts');
  ok(/dispatchKnowledge:\s*sanitizeDispatchKnowledge\(/.test(ipc) || /const dispatchKnowledge = sanitizeDispatchKnowledge/.test(ipc), 'task:get 由 main 清洗');
  ok(/kindLabel:\s*KNOWLEDGE_CARD_KIND_LABEL\[c\.kind\]/.test(ipc), '回传人话类目名（渲染层不引档位链）');
  ok(/dispatchKnowledgeFrom:\s*dispatchKnowledgeFrom \|\| null/.test(ipc), '来源节点如实回传（无则 null）');

  const gui = fs.readFileSync(path.join(root, A, 'renderer/src/pages/TaskDetailPage.tsx'), 'utf-8');
  ok(gui.includes('dispatchKnowledge') && gui.includes('随单知识'), '任务详情显示随单知识');
  ok(!gui.includes('DISPATCH_KNOWLEDGE_CONTEXT_KEY'), '渲染层不手抄 context 键名');
}

// ==================== D：教训与指标回传 ====================
async function runD(): Promise<void> {
  console.log('\n[D] 教训与指标回传');
  let mod: typeof import('../apps/worker-ant-desktop/src/main/core/cross-node-lessons.js');
  try { mod = await import('../apps/worker-ant-desktop/src/main/core/cross-node-lessons.js'); }
  catch (e) { fail++; console.error(`  FAIL 模块在场 — ${(e as Error).message}`); return; }

  function seedMem(db: Database.Database, id: string, taskId: string, type: string, content: string): void {
    db.prepare('INSERT INTO wa_memories (id, project_id, task_id, content, memory_type) VALUES (?, ?, ?, ?, ?)')
      .run(id, 'p1', taskId, content, type);
  }

  const db = mkdb();
  seedProject(db, 'p1', 1);
  seedTask(db, { id: 't-fail', projectId: 'p1', title: '修构建' });
  db.prepare("UPDATE wa_tasks SET status = 'failed', context_json = ? WHERE id = 't-fail'")
    .run(JSON.stringify({ last_model: 'm-x', execution_metrics: { totalTokens: 1234 }, cost_estimate: { cost: 0.5 } }));
  seedMem(db, 'm1', 't-fail', 'acceptance_failure', '构建产物未生成');
  seedMem(db, 'm2', 't-fail', 'retrospective', '先跑 lint 再构建');

  const failLessons = mod.buildRemoteLessons(db, 't-fail', { status: 'failed', error: 'relay task ended as failed' });
  ok(failLessons.length >= 2 && failLessons.length <= mod.REMOTE_LESSONS_MAX, '失败教训有界且不只一条', String(failLessons.length));
  ok(failLessons.some((l) => l.kind === 'pitfall' && l.text.includes('修构建')), '失败因成为坑卡');
  ok(failLessons.some((l) => l.kind === 'pitfall' && l.text.includes('构建产物未生成')), '验收未达成为坑卡');
  ok(failLessons.some((l) => l.kind === 'recipe' && l.text.includes('先跑 lint')), '复盘成为样板卡');
  ok(failLessons.every((l) => l.text.length <= mod.REMOTE_LESSON_MAX_CHARS), '每条 ≤200 字');

  const metrics = mod.readRemoteMetrics(db, 't-fail');
  eq(metrics, { model: 'm-x', totalTokens: 1234, cost: 0.5 }, '模型实绩原样读取');
  db.prepare("UPDATE wa_tasks SET context_json = '{}' WHERE id = 't-fail'").run();
  eq(mod.readRemoteMetrics(db, 't-fail'), null, '全缺 ⇒ null（不补 0）');

  // 发起端清洗
  eq(mod.sanitizeRemoteLessons(null), [], '非数组 ⇒ 空');
  eq(mod.sanitizeRemoteLessons([{ kind: 'other', text: 'x' }, { kind: 'pitfall', text: 42 }, { kind: 'pitfall', text: '' }]), [], '坏形逐条丢弃');
  const okList = mod.sanitizeRemoteLessons([
    { kind: 'pitfall', text: '  多  空格  ' },
    { kind: 'pitfall', text: '多 空格' },
    { kind: 'recipe', text: '样板：a' },
    { kind: 'recipe', text: '样板：b' },
    { kind: 'recipe', text: '样板：c' },
  ]);
  ok(okList.length <= mod.REMOTE_LESSONS_MAX && okList[0]?.text === '多 空格', '折叠空白/去重/≤3 条');

  // 回流入原项目：只产 pending、幂等、开关关则不收、拒绝不复活
  const inDb = mkdb();
  seedProject(inDb, 'p1', 1);
  const lessons = [{ kind: 'pitfall' as const, text: '远端踩坑：端口占用' }];
  eq(mod.ingestRemoteLessons(inDb, { projectId: 'p1', taskId: 't1', nodeId: 'n-peer', lessons }), 1, '开关开 ⇒ 落一行');
  const row = inDb.prepare("SELECT status, source FROM wa_knowledge_cards WHERE project_id = 'p1'").get() as
    | { status: string; source: string }
    | undefined;
  eq(row?.status, 'pending', '只产 pending');
  eq(row?.source, 'cross_node:n-peer', '来源记节点');
  eq(mod.ingestRemoteLessons(inDb, { projectId: 'p1', taskId: 't1', nodeId: 'n-peer', lessons }), 0, '同卡同源幂等');
  inDb.prepare("UPDATE wa_knowledge_cards SET status = 'retired' WHERE project_id = 'p1'").run();
  mod.ingestRemoteLessons(inDb, { projectId: 'p1', taskId: 't1', nodeId: 'n-peer', lessons });
  eq((inDb.prepare("SELECT status FROM wa_knowledge_cards WHERE project_id = 'p1'").get() as { status: string }).status, 'retired', '用户拒绝/退役的卡不被回传复活');

  const offDb = mkdb();
  seedProject(offDb, 'p1', 0);
  eq(mod.ingestRemoteLessons(offDb, { projectId: 'p1', taskId: 't1', nodeId: 'n-peer', lessons }), 0, '开关关 ⇒ 不收');

  // 静态接线：远端两路都带教训与指标；发起端三处收口都吸收
  const runnerSrc = read('src/main/core/node-request-runner.ts');
  ok(/buildRemoteLessons\(db, taskId/.test(runnerSrc) && /readRemoteMetrics\(db, taskId\)/.test(runnerSrc), '远端回传带教训与实绩');
  const driverSrc = read('src/main/core/node-remote-driver.ts');
  eq((driverSrc.match(/absorbRemoteLessons\(db,/g) ?? []).length, 3, '发起端三处收口都吸收（完成/回执不符/失败）');
}

// ==================== E：旅行账与界面接线 ====================
async function runE(): Promise<void> {
  console.log('\n[E] 旅行账与界面接线');
  let travel: typeof import('../apps/worker-ant-desktop/src/main/core/knowledge-travel.js');
  let cross: typeof import('../apps/worker-ant-desktop/src/main/core/cross-node-knowledge.js');
  try {
    travel = await import('../apps/worker-ant-desktop/src/main/core/knowledge-travel.js');
    cross = await import('../apps/worker-ant-desktop/src/main/core/cross-node-knowledge.js');
  } catch (e) { fail++; console.error(`  FAIL 模块在场 — ${(e as Error).message}`); return; }

  const db = mkdb();
  enableTrial(db);
  seedProject(db, 'p1', 1);
  seedCard(db, { id: 'k1', projectId: 'p1', kind: 'pitfall', text: '随单的坑' });
  seedTask(db, { id: 't1', projectId: 'p1' });
  db.prepare("UPDATE wa_tasks SET status = 'completed' WHERE id = 't1'").run();
  seedTask(db, { id: 't2', projectId: 'p1' });
  db.prepare("UPDATE wa_tasks SET status = 'failed' WHERE id = 't2'").run();
  const insInj = db.prepare(
    "INSERT INTO wa_context_injections (id, task_id, source, ref_id, chars, est_tokens, outcome) VALUES (?, ?, 'dispatch_knowledge', 'k1', 10, 3, 'pending')",
  );
  insInj.run('i1', 't1');
  insInj.run('i2', 't2');
  seedCard(db, { id: 'r1', projectId: 'p1', kind: 'pitfall', text: '回流坑', status: 'pending' });
  db.prepare("UPDATE wa_knowledge_cards SET source = 'cross_node:n-peer' WHERE id = 'r1'").run();
  seedCard(db, { id: 'r2', projectId: 'p1', kind: 'recipe', text: '回流样板', status: 'active' });
  db.prepare("UPDATE wa_knowledge_cards SET source = 'cross_node:n-other' WHERE id = 'r2'").run();

  const view = travel.describeKnowledgeTravel(db, 'p1');
  ok(view.toggle.carryable && view.toggle.reason === 'ok', '开关态：团队能力 + 项目开');
  ok(view.carried.ok && view.carried.total === 2 && view.carried.tasks === 2, '带出：2 张 / 2 单', JSON.stringify(view.carried));
  ok(view.carried.ok && view.carried.completed === 1 && view.carried.failed === 1, '带出结局按任务终态');
  ok(view.carried.ok && view.carried.cards[0]?.text === '随单的坑', '带出卡文可回查');
  ok(view.returned.ok && view.returned.pending === 1 && view.returned.active === 1 && view.returned.nodes === 2, '回流：待批 1 / 已采纳 1 / 2 节点');
  ok(view.returned.ok && view.returned.recent.length === 2, '回流最近两条');

  // 读不到 ≠ 0：只坏带出那一本账
  const broken = mkdb();
  enableTrial(broken);
  seedProject(broken, 'p1', 1);
  broken.prepare('DROP TABLE wa_context_injections').run();
  const bv = travel.describeKnowledgeTravel(broken, 'p1');
  ok(!bv.carried.ok && bv.returned.ok, '带出账读不到 ⇒ 该块报错，回流块照常');

  // 无项目 / 档位锁
  const none = mkdb();
  enableTrial(none);
  const nv = travel.describeKnowledgeTravel(none, '');
  ok(!nv.carried.ok && !nv.returned.ok && nv.toggle.reason === 'no-project', '无项目 ⇒ 两块都如实说无项目');
  const comDb = mkdb();
  comDb.prepare('DELETE FROM wa_settings WHERE key = ?').run('license.trial_started_at');
  seedProject(comDb, 'p1', 1);
  eq(travel.describeKnowledgeTravel(comDb, 'p1').toggle.reason, 'team-locked', '社区档 ⇒ team-locked');

  // 预览与真发同一函数：同一任务、同一门闸下逐字节一致
  const pdb = mkdb();
  enableTrial(pdb);
  seedProject(pdb, 'p1', 1);
  seedCard(pdb, { id: 'k1', projectId: 'p1', kind: 'pitfall', text: '一句坑' });
  seedTask(pdb, { id: 't1', projectId: 'p1', title: '修构建' });
  eq(cross.previewDispatchKnowledge(pdb, 't1').cards, cross.buildDispatchKnowledge(pdb, 't1'), '预览 = 真发（同一函数）');

  // 静态接线：IPC 信封 + 开关只拦“开”、关永远允许
  const ipc = read('src/main/ipc/knowledge.ipc.ts');
  ok(/knowledge:travel[\s\S]{0,400}return \{ data: describeKnowledgeTravel/.test(ipc), '旅行账 handler 走 {data} 信封');
  ok(/knowledge:dispatchPreview[\s\S]{0,600}return \{[\s\S]{0,200}data:/.test(ipc), '预览 handler 走 {data} 信封');
  const proj = read('src/main/ipc/project.ipc.ts');
  ok(/if \(enabled\) \{[\s\S]{0,400}resolveKnowledgeTravel/.test(proj), '开关只在“开”时过 Team 闸');
  ok(/UPDATE wa_projects SET knowledge_travel = \?/.test(proj), '关也真写回（撤销不挂闸）');
  const face = fs.readFileSync(path.join(root, A, 'renderer/src/components/KnowledgeFaceCard.tsx'), 'utf-8');
  ok(face.includes('knowledge.travel(') && face.includes('knowledge.setTravel('), '项目知识面卡接旅行账与开关');
  ok(face.includes('读不到') && face.includes('.reason'), '读不到如实上屏');
  const td = fs.readFileSync(path.join(root, A, 'renderer/src/pages/TaskDetailPage.tsx'), 'utf-8');
  ok(td.includes('knowledgeApi.dispatchPreview(') && td.includes('随单知识'), '任务详情有“将带出什么”预览');
}

// ==================== F：档位 ====================
async function runF(): Promise<void> {
  console.log('\n[F] 档位');
  const { TEAM_FEATURES, TEAM_FEATURE_LABEL } = await import('../apps/worker-ant-desktop/src/main/core/team-gate.js');
  const { PRICING } = await import('../apps/worker-ant-desktop/src/main/core/pricing.js');
  const { BENEFIT_COVERAGE, tierCatalog } = await import('../apps/worker-ant-desktop/src/main/core/tier-catalog.js');
  const { TIER_LIMITS } = await import('../apps/worker-ant-desktop/src/main/core/feature-limits.js');

  ok((TEAM_FEATURES as readonly string[]).includes('cross_node_knowledge'), 'Team 词表含 cross_node_knowledge');
  ok((TEAM_FEATURE_LABEL.cross_node_knowledge ?? '').includes('项目知识随任务跨机'), '人话名如实');
  ok(PRICING.team.benefits.includes(TEAM_FEATURE_LABEL.cross_node_knowledge), '价目表含同一句卖点');
  const cov = BENEFIT_COVERAGE.team.find((c) => c.benefit === TEAM_FEATURE_LABEL.cross_node_knowledge);
  ok(!!cov && cov.target.kind === 'capability' && cov.target.keys.includes('cross_node_knowledge'), '卖点登记指回真闸');
  const catalog = tierCatalog().tiers;
  const teamRow = catalog.find((r) => r.tier === 'team');
  const cap = teamRow?.capabilities.find((c) => c.key === 'cross_node_knowledge');
  ok(!!cap && cap.gate === 'team' && cap.included, '对照表：Team 已包含');
  const comRow = catalog.find((r) => r.tier === 'community');
  const comCap = comRow?.capabilities.find((c) => c.key === 'cross_node_knowledge');
  ok(!!comCap && !comCap.included && !!comCap.upgradeLabel, '对照表：社区档锁定并给升级档');

  // 价格与容量数字零改（键集=合同；增维须显式改这条断言）
  const keySets = Object.fromEntries(
    (['community', 'pro', 'team'] as const).map((t) => [t, Object.keys(TIER_LIMITS[t]).sort().join(',')]),
  );
  const expected = Object.keys(TIER_LIMITS.community).sort().join(',');
  ok(keySets.pro === expected && keySets.team === expected, '三档容量维度键集一致（未增维）');
  ok(expected.includes('maxNodes') && expected.includes('maxKnowledgeCardsPerProject'), '容量键集仍含既有两维');

  // 文档同句
  const lic = fs.readFileSync(path.join(root, 'business-plan/license-tiers.md'), 'utf-8');
  ok(lic.includes('cross_node_knowledge') && lic.includes('§2.35'), 'license-tiers 有本轮回填');
  ok(lic.includes('项目知识随任务跨机'), '§1 Team 能力列已补');
  const biz = fs.readFileSync(path.join(root, 'business-plan/plans/biz_20261022.md'), 'utf-8');
  ok(biz.includes('§30') && biz.includes('知识跟着活走'), 'biz 有 §30 且一句话明确');
}

// ==================== G：跨机模型实绩 ====================
async function runG(): Promise<void> {
  console.log('\n[G] 跨机模型实绩');
  let perf: typeof import('../apps/worker-ant-desktop/src/main/core/model-performance.js');
  try { perf = await import('../apps/worker-ant-desktop/src/main/core/model-performance.js'); }
  catch (e) { fail++; console.error(`  FAIL 模块在场 — ${(e as Error).message}`); return; }

  function seedRemote(
    db: Database.Database,
    id: string,
    node: string,
    status: string,
    metrics: { totalTokens?: number; cost?: number } | null,
    daysAgo = 1,
  ): void {
    const ctx: Record<string, unknown> = {
      assigned_node_id: node,
      remote_result: metrics ? { metrics: { model: 'm-remote', ...metrics } } : { summary: '无指标' },
    };
    db.prepare('INSERT INTO wa_tasks (id, project_id, title, status, context_json, updated_at) VALUES (?, ?, ?, ?, ?, ?)')
      .run(id, 'p1', id, status, JSON.stringify(ctx), new Date(NOW - daysAgo * 86_400_000).toISOString().slice(0, 19).replace('T', ' '));
  }

  const db = mkdb();
  seedProject(db, 'p1', 1);
  seedRemote(db, 'n1a', 'n-one', 'completed', { totalTokens: 100, cost: 1 });
  seedRemote(db, 'n1b', 'n-one', 'completed', { totalTokens: 200, cost: 2 });
  seedRemote(db, 'n1c', 'n-one', 'completed', { totalTokens: 300, cost: 3 });
  seedRemote(db, 'n2a', 'n-two', 'completed', { totalTokens: 50, cost: 0 });
  seedRemote(db, 'n2b', 'n-two', 'failed', { totalTokens: 999, cost: 9 });
  seedRemote(db, 'n2c', 'n-two', 'completed', null);
  seedRemote(db, 'old', 'n-one', 'completed', { totalTokens: 1, cost: 1 }, 100);

  const v = perf.collectNodeModelPerformance(db, { now: NOW });
  const by = Object.fromEntries(v.nodes.map((n) => [n.nodeId, n]));
  eq(by['n-one']?.tasks, 3, 'n-one 只算窗口内且有指标');
  eq(by['n-one']?.successRate, 1, 'n-one 成功率');
  eq(by['n-one']?.tokensP50, 200, 'n-one p50');
  eq(by['n-one']?.avgCost, 2, 'n-one 均成本');
  eq(by['n-two']?.tasks, 2, '无指标回执不计入');
  eq(by['n-two']?.successRate, null, '分母不足 2 ⇒ 成功率 null');
  eq(by['n-two']?.avgCost, 0, '成本 0 是合法值');
  eq(v.nodes.some((n) => n.nodeId === 'old'), false, '窗口外不计');
  eq(v.samples.tasks, 5, '总样本 5 单');

  const broken = mkdb();
  broken.prepare('DROP TABLE wa_tasks').run();
  eq(perf.collectNodeModelPerformance(broken, { now: NOW }).nodes, [], '缺表 ⇒ 空行（不抛）');

  ok(read('src/main/ipc/admin.ipc.ts').includes("models:nodePerformance"), 'IPC 出口在册');
  const page = fs.readFileSync(path.join(root, A, 'renderer/src/pages/ModelsPage.tsx'), 'utf-8');
  ok(page.includes('跨机实绩') && page.includes("models:nodePerformance"), '模型页有跨机实绩区');
}

// ==================== H：反证与静态 ====================
function runH(): void {
  console.log('\n[H] 反证与静态');
  const files = {
    cross: read('src/main/core/cross-node-knowledge.ts'),
    lessons: read('src/main/core/cross-node-lessons.ts'),
    travel: read('src/main/core/knowledge-travel.ts'),
  };
  for (const [name, src] of Object.entries(files)) {
    ok(!/\bCREATE\s+TABLE\b/i.test(src), `${name} 不新增表`);
    ok(!/from\s+'electron'/.test(src) && !/\bfetch\(|node:https?/.test(src), `${name} 零 electron/网络`);
    ok(!/\b(from|import)\s*\(?\s*['"](?:node:)?child_process/.test(src), `${name} 不执行进程`);
  }
  // 旧载荷在“不带知识”时逐字节不变：B 组已断言键不在场；这里再钉一次“关=不增键”。
  const dispatcher = read('src/main/core/node-dispatcher.ts');
  ok(/preparedPayload\s*=\s*input\.payload/.test(dispatcher), '默认先沿用原载荷（关/无卡不增键）');
  ok(!/DISPATCH_KNOWLEDGE_PAYLOAD_KEY/.test(read('src/main/core/collab-dispatch.ts')), '派单构造层不自拼知识键');
  // ANS 侧零改动：契约完全走既有 JSON 通道
  const ansHits: string[] = [];
  const walk = (dir: string): void => {
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, ent.name);
      if (ent.isDirectory()) walk(p);
      else if (/\.ts$/.test(ent.name)) {
        const src = fs.readFileSync(p, 'utf-8');
        if (/cross_node_knowledge|dispatch_knowledge|cross-node-knowledge/.test(src)) ansHits.push(p);
      }
    }
  };
  try { walk(path.join(root, 'apps/ans-server/src')); } catch { /* 目录不在 ⇒ 不误判 */ }
  eq(ansHits, [], 'ANS 侧零改动（契约只走既有派单/回传 JSON）');
  // 渲染层是词表第二落点：构建产物里真有这块（不是只改了源码）
  try {
    const assets = path.join(root, A, 'renderer/dist/assets');
    const chunk = fs.readdirSync(assets).find((f) => /^TaskDetailPage-.*\.js$/.test(f));
    const src = chunk ? fs.readFileSync(path.join(assets, chunk), 'utf-8') : '';
    ok(!!chunk && src.includes('随单知识'), 'renderer 产物含「随单知识」独立 chunk', chunk ?? 'missing');
  } catch (e) {
    ok(false, 'renderer 产物可读', (e as Error).message);
  }
}

(async () => {
  await runA();
  await runB();
  await runC();
  await runD();
  await runE();
  await runF();
  await runG();
  runH();

  {
    checkBuildPins(ok, { distDir: path.join(root, A, 'dist') });
    const src = fs.readFileSync(path.join(root, A, 'src/main/core/agent-executor.ts'), 'utf-8');
    const m = /build:\s*'(zx_\d{8}(?:_\d+)?)'/.exec(src);
    const tag = m?.[1] ?? '';
    ok(buildNotOlderThan(tag, SELF.replace(/^rr_/, '')), 'build 不早于本套件轮次', `${tag} vs ${SELF}`);
    ok(fs.existsSync(path.join(root, 'plans/improve', `${SELF.replace(/^rr_/, '')}.md`)), '本轮方案文件在场');
  }

  fs.rmSync(tmpRoot, { recursive: true, force: true });
  console.log(`\n${pass} passed, ${fail} failed, ${skipped} skipped`);
  if (fail > 0) process.exitCode = 1;
})();
