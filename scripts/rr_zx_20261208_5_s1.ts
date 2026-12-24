/**
 * rr_zx_20261208_5_s1 —— 里程碑 S1「质量分可复算（自评 / 复算双栏）」的受控回归。
 *
 * 触发来源：`plans/improve/zx_20261208_5.md` §5 S1（S1-2 六组输入、S1-3 文案、S1-4 三处同引）。
 *
 * 纪律（承 rr_zx_20261208_4_s6 / rr_zx_20261208_1_s1）：
 *   · **能 import 真实现就不猜文本**：口径断言直接 `import { readQualityPair … }` 跑真函数；
 *   · 只有"三处同引""旧函数体未动"这类跨文件结构事实才读源码文本；
 *   · **零网络、零 LLM**：不调模型、不发请求、不读真库（样本取自已实查的真标本常量，见 S1-1 落点清单）。
 *
 * 守七件事：
 *   C1 六组输入全覆：双有 / 仅自评 / 仅引擎 / 都无 / gap=0 / 引擎高于自评 —— 断言 `verdict` 与 `gap`
 *   C2 缺一即 null：缺侧 `score === null`、`gap === null`，**不补 0**，文案含「未采集」
 *   C3 真实标本：自评 95 / 引擎 80（真库 `b369cf73`）⇒ 差 15（引擎低）
 *   C4 账即引擎：`run_close` 单读数 ⇒ 两侧同值、判读 `agree`（不制造假差值）
 *   C5 `qualityLabel` 未被破坏：措辞与来路判据逐字不变（zx_20261118_2 既有断言）
 *   C6 一处真源：口径只在 `core/quality-recompute.ts`、措辞只在 `core/quality-label.ts`
 *   C7 三处同引：通知 / 列表徽标 / 详情页都引同一个 `qualityPairLabel`（grep ≥4：1 定义 + 3 调用）
 */
import fs from 'node:fs';
import path from 'node:path';
import {
  readQualityPair,
  deriveQualityPair,
  qualityReadingOf,
  type QualityPair,
} from '../apps/worker-ant-desktop/src/main/core/quality-recompute.js';
import {
  qualityLabel,
  qualityPairLabel,
  isSelfAssessedQualityVia,
} from '../apps/worker-ant-desktop/src/main/core/quality-label.js';

import { installTaskDetailSourceRedirect } from './lib/task-detail-src.js';
installTaskDetailSourceRedirect();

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
function eq(actual: unknown, expected: unknown, label: string): void {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  ok(a === e, label, `${a} vs ${e}`);
}
/** 断言双栏的判读三件套（score/gap/verdict）。 */
function pairOf(p: QualityPair): { self: number | null; engine: number | null; gap: number | null; verdict: string } {
  return { self: p.self.score, engine: p.engine.score, gap: p.gap, verdict: p.verdict };
}

const root = path.join(__dirname, '..');
const read = (rel: string): string => fs.readFileSync(path.join(root, rel), 'utf-8');
const MAIN = 'apps/worker-ant-desktop/src/main';
const RECOMPUTE = `${MAIN}/core/quality-recompute.ts`;
const LABEL = `${MAIN}/core/quality-label.ts`;
const NOTICE = `${MAIN}/core/task-notice.ts`;
const BADGES = 'apps/worker-ant-desktop/renderer/src/lib/task-badges.ts';
const DETAIL = 'apps/worker-ant-desktop/renderer/src/pages/TaskDetailPage.tsx';

console.log('C1 六组输入：判读与差值');
{
  // ① 双有：自评 95 / 复算 72（方案 §5 S1-3 的示例值，差 23）
  const both = readQualityPair({ self: { score: 95, via: 'finalize_task' }, engine: { score: 72, via: 'run_close' } });
  eq(pairOf(both), { self: 95, engine: 72, gap: 23, verdict: 'engine_lower' }, '双有 ⇒ gap=23 / 引擎低');
  eq(qualityPairLabel(both), '自评 95/100 / 复算 72/100 · 差 23（引擎低）', '双有文案逐字对齐方案示例');
  // ② 仅自评
  const selfOnly = readQualityPair({ self: { score: 95, via: 'finalize_task' }, engine: null });
  eq(pairOf(selfOnly), { self: 95, engine: null, gap: null, verdict: 'no_engine' }, '仅自评 ⇒ 复算缺 / gap=null');
  // ③ 仅引擎
  const engineOnly = readQualityPair({ self: null, engine: { score: 45, via: 'run_close' } });
  eq(pairOf(engineOnly), { self: null, engine: 45, gap: null, verdict: 'no_self' }, '仅引擎 ⇒ 自评缺 / gap=null');
  // ④ 都无
  const none = readQualityPair({});
  eq(pairOf(none), { self: null, engine: null, gap: null, verdict: 'no_self' }, '都无 ⇒ 全 null');
  // ⑤ gap=0
  const same = readQualityPair({ self: { score: 80, via: 'finalize_task' }, engine: { score: 80, via: 'run_close' } });
  eq(pairOf(same), { self: 80, engine: 80, gap: 0, verdict: 'agree' }, 'gap=0 ⇒ 一致');
  // ⑥ 引擎高于自评
  const higher = readQualityPair({ self: { score: 80, via: 'finalize_task' }, engine: { score: 90, via: 'run_close' } });
  eq(pairOf(higher), { self: 80, engine: 90, gap: -10, verdict: 'engine_higher' }, '引擎高 ⇒ gap=-10 / 引擎高');
}

