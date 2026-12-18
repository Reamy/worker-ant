/**
 * zx_20261217_2 实施前热修受控回归（M-11：「开始实施」建单 0 个）。
 *
 * 病根（台账 plans/improve/zx_20261217_2_monitor_findings.md M-11）：
 *   · 方案判据写成数字小节标题 `### 4.3 验收判据` ⇒ `headingMarkerRe` 不认数字前缀 ⇒ 6/6 判据为空；
 *   · 收口标题 `## 10. S_final（S7）收口：全量回归` ⇒ `headingRe` 不认括注 ⇒ S_final 整条 null。
 * 两条叠加 ⇒ 渲染层 `implBriefRefusal` 判空拒建 ⇒「开始实施」created=0、里程碑全 pending。
 *
 * 断言：
 *   · H1 数字小节标题形（`### 4.3 验收判据`）能抽出编号列表判据；
 *   · H2 `S_final（S7）收口：…` 括注形能抽出标题/判据/依赖；
 *   · H3 真实方案 `plans/improve/zx_20261217_2.md` 7/7 里程碑判据非空、依赖链正确、拒绝判据全放行；
 *   · H4 旧写法不回归（`S1.1` 不误命中 S1；`### 验收判据`、`S1「一」：名称` 仍认）。
 *
 * 纪律：直引生产实现；`checkBuildPins(ok)`；断言文案不含失败字形。
 */
import fs from 'node:fs';
import path from 'node:path';
import { checkBuildPins, stripKeepingLines } from './lib/rr-pins.js';
import { buildPlanMilestoneBrief, extractMilestoneBrief } from '../apps/worker-ant-desktop/src/main/core/plan-milestone-brief.js';
import { implBriefRefusal } from '../apps/worker-ant-desktop/renderer/src/lib/milestone-brief-guard.js';

let pass = 0;
let fail = 0;
function ok(cond: boolean, label: string, detail?: string): void {
  if (cond) { pass++; console.log(`  ok ${label}${detail ? ` — ${detail}` : ''}`); }
  else { fail++; console.error(`  FAIL ${label}${detail ? ` — ${detail}` : ''}`); }
}
function eq(actual: unknown, expect: unknown, label: string): void {
  const a = JSON.stringify(actual); const e = JSON.stringify(expect);
  ok(a === e, label, `${a} vs ${e}`);
}

const root = path.join(__dirname, '..');
const PLAN_REL = 'plans/improve/zx_20261217_2.md';
const planPath = path.join(root, PLAN_REL);

function groupH1(): void {
  console.log('\n【H1】数字小节标题 `### 4.3 验收判据`');
  const md = [
    '## 4. S1 定时任务工具面',
    '',
    '### 4.1 目标与依赖',
    '',
    '依赖：无',
    '',
    '### 4.3 验收判据',
    '',
    '1. 第一条判据',
    '2. 第二条判据',
    '',
    '### 4.4 收口纪律',
    '',
    '本里程碑完成后 git commit。',
  ].join('\n');
  const b = extractMilestoneBrief(md, 'S1');
  ok(!!b, 'H1-1 S1 能抽出简报');
  ok(!!b && b.acceptance.includes('第一条判据') && b.acceptance.includes('第二条判据'), 'H1-2 数字小节标题下的编号列表进入判据', b?.acceptance?.slice(0, 60));
  eq(b?.acceptanceSource, 'heading', 'H1-3 来源记为 heading');
  ok(!!b && !b.acceptance.includes('git commit'), 'H1-4 收口纪律不吞进判据');
}

