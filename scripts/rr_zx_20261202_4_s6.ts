/**
 * rr_zx_20261202_4_s6 —— 里程碑 S6「实时事件通道与完成态」的受控回归。
 *
 * 触发来源：`plans/improve/zx_20261202_1.md` §4.3.4（一条事件通道替代分散轮询）/
 *   §4.3.5（完成态三段顺序）/ §5 S6 段（交付·验收·不做）。
 *   细化规划见 `plans/improve/zx_20261202_1/S6_细化规划.md`，实测回填见 `S6_回填.md`。
 *
 * 纪律（承 rr_zx_20261202_4_s1/_s2/_s3/_s4/_s5 的写法）：
 *   · **能 import 真值就不猜文本**：白名单、通道名、store 都直接 import 运行时对象；
 *   · 只有"住在页面结构里的事实"（轮询点、完成态三段顺序）才按源码文本断言，且逐处打印 `file:line`；
 *   · 断言文案不含失败字形（`pnpm rr:all` 汇总器按字形计数）；
 *   · 不传 `distDir` 调 `checkBuildPins`：本套件只管源码侧钉子。
 *
 * 诚实口径（重要）：
 *   ① 方案验收①「协同面板感知延迟 ≤2s（实测 10 次）」需两台真机与真心跳，本套件**只能**证明
 *      通道链路（main forward → store 通知）在合并窗口内送达；真机时延未测，回填里如实写。
 *   ② 方案验收④「断线 60s 恢复（拔网用例）」同理：本套件证明「兜底存在、唯一、幂等、真会调用
 *      refresher」，**不是**拔网实测。
 */
import fs from 'node:fs';
import path from 'node:path';
import { checkBuildPins } from './lib/rr-pins.js';
import {
  APP_EVENT_WHITELIST,
  APP_EVENT_CHANNEL,
  classifyAppEvent,
  toAppEvent,
  createAppEventForwarder,
} from '../apps/worker-ant-desktop/src/main/core/app-event-channel.js';
import {
  AppEventStore,
  APP_EVENT_FALLBACK_MS,
  APP_EVENT_MERGE_MS,
} from '../apps/worker-ant-desktop/renderer/src/lib/appEvents.js';

import { installTaskDetailSourceRedirect } from './lib/task-detail-src.js';
installTaskDetailSourceRedirect();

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
/** 等待 ms 毫秒（合并窗口/兜底周期测试用）。 */
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

const root = path.join(__dirname, '..');
const RENDERER = 'apps/worker-ant-desktop/renderer/src';
const MAIN = 'apps/worker-ant-desktop/src/main';

/** 递归收集目录下的 .ts/.tsx 源文件（跳过 node_modules / dist）。 */
function collectSources(dir: string, out: string[] = []): string[] {
  if (!fs.existsSync(dir)) return out;
  for (const name of fs.readdirSync(dir)) {
    if (name === 'node_modules' || name === 'dist' || name === '.turbo') continue;
    const full = path.join(dir, name);
    const st = fs.statSync(full);
    if (st.isDirectory()) collectSources(full, out);
    else if (/\.(ts|tsx)$/.test(name)) out.push(full);
  }
  return out;
}

/** 是否为"整行注释"（以 // 或 * 或 /* 开头）——用于把注释里的字样排除出"真代码"统计。 */
function isCommentOnlyLine(line: string): boolean {
  const t = line.trimStart();
  return t.startsWith('//') || t.startsWith('*') || t.startsWith('/*');
}

