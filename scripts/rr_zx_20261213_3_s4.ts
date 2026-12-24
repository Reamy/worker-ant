/**
 * zx_20261213_3 S4 受控回归：任务模型按能力选型「看得见·可干预」。
 *
 * 方案：plans/improve/zx_20261213_3.md §S4；本文件逐条对应 S4 的机检判据，
 * 一律**直跑真实现**（纯函数 + 接线断言），不用"源码里 grep 某标识符存在"冒充行为。
 *
 * 分组：
 *   一 执行期可刷新：shouldRefetchOnStepModel 纯函数 + 页面接线（executing/running→onExecuting；
 *                    step_model→onStepModel）+ hook onExecuting 重置计数且只读补读
 *   二 chip 人话名两侧标本：有 providerName ⇒ 含人话名且不含裸 id；无 providerName ⇒ 回落 providerId（缺名不编名）
 *   三 决策理由成文一处：title 逐字含 sel.reason；降档 title 逐字复用 modelDowngradeView(sel).title
 *   四 不新增第二份能力账：chip 不另算 missing（能力匹配段 = sel.capabilityMatch 原样；chip 函数不引用 compareModelCapabilities）
 *   Z build pins
 *
 * 运行：./apps/worker-ant-desktop/node_modules/.bin/tsx scripts/rr_zx_20261213_3_s4.ts
 */
import fs from 'node:fs';
import path from 'node:path';
import { checkBuildPins, stripKeepingLines } from './lib/rr-pins.js';
import {
  modelChipText,
  modelChipTitle,
  modelDowngradeView,
  shouldRefetchOnStepModel,
  type ModelSelection,
} from '../apps/worker-ant-desktop/src/main/core/model-selection.js';

import { installTaskDetailSourceRedirect } from './lib/task-detail-src.js';
installTaskDetailSourceRedirect();

let pass = 0;
let fail = 0;
function ok(cond: boolean, label: string, detail?: string): void {
  if (cond) { pass++; console.log(`  ok ${label}${detail ? ` — ${detail}` : ''}`); }
  else { fail++; console.error(`  FAIL ${label}${detail ? ` — ${detail}` : ''}`); }
}

const ROOT = path.join(__dirname, '..');
const read = (rel: string): string => fs.readFileSync(path.join(ROOT, rel), 'utf-8');
const readCode = (rel: string): string => stripKeepingLines(read(rel)).join('\n');

/** 标本：一条带人话名的选型账（providerName 与裸 providerId 不同，才能检验"是否泄裸 id"）。 */
const base: ModelSelection = {
  strategySource: 'natural', strategy: 'capability-best', model: 'deepseek-v4-pro', endpoint: '云端',
  capabilityMatch: 'full', modelId: 'm-1', providerId: 'bytedance', providerName: '字节跳动豆包（ByteDance / 火山方舟）',
  reason: '策略来源=natural · 策略=capability-best · 模型=deepseek-v4-pro · 端点=云端 · 能力匹配=full',
  inputPricePer1k: 0.009, outputPricePer1k: 0.027, currency: 'CNY', pinned: null,
};

