/**
 * zx_20261214_1 B11 受控回归 —— 走查证据与工具说明（M5/M7）。
 *
 * 钉住三件事：
 *   P-1 方案文档硬规则：涉及「走查/截图」的里程碑必须给可执行工具或改成「静态锚点 + 运行时补测清单」；
 *   T-1 `bash` 工具描述前置能力差异（单条只读、不支持 cd、写操作改用 execute_command）；
 *   T-2 提交守卫提示保留「新文件先 git add」的实操指引（M4/M7 的真标本）。
 *
 * 纪律：零网络 / 零 electron / 零 better-sqlite3。
 */
import fs from 'node:fs';
import path from 'node:path';
import { planDocRuleOf } from '../apps/worker-ant-desktop/src/main/core/plan-doc-lint.js';

const ROOT = path.join(__dirname, '..');

let pass = 0;
let fail = 0;
function ok(cond: boolean, label: string, detail?: string): void {
  if (cond) { pass++; console.log(`  PASS ${label}${detail ? ` — ${detail}` : ''}`); }
  else { fail++; console.error(`  FAIL ${label}${detail ? ` — ${detail}` : ''}`); }
}

const raw = (rel: string): string => fs.readFileSync(path.join(ROOT, rel), 'utf-8');

function main(): void {
  console.log('\n【P-1】方案文档硬规则：走查/截图要可执行');
  const rule = planDocRuleOf('plans/improve/zx_20261214_1.md');
  ok(rule.includes('静态锚点 + 运行时补测清单') && rule.includes('截图'), 'P-1a 方案规则含走查/截图的可执行替代');
  ok(planDocRuleOf('普通实现任务') === '', 'P-1b 非方案文档任务 ⇒ 不追加（字节不变）');

  console.log('\n【T-1】bash 工具描述前置能力差异');
  const reg = raw('apps/worker-ant-desktop/src/main/core/tool-registry.ts');
  ok(/description: '执行只读 shell 命令（单条，不支持 cd；需在子目录跑或写操作请改用 execute_command）'/.test(reg),
    'T-1a bash 描述含「单条/不支持 cd/execute_command」');

  console.log('\n【T-2】提交守卫的新文件指引');
  const git = raw('apps/worker-ant-desktop/src/main/core/git-write-policy.ts');
  ok(/新文件先 `git add -- <你的文件\.\.\.>`/.test(git) && /git add -- <你的文件\.\.\.>/.test(git),
    'T-2a 守卫提示保留「新文件先 git add」');

  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail === 0 ? 0 : 1);
}

main();
