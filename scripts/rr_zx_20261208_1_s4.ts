/**
 * rr_zx_20261208_1_s4 —— 里程碑 S4「让『通过』可复核：verify_cmds 强制 + 验收回显」的受控回归。
 *
 * 方案：`plans/improve/zx_20261208_1.md` §5 S4。
 * 病灶（方案原文）：`self-evolve.ts` 自认「未绑命令 ⇒ 视为通过」——回归门等于不存在，
 *   于是每个 `applied` 都答不出「凭什么通过」（P5 留痕可复核 / P1 不静默通过）。
 *
 * 纪律（承 rr_zx_20261208_1_s1 / rr_zx_20261204_11_c1）：
 *   · **能 import 真值就不猜文本**：词表、判定、闭环、判据解析全部走真函数；
 *   · 只有「跨文件同步」这类事实才读源码文本（筛选/计数/文案三处 + 回显落点）；
 *   · 断言文案不含失败字形（`pnpm rr:all` 汇总器按字形计数）。
 *
 * 本套件守五件事：
 *   A 词表：新增第七态 `unverified`（位置在 `applied` 之后），且实现里**没有**默认通过分支；
 *   B 落账：无 `verify_cmds` ⇒ `unverified`（不是 `applied`，也不是 `failed`）；有命令跑过 ⇒ `applied` + 实跑证据；跑失败 ⇒ `rolled_back`；
 *   C 闭环：没命令 ⇒ 缺 `verify_cmds`；有命令没跑 ⇒ 缺 `verify_evidence`（两种缺件不同名）；
 *   D 判据原文优先：`criterionCommandOf` 从判据里取命令原文，运行/执行证据要求以原文为准；
 *   E 三处同步：筛选（quarantine / impact / rollback 迁移）、计数（digest）、文案（Dashboard）+ 回显（TaskDetailPage 含 exit_code）。
 */
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  SELF_EVOLVE_STATUSES,
  ensureSelfEvolveTable,
  recordProposal,
  decideProposal,
  markUnverifiedIfNoVerifyCmds,
  verifyAppliedProposal,
  closureOf,
  type SelfEvolveProposal,
} from '../apps/worker-ant-desktop/src/main/core/self-evolve.js';
import {
  criterionCommandOf,
  criterionNeedsRuntime,
  criterionNeedsExecutionResult,
} from '../apps/worker-ant-desktop/src/main/core/acceptance-check.js';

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
const CORE = 'apps/worker-ant-desktop/src/main/core';
const RENDERER = 'apps/worker-ant-desktop/renderer/src';

function makeDb(): any {
  const db = new DatabaseSync(':memory:') as any;
  db.exec('CREATE TABLE IF NOT EXISTS wa_settings (key TEXT PRIMARY KEY, value TEXT, updated_at TEXT)');
  ensureSelfEvolveTable(db);
  return db;
}
function rowOf(db: any, id: string): SelfEvolveProposal {
  return db.prepare('SELECT * FROM wa_self_evolve_proposals WHERE id = ?').get(id) as SelfEvolveProposal;
}

// ── A 词表与「无默认通过」 ────────────────────────────────────────────
function groupA(): void {
  console.log('\n=== A 词表七态 + 实现里没有默认通过分支 ===');
  const iApplied = SELF_EVOLVE_STATUSES.indexOf('applied');
  const iUnverified = SELF_EVOLVE_STATUSES.indexOf('unverified');
  ok(iUnverified >= 0, 'A1 词表含 unverified（第七态）');
  ok(iUnverified === iApplied + 1, 'A2 unverified 紧接 applied（观感按「离生效多远」排序）', `applied@${iApplied} unverified@${iUnverified}`);

  const src = read(`${CORE}/self-evolve.ts`);
  // 旧兜底的真实形状：`if (cmds.length === 0) return { ok: true, status: 'applied' };`
  ok(!/cmds\.length === 0\)\s*return\s*\{\s*ok:\s*true/.test(src), 'A3 无「空命令 ⇒ 直接 ok:true」的实现分支');
  ok(/cmds\.length === 0\)\s*\{[\s\S]{0,200}markUnverifiedIfNoVerifyCmds/.test(src), 'A4 空命令改走 markUnverifiedIfNoVerifyCmds');
  ok(src.includes("status = 'unverified'"), 'A5 落账语句真的把状态写成 unverified');
}

