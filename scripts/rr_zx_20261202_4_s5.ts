/**
 * rr_zx_20261202_4_s5 —— 里程碑 S5「品位令牌与导航拆组」的受控回归。
 *
 * 触发来源：`plans/improve/zx_20261202_1.md` §4.3.1（设计令牌表）/ §4.3.2（版式六条）/
 *   §4.3.3（导航拆组）/ §5 S5 段（交付·验收·不做）。细化规划见
 *   `plans/improve/zx_20261202_1/S5_细化规划.md`，实测回填见 `S5_回填.md`。
 *
 * 纪律（承 rr_zx_20261202_3.ts 的写法）：
 *   · **能 import 真值就不猜文本**：导航组与导览直接 `import { NAV_GROUPS, tourEntries }`；
 *   · 只有设计令牌这类"住在 CSS 里的值"才按正则解析，且逐处打印 `file:line` 便于人工复核；
 *   · 断言文案不含失败字形（`pnpm rr:all` 汇总器按字形计数）；
 *   · 不传 `distDir` 调 `checkBuildPins`：本套件只管源码侧钉子（P1–P5），不要求先 tsup。
 *
 * 诚实口径（重要）：方案 §8.2 明令「不做全站视觉重构」。
 *   故 C9 的边框线一项，本轮只交付「规则登记 + 5 个高频页基线实测」，**不是**压减达标。
 *   脚本只打印基线数值，不对"≤3/屏"下断言——那样会把未做的事记成做过了。
 */
import fs from 'node:fs';
import path from 'node:path';
import { checkBuildPins } from './lib/rr-pins.js';
import { NAV_GROUPS, tourEntries } from '../apps/worker-ant-desktop/renderer/src/lib/navConfig.js';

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
const CSS = path.join(root, R, 'index.css');
const UI_DIR = path.join(root, R, 'components', 'ui');

/**
 * 版式规则常量（方案 §4.3.2 第 4 条 / 熊秉明「线的艺术」F9）。
 *
 * 为什么常量放在 rr 侧：`index.css` 是 CSS，导不出 JS 值；而"规则必须可机检"是方案 §10 的要求，
 *   所以把口头规则落成一个**可被断言的数字**，同时在 CSS 注释里写明同一口径（双处一致才算登记）。
 * 注意：这是**规则**，不是**现状**——C9 只测基线，不据此判 5 页达标（见文件头「诚实口径」）。
 */
export const MAX_BORDER_LINES_PER_SCREEN = 3;

/** 间距 token 的**显式豁免表**：值 → 豁免理由（理由必须写清，不能只写"豁免"）。 */
const SPACING_EXEMPT: Record<string, string> = {
  hair: '描边/发丝距（2px），服务于 1px 细边与紧贴元素之间的缝，不参与 8pt 栅格发散；改值即偷改语义',
};

// ── CSS 解析小工具（只读，纯函数）──────────────────────────────────────

/** 读一份 CSS 文本里的自定义属性声明：返回 { name -> [value, line] }（同名声明的后者覆盖前者）。 */
function readDecls(css: string, nameRe: RegExp): Map<string, { value: string; line: number }> {
  const out = new Map<string, { value: string; line: number }>();
  css.split('\n').forEach((text, idx) => {
    for (const m of text.matchAll(nameRe)) {
      out.set(m[1]!, { value: m[2]!, line: idx + 1 });
    }
  });
  return out;
}

/** WCAG 2.x 相对亮度：sRGB → 线性化 → 加权和（0..1）。 */
function luminance(hex: string): number {
  const h = hex.replace('#', '');
  const ch = [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16) / 255);
  const lin = ch.map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * lin[0]! + 0.7152 * lin[1]! + 0.0722 * lin[2]!;
}

/** WCAG 对比度（L1+0.05)/(L2+0.05)，始终 ≥1。 */
function contrast(a: string, b: string): number {
  const la = luminance(a);
  const lb = luminance(b);
  const [hi, lo] = la >= lb ? [la, lb] : [lb, la];
  return (hi + 0.05) / (lo + 0.05);
}

