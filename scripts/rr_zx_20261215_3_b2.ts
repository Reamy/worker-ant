/**
 * zx_20261215_3 B2 受控回归：验收判据回显与词表同源（M-08 + M-01）。
 *
 * 覆盖：
 *   · A 组：S1 判据原文经 `splitCriteriaLines` 拆为 6 条（括号内逗号的冒号小标题行被丢，其余判据不丢）
 *   · B 组：`alignChecksToCriteria` 先按归一化文本同一性匹配——次序错配不再假报回显缺失
 *   · C 组：全盲回话仍按位补齐（J2 兼容），少回一条仍记 `echoMissing=1`（负例不放宽）
 *   · D 组：文本匹配 + 盲条混排，余下输入判据按序补盲条；真缺条仍判 `criteria_echo_missing`
 *   · E 组：唯一子串匹配（较短者 >=4 字）成立；多处命中不猜；过短不匹配
 *   · F 组：静态接线——`alignChecksToCriteria` 内含文本匹配实现
 *
 * 纪律：断言文案不含失败字形；全部直跑真实现（不 mock）。
 */
import fs from 'node:fs';
import path from 'node:path';
import { checkBuildPins, stripKeepingLines } from './lib/rr-pins.js';
import {
  splitCriteriaLines,
  alignChecksToCriteria,
  decideAcceptanceOutcome,
  type AcceptanceCheckItem,
} from '../apps/worker-ant-desktop/src/main/core/acceptance-check.js';

let pass = 0;
let fail = 0;
function ok(cond: boolean, label: string, detail?: string): void {
  if (cond) { pass++; console.log(`  ok ${label}${detail ? ` — ${detail}` : ''}`); }
  else { fail++; console.error(`  FAIL ${label}${detail ? ` — ${detail}` : ''}`); }
}
const eq = (actual: unknown, expect: unknown, label: string): void => {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expect);
  ok(a === e, label, `${a} vs ${e}`);
};

const ROOT = path.join(__dirname, '..');
const A = 'apps/worker-ant-desktop';
const CODE = (rel: string): string =>
  stripKeepingLines(fs.readFileSync(path.join(ROOT, rel), 'utf-8')).join('\n');

/** S1 验收判据原文（任务上落库的 7 行形态；第 2 行是带括号注解的冒号小标题）。 */
const S1_CRITERIA = [
  '`grep -n "parseCron\\|nextRunAfter\\|advance\\|isDue" apps/worker-ant-desktop/src/main/core/schedule-engine.ts` 命中 4 处导出（实施后）。',
  '受控回归新增标本（rr 直跑真实现，不 mock）：',
  "`parseCron('*/5 * * * *')` 合法、`parseCron('61 * * * *')` 回错；",
  "`nextRunAfter('0 9 * * 1', Mon 08:00)` 返回下周一 09:00；",
  "`advance('*/5 * * * *', 10:03)` → 10:05（不是 10:08，同分内不重复）；",
  '`isDue(nextRunAt<=now)` true / false 两侧。',
  '桌面端 `pnpm rr:all` 退出码 0、0 failed（本轮实跑，附 run id）。',
].join('\n');

const ORDER5 = [
  '方案文件落盘且路径正确',
  '桌面端 typecheck 退出码 0',
  '新增回归脚本全部通过',
  '提交只含本轮文件',
  '验收摘要如实回填',
];

function groupA(): void {
  console.log('\n【A】S1 判据原文分组与标题行保护');
  const lines = splitCriteriaLines(S1_CRITERIA);
  eq(lines.length, 6, 'A1 S1 原文 7 行 ⇒ 6 条判据（冒号小标题行被丢）');
  ok(lines.every((l) => !l.includes('受控回归新增标本')), 'A2 标题行文本不出现在任何判据里');
  ok(lines[0]!.includes('schedule-engine.ts') && lines[0]!.includes('命中 4 处导出'),
    'A3 第 1 条是 grep 导出判据（未被标题吞并）');
  ok(lines[5]!.includes('pnpm rr:all') && lines[5]!.includes('0 failed'),
    'A4 第 6 条是收口全量回归判据');

  eq(splitCriteriaLines('受控回归新增标本（rr 直跑真实现，不 mock）：\n一行真判据'), ['一行真判据'],
    'A5 括号内含逗号的冒号小标题行被丢（只留真判据）');
  eq(splitCriteriaLines('核对（甲），再确认：'), ['核对（甲），再确认：'],
    'A6 括号外的成句标点仍按真判据保留');
  eq(splitCriteriaLines('运行 grep -c foo file 并核对输出：'), ['运行 grep -c foo file 并核对输出：'],
    'A7 含命令首词的冒号行不被丢');
  eq(splitCriteriaLines('# B1 次序：三问条在结论段之前'), ['# B1 次序：三问条在结论段之前'],
    'A8 字母编号判据不被丢');
  eq(splitCriteriaLines('验收判据：\n一行真判据').length, 1, 'A9 纯中文冒号标题仍被丢');
  eq(splitCriteriaLines('（说明）\n一行真判据').length, 1, 'A10 纯括号注解仍被丢');
}

