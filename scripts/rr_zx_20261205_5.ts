/**
 * zx_20261205_5「收·凭·见」受控回归。
 *
 * A 一键建单继承依赖（brief 抽取 → renderer 写 depends_on → 前置未建单可见拒绝）
 * B 人工「标记完成」无已验账时补跑验收（同一判卷器；ANS 客户端由装配层注入）
 * C 验收 60s + 超时重试一次 + error 分型留痕
 * D 证据新鲜度（at / 陈旧标记）与 [本任务自测] 块
 * E 世界模型：项目 data/ 非沙箱写入升 WARN
 * F 步数上限文案不再断言「任务未完成」+ 收口复核行
 * G 真实预算超限（闸未开）投影与头部徽标
 *
 * 判据读去注释后的代码；断言文案不含失败字形（全量 rr 汇总器按字形计数）。
 */
import fs from 'node:fs';
import path from 'node:path';
import { checkBuildPins, stripKeepingLines } from './lib/rr-pins.js';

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
const readCode = (p: string): string => stripKeepingLines(fs.readFileSync(path.join(root, p), 'utf-8')).join('\n');
const A = 'apps/worker-ant-desktop';
const eqOk = (a: unknown, b: unknown, label: string): void =>
  ok(JSON.stringify(a) === JSON.stringify(b), label, `actual=${JSON.stringify(a)} expected=${JSON.stringify(b)}`);

const FIXTURE = [
  '### S2 单一动作面',
  '目标：一份动作表。',
  '**依赖**：S1。',
  '',
  '**S2 验收判据**',
  '- 甲',
  '',
  '### S3 出场语义',
  '目标：失效不等于必卖。',
  '**依赖**：S2（需先有身份字段与裁决层）。',
  '',
  '**S3 验收判据**',
  '- 乙',
  '',
  '### S4 口径棘轮',
  '**依赖**：S2、S3、S4（自身不算）。',
].join('\n');

