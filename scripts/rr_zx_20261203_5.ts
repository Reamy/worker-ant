/**
 * zx_20261203_5 「显·拆·等·密·净·账」受控回归。
 *
 * 分组（与方案 §5 批次一一对应）：
 *   S1 显：详情页进展时刻实时化 + 父等子首行
 *   S2 拆：单里程碑任务不整案重拆 + 已完成/可选过滤
 *   S3 等：收口前后台作业探活 + 短 ID 解析
 *   S4 密：密钥扫描不再把方案文件名当口令
 *   S5 净：终态清理 + 停摆文案与自动恢复对齐
 *   S6 账：父收口账点名子任务验收豁免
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
import { runS1 } from './rr_zx_20261203_5_parts/s1.js';
import { runS2 } from './rr_zx_20261203_5_parts/s2.js';
import { runS3 } from './rr_zx_20261203_5_parts/s3.js';
import { runS4 } from './rr_zx_20261203_5_parts/s4.js';
import { runS5 } from './rr_zx_20261203_5_parts/s5.js';
import { runS6 } from './rr_zx_20261203_5_parts/s6.js';
import { runS8 } from './rr_zx_20261203_5_parts/s8.js';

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
const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'rr-zx-20261203-5-'));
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

async function main(): Promise<void> {
  runS1(h);
  await runS2(h);
  runS3(h);
  runS4(h);
  runS5(h);
  runS6(h);
  runS8(h);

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
  if (fail > 0) process.exitCode = 1;
}

main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
