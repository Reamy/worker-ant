/**
 * zx_20261212_2 B12 受控回归：排除能力零命中时放宽回退（F9/F32）。
 *
 * 病根：辅助路请求 `excludeCapabilities:['reasoning']`；当池中没有非 reasoning 模型时
 *   matcher 直接 `matchFailed` ⇒ 预读/验收/内容校验全部 `no_model`，任务无法推进。
 * 修法：排除能力零命中时（缺省）放宽排除再选一次，显式标 `capabilityFallback='exclude'`
 *   并留 WARN；`allowExcludeFallback:false` 才保持硬排除。
 */
import fs from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { checkBuildPins } from './lib/rr-pins.js';
import { matchOptimalModel } from '../apps/ans-server/src/services/resource-matcher.js';

let pass = 0;
let fail = 0;
function ok(cond: boolean, label: string, detail?: string): void {
  if (cond) { pass++; console.log(`  ok ${label}${detail ? ` — ${detail}` : ''}`); }
  else { fail++; console.error(`  FAIL ${label}${detail ? ` — ${detail}` : ''}`); }
}

function makeDb(): InstanceType<typeof DatabaseSync> {
  const db = new DatabaseSync(':memory:');
  db.exec(`
    CREATE TABLE ans_ai_providers (id TEXT PRIMARY KEY, name TEXT, base_url TEXT, status TEXT DEFAULT 'active', enabled INTEGER DEFAULT 1);
    CREATE TABLE ans_ai_models (id TEXT PRIMARY KEY, provider_id TEXT, name TEXT, capabilities TEXT DEFAULT '[]', context_window INTEGER, max_output_tokens INTEGER, input_price_per_1k REAL, output_price_per_1k REAL, status TEXT DEFAULT 'active', enabled INTEGER DEFAULT 1);
    CREATE TABLE ans_model_endpoints (id TEXT PRIMARY KEY, model_id TEXT, url TEXT, api_key_ref TEXT, priority INTEGER DEFAULT 0, weight REAL DEFAULT 1.0, status TEXT DEFAULT 'active', last_latency_ms INTEGER DEFAULT 0);
  `);
  db.exec(`INSERT INTO ans_ai_providers VALUES ('p1','bytedance','https://ark.example','active',1)`);
  db.exec(`INSERT INTO ans_ai_models VALUES ('m-reason','p1','glm-5.4','["chat","reasoning"]',1000000,8192,0.01,0.02,'active',1)`);
  db.exec(`INSERT INTO ans_model_endpoints VALUES ('e-reason','m-reason','https://ark.example/v3','k',0,1.0,'active',0)`);
  return db;
}

function main(): void {
  checkBuildPins(ok);

  console.log('\n【A】池中只有 reasoning 模型：排除 reasoning 时放宽回退');
  {
    const db = makeDb();
    const r = matchOptimalModel(db as never, { capabilities: ['chat'], excludeCapabilities: ['reasoning'] });
    ok(!!r.primary && r.primary.model_name === 'glm-5.4', 'A1 回退选中 reasoning 模型', r.primary?.model_name);
    ok(r.capabilityFallback === 'exclude', 'A2 如实标 capabilityFallback=exclude', String(r.capabilityFallback));
  }

  console.log('\n【B】显式禁止回退：保持硬排除');
  {
    const db = makeDb();
    const r = matchOptimalModel(db as never, { capabilities: ['chat'], excludeCapabilities: ['reasoning'], allowExcludeFallback: false });
    ok(r.primary === null, 'B1 allowExcludeFallback=false ⇒ 零命中', String(r.primary));
  }

  console.log('\n【C】有非 reasoning 模型时优先用它，不回退');
  {
    const db = makeDb();
    db.exec(`INSERT INTO ans_ai_models VALUES ('m-fast','p1','deepseek-chat','["chat"]',1000000,8192,0.001,0.002,'active',1)`);
    db.exec(`INSERT INTO ans_model_endpoints VALUES ('e-fast','m-fast','https://api.deepseek.com','k',1,1.0,'active',0)`);
    const r = matchOptimalModel(db as never, { capabilities: ['chat'], excludeCapabilities: ['reasoning'] });
    ok(!!r.primary && r.primary.model_name === 'deepseek-chat', 'C1 非 reasoning 模型优先', r.primary?.model_name);
    ok(r.capabilityFallback === undefined, 'C2 未发生回退');
  }

  console.log('\n【D】接线：路由/类型/引擎留痕');
  {
    const route = fsRead('apps/ans-server/src/routes/optimal-model.ts');
    ok(route.includes('allowExcludeFallback: body.allowExcludeFallback'), 'D1 路由透传 allowExcludeFallback');
    ok(route.includes('capabilityFallback: result.capabilityFallback'), 'D2 回包带 capabilityFallback');
    const shared = fsRead('packages/shared-types/src/models.ts');
    ok(shared.includes('allowExcludeFallback?: boolean'), 'D3 客户端类型可传');
    const engine = fsRead('apps/worker-ant-desktop/src/main/core/exec-model-select.ts');
    ok(engine.includes("capabilityFallback === 'exclude'"), 'D4 引擎对回退留 WARN');
  }

  console.log(`\n汇总：${pass} 通过 / ${fail} 失败`);
  if (fail > 0) process.exit(1);
}

function fsRead(p: string): string {
  return fs.readFileSync(p, 'utf8');
}

main();
