import React from 'react';
import { isChunkLoadError } from '../lib/chunkRecovery';

interface EBState { error: Error | null; url: string; copied: boolean }
/**
 * 顶层错误边界（zx_20260904_7 白屏排查；zx_20261220_4 S3 友好错误页）：
 * 渲染期异常不再白屏——用一句话说明发生了什么（chunk 失效 vs 其它错误），主按钮「重新加载」，
 * 原始 message/stack 收进默认折叠的「诊断信息」并可直接复制；仍上报 main（diag:renderError 落库）。
 */
export default class ErrorBoundary extends React.Component<{ children: React.ReactNode }, EBState> {
  state: EBState = { error: null, url: '', copied: false };

  static getDerivedStateFromError(error: Error): Partial<EBState> {
    return { error, url: (typeof location !== 'undefined' ? location.hash : ''), copied: false };
  }

  componentDidCatch(error: Error, info: React.ErrorInfo): void {
    console.error('[ErrorBoundary]', error, info.componentStack);
    try {
      void window.electronAPI?.invoke('diag:renderError', {
        url: (typeof location !== 'undefined' ? location.hash : ''),
        message: String(error?.message ?? error),
        stack: String(error?.stack ?? '') + '\n' + String(info?.componentStack ?? ''),
      }).catch(() => {});
    } catch { /* 上报失败忽略 */ }
  }

  copyDiag = (): void => {
    const e = this.state.error;
    if (!e) return;
    const text = `${String(e.message ?? e)}\n\n${String(e.stack ?? '')}`;
    try {
      void navigator.clipboard?.writeText(text).then(() => this.setState({ copied: true })).catch(() => {});
    } catch { /* 剪贴板不可用：忽略 */ }
  };

  render(): React.ReactNode {
    if (!this.state.error) return this.props.children;
    const chunk = isChunkLoadError(this.state.error.message);
    return (
      <div className="min-h-screen flex flex-col items-center justify-center bg-paper text-ink p-6">
        <div className="w-full max-w-2xl rounded-xl border border-line bg-surface p-6">
          <p className="text-lg font-semibold">{chunk ? '页面资源已更新' : '页面出了点问题'}</p>
          <p className="mt-1 text-sm text-ink-mute">{chunk ? '请重新加载以继续使用。' : '已记录诊断信息，可重新加载重试。'}</p>
          <p className="mt-1 text-xs text-ink-mute">路由：{this.state.url || '/'}</p>
          <div className="mt-5 flex items-center gap-3">
            <button
              type="button"
              onClick={() => { this.setState({ error: null, copied: false }); try { window.location.reload(); } catch { /* ignore */ } }}
              className="px-5 py-2 rounded-lg bg-accent text-sidebar-ink text-sm font-medium"
            >重新加载</button>
            <button
              type="button"
              onClick={this.copyDiag}
              className="px-4 py-2 rounded-lg border border-line text-sm text-ink-soft"
            >{this.state.copied ? '已复制诊断信息' : '复制诊断信息'}</button>
          </div>
          <details className="mt-4 text-xs text-ink-mute">
            <summary className="cursor-pointer select-none">诊断信息</summary>
            <pre className="mt-2 max-h-60 overflow-auto rounded-lg border border-line bg-paper p-3 text-ink-soft whitespace-pre-wrap break-all">{this.state.error.message}</pre>
            <pre className="mt-2 max-h-40 overflow-auto rounded-lg border border-line bg-paper p-3 text-ink-mute whitespace-pre-wrap break-all">{this.state.error.stack}</pre>
          </details>
        </div>
      </div>
    );
  }
}
