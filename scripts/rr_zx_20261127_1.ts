/**
 * zx_20261127_1「代」受控复跑：浏览器代发（受控 CDP + 三闸 + 白名单 + 停手）。
 *
 * 分组：
 *   A 纯判据：白名单/发布词/停手标记/端口与域名 env
 *   B 三闸：缺省关；主开关关 ⇒ 工具整组移除；关时工具直调亦拒
 *   C 端到端（假 CDP 服务）：status/open/read/act 的请求形状；发布闸；白名单复核；验证码停手
 *   D 设置登记与 renderer 第二落点
 *   E 工具注册在册
 *   F build pins
 *
 * 假服务只实现本模块用到的 CDP 方法；**不触网、不碰真 Chrome**。脚本按 CJS 运行（仓根无 type=module），
 * 故异步段收在 `main()` 里，不用顶层 await。
 */
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { WebSocketServer } from 'ws';
import { checkBuildPins, stripKeepingLines } from './lib/rr-pins.js';
import { readSettingsSource } from './lib/settings-src.js';
import {
  BROWSER_DEFAULT_ORIGINS,
  BROWSER_TOOL_NAMES,
  browserOrigins,
  browserPort,
  detectBrowserBlocker,
  detectUploadError,
  fillModeFor,
  isAllowedBrowserUrl,
  isAllowedUploadExt,
  looksLikePublish,
} from '../apps/worker-ant-desktop/src/main/core/browser/policy.js';
import { browserTools, stripBrowserToolsIfDisabled } from '../apps/worker-ant-desktop/src/main/core/tools/browser.js';
import { BOOL_SETTING_KEYS, readBoolSettingDefaultOff } from '../apps/worker-ant-desktop/src/main/core/settings-bool.js';
import { acceptanceBackedVerificationEvidence, collectAuditEvidence, collectPauseAnswerEvidence, renderEvidence } from '../apps/worker-ant-desktop/src/main/core/exec-evidence.js';
import { completionCapFloors } from '../apps/worker-ant-desktop/src/main/core/agent-executor.js';

let pass = 0;
let fail = 0;
function ok(cond: boolean, label: string, detail?: string): void {
  if (cond) { pass++; console.log(`  ok ${label}${detail ? ` — ${detail}` : ''}`); }
  else { fail++; console.error(`  FAIL ${label}${detail ? ` — ${detail}` : ''}`); }
}
function eq(actual: unknown, expect: unknown, label: string): void {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expect);
  ok(a === e, label, `${a} vs ${e}`);
}

const root = path.join(__dirname, '..');
const SELF = path.basename(__filename).replace(/\.ts$/, '');
const ROUND = SELF.replace(/^rr_/, '');
const DESKTOP_SRC = path.join(root, 'apps/worker-ant-desktop/src/main');
const RENDERER = path.join(root, 'apps/worker-ant-desktop/renderer/src');
const readLines = (file: string): string[] => stripKeepingLines(fs.readFileSync(file, 'utf-8'));

function newDb(): DatabaseSync {
  const db = new DatabaseSync(':memory:');
  db.exec(`
    CREATE TABLE wa_settings (key TEXT PRIMARY KEY, value TEXT);
    CREATE TABLE wa_tasks (id TEXT PRIMARY KEY, project_id TEXT, context_json TEXT, updated_at TEXT);
    CREATE TABLE wa_event_log (id INTEGER PRIMARY KEY AUTOINCREMENT, aggregate_id TEXT, event_type TEXT, payload TEXT, occurred_at TEXT);
    CREATE TABLE wa_audit_events (id TEXT PRIMARY KEY, actor_kind TEXT NOT NULL DEFAULT '', actor_ref TEXT NOT NULL DEFAULT '', action TEXT NOT NULL, target_type TEXT NOT NULL DEFAULT '', target_id TEXT NOT NULL DEFAULT '', detail_json TEXT NOT NULL DEFAULT '{}', created_at TEXT DEFAULT (datetime('now')));
  `);
  db.prepare('INSERT INTO wa_tasks (id, project_id, context_json) VALUES (?, ?, ?)').run('task1234-abcd', 'p1', '{}');
  return db;
}
function setSetting(db: DatabaseSync, key: string, value: string): void {
  db.prepare('INSERT OR REPLACE INTO wa_settings (key, value) VALUES (?, ?)').run(key, value);
}

