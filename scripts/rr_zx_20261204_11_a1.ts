/**
 * rr_zx_20261204_11_a1 —— 批次 A「首启一句话下达放行」的受控回归。
 *
 * 方案：`plans/improve/zx_20261204_11.md` §二 批次 A。
 * 基线（B1/B2）：dev 库没有 `machine_max_concurrency` / `engine.run_timeout_ms` 两行，
 *   旧 `dispatch-precheck` 第三行恒 `ok=false` ⇒ 首屏「一句话下达」永远禁用。
 *
 * 本套件守五件事：
 *   A 读口：`readNumberSettingWithSource` 的 setting/default 两态 + 旧 `readNumberSetting` 行为不变；
 *   B 生效口径：`resolvePrecheckLimits` 缺省按引擎同一份派生/缺省；
 *   C 预检：缺省补足后第三行放行且**明写「缺省口径」**；IPC 不可用仍按旧严格行为；
 *   D 旧契约：`readPrecheckSettings({...})` 仍只回两值（s3 的逐字断言不回归）；
 *   E 接线：IPC 在册、Composer 真取真传、时限键只有一个字面量。
 */
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  resolvePrecheckLimits,
} from '../apps/worker-ant-desktop/src/main/core/precheck-limits.js';
import {
  readNumberSetting,
  readNumberSettingWithSource,
} from '../apps/worker-ant-desktop/src/main/core/settings-number.js';
import {
  RUN_TIMEOUT_DEFAULT_MS,
  RUN_TIMEOUT_MAX_MS,
  RUN_TIMEOUT_MIN_MS,
  RUN_TIMEOUT_SETTING_KEY,
} from '../apps/worker-ant-desktop/src/main/core/settings-keys.js';
import { parseMachineConcurrencySetting } from '../apps/worker-ant-desktop/src/main/core/task-accounting.js';
import {
  canDispatch,
  precheck,
  readPrecheckSettings,
  readPrecheckSettingsView,
} from '../apps/worker-ant-desktop/renderer/src/lib/dispatch-precheck.js';

let pass = 0;
let fail = 0;
function ok(cond: boolean, label: string, detail?: string): void {
  if (cond) { pass++; console.log(`  ok ${label}${detail ? ` — ${detail}` : ''}`); }
  else { fail++; console.error(`  FAIL ${label}${detail ? ` — ${detail}` : ''}`); }
}
function eq(actual: unknown, expect: unknown, label: string): void {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expect);
  ok(a === e, label, `${a} vs ${e}`);
}
const ROOT = path.join(__dirname, '..');
const read = (p: string): string => fs.readFileSync(path.join(ROOT, p), 'utf-8');

function makeDb(rows: Record<string, string> = {}): any {
  const db = new DatabaseSync(':memory:') as any;
  db.exec('CREATE TABLE wa_settings (key TEXT PRIMARY KEY, value TEXT)');
  const ins = db.prepare('INSERT INTO wa_settings (key, value) VALUES (?, ?)');
  for (const [k, v] of Object.entries(rows)) ins.run(k, v);
  return db;
}

// ── A 读口 ────────────────────────────────────────────────────────────
function groupA(): void {
  console.log('\n=== A 数值设置读口：setting / default 两态 ===');
  eq(readNumberSettingWithSource(makeDb(), 'k', 600_000).source, 'default', 'A1 未配置 ⇒ default');
  eq(readNumberSettingWithSource(makeDb(), 'k', 600_000).value, 600_000, 'A2 未配置 ⇒ fallback 值');
  eq(readNumberSettingWithSource(makeDb({ k: '120000' }), 'k', 600_000).source, 'setting', 'A3 合法配置 ⇒ setting');
  eq(readNumberSettingWithSource(makeDb({ k: '120000' }), 'k', 600_000).value, 120_000, 'A4 合法配置 ⇒ 库值');
  for (const bad of ['', 'abc', '0', '-3']) {
    const r = readNumberSettingWithSource(makeDb({ k: bad }), 'k', 600_000);
    eq([r.value, r.source], [600_000, 'default'], `A5 非法值 ${JSON.stringify(bad)} ⇒ fallback/default`);
  }
  eq(readNumberSettingWithSource(makeDb({ k: '1000' }), 'k', 600_000, { min: 60_000 }).source, 'default', 'A6 低于下限 ⇒ default');
  eq(readNumberSettingWithSource(makeDb({ k: '99999999' }), 'k', 600_000, { max: 6 * 3600_000 }).source, 'default', 'A7 高于上限 ⇒ default');

  // 旧 readNumberSetting 的返回值行为必须逐字不变（新增 source 不改判据）。
  eq(readNumberSetting(makeDb(), 'k', 600_000), 600_000, 'A8 旧读口：未配置 ⇒ fallback');
  eq(readNumberSetting(makeDb({ k: '120000' }), 'k', 600_000), 120_000, 'A9 旧读口：合法 ⇒ 库值');
  eq(readNumberSetting(makeDb({ k: '0' }), 'k', 600_000), 600_000, 'A10 旧读口：0 ⇒ fallback');
  eq(readNumberSetting(makeDb({ k: 'abc' }), 'k', 600_000), 600_000, 'A11 旧读口：非数 ⇒ fallback');
}

