/**
 * zx_20261128_3 P2（UI-3）：把页面里的**顶层统一卡片容器**迁到 `Card` / `Section`。
 *
 * 用法：
 *   apps/worker-ant-desktop/node_modules/.bin/tsx scripts/tool-card-primitives.ts          # dry-run
 *   apps/worker-ant-desktop/node_modules/.bin/tsx scripts/tool-card-primitives.ts --apply
 *
 * 纪律：
 *   · 只认 `className` **字面量**里同时含 `bg-white` + `border` + `rounded-control|rounded-card` 的 `<div>`；
 *   · 只迁**顶层**（嵌套在另一张同形卡内的不迁，避免卡片套卡片）；
 *   · 有 `shadow-*` 用 `Card`（抬升），否则用 `Section`；
 *   · `padded={false}` + 保留原 padding/边框色/布局类，避免二次内边距；
 *   · 动态 `className` 不猜，报告出来人工看。
 */
import fs from 'node:fs';
import path from 'node:path';

const apply = process.argv.includes('--apply');
const root = path.join(__dirname, '..');
const dir = path.join(root, 'apps/worker-ant-desktop/renderer/src/pages');

function skipQuoted(src: string, i: number): number {
  const q = src[i]!;
  let j = i + 1;
  while (j < src.length) {
    if (src[j] === '\\') { j += 2; continue; }
    if (src[j] === q) return j + 1;
    j += 1;
  }
  return src.length;
}
function skipBrace(src: string, i: number): number {
  let depth = 0; let j = i;
  while (j < src.length) {
    const c = src[j]!;
    if (c === '"' || c === "'" || c === '`') { j = skipQuoted(src, j); continue; }
    if (c === '{') depth += 1;
    else if (c === '}') { depth -= 1; if (depth === 0) return j + 1; }
    j += 1;
  }
  return src.length;
}
function tagEnd(src: string, start: number): number {
  let i = start + '<div'.length;
  while (i < src.length) {
    const c = src[i]!;
    if (c === '"' || c === "'" || c === '`') { i = skipQuoted(src, i); continue; }
    if (c === '{') { i = skipBrace(src, i); continue; }
    if (c === '>') return i;
    i += 1;
  }
  return -1;
}

interface Cand { start: number; end: number; close: number; cls: string; }

function findCandidates(src: string): Cand[] {
  const out: Cand[] = [];
  const re = /<div\b/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(src)) !== null) {
    const start = m.index;
    const te = tagEnd(src, start);
    if (te < 0) continue;
    const attrs = src.slice(start, te + 1);
    const clsM = attrs.match(/\bclassName\s*=\s*"([^"]*)"/);
    if (!clsM) continue;
    const cls = clsM[1]!;
    const cardLike = /\bbg-white\b/.test(cls) && /\bborder\b/.test(cls)
      && /\brounded-(control|card)\b/.test(cls);
    if (!cardLike) continue;
    // 找匹配的 </div>（跳过标签里的引号/花括号）
    let depth = 1; let pos = te + 1; let close = -1;
    while (depth > 0) {
      const nd = src.indexOf('<div', pos);
      const nc = src.indexOf('</div', pos);
      if (nc < 0) break;
      if (nd >= 0 && nd < nc) {
        const nte = tagEnd(src, nd);
        if (nte < 0) break;
        if (src[nte - 1] === '/') { pos = nte + 1; continue; }
        depth += 1; pos = nte + 1;
      } else {
        depth -= 1;
        if (depth === 0) { close = nc; break; }
        pos = nc + 6;
      }
    }
    if (close < 0) continue;
    out.push({ start, end: te, close, cls });
    re.lastIndex = te;
  }
  return out;
}

function residualClasses(cls: string): string {
  const kept = cls.split(/\s+/).filter(Boolean).filter((c) => {
    if (c === 'bg-white') return false;
    if (c === 'rounded-control' || c === 'rounded-card') return false;
    if (c === 'border') return false;
    if (c === 'shadow-sm' || c === 'shadow-card') return false;
    return true;
  });
  return kept.join(' ');
}

let filesChanged = 0;
let migrated = 0;
let skippedNested = 0;
const perPage: Array<{ file: string; n: number }> = [];

for (const name of fs.readdirSync(dir)) {
  if (!name.endsWith('.tsx')) continue;
  const file = path.join(dir, name);
  const src = fs.readFileSync(file, 'utf8');
  const cands = findCandidates(src);
  if (cands.length === 0) continue;
  const top = cands.filter((c) => !cands.some((o) => o !== c && o.start < c.start && o.close > c.close));
  skippedNested += cands.length - top.length;
  if (top.length === 0) continue;
  const repl: Array<{ start: number; endOpen: number; close: number; open: string }> = [];
  for (const c of top) {
    const useCard = /\bshadow-(sm|card|md|lg)\b/.test(c.cls);
    const rest = residualClasses(c.cls);
    const cmp = useCard ? 'Card' : 'Section';
    const open = rest ? `<${cmp} padded={false} className="${rest}">` : `<${cmp} padded={false}>`;
    repl.push({ start: c.start, endOpen: c.end, close: c.close, open });
  }
  if (apply) {
    let next = src;
    // 从后往前替换，偏移不互相影响
    for (const r of repl.sort((a, b) => b.start - a.start)) {
      next = next.slice(0, r.start) + r.open + next.slice(r.endOpen + 1, r.close) + '</' + (r.open.startsWith('<Card') ? 'Card' : 'Section') + '>' + next.slice(r.close + 6);
    }
    const need = repl.some((r) => r.open.startsWith('<Card')) ? ['Card'] : [];
    need.push('Section');
    if (!/from '\.\.\/components\/ui\/Card'/.test(next)) {
      const imp = `// zx_20261128_3 P2（UI-3）：卡片/分段统一走共用原语。\nimport { ${[...new Set(need)].join(', ')} } from '../components/ui/Card';\n`;
      next = next.replace(/^(import[^\n]*\n)/, `$1${imp}`);
    }
    fs.writeFileSync(file, next);
    filesChanged += 1;
    migrated += repl.length;
  }
  perPage.push({ file: name, n: repl.length });
}

perPage.sort((a, b) => b.n - a.n);
console.log(`文件：${perPage.length}；顶层卡片：${migrated}；嵌套跳过：${skippedNested}`);
for (const p of perPage) console.log(`  ${p.file}: ${p.n}`);
if (apply) console.log(`已写 ${filesChanged} 个文件，迁移 ${migrated} 处。`);
else console.log('dry-run：未写文件（加 --apply 才写）。');
