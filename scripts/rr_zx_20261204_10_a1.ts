/**
 * rr_zx_20261204_10_a1 —— S1「里程碑简报抽 §三 完成判据」的受控回归。
 *
 * 触发来源：`plans/improve/zx_20261204_10.md` §4 S1。
 * 基线：`buildPlanMilestoneBrief('plans/improve/zx_20261204_8.md', S1–S9)` 全部 acceptance=""、
 *   description 仅 80 字（只认 `### Sx` 标题与 `**Sx 验收判据**` bullet，不认 `§三` 表）。
 *
 * 本套件守六件事：
 *   A 表头名映射：`§三` 表能抽出标题 / 完成判据 / 主要文件 / 回滚方式（不按下标）
 *   B 真标本：`zx_20261204_8.md` 的 S8 能抽到「缺反例」「closureOf」等原文
 *   C 不编：完成判据为 `—` 时 acceptance 为空
 *   D 不误取：无关证据表 `| S1 | false | … |` 不得把标题取成 `false`
 *   E 兼容：旧 `### Sx + bullet` 与无表头的单行表仍按旧口径工作
 *   F lint：有里程碑但抽不到判据时给 WARN，且不阻断
 *
 * 纪律：断言文案不含失败字形；不写“只为下一轮”的字面量（build 由 checkBuildPins 派生）。
 */
import fs from 'node:fs';
import path from 'node:path';
import {
  extractMilestoneBrief,
  buildPlanMilestoneBrief,
} from '../apps/worker-ant-desktop/src/main/core/plan-milestone-brief.js';
import { lintPlanDoc } from '../apps/worker-ant-desktop/src/main/core/plan-doc-lint.js';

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

const ROOT = path.join(__dirname, '..');

const SCHEDULE_DOC = [
  '# 方案',
  '',
  '## 三、实施步骤',
  '',
  '| 步 | 内容 | 主要文件 | 前置 | 完成判据 | 回滚方式 | 估算 |',
  '| --- | --- | --- | --- | --- | --- | --- |',
  '| S1 | 导航编组落到唯一真源 | `renderer/src/lib/navConfig.ts` | 无 | 组数 ≤5、每组 ≤7；`tourEntries()` 仍派生 | 单文件 revert | 0.5 |',
  '| S2 | 左栏两态 | `components/AppLayout.tsx` | S1 | 两态切换/持久化单测绿 | 删 key + revert | 1.0 |',
  '',
].join('\n');

const EMPTY_CRITERIA_DOC = [
  '## 三、实施步骤',
  '',
  '| 步 | 内容 | 完成判据 |',
  '| --- | --- | --- |',
  '| S9 | 收尾 | — |',
  '',
].join('\n');

const EVIDENCE_TABLE_DOC = [
  '### S1 真标题',
  '',
  '正文',
  '',
  '## 附：基线',
  '',
  '| 任务 | verified |',
  '| --- | --- |',
  '| S1 | false |',
  '',
].join('\n');

function groupA(): void {
  const s1 = extractMilestoneBrief(SCHEDULE_DOC, 'S1');
  ok(!!s1, 'A1 §三 表行命中 S1');
  eq(s1?.title, '导航编组落到唯一真源', 'A2 标题取「内容」列（按表头名，不按下标）');
  ok((s1?.acceptance ?? '').includes('组数 ≤5') && (s1?.acceptance ?? '').includes('tourEntries'), 'A3 完成判据取「完成判据」列', s1?.acceptance);
  ok(!(s1?.acceptance ?? '').includes('navConfig.ts'), 'A4 完成判据不混入「主要文件」列');

  const brief = buildPlanMilestoneBrief({
    planTitle: 'x',
    milestone: 'S1',
    markdown: SCHEDULE_DOC,
    docPath: 'plans/x.md',
  });
  ok(!!brief && brief.title === 'S1 导航编组落到唯一真源', 'A5 简报标题带号且取表内短名', brief?.title);
  ok((brief?.description ?? '').includes('主要文件') && (brief?.description ?? '').includes('navConfig.ts'), 'A6 描述带主要文件');
  ok((brief?.description ?? '').includes('回滚') && (brief?.description ?? '').includes('单文件 revert'), 'A7 描述带回滚方式');
  ok((brief?.acceptance ?? '').includes('组数 ≤5'), 'A8 验收随简报带出');
}

