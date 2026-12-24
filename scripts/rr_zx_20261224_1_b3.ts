/**
 * zx_20261224_1 B3 受控复跑：browser_act click 命中测试（covered_by 拦截）+ 头条助手遮挡操作卡。
 *
 * 分组：
 *   A 真工具（假 CDP）：hitOk:false → 不点击、不触发确认闸、返回 covered_by；hitOk:true → 正常点击一次
 *   B 源码/文档/技能/模板：命中测试接线、svg.close-btn 操作卡、docs 同步
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { DatabaseSync } from 'node:sqlite';
import { WebSocketServer } from 'ws';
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

async function main(): Promise<void> {
  console.log('\n【A】browser_act click 命中测试（假 CDP）');
  const state = {
    url: 'https://mp.toutiao.com/profile_v4/graphic/publish?pgc_id=1',
    title: '头条号',
    text: '发布文章 预览 定时发布 预览并发布',
    hitOk: false,
    coveredBy: 'textarea.byte-textarea 预览并发布',
    clicks: [] as Array<{ x: number; y: number }>,
    audits: [] as string[],
  };
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), `${SELF}-`));
  let port = 0;
  const httpServer = http.createServer((req, res) => {
    const u = new URL(req.url ?? '/', 'http://127.0.0.1');
    const json = (v: unknown) => { res.setHeader('content-type', 'application/json'); res.end(JSON.stringify(v)); };
    if (u.pathname === '/json/version') return json({ Browser: 'Chrome/Fake-hit', webSocketDebuggerUrl: `ws://127.0.0.1:${port}/devtools/browser/fake` });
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
          const label = state.hitOk === false ? '预览并发布' : '预览';
          return reply({ result: { value: { x: 703, y: 755, text: label, tagName: 'button', role: '', isNavigation: false, isHeading: false, isButtonLike: true, hitOk: state.hitOk, coveredBy: state.coveredBy } } });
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
    db.prepare('INSERT INTO wa_tasks (id, project_id, context_json) VALUES (?, ?, ?)').run('task-hit', 'p1', '{}');
    const set = db.prepare('INSERT OR REPLACE INTO wa_settings (key, value) VALUES (?, ?)');
    for (const [k, v] of [['publish.browser_enabled', 'true'], ['publish.browser_act', 'true'], ['publish.browser_publish', 'true']]) set.run(k, v);
    const deps = {
      db, ctx: { dataDir: tmp }, taskId: 'task-hit', projectId: 'p1', workingDir: tmp,
      logger: { info: () => {}, warn: () => {}, error: () => {} },
      pauseForDecision: () => JSON.stringify({ status: 'paused' }),
    } as never as Parameters<typeof browserTools>[0];
    const tools = browserTools(deps);
    const click = async (selector: string, publish = false) => JSON.parse(await (tools.browser_act.execute as (a: unknown) => Promise<string>)({
      action: 'click', selector, ...(publish ? { publish: true } : {}),
    })) as Record<string, unknown>;

    const blocked = await click('text=预览并发布', true);
    eq(blocked.ok, false, 'A1 被遮挡 → ok:false');
    ok(String(blocked.error ?? '').includes('遮挡'), 'A2 错误文案写明遮挡', String(blocked.error ?? ''));
    eq(blocked.covered_by, 'textarea.byte-textarea 预览并发布', 'A3 返回 covered_by 摘要');
    eq(blocked.element_text, '预览并发布', 'A4 仍带目标文案');
    eq(state.clicks.length, 0, 'A5 被遮挡时一次点击都不派发');
    const ctx = JSON.parse((db.prepare('SELECT context_json FROM wa_tasks WHERE id = ?').get('task-hit') as { context_json: string }).context_json) as Record<string, unknown>;
    eq(ctx.browser_publish_pending, undefined, 'A6 被遮挡不触发确认闸（未写 pending）');
    const nAudit = (db.prepare("SELECT COUNT(*) AS c FROM wa_audit_events WHERE action = 'browser.act'").get() as { c: number }).c;
    eq(nAudit, 1, 'A7 被遮挡留审计一行');

    state.hitOk = true;
    const got = await click('text=预览', false);
    eq([got.ok, state.clicks.length], [true, 1], 'A8 可命中时正常派发一次点击');
    state.hitOk = undefined as unknown as boolean;
    const legacy = await click('text=预览', false);
    eq([legacy.ok, state.clicks.length], [true, 2], 'A9 hitOk 缺省按可点（兼容旧假 CDP）');
    db.close();
  } finally {
    wss.close(); httpServer.close(); fs.rmSync(tmp, { recursive: true, force: true });
    delete process.env.WA_BROWSER_PORT;
  }

  console.log('\n【B】源码 / 文档 / 技能 / 模板');
  {
    const cdpSrc = fs.readFileSync(path.join(root, 'apps/worker-ant-desktop/src/main/core/browser/cdp.ts'), 'utf-8');
    ok(cdpSrc.includes('elementsFromPoint') && cdpSrc.includes('hitOk') && cdpSrc.includes('coveredBy'), 'B1 cdp elementCenter 做命中测试并返回 hitOk/coveredBy');
    const browserSrc = fs.readFileSync(path.join(root, 'apps/worker-ant-desktop/src/main/core/tools/browser.ts'), 'utf-8');
    ok(browserSrc.includes("center.hitOk === false") && browserSrc.includes('点击目标被其它元素遮挡'), 'B2 browser_act click 在遮挡时拒绝点击');
    const sk = JSON.parse(await executeSkill('promotion_ops', '')) as { instructions?: string };
    const ins = String(sk.instructions ?? '');
    ok(ins.includes('svg.close-btn') && ins.includes('covered_by') && ins.includes('标签页') && ins.includes('已恢复上次编辑未保存的内容'), 'B3 promotion_ops 补头条助手遮挡/新标签/微头条存草稿不落库口径');
    const tpl = fs.readFileSync(path.join(root, 'apps/worker-ant-desktop/src/main/core/task-templates.ts'), 'utf-8');
    ok(tpl.includes('svg.close-btn') && tpl.includes('covered_by'), 'B4 promotion_push 模板同步遮挡与命中测试口径');
    const doc = fs.readFileSync(path.join(root, 'docs/browser-publishing.md'), 'utf-8');
    ok(doc.includes('点击命中测试') && doc.includes('covered_by'), 'B5 browser-publishing 文档同步命中测试');
    const { looksLikePublish } = await import('../apps/worker-ant-desktop/src/main/core/browser/policy.js');
    ok(looksLikePublish('发布') && looksLikePublish('发送') && looksLikePublish('保存为草稿'), 'B6 短按钮文案仍判发布');
    ok(!looksLikePublish('工蚁\n刚刚\n执行在你机器上…发布链路\n0\n0\n0'), 'B7 多行帖子卡片不误判为发布');
    ok(!looksLikePublish('长'.repeat(70) + '发布'), 'B8 超长单行文本不误判');
  }

  console.log(`\n[${SELF}] ${pass} passed, ${fail} failed`);
  if (fail > 0) process.exit(1);
}

void main().catch((e) => {
  console.error(`\n[${SELF}] 运行失败：${(e as Error).stack ?? (e as Error).message}`);
  process.exit(1);
});
