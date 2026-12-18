/**
 * zx_20261217_5 B4 受控回归：S4 家居意图优先级 + 计费上报可靠性（M-25、M-26）。
 *
 * 覆盖：
 *   A IM 家居意图让位显式启动/建单/@项目（M-25）：
 *     「创建任务 客厅有点热」「帮我做一个客厅有点冷的分析任务」等合成句走 create/start（不被抢成 home_intent）；
 *     纯「客厅有点热」仍 home_intent；显式查询仍 query；群聊未 @ 仍 group_gate。
 *   B 计费上报失败退避（M-26）：
 *     自动 flush（force=false）在退避期内不重试、不烧 attempts；退避随失败指数增长；
 *     5 分钟 ANS 中断窗口内默认配置不丢账（仍 pending）；恢复后成功清空；
 *     达到 maxAttempts 才如实丢弃；显式 flush（force 缺省）仍立即重试（旧 A3 语义保留）。
 *
 * 纪律：零网络 / 零 electron；不用真实墙钟（now 注入）；断言文案不含失败字形。
 */
import { checkBuildPins } from './lib/rr-pins.js';
import { decideImIntent } from '../apps/worker-ant-desktop/src/main/core/im-intent.js';
import { BillingReporter } from '../apps/worker-ant-desktop/src/main/core/billing-reporter.js';

let pass = 0;
let fail = 0;
function ok(cond: boolean, label: string, detail?: string): void {
  if (cond) { pass++; console.log(`  ok ${label}${detail ? ` — ${detail}` : ''}`); }
  else { fail++; console.error(`  FAIL ${label}${detail ? ` — ${detail}` : ''}`); }
}
function eq<T>(actual: T, expected: T, label: string): void {
  ok(actual === expected, label, `actual=${String(actual)} expected=${String(expected)}`);
}

function sectionA(): void {
  console.log('\n【A】IM 家居意图让位显式启动/建单（M-25）');
  const hint = { room: '客厅', feeling: 'hot' as const };
  const c1 = decideImIntent({ text: '创建任务 客厅有点热', homeIntent: hint });
  eq([c1.intent, c1.route].join(','), 'create_task,create', 'A1 「创建任务 客厅有点热」⇒ create（不被家居意图抢占）');
  const c2 = decideImIntent({ text: '帮我做一个客厅有点冷的分析任务', homeIntent: { room: '客厅', feeling: 'cold' } });
  eq([c2.intent, c2.route].join(','), 'create_task,create', 'A2 「帮我做一个客厅有点冷的分析任务」⇒ create');
  const s1 = decideImIntent({ text: '开始 客厅有点热', homeIntent: hint });
  eq([s1.intent, s1.route].join(','), 'start_task,start', 'A3 「开始 客厅有点热」⇒ start（不被家居意图抢占）');
  const p1 = decideImIntent({ text: '客厅有点热', hasProjectMention: true, homeIntent: hint });
  eq(p1.route, 'create', 'A4 带 @项目标记 + 家居提示 ⇒ create（显式 @项目优先）');
  const h1 = decideImIntent({ text: '客厅有点热', homeIntent: hint });
  eq([h1.intent, h1.route, h1.confidence].join(','), 'ambiguous,home_intent,high', 'A5 纯「客厅有点热」仍 home_intent');
  eq(decideImIntent({ text: '查看系统状态', homeIntent: hint }).route, 'query', 'A6 显式查询仍先认领');
  eq(decideImIntent({ text: '客厅有点热', chatType: 'group', mentionsBot: false, homeIntent: hint }).route, 'group_gate',
    'A7 群聊未 @ 仍 group_gate（fail-closed 未放宽）');
  eq(decideImIntent({ text: '客厅有点热', chatType: 'group', mentionsBot: true, homeIntent: hint }).route, 'home_intent',
    'A8 群聊已 @ + 纯家居句仍 home_intent');
  eq(decideImIntent({ text: '客厅有点热' }).route, 'ambiguous', 'A9 无提示时既有行为不变');
}

