/**
 * zx_20261222_3 B3 受控回归 —— 方案文档 lint「判据路径形状」预检（M-11 / M-13）。
 *
 * 覆盖（真源直引 `lintPlanDoc` / `criteriaPathShapeTokens`）：
 *   A 纯函数两侧标本：短路径 `core/jobs/index.ts`、`core/agent-executor.ts` ⇒ 命中；
 *     全路径 / 仓库顶层目录（scripts/plans/apps/…）/ URL / 纯号 / 无斜杠 ⇒ 不命中；
 *   B `lintPlanDoc`：(正) 判据含短路径 ⇒ 出 `criteria_path_shape` 且点名该路径；
 *     (反) 全路径不报；(边界) 非判据正文（缺口/设计段）里的短路径不报；真缺判据仍报原 WARN。
 *
 * 纪律：断言文案不含失败字形；零网络 / 零 electron。
 */
import {
  lintPlanDoc,
  criteriaPathShapeTokens,
  type PlanDocLintIssue,
} from '../apps/worker-ant-desktop/src/main/core/plan-doc-lint.js';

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

function mkDoc(acceptanceLines: string[], extraLead = ''): string {
  return [
    '> 里程碑编号：S1–S1',
    '',
    '### S1 示例里程碑',
    '',
    '- 依赖：无',
    '',
    '**缺口（实读）**：',
    '',
    extraLead,
    '',
    '**设计**：做一件可验证的事（反例：当前不存在该能力）。',
    '',
    '**验收判据**：',
    '',
    ...acceptanceLines,
    '',
    '**收口纪律**：完成后提交。',
  ].join('\n');
}

function codesOf(issues: PlanDocLintIssue[]): string[] {
  return issues.map((i) => i.code);
}

function main(): void {
  console.log('\n【A】criteriaPathShapeTokens 纯函数两侧标本');
  {
    eq(criteriaPathShapeTokens('核对 `core/jobs/index.ts` 存在。'), ['core/jobs/index.ts'], 'A-1 短路径 core/jobs/index.ts 命中');
    eq(criteriaPathShapeTokens('只改 `core/agent-executor.ts`。'), ['core/agent-executor.ts'], 'A-2 短路径 core/agent-executor.ts 命中');
    eq(criteriaPathShapeTokens('核对 `apps/worker-ant-desktop/src/main/core/jobs/index.ts` 存在。'), [], 'A-3 仓库相对全路径不命中');
    eq(criteriaPathShapeTokens('跑 `scripts/rr_x.ts` 与 `plans/improve/zx_x.md`。'), [], 'A-4 仓库顶层目录（scripts/plans）不命中');
    eq(criteriaPathShapeTokens('参见 `https://example.com/a/b`。'), [], 'A-5 URL 不命中');
    eq(criteriaPathShapeTokens('里程碑 `S1` 与 `S1/S2` 对照。'), [], 'A-6 无扩展名两段号不命中');
    eq(criteriaPathShapeTokens('核对 `./apps/worker-ant-desktop/src/main/core/jobs/index.ts`。'), [], 'A-7 ./ 前缀全路径不命中');
    eq(criteriaPathShapeTokens('核对 `foo/bar/baz` 三段无扩展名。'), ['foo/bar/baz'], 'A-8 ≥3 段无扩展名路径命中');
    eq(criteriaPathShapeTokens('`core/jobs/index.ts` 和 `core/jobs/index.ts` 重复。'), ['core/jobs/index.ts'], 'A-9 去重保序');
    eq(criteriaPathShapeTokens('没有反引号路径 core/jobs/index.ts。'), [], 'A-10 反引号外不扫（只扫反引号 token）');
  }

  console.log('\n【B】lintPlanDoc 集成（正 / 反 / 边界）');
  {
    const bad = lintPlanDoc(mkDoc(['1. 核对 `core/jobs/index.ts` 存在并已注册（反例：缺文件）。']), { rootPlan: true });
    ok(codesOf(bad).includes('criteria_path_shape'), 'B-1 (正) 判据含短路径 ⇒ 出 criteria_path_shape', codesOf(bad).join(','));
    ok(bad.some((i) => i.code === 'criteria_path_shape' && i.message.includes('core/jobs/index.ts')), 'B-2 告警点名短路径 core/jobs/index.ts');
    ok(bad.some((i) => i.code === 'criteria_path_shape' && i.message.includes('仓库相对全路径')), 'B-3 告警给出改全路径的出路');

    const bad2 = lintPlanDoc(mkDoc(['1. 只改 `core/agent-executor.ts` 一处（反例：值未升）。']), { rootPlan: true });
    ok(codesOf(bad2).includes('criteria_path_shape') && bad2.some((i) => i.message.includes('core/agent-executor.ts')), 'B-4 (正) core/agent-executor.ts 同样命中');

    const good = lintPlanDoc(mkDoc(['1. 核对 `apps/worker-ant-desktop/src/main/core/jobs/index.ts` 与 `scripts/rr_x.ts`（反例：缺文件）。']), { rootPlan: true });
    ok(!codesOf(good).includes('criteria_path_shape'), 'B-5 (反) 全路径/顶层目录不报', codesOf(good).join(','));

    const urlOnly = lintPlanDoc(mkDoc(['1. 参考 `https://example.com/a/b` 说明（反例：无）。']), { rootPlan: true });
    ok(!codesOf(urlOnly).includes('criteria_path_shape'), 'B-6 (反) URL 不报');

    const lead = '**缺口**：现有 `core/jobs/index.ts` 未接（`core/agent-executor.ts` 同）。';
    const nonAcc = lintPlanDoc(mkDoc(['1. 有可机检断言且反例清楚（数量从 0 变 1）。'], lead), { rootPlan: true });
    ok(!codesOf(nonAcc).includes('criteria_path_shape'), 'B-7 (边界) 非判据正文里的短路径不报', codesOf(nonAcc).join(','));

    const missing = lintPlanDoc(['> 里程碑编号：S1–S1', '', '### S1 甲', '', '- 依赖：无', '', '**设计**：只做设计没有判据。'].join('\n'), { rootPlan: true });
    ok(codesOf(missing).includes('vacuity_hint') || codesOf(missing).includes('milestone_brief_acceptance'), 'B-8 (边界) 真缺判据仍报既有 WARN（不因新检查失效）', codesOf(missing).join(','));
  }

  console.log(`\n结果：${pass} 通过 / ${fail} 失败`);
  if (fail > 0) process.exit(1);
}

main();
