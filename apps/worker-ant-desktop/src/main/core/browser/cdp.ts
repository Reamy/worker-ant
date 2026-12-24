/**
 * zx_20261127_1「代」：**最小 CDP 客户端**（Chrome DevTools Protocol over localhost）。
 *
 * 只为「浏览器代发」用到的几件事：列标签页 / 开页 / 读正文 / 点 / 填 / 按键 / 截图。
 * 不引 Playwright/Puppeteer；Electron 自带 Node 20.18 **无全局 WebSocket**（实测 `undefined`），
 * 故用纯 JS 的 `ws`（已在 pnpm store，tsup external）。
 *
 * 安全边界（与 `policy.ts` 同一条线）：
 *   · 只连 `http://127.0.0.1:<port>`——调用方传端口，不传任意 host；
 *   · 不读 Cookie / localStorage / 密码；`Runtime.evaluate` 只由本模块**固定脚本**发起，
 *     不接受模型传入的任意表达式（工具层只传 selector/text/key）。
 */
import WebSocket from 'ws';
import { fillModeFor, type FillMode } from './policy.js';

export interface CdpTarget {
  id: string;
  type: string;
  title: string;
  url: string;
  webSocketDebuggerUrl?: string;
}

export interface CdpVersion {
  Browser?: string;
  webSocketDebuggerUrl?: string;
}

const HTTP_TIMEOUT_MS = 3000;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function fetchJson(url: string, init?: RequestInit, timeoutMs = HTTP_TIMEOUT_MS): Promise<unknown> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(url, { ...(init ?? {}), signal: ctrl.signal });
    if (!res.ok) throw new Error(`HTTP ${res.status} ${res.statusText}`);
    return await res.json();
  } finally {
    clearTimeout(timer);
  }
}

/** `GET /json/version`——连接是否可用 + 是否真是 Chrome。 */
export async function cdpVersion(port: number): Promise<CdpVersion> {
  const json = (await fetchJson(`http://127.0.0.1:${port}/json/version`)) as CdpVersion;
  if (!json || typeof json !== 'object') throw new Error('CDP /json/version 返回形状异常');
  return json;
}

/** `GET /json/list`——只取 `type === 'page'` 的标签页。 */
export async function cdpTargets(port: number): Promise<CdpTarget[]> {
  const json = await fetchJson(`http://127.0.0.1:${port}/json/list`);
  if (!Array.isArray(json)) return [];
  return json
    .filter((r) => r && typeof r === 'object' && (r as { type?: unknown }).type === 'page')
    .map((r) => {
      const o = r as Record<string, unknown>;
      return {
        id: String(o.id ?? ''),
        type: 'page',
        title: String(o.title ?? ''),
        url: String(o.url ?? ''),
        ...(typeof o.webSocketDebuggerUrl === 'string' ? { webSocketDebuggerUrl: o.webSocketDebuggerUrl } : {}),
      };
    })
    .filter((t) => t.id && t.webSocketDebuggerUrl);
}

/** `PUT /json/new?<url>`——没有可用标签页时开一个。 */
export async function cdpNewTarget(port: number, url: string): Promise<CdpTarget> {
  const json = (await fetchJson(`http://127.0.0.1:${port}/json/new?${encodeURIComponent(url)}`, { method: 'PUT' })) as Record<string, unknown>;
  const ws = typeof json?.webSocketDebuggerUrl === 'string' ? json.webSocketDebuggerUrl : '';
  if (!ws) throw new Error('CDP /json/new 未返回 webSocketDebuggerUrl');
  return {
    id: String(json.id ?? ''),
    type: 'page',
    title: String(json.title ?? ''),
    url: String(json.url ?? url),
    webSocketDebuggerUrl: ws,
  };
}

interface Pending {
  resolve: (v: unknown) => void;
  reject: (e: Error) => void;
  timer: NodeJS.Timeout;
}

/** 一条到某个标签页的 CDP 会话（请求/响应按 id 配对；事件忽略）。 */
export class CdpSession {
  private readonly ws: WebSocket;
  private seq = 0;
  private readonly pending = new Map<number, Pending>();
  private closed = false;

  private constructor(ws: WebSocket) {
    this.ws = ws;
    ws.on('message', (raw) => {
      let msg: { id?: unknown; result?: unknown; error?: { message?: unknown } };
      try {
        msg = JSON.parse(String(raw)) as typeof msg;
      } catch {
        return;
      }
      if (typeof msg.id !== 'number') return; // 事件帧不关心
      const p = this.pending.get(msg.id);
      if (!p) return;
      this.pending.delete(msg.id);
      clearTimeout(p.timer);
      if (msg.error) p.reject(new Error(String(msg.error.message ?? 'CDP 调用失败')));
      else p.resolve(msg.result ?? {});
    });
    ws.on('close', () => this.failAll(new Error('CDP 连接已关闭')));
    ws.on('error', (err) => this.failAll(err instanceof Error ? err : new Error(String(err))));
  }

  static async connect(wsUrl: string, timeoutMs = 5000): Promise<CdpSession> {
    const ws = new WebSocket(wsUrl, { handshakeTimeout: timeoutMs });
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        try {
          ws.terminate();
        } catch {
          /* 已断开 */
        }
        reject(new Error('CDP 连接超时'));
      }, timeoutMs);
      ws.once('open', () => {
        clearTimeout(timer);
        resolve();
      });
      ws.once('error', (err) => {
        clearTimeout(timer);
        reject(err instanceof Error ? err : new Error(String(err)));
      });
    });
    return new CdpSession(ws);
  }

  send<T = unknown>(method: string, params: Record<string, unknown> = {}, timeoutMs = 15000): Promise<T> {
    if (this.closed) return Promise.reject(new Error('CDP 连接已关闭'));
    const id = ++this.seq;
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`CDP 超时：${method}`));
      }, timeoutMs);
      this.pending.set(id, { resolve: resolve as (v: unknown) => void, reject, timer });
      try {
        this.ws.send(JSON.stringify({ id, method, params }));
      } catch (err) {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(err instanceof Error ? err : new Error(String(err)));
      }
    });
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    try {
      this.ws.close();
    } catch {
      /* 已断开 */
    }
  }

  private failAll(err: Error): void {
    if (this.closed) return;
    this.closed = true;
    for (const [id, p] of this.pending) {
      clearTimeout(p.timer);
      p.reject(err);
      this.pending.delete(id);
    }
  }
}

interface EvalResult<T> {
  result?: { value?: T };
  exceptionDetails?: { text?: string; exception?: { description?: string } };
}

/**
 * 固定脚本求值。**不接受模型传入的任意表达式**——本模块只导出下面几个具名助手。
 */
async function evaluate<T>(session: CdpSession, expression: string): Promise<T> {
  const r = await session.send<EvalResult<T>>('Runtime.evaluate', {
    expression,
    awaitPromise: true,
    returnByValue: true,
    userGesture: true,
    disableBreaks: true,
  });
  if (r.exceptionDetails) {
    const detail = r.exceptionDetails.exception?.description ?? r.exceptionDetails.text ?? '未知异常';
    throw new Error(`页面脚本异常：${detail.slice(0, 300)}`);
  }
  return r.result?.value as T;
}

export interface PageInfo {
  url: string;
  title: string;
  text: string;
}

/**
 * zx_20261222_5 B1：同源 iframe 查找前奏（固定脚本片段）。
 * 递归遍历 document + 同源 contentDocument，并累计 iframe rect 偏移（受控点击坐标靠它）；
 * 跨域 iframe 的 contentDocument 读不到 ⇒ 跳过（不抛、不绕过）。
 */
