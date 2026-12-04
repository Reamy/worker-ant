/**
 * zx_20261204_9 S7「器」受控复跑：`test` 进 bash 只读白名单 + tool-registry 文档漂移修正
 * （并顺带钉 S9 的配额文案一句）。
 *
 * 分组：
 *   A「器」白名单：`test` 在册、`test -f/-e/-d/-s/-x` 校验放行、条数自述由 size 派生。
 *   B「跑」真执行：走真 `shellTools(...).bash` 跑 `test -f`——存在文件成功、缺失文件如实报错（两只标本）。
 *   C「闸」反证：`sed -i` / `find -exec` / 重定向 / `cd` 仍拒（既有七支判据逐字不变）。
 *   D「文」文档：tool-registry 源码含 `engine.shell_multi_segment` 与 `&&`，不再出现「不支持 &&」。
 *   E「额」文案：`deriveShellExploreQuota` 的告警含 `plan_profile` 与 `search_content`。
 *
 * 纪律：直引生产函数/真实现；两侧标本同试；断言文案不含失败字形；
 *   不写「只为下一轮」的字面量（条数一律由 `SAFE_READONLY_COMMANDS.size` 派生）。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  SAFE_READONLY_COMMANDS,
  buildToolConstraintBrief,
  validateReadonlyBashCommand,
} from '../apps/worker-ant-desktop/src/main/core/tool-guards.js';
import { deriveShellExploreQuota } from '../apps/worker-ant-desktop/src/main/core/tool-registry.js';
import { shellTools } from '../apps/worker-ant-desktop/src/main/core/tools/shell.js';
import { RUNTIME_EVIDENCE_DDL } from '../apps/worker-ant-desktop/src/main/core/runtime-evidence.js';
import { BACKGROUND_JOBS_DDL } from '../apps/worker-ant-desktop/src/main/core/background-jobs.js';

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
const SELF = path.basename(__filename).replace(/\.ts$/, '');

function bashDb(): DatabaseSync {
  const db = new DatabaseSync(':memory:');
  // `bash` 出口读到的三张表：开关（settings）、运行证据（noteRun）、后台跟踪行（makeShellHooks）。
  db.exec('CREATE TABLE wa_settings (key TEXT PRIMARY KEY, value TEXT);');
  db.exec(RUNTIME_EVIDENCE_DDL);
  db.exec(BACKGROUND_JOBS_DDL);
  return db;
}

/* ── A「器」白名单 ─────────────────────────────────────────────────────────── */
function sectionA(): void {
  console.log('\n【A】test 进只读白名单');
  ok(SAFE_READONLY_COMMANDS.has('test'), 'A1 SAFE_READONLY_COMMANDS 含 test');
  const okCmd = (cmd: string): boolean => validateReadonlyBashCommand(cmd).ok;
  for (const cmd of ['test -f plans/improve/x.md', 'test -e x', 'test -d x', 'test -s x', 'test -x x']) {
    ok(okCmd(cmd), `A2 校验放行：${cmd}`);
  }
  // 条数自述由集合自身派生（不写死数字）。
  const brief = buildToolConstraintBrief();
  const m = /共 (\d+) 条/.exec(brief);
  ok(m !== null, 'A3 能力简报含白名单条数');
  eq(m ? Number(m[1]) : -1, SAFE_READONLY_COMMANDS.size, 'A4 简报条数 == SAFE_READONLY_COMMANDS.size（派生，不手抄）');
}

/* ── B「跑」真执行 ─────────────────────────────────────────────────────────── */
async function sectionB(): Promise<void> {
  console.log('\n【B】真 bash 工具跑 test -f');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wa-rr-s7-bash-'));
  fs.writeFileSync(path.join(dir, 'probe.txt'), 'x\n', 'utf-8');
  const db = bashDb();
  try {
    const tools = shellTools({
      db,
      taskId: 'rr-s7-bash',
      projectId: 'rr-s7-p',
      workingDir: dir,
      pauseForDecision: () => '',
      commandWriteQueue: { enqueue: () => undefined },
    } as never);

    const hit = await tools.bash.execute({ command: 'test -f probe.txt' });
    const hitText = String(hit);
    ok(!hitText.includes('"error"'), 'B1 存在文件：test -f 执行成功（非 error JSON）', hitText.slice(0, 80));

    const miss = await tools.bash.execute({ command: 'test -f missing.txt' });
    const missText = String(miss);
    ok(missText.includes('"error"'), 'B2 缺失文件：test -f 如实报错（非零退出）', missText.slice(0, 120));

    // 正面断言：成功的 test 落一条运行证据（0→1），证明真跑了而不是只过校验。
    const cnt = db.prepare("SELECT COUNT(*) c FROM wa_task_runtime_evidence WHERE task_id='rr-s7-bash' AND tool='bash'").get() as { c: number };
    ok(Number(cnt.c) >= 2, 'B3 两次调用各落一条运行证据（0→2）', `${cnt.c} 条`);
  } finally {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

/* ── C「闸」反证 ───────────────────────────────────────────────────────────── */
function sectionC(): void {
  console.log('\n【C】可写/越界命令仍拒');
  const okCmd = (cmd: string): boolean => validateReadonlyBashCommand(cmd).ok;
  for (const [cmd, why] of [
    ['sed -i "s/a/b/" f', 'sed -i'],
    ['find . -name "*.py" -exec rm {} +', 'find -exec'],
    ['cat a > b', '重定向'],
    ['cd backend', 'cd'],
  ] as const) {
    ok(!okCmd(cmd), `C1 仍拒：${why} — ${cmd}`);
  }
}

/* ── D「文」文档漂移 ───────────────────────────────────────────────────────── */
function sectionD(): void {
  console.log('\n【D】tool-registry 文档与行为一致');
  const src = fs.readFileSync(path.join(root, 'apps/worker-ant-desktop/src/main/core/tool-registry.ts'), 'utf-8');
  ok(src.includes('engine.shell_multi_segment') && src.includes('&&'), 'D1 源码含 engine.shell_multi_segment 与 &&');
  ok(!src.includes('不支持 `&&`') && !src.includes('不支持 &&'), 'D2 不再出现「不支持 &&」的旧表述');
  ok(src.includes('不支持 `|` 管道'), 'D3 仍明确不支持 | 管道');
}

/* ── E「额」配额文案 ───────────────────────────────────────────────────────── */
function sectionE(): void {
  console.log('\n【E】配额文案补 plan_profile / search_content');
  const q = deriveShellExploreQuota(41, 'research');
  ok(q.hardMsg.includes('plan_profile'), 'E1 告警含 plan_profile');
  ok(q.hardMsg.includes('search_content'), 'E2 告警含 search_content');
}

async function main(): Promise<void> {
  console.log(`\n=== ${SELF} 受控复跑开始 ===`);
  sectionA();
  await sectionB();
  sectionC();
  sectionD();
  sectionE();
  console.log(`\n=== ${SELF} 受控复跑结束 ===`);
  console.log(`通过: ${pass}  失败: ${fail}${fail + pass === 0 ? '  （0 断言）' : ''}`);
  console.log(`结果: pass=${pass} fail=${fail}`);
  if (fail > 0) process.exit(1);
}

main();
