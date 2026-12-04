/**
 * rr_zx_20261204_8_s1 —— 里程碑 S1「导航编组落到唯一真源」的受控回归。
 *
 * 触发来源：`plans/improve/zx_20261204_8.md` §1.1 A1（建议编组表）+ §三 S1 行（完成判据）+
 *   §五 待确认 P3（「设备」归「资源」属设计建议，只调表不动结构）。
 *   实测回填与 24 项核对表：`plans/improve/zx_20261204_8/S1_回填.md`。
 *
 * 纪律（承 rr_zx_20261202_4_s5.ts）：
 *   · **能 import 真值就不猜文本**：导航组与导览直接 `import { NAV_GROUPS, tourEntries }`；
 *   · 只有「唯一真源不得被破」这类跨文件事实才读源码文本（`AppLayout`/`CommandPalette`/`TourOverlay`）；
 *   · 断言文案不含失败字形（`pnpm rr:all` 汇总器按字形计数）。
 *
 * 本套件守 5 件事：
 *   C1 组数 = 5、每组 ≤7（米勒 7±2）
 *   C2 组名与组序**逐字** = 下达/旁观/验收/资源/我的（方案 §5 S1 判据）
 *   C3 24 项核对表：24 个 `to` 各出现恰一次，且 `label` 与 S1 前逐字相同（重编只换归属，不删不改）
 *   C4 分组归属与方案 §1.1 建议表逐项一致（表在脚本里写死，改数据必须同步改表 ⇒ 不会悄悄漂移）
 *   C5 唯一真源未破：`tourEntries()` 仍由 `NAV_GROUPS` 派生；侧栏/命令面板/导览仍从真源引入，
 *      且仓内不存在第二份导航清单
 */
