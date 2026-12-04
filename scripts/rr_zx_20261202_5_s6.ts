/**
 * zx_20261202_5 S6 受控回归 —— 「跨节点与设备云端到端」。
 *
 * 覆盖（对应方案 §4 S6 的 C4/C7）：
 *   C 契约六件：三件新列随建单落库；`contractFromTask` + 三件 + 回执 ⇒ 可过校验；缺件 ⇒ missing。
 *   E enforceContract：建单派发读 `dispatch.enforce_contract`（缺省开）；契约随派发 opts 传入。
 *   D 设备云：美的小米 Provider 在生产装配处注册（未配置账号如实拒，不触网）；默认传输可注入。
 *   W 建单表单：列表/详情两个建单入口都有三件契约字段。
 *
 * 纪律：直引生产真实现；断言文案不含失败字形；不新增 build 钉字面量；`checkBuildPins(ok)` 不传 distDir。
 */
import fs from 'node:fs';
import path from 'node:path';
import { checkBuildPins } from './lib/rr-pins.js';
import { contractFromTask, validateDispatchContract } from '../apps/worker-ant-desktop/src/main/core/dispatch-contract.js';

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
const rootDir = path.join(__dirname, '..');
const A = 'apps/worker-ant-desktop';
const read = (p: string): string => fs.readFileSync(path.join(rootDir, p), 'utf-8');

function groupContract(): void {
  const full = contractFromTask(
    { title: '任务', description: '描述', acceptanceCriteria: 'pnpm typecheck 退出码 0' },
    { deadline_at: '2026-12-31T18:00:00+08:00', permission_scope: '只读；不改仓库', deliverable_format: 'Markdown 报告', receipt_via: 'ans-dispatch-result' },
  );
  const v = validateDispatchContract(full);
  ok(v.ok, 'C1 六件齐 + 验收可机检 ⇒ 校验通过', JSON.stringify({ missing: v.missing, errors: v.errors }));
  const noDeadline = validateDispatchContract(contractFromTask({ title: 't', description: 'd', acceptanceCriteria: 'exit 0' }, { permission_scope: '只读', deliverable_format: 'md', receipt_via: 'ans-dispatch-result' }));
  ok(noDeadline.missing.includes('deadline_at'), 'C2 缺截止时间 ⇒ 点名 missing');
  const badAcceptance = validateDispatchContract(contractFromTask({ title: 't', description: 'd', acceptanceCriteria: '看着不错' }, { deadline_at: '2026-12-31T18:00:00+08:00', permission_scope: '只读', deliverable_format: 'md', receipt_via: 'ans-dispatch-result' }));
  ok(!badAcceptance.ok && badAcceptance.errors.some((e) => e.includes('验收标准不可机检')), 'C3 验收不可机检 ⇒ 报错');
}

function groupWiring(): void {
  const dbSrc = read(`${A}/src/main/database.ts`);
  for (const c of ['deadline_at', 'permission_scope', 'deliverable_format']) {
    ok(dbSrc.includes(`ADD COLUMN ${c}`), `W1 旧库迁移含 ${c}`);
  }
  const ipc = read(`${A}/src/main/ipc/project.ipc.ts`);
  ok(ipc.includes('deadline_at, permission_scope, deliverable_format, context_json'), 'W2 建单 INSERT 落三列');
  ok(ipc.includes("readBoolSetting(db, 'dispatch.enforce_contract')"), 'W3 派发读 enforceContract 开关（缺省开）');
  ok(ipc.includes("receipt_via: 'ans-dispatch-result'"), 'W4 回执方式随契约补全');
  const tasks = read(`${A}/renderer/src/pages/TasksPage.tsx`);
  const detail = read(`${A}/renderer/src/pages/TaskDetailPage.tsx`);
  ok(tasks.includes('deadlineAt') && tasks.includes('permissionScope') && tasks.includes('deliverableFormat'), 'W5 列表建单表单有三件契约输入');
  ok(detail.includes('deadlineAt') && detail.includes('permissionScope') && detail.includes('deliverableFormat'), 'W6 详情建子任务表单有三件契约输入');
}

function groupCloud(): void {
  const src = read(`${A}/src/main/ipc/devices.ipc.ts`);
  ok(src.includes('createMideaProvider(') && src.includes('defaultMideaTransport'), 'D1 美的云 Provider 生产注册（默认传输可注入）');
  ok(src.includes('createMiotProvider(') && src.includes('defaultMiotTransport'), 'D2 小米 miot Provider 生产注册');
  ok(src.includes("settingsGet('device.midea.access_token')"), 'D3 美的凭据从 settings/secret 现读');
  ok(src.includes("settingsGet('device.miot.service_token')") && src.includes("settingsGet('device.miot.ssecurity')"), 'D4 miot 凭据从 settings/secret 现读');
  ok(/catch \(e\) \{ console\.warn\(`\[devices\] 美的云 Provider 注册失败/.test(src), 'D5 注册失败如实告警、不阻断启动');
}

function main(): void {
  console.log('\n=== zx_20261202_5 S6 契约六件 ===');
  groupContract();
  console.log('\n=== zx_20261202_5 S6 接线 ===');
  groupWiring();
  console.log('\n=== zx_20261202_5 S6 设备云 ===');
  groupCloud();
  console.log('\n=== build pins ===');
  checkBuildPins((cond, label, detail) => ok(cond, label, detail));
  console.log(`\n结果：${pass} 通过 / ${fail} 失败`);
  if (fail > 0) process.exit(1);
}

main();
