/**
 * zx_20261223_4 B3 受控复跑：`browser_open` 多标签安全导航（E4）。
 *   同 hostname 复用现有标签页；异域新开标签页（不导航其它平台）；可显式传 targetId；白名单仍先校验。
 */
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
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

const SELF = path.basename(__filename).replace(/\.ts$/, '');

async function main(): Promise<void> {
  const state = {
    targets: [
      { id: 'wx', title: '公众号', url: 'https://mp.weixin.qq.com/cgi-bin/appmsg' },
      { id: 'tt', title: '头条号', url: 'https://mp.toutiao.com/profile_v4/index' },
    ],
    navigations: [] as Array<{ path: string; url: string }>,
    newCalls: [] as string[],
  };
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), `${SELF}-`));
  let port = 0;
  const httpServer = http.createServer((req, res) => {
    const u = new URL(req.url ?? '/', 'http://127.0.0.1');
    const json = (v: unknown) => { res.setHeader('content-type', 'application/json'); res.end(JSON.stringify(v)); };
    if (u.pathname === '/json/version') return json({ Browser: 'Chrome/Fake-B3', webSocketDebuggerUrl: `ws://127.0.0.1:${port}/devtools/browser/fake` });
    if (u.pathname === '/json/list') return json(state.targets.map((t) => ({ ...t, type: 'page', webSocketDebuggerUrl: `ws://127.0.0.1:${port}/devtools/page/${t.id}` })));
    if (u.pathname === '/json/new' && req.method === 'PUT') {
      const url = decodeURIComponent(u.search.slice(1));
      state.newCalls.push(url);
      const id = `new-${state.newCalls.length}`;
      return json({ id, type: 'page', title: '新标签页', url, webSocketDebuggerUrl: `ws://127.0.0.1:${port}/devtools/page/${id}` });
    }
    res.statusCode = 404; res.end('{}');
  });
  const wss = new WebSocketServer({ server: httpServer });
  wss.on('connection', (ws, req) => {
    const pathName = String(req.url ?? '');
    ws.on('message', (raw) => {
      let msg: { id?: number; method?: string; params?: Record<string, unknown> };
      try { msg = JSON.parse(String(raw)); } catch { return; }
      if (typeof msg.id !== 'number') return;
      const method = String(msg.method ?? '');
      const reply = (result: unknown) => ws.send(JSON.stringify({ id: msg.id, result }));
      if (method === 'Runtime.evaluate') {
        const expr = String((msg.params as { expression?: string })?.expression ?? '');
        if (expr.includes('document.readyState')) return reply({ result: { value: 'complete' } });
        return reply({ result: { value: null } });
      }
      if (method === 'Page.navigate') {
        state.navigations.push({ path: pathName, url: String((msg.params as { url?: string })?.url ?? '') });
        return reply({});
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
    db.prepare('INSERT INTO wa_tasks (id, project_id, context_json) VALUES (?, ?, ?)').run('task-4b3', 'p1', '{}');
    db.prepare('INSERT OR REPLACE INTO wa_settings (key, value) VALUES (?, ?)').run('publish.browser_enabled', 'true');
    const deps = {
      db, ctx: { dataDir: tmp }, taskId: 'task-4b3', projectId: 'p1', workingDir: tmp,
      logger: { info: () => {}, warn: () => {}, error: () => {} },
    } as never as Parameters<typeof browserTools>[0];
    const open = async (args: Record<string, unknown>) => JSON.parse(await (browserTools(deps).browser_open.execute as (a: unknown) => Promise<string>)(args)) as Record<string, unknown>;

    const bad = await open({ url: 'https://evil.com/' });
    ok(String(bad.error ?? '').includes('不在白名单'), 'A1 白名单外仍拒');

    const r1 = await open({ url: 'https://mp.weixin.qq.com/cgi-bin/appmsg?x=1' });
    eq([r1.ok, r1.mode, r1.targetId], [true, 'navigate', 'wx'], 'B1 同 hostname 复用现有标签页');
    eq(state.navigations.length, 1, 'B2 仅导航 1 次');
    eq(state.navigations[0], { path: '/devtools/page/wx', url: 'https://mp.weixin.qq.com/cgi-bin/appmsg?x=1' }, 'B3 导航落在公众号标签页（不是首标签误伤）');
    eq(state.newCalls.length, 0, 'B4 未新开标签页');

    const r2 = await open({ url: 'https://baijiahao.baidu.com/' });
    eq([r2.ok, r2.mode, r2.targetId], [true, 'new', 'new-1'], 'B5 异域无同 hostname ⇒ 新开标签页');
    eq(state.newCalls, ['https://baijiahao.baidu.com/'], 'B6 /json/new 被调用一次');
    eq(state.navigations.length, 1, 'B7 未导航任何现有标签页（不碰公众号/头条）');

    const r3 = await open({ url: 'https://mp.toutiao.com/profile_v4/graphic/publish', targetId: 'tt' });
    eq([r3.ok, r3.mode, r3.targetId], [true, 'navigate', 'tt'], 'B8 显式 targetId 生效');
    eq(state.navigations.length, 2, 'B9 导航计数 +1');
    eq(state.navigations[1], { path: '/devtools/page/tt', url: 'https://mp.toutiao.com/profile_v4/graphic/publish' }, 'B10 导航落在指定头条标签页');
    ok(state.navigations.filter((n) => n.path.endsWith('/wx')).length === 1, 'B11 公众号标签页未被再次导航');

    const r4 = await open({ url: 'https://mp.toutiao.com/x', targetId: 'nope' });
    ok(String(r4.error ?? '').includes('找不到标签页'), 'B12 未知 targetId ⇒ 明确报错');
    eq(state.navigations.length, 2, 'B13 未知 targetId 未产生导航');

    const r5 = await open({ url: 'https://evil.com/x', targetId: 'tt' });
    ok(String(r5.error ?? '').includes('不在白名单'), 'B14 带 targetId 仍先过白名单');
    eq(state.navigations.length, 2, 'B15 被拒未导航');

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
