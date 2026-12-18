/**
 * zx_20261215_2 S5 受控回归：同源约束加固——rr 派生校验跟随 + 渲染层标签 UI 同步。
 *
 * 病根（方案 §S5 / `task-archetype.ts` 顶部警句）：**新增枚举值须穷举全部读取谓词**。
 *   S4 把能力闭集扩到 13 值（+`ui`/`design`）、ANS 目录打标、桌面映射换真标；本碑把「所有读闭集的地方」
 *   逐一对齐并钉死：桌面派生校验（rr 直跑 `deriveModelCapabilities`）、ANS 取值域（派生自真源）、
 *   renderer 能力标签（引 `MODEL_CAPABILITY_META.label`，不手抄第二份词表）。
 *
 * 判据分五组（全部走生产真实现 + 静态读源，不手抄等价物）：
 *   A 闭集 13 值自证 + 派生真标（`ui → ui,vision`、`design → design,vision`；负标本：不再借 `code`/`reasoning`）
 *   B ANS 侧取值域仍派生自真源（不另立第二份词表）
 *   C renderer 能力标签 UI：标签取自 `MODEL_CAPABILITY_META.label`（命中「界面交互 / 视觉设计」），
 *     无手抄表、chip 走同一查表（缺失回原值）
 *   D 负标本（防半落地）：`ui`/`design` 形态的 `priorityTools` 种子与 shell 语义不因闭集扩值而回退
 *   E 旧顶替清除：`model-request.ts` 里 `ui: ['code'` / `design: ['reasoning'` 零命中
 */
import fs from 'node:fs';
import {
  ADAPTIVE_STRATEGIES,
  ARCHETYPE_TOOL_CATEGORIES,
  availableToolNames,
  resolveCommitGateHasShell,
} from '../apps/worker-ant-desktop/src/main/core/task-archetype.js';
import {
  ARCHETYPE_EXTRA_CAPABILITIES,
  deriveModelCapabilities,
} from '../apps/worker-ant-desktop/src/main/core/model-request.js';
import { MODEL_CAPABILITY_META } from '../packages/shared-types/src/models.js';

let pass = 0;
let fail = 0;
/** 记账式断言：成功打 ok、失败打 FAIL 并累计（与全仓 rr 同一口径）。 */
function ok(cond: boolean, label: string, detail?: string): void {
  if (cond) {
    pass += 1;
    console.log(`  ok ${label}${detail ? ` — ${detail}` : ''}`);
  } else {
    fail += 1;
    console.error(`  FAIL ${label}${detail ? ` — ${detail}` : ''}`);
  }
}
function read(p: string): string {
  return fs.readFileSync(p, 'utf8');
}

/** 能力词表闭集真源：`MODEL_CAPABILITY_META` 的键集即全部合法能力值。 */
const CLOSED_CAPS: string[] = Object.keys(MODEL_CAPABILITY_META);

/** A｜闭集 13 值 + 派生真标（ui → ui,vision；design → design,vision）。 */
function groupA(): void {
  console.log('\n【A】闭集 13 值 + 派生真标（ui → ui,vision；design → design,vision）');
  ok(
    CLOSED_CAPS.length === 13 && CLOSED_CAPS.includes('ui') && CLOSED_CAPS.includes('design'),
    'A0 ★能力闭集含 13 值（`MODEL_CAPABILITY_META` 键集，含 S4 新增 ui/design）',
    `${CLOSED_CAPS.length} 值：${CLOSED_CAPS.join(',')}`,
  );

  const ui = deriveModelCapabilities('ui');
  const design = deriveModelCapabilities('design');
  const uiMedia = deriveModelCapabilities('ui', { hasMedia: true });
  const designMedia = deriveModelCapabilities('design', { hasMedia: true });
  // zx_20261217_1 B1（修 M-22）：ui/design 不再无条件带 vision（硬需，纯文本界面任务不该要图）；有媒体才追加。
  ok(
    ui.join(',') === 'chat,function-calling,ui' && uiMedia.join(',') === 'chat,function-calling,ui,vision',
    'A1 ★ui 无媒体产出 `ui`（不含 vision）；hasMedia 追加 vision',
    `ui=${ui.join(',')} media=${uiMedia.join(',')}`,
  );
  ok(
    design.join(',') === 'chat,function-calling,design' && designMedia.join(',') === 'chat,function-calling,design,vision',
    'A2 ★design 无媒体产出 `design`（不含 vision）；hasMedia 追加 vision',
    `design=${design.join(',')} media=${designMedia.join(',')}`,
  );
  ok(!ui.includes('code'), 'A3 负标本：ui 派生**不再**含 `code` 顶替', ui.join(','));
  ok(!design.includes('reasoning'), 'A4 负标本：design 派生**不再**含 `reasoning` 顶替', design.join(','));
  ok(
    ARCHETYPE_EXTRA_CAPABILITIES.ui.join(',') === 'ui'
      && ARCHETYPE_EXTRA_CAPABILITIES.design.join(',') === 'design',
    'A5 映射表逐项真标（ui: ui / design: design；vision 归 hasMedia）',
    `ui=${String(ARCHETYPE_EXTRA_CAPABILITIES.ui)} design=${String(ARCHETYPE_EXTRA_CAPABILITIES.design)}`,
  );

  // 全部形态（含 hasMedia）派生值逐值 ∈ 闭集（闭集扩了 13 值，派生不得越界）
  const outsiders: string[] = [];
  for (const a of Object.keys(ARCHETYPE_EXTRA_CAPABILITIES)) {
    const forms = [
      ...deriveModelCapabilities(a as never),
      ...deriveModelCapabilities(a as never, { hasMedia: true }),
    ];
    for (const c of forms) if (!CLOSED_CAPS.includes(c)) outsiders.push(`${a}:${c}`);
  }
  ok(
    outsiders.length === 0,
    'A6 全部形态（含 hasMedia）派生值逐值 ∈ 闭集',
    outsiders.length ? outsiders.join(',') : '无一越界',
  );
}