import fs from 'node:fs';
import path from 'node:path';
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
const read = (rel: string): string => fs.readFileSync(path.join(root, rel), 'utf-8');
/** 去掉注释行，只认代码（防「注释里写着旧组名」被当成分组仍在册）。 */
const strip = (src: string): string =>
  src.replace(/\/\*[\s\S]*?\*\//g, '').split('\n').filter((l) => !l.trim().startsWith('//')).join('\n');

/** 方案 §5 S1 判据指定的组名与组序（逐字，不得改序改名）。 */
const EXPECT_GROUPS = ['下达', '旁观', '验收', '资源', '我的'];

/**
 * 24 项核对表：`to` → [label, 新组名]。
 *
 * `label` 一列是 **S1 前的原值**（重编只动归属，不动名称）；`to` 一列即 S1 前的全部 24 个入口。
 * 这张表就是方案 S1 判据里写的「24 项核对表」在代码侧的锚：表中每一项都必须在新真源里
 * 恰好出现一次，且落在写死的组里。
 */
const CHECKLIST: Array<[string, string, string]> = [
  // 下达（4）
  ['/', '总览', '下达'],
  ['/projects', '项目', '下达'],
  ['/tasks', '任务', '下达'],
  ['/im', 'IM渠道', '下达'],
  // 旁观（5）
  ['/peers', '协同面板', '旁观'],
  ['/ops', '运维', '旁观'],
  ['/activity', '活动', '旁观'],
  ['/audit', '审计视图', '旁观'],
  ['/team-library', '团队共享库', '旁观'],
  // 验收（4）
  ['/inbox', '待办', '验收'],
  ['/deliverables', '产出物', '验收'],
  ['/templates', '任务模板', '验收'],
  ['/positions', '岗位', '验收'],
  // 资源（6）
  ['/models', 'AI模型', '资源'],
  ['/skills', '技能', '资源'],
  ['/mcp', 'MCP服务', '资源'],
  ['/a2a', 'A2A服务', '资源'],
  ['/plugins', '插件市场', '资源'],
  ['/devices', '设备', '资源'],
  // 我的（5）
  ['/preferences', '用户偏好', '我的'],
  ['/memories', '系统记忆', '我的'],
  ['/users', '用户管理', '我的'],
  ['/api-keys', 'API Keys', '我的'],
  ['/settings', '系统设置', '我的'],
];

/** S1 前的导览条数（10）：重编只改顺序，不得增减导览条目。 */
const TOUR_COUNT_BEFORE = 10;

// ── C1 组数与每组上限 ─────────────────────────────────────────────────
function groupC1(): void {
  console.log('\n=== C1 组数 = 5、每组 ≤ 7（直接 import NAV_GROUPS）===');
  ok(NAV_GROUPS.length <= 5, 'C1-1 组数 ≤ 5（米勒 7±2 / 方案 A1）', `实测 ${NAV_GROUPS.length} 组`);
  eq(NAV_GROUPS.length, 5, 'C1-2 NAV_GROUPS 恰为 5 组（与 §1.1 建议表一致）');
  const table = NAV_GROUPS.map((g) => `${g.label}:${g.items.length}`).join(' · ');
  console.log(`  · 分组实测：${table}`);
  for (const g of NAV_GROUPS) {
    ok(g.items.length <= 7, `C1-3 组「${g.label}」条数 ≤ 7`, `实测 ${g.items.length}`);
  }
  ok(NAV_GROUPS.every((g) => g.items.length > 0), 'C1-4 无空组（空组＝多画一道分隔，白占一屏）');
}

// ── C2 组名与组序逐字 ────────────────────────────────────────────────
function groupC2(): void {
  console.log('\n=== C2 组名与组序逐字 = 下达/旁观/验收/资源/我的（S1 判据）===');
  eq(NAV_GROUPS.map((g) => g.label), EXPECT_GROUPS,
    'C2-1 组名集合与顺序与方案 §5 S1 / §1.1 建议表逐字一致');
  // 反证：旧组名不得以「分组」身份并存（并存＝第二份编组在跑）。
  const legacy = ['协同与设备', 'ANS 资源管理', '项目管理', '系统', '运维管理'];
  const still = legacy.filter((l) => NAV_GROUPS.some((g) => g.label === l));
  eq(still, [], 'C2-2 反证：旧组名（协同与设备/ANS 资源管理/项目管理/系统/运维管理）均不再作为分组存在');
}

// ── C3 24 项核对表（to 各恰一次 + label 逐字不变）────────────────────
function groupC3(): void {
  console.log('\n=== C3 24 项核对表：24 个 to 各出现一次、label 逐字不变 ===');
  const flat = NAV_GROUPS.flatMap((g) => g.items.map((i) => ({ ...i, g: g.label })));
  eq(flat.length, CHECKLIST.length, `C3-1 导航条目合计 = ${CHECKLIST.length} 项（重编不增不减）`);
  eq(flat.length, 24, 'C3-2 导航条目合计恰为 24 项（S1 前基数）');

  const tos = flat.map((i) => i.to);
  const dupes = tos.filter((t, idx) => tos.indexOf(t) !== idx);
  eq(dupes, [], 'C3-3 无重复路由（同一入口不得出现在两组）');

  const missing = CHECKLIST.filter(([to]) => !tos.includes(to)).map(([to]) => to);
  eq(missing, [], 'C3-4 24 项一个不删（核对表每项都还在导航里）');

  const extra = tos.filter((t) => !CHECKLIST.some(([to]) => to === t));
  eq(extra, [], 'C3-5 无凭空新增入口（本轮不借重编加页）');

  const labelDrift = CHECKLIST
    .map(([to, label]) => {
      const hit = flat.find((i) => i.to === to);
      return hit && hit.label !== label ? `${to}: 现「${hit.label}」应为「${label}」` : null;
    })
    .filter((x): x is string => Boolean(x));
  eq(labelDrift, [], 'C3-6 24 项的 label 与 S1 前逐字相同（改的是归属，不是名字）');
}

// ── C4 分组归属与方案 §1.1 建议表逐项一致 ────────────────────────────
function groupC4(): void {
  console.log('\n=== C4 分组归属与方案 §1.1 建议表逐项一致 ===');
  for (const g of EXPECT_GROUPS) {
    const want = CHECKLIST.filter(([, , grp]) => grp === g).map(([to]) => to);
    const got = NAV_GROUPS.find((x) => x.label === g)?.items.map((i) => i.to);
    eq(got, want, `C4 「${g}」= ${want.join(' / ')}`);
  }
}

// ── C5 唯一真源未破 + 仓内无第二份清单 ───────────────────────────────
function groupC5(): void {
  console.log('\n=== C5 唯一真源未破：tourEntries 派生 + 三个消费方都从真源引入 ===');
  const want = NAV_GROUPS.flatMap((g) => g.items.filter((i) => typeof i.tour === 'string').map((i) => i.to));
  const got = tourEntries().map((i) => i.to);
  eq(got, want, 'C5-1 tourEntries() 仍从 NAV_GROUPS 派生（条数、顺序逐项一致）');
  eq(got.length, TOUR_COUNT_BEFORE, `C5-2 导览条数仍为 ${TOUR_COUNT_BEFORE} 条（重编不改导览覆盖面）`);

  const layout = strip(read(`${R}/components/AppLayout.tsx`));
  const palette = strip(read(`${R}/components/CommandPalette.tsx`));
  const tour = strip(read(`${R}/components/TourOverlay.tsx`));
  ok(/import \{ NAV_GROUPS \} from '\.\.\/lib\/navConfig'/.test(layout),
    'C5-3 侧栏 AppLayout **从真源引入** NAV_GROUPS');
  ok(!/const\s+NAV_GROUPS/.test(layout), 'C5-4 反证：AppLayout **不自持**导航表（自持＝第二份词表）');
  ok(/import \{ NAV_GROUPS \} from '\.\.\/lib\/navConfig'/.test(palette),
    'C5-5 命令面板 CommandPalette 的页面词表从真源派生（C5-4 的反例侧：也没另写一份）');
  ok(/import \{ tourEntries[^}]*\} from '\.\.\/lib\/navConfig'/.test(tour),
    'C5-6 首启导览 TourOverlay 从真源派生 tourEntries()');

  // 反证：renderer/src 里除 navConfig.ts 外，不该再有文件成批声明「{ to: '/...', icon ... label」的导航条目。
  const offenders: string[] = [];
  const walk = (dir: string): void => {
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, ent.name);
      if (ent.isDirectory()) { walk(full); continue; }
      if (!/\.(ts|tsx)$/.test(ent.name)) continue;
      if (full.endsWith(path.join('lib', 'navConfig.ts'))) continue;
      const src = strip(fs.readFileSync(full, 'utf-8'));
      // 判据：同一文件里出现 ≥5 条 `{ to: '...'` —— 那只能是一份导航清单的复制件。
      const hits = src.match(/\{\s*to:\s*'[^']*'/g) ?? [];
      if (hits.length >= 5) offenders.push(`${path.relative(root, full)}(${hits.length})`);
    }
  };
  walk(path.join(root, R));
  eq(offenders, [], 'C5-7 反证：renderer/src 内无第二份导航清单（除 navConfig.ts 外，无文件含 ≥5 条 to 字面量）');
}

function main(): void {
  console.log('\n########## zx_20261204_8 S1 · 导航编组落到唯一真源 ##########');
  groupC1();
  groupC2();
  groupC3();
  groupC4();
  groupC5();
}

main();
console.log(`\n${fail === 0 ? 'PASS' : 'FAIL'} rr_zx_20261204_8_s1: ${pass} 通过 / ${fail} 失败\n`);
process.exit(fail === 0 ? 0 : 1);
