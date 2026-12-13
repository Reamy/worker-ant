import fs from 'node:fs';
import path from 'node:path';
import type { RrHarness } from '../rr_zx_20261206_1.js';
import { stripKeepingLines } from '../lib/rr-pins.js';
// 直引生产实现：被删/改名即编译期失败（承本仓“直引真源”纪律）。
import { planBatchTargets, compareMilestone, milestoneSortKey } from '../../apps/worker-ant-desktop/renderer/src/lib/milestone-batch.js';
import { extractMilestoneBrief, buildPlanMilestoneBrief } from '../../apps/worker-ant-desktop/src/main/core/plan-milestone-brief.js';
import { implBriefRefusal } from '../../apps/worker-ant-desktop/renderer/src/lib/milestone-brief-guard.js';

/** S18「开始实施」批量建单：目标集合 / 自然序 / 判据抽取兼容 / 接线。 */
export function runS18(h: RrHarness): void {
  console.log('\n=== S18 开始实施：批量建单 ===');

  // ── 1. 目标集合：只选 pending + 无落地；自然序（S2 < S10） ──────────────────
  const rows = [
    { milestone: 'S2', status: 'pending' },
    { milestone: 'S10', status: 'pending' },
    { milestone: 'S3', status: 'done' },
    { milestone: 'S4', status: 'doing' },
    { milestone: 'S5', status: 'pending', implemented_by_task_id: 't-5' },
    { milestone: 'S1', status: 'pending' },
    { milestone: 'S11', status: 'pending' },
  ];
  h.eq(planBatchTargets(rows), ['S1', 'S2', 'S10', 'S11'], '只选 pending 无落地，且按自然序');
  h.eq(planBatchTargets([]), [], '空板 → 空目标');
  h.eq(planBatchTargets([{ milestone: 'S1', status: 'done' }]), [], '全 done → 空目标');
  h.ok(compareMilestone('S2', 'S10') < 0, 'S2 排在 S10 之前（自然序）');
  h.ok(compareMilestone('S3.2', 'S3.10') < 0, '小数号按数值比较');
  h.eq(milestoneSortKey('S10'), { prefix: 'S', num: 10, sub: 0, raw: 'S10' }, '排序键解析');
  h.eq(milestoneSortKey('不是号'), null, '非里程碑号 → null');

  // ── 2. 判据抽取兼容：`**判据**` + 有序列表（恢复稿 S10/S17） ────────────────
  const planPath = path.join(h.root, 'plans/improve/zx_20261206_1.md');
  const planText = fs.readFileSync(planPath, 'utf-8');
  const s10 = extractMilestoneBrief(planText, 'S10');
  h.ok(!!s10, 'S10 能抽到章节');
  h.ok((s10?.acceptance ?? '').includes('test -f'), 'S10 验收含 test -f（**判据** + 有序列表被识别）', s10?.acceptance);
  h.ok((s10?.acceptance ?? '').includes('pnpm typecheck'), 'S10 验收含 pnpm typecheck');
  h.ok((s10?.title ?? '').includes('三问契约'), 'S10 标题取 heading');
  const s17 = extractMilestoneBrief(planText, 'S17');
  h.ok((s17?.acceptance ?? '').includes('基线表'), 'S17 验收含基线表判据', s17?.acceptance);
  const brief = buildPlanMilestoneBrief({
    planTitle: '测试方案', milestone: 'S10', markdown: planText, docPath: planPath,
  });
  h.ok(!!brief, 'buildPlanMilestoneBrief 命中 S10');
  h.ok((brief?.description ?? '').includes('按所属方案任务的 S10 实施。'), '实施简报首行点名里程碑');
  h.ok((brief?.acceptance ?? '').trim().length > 0, '实施简报带验收判据（一键建单不会空判据）');

  // ── 3. 空判据拒绝判据仍是一条 ──────────────────────────────────────────────
  h.ok(implBriefRefusal('').length > 0, '空判据被拒');
  h.ok(implBriefRefusal('- 跑通 foo').length === 0, '有判据放行');

  // ── 4. 接线：按钮与批量入口在册（先剥注释，按语句形状） ─────────────────────
  const compPath = path.join(h.root, h.A, 'renderer/src/components/task/TaskMilestones.tsx');
  const hookPath = path.join(h.root, h.A, 'renderer/src/hooks/useMilestoneBoard.ts');
  const compCode = stripKeepingLines(fs.readFileSync(compPath, 'utf-8')).join('\n');
  const hookCode = stripKeepingLines(fs.readFileSync(hookPath, 'utf-8')).join('\n');
  h.ok(compCode.includes('开始实施'), '里程碑卡有「开始实施」按钮');
  h.ok(compCode.includes('startAllImplTasks'), '按钮接到批量入口');
  h.ok(hookCode.includes('planBatchTargets'), '批量入口用唯一目标集合判据');
  h.ok(hookCode.includes('confirmDialog'), '批量前有确认框');
  h.ok(/createOneImplTask/.test(hookCode), '单条与批量共用 createOneImplTask');
  h.ok(/for\s*\([^)]*targets/.test(hookCode), '批量串行按 targets 顺序处理');

  // ── 5. 抽取器兼容只限章节（源码形状） ─────────────────────────────────────
  const briefSrc = stripKeepingLines(fs.readFileSync(path.join(h.root, h.A, 'src/main/core/plan-milestone-brief.ts'), 'utf-8')).join('\n');
  // zx_20261207_5 S2：标签集合由单一常量承载（并集扩到 验收标准/完成判据 等）——
  //   钉「常量里含 判据 与 验收判据」而不是钉某处内联字面量（更强的唯一真源）。
  // zx_20261209_2 F6：标签拆成 CN/EN 两常量、由 ACCEPT_LABELS 模板并集驱动——按新形状钉更强：
  //   CN 集仍须含 验收判据/判据，且并集必须真的由两常量拼成（防拆开后漏接一路）。
  const cnLabels = /const ACCEPT_LABELS_CN = '([^']+)'/.exec(briefSrc)?.[1] ?? '';
  const enLabels = /const ACCEPT_LABELS_EN = '([^']+)'/.exec(briefSrc)?.[1] ?? '';
  const unionWired = /const ACCEPT_LABELS = `\$\{ACCEPT_LABELS_CN\}\|\$\{ACCEPT_LABELS_EN\}`/.test(briefSrc);
  const alts = cnLabels.split('|');
  h.ok(unionWired && alts.includes('验收判据') && alts.includes('判据'), '抽取器接受 **判据** 作为验收标记（CN 常量 + 并集真源）', `${cnLabels} / ${enLabels}`);
  h.ok(/\\d\{1,2\}\[\.\)、\]/.test(briefSrc), '抽取器接受有序列表条目');
  h.ok(/[①②③]/.test(briefSrc), '抽取器接受圆圈号列举');
}