const WA_FRAME_PRELUDE = `
  const waUniqueSel = (el, doc) => {
    if (!el) return '';
    const esc = (s) => (typeof CSS !== 'undefined' && CSS.escape) ? CSS.escape(String(s)) : String(s);
    if (el.id) {
      const s = '#' + esc(el.id);
      try { if (doc.querySelectorAll(s).length === 1) return s; } catch {}
    }
    const parts = [];
    let cur = el;
    let guard = 0;
    while (cur && cur.nodeType === 1 && cur !== doc.documentElement && guard++ < 14) {
      let part = cur.tagName.toLowerCase();
      const parent = cur.parentElement;
      if (parent) {
        const same = [...parent.children].filter((x) => x.tagName === cur.tagName);
        if (same.length > 1) part += ':nth-of-type(' + (same.indexOf(cur) + 1) + ')';
      }
      parts.unshift(part);
      cur = parent;
    }
    return parts.join(' > ');
  };
  const waDocs = (() => {
    const out = [];
    const walk = (doc, ox, oy, frame) => {
      out.push({ doc, ox, oy, frame });
      let frames = [];
      try { frames = [...doc.querySelectorAll('iframe')]; } catch { frames = []; }
      for (const f of frames) {
        let d = null;
        try { d = f.contentDocument; } catch { d = null; }
        if (!d) continue;
        let r = { left: 0, top: 0 };
        try { r = f.getBoundingClientRect(); } catch {}
        const fsel = waUniqueSel(f, doc) || 'iframe';
        walk(d, ox + (Number(r.left) || 0), oy + (Number(r.top) || 0), frame ? frame + ' >>> ' + fsel : fsel);
      }
    };
    walk(document, 0, 0, '');
    return out;
  })();
  const waQuery = (doc, sel) => { try { return doc.querySelector(sel); } catch { return null; } };
  const waFind = (sel) => {
    const raw = String(sel || '').trim();
    if (!raw) return null;
    const parts = raw.split('>>>').map((s) => s.trim()).filter(Boolean);
    if (parts.length >= 2) {
      for (const { doc, ox, oy } of waDocs) {
        const f = waQuery(doc, parts[0]);
        if (!f) continue;
        let d = null;
        try { d = f.contentDocument; } catch { d = null; }
        if (!d) continue;
        const el = waQuery(d, parts.slice(1).join(' >>> '));
        if (!el) continue;
        let r = { left: 0, top: 0 };
        try { r = f.getBoundingClientRect(); } catch {}
        return { el, ox: ox + (Number(r.left) || 0), oy: oy + (Number(r.top) || 0), doc: d };
      }
      return null;
    }
    for (const { doc, ox, oy } of waDocs) {
      const el = waQuery(doc, raw);
      if (el) return { el, ox, oy, doc };
    }
    return null;
  };
`;

/** 当前页的 URL / 标题 / 正文（正文截断；含同源 iframe 文本，便于读编辑器/评论区）。 */
export async function pageInfo(session: CdpSession, maxText = 12000): Promise<PageInfo> {
  const limit = Math.max(1000, Math.min(30000, Math.floor(maxText)));
  return await evaluate<PageInfo>(
    session,
    `/* wa:page */ (() => { ${WA_FRAME_PRELUDE}
      const texts = [];
      for (const { doc } of waDocs) {
        try { const b = doc.body; const t = b ? b.innerText : ''; if (t && t.trim()) texts.push(t); } catch {}
      }
      const text = [...new Set(texts)].join('\\n').slice(0, ${limit});
      return { url: location.href, title: document.title, text };
    })()`,
  );
}

export interface PageField {
  frame: string;
  selector: string;
  tag: string;
  type: string;
  id: string;
  className: string;
  name: string;
  placeholder: string;
  ariaLabel: string;
  role: string;
  contenteditable: boolean;
  disabled: boolean;
  readOnly: boolean;
  visible: boolean;
  rect: { x: number; y: number; width: number; height: number };
  textHead: string;
}

/**
 * zx_20261222_6 B1：只读**交互元素/字段快照**——让模型先看清可见可编辑字段与按钮，
 * 少猜 selector；返回项含 frame 感知的唯一 selector（iframe 内为 `iframe#id >>> inner`）。
 * 只读、固定脚本、限制条数与文本长度。
 */
export async function describePageFields(session: CdpSession, maxFields = 80): Promise<PageField[]> {
  const lim = Math.max(1, Math.min(200, Math.floor(maxFields)));
  return await evaluate<PageField[]>(
    session,
    `/* wa:fields */ (() => { ${WA_FRAME_PRELUDE}
      const out = [];
      const seen = new Set();
      const q = 'input,textarea,select,[contenteditable=""],[contenteditable="true"],[role="textbox"],button,[role="button"]';
      for (const { doc, frame } of waDocs) {
        let els = [];
        try { els = [...doc.querySelectorAll(q)]; } catch { els = []; }
        for (const el of els) {
          if (out.length >= ${lim}) return out;
          const r = el.getBoundingClientRect();
          let st = null;
          try { st = doc.defaultView ? doc.defaultView.getComputedStyle(el) : null; } catch {}
          const visible = r.width > 0 && r.height > 0 && (!st || (st.display !== 'none' && st.visibility !== 'hidden' && st.opacity !== '0'));
          const type = String(el.getAttribute('type') || '').toLowerCase();
          const tag = el.tagName.toLowerCase();
          const placeholder = el.getAttribute('placeholder') || el.getAttribute('data-placeholder') || '';
          if (!visible && !(el.id || placeholder || el.getAttribute('aria-label'))) continue;
          const localSel = waUniqueSel(el, doc) || tag;
          const selector = frame ? frame + ' >>> ' + localSel : localSel;
          if (seen.has(selector)) continue;
          seen.add(selector);
          const rawText = (typeof el.value === 'string' && el.value) ? el.value : (el.innerText || el.getAttribute('aria-label') || placeholder || '');
          out.push({
            frame, selector, tag, type,
            id: el.id || '',
            className: String(el.className || '').slice(0, 100),
            name: el.getAttribute('name') || '',
            placeholder,
            ariaLabel: el.getAttribute('aria-label') || '',
            role: el.getAttribute('role') || '',
            contenteditable: el.isContentEditable === true,
            disabled: !!el.disabled,
            readOnly: !!el.readOnly,
            visible,
            rect: { x: Math.round(r.x), y: Math.round(r.y), width: Math.round(r.width), height: Math.round(r.height) },
            textHead: String(rawText).replace(/\\s+/g, ' ').trim().slice(0, 80),
          });
        }
      }
      return out;
    })()`,
  );
}

/** 当前页 `[role="dialog"]` 数量（0 = 无弹层）。 */
export async function dialogCount(session: CdpSession): Promise<number> {
  return await evaluate<number>(session, `document.querySelectorAll('[role="dialog"]').length`);
}

/**
 * 找可见的「关闭/取消」控件（aria-label 或文本**精确**匹配），取面积最小者。
 * 只认这些显式关闭词；**不**认「确认删除/发布/发送」——避免把"丢草稿/发布"当成关闭。
 */