// ── G1 白名单（方案 §4.3.4 事件清单）────────────────────────────────────
function groupG1(): void {
  console.log('\n=== G1 白名单：恰 5 类且与方案逐字一致 ===');
  eq(APP_EVENT_WHITELIST.length, 5, 'G1-1 白名单条数为 5');
  eq([...APP_EVENT_WHITELIST], [
    'task.updated',
    'node.presence',
    'deliverable.created',
    'approval.needed',
    'device.state',
  ], 'G1-2 白名单内容与方案 §4.3.4 逐字一致（含顺序）');
  eq(APP_EVENT_CHANNEL, 'app:event', 'G1-3 IPC 通道名唯一取值为 app:event');

  // 归类表：每个真实事件都必须落进 5 类之一（否则界面会静默失联）
  const cases: Array<[string, string]> = [
    ['task.completed', 'task.updated'],
    ['task.awaiting_input', 'approval.needed'],
    ['file.written', 'task.updated'],
    ['project.updated', 'task.updated'],
    ['memory.changed', 'task.updated'],
    ['node.heartbeat', 'node.presence'],
    ['channel.status_changed', 'node.presence'],
    ['im.message_inbound', 'node.presence'],
    ['external.inbound', 'node.presence'],
    ['deliverable.created', 'deliverable.created'],
    ['device.discovered', 'device.state'],
  ];
  let wrong = 0;
  for (const [raw, expectCls] of cases) {
    const got = classifyAppEvent(raw);
    if (got !== expectCls) { wrong++; console.error(`    ${raw} ⇒ ${got}（期望 ${expectCls}）`); }
  }
  ok(wrong === 0, 'G1-4 11 个真实事件全部归类到白名单 5 类之一', wrong === 0 ? '11/11' : `${wrong} 处不符`);

  // 未登记类型：不转发（返回 null + sink 0 次）
  eq(toAppEvent('foo.bar', {}), null, 'G1-5 未登记类型 foo.bar ⇒ toAppEvent 返回 null');
  const seen: string[] = [];
  const fwd = createAppEventForwarder((env) => seen.push(env.type));
  eq(fwd.forward('foo.bar', {}), false, 'G1-6 未登记类型 forward 返回 false');
  eq(seen.length, 0, 'G1-7 未登记类型 sink 调用 0 次（白名单外一律不转发）');

  const env = toAppEvent('task.completed', { type: 'task.completed', taskId: 't1' }, '2026-12-02T00:00:00.000Z');
  ok(env !== null && env.key === 'tasks' && env.type === 'task.updated',
    'G1-8 task.completed ⇒ 类别 task.updated / 订阅键 tasks');
  eq(env?.at, '2026-12-02T00:00:00.000Z', 'G1-9 事件时刻按入参原样携带（可复现）');
  eq(env?.payload, { type: 'task.completed', taskId: 't1' }, 'G1-10 载荷原样保留（旧消费点语义不变）');

  const ok2 = fwd.forward('device.discovered', { type: 'device.discovered' });
  eq(ok2, true, 'G1-11 登记类型 forward 返回 true');
  eq(seen, ['device.state'], 'G1-12 登记类型 sink 收到 1 次且类别正确');
  eq(fwd.stats(), { forwarded: 1, dropped: 1 }, 'G1-13 转发计数 statistics 如实记账（1 转 / 1 丢）');
}