function groupB(): void {
  console.log('\n【B】文本匹配对齐（次序错配不再假报缺失）');
  const perm = [2, 0, 4, 1, 3].map((i) => ORDER5[i]!);
  const checks = perm.map((c) => ({ criterion: c, passed: true, reason: 'ok' }));
  const r = alignChecksToCriteria(checks, ORDER5);
  eq([r.criteriaTotal, r.echoMissing, r.unfilled, r.deficit], [5, 0, 0, 0],
    'B1 5 条文本同一、次序错配 ⇒ 全对齐（0 缺失）');
  eq(r.checks.map((c) => c.criterion), perm, 'B2 匹配后条目文本原样保留（不重写）');

  const d = decideAcceptanceOutcome({ kind: 'ok', text: null, checks, criteriaOrder: ORDER5 });
  eq([d.outcome.ran, 'passed' in d.outcome ? d.outcome.passed : null], [true, true],
    'B3 次序错配但文本同一 ⇒ 正常判成');

  const orderNorm = ['甲  乙  丙 丁', '另一条判据'];
  const rNorm = alignChecksToCriteria(
    [{ criterion: ' 甲 乙 丙 丁 ', passed: true }, { criterion: '另一条判据', passed: true }],
    orderNorm,
  );
  eq([rNorm.echoMissing, rNorm.criteriaTotal], [0, 2],
    'B4 空白折叠后全等 ⇒ 仍算匹配（trim + 折叠空白）');
}

function groupC(): void {
  console.log('\n【C】全盲回话按位补齐（J2/J4 兼容 + 负例）');
  const blind5: AcceptanceCheckItem[] = Array.from({ length: 5 }, () => ({ passed: true, reason: 'ok' }));
  const a5 = alignChecksToCriteria(blind5, ORDER5);
  eq([a5.criteriaTotal, a5.echoMissing, a5.unfilled, a5.deficit], [5, 0, 0, 0],
    'C1 5 条无 criterion vs 5 输入 ⇒ 按位补齐 0 缺失');
  eq(a5.checks.map((c) => c.criterion), ORDER5, 'C2 按位补齐文本与输入判据逐条一致');

  const blind4 = blind5.slice(0, 4);
  const a4 = alignChecksToCriteria(blind4, ORDER5);
  eq([a4.criteriaTotal, a4.echoMissing, a4.unfilled, a4.deficit], [5, 1, 0, 1],
    'C3 4 条无 criterion vs 5 输入 ⇒ 仍记 1 条缺失（不放宽）');
  const d4 = decideAcceptanceOutcome({ kind: 'ok', text: null, checks: blind4, criteriaOrder: ORDER5 });
  eq([d4.outcome.ran, (d4.outcome as { reason?: string }).reason], [false, 'criteria_echo_missing'],
    'C4 4 对 5 ⇒ 结局仍是 criteria_echo_missing');
}

