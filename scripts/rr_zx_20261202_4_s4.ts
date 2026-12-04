/**
 * zx_20261202_1 S4 受控复跑 —— 「跨节点验收·裁决·降级」。
 *
 * 覆盖方案 §4.2.2（契约六件 / 七态状态机 / 硬规则三条）、§4.2.3（三类失败三种出路 / 账本要求）、
 * §5 S4 段的四条可机检验收：
 *   F1 契约六件：齐备通过；**逐一删一件**各 1 次 ⇒ `missing` 恰含该件；验收写成"看着不错"⇒ 不可机检；
 *   F2 七态：集合与方案逐字一致（长度 7）；合法迁移逐条 `true`；`draft→accepted` / `accepted→running`
 *      等非法迁移给 `E_ILLEGAL_TRANSITION`（不静默）；
 *   F3 **远端假完成必被拒**（方案验收② 核心）：`done` 但验收不过 ⇒ 非 accepted 且带 `E_RECEIPT_REJECTED`；
 *      `acceptance.ok=true` 但 CAS 未命中 ⇒ 停 `submitted`；
 *   F4 三类失败 → 三种出路（含"权限/环境不足不进入 running"）；
 *   F5 裁决账：谁验的 / 依据 / 证据 任一缺 ⇒ 判 accepted 被拒；
 *   F6 事件溯源：每次迁移条目六字段齐备，非法迁移不产条目；
 *   F7 真接线：`collab-dispatch.ts` 真调 `validateDispatchContract(`、`node-remote-driver.ts` 真调
 *      `remoteDoneToLocal(`；`dispatch-preview.ts` **未被本里程碑碰过**（不含契约/裁决字样）。
 *
 * 纪律（承 CLAUDE.md / S3 rr 手法）：
 *   · 直引**生产函数**（被删/改名即编译期失败），不复制实现；
 *   · 断言文案与详情串**不含失败字形**（`pnpm rr:all` 汇总器按字形计数）；
 *   · `checkBuildPins(ok)` 不传 `distDir`（本轮不做 tsup 前置）。
 */
import fs from 'node:fs';
import path from 'node:path';
import { checkBuildPins } from './lib/rr-pins.js';
import {
  DISPATCH_CONTRACT_FIELDS,
  contractFromTask,
  describeContractValidation,
  isMachineCheckableCriterion,
  machineCheckableLines,
  missingContractText,
  validateDispatchContract,
  type DispatchContract,
} from '../apps/worker-ant-desktop/src/main/core/dispatch-contract.js';
import {
  DISPATCH_ALL_STATES,
  DISPATCH_SIDE_STATES,
  DISPATCH_STATES,
  STATE_TRANSITIONS,
  buildTransitionEntry,
  canTransition,
  degradeReasonText,
  isDispatchState,
  judgeAcceptedVerdict,
  nextState,
  recordTransition,
  remoteDoneToLocal,
  routeFailure,
  settleRemoteDone,
  verifyReceipt,
  type DispatchStateAny,
  type VerdictRecord,
} from '../apps/worker-ant-desktop/src/main/core/dispatch-verdict.js';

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

const root = path.join(__dirname, '..');
const CORE = path.join(root, 'apps/worker-ant-desktop/src/main/core');
const AT = '2026-12-02T10:00:00.000Z';

// ── 标本构造器 ────────────────────────────────────────────────────────

/** 六件齐备的契约标本（验收标准写成**可机检**的两行：命令 + 判据）。 */
function fullContract(): DispatchContract {
  return {
    inputs: '仓库 /Users/x/proj（main 分支）· 上游摘要见 context_json.upstream',
    deliverable_format: '成果登记 + 文件 `src/a.ts`',
    acceptance: '命令 `pnpm --filter @worker-ant/desktop typecheck` 退出码为 0\n产出文件 `src/a.ts` 存在且非空',
    deadline_at: '2026-12-03T00:00:00.000Z',
    permission_scope: '限本仓只读 + 可执行 pnpm 脚本',
    receipt_via: 'ans-dispatch-result（node-request 回执）',
  };
}

/** 裁决账标本（三件齐备）。 */
function fullVerdict(over: Partial<VerdictRecord> = {}): VerdictRecord {
  return {
    task_id: 't-s4',
    verdict: 'accepted',
    verified_by: 'acceptance-check（回执自洽核对）',
    basis: '回执 verdict=passed；验收 ok=true；CAS ok=true',
    evidence_ref: 'node-request:req-1',
    at: AT,
    ...over,
  };
}

