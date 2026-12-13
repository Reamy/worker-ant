/**
 * `lib/settings-search` 的单测（zx_20261208_4 S6 判据 3：设置搜索可直达）。
 *
 * 验收判据原文要求「单测覆盖『按中文名过滤命中』与『无命中给空态文案』」——本文件逐条落实：
 *   S1 按**中文名**命中（如「并发」→ 机器并发）
 *   S2 按**设置 key / 英文检索词**命中（如 `max_cost_per_1k` → 模型选型）
 *   S3 **无命中**：`noMatch=true` 且 `emptyText` 就是页面空态要显示的那一句（同源常量，不抄字面量）
 *   S4 空查询 = 全量（目录不因搜索而撒谎）
 *   S5 命中锚点与 `blockAnchor` 同源（页面据此滚动 + 高亮）
 *
 * 为什么自带迷你装置而不引 `vitest`：renderer 侧没有 vitest 依赖；`tsc -b` 会编译本目录，
 * `import { it } from 'vitest'` 会解析失败。跑法（零依赖）：
 *   apps/worker-ant-desktop/node_modules/.bin/tsx apps/worker-ant-desktop/renderer/src/lib/settings-search.test.ts
 */
import {
  isSettingsBlockHit,
  searchSettings,
  settingsBlockLabel,
  SETTINGS_NO_MATCH_TEXT,
} from './settings-search';
import { SETTINGS_SECTIONS, blockAnchor } from './settingsNav';

let passed = 0;
const failures: string[] = [];

function assert(cond: boolean, message: string): void {
  if (cond) passed++;
  else failures.push(message);
}

function assertEqual(actual: unknown, expected: unknown, message: string): void {
  assert(
    JSON.stringify(actual) === JSON.stringify(expected),
    `${message}（期望 ${JSON.stringify(expected)}，实际 ${JSON.stringify(actual)}）`,
  );
}

// ── S1 按中文名命中 ──────────────────────────────────────────────────────────
{
  const r = searchSettings('并发');
  assertEqual(r.noMatch, false, 'S1「并发」有命中');
  assert(r.hitBlockIds.includes('concurrency'), 'S1「并发」命中「机器并发」');
  assertEqual(
    r.entries.map((e) => e.section.id),
    ['service'],
    'S1「并发」只落在「模型与服务」一区',
  );
}

{
  // 中文名（区块 label）直接命中：'桌面通知' == SETTINGS_BLOCKS.notify.label
  const label = settingsBlockLabel('notify');
  const r = searchSettings(label);
  assertEqual(label, '桌面通知', 'S1 区块中文名取自唯一真源 SETTINGS_BLOCKS');
  assertEqual(r.noMatch, false, `S1 按中文名「${label}」有命中`);
  assert(r.hitBlockIds.includes('notify'), `S1 按中文名「${label}」命中 notify`);
}

// ── S2 按 key / 英文检索词命中 ───────────────────────────────────────────────
{
  const r = searchSettings('max_cost_per_1k');
  assertEqual(r.noMatch, false, 'S2 按 key「max_cost_per_1k」有命中');
  assert(r.hitBlockIds.includes('model'), 'S2「max_cost_per_1k」命中「模型选型」');
}

{
  const r = searchSettings('retrieve_tool_output');
  assert(r.hitBlockIds.includes('tool-fold'), 'S2「retrieve_tool_output」命中「工具输出折叠」');
}

// ── S3 无命中 = 空态文案 ────────────────────────────────────────────────────
{
  const r = searchSettings('这个词一定不在任何设置项里xyz');
  assertEqual(r.noMatch, true, 'S3 无命中时 noMatch=true');
  assertEqual(r.entries.length, 0, 'S3 无命中时目录为空');
  assertEqual(r.hitBlockIds.length, 0, 'S3 无命中时没有命中区块');
  assertEqual(r.emptyText, SETTINGS_NO_MATCH_TEXT, 'S3 无命中时给空态文案（同源常量）');
  assertEqual(SETTINGS_NO_MATCH_TEXT, '没有匹配的设置项。', 'S3 空态文案逐字（页面直接上屏这句）');
}

// ── S4 空查询 = 全量 ────────────────────────────────────────────────────────
{
  const r = searchSettings('   ');
  assertEqual(r.query, '', 'S4 空白查询归一为空串');
  assertEqual(r.noMatch, false, 'S4 空查询不算「无命中」（不显示空态）');
  assertEqual(r.emptyText, '', 'S4 空查询时没有空态文案');
  assertEqual(r.entries.length, SETTINGS_SECTIONS.length, 'S4 空查询 = 全部分区');
  assertEqual(
    r.hitBlockIds.length,
    SETTINGS_SECTIONS.reduce((n, s) => n + s.items.length, 0),
    'S4 空查询 = 全部区块',
  );
}

// ── S5 命中锚点与 blockAnchor 同源 ──────────────────────────────────────────
{
  const r = searchSettings('并发');
  assertEqual(r.hitAnchors, r.hitBlockIds.map((b) => blockAnchor(b)), 'S5 命中锚点 = blockAnchor(区块 id)');
  assert(isSettingsBlockHit('concurrency', '并发'), 'S5 单元命中判据与搜索一致');
  assert(!isSettingsBlockHit('license', '并发'), 'S5 未命中的区块不冒充命中');
}

// ── 命中不必唯一：多区同时命中时不该丢 ──────────────────────────────────────
{
  const r = searchSettings('通知');
  assert(r.entries.length >= 1, 'S6「通知」至少一个分区命中');
  assert(r.hitBlockIds.includes('notify') || r.hitBlockIds.includes('im'), 'S6「通知」命中通知/IM 相关区块');
}

if (failures.length > 0) {
  console.error(`\n${failures.length} 项失败：`);
  for (const f of failures) console.error(`  FAIL ${f}`);
  process.exit(1);
}
console.log(`settings-search：all ${passed} assertions passed`);
