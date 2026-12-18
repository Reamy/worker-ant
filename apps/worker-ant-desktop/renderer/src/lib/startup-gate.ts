/**
 * zx_20261218_8：启动加载页的「完整播一轮动画」闸（零依赖纯函数，rr 直跑真实现）。
 *
 * 需求：启动动画至少完整播放一次；播完时若鉴权/首启已就绪 ⇒ 进主界面；未就绪 ⇒ 继续循环等待。
 */
export function shouldHoldStartup(ready: boolean, introDone: boolean): boolean {
  return !ready || !introDone;
}

/**
 * 视频兜底放行时长：正常取视频实长 +1.5s 余量（覆盖加载/解码抖动）；时长未知/非法回落 6500ms，
 * 防自动播放被拒或视频损坏把启动页卡死（宁可少看动画，不可开不了机）。
 */
export function introSafetyMs(durationSec: number | undefined): number {
  const d = Number(durationSec);
  return Number.isFinite(d) && d > 0 ? Math.ceil(d * 1000) + 1500 : 6500;
}
