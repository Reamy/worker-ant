/**
 * zx_20261208_1 缺陷 B1（D1 残留 + D10）受控回归：验收判卷的**拆分诚实**与**路径容错**。
 *
 * D1 残留：判据文本首行若是纯标注/标题（如 `（实施轮执行）：`），旧实现把它按行算成一条判据
 *   ⇒ `criteria_total` 虚多 ⇒ 模型回话对不上 ⇒ `criteria_echo_missing` ⇒ 假暂停（S1 实测 5 vs 4）。
 *   治法：`splitCriteriaLines` 拆分前丢纯标题/标注行；真判据（命令 / `# X1` / `- ` / 成句）一律保留。
 *
 * D10：`criteria_path_missing` 过严——路径 typo（`renderer/src/AppLayout.tsx` 实为
 *   `renderer/src/components/AppLayout.tsx`）与条件判据里**本应缺席**的路径（格力"不做逆向"本就不建
 *   `gree-cloud.ts`）都整单判未验证。治法：
 *   (a) 邻近/同名容错（`components/` 插入、`.ts`↔`.tsx`、大小写不敏感），命中即按命中；
 *   (b) 条件/否定行里的可选路径不计 missing；
 *   (c) 仍缺时在判词里**点名是哪条路径**。
 *
 * 纪律：断言文案不含失败字形；真实现直 import；大小写不敏感用**注入的虚拟盘面**测
 *   （macOS 默认 APFS 大小写不敏感，真盘会自我印证，测不出这条容错）。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  splitCriteriaLines,
  decideAcceptanceOutcome,
  buildUnverifiedCheckPayload,
  unverifiedReasonText,
  type AcceptanceCheckItem,
} from '../apps/worker-ant-desktop/src/main/core/acceptance-check.js';
import {
  criteriaPathRefs,
  resolveCriteriaPaths,
  resolvePathWithTolerance,
  tolerantPathVariants,
} from '../apps/worker-ant-desktop/src/main/core/acceptance-paths.js';

let pass = 0;
let fail = 0;
function ok(cond: boolean, label: string, detail?: string): void {
  if (cond) { pass++; console.log(`  ok ${label}${detail ? ` — ${detail}` : ''}`); }
  else { fail++; console.error(`  FAIL ${label}${detail ? ` — ${detail}` : ''}`); }
}
const eq = (actual: unknown, expect: unknown, label: string): void =>
  ok(JSON.stringify(actual) === JSON.stringify(expect), label, `${JSON.stringify(actual)} vs ${JSON.stringify(expect)}`);

/** D1：带标注头的块 + 4 条命令判据（无编号标记）⇒ 恰 4 条。 */
const ANNOTATED_BLOCK = [
  '（实施轮执行）：',
  'grep -c "turn_on" DevicesPage.tsx # 期望 0',
  'grep -c "action:" action-catalog.ts # 期望 ≥4',
  'grep -c "能力未识别" DevicesPage.tsx # 期望 ≥1',
  'pnpm --filter @worker-ant/desktop typecheck # 期望退出码 0',
].join('\n');

