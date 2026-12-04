/**
 * rr_zx_20261204_10_b1 —— S5「S8 反例闭环补完」的受控回归。
 *
 * 触发来源：`plans/improve/zx_20261204_10.md` §6 S5。
 * 基线（真库/源码实测）：
 *   · Dashboard 只 import 了 `closureOf`/`validateCounterEvidence`/`counterDrafts`，提案表 JSX 未使用；
 *   · Inbox 批准按钮不传 `counterEvidence`；
 *   · `self-evolve-scan.ts` 8 个生产者都没传 `requireCounter: true`；
 *   · `self-evolve-propose-job.ts` 的 JSON 契约与解析都不收反例。
 *
 * 本套件守六件事：
 *   A 反例格式：可观测前缀 + 正文 ≥8 字；空话/空串被拒
 *   B 必填闸：新提案缺反例不得批准；历史行不追溯；批准时可当场补写
 *   C 闭环判定：三段 + 回归门实跑证据齐 ⇒ closed；缺任一 ⇒ open 且 missing 精确
 *   D 生产者：审计线 8 处一律 requireCounter；模型提示词/解析接收反例
 *   E 界面：Dashboard 三段可见 + 反例输入；Inbox 也能输入；回滚按钮按 rollback_point 禁用
 *   F 读模型：Inbox 提案带出 counter_required/evidence/kind
 */
import fs from 'node:fs';
import path from 'node:path';
import {
  validateCounterEvidence,
  counterGateOf,
  closureOf,
  type SelfEvolveProposal,
} from '../apps/worker-ant-desktop/src/main/core/self-evolve.js';
import { parseCandidateAnswer } from '../apps/worker-ant-desktop/src/main/core/self-evolve-propose-job.js';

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
const GOOD = 'assert: 批准后 wa_skills 仍为空 ⇒ 说明应用器没落库';

function groupA(): void {
  const good = validateCounterEvidence(GOOD);
  eq(good.ok, true, 'A1 合格反例通过');
  eq(good.ok ? good.kind : '', 'assert', 'A2 前缀推出 kind');
  for (const [text, reason] of [
    ['', 'empty'],
    ['注意观察效果', 'missing_prefix'],
    ['assert: 短', 'too_short'],
  ] as const) {
    const v = validateCounterEvidence(text);
    eq(v.ok, false, `A3 拒收「${text || '空串'}」`);
    eq(v.ok ? '' : v.reason, reason, `A4 原因码 ${reason}`);
  }
}

function groupB(): void {
  const req = { counter_required: 1, counter_evidence: null };
  const open = counterGateOf(req);
  eq(open.ok, false, 'B1 新提案缺反例不得批准');
  eq(open.reason, 'counter_evidence_required', 'B2 原因码 counter_evidence_required');
  ok((open.detail ?? '').includes('缺反例'), 'B3 人话说明缺什么', open.detail);

  const filled = counterGateOf(req, GOOD);
  eq(filled.ok, true, 'B4 批准时当场补写合格反例可通过');
  eq(filled.kind, 'assert', 'B5 补写的 kind 一并回传');

  const historical = counterGateOf({ counter_required: 0, counter_evidence: null });
  eq(historical.ok, true, 'B6 历史行（counter_required=0）不追溯');

  const bad = counterGateOf(req, '注意观察效果');
  eq(bad.ok, false, 'B7 空话不得批准');
  ok(String(bad.reason).startsWith('counter_evidence_'), 'B8 原因码指向反例问题', bad.reason);
}

function baseRow(): SelfEvolveProposal {
  return {
    id: 'p1', kind: 'rule', target: 'self_rules.x', status: 'applied', source: 'rr',
    payload_json: JSON.stringify({ text: '规则正文', verify_cmds: ['scripts/rr_x.ts'] }),
    counter_evidence: GOOD, counter_kind: 'assert', counter_required: 1,
    rollback_point: JSON.stringify({ key: 'v', old: 1 }),
    apply_result: '回归门通过：scripts/rr_x.ts 0 失败',
  } as SelfEvolveProposal;
}
function groupC(): void {
  const closed = closureOf(baseRow());
  eq(closed.state, 'closed', 'C1 三段 + 回归门证据齐 ⇒ closed');
  eq(closed.missing, [], 'C2 闭环无缺件');

  for (const [patch, missing] of [
    [{ payload_json: '{}' }, 'payload'],
    [{ counter_evidence: '' }, 'counter_evidence'],
    [{ rollback_point: '' }, 'rollback_point'],
    [{ apply_result: '' }, 'verify_evidence'],
  ] as const) {
    const v = closureOf({ ...baseRow(), ...patch } as SelfEvolveProposal);
    eq(v.state, 'open', `C3 缺 ${missing} ⇒ open`);
    ok(v.missing.includes(missing), `C4 missing 精确含 ${missing}`, v.missing.join(','));
  }
  const noRollback = closureOf({ ...baseRow(), rollback_point: '', payload_json: JSON.stringify({ text: 'x', no_rollback: true, verify_cmds: ['scripts/rr_x.ts'] }) } as SelfEvolveProposal);
  eq(noRollback.state, 'closed', 'C5 显式 no_rollback 标记可代替回滚点');
}

