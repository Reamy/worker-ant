import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { RrHarness } from '../rr_zx_20261206_1.js';
import { stripKeepingLines } from '../lib/rr-pins.js';
// 直引生产实现：被删/改名即编译期失败。
import { collectMilestones } from '../../apps/worker-ant-desktop/src/main/core/task-accounting.js';
import { lintPlanDoc } from '../../apps/worker-ant-desktop/src/main/core/plan-doc-lint.js';
import { backfillPlanMilestones } from '../../apps/worker-ant-desktop/src/main/core/plan-milestone-backfill.js';

/** S19 收口三闸：声明行闸 / 自动登板 / 号段推断收窄。 */
export function runS19(h: RrHarness): void {
  console.log('\n=== S19 方案任务收口三闸 ===');

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'rr-zx-20261206-1-s19-'));
  try {
    // ── 1. 号段推断收窄：无声明时只认标题/表行，不把正文引用收进来 ──────────────
    const planPath = path.join(h.root, 'plans/improve/zx_20261206_1.md');
    const planText = fs.readFileSync(planPath, 'utf-8');
    const noDecl = planText.split(/\r?\n/).filter((line) => !line.includes('里程碑编号')).join('\n');
    const found = collectMilestones(noDecl);
    h.ok(found.has('S10') && found.has('S20'), '无声明时按标题行收号（S10/S20）');
    h.ok(!found.has('S1') && !found.has('S9'), '正文「接既有 S1–S9」不再收成里程碑');
    h.eq([...found].filter((x) => /^S\d+$/.test(x)).length, 11, '恢复稿恰 11 枚 S10–S20');

    const structural = '# x\n\n### S1 一\n\n### S3 三\n\n正文引用 S2 与 S9。\n';
    h.eq([...collectMilestones(structural)].sort(), ['S1', 'S3'], '标题行 S1/S3 收；正文 S2/S9 不收');

    const declared = '> 里程碑编号：S1–S3\n\n### S1 一\n\n### S3 三\n\n正文引用 S9。\n';
    h.eq([...collectMilestones(declared)].sort(), ['S1', 'S3'], '有声明时按区间过滤 S9');

    // ── 2. 声明行 lint：有号无声明 ⇒ 报；有声明 ⇒ 不报 ─────────────────────────
    const lintNo = lintPlanDoc('### S10 一\n\n- 做\n');
    h.ok(lintNo.some((i) => i.code === 'milestone_declaration'), '无声明 ⇒ milestone_declaration');
    const lintYes = lintPlanDoc('> 里程碑编号：S10–S12\n\n### S10 一\n\n- 做\n');
    h.ok(!lintYes.some((i) => i.code === 'milestone_declaration'), '有声明 ⇒ 不报 milestone_declaration');

    // ── 3. 自动登板：与 GUI 同一实现；登记 + 对账清理 ─────────────────────────
    const docPath = path.join(tmp, 'plan.md');
    fs.writeFileSync(docPath, '# 方案\n\n> 里程碑编号：S10–S12\n\n### S10 一\n\n### S11 二\n\n### S12 三\n', 'utf-8');
    const db = h.mkdb();
    db.prepare("INSERT INTO wa_tasks (id, project_id, title, description, status) VALUES (?, 'p', '方案任务', 'plans/improve 方案', 'running')").run('plan-1');
    db.prepare("INSERT INTO wa_deliverables (id, project_id, task_id, type, name, file_path, status) VALUES ('d1','p','plan-1','doc','方案',?,'draft')").run(docPath);
    const bf = backfillPlanMilestones(db as unknown as Parameters<typeof backfillPlanMilestones>[0], 'plan-1');
    h.ok(!!bf, '方案任务存在 ⇒ 回填返回结果');
    h.eq(bf?.registered, ['S10', 'S11', 'S12'], '登记 S10–S12');
    const rows = db.prepare('SELECT milestone, status FROM wa_plan_milestones WHERE plan_task_id = ? ORDER BY milestone').all('plan-1') as Array<{ milestone: string; status: string }>;
    h.eq(rows.map((r) => r.milestone), ['S10', 'S11', 'S12'], '板上恰三行');
    h.eq(rows.map((r) => r.status), ['pending', 'pending', 'pending'], '新登板为 pending');

    db.prepare("INSERT INTO wa_plan_milestones (id, project_id, plan_task_id, milestone, status) VALUES ('fake','p','plan-1','S99','pending')").run();
    const bf2 = backfillPlanMilestones(db as unknown as Parameters<typeof backfillPlanMilestones>[0], 'plan-1');
    h.eq(bf2?.pruned, ['S99'], '重扫清理未声明的 pending S99');
    const left = db.prepare("SELECT milestone FROM wa_plan_milestones WHERE plan_task_id = 'plan-1' ORDER BY milestone").all() as Array<{ milestone: string }>;
    h.eq(left.map((r) => r.milestone), ['S10', 'S11', 'S12'], '假号已删，真号保留');

    h.eq(backfillPlanMilestones(db as unknown as Parameters<typeof backfillPlanMilestones>[0], 'missing'), null, '任务不存在 ⇒ null（不伪造空成功）');

    // ── 4. 收口接线：声明行闸 + 自动登板在 finalize 一处 ───────────────────────
    const finSrc = stripKeepingLines(fs.readFileSync(path.join(h.root, h.A, 'src/main/core/tools/control-finalize.ts'), 'utf-8')).join('\n');
    h.ok(finSrc.includes("code === 'milestone_declaration'"), '收口读取 declaration 问题');
    h.ok(finSrc.includes('milestone_declaration_missing'), '收口拒绝回执带 milestone_declaration_missing');
    // zx_20261218_12 S7（M-04）改钉（更强）：gate + 回填收进唯一实现 `autoBoardPlanMilestones`（两条收口路都只调它）；
    //   账行文案（`方案里程碑已登板`）同源在 plan-milestone-backfill 的该函数里，finalize 只 push 返回的 infoLine。
    const backfillSrc = stripKeepingLines(fs.readFileSync(path.join(h.root, h.A, 'src/main/core/plan-milestone-backfill.ts'), 'utf-8')).join('\n');
    h.ok(finSrc.includes('autoBoardPlanMilestones('), '收口调用自动登板唯一实现（S7 改钉：autoBoardPlanMilestones）');
    h.ok(finSrc.includes('autoBoard.infoLine') && backfillSrc.includes('方案里程碑已登板'), '收口账上有登板回执（S7 改钉：同源 autoBoardPlanMilestones.infoLine）');
    h.ok(backfillSrc.includes('resolvePlanDocRows'), '回填取文档走唯一口');
    h.ok(backfillSrc.includes('pruneUndeclaredPendingMilestones'), '回填对账走唯一口');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}
