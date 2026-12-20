/**
 * zx_20261220_4 S3 回归 —— 桌面界面懒加载失效自恢复与友好错误页。
 *
 * 覆盖：
 *   A `isChunkLoadError`：三种 chunk 文案命中；普通错误/null 不命中；
 *   B `classifyChunkRecovery`：冷却窗内/外的 reload↔suppressed 两侧；非 chunk 错误不处理；
 *     storage=null / getItem 抛错 / setItem 抛错 的内存兜底（同页不循环）；注入时钟不依赖真实墙钟；
 *   C `installChunkRecovery`：假 win 派发 `vite:preloadError` / `unhandledrejection`：
 *     首次 chunk 错误调 reload 并上报 diag；冷却内第二个 chunk 错误不再 reload；非 chunk 不 reload；
 *   D 静态接线：main.tsx 装监听；App.tsx 30 处 lazy 全走 lazyWithChunkRecovery；lazyWithChunkRecovery
 *     用 isChunkLoadError + classifyChunkRecovery；ErrorBoundary 友好文案/折叠诊断/语义类/无旧裸色；
 *     TaskDetailPage.tsx 行数 ≤2777。
 * 纪律：断言文案不含失败字形；零网络。
 */
import fs from 'node:fs';
import path from 'node:path';
import {
  CHUNK_RECOVERY_COOLDOWN_MS,
  CHUNK_RECOVERY_STORAGE_KEY,
  isChunkLoadError,
  classifyChunkRecovery,
  installChunkRecovery,
  type ChunkRecoveryStorage,
  type ChunkRecoveryWindow,
} from '../apps/worker-ant-desktop/renderer/src/lib/chunkRecovery.js';

let pass = 0;
let fail = 0;
function ok(cond: boolean, label: string, detail?: string): void {
  if (cond) { pass++; console.log(`  ok ${label}${detail ? ` — ${detail}` : ''}`); }
  else { fail++; console.error(`  FAIL ${label}${detail ? ` — ${detail}` : ''}`); }
}
function eq(actual: unknown, expect: unknown, label: string): void {
  const a = JSON.stringify(actual); const e = JSON.stringify(expect);
  ok(a === e, label, `${a} vs ${e}`);
}
const root = path.join(__dirname, '..');
const read = (rel: string): string => fs.readFileSync(path.join(root, rel), 'utf-8');

function mapStorage(): ChunkRecoveryStorage & { data: Map<string, string> } {
  const data = new Map<string, string>();
  return {
    data,
    getItem: (k) => (data.has(k) ? data.get(k)! : null),
    setItem: (k, v) => { data.set(k, v); },
  };
}

