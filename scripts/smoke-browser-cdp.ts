/**
 * zx_20261127_1「代」真机冒烟：用**真 Chrome（headless）+ 真 CDP**跑一遍
 * fill（普通 input + 富文本 contenteditable）/ click / 读回 / 截图。
 *
 * 不碰任何真实站点、不登录、不用用户 profile：页面由本地 HTTP 服务现给，Chrome 用临时 profile。
 * 目的：验证 `core/browser/cdp.ts` 的指令形状在真浏览器上成立（假 CDP 只证协议形状）。
 *
 * 用法：apps/worker-ant-desktop/node_modules/.bin/tsx scripts/smoke-browser-cdp.ts
 */
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import {
  CdpSession,
  cdpNewTarget,
  cdpVersion,
  capturePng,
  clickSelector,
  fillSelector,
  pageInfo,
  pressKey,
  readElementText,
} from '../apps/worker-ant-desktop/src/main/core/browser/cdp.js';

let pass = 0;
let fail = 0;
function ok(cond: boolean, label: string, detail?: string): void {
  if (cond) { pass++; console.log(`  ok ${label}${detail ? ` — ${detail}` : ''}`); }
  else { fail++; console.error(`  FAIL ${label}${detail ? ` — ${detail}` : ''}`); }
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function findChrome(): string | null {
  const env = String(process.env.WA_BROWSER_BIN ?? '').trim();
  const candidates = env ? [env] : [
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Chromium.app/Contents/MacOS/Chromium',
    '/usr/bin/google-chrome',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
  ];
  for (const p of candidates) if (fs.existsSync(p)) return p;
  return null;
}

async function freePort(): Promise<number> {
  const srv = net.createServer();
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
  const port = (srv.address() as { port: number }).port;
  await new Promise<void>((r) => srv.close(() => r()));
  return port;
}

const HTML = `<!doctype html><html><head><meta charset="utf-8"><title>smoke</title></head><body>
<h1>smoke</h1>
<input id="title" type="text" placeholder="title">
<div id="editor" contenteditable="true" role="textbox" style="border:1px solid #ccc;min-height:60px;padding:6px"></div>
<button id="publish" onclick="document.getElementById('out').textContent='published:'+document.getElementById('editor').innerText">发布</button>
<div id="out"></div>
</body></html>`;

async function main(): Promise<void> {
  const chrome = findChrome();
  if (!chrome) {
    console.error('未找到 Chrome/Chromium；可用 WA_BROWSER_BIN 指定');
    process.exit(2);
  }
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'wa-smoke-cdp-'));
  const profile = path.join(tmp, 'profile');
  fs.mkdirSync(profile, { recursive: true });

  const pageServer = http.createServer((_req, res) => {
    res.setHeader('content-type', 'text/html; charset=utf-8');
    res.end(HTML);
  });
  await new Promise<void>((r) => pageServer.listen(0, '127.0.0.1', r));
  const pagePort = (pageServer.address() as { port: number }).port;
  const pageUrl = `http://127.0.0.1:${pagePort}/`;

  const cdpPort = await freePort();
  const child = spawn(
    chrome,
    [
      '--headless=new',
      `--remote-debugging-port=${cdpPort}`,
      '--remote-debugging-address=127.0.0.1',
      `--user-data-dir=${profile}`,
      '--no-first-run',
      '--no-default-browser-check',
      'about:blank',
    ],
    { detached: true, stdio: 'ignore' },
  );
  child.unref();

  let session: CdpSession | null = null;
  try {
    let version: { Browser?: string } | null = null;
    const started = Date.now();
    while (Date.now() - started < 12000) {
      try { version = await cdpVersion(cdpPort); break; } catch { await sleep(250); }
    }
    ok(!!version, 'S1 真 Chrome CDP 就绪', version?.Browser ?? '');
    if (!version) throw new Error('CDP 未就绪');

    const target = await cdpNewTarget(cdpPort, pageUrl);
    session = await CdpSession.connect(target.webSocketDebuggerUrl!);
    await sleep(300);
    const info = await pageInfo(session);
    ok(info.url.startsWith(pageUrl), 'S2 页面已打开', info.url);

    const title = await fillSelector(session, '#title', '标题ABC');
    ok(title.ok && title.mode === 'value', 'S3 普通 input 填写成功', JSON.stringify(title));
    const titleRead = await readElementText(session, '#title');
    ok(titleRead.text.includes('标题ABC'), 'S4 input 读回一致', titleRead.text);

    const rich = await fillSelector(session, '#editor', 'hello 世界\n第二行');
    ok(rich.ok && rich.mode === 'contenteditable', 'S5 富文本填写成功', JSON.stringify(rich));
    const richRead = await readElementText(session, '#editor');
    ok(richRead.text.includes('hello 世界'), 'S6 contenteditable 读回一致', richRead.text.slice(0, 40));

    const clicked = await clickSelector(session, '#publish');
    ok(!!clicked.text, 'S7 点击发布按钮（真鼠标事件）', clicked.text);
    await sleep(250);
    const out = await readElementText(session, '#out');
    ok(out.text.includes('published:hello 世界'), 'S8 点击回调真的执行了', out.text.slice(0, 60));

    await pressKey(session, 'Tab');
    ok(true, 'S9 按键 Tab 未抛错');

    const png = await capturePng(session);
    ok(png.length > 1000 && png[0] === 0x89 && png[1] === 0x50, 'S10 截图是真 PNG', `${png.length} bytes`);
  } finally {
    session?.close();
    try { process.kill(-child.pid!, 'SIGKILL'); } catch { /* 已退出 */ }
    pageServer.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  }

  console.log(`\n[smoke-browser-cdp] ${pass} passed, ${fail} failed`);
  if (fail > 0) process.exit(1);
}

main().catch((e) => {
  console.error(`\n[smoke-browser-cdp] 运行失败：${(e as Error).stack ?? (e as Error).message}`);
  process.exit(1);
});
