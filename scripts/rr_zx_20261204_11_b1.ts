/**
 * rr_zx_20261204_11_b1 —— 批次 B「压缩 shadow 账可见」的受控回归。
 *
 * 方案：`plans/improve/zx_20261204_11.md` §二 批次 B。
 * 基线（B3）：`context_json.context_compress` 只有写口，全仓无读模型/界面消费。
 *
 * 本套件守四件事：
 *   A 校验：坏形状 ⇒ null（不补 0、不画半份账）；
 *   B 口径：只报字符、不报百分比；shadow 明写「模型输入未改动」，on 明写「可按句柄取回」；
 *   C 省账：只有 folded < raw 才算省；on 的 applied < compressed 如实说；
 *   D 接线：task:get 真回传、详情页真消费、账组件真渲染。
 */
import fs from 'node:fs';
import path from 'node:path';
import {
  contextCompressSavedChars,
  contextCompressSummary,
  sanitizeContextCompressStats,
  type ContextCompressStatsView,
} from '../apps/worker-ant-desktop/src/main/core/context-compress-view.js';

import { installTaskDetailSourceRedirect } from './lib/task-detail-src.js';
installTaskDetailSourceRedirect();

let pass = 0;
let fail = 0;
function ok(cond: boolean, label: string, detail?: string): void {
  if (cond) { pass++; console.log(`  ok ${label}${detail ? ` — ${detail}` : ''}`); }
  else { fail++; console.error(`  FAIL ${label}${detail ? ` — ${detail}` : ''}`); }
}
function eq(actual: unknown, expect: unknown, label: string): void {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expect);
  ok(a === e, label, `${a} vs ${e}`);
}
const ROOT = path.join(__dirname, '..');
const read = (p: string): string => fs.readFileSync(path.join(ROOT, p), 'utf-8');

function stats(over: Partial<ContextCompressStatsView> = {}): ContextCompressStatsView {
  return {
    mode: 'shadow',
    messages: 10,
    attempted: 3,
    compressed: 2,
    applied: 0,
    rawChars: 10_000,
    foldedChars: 4_000,
    ...over,
  };
}

// ── A 校验 ────────────────────────────────────────────────────────────
function groupA(): void {
  console.log('\n=== A 账形状校验 ===');
  eq(sanitizeContextCompressStats(null), null, 'A1 null ⇒ null');
  eq(sanitizeContextCompressStats('x'), null, 'A2 非对象 ⇒ null');
  eq(sanitizeContextCompressStats({ mode: 'bogus' }), null, 'A3 未知 mode ⇒ null');
  eq(sanitizeContextCompressStats({ mode: 'shadow', messages: 1 }), null, 'A4 缺字段 ⇒ null（不补 0）');
  eq(sanitizeContextCompressStats({ ...stats(), attempted: -1 }), null, 'A5 负计数 ⇒ null');
  eq(sanitizeContextCompressStats({ ...stats(), rawChars: 'abc' }), null, 'A6 非数 ⇒ null');
  eq(sanitizeContextCompressStats(stats()), stats(), 'A7 合法形状逐字保留');
  eq(sanitizeContextCompressStats({ ...stats(), messages: 3.9 }).messages, 3, 'A8 小数计数取整（仍是非负整数）');
}

