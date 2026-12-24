/**
 * zx_20261223_5 B2 受控复跑：`upload files:[…]` 多文件 + multiple 校验（E8）。
 *   单文件旧形兼容；multiple:true 多文件一次传；multiple:false 多文件拒且零 CDP；
 *   显式 selector 多文件校验；批内非法路径整批拒；file+files 互斥；>10 张拒。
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
interface Cand { index: number; accept: string; id: string; name: string; visible: boolean; multiple: boolean }

async function main(): Promise<void> {
  const state = {
    url: 'https://baijiahao.baidu.com/builder/rc/edit?type=news',
    title: '百家号', text: '编辑器页面',
    inputs: [] as Cand[],
    selectorMultiple: {} as Record<string, boolean>,
    setCalls: [] as Array<{ objectId: string; files: string[] }>,
  };
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), `${SELF}-`));
  const imagesDir = path.join(tmp, 'business-plan/materials/images');
  const outsideDir = path.join(tmp, 'outside');
  fs.mkdirSync(imagesDir, { recursive: true });
  fs.mkdirSync(outsideDir, { recursive: true });
  fs.writeFileSync(path.join(imagesDir, 'hero-card.png'), '0123456789');
  fs.writeFileSync(path.join(imagesDir, 'workflow-3steps.png'), 'abcdefghijklmnopqrst');
  fs.writeFileSync(path.join(outsideDir, 'evil.png'), 'x');

  let port = 0;
  const httpServer = http.createServer((req, res) => {
    const u = new URL(req.url ?? '/', 'http://127.0.0.1');
    const json = (v: unknown) => { res.setHeader('content-type', 'application/json'); res.end(JSON.stringify(v)); };
    if (u.pathname === '/json/version') return json({ Browser: 'Chrome/Fake-5b2', webSocketDebuggerUrl: `ws://127.0.0.1:${port}/devtools/browser/fake` });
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
        if (expr.includes('wa:fileinputs')) return reply({ result: { value: state.inputs } });
        if (expr.includes('wa:fileinput-info')) {
          const m = expr.match(/waFind\(("(?:[^"\\]|\\.)*")\)/);
          const sel = m ? String(JSON.parse(m[1])) : '';
          return reply({ result: { value: state.selectorMultiple[sel] === undefined ? null : { multiple: state.selectorMultiple[sel] } } });
        }
        if (expr.includes('wa:page') || expr.includes('location.href')) return reply({ result: { value: { url: state.url, title: state.title, text: state.text } } });
        if (expr.includes('wa:read')) return reply({ result: { value: null } });
        if (expr.includes('document.readyState')) return reply({ result: { value: 'complete' } });
        return reply({ result: { value: null } });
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
    db.prepare('INSERT INTO wa_tasks (id, project_id, context_json) VALUES (?, ?, ?)').run('task-5b2', 'p1', '{}');
    const set = db.prepare('INSERT OR REPLACE INTO wa_settings (key, value) VALUES (?, ?)');
    for (const [k, v] of [['publish.browser_enabled', 'true'], ['publish.browser_act', 'true']]) set.run(k, v);
    const deps = {
      db, ctx: { dataDir: tmp }, taskId: 'task-5b2', projectId: 'p1', workingDir: tmp,
      logger: { info: () => {}, warn: () => {}, error: () => {} },
    } as never as Parameters<typeof browserTools>[0];
    const act = async (args: Record<string, unknown>) => JSON.parse(await (browserTools(deps).browser_act.execute as (a: unknown) => Promise<string>)(args)) as Record<string, unknown>;
    const up = (extra: Record<string, unknown>) => act({ action: 'upload', ...extra });
    const p1 = 'business-plan/materials/images/hero-card.png';
    const p2 = 'business-plan/materials/images/workflow-3steps.png';

    // A1 单文件旧形兼容
    state.inputs = [{ index: 0, accept: 'image/*', id: '', name: '', visible: false, multiple: false }];
    state.setCalls = [];
    const a1 = await up({ file: p1 });
    eq([a1.ok, a1.file, a1.file_bytes, a1.upload_root, a1.files_count], [true, 'hero-card.png', 10, 'images', 1], 'A1 单文件旧字段保持 + files_count=1');
    eq(state.setCalls, [{ objectId: 'obj-idx-0', files: [fs.realpathSync(path.join(imagesDir, 'hero-card.png'))] }], 'A2 单文件传给 DOM.setFileInputFiles 1 个路径');

    // A3 多文件但控件 multiple:false ⇒ 拒且零 CDP
    state.inputs = [{ index: 0, accept: 'image/*', id: '', name: '', visible: false, multiple: false }];
    state.setCalls = [];
    const a3 = await up({ files: [p1, p2] });
    eq([a3.ok, state.setCalls.length], [false, 0], 'A3 控件无 multiple ⇒ 多文件拒且零 CDP');
    ok(String(a3.error ?? '').includes('不支持多选') && String(a3.error ?? '').includes('multiple'), 'A4 错误说明不支持多选', String(a3.error ?? ''));
    eq(a3.files_count, 2, 'A5 回包 files_count=2');

    // A6 多文件 + multiple:true ⇒ 一次传 2 个
    state.inputs = [{ index: 0, accept: 'image/*', id: '', name: '', visible: false, multiple: true }];
    state.setCalls = [];
    const a6 = await up({ files: [p1, p2] });
    eq([a6.ok, a6.files_count], [true, 2], 'A6 多文件上传成功');
    eq(a6.files, ['hero-card.png', 'workflow-3steps.png'], 'A7 回包 files basename 列表');
    eq([a6.file_bytes_list, a6.total_bytes], [[10, 20], 30], 'A8 逐件 bytes 与 total_bytes');
    eq(state.setCalls.length, 1, 'A9 只调一次 setFileInputFiles');
    eq(state.setCalls[0]?.files, [fs.realpathSync(path.join(imagesDir, 'hero-card.png')), fs.realpathSync(path.join(imagesDir, 'workflow-3steps.png'))], 'A10 一次传 2 个绝对路径');

    // A11 显式 selector：multiple:false 拒
    state.inputs = [];
    state.selectorMultiple = { '#file-input': false };
    state.setCalls = [];
    const a11 = await up({ files: [p1, p2], selector: '#file-input' });
    eq([a11.ok, state.setCalls.length], [false, 0], 'A11 显式 selector 无 multiple ⇒ 多文件拒零调用');
    ok(String(a11.error ?? '').includes('#file-input'), 'A12 错误点名 selector');

    // A13 显式 selector：multiple:true 放行
    state.selectorMultiple = { '#file-input': true };
    state.setCalls = [];
    const a13 = await up({ files: [p1, p2], selector: '#file-input' });
    eq([a13.ok, state.setCalls.length, state.setCalls[0]?.objectId, state.setCalls[0]?.files.length], [true, 1, 'obj-sel', 2], 'A13 显式 selector 支持多选时一次传 2 个');

    // A14 批内一张越界 ⇒ 整批拒零调用
    state.inputs = [{ index: 0, accept: 'image/*', id: '', name: '', visible: false, multiple: true }];
    state.setCalls = [];
    const a14 = await up({ files: [p1, path.join(outsideDir, 'evil.png')] });
    ok(!('ok' in a14 && a14.ok === true) && !!a14.error, 'A14 批内含根外路径 ⇒ 整批拒', String(a14.error ?? ''));
    eq(state.setCalls.length, 0, 'A15 整批拒时零 CDP 调用');

    // A16 file 与 files 二选一
    const a16 = await up({ file: p1, files: [p1] });
    ok(String(a16.error ?? '').includes('二选一'), 'A16 file 与 files 同传 ⇒ 拒');
    // A17 空数组无 file
    const a17 = await up({ files: [] });
    ok(String(a17.error ?? '').includes('需要 file 或 files'), 'A17 files 为空且无 file ⇒ 拒');
    // A18 超过 10 张
    const a18 = await up({ files: Array.from({ length: 11 }, () => p1) });
    ok(String(a18.error ?? '').includes('最多 10 张'), 'A18 files 超过 10 张 ⇒ 拒');
    // A19 非字符串项
    const a19 = await up({ files: [p1, 123 as unknown as string] });
    ok(String(a19.error ?? '').includes('非空字符串'), 'A19 files 含非字符串 ⇒ 拒');

    // A20 源码/文档
    const cdpSrc = fs.readFileSync(path.join(root, 'apps/worker-ant-desktop/src/main/core/browser/cdp.ts'), 'utf-8');
    ok(cdpSrc.includes('multiple: !!el.multiple') && cdpSrc.includes('export async function fileInputMultiple'), 'A20 cdp.ts 含 multiple 探测');
    const toolSrc = fs.readFileSync(path.join(root, 'apps/worker-ant-desktop/src/main/core/tools/browser.ts'), 'utf-8');
    ok(toolSrc.includes("files: { type: 'array'") && toolSrc.includes('fileInputMultiple') && toolSrc.includes('file_bytes_list'), 'A21 browser.ts 接线 files/multiple');
    const doc = fs.readFileSync(path.join(root, 'docs/browser-publishing.md'), 'utf-8');
    ok(doc.includes('files:["路径1","路径2"]') && doc.includes('multiple'), 'A22 文档同步多文件口径');
    db.close();
  } finally {
    wss.close(); httpServer.close(); fs.rmSync(tmp, { recursive: true, force: true });
  }

  console.log(`\n[${SELF}] ${pass} passed, ${fail} failed`);
  if (fail > 0) process.exit(1);
}

void main().catch((e) => {
  console.error(`\n[${SELF}] 运行失败：${(e as Error).stack ?? (e as Error).message}`);
  process.exit(1);
});
