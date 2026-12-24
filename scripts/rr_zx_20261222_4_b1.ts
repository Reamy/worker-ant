/**
 * zx_20261222_4 B1 受控复跑：浏览器代发白名单桌面可配 + 新平台默认支持。
 *
 * 分组：
 *   A 纯判据：缺省 6 平台域 / 解析归一与非法项 / DB > env > 缺省优先级 / 新平台 URL / 新停手词形
 *   B 真工具动态生效（假 CDP）：设置页写入 publish.browser_origins 后 browser_open 即时按新名单判定
 *   C 设置面落点：设置页组件含「浏览器代发允许域名白名单」并读写同一键
 *
 * 不触网、不碰真 Chrome；脚本按 CJS 运行（仓根无 type=module），异步段收在 main()。
 */
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { WebSocketServer } from 'ws';
import { readSettingsSource } from './lib/settings-src.js';
import {
  BROWSER_DEFAULT_ORIGINS,
  BROWSER_ORIGINS_SETTING_KEY,
  BROWSER_PLATFORMS,
  browserOrigins,
  detectBrowserBlocker,
  isAllowedBrowserUrl,
  parseBrowserOrigins,
} from '../apps/worker-ant-desktop/src/main/core/browser/policy.js';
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
  return db;
}
function setSetting(db: DatabaseSync, key: string, value: string): void {
  db.prepare('INSERT OR REPLACE INTO wa_settings (key, value) VALUES (?, ?)').run(key, value);
}

