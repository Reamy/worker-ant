/**
 * zx_20261223_4 B1 受控复跑：富文本真判定（E1/E2）——`fill.rich` 按 DOM 结构真假 + ProseMirror 合成 paste 策略。
 *
 * 分组：
 *   A 纯函数：markdownRichTags（要求保留的语义标签）
 *   B 真工具（假 CDP）：insertHTML structured / flatten / partial，paste structured / off 的真值表；
 *      `rich:true` 只在文本命中且结构标签都在时成立；失败如实 rich:false + tags_missing/strategy
 */
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { WebSocketServer } from 'ws';
import { markdownRichTags, markdownToPlainText, markdownToSafeHtml } from '../apps/worker-ant-desktop/src/main/core/browser/rich-text.js';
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
const MD = '# 大标题\n\n第一段 **加粗** 与 `代码`。\n\n## 小节\n\n- 列表一\n- 列表二';

async function main(): Promise<void> {
  console.log('\n【A】markdownRichTags 纯函数');
  {
    eq(markdownRichTags(MD), ['h1', 'h2', 'ul', 'strong', 'code'], 'A1 提取 h1/h2/strong/code/ul');
    eq(markdownRichTags('纯段落，没有任何标记。'), [], 'A2 纯文本无要求标签');
    eq(markdownRichTags('> 引用\n\n1. 第一\n2. 第二'), ['blockquote', 'ol'], 'A3 引用与有序列表');
    ok(markdownToSafeHtml(MD).includes('<h2>小节</h2>') && markdownToPlainText(MD).includes('大标题'), 'A4 同期转换/纯文本仍正常');
  }

  console.log('\n【B】富文本真判定 + paste 策略（假 CDP）');
  const els: Record<string, { tagName: string; ce: boolean; visible: boolean; editable: boolean; width: number; height: number; role: string; type: string; text: string; tags: Record<string, number> }> = {
    [SEL_BODY]: { tagName: 'DIV', ce: true, visible: true, editable: true, width: 800, height: 600, role: '', type: '', text: '初始', tags: {} },
  };
  const state = {
    url: 'https://mp.weixin.qq.com/cgi-bin/appmsg?t=media/appmsg_edit&action=edit',
    title: '公众号编辑', text: '编辑器页面', activeSel: null as string | null,
    richMode: 'structured' as 'structured' | 'flatten' | 'partial' | 'off',
    pasteMode: 'off' as 'structured' | 'off' | 'break',
    expressions: [] as string[],
  };
  const TAGS = ['h1', 'h2', 'h3', 'strong', 'code', 'ul', 'ol', 'blockquote'];
  const tagsFromHtml = (html: string): Record<string, number> => {
    const out: Record<string, number> = {};
    for (const t of TAGS) { const n = (html.match(new RegExp(`<${t}[ >]`, 'g')) ?? []).length; if (n > 0) out[t] = n; }
    return out;
  };
  const stripHtml = (html: string): string => html
    .replace(/<[^>]+>/g, '').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'");

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), `${SELF}-`));
  let port = 0;
  const httpServer = http.createServer((req, res) => {
    const u = new URL(req.url ?? '/', 'http://127.0.0.1');
    const json = (v: unknown) => { res.setHeader('content-type', 'application/json'); res.end(JSON.stringify(v)); };
    if (u.pathname === '/json/version') return json({ Browser: 'Chrome/Fake-4b1', webSocketDebuggerUrl: `ws://127.0.0.1:${port}/devtools/browser/fake` });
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
        if (params?.returnByValue === false) return reply({ result: { objectId: 'obj' } });
        const expr = String(params?.expression ?? '');
        const sel = Object.keys(els).find((k) => expr.includes(JSON.stringify(k))) ?? '';
        const el = els[sel];
        if (expr.includes('wa:active-text')) { const a = state.activeSel ? els[state.activeSel] : null; return reply({ result: { value: a ? { text: a.text } : null } }); }
        if (expr.includes('wa:active')) return reply({ result: { value: { editable: false, tag: 'body', id: '', className: '', isContentEditable: false, visible: true, width: 1200, height: 700 } } });
        if (expr.includes('wa:richcounts')) {
          const tm = expr.match(/const tags = (\[[^\]]*\]);/);
          const tags = tm ? (JSON.parse(tm[1]) as string[]) : [];
          const out: Record<string, number> = {};
          for (const t of tags) out[t] = el && el.tags[t] ? el.tags[t] : 0;
          return reply({ result: { value: out } });
        }
        if (expr.includes('wa:focus')) { if (!el || !el.visible || !el.editable) return reply({ result: { value: false } }); state.activeSel = sel; return reply({ result: { value: true } }); }
        if (expr.includes('wa:describe')) {
          if (!el) return reply({ result: { value: null } });
          return reply({ result: { value: { tagName: el.tagName, isContentEditable: el.ce, role: el.role, type: el.type, visible: el.visible, width: el.width, height: el.height, editable: el.editable } } });
        }
        if (expr.includes('wa:read')) return reply({ result: { value: el ? { text: el.text } : null } });
        if (expr.includes('wa:paste')) {
          if (!el || state.activeSel !== sel || state.pasteMode === 'off') return reply({ result: { value: { ok: false } } });
          const hm = expr.match(/setData\('text\/html', ("(?:[^"\\]|\\.)*")\)/);
          const pm = expr.match(/setData\('text\/plain', ("(?:[^"\\]|\\.)*")\)/);
          const html = hm ? String(JSON.parse(hm[1])) : '';
          if (state.pasteMode === 'break') { el.text = 'PASTE_BROKEN'; el.tags = {}; return reply({ result: { value: { ok: true } } }); }
          el.text = pm ? String(JSON.parse(pm[1])) : stripHtml(html);
          el.tags = tagsFromHtml(html);
          return reply({ result: { value: { ok: true } } });
        }
        if (expr.includes('wa:rich')) {
          if (!el || state.activeSel !== sel || state.richMode === 'off') return reply({ result: { value: false } });
          const m = expr.match(/insertHTML', false, ("(?:[^"\\]|\\.)*")\)/);
          if (m) {
            const html = String(JSON.parse(m[1]));
            el.text = stripHtml(html);
            el.tags = state.richMode === 'structured' ? tagsFromHtml(html)
              : state.richMode === 'partial' ? { h1: 1, strong: 1, ul: 1 } : {};
          }
          return reply({ result: { value: true } });
        }
        if (expr.includes('wa:exec')) {
          if (el && state.activeSel === sel) { const m = expr.match(/insertText', false, ("(?:[^"\\]|\\.)*")\)/); if (m) { el.text = String(JSON.parse(m[1])); el.tags = {}; } }
          return reply({ result: { value: true } });
        }
        if (expr.includes('wa:page') || expr.includes('location.href')) return reply({ result: { value: { url: state.url, title: state.title, text: state.text } } });
        if (expr.includes('document.readyState')) return reply({ result: { value: 'complete' } });
        return reply({ result: { value: null } });
      }
      if (method === 'Input.insertText') {
        const text = String((msg.params as { text?: string })?.text ?? '');
        if (state.activeSel && els[state.activeSel]) { els[state.activeSel]!.text = text; els[state.activeSel]!.tags = {}; }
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
    db.prepare('INSERT INTO wa_tasks (id, project_id, context_json) VALUES (?, ?, ?)').run('task-4b1', 'p1', '{}');
    const set = db.prepare('INSERT OR REPLACE INTO wa_settings (key, value) VALUES (?, ?)');
    for (const [k, v] of [['publish.browser_enabled', 'true'], ['publish.browser_act', 'true'], ['publish.browser_publish', 'true']]) set.run(k, v);
    const deps = {
      db, ctx: { dataDir: tmp }, taskId: 'task-4b1', projectId: 'p1', workingDir: tmp,
      logger: { info: () => {}, warn: () => {}, error: () => {} },
      pauseForDecision: () => JSON.stringify({ status: 'paused' }),
    } as never as Parameters<typeof browserTools>[0];
    const tools = browserTools(deps);
    const run = async (args: unknown) => JSON.parse(await (tools.browser_act.execute as (a: unknown) => Promise<string>)(args)) as Record<string, unknown>;
    const reset = () => { els[SEL_BODY]!.text = '初始'; els[SEL_BODY]!.tags = {}; state.activeSel = null; };
    const fillMd = async () => run({ action: 'fill', selector: SEL_BODY, text: MD, format: 'markdown' });

    // B1 insertHTML 结构保留
    reset(); state.richMode = 'structured'; state.pasteMode = 'off';
    const r1 = await fillMd();
    const f1 = r1.fill as { rich?: boolean; strategy?: string; tags_missing?: string[] };
    eq([r1.ok, f1.rich, f1.strategy, f1.tags_missing], [true, true, 'inserthtml', []], 'B1 insertHTML 结构保留 ⇒ rich:true/inserthtml');

    // B2 公众号场景：insertHTML 折叠成纯文本（text 命中但无标签）→ paste 保结构 ⇒ rich:true/paste
    reset(); state.richMode = 'flatten'; state.pasteMode = 'structured';
    const r2 = await fillMd();
    const f2 = r2.fill as { rich?: boolean; strategy?: string; tags_missing?: string[] };
    eq([r2.ok, f2.rich, f2.strategy, f2.tags_missing], [true, true, 'paste', []], 'B2 insertHTML 丢结构 + paste 保结构 ⇒ rich:true/paste');
    ok((els[SEL_BODY]!.tags.h1 ?? 0) > 0 && (els[SEL_BODY]!.tags.strong ?? 0) > 0 && (els[SEL_BODY]!.tags.code ?? 0) > 0, 'B3 paste 后 DOM 标签齐全');

    // B4 头条场景：insertHTML 部分保留（缺 h2/code）+ paste 保全 ⇒ rich:true/paste
    reset(); state.richMode = 'partial'; state.pasteMode = 'structured';
    const r4 = await fillMd();
    const f4 = r4.fill as { rich?: boolean; strategy?: string; tags_missing?: string[] };
    eq([r4.ok, f4.rich, f4.strategy, f4.tags_missing], [true, true, 'paste', []], 'B4 insertHTML 部分结构 + paste 补全 ⇒ rich:true/paste');

    // B5 insertHTML 折叠、paste 不可用 ⇒ 如实 rich:false + tags_missing 非空
    reset(); state.richMode = 'flatten'; state.pasteMode = 'off';
    const r5 = await fillMd();
    const f5 = r5.fill as { rich?: boolean; strategy?: string; tags_missing?: string[] };
    eq([r5.ok, f5.rich, f5.strategy], [true, false, 'inserthtml'], 'B5 结构缺失且 paste 不可用 ⇒ rich:false/inserthtml');
    ok(Array.isArray(f5.tags_missing) && f5.tags_missing.includes('h1') && f5.tags_missing.includes('strong') && f5.tags_missing.includes('ul'), 'B6 tags_missing 列出缺失标签', JSON.stringify(f5.tags_missing));

    // B7 insertHTML 完全不可用、paste 保结构 ⇒ rich:true/paste
    reset(); state.richMode = 'off'; state.pasteMode = 'structured';
    const r7 = await fillMd();
    const f7 = r7.fill as { rich?: boolean; strategy?: string };
    eq([r7.ok, f7.rich, f7.strategy], [true, true, 'paste'], 'B7 insertHTML 无效 + paste 保结构 ⇒ rich:true/paste');

    // B8 paste 把文本弄坏 ⇒ 恢复 insertHTML（flatten）并如实 rich:false
    reset(); state.richMode = 'flatten'; state.pasteMode = 'break';
    const r8 = await fillMd();
    const f8 = r8.fill as { rich?: boolean; strategy?: string };
    eq([r8.ok, f8.rich, f8.strategy], [true, false, 'inserthtml'], 'B8 paste 弄坏文本 ⇒ 恢复 insertHTML 并 rich:false');
    ok(els[SEL_BODY]!.text.includes('大标题'), 'B9 恢复后正文文本仍在');

    // B10 两策略都不可用 ⇒ 降级纯文本
    reset(); state.richMode = 'off'; state.pasteMode = 'off';
    const r10 = await fillMd();
    const f10 = r10.fill as { rich?: boolean; strategy?: string };
    eq([r10.ok, f10.rich, f10.strategy], [true, false, 'plain'], 'B10 两策略均失败 ⇒ 降级纯文本 strategy:plain');
    eq(els[SEL_BODY]!.text, markdownToPlainText(MD), 'B11 降级后为去标记纯文本');

    // 所有下发脚本语法合法
    let bad = '';
    for (const e of state.expressions) { try { new Function(e); } catch (err) { bad = `${e.slice(0, 120)} :: ${(err as Error).message}`; break; } }
    ok(state.expressions.length >= 10 && !bad, 'B12 下发页面脚本全部语法合法（new Function）', bad);
    db.close();
  } finally {
    wss.close(); httpServer.close(); fs.rmSync(tmp, { recursive: true, force: true });
  }

  console.log('\n【C】接线/文档');
  {
    const src = fs.readFileSync(path.join(root, 'apps/worker-ant-desktop/src/main/core/tools/browser.ts'), 'utf-8');
    ok(src.includes('markdownRichTags') && src.includes('fillHtmlSelector(session, String(args.selector), html, plain, tags)'), 'C1 browser.ts 把 markdownRichTags 传给 fillHtmlSelector');
    ok(src.includes('tags_missing') && src.includes('fill_strategy'), 'C2 回包/审计带 tags_missing 与 strategy');
    const cdp = fs.readFileSync(path.join(root, 'apps/worker-ant-desktop/src/main/core/browser/cdp.ts'), 'utf-8');
    ok(cdp.includes('wa:richcounts') && cdp.includes('wa:paste') && cdp.includes('ClipboardEvent'), 'C3 cdp.ts 含结构探测与合成 paste 脚本');
    const doc = fs.readFileSync(path.join(root, 'docs/browser-publishing.md'), 'utf-8');
    ok(doc.includes('tags_missing') && doc.includes('ClipboardEvent'), 'C4 文档同步真判定与粘贴策略');
  }

  console.log(`\n[${SELF}] ${pass} passed, ${fail} failed`);
  if (fail > 0) process.exit(1);
}

void main().catch((e) => {
  console.error(`\n[${SELF}] 运行失败：${(e as Error).stack ?? (e as Error).message}`);
  process.exit(1);
});
