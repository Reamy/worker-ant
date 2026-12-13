/**
 * rr_zx_20261208_4_s4 —— 里程碑 S4「自进化效能上屏 + 退役终态」的受控回归。
 *
 * 方案：`plans/improve/zx_20261208_4.md` §5 S4。两件事必须同时被证：
 *   ① **上屏**：效能列直接消费 `proposalImpact()` 的既有判定（不改口径），`insufficient` 原样成「证据不足」；
 *   ② **退役终态**：新增 `self-evolve-retire.ts`，条件达标只产**建议**，**人工确认**才落 `retired`；
 *      退役后不再进候选池（不能被 apply），但台账与证据保留。
 *
 * 纪律（承 rr_zx_20261208_1_s4）：
 *   · **能 import 真值就不猜文本**：状态词表、判定、扫描、写口全部走真函数；
 *   · 只有"跨文件接线"这类事实才读源码文本；
 *   · 断言文案不含失败字形（`pnpm rr:all` 汇总器按字形计数）。
 *
 * 分组：
 *   A 词表与候选池口径（`retired` 是第八态；退役不在候选池）
 *   B 证据不足不判退役（与 quarantine 同口径）
 *   C 连续 N 窗 worse + 隔离满期 ⇒ **只建议不写库**
 *   D 人闸：无确认 / 自动路径 一律拒；人工确认才落 retired（台账与证据保留）
 *   E 退役后 applyProposal 不选中（且世界未被改动）
 *   F 不与 rolled_back 混同；可恢复（→ quarantined，不会自动生效）
 *   G 接线在册（IPC 通道 / 页面四态 / digest 计数 / dashboard 观感表 / 本模块不改世界）
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';

import {
  RETIRED_STATUS,
  SELF_EVOLVE_STATUSES,
  decideProposal,
  ensureSelfEvolveTable,
  isApplyCandidate,
  recordProposal,
  type SelfEvolveProposal,
} from '../apps/worker-ant-desktop/src/main/core/self-evolve.js';
import {
  RETIRE_MIN_QUARANTINE_DAYS,
  RETIRE_MIN_WORSE_WINDOWS,
  RETIRE_OBSERVE_WINDOW_DAYS,
  evaluateRetire,
  isAutoActor,
  retireProposal,
  scanRetireCandidates,
  undoRetire,
} from '../apps/worker-ant-desktop/src/main/core/self-evolve-retire.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const CORE = 'apps/worker-ant-desktop/src/main/core';
const RENDERER = 'apps/worker-ant-desktop/renderer/src';
const RD = (rel: string): string => fs.readFileSync(path.join(ROOT, rel), 'utf-8');

let pass = 0;
let fail = 0;
const ok = (cond: boolean, msg: string, extra = ''): void => {
  if (cond) { pass += 1; console.log(`  ok ${msg}${extra ? ` — ${extra}` : ''}`); }
  else { fail += 1; console.error(`  FAIL ${msg}${extra ? ` — ${extra}` : ''}`); }
};
const eq = (a: unknown, b: unknown, msg: string): void => {
  const sa = JSON.stringify(a);
  const sb = JSON.stringify(b);
  ok(sa === sb, msg, `${sa} vs ${sb}`);
};

const DAY = 24 * 60 * 60 * 1000;
/** 固定"现在"，不依赖真实墙钟（判定全部按注入的 now 算）。 */
const NOW = Date.UTC(2026, 11, 8, 12, 0, 0);
const utcText = (ms: number): string => new Date(ms).toISOString().slice(0, 19).replace('T', ' ');

function makeDb(): any {
  const db = new DatabaseSync(':memory:') as any;
  db.exec('CREATE TABLE IF NOT EXISTS wa_settings (key TEXT PRIMARY KEY, value TEXT, updated_at TEXT)');
  db.exec(
    'CREATE TABLE IF NOT EXISTS wa_task_runtime_evidence (' +
      'id INTEGER PRIMARY KEY AUTOINCREMENT, task_id TEXT, tool TEXT, command TEXT, ok INTEGER, deny_reason TEXT, created_at TEXT)',
  );
  ensureSelfEvolveTable(db);
  return db;
}

