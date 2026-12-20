/**
 * zx_20261219_4 S5 受控回归 —— 同参只读重复提示 + 步数节奏提示（方案 §四 S5）。
 *
 * 覆盖（真源直引）：
 *   A `advanceRepeatRead` 纯函数：首现不命中 / 二现命中（带步号）/ 三现不再命中（每指纹一次）/
 *       不同参数不命中 / 窗口外不命中 / maxFingerprints 有界；
 *   B `repeatReadNote` 文案 + `observeRepeatRead` 按 runKey 隔离与 reset；
 *   C `stepPaceVerdict`：estimate 缺失/maxSteps 0/步数 0 不提示；1.0× 一次；1.5× 一次；
 *       末步预留区间不提示（让末步强制产出接管）；开关关不提示；`stepReserveStepsOf` 同公式；
 *   D 接线与开关：exec-step 调两纯函数、探索调用不入 A3 `stepFps`、不改 maxSteps 不暂停；
 *       `engine.step_pace_advice` 在 BOOL_SETTING_KEYS 且设置页高级区有中文名（缺省开不在缺省关集合）。
 */
import fs from 'node:fs';
import path from 'node:path';
import {
  advanceRepeatRead,
  repeatReadNote,
  observeRepeatRead,
  resetRepeatReadTracker,
  repeatReadRunKey,
  EMPTY_REPEAT_READ_STATE,
  REPEAT_READ_WINDOW_STEPS,
  type RepeatReadState,
} from '../apps/worker-ant-desktop/src/main/core/repeat-read.js';
import {
  stepPaceVerdict,
  stepReserveStepsOf,
  STEP_PACE_SETTING_KEY,
} from '../apps/worker-ant-desktop/src/main/core/step-pace.js';
import { BOOL_SETTING_KEYS } from '../apps/worker-ant-desktop/src/main/core/settings-bool.js';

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
const FP = 'read_file:{"filePath":"a.ts"}';