function sectionD1(): void {
  console.log('\n【A】D1 残留：纯标注/标题行不计判据');

  const got = splitCriteriaLines(ANNOTATED_BLOCK);
  eq(got.length, 4, 'A1 `（实施轮执行）：` + 4 条命令判据 ⇒ 恰 4 条（不是按行 5 条）');
  ok(got.every((l) => !l.includes('实施轮执行')), 'A2 标注行已被丢弃（不混进第一条判据）');

  // 端到端：4 条输入 + 模型 4 条无 criterion 的回话 ⇒ 正常判成，不落 criteria_echo_missing。
  const blind4: AcceptanceCheckItem[] = Array.from({ length: 4 }, () => ({ passed: true, reason: 'ok' }));
  const d = decideAcceptanceOutcome({ kind: 'ok', text: null, checks: blind4, criteriaOrder: got });
  eq([d.outcome.ran, 'passed' in d.outcome ? d.outcome.passed : null], [true, true],
    'A3 4 对 4 ⇒ 正常判成（标注行不再造成回显缺失）');

  // 纯 `# X1` 字母编号头 ×3 仍 3 条（上轮已修，防回退）。
  eq(splitCriteriaLines('# X1 甲\n命令一\n# X2 乙\n命令二\n# X3 丙\n命令三').length, 3,
    'A4 纯 `# X1` ×3 ⇒ 3 条（字母编号头仍识别）');

  // 普通逐行判据不被误删。
  eq(splitCriteriaLines('一、甲\n二、乙\n三、丙'), ['一、甲', '二、乙', '三、丙'],
    'A5 普通逐行判据原样保留（不误删真判据）');

  // 反证：以冒号结尾但含命令原文的真判据**不**被丢。
  const cmdColon = '运行 grep -c foo file 并核对输出：';
  eq(splitCriteriaLines(cmdColon), [cmdColon], 'A6 以冒号结尾但含命令的真判据不被丢');

  // 反证：`# B1 次序：`（字母编号 + 冒号）是真判据，不被当标题丢掉。
  const idColon = '# B1 次序：三问条在结论段之前';
  eq(splitCriteriaLines(idColon), [idColon], 'A7 `# B1 …：` 字母编号判据不被丢');

  // 纯标题 `验收判据：` 被丢；`（说明）` 被丢。
  eq(splitCriteriaLines('验收判据：\n一行真判据').length, 1, 'A8 纯中文标题行被丢（剩唯一真判据）');
  eq(splitCriteriaLines('（说明）\n一行真判据').length, 1, 'A9 无冒号的纯括号注解被丢');
}

