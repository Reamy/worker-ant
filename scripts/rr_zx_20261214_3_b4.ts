/**
 * zx_20261214_3 B4 受控回归：收口质量门 M8（父题面落点） + M12（部分读取提示）。
 *
 * 分组：
 *   A M8：理论/参考段按标题跳过；标签取完整分句（不硬截 8 字）；重叠 bigram 覆盖首尾；
 *          残句不再当硬要求；真未落点（量子计算）仍报且列全；全覆盖 ⇒ 无 parent_requirement。
 *   B M8 静态：重叠 bigram（i += 1）、非 8 字硬切、label.length < 3 仍在、上限 50。
 *   C M12：paginateReadFile 切片结果；readonlyTools 显式切片入册 / 越界读不清标记 /
 *          多段拼齐全文出册 / 只读尾段仍告警 / 小文件整读不入册。
 *   D M12 收口端到端：真 buildTools 的 read_file 部分读 + finalize_task，WARN 含
 *          已读区间 / 总行数 / 续读 offset，且保留原文案与尾注。
 *   E M12 静态：coverage 字段注入、readonly 覆盖判定、finalize WARN 接线。
 *
 * 纪律：零网络 / 零 electron / 零 better-sqlite3（node:sqlite 内存库 + 临时文件）；
 *       断言文案不写失败字形；轮次标识不写字面量。
 */
import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { stripKeepingLines } from './lib/rr-pins.js';
import { lintPlanDoc } from '../apps/worker-ant-desktop/src/main/core/plan-doc-lint.js';
import { paginateReadFile } from '../apps/worker-ant-desktop/src/main/core/tool-guards.js';
import { readonlyTools } from '../apps/worker-ant-desktop/src/main/core/tools/readonly.js';
import { buildTools } from '../apps/worker-ant-desktop/src/main/core/agent-executor.js';

const ROOT = path.join(__dirname, '..');

let pass = 0;
let fail = 0;
function ok(cond: boolean, label: string, detail?: string): void {
  if (cond) { pass++; console.log(`  PASS ${label}${detail ? ` — ${detail}` : ''}`); }
  else { fail++; console.error(`  FAIL ${label}${detail ? ` — ${detail}` : ''}`); }
}
function eq(actual: unknown, expect: unknown, label: string): void {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expect);
  ok(a === e, label, `${a} vs ${e}`);
}

const readCode = (rel: string): string => stripKeepingLines(fs.readFileSync(path.join(ROOT, rel), 'utf-8')).join('\n');

type ToolBag = Record<string, { execute: (a: unknown) => Promise<string> }>;
type Coverage = Map<string, { totalLines: number; ranges: Array<[number, number]> }>;

/* ── 夹具 schema（照抄 rr_zx_20261027_1，供 buildTools 的 finalize_task 使用） ── */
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
const mkdb = (): AnyDb => {
  const d = new DatabaseSync(':memory:');
  d.exec(SCHEMA);
  return d as unknown as AnyDb;
};
const addTask = (db: AnyDb, id: string, status: string, title: string): void => {
  db.prepare(`INSERT INTO wa_tasks (id, project_id, parent_task_id, title, description, status, depends_on, source, context_json)
              VALUES (?, 'p', '', ?, '', ?, '', 'test', '{}')`).run(id, title, status);
};
const addConv = (db: AnyDb, taskId: string, role: string, content: string): void => {
  db.prepare("INSERT INTO wa_task_conversations (id, task_id, role, content, token_count) VALUES (lower(hex(randomblob(16))), ?, ?, ?, 0)")
    .run(taskId, role, content);
};

/* ── A M8：父题面落点（理论与残句不再误报；真缺仍报） ─────────────── */

