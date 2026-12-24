/**
 * zx_20261208_1 B2「规划/待答/形态」受控回归（D5 + D6 + D7）。
 *
 * A D6 标题正则：`### S1「一」：<title>` 抽得出 title + 非空 acceptance；旧形不回归；`S1.1` 不误认。
 * B D6 回执：空目标/全拒（已建 0 条）时回执切 `warn` 且界面显著呈现未建原因。
 * C D7 待答建议：`ask_user.recommendation` ⇒ 暂停载荷/事件/IM 都带；系统提示硬规；待答卡上屏「建议：」。
 * D D5 形态对齐：code ∧ 文档产出 ∧ 仅有散文「运行/编译」（无显式命令）⇒ document，不要求 shell。
 * E build pins。
 *
 * 纪律：直引生产函数/真实现；断言文案不含失败字形；不写“只为下一轮”的字面量；夹具按真实方案形状。
 */
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { checkBuildPins, stripKeepingLines } from './lib/rr-pins.js';
import { buildPlanMilestoneBrief, extractMilestoneBrief } from '../apps/worker-ant-desktop/src/main/core/plan-milestone-brief.js';
import { persistAwaitingInput, SYSTEM_PROMPT_BASE } from '../apps/worker-ant-desktop/src/main/core/agent-executor.js';
import { alignArchetypeToDocumentDeliverable, DOC_SHAPE_NOTICE } from '../apps/worker-ant-desktop/src/main/core/archetype-align.js';
import { controlTools } from '../apps/worker-ant-desktop/src/main/core/tools/control.js';
import { ARCHETYPE_TOOL_CATEGORIES } from '../apps/worker-ant-desktop/src/main/core/task-archetype.js';

import { installTaskDetailSourceRedirect } from './lib/task-detail-src.js';
installTaskDetailSourceRedirect();

let pass = 0;
let fail = 0;
function ok(cond: boolean, label: string, detail?: string): void {
  if (cond) { pass++; console.log(`  ok ${label}${detail ? ` — ${detail}` : ''}`); }
  else { fail++; console.error(`  FAIL ${label}${detail ? ` — ${detail}` : ''}`); }
}
const eq = (actual: unknown, expect: unknown, label: string): void =>
  ok(JSON.stringify(actual) === JSON.stringify(expect), label, `${JSON.stringify(actual)} vs ${JSON.stringify(expect)}`);

const ROOT = path.join(__dirname, '..');
const A = 'apps/worker-ant-desktop';
const readCode = (rel: string): string =>
  stripKeepingLines(fs.readFileSync(path.join(ROOT, rel), 'utf-8')).join('\n');

/** 与 `zx_20261208_4.md` 同形的新标题：`### S1「一」：<title>` + `- **验收判据**：` 块。 */
const BADGE_SHAPE = [
  '### S1「一」：任务状态呈现收敛为一处真源',
  '',
  '- **要解决的问题**：状态在五处各自派生。',
  '- **验收判据**：',
  '  ① 五处读点全部改读同一真源；',
  '  ② 旧派生函数从调用面移除。',
  '- **回滚**：开关 `ui.task_status_single_source`。',
  '',
  '### S2 · 导航徽标——可计数即计数',
  '',
  '- **验收判据**：',
  '  ① 徽标数量与台账一致。',
].join('\n');

