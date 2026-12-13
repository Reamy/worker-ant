/**
 * rr_zx_20261208_5_s3 —— 里程碑 S3「首屏三问 + 三实固定槽位」的受控回归。
 *
 * 触发来源：`plans/improve/zx_20261208_5.md` §5 S3（S3-1 扩契约 / S3-2 成本口径 /
 *   S3-3 渲染固定槽位 / S3-4 本脚本）。
 *
 * 纪律（承 rr_zx_20261208_5_s1 / _s2）：
 *   · **能 import 真实现就不猜文本**：`decideFirstScreen` 与 `firstScreenFactSlots` 全跑真函数；
 *   · 只对"一处真源""槽位恒 4 个"这类跨文件结构事实读源码文本；
 *   · **零 IO、零网络、零时钟**：`task-first-screen.ts` 是纯函数，本脚本只喂事实、只断言。
 *
 * 用户 2026-12-08 裁定 **A**（本脚本口径锚点）：
 *   · 成本 = token 直出（不做金额折算，`costText` 形如 `12,345 tokens`）；
 *   · 改动 = `git status --porcelain` 行数（`filesChanged`）。
 *
 * 守四件事（对应 §5 S3-4 四组）：
 *   G1 三实全有：耗时/成本/产出/改动四槽位都采集到、文案正确，unknown 不含 spend/yield
 *   G2 仅耗时：成本/产出/改动三槽位「未采集」，槽位仍占 4 个（不塌陷），unknown 不含 spend（有耗时）
 *   G3 全无：四槽位文案**均为「未采集」**，槽位数恒 4，unknown 含 'spend' 且含 'yield'
 *   G4 终态耗时恒定：同一 elapsedMs 反复调用产出逐字节相同（纯函数不读时钟）；三问不受三实影响
 */
import path from 'node:path';
import fs from 'node:fs';
import {
  decideFirstScreen,
  firstScreenFactSlots,
  UNCOLLECTED_TEXT,
  type FirstScreenInput,
} from '../apps/worker-ant-desktop/src/main/core/task-first-screen.js';

let pass = 0;
let fail = 0;
function ok(cond: boolean, label: string, detail?: string): void {
  if (cond) {
    pass++;
    console.log(`  ok ${label}${detail ? ` — ${detail}` : ''}`);
  } else {
    fail++;
    console.error(`  FAIL ${label}${detail ? ` — ${detail}` : ''}`);
  }
}
function eq(actual: unknown, expect: unknown, label: string): void {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expect);
  ok(a === e, label, `${a} vs ${e}`);
}

const root = path.join(__dirname, '..');
const A = 'apps/worker-ant-desktop';
const read = (rel: string): string => fs.readFileSync(path.join(root, rel), 'utf-8');

/** 一个「正常」三问底：completed 任务、有标题、验收核验过——让三问可判，便于只看三实。 */
const BASE: FirstScreenInput = {
  title: '样例任务',
  status: 'completed',
  execState: 'terminal',
  acceptance: { verified: true, reason: null, criteriaTotal: 3 },
  children: { running: 0, total: 2 },
};

// ── G1 三实全有 ─────────────────────────────────────────────────────────────
console.log('G1 三实全有：四槽位都采集到 + 文案正确');
{
  const answer = decideFirstScreen({
    ...BASE,
    spend: { elapsedMs: 3 * 60_000 + 12_000, tokens: 12_345 },
    yield: { deliverables: 3, filesChanged: 5 },
  });
  const slots = firstScreenFactSlots(answer);
  eq(slots.length, 4, 'G1 槽位数恒 4');
  eq(slots.map((s) => s.key), ['elapsed', 'cost', 'deliverables', 'filesChanged'], 'G1 四槽位键固定且有序');
  eq(answer.spend.elapsedText, '3 分 12 秒', 'G1 耗时文案（毫秒 → 人读）');
  eq(answer.spend.tokens, 12345, 'G1 成本 token 数直出（用户裁定 A）');
  eq(answer.spend.costText, '12,345 tokens', 'G1 成本文案 = token 直出（不折算金额）');
  eq(answer.yield.deliverables, 3, 'G1 产出件数');
  eq(answer.yield.deliverablesText, '3 件', 'G1 产出文案');
  eq(answer.yield.filesChanged, 5, 'G1 改动文件数 = porcelain 行数（用户裁定 A）');
  eq(answer.yield.filesChangedText, '5 个', 'G1 改动文案');
  ok(!answer.unknown.includes('spend') && !answer.unknown.includes('yield'), 'G1 三实齐全 ⇒ unknown 不含 spend/yield');
  ok(slots.every((s) => s.known), 'G1 四槽位 known=true');
  ok(slots.every((s) => s.text !== UNCOLLECTED_TEXT), 'G1 四槽位文案均非「未采集」');
}

