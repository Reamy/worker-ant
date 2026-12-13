/**
 * zx_20261212_2 B4 受控回归：项目编辑两套表单（F6）。
 *
 * 病根（2026-12-12 实测）：
 *   · 详情页 rhythm 初始值是 9/18/2，且只在 `if (c.rhythm)` 时重置 ⇒ 项目本无节奏时，打开编辑
 *     只改个名字再保存，就会写进一个 9–18 的调度窗口（S1/S2 因此被搁置）；跨项目还会串值。
 *   · 详情页自治模式写 `semi`，列表页写 `supervised`，同一状态两个字符串。
 *   · 详情页缺 backlog 字段，两处保存语义不一致。
 *
 * 纪律：renderer 纯源码形状断言（无 DOM），`checkBuildPins(ok)`；文案不含失败字形。
 */
import fs from 'node:fs';
import { checkBuildPins } from './lib/rr-pins.js';

let pass = 0;
let fail = 0;
function ok(cond: boolean, label: string, detail?: string): void {
  if (cond) { pass++; console.log(`  ok ${label}${detail ? ` — ${detail}` : ''}`); }
  else { fail++; console.error(`  FAIL ${label}${detail ? ` — ${detail}` : ''}`); }
}

const DETAIL = 'apps/worker-ant-desktop/renderer/src/pages/ProjectDetailPage.tsx';
const LIST = 'apps/worker-ant-desktop/renderer/src/pages/ProjectsPage.tsx';

function main(): void {
  checkBuildPins(ok);
  const detail = fs.readFileSync(DETAIL, 'utf8');
  const list = fs.readFileSync(LIST, 'utf8');

  console.log('\n【A】详情页：缺省未设，不写默认节奏');
  ok(detail.includes("useState({ activeHourStart: '', activeHourEnd: '', maxConcurrency: '' })"),
    'A1 rhythm 初始值为空（未设）');
  ok(!detail.includes("useState({ activeHourStart: '9', activeHourEnd: '18'"), 'A2 旧的 9/18/2 初值已移除');
  ok(detail.includes('setRhythmForm({') && detail.includes('c.rhythm?.activeHourStart == null'),
    'A3 缺节奏时也显式重置（不沿用上个项目）');
  ok(detail.includes('body.rhythm = Object.keys(rhythm).length > 0 ? rhythm : undefined'),
    'A4 未设节奏不提交 rhythm');

  console.log('\n【B】详情页：自治模式与 backlog 对齐列表页');
  ok(detail.includes('<option value="supervised">半自动</option>'), 'B1 详情页写 supervised');
  ok(!detail.includes('<option value="semi">'), 'B2 详情页不再写 semi');
  ok(detail.includes("p.autonomous_mode === 'semi' ? 'supervised'"), 'B3 存量 semi 读取时映射为 supervised');
  ok(detail.includes('backlogForm') && detail.includes('Array.isArray(c.backlog)'),
    'B4 详情页可读写 backlog');
  ok(list.includes('<option value="supervised">') && list.includes('form.backlog'),
    'B5 列表页仍用 supervised 且有 backlog');

  console.log('\n【C】详情页：名称必填，与列表页一致');
  ok(detail.includes('disabled={!form.name || !cronValid}'), 'C1 空名称不可保存');

  console.log(`\n汇总：${pass} 通过 / ${fail} 失败`);
  if (fail > 0) process.exit(1);
}

main();
