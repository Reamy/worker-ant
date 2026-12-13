import fs from 'node:fs';
import path from 'node:path';
import type { RrHarness } from '../rr_zx_20261206_1.js';
import { stripKeepingLines } from '../lib/rr-pins.js';
// 直引生产实现：被删/改名即编译期失败（承本仓"直引真源"纪律）。
import {
  MEMORY_FEEDBACK_TABLE,
  MEMORY_FEEDBACK_VERDICTS,
  isMemoryFeedbackVerdict,
  recordMemoryFeedback,
  memoryFeedbackStats,
} from '../../apps/worker-ant-desktop/src/main/core/memory-feedback.js';

/** S15「记忆回执（shadow，只记录不生效）」：表可写 + 只读计数 + 不进强度/排序。 */
export function runS15(h: RrHarness): void {
  console.log('\n=== S15 记忆回执（shadow，只记录不生效） ===');

  const db = h.mkdb();

  // ── 1. 表与索引（生产 initDatabase 建出） ───────────────────────────────────
  const table = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name = ?").get(MEMORY_FEEDBACK_TABLE) as { name?: string } | undefined;
  h.ok(!!table, '回执表已建（wa_memory_feedback）', String(table?.name ?? ''));
  const cols = (db.prepare(`PRAGMA table_info(${MEMORY_FEEDBACK_TABLE})`).all() as Array<{ name: string }>).map((c) => c.name).sort();
  h.eq(cols, ['created_at', 'id', 'memory_id', 'task_id', 'verdict'], '五列齐（id/memory_id/task_id/verdict/created_at）');
  const idxNames = (db.prepare("SELECT name FROM sqlite_master WHERE type='index' AND tbl_name = ?").all(MEMORY_FEEDBACK_TABLE) as Array<{ name: string }>).map((r) => r.name);
  h.ok(idxNames.some((n) => n.includes('memory_feedback_memory')), '按记忆的索引在册', idxNames.join(','));
  h.ok(idxNames.some((n) => n.includes('memory_feedback_task')), '按任务的索引在册', idxNames.join(','));

  // ── 2. 词表与写入：helped 落一条，计数从 0 变 1 ─────────────────────────────
  h.eq([...MEMORY_FEEDBACK_VERDICTS], ['helped', 'misled'], '回执取值词表恰两个');
  h.ok(isMemoryFeedbackVerdict('helped') && isMemoryFeedbackVerdict('misled'), '合法取值通过');
  h.ok(!isMemoryFeedbackVerdict('nope'), '非法取值被拒');

  const before = memoryFeedbackStats(db, { memoryId: 'm1' });
  h.eq(before, { total: 0, helped: 0, misled: 0 }, '写入前计数为 0（不是读不到）');

  const rec = recordMemoryFeedback(db, { memoryId: 'm1', taskId: 't1', verdict: 'helped' });
  h.ok(rec.ok === true, '合法 helped 写入成功', JSON.stringify(rec));
  if (rec.ok) h.ok(rec.id.length > 0, '返回新行 id', rec.id.slice(0, 8));

  h.eq(memoryFeedbackStats(db, { memoryId: 'm1' }), { total: 1, helped: 1, misled: 0 }, '按记忆计数 0 → 1');
  h.eq(memoryFeedbackStats(db, { taskId: 't1' }), { total: 1, helped: 1, misled: 0 }, '按任务计数 0 → 1');
  h.eq(memoryFeedbackStats(db, {}).total, 1, '无筛选 = 全库 1 条');

  // ── 3. misled 与组合筛选 ─────────────────────────────────────────────────────
  recordMemoryFeedback(db, { memoryId: 'm2', taskId: 't1', verdict: 'misled' });
  h.eq(memoryFeedbackStats(db, {}), { total: 2, helped: 1, misled: 1 }, '两条回执按 verdict 分账');
  // zx_20261206_1 S15：记忆页按项目筛选的只读口径（join wa_memories.project_id）。
  db.prepare("INSERT INTO wa_memories (id, project_id, content) VALUES ('m1','p','记忆一')").run();
  h.eq(memoryFeedbackStats(db, { projectId: 'p' }), { total: 1, helped: 1, misled: 0 }, '按项目计数（m1 属项目 p）');
  h.eq(memoryFeedbackStats(db, { projectId: 'other' }).total, 0, '项目筛选不命中 ⇒ 真 0');
  h.eq(memoryFeedbackStats(db, { memoryId: 'm2', taskId: 't1' }), { total: 1, helped: 0, misled: 1 }, '双筛选同时生效');
  h.eq(memoryFeedbackStats(db, { memoryId: 'm2', taskId: 'other' }), { total: 0, helped: 0, misled: 0 }, '筛选不命中 ⇒ 真 0');

  // ── 4. 非法入参拒绝且**不落库** ─────────────────────────────────────────────
  const badVerdict = recordMemoryFeedback(db, { memoryId: 'm1', taskId: 't1', verdict: 'maybe' });
  h.ok(badVerdict.ok === false && badVerdict.code === 'BAD_REQUEST', '非法 verdict 被拒（不回退成 helped）');
  const noMemory = recordMemoryFeedback(db, { taskId: 't1', verdict: 'helped' });
  h.ok(noMemory.ok === false, '缺 memoryId 被拒');
  const noTask = recordMemoryFeedback(db, { memoryId: 'm1', verdict: 'helped' });
  h.ok(noTask.ok === false, '缺 taskId 被拒');
  h.eq(memoryFeedbackStats(db, {}).total, 2, '被拒的写入没有落库（总数仍 2）');

  // ── 5. shadow 静态断言：回执表不得被强度/召回/注入选择引用 ──────────────────
  const decayCode = stripKeepingLines(fs.readFileSync(path.join(h.root, h.A, 'src/main/core/memory-decay.ts'), 'utf-8')).join('\n');
  const mgrCode = stripKeepingLines(fs.readFileSync(path.join(h.root, h.A, 'src/main/core/memory-manager.ts'), 'utf-8')).join('\n');
  const billCode = stripKeepingLines(fs.readFileSync(path.join(h.root, h.A, 'src/main/core/injection-bill.ts'), 'utf-8')).join('\n');
  h.ok(!decayCode.includes('memory_feedback'), 'memory-decay 零命中回执表（不进衰减曲线）');
  h.ok(!mgrCode.includes('memory_feedback'), 'memory-manager 零命中回执表（不进召回排序）');
  h.ok(!billCode.includes('memory_feedback'), 'injection-bill 零命中回执表（slots 序列不变）');

  const adminCode = stripKeepingLines(fs.readFileSync(path.join(h.root, h.A, 'src/main/ipc/admin.ipc.ts'), 'utf-8')).join('\n');
  h.ok(adminCode.includes("'memory:feedback'"), 'IPC 写口在册（memory:feedback）');
  h.ok(adminCode.includes("'memory:feedbackStats'"), 'IPC 只读计数口在册（memory:feedbackStats）');

  const compCode = stripKeepingLines(
    fs.readFileSync(path.join(h.root, h.A, 'renderer/src/components/task/TaskInjectionBillCard.tsx'), 'utf-8'),
  ).join('\n');
  h.ok(compCode.includes('帮上了') && compCode.includes('误导了'), '账单卡两枚回执按钮在册');
  h.ok(compCode.includes('已记录（已生效：影响下次注入'), '写入成功后就地说明「已生效（影响下次注入）」（S4 转正）');
  h.ok(compCode.includes("'memory:feedback'"), '账单卡经 IPC 写口提交回执');

  // 记忆页「待观察 N 条」只读计数（按项目筛选；0 不显示）。
  const memPage = stripKeepingLines(fs.readFileSync(path.join(h.root, h.A, 'renderer/src/pages/MemoriesPage.tsx'), 'utf-8')).join('\n');
  h.ok(memPage.includes("'memory:feedbackStats'"), '记忆页经只读计数口取待观察数');
  h.ok(memPage.includes('待观察'), '记忆页显示「待观察 N 条」');
}