/** 递归枚举某目录下的 .ts/.tsx（跳过 node_modules）。 */
function listSources(dir: string, acc: string[] = []): string[] {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.name === 'node_modules' || e.name === 'dist') continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) listSources(p, acc);
    else if (e.isFile() && (e.name.endsWith('.ts') || e.name.endsWith('.tsx'))) acc.push(p);
  }
  return acc;
}

/** 正文语义组合（前景 token → 背景 token）。取自 index.css 的 `--color-*`，共 24 组。 */
const CONTRAST_PAIRS: Array<[string, string]> = [
  ['ink', 'paper'], ['ink', 'surface'], ['ink', 'accent-soft'], ['ink', 'cinnabar-soft'], ['ink', 'warn-soft'],
  ['ink-soft', 'paper'], ['ink-soft', 'surface'],
  ['ink-mute', 'paper'], ['ink-mute', 'surface'],
  ['accent', 'paper'], ['accent', 'surface'], ['accent', 'accent-soft'],
  ['cinnabar', 'paper'], ['cinnabar', 'surface'], ['cinnabar', 'cinnabar-soft'],
  ['ok', 'paper'], ['ok', 'ok-soft'],
  ['warn', 'paper'], ['warn', 'warn-soft'],
  ['bad', 'paper'], ['bad', 'bad-soft'],
  ['plum', 'paper'], ['plum', 'plum-soft'],
  ['sidebar-ink', 'sidebar'], // 侧栏墨面（跨主题恒深底浅字）
];

/** 边框线基线：5 个高频页（方案 §5 S5「抽 5 页」）。 */
const BORDER_BASELINE_PAGES = ['DashboardPage', 'TaskDetailPage', 'PeersPage', 'DeliverablesPage', 'InboxPage'];

// ── C1 / C2 导航拆组（import 真值，不猜文本）────────────────────────────

function groupC1(): void {
  console.log('\n=== C1 导航组数 = 5、每组 ≤ 7（直接 import NAV_GROUPS）===');
  eq(NAV_GROUPS.length, 5, 'C1-1 NAV_GROUPS 恰为 5 组');
  const table = NAV_GROUPS.map((g) => `${g.label}:${g.items.length}`).join(' · ');
  console.log(`  · 分组实测：${table}`);
  for (const g of NAV_GROUPS) {
    ok(g.items.length <= 7, `C1-2 组「${g.label}」条数 ≤ 7（米勒 7±2 / 方案 C3）`, `实测 ${g.items.length}`);
  }
  // zx_20261204_8 S1 重编后本组断言随之更新：组名改为「下达/旁观/验收/资源/我的」，
  //   但**要守的东西没变**——组数 5、每组 ≤7、条目一个不增不减、旧组名不并存（无第二份词表）。
  eq(NAV_GROUPS.map((g) => g.label), ['下达', '旁观', '验收', '资源', '我的'],
    'C1-3 组名与组序 = 下达/旁观/验收/资源/我的（S1 编组，逐字与方案 §1.1 表一致）');
  const totalItems = NAV_GROUPS.reduce((n, g) => n + g.items.length, 0);
  eq(totalItems, 24, 'C1-4 导航条目合计 24 项（重编只换归属，不增不减）');
  const mine = NAV_GROUPS.find((g) => g.label === '我的');
  eq(mine?.items.map((i) => i.to), ['/preferences', '/memories', '/users', '/api-keys', '/settings'],
    'C1-5 「我的」= 用户偏好 / 系统记忆 / 用户管理 / API Keys / 系统设置');
  ok(!NAV_GROUPS.some((g) => g.label === '运维管理' || g.label === '协同与设备' || g.label === '系统'),
    'C1-6 旧组名（运维管理/协同与设备/系统）已不再作为分组存在（没有并存第二份词表）');
}

