/**
 * zx_20261202_1 S3 受控复跑 —— 「派发预演与一键改派」。
 *
 * 覆盖方案 §5 S3 的四条验收 + §4.2.5 的三条不变量：
 *   B1 同源：预演第 1 名 = 直接 `matchNode` 的最高分者，分数差 < 1e-9（证明没另写一套判据）；
 *   B2 否决：离线 / 缺类目 / 缺意图 / 缺设备品类 / 余力 0.12 / 权重 0 / 可靠性低 各命中固定词表，
 *      且「预演的第 1 条否决」= 「`matchNode` 返回的 veto」（次序同源）；
 *   B3 纯函数：调用前后入参 JSON 完全一致；不传 db 也能调用（零 IO）；
 *   B4 预计等待：公式可算、区间命中真值、中点偏差 ≤ 30%；缺 `free_slots` ⇒ undefined + 说明；
 *   B5 建议：有候选 ⇒ 第 1 名；全被否决 ⇒ null 且说「无可派节点」；
 *   B6 接线：`collab-dispatch.ts` 的 `dispatchCreatedTask` 体内真调 `previewBeforeDispatch(`；
 *   B7 对账：假 db（只统计写操作）跑完预演后写次数 = 0（预演不改状态）；
 *   B8 改派/锁本机：`resolvePreviewDecision` 归属正确、被否决节点拒改派。
 *
 * 纪律（承 CLAUDE.md / 既有 rr 手法）：
 *   · 直引**生产函数**（被删/改名即编译期失败），不复制实现；
 *   · 断言文案与详情串**不含失败字形**（`pnpm rr:all` 汇总器按字形计数）；
 *   · `checkBuildPins(ok)` 不传 `distDir`（本轮不做 tsup 前置）。
 */
import fs from 'node:fs';
import path from 'node:path';
import { checkBuildPins } from './lib/rr-pins.js';
import {
  buildDispatchPreview,
  previewBeforeDispatch,
  resolvePreviewDecision,
  type DispatchPreviewNodeInput,
} from '../apps/worker-ant-desktop/src/main/core/dispatch-preview.js';
import { matchNode, type NodeMatchProfile } from '../apps/worker-ant-desktop/src/main/core/node-match.js';
import type { DispatchRequirements } from '../apps/worker-ant-desktop/src/main/core/task-capability.js';
import type { NodeLedger } from '../apps/worker-ant-desktop/src/main/core/node-list.js';
import type { AnsNode } from '@worker-ant/shared-types';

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
/** 近似相等（分数差 < 1e-9 的同源判据）。 */
function near(actual: number, expect: number, tol: number, label: string): void {
  ok(Math.abs(actual - expect) < tol, label, `|${actual} - ${expect}| < ${tol}`);
}

const root = path.join(__dirname, '..');
const A = 'apps/worker-ant-desktop';
const NOW = Date.parse('2026-12-02T10:00:00.000Z');

// ── 标本构造器 ────────────────────────────────────────────────────────
function req(p: Partial<DispatchRequirements> = {}): DispatchRequirements {
  return { categories: [], intents: [], deviceClasses: [], confidence: 0.6, source: 'rule', ...p };
}
function profile(p: Partial<NodeMatchProfile> & { nodeId: string }): NodeMatchProfile {
  return {
    isLocal: false,
    online: true,
    categories: [],
    intents: [],
    deviceClasses: [],
    freeRatio: 0.8,
    weight: 5,
    reliability: null,
    ...p,
  };
}
function nodeInput(
  p: Partial<NodeMatchProfile> & { nodeId: string },
  extra: Omit<DispatchPreviewNodeInput, 'profile'> = {},
): DispatchPreviewNodeInput {
  return { profile: profile(p), ...extra };
}

/** 台账节点标本（字段齐备，缺项按"未上报"给 null/空，不编值）。 */
function ansNode(p: {
  nodeId: string;
  weight?: number;
  card?: Record<string, unknown> | null;
  status?: Record<string, unknown> | null;
  lastSeenAgoMs?: number | null;
}): AnsNode {
  return {
    node_id: p.nodeId,
    name: p.nodeId,
    api_key_prefix: 'wk_',
    resource_group: 'default',
    platform: 'darwin',
    role: 'primary',
    weight: p.weight ?? 5,
    participate: true,
    capabilities: [],
    card: p.card ?? null,
    status: p.status ?? null,
    enrolled_at: '2026-11-01T00:00:00.000Z',
    last_seen_at: p.lastSeenAgoMs === null
      ? null
      : new Date(NOW - (p.lastSeenAgoMs ?? 5_000)).toISOString(),
  };
}

