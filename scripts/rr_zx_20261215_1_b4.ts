/**
 * zx_20261215_1 B4 受控回归（零 electron）：
 *   RC 组 · M-13：run-compact 对 `read_file`/`read_document` 读文件证据不折（数组 content 按 toolName 判定），
 *                 其它工具（bash）仍折；句柄文案 == store 键（热修 M-12 回归）。
 *   M11 组 · M-11：判据路径跨任务解析收窄到同父链（本任务/父/兄弟/子孙），旧轮无关任务登记的产出物不再被借用；
 *                 同父链外借仍在账上留 `resolved_from`（验收账 + 会话留痕 + 判卷提示「外借≠本任务已实现」）。
 *
 * 纪律：断言文案不含失败/成功字形；不写只为下一轮成立的字面量；真源直 import。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  compactRunHistory,
  toolNameOfMessage,
  isEvidenceToolName,
} from '../apps/worker-ant-desktop/src/main/core/run-compact.js';
import { checkAcceptanceCriteria } from '../apps/worker-ant-desktop/src/main/core/exec-acceptance.js';
import { collectPathBases, PATH_BASES_MAX_SUB } from '../apps/worker-ant-desktop/src/main/core/acceptance-paths.js';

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

type AnyDb = DatabaseSync;

const partsToolMsg = (id: string, toolName: string, n: number) => ({
  role: 'tool',
  content: [{ type: 'tool-result', toolCallId: id, toolName, result: `R${id}\n` + 'x'.repeat(n) }],
});
const strToolMsg = (id: string, n: number) => ({
  role: 'tool',
  toolCallId: id,
  content: `S${id}\n` + 'x'.repeat(n),
});

/* ─────────────────────────── RC · M-13 ─────────────────────────── */

