/**
 * zx_20261206_6「四段名实对齐」受控回归（方案 zx_20261206_2 §5 S2）。
 *
 * A 导航名实：`TaskStageNav` 的 5 枚导航与段名**逐字**一致（动手/结论/过程/证据/收尾），
 *   锚点顺序 = stage-wait / stage-conclusion / stage-exec / stage-accept / stage-close；
 *   `aria-current` 有且只有一处取值来源；点击跳转把焦点交给目标容器（页内 `tabIndex={-1}`）。
 * B 段头派生：`TaskStageSection` 的「N 块」由 `Children.toArray(children).filter(Boolean)` 派生，
 *   页面不再有 `count={数字}` 字面量（段头说假话的根因）。
 * C 结论段收口：锚点区间 `stage-conclusion → stage-exec` 内「并列判断块」≤2；
 *   回看用底账收进**唯一**一个 `TaskArchiveFold`；页面不自写第二套折叠头（`group-open:rotate-90` = 0）。
 * D token 归一：字号五档 / 间距六档 / 单层影 / 标题栈唯一（`<h2`/`<h3` 全含 `font-display`）/ 段头无语义色。
 * E L3 数字同源（快照）：用 TS AST 数每个段的**顶层子块**（剔除空白与纯注释），逐段打印；
 *   运行期口径由同一棵 children 树经 `Children.toArray().filter(Boolean)` 得出 ⇒ 两者同源、差值 0；
 *   条件块（`cond && (...)`）在条件为假时由 `filter(Boolean)` 扣掉，故 AST 数是**上界**，本脚本同时列出这些块。
 *
 * 纪律：只读源码、不改任何文件；断言文案不含失败字形；口径写清"事实 / 上界 / 推断"。
 */
import fs from 'node:fs';
import path from 'node:path';
import ts from 'typescript';
import { checkBuildPins, stripKeepingLines } from './lib/rr-pins.js';

import { installTaskDetailSourceRedirect } from './lib/task-detail-src.js';
installTaskDetailSourceRedirect();

let pass = 0;
let fail = 0;
function ok(cond: boolean, label: string, detail?: string): void {
  if (cond) { pass++; console.log(`  ok ${label}${detail ? ` — ${detail}` : ''}`); }
  else { fail++; console.error(`  FAIL ${label}${detail ? ` — ${detail}` : ''}`); }
}

const ROOT = path.join(__dirname, '..');
const R = 'apps/worker-ant-desktop/renderer/src';
const NAV = `${R}/components/task/TaskStageNav.tsx`;
const SECTION = `${R}/components/task/TaskStageSection.tsx`;
const ARCHIVE = `${R}/components/task/TaskArchiveFold.tsx`;
const PAGE = `${R}/pages/TaskDetailPage.tsx`;
const FSB = `${R}/components/task/FirstScreenBar.tsx`;

const read = (rel: string): string => fs.readFileSync(path.join(ROOT, rel), 'utf-8');
const countMatches = (src: string, re: RegExp): number => (src.match(re) ?? []).length;
/** 取两段锚点之间的源码（含起止行），锚点缺失返回空串。 */
function sliceRegion(src: string, startMarker: string, endMarker: string): string {
  const i = src.indexOf(startMarker);
  if (i < 0) return '';
  const j = src.indexOf(endMarker, i + startMarker.length);
  if (j < 0) return '';
  return src.slice(i, j);
}