console.log('C2 缺一即 null（不补 0）+ 文案写「未采集」');
{
  eq(qualityReadingOf({ score: 0 }).score, 0, '0 分是读数，不是缺失');
  eq(qualityReadingOf({ score: Number.NaN }).score, null, 'NaN ⇒ 没读到');
  eq(qualityReadingOf({ score: 120 }).score, null, '越界 120 ⇒ 没读到（不认别的尺）');
  eq(qualityReadingOf({ score: '95' as unknown }).score, null, '字符串 "95" ⇒ 没读到（不转数）');
  const label = qualityPairLabel(readQualityPair({ self: { score: 95, via: 'finalize_task' }, engine: null }));
  ok(label.includes('未采集'), '复算缺 ⇒ 文案含「未采集」', label);
  ok(!label.includes('复算 0'), '复算缺 ⇒ 不写 0 分', label);
  const noneLabel = qualityPairLabel(readQualityPair({}));
  eq(noneLabel, '自评未采集 / 复算未采集', '两侧都缺 ⇒ 全写未采集');
}

console.log('C3 真实标本：自评 95 / 引擎 80（真库 b369cf73，run_close 80 → finalize_task 95）');
{
  const real = deriveQualityPair(
    { score: 95, via: 'finalize_task' },
    { score: 80, via: 'run_close' },
  );
  eq(pairOf(real), { self: 95, engine: 80, gap: 15, verdict: 'engine_lower' }, '真实标本 ⇒ 差 15 / 引擎低');
  eq(qualityPairLabel(real), '自评 95/100 / 复算 80/100 · 差 15（引擎低）', '真实标本文案逐字对齐');
}

console.log('C4 账本身就是引擎写的（单读数不制造假差值）');
{
  const runClose = deriveQualityPair({ score: 80, via: 'run_close' });
  eq(pairOf(runClose), { self: 80, engine: 80, gap: 0, verdict: 'agree' }, 'run_close ⇒ 两侧同值 / 一致');
  const finalizeOnly = deriveQualityPair({ score: 95, via: 'finalize_task' });
  eq(finalizeOnly.verdict, 'no_engine', '只有自评账 ⇒ 复算未采集（不拿自评分冒充复算）');
  const empty = deriveQualityPair(undefined);
  eq(pairOf(empty), { self: null, engine: null, gap: null, verdict: 'no_self' }, '无账 ⇒ 全 null');
}

console.log('C5 旧单栏文案未被破坏（zx_20261118_2 既有断言）');
{
  eq(qualityLabel(95, 'finalize_task'), '自评 95/100', '自评来路文案不变');
  eq(qualityLabel(95, 'run_close'), '质量 95/100', '引擎来路文案不变');
  eq(qualityLabel(95, null), '质量 95/100', '无来路文案不变');
  eq(isSelfAssessedQualityVia('finalize_task'), true, '来路判据不变');
  eq(isSelfAssessedQualityVia('run_close'), false, '来路判据不变（引擎不算自评）');
  const labelSrc = read(LABEL);
  ok(
    labelSrc.includes("return `${isSelfAssessedQualityVia(via) ? '自评' : '质量'} ${score}/100`;"),
    'qualityLabel 函数体逐字未动',
  );
}

console.log('C6 一处真源：口径只在 recompute、措辞只在 label');
{
  const recomputeSrc = read(RECOMPUTE);
  const labelSrc = read(LABEL);
  const defs = recomputeSrc.split('\n').filter((l) => l.includes('export function readQualityPair(')).length;
  eq(defs, 1, 'readQualityPair 只在 quality-recompute.ts 定义一次');
  ok(recomputeSrc.includes('未采集'), 'recompute 里写明「未采集」口径（缺就是缺）');
  ok(!recomputeSrc.includes("'自评 "), 'recompute 不写用户文案（措辞不在口径模块）');
  ok(labelSrc.includes('export function qualityPairLabel'), 'qualityPairLabel 在 quality-label.ts 独立导出');
  ok(!/\bselfScore\s*-/.test(recomputeSrc) && !/\bselfScore\s*-/.test(labelSrc), '无第二处自造差值算式');
}

console.log('C7 三处同引（main 1 处 + renderer 2 处）');
{
  const files = [LABEL, NOTICE, BADGES, DETAIL];
  const hits = files.reduce((n, f) => n + read(f).split('\n').filter((l) => l.includes('qualityPairLabel')).length, 0);
  ok(hits >= 4, 'qualityPairLabel 引用 ≥4（1 定义 + 3 调用）', `命中 ${hits} 行`);
  ok(read(NOTICE).includes("from './quality-recompute.js'"), '通知引 main 侧口径模块');
  ok(read(BADGES).includes('quality-recompute.js'), '列表徽标引 main 侧口径模块');
  ok(read(DETAIL).includes('deriveQualityPair'), '详情页用同一派生入口');
  // 三处都不得自己判 via 后拼"自评"、不得自己算差值
  for (const f of [NOTICE, BADGES, DETAIL]) {
    const src = read(f);
    ok(!src.includes('selfScore - engineScore'), `${path.basename(f)} 无自造差值算式`);
  }
}

console.log(`\n汇总：${pass} 通过 / ${fail} 失败`);
process.exit(fail === 0 ? 0 : 1);