/** D6：新标题形抽得到标题/章节/验收（旧正则的 `「` 不在分隔符类里，曾整条认不出）。 */
function groupA(): void {
  console.log('\n【A】D6 标题正则：`### S1「一」：<title>`');
  const brief = buildPlanMilestoneBrief({ planTitle: 'P', milestone: 'S1', markdown: BADGE_SHAPE, docPath: '/tmp/plan.md' });
  ok(!!brief, 'A1 新标题形能抽出简报（旧形在 `「` 处断，返回 null）');
  const parts = extractMilestoneBrief(BADGE_SHAPE, 'S1');
  eq(parts?.title, '任务状态呈现收敛为一处真源', 'A2 标题取分隔符之后的正文，「一」只作锚点吸收');
  eq(brief?.title, 'S1 任务状态呈现收敛为一处真源', 'A2b 简报标题按既有约定加里程碑号前缀');
  ok((brief?.acceptance ?? '').includes('五处读点全部改读同一真源'), 'A3 同章节的验收判据非空且抽到');
  ok((parts?.section ?? '').includes('要解决的问题'), 'A4 章节从该标题起、到下一个同级标题止');

  // 旧形仍需逐字可用（同一正则改动不得伤既有方案）。
  const oldMd = ['### S1 · 旧写法', '', '- **验收判据**：', '  ① 旧判据。'].join('\n');
  const old = buildPlanMilestoneBrief({ planTitle: 'P', milestone: 'S1', docPath: '/tmp/plan.md', markdown: oldMd });
  eq(old?.title, 'S1 旧写法', 'A5 旧形 `### S1 · 名称` 不回归');

  // 前缀编号 + 角括号标签。
  const cnMd = ['## 六、S1「一」：中文序号前缀', '', '- **验收判据**：', '  ① 前缀形。'].join('\n');
  const cn = buildPlanMilestoneBrief({ planTitle: 'P', milestone: 'S1', docPath: '/tmp/plan.md', markdown: cnMd });
  eq(cn?.title, 'S1 中文序号前缀', 'A6 `## 六、S1「一」：名称` 同样认');

  // 反证：`S1.1` 不能被 `S1` 误命中（角括号组不得吃掉小数位）。
  const dec = buildPlanMilestoneBrief({
    planTitle: 'P', milestone: 'S1', docPath: '/tmp/plan.md',
    markdown: ['### S1.1 子节', '', '- **验收判据**：', '  ① x。'].join('\n'),
  });
  ok(dec === null, 'A7 `### S1.1` 不被 `S1` 误认（仍返回 null）');

  const src = readCode(`${A}/src/main/core/plan-milestone-brief.ts`);
  ok(/「\[\^」\]\*」/.test(src), 'A8 正则里确有角括号标签形（`「[^」]*」`）');
}

/** D6：空目标/全拒的回执必须显著（语气切 warn + 界面横幅），不能只落一行小灰字。 */
function groupB(): void {
  console.log('\n【B】D6 空目标/全拒回执');
  const hook = readCode(`${A}/renderer/src/hooks/useMilestoneBoard.ts`);
  ok(/createMsgTone/.test(hook), 'B1 hook 暴露回执语气 `createMsgTone`');
  ok(/created\.length === 0\s*\?\s*'warn'\s*:\s*'info'/.test(hook), 'B2 已建 0 条 ⇒ 语气 warn（不是 success 小字）');
  ok(/本次未建任何任务/.test(hook), 'B3 空目标回执写明「本次未建任何任务」');
  ok(/跳过 \$\{skipped\.length\} 个/.test(hook) && /失败 \$\{failed\.length\} 个/.test(hook),
    'B4 全拒时逐条回显未建原因（跳过/失败各带原因）');
  const card = readCode(`${A}/renderer/src/components/task/TaskMilestones.tsx`);
  ok(/createMsgTone === 'warn'/.test(card) && /role="alert"/.test(card),
    'B5 待答卡同屏把 warn 回执渲染成可注意的 alert 横幅');
}