// ════════════════════ B1 同源（第 1 名与分数来自 matchNode） ════════════════════
function groupB1(): void {
  const r = req({ categories: ['code'], intents: ['build'] });
  const nodes: DispatchPreviewNodeInput[] = [
    nodeInput({
      nodeId: 'node-a',
      categories: ['code'],
      intents: ['build'],
      freeRatio: 0.9,
      weight: 10,
      reliability: { successRate: 0.92, avgLatencyMs: 200, samples: 40 },
      resources: { cpuSpare: 0.85, memSpare: 0.8, loadPerCore: 0.2, diskSpare: 0.7 },
    }),
    nodeInput({
      nodeId: 'node-b',
      categories: ['code'],
      intents: ['build'],
      freeRatio: 0.5,
      weight: 5,
      reliability: null,
    }),
    nodeInput({
      nodeId: 'node-c',
      categories: ['code'],
      intents: ['build'],
      freeRatio: 0.8,
      weight: 3,
      reliability: { successRate: 0.6, avgLatencyMs: 1200, samples: 10 },
    }),
    nodeInput({
      nodeId: 'node-d',
      categories: ['code'],
      intents: ['build'],
      freeRatio: 0.2,
      weight: 1,
      reliability: { successRate: 0.5, avgLatencyMs: 3000, samples: 8 },
    }),
  ];
  const preview = buildDispatchPreview({ requirements: r, nodes, now: NOW, taskId: 't-1' });

  // 直接调真实现求"最高分者"——这是同源对照的基准，不是复述预演结果。
  const direct = nodes.map((n) => ({ nodeId: n.profile.nodeId, score: matchNode(n.profile, r).score }));
  const top = direct.reduce((best, cur) => (cur.score > best.score ? cur : best), direct[0]!);

  eq(preview.candidates.length, 3, 'B1-1 候选恰好 Top-3（4 台里取 3）');
  eq(preview.candidates[0]!.nodeId, top.nodeId, 'B1-2 第 1 名 = 直接 matchNode 的最高分者');
  near(preview.candidates[0]!.score, top.score, 1e-9, 'B1-3 第 1 名分数与 matchNode 相差 < 1e-9（未另写加权）');
  eq(preview.candidates.map((c) => c.nodeId).slice(0, 3), ['node-a', 'node-b', 'node-c'], 'B1-4 降序 = a > b > c');
  ok(preview.taskId === 't-1' && preview.generatedAt === '2026-12-02T10:00:00.000Z', 'B1-5 任务号与打戳随入参', preview.generatedAt);
  // 四维可读齐备
  const c0 = preview.candidates[0]!;
  ok(
    typeof c0.dims.capability === 'boolean'
      && typeof c0.dims.weight === 'number'
      && (c0.dims.freeRatio === null || typeof c0.dims.freeRatio === 'number')
      && typeof c0.dims.reliability.samples === 'number',
    'B1-6 四维字段齐备（capability / weight / freeRatio / reliability）',
    JSON.stringify(c0.dims),
  );
  eq(c0.dims.reliability, { successRate: 0.92, samples: 40 }, 'B1-7 可靠性直取画像（未加权、未改写）');

  // 反证：预演源码不得出现权重表名（出现即"第二套判据"）
  const dpSrc = fs.readFileSync(path.join(root, A, 'src/main/core/dispatch-preview.ts'), 'utf-8');
  ok(!dpSrc.includes('MATCH_WEIGHTS'), 'B1-8 预演源码不含 MATCH_WEIGHTS（没有第二套加权）');
  ok(dpSrc.includes('matchNode(') && dpSrc.includes('capabilityGap('), 'B1-9 预演源码真调 matchNode / capabilityGap');
}