function groupRunCompact(): void {
  console.log('\n【RC-1】toolNameOfMessage 纯函数：数组按 part.toolName，字符串形态无法判定');
  {
    eq(toolNameOfMessage(partsToolMsg('a', 'read_file', 10) as never), 'read_file', 'RC-1a 数组 content 取到 toolName');
    eq(toolNameOfMessage(partsToolMsg('b', 'bash', 10) as never), 'bash', 'RC-1b 其它工具名同样取到');
    eq(toolNameOfMessage(strToolMsg('c', 10) as never), null, 'RC-1c 字符串 content 无 toolName ⇒ null（不猜）');
    eq(toolNameOfMessage({ role: 'tool', content: [{ type: 'tool-result', toolCallId: 'd', result: 'x' }] } as never), null,
      'RC-1d tool-result 缺 toolName ⇒ null');
    eq([isEvidenceToolName('read_file'), isEvidenceToolName('read_document'), isEvidenceToolName('bash'), isEvidenceToolName(null)],
      [true, true, false, false], 'RC-1e 证据不折名单仅 read_file/read_document');
  }

  console.log('\n【RC-2】read_file / read_document 不折叠（两侧标本）');
  {
    const store = new Map<string, string>();
    const msgs = [
      partsToolMsg('r0', 'read_file', 600),
      partsToolMsg('r1', 'read_file', 600),
      partsToolMsg('r2', 'read_document', 600),
    ];
    const { messages, stats } = compactRunHistory(msgs as never, {
      mode: 'on', keepToolMessages: 1, minChars: 300, aggressive: true,
      store: { put: (h, raw) => { store.set(h, raw); return true; } }, handle: (n) => `run-x-${n}`,
    });
    const out = messages as unknown as Array<{ content: Array<Record<string, unknown>> }>;
    ok(String(out[0]!.content[0]!.result).startsWith('Rr0') && String(out[1]!.content[0]!.result).startsWith('Rr1'),
      'RC-2a read_file/read_document 旧消息正文原样（未折成摘要）');
    eq([stats.eligible, stats.compressed, stats.applied, stats.storeEntries, store.size], [0, 0, 0, 0, 0],
      'RC-2b eligible/compressed/applied/store 全 0（读文件跳过不计 eligible）');
    eq(stats.skippedReason, 'evidence_skipped', 'RC-2c skippedReason 如实记 evidence_skipped');

    const mixedStore = new Map<string, string>();
    const mixed = [
      partsToolMsg('m0', 'read_file', 600),
      partsToolMsg('m1', 'bash', 600),
      partsToolMsg('m2', 'read_document', 600),
      partsToolMsg('m3', 'bash', 600),
      partsToolMsg('m4', 'bash', 600),
    ];
    const mx = compactRunHistory(mixed as never, {
      mode: 'on', keepToolMessages: 1, minChars: 300, aggressive: true,
      store: { put: (h, raw) => { mixedStore.set(h, raw); return true; } }, handle: (n) => `run-y-${n}`,
    });
    const mxOut = mx.messages as unknown as Array<{ content: Array<Record<string, unknown>> }>;
    ok(String(mxOut[0]!.content[0]!.result).startsWith('Rm0') && String(mxOut[2]!.content[0]!.result).startsWith('Rm2'),
      'RC-2d 混合消息里 read_file/read_document 原样（未被改写）');
    ok(String(mxOut[1]!.content[0]!.result).includes('旧工具结果已折叠')
      && String(mxOut[3]!.content[0]!.result).includes('旧工具结果已折叠'),
      'RC-2e 同形状 bash 仍折叠（豁免不外溢到其它工具）');
    ok(String(mxOut[4]!.content[0]!.result).startsWith('Rm4'), 'RC-2f 最近 keep 条受保护');
    eq([mx.stats.eligible, mx.stats.compressed, mx.stats.applied], [2, 2, 2],
      'RC-2g eligible 只计 bash 两条（读文件两条不计）');
    eq(mxOut.map((m) => m.content[0]!.toolCallId), ['m0', 'm1', 'm2', 'm3', 'm4'], 'RC-2h toolCallId 配对完整保留');
  }

  console.log('\n【RC-3】句柄一致性回归（M-12）与字符串形态旧行为');
  {
    const store = new Map<string, string>();
    const msgs = [partsToolMsg('p0', 'bash', 600), partsToolMsg('p1', 'bash', 600)];
    const { messages } = compactRunHistory(msgs as never, {
      mode: 'on', keepToolMessages: 1, minChars: 300, aggressive: true,
      store: { put: (h, raw) => { store.set(h, raw); return true; } },
      handle: (n) => `run-abcd1234-${n}`,
    });
    const out = messages as unknown as Array<{ content: Array<Record<string, unknown>> }>;
    const text = String(out[0]!.content[0]!.result);
    const hm = /原文句柄 (\S+?)（本 run 可取回）/.exec(text);
    ok(!!hm && hm[1] === 'h-run-abcd1234-1', 'RC-3a 展示句柄=标签+核心 id（单前缀）', hm?.[1] ?? text.slice(0, 60));
    ok(!!hm && store.has(hm[1]!) && store.get(hm[1]!) === `Rp0\n` + 'x'.repeat(600),
      'RC-3b 按展示句柄可从 store 取回原文（M-12 句柄一致）');

    // 字符串 content（旧形/夹具形）拿不到 toolName ⇒ 维持旧行为（仍按 minChars 折，不凭正文猜 read_file）。
    const legacy = [strToolMsg('s0', 600), strToolMsg('s1', 600)];
    const lg = compactRunHistory(legacy as never, {
      mode: 'on', keepToolMessages: 1, minChars: 300, aggressive: true,
      store: { put: () => true }, handle: (n) => `h${n}`,
    });
    const lgText = String((lg.messages[0] as { content?: unknown }).content);
    ok(lgText.includes('旧工具结果已折叠'), 'RC-3c 字符串 content 无法判定 toolName ⇒ 维持旧折叠行为（不误判）');
    eq(lg.stats.eligible, 1, 'RC-3d 字符串形态仍计 eligible=1');
  }
}

/* ─────────────────────────── M11 · 判据路径归属 ─────────────────────────── */