/** 直接插一条台账行（比走 recordProposal 更可控：要指定 status / decided_at / quarantine_at）。 */
function insertRow(
  db: any,
  o: { id: string; status: string; target: string; payload: Record<string, unknown>; decidedAt: string; quarantineAt?: string | null; note?: string },
): void {
  db.prepare(
    "INSERT INTO wa_self_evolve_proposals (id, kind, target, payload_json, status, source, note, decided_at, quarantine_at) " +
      "VALUES (?, 'rule', ?, ?, ?, 'rr', ?, ?, ?)",
  ).run(o.id, o.target, JSON.stringify(o.payload), o.status, o.note ?? 'rr 夹具', o.decidedAt, o.quarantineAt ?? null);
}

function rowOf(db: any, id: string): SelfEvolveProposal {
  return db.prepare('SELECT * FROM wa_self_evolve_proposals WHERE id = ?').get(id) as SelfEvolveProposal;
}

/** 造"同类拒绝"证据：在 [from, to) 里均匀撒 n 条 `deny_kind=<kind>;` 行。 */
function seedDenials(db: any, kind: string, fromMs: number, toMs: number, n: number): void {
  const stmt = db.prepare(
    "INSERT INTO wa_task_runtime_evidence (tool, ok, deny_reason, created_at) VALUES ('bash', 1, ?, ?)",
  );
  const span = toMs - fromMs;
  for (let i = 0; i < n; i += 1) {
    const at = fromMs + Math.floor((span * (i + 0.5)) / n);
    stmt.run(`deny_kind=${kind};`, utcText(at));
  }
}

// ── A 词表与候选池口径 ──────────────────────────────────────────────
function groupA(): void {
  console.log('\n=== A 词表与候选池口径 ===');
  ok(SELF_EVOLVE_STATUSES.includes('retired'), 'A1 状态词表含 retired（第八态）');
  eq(SELF_EVOLVE_STATUSES[SELF_EVOLVE_STATUSES.length - 1], 'retired', 'A2 retired 排在词表末位（终态在最后，观感按「离生效多远」）');
  eq(RETIRED_STATUS, 'retired', 'A3 RETIRED_STATUS 字面量与词表一致（唯一真源）');
  ok(isApplyCandidate({ status: 'pending' }), 'A4 pending 在候选池');
  ok(!isApplyCandidate({ status: 'retired' }), 'A5 ★retired **不在**候选池（退役即不再被应用器选中）');
  for (const s of ['applied', 'unverified', 'quarantined', 'rolled_back', 'rejected', 'approved']) {
    ok(!isApplyCandidate({ status: s }), `A6 候选池只认 pending（${s} 不在池内）`);
  }
  ok(isAutoActor('system:auto') && isAutoActor('auto') && isAutoActor('cron:nightly'), 'A7 自动路径识别（system*/auto*/cron*）');
  ok(!isAutoActor('user') && !isAutoActor('rr'), 'A8 人工路径不被误判为自动');
}

// ── B 证据不足不判退役 ─────────────────────────────────────────────
function groupB(): void {
  console.log('\n=== B 证据不足不判退役（与 quarantine 同口径）===');
  const db = makeDb();
  // 隔离已满期，但批准前一次拒绝都没有 ⇒ proposalImpact 判 insufficient(no_before_sample)。
  insertRow(db, {
    id: 'b-insufficient',
    status: 'quarantined',
    target: 'self_rules.b_insufficient',
    payload: { text: '规则：证据不足', denyKind: 'b_kind', windowDays: 30 },
    decidedAt: utcText(NOW - 60 * DAY),
    quarantineAt: utcText(NOW - (RETIRE_MIN_QUARANTINE_DAYS + 6) * DAY),
  });
  seedDenials(db, 'b_kind', NOW - 20 * DAY, NOW, 40); // 批准后有很多信号，但批准前是 0 ⇒ 没有基线

  const v = evaluateRetire(db, rowOf(db, 'b-insufficient'), { now: NOW });
  ok(!v.eligible, 'B1 证据不足 ⇒ 不判退役');
  eq(v.reason, 'insufficient_evidence', 'B2 因由是 insufficient_evidence（说得出为什么不动手）');
  ok(v.windows.length >= 1 && v.windows[0]!.verdict === 'insufficient', 'B3 逐窗证据记为 insufficient（不是 0 次）', JSON.stringify(v.windows[0] ?? null));

  const scan = scanRetireCandidates(db, { now: NOW });
  eq(scan.candidates.length, 0, 'B4 扫描不把证据不足的列为候选');
  ok(scan.skipped.some((s) => s.id === 'b-insufficient' && s.reason === 'insufficient_evidence'), 'B5 扫描的跳过清单带因由');

  const r = retireProposal(db, { id: 'b-insufficient', by: 'user', confirmed: true, now: NOW });
  ok(!r.ok, 'B6 写口再判一次：证据不足即便点了确认也不退役');
  eq(String(r.reason ?? ''), 'not_eligible:insufficient_evidence', 'B7 写口回因由（not_eligible:<因由>）');
  eq(rowOf(db, 'b-insufficient').status, 'quarantined', 'B8 状态原样不动');

  // 同口径核对：quarantine 侧也是"insufficient 一律不隔离"（读源码事实，不猜）。
  const q = RD(`${CORE}/self-evolve-quarantine.ts`);
  ok(q.includes("report.verdict !== 'worse'") && q.includes('insufficient'), 'B9 quarantine 同口径：非 worse（含 insufficient）一律不动手');
  const retireSrc = RD(`${CORE}/self-evolve-retire.ts`);
  ok(retireSrc.includes("'insufficient_evidence'"), 'B10 retire 侧把 insufficient 单列成因由（不并进 streak_broken）');
}

