/**
 * zx_20261213_2 B3 受控回归：模型端点避让（F9）——冷却、成功即清、全避让回落。
 */
import fs from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { checkBuildPins } from './lib/rr-pins.js';
import {
  noteModelAvoid, readModelAvoid, clearModelAvoid,
  noteModelAvoidForTask, clearModelAvoidForTask, MODEL_AVOID_DEFAULT_MS, MODEL_AVOID_MAX,
} from '../apps/worker-ant-desktop/src/main/core/model-avoid.js';
import { matchOptimalModel } from '../apps/ans-server/src/services/resource-matcher.js';

let pass = 0;
let fail = 0;
function ok(cond: boolean, label: string, detail?: string): void {
  if (cond) { pass++; console.log(`  ok ${label}${detail ? ` — ${detail}` : ''}`); }
  else { fail++; console.error(`  FAIL ${label}${detail ? ` — ${detail}` : ''}`); }
}
const read = (p: string) => fs.readFileSync(p, 'utf8');

function main(): void {
  checkBuildPins(ok);

  console.log('\n【A】避让条目：冷却/覆盖/过期/封顶/清除');
  const t0 = 1_000_000;
  const a = noteModelAvoid({}, 'https://ark', t0, MODEL_AVOID_DEFAULT_MS);
  ok(a.length === 1 && a[0]!.until === t0 + MODEL_AVOID_DEFAULT_MS, 'A1 记一条 10 分钟冷却');
  const b = noteModelAvoid({ model_avoid_urls: a }, 'https://ark', t0 + 1000, MODEL_AVOID_DEFAULT_MS);
  ok(b.length === 1 && b[0]!.until === t0 + 1000 + MODEL_AVOID_DEFAULT_MS, 'A2 同 URL 覆盖不叠加');
  ok(readModelAvoid({ model_avoid_urls: a }, t0 + MODEL_AVOID_DEFAULT_MS + 1).length === 0, 'A3 到期自动不再避让');
  let many: ReturnType<typeof noteModelAvoid> = [];
  for (let i = 0; i < 8; i++) many = noteModelAvoid({ model_avoid_urls: many }, `u${i}`, t0, 60_000);
  ok(many.length === MODEL_AVOID_MAX, 'A4 最多 5 条', String(many.length));
  ok(clearModelAvoid({ model_avoid_urls: a }, 'https://ark', t0 + 1).length === 0, 'A5 成功即清除');
  ok(noteModelAvoid({}, 'https://ark', t0, 0).length === 0, 'A6 冷却 0 = 关闭避让');

  console.log('\n【B】落库助手（node:sqlite）');
  const db = new DatabaseSync(':memory:');
  db.exec(`CREATE TABLE wa_tasks (id TEXT PRIMARY KEY, context_json TEXT DEFAULT '{}');
           CREATE TABLE wa_settings (key TEXT PRIMARY KEY, value TEXT)`);
  db.prepare("INSERT INTO wa_tasks (id, context_json) VALUES ('t1','{}')").run();
  db.prepare("INSERT INTO wa_settings (key,value) VALUES ('engine.model_avoid_cooldown_sec','600')").run();
  noteModelAvoidForTask(db as never, 't1', 'https://ark', t0);
  const ctx1 = JSON.parse((db.prepare("SELECT context_json FROM wa_tasks WHERE id='t1'").get() as { context_json: string }).context_json);
  ok(readModelAvoid(ctx1, t0 + 1).includes('https://ark'), 'B1 abort 后写入避让');
  clearModelAvoidForTask(db as never, 't1', 'https://ark', t0 + 2);
  const ctx2 = JSON.parse((db.prepare("SELECT context_json FROM wa_tasks WHERE id='t1'").get() as { context_json: string }).context_json);
  ok(readModelAvoid(ctx2, t0 + 3).length === 0, 'B2 成功一步后清除');

  console.log('\n【C】ANS matcher：过滤避让，全避让回落');
  const mdb = new DatabaseSync(':memory:');
  mdb.exec(`
    CREATE TABLE ans_ai_providers (id TEXT PRIMARY KEY, name TEXT, base_url TEXT, status TEXT DEFAULT 'active', enabled INTEGER DEFAULT 1);
    CREATE TABLE ans_ai_models (id TEXT PRIMARY KEY, provider_id TEXT, name TEXT, capabilities TEXT DEFAULT '[]', context_window INTEGER, max_output_tokens INTEGER, input_price_per_1k REAL, output_price_per_1k REAL, status TEXT DEFAULT 'active', enabled INTEGER DEFAULT 1);
    CREATE TABLE ans_model_endpoints (id TEXT PRIMARY KEY, model_id TEXT, url TEXT, api_key_ref TEXT, priority INTEGER DEFAULT 0, weight REAL DEFAULT 1.0, status TEXT DEFAULT 'active', last_latency_ms INTEGER DEFAULT 0);
    INSERT INTO ans_ai_providers VALUES ('p1','bytedance','https://ark','active',1);
    INSERT INTO ans_ai_models VALUES ('m1','p1','glm-5.4','["chat"]',1000000,8192,0.01,0.02,'active',1);
    INSERT INTO ans_ai_models VALUES ('m2','p1','deepseek-chat','["chat"]',1000000,8192,0.001,0.002,'active',1);
    INSERT INTO ans_model_endpoints VALUES ('e1','m1','https://ark/v3','k',1,1.0,'active',0);
    INSERT INTO ans_model_endpoints VALUES ('e2','m2','https://api.deepseek.com','k',1,1.0,'active',0);
  `);
  const r1 = matchOptimalModel(mdb as never, { capabilities: ['chat'], excludeUrls: ['https://ark/v3'] });
  ok(r1.primary?.url === 'https://api.deepseek.com' && !r1.urlFallback, 'C1 避让端点被过滤', r1.primary?.url);
  const r2 = matchOptimalModel(mdb as never, { capabilities: ['chat'], excludeUrls: ['https://ark/v3', 'https://api.deepseek.com'] });
  ok(!!r2.primary && r2.urlFallback === true, 'C2 全避让时回落保可用并标 urlFallback', r2.primary?.url);

  console.log('\n【D】接线');
  const sel = read('apps/worker-ant-desktop/src/main/core/exec-model-select.ts');
  ok(sel.includes('excludeUrls') && sel.includes('readModelAvoid'), 'D1 选型带避让');
  const agent = read('apps/worker-ant-desktop/src/main/core/agent-executor.ts');
  ok(agent.includes('noteModelAvoidForTask(db, taskId, baseUrl)'), 'D2 watchdog abort 记避让');
  const step = read('apps/worker-ant-desktop/src/main/core/exec-step.ts');
  ok(step.includes('clearModelAvoidForTask(d.db, d.taskId, d.modelBaseUrl)'), 'D3 成功一步清避让');

  console.log(`\n汇总：${pass} 通过 / ${fail} 失败`);
  if (fail > 0) process.exit(1);
}

main();
