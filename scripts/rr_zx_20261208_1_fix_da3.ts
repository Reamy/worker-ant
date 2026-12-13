/**
 * zx_20261208_1 D-A3：IM 把"被出口闸挡下"如实报（而非误报"生成失败"）。
 * 测纯函数 parseBlockedReason（可跑）+ im-router.ts 的接线（源码形状）。
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import { parseBlockedReason } from '../apps/worker-ant-desktop/src/main/services/im-blocked.js';

const ROOT = path.resolve(__dirname, '..');
let passed = 0;
let failed = 0;
function ok(cond: boolean, label: string, detail?: string): void {
  if (cond) { passed++; console.log(`  ok ${label}${detail ? ' — ' + detail : ''}`); }
  else { failed++; console.log(`  FAIL ${label}${detail ? ' — ' + detail : ''}`); }
}
function eq(a: unknown, e: unknown, label: string): void {
  ok(JSON.stringify(a) === JSON.stringify(e), label, `${JSON.stringify(a)} vs ${JSON.stringify(e)}`);
}

function groupA(): void {
  console.log('\n=== A parseBlockedReason 纯函数 ===');
  const blocked = '{"status": "blocked", "reason": "S7 出口断言未过：A2 价位棘轮；A6 名称唯一", "file": "/x/y.txt"}';
  eq(parseBlockedReason(blocked), 'S7 出口断言未过：A2 价位棘轮；A6 名称唯一', 'A-1 blocked 行 ⇒ 取出 reason');
  eq(parseBlockedReason(`noise line\n${blocked}\n`), 'S7 出口断言未过：A2 价位棘轮；A6 名称唯一', 'A-2 夹杂非 JSON 行仍能取到 blocked');
  const multi = '{"status":"blocked","reason":"旧"}\n{"status":"blocked","reason":"新"}';
  eq(parseBlockedReason(multi), '新', 'A-3 多条 blocked 取最后一条');
  eq(parseBlockedReason('{"status":"ok","reason":"x"}'), null, 'A-4 非 blocked（status=ok）⇒ null');
  eq(parseBlockedReason(''), null, 'A-5 空串 ⇒ null');
  eq(parseBlockedReason('garbage {bad json}'), null, 'A-6 坏 JSON 不抛、返回 null');
  eq(parseBlockedReason('{"status":"blocked"}'), '出口断言未过', 'A-7 blocked 无 reason ⇒ 兜底「出口断言未过」');
}

function groupB(): void {
  console.log('\n=== B im-router.ts 接线（源码形状）===');
  const src = fs.readFileSync(path.join(ROOT, 'apps/worker-ant-desktop/src/main/services/im-router.ts'), 'utf-8');
  ok(src.includes("from './im-blocked.js'"), 'B-1 im-router 引入 parseBlockedReason');
  ok(/parseBlockedReason\(stdoutBuf\)/.test(src), 'B-2 失败分支用 stdoutBuf 解析被挡');
  ok(src.includes('被出口闸挡下'), 'B-3 被挡时回「被出口闸挡下」');
  ok(src.includes('生成失败，请稍后重试'), 'B-4 真失败仍回「生成失败，请稍后重试」（else 分支保留）');
  // 反证：被挡文案里点明"重试无用"，不误导重试
  ok(/重试无用/.test(src), 'B-5 被挡回执点明「重试无用」（不误导重试）');
}

groupA();
groupB();
console.log(`\n[rr_zx_20261208_1_fix_da3] ${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