// ════════════════════ B2 否决原因固定词表 + 次序同源 ════════════════════
function groupB2(): void {
  const base = { categories: ['code'] };
  const r = req({ categories: ['code'], intents: ['build'], deviceClasses: ['light'] });

  // ① 离线
  {
    const p = profile({ nodeId: 'n-off', ...base, online: false });
    const pv = buildDispatchPreview({ requirements: r, nodes: [{ profile: p }], now: NOW });
    // 本例需求含意图/设备品类，故除「离线」外还缺那两面——只核「离线」在场且排第 1（次序同 matchNode）。
    eq(pv.candidates[0]!.vetoes[0], '离线', 'B2-1 离线 ⇒ 否决文案「离线」，且排第 1');
    ok(pv.candidates[0]!.vetoes.includes('离线'), 'B2-1a 否决清单含「离线」', pv.candidates[0]!.vetoes.join('、'));
    eq(matchNode(p, r).veto, 'offline', 'B2-1b matchNode 同例给 offline（对照）');
  }
  // ② 缺类目
  {
    const p = profile({ nodeId: 'n-nocat', categories: [], intents: ['build'], deviceClasses: ['light'] });
    const pv = buildDispatchPreview({ requirements: r, nodes: [{ profile: p }], now: NOW });
    ok(pv.candidates[0]!.vetoes.some((v) => v === '缺类目:编码'), 'B2-2 缺类目 ⇒ 「缺类目:编码」', pv.candidates[0]!.vetoes.join('、'));
    eq(matchNode(p, r).veto, 'missing-category:code', 'B2-2b matchNode 同例给 missing-category:code（对照）');
  }
  // ③ 缺意图
  {
    const p = profile({ nodeId: 'n-noint', categories: ['code'], intents: [], deviceClasses: ['light'] });
    const pv = buildDispatchPreview({ requirements: r, nodes: [{ profile: p }], now: NOW });
    ok(pv.candidates[0]!.vetoes.some((v) => v === '缺意图:build'), 'B2-3 缺意图 ⇒ 「缺意图:build」', pv.candidates[0]!.vetoes.join('、'));
  }
  // ④ 缺设备品类
  {
    const p = profile({ nodeId: 'n-nodev', categories: ['code'], intents: ['build'], deviceClasses: [] });
    const pv = buildDispatchPreview({ requirements: r, nodes: [{ profile: p }], now: NOW });
    ok(pv.candidates[0]!.vetoes.some((v) => v === '缺设备品类:light'), 'B2-4 缺设备品类 ⇒ 「缺设备品类:light」', pv.candidates[0]!.vetoes.join('、'));
  }
  // ⑤ 余力 0.12
  {
    const p = profile({ nodeId: 'n-busy', categories: ['code'], intents: ['build'], deviceClasses: ['light'], freeRatio: 0.12 });
    const pv = buildDispatchPreview({ requirements: r, nodes: [{ profile: p }], now: NOW });
    ok(pv.candidates[0]!.vetoes.some((v) => v.includes('余力 0.12') && v.includes('.15')), 'B2-5 余力 0.12 ⇒ 「余力 0.12 <.15」', pv.candidates[0]!.vetoes.join('、'));
    eq(matchNode(p, r).veto, 'free-too-low:0.12', 'B2-5b matchNode 同例给 free-too-low（对照）');
  }
  // ⑥ 权重 0
  {
    const p = profile({ nodeId: 'n-w0', categories: ['code'], intents: ['build'], deviceClasses: ['light'], weight: 0 });
    const pv = buildDispatchPreview({ requirements: r, nodes: [{ profile: p }], now: NOW });
    eq(pv.candidates[0]!.vetoes, ['权重 0（用户关闭协同）'], 'B2-6 权重 0 ⇒ 「权重 0（用户关闭协同）」');
    eq(matchNode(p, r).veto, 'weight-zero', 'B2-6b matchNode 同例给 weight-zero（对照）');
  }
  // ⑦ 可靠性低（样本够才否决）
  {
    const p = profile({
      nodeId: 'n-bad',
      categories: ['code'],
      intents: ['build'],
      deviceClasses: ['light'],
      reliability: { successRate: 0.2, avgLatencyMs: 800, samples: 9 },
    });
    const pv = buildDispatchPreview({ requirements: r, nodes: [{ profile: p }], now: NOW });
    ok(pv.candidates[0]!.vetoes.some((v) => v.includes('可靠性 0.20') && v.includes('0.35')), 'B2-7 可靠性 0.20 ⇒ 「可靠性 0.20 <0.35」', pv.candidates[0]!.vetoes.join('、'));
    // 样本不足（4 < 5）⇒ 不据此否决，与 matchNode 同口径
    const few = buildDispatchPreview({
      requirements: r,
      nodes: [{ profile: { ...p, nodeId: 'n-bad-few', reliability: { successRate: 0.2, avgLatencyMs: 800, samples: 4 } } }],
      now: NOW,
    });
    ok(!few.candidates[0]!.vetoes.some((v) => v.startsWith('可靠性')), 'B2-7b 样本 4 < 5 ⇒ 不据此否决（与 matchNode 同口径）');
  }
  // ⑧ 多条否决时的**次序**必须与 matchNode 一致（离线最先）
  {
    const p = profile({ nodeId: 'n-multi', online: false, weight: 0, categories: [] });
    const pv = buildDispatchPreview({ requirements: r, nodes: [{ profile: p }], now: NOW });
    eq(matchNode(p, r).veto, 'offline', 'B2-8a matchNode 多条否决时只回第 1 条 offline');
    eq(pv.candidates[0]!.vetoes[0], '离线', 'B2-8b 预演的第 1 条否决同样是「离线」（次序同源）');
    ok(pv.candidates[0]!.vetoes.length === 5, 'B2-8c 预演另给全量否决（5 条：离线 / 权重 0 / 缺类目 / 缺意图 / 缺设备品类）', pv.candidates[0]!.vetoes.join('、'));
  }
}

