/**
 * rr_zx_20261204_11_c1 —— 批次 C「闭环可达（不切缺省闸）」的受控回归。
 *
 * 方案：`plans/improve/zx_20261204_11.md` §二 批次 C。
 * 基线（B4）：`closureOf` 要 `apply_result` 含「回归门通过」，而 `engine.self_evolve_verify_on` 缺省关；
 *   自愈线提案连 `verify_cmds` 都不带 ⇒ 即便开闸也永远缺 verify_evidence。
 *
 * 本套件守四件事：
 *   A 自愈线真的把默认回归门写进提案载荷（与 scan/model 线同源）；
 *   B 有命令 + 有实跑证据 ⇒ closureOf 可达 closed；缺任一 ⇒ open（判据不放松）；
 *   C 缺省闸仍关（不无证据切闸）；
 *   D Dashboard 把「为什么开环」说到开关上（有命令、无证据才显示）。
 */
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  DEFAULT_SELF_EVOLVE_VERIFY_CMDS,
  closureOf,
  ensureSelfEvolveTable,
  recordProposal,
  type SelfEvolveProposal,
} from '../apps/worker-ant-desktop/src/main/core/self-evolve.js';
import { BOOL_SETTING_KEYS, readBoolSettingDefaultOff } from '../apps/worker-ant-desktop/src/main/core/settings-bool.js';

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

function makeDb(): any {
  const db = new DatabaseSync(':memory:') as any;
  db.exec('CREATE TABLE IF NOT EXISTS wa_settings (key TEXT PRIMARY KEY, value TEXT)');
  ensureSelfEvolveTable(db);
  return db;
}
function row(over: Partial<SelfEvolveProposal> = {}): SelfEvolveProposal {
  return {
    id: 'p1',
    kind: 'rule',
    target: 'self_rules.x',
    payload_json: JSON.stringify({ text: '遇到 A 类异常先停手', verify_cmds: ['scripts/rr_x.ts'] }),
    status: 'applied',
    source: 'test',
    note: 'n',
    created_at: '2026-12-04 00:00:00',
    decided_at: null,
    decided_by: null,
    rollback_point: JSON.stringify({ setting_key: 'agent.self_rules', previous: null }),
    apply_result: '已应用 · 回归门通过：scripts/rr_x.ts',
    counter_evidence: 'assert: 出现同类异常时仍自动执行',
    counter_kind: 'assert',
    counter_required: 1,
    ...over,
  } as SelfEvolveProposal;
}

// ── A 自愈线带回归门 ──────────────────────────────────────────────────
function groupA(): void {
  console.log('\n=== A 自愈线把默认回归门写进载荷 ===');
  const db = makeDb();
  const r = recordProposal(db, {
    kind: 'rule', target: 'self_rules.a', payload: { text: '规则 A' },
    verifyCmds: DEFAULT_SELF_EVOLVE_VERIFY_CMDS, requireCounter: true, source: 'self_healing:test',
  });
  ok(r.ok, 'A1 提案落账');
  const stored = db.prepare('SELECT payload_json FROM wa_self_evolve_proposals WHERE id = ?').get((r as { id: string }).id) as { payload_json: string };
  const payload = JSON.parse(stored.payload_json) as { verify_cmds?: string[] };
  eq(payload.verify_cmds, [...DEFAULT_SELF_EVOLVE_VERIFY_CMDS], 'A2 载荷带默认 verify_cmds（不是只记在内存）');

  const monitor = read('apps/worker-ant-desktop/src/main/core/self-healing-monitor.ts');
  ok(monitor.includes('DEFAULT_SELF_EVOLVE_VERIFY_CMDS'), 'A3 自愈线 import 同一常量');
  ok(/recordProposal\(db, \{[\s\S]{0,400}verifyCmds: DEFAULT_SELF_EVOLVE_VERIFY_CMDS/.test(monitor), 'A4 自愈线 recordProposal 真传 verifyCmds');
}

// ── B 闭环判据可达且不放松 ────────────────────────────────────────────
function groupB(): void {
  console.log('\n=== B closureOf：四件齐才 closed，缺一即 open ===');
  const closed = closureOf(row());
  eq([closed.state, closed.missing], ['closed', []], 'B1 载荷+反例+回滚点+实跑证据 ⇒ closed');
  ok(closed.text.includes('闭环'), 'B2 closed 人话');

  const noRun = closureOf(row({ apply_result: '已应用' }));
  ok(noRun.state === 'open' && noRun.missing.includes('verify_evidence'), 'B3 有命令但无实跑证据 ⇒ open');

  const noCmd = closureOf(row({ payload_json: JSON.stringify({ text: '规则 A' }) }));
  // zx_20261208_1 S4：没绑命令与「有命令没跑」**不同名**了——缺件码由 verify_evidence 细化为 verify_cmds，
  //   语义未放松（两种都仍是 open、都不计闭环），只是界面能说清到底缺命令还是缺跑。
  ok(noCmd.state === 'open' && noCmd.missing.includes('verify_cmds'), 'B4 没绑命令 ⇒ 永不计闭环（不制造假证据）');

  const noCounter = closureOf(row({ counter_evidence: null, counter_required: 0 }));
  ok(noCounter.state === 'open' && noCounter.missing.includes('counter_evidence'), 'B5 缺反例 ⇒ open');

  const noRollback = closureOf(row({ rollback_point: null }));
  ok(noRollback.state === 'open' && noRollback.missing.includes('rollback_point'), 'B6 缺回滚点 ⇒ open');
}

// ── C 缺省闸仍关 ──────────────────────────────────────────────────────
function groupC(): void {
  console.log('\n=== C 回归门缺省仍关（无 A/B 不切闸） ===');
  ok((BOOL_SETTING_KEYS as readonly string[]).includes('engine.self_evolve_verify_on'), 'C1 键在布尔名单');
  eq(readBoolSettingDefaultOff(makeDb(), 'engine.self_evolve_verify_on'), false, 'C2 空库 ⇒ 缺省关');
}

// ── D Dashboard 提示 ──────────────────────────────────────────────────
function groupD(): void {
  console.log('\n=== D Dashboard：开环要说到开关上 ===');
  const page = read('apps/worker-ant-desktop/renderer/src/pages/DashboardPage.tsx');
  ok(page.includes('回归门未跑'), 'D1 有提示文案');
  ok(page.includes('「提案应用后跑回归门」缺省关'), 'D2 指向设置项（人话）');
  ok(page.includes("verifyCmds.length > 0 && !String(p.apply_result ?? '').includes('回归门通过')"), 'D3 只在「有命令、无实跑证据」时显示');
  ok(page.includes('失败即回滚'), 'D4 说清开启后的后果');
}

groupA();
groupB();
groupC();
groupD();
console.log(`\n[rr_zx_20261204_11_c1] ${pass} passed, ${fail} failed`);
process.exit(fail === 0 ? 0 : 1);
