/**
 * zx_20261208_1 缺陷 D1 受控回归：验收判据的**字母编号头**（`# B1` / `# A3` / `## G7`）。
 *
 * 病根：`splitCriteriaLines` 的 `MARKER` 只认 `1)` / `1.` / `- ` / `* `，不认 `#` + 单大写字母 +
 *   数字的编号头 ⇒ 这类主判据被并入上一条 ⇒ 判据条数虚少/错位 ⇒ 模型回话对不上 ⇒
 *   `criteria_echo_missing` ⇒ `acceptance_unjudged` 假暂停。
 *
 * 治法：`MARKER` 增一条 `#+\s*[A-Z]\d{1,2}\b` 分支；其余逻辑（命中起新条、未命中并入当前条、
 *   无任何标记时逐行）不变。反证：`# x86`（小写）、`grep …`、`bash …`、`# 期望 …` 不得起新条。
 *
 * 纪律：断言文案不含失败字形；真实现/真文件。
 */
import { splitCriteriaLines } from '../apps/worker-ant-desktop/src/main/core/acceptance-check.js';

let pass = 0;
let fail = 0;
function ok(cond: boolean, label: string, detail?: string): void {
  if (cond) { pass++; console.log(`  ok ${label}${detail ? ` — ${detail}` : ''}`); }
  else { fail++; console.error(`  FAIL ${label}${detail ? ` — ${detail}` : ''}`); }
}
const eq = (actual: unknown, expect: unknown, label: string): void =>
  ok(JSON.stringify(actual) === JSON.stringify(expect), label, `${JSON.stringify(actual)} vs ${JSON.stringify(expect)}`);

function main(): void {
  console.log('\n【D1】字母编号判据头识别');

  // D1-1：三条 `# Bx` 主判据 + 各自命令/注释 ⇒ 恰 3 条（旧实现按行 6 条）。
  const BLOCK = [
    '# B1 次序：三问条在结论段之前',
    'grep -n "question" page.tsx | head # 期望 0',
    '# B2 证据不截断',
    'grep -c truncate page.tsx # 期望 ≥4',
    '# B3 值列 ≤2 行',
    'grep -c line-clamp page.tsx # 期望 ≥1',
  ].join('\n');
  const got = splitCriteriaLines(BLOCK);
  eq(got.length, 3, 'D1-1 三个 `# Bx` 头 ⇒ 恰好 3 条（不是按行 6 条）');
  ok(got[0]!.includes('# B1') && got[0]!.includes('期望 0'), 'D1-2 第 1 条含 B1 头与其命令行');
  ok(got[1]!.includes('# B2') && !got[1]!.includes('# B3'), 'D1-3 第 2 条止于 B3 头之前');
  ok(got[2]!.includes('# B3') && got[2]!.includes('期望 ≥1'), 'D1-4 第 3 条含 B3 头与末行');

  // D1-5：`#A3`（无空格）与 `## G7`（多级 #）同样识别。
  const noSpace = splitCriteriaLines('#A3 甲\n命令一\n## G7 乙\n命令二');
  eq(noSpace.length, 2, 'D1-5 `#A3` / `## G7` 亦为判据头 ⇒ 2 条');

  // D1-6：普通逐行判据（无 `#X` 头、无列表标记）仍按旧口径逐行返回。
  eq(splitCriteriaLines('一、甲\n二、乙\n三、丙'), ['一、甲', '二、乙', '三、丙'], 'D1-6 无标记仍逐行（旧行为不变）');

  // D1-7：`- ` 列表判据仍按 `- ` 分条（旧行为不变）。
  eq(splitCriteriaLines('- 甲\n- 乙\n- 丙'), ['- 甲', '- 乙', '- 丙'], 'D1-7 `- ` 列表仍按列表分条');

  // D1-8 反证：`# x86`（小写）、`grep …`、`bash …`、`# 期望 …` 都不起新条 —— 全部并入所属 B1。
  const mixed = [
    '# B1 唯一判据',
    '# x86_64 不是判据头',
    'grep -c foo file # 期望 0',
    'bash run.sh',
    '# 期望 0',
  ].join('\n');
  const mixedOut = splitCriteriaLines(mixed);
  eq(mixedOut.length, 1, 'D1-8 小写 x86 / grep / bash / 中文注释均不起新条（仅 1 条）');
  ok(mixedOut[0]!.includes('x86_64') && mixedOut[0]!.includes('bash run.sh'), 'D1-9 上述行仍并入所属 B1 判据');

  // D1-10 反证：整段只有疑似行、无真判据头 ⇒ 逐行口径（不因新分支多切）。
  const noHead = ['grep -c foo file', 'bash run.sh', '# 当前 0'].join('\n');
  eq(splitCriteriaLines(noHead), ['grep -c foo file', 'bash run.sh', '# 当前 0'], 'D1-10 无真判据头时不产生额外切分');

  console.log(`\n合计：pass=${pass} fail=${fail}`);
  if (fail > 0) process.exit(1);
}

main();