export async function findCloseControl(session: CdpSession): Promise<ClickTarget | null> {
  return await evaluate<ClickTarget | null>(
    session,
    `/* wa:close */ (() => { ${WA_FRAME_PRELUDE}
      const labels = ['关闭', '取消', 'close', 'cancel', 'Close', 'Cancel', '×'];
      const cands = [];
      for (const { doc, ox, oy } of waDocs) {
        let els = [];
        try { els = [...doc.querySelectorAll('button,[role=button],[aria-label]')]; } catch { els = []; }
        for (const el of els) {
          const a = (el.getAttribute('aria-label') || '').trim();
          const t = (el.innerText || '').trim();
          if (!labels.some((x) => a === x || t === x)) continue;
          const r = el.getBoundingClientRect();
          if (r.width > 0 && r.height > 0) cands.push({ el, ox, oy, r });
        }
      }
      const hit = cands.sort((a, b) => a.r.width * a.r.height - b.r.width * b.r.height)[0];
      if (!hit) return null;
      return { x: hit.ox + hit.r.left + hit.r.width / 2, y: hit.oy + hit.r.top + hit.r.height / 2, text: (hit.el.getAttribute('aria-label') || hit.el.innerText || '').trim().slice(0, 40) };
    })()`,
  );
}

/** 导航并等 `document.readyState === 'complete'`（最多 timeoutMs；超时不算失败，交给后续读页判断）。 */
export async function navigate(session: CdpSession, url: string, timeoutMs = 10000): Promise<void> {
  await session.send('Page.navigate', { url });
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const rs = await evaluate<string>(session, 'document.readyState');
      if (rs === 'complete') return;
    } catch {
      /* 导航中 frame 未就绪：继续轮询 */
    }
    await sleep(250);
  }
}

/** 截图（PNG）。 */
export async function capturePng(session: CdpSession): Promise<Buffer> {
  const r = await session.send<{ data?: string }>('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
  if (!r.data) throw new Error('CDP 截图未返回数据');
  return Buffer.from(r.data, 'base64');
}

export interface ClickTarget {
  x: number;
  y: number;
  text: string;
  /** zx_20261223_4 B2（E3）：元素语义元数据（旧假 CDP 可缺省，调用方按 false 处理）。 */
  tagName?: string;
  role?: string;
  isNavigation?: boolean;
  isHeading?: boolean;
  isButtonLike?: boolean;
  /** zx_20261224_1：点击坐标处命中测试（缺省/未返回按可点处理，兼容旧假 CDP）；false 时 coveredBy 给出遮挡元素摘要。 */
  hitOk?: boolean;
  coveredBy?: string;
}

/**
 * 元素中心点 + 可见文本（找不到 / 零尺寸 ⇒ 抛错，不点空）。
 *
 * 两种 selector：
 *   · CSS（缺省）；
 *   · `text=下一步` —— 按**可见文本/aria-label 精确匹配**，取面积最小的可见元素（避开包住它的容器）。
 *     平台按钮常无稳定 class，文本选择器比猜 CSS 稳；发布词表仍会检查 `text=发送` 这类串。
 * zx_20261223_4 B2：同时返回 tagName/role/isNavigation/isHeading/isButtonLike，供发布闸区分入口导航与真发布按钮。
 */
export async function elementCenter(session: CdpSession, selector: string): Promise<ClickTarget> {
  const sel = String(selector ?? '').trim();
  if (!sel) throw new Error('缺少 selector');
  if (sel.startsWith('text=')) {
    const want = sel.slice('text='.length).trim();
    if (!want) throw new Error('text= 后缺少文本');
    const hit = await evaluate<ClickTarget | null>(
      session,
      `/* wa:text */ (() => { ${WA_FRAME_PRELUDE}
        const want = ${JSON.stringify(want)};
        const cands = [];
        for (const { doc, ox, oy } of waDocs) {
          let els = [];
          try { els = [...doc.querySelectorAll('button,[role=button],a,div,span,h1,h2,h3,h4,h5,h6')]; } catch { els = []; }
          for (const el of els) {
            const t = (el.innerText || el.getAttribute('aria-label') || '').replace(/\\s+/g, ' ').trim();
            if (!t || t !== want) continue;
            const r = el.getBoundingClientRect();
            if (r.width > 0 && r.height > 0) cands.push({ el, ox, oy, r });
          }
        }
        const hit = cands.sort((a, b) => a.r.width * a.r.height - b.r.width * b.r.height)[0];
        if (!hit) return null;
        const el = hit.el;
        // zx_20261223_5 B7（E8 实测发现）：先滚入视口再取坐标——页面下方的元素/封面区此前点击命不中。
        try { el.scrollIntoView({ block: 'center', inline: 'nearest' }); } catch {}
        const rr = el.getBoundingClientRect();
        const tag = String(el.tagName || '').toLowerCase();
        const role = String(el.getAttribute('role') || '').toLowerCase();
        let isNavigation = false;
        try { isNavigation = !!(el.closest('nav,aside,header,[role="navigation"],[role="menu"],[role="menuitem"],[role="tab"],[class*="sidebar"],[class*="side-bar"],[class*="side-nav"],[class*="sidenav"],[class*="nav-item"],[class*="menu-item"]')); } catch {}
        if (!isNavigation && tag === 'a' && el.getAttribute('href')) isNavigation = true;
        let isHeading = /^h[1-6]$/.test(tag);
        if (!isHeading) { try { isHeading = !!(el.closest('h1,h2,h3,h4,h5,h6,[class*="title"]')); } catch {} }
        const isButtonLike = tag === 'button' || tag === 'input' || role === 'button';
        const x = hit.ox + rr.left + rr.width / 2;
        const y = hit.oy + rr.top + rr.height / 2;
        let hitOk = true; let coveredBy = '';
        try {
          const els = document.elementsFromPoint(x, y);
          const fe = (el.ownerDocument && el.ownerDocument !== document && el.ownerDocument.defaultView) ? el.ownerDocument.defaultView.frameElement : null;
          const related = els.some((e) => e === el || (e.contains && (e.contains(el) || el.contains(e))) || (fe && e === fe));
          if (!related) {
            hitOk = false;
            const top = els[0];
            coveredBy = top ? ((top.tagName || '').toLowerCase() + (typeof top.className === 'string' && top.className.trim() ? '.' + top.className.trim().split(/\s+/)[0] : '') + ' ' + String(top.innerText || '').trim().slice(0, 40)).trim() : 'unknown';
          }
        } catch {}
        return { x, y, text: (el.innerText || el.getAttribute('aria-label') || '').trim().slice(0, 120), tagName: tag, role, isNavigation, isHeading, isButtonLike, hitOk, coveredBy };
      })()`,
    );
    if (!hit) throw new Error(`找不到文本为「${want}」的可点击元素`);
    return hit;
  }
  const r = await evaluate<ClickTarget | null>(
    session,
    `/* wa:center */ (() => { ${WA_FRAME_PRELUDE}
      const hit = waFind(${JSON.stringify(sel)}); if (!hit) return null;
      const el = hit.el;
      try { el.scrollIntoView({ block: 'center', inline: 'nearest' }); } catch {}
      const b = el.getBoundingClientRect(); if (b.width <= 0 || b.height <= 0) return null;
      const t = (el.innerText || el.getAttribute('aria-label') || el.value || '').trim().slice(0, 120);
      const tag = String(el.tagName || '').toLowerCase();
      const role = String(el.getAttribute('role') || '').toLowerCase();
      let isNavigation = false;
      try { isNavigation = !!(el.closest('nav,aside,header,[role="navigation"],[role="menu"],[role="menuitem"],[role="tab"],[class*="sidebar"],[class*="side-bar"],[class*="side-nav"],[class*="sidenav"],[class*="nav-item"],[class*="menu-item"]')); } catch {}
      if (!isNavigation && tag === 'a' && el.getAttribute('href')) isNavigation = true;
      let isHeading = /^h[1-6]$/.test(tag);
      if (!isHeading) { try { isHeading = !!(el.closest('h1,h2,h3,h4,h5,h6,[class*="title"]')); } catch {} }
      const isButtonLike = tag === 'button' || tag === 'input' || role === 'button';
      const x = hit.ox + b.left + b.width / 2;
      const y = hit.oy + b.top + b.height / 2;
      let hitOk = true; let coveredBy = '';
      try {
        const els = document.elementsFromPoint(x, y);
        const fe = (el.ownerDocument && el.ownerDocument !== document && el.ownerDocument.defaultView) ? el.ownerDocument.defaultView.frameElement : null;
        const related = els.some((e) => e === el || (e.contains && (e.contains(el) || el.contains(e))) || (fe && e === fe));
        if (!related) {
          hitOk = false;
          const top = els[0];
          coveredBy = top ? ((top.tagName || '').toLowerCase() + (typeof top.className === 'string' && top.className.trim() ? '.' + top.className.trim().split(/\s+/)[0] : '') + ' ' + String(top.innerText || '').trim().slice(0, 40)).trim() : 'unknown';
        }
      } catch {}
      return { x, y, text: t, tagName: tag, role, isNavigation, isHeading, isButtonLike, hitOk, coveredBy }; })()`,
  );
  if (!r) throw new Error(`找不到可点击元素或元素不可见：${sel}`);
  return r;
}

/** 在坐标上发一次真实的鼠标按下/抬起（比 `el.click()` 更接近用户手势）。 */
export async function clickAt(session: CdpSession, x: number, y: number): Promise<void> {
  const base = { x, y, button: 'left', clickCount: 1 };
  await session.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
  await session.send('Input.dispatchMouseEvent', { type: 'mousePressed', ...base });
  await session.send('Input.dispatchMouseEvent', { type: 'mouseReleased', ...base });
}

/** 点击 selector（返回被点元素的文本，供发布词表复核）。 */
export async function clickSelector(session: CdpSession, selector: string): Promise<ClickTarget> {
  const c = await elementCenter(session, selector);
  await clickAt(session, c.x, c.y);
  return c;
}

/** 全选（macOS 用 Meta+A，其它 Ctrl+A）。 */
async function selectAll(session: CdpSession): Promise<void> {
  const modifiers = process.platform === 'darwin' ? 4 : 2;
  await session.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'a', code: 'KeyA', windowsVirtualKeyCode: 65, modifiers });
  await session.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'a', code: 'KeyA', windowsVirtualKeyCode: 65, modifiers });
}

