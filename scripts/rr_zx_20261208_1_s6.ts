/**
 * rr_zx_20261208_1_s6 —— 里程碑 S6「口径上屏：把注释里的诚实搬到界面」的受控回归。
 *
 * 方案：`plans/improve/zx_20261208_1.md` §5 S6。
 * 病灶（方案原文）：`provider-descriptors.ts` 的「需真账号验证」、`provider-catalog.ts` 的
 *   「登记 ≠ 适配」「不承诺工期」只活在**注释**里——界面上看不见；未适配厂商只有一句文案，
 *   用户看完就没了（G8：没有落点，弹 toast 等于没说）。
 *
 * 纪律（承 rr_zx_20261208_1_s1 / _s4）：
 *   · **能 import 真值就不猜文本**：目录、三态判据的原料、未适配答复、申请写口全部走真函数；
 *   · 只有「界面落点」这类事实才读源码文本（三态标签齐不齐、有没有手写第二份文案）；
 *   · 断言文案不含失败字形（`pnpm rr:all` 汇总器按字形计数）。
 *
 * 本套件守四件事：
 *   A 三态原料：已适配厂商里恰有「需真账号验证」者（美的/小米）；未适配登记**一律** `isKnownProvider()===false`；
 *   B 未适配答复：`unsupportedProviderResult()` 是唯一构造处（含"可申请适配"与"未发出任何网络请求"），
 *     且这句**只在** provider-catalog.ts 出现（界面不写第二份）；
 *   C 申请适配落得住：幂等（同厂商只一行）、已适配厂商被拒（ALREADY_SUPPORTED）、
 *     自由输入的 note **byte 等于** `unsupportedProviderResult().result`、读不到表当 error 不当 0；
 *   D 界面落点：DevicesPage 三态标签齐全 + 复用 main 的答复/错误码；InboxPage 渲染 `providerRequests`；
 *     main 侧 `unsupportedProviderResult` 至少两处（定义 + 消费）。
 */
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  E_PROVIDER_UNSUPPORTED,
  PROVIDER_CATALOG,
  isKnownProvider,
  unsupportedProviderResult,
} from '../apps/worker-ant-desktop/src/main/core/providers/provider-catalog.js';
import {
  deleteProviderRequest,
  listProviderRequests,
  requestProviderAdaptation,
} from '../apps/worker-ant-desktop/src/main/core/provider-requests.js';
import { buildKnowledgeInbox } from '../apps/worker-ant-desktop/src/main/core/knowledge-inbox.js';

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

const ROOT = path.join(__dirname, '..');
const read = (p: string): string => fs.readFileSync(path.join(ROOT, p), 'utf-8');
const MAIN = 'apps/worker-ant-desktop/src/main';
const RENDERER = 'apps/worker-ant-desktop/renderer/src';

/**
 * 用**真 DDL**建表：从 `database.ts` 里抽 `CREATE TABLE ... wa_provider_requests` 与它的唯一索引，
 * 不在本脚本另抄一份列定义（抄一份就等于允许两处漂移）。
 */
function makeDb(): any {
  const db = new DatabaseSync(':memory:') as any;
  const src = read(`${MAIN}/database.ts`);
  const table = /CREATE TABLE IF NOT EXISTS wa_provider_requests \([\s\S]*?\)`/.exec(src);
  const index = /CREATE UNIQUE INDEX IF NOT EXISTS idx_wa_provider_requests_pid\s+ON\s+wa_provider_requests\(provider_id\)/.exec(src);
  if (!table || !index) throw new Error('database.ts 里找不到 wa_provider_requests 的建表/唯一索引');
  db.exec(table[0].replace(/`$/, ''));
  db.exec(index[0]);
  return db;
}

