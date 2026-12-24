/**
 * zx_20261223_6 受控复跑：恢复时自动带入原被确认参数（重复确认交互摩擦修复）。
 *   A 纯函数 buildBrowserReplayBanner / browserReplayArgs
 *   B composeResumeInput 集成（允许后横幅前置且不吞用户回复）
 *   C browser_act 真工具（假 CDP）：pending 存 target_id/publish/key；同 params + 允许后放行一次
 *   D 接线 / 引擎首标词表 / 文档
 */
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { WebSocketServer } from 'ws';
import { browserReplayArgs, buildBrowserReplayBanner } from '../apps/worker-ant-desktop/src/main/core/browser/replay-hint.js';
import { composeResumeInput } from '../apps/worker-ant-desktop/src/main/core/pause-settlement.js';
import { ENGINE_TURN_TAGS, isEngineDraftedTurn } from '../apps/worker-ant-desktop/src/main/core/turn-authorship.js';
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
const PENDING = {
  fingerprint: 'f2048c2d661cea9c26b054c30c45afc6',
  action: 'click', url: 'https://mp.weixin.qq.com/cgi-bin/appmsg',
  selector: 'text=保存为草稿', element_text: '保存为草稿',
  target_id: 't1', publish: true, at: 1000,
};

async function main(): Promise<void> {
  console.log('\n【A】buildBrowserReplayBanner / browserReplayArgs 纯函数');
  {
    eq(buildBrowserReplayBanner(null), '', 'A1 null ctx → 空串');
    eq(buildBrowserReplayBanner({}), '', 'A2 无 pending → 空串');
    eq(buildBrowserReplayBanner({ browser_publish_pending: PENDING }), '', 'A3 有 pending 无答复 → 空串');
    eq(buildBrowserReplayBanner({ browser_publish_pending: PENDING, pause_response: { at: 999, value: '允许这次发布' } }), '', 'A4 答复早于 pending.at → 空串（旧答复不配新 pending）');
    eq(buildBrowserReplayBanner({ browser_publish_pending: PENDING, pause_response: { at: 1000, value: '好的' } }), '', 'A5 回复未明确允许/拒绝 → 空串');
    const allow = buildBrowserReplayBanner({ browser_publish_pending: PENDING, pause_response: { at: 1001, value: '允许这次发布' } });
    ok(allow.startsWith('[待回放]'), 'A6 允许 → 以 [待回放] 开头');
    ok(allow.includes('原样重放') && allow.includes('不要改写') && allow.includes('不要先重读 fields'), 'A7 允许横幅要求原样重放/不改写/不重读 fields');
    ok(allow.includes('保存为草稿'), 'A8 横幅含原被点元素文本');
    const m = allow.match(/browser_act\((\{.*?\})\)/);
    ok(!!m, 'A9 横幅含 browser_act({...}) 可重放参数');
    let parsed: Record<string, unknown> = {};
    try { parsed = m ? JSON.parse(m[1]!) : {}; } catch { /* keep */ }
    eq(parsed, { action: 'click', selector: 'text=保存为草稿', targetId: 't1', publish: true }, 'A10 重放参数逐字还原（含 targetId/publish）');

    const noT = buildBrowserReplayBanner({ browser_publish_pending: { ...PENDING, target_id: '', publish: false }, pause_response: { at: 1001, value: '同意' } });
    const mt = noT.match(/browser_act\((\{.*?\})\)/);
    const parsedNoT = mt ? JSON.parse(mt[1]!) : {};
    eq(parsedNoT, { action: 'click', selector: 'text=保存为草稿' }, 'A11 pending 无 target_id/publish 时不虚构键');

    const withKey = browserReplayArgs({ ...PENDING, action: 'press', selector: '', key: 'Enter', publish: false });
    eq(withKey, { action: 'press', targetId: 't1', key: 'Enter' }, 'A12 key 原样还原；空 selector 不输出');

    const deny = buildBrowserReplayBanner({ browser_publish_pending: PENDING, pause_response: { at: 1001, value: '拒绝' } });
    ok(deny.includes('不要重试') && deny.includes('拒绝'), 'A13 拒绝 → 提示不要重试');
    ok(!deny.includes('browser_act('), 'A14 拒绝横幅不含重放参数');
    const both = buildBrowserReplayBanner({ browser_publish_pending: PENDING, pause_response: { at: 1001, value: '允许，不要取消' } });
    ok(both.startsWith('[待回放]') && both.includes('browser_act('), 'A15 允许词优先（与 browser.ts allow 先判一致）');

    eq(browserReplayArgs({ action: '' }), null, 'A16 缺 action 不还原');
    eq(browserReplayArgs(null), null, 'A17 null 不还原');
  }

  console.log('\n【B】composeResumeInput 集成（前置不吞真实回复）');
  {
    const banner = buildBrowserReplayBanner({ browser_publish_pending: PENDING, pause_response: { at: 1001, value: '允许这次发布' } });
    const out = composeResumeInput({ banner, synthesized: false, synthBlock: '允许这次发布', forceFinalize: false, forceFinalizeMsg: '' });
    ok(typeof out.resumeMsg === 'string' && out.resumeMsg.startsWith('[待回放]'), 'B1 恢复消息以 [待回放] 开头');
    ok(typeof out.resumeMsg === 'string' && out.resumeMsg.includes('\n\n允许这次发布'), 'B2 用户真实回复原文仍保留（前置不吞）');
    eq(out.resumeMsg, out.finalMsg, 'B3 非 forceFinalize 时 finalMsg 同 resumeMsg');
    ok(isEngineDraftedTurn(out.resumeMsg), 'B4 [待回放] 属于引擎代拟首标（GUi 可辨）');
    ok(!isEngineDraftedTurn('允许这次发布'), 'B5 用户裸回复不判引擎代拟');
    ok(ENGINE_TURN_TAGS.includes('[待回放]'), 'B6 ENGINE_TURN_TAGS 含 [待回放]');
  }

  console.log('\n【C】browser_act 真工具（假 CDP）：pending 存全量参数 + 允许后同参放行一次');
  {
    const state = {
      url: 'https://mp.weixin.qq.com/cgi-bin/appmsg?t=media/appmsg_edit',
      title: '公众号', text: '编辑器页面',
      clicks: [] as Array<{ x: number; y: number }>,
    };
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), `${SELF}-`));
    let port = 0;
    const httpServer = http.createServer((req, res) => {
      const u = new URL(req.url ?? '/', 'http://127.0.0.1');
      const json = (v: unknown) => { res.setHeader('content-type', 'application/json'); res.end(JSON.stringify(v)); };
      if (u.pathname === '/json/version') return json({ Browser: 'Chrome/Fake-5b6', webSocketDebuggerUrl: `ws://127.0.0.1:${port}/devtools/browser/fake` });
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
            return reply({ result: { value: { x: 50, y: 60, text: '保存为草稿', tagName: 'button', role: '', isNavigation: false, isHeading: false, isButtonLike: true } } });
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
      db.prepare('INSERT INTO wa_tasks (id, project_id, context_json) VALUES (?, ?, ?)').run('task-5b6', 'p1', '{}');
      const set = db.prepare('INSERT OR REPLACE INTO wa_settings (key, value) VALUES (?, ?)');
      for (const [k, v] of [['publish.browser_enabled', 'true'], ['publish.browser_act', 'true'], ['publish.browser_publish', 'true']]) set.run(k, v);
      const deps = {
        db, ctx: { dataDir: tmp }, taskId: 'task-5b6', projectId: 'p1', workingDir: tmp,
        logger: { info: () => {}, warn: () => {}, error: () => {} },
        pauseForDecision: () => JSON.stringify({ status: 'paused' }),
      } as never as Parameters<typeof browserTools>[0];
      const tools = browserTools(deps);
      const click = async () => JSON.parse(await (tools.browser_act.execute as (a: unknown) => Promise<string>)({
        action: 'click', selector: 'text=保存为草稿', publish: true,
      })) as Record<string, unknown>;
      const readCtx = (): Record<string, unknown> => JSON.parse((db.prepare('SELECT context_json FROM wa_tasks WHERE id = ?').get('task-5b6') as { context_json: string }).context_json) as Record<string, unknown>;

      const c1 = await click();
      ok(c1.needs_confirmation === true || c1.status === 'paused' || c1.ok === false, 'C1 首次点击发布词按钮 → 暂停待确认', JSON.stringify(c1).slice(0, 120));
      const ctx1 = readCtx();
      const pend = ctx1.browser_publish_pending as Record<string, unknown>;
      ok(!!pend && typeof pend.fingerprint === 'string', 'C2 context_json 写入 browser_publish_pending');
      eq([pend.action, pend.selector, pend.element_text, pend.target_id, pend.publish], ['click', 'text=保存为草稿', '保存为草稿', 't1', true], 'C3 pending 存全量可重放参数（target_id/publish 在册）');
      eq(state.clicks.length, 0, 'C4 未允许前没有派发点击');

      // 用户允许（模拟 GUI task:respond 写 pause_response）
      ctx1.pause_response = { at: Number(pend.at) + 1, decision: 'option', value: '允许这次发布' };
      db.prepare('UPDATE wa_tasks SET context_json = ? WHERE id = ?').run(JSON.stringify(ctx1), 'task-5b6');
      const banner = buildBrowserReplayBanner(ctx1);
      ok(banner.includes('text=保存为草稿') && banner.includes('"targetId":"t1"'), 'C5 用真实 pending+允许 生成的横幅含原参数', banner.slice(0, 120));
      const c2 = await click();
      eq([c2.ok, state.clicks.length], [true, 1], 'C6 同参数重放 + 已允许 → 放行且点击一次');
      const ctx2 = readCtx();
      eq(ctx2.browser_publish_pending, undefined, 'C7 放行后 pending 已删（一次性确认）');
      const c3 = await click();
      ok(c3.ok === false || c3.ok === undefined, 'C8 再点同一按钮需重新确认（一次确认只放行一次）');
      db.close();
    } finally {
      wss.close(); httpServer.close(); fs.rmSync(tmp, { recursive: true, force: true });
    }
  }

  console.log('\n【D】接线 / 首标 / 文档');
  {
    const browserSrc = fs.readFileSync(path.join(root, 'apps/worker-ant-desktop/src/main/core/tools/browser.ts'), 'utf-8');
    ok(browserSrc.includes('target_id: o.targetId') && browserSrc.includes('publish: o.publish === true') && browserSrc.includes('targetId: target.id'), 'D1 browser.ts pending 存 target_id/publish + 调用点传 targetId');
    const aiSrc = fs.readFileSync(path.join(root, 'apps/worker-ant-desktop/src/main/core/jobs/ai-task.ts'), 'utf-8');
    ok(aiSrc.includes("import { buildBrowserReplayBanner } from '../browser/replay-hint.js'") && aiSrc.includes('replayBanner = buildBrowserReplayBanner(g2)') && aiSrc.includes('banner: resumeBanner'), 'D2 ai-task 恢复路径注入 replayBanner');
    const hintSrc = fs.readFileSync(path.join(root, 'apps/worker-ant-desktop/src/main/core/browser/replay-hint.ts'), 'utf-8');
    ok(hintSrc.includes('`[待回放]'), 'D3 replay-hint.ts 有 [待回放] 模板字面量生产点');
    const rendered = path.join(root, 'apps/worker-ant-desktop/renderer/src');
    let mirrored = false;
    try {
      const walk = (d: string): void => {
        for (const e of fs.readdirSync(d, { withFileTypes: true })) {
          const p = path.join(d, e.name);
          if (e.isDirectory()) walk(p);
          else if (/\.(ts|tsx)$/.test(e.name) && fs.readFileSync(p, 'utf-8').includes("'[待回放]'")) mirrored = true;
        }
      };
      walk(rendered);
    } catch { /* renderer 缺失时跳过 */ }
    ok(!mirrored, 'D4 renderer 不手抄 [待回放] 词表（唯一真源 turn-authorship）');
    const doc = fs.readFileSync(path.join(root, 'docs/browser-publishing.md'), 'utf-8');
    ok(doc.includes('[待回放]') && doc.includes('恢复时自动带入原被确认参数'), 'D5 docs 同步恢复注入说明');
  }

  console.log(`\n[${SELF}] ${pass} passed, ${fail} failed`);
  if (fail > 0) process.exit(1);
}

void main().catch((e) => {
  console.error(`\n[${SELF}] 运行失败：${(e as Error).stack ?? (e as Error).message}`);
  process.exit(1);
});