// ════════════════════ F1 契约六件（方案 §4.2.2「缺一不派」） ════════════════════
function groupF1(): void {
  eq(DISPATCH_CONTRACT_FIELDS.length, 6, 'F1-1 契约字段恰六件');
  eq([...DISPATCH_CONTRACT_FIELDS], ['inputs', 'deliverable_format', 'acceptance', 'deadline_at', 'permission_scope', 'receipt_via'], 'F1-2 六件名称与方案 §4.2.2 逐字一致');

  const full = validateDispatchContract(fullContract());
  ok(full.ok && full.complete, 'F1-3 六件齐备 + 验收可机检 ⇒ ok', describeContractValidation(full));
  ok(full.machineCheckableLines.length >= 2, 'F1-4 可机检行被逐行点出（供账本核对）', `${full.machineCheckableLines.length} 行`);

  // 逐一删一件：missing 必须**恰好**是该件（不是"契约不全"一句）
  for (const f of DISPATCH_CONTRACT_FIELDS) {
    const c: Record<string, unknown> = { ...fullContract() };
    delete c[f];
    const v = validateDispatchContract(c as DispatchContract);
    const hit = v.missing.length === 1 && v.missing[0] === f;
    ok(!v.ok && hit, `F1-5 删「${f}」⇒ missing 恰含该件`, `missing=${JSON.stringify(v.missing)}`);
    ok(missingContractText(v.missing).includes('缺契约项'), `F1-6 「${f}」缺失时说得出人话`, missingContractText(v.missing));
  }

  // 验收写成"看着不错"⇒ 必须报"不可机检"
  const vague = validateDispatchContract({ ...fullContract(), acceptance: '看着不错就行' });
  ok(!vague.ok && vague.missing.length === 0, 'F1-7 验收写成"看着不错"⇒ ok=false 且不是因为缺件');
  ok(vague.errors.some((x) => x.includes('不可机检')), 'F1-8 验收不机检被点名（errors 含「不可机检」）', vague.errors.join('；'));

  // 判据的两个来源各自成立（命令类走 isExecutionCommand，非命令类走结果词）
  ok(isMachineCheckableCriterion('命令 `pnpm typecheck` 退出码为 0'), 'F1-9 反引号里的执行类命令 ⇒ 可机检');
  ok(isMachineCheckableCriterion('产出文件 `docs/a.md` 存在且非空'), 'F1-10 可判定判据（存在且非空）⇒ 可机检');
  ok(!isMachineCheckableCriterion('整体感觉良好'), 'F1-11 无判据的自述 ⇒ 不可机检');
  eq(machineCheckableLines('看着不错').length, 0, 'F1-12 一整段自述里没有一行可机检');

  // 截止时间不可解析 ⇒ errors（不猜时刻）
  const badDeadline = validateDispatchContract({ ...fullContract(), deadline_at: '明天下班前' });
  ok(!badDeadline.ok && badDeadline.errors.some((x) => x.includes('截止时间无法解析')), 'F1-13 截止时间写成"明天下班前"⇒ 报无法解析', badDeadline.errors.join('；'));

  // 从任务行组契约：inputs/acceptance 可推导，其余留空记缺（不猜默认值）
  const fromTask = contractFromTask({ title: '实现 S4', description: '按方案落地', acceptanceCriteria: '命令 `pnpm rr:all 20261202_4_s4` 退出码为 0' });
  eq(fromTask.inputs, '实现 S4\n按方案落地', 'F1-14 任务行 ⇒ inputs 取标题+描述（不改写）');
  const fromTaskV = validateDispatchContract(fromTask);
  eq(fromTaskV.missing, ['deliverable_format', 'deadline_at', 'permission_scope', 'receipt_via'], 'F1-15 推不出的三件+回执留空记缺（不编默认值）');
}

