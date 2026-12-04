#!/usr/bin/env node
/**
 * zx_20261204_11 GUI 目视脚本（CDP，只读 + 必要的表单输入，不点提交）。
 *
 * 前置：
 *   1) `WA_DATA_DIR=/tmp/wa-gui-20261204_11`（副本，pending 已 paused、项目 cron 已清空）
 *   2) `WA_ANS_AUTOSTART=0 ./node_modules/.bin/electron . --dev --remote-debugging-port=9222`
 *
 * 本脚本只连 127.0.0.1:9222，读 DOM、填输入看预检、截图落 /tmp/wa-gui/；**不点「下达」/「清理」**。
 *
 * 本轮（zx_20261204_11）为了让空数据副本能看见两处新界面，另在该副本里注入：
 *   · 1 条 `wa_context_payloads`（容量卡有「句柄 1 条」、清理按钮可用）；
 *   · 任务 `TASK_WITH_COMPRESS` 的 `context_json.context_compress`（详情页有压缩账一行）。
 * 两者都只落在 `/tmp` 副本，**不动 `data/`**。
 */
import fs from 'node:fs';

const OUT = '/tmp/wa-gui';
fs.mkdirSync(OUT, { recursive: true });
const TASK_WITH_COMPRESS = process.argv[2] || 'f61a92c3-5972-42ed-b9ca-f960756d1194';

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
async function nav(hash, wait = 1800) {
  await evalJs(`location.hash = ${JSON.stringify(hash)}; true`);
  await sleep(wait);
}
async function shot(name) {
  const r = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
  fs.writeFileSync(`${OUT}/${name}.png`, Buffer.from(r.data, 'base64'));
}

await send('Page.enable');
await send('Runtime.enable');
await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 1000, deviceScaleFactor: 1, mobile: false });
await send('Page.reload', { ignoreCache: true });
await sleep(2800);

const out = {};
out.initial = await evalJs(`({ hash: location.hash, text: document.body.innerText.slice(0, 300) })`);

// ── 1) Dashboard：一句话下达 + 三行预检（缺省口径）──────────────────
await nav('#/');
out.composer = await evalJs(`(() => {
  const h = [...document.querySelectorAll('h3')].find((x) => x.textContent.includes('一句话下达'));
  const card = h ? h.closest('div.rounded-card') : null;
  const rows = card ? [...card.querySelectorAll('li')].map((li) => li.innerText.trim()) : [];
  const btn = card ? [...card.querySelectorAll('button')].find((b) => b.textContent.includes('下达并预检')) : null;
  return { found: !!card, rows, disabled: btn ? btn.disabled : null, text: card ? card.innerText.slice(0, 600) : '' };
})()`);

// 填标题 + 一条判据（React 受控输入：用原生 setter + input 事件），再看三行与按钮
out.composerFilled = await evalJs(`(() => {
  const h = [...document.querySelectorAll('h3')].find((x) => x.textContent.includes('一句话下达'));
  const card = h ? h.closest('div.rounded-card') : null;
  if (!card) return { found: false };
  const setVal = (el, v) => {
    const desc = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(desc, 'value').set.call(el, v);
    el.dispatchEvent(new Event('input', { bubbles: true }));
  };
  const title = card.querySelector('input[aria-label="任务标题"]');
  const crit = card.querySelector('textarea[aria-label="验收判据"]');
  if (title) setVal(title, 'GUI 目视：验证首启放行');
  if (crit) setVal(crit, '1. 三行预检全绿');
  const rows = [...card.querySelectorAll('li')].map((li) => li.innerText.trim());
  const btn = [...card.querySelectorAll('button')].find((b) => b.textContent.includes('下达并预检'));
  return { rows, disabled: btn ? btn.disabled : null, text: card.innerText.slice(0, 600) };
})()`);
await shot('11-dashboard-composer');

