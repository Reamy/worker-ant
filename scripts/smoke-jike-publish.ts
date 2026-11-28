/**
 * 即刻网页端「浏览器代发」首验 / 回归脚本（**需人工登录，不在 rr 里跑**）。
 *
 * 前置：Chrome 以独立 profile + CDP 9222 起好，并已手动登录即刻。
 * 文本：`data/jike-post.txt`（缺省由 `launch-post.md` §2B.1 抽取）。
 *
 * 用法：
 *   tsx scripts/smoke-jike-publish.ts            # 打开弹层 + 填写 + 读回核对（不发送）
 *   tsx scripts/smoke-jike-publish.ts --apply    # 逐字核对后点「发送」，再刷新验证
 *   tsx scripts/smoke-jike-publish.ts --verify   # 只刷新个人主页，确认正文在最新动态
 *
 * 安全：`--apply` 前必须「编辑器文本（空白归一）== 源文件」；不一致直接拒发。
 */
import fs from 'node:fs';
import path from 'node:path';
import { CdpSession, cdpTargets, clickAt, fillSelector, readElementText } from '../apps/worker-ant-desktop/src/main/core/browser/cdp.js';

const PORT = 9222;
const PROFILE_URL = 'https://web.okjike.com/u/9CBD6178-3A27-4188-884F-89764E077349';
const EDITOR = 'div[role="textbox"][contenteditable="true"]';
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const norm = (s: string) => s.replace(/\s+/g, ' ').trim();

/** 正文：优先 `data/jike-post.txt`；没有则从 `launch-post.md` §2B.1 代码块现抽（保证逐字、可复现）。 */
function readPostText(): string {
  const p = path.join(__dirname, '..', 'data/jike-post.txt');
  if (fs.existsSync(p)) return fs.readFileSync(p, 'utf-8').trim();
  const md = fs.readFileSync(path.join(__dirname, '..', 'business-plan/materials/launch-post.md'), 'utf-8');
  const sec = md.split('### 2B.1')[1]?.split('### 2B.2')[0] ?? '';
  const m = sec.match(/```\n([\s\S]*?)\n```/);
  if (!m) throw new Error('找不到 §2B.1 代码块');
  return m[1]!.trim();
}

async function connect(): Promise<CdpSession> {
  const targets = await cdpTargets(PORT);
  const t = targets.find((x) => x.url.includes('okjike')) ?? targets[0];
  if (!t) throw new Error('没有页面标签页；请先起代发浏览器并登录即刻');
  return await CdpSession.connect(t.webSocketDebuggerUrl!);
}

async function evalValue<T>(s: CdpSession, expression: string): Promise<T | null> {
  const r = await s.send<{ result?: { value?: T } }>('Runtime.evaluate', { expression, returnByValue: true });
  return r.result?.value ?? null;
}

/** 若发布弹层未打开，点一次侧栏「创建动态」。 */
async function ensureComposer(s: CdpSession): Promise<void> {
  const has = await evalValue<number>(s, `document.querySelectorAll('${EDITOR}').length`);
  if (has && has > 0) return;
  const rect = await evalValue<{ x: number; y: number } | null>(
    s,
    `(() => {
      const list = [...document.querySelectorAll('button')].filter((b) => ((b.innerText || '') + ' ' + (b.getAttribute('aria-label') || '')).includes('创建动态'));
      const vis = list.filter((b) => { const r = b.getBoundingClientRect(); return r.width > 0 && r.height > 0; });
      const b = vis[vis.length - 1];
      if (!b) return null;
      const r = b.getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    })()`,
  );
  if (!rect) throw new Error('找不到可见的「创建动态」按钮（是否已登录？）');
  await clickAt(s, rect.x, rect.y);
  await sleep(900);
}

async function fillAndCheck(s: CdpSession, text: string): Promise<{ ok: boolean; actualHead: string }> {
  const res = await fillSelector(s, EDITOR, text);
  const read = await readElementText(s, EDITOR);
  const actual = norm(read.text);
  const expected = norm(text);
  return { ok: actual === expected, actualHead: actual.slice(0, 80) };
}

async function clickSend(s: CdpSession): Promise<void> {
  const rect = await evalValue<{ x: number; y: number } | null>(
    s,
    `(() => {
      const list = [...document.querySelectorAll('button')].filter((b) => (b.innerText || '').trim() === '发送' && !b.disabled);
      const vis = list.filter((b) => { const r = b.getBoundingClientRect(); return r.width > 0 && r.height > 0; });
      const b = vis[vis.length - 1];
      if (!b) return null;
      const r = b.getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    })()`,
  );
  if (!rect) throw new Error('找不到可用的「发送」按钮（内容为空或弹层未打开）');
  await clickAt(s, rect.x, rect.y);
  await sleep(2500);
}

async function verifyPublished(s: CdpSession, text: string): Promise<{ found: boolean; url: string; around: string }> {
  await s.send('Page.navigate', { url: PROFILE_URL });
  await sleep(3500);
  const head = norm(text).slice(0, 18);
  const r = await evalValue<{ url: string; found: boolean; around: string }>(
    s,
    `(() => {
      const text = document.body ? document.body.innerText : '';
      const idx = text.indexOf(${JSON.stringify(head)});
      return { url: location.href, found: idx >= 0, around: idx >= 0 ? text.slice(Math.max(0, idx - 30), idx + 120) : '' };
    })()`,
  );
  return r ?? { found: false, url: '', around: '' };
}

async function main(): Promise<void> {
  const argv = process.argv.slice(2);
  const apply = argv.includes('--apply');
  const verifyOnly = argv.includes('--verify');
  const text = readPostText();
  const s = await connect();
  try {
    if (verifyOnly) {
      const v = await verifyPublished(s, text);
      console.log(JSON.stringify(v, null, 2));
      if (!v.found) process.exit(1);
      return;
    }
    await ensureComposer(s);
    const check = await fillAndCheck(s, text);
    console.log(JSON.stringify({ phase: 'filled', ...check }, null, 2));
    if (!check.ok) throw new Error('填写后读回与源文件不一致，拒绝发送');
    if (!apply) {
      console.log('\n（未发送。确认无误后加 `--apply`；届时会再逐字核对一次。）');
      return;
    }
    const recheck = await readElementText(s, EDITOR);
    if (norm(recheck.text) !== norm(text)) throw new Error('点击前复核不一致，拒绝发送');
    await clickSend(s);
    const after = await evalValue<{ dialogCount: number; editables: number }>(
      s,
      `(() => ({ dialogCount: document.querySelectorAll('[role="dialog"]').length, editables: document.querySelectorAll('${EDITOR}').length }))()`,
    );
    const v = await verifyPublished(s, text);
    console.log(JSON.stringify({ phase: 'applied', after, verify: v, at: new Date().toISOString() }, null, 2));
    if (!v.found) process.exit(1);
  } finally {
    s.close();
  }
}

void main().catch((e) => { console.error((e as Error).stack ?? (e as Error).message); process.exit(1); });