function groupH2(): void {
  console.log('\n【H2】括注形 `## 10. S_final（S7）收口：全量回归`');
  const md = [
    '## 10. S_final（S7）收口：全量回归',
    '',
    '依赖：S1, S2, S3',
    '',
    '验收判据：',
    '',
    '1. `pnpm rr:all` 退出码 0',
    '2. 提交链完整',
    '',
    '收口纪律：只提交本里程碑文件。',
  ].join('\n');
  const b = extractMilestoneBrief(md, 'S_final');
  ok(!!b, 'H2-1 S_final 能抽出简报（非 null）');
  eq(b?.title, '收口：全量回归', 'H2-2 括注 `（S7）` 只作锚点不进标题');
  eq(b?.dependsOn, ['S1', 'S2', 'S3'], 'H2-3 依赖链抽出');
  ok(!!b && b.acceptance.includes('退出码 0') && b.acceptance.includes('提交链完整'), 'H2-4 判据抽出');
}

function groupH3(): void {
  console.log('\n【H3】真实方案 zx_20261217_2.md：7/7 判据非空');
  ok(fs.existsSync(planPath), 'H3-0 方案文件在册', PLAN_REL);
  if (!fs.existsSync(planPath)) return;
  const md = fs.readFileSync(planPath, 'utf-8');
  const planTitle = '20261217_2新一轮功能优化规划方案';
  const names = ['S1', 'S2', 'S3', 'S4', 'S5', 'S6', 'S_final'];
  for (const ms of names) {
    const b = buildPlanMilestoneBrief({ planTitle, milestone: ms, markdown: md, docPath: planPath, relDocPath: PLAN_REL });
    ok(!!b, `H3-${ms}-1 简报非 null`);
    ok(!!b && b.acceptance.trim().length > 0, `H3-${ms}-2 判据非空`, `len=${b?.acceptance?.length ?? 0}`);
    ok(implBriefRefusal(b?.acceptance ?? '') === '', `H3-${ms}-3 拒绝判据放行（可建单）`);
  }
  for (let i = 1; i < 6; i++) {
    const ms = names[i]!;
    const b = buildPlanMilestoneBrief({ planTitle, milestone: ms, markdown: md, docPath: planPath, relDocPath: PLAN_REL });
    eq(b?.dependsOn, [`S${i}`], `H3-${ms}-4 依赖前序 S${i}`);
  }
  const sf = buildPlanMilestoneBrief({ planTitle, milestone: 'S_final', markdown: md, docPath: planPath, relDocPath: PLAN_REL });
  eq(sf?.dependsOn, ['S1', 'S2', 'S3', 'S4', 'S5', 'S6'], 'H3-S_final-4 依赖全部前序');
}

function groupH4(): void {
  console.log('\n【H4】旧写法不回归');
  const md = [
    '## 5. S1 定时任务',
    '',
    '### 验收判据',
    '',
    '- 旧标题形判据一',
    '- 旧标题形判据二',
    '',
    '## 6. S2「二」：IM 建单',
    '',
    '### 验收判据',
    '',
    '1. 二号判据',
  ].join('\n');
  const b1 = extractMilestoneBrief(md, 'S1');
  ok(!!b1 && b1.acceptance.includes('旧标题形判据一'), 'H4-1 `### 验收判据` 仍能抽');
  const b2 = extractMilestoneBrief(md, 'S2');
  ok(!!b2 && b2.acceptance.includes('二号判据'), 'H4-2 `S2「二」：名称` 仍能抽');
  eq(b2?.title, 'IM 建单', 'H4-3 角括号标签不进标题');
  const dotted = '# 标题\n\n## S1.1 子项\n\n### 验收判据\n\n1. 不应被 S1 认领\n';
  const b3 = extractMilestoneBrief(dotted, 'S1');
  ok(!b3 || !b3.acceptance.includes('不应被 S1 认领'), 'H4-4 `S1.1` 不被 S1 误命中');
}

