/**
 * zx_20261218_14 S3 受控复跑 —— 渲染层非侵入广告位与触发。
 *
 * 判据：
 *   T ad-trigger 纯助手：活动事件白名单、30s tick 节拍、mousemove 300ms 节流、路由解析与抑制路由。
 *   K 静态结构钉：AppLayout 只渲染一次 AdSlot；AdCard 具备 role/aria/赞助标注/关闭 aria/主题 token/
 *     无裸十六进制/无 dangerouslySetInnerHTML/无直接 fetch/尊重 reduced-motion；useAdSlot 三调用与首启延迟；
 *     LicenseSection 读 ads.getState 写 ads.setEnabled；ipc.ts 五个方法齐；组件唯一根。
 * 纪律：断言文案不含失败字形。
 */
import fs from 'node:fs';
import path from 'node:path';
import {
  AD_ACTIVITY_EVENTS,
  AD_AUTO_HIDE_MS,
  AD_FIRST_TICK_DELAY_MS,
  AD_IDLE_RETURN_HIDE_MS,
  AD_MOUSEMOVE_THROTTLE_MS,
  AD_TICK_INTERVAL_MS,
  isAdActivityEvent,
  isSuppressedAdRoute,
  routePathOf,
  shouldThrottleMousemove,
  shouldTick,
} from '../apps/worker-ant-desktop/renderer/src/lib/ad-trigger.js';

let pass = 0;
let fail = 0;
function ok(cond: boolean, label: string, detail?: string): void {
  if (cond) { pass++; console.log(`  PASS ${label}${detail ? ` — ${detail}` : ''}`); }
  else { fail++; console.error(`  FAIL ${label}${detail ? ` — ${detail}` : ''}`); }
}
function eq<T>(got: T, want: T, label: string): void {
  ok(got === want, label, `got=${JSON.stringify(got)} want=${JSON.stringify(want)}`);
}

const root = path.join(__dirname, '..');
const read = (rel: string): string => fs.readFileSync(path.join(root, rel), 'utf-8');

console.log('\n【T】纯助手（节拍 / 活动 / 路由）');
ok(isAdActivityEvent('pointerdown') && isAdActivityEvent('keydown') && isAdActivityEvent('mousemove'), 'T-1 活动事件白名单命中');
ok(!isAdActivityEvent('click') && !isAdActivityEvent('scroll') && !isAdActivityEvent('blur'), 'T-2 白名单外事件不算活动');
ok(AD_ACTIVITY_EVENTS.includes('wheel') && AD_ACTIVITY_EVENTS.includes('touchstart'), 'T-3 wheel/touchstart 在册');
ok(shouldTick(10_000, Number.NEGATIVE_INFINITY) === true, 'T-4 首次 tick 允许');
ok(shouldTick(100_000, 100_000 - (AD_TICK_INTERVAL_MS - 1)) === false, 'T-5 未到 30s 节拍不 tick');
ok(shouldTick(100_000, 100_000 - AD_TICK_INTERVAL_MS) === true, 'T-6 满 30s 允许 tick');
ok(shouldThrottleMousemove(1000, 1000 - (AD_MOUSEMOVE_THROTTLE_MS - 1)) === true, 'T-7 mousemove 300ms 内节流');
ok(shouldThrottleMousemove(1000, 1000 - AD_MOUSEMOVE_THROTTLE_MS) === false, 'T-8 满 300ms 放行');
eq(routePathOf('#/tasks/1?x=1'), '/tasks/1', 'T-9 hash 去查询串');
eq(routePathOf('#/'), '/', 'T-10 根路由');
eq(routePathOf(''), '/', 'T-11 空 hash ⇒ 根');
ok(isSuppressedAdRoute('/login') && isSuppressedAdRoute('/onboarding') && isSuppressedAdRoute('/preferences-wizard'), 'T-12 登录/引导路由抑制');
ok(!isSuppressedAdRoute('/tasks') && !isSuppressedAdRoute('/'), 'T-13 业务路由不抑制');
ok(AD_FIRST_TICK_DELAY_MS === 60_000 && AD_AUTO_HIDE_MS === 30_000 && AD_IDLE_RETURN_HIDE_MS === 3000, 'T-14 首启 60s / 自动收起 30s / 回归收起 3s');

