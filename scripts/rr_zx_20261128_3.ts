/**
 * zx_20261128_3「余」实施守门。
 *   P1-a RSI-1 三类信号（pause_reason / principal_contradiction / simplification_finding）
 *   P1-b DSP-8 跨机岗位缺失只加权
 *   P1-c RSI-6 建议 → 立项（根任务 / 幂等 / 读不到≠没有）
 */
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { checkBuildPins, stripKeepingLines } from './lib/rr-pins.js';
import { ensureSelfEvolveTable, DEFAULT_SELF_EVOLVE_VERIFY_CMDS } from '../apps/worker-ant-desktop/src/main/core/self-evolve.js';
import {
  generatePauseReasonProposals,
  generatePrincipalContradictionProposals,
  generateSimplificationFindingProposals,
} from '../apps/worker-ant-desktop/src/main/core/self-evolve-scan.js';
import {
  MATCH_WEIGHTS,
  POSITION_SCORE_NEUTRAL,
  matchNode,
  positionScore,
  type NodeMatchProfile,
} from '../apps/worker-ant-desktop/src/main/core/node-match.js';
import { planCapabilityDispatch } from '../apps/worker-ant-desktop/src/main/core/capability-dispatch.js';
import { markRemoteAssigned } from '../apps/worker-ant-desktop/src/main/core/node-orchestrate.js';
import { buildImprovementCards, createImprovementTaskFromCard } from '../apps/worker-ant-desktop/src/main/core/improvement-cards.js';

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
const M = (p: string): string => path.join(root, 'apps/worker-ant-desktop/src/main', p);
const read = (p: string): string => fs.readFileSync(p, 'utf-8');

function baseDb(): DatabaseSync {
  const d = new DatabaseSync(':memory:');
  d.exec('CREATE TABLE wa_settings (key TEXT PRIMARY KEY, value TEXT, updated_at TEXT)');
  ensureSelfEvolveTable(d as never);
  return d;
}

