/**
 * zx_20261206_1「承·钮·闸」受控回归。
 *
 * 分组（与方案 §10 波次一一对应）：
 *   S10 三问契约（纯函数）
 *   S11 四段分组容器
 *   S12 首屏次序与 3 秒指标
 *   S13 注入账单三源分组
 *   S14 记忆新鲜度 / 来源 / 冲突
 *   S15 记忆回执（shadow，只记录不生效）
 *   S16 按问裁剪 + 工具结果三行折叠
 *   S17 七种浪费基线 + 统一回归
 *   S18 方案里程碑「开始实施」批量建单
 *   S19 方案任务收口三闸
 *   S20 交付物防同名覆盖 + 终稿快照
 *
 * 纪律（承 CLAUDE.md 与 auto-memory）：
 *   · 直引生产实现；被删/改名即编译期失败。
 *   · 静态接线按语句形状钉，不按行号；注释先剥离。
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
import { runS10 } from './rr_zx_20261206_1_parts/s10.js';
import { runS11 } from './rr_zx_20261206_1_parts/s11.js';
import { runS12 } from './rr_zx_20261206_1_parts/s12.js';
import { runS13 } from './rr_zx_20261206_1_parts/s13.js';
import { runS14 } from './rr_zx_20261206_1_parts/s14.js';
import { runS15 } from './rr_zx_20261206_1_parts/s15.js';
import { runS16 } from './rr_zx_20261206_1_parts/s16.js';
import { runS17 } from './rr_zx_20261206_1_parts/s17.js';
import { runS18 } from './rr_zx_20261206_1_parts/s18.js';
import { runS19 } from './rr_zx_20261206_1_parts/s19.js';
import { runS20 } from './rr_zx_20261206_1_parts/s20.js';

import { installTaskDetailSourceRedirect } from './lib/task-detail-src.js';
installTaskDetailSourceRedirect();

let pass = 0;
let fail = 0;
function ok(cond: boolean, label: string, detail?: string): void {
  if (cond) { pass++; console.log(`  ok ${label}${detail ? ` — ${detail}` : ''}`); }
  else { fail++; console.error(`  FAIL ${label}${detail ? ` — ${detail}` : ''}`); }
}
function eq(actual: unknown, expected: unknown, label: string): void {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  ok(a === e, label, `${a} vs ${e}`);
}

const root = path.join(__dirname, '..');
const A = 'apps/worker-ant-desktop';
const SELF = path.basename(__filename).replace(/\.ts$/, '');
const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'rr-zx-20261206-1-'));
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
  // 各分组在对应里程碑落地后接入；未接入时本套件只做 build 钉与方案在场核对。
  runS10(h);
  runS11(h);
  runS12(h);
  runS13(h);
  runS14(h);
  runS15(h);
  runS16(h);
  runS17(h);
  runS18(h);
  runS19(h);
  await runS20(h);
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
