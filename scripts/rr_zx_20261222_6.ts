/**
 * zx_20261222_6 受控复跑：微信公众号实测修复
 *   A 纯判据：登录墙新词形 / 源码导出面
 *   B 浏览器工具（假 CDP）：fields 快照 / iframe >>> 选择器 / 隐藏 #title fill 零副作用 /
 *     可见 ProseMirror fill / type 焦点校验与可选 selector / 所有下发脚本 new Function 语法校验
 *   C 技能/文档：promotion_ops 公众号操作卡
 */
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { WebSocketServer } from 'ws';
import { detectBrowserBlocker } from '../apps/worker-ant-desktop/src/main/core/browser/policy.js';
import { browserTools } from '../apps/worker-ant-desktop/src/main/core/tools/browser.js';
import { executeSkill } from '../apps/worker-ant-desktop/src/main/core/skill-registry.js';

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
const SEL_TITLE_HIDDEN = '#title';
const SEL_TITLE_VISIBLE = '.ProseMirror';
const SEL_BODY = 'iframe#ueditor_0 >>> body[contenteditable]';

function newDb(): DatabaseSync {
  const db = new DatabaseSync(':memory:');
  db.exec(`
    CREATE TABLE wa_settings (key TEXT PRIMARY KEY, value TEXT);
    CREATE TABLE wa_tasks (id TEXT PRIMARY KEY, project_id TEXT, context_json TEXT, updated_at TEXT);
    CREATE TABLE wa_audit_events (id TEXT PRIMARY KEY, actor_kind TEXT NOT NULL DEFAULT '', actor_ref TEXT NOT NULL DEFAULT '', action TEXT NOT NULL, target_type TEXT NOT NULL DEFAULT '', target_id TEXT NOT NULL DEFAULT '', detail_json TEXT NOT NULL DEFAULT '{}', created_at TEXT DEFAULT (datetime('now')));
  `);
  db.prepare('INSERT INTO wa_tasks (id, project_id, context_json) VALUES (?, ?, ?)').run('task-r6', 'p1', '{}');
  const set = db.prepare('INSERT OR REPLACE INTO wa_settings (key, value) VALUES (?, ?)');
  for (const [k, v] of [['publish.browser_enabled', 'true'], ['publish.browser_act', 'true'], ['publish.browser_publish', 'true']]) set.run(k, v);
  return db;
}

