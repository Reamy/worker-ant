/**
 * zx_20261205_3「真·停·见」受控回归。
 *
 * 覆盖：
 *  A 账/闸：策略闸取与 band 同源的门值（迁移宽限）、预算收尾判据、恢复预算判据、人工收口真实步数/token。
 *  B 见：里程碑事件订阅/同步重载、族同步名实判据、milestoneSet 保留绑定。
 *  C 省：压缩账 skip 原因、折叠账 partial 桶。
 *  D 度：plan_profile 配额取 max、用户附言恢复补探索、父题面确认门、估算低置信标注。
 *
 * 判据读去注释后的代码；断言文案不含失败字形（全量 rr 汇总器按字形计数）。
 */
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { checkBuildPins, stripKeepingLines } from './lib/rr-pins.js';
import { readSettingsSource } from './lib/settings-src.js';

import { installTaskDetailSourceRedirect } from './lib/task-detail-src.js';
installTaskDetailSourceRedirect();

let pass = 0;
let fail = 0;
function ok(cond: boolean, label: string, detail?: string): void {
  if (cond) {
    pass++;
    console.log(`  ok ${label}`);
  } else {
    fail++;
    console.error(`  FAIL ${label}${detail ? ` — ${detail}` : ''}`);
  }
}

const root = path.join(__dirname, '..');
const readCode = (p: string): string =>
  stripKeepingLines(fs.readFileSync(path.join(root, p), 'utf-8')).join('\n');
const eq = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);
const eqOk = (a: unknown, b: unknown, label: string): void =>
  ok(eq(a, b), label, `actual=${JSON.stringify(a)} expected=${JSON.stringify(b)}`);

