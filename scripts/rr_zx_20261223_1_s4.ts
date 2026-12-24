/**
 * zx_20261223_1 S4 受控回归 —— 步数上限防空转（写探针不算交付）（core）。
 *
 * 病根（本轮监控 M-03 / 方案 §S4）：本规划任务第 60 步撞步数上限时方案文件尚未落盘（验收 0/6）——
 *   ① `core/exec-step.ts` 末步强制产出守卫 `delivCount === 0 && d.writeToolCount === 0` 被 13 次探针
 *      `write_file` 短路（`writeToolCount > 0`）⇒ 不触发；② `core/step-pace.ts` 在末步预留区
 *      （`maxSteps - stepCount <= reserve`：60−54=6 ≤ 6）主动静默「把接力交给末步强制产出」⇒ 双沉默。
 *
 * 修复：`stepPaceVerdict` 增可选入参 `forceOutputActive?: boolean`（**缺省 true = 旧语义**，预留区仍静默）；
 *   `exec-step.ts` 把守卫表达式抽成同源判定 `forceOutputWillFire = delivCount === 0 && d.writeToolCount === 0`
 *   并作为 `forceOutputActive` 传入——守卫不会触发时，预留区照常按 1.0×/1.5× 提示「请优先收口」。
 *
 * 覆盖（真源直引 `stepPaceVerdict`）：
 *   A 正例：`stepCount=54, estimateSteps=54, maxSteps=60, forceOutputActive:false` ⇒ `hit=true, band='1x'`
 *     （本任务标本复现）；
 *   B 反例：同参 `forceOutputActive:true` ⇒ `hit=false`；兼容例：同参**缺省** ⇒ `hit=false`（与旧 C-9 同）；
 *   C 边界：`forceOutputActive:false` 在**非预留区**行为不变（1.0× / 1.5× 各一次、开关关零提示、
 *     已提示状态不重复）；且 `forceOutputActive:false` 时 1.5× 档（预留区内）也按原 1.5× 文案提示；
 *   D 静态接线：`exec-step.ts` 的 `stepPaceVerdict({ ... })` 含 `forceOutputActive: forceOutputWillFire`；
 *     `forceOutputWillFire = delivCount === 0 && d.writeToolCount === 0` 唯一一份且被守卫与提示**同源**使用；
 *     `step-pace.ts` 的 `maxSteps - stepCount <= reserve` 判断仍在但受 `forceOutputActive` 约束；
 *     守卫条件本身未改；两模块不暂停、不改 maxSteps；
 *   Z build pins。
 *
 * 纪律：直引真源（改签名即编译期红）；零网络 / 零 electron / 零 LLM。
 */
import fs from 'node:fs';
import path from 'node:path';
import { checkBuildPins, stripKeepingLines } from './lib/rr-pins.js';
import { stepPaceVerdict, stepReserveStepsOf } from '../apps/worker-ant-desktop/src/main/core/step-pace.js';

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

const ROOT = path.join(__dirname, '..');
const readSrc = (rel: string): string => fs.readFileSync(path.join(ROOT, rel), 'utf-8');
const codeOf = (rel: string): string => stripKeepingLines(readSrc(rel)).join('\n');