/**
 * 给 `input[type=file]` 设置本地文件（隐藏 input 亦可；Chrome 会自动触发 change 事件）。
 * 只接 **已经过调用方围栏校验** 的绝对路径——本函数不做任何路径判断。
 */
export async function setFileInputFiles(session: CdpSession, selector: string, absPath: string | string[]): Promise<void> {
  const sel = String(selector ?? '').trim();
  if (!sel) throw new Error('缺少 selector');
  const files = (Array.isArray(absPath) ? absPath : [absPath]).map((s) => String(s ?? '')).filter(Boolean);
  if (files.length === 0) throw new Error('缺少文件');
  const r = await session.send<{ result?: { objectId?: string } }>('Runtime.evaluate', {
    expression: `/* wa:fileinput */ (() => { ${WA_FRAME_PRELUDE} const hit = waFind(${JSON.stringify(sel)}); return hit ? hit.el : null; })()`,
    returnByValue: false,
  });
  const objectId = r.result?.objectId;
  if (!objectId) throw new Error(`找不到文件输入控件：${sel}`);
  await session.send('DOM.enable', {});
  await session.send('DOM.setFileInputFiles', { objectId, files });
}

/** zx_20261223_4 B4（E5）/ zx_20261223_5 B2：一个 `input[type=file]` 候选（multiple 供多文件上传校验）。 */
export interface FileInputCandidate {
  index: number;
  accept: string;
  id: string;
  name: string;
  visible: boolean;
  multiple: boolean;
}

/** 列出主文档 + 同源 iframe 中全部 `input[type=file]`（只读；固定脚本）。 */
export async function listFileInputs(session: CdpSession): Promise<FileInputCandidate[]> {
  const r = await evaluate<Array<Record<string, unknown>> | null>(
    session,
    `/* wa:fileinputs */ (() => { ${WA_FRAME_PRELUDE}
      const out = []; let idx = 0;
      for (const { doc } of waDocs) {
        let els = [];
        try { els = [...doc.querySelectorAll('input[type="file"]')]; } catch { els = []; }
        for (const el of els) {
          const r = el.getBoundingClientRect();
          out.push({ index: idx++, accept: String(el.getAttribute('accept') || ''), id: el.id || '', name: el.getAttribute('name') || '', visible: r.width > 0 && r.height > 0, multiple: !!el.multiple });
        }
      }
      return out; })()`,
  );
  if (!Array.isArray(r)) return [];
  return r.map((raw, i) => ({
    index: Number.isFinite(Number(raw.index)) ? Number(raw.index) : i,
    accept: String(raw.accept ?? ''),
    id: String(raw.id ?? ''),
    name: String(raw.name ?? ''),
    visible: raw.visible === true,
    multiple: raw.multiple === true,
  }));
}

/** 给第 `index` 个 `input[type=file]`（与 listFileInputs 同序）设置本地文件（单文件或多文件）。 */
export async function setFileInputFilesAt(session: CdpSession, index: number, absPath: string | string[]): Promise<void> {
  const idx = Math.floor(Number(index));
  if (!Number.isFinite(idx) || idx < 0) throw new Error('文件输入序号非法');
  const files = (Array.isArray(absPath) ? absPath : [absPath]).map((s) => String(s ?? '')).filter(Boolean);
  if (files.length === 0) throw new Error('缺少文件');
  const r = await session.send<{ result?: { objectId?: string } }>('Runtime.evaluate', {
    expression: `/* wa:fileinput-at */ (() => { ${WA_FRAME_PRELUDE} const all = []; for (const { doc } of waDocs) { let els = []; try { els = [...doc.querySelectorAll('input[type="file"]')]; } catch {} all.push(...els); } return all[${idx}] || null; })()`,
    returnByValue: false,
  });
  const objectId = r.result?.objectId;
  if (!objectId) throw new Error(`找不到第 ${idx} 个文件输入控件`);
  await session.send('DOM.enable', {});
  await session.send('DOM.setFileInputFiles', { objectId, files });
}

/** zx_20261223_5 B2：探测指定 selector 的 file input 是否带 `multiple`（多文件上传前校验；只读）。 */
export async function fileInputMultiple(session: CdpSession, selector: string): Promise<{ found: boolean; multiple: boolean }> {
  const sel = String(selector ?? '').trim();
  if (!sel) return { found: false, multiple: false };
  const r = await evaluate<{ multiple?: boolean } | null>(
    session,
    `/* wa:fileinput-info */ (() => { ${WA_FRAME_PRELUDE} const hit = waFind(${JSON.stringify(sel)}); if (!hit) return null; return { multiple: !!hit.el.multiple }; })()`,
  );
  return r ? { found: true, multiple: r.multiple === true } : { found: false, multiple: false };
}