/** B｜ANS 侧取值域：派生自真源（不另立第二份词表）。 */
function groupB(): void {
  console.log('\n【B】ANS 侧取值域：派生自真源（不另立第二份词表）');
  const src = read('apps/ans-server/src/services/model-capabilities.ts');
  ok(
    /export const MODEL_CAPABILITIES[^=\n]*=\s*Object\.keys\(MODEL_CAPABILITY_META\)/.test(src),
    'B1 ★ANS `MODEL_CAPABILITIES` 仍 `Object.keys(MODEL_CAPABILITY_META)`（闭集一扩自动跟随）',
  );
  ok(
    !/\[\s*'chat'/.test(src),
    'B2 负标本：ANS 侧无手抄字面量能力数组（`[ \'chat\' … ]` 零命中）',
  );
  // 真源派生域：ui/design 在册（ANS 的 `isModelCapability` 用同一把尺 ⇒ 收下）；表外值不在册
  const derived = Object.keys(MODEL_CAPABILITY_META);
  ok(
    derived.includes('ui') && derived.includes('design') && !derived.includes('__no_such_cap__'),
    'B3 真源派生域含 ui/design（ANS 校验 `isModelCapability` 同一把尺 ⇒ 收下 ui/design）',
    derived.join(','),
  );
}

/** C｜renderer 能力标签 UI：标签引自 `MODEL_CAPABILITY_META.label`（不手抄第二份）。 */
function groupC(): void {
  console.log('\n【C】renderer 能力标签 UI：标签引自 `MODEL_CAPABILITY_META.label`（不手抄第二份）');
  const page = read('apps/worker-ant-desktop/renderer/src/pages/ModelsPage.tsx');
  const TABLE_ENTRY_RE = /\{\s*value:\s*'[a-z-]+',\s*label:\s*'/; // 旧手抄表的条目形状
  const derived = /Object\.entries\(MODEL_CAPABILITY_META\)/.test(page)
    && page.includes('packages/shared-types/src/models.js');
  ok(
    !TABLE_ENTRY_RE.test(page) && derived,
    'C1 ★能力页**没有第二份词表**（手抄条目形状零命中）且 `CAPABILITIES` 派生自真源 `MODEL_CAPABILITY_META`',
  );
  ok(
    /CAPABILITY_BY_VALUE[\s\S]{0,200}CAPABILITIES\.map/.test(page) && /function capabilityLabel\(/.test(page),
    'C2 能力值→中文标签的查表 `CAPABILITY_BY_VALUE` 同源派生自 `CAPABILITIES`（即 `MODEL_CAPABILITY_META.label`）',
  );
  ok(
    /capabilityLabel\(c\)\}<\/span>/.test(page),
    'C3 能力 chip 渲染用的是中文标签 `capabilityLabel(c)`（不是裸能力值）',
  );
  const hitUi = (page.match(/界面交互/g) ?? []).length;
  const hitDesign = (page.match(/视觉设计/g) ?? []).length;
  ok(
    hitUi >= 1 && hitDesign >= 1 && hitUi + hitDesign >= 2,
    'C4 ★renderer 能力标签组件命中「界面交互 / 视觉设计」≥ 2 处',
    `界面交互=${hitUi} 视觉设计=${hitDesign}`,
  );
  // 运行时真源派生：ui/design 的中文标签确实来自 META（UI 查表得到的正是这两串）
  const labels: Record<string, string> = Object.fromEntries(
    Object.entries(MODEL_CAPABILITY_META).map(([k, m]) => [k, (m as { label: string }).label]),
  );
  ok(
    labels.ui === '界面交互' && labels.design === '视觉设计',
    'C5 真源 `MODEL_CAPABILITY_META.label` 的 ui/design 即「界面交互 / 视觉设计」',
    `ui=${labels.ui} design=${labels.design}`,
  );
  ok(
    /\?\?\s*value/.test(page),
    'C6 未在表内的能力值如实回原值（`?? value`，不静默吞）',
  );
}

/** D｜负标本（防半落地）：ui/design 的 priorityTools 与 shell 形态语义不回退。 */
function groupD(): void {
  console.log('\n【D】负标本（防半落地）：ui/design 的 priorityTools 与 shell 形态语义不回退');
  const ui = ADAPTIVE_STRATEGIES.ui;
  const design = ADAPTIVE_STRATEGIES.design;
  ok(
    ui.priorityTools.includes('view_image'),
    'D1 `ui` 的 `priorityTools` 仍含 `view_image`（S3 已定的工具种子）',
    ui.priorityTools.join(','),
  );
  ok(
    design.priorityTools.includes('view_image'),
    'D2 `design` 的 `priorityTools` 仍含 `view_image`（S3 已定的工具种子）',
    design.priorityTools.join(','),
  );
  ok(
    ui.priorityTools.includes('execute_command'),
    'D3 `ui` 有 shell：`priorityTools` 仍含 `execute_command`',
    ui.priorityTools.join(','),
  );
  ok(
    !design.priorityTools.includes('execute_command'),
    'D4 `design` 无 execute_command（S3 已定：design 无完整 shell）',
    design.priorityTools.join(','),
  );
  ok(
    resolveCommitGateHasShell('ui') === true,
    'D5 ★`resolveCommitGateHasShell(\'ui\')` 仍 true（ui 有完整 shell）',
    String(resolveCommitGateHasShell('ui')),
  );
  ok(
    resolveCommitGateHasShell('design') === false,
    'D6 ★`resolveCommitGateHasShell(\'design\')` 仍 false（design 无完整 shell）',
    String(resolveCommitGateHasShell('design')),
  );
  ok(
    (ARCHETYPE_TOOL_CATEGORIES.ui as string[]).includes('shell')
      && !(ARCHETYPE_TOOL_CATEGORIES.design as string[]).includes('shell'),
    'D7 形态工具类目：ui 含 `shell`、design 不含（与 D5/D6 同一把尺）',
  );
  // 种子逐件在档内（推荐了调不到的工具 = 空转）
  const seedLack: string[] = [];
  for (const a of ['ui', 'design'] as const) {
    const names = availableToolNames(a);
    for (const s of ADAPTIVE_STRATEGIES[a].priorityTools) {
      if (!names.includes(s)) seedLack.push(`${a}:${s}`);
    }
  }
  ok(
    seedLack.length === 0,
    'D8 ui/design 的 `priorityTools` 种子逐件在本档可用集内（不因闭集扩值而空转）',
    seedLack.length ? `缺：${seedLack.join(', ')}` : '全部在内',
  );
}

/** E｜旧顶替已清除（`model-request.ts` 不再用 `code`/`reasoning` 顶替）。 */
function groupE(): void {
  console.log('\n【E】旧顶替已清除（`model-request.ts` 不再用 `code`/`reasoning` 顶替）');
  const src = read('apps/worker-ant-desktop/src/main/core/model-request.ts');
  ok(
    !/ui:\s*\[\s*'code'/.test(src) && !/design:\s*\[\s*'reasoning'/.test(src),
    'E1 ★`ui: [\'code\'` / `design: [\'reasoning\'` 在 model-request.ts 中零命中',
  );
  // zx_20261217_1 B1（修 M-22）：ui/design 不再无条件带 vision（仅 hasMedia 追加）——旧钉按新真源改钉。
  ok(
    /ui:\s*\['ui'\]/.test(src) && /design:\s*\['design'\]/.test(src),
    'E2 映射表为 `ui: [\'ui\']` / `design: [\'design\']`（vision 归 hasMedia，修 M-22）',
  );
}

function main(): void {
  console.log('== zx_20261215_2 S5: 同源约束加固——rr 派生校验跟随 + 渲染层标签 UI 同步 ==');
  groupA();
  groupB();
  groupC();
  groupD();
  groupE();
  console.log(`\n[rr_zx_20261215_2_s5] ${pass} passed, ${fail} failed`);
  process.exit(fail === 0 ? 0 : 1);
}

main();