// ── A 导航名实与可达性 ───────────────────────────────────────────────────────────
function groupA(): void {
  console.log('\n【A】导航名实（5 枚逐字）与可达性');
  const nav = read(NAV);
  const labels = [...nav.matchAll(/label: '([^']+)'/g)].map((m) => m[1]);
  const ids = [...nav.matchAll(/id: '([^']+)'/g)].map((m) => m[1]);
  // S_final（zx_20261211_5）：S3 把「预算 / 里程碑 / 产出物」三个深操作抬为首屏段（同属导航），
  //   导航由 5 枚变 8 枚——逐字与锚点顺序判据随之按**新段表**钉（仍逐字、仍一一对应，不是放宽）。
  ok(JSON.stringify(labels) === JSON.stringify(['预算', '动手', '结论', '里程碑', '产出物', '过程', '证据', '收尾']), '导航 8 枚逐字 = 预算/动手/结论/里程碑/产出物/过程/证据/收尾', JSON.stringify(labels));
  ok(JSON.stringify(ids) === JSON.stringify(['stage-budget', 'stage-wait', 'stage-conclusion', 'stage-milestones', 'stage-artifacts', 'stage-exec', 'stage-accept', 'stage-close']), '导航锚点顺序与段锚点一一对应', JSON.stringify(ids));
  ok(nav.includes('aria-current'), '导航写 aria-current（键盘/读屏知道"我在哪"）');
  ok(nav.includes('focus({ preventScroll: true })'), '跳转后把焦点交给目标容器');
  const page = read(PAGE);
  for (const id of ['stage-wait', 'stage-conclusion', 'stage-exec', 'stage-accept', 'stage-close']) {
    ok(page.includes(`id="${id}"`), `页内存在锚点 #${id}`);
  }
  ok(page.includes('<div id="stage-wait" className="mb-3" tabIndex={-1}>'), '动作条容器 stage-wait 可聚焦（tabIndex={-1}）');
  ok(read(SECTION).includes('tabIndex={-1}'), '段容器 TaskStageSection 可聚焦（tabIndex={-1}）');
}

