/**
 * rr_zx_20261204_8_s3 —— 里程碑 S3「一句话下达 + 三行预检」的受控回归。
 *
 * 触发来源：`plans/improve/zx_20261204_8.md` §1.1（A4–A7 改动点）、§1.2（三行预检确定性契约）、
 *   §1.6 判据/反例、§五裁定（P4 = A：读 `machine_max_concurrency` + `engine.run_timeout_ms`，
 *   两键都读不到 ⇒ 第三行 ok=false、禁用派发）。实施台账：`plans/improve/zx_20261204_8/S3_回填.md`。
 *
 * 纪律（承 rr_zx_20261204_8_s1/s2）：
 *   · **能 import 真值就不猜文本**：三行文案直接 import `dispatch-precheck.ts` 的生产函数，
 *     断言的是组件真正会渲染的那一份输出；
 *   · 只有「接线不能被悄悄拆掉」这类跨文件事实才读源码文本（Composer 是否只经 precheckLines 取文案、
 *     DashboardPage 是否只有一处挂载、ipc.ts 是否零改签名）；
 *   · 断言文案不含失败字形（`pnpm rr:all` 汇总器按字形计数）。
 *
 * 本套件守 8 件事：
 *   C1 三行契约：顺序固定 dependency→criteria→budget；ok=true 时 reason 为空串
 *   C2 依赖行：projectId 空 ⇒ 不通过 + 理由逐字（反例：空而显示 OK）
 *   C3 判据行：空判据/纯符号 ⇒ 不通过；按行/分号/列表前缀正确计数（反例：空判据可派发）
 *   C4 成本行：两键真值入 label；两键都读不到 ⇒ ok=false 且禁用（裁定 A）
 *   C5 设置读口：键名与真源一致、非法值 ⇒ null、毫秒 → 小时折算
 *   C6 canDispatch：任一行 false ⇒ false；标题空 ⇒ false
 *   C7 Composer 接线：文案只经 precheckLines + lines.map；disabled 由 canDispatch 驱动；
 *      只调 tasks.create（不新增 task:create 调用点）；建单后挂 TaskDispatchPreviewCard
 *   C8 边界：task:create 零改签名；dispatch-precheck 保持纯函数；首屏只有一处挂载；不新建页面
 */
