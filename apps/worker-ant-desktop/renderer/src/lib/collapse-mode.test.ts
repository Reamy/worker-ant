/**
 * `lib/collapse-mode` 的单测（zx_20261208_4 S6 判据 2「展开档持久化」）。
 *
 * 为什么自带迷你装置而不引 `vitest`：renderer 侧没有 vitest 依赖
 * （桌面端受控回归走 `scripts/rr_*.ts`；`tsc -b` 会编译本目录，`import { it } from 'vitest'` 会解析失败）。
 * 跑法（零依赖）：
 *   apps/worker-ant-desktop/node_modules/.bin/tsx apps/worker-ant-desktop/renderer/src/lib/collapse-mode.test.ts
 *
 * 本文件守五件事：
 *   M1 归一不猜：只认 `'conclusion'` / `'all'`，其余一律 `null`（= 没选过，回状态机）
 *   M2 读写往返：写进去读出来一致；**按页面隔离**（A 页的档不会串到 B 页）
 *   M3 取消接管：写 `null` 必须**删键**（不是写字符串 "null"）
 *   M4 档位 → 段落开合：`null` 原样透传状态机默认；`all` 全开；`conclusion` 只开结论段
 *   M5 键名稳定：`wa.collapseMode.<pageKey>`（键一改，老用户的选择就丢）
 */
import {
  COLLAPSE_MODE_OPTIONS,
  COLLAPSE_MODE_STORAGE_PREFIX,
  collapseModeStorageKey,
  isModePressed,
  normalizeCollapseMode,
  readCollapseMode,
  stageOpenFor,
  writeCollapseMode,
  type CollapseModeStorage,
} from './collapse-mode';

// ── 迷你测试装置（与 vitest 的 describe/it 同形；失败即红、退出码 1） ──────────────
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

/** 假 `localStorage`：只实现本模块用到的三件事。 */
function fakeStorage(seed: Record<string, string> = {}): CollapseModeStorage & { raw: Record<string, string> } {
  const raw: Record<string, string> = { ...seed };
  return {
    raw,
    getItem: (k: string) => (k in raw ? raw[k]! : null),
    setItem: (k: string, v: string) => {
      raw[k] = v;
    },
    removeItem: (k: string) => {
      delete raw[k];
    },
  };
}

// ── M1 归一不猜 ───────────────────────────────────────────────────────────────
assertEqual(normalizeCollapseMode('all'), 'all', 'M1 all 原样');
assertEqual(normalizeCollapseMode('conclusion'), 'conclusion', 'M1 conclusion 原样');
assertEqual(normalizeCollapseMode(''), null, 'M1 空串 = 没选过');
assertEqual(normalizeCollapseMode(null), null, 'M1 null = 没选过');
assertEqual(normalizeCollapseMode(undefined), null, 'M1 undefined = 没选过');
assertEqual(normalizeCollapseMode('ALL'), null, 'M1 大小写不归一（坏值不猜成 all）');
assertEqual(normalizeCollapseMode('{"mode":"all"}'), null, 'M1 旧版 JSON 残留 = 坏值 = 没选过');

// ── M5 键名稳定 ───────────────────────────────────────────────────────────────
assertEqual(collapseModeStorageKey('TaskDetailPage'), 'wa.collapseMode.TaskDetailPage', 'M5 键名格式稳定');
assert(COLLAPSE_MODE_STORAGE_PREFIX === 'wa.collapseMode.', 'M5 前缀常量与键名同源');
assertEqual(
  COLLAPSE_MODE_OPTIONS.map((o) => o.mode),
  ['conclusion', 'all'],
  'M5 两档只两档（不多不少）',
);

// ── M2 读写往返 + 按页面隔离 ──────────────────────────────────────────────────
{
  const store = fakeStorage();
  assertEqual(readCollapseMode('TaskDetailPage', store), null, 'M2 从没写过 = null（回状态机）');
  writeCollapseMode('TaskDetailPage', 'all', store);
  assertEqual(readCollapseMode('TaskDetailPage', store), 'all', 'M2 写 all 读回 all');
  assertEqual(readCollapseMode('OtherPage', store), null, 'M2 别的页面不受影响（按页面隔离）');
  writeCollapseMode('OtherPage', 'conclusion', store);
  assertEqual(readCollapseMode('TaskDetailPage', store), 'all', 'M2 A 页仍是 all');
  assertEqual(readCollapseMode('OtherPage', store), 'conclusion', 'M2 B 页是自己的 conclusion');
}

// ── M3 取消接管 = 删键 ───────────────────────────────────────────────────────
{
  const store = fakeStorage();
  writeCollapseMode('TaskDetailPage', 'all', store);
  writeCollapseMode('TaskDetailPage', null, store);
  assertEqual(readCollapseMode('TaskDetailPage', store), null, 'M3 取消接管后读回 null');
  assert(!('wa.collapseMode.TaskDetailPage' in store.raw), 'M3 取消接管必须删键（不留 "null" 字符串）');
}

// ── 存储不可用（隐私模式 / SSR）不抛错 ───────────────────────────────────────
assertEqual(readCollapseMode('TaskDetailPage', null), null, 'M0 无存储时读 = null，不抛');
writeCollapseMode('TaskDetailPage', 'all', null); // 不抛即通过
assert(true, 'M0 无存储时写不抛错');

// ── M4 档位 → 段落开合 ───────────────────────────────────────────────────────
assertEqual(stageOpenFor(null, 'stage-exec', true), true, 'M4 没选过：过程段沿用状态机 true');
assertEqual(stageOpenFor(null, 'stage-close', false), false, 'M4 没选过：收尾段沿用状态机 false');
assertEqual(stageOpenFor('all', 'stage-close', false), true, 'M4 展开全部：收尾段也开');
assertEqual(stageOpenFor('all', 'stage-exec', false), true, 'M4 展开全部：过程段开');
assertEqual(stageOpenFor('conclusion', 'stage-conclusion', false), true, 'M4 仅看结论：结论段开');
assertEqual(stageOpenFor('conclusion', 'stage-exec', true), false, 'M4 仅看结论：过程段收起');
assertEqual(stageOpenFor('conclusion', 'stage-accept', true), false, 'M4 仅看结论：证据段收起');
assertEqual(stageOpenFor('conclusion', 'stage-close', true), false, 'M4 仅看结论：收尾段收起');

// ── 按钮态 ───────────────────────────────────────────────────────────────────
assertEqual(isModePressed(null, 'all'), false, '按钮：没选过时两档都不亮');
assertEqual(isModePressed('all', 'all'), true, '按钮：all 亮');
assertEqual(isModePressed('all', 'conclusion'), false, '按钮：all 亮时 conclusion 不亮');

if (failures.length > 0) {
  console.error(`\n${failures.length} 项失败：`);
  for (const f of failures) console.error(`  FAIL ${f}`);
  process.exit(1);
}
console.log(`collapse-mode：all ${passed} assertions passed`);
