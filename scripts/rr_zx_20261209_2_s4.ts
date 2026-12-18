/**
 * zx_20261209_2 S4「恒」受控回归：看门狗把「首包慢」与「流中途卡死」分开判。
 *
 * 真标本（`zx_20261209_1_monitor_findings.md` F4）：两次 `watchdog_idle_timeout` ~186s / ~183s。
 * 流式每 chunk 都 `touchActivity`，故 180s 无活动只可能是**模型端点首包前**的真空窗——
 * 大输入下端点首包 > 180s 曾被执行体自己的看门狗误杀。本次给首包前 2× 宽限，
 * 首 token 到达后回 180s；`orphanMs` 与既有判定次序一律不动。
 *
 * 判据（全部假时钟，纯函数直跑）：
 *   S4-1 无模型调用：179s 不动、180s 杀（旧行为逐值不变）；
 *   S4-2 模型调用在飞、无首 token：180s/200s 不杀；整 360s 到阈值才杀；
 *   S4-3 收到首 token 后：再闲置 180s 即杀（宽限只在首包前）；
 *   S4-4 首包宽限不影响 orphan（abort 后 30s 未观测照样判孤儿）；
 *   S4-5 阈值配置：未设 ⇒ 2×idle 派生；显式 `WATCHDOG_FIRST_TOKEN_SEC` 优先；
 *   S4-6 接线：执行体三处调用齐全、两分支都在 finally 退出首包态；首包回调只触发一次。
 *
 * 纪律：断言文案不含成功/失败字形（全量汇总按字形计失败数）；轮次由 `path.basename(__filename)` 派生。
 */
import fs from 'node:fs';
import path from 'node:path';
import { checkBuildPins } from './lib/rr-pins.js';
import {
  DEFAULT_WATCHDOG,
  createWatchdogState,
  noteModelCallStart,
  noteFirstToken,
  noteModelCallEnd,
  withWatchdogModelCall,
  noteAbortSent,
  watchdogConfig,
  watchdogVerdict,
} from '../apps/worker-ant-desktop/src/main/core/exec-watchdog.js';
import { makeStreamCallbacks } from '../apps/worker-ant-desktop/src/main/core/run-stream-sdk.js';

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
const A = 'apps/worker-ant-desktop';
/** 轮次从载体自身派生（本文件不写轮次字面量；批次后缀 `_s4` 不属轮次）。 */
const SELF_ROUND = /^(zx_\d{8}(?:_\d+)?)/.exec(path.basename(__filename).replace(/^rr_/, '').replace(/\.ts$/, ''))?.[1] ?? '';
const env = (o: Record<string, string>): NodeJS.ProcessEnv => o as NodeJS.ProcessEnv;

const T0 = 1_700_000_000_000;