const SCHEMA = `
CREATE TABLE wa_projects (id TEXT PRIMARY KEY, working_dir TEXT DEFAULT '');
CREATE TABLE wa_tasks (id TEXT PRIMARY KEY, project_id TEXT DEFAULT '', parent_task_id TEXT DEFAULT '',
  title TEXT DEFAULT '', description TEXT DEFAULT '', acceptance_criteria TEXT DEFAULT '', status TEXT DEFAULT 'executing',
  context_json TEXT DEFAULT '{}', created_at TEXT DEFAULT '', updated_at TEXT DEFAULT '');
CREATE TABLE wa_task_conversations (id TEXT PRIMARY KEY, task_id TEXT, role TEXT, content TEXT,
  token_count INTEGER DEFAULT 0, created_at TEXT DEFAULT '');
CREATE TABLE wa_deliverables (id TEXT PRIMARY KEY, task_id TEXT, project_id TEXT, type TEXT DEFAULT 'doc',
  name TEXT DEFAULT '', description TEXT DEFAULT '', file_path TEXT, status TEXT DEFAULT 'extracted',
  acceptance_verified INTEGER DEFAULT 0, verified_via TEXT);
CREATE TABLE wa_task_files (task_id TEXT, path TEXT, last_at TEXT);
CREATE TABLE wa_project_briefs (project_id TEXT PRIMARY KEY, status TEXT, brief_json TEXT, source_hash TEXT DEFAULT '',
  error TEXT DEFAULT '', model TEXT DEFAULT '', tokens_in INTEGER DEFAULT 0, tokens_out INTEGER DEFAULT 0,
  trigger TEXT DEFAULT '', generated_at TEXT DEFAULT '', attempt_model TEXT DEFAULT '', updated_at TEXT DEFAULT '');
`;

function mkdb(): AnyDb {
  const db = new DatabaseSync(':memory:');
  db.exec(SCHEMA);
  return db;
}
function addProject(db: AnyDb, id: string, workingDir: string): void {
  db.prepare('INSERT INTO wa_projects (id, working_dir) VALUES (?, ?)').run(id, workingDir);
}
function addTask(db: AnyDb, id: string, projectId: string, parentTaskId = ''): void {
  db.prepare('INSERT INTO wa_tasks (id, project_id, parent_task_id, title) VALUES (?, ?, ?, ?)')
    .run(id, projectId, parentTaskId, `任务 ${id}`);
}
function addDeliv(db: AnyDb, id: string, taskId: string, projectId: string, filePath: string): void {
  db.prepare(`INSERT INTO wa_deliverables (id, task_id, project_id, type, name, file_path, status)
              VALUES (?, ?, ?, 'doc', ?, ?, 'extracted')`)
    .run(id, taskId, projectId, path.basename(filePath), filePath);
}
const convContents = (db: AnyDb, taskId: string): string[] =>
  (db.prepare('SELECT content FROM wa_task_conversations WHERE task_id = ? ORDER BY rowid').all(taskId) as Array<{ content: string }>)
    .map((r) => r.content);

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'rr-b4-'));
const WD = path.join(TMP, 'wd');
const SHARED = path.join(TMP, 'shared');
function touch(rel: string): string {
  const abs = path.join(TMP, rel);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, 'x');
  return abs;
}