// ── C 达标 ⇒ 只建议，不写库 ────────────────────────────────────────
function groupC(): void {
  console.log('\n=== C 连续 N 窗 worse + 隔离满期 ⇒ 只建议不写库 ===');
  const db = makeDb();
  const decidedMs = NOW - 60 * DAY;
  insertRow(db, {
    id: 'c-worse',
    status: 'quarantined',
    target: 'self_rules.c_worse',
    payload: { text: '规则：一直变差', denyKind: 'c_kind', windowDays: 30 },
    decidedAt: utcText(decidedMs),
    quarantineAt: utcText(NOW - (RETIRE_MIN_QUARANTINE_DAYS + 6) * DAY),
  });
  // 批准前 30 天 30 条（1/天），批准后 60 天 120 条（2/天）⇒ 每个观察窗都 worse。
  seedDenials(db, 'c_kind', decidedMs - 30 * DAY, decidedMs, 30);
  seedDenials(db, 'c_kind', decidedMs, NOW, 120);

  const v = evaluateRetire(db, rowOf(db, 'c-worse'), { now: NOW });
  ok(v.eligible, 'C1 连续三窗 worse + 隔离满期 ⇒ 判为建议退役', v.detail);
  eq(v.reason, 'eligible', 'C2 因由 eligible');
  eq(v.windows.length, RETIRE_MIN_WORSE_WINDOWS, `C3 逐窗证据共 ${RETIRE_MIN_WORSE_WINDOWS} 窗`);
  ok(v.windows.every((w) => w.verdict === 'worse'), 'C4 每一窗都是 worse', JSON.stringify(v.windows.map((w) => w.verdict)));
  eq(v.streak, RETIRE_MIN_WORSE_WINDOWS, 'C5 连续计数达标');
  eq(v.thresholds.windowDays, RETIRE_OBSERVE_WINDOW_DAYS, 'C6 观察窗天数随结论回传（界面照此说明口径）');
  ok(v.quarantineDays != null && v.quarantineDays >= RETIRE_MIN_QUARANTINE_DAYS, 'C7 隔离天数如实回传', String(v.quarantineDays));

  const scan = scanRetireCandidates(db, { now: NOW });
  eq(scan.candidates.length, 1, 'C8 扫描列出 1 条建议退役');
  eq(scan.candidates[0]!.id, 'c-worse', 'C9 建议对象正确');
  eq(rowOf(db, 'c-worse').status, 'quarantined', 'C10 ★扫描**只读**：台账状态仍是 quarantined（建议 ≠ 已退役）');
  eq(rowOf(db, 'c-worse').retire_at ?? null, null, 'C11 扫描不写 retire_at');

  // 隔离未满期：即便三窗都 worse，也不建议（冷却期是纪律③防抖的落地）。
  const db2 = makeDb();
  insertRow(db2, {
    id: 'c-early',
    status: 'quarantined',
    target: 'self_rules.c_early',
    payload: { text: '规则：刚隔离就变差', denyKind: 'c2_kind', windowDays: 30 },
    decidedAt: utcText(decidedMs),
    quarantineAt: utcText(NOW - 3 * DAY),
  });
  seedDenials(db2, 'c2_kind', decidedMs - 30 * DAY, decidedMs, 30);
  seedDenials(db2, 'c2_kind', decidedMs, NOW, 120);
  const early = evaluateRetire(db2, rowOf(db2, 'c-early'), { now: NOW });
  ok(!early.eligible, 'C12 隔离未满期 ⇒ 不建议退役');
  eq(early.reason, 'quarantine_too_early', 'C13 因由 quarantine_too_early');
}