export interface FillResult {
  /** 读回文本包含输入开头 ⇒ 认为成功。 */
  ok: boolean;
  mode: FillMode;
  expectedHead: string;
  /** 读回的文本开头（≤60 字，**只用于判成败**，不记全文）。 */
  actualHead: string;
  /**
   * zx_20261223_3 B1 / zx_20261223_4 B1：仅 `fillHtmlSelector` 返回——富文本是否**真保留**
   * （文本命中 + 受限 Markdown 要求的结构标签都在；false = 已保存文本但结构缺失或已降级纯文本）。
   */
  rich?: boolean;
  /** zx_20261223_4 B1：实际采用的插入策略。 */
  strategy?: 'inserthtml' | 'paste' | 'plain';
  /** zx_20261223_4 B1：Markdown 要求但 DOM 未出现的语义标签（空=全保留）。 */
  tags_missing?: string[];
  /** zx_20261223_4 B4：读回校验是否走了 activeElement 回退（DOM 重排导致原 selector 失效时）。 */
  read_via?: 'target' | 'active';
}

/** 读回元素当前文本（input/textarea 取 value；contenteditable 取 innerText）。 */
export async function readElementText(session: CdpSession, selector: string): Promise<{ found: boolean; text: string }> {
  const sel = String(selector ?? '').trim();
  if (!sel) return { found: false, text: '' };
  const r = await evaluate<{ text: string } | null>(
    session,
    `/* wa:read */ (() => { ${WA_FRAME_PRELUDE} const hit = waFind(${JSON.stringify(sel)}); if (!hit) return null;
      const el = hit.el;
      const t = el.value ?? el.innerText ?? el.textContent ?? '';
      return { text: String(t).slice(0, 4000) }; })()`,
  );
  return r ? { found: true, text: r.text } : { found: false, text: '' };
}

/**
 * zx_20261223_5 B1（E8）：selector 命中语义明确化——除文本外返回 `found/tag/matches`。
 * 任何命中都返回对象（`found:true`）；空文本元素（img/br/input）`text` 为空但**仍算命中**；
 * 不命中返回 null。脚本注释同时含 `wa:read`（兼容旧假 CDP 只按该词回 `{text}`）。
 */
export interface ProbeSelectorResult {
  found: boolean;
  tag: string;
  matches: number;
  text: string;
}
export async function probeSelector(session: CdpSession, selector: string): Promise<ProbeSelectorResult> {
  const sel = String(selector ?? '').trim();
  if (!sel) return { found: false, tag: '', matches: 0, text: '' };
  const raw = await evaluate<Record<string, unknown> | null>(
    session,
    `/* wa:read */ /* wa:probe */ (() => { ${WA_FRAME_PRELUDE} const sel = ${JSON.stringify(sel)};
      const hasFrame = sel.indexOf('>>>') >= 0;
      if (hasFrame) {
        const hit = waFind(sel); if (!hit) return null;
        const el = hit.el;
        const t = (el.value ?? el.innerText ?? el.textContent ?? '');
        return { found: true, tag: String(el.tagName || '').toLowerCase(), matches: 1, text: String(t).slice(0, 4000) };
      }
      let matches = 0; let first = null;
      for (const { doc } of waDocs) {
        let els = []; try { els = [...doc.querySelectorAll(sel)]; } catch { els = []; }
        matches += els.length;
        if (!first && els.length > 0) first = els[0];
      }
      if (!first) return null;
      const el = first;
      const t = (el.value ?? el.innerText ?? el.textContent ?? '');
      return { found: true, tag: String(el.tagName || '').toLowerCase(), matches, text: String(t).slice(0, 4000) };
    })()`,
  );
  if (!raw || typeof raw !== 'object') return { found: false, tag: '', matches: 0, text: '' };
  const text = typeof raw.text === 'string' ? raw.text : String(raw.text ?? '');
  const matchesRaw = Number(raw.matches);
  return {
    found: raw.found === undefined ? true : raw.found === true,
    tag: String(raw.tag ?? '').toLowerCase(),
    matches: Number.isFinite(matchesRaw) ? Math.max(0, Math.floor(matchesRaw)) : 1,
    text,
  };
}

/**
 * zx_20261223_4 B4（E6）：读当前焦点（递归同源 iframe 的 activeElement）所在元素文本。
 * 仅用于「刚聚焦并输入的目标元素因 DOM 重排导致原 selector 失效」时的读回兜底——
 * 不扫描其它字段，避免把「写错字段」误判成功。
 */
export async function readActiveEditableText(session: CdpSession): Promise<{ found: boolean; text: string }> {
  const r = await evaluate<{ text: string } | null>(
    session,
    `/* wa:active-text */ (() => {
      let doc = document;
      let el = doc.activeElement;
      let guard = 0;
      while (el && String(el.tagName || '').toUpperCase() === 'IFRAME' && guard++ < 3) {
        let d = null; try { d = el.contentDocument; } catch { d = null; }
        if (!d) break;
        doc = d; el = d.activeElement;
      }
      if (!el) return null;
      const t = (typeof el.value === 'string' && el.value) ? el.value : (el.innerText ?? el.textContent ?? '');
      return { text: String(t).slice(0, 4000) };
    })()`,
  );
  return r ? { found: true, text: r.text } : { found: false, text: '' };
}

/** zx_20261223_4 B1：探测 selector 目标内各语义标签出现次数（富文本真判定用；只读）。 */
async function probeRichTags(session: CdpSession, selector: string, tags: string[]): Promise<Record<string, number>> {
  const safe = Array.isArray(tags) ? tags.filter((t) => /^[a-z][a-z0-9]*$/.test(String(t))) : [];
  const out: Record<string, number> = {};
  if (safe.length === 0) return out;
  const r = await evaluate<Record<string, number> | null>(
    session,
    `/* wa:richcounts */ (() => { ${WA_FRAME_PRELUDE} const hit = waFind(${JSON.stringify(selector)}); const el = hit ? hit.el : null;
      const tags = ${JSON.stringify(safe)}; const out = {};
      for (const tag of tags) { let n = 0; if (el) { try { n = el.querySelectorAll(tag).length; if (String(el.tagName || '').toLowerCase() === tag) n++; } catch {} } out[tag] = n; }
      return out; })()`,
  );
  for (const t of safe) out[t] = r && typeof r[t] === 'number' ? r[t]! : 0;
  return out;
}

/**
 * zx_20261223_4 B1：向内容编辑区派发**合成 ClipboardEvent('paste')**（text/html + text/plain）。
 * ProseMirror 类编辑器（公众号/头条）处理 paste 事件而非 execCommand('insertHTML')；
 * 固定脚本、不接任意表达式。
 */
async function dispatchPasteHtml(session: CdpSession, selector: string, html: string, plainText: string): Promise<boolean> {
  const r = await evaluate<{ ok?: boolean } | null>(
    session,
    `/* wa:paste */ (() => { ${WA_FRAME_PRELUDE} const hit = waFind(${JSON.stringify(selector)}); if (!hit) return { ok: false, reason: 'not_found' };
      const el = hit.el;
      try { el.focus(); } catch {}
      let dt = null; try { dt = new DataTransfer(); } catch { return { ok: false, reason: 'no_datatransfer' }; }
      try {
        dt.setData('text/html', ${JSON.stringify(String(html ?? ''))});
        dt.setData('text/plain', ${JSON.stringify(String(plainText ?? ''))});
      } catch { return { ok: false, reason: 'setdata_failed' }; }
      let ev = null;
      try { ev = new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: dt }); } catch { return { ok: false, reason: 'no_event' }; }
      try { if (!ev.clipboardData || !ev.clipboardData.getData('text/html')) { Object.defineProperty(ev, 'clipboardData', { value: dt, configurable: true }); } } catch {}
      try { el.dispatchEvent(ev); } catch { return { ok: false, reason: 'dispatch_failed' }; }
      return { ok: true }; })()`,
  );
  return !!(r && r.ok);
}

