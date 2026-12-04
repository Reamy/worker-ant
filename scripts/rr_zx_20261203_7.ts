/**
 * zx_20261203_7 「界·约」受控回归。
 *
 * 分组（与方案 §4 批次一一对应）：
 *   S1 界：方案全局边界抽取 + 生成期写入任务描述 + 执行期上下文块
 *   S2 约：收口核对"本任务改动 ∩ 方案明确排除的仓"
 *
 * 纪律：直引生产实现；两只标本（有/无边界、命中/不命中）；静态接线按符号钉；build 由 checkBuildPins 派生核对。
 */
import path from 'node:path';
import fs from 'node:fs';
import { checkBuildPins, buildNotOlderThan } from './lib/rr-pins.js';
import { extractPlanBoundaries, detectExcludedRepoWrites } from '../apps/worker-ant-desktop/src/main/core/plan-boundaries.js';
import { buildPlanMilestoneBrief } from '../apps/worker-ant-desktop/src/main/core/plan-milestone-brief.js';
import { CONTEXT_BLOCK_ORDER, STABLE_PREFIX_BLOCKS } from '../apps/worker-ant-desktop/src/main/core/exec-context.js';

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
const A = 'apps/worker-ant-desktop';
const SELF = path.basename(__filename).replace(/\.ts$/, '');

// 与真方案同形：§2.1 受控仓库 + §2.2 非目标（不改造…mp/）+ S6 里程碑
const PLAN = [
  '### 2.1 范围',
  '',
  '| 受控仓库 | `backend/`（新后端）、`mini-mp/`（新小程序）、`org-web/`、`platform-web/` |',
  '',
  '### 2.2 非目标（明确排除）',
  '',
  '- 不改造老后端（`yishouli_backend/`）与老小程序（`mp/`）。',
  '- 不新增收入侧「收入手续费」字段。',
  '',
  '### S6 提现手续费固定 1 元/笔与渠道成本对账',
  '',
  '实施提现固定费与渠道对账。',
].join('\n');

function sectionS1(): void {
  console.log('\n【S1】方案全局边界抽取与注入');

  // S1-1 抽取（有边界）
  const b = extractPlanBoundaries(PLAN);
  ok(b !== null, 'S1-1a 有非目标段 ⇒ 抽到边界');
  ok(!!b && b.text.includes('不改造') && b.text.includes('受控仓库'), 'S1-1b 边界文本含非目标与受控仓库');
  eq(b?.excludedRepos.slice().sort(), ['mp', 'yishouli_backend'], 'S1-1c 排除仓 = mp / yishouli_backend');
  // 两只标本：无非目标段 ⇒ null
  eq(extractPlanBoundaries('### 1 背景\n\n只有背景，没有非目标。'), null, 'S1-1d 无非目标段 ⇒ null（不猜）');
  // 有受控仓库、无否定仓 ⇒ text 有、排除仓为空
  const onlyControlled = extractPlanBoundaries('| 受控仓库 | `backend/`、`org-web/` |');
  ok(!!onlyControlled && onlyControlled.text.includes('受控仓库') && onlyControlled.excludedRepos.length === 0,
    'S1-1e 只有受控仓库 ⇒ 文本在、排除仓为空');

  // S1-2 生成期：实施任务描述带全局边界
  const brief = buildPlanMilestoneBrief({ planTitle: '资金方案', milestone: 'S6', markdown: PLAN, docPath: '/repo/plans/finance.md' });
  ok(brief !== null, 'S1-2a 抽到 S6 里程碑简报');
  ok(!!brief && brief.boundaries.includes('不改造'), 'S1-2b 简报 boundaries 含非目标');
  ok(!!brief && brief.description.includes('【方案全局边界（所有里程碑适用）】') && brief.description.includes('不改造'), 'S1-2c 任务描述含全局边界块（0→1）');

  // S1-3 执行期上下文块：符号在册（顺序真源 + 稳定前缀之外）
  ok(CONTEXT_BLOCK_ORDER.includes('plan_boundaries' as never), 'S1-3a CONTEXT_BLOCK_ORDER 含 plan_boundaries');
  const di = CONTEXT_BLOCK_ORDER.indexOf('dispatch_knowledge' as never);
  const pi = CONTEXT_BLOCK_ORDER.indexOf('plan_boundaries' as never);
  ok(di >= 0 && pi === di + 1, 'S1-3b plan_boundaries 紧随 dispatch_knowledge（随任务而变）');
  ok(!(STABLE_PREFIX_BLOCKS as readonly string[]).includes('plan_boundaries'), 'S1-3c 不在稳定前缀内');
  const ctxSrc = fs.readFileSync(path.join(root, A, 'src/main/core/exec-context.ts'), 'utf-8');
  ok(ctxSrc.includes('extractPlanBoundaries') && ctxSrc.includes('readPlanMarkdown') && ctxSrc.includes('schemeRefPlanTaskId'),
    'S1-3d 执行期注入接线在册');
}

function sectionS2(): void {
  console.log('\n【S2】收口越界核对');

  const wd = '/repo';
  const hits = detectExcludedRepoWrites(PLAN, [
    '/repo/mp/src/pages/worker/income/income.vue',
    '/repo/backend/src/main/java/X.java',
    '/other/mp/should-not-count.vue',
  ], wd);
  eq(hits.map((h) => h.repo), ['mp'], 'S2-1 mp 路径命中排除仓（backend 不误报、工作目录外不算）');
  eq(hits[0]?.path, 'mp/src/pages/worker/income/income.vue', 'S2-2 命中路径为相对工作目录');
  eq(detectExcludedRepoWrites(PLAN, ['/repo/backend/src/main/java/X.java'], wd), [], 'S2-3 只改受控仓 ⇒ 无越界');
  eq(detectExcludedRepoWrites('### 1 背景\n无边界', ['/repo/mp/a.vue'], wd), [], 'S2-4 方案无非目标 ⇒ 不产生越界');

  const finSrc = fs.readFileSync(path.join(root, A, 'src/main/core/tools/control-finalize.ts'), 'utf-8');
  ok(finSrc.includes('detectExcludedRepoWrites') && finSrc.includes('方案明确排除的仓'), 'S2-5 finalize 越界核对接线在册');
}

async function main(): Promise<void> {
  sectionS1();
  sectionS2();

  {
    checkBuildPins(ok, { distDir: path.join(root, A, 'dist') });
    const src = fs.readFileSync(path.join(root, A, 'src/main/core/agent-executor.ts'), 'utf-8');
    const m = /build:\s*'(zx_\d{8}(?:_\d+)?)'/.exec(src);
    const tag = m?.[1] ?? '';
    ok(buildNotOlderThan(tag, SELF.replace(/^rr_/, '')), 'build 不早于本套件轮次', `${tag} vs ${SELF}`);
    ok(fs.existsSync(path.join(root, 'plans/improve', `${SELF.replace(/^rr_/, '')}.md`)), '本轮方案文件在场');
  }

  console.log(`\n${pass} passed, ${fail} failed`);
  if (fail > 0) process.exitCode = 1;
}

main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
