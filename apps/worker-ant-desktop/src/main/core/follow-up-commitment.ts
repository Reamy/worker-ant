/**
 * zx_20261126_3「承」（毛选·抓而不紧，等于不抓）：
 * **收尾摘要承诺了「等你做完 X 我再继续」，系统里必须有承接**——否则这句话只活在文本里。
 *
 * 病根（真标本 2026-11-26，`bf08d6f0`）：根任务收口摘要写「仅 §7-8 历史节点回填待你给链接，
 * 不阻断开工」，方案 §4.7 又写「你登录后我代点发布」；但任务已 completed，`wa_intent_plans` 0 行、
 * 无未终态子任务、无 pending 前瞻记忆 ⇒ 系统层面没有任何东西会在用户做完后把它叫醒。
 * 通知还给了一句「下一步：无需操作」——与方案里的「等你登录」直接相反。
 *
 * 本模块只做**判定与一行提示**，不自动建任务、不自动写记忆（替用户决定「该不该继续」是越界）。
 * 零 electron 依赖，rr 可直引。
 */
import type Database from 'better-sqlite3';

/** 「等你 / 待你 + 一个需要你动手的动词」。 */
export const FOLLOW_UP_WAIT_RE = /(等你|待你)[^。！？\n]{0,20}(登录|提供|给|回复|确认|完成|发|回填)/;

/** 「之后我继续 / 不阻断开工 / 随后我…」——与上一条**同现**才算承诺。 */
export const FOLLOW_UP_PROMISE_RE = /(不阻断开工|随后(?:我)?(?:再|就|按|继续|开始)|接着(?:我)?(?:再|就|按|继续|开始)|我(?:再|就|随后|接着)(?:按|继续|开始|开工))/;

/**
 * 是否是一句「等用户做完、我再继续」的收尾承诺。
 *
 * 刻意要求**两类信号同现**：只写「待你确认」而没说自己会继续，是收口规矩，不是承诺。
 */
export function detectFollowUpCommitment(summary: string): boolean {
  const s = String(summary ?? '');
  if (!s) return false;
  return FOLLOW_UP_WAIT_RE.test(s) && FOLLOW_UP_PROMISE_RE.test(s);
}

/**
 * 系统里是否已有承接：
 *   ① 本任务名下仍有未终态子任务（子任务本身就会把父任务叫醒）；
 *   ② 本项目有一条 pending 的前瞻记忆（本任务登记的，或项目级无属主的）。
 * 读不到一律按「没有承接」处理**还是**「不判定」？本函数返回 boolean，读失败由调用方决定；
 * 这里选择**抛给调用方**（不吞），由调用方 best-effort 包住——不把「读不到」冒充成「没有」。
 */
export function hasFollowUpCarrier(
  db: Database.Database,
  o: { taskId: string; projectId?: string | null },
): boolean {
  const child = db
    .prepare("SELECT 1 AS x FROM wa_tasks WHERE parent_task_id = ? AND status NOT IN ('completed', 'failed', 'archived') LIMIT 1")
    .get(o.taskId);
  if (child) return true;
  const projectId = String(o.projectId ?? '');
  if (!projectId) return false;
  const intent = db
    .prepare(
      "SELECT 1 AS x FROM wa_memories WHERE project_id = ? AND memory_type = 'prospective' AND (task_id = ? OR task_id IS NULL) AND COALESCE(json_extract(context_json, '$.prospective.status'), 'pending') = 'pending' LIMIT 1",
    )
    .get(projectId, o.taskId);
  return !!intent;
}

/**
 * 收口检查行：命中承诺且无承接 ⇒ `[WARN]`；否则 null。
 * 文案给出两个出口（`remember_intent` / 建后续任务），不替用户选。
 */
export function followUpCommitmentCheckLine(
  db: Database.Database,
  o: { taskId: string; projectId?: string | null; summary?: string | null },
): string | null {
  if (!detectFollowUpCommitment(o.summary ?? '')) return null;
  if (hasFollowUpCarrier(db, o)) return null;
  return '[WARN] 收尾摘要承诺了由用户完成后续动作，但系统里没有承接（无未终态子任务、无 pending 前瞻记忆）——建议用 remember_intent 登记，或建后续任务；否则「等你 X 后继续」会失联';
}
