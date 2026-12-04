/**
 * zx_20261130_2 S6（批一 · 地基）受控回归 —— 他机档位不再恒 null（管子·度量衡 / 维特根斯坦·意义即用法）。
 *
 * 钉住四件事：
 *   T 三态解析：他机环境卡带 `tier` ⇒ 行取值；缺字段 ⇒ `null`；脏值（越界串/数字/null）⇒ `null`；
 *   L 本机路径：本机行只认**本地许可**（`localTier`），不被自己（或他人）环境卡里的档位顶替；
 *     本机不在台账时合成的行同样带 `localTier`；
 *   S 同源与零端点：档位读取点只有 `node-cluster.tierOf` 一处、取值域过 `feature-limits.isLicenseTier`；
 *     心跳侧把档位放进**环境快照**并由 `resolveLicenseTier` 取（不另判一次许可）；ANS 心跳端点仍**整包**
 *     落 `status_json` ⇒ 跨机可见而**零端点改动**；不得顺手改 `free_slots` 语义；
 *   H 收口卫生：本轮标识由载体自名派生、本套件无「只为下一轮」字面量、文案不含失败/通过字形。
 *
 * 纪律：零网络 / 零 electron / 零 better-sqlite3 / 零时钟（`nowMs` 注入）；夹具自造 `AnsNode`，
 *   断言只做方向性与取值相等，不抄幻数。
 */
import fs from 'node:fs';
import path from 'node:path';
import type { AnsNode, NodeRole } from '@worker-ant/shared-types';
import { buildClusterView } from '../apps/worker-ant-desktop/src/main/core/node-cluster.js';
import { readNodeEnv } from '../apps/worker-ant-desktop/renderer/src/lib/node-view.js';
import { stripKeepingLines } from './lib/rr-pins.js';

const SELF_ROUND = /^rr_(zx_\d{8}(?:_\d+)?)/.exec(path.basename(__filename, '.ts'))?.[1] ?? '';
const ROOT = path.join(__dirname, '..');
const DESKTOP = path.join(ROOT, 'apps/worker-ant-desktop');

let pass = 0;
let fail = 0;
function ok(cond: boolean, label: string, detail?: string): void {
  if (cond) { pass++; console.log(`  PASS ${label}${detail ? ` — ${detail}` : ''}`); }
  else { fail++; console.error(`  FAIL ${label}${detail ? ` — ${detail}` : ''}`); }
}
const eq = (actual: unknown, expect: unknown, label: string): void =>
  ok(JSON.stringify(actual) === JSON.stringify(expect), label, `${JSON.stringify(actual)} vs ${JSON.stringify(expect)}`);

/** 固定"现在"：夹具里 `last_seen_at` 与它对齐 ⇒ 在线判定与墙钟无关。 */
const NOW_MS = Date.parse('2026-11-30T08:00:00.000Z');
const SEEN = '2026-11-30T07:59:00.000Z';

/**
 * 造一台节点台账行（**形状照抄** `AnsNode`：字段一个不少，值取中性）。
 * `status` 是心跳快照——档位就在它的 `tier` 键上（S6 的落点）。
 */
function nodeOf(nodeId: string, opts: { status?: Record<string, unknown> | null; role?: NodeRole } = {}): AnsNode {
  return {
    node_id: nodeId,
    name: nodeId.toUpperCase(),
    api_key_prefix: 'abcdef01',
    resource_group: `node:${nodeId}`,
    platform: 'darwin',
    role: opts.role ?? 'worker',
    weight: 5,
    participate: true,
    capabilities: ['text'],
    card: null,
    status: opts.status === undefined ? {} : opts.status,
    enrolled_at: '2026-11-01T00:00:00.000Z',
    last_seen_at: SEEN,
  };
}

/** 组一屏：本机 `local`、他机若干，`localTier` 由调用方给。 */
function viewOf(nodes: AnsNode[], localTier: 'community' | 'pro' | 'team') {
  return buildClusterView({
    nodes,
    localNodeId: 'local-1',
    localName: 'LOCAL',
    localRole: 'primary',
    local: { running: 1, queued: 0 },
    dispatches: [],
    localTier,
    nowMs: NOW_MS,
  });
}

/** 取某行的 `tier`：**保留 null 原值**（`?? 'MISSING'` 会把 null 吃成哨兵，正是本套件要防的那类"把不知道说成别的"）。 */
const tierById = (v: ReturnType<typeof viewOf>, id: string): unknown => {
  const row = v.nodes.find((r) => r.id === id);
  return row === undefined ? 'MISSING' : row.tier;
};

function readCode(rel: string): string {
  return stripKeepingLines(fs.readFileSync(path.join(ROOT, rel), 'utf-8')).join('\n');
}