async function main(): Promise<void> {
  console.log('\n【A】一键建单继承依赖');
  {
    const { extractMilestoneBrief, buildPlanMilestoneBrief, buildPlanMilestoneFallback } = await import(
      '../apps/worker-ant-desktop/src/main/core/plan-milestone-brief.js'
    );
    eqOk(extractMilestoneBrief(FIXTURE, 'S3')?.dependsOn, ['S2'], 'A1 S3 章节依赖抽成 [S2]');
    eqOk(extractMilestoneBrief(FIXTURE, 'S4')?.dependsOn, ['S2', 'S3'], 'A2 去自身、去重、保序');
    eqOk(extractMilestoneBrief(FIXTURE, 'S2')?.dependsOn, ['S1'], 'A3 S2 依赖 S1');
    const brief = buildPlanMilestoneBrief({ planTitle: '方案', milestone: 'S3', markdown: FIXTURE, docPath: '/tmp/x.md' });
    eqOk(brief?.dependsOn, ['S2'], 'A4 buildPlanMilestoneBrief 回传 dependsOn');
    eqOk(buildPlanMilestoneFallback('方案', 'S3').dependsOn, [], 'A5 兜底无依赖为空数组');
    const hook = readCode(`${A}/renderer/src/hooks/useMilestoneBoard.ts`);
    ok(/dependsOn/.test(hook), 'A6 渲染层读 dependsOn');
    // zx_20261206_1 S18：依赖写入抽到 `depIdsToWrite`（过滤空串后的同一集合）；判据仍是"写 depends_on"。
    ok(/depends_on:\s*depIdsToWrite\.join\(','\)/.test(hook) && /const depIdsToWrite = depIds\.filter\(Boolean\)/.test(hook), 'A7 建单后写 depends_on');
    ok(/尚未建实施任务/.test(hook), 'A8 前置未建单给出可见拒绝');
    ok(/planMilestones\.find/.test(hook), 'A9 依赖按里程碑板映射落地任务');
  }

  console.log('\n【B】人工收口补验收');
  {
    const ipc = readCode(`${A}/src/main/ipc/project.ipc.ts`);
    ok(/readTaskAcceptanceCriteria\(db, id\)/.test(ipc), 'B1 读任务判据');
    ok(/checkAcceptanceCriteria\(ctx, db, id, criteria\)/.test(ipc), 'B2 人工完成走同一判卷器');
    // zx_20261214_1 B6（A1b）：补判决策收进纯函数——已验过 / 无判据 / 人已确认未达 都不再二次判卷。
    ok(/shouldRunAcceptanceBeforeHumanComplete\(\{ criteria, verified: ac\?\.verified === true, confirmUnmet \}\)/.test(ipc), 'B3 已有已验账/人已确认则不重复判');
    ok(/ansGetter/.test(ipc) && /getAnsClient: async \(\) => \(await ansGetter\(\)\)/.test(ipc), 'B4 最小 ctx 注入 ANS 客户端');
    const idx = readCode(`${A}/src/main/index.ts`);
    ok(/initProjectIpc\(db, dataDir, \(\) => memory, \(\) => getAnsClient\(\)\)/.test(idx), 'B5 装配层传入 getAnsClient');
  }

  console.log('\n【C】验收超时/重试/错误留痕');
  {
    const acc = readCode(`${A}/src/main/core/exec-acceptance.ts`);
    // zx_20261212_1 P0：验收超时由写死 60s 改为**可配**（默认 180s），改写口读设置键。
    ok(/AbortSignal\.timeout\(acceptanceTimeoutMs\)/.test(acc) && /ACCEPTANCE_TIMEOUT_SETTING_KEY/.test(acc),
      'C1 验收超时可配（P0：默认 180s、读 engine.acceptance_timeout_ms，不再写死 60s）');
    ok(/_retryableAcceptanceErr\(e1\)/.test(acc), 'C2 超时/网络类重试一次');
    ok(/_acceptanceErrKind\(err\)/.test(acc) && /errDetail = \{ kind:/.test(acc), 'C3 异常分型与消息截断');
    ok(/errorDetail: errDetail/.test(acc), 'C4 随载荷落 errorDetail');
    const p = readCode(`${A}/src/main/core/acceptance-check.ts`);
    ok(/error\?: \{ kind: string; message: string \}/.test(p), 'C5 载荷有 error 键');
    ok(/reason === 'error' && extra\?\.errorDetail/.test(p), 'C6 仅 error 结局落该键');
  }

  console.log('\n【D】证据新鲜度 + 自测块');
  {
    const re = readCode(`${A}/src/main/core/runtime-evidence.ts`);
    ok(/at=\$\{r\.created_at\}/.test(re), 'D1 运行证据带 at');
    ok(/staleBefore/.test(re) && /陈旧：早于最后交付修改/.test(re), 'D2 编辑后未复测标陈旧');
    ok(/replace\(' ', 'T'\) \+ 'Z'/.test(re), 'D3 UTC 无时区补 Z（不按本地时区比）');
    const ev = readCode(`${A}/src/main/core/exec-evidence.ts`);
    ok(/renderSelfTests/.test(ev) && /\[本任务自测\]/.test(ev), 'D4 自测块');
    ok(/rc≠0，不能作为通过证据/.test(ev), 'D5 红跑如实标');
    ok(/renderEvidence\([\s\S]*latestEditAt/.test(ev) || /latestEditAt/.test(ev), 'D6 证据面接收最后修改时刻');
    const acc = readCode(`${A}/src/main/core/exec-acceptance.ts`);
    ok(/const latestEditAt =/.test(acc) && /statSync/.test(acc), 'D7 判卷前算最后交付 mtime');
  }

  console.log('\n【E】世界模型：data/ 非沙箱写入升 WARN');
  {
    const ws = readCode(`${A}/src/main/core/world-snapshot.ts`);
    ok(/非沙箱文件/.test(ws) && /_sandbox/.test(ws), 'E1 WARN 判据与沙箱豁免');
    ok(/\[WARN\] 世界模型审计：本任务写入了项目 data\//.test(ws), 'E2 升 WARN 而非 INFO');
    ok(/生产产物目录不应被验证任务改写/.test(ws), 'E3 文案说明风险');
  }

  console.log('\n【F】步数上限文案 + 收口复核');
  {
    const { buildStepCapNote } = await import('../apps/worker-ant-desktop/src/main/core/step-budget.js');
    const t = buildStepCapNote(80, '剩余甲');
    ok(!t.includes('任务**未完成**'), 'F1 不再断言任务未完成', t);
    ok(t.includes('本轮产出不视为完整交付'), 'F2 保留截断警告', t);
    ok(t.includes('剩余甲'), 'F3 剩余工作仍带上');
    const close = readCode(`${A}/src/main/core/exec-close.ts`);
    ok(/\[收口复核\]/.test(close) && /撞\$\{capWord\}上限后\$\{pathWord\}/.test(close), 'F4 收口复核行');
    ok(/步数上限不是终局，以本账为准/.test(close), 'F5 复核行给出终局口径');
  }

  console.log('\n【G】真实预算超限投影 + 徽标');
  {
    const close = readCode(`${A}/src/main/core/exec-close.ts`);
    ok(/budget_real_over/.test(close) && /tokenRatio/.test(close), 'G1 落只读投影');
    ok(/budget_gate_mode/.test(close) && /legacy/.test(close), 'G2 只在 legacy 门值下报');
    const meta = readCode(`${A}/renderer/src/components/task/TaskMetaStrip.tsx`);
    ok(/budget_real_over/.test(meta) && /真实预算/.test(meta), 'G3 任务头徽标读投影');
    ok(/engine\.token_gate_on_real_usage|开启真实闸/.test(meta), 'G4 指向设置开关');
  }

  console.log('\n【H】里程碑 doing 与落地任务暂停分开可见');
  {
    const admin = readCode(`${A}/src/main/ipc/admin.ipc.ts`);
    ok(/t\.status AS implementation_status/.test(admin), 'H1 读模型 JOIN 落地任务状态');
    const ms = readCode(`${A}/renderer/src/components/task/TaskMilestones.tsx`);
    ok(/implementation_status==='paused'/.test(ms) && /进行中·任务暂停/.test(ms), 'H2 暂停如实标出，不把 doing 演成在跑');
  }

  checkBuildPins(ok, { distDir: path.join(root, 'apps/worker-ant-desktop/dist') });

  console.log(`\n结果: ${pass} 通过, ${fail} 失败`);
  if (fail > 0) process.exit(1);
}

main().catch((e) => { console.error(e); process.exit(1); });