function main(): void {
  // 本任务标本：60 步上限、开工估算 54 步、第 54 步（60−54=6 ≤ reserve=max(3,ceil(6))=6 ⇒ 末步预留区）
  const SPEC = { stepCount: 54, estimateSteps: 54, maxSteps: 60 };

  console.log('\n【A】正例：forceOutputActive=false（守卫不会触发）⇒ 预留区不再静默，1.0× 命中');
  {
    eq(stepReserveStepsOf(60), 6, 'A-0 maxSteps=60 ⇒ reserve=6（60−54=6 ≤ 6 确在预留区）');
    ok(SPEC.maxSteps - SPEC.stepCount <= stepReserveStepsOf(SPEC.maxSteps), 'A-1 标本参数确在末步预留区');
    const v = stepPaceVerdict({ ...SPEC, forceOutputActive: false });
    eq(v.hit, true, 'A-2 ★forceOutputActive:false ⇒ hit=true（本任务标本复现）');
    eq(v.band, '1x', 'A-3 ★band=1x（54 步 = 估算 54 步 ⇒ 1.0× 档）');
    ok(v.text.includes('[步数节奏]') && v.text.includes('54 步') && v.text.includes('请优先收口'),
      'A-4 文案为既有 1.0× 提示（请优先收口）', v.text);
    eq(v.nextState, { at1x: true, at15x: false }, 'A-5 nextState 标记 1.0× 已提示');
    // 同一标本、状态已提示：不再重复。
    eq(stepPaceVerdict({ ...SPEC, forceOutputActive: false, state: v.nextState }).hit, false,
      'A-6 同参已提示后不重复（仍走原 1.0× 去重）');
  }

  console.log('\n【B】反例 / 兼容：forceOutputActive=true 或缺省 ⇒ 预留区仍静默（旧语义不变）');
  {
    eq(stepPaceVerdict({ ...SPEC, forceOutputActive: true }).hit, false,
      'B-1 ★forceOutputActive:true ⇒ hit=false（末步强制产出会接管，预留区静默）');
    eq(stepPaceVerdict({ ...SPEC }).hit, false,
      'B-2 ★缺省 forceOutputActive ⇒ hit=false（与旧 rr_zx_20261219_4_s5 C-9 同）');
    eq(stepPaceVerdict({ ...SPEC, forceOutputActive: undefined }).hit, false,
      'B-3 显式 undefined ⇒ 同缺省（旧语义）');
    eq(stepPaceVerdict({ ...SPEC, forceOutputActive: true }).band, null, 'B-4 反例 band=null');
    // 旧 C-9 同形参数（maxSteps=20 → reserve=3；17 步，20−17=3 ≤ 3）
    eq(stepPaceVerdict({ stepCount: 17, estimateSteps: 10, maxSteps: 20 }).hit, false,
      'B-5 旧 C-9 同参（缺省）仍不提示');
    eq(stepPaceVerdict({ stepCount: 17, estimateSteps: 10, maxSteps: 20, forceOutputActive: true }).hit, false,
      'B-6 C-9 同参 + forceOutputActive:true 仍不提示');
    eq(stepPaceVerdict({ stepCount: 17, estimateSteps: 10, maxSteps: 20, forceOutputActive: false }).hit, true,
      'B-7 C-9 同参 + forceOutputActive:false ⇒ 提示（解除静默）');
  }

  console.log('\n【C】边界：forceOutputActive=false 在非预留区行为不变（1.0× / 1.5× 各一次、开关关零提示）');
  {
    const base = { stepCount: 10, estimateSteps: 10, maxSteps: 100 };
    const v1 = stepPaceVerdict({ ...base, forceOutputActive: false });
    ok(v1.hit && v1.band === '1x' && v1.text.includes('10 步') && v1.text.includes('估算 10 步'),
      'C-1 非预留区 forceOutputActive:false 的 1.0× 命中一次', v1.text);
    eq(v1.text, stepPaceVerdict(base).text, 'C-2 1.0× 文案与缺省逐字相同（未改文案）');
    eq(stepPaceVerdict({ ...base, forceOutputActive: false, state: v1.nextState }).hit, false,
      'C-3 1.0× 同一档不重复提示');
    const v15 = stepPaceVerdict({ stepCount: 15, estimateSteps: 10, maxSteps: 100, state: v1.nextState, forceOutputActive: false });
    ok(v15.hit && v15.band === '1.5x' && v15.text.includes('1.5×'), 'C-4 1.5× 命中一次', v15.text);
    eq(v15.text, stepPaceVerdict({ stepCount: 15, estimateSteps: 10, maxSteps: 100, state: v1.nextState }).text,
      'C-5 1.5× 文案与缺省逐字相同（未改文案）');
    eq(stepPaceVerdict({ stepCount: 99, estimateSteps: 10, maxSteps: 100, state: v15.nextState, forceOutputActive: false }).hit, false,
      'C-6 两档后不再提示');
    eq(stepPaceVerdict({ ...base, enabled: false, forceOutputActive: false }).hit, false,
      'C-7 开关关零提示（forceOutputActive:false 不绕过开关）');
    eq(stepPaceVerdict({ stepCount: 10, estimateSteps: 0, maxSteps: 100, forceOutputActive: false }).hit, false,
      'C-8 估算缺失不提示（不编）');
    eq(stepPaceVerdict({ stepCount: 10, estimateSteps: 20, maxSteps: 0, forceOutputActive: false }).hit, false,
      'C-9 maxSteps=0 不提示');
    eq(stepPaceVerdict({ stepCount: 0, estimateSteps: 20, maxSteps: 100, forceOutputActive: false }).hit, false,
      'C-10 0 步不提示');
    eq(stepPaceVerdict({ stepCount: 10, estimateSteps: 10, maxSteps: 100, state: { at1x: false, at15x: true }, forceOutputActive: false }).hit, false,
      'C-11 at15x 已在 ⇒ 不补发较低档');
    // 预留区内 forceOutputActive:false 仍按原 1.5× 档（估算 10、1.5×=15；maxSteps=20 → reserve=3，17 步在预留区）
    const r15 = stepPaceVerdict({ stepCount: 17, estimateSteps: 10, maxSteps: 20, state: v1.nextState, forceOutputActive: false });
    ok(r15.hit && r15.band === '1.5x' && r15.text.includes('1.5×'), 'C-12 预留区 forceOutputActive:false 走原 1.5× 档文案不变', r15.text);
    eq(r15.text, stepPaceVerdict({ stepCount: 17, estimateSteps: 10, maxSteps: 100, state: v1.nextState }).text,
      'C-13 同一步数在预留区/非预留区（forceOutputActive:false）的 1.5× 文案逐字相同');
  }

  console.log('\n【D】静态接线、同源守卫与边界纪律');
  {
    const execCode = codeOf('apps/worker-ant-desktop/src/main/core/exec-step.ts');
    const paceCode = codeOf('apps/worker-ant-desktop/src/main/core/step-pace.ts');

    // 1) 守卫表达式抽成同源判定（唯一一份）：delivCount === 0 && d.writeToolCount === 0
    const guardLit = (execCode.match(/delivCount === 0 && d\.writeToolCount === 0/g) ?? []).length;
    eq(guardLit, 1, 'D-1 ★守卫表达式 `delivCount === 0 && d.writeToolCount === 0` 全文件恰好 1 处（同一条尺）');
    ok(/const\s+inReserveZone\s*=\s*d\.maxSteps - d\.stepCount <= reserveSteps && d\.stepCount > 0;/.test(execCode)
      && /const\s+delivCount\s*=\s*inReserveZone\s*\?\s*\(d\.db\.prepare\('SELECT COUNT\(\*\) as c FROM wa_deliverables WHERE task_id = \?'\)\.get\(d\.taskId\) as \{ c: number \}\)\.c\s*:\s*-1;/.test(execCode),
      'D-2 ★delivCount 查询仍在（wa_deliverables 按 task_id 计数，未改口径）且仅在末步预留区执行（zx_20261223_2 B3）');
    ok(execCode.includes('const forceOutputWillFire = inReserveZone ? (delivCount === 0 && d.writeToolCount === 0) : true;'),
      'D-3 ★抽成同源判定 `forceOutputWillFire`（预留区外恒 true，行为不变）');
    eq((execCode.match(/\bforceOutputWillFire\b/g) ?? []).length, 3,
      'D-4 ★forceOutputWillFire 只出现 3 处：声明 + 守卫 if + stepPaceVerdict 入参（不另写判据）');
    ok(/if\s*\(forceOutputWillFire\)\s*\{/.test(execCode),
      'D-5 ★末步强制产出守卫改用 forceOutputWillFire（守卫条件本身不变）');

    // 2) stepPaceVerdict 调用传入 forceOutputActive（同源变量）
    const callIdx = execCode.indexOf('stepPaceVerdict({');
    ok(callIdx >= 0, 'D-6 exec-step 调 stepPaceVerdict');
    const callBlock = execCode.slice(callIdx, execCode.indexOf('});', callIdx));
    ok(callBlock.includes('forceOutputActive: forceOutputWillFire'),
      'D-7 ★exec-step 的 stepPaceVerdict( 调用含 `forceOutputActive: forceOutputWillFire`', callBlock);
    // 守卫与提示在同一函数体内（forceOutputWillFire 声明在守卫之前、调用在之后）
    const declIdx = execCode.indexOf('const forceOutputWillFire =');
    const guardIdx = execCode.indexOf('if (forceOutputWillFire) {');
    ok(declIdx > 0 && declIdx < guardIdx && guardIdx < callIdx,
      'D-8 ★顺序：声明 forceOutputWillFire → 守卫使用 → stepPaceVerdict 传参（同作用域）');

    // 3) step-pace：预留区判断仍在但受 forceOutputActive 约束
    ok(/maxSteps - stepCount <= reserve && forceOutputActive/.test(paceCode),
      'D-9 ★step-pace 的 `maxSteps - stepCount <= reserve` 判断仍在且受 forceOutputActive 约束');
    ok(/if\s*\([^)]*maxSteps - stepCount <= reserve[^)]*\)\s*return noHit;/.test(paceCode),
      'D-10 预留区命中仍 return noHit（未删判断）');
    ok(paceCode.includes('forceOutputActive?: boolean'),
      'D-11 入参类型含可选 `forceOutputActive?: boolean`');
    ok(/const\s+forceOutputActive\s*=\s*input\.forceOutputActive !== false;/.test(paceCode),
      'D-12 ★缺省 true 语义：`input.forceOutputActive !== false`（缺省/undefined/true ⇒ 预留区静默）');
    // 提示文案未改
    ok(paceCode.includes('已达 1.5×') && paceCode.includes('已达 1.0×'),
      'D-13 1.0× / 1.5× 提示文案仍在（1.5× 档文字不变）');
    // 边界纪律：不暂停、不改 maxSteps
    ok(!/pauseTask\(|\.maxSteps\s*=/.test(paceCode), 'D-14 step-pace 不暂停、不改 maxSteps');
    // 接线只落在 core 两文件（本里程碑不改 renderer / 不改 estimate-calibration）
    ok(execCode.includes('forceOutputActive') && paceCode.includes('forceOutputActive'),
      'D-15 forceOutputActive 接线落在 core（exec-step 传参 + step-pace 收参）');
    const calSrc = readSrc('apps/worker-ant-desktop/src/main/core/estimate-calibration.ts');
    ok(!calSrc.includes('forceOutputActive'), 'D-16 estimate-calibration.ts 未改（不碰估算口径）');
  }

  console.log('\n【Z】build pins');
  checkBuildPins((cond, label, detail) => ok(cond, label, detail));
  console.log(`\n结果：${pass} 通过 / ${fail} 失败`);
  if (fail > 0) process.exit(1);
}

main();