interface FakeState { url: string; title: string; text: string; clickText: string; methods: string[]; editorText: string; lastKeyModifiers: number | null; uploadedFiles: string[]; dialogOpen: boolean; escapeCloses: boolean; closeButton: boolean }

async function main(): Promise<void> {
  // ── A 纯判据 ──────────────────────────────────────────────────────────
  console.log('\n【A】白名单 / 发布词 / 停手标记');
  {
    ok(isAllowedBrowserUrl('https://www.zhihu.com/question/1', ['zhihu.com']).ok, 'A1 子域放行');
    ok(isAllowedBrowserUrl('https://juejin.cn/post/1', ['juejin.cn']).ok, 'A2 精确域名放行');
    ok(!isAllowedBrowserUrl('https://zhihu.com.evil.com/', ['zhihu.com']).ok, 'A3 后缀伪装拒绝');
    ok(!isAllowedBrowserUrl('https://evilzhihu.com/', ['zhihu.com']).ok, 'A4 前缀伪装拒绝');
    ok(!isAllowedBrowserUrl('http://www.zhihu.com/', ['zhihu.com']).ok, 'A5 非 https 拒绝');
    ok(!isAllowedBrowserUrl('file:///etc/passwd', ['zhihu.com']).ok, 'A6 file 协议拒绝');

    ok(looksLikePublish('发布'), 'A7 发布词命中');
    ok(looksLikePublish('提交回答'), 'A8 提交词命中');
    ok(!looksLikePublish('发布于 2026-11-26'), 'A9 「发布于」时间戳不误判');
    ok(!looksLikePublish('登录'), 'A10 登录不是发布词');

    eq(detectBrowserBlocker('请拖动滑块完成验证')?.kind, 'captcha', 'A11 滑块=验证类');
    eq(detectBrowserBlocker('请输入验证码')?.kind, 'captcha', 'A12 验证码=验证类');
    eq(detectBrowserBlocker('请先完成实名认证')?.kind, 'realname', 'A13 实名=实名类');
    eq(detectBrowserBlocker('请登录后继续')?.kind, 'login', 'A14 登录墙=登录类');
    eq(detectBrowserBlocker('这是一篇正常的文章'), null, 'A15 正常正文不误报');

    eq(fillModeFor({ tagName: 'INPUT', type: 'text' }), 'value', 'A15a input 判 value');
    eq(fillModeFor({ tagName: 'TEXTAREA' }), 'value', 'A15b textarea 判 value');
    eq(fillModeFor({ tagName: 'DIV', isContentEditable: true }), 'contenteditable', 'A15c contenteditable 判富文本');
    eq(fillModeFor({ tagName: 'DIV', role: 'textbox' }), 'contenteditable', 'A15d role=textbox 判富文本');
    eq(fillModeFor(null), 'unknown', 'A15e 未知元素不猜');

    ok(isAllowedUploadExt('a.png') && isAllowedUploadExt('b.GIF') && isAllowedUploadExt('c.jpeg'), 'A15f 图片扩展名放行（大小写不敏感）');
    ok(!isAllowedUploadExt('a.txt') && !isAllowedUploadExt('a.svg') && !isAllowedUploadExt('a.png.exe'), 'A15g 非图片扩展名拒绝');
    ok(!!detectUploadError('上传失败，请重试'), 'A15h 平台拒收提示可识别');
    eq(detectUploadError('这是一篇正常的文章'), null, 'A15i 正常正文不误报上传失败');

    eq(browserPort({ WA_BROWSER_PORT: '9333' } as NodeJS.ProcessEnv), 9333, 'A16 端口 env 生效');
    eq(browserPort({ WA_BROWSER_PORT: '99999' } as NodeJS.ProcessEnv), 9222, 'A17 非法端口回落缺省');
    eq(browserOrigins({ WA_BROWSER_ORIGINS: 'https://A.com/, *.b.com, c.com' } as NodeJS.ProcessEnv), ['a.com', 'b.com', 'c.com'], 'A18 域名 env 归一');
    eq(browserOrigins({ WA_BROWSER_ORIGINS: '' } as NodeJS.ProcessEnv), [...BROWSER_DEFAULT_ORIGINS], 'A19 空 env 回落缺省（与 BROWSER_DEFAULT_ORIGINS 同源）');
    ok(BROWSER_DEFAULT_ORIGINS.includes('mp.weixin.qq.com') && BROWSER_DEFAULT_ORIGINS.includes('toutiao.com') && BROWSER_DEFAULT_ORIGINS.includes('baijiahao.baidu.com'),
      'A19b 缺省已扩到头条号 / 微信公众号 / 百家号（zx_20261222_4）');
  }

  // ── 假 CDP 服务 ───────────────────────────────────────────────────────
  const state: FakeState = { url: 'https://www.zhihu.com/', title: '知乎', text: '首页正文', clickText: '发布', methods: [], editorText: '', lastKeyModifiers: null, uploadedFiles: [], dialogOpen: false, escapeCloses: false, closeButton: false };
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), `${ROUND}-`));
  let port = 0;
  const httpServer = http.createServer((req, res) => {
    const u = new URL(req.url ?? '/', 'http://127.0.0.1');
    const json = (v: unknown) => { res.setHeader('content-type', 'application/json'); res.end(JSON.stringify(v)); };
    if (u.pathname === '/json/version') return json({ Browser: 'Chrome/Fake-1.0', webSocketDebuggerUrl: `ws://127.0.0.1:${port}/devtools/browser/fake` });
    if (u.pathname === '/json/list') return json([{ id: 't1', type: 'page', title: state.title, url: state.url, webSocketDebuggerUrl: `ws://127.0.0.1:${port}/devtools/page/t1` }]);
    if (u.pathname === '/json/new' && req.method === 'PUT') {
      state.url = decodeURIComponent(u.search.slice(1));
      return json({ id: 't2', type: 'page', title: state.title, url: state.url, webSocketDebuggerUrl: `ws://127.0.0.1:${port}/devtools/page/t2` });
    }
    res.statusCode = 404;
    res.end('{}');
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
        // 文件输入取对象引用（returnByValue:false）——给一个稳定的 objectId 供 DOM.setFileInputFiles 用。
        if ((msg.params as { returnByValue?: boolean })?.returnByValue === false) return reply({ result: { objectId: 'obj-file-input' } });
        const expr = String((msg.params as { expression?: string })?.expression ?? '');
        if (expr.includes('wa:focus')) return reply({ result: { value: true } });
        if (expr.includes('wa:close')) return reply({ result: { value: state.closeButton ? { x: 900, y: 60, text: '关闭' } : null } });
        if (expr.includes('wa:read')) return reply({ result: { value: { text: state.dialogOpen ? state.text : state.editorText } } });
        if (expr.includes('[role="dialog"]') && expr.includes('.length')) return reply({ result: { value: state.dialogOpen ? 1 : 0 } });
        if (expr.includes('wa:text')) return reply({ result: { value: { x: 70, y: 80, text: '下一步' } } });
        if (expr.includes('wa:describe')) return reply({ result: { value: { tagName: 'DIV', isContentEditable: true, role: 'textbox', type: '' } } });
        if (expr.includes('wa:exec')) return reply({ result: { value: true } });
        if (expr.includes('location.href')) return reply({ result: { value: { url: state.url, title: state.title, text: state.text } } });
        if (expr.includes('document.readyState')) return reply({ result: { value: 'complete' } });
        if (expr.includes('getBoundingClientRect')) return reply({ result: { value: { x: 50, y: 60, text: state.clickText } } });
        if (expr.includes('el.focus()')) return reply({ result: { value: true } });
        return reply({ result: { value: null } });
      }
      if (method === 'Page.navigate') { state.url = String((msg.params as { url?: string })?.url ?? state.url); return reply({}); }
      if (method === 'DOM.setFileInputFiles') { state.uploadedFiles.push(...(((msg.params as { files?: string[] })?.files) ?? [])); return reply({}); }
      if (method === 'Page.captureScreenshot') return reply({ data: Buffer.from('fakepng').toString('base64') });
      if (method === 'Input.insertText') { state.editorText = String((msg.params as { text?: string })?.text ?? ''); return reply({}); }
      if (method === 'Input.dispatchKeyEvent') {
        const p = msg.params as { key?: string; modifiers?: number };
        if (p?.key === 'Escape' && state.escapeCloses) state.dialogOpen = false;
        state.lastKeyModifiers = Number(p?.modifiers ?? 0);
        return reply({});
      }
      if (method === 'Input.dispatchMouseEvent') {
        const p = msg.params as { type?: string; x?: number; y?: number };
        if (p?.type === 'mousePressed' && p.x === 900 && p.y === 60 && state.closeButton) state.dialogOpen = false;
        return reply({});
      }
      return reply({});
    });
  });
  await new Promise<void>((resolve) => httpServer.listen(0, '127.0.0.1', resolve));
  port = (httpServer.address() as { port: number }).port;
  process.env.WA_BROWSER_PORT = String(port);

  const pauseCalls: Array<{ decisionType: string; question: string; options: string[] | null; context: unknown }> = [];
  const fakeDeps = (db: DatabaseSync, workingDir = tmp) => ({
    db,
    ctx: { dataDir: tmp },
    taskId: 'task1234-abcd',
    projectId: 'p1',
    workingDir,
    logger: { info: () => {}, warn: () => {}, error: () => {} },
    pauseForDecision: (decisionType: string, question: string, options: string[] | null, context: Record<string, unknown>) => {
      pauseCalls.push({ decisionType, question, options, context });
      return JSON.stringify({ status: 'paused', decision_type: decisionType, question, options });
    },
  }) as never as Parameters<typeof browserTools>[0];

  // 上传夹具：两张允许根内图片 + 根外/坏扩展/超大/符号链接各一。
  const imagesDir = path.join(tmp, 'business-plan/materials/images');
  const uploadsDir = path.join(tmp, 'browser-uploads');
  const outsideDir = path.join(tmp, 'outside');
  fs.mkdirSync(imagesDir, { recursive: true });
  fs.mkdirSync(uploadsDir, { recursive: true });
  fs.mkdirSync(outsideDir, { recursive: true });
  fs.writeFileSync(path.join(imagesDir, 'ok.png'), 'x');
  fs.writeFileSync(path.join(uploadsDir, 'ok2.gif'), 'g');
  fs.writeFileSync(path.join(imagesDir, 'evil.txt'), 't');
  fs.writeFileSync(path.join(outsideDir, 'evil.png'), 'e');
  fs.writeFileSync(path.join(imagesDir, 'big.png'), '');
  fs.truncateSync(path.join(imagesDir, 'big.png'), 21 * 1024 * 1024);
  try { fs.symlinkSync(path.join(outsideDir, 'evil.png'), path.join(imagesDir, 'link.png')); } catch { /* 平台不支持符号链接则跳过该标本 */ }

  // ── B 三闸 ────────────────────────────────────────────────────────────
  console.log('\n【B】三闸缺省关 / 关时工具整组移除');
  {
    const db = newDb();
    eq(readBoolSettingDefaultOff(db, 'publish.browser_enabled'), false, 'B1 缺省关');
    const bag: Record<string, unknown> = Object.fromEntries(BROWSER_TOOL_NAMES.map((k) => [k, 1]));
    stripBrowserToolsIfDisabled(bag, db as never);
    eq(Object.keys(bag), [], 'B2 主开关关 ⇒ 六件全移除');
    setSetting(db, 'publish.browser_enabled', 'true');
    const bag2: Record<string, unknown> = Object.fromEntries(BROWSER_TOOL_NAMES.map((k) => [k, 1]));
    stripBrowserToolsIfDisabled(bag2, db as never);
    eq(Object.keys(bag2).sort(), [...BROWSER_TOOL_NAMES].sort(), 'B3 主开关开 ⇒ 六件都在');

    setSetting(db, 'publish.browser_enabled', 'false');
    const off = await browserTools(fakeDeps(db)).browser_status.execute({} as never);
    ok(String(off).includes('未开启'), 'B4 关时直调 status 也拒（纵深防御）');
    db.close();
  }

  // ── C 端到端（假 CDP） ────────────────────────────────────────────────
  console.log('\n【C】status / open / read / act（假 CDP）');
  {
    const db = newDb();
    setSetting(db, 'publish.browser_enabled', 'true');
    const tools = browserTools(fakeDeps(db));
    const run = async (name: keyof typeof tools, args: unknown = {}) => JSON.parse(await (tools[name].execute as (a: unknown) => Promise<string>)(args)) as Record<string, unknown>;

    // zx_20261203_4 S6：全量并发窗口下假 CDP 的 HTTP 请求可能被事件循环拖过工具超时；
    // 有界重试到 status 真就绪（仍要求最终 ok，不放宽判据）。
    let st: Record<string, unknown> = {};
    for (let i = 0; i < 20; i++) {
      st = await run('browser_status');
      if (st.ok === true) break;
      await new Promise((r) => setTimeout(r, 50));
    }
    eq(st.ok, true, 'C1 status 可用');
    eq((st.targets as Array<{ url: string }> | undefined)?.[0]?.url, 'https://www.zhihu.com/', 'C2 列出标签页');

    const rd = await run('browser_read');
    eq(rd.text, '首页正文', 'C3 read 返回正文字段');
    eq(rd.blockers, [], 'C4 正常页无停手信号');

    const evil = await run('browser_open', { url: 'https://evil.com/' });
    ok(!('ok' in evil && evil.ok), 'C5 非白名单打开被拒');

    const opened = await run('browser_open', { url: 'https://www.zhihu.com/question/1' });
    eq(opened.ok, true, 'C6 白名单打开成功');
    eq(state.url, 'https://www.zhihu.com/question/1', 'C7 假服务收到导航');

    state.clickText = '发布';
    setSetting(db, 'publish.browser_act', 'true'); // 先开「点击/填写」闸，只留发布闸关
    const blocked = await run('browser_act', { action: 'click', selector: '#publish' });
    eq(blocked.requires_publish_switch, true, 'C8 发布闸未开 ⇒ 拒');
    ok(!state.methods.includes('Input.dispatchMouseEvent'), 'C9 被拒时**没有**发出点击');

    const readCtx = (): Record<string, unknown> =>
      JSON.parse(((db.prepare('SELECT context_json FROM wa_tasks WHERE id = ?').get('task1234-abcd') as { context_json: string }).context_json) || '{}') as Record<string, unknown>;
    const patchCtx = (fn: (c: Record<string, unknown>) => void): void => {
      const c = readCtx();
      fn(c);
      db.prepare('UPDATE wa_tasks SET context_json = ? WHERE id = ?').run(JSON.stringify(c), 'task1234-abcd');
    };
    const answer = (value: string): void => patchCtx((c) => { c.pause_response = { at: Date.now() + 5, decision: 'option', value, asked_at: null }; });

    setSetting(db, 'publish.browser_publish', 'true');
    const req = await run('browser_act', { action: 'click', selector: '#publish' });
    eq(req.needs_confirmation, true, 'C10 发布前逐次确认');
    ok(!state.methods.includes('Input.dispatchMouseEvent'), 'C10b 未确认不点');
    ok(pauseCalls.some((c) => c.decisionType === 'browser_publish' && (c.options ?? []).includes('允许这次发布')), 'C10c 弹窗选项含「允许这次发布」');

    answer('允许这次发布');
    const clicked = await run('browser_act', { action: 'click', selector: '#publish' });
    eq(clicked.ok, true, 'C11 允许后点击成功');
    ok(state.methods.filter((m) => m === 'Input.dispatchMouseEvent').length >= 3, 'C11b 发出真实鼠标按下/抬起');

    const req2 = await run('browser_act', { action: 'click', selector: '#publish' });
    eq(req2.needs_confirmation, true, 'C11c 一次确认只放行一次');
    answer('拒绝');
    const denied = await run('browser_act', { action: 'click', selector: '#publish' });
    eq(denied.denied, true, 'C12 拒绝后不点');

    const filled = await run('browser_act', { action: 'fill', selector: '#editor', text: 'hello' });
    eq(filled.ok, true, 'C13 填写成功（非发布不弹确认）');
    ok(state.methods.includes('Input.insertText'), 'C14 输入走 Input.insertText');
    const fillInfo = filled.fill as { filled?: boolean; fill_mode?: string; editor_text_head?: string } | undefined;
    eq(fillInfo?.filled, true, 'C14b 填写后读回校验通过');
    eq(fillInfo?.fill_mode, 'contenteditable', 'C14c 识别为富文本编辑器');
    ok(String(fillInfo?.editor_text_head ?? '').includes('hello'), 'C14d 读回文本含输入内容');

    const pressed = await run('browser_act', { action: 'press', key: 'Enter', modifiers: ['ctrl'] });
    eq(pressed.ok, true, 'C14e 按键（带修饰键）成功');
    eq(state.lastKeyModifiers, 2, 'C14f Ctrl 修饰位传到 CDP（mask=2）');
    const badMods = await run('browser_act', { action: 'press', key: 'Enter', modifiers: ['hyper'] });
    ok(String(badMods.error ?? '').includes('modifiers'), 'C14g 非法修饰键被拒');

    state.text = '请输入验证码';
    const human = await run('browser_act', { action: 'click', selector: '#next', publish: false });
    eq(human.needs_human, true, 'C15 验证码 ⇒ 停手');
    state.text = '首页正文';

    state.url = 'https://evil.com/';
    const out = await run('browser_act', { action: 'press', key: 'Enter' });
    ok(String(out.error ?? '').includes('不在白名单'), 'C16 当前页出白名单 ⇒ 拒');
    state.url = 'https://www.zhihu.com/';

    const audit = db.prepare("SELECT COUNT(*) AS c FROM wa_audit_events WHERE action = 'browser.act'").get() as { c: number };
    ok(audit.c >= 2, 'C17 每次 act 有审计行', String(audit.c));
    const confirmedRows = db.prepare("SELECT COUNT(*) AS c FROM wa_audit_events WHERE action = 'browser.act' AND json_extract(detail_json, '$.confirmed_by_user') = 1").get() as { c: number };
    ok(confirmedRows.c >= 1, 'C18 允许后的 act 审计带 confirmed_by_user');
    const reqRows = db.prepare("SELECT COUNT(*) AS c FROM wa_audit_events WHERE action = 'browser.publish_request'").get() as { c: number };
    ok(reqRows.c >= 2, 'C19 每次逐次确认都有请求审计', String(reqRows.c));

    // ── C2 配图上传围栏 ──
    const upload = (file: string) => run('browser_act', { action: 'upload', selector: 'input[type=file]', file });
    const up1 = await upload('business-plan/materials/images/ok.png');
    eq(up1.ok, true, 'C20 根内 png 上传成功');
    eq(up1.upload_root, 'images', 'C21 归属根=images');
    eq(state.uploadedFiles.length, 1, 'C22 CDP 收到 1 个文件路径');
    const up2 = await upload('browser-uploads/ok2.gif');
    eq(up2.ok, true, 'C23 data/browser-uploads 根的 gif 也可上传');
    const nAfterAllowed = state.uploadedFiles.length;
    const outOfRoot = await upload('outside/evil.png');
    ok(String(outOfRoot.error ?? '').includes('不在允许根内'), 'C24 根外拒绝');
    const traversal = await upload('business-plan/materials/images/../../../outside/evil.png');
    ok(String(traversal.error ?? '').includes('不在允许根内'), 'C25 ../ 越界拒绝');
    const badExt = await upload('business-plan/materials/images/evil.txt');
    ok(String(badExt.error ?? '').includes('只允许图片扩展名'), 'C26 坏扩展名拒绝');
    const big = await upload('business-plan/materials/images/big.png');
    ok(String(big.error ?? '').includes('20 MiB'), 'C27 超大拒绝');
    const link = await upload('business-plan/materials/images/link.png');
    ok(String(link.error ?? '').includes('不在允许根内'), 'C28 符号链接越界拒绝');
    const pub = await run('browser_act', { action: 'upload', selector: 'input[type=file]', file: 'business-plan/materials/images/ok.png', publish: true });
    ok(String(pub.error ?? '').includes('不接受 publish'), 'C29 upload 不接受 publish:true');
    eq(state.uploadedFiles.length, nAfterAllowed, 'C30 被拒的上传一次 CDP 都没调');
    const upAudit = db.prepare("SELECT COUNT(*) AS c FROM wa_audit_events WHERE action = 'browser.act' AND json_extract(detail_json, '$.action') = 'upload'").get() as { c: number };
    ok(upAudit.c >= 2, 'C31 上传有审计行', String(upAudit.c));

    // act 关 ⇒ upload 直调也拒
    const db2 = newDb();
    setSetting(db2, 'publish.browser_enabled', 'true');
    const offAct = await browserTools(fakeDeps(db2)).browser_act.execute({ action: 'upload', file: 'business-plan/materials/images/ok.png' } as never);
    ok(String(offAct).includes('未开启'), 'C32 act 关 ⇒ upload 拒（纵深防御）');
    db2.close();

    const textClick = await run('browser_act', { action: 'click', selector: 'text=下一步' });
    eq(textClick.ok, true, 'C33 text= 文本选择器可点击');
    eq(textClick.element_text, '下一步', 'C34 返回被点元素文案');

    // ── C3 弹层关闭（close）：Escape / 关闭钮 / 需二次确认 ──
    state.dialogOpen = true; state.escapeCloses = true; state.closeButton = false;
    const close1 = await run('browser_act', { action: 'close' });
    eq(close1.ok, true, 'C35 Escape 关闭成功');
    eq(close1.strategy, 'escape', 'C36 strategy=escape');

    state.dialogOpen = true; state.escapeCloses = false; state.closeButton = true;
    const close2 = await run('browser_act', { action: 'close' });
    eq(close2.ok, true, 'C37 关闭钮关闭成功');
    eq(close2.strategy, 'button', 'C38 strategy=button');

    state.dialogOpen = true; state.escapeCloses = false; state.closeButton = false; state.text = '确定删除日记草稿么？';
    const close3 = await run('browser_act', { action: 'close' });
    eq(close3.needs_confirmation, true, 'C39 需二次确认时只报告');
    eq(state.dialogOpen, true, 'C40 未自动确认/未关闭');
    state.dialogOpen = false; state.text = '首页正文';
    db.close();
  }

  // ── D 设置登记与 renderer 第二落点 ────────────────────────────────────
  console.log('\n【D】设置登记 / 用户可见文案');
  {
    const keys = ['publish.browser_enabled', 'publish.browser_act', 'publish.browser_publish'];
    for (const k of keys) ok(BOOL_SETTING_KEYS.includes(k), `D1 ${k} 在 BOOL_SETTING_KEYS`);
    const page = readSettingsSource(root);
    for (const k of keys) ok(page.includes(`'${k}'`), `D2 ${k} 在设置页有落点`);
    ok(page.includes('浏览器代发'), 'D3 设置页有「浏览器代发」分组/文案');
  }

  // ── E 工具注册 ────────────────────────────────────────────────────────
  console.log('\n【E】工具注册在册');
  {
    const reg = readLines(path.join(DESKTOP_SRC, 'core/tool-registry.ts')).join('\n');
    for (const k of BROWSER_TOOL_NAMES) ok(reg.includes(`name: '${k}'`), `E1 ${k} 已注册`);
    const res = readLines(path.join(DESKTOP_SRC, 'core/tools/resource.ts')).join('\n');
    ok(res.includes('browserTools(deps)'), 'E2 browserTools 已装配');
  }

  // ── G 闸门证据进验收面 ────────────────────────────────────────────────
  console.log('\n【G】闸门证据进验收面');
  {
    const db = newDb();
    const insEv = db.prepare('INSERT INTO wa_event_log (aggregate_id, event_type, payload, occurred_at) VALUES (?, ?, ?, ?)');
    insEv.run('task1234-abcd', 'task.awaiting_input', JSON.stringify({ decision_type: 'browser_publish', question: '即将代你发布/提交（只确认这一次）', options: ['允许这次发布', '拒绝'], asked_at: '2026-11-27T03:19:39.405Z' }), '2026-11-27T03:19:39.408Z');
    insEv.run('task1234-abcd', 'task.answer_recorded', JSON.stringify({ decision: 'resume', value: '拒绝', source: 'gui', asked_at: '2026-11-27T03:19:39.405Z' }), '2026-11-27T03:19:55.765Z');
    const pairs = collectPauseAnswerEvidence(db as never, 'task1234-abcd');
    eq(pairs.length, 1, 'G1 暂停/答复配对 1 对');
    eq(pairs[0]?.answer?.value, '拒绝', 'G2 答复值=拒绝');
    db.prepare("INSERT INTO wa_audit_events (id, actor_ref, action, target_id, detail_json) VALUES ('a1', 'task1234-abcd', 'browser.publish_request', 'https://web.okjike.com/', '{\"selector\":\"text=发送\",\"element_text\":\"发送\"}')").run();
    const audits = collectAuditEvidence(db as never, 'task1234-abcd');
    eq(audits.length, 1, 'G3 审计行 1 条');
    const rendered = renderEvidence({ convs: [], deliverables: [], docFiles: [], validations: '', runtimeEvidence: [], pauseAnswers: pairs, auditLines: audits } as never, () => null);
    ok(rendered.includes('[暂停与用户答复]') && rendered.includes('拒绝'), 'G4 证据串含暂停/拒绝');
    ok(rendered.includes('[本任务审计]') && rendered.includes('browser.publish_request'), 'G5 证据串含审计');
    const empty = renderEvidence({ convs: [], deliverables: [], docFiles: [], validations: '', runtimeEvidence: [] } as never, () => null);
    ok(!empty.includes('[暂停与用户答复]') && !empty.includes('[本任务审计]'), 'G6 无记录则两段逐字不加');
    const accSrc = readLines(path.join(DESKTOP_SRC, 'core/exec-acceptance.ts')).join('\n');
    ok(accSrc.includes('[暂停与用户答复]') && accSrc.includes('[本任务审计]'), 'G7 判卷提示词引用两段');
    db.close();
  }

  // ── G2 B10：验证类任务不被「无产出」压降 ─────────────────────────────
  console.log('\n【G2】B10 验证类豁免');
  {
    const db = newDb();
    const put = (id: string, ctx: unknown) =>
      db.prepare('INSERT INTO wa_tasks (id, project_id, context_json) VALUES (?, ?, ?)').run(id, 'p1', JSON.stringify(ctx));
    const accFull = { acceptance_check: { checked_at: 'x', verified: true, criteria_total: 5, passed_total: 5, failed: [] } };
    const accHalf = { acceptance_check: { checked_at: 'x', verified: true, criteria_total: 5, passed_total: 4, failed: [] } };
    put('t-verify', accFull);
    put('t-open', accFull);
    put('t-half', accHalf);
    put('t-noacc', {});
    const insA = db.prepare('INSERT INTO wa_audit_events (id, actor_ref, action, target_id, detail_json) VALUES (?, ?, ?, ?, ?)');
    insA.run('v1', 't-verify', 'browser.act', 'u', '{}');
    insA.run('o1', 't-open', 'browser.open', 'u', '{}');
    insA.run('h1', 't-half', 'browser.act', 'u', '{}');
    insA.run('n1', 't-noacc', 'browser.act', 'u', '{}');
    ok(acceptanceBackedVerificationEvidence(db as never, 't-verify'), 'G2-1 验收 5/5 + browser.act ⇒ 真');
    ok(!acceptanceBackedVerificationEvidence(db as never, 't-open'), 'G2-2 只有 browser.open ⇒ 假');
    ok(!acceptanceBackedVerificationEvidence(db as never, 't-half'), 'G2-3 验收 4/5 ⇒ 假');
    ok(!acceptanceBackedVerificationEvidence(db as never, 't-noacc'), 'G2-4 无验收 ⇒ 假');
    const capOf = (id: string): number =>
      completionCapFloors(db as never, {
        taskId: id,
        workingDir: tmp,
        archetype: 'research',
        hasDeliverables: false,
        runArtifacts: { mutations: 0, newDeliverables: 0 },
      }).cap;
    eq(capOf('t-verify'), 95, 'G2-5 验证类 cap=95（三处无产出压降都豁免）');
    eq(capOf('t-open'), 45, 'G2-6 只开个页仍 cap=45');
    eq(capOf('t-half'), 45, 'G2-7 验收未全过仍 cap=45');
    db.close();
    const exe = readLines(path.join(DESKTOP_SRC, 'core/agent-executor.ts')).join('\n');
    const hits = exe.match(/acceptanceBackedVerificationEvidence\(db, taskId\)/g) ?? [];
    ok(hits.length >= 4, 'G2-8 三处封顶 + 无产出闸同尺（≥4 处接线）', String(hits.length));
  }

  // ── F 钉 ──────────────────────────────────────────────────────────────
  console.log('\n【F】在册与 build pins');
  {
    ok(fs.existsSync(path.join(root, 'plans/improve', `${ROUND}.md`)), 'F1 本轮方案在册');
    checkBuildPins(ok);
  }

  wss.close();
  httpServer.close();
  fs.rmSync(tmp, { recursive: true, force: true });
  console.log(`\n[${SELF}] ${pass} passed, ${fail} failed`);
  if (fail > 0) process.exit(1);
}

void main().catch((e) => {
  console.error(`\n[${SELF}] 运行失败：${(e as Error).stack ?? (e as Error).message}`);
  process.exit(1);
});
