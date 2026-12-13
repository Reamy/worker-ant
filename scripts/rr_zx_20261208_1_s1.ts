/**
 * rr_zx_20261208_1_s1 —— 里程碑 S1「一屏一事：设置页分区化」的受控回归。
 *
 * 触发来源：`plans/improve/zx_20261208_1.md` §5 S1（目标 / 落点 / 四条改动 / 三条验收判据）。
 *
 * 纪律（承 rr_zx_20261204_8_s1）：
 *   · **能 import 真值就不猜文本**：分区表直接 `import { SETTINGS_SECTIONS, SETTINGS_BLOCKS }`；
 *   · 只有「唯一真源不得被破」「深链互锁」这类跨文件事实才读源码文本；
 *   · 断言文案不含失败字形（`pnpm rr:all` 汇总器按字形计数）。
 *
 * 本套件守七件事：
 *   C1 分区单一真源：组数 4–7（米勒 7±2）、每组区块 ≤7、区块不跨区重复、`SETTINGS_BLOCKS` 全覆盖
 *   C2 分区顺序按**用户决策频率**：高频（模型与服务 / 通知与 IM）在前，低频（许可与系统）在后
 *   C3 每区一句说明：非空、互不重复、≤60 字（一句抵一段，不是一段说明）
 *   C4 唯一真源未破：页面从 `lib/settingsNav` 引入分区表，renderer 内无第二份分区清单
 *   C5 深链互锁：`#settings-<分区>` 与 `#settings-<区块>` 都能解析；每个区块在分区组件里有 `blockAnchor`
 *   C6 一屏一事：页面按 `activeSection.id` **只渲染一个**分区（六条条件渲染，不并列）
 *   C7 行数趋势：`SettingsPage.tsx` < 1200 行；`components/settings/` 下分区组件 ≥2
 */
import fs from 'node:fs';
import path from 'node:path';
import {
  SETTINGS_SECTIONS,
  SETTINGS_BLOCKS,
  parseSettingsHash,
  blockAnchor,
  sectionOfBlock,
} from '../apps/worker-ant-desktop/renderer/src/lib/settingsNav.js';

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
function eq(actual: unknown, expect: unknown, label: string): void {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expect);
  ok(a === e, label, `${a} vs ${e}`);
}

const root = path.join(__dirname, '..');
const R = 'apps/worker-ant-desktop/renderer/src';
const SETTINGS_PAGE = `${R}/pages/SettingsPage.tsx`;
const SETTINGS_LIB = `${R}/lib/settingsNav.ts`;
const SETTINGS_COMPONENTS = `${R}/components/settings`;
const read = (rel: string): string => fs.readFileSync(path.join(root, rel), 'utf-8');

/** 方案 §5 S1 判据写死的分区顺序（按用户决策频率；改顺序必须同步改这张表 ⇒ 不会悄悄漂移）。 */
const EXPECT_ORDER = ['service', 'notify', 'engine', 'context', 'interface', 'license'];

function groupC1(): void {
  console.log('\n--- C1 分区单一真源：组数 / 每组 ≤7 / 区块不跨区 ---');
  const n = SETTINGS_SECTIONS.length;
  ok(n >= 4 && n <= 7, 'C1-1 组数在 4–7 之间（≤7 见米勒 7±2）', `组数=${n}`);
  const perSection = SETTINGS_SECTIONS.map((s) => s.items.length);
  ok(
    perSection.every((c) => c > 0 && c <= 7),
    'C1-2 每组区块 1–7 个',
    perSection.join('/'),
  );
  const all = SETTINGS_SECTIONS.flatMap((s) => s.items);
  eq(all.length, new Set(all).size, 'C1-3 同一区块不跨区重复（每个 id 恰属一个分区）');
  const missing = all.filter((b) => !SETTINGS_BLOCKS[b]);
  eq(missing, [], 'C1-4 `SETTINGS_BLOCKS` 覆盖全部区块（缺名/缺词表即「点不到」）');
  // 反向：词表里不许留着已被移出分区的死键（否则搜索会指向不存在的卡）
  const dead = Object.keys(SETTINGS_BLOCKS).filter((b) => !sectionOfBlock(b));
  eq(dead, [], 'C1-5 词表无死键（每个区块都落在某个分区里）');
}

