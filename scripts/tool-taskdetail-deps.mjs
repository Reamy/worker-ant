#!/usr/bin/env node
/**
 * zx_20261128_1 §2：**依赖面扫描器**——切块之前先把"块里用了页面作用域的哪些名字"数全。
 *
 * 为什么要它（上一轮的真实翻车）：肉眼 + 正则扫一遍只认出 8 个依赖，抽出后编译逐条冒出
 *   `acceptanceFromSnapshot` / `criteriaDraft` / `isTerminalStatus` / `actionLocked` / `suggestedCriteria`，
 *   共 13 个 —— 当场回滚。依赖面低估不是"不够仔细"，是**方法不对**：局部 const、useState 读写对、
 *   闭包回调都不带类型提示，肉眼扫不出来。
 *
 * 口径：**保守超集**（宁可多列，人工剔除），只回答"哪些名字来自块外"。
 *   ① 块内出现过的标识符 token（去属性访问 `.x`、去 JSX 标签名、去字符串内容）；
 *   ② 页面级声明过的名字（const/let/function/import/useState 解构）；
 *   ③ 块内**自己声明过**的名字（应从结果里扣掉）；
 *   ④ 差集 = 必须通过 props 传入的自由标识符。
 *
 * 用法：
 *   node scripts/tool-taskdetail-deps.mjs <startLine> <endLine> [file]
 */
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.join(path.dirname(new URL(import.meta.url).pathname), '..');

const JS_BUILTINS = new Set([
  'if','else','return','const','let','var','function','class','new','typeof','instanceof','in','of','for','while','do','switch','case','break','continue','try','catch','finally','throw','await','async','yield','delete','void','this','super','import','export','from','as','default','null','undefined','true','false','NaN','Infinity',
  'Object','Array','String','Number','Boolean','JSON','Math','Date','Map','Set','WeakMap','WeakSet','Promise','Symbol','RegExp','Error','console','window','document','globalThis','parseInt','parseFloat','isNaN','setTimeout','clearTimeout','setInterval','clearInterval','fetch','localStorage','sessionStorage','navigator','location','history','crypto',
]);
const JSX_ATTRS = new Set(['className','style','onClick','onChange','onKeyDown','onSubmit','type','value','placeholder','title','disabled','key','ref','id','role','aria-label','aria-modal','aria-labelledby','aria-hidden','tabIndex','href','src','alt','target','rel','name','checked','multiple','rows','maxLength','min','max','step','autoFocus','hidden','lang','draggable','onMouseDown','onDragOver','onDrop','onBlur','onFocus','onInput','onDoubleClick','onContextMenu','colSpan','rowSpan','htmlFor','data-page-header']);

function readLines(file) {
  return fs.readFileSync(file, 'utf-8').split('\n');
}

/** 去掉字符串字面量与注释内容（保留换行以维持行号）。 */
function blankOut(text) {
  let out = '';
  let i = 0;
  while (i < text.length) {
    const c = text[i];
    if (c === '/' && text[i + 1] === '/') { const j = text.indexOf('\n', i); const end = j < 0 ? text.length : j; out += ' '.repeat(end - i); i = end; continue; }
    if (c === '/' && text[i + 1] === '*') { const j = text.indexOf('*/', i + 2); const end = j < 0 ? text.length : j + 2; out += text.slice(i, end).replace(/[^\n]/g, ' '); i = end; continue; }
    if (c === '"' || c === "'" || c === '`') {
      const q = c; let j = i + 1;
      while (j < text.length && text[j] !== q) { if (text[j] === '\\') j++; j++; }
      out += q + text.slice(i + 1, j).replace(/[^\n]/g, ' ') + (text[j] === q ? q : '');
      i = j + 1; continue;
    }
    out += c; i++;
  }
  return out;
}

