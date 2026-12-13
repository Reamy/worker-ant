/**
 * rr_zx_20261210_4_s2 —— 「执行中卡住」S2：工具执行期心跳（长命令不再被 180s 误杀）。
 *
 * 病灶：工具执行期间没有任何 `touchActivity`；`bash` 工具自身超时上限 300s > 看门狗 180s
 *   ⇒ 3 分钟的构建/测试被判「无进展」并 abort（真库 d965f601 一天 8 次）。
 *
 * 治法：装配处给所有带 `execute` 的工具包一层——开始/每 30s/结束 touch；
 *   有心跳上限（缺省 15 分钟），到点停止 touch 交还看门狗，避免无自带 timeout 的工具永不判死。
 *
 * 本套件用**假定时器 + 假时钟**直跑真实现（不依赖真实墙钟，结论可复现）。
 */
import fs from 'node:fs';
import path from 'node:path';
import { checkBuildPins, stripKeepingLines } from './lib/rr-pins.js';
import { installToolHeartbeat } from '../apps/worker-ant-desktop/src/main/core/tool-heartbeat.js';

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
const rd = (p: string): string => fs.readFileSync(path.join(__dirname, '..', p), 'utf-8');

/** 假定时器宿主 + 假时钟（可手动追帧）。 */
function fakeHost() {
  const timers: Array<{ fn: () => void; alive: boolean }> = [];
  let clock = 0;
  return {
    host: {
      setInterval: (fn: () => void) => { timers.push({ fn, alive: true }); return timers.length - 1; },
      clearInterval: (h: unknown) => { const t = timers[h as number]; if (t) t.alive = false; },
    },
    now: () => clock,
    advance(ms: number): void { clock += ms; for (const t of timers) if (t.alive) t.fn(); },
  };
}

/* ══════════════════ A. 执行期间按间隔 touch（正面计数） ══════════════════ */
async function groupA(): Promise<void> {
  console.log('\n【A】长工具执行期间按间隔 touch（计数 0→N，不用「不抛」冒充）');
  const f = fakeHost();
  let touched = 0;
  const tools: Record<string, unknown> = {
    long_tool: {
      execute: async () => {
        // 模拟 40ms 的执行：每 10ms 追一帧（心跳间隔 10ms，上限 35ms）。
        for (let i = 0; i < 4; i++) f.advance(10);
        return 'ok';
      },
    },
  };
  const wrapped = installToolHeartbeat(tools, () => { touched++; }, { intervalMs: 10, maxMs: 35, host: f.host, now: f.now });
  eq(wrapped, 1, '带 execute 的工具被包一次');
  const out = await (tools.long_tool as { execute: () => Promise<unknown> }).execute();
  eq(out, 'ok', '工具返回值原样透传');
  // 开始 1 次 + 心跳 10/20/30（40 已到上限停止）+ 结束 1 次 = 5
  eq(touched, 5, '开始/心跳/结束的正面计数正确');
  const before = touched;
  f.advance(100);
  eq(touched, before, '工具结束后定时器已清，计数不再增长');
}

/* ══════════════════ B. 心跳上限：到点停止 touch（不掩盖真死） ══════════════════ */
async function groupB(): Promise<void> {
  console.log('\n【B】心跳上限到点停止（工具自身无 timeout 时交还看门狗）');
  const f = fakeHost();
  let touched = 0;
  let release!: () => void;
  const gate = new Promise<void>((r) => { release = r; });
  const tools: Record<string, unknown> = { hang_tool: { execute: async () => { await gate; return 'done'; } } };
  installToolHeartbeat(tools, () => { touched++; }, { intervalMs: 10, maxMs: 30, host: f.host, now: f.now });
  const p = (tools.hang_tool as { execute: () => Promise<unknown> }).execute();
  eq(touched, 1, '开始时 1 次');
  f.advance(10); f.advance(10);
  eq(touched, 3, '上限内每 10ms 各一次');
  f.advance(10); // 到 30ms = 上限：本帧只清定时器，不再 touch
  eq(touched, 3, '到上限即停止 touch');
  f.advance(100);
  eq(touched, 3, '超上限后不再增长（看门狗可判死）');
  release();
  eq(await p, 'done', '工具本身照常返回');
  eq(touched, 4, '结束时补一次 touch');
}

/* ══════════════════ C. 无 execute 的工具不动 + 抛错路径清定时器 ══════════════════ */
async function groupC(): Promise<void> {
  console.log('\n【C】无 execute 的工具不包；执行抛错也清定时器');
  const f = fakeHost();
  let touched = 0;
  const tools: Record<string, unknown> = {
    no_exec: { description: 'x' },
    boom: { execute: async () => { throw new Error('boom'); } },
  };
  const wrapped = installToolHeartbeat(tools, () => { touched++; }, { intervalMs: 10, host: f.host, now: f.now });
  eq(wrapped, 1, '只包带 execute 的工具');
  let threw = false;
  try { await (tools.boom as { execute: () => Promise<unknown> }).execute(); } catch { threw = true; }
  ok(threw, '工具异常原样抛给调用方');
  const before = touched;
  f.advance(100);
  eq(touched, before, '抛错后定时器已清，不再 touch');

  // 装配接线（剥注释后扫描）。
  const exec = stripKeepingLines(rd('apps/worker-ant-desktop/src/main/core/agent-executor.ts')).join('\n');
  ok(exec.includes('installToolHeartbeat(toolMap, () => toolTouchRef.fn())'), 'agent-executor 装配处接线');
  ok(exec.includes('toolTouchRef.fn = touchWd'), '心跳出口接本 run 的看门狗');
  const helper = rd('apps/worker-ant-desktop/src/main/core/tool-heartbeat.ts');
  ok(helper.includes('30_000') && helper.includes('15 * 60_000'), '缺省间隔 30s / 心跳上限 15 分钟在册');
}

async function main(): Promise<void> {
  checkBuildPins(ok);
  await groupA();
  await groupB();
  await groupC();
  console.log(`\n汇总：${pass} 通过 / ${fail} 失败`);
  if (fail > 0) process.exit(1);
}
main().catch((e) => { console.error(e); process.exit(1); });