function groupC2(): void {
  console.log('\n=== C2 tourEntries() 仍从 NAV_GROUPS 派生（唯一真源未破）===');
  const want = NAV_GROUPS.flatMap((g) => g.items.filter((i) => typeof i.tour === 'string').map((i) => i.to));
  const got = tourEntries().map((i) => i.to);
  eq(got.length, want.length, 'C2-1 导览条数 == 带 tour 的项数');
  eq(got, want, 'C2-2 导览顺序 == 导航顺序（按组遍历，逐项 to 一致）');
  ok(got.length > 0, 'C2-3 导览非空（首启导览仍有据可依）', `实测 ${got.length} 条`);
}

// ── C3–C6 设计令牌（解析 index.css）────────────────────────────────────

function groupC3(css: string): void {
  console.log('\n=== C3 字号档 ≤ 5（--text-* 去重值）===');
  const decls = readDecls(css, /--text-([a-z-]+)\s*:\s*([0-9.]+(?:px|rem))/g);
  const values = [...new Set([...decls.values()].map((d) => d.value))];
  console.log(`  · 字号声明：${[...decls.entries()].map(([k, d]) => `${k}=${d.value}(L${d.line})`).join(' · ')}`);
  ok(values.length <= 5, 'C3-1 字号档集合 ≤ 5（米勒组块 C3 + 孙过庭 F7）', `实测 ${values.length} 档：${values.join(' / ')}`);
}

function groupC4(): void {
  console.log('\n=== C4 任意值 text-[Npx] ≤ 3 处（逐处列 file:line）===');
  const hits: string[] = [];
  for (const f of listSources(path.join(root, R))) {
    const text = fs.readFileSync(f, 'utf-8');
    text.split('\n').forEach((line, i) => {
      for (const m of line.matchAll(/text-\[\d+px\]/g)) {
        hits.push(`${path.relative(root, f)}:${i + 1}=${m[0]}`);
      }
    });
  }
  ok(hits.length <= 3, 'C4-1 任意字号值 ≤ 3 处（方案 §5 S5 验收②）', `实测 ${hits.length} 处${hits.length ? `：${hits.join(' ')}` : ''}`);
}

function groupC5(css: string): void {
  console.log('\n=== C5 间距 8pt 网格（4/8/12/16/24/32 六档）+ hair 显式豁免 ===');
  const decls = readDecls(css, /--spacing-([a-z-]+)\s*:\s*(\d+)px/g);
  const grid: Array<[string, number, number]> = [];
  const exempt: string[] = [];
  for (const [name, d] of decls) {
    const n = Number(d.value);
    if (name in SPACING_EXEMPT) { exempt.push(`${name}=${n}px（L${d.line}）`); continue; }
    grid.push([name, n, d.line]);
  }
  console.log(`  · 网格档：${grid.map(([k, n, l]) => `${k}=${n}px(L${l})`).join(' · ')}`);
  console.log(`  · 豁免档：${exempt.join(' · ') || '(无)'}`);
  ok(grid.length <= 6, 'C5-1 网格档数 ≤ 6', `实测 ${grid.length} 档`);
  const offGrid = grid.filter(([, n]) => n % 4 !== 0);
  ok(offGrid.length === 0, 'C5-2 网格档取值全部为 4 的倍数（贡布里希「秩序感」F2）',
    offGrid.map(([k, n, l]) => `${k}=${n}px(L${l})`).join(' ') || `${grid.map(([, n]) => n).join('/')}`);
  // 六档全在：4/8/12/16/24/32（8pt 网格的"齐备"是可机检的，不靠眼看）。
  const wanted = [4, 8, 12, 16, 24, 32];
  const have = new Set(grid.map(([, n]) => n));
  const missing = wanted.filter((n) => !have.has(n));
  ok(missing.length === 0, 'C5-3 8pt 六档齐备（4/8/12/16/24/32）', missing.length ? `缺 ${missing.join('/')}` : '齐备');
  // 豁免档必须在 CSS 里被注释说明（口说无凭 ⇒ 看源码里 hair 旁边是否有"描边/发丝"这类说明）。
  ok(/--spacing-hair[\s\S]{0,600}?描边|描边[\s\S]{0,600}?--spacing-hair/.test(css),
    'C5-4 豁免档在 index.css 内有成文依据（hair 为描边/发丝距，非版式间距）');
}