interface ElementDesc {
  tagName?: string;
  isContentEditable?: boolean;
  role?: string;
  type?: string;
  visible?: boolean;
  width?: number;
  height?: number;
  editable?: boolean;
}

async function describeTarget(session: CdpSession, sel: string): Promise<ElementDesc | null> {
  return await evaluate<ElementDesc | null>(
    session,
    `/* wa:describe */ (() => { ${WA_FRAME_PRELUDE} const hit = waFind(${JSON.stringify(sel)}); if (!hit) return null;
      const el = hit.el;
      const r = el.getBoundingClientRect();
      let st = null; try { st = (el.ownerDocument || document).defaultView.getComputedStyle(el); } catch {}
      const visible = r.width > 0 && r.height > 0 && (!st || (st.display !== 'none' && st.visibility !== 'hidden' && st.opacity !== '0'));
      const tag = String(el.tagName || '').toUpperCase();
      const role = el.getAttribute('role') || '';
      const editable = el.isContentEditable === true || tag === 'INPUT' || tag === 'TEXTAREA' || role === 'textbox';
      return { tagName: el.tagName, isContentEditable: el.isContentEditable === true, role, type: el.getAttribute('type') || '', visible, width: Math.round(r.width), height: Math.round(r.height), editable }; })()`,
  );
}

async function focusTarget(session: CdpSession, sel: string): Promise<boolean> {
  return await evaluate<boolean>(
    session,
    `/* wa:focus */ (() => { ${WA_FRAME_PRELUDE} const hit = waFind(${JSON.stringify(sel)}); if (!hit) return false;
      const el = hit.el;
      try { el.focus(); } catch { return false; }
      const ae = (el.ownerDocument || document).activeElement;
      return ae === el || el.contains(ae); })()`,
  );
}

/** 校验 selector 是可见/可编辑且聚焦成功；不满足时抛错（调用方在输入前调用，确保零副作用）。 */
export async function focusEditable(session: CdpSession, selector: string): Promise<{ ok: true; mode: FillMode }> {
  const sel = String(selector ?? '').trim();
  if (!sel) throw new Error('缺少 selector');
  const desc = await describeTarget(session, sel);
  if (!desc) throw new Error(`找不到可输入元素：${sel}`);
  const mode = fillModeFor(desc);
  if (desc.editable === false || mode === 'unknown') {
    throw new Error(`目标不是可编辑元素：${sel}（tag=${desc.tagName ?? ''} mode=${mode}）；请先 browser_read fields:true 查看可见可编辑字段并改用其 selector`);
  }
  if (desc.visible === false) {
    throw new Error(`目标存在但不可见/不可点击：${sel}（${desc.width ?? 0}x${desc.height ?? 0}）；已拒绝输入（未发送任何内容）；请用 browser_read fields:true 选可见可编辑字段（如可见的 ProseMirror/contenteditable）`);
  }
  const focused = await focusTarget(session, sel);
  if (!focused) {
    throw new Error(`聚焦失败或焦点不在目标元素：${sel}；已拒绝输入（未发送任何内容）；请确认目标可见可编辑，或用 fields:true 查看候选`);
  }
  return { ok: true, mode };
}

export interface ActiveEditableInfo {
  editable: boolean;
  tag: string;
  id: string;
  className: string;
  isContentEditable: boolean;
  visible: boolean;
  width: number;
  height: number;
}

/** 当前活动元素（若为 iframe 则递归进入同源 contentDocument）信息；用于 type 无 selector 时防误输入。 */
export async function activeEditableInfo(session: CdpSession): Promise<ActiveEditableInfo> {
  return await evaluate<ActiveEditableInfo>(
    session,
    `/* wa:active */ (() => {
      let doc = document;
      let el = doc.activeElement;
      let guard = 0;
      while (el && String(el.tagName || '').toUpperCase() === 'IFRAME' && guard++ < 3) {
        let d = null; try { d = el.contentDocument; } catch { d = null; }
        if (!d) break;
        doc = d; el = d.activeElement;
      }
      if (!el) return { editable: false, tag: '', id: '', className: '', isContentEditable: false, visible: false, width: 0, height: 0 };
      const r = el.getBoundingClientRect();
      let st = null; try { st = doc.defaultView ? doc.defaultView.getComputedStyle(el) : null; } catch {}
      const visible = r.width > 0 && r.height > 0 && (!st || (st.display !== 'none' && st.visibility !== 'hidden' && st.opacity !== '0'));
      const tag = String(el.tagName || '').toLowerCase();
      const editable = el.isContentEditable === true || tag === 'input' || tag === 'textarea' || (el.getAttribute('role') || '') === 'textbox';
      return { editable, tag, id: el.id || '', className: String(el.className || '').slice(0, 100), isContentEditable: el.isContentEditable === true, visible, width: Math.round(r.width), height: Math.round(r.height) };
    })()`,
  );
}

/**
 * 聚焦 + 全选 + 插入文本，并**读回验证**。zx_20261222_6：输入前必须目标可见可编辑且聚焦成功，
 * 否则抛错且不发送任何输入（防隐藏 #title 把内容写进正文）；fallback execCommand 前复检焦点。
 */
export async function fillSelector(session: CdpSession, selector: string, text: string): Promise<FillResult> {
  const sel = String(selector ?? '').trim();
  if (!sel) throw new Error('缺少 selector');
  const desc = await describeTarget(session, sel);
  if (!desc) throw new Error(`找不到可输入元素：${sel}`);
  const mode = fillModeFor(desc);
  if (desc.editable === false || mode === 'unknown') {
    throw new Error(`目标不是可编辑元素：${sel}（tag=${desc.tagName ?? ''} mode=${mode}）；请先 browser_read fields:true 查看可见可编辑字段并改用其 selector`);
  }
  if (desc.visible === false) {
    throw new Error(`目标存在但不可见/不可点击：${sel}（${desc.width ?? 0}x${desc.height ?? 0}）；已拒绝输入（未发送任何内容）；请用 browser_read fields:true 选可见可编辑字段（如可见的 ProseMirror/contenteditable）`);
  }
  if (!(await focusTarget(session, sel))) {
    throw new Error(`聚焦失败或焦点不在目标元素：${sel}；已拒绝输入（未发送任何内容）；请确认目标可见可编辑，或用 fields:true 查看候选`);
  }

  const normalize = (s: string): string => s.replace(/\s+/g, ' ').trim();
  const expected = normalize(String(text ?? ''));
  const head = expected.slice(0, 20);
  const readBack = async (): Promise<FillResult> => {
    // zx_20261223_4 B4（E6）：DOM 重排会让刚写入的 contenteditable 换节点/换 selector 或读回短暂为空；
    // 先对同一 selector 重试 3 次（120ms），仍不命中再读 activeElement（刚聚焦的输入目标），不扫别的字段。
    let last: { found: boolean; text: string } = { found: false, text: '' };
    for (let i = 0; i < 3; i++) {
      last = await readElementText(session, sel);
      if (!expected || (last.found && normalize(last.text).includes(expected))) {
        return { ok: true, mode, expectedHead: head, actualHead: last.text.slice(0, 60) };
      }
      await sleep(120);
    }
    const active = await readActiveEditableText(session);
    if (active.found && (!expected || normalize(active.text).includes(expected))) {
      return { ok: true, mode, expectedHead: head, actualHead: active.text.slice(0, 60), read_via: 'active' };
    }
    return { ok: false, mode, expectedHead: head, actualHead: last.text.slice(0, 60) };
  };

  await selectAll(session);
  await session.send('Input.insertText', { text: String(text ?? '') });
  await sleep(120);
  const first = await readBack();
  if (first.ok) return first;

  // 回落：仅在焦点仍属于目标元素时执行 execCommand（不在 document 上盲发）；重复写风险已收窄。
  if (!(await focusTarget(session, sel))) return first;
  await evaluate<boolean>(
    session,
    `/* wa:exec */ (() => { ${WA_FRAME_PRELUDE} const hit = waFind(${JSON.stringify(sel)}); if (!hit) return false;
      const el = hit.el; el.focus(); try { (el.ownerDocument || document).execCommand('insertText', false, ${JSON.stringify(String(text ?? ''))}); } catch { return false; } return true; })()`,
  );
  await sleep(120);
  return await readBack();
}

