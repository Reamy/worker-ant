/**
 * zx_20261209_2 S2 受控回归：模型降档的首屏可见视图（F2）。
 *
 * 病根（zx_20261209_1 F2）：指定 `deepseek-v4-flash` 不在可用端点 → 自动回落 `glm-5.3`，
 *   `ModelSelection.pinned.applied=false` 已如实记录，但界面只在折叠详情里可见。
 * 治法：`modelDowngradeView()` 纯函数产出显著徽标视图；页面按 `pinned.applied` 驱动。
 * 纪律：断言文案不含成功/失败字形；只读真实现。
 */
import fs from 'node:fs';
import path from 'node:path';
import { checkBuildPins } from './lib/rr-pins.js';
import { modelDowngradeView, type ModelSelection } from '../apps/worker-ant-desktop/src/main/core/model-selection.js';

import { installTaskDetailSourceRedirect } from './lib/task-detail-src.js';
installTaskDetailSourceRedirect();

let pass = 0;
let fail = 0;
function ok(cond: boolean, label: string, detail?: string): void {
  if (cond) { pass++; console.log(`  ok ${label}${detail ? ` — ${detail}` : ''}`); }
  else { fail++; console.error(`  FAIL ${label}${detail ? ` — ${detail}` : ''}`); }
}
const eq = (actual: unknown, expect: unknown, label: string): void =>
  ok(JSON.stringify(actual) === JSON.stringify(expect), label, `${JSON.stringify(actual)} vs ${JSON.stringify(expect)}`);

const ROOT = path.join(__dirname, '..');

function sel(over: Partial<ModelSelection> = {}): ModelSelection {
  return {
    strategySource: 'natural',
    strategy: 'capability-best',
    model: 'glm-5.3',
    endpoint: '云端',
    capabilityMatch: 'full',
    reason: '策略来源=natural · 策略=capability-best · 模型=glm-5.3 · 端点=云端 · 能力匹配=full',
    inputPricePer1k: null,
    outputPricePer1k: null,
    currency: null,
    pinned: null,
    ...over,
  };
}

function main(): void {
  console.log('\n【S2】模型降档首屏视图');
  checkBuildPins(ok);

  // 1) 指定未采用 ⇒ 返回降档视图（requested → actual）
  {
    const v = modelDowngradeView(sel({ pinned: { source: 'default', requested: 'deepseek-v4-flash', applied: false } }));
    ok(v !== null, 'S2-1 指定未采用 ⇒ 有未采用视图');
    // zx_20261212_2 B10（F20）：只陈述「未采用」，不预设降档——实际可能更强。
    eq(v?.label, '指定模型未采用', 'S2-2 徽标文案（中性）');
    ok(!String(v?.title).includes('降档'), 'S2-2b 悬浮说明不预设“降档”');
    eq(v?.requested, 'deepseek-v4-flash', 'S2-3 请求模型如实');
    eq(v?.actual, 'glm-5.3', 'S2-4 实际模型如实');
    ok(!!v?.title.includes('deepseek-v4-flash') && !!v?.title.includes('glm-5.3'), 'S2-5 悬浮说明含 requested→actual');
    ok(!!v?.title.includes('全局默认'), 'S2-6 悬浮说明标指定来源');
  }

  // 2) 已在用 / 未指定 / 无记录 ⇒ 不冒充降档
  ok(modelDowngradeView(sel({ pinned: { source: 'project', requested: 'deepseek-v4-flash', applied: true } })) === null, 'S2-7 指定已采用 ⇒ 不显示降档');
  ok(modelDowngradeView(sel({ pinned: null })) === null, 'S2-8 未指定 ⇒ 不显示降档');
  ok(modelDowngradeView(null) === null, 'S2-9 无选型记录 ⇒ 不显示降档');
  ok(modelDowngradeView(sel({ pinned: { source: 'resume', requested: 'glm-5.3', applied: false } })) === null, 'S2-10 requested===actual ⇒ 不冒充降档');

  // 3) 静态接线：页面按 pinned.applied 渲染显著徽标（非折叠区）
  {
    const page = fs.readFileSync(path.join(ROOT, 'apps/worker-ant-desktop/renderer/src/pages/TaskDetailPage.tsx'), 'utf-8');
    ok(page.includes('modelDowngradeView'), 'S2-11 TaskDetailPage 引用 modelDowngradeView');
    ok(page.includes('data-first-screen-badge="model-downgraded"'), 'S2-12 渲染首屏徽标 data-first-screen-badge=model-downgraded');
    const importLine = /import\s*\{[^}]*modelDowngradeView[^}]*\}\s*from\s*'[^']*model-selection\.js'/.exec(page);
    ok(!!importLine, 'S2-13 从 main/core/model-selection 同源引入');
  }

  console.log(`\n汇总：${pass} 通过 / ${fail} 失败`);
  if (fail > 0) process.exit(1);
}

main();