// ════════════════════ F2 七态状态机（方案 §4.2.2 原文） ════════════════════
function groupF2(): void {
  eq(DISPATCH_STATES.length, 7, 'F2-1 主链恰七态');
  eq([...DISPATCH_STATES], ['draft', 'previewed', 'assigned', 'running', 'submitted', 'verified', 'accepted'], 'F2-2 七态与方案箭头串逐字一致');
  eq([...DISPATCH_SIDE_STATES], ['rejected', 'reassigned', 'degraded', 'failed'], 'F2-3 旁支四态与方案一致');
  eq(DISPATCH_ALL_STATES.length, 11, 'F2-4 值域 = 七态 + 旁支四态');
  ok(DISPATCH_ALL_STATES.every((s) => isDispatchState(s)), 'F2-5 每个值都被 isDispatchState 认出');

  // 合法迁移逐条成立（直接遍历迁移表，不手抄期望）
  let legalTotal = 0;
  let legalOk = 0;
  for (const from of DISPATCH_ALL_STATES) {
    for (const to of STATE_TRANSITIONS[from]) {
      legalTotal++;
      if (canTransition(from, to)) legalOk++;
      else console.error(`  FAIL F2-6 表内迁移被判非法：${from} → ${to}`);
    }
  }
  eq(legalOk, legalTotal, 'F2-6 迁移表内每一条 canTransition 均为 true');
  ok(legalTotal >= 14, 'F2-7 迁移表覆盖主链 + 三条旁支（不少于 14 条）', `${legalTotal} 条`);

  // 非法迁移：跳级与终态回退
  ok(!canTransition('draft', 'accepted'), 'F2-8 draft → accepted（跳级）被判非法');
  ok(!canTransition('accepted', 'running'), 'F2-9 accepted → running（终态回退）被判非法');
  ok(!canTransition('failed', 'running'), 'F2-10 failed 是终态（无出边）');
  eq(STATE_TRANSITIONS.accepted.length, 0, 'F2-11 accepted 无出边（方案箭头串到此为止）');

  const jump = nextState('draft', 'accept');
  ok(!jump.ok && jump.code === 'E_ILLEGAL_TRANSITION', 'F2-12 nextState 非法事件 ⇒ E_ILLEGAL_TRANSITION（不静默）', jump.ok ? '' : jump.reason);
  const fine = nextState('submitted', 'verify_pass');
  ok(fine.ok && fine.to === 'verified', 'F2-13 nextState 合法事件 ⇒ 目标态正确', fine.ok ? fine.to : fine.reason);
  const terminal = nextState('accepted', 'assign');
  ok(!terminal.ok && terminal.code === 'E_ILLEGAL_TRANSITION', 'F2-14 终态不接受任何事件', terminal.ok ? '' : terminal.reason);
  const bogus = nextState('ghost' as DispatchStateAny, 'preview');
  ok(!bogus.ok && bogus.code === 'E_ILLEGAL_TRANSITION', 'F2-15 未知源态一律非法（脏数据不绕过迁移表）');
}