async function main(): Promise<void> {
  console.log('\n【A】登录墙词形 / 源码导出面');
  {
    eq(detectBrowserBlocker('使用账号登录\n微信扫一扫，选择公众平台账号登录')?.kind, 'login', 'A1 公众号登录页文本判 login');
    eq(detectBrowserBlocker('使用账号登录')?.kind, 'login', 'A2 使用账号登录判 login');
    eq(detectBrowserBlocker('微信扫一扫')?.kind, 'login', 'A3 微信扫一扫判 login');
    eq(detectBrowserBlocker('这是一篇正常的文章'), null, 'A4 正常正文不误报');
    const cdpSrc = fs.readFileSync(path.join(root, 'apps/worker-ant-desktop/src/main/core/browser/cdp.ts'), 'utf-8');
    ok(cdpSrc.includes('describePageFields') && cdpSrc.includes('wa:fields') && cdpSrc.includes('wa:active'), 'A5 cdp.ts 含 fields 快照 / active 探测');
    ok(cdpSrc.includes("split('>>>')"), 'A6 cdp.ts 支持 >>> iframe 选择器');
    ok(cdpSrc.includes('目标存在但不可见') && cdpSrc.includes('聚焦失败或焦点不在目标元素'), 'A7 fill 安全拒绝路径在册');
    const browserSrc = fs.readFileSync(path.join(root, 'apps/worker-ant-desktop/src/main/core/tools/browser.ts'), 'utf-8');
    ok(browserSrc.includes('fields: { type: \'boolean\'') && browserSrc.includes('describePageFields'), 'A8 browser_read fields 参数接线');
    ok(browserSrc.includes('cdp.typeText(session, String(args.text), args.selector)'), 'A9 browser_act type 支持 selector');
  }

  console.log('\n【B】真工具（假 CDP）');
  type FakeEl = { tag: string; tagName: string; ce: boolean; role: string; type: string; visible: boolean; width: number; height: number; editable: boolean; text: string; id: string; cls: string; ph: string };
  const mk = (o: Partial<FakeEl>): FakeEl => ({ tag: 'div', tagName: 'DIV', ce: false, role: '', type: '', visible: true, width: 100, height: 30, editable: false, text: '', id: '', cls: '', ph: '', ...o });
  const els: Record<string, FakeEl> = {
    [SEL_TITLE_HIDDEN]: mk({ tag: 'textarea', tagName: 'TEXTAREA', visible: false, width: 578, height: 0, editable: true, text: '', id: 'title', ph: '请在这里输入标题' }),
    [SEL_TITLE_VISIBLE]: mk({ tag: 'div', tagName: 'DIV', ce: true, role: 'textbox', visible: true, width: 578, height: 690, editable: true, text: '', cls: 'ProseMirror', ph: '请在这里输入标题' }),
    [SEL_BODY]: mk({ tag: 'body', tagName: 'BODY', ce: true, visible: true, width: 800, height: 600, editable: true, text: '旧正文', cls: 'contenteditable' }),
  };
  const fieldsFixture = [
    { frame: '', selector: SEL_TITLE_HIDDEN, tag: 'textarea', type: 'text', id: 'title', className: 'frm_input', name: '', placeholder: '请在这里输入标题', ariaLabel: '', role: '', contenteditable: false, disabled: false, readOnly: false, visible: false, rect: { x: 10, y: 10, width: 578, height: 0 }, textHead: '' },
    { frame: '', selector: SEL_TITLE_VISIBLE, tag: 'div', type: '', id: '', className: 'ProseMirror', name: '', placeholder: '请在这里输入标题', ariaLabel: '', role: 'textbox', contenteditable: true, disabled: false, readOnly: false, visible: true, rect: { x: 10, y: 10, width: 578, height: 690 }, textHead: '标题' },
    { frame: 'iframe#ueditor_0', selector: SEL_BODY, tag: 'body', type: '', id: '', className: 'contenteditable', name: '', placeholder: '', ariaLabel: '', role: '', contenteditable: true, disabled: false, readOnly: false, visible: true, rect: { x: 0, y: 0, width: 800, height: 600 }, textHead: '旧正文' },
    { frame: '', selector: 'button:nth-of-type(1)', tag: 'button', type: 'button', id: '', className: 'weui-btn', name: '', placeholder: '', ariaLabel: '', role: '', contenteditable: false, disabled: false, readOnly: false, visible: true, rect: { x: 0, y: 0, width: 90, height: 32 }, textHead: '保存为草稿' },
  ];
  const state = {
    url: 'https://mp.weixin.qq.com/cgi-bin/appmsg?t=media/appmsg_edit&action=edit',
    title: '公众号', text: '公众号编辑器页面', activeSel: null as string | null,
    insertCalls: 0, execCalls: 0, expressions: [] as string[], methods: [] as string[],
  };
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), `${SELF}-`));
  let port = 0;
  const httpServer = http.createServer((req, res) => {
    const u = new URL(req.url ?? '/', 'http://127.0.0.1');
    const json = (v: unknown) => { res.setHeader('content-type', 'application/json'); res.end(JSON.stringify(v)); };
    if (u.pathname === '/json/version') return json({ Browser: 'Chrome/Fake-R6', webSocketDebuggerUrl: `ws://127.0.0.1:${port}/devtools/browser/fake` });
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
        if (expr.includes('wa:fields')) return reply({ result: { value: fieldsFixture } });
        if (expr.includes('wa:active')) {
          const a = state.activeSel ? els[state.activeSel] : null;
          return reply({ result: { value: a
            ? { editable: a.editable, tag: a.tag, id: a.id, className: a.cls, isContentEditable: a.ce, visible: a.visible, width: a.width, height: a.height }
            : { editable: false, tag: 'body', id: '', className: '', isContentEditable: false, visible: true, width: 1200, height: 746 } } });
        }
        if (expr.includes('wa:validate')) {
          const m = expr.match(/wa:validate\s*\(\s*("(?:[^"\\]|\\.)*")\s*\)/);
          const sel = m ? String(JSON.parse(m[1])) : '';
          const el = els[sel];
          return reply({ result: { value: el ? { visible: el.visible, width: el.width, height: el.height, editable: el.editable } : null } });
        }
        if (expr.includes('wa:focus')) {
          const sel = Object.keys(els).find((k) => expr.includes(JSON.stringify(k))) ?? '';
          const el = els[sel];
          if (!el || !el.visible || !el.editable) return reply({ result: { value: false } });
          state.activeSel = sel;
          return reply({ result: { value: true } });
        }
        if (expr.includes('wa:describe')) {
          const sel = Object.keys(els).find((k) => expr.includes(JSON.stringify(k))) ?? '';
          const el = els[sel];
          if (!el) return reply({ result: { value: null } });
          return reply({ result: { value: { tagName: el.tagName, isContentEditable: el.ce, role: el.role, type: el.type, visible: el.visible, width: el.width, height: el.height, editable: el.editable } } });
        }
        if (expr.includes('wa:read')) {
          const sel = Object.keys(els).find((k) => expr.includes(JSON.stringify(k))) ?? '';
          const el = els[sel];
          return reply({ result: { value: el ? { text: el.text } : null } });
        }
        if (expr.includes('wa:exec')) {
          state.execCalls++;
          const sel = Object.keys(els).find((k) => expr.includes(JSON.stringify(k))) ?? '';
          if (els[sel] && state.activeSel === sel) {
            const m = expr.match(/insertText', false, ("(?:[^"\\]|\\.)*")\)/);
            if (m) els[sel]!.text = String(JSON.parse(m[1]));
          }
          return reply({ result: { value: true } });
        }
        if (expr.includes('wa:page') || expr.includes('location.href')) return reply({ result: { value: { url: state.url, title: state.title, text: state.text } } });
        if (expr.includes('document.readyState')) return reply({ result: { value: 'complete' } });
        if (expr.includes('getBoundingClientRect')) return reply({ result: { value: { x: 50, y: 60, text: '' } } });
        return reply({ result: { value: null } });
      }
      if (method === 'Input.insertText') {
        state.insertCalls++;
        const text = String((msg.params as { text?: string })?.text ?? '');
        if (state.activeSel && els[state.activeSel]) els[state.activeSel]!.text = text;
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
    const db = newDb();
    const deps = {
      db, ctx: { dataDir: tmp }, taskId: 'task-r6', projectId: 'p1', workingDir: tmp,
      logger: { info: () => {}, warn: () => {}, error: () => {} },
      pauseForDecision: () => JSON.stringify({ status: 'paused' }),
    } as never as Parameters<typeof browserTools>[0];
    const tools = browserTools(deps);
    const run = async (name: keyof typeof tools, args: unknown = {}) => JSON.parse(await (tools[name].execute as (a: unknown) => Promise<string>)(args)) as Record<string, unknown>;

    const fields = await run('browser_read', { fields: true });
    eq(fields.ok, true, 'B1 browser_read fields 成功');
    ok(Array.isArray(fields.fields) && (fields.fields as unknown[]).length === 4, 'B2 fields 快照 4 项');
    ok((fields.fields as Array<{ selector: string; visible: boolean }>).some((f) => f.selector === SEL_BODY && f.visible), 'B3 快照含 iframe >>> 正文快照且可见');
    ok((fields.fields as Array<{ selector: string; visible: boolean }>).some((f) => f.selector === SEL_TITLE_HIDDEN && f.visible === false), 'B4 快照如实标出隐藏 #title');

    const bodyRead = await run('browser_read', { selector: SEL_BODY });
    eq(bodyRead.text, '旧正文', 'B5 browser_read 支持 >>> 读 iframe 正文');

    const before = state.insertCalls;
    const hiddenFill = await run('browser_act', { action: 'fill', selector: SEL_TITLE_HIDDEN, text: 'SHOULD_NOT_WRITE' });
    ok(!('ok' in hiddenFill && hiddenFill.ok === true) && String(hiddenFill.error ?? '').includes('不可见'), 'B6 隐藏 #title fill 被拒（错误含不可见）', String(hiddenFill.error ?? ''));
    eq([state.insertCalls, state.execCalls], [before, 0], 'B7 被拒时零输入/零 exec 副作用');
    eq([els[SEL_BODY]!.text, els[SEL_TITLE_HIDDEN]!.text], ['旧正文', ''], 'B8 被拒后正文/目标文本均未变');

    const titleFill = await run('browser_act', { action: 'fill', selector: SEL_TITLE_VISIBLE, text: '链接测试｜标题' });
    eq(titleFill.ok, true, 'B9 可见 ProseMirror fill 成功');
    eq(state.insertCalls, before + 1, 'B10 可见 fill 发送 1 次 Input.insertText');
    eq(els[SEL_TITLE_VISIBLE]!.text, '链接测试｜标题', 'B11 标题元素文本已更新');
    eq(els[SEL_BODY]!.text, '旧正文', 'B12 正文未被误写');

    const bodyFill = await run('browser_act', { action: 'fill', selector: SEL_BODY, text: '这是正文\n第二段' });
    eq(bodyFill.ok, true, 'B13 iframe >>> body fill 成功');
    ok(els[SEL_BODY]!.text.includes('这是正文'), 'B14 iframe 正文已更新');

    state.activeSel = null;
    const beforeType = state.insertCalls;
    const typeNoFocus = await run('browser_act', { action: 'type', text: '误输入' });
    ok(String(typeNoFocus.error ?? '').includes('当前焦点不是可见可编辑元素'), 'B15 type 无焦点可编辑 ⇒ 拒');
    eq(state.insertCalls, beforeType, 'B16 拒时零输入');
    const typeHidden = await run('browser_act', { action: 'type', selector: SEL_TITLE_HIDDEN, text: 'x' });
    ok(String(typeHidden.error ?? '').includes('不可见'), 'B17 type 指定隐藏目标 ⇒ 拒');
    const typeOk = await run('browser_act', { action: 'type', selector: SEL_BODY, text: '追加' });
    eq(typeOk.ok, true, 'B18 type 带可见 selector ⇒ 成功');
    eq(state.activeSel, SEL_BODY, 'B19 type 前已聚焦目标');

    let badExpr = '';
    for (const e of state.expressions) {
      try { new Function(e); } catch (err) { badExpr = `${e.slice(0, 140)} :: ${(err as Error).message}`; break; }
    }
    ok(state.expressions.length >= 10, 'B20 捕获到下发脚本', String(state.expressions.length));
    ok(!badExpr, 'B21 所有下发页面脚本语法合法（new Function）', badExpr);
    const audits = db.prepare("SELECT COUNT(*) AS c FROM wa_audit_events WHERE action = 'browser.act'").get() as { c: number };
    ok(audits.c >= 2, 'B22 动作有审计行', String(audits.c));
    db.close();
  } finally {
    wss.close(); httpServer.close(); fs.rmSync(tmp, { recursive: true, force: true });
  }

  console.log('\n【C】技能/文档');
  {
    const sk = JSON.parse(await executeSkill('promotion_ops', '')) as { instructions?: string };
    const ins = String(sk.instructions ?? '');
    for (const needle of ['fields:true', 'iframe#ueditor_0 >>> body[contenteditable]', '保存为草稿', '绝不点 发表/群发/发布', '隐藏 textarea#title']) {
      ok(ins.includes(needle), `C1 promotion_ops 含「${needle}」`);
    }
    const tpl = fs.readFileSync(path.join(root, 'apps/worker-ant-desktop/src/main/core/task-templates.ts'), 'utf-8');
    ok(tpl.includes("browser_read({fields:true})") && tpl.includes('>>>'), 'C2 推广模板含 fields 快照与 iframe 选择器提示');
    const doc = fs.readFileSync(path.join(root, 'docs/browser-publishing.md'), 'utf-8');
    ok(doc.includes('iframe#id >>> inner') && doc.includes('fields:true') && doc.includes('已拒绝输入') || doc.includes('直接拒'), 'C3 browser-publishing 文档同步');
  }

  console.log(`\n[${SELF}] ${pass} passed, ${fail} failed`);
  if (fail > 0) process.exit(1);
}

void main().catch((e) => {
  console.error(`\n[${SELF}] 运行失败：${(e as Error).stack ?? (e as Error).message}`);
  process.exit(1);
});
