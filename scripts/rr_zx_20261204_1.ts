/**
 * zx_20261204_1 「度·账」受控回归。
 *
 * 分组（与方案 §4 批次一一对应）：
 *   S1 度：项目知识全景输入指纹（输入未变不调 LLM）
 *   S2 闸：巩固空转闸（六类候选全 0 ⇒ 跳过 LLM 密集 Phase）
 *   S3 止：无解候选「已检查」标记（下一轮不再命中）
 *   S4 账：向量 token 真记账
 *   S5 账：辅助 LLM 统一记账（endpoint_id='aux-llm'）
 *
 * 纪律：直引生产实现；两只标本（未变/变了、有活/无活、有 usage/无 usage）；静态接线按符号钉；
 *   build 由 checkBuildPins 派生核对。
 */
import path from 'node:path';
import fs from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { checkBuildPins, buildNotOlderThan } from './lib/rr-pins.js';
import {
  panoramaFingerprint, panoramaNeedsRebuild, readPanoramaFingerprint,
} from '../apps/worker-ant-desktop/src/main/core/memory-panorama.js';
import {
  countConsolidationWork, hasLlmWork, noConsolidationWork,
  buildApplicabilityContext, beliefTaskCheckedPatch,
} from '../apps/worker-ant-desktop/src/main/core/memory-consolidation-gate.js';
import { embeddingTokensFromResponse, reportEmbeddingUsage } from '../apps/worker-ant-desktop/src/main/core/embedding-usage.js';
import { auxTokensFromUsage, reportAuxLlmUsage } from '../apps/worker-ant-desktop/src/main/core/aux-llm-usage.js';

let pass = 0;
let fail = 0;
function ok(cond: boolean, label: string, detail?: string): void {
  if (cond) { pass++; console.log(`  ok ${label}${detail ? ` — ${detail}` : ''}`); }
  else { fail++; console.error(`  FAIL ${label}${detail ? ` — ${detail}` : ''}`); }
}
function eq(actual: unknown, expect: unknown, label: string): void {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expect);
  ok(a === e, label, `${a} vs ${e}`);
}

const root = path.join(__dirname, '..');
const A = 'apps/worker-ant-desktop';
const SELF = path.basename(__filename).replace(/\.ts$/, '');
const tick = () => new Promise<void>((r) => setTimeout(r, 0));

type AnyDb = {
  prepare(sql: string): { get(...a: unknown[]): unknown; all(...a: unknown[]): unknown[]; run(...a: unknown[]): unknown };
  exec(sql: string): void;
};

function sectionS1(): void {
  console.log('\n【S1】项目知识全景输入指纹');
  const rows = [
    { memory_type: 'semantic', content: '规则甲' },
    { memory_type: 'procedural', content: '步骤乙' },
  ];
  const fp1 = panoramaFingerprint(rows, '材料');
  eq(panoramaFingerprint(rows, '材料'), fp1, 'S1-1 同输入 ⇒ 同指纹');
  ok(panoramaFingerprint(rows, '材料2') !== fp1, 'S1-2 旁证材料变 ⇒ 指纹变');
  ok(panoramaFingerprint([...rows, { memory_type: 'semantic', content: '新条目' }], '材料') !== fp1, 'S1-3 候选记忆变 ⇒ 指纹变');

  eq(panoramaNeedsRebuild(null, fp1), true, 'S1-4 无现存行 ⇒ 重算');
  eq(panoramaNeedsRebuild({ content: '旧正文', fingerprint: fp1 }, fp1), false, '★ S1-5 指纹同且正文在 ⇒ 不重算（0→1 的「跳过」）');
  eq(panoramaNeedsRebuild({ content: '旧正文', fingerprint: 'other' }, fp1), true, 'S1-6 指纹异 ⇒ 重算');
  eq(panoramaNeedsRebuild({ content: '', fingerprint: fp1 }, fp1), true, 'S1-7 无正文 ⇒ 重算');

  eq(readPanoramaFingerprint('{"synthesis_fingerprint":"abc"}'), 'abc', 'S1-8 读指纹');
  eq(readPanoramaFingerprint('not-json'), null, 'S1-9 坏 JSON ⇒ null（不猜）');
  eq(readPanoramaFingerprint('{}'), null, 'S1-10 缺键 ⇒ null');

  const mmSrc = fs.readFileSync(path.join(root, A, 'src/main/core/memory-manager.ts'), 'utf-8');
  ok(mmSrc.includes('panoramaFingerprint(memories, materialsText)') && mmSrc.includes('panoramaNeedsRebuild('),
    'S1-11 全景方法真调指纹与重算判据（接线在册）');
}

