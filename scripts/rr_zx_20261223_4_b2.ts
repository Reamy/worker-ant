/**
 * zx_20261223_4 B2 受控复跑：发布闸防误伤导航入口（E3）。
 *
 * 分组：
 *   A 导航/标题类入口豁免（非按钮、实测安全文案/导航容器/heading）——不拦、真点击
 *   B 真发布按钮仍被拦（button/role=button、非豁免文案、旧夹具无元数据、显式 publish:true 仍走确认）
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

interface TargetMeta { x: number; y: number; text: string; tagName?: string; role?: string; isNavigation?: boolean; isHeading?: boolean; isButtonLike?: boolean }

async function main(): Promise<void> {
  const state = {
    url: 'https://baijiahao.baidu.com/',
    title: '百家号',
    text: '首页正文',
    clicks: [] as Array<{ x: number; y: number }>,
    maps: {
      'text=发布作品': { x: 10, y: 20, text: '发布作品', tagName: 'div', role: '', isNavigation: true, isHeading: false, isButtonLike: false } as TargetMeta,
      'text=发布微头条': { x: 30, y: 40, text: '发布微头条', tagName: 'h2', role: '', isNavigation: false, isHeading: true, isButtonLike: false } as TargetMeta,
      'text=去创作': { x: 50, y: 60, text: '去创作', tagName: 'button', role: '', isNavigation: false, isHeading: false, isButtonLike: true } as TargetMeta,
      'text=发布': { x: 70, y: 80, text: '发布', tagName: 'button', role: '', isNavigation: false, isHeading: false, isButtonLike: true } as TargetMeta,
      'text=发布作品按钮': { x: 11, y: 22, text: '发布作品按钮', tagName: 'button', role: 'button', isNavigation: false, isHeading: false, isButtonLike: true } as TargetMeta,
      '#nav-publish': { x: 12, y: 24, text: '发布作品', tagName: 'div', role: '', isNavigation: true, isHeading: false, isButtonLike: false } as TargetMeta,
      '#plain-div': { x: 13, y: 26, text: '发布文章', tagName: 'div', role: '', isNavigation: false, isHeading: false, isButtonLike: false } as TargetMeta,
    } as Record<string, TargetMeta>,
    legacy: false,
  };

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), `${SELF}-`));
  let port = 0;
  const httpServer = http.createServer((req, res) => {
    const u = new URL(req.url ?? '/', 'http://127.0.0.1');
    const json = (v: unknown) => { res.setHeader('content-type', 'application/json'); res.end(JSON.stringify(v)); };
    if (u.pathname === '/json/version') return json({ Browser: 'Chrome/Fake-B2', webSocketDebuggerUrl: `ws://127.0.0.1:${port}/devtools/browser/fake` });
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
        const findKey = (): string => {
          if (expr.includes('wa:text')) {
            const m = expr.match(/const want = ("(?:[^"\\]|\\.)*")/);
            return m ? `text=${String(JSON.parse(m[1]))}` : '';
          }
          return Object.keys(state.maps).find((k) => !k.startsWith('text=') && expr.includes(JSON.stringify(k))) ?? '';
        };
        if (expr.includes('wa:text') || expr.includes('wa:center')) {
          const key = findKey();
          const t = state.maps[key];
          if (!t) return reply({ result: { value: null } });
          // 旧夹具模拟：只返回 {x,y,text}，无元数据
          if (state.legacy) return reply({ result: { value: { x: t.x, y: t.y, text: t.text } } });
          return reply({ result: { value: { ...t } } });
        }
        if (expr.includes('location.href')) return reply({ result: { value: { url: state.url, title: state.title, text: state.text } } });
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
    db.prepare('INSERT INTO wa_tasks (id, project_id, context_json) VALUES (?, ?, ?)').run('task-4b2', 'p1', '{}');
    const set = db.prepare('INSERT OR REPLACE INTO wa_settings (key, value) VALUES (?, ?)');
    set.run('publish.browser_enabled', 'true');
    set.run('publish.browser_act', 'true');
    set.run('publish.browser_publish', 'false');
    let pauseCount = 0;
    const deps = {
      db, ctx: { dataDir: tmp }, taskId: 'task-4b2', projectId: 'p1', workingDir: tmp,
      logger: { info: () => {}, warn: () => {}, error: () => {} },
      pauseForDecision: () => { pauseCount++; return JSON.stringify({ status: 'paused' }); },
    } as never as Parameters<typeof browserTools>[0];
    const tools = browserTools(deps);
    const click = async (selector: string, extra: Record<string, unknown> = {}) => JSON.parse(await (tools.browser_act.execute as (a: unknown) => Promise<string>)({ action: 'click', selector, ...extra })) as Record<string, unknown>;
    const resetClicks = () => { state.clicks.length = 0; };

    // A1 百家号首页「发布作品」：导航容器内非按钮 ⇒ 放行并真点击
    resetClicks();
    const a1 = await click('text=发布作品');
    eq([a1.ok, !!a1.requires_publish_switch, state.clicks.length], [true, false, 1], 'A1 导航文案「发布作品」（非按钮/导航内）不被拦且点击');

    // A2 头条号页面标题「发布微头条」：heading ⇒ 放行
    resetClicks();
    const a2 = await click('text=发布微头条');
    eq([a2.ok, !!a2.requires_publish_switch, state.clicks.length], [true, false, 1], 'A2 标题文案「发布微头条」（heading）不被拦');

    // A3 CSS 选择器落在导航容器内
    resetClicks();
    const a3 = await click('#nav-publish');
    eq([a3.ok, !!a3.requires_publish_switch, state.clicks.length], [true, false, 1], 'A3 CSS 导航容器元素不被拦');

    // A4 普通按钮「去创作」本来就不含发布词
    resetClicks();
    const a4 = await click('text=去创作');
    eq([a4.ok, !!a4.requires_publish_switch, state.clicks.length], [true, false, 1], 'A4 非发布入口按钮照常');

    // B1 真发布按钮（button）⇒ 仍被发布闸拦、无点击
    resetClicks();
    const b1 = await click('text=发布');
    eq([b1.ok, b1.requires_publish_switch, b1.setting, state.clicks.length], [false, true, 'publish.browser_publish', 0], 'B1 真「发布」按钮仍被闸拦');
    resetClicks();
    const b2 = await click('text=发布作品按钮');
    eq([b2.requires_publish_switch, state.clicks.length], [true, 0], 'B2 按钮文案含「发布作品」也不豁免');

    // B3 非导航 div 的「发布文章」仍按发布词拦截（防滥用豁免）
    resetClicks();
    const b3 = await click('#plain-div');
    eq([b3.requires_publish_switch, state.clicks.length], [true, 0], 'B3 非导航普通 div 仍被拦');

    // B4 显式 publish:true 甚至对导航元素也不豁免（需发布闸开 → 走确认暂停）
    set.run('publish.browser_publish', 'true');
    resetClicks();
    const beforePause = pauseCount;
    const b4 = await click('text=发布作品', { publish: true });
    ok(String(JSON.stringify(b4)).includes('paused'), 'B4 显式 publish:true 仍走逐次确认暂停', JSON.stringify(b4).slice(0, 160));
    eq([state.clicks.length, pauseCount > beforePause], [0, true], 'B5 显式 publish:true 未点击且已请求用户确认');
    set.run('publish.browser_publish', 'false');

    // B6 旧夹具（元数据缺省）：「发布」仍拦，行为兼容
    state.legacy = true;
    resetClicks();
    const legacyBlocked = await click('text=发布');
    eq([legacyBlocked.requires_publish_switch, state.clicks.length], [true, 0], 'B6 元数据缺省时旧行为不变（发布仍拦）');
    resetClicks();
    const legacyNav = await click('text=发布作品');
    eq([legacyNav.requires_publish_switch, state.clicks.length], [true, 0], 'B7 元数据缺省时导航文案按旧词表仍拦（不静默放宽）');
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
