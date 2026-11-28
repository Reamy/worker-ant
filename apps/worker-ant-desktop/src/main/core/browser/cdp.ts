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

/** 当前页的 URL / 标题 / 正文（正文截断，避免把整页塞进上下文）。 */
export async function pageInfo(session: CdpSession, maxText = 12000): Promise<PageInfo> {
  const limit = Math.max(1000, Math.min(30000, Math.floor(maxText)));
  return await evaluate<PageInfo>(
    session,
    `(() => { const b = document.body; return { url: location.href, title: document.title, text: (b ? b.innerText : '').slice(0, ${limit}) }; })()`,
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
    `/* wa:close */ (() => {
      const labels = ['关闭', '取消', 'close', 'cancel', 'Close', 'Cancel', '×'];
      const cands = [...document.querySelectorAll('button,[role=button],[aria-label]')].filter((el) => {
        const a = (el.getAttribute('aria-label') || '').trim();
        const t = (el.innerText || '').trim();
        if (!labels.some((x) => a === x || t === x)) return false;
        const r = el.getBoundingClientRect();
        return r.width > 0 && r.height > 0;
      });
      const el = cands.sort((a, b) => {
        const ra = a.getBoundingClientRect(); const rb = b.getBoundingClientRect();
        return ra.width * ra.height - rb.width * rb.height;
      })[0];
      if (!el) return null;
      const b = el.getBoundingClientRect();
      return { x: b.left + b.width / 2, y: b.top + b.height / 2, text: (el.getAttribute('aria-label') || el.innerText || '').trim().slice(0, 40) };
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
}

/**
 * 元素中心点 + 可见文本（找不到 / 零尺寸 ⇒ 抛错，不点空）。
 *
 * 两种 selector：
 *   · CSS（缺省）；
 *   · `text=下一步` —— 按**可见文本/aria-label 精确匹配**，取面积最小的可见元素（避开包住它的容器）。
 *     平台按钮常无稳定 class，文本选择器比猜 CSS 稳；发布词表仍会检查 `text=发送` 这类串。
 */
export async function elementCenter(session: CdpSession, selector: string): Promise<ClickTarget> {
  const sel = String(selector ?? '').trim();
  if (!sel) throw new Error('缺少 selector');
  if (sel.startsWith('text=')) {
    const want = sel.slice('text='.length).trim();
    if (!want) throw new Error('text= 后缺少文本');
    const hit = await evaluate<ClickTarget | null>(
      session,
      `/* wa:text */ (() => {
        const want = ${JSON.stringify(want)};
        const cands = [...document.querySelectorAll('button,[role=button],a,div,span')].filter((el) => {
          const t = (el.innerText || el.getAttribute('aria-label') || '').replace(/\\s+/g, ' ').trim();
          if (!t || t !== want) return false;
          const r = el.getBoundingClientRect();
          return r.width > 0 && r.height > 0;
        });
        const el = cands.sort((a, b) => {
          const ra = a.getBoundingClientRect(); const rb = b.getBoundingClientRect();
          return ra.width * ra.height - rb.width * rb.height;
        })[0];
        if (!el) return null;
        const b = el.getBoundingClientRect();
        return { x: b.left + b.width / 2, y: b.top + b.height / 2, text: (el.innerText || el.getAttribute('aria-label') || '').trim().slice(0, 120) };
      })()`,
    );
    if (!hit) throw new Error(`找不到文本为「${want}」的可点击元素`);
    return hit;
  }
  const r = await evaluate<ClickTarget | null>(
    session,
    `(() => { const el = document.querySelector(${JSON.stringify(sel)}); if (!el) return null;
      const b = el.getBoundingClientRect(); if (b.width <= 0 || b.height <= 0) return null;
      const t = (el.innerText || el.getAttribute('aria-label') || el.value || '').trim().slice(0, 120);
      return { x: b.left + b.width / 2, y: b.top + b.height / 2, text: t }; })()`,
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
export async function setFileInputFiles(session: CdpSession, selector: string, absPath: string): Promise<void> {
  const sel = String(selector ?? '').trim();
  if (!sel) throw new Error('缺少 selector');
  const r = await session.send<{ result?: { objectId?: string } }>('Runtime.evaluate', {
    expression: `document.querySelector(${JSON.stringify(sel)})`,
    returnByValue: false,
  });
  const objectId = r.result?.objectId;
  if (!objectId) throw new Error(`找不到文件输入控件：${sel}`);
  await session.send('DOM.enable', {});
  await session.send('DOM.setFileInputFiles', { objectId, files: [absPath] });
}

export interface FillResult {
  /** 读回文本包含输入开头 ⇒ 认为成功。 */
  ok: boolean;
  mode: FillMode;
  expectedHead: string;
  /** 读回的文本开头（≤60 字，**只用于判成败**，不记全文）。 */
  actualHead: string;
}

/** 读回元素当前文本（input/textarea 取 value；contenteditable 取 innerText）。 */
export async function readElementText(session: CdpSession, selector: string): Promise<{ found: boolean; text: string }> {
  const sel = String(selector ?? '').trim();
  if (!sel) return { found: false, text: '' };
  const r = await evaluate<{ text: string } | null>(
    session,
    `/* wa:read */ (() => { const el = document.querySelector(${JSON.stringify(sel)}); if (!el) return null;
      const t = el.value ?? el.innerText ?? el.textContent ?? '';
      return { text: String(t).slice(0, 4000) }; })()`,
  );
  return r ? { found: true, text: r.text } : { found: false, text: '' };
}

/**
 * 聚焦 + 全选 + 插入文本，并**读回验证**。富文本编辑器（contenteditable）主路径失败时回落到
 * `document.execCommand('insertText')`（部分 Lexical/ProseMirror 只认这条）。
 * 返回读回结果，由调用方如实告诉模型"填没填进去"——不把"点了 focus"当成"写成功了"。
 */
export async function fillSelector(session: CdpSession, selector: string, text: string): Promise<FillResult> {
  const sel = String(selector ?? '').trim();
  if (!sel) throw new Error('缺少 selector');
  const desc = await evaluate<{ tagName?: string; isContentEditable?: boolean; role?: string; type?: string } | null>(
    session,
    `/* wa:describe */ (() => { const el = document.querySelector(${JSON.stringify(sel)}); if (!el) return null;
      return { tagName: el.tagName, isContentEditable: el.isContentEditable === true, role: el.getAttribute('role') || '', type: el.getAttribute('type') || '' }; })()`,
  );
  if (!desc) throw new Error(`找不到可输入元素：${sel}`);
  const mode = fillModeFor(desc);
  const ok = await evaluate<boolean>(
    session,
    `(() => { const el = document.querySelector(${JSON.stringify(sel)}); if (!el) return false; el.focus(); return true; })()`,
  );
  if (!ok) throw new Error(`找不到可输入元素：${sel}`);

  // 真机冒烟暴露：textarea/contenteditable 里的换行在 innerText 中仍是 `\n`，
  //   若只把期望侧压成空格再 `includes`，会把"已写入"判成失败 → 回落 execCommand 再写一遍（重复）。
  //   故**两侧同一把尺**（空白归一后比较），并用"期望全文"而不是截断头做包含判断。
  const normalize = (s: string): string => s.replace(/\s+/g, ' ').trim();
  const expected = normalize(String(text ?? ''));
  const head = expected.slice(0, 20);
  const readBack = async (): Promise<FillResult> => {
    const r = await readElementText(session, sel);
    const hit = !expected || (r.found && normalize(r.text).includes(expected));
    return { ok: hit, mode, expectedHead: head, actualHead: r.text.slice(0, 60) };
  };

  await selectAll(session);
  await session.send('Input.insertText', { text: String(text ?? '') });
  await sleep(120);
  const first = await readBack();
  if (first.ok) return first;

  // 回落：execCommand（部分富文本编辑器只认这条）
  await evaluate<boolean>(
    session,
    `/* wa:exec */ (() => { const el = document.querySelector(${JSON.stringify(sel)}); if (!el) return false;
      el.focus(); try { document.execCommand('insertText', false, ${JSON.stringify(String(text ?? ''))}); } catch { return false; } return true; })()`,
  );
  await sleep(120);
  return await readBack();
}

/** 向当前焦点处插入文本（不替换、不聚焦——调用方先用 fill/click 定位）。 */
export async function typeText(session: CdpSession, text: string): Promise<void> {
  await session.send('Input.insertText', { text: String(text ?? '') });
}

const KEY_CODES: Record<string, { code: string; vk: number; text?: string }> = {
  Enter: { code: 'Enter', vk: 13, text: '\r' },
  Tab: { code: 'Tab', vk: 9 },
  Escape: { code: 'Escape', vk: 27 },
  Backspace: { code: 'Backspace', vk: 8 },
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
