/**
 * rr_zx_20261207_1_s6_baseline —— S6 验收判据 4「收益（先复跑基线再判）」的同口径复跑。
 *
 * 数据源（只读）：`data/worker-ant-server.db`
 *   · `wa_task_conversations`：近 30 天 `role='tool'` 行（工具返回的**持久化副本**）
 *   · `wa_tasks.context_json.cost_estimate.inputTokens`：provider 回报的**真实累计 input token**
 *   · `data/task_outputs/<taskId>/*.json`：>4096 字工具结果的全文本（DB 只存 path 引用）
 *
 * 两个口径（都写出来，不挑好看的那个）：
 *   口径 A（**落地口径**）：对持久化的工具行逐条跑真实现 `foldToolResultAtEntry`（不落盘，纯函数），
 *     按「该条其后还有多少个 assistant 步」加权（每步都会把历史重发一次），再乘每任务统一缩放系数，
 *     使模型总量与真实 inputTokens 对齐 ⇒ 单任务 input token 的折后估值。
 *   口径 B（**上界·推断**）：只对 `data/task_outputs` 的全文本（>4096 字结果）做折叠上界估算，
 *     说明"若入口折叠接在 live 工具返回上"的理论上限；标注 [推断]，不据此宣称达标。
 *
 * 跑法：`apps/worker-ant-desktop/node_modules/.bin/tsx scripts/rr_zx_20261207_1_s6_baseline.ts`
 */
import { liveDbAccessAllowed, liveDbSkipLine } from './lib/live-db-guard.js';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { foldToolResultAtEntry } from '../apps/worker-ant-desktop/src/main/core/exec-context.js';

const nodeRequire = createRequire(__filename);
const { DatabaseSync } = nodeRequire('node:sqlite') as {
  DatabaseSync: new (p: string, o?: { readOnly?: boolean }) => {
    prepare(sql: string): { get(...a: unknown[]): unknown; all(...a: unknown[]): unknown[] };
  };
};

const root = path.resolve(__dirname, '..');
const dbPath = path.join(root, 'data', 'worker-ant-server.db');
if (!fs.existsSync(dbPath)) {
  console.log(`SKIP：找不到 ${dbPath}（本机无运行库，无法复跑基线）`);
  process.exit(0);
}
if (!liveDbAccessAllowed()) {
  console.log(liveDbSkipLine('基线统计需读 data/worker-ant-server.db'));
  process.exit(0);
}
const db = new DatabaseSync(dbPath, { readOnly: true });
const since = "datetime('now','-30 days')";
const q = (arr: number[], p: number): number =>
  arr.length ? [...arr].sort((a, b) => a - b)[Math.floor((arr.length - 1) * p)] : 0;

// ── 基线规模（方案 §13.3 K-2 的复跑项）──────────────────────────────────────
const agg = db
  .prepare(`SELECT COUNT(*) AS n, SUM(LENGTH(content)) AS chars FROM wa_task_conversations WHERE role='tool' AND created_at >= ${since}`)
  .get() as { n?: number; chars?: number };
console.log(`基线（近 30 天，role='tool'）：${agg.n} 行 / ${agg.chars} 字`);

const rows = db
  .prepare(`SELECT task_id, role, content FROM wa_task_conversations WHERE created_at >= ${since} ORDER BY task_id, id`)
  .all() as Array<{ task_id: string; role: string; content: string }>;
const byTask = new Map<string, Array<{ role: string; content: string }>>();
for (const r of rows) {
  const k = String(r.task_id);
  if (!byTask.has(k)) byTask.set(k, []);
  byTask.get(k)!.push({ role: String(r.role), content: String(r.content ?? '') });
}

const tasks = db
  .prepare("SELECT id, context_json FROM wa_tasks WHERE updated_at >= datetime('now','-30 days')")
  .all() as Array<{ id: string; context_json?: string }>;
const inTokOf = new Map<string, number>();
for (const t of tasks) {
  let v = 0;
  try { v = Number(JSON.parse(t.context_json || '{}')?.cost_estimate?.inputTokens) || 0; } catch { v = 0; }
  if (v > 0) inTokOf.set(String(t.id), v);
}

