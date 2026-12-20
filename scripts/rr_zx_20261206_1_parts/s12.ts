import fs from 'node:fs';
import path from 'node:path';
import type { RrHarness } from '../rr_zx_20261206_1.js';
import { stripKeepingLines } from '../lib/rr-pins.js';

/**
 * S12「首屏次序与三问条」静态接线：
 *   ① 暂停/策略横幅在动作条之上——暂停态渲染序 = 横幅 → 三问条 → 动作条；
 *   ② 三问答案由 main 纯函数 `decideFirstScreen` 统一口径（页面只喂事实），条体抽成 `FirstScreenBar`；
 *   ③ 两枚只读事实 chip（`本机执行` / `账：真实累计`）与 `未采集` 兜底在册。
 *
 * 说明：本套件钉的是**JSX 源码次序**（段外动作区的静态顺序），与 S10 的纯函数口径互补；
 * 运行时 `compareDocumentPosition` / `getBoundingClientRect` 属 GUI 目视面，不在本机检套件内。
 */
export function runS12(h: RrHarness): void {
  console.log('\n=== S12 首屏次序与三问条 ===');

  const pagePath = path.join(h.root, h.A, 'renderer/src/pages/TaskDetailPage.tsx');
  const barPath = path.join(h.root, h.A, 'renderer/src/components/task/FirstScreenBar.tsx');
  const page = stripKeepingLines(fs.readFileSync(pagePath, 'utf-8')).join('\n');
  const bar = fs.readFileSync(barPath, 'utf-8');

  // ── 1. 次序：暂停/策略横幅在 NextActionBar 之前 ──────────────────────────
  const iPauseBanner = page.indexOf('<PolicyPauseBanner');
  const iNextBar = page.indexOf('<NextActionBar');
  h.ok(iPauseBanner > 0, '策略暂停横幅 <PolicyPauseBanner 在册（暂停态动作点）');
  h.ok(iPauseBanner > 0 && iNextBar > 0 && iPauseBanner < iNextBar,
    'PolicyPauseBanner 排在 NextActionBar 之前（理由先于动作）', `pause=${iPauseBanner} next=${iNextBar}`);
  const iRenderPause = page.indexOf('{pauseBanner}');
  h.ok(iRenderPause > 0 && iRenderPause < iNextBar, '暂停横幅渲染点 {pauseBanner} 在动作条之前', `render=${iRenderPause} next=${iNextBar}`);
  // 暂停态才渲染（横幅 → 三问条 → 动作条）；非暂停态为 null ⇒ 三问条 → 动作条
  // zx_20261208_4 S1：`isPaused` 是 `statusView.flags` 对 `task.status === 'paused'` 的同一派生（唯一真源）。
  h.ok(/const pauseBanner = statusView\.flags\.isPaused && !awaitingInput \?/.test(page), '暂停横幅由 task.status===\'paused\' && !awaitingInput 门控');
  h.ok(page.includes('policyResume ? ('), '政策暂停分支（policyResume）同处横幅变量内');
  h.ok(page.includes('附言并恢复'), '非政策暂停兜底横幅（附言并恢复）同处横幅变量内');

  // ── 2. 三问口径接线 ─────────────────────────────────────────────────────
  h.ok(page.includes("from '../../../src/main/core/task-first-screen.js'"), '页面引 task-first-screen（三问唯一真源）');
  h.ok((page.match(/decideFirstScreen\(/g) ?? []).length >= 1, '页面以 decideFirstScreen(...) 计算三问答案');
  h.ok(page.includes('buildTaskHeadlineView(') && page.includes('firstScreen,'), '答案经 firstScreen 传入单一投影');
  h.ok(page.includes('<TaskHeadlineCard '), '首屏状态卡由 TaskHeadlineCard 组件挂载（页内不手写第二套）');
  const iFirstScreen = page.indexOf('<TaskHeadlineCard');
  h.ok(iFirstScreen > 0 && iFirstScreen < iNextBar, '三问条排在动作条之前（其他态 三问条 → 动作条）', `bar=${iFirstScreen} next=${iNextBar}`);
  h.ok(bar.includes('data-first-screen'), '首屏条有稳定锚点 data-first-screen');
  for (const label of ['这是什么', '到哪一步', '要不要你动手']) {
    h.ok(bar.includes(label), `三问行含标签「${label}」`);
  }
  h.ok(/needYou\.tone === 'act' \? 'text-accent' : answer\.needYou\.tone === 'warn' \? 'text-warn'/.test(bar),
    'needYou 行按 tone 着色（act=accent / warn=warn / 其余 ink；同屏 accent 仅此一处）');

  // ── 3. 两枚事实 chip + 未采集兜底 ───────────────────────────────────────
  h.ok(page.includes("'本机执行'"), 'chip 文案「本机执行」在册');
  h.ok(page.includes("'账：真实累计'"), 'chip 文案「账：真实累计」在册');
  // zx_20261206_1 目视修：兜底文案带 chip 名（执行：未采集 / 账：未采集），不再是无主语的「未采集」。
  const uncollected = page.match(/'(?:执行|账)：未采集'/g) ?? [];
  h.ok(uncollected.length >= 2, '取不到时回「执行：未采集 / 账：未采集」（两处带名兜底）', `命中 ${uncollected.length} 处`);
  h.ok(!page.includes('状态正常'), '首屏不写「状态正常」这类填充词冒充不可判（取不到即未采集）');
}
