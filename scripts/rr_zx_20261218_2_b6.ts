/**
 * zx_20261218_2 B6 受控回归 —— 任务详情「指定模型」修复（用户反馈）：
 *   ① 留空点「指定模型」不再误报「已保存」（以实际写入 target 判文案；无更改时按钮禁用）；
 *   ② 任务指定模型可**从 ANS 模型目录选择**（与建单 ModelRecommendField 同一目录来源），
 *      目录读不到时保留手动输入兜底并如实提示；当前值不在目录时保留为选项；
 *   ③ 同型留空误报文案在 ProjectDetailPage 一并修复（两处同源检查）。
 *
 * 纪律：静态读真源（剥注释）＋ checkBuildPins；断言文案不含失败字形。
 */
import fs from 'node:fs';
import path from 'node:path';
import { checkBuildPins, stripKeepingLines } from './lib/rr-pins.js';

let pass = 0;
let fail = 0;
function ok(cond: boolean, label: string, detail?: string): void {
  if (cond) { pass++; console.log(`  ok ${label}${detail ? ` — ${detail}` : ''}`); }
  else { fail++; console.error(`  FAIL ${label}${detail ? ` — ${detail}` : ''}`); }
}

const root = path.join(__dirname, '..');
const A = 'apps/worker-ant-desktop';
const read = (rel: string): string => stripKeepingLines(fs.readFileSync(path.join(root, rel), 'utf-8')).join('\n');

function main(): void {
  console.log('\n【K】构建钉');
  checkBuildPins(ok);

  console.log('\n【A】TaskModelOverrideCard：可选择的模型目录 + 留空不再误报已保存');
  const card = read(`${A}/renderer/src/components/task/TaskModelOverrideCard.tsx`);
  {
    ok(card.includes("ansProxy.get<AnsModelRow[]>('/api/v1/models?limit=500')") &&
       card.includes("ansProxy.get<AnsProviderRow[]>('/api/v1/models/providers')"),
      'A-1 从 ANS 模型目录取模型与供应商（与建单 ModelRecommendField 同源）');
    ok(card.includes('<select') && card.includes('data-model-override-select') &&
       card.includes('value={draft}') && card.includes('onChange={(e) => setDraft(e.target.value)}'),
      'A-2 ★任务模型改为下拉选择（select 绑定 draft）');
    ok(card.includes('不指定（跟随项目/全局默认/自动）'), 'A-3 下拉首项=不指定（清空回落到项目/全局/自动）');
    ok(card.includes('catalogOptions.map(') && card.includes('m.name'), 'A-4 选项来自模型目录行（值为模型名，覆盖按模型名匹配）');
    // zx_20261218_12 S6 按更强形状改钉：下拉条件 =「有可用候选 || 有被隐藏的不可用行」（全不可用时也出下拉，只有「不指定」+如实提示，
    //   不出空 option 列表）；加载中 / 目录读不到 / 目录为空仍走手动输入兜底。
    ok(card.includes('catalogOptions.length > 0 || catalogHidden > 0') && card.includes('<input') &&
       card.includes('模型目录加载中…（可手动输入模型名）'),
      'A-5 目录不可用/加载中保留手动输入兜底（全不可用时出下拉而非空 option 列表）');
    ok(card.includes('模型目录读不到（可手动输入模型名）') && card.includes('catalogErr'),
      'A-6 目录读不到如实提示（不编候选）');
    ok(card.includes('当前覆盖值若不在目录里') || card.includes('extras.push({ name: cur'), 'A-7 当前值不在目录时保留为选项（不显示空白）');
    // 回执文案：以实际写入值判定
    ok(card.includes('const target = next === undefined ? (draft.trim() || null)') &&
       card.includes("fb.ok(target === null ? '已清除任务指定模型（回落项目指定 > 全局默认 > 自动）' : `任务指定模型已保存：${target}`)"),
      'A-8 ★回执按实际写入的 target 判定（留空=清除 ⇒ 说已清除；有值才说已保存）');
    ok(!card.includes('fb.ok(next === null'), 'A-9 ★旧误报形状（用原始实参 next 判文案）已移除');
    ok(card.includes('const unchanged = nextDraftIsUnchanged(draft, current)') &&
       card.includes('disabled={saving || unchanged}'),
      'A-10 ★未更改时保存按钮禁用（留空点不了「设置成功」）');
    ok(card.includes('清除指定') && card.includes('saveOverride(null)'), 'A-11 清除指定按钮仍可用（显式清除）');
    ok(card.includes('pinnedSourceLabel') && card.includes('tasks.modelOverride.get(') && card.includes('tasks.modelOverride.set('),
      'A-12 既有责任/读写通道不变');
  }

  console.log('\n【B】ProjectDetailPage：同型留空误报文案同步修复');
  const proj = read(`${A}/renderer/src/pages/ProjectDetailPage.tsx`);
  {
    ok(proj.includes('const target = next === undefined ? (modelDraft.trim() || null)') &&
       proj.includes("fb.ok(target === null ? '已清除项目指定模型' : '项目指定模型已保存')"),
      'B-1 ★项目指定模型保存回执也按 target 判定（清空=清除，不再误报已保存）');
    ok(!proj.includes("fb.ok(next === null ? '已清除项目指定模型'"), 'B-2 旧误报形状已移除');
  }

  console.log('\n【C】同源核对：目录端点与建单选择器一致');
  const field = read(`${A}/renderer/src/components/task/ModelRecommendField.tsx`);
  {
    ok(field.includes("ansProxy.get<AnsModelRow[]>('/api/v1/models?limit=500')") &&
       card.includes("ansProxy.get<AnsModelRow[]>('/api/v1/models?limit=500')"),
      'C-1 任务详情与建单两处都读 `/models?limit=500`（同一 ANS 目录源）');
    ok(field.includes("ansProxy.get<AnsProviderRow[]>('/api/v1/models/providers')") &&
       card.includes("ansProxy.get<AnsProviderRow[]>('/api/v1/models/providers')"),
      'C-2 两处都读 `/models/providers` 补供应商名（不另起第二份目录来源）');
  }

  console.log(`\n[rr_zx_20261218_2_b6] ${pass} passed, ${fail} failed`);
  if (fail > 0) process.exit(1);
}

main();