function groupD(): void {
  const scan = read('apps/worker-ant-desktop/src/main/core/self-evolve-scan.ts');
  const calls = (scan.match(/recordProposal\(/g) ?? []).length;
  const req = (scan.match(/requireCounter:\s*true/g) ?? []).length;
  ok(calls >= 7, 'D1 审计线生产者 ≥7 处', String(calls));
  eq(req, calls, 'D2 每处生产者都传 requireCounter: true（不多不少）');

  const job = read('apps/worker-ant-desktop/src/main/core/self-evolve-propose-job.ts');
  ok(job.includes('counter_evidence'), 'D3 模型提示词/契约含 counter_evidence');
  const parsed = parseCandidateAnswer(JSON.stringify({
    proposals: [{
      kind: 'rule', target: 'self_rules.model', text: '模型给的规则', note: 'n',
      counter_evidence: GOOD, verify_cmds: ['scripts/rr_x.ts'],
    }],
  }));
  eq(parsed.candidates.length, 1, 'D4 模型回答可解析出候选');
  eq(parsed.candidates[0]?.counterEvidence, GOOD, 'D5 解析保留 counter_evidence');
}

function groupE(): void {
  const dash = read('apps/worker-ant-desktop/renderer/src/pages/DashboardPage.tsx');
  ok(dash.includes('closureOf(') && dash.includes('counterDrafts'), 'E1 Dashboard 用闭环判定与反例草稿');
  ok(dash.includes('ProposalCounterInput'), 'E2a Dashboard 用共享反例输入组件');
  const counterInput = read('apps/worker-ant-desktop/renderer/src/components/task/ProposalCounterInput.tsx');
  ok((counterInput.match(/<textarea/g) ?? []).length === 1, 'E2b 共享组件是唯一输入口（恰一处 textarea）');
  ok(counterInput.includes('validateCounterEvidence') && counterInput.includes('格式合格'), 'E2c 共享组件用同一校验判据与同一文案');
  eq((dash.match(/<textarea/g) ?? []).length, 0, 'E2d Dashboard 不再自带第二份 textarea');
  ok(/handleProposalDecide\(p\.id,\s*'approve',\s*'批准',\s*counterDrafts\[p\.id\]\)/.test(dash), 'E3a 批准按钮把反例草稿交给决策函数');
  ok(/selfEvolveDecide\(id,\s*decision,\s*undefined,\s*counterEvidence\)/.test(dash), 'E3b 决策函数把反例真正传给主进程（不是只到 UI）');
  ok(/disabled=\{[^}]*!p\.rollback_point/.test(dash), 'E4 无回滚点时回滚按钮禁用');
  ok(dash.includes('未记录回滚点'), 'E5 禁用理由可见');

  const inbox = read('apps/worker-ant-desktop/renderer/src/pages/InboxPage.tsx');
  ok(/counterDrafts\[p\.id\]/.test(inbox), 'E6 Inbox 批准也能带反例');
  ok(/setCounterDrafts/.test(inbox), 'E7 Inbox 有反例草稿状态');
  ok(inbox.includes('ProposalCounterInput'), 'E7b Inbox 用同一个共享组件（两处一套文案）');
  eq((inbox.match(/<textarea/g) ?? []).length, 0, 'E7c Inbox 不再自带第二份 textarea');

  // 反例：面板里不许再有未被使用的死 import（plan §6 S5 判据 8 / 复核 finding 6）。
  ok(!dash.includes('CLOSURE_MISSING_LABEL') && !dash.includes('COUNTER_EVIDENCE_KINDS') && !dash.includes('validateCounterEvidence'),
    'E9 Dashboard 无 S8 死 import（符号只在共享组件里用）');

  const inboxCore = read('apps/worker-ant-desktop/src/main/core/knowledge-inbox.ts');
  ok(/counter_required/.test(inboxCore) && /counter_evidence/.test(inboxCore) && /counter_kind/.test(inboxCore), 'E8 Inbox 读模型带出反例三字段');
}

function main(): void {
  console.log('\n=== zx_20261204_10 S5 · S8 反例闭环补完 ===');
  groupA();
  groupB();
  groupC();
  groupD();
  groupE();
  console.log(`\n${fail === 0 ? 'PASS' : 'FAIL'} rr_zx_20261204_10_b1: ${pass} 通过 / ${fail} 失败\n`);
  process.exit(fail === 0 ? 0 : 1);
}

main();
