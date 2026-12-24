/**
 * zx_20261223_2 B2 受控回归 —— 探针识别补 `_probe` token（M-16）。
 *
 * 覆盖（对应方案 §B2）：SQL 侧 `docNotProbe` 与 JS 侧 `isProbePath` **同一批标本对拍**：
 *   (正) 本轮 13 个探针命名 `plans/improve/zx_20261223_1_probe.py` / `_probe2.py` / `_probe13.py`
 *        ⇒ isProbePath true、SQL 谓词滤除（不进成果）；含空格/子目录变体同判；
 *   (反) 正常含 probe 字样的文件不误伤：`reports/probe-xxx.md`、`plans/feature_probe_notes.md`、
 *        `plans/report_probe.md`、`plans/foo_probe123.md`、`scripts/verify_push_20260910.py`、
 *        `apps/worker-ant-desktop/src/main/core/awaiting-clock.ts`；
 *   (边界) 既有探针标本（`/_probe.js`、`/0_probe.md`）保持命中；SQL 与 JS 对每个标本结论一致；
 *   B 静态接线：`deliverable-lifecycle.ts` 的 docNotProbe 含 probeToken 三 GLOB、isProbePath 含 probeToken 正则；
 *   Z build pins。
 *
 * 纪律：直引真实现；只用内存 SQLite；零网络 / 零 electron。
 */
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { checkBuildPins, stripKeepingLines } from './lib/rr-pins.js';
import { docNotProbe, isProbePath } from '../apps/worker-ant-desktop/src/main/core/deliverable-lifecycle.js';

let pass = 0;
let fail = 0;
function ok(cond: boolean, label: string, detail?: string): void {
  if (cond) { pass++; console.log(`  ok ${label}${detail ? ` — ${detail}` : ''}`); }
  else { fail++; console.error(`  FAIL ${label}${detail ? ` — ${detail}` : ''}`); }
}
function eq(actual: unknown, expect: unknown, label: string): void {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expect);
  ok(a === e, label, `${a} vs ${e}`);
}

const ROOT = path.join(__dirname, '..');
const DL_PATH = path.join(ROOT, 'apps/worker-ant-desktop/src/main/core/deliverable-lifecycle.ts');

type Specimen = { p: string; probe: boolean; label: string };

const SPECIMENS: Specimen[] = [
  // 正：本轮 13 探针命名 + 既有探针形
  { p: '/repo/plans/improve/zx_20261223_1_probe.py', probe: true, label: '本轮 probe' },
  { p: '/repo/plans/improve/zx_20261223_1_probe2.py', probe: true, label: '本轮 probe2' },
  { p: '/repo/plans/improve/zx_20261223_1_probe13.py', probe: true, label: '本轮 probe13' },
  { p: '/repo/plans/improve/zx_20261223_10_probe99.mjs', probe: true, label: 'probe99 mjs（两位轮次号）' },
  { p: '/repo/plans/zx_20261223_1_probe.md', probe: true, label: 'probe .md' },
  { p: '/repo/x/_probe.js', probe: true, label: '既有 /_probe' },
  { p: '/repo/x/0_probe.md', probe: true, label: '既有 0_probe' },
  // 反：正常文件不误伤（含既有 rr 刻意保留为真产出的 foo_probe.md / 四位日期前缀）
  { p: '/repo/reports/probe-xxx.md', probe: false, label: 'reports/probe-xxx.md' },
  { p: '/repo/plans/feature_probe_notes.md', probe: false, label: 'feature_probe_notes.md' },
  { p: '/repo/plans/report_probe.md', probe: false, label: 'report_probe.md（无 _数字_ 轮次前缀）' },
  { p: '/repo/plans/foo_probe.md', probe: false, label: 'foo_probe.md（既有 rr 反例）' },
  { p: '/repo/docs/20261021_probe.md', probe: false, label: '四位日期前缀 probe（既有 rr 刻意保留）' },
  { p: '/repo/plans/foo_probe123.md', probe: false, label: 'foo_probe123.md（无轮次前缀）' },
  { p: '/repo/plans/x_1_probe123.md', probe: false, label: 'x_1_probe123.md（probe 后 3 位编号不认）' },
  { p: '/repo/plans/x_123_probe.md', probe: false, label: 'x_123_probe.md（3 位轮次号不认）' },
  { p: '/repo/scripts/verify_push_20260910.py', probe: false, label: 'verify_push（既有反例）' },
  { p: '/repo/apps/worker-ant-desktop/src/main/core/awaiting-clock.ts', probe: false, label: '正常源码' },
  { p: '/repo/plans/improve/zx_20261223_1.md', probe: false, label: '方案正文' },
];

function sectionA(): void {
  console.log('\n【A】isProbePath / docNotProbe 同批标本对拍');
  for (const s of SPECIMENS) {
    eq(isProbePath(s.p), s.probe, `JS isProbePath ${s.label}`);
  }
  const db = new DatabaseSync(':memory:');
  db.exec('CREATE TABLE wa_deliverables (id INTEGER PRIMARY KEY, name TEXT, file_path TEXT)');
  SPECIMENS.forEach((s, i) => {
    db.prepare('INSERT INTO wa_deliverables (id, name, file_path) VALUES (?, ?, ?)').run(i + 1, path.basename(s.p), s.p);
  });
  const rows = db.prepare(`SELECT id FROM wa_deliverables WHERE ${docNotProbe('')}`).all() as Array<{ id: number }>;
  const filtered = new Set(rows.map((r) => r.id - 1));
  for (let i = 0; i < SPECIMENS.length; i++) {
    const s = SPECIMENS[i]!;
    eq(!filtered.has(i), s.probe, `SQL docNotProbe 滤除=${s.probe} ${s.label}`);
  }
  ok(filtered.size === SPECIMENS.filter((s) => !s.probe).length, 'A-13 滤后剩余恰为非探针数', `filtered=${filtered.size}`);
  db.close();
}

function sectionB(): void {
  console.log('\n【B】静态接线');
  const code = stripKeepingLines(fs.readFileSync(DL_PATH, 'utf-8')).join('\n');
  ok(code.includes("NOT GLOB '*_[0-9]_probe.*'") && code.includes("NOT GLOB '*_[0-9]_probe[0-9][0-9].*'")
    && code.includes("NOT GLOB '*_[0-9][0-9]_probe[0-9][0-9].*'"), 'B-1 docNotProbe 含 probeToken 六 GLOB（1–2 位轮次前缀）');
  ok(/_\(\\d\{1,2\}\)_probe\(\\d\{1,2\}\)\?\\\./.test(code), 'B-2 isProbePath 含 probeToken 正则（与 SQL 同尺）');
  ok(code.includes("${reasoningProbe} AND ${probeToken}"), 'B-3 probeToken 已纳入 docNotProbe 返回谓词');
  ok(code.includes('return esc || numeric || toolsProbe || reasoningProbe || probeToken;'), 'B-4 isProbePath 已 OR 纳入 probeToken');
}

function main(): void {
  sectionA();
  sectionB();
  console.log('\n【Z】build pins');
  checkBuildPins((cond, label, detail) => ok(cond, label, detail));
  console.log(`\n结果：${pass} 通过 / ${fail} 失败`);
  if (fail > 0) process.exit(1);
}

main();