// ── B 落账三出口 ──────────────────────────────────────────────────────
async function groupB(): Promise<void> {
  console.log('\n=== B 无命令 ⇒ unverified；有命令跑过 ⇒ applied；跑失败 ⇒ rolled_back ===');
  const db = makeDb();
  // B-1 无 verify_cmds 的提案（历史生产者的形状）
  const r1 = recordProposal(db, { kind: 'rule', target: 'self_rules.s4_no_cmd', payload: { text: '规则：先看证据' }, requireCounter: false, source: 'rr' });
  ok(r1.ok, 'B1 提案落账');
  const id1 = (r1 as { id: string }).id;
  const d1 = decideProposal(db, { id: id1, decision: 'approve', by: 'rr' });
  eq(d1.status, 'applied', 'B2 批准后先生效（应用器真改世界）');

  const st1 = markUnverifiedIfNoVerifyCmds(db, id1);
  eq(st1, 'unverified', 'B3 无校验命令 ⇒ 落 unverified（不是 applied）');
  eq(rowOf(db, id1).status, 'unverified', 'B4 库上状态确为 unverified');
  ok(String(rowOf(db, id1).apply_result ?? '').includes('未绑校验命令'), 'B5 apply_result 写明原因（可见留痕）',
    String(rowOf(db, id1).apply_result ?? ''));
  eq(markUnverifiedIfNoVerifyCmds(db, id1), null, 'B6 幂等：已 unverified 再调不动状态');

  // B-2 verifyAppliedProposal 的空命令出口（用一条**仍在 applied** 的新提案来测：
  //   已落 unverified 的行会被该函数的「只处理 applied」守卫挡掉，那是另一件事）
  const r4 = recordProposal(db, { kind: 'rule', target: 'self_rules.s4_verify_none', payload: { text: '规则：空命令也要有说法' }, requireCounter: false, source: 'rr' });
  const id4 = (r4 as { id: string }).id;
  decideProposal(db, { id: id4, decision: 'approve', by: 'rr' });
  const vr1 = await verifyAppliedProposal(db, id4, async () => ({ ok: true }));
  eq([vr1.ok, vr1.status], [false, 'unverified'], 'B7 verifyAppliedProposal 空命令出口不再返回 ok');
  eq(rowOf(db, id4).status, 'unverified', 'B7b 该出口把库上状态也落成 unverified');

  // B-3 闭环缺件与 failed 区分：没命令 ⇒ 缺 verify_cmds
  const c1 = closureOf(rowOf(db, id1));
  eq(c1.state, 'open', 'B8 无命令的提案一律开环');
  ok(c1.missing.includes('verify_cmds'), 'B9 缺件名为 verify_cmds（未验证）', c1.missing.join(','));

  // B-4 unverified 仍可回滚（它已生效过，缺的是证据不是效果）
  const rb = decideProposal(db, { id: id1, decision: 'rollback', by: 'rr' });
  ok(rb.ok, 'B10 unverified 可回滚（生效过就能退）', String(rb.reason ?? rb.detail ?? ''));
  eq(rowOf(db, id1).status, 'rolled_back', 'B11 回滚后状态 rolled_back');

  // B-5 有命令 + 跑过 ⇒ applied，且落「回归门通过」实跑证据
  const r2 = recordProposal(db, { kind: 'rule', target: 'self_rules.s4_cmd', payload: { text: '规则：带回归门' }, verifyCmds: ['scripts/rr_x.ts'], requireCounter: false, source: 'rr' });
  const id2 = (r2 as { id: string }).id;
  decideProposal(db, { id: id2, decision: 'approve', by: 'rr' });
  const vr2 = await verifyAppliedProposal(db, id2, async () => ({ ok: true }));
  eq([vr2.ok, vr2.status], [true, 'applied'], 'B12 有命令且跑过 ⇒ applied（通过有据）');
  ok(String(rowOf(db, id2).apply_result ?? '').includes('回归门通过'), 'B13 apply_result 落「回归门通过：<命令>」');
  ok(!closureOf(rowOf(db, id2)).missing.includes('verify_evidence'), 'B14 有实跑证据 ⇒ 不缺口径');

  // B-6 有命令但跑失败 ⇒ rolled_back + 失败原文
  const r3 = recordProposal(db, { kind: 'rule', target: 'self_rules.s4_fail', payload: { text: '规则：跑会红' }, verifyCmds: ['scripts/rr_x.ts'], requireCounter: false, source: 'rr' });
  const id3 = (r3 as { id: string }).id;
  decideProposal(db, { id: id3, decision: 'approve', by: 'rr' });
  const vr3 = await verifyAppliedProposal(db, id3, async () => ({ ok: false, failedCmd: 'scripts/rr_x.ts', tail: 'boom' }));
  eq([vr3.ok, vr3.status], [false, 'rolled_back'], 'B15 跑失败 ⇒ rolled_back（与 unverified 分属两件事）');
  ok(String(rowOf(db, id3).apply_result ?? '').includes('回归门失败：scripts/rr_x.ts'), 'B16 失败原文逐字留痕');
}

