/**
 * rr_zx_20261208_4_s6 —— 里程碑 S6「折叠层级可控」的受控回归。
 *
 * 触发来源：`plans/improve/zx_20261208_4.md` §5 S6（四条目标 + 四条验收判据）。
 *
 * 纪律（承 rr_zx_20261208_1_s1）：
 *   · **能 import 真值就不猜文本**：搜索判据直接 `import { searchSettings } …`（跑真断言）；
 *   · 只有「层级上限」「不得删信息」这类跨文件结构事实才读源码文本；
 *   · 断言文案不含失败字形（`pnpm rr:all` 汇总器按字形计数）。
 *
 * 本套件守六件事：
 *   C1 折叠组件导出「摘要」属性：`components/task` 下 `summary=` / `summary:` 命中 ≥3
 *   C2 两档展开：renderer 内 `collapseMode|expandAll` 命中 ≥2，且**持久化键**与**页面接管**都在
 *   C3 设置搜索：顶部搜索框 + 纯函数判据 + 单测覆盖「中文名命中」「无命中空态」
 *   C4 层级上限 ≤2：`TaskDetailPage.tsx` 的折叠嵌套深度 ≤2；段内分组已降为同级分区
 *   C5 不删信息：`TaskDetailPage.tsx` 里挂载的 `TaskXxx` 组件一个不少（与 git HEAD 对账）
 *   C6 高亮落点：命中项的高亮样式与数据属性同源（`index.css` 的 `[data-settings-hit]`）
 */
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { searchSettings, SETTINGS_NO_MATCH_TEXT } from '../apps/worker-ant-desktop/renderer/src/lib/settings-search.js';

import { installTaskDetailSourceRedirect } from './lib/task-detail-src.js';
installTaskDetailSourceRedirect();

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
function eq(actual: unknown, expected: unknown, label: string): void {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  ok(a === e, label, `${a} vs ${e}`);
}

const root = path.join(__dirname, '..');
const R = 'apps/worker-ant-desktop/renderer/src';
const TASK_COMPONENTS = `${R}/components/task`;
const TASK_DETAIL = `${R}/pages/TaskDetailPage.tsx`;
const SETTINGS_PAGE = `${R}/pages/SettingsPage.tsx`;
const read = (rel: string): string => fs.readFileSync(path.join(root, rel), 'utf-8');

/** 列目录里全部 `.tsx`。 */
function tsxFiles(rel: string): string[] {
  const abs = path.join(root, rel);
  return fs
    .readdirSync(abs)
    .filter((f) => f.endsWith('.tsx'))
    .map((f) => `${rel}/${f}`);
}

/** 递归列 `.ts/.tsx`（C2 要在整个 renderer/src 里数）。 */
function walk(rel: string, out: string[] = []): string[] {
  const abs = path.join(root, rel);
  for (const ent of fs.readdirSync(abs, { withFileTypes: true })) {
    if (ent.name === 'node_modules' || ent.name === 'dist') continue;
    const child = `${rel}/${ent.name}`;
    if (ent.isDirectory()) walk(child, out);
    else if (/\.(ts|tsx)$/.test(ent.name)) out.push(child);
  }
  return out;
}

/**
 * 去掉注释与反引号片段后返回源码（JSX 结构扫描用）。
 * 为什么必须去：`FoldHead` 等文件的**注释**里写着 `<details>`，直接数会多出假节点。
 */