function sectionS2(): void {
  console.log('\n【S2】巩固空转闸');
  eq(hasLlmWork(noConsolidationWork()), false, 'S2-1 六类全 0 ⇒ 无活（跳过）');
  // zx_20261204_2 S6：panorama 已退役（缺全景不再拉高 LLM 工作），故它不在“有活”名单里。
  const keys = ['conflicts', 'abstractionCandidates', 'proceduralCandidates', 'applicabilityCandidates', 'beliefTasks'] as const;
  for (const k of keys) {
    const c = { ...noConsolidationWork(), [k]: 1 };
    eq(hasLlmWork(c), true, `S2-2 ${k}=1 ⇒ 有活（值从 0 变 1）`);
  }
  eq(hasLlmWork({ ...noConsolidationWork(), panoramaMissing: 1 }), false, 'S2-2b panoramaMissing=1 ⇒ 不再算有活（S6 退役）');

  const d = new DatabaseSync(':memory:') as unknown as AnyDb;
  d.exec(`
    CREATE TABLE wa_memories (
      id TEXT PRIMARY KEY, project_id TEXT, content TEXT,
      memory_type TEXT DEFAULT 'episodic', importance REAL DEFAULT 0.5,
      success_count INTEGER DEFAULT 0, context_json TEXT DEFAULT '{}',
      created_at TEXT DEFAULT (datetime('now')), updated_at TEXT
    );
    CREATE TABLE wa_tasks (
      id TEXT PRIMARY KEY, project_id TEXT, status TEXT, context_json TEXT DEFAULT '{}'
    );
  `);
  const db = d as never;
  const empty = countConsolidationWork(db, ['p1']);
  eq(empty, noConsolidationWork(), 'S2-3 空库 ⇒ 六类全 0（不补造）');

  const insMem = d.prepare(`INSERT INTO wa_memories (id, project_id, content, memory_type, importance, success_count, context_json, updated_at)
    VALUES (?, 'p1', ?, ?, ?, ?, ?, datetime('now'))`);
  insMem.run('c1', '冲突甲', 'semantic', 0.1, 0, '{"conflict_flag":true,"conflict_with":"x"}');
  insMem.run('a1', '情景乙', 'episodic', 0.1, 3, '{}');
  insMem.run('pr1', '程序丙', 'procedural', 0.1, 3, '{}');
  insMem.run('ap1', '语义丁', 'semantic', 0.7, 0, '{}');
  d.prepare("INSERT INTO wa_tasks (id, project_id, status, context_json) VALUES ('t1','p1','failed','{}')").run();

  const before = countConsolidationWork(db, ['p1']);
  eq(before.conflicts, 1, 'S2-4 冲突候选 1（0→1）');
  eq(before.abstractionCandidates, 1, 'S2-5 抽象候选 1');
  eq(before.proceduralCandidates, 1, 'S2-6 技能候选 1');
  eq(before.applicabilityCandidates, 1, 'S2-7 缘起条件候选 1');
  eq(before.beliefTasks, 1, 'S2-8 信念候选 1');
  eq(before.panoramaMissing, 1, 'S2-9 有候选但无全景 ⇒ 缺 1');
  eq(hasLlmWork(before), true, 'S2-10 任一候选 >0 ⇒ 跑 LLM Phase');

  insMem.run('pan1', '全景', 'panorama', 0.8, 0, '{}');

  // 逐类落「已检查/已处理」标记后，对应计数回到 0（S3 的止 + S2 的空转闭环）。
  d.prepare("UPDATE wa_memories SET context_json='{}' WHERE id='c1'").run();
  d.prepare(`UPDATE wa_memories SET context_json='{"abstracted":true}' WHERE id='a1'`).run();
  d.prepare(`UPDATE wa_memories SET context_json='{"skill_compiled":true}' WHERE id='pr1'`).run();
  d.prepare('UPDATE wa_memories SET context_json=? WHERE id=?')
    .run(JSON.stringify({ applicability: buildApplicabilityContext([], 'stable', '2026-12-04T00:00:00.000Z') }), 'ap1');
  d.prepare('UPDATE wa_tasks SET context_json=? WHERE id=?')
    .run(JSON.stringify(beliefTaskCheckedPatch(false, 'no_belief')), 't1');

  const after = countConsolidationWork(db, ['p1']);
  eq(after, noConsolidationWork(), 'S2-11 全部标记后 ⇒ 六类归 0（下一轮可跳过）');
  eq(hasLlmWork(after), false, 'S2-12 空转闸关闭');

  const jobsSrc = fs.readFileSync(path.join(root, A, 'src/main/core/jobs/index.ts'), 'utf-8');
  ok(jobsSrc.includes('countConsolidationWork(') && jobsSrc.includes('hasLlmWork(') && jobsSrc.includes('if (llmWork)'),
    'S2-13 巩固作业真接空转闸（判据 + 六个 if (llmWork)）');
  ok(!jobsSrc.includes('synthesizeProjectKnowledge('), 'S2-14 巩固作业不再调 panorama（zx_20261204_2 S6 退役）');
}

