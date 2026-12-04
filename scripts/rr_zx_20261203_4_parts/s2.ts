/**
 * zx_20261203_4 S2「辨形」——形态/题意去污染。
 *
 * 断言口径：
 *   · 方案任务引用必须被剥掉；引用里的「核实/方案规划」不得把实施任务判成核验/调研；
 *   · 英文词加词边界：`auditRemark` 不是 audit，`audit` 单独仍是 audit；
 *   · 里程碑简报描述首行不再带方案标题；方案标题仍在 `planTitle` 返回值上。
 */
import type { RrHarness } from '../rr_zx_20261203_4.js';
import { classifyArchetypeDetailed, stripPlanBoilerplate } from '../../apps/worker-ant-desktop/src/main/core/task-archetype.js';
import { resolveTaskIntent } from '../../apps/worker-ant-desktop/src/main/core/task-accounting.js';
import { buildPlanMilestoneBrief, buildPlanMilestoneFallback } from '../../apps/worker-ant-desktop/src/main/core/plan-milestone-brief.js';

const PLAN_TITLE = '服务人员及机构资金流水处理核实优化方案规划';
const S0_TEXT = [
  'S0 前置缺陷修复与口径修正',
  `按方案任务「${PLAN_TITLE}」的 S0 实施。`,
  '方案文档：plans/finance-optimization-plan.md（§5 S0）',
  '',
  '| P2 | 四个提现出参补 `failReason` / `auditRemark`，须走 `backend/tools/gen-contract-api.mjs` 重新生成 |',
  '| P12 | 机构资金流水收入合计只累计 PAY 正号行，补单测 |',
].join('\n');

export function runS2(h: RrHarness): void {
  console.log('\n=== S2 辨形：形态/题意去污染 ===');

  // ── S2-a 引用剥离 ──────────────────────────────────────────────────────
  {
    const stripped = stripPlanBoilerplate(`按方案任务「${PLAN_TITLE}」的 S0 实施。`);
    h.ok(!stripped.includes('核实') && !stripped.includes('方案规划'), 'S2-a1 方案任务引用里的「核实/方案规划」被剥掉', JSON.stringify(stripped));
    h.ok(stripPlanBoilerplate('按方案任务「X」的 M2.5 落地').trim() === '', 'S2-a2 小数/字母里程碑号同样剥掉');
    h.ok(stripPlanBoilerplate('【方案单元 T12 · 批次 B4】详见 plans/a/b.md').trim() === '', 'S2-a3 旧方案样板仍可剥（不回归）');
  }

  // ── S2-b 形态与题意 ────────────────────────────────────────────────────
  {
    const d = classifyArchetypeDetailed(S0_TEXT);
    h.eq([d.archetype, d.source], ['code', 'keyword'], 'S2-b1 S0 类文本判编码实现（不再是 research）');
    const intent = resolveTaskIntent('S0 前置缺陷修复与口径修正', S0_TEXT);
    h.eq(intent, { isPlanDoc: true, isVerification: false }, 'S2-b2 题意判实施类，不再判核验类');

    const remark = classifyArchetypeDetailed('补 auditRemark 字段');
    h.ok(remark.archetype !== 'research', 'S2-b3 auditRemark 不再触发 research', remark.archetype);
    const audit = classifyArchetypeDetailed('做一次 audit');
    h.eq(audit.archetype, 'research', 'S2-b4 单独的 audit 仍触发 research');
    const reviewer = classifyArchetypeDetailed('补 reviewer 字段');
    h.ok(reviewer.archetype !== 'research', 'S2-b5 reviewer 不再触发 research', reviewer.archetype);
  }

  // ── S2-c 简报描述不携带方案标题 ────────────────────────────────────────
  {
    const brief = buildPlanMilestoneBrief({
      planTitle: PLAN_TITLE,
      milestone: 'S0',
      markdown: '### S0 前置缺陷修复与口径修正\n\n正文\n\n**S0 验收判据**\n\n- 一条判据。',
      docPath: '/repo/plans/finance-optimization-plan.md',
      relDocPath: 'plans/finance-optimization-plan.md',
    });
    h.ok(!!brief, 'S2-c1 简报构造成功');
    h.eq(brief!.planTitle, PLAN_TITLE, 'S2-c2 方案标题仍在 planTitle 返回值');
    h.ok(!brief!.description.includes(PLAN_TITLE), 'S2-c3 描述正文不再带方案标题');
    h.ok(brief!.description.includes('按所属方案任务的 S0 实施') && brief!.description.includes('plans/finance-optimization-plan.md'), 'S2-c4 描述含所属方案任务与文档路径');
    const fb = buildPlanMilestoneFallback(PLAN_TITLE, 'S9', 'plans/x.md');
    h.ok(!fb.description.includes(PLAN_TITLE) && fb.description.includes('按所属方案任务的 S9 实施'), 'S2-c5 兜底描述同样不带方案标题');
    h.eq(fb.planTitle, PLAN_TITLE, 'S2-c6 兜底仍保留 planTitle 字段');
  }
}
