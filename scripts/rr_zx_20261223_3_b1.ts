/**
 * zx_20261223_3 B1 受控复跑：富文本正文（受限 Markdown → 安全 HTML + fill format:"markdown"）。
 *
 * 分组：
 *   A 纯函数：markdownToSafeHtml / markdownToPlainText 正反标本（转义防注入、链接白名单、列表/引用/粗体/代码）
 *   B 真工具（假 CDP）：format:"markdown" 成功 rich:true、编辑器不接时降级 rich:false、非法用法拒、隐藏目标零输入
 */
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { WebSocketServer } from 'ws';
import {
  markdownToPlainText,
  markdownToSafeHtml,
} from '../apps/worker-ant-desktop/src/main/core/browser/rich-text.js';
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
const SEL_BODY = '.ProseMirror';
const SEL_HIDDEN = '#title';

async function main(): Promise<void> {
  console.log('\n【A】受限 Markdown 纯函数');
  {
    const md = '# 标题一\n\n第一段 **加粗** 与 `代码`。\n第二行。\n\n## 小节\n- 条目一\n- 条目二\n\n1. 第一\n2. 第二\n\n> 引用一句\n\n看 [官网](https://workerant.cn/a?x=1&y=2) 吧。';
    const html = markdownToSafeHtml(md);
    for (const [needle, label] of [
      ['<h1>标题一</h1>', 'A1 h1'],
      ['<h2>小节</h2>', 'A2 h2'],
      ['<strong>加粗</strong>', 'A3 bold'],
      ['<code>代码</code>', 'A4 code'],
      ['<ul><li>条目一</li><li>条目二</li></ul>', 'A5 ul'],
      ['<ol><li>第一</li><li>第二</li></ol>', 'A6 ol'],
      ['<blockquote>引用一句</blockquote>', 'A7 quote'],
      ['<p>第一段 <strong>加粗</strong> 与 <code>代码</code>。<br>第二行。</p>', 'A8 paragraph + br'],
      ['<a href="https://workerant.cn/a?x=1&amp;y=2">官网</a>', 'A9 https link'],
    ] as Array<[string, string]>) {
      ok(html.includes(needle), `A ${label}`, needle);
    }
    ok(!html.includes('<script'), 'A10 文案里的 <script> 不成节点');
    const xss = markdownToSafeHtml('<script>alert(1)</script> **<img src=x onerror=1>**');
    ok(!xss.includes('<script') && !xss.includes('<img') && xss.includes('&lt;script&gt;') && xss.includes('&lt;img'), 'A11 HTML 先转义（防注入）', xss);
    const badLink = markdownToSafeHtml('[x](javascript:alert(1))');
    ok(!badLink.includes('<a ') && badLink.includes('[x](javascript:alert(1))'), 'A12 非 http(s) 链接不转 <a>', badLink);
    eq(markdownToSafeHtml(''), '', 'A13 空串 → 空串');
    eq(markdownToSafeHtml('   \n\n  '), '', 'A14 纯空白 → 空串');
    eq(markdownToPlainText('# 标题\n\n- 条目 **粗** `码`\n\n看 [官网](https://a.com)'), '标题\n\n条目 粗 码\n\n看 官网', 'A15 去标记纯文本');
    eq(markdownToPlainText(''), '', 'A16 纯文本空串');
  }

  console.log('\n【B】真工具（假 CDP）：fill format:"markdown"');
  {
    const initialBody = '初始正文';
    const els: Record<string, { tagName: string; tag: string; id: string; cls: string; ce: boolean; visible: boolean; editable: boolean; width: number; height: number; role: string; type: string; text: string; tags: Record<string, number> }> = {
      [SEL_BODY]: { tagName: 'DIV', tag: 'div', id: '', cls: 'ProseMirror', ce: true, visible: true, editable: true, width: 800, height: 600, role: '', type: '', text: initialBody, tags: {} },
      [SEL_HIDDEN]: { tagName: 'TEXTAREA', tag: 'textarea', id: 'title', cls: '', ce: false, visible: false, editable: true, width: 0, height: 0, role: '', type: '', text: '', tags: {} },
    };
    const state = {
      url: 'https://mp.weixin.qq.com/cgi-bin/appmsg?t=media/appmsg_edit&action=edit',
      title: '公众号编辑', text: '编辑器页面', activeSel: null as string | null,
      richMode: 'structured' as 'structured' | 'flatten' | 'off', pasteMode: 'off' as 'structured' | 'off',
      insertCalls: 0, richCalls: 0, pasteCalls: 0, expressions: [] as string[],
    };
    const tagsFromHtml = (html: string): Record<string, number> => {
      const out: Record<string, number> = {};
      for (const t of ['h1', 'h2', 'h3', 'strong', 'code', 'ul', 'ol', 'blockquote']) {
        const n = (html.match(new RegExp(`<${t}[ >]`, 'g')) ?? []).length;
        if (n > 0) out[t] = n;
      }
      return out;
    };
    const stripHtml = (html: string): string => html
      .replace(/<[^>]+>/g, '')
      .replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'");
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), `${SELF}-`));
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
        const reply = (result: unknown) => ws.send(JSON.stringify({ id: msg.id, result }));
        if (method === 'Runtime.evaluate') {
          const params = msg.params as { expression?: string; returnByValue?: boolean };
          if (typeof params?.expression === 'string') state.expressions.push(params.expression);
          if (params?.returnByValue === false) return reply({ result: { objectId: 'obj-file-input' } });
          const expr = String(params?.expression ?? '');
          const findSel = (): string => Object.keys(els).find((k) => expr.includes(JSON.stringify(k))) ?? '';
          if (expr.includes('wa:active-text')) {
            const el = state.activeSel ? els[state.activeSel] : null;
            return reply({ result: { value: el ? { text: el.text } : null } });
          }
          if (expr.includes('wa:richcounts')) {
            const sel = findSel();
            const el = els[sel];
            const tm = expr.match(/const tags = (\[[^\]]*\]);/);
            const tags = tm ? (JSON.parse(tm[1]) as string[]) : [];
            const out: Record<string, number> = {};
            for (const t of tags) out[t] = el && el.tags[t] ? el.tags[t] : 0;
            return reply({ result: { value: out } });
          }
          if (expr.includes('wa:active')) return reply({ result: { value: { editable: false, tag: 'body', id: '', className: '', isContentEditable: false, visible: true, width: 1200, height: 700 } } });
          if (expr.includes('wa:focus')) {
            const sel = findSel();
            const el = els[sel];
            if (!el || !el.visible || !el.editable) return reply({ result: { value: false } });
            state.activeSel = sel;
            return reply({ result: { value: true } });
          }
          if (expr.includes('wa:describe')) {
            const el = els[findSel()];
            if (!el) return reply({ result: { value: null } });
            return reply({ result: { value: { tagName: el.tagName, isContentEditable: el.ce, role: el.role, type: el.type, visible: el.visible, width: el.width, height: el.height, editable: el.editable } } });
          }
          if (expr.includes('wa:read')) {
            const el = els[findSel()];
            return reply({ result: { value: el ? { text: el.text } : null } });
          }
          if (expr.includes('wa:paste')) {
            state.pasteCalls++;
            const sel = findSel();
            const el = els[sel];
            if (!el || state.pasteMode !== 'structured' || state.activeSel !== sel) return reply({ result: { value: { ok: false } } });
            const hm = expr.match(/setData\('text\/html', ("(?:[^"\\]|\\.)*")\)/);
            const pm = expr.match(/setData\('text\/plain', ("(?:[^"\\]|\\.)*")\)/);
            const html = hm ? String(JSON.parse(hm[1])) : '';
            el.text = pm ? String(JSON.parse(pm[1])) : stripHtml(html);
            el.tags = tagsFromHtml(html);
            return reply({ result: { value: { ok: true } } });
          }
          if (expr.includes('wa:rich')) {
            state.richCalls++;
            const sel = findSel();
            const el = els[sel];
            if (!el || state.richMode === 'off' || state.activeSel !== sel) return reply({ result: { value: false } });
            const m = expr.match(/insertHTML', false, ("(?:[^"\\]|\\.)*")\)/);
            if (m) {
              const html = String(JSON.parse(m[1]));
              // structured：保留标签结构；flatten：模拟公众号 ProseMirror 折叠成单段纯文本（无标签）
              el.text = stripHtml(html);
              el.tags = state.richMode === 'structured' ? tagsFromHtml(html) : {};
            }
            return reply({ result: { value: true } });
          }
          if (expr.includes('wa:exec')) {
            const sel = findSel();
            const el = els[sel];
            if (el && state.activeSel === sel) {
              const m = expr.match(/insertText', false, ("(?:[^"\\]|\\.)*")\)/);
              if (m) el.text = String(JSON.parse(m[1]));
            }
            return reply({ result: { value: true } });
          }
          if (expr.includes('wa:page') || expr.includes('location.href')) return reply({ result: { value: { url: state.url, title: state.title, text: state.text } } });
          if (expr.includes('document.readyState')) return reply({ result: { value: 'complete' } });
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
      const db = new DatabaseSync(':memory:');
      db.exec(`
        CREATE TABLE wa_settings (key TEXT PRIMARY KEY, value TEXT);
        CREATE TABLE wa_tasks (id TEXT PRIMARY KEY, project_id TEXT, context_json TEXT, updated_at TEXT);
        CREATE TABLE wa_audit_events (id TEXT PRIMARY KEY, actor_kind TEXT NOT NULL DEFAULT '', actor_ref TEXT NOT NULL DEFAULT '', action TEXT NOT NULL, target_type TEXT NOT NULL DEFAULT '', target_id TEXT NOT NULL DEFAULT '', detail_json TEXT NOT NULL DEFAULT '{}', created_at TEXT DEFAULT (datetime('now')));
      `);
      db.prepare('INSERT INTO wa_tasks (id, project_id, context_json) VALUES (?, ?, ?)').run('task-b1', 'p1', '{}');
      const set = db.prepare('INSERT OR REPLACE INTO wa_settings (key, value) VALUES (?, ?)');
      for (const [k, v] of [['publish.browser_enabled', 'true'], ['publish.browser_act', 'true'], ['publish.browser_publish', 'true']]) set.run(k, v);
      const deps = {
        db, ctx: { dataDir: tmp }, taskId: 'task-b1', projectId: 'p1', workingDir: tmp,
        logger: { info: () => {}, warn: () => {}, error: () => {} },
        pauseForDecision: () => JSON.stringify({ status: 'paused' }),
      } as never as Parameters<typeof browserTools>[0];
      const tools = browserTools(deps);
      const run = async (args: unknown) => JSON.parse(await (tools.browser_act.execute as (a: unknown) => Promise<string>)(args)) as Record<string, unknown>;

      const md = '# 大标题\n\n第一段 **加粗**。\n\n- 列表一\n- 列表二';
      const r1 = await run({ action: 'fill', selector: SEL_BODY, text: md, format: 'markdown' });
      eq(r1.ok, true, 'B1 markdown fill 成功');
      const f1 = r1.fill as { rich?: boolean; format?: string; filled?: boolean };
      eq([f1.filled, f1.format, f1.rich], [true, 'markdown', true], 'B2 回包标 rich:true / format:markdown');
      ok(String(els[SEL_BODY]!.text).includes('大标题') && String(els[SEL_BODY]!.text).includes('加粗'), 'B3 富文本落进目标（模拟 innerText）');
      eq(state.insertCalls, 0, 'B4 富文本路径未走纯文本 Input.insertText');

      const beforeInsert = state.insertCalls;
      const rBad = await run({ action: 'click', selector: SEL_BODY, text: 'x', format: 'markdown' });
      ok(String(rBad.error ?? '').includes('format 仅适用于 fill'), 'B5 format 用在非 fill 动作 ⇒ 拒');
      const rBadFmt = await run({ action: 'fill', selector: SEL_BODY, text: 'x', format: 'html' });
      ok(String(rBadFmt.error ?? '').includes('format 只允许'), 'B6 非法 format ⇒ 拒');
      const rHidden = await run({ action: 'fill', selector: SEL_HIDDEN, text: md, format: 'markdown' });
      ok(String(rHidden.error ?? '').includes('不可见'), 'B7 隐藏目标仍拒');
      eq([state.insertCalls, state.richCalls, els[SEL_BODY]!.text], [beforeInsert, 1, String(els[SEL_BODY]!.text)], 'B8 被拒时零输入/零 rich 调用（正文未被改写成测试稿）');

      // 富文本不被编辑器接受（insertHTML + paste 均不写入）⇒ 自动降级纯文本并回 rich:false
      state.richMode = 'off';
      state.pasteMode = 'off';
      const r2 = await run({ action: 'fill', selector: SEL_BODY, text: '## 降级\n\n纯文本正文 **X**', format: 'markdown' });
      eq(r2.ok, true, 'B9 富文本失败后降级仍成功');
      const f2 = r2.fill as { rich?: boolean; format?: string; strategy?: string };
      eq([f2.rich, f2.format, f2.strategy], [false, 'markdown', 'plain'], 'B10 降级如实标 rich:false/strategy:plain');
      eq(els[SEL_BODY]!.text, '降级\n\n纯文本正文 X', 'B11 降级后的正文为去标记纯文本');

      let badExpr = '';
      for (const e of state.expressions) {
        try { new Function(e); } catch (err) { badExpr = `${e.slice(0, 140)} :: ${(err as Error).message}`; break; }
      }
      ok(state.expressions.length >= 6, 'B12 捕获到下发脚本', String(state.expressions.length));
      ok(!badExpr, 'B13 所有下发页面脚本语法合法（new Function）', badExpr);
      db.close();
    } finally {
      wss.close(); httpServer.close(); fs.rmSync(tmp, { recursive: true, force: true });
    }
  }

  console.log('\n【C】接线与文档');
  {
    const cdpSrc = fs.readFileSync(path.join(root, 'apps/worker-ant-desktop/src/main/core/browser/cdp.ts'), 'utf-8');
    ok(cdpSrc.includes('export async function fillHtmlSelector') && cdpSrc.includes('wa:rich') && cdpSrc.includes("execCommand('insertHTML'"), 'C1 cdp.ts 含 fillHtmlSelector/wa:rich/insertHTML');
    const browserSrc = fs.readFileSync(path.join(root, 'apps/worker-ant-desktop/src/main/core/tools/browser.ts'), 'utf-8');
    ok(browserSrc.includes('markdownToSafeHtml') && browserSrc.includes('fillHtmlSelector') && browserSrc.includes("format: { type: 'string', enum: ['plain', 'markdown']"), 'C2 browser.ts 接线 format:markdown 与安全转换');
    const doc = fs.readFileSync(path.join(root, 'docs/browser-publishing.md'), 'utf-8');
    ok(doc.includes('format: "markdown"') && doc.includes('rich:false') && doc.includes('insertHTML'), 'C3 browser-publishing 文档同步富文本');
  }

  console.log(`\n[${SELF}] ${pass} passed, ${fail} failed`);
  if (fail > 0) process.exit(1);
}

void main().catch((e) => {
  console.error(`\n[${SELF}] 运行失败：${(e as Error).stack ?? (e as Error).message}`);
  process.exit(1);
});
