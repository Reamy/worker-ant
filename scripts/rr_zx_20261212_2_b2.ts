/**
 * zx_20261212_2 B2 受控回归：密钥闸误报与特权通道（F13/F14）。
 *
 * 病根（2026-12-12 S2 实测）：删掉 `TaskDetailPage.tsx` 行首 `<h3>` 后，整条 4KB JSX 行在 diff 里
 *   变成新的 `+` 行；high_entropy 整行扫描命中旧内容片段 `:(***0?`，三次拒绝合法提交。且
 *   `run_privileged` 在用户审批**之前**就过同一密钥闸 ⇒「授权 run_privileged 绕过」是死循环。
 *
 * 纪律：直引生产纯函数；断言文案不含失败字形；`checkBuildPins(ok)`。
 */
import fs from 'node:fs';
import { checkBuildPins } from './lib/rr-pins.js';
import { scanForSecrets, scanUnifiedDiff } from '../apps/worker-ant-desktop/src/main/core/secret-scan.js';

let pass = 0;
let fail = 0;
function ok(cond: boolean, label: string, detail?: string): void {
  if (cond) { pass++; console.log(`  ok ${label}${detail ? ` — ${detail}` : ''}`); }
  else { fail++; console.error(`  FAIL ${label}${detail ? ` — ${detail}` : ''}`); }
}

const HIGH = 'aB3:x(0)?zzzzzzzzzzzzzzzzzz';
const FILE = 'apps/worker-ant-desktop/renderer/src/pages/TaskDetailPage.tsx';

function diffOf(oldLine: string, newLine: string): string {
  return [
    'diff --git a/x.tsx b/x.tsx',
    '--- a/x.tsx',
    '+++ b/x.tsx',
    '@@ -2101 +2101 @@',
    `-${oldLine}`,
    `+${newLine}`,
  ].join('\n');
}

function groupRewrittenLine(): void {
  console.log('\n【A】整行重写：旧内容里的高熵串不再误报');
  const oldLine = `<div><h3 className="t">Title</h3><span title="${HIGH}">x</span></div>`;
  const newLine = `<div><span title="${HIGH}">x</span></div>`;
  const hits = scanUnifiedDiff(diffOf(oldLine, newLine));
  ok(hits.filter((h) => h.kind === 'high_entropy').length === 0,
    'A1 删掉行首 <h3> 后旧高熵片段不报', JSON.stringify(hits));
  ok(scanForSecrets(oldLine).some((h) => h.kind === 'high_entropy'),
    'A2 对照：该片段单独扫描仍会命中（证明 A1 来自 diff 配对，不是规则失灵）');
}

function groupNewToken(): void {
  console.log('\n【B】真正新增的高熵串仍要报');
  const oldLine = '<div><h3>Title</h3></div>';
  const newLine = `<div><span title="${HIGH}">x</span></div>`;
  const hits = scanUnifiedDiff(diffOf(oldLine, newLine));
  ok(hits.some((h) => h.kind === 'high_entropy'), 'B1 修改行里新加的高熵串被报', JSON.stringify(hits));

  const added = scanUnifiedDiff([
    'diff --git a/x.ts b/x.ts',
    '--- /dev/null',
    '+++ b/x.ts',
    '@@ -0,0 +1 @@',
    `+const k = "${HIGH}";`,
  ].join('\n'));
  ok(added.some((h) => h.kind === 'high_entropy'), 'B2 全新文件行里的高熵串被报', JSON.stringify(added));
}

function groupRealCredential(): void {
  console.log('\n【C】真凭据：整行重写也照报');
  const oldLine = '<div>password: "supersecret123"</div>';
  const newLine = `<div className="x">password: "supersecret123" title="${HIGH}"</div>`;
  const hits = scanUnifiedDiff(diffOf(oldLine, newLine));
  ok(hits.some((h) => h.kind === 'password_key'), 'C1 未改动片段里的 password 仍被报', JSON.stringify(hits));
  ok(hits.some((h) => h.kind === 'high_entropy'), 'C2 同时新增的高熵串也被报', JSON.stringify(hits));
}

function groupWiring(): void {
  console.log('\n【D】特权通道同样先过密钥闸；提示不再说假话');
  const shell = fs.readFileSync('apps/worker-ant-desktop/src/main/core/tools/shell.ts', 'utf8');
  const iGate = shell.indexOf('const privSecretGate = secretGateForCommand(args.command, workingDir);');
  const iApprove = shell.indexOf('wa_approvals');
  ok(iGate >= 0 && iApprove >= 0 && iGate < iApprove,
    'D1 run_privileged 的密钥闸在用户审批之前', `gate=${iGate} approve=${iApprove}`);
  const scan = fs.readFileSync('apps/worker-ant-desktop/src/main/core/secret-scan.ts', 'utf8');
  ok(scan.includes('run_privileged 同样先过本闸，不能绕过'), 'D2 拒绝提示如实说明 run_privileged 不能绕闸');
}

function groupKindFilter(): void {
  console.log('\n【E】按类过滤：high_entropy 与真凭据可分开取');
  const text = `k="${HIGH}" password: "supersecret123"`;
  const onlyEntropy = scanForSecrets(text, { kinds: ['high_entropy'] });
  const onlyPwd = scanForSecrets(text, { kinds: ['password_key'] });
  ok(onlyEntropy.length > 0 && onlyEntropy.every((h) => h.kind === 'high_entropy'), 'E1 只取 high_entropy');
  ok(onlyPwd.length > 0 && onlyPwd.every((h) => h.kind === 'password_key'), 'E2 只取 password_key');
}

function main(): void {
  checkBuildPins(ok);
  groupRewrittenLine();
  groupNewToken();
  groupRealCredential();
  groupWiring();
  groupKindFilter();
  console.log(`\n汇总：${pass} 通过 / ${fail} 失败`);
  if (fail > 0) process.exit(1);
}

main();
