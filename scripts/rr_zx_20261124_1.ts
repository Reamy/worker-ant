/**
 * zx_20261124_1 「准·常」受控复跑。
 *
 * 分组：
 *   A 建议规则（A1 加端点 / A2 启用 / A3 升优先 / A4 降优先 / A5' 权重空转）——两侧标本
 *   B balanced 主导下的权重建议（Q11 公式、0.5–3.0、样本不足不编）
 *   C 建议台账（去重 / 忽略不复活 / 值变才重提 / 上轮 pending 标 obsolete）
 *   D 落地映射（假 ANS 客户端捕 PUT/POST 形状；缺 Key 拒绝；info 不动）
 *   E 接线与真源（作业/IPC/开关/页面/事件/DDL）
 *   F build 标识与方案/复跑脚本在册（checkBuildPins）
 *
 * 纪律：直引生产函数；两侧标本同试；断言文案不含失败字形；
 *       不写“只为下一轮”的字面量；build 由 `checkBuildPins` 派生核对。
 */
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { withTransaction } from '../apps/worker-ant-desktop/src/main/core/db-compat.js';
import { checkBuildPins, buildNotOlderThan, stripKeepingLines } from './lib/rr-pins.js';
import {
  MODEL_ADVISORIES_DDL,
  ensureModelAdvisoriesTable,
  buildModelAdvisories,
  applyScanResult,
  readAdvisories,
  decideAdviceRecord,
  applyModelAdvice,
  adviceId,
  MODEL_ADVISOR_SCOPES,
  providerScopeOf,
  filterAdvicesByScope,
  type AdvisorInput,
  type ModelAdvice,
} from '../apps/worker-ant-desktop/src/main/core/model-advisor.js';

let pass = 0;
let fail = 0;
let skipped = 0;
function ok(cond: boolean, label: string, detail?: string): void {
  if (cond) { pass++; console.log(`  ok ${label}${detail ? ` — ${detail}` : ''}`); }
  else { fail++; console.error(`  FAIL ${label}${detail ? ` — ${detail}` : ''}`); }
}
function eq(actual: unknown, expect: unknown, label: string): void {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expect);
  ok(a === e, label, `${a} vs ${e}`);
}
function skip(label: string): void { skipped++; console.log(`  · SKIP ${label}`); }

const root = path.join(__dirname, '..');
const A = 'apps/worker-ant-desktop';
const NOW = Date.parse('2026-11-24T00:00:00Z');
const SELF = path.basename(__filename).replace(/\.ts$/, '');

// zx_20261128_1 §33：内存夹具库改用 Node 内建 node:sqlite（免原生模块 ABI 依赖）
function mkdb(): any {
  const db = withTransaction(new DatabaseSync(':memory:'));
  ensureModelAdvisoriesTable(db);
  return db;
}

