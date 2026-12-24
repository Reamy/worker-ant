/**
 * zx_20261130_1「明·色」受控复跑。
 *
 * 病：任务详情「等待你的回复」里的**推荐选项**按钮，文字色 `text-warn` 与悬停底色
 *     `hover:bg-warn` 用的是同一个语义色 token ⇒ 悬停后文字与底同色，浅色/暗色两主题都几乎看不见。
 * 修：悬停改为「实底 warn + 纸色字」（`hover:bg-warn hover:text-paper`），两主题均高对比。
 * 守：分类器 `isUnreadableWarnHover` 以两只标本自证（坏样本必中、好样本必不中），再对全 renderer
 *     静态 `className` 扫面，凡「文字色 = 悬停底色」即红。
 *
 * 纪律（承 CLAUDE.md 与 auto-memory）：
 *   · 断言文案不含失败字形；不以轮次字面量做等值断言（build 钉由 `checkBuildPins` 派生核对）。
 *   · 分类器须两只标本同试，避免谓词过宽（全票通过）或过窄（漏网）。
 */
import path from 'node:path';
import fs from 'node:fs';
import { checkBuildPins } from './lib/rr-pins.js';

import { installTaskDetailSourceRedirect } from './lib/task-detail-src.js';
installTaskDetailSourceRedirect();

let pass = 0;
let fail = 0;
let skipped = 0;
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
const R = path.join(root, 'apps/worker-ant-desktop/renderer/src');

/** 实底 warn 悬停 token（含 `/NN` 透明度变体），排除 `hover:bg-warn-soft`。 */
const SOLID_WARN_HOVER = /^hover:bg-warn(\/\d{1,3})?$/;

/**
 * 判 className 是否「悬停后不可读」：
 *   含实底 `hover:bg-warn` ∧ 含 `text-warn`（默认文字就是 warn 色）∧ 未把文字翻成纸色。
 * 三个条件都满足时，悬停态文字色与底色同为 warn ⇒ 对比度 1:1。
 */
function isUnreadableWarnHover(cls: string): boolean {
  const toks = cls.split(/\s+/).filter(Boolean);
  const hasSolidHover = toks.some((t) => SOLID_WARN_HOVER.test(t));
  if (!hasSolidHover) return false;
  if (!toks.includes('text-warn')) return false;
  if (toks.includes('text-paper') || toks.includes('hover:text-paper')) return false;
  return true;
}

// ── A 组「标」分类器两只标本 ─────────────────────────────────────────────────

{
  ok(isUnreadableWarnHover('bg-warn-soft/60 text-warn hover:bg-warn transition-colors') === true,
    'A1 坏样本：文字色 = 悬停实底 warn 判为不可读');
  ok(isUnreadableWarnHover('bg-warn-soft/60 text-warn hover:bg-warn/90') === true,
    'A2 坏样本：悬停实底 warn 透明度变体也判为不可读');
  ok(isUnreadableWarnHover('bg-warn-soft/60 text-warn hover:bg-warn hover:text-paper') === false,
    'A3 好样本：悬停翻纸色判为可读');
  ok(isUnreadableWarnHover('bg-warn text-paper hover:bg-warn') === false,
    'A4 好样本：纸色文字判为可读');
  ok(isUnreadableWarnHover('text-warn hover:bg-warn-soft') === false,
    'A5 好样本：悬停软底判为可读');
  ok(isUnreadableWarnHover('bg-warn-soft text-ok hover:bg-warn') === false,
    'A6 好样本：悬停实底 warn 但文字非 warn 色判为可读');
}

// ── B 组「点」修复点正面断言 ─────────────────────────────────────────────────

{
  const page = fs.readFileSync(path.join(R, 'pages/TaskDetailPage.tsx'), 'utf-8');
  // zx_20261202_5 补：选项先经 buildAwaitingOptionsView 合并/拆条，渲染名改为 awaitDisplayOpts。
  const awaitLine = page.split('\n').find((l) => l.includes('awaitDisplayOpts.map((o, i)')) ?? '';
  ok(awaitLine.length > 0, 'B1 待答推荐选项渲染行在场（awaitDisplayOpts.map 逐项按钮）');
  const toks = awaitLine.split(/\s+/);
  ok(toks.includes('text-warn') && toks.includes('hover:text-paper')
      && toks.some((t) => SOLID_WARN_HOVER.test(t)),
    'B2 推荐选项悬停：实底 warn 时文字翻纸色');
  ok(isUnreadableWarnHover(awaitLine) === false, 'B3 推荐选项命中分类器为「可读」');
  ok(toks.includes('bg-warn-soft/60'), 'B4 推荐选项默认软底未改（仅修悬停）');
}

// ── C 组「扫」全 renderer 零命中 ─────────────────────────────────────────────

function walk(dir: string): string[] {
  const out: string[] = [];
  for (const name of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, name.name);
    if (name.isDirectory()) out.push(...walk(p));
    else if (/\.(tsx|ts)$/.test(name.name)) out.push(p);
  }
  return out;
}

{
  const offenders: string[] = [];
  let scanned = 0;
  for (const file of walk(R)) {
    const txt = fs.readFileSync(file, 'utf-8');
    const classStrs: string[] = [];
    for (const m of txt.matchAll(/className="([^"]*)"/g)) classStrs.push(m[1]!);
    for (const m of txt.matchAll(/className=\{`([^`]*)`\}/g)) classStrs.push(m[1]!);
    scanned += classStrs.length;
    for (const cls of classStrs) {
      if (isUnreadableWarnHover(cls)) offenders.push(`${path.relative(root, file)} :: ${cls}`);
    }
  }
  ok(scanned > 0, `C1 扫到 className 字面量（${scanned} 条）`);
  ok(offenders.length === 0,
    `C2 全 renderer 无「文字色 = 悬停底色」的不可读悬停（发现 ${offenders.length} 处）`,
    offenders.slice(0, 5).join(' | '));
}

// ── D 组「证」build 钉 ──────────────────────────────────────────────────────

{
  checkBuildPins(ok);
}

console.log(`\n${pass} passed, ${fail} failed, ${skipped} skipped`);
process.exit(fail === 0 ? 0 : 1);
