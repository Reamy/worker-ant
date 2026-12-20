/**
 * zx_20261208_5 S1「双栏」：质量分的**两把尺并排**——口径（差值与判读）的唯一真源。
 *
 * 病根（方案 §5 S1 · E1/E2/E4，均已实读源码与真库）：
 *   · **E1**：`finalize_task` 写进 `wa_tasks.context_json.completion_quality` 的 95/80 是**收口方自评**。
 *     zx_20261118_2 只做了"标注"（文案从"质量 95/100"改成"自评 95/100"），回答了"这分谁给的"，
 *     但**没有第二个读数**去回答"这分准不准"。
 *   · **E2**：引擎里**早有另一把尺**——`agent-executor.ts` 的 `assessCompletionQuality` 产出 0–100 分，
 *     `quality-gate.ts` 明说二者是"同一把尺"。可它的结果只喂策略闭环与日志，从未与自评分对账。
 *   · **E4**：唯一的一致性检查 `completionQualityInconsistency` 查的是"账内自相矛盾"
 *     （`goal_evidence` 说通过、`goal_achieved` 说没达成），**不查**"自评 95 / 引擎 62"这种跨尺矛盾。
 *
 * 本模块只做一件事：**把两个已有读数摆在一起**，如实给出差值与判读。
 * 不新造尺、不改分、不告警、不降级——阈值与护栏是 S2 的职责（S2 读本模块的 `pair.engine`）。
 *
 * 三条纪律（承 `zx_20261208_5` §5 与既有口径，不另立）：
 *   ① **一处真源**：判读与差值的口径只在本模块；文案只在 `core/quality-label.ts`；
 *      三处调用方（通知 / 列表徽标 / 详情页）**只取不写**——不自己写 `via === 'finalize_task'`、
 *      不自己算 `self - engine`。
 *   ② **缺一即 null**：任一读数缺失 ⇒ 该侧 `score = null`、判读进 `no_*` 分支；
 *      界面文案写「复算未采集」（与 `task-first-screen.ts` 的 `UNCOLLECTED_TEXT` 同词同义）。
 *      **不补 0**——0 分是"很差"这一事实，与"没读到"是两件事。
 *   ③ **不借 band 兜底**：`qualityBandOf` 对未知分按"中带"回落，故复算侧**不得**用 band 反推分数；
 *      缺就是缺。
 *
 * 纯函数、零 IO、零时钟：不读库、不读文件、不引 electron/better-sqlite3。
 * renderer 侧的 `renderer/src/lib/task-badges.ts` 与本模块同引一份（前端要能打包它）。
 * 反向只有一条 `import type`（`quality-label.ts` 取本模块的 `QualityPair` 类型），编译期即擦除，
 * 运行时不构成环。
 */
import { isSelfAssessedQualityVia } from './quality-label.js';

/**
 * 判读：两把尺的**关系**（只述关系，**不判谁对谁错**——背离本身就是要暴露的事实，承《金刚经》"应无所住"）。
 *
 *   · `agree`        两读数相等；
 *   · `engine_lower` 自评高于复算（`gap > 0`，即"="这单引擎认为更低"）；
 *   · `engine_higher` 自评低于复算（`gap < 0`）；
 *   · `no_engine`    复算侧未采集（缺就是缺，**不补 0**）；
 *   · `no_self`      自评侧未采集。
 */
export type QualityPairVerdict = 'agree' | 'engine_lower' | 'engine_higher' | 'no_engine' | 'no_self';

/** 一路读数的**入参**形状：值可能是任何东西（库里的 `unknown`），一律在 `qualityReadingOf` 里归一。 */
export interface QualityReadingInput {
  /** 0–100 的分；非数/非有限/越界 ⇒ 视为"没读到"。 */
  score?: unknown;
  /** 来路（`finalize_task` / `run_close` / `update_task_status` …）；非串 ⇒ null。 */
  via?: unknown;
}

/** 归一后的**一路读数**。`score === null` 表示"没读到"，**不是 0 分**。 */
export interface QualityReading {
  score: number | null;
  via: string | null;
}

/** 双栏入参：左侧"今天界面显示的那个分"，右侧"引擎复算分"。任一可缺。 */
export interface QualityPairInput {
  self?: QualityReadingInput | null;
  engine?: QualityReadingInput | null;
}

/** 双栏结果——三处调用方与 `core/quality-label.ts` 共用同一形状。 */
export interface QualityPair {
  /** 账上的分（含来路 `via`） */
  self: QualityReading;
  /** 引擎复算分（含来路，通常为 `run_close`） */
  engine: QualityReading;
  /** `self − engine`；**任一为 null ⇒ null**（不补 0、不编差值） */
  gap: number | null;
  /** 两读数关系 */
  verdict: QualityPairVerdict;
}

