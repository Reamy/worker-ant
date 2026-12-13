/**
 * zx_20261208_1 D-A3：IM 命令「被出口闸挡下」的识别（纯函数，零依赖，rr 可直接 import 断言）。
 *
 * 病根：`im-router.ts` 只在子进程**退出码非 0** 时回一句通用「生成失败，请稍后重试」——
 *   但 a-stock 那类"出口闸挡下"的卡**不是生成失败**（重试无用，冲突不解决每次都挡）。
 *   a-stock 被挡时会在 **stdout 落一条** `{"status":"blocked","reason":"S7 出口断言未过：A2…；A6…"}`。
 *   本函数从 stdout 里取最后一条 `status=blocked` 的 `reason`，供 IM 路由如实回「被出口闸挡下」。
 *
 * 纯函数、确定性：非 JSON 行跳过；无 blocked 行 ⇒ `null`（交回通用失败文案）；坏 JSON 不抛。
 */
export function parseBlockedReason(stdout: string): string | null {
  const lines = String(stdout ?? '').split('\n');
  for (let i = lines.length - 1; i >= 0; i--) {
    const s = lines[i]!.trim();
    if (!s.startsWith('{')) continue;
    try {
      const o = JSON.parse(s) as { status?: unknown; reason?: unknown };
      if (o && o.status === 'blocked') {
        const reason = String(o.reason ?? '').trim();
        return reason || '出口断言未过';
      }
    } catch {
      /* 非 JSON 行，跳过 */
    }
  }
  return null;
}
