/**
 * zx_20261130_2 S7（批三 · 全景）受控回归 —— 按需拉卡（问对端「此刻能干什么」）。
 *
 * 钉住六件事：
 *   N 正常回卡：假 IO 返回一张合法门牌 ⇒ `ok:true` + `card` + `endpoint`（不落库、不建配对）；
 *   T 超时：假 IO 报超时 ⇒ `ok:false` 且 reason 原样带回（不返回空壳卡）；
 *   V 超体积：假 IO 报 `bodyBytes > 上限` ⇒ `ok:false`；
 *   P 公网拒绝：`8.8.8.8:80` 在 `parseProbeTarget` 就被拒（私网围栏先于任何请求）；
 *   C 5 分钟缓存：TTL 内二次调用命中缓存，假 IO 只被调 1 次；TTL 外重新问；
 *   E 空地址：`ok:false` 且不崩、不臆造默认地址。
 *
 * 纪律：零网络（注入假 IO，全程不出网）/ 零 electron / 零写库；
 *   断言只比取值与包含关系；直跑**生产** `probeNodeCard`，不另造等价物。
 */
import fs from 'node:fs';
import path from 'node:path';
import {
  __resetProbeCacheForTest,
  probeNodeCard,
  PROBE_CACHE_TTL_MS,
  PROBE_MAX_BODY_BYTES,
  PROBE_TIMEOUT_MS,
} from '../apps/worker-ant-desktop/src/main/core/node-probe.js';
import type { AgentCardProbe, AgentDiscoveryIo } from '../apps/worker-ant-desktop/src/main/core/agent-discovery.js';
import { stripKeepingLines } from './lib/rr-pins.js';

const SELF_ROUND = /^rr_(zx_\d{8}(?:_\d+)?)/.exec(path.basename(__filename, '.ts'))?.[1] ?? '';
const ROOT = path.join(__dirname, '..');
const ADDR = '192.168.1.20:8080';

let pass = 0;
let fail = 0;
function ok(cond: boolean, label: string, detail?: string): void {
  if (cond) { pass++; console.log(`  PASS ${label}${detail ? ` — ${detail}` : ''}`); }
  else { fail++; console.error(`  FAIL ${label}${detail ? ` — ${detail}` : ''}`); }
}
const eq = (actual: unknown, expect: unknown, label: string): void =>
  ok(JSON.stringify(actual) === JSON.stringify(expect), label, `${JSON.stringify(actual)} vs ${JSON.stringify(expect)}`);

function readCode(rel: string): string {
  return stripKeepingLines(fs.readFileSync(path.join(ROOT, rel), 'utf-8')).join('\n');
}

/* ── 假 IO（零网络） ─────────────────────────────────────────────────────── */

interface FakeIo extends AgentDiscoveryIo { calls: number }

function fakeIo(handler: (url: URL) => AgentCardProbe): FakeIo {
  const io: FakeIo = {
    calls: 0,
    async probe(url) {
      io.calls += 1;
      return handler(url);
    },
  };
  return io;
}

const cardProbe = (url: URL): AgentCardProbe => ({
  ok: true,
  card: {
    name: '厨房终端',
    description: '会做饭的 AI',
    version: '1.2.0',
    protocol: 'a2a/1',
    intents: ['chat'],
    skills: [{ id: 'cook', name: '做饭' }],
    features: [],
  },
  cardUrl: url.toString(),
  status: 200,
  reason: '',
  bodyBytes: 320,
});

/* ── N 正常回卡 ──────────────────────────────────────────────────────────── */

async function sectionN(): Promise<void> {
  console.log('\n【N】正常回卡');
  __resetProbeCacheForTest();
  const io = fakeIo(cardProbe);
  const r = await probeNodeCard({ address: ADDR }, { io, nowMs: 1_000 });
  eq(r.ok, true, 'N-1 ok=true');
  eq(r.card?.name, '厨房终端', 'N-2 卡片名原样带回');
  eq(r.endpoint, 'http://192.168.1.20:8080', 'N-3 endpoint 为 scheme://host:port');
  eq(r.fromCache, undefined, 'N-4 首次调用不是缓存命中');
  ok(io.calls >= 1, 'N-5 至少发出 1 次请求', String(io.calls));
}

/* ── T 超时 ──────────────────────────────────────────────────────────────── */

async function sectionT(): Promise<void> {
  console.log('\n【T】超时');
  __resetProbeCacheForTest();
  const io = fakeIo(() => ({
    ok: false, card: null, cardUrl: null, status: null,
    reason: `探测超时（>${PROBE_TIMEOUT_MS}ms）`, bodyBytes: 0,
  }));
  const r = await probeNodeCard({ address: '192.168.1.21:9000' }, { io, nowMs: 1_000 });
  eq(r.ok, false, 'T-1 ok=false');
  eq(r.card, undefined, 'T-2 不返回空壳卡');
  ok((r.reason ?? '').includes('超时'), 'T-3 原因如实带回超时', r.reason ?? '');
}

/* ── V 超体积 ────────────────────────────────────────────────────────────── */

