/**
 * zx_20261203_4 「承·辨·正」受控回归。
 *
 * 分组（与方案 §5 批次一一对应）：
 *   S1 承接：实施任务挂到方案任务下 + 回执提示
 *   S2 辨形：形态/题意去污染
 *   S3 配岗：长描述岗位建议不再被稀释
 *   S4 选择：任务选择器纯函数 + IPC/UI 接线
 *   S5 一致：里程碑自身绑定标记 / 题面快照 / 提交提示
 *
 * 纪律（承 CLAUDE.md 与 auto-memory）：
 *   · 直引生产实现；被删/改名即编译期失败。
 *   · 静态接线按语句形状钉，不按行号；注释先剥离，避免注释骗过扫面。
 *   · 夹具按生产初始化顺序：先 initDatabase，再插数据行。
 *   · 断言文案不含失败字形；build 钉由 `checkBuildPins` 派生核对。
 *   · 每个分组独立文件，避免同文件并发编辑冲突。
 */
import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';
import type Database from 'better-sqlite3';
import { checkBuildPins, buildNotOlderThan } from './lib/rr-pins.js';
import { initDatabase } from '../apps/worker-ant-desktop/src/main/database.js';
import { runS1 } from './rr_zx_20261203_4_parts/s1.js';
import { runS2 } from './rr_zx_20261203_4_parts/s2.js';
import { runS3 } from './rr_zx_20261203_4_parts/s3.js';
import { runS4 } from './rr_zx_20261203_4_parts/s4.js';
import { runS5 } from './rr_zx_20261203_4_parts/s5.js';

import { installTaskDetailSourceRedirect } from './lib/task-detail-src.js';
installTaskDetailSourceRedirect();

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

const root = path.join(__dirname, '..');
const A = 'apps/worker-ant-desktop';
const SELF = path.basename(__filename).replace(/\.ts$/, '');
const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'rr-zx-20261203-4-'));
let dbSeq = 0;
function mkdb(): Database.Database {
  const db = initDatabase(path.join(tmpRoot, `db-${++dbSeq}`));
  db.prepare("INSERT INTO wa_projects (id, name, working_dir) VALUES ('p','P',?)").run(tmpRoot);
  return db;
}

export interface RrHarness {
  ok(cond: boolean, label: string, detail?: string): void;
  eq(actual: unknown, expected: unknown, label: string): void;
  root: string;
  A: string;
  mkdb(): Database.Database;
}

const h: RrHarness = { ok, eq, root, A, mkdb };

runS1(h);
runS2(h);
runS3(h);
runS4(h);
runS5(h);

// ── build 钉与源码形状 ─────────────────────────────────────────────────────

{
  checkBuildPins(ok, { distDir: path.join(root, A, 'dist') });
  const src = fs.readFileSync(path.join(root, A, 'src/main/core/agent-executor.ts'), 'utf-8');
  const m = /build:\s*'(zx_\d{8}(?:_\d+)?)'/.exec(src);
  const tag = m?.[1] ?? '';
  ok(buildNotOlderThan(tag, SELF.replace(/^rr_/, '')), 'build 不早于本套件轮次', `${tag} vs ${SELF}`);
  ok(fs.existsSync(path.join(root, 'plans/improve', `${SELF.replace(/^rr_/, '')}.md`)), '本轮方案文件在场');
}

fs.rmSync(tmpRoot, { recursive: true, force: true });
console.log(`\n${pass} passed, ${fail} failed`);
if (fail > 0) process.exit(1);