/**
 * zx_20261223_3 B1（M-05）+ zx_20261223_4 B1（E1/E2）：`fill format:"markdown"` 的富文本落点。
 *
 * 校验/聚焦/全选口径与 `fillSelector` 相同；插入按两策略尝试并**真判定**：
 *   ① 全选 + `execCommand('insertHTML')`（UEditor/百家号与部分编辑器有效）；
 *   ② 文本命中但结构标签缺失时，再试全选 + 合成 `ClipboardEvent('paste')`（ProseMirror 类编辑器处理 paste 事件）；
 *   ③ `rich:true` 仅在**读回文本命中 + requiredTags 全部出现在 DOM** 时成立；结构缺失/降级纯文本 ⇒ `rich:false` + `tags_missing`。
 * 文本完全没写入（两策略都失败）⇒ 降级 `fillSelector` 纯文本（`strategy:'plain'`）。
 * 校验不通过时与 `fillSelector` 一样抛错且零输入。
 */
export async function fillHtmlSelector(session: CdpSession, selector: string, html: string, expectedText: string, requiredTags: string[] = []): Promise<FillResult> {
  const sel = String(selector ?? '').trim();
  if (!sel) throw new Error('缺少 selector');
  const desc = await describeTarget(session, sel);
  if (!desc) throw new Error(`找不到可输入元素：${sel}`);
  const mode = fillModeFor(desc);
  if (desc.editable === false || mode === 'unknown') {
    throw new Error(`目标不是可编辑元素：${sel}（tag=${desc.tagName ?? ''} mode=${mode}）；请先 browser_read fields:true 查看可见可编辑字段并改用其 selector`);
  }
  if (desc.visible === false) {
    throw new Error(`目标存在但不可见/不可点击：${sel}（${desc.width ?? 0}x${desc.height ?? 0}）；已拒绝输入（未发送任何内容）；请用 browser_read fields:true 选可见可编辑字段（如可见的 ProseMirror/contenteditable）`);
  }
  if (!(await focusTarget(session, sel))) {
    throw new Error(`聚焦失败或焦点不在目标元素：${sel}；已拒绝输入（未发送任何内容）；请确认目标可见可编辑，或用 fields:true 查看候选`);
  }

  const normalize = (s: string): string => s.replace(/\s+/g, ' ').trim();
  // 富文本读回的 innerText 在块边界可能是换行/无空格（h1→p→ul 各自成块）⇒ 比较时忽略全部空白。
  const compact = (s: string): string => s.replace(/\s+/g, '');
  const plainExpected = String(expectedText ?? '');
  const expectedCompact = compact(plainExpected);
  const head = normalize(plainExpected).slice(0, 20);
  const tags = Array.from(new Set((Array.isArray(requiredTags) ? requiredTags : []).filter((t) => /^[a-z][a-z0-9]*$/.test(String(t)))));
  const htmlText = String(html ?? '');

  const probeState = async (): Promise<{ textOk: boolean; missing: string[]; actualHead: string; readVia?: 'active' }> => {
    let lastText = '';
    let textOk = false;
    let readVia: 'active' | undefined;
    for (let i = 0; i < 3 && !textOk; i++) {
      const r = await readElementText(session, sel);
      lastText = r.text;
      if (!expectedCompact || (r.found && compact(r.text).includes(expectedCompact))) { textOk = true; break; }
      await sleep(120);
    }
    if (!textOk) {
      const a = await readActiveEditableText(session);
      if (a.found && (!expectedCompact || compact(a.text).includes(expectedCompact))) { textOk = true; lastText = a.text; readVia = 'active'; }
    }
    let missing: string[] = [];
    if (textOk && tags.length > 0) {
      const counts = await probeRichTags(session, sel, tags);
      missing = tags.filter((t) => (counts[t] ?? 0) === 0);
    } else if (!textOk) {
      missing = [...tags];
    }
    return { textOk, missing, actualHead: lastText.slice(0, 60), ...(readVia ? { readVia } : {}) };
  };
  const tryInsertHtml = async () => {
    await selectAll(session);
    await evaluate<boolean>(
      session,
      `/* wa:rich */ (() => { ${WA_FRAME_PRELUDE} const hit = waFind(${JSON.stringify(sel)}); if (!hit) return false;
        const el = hit.el; el.focus(); try { return (el.ownerDocument || document).execCommand('insertHTML', false, ${JSON.stringify(htmlText)}); } catch { return false; } })()`,
    );
    await sleep(140);
    return await probeState();
  };
  const tryPaste = async () => {
    await selectAll(session);
    const dispatched = await dispatchPasteHtml(session, sel, htmlText, plainExpected);
    await sleep(220);
    const s = await probeState();
    return { ...s, dispatched };
  };

  const make = (ok: boolean, rich: boolean, strategy: 'inserthtml' | 'paste' | 'plain', tagsMissing: string[], actualHead: string, readVia?: 'active'): FillResult => ({
    ok, mode, expectedHead: head, actualHead, rich, strategy, tags_missing: tagsMissing, ...(readVia ? { read_via: readVia } : {}),
  });

  // 策略一：insertHTML
  const st1 = await tryInsertHtml();
  if (st1.textOk && st1.missing.length === 0) return make(true, true, 'inserthtml', [], st1.actualHead, st1.readVia);

  // 策略二：文本命中但结构缺失 ⇒ 合成 paste（ProseMirror 路径）
  if (st1.textOk) {
    const st2 = await tryPaste();
    if (!st2.dispatched) return make(true, false, 'inserthtml', st1.missing, st1.actualHead, st1.readVia);
    if (st2.textOk && st2.missing.length === 0) return make(true, true, 'paste', [], st2.actualHead, st2.readVia);
    if (st2.textOk && st2.missing.length < st1.missing.length) {
      return make(true, false, 'paste', st2.missing, st2.actualHead, st2.readVia);
    }
    // paste 没更好或把文本弄坏：重插 insertHTML 恢复原结构（文本仍命中时照实标 rich:false）
    const restore = await tryInsertHtml();
    if (restore.textOk) return make(true, false, 'inserthtml', restore.missing, restore.actualHead, restore.readVia);
  } else {
    // insertHTML 文本都没写入：试 paste
    const st2 = await tryPaste();
    if (st2.textOk) return make(true, st2.missing.length === 0, 'paste', st2.missing, st2.actualHead, st2.readVia);
  }

  // 降级：纯文本兜底
  const plain = await fillSelector(session, sel, plainExpected);
  return { ...plain, rich: false, strategy: 'plain', tags_missing: [...tags] };
}