/** D7：recommendation 从 schema ⇒ 暂停载荷/事件/IM ⇒ 待答卡，一处接口两端同形。 */
async function groupC(): Promise<void> {
  console.log('\n【C】D7 待答建议');
  const db = new DatabaseSync(':memory:');
  db.exec('CREATE TABLE wa_tasks (id TEXT PRIMARY KEY, context_json TEXT);');
  // zx_20261223_1 S3（计划外夹具修正）：C3 要钉的是「未给建议时**原来的**不臆造行为」——
  //   `engine.ask_gate` 缺省开后，「无建议」会被门直接拒在咽喉之外（`calls[0]` 恒 undefined ⇒ C3 变空断言）。
  //   此处显式把门关掉，让 C3 仍真跑一遍原语义（门开的那一侧由 rr_zx_20261223_1_s3 覆盖）。
  db.exec('CREATE TABLE wa_settings (key TEXT PRIMARY KEY, value TEXT);');
  db.prepare("INSERT INTO wa_settings (key, value) VALUES ('engine.ask_gate', 'false')").run();
  const calls: Array<{ decisionType: string; question: string; options: string[] | null; context: Record<string, unknown>; recommendation?: string | null }> = [];
  const probe = (
    decisionType: string,
    question: string,
    options: string[] | null,
    context: Record<string, unknown>,
    recommendation?: string | null,
  ): string => {
    calls.push({ decisionType, question, options, context, recommendation });
    return JSON.stringify({ status: 'paused', decision_type: decisionType, question });
  };
  const tools = controlTools({
    db, taskId: 'task-d7', projectId: 'proj-1', workingDir: ROOT,
    pauseForDecision: probe as never,
    logger: { warn: () => {}, info: () => {}, error: () => {}, debug: () => {} } as never,
  } as never) as unknown as {
    ask_user: { execute: (a: { question: string; options?: string; recommendation?: string }) => Promise<string> };
  };

  calls.length = 0;
  await tools.ask_user.execute({ question: '选哪个口径？', options: 'A,B', recommendation: '选 A：改动面最小、可回滚' });
  eq(calls.length, 1, 'C1 `ask_user` 仍走唯一咽喉一次');
  eq(calls[0]?.recommendation, '选 A：改动面最小、可回滚', 'C2 recommendation 原样下传到暂停咽喉');

  calls.length = 0;
  await tools.ask_user.execute({ question: '无建议也可以', options: 'A,B' });
  eq(calls[0]?.recommendation, undefined, 'C3 未给建议 ⇒ 不臆造（undefined，不塞空串）');

  // 载荷真源：`ctxJson.awaiting_input` 带 recommendation（刷新后横幅仍读得到）。
  db.prepare("INSERT INTO wa_tasks (id, context_json) VALUES ('task-d7', '{}')").run();
  persistAwaitingInput(db, 'task-d7', { question: 'Q', options: ['A', 'B'], decision_type: 'ask_user', recommendation: '建议 A' });
  const stored = JSON.parse((db.prepare("SELECT context_json FROM wa_tasks WHERE id = 'task-d7'").get() as { context_json: string }).context_json);
  eq(stored.awaiting_input?.recommendation, '建议 A', 'C4 `task.awaiting_input` 载荷带 recommendation');
  persistAwaitingInput(db, 'task-d7', { question: 'Q2', options: ['A'], decision_type: 'ask_user' });
  const stored2 = JSON.parse((db.prepare("SELECT context_json FROM wa_tasks WHERE id = 'task-d7'").get() as { context_json: string }).context_json);
  ok(!('recommendation' in (stored2.awaiting_input ?? {})), 'C5 无建议时不写该键（不编）');

  // 系统提示硬规：实施子任务与规划任务共用同一份 base prompt。
  ok(SYSTEM_PROMPT_BASE.includes('recommendation') && SYSTEM_PROMPT_BASE.includes('一句理由'),
    'C6 系统提示要求 ask_user 必须给「推荐选项 + 一句理由」');
  const exec = readCode(`${A}/src/main/core/agent-executor.ts`);
  ok(/task\.awaiting_input'[\s\S]{0,400}recommendation/.test(exec),
    'C7 `task.awaiting_input` 事件载荷带 recommendation（与落库同源）');
  ok(/withRec\(/.test(exec) && /建议：\$\{rec\}/.test(exec), 'C8 IM 待回复消息同样附「建议：」');

  const page = readCode(`${A}/renderer/src/pages/TaskDetailPage.tsx`);
  ok(/recommendation\?:\s*string/.test(page) && /data-await-recommendation/.test(page),
    'C9 待答卡读 `awaiting_input.recommendation` 并上屏');
  ok(/建议：<\/span>\{awaitRecommend\}/.test(page), 'C10 渲染文案是「建议：<选项>（理由）」');
}

/** D5：archetype 与 toolFace 派生对齐——文档产出且只有散文「运行/编译」时不升 code、不要 shell。 */
function groupD(): void {
  console.log('\n【D】D5 形态与产物对齐');
  const doc = (title: string, description: string, source: 'keyword' | 'manual' | 'capability' = 'keyword') => ({
    archetype: 'code' as const, source, reason: '命中 code 词',
  });

  const a = alignArchetypeToDocumentDeliverable(
    '20261208_4新一轮优化规划方案',
    '需要运行/编译/测试既有系统，最终产出一份规划方案文档（.md），全程只做规划不修改代码。',
    doc('20261208_4新一轮优化规划方案', '需要运行/编译/测试'),
  );
  eq(a.decision.archetype, 'document', 'D1 code ∧ 文档产出 ∧ 散文「运行/编译」⇒ document（不再按 code 要 shell）');
  eq(a.docOutput, true, 'D2 判为文档产出任务');
  eq(a.explicitShell, false, 'D3 散文动词不算显式命令');

  const b = alignArchetypeToDocumentDeliverable(
    '实施运行脚本',
    '请运行 `pnpm test` 并产出规划方案文档。',
    doc('实施运行脚本', '请运行 `pnpm test`'),
  );
  eq(b.decision.archetype, 'code', 'D4 有显式命令（`pnpm test`）⇒ 不降级（能力升级/用户意图不被推翻）');
  eq(b.explicitShell, true, 'D5 显式命令被识别');

  const c = alignArchetypeToDocumentDeliverable(
    '20261208_4新一轮优化规划方案',
    '运行/编译/测试既有系统，产出规划方案文档。',
    doc('20261208_4新一轮优化规划方案', 'x', 'manual'),
  );
  eq(c.decision.archetype, 'code', 'D6 用户手动指定（意志）不推翻');

  const d = alignArchetypeToDocumentDeliverable(
    '按计划分步实施方案',
    '执行运行编译，落地代码改造。',
    doc('按计划分步实施方案', '执行运行编译，落地代码改造。'),
  );
  eq(d.decision.archetype, 'code', 'D7 标题是执行意图（无文档产出意图）⇒ 仍是 code');

  const e = alignArchetypeToDocumentDeliverable(
    'README 编写',
    '编写 README。',
    { archetype: 'document', source: 'keyword', reason: '明确文档生成意图' },
  );
  eq(e.decision.archetype, 'document', 'D8 已是 document ⇒ 原样不动');

  // 工具面后果：document 档不含完整 shell（这是“够不着”被消掉的那一侧）。
  const cats = ARCHETYPE_TOOL_CATEGORIES.document;
  ok(!cats.includes('shell') && cats.includes('shellReadonly'),
    'D9 document 工具面只有只读 shell（无 execute_command）——故不再按 code 期待 shell');

  // 判据真源已抽到独立模块（守 R-75a）；执行体只保留编排调用。
  const alignSrc = readCode(`${A}/src/main/core/archetype-align.ts`);
  const exec = readCode(`${A}/src/main/core/agent-executor.ts`);
  ok(/alignArchetypeToDocumentDeliverable\(i\.title, i\.description, decision\)/.test(alignSrc),
    'D10 形态定案处真调用对齐函数（不是只建了个函数）');
  ok(/resolveArchetypeStage\(\{ title, description, decision: resolved\.decision/.test(exec)
    && /let archetype = stage\.archetype; decision = stage\.decision;/.test(exec),
    'D10b 执行体把对齐后的形态/decision/planProfile 接回执行路径');
  ok(DOC_SHAPE_NOTICE.includes('不要因缺少 execute_command') && /docShapeNotice/.test(alignSrc),
    'D11 文档任务注入形态说明：题面的运行/编译不要求 execute_command');
  // zx_20261216_4 S1（修 M-01）：判据收紧为「非文档产出（!docOutput）∧ 能力需 shell ∧ 无完整 shell」；
  //   文档产出题面模板里的命令字样（`pnpm rr:all`/`git log`）不再误报。旧断言按新真源改钉。
  ok(/reportShellMismatch\s*=\s*capabilityNeedsOf\(text\)\.shell[\s\S]{0,160}!aligned\.docOutput[\s\S]{0,80}!hasFullShell/.test(alignSrc),
    'D12 不一致日志只对“非文档产出且能力需 shell”的形态报，消掉文档题面命令字样噪声');
}

function groupE(): void {
  console.log('\n【E】build pins');
  checkBuildPins(ok, { distDir: path.join(ROOT, A, 'dist') });
}

async function main(): Promise<void> {
  groupA();
  groupB();
  await groupC();
  groupD();
  groupE();
  console.log(`\n合计：pass=${pass} fail=${fail}`);
  if (fail > 0) process.exit(1);
}

main();