function main() {
  const [a, b, maybeFile] = process.argv.slice(2);
  const start = Number(a); const end = Number(b);
  if (!Number.isInteger(start) || !Number.isInteger(end) || start < 1 || end < start) {
    console.error('用法：node scripts/tool-taskdetail-deps.mjs <startLine> <endLine> [file]');
    process.exit(2);
  }
  const file = maybeFile
    ? path.resolve(maybeFile)
    : path.join(ROOT, 'apps/worker-ant-desktop/renderer/src/pages/TaskDetailPage.tsx');
  const lines = readLines(file);
  const blockRaw = lines.slice(start - 1, end).join('\n');
  const block = blankOut(blockRaw);
  const page = blankOut(lines.join('\n'));

  // ① 块内候选 token（去属性访问、去 JSX 标签）
  const tokens = new Set();
  for (const m of block.matchAll(/(?<![.\w$])([A-Za-z_$][\w$]*)/g)) {
    const name = m[1];
    if (JS_BUILTINS.has(name) || JSX_ATTRS.has(name)) continue;
    // JSX 标签名：前一个非空白字符是 `<` 或 `</`
    const before = block.slice(Math.max(0, m.index - 2), m.index);
    if (before.endsWith('<') || before.endsWith('</')) continue;
    tokens.add(name);
  }

  // ② 块内自己声明（const/let/function/解构）
  const localDecl = new Set();
  const declRe = /(?:^|\s)(?:const|let|var|(?:async\s+)?function)\s+([A-Za-z_$][\w$]*)/g;
  for (const m of block.matchAll(declRe)) localDecl.add(m[1]);
  for (const m of block.matchAll(/const\s*\[\s*([A-Za-z_$][\w$]*)\s*,/g)) localDecl.add(m[1]);
  for (const m of block.matchAll(/const\s*\{([^}]*)\}/g)) {
    for (const part of m[1].split(',')) { const n = part.split(':').pop().trim(); if (/^[A-Za-z_$][\w$]*$/.test(n)) localDecl.add(n); }
  }

  // ③ 页面级声明（含 useState 解构对、import）
  const pageDecl = new Set();
  for (const m of page.matchAll(/(?:^|\n)\s*(?:const|let|var|(?:async\s+)?function|class)\s+([A-Za-z_$][\w$]*)/g)) pageDecl.add(m[1]);
  for (const m of page.matchAll(/const\s*\[\s*([A-Za-z_$][\w$]*)\s*,\s*([A-Za-z_$][\w$]*)\s*\]\s*=\s*useState/g)) { pageDecl.add(m[1]); pageDecl.add(m[2]); }
  for (const m of page.matchAll(/import\s+\{([^}]*)\}\s+from/g)) {
    for (const part of m[1].split(',')) { const n = part.split(/\s+as\s+/).pop().trim(); if (/^[A-Za-z_$][\w$]*$/.test(n)) pageDecl.add(n); }
  }
  for (const m of page.matchAll(/import\s+([A-Za-z_$][\w$]*)\s+from/g)) pageDecl.add(m[1]);

  const free = [...tokens].filter((t) => !localDecl.has(t) && pageDecl.has(t)).sort();
  const unknown = [...tokens].filter((t) => !localDecl.has(t) && !pageDecl.has(t)).sort();

  console.log(`文件：${path.relative(ROOT, file)}`);
  console.log(`块：第 ${start}–${end} 行（${end - start + 1} 行）`);
  console.log(`\n【自由标识符】来自页面作用域，必须经 props 传入（${free.length} 个）：`);
  for (const f of free) console.log(`  - ${f}`);
  if (unknown.length > 0) {
    console.log(`\n【未能归属】既非页面声明也非块内声明（${unknown.length} 个，多半是 JSX 属性名/第三方全局，请人工剔除）：`);
    console.log('  ' + unknown.join(', '));
  }
  console.log(`\n【本块内局部】${[...localDecl].sort().join(', ') || '（无）'}`);
  if (free.length > 12) console.log('\n⚠ 自由标识符 >12：建议按语义分组（waiver / actions / meta），别传 12 个散弹。');
}

main();