function sectionA(): void {
  console.log('\n【A】M8 父题面落点：节过滤 / 完整标签 / 重叠 bigram');
  const parent = [
    '一、理论支撑与参考框架',
    '- 柏拉图《理想国》',
    '- 亚里士多德《形而上学》',
    '- 康德《纯粹理性批判》',
    '- 维特根斯坦《逻辑哲学论》',
    '二、其他背景',
    '- 参考 柏拉图 与 亚里士多德 的对话体',
    '四、交付要求',
    '- **类人类长期记忆** 与知识沉淀',
    '- 能够准确且有效的管理任务的执行步数和对话轮次',
    '- 各工蚁桌面端能够通过 ANS 了解环境',
    '- 支持量子计算模块扩展',
  ].join('\n');
  const plan = [
    '# 方案',
    '> 里程碑编号：S1',
    '### S1 · 甲',
    '- 目标：实现类人类长期记忆；记录执行步数与对话轮次；各工蚁桌面端经 ANS 了解环境。',
    '- 反例：当前无长期记忆，步数与轮次不可查询。',
    '- 验收判据：上述能力可核对。',
  ].join('\n');

  const issue = lintPlanDoc(plan, { parentDescription: parent, rootPlan: true }).find((i) => i.code === 'parent_requirement');
  ok(!!issue, 'A1 真缺「支持量子计算模块扩展」⇒ 报 parent_requirement');
  const msg = issue?.message ?? '';
  ok(/父题面 1 项未检出落点/.test(msg), 'A2 未落点计数为 1（不是 34 条理论名单）', msg.slice(0, 160));
  ok(msg.includes('量子') && msg.includes('支持量子计算模块扩展'),
    'A3 真未落点列出完整短语标签（非半句垃圾）', msg.slice(0, 160));
  ok(!msg.includes('柏拉图') && !msg.includes('亚里士多德'),
    'A4 理论/参考段（一、理论支撑与参考框架；二、其他背景）的人名不再判');
  ok(!msg.includes('能够准确且有效的') && !msg.includes('各工蚁桌面端能够'),
    'A5 已被方案覆盖的条目不出现在未落点清单（无半句残词标签）');

  const full = `${plan}\n另有量子计算模块扩展的落点说明。\n`;
  const fullIssues = lintPlanDoc(full, { parentDescription: parent, rootPlan: true });
  ok(!fullIssues.some((i) => i.code === 'parent_requirement'), 'A6 全部覆盖 ⇒ 无 parent_requirement');

  // 无标题时不做节过滤（保持旧行为：所有条目都判）。
  const noHead = lintPlanDoc(plan, { parentDescription: '- 柏拉图《理想国》', rootPlan: true })
    .find((i) => i.code === 'parent_requirement');
  ok(!!noHead && noHead.message.includes('柏拉图'), 'A7 无标题 ⇒ 不做节过滤（旧行为保持）');

  // Markdown 标题同样触发节过滤；下一个标题重置。
  const mdParent = [
    '## 参考框架',
    '- 柏拉图《理想国》',
    '## 交付要求',
    '- 支持量子计算模块扩展',
  ].join('\n');
  const mdIssue = lintPlanDoc(plan, { parentDescription: mdParent, rootPlan: true })
    .find((i) => i.code === 'parent_requirement');
  ok(!!mdIssue && mdIssue.message.includes('量子') && !mdIssue.message.includes('柏拉图'),
    'A8 Markdown 标题也划界：参考框架段跳过，交付要求段照判');
}

/* ── B M8 静态钉形状 ───────────────────────────────────────────────── */

function sectionB(): void {
  console.log('\n【B】M8 静态：重叠 bigram / 非 8 字硬切 / 残词护栏 / 上限');
  const src = readCode('apps/worker-ant-desktop/src/main/core/plan-doc-lint.ts');
  ok(/for \(let i = 0; i \+ 2 <= run\.length; i \+= 1\)/.test(src),
    'B1 关键词取全部中文串的重叠 bigram（i += 1）');
  ok(!/\.slice\(0,\s*8\)/.test(src),
    'B2 反证：标签不再硬切前 8 字（无 slice(0, 8)）');
  ok(/label\.length < 3/.test(src), 'B3 2 字残词过滤仍在（label.length < 3）');
  ok(/const shown = missing\.slice\(0, 50\)/.test(src), 'B4 未落点列表上限 50');
  ok(/REFERENCE_SECTION_RE/.test(src) && /理论\|参考框架/.test(src),
    'B5 参考段标题词表在册');
}

/* ── C M12：paginate + readonlyTools 行覆盖 ────────────────────────── */

