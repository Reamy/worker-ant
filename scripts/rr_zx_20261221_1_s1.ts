/**
 * rr_zx_20261221_1_s1 —— 里程碑 S1「任务详情页扁平化重构：页面壳 + 区块组件」的受控回归。
 *
 * 触发来源：`plans/improve/zx_20261221_1.md` §4 S1（目标 / 落点 / 十条验收判据）。
 *
 * 本套件守九件事（对应方案 S1 判据 1–6 + 锚点/不变量）：
 *   C1 壳瘦身：`TaskDetailPage.tsx` ≤ 400 行
 *   C2 区块行数：`pages/task-detail/*.tsx` 每个 ≤ 600 行
 *   C3 状态下沉：壳 `useState(` 计数 ≤ 20（基线 115）
 *   C4 超长行清零：壳 + task-detail 单行 >2000 字符 = 0（基线 2）
 *   C5 八枚 `stage-*` 锚点与 `TaskStageNav` 8 项 STAGES 均在
 *   C6 折叠/进度/恢复/横幅/验收块锚点仍在壳或子组件中
 *   C7 壳 JSX 直接渲染的一级区块组件 ≤ 7（不含弹窗/导航）
 *   C8 不变量：壳不再 import `main/core`（core 只经纯模块 lib/hook 引），无同名 `TaskHeader` 冲突
 */
import fs from 'node:fs';
import path from 'node:path';

let pass = 0;
let fail = 0;
function ok(cond: boolean, label: string, detail?: string): void {
  if (cond) {
    pass++;
    console.log(`  ok ${label}${detail ? ` — ${detail}` : ''}`);
  } else {
    fail++;
    console.error(`  FAIL ${label}${detail ? ` — ${detail}` : ''}`);
  }
}
function eq(actual: unknown, expect: unknown, label: string): void {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expect);
  ok(a === e, label, `${a} vs ${e}`);
}

const root = path.join(__dirname, '..');
const R = 'apps/worker-ant-desktop/renderer/src';
const SHELL = `${R}/pages/TaskDetailPage.tsx`;
const TD_DIR = `${R}/pages/task-detail`;
const read = (rel: string): string => fs.readFileSync(path.join(root, rel), 'utf-8');
const readAll = (): string => {
  const files = fs.readdirSync(path.join(root, TD_DIR)).filter((f) => f.endsWith('.tsx')).sort();
  return files.map((f) => read(`${R}/pages/task-detail/${f}`)).join('\n');
};

/** 8 枚 stage-* 锚点（与 TaskStageNav 的 STAGES 8 项同一个 id 集合）。 */
const STAGE_IDS = [
  'stage-budget',
  'stage-wait',
  'stage-conclusion',
  'stage-milestones',
  'stage-artifacts',
  'stage-exec',
  'stage-accept',
  'stage-close',
];

function groupC1(): void {
  console.log('\n--- C1 壳瘦身：TaskDetailPage.tsx ≤ 400 行 ---');
  const lines = read(SHELL).split('\n').length;
  ok(lines <= 400, 'C1-1 壳 ≤ 400 行', `${lines} 行`);
}

function groupC2(): void {
  console.log('\n--- C2 区块行数：task-detail/*.tsx 每个 ≤ 600 行 ---');
  const files = fs.readdirSync(path.join(root, TD_DIR)).filter((f) => f.endsWith('.tsx')).sort();
  ok(files.length >= 3, 'C2-1 区块组件 ≥3 个', files.join(','));
  let maxLines = 0;
  for (const f of files) {
    const n = read(`${R}/pages/task-detail/${f}`).split('\n').length;
    maxLines = Math.max(maxLines, n);
    ok(n <= 600, `C2-2 ${f} ≤ 600 行`, `${n} 行`);
  }
}

