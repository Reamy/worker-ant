/**
 * zx_20261222_3 B5 受控回归 —— provider 配额耗尽短期熔断（M-18）。
 *
 * 覆盖（真源直引 `core/quota-cooldown.ts`）：
 *   A reset 时刻解析（真文案标本 `You have exceeded the 5-hour usage quota. It will reset at
 *     2026-12-22 14:40:32 +0800 CST.` ⇒ 2026-12-22T06:40:32Z；无偏移按 UTC；解析不出 ⇒ null）；
 *   B 记熔断 / 期内排除 / 到期恢复 / 同端点取较晚 / 非配额错不记 / 多端点不误伤（固定 nowMs）；
 *   C 静态接线：exec-model-select 选型期并入 activeQuotaCooldownUrls；agent-executor catch 记 noteQuotaCooldown；
 *     agent-executor 行数仍守 R-75a < 4000。
 *
 * 纪律：固定 nowMs 注入，rr 不依赖墙钟；断言文案不含失败字形；零网络 / 零 electron。
 */
import fs from 'node:fs';
import path from 'node:path';
import {
  parseQuotaResetAtMs,
  quotaCooldownUntilMs,
  noteQuotaCooldown,
  activeQuotaCooldownUrls,
  isQuotaCoolingDown,
  clearQuotaCooldowns,
  QUOTA_COOLDOWN_DEFAULT_MS,
} from '../apps/worker-ant-desktop/src/main/core/quota-cooldown.js';

let pass = 0;
let fail = 0;
function ok(cond: boolean, label: string, detail?: string): void {
  if (cond) { pass++; console.log(`  ok ${label}${detail ? ` — ${detail}` : ''}`); }
  else { fail++; console.error(`  FAIL ${label}${detail ? ` — ${detail}` : ''}`); }
}
function eq(actual: unknown, expect: unknown, label: string): void {
  const a = JSON.stringify(actual); const e = JSON.stringify(expect);
  ok(a === e, label, `${a} vs ${e}`);
}

const root = path.join(__dirname, '..');
const read = (rel: string): string => fs.readFileSync(path.join(root, rel), 'utf-8');
const NOW = Date.parse('2026-12-22T06:00:00Z');
const QUOTA_MSG = 'You have exceeded the 5-hour usage quota. It will reset at 2026-12-22 14:40:32 +0800 CST. We recommend upgrading your plan.';
const URL_PRO = 'https://ark.cn-beijing.volces.com/api/v3';

function main(): void {
  console.log('\n【A】reset 时刻解析');
  {
    eq(parseQuotaResetAtMs(QUOTA_MSG), Date.parse('2026-12-22T06:40:32Z'), 'A-1 真文案 +0800 ⇒ UTC 2026-12-22T06:40:32Z');
    eq(parseQuotaResetAtMs('usage quota exceeded, reset at 2026-12-22T06:40:32Z'), Date.parse('2026-12-22T06:40:32Z'), 'A-2 ISO Z 形同样解析');
    eq(parseQuotaResetAtMs('no reset time here'), null, 'A-3 无 reset 时刻 ⇒ null');
    eq(parseQuotaResetAtMs(null), null, 'A-4 null 输入 ⇒ null（不抛）');
  }

  console.log('\n【B】熔断记录 / 排除 / 到期 / 非配额不记（固定 nowMs）');
  {
    clearQuotaCooldowns();
    eq(quotaCooldownUntilMs(QUOTA_MSG, NOW), Date.parse('2026-12-22T06:40:32Z') + 5_000, 'B-1 配额错 ⇒ until = reset + 5s（防边界早撞）');
    eq(quotaCooldownUntilMs('ECONNRESET fetch failed', NOW), null, 'B-2 非配额错 ⇒ null（不记熔断）');
    eq(quotaCooldownUntilMs('429 rate limited', NOW), null, 'B-3 429 限流不做配额熔断');
    eq(quotaCooldownUntilMs('You have exceeded the weekly usage quota.', NOW), NOW + QUOTA_COOLDOWN_DEFAULT_MS, 'B-4 有配额错但无 reset 时刻 ⇒ 保守 30 分钟');

    const until = noteQuotaCooldown(URL_PRO, QUOTA_MSG, NOW);
    eq(until, Date.parse('2026-12-22T06:40:32Z') + 5_000, 'B-5 记熔断返回 until');
    ok(activeQuotaCooldownUrls(NOW).includes(URL_PRO), 'B-6 期内 activeQuotaCooldownUrls 含该端点');
    ok(isQuotaCoolingDown(URL_PRO, NOW), 'B-7 期内 isQuotaCoolingDown=true');
    ok(!isQuotaCoolingDown(URL_PRO, Date.parse('2026-12-22T06:40:40Z')), 'B-8 reset+5s 后（到期）⇒ false');
    eq(activeQuotaCooldownUrls(Date.parse('2026-12-22T06:40:40Z')), [], 'B-9 到期后 active 列表清空（顺手清过期）');

    // 同端点取较晚 until；其它端点不误伤
    const u2 = 'https://api.deepseek.com';
    noteQuotaCooldown(u2, QUOTA_MSG, NOW);
    noteQuotaCooldown(URL_PRO, 'quota exceeded', NOW);
    const later = noteQuotaCooldown(URL_PRO, QUOTA_MSG, NOW);
    ok(later != null && later >= Date.parse('2026-12-22T06:40:32Z') + 5_000, 'B-10 同端点取较晚 until（不被短冷却覆盖）');
    ok(!isQuotaCoolingDown('https://other.example/v1', NOW), 'B-11 未耗尽的其它端点不误伤');

    // 尾巴斜杠规范化
    noteQuotaCooldown(`${u2}/`, QUOTA_MSG, NOW);
    ok(isQuotaCoolingDown(u2, NOW), 'B-12 尾斜杠规范化后同端点仍命中');
    clearQuotaCooldowns();
    eq(activeQuotaCooldownUrls(NOW), [], 'B-13 clear 后为空');
  }

  console.log('\n【C】静态接线与行数门');
  {
    const sel = read('apps/worker-ant-desktop/src/main/core/exec-model-select.ts');
    ok(sel.includes("from './quota-cooldown.js'") && sel.includes('activeQuotaCooldownUrls'), 'C-1 exec-model-select 引入 activeQuotaCooldownUrls');
    ok(sel.includes('excludeUrls = [...new Set([...avoidUrls, ...activeQuotaCooldownUrls') || (/excludeUrls[^\n]*activeQuotaCooldownUrls/.test(sel)), 'C-2 选型期把熔断端点并入 excludeUrls');
    const ex = read('apps/worker-ant-desktop/src/main/core/agent-executor.ts');
    ok(ex.includes("from './quota-cooldown.js'") && ex.includes('noteQuotaCooldown(baseUrl, errMsg)'), 'C-3 agent-executor 错误处理记配额熔断（noteQuotaCooldown(baseUrl, errMsg)）');
    ok(ex.split('\n').length < 4000, 'C-4 agent-executor 行数仍守 R-75a < 4000', `${ex.split('\n').length} 行`);
  }

  console.log(`\n结果：${pass} 通过 / ${fail} 失败`);
  if (fail > 0) process.exit(1);
}

main();