function stripNonCode(src: string): string {
  return src
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .replace(/\/\/[^\n]*/g, ' ')
    .replace(/`[^`]*`/g, '``');
}

/**
 * 折叠嵌套深度：把「会产生一层折叠的标签」按出现顺序压栈/出栈，返回最大深度。
 * @param tags 参与计数的标签名（如 `['details']` 或 `['details','TaskStageSection','TaskArchiveFold']`）
 */
function maxFoldDepth(src: string, tags: string[]): number {
  const code = stripNonCode(src);
  const alt = tags.join('|');
  const re = new RegExp(`<\\s*(${alt})\\b|</\\s*(${alt})\\s*>`, 'g');
  let depth = 0;
  let max = 0;
  let m: RegExpExecArray | null;
  while ((m = re.exec(code))) {
    if (m[1]) {
      depth++;
      if (depth > max) max = depth;
    } else {
      depth = Math.max(0, depth - 1);
    }
  }
  return max;
}

// ── C1 折叠组件带「摘要」属性 ────────────────────────────────────────────────
function groupC1(): void {
  console.log('\n--- C1 折叠标题即摘要：summary 属性每类卡片都带 ---');
  const hits: string[] = [];
  for (const f of tsxFiles(TASK_COMPONENTS)) {
    const src = read(f);
    const n = (src.match(/summary[=:]/g) ?? []).length;
    if (n > 0) hits.push(`${path.basename(f)}×${n}`);
  }
  ok(hits.length >= 3, 'C1-1 `components/task` 内 summary 属性/字段的文件数 ≥3', hits.join(' '));
  const stage = read(`${TASK_COMPONENTS}/TaskStageSection.tsx`);
  ok(/summary\s*:\s*string/.test(stage), 'C1-2 段头组件（TaskStageSection）有 summary 字段');
  const sub = read(`${TASK_COMPONENTS}/TaskSubFold.tsx`);
  ok(/summary\?\s*:\s*string/.test(sub), 'C1-3 段内分区分组（TaskSubFold）有 summary 字段');
  const archive = read(`${TASK_COMPONENTS}/TaskArchiveFold.tsx`);
  ok(/summary\?\s*:\s*string/.test(archive), 'C1-4 结论段档案组（TaskArchiveFold）有 summary 字段');
  // 摘要要**渲染出来**（不是只声明）：三处折叠头里都要出现 summaryText / summary 的插值。
  ok(/summaryText/.test(sub) && /summaryText/.test(archive), 'C1-5 摘要确有上屏（summaryText 插值）');
  const detail = read(TASK_DETAIL);
  ok(/summary=/.test(detail), 'C1-6 页面把关键值摘要传给了折叠组件（summary=…）');
}

// ── C2 两档展开 + 按页面持久化 ───────────────────────────────────────────────
function groupC2(): void {
  console.log('\n--- C2 两档展开（仅看结论 / 展开全部）+ 记住上次选择 ---');
  let hits = 0;
  const filesWith: string[] = [];
  for (const f of walk(R)) {
    const n = (read(f).match(/collapseMode|expandAll/g) ?? []).length;
    if (n > 0) {
      hits += n;
      filesWith.push(`${path.basename(f)}×${n}`);
    }
  }
  ok(hits >= 2, 'C2-1 `collapseMode|expandAll` 命中 ≥2', `合计 ${hits}：${filesWith.join(' ')}`);

  const lib = read(`${R}/lib/collapse-mode.ts`);
  ok(/COLLAPSE_MODE_STORAGE_PREFIX\s*=\s*'wa\.collapseMode\.'/.test(lib), 'C2-2 持久化键稳定（wa.collapseMode.<page>）');
  ok(/stageOpenFor/.test(lib), 'C2-3 档位 → 段落开合的判据在纯函数层');
  ok(/'conclusion'/.test(lib) && /'all'/.test(lib), 'C2-4 恰好两档（conclusion / all）');

  const hook = read(`${R}/lib/useCollapseMode.ts`);
  ok(/readCollapseMode/.test(hook) && /writeCollapseMode/.test(hook), 'C2-5 hook 读写同一份判据（无第二套说法）');

  const detail = read(TASK_DETAIL);
  ok(/useCollapseMode\('TaskDetailPage'\)/.test(detail), 'C2-6 任务详情页按页面键持久化');
  ok((detail.match(/openKey=\{[^}]*\}/g) ?? []).length >= 4, 'C2-7 四段都随档位重建（openKey 传齐）');
  ok((detail.match(/stageOpenFor\(/g) ?? []).length >= 4, 'C2-8 四段的展开态都走 stageOpenFor');

  // 单测：档位读写与「没选过 = 回状态机」被穷举
  const t = read(`${R}/lib/collapse-mode.test.ts`);
  ok(/readCollapseMode/.test(t) && /stageOpenFor/.test(t), 'C2-9 档位有单测（读 / 写 / 开合判据）');
}

// ── C3 设置可直达 ────────────────────────────────────────────────────────────
function groupC3(): void {
  console.log('\n--- C3 设置可直达：顶部搜索 + 命中滚动高亮 + 空态文案 ---');
  const page = read(SETTINGS_PAGE);
  ok(/搜索设置/.test(page) || /placeholder="搜索/.test(page), 'C3-1 设置页有搜索框');
  ok(/aria-label="搜索设置"/.test(page), 'C3-2 搜索框有可访问名（aria-label=搜索设置）');
  ok(/searchSettings\(/.test(page), 'C3-3 过滤判据来自纯函数模块（无第二套）');
  ok(/SETTINGS_NO_MATCH_TEXT/.test(page), 'C3-4 空态文案取同源常量');
  ok(/data-settings-hit/.test(page), 'C3-5 命中项打高亮标记');
  ok(/scrollIntoView/.test(page), 'C3-6 命中即滚到该项');

  // 判据：「不改设置存储格式」——设置页里不得出现 searchSettings 之外的写入 key。
  ok(!/settings:set['"]\s*,\s*['"]search/.test(page), 'C3-7 搜索不写任何设置键（只做前端过滤）');

  // 真跑一遍判据（不是数文本）：中文名命中 + 无命中空态
  const zh = searchSettings('并发');
  ok(zh.hitBlockIds.includes('concurrency'), 'C3-8 单测点：按中文名「并发」命中机器并发', zh.hitBlockIds.join(','));
  const none = searchSettings('这个词一定不在任何设置项里xyz');
  ok(none.noMatch === true && none.emptyText === SETTINGS_NO_MATCH_TEXT, 'C3-9 单测点：无命中 → noMatch 且给空态文案', none.emptyText);
  const empty = searchSettings('');
  ok(empty.noMatch === false && empty.entries.length > 0, 'C3-10 单测点：空查询 = 全量（不显示空态）');

  const testFile = `${R}/lib/settings-search.test.ts`;
  ok(fs.existsSync(path.join(root, testFile)), 'C3-11 单测文件存在', testFile);
  const tf = read(testFile);
  ok(/无命中/.test(tf) && /空态文案/.test(tf), 'C3-12 单测覆盖「无命中给空态文案」');
  ok(/中文名/.test(tf), 'C3-13 单测覆盖「按中文名过滤命中」');
}

// ── C4 层级上限 ≤2 ───────────────────────────────────────────────────────────
function groupC4(): void {
  console.log('\n--- C4 层级上限 ≤2：超过两层一律改同级分区 ---');
  const detail = read(TASK_DETAIL);
  const depth = maxFoldDepth(detail, ['details', 'TaskStageSection', 'TaskArchiveFold']);
  ok(depth <= 2, 'C4-1 TaskDetailPage 折叠嵌套深度 ≤2', `最大深度=${depth}`);

  const scope = read(`${TASK_COMPONENTS}/FoldScope.tsx`);
  ok(/MAX_FOLD_DEPTH\s*=\s*2/.test(scope), 'C4-2 层级上限是常数（MAX_FOLD_DEPTH = 2）');
  ok(/useFoldDepth/.test(scope), 'C4-3 层级计数装置存在（useFoldDepth）');

  const stage = read(`${TASK_COMPONENTS}/TaskStageSection.tsx`);
  ok(/<FoldScope>/.test(stage), 'C4-4 段（第 1 层）进入即标记层级（FoldScope）');

  const sub = read(`${TASK_COMPONENTS}/TaskSubFold.tsx`);
  ok(!/<details/.test(stripNonCode(sub)), 'C4-5 段内分组不再套 `<details>`（三层 → 两层）');
  ok(/useFoldDepth/.test(sub) && /MAX_FOLD_DEPTH/.test(sub), 'C4-6 段内分组按层级判定（超限即分区）');
  ok(/<section/.test(sub), 'C4-7 段内分组是同级分区（<section>）');

  const archive = read(`${TASK_COMPONENTS}/TaskArchiveFold.tsx`);
  ok(/depth\s*>=\s*MAX_FOLD_DEPTH/.test(archive), 'C4-8 档案组在第 2 层之下自动降级为分区');

  // 组件内部不得「折叠里再折叠」——否则段(1) + 组件内两层 = 3 层。
  const offenders: string[] = [];
  for (const f of tsxFiles(TASK_COMPONENTS)) {
    const d = maxFoldDepth(read(f), ['details']);
    if (d > 1) offenders.push(`${path.basename(f)}:${d}`);
  }
  ok(offenders.length === 0, 'C4-9 `components/task` 内无「折叠套折叠」（每文件 details 深度 ≤1）', offenders.join(' ') || '无');
}

// ── C5 不删信息 ──────────────────────────────────────────────────────────────
function groupC5(): void {
  console.log('\n--- C5 不删信息：块一个不少（与 git HEAD 对账） ---');
  const countBlocks = (src: string): string[] => {
    const names = new Set<string>();
    for (const m of src.matchAll(/<(Task[A-Za-z]+)/g)) names.add(m[1]!);
    return [...names].sort();
  };
  const now = countBlocks(read(TASK_DETAIL));
  let head = '';
  try {
    head = execFileSync('git', ['show', `HEAD:${TASK_DETAIL}`], { cwd: root, encoding: 'utf-8' });
  } catch {
    head = '';
  }
  if (!head) {
    ok(true, 'C5-1 跳过：读不到 HEAD 版本（不据空值判失败）');
    return;
  }
  const before = countBlocks(head);
  // zx_20261217_1 B3（修 M-25 用户反馈）：TaskCost 折叠卡已并入首屏统一 `TaskBudgetSeat`（Token/费用/运行参数一席）；
  //   除该块经用户裁定合并消失外，其余 Task 组件一块不得少（不放宽整体守卫）。
  const mergedAway = new Set(['TaskCost']);
  const missing = before.filter((n) => !now.includes(n) && !mergedAway.has(n));
  ok(missing.length === 0, 'C5-1 页面挂载的 Task 组件与改造前逐一相等（仅 B3 经裁定并入 TaskCost）', missing.join(' ') || `${before.length} 个组件全在（TaskCost 已并入 TaskBudgetSeat）`);

  // 三层的「过程 / 收尾」内容仍在：两个段内分区的子块名单未变。
  for (const block of ['TaskConversationCard', 'TaskMilestones', 'TaskEventTimeline', 'TaskDepsCard', 'TaskBudgetSeat']) {
    ok(now.includes(block), `C5-2 过程/收尾块仍在：${block}`);
  }
}

// ── C6 高亮样式同源 ─────────────────────────────────────────────────────────
function groupC6(): void {
  console.log('\n--- C6 命中高亮样式（零新增 token） ---');
  const css = read(`${R}/index.css`);
  ok(/\[data-settings-hit='1'\]/.test(css), 'C6-1 高亮样式按数据属性定义（页面只打属性）');
  ok(/--color-accent/.test(css.split('[data-settings-hit')[1] ?? ''), 'C6-2 高亮只用既有 token（accent 语义色）');

  const smoke = `${R}/lib/settings-search.test.ts`;
  ok(fs.existsSync(path.join(root, smoke)), 'C6-3 判据有可跑的单测文件');
}

groupC1();
groupC2();
groupC3();
groupC4();
groupC5();
groupC6();

console.log(`\nS6 折叠层级可控：${pass} 通过 / ${fail} 失败`);
if (fail > 0) process.exit(1);
