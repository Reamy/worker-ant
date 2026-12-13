/**
 * rr_zx_20261209_1_s4 —— 里程碑 S4「步级模型路由」的受控回归。
 *
 * 触发来源：`plans/improve/zx_20261209_1.md` §5 S4（机械步 flash / 难步 pro / 重试升档 /
 *   步步落账可回查 / 多档占比 SQL 复算 / 选型域零改动）。
 *
 * 纪律（承 rr_zx_20261209_1_s3）：
 *   · **能 import 真实现就不猜文本**：路由、分类、包装器、落账、收口行全部跑真函数；
 *   · 只有「一处真源」「接线在册」「零改动」这类跨文件结构事实才读源码文本；
 *   · **零网络、零 LLM**：模型用桩 LanguageModel（真 LanguageModelV1StreamPart 分片序列），
 *     库表用生产 `initDatabase` 建，事件流查询用真 SQL 对真表跑。
 *
 * 守六件事（对应方案 §5 S4 六条验收判据）：
 *   C1 模块在位且被引用：`step-model-router` 在 agent-executor.ts ≥1 处，且两分支接线（model: routedStepModel.model ×2）
 *   C2 重试升档可机检：RETRY_UPGRADE 在 step-model-router.ts ≥1 处；每个档位满足
 *      STEP_TIER_RANK[RETRY_UPGRADE[t]] >= STEP_TIER_RANK[t]（**重试档位不低于原步**的单测断言）；
 *      真跑 routeStepModel：flash 重试 → pro、pro 重试 → pro（封顶）、attempt=1 不升档
 *   C3 步分类真实现：classifyStepKind——只读工具链 ⇒ 机械；白名单外工具 ⇒ 难；无工具史 ⇒ 首步难
 *   C4 包装器真跑 + 落账可回查：假模型流过包装器——每步路由、用量结算、cost 按档位价、
 *      context_json.step_models 落真库、事件流查询 SQL（wa_event_log）真跑、收口行格式
 *   C5 多档占比可 SQL 复算：STEP_MODELS_MULTI_TIER_SQL 对真库跑——多档任务=1、单档任务=0，
 *      与 JS 侧汇总一致（同一本账两把算尺互证）
 *   C6 选型域零改动：git diff/status 里 model-selection.ts 与 apps/ans-server 路径无变更
 *   C7 收口行链路：stepModelCheckLine 生成 → mergeFinalizeChecks 加 [run xxx] 标签
 *      （真跑夹具据此用 includes 判定，startsWith 会因 run 标签匹配不上）
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { initDatabase } from '../apps/worker-ant-desktop/src/main/database.js';
import {
  RETRY_UPGRADE,
  STEP_TIERS,
  STEP_TIER_RANK,
  MECHANICAL_TOOLS,
  routeStepModel,
  classifyStepKind,
  createStepRoutedModel,
  appendStepModelRecord,
  readStepModelsRecord,
  stepModelCheckLine,
  stepCostCny,
  STEP_MODELS_MULTI_TIER_SQL,
  STEP_MODELS_EVENT_SQL,
  type StepRouteRecord,
  type StepTierModelSpec,
} from '../apps/worker-ant-desktop/src/main/core/step-model-router.js';
import { mergeFinalizeChecks } from '../apps/worker-ant-desktop/src/main/core/run-trace.js';

let pass = 0;
let fail = 0;
function ok(cond: boolean, label: string, detail?: string): void {
  if (cond) { pass++; console.log(`  ok ${label}${detail ? ` — ${detail}` : ''}`); }
  else { fail++; console.error(`  FAIL ${label}${detail ? ` — ${detail}` : ''}`); }
}

const ROOT = path.join(__dirname, '..');
const readSrc = (p: string): string => fs.readFileSync(path.join(ROOT, p), 'utf-8');
const executorSrc = readSrc('apps/worker-ant-desktop/src/main/core/agent-executor.ts');
const routerSrc = readSrc('apps/worker-ant-desktop/src/main/core/step-model-router.ts');
const eventBusSrc = readSrc('apps/worker-ant-desktop/src/main/core/event-bus.ts');

// ── C1 模块在位且被引用（判据 1 原文）────────────────────────────────────────────────────────
console.log('\nC1 模块在位且被引用');
{
  // zx_20261209_1 S4 收口（R-75a）：接线层从执行体抽到 `exec-step-routing.ts`——
  //   「模块在位/两分支接线/工厂真调用」这三条按**新落点**重定向（更强：执行体只留调用，
  //   工厂/mapper 必须真在接线模块里，不能只 import 不用）。
  const wiringSrc = readSrc('apps/worker-ant-desktop/src/main/core/exec-step-routing.ts');
  ok(executorSrc.includes('exec-step-routing'), 'agent-executor.ts 引接线模块 exec-step-routing ≥1 处');
  ok(wiringSrc.includes('step-model-router'), '接线模块引 step-model-router（判据 1 的“模块被引用”在新落点）');
  const wired = (executorSrc.match(/model: routedStepModel\b/g) ?? []).length;
  ok(wired === 2, '两分支接线（legacy + stepped 各一次 model: routedStepModel）', `实测 ${wired} 处`);
  ok(executorSrc.includes('wireStepRoutedModel(') && wiringSrc.includes('createStepRoutedModel('),
    '包装器工厂被真调用（执行体调接线函数；工厂真调用在接线模块内）');
  const proSpec = (executorSrc.match(/model: provider\.chat\(modelName\)/g) ?? []).length;
  const proSpecWiring = (wiringSrc.match(/provider\.chat\(opts\.modelName\)/g) ?? []).length;
  ok(proSpec === 0 && proSpecWiring === 1,
    'provider.chat(modelName) 只剩 pro 档接线一处（已随接线层搬入 exec-step-routing，无旁路漏接）',
    `执行体 ${proSpec} 处 / 接线模块 ${proSpecWiring} 处`);
  ok(eventBusSrc.includes("'task.step_model'"), '事件类型 task.step_model 进 EventType 联合');
  ok(/'task\.step_model':\s*\{\s*aggregate_type: 'task'/.test(eventBusSrc), '聚合映射表同步在册（缺映射=事件不落库的静默坑）');
}

// ── C2 重试升档可机检 + 单调（判据 2 原文：单测断言重试档位不低于原步）───────────────────────
console.log('\nC2 重试升档（RETRY_UPGRADE 单调性单测）');
{
  const hits = routerSrc.split('\n').filter((l) => l.includes('RETRY_UPGRADE')).length;
  ok(hits >= 1, 'RETRY_UPGRADE 在 step-model-router.ts ≥1 处（判据 2 原文）', `${hits} 处`);
  ok(STEP_TIERS.length === 2, '两档起步（flash/pro，不预设三档以上）', STEP_TIERS.join('/'));
  for (const t of STEP_TIERS) {
    const upgraded = RETRY_UPGRADE[t];
    const monotonic = STEP_TIER_RANK[upgraded] >= STEP_TIER_RANK[t];
    ok(monotonic, `RETRY_UPGRADE.${t} → ${upgraded} 档位不低于原步`, `rank ${STEP_TIER_RANK[t]} → ${STEP_TIER_RANK[upgraded]}`);
  }
  const d1 = routeStepModel({ mechanical: true, attempt: 2 });
  ok(d1.tier === 'pro' && d1.reason === 'retry_upgrade' && d1.upgraded, 'flash 步重试 → pro（升档）', JSON.stringify(d1));
  const d2 = routeStepModel({ mechanical: false, attempt: 2 });
  ok(d2.tier === 'pro' && !d2.upgraded, 'pro 步重试 → pro（封顶，不低于原步）', JSON.stringify(d2));
  const d3 = routeStepModel({ mechanical: true, attempt: 1 });
  ok(d3.tier === 'flash' && !d3.upgraded, '首试机械步 → flash（不升档）', JSON.stringify(d3));
  const d4 = routeStepModel({ mechanical: false, attempt: 1 });
  ok(d4.tier === 'pro', '首试难步 → pro', JSON.stringify(d4));
}

// ── C3 步分类真实现 ───────────────────────────────────────────────────────────────────────────
console.log('\nC3 步分类（classifyStepKind 真跑）');
type PromptMsg = { role: string; content: unknown };
const userMsg = (text: string): PromptMsg => ({ role: 'user', content: [{ type: 'text', text }] });
const toolCallMsg = (names: string[]): PromptMsg => ({
  role: 'assistant',
  content: names.map((n, i) => ({ type: 'tool-call', toolCallId: `c${i}`, toolName: n, args: {} })),
});
const toolResultMsg = (name: string): PromptMsg => ({
  role: 'tool',
  content: [{ type: 'tool-result', toolCallId: 'c0', toolName: name, result: 'ok' }],
});
{
  const first = [userMsg('任务：读文件并汇总')];
  ok(classifyStepKind(first as never).mechanical === false, '无工具史 ⇒ 首步按难步（拆解/方案起步）');
  const chain = [userMsg('读'), toolCallMsg(['read_file']), toolResultMsg('read_file'), toolCallMsg(['list_files', 'search_content']), toolResultMsg('list_files')];
  const c1 = classifyStepKind(chain as never);
  ok(c1.mechanical === true && c1.signal === 'list_files,search_content', '上一步全只读工具 ⇒ 机械步', c1.signal);
  const write = [userMsg('读'), toolCallMsg(['read_file']), toolResultMsg('read_file'), toolCallMsg(['write_file']), toolResultMsg('write_file')];
  const c2 = classifyStepKind(write as never);
  ok(c2.mechanical === false && c2.signal === 'write_file', '白名单外工具 ⇒ 难步（写/执行/裁决）', c2.signal);
  const bashStep = [userMsg('x'), toolCallMsg(['bash']), toolResultMsg('bash')];
  ok(classifyStepKind(bashStep as never).mechanical === false, 'bash 刻意不在白名单（能写文件/跑构建，按难步 fail-safe）');
  ok(MECHANICAL_TOOLS.has('read_file') && MECHANICAL_TOOLS.has('search_content'), '只读白名单含 read_file/search_content');
}

// ── C4 包装器真跑（桩模型 + 真结算）──（tsx 以 cjs 转译 scripts/，await 收进异步 IIFE）
console.log('\nC4 包装器委派、结算与落账（真库）');
void (async (): Promise<void> => {
interface FakeCall { name: string; prompts: unknown[] }
function fakeTierModel(name: string, calls: FakeCall[]): { spec: StepTierModelSpec; model: never } {
  const spec: StepTierModelSpec = {
    model: {
      provider: `fake.${name}`,
      modelId: name,
      specificationVersion: 'v1',
      defaultObjectGenerationMode: 'tool',
      doGenerate: async () => { throw new Error('not used'); },
      doStream: async (options: { prompt: unknown }) => {
        calls.push({ name, prompts: [options.prompt] });
        const chunks: Array<{ type: string; textDelta?: string; usage?: { promptTokens: number; completionTokens: number }; finishReason?: string }> = [
          { type: 'stream-start' },
          { type: 'text-delta', textDelta: '你好' },
          { type: 'finish', finishReason: 'stop', usage: { promptTokens: 1000, completionTokens: 500 } },
        ];
        const stream = new ReadableStream<unknown>({
          start(c) { for (const ch of chunks) c.enqueue(ch); c.close(); },
        });
        return { stream } as never;
      },
    } as never,
    name,
    price: { input: 3, output: 15 },
  };
  return { spec, model: spec.model };
}

const dataDir = fs.mkdtempSync(path.join(path.join(ROOT, 'data'), 'tmp_s4_rr_'));
  const db = initDatabase(dataDir);
  const proCalls: FakeCall[] = [];
  const flashCalls: FakeCall[] = [];
  const pro = fakeTierModel('glm-5.3-pro', proCalls);
  const flash = fakeTierModel('deepseek-v4-flash', flashCalls);
  const decisions: StepRouteRecord[] = [];
  const handle = createStepRoutedModel({
    pro: { ...pro.spec, name: 'glm-5.3-pro' } as StepTierModelSpec & { model: never; name: string },
    flash: flash.spec,
    cnyFactorOf: () => 7,
    onDecision: (rec) => decisions.push(rec),
  });

  // 第 1 步：首步（无工具史）→ pro
  const p1 = [userMsg('任务')] as never;
  // ⚠ 每次调用都必须**消费流**——TransformStream 的 transform 只在读流时跑，
  //   不消费 ⇒ finish 分片不被观测 ⇒ 不结算（生产里 runLegacyStream/runSteppedStream 恒消费 fullStream）。
  const consume = async (r: unknown): Promise<string[]> => {
    const out: string[] = [];
    for await (const ch of (r as { stream: ReadableStream<{ type: string; textDelta?: string }> }).stream) {
      if ((ch as { type: string }).type === 'text-delta') out.push(String((ch as { textDelta?: string }).textDelta));
    }
    return out;
  };
  const chunks = await consume(await handle.model.doStream({ prompt: p1 } as never));
  ok(chunks.length === 1 && chunks[0] === '你好', '包装器透传流分片（不吞不改）', chunks.join(''));
  ok(proCalls.length === 1 && flashCalls.length === 0, '第 1 步（首步/难步）委派 pro 档');
  ok(decisions[0]?.step === 1 && decisions[0]?.tier === 'pro' && decisions[0]?.attempt === 1 && decisions[0]?.reason === 'hard_default', '第 1 步结算记录', JSON.stringify(decisions[0]));

  // 第 2 步：上一步 read_file（只读）→ flash
  const p2 = [userMsg('任务'), toolCallMsg(['read_file']), toolResultMsg('read_file')] as never;
  await consume(await handle.model.doStream({ prompt: p2 } as never));
  ok(flashCalls.length === 1, '第 2 步（只读链续）委派 flash 档');
  const rec2 = decisions[1];
  ok(rec2?.step === 2 && rec2?.tier === 'flash' && rec2?.reason === 'mechanical', '第 2 步结算（机械步 flash）', JSON.stringify(rec2));
  // 成本：pt=1000, ct=500, price in=3 out=15 USD/1k, 汇率 7 ⇒ (1000/1000*3 + 500/1000*15)*7 = 73.5
  ok(rec2?.cost === 73.5, '步成本按档位价格换算（CNY）', `cost=${rec2?.cost}`);
  ok(rec2?.promptTokens === 1000 && rec2?.completionTokens === 500, '用量取自 finish 分片');

  // 第 3 步：同 prompt 再调 = SDK 层重试 ⇒ 升档（flash → pro，不低于原步）
  await consume(await handle.model.doStream({ prompt: p2 } as never));
  ok(proCalls.length === 2, '重试（同签名）委派升档后的 pro 档');
  const rec3 = decisions[2];
  ok(rec3?.attempt === 2 && rec3?.reason === 'retry_upgrade' && rec3?.upgraded === true && rec3?.tier === 'pro', '重试升档结算', JSON.stringify(rec3));
  ok(STEP_TIER_RANK[rec3?.tier ?? 'flash'] >= STEP_TIER_RANK['flash'], '重试步档位 ≥ 原步档位（flash → pro 实测）');

  // flash 回落：flash 档无模型 ⇒ 该步实际走 pro，fellBack 如实记
  const decisionsFb: StepRouteRecord[] = [];
  const handleFb = createStepRoutedModel({
    pro: { ...pro.spec, name: 'glm-5.3-pro' } as StepTierModelSpec & { model: never; name: string },
    flash: { model: null, name: null, price: null },
    onDecision: (rec) => decisionsFb.push(rec),
  });
  await consume(await handleFb.model.doStream({ prompt: p2 } as never));
  const recFb = decisionsFb[0];
  ok(recFb?.tier === 'pro' && recFb?.fellBack === true && recFb?.model === 'glm-5.3-pro', 'flash 不可得 ⇒ 回落 pro，fellBack 如实记（不编 flash）', JSON.stringify(recFb));

  // 真库落账 + 读回
  const projectId = 's4-rr';
  db.prepare("INSERT INTO wa_projects (id, name, description, working_dir, status, sandbox_mode) VALUES (?, ?, ?, ?, 'active', 'off')")
    .run(projectId, 'S4 回归夹具', '受控回归，不产出真实交付', dataDir);
  const mkTask = (id: string, ctx: Record<string, unknown>): void => {
    db.prepare("INSERT INTO wa_tasks (id, project_id, title, description, acceptance_criteria, status, source, context_json) VALUES (?, ?, ?, ?, ?, 'running', 'rr', ?)")
      .run(id, projectId, `[S4] ${id}`, '步级模型路由落账夹具', '落账可回查', JSON.stringify(ctx));
  };
  mkTask('s4-rr-task-a', {});
  appendStepModelRecord(db, 's4-rr-task-a', { ...rec2!, runId: 'rr-run-1' }, { flashModel: 'deepseek-v4-flash' });
  appendStepModelRecord(db, 's4-rr-task-a', { ...rec3!, runId: 'rr-run-1' }, { flashModel: 'deepseek-v4-flash' });
  const back = readStepModelsRecord(db, 's4-rr-task-a');
  ok(back?.steps.length === 2 && back.flashModel === 'deepseek-v4-flash' && back.tiers === 2, 'context_json.step_models 落真库并可读回', `${back?.steps.length} 步`);
  const line = stepModelCheckLine(db, 's4-rr-task-a');
  ok(!!line && line.startsWith('[INFO] 步级模型：flash 1 / pro 1') && line.includes('重试升档 1 步'), '收口行结构与 S3 [INFO] 行同款', line ?? 'null');
  // 事件流查询 SQL 对真表跑（手插一笔——测的是查询形状与列名，不是伪造证据）
  db.prepare("INSERT INTO wa_event_log (event_id, event_type, aggregate_type, aggregate_id, aggregate_version, payload, metadata, occurred_at) VALUES (?, 'task.step_model', 'task', ?, 1, ?, '{}', ?)")
    .run(crypto.randomUUID(), 's4-rr-task-a', JSON.stringify({ ...rec2!, runId: 'rr-run-1' }), new Date().toISOString());
  const evRows = db.prepare(STEP_MODELS_EVENT_SQL).all('s4-rr-task-a') as Array<{ event_type?: string; step?: number; tier?: string; model?: string }>;
  ok(evRows.length === 1 && evRows[0]?.event_type === 'task.step_model' && evRows[0]?.tier === 'flash' && evRows[0]?.model === 'deepseek-v4-flash', '事件流逐笔可查（wa_event_log + STEP_MODELS_EVENT_SQL 真跑）', JSON.stringify(evRows[0]));

  // ── C5 多档占比 SQL 复算（判据 4 原文：从既有账复算）─────────────────────────────────────
  console.log('\nC5 多档占比 SQL 复算');
  mkTask('s4-rr-task-b', {});
  appendStepModelRecord(db, 's4-rr-task-b', { ...recFb!, runId: 'rr-run-2' }, { flashModel: null }); // 单档（pro 回落）
  const agg = db.prepare(STEP_MODELS_MULTI_TIER_SQL).get() as { tasks_with_steps?: number; tasks_multi_tier?: number };
  ok(agg?.tasks_with_steps === 2 && agg?.tasks_multi_tier === 1, '≥2 档任务占比可 SQL 复算（2 任务中 1 个多档；fellBack 不虚增档位）', JSON.stringify(agg));
  // JS 侧同尺互证：task-a 2 档 / task-b 1 档
  const jsMulti = ['s4-rr-task-a', 's4-rr-task-b'].filter((id) => new Set((readStepModelsRecord(db, id)?.steps ?? []).map((s) => s.tier)).size >= 2).length;
  ok(jsMulti === agg?.tasks_multi_tier, 'JS 汇总与 SQL 复算同值（同一本账两把算尺）', `${jsMulti}`);

  // stepCostCny 未知价 ⇒ null（不编 0）
  ok(stepCostCny({ promptTokens: 10, completionTokens: 10 }, { input: null, output: null }, () => 1, 'm') === null, '价格未知 ⇒ cost null（不补 0）');

  // ── C7 收口行链路（S3 口径：生成 → mergeFinalizeChecks 加 run 标签 → 落 finalize_checks）──────
  console.log('\nC7 收口行生成与 run 标签');
  const lineC7 = stepModelCheckLine(db, 's4-rr-task-a');
  ok(!!lineC7 && lineC7.startsWith('[INFO] 步级模型'), 'stepModelCheckLine 生成 [INFO] 步级模型 行（读 context_json.step_models 同源）', lineC7 ?? 'null');
  ok(!!lineC7 && lineC7.includes('flash 1 / pro 1'), '行含 flash 1 / pro 1（与 C4 落的两步账一致）', lineC7 ?? 'null');
  const taggedC7 = mergeFinalizeChecks([], [lineC7 ?? ''], '08265ce1-fdea-43dd-9d2e-f38a46858687');
  ok(taggedC7.length === 1 && taggedC7[0].includes('[run 08265ce1]') && taggedC7[0].includes('步级模型'),
    'mergeFinalizeChecks 加 [run xxx] 标签（真跑夹具判定须用 includes 而非 startsWith 的依据）', taggedC7[0] ?? '[]');

  fs.rmSync(dataDir, { recursive: true, force: true });

  // ── C6 选型域与步级路由解耦（判据 5 的**可跨轮复现**形态）────────────────────────────────────
  // zx_20261213_4 B6 就地改钉：旧实现读**当前工作树**的 `git diff/status`，断言"model-selection.ts /
  //   apps/ans-server 零改动"——那是**本轮里程碑的一次性事实**，换到下一轮任何合法改动都会把它判红
  //   （承 auto-memory「断言里不得写只为下一轮的字面量」；本次真标本：zx_20261213_4 B2 合法修改
  //   model-selection.ts 与 ans-server，套件 41/1 假红）。改为钉**结构事实**：步级路由不 import、
  //   不写选型域；选型记录的唯一写口仍在 exec-model-select.ts。两侧标本，跨轮恒真。
  console.log('\nC6 选型域与步级路由解耦');
  const stepRouterSrc = fs.readFileSync(path.join(ROOT, 'apps/worker-ant-desktop/src/main/core/step-model-router.ts'), 'utf-8');
  const execSelSrc = fs.readFileSync(path.join(ROOT, 'apps/worker-ant-desktop/src/main/core/exec-model-select.ts'), 'utf-8');
  ok(!/from '\.\/model-selection/.test(stepRouterSrc) && !stepRouterSrc.includes('model_selection'),
    '步级路由不依赖、也不写选型域（解耦结构事实，不读工作树）',
    `import=${/from '\.\/model-selection/.test(stepRouterSrc)} · 写键=${stepRouterSrc.includes('model_selection')}`);
  ok(execSelSrc.includes('model_selection'), '选型记录的唯一写口仍在 exec-model-select.ts（另一侧标本）', 'model_selection 在场');

  console.log(`\n—— rr_zx_20261209_1_s4：${pass} 通过 / ${fail} 失败 ——`);
  if (fail > 0) process.exitCode = 1;
})();