function groupD(): void {
  console.log('\n【D】文本匹配 + 盲条混排与真缺条负例');
  const mixed: AcceptanceCheckItem[] = [
    { criterion: ORDER5[2], passed: true },
    { passed: true, reason: 'ok' },
    { criterion: ORDER5[0], passed: true },
    { criterion: ORDER5[3], passed: true },
    { criterion: ORDER5[1], passed: true },
  ];
  const r = alignChecksToCriteria(mixed, ORDER5);
  eq([r.criteriaTotal, r.echoMissing, r.unfilled, r.deficit], [5, 0, 0, 0],
    'D1 4 条文本匹配 + 1 盲条 ⇒ 盲条取剩余输入判据，0 缺失');
  eq(r.checks[1]?.criterion, ORDER5[4], 'D2 盲条补到唯一未被匹配占用的判据');

  // 3 条文本匹配 + 1 盲条 vs 5 输入 ⇒ 盲条补到剩余第 1 条，另缺 1 条（真 deficit）。
  const short: AcceptanceCheckItem[] = [
    { criterion: ORDER5[0], passed: true },
    { criterion: ORDER5[1], passed: true },
    { criterion: ORDER5[2], passed: true },
    { passed: true, reason: 'ok' },
  ];
  const rs = alignChecksToCriteria(short, ORDER5);
  eq([rs.criteriaTotal, rs.echoMissing, rs.unfilled, rs.deficit], [5, 1, 0, 1],
    'D3 3 文本匹配 + 1 盲条 vs 5 输入 ⇒ 盲条补 1，仍缺 1 条');
  eq(rs.checks.map((c) => c.criterion), [ORDER5[0], ORDER5[1], ORDER5[2], ORDER5[3]],
    'D4 盲条拿到未用输入判据的下一项');
  const ds = decideAcceptanceOutcome({ kind: 'ok', text: null, checks: short, criteriaOrder: ORDER5 });
  eq([ds.outcome.ran, (ds.outcome as { reason?: string }).reason], [false, 'criteria_echo_missing'],
    'D5 真缺 1 条 ⇒ 结局仍为 criteria_echo_missing');

  // 4 条文本匹配、无盲条 vs 5 输入 ⇒ deficit 1，仍拒。
  const fourMatched: AcceptanceCheckItem[] = ORDER5.slice(0, 4).map((c) => ({ criterion: c, passed: true }));
  const rr4 = alignChecksToCriteria(fourMatched, ORDER5);
  eq([rr4.criteriaTotal, rr4.echoMissing, rr4.deficit], [5, 1, 1],
    'D6 4 条文本匹配 vs 5 输入 ⇒ 仍记缺 1 条');
  const dd4 = decideAcceptanceOutcome({ kind: 'ok', text: null, checks: fourMatched, criteriaOrder: ORDER5 });
  eq((dd4.outcome as { reason?: string }).reason, 'criteria_echo_missing',
    'D7 4 对 5 文本匹配 ⇒ 仍判 criteria_echo_missing');

  // 非空但未匹配任何输入的文本原样保留（不猜、不丢），全部输入已匹配 ⇒ 0 缺失。
  const extra: AcceptanceCheckItem[] = [
    ...ORDER5.map((c) => ({ criterion: c, passed: true })),
    { criterion: '模型自创的额外说明', passed: true },
  ];
  const re = alignChecksToCriteria(extra, ORDER5);
  eq([re.criteriaTotal, re.echoMissing, re.unfilled, re.deficit], [6, 0, 0, 0],
    'D8 未匹配的非空判据文本原样保留（不记缺失也不吞掉）');
  eq(re.checks[5]?.criterion, '模型自创的额外说明', 'D9 额外文本逐字保留');
}

function groupE(): void {
  console.log('\n【E】子串匹配（唯一/歧义/过短）');
  const order2 = ['受控回归新增标本与命令清单', '另一条互不相干的判据要求'];
  const r1 = alignChecksToCriteria(
    [{ criterion: '受控回归新增标本', passed: true }, { passed: true, reason: 'ok' }],
    order2,
  );
  eq(r1.checks[1]?.criterion, order2[1], 'E1 唯一子串匹配占用对应输入判据，盲条得另一条');
  eq([r1.echoMissing, r1.criteriaTotal], [0, 2], 'E2 子串匹配成立后 0 缺失');

  const amb = ['受控回归新增标本甲', '受控回归新增标本乙'];
  const r2 = alignChecksToCriteria(
    [{ criterion: '受控回归新增标本', passed: true }, { passed: true, reason: 'ok' }],
    amb,
  );
  eq(r2.checks[0]?.criterion, '受控回归新增标本', 'E3 多处子串命中不猜（原文本原样保留）');
  eq(r2.checks[1]?.criterion, amb[0], 'E4 歧义不占用 ⇒ 盲条仍从第 1 条补起');

  const orderShort = ['甲乙丙丁戊'];
  const r3 = alignChecksToCriteria(
    [{ criterion: '甲乙丙', passed: true }, { passed: true, reason: 'ok' }],
    orderShort,
  );
  eq(r3.checks[1]?.criterion, orderShort[0], 'E5 较短者不足 4 字不做子串匹配（不占用输入判据）');
}

function groupF(): void {
  console.log('\n【F】静态接线');
  const src = CODE(`${A}/src/main/core/acceptance-check.ts`);
  const start = src.indexOf('export function alignChecksToCriteria(');
  ok(start >= 0, 'F1 alignChecksToCriteria 定义在册');
  const rest = src.slice(start + 1);
  const endRel = rest.indexOf('\nexport function ');
  const body = endRel >= 0 ? rest.slice(0, endRel) : rest;
  ok(body.includes('orderNorm') && body.includes('used'),
    'F2 alignChecksToCriteria 含文本匹配归一化与已用标记');
  ok(/includes\(no\)/.test(body) && /includes\(nt\)/.test(body),
    'F3 alignChecksToCriteria 含互为子串匹配分支');
}

function main(): void {
  console.log('== zx_20261215_3 B2: 验收判据回显与词表同源 ==');
  groupA();
  groupB();
  groupC();
  groupD();
  groupE();
  groupF();
  console.log('\n【P】build pins');
  checkBuildPins(ok);
  console.log(`\n[rr_zx_20261215_3_b2] ${pass} passed, ${fail} failed`);
  process.exit(fail === 0 ? 0 : 1);
}

main();