function groupC2(): void {
  console.log('\n--- C2 分区顺序按用户决策频率 ---');
  eq(
    SETTINGS_SECTIONS.map((s) => s.id),
    EXPECT_ORDER,
    'C2-1 分区 id 与顺序 = service/notify/engine/context/interface/license（高频在前）',
  );
  ok(SETTINGS_SECTIONS[0]!.items.includes('ans'), 'C2-2 第一个分区含「ANS 服务配置」（最高频的接服务/定模型）');
  ok(
    SETTINGS_SECTIONS[SETTINGS_SECTIONS.length - 1]!.id === 'license',
    'C2-3 低频分区（许可与系统）排在最后',
  );
  ok(
    SETTINGS_SECTIONS.every((s) => s.label.length >= 2 && s.label.length <= 8),
    'C2-4 分区名 2–8 字（左栏一格装得下）',
  );
}

function groupC3(): void {
  console.log('\n--- C3 每区一句说明（一句抵一段） ---');
  ok(SETTINGS_SECTIONS.every((s) => s.desc.trim().length > 0), 'C3-1 每区都有首行说明');
  const descs = SETTINGS_SECTIONS.map((s) => s.desc.trim());
  eq(descs.length, new Set(descs).size, 'C3-2 六句互不重复（各自唯一主张）');
  ok(
    descs.every((d) => d.length <= 60),
    'C3-3 每句 ≤60 字（是「一句说明」，不是一段说明）',
    descs.map((d) => d.length).join('/'),
  );
  const shell = read(`${SETTINGS_COMPONENTS}/SectionShell.tsx`);
  ok(/section\.desc/.test(shell), 'C3-4 `SectionShell` 真的把这一句渲染在分区首行');
}

function groupC4(): void {
  console.log('\n--- C4 唯一真源未破 ---');
  const page = read(SETTINGS_PAGE);
  ok(/from '\.\.\/lib\/settingsNav'/.test(page), 'C4-1 设置页从 `lib/settingsNav` 引入分区表（不自己写一份）');
  ok(!/const\s+SETTINGS_SECTIONS/.test(page), 'C4-2 设置页内没有第二份 `SETTINGS_SECTIONS` 定义');
  ok(!/const\s+SETTINGS_SECTIONS/.test(read(`${SETTINGS_COMPONENTS}/SettingsSidebar.tsx`)),
    'C4-3 左栏目录也没有第二份分区表（只消费 props）');
  // 反证：renderer/src 里除 settingsNav.ts 外，没有文件成批声明分区 id 字面量
  const offenders: string[] = [];
  const walk = (dir: string): void => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, e.name);
      if (e.isDirectory()) {
        walk(full);
        continue;
      }
      if (!/\.(ts|tsx)$/.test(e.name)) continue;
      if (full.endsWith(path.join('lib', 'settingsNav.ts'))) continue;
      const src = fs.readFileSync(full, 'utf-8');
      const hits = EXPECT_ORDER.filter((id) => new RegExp(`id:\\s*'${id}'`).test(src));
      if (hits.length >= 2) offenders.push(`${path.relative(root, full)}(${hits.length})`);
    }
  };
  walk(path.join(root, R));
  eq(offenders, [], 'C4-4 反证：renderer/src 内无第二份分区清单（除 settingsNav.ts 外无文件含 ≥2 条分区 id 字面量）');
  eq(fs.existsSync(path.join(root, SETTINGS_LIB)), true, 'C4-5 分区真源文件存在');
}

