/**
 * zx_20261219_1 S5 受控复跑 —— IM 推送内容精简（跨机待确认 / 设备授权 / 远程结果）。
 *
 * 判据（忠实于方案 zx_20261219_1 §S5）：
 *   R 跨机待确认：三阶段单条格式（码 · 阶段 · 标题 —— 该阶段命令）；缺字段占位不编内容；
 *     0 条返回空串；超 5 条折叠行恰一条「待接单」指引、不再重复 footer；≤5 条 footer 在；
 *     标题/问题/摘要截断收紧（36/80/60），整条长度有界。
 *   D 设备授权通知：结论行含「发现 N 台可控制设备待授权（未授权只读）」；超 5 台折叠；
 *     行动行保留两种命令与高危边界；列表行沿用 formatDeviceCandidate。
 *   M 远程结果/问题通知：空批空串；状态词人话；缺理由如实未提供；问题带短码/题面/选项/回复命令。
 *   K 静态：命令词表与解析未漂；聚合窗口 1500ms/上限 5/去重键仍在；
 *     任务通知 1500 字/≤3 要点常量未变。
 * 纪律：断言文案不含失败字形；不依赖真实墙钟。
 */
import fs from 'node:fs';
import path from 'node:path';
import {
  parseApprovalCommand,
  buildDeviceAuthNotice,
  buildRemoteResultNotice,
  buildRemoteQuestionNotice,
  formatRemoteResultNotice,
} from '../apps/worker-ant-desktop/src/main/core/im/approval-inbox.js';
import {
  RELAY_AUTH_PUSH_LIMIT,
  RELAY_AUTH_PUSH_WINDOW_MS,
  buildRelayPendingNotice,
  type RelayPendingNotice,
} from '../apps/worker-ant-desktop/src/main/core/im/relay-auth-push.js';
import type { AnsDevice } from '../apps/worker-ant-desktop/src/main/core/device-registry.js';

let pass = 0;
let fail = 0;
function ok(cond: boolean, label: string, detail?: string): void {
  if (cond) { pass++; console.log(`  PASS ${label}${detail ? ` — ${detail}` : ''}`); }
  else { fail++; console.error(`  FAIL ${label}${detail ? ` — ${detail}` : ''}`); }
}
function eq<T>(got: T, want: T, label: string): void {
  ok(got === want, label, `got=${JSON.stringify(got)} want=${JSON.stringify(want)}`);
}

const root = path.join(__dirname, '..');
const read = (rel: string): string => fs.readFileSync(path.join(root, rel), 'utf-8');

const item = (over: Partial<RelayPendingNotice> = {}): RelayPendingNotice => ({
  requestId: 'aaaa1111-0000-4111-8111-000000000001',
  stage: 'accept',
  title: '修登录超时',
  summary: '请修复登录超时',
  category: 'code',
  requesterKeyPrefix: 'abcd1234',
  ...over,
});

