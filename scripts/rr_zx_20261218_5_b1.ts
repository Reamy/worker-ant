/**
 * zx_20261218_5 B1 受控回归 —— 项目须知模型配额失败回退与人话报错（M-27）。
 *
 * 真事故（2026-12-18 12:48）：项目须知选中 deepseek-v4-pro（Ark 端点）返回
 *   `You have exceeded the weekly usage quota. It will reset at 2026-12-21 00:00:00 +0800 CST…`
 *   旧实现不换端点且直接透传英文；本套件直引真实现 `runProjectBriefInit`/`classifyBriefError` 两侧验证。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { checkBuildPins, stripKeepingLines } from './lib/rr-pins.js';
import {
  BRIEF_MAX_MODEL_ATTEMPTS,
  classifyBriefError,
  runProjectBriefInit,
} from '../apps/worker-ant-desktop/src/main/core/project-brief-job.js';
import {
  loadProjectBrief,
  saveBriefReady,
  type ProjectBrief,
} from '../apps/worker-ant-desktop/src/main/core/project-brief.js';

let pass = 0;
let fail = 0;
function ok(cond: boolean, label: string, detail?: string): void {
  if (cond) { pass++; console.log(`  ok ${label}${detail ? ` — ${detail}` : ''}`); }
  else { fail++; console.error(`  FAIL ${label}${detail ? ` — ${detail}` : ''}`); }
}
function eq(a: unknown, b: unknown, label: string): void {
  ok(JSON.stringify(a) === JSON.stringify(b), label, `${JSON.stringify(a)} = ${JSON.stringify(b)}`);
}

const GOOD_BRIEF: ProjectBrief = {
  summary: '演示项目', stack: ['TypeScript'], commands: [], entry_points: [], layout: [], conventions: [], gotchas: [],
};
const OLD_BRIEF: ProjectBrief = { ...GOOD_BRIEF, summary: '上一份成功须知' };
const QUOTA_MSG = 'Failed after 3 attempts. Last error: You have exceeded the weekly usage quota. It will reset at 2026-12-21 00:00:00 +0800 CST. We recommend upgrading your plan for more quota, or waiting for the reset. Request id: 0217';
const ARK_URL = 'https://ark.example/api/plan/v3';
const DS_URL = 'https://api.deepseek.example';
const OTHER_URL = 'https://other.example/v1';

function makeDb(): DatabaseSync {
  const db = new DatabaseSync(':memory:');
  db.exec(`
    CREATE TABLE wa_projects (id TEXT PRIMARY KEY, name TEXT, description TEXT DEFAULT '', working_dir TEXT DEFAULT '');
    CREATE TABLE wa_project_briefs (
      project_id TEXT PRIMARY KEY, status TEXT NOT NULL DEFAULT 'pending', brief_json TEXT NOT NULL DEFAULT '',
      source_hash TEXT NOT NULL DEFAULT '', error TEXT NOT NULL DEFAULT '', model TEXT NOT NULL DEFAULT '',
      tokens_in INTEGER NOT NULL DEFAULT 0, tokens_out INTEGER NOT NULL DEFAULT 0, trigger TEXT NOT NULL DEFAULT '',
      generated_at TEXT NOT NULL DEFAULT '', attempt_model TEXT NOT NULL DEFAULT '',
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
  `);
  return db;
}
const dbOf = (d: DatabaseSync): never => d as never;

function makeProject(db: DatabaseSync, id: string): string {
  const missing = path.join(os.tmpdir(), `rr-quota-missing-${id}-${Date.now()}`);
  db.prepare('INSERT INTO wa_projects (id, name, description, working_dir) VALUES (?,?,?,?)')
    .run(id, id, '描述即来源（用于项目须知生成）', missing);
  return missing;
}

function classifyTests(): void {
  console.log('\n【A】错误分类');
  const q = classifyBriefError(new Error(QUOTA_MSG));
  eq([q.kind, q.failover], ['quota', true], 'A1 周配额原文 ⇒ quota + failover');
  eq(q.resetAt, '2026-12-21 00:00:00 +0800 CST', 'A2 提取重置时刻');
  const t = classifyBriefError(Object.assign(new Error('The operation was aborted due to timeout'), { name: 'TimeoutError' }));
  eq([t.kind, t.failover], ['timeout', false], 'A3 超时 ⇒ timeout + 不换端点');
  eq([classifyBriefError(new Error('401 invalid api key')).kind, classifyBriefError(new Error('401 invalid api key')).failover], ['auth', true], 'A4 401 ⇒ auth + 可换');
  eq([classifyBriefError(new Error('429 Too Many Requests')).kind, classifyBriefError(new Error('429 Too Many Requests')).failover], ['rate_limit', true], 'A5 429 ⇒ rate_limit + 可换');
  eq([classifyBriefError(new Error('503 Service Unavailable')).kind, classifyBriefError(new Error('503 Service Unavailable')).failover], ['server', true], 'A6 503 ⇒ server + 可换');
  eq([classifyBriefError(new Error('fetch failed ECONNRESET')).kind, classifyBriefError(new Error('fetch failed ECONNRESET')).failover], ['network', true], 'A7 网络错 ⇒ network + 可换');
  eq([classifyBriefError(new Error('boom')).kind, classifyBriefError(new Error('boom')).failover], ['other', false], 'A8 未知错 ⇒ other + 不换');
}

async function main(): Promise<void> {
  console.log('== zx_20261218_5 B1: 项目须知模型配额失败回退与人话报错 ==');
  checkBuildPins(ok);
  classifyTests();

  console.log('\n【B】配额失败换端点成功');
  {
    const db = makeDb();
    makeProject(db, 'p1');
    const calls: Array<Record<string, unknown>> = [];
    const ans = {
      getOptimalModel: async (req: Record<string, unknown>) => {
        calls.push(req);
        const ex = new Set(Array.isArray(req.excludeUrls) ? req.excludeUrls.map(String) : []);
        if (!ex.has(ARK_URL)) return { url: ARK_URL, api_key: 'k-ark', model_name: 'deepseek-v4-pro' };
        if (!ex.has(DS_URL)) return { url: DS_URL, api_key: 'k-ds', model_name: 'deepseek-v4-flash' };
        throw new Error('NOT_FOUND');
      },
    };
    const genInputs: string[] = [];
    const gen = async (input: { model: string; prompt: string }) => {
      genInputs.push(input.model);
      if (input.model === 'deepseek-v4-pro') throw new Error(QUOTA_MSG);
      return { text: JSON.stringify(GOOD_BRIEF), usage: { promptTokens: 11, completionTokens: 22 } };
    };
    const r = await runProjectBriefInit({ db: dbOf(db), ansClient: ans as never, projectId: 'p1', trigger: 'manual', generate: gen });
    const row = loadProjectBrief(dbOf(db), 'p1')!;
    ok(r.ok && row.status === 'ready', 'B1 主选配额失败后换端点成功生成', row.error);
    eq(row.model, 'deepseek-v4-flash', 'B2 成功须知记录实际使用的回退模型');
    eq(genInputs, ['deepseek-v4-pro', 'deepseek-v4-flash'], 'B3 先后尝试主选与回退模型');
    ok(calls.length >= 2 && Array.isArray(calls[1]!.excludeUrls) && calls[1]!.excludeUrls.includes(ARK_URL),
      'B4 第二次选型带 excludeUrls（排除失败端点）', JSON.stringify(calls.map((c) => c.excludeUrls)));
    ok(Array.isArray(calls[0]!.excludeCapabilities) && calls[0]!.excludeCapabilities.includes('reasoning'),
      'B5 首轮选型仍保持缺省排除 reasoning 口径');
  }

  console.log('\n【C】全部候选均配额失败（旧须知保留 + 可读中文原因）');
  {
    const db = makeDb();
    makeProject(db, 'p2');
    saveBriefReady(dbOf(db), 'p2', {
      brief: OLD_BRIEF, sourceHash: 'old-hash', model: 'old-model', tokensIn: 1, tokensOut: 1, trigger: 'manual',
    });
    const seq = [
      { url: ARK_URL, api_key: 'k1', model_name: 'deepseek-v4-pro' },
      { url: DS_URL, api_key: 'k2', model_name: 'deepseek-v4-flash' },
      { url: OTHER_URL, api_key: 'k3', model_name: 'other-chat' },
    ];
    const ans = {
      getOptimalModel: async (req: Record<string, unknown>) => {
        const ex = new Set(Array.isArray(req.excludeUrls) ? req.excludeUrls.map(String) : []);
        return seq.find((s) => !ex.has(s.url));
      },
    };
    let genCount = 0;
    const gen = async () => { genCount++; throw new Error(QUOTA_MSG); };
    const r = await runProjectBriefInit({ db: dbOf(db), ansClient: ans as never, projectId: 'p2', trigger: 'manual', generate: gen });
    const row = loadProjectBrief(dbOf(db), 'p2')!;
    const reason = String(r.reason ?? '');
    ok(!r.ok && row.status === 'failed', 'C1 全部候选失败 ⇒ failed');
    ok(genCount <= BRIEF_MAX_MODEL_ATTEMPTS && genCount === BRIEF_MAX_MODEL_ATTEMPTS,
      `C2 最多尝试 ${BRIEF_MAX_MODEL_ATTEMPTS} 个候选端点（有界）`, `gen=${genCount}`);
    ok(reason.includes('配额已用尽') && reason.includes('2026-12-21 00:00:00 +0800 CST'),
      'C3 失败原因中文可读且含重置时刻', reason);
    ok(reason.includes('已尝试模型') && reason.includes('deepseek-v4-pro') && reason.includes('deepseek-v4-flash') && reason.includes('other-chat'),
      'C4 列出已尝试模型', reason);
    ok(reason.includes('已保留上一份成功须知'), 'C5 明说旧须知仍在');
    ok(row.brief?.summary === '上一份成功须知' && row.model === 'old-model',
      'C6 旧须知与成功模型未被覆盖（不丢认知）');
    ok(row.attemptModel.includes('deepseek-v4-pro') && row.attemptModel.includes('other-chat'),
      'C7 attempt_model 如实记本次尝试过的模型', row.attemptModel);
  }

  console.log('\n【D】超时与非可换错误不触发端点回退');
  {
    const db = makeDb();
    makeProject(db, 'p3');
    let sel = 0;
    let gen = 0;
    const ans = { getOptimalModel: async () => { sel++; return { url: ARK_URL, api_key: 'k', model_name: 'm-slow' }; } };
    const timeoutGen = async () => {
      gen++;
      throw Object.assign(new Error('The operation was aborted due to timeout'), { name: 'TimeoutError' });
    };
    const r = await runProjectBriefInit({ db: dbOf(db), ansClient: ans as never, projectId: 'p3', trigger: 'manual', generate: timeoutGen });
    ok(!r.ok && String(r.reason).includes('生成超时'), 'D1 超时仍转原超时文案', String(r.reason));
    eq([sel, gen], [1, 1], 'D2 超时不换端点（选型 1 次 / 生成 1 次）');
  }
  {
    const db = makeDb();
    makeProject(db, 'p4');
    let sel = 0;
    const ans = { getOptimalModel: async () => { sel++; return { url: ARK_URL, api_key: 'k', model_name: 'm-x' }; } };
    const r = await runProjectBriefInit({ db: dbOf(db), ansClient: ans as never, projectId: 'p4', trigger: 'manual', generate: async () => { throw new Error('boom-unknown'); } });
    ok(!r.ok && String(r.reason) === '生成失败：boom-unknown', 'D3 未知错误保持原「生成失败：」文案');
    eq(sel, 1, 'D4 未知错误不换端点');
  }

  console.log('\n【E】正常成功与既有选型兜底不变');
  {
    const db = makeDb();
    makeProject(db, 'p5');
    let sel = 0;
    const ans = { getOptimalModel: async () => { sel++; return { url: DS_URL, api_key: 'k', model_name: 'm-ok' }; } };
    const r = await runProjectBriefInit({ db: dbOf(db), ansClient: ans as never, projectId: 'p5', trigger: 'manual', generate: async () => ({ text: JSON.stringify(GOOD_BRIEF), usage: { promptTokens: 5, completionTokens: 6 } }) });
    const row = loadProjectBrief(dbOf(db), 'p5')!;
    ok(r.ok && row.status === 'ready' && row.model === 'm-ok' && row.attemptModel === 'm-ok', 'E1 正常成功链路不变');
    eq(sel, 1, 'E2 成功链路不额外调选型');
  }

  console.log('\n【F】静态接线');
  {
    const src = fs.readFileSync(path.join(__dirname, '../apps/worker-ant-desktop/src/main/core/project-brief-job.ts'), 'utf-8');
    const code = stripKeepingLines(src).join('\n');
    ok(code.includes('classifyBriefError') && code.includes('BRIEF_MAX_MODEL_ATTEMPTS'), 'F1 分类与有界尝试常量在册');
    ok(/auxModelRequest\(\{ strategy: 'balanced', allowReasoning \}\)/.test(code), 'F2 选型请求仍走 auxModelRequest 同一真源');
    ok(code.includes('excludeUrls') && code.includes('triedUrls'), 'F3 失败端点以 excludeUrls 排除');
    ok(code.includes('配额已用尽') && code.includes('已保留上一份成功须知'), 'F4 配额人话文案在册');
  }

  console.log(`\n[rr_zx_20261218_5_b1] ${pass} passed, ${fail} failed`);
  process.exit(fail === 0 ? 0 : 1);
}

void main();