console.log('\n【K】静态结构钉');
const appLayout = read('apps/worker-ant-desktop/renderer/src/components/AppLayout.tsx');
const adCard = read('apps/worker-ant-desktop/renderer/src/components/AdCard.tsx');
const adSlot = read('apps/worker-ant-desktop/renderer/src/components/AdSlot.tsx');
const useAd = read('apps/worker-ant-desktop/renderer/src/lib/useAdSlot.ts');
const licSec = read('apps/worker-ant-desktop/renderer/src/components/settings/LicenseSection.tsx');
const ipc = read('apps/worker-ant-desktop/renderer/src/lib/ipc.ts');

ok((appLayout.match(/<AdSlot\s*\/>/g) || []).length === 1 && appLayout.includes("import AdSlot from './AdSlot'"), 'K-1 AppLayout 恰渲染一次 AdSlot');
ok(adSlot.includes('useAdSlot') && adSlot.includes('<AdCard'), 'K-2 AdSlot 组合 hook 与卡组件');
ok(adCard.includes('role="complementary"') && adCard.includes('aria-label="赞助内容"'), 'K-3 卡具备互补角色与赞助标注');
ok(adCard.includes('aria-label="关闭赞助内容"') && adCard.includes('关闭赞助内容'), 'K-4 关闭按钮有可读 aria-label/title');
ok(!/<style\b/.test(adCard) && !/style=\{\{/.test(adCard), 'K-5 卡组件不写内联样式表（只用 token）');
ok(adCard.includes('bg-surface') && adCard.includes('border-line') && adCard.includes('text-ink') && adCard.includes('text-ink-mute') && adCard.includes('bg-accent') && adCard.includes('text-paper'), 'K-6 只用既有 @theme token 类');
ok(!/#[0-9a-fA-F]{3,8}\b/.test(adCard), 'K-7 无裸十六进制色');
ok(!/dangerouslySetInnerHTML\s*=/.test(adCard) && !/dangerouslySetInnerHTML\s*=/.test(adSlot), 'K-8 无 dangerouslySetInnerHTML');
ok(!/\bfetch\s*\(/.test(adCard) && !/\bfetch\s*\(/.test(useAd) && !/\bfetch\s*\(/.test(adSlot), 'K-9 渲染层不直接 fetch');
ok(/motion-reduce:/.test(adCard), 'K-10 尊重 prefers-reduced-motion（motion-reduce 变体）');
ok(/ads\.tick\(/.test(useAd) && /ads\.dismiss\(/.test(useAd) && /ads\.open\(/.test(useAd), 'K-11 hook 调 ads.tick / ads.dismiss / ads.open');
ok(useAd.includes('AD_FIRST_TICK_DELAY_MS') && useAd.includes('AD_AUTO_HIDE_MS') && useAd.includes('AD_IDLE_RETURN_HIDE_MS'), 'K-12 hook 使用共享节拍常量');
ok(/passive:\s*true/.test(useAd) && useAd.includes('document.addEventListener'), 'K-13 活动监听 passive');
ok(/adsState\.adsRelevant/.test(licSec) && /adsApi\.getState\(\)/.test(licSec) && /adsApi\.setEnabled\(/.test(licSec), 'K-14 设置页读 ads:getState 写 ads:setEnabled');
ok(licSec.includes('显示赞助内容（社区版）') && licSec.includes('当前档位不展示赞助内容'), 'K-15 社区档开关与付费档说明上屏');
ok(/export const ads = \{/.test(ipc) && /tick:/.test(ipc) && /open:/.test(ipc) && /dismiss:/.test(ipc) && /getState:/.test(ipc) && /setEnabled:/.test(ipc), 'K-16 ipc.ts ads 组五个方法齐');
// 广告组件唯一根：只有 AdSlot 引用 AdCard 且只有 AppLayout 引用 AdSlot
const allTsx = [
  'renderer/src/components/AdCard.tsx',
  'renderer/src/components/AdSlot.tsx',
  'renderer/src/components/AppLayout.tsx',
  'renderer/src/pages/TaskDetailPage.tsx',
  'renderer/src/pages/DashboardPage.tsx',
].map((p) => [p, read('apps/worker-ant-desktop/' + p)] as const);
ok(allTsx.filter(([, s]) => s.includes("from './AdCard'") || s.includes("from '../components/AdCard'")).length === 1, 'K-17 只有 AdSlot 引用 AdCard');
ok(allTsx.filter(([, s]) => s.includes('<AdSlot')).length === 1, 'K-18 只有 AppLayout 渲染 AdSlot');

console.log(`\n[rr_zx_20261218_14_s3] ${pass} passed, ${fail} failed`);
if (fail > 0) process.exit(1);