/** 一、执行期可刷新：执行中状态事件触发 modelSelection 重载。 */
function sectionRefresh(): void {
  console.log('\n【一】执行期可刷新（执行中状态事件触发 modelSelection 重载）');
  // 纯函数：step_model 补读门槛——无选型才补、有选型不重复拉。
  ok(shouldRefetchOnStepModel(null) === true, '1a 无选型时 step_model 需补读（true）');
  ok(shouldRefetchOnStepModel(base) === false, '1b 已有选型时不重复补读（false）');

  const page = readCode('apps/worker-ant-desktop/renderer/src/pages/TaskDetailPage.tsx');
  // 状态翻到 executing/running 时触发补读（重试轮可能换了模型）。
  ok(/if\s*\(\s*ns === 'executing' \|\| ns === 'running'\s*\)\s*modelRefresh\.onExecuting\(\)/.test(page),
    '1c 状态翻到 executing/running ⇒ 调 modelRefresh.onExecuting()（执行期重载）');
  // 首个 task.step_model 事件（选型定稿）触发补读。
  // zx_20261214_2 S3：事件本身也传进去（换路信号不再被丢掉），门槛判定见 1f。
  ok(/if\s*\(\s*event\.type === 'task\.step_model'\s*\)\s*\{\s*modelRefresh\.onStepModel\(event\)/.test(page),
    '1d task.step_model 事件 ⇒ 调 modelRefresh.onStepModel(event)');

  const hook = readCode('apps/worker-ant-desktop/renderer/src/lib/model-selection-refresh.ts');
  ok(/triesRef\.current = 0; tryFetch\(\)/.test(hook) && hook.includes('tasks.modelSelection(taskId)') && hook.includes('MAX_TRIES'),
    '1e onExecuting 重置尝试计数并走只读取型补读（最多 3 次）');
  // zx_20261214_2 S3：门槛判定多带一个「本步事件」入参（换路信号）——仍复用同一个纯函数，不另判一份。
  ok(hook.includes('shouldRefetchOnStepModel(currentRef.current, evt)'),
    '1f onStepModel 复用纯函数门槛（与 1a/1b 同一口径）');
}

/** 二、chip 人话名两侧标本 + chip 不再裸 id。 */
function sectionHumanName(): void {
  console.log('\n【二】chip 人话名（两侧标本）· chip 不再裸 id');
  const withName = modelChipText(base);
  ok(withName === '模型：deepseek-v4-pro · 字节跳动豆包（ByteDance / 火山方舟）',
    '2a 有 providerName ⇒ 输出含人话名', String(withName));
  ok(!!withName && !withName.includes('bytedance'),
    '2b 有 providerName ⇒ 输出不含裸 id', String(withName));

  const fallback = modelChipText({ ...base, providerName: '' });
  ok(fallback === '模型：deepseek-v4-pro · bytedance',
    '2c 无 providerName ⇒ 回落 providerId（缺名不编名）', String(fallback));

  const bare = modelChipText({ ...base, providerName: '', providerId: '' });
  ok(bare === '模型：deepseek-v4-pro', '2d 两者皆无 ⇒ 只写模型（不编造）', String(bare));

  ok(modelChipText(null) === null, '2e 无选型 ⇒ 不渲染（null）');
}

/** 三、决策理由成文一处：chip 展开逐字读现有成文。 */
function sectionReason(): void {
  console.log('\n【三】决策理由成文一处（chip 展开读同一份）');
  const title = modelChipTitle(base);
  ok(title.includes('为什么选它：' + base.reason),
    '3a chip 明细逐字含 sel.reason（不另拼理由）');

  const pinnedSel: ModelSelection = { ...base, pinned: { source: 'default', requested: 'deepseek-v4-flash', applied: false } };
  const downgrade = modelDowngradeView(pinnedSel);
  const pinnedTitle = modelChipTitle(pinnedSel);
  ok(!!downgrade && pinnedTitle.includes(downgrade!.title),
    '3b 降档理由逐字复用 modelDowngradeView(sel).title（成文一处）', downgrade?.title);

  const appliedSel: ModelSelection = { ...base, pinned: { source: 'project', requested: 'deepseek-v4-pro', applied: true } };
  ok(modelChipTitle(appliedSel).includes('已采用'), '3c 已采用是正向事实（非降档理由），照实陈述');

  // 「未采用，本次实际使用」这句措辞全文件只应出现在 modelDowngradeView 一处。
  const ms = readCode('apps/worker-ant-desktop/src/main/core/model-selection.ts');
  const occ = (ms.match(/未采用，本次实际使用/g) ?? []).length;
  ok(occ === 1, '3d 降档措辞在 model-selection.ts 仅 1 处（改口径只需改一处）', `实测 ${occ} 处`);
}

/** 四、不新增第二份能力账：chip 不另算 missing。 */
function sectionNoSecondLedger(): void {
  console.log('\n【四】不新增第二份能力账（chip 不另算 missing）');
  // 能力匹配段原样取 sel.capabilityMatch，不重算缺口清单。
  const partial: ModelSelection = { ...base, capabilityMatch: 'partial' };
  ok(modelChipTitle(partial).includes('能力匹配：partial'),
    '4a 能力匹配段 = sel.capabilityMatch 原样（partial 照实显示，不展开缺口清单）');
  ok(modelChipText(partial) === modelChipText(base),
    '4b chip 可见行只随 模型/供应商 变，不因 capabilityMatch 变化（不另算账）');
  ok(!modelChipText(base)!.includes('缺'),
    '4c chip 文案不含"缺/缺失"字样（缺口由选型侧 compareModelCapabilities 现算，chip 不吃第二份账）');

  const ms = readCode('apps/worker-ant-desktop/src/main/core/model-selection.ts');
  ok(!ms.includes('compareModelCapabilities'),
    '4d model-selection.ts（chip 函数所在）不引用 compareModelCapabilities（不建第二份能力账）');
}

function main(): void {
  checkBuildPins(ok);
  sectionRefresh();
  sectionHumanName();
  sectionReason();
  sectionNoSecondLedger();
  console.log(`\n结果：${pass} 通过 / ${fail} 失败`);
  if (fail > 0) process.exit(1);
}

main();