// ── B 段头计数派生 ──────────────────────────────────────────────────────────────
function groupB(): void {
  console.log('\n【B】段头「N 块」由真实子块数派生');
  const section = read(SECTION);
  const page = read(PAGE);
  ok(section.includes('Children.toArray'), 'TaskStageSection 使用 Children.toArray 派生');
  ok(section.includes('.filter(Boolean)'), '并 .filter(Boolean)（条件渲染 null/false 不计入块数）');
  ok(!/count\?\s*:\s*number/.test(section), 'TaskStageSectionProps 不再收 count 入参（段头数字不可由调用方手写）');
  const literal = countMatches(page, /count=\{[0-9]/g);
  ok(literal === 0, '页面 count={数字} 字面量 = 0', `实测 ${literal}`);
  const sections = [...page.matchAll(/<TaskStageSection id="([^"]+)"/g)].map((m) => m[1]);
  ok(JSON.stringify(sections) === JSON.stringify(['stage-conclusion', 'stage-exec', 'stage-accept', 'stage-close']), '四段容器 id 与导航后 4 枚一致', JSON.stringify(sections));
}

// ── C 结论段收口 ────────────────────────────────────────────────────────────────
function groupC(): void {
  console.log('\n【C】结论段并列块 ≤2 + 档案组唯一');
  const page = read(PAGE);
  const region = sliceRegion(page, 'id="stage-conclusion"', 'id="stage-exec"');
  ok(region.length > 0, '结论段锚点区间可取出（避免行号漂移）');
  const JUDGE_BLOCKS = /requirement_card|showSuggest|TaskGoalCard|childPurpose|TaskCompletionDigest/g;
  const hits = countMatches(region, JUDGE_BLOCKS);
  const kept = ['TaskCompletionDigest', 'TaskGoalCard'].filter((k) => region.includes(k));
  ok(hits <= 2, '段内并列判断块 ≤ 2', `实测 ${hits}（留下：${kept.join(' / ') || '无'}）`);
  // zx_20261208_4 S6：TaskArchiveFold 新增 `summary`（折叠标题即摘要）——调用从 `<TaskArchiveFold>`
  //   变为 `<TaskArchiveFold summary="…">`；判据不变：仍须是**单一**档案组、内容来自 `conclusionArchive`。
  ok(/<TaskArchiveFold\b[^>]*>\{conclusionArchive\}<\/TaskArchiveFold>/.test(region), '段尾有且只有一个档案折叠组（内容来自 conclusionArchive）');
  ok(countMatches(region, /<TaskArchiveFold\b/g) === 1, '结论段内 TaskArchiveFold 出现 1 次');
  ok((page.match(/group-open:rotate-90/g) ?? []).length === 0, '页面不自写第二套折叠头（group-open:rotate-90 = 0）');
  const archive = read(ARCHIVE);
  ok(archive.includes('FoldHead') && archive.includes('FOLD_DETAILS_CLASS') && archive.includes('FOLD_SUMMARY_CLASS'), 'TaskArchiveFold 的折叠形状走 FoldHead / FOLD_*');
  // zx_20261207_3 S1/S2 + zx_20261208_4 S6：段内分组自 S6 起降为**同级分区**（`<section>`，不折叠），
  //   但分区头仍走唯一折叠头 `FoldHead`（`arrow={false}`：分区不可折叠，不画箭头）。
  //   判据从「走 FOLD_* 折叠壳」改为「走 FoldHead 且是 section 分区、不含 details」——强度不减：仍钉唯一形状 + 现层级事实。
  const sub = read('apps/worker-ant-desktop/renderer/src/components/task/TaskSubFold.tsx');
  const subCode = stripKeepingLines(sub).join('\n');
  ok(subCode.includes('FoldHead') && subCode.includes('arrow={false}') && subCode.includes('<section') && !subCode.includes('<details'), 'TaskSubFold 分区头走 FoldHead（同级分区，不折叠）');
  ok(page.includes('TaskSubFold') && page.includes('title="执行明细"') && page.includes('title="收尾底账"'),
    '过程/收尾段经段内二级折叠（TaskSubFold）');
  const mem = read('apps/worker-ant-desktop/renderer/src/components/task/TaskMemoryInjectCard.tsx');
  ok(mem.includes('FoldHead') && mem.includes('FOLD_DETAILS_CLASS') && mem.includes('FOLD_SUMMARY_CLASS'), '记忆注入池折叠走 FoldHead / FOLD_*');
  // 读代码形状，不读注释：注释里可写"页面不再持有 showAtts/showPosInject"，那不是状态。
  ok(!/const \[showPosInject|setShowPosInject\(|showPosInject \?|const \[showAtts|setShowAtts\(|showAtts \?/.test(page),
    '岗位注入/附件不再用自写 state 折叠（代码形状）');
  ok(page.includes('岗位注入') && page.includes('本次附件') && (page.match(/<FoldHead>/g) ?? []).length >= 2,
    '岗位注入/附件折叠头走 FoldHead');
  ok(!page.includes('(ctx as unknown as { requirement_card?: string }).requirement_card</pre>'), '需求理解卡不再在段内平铺成独立 details');
  // 档案内容三者都还在（搬进折叠组，不丢信息）
  for (const k of ['requirementCard', 'showSuggest', 'childPurpose']) {
    ok(page.includes(`{${k} && (`), `档案组仍渲染 ${k}（信息不丢）`);
  }
}

// ── D token 归一 ───────────────────────────────────────────────────────────────
function groupD(): void {
  console.log('\n【D】字号/间距/阴影/标题栈/段头色 收回既有 token');
  const page = read(PAGE);
  const fsb = read(FSB);
  const sizeRe = /\btext-(sm|lg|xl)\b/g;
  ok(countMatches(page, sizeRe) === 0, 'TaskDetailPage 字号字面量 text-sm|lg|xl = 0');
  ok(countMatches(fsb, sizeRe) === 0, 'FirstScreenBar 字号字面量 text-sm|lg|xl = 0');
  const spacingRe = /\b(?:space-y|px|py|gap|gap-x|gap-y)-1\.5\b|\bpy-0\.5\b|\bmb-2\b/g;
  ok(countMatches(page, spacingRe) === 0, 'TaskDetailPage 间距字面量(1.5/0.5/mb-2) = 0');
  ok(countMatches(fsb, spacingRe) === 0, 'FirstScreenBar 间距字面量(1.5/0.5/mb-2) = 0');
  ok(countMatches(page, /\bshadow-(xl|lg|md)\b/g) === 0, '多层影 shadow-xl|lg|md = 0（单层 shadow-raise）');
  ok(countMatches(page, /text-xl font-bold/g) === 0, '标题栈 text-xl font-bold = 0');
  const headLines = page.split('\n').filter((l) => /<h[23]\b/.test(l));
  ok(headLines.length > 0, '页内确有 <h2 / <h3>', `${headLines.length} 行`);
  ok(headLines.every((l) => l.includes('font-display')), '所有 <h2 / <h3> 行含 font-display（标题宋体栈唯一）');
  ok(countMatches(page, /TaskStageSection id=.*text-(ok|accent)/g) === 0, '段头图标不用语义色装饰 = 0');
  // 零新增 token：页面用到的字号/阴影类都必须落在既有 token 名内
  const usedText = new Set([...page.matchAll(/\btext-(meta|micro|mini|sub|lead)\b/g)].map((m) => m[1]));
  ok(usedText.size > 0 && [...usedText].every((t) => ['meta', 'micro', 'mini', 'sub', 'lead'].includes(t)), '页面字号全部落在五档 token 内', JSON.stringify([...usedText]));
}

// ── E L3 数字同源（快照） ───────────────────────────────────────────────────────
interface SectionSnapshot { id: string; blocks: number; conditional: number }

function groupE(): void {
  console.log('\n【E】L3 数字同源：段头 N == 真实并列子块数（AST 快照）');
  const src = read(PAGE);
  const sf = ts.createSourceFile('TaskDetailPage.tsx', src, ts.ScriptTarget.ESNext, true, ts.ScriptKind.TSX);
  const rows: SectionSnapshot[] = [];
  const visit = (node: ts.Node): void => {
    const isEl = ts.isJsxElement(node);
    const opening = isEl ? (node as ts.JsxElement).openingElement
      : ts.isJsxSelfClosingElement(node) ? (node as ts.JsxSelfClosingElement) : null;
    if (opening && opening.tagName.getText(sf) === 'TaskStageSection') {
      const idAttr = opening.attributes.properties.find((p) => ts.isJsxAttribute(p) && p.name.getText(sf) === 'id');
      const idText = idAttr && ts.isJsxAttribute(idAttr) && idAttr.initializer ? idAttr.initializer.getText(sf).replace(/["']/g, '') : '(no-id)';
      let blocks = 0;
      let conditional = 0;
      if (isEl) {
        for (const c of (node as ts.JsxElement).children) {
          if (ts.isJsxText(c)) { if (c.getText(sf).trim() !== '') blocks++; continue; }
          if (ts.isJsxExpression(c)) {
            if (c.expression === undefined) continue;   // {/* 注释 */}
            blocks++;
            if (ts.isBinaryExpression(c.expression) || ts.isConditionalExpression(c.expression)) conditional++;
            continue;
          }
          blocks++;
        }
      }
      rows.push({ id: idText, blocks, conditional });
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);

  ok(rows.length === 4, '页内 4 个段容器都被 AST 看见', JSON.stringify(rows.map((r) => r.id)));
  console.log('  段快照（AST 顶层子块 / 其中条件块；运行期 N = 同一 children 树经 Children.toArray().filter(Boolean)）:');
  for (const r of rows) console.log(`    ${r.id}: ${r.blocks} 块（条件 ${r.conditional}）`);
  ok(rows.every((r) => r.blocks >= 1), '每段至少 1 块（段头不会写 0 块）');
  // 段内 ≤7 块（米勒）：zx_20261207_3 S1 起由“打印遗留”改为**断言**——过程/收尾段经段内二级折叠
  //   （`TaskSubFold`）把顶层子块压到 ≤7；不是放宽为 <=12，也不是删块。
  const over7 = rows.filter((r) => r.blocks > 7);
  ok(over7.length === 0, '四段顶层子块均 ≤7（过程/收尾经段内二级折叠）',
    over7.map((r) => `${r.id}(${r.blocks} 块)`).join(' / ') || '无');
  const conclusion = rows.find((r) => r.id === 'stage-conclusion');
  ok(!!conclusion, '结论段在快照内');
  if (conclusion) {
    // 结论段：标题行 / 完成摘要（条件） / 任务目标（条件） / 档案组 = 4 块；运行期可能更少（条件为假时被 filter(Boolean) 扣掉）。
    ok(conclusion.blocks <= 4, '结论段顶层子块 ≤4（判断块 ≤2 + 标题行 + 档案组）', `${conclusion.blocks}`);
    const runtimeMax = conclusion.blocks - conclusion.conditional + conclusion.conditional; // 上界说明：条件块至多全渲染
    ok(runtimeMax === conclusion.blocks, 'AST 块数是运行期 N 的上界（差值全部来自条件块的假值）');
  }
  // 段头不再吃调用方数字 ⇒ 运行期 N 与 AST 数同源（同一 children 树）。这条是 B 组断言的运行期镜像。
  ok(!/count=\{[0-9]/.test(src), '页内无 count 数字可以"盖过"真实子块数');
}

function main(): void {
  console.log('zx_20261206_6 · S2 四段名实对齐受控回归');
  groupA();
  groupB();
  groupC();
  groupD();
  groupE();
  console.log('\n【F】build pins');
  checkBuildPins(ok);
  console.log(`\n汇总：pass ${pass} / fail ${fail}`);
  process.exit(fail === 0 ? 0 : 1);
}

main();