// ── D 人闸：必须人工确认 ───────────────────────────────────────────
function groupD(): void {
  console.log('\n=== D 人闸：无确认 / 自动路径一律拒，人工确认才落 retired ===');
  const db = makeDb();
  const decidedMs = NOW - 60 * DAY;
  const mk = (id: string): void => {
    insertRow(db, {
      id,
      status: 'quarantined',
      target: `self_rules.${id}`,
      payload: { text: `规则：${id}`, denyKind: `d_${id}`, windowDays: 30 },
      decidedAt: utcText(decidedMs),
      quarantineAt: utcText(NOW - (RETIRE_MIN_QUARANTINE_DAYS + 6) * DAY),
    });
    seedDenials(db, `d_${id}`, decidedMs - 30 * DAY, decidedMs, 30);
    seedDenials(db, `d_${id}`, decidedMs, NOW, 120);
  };
  mk('d-no-confirm');
  mk('d-auto');
  mk('d-human');

  const r1 = retireProposal(db, { id: 'd-no-confirm', by: 'user', now: NOW });
  ok(!r1.ok, 'D1 未带确认标记 ⇒ 拒绝');
  eq(String(r1.reason ?? ''), 'needs_human_confirm', 'D2 因由 needs_human_confirm');
  eq(rowOf(db, 'd-no-confirm').status, 'quarantined', 'D3 未确认时状态不动');

  const r2 = retireProposal(db, { id: 'd-auto', by: 'system:auto', confirmed: true, now: NOW });
  ok(!r2.ok, 'D4 自动路径即便 confirmed 也拒（退役只能由人拍板）');
  eq(String(r2.reason ?? ''), 'needs_human_confirm', 'D5 因由同 needs_human_confirm');
  eq(rowOf(db, 'd-auto').status, 'quarantined', 'D6 自动路径未改动状态');

  const r3 = retireProposal(db, { id: 'd-human', by: 'user:rr', confirmed: true, now: NOW });
  ok(r3.ok, 'D7 人工确认 ⇒ 落退役', String(r3.detail ?? r3.reason ?? ''));
  eq(r3.status, 'retired', 'D8 返回状态 retired');
  const row = rowOf(db, 'd-human');
  eq(row.status, 'retired', 'D9 库上状态确为 retired');
  ok(String(row.retire_by ?? '') === 'user:rr', 'D10 退役人留痕', String(row.retire_by ?? ''));
  ok(String(row.retire_at ?? '').length > 0, 'D11 退役时刻留痕');
  ok(String(row.retire_reason ?? '').length > 0, 'D12 退役理由留痕', String(row.retire_reason ?? ''));
  let evidence: any = null;
  try { evidence = JSON.parse(String(row.retire_evidence ?? '{}')); } catch { evidence = null; }
  ok(evidence && Array.isArray(evidence.windows) && evidence.windows.length >= RETIRE_MIN_WORSE_WINDOWS,
    'D13 ★逐窗证据落账（退役后仍可复核"凭什么退"）', String(String(row.retire_evidence ?? '').slice(0, 80)));
  eq(db.prepare("SELECT COUNT(*) AS c FROM wa_self_evolve_proposals WHERE id = 'd-human'").get().c, 1, 'D14 ★台账行保留（退役不删行）');
  eq(decideProposal(db, { id: 'd-human', decision: 'release', by: 'user' }).ok, false, 'D15 退役不是隔离：release 不适用于 retired');
  ok(decideProposal(db, { id: 'd-human', decision: 'rollback', by: 'user' }).ok === false, 'D16 退役不是回滚：rollback 也不适用于 retired');
}