// ════════════════════ F3 远端假完成必被拒（方案验收② 核心） ════════════════════
function groupF3(): void {
  // ① 远端说 done，但验收不过 ⇒ 绝不能进 accepted
  const fakeDone = settleRemoteDone({
    remoteStatus: 'done',
    receipt: { status: 'done', verdict: 'passed', task_id: 't-s4' },
    acceptanceResult: { ok: false, basis: '验收判据 2 条未达', evidence_ref: 'run:abc' },
    casResult: { ok: true },
    verdict: fullVerdict(),
  });
  ok(!fakeDone.ok, 'F3-1 远端假完成 ⇒ 收口不通过');
  ok(fakeDone.localState !== 'accepted', 'F3-2 远端假完成 ⇒ 目标态不是 accepted', fakeDone.localState);
  eq(fakeDone.localState, 'submitted', 'F3-3 远端假完成 ⇒ 停在 submitted（已回执但未核过）');
  eq(fakeDone.code, 'E_RECEIPT_REJECTED', 'F3-4 远端假完成 ⇒ 带 E_RECEIPT_REJECTED（有名字，不静默）');

  // ② 回执自洽不过（任务号对不上）⇒ 同样挡下
  const badReceipt = settleRemoteDone({
    remoteStatus: 'done',
    receipt: { status: 'done', verdict: 'failed', missing: ['taskId'], task_id: 'other-task' },
    acceptanceResult: { ok: true },
    casResult: { ok: true },
    verdict: fullVerdict(),
  });
  ok(!badReceipt.ok && badReceipt.code === 'E_RECEIPT_REJECTED', 'F3-5 回执自洽不过（任务号不符）⇒ E_RECEIPT_REJECTED', badReceipt.reason);

  // ③ 验收过了，但 CAS 没命中 ⇒ 远端 done 不等于本地 completed
  const casMiss = settleRemoteDone({
    remoteStatus: 'done',
    receipt: { status: 'done', verdict: 'passed', task_id: 't-s4' },
    acceptanceResult: { ok: true, basis: '回执自洽', evidence_ref: 'node-request:req-1' },
    casResult: { ok: false, reason: '状态已不是 pending' },
    verdict: fullVerdict(),
  });
  ok(!casMiss.ok && casMiss.localState === 'submitted', 'F3-6 acceptance 通过但 CAS 未命中 ⇒ 停 submitted', casMiss.localState);
  eq(casMiss.code, 'E_REMOTE_DONE_NOT_COMPLETED', 'F3-7 CAS 未命中带独立码（与回执拒收不同名）');

  // ④ 判据函数本身：remoteDoneToLocal 的两支
  const m1 = remoteDoneToLocal('done', { ok: true });
  ok(m1.ok && m1.localState === 'completed', 'F3-8 CAS 命中 ⇒ 本地 completed', m1.reason);
  const m2 = remoteDoneToLocal('done', null);
  ok(!m2.ok && m2.code === 'E_REMOTE_DONE_NOT_COMPLETED', 'F3-9 没有 CAS 结果 ⇒ 不放行（不能凭"远端说完成"就算完成）');
  const m3 = remoteDoneToLocal('assigned', { ok: true });
  ok(!m3.ok, 'F3-10 远端还没 done ⇒ 本地不改状态', m3.reason);

  // ⑤ 回执闸的两支（无回执 / 远端非 done）
  const noReceipt = verifyReceipt(null, { ok: true });
  ok(!noReceipt.ok && noReceipt.code === 'E_RECEIPT_REJECTED', 'F3-11 没有回执件 ⇒ 拒收（不认自述）', noReceipt.reason);
  const notDone = verifyReceipt({ status: 'running' }, { ok: true });
  ok(!notDone.ok, 'F3-12 远端仍是 running ⇒ 拒收', notDone.reason);
  const passGate = verifyReceipt({ status: 'done', verdict: 'passed' }, { ok: true });
  ok(passGate.ok && passGate.state === 'verified', 'F3-13 回执自洽 + 验收通过 ⇒ 到 verified');

  // ⑥ 裁决账三件不齐 ⇒ 能核过但不敢说验收（只到 verified）
  const noBasis = settleRemoteDone({
    remoteStatus: 'done',
    receipt: { status: 'done', verdict: 'passed', task_id: 't-s4' },
    acceptanceResult: { ok: true },
    casResult: { ok: true },
    verdict: fullVerdict({ evidence_ref: '' }),
  });
  ok(!noBasis.ok && noBasis.localState === 'verified', 'F3-14 裁决账缺证据 ⇒ 只到 verified（不冒名 accepted）', noBasis.localState);
  eq(noBasis.code, 'E_NO_VERDICT_BASIS', 'F3-15 裁决账不齐带 E_NO_VERDICT_BASIS');

  // ⑦ 全过 ⇒ accepted
  const good = settleRemoteDone({
    remoteStatus: 'done',
    receipt: { status: 'done', verdict: 'passed', task_id: 't-s4' },
    acceptanceResult: { ok: true, basis: '回执自洽', evidence_ref: 'node-request:req-1' },
    casResult: { ok: true },
    verdict: fullVerdict(),
  });
  ok(good.ok && good.localState === 'accepted', 'F3-16 回执过 + CAS 命中 + 裁决账齐 ⇒ accepted', good.reason);
}