// ── B 口径 ────────────────────────────────────────────────────────────
function groupB(): void {
  console.log('\n=== B 人话口径：字符、无百分比、shadow/on 分清 ===');
  const shadow = contextCompressSummary(stats());
  ok(shadow.text.includes('只记账') && shadow.text.includes('模型输入未改动'), 'B1 shadow：只记账 + 未改动模型输入', shadow.text);
  ok(shadow.text.includes('若开启少 6000 字'), 'B2 shadow：把折叠值说成「若开启少 N 字」', shadow.text);
  ok(!shadow.text.includes('%'), 'B3 shadow：不报百分比');

  const on = contextCompressSummary(stats({ mode: 'on', applied: 2 }));
  ok(on.text.includes('已生效') && on.text.includes('可按句柄取回'), 'B4 on：已生效 + 原文可取回', on.text);
  eq(on.tone, 'ok', 'B5 on：tone=ok');

  const off = contextCompressSummary(stats({ mode: 'off', attempted: 0, compressed: 0, applied: 0 }));
  ok(off.text.includes('关闭') && off.text.includes('未处理'), 'B6 off：明说未处理', off.text);

  const none = contextCompressSummary(stats({ attempted: 0, compressed: 0, applied: 0 }));
  ok(none.text.includes('没有可压缩'), 'B7 attempted=0：说清没有可压内容', none.text);

  const miss = contextCompressSummary(stats({ compressed: 0, applied: 0 }));
  ok(miss.text.includes('扫描 3 条') && miss.text.includes('未命中可折类型'), 'B8 扫了但没命中：如实说', miss.text);

  const partial = contextCompressSummary(stats({ mode: 'on', compressed: 2, applied: 1 }));
  ok(partial.text.includes('仅 1 / 2 条实际替换') && partial.text.includes('原文照旧'), 'B9 on 部分落盘：如实说未替换的', partial.text);
  ok(!partial.text.includes('少 6000 字'), 'B9b on 部分落盘：不把未替换的算成省下的', partial.text);
  const noneApplied = contextCompressSummary(stats({ mode: 'on', compressed: 2, applied: 0, foldedChars: 0 }));
  ok(noneApplied.text.includes('0 条实际替换') && noneApplied.text.includes('不报省账'), 'B10 on 全部未替换：不报省账', noneApplied.text);
  ok(!noneApplied.text.includes('少 10000 字'), 'B10b on 全部未替换：不报「少原文那么多」', noneApplied.text);
}

// ── C 省账 ────────────────────────────────────────────────────────────
function groupC(): void {
  console.log('\n=== C 省账只在真的更短时为正 ===');
  eq(contextCompressSavedChars(stats()), 6_000, 'C1 raw 10000 / folded 4000 ⇒ 6000');
  eq(contextCompressSavedChars(stats({ compressed: 0 })), 0, 'C2 无可折 ⇒ 0');
  eq(contextCompressSavedChars(stats({ rawChars: 1000, foldedChars: 1000 })), 0, 'C3 不更短 ⇒ 0');
  eq(contextCompressSavedChars(stats({ rawChars: 1000, foldedChars: 2000 })), 0, 'C4 更大 ⇒ 0（不吹）');
  const notShorter = contextCompressSummary(stats({ mode: 'on', applied: 2, rawChars: 1000, foldedChars: 2000 }));
  ok(notShorter.text.includes('并不更短') && notShorter.text.includes('原文照旧'), 'C5 不更短时文案不认省', notShorter.text);
}

// ── D 接线 ────────────────────────────────────────────────────────────
function groupD(): void {
  console.log('\n=== D 接线：task:get / 详情页 / 账组件 ===');
  const ipc = read('apps/worker-ant-desktop/src/main/ipc/project.ipc.ts');
  ok(ipc.includes('sanitizeContextCompressStats(ctxObj ? ctxObj.context_compress : undefined)'), 'D1 task:get 真回传（走零依赖校验）');
  ok(ipc.includes('contextCompress:'), 'D2 返回键名 = contextCompress');

  const page = read('apps/worker-ant-desktop/renderer/src/pages/TaskDetailPage.tsx');
  ok(page.includes('setContextCompress(d.contextCompress ?? null)'), 'D3 详情页收账（缺键 ⇒ null）');
  ok(page.includes('compress={contextCompress}'), 'D4 详情页把账传给账组件');

  const card = read('apps/worker-ant-desktop/renderer/src/components/task/TaskContextLedger.tsx');
  ok(card.includes('contextCompressSummary(compress)'), 'D5 账组件调唯一摘要口');
  ok(card.includes('确定性压缩'), 'D6 账组件真的渲染这一行');

  const view = read('apps/worker-ant-desktop/src/main/core/context-compress-view.ts');
  ok(!view.includes('import '), 'D7 读侧零 import（renderer 可直引）');
  ok(!view.includes('%') && !view.includes('formatTokens') && !view.includes('/ 4'), 'D8 读侧不报百分比 / 不另造 token 换算');
  const wire = read('apps/worker-ant-desktop/src/main/core/context-compress-wire.ts');
  ok(wire.includes("from './context-compress-view.js'") && wire.includes('ContextCompressStatsView'), 'D9 写侧复用同一形状（不另定义）');
}

groupA();
groupB();
groupC();
groupD();
console.log(`\n[rr_zx_20261204_11_b1] ${pass} passed, ${fail} failed`);
process.exit(fail === 0 ? 0 : 1);