function groupC3(): void {
  console.log('\n--- C3 状态下沉：壳 useState ≤ 20（基线 115）---');
  const cnt = (read(SHELL).match(/useState\(/g) ?? []).length;
  ok(cnt <= 20, 'C3-1 壳 useState 计数 ≤ 20', `${cnt} 处`);
}

function groupC4(): void {
  console.log('\n--- C4 超长行清零：>2000 字符 = 0（基线 2）---');
  const files = [SHELL, ...fs.readdirSync(path.join(root, TD_DIR)).filter((f) => f.endsWith('.tsx')).map((f) => `${R}/pages/task-detail/${f}`)];
  const bad: string[] = [];
  for (const f of files) {
    read(f).split('\n').forEach((line, i) => {
      if (line.length > 2000) bad.push(`${path.basename(f)}:${i + 1}(${line.length})`);
    });
  }
  eq(bad, [], 'C4-1 超 2000 字符行 = 0');
}

function groupC5(): void {
  console.log('\n--- C5 八枚 stage-* 锚点 + TaskStageNav 8 项 STAGES ---');
  const body = read(SHELL) + '\n' + readAll();
  const missing = STAGE_IDS.filter((id) => !body.includes(`id="${id}"`));
  eq(missing, [], 'C5-1 八枚 `id="stage-*"` 锚点都在壳或子组件中');
  const nav = read(`${R}/components/task/TaskStageNav.tsx`);
  const navIds = STAGE_IDS.filter((id) => nav.includes(`id: '${id}'`));
  eq(navIds, STAGE_IDS, 'C5-2 TaskStageNav 的 STAGES 含全部 8 项');
  ok(read(SHELL).includes('<TaskStageNav'), 'C5-3 壳仍挂载 TaskStageNav');
}

function groupC6(): void {
  console.log('\n--- C6 折叠/恢复/横幅/验收块锚点仍在 ---');
  // 状态下沉后新载体：`hooks/useTaskDetailState.ts` 承担 collapseMode 两档与 scrollTop 恢复。
  const HOOK = `${R}/hooks/useTaskDetailState.ts`;
  const body = read(SHELL) + '\n' + readAll() + '\n' + read(HOOK);
  ok(body.includes('stageOpenFor'), 'C6-1 `stageOpenFor` 状态机引用在');
  ok(body.includes('collapseMode'), 'C6-2 两档展开（collapseMode）引用在');
  ok(body.includes("getElementById('app-scroll')"), 'C6-3 scrollTop 恢复逻辑在', '壳/区块/hook 三处载体');
  ok(body.includes('pausedBannerHeadline'), 'C6-4 暂停横幅（pausedBannerHeadline）在');
  ok(body.includes('TaskAcceptance'), 'C6-5 验收块（TaskAcceptance）引用在');
  ok(body.includes("getElementById('acceptance-check')"), 'C6-6 验收块锚点（acceptance-check）在');
}

function groupC7(): void {
  console.log('\n--- C7 壳一级区块组件 ≤ 7（不含弹窗/导航）---');
  // 壳直接渲染的 `Detail*` 区块组件（区块叶子如 DetailBadges/TaskCostSection 是二/三级，不计为壳一级）。
  const shell = read(SHELL);
  const blocks = [...shell.matchAll(/<Detail[A-Z][A-Za-z]*\b/g)].map((m) => m[0]);
  const distinct = [...new Set(blocks)];
  ok(distinct.length <= 7, 'C7-1 壳一级区块组件 ≤ 7', distinct.join(','));
  // TaskStageNav 属导航，不计入一级区块；区分为独立导航组件的证据。
  ok(shell.includes('<TaskStageNav />'), 'C7-2 导航独立于区块（TaskStageNav 单列）');
}

function groupC8(): void {
  console.log('\n--- C8 不变量：壳不引 main/core、无同名冲突 ---');
  const shell = read(SHELL);
  ok(!/from '\.\.\/\.\.\/\.\.\/src\/main\//.test(shell), 'C8-1 壳不再直接引 `main/core`（core 经纯模块/hook）');
  ok(!shell.includes('components/task/TaskHeader'), 'C8-2 壳不 import 与新区块同名的 TaskHeader');
  // 壳仅作编排：不 import 既有深层区块组件本体（TaskProgress 等已进 DetailProcess）。
  ok(!shell.includes("from '../components/task/TaskProgress'"), 'C8-3 壳不直接渲染过程段深层组件');
}

function main(): void {
  console.log('\n########## zx_20261221_1 S1 · 任务详情页扁平化重构 ##########');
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
console.log(`\n${fail === 0 ? 'PASS' : 'FAIL'} rr_zx_20261221_1_s1: ${pass} 通过 / ${fail} 失败\n`);
process.exit(fail === 0 ? 0 : 1);