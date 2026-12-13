/**
 * zx_20261205_3 修：Cron 多行表达式校验的**唯一 UI 判据**。
 *
 * 病根（A股项目）：后端 `task-scheduler.ts` 的 `registerCronEntries` 按 `[\n;]+` 分段，
 *   每段一条 5 段表达式（A股项目 10 行：周一至五 8 条 + 每日 Key 检查 + 每月 1 日）。
 *   编辑弹窗却用 `/^(\S+\s+){4}\S+$/` 校验**整个**多行串 ⇒ 10 行共 50 个字段被判成
 *   "不是 5 段"，保存按钮恒禁用，界面上就是那句「Cron 需 5 段…」。
 *
 * 本模块与后端同一分段口径：换行/分号分段，每段必须恰好 5 个非空字段；空串 = 未设（合法）。
 * 字段取值是否合法仍由后端 `cron.validate` 决定；UI 只做"格式能提交"的轻量闸。
 */
export function splitCronSchedule(raw: string | null | undefined): string[] {
  return String(raw ?? '')
    .split(/[\n;]+/)
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
}

/** 空 = 未设（合法）；否则每一条非空行都必须恰好 5 段。 */
export function cronScheduleValid(raw: string | null | undefined): boolean {
  const lines = splitCronSchedule(raw);
  if (lines.length === 0) return true;
  return lines.every((line) => /^(\S+\s+){4}\S+$/.test(line));
}

/** 便于界面点名哪一行不合法的轻量读口（不含行号；调用方按数组下标加 1）。 */
export function invalidCronLines(raw: string | null | undefined): string[] {
  return splitCronSchedule(raw).filter((line) => !/^(\S+\s+){4}\S+$/.test(line));
}