// ── B 生效口径 ────────────────────────────────────────────────────────
function groupB(): void {
  console.log('\n=== B 生效口径：引擎同一份缺省 ===');
  const fresh = resolvePrecheckLimits(makeDb(), { cpus: 8 });
  const derived = parseMachineConcurrencySetting(null, 8).limit;
  eq(fresh.maxConcurrent, derived, 'B1 未配置并发 ⇒ CPU 派生值');
  eq(fresh.maxConcurrentSource, 'derived', 'B2 未配置并发 ⇒ source=derived');
  eq(fresh.maxConcurrentInvalid, false, 'B3 未配置 ≠ 配置非法');
  eq(fresh.runTimeoutMs, RUN_TIMEOUT_DEFAULT_MS, 'B4 未配置时限 ⇒ 10 分钟缺省');
  eq(fresh.runTimeoutSource, 'default', 'B5 未配置时限 ⇒ source=default');

  const explicit = resolvePrecheckLimits(makeDb({ machine_max_concurrency: '3', 'engine.run_timeout_ms': '120000' }), { cpus: 8 });
  eq(explicit.maxConcurrent, 3, 'B6 显式并发 ⇒ 库值');
  eq(explicit.maxConcurrentSource, 'setting', 'B7 显式并发 ⇒ source=setting');
  eq(explicit.runTimeoutMs, 120_000, 'B8 显式时限 ⇒ 库值');
  eq(explicit.runTimeoutSource, 'setting', 'B9 显式时限 ⇒ source=setting');

  const invalid = resolvePrecheckLimits(makeDb({ machine_max_concurrency: '0', 'engine.run_timeout_ms': 'abc' }), { cpus: 8 });
  eq([invalid.maxConcurrent, invalid.maxConcurrentSource, invalid.maxConcurrentInvalid], [derived, 'derived', true], 'B10 非法并发 ⇒ 派生 + invalid');
  eq([invalid.runTimeoutMs, invalid.runTimeoutSource], [RUN_TIMEOUT_DEFAULT_MS, 'default'], 'B11 非法时限 ⇒ 缺省');

  eq(RUN_TIMEOUT_SETTING_KEY, 'engine.run_timeout_ms', 'B12 时限键 = engine.run_timeout_ms');
  ok(RUN_TIMEOUT_MIN_MS === 60_000 && RUN_TIMEOUT_MAX_MS === 6 * 3600_000, 'B13 时限上下界 1m–6h');
}