// ── A 三态原料（判据来自目录/描述符，不来自界面） ────────────────────
function groupA(): void {
  console.log('\n=== A 三态原料：已适配/待真账号验证/未适配 ===');
  const supported = PROVIDER_CATALOG.filter((e) => e.status === 'supported');
  const unsupported = PROVIDER_CATALOG.filter((e) => e.status === 'unsupported');
  ok(supported.length > 0, 'A1 目录里有已适配厂商', `${supported.length} 家`);
  ok(unsupported.length > 0, 'A2 目录里有未适配登记厂商', `${unsupported.length} 家`);

  // 「已适配 · 待真账号验证」的判据：描述符 note 带 `[需真账号验证]`（界面按此分第二态）。
  const pending = supported.filter((e) => e.note.includes('[需真账号验证]'));
  ok(pending.length > 0, 'A3 存在「已适配 · 待真账号验证」的厂商（美的/小米）', pending.map((e) => e.id).join(','));
  ok(
    pending.every((e) => isKnownProvider(e.id)),
    'A4 待验证厂商仍属已适配（可配置账号，只是未联调）',
  );
  // 登记 ≠ 适配：未适配表里的 id **一律** isKnownProvider()===false。
  ok(unsupported.every((e) => !isKnownProvider(e.id)), 'A5 未适配登记表里的 id 全部 isKnownProvider()===false');
  ok(
    PROVIDER_CATALOG.filter((e) => e.status === 'supported').every((e) => isKnownProvider(e.id)),
    'A6 已适配表里的 id 全部 isKnownProvider()===true',
  );
}

// ── B 未适配答复单一真源 ──────────────────────────────────────────────
function groupB(): void {
  console.log('\n=== B 未适配答复：唯一构造处 + 文案只有一份 ===');
  const r = unsupportedProviderResult('gree');
  eq(r.code, E_PROVIDER_UNSUPPORTED, 'B1 错误码是 E_PROVIDER_UNSUPPORTED');
  ok(r.result.includes('可申请适配'), 'B2 答复含「可申请适配」');
  ok(r.result.includes('未发出任何网络请求'), 'B3 答复含「未发出任何网络请求」（不超时的证据）');
  ok(r.result.includes('不承诺工期'), 'B4 答复含「不承诺工期」');

  // 这句人话**只许**在 provider-catalog.ts 构造：别处出现即"第二份文案"。
  const holders = [
    `${MAIN}/core/providers/provider-catalog.ts`,
    `${MAIN}/core/provider-requests.ts`,
    `${MAIN}/ipc/devices.ipc.ts`,
    `${RENDERER}/pages/DevicesPage.tsx`,
    `${RENDERER}/pages/InboxPage.tsx`,
    `${RENDERER}/lib/ipc.ts`,
    `${RENDERER}/components/devices/CloudAccountsBlock.tsx`,
  ].filter((p) => read(p).includes('未发出任何网络请求'));
  eq(holders, [`${MAIN}/core/providers/provider-catalog.ts`], 'B5「未发出任何网络请求」只在 provider-catalog.ts 出现');
}

// ── C 申请适配落得住（幂等 / 拒绝 / 文案同源 / 读不到≠0） ──────────────
function groupC(): void {
  console.log('\n=== C 申请适配：幂等、拒已适配、文案同源、读不到≠0 ===');

  // C0 缺表 ⇒ error（不回落成「没有申请」）
  const bare = new DatabaseSync(':memory:') as any;
  const g0 = listProviderRequests(bare);
  eq(g0.status, 'error', 'C0 缺表 ⇒ status=error（不冒充 0）');

  const db = makeDb();

  const r1 = requestProviderAdaptation(db, { providerId: 'haier' });
  ok(r1.ok, 'C1 未适配厂商申请成功');
  if (!r1.ok) return;
  eq(r1.created, true, 'C2 首次申请 created=true');
  ok(r1.request.providerLabel === '海尔', 'C3 名称取目录原文（海尔）', r1.request.providerLabel);
  ok(r1.request.note.length > 0 && r1.request.note === PROVIDER_CATALOG.find((e) => e.id === 'haier')?.note,
    'C4 note 取目录原文（不另写）');
  eq(r1.request.code, E_PROVIDER_UNSUPPORTED, 'C5 记录带机器可读码');

  const r2 = requestProviderAdaptation(db, { providerId: 'haier' });
  ok(r2.ok && r2.created === false, 'C6 重复申请 created=false（不刷重复待办）');
  ok(r2.ok && r2.request.id === r1.request.id, 'C7 重复申请回同一行');

  const r3 = requestProviderAdaptation(db, { providerId: 'tuya' });
  ok(!r3.ok && r3.code === 'ALREADY_SUPPORTED', 'C8 已适配厂商申请被拒（ALREADY_SUPPORTED）');

  const r4 = requestProviderAdaptation(db, { providerId: '某未知品牌' });
  ok(r4.ok, 'C9 自由输入的厂商可申请');
  if (r4.ok) {
    eq(r4.request.note, unsupportedProviderResult('某未知品牌').result, 'C10 自由输入 note byte 等于 unsupportedProviderResult().result');
    ok(r4.request.providerLabel.includes('某未知品牌'), 'C11 名称带用户原文', r4.request.providerLabel);
  }

  const list = listProviderRequests(db, { limit: 1 });
  eq(list.status, 'ok', 'C12 列表可读');
  if (list.status === 'ok') {
    eq(list.count, 2, 'C13 计数是全部（2 条）');
    eq(list.items.length, 1, 'C14 展示有界（limit=1 只切 1 条）');
  }

  const del = deleteProviderRequest(db, (r1 as { request: { id: string } }).request.id);
  ok(del.ok, 'C15 撤回一条');
  const del2 = deleteProviderRequest(db, (r1 as { request: { id: string } }).request.id);
  ok(!del2.ok && del2.code === 'NOT_FOUND', 'C16 再撤回同一条 ⇒ NOT_FOUND');

  // 待办聚合：申请适配进 knowledge-inbox（同一读模型，不另建一张"待办表"的镜像）。
  const inbox = buildKnowledgeInbox(db, { limit: 10 });
  eq(inbox.providerRequests.status, 'ok', 'C17 knowledge-inbox 带 providerRequests 组');
  if (inbox.providerRequests.status === 'ok') {
    eq(inbox.providerRequests.count, 1, 'C18 该组计数与表一致（1 条）');
  }
}

