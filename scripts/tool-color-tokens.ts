/**
 * zx_20261128_3 P3（UI-8）：原始色名 → 语义 token。
 *
 * 用法：
 *   apps/worker-ant-desktop/node_modules/.bin/tsx scripts/tool-color-tokens.ts          # dry-run
 *   apps/worker-ant-desktop/node_modules/.bin/tsx scripts/tool-color-tokens.ts --apply
 *
 * 映射口径（与 `index.css` 的 @theme 同义）：
 *   gray/slate/stone/zinc/neutral → paper / surface / line / line-strong / ink-mute / ink-soft / ink / sidebar
 *   green/emerald/teal          → ok（含 -soft）
 *   red/rose                    → bad（含 -soft）
 *   amber/yellow/orange         → warn（含 -soft）
 *   blue/sky/cyan/indigo        → accent（含 -soft）
 *   fuchsia/pink/purple/violet  → plum（含 -soft；分类色，不冒充语义）
 *   white → surface（底）/ paper（字，深色底上另用 sidebar-ink）
 *   black 透明度叠加（bg-black/30）保留：它是遮罩，不是主题色。
 */
import fs from 'node:fs';
import path from 'node:path';

const apply = process.argv.includes('--apply');
const root = path.join(__dirname, '..');
const dir = path.join(root, 'apps/worker-ant-desktop/renderer/src');

const FAMILY: Record<string, 'ok' | 'bad' | 'warn' | 'accent' | 'plum'> = {
  green: 'ok', emerald: 'ok', teal: 'ok',
  red: 'bad', rose: 'bad',
  amber: 'warn', yellow: 'warn', orange: 'warn',
  blue: 'accent', sky: 'accent', cyan: 'accent', indigo: 'accent',
  fuchsia: 'plum', pink: 'plum', purple: 'plum', violet: 'plum',
};
const GRAYS = new Set(['gray', 'slate', 'stone', 'zinc', 'neutral']);

function mapToken(kind: string, family: string, shade: number, opacity: string): string | null {
  const op = opacity || '';
  if (GRAYS.has(family)) {
    if (kind === 'bg') {
      const tok = shade <= 100 ? 'paper' : shade <= 200 ? 'line' : shade <= 400 ? 'line-strong' : 'sidebar';
      return `bg-${tok}${op}`;
    }
    if (kind === 'text') {
      const tok = shade <= 500 ? 'ink-mute' : shade <= 700 ? 'ink-soft' : 'ink';
      return `text-${tok}${op}`;
    }
    if (kind === 'border') return `border-${shade <= 200 ? 'line' : 'line-strong'}${op}`;
    if (kind === 'divide') return `divide-line${op}`;
    if (kind === 'ring') return `ring-line-strong${op}`;
    if (kind === 'fill' || kind === 'stroke') return `${kind}-ink-mute${op}`;
    return null;
  }
  const tok = FAMILY[family];
  if (!tok) return null;
  if (kind === 'bg') return `bg-${shade <= 200 ? `${tok}-soft` : tok}${op}`;
  if (kind === 'text') return `text-${tok}${op}`;
  if (kind === 'border') return `border-${tok}/30${op}`;
  if (kind === 'divide') return `divide-${tok}/30${op}`;
  if (kind === 'ring') return `ring-${tok}/40${op}`;
  if (kind === 'fill' || kind === 'stroke') return `${kind}-${tok}${op}`;
  return null;
}

function walk(d: string, out: string[] = []): string[] {
  for (const e of fs.readdirSync(d, { withFileTypes: true })) {
    const p = path.join(d, e.name);
    if (e.isDirectory()) walk(p, out);
    else if (/\.(tsx|ts)$/.test(e.name)) out.push(p);
  }
  return out;
}

const TOKEN_RE = /(?<![\w-])((?:hover:|focus:|active:|disabled:|group-hover:|dark:)?)(bg|text|border|ring|divide|fill|stroke)(?:-(t|b|l|r|x|y))?-([a-z]+)-(\d{2,3})(\/\d{1,3})?/g;
const FILE_RE = /(?<![\w-])((?:hover:|focus:|active:|disabled:|group-hover:|dark:)?)(bg|text|border|ring|divide|fill|stroke)(?:-(t|b|l|r|x|y))?-(white|black)(\/\d{1,3})?/g;

let files = 0;
let replaced = 0;
let unresolved: string[] = [];

for (const f of walk(dir)) {
  let src = fs.readFileSync(f, 'utf8');
  const original = src;

  // ① text-white 先做上下文判断：深色实心底上用 sidebar-ink，其余用 paper。
  src = src.replace(/text-white\b/g, (m, off: number) => {
    const lineStart = src.lastIndexOf('\n', off) + 1;
    const lineEnd = src.indexOf('\n', off);
    const line = src.slice(lineStart, lineEnd < 0 ? src.length : lineEnd);
    if (/bg-(slate|gray)-(7|8|9)00|bg-black|bg-sidebar/.test(line)) { replaced++; return 'text-sidebar-ink'; }
    replaced++; return 'text-paper';
  });

  // ② 白/黑
  src = src.replace(FILE_RE, (m, variant: string, kind: string, side: string | undefined, color: string, op: string | undefined) => {
    const sd = side ? `-${side}` : '';
    if (color === 'black') return m; // 遮罩保留
    replaced++;
    if (kind === 'bg') return `${variant}bg-surface${op ?? ''}`;
    if (kind === 'text') return `${variant}text-paper${op ?? ''}`;
    if (kind === 'border') return `${variant}border-line${op ?? ''}`;
    if (kind === 'ring') return `${variant}ring-line-strong${op ?? ''}`;
    return `${variant}${kind}${sd}-ink${op ?? ''}`;
  });

  // ③ 原始色名
  src = src.replace(TOKEN_RE, (m, variant: string, kind: string, side: string | undefined, family: string, shadeS: string, op: string | undefined) => {
    if (family === 'black' || family === 'white') return m;
    const mapped = mapToken(kind, family, Number(shadeS), op ?? '');
    if (!mapped) { unresolved.push(`${path.relative(root, f)}: ${m}`); return m; }
    replaced++;
    if (!side) return `${variant}${mapped}`;
    // mapped 形如 `bg-ok` / `border-ok/30` / `text-ink-soft`：把 side 插到 kind 之后
    const afterKind = mapped.slice(kind.length);
    return `${variant}${kind}-${side}${afterKind}`;
  });

  if (src !== original) {
    files++;
    if (apply) fs.writeFileSync(f, src);
  }
}

console.log(`文件：${files}；替换：${replaced}；未映射：${unresolved.length}`);
if (unresolved.length) console.log(unresolved.slice(0, 20).join('\n'));
if (apply) console.log('已写回。');
else console.log('dry-run：未写文件（加 --apply 才写）。');