function main(): void {
  console.log('\n【A】advanceRepeatRead 纯函数');
  {
    let r = advanceRepeatRead(EMPTY_REPEAT_READ_STATE, [{ fp: FP, step: 1 }]);
    eq(r.hit, null, 'A-1 首现不命中');
    r = advanceRepeatRead(r.next, [{ fp: FP, step: 2 }]);
    eq(r.hit, { fp: FP, firstStep: 1, step: 2 }, 'A-2 窗口内二现命中（firstStep=1, step=2）');
    const r3 = advanceRepeatRead(r.next, [{ fp: FP, step: 3 }]);
    eq(r3.hit, null, 'A-3 三现不再命中（每指纹只提示一次）');
    const other = advanceRepeatRead(r.next, [{ fp: 'read_file:{"filePath":"b.ts"}', step: 3 }]);
    eq(other.hit, null, 'A-4 不同参数不命中');
    const far = advanceRepeatRead(EMPTY_REPEAT_READ_STATE, [{ fp: FP, step: 1 }, { fp: FP, step: 1 + REPEAT_READ_WINDOW_STEPS + 1 }]);
    eq(far.hit, null, 'A-5 超过窗口不命中');
    const sameStep = advanceRepeatRead(EMPTY_REPEAT_READ_STATE, [{ fp: FP, step: 5 }, { fp: FP, step: 5 }]);
    eq(sameStep.hit, null, 'A-6 同一步内重复调用不算跨步重复');
    // maxFingerprints 有界（最旧淘汰）
    let st: RepeatReadState = EMPTY_REPEAT_READ_STATE;
    for (let i = 1; i <= 5; i++) st = advanceRepeatRead(st, [{ fp: `read_file:{"filePath":"f${i}.ts"}`, step: i }], { maxFingerprints: 3 }).next;
    eq(Object.keys(st.seen).length, 3, 'A-7 状态指纹数受 maxFingerprints 约束（3）');
    ok(!('read_file:{"filePath":"f1.ts"}' in st.seen), 'A-8 最旧指纹被淘汰');
    const note = repeatReadNote({ fp: FP, firstStep: 1, step: 2 });
    ok(note.includes('第 1 步') && note.includes('第 2 步') && note.includes('read_file'), 'A-9 文案带首现/本次步号与可读调用', note);
  }

  console.log('\n【B】observeRepeatRead 按 runKey 隔离');
  {
    resetRepeatReadTracker();
    const k1 = repeatReadRunKey('task-a', 'run-1');
    const k2 = repeatReadRunKey('task-a', 'run-2');
    eq(observeRepeatRead(k1, 1, [FP]), null, 'B-1 run1 首现不命中');
    eq(observeRepeatRead(k1, 2, [FP])?.firstStep, 1, 'B-2 run1 二现命中');
    eq(observeRepeatRead(k1, 3, [FP]), null, 'B-3 run1 三现不重复');
    eq(observeRepeatRead(k2, 2, [FP]), null, 'B-4 run2 独立状态（不串 run）');
    eq(observeRepeatRead(k1, 5, []), null, 'B-5 空指纹集合不命中');
    resetRepeatReadTracker(k2);
    eq(observeRepeatRead(k2, 3, [FP]), null, 'B-6 reset 后可重新开始');
  }

  console.log('\n【C】stepPaceVerdict 步数节奏');
  {
    eq(stepPaceVerdict({ stepCount: 10, estimateSteps: 0, maxSteps: 100 }).hit, false, 'C-1 估算缺失不提示（不编）');
    eq(stepPaceVerdict({ stepCount: 10, estimateSteps: 20, maxSteps: 0 }).hit, false, 'C-2 maxSteps=0 不提示');
    eq(stepPaceVerdict({ stepCount: 0, estimateSteps: 20, maxSteps: 100 }).hit, false, 'C-3 0 步不提示');
    const v1 = stepPaceVerdict({ stepCount: 10, estimateSteps: 10, maxSteps: 100 });
    ok(v1.hit && v1.band === '1x' && v1.text.includes('[步数节奏]') && v1.text.includes('10 步') && v1.text.includes('估算 10 步'), 'C-4 1.0× 命中一次', v1.text);
    eq(stepPaceVerdict({ stepCount: 10, estimateSteps: 10, maxSteps: 100, state: v1.nextState }).hit, false, 'C-5 1.0× 同一档不重复提示');
    const v15 = stepPaceVerdict({ stepCount: 15, estimateSteps: 10, maxSteps: 100, state: v1.nextState });
    ok(v15.hit && v15.band === '1.5x' && v15.text.includes('1.5×'), 'C-6 1.5× 命中一次', v15.text);
    eq(stepPaceVerdict({ stepCount: 99, estimateSteps: 10, maxSteps: 100, state: v15.nextState }).hit, false, 'C-7 两档后不再提示');
    // 直接越过 1.5×（跳过 1.0× 状态）：只出 1.5× 一次，且把 1x 也标记（不回退再出 1x）
    const jump = stepPaceVerdict({ stepCount: 16, estimateSteps: 10, maxSteps: 100 });
    ok(jump.hit && jump.band === '1.5x' && jump.nextState.at1x === true && jump.nextState.at15x === true, 'C-8 直接到 1.5× ⇒ 只出 1.5× 并标记两档');
    // 末步预留区间：maxSteps=20 → reserve=3；估算 10：stepCount=17 ≥1.5×14 但 20-17=3 ≤3 ⇒ 不提示
    eq(stepPaceVerdict({ stepCount: 17, estimateSteps: 10, maxSteps: 20 }).hit, false, 'C-9 进入末步预留区间不提示（由末步强制产出接管）');
    eq(stepPaceVerdict({ stepCount: 10, estimateSteps: 10, maxSteps: 100, enabled: false }).hit, false, 'C-10 开关关不提示');
    eq(stepPaceVerdict({ stepCount: 10, estimateSteps: 10, maxSteps: 100, state: { at1x: false, at15x: true } }).hit, false, 'C-11 at15x 已在 ⇒ 不补发较低档');
    eq([stepReserveStepsOf(50), stepReserveStepsOf(10), stepReserveStepsOf(0)], [5, 3, 3], 'C-12 stepReserveStepsOf 与既有公式同值');
  }

  console.log('\n【D】接线、开关与硬边界');
  const execStep = readSrc('apps/worker-ant-desktop/src/main/core/exec-step.ts');
  const repeatSrc = readSrc('apps/worker-ant-desktop/src/main/core/repeat-read.ts');
  const paceSrc = readSrc('apps/worker-ant-desktop/src/main/core/step-pace.ts');
  const opts = readSrc('apps/worker-ant-desktop/renderer/src/lib/settings-options.ts');
  ok(execStep.includes('observeRepeatRead(repeatReadRunKey(d.taskId, d.runId), d.stepCount, exploreFps)'), 'D-1 exec-step 调 observeRepeatRead（runKey 含 taskId+runId）');
  ok(execStep.includes('stepPaceVerdict({'), 'D-2 exec-step 调 stepPaceVerdict');
  ok(execStep.includes('const reserveSteps = stepReserveStepsOf(d.maxSteps);'), 'D-3 末步预留改用同一真源 stepReserveStepsOf');
  ok(execStep.includes("readBoolSetting(d.db, 'engine.step_pace_advice')"), 'D-4 开关读口 engine.step_pace_advice');
  ok(/else \{\s*exploreFps\.push\(fingerprintOfCall\(tc\.toolName, tc\.args\)\);/.test(execStep), 'D-5 探索调用只进 exploreFps（不进 A3 stepFps）');
  eq((execStep.match(/stepFps\.push\(toolCallFingerprint\(tc\.toolName, tc\.args\)\)/g) ?? []).length, 1, 'D-6 stepFps 仍只在非探索分支 push 一处');
  ok(execStep.includes("'$.repeat_read_notes'"), 'D-7 repeat_read_notes 落 context_json（有界）');
  ok(execStep.includes('ctxJson.step_pace = pv.nextState'), 'D-8 step_pace 状态落 ctxJson');
  ok(!/pauseTask\(|\.maxSteps\s*=/.test(repeatSrc) && !/pauseTask\(|\.maxSteps\s*=/.test(paceSrc), 'D-9 两个新模块不暂停、不改 maxSteps');
  ok(BOOL_SETTING_KEYS.includes(STEP_PACE_SETTING_KEY), 'D-10 engine.step_pace_advice 在 BOOL_SETTING_KEYS 在册');
  ok(opts.includes(`'${STEP_PACE_SETTING_KEY}'`) && /'engine\.step_pace_advice':\s*'[^']+'/.test(opts), 'D-11 设置页高级区有中文名（可点）');
  const offSet = opts.slice(opts.indexOf('ADVANCED_DEFAULT_OFF_KEYS = new Set(['), opts.indexOf(']);', opts.indexOf('ADVANCED_DEFAULT_OFF_KEYS = new Set([')) + 3);
  ok(!offSet.includes(STEP_PACE_SETTING_KEY), 'D-12 缺省开（不在缺省关集合）');

  console.log(`\n结果：${pass} 通过 / ${fail} 失败`);
  process.exit(fail > 0 ? 1 : 0);
}

main();
