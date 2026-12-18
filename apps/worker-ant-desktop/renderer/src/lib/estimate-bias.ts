/**
 * zx_20261214_2 S5（治 G3 的最后一块「用户看得见」）·「预估 / 实际 / 偏差」三数上屏的**唯一拼装点**。
 *
 * 病根：S4 之后 `task_estimate`（预估）、实际步数 / Token、`estBiasPct`（偏差）都已可采可比，
 *   但三数在界面上是**散点**——偏差只在执行中横幅（`TaskProgress` 的 `liveBias`）与收口后的
 *   「预估偏差 +N%」证据徽标各出现一次，预估只在「证据展开」里，三者从不同屏、不同时点出现，
 *   「实际 vs 预估」这组数**没法对着看**。
 *
 * 本模块的定位（与上轮 S5「口径唯一」同一条纪律）：
 *   - **输入只有 `ExecMetricsView` 一个**（`exec-metrics.ts::deriveExecMetricsView` 的返回值，
 *     `source` 恒为 `'exec-metrics'`）。预估步数 / 实际步数 / 偏差% 三项都从这一个对象里取，
 *     本模块**不读 `context_json`、不读 `task_estimate`、不读 `execution_metrics`**——不另算第二份。
 *   - 运行中 / 收口后的切换**不在这里做**：`deriveExecMetricsView` 已经把心跳 `live` 值优先覆盖进
 *     同一份视图（`stepsUsed` 取 live、`estBiasPct` 取 live 并置 `estBiasLive=true`），
 *     本模块只把「已有的数」排成一句话，**不参与取值决策**。
 *   - 缺数据就写「未采集」：预估未做 / 还没记过步数 / 偏差还没有 ⇒ 对应那一项写「未采集」；
 *     三项全缺 ⇒ 整行只写「未采集」。**绝不拿 0 冒充「没采集到」**（0 步与没记过是两件事）。
 *   - 着色只走 `format.ts::estBiasToneOf`（既有 `text-bad`/`text-warn`/`text-ok` 三档 token），
 *     本模块不写死任何颜色类名。
 */
import type { ExecMetricsView } from '../../../src/main/core/exec-metrics.js';
import { estBiasToneOf } from './format';

/** 三项之一：`key` 供组件按项着色，`text` 是完整可上屏的一句。 */
export interface EstimateBiasPart {
  key: 'estimate' | 'actual' | 'bias';
  text: string;
  /** 该项的着色类（来自既有 token；预估/实际恒为中性色）。 */
  tone: string;
}

export interface EstimateBiasTriple {
  /** 恒为 `'exec-metrics'`——与 `ExecMetricsView.source` 同源，可据此断言「不是页面上另算的第二份」。 */
  source: 'exec-metrics';
  /** 预估步数（未预估 ⇒ null）。 */
  estimateSteps: number | null;
  /** 实际步数（未记过 ⇒ null；**不是 0**）。 */
  actualSteps: number | null;
  /** 偏差%（运行中取 live、收口后读落账；没有 ⇒ null）。 */
  estBiasPct: number | null;
  /** 偏差是否取自运行中实时值（心跳命中）。 */
  estBiasLive: boolean;
  /** 三项全缺 ⇒ 整行只写「未采集」。 */
  missing: boolean;
  /** 逐项拼装结果（三项全缺时仍给出逐项文案，便于测试逐项核对）。 */
  parts: EstimateBiasPart[];
  /** 整行文案：三项全缺 ⇒ `'未采集'`；否则 `预估 X 步 · 实际 Y 步 · 偏差 +Z%`。 */
  text: string;
}

/** 偏差% 的展示式：正数带 `+`（超预估），负数原样（省下来），小数四舍五入到整数。 */
function formatBiasPct(pct: number): string {
  const n = Math.round(pct);
  return n > 0 ? `+${n}%` : `${n}%`;
}

/**
 * 把「同一份 `ExecMetricsView`」排成首屏那一行三数。
 * 纯函数、无副作用：同样的视图进 ⇒ 同样的文案出（受控回归直跑它即等于核对首屏读数）。
 */
export function estimateBiasOf(view: ExecMetricsView): EstimateBiasTriple {
  const estimateSteps = view.estimateSteps;
  // 实际步数：`stepsRecorded === false` ⇒ 真没记过（写「未采集」），而不是「0 步」。
  const actualSteps = view.stepsRecorded ? view.stepsUsed : null;
  const estBiasPct = view.estBiasPct;

  const parts: EstimateBiasPart[] = [
    {
      key: 'estimate',
      text: estimateSteps != null ? `预估 ${estimateSteps} 步` : '预估 未采集',
      tone: 'text-ink-soft',
    },
    {
      key: 'actual',
      text: actualSteps != null ? `实际 ${actualSteps} 步` : '实际 未采集',
      tone: 'text-ink-soft',
    },
    {
      key: 'bias',
      text: estBiasPct != null ? `偏差 ${formatBiasPct(estBiasPct)}` : '偏差 未采集',
      tone: estBiasToneOf(estBiasPct),
    },
  ];

  const missing = estimateSteps == null && actualSteps == null && estBiasPct == null;

  return {
    source: view.source,
    estimateSteps,
    actualSteps,
    estBiasPct,
    estBiasLive: view.estBiasLive,
    missing,
    parts,
    text: missing ? '未采集' : parts.map((p) => p.text).join(' · '),
  };
}