async function main(): Promise<void> {
  console.log('\n【A】白名单纯判据 / 新平台');
  {
    ok(BROWSER_DEFAULT_ORIGINS.includes('zhihu.com') && BROWSER_DEFAULT_ORIGINS.includes('juejin.cn') && BROWSER_DEFAULT_ORIGINS.includes('okjike.com'),
      'A1 缺省仍含原有三平台');
    for (const host of ['toutiao.com', 'mp.weixin.qq.com', 'baijiahao.baidu.com']) {
      ok(BROWSER_DEFAULT_ORIGINS.includes(host), `A2 缺省含新平台域 ${host}`);
    }
    eq([...BROWSER_DEFAULT_ORIGINS].sort(), [...new Set(BROWSER_PLATFORMS.flatMap((p) => p.origins))].sort(),
      'A3 缺省白名单由 BROWSER_PLATFORMS 派生（一处真源）');
    ok(BROWSER_PLATFORMS.some((p) => p.id === 'toutiao' && p.entryUrl === 'https://mp.toutiao.com/')
      && BROWSER_PLATFORMS.some((p) => p.id === 'wechat' && p.entryUrl === 'https://mp.weixin.qq.com/')
      && BROWSER_PLATFORMS.some((p) => p.id === 'baijiahao' && p.entryUrl === 'https://baijiahao.baidu.com/'),
      'A4 三新平台 id / 入口 URL 在册');

    const parsed = parseBrowserOrigins('https://A.com/post, *.b.com，c.com\nbad..com, localhost, good.cn');
    eq(parsed.origins, ['a.com', 'b.com', 'c.com', 'good.cn'], 'A5 解析归一（协议/路径/通配/中文逗号/换行）并去重');
    eq(parsed.invalid, ['bad..com', 'localhost'], 'A6 非法项单列不静默吞');

    eq(browserOrigins({} as NodeJS.ProcessEnv, 'mp.toutiao.com, *.zhihu.com'), ['mp.toutiao.com', 'zhihu.com'],
      'A7 DB 设置归一为裸域名');
    eq(browserOrigins({ WA_BROWSER_ORIGINS: 'juejin.cn' } as NodeJS.ProcessEnv, 'mp.toutiao.com'),
      ['mp.toutiao.com'], 'A8 优先级：DB 设置 > env');
    eq(browserOrigins({ WA_BROWSER_ORIGINS: 'juejin.cn' } as NodeJS.ProcessEnv, '  '),
      ['juejin.cn'], 'A9 设为空 ⇒ 回落 env（开发/应急兜底）');
    eq(browserOrigins({ WA_BROWSER_ORIGINS: 'not a domain' } as NodeJS.ProcessEnv, ''),
      [...BROWSER_DEFAULT_ORIGINS], 'A10 env 全非法 + 设置空 ⇒ 回落缺省');
    eq(browserOrigins({ WA_BROWSER_ORIGINS: 'juejin.cn' } as NodeJS.ProcessEnv, 'localhost'),
      ['juejin.cn'], 'A11 设置为全非法 ⇒ 回落 env（不把坏配置当"全拒"）');

    const o = [...BROWSER_DEFAULT_ORIGINS];
    ok(isAllowedBrowserUrl('https://mp.toutiao.com/profile_v4/index', o).ok, 'A12 头条号后台放行');
    ok(isAllowedBrowserUrl('https://mp.weixin.qq.com/cgi-bin/appmsg', o).ok, 'A13 公众号后台放行');
    ok(isAllowedBrowserUrl('https://baijiahao.baidu.com/builder/rc/home', o).ok, 'A14 百家号后台放行');
    ok(!isAllowedBrowserUrl('https://mp.weixin.qq.com.evil.com/', o).ok, 'A15 新平台后缀伪装仍拒');
    ok(!isAllowedBrowserUrl('https://evilmp.weixin.qq.com/', o).ok, 'A16 新平台前缀伪装仍拒');
    ok(!isAllowedBrowserUrl('http://mp.toutiao.com/', o).ok, 'A17 新平台 http 仍拒');

    eq(detectBrowserBlocker('请先登录后再发布')?.kind, 'login', 'A18 「请先登录」判登录墙');
    eq(detectBrowserBlocker('登录/注册 查看全文')?.kind, 'login', 'A19 「登录/注册」判登录墙');
    eq(detectBrowserBlocker('微信扫码登录')?.kind, 'login', 'A20 已有「扫码登录」仍判登录墙');
    eq(detectBrowserBlocker('这是一篇正常的文章'), null, 'A21 正常正文不误报');
  }

  console.log('\n【B】真工具：动态读取 DB 白名单（假 CDP）');
  const state = { url: 'https://mp.toutiao.com/', title: '头条号', text: '创作者后台', methods: [] as string[] };
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), `${SELF}-`));
  let port = 0;
  const httpServer = http.createServer((req, res) => {
    const u = new URL(req.url ?? '/', 'http://127.0.0.1');
    const json = (v: unknown) => { res.setHeader('content-type', 'application/json'); res.end(JSON.stringify(v)); };
    if (u.pathname === '/json/version') return json({ Browser: 'Chrome/Fake-B1', webSocketDebuggerUrl: `ws://127.0.0.1:${port}/devtools/browser/fake` });
    if (u.pathname === '/json/list') return json([{ id: 't1', type: 'page', title: state.title, url: state.url, webSocketDebuggerUrl: `ws://127.0.0.1:${port}/devtools/page/t1` }]);
    // zx_20261223_4 B3：browser_open 异域改为新开标签页（不再导航 targets[0]），假服务补 /json/new。
    if (u.pathname === '/json/new' && req.method === 'PUT') {
      state.url = decodeURIComponent(u.search.slice(1));
      return json({ id: 't2', type: 'page', title: state.title, url: state.url, webSocketDebuggerUrl: `ws://127.0.0.1:${port}/devtools/page/t2` });
    }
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
        const expr = String((msg.params as { expression?: string })?.expression ?? '');
        if (expr.includes('location.href')) return reply({ result: { value: { url: state.url, title: state.title, text: state.text } } });
        if (expr.includes('document.readyState')) return reply({ result: { value: 'complete' } });
        return reply({ result: { value: null } });
      }
      if (method === 'Page.navigate') { state.url = String((msg.params as { url?: string })?.url ?? state.url); return reply({}); }
      return reply({});
    });
  });
  await new Promise<void>((resolve) => httpServer.listen(0, '127.0.0.1', resolve));
  port = (httpServer.address() as { port: number }).port;
  process.env.WA_BROWSER_PORT = String(port);

  try {
    const db = newDb();
    setSetting(db, 'publish.browser_enabled', 'true');
    // 只把 mp.toutiao.com 写进设置页 —— 应精确覆盖缺省（证明 DB > 缺省）
    setSetting(db, BROWSER_ORIGINS_SETTING_KEY, 'mp.toutiao.com');
    const deps = (d: DatabaseSync) => ({
      db: d, ctx: { dataDir: tmp }, taskId: 'task-b1', projectId: 'p1', workingDir: tmp,
      logger: { info: () => {}, warn: () => {}, error: () => {} },
      pauseForDecision: () => JSON.stringify({ status: 'paused' }),
    }) as never as Parameters<typeof browserTools>[0];
    const tools = browserTools(deps(db));
    const run = async (name: keyof typeof tools, args: unknown = {}) => JSON.parse(await (tools[name].execute as (a: unknown) => Promise<string>)(args)) as Record<string, unknown>;

    const st = await run('browser_status');
    eq(st.ok, true, 'B1 status 可用');
    eq(st.origins, ['mp.toutiao.com'], 'B2 status 返回当前生效白名单（来自 DB 设置）');
    eq(st.usingDefaultOrigins, false, 'B3 非缺省标记如实为 false');
    ok(Array.isArray(st.platforms) && (st.platforms as Array<{ id: string }>).some((p) => p.id === 'wechat'), 'B4 status 返回已知平台入口提示');

    const openOk = await run('browser_open', { url: 'https://mp.toutiao.com/profile_v4/index' });
    eq(openOk.ok, true, 'B5 DB 白名单允许头条号');
    const openReject = await run('browser_open', { url: 'https://www.zhihu.com/' });
    ok(String(openReject.error ?? '').includes('不在白名单'), 'B6 DB 设置覆盖缺省：未列入的知乎被拒');

    // 运行中改设置（无需新建工具对象）⇒ 即时生效
    setSetting(db, BROWSER_ORIGINS_SETTING_KEY, '');
    const st2 = await run('browser_status');
    eq(st2.usingDefaultOrigins, true, 'B7 清空设置 ⇒ 即时回缺省');
    const openZhihu = await run('browser_open', { url: 'https://www.zhihu.com/question/1' });
    eq(openZhihu.ok, true, 'B8 回缺省后知乎放行（同一 browserTools 实例，动态读取）');
    const openWechat = await run('browser_open', { url: 'https://mp.weixin.qq.com/cgi-bin/appmsg' });
    eq(openWechat.ok, true, 'B9 缺省含公众号后台');
    db.close();
  } finally {
    wss.close(); httpServer.close(); fs.rmSync(tmp, { recursive: true, force: true });
  }

  console.log('\n【C】设置面落点');
  {
    const settingsSrc = readSettingsSource(root);
    ok(settingsSrc.includes('BROWSER_ORIGINS_SETTING_KEY') && settingsSrc.includes(BROWSER_ORIGINS_SETTING_KEY), 'C1 设置组件引用同一键常量');
    ok(settingsSrc.includes('parseBrowserOrigins'), 'C2 界面用 main 同一套解析器（不另写第二份校验）');
    ok(settingsSrc.includes('允许域名白名单') && settingsSrc.includes('恢复默认'), 'C3 设置页有可编辑白名单与恢复默认');
    ok(settingsSrc.includes('settings:get') && settingsSrc.includes('settings:set'), 'C4 读写走既有 settings 通道');
    const lic = fs.readFileSync(path.join(root, 'apps/worker-ant-desktop/renderer/src/components/settings/LicenseSection.tsx'), 'utf-8');
    ok(lic.includes('<BrowserOriginsSetting />'), 'C5 高级设置「浏览器代发」组已接线组件');
    ok(lic.includes("g.label === '浏览器代发'"), 'C6 只在浏览器代发组展示白名单配置');
  }

  console.log(`\n[${SELF}] ${pass} passed, ${fail} failed`);
  if (fail > 0) process.exit(1);
}

void main().catch((e) => {
  console.error(`\n[${SELF}] 运行失败：${(e as Error).stack ?? (e as Error).message}`);
  process.exit(1);
});
