/**
 * zx_20261218_2 B2 受控回归 —— 收口账与验收记录（M-13 / M-18 / M-19 / M-22）。
 *
 * 覆盖（直引真实现）：
 *   K  构建钉（`checkBuildPins`）；
 *   T1 M-13：`criteriaPathRefs` 不把反引号内 shell 命令标本（`sed -n '1,60p' apps/x.ts`）的
 *      占位路径当交付路径；真路径仍被取；既有边界样例不回归；
 *   T2 M-18/M-22 端到端：判据含真缺路径 + 标本命令 ⇒ `criteria_path_missing` 未判；
 *      无 confirm 的 finalize 被拒；带 confirm_unjudged + confirm_reason 后 completed，
 *      且 `context_json.completion_override` **保留入库**（kind=acceptance_unjudged + reason），
 *      `acceptance_check.criteria_total=0` + `declared_criteria_total=2`（不伪造 0/0 达成）；
 *      `toAcceptanceSummary` 摘要透传 `declared_criteria_total`；
 *   T3 M-18 回归：旧 completion_override 在「真 finalize（无判据）」时照旧被清（旧语义不回退）；
 *   T4 M-19：带 `scheme_ref.plan_task_id` 的里程碑实施任务 finalize_checks 不再出现
 *      「里程碑缺口/已在板上但尚无同名子任务/非 M 号里程碑缺声明」假告警；
 *      反侧：无 scheme_ref 的编排父任务仍如实报里程碑缺口（不是一刀切关闸）；
 *   T5 静态接线：两处 keptUserOverride + 守卫式 delete；acceptance-paths 的 shell 标本判据。
 *
 * 纪律：真源直 import；断言文案不含失败字形；夹具按生产初始化顺序（先 initDatabase 再插行）。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { checkBuildPins, stripKeepingLines } from './lib/rr-pins.js';
import { initDatabase } from '../apps/worker-ant-desktop/src/main/database.js';
import { buildTools } from '../apps/worker-ant-desktop/src/main/core/agent-executor.js';
import { criteriaPathRefs, stripShellSpecimenSpans } from '../apps/worker-ant-desktop/src/main/core/acceptance-paths.js';
import { toAcceptanceSummary } from '../apps/worker-ant-desktop/src/main/core/acceptance-check.js';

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
const A = 'apps/worker-ant-desktop';
const tmpdir = fs.mkdtempSync(path.join(os.tmpdir(), 'rr-zx-20261218-2-b2-'));
let dbSeq = 0;

function mkdb() {
  const db = initDatabase(path.join(tmpdir, `db-${++dbSeq}`));
  db.prepare("INSERT INTO wa_projects (id, name, working_dir) VALUES ('p','P',?)").run(tmpdir);
  return db;
}
function addTask(db: any, id: string, status: string, parent = '', ctx: Record<string, unknown> = {}, criteria = '', description = '', title = id): void {
  db.prepare("INSERT INTO wa_tasks (id, project_id, title, description, status, parent_task_id, context_json, acceptance_criteria) VALUES (?, 'p', ?, ?, ?, ?, ?, ?)")
    .run(id, title, description, status, parent, JSON.stringify(ctx), criteria);
}
function addConv(db: any, taskId: string, role: string, content: string): void {
  db.prepare("INSERT INTO wa_task_conversations (id, task_id, role, content, token_count) VALUES (?, ?, ?, ?, 0)")
    .run(`c-${taskId}-${Math.random().toString(36).slice(2)}`, taskId, role, content);
}
function addDeliverable(db: any, taskId: string, filePath: string): void {
  db.prepare("INSERT INTO wa_deliverables (id, project_id, task_id, type, name, status, file_path) VALUES (?, 'p', ?, 'doc', ?, 'completed', ?)")
    .run(`d-${taskId}-${Math.random().toString(36).slice(2)}`, taskId, path.basename(filePath), filePath);
}
function ctxOf(db: any, taskId: string): Record<string, unknown> {
  return JSON.parse((db.prepare('SELECT context_json FROM wa_tasks WHERE id = ?').get(taskId) as { context_json: string }).context_json || '{}');
}
function toolsFor(db: any, taskId: string): Record<string, { execute: (a: unknown) => Promise<string> }> {
  return buildTools({ db } as never, taskId, 'p', tmpdir) as unknown as Record<string, { execute: (a: unknown) => Promise<string> }>;
}

async function main(): Promise<void> {
  console.log('\n【K】构建钉');
  checkBuildPins(ok);

  console.log('\n【T1】M-13：判据里的 shell 命令标本路径不当作交付路径');
  {
    const specimen = "正例 `sed -n '1,60p' apps/x.ts`、`sed -n '181,260p' plans/improve/zx_20261217_5.md` 豁免";
    eq(criteriaPathRefs(specimen), [], 'T1-1 反引号内 sed 标本命令里的 apps/x.ts / plans 路径不进入判据引用');
    ok(stripShellSpecimenSpans(specimen).includes('apps/x.ts') === false, 'T1-2 stripShellSpecimenSpans 剔除了标本片段');
    eq(criteriaPathRefs('见 apps/worker-ant-desktop/renderer/src/pages/TasksPage.tsx 的实现'), ['apps/worker-ant-desktop/renderer/src/pages/TasksPage.tsx'],
      'T1-3 正文里裸写的真路径仍被取（不是一刀切）');
    eq(criteriaPathRefs('产出落 src/pages/a.vue 与 src/a.ts:12'), ['src/pages/a.vue', 'src/a.ts'],
      'T1-4 既有样例不回归（含行号归一）');
    eq(criteriaPathRefs('无结构叙述，提到 `git commit -m "x" -- src/a.ts` 不是判据路径'), [],
      'T1-5 反引号内 git 命令标本也不取路径');
    eq(criteriaPathRefs('纯路径片段 `src/foo.ts` 仍取'), ['src/foo.ts'],
      'T1-6 反引号内纯路径片段（非命令标本）仍取——只剔命令标本');
    eq(criteriaPathRefs('`grep x` 后无路径'), [], 'T1-7 反引号内 grep 标本不取');
  }

  console.log('\n【T2】M-18/M-22 端到端：confirm_unjudged 豁免持久化 + 判据条数如实记');
  {
    const db = mkdb();
    const criteria = "1）`sed -n '1,60p' apps/x.ts` 豁免\n2）见 src/ghost/ghost.ts";
    addTask(db, 't-unjudged', 'executing', '', { archetype: 'code' }, criteria, '实现 S3 相关修复', 'S4 探索配额同尺');
    addConv(db, 't-unjudged', 'assistant', '已完成实现并验证');
    const outFile = path.join(tmpdir, 'unjudged-result.md');
    fs.writeFileSync(outFile, '# result\n', 'utf-8');
    addDeliverable(db, 't-unjudged', outFile);
    const tools = toolsFor(db, 't-unjudged');
    // 第一次：不带 confirm → 被拒（要求 ask_user 或豁免）
    const r1 = JSON.parse(await tools.finalize_task!.execute({ summary: '完成', quality: 'good' })) as { error?: string; acceptance_unjudged?: boolean; reason?: string };
    ok(!!r1.error && r1.acceptance_unjudged === true, 'T2-1 未带 confirm_unjudged ⇒ finalize 被拒（acceptance_unjudged=true）', String(r1.error ?? '').slice(0, 100));
    eq((db.prepare('SELECT status FROM wa_tasks WHERE id = ?').get('t-unjudged') as { status: string }).status, 'executing', 'T2-2 被拒时状态仍 executing');
    const mid = ctxOf(db, 't-unjudged');
    const midAc = mid.acceptance_check as { reason?: string; criteria_total?: number; declared_criteria_total?: number; criteria_path_missing?: string[] };
    eq(midAc.reason, 'criteria_path_missing', 'T2-3 判据缺路径（sed 标本不误判，只剩真缺的 ghost.ts）');
    eq(midAc.criteria_path_missing, ['src/ghost/ghost.ts'], 'T2-4 缺路径只列真缺的 ghost.ts（不含标本 apps/x.ts）');
    eq(midAc.criteria_total, 0, 'T2-5 未核验载荷 criteria_total 仍为 0（不伪造 0/0 达成）');
    eq(midAc.declared_criteria_total, 2, 'T2-6 declared_criteria_total = 2（判据文本 2 条如实记）');
    eq((ctxOf(db, 't-unjudged').completion_override as unknown), undefined, 'T2-7 被拒时无 override');

    // 第二次：带 confirm_unjudged + confirm_reason → completed 且 override 保留
    const r2 = JSON.parse(await tools.finalize_task!.execute({
      summary: '完成，用户接受未判完成', quality: 'good',
      confirm_unjudged: true, confirm_reason: '判据里的 src/ghost/ghost.ts 是示例路径，用户接受未判完成',
    })) as { status?: string; error?: string };
    eq(r2.error, undefined, 'T2-8 带 confirm_unjudged+confirm_reason ⇒ finalize 成功');
    eq(r2.status, 'finalized', 'T2-9 finalize 回执 status=finalized（未被低分暂停）');
    const ctx = ctxOf(db, 't-unjudged');
    const ov = ctx.completion_override as { kind?: string; reason?: string; by?: string } | undefined;
    ok(!!ov, 'T2-10 ★completion_override 保留入库（不再被无条件清掉）', JSON.stringify(ov ?? null));
    eq(ov?.kind, 'acceptance_unjudged', 'T2-11 override.kind = acceptance_unjudged');
    eq(ov?.by, 'user', 'T2-12 override.by = user');
    ok(String(ov?.reason ?? '').includes('用户接受未判完成'), 'T2-13 override.reason 保留用户裁定理由', String(ov?.reason ?? ''));
    const ac = ctx.acceptance_check as { verified?: boolean; criteria_total?: number; declared_criteria_total?: number; reason?: string };
    eq(ac.verified, false, 'T2-14 acceptance_check.verified=false（未核验不冒充通过）');
    eq(ac.criteria_total, 0, 'T2-15 acceptance_check.criteria_total=0');
    eq(ac.declared_criteria_total, 2, 'T2-16 acceptance_check.declared_criteria_total=2');
    const summary = toAcceptanceSummary(ac as never) as { declared_criteria_total?: number; criteria_total?: number; reason?: string } | undefined;
    eq(summary?.declared_criteria_total, 2, 'T2-17 toAcceptanceSummary 透传 declared_criteria_total=2');
    eq(summary?.criteria_total, 0, 'T2-18 toAcceptanceSummary criteria_total 仍 0');
    const checks = (ctx.finalize_checks as unknown[] | undefined) ?? [];
    ok(checks.some((c) => String(c).includes('[覆盖完成]')), 'T2-19 finalize_checks 仍保留 [覆盖完成] 行');
  }

  console.log('\n【T3】M-18 回归：真 finalize（无判据）仍清掉旧的 completion_override');
  {
    const db = mkdb();
    addTask(db, 't-clear', 'executing', '', {
      completion_override: { by: 'old', reason: '旧覆盖', at: 'x', previous_acceptance: { passed_total: 0, criteria_total: 1 } },
    });
    addConv(db, 't-clear', 'assistant', '真收口');
    const tools = toolsFor(db, 't-clear');
    await tools.finalize_task!.execute({ summary: '真收口', quality: 'good' });
    eq(ctxOf(db, 't-clear').completion_override, undefined, 'T3-1 无判据的真 finalize 照旧清掉旧 completion_override（旧语义不回退）');
  }

  console.log('\n【T4】M-19：里程碑实施任务不报假缺口告警；无 scheme_ref 的父任务仍如实报');
  {
    const db = mkdb();
    // 方案父任务 + 板行
    addTask(db, 'plan1', 'completed', '', {}, '', '规划方案', '20261218 规划');
    for (const m of ['S1', 'S2', 'S3', 'S4', 'S5']) {
      db.prepare("INSERT INTO wa_plan_milestones (id, project_id, plan_task_id, milestone, status, updated_at) VALUES (?, 'p', 'plan1', ?, 'done', datetime('now'))")
        .run(`m-${m}`, m);
    }
    const docPath = path.join(tmpdir, 'plans', 'improve', 'zx_20991231_1.md');
    fs.mkdirSync(path.dirname(docPath), { recursive: true });
    fs.writeFileSync(docPath, '# 方案\n\n> 里程碑编号：S1–S5\n\n## 4. S1 甲\n## 5. S2 乙\n## 6. S3 丙\n', 'utf-8');
    // 里程碑实施任务（模拟 S3/S4 收口：描述抄了方案 §依赖文本 + scheme_ref 指向方案）
    addTask(db, 't-impl', 'executing', 'plan1',
      { archetype: 'code', scheme_ref: { plan_task_id: 'plan1' } }, '',
      '按所属方案任务的 S3 实施。依赖：S1, S2, S3, S4；方案文档：plans/improve/zx_20991231_1.md', 'S3 估算-预算-步数同尺');
    addConv(db, 't-impl', 'assistant', '已完成 S3');
    addDeliverable(db, 't-impl', docPath);
    const tools = toolsFor(db, 't-impl');
    const out = JSON.parse(await tools.finalize_task!.execute({ summary: '完成 S3', quality: 'good' })) as { checks?: string[]; error?: string };
    const checks = out.checks ?? [];
    ok(!out.error, 'T4-1 实施任务 finalize 成功', String(out.error ?? '').slice(0, 120));
    ok(!checks.some((c) => c.includes('里程碑缺口核查')), 'T4-2 ★实施任务不再报「含 Sx 但尚无对应子任务」假缺口', checks.filter((c) => c.includes('里程碑')).join(' | ').slice(0, 150));
    ok(!checks.some((c) => c.includes('已在板上但尚无同名子任务')), 'T4-3 ★实施任务不再报「已在板上但尚无同名子任务」假告警');
    ok(!checks.some((c) => c.includes('非 M 号里程碑')), 'T4-4 ★实施任务不再报「非 M 号里程碑缺声明行」假告警');

    // 反侧：无 scheme_ref 的编排父任务（描述声明 M1/M2、无子任务）仍如实报缺口
    addTask(db, 't-parent', 'executing', '', { archetype: 'code' }, '', '编排 M1、M2 两个里程碑并交付', '编排任务');
    addConv(db, 't-parent', 'assistant', '完成编排');
    const tools2 = toolsFor(db, 't-parent');
    const out2 = JSON.parse(await tools2.finalize_task!.execute({ summary: '完成编排', quality: 'good' })) as { checks?: string[] };
    const checks2 = out2.checks ?? [];
    ok(checks2.some((c) => c.includes('里程碑缺口核查')), 'T4-5 ★反侧：无 scheme_ref 的编排父任务仍如实报里程碑缺口（不是一刀切关闸）', checks2.join(' | ').slice(0, 150));
  }

  console.log('\n【T5】静态接线（守卫与判据只在真源一处）');
  {
    const cf = stripKeepingLines(fs.readFileSync(path.join(root, A, 'src/main/core/tools/control-finalize.ts'), 'utf8')).join('\n');
    eq((cf.match(/keptUserOverride = true;/g) ?? []).length, 2, 'T5-1 两处用户豁免分支都置 keptUserOverride=true');
    ok(/if \(!keptUserOverride\) delete \(ctxJson as Record<string, unknown>\)\.completion_override;/.test(cf),
      'T5-2 ★delete completion_override 带条件（用户豁免不被清）');
    ok(/isMilestoneImplTask/.test(cf) && /if \(missing\.length > 0 && !isMilestoneImplTask\)/.test(cf),
      'T5-3 里程碑缺口核查按实施任务门控');
    ok(/isMilestoneImplCtx/.test(cf) && /uncovered\.length > 0 && !isMilestoneImplCtx/.test(cf) && /emptyNotice && !isMilestoneImplCtx/.test(cf),
      'T5-4 板缺口告警与空方案提示按实施任务门控');
    const ap = stripKeepingLines(fs.readFileSync(path.join(root, A, 'src/main/core/acceptance-paths.ts'), 'utf8')).join('\n');
    ok(/export function stripShellSpecimenSpans/.test(ap) && /SHELL_SPECIMEN_HEADS/.test(ap) && /stripShellSpecimenSpans\(rawLine\)/.test(ap),
      'T5-5 判据路径引用先过 shell 命令标本剔除');
    const ac = stripKeepingLines(fs.readFileSync(path.join(root, A, 'src/main/core/acceptance-check.ts'), 'utf8')).join('\n');
    ok(/declared_criteria_total\?: number;/.test(ac) && /declaredTotal > 0 \? \{ declared_criteria_total: declaredTotal \}/.test(ac),
      'T5-6 未核验载荷保留 declared_criteria_total 新字段');
  }

  console.log(`\n[rr_zx_20261218_2_b2] ${pass} passed, ${fail} failed`);
  if (fail > 0) process.exit(1);
}

void main().catch((e) => {
  console.error('rr 自身异常', e);
  process.exit(1);
});
