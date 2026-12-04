/**
 * zx_20261202_5 S1（A1）——**任务标题清洗的唯一入口**（零依赖，rr 可直跑）。
 *
 * 病根（真标本 2026-12-02 04:34:18）：`spawn_subagent` 的 jsonSchema 写了
 *   `required: ['prompt','taskTitle']`，但 AI SDK 的 required 只是给模型的提示，**执行端不强制**；
 *   模型漏传 `taskTitle` 时，执行体直接 `` `[Sub] ${args.taskTitle}` `` ⇒ 落成 `[Sub] undefined`。
 *   随后：同题面去重按标题比对失配 ⇒ S7 重复派发；自动修复任务因此被暂停的旧副本卡死。
 *
 * 纪律：
 *   · **入库前**统一走本模块；空标题一律拒，不写库、不把 `undefined` 写进标题。
 *   · `[Sub] ` 前缀只在这里剥离一次，避免 `[Sub] [Sub] X`；剥完为空也拒。
 *   · 本模块只做确定性字符串处理，不猜标题含义、不截断用户内容。
 */

const SUB_PREFIX = /^\s*\[Sub\]\s*/i;

export type TitleCleanResult =
  | { ok: true; title: string }
  | { ok: false; reason: string };

/** 普通任务标题：trim 后非空即可（不去 `[Sub]` 前缀——普通任务题面允许原样保留）。 */
export function cleanTaskTitle(raw: unknown): TitleCleanResult {
  const title = String(raw ?? '').trim();
  if (!title) {
    return { ok: false, reason: '任务标题不能为空：create_task 的 title 必填，请给出可读的简短标题。' };
  }
  return { ok: true, title };
}

/**
 * 子任务标题：trim → 反复剥开头的 `[Sub] ` → 再 trim。
 * 剥完为空（如模型只传了 `[Sub] `）⇒ 拒，避免生成 `[Sub] ` 这种不可读标题。
 */
export function cleanSubagentTitle(raw: unknown): TitleCleanResult {
  let title = String(raw ?? '').trim();
  while (SUB_PREFIX.test(title)) title = title.replace(SUB_PREFIX, '').trim();
  if (!title) {
    return {
      ok: false,
      reason: '子任务标题不能为空：spawn_subagent 的 taskTitle 必填，且不能只有 `[Sub] ` 前缀。',
    };
  }
  return { ok: true, title };
}