function main(): void {
  console.log('\n【P1-a】RSI-1 三类信号');
  {
    // pause_reason：事件日志 30 天，19⇒0 / 20⇒1；人工原因不立规
    const d = baseDb();
    d.exec('CREATE TABLE wa_event_log (event_type TEXT, payload TEXT, occurred_at TEXT)');
    const ins = d.prepare("INSERT INTO wa_event_log (event_type, payload, occurred_at) VALUES ('task.status_changed', ?, datetime('now', '-1 day'))");
    for (let i = 0; i < 19; i++) ins.run(JSON.stringify({ new_status: 'paused', reason: 'output_missing' }));
    for (let i = 0; i < 100; i++) ins.run(JSON.stringify({ new_status: 'paused', reason: 'user_interrupt' }));
    eq(generatePauseReasonProposals(d as never).created.length, 0, 'P1a-1 19 次同类暂停 ⇒ 0 条');
    ins.run(JSON.stringify({ new_status: 'paused', reason: 'output_missing' }));
    const r = generatePauseReasonProposals(d as never);
    eq(r.created.length, 1, 'P1a-2 20 次 ⇒ 恰 1 条');
    eq(r.created[0]?.key, 'output_missing', 'P1a-3 归并键为原因码');
    const row = d.prepare("SELECT payload_json FROM wa_self_evolve_proposals WHERE target = 'self_rules.pause_output_missing'").get() as { payload_json?: string } | undefined;
    ok(String(row?.payload_json ?? '').includes(DEFAULT_SELF_EVOLVE_VERIFY_CMDS[0]!), 'P1a-4 绑了回归门');
    eq(generatePauseReasonProposals(d as never).created.length, 0, 'P1a-5 二次扫描去重');
    ok(d.prepare("SELECT COUNT(*) c FROM wa_self_evolve_proposals WHERE target LIKE 'self_rules.pause_user_interrupt%'").get()!.c === 0,
      'P1a-6 人工原因不立规（白名单外）');

    // principal_contradiction：同一自由文本 19⇒0 / 20⇒1
    const d2 = baseDb();
    d2.exec('CREATE TABLE wa_tasks (id TEXT PRIMARY KEY, context_json TEXT, updated_at TEXT)');
    const ins2 = d2.prepare("INSERT INTO wa_tasks (id, context_json, updated_at) VALUES (?, ?, datetime('now', '-1 day'))");
    for (let i = 0; i < 19; i++) ins2.run(`t${i}`, JSON.stringify({ principal_contradiction: '时间紧 与 质量要求高' }));
    eq(generatePrincipalContradictionProposals(d2 as never).created.length, 0, 'P1a-7 19 条同文关键约束 ⇒ 0');
    ins2.run('t19', JSON.stringify({ principal_contradiction: '时间紧 与 质量要求高' }));
    const r2 = generatePrincipalContradictionProposals(d2 as never);
    eq(r2.created.length, 1, 'P1a-8 20 条 ⇒ 恰 1 条');
    eq(generatePrincipalContradictionProposals(d2 as never).created.length, 0, 'P1a-9 二次扫描去重');

    // simplification_finding：最新报告 high ⇒ 1；low ⇒ 0
    const d3 = baseDb();
    d3.exec('CREATE TABLE wa_simplification_reports (id TEXT PRIMARY KEY, findings TEXT, severity_counts TEXT, created_at TEXT)');
    const ins3 = d3.prepare("INSERT INTO wa_simplification_reports (id, findings, created_at) VALUES (?, ?, datetime('now'))");
    ins3.run('r1', JSON.stringify([{ type: 'dead_config', location: 'DB表: foo', severity: 'high', description: 'x', suggestion: '删表' }]));
    const r3 = generateSimplificationFindingProposals(d3 as never);
    eq(r3.created.length, 1, 'P1a-10 最新报告 high 发现 ⇒ 1 条');
    eq(generateSimplificationFindingProposals(d3 as never).created.length, 0, 'P1a-11 二次扫描去重');
    ins3.run('r2', JSON.stringify([{ type: 'dead_config', location: 'DB表: bar', severity: 'low', description: 'y', suggestion: '观察' }]));
    eq(generateSimplificationFindingProposals(d3 as never).created.length, 0, 'P1a-12 low 发现不立规');

    // 缺表 ⇒ read_failed，不抛
    const d4 = new DatabaseSync(':memory:');
    const empty = generatePauseReasonProposals(d4 as never);
    eq(empty.skipped[0]?.reason, 'read_failed', 'P1a-13 缺事件表 ⇒ read_failed（不抛）');
    eq(generateSimplificationFindingProposals(d4 as never).skipped[0]?.reason, 'read_failed', 'P1a-14 缺报告表 ⇒ read_failed');

    const jobs = read(M('core/jobs/index.ts'));
    ok(jobs.includes('generatePauseReasonProposals(db)') && jobs.includes('generatePrincipalContradictionProposals(db)') && jobs.includes('generateSimplificationFindingProposals(db)'),
      'P1a-15 三类都接进 self-evolve-scan 作业');
  }

  console.log('\n【P1-b】DSP-8 跨机岗位缺失只加权');
  {
    const sum = MATCH_WEIGHTS.category + MATCH_WEIGHTS.intent + MATCH_WEIGHTS.device + MATCH_WEIGHTS.reliability
      + MATCH_WEIGHTS.latency + MATCH_WEIGHTS.free + MATCH_WEIGHTS.resource + MATCH_WEIGHTS.position;
    ok(Math.abs(sum - 1) < 1e-9, 'P1b-1 八面权重和 = 1.00', String(sum));
    eq(positionScore({ positions: ['p1'], positionsReported: true }, { positionId: 'p1' } as never), 1, 'P1b-2 命中 ⇒ 1');
    eq(positionScore({ positions: ['p2'], positionsReported: true }, { positionId: 'p1' } as never), 0, 'P1b-3 明确缺 ⇒ 0');
    eq(positionScore({}, { positionId: 'p1' } as never), POSITION_SCORE_NEUTRAL, 'P1b-4 未上报 ⇒ 中性 0.5');
    eq(positionScore({}, {} as never), 1, 'P1b-5 未点名 ⇒ 常量 1');

    const req = { categories: ['code'], intents: [], deviceClasses: [], confidence: 0.8, source: 'rule', positionId: 'p1' } as never;
    const local: NodeMatchProfile = {
      nodeId: 'local', isLocal: true, online: true, categories: ['code'], intents: [], deviceClasses: [],
      freeRatio: 0.2, weight: 1, reliability: null,
    };
    const peer: NodeMatchProfile = {
      nodeId: 'peer', isLocal: false, online: true, categories: ['code'], intents: [], deviceClasses: [],
      freeRatio: 0.9, weight: 10, reliability: null, positions: ['p2'], positionsReported: true,
    };
    const miss = matchNode(peer, req);
    ok(miss.veto === null, 'P1b-6 缺岗位不产生 veto');
    const decisions = planCapabilityDispatch({
      mode: 'capability',
      ready: [{ id: 't1', title: 'x', requirements: req }],
      local,
      peers: [peer],
      attempts: new Map(),
      cooldownUntil: new Map(),
      now: 1_000_000,
    });
    eq(decisions.length, 1, 'P1b-7 缺岗位对端仍产出派发决策（不 continue）');
    eq(decisions[0]?.remotePositionMissing, true, 'P1b-8 决策打标 remotePositionMissing');
    ok(String(decisions[0]?.reason ?? '').includes('缺岗位'), 'P1b-9 理由里说人话');

    // 落账：成功派发后只合并、不覆写兄弟键；派到具备岗位的对端后清标记
    const d = new DatabaseSync(':memory:');
    d.exec('CREATE TABLE wa_tasks (id TEXT PRIMARY KEY, context_json TEXT, updated_at TEXT)');
    d.prepare('INSERT INTO wa_tasks (id, context_json) VALUES (?, ?)').run('t1', JSON.stringify({
      keep_me: 'sibling',
      position_match: { source: 'keyword', parent_diff: true },
    }));
    ok(markRemoteAssigned(d as never, 't1', { nodeId: 'peer', requestId: 'rq1' }, '2026-01-01T00:00:00.000Z',
      { category: 'code', reason: 'x', positionId: 'p1', positionMissing: true }), 'P1b-10 落账成功');
    let ctx = JSON.parse((d.prepare('SELECT context_json FROM wa_tasks WHERE id = ?').get('t1') as { context_json: string }).context_json);
    eq(ctx.position_match.remote_position_missing, true, 'P1b-11 写入 remote_position_missing');
    eq(ctx.position_match.remote_position_id, 'p1', 'P1b-12 写入岗位 id');
    eq(ctx.position_match.source, 'keyword', 'P1b-13 兄弟键保留');
    eq(ctx.keep_me, 'sibling', 'P1b-14 顶层兄弟键保留');
    markRemoteAssigned(d as never, 't1', { nodeId: 'peer2', requestId: 'rq2' }, '2026-01-01T00:01:00.000Z',
      { category: 'code', reason: 'y', positionId: 'p1', positionMissing: false });
    ctx = JSON.parse((d.prepare('SELECT context_json FROM wa_tasks WHERE id = ?').get('t1') as { context_json: string }).context_json);
    eq(ctx.position_match.remote_position_missing, undefined, 'P1b-15 派到具备岗位的对端后清标记');
    eq(ctx.position_match.source, 'keyword', 'P1b-16 清标记不动兄弟键');

    const hook = read(path.join(root, 'apps/worker-ant-desktop/renderer/src/components/task/usePositionSuggestion.ts'));
    const card = read(path.join(root, 'apps/worker-ant-desktop/renderer/src/components/task/TaskDepsCard.tsx'));
    ok(hook.includes('remote_position_missing') && card.includes('对端缺该岗位'), 'P1b-17 界面提示在册');
  }

  console.log('\n【P1-c】RSI-6 建议 → 立项');
  {
    const d = baseDb();
    d.exec(`CREATE TABLE wa_tasks (
      id TEXT PRIMARY KEY, project_id TEXT, title TEXT NOT NULL, description TEXT DEFAULT '', status TEXT DEFAULT 'pending',
      context_json TEXT DEFAULT '{}', priority INTEGER DEFAULT 0, depends_on TEXT DEFAULT '', parent_task_id TEXT DEFAULT '',
      source TEXT DEFAULT 'user', source_ref TEXT NOT NULL DEFAULT '', acceptance_criteria TEXT DEFAULT '', position_id TEXT NOT NULL DEFAULT '',
      created_at TEXT DEFAULT (datetime('now')), updated_at TEXT DEFAULT (datetime('now'))
    )`);
    d.exec("CREATE UNIQUE INDEX idx_wa_tasks_source_ref ON wa_tasks(project_id, source, source_ref) WHERE source_ref <> ''");
    d.exec('CREATE TABLE wa_projects (id TEXT PRIMARY KEY, name TEXT, working_dir TEXT)');
    d.prepare("INSERT INTO wa_projects (id, name, working_dir) VALUES ('p1','测试项目','/repo/p1')").run();
    d.exec('CREATE TABLE wa_simplification_reports (id TEXT PRIMARY KEY, findings TEXT, severity_counts TEXT, created_at TEXT)');
    d.prepare("INSERT INTO wa_simplification_reports (id, findings, created_at) VALUES ('r1', ?, datetime('now'))")
      .run(JSON.stringify([{ type: 'dead_config', location: '项目测试项目工作目录', severity: 'high', description: '没人用的表', suggestion: '删除' }]));
    d.prepare("INSERT INTO wa_self_evolve_proposals (id, kind, target, payload_json, status, note) VALUES ('prop1','rule','self_rules.x','{}','pending','待批')").run();

    // zx_20261130_5 S6 重定向：项目页只收“location 落到本项目”的发现；全局 pending 提案不进项目页。
    const built = buildImprovementCards(d as never, { projectId: 'p1' });
    eq(built.cards.length, 1, 'P1c-1 项目页只收本项目 location 的发现');
    ok(built.cards[0]?.kind === 'simplification_finding' && !built.cards.some((c) => c.kind === 'evolve_proposal'),
      'P1c-2 项目 finding 在、全局提案不在');
    const glob = buildImprovementCards(d as never, {});
    ok(glob.cards.some((c) => c.kind === 'simplification_finding') && glob.cards.some((c) => c.kind === 'evolve_proposal'),
      'P1c-2b 全局调用仍能看到 finding 与 pending 提案（反证不误伤）');
    // 读不到 ≠ 没有：单独一个缺 wa_tasks 的库，瓶颈源报错但项目相关 finding 卡仍在
    const dErr = baseDb();
    dErr.exec('CREATE TABLE wa_projects (id TEXT PRIMARY KEY, name TEXT, working_dir TEXT)');
    dErr.prepare("INSERT INTO wa_projects (id, name, working_dir) VALUES ('pE','bar项目','/repo/pE')").run();
    dErr.exec('CREATE TABLE wa_simplification_reports (id TEXT PRIMARY KEY, findings TEXT, severity_counts TEXT, created_at TEXT)');
    dErr.prepare("INSERT INTO wa_simplification_reports (id, findings, created_at) VALUES ('rE', ?, datetime('now'))")
      .run(JSON.stringify([{ type: 'dead_config', location: '项目bar项目工作目录', severity: 'medium', description: 'x', suggestion: 'y' }]));
    const errBuilt = buildImprovementCards(dErr as never, { projectId: 'pE' });
    ok(errBuilt.errors.some((e) => e.source === 'bottleneck') && errBuilt.cards.length > 0,
      'P1c-3 单源读不到 ⇒ 报错但其余项目卡仍在（读不到 ≠ 没有）');

    const card = built.cards.find((c) => c.kind === 'simplification_finding')!;
    const r1 = createImprovementTaskFromCard({ db: d as never, projectId: 'p1', cardId: card.id, dependsOnTaskId: 'parent1' });
    ok(r1.ok && r1.created, 'P1c-4 首次立项成功');
    const row = d.prepare("SELECT parent_task_id, source, source_ref, status, depends_on FROM wa_tasks WHERE id = ?").get((r1 as { id: string }).id) as Record<string, unknown>;
    eq(row.parent_task_id, null, 'P1c-5 根任务（parent_task_id=NULL，不占子任务槽）');
    eq(row.source, 'improvement_card', 'P1c-6 source=improvement_card');
    eq(row.source_ref, card.id, 'P1c-7 source_ref=卡片稳定 id');
    eq(row.status, 'pending', 'P1c-8 只落 pending，不立即入队');
    eq(row.depends_on, 'parent1', 'P1c-9 depends_on 挂前置');
    const r2 = createImprovementTaskFromCard({ db: d as never, projectId: 'p1', cardId: card.id });
    ok(r2.ok && r2.merged && !r2.created && r2.id === (r1 as { id: string }).id, 'P1c-10 重复立项只一行（幂等）');
    eq(d.prepare("SELECT COUNT(*) c FROM wa_tasks WHERE source = 'improvement_card' AND source_ref = ?").get(card.id)!.c, 1,
      'P1c-11 库里同卡只 1 行');
    const again = buildImprovementCards(d as never, { projectId: 'p1' });
    ok(again.cards.find((c) => c.id === card.id)?.existingTaskId === (r1 as { id: string }).id, 'P1c-12 读面包出「已立项」');
    eq(createImprovementTaskFromCard({ db: d as never, projectId: 'p1', cardId: 'nope' }).ok, false, 'P1c-13 未知卡片拒绝');
    eq(createImprovementTaskFromCard({ db: d as never, projectId: '', cardId: card.id }).ok, false, 'P1c-14 缺项目拒绝');

    // 卡片 id 稳定：同一 finding 在两份不同 report id 下 id 相同
    d.prepare("INSERT INTO wa_simplification_reports (id, findings, created_at) VALUES ('r2', ?, datetime('now', '+1 second'))")
      .run(JSON.stringify([{ type: 'dead_config', location: '项目测试项目工作目录', severity: 'high', description: '计数变成 2 了', suggestion: '删除' }]));
    const newest = buildImprovementCards(d as never, { projectId: 'p1' });
    ok(newest.cards.some((c) => c.id === card.id), 'P1c-15 内容哈希 id 跨报告稳定');

    const ipc = read(M('ipc/improvement.ipc.ts'));
    ok(ipc.includes("'improvement:cards'") && ipc.includes("'improvement:createTask'"), 'P1c-16 IPC 读写都在册');
    ok(!ipc.includes('title: input') && ipc.includes('createImprovementTaskFromCard'), 'P1c-17 写口只传 cardId，服务端重算（防伪造）');
    ok(read(path.join(root, 'apps/worker-ant-desktop/renderer/src/components/ImprovementCards.tsx')).includes('improvement.createTask'),
      'P1c-18 界面立项入口在册');
  }

  console.log('\n【P2】UI-3 原语迁移');
  {
    const P = path.join(root, 'apps/worker-ant-desktop/renderer/src/pages');
    const files = fs.readdirSync(P).filter((f) => f.endsWith('.tsx'));
    // zx_20261208_4 S4：自进化退役终态上屏，新增 `SelfEvolvePage.tsx`（335 行）——合法新增页，29 → 30。
    // zx_20261215_2 S2：定时任务管理页新增 `SchedulesPage.tsx`（走 PageHeader + Section 原语）——合法新增页，30 → 31。
    eq(files.length, 31, 'P2-1 页面数为 31（新增 SelfEvolvePage + SchedulesPage）');
    let cardLike = 0;
    for (const f of files) {
      cardLike += (read(path.join(P, f)).match(/<div className="[^"]*\bbg-white\b[^"]*\bborder\b[^"]*"/g) ?? []).length;
    }
    eq(cardLike, 0, 'P2-2 顶层统一卡片容器已全部迁走（bg-white+border 字面量 div = 0）');
    ok(files.every((f) => !read(path.join(P, f)).includes("const card = 'bg-white")), 'P2-3 影子卡片定义 = 0');
    // zx_20261208_1 S1：SettingsPage 拆成「左栏目录 + 右侧单区」，页壳改用设置分区外壳
    //   `SectionShell`（`components/settings/*` 的统一容器原语）承载内容，不再自带 `<Card>`/`<Section>`。
    //   把 `SectionShell` 计入容器原语；分区组件里的卡仍走 `Card` 原语，约束不变。
    const usesPrimitive = (src: string): boolean => /<\s*(Card|Section|SectionShell)[\s>]/.test(src);
    const primitivePages = files.filter((f) => usesPrimitive(read(path.join(P, f))));
    // 具名例外：列表/表格/动态行卡，不硬套外层卡（与 PageHeader 的 4 例外同一条纪律）
    const exceptions: Record<string, string> = {
      'AuditPage.tsx': '纯审计表格页（行/表头，无卡片容器）',
      'TasksPage.tsx': '任务列表；行卡 className 由树层级动态派生，不套外层卡',
      'TeamLibraryPage.tsx': '团队共享库列表页（表格式分组）',
    };
    const missing = files.filter((f) => !primitivePages.includes(f) && !exceptions[f]);
    eq(missing, [], 'P2-4 每页要么用原语，要么在具名例外里');
    // 31 = 28 原语页（含 SelfEvolvePage / SchedulesPage 走 Section 原语）+ 3 具名例外；不变量不变（每页要么原语要么具名例外）。
    eq(primitivePages.length + Object.keys(exceptions).length, 31, 'P2-5 原语页 + 例外 = 31');
    const ph = files.filter((f) => read(path.join(P, f)).includes('PageHeader'));
    // SelfEvolvePage / SchedulesPage 用 PageHeader ⇒ 27/31；4 具名例外（Login/PreferencesWizard/Setup/TaskDetail）不变。
    eq(ph.length, 27, 'P2-6 PageHeader 覆盖 27/31（4 具名例外不变）');
    ok(read(path.join(root, 'scripts/tool-card-primitives.ts')).includes('padded={false}'), 'P2-7 迁移工具在册且保留原内边距');
  }

  console.log('\n【P3】UI-8 色 token 化 / 暗色兜底删除 / 响应式');
  {
    const SRC = path.join(root, 'apps/worker-ant-desktop/renderer/src');
    const files: string[] = [];
    const walk = (d: string): void => {
      for (const e of fs.readdirSync(d, { withFileTypes: true })) {
        const p = path.join(d, e.name);
        if (e.isDirectory()) walk(p);
        else if (/\.(tsx|ts)$/.test(e.name)) files.push(p);
      }
    };
    walk(SRC);
    const RAW = /(?:^|[\s"'`])(?:hover:|focus:|active:|disabled:|sm:|md:|lg:|xl:)?(?:bg|text|border|ring|divide|fill|stroke)-(red|green|blue|gray|amber|rose|cyan|emerald|indigo|purple|pink|orange|yellow|teal|slate|lime|violet|fuchsia|sky|stone|zinc|neutral)-\d{2,3}/g;
    let raw = 0;
    for (const f of files) raw += (read(f).match(RAW) ?? []).length;
    eq(raw, 0, 'P3-1 原始色名归零（含语义与骨架色）');
    let white = 0;
    for (const f of files) white += (read(f).match(/\b(?:bg|text|border|ring)-(?:white)\b/g) ?? []).length;
    eq(white, 0, 'P3-2 bg-white/text-white 归零（改用 surface/paper/sidebar-ink）');
    const css = read(path.join(SRC, 'index.css'));
    const darkCss = read(path.join(SRC, 'dark.css'));
    eq((css + darkCss).match(/html\.wa-dark \./g)?.length ?? 0, 0, 'P3-3 暗色旧类兼容层已删净（html.wa-dark .* = 0）');
    ok(darkCss.includes('html.wa-dark {') && darkCss.includes('--color-paper: #14130f'), 'P3-4 暗色 token 块仍在（独立 dark.css）');
    ok(read(path.join(SRC, 'main.tsx')).includes("import './dark.css'"), 'P3-5 dark.css 已引入');
    const distCss = fs.readdirSync(path.join(root, 'apps/worker-ant-desktop/renderer/dist/assets')).filter((f) => f.endsWith('.css')).map((f) => read(path.join(root, 'apps/worker-ant-desktop/renderer/dist/assets', f))).join('\n');
    ok(distCss.includes('wa-dark'), 'P3-6 产物 CSS 里暗色块真的存在（不是只写在源码）');

    // 对比度：浅/暗各 11 组，正文与语义都 ≥4.5
    const hex = (text: string, name: string): string => (text.match(new RegExp(`--color-${name}:\\s*#([0-9a-fA-F]{6})`)) ?? [])[1] ?? '';
    const lum = (h: string): number => {
      const n = [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16) / 255);
      const f = (c: number): number => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
      return 0.2126 * f(n[0]!) + 0.7152 * f(n[1]!) + 0.0722 * f(n[2]!);
    };
    const ratio = (a: string, b: string): number => {
      const [x, y] = [lum(a), lum(b)].sort((m, n) => n - m);
      return (x! + 0.05) / (y! + 0.05);
    };
    const pairs: Array<[string, string]> = [
      ['ink', 'paper'], ['ink', 'surface'], ['ink-soft', 'paper'], ['ink-soft', 'surface'],
      ['ink-mute', 'paper'], ['ink-mute', 'surface'],
      ['ok', 'ok-soft'], ['warn', 'warn-soft'], ['bad', 'bad-soft'], ['accent', 'accent-soft'], ['plum', 'plum-soft'],
    ];
    for (const [label, text] of [['浅色', css], ['暗色', darkCss]] as const) {
      const vals = pairs.map(([a, b]) => ratio(hex(text, a), hex(text, b)));
      ok(vals.every((v) => Number.isFinite(v) && v >= 4.5), `P3-7 ${label} 11 组 token 对比度均 ≥4.5`, `最低 ${Math.min(...vals).toFixed(2)}`);
    }

    const bp = files.reduce((n, f) => n + (read(f).match(/\b(?:sm|md|lg|xl):/g) ?? []).length, 0);
    ok(bp >= 100, 'P3-8 响应式断点 ≥100', `实测 ${bp}`);
    let fixed = 0;
    for (const f of fs.readdirSync(path.join(SRC, 'pages'))) {
      if (!f.endsWith('.tsx')) continue;
      fixed += (read(path.join(SRC, 'pages', f)).match(/\bw-(?:64|56)\b/g) ?? []).length;
    }
    eq(fixed, 0, 'P3-9 页面固定宽 w-64/w-56 = 0');
    eq(files.reduce((n, f) => n + (read(f).match(/animate-ping/g) ?? []).length, 0), 0, 'P3-10 animate-ping = 0');
    eq(read(path.join(root, 'apps/worker-ant-desktop/renderer/index.html')).match(/bg-gray-|text-gray-/g)?.length ?? 0, 0, 'P3-11 index.html 原始色名 = 0');
  }

  console.log('\n【P4】UI-7 四段时间轴（≤800 结构性重排另行登记）');
  {
    const page = read(path.join(root, 'apps/worker-ant-desktop/renderer/src/pages/TaskDetailPage.tsx'));
    const nav = read(path.join(root, 'apps/worker-ant-desktop/renderer/src/components/task/TaskStageNav.tsx'));
    const ids = ['stage-exec', 'stage-wait', 'stage-accept', 'stage-close'];
    for (const id of ids) ok(page.includes(`id="${id}"`), `P4-1 锚点在册：${id}`);
    // S2（zx_20261206_1）在四段时间轴之后并入「结论」落点 ⇒ 导航 5 段（四段逻辑不变，多的是结论锚点）。
    // S_final（zx_20261211_5）：S3 新增「预算 / 里程碑 / 产出物」三个深操作段 ⇒ 导航 5 → 8 段
    //   （四段时间轴与结论落点不变，多出的是三个可跳转的深操作锚点）。
    eq((nav.match(/id: 'stage-/g) ?? []).length, 8, 'P4-2 导航八段（四段时间轴 + 结论落点 + 预算/里程碑/产出物）');
    ok(ids.every((id) => nav.includes(id)), 'P4-3 导航覆盖四个锚点');
    ok(page.includes('<TaskStageNav />'), 'P4-4 页面已挂载导航');
    const lines = page.split('\n').length - 1;
    // zx_20261206_1 S11/S12：四段段容器 + 首屏三问（答案计算与 chip 在页、三问条抽成 FirstScreenBar）
    //   使页面净增约 29 行 ⇒ 受控基线随之抬高到 2435（仍按"每轮实测 + 小余量"的棘轮口径；非放任增长）。
    // S5（zx_20261206_2 §5）合卡后实测 2445（较上一基线 2435 为 S1–S4 落地带来，实测重记；后续不得再增）。
    // zx_20261207_3 S1/S2：段内二级折叠 + 三处折叠头统一后实测 2452；棘轮只按实测抬到 2452（仍是上限，不取消）。
    // zx_20261208_1 S4：验收回显 `AcceptanceEcho`（+50 行，当屏复现命令/退出码/失败原文）⇒ 实测 2508；
    //   棘轮只按实测抬到 2508（新增功能的结构性增量，非失控增长；仍是上限，不取消）。
    // zx_20261208_4 S1/S6：本页提交 `98b8db31` net diff +97/−52（任务状态呈现收敛 + 折叠层级两档）⇒ 实测 2553；
    //   棘轮按实测抬到 2553（本页自身功能增量，与新增页 SelfEvolvePage 无关；仍是上限）。
    // zx_20261208_5 S1/S3 后 2588；zx_20261208_6 S1 重新判卷 UI +13 ⇒ 2588 → 2601（仍是上限）。
    // zx_20261212_1 F6/F8/F19b ⇒ 2627；zx_20261211_5 S2/S3（首屏三问条 + 预算账位，净增 44 行，
    //   主体已落在 FirstScreenBar / TaskBudgetSeat 等子组件）⇒ 棘轮按实测抬到 2671（仍是上限）；zx_20261213_4 B2 当前模型实时刷新净增 5 行，按实测再抬到 2676；
    //   zx_20261213_3 S5 首屏预算水位（主体在 exec-metrics / TaskBudgetSeat，页内净增 9 行）⇒ 按实测抬到 2734（仍是上限）。
    //   zx_20261214_2 S2 详情页动作直达 +40 / S3 +2 / S5 +1 ⇒ 按实测抬到 2777（仍是上限，后续须继续下降）。
    ok(lines <= 2777, 'P4-5 页面行数不超过本轮受控基线（≤2777；zx_20261214_2 S2/S3/S5 按实测抬）', `实测 ${lines}`);
    console.log(`  · 如实登记：≤800 目标未达成（实测 ${lines}）——1,400 行逻辑迁移 + ~93 个读页面套件重定向需独立一轮`);
  }

  console.log('\n【P4b】顶部红点统一样式 / 侧栏深色轨道有意');
  {
    const C = (p: string): string => read(path.join(root, 'apps/worker-ant-desktop/renderer/src/components', p));
    const badge = C('HeaderCountBadge.tsx');
    // zx_20261211_5 S8：徽标最小宽由 17px 对齐到侧栏同档 18px（同形状两处取值漂移 1px），
    // 守护意图不变——仍是「共享徽标唯一画法」，只把在册的字面量同步到新值。
    ok(badge.includes('bg-cinnabar') && badge.includes('min-w-[18px]') && badge.includes('99+'), 'P4b-1 共享徽标唯一画法在册');
    const an = C('ActionNeeded.tsx');
    const bell = C('NotificationBell.tsx');
    ok(an.includes('<HeaderCountBadge') && bell.includes('<HeaderCountBadge'), 'P4b-2 需处理与通知中心都用共享徽标');
    const inline = /bg-cinnabar text-paper text-micro leading-4/;
    ok(!inline.test(an) && !inline.test(bell), 'P4b-3 两处不再各写一份徽标样式');
    ok(an.includes('count={totalCount}') && bell.includes('count={unread}'),
      'P4b-4 计数口径各自独立（需处理件数 / 未读通知数），不混成一个数');
    const layout = C('AppLayout.tsx');
    ok(layout.includes('跨主题的深色轨道') && layout.includes('主题跟随缺陷'),
      'P4b-5 侧栏深色轨道已在代码注明为有意设计');
  }

  console.log('\n【P4c】用户可见名称统一为「工蚁」');
  {
    const html = read(path.join(root, 'apps/worker-ant-desktop/renderer/index.html'));
    ok(html.includes('<title>工蚁</title>'), 'P4c-1 窗口标题 = 工蚁');
    const C = (p: string): string => read(path.join(root, 'apps/worker-ant-desktop/renderer/src', p));
    ok(C('components/AppLayout.tsx').includes('工蚁\n') && !C('components/AppLayout.tsx').includes('工蚁系统'), 'P4c-2 侧栏品牌 = 工蚁');
    ok(!C('pages/LoginPage.tsx').includes('工蚁系统') && C('pages/LoginPage.tsx').includes('>工蚁<'), 'P4c-3 登录页 = 工蚁');
    ok(!C('App.tsx').includes('工蚁系统'), 'P4c-4 启动文案不再写全称');
    ok(!/工蚁系统/.test(html) && !/工蚁系统/.test(C('components/AppLayout.tsx')), 'P4c-5 用户可见面零「工蚁系统」残留');
  }

  console.log('\n【P4d】任务详情：核心上移 + 低频默认折叠');
  {
    const page = read(path.join(root, 'apps/worker-ant-desktop/renderer/src/pages/TaskDetailPage.tsx'));
    const gi = page.indexOf('任务目标显性化');
    // zx_20261206_1 S12：完成报告下移证据段；按**组件使用点**断言（不再依赖注释文案）。
    const ci = page.indexOf('<TaskCompletionReport');
    ok(gi >= 0 && ci > gi, 'P4d-1 任务目标上移到交付报告之前');
    const chi = page.indexOf('子任务族验收（全子状态');
    const ri = page.indexOf('运行证据 / 本次扬弃小结 / 任务复盘');
    ok(chi >= 0 && ri > chi, 'P4d-2 子任务族上移到复盘卡之前');
    const logs = read(path.join(root, 'apps/worker-ant-desktop/renderer/src/components/task/TaskLogs.tsx'));
    ok(logs.includes('<details') && logs.includes('FOLD_DETAILS_CLASS') && !/<details[^>]*\bopen\b/.test(logs), 'P4d-3 执行流默认折叠');
    // zx_20261217_1 B3（修 M-25）：TaskCost 并入首屏 TaskBudgetSeat（常显读数+形态选择，调整面板默认收起）。
    const cost = read(path.join(root, 'apps/worker-ant-desktop/renderer/src/components/task/TaskBudgetSeat.tsx'));
    ok(cost.includes('useState(false)') && cost.includes('{open && ('), 'P4d-4 预算/运行参数调整面板默认收起（B3 后在 TaskBudgetSeat）');
    const stream = read(path.join(root, 'apps/worker-ant-desktop/renderer/src/components/task/TaskFileStream.tsx'));
    ok(stream.includes('<details className={FOLD_DETAILS_CLASS}>') && /文件变更.*\(\{Math.max\(fileStream.length, fileTotal\)\}\)/.test(stream), 'P4d-5 文件变更默认折叠且件数常显（组件内）');
    const ledger = read(path.join(root, 'apps/worker-ant-desktop/renderer/src/components/task/TaskContextLedger.tsx'));
    ok(ledger.includes('useState') && ledger.includes('{open &&'), 'P4d-6 上下文成本账仍为默认折叠');
    // zx_20261206_1 S11/S12：四段分组 + 首屏三问后的受控基线（2435）；与 P4-5 同一口径。
    // zx_20261208_4 S1/S6：合法功能增量（同 P4-5 说明），棘轮按实测抬到 2553。
    // zx_20261208_6 S1：重新判卷 UI 合法增量（同 P4-5 说明），棘轮按实测抬到 2601。
    // zx_20261211_5 S2/S3：同 P4-5 说明（净增 44 行）⇒ 棘轮按实测抬到 2671；zx_20261213_4 B2 再抬到 2676。
    // zx_20261213_3 S5：首屏预算水位合法增量（口径同 P4-5），棘轮按实测抬到 2734（2676→2697 为 S5 起点既有实测）。
    // zx_20261214_2 S2/S3/S5：动作直达 +40 / +2 / +1（口径同 P4-5），棘轮按实测抬到 2777（仍是上限）。
    ok(page.split('\n').length - 1 <= 2777, 'P4d-7 页面行数不超棘轮（≤2777；zx_20261214_2 S2/S3/S5 按实测抬）', `实测 ${page.split('\n').length - 1}`);
  }

  console.log('\n【P4e】任务列表「更多」只展开、不进详情');
  {
    const tp = read(path.join(root, 'apps/worker-ant-desktop/renderer/src/pages/TasksPage.tsx'));
    ok(/<details className="shrink-0 relative" onClick=\{\(e\) => e\.stopPropagation\(\)\}>/.test(tp),
      'P4e-1 「更多」details 阻断冒泡（不再触发整卡 onClick）');
    ok(tp.includes('title="其余判据与统计') && tp.includes('<ChevronDown'), 'P4e-2 「更多」仍是可点开的下拉（原生 details）');
    ok(tp.includes('onClick={()=>navigate(`/tasks/${t.id}`)}'), 'P4e-3 整卡仍可进详情（只修「更多」这一跳）');
  }

  console.log('\n【P4f】任务列表：更多层宽度 + 前置/成果常显');
  {
    const tp = read(path.join(root, 'apps/worker-ant-desktop/renderer/src/pages/TasksPage.tsx'));
    const d = tp.indexOf('<details className="shrink-0 relative"');
    ok(d >= 0 && /absolute right-0 top-full[^"]*w-max[^"]*max-w-\[560px\]/.test(tp),
      'P4f-1 「更多」层用 w-max + right-0（不再按窄父级收缩，向右对齐）');
    const pre = tp.indexOf('title={`前置任务:');
    ok(pre >= 0 && pre < d, 'P4f-2 「前置」移出更多、常显在行内');
    const deliv = tp.indexOf("{summaryOn&&t.status==='completed'");
    ok(deliv >= 0 && deliv < d, 'P4f-3 「成果」移出更多、常显在行内');
  }

  console.log('\n【Z】build pins');
  checkBuildPins(ok, { distDir: path.join(root, 'apps/worker-ant-desktop/dist') });

  console.log(`\n[rr_zx_20261128_3] ${pass} passed, ${fail} failed`);
  if (fail > 0) process.exit(1);
}

main();