/** 分值区间（引擎与自评都是 0–100 分尺；越界读数不认，如实记"没读到"）。 */
const SCORE_MIN = 0;
const SCORE_MAX = 100;

/**
 * 把一路"可能是任何东西"的入参归一成 `QualityReading`。
 *
 * 不猜、不补：非数、`NaN`、`Infinity`、越出 0–100 的读数一律 `score = null`
 * （越界多半是脏数据或别的尺混进来，认了它等于给界面一个假读数）。
 */
export function qualityReadingOf(input?: QualityReadingInput | null): QualityReading {
  const raw = input?.score;
  const score =
    typeof raw === 'number' && Number.isFinite(raw) && raw >= SCORE_MIN && raw <= SCORE_MAX ? raw : null;
  const via = typeof input?.via === 'string' && input.via.trim() !== '' ? input.via : null;
  return { score, via };
}

/**
 * 双栏口径的**唯一派生点**：两路读数 → `{ self, engine, gap, verdict }`。
 *
 * 纯函数：同一入参恒得同一答案（不读时钟、不读库、无随机）。
 * 判读顺序固定——先判"缺哪一侧"，再判差值方向，避免"缺数据"被算成"引擎更低"。
 */
export function readQualityPair(input: QualityPairInput): QualityPair {
  const self = qualityReadingOf(input.self);
  const engine = qualityReadingOf(input.engine);
  // 差值：任一为 null ⇒ null（**不补 0**——补 0 会把"没读到"写成"引擎判它 0 分"）
  const gap = self.score !== null && engine.score !== null ? self.score - engine.score : null;
  let verdict: QualityPairVerdict;
  if (self.score === null) {
    verdict = 'no_self';
  } else if (engine.score === null) {
    verdict = 'no_engine';
  } else if (gap === 0) {
    verdict = 'agree';
  } else if (gap !== null && gap > 0) {
    verdict = 'engine_lower';
  } else {
    verdict = 'engine_higher';
  }
  return { self, engine, gap, verdict };
}

/**
 * 从**账上那一格**（`completion_quality` 单槽）派生双栏——三处调用方实际用的入口。
 *
 * 为什么需要它：`completion_quality` 是**单槽**（`buildCompletionAccount` 一处构造，
 * 后被写者覆盖），所以账上**只有一个读数**。两把尺能并排，靠的是第二个载体：
 * `wa_event_log` 里 `task.completed` 的 `payload.quality`（每次发射那一刻的快照，见 S1-1 落点清单）。
 * 该事件的读取是**调用方的事**（main 侧查库、renderer 侧没有事件表），本模块只接收结果：
 *
 *   · `quality`      —— 账上现有读数（今天界面显示的那个数，来路照样带出）；
 *   · `engineOverride` —— 可选：从持久化事件读到的引擎复算读数。
 *
 * 未传 `engineOverride` 时**不拿账上的自评分冒充复算分**；唯一例外是账本身就是引擎写的
 * （来路非自评，如 `run_close`）——那时账上的分**就是**引擎分，两侧同值、判读 `agree`，
 * 这在语义上如实（"你看的这个数已经是引擎给的"），也不会制造假的差值。
 */
export function deriveQualityPair(
  quality?: QualityReadingInput | null,
  engineOverride?: QualityReadingInput | null,
): QualityPair {
  const reading = qualityReadingOf(quality);
  const engine = engineOverride != null
    ? qualityReadingOf(engineOverride)
    : (reading.score !== null && !isSelfAssessedQualityVia(reading.via) ? reading : qualityReadingOf(null));
  return readQualityPair({ self: reading, engine });
}

/**
 * zx_20261219_4 S2：从 `context_json.engine_quality`（或已解析对象）取引擎复算读数（双栏第二把尺）。
 *
 * 形状校验走 `qualityReadingOf` 一处真源：`score` 非数/越界或 `via` 缺失 ⇒ `null`（不补 0、不借 band 反推）。
 * 入参可传 `context_json` 字符串（task-notice 路的既有形态）或已解析对象；坏 JSON/缺键 ⇒ null。
 */
export function engineReadingFromContext(ctx: unknown): QualityReadingInput | null {
  let parsed: unknown = ctx;
  if (typeof ctx === 'string') {
    try { parsed = JSON.parse(ctx); } catch { return null; }
  }
  if (!parsed || typeof parsed !== 'object') return null;
  const raw = (parsed as Record<string, unknown>).engine_quality;
  if (!raw || typeof raw !== 'object') return null;
  const reading = qualityReadingOf(raw as QualityReadingInput);
  if (reading.score === null || reading.via === null) return null;
  return { score: reading.score, via: reading.via };
}