async function sectionB(): Promise<void> {
  console.log('\n【B】计费上报退避与不丢账（M-26）');
  // B1 自动 flush 在退避期内不重试；退避指数增长
  let t = 1_000_000;
  let calls = 0;
  let succeed = false;
  const rep = new BillingReporter({
    batchSize: 1000, flushEveryMs: 30_000, retryBackoffMs: 2_000, retryMaxDelayMs: 60_000,
    maxAttempts: 30, postTimeoutMs: 500, now: () => t,
  });
  rep.enqueue({
    path: '/billing', body: { model_id: 'm', tokens_in: 1, tokens_out: 1 }, key: 'k1',
    post: async () => {
      calls++;
      if (!succeed) throw new Error('billing post timeout');
    },
  });
  let r = await rep.flush({ force: false });
  eq(calls, 1, 'B1 首次自动 flush 尝试 1 次');
  eq(r.pending, 1, 'B2 失败后保留在队列');
  r = await rep.flush({ force: false });
  eq(calls, 1, 'B3 退避期内自动 flush 不再打 ANS（attempts 不被秒烧）');
  t += 2_000;
  r = await rep.flush({ force: false });
  eq(calls, 2, 'B4 退避 2s 过后才再试 1 次');
  t += 1_000; // 距上次失败仅 1s（本次退避应为 4s）
  r = await rep.flush({ force: false });
  eq(calls, 2, 'B5 第二次退避应为 4s（+1s 仍未到点）');
  t += 3_000;
  r = await rep.flush({ force: false });
  eq(calls, 3, 'B6 第二次退避到点后重试（指数增长）');
  // 显式 flush（force 缺省）仍立即重试——保留旧 A3 语义
  t += 1;
  r = await rep.flush();
  eq(calls, 4, 'B7 显式 flush() 仍可立即重试（旧 A3 语义保留）');

  // B8 5 分钟 ANS 中断窗口：默认 maxAttempts=30 / 默认退避下不丢账，恢复后成功
  let t2 = 5_000_000;
  let calls2 = 0;
  let okNow = false;
  const rep2 = new BillingReporter({ batchSize: 1000, flushEveryMs: 30_000, postTimeoutMs: 500, now: () => t2 });
  rep2.enqueue({
    path: '/billing', body: { model_id: 'm', tokens_in: 2, tokens_out: 3 }, key: 'outage',
    post: async () => {
      calls2++;
      if (!okNow) throw new Error('fetch failed');
    },
  });
  const startT = t2;
  while (t2 - startT < 5 * 60_000) {
    await rep2.flush({ force: false });
    t2 += 30_000; // 模拟每 30s 定时器触发一次（显式推进假时钟）
  }
  const pendingDuring = rep2.stats().queued;
  ok(pendingDuring === 1, 'B8 5 分钟中断窗口内默认配置不丢账（仍 pending）', `calls=${calls2} queued=${pendingDuring}`);
  ok(calls2 >= 2 && calls2 <= 30, 'B9 期间按退避重试若干次而非瞬间烧光', `calls=${calls2}`);
  okNow = true;
  // 推进到退避闸之后
  t2 += 120_000;
  const r2 = await rep2.flush({ force: false });
  eq(r2.sent, 1, 'B10 ANS 恢复后补报成功');
  eq(r2.pending, 0, 'B11 恢复后队列清空');

  // B12 maxAttempts 到达后如实丢弃（有限止损）
  let t3 = 9_000_000;
  let calls3 = 0;
  const rep3 = new BillingReporter({
    batchSize: 1000, flushEveryMs: 1_000, retryBackoffMs: 100, retryMaxDelayMs: 100,
    maxAttempts: 3, postTimeoutMs: 200, now: () => t3,
  });
  rep3.enqueue({ path: '/billing', body: {}, key: 'drop', post: async () => { calls3++; throw new Error('fail'); } });
  for (let i = 0; i < 3; i++) { await rep3.flush({ force: false }); t3 += 100; }
  eq(calls3, 3, 'B12 达到 maxAttempts=3 后停止重试');
  eq(rep3.stats().queued, 0, 'B13 达到上限后如实丢弃（队列清空）');
}

async function main(): Promise<void> {
  console.log('== zx_20261217_5 B4: 家居意图优先级 + 计费上报可靠性 ==');
  checkBuildPins(ok);
  sectionA();
  await sectionB();
  console.log(`\n[rr_zx_20261217_5_b4] ${pass} passed, ${fail} failed`);
  if (fail > 0) process.exit(1);
}

void main();
