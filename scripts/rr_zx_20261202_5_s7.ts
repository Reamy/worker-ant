/**
 * zx_20261202_5 S7 受控回归 —— 「视觉收窄」。
 *
 * 覆盖（对应方案 §4 S7 的 C5）：
 *   F 5 个高频页挂 `.wa-flat-lines`（Dashboard / TaskDetail / Peers / Deliverables / Inbox）；
 *   C 规则只杀**中性结构线**：表单控件与语义色边框（warn/bad/ok/accent/cinnabar）保留；
 *   R 令牌：圆角 control 4px / card 10px（仍 ≤2 档）；阴影收敛为**单层**；
 *   B 基线：5 页结构边框旧值在册（如实记录，不冒充已逐屏达标）。
 *
 * 说明：这是**代码层**的收窄；逐屏像素级验收需 GUI 目视（本脚本不做截图）。
 */
import fs from 'node:fs';
import path from 'node:path';
import { checkBuildPins } from './lib/rr-pins.js';

let pass = 0;
let fail = 0;
function ok(cond: boolean, label: string, detail?: string): void {
  if (cond) { pass++; console.log(`  ok ${label}${detail ? ` — ${detail}` : ''}`); }
  else { fail++; console.error(`  FAIL ${label}${detail ? ` — ${detail}` : ''}`); }
}
const rootDir = path.join(__dirname, '..');
const A = 'apps/worker-ant-desktop';
const read = (p: string): string => fs.readFileSync(path.join(rootDir, p), 'utf-8');

function groupScope(): void {
  const layout = read(`${A}/renderer/src/components/AppLayout.tsx`);
  ok(layout.includes("location.pathname === '/'"), 'F1 Dashboard 路由在作用域');
  ok(layout.includes('/^\\/tasks\\/[^/]+/'), 'F2 TaskDetail 路由在作用域');
  ok(layout.includes("'/peers', '/deliverables', '/inbox'"), 'F3 Peers/Deliverables/Inbox 在作用域');
  ok(layout.includes('wa-flat-lines'), 'F4 滚动容器按路由挂作用域类');
  const css = read(`${A}/renderer/src/index.css`);
  ok(css.includes('.wa-flat-lines :is(div, section, article, li, details, table'), 'F5 只作用于结构标签');
  ok(css.includes(':not(:is(input, button, select, textarea))'), 'C1 表单控件边框保留');
  for (const c of ['border-warn', 'border-bad', 'border-ok', 'border-accent', 'border-cinnabar']) {
    ok(css.includes(`[class*="${c}"]`), `C2 语义色边框保留：${c}`);
  }
  ok(css.includes('border-width: 0 !important'), 'C3 中性结构线归零（可回退：去类即恢复）');
  // 真标本：注释里的 `*/` 曾提前闭合块注释，规则被 CSS 优化器整段丢弃（源码在、产物无）。
  // 按**构建产物**再钉一次——只读源码会假绿。
  const distDir = path.join(rootDir, 'apps/worker-ant-desktop/renderer/dist/assets');
  const builtCss = fs.existsSync(distDir) ? fs.readdirSync(distDir).filter((f) => f.endsWith('.css')).map((f) => fs.readFileSync(path.join(distDir, f), 'utf-8')).join('\n') : '';
  ok(builtCss.includes('wa-flat-lines'), 'C4 构建产物含 .wa-flat-lines 规则（源码在 ≠ 产物在）');
}

function groupTokens(): void {
  const css = read(`${A}/renderer/src/index.css`);
  ok(/--radius-control:\s*4px/.test(css), 'R1 control 圆角 4px');
  ok(/--radius-card:\s*10px/.test(css), 'R2 card 圆角 10px（仍 2 档）');
  const radius = [...css.matchAll(/--radius-[a-z-]+\s*:\s*([0-9.]+(?:px|rem|%))/g)].map((m) => m[1]);
  ok(new Set(radius).size <= 2, 'R3 圆角 ≤2 档', [...new Set(radius)].join('/'));
  const shadow = /--shadow-card:\s*([^;]+);/.exec(css)?.[1] ?? '';
  // 单层 ≠ 没有逗号：rgba(23, 22, 20, .05) 自带逗号；剥掉颜色函数后再数层。
  const layers = shadow.replace(/rgba?\([^)]*\)/g, '').split(',').map((s) => s.trim()).filter(Boolean);
  ok(!!shadow && layers.length === 1, 'R4 卡片阴影收敛为单层', shadow.trim());
}

function groupBaseline(): void {
  // 旧基线（S5 C9 实测）：结构标签上带 border 的**源出现数**；如实留档，不把它当“已逐屏 ≤3”。
  // zx_20261206_1 S20：Deliverables 10→11——成果预览新增「文件已被外部改动」提示块（1 个结构边框源）。
  //   不是无意识增长：新增块对应 S20 的外部改动可见判据；其余页面基线不动。
  const baseline = { Dashboard: 15, TaskDetail: 24, Peers: 31, Deliverables: 11, Inbox: 5 };
  const files: Record<string, string> = {
    Dashboard: `${A}/renderer/src/pages/DashboardPage.tsx`,
    TaskDetail: `${A}/renderer/src/pages/TaskDetailPage.tsx`,
    Peers: `${A}/renderer/src/pages/PeersPage.tsx`,
    Deliverables: `${A}/renderer/src/pages/DeliverablesPage.tsx`,
    Inbox: `${A}/renderer/src/pages/InboxPage.tsx`,
  };
  for (const [name, p] of Object.entries(files)) {
    const src = read(p);
    const tags = [...src.matchAll(/<(div|section|article|li|details|summary)\b[^>]*>/g)].map((m) => m[0]);
    const count = tags.filter((t) => /\bborder(?:-[a-z0-9[\]/:._-]+)?\b/.test(t)).length;
    const base = baseline[name as keyof typeof baseline];
    ok(count <= base, `B1 ${name} 结构边框源计数不增加（基线 ${base} · 当前 ${count}；渲染层由 wa-flat-lines 归零中性线）`);
  }
}

function main(): void {
  console.log('\n=== zx_20261202_5 S7 作用域与规则 ===');
  groupScope();
  console.log('\n=== zx_20261202_5 S7 令牌 ===');
  groupTokens();
  console.log('\n=== zx_20261202_5 S7 基线 ===');
  groupBaseline();
  console.log('\n=== build pins ===');
  checkBuildPins((cond, label, detail) => ok(cond, label, detail));
  console.log(`\n结果：${pass} 通过 / ${fail} 失败`);
  if (fail > 0) process.exit(1);
}

main();
