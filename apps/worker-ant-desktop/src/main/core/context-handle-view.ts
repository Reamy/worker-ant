/**
 * zx_20261204_8 S7「见」：原文副本句柄的**界面读侧纯函数**（零依赖、可被 renderer 直接 import）。
 *
 * ## 为什么单独一个文件
 * 账单卡（renderer）要按取回结果决定「显示按钮 / 显示已驱逐 / 显示读不到」，而**不能自己写一套判断**：
 * 判断一分散，「已 `evicted` 仍显示可取回」这种假承诺就会从某个分支漏出来（方案 §2.6 反例）。
 * 故把三样东西收在此处、只此一份：
 *   1. 句柄形状与前缀（`p-<16 位十六进制>` / `ctx:`）——`context-payloads.ts` 从这里取，不各写字面量；
 *   2. `describeHandleRetrieval`：取回结果 → 三态（可取回 / 已驱逐 / 读不到）；
 *   3. `inferredSavings`：省账文案的**唯一生成口**——一律标 `inferred` 并写明估算器（`chars÷4`）。
 *
 * 本文件**不 import 任何东西**（renderer 打包不能碰 `node:crypto` / better-sqlite3）。
 */

/** 句柄形状：`sha256` 前 16 位 + 可选计数器（`-2`、`-3`…，仅在同前缀被别的内容占用时出现）。 */
export const CONTEXT_PAYLOAD_HANDLE_RE = /^p-[0-9a-f]{16}(?:-[0-9]+)?$/;

/** 账单 / 文案里引用句柄的统一前缀（`ctx:<handle>`）——与 `source_hint` 的 `memory:` / `file:` 同族。 */
export const CONTEXT_PAYLOAD_HANDLE_PREFIX = 'ctx:';

/**
 * 归一化句柄输入：允许调用方带 `ctx:` 前缀或前后空白。
 *
 * zx_20261216_4 S6（修 M-24）：本函数原在 `context-payloads.ts`（值依赖链含 `node:crypto`）。
 *   但 `injection-bill.ts` 运行时要用它，而 `exec-metrics.ts` → `injection-bill.ts` 会被渲染层
 *   链（`TaskDetailPage` / `TaskBudgetSeat`）带进 Vite 构建 ⇒ 撞 `node:crypto` 炸 renderer build。
 *   它只依赖本文件的前缀常量（零依赖），故移到此处；`context-payloads.ts` 原样重导出，既有路径不变。
 */
export function normalizeContextPayloadHandle(raw: unknown): string {
  let s = typeof raw === 'string' ? raw : String((raw as { handle?: unknown } | null)?.handle ?? '');
  s = s.trim();
  if (s.toLowerCase().startsWith(CONTEXT_PAYLOAD_HANDLE_PREFIX)) s = s.slice(CONTEXT_PAYLOAD_HANDLE_PREFIX.length).trim();
  return s;
}

/**
 * 从 `source_hint` 里取出句柄：`ctx:p-…` ⇒ `p-…`；不是 `ctx:` 分支 / 形状不符 ⇒ `''`（不猜）。
 *
 * 账单卡据此判断「这一条是不是原文副本」——**唯一**的分支口，不在 JSX 里再写一次 `startsWith`。
 */
export function contextHandleOf(sourceHint: unknown): string {
  const s = typeof sourceHint === 'string' ? sourceHint.trim() : '';
  if (!s.toLowerCase().startsWith(CONTEXT_PAYLOAD_HANDLE_PREFIX)) return '';
  const handle = s.slice(CONTEXT_PAYLOAD_HANDLE_PREFIX.length).trim();
  return CONTEXT_PAYLOAD_HANDLE_RE.test(handle) ? handle : '';
}

/** 取回结果里与「能不能取回」有关的三个字段（结构型，不绑 main 侧具体接口）。 */
export interface HandleRetrievalLike {
  ok?: boolean;
  evicted?: boolean;
  reason?: string;
}

/** 三态：`retrievable` 决定**要不要给按钮**，`label` 直接上屏（不含「可取回」以外的暗示）。 */
export interface HandleRetrievalView {
  retrievable: boolean;
  label: string;
  tone: 'ok' | 'muted' | 'bad';
}

/**
 * 取回结果 → 三态。三条纪律（与方案 §2.6 反例逐条对应）：
 *   ① `evicted=true` ⇒ `retrievable:false`，且 `label` **不含**「可取回」（已驱逐不得显示可点开）；
 *   ② `ok:true`（且未驱逐）⇒ `retrievable:true`，`label` 写「已取回」（已到手，不重复承诺）；
 *   ③ 其余 ⇒ `retrievable:false`（读不到 ≠ 有副本），`label` 原样带 `reason` 便于核对。
 */
export function describeHandleRetrieval(r: HandleRetrievalLike | null | undefined): HandleRetrievalView {
  if (r?.ok && !r.evicted) return { retrievable: true, label: '已取回原文（本机副本）', tone: 'ok' };
  if (r?.evicted) return { retrievable: false, label: '已驱逐，不可取回（句柄仍在，正文已按容量清理）', tone: 'muted' };
  return { retrievable: false, label: `读不到：${String(r?.reason ?? '原因未知')}`, tone: 'bad' };
}

/** 省账文案（唯一生成口）：`{ tokens, text, inferred, estimator }`；`chars<=0` ⇒ `tokens=0`、`text=''`（宁缺不吹）。 */
export interface InferredSavings {
  tokens: number;
  text: string;
  inferred: true;
  estimator: string;
}

/** 字符 → token 的分度（与 `core/token-estimate.ts` 的 `TOKEN_CHARS_PER_UNIT` 同值；本文件不引依赖故字面复述）。 */
const CHARS_PER_TOKEN = 4;

/** 估算器人话名（省账行必须写明；不写就是"无口径的数字"）。 */
export const SAVINGS_ESTIMATOR_LABEL = 'chars÷4（core/token-estimate.ts）';

/**
 * 省账文案：**只**根据「被裁/被折叠的字符数」估 token，一律标 `inferred`。
 * 空/非正数 ⇒ `text=''`（压完不省就不写省账行——方案 §2.4「宁缺不吹」）。
 */
export function inferredSavings(chars: number): InferredSavings {
  const c = Number.isFinite(Number(chars)) && Number(chars) > 0 ? Math.floor(Number(chars)) : 0;
  if (c <= 0) return { tokens: 0, text: '', inferred: true, estimator: SAVINGS_ESTIMATOR_LABEL };
  const tokens = Math.ceil(c / CHARS_PER_TOKEN);
  return {
    tokens,
    text: `约 ${tokens} token（推断 inferred · 估算器 ${SAVINGS_ESTIMATOR_LABEL}）`,
    inferred: true,
    estimator: SAVINGS_ESTIMATOR_LABEL,
  };
}