async function sectionV(): Promise<void> {
  console.log('\n【V】超体积拒绝');
  __resetProbeCacheForTest();
  const io = fakeIo(() => ({
    ok: false, card: null, cardUrl: null, status: 200,
    reason: `响应体超过上限（${PROBE_MAX_BODY_BYTES} 字节），已断开`,
    bodyBytes: PROBE_MAX_BODY_BYTES + 1,
  }));
  const r = await probeNodeCard({ address: '192.168.1.22:9000' }, { io, nowMs: 1_000 });
  eq(r.ok, false, 'V-1 ok=false');
  ok((r.reason ?? '').includes('上限'), 'V-2 原因含体积上限', r.reason ?? '');
}

/* ── P 公网拒绝 ──────────────────────────────────────────────────────────── */

async function sectionP(): Promise<void> {
  console.log('\n【P】公网地址拒绝');
  __resetProbeCacheForTest();
  const io = fakeIo(cardProbe);
  const r = await probeNodeCard({ address: '8.8.8.8:80' }, { io, nowMs: 1_000 });
  eq(r.ok, false, 'P-1 公网字面 IP 被拒');
  eq(io.calls, 0, 'P-2 围栏先于请求：假 IO 一次都没被调');
  ok((r.reason ?? '').includes('私网'), 'P-3 原因说明只允许私网', r.reason ?? '');
}

/* ── C 5 分钟缓存 ────────────────────────────────────────────────────────── */

async function sectionC(): Promise<void> {
  console.log('\n【C】5 分钟缓存');
  __resetProbeCacheForTest();
  const io = fakeIo(cardProbe);
  const first = await probeNodeCard({ address: ADDR }, { io, nowMs: 10_000 });
  const second = await probeNodeCard({ address: ADDR }, { io, nowMs: 10_000 + PROBE_CACHE_TTL_MS - 1 });
  eq(first.ok, true, 'C-1 首次成功');
  eq(second.ok, true, 'C-2 TTL 内二次仍成功');
  eq(second.fromCache, true, 'C-3 TTL 内二次标 fromCache');
  eq(io.calls, 1, 'C-4 TTL 内假 IO 只被调 1 次');
  const third = await probeNodeCard({ address: ADDR }, { io, nowMs: 10_000 + PROBE_CACHE_TTL_MS });
  eq(third.fromCache, undefined, 'C-5 TTL 外不再是缓存命中');
  eq(io.calls, 2, 'C-6 TTL 外重新请求（累计 2 次）');
  eq(PROBE_CACHE_TTL_MS, 5 * 60_000, 'C-7 缓存 TTL = 5 分钟');
}

/* ── E 空地址 ────────────────────────────────────────────────────────────── */

async function sectionE(): Promise<void> {
  console.log('\n【E】空地址不臆造');
  __resetProbeCacheForTest();
  const io = fakeIo(cardProbe);
  const r = await probeNodeCard({ address: '   ' }, { io, nowMs: 1_000 });
  eq(r.ok, false, 'E-1 空地址 ok=false');
  eq(io.calls, 0, 'E-2 空地址不发请求');
  ok((r.reason ?? '').includes('未提供对端地址'), 'E-3 原因说明需给地址', r.reason ?? '');
}

/* ── H 收口卫生 ──────────────────────────────────────────────────────────── */

function sectionH(): void {
  console.log('\n【H】边界常量 + 收口');
  const code = readCode('apps/worker-ant-desktop/src/main/core/node-probe.ts');
  ok(/isPrivate|私网/.test(code), 'H-1 文件含私网判定（沿用发现模块纪律）');
  eq(PROBE_TIMEOUT_MS, 3000, 'H-2 超时 3000ms');
  eq(PROBE_MAX_BODY_BYTES, 64 * 1024, 'H-3 体积上限 64KB');
  ok(!/INSERT INTO|UPDATE |DELETE FROM/.test(code), 'H-4 探测模块零写库');
  ok(/^zx_\d{8}(?:_\d+)?$/.test(SELF_ROUND), 'H-5 本轮标识由载体自名派生且格式合法', SELF_ROUND);
  const selfText = fs.readFileSync(__filename, 'utf-8');
  const badGlyphs = [0x2717, 0x2713].map((c) => String.fromCodePoint(c));
  ok(!badGlyphs.some((g) => selfText.includes(g)), 'H-6 本套件文案无失败/通过字形');
  ok(/通过 \/ .*失败/.test(selfText), 'H-7 收尾行如实印出断言数');
}

async function main(): Promise<void> {
  console.log(`rr_${SELF_ROUND} 受控回归（S7：按需拉卡）`);
  await sectionN();
  await sectionT();
  await sectionV();
  await sectionP();
  await sectionC();
  await sectionE();
  sectionH();
  console.log(`\n${fail === 0 ? 'OK' : 'FAIL'} rr_${SELF_ROUND}: ${pass} 通过 / ${fail} 失败\n`);
  process.exit(fail === 0 ? 0 : 1);
}

void main();
