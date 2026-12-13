/**
 * zx_20261211_2 ① shadow 量化：对真实任务的 tool 历史，在多个候选 minChars 下做"只记账不替换"的折叠，
 * 产出"能折多少条 / 省多少字 / 风险（含代码类条目占比）"，供决定 on 阈值。
 * 只读 DB + 复用 `compactRunHistory(mode:'shadow')`，无模型、无副作用。
 * 用法：tsx scripts/analyze_fold_shadow.ts <taskId>
 */
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { compactRunHistory } from '../apps/worker-ant-desktop/src/main/core/run-compact.js';

const taskId = process.argv[2] || 'b25f02bb-1179-4ad5-9360-4e6e5b158a9e';
const db = new DatabaseSync(path.join(__dirname, '..', 'data', 'worker-ant-server.db'), { readOnly: true });
const rows = db.prepare('SELECT role, content FROM wa_task_conversations WHERE task_id = ? ORDER BY id').all(taskId) as Array<{ role: string; content: string }>;
db.close();
const roleOf = (r: string) => (r === 'assistant' ? 'assistant' : r === 'tool' ? 'tool' : r === 'system' ? 'system' : 'user');
const messages = rows.filter((r) => r.content).map((r) => ({ role: roleOf(r.role), content: r.content }));

const codey = (s: string) => {
  if (s.includes('```')) return true;
  let sym = 0; for (const c of s) if ('{}[]();=<>/*#\\|&$%^~'.includes(c)) sym++;
  return s.length > 0 && sym / s.length > 0.06;
};

const totalToolChars = messages.filter((m) => m.role === 'tool').reduce((a, m) => a + String(m.content).length, 0);
const steps = messages.filter((m) => m.role === 'assistant').length || 1;
console.log(`task=${taskId} msgs=${messages.length} toolChars=${totalToolChars} steps(approx)=${steps}`);

for (const minChars of [1200, 800, 600, 500, 400, 300]) {
  // 用高分 maxReplace 让"全历史可折的都折"，看总量；shadow 不替换
  const { stats } = compactRunHistory(messages as never, { mode: 'shadow', keepToolMessages: 6, minChars, maxReplace: 100000, aggressive: true });
  const savedChars = stats.rawChars - stats.foldedChars;
  const pct = stats.rawChars > 0 ? Math.round((savedChars / stats.rawChars) * 100) : 0;
  // 风险：可折条目里含代码/高符号密度的占比
  const eligibleMsgs = messages.filter((m) => m.role === 'tool' && String(m.content).length >= minChars);
  const codeyN = eligibleMsgs.filter((m) => codey(String(m.content))).length;
  console.log(`minChars=${String(minChars).padStart(4)} eligible=${String(stats.eligible).padStart(3)} folded=${String(stats.compressed).padStart(3)} raw=${stats.rawChars} foldedChars=${stats.foldedChars} savedChars=${savedChars} (${pct}% of foldable) | eligibleCodey=${codeyN}/${eligibleMsgs.length} | 累计近似省≈${savedChars * steps}字`);
}