function main(): void {
  console.log('\n【R】跨机待确认通知');
  {
    eq(buildRelayPendingNotice([]), '', 'R-1 0 条返回空串');
    const accept = buildRelayPendingNotice([item()]);
    ok(accept.startsWith('🔔 有跨机派单待你确认（1）：'), 'R-2 首行带总数');
    ok(accept.includes('码 aaaa1111') && accept.includes('待接单') && accept.includes('修登录超时') && accept.includes('来自 abcd1234'), 'R-3 接单行含码/阶段/标题/来源');
    ok(accept.includes('回复「接单 aaaa1111」') && accept.includes('「拒单 aaaa1111」'), 'R-4 接单行给接单/拒单命令');
    ok(accept.includes('回复「待接单」可查看全部待确认。') && !accept.includes('…还有'), 'R-5 ≤5 条时保留一句待接单指引，无折叠行');
    const clarify = buildRelayPendingNotice([item({ stage: 'clarify', question: '用哪个库？' })]);
    ok(clarify.includes('码 aaaa1111') && clarify.includes('执行中提问') && clarify.includes('用哪个库？') && clarify.includes('回复「回单 aaaa1111 <答复>」'),
      'R-6 提问行含问题与回单命令');
    const complete = buildRelayPendingNotice([item({ stage: 'complete', summary: '已修复并测试通过' })]);
    ok(complete.includes('码 aaaa1111') && complete.includes('待交单') && complete.includes('已修复并测试通过')
      && complete.includes('回复「交单 aaaa1111」') && complete.includes('「退回 aaaa1111 [理由]」'), 'R-7 交单行含摘要与交单/退回命令');
  }
  {
    const missing = buildRelayPendingNotice([
      item({ title: '', summary: '', stage: 'accept' }),
      item({ title: '', summary: '', stage: 'clarify', question: '' }),
      item({ title: '', summary: '', stage: 'complete' }),
    ]);
    ok(missing.includes('「跨机任务」') && missing.includes('（未附问题）') && missing.includes('（无摘要）'), 'R-8 缺字段用明确占位，不编内容');
  }
  {
    const many = Array.from({ length: 6 }, (_, i) => item({ requestId: `m${i}xxxxxxx-0000-4111-8111-00000000000${i}` }));
    const text = buildRelayPendingNotice(many);
    const lines = text.split('\n');
    eq(lines.length, 1 + RELAY_AUTH_PUSH_LIMIT + 1, 'R-9 超 5 条只列 5 行 + 头 + 折叠行');
    ok(text.includes('…还有 1 条，回复「待接单」查看全部。'), 'R-10 折叠行文案保留且准确');
    eq(lines.filter((l) => l.includes('回复「待接单」')).length, 1, 'R-11 超限时「待接单」指引只出现一次（不重复 footer）');
    ok(!text.includes('↓'), 'R-12 不引入额外装饰符号');
  }
  {
    const longTitle = '这是一个特别特别长的跨机任务标题'.repeat(4);
    const longQ = '请问应该使用哪一个数据库引擎以及迁移策略'.repeat(8);
    const text = buildRelayPendingNotice([item({ stage: 'clarify', title: longTitle, question: longQ })]);
    const line = text.split('\n')[1]!;
    ok(!line.includes(longTitle) && !line.includes(longQ), 'R-13 超长标题与问题均被截断');
    ok(line.length < 260, 'R-14 单行长度有界（<260）', String(line.length));
    const five = Array.from({ length: 5 }, (_, i) => item({ requestId: `n${i}xxxxxxx-0000-4111-8111-00000000000${i}`, stage: 'clarify', title: longTitle, question: longQ }));
    const fiveText = buildRelayPendingNotice(five);
    ok(fiveText.length <= 1100, 'R-15 5 条满额消息长度有界（≤1100）', String(fiveText.length));
  }

  console.log('\n【D】设备授权通知');
  {
    const dev = (i: number): AnsDevice => ({ id: `aaaa000${i}-1111-4111-8111-000000000000`, name: `设备${i}`, kind: 'light', kind_class: 'light', room: '客厅', controllable: true, authorized: false } as unknown as AnsDevice);
    const six = Array.from({ length: 6 }, (_, i) => dev(i));
    const text = buildDeviceAuthNotice(six);
    ok(text.includes('发现 6 台可控制设备待授权（未授权只读）：'), 'D-1 结论行带总数与只读口径');
    ok(text.includes('· 「设备0」（客厅 / light） 码 aaaa0000'), 'D-2 列表行沿用候选格式（名称/房间/类目/短码）');
    ok(text.includes('…还有 1 台，回复「待授权设备」查看全部。'), 'D-3 超 5 台折叠提示保留');
    ok(text.includes('回复「允许设备 <码>」开启控制，或「拒绝设备 <码>」保持只读。') && text.includes('高危设备不在 IM 审批范围内'), 'D-4 一句行动指引含两命令与高危边界');
    eq(text.split('\n').filter((l) => l.startsWith('回复「允许设备')).length, 1, 'D-5 行动指引只出现一次');
    const one = buildDeviceAuthNotice([dev(0)]);
    ok(one.includes('发现 1 台可控制设备待授权') && !one.includes('…还有'), 'D-6 单台无折叠行');
  }

  console.log('\n【M】远程结果/问题通知');
  {
    eq(buildRemoteResultNotice([]), '', 'M-1 空批返回空串');
    const rec = (id: string, status = 'done') => ({ requestId: id, category: 'code', targetNodeId: 'node-a-1234', status, selection: { reason: '同区低负载' } });
    const one = formatRemoteResultNotice(rec('r1') as never);
    ok(one.includes('已完成') && one.includes('派单理由：同区低负载'), 'M-2 单条收口人话状态 + 理由照抄');
    ok(formatRemoteResultNotice(rec('r2', 'error') as never).includes('失败') && formatRemoteResultNotice(rec('r3', 'cancelled') as never).includes('已停止'), 'M-3 error/cancelled 状态词不混');
    ok(formatRemoteResultNotice({ requestId: 'r4', category: '', targetNodeId: '', status: 'done' } as never).includes('派单理由未提供'), 'M-4 缺理由如实说未提供');
    const many = buildRemoteResultNotice(Array.from({ length: 7 }, (_, i) => rec(`r${i}`)) as never);
    ok(many.startsWith('跨机任务有结果了（7）：') && many.includes('…还有 2 条，到桌面端「协同」页查看。'), 'M-5 超 5 条折叠到桌面查看');
    const q = buildRemoteQuestionNotice({ requestId: '3f2a90aa-0000', category: 'code', targetNodeId: 'node-b', question: { question: '用哪个分支？', options: ['main', 'dev'] } } as never);
    ok(q.includes('3f2a90aa') && q.includes('用哪个分支？') && q.includes('main / dev') && q.includes('回复「回答 3f2a90aa 你的答案」'), 'M-6 问题通知含码/题面/选项/回复命令');
    const qNoOpt = buildRemoteQuestionNotice({ requestId: '3f2a90aa-0000', category: '', targetNodeId: '', question: { question: '继续吗？' } } as never);
    ok(!qNoOpt.includes('选项：') && qNoOpt.includes('继续吗？'), 'M-7 无选项不写选项行');
  }

  console.log('\n【K】静态：命令词表与窗口常量未漂');
  {
    const relaySrc = read('apps/worker-ant-desktop/src/main/core/im/relay-auth-push.ts');
    ok(relaySrc.includes('RELAY_AUTH_PUSH_WINDOW_MS = 1500') && relaySrc.includes('RELAY_AUTH_PUSH_LIMIT = 5') && relaySrc.includes('DEDUP_TTL_MS'), 'K-1 聚合窗口/上限/去重 TTL 仍在');
    const inboxSrc = read('apps/worker-ant-desktop/src/main/core/im/approval-inbox.ts');
    ok(inboxSrc.includes("kind: 'accept_relay'") && inboxSrc.includes("kind: 'return_relay'") && inboxSrc.includes("kind: 'list_relays'"), 'K-2 六类 relay 命令词表未变');
    const cmds = ['接单 aaaa1111', '拒单 aaaa1111', '回单 aaaa1111 用 SQLite', '交单 aaaa1111', '退回 aaaa1111 不完整', '待接单'];
    ok(cmds.every((c) => parseApprovalCommand(c) !== null), 'K-3 命令解析仍可认领六类 relay 指令');
    const tnf = read('apps/worker-ant-desktop/src/main/core/im/task-notice-format.ts');
    ok(tnf.includes('TASK_NOTICE_MAX_POINTS = 3') && tnf.includes('TASK_NOTICE_MAX_CHARS = 1500'), 'K-4 任务通知 1500 字 / ≤3 要点常量未变');
    ok(RELAY_AUTH_PUSH_WINDOW_MS === 1500 && RELAY_AUTH_PUSH_LIMIT === 5, 'K-5 导出常量值一致');
  }

  console.log(`\n[rr_zx_20261219_1_s5] ${pass} passed, ${fail} failed`);
  if (fail > 0) process.exit(1);
}
main();