// ══════════════════════════════════════════════════════════════════════
// T 三态解析：带值 / 缺字段 / 脏值
// ══════════════════════════════════════════════════════════════════════

function sectionT(): void {
  console.log('\n【T】他机档位三态（环境卡 → 集群行）');

  // T-1 带值：心跳 status.tier = 'pro' ⇒ 行上是 'pro'
  {
    const v = viewOf([nodeOf('local-1'), nodeOf('peer-pro', { status: { tier: 'pro', free_slots: 3 } })], 'community');
    eq(tierById(v, 'peer-pro'), 'pro', 'T-1 ★他机环境卡带 tier ⇒ 行取该值');
    eq(tierById(v, 'local-1'), 'community', 'T-2 本机行仍取本地许可（不被他人影响）');
  }
  // T-3 缺字段：旧版客户端心跳没有 tier ⇒ null（不是 community）
  {
    const v = viewOf([nodeOf('local-1'), nodeOf('peer-old', { status: { free_slots: 2 } })], 'pro');
    eq(tierById(v, 'peer-old'), null, 'T-3 ★缺 tier 字段 ⇒ null（不回落默认档）');
    const v2 = viewOf([nodeOf('local-1'), nodeOf('peer-null-status', { status: null })], 'pro');
    eq(tierById(v2, 'peer-null-status'), null, 'T-4 从未心跳（status 为 null）⇒ null（不崩不猜）');
  }
  // T-5 脏值：越界串 / 数字 / 布尔 / 空串 ⇒ 一律 null
  {
    for (const dirty of ['enterprise', 'PRO', '', 3, true]) {
      const v = viewOf([nodeOf('local-1'), nodeOf('peer-dirty', { status: { tier: dirty } })], 'team');
      eq(tierById(v, 'peer-dirty'), null, `T-5 ★脏值 ${JSON.stringify(dirty)} ⇒ null（取值域过 isLicenseTier）`);
    }
  }
  // T-6 三档都认得（词表与 feature-limits 同一份）
  {
    for (const t of ['community', 'pro', 'team'] as const) {
      const v = viewOf([nodeOf('local-1'), nodeOf('peer-x', { status: { tier: t } })], 'community');
      eq(tierById(v, 'peer-x'), t, `T-6 合法档位 ${t} 原样透传`);
    }
  }
}

// ══════════════════════════════════════════════════════════════════════
// L 本机路径（含"本机不在台账"的合成行）
// ══════════════════════════════════════════════════════════════════════

function sectionL(): void {
  console.log('\n【L】本机档位只认本地许可');

  // L-1 本机行 status 里的 tier 与本地许可不一致 ⇒ 以本地许可为准（本机档位是本地实况）
  {
    const v = viewOf([nodeOf('local-1', { status: { tier: 'team' }, role: 'primary' })], 'community');
    eq(tierById(v, 'local-1'), 'community', 'L-1 ★本机行取 localTier（不被自己环境卡上的旧值顶替）');
    eq(v.nodes.find((r) => r.id === 'local-1')?.local, true, 'L-2 本机行标记仍在');
  }
  // L-3 本机不在台账 ⇒ 合成行也带 localTier（别让面板把本机弄丢，也别丢档位）
  {
    const v = viewOf([nodeOf('peer-a', { status: { tier: 'pro' } })], 'team');
    eq(tierById(v, 'local-1'), 'team', 'L-3 ★合成本机行带 localTier');
    eq(v.nodes.length, 2, 'L-4 合成行 + 对端行 = 2 行（本机置顶不丢）');
    eq(tierById(v, 'peer-a'), 'pro', 'L-5 对端行不受本机档位影响');
  }
}

// ══════════════════════════════════════════════════════════════════════
// S 同源与零端点
// ══════════════════════════════════════════════════════════════════════

