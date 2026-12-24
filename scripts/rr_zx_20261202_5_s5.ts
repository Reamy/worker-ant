/**
 * zx_20261202_5 S5 受控回归 —— 「交付入口：岗位卡 / 账单 / 预演」。
 *
 * 覆盖（对应方案 §4 S5 的 C1/C2/C3）：
 *   P 岗位能力卡：新列进 DDL + 迁移；`getPosition` 读回 v2 字段；`buildPositionCard` 用真列构造。
 *   B 注入账单：任务详情有只读卡，读 `tasks:injectionBill`，无账单显示“未生成”。
 *   D 派发预演：main 有 `task:dispatchPreview` / `task:dispatchDecide`；详情有预演卡与三路按钮。
 *   W 接线：PositionsPage 有「能力卡 v2」入口；改派复用既有 `dispatchCreatedTask`。
 *
 * 纪律：直引生产真实现；断言文案不含失败字形；不新增 build 钉字面量；`checkBuildPins(ok)` 不传 distDir。
 */
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { checkBuildPins } from './lib/rr-pins.js';
import { POSITIONS_DDL, getPosition, updatePositionCard } from '../apps/worker-ant-desktop/src/main/core/positions.js';
import { buildPositionCard } from '../apps/worker-ant-desktop/src/main/core/position-card.js';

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
const rootDir = path.join(__dirname, '..');
const A = 'apps/worker-ant-desktop';
const read = (p: string): string => fs.readFileSync(path.join(rootDir, p), 'utf-8');

function groupPositionCard(): void {
  const db = new DatabaseSync(':memory:');
  db.exec(POSITIONS_DDL);
  const cols = (db.prepare("PRAGMA table_info('wa_positions')").all() as Array<{ name: string }>).map((c) => c.name);
  for (const c of ['duties_json', 'models_json', 'data_scope_json', 'approval_chain_json', 'deliverable_templates_json']) {
    ok(cols.includes(c), `P1 新列在册：${c}`);
  }
  db.prepare(`INSERT INTO wa_positions
    (id, name, category, description, duties_json, models_json, data_scope_json, approval_chain_json, deliverable_templates_json)
    VALUES (?,?,?,?,?,?,?,?,?)`).run(
    'p1', '岗位一', 'custom', '说明',
    '["守时","如实"]',
    '[{"model_ref":"m1"}]',
    '{"project_ids":["proj1"],"paths":[],"deny":[]}',
    '[{"action":"git_push","approver":"owner"}]',
    '[{"template_id":"t1"}]',
  );
  const p = getPosition(db as never, 'p1');
  ok(!!p, 'P2 岗位读回');
  if (p) {
    eq(p.duties, ['守时', '如实'], 'P3 duties 读回');
    eq(p.models.length, 1, 'P4 models 读回');
    eq(p.dataScope?.project_ids, ['proj1'], 'P5 data_scope 读回');
    eq(p.approvalChain.length, 1, 'P6 approval_chain 读回');
    eq(p.deliverableTemplates.length, 1, 'P7 deliverable_templates 读回');
    const card = buildPositionCard({ position: p, approvedSkillNames: [] });
    eq(card.duties, ['守时', '如实'], 'P8 能力卡用真列构造 duties');
    ok(!card.undeclared.includes('duties'), 'P9 有值时 duties 不再进 undeclared');
  }
  // 空行：未声明仍如实进 undeclared（不补默认值）
  db.prepare('INSERT INTO wa_positions (id,name,category,description) VALUES (?,?,?,?)').run('p2', '岗位二', 'custom', '');
  const p2 = getPosition(db as never, 'p2');
  if (p2) {
    const card2 = buildPositionCard({ position: p2, approvedSkillNames: [] });
    ok(card2.undeclared.includes('duties') && card2.undeclared.includes('data_scope'), 'P10 空行仍进 undeclared（不猜）');
    eq(card2.data_scope, null, 'P11 data_scope 空行保持 null');
  }
  db.close();

  const dbSrc = read(`${A}/src/main/database.ts`);
  ok(dbSrc.includes("ALTER TABLE wa_positions ADD COLUMN duties_json"), 'P12 旧库迁移含 duties_json');
  ok(dbSrc.includes("ALTER TABLE wa_positions ADD COLUMN data_scope_json"), 'P13 旧库迁移含 data_scope_json');
}