function groupB(): void {
  const md = fs.readFileSync(path.join(ROOT, 'plans/improve/zx_20261204_8.md'), 'utf-8');
  const s8 = buildPlanMilestoneBrief({
    planTitle: '20261204新一轮规划方案',
    milestone: 'S8',
    markdown: md,
    docPath: 'plans/improve/zx_20261204_8.md',
  });
  ok(!!s8, 'B1 真方案 S8 命中');
  ok((s8?.acceptance ?? '').includes('缺反例'), 'B2 真方案 S8 完成判据含「缺反例」', s8?.acceptance);
  ok((s8?.acceptance ?? '').includes('closureOf'), 'B3 真方案 S8 完成判据含「closureOf」');
  ok((s8?.description ?? '').length > 120, 'B4 真方案 S8 描述不再只有 80 字', String(s8?.description.length));
  ok((s8?.title ?? '') === 'S8 反例列 + 必填闸 + 三段可见 + 闭环判定', 'B5 真方案 S8 标题取表内短名', s8?.title);

  // 判据是「S1–S9 全部」，不是只挑 S8 一只标本（防测试比方案窄）。
  const md2 = fs.readFileSync(path.join(ROOT, 'plans/improve/zx_20261204_8.md'), 'utf-8');
  const missing: string[] = [];
  for (let i = 1; i <= 9; i++) {
    const ms = `S${i}`;
    const b = buildPlanMilestoneBrief({ planTitle: 'x', milestone: ms, markdown: md2, docPath: 'plans/improve/zx_20261204_8.md' });
    if (!b || !(b.acceptance ?? '').trim()) { missing.push(`${ms}:空判据`); continue; }
    if ((b.description ?? '').length <= 120) { missing.push(`${ms}:描述${(b.description ?? '').length}`); }
  }
  eq(missing, [], 'B6 S1–S9 逐一：完成判据非空且描述 >120（不只 S8 一只标本）');
}

function groupC(): void {
  const s9 = extractMilestoneBrief(EMPTY_CRITERIA_DOC, 'S9');
  ok(!!s9, 'C1 空判据表行仍命中');
  eq(s9?.title, '收尾', 'C2 标题仍可取');
  eq(s9?.acceptance, '', 'C3 完成判据为 — ⇒ 不编造');

  const brief = buildPlanMilestoneBrief({ planTitle: 'x', milestone: 'S9', markdown: EMPTY_CRITERIA_DOC, docPath: 'd.md' });
  eq(brief?.acceptance, '', 'C4 简报也不编验收');
}

function groupD(): void {
  const s1 = extractMilestoneBrief(EVIDENCE_TABLE_DOC, 'S1');
  eq(s1?.title, '真标题', 'D1 无关证据表 `| S1 | false |` 不得把标题取成 false');
  ok(!(s1?.title ?? '').includes('false'), 'D2 标题不含状态词');

  // 兼容：旧 A20 形状（无表头单行）仍取第二列
  const legacy = extractMilestoneBrief('| S0 | 前置缺陷修复与口径修正 | 2026-12-03 |', 'S0');
  eq(legacy?.title, '前置缺陷修复与口径修正', 'D3 无表头单行仍按旧口径取第二列');
}

function groupE(): void {
  // 旧 bullet 口径仍优先/可用
  const legacyDoc = [
    '### S0 前置缺陷修复',
    '',
    '正文',
    '',
    '**S0 验收判据**',
    '',
    '- P1 回归：可核对',
    '- P12 回归：可核对',
    '',
  ].join('\n');
  const s0 = extractMilestoneBrief(legacyDoc, 'S0');
  ok((s0?.acceptance ?? '').includes('P1 回归'), 'E1 旧 `**S0 验收判据**` bullet 仍生效', s0?.acceptance);
  eq(s0?.title, '前置缺陷修复', 'E2 旧 heading 标题仍生效');
}

function groupF(): void {
  const doc = [
    '> 里程碑编号：S1–S2',
    '',
    '## 三、实施步骤',
    '',
    '| 步 | 内容 | 完成判据 |',
    '| --- | --- | --- |',
    '| S1 | 有判据 | 可机检 |',
    '| S2 | 无判据 | — |',
    '',
  ].join('\n');
  const issues = lintPlanDoc(doc);
  const hit = issues.filter((i) => i.code === 'milestone_brief_acceptance');
  eq(hit.length, 1, 'F1 仅 S2 报 milestone_brief_acceptance');
  ok(hit[0]?.message.includes('S2'), 'F2 告警点名 S2', hit[0]?.message);
  ok(!hit.some((i) => i.message.includes('S1')), 'F3 有判据的 S1 不报');
  // 不阻断：lint 只返回问题
  ok(Array.isArray(issues), 'F4 lint 仍只返回问题数组');
}

function groupG(): void {
  const admin = fs.readFileSync(path.join(ROOT, 'apps/worker-ant-desktop/src/main/ipc/admin.ipc.ts'), 'utf-8');
  ok(/buildPlanMilestoneBrief\(/.test(admin) && /plan:milestoneBrief/.test(admin), 'G1 主进程仍直调 buildPlanMilestoneBrief');
  const lintSrc = fs.readFileSync(path.join(ROOT, 'apps/worker-ant-desktop/src/main/core/plan-doc-lint.ts'), 'utf-8');
  ok(/extractMilestoneBrief/.test(lintSrc), 'G2 lint 复用 manifest 抽取（不另写一份判据）');
  eq((lintSrc.match(/export function lintPlanDoc\b/g) ?? []).length, 1, 'G3 lintPlanDoc 只有一处实现');
}

function main(): void {
  console.log('\n=== zx_20261204_10 S1 · 里程碑简报抽 §三 完成判据 ===');
  groupA();
  groupB();
  groupC();
  groupD();
  groupE();
  groupF();
  groupG();
  console.log(`\n${fail === 0 ? 'PASS' : 'FAIL'} rr_zx_20261204_10_a1: ${pass} 通过 / ${fail} 失败\n`);
  process.exit(fail === 0 ? 0 : 1);
}

main();