function sectionS(): void {
  console.log('\n【S】同源与零端点改动');

  const cluster = readCode('apps/worker-ant-desktop/src/main/core/node-cluster.ts');
  const heartbeat = readCode('apps/worker-ant-desktop/src/main/core/node-heartbeat.ts');
  const ansNodes = readCode('apps/ans-server/src/routes/nodes.ts');

  ok(!cluster.includes('isLocal ? input.localTier : null'), 'S-1 ★旧硬编码（他机恒 null）已改掉');
  ok(cluster.includes('tier: isLocal ? input.localTier : tierOf(n)'), 'S-2 他机改走 tierOf（本机仍走 localTier）');
  ok(cluster.includes('isLicenseTier(raw)'), 'S-3 ★取值域收窄引既有 isLicenseTier（不另抄词表）');
  ok(!/LICENSE_TIERS\s*=/.test(cluster), 'S-4 本模块不自建档位词表（词表唯一处在 feature-limits）');
  eq((cluster.match(/function tierOf\(/g) ?? []).length, 1, 'S-5 档位解析只此一处');

  ok(heartbeat.includes('tier: LicenseTier | null'), 'S-6 ★环境快照声明 tier（类型取 LicenseTier）');
  ok(heartbeat.includes('resolveLicenseTier(db as unknown as LicenseSettingDb, opts.licenseOpts)'),
    'S-7 ★档位取既有 resolveLicenseTier（不另判一次许可）');
  ok(heartbeat.includes('licenseOpts?: ResolveLicenseOpts'), 'S-8 许可解析注入点可被回归注入');
  ok(/return null;/.test(heartbeat.split('const tier: LicenseTier | null')[1] ?? ''),
    'S-9 ★读许可失败 ⇒ null（不回落默认档）');
  // 档位**不进能力卡**：卡由工具面派生（能干什么），档由许可派生（买到什么）——两件事不挤一张卡，
  //   否则同一事实两处落点，日后必有一处先腐。
  const card = readCode('apps/worker-ant-desktop/src/main/core/node-card.ts');
  ok(!card.includes('tier'), 'S-10 ★档位不走能力卡（卡答"能干什么"，档答"买到什么"）');
  ok(ansNodes.includes('status_json = ?') && ansNodes.includes('JSON.stringify(body.status)'),
    'S-11 ★ANS 心跳整包落 status_json（跨机可见零端点改动）');
  ok(cluster.includes('num(s.free_slots)'), 'S-12 free_slots 语义未动（null 与 0 仍是两件事）');
  ok(!/fetch\(|axios|http\.request/.test(cluster), 'S-13 本模块零网络（探测留给 S7）');

  // S-14..S-16：**五落点齐**（采集 → status_json → 投影 → 上屏）——R10「加字段沿各落点补」的纪律，
  //   漏一处即"头大脚轻"：他机档位在集群行有了，面板上却还是原始英文键或干脆不显示。
  const view = readCode('apps/worker-ant-desktop/renderer/src/lib/node-view.ts');
  ok(view.includes('tier: isLicenseTier(s.tier) ? s.tier : null'), 'S-14 ★展示投影收窄档位（脏值 ⇒ null）');
  eq(readNodeEnv({ status: { tier: 'pro' } })?.tier, 'pro', 'S-15 ★投影取得到他机档位（往返后不丢）');
  eq(readNodeEnv({ status: { tier: 'enterprise' } })?.tier, null, 'S-16 投影对脏值仍为 null（不猜）');
  const page = readCode('apps/worker-ant-desktop/renderer/src/pages/PeersPage.tsx');
  ok(page.includes('TIER_LABEL[n.tier]'), 'S-17 ★面板上屏用人话档位名（不直出英文键）');
}

// ══════════════════════════════════════════════════════════════════════
// H 收口卫生
// ══════════════════════════════════════════════════════════════════════

function sectionH(): void {
  console.log('\n【H】收口卫生');

  ok(/^zx_\d{8}(?:_\d+)?$/.test(SELF_ROUND), 'H-1 本轮标识由载体自名派生且格式合法', SELF_ROUND);

  const selfLines = stripKeepingLines(fs.readFileSync(__filename, 'utf-8'));
  const dud = selfLines
    .map((line, i) => ({ line, i }))
    .filter(({ line }) => /(?:eq\([^,)]*,\s*|===?\s*|!==?\s*)'zx_\d{8}(?:_\d+)?'/.test(line));
  ok(dud.length === 0, 'H-2 本套件无「只为下一轮」字面量', dud.map((x) => `${x.i + 1}:${x.line.trim()}`).join(' | '));

  const selfText = fs.readFileSync(__filename, 'utf-8');
  const badGlyphs = [0x2717, 0x2713].map((c) => String.fromCodePoint(c));
  ok(!badGlyphs.some((g) => selfText.includes(g)), 'H-3 本套件文案无失败/通过字形（全量汇总器按失败字形计数）');
  ok(/通过 \/ .*失败/.test(selfText), 'H-4 收尾行如实印出断言数（通过 / 失败）');
}

function main(): void {
  console.log(`rr_${SELF_ROUND} 受控回归（S6：他机档位不再恒 null）`);
  sectionT();
  sectionL();
  sectionS();
  sectionH();
  console.log(`\n${fail === 0 ? 'OK' : 'FAIL'} rr_${SELF_ROUND}: ${pass} 通过 / ${fail} 失败\n`);
  process.exit(fail === 0 ? 0 : 1);
}

main();