// ── C 预检放行 / 严格回退 ─────────────────────────────────────────────
function groupC(): void {
  console.log('\n=== C 三行预检：缺省明写、IPC 失败仍红 ===');
  const limits = resolvePrecheckLimits(makeDb(), { cpus: 8 });
  const view = readPrecheckSettingsView({}, limits);
  eq(view.defaulted.slice().sort(), ['concurrency', 'deadline'], 'C1 两项都按缺省');
  const input = {
    projectId: 'p1',
    title: '一句话',
    description: '',
    acceptanceCriteria: '1. 产出周报',
    settings: view.settings,
    defaulted: view.defaulted,
  };
  const budget = precheck(input).find((r) => r.key === 'budget')!;
  ok(budget.ok, 'C2 缺省口径下第三行放行（ok=true）');
  ok(budget.label.includes('缺省口径'), 'C3 文案明写「缺省口径」', budget.label);
  ok(canDispatch(precheck(input), '一句话'), 'C4 三行齐 + 标题 ⇒ 可派发');

  const viewOne = readPrecheckSettingsView({ machine_max_concurrency: '2' }, limits);
  eq(viewOne.defaulted, ['deadline'], 'C5 只有时限按缺省');
  const oneLabel = precheck({ ...input, settings: viewOne.settings, defaulted: viewOne.defaulted })
    .find((r) => r.key === 'budget')!.label;
  ok(oneLabel.includes('时限按缺省') && oneLabel.includes('并发 2'), 'C6 单项缺省文案区分并发/时限', oneLabel);

  // IPC 取不到 ⇒ 不做任何补足：与旧行为逐字一致。
  const strictView = readPrecheckSettingsView({}, null);
  eq(strictView.defaulted, [], 'C7 IPC 失败 ⇒ 不标缺省');
  const strictBudget = precheck({ ...input, settings: strictView.settings, defaulted: strictView.defaulted })
    .find((r) => r.key === 'budget')!;
  eq([strictBudget.ok, strictBudget.label], [false, '本机并发/时限设置读不到'], 'C8 IPC 失败 ⇒ 第三行仍红');
  ok(!canDispatch(precheck({ ...input, settings: strictView.settings }), '一句话'), 'C9 第三行红 ⇒ 不可派发');
}

// ── D 旧契约不变 ──────────────────────────────────────────────────────
function groupD(): void {
  console.log('\n=== D 旧 readPrecheckSettings 仍只回两值 ===');
  eq(readPrecheckSettings({}), { maxConcurrent: null, deadlineHours: null }, 'D1 空设置 ⇒ 两值皆 null');
  eq(
    readPrecheckSettings({ machine_max_concurrency: '2', 'engine.run_timeout_ms': '600000' }),
    { maxConcurrent: 2, deadlineHours: 10 / 60 },
    'D2 真值解析形状不变（不带 source 字段）',
  );
  eq(readPrecheckSettings({ machine_max_concurrency: '0' }).maxConcurrent, null, 'D3 0 ⇒ null');
  eq(readPrecheckSettings({ machine_max_concurrency: 'abc' }).maxConcurrent, null, 'D4 非数 ⇒ null');
}

// ── E 接线 ────────────────────────────────────────────────────────────
function groupE(): void {
  console.log('\n=== E 接线：IPC 在册 / Composer 真取真传 / 键一处 ===');
  const admin = read('apps/worker-ant-desktop/src/main/ipc/admin.ipc.ts');
  ok(admin.includes("'engine:precheckLimits'"), 'E1 main 注册 engine:precheckLimits');
  ok(admin.includes('resolvePrecheckLimits(db)'), 'E2 handler 调 core 真实现');

  const composer = read('apps/worker-ant-desktop/renderer/src/components/task/DispatchComposer.tsx');
  ok(composer.includes('engine.precheckLimits()'), 'E3 Composer 真取生效口径');
  ok(composer.includes('readPrecheckSettingsView(settings, effectiveLimits)'), 'E4 Composer 把口径传给预检');
  ok(composer.includes('defaulted: settingsView.defaulted'), 'E5 Composer 把缺省来源带进 precheck');

  const keys = read('apps/worker-ant-desktop/src/main/core/settings-keys.ts');
  eq((keys.match(/export const RUN_TIMEOUT_SETTING_KEY/g) ?? []).length, 1, 'E6 时限键只定义一次');
  const pre = read('apps/worker-ant-desktop/renderer/src/lib/dispatch-precheck.ts');
  ok(!pre.includes('export const RUN_TIMEOUT_SETTING_KEY ='), 'E7 预检不再另定义时限键字面量');
  ok(pre.includes('export { RUN_TIMEOUT_SETTING_KEY }'), 'E8 预检只再导出同一常量');

  const stop = read('apps/worker-ant-desktop/src/main/core/exec-stop-branches.ts');
  ok(stop.includes('RUN_TIMEOUT_SETTING_KEY') && !stop.includes("'engine.run_timeout_ms'"), 'E9 引擎读口不再手抄键名');
  const settings = read('apps/worker-ant-desktop/renderer/src/pages/SettingsPage.tsx');
  ok(settings.includes('RUN_TIMEOUT_SETTING_KEY') && !settings.includes("'engine.run_timeout_ms'"), 'E10 设置页不再手抄键名');
}

groupA();
groupB();
groupC();
groupD();
groupE();
console.log(`\n[rr_zx_20261204_11_a1] ${pass} passed, ${fail} failed`);
process.exit(fail === 0 ? 0 : 1);