function groupH5(): void {
  console.log('\n【H5】S7 别名：`S_final（S7）收口：…` 被板上登记号 S7 认领（M-16）');
  const md = [
    '## 10. S_final（S7）收口：全量回归',
    '',
    '依赖：S1, S2, S3',
    '',
    '验收判据：',
    '',
    '1. `pnpm rr:all` 退出码 0',
    '2. 提交链完整',
  ].join('\n');
  const b = buildPlanMilestoneBrief({ planTitle: 'p', milestone: 'S7', markdown: md, docPath: 'x.md' });
  ok(!!b, 'H5-1 S7 按别名抽出简报（非 null）');
  ok(!!b && b.acceptance.includes('退出码 0'), 'H5-2 S7 判据非空');
  eq(b?.dependsOn, ['S1', 'S2', 'S3'], 'H5-3 S7 依赖链抽出');
  ok(implBriefRefusal(b?.acceptance ?? '') === '', 'H5-4 S7 拒绝判据放行');
  ok(!extractMilestoneBrief(md, 'S8'), 'H5-5 括注不误认其他登记号 S8');
  if (fs.existsSync(planPath)) {
    const real = fs.readFileSync(planPath, 'utf-8');
    const s7 = buildPlanMilestoneBrief({ planTitle: '20261217_2新一轮功能优化规划方案', milestone: 'S7', markdown: real, docPath: planPath, relDocPath: PLAN_REL });
    ok(!!s7, 'H5-6 真实方案 S7 抽出简报');
    ok(!!s7 && s7.acceptance.trim().length > 0, 'H5-7 真实方案 S7 判据非空', `len=${s7?.acceptance?.length ?? 0}`);
    eq(s7?.dependsOn, ['S1', 'S2', 'S3', 'S4', 'S5', 'S6'], 'H5-8 真实方案 S7 依赖 S1..S6');
    ok(implBriefRefusal(s7?.acceptance ?? '') === '', 'H5-9 真实方案 S7 可建单');
  }
}

function groupH6(): void {
  console.log('\n【H6】建单依赖原子落库（M-17：task:create 收 depends_on 与 INSERT 同句）');
  const A = 'apps/worker-ant-desktop';
  const ipcSrc = stripKeepingLines(fs.readFileSync(path.join(root, `${A}/src/main/ipc/project.ipc.ts`), 'utf-8')).join('\n');
  ok(/ipcMain\.handle\('task:create'[\s\S]{0,600}?\bdepends_on\b/.test(ipcSrc), 'H6-1 task:create 入参含 depends_on');
  ok(/INSERT INTO wa_tasks \(id, project_id, title, description, priority, status, depends_on, acceptance_criteria/.test(ipcSrc), 'H6-2 INSERT 列含 depends_on');
  ok(/parseDepIds\(depends_on\)\.join\(','\)/.test(ipcSrc), 'H6-3 depends_on 经既有 parseDepIds 归一后落库');
  const apiSrc = stripKeepingLines(fs.readFileSync(path.join(root, `${A}/renderer/src/lib/ipc.ts`), 'utf-8')).join('\n');
  ok(/deliverable_format\?: string; depends_on\?: string/.test(apiSrc), 'H6-4 renderer tasks.create contract 透传 depends_on');
  const hookSrc = stripKeepingLines(fs.readFileSync(path.join(root, `${A}/renderer/src/hooks/useMilestoneBoard.ts`), 'utf-8')).join('\n');
  ok(/tasks\.create\([\s\S]{0,400}?depends_on: depIds\.filter\(Boolean\)\.join\(','\)/.test(hookSrc), 'H6-5 里程碑建单把 depends_on 随 create 一并传入');
}

async function main(): Promise<void> {
  console.log('== zx_20261217_2 hotfix: 里程碑简报抽取（M-11/M-16）+ 依赖原子建单（M-17）==');
  checkBuildPins(ok);
  groupH1();
  groupH2();
  groupH3();
  groupH4();
  groupH5();
  groupH6();
  console.log(`\n[rr_zx_20261217_2_hotfix] ${pass} passed, ${fail} failed`);
  process.exit(fail === 0 ? 0 : 1);
}

void main();
