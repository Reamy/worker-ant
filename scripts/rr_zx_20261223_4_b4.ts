/**
 * zx_20261223_4 B4 受控复跑：upload 缺省按图片兼容选控件（E5）+ contenteditable fill 读回重试/active 回退（E6）。
 */
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { WebSocketServer } from 'ws';
import { browserTools } from '../apps/worker-ant-desktop/src/main/core/tools/browser.js';

let pass = 0;
let fail = 0;
function ok(cond: boolean, label: string, detail?: string): void {
  if (cond) { pass++; console.log(`  ok ${label}${detail ? ` — ${detail}` : ''}`); }
  else { fail++; console.error(`  FAIL ${label}${detail ? ` — ${detail}` : ''}`); }
}
function eq(actual: unknown, expect: unknown, label: string): void {
  const a = JSON.stringify(actual); const e = JSON.stringify(expect);
  ok(a === e, label, `${a} vs ${e}`);
}

const root = path.join(__dirname, '..');
const SELF = path.basename(__filename).replace(/\.ts$/, '');
const SEL = '.ProseMirror';

async function main(): Promise<void> {
  const state = {
    url: 'https://baijiahao.baidu.com/builder/rc/edit?type=news',
    title: '百家号', text: '编辑器页面',
    inputs: [] as Array<{ index: number; accept: string; id: string; name: string; visible: boolean }>,
    setCalls: [] as Array<{ objectId: string; files: string[] }>,
    editorText: '',
    activeSel: null as string | null,
    readMode: 'ok' as 'ok' | 'retry' | 'active',
    readCalls: 0,
    insertCalls: 0,
  };
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), `${SELF}-`));
  const imagesDir = path.join(tmp, 'business-plan/materials/images');
  fs.mkdirSync(imagesDir, { recursive: true });
  fs.writeFileSync(path.join(imagesDir, 'hero-card.png'), 'png-fixture');

  let port = 0;
  const httpServer = http.createServer((req, res) => {
    const u = new URL(req.url ?? '/', 'http://127.0.0.1');
    const json = (v: unknown) => { res.setHeader('content-type', 'application/json'); res.end(JSON.stringify(v)); };
    if (u.pathname === '/json/version') return json({ Browser: 'Chrome/Fake-B4', webSocketDebuggerUrl: `ws://127.0.0.1:${port}/devtools/browser/fake` });
    if (u.pathname === '/json/list') return json([{ id: 't1', type: 'page', title: state.title, url: state.url, webSocketDebuggerUrl: `ws://127.0.0.1:${port}/devtools/page/t1` }]);
    res.statusCode = 404; res.end('{}');
  });
  const wss = new WebSocketServer({ server: httpServer });
  wss.on('connection', (ws) => {
    ws.on('message', (raw) => {
      let msg: { id?: number; method?: string; params?: Record<string, unknown> };
      try { msg = JSON.parse(String(raw)); } catch { return; }
      if (typeof msg.id !== 'number') return;
      const method = String(msg.method ?? '');
      const reply = (result: unknown) => ws.send(JSON.stringify({ id: msg.id, result }));
      if (method === 'Runtime.evaluate') {
        const params = msg.params as { expression?: string; returnByValue?: boolean };
        const expr = String(params?.expression ?? '');
        if (params?.returnByValue === false) {
          if (expr.includes('wa:fileinput-at')) {
            const m = expr.match(/all\[(\d+)\]/);
            return reply({ result: { objectId: `obj-idx-${m ? m[1] : '?'}` } });
          }
          return reply({ result: { objectId: 'obj-sel' } });
        }
        if (expr.includes('wa:active-text')) {
          return reply({ result: { value: state.readMode === 'active' ? { text: state.editorText } : null } });
        }
        if (expr.includes('wa:fileinputs')) return reply({ result: { value: state.inputs } });
        if (expr.includes('wa:active')) return reply({ result: { value: { editable: false, tag: 'body', id: '', className: '', isContentEditable: false, visible: true, width: 1200, height: 700 } } });
        if (expr.includes('wa:focus')) { state.activeSel = SEL; return reply({ result: { value: true } }); }
        if (expr.includes('wa:describe')) {
          if (!expr.includes(JSON.stringify(SEL))) return reply({ result: { value: null } });
          return reply({ result: { value: { tagName: 'DIV', isContentEditable: true, role: '', type: '', visible: true, width: 600, height: 400, editable: true } } });
        }
        if (expr.includes('wa:read')) {
          state.readCalls++;
          if (state.readMode === 'active') return reply({ result: { value: { text: '' } } });
          if (state.readMode === 'retry' && state.readCalls === 1) return reply({ result: { value: { text: '' } } });
          return reply({ result: { value: { text: state.editorText } } });
        }
        if (expr.includes('wa:exec')) { state.editorText = state.editorText; return reply({ result: { value: true } }); }
        if (expr.includes('wa:page') || expr.includes('location.href')) return reply({ result: { value: { url: state.url, title: state.title, text: state.text } } });
        if (expr.includes('document.readyState')) return reply({ result: { value: 'complete' } });
        return reply({ result: { value: null } });
      }
      if (method === 'Input.insertText') {
        state.insertCalls++;
        state.editorText = String((msg.params as { text?: string })?.text ?? '');
        return reply({});
      }
      if (method === 'DOM.setFileInputFiles') {
        const p = msg.params as { objectId?: string; files?: string[] };
        state.setCalls.push({ objectId: String(p?.objectId ?? ''), files: (p?.files ?? []).map(String) });
        return reply({});
      }
      if (method === 'Input.dispatchKeyEvent' || method === 'Input.dispatchMouseEvent') return reply({});
      return reply({});
    });
  });
  await new Promise<void>((resolve) => httpServer.listen(0, '127.0.0.1', resolve));
  port = (httpServer.address() as { port: number }).port;
  process.env.WA_BROWSER_PORT = String(port);

  try {
    const db = new DatabaseSync(':memory:');
    db.exec(`
      CREATE TABLE wa_settings (key TEXT PRIMARY KEY, value TEXT);
      CREATE TABLE wa_tasks (id TEXT PRIMARY KEY, project_id TEXT, context_json TEXT, updated_at TEXT);
      CREATE TABLE wa_audit_events (id TEXT PRIMARY KEY, actor_kind TEXT NOT NULL DEFAULT '', actor_ref TEXT NOT NULL DEFAULT '', action TEXT NOT NULL, target_type TEXT NOT NULL DEFAULT '', target_id TEXT NOT NULL DEFAULT '', detail_json TEXT NOT NULL DEFAULT '{}', created_at TEXT DEFAULT (datetime('now')));
    `);
    db.prepare('INSERT INTO wa_tasks (id, project_id, context_json) VALUES (?, ?, ?)').run('task-4b4', 'p1', '{}');
    const set = db.prepare('INSERT OR REPLACE INTO wa_settings (key, value) VALUES (?, ?)');
    for (const [k, v] of [['publish.browser_enabled', 'true'], ['publish.browser_act', 'true']]) set.run(k, v);
    const deps = {
      db, ctx: { dataDir: tmp }, taskId: 'task-4b4', projectId: 'p1', workingDir: tmp,
      logger: { info: () => {}, warn: () => {}, error: () => {} },
    } as never as Parameters<typeof browserTools>[0];
    const act = async (args: Record<string, unknown>) => JSON.parse(await (browserTools(deps).browser_act.execute as (a: unknown) => Promise<string>)(args)) as Record<string, unknown>;
    const up = (extra: Record<string, unknown> = {}) => act({ action: 'upload', file: 'business-plan/materials/images/hero-card.png', ...extra });

    console.log('\n【A】upload 缺省选图片控件（E5）');
    // A1 仅视频控件 ⇒ 不盲传，返回 candidates
    state.inputs = [{ index: 0, accept: 'video/mp4', id: 'up-video', name: 'video', visible: false }];
    state.setCalls = [];
    const a1 = await up();
    eq([a1.ok, state.setCalls.length], [false, 0], 'A1 仅非图片 file input ⇒ 不盲传');
    ok(String(a1.error ?? '').includes('不接受图片') && String(a1.error ?? '').includes('video/mp4'), 'A2 错误里列出 accept 候选', String(a1.error ?? ''));
    ok(Array.isArray(a1.candidates) && (a1.candidates as unknown[]).length === 1, 'A3 回包带 candidates');

    // A4 视频 + 图片控件 ⇒ 选图片控件
    state.inputs = [
      { index: 0, accept: 'video/mp4', id: 'up-video', name: 'video', visible: false },
      { index: 1, accept: 'image/*', id: 'up-img', name: 'image', visible: false },
    ];
    state.setCalls = [];
    const a4 = await up();
    eq(a4.ok, true, 'A4 有图片兼容控件 ⇒ 上传成功');
    eq(state.setCalls.length, 1, 'A5 设文件 1 次');
    eq([state.setCalls[0]?.objectId, (state.setCalls[0]?.files ?? [])[0]?.endsWith('hero-card.png')], ['obj-idx-1', true], 'A6 选中的是第 2 个（图片）控件且路径正确');
    eq([a4.file_input_index, a4.file_input_accept], [1, 'image/*'], 'A7 回包带 file_input_index/accept');

    // A8 accept 为空 ⇒ 视为接受任意，选第 0 个
    state.inputs = [{ index: 0, accept: '', id: 'any', name: '', visible: false }];
    state.setCalls = [];
    const a8 = await up();
    eq([a8.ok, state.setCalls[0]?.objectId], [true, 'obj-idx-0'], 'A8 空 accept 视为接受图片');

    // A9 显式 selector ⇒ 行为不变（走 setFileInputFiles，不列控件）
    state.inputs = [{ index: 0, accept: 'video/mp4', id: 'up-video', name: 'video', visible: false }];
    state.setCalls = [];
    const a9 = await up({ selector: 'input[type=file]' });
    eq([a9.ok, state.setCalls.length, state.setCalls[0]?.objectId], [true, 1, 'obj-sel'], 'A9 显式 selector 仍按指定控件走（不套图片过滤）');

    console.log('\n【B】fill 读回重试 / active 回退（E6）');
    // B1 DOM 重排：原 selector 一直读回空，activeElement 有文本 ⇒ ok + read_via active
    state.readMode = 'active'; state.editorText = ''; state.readCalls = 0; state.insertCalls = 0; state.activeSel = null;
    const b1 = await act({ action: 'fill', selector: SEL, text: '标题已写入的文本' });
    const f1 = b1.fill as { filled?: boolean; read_via?: string };
    eq([b1.ok, f1.filled, f1.read_via], [true, true, 'active'], 'B1 selector 读回失败 ⇒ active 回退成功并标 read_via:active');
    ok(state.readCalls >= 3, 'B2 同一 selector 重试了 3 次', String(state.readCalls));
    eq(state.insertCalls, 1, 'B3 仅输入一次（无重复写入）');

    // B4 短暂空读后恢复 ⇒ retry 命中，不走 active
    state.readMode = 'retry'; state.editorText = ''; state.readCalls = 0; state.insertCalls = 0;
    const b4 = await act({ action: 'fill', selector: SEL, text: '重试后读到的文本' });
    const f4 = b4.fill as { filled?: boolean; read_via?: string };
    eq([b4.ok, f4.filled, f4.read_via ?? null], [true, true, null], 'B4 读回短暂失败后重试成功（不标 active）');
    ok(state.readCalls >= 2, 'B5 重试读回了 2 次以上', String(state.readCalls));

    // B6 正常模式不变
    state.readMode = 'ok'; state.editorText = ''; state.readCalls = 0;
    const b6 = await act({ action: 'fill', selector: SEL, text: '正常输入' });
    eq([b6.ok, (b6.fill as { filled?: boolean }).filled], [true, true], 'B7 正常读回成功（旧行为不变）');
    db.close();
  } finally {
    wss.close(); httpServer.close(); fs.rmSync(tmp, { recursive: true, force: true });
  }

  console.log('\n【C】接线/文档');
  {
    const cdp = fs.readFileSync(path.join(root, 'apps/worker-ant-desktop/src/main/core/browser/cdp.ts'), 'utf-8');
    ok(cdp.includes('export async function listFileInputs') && cdp.includes('export async function setFileInputFilesAt') && cdp.includes('wa:fileinputs') && cdp.includes('wa:active-text'), 'C1 cdp.ts 含 file input 列表/按序设置与 active-text');
    const tool = fs.readFileSync(path.join(root, 'apps/worker-ant-desktop/src/main/core/tools/browser.ts'), 'utf-8');
    ok(tool.includes('acceptAllowsImage') && tool.includes('listFileInputs') && tool.includes('file_input_index') && tool.includes('不接受图片'), 'C2 browser.ts upload 缺省按图片兼容选择/歧义返回');
    const doc = fs.readFileSync(path.join(root, 'docs/browser-publishing.md'), 'utf-8');
    ok(doc.includes('candidates') && doc.includes('file_input_index') && doc.includes('read_via'), 'C3 文档同步 upload 缺省选择与读回回退');
  }

  console.log(`\n[${SELF}] ${pass} passed, ${fail} failed`);
  if (fail > 0) process.exit(1);
}

void main().catch((e) => {
  console.error(`\n[${SELF}] 运行失败：${(e as Error).stack ?? (e as Error).message}`);
  process.exit(1);
});
