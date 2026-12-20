/**
 * zx_20261220_2 S3 受控回归 —— 自省提案跨终态去重与证据增量闸。
 *
 * 覆盖（真源直引）：
 *   A `proposalDedupeVerdict` / `evidenceIncrementOk` / `proposalContentKey`：pending/终态/证据增量（1.5× 边界）/缺失证据/内容不同；
 *   B 生产者集成（`generateDenialRuleProposals`）：隔离后同证据不再产 pending；回滚后证据显著更强可重新立项；pending_exists 保留；
 *   C 静态覆盖：全部生产者与模型候选/自愈提案都走同一判据；终态清单与状态词表互补。
 * 纪律：注入固定 now；不依赖真实墙钟；断言文案不含失败字形；零网络。
 */
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  TERMINAL_PROPOSAL_STATUSES,
  SELF_EVOLVE_REPROPOSE_EVIDENCE_RATIO,
  evidenceIncrementOk,
  proposalContentKey,
  proposalDedupeVerdict,
} from '../apps/worker-ant-desktop/src/main/core/self-evolve-dedupe.js';
import { SELF_EVOLVE_STATUSES, ensureSelfEvolveTable } from '../apps/worker-ant-desktop/src/main/core/self-evolve.js';
import { DENIAL_RULE_TEMPLATES, generateDenialRuleProposals } from '../apps/worker-ant-desktop/src/main/core/self-evolve-scan.js';

let pass = 0;
let fail = 0;
function ok(cond: boolean, label: string, detail?: string): void {
  if (cond) { pass++; console.log(`  ok ${label}${detail ? ` — ${detail}` : ''}`); }
  else { fail++; console.error(`  FAIL ${label}${detail ? ` — ${detail}` : ''}`); }
}
function eq(actual: unknown, expect: unknown, label: string): void {
  const a = JSON.stringify(actual); const e = JSON.stringify(expect);
  ok(a === e, label, `${a} vs ${e}`);
}

const root = path.join(__dirname, '..');
const read = (rel: string): string => fs.readFileSync(path.join(root, rel), 'utf-8');

function makeDb(): DatabaseSync {
  const db = new DatabaseSync(':memory:');
  ensureSelfEvolveTable(db as never);
  db.exec(`CREATE TABLE wa_settings (key TEXT PRIMARY KEY, value TEXT);`);
  db.exec(`CREATE TABLE wa_task_runtime_evidence (id TEXT PRIMARY KEY, created_at TEXT, deny_reason TEXT);`);
  return db;
}
function insertProposal(db: DatabaseSync, id: string, kind: string, target: string, status: string, payload: unknown, createdAt = '2026-12-01 00:00:00'): void {
  db.prepare('INSERT INTO wa_self_evolve_proposals (id, kind, target, payload_json, status, created_at) VALUES (?,?,?,?,?,?)')
    .run(id, kind, target, JSON.stringify(payload), status, createdAt);
}