function groupC5(): void {
  console.log('\n--- C5 深链互锁（分区 / 区块两级） ---');
  const secHit = parseSettingsHash('#settings-engine');
  eq(secHit, { sectionId: 'engine', blockId: '' }, 'C5-1 `#settings-<分区 id>` 解析到该分区');
  const blockHit = parseSettingsHash('#settings-ans');
  eq(blockHit, { sectionId: 'service', blockId: 'ans' }, 'C5-2 `#settings-<区块 id>` 解析到所属分区 + 区块');
  eq(parseSettingsHash('#settings-nope'), null, 'C5-3 认不出的 hash 返回 null（不猜）');
  const page = read(SETTINGS_PAGE);
  ok(/parseSettingsHash/.test(page), 'C5-4 页面用同一份解析器复原深链（首帧读地址栏 + hashchange）');
  ok(/window\.history\.replaceState/.test(page), 'C5-5 选分区/区块时把 `#settings-*` 写回地址栏');
  ok(/scrollIntoView/.test(page), 'C5-6 区块级深链会滚到该卡');
  // 每个区块在分区组件里都挂着 anchor（否则深链指向空气）
  const compSrc = fs
    .readdirSync(path.join(root, SETTINGS_COMPONENTS))
    .filter((f) => f.endsWith('.tsx'))
    .map((f) => read(`${SETTINGS_COMPONENTS}/${f}`))
    .join('\n');
  const noAnchor = SETTINGS_SECTIONS.flatMap((s) => s.items).filter((b) => !compSrc.includes(`blockAnchor('${b}')`));
  eq(noAnchor, [], 'C5-7 每个区块都在分区组件里有 `blockAnchor(<区块>)`（区块级深链的落点）');
  ok(compSrc.includes(`blockAnchor('ans')`), `C5-8 ANS 卡的锚点仍是 ${blockAnchor('ans')}（第一行动作「去配置」的落点不变）`);
}

function groupC6(): void {
  console.log('\n--- C6 一屏一事：右区只渲染一个分区 ---');
  const page = read(SETTINGS_PAGE);
  const rendered = EXPECT_ORDER.filter((id) => new RegExp(`activeSection\\.id === '${id}'`).test(page));
  eq(rendered, EXPECT_ORDER, 'C6-1 六个分区各有一条「按 id 条件渲染」（右区同时只挂一个）');
  ok(/<SectionShell section=\{activeSection\}>/.test(page), 'C6-2 右区统一经 `SectionShell` 单区外壳');
  ok(/<SettingsSidebar/.test(page), 'C6-3 左栏目录在场');
  ok(!/cardCls\(/.test(page), 'C6-4 反证：页面里不再有成批卡片（`cardCls(` 已随卡搬走）');
}

function groupC7(): void {
  console.log('\n--- C7 行数趋势 / 分区组件 ---');
  const lines = read(SETTINGS_PAGE).split('\n').length;
  ok(lines < 1200, 'C7-1 `SettingsPage.tsx` < 1200 行（S1 前 1956 行，趋势指标非硬门）', `${lines} 行`);
  const comps = fs
    .readdirSync(path.join(root, SETTINGS_COMPONENTS))
    .filter((f) => f.endsWith('Section.tsx') && f !== 'SectionShell.tsx');
  ok(comps.length >= 2, 'C7-2 独立分区组件 ≥2 个', comps.join(','));
  eq(comps.length, SETTINGS_SECTIONS.length, 'C7-3 分区组件数与分区数一致（一个分区一个组件，不多不少）');
  const opts = read(`${R}/lib/settings-options.ts`);
  ok(/export const DELIV_OPTS/.test(opts) && /export const IM_OPTS/.test(opts), 'C7-4 选项词表在 `lib/settings-options.ts`（分区组件与页面同引一份）');
  ok(!/const\s+DELIV_OPTS/.test(read(SETTINGS_PAGE)), 'C7-5 反证：页面里没有第二份 `DELIV_OPTS` 定义');
}

function main(): void {
  console.log('\n########## zx_20261208_1 S1 · 一屏一事：设置页分区化 ##########');
  groupC1();
  groupC2();
  groupC3();
  groupC4();
  groupC5();
  groupC6();
  groupC7();
}

main();
console.log(`\n${fail === 0 ? 'PASS' : 'FAIL'} rr_zx_20261208_1_s1: ${pass} 通过 / ${fail} 失败\n`);
process.exit(fail === 0 ? 0 : 1);
