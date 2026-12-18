/**
 * zx_20261217_1 B5 受控回归：收口闸 / 工具面口径（修 M-30 / M-32 / M-33 / M-12 / M-31 / M-29）。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { checkBuildPins, stripKeepingLines } from './lib/rr-pins.js';
import { isPlanDocFilename } from '../apps/worker-ant-desktop/src/main/core/plan-doc-lint.js';
import { searchPathForPattern } from '../apps/worker-ant-desktop/src/main/core/tool-guards.js';
import { gitWriteRefusal } from '../apps/worker-ant-desktop/src/main/core/git-write-policy.js';

let pass = 0;
let fail = 0;
function ok(cond: boolean, label: string, detail?: string): void {
  if (cond) { pass++; console.log(`  ok ${label}${detail ? ` — ${detail}` : ''}`); }
  else { fail++; console.error(`  FAIL ${label}${detail ? ` — ${detail}` : ''}`); }
}
const ROOT = path.join(__dirname, '..');
const rd = (rel: string) => fs.readFileSync(path.join(ROOT, rel), 'utf-8');
const code = (rel: string) => stripKeepingLines(rd(rel)).join('\n');

/** 骨架（与 B5 各项对齐，逐项另补）。 */
function groupG1(): void {
  console.log('\n【G1】M-30 方案 lint 只对方案正稿（回填/账本豁免）');
  ok(isPlanDocFilename('plans/improve/zx_20261217_1.md'), 'G1-1 方案正稿 zx_YYYYMMDD_N.md 命中');
  ok(!isPlanDocFilename('plans/improve/zx_20261216_4_S_final_回填.md'), 'G1-2 回填证据文不命中（豁免）');
  ok(!isPlanDocFilename('plans/improve/zx_20261216_4_S1_账本.md'), 'G1-3 账本证据文不命中（豁免）');
  ok(!isPlanDocFilename('plans/improve/zx_20261216_4_monitor_findings.md'), 'G1-4 监控台账不命中（豁免）');
  const cf = code('apps/worker-ant-desktop/src/main/core/tools/control-finalize.ts');
  ok(cf.includes('isPlanDocFilename(row.file_path)'), 'G1-5 收口 lint 循环接线 isPlanDocFilename 过滤');
}

function groupG2(): void {
  console.log('\n【G2】M-32 验收口径派生（-7 → -N/-9）+ M-29 回填改名');
  const plan = rd('plans/improve/zx_20261216_4.md');
  ok(!plan.includes('git log --oneline -7'), 'G2-1 方案不再写死 -7 字面量');
  ok(plan.includes('git log --oneline -N') && plan.includes('-9'), 'G2-2 改为按实际链长 N（本链 -9）派生');
  ok(fs.existsSync(path.join(ROOT, 'plans/improve/zx_20261216_4_S_final_回填.md')), 'G2-3 回填文已改名为约定名');
  ok(!fs.existsSync(path.join(ROOT, 'plans/improve/zx_20261216_41_S_final_回填.md')), 'G2-4 旧 typo 文件名已不存在');
  const oldTypoPrefix = ['zx', '20261216', '41'].join('_');
  ok(!plan.includes(oldTypoPrefix), 'G2-5 方案引用已同步新文件名');
}

function groupG3(): void {
  console.log('\n【G3】M-33 用户裁定接受已判未达偏差的放行口');
  const cf = code('apps/worker-ant-desktop/src/main/core/tools/control-finalize.ts');
  ok(cf.includes('acceptedFailedDivergence'), 'G3-1 control-finalize 接入 acceptedFailedDivergence');
  ok(cf.includes("acceptanceVerdictOf(accPayload) === 'failed'") && cf.includes("args.confirm_unjudged === true") && cf.includes('args.confirm_reason'),
    'G3-2 放行条件含 judged failed + confirm_unjudged + confirm_reason');
  ok(cf.includes("kind: 'acceptance_failed_user_accepted'") && cf.includes('验收未达成，但用户已确认接受口径偏差'),
    'G3-3 落覆盖完成账 + checks 留痕');
  ok(cf.includes('if (acceptanceBlock && !acceptedFailedDivergence) return acceptanceBlock;'),
    'G3-4 反证：未确认时 acceptanceBlock 仍拦');
}

async function groupG4(): Promise<void> {
  console.log('\n【G4】M-12 归档目录默认排除 + M-31 amend 提示可行动出路');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wa-rr-b5-'));
  fs.mkdirSync(path.join(dir, 'apps/_archive/old'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'apps/current'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'apps/_archive/old/engine.ts'), 'export const FINDME = 1;\n');
  fs.writeFileSync(path.join(dir, 'apps/current/live.ts'), 'export const FINDME = 2;\n');
  const res = await searchPathForPattern({ pattern: 'FINDME', workingDir: dir, fileTypes: '.ts' });
  ok(res.ok && res.results.some((r) => r.file.endsWith('live.ts')) && res.results.length === 1, 'G4-1 现行文件仍被搜到');
  ok(res.ok && !res.results.some((r) => r.file.includes('_archive')), 'G4-2 归档目录默认不扫（apps/_archive 被排除）');
  const ro = code('apps/worker-ant-desktop/src/main/core/tools/readonly.ts');
  const tg = code('apps/worker-ant-desktop/src/main/core/tool-guards.ts');
  ok(tg.includes("name === '_archive'"), 'G4-3 search_path 递归跳过 _archive');
  ok(ro.includes("entry.name === '_archive'"), 'G4-4 file_retrieval 递归跳过 _archive');
  ok(ro.includes('archived: true') && ro.includes('已归档（非现行代码'), 'G4-5 list_files 归档目录返回 archived 说明');
  ok(ro.includes('[已归档·非现行]'), 'G4-6 read_file 显式读归档件加警示前缀');
  const amend = gitWriteRefusal('git commit --amend --no-edit', { commitPolicy: 'path', isSubtask: false });
  ok(amend?.deny_kind === 'git_amend_forbidden' && String(amend?.error ?? '').includes('git reset --soft HEAD~1'),
    'G4-7 amend 仍禁（不放宽）且给出 reset --soft 等效出路', String(amend?.error ?? '').slice(-80));
}

async function main(): Promise<void> {
  checkBuildPins(ok);
  groupG1();
  groupG2();
  groupG3();
  await groupG4();
  console.log(`\n合计：pass=${pass} fail=${fail}`);
  if (fail > 0) process.exit(1);
}

void main();
