import React from 'react';
import ReactDOM from 'react-dom/client';
import { HashRouter } from 'react-router-dom';
import App from './App';
import { ActivityProvider } from './lib/activity';
import ToastProvider from './lib/toast';
import ErrorBoundary from './components/ErrorBoundary';
// zx_20261127_10 UI-5：统一 Dialog 的宿主（与 Toast 并列，只挂一次）。
import { DialogHost } from './lib/dialog';
import { initTheme } from './lib/theme';
// S6（方案 §4.3.4）：把 main → preload 的唯一事件通道接到 renderer 的 store，并起全局唯一 60s 兜底。
//   只在这里装一次（模块级，早于任何页面组件挂载 ⇒ 页面首帧就能读到 getSnapshot）。
import { installAppEventBridge } from './lib/appEvents';
import { installChunkRecovery } from './lib/chunkRecovery';
import './index.css';
// zx_20261128_3 P3：暗色 token 独立引入（见该文件头注释）。
import './dark.css';

// zx_20261122_1 M5「夜·度」：渲染前先定主题（同步读 localStorage；DB 校正异步，不阻塞首屏）。
initTheme();

// S6：装事件桥（唯一通道订阅 + 唯一 60s 兜底）。非 Electron 环境（浏览器调试）里是空操作，不影响渲染。
installAppEventBridge();
// zx_20261220_4 S3：懒加载 chunk 失效自恢复（vite:preloadError / unhandledrejection → 冷却内重载一次）。
installChunkRecovery();

// zx_20260904_7 白屏排查：全局未捕获错误/未处理 Promise → 上报 main(diag:renderError 落库)
function reportRenderError(err: unknown, url?: string): void {
  try {
    const e = err as { message?: string; stack?: string };
    const payload = { url: url || (typeof location !== 'undefined' ? location.hash : ''), message: String(e?.message ?? err), stack: String(e?.stack ?? '') };
    console.error('[render-global]', payload);
    void window.electronAPI?.invoke('diag:renderError', payload).catch(() => {});
  } catch { /* ignore */ }
}
window.addEventListener('error', (ev) => { reportRenderError(ev.error || ev.message, ev.filename); });
window.addEventListener('unhandledrejection', (ev) => { reportRenderError(ev.reason); });

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <HashRouter>
      <ActivityProvider>
        <ToastProvider>
          <ErrorBoundary>
            <App />
            <DialogHost />
          </ErrorBoundary>
        </ToastProvider>
      </ActivityProvider>
    </HashRouter>
  </React.StrictMode>,
);
