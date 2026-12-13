/**
 * zx_20261123_1 「创·限」受控复跑。
 *
 * 分组：
 *   A 模块层：缺省关 / 开关写读即时生效 / 打包版（available=false）连库值都不认
 *   B 判据层：十维容量关=原值、开=0；`capacityRefusal` 到顶即拒 vs 放行
 *   C 动作层：知识卡候选落卡在 team 上限处关时拒、开时放行（行数正面断言）
 *   D 显示层：`tierUsageCounts` 十维上限同源；升级差异容量行在开时消失
 *   E 接线层：main 初始化 / `settings:set` 刷新 / 两通道 / 渲染层开关
 *   F 反证：`TIER_LIMITS` 8/24/60 原样（对外档位表未改）；模块不引 electron
 *   G 构建钉：`checkBuildPins`（P1–P6）
 *
 * 纪律：断言文案不含失败字形；夹具按生产初始化顺序（先 initDatabase 再插行）；
 *       不写“只为下一轮”的字面量；build 由 `checkBuildPins` 派生核对。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type Database from 'better-sqlite3';
import { checkBuildPins, stripKeepingLines } from './lib/rr-pins.js';
import { readSettingsSource } from './lib/settings-src.js';
import { initDatabase } from '../apps/worker-ant-desktop/src/main/database.js';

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
const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'rr-zx-20261123-1-'));
let dbSeq = 0;
function mkdb(): Database.Database {
  return initDatabase(path.join(tmpRoot, `db-${++dbSeq}`));
}
const read = (rel: string): string => fs.readFileSync(path.join(root, rel), 'utf-8');
const codeOf = (rel: string): string => stripKeepingLines(read(rel)).join('\n');

/** 十维容量字段（与 `TierCapacityField` 同序，动作面/显示面同一组）。 */
const FIELDS = [
  'maxDevices',
  'maxExternalTerminals',
  'maxA2AServers',
  'maxKnowledgeCardsPerProject',
  'maxTeamLibraryMemories',
  'maxIMChannels',
  'maxTaskTemplates',
  'maxCloudAccounts',
  'maxCustomPositions',
  'maxPositionRoutines',
] as const;

/** 生产初始化顺序：先 `initDatabase`（建表/触发器），再插数据行。 */
function seedTrial(db: Database.Database): void {
  db.prepare("INSERT OR REPLACE INTO wa_settings (key,value,updated_at) VALUES ('license.trial_started_at',?,datetime('now'))")
    .run(new Date().toISOString());
}

async function runA(fm: typeof import('../apps/worker-ant-desktop/src/main/core/founder-mode.js')): Promise<void> {
  console.log('\n[A] 模块层：缺省关 / 写读即时生效 / 打包版闸');
  const db = mkdb();
  const fmKey = fm.FOUNDER_MODE_SETTING_KEY;
  ok(fmKey === 'dev.founder_unlimited', '库键名唯一真源', fmKey);

  fm.initFounderMode(db, true);
  ok(fm.founderModeAvailable(), 'dev 可用 ⇒ available');
  ok(!fm.founderModeActive(), '库无键 ⇒ 缺省关（不把"没设过"读成"已开"）');

  const on = fm.setFounderModeEnabled(db, true);
  ok(on.enabled && fm.founderModeActive(), '写开 ⇒ 即时生效（同一进程）');
  eq((db.prepare('SELECT value FROM wa_settings WHERE key=?').get(fmKey) as { value?: string } | undefined)?.value, 'true', '写开 ⇒ 库值 true');

  const off = fm.setFounderModeEnabled(db, false);
  ok(!off.enabled && !fm.founderModeActive(), '写关 ⇒ 即时复原');
  eq((db.prepare('SELECT value FROM wa_settings WHERE key=?').get(fmKey) as { value?: string } | undefined)?.value, 'false', '写关 ⇒ 库值 false');

  // 两只标本：库值为 true，available 分别为 true/false。
  db.prepare('INSERT OR REPLACE INTO wa_settings (key,value,updated_at) VALUES (?,?,datetime(\'now\'))').run(fmKey, 'true');
  fm.initFounderMode(db, true);
  ok(fm.founderModeActive(), 'dev 可用 + 库 true ⇒ 开');

  fm.initFounderMode(db, false);
  ok(!fm.founderModeAvailable() && !fm.founderModeActive(), '打包版 + 库 true ⇒ 仍关（available=false）');

  // 打包版 set 不写库：先把库值改成 false，再 set(true)，必须保持 false。
  db.prepare('UPDATE wa_settings SET value=\'false\' WHERE key=?').run(fmKey);
  fm.setFounderModeEnabled(db, true);
  eq((db.prepare('SELECT value FROM wa_settings WHERE key=?').get(fmKey) as { value?: string } | undefined)?.value, 'false', '打包版 set 不写库');
  ok(!fm.founderModeActive(), '打包版 set 后仍关');
}