// ════════════════════ F4 三类失败 → 三种出路（方案 §4.2.3） ════════════════════
function groupF4(): void {
  const r1 = routeFailure({ kind: 'acceptance_failed', attempts: 1 });
  eq(r1.route, 'reassign', 'F4-1 不合格（第 1 次）⇒ 改派');
  ok(r1.chain[0] === 'reassign', 'F4-2 不合格（第 1 次）⇒ 出路链首步亦为改派', r1.chain.join(' → '));
  ok(r1.text.includes('失败') && r1.text.length > 0, 'F4-3 改派文案说得清（附失败证据）', r1.text);

  const r2 = routeFailure({ kind: 'acceptance_failed', attempts: 2, hasDebate: true });
  eq(r2.route, 'debate', 'F4-4 不合格（第 2 次 + 有辩论面）⇒ 辩论裁决');
  eq([...r2.chain], ['debate', 'degrade_local'], 'F4-5 辩论之后仍有降级出口（不悬空）');

  const r3 = routeFailure({ kind: 'acceptance_failed', attempts: 2, hasDebate: false });
  eq(r3.route, 'degrade_local', 'F4-6 不合格（第 2 次 + 无辩论面）⇒ 降级本机');

  const r4 = routeFailure({ kind: 'timeout_or_lost' });
  eq(r4.route, 'recycle_lease', 'F4-7 超时/失联 ⇒ 首步回收租约');
  eq([...r4.chain], ['recycle_lease', 'reassign', 'degrade_local'], 'F4-8 超时/失联 ⇒ 出路链 回收 → 重派 → 降级本机');
  ok(r4.chain[r4.chain.length - 1] === 'degrade_local', 'F4-9 超时/失联 ⇒ 最终可达降级本机');
  ok(degradeReasonText('timeout_or_lost').includes('超时'), 'F4-10 超时有用户可读的"为什么降级"', degradeReasonText('timeout_or_lost'));

  const r5 = routeFailure({ kind: 'insufficient_permission_or_env' });
  eq(r5.route, 'reject_dispatch', 'F4-11 权限/环境不足 ⇒ 直接拒派');
  eq([...r5.chain], ['reject_dispatch'], 'F4-12 权限/环境不足 ⇒ 出路链只有拒派（不进入 running）');
  ok(!r5.chain.includes('reassign') && !r5.chain.includes('degrade_local'), 'F4-13 权限/环境不足 ⇒ 没有任何"再试"的路');

  // 降级/重派留痕文案（五种出路各有其名，不共用一句话）
  const texts = new Set(['reassign', 'debate', 'degrade_local', 'recycle_lease', 'reject_dispatch'].map((x) => degradeReasonText(x as never)));
  eq(texts.size, 5, 'F4-14 五种出路的白话语各不相同（一处真源，不混名）');
}

// ════════════════════ F5 裁决账（方案 §4.2.3 账本要求） ════════════════════
function groupF5(): void {
  const good = judgeAcceptedVerdict(fullVerdict());
  ok(good.ok, 'F5-1 三件齐备 ⇒ 可判 accepted', good.reason);

  const missBy = judgeAcceptedVerdict(fullVerdict({ verified_by: '   ' }));
  ok(!missBy.ok && missBy.code === 'E_NO_VERDICT_BASIS' && missBy.missing.length === 1 && missBy.missing[0] === 'verified_by', 'F5-2 缺"谁验的"⇒ E_NO_VERDICT_BASIS', JSON.stringify(missBy.missing));

  const missBasis = judgeAcceptedVerdict(fullVerdict({ basis: '' }));
  ok(!missBasis.ok && missBasis.missing.includes('basis'), 'F5-3 缺"依据哪条判据"⇒ 拒判 accepted', JSON.stringify(missBasis.missing));

  const missEv = judgeAcceptedVerdict(fullVerdict({ evidence_ref: '' }));
  ok(!missEv.ok && missEv.missing.includes('evidence_ref'), 'F5-4 缺"证据链接"⇒ 拒判 accepted', JSON.stringify(missEv.missing));

  const empty = judgeAcceptedVerdict(null);
  ok(!empty.ok && empty.missing.length === 3, 'F5-5 没有裁决记录 ⇒ 三件全缺（没有账就没有验收）');

  const notAccepted = judgeAcceptedVerdict(fullVerdict({ verdict: 'degraded' }));
  ok(!notAccepted.ok, 'F5-6 非 accepted 的裁决不经此判据（不误当通过）', notAccepted.reason);

  // 落库口同样是闸：三件不齐的 accepted 裁决不得进账（读 core 源码断言该守卫存在）
  const collabSrc = readCore('collab-dispatch.ts');
  const guardAt = collabSrc.indexOf('export function persistDispatchVerdict');
  const guardBody = guardAt >= 0 ? collabSrc.slice(guardAt, guardAt + 1600) : '';
  ok(guardBody.includes('judgeAcceptedVerdict('), 'F5-7 落库口（persistDispatchVerdict）调 judgeAcceptedVerdict 守 accepted（三件不齐拒写）');
}

