import { createRequire } from 'node:module';
import type { HttpAdapter, HttpRequestHandle, HttpResponseLike } from './resumable-download.js';

/**
 * zx_20261205_1「续」：用 Electron `net` 实现续传所需的 HTTP 适配器。
 *
 * 为什么不用 node:https：
 * - Electron `net` 走 Chromium 网络栈，**尊重系统代理/PAC**；国内用户多半靠代理访问 GitHub，
 *   换成 node:https 会绕过它。
 * - 与 electron-updater 使用同一个 session（调用方传 `autoUpdater.netSession`），
 *   连接/鉴权/代理行为保持一致。
 *
 * 为什么手动跟 302：GitHub 资产会 302 到约 1 小时过期的签名地址。每次 `request()` 都必须从
 * **原始 URL** 起跳（`resumable-download.ts` 的约定），签名地址只在内存里活一次；过期后重试
 * 自然拿到新签名。跨域跳转时 `Range` 等请求头原样保留。
 */

const MAX_REDIRECTS = 10;

interface ElectronRequestLike {
  on(event: 'response', cb: (res: ElectronResponseLike) => void): void;
  on(event: 'error', cb: (err: Error) => void): void;
  on(
    event: 'redirect',
    cb: (statusCode: number, method: string, redirectUrl: string) => void,
  ): void;
  abort(): void;
  end(): void;
}

interface ElectronResponseLike {
  statusCode: number;
  headers: Record<string, string | string[]>;
  on(event: 'data', cb: (chunk: Buffer) => void): void;
  on(event: 'end', cb: () => void): void;
  on(event: 'error', cb: (err: Error) => void): void;
  pause?(): void;
  resume?(): void;
}

interface ElectronNetLike {
  request(opts: Record<string, unknown>): ElectronRequestLike;
}

const nodeRequire = createRequire(import.meta.url);

function electronNet(): ElectronNetLike {
  const mod = nodeRequire('electron') as { net?: ElectronNetLike };
  if (typeof mod?.net?.request !== 'function') {
    throw new Error('当前运行环境没有 Electron net（仅在桌面主进程内可用）');
  }
  return mod.net;
}

function makeHandle(): {
  handle: HttpRequestHandle;
  emitResponse: (res: HttpResponseLike) => void;
  emitError: (err: Error) => void;
} {
  const listeners: {
    response: ((res: HttpResponseLike) => void)[];
    error: ((err: Error) => void)[];
  } = { response: [], error: [] };

  return {
    handle: {
      abort: () => {},
      on(event, cb) {
        if (event === 'response') listeners.response.push(cb as (res: HttpResponseLike) => void);
        else listeners.error.push(cb as (err: Error) => void);
      },
    },
    emitResponse: (res) => {
      for (const cb of listeners.response) cb(res);
    },
    emitError: (err) => {
      for (const cb of listeners.error) cb(err);
    },
  };
}

/**
 * @param session 传 `autoUpdater.netSession`，与更新器共用 Chromium session/代理设置。
 */
export function createElectronNetAdapter(session: unknown): HttpAdapter {
  return {
    request({ url, headers, method = 'GET' }) {
      let aborted = false;
      let current: ElectronRequestLike | null = null;
      const { handle, emitResponse, emitError } = makeHandle();

      const go = (target: string, redirects: number): void => {
        if (aborted) return;
        const req = electronNet().request({
          url: target,
          method,
          headers,
          redirect: 'manual',
          session,
        });
        current = req;
        req.on('redirect', (_statusCode, _method, redirectUrl) => {
          req.abort();
          if (redirects >= MAX_REDIRECTS) {
            emitError(new Error(`重定向超过 ${MAX_REDIRECTS} 次`));
            return;
          }
          // 从新地址重发，headers（含 Range）原样保留。
          go(redirectUrl, redirects + 1);
        });
        req.on('response', (res) => {
          emitResponse(res as unknown as HttpResponseLike);
        });
        req.on('error', (err) => {
          if (!aborted) emitError(err);
        });
        req.end();
      };

      go(url, 0);

      return {
        abort() {
          aborted = true;
          try {
            current?.abort();
          } catch {
            /* 已结束 */
          }
        },
        on(event, cb) {
          if (event === 'response') handle.on('response', cb as (res: HttpResponseLike) => void);
          else handle.on('error', cb as (err: Error) => void);
        },
      };
    },
  };
}
