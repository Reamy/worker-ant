/**
 * zx_20261128_2 B1：给纯图标 `<button>` 补 `aria-label`。
 *
 * 用法：
 *   apps/worker-ant-desktop/node_modules/.bin/tsx scripts/tool-aria-labels.ts          # dry-run
 *   apps/worker-ant-desktop/node_modules/.bin/tsx scripts/tool-aria-labels.ts --apply  # 写回
 *
 * 纪律：
 *   · **只插入属性**（在 `<button` 后插 `aria-label="…"`），不重建 JSX 结构；
 *   · 有字面 `title` ⇒ 同值作可读名；无 title ⇒ 按图标组件名查表；
 *   · 查不到就**拒绝应用并列出**，不猜一个名字；
 *   · 已有 `aria-label`/`aria-labelledby` 的一律不动。
 */
import fs from 'node:fs';
import path from 'node:path';
import { scanButtons, tsxFiles, deriveAriaLabel } from './lib/jsx-buttons.js';

const apply = process.argv.includes('--apply');
const root = path.join(__dirname, '..');
const dir = path.join(root, 'apps/worker-ant-desktop/renderer/src');
const files = tsxFiles(dir);

function esc(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/"/g, '&quot;');
}
function lineOf(src: string, off: number): number {
  return src.slice(0, off).split('\n').length;
}

let iconOnly = 0;
let already = 0;
let fixable = 0;
let applied = 0;
const unresolved: string[] = [];

for (const f of files) {
  const src = fs.readFileSync(f, 'utf8');
  const btns = scanButtons(src).filter((b) => b.isIconOnly);
  if (btns.length === 0) continue;
  const inserts: Array<{ at: number; text: string }> = [];
  for (const b of btns) {
    iconOnly += 1;
    if (b.hasAria) { already += 1; continue; }
    // 有动态 title（`title={…}`）时，直接把同一表达式镜像成 aria-label——不猜内容。
    const derived = deriveAriaLabel(b);
    const attr = derived != null
      ? ` aria-label="${esc(derived)}"`
      : (b.titleExpr ? ` aria-label={${b.titleExpr}}` : null);
    if (!attr) {
      unresolved.push(`${path.relative(root, f)}:${lineOf(src, b.start)}  <button${b.attrs.slice(7, 60).replace(/\s+/g, ' ')}…`);
      continue;
    }
    fixable += 1;
    if (apply) inserts.push({ at: b.start + '<button'.length, text: attr });
  }
  if (apply && inserts.length > 0) {
    // 倒序插入，偏移不互扰
    let next = src;
    for (const ins of inserts.sort((a, b) => b.at - a.at)) {
      next = next.slice(0, ins.at) + ins.text + next.slice(ins.at);
    }
    fs.writeFileSync(f, next);
    applied += inserts.length;
  }
}

console.log(`纯图标按钮：${iconOnly}；已有可读名：${already}；可自动补：${fixable}；未解决：${unresolved.length}`);
if (unresolved.length > 0) {
  console.log('--- 需要人工补（不猜） ---');
  for (const u of unresolved) console.log(u);
}
if (apply) console.log(`已写入 ${applied} 处 aria-label。`);
else console.log('dry-run：未写文件（加 --apply 才写）。');
if (apply && unresolved.length > 0) process.exitCode = 1;