// ── 2) Dashboard 架构诊断：自产提案三段 + 回归门提示 ────────────────
out.proposals = await evalJs(`(async () => {
  const tabBtn = [...document.querySelectorAll('button')].find((b) => b.textContent.trim() === '架构诊断');
  if (tabBtn) tabBtn.click();
  await new Promise((r) => setTimeout(r, 2200));
  const h = [...document.querySelectorAll('h3')].find((x) => x.textContent.includes('自产提案'));
  const sec = h ? h.closest('section') || h.parentElement.parentElement : null;
  if (!sec) return { found: false };
  const details = [...sec.querySelectorAll('details')].filter((d) => d.querySelector('summary')?.innerText.includes('三段'));
  details.forEach((d) => { d.open = true; });
  sec.scrollIntoView({ block: 'start' });
  return {
    found: true,
    count: details.length,
    withGateCmd: details.filter((d) => d.innerText.includes('回归门 scripts/')).length,
    hasGateHint: details.some((d) => d.innerText.includes('回归门未跑')),
    hintSamples: details.map((d) => d.innerText.split('\\n').find((l) => l.includes('回归门未跑')) || '').filter(Boolean).slice(0, 2),
  };
})()`);
await shot('11-dashboard-proposals');

// ── 3) Settings：压缩三态卡 + 容量卡（含清理按钮）────────────────────
await nav('#/settings', 2400);
out.settings = await evalJs(`(() => {
  const findCard = (t) => {
    const h = [...document.querySelectorAll('h3')].find((x) => x.textContent.includes(t));
    return h ? h.parentElement : null;
  };
  const cap = findCard('原文副本留存');
  const comp = findCard('上下文确定性压缩');
  if (cap) cap.scrollIntoView({ block: 'center' });
  const btn = cap ? [...cap.querySelectorAll('button')].find((b) => b.textContent.includes('清理原文副本')) : null;
  return {
    cap: !!cap, capText: cap ? cap.innerText.slice(0, 500) : '',
    clearDisabled: btn ? btn.disabled : null,
    comp: !!comp, compText: comp ? comp.innerText.slice(0, 500) : '',
  };
})()`);
await shot('11-settings-cards');

// ── 4) Task detail：压缩账一行（展开「上下文与成本」）────────────────
await nav(`#/tasks/${TASK_WITH_COMPRESS}`, 2800);
out.taskCompress = await evalJs(`(() => {
  const btn = [...document.querySelectorAll('button')].find((b) => b.textContent.includes('上下文与成本'));
  if (btn) btn.click();
  const body = document.body.innerText;
  const line = body.split('\\n').find((l) => l.includes('确定性压缩')) || '';
  return { found: !!btn, line, hasLedger: body.includes('上下文与成本') };
})()`);
await sleep(400);
out.taskCompressAfter = await evalJs(`(() => {
  const line = [...document.querySelectorAll('div,span,p')].find((e) => e.innerText && e.innerText.includes('确定性压缩：'));
  if (line) line.scrollIntoView({ block: 'center', behavior: 'instant' });
  const body = document.body.innerText;
  return body.split('\\n').filter((l) => l.includes('确定性压缩') || l.includes('压缩层')).slice(0, 5);
})()`);
await sleep(700);
await shot('11-task-compress');

// ── 5) 侧栏两态（收起再展开，读 aria-expanded 与条目数）────────────
out.sidebar = await evalJs(`(() => {
  const btn = [...document.querySelectorAll('button')].find((b) => (b.getAttribute('aria-label') || '').includes('导航'));
  const nav = document.getElementById('app-sidebar-nav');
  const links = nav ? nav.querySelectorAll('a').length : 0;
  const before = btn ? btn.getAttribute('aria-expanded') : null;
  if (btn) btn.click();
  return { hasBtn: !!btn, ariaBefore: before, links };
})()`);
await sleep(300);
out.sidebarAfter = await evalJs(`(() => {
  const btn = [...document.querySelectorAll('button')].find((b) => (b.getAttribute('aria-label') || '').includes('导航'));
  const nav = document.getElementById('app-sidebar-nav');
  return { ariaAfter: btn ? btn.getAttribute('aria-expanded') : null, links: nav ? nav.querySelectorAll('a').length : 0, label: btn ? btn.getAttribute('aria-label') : null };
})()`);
// 还原为展开
await evalJs(`(() => { const btn = [...document.querySelectorAll('button')].find((b) => (b.getAttribute('aria-label') || '').includes('导航')); if (btn && btn.getAttribute('aria-expanded') === 'false') btn.click(); return true; })()`);

console.log(JSON.stringify(out, null, 2));
console.log(`\n截图目录：${OUT}`);
ws.close();
