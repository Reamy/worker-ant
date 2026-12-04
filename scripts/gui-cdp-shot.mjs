#!/usr/bin/env node
/**
 * GUI 目视的可复跑脚本（zx_20261202_5）：CDP 连 dev 桌面，逐路由截图 + 读渲染层结构线计数。
 *
 * 前置（唯一正确顺序，见 auto-memory `project_worker_ant_gui_check_via_cdp`）：
 *   1) 旧 Electron 必须死透（单实例锁）：`pkill -9 -f "Electron.app/Contents/MacOS/Electron"` 后等 3–4s；
 *   2) `pnpm --filter @worker-ant/desktop-renderer build`；
 *   3) `cd apps/worker-ant-desktop && pnpm rebuild:native && pnpm exec tsup`；
 *   4) `bash ../../scripts/resign-native-macos.sh --probe`；
 *   5) 后台起：`./node_modules/.bin/electron . --dev --remote-debugging-port=9222`。
 *
 * 本脚本只连 `127.0.0.1:9222`，不改数据；截图落 `/tmp/wa-gui/`。
 * 用法：node scripts/gui-cdp-shot.mjs [taskId]
 */
import fs from 'node:fs';
import path from 'node:path';

const OUT = '/tmp/wa-gui';
fs.mkdirSync(OUT, { recursive: true });

const taskId = process.argv[2] || '25ba26a8-eadb-4eae-83eb-19e177da7b2c';
const routes = [
  ['dashboard', '#/'],
  ['task-detail', `#/tasks/${taskId}`],
  ['peers', '#/peers'],
  ['deliverables', '#/deliverables'],
  ['inbox', '#/inbox'],
];

async function fetchJson(u) {
  const r = await fetch(u);
  if (!r.ok) throw new Error(`HTTP ${r.status} ${u}`);
  return r.json();
}

const pages = await fetchJson('http://127.0.0.1:9222/json');
const page = pages.find((p) => p.type === 'page' && p.webSocketDebuggerUrl);
if (!page) throw new Error('没有可用的 page target（桌面是否带 --remote-debugging-port=9222？）');

const ws = new WebSocket(page.webSocketDebuggerUrl);
await new Promise((res, rej) => { ws.onopen = res; ws.onerror = (e) => rej(new Error(String(e?.message ?? e))); });

let seq = 0;
const pending = new Map();
ws.onmessage = (ev) => {
  const m = JSON.parse(ev.data);
  if (m.id && pending.has(m.id)) {
    const { res, rej } = pending.get(m.id);
    pending.delete(m.id);
    m.error ? rej(new Error(JSON.stringify(m.error))) : res(m.result);
  }
};
function send(method, params = {}) {
  const id = ++seq;
  ws.send(JSON.stringify({ id, method, params }));
  return new Promise((res, rej) => pending.set(id, { res, rej }));
}
async function evalJs(expr) {
  const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true });
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.text || 'evaluate 异常');
  return r.result?.value;
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

await send('Page.enable');
await send('Runtime.enable');
await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
// 每次取图前强制重载，确保拿到最新 renderer/dist（dev 桌面不会自动换包）。
await send('Page.reload', { ignoreCache: true });
await sleep(2500);

const summary = [];
for (const [name, hash] of routes) {
  await evalJs(`location.hash = ${JSON.stringify(hash)}; true`);
  await sleep(1800);
  const info = await evalJs(`(() => {
    const flat = !!document.querySelector('.wa-flat-lines');
    const root = document.querySelector('.wa-flat-lines');
    const tags = root ? [...root.querySelectorAll('div,section,article,li,details,table,thead,tbody,tr,td,th')] : [];
    const visible = (el) => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0; };
    const sem = (el) => /border-(warn|bad|ok|accent|cinnabar)|border-[lrtb]-accent/.test(String(el.className || ''));
    const control = (el) => !!el.closest('input,button,select,textarea');
    const neutral = tags.filter((el) => visible(el) && !sem(el) && !control(el) && ['Top','Right','Bottom','Left'].some((s) => parseFloat(getComputedStyle(el)['border' + s + 'Width']) > 0));
    return {
      hash: location.hash,
      title: document.title,
      bodyText: (document.body.innerText || '').slice(0, 120),
      flatLines: flat,
      neutralStructuralBorders: neutral.length,
      login: /登录|Sign in/i.test((document.body.innerText || '').slice(0, 200)),
    };
  })()`);
  const shot = await send('Page.captureScreenshot', { format: 'png', fromSurface: true });
  const file = path.join(OUT, `${name}.png`);
  fs.writeFileSync(file, Buffer.from(shot.data, 'base64'));
  summary.push({ name, file, ...info });
}

console.log(JSON.stringify(summary, null, 2));
ws.close();
