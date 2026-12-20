/**
 * zx_20261219_2 S6：**活库访问守卫**——rr / 自动化脚本**默认不打开** `data/worker-ant-server.db`
 * 或 `data/ans-server.db`（防 WAL `-shm` map SIGBUS：三次主进程闪退的已知触发源是测试/外部进程在
 * 桌面运行时打开活库）。
 *
 * 约定：
 *   · 只有显式 `RR_ALLOW_LIVE_DB=1`（`pnpm rr:all --allow-live-db` 会设置并给出停桌面提醒）才允许打开活库；
 *   · 其余情况（缺省 / '0' / 其它值）⇒ 调用方应打印 `liveDbSkipLine(...)` 并**如实跳过**该旁证段，
 *     不得把跳过写成通过、不得编造数据；
 *   · 纯函数、零依赖，rr 与普通脚本共用同一把尺（一个词一个用法）。
 */
export const LIVE_DB_OPT_IN_ENV = 'RR_ALLOW_LIVE_DB';

export function liveDbAccessAllowed(env: Record<string, string | undefined> = process.env): boolean {
  return String(env?.[LIVE_DB_OPT_IN_ENV] ?? '').trim() === '1';
}

export function liveDbSkipLine(what: string): string {
  return `  ↷ 跳过（活库未授权）：${what} 默认不打开活库（防 WAL -shm SIGBUS）；需 --allow-live-db / ${LIVE_DB_OPT_IN_ENV}=1 且先停桌面`;
}