function main(): void {
  console.log('\n【A】isChunkLoadError');
  {
    eq(isChunkLoadError('Failed to fetch dynamically imported module: file:///x/Page-abc.js'), true, 'A-1 Vite 动态导入失败文案命中');
    eq(isChunkLoadError(new Error('Failed to fetch dynamically imported module: file:///x.js')), true, 'A-2 Error 对象同文案命中');
    eq(isChunkLoadError('Importing a module script failed.'), true, 'A-3 Safari/WebKit 文案命中');
    eq(isChunkLoadError('error loading dynamically imported module'), true, 'A-4 Firefox 文案命中');
    eq(isChunkLoadError('TypeError: x is not a function'), false, 'A-5 普通错误不误判');
    eq([isChunkLoadError(null), isChunkLoadError(undefined), isChunkLoadError('')], [false, false, false], 'A-6 null/undefined/空串不命中');
  }

  console.log('\n【B】classifyChunkRecovery 冷却与兜底');
  {
    eq(CHUNK_RECOVERY_COOLDOWN_MS, 60_000, 'B-1 冷却常量 60s');
    eq(CHUNK_RECOVERY_STORAGE_KEY, 'wa.chunk_recovery_at', 'B-2 存储键名唯一');
    const st = mapStorage();
    const base = 100_000_000;
    eq(classifyChunkRecovery({ error: 'Failed to fetch dynamically imported module', storage: st, now: () => base }), 'reload', 'B-3 首次 chunk 错误 ⇒ reload');
    eq(st.data.get(CHUNK_RECOVERY_STORAGE_KEY), String(base), 'B-4 写入当前时刻');
    eq(classifyChunkRecovery({ error: 'Failed to fetch dynamically imported module', storage: st, now: () => base + 10_000 }), 'suppressed', 'B-5 冷却内 +10s ⇒ suppressed（不循环刷新）');
    eq(classifyChunkRecovery({ error: 'Failed to fetch dynamically imported module', storage: st, now: () => base + 60_001 }), 'reload', 'B-6 超过冷却窗 +60.001s ⇒ 再次 reload');
    eq(st.data.get(CHUNK_RECOVERY_STORAGE_KEY), String(base + 60_001), 'B-7 时间戳更新为新时刻');

    const st2 = mapStorage();
    eq(classifyChunkRecovery({ error: new Error('普通渲染错误'), storage: st2, now: () => 150_000_000 }), 'suppressed', 'B-8 非 chunk 错误 ⇒ suppressed');
    eq(st2.data.size, 0, 'B-9 非 chunk 错误不写存储');

    // storage=null → 内存标记（不依赖真实墙钟）
    const m1 = 200_000_000;
    eq(classifyChunkRecovery({ error: 'Failed to fetch dynamically imported module', storage: null, now: () => m1 }), 'reload', 'B-10 storage=null 首次 reload（内存兜底）');
    eq(classifyChunkRecovery({ error: 'Failed to fetch dynamically imported module', storage: null, now: () => m1 + 5_000 }), 'suppressed', 'B-11 storage=null 冷却内 suppressed');
    eq(classifyChunkRecovery({ error: 'Failed to fetch dynamically imported module', storage: null, now: () => m1 + 61_000 }), 'reload', 'B-12 storage=null 超窗再次 reload');

    // getItem 抛错 → 内存兜底
    const badRead: ChunkRecoveryStorage = { getItem: () => { throw new Error('denied'); }, setItem: () => {} };
    const m2 = 300_000_000;
    eq(classifyChunkRecovery({ error: 'Failed to fetch dynamically imported module', storage: badRead, now: () => m2 }), 'reload', 'B-13 getItem 抛错 ⇒ 首次 reload');
    eq(classifyChunkRecovery({ error: 'Failed to fetch dynamically imported module', storage: badRead, now: () => m2 + 1_000 }), 'suppressed', 'B-14 getItem 抛错 ⇒ 冷却内 suppressed');

    // setItem 抛错 → 内存兜底，不因写不进而重复 reload
    const badWrite: ChunkRecoveryStorage = { getItem: () => null, setItem: () => { throw new Error('quota'); } };
    const m3 = 400_000_000;
    eq(classifyChunkRecovery({ error: 'Failed to fetch dynamically imported module', storage: badWrite, now: () => m3 }), 'reload', 'B-15 setItem 抛错 ⇒ 首次 reload');
    eq(classifyChunkRecovery({ error: 'Failed to fetch dynamically imported module', storage: badWrite, now: () => m3 + 2_000 }), 'suppressed', 'B-16 setItem 抛错 ⇒ 冷却内仍 suppressed（内存标记生效）');
  }

  console.log('\n【C】installChunkRecovery 假窗口事件');
  {
    const listeners = new Map<string, Array<(ev: unknown) => void>>();
    let reloads = 0;
    const diags: Array<{ channel: string; payload: unknown }> = [];
    const win: ChunkRecoveryWindow = {
      location: { hash: '#/tasks/abc', reload: () => { reloads++; } },
      addEventListener: (type, l) => { const arr = listeners.get(type) ?? []; arr.push(l); listeners.set(type, arr); },
      removeEventListener: (type, l) => { listeners.set(type, (listeners.get(type) ?? []).filter((x) => x !== l)); },
      electronAPI: { invoke: (channel, payload) => { diags.push({ channel, payload }); return Promise.resolve({ ok: true }); } },
    };
    const emit = (type: string, ev: unknown): void => { for (const l of listeners.get(type) ?? []) l(ev); };
    const uninstall = installChunkRecovery(win);
    let prevented = false;
    emit('vite:preloadError', { detail: new Error('Failed to fetch dynamically imported module: file:///a.js'), preventDefault: () => { prevented = true; } });
    eq(reloads, 1, 'C-1 preloadError 首次触发 reload 一次');
    eq(prevented, true, 'C-2 调用了 preventDefault');
    ok(diags.length === 1 && diags[0]?.channel === 'diag:renderError' && JSON.stringify(diags[0]?.payload).includes('[chunk-recovery:reload]'),
      'C-3 经 diag:renderError 上报并带恢复判据', JSON.stringify(diags[0] ?? null));

    emit('unhandledrejection', { reason: new Error('Failed to fetch dynamically imported module: file:///b.js') });
    eq(reloads, 1, 'C-4 冷却窗内第二个 chunk 错误不再 reload（不循环）');
    ok(diags.length === 2 && JSON.stringify(diags[1]?.payload).includes('[chunk-recovery:suppressed]'), 'C-5 冷却内错误同样上报 suppressed');

    emit('unhandledrejection', { reason: new Error('普通运行时错误') });
    eq(reloads, 1, 'C-6 非 chunk rejection 不 reload');
    eq(diags.length, 2, 'C-7 非 chunk rejection 不额外上报');
    uninstall();
    eq((listeners.get('vite:preloadError') ?? []).length, 0, 'C-8 卸载移除监听');
  }

  console.log('\n【D】静态接线');
  {
    const main = read('apps/worker-ant-desktop/renderer/src/main.tsx');
    ok(/import \{ installChunkRecovery \} from '\.\/lib\/chunkRecovery'/.test(main), 'D-1 main.tsx 引入 installChunkRecovery');
    ok(/installChunkRecovery\(\);/.test(main), 'D-2 main.tsx 调用 installChunkRecovery()');
    const bridgeAt = main.indexOf('installAppEventBridge();');
    const recoverAt = main.indexOf('installChunkRecovery();');
    ok(bridgeAt >= 0 && recoverAt > bridgeAt, 'D-3 恢复监听在事件桥之后、渲染前安装');

    const app = read('apps/worker-ant-desktop/renderer/src/App.tsx');
    eq((app.match(/= lazyWithChunkRecovery\(\(\) => import\(/g) ?? []).length, 30, 'D-4 App.tsx 30 个懒路由全部走 lazyWithChunkRecovery');
    eq((app.match(/= lazy\(\(\) => import\(/g) ?? []).length, 0, 'D-5 App.tsx 无残留裸 lazy(');
    ok(/import \{ lazyWithChunkRecovery \} from '\.\/lib\/lazyWithChunkRecovery'/.test(app), 'D-6 App.tsx 引入包装器');
    ok(!/\blazy\b/.test(app.slice(0, app.indexOf('\n\n'))), 'D-7 App.tsx 不再从 react 引入裸 lazy');

    const lazyW = read('apps/worker-ant-desktop/renderer/src/lib/lazyWithChunkRecovery.ts');
    ok(/isChunkLoadError/.test(lazyW) && /classifyChunkRecovery/.test(lazyW) && /new Promise<never>/.test(lazyW),
      'D-8 lazyWithChunkRecovery 用同一判据并在 reload 时返回挂起 Promise');

    const eb = read('apps/worker-ant-desktop/renderer/src/components/ErrorBoundary.tsx');
    ok(/isChunkLoadError/.test(eb), 'D-9 ErrorBoundary 使用 isChunkLoadError');
    for (const word of ['页面资源已更新', '页面出了点问题', '重新加载', '诊断信息', '复制诊断信息']) {
      ok(eb.includes(word), `D-10 错误页含「${word}」`);
    }
    const det = eb.indexOf('<details');
    const stackAt = eb.indexOf('error.stack');
    ok(det >= 0 && stackAt > det, 'D-11 stack 位于折叠的诊断信息 <details> 内');
    ok(!/#fafafa|#c0392b|#2f6fed|#f7f7f7/i.test(eb), 'D-12 不再使用旧内联硬编码色值');
    ok(/bg-paper/.test(eb) && /text-ink/.test(eb) && /bg-surface/.test(eb), 'D-13 使用既有语义 token 类');
    ok(/diag:renderError/.test(eb), 'D-14 保留 diag:renderError 上报');

    const detailLines = read('apps/worker-ant-desktop/renderer/src/pages/TaskDetailPage.tsx').split('\n').length;
    ok(detailLines <= 2777, 'D-15 TaskDetailPage.tsx 行数仍 ≤2777', `lines=${detailLines}`);
  }

  console.log(`\n汇总：pass=${pass} fail=${fail}`);
  if (fail > 0) process.exit(1);
}

main();
