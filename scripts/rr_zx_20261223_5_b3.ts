/**
 * zx_20261223_5 B7 受控复跑：click 前自动 scrollIntoView（E8 实测发现：折叠区元素点击坐标落在视口外）。
 *   假 CDP 捕获 wa:text / wa:center 脚本：必须含 scrollIntoView 且在其后取 getBoundingClientRect；
 *   click 按返回坐标派发 mousePressed。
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
    url: 'https://mp.weixin.qq.com/cgi-bin/appmsg?t=media/appmsg_edit',
    title: '公众号', text: '编辑器页面',
    clicks: [] as Array<{ x: number; y: number }>,
    scripts: [] as string[],
  };
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), `${SELF}-`));
  let port = 0;
  const httpServer = http.createServer((req, res) => {
    const u = new URL(req.url ?? '/', 'http://127.0.0.1');
    const json = (v: unknown) => { res.setHeader('content-type', 'application/json'); res.end(JSON.stringify(v)); };
    if (u.pathname === '/json/version') return json({ Browser: 'Chrome/Fake-5b3', webSocketDebuggerUrl: `ws://127.0.0.1:${port}/devtools/browser/fake` });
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
        if (expr.includes('wa:text') || expr.includes('wa:center')) {
          state.scripts.push(expr);
          return reply({ result: { value: { x: 333, y: 444, text: '拖拽或选择封面', tagName: 'div', role: '', isNavigation: false, isHeading: false, isButtonLike: false } } });
        }
        if (expr.includes('wa:page') || expr.includes('location.href')) return reply({ result: { value: { url: state.url, title: state.title, text: state.text } } });
        if (expr.includes('document.readyState')) return reply({ result: { value: 'complete' } });
        return reply({ result: { value: null } });
      }
      if (method === 'Input.dispatchMouseEvent') {
        const p = msg.params as { type?: string; x?: number; y?: number };
        if (p?.type === 'mousePressed') state.clicks.push({ x: Number(p.x), y: Number(p.y) });
        return reply({});
      }
      if (method === 'Input.dispatchKeyEvent') return reply({});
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
    db.prepare('INSERT INTO wa_tasks (id, project_id, context_json) VALUES (?, ?, ?)').run('task-5b3', 'p1', '{}');
    const set = db.prepare('INSERT OR REPLACE INTO wa_settings (key, value) VALUES (?, ?)');
    for (const [k, v] of [['publish.browser_enabled', 'true'], ['publish.browser_act', 'true']]) set.run(k, v);
    const deps = {
      db, ctx: { dataDir: tmp }, taskId: 'task-5b3', projectId: 'p1', workingDir: tmp,
      logger: { info: () => {}, warn: () => {}, error: () => {} },
    } as never as Parameters<typeof browserTools>[0];
    const click = async (selector: string) => JSON.parse(await (browserTools(deps).browser_act.execute as (a: unknown) => Promise<string>)({ action: 'click', selector })) as Record<string, unknown>;

    // A1 text= 路径：脚本含 scrollIntoView 且在 getBoundingClientRect 之前
    const a1 = await click('text=拖拽或选择封面');
    eq(a1.ok, true, 'A1 text= 点击成功');
    const s1 = state.scripts[0] ?? '';
    const iScroll1 = s1.indexOf('scrollIntoView');
    const tail1 = iScroll1 >= 0 ? s1.slice(iScroll1) : '';
    ok(iScroll1 >= 0 && tail1.includes('getBoundingClientRect'), 'A2 text= 脚本在 scrollIntoView 之后取 getBoundingClientRect', `scroll=${iScroll1}`);
    eq(state.clicks, [{ x: 333, y: 444 }], 'A3 click 用新坐标派发 mousePressed');

    // A4 CSS 路径
    state.clicks.length = 0;
    state.scripts.length = 0;
    const a4 = await click('#cover-btn');
    eq(a4.ok, true, 'A4 CSS 点击成功');
    const s2 = state.scripts[0] ?? '';
    const iScroll2 = s2.indexOf('scrollIntoView');
    const tail2 = iScroll2 >= 0 ? s2.slice(iScroll2) : '';
    ok(iScroll2 >= 0 && tail2.includes('getBoundingClientRect'), 'A5 CSS 脚本在 scrollIntoView 之后取 getBoundingClientRect', `scroll=${iScroll2}`);
    eq(state.clicks, [{ x: 333, y: 444 }], 'A6 CSS click 坐标正确');

    // A7 所有下发脚本语法合法
    let bad = '';
    for (const e of [...state.scripts, s1, s2]) { try { new Function(e); } catch (err) { bad = `${e.slice(0, 120)} :: ${(err as Error).message}`; break; } }
    ok(!bad, 'A7 下发脚本语法合法（new Function）', bad);

    const src = fs.readFileSync(path.join(root, 'apps/worker-ant-desktop/src/main/core/browser/cdp.ts'), 'utf-8');
    eq((src.match(/scrollIntoView/g) ?? []).length >= 2, true, 'A8 cdp.ts 两条路径都含 scrollIntoView');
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