async function main(): Promise<void> {
  console.log(`\n【K】构建钉（${SELF_ROUND}）`);
  checkBuildPins(ok, { distDir: path.join(A, 'dist') });

  // ═══ S4-1｜无模型调用：旧行为逐值不变 ═══════════════════════════════════
  console.log('\n【S4-1】无模型调用：179s 不动 / 180s 杀');
  {
    const s = createWatchdogState(T0);
    eq(watchdogVerdict(s, T0 + 179_000).action, 'none', 'S4-1a 179s ⇒ 不动（不该动的标本）');
    eq(watchdogVerdict(s, T0 + 180_000).action, 'abort', 'S4-1b ★整 180s ⇒ abort（阈值是"到"不是"过"）');
    const v = watchdogVerdict(s, T0 + 181_000);
    eq(v.action, 'abort', 'S4-1c 181s ⇒ abort（方案验收值）');
    eq(v.reason, 'watchdog_idle_timeout', 'S4-1d 因由与旧版一致（下游消费不受影响）');
    eq(v.idleMs, 181_000, 'S4-1e 报出的 idleMs 仍是真实空闲毫秒');
  }

  // ═══ S4-2｜首包前：2× 宽限 ═══════════════════════════════════════════════
  console.log('\n【S4-2】模型调用在飞、尚未收到首 token ⇒ 360s 宽限');
  {
    const s = createWatchdogState(T0);
    noteModelCallStart(s, T0);
    eq(watchdogVerdict(s, T0 + 180_000).action, 'none', 'S4-2a 首包前 180s ⇒ 不杀（旧版此处已误杀）');
    eq(watchdogVerdict(s, T0 + 200_000).action, 'none', 'S4-2b 首包前 200s ⇒ 不杀（方案验收值）');
    eq(watchdogVerdict(s, T0 + 359_999).action, 'none', 'S4-2c 359s 尚未到阈值 ⇒ 不杀');
    const v360 = watchdogVerdict(s, T0 + 360_000);
    eq(v360.action, 'abort', 'S4-2d ★整 360s 到阈值 ⇒ abort（宽限不是无限）');
    eq(v360.idleMs, 360_000, 'S4-2e 报出的 idleMs 仍是真实空闲毫秒（不因阈值切换而变）');
    eq(watchdogVerdict(s, T0 + 361_000).action, 'abort', 'S4-2f 361s ⇒ abort（方案验收值）');
  }

  // ═══ S4-3｜首 token 之后：回 180s ════════════════════════════════════════
  console.log('\n【S4-3】收到首 token 后回落到 idleMs');
  {
    const s = createWatchdogState(T0);
    noteModelCallStart(s, T0);
    noteFirstToken(s, T0 + 100_000);
    eq(s.firstTokenAt, T0 + 100_000, 'S4-3a 首包时刻如实落账（0→1 的正面断言）');
    eq(watchdogVerdict(s, T0 + 279_999).action, 'none', 'S4-3b 距首 token 179s ⇒ 不杀');
    eq(watchdogVerdict(s, T0 + 281_000).action, 'abort', 'S4-3c ★距首 token 181s ⇒ abort（普通阈值仍生效）');
    // 只认第一次：后续分片不得把宽限窗口无限续命
    noteFirstToken(s, T0 + 150_000);
    eq(s.firstTokenAt, T0 + 100_000, 'S4-3d 首包时刻只记第一次（后续分片不改写）');
    // 调用结束后退出首包态 ⇒ 恢复 idleMs
    noteModelCallEnd(s);
    eq(s.modelCallStartedAt, null, 'S4-3e 调用结束清 modelCallStartedAt');
    eq(s.firstTokenAt, null, 'S4-3f 调用结束清 firstTokenAt');
    const s2 = createWatchdogState(T0);
    noteModelCallStart(s2, T0);
    noteFirstToken(s2, T0 + 50_000);
    noteModelCallEnd(s2);
    eq(watchdogVerdict(s2, T0 + 50_000 + 181_000).action, 'abort', 'S4-3g ★调用结束后仍按 180s 判（不留"仍在等首包"的假状态）');
  }

  // ═══ S4-4｜首包宽限不影响 orphan ═════════════════════════════════════════
  console.log('\n【S4-4】orphan 判定次序与阈值不变');
  {
    const s = createWatchdogState(T0);
    noteModelCallStart(s, T0);
    noteAbortSent(s, T0);
    // zx_20261214_1 B7（M12）：收尾窗由 30s 放宽到 60s——断言从 DEFAULT_WATCHDOG.orphanMs 派生，不抄常数。
    eq(watchdogVerdict(s, T0 + DEFAULT_WATCHDOG.orphanMs - 1_000).action, 'none', 'S4-4a abort 后未满收尾窗 ⇒ none（不连发）');
    const v = watchdogVerdict(s, T0 + DEFAULT_WATCHDOG.orphanMs);
    eq(v.action, 'orphan', `S4-4b ★abort 后 ${Math.round(DEFAULT_WATCHDOG.orphanMs / 1000)}s 仍未被观测 ⇒ 判孤儿`);
    eq(v.reason, 'abort_not_observed', 'S4-4c 因由与空闲超时分开');
  }

  // ═══ S4-5｜配置派生与覆盖 ════════════════════════════════════════════════
  console.log('\n【S4-5】firstTokenMs 缺省 2×idle，显式变量优先');
  {
    eq(DEFAULT_WATCHDOG.firstTokenMs, 360_000, 'S4-5a 缺省首包宽限 360s');
    eq(watchdogConfig(env({})), DEFAULT_WATCHDOG, 'S4-5b 空环境全量回落缺省（含 firstTokenMs）');
    eq(watchdogConfig(env({})).firstTokenMs, 360_000, 'S4-5c 空环境 firstTokenMs=360000');
    {
      const c = watchdogConfig(env({ WATCHDOG_IDLE_SEC: '60' }));
      eq(c.idleMs, 60_000, 'S4-5d idle 覆盖生效');
      eq(c.firstTokenMs, 120_000, 'S4-5e ★未设首包变量 ⇒ 随 idle 派生 2×（不得写死 360）');
    }
    {
      const c = watchdogConfig(env({ WATCHDOG_IDLE_SEC: '60', WATCHDOG_FIRST_TOKEN_SEC: '90' }));
      eq(c.firstTokenMs, 90_000, 'S4-5f ★显式 WATCHDOG_FIRST_TOKEN_SEC 优先于派生值');
    }
    eq(watchdogConfig(env({ WATCHDOG_FIRST_TOKEN_SEC: '-7' })).firstTokenMs, 360_000,
      'S4-5g 非正/非法首包变量回落派生值（不把非法值当"立刻杀"）');
  }

  // ═══ S4-6｜接线 ══════════════════════════════════════════════════════════
  console.log('\n【S4-6】执行体接线与首包回调');
  {
    const ex = fs.readFileSync(path.join(ROOT, `${A}/src/main/core/agent-executor.ts`), 'utf-8');
    ok(/withWatchdogModelCall/.test(ex) && /noteModelCallStart/.test(ex) && /noteModelCallEnd/.test(ex) && /noteFirstToken/.test(ex),
      'S4-6a 记账包装与首包标记都真 import（改签名即编译期红）');
    ok(/onFirstToken:\s*\(\)\s*=>\s*noteFirstToken\(wdLocal/.test(ex),
      'S4-6b 首个流式分片 mark 首包（noteFirstToken 真接线）');
    ok(/withWatchdogModelCall\(wdLocal, \(\) => runLegacyStream\(\{/.test(ex),
      'S4-6c ★legacy 分支的模型调用被记账窗口包住');
    // zx_20261209_2 S4（补齐）：stepped 分支改为**逐步**窗口——不只整 run 第一次。
    ok(/runSteppedBranch\(\{[\s\S]{0,1200}onModelCallStart:\s*\(\)\s*=>\s*noteModelCallStart\(wdLocal/.test(ex)
      && /onModelCallFirstToken:\s*\(\)\s*=>\s*noteFirstToken\(wdLocal/.test(ex)
      && /onModelCallEnd:\s*\(\)\s*=>\s*noteModelCallEnd\(wdLocal/.test(ex),
      'S4-6d ★stepped 分支逐步接首包窗口（start/firstToken/end 三钩子）');
    ok(/makeStreamCallbacks\(\{[\s\S]{0,200}onFirstToken:/.test(ex),
      'S4-6e 首包回调经 makeStreamCallbacks 接到看门狗');
    const sdkSrc = fs.readFileSync(path.join(ROOT, `${A}/src/main/core/run-stream-sdk.ts`), 'utf-8');
    ok(/onModelCallStart\?\.\(\)[\s\S]{0,160}streamText\(/.test(sdkSrc),
      'S4-6j ★逐步：每步 streamText 前进入首包窗口');
    ok(/onModelCallFirstToken\?\.\(\)/.test(sdkSrc) && /onModelCallEnd\?\.\(\)/.test(sdkSrc),
      'S4-6k ★逐步：首分片回落 + finally 退出首包态');
    ok(/onModelCallStart:\s*input\.onModelCallStart/.test(sdkSrc) && /onModelCallEnd:\s*input\.onModelCallEnd/.test(sdkSrc),
      'S4-6l ★runSteppedBranch 把三钩子原样转发给逐步循环');

    // 记账窗口行为：进入 ⇒ 在飞/无首包；正常结束与异常结束都退出该态
    const w = createWatchdogState(T0);
    let inFlight = false;
    const ret = await withWatchdogModelCall(w, async () => {
      inFlight = w.modelCallStartedAt !== null && w.firstTokenAt === null;
      return 'ok';
    });
    ok(inFlight, 'S4-6f ★调用窗口内 state 处于「在飞且无首包」');
    eq(ret, 'ok', 'S4-6g 包装透传返回值');
    ok(w.modelCallStartedAt === null && w.firstTokenAt === null, 'S4-6h 正常结束退出首包态');
    try { await withWatchdogModelCall(w, async () => { throw new Error('boom'); }); } catch { /* 期望抛出 */ }
    ok(w.modelCallStartedAt === null && w.firstTokenAt === null, 'S4-6i ★异常结束也退出首包态（finally 保证）');

    // 行为：首包回调只触发一次（构造真实回调直跑）
    let touch = 0;
    let first = 0;
    const cb = makeStreamCallbacks({ touchWd: () => { touch++; }, emit: () => {}, onFirstToken: () => { first++; } });
    cb.onChunk();
    cb.onChunk();
    cb.onChunk();
    eq(touch, 3, 'S4-7a 每个分片都触活动（touchWd 3 次）');
    eq(first, 1, 'S4-7b ★首包回调只触发一次（三次分片 ⇒ first=1）');

    // 向后兼容：不传 onFirstToken 照常工作
    let touch2 = 0;
    const cb2 = makeStreamCallbacks({ touchWd: () => { touch2++; }, emit: () => {} });
    let threw = false;
    try { cb2.onChunk(); cb2.onChunk(); } catch { threw = true; }
    ok(!threw && touch2 === 2, 'S4-7c 不传 onFirstToken 时行为逐字不变（现有调用点兼容）');
  }

  console.log(`\n汇总：${pass} 通过 / ${fail} 失败`);
  process.exit(fail === 0 ? 0 : 1);
}

void main().catch((e) => { console.error(e); process.exit(1); });
