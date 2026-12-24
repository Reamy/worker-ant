/**
 * zx_20261219_4 S5「步数节奏」（大野耐一·消除浪费 / 孙子·以镒称铢 / 道德经·知止）。
 *
 * 病根（方案 §2.2）：步数治理只有「末步强制产出」（`exec-step.ts` 的 `reserveSteps`）与「连续只读提示」；
 *   预算 60/75/90/95/98% 各档只按 **token / 费用** 触发（`exec-step.ts` 预算带），**从不看开工估算步数**。
 *   12-15 以来 61 个有完成效率账的任务里 15 个（24.6%）跑到 ≥1.5× 估算、8 个（13.1%）跑到 ≥2×，
 *   最高 6.54×（791/121）——中途没有任何「已达估算，请优先收口」的提示。
 *
 * 本模块只做提示（零 LLM、确定性、可回退）：
 *   · `engine.step_pace_advice`（缺省开；显式 false 可关；已登记 `BOOL_SETTING_KEYS`，设置页高级区可点）；
 *   · 第 1 档 `stepCount >= ceil(estimateSteps)`，第 2 档 `stepCount >= ceil(estimateSteps * 1.5)`，每档每任务各一次；
 *   · 估算缺失/≤0 或 `maxSteps<=0` ⇒ 不提示（不编）；已进入「末步预留」区间（`maxSteps - stepCount <= reserve`）
 *     ⇒ **仅当末步强制产出真会触发时**才不提示（让末步强制产出接管，不重复喊话）；
 *     zx_20261223_1 S4：入参 `forceOutputActive?: boolean`（**缺省 true = 旧语义**，预留区仍静默，旧 rr C-9 保持绿）。
 *     `exec-step.ts` 以与末步强制产出守卫**同源**的 `forceOutputWillFire = delivCount === 0 && d.writeToolCount === 0`
 *     传入——守卫不会触发（如本轮 13 次探针 write_file 短路了 `writeToolCount === 0`）时，预留区照常按
 *     1.0×/1.5× 提示「请优先收口」，不再「双沉默」到第 60 步才收到上限告知（预案：写探针不算交付）；
 *   · **不改 maxSteps / stepCount 计数、不暂停、不封禁工具**；状态落 `context_json.step_pace = { at1x, at15x }`。
 */
export const STEP_PACE_SETTING_KEY = 'engine.step_pace_advice';

export interface StepPaceState {
  at1x?: boolean;
  at15x?: boolean;
}

export interface StepPaceVerdict {
  hit: boolean;
  band: '1x' | '1.5x' | null;
  nextState: StepPaceState;
  text: string;
}

/** 末步预留步数（与 `exec-step.ts` 末步强制产出同一公式的**唯一真源**）。 */
export function stepReserveStepsOf(maxSteps: number): number {
  const m = Math.max(0, Math.floor(Number(maxSteps) || 0));
  return Math.max(3, Math.ceil(m * 0.1));
}

/**
 * 纯函数：给定当前步数 / 开工估算步数 / 上限 / 已提示状态，返回是否提示与下一状态。
 */
export function stepPaceVerdict(input: {
  stepCount: number;
  estimateSteps: number;
  maxSteps: number;
  state?: StepPaceState | null;
  enabled?: boolean;
  /** zx_20261223_1 S4：末步强制产出**是否真会触发**（缺省 true = 旧语义，预留区静默）。 */
  forceOutputActive?: boolean;
}): StepPaceVerdict {
  const cur: StepPaceState = { at1x: input.state?.at1x === true, at15x: input.state?.at15x === true };
  const noHit: StepPaceVerdict = { hit: false, band: null, nextState: cur, text: '' };
  if (input.enabled === false) return noHit;
  // 已到过 1.5×（最高档）⇒ 不再补发 1.0× 档。
  if (cur.at15x) return { hit: false, band: null, nextState: { ...cur, at1x: true }, text: '' };
  const stepCount = Math.floor(Number(input.stepCount) || 0);
  const estimate = Math.floor(Number(input.estimateSteps) || 0);
  const maxSteps = Math.floor(Number(input.maxSteps) || 0);
  if (stepCount <= 0 || estimate <= 0 || maxSteps <= 0) return noHit;
  // 进入末步预留区间 ⇒ 让末步强制产出接管（同 `exec-step.ts` 判据 `maxSteps - stepCount <= reserve`）。
  // zx_20261223_1 S4：只在末步强制产出**真会触发**（forceOutputActive 缺省 true）时静默；
  //   守卫不会触发（false）时不得静默，照常走下面 1.0×/1.5× 提示「请优先收口」。
  const reserve = stepReserveStepsOf(maxSteps);
  const forceOutputActive = input.forceOutputActive !== false;
  if (maxSteps - stepCount <= reserve && forceOutputActive) return noHit;
  const t1 = estimate;
  const t15 = Math.ceil(estimate * 1.5);
  if (stepCount >= t15 && !cur.at15x) {
    return {
      hit: true,
      band: '1.5x',
      nextState: { ...cur, at1x: true, at15x: true },
      text: `[步数节奏] 已用 ${stepCount} 步（开工估算 ${estimate} 步，已达 1.5×）。请立即收口：先落盘已有成果并 finalize_task；确需继续的剩余工作写进 summary 或拆子任务。`,
    };
  }
  if (stepCount >= t1 && !cur.at1x) {
    return {
      hit: true,
      band: '1x',
      nextState: { ...cur, at1x: true },
      text: `[步数节奏] 已用 ${stepCount} 步（开工估算 ${estimate} 步，已达 1.0×）。请优先收口：先把当前成果落盘并 finalize_task；未完成部分写进 summary 或拆子任务。`,
    };
  }
  return noHit;
}