// ── E 退役后 applyProposal 不选中 ──────────────────────────────────
async function groupE(): Promise<void> {
  console.log('\n=== E 退役后 applyProposal 不选中该提案（世界不被改动）===');
  const db = makeDb();
  const decidedMs = NOW - 60 * DAY;
  insertRow(db, {
    id: 'e-retired',
    status: 'quarantined',
    target: 'self_rules.e_retired',
    payload: { text: '规则：退役后别再来', denyKind: 'e_kind', windowDays: 30 },
    decidedAt: utcText(decidedMs),
    quarantineAt: utcText(NOW - (RETIRE_MIN_QUARANTINE_DAYS + 6) * DAY),
  });
  seedDenials(db, 'e_kind', decidedMs - 30 * DAY, decidedMs, 30);
  seedDenials(db, 'e_kind', decidedMs, NOW, 120);
  eq(retireProposal(db, { id: 'e-retired', by: 'user', confirmed: true, now: NOW }).status, 'retired', 'E1 先退役');
  const rulesBefore = db.prepare("SELECT value FROM wa_settings WHERE key = 'agent.self_rules'").get();

  const approve = decideProposal(db, { id: 'e-retired', decision: 'approve', by: 'user' });
  ok(!approve.ok, 'E2 ★退役后再批准 ⇒ 拒（应用器不被选中）');
  eq(approve.status, 'retired', 'E3 状态仍是 retired（没被拉回 applied）');
  ok(!isApplyCandidate(rowOf(db, 'e-retired')), 'E4 候选池判据也拦住它');
  const rulesAfter = db.prepare("SELECT value FROM wa_settings WHERE key = 'agent.self_rules'").get();
  eq(rulesAfter ?? null, rulesBefore ?? null, 'E5 ★世界未被改动（规则清单没被写入）');

  // 待批的正常提案仍能照常批准（证明闸只拦退役的，不误伤）。
  const r = recordProposal(db, { kind: 'threshold', target: 'policy.e_pending', payload: { suggested: '7' }, source: 'rr', requireCounter: false });
  ok(r.ok, 'E6 新提案落账');
  const id = (r as { id: string }).id;
  const a2 = decideProposal(db, { id, decision: 'approve', by: 'user' });
  ok(a2.ok, 'E7 pending 的提案照常可批（闸不误伤）', String(a2.reason ?? a2.detail ?? ''));
}

// ── F 不与 rolled_back 混同 / 可恢复 ───────────────────────────────
function groupF(): void {
  console.log('\n=== F 与 rolled_back 不混同；恢复只回到「已隔离」 ===');
  const db = makeDb();
  insertRow(db, {
    id: 'f-rolled',
    status: 'rolled_back',
    target: 'self_rules.f_rolled',
    payload: { text: '规则：已回滚', denyKind: 'f_kind', windowDays: 30 },
    decidedAt: utcText(NOW - 60 * DAY),
  });
  seedDenials(db, 'f_kind', NOW - 90 * DAY, NOW - 60 * DAY, 30);
  seedDenials(db, 'f_kind', NOW - 60 * DAY, NOW, 120);
  const v = evaluateRetire(db, rowOf(db, 'f-rolled'), { now: NOW });
  ok(!v.eligible, 'F1 rolled_back 不适用退役（两条终态路径不混同）');
  eq(v.reason, 'not_quarantined', 'F2 因由 not_quarantined');
  const r = retireProposal(db, { id: 'f-rolled', by: 'user', confirmed: true, now: NOW });
  eq(String(r.reason ?? ''), 'bad_state', 'F3 写口拒：只有已隔离的能退役');
  eq(rowOf(db, 'f-rolled').status, 'rolled_back', 'F4 rolled_back 原样不动');

  // 恢复：retired → quarantined（仍停效，不自动生效）
  const decidedMs = NOW - 60 * DAY;
  insertRow(db, {
    id: 'f-retired',
    status: 'quarantined',
    target: 'self_rules.f_retired',
    payload: { text: '规则：先退再恢', denyKind: 'f2_kind', windowDays: 30 },
    decidedAt: utcText(decidedMs),
    quarantineAt: utcText(NOW - (RETIRE_MIN_QUARANTINE_DAYS + 6) * DAY),
  });
  seedDenials(db, 'f2_kind', decidedMs - 30 * DAY, decidedMs, 30);
  seedDenials(db, 'f2_kind', decidedMs, NOW, 120);
  eq(retireProposal(db, { id: 'f-retired', by: 'user', confirmed: true, now: NOW }).status, 'retired', 'F5 退役成功');
  eq(evaluateRetire(db, rowOf(db, 'f-retired'), { now: NOW }).reason, 'already_retired', 'F6 已退役的行不再给退役建议');
  const bad = undoRetire(db, { id: 'f-retired', by: 'user' });
  ok(!bad.ok, 'F7 恢复也须人工确认');
  const undo = undoRetire(db, { id: 'f-retired', by: 'user', confirmed: true });
  ok(undo.ok, 'F8 人工确认后可恢复');
  eq(rowOf(db, 'f-retired').status, 'quarantined', 'F9 恢复到「已隔离」（不是 applied：不会自动重新生效）');
  ok(String(rowOf(db, 'f-retired').retire_by ?? '').length > 0, 'F10 退役留痕保留（证据不因恢复被抹掉）');
  eq(db.prepare("SELECT value FROM wa_settings WHERE key = 'agent.self_rules'").get() ?? null, null, 'F11 恢复不写世界（规则清单仍为空）');
}