function main(): void {
  console.log('\n【A】proposalDedupeVerdict 纯判据');
  {
    eq(TERMINAL_PROPOSAL_STATUSES.slice().sort(), ['quarantined', 'rejected', 'retired', 'rolled_back'], 'A-1 终态清单含 rejected/rolled_back/quarantined/retired');
    const complement = SELF_EVOLVE_STATUSES.filter((s) => !TERMINAL_PROPOSAL_STATUSES.includes(s as never)).sort();
    eq(complement, ['applied', 'approved', 'pending', 'unverified'], 'A-2 与状态词表互补（不误把 applied/unverified 当终态）');
    eq(SELF_EVOLVE_REPROPOSE_EVIDENCE_RATIO, 1.5, 'A-3 证据增量倍率常量 1.5');
    eq(proposalContentKey('rule', { text: '  同一 句话 ' }), '同一 句话', 'A-4 rule 内容键归一空白');
    eq(proposalContentKey('threshold', { current: 10, suggested: 15 }), '10→15', 'A-5 threshold 内容键 current→suggested');
    eq(evidenceIncrementOk(100, 149), false, 'A-6 100→149 未达 1.5× 不算更强');
    eq(evidenceIncrementOk(100, 150), true, 'A-7 100→150 恰达 1.5× 允许');
    eq(evidenceIncrementOk(100, 151), true, 'A-8 100→151 更强允许');
    eq(evidenceIncrementOk(null, 999), false, 'A-9 前次缺失证据 ⇒ 不能证明更强');
    eq(evidenceIncrementOk(100, null), false, 'A-10 本次缺失证据 ⇒ 不能证明更强');
    eq(evidenceIncrementOk(0, 1), true, 'A-11 前次 0 → 本次 1 视为有增量');

    const db = makeDb();
    insertProposal(db, 'p1', 'rule', 'self_rules.illegal_char', 'pending', { text: DENIAL_RULE_TEMPLATES.illegal_char, evidenceCount: 374 });
    eq(proposalDedupeVerdict(db as never, { kind: 'rule', target: 'self_rules.illegal_char', text: DENIAL_RULE_TEMPLATES.illegal_char, evidenceCount: 999 }).skip, 'pending_exists', 'A-12 同目标 pending 优先判 pending_exists');

    const db2 = makeDb();
    insertProposal(db2, 'q1', 'rule', 'self_rules.illegal_char', 'quarantined', { text: DENIAL_RULE_TEMPLATES.illegal_char, evidenceCount: 374 });
    const same = proposalDedupeVerdict(db2 as never, { kind: 'rule', target: 'self_rules.illegal_char', text: DENIAL_RULE_TEMPLATES.illegal_char, evidenceCount: 374 });
    ok(same.skip === 'evidence_not_new' || same.skip === 'terminal_exists', 'A-13 隔离后同证据阻断', String(same.skip));
    eq(proposalDedupeVerdict(db2 as never, { kind: 'rule', target: 'self_rules.illegal_char', text: DENIAL_RULE_TEMPLATES.illegal_char, evidenceCount: 561 }).skip, null, 'A-14 隔离后证据 1.5×（561）允许重提');

    const db3 = makeDb();
    insertProposal(db3, 'r1', 'rule', 'self_rules.not_in_whitelist', 'rolled_back', { text: DENIAL_RULE_TEMPLATES.not_in_whitelist, evidenceCount: 100 });
    eq(proposalDedupeVerdict(db3 as never, { kind: 'rule', target: 'self_rules.not_in_whitelist', text: DENIAL_RULE_TEMPLATES.not_in_whitelist, evidenceCount: 149 }).skip, 'evidence_not_new', 'A-15 回滚后 100→149 阻断');
    eq(proposalDedupeVerdict(db3 as never, { kind: 'rule', target: 'self_rules.not_in_whitelist', text: DENIAL_RULE_TEMPLATES.not_in_whitelist, evidenceCount: 150 }).skip, null, 'A-16 回滚后 100→150 放行');

    const db4 = makeDb();
    insertProposal(db4, 'x1', 'rule', 'self_rules.foo', 'rejected', { text: '旧规则' });
    eq(proposalDedupeVerdict(db4 as never, { kind: 'rule', target: 'self_rules.foo', text: '旧规则', evidenceCount: 50 }).skip, 'terminal_exists', 'A-17 rejected 且前次无证据计数 ⇒ 阻断');
    eq(proposalDedupeVerdict(db4 as never, { kind: 'rule', target: 'self_rules.foo', text: '完全不同的新规则', evidenceCount: 50 }).skip, null, 'A-18 同目标但拟议内容不同 ⇒ 不误杀');

    const db5 = makeDb();
    insertProposal(db5, 't1', 'threshold', 'self_healing.daemon_stale_minutes', 'rolled_back', { current: 10, suggested: 15 });
    eq(proposalDedupeVerdict(db5 as never, { kind: 'threshold', target: 'self_healing.daemon_stale_minutes', payload: { current: 10, suggested: 15 } }).skip, 'terminal_exists', 'A-19 threshold 同内容无证据计数 ⇒ 阻断');
    eq(proposalDedupeVerdict(db5 as never, { kind: 'threshold', target: 'self_healing.daemon_stale_minutes', payload: { current: 10, suggested: 20 } }).skip, null, 'A-20 threshold 新取值（内容不同）⇒ 放行');
    db.close(); db2.close(); db3.close(); db4.close(); db5.close();
  }

  console.log('\n【B】生产者集成（generateDenialRuleProposals）');
  {
    const now = Date.parse('2026-12-20T00:00:00Z');
    const db = makeDb();
    const ins = db.prepare('INSERT INTO wa_task_runtime_evidence (id, created_at, deny_reason) VALUES (?,?,?)');
    for (let i = 0; i < 20; i++) ins.run(`a${i}`, '2026-12-19 00:00:00', 'deny_kind=illegal_char; x');
    for (let i = 0; i < 20; i++) ins.run(`b${i}`, '2026-12-19 00:00:00', 'deny_kind=redirection; x');
    for (let i = 0; i < 20; i++) ins.run(`c${i}`, '2026-12-19 00:00:00', 'deny_kind=exploration_limit; x');
    insertProposal(db, 'q1', 'rule', 'self_rules.illegal_char', 'quarantined', { text: DENIAL_RULE_TEMPLATES.illegal_char, evidenceCount: 374 });
    insertProposal(db, 'r1', 'rule', 'self_rules.redirection', 'rolled_back', { text: DENIAL_RULE_TEMPLATES.redirection, evidenceCount: 5 });
    insertProposal(db, 'p1', 'rule', 'self_rules.exploration_limit', 'pending', { text: DENIAL_RULE_TEMPLATES.exploration_limit, evidenceCount: 1 });
    const r = generateDenialRuleProposals(db as never, { now, windowDays: 30, minCount: 20 });
    eq(r.created.map((x) => x.kind), ['redirection'], 'B-1 仅证据显著更强的 redirection 重新立项；quarantined 阻断，pending 不重投');
    const ill = r.skipped.find((s) => s.kind === 'illegal_char' && (s.reason === 'evidence_not_new' || s.reason === 'terminal_exists'));
    ok(!!ill, 'B-2 illegal_char 跳过原因带终态/证据不足', JSON.stringify(r.skipped));
    ok(r.skipped.some((s) => s.kind === 'exploration_limit' && s.reason === 'pending_exists'), 'B-3 既有 pending_exists 原因保留');
    const pendingCounts = db.prepare("SELECT target, COUNT(*) c FROM wa_self_evolve_proposals WHERE status='pending' GROUP BY target").all() as Array<{ target: string; c: number }>;
    eq(pendingCounts.find((x) => x.target === 'self_rules.illegal_char'), undefined, 'B-4 illegal_char 未新增 pending');
    eq(pendingCounts.find((x) => x.target === 'self_rules.exploration_limit')?.c, 1, 'B-5 exploration_limit pending 仍只有原 1 条');
    eq(pendingCounts.find((x) => x.target === 'self_rules.redirection')?.c, 1, 'B-6 redirection 新增 1 条 pending');
    db.close();
  }

  console.log('\n【C】静态覆盖与枚举穷举');
  {
    const scan = read('apps/worker-ant-desktop/src/main/core/self-evolve-scan.ts');
    const calls = (scan.match(/proposalDedupeVerdict\(/g) ?? []).length;
    ok(calls >= 10, 'C-1 self-evolve-scan 各生产者统一走 proposalDedupeVerdict', `count=${calls}`);
    const prop = read('apps/worker-ant-desktop/src/main/core/self-evolve-propose.ts');
    ok(prop.includes('proposalDedupeVerdict(') && !prop.includes('hasPendingProposalFor'), 'C-2 模型候选落库走同一判据');
    const heal = read('apps/worker-ant-desktop/src/main/core/self-healing-monitor.ts');
    ok(heal.includes('proposalDedupeVerdict('), 'C-3 自愈阈提案走同一判据');
    ok(scan.includes("'terminal_exists'") && scan.includes("'evidence_not_new'"), 'C-4 scan 跳过原因枚举含新值');
    ok(scan.includes("'terminal_exists' | 'evidence_not_new'") || scan.includes("'evidence_not_new' | 'terminal_exists'"), 'C-5 跳过原因类型已扩展');
  }

  console.log(`\n[rr_zx_20261220_2_s3] ${pass} passed, ${fail} failed`);
  process.exit(fail > 0 ? 1 : 0);
}
main();