/** 规范夹具：能力集相同的 flash/chat 同池；disabled-pro 低成功；sol 是目录新模型无端点。 */
function fixture(over?: Partial<AdvisorInput>): AdvisorInput {
  const base: AdvisorInput = {
    windowDays: 90,
    now: NOW,
    localUsage: [
      { model: 'flash', tasks: 120, completed: 118, failed: 2, tokens: 1000, cost: 10, lastUsedAt: '2026-11-23' },
      { model: 'chat', tasks: 30, completed: 29, failed: 1, tokens: 200, cost: 1, lastUsedAt: '2026-11-20' },
      { model: 'disabled-pro', tasks: 9, completed: 6, failed: 3, tokens: 300, cost: 4, lastUsedAt: '2026-09-08' },
      { model: 'low', tasks: 20, completed: 8, failed: 12, tokens: 100, cost: 1, lastUsedAt: '2026-11-10' },
      { model: 'tiny', tasks: 2, completed: 2, failed: 0, tokens: 10, cost: 0, lastUsedAt: '2026-11-22' },
    ],
    strategyCounts: { 'capability-best': 97, balanced: 1 },
    providers: [
      { id: 'p-ds', name: 'DeepSeek', base_url: 'https://api.deepseek.com', enabled: 1, status: 'active' },
      { id: 'p-open', name: 'OpenAI', base_url: 'https://api.openai.com/v1', enabled: 0, status: 'active' },
    ],
    models: [
      { id: 'm-flash', provider_id: 'p-ds', name: 'flash', enabled: 1, status: 'active', capabilities: ['chat', 'function-calling'], context_window: 1000000, input_price_per_1k: 0.002, output_price_per_1k: 0.008, endpoint_count: 1, success_rate: 0.99, quality_score: 90, call_count: 6000 },
      { id: 'm-chat', provider_id: 'p-ds', name: 'chat', enabled: 1, status: 'active', capabilities: ['chat', 'function-calling'], context_window: 128000, input_price_per_1k: 0.002, output_price_per_1k: 0.008, endpoint_count: 1, success_rate: 0.98, quality_score: 80, call_count: 500 },
      { id: 'm-pro', provider_id: 'p-ds', name: 'disabled-pro', enabled: 0, status: 'active', capabilities: ['chat', 'function-calling', 'reasoning'], context_window: 1000000, input_price_per_1k: 0.009, output_price_per_1k: 0.027, endpoint_count: 1, success_rate: 0.688, quality_score: 60, call_count: 32 },
      { id: 'm-low', provider_id: 'p-ds', name: 'low', enabled: 1, status: 'active', capabilities: ['chat', 'function-calling'], context_window: 128000, input_price_per_1k: 0.001, output_price_per_1k: 0.002, endpoint_count: 1, success_rate: 0.5, quality_score: 30, call_count: 40 },
      { id: 'm-tiny', provider_id: 'p-ds', name: 'tiny', enabled: 1, status: 'active', capabilities: ['chat'], context_window: 32000, input_price_per_1k: 0.001, output_price_per_1k: 0.002, endpoint_count: 1, success_rate: null, quality_score: null, call_count: 2 },
      { id: 'm-sol', provider_id: 'p-open', name: 'sol', enabled: 1, status: 'active', capabilities: ['chat', 'function-calling', 'vision'], context_window: 1050000, input_price_per_1k: 0.002, output_price_per_1k: 0.01, endpoint_count: 0, success_rate: null, quality_score: null, call_count: 0 },
    ],
    endpoints: [
      { id: 'e-flash', model_id: 'm-flash', model_name: 'flash', provider_id: 'p-ds', provider_name: 'DeepSeek', url: 'https://api.deepseek.com', priority: 10, weight: 1, status: 'active' },
      { id: 'e-chat', model_id: 'm-chat', model_name: 'chat', provider_id: 'p-ds', provider_name: 'DeepSeek', url: 'https://api.deepseek.com', priority: 0, weight: 1, status: 'active' },
      { id: 'e-pro', model_id: 'm-pro', model_name: 'disabled-pro', provider_id: 'p-ds', provider_name: 'DeepSeek', url: 'https://api.deepseek.com', priority: 6, weight: 1, status: 'active' },
      { id: 'e-low', model_id: 'm-low', model_name: 'low', provider_id: 'p-ds', provider_name: 'DeepSeek', url: 'https://api.deepseek.com', priority: 6, weight: 1, status: 'active' },
      { id: 'e-tiny', model_id: 'm-tiny', model_name: 'tiny', provider_id: 'p-ds', provider_name: 'DeepSeek', url: 'https://api.deepseek.com', priority: 1, weight: 1, status: 'active' },
    ],
    catalog: {
      version: 'test',
      updated_at: '2026-11-24',
      models: [
        { id: 'm-sol', provider_id: 'p-open', name: 'sol', released_at: '2026-11-17', highlight: true },
      ],
      use_cases: [{ scenario: '编排', primary: 'm-sol', fallback: 'm-flash' }],
      // 批4：目录显式范围（真实目录同形）。p-ds=cn / p-open=global。
      providers: [
        { id: 'p-ds', name: 'DeepSeek', scope: 'cn' },
        { id: 'p-open', name: 'OpenAI', scope: 'global' },
      ],
    },
  };
  return { ...base, ...over };
}

function find(items: ModelAdvice[], kind: string, modelId?: string): ModelAdvice | undefined {
  return items.find((x) => x.kind === kind && (modelId ? x.model_id === modelId : true));
}

