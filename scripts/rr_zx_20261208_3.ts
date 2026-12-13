/**
 * zx_20261208_3「映」受控回归 —— 验收回显收口当屏即时复现（艾宾浩斯·遗忘曲线）：
 *   通过项显示**所执行命令 + 退出码**；未通过项**失败原文逐字保留**（换行/符号不丢）。
 *
 * 背景（缺陷修复）：zx_20261208_1 方案 §3.2「艾宾浩斯 · 遗忘曲线」一行要求
 *   「验收回显须在任务收口当屏呈现，不留待用户日后翻找；通过项→命令+退出码；未通过项→失败原文逐字保留」，
 *   核实发现未落地：验收载荷的逐条明细只有 `evidence_refs`（run:<id>），未带命令/退出码/输出原文，
 *   界面仅显示 run 编号，需用户事后翻运行时证据表才能核「凭什么通过」——正是遗忘曲线说的「日后翻找」。
 *
 * 修复：
 *   · 后端 `attachCommandEvidence` 在落账时把 `run:<id>` 物化为 {command, exit_code, output_tail} 快照；
 *   · `toCheckItemView` / `toFailedEntry` 把三键带进 `items[]` / `failed[]`；
 *   · 渲染 `TaskAcceptance.tsx`（完成态证据段默认展开 = 收口当屏）通过项显示命令+退出码、未通过项显示输出原文。
 *
 * 纪律：零网络 / 零 electron；只跑真实现（acceptance-check 纯模块）；断言文案不含失败字形。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  attachCommandEvidence,
  buildAcceptanceCheckPayload,
  type AcceptanceCheckItem,
  type EvidenceCommandIndex,
} from '../apps/worker-ant-desktop/src/main/core/acceptance-check.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

let pass = 0;
let fail = 0;
const ok = (cond: boolean, msg: string, extra = ''): void => {
  if (cond) { pass++; console.log(`  PASS ${msg}`); }
  else { fail++; console.log(`  FAIL ${msg}${extra ? ` — ${extra}` : ''}`); }
};
const eq = (a: unknown, b: unknown, msg: string): void => {
  const sa = JSON.stringify(a);
  const sb = JSON.stringify(b);
  ok(sa === sb, msg, `实际=${sa} 期望=${sb}`);
};
const RD = (rel: string): string => fs.readFileSync(path.join(ROOT, rel), 'utf-8');

// ── A 命令证据物化（纯函数，真实现）────────────────────────────────
console.log('\n=== A attachCommandEvidence：run:<id> → 命令/退出码/输出原文 ===');
const commandIndex: EvidenceCommandIndex = {
  own: new Map([
    ['run:ok', { tool: 'bash', command: 'pnpm build', ok: true, exitCode: 0, outputTail: 'build ok' }],
    ['run:bad', { tool: 'bash', command: 'pnpm -C apps/x test', ok: false, exitCode: 1, outputTail: '1 failed\n  ✗ login 用例挂了' }],
  ]),
};
const checks: AcceptanceCheckItem[] = [
  { criterion: '构建命令退出码为 0', passed: true, evidence_refs: ['run:ok'] },
  { criterion: '全部测试通过', passed: false, reason: '有失败', evidence_refs: ['run:bad'] },
  { criterion: '报告包含三节', passed: true, evidence_refs: [] }, // 纯文档判据：无命令
];
const enriched = attachCommandEvidence(checks, commandIndex);
eq(enriched[0]!.command, 'pnpm build', 'A1 通过项绑定执行命令');
eq(enriched[0]!.exit_code, 0, 'A2 通过项带退出码 0');
eq(enriched[1]!.command, 'pnpm -C apps/x test', 'A3 未通过项绑定执行命令');
eq(enriched[1]!.exit_code, 1, 'A4 未通过项带退出码 1');
eq(enriched[1]!.output_tail, '1 failed\n  ✗ login 用例挂了', 'A5 失败原文逐字保留（含换行与符号）');
ok(enriched[2]!.command === undefined && enriched[2]!.exit_code === undefined, 'A6 纯文档判据不强行附加命令（如实不猜）');
ok(attachCommandEvidence(checks, undefined) === checks, 'A7 无命令索引 ⇒ 原样返回同引用（旧调用点行为不变）');

// ── B 载荷落账：items[]/failed[] 携带三键（供收口当屏回显）─────────────
console.log('\n=== B buildAcceptanceCheckPayload：收口当屏可逐条复现 ===');
const payload = buildAcceptanceCheckPayload(enriched);
const itPass = payload.items?.find((i) => i.criterion === '构建命令退出码为 0');
eq([itPass?.command, itPass?.exit_code], ['pnpm build', 0], 'B1 items[] 通过项含 命令+退出码');
const f = payload.failed.find((x) => x.criterion === '全部测试通过');
eq([f?.command, f?.exit_code], ['pnpm -C apps/x test', 1], 'B2 failed[] 未通过项含 命令+退出码');
eq(f?.output_tail, '1 failed\n  ✗ login 用例挂了', 'B3 failed[] 失败原文逐字保留（换行/符号不截断不改写）');
ok(typeof f?.reason === 'string' && f.reason.length > 0, 'B4 failed[] 仍保留判卷理由（原因不丢）');

// ── C 接线在册（源码断言，防"只改一半"）────────────────────────────
console.log('\n=== C 接线在册：判卷落账物化 + 收口当屏渲染 ===');
const execAcc = RD('apps/worker-ant-desktop/src/main/core/exec-acceptance.ts');
ok(execAcc.includes('attachCommandEvidence(enforceEvidenceBoundChecks(bindMatchingCommandEvidence(parsed, commandIndex), evidenceIndex, commandIndex)'),
  'C1 checkAcceptanceCriteria 在落账前物化命令证据');
ok(execAcc.includes("outputTail: r.output_tail ?? ''"), 'C2 命令索引携带运行证据输出尾');
const acc = RD('apps/worker-ant-desktop/renderer/src/components/task/TaskAcceptance.tsx');
ok(acc.includes('退出码'), 'C3 验收块回显退出码');
ok(acc.includes('命令：'), 'C4 验收块回显命令');
ok(acc.includes('输出（原文）'), 'C5 未通过项回显输出原文（逐字）');
ok(acc.includes('id="acceptance-check"'), 'C6 收口当屏锚点仍在（横幅「查看验收块」可滚达）');
const useAcc = RD('apps/worker-ant-desktop/renderer/src/hooks/useAcceptanceView.ts');
ok(useAcc.includes('acceptance_check'), 'C7 验收账经 useAcceptanceView 派生（回显数据源在册）');

console.log(`\n${fail === 0 ? 'PASS' : 'FAIL'} rr_zx_20261208_3: ${pass} 通过 / ${fail} 失败\n`);
process.exit(fail === 0 ? 0 : 1);