/** zx_20261222_6：向当前焦点插入文本；无 selector 时先校验 active 可编辑可见；有 selector 先 focusEditable。 */
export async function typeText(session: CdpSession, text: string, selector?: string): Promise<{ active?: ActiveEditableInfo; target?: { selector: string; mode: FillMode } }> {
  const sel = String(selector ?? '').trim();
  if (sel) {
    const f = await focusEditable(session, sel);
    await session.send('Input.insertText', { text: String(text ?? '') });
    return { target: { selector: sel, mode: f.mode } };
  }
  const active = await activeEditableInfo(session);
  if (!active.editable || !active.visible) {
    throw new Error(`当前焦点不是可见可编辑元素（focus=${active.tag || 'none'}#${active.id}.${active.className} visible=${active.visible}）；已拒绝输入；请先 click/fill 目标，或给 type 传 selector`);
  }
  await session.send('Input.insertText', { text: String(text ?? '') });
  return { active };
}

export interface ScrollOptions {
  direction?: 'down' | 'up' | 'top' | 'bottom' | 'selector' | string;
  amount?: number;
  selector?: string;
}
export interface ScrollResult { ok: boolean; y: number; found?: boolean }

/** zx_20261222_5 B1：滚动窗口或把 selector 元素滚入视口（固定脚本，不接受任意表达式）。 */
export async function scrollPage(session: CdpSession, opts: ScrollOptions = {}): Promise<ScrollResult> {
  const rawDir = String(opts.direction ?? '').trim().toLowerCase();
  const sel = String(opts.selector ?? '').trim();
  const dir = rawDir || (sel ? 'selector' : 'down');
  if (!['down', 'up', 'top', 'bottom', 'selector'].includes(dir)) {
    throw new Error(`不支持的滚动方向：${dir}（只允许 down / up / top / bottom / selector）`);
  }
  if (dir === 'selector') {
    if (!sel) throw new Error('scroll 的 selector 模式需要 selector');
    return await evaluate<ScrollResult>(
      session,
      `/* wa:scroll */ (() => { ${WA_FRAME_PRELUDE}
        const hit = waFind(${JSON.stringify(sel)});
        if (!hit) return { ok: false, found: false, y: Number(window.scrollY) || 0 };
        hit.el.scrollIntoView({ block: 'center', inline: 'nearest' });
        return { ok: true, found: true, y: Number(window.scrollY) || 0 };
      })()`,
    );
  }
  const n = Number(opts.amount);
  const amt = Number.isFinite(n) ? Math.max(1, Math.min(5000, Math.round(n))) : 600;
  const op = dir === 'top'
    ? 'window.scrollTo(0, 0)'
    : dir === 'bottom'
      ? 'window.scrollTo(0, Math.max(document.body ? document.body.scrollHeight : 0, document.documentElement ? document.documentElement.scrollHeight : 0))'
      : `window.scrollBy(0, ${dir === 'up' ? -amt : amt})`;
  return await evaluate<ScrollResult>(
    session,
    `/* wa:scroll */ (() => { ${op}; return { ok: true, y: Number(window.scrollY) || 0 }; })()`,
  );
}

export interface WaitPageOptions { ms?: number; selector?: string; text?: string; timeoutMs?: number; pollMs?: number }
export interface WaitPageResult { ok: boolean; found?: boolean; waited_ms: number; reason?: string }

/** zx_20261222_5 B1：等待固定毫秒，或等待 selector / 可见文本出现（有界 ≤30s；超时返回 ok:false 不抛）。 */
export async function waitForPage(session: CdpSession, opts: WaitPageOptions = {}): Promise<WaitPageResult> {
  const start = Date.now();
  const sel = String(opts.selector ?? '').trim();
  const want = String(opts.text ?? '').trim();
  const clampMs = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, Math.round(v)));
  if (!sel && !want) {
    const raw = Number(opts.ms ?? 1000);
    const ms = Number.isFinite(raw) ? clampMs(raw, 0, 30000) : 1000;
    await sleep(ms);
    return { ok: true, waited_ms: Date.now() - start };
  }
  const timeout = Number.isFinite(Number(opts.timeoutMs ?? opts.ms ?? 10000))
    ? clampMs(Number(opts.timeoutMs ?? opts.ms ?? 10000), 100, 30000)
    : 10000;
  const poll = clampMs(Number(opts.pollMs ?? 250) || 250, 50, 2000);
  const deadline = start + timeout;
  do {
    const found = sel
      ? await evaluate<boolean>(session, `/* wa:wait */ (() => { ${WA_FRAME_PRELUDE} return !!waFind(${JSON.stringify(sel)}); })()`)
      : await evaluate<boolean>(session, `/* wa:wait */ (() => { ${WA_FRAME_PRELUDE}
          const want = ${JSON.stringify(want)};
          for (const { doc } of waDocs) {
            let els = [];
            try { els = [...doc.querySelectorAll('button,[role=button],a,div,span,p,li,h1,h2,h3,label,td,th')]; } catch { els = []; }
            for (const el of els) {
              const t = (el.innerText || el.getAttribute('aria-label') || '').replace(/\\s+/g, ' ').trim();
              if (t && t.includes(want)) return true;
            }
          }
          return false;
        })()`);
    if (found) return { ok: true, found: true, waited_ms: Date.now() - start };
    if (Date.now() >= deadline) break;
    await sleep(Math.min(poll, Math.max(1, deadline - Date.now())));
  } while (Date.now() < deadline);
  return { ok: false, found: false, waited_ms: Date.now() - start, reason: `等待超时（${timeout}ms）：${sel ? `selector=${sel}` : `text=${want}`}` };
}

const KEY_CODES: Record<string, { code: string; vk: number; text?: string }> = {
  Enter: { code: 'Enter', vk: 13, text: '\r' },
  Tab: { code: 'Tab', vk: 9 },
  Escape: { code: 'Escape', vk: 27 },
  Backspace: { code: 'Backspace', vk: 8 },
  PageDown: { code: 'PageDown', vk: 34 },
  PageUp: { code: 'PageUp', vk: 33 },
  ArrowDown: { code: 'ArrowDown', vk: 40 },
  ArrowUp: { code: 'ArrowUp', vk: 38 },
  Home: { code: 'Home', vk: 36 },
  End: { code: 'End', vk: 35 },
  Space: { code: 'Space', vk: 32, text: ' ' },
};

export interface KeyModifiers {
  meta?: boolean;
  ctrl?: boolean;
  shift?: boolean;
  alt?: boolean;
}

/** CDP 的修饰键位掩码：Alt=1 / Ctrl=2 / Meta=4 / Shift=8。 */
export function modifierMask(m?: KeyModifiers | null): number {
  return (m?.alt ? 1 : 0) | (m?.ctrl ? 2 : 0) | (m?.meta ? 4 : 0) | (m?.shift ? 8 : 0);
}

/**
 * 按一个功能键（只放行白名单键，不接受任意字符串）；可带修饰键（如 Meta+Enter 提交）。
 * 带修饰键时**不附 text**——否则 Enter 仍会插入换行，Cmd+Enter 会被当成普通回车。
 */
export async function pressKey(session: CdpSession, key: string, modifiers?: KeyModifiers | null): Promise<void> {
  const k = KEY_CODES[String(key ?? '')];
  if (!k) throw new Error(`不支持的按键：${key}（只允许 ${Object.keys(KEY_CODES).join(' / ')}）`);
  const mask = modifierMask(modifiers);
  const base = { key: String(key), code: k.code, windowsVirtualKeyCode: k.vk, modifiers: mask, ...(mask === 0 && k.text ? { text: k.text } : {}) };
  await session.send('Input.dispatchKeyEvent', { type: 'keyDown', ...base });
  await session.send('Input.dispatchKeyEvent', { type: 'keyUp', ...base, modifiers: mask, ...(mask === 0 && k.text ? { text: k.text } : {}) });
}
