/**
 * zx_20261220_1 S2：桌面内受控收银台窗口（面包多商品页）。
 *
 * 边界：
 *   · 只允许 mbd.pub 的 https 链接（与 `core/purchase-skus.ts::isAllowedCheckoutUrl` 同一把尺）；
 *   · 渲染层无 Node 能力：`contextIsolation:true, nodeIntegration:false, sandbox:true, webSecurity:true`，
 *     不注入 preload（支付页不需要任何工蚁能力）；
 *   · 页面内新窗口/跳转出 mbd.pub 一律拦下，https 外链交系统浏览器；
 *   · 工蚁不读取、不采集、不转发任何支付凭证。系统浏览器打开作为兜底。
 */
import { BrowserWindow, shell } from 'electron';
import { isAllowedCheckoutUrl } from './core/purchase-skus.js';

let checkoutWindow: BrowserWindow | null = null;

export interface OpenCheckoutResult {
  ok: boolean;
  code?: 'INVALID_CHECKOUT_URL' | 'OPEN_FAILED';
  message?: string;
}

export function openPurchaseWindow(parent: BrowserWindow | null, url: string): OpenCheckoutResult {
  if (!isAllowedCheckoutUrl(url)) {
    return { ok: false, code: 'INVALID_CHECKOUT_URL', message: '收银台仅允许 mbd.pub 域名的 https 链接' };
  }
  try {
    if (checkoutWindow && !checkoutWindow.isDestroyed()) {
      checkoutWindow.focus();
      return { ok: true };
    }
    const win = new BrowserWindow({
      ...(parent && !parent.isDestroyed() ? { parent } : {}),
      width: 520,
      height: 760,
      minWidth: 420,
      minHeight: 600,
      autoHideMenuBar: true,
      title: '购买授权 · 面包多',
      webPreferences: {
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        webSecurity: true,
      },
    });
    checkoutWindow = win;
    win.on('closed', () => {
      if (checkoutWindow === win) checkoutWindow = null;
    });
    win.webContents.setWindowOpenHandler(({ url: target }) => {
      if (isAllowedCheckoutUrl(target)) {
        void shell.openExternal(target);
      }
      return { action: 'deny' };
    });
    win.webContents.on('will-navigate', (event, target) => {
      if (!isAllowedCheckoutUrl(target)) {
        event.preventDefault();
        if (/^https:\/\//i.test(target)) void shell.openExternal(target);
      }
    });
    void win.loadURL(url).catch((err) => {
      console.warn('[purchase-window] 加载收银台失败：', (err as Error)?.message || String(err));
    });
    return { ok: true };
  } catch (e) {
    return { ok: false, code: 'OPEN_FAILED', message: (e as Error)?.message || String(e) };
  }
}

/** 系统浏览器兜底（同样只放行 mbd.pub https）。 */
export async function openExternalCheckout(url: string): Promise<OpenCheckoutResult> {
  if (!isAllowedCheckoutUrl(url)) {
    return { ok: false, code: 'INVALID_CHECKOUT_URL', message: '收银台仅允许 mbd.pub 域名的 https 链接' };
  }
  try {
    await shell.openExternal(url);
    return { ok: true };
  } catch (e) {
    return { ok: false, code: 'OPEN_FAILED', message: (e as Error)?.message || String(e) };
  }
}

export function closePurchaseWindow(): void {
  if (checkoutWindow && !checkoutWindow.isDestroyed()) checkoutWindow.close();
  checkoutWindow = null;
}