void (async () => {
console.log('\n【A 建议规则：两侧标本】');
{
  const items = buildModelAdvisories(fixture());
  const add = find(items, 'add_endpoint', 'm-sol');
  ok(!!add, 'A1 目录新模型无端点 ⇒ 产 add_endpoint', add?.id);
  eq(add?.apply_mode, 'needs_key', 'A2 add_endpoint 必须补 Key');
  eq(add?.proposed.priority, 8, 'A3 primary 角色默认 priority=8');
  eq(add?.proposed.enable_provider, true, 'A4 供应商 disabled ⇒ 复合建议带 enable_provider');
  eq(add?.proposed.url, 'https://api.openai.com/v1', 'A5 预填供应商 base_url');
  eq(add?.provider_scope, 'global', 'A5a 建议项写入 provider_scope（目录 global）');
  eq(find(items, 'set_priority', 'm-chat')?.provider_scope, 'cn', 'A5b 中国供应商的建议项标记 cn');

  const proEnable = items.find((x) => x.kind === 'enable_model' && x.model_id === 'm-pro');
  ok(!proEnable, 'A6 低成功（68.8%）的禁用模型不产 enable_model');
  const proInfo = items.find((x) => x.kind === 'info' && x.model_id === 'm-pro');
  ok(!!proInfo && /68\.8/.test(proInfo.reason), 'A7 低成功禁用模型产 info 并带证据', proInfo?.reason);

  const raise = items.find((x) => x.kind === 'set_priority' && x.model_id === 'm-chat');
  ok(!!raise, 'A8 高成功、被用过、priority 低于同池最高 ⇒ 升优先', JSON.stringify(raise?.proposed));
  eq(raise?.proposed.priority, 10, 'A9 升到同池最高 priority');
  const noRaise = items.find((x) => x.kind === 'set_priority' && x.model_id === 'm-flash');
  ok(!noRaise, 'A10 已在同池最高 priority ⇒ 不产升优先');

  const lower = items.find((x) => x.kind === 'set_priority' && x.model_id === 'm-low');
  ok(!!lower, 'A11 低成功、priority≥5 ⇒ 降优先', JSON.stringify(lower?.proposed));
  eq(lower?.proposed.priority, 2, 'A12 降到 2');
  const noLower = items.find((x) => x.kind === 'set_priority' && x.model_id === 'm-pro');
  ok(!noLower, 'A13 模型 enabled=0 ⇒ 不产降优先（先谈启用）');

  const tiny = items.find((x) => x.kind !== 'info' && x.model_id === 'm-tiny');
  ok(!tiny, 'A14 样本 <10 的模型不产优先/权重调整');

  const weightItems = items.filter((x) => x.kind === 'set_weight');
  eq(weightItems.length, 0, 'A15 capability-best 主导 ⇒ 不产 set_weight');
  const inert = items.find((x) => x.kind === 'info' && x.id === adviceId('info', '', 'weight-inert', ''));
  ok(!!inert && /weight/.test(inert.reason), 'A16 产「权重不参与选型」说明', inert?.reason);

  const stale = buildModelAdvisories(fixture({ catalog: { ...fixture().catalog, updated_at: '2026-09-01' } }));
  ok(!!stale.find((x) => x.kind === 'info' && /目录/.test(x.reason)), 'A17 目录过期 ⇒ info 提示');
  const fresh = buildModelAdvisories(fixture());
  ok(!fresh.find((x) => x.kind === 'info' && /目录/.test(x.reason)), 'A18 目录新鲜 ⇒ 不产过期提示');
}

console.log('\n【B balanced 主导：权重建议】');
{
  const items = buildModelAdvisories(fixture({ strategyCounts: { balanced: 10, 'capability-best': 2 } }));
  const w = items.filter((x) => x.kind === 'set_weight');
  ok(w.length >= 1, 'B1 balanced 主导 ⇒ 产 set_weight', `${w.length} 条`);
  for (const it of w) {
    const v = Number(it.proposed.weight);
    ok(Number.isFinite(v) && v >= 0.5 && v <= 3.0, 'B2 权重在 0.5–3.0', `${it.model_id}=${v}`);
  }
  ok(w.some((x) => Number(x.proposed.weight) === 3), 'B3 池内最高 rel 归一为 3.0');
  ok(!w.some((x) => x.model_id === 'm-tiny'), 'B4 成功率样本不足的端点不参与权重分配');
  ok(!items.find((x) => x.kind === 'info' && /weight/.test(x.reason) && x.id === adviceId('info', '', 'weight-inert', '')),
    'B5 balanced 主导 ⇒ 不再产权重空转说明');
}

console.log('\n【C 建议台账：去重/忽略/复活/作废】');
{
  const db = mkdb();
  const first = buildModelAdvisories(fixture());
  const r1 = applyScanResult(db, first, 'scan-1', NOW);
  ok(r1.inserted > 0, 'C1 首轮扫码写入 pending', `inserted=${r1.inserted}`);
  const pending1 = readAdvisories(db, 'pending');
  eq(pending1.length, first.length, 'C2 待处理条数与建议数一致');

  const r2 = applyScanResult(db, first, 'scan-2', NOW + 1000);
  eq(r2.inserted, 0, 'C3 同值再扫不重复插入');
  eq(readAdvisories(db, 'pending').length, first.length, 'C4 同值再扫 pending 数不变');

  const dismissId = pending1[0]!.id;
  decideAdviceRecord(db, dismissId, 'dismissed', '');
  eq(readAdvisories(db, 'pending').some((x) => x.id === dismissId), false, 'C5 忽略后不在 pending');

  const r3 = applyScanResult(db, first, 'scan-3', NOW + 2000);
  ok(r3.skippedDismissed >= 1, 'C6 同值再扫不复活已忽略项', `skipped=${r3.skippedDismissed}`);
  eq(readAdvisories(db, 'all').find((x) => x.id === dismissId)!.status, 'dismissed', 'C7 已忽略项状态保持');

  // 改值 ⇒ 重新提
  const changed = first.map((x) => x.id === dismissId ? { ...x, proposed: { ...x.proposed, priority: 7 } } : x);
  const r4 = applyScanResult(db, changed, 'scan-4', NOW + 3000);
  ok(r4.revived >= 1, 'C8 建议值变化 ⇒ 重新提', `revived=${r4.revived}`);
  eq(readAdvisories(db, 'all').find((x) => x.id === dismissId)!.status, 'pending', 'C9 值变后回到 pending');

  // 上轮 pending 不在新集合 ⇒ obsolete
  const subset = first.filter((x) => x.id !== dismissId);
  const r5 = applyScanResult(db, subset, 'scan-5', NOW + 4000);
  ok(r5.obsoleted >= 1, 'C10 本轮不再产出的旧 pending 标 obsolete', `obsoleted=${r5.obsoleted}`);
  eq(readAdvisories(db, 'all').find((x) => x.id === dismissId)!.status, 'obsolete', 'C11 旧项已作废');

  db.close();
}

console.log('\n【D 落地映射：假 ANS 客户端】');
{
  const calls: Array<{ method: string; path: string; body?: unknown }> = [];
  const client = {
    async get(p: string) { calls.push({ method: 'GET', path: p }); return { data: [] }; },
    async post(p: string, body?: unknown) { calls.push({ method: 'POST', path: p, body }); return { data: {} }; },
    async put(p: string, body?: unknown) { calls.push({ method: 'PUT', path: p, body }); return { data: {} }; },
  };
  const items = buildModelAdvisories(fixture());
  const raise = find(items, 'set_priority', 'm-chat')!;
  const r1 = await applyModelAdvice(client, raise, undefined);
  ok(r1.ok, 'D1 set_priority 落地成功', r1.message);
  const put = calls.find((c) => c.method === 'PUT' && c.path.includes('/endpoints/e-chat'));
  ok(!!put, 'D2 走 PUT /models/endpoints/:id');
  eq((put!.body as Record<string, unknown>).url, 'https://api.deepseek.com', 'D3 PUT 带 url');
  eq((put!.body as Record<string, unknown>).priority, 10, 'D4 PUT 带 priority');
  eq((put!.body as Record<string, unknown>).weight, 1, 'D5 PUT 带 weight');

  calls.length = 0;
  const add = find(items, 'add_endpoint', 'm-sol')!;
  const r2 = await applyModelAdvice(client, add, undefined);
  eq(r2.ok, false, 'D6 缺 Key 的 add_endpoint 拒绝');
  eq(calls.filter((c) => c.method === 'POST').length, 0, 'D7 缺 Key 不发 POST');

  calls.length = 0;
  const r3 = await applyModelAdvice(client, add, 'sk-test');
  ok(r3.ok, 'D8 带 Key 的 add_endpoint 成功', r3.message);
  ok(calls.some((c) => c.method === 'PUT' && c.path.includes('/models/providers/p-open')), 'D9 先启用供应商');
  const epPost = calls.find((c) => c.method === 'POST' && c.path.includes('/models/m-sol/endpoints'));
  ok(!!epPost, 'D10 再 POST 模型端点');
  eq((epPost!.body as Record<string, unknown>).api_key, 'sk-test', 'D11 POST 带 api_key');
  eq((epPost!.body as Record<string, unknown>).priority, 8, 'D12 POST 带预填 priority');

  calls.length = 0;
  const info = items.find((x) => x.kind === 'info')!;
  const r4 = await applyModelAdvice(client, info, undefined);
  eq(r4.ok, false, 'D13 info 不落地');
  eq(calls.length, 0, 'D14 info 不发任何请求');
}

console.log('\n【E 接线与真源】');
{
  const read = (rel: string) => fs.readFileSync(path.join(root, rel), 'utf-8');
  const code = (rel: string) => stripKeepingLines(read(rel)).join('\n');
  const dbSrc = code(`${A}/src/main/database.ts`);
  ok(dbSrc.includes('MODEL_ADVISORIES_DDL') || dbSrc.includes('ensureModelAdvisoriesTable'), 'E1 database.ts 建表接真源');
  ok(MODEL_ADVISORIES_DDL.includes('wa_model_advisories'), 'E2 DDL 表名唯一');
  ok(MODEL_ADVISORIES_DDL.includes('status TEXT') && MODEL_ADVISORIES_DDL.includes('proposed_json'), 'E3 DDL 含状态与建议值');

  const jobs = code(`${A}/src/main/core/jobs/index.ts`);
  ok(jobs.includes("scheduler.register('model-advisor-scan'"), 'E4 作业已注册');
  ok(jobs.includes("'model.advisor_on'"), 'E5 作业读开关');

  const ipc = code(`${A}/src/main/ipc/admin.ipc.ts`);
  ok(ipc.includes("'models:advice'"), 'E6 IPC models:advice');
  ok(ipc.includes("'models:adviceScan'"), 'E7 IPC models:adviceScan');
  ok(ipc.includes("'models:adviceDecide'"), 'E8 IPC models:adviceDecide');
  ok(ipc.includes('applyModelAdvice'), 'E9 决定接受走落地映射');

  const bools = code(`${A}/src/main/core/settings-bool.ts`);
  ok(bools.includes("'model.advisor_on'"), 'E10 开关进 BOOL_SETTING_KEYS');

  const events = code(`${A}/src/main/core/refresh-events.ts`);
  ok(events.includes('emitModelAdvisorChanged'), 'E11 刷新事件发点');

  const page = read(`${A}/renderer/src/pages/ModelsPage.tsx`);
  ok(page.includes("'models:advice'") && page.includes("'models:adviceScan'") && page.includes("'models:adviceDecide'"), 'E12 模型页接三通道');
  ok(page.includes('model.advisor.changed'), 'E13 模型页订阅刷新事件');
  ok(page.includes('model.advisor_on'), 'E14 模型页可点开关');

  // 批4：折叠默认关、四范围页签、范围键读写（读代码面，避免注释蒙混）。
  const pageCode = stripKeepingLines(page).join('\n');
  ok(/const \[advisorOpen[^\n]*useState\(false\)/.test(pageCode), 'E17 建议区默认收起（折叠态不持久化）');
  ok(pageCode.includes('ADVISOR_SCOPE_TABS') && ['全部', '中国', '全球', '本地'].every((s) => pageCode.includes(`label: '${s}'`)),
    'E18 展开后四范围页签');
  ok(pageCode.includes("'model.advisor_scope'") && /settings:get/.test(pageCode) && /settings:set/.test(pageCode),
    'E19 范围键走 settings:get/set');
  ok(/adviceShown/.test(pageCode) && /provider_id === ''/.test(pageCode), 'E20 列表按范围筛且系统提示恒保留');

  const mod = code(`${A}/src/main/core/model-advisor.ts`);
  ok(!/from ['"]electron['"]/.test(mod), 'E15 建议引擎不依赖 electron');
  ok(!/fetch\(|ansClient|AnsClient/.test(mod), 'E16 纯规则模块不发请求');
}

console.log('\n【G 范围：provider_scope 与过滤】');
{
  eq([...MODEL_ADVISOR_SCOPES], ['all', 'cn', 'global', 'local'], 'G1 四个范围值唯一真源');
  const cases: Array<[string, string]> = [
    ['deepseek', 'cn'], ['qwen', 'cn'], ['zhipu', 'cn'], ['moonshot', 'cn'], ['minimax', 'cn'],
    ['openai', 'global'], ['anthropic', 'global'], ['google', 'global'], ['xai', 'global'], ['mistral', 'global'],
    ['ollama', 'local'],
  ];
  for (const [id, want] of cases) eq(providerScopeOf(id), want, `G2 ${id} ⇒ ${want}`);
  eq(providerScopeOf('vendor-not-in-table'), 'unknown', 'G3 未知供应商 ⇒ unknown（不猜）');
  eq(providerScopeOf('openai', [{ id: 'openai', scope: 'cn' }]), 'cn', 'G4 目录显式 scope 优先于内置映射');
  eq(providerScopeOf('vendor-not-in-table', [{ id: 'vendor-not-in-table', scope: 'local' }]), 'local', 'G5 未知 id 也可由目录显式定向');
  eq(providerScopeOf('openai', [{ id: 'openai', scope: 'bogus' }]), 'global', 'G6 目录 scope 非法 ⇒ 回落内置映射');

  const items = buildModelAdvisories(fixture());
  eq(filterAdvicesByScope(items, 'all').length, items.length, 'G7 all 全留');
  const systemInfo = items.filter((x) => x.provider_id === '' && x.kind === 'info');
  ok(systemInfo.length >= 1, 'G8 夹具含系统级 info 标本', `${systemInfo.length} 条`);
  for (const scope of ['cn', 'global', 'local'] as const) {
    const got = filterAdvicesByScope(items, scope);
    ok(got.every((x) => x.provider_id === '' || x.provider_scope === scope), `G9 ${scope} 只留同范围项`);
    ok(systemInfo.every((x) => got.some((g) => g.id === x.id)), `G10 ${scope} 系统级 info 保留`);
  }
  ok(filterAdvicesByScope(items, 'local').every((x) => x.provider_id === ''), 'G11 无本地供应商 ⇒ 只剩系统提示');
  const ghost = { ...items[0]!, provider_id: 'ghost', provider_scope: 'unknown' as const };
  eq(filterAdvicesByScope([ghost], 'cn').length, 0, 'G12 unknown 不在具名范围出现');
  eq(filterAdvicesByScope([ghost], 'all').length, 1, 'G13 unknown 在 all 可见');
}

console.log('\n【F build 标识与在册】');
{
  const distDir = path.join(root, A, 'dist');
  checkBuildPins(ok, fs.existsSync(distDir) ? { distDir } : {});
  const src = fs.readFileSync(path.join(root, A, 'src/main/core/agent-executor.ts'), 'utf-8');
  const m = /build:\s*'(zx_\d{8}(?:_\d+)?)'/.exec(src);
  const tag = m?.[1] ?? '';
  ok(buildNotOlderThan(tag, SELF.replace(/^rr_/, '')), 'F1 build 不早于本套件轮次', `${tag} vs ${SELF}`);
  ok(fs.existsSync(path.join(root, 'plans/improve', `${SELF.replace(/^rr_/, '')}.md`)), 'F2 本轮方案文件在场');
}

console.log(`\n===== zx_20261124_1 汇总：${pass} pass / ${fail} fail / ${skipped} skip =====`);
if (fail > 0) process.exit(1);
})();