// ── G2 仅耗时 ───────────────────────────────────────────────────────────────
console.log('G2 仅耗时：其余三槽位「未采集」，槽位仍占 4 个');
{
  const answer = decideFirstScreen({ ...BASE, spend: { elapsedMs: 45_000 }, yield: null });
  const slots = firstScreenFactSlots(answer);
  eq(slots.length, 4, 'G2 槽位数恒 4（缺数据也不塌陷）');
  const byKey = Object.fromEntries(slots.map((s) => [s.key, s]));
  eq(byKey.elapsed.text, '45 秒', 'G2 耗时有值');
  eq(byKey.cost.text, UNCOLLECTED_TEXT, 'G2 成本「未采集」');
  eq(byKey.deliverables.text, UNCOLLECTED_TEXT, 'G2 产出「未采集」');
  eq(byKey.filesChanged.text, UNCOLLECTED_TEXT, 'G2 改动「未采集」');
  eq(answer.spend.elapsedMs, 45_000, 'G2 耗时毫秒保留');
  eq(answer.spend.tokens, null, 'G2 token 未采集 ⇒ null（不填 0）');
  eq(answer.spend.costText, null, 'G2 成本文案未采集 ⇒ null（无价目也不出现数字）');
  ok(!answer.unknown.includes('spend'), 'G2 有耗时 ⇒ unknown 不含整组 spend');
  ok(answer.unknown.includes('yield'), 'G2 产出全缺 ⇒ unknown 含 yield');
}

// ── G3 全无 ─────────────────────────────────────────────────────────────────
console.log('G3 全无：四槽位文案均为「未采集」');
{
  const answer = decideFirstScreen({ ...BASE }); // 不传 spend / yield
  const slots = firstScreenFactSlots(answer);
  eq(slots.length, 4, 'G3 槽位数恒 4');
  ok(slots.every((s) => s.text === UNCOLLECTED_TEXT), 'G3 四槽位文案均为「未采集」', slots.map((s) => `${s.key}=${s.text}`).join(','));
  ok(slots.every((s) => !s.known), 'G3 四槽位 known=false');
  eq(answer.spend, { elapsedMs: null, tokens: null, elapsedText: null, costText: null }, 'G3 spend 全 null（固定槽位恒存在）');
  eq(answer.yield, { deliverables: null, filesChanged: null, deliverablesText: null, filesChangedText: null }, 'G3 yield 全 null（固定槽位恒存在）');
  ok(answer.unknown.includes('spend'), "G3 unknown 含 'spend'");
  ok(answer.unknown.includes('yield'), "G3 unknown 含 'yield'");
}

// ── G4 终态耗时恒定 + 三问不受三实影响 ──────────────────────────────────────
console.log('G4 终态耗时恒定 + 三问不受三实影响');
{
  const input: FirstScreenInput = { ...BASE, spend: { elapsedMs: 120_000, tokens: 800 }, yield: { deliverables: 1, filesChanged: 0 } };
  const a1 = decideFirstScreen(input);
  const a2 = decideFirstScreen(input);
  eq(a1.spend, a2.spend, 'G4 同入参两次调用 spend 逐字节相同（纯函数，不读时钟）');
  eq(a1.yield, a2.yield, 'G4 同入参两次调用 yield 逐字节相同');
  eq(a1.spend.elapsedText, '2 分', 'G4 终态耗时文案恒定');
  // 三问不受三实影响：有无 spend/yield，三问字段完全一致。
  const withoutFacts = decideFirstScreen({ ...BASE });
  eq({ what: a1.what, where: a1.where, needYou: a1.needYou }, { what: withoutFacts.what, where: withoutFacts.where, needYou: withoutFacts.needYou }, 'G4 加三实不改变三问（what/where/needYou 一致）');
  // filesChanged=0 是事实（0 个改动），不是缺数据。
  eq(a1.yield.filesChangedText, '0 个', 'G4 filesChanged=0 视为已采集（0 个，非「未采集」）');
  ok(a1.yield.deliverablesText !== UNCOLLECTED_TEXT && a1.yield.filesChangedText !== UNCOLLECTED_TEXT, 'G4 产出/改动均有值');
}

// ── C5 一处真源（源码结构事实） ─────────────────────────────────────────────
console.log('C5 一处真源：未采集口径复用 / 槽位文案在 main 定 / 页面不编数');
{
  const mainSrc = read(`${A}/src/main/core/task-first-screen.ts`);
  const barSrc = read(`${A}/renderer/src/components/task/FirstScreenBar.tsx`);
  ok(/export interface FirstScreenAnswer[\s\S]*spend: FirstScreenSpend[\s\S]*yield: FirstScreenYield/.test(mainSrc), 'C5 契约含 spend/yield 两槽位');
  ok(mainSrc.includes("'what' | 'where' | 'needYou' | 'spend' | 'yield'"), "C5 unknown 联合类型扩 'spend' | 'yield'");
  eq((mainSrc.match(/export function firstScreenFactSlots\(/g) || []).length, 1, 'C5 firstScreenFactSlots 只定义一次（槽位文案一处真源）');
  ok(mainSrc.includes('export const UNCOLLECTED_TEXT'), 'C5 UNCOLLECTED_TEXT 仍在 main 一处定义（组件复用，不另造词）');
  ok(barSrc.includes('UNCOLLECTED_TEXT') && !barSrc.includes('firstScreenFactSlots'), 'C5 组件复用 main 的 UNCOLLECTED_TEXT 兜底「未采集」（不自拼字面）');
  ok(!/spend\.elapsedMs\s*>>|【\d+\s*元】|¥\s*\d/.test(mainSrc), 'C5 成本不折算金额（无 ¥ / 元，token 直出）');
}

console.log(`\n结果：pass=${pass} fail=${fail}`);
if (fail > 0) process.exitCode = 1;
