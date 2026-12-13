/**
 * zx_20261208_6 S1 受控回归：验收判据的**圆圈号**头（`# ①` / `①`）。
 *
 * 病根（zx_20261208_5 F10/F12）：方案判据常写 `# ① 标题` + 下一行命令；`MARKER` 只认
 *   `# 1)` / `# Bx` / `- `，不认 `①–⑳` ⇒ 6 条被拆成 12 条 ⇒ 模型回 6 条 ⇒
 *   `criteria_echo_missing` ⇒ 假暂停/假完成。
 *
 * 治法：`MARKER` 增 `[①-⑳]` 分支（可带 `#` 前缀）；其余分组语义不变。
 * 反证：`# 期望 …`（`#` 后中文）、`grep …` 不得起新条；无标记时仍逐行。
 *
 * 纪律：断言文案不含失败字形；跑真实现。
 */
import { splitCriteriaLines, needsUnjudgedConfirmation } from '../apps/worker-ant-desktop/src/main/core/acceptance-check.js';

let pass = 0;
let fail = 0;
function ok(cond: boolean, label: string, detail?: string): void {
  if (cond) { pass++; console.log(`  ok ${label}${detail ? ` — ${detail}` : ''}`); }
  else { fail++; console.error(`  FAIL ${label}${detail ? ` — ${detail}` : ''}`); }
}
const eq = (actual: unknown, expect: unknown, label: string): void =>
  ok(JSON.stringify(actual) === JSON.stringify(expect), label, `${JSON.stringify(actual)} vs ${JSON.stringify(expect)}`);

function main(): void {
  console.log('\n【S1】圆圈号判据头识别');

  const SIX = [
    '# ① 模块与导出存在',
    'grep -c "export function readQualityPair" quality-recompute.ts # = 1',
    '# ② 缺数据不补 0',
    'grep -c "未采集" quality-recompute.ts # 大于等于 1',
    '# ③ 三处同引',
    'grep -rn "qualityPairLabel" src renderer/src | wc -l # 大于等于 4',
    '# ④ 旧文案未被破坏',
    'grep -c "自评" quality-label.ts # 大于等于 1',
    '# ⑤ 回归',
    'pnpm tsx scripts/rr_zx_20261208_5_s1.ts # 退出码 0',
    '# ⑥ 改动面',
    'git status --porcelain # 仅声明路径',
  ].join('\n');
  const got = splitCriteriaLines(SIX);
  eq(got.length, 6, 'S1-1 六个 `# ①` 判据头 ⇒ 恰好 6 条（不是按行 12 条）');
  ok(got[0]!.includes('①') && got[0]!.includes('readQualityPair'), 'S1-2 第 1 条含圆圈号与命令行');
  ok(got[5]!.includes('⑥') && got[5]!.includes('git status'), 'S1-3 第 6 条含末条命令');

  const NO_HASH = [
    '① 模块与导出存在',
    'grep -c "export function readQualityPair" quality-recompute.ts # = 1',
    '② 缺数据不补 0',
    'grep -c "未采集" quality-recompute.ts # 大于等于 1',
  ].join('\n');
  eq(splitCriteriaLines(NO_HASH).length, 2, 'S1-4 无 `#` 的 `①` 也起新条');

  const MIXED = [
    '# ① 圆圈号',
    'grep -c a.ts # 期望 1',
    '# 期望 这是注释，不是新判据',
    '# ② 第二条',
    'grep -c b.ts # 期望 2',
  ].join('\n');
  const mixed = splitCriteriaLines(MIXED);
  eq(mixed.length, 2, 'S1-5 `# 期望` 中文注释不单独成条');
  ok(mixed[0]!.includes('期望 1') && mixed[0]!.includes('这是注释'), 'S1-6 注释并入所属判据');

  const LEGACY = [
    '# 1) 旧数字头',
    'grep -c a.ts # 期望 1',
    '# 2) 第二条',
    'grep -c b.ts # 期望 2',
  ].join('\n');
  eq(splitCriteriaLines(LEGACY).length, 2, 'S1-7 旧 `# 1)` 口径不回归');

  const LETTER = [
    '# B1 字母头',
    'grep -c a.ts # 期望 1',
    '# B2 第二条',
    'grep -c b.ts # 期望 2',
  ].join('\n');
  eq(splitCriteriaLines(LETTER).length, 2, 'S1-8 旧 `# B1` 口径不回归');

  const PLAIN = ['第一行', '第二行', '第三行'].join('\n');
  eq(splitCriteriaLines(PLAIN).length, 3, 'S1-9 无任何标记时仍逐行（旧行为）');

  console.log('\n【S1-2】完成门禁纯判据');
  ok(needsUnjudgedConfirmation({ ran: false, verified: false }) === true, 'S1-10 未判成且无已核验账 ⇒ 需用户确认');
  ok(needsUnjudgedConfirmation({ ran: false, verified: false, confirmUnjudged: true }) === false, 'S1-11 用户已确认 ⇒ 放行');
  ok(needsUnjudgedConfirmation({ ran: false, verified: true }) === false, 'S1-12 账上已有核验结论 ⇒ 放行（旧结论可并存）');
  ok(needsUnjudgedConfirmation({ ran: true, verified: false }) === false, 'S1-13 判过但未通过 ⇒ 不归本门禁管（由失败块拦截）');

  console.log(`\n汇总：${pass} 通过 / ${fail} 失败`);
  if (fail > 0) process.exit(1);
}

main();