function sectionS3(): void {
  console.log('\n【S3】无解候选的「已检查」标记');
  const noConditions = buildApplicabilityContext([], 'stable', '2026-12-04T00:00:00.000Z');
  eq(noConditions.conditions, [], 'S3-1 无条件下 conditions 为空');
  eq(noConditions.no_conditions, true, 'S3-2 无条件下落 no_conditions 标记');
  eq(buildApplicabilityContext(['需要 Node 22'], 'stable', 'x').no_conditions, undefined, 'S3-3 有条件 ⇒ 不落 no_conditions');
  eq(buildApplicabilityContext([], 'volatile', 'x').no_conditions, undefined, 'S3-4 volatile ⇒ 不算无解');

  eq(beliefTaskCheckedPatch(false, 'no_belief'), { limiting_belief_extracted: true, limiting_belief_found: false, limiting_belief_checked_reason: 'no_belief' },
    'S3-5 「没找到」也落 extracted 标记');
  eq(beliefTaskCheckedPatch(true), { limiting_belief_extracted: true, limiting_belief_found: true }, 'S3-6 「找到」落 found=true');

  const mmSrc = fs.readFileSync(path.join(root, A, 'src/main/core/memory-manager.ts'), 'utf-8');
  const gateSrc = fs.readFileSync(path.join(root, A, 'src/main/core/memory-consolidation-gate.ts'), 'utf-8');
  ok(mmSrc.includes('buildApplicabilityContext(') && mmSrc.includes('markBeliefTaskChecked(') && gateSrc.includes('beliefTaskCheckedPatch('),
    'S3-7 两个无解分支都接标记构造器（接线在册）');
}

async function sectionS4(): Promise<void> {
  console.log('\n【S4】向量 token 真记账');
  eq(embeddingTokensFromResponse({ usage: { prompt_tokens: 42 } }), 42, 'S4-1 OpenAI 形状 usage.prompt_tokens');
  eq(embeddingTokensFromResponse({ prompt_eval_count: 7 }), 7, 'S4-2 Ollama 形状 prompt_eval_count');
  eq(embeddingTokensFromResponse({ usage: { total_tokens: 9 } }), 9, 'S4-3 只有 total_tokens');
  eq(embeddingTokensFromResponse({}), 0, 'S4-4 无 usage ⇒ 0（不估）');
  eq(embeddingTokensFromResponse({ usage: { prompt_tokens: -3 } }), 0, 'S4-5 负数 ⇒ 0');

  const posts: Array<{ p: string; b: Record<string, unknown> }> = [];
  const client = { post: async (p: string, b: unknown) => { posts.push({ p, b: b as Record<string, unknown> }); return {}; } };
  reportEmbeddingUsage(client, 'nomic-embed', 42);
  await tick();
  eq(posts.length, 1, 'S4-6 一条调用 ⇒ 一条上报（0→1）');
  eq(posts[0]?.p, '/api/v1/billing/records', 'S4-7 上报路径');
  eq(posts[0]?.b.endpoint_id, 'memory-embed', 'S4-8 endpoint_id=memory-embed');
  eq(posts[0]?.b.tokens_in, 42, 'S4-9 tokens_in 为真值');
  eq(posts[0]?.b.tokens_out, 0, 'S4-10 tokens_out=0（向量无输出 token）');
  eq(posts[0]?.b.cost, 0, 'S4-11 cost=0（本地模型真实成本）');

  const j = fs.readFileSync(path.join(root, A, 'src/main/core/jobs/index.ts'), 'utf-8');
  ok(j.includes('reportEmbeddingUsage(ansClient, modelRef, embeddingTokensFromResponse(json))'),
    'S4-12 embed-memory 作业真上报（此前完全不上报）');
  const mm = fs.readFileSync(path.join(root, A, 'src/main/core/memory-manager.ts'), 'utf-8');
  ok(mm.includes('reportEmbeddingUsage(this.ansClient, modelRef, embeddingTokensFromResponse(json))'),
    'S4-13 _embedText 真取 token（不再写死 0）');
}