// ── C 闭环：两种缺件不同名 ────────────────────────────────────────────
function groupC(): void {
  console.log('\n=== C 闭环缺件：verify_cmds（没命令）vs verify_evidence（没跑） ===');
  const base = {
    id: 'p1', kind: 'rule', target: 'self_rules.x', status: 'applied', source: 'rr',
    counter_evidence: 'assert: 批准后 wa_skills 仍为空 ⇒ 应用器没落库', counter_kind: 'assert', counter_required: 1,
    rollback_point: JSON.stringify({ setting_key: 'agent.self_rules', previous: null }),
  } as unknown as SelfEvolveProposal;
  const noCmd = closureOf({ ...base, payload_json: JSON.stringify({ text: 'x' }), apply_result: '已应用' } as SelfEvolveProposal);
  ok(noCmd.missing.includes('verify_cmds'), 'C1 没绑命令 ⇒ 缺 verify_cmds', noCmd.missing.join(','));
  const notRun = closureOf({ ...base, payload_json: JSON.stringify({ text: 'x', verify_cmds: ['scripts/rr_x.ts'] }), apply_result: '已应用' } as SelfEvolveProposal);
  ok(notRun.missing.includes('verify_evidence'), 'C2 有命令没跑 ⇒ 缺 verify_evidence', notRun.missing.join(','));
  ok(!notRun.missing.includes('verify_cmds'), 'C3 两种缺件不混名');
  ok(noCmd.text.includes('未绑校验命令'), 'C4 人话点名「未绑校验命令 ⇒ 未验证」', noCmd.text);
}

// ── D 判据原文优先 ────────────────────────────────────────────────────
function groupD(): void {
  console.log('\n=== D《管子》「法者，程式也」：命令原文优先于自然语言 ===');
  eq(criterionCommandOf('python3 -c "import py_compile; py_compile.compile(\'a.py\')"')?.split(' ')[0], 'python3', 'D1 认出 python3 -c 原文');
  eq(criterionCommandOf('1) `grep -n "unverified" apps/x.ts` 期望 ≥1'), 'grep -n "unverified" apps/x.ts', 'D2 从列表标记+反引号里取出命令原文');
  eq(criterionCommandOf('报告包含三节'), null, 'D3 纯自然语言 ⇒ 无命令原文（不猜）');
  eq(criterionNeedsRuntime('报告包含三节'), false, 'D4 纯文档判据不因没有运行记录被降级');
  eq(criterionNeedsRuntime('`grep -c "^### S" plans/x.md`'), true, 'D5 有命令原文 ⇒ 必须运行证据（不看措辞）');
  eq(criterionNeedsExecutionResult('`python3 -c "import py_compile"`'), true, 'D6 执行类原文 ⇒ 要求执行证据');
  eq(criterionNeedsExecutionResult('`grep -n x f`'), false, 'D7 只读原文不强行升级为「执行类」（grep 不证明跑过）');
}

// ── E 筛选 / 计数 / 文案 三处 + 回显 ──────────────────────────────────
function groupE(): void {
  console.log('\n=== E 三处同步 + 回显落点 ===');
  const quarantine = read(`${CORE}/self-evolve-quarantine.ts`);
  ok(/status IN \('applied','unverified'\)/.test(quarantine), 'E1 筛选①：自动隔离候选含 unverified');
  const impact = read(`${CORE}/self-evolve-impact.ts`);
  eq((impact.match(/status !== 'unverified'/g) ?? []).length, 2, 'E2 筛选②：ruleProposalImpact 与 proposalImpact 两道门槛同尺');
  eq((impact.match(/'unverified'/g) ?? []).length >= 3, true, 'E3 影响计算三处同尺（rule / proposalImpact / SQL）');
  const digest = read(`${CORE}/self-evolve-digest.ts`);
  ok(digest.includes("unverified: one('unverified')") && digest.includes('unverified: number'), 'E4 计数：digest 单列 unverified（不混进 applied）');
  const dash = read(`${RENDERER}/pages/DashboardPage.tsx`);
  ok(/unverified:\s*\{\s*label:\s*'未验证（未绑校验命令）'/.test(dash), 'E5 文案：观感表穷举态名');
  ok(dash.includes("p.status === 'unverified'"), 'E6 文案：未验证态在详情里说明「未绑校验命令」');
  ok(/\(p\.status === 'applied' \|\| p\.status === 'unverified'\)/.test(dash), 'E7 筛选③：回滚按钮对 unverified 也开');
  const ipc = read('apps/worker-ant-desktop/src/main/ipc/admin.ipc.ts');
  ok(ipc.includes('markUnverifiedIfNoVerifyCmds'), 'E8 接线：人工闸批准后补落 unverified');
  const detail = read(`${RENDERER}/pages/TaskDetailPage.tsx`);
  ok(detail.includes('AcceptanceEcho') && detail.includes('exit_code'), 'E9 回显：任务详情页当屏显示命令 + 退出码');
  const inbox = read(`${RENDERER}/pages/InboxPage.tsx`);
  eq((inbox.match(/p\.status === 'unverified' \? '未验证'/g) ?? []).length, 2, 'E10 文案：待办中心两处提案清单都认得「未验证」');
  const ops = read(`${RENDERER}/pages/OpsPage.tsx`);
  ok(ops.includes('unverified') && ops.includes('未验证'), 'E11 计数上屏：运维页把「未验证」单列（不混进已生效）');
  const trust = read(`${RENDERER}/lib/trust-claims.ts`);
  ok(trust.includes("p.status === 'unverified'") && trust.includes('未验证'), 'E12 证据行：台账计数含未验证（不留一个看不见的状态）');
}

(async () => {
  groupA();
  await groupB();
  groupC();
  groupD();
  groupE();
  console.log(`\n结果：${pass} 通过 / ${fail} 失败`);
  if (fail > 0) process.exit(1);
})();