function sectionD10a(): void {
  console.log('\n【B】D10(a) 路径 typo 邻近/同名容错');

  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'rr-zx-20261208-1-fix-b1-'));
  const touch = (rel: string): void => {
    const abs = path.join(root, rel);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, 'x');
  };
  const exists = (p: string): boolean => { try { return fs.existsSync(p); } catch { return false; } };
  try {
    touch('renderer/src/components/AppLayout.tsx');
    touch('lib/x.tsx');

    // B1：真标本——判据写 `renderer/src/AppLayout.tsx`，实际在 `components/` 下。
    const r1 = resolveCriteriaPaths({
      refs: ['renderer/src/AppLayout.tsx'], ownDeliverables: [], projectDeliverables: [],
      bases: [root], exists,
    });
    eq(r1.missing, [], 'B1 缺 `components/` 的 typo 命中邻近文件 ⇒ 不计 missing');
    eq(r1.results[0]?.resolved_from, 'working_dir', 'B2 容错命中仍按 `working_dir` 记来源');
    eq(r1.results[0]?.resolved_as, path.join(root, 'renderer/src/components/AppLayout.tsx'),
      'B3 落到盘上真实文件（不是判据字面量）');

    // B4：扩展名互换 `.ts` ↔ `.tsx`。
    const r2 = resolveCriteriaPaths({
      refs: ['lib/x.ts'], ownDeliverables: [], projectDeliverables: [], bases: [root], exists,
    });
    eq(r2.missing, [], 'B4 `.ts` ↔ `.tsx` 互换命中 ⇒ 不计 missing');
    eq(r2.results[0]?.resolved_as, path.join(root, 'lib/x.tsx'), 'B5 命中真实 `.tsx` 文件');

    // B6 反证：真不存在仍 missing（容错不放水）。
    const r3 = resolveCriteriaPaths({
      refs: ['lib/ghost.ts'], ownDeliverables: [], projectDeliverables: [], bases: [root], exists,
    });
    eq(r3.missing, ['lib/ghost.ts'], 'B6 容错也找不到 ⇒ 仍记 missing（不因加了容错就放行）');

    // B7：候选改写本身可解释（有序、含 `components/` 与扩展名互换）。
    const variants = tolerantPathVariants('renderer/src/AppLayout.tsx');
    ok(variants.includes('renderer/src/components/AppLayout.tsx'), 'B7a 候选含 `components/` 插入形');
    ok(variants.includes('renderer/src/AppLayout.ts'), 'B7b 候选含 `.tsx` → `.ts` 互换形');
    eq(resolvePathWithTolerance(root, 'lib/ghost.ts', exists, () => null), null, 'B7c 不中返回 null（不猜）');

    // B8：大小写不敏感——注入虚拟盘面（真盘 APFS 大小写不敏感，会自我印证）。
    const files = new Set(['/vfs/Renderer/Src/Thing.ts']);
    const dirs = new Map<string, string[]>([
      ['/vfs', ['Renderer']],
      ['/vfs/Renderer', ['Src']],
      ['/vfs/Renderer/Src', ['Thing.ts']],
    ]);
    const vfsExists = (p: string): boolean => files.has(p) || dirs.has(p);
    const vfsList = (p: string): string[] | null => dirs.get(p) ?? null;
    eq(resolvePathWithTolerance('/vfs', 'renderer/src/thing.ts', vfsExists, vfsList),
      '/vfs/Renderer/Src/Thing.ts', 'B8 大小写 typo 逐段命中（虚拟盘面确定性证据）');
    const rv = resolveCriteriaPaths({
      refs: ['renderer/src/thing.ts'], ownDeliverables: [], projectDeliverables: [],
      bases: ['/vfs'], exists: vfsExists, listDir: vfsList,
    });
    eq(rv.missing, [], 'B9 大小写 typo 在阶梯里同样解析成功');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

function sectionD10b(): void {
  console.log('\n【C】D10(b) 条件/否定判据里的可选路径不计 missing');

  // C1：条件判据（格力不做逆向 ⇒ gree-cloud.ts 本就不建）⇒ 不提取该引用。
  eq(criteriaPathRefs('若 src/adapters/gree-cloud.ts 不存在则跳过（格力不做逆向）'), [],
    'C1 `若…不存在则…` 行里的路径不取引用');
  eq(criteriaPathRefs('无需修改 docs/legacy.md；没有额外交付'), [],
    'C2 `无需` / `没有` 否定行里的路径不取引用');

  // C3 反证：普通判据里的路径仍被提取。
  eq(criteriaPathRefs('核对 renderer/src/AppLayout.tsx 的接线'), ['renderer/src/AppLayout.tsx'],
    'C3 普通判据的路径仍被提取');

  // C4：混合块——只有非条件行里的不存在路径进 missing。
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'rr-zx-20261208-1-fix-b1-c-'));
  try {
    fs.mkdirSync(path.join(root, 'src'), { recursive: true });
    fs.writeFileSync(path.join(root, 'src/real.ts'), 'x');
    const criteria = [
      '若 src/adapters/gree-cloud.ts 不存在则不建（条件路径）',
      '核对 src/missing-typo.ts 是否已接线',
      '确认 src/real.ts 存在',
    ].join('\n');
    const refs = criteriaPathRefs(criteria);
    eq(refs, ['src/missing-typo.ts', 'src/real.ts'], 'C4 条件行的路径被排除，普通行照常提取');
    const r = resolveCriteriaPaths({
      refs, ownDeliverables: [], projectDeliverables: [], bases: [root],
      exists: (p) => { try { return fs.existsSync(p); } catch { return false; } },
    });
    eq(r.missing, ['src/missing-typo.ts'], 'C5 只有真缺的普通判据进 missing（条件路径不背锅）');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

function sectionD10c(): void {
  console.log('\n【D】D10(c) 仍缺时判词点名路径');

  const payload = buildUnverifiedCheckPayload('criteria_path_missing', 'T0', {
    criteriaPathMissing: ['renderer/src/AppLayout.tsx'],
  });
  eq(payload.criteria_path_missing, ['renderer/src/AppLayout.tsx'], 'D1 缺项随载荷落账');
  const text = unverifiedReasonText(payload);
  ok(text.includes('renderer/src/AppLayout.tsx'), 'D2 判词点名缺哪条路径（用户可修 typo）');
}

function main(): void {
  sectionD1();
  sectionD10a();
  sectionD10b();
  sectionD10c();
  console.log(`\n合计：pass=${pass} fail=${fail}`);
  if (fail > 0) process.exit(1);
}

main();