import fs from 'node:fs';
import path from 'node:path';
import { MACHINE_CONCURRENCY_SETTING_KEY } from '../apps/worker-ant-desktop/src/main/core/settings-keys.js';
import {
  RUN_TIMEOUT_SETTING_KEY,
  canDispatch,
  countAcceptanceItems,
  formatDeadline,
  precheck,
  precheckLines,
  readPrecheckSettings,
  type PrecheckInput,
  type PrecheckRow,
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

const root = path.join(__dirname, '..');
const R = 'apps/worker-ant-desktop/renderer/src';
const read = (rel: string): string => fs.readFileSync(path.join(root, rel), 'utf-8');
/** 去掉注释后只看代码（防注释里写着「空判据不能派发」被当成真的拦了）。 */
const strip = (src: string): string =>
  src.replace(/\/\*[\s\S]*?\*\//g, '').split('\n').filter((l) => !l.trim().startsWith('//')).join('\n');

/** 一份全绿的基准输入：项目已选、三条判据、两项设置都读得到。 */
function baseInput(): PrecheckInput {
  return {
    projectId: 'p-1',
    title: '给登录页加限流',
    description: '',
    acceptanceCriteria: '同一 IP 每分钟 ≤ 10 次\n超限返回 429',
    settings: { maxConcurrent: 2, deadlineHours: 4 },
  };
}
const rowOf = (rows: PrecheckRow[], key: PrecheckRow['key']): PrecheckRow => rows.find((r) => r.key === key)!;

// ── C1 三行契约 ────────────────────────────────────────────────────────
function groupC1(): void {
  console.log('\n=== C1 三行契约：固定顺序 / ok=true 时 reason 为空 ===');
  const rows = precheck(baseInput());
  eq(rows.length, 3, 'C1-1 恰好三行（方案 §1.2「三行预检」）');
  eq(rows.map((r) => r.key), ['dependency', 'criteria', 'budget'], 'C1-2 顺序固定：依赖 → 判据 → 成本上限');
  eq(rows.filter((r) => !r.ok).length, 0, 'C1-3 基准输入三行全绿');
  eq(rows.filter((r) => r.ok && r.reason !== '').map((r) => r.key), [], 'C1-4 通过的行 reason 为空串（不是「无」也不是空格）');
  const lines = precheckLines(rows);
  eq(lines.map((l) => l.label), rows.map((r) => r.label), 'C1-5 precheckLines 的 label 与 precheck 逐字相等（同一套文案）');
  eq(lines.map((l) => l.reason), rows.map((r) => r.reason), 'C1-6 precheckLines 的 reason 与 precheck 逐字相等');
  eq(lines.map((l) => l.ok), rows.map((r) => r.ok), 'C1-7 precheckLines 带态（组件无需回头按下标取 rows）');
}

// ── C2 依赖行 ──────────────────────────────────────────────────────────
function groupC2(): void {
  console.log('\n=== C2 依赖行：projectId 空 ⇒ 不通过 + 理由逐字 ===');
  const rows = precheck({ ...baseInput(), projectId: '   ' });
  const dep = rowOf(rows, 'dependency');
  ok(dep.ok === false, 'C2-1 projectId 全空白 ⇒ 依赖不通过（不 trim 就放行 = 反例）');
  eq(dep.reason, '还没选项目，工蚁不知道在哪个摊位干活', 'C2-2 失败理由与方案 §1.2 逐字一致');
  ok(dep.label.includes('未选项目'), 'C2-3 失败态 label 明示「未选项目」', dep.label);
  const okRows = precheck(baseInput());
  eq(rowOf(okRows, 'dependency').label, '依赖 OK · 项目已选', 'C2-4 通过态 label =「依赖 OK · 项目已选」');
  eq(rowOf(okRows, 'dependency').reason, '', 'C2-5 通过态不给理由（理由只在不通过时出现）');
}

// ── C3 判据行 ──────────────────────────────────────────────────────────
function groupC3(): void {
  console.log('\n=== C3 判据行：空判据不能派发 / 计数口径 ===');
  eq(countAcceptanceItems(''), 0, 'C3-1 空串 ⇒ 0 条');
  eq(countAcceptanceItems('   \n\t\n'), 0, 'C3-2 纯空白 ⇒ 0 条');
  eq(countAcceptanceItems('- \n* \n• \n1. \n(2) '), 0, 'C3-3 只有列表符号没有内容 ⇒ 0 条（符号不算判据）');
  eq(countAcceptanceItems('接口返回 200\n错误码为 E_LIMIT'), 2, 'C3-4 按行计数：2 条');
  eq(countAcceptanceItems('a 成立；b 成立;c 成立'), 3, 'C3-5 分号（中/英）也切分：3 条');
  eq(countAcceptanceItems('1. 列表前缀被剥掉\n- 破折号也剥掉'), 2, 'C3-6 列表前缀不重复计入');
  const bad = rowOf(precheck({ ...baseInput(), acceptanceCriteria: '  ' }), 'criteria');
  ok(bad.ok === false, 'C3-7 空判据 ⇒ 判据不通过（方案 §1.2 反例：空判据仍可派发）');
  eq(bad.reason, '没写判据：工蚁交付后没人能判对错', 'C3-8 失败理由逐字一致');
  const good = rowOf(precheck(baseInput()), 'criteria');
  eq(good.label, '判据 OK · 2 条可判定项', 'C3-9 通过态 label 带真实条数（不是写死 1）');
}

// ── C4 成本上限行（裁定 A） ────────────────────────────────────────────
function groupC4(): void {
  console.log('\n=== C4 成本上限：读两键真值；两键都读不到 ⇒ 不通过（裁定 A） ===');
  const both = rowOf(precheck(baseInput()), 'budget');
  ok(both.ok === true, 'C4-1 两键都读得到 ⇒ 通过');
  eq(both.label, '并发 2 · 时限 4h，超出将排队', 'C4-2 label 逐字（含真值 2 / 4h）');

  const onlyConcurrency = rowOf(precheck({ ...baseInput(), settings: { maxConcurrent: 3, deadlineHours: null } }), 'budget');
  ok(onlyConcurrency.ok === true, 'C4-3 只有并发可读 ⇒ 仍通过（如实印已知项）');
  eq(onlyConcurrency.label, '并发 3 · 时限 未设，超出将排队', 'C4-4 缺时限时如实标「未设」');

  const onlyDeadline = rowOf(precheck({ ...baseInput(), settings: { maxConcurrent: null, deadlineHours: 0.5 } }), 'budget');
  eq(onlyDeadline.label, '并发 未设 · 时限 30m，超出将排队', 'C4-5 缺并发时如实标「未设」，30 分钟按 Nm 印');

  const none = rowOf(precheck({ ...baseInput(), settings: { maxConcurrent: null, deadlineHours: null } }), 'budget');
  ok(none.ok === false, 'C4-6 两键都读不到 ⇒ ok=false（裁定 A：严格拦截）');
  eq(none.reason, '本机并发/时限设置读不到，先别下这一单', 'C4-7 失败理由逐字一致');
  ok(none.label.includes('读不到'), 'C4-8 失败态 label 明示「读不到」', none.label);

  // 反例：预检写死常量 ⇒ 换真值 label 必须随之变化。
  ok(both.label !== onlyConcurrency.label, 'C4-9 反证：label 随设置真值变化（不是写死常量）');
  eq(formatDeadline(4), '4h', 'C4-10 整小时 ⇒ Nh');
  eq(formatDeadline(0.25), '15m', 'C4-11 不足一小时 ⇒ Nm');
}

// ── C5 设置读口 ────────────────────────────────────────────────────────
function groupC5(): void {
  console.log('\n=== C5 设置读口：键名对齐真源 / 非法值不猜 / 毫秒折小时 ===');
  eq(MACHINE_CONCURRENCY_SETTING_KEY, 'machine_max_concurrency', 'C5-1 并发键取自 settings-keys.ts 的唯一真源');
  eq(RUN_TIMEOUT_SETTING_KEY, 'engine.run_timeout_ms', 'C5-2 时限键 = engine.run_timeout_ms（exec-stop-branches 同一键）');

  eq(readPrecheckSettings({}), { maxConcurrent: null, deadlineHours: null }, 'C5-3 空设置 ⇒ 两项皆 null');
  eq(
    readPrecheckSettings({ [MACHINE_CONCURRENCY_SETTING_KEY]: '2', [RUN_TIMEOUT_SETTING_KEY]: '600000' }),
    { maxConcurrent: 2, deadlineHours: 10 / 60 },
    'C5-4 真值解析：并发 2 / 600000ms = 10 分钟',
  );
  eq(readPrecheckSettings({ [MACHINE_CONCURRENCY_SETTING_KEY]: '0' }).maxConcurrent, null, 'C5-5 0 ⇒ null（不是「0 并发」）');
  eq(readPrecheckSettings({ [MACHINE_CONCURRENCY_SETTING_KEY]: '-3' }).maxConcurrent, null, 'C5-6 负数 ⇒ null');
  eq(readPrecheckSettings({ [MACHINE_CONCURRENCY_SETTING_KEY]: 'abc' }).maxConcurrent, null, 'C5-7 非数 ⇒ null');
  eq(readPrecheckSettings({ [MACHINE_CONCURRENCY_SETTING_KEY]: '' }).maxConcurrent, null, 'C5-8 空串 ⇒ null（Number(\'\')=0 的坑）');
  eq(formatDeadline(readPrecheckSettings({ [RUN_TIMEOUT_SETTING_KEY]: '600000' }).deadlineHours!), '10m', 'C5-9 缺省 10 分钟如实印 10m');
}

// ── C6 canDispatch（禁用判据） ─────────────────────────────────────────
function groupC6(): void {
  console.log('\n=== C6 canDispatch：任一行 false 或标题空 ⇒ 不可提交 ===');
  const allGreen = precheck(baseInput());
  ok(canDispatch(allGreen, '给登录页加限流') === true, 'C6-1 三行全绿 + 标题非空 ⇒ 可提交');
  ok(canDispatch(allGreen, '   ') === false, 'C6-2 标题全空白 ⇒ 不可提交');
  const noCriteria = precheck({ ...baseInput(), acceptanceCriteria: '' });
  ok(canDispatch(noCriteria, '标题') === false, 'C6-3 判据行不通过 ⇒ 不可提交（空判据不可派发）');
  const noProject = precheck({ ...baseInput(), projectId: '' });
  ok(canDispatch(noProject, '标题') === false, 'C6-4 依赖行不通过 ⇒ 不可提交');
  const noBudget = precheck({ ...baseInput(), settings: { maxConcurrent: null, deadlineHours: null } });
  ok(canDispatch(noBudget, '标题') === false, 'C6-5 成本行不通过 ⇒ 不可提交（裁定 A）');
}

// ── C7 Composer 接线（源码文本，去注释后） ────────────────────────────
function groupC7(): void {
  console.log('\n=== C7 Composer 接线：文案只经 precheckLines / 只调 tasks.create / 建单后挂预演 ===');
  const composer = strip(read(`${R}/components/task/DispatchComposer.tsx`));
  ok(composer.includes('const rows = precheck({'), 'C7-1 三行由 precheck() 派生（不是自持 state）');
  ok(composer.includes('const lines = precheckLines(rows)'), 'C7-2 渲染文案经 precheckLines() 取');
  ok(composer.includes('{lines.map((line) => ('), 'C7-3 三行按 lines 逐行渲染（单一渲染口）');
  ok(!composer.includes('还没选项目'), 'C7-4 反证：Composer 未抄一份依赖失败理由');
  ok(!composer.includes('没写判据'), 'C7-5 反证：Composer 未抄一份判据失败理由');
  ok(!composer.includes('先别下这一单'), 'C7-6 反证：Composer 未抄一份成本失败理由');
  ok(composer.includes('canDispatch(rows, title)'), 'C7-7 禁用判据由 canDispatch 派生');
  ok(composer.includes('disabled={disabled}'), 'C7-8 提交按钮绑定派生 disabled（任一行 false 即禁用）');
  ok(composer.includes('tasks.create('), 'C7-9 派发只走既有 tasks.create 封装');
  ok(composer.includes('newClientRequestId()'), 'C7-10 建单带幂等键（双击同一次意图不会建两单）');
  ok(composer.includes("criteria.trim()"), 'C7-11 验收判据随建单一起提交（不是只显示不落库）');
  ok(composer.includes('<TaskDispatchPreviewCard taskId={createdTaskId}'), 'C7-12 建单后就地内联派发预演（A7）');
  ok(!composer.includes("'task:create'"), 'C7-13 未新增第三处 task:create 直调点（只走封装）');
  ok(!/from '[^']*(antd|@mui|@chakra|element-plus)/.test(composer), 'C7-14 未引第三方 UI 库（沿用 components/ui 原子）');
}

// ── C8 边界 ────────────────────────────────────────────────────────────
function groupC8(): void {
  console.log('\n=== C8 边界：task:create 零改签名 / 预检纯函数 / 首屏一处挂载 ===');
  const ipc = strip(read(`${R}/lib/ipc.ts`));
  ok(ipc.includes('acceptance_criteria?: string'), 'C8-1 task.create 仍带 acceptance_criteria（签名未改）');
  ok(ipc.includes('client_request_id: clientRequestId'), 'C8-2 task.create 仍带幂等键（签名未改）');
  ok(/ipcCall<Record<string, unknown>>\('task:create'/.test(ipc), 'C8-3 建单仍走同一个 task:create 通道（零新增）');
  // zx_20261204_11 A：首屏成本行改为经**只读** IPC 取本机生效口径（引擎缺省），
  //   故旧「ipc.ts 零改动」不再成立；改钉更强的新真源：预检相关的 IPC 只有一条只读通道，
  //   且 `dispatch-precheck` 本身仍零 IPC（下方 C8-5）——不是放宽，而是把「不落 IPC」钉到正确的那一层。
  ok(ipc.includes("precheckLimits: () => ipcCall<PrecheckLimits>('engine:precheckLimits')"), 'C8-4 预检只多一条只读通道 engine:precheckLimits（无写口）');
  eq((ipc.match(/ipcCall<PrecheckLimits>/g) ?? []).length, 1, 'C8-4b 预检在 ipc.ts 的只读调用恰一处');
  ok(!/precheck[^\n]*task:create/i.test(ipc), 'C8-4c 预检未碰建单通道');

  const lib = strip(read(`${R}/lib/dispatch-precheck.ts`));
  ok(!/invoke\(|electronAPI|useSyncExternalStore|from 'react'/.test(lib), 'C8-5 dispatch-precheck 保持纯函数（无 IPC / 无 React / 无状态）');
  eq((lib.match(/machine_max_concurrency/g) ?? []).length, 0, 'C8-6 并发键字面量不在本文件重复（取自 settings-keys 真源）');

  const page = strip(read(`${R}/pages/DashboardPage.tsx`));
  eq((page.match(/<DispatchComposer \/>/g) ?? []).length, 1, 'C8-7 首屏只有一处挂载（不重复出两个输入框）');
  ok(page.includes("import { DispatchComposer } from '../components/task/DispatchComposer'"), 'C8-8 挂载点从新组件引入（未把逻辑塞进 925 行的页面）');

  const taskCreateCallSites = [read(`${R}/lib/ipc.ts`), read(`${R}/pages/SetupPage.tsx`), read(`${R}/components/task/DispatchComposer.tsx`)]
    .map((s) => (strip(s).match(/'task:create'/g) ?? []).length);
  eq(taskCreateCallSites, [1, 1, 0], 'C8-9 task:create 直调点仍为两处基线（ipc 封装 + SetupPage），本步零新增');
}

function main(): void {
  console.log('\n########## zx_20261204_8 S3 · 一句话下达 + 三行预检 ##########');
  groupC1();
  groupC2();
  groupC3();
  groupC4();
  groupC5();
  groupC6();
  groupC7();
  groupC8();
}

main();
console.log(`\n[rr_zx_20261204_8_s3] ${pass} passed, ${fail} failed\n`);
process.exit(fail === 0 ? 0 : 1);