async function main(): Promise<void> {
  console.log('\n【A1】策略闸与 band 同一把尺');
  {
    const { selectBudgetGateMetrics, shouldWarnBudgetMigration } = await import(
      '../apps/worker-ant-desktop/src/main/core/budget-gate.js'
    );
    eqOk(
      selectBudgetGateMetrics({ totalTokens: 3_064_883, totalCost: 6.37, legacyTokens: 134_940, legacyCost: 0.403, tokenGateOnReal: false }),
      { taskTokens: 134_940, taskCost: 0.403 },
      'A1-1 tokenGateOnReal=false ⇒ 策略闸取 legacy 值（S1 样本不再被 3M 真值误停）',
    );
    eqOk(
      selectBudgetGateMetrics({ totalTokens: 3_064_883, totalCost: 6.37, legacyTokens: 134_940, legacyCost: 0.403, tokenGateOnReal: true }),
      { taskTokens: 3_064_883, taskCost: 6.37 },
      'A1-2 tokenGateOnReal=true ⇒ 策略闸取真值',
    );
    ok(
      shouldWarnBudgetMigration({ tokenGateOnReal: false, realTriggered: true, gateTriggered: false }) === true,
      'A1-3 真值已超而门值未超 ⇒ 写迁移告警',
    );
    ok(
      shouldWarnBudgetMigration({ tokenGateOnReal: true, realTriggered: true, gateTriggered: true }) === false,
      'A1-4 已切真值 ⇒ 不再写迁移告警',
    );
    const step = readCode('apps/worker-ant-desktop/src/main/core/exec-step.ts');
    ok(/selectBudgetGateMetrics\(/.test(step), 'A1-5 exec-step 接线 selectBudgetGateMetrics（一处真源）');
    ok(!/const budget = evaluateBudgetPolicies\(\s*\{\s*taskTokens:\s*d\.totalTokensUsed/.test(step),
      'A1-6 策略门值不再直接取 totalTokensUsed（迁移告警另走 real 评估）');
    // zx_20261205_3 A1 补：S2 样本真实费用 2.4988 / 上限 2（125%）但旧口径 10.4%，必须写费用迁移告警。
    const { shouldWarnCostMigration } = await import('../apps/worker-ant-desktop/src/main/core/budget-gate.js');
    ok(shouldWarnCostMigration({ tokenGateOnReal: false, costGateActive: true, costUsed: 2.498756, maxCost: 2 }) === true,
      'A1-7 真实费用超预算 + 旧口径 ⇒ 写费用迁移告警（S2 样本）');
    ok(shouldWarnCostMigration({ tokenGateOnReal: true, costGateActive: true, costUsed: 2.498756, maxCost: 2 }) === false,
      'A1-8 已切真值 ⇒ 不再写迁移告警');
    ok(shouldWarnCostMigration({ tokenGateOnReal: false, costGateActive: true, costUsed: 1.2, maxCost: 2 }) === false,
      'A1-9 未超费用上限 ⇒ 不写');
    ok(/\[预算迁移·费用\]/.test(step), 'A1-10 exec-step 接线费用迁移告警');
  }

  console.log('\n【A3】预算触发时的 finalize-only 收尾判据');
  {
    const { shouldGraceFinalize } = await import('../apps/worker-ant-desktop/src/main/core/budget-grace.js');
    ok(shouldGraceFinalize({ enabled: true, graceUsed: false, hasOutputs: true }) === true,
      'A3-1 开关开 + 未用宽限 + 有产出 ⇒ 给一步收尾');
    ok(shouldGraceFinalize({ enabled: true, graceUsed: true, hasOutputs: true }) === false,
      'A3-2 宽限已用 ⇒ 不再给第二步');
    ok(shouldGraceFinalize({ enabled: true, graceUsed: false, hasOutputs: false }) === false,
      'A3-3 无产出 ⇒ 直接暂停（不空转）');
    ok(shouldGraceFinalize({ enabled: false, graceUsed: false, hasOutputs: true }) === false,
      'A3-4 开关关 ⇒ 回旧行为');
    const step = readCode('apps/worker-ant-desktop/src/main/core/exec-step.ts');
    ok(/shouldGraceFinalize\(/.test(step), 'A3-5 exec-step 接线 shouldGraceFinalize');
  }

  console.log('\n【A2】策略暂停恢复判据');
  {
    const { policyResumeView } = await import('../apps/worker-ant-desktop/renderer/src/lib/policy-resume.js');
    ok(policyResumeView(3_064_883, 3_000_000)?.blocked === true,
      'A2-1 已用 3.06M / 上限 3M ⇒ blocked');
    ok(policyResumeView(2_900_000, 3_000_000) === null,
      'A2-2 未到上限 ⇒ 不拦');
    ok(policyResumeView(3_064_883, 3_000_000)!.suggestedLimit > 3_064_883,
      'A2-3 建议上限必须高于已用值（不推人二次暂停）');
    ok(policyResumeView(undefined, 3_000_000) === null,
      'A2-4 读不到已用值 ⇒ 不拦（fail-open）');
    const page = readCode('apps/worker-ant-desktop/renderer/src/pages/TaskDetailPage.tsx');
    ok(/policyResumeView\(/.test(page), 'A2-5 任务详情接线 policyResumeView');
  }

  console.log('\n【A4】人工收口读真实步数/token');
  {
    const ipc = readCode('apps/worker-ant-desktop/src/main/ipc/project.ipc.ts');
    ok(!/assessCompletionQuality\(db,\s*id,\s*0,\s*0,\s*0,\s*0/.test(ipc),
      'A4-1 人工收口不再传 0/0/0/0');
    ok(/assessCompletionQuality\(db,\s*id,\s*realSteps/.test(ipc) || /realSteps/.test(ipc),
      'A4-2 人工收口接线真实步数');
    ok(/realTokens/.test(ipc), 'A4-3 人工收口接线真实 token');
  }

  console.log('\n【B2】族同步里程碑名实判据');
  {
    const { familyMilestoneSyncVerdict, familyMilestoneSyncPlan } = await import(
      '../apps/worker-ant-desktop/renderer/src/lib/family-milestone-sync.js'
    );
    eqOk(familyMilestoneSyncVerdict({ id: 'a', status: 'completed', goalEvidence: 'acceptance_passed' }), 'direct',
      'B2-1 有验收凭据 ⇒ direct');
    eqOk(familyMilestoneSyncVerdict({ id: 'a', status: 'completed', goalEvidence: 'acceptance_passed_with_waivers' }), 'direct',
      'B2-2 豁免后满足 ⇒ direct');
    eqOk(familyMilestoneSyncVerdict({ id: 'a', status: 'completed', goalEvidence: 'none', score: 80 }), 'needs_confirm',
      'B2-3 无验收账（S1 样本）⇒ needs_confirm，不得直接叫「通过」');
    eqOk(familyMilestoneSyncVerdict({ id: 'a', status: 'completed', goalEvidence: 'acceptance_failed' }), 'skip',
      'B2-4 验收失败 ⇒ skip');
    eqOk(familyMilestoneSyncVerdict({ id: 'a', status: 'paused', goalEvidence: 'acceptance_passed' }), 'skip',
      'B2-5 未完成 ⇒ skip');
    const plan = familyMilestoneSyncPlan([
      { id: 'a', status: 'completed', goalEvidence: 'acceptance_passed' },
      { id: 'b', status: 'completed', goalEvidence: 'none', score: 80 },
      { id: 'c', status: 'paused' },
    ]);
    eqOk({ direct: plan.direct.length, needsConfirm: plan.needsConfirm.length, skip: plan.skip.length }, { direct: 1, needsConfirm: 1, skip: 1 },
      'B2-6 三态分组正确');
    const card = readCode('apps/worker-ant-desktop/renderer/src/components/task/TaskChildrenCard.tsx');
    ok(/familyMilestoneSyncPlan\(/.test(card), 'B2-7 子任务卡接线名实判据');
    const page = readCode('apps/worker-ant-desktop/renderer/src/pages/TaskDetailPage.tsx');
    ok(/runFamilyMilestoneSync\(/.test(page), 'B2-8 任务详情接线族同步执行体');
    const lib = readCode('apps/worker-ant-desktop/renderer/src/lib/family-milestone-sync.ts');
    ok(/familyMilestoneSyncVerdict\(/.test(lib), 'B2-9 执行体里使用名实判据');
  }

  console.log('\n【B3】milestoneSet 保留绑定 + 零变更报错');
  {
    const { setMilestoneStatus } = await import('../apps/worker-ant-desktop/src/main/core/milestone-set.js');
    const db = new DatabaseSync(':memory:');
    db.exec("CREATE TABLE wa_plan_milestones (plan_task_id TEXT, milestone TEXT, status TEXT, implemented_by_task_id TEXT, updated_at TEXT)");
    db.exec("INSERT INTO wa_plan_milestones VALUES ('p','S1','doing','t1',datetime('now'))");
    eqOk(setMilestoneStatus(db as never, { planTaskId: 'p', milestone: 'S1', status: 'done' }), { ok: true, changes: 1 },
      'B3-1 置状态成功');
    const row = db.prepare('SELECT status, implemented_by_task_id FROM wa_plan_milestones').get() as { status: string; implemented_by_task_id: string | null };
    eqOk({ status: row.status, impl: row.implemented_by_task_id }, { status: 'done', impl: 't1' },
      'B3-2 未传 implementedByTaskId ⇒ 落地任务保留（不再被清空）');
    eqOk(setMilestoneStatus(db as never, { planTaskId: 'p', milestone: 'S9', status: 'done' }), { ok: false, changes: 0, error: 'not_found' },
      'B3-3 行不存在 ⇒ not_found（不再假成功）');
    eqOk(setMilestoneStatus(db as never, { planTaskId: 'p', milestone: 'S1', status: 'done', implementedByTaskId: 't2' }), { ok: true, changes: 1 },
      'B3-4 显式传 implementedByTaskId ⇒ 更新绑定');
    const row2 = db.prepare('SELECT implemented_by_task_id FROM wa_plan_milestones').get() as { implemented_by_task_id: string | null };
    eqOk(row2.implemented_by_task_id, 't2', 'B3-5 绑定已更新为 t2');
    db.close();
    const admin = readCode('apps/worker-ant-desktop/src/main/ipc/admin.ipc.ts');
    ok(/setMilestoneStatus\(/.test(admin), 'B3-6 admin.ipc 接线唯一写实现');
  }

  console.log('\n【B1】里程碑事件订阅 / 同步重载 / 刷新按钮');
  {
    const board = readCode('apps/worker-ant-desktop/renderer/src/hooks/useMilestoneBoard.ts');
    ok(/project\.milestone_changed/.test(board), 'B1-1 里程碑板订阅 project.milestone_changed');
    ok(/reloadPlanMilestones/.test(board), 'B1-2 里程碑板暴露 reloadPlanMilestones');
    const page = readCode('apps/worker-ant-desktop/renderer/src/pages/TaskDetailPage.tsx');
    const lib = readCode('apps/worker-ant-desktop/renderer/src/lib/family-milestone-sync.ts');
    ok(/syncFamilyMilestones[\s\S]{0,900}reloadPlanMilestones/.test(page), 'B1-3 族同步把重载接到里程碑板');
    ok(/deps\.reload\(\)/.test(lib), 'B1-3b 执行体写后调用 reload');
    ok(/aria-label="刷新"[\s\S]{0,220}reloadPlanMilestones/.test(page), 'B1-4 右上角刷新按钮也重载里程碑板');
    ok(/已同步 \$\{synced\.length\} 枚里程碑/.test(lib), 'B1-5 同步成功有可见回执（lib 生成，页面 onMessage 上屏）');
  }

  console.log('\n【C1】压缩账说清「为什么没跑」');
  {
    const { skippedCompressStats } = await import('../apps/worker-ant-desktop/src/main/core/context-compress-wire.js');
    const { sanitizeContextCompressStats, contextCompressSummary } = await import('../apps/worker-ant-desktop/src/main/core/context-compress-view.js');
    eqOk(skippedCompressStats('on', 'summary_only', true), {
      mode: 'on', messages: 0, attempted: 0, compressed: 0, applied: 0, rawChars: 0, foldedChars: 0,
      skippedReason: 'summary_only', summaryOnly: true,
    }, 'C1-1 summaryOnly 账形状');
    const empty = skippedCompressStats('on', 'empty_history');
    const sanitized = sanitizeContextCompressStats(empty);
    eqOk(sanitized?.skippedReason, 'empty_history', 'C1-2 读侧保留 skippedReason');
    ok(/首跑没有历史/.test(contextCompressSummary(empty).text), 'C1-3 首跑文案说清不会生效');
    ok(/摘要接管/.test(contextCompressSummary(skippedCompressStats('on', 'summary_only', true)).text), 'C1-4 摘要接管文案');
    const execCtx = readCode('apps/worker-ant-desktop/src/main/core/exec-context.ts');
    ok(/skippedCompressStats\(cm, 'summary_only', true\)/.test(execCtx), 'C1-5 摘要分支写账');
    const settings = stripKeepingLines(readSettingsSource(root)).join('\n');
    ok(/只作用于续跑的历史回放/.test(settings), 'C1-6 设置页文案说清作用域');
  }

  console.log('\n【C2】折叠账覆盖暂停/失败 + partial 桶');
  {
    const { toolFoldImpact } = await import('../apps/worker-ant-desktop/src/main/core/tool-fold-impact.js');
    const db = new DatabaseSync(':memory:');
    db.exec('CREATE TABLE wa_tasks (id TEXT, status TEXT, context_json TEXT)');
    const tf = (mode: string, raw: number, folded: number) => JSON.stringify({ execution_metrics: { tool_fold: { mode, calls: 2, foldedCalls: 1, rawChars: raw, foldedChars: folded, storeEntries: 0, storeBytes: 0, evicted: 0 } } });
    db.exec(`INSERT INTO wa_tasks VALUES ('a','completed','${tf('on', 1000, 400)}')`);
    db.exec(`INSERT INTO wa_tasks VALUES ('b','paused','${tf('on', 2000, 800)}')`);
    const impact = toolFoldImpact(db as never);
    eqOk({ on: impact.on.tasks, partial: impact.partial.tasks, partialOn: impact.partial.on }, { on: 1, partial: 1, partialOn: 1 },
      'C2-1 completed 进 on 桶，paused 进 partial 桶');
    ok(impact.on.rawChars === 1000 && impact.on.foldedChars === 400, 'C2-2 省比只算 completed 样本');
    db.close();
    const ex = readCode('apps/worker-ant-desktop/src/main/core/agent-executor.ts');
    ok(/curStatus === 'paused'[\s\S]{0,900}toolFold: toolFoldStatsOf\(tools\)/.test(ex), 'C2-3 暂停分支写折叠账');
    const ops = readCode('apps/worker-ant-desktop/renderer/src/pages/OpsPage.tsx');
    ok(/partial/.test(ops), 'C2-4 运维页显示 partial');
  }

  console.log('\n【D1】plan_profile 配额只抬高、不压低');
  {
    const { deriveShellExploreQuota } = await import('../apps/worker-ant-desktop/src/main/core/tool-registry.js');
    // zx_20261218_12 S7（M-03）改钉（更强）：plan_profile 硬线 36 → 48（60 步起 ratio=0.8 首次生效）。
    //   仍守「只抬高、不压低」：取自有（code/75 ⇒ 38）与规划子档（75 ⇒ 48）的较大值 48。
    eqOk(deriveShellExploreQuota(75, 'code', 'plan_profile').hard, 48,
      'D1-1 S1 样本（code/75）⇒ 取两者较大 48（plan_profile 48 > 自有 38；S7/M-03 改钉）');
    eqOk(deriveShellExploreQuota(75, 'code', 'plan_profile', 12).hard, 60,
      'D1-2 自有 48 + 附言补额 12 ⇒ 60');
    eqOk(deriveShellExploreQuota(45, 'research', 'plan_profile').hard, 36,
      'D1-3 research 子任务在 45 步仍按 36（未被改窄）');
    eqOk(deriveShellExploreQuota(75, 'plan_profile').hard, 48,
      'D1-4 规划任务自身按 48（S7/M-03 改钉：不是 36）');
    eqOk(deriveShellExploreQuota(40, 'plan_profile').hard, 32,
      'D1-5 40 步规划任务仍 32（小步数边界不变）');
  }

  console.log('\n【D2】用户附言恢复补探索配额');
  {
    const { grantExplorationOnUserResume, readExplorationGrant } = await import(
      '../apps/worker-ant-desktop/src/main/core/exploration-grant.js'
    );
    const ctx: Record<string, unknown> = {};
    eqOk(grantExplorationOnUserResume(ctx, '2026-12-05T00:00:00.000Z'), 12, 'D2-1 首次附言恢复 ⇒ +12');
    eqOk(grantExplorationOnUserResume(ctx, '2026-12-05T00:01:00.000Z'), 24, 'D2-2 第二次 ⇒ 累计 24');
    eqOk(grantExplorationOnUserResume(ctx, '2026-12-05T00:02:00.000Z'), 24, 'D2-3 第三次 ⇒ 封顶 24');
    eqOk(readExplorationGrant(ctx), 24, 'D2-4 读侧读到 24');
    eqOk(readExplorationGrant({}), 0, 'D2-5 无 grant ⇒ 0（不补）');
    const ipc = readCode('apps/worker-ant-desktop/src/main/ipc/project.ipc.ts');
    ok(/grantExplorationOnUserResume\(ctx\)/.test(ipc), 'D2-6 task:resume 接线补额');
    const step = readCode('apps/worker-ant-desktop/src/main/core/exec-step.ts');
    ok(/readExplorationGrant\(/.test(step), 'D2-7 exec-step 读补额');
  }

  console.log('\n【D3】估算低置信标注');
  {
    const page = readCode('apps/worker-ant-desktop/renderer/src/pages/TaskDetailPage.tsx');
    ok(/样本不足/.test(page), 'D3-1 任务详情标注样本不足');
  }

  console.log('\n【D4】规划父题面确认门');
  {
    const fin = readCode('apps/worker-ant-desktop/src/main/core/tools/control-finalize.ts');
    ok(/engine\.parent_prompt_gate/.test(fin), 'D4-1 finalize 接线 parent_prompt_gate 开关');
    ok(/parent_prompt_uncovered/.test(fin), 'D4-2 未落点返回明确错误码');
    const sb = readCode('apps/worker-ant-desktop/src/main/core/settings-bool.ts');
    ok(/engine\.parent_prompt_gate/.test(sb), 'D4-3 bool 白名单含开关');
    const settings = stripKeepingLines(readSettingsSource(root)).join('\n');
    ok(/父题面未落点/.test(settings), 'D4-4 设置页有开关说明');
  }

  console.log('\n【D5】中文 token 口径标注');
  {
    const ledger = readCode('apps/worker-ant-desktop/renderer/src/components/task/TaskContextLedger.tsx');
    ok(/字符÷4/.test(ledger) && /中文会低估/.test(ledger), 'D5-1 上下文账标注估算口径');
  }

  console.log('\n【E】Cron 多行表达式校验（UI 误判修复）');
  {
    const { cronScheduleValid } = await import('../apps/worker-ant-desktop/renderer/src/lib/cron-schedule.js');
    const ten = [
      '25 9 * * 1-5', '45 9 * * 1-5', '30 10 * * 1-5', '35 11 * * 1-5',
      '30 13 * * 1-5', '45 14 * * 1-5', '30 16 * * 1-5', '0 17 * * 1-5',
      '0 10 * * *', '0 18 1 * *',
    ].join('\n');
    ok(cronScheduleValid(ten), 'E1 A股 10 行多行表达式合法（旧 UI 误判为非法）');
    ok(cronScheduleValid('0 9 * * 1-5'), 'E2 单行 5 段合法');
    ok(cronScheduleValid('0 9 * * 1-5; 30 10 * * 1-5'), 'E3 分号分隔多行合法');
    ok(!cronScheduleValid('0 9 * * 1-5 30 10 * * 1-5'), 'E4 单行 10 段非法');
    ok(!cronScheduleValid(`${ten}\n0 9 * * 1-5 30 10 * * 1-5`), 'E5 多行中有一行非法 ⇒ 整体非法');
    ok(cronScheduleValid(''), 'E6 空 = 未设，合法');
    const detail = readCode('apps/worker-ant-desktop/renderer/src/pages/ProjectDetailPage.tsx');
    ok(/cronScheduleValid\(/.test(detail) && /每行需 5 段/.test(detail), 'E7 编辑弹窗用共享校验 + 多行文案');
    const projects = readCode('apps/worker-ant-desktop/renderer/src/pages/ProjectsPage.tsx');
    ok(/cronScheduleValid\(/.test(projects) && /form\.cron_schedule[\s\S]{0,400}<textarea/.test(projects),
      'E8 新建弹窗用共享校验 + textarea');
  }

  checkBuildPins(ok, { distDir: path.join(root, 'apps/worker-ant-desktop/dist') });

  console.log(`\n结果: ${pass} 通过, ${fail} 失败`);
  if (fail > 0) process.exit(1);
}

main().catch((e) => { console.error(e); process.exit(1); });