async function sectionS5(): Promise<void> {
  console.log('\n【S5】辅助 LLM 统一记账');
  eq(auxTokensFromUsage({ promptTokens: 10, completionTokens: 5 }), { tokensIn: 10, tokensOut: 5 }, 'S5-1 AI SDK v4 形状');
  eq(auxTokensFromUsage({ inputTokens: 3, outputTokens: 4 }), { tokensIn: 3, tokensOut: 4 }, 'S5-2 input/output 形状');
  eq(auxTokensFromUsage({ totalTokens: 8 }), { tokensIn: 8, tokensOut: 0 }, 'S5-3 只有 total ⇒ 记入 in（不臆造拆分）');
  eq(auxTokensFromUsage(undefined), { tokensIn: 0, tokensOut: 0 }, 'S5-4 无 usage ⇒ 0');

  const posts: Array<{ p: string; b: Record<string, unknown> }> = [];
  const client = { post: async (p: string, b: unknown) => { posts.push({ p, b: b as Record<string, unknown> }); return {}; } };
  reportAuxLlmUsage(client, 'deepseek-v4-flash', { promptTokens: 10, completionTokens: 5 }, 'p1');
  await tick();
  eq(posts.length, 1, 'S5-5 一条辅助调用 ⇒ 一条账（0→1）');
  eq(posts[0]?.b.endpoint_id, 'aux-llm', 'S5-6 endpoint_id=aux-llm（不冒名 agent-step）');
  eq(posts[0]?.b.tokens_in, 10, 'S5-7 tokens_in 真值');
  eq(posts[0]?.b.tokens_out, 5, 'S5-8 tokens_out 真值');
  eq(posts[0]?.b.project_id, 'p1', 'S5-9 project_id 透传');
  reportAuxLlmUsage(client, 'deepseek-v4-flash', { promptTokens: 0, completionTokens: 0 });
  await tick();
  eq(posts.length, 1, 'S5-10 token 全 0 ⇒ 不写空账');

  const files = [
    'memory-manager.ts', 'memory-consolidation.ts', 'memory-kg.ts', 'jobs/index.ts',
    'output-validator.ts', 'exec-acceptance.ts', 'agent-executor.ts',
    'project-brief-job.ts', 'self-evolve-propose-job.ts',
    'context-compaction-run.ts', 'intent-model-plan.ts', 'image-describe.ts',
  ];
  for (const f of files) {
    const src = fs.readFileSync(path.join(root, A, 'src/main/core', f), 'utf-8');
    // image-describe 只暴露 `reportUsage` 钩子（client 由调用方注入，模块本身不引入记账依赖）：
    //   记账真源仍在 agent-executor 的 `reportUsage:` 接线里，两处合起来才算接上。
    const wired = f === 'image-describe.ts'
      ? src.includes('reportUsage?.(')
      : src.includes('reportAuxLlm');
    ok(wired, `S5-11 ${f} 引用辅助记账（一处真源）`);
  }
  const aeSrc = fs.readFileSync(path.join(root, A, 'src/main/core/agent-executor.ts'), 'utf-8');
  ok(aeSrc.includes('reportUsage:') && aeSrc.includes('reportAuxLlmResult('),
    'S5-11b 视觉旁路：image-describe 回传 + agent-executor 记账（两跳都在）');
}

async function main(): Promise<void> {
  sectionS1();
  sectionS2();
  sectionS3();
  await sectionS4();
  await sectionS5();

  {
    checkBuildPins(ok, { distDir: path.join(root, A, 'dist') });
    const src = fs.readFileSync(path.join(root, A, 'src/main/core/agent-executor.ts'), 'utf-8');
    const m = /build:\s*'(zx_\d{8}(?:_\d+)?)'/.exec(src);
    const tag = m?.[1] ?? '';
    ok(buildNotOlderThan(tag, SELF.replace(/^rr_/, '')), 'build 不早于本套件轮次', `${tag} vs ${SELF}`);
    ok(fs.existsSync(path.join(root, 'plans/improve', `${SELF.replace(/^rr_/, '')}.md`)), '本轮方案文件在场');
  }

  console.log(`\n${pass} passed, ${fail} failed`);
  if (fail > 0) process.exitCode = 1;
}

main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