// ── D 界面落点与 main 消费处 ──────────────────────────────────────────
function groupD(): void {
  console.log('\n=== D 界面落点：三态上屏 / 申请适配 / 不写第二份文案 ===');
  const page = read(`${RENDERER}/pages/DevicesPage.tsx`);
  ok(page.includes("supported: '已适配'"), 'D1 DevicesPage 有「已适配」态');
  ok(page.includes('待真账号验证'), 'D2 DevicesPage 有「待真账号验证」态');
  ok(page.includes("unsupported: '未适配'"), 'D3 DevicesPage 有「未适配」态');
  ok(page.includes("entry.note.includes('[需真账号验证]')"), 'D4 第二态判据取描述符原文（不另抄名单）');
  ok(page.includes('unsupportedProviderResult('), 'D5 DevicesPage 复用 main 的未适配答复');
  ok(page.includes('E_PROVIDER_UNSUPPORTED'), 'D6 DevicesPage 用同一错误码常量');
  ok(/from '\.\.\/\.\.\/\.\.\/src\/main\/core\/providers\/provider-catalog\.js'/.test(page),
    'D7 错误码/答复来自 main 真源（不是本地再写一个字符串）');
  ok(page.includes('providerRequest('), 'D8 点「申请适配」真的发请求（不是 toast）');
  ok(page.includes('已记入待办'), 'D9 成功后告诉用户"已记入待办"');

  const inbox = read(`${RENDERER}/pages/InboxPage.tsx`);
  ok(inbox.includes('ki.providerRequests'), 'D10 InboxPage 渲染 providerRequests 组');
  ok(inbox.includes('providerRequestDelete'), 'D11 InboxPage 可就地标记"已受理"（撤回该条）');

  const ki = read(`${MAIN}/core/knowledge-inbox.ts`);
  ok(ki.includes('providerRequests'), 'D12 knowledge-inbox 聚合了 providerRequests（G8 复用点）');

  const ipc = read(`${MAIN}/ipc/devices.ipc.ts`);
  const consumers = ipc.split('unsupportedProviderResult(').length - 1;
  ok(consumers >= 2, 'D13 main 侧 unsupportedProviderResult 有消费处（≥2 次调用）', `${consumers} 次`);
  ok(ipc.includes('PROVIDER_CATALOG'), 'D14 目录经 IPC 下发（界面不手抄名单）');
}

groupA();
groupB();
groupC();
groupD();

console.log(`\n[rr_zx_20261208_1_s6] ${pass} passed, ${fail} failed`);
process.exit(fail === 0 ? 0 : 1);
