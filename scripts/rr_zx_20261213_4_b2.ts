/**
 * zx_20261213_4 B2 受控回归：首屏「当前模型」——供应商人话名 / chip 成文 / 执行期实时刷新接线（F1/F2）。
 *
 * 分组：
 *   A chip 成文：人话名优先、缺名回落 id、无供应商只写模型；title 含端点/策略/能力/理由
 *   B sanitize：providerName 保留；旧账无此键 ⇒ 空串（不编名）
 *   C 写入/接线：exec-model-select 存 providerName；ANS `/optimal` 回 provider_name；
 *                `task:modelSelection` IPC 与渲染层 step_model 补读同源
 *   Z build pins
 *
 * 运行：./apps/worker-ant-desktop/node_modules/.bin/tsx scripts/rr_zx_20261213_4_b2.ts
 */
import fs from 'node:fs';
import path from 'node:path';
import { checkBuildPins, stripKeepingLines } from './lib/rr-pins.js';
import { modelChipText, modelChipTitle, sanitizeModelSelection, type ModelSelection } from '../apps/worker-ant-desktop/src/main/core/model-selection.js';
import { providerNameOf } from '../apps/ans-server/src/services/recommended-config.js';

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

const base: ModelSelection = {
  strategySource: 'natural', strategy: 'capability-best', model: 'deepseek-v4-pro', endpoint: '云端',
  capabilityMatch: 'full', modelId: 'm-1', providerId: 'bytedance', providerName: '字节跳动豆包（ByteDance / 火山方舟）',
  reason: '策略来源=natural · 策略=capability-best · 模型=deepseek-v4-pro · 端点=云端 · 能力匹配=full',
  inputPricePer1k: 0.009, outputPricePer1k: 0.027, currency: 'CNY', pinned: null,
};

function sectionA(): void {
  console.log('\n【A】chip 成文');
  ok(modelChipText(base) === '模型：deepseek-v4-pro · 字节跳动豆包（ByteDance / 火山方舟）', 'A1 供应商人话名优先', String(modelChipText(base)));
  ok(modelChipText({ ...base, providerName: '' }) === '模型：deepseek-v4-pro · bytedance', 'A2 缺人话名回落 id', String(modelChipText({ ...base, providerName: '' })));
  ok(modelChipText({ ...base, providerName: '', providerId: '' }) === '模型：deepseek-v4-pro', 'A3 两样都没有只写模型', String(modelChipText({ ...base, providerName: '', providerId: '' })));
  ok(modelChipText(null) === null, 'A4 无选型 ⇒ 不渲染');
  const title = modelChipTitle(base);
  ok(title.includes('端点：云端') && title.includes('策略：capability-best') && title.includes('能力匹配：full'), 'A5 title 含端点/策略/能力匹配', title.split('\n')[0]);
  ok(title.includes('为什么选它：'), 'A6 title 含选择理由');
  const pinnedTitle = modelChipTitle({ ...base, pinned: { source: 'default', requested: 'deepseek-v4-flash', applied: false } });
  ok(pinnedTitle.includes('未采用') && pinnedTitle.includes('deepseek-v4-flash'), 'A7 指定未采用在 title 里说清', pinnedTitle.split('\n').pop());
}

function sectionB(): void {
  console.log('\n【B】sanitize 保留 providerName');
  const s = sanitizeModelSelection({ ...base });
  ok(s?.providerName === base.providerName, 'B1 providerName 原样保留', String(s?.providerName));
  const old = sanitizeModelSelection({ strategySource: 'natural', strategy: 'x', model: 'm', endpoint: '云端', capabilityMatch: 'full' });
  ok(old?.providerName === '', 'B2 旧账无此键 ⇒ 空串（不编名）', JSON.stringify(old?.providerName));
  ok(old?.providerId === '', 'B3 旧账无 providerId ⇒ 空串');
}

function sectionC(): void {
  console.log('\n【C】写入与接线');
  const exec = readCode('apps/worker-ant-desktop/src/main/core/exec-model-select.ts');
  ok(/providerName: String\(modelResult\.provider_name \?\? ''\)/.test(exec), 'C1 选型落账带 providerName');
  const ans = readCode('apps/ans-server/src/routes/optimal-model.ts');
  ok(/provider_name: providerNameOf\(getRecommendedConfig\(\), result\.primary\.provider_id\)/.test(ans), 'C2 ANS 主模型回 provider_name');
  ok(/provider_name: providerNameOf\(getRecommendedConfig\(\), e\.provider_id\)/.test(ans), 'C3 ANS 降级链一跳同样带 provider_name');
  ok(providerNameOf({ providers: [{ id: 'bytedance', name: '字节', base_url: '', website: '', protocol: '', api_key_guide: null }], models: [], use_cases: [] }, 'bytedance') === '字节', 'C4 providerNameOf 按目录取名');
  ok(providerNameOf({ providers: [], models: [], use_cases: [] }, 'self-hosted') === null, 'C5 目录外 ⇒ null（不拿 id 冒充）');

  const ipc = readCode('apps/worker-ant-desktop/src/main/ipc/project.ipc.ts');
  ok(ipc.includes("ipcMain.handle('task:modelSelection'"), 'C6 新增只读取型 IPC');
  ok(/sanitizeModelSelection\(ctx\?\.model_selection \?\? null\)/.test(ipc), 'C7 IPC 与 task:get 同一 sanitize 真源');
  const lib = readCode('apps/worker-ant-desktop/renderer/src/lib/ipc.ts');
  ok(/modelSelection: \(id: string\) =>/.test(lib) && lib.includes("'task:modelSelection'"), 'C8 渲染层 API 接线');
  const page = readCode('apps/worker-ant-desktop/renderer/src/pages/TaskDetailPage.tsx');
  const hook = readCode('apps/worker-ant-desktop/renderer/src/lib/model-selection-refresh.ts');
  // zx_20261214_2 S3：页面把事件本身交给补读判定（onStepModel(event)），断言由「空参调用」放宽为「带事件调用」。
  ok(page.includes('useModelSelectionRefresh') && /modelRefresh\.onStepModel\(/.test(page), 'C9 页面在 step_model 事件触发补读（实现已抽出，守页面行数棘轮）');
  ok(hook.includes('tasks.modelSelection(taskId)') && hook.includes('MAX_TRIES'), 'C9b 补读实现在 hook：只读取型 + 最多 3 次');
  ok(page.includes('modelChipText(modelSelection)'), 'C10 chip 文案走同一成文函数');
  ok(page.includes('modelTitle: modelChipTitle(modelSelection)') && readCode('apps/worker-ant-desktop/renderer/src/components/task/TaskToolsFold.tsx').includes('title={tools.modelTitle'), 'C11 chip 明细同源（进折叠摘要 title）');
  const bar = readCode('apps/worker-ant-desktop/renderer/src/components/task/FirstScreenBar.tsx');
  ok(bar.includes('title={modelChipTitle || modelChip}'), 'C12 FirstScreenBar 用明细做 title');
}

function main(): void {
  checkBuildPins(ok);
  sectionA();
  sectionB();
  sectionC();
  console.log(`\n结果：${pass} 通过 / ${fail} 失败`);
  if (fail > 0) process.exit(1);
}

main();