// ── G 接线在册 ─────────────────────────────────────────────────────
function groupG(): void {
  console.log('\n=== G 接线在册（IPC / 页面四态 / digest / 观感表 / 本模块不改世界）===');
  const ipc = RD('apps/worker-ant-desktop/src/main/ipc/admin.ipc.ts');
  ok(ipc.includes('self-evolve-retire.js'), 'G1 IPC 从 core 引退役模块（零 electron 的判定层）');
  ok(ipc.includes("ipcMain.handle('selfEvolve:impact'"), 'G2 效能读口在册（selfEvolve:impact）');
  ok(ipc.includes("ipcMain.handle('selfEvolve:retire'") && ipc.includes('handleConfirmRetire'), 'G3 退役人闸在册（selfEvolve:retire / confirmRetire）');
  ok(ipc.includes("ipcMain.handle('selfEvolve:unretire'"), 'G4 恢复在册（selfEvolve:unretire）');
  ok(ipc.includes('confirmed: payload?.confirm === true'), 'G5 人闸以 confirm===true 为开关（默认拒）');

  const page = RD(`${RENDERER}/pages/SelfEvolvePage.tsx`);
  ok(page.includes('证据不足'), 'G6 ★自进化页含「证据不足」（证据不足不折算成 0）');
  for (const label of ["label: '变好'", "label: '变差'", "label: '无变化'", "label: '证据不足'"]) {
    ok(page.includes(label), `G7 四态上屏：${label}`);
  }
  ok(page.includes('report.windowDays') && page.includes('report.before') && page.includes('report.after'),
    'G8 效能列同时给判定态 + 样本量 + 观察窗（三段缺一不可）');
  ok(page.includes('selfEvolveRetire(') && page.includes('confirmDialog'), 'G9 退役按钮走人闸并先弹确认（不是一点就退）');

  const digest = RD(`${CORE}/self-evolve-digest.ts`);
  ok(digest.includes('retired: number') && digest.includes("status = 'retired' AND retire_at >= ?"), 'G10 digest 单列 retired 计数（按 retire_at 落窗）');

  const dash = RD(`${RENDERER}/pages/DashboardPage.tsx`);
  ok(/retired:\s*\{\s*label:\s*'已退役'/.test(dash), 'G11 观感表穷举态名（穷举 Record ⇒ 漏加即类型报错）');

  const nav = RD(`${RENDERER}/lib/navConfig.ts`);
  ok(!nav.includes('/self-evolve'), 'G12 不新增导航入口（方案边界⑤：下钻页不进 navConfig）');

  // 本模块"不改世界"：只有台账状态的 UPDATE，不得出现设置/技能的增删。
  const src = RD(`${CORE}/self-evolve-retire.ts`);
  ok(!src.includes('wa_settings'), 'G13 退役模块不碰设置表（不改世界）');
  ok(!src.includes('DELETE FROM'), 'G14 退役模块无 DELETE（不删提案、不删技能）');
  ok(!src.includes('wa_skills'), 'G15 退役模块不碰技能表');
  eq((src.match(/UPDATE wa_self_evolve_proposals/g) ?? []).length, 2, 'G16 只有两处台账 UPDATE（退役 / 恢复），且都带状态条件');
  ok(/UPDATE wa_self_evolve_proposals SET status = 'retired'[\s\S]{0,400}WHERE id = \? AND status = 'quarantined'/.test(src),
    'G17 退役 UPDATE 带 `AND status = quarantined`（并发/过期建议不会误退）');
}

(async () => {
  groupA();
  groupB();
  groupC();
  groupD();
  await groupE();
  groupF();
  groupG();
  console.log(`\n结果：${pass} 通过 / ${fail} 失败`);
  if (fail > 0) process.exit(1);
})();
