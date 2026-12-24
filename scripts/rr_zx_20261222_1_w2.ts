/**
 * rr_zx_20261222_1_w2 —— 修复轮 W2「规范项目 IM 命令与审批选项碰撞时命令先行」（M-19）。
 */
import fs from 'node:fs';
import path from 'node:path';
import { matchProjectImCommandKeyword } from '../apps/worker-ant-desktop/src/main/services/im-commands.js';
import { matchApprovalReply } from '../apps/worker-ant-desktop/src/main/core/im/options.js';

let pass = 0;
let fail = 0;
function ok(cond: boolean, label: string, detail?: string): void {
  if (cond) { pass++; console.log(`  ok ${label}${detail ? ` — ${detail}` : ''}`); }
  else { fail++; console.error(`  FAIL ${label}${detail ? ` — ${detail}` : ''}`); }
}
const ROOT = path.join(__dirname, '..');
const rd = (rel: string): string => fs.readFileSync(path.join(ROOT, rel), 'utf-8');

function groupA(): void {
  console.log('\n【A】matchProjectImCommandKeyword 纯函数');
  const cmds = {
    'A股今日计划': { script: 'scripts/today_plan.py', label: '今日计划' },
    'A股投顾回测': { script: 'scripts/backtest.py' },
    '禁用命令': { script: '' },
  };
  ok(matchProjectImCommandKeyword(cmds, 'A股今日计划') === 'A股今日计划', 'A-1 整句命中项目命令');
  ok(matchProjectImCommandKeyword(cmds, '  A股今日计划  ') === 'A股今日计划', 'A-2 去首尾空白后命中');
  ok(matchProjectImCommandKeyword(cmds, 'A股') === null, 'A-3 短词 A股 不误命中');
  ok(matchProjectImCommandKeyword(cmds, '计划') === null, 'A-4 短词 计划 不误命中');
  ok(matchProjectImCommandKeyword(cmds, '禁用命令') === null, 'A-5 script 为空的命令不算');
  ok(matchProjectImCommandKeyword(cmds, 'A') === null && matchProjectImCommandKeyword(cmds, '确认') === null, 'A-6 审批短回复不命中命令');
  ok(matchProjectImCommandKeyword(cmds, '现在就在 IM 发「A股今日计划」') === null, 'A-7 选项长句不按命令命中（反向子串不吃）');
  ok(matchProjectImCommandKeyword(undefined, 'A股今日计划') === null, 'A-8 无 im_commands 不命中');
  // 真标本：旧行为里审批选项包含命令词
  const opts = ['A｜现在收口', 'B：现在就在 IM 发「A股今日计划」把回复贴给你'];
  ok(matchApprovalReply(opts, 'A股今日计划') !== null, 'A-9 既有 matchApprovalReply 子串仍会命中（保留旧语义，不回归）');
}

function groupB(): void {
  console.log('\n【B】静态接线：命令先于审批');
  const im = rd('apps/worker-ant-desktop/src/main/services/im-router.ts');
  const iGuard = im.indexOf('hasExactProjectImCommand(ctx.db, routeText)');
  const iPending = im.indexOf('if (checkPendingApproval(ctx, fromUser, routeText))');
  const iFallback = im.indexOf('if (checkDbApprovalFallback(ctx, fromUser, routeText))');
  const iTry = im.indexOf('if (await tryImCommand(ctx, fromUser, routeText))');
  ok(iGuard > 0, 'B-1 im-router 有命令先行守卫');
  ok(iGuard < iPending && iGuard < iFallback, 'B-2 守卫在审批队列/DB 回退之前');
  ok(iPending > 0 && iFallback > 0 && iTry > iGuard, 'B-3 原路由次序仍在（守卫不删审批）');
  ok(im.includes('matchProjectImCommandKeyword(im, msgText)'), 'B-4 守卫用纯函数判词');
  const cmd = rd('apps/worker-ant-desktop/src/main/services/im-commands.ts');
  ok(cmd.includes('export function matchProjectImCommandKeyword'), 'B-5 纯函数导出在 im-commands');
}

function main(): void {
  console.log('\n########## zx_20261222_1 W2 · 规范 IM 命令先于审批 ##########');
  groupA();
  groupB();
}
main();
console.log(`\n${fail === 0 ? 'PASS' : 'FAIL'} rr_zx_20261222_1_w2: ${pass} 通过 / ${fail} 失败\n`);
process.exit(fail === 0 ? 0 : 1);