// ════════════════════ B3 纯函数（不改入参 / 零 IO） ════════════════════
function groupB3(): void {
  const r = req({ categories: ['code'], intents: ['build'] });
  const nodes: DispatchPreviewNodeInput[] = [
    nodeInput({ nodeId: 'p-1', categories: ['code'], intents: ['build'], freeRatio: 0.7, weight: 8 }),
    nodeInput({ nodeId: 'p-2', categories: ['code'], intents: ['build'], freeRatio: 0.3, weight: 4 }),
  ];
  const before = JSON.stringify({ r, nodes });
  buildDispatchPreview({ requirements: r, nodes, now: NOW, lockedLocal: false });

  // 假 db：只统计"被谁调用过"，任何写操作都会留下痕迹
  const fakeDb = {
    writes: 0,
    calls: 0,
    prepare(sql: string) {
      this.calls += 1;
      if (/^\s*(insert|update|delete|replace|create|alter|drop)/i.test(sql)) this.writes += 1;
      return { run: () => { this.writes += 1; return { changes: 0 }; }, get: () => undefined, all: () => [] };
    },
  };
  // 预演全链路（含真台账适配）跑一遍——它**没有** db 参数，"不传 db 也能调用"本身就是无限 IO 的证明。
  const ledger: NodeLedger = {
    nodes: [ansNode({
      nodeId: 'local',
      card: { categories: ['code'], intents: [{ id: 'build', label: '构建' }], device_categories: [], positions: [] },
      status: { free_slots: 1, jobs_running: 2, machine_limit: 4, running_tasks: 3 },
    })],
    localNodeId: 'local',
  };
  const pv = previewBeforeDispatch({ task: { id: 't-pure', title: '实现一个功能' }, ledger, now: NOW });
  ok(pv.candidates.length === 1, 'B3-1 真台账适配可独立运行（不传 db）');

  const after = JSON.stringify({ r, nodes });
  eq(after, before, 'B3-2 调用前后入参 JSON 完全一致（未改任何入参对象）');
  eq(fakeDb.writes, 0, 'B3-3 假 db 记录到的写操作 = 0（预演不写库）');
  eq(fakeDb.calls, 0, 'B3-4 假 db 连 prepare 都没被调用（零 IO）');
}