async function runB(
  fm: typeof import('../apps/worker-ant-desktop/src/main/core/founder-mode.js'),
  cap: typeof import('../apps/worker-ant-desktop/src/main/core/tier-capacity.js'),
  fl: typeof import('../apps/worker-ant-desktop/src/main/core/feature-limits.js'),
): Promise<void> {
  console.log('\n[B] 判据层：十维容量关=原值 / 开=0');
  const db = mkdb();
  fm.initFounderMode(db, true);

  for (const tier of ['community', 'pro', 'team'] as const) {
    eq(FIELDS.map((f) => cap.capacityLimit(tier, f)), FIELDS.map((f) => fl.TIER_LIMITS[tier][f]), `关：${tier} 十维等于 TIER_LIMITS`);
  }

  fm.setFounderModeEnabled(db, true);
  for (const tier of ['community', 'pro', 'team'] as const) {
    eq(FIELDS.map((f) => cap.capacityLimit(tier, f)), FIELDS.map(() => 0), `开：${tier} 十维全 0（不限）`);
  }

  const proCap = fl.TIER_LIMITS.pro.maxKnowledgeCardsPerProject;
  fm.setFounderModeEnabled(db, false);
  ok(!cap.capacityRefusal('pro', 'maxKnowledgeCardsPerProject', proCap).ok, '关：到顶即拒（used === limit）');
  ok(cap.capacityRefusal('pro', 'maxKnowledgeCardsPerProject', proCap - 1).ok, '关：未到顶放行');

  fm.setFounderModeEnabled(db, true);
  ok(cap.capacityRefusal('pro', 'maxKnowledgeCardsPerProject', proCap * 10).ok, '开：远超原上限仍放行');
  eq(cap.capacityDisplay('pro', 'maxKnowledgeCardsPerProject', '张'), '不限', '开：上屏口径「不限」');
}

async function runC(
  fm: typeof import('../apps/worker-ant-desktop/src/main/core/founder-mode.js'),
  kc: typeof import('../apps/worker-ant-desktop/src/main/core/knowledge-cards.js'),
  fl: typeof import('../apps/worker-ant-desktop/src/main/core/feature-limits.js'),
): Promise<void> {
  console.log('\n[C] 动作层：知识卡候选落卡在 team 上限处关时拒 / 开时放行');
  const db = mkdb();
  seedTrial(db); // trial = team 能力（含 knowledge_cards 能力闸）
  fm.initFounderMode(db, true);
  const pid = 'p-founder';
  const teamCap = fl.TIER_LIMITS.team.maxKnowledgeCardsPerProject;
  const count = (): number => (db.prepare('SELECT COUNT(*) AS c FROM wa_knowledge_cards WHERE project_id=?').get(pid) as { c: number }).c;

  let created = 0;
  for (let i = 0; i < teamCap; i++) {
    if (kc.recordPitfallCandidate(db, pid, { taskTitle: 't', failedItems: `条目 ${i}` })) created++;
  }
  eq(created, teamCap, '关：写满 team 上限（计数由 0 增至上限）');
  eq(count(), teamCap, '关：表内行数与上限一致');

  const refused = kc.recordPitfallCandidate(db, pid, { taskTitle: 't', failedItems: '超限第 N 条' });
  eq(refused, false, '关：第 N+1 条被拒（返回 false）');
  eq(count(), teamCap, '关：被拒后行数不增');

  fm.setFounderModeEnabled(db, true);
  const allowed = kc.recordPitfallCandidate(db, pid, { taskTitle: 't', failedItems: '创始人模式下第 N+1 条' });
  eq(allowed, true, '开：第 N+1 条放行（返回 true）');
  eq(count(), teamCap + 1, '开：行数由上限增至上限+1（正面断言）');

  fm.setFounderModeEnabled(db, false);
  eq(kc.recordPitfallCandidate(db, pid, { taskTitle: 't', failedItems: '关回后再次超限' }), false, '关回：立即恢复上限（不遗留）');
}

async function runD(
  fm: typeof import('../apps/worker-ant-desktop/src/main/core/founder-mode.js'),
  tu: typeof import('../apps/worker-ant-desktop/src/main/core/tier-usage.js'),
  fl: typeof import('../apps/worker-ant-desktop/src/main/core/feature-limits.js'),
): Promise<void> {
  console.log('\n[D] 显示层：用量十维同源 / 升级差异容量行消失');
  const db = mkdb();
  seedTrial(db); // trial = team
  fm.initFounderMode(db, true);

  const usageLimits = (): number[] => {
    const u = tu.tierUsageCounts(db);
    return [
      u.devices.limit,
      u.externalTerminals.limit,
      u.a2aServers.limit,
      u.knowledgeCards.limit,
      u.teamLibraryMemories.limit,
      u.imChannels.limit,
      u.taskTemplates.limit,
      u.cloudAccounts.limit,
      u.customPositions.limit,
      u.positionRoutines.limit,
    ];
  };

  fm.setFounderModeEnabled(db, false);
  eq(usageLimits(), FIELDS.map((f) => fl.TIER_LIMITS.team[f]), '关：用量十维等于 team 上限');

  fm.setFounderModeEnabled(db, true);
  eq(usageLimits(), FIELDS.map(() => 0), '开：用量十维全 0（上屏「不限」）');

  fm.setFounderModeEnabled(db, false);
  const offDiff = tu.upgradeDifferences('pro', 'team');
  fm.setFounderModeEnabled(db, true);
  const onDiff = tu.upgradeDifferences('pro', 'team');
  ok(offDiff.quotas.some((q) => q.includes('每项目知识卡')), '关：升级差异含「每项目知识卡」');
  ok(!onDiff.quotas.some((q) => q.includes('每项目知识卡')), '开：升级差异不再出现容量假话');
  ok(onDiff.capabilities.length === offDiff.capabilities.length, '开/关：能力差异行不受影响');
}