function groupCardWrite(): void {
  const db = new DatabaseSync(':memory:');
  db.exec(POSITIONS_DDL);
  db.prepare('INSERT INTO wa_positions (id,name,category,description) VALUES (?,?,?,?)').run('p1', '岗位一', 'custom', '');
  const r1 = updatePositionCard(db as never, 'p1', { duties: '守时\n如实', approvalChain: '[{"action":"git_push","approver":"owner"}]' });
  ok(r1.ok, 'P14 能力卡写口：duties/approval_chain 可写');
  const p1 = getPosition(db as never, 'p1');
  eq(p1?.duties, ['守时', '如实'], 'P15 duties 按行写入');
  eq(p1?.approvalChain.length, 1, 'P16 approval_chain 按 JSON 写入');
  const bad = updatePositionCard(db as never, 'p1', { approvalChain: 'not-json' });
  ok(!bad.ok && bad.code === 'INVALID_INPUT', 'P17 坏 JSON 拒写（不抹原值）');
  const p2 = getPosition(db as never, 'p1');
  eq(p2?.approvalChain.length, 1, 'P18 拒写后原 approval_chain 保留');
  db.close();
  const ipc = read(`${A}/src/main/ipc/positions.ipc.ts`);
  ok(ipc.includes("positions:updateCard") && ipc.includes('updatePositionCard('), 'P19 IPC 接线能力卡写口');
  const api = read(`${A}/renderer/src/lib/ipc.ts`);
  ok(api.includes("positions:updateCard") && api.includes('updateCard:'), 'P20 renderer API 暴露能力卡写口');
  const page = read(`${A}/renderer/src/pages/PositionsPage.tsx`);
  ok(page.includes('savePositionCard(') && page.includes('保存能力卡'), 'P21 岗位页有保存能力卡入口');
}

function groupBill(): void {
  const bill = read(`${A}/renderer/src/components/task/TaskInjectionBillCard.tsx`);
  ok(bill.includes("tasks:injectionBill"), 'B1 账单卡读注入账单（只读口）');
  ok(bill.includes('本次注入账单'), 'B2 有「本次注入账单」卡');
  ok(bill.includes('本次未生成'), 'B3 无账单如实显示未生成（不补 0）');
  ok(bill.includes('丢弃') && bill.includes('source_hint'), 'B4 展示 dropped 与 source_hint');
}

function groupDispatchPreview(): void {
  const ipc = read(`${A}/src/main/ipc/project.ipc.ts`);
  ok(ipc.includes("'task:dispatchPreview'"), 'D1 main 有派发预演只读口');
  ok(ipc.includes("'task:dispatchDecide'"), 'D2 main 有三路决策口');
  ok(ipc.includes('previewBeforeDispatch('), 'D3 预演走同源 previewBeforeDispatch');
  ok(ipc.includes('resolvePreviewDecision('), 'D4 决策走纯判据 resolvePreviewDecision');
  ok(ipc.includes('dispatchCreatedTask(') && ipc.includes('targetNodeId: decision.targetNodeId'), 'D5 改派复用既有 dispatchCreatedTask({targetNodeId})');
  const page = read(`${A}/renderer/src/pages/TaskDetailPage.tsx`);
  const card = read(`${A}/renderer/src/components/task/TaskDispatchPreviewCard.tsx`);
  ok(page.includes('<TaskDispatchPreviewCard') && card.includes("'task:dispatchPreview'") && card.includes("'task:dispatchDecide'"), 'D6 详情页接预演/决策 IPC（经组件）');
  ok(card.includes('派发预演') && card.includes('就这样') && card.includes('锁本机') && card.includes('改派到这里'), 'D7 预演卡有三路按钮');
}

function groupWiring(): void {
  const page = read(`${A}/renderer/src/pages/PositionsPage.tsx`);
  ok(page.includes('loadPositionCard(') && page.includes('能力卡 v2'), 'W1 岗位页有「能力卡 v2」入口');
  ok(page.includes('undeclared') && page.includes('未声明'), 'W2 能力卡展示 undeclared/未声明');
  const ipc = read(`${A}/renderer/src/lib/ipc.ts`);
  ok(ipc.includes("'positions:card'"), 'W3 renderer API 暴露 positions:card');
}

function main(): void {
  console.log('\n=== zx_20261202_5 S5 岗位能力卡 ===');
  groupPositionCard();
  console.log('\n=== zx_20261202_5 S5 能力卡写口 ===');
  groupCardWrite();
  console.log('\n=== zx_20261202_5 S5 注入账单 ===');
  groupBill();
  console.log('\n=== zx_20261202_5 S5 派发预演 ===');
  groupDispatchPreview();
  console.log('\n=== zx_20261202_5 S5 接线 ===');
  groupWiring();
  console.log('\n=== build pins ===');
  checkBuildPins((cond, label, detail) => ok(cond, label, detail));
  console.log(`\n结果：${pass} 通过 / ${fail} 失败`);
  if (fail > 0) process.exit(1);
}

main();