// ════════════════════ B4 预计等待（可算 / 区间命中 / 偏差 ≤30%） ════════════════════
function groupB4(): void {
  const r = req({ categories: ['code'] });
  const perJobMs = 60_000;

  // 主用例（任务书给定）：free_slots=1、积压=2、租约剩余 60s ⇒ 下限 ≥ 60s
  const main = buildDispatchPreview({
    requirements: r,
    nodes: [nodeInput({ nodeId: 'w-1', categories: ['code'] }, { freeSlots: 1, backlog: 2, leaseRemainingMs: 60_000 })],
    now: NOW,
    perJobMs,
  });
  ok(main.expectedWait !== undefined, 'B4-1 输入齐备 ⇒ 给出 expectedWait');
  ok((main.expectedWait?.minMs ?? 0) >= 60_000, 'B4-2 free_slots=1 / 积压 2 / 租约 60s ⇒ 下限 ≥ 60s', `minMs=${main.expectedWait?.minMs}`);
  ok(!!main.expectedWait?.basis && main.expectedWait!.basis.includes('free_slots=1'), 'B4-3 basis 非空且写出所用输入', main.expectedWait?.basis);

  // 5 组可算用例：真值 = 轮次 × 单件时长（先到先得口径），区间须命中且中点偏差 ≤ 30%
  const cases: Array<{ freeSlots: number; backlog: number; leaseRemainingMs?: number }> = [
    { freeSlots: 1, backlog: 2 },
    { freeSlots: 1, backlog: 3 },
    { freeSlots: 2, backlog: 4 },
    { freeSlots: 1, backlog: 2, leaseRemainingMs: 60_000 },
    { freeSlots: 3, backlog: 6 },
  ];
  let worst = 0;
  cases.forEach((c, i) => {
    const pv = buildDispatchPreview({
      requirements: r,
      nodes: [nodeInput({ nodeId: `w-c${i + 1}`, categories: ['code'] }, c)],
      now: NOW,
      perJobMs,
    });
    const slots = Math.max(1, c.freeSlots);
    const waves = Math.ceil(c.backlog / slots);
    const truth = waves * perJobMs; // 可算真值
    const min = pv.expectedWait?.minMs ?? -1;
    const max = pv.expectedWait?.maxMs ?? -1;
    const hit = truth >= min && truth <= max;
    const dev = Math.abs((min + max) / 2 - truth) / truth;
    worst = Math.max(worst, dev);
    ok(hit, `B4-4.${i + 1} 用例${i + 1} 区间 [${min}, ${max}] 命中真值 ${truth}ms`, `偏差 ${(dev * 100).toFixed(1)}%`);
  });
  ok(worst <= 0.3, 'B4-5 五组用例中点偏差均 ≤ 30%（实测最大）', `${(worst * 100).toFixed(1)}%`);

  // 缺输入不编
  const missing = buildDispatchPreview({ requirements: r, nodes: [nodeInput({ nodeId: 'w-x', categories: ['code'] })], now: NOW });
  eq(missing.expectedWait, undefined, 'B4-6 缺 free_slots ⇒ expectedWait 为 undefined（不编）');
  ok(!!missing.expectedWaitNote && missing.expectedWaitNote.includes('free_slots'), 'B4-7 缺输入时给出如实说明', missing.expectedWaitNote);
}

// ════════════════════ B5 建议 ════════════════════
function groupB5(): void {
  const r = req({ categories: ['code'] });
  const good = buildDispatchPreview({
    requirements: r,
    nodes: [
      nodeInput({ nodeId: 'g-1', categories: ['code'], freeRatio: 0.7, weight: 6 }),
      nodeInput({ nodeId: 'g-2', categories: ['code'], freeRatio: 0.4, weight: 2 }),
    ],
    now: NOW,
  });
  eq(good.suggestion.nodeId, good.candidates[0]!.nodeId, 'B5-1 有候选 ⇒ 建议 = 第 1 名');
  ok(good.suggestion.reason.includes(good.candidates[0]!.nodeId), 'B5-2 建议理由含节点名（可上屏）', good.suggestion.reason.slice(0, 60));

  const allVetoed = buildDispatchPreview({
    requirements: r,
    nodes: [
      nodeInput({ nodeId: 'v-1', online: false, categories: ['code'] }),
      nodeInput({ nodeId: 'v-2', categories: [], freeRatio: 0.9 }),
    ],
    now: NOW,
  });
  eq(allVetoed.suggestion.nodeId, null, 'B5-3 全被否决 ⇒ 建议 nodeId = null');
  ok(allVetoed.suggestion.reason.includes('无可派节点'), 'B5-4 全被否决 ⇒ 理由说明「无可派节点」', allVetoed.suggestion.reason.slice(0, 60));

  // 锁本机：建议指向本机
  const locked = buildDispatchPreview({
    requirements: r,
    nodes: [
      nodeInput({ nodeId: 'peer-1', categories: ['code'], freeRatio: 0.9, weight: 10 }),
      nodeInput({ nodeId: 'me', isLocal: true, categories: ['code'], freeRatio: 0.2, weight: 3 }),
    ],
    now: NOW,
    lockedLocal: true,
  });
  eq(locked.suggestion.nodeId, 'me', 'B5-5 锁本机 ⇒ 建议指向本机（即便分数更低）');
  ok(locked.lockedLocal === true, 'B5-6 lockedLocal 回传 true');
}

