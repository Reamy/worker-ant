/**
 * zx_20261222_5 B1 受控复跑：浏览器代发原语补齐（同源 iframe / scroll / wait / 更多按键 / 读选择器）。
 *
 * 分组：
 *   A 源码/导出面：cdp.ts 含 WA_FRAME_PRELUDE/contentDocument/scrollPage/waitForPage；policy 不变
 *   B 真工具（假 CDP）：scroll（window/selector）、wait（ms/selector/超时）、press 新按键、browser_read selector、
 *     publish 拒绝规则、审计行、iframe token 保留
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

function newDb(): DatabaseSync {
  const db = new DatabaseSync(':memory:');
  db.exec(`
    CREATE TABLE wa_settings (key TEXT PRIMARY KEY, value TEXT);
    CREATE TABLE wa_tasks (id TEXT PRIMARY KEY, project_id TEXT, context_json TEXT, updated_at TEXT);
    CREATE TABLE wa_audit_events (id TEXT PRIMARY KEY, actor_kind TEXT NOT NULL DEFAULT '', actor_ref TEXT NOT NULL DEFAULT '', action TEXT NOT NULL, target_type TEXT NOT NULL DEFAULT '', target_id TEXT NOT NULL DEFAULT '', detail_json TEXT NOT NULL DEFAULT '{}', created_at TEXT DEFAULT (datetime('now')));
  `);
  db.prepare('INSERT INTO wa_tasks (id, project_id, context_json) VALUES (?, ?, ?)').run('task-b1', 'p1', '{}');
  const set = db.prepare('INSERT OR REPLACE INTO wa_settings (key, value) VALUES (?, ?)');
  for (const [k, v] of [['publish.browser_enabled', 'true'], ['publish.browser_act', 'true'], ['publish.browser_publish', 'true']]) set.run(k, v);
  return db;
}

async function main(): Promise<void> {
  console.log('\n【A】源码 / 导出面');
  {
    const cdpSrc = fs.readFileSync(path.join(root, 'apps/worker-ant-desktop/src/main/core/browser/cdp.ts'), 'utf-8');
    ok(cdpSrc.includes('WA_FRAME_PRELUDE') && cdpSrc.includes('contentDocument') && cdpSrc.includes('waDocs'),
      'A1 cdp.ts 含同源 iframe 查找前奏（contentDocument/waDocs）');
    ok(cdpSrc.includes('export async function scrollPage') && cdpSrc.includes('export async function waitForPage'),
      'A2 scrollPage / waitForPage 已导出');
    for (const k of ['PageDown', 'PageUp', 'ArrowDown', 'ArrowUp', 'Home', 'End']) {
      ok(cdpSrc.includes(`${k}: { code: '${k}'`), `A3 按键白名单含 ${k}`);
    }
    ok(cdpSrc.includes("el.ownerDocument || document").valueOf() && cdpSrc.includes('scrollIntoView'),
      'A4 iframe 内 execCommand 走 ownerDocument；scrollIntoView 存在');
    const toolsSrc = fs.readFileSync(path.join(root, 'apps/worker-ant-desktop/src/main/core/tools/browser.ts'), 'utf-8');
    ok(toolsSrc.includes("action === 'scroll'") && toolsSrc.includes("action === 'wait'") && toolsSrc.includes('args.selector ?? \'\'')
      && toolsSrc.includes('readElementText'), 'A5 browser.ts 接入 scroll/wait 与 read selector');
  }

  console.log('\n【B】真工具（假 CDP）');
  const state = {
    url: 'https://mp.toutiao.com/profile_v4/index', title: '头条号', text: '创作者后台正文',
    clickText: '发布', editorText: '评论A', scrollY: 0, ready: true, scrollFound: true, methods: [] as string[],
    lastKey: '', uploadedFiles: [] as string[], expressions: [] as string[],
  };
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), `${SELF}-`));
  fs.mkdirSync(path.join(tmp, 'business-plan/materials/images'), { recursive: true });
  fs.writeFileSync(path.join(tmp, 'business-plan/materials/images/ok.png'), 'x');
  let port = 0;
  const httpServer = http.createServer((req, res) => {
    const u = new URL(req.url ?? '/', 'http://127.0.0.1');
    const json = (v: unknown) => { res.setHeader('content-type', 'application/json'); res.end(JSON.stringify(v)); };
    if (u.pathname === '/json/version') return json({ Browser: 'Chrome/Fake-B1', webSocketDebuggerUrl: `ws://127.0.0.1:${port}/devtools/browser/fake` });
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
      state.methods.push(method);
      const reply = (result: unknown) => ws.send(JSON.stringify({ id: msg.id, result }));
      if (method === 'Runtime.evaluate') {
        const params = msg.params as { expression?: string; returnByValue?: boolean };
        if (typeof params?.expression === 'string') state.expressions.push(params.expression);
        if (params?.returnByValue === false) return reply({ result: { objectId: 'obj-file-input' } });
        const expr = String(params?.expression ?? '');
        if (expr.includes('wa:focus')) return reply({ result: { value: true } });
        if (expr.includes('wa:close')) return reply({ result: { value: null } });
        if (expr.includes('wa:read')) {
          if (expr.includes('#missing')) return reply({ result: { value: null } });
          return reply({ result: { value: { text: state.editorText } } });
        }
        if (expr.includes('wa:describe')) return reply({ result: { value: { tagName: 'DIV', isContentEditable: true, role: 'textbox', type: '' } } });
        if (expr.includes('wa:exec')) return reply({ result: { value: true } });
        if (expr.includes('wa:text')) return reply({ result: { value: { x: 70, y: 80, text: '下一步' } } });
        if (expr.includes('wa:scroll')) {
          if (expr.includes('scrollIntoView')) {
            if (!state.scrollFound) return reply({ result: { value: { ok: false, found: false, y: state.scrollY } } });
            state.scrollY = 888;
            return reply({ result: { value: { ok: true, found: true, y: state.scrollY } } });
          }
          if (expr.includes('window.scrollTo(0, 0)')) state.scrollY = 0;
          else if (expr.includes('scrollTo(0, Math.max')) state.scrollY = 9999;
          else if (expr.includes('scrollBy(0, -')) state.scrollY = Math.max(0, state.scrollY - 600);
          else state.scrollY += 600;
          return reply({ result: { value: { ok: true, y: state.scrollY } } });
        }
        if (expr.includes('wa:wait')) {
          if (expr.includes("selector") || expr.includes('#ready') || expr.includes('评论')) return reply({ result: { value: state.ready } });
          return reply({ result: { value: state.ready } });
        }
        if (expr.includes('wa:page') || expr.includes('location.href')) return reply({ result: { value: { url: state.url, title: state.title, text: state.text } } });
        if (expr.includes('document.readyState')) return reply({ result: { value: 'complete' } });
        if (expr.includes('getBoundingClientRect')) return reply({ result: { value: { x: 50, y: 60, text: state.clickText } } });
        return reply({ result: { value: null } });
      }
      if (method === 'Input.dispatchKeyEvent') {
        const p = msg.params as { key?: string; code?: string };
        state.lastKey = String(p?.key ?? '');
        return reply({});
      }
      if (method === 'DOM.setFileInputFiles') { state.uploadedFiles.push(...(((msg.params as { files?: string[] })?.files) ?? [])); return reply({}); }
      return reply({});
    });
  });
  await new Promise<void>((resolve) => httpServer.listen(0, '127.0.0.1', resolve));
  port = (httpServer.address() as { port: number }).port;
  process.env.WA_BROWSER_PORT = String(port);

  try {
    const db = newDb();
    const deps = {
      db, ctx: { dataDir: tmp }, taskId: 'task-b1', projectId: 'p1', workingDir: tmp,
      logger: { info: () => {}, warn: () => {}, error: () => {} },
      pauseForDecision: () => JSON.stringify({ status: 'paused' }),
    } as never as Parameters<typeof browserTools>[0];
    const tools = browserTools(deps);
    const run = async (name: keyof typeof tools, args: unknown = {}) => JSON.parse(await (tools[name].execute as (a: unknown) => Promise<string>)(args)) as Record<string, unknown>;

    const s1 = await run('browser_act', { action: 'scroll', direction: 'down', amount: 500 });
    eq(s1.ok, true, 'B1 scroll down 成功');
    eq((s1.scroll as { y?: number })?.y, 600, 'B2 scroll 返回 y（假 CDP 固定 +600）');
    const s2 = await run('browser_act', { action: 'scroll', direction: 'selector', selector: '#comments' });
    eq(s2.ok, true, 'B3 scroll selector 成功');
    eq((s2.scroll as { found?: boolean })?.found, true, 'B4 scroll selector found=true');
    state.scrollFound = false;
    const s3 = await run('browser_act', { action: 'scroll', selector: '#gone' });
    eq(s3.ok, false, 'B5 scroll 找不到元素 ⇒ ok:false（不抛）');
    state.scrollFound = true;
    const s4 = await run('browser_act', { action: 'scroll', direction: 'top' });
    eq((s4.scroll as { y?: number })?.y, 0, 'B6 scroll top');
    const sBad = await run('browser_act', { action: 'scroll', direction: 'left' });
    ok(String(sBad.error ?? '').includes('不支持的滚动方向'), 'B7 非法方向拒绝');
    const sPub = await run('browser_act', { action: 'scroll', publish: true });
    ok(String(sPub.error ?? '').includes('不接受 publish'), 'B8 scroll 不接受 publish:true');

    state.ready = true;
    const w1 = await run('browser_act', { action: 'wait', selector: '#ready', ms: 500 });
    eq(w1.ok, true, 'B9 wait selector 已出现 ⇒ ok:true');
    eq((w1.wait as { found?: boolean })?.found, true, 'B10 wait found=true');
    const wMs = await run('browser_act', { action: 'wait', ms: 60 });
    eq(wMs.ok, true, 'B11 wait ms 模式成功');
    state.ready = false;
    const wTo = await run('browser_act', { action: 'wait', selector: '#never', ms: 120 });
    eq(wTo.ok, false, 'B12 wait 超时 ⇒ ok:false');
    ok(String(wTo.error ?? '').includes('等待超时'), 'B13 wait 超时报错含原因');
    state.ready = true;
    const wPub = await run('browser_act', { action: 'wait', ms: 10, publish: true });
    ok(String(wPub.error ?? '').includes('不接受 publish'), 'B14 wait 不接受 publish:true');

    for (const key of ['PageDown', 'PageUp', 'ArrowDown', 'ArrowUp', 'Home', 'End', 'Space']) {
      const r = await run('browser_act', { action: 'press', key });
      ok(r.ok === true && state.lastKey === key, `B15 press ${key} 放行`);
    }

    state.editorText = '评论A：怎么试用？';
    const rSel = await run('browser_read', { selector: '#comments' });
    eq(rSel.ok, true, 'B16 browser_read selector 成功');
    eq(rSel.text, '评论A：怎么试用？', 'B17 返回元素文本');
    const rMiss = await run('browser_read', { selector: '#missing' });
    ok(String(rMiss.error ?? '').includes('找不到元素'), 'B18 selector 找不到 ⇒ 如实报错');
    state.editorText = '请输入验证码';
    const rBlk = await run('browser_read', { selector: '#comments' });
    ok(Array.isArray(rBlk.blockers) && (rBlk.blockers as unknown[]).length === 1, 'B19 selector 文本含验证码 ⇒ blockers 报告');
    state.editorText = '评论A';

    const up = await run('browser_act', { action: 'upload', selector: 'input[type=file]', file: 'business-plan/materials/images/ok.png' });
    ok(up.ok === true && state.uploadedFiles.length === 1, 'B20 upload 在 iframe 脚本改造后仍可走（假 CDP returnByValue=false 不变）');

    let badExpr = '';
    for (const e of state.expressions) {
      try { new Function(e); } catch (err) { badExpr = `${e.slice(0, 120)} :: ${(err as Error).message}`; break; }
    }
    ok(state.expressions.length >= 10, 'B22b 捕获到下发页面的脚本', String(state.expressions.length));
    ok(!badExpr, 'B22c 所有下发页面的固定脚本语法合法（new Function 可解析）', badExpr);
    const audits = db.prepare("SELECT action, detail_json FROM wa_audit_events WHERE action = 'browser.act'").all() as Array<{ action: string; detail_json: string }>;
    ok(audits.length >= 10, 'B21 每次动作有审计行', String(audits.length));
    ok(audits.some((a) => a.detail_json.includes('"direction":"down"')), 'B22 scroll 审计含 direction');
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
