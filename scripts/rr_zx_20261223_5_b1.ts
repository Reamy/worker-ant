/**
 * zx_20261223_5 B1 受控复跑：`browser_read selector` 命中语义明确化（E8）。
 *   空文本元素（img/br）→ ok:true + found:true + tag + matches + text:""
 *   多命中 → matches 计数；iframe >>> → matches:1；不存在 → 原「找不到元素」错误；旧假 CDP `{text}` 兼容。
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

async function main(): Promise<void> {
  const state = {
    url: 'https://mp.weixin.qq.com/cgi-bin/appmsg?t=media/appmsg_edit&action=edit',
    title: '公众号', text: '编辑器页面',
    probes: {} as Record<string, unknown>,
  };
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), `${SELF}-`));
  let port = 0;
  const httpServer = http.createServer((req, res) => {
    const u = new URL(req.url ?? '/', 'http://127.0.0.1');
    const json = (v: unknown) => { res.setHeader('content-type', 'application/json'); res.end(JSON.stringify(v)); };
    if (u.pathname === '/json/version') return json({ Browser: 'Chrome/Fake-5b1', webSocketDebuggerUrl: `ws://127.0.0.1:${port}/devtools/browser/fake` });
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
        const expr = String((msg.params as { expression?: string })?.expression ?? '');
        if (expr.includes('wa:probe')) {
          const m = expr.match(/const sel = ("(?:[^"\\]|\\.)*")/);
          const sel = m ? String(JSON.parse(m[1])) : '';
          const v = state.probes[sel];
          return reply({ result: { value: v === undefined ? null : v } });
        }
        if (expr.includes('wa:page') || expr.includes('location.href')) return reply({ result: { value: { url: state.url, title: state.title, text: state.text } } });
        if (expr.includes('document.readyState')) return reply({ result: { value: 'complete' } });
        return reply({ result: { value: null } });
      }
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
    db.prepare('INSERT INTO wa_tasks (id, project_id, context_json) VALUES (?, ?, ?)').run('task-5b1', 'p1', '{}');
    db.prepare('INSERT OR REPLACE INTO wa_settings (key, value) VALUES (?, ?)').run('publish.browser_enabled', 'true');
    const deps = {
      db, ctx: { dataDir: tmp }, taskId: 'task-5b1', projectId: 'p1', workingDir: tmp,
      logger: { info: () => {}, warn: () => {}, error: () => {} },
    } as never as Parameters<typeof browserTools>[0];
    const tools = browserTools(deps);
    const read = async (args: Record<string, unknown>) => JSON.parse(await (tools.browser_read.execute as (a: unknown) => Promise<string>)(args)) as Record<string, unknown>;

    // A1 img 空文本命中
    state.probes = { 'div.ProseMirror img[src*="mmbiz"]': { found: true, tag: 'img', matches: 2, text: '' } };
    const r1 = await read({ selector: 'div.ProseMirror img[src*="mmbiz"]' });
    eq([r1.ok, r1.found, r1.tag, r1.matches, r1.text, r1.text_length], [true, true, 'img', 2, '', 0], 'A1 img 空文本仍命中：ok/found/tag/matches 明确');

    // A2 br 空文本
    state.probes = { 'div.ProseMirror br': { found: true, tag: 'br', matches: 3, text: '' } };
    const r2 = await read({ selector: 'div.ProseMirror br' });
    eq([r2.ok, r2.found, r2.tag, r2.matches, r2.text_length], [true, true, 'br', 3, 0], 'A2 br 空文本 matches=3');

    // A3 普通文本
    state.probes = { 'div.ProseMirror p': { found: true, tag: 'p', matches: 1, text: '执行在你机器上' } };
    const r3 = await read({ selector: 'div.ProseMirror p' });
    eq([r3.ok, r3.found, r3.tag, r3.matches, r3.text, r3.text_length], [true, true, 'p', 1, '执行在你机器上', 7], 'A3 普通元素文本与 matches');

    // A4 iframe >>> 命中
    state.probes = { '#ueditor_0 >>> body': { found: true, tag: 'body', matches: 1, text: '正文文本' } };
    const r4 = await read({ selector: '#ueditor_0 >>> body' });
    eq([r4.ok, r4.found, r4.tag, r4.matches, r4.text], [true, true, 'body', 1, '正文文本'], 'A4 iframe >>> 命中 matches=1');

    // A5 不存在 → 原错误形状不变
    const r5 = await read({ selector: '#missing' });
    eq([r5.error, r5.ok === undefined], ['找不到元素：#missing', true], 'A5 不存在仍返回「找不到元素：<sel>」原形');

    // A6 旧假 CDP 只回 {text}（无 found/tag/matches）→ 兼容归一化
    state.probes = { '#legacy': { text: '旧正文' } };
    const r6 = await read({ selector: '#legacy' });
    eq([r6.ok, r6.found, r6.matches, r6.text, r6.tag], [true, true, 1, '旧正文', ''], 'A6 旧假 CDP 只回 text 时归一并保持 ok:true');

    // A7 空 selector 走正文读取路径（旧行为）
    const r7 = await read({});
    eq([r7.ok, r7.text], [true, '编辑器页面'], 'A7 无 selector 仍返回整页正文');

    // A8 源码/文档
    const toolSrc = fs.readFileSync(path.join(root, 'apps/worker-ant-desktop/src/main/core/tools/browser.ts'), 'utf-8');
    ok(toolSrc.includes('probeSelector') && toolSrc.includes('found: true, tag: pr.tag, matches: pr.matches') && toolSrc.includes('text_length: pr.text.length'), 'A8 browser.ts 接线 probeSelector 新字段');
    const cdpSrc = fs.readFileSync(path.join(root, 'apps/worker-ant-desktop/src/main/core/browser/cdp.ts'), 'utf-8');
    ok(cdpSrc.includes('export async function probeSelector') && cdpSrc.includes('wa:probe') && cdpSrc.includes('matches +='), 'A9 cdp.ts 含 probeSelector/wa:probe/matches 统计');
    const doc = fs.readFileSync(path.join(root, 'docs/browser-publishing.md'), 'utf-8');
    ok(doc.includes('found:true') && doc.includes('matches') && doc.includes('仍算命中'), 'A10 文档同步选择器命中语义');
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