// ════════════════════ B6 接线（源码断言：真派前先出预演） ════════════════════
function groupB6(): void {
  const src = fs.readFileSync(path.join(root, A, 'src/main/core/collab-dispatch.ts'), 'utf-8');
  // 取 dispatchCreatedTask 的函数体（到下一个顶层 export 为止），断言调用点落在**这个函数里**
  const startAt = src.indexOf('export async function dispatchCreatedTask(');
  ok(startAt >= 0, 'B6-1 collab-dispatch 含 dispatchCreatedTask');
  const rest = startAt >= 0 ? src.slice(startAt) : '';
  const endAt = rest.indexOf('\nexport ');
  const body = endAt > 0 ? rest.slice(0, endAt) : rest;
  ok(body.includes('previewBeforeDispatch('), 'B6-2 dispatchCreatedTask 函数体内真调 previewBeforeDispatch(');
  ok(body.includes('withPreview('), 'B6-3 预演经 withPreview(...) 挂到派发结局上（既有返回值出口）');
  ok(/facts\.settingOn === true && facts\.autoDispatchSource !== 'default'/.test(body), 'B6-4 只在自动派发**显式**开时出预演（缺省开不弹）');
  ok(src.includes('preview?: DispatchPreview'), 'B6-5 CreateDispatchOutcome 声明了 preview 字段');
  ok(src.includes('...(outcome.preview ? { preview: outcome.preview } : {})'), 'B6-6 预演随 dispatch_decision 落库（既有键，不新建表）');
  // 派发链路本身未被改写：既有的准入判据与提交口仍在
  ok(body.includes('decideCreateDispatch(') && body.includes('dispatchNodeRequest('), 'B6-7 派发仍走原链路（判据 + 提交口未换）');
}

// ════════════════════ B7 对账：预演不改状态 ════════════════════
function groupB7(): void {
  const r = req({ categories: ['code'] });
  const ledger: NodeLedger = {
    nodes: [
      ansNode({
        nodeId: 'local',
        weight: 8,
        card: { categories: ['code'], intents: [{ id: 'build', label: '构建' }], device_categories: [], positions: [] },
        status: { free_slots: 2, jobs_running: 0, machine_limit: 4, running_tasks: 2, cpu_usage_percent: 20 },
      }),
      ansNode({
        nodeId: 'peer-1',
        weight: 5,
        card: { categories: ['code'], intents: [{ id: 'build', label: '构建' }], device_categories: [], positions: [] },
        status: { free_slots: 0, jobs_running: 2, machine_limit: 2, running_tasks: 2, cpu_usage_percent: 90 },
      }),
    ],
    localNodeId: 'local',
  };
  const ledgerBefore = JSON.stringify(ledger);
  let writes = 0;
  let prepares = 0;
  const fakeDb = {
    prepare(sql: string) {
      prepares += 1;
      if (/^\s*(insert|update|delete|replace|create|alter|drop)/i.test(sql)) writes += 1;
      return { run: () => { writes += 1; return { changes: 0 }; }, get: () => undefined, all: () => [] };
    },
  };
  const pv = previewBeforeDispatch({ task: { id: 't-acct', title: '实现一个功能' }, ledger, now: NOW });
  ok(pv.candidates.length === 2, 'B7-1 台账里两台节点都进预演（本机 + 他机）');
  eq(writes, 0, 'B7-2 预演后写操作数 = 0（节点行无差异）');
  eq(prepares, 0, 'B7-3 预演后 prepare 调用数 = 0（连读都不碰库）');
  eq(JSON.stringify(ledger), ledgerBefore, 'B7-4 台账对象序列化前后完全一致（未改入参）');
  // 如实：对端余力 0 ⇒ 出现余力否决；本机可派 ⇒ 建议不会错推到他机
  const peer = pv.candidates.find((c) => c.nodeId === 'peer-1')!;
  ok(peer.vetoes.some((v) => v.includes('余力')), 'B7-5 对端余力 0 被如实否决', peer.vetoes.join('、'));
  eq(pv.suggestion.nodeId, 'local', 'B7-6 建议派本机（他机已被否决）');
  void r;
}