function runE(): void {
  console.log('\n[E] 接线层');
  const mainIdx = codeOf(`${A}/src/main/index.ts`);
  ok(mainIdx.includes('initFounderMode(db, isDev && !app.isPackaged)'), 'main 启动：传 isDev 且再闸 app.isPackaged');

  const admin = codeOf(`${A}/src/main/ipc/admin.ipc.ts`);
  ok(admin.includes('key === FOUNDER_MODE_SETTING_KEY') && admin.includes('refreshFounderMode(db)'), 'settings:set 写同键即刷新判据');

  const licIpc = codeOf(`${A}/src/main/ipc/license.ipc.ts`);
  ok(licIpc.includes("'license:founder'") && licIpc.includes("'license:founderSet'"), '许可 IPC 两通道在册');
  ok(licIpc.includes('founderModeAvailable()'), '写通道先判 available（DEV_ONLY）');

  const capSrc = codeOf(`${A}/src/main/core/tier-capacity.ts`);
  const capFn = capSrc.slice(capSrc.indexOf('export function capacityLimit'));
  ok(capFn.slice(0, 200).includes('founderModeActive()'), 'capacityLimit 唯一收口判创始人模式');

  const usageSrc = codeOf(`${A}/src/main/core/tier-usage.ts`);
  eq((usageSrc.match(/capacityLimit\(tier, 'max/g) ?? []).length, 10, 'tier-usage 十维上限走 capacityLimit');

  const rIpc = codeOf(`${A}/renderer/src/lib/ipc.ts`);
  ok(rIpc.includes("'license:founder'") && rIpc.includes("'license:founderSet'"), '渲染层 ipc 暴露 founder/founderSet');
  const page = stripKeepingLines(readSettingsSource(root)).join('\n');
  ok(page.includes('founder?.available') && page.includes('licenseApi.founderSet('), '设置页 dev 栏由可用性派生且开关接写通道');
}

function runF(): void {
  console.log('\n[F] 反证');
  const flSrc = read(`${A}/src/main/core/feature-limits.ts`);
  ok(flSrc.includes('maxKnowledgeCardsPerProject: 8') && flSrc.includes('maxKnowledgeCardsPerProject: 24') && flSrc.includes('maxKnowledgeCardsPerProject: 60'), '对外 TIER_LIMITS 8/24/60 原样（档位表未改）');
  const fmSrc = read(`${A}/src/main/core/founder-mode.ts`);
  ok(!/from 'electron'|require\('electron'\)/.test(fmSrc), 'founder-mode 不引 electron（rr 可直跑）');
  ok(fmSrc.includes('!available || !db'), 'available=false 时不读库/不写库');
}

async function main(): Promise<void> {
  console.log('rr_zx_20261123_1 「创·限」受控复跑');
  let fm: typeof import('../apps/worker-ant-desktop/src/main/core/founder-mode.js');
  try { fm = await import('../apps/worker-ant-desktop/src/main/core/founder-mode.js'); }
  catch (e) { fail++; console.error(`  FAIL 模块在场 — ${(e as Error).message}`); return; }
  const cap = await import('../apps/worker-ant-desktop/src/main/core/tier-capacity.js');
  const fl = await import('../apps/worker-ant-desktop/src/main/core/feature-limits.js');
  const kc = await import('../apps/worker-ant-desktop/src/main/core/knowledge-cards.js');
  const tu = await import('../apps/worker-ant-desktop/src/main/core/tier-usage.js');

  await runA(fm);
  await runB(fm, cap, fl);
  await runC(fm, kc, fl);
  await runD(fm, tu, fl);
  runE();
  runF();

  console.log('\n[G] 构建钉');
  checkBuildPins(ok);

  try { fs.rmSync(tmpRoot, { recursive: true, force: true }); } catch { /* 临时目录清理失败不影响结论 */ }
  console.log(`\n[rr_zx_20261123_1] ${pass} passed, ${fail} failed`);
  if (fail > 0) process.exit(1);
}

main().catch((e: unknown) => {
  console.error(`\n💥 rr_zx_20261123_1 未捕获异常（复跑尚未跑完，不得读作通过）：`, e);
  process.exit(1);
});