// ════════════════════ F6 事件溯源（方案 §4.2.2 硬规则三） ════════════════════
function groupF6(): void {
  const rec = recordTransition({
    taskId: 't-s4',
    from: 'submitted',
    to: 'verified',
    event: 'verify_pass',
    at: AT,
    actor: 'acceptance-check',
    evidence: 'node-request:req-1',
  });
  ok(rec.ok, 'F6-1 合法迁移 ⇒ 产出事件溯源条目');
  const entry = rec.ok ? rec.entry : null;
  const keys = entry ? Object.keys(entry) : [];
  for (const k of ['task_id', 'from', 'to', 'event', 'at', 'actor', 'evidence']) {
    ok(keys.includes(k), `F6-2 条目含字段 ${k}`);
  }
  eq(entry?.to, 'verified', 'F6-3 条目目标态正确');
  eq(entry?.at, AT, 'F6-4 at 由入参给（模块不取系统时间）');

  // 非法迁移**不产条目**（给错误发身份证 = 让错误进溯源）
  const bad = recordTransition({ taskId: 't-s4', from: 'draft', to: 'accepted', event: 'accept', at: AT, actor: 'x' });
  ok(!bad.ok && bad.code === 'E_ILLEGAL_TRANSITION', 'F6-5 非法迁移 ⇒ 不产条目并给 E_ILLEGAL_TRANSITION');

  // evidence 允许为空串，但键必须在（"没写这个键"与"写了空"必须可分辨）
  const noEv = buildTransitionEntry({ taskId: 't-s4', from: 'running', to: 'submitted', event: 'submit', at: AT, actor: 'node:x' });
  ok(Object.prototype.hasOwnProperty.call(noEv, 'evidence') && noEv.evidence === '', 'F6-6 没附证据时键仍在（值为空串，不隐藏）');
}

// ════════════════════ F7 真接线 + 未碰 S3 ════════════════════
function readCore(name: string): string {
  return fs.readFileSync(path.join(CORE, name), 'utf8');
}

function groupF7(): void {
  const collabSrc = readCore('collab-dispatch.ts');
  const driverSrc = readCore('node-remote-driver.ts');
  const previewSrc = readCore('dispatch-preview.ts');

  ok(collabSrc.includes('validateDispatchContract('), 'F7-1 collab-dispatch 真调 validateDispatchContract（派发前验契约）');
  ok(collabSrc.includes("'contract-incomplete'"), 'F7-2 契约不过时拒派理由进词表（contract-incomplete）');
  ok(collabSrc.includes('persistDispatchVerdict('), 'F7-3 裁决账经 persistDispatchVerdict 落 dispatch_decision（不新建表）');
  ok(collabSrc.includes('contractOutcomeOf('), 'F7-4 契约结论随**任意**派发结局落账（一处真源）');

  ok(driverSrc.includes('remoteDoneToLocal('), 'F7-5 node-remote-driver 真调 remoteDoneToLocal（远端 done ≠ 本地 completed）');
  ok(driverSrc.includes('settleRemoteDone('), 'F7-6 收口走 settleRemoteDone（三道闸串行）');
  ok(driverSrc.includes('verifyReceipt('), 'F7-7 回执过 verifyReceipt（不认"我说完成了"）');
  ok(driverSrc.includes("kind: 'timeout_or_lost'") && driverSrc.includes('persistDispatchVerdict('), 'F7-8 超时/失联有降级记录（回收租约 + 为什么降级）');

  ok(!previewSrc.includes('dispatch-contract') && !previewSrc.includes('verdict'), 'F7-9 S3 的 dispatch-preview.ts 未被本里程碑碰过（不含契约/裁决字样）');
  ok(!driverSrc.includes('MATCH_WEIGHTS'), 'F7-10 远端收口未另写匹配判据');
}

function main(): void {
  console.log('\n=== zx_20261202_1 S4 · 跨节点验收·裁决·降级 ===');
  console.log('\n── F1 契约六件（缺一不派 / 验收须可机检）──');
  groupF1();
  console.log('\n── F2 七态状态机与合法迁移表 ──');
  groupF2();
  console.log('\n── F3 远端假完成必被拒 ──');
  groupF3();
  console.log('\n── F4 三类失败 → 三种出路 ──');
  groupF4();
  console.log('\n── F5 裁决账（谁验的/依据/证据）──');
  groupF5();
  console.log('\n── F6 事件溯源条目 ──');
  groupF6();
  console.log('\n── F7 真接线 / 未碰 S3 ──');
  groupF7();

  checkBuildPins(ok);
}

main();
console.log(`\n${fail === 0 ? 'PASS' : 'FAIL'} rr_zx_20261202_4_s4: ${pass} 通过 / ${fail} 失败\n`);
process.exit(fail === 0 ? 0 : 1);