// 长度分布（判定"入口折叠是否会在真实数据上触发"）
const lenBuckets = [0, 160, 400, 800, 1600, 4000, Number.MAX_SAFE_INTEGER];
const lenCount = new Array(lenBuckets.length - 1).fill(0) as number[];
for (const r of rows) {
  if (r.role !== 'tool') continue;
  const n = r.content.length;
  for (let i = 0; i < lenBuckets.length - 1; i++) {
    if (n >= lenBuckets[i] && n < lenBuckets[i + 1]) { lenCount[i]++; break; }
  }
}
console.log('持久化工具行长度分布：', lenBuckets.slice(0, -1).map((b, i) => `${b}..${lenBuckets[i + 1] === Number.MAX_SAFE_INTEGER ? '∞' : lenBuckets[i + 1]}:${lenCount[i]}`).join('  '));

// ── 口径 A：落地口径（对持久化工具行跑真实现）─────────────────────────────────
let foldedMsgs = 0;
let toolMsgs = 0;
const ratios: number[] = [];
const reals: number[] = [];
const afters: number[] = [];
for (const [taskId, list] of byTask) {
  const real = inTokOf.get(taskId) || 0;
  if (!real) continue;
  const steps = list.filter((m) => m.role === 'assistant').length;
  if (!steps) continue;
  let seen = 0;
  let modelTotal = 0;
  let savedWeighted = 0;
  for (let i = list.length - 1; i >= 0; i--) {
    const m = list[i]!;
    const w = seen;
    if (m.role === 'assistant') seen++;
    if (w <= 0) continue;
    modelTotal += (m.content.length / 4) * w;
    if (m.role === 'tool') {
      toolMsgs++;
      const input = { content: m.content };
      const out = foldToolResultAtEntry(input);
      if ('folded' in out) {
        foldedMsgs++;
        savedWeighted += ((out.rawChars - out.foldedChars) / 4) * w;
      }
    }
  }
  if (modelTotal <= 0) continue;
  const ratio = Math.min(1, (savedWeighted * (real / modelTotal)) / real);
  ratios.push(ratio);
  reals.push(real);
  afters.push(Math.round(real * (1 - ratio)));
}
const p50Real = q(reals, 0.5);
const p50After = q(afters, 0.5);
const delta = p50Real > 0 ? (p50After / p50Real - 1) * 100 : 0;
console.log(`\n【口径 A · 落地口径】工具行 ${toolMsgs} 条，入口折叠触发 ${foldedMsgs} 条`);
console.log(`  单任务省比 p50 ${(q(ratios, 0.5) * 100).toFixed(2)}%（任务数 ${ratios.length}）`);
console.log(`  input token p50：折前 ${p50Real} → 折后 ${p50After}（${delta.toFixed(2)}%）`);
const verdictA = delta <= -20;
console.log(`  判定（≤ −20%）：${verdictA ? '达标' : '**未达标**'}`);

// ── 口径 B：上界·推断（只对 >4096 全文本）────────────────────────────────────
const outRoot = path.join(root, 'data', 'task_outputs');
let files = 0;
let bytes = 0;
const perTaskOut = new Map<string, number>();
if (fs.existsSync(outRoot)) {
  const cutoff = Date.now() - 30 * 864e5;
  for (const taskId of fs.readdirSync(outRoot)) {
    const dir = path.join(outRoot, taskId);
    let st: fs.Stats;
    try { st = fs.statSync(dir); } catch { continue; }
    if (!st.isDirectory()) continue;
    for (const f of fs.readdirSync(dir)) {
      if (!f.endsWith('.json')) continue;
      const fp = path.join(dir, f);
      let s: fs.Stats;
      try { s = fs.statSync(fp); } catch { continue; }
      if (!s.isFile() || s.mtimeMs < cutoff) continue;
      files++;
      bytes += s.size;
      perTaskOut.set(taskId, (perTaskOut.get(taskId) || 0) + s.size);
    }
  }
}
const sumIn = [...inTokOf.values()].reduce((a, b) => a + b, 0);
console.log(`\n【口径 B · 上界·推断】>4096 字全文本：${files} 个文件 / ${bytes} 字节（≈${(bytes / 4 / 1e6).toFixed(1)}M token）`);
console.log(`  同期真实 input token 合计 ${(sumIn / 1e6).toFixed(1)}M ⇒ 一次性占比 ${(bytes / 4 / sumIn * 100).toFixed(1)}%（未乘重发权重）`);
console.log('  [推断] 仅作"若接在 live 工具返回"的量级参考，不据此宣称判据 4 达标');

// 结束时如实给出判据 4 结论
console.log(`\n判据 4 结论：口径 A ${verdictA ? '达标' : '未达标'}（${delta.toFixed(2)}% ≤ −20% 为达标线）`);
process.exit(0);