async function sectionC(): Promise<void> {
  console.log('\n【C】M12 已读区间覆盖与越界读反例');
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'rr-zx12143-b4-'));
  try {
    const lines = (n: number): string => Array.from({ length: n }, (_, i) => `L${String(i + 1).padStart(3, '0')}`).join('\n');
    const big = path.join(work, 'big.txt');
    const big2 = path.join(work, 'big2.txt');
    const small = path.join(work, 'small.txt');
    fs.writeFileSync(big, lines(200), 'utf-8');
    fs.writeFileSync(big2, lines(200), 'utf-8');
    fs.writeFileSync(small, 'a\nb\nc', 'utf-8');

    // paginateReadFile 直接锚点（1-based 行号）。
    const p = paginateReadFile(lines(200), { offset: 10, limit: 20 });
    eq([p.truncated, p.startLine, p.endLine, p.totalLines, p.nextOffset],
      [true, 11, 30, 200, 30], 'C0 paginate offset=10 limit=20 ⇒ 行 11-30 / 共 200 行 / nextOffset=30');

    const readFiles = new Set<string>();
    const truncatedReads = new Set<string>();
    const readCoverage: Coverage = new Map();
    const tools = readonlyTools({
      ctx: {}, db: {}, taskId: 't', projectId: 'p', workingDir: work,
      readFiles, truncatedReads, readCoverage,
    } as never) as unknown as ToolBag;

    const bigResolved = path.resolve(big);
    const smallResolved = path.resolve(small);

    // 小文件整读（truncated=false）⇒ 不入册。
    await tools.read_file!.execute({ filePath: small });
    ok(!truncatedReads.has(smallResolved), 'C1 小文件整读（page.truncated=false）不入截断册');
    eq(readCoverage.get(smallResolved)?.ranges, [[1, 3]], 'C1b 小文件覆盖 [1,3]');
    ok(!truncatedReads.has(smallResolved), 'C1c 反证：小文件不在未读册');

    // 显式切片（offset 10 limit 20）⇒ 入册，记区间。
    const r1 = await tools.read_file!.execute({ filePath: big, offset: 10, limit: 20 });
    ok(truncatedReads.has(bigResolved), 'C2 显式定向切片（offset=10 limit=20）入截断册');
    eq(readCoverage.get(bigResolved), { totalLines: 200, ranges: [[11, 30]] },
      'C2b 覆盖记录 11-30 / 共 200 行');
    ok(r1.includes('本次为第 11-30 行'), 'C2c 回话给出本次已读行段');

    // 越界读：不得清空既有覆盖/截断标记（旧实现 false negative 洞）。
    const outRange = await tools.read_file!.execute({ filePath: big, offset: 99999 });
    ok(outRange.includes('超出文件末尾'), 'C3a 越界读如实回「超出文件末尾」');
    ok(truncatedReads.has(bigResolved), 'C3b ★越界读不清既有截断标记');
    eq(readCoverage.get(bigResolved), { totalLines: 200, ranges: [[11, 30]] },
      'C3c ★越界读不改写既有覆盖记录');

    // 补齐头段 1-10：仍有缺口（31-200）⇒ 仍在册。
    await tools.read_file!.execute({ filePath: big, offset: 0, limit: 10 });
    eq(readCoverage.get(bigResolved)?.ranges, [[1, 30]], 'C4 区间合并为 1-30');
    ok(truncatedReads.has(bigResolved), 'C4b 只补头段仍有缺口 ⇒ 仍在截断册');

    // 续读剩余 31-200 ⇒ 合并为 1-200 全覆盖 ⇒ 出册。
    await tools.read_file!.execute({ filePath: big, offset: 30 });
    eq(readCoverage.get(bigResolved), { totalLines: 200, ranges: [[1, 200]] },
      'C5 读剩余段 ⇒ 合并为 1-200 全覆盖');
    ok(!truncatedReads.has(bigResolved), 'C5b ★全文覆盖后出截断册');

    // 只读尾段（page.truncated=false 但未覆盖头部）⇒ 仍告警（旧实现会漏）。
    const big2Resolved = path.resolve(big2);
    await tools.read_file!.execute({ filePath: big2, offset: 190, limit: 20 });
    eq(readCoverage.get(big2Resolved), { totalLines: 200, ranges: [[191, 200]] },
      'C6 只读尾段 191-200');
    ok(truncatedReads.has(big2Resolved), 'C6b ★只读大片尾段仍入截断册（不因 page.truncated=false 漏报）');
  } finally {
    fs.rmSync(work, { recursive: true, force: true });
  }
}

/* ── D M12 收口端到端：finalize WARN 带区间/offset ─────────────────── */