// ── G2 单通道（preload 只有一个订阅入口）──────────────────────────────
function groupG2(): void {
  console.log('\n=== G2 单通道：preload onTaskEvent 从 onAppEvent 派生 ===');
  const p = path.join(root, 'apps/worker-ant-desktop/src/preload/index.ts');
  const text = fs.readFileSync(p, 'utf-8');

  // onTaskEvent 的实现体必须调用 onAppEvent（⇒ 不是第二套推送源）
  const idx = text.indexOf('onTaskEvent:');
  ok(idx > 0, 'G2-1 preload 仍有 onTaskEvent（既有消费点不破）');
  const body = text.slice(idx, idx + 400);
  ok(/onAppEvent\s*\(/.test(body), 'G2-2 onTaskEvent 体内调用 onAppEvent（单源派生，非第二套监听）',
    body.includes('return onAppEvent(') ? 'return onAppEvent(env => callback(env.payload))' : '已派生');

  // APP_EVENT_CHANNEL 常量定义：全 main 目录恰 1 处
  const mainFiles = collectSources(path.join(root, MAIN));
  let defCount = 0;
  const defAt: string[] = [];
  for (const f of mainFiles) {
    const src = fs.readFileSync(f, 'utf-8');
    src.split('\n').forEach((line, i) => {
      if (/export\s+const\s+APP_EVENT_CHANNEL\s*=/.test(line) && !isCommentOnlyLine(line)) {
        defCount++; defAt.push(`${path.relative(root, f)}:${i + 1}`);
      }
    });
  }
  eq(defCount, 1, 'G2-3 通道名常量定义恰 1 处（唯一真源）', defAt.join(' '));

  // webContents.send 只发这一条通道（其余 send 是托盘/通知跳转等既有旁路，**不得**承载 app 事件）
  const mainIndex = fs.readFileSync(path.join(root, MAIN, 'index.ts'), 'utf-8');
  const sendLines = mainIndex.split('\n')
    .map((l, i) => ({ l, i: i + 1 }))
    .filter(({ l }) => l.includes('webContents.send') && !isCommentOnlyLine(l));
  ok(sendLines.length >= 1, 'G2-4 主进程确有 webContents.send 出口', `${sendLines.length} 处`);
  const viaChannel = sendLines.filter(({ l }) => l.includes('APP_EVENT_CHANNEL'));
  eq(viaChannel.length, 1, 'G2-5 app 事件出口恰 1 处（唯一 sink）',
    viaChannel.map(({ i }) => `index.ts:${i}`).join(' '));
  const otherChannels = sendLines
    .filter(({ l }) => !l.includes('APP_EVENT_CHANNEL'))
    .map(({ l }) => (l.match(/webContents\.send\(\s*'([^']+)'/) ?? [])[1] ?? '(非字面量)');
  ok(!otherChannels.includes('app:event') && otherChannels.every((c) => c !== ''),
    'G2-6 其余 send 均非 app 事件通道（托盘/通知跳转等旁路，不承载白名单事件）',
    otherChannels.join(' '));
  ok(mainIndex.includes('createAppEventForwarder'), 'G2-7 main 侧转发器已接上（createAppEventForwarder）');
}

// ── G3 store 合并（100ms 同 key 只通知一次）──────────────────────────
async function groupG3(): Promise<void> {
  console.log('\n=== G3 store：按 key 订阅 + 合并窗口 + 快照 ===');
  eq(APP_EVENT_MERGE_MS, 100, 'G3-1 合并窗口常量 = 100ms（方案 §4.3.4）');
  eq(APP_EVENT_FALLBACK_MS, 60_000, 'G3-2 兜底周期常量 = 60s（方案 §4.3.4）');

  const store = new AppEventStore(5); // 测试用 5ms 窗口，避免整秒等待
  const hits: Array<{ id: unknown }> = [];
  const off = store.subscribe('tasks', (env) => hits.push({ id: env.payload.id }));

  ok(store.listenerCount('tasks') === 1, 'G3-3 订阅后 listenerCount = 1');
  for (const id of [1, 2, 3]) {
    store.dispatch({ type: 'task.updated', key: 'tasks', payload: { type: 'task.completed', id }, at: 'x' });
  }
  eq(store.pendingCount(), 1, 'G3-4 同 key 三次 dispatch 只留 1 条待冲刷（合并生效）');
  eq(store.getSnapshot('tasks')?.payload.id, 3, 'G3-5 getSnapshot 立即读到**最后一条**载荷（不等窗口）');
  await sleep(25);
  eq(hits.length, 1, 'G3-6 同 key 三条事件 ⇒ 只通知 1 次');
  eq(hits[0]?.id, 3, 'G3-7 通知携带的是最后一条载荷');

  // 不同 key 各自通知
  const nodeHits: string[] = [];
  const offNode = store.subscribe('nodes', () => nodeHits.push('n'));
  store.dispatch({ type: 'node.presence', key: 'nodes', payload: { type: 'node.heartbeat' }, at: 'x' });
  store.dispatch({ type: 'task.updated', key: 'tasks', payload: { type: 'task.updated', id: 4 }, at: 'x' });
  await sleep(25);
  eq(nodeHits.length, 1, 'G3-8 不同 key 各自通知（nodes 收到 1 次）');
  eq(hits.length, 2, 'G3-9 tasks 侧累计 2 次（第 4 条单独一轮）');

  // 退订后 0 次
  off();
  eq(store.listenerCount('tasks'), 0, 'G3-10 退订后 listenerCount 归 0');
  store.dispatch({ type: 'task.updated', key: 'tasks', payload: { type: 'task.updated', id: 5 }, at: 'x' });
  await sleep(25);
  eq(hits.length, 2, 'G3-11 退订后不再收到通知');
  ok(store.getSnapshot('tasks')?.payload.id === 5, 'G3-12 快照仍随之更新（订阅与快照解耦）');
  offNode();
  store.reset();
}

// ── G4 轮询点（grep setInterval ≤ 2）────────────────────────────────
function groupG4(): void {
  console.log('\n=== G4 轮询点：真代码 setInterval 调用 ≤ 2（页面级 0 处）===');
  const files = collectSources(path.join(root, RENDERER));
  let literalLines = 0;          // 字面出现 setInterval 的行（含注释）
  const effective: string[] = []; // 真调用行（排除整行注释）
  for (const f of files) {
    const rel = path.relative(root, f);
    fs.readFileSync(f, 'utf-8').split('\n').forEach((line, i) => {
      if (!line.includes('setInterval')) return;
      literalLines++;
      if (isCommentOnlyLine(line)) return;
      if (/setInterval\s*\(/.test(line)) effective.push(`${rel}:${i + 1}`);
    });
  }
  console.log(`  · 基线（S6 细化规划 §一）= 21 行命中 / 20 处定时器`);
  console.log(`  · 迁移后：字面命中 ${literalLines} 行（含注释）；真调用 ${effective.length} 处`);
  for (const e of effective) console.log(`    ${e}`);
  ok(effective.length <= 2, 'G4-1 真代码 setInterval 调用 ≤ 2', `${effective.length} 处`);
  ok(effective.every((e) => e.includes('lib/appEvents.ts') || e.includes('lib/useNowTick.ts')),
    'G4-2 仅有的 2 处都在 lib/ 的唯一真源里（页面/组件级 0 处）',
    effective.map((e) => e.split('/').pop()).join(' '));
}

// ── G5 兜底唯一（60s 只保留 1 处，且幂等、真会刷）────────────────────
async function groupG5(): Promise<void> {
  console.log('\n=== G5 兜底：唯一 60s + 幂等 + 真会调用 refresher ===');
  const evPath = path.join(root, RENDERER, 'lib/appEvents.ts');
  const ev = fs.readFileSync(evPath, 'utf-8');
  ok(/APP_EVENT_FALLBACK_MS\s*=\s*60_000/.test(ev), 'G5-1 兜底周期 60_000 定义在 lib/appEvents.ts');
  ok(/startFallback\(periodMs:\s*number\s*=\s*APP_EVENT_FALLBACK_MS\)/.test(ev),
    'G5-2 startFallback 默认参数取该常量（不另写第二份 60000）');
  ok(/if\s*\(this\.fallbackTimer\s*!=\s*null\)\s*return;/.test(ev),
    'G5-3 startFallback 幂等（已有定时器则直接返回，不起第二个）');

  // 功能断言：起兜底 → 若干周期后 refresher 被调用；重复 start 不翻倍
  const store = new AppEventStore(5);
  let n = 0;
  store.registerRefresher(() => { n++; });
  eq(store.refresherCount(), 1, 'G5-4 refresher 登记生效');
  store.startFallback(10);
  ok(store.isFallbackRunning(), 'G5-5 兜底已起');
  store.startFallback(10);
  ok(store.isFallbackRunning(), 'G5-6 重复 start 仍只有一个（幂等）');
  // zx_20261216_1 B_final：55ms 固定墙钟等待在并行全量（CPU 抢占）下会只数到 1 次（假红）。
  //   改为有界条件轮询（最多 1000ms，等 ≥2 次即通过）：断言本身不放宽（仍要求按周期真调用 ≥2 次），
  //   只是让判据不依赖机器负载。
  const deadline = Date.now() + 1000;
  while (n < 2 && Date.now() < deadline) await sleep(10);
  const seen = n;
  ok(seen >= 2, 'G5-7 兜底按周期调用 refresher（≥2 次，条件轮询≤1000ms）', `${seen} 次`);
  store.stopFallback();
  ok(!store.isFallbackRunning(), 'G5-8 stopFallback 后定时器已停');
  await sleep(35);
  eq(n, seen, 'G5-9 停止后不再增长（真的停了）');
  store.reset();
}

// ── G6 完成态三段顺序 ────────────────────────────────────────────────
function groupG6(): void {
  console.log('\n=== G6 完成态：成果卡 → 过程（折叠） → 成本行 ===');
  const compPath = path.join(root, RENDERER, 'components/task/TaskCompletionDigest.tsx');
  ok(fs.existsSync(compPath), 'G6-1 完成态摘要组件存在');
  const src = fs.readFileSync(compPath, 'utf-8');
  const iResult = src.indexOf('S6-成果卡');
  const iProcess = src.indexOf('S6-过程');
  const iCost = src.indexOf('S6-成本行');
  ok(iResult >= 0 && iProcess >= 0 && iCost >= 0, 'G6-2 三段标记齐备');
  console.log(`  · 索引：成果卡=${iResult} 过程=${iProcess} 成本行=${iCost}`);
  ok(iResult < iProcess && iProcess < iCost, 'G6-3 三标记索引严格递增（顺序即 JSX 位置）');
  ok(/<details[\s\S]*?<summary/.test(src.slice(iProcess, iCost)),
    'G6-4 过程段是 <details> 折叠（默认收起）');

  const page = fs.readFileSync(path.join(root, RENDERER, 'pages/TaskDetailPage.tsx'), 'utf-8');
  ok(page.includes("import TaskCompletionDigest from '../components/task/TaskCompletionDigest'"),
    'G6-5 任务详情页已引入完成态摘要组件');
  // zx_20261208_4 S1：任务状态呈现收敛为 `statusView.flags`（`isCompleted = at('completed')`，唯一真源）。
  //   判据不变：仍在 completed 分支才渲染（执行期不受影响）。
  ok(/statusView\.flags\.isCompleted && \(\s*<TaskCompletionDigest/.test(page),
    'G6-6 仅在 completed 分支渲染（执行期不受影响）');
  // 位置：完成态摘要须在任务头部（TaskHeader）之前 ⇒ 「首屏第一眼」
  const iDigest = page.indexOf('<TaskCompletionDigest');
  const iHeader = page.indexOf('<TaskHeader');
  ok(iDigest > 0 && iHeader > 0 && iDigest < iHeader,
    'G6-7 摘要位于任务头部之前（首屏先见成果）', `digest=${iDigest} header=${iHeader}`);
}

// ── G7 成果卡不出现参数词 ────────────────────────────────────────────
function groupG7(): void {
  console.log('\n=== G7 成果卡：参数词不进首屏（§4.3.5）===');
  const src = fs.readFileSync(
    path.join(root, RENDERER, 'components/task/TaskCompletionDigest.tsx'), 'utf-8');
  const seg = src.slice(src.indexOf('S6-成果卡'), src.indexOf('S6-过程'));
  const words = ['exit_code', 'context_json', 'tokens'];
  const hits = words.map((w) => ({ w, n: (seg.match(new RegExp(w, 'g')) ?? []).length }));
  console.log(`  · 成果卡段长度 ${seg.length} 字符；参数词命中：${hits.map((h) => `${h.w}=${h.n}`).join(' ')}`);
  ok(hits.every((h) => h.n === 0), 'G7-1 成果卡段内 exit_code/context_json/tokens 命中数均为 0');
  const costSeg = src.slice(src.indexOf('S6-成本行'));
  ok((costSeg.match(/tokens/g) ?? []).length >= 1, 'G7-2 tokens 只出现在成本行段内（有且仅在该段）');
}

async function main(): Promise<void> {
  console.log('\n########## zx_20261202_1 S6 · 实时事件通道与完成态 ##########');
  groupG1();
  groupG2();
  await groupG3();
  groupG4();
  await groupG5();
  groupG6();
  groupG7();

  console.log('\n=== P1–P5 build 标识（不传 distDir：本套件不要求先 tsup）===');
  checkBuildPins(ok);
}

main()
  .catch((e) => { fail++; console.error(`  FAIL 套件异常终止 — ${String(e)}`); })
  .finally(() => {
    console.log(`\n${fail === 0 ? 'PASS' : 'FAIL'} rr_zx_20261202_4_s6: ${pass} 通过 / ${fail} 失败\n`);
    process.exit(fail === 0 ? 0 : 1);
  });
