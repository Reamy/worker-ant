/**
 * zx_20261207_3 S3：无头 Chrome（--headless=new）+ CDP 量 FirstScreenBar fixture 的实际几何。
 * 不打开可见窗口、不连真库；输出 `GEOM {...}`（height / badgeCount / viewport）。
 */
import { spawn } from 'node:child_process';
import { setTimeout as sleep } from 'node:timers/promises';
import fs from 'node:fs';

const CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const FIXTURE = process.argv[2] || '/tmp/first-screen-fixture.html';
const PORT = 9223;
const USER_DATA = `/tmp/wa-geom-${process.pid}`;
const url = `file://${FIXTURE}`;

const chrome = spawn(CHROME, [
  '--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check',
  '--window-size=1440,900', `--remote-debugging-port=${PORT}`, `--user-data-dir=${USER_DATA}`,
  'about:blank',
], { stdio: 'ignore' });

let target = null;
for (let i = 0; i < 60 && !target; i++) {
  try {
    const r = await fetch(`http://127.0.0.1:${PORT}/json/new?${encodeURIComponent(url)}`, { method: 'PUT' });
    if (r.ok) target = await r.json();
  } catch { /* 未就绪 */ }
  if (!target) await sleep(250);
}
if (!target) { chrome.kill('SIGTERM'); throw new Error('headless Chrome 未就绪'); }

const ws = new WebSocket(target.webSocketDebuggerUrl);
await new Promise((resolve, reject) => {
  ws.addEventListener('open', resolve, { once: true });
  ws.addEventListener('error', reject, { once: true });
});
let seq = 0;
const pending = new Map();
ws.addEventListener('message', (e) => {
  const m = JSON.parse(e.data);
  if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); }
});
const send = (method, params = {}) => new Promise((resolve) => {
  const id = ++seq; pending.set(id, resolve); ws.send(JSON.stringify({ id, method, params }));
});

await send('Page.enable');
// S1 判据的视口是 1440×900：固定设备度量，避免无头窗口 chrome 吃掉高度（innerHeight 813）。
await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
await send('Page.navigate', { url });
await sleep(1200);
const r = await send('Runtime.evaluate', {
  expression: `JSON.stringify({height: document.querySelector('[data-first-screen]')?.getBoundingClientRect().height ?? null, badgeCount: document.querySelectorAll('[data-first-screen-badge]').length, viewport: [innerWidth, innerHeight]})`,
  returnByValue: true,
});
console.log('GEOM ' + (r.result?.result?.value ?? JSON.stringify(r)));
ws.close();
chrome.kill('SIGTERM');
await sleep(300);
try { fs.rmSync(USER_DATA, { recursive: true, force: true }); } catch { /* ignore */ }