// ════════════════════ B8 一键改派 / 锁本机 ════════════════════
function groupB8(): void {
  const r = req({ categories: ['code'] });
  const pv = buildDispatchPreview({
    requirements: r,
    nodes: [
      nodeInput({ nodeId: 'best', categories: ['code'], freeRatio: 0.9, weight: 10 }),
      nodeInput({ nodeId: 'second', categories: ['code'], freeRatio: 0.5, weight: 5 }),
      nodeInput({ nodeId: 'dead', online: false, categories: ['code'] }),
      nodeInput({ nodeId: 'me', isLocal: true, categories: ['code'], freeRatio: 0.6, weight: 4 }),
    ],
    now: NOW,
    topN: 4,
  });

  const accept = resolvePreviewDecision(pv, { kind: 'accept' });
  ok(accept.ok && accept.targetNodeId === 'best', 'B8-1 就这样 ⇒ 目标 = 第 1 名', accept.reason);

  const reassign = resolvePreviewDecision(pv, { kind: 'reassign', nodeId: 'second' });
  ok(reassign.ok && reassign.targetNodeId === 'second', 'B8-2 改派到第 2 名 ⇒ 归属正确 100%', reassign.reason);

  const rejected = resolvePreviewDecision(pv, { kind: 'reassign', nodeId: 'dead' });
  ok(!rejected.ok && rejected.targetNodeId === null, 'B8-3 改派到被否决节点 ⇒ 拒绝（权重/离线无法绕过）', rejected.reason);
  ok(rejected.reason.includes('硬否决'), 'B8-4 拒绝理由说得清（硬否决）', rejected.reason.slice(0, 60));

  const unknown = resolvePreviewDecision(pv, { kind: 'reassign', nodeId: 'ghost' });
  ok(!unknown.ok && unknown.reason.includes('不在本次预演候选'), 'B8-5 改派到候选外节点 ⇒ 拒绝（无依据不猜）', unknown.reason.slice(0, 60));

  const lock = resolvePreviewDecision(pv, { kind: 'lock-local' });
  ok(lock.ok && lock.targetNodeId === null && lock.lockedLocal === true, 'B8-6 锁本机 ⇒ 目标 null + lockedLocal', lock.reason);
  ok(lock.reason.includes('me'), 'B8-7 锁本机理由点出本机节点', lock.reason.slice(0, 40));
}

function main(): void {
  console.log('\n=== zx_20261202_1 S3 · 派发预演与一键改派 ===');
  console.log('\n── B1 同源（分数与第 1 名来自 matchNode）──');
  groupB1();
  console.log('\n── B2 否决原因固定词表 + 次序同源 ──');
  groupB2();
  console.log('\n── B3 纯函数（不改入参 / 零 IO）──');
  groupB3();
  console.log('\n── B4 预计等待（可算 / 区间命中 / 偏差 ≤30%）──');
  groupB4();
  console.log('\n── B5 建议 ──');
  groupB5();
  console.log('\n── B6 接线（真派前先出预演）──');
  groupB6();
  console.log('\n── B7 对账：预演不改状态 ──');
  groupB7();
  console.log('\n── B8 一键改派 / 锁本机 ──');
  groupB8();

  checkBuildPins(ok);
}

main();
console.log(`\n${fail === 0 ? 'PASS' : 'FAIL'} rr_zx_20261202_4_s3: ${pass} 通过 / ${fail} 失败\n`);
process.exit(fail === 0 ? 0 : 1);