type FetchCapture = { prompts: string[]; criterion: string };
async function withStubModel(captures: FetchCapture, fn: () => Promise<void>): Promise<void> {
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (_url: unknown, init?: { body?: string }) => {
    let prompt = '';
    try {
      const body = JSON.parse(String(init?.body ?? '{}')) as { messages?: Array<{ content?: unknown }> };
      const msgs = Array.isArray(body.messages) ? body.messages : [];
      prompt = String(msgs[msgs.length - 1]?.content ?? '');
    } catch { /* 留空 */ }
    captures.prompts.push(prompt);
    const content = JSON.stringify([
      { criterion: captures.criterion, passed: true, reason: '文件在盘上', evidence_refs: [] },
    ]);
    return new Response(JSON.stringify({
      id: 'chatcmpl-b4', object: 'chat.completion', created: 0, model: 'rr-fake',
      choices: [{ index: 0, message: { role: 'assistant', content }, finish_reason: 'stop' }],
      usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
    }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  }) as unknown as typeof globalThis.fetch;
  try { await fn(); } finally { globalThis.fetch = realFetch; }
}

const fakeAns = {
  getAnsClient: async () => ({
    getOptimalModel: async () => ({ url: 'https://rr.test/v1', api_key: 'k', model_name: 'm', max_output_tokens: 256 }),
    post: async () => ({}),
  }),
  memory: null,
} as never;

async function groupCriteriaPaths(): Promise<void> {
  console.log('\n【M11-1】本任务自有产出物 ⇒ own（不进外借，不写外借提示）');
  {
    fs.mkdirSync(WD, { recursive: true });
    const ownFile = touch('shared/notes/own.md');
    const db = mkdb();
    addProject(db, 'PA', WD);
    addTask(db, 'TA', 'PA');
    addDeliv(db, 'd-own', 'TA', 'PA', ownFile);

    const captures: FetchCapture = { prompts: [], criterion: '文件 notes/own.md 存在。' };
    await withStubModel(captures, async () => {
      const r = await checkAcceptanceCriteria(fakeAns, db as never, 'TA', '文件 notes/own.md 存在。');
      ok(r.payload.verified === true, 'M11-1a 自有产出物判据正常进入判卷（verified=true）');
    });
    const prompt = captures.prompts[0] ?? '';
    ok(prompt.includes('验收标准') && !prompt.includes('【判据路径外借'), 'M11-1b 自有命中不注入外借提示');
    ok(!convContents(db, 'TA').some((c) => c.includes('[判据路径]')), 'M11-1c 无 [判据路径] 留痕');
    db.close();
  }

  console.log('\n【M11-2】同父链（兄弟/父任务）登记 ⇒ 外借解析：账上留 resolved_from + 提示「外借≠本任务已实现」');
  {
    const sibFile = touch('shared/notes/sibling.md');
    const parentFile = touch('shared/notes/parent.md');
    const oldFile = touch('shared/notes/old-round.md');
    const db = mkdb();
    addProject(db, 'PB', WD);
    addTask(db, 'P-root', 'PB');
    addTask(db, 'C-cur', 'PB', 'P-root');
    addTask(db, 'S-sib', 'PB', 'P-root');
    addTask(db, 'O-root', 'PB');
    addTask(db, 'O-old', 'PB', 'O-root');
    addDeliv(db, 'd-sib', 'S-sib', 'PB', sibFile);
    addDeliv(db, 'd-parent', 'P-root', 'PB', parentFile);
    addDeliv(db, 'd-old', 'O-old', 'PB', oldFile);

    const captures: FetchCapture = { prompts: [], criterion: '文件 notes/sibling.md 与 notes/parent.md 存在。' };
    let res: Awaited<ReturnType<typeof checkAcceptanceCriteria>> | null = null;
    await withStubModel(captures, async () => {
      res = await checkAcceptanceCriteria(fakeAns, db as never, 'C-cur', '文件 notes/sibling.md 与 notes/parent.md 存在。');
    });
    const prompt = captures.prompts[0] ?? '';
    ok(prompt.includes('【判据路径外借'), 'M11-2a 判卷提示含外借段');
    ok(prompt.includes('notes/sibling.md') && prompt.includes('notes/parent.md')
      && prompt.includes('外借文件在盘上存在只证明文件存在，不证明本任务已实现或交付它'),
      'M11-2b 外借提示点名文件并明说外借≠本任务已实现');
    const convs = convContents(db, 'C-cur');
    ok(convs.some((c) => c.includes('[判据路径]') && c.includes('外借') && c.includes('S-sib') && c.includes('P-root')),
      'M11-2c 会话留痕：外借来源含兄弟/父任务 id', convs.find((c) => c.includes('[判据路径]')) ?? '');

    const resolved = res?.payload.criteria_path_resolved ?? [];
    eq(resolved.map((x) => [x.ref, x.resolved_from]).sort(),
      [['notes/parent.md', 'project_deliverable:P-root'], ['notes/sibling.md', 'project_deliverable:S-sib']].sort(),
      'M11-2d 验收账 criteria_path_resolved 如实记来源（resolved_from）');
    const ctxRow = JSON.parse((db.prepare('SELECT context_json FROM wa_tasks WHERE id = ?').get('C-cur') as { context_json: string }).context_json) as {
      acceptance_check?: { criteria_path_resolved?: Array<{ ref: string; resolved_from: string }> };
    };
    eq((ctxRow.acceptance_check?.criteria_path_resolved ?? []).length, 2,
      'M11-2e 落库 acceptance_check 同样带 criteria_path_resolved（不是只留在返回值里）');
    db.close();
  }

  console.log('\n【M11-3】旧轮无关任务登记（文件真在盘上）⇒ 不再跨任务解析');
  {
    const oldFile = path.join(TMP, 'shared/notes/old-round.md');
    ok(fs.existsSync(oldFile), 'M11-3a 标本前置：旧轮文件真在盘上（排除"文件缺失"干扰）');
    const db = mkdb();
    addProject(db, 'PC', WD);
    addTask(db, 'C2', 'PC');
    addTask(db, 'O-root-2', 'PC');
    addTask(db, 'O-old-2', 'PC', 'O-root-2');
    addDeliv(db, 'd-old-2', 'O-old-2', 'PC', oldFile);

    let ansCalled = 0;
    const ctxStub = {
      getAnsClient: async () => { ansCalled += 1; throw new Error('旧轮跨任务解析不得成功 ⇒ 应短路 criteria_path_missing'); },
      memory: null,
    } as never;
    const r = await checkAcceptanceCriteria(ctxStub, db as never, 'C2', '文件 notes/old-round.md 存在。');
    eq([r.outcome.ran, (r.outcome as { reason?: string }).reason], [false, 'criteria_path_missing'],
      'M11-3b 无关任务产出物不解析 ⇒ 按路径缺失记账（不借旧轮文件）');
    eq(r.payload.criteria_path_missing, ['notes/old-round.md'], 'M11-3c 缺项如实列出');
    eq(r.payload.criteria_path_resolved, undefined, 'M11-3d 不接受旧轮任务的 resolved_from');
    eq(ansCalled, 0, 'M11-3e 未进入判卷（确定性短路）');
    ok(!convContents(db, 'C2').some((c) => c.includes('[判据路径]') && c.includes('外借')),
      'M11-3f 无外借留痕（旧轮任务不进解析范围）');
    db.close();
  }
}

function groupPathBases(): void {
  console.log('\n【M11-4】collectPathBases：二级子目录多不再误判 truncated（M-11 深层诱因）');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rr-b4-bases-'));
  try {
    for (let i = 0; i < PATH_BASES_MAX_SUB + 5; i++) {
      fs.mkdirSync(path.join(dir, 'data', `noise-${String(i).padStart(3, '0')}`), { recursive: true });
    }
    fs.mkdirSync(path.join(dir, 'pkg', 'src'), { recursive: true });
    const { bases, truncated } = collectPathBases(dir);
    ok(truncated === false, 'M11-4a 子目录数超过 PATH_BASES_MAX_SUB 不再误置 truncated');
    ok(bases.includes(path.join(dir, 'pkg')), 'M11-4b 一级子目录仍入基底');
    ok(bases.includes(path.join(dir, 'pkg', 'src')), 'M11-4c 有 src 的一级子目录仍补 src 基底');
    ok(!bases.some((b) => b === path.join(dir, 'data', 'src')), 'M11-4d 无 src 的目录不补虚假基底');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

async function main(): Promise<void> {
  groupRunCompact();
  groupPathBases();
  try {
    await groupCriteriaPaths();
  } finally {
    fs.rmSync(TMP, { recursive: true, force: true });
  }
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail === 0 ? 0 : 1);
}

main().catch((e: unknown) => { console.error(e); process.exit(1); });
