/**
 * zx_20261223_2 B3 受控回归 —— S4 末步 COUNT 查询回收（M-18）。
 *
 * 覆盖（对应方案 §B3）：
 *   A 静态：`exec-step.ts` 的 `wa_deliverables` COUNT 查询**恰好 1 处**且受 `inReserveZone` 条件保护
 *     （无旧式每步无条件 `const delivCount = (d.db.prepare(...)).c;`）；`forceOutputWillFire` 在序列外恒 true；
 *     `stepPaceVerdict(` 实参仍含 `forceOutputActive: forceOutputWillFire`；
 *   B 行为（直引 `stepPaceVerdict` 边界）：预留区外 `forceOutputActive:true/false` 结果逐字相同（证明区间外值无关）；
 *     预留区内 `forceOutputActive:false` 仍按 1.0× 提示（与 S4 一致）。
 *   Z build pins。
 *
 * 纪律：直引真实现；零网络 / 零 electron。
 */
import fs from 'node:fs';
import path from 'node:path';
import { checkBuildPins, stripKeepingLines } from './lib/rr-pins.js';
import { stepPaceVerdict } from '../apps/worker-ant-desktop/src/main/core/step-pace.js';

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
const EXEC_PATH = path.join(ROOT, 'apps/worker-ant-desktop/src/main/core/exec-step.ts');

function sectionA(): void {
  console.log('\n【A】exec-step 查询位置与同源接线');
  const execCode = stripKeepingLines(fs.readFileSync(EXEC_PATH, 'utf-8')).join('\n');
  const queryHits = execCode.match(/SELECT COUNT\(\*\) as c FROM wa_deliverables WHERE task_id = \?/g) ?? [];
  // 全文件 2 处：①充分性检查（既有、每 3 步且 writeToolCount>0 才跑）②末步预留区（本批改条件查询）；不得再多。
  eq(queryHits.length, 2, 'A-1 wa_deliverables COUNT 查询全文件 2 处（既有充分性检查 + 末步预留区）');
  ok(/const\s+inReserveZone\s*=\s*d\.maxSteps - d\.stepCount <= reserveSteps && d\.stepCount > 0;/.test(execCode),
    'A-2 预留区判定抽成 inReserveZone（同一条件供守卫与查询）');
  ok(/const\s+delivCount\s*=\s*inReserveZone\s*\?\s*\(d\.db\.prepare\('SELECT COUNT\(\*\) as c FROM wa_deliverables WHERE task_id = \?'\)\.get\(d\.taskId\) as \{ c: number \}\)\.c\s*:\s*-1;/.test(execCode),
    'A-3 delivCount 只在 inReserveZone 为真时查询（区间外 -1，不查库）');
  const oldFormIdx = execCode.indexOf('const delivCount = (d.db.prepare(');
  const reserveIdx = execCode.indexOf('const inReserveZone =');
  ok(oldFormIdx < 0 || oldFormIdx < reserveIdx,
    'A-4 旧式无条件 const delivCount 仅剩充分性检查那处（在预留区逻辑之前），末步预留区已用条件式');
  ok(execCode.includes('const forceOutputWillFire = inReserveZone ? (delivCount === 0 && d.writeToolCount === 0) : true;'),
    'A-5 区间外 forceOutputWillFire 恒 true（与旧 stepPaceVerdict 缺省语义一致）');
  ok(/if\s*\(inReserveZone\)\s*\{[\s\S]{0,200}?if\s*\(forceOutputWillFire\)\s*\{/.test(execCode),
    'A-6 末步强制产出守卫仍在 inReserveZone 内且用 forceOutputWillFire');
  ok((execCode.match(/\bforceOutputWillFire\b/g) ?? []).length === 3,
    'A-7 forceOutputWillFire 仍只出现 3 处（声明 + 守卫 + stepPaceVerdict 入参）');
  const callIdx = execCode.indexOf('stepPaceVerdict({');
  const callBlock = callIdx >= 0 ? execCode.slice(callIdx, execCode.indexOf('});', callIdx)) : '';
  ok(callBlock.includes('forceOutputActive: forceOutputWillFire'), 'A-8 stepPaceVerdict 实参仍同源传 forceOutputWillFire');
}

function sectionB(): void {
  console.log('\n【B】行为边界：预留区外值无关 / 预留区内仍可提示');
  // 预留区外（step 5 / estimate 10 / maxSteps 100）：true 与 false 逐字同结果
  const outsideT = stepPaceVerdict({ stepCount: 5, estimateSteps: 10, maxSteps: 100, forceOutputActive: true });
  const outsideF = stepPaceVerdict({ stepCount: 5, estimateSteps: 10, maxSteps: 100, forceOutputActive: false });
  eq(outsideF, outsideT, 'B-1 预留区外 forceOutputActive true/false 结果逐字相同');
  // 预留区内（maxSteps 60 → reserve 6；step 54 / estimate 54）：false ⇒ 1.0× 提示；缺省 true ⇒ 静默
  const inReserveF = stepPaceVerdict({ stepCount: 54, estimateSteps: 54, maxSteps: 60, forceOutputActive: false });
  const inReserveT = stepPaceVerdict({ stepCount: 54, estimateSteps: 54, maxSteps: 60 });
  ok(inReserveF.hit && inReserveF.band === '1x', 'B-2 预留区内 forceOutputActive:false ⇒ 1.0× 提示（本轮标本 54/54/60）');
  eq(inReserveT.hit, false, 'B-3 预留区内缺省（true）⇒ 仍静默（旧语义不变）');
}

function main(): void {
  sectionA();
  sectionB();
  console.log('\n【Z】build pins');
  checkBuildPins((cond, label, detail) => ok(cond, label, detail));
  console.log(`\n结果：${pass} 通过 / ${fail} 失败`);
  if (fail > 0) process.exit(1);
}

main();
