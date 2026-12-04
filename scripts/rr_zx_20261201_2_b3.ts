/**
 * zx_20261201_2 B3 受控回归——里程碑空提示必须给出"加哪一行"，且不改变有号时的行为。
 */
import { milestoneEmptyNotice, collectMilestones } from '../apps/worker-ant-desktop/src/main/core/task-accounting.js';

let pass = 0;
let fail = 0;
function ok(cond: boolean, label: string, detail?: string): void {
  if (cond) { pass++; console.log(`  PASS ${label}${detail ? ` — ${detail}` : ''}`); }
  else { fail++; console.error(`  FAIL ${label}${detail ? ` — ${detail}` : ''}`); }
}

const withS = milestoneEmptyNotice({
  found: 0, gateOk: true, hasDocDeliverable: true,
  docsText: '本方案按 S1–S7 推进：S1 形制；S2 感官；S3 表达。',
});
ok(withS.includes('里程碑编号：S1–S7'), '有 S 号无声明 ⇒ 提示声明行', withS);
ok(withS.includes('重新扫描方案'), '提示给出重扫动作', withS);

const plain = milestoneEmptyNotice({
  found: 0, gateOk: true, hasDocDeliverable: true,
  docsText: '这是一份普通方案，没有里程碑号。',
});
ok(plain.includes('M0–Mn') && plain.includes('里程碑编号：S1–S7'), '无号 ⇒ 同时提示 M 与声明行', plain);

// 有号时不发空提示（旧行为逐字不变：空串）。
const has = milestoneEmptyNotice({ found: 2, gateOk: true, hasDocDeliverable: true, docsText: 'M1/M2' });
ok(has === '', '有号 ⇒ 不发空提示');

// 声明行本身不参与取号，但文中用到的 S1–S7 全取到。
const found = [...collectMilestones('> 里程碑编号：S1–S7\nS1 形制；S2 感官；S7 收口。')].sort();
ok(found.join(',') === 'S1,S2,S7', '声明式取号只取文中用到的号', found.join(','));

console.log(`\n[rr_zx_20261201_2_b3] ${pass} passed, ${fail} failed`);
if (fail > 0) process.exit(1);