function groupC6(css: string): void {
  console.log('\n=== C6 圆角 ≤ 2 档（--radius-* 去重值）===');
  const decls = readDecls(css, /--radius-([a-z-]+)\s*:\s*([0-9.]+(?:px|rem|%))/g);
  const values = [...new Set([...decls.values()].map((d) => d.value))];
  console.log(`  · 圆角声明：${[...decls.entries()].map(([k, d]) => `${k}=${d.value}(L${d.line})`).join(' · ')}`);
  ok(values.length <= 2, 'C6-1 圆角档 ≤ 2（沃尔夫林「线描+平面」F14）', `实测 ${values.length} 档：${values.join(' / ')}`);
}

// ── C7 对比度（从 index.css token 实算 WCAG）──────────────────────────

function groupC7(css: string): void {
  console.log('\n=== C7 正文语义组合对比度 ≥ 4.5:1（WCAG 相对亮度实算，24 组）===');
  const colors = readDecls(css, /--color-([a-z-]+)\s*:\s*(#[0-9a-fA-F]{6})/g);
  ok(colors.size >= 15, 'C7-0 index.css 语义色齐备（≥15 个 hex token）', `实测 ${colors.size} 个`);
  let min = { pair: '', value: Number.POSITIVE_INFINITY };
  const bad: string[] = [];
  for (const [fg, bg] of CONTRAST_PAIRS) {
    const a = colors.get(fg)?.value;
    const b = colors.get(bg)?.value;
    if (!a || !b) { bad.push(`${fg}/${bg}(token 缺失)`); continue; }
    const c = contrast(a, b);
    if (c < min.value) min = { pair: `${fg}(${a}) / ${bg}(${b})`, value: c };
    if (c < 4.5) bad.push(`${fg}/${bg}=${c.toFixed(2)}`);
  }
  ok(CONTRAST_PAIRS.length >= 20, 'C7-1 抽检组数 ≥ 20', `实测 ${CONTRAST_PAIRS.length} 组`);
  ok(bad.length === 0, 'C7-2 全部组合 ≥ 4.5:1（歌德 F4 + 伊顿 F5：颜色只表达语义且须可读）',
    bad.length ? bad.join(' ') : `最低组 ${min.pair} = ${min.value.toFixed(2)}:1`);
  console.log(`  · 最低一组：${min.pair} = ${min.value.toFixed(2)}:1`);
}

// ── C8 纯图标按钮 = 0（components/ui/* + AppLayout.tsx）────────────────

/** 收集文件中"只有图标、无文字"的可点元素（自闭合组件 / 空内容）且缺 aria-label、title 的位置。 */
function scanIconOnlyButtons(file: string): string[] {
  const text = fs.readFileSync(file, 'utf-8');
  const out: string[] = [];
  for (const m of text.matchAll(/<button\b([^>]*)>([\s\S]*?)<\/button>/g)) {
    const attrs = m[1] ?? '';
    const body = (m[2] ?? '').trim();
    const selfClosingComponent = /^<[A-Z][A-Za-z0-9_.]*(\s[^<>]*)?\/>$/.test(body);
    const empty = body.length === 0;
    if (!selfClosingComponent && !empty) continue;
    if (/\baria-label\s*=/.test(attrs) || /\btitle\s*=/.test(attrs)) continue;
    const line = text.slice(0, m.index ?? 0).split('\n').length;
    out.push(`${path.relative(root, file)}:${line}`);
  }
  return out;
}

function groupC8(): void {
  console.log('\n=== C8 纯图标按钮 = 0（范围：components/ui/* 与 AppLayout.tsx）===');
  const files = [
    ...fs.readdirSync(UI_DIR).filter((f) => f.endsWith('.tsx')).map((f) => path.join(UI_DIR, f)),
    path.join(root, R, 'components', 'AppLayout.tsx'),
  ];
  const hits = files.flatMap(scanIconOnlyButtons);
  ok(files.length >= 8, 'C8-0 扫描面完整（ui/* 原语 + AppLayout）', `${files.length} 个文件`);
  ok(hits.length === 0, 'C8-1 纯图标按钮 = 0（潘诺夫斯基三层 F3：图标必带文字或 aria-label）',
    hits.length ? hits.join(' ') : '未命中');
}

// ── C9 边框线规则登记 + 5 页基线实测（只测不压减）───────────────────────

function groupC9(): void {
  console.log('\n=== C9 边框线规则登记（=3）+ 5 个高频页基线实测（只测，不判达标）===');
  eq(MAX_BORDER_LINES_PER_SCREEN, 3, 'C9-1 规则常量 MAX_BORDER_LINES_PER_SCREEN === 3（熊秉明 F9）');
  const css = fs.readFileSync(CSS, 'utf-8');
  ok(css.includes('MAX_BORDER_LINES_PER_SCREEN'), 'C9-2 同一规则在 index.css 有成文注释（双处一致才叫登记）');

  const rows: Array<{ page: string; count: number; file: string }> = [];
  for (const name of BORDER_BASELINE_PAGES) {
    const f = path.join(root, R, 'pages', `${name}.tsx`);
    const text = fs.existsSync(f) ? fs.readFileSync(f, 'utf-8') : '';
    const count = (text.match(/border-/g) ?? []).length;
    rows.push({ page: name, count, file: fs.existsSync(f) ? 'ok' : 'MISSING' });
  }
  console.log('  · 边框线基线（源码中 `border-` 出现次数，含 border-b/line 等，按页计数）：');
  console.log('    | 页面 | 文件 | border- 次数 |');
  console.log('    | --- | --- | --- |');
  for (const r of rows) console.log(`    | ${r.page} | ${r.file} | ${r.count} |`);
  ok(rows.every((r) => r.file === 'ok'), 'C9-3 5 个高频页文件均在册（基线可复现）',
    rows.filter((r) => r.file !== 'ok').map((r) => r.page).join(' ') || '5/5');
  ok(rows.every((r) => r.count > 0), 'C9-4 5 页均测得非零基线（测量真的跑到了代码上）',
    rows.map((r) => `${r.page}=${r.count}`).join(' '));
  // 诚实口径：不在这里断言 ≤3/屏——本轮按方案 §8.2 只做"规则登记 + 基线实测"。
  console.log('  · 口径：方案 §8.2「不做全站视觉重构」⇒ 本轮只交付规则登记与基线实测，未做全站压减；');
  console.log('    故本组**不**对「≤3 条/屏」下断言（把未做的事记成做过 = 失真）。');
}

function main(): void {
  const css = fs.readFileSync(CSS, 'utf-8');
  console.log('\n########## zx_20261202_1 S5 · 品位令牌与导航拆组 ##########');
  groupC1();
  groupC2();
  groupC3(css);
  groupC4();
  groupC5(css);
  groupC6(css);
  groupC7(css);
  groupC8();
  groupC9();

  console.log('\n=== P1–P5 build 标识（不传 distDir：本套件不要求先 tsup）===');
  checkBuildPins(ok);
}

main();
console.log(`\n${fail === 0 ? 'PASS' : 'FAIL'} rr_zx_20261202_4_s5: ${pass} 通过 / ${fail} 失败\n`);
process.exit(fail === 0 ? 0 : 1);