async function sectionD(): Promise<void> {
  console.log('\n【D】M12 finalize_task WARN 带已读区间与续读 offset');
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'rr-zx12143-b4d-'));
  try {
    const big = path.join(work, 'big.txt');
    fs.writeFileSync(big, Array.from({ length: 200 }, (_, i) => `L${String(i + 1).padStart(3, '0')}`).join('\n'), 'utf-8');
    const db = mkdb();
    addTask(db, 't-ver', 'executing', '整理日志内容');
    addConv(db, 't-ver', 'tool', `[write_file] {"ok":true,"path":"${big}"}`);
    const tools = buildTools({ db, dataDir: work } as never, 't-ver', 'p', work) as unknown as ToolBag;
    await tools.read_file!.execute({ filePath: big, offset: 0, limit: 20 });
    const raw = await tools.finalize_task!.execute({ summary: '收口', quality: 'good' });
    const out = JSON.parse(raw) as { status?: string; checks?: string[] };
    eq(out.status, 'finalized', 'D1 部分读取只报不拦（照常收口）');
    const warn = (out.checks ?? []).find((c) => c.startsWith('[WARN] 本次有 1 个文件只读取了部分内容'));
    ok(!!warn, 'D2 收口账仍有「只读取了部分内容」告警');
    const w = String(warn || '');
    ok(w.includes('"没读到"不等于"不存在"'), 'D3 保留原文案「"没读到"不等于"不存在"」');
    ok(w.includes('已读 1-20 / 共 200 行'), 'D4 ★告警给出已读区间与总行数', w.slice(0, 220));
    ok(w.includes('续读 offset=20'), 'D5 ★告警给出可行动的下一次续读 offset', w.slice(0, 220));
    ok(w.includes('若要据此下结论，请补读'), 'D6 尾注文案仍在（非核验类）');
  } finally {
    fs.rmSync(work, { recursive: true, force: true });
  }
}

/* ── E M12 静态接线 ───────────────────────────────────────────────── */

function sectionE(): void {
  console.log('\n【E】M12 静态：coverage 注入 / 覆盖判定 / WARN 接线');
  const depsSrc = readCode('apps/worker-ant-desktop/src/main/core/tools/deps.ts');
  ok(depsSrc.includes('readCoverage?: Map<string, { totalLines: number; ranges: Array<[number, number]> }>'),
    'E1 ToolDeps 声明 readCoverage 覆盖表');
  const ae = readCode('apps/worker-ant-desktop/src/main/core/agent-executor.ts');
  ok(ae.includes('const readCoverage = new Map<string, { totalLines: number; ranges: Array<[number, number]> }>()')
    && ae.includes('readFiles, truncatedReads, readCoverage,'),
    'E2 buildTools 每任务新建 readCoverage 并注入 deps');
  const ro = readCode('apps/worker-ant-desktop/src/main/core/tools/readonly.ts');
  ok(ro.includes('const hasRange = page.startLine > 0 && page.endLine >= page.startLine;')
    && ro.includes('if (isReadCoverageComplete(merged, page.totalLines)) deps.truncatedReads?.delete(resolvedFp);')
    && ro.includes('else deps.truncatedReads?.add(resolvedFp);'),
    'E3 read_file 按行区间覆盖判定入册/出册（越界 startLine=0 跳过）');
  ok(!/if \(page\.truncated\) deps\.truncatedReads\?\.delete/.test(ro),
    'E4 反证：旧「非截断即出册」的盲删已不复存在（已移到覆盖判定内）');
  const cf = readCode('apps/worker-ant-desktop/src/main/core/tools/control-finalize.ts');
  ok(cf.includes('truncatedReads, readCoverage } = deps') || /readCoverage\s*\}?\s*=\s*deps/.test(cf),
    'E5 finalize_task 解构 readCoverage');
  ok(cf.includes("if (!cov) return base;") && cf.includes('已读 ${rangeText} / 共 ${cov.totalLines} 行；续读 offset=${nextOffset}'),
    'E6 WARN 按文件给出区间/总行数/续读 offset（无覆盖记录时退回文件名）');
}

/* ── main ─────────────────────────────────────────────────────────── */

async function main(): Promise<void> {
  sectionA();
  sectionB();
  await sectionC();
  await sectionD();
  sectionE();
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail === 0 ? 0 : 1);
}

main().catch((e) => {
  console.error('  FAIL unhandled error:', e);
  process.exit(1);
});
