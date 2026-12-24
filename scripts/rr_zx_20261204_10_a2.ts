/**
 * rr_zx_20261204_10_a2 —— S2「建单与里程碑状态的诚实化」的受控回归。
 *
 * 触发来源：`plans/improve/zx_20261204_10.md` §4 S2。
 * 基线：S1–S9 九单全部 `acceptance=""` 被建出；9/9 里程碑 done；任务头对 `no_user_criteria` 无任何提示。
 *
 * 本套件守五件事：
 *   A 纯函数：空判据 ⇒ 明确拒绝理由；有判据 ⇒ 空串（放行）
 *   B 接线：`useMilestoneBoard.createImplTask` 在 `tasks.create` 之前判拒绝理由
 *   C 读模型：`plan:milestones` 带出落地任务的验收三态（verified/reason/criteria）
 *   D 界面：里程碑行能显示“未核验/未设判据”；任务头能显示“未设判据（不可验收）”
 *   E 反证：有判据的任务/已核验的里程碑不得出现这些提示
 */
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { implBriefRefusal } from '../apps/worker-ant-desktop/renderer/src/lib/milestone-brief-guard.js';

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

const ROOT = path.join(__dirname, '..');
const read = (p: string): string => fs.readFileSync(path.join(ROOT, p), 'utf-8');

function groupA(): void {
  ok(implBriefRefusal('').length > 0, 'A1 空判据给出拒绝理由');
  ok(implBriefRefusal('   ').length > 0, 'A2 纯空白同空判据');
  ok(implBriefRefusal(undefined).length > 0, 'A3 undefined 同空判据');
  eq(implBriefRefusal('可机检判据：grep 命中'), '', 'A4 有判据放行（空串）');
  ok(implBriefRefusal('').includes('完成判据'), 'A5 理由指向「完成判据」（可执行下一步）', implBriefRefusal(''));
}

function groupB(): void {
  const hook = read('apps/worker-ant-desktop/renderer/src/hooks/useMilestoneBoard.ts');
  ok(hook.includes('implBriefRefusal'), 'B1 hook 引入唯一判据函数');
  ok(/const\s+refusal\s*=\s*implBriefRefusal\(\s*brief\.acceptance\s*\)/.test(hook), 'B2 对 brief.acceptance 求拒绝理由');
  const refusalAt = hook.indexOf('implBriefRefusal(brief.acceptance)');
  const createAt = hook.indexOf('tasks.create(', refusalAt);
  ok(refusalAt >= 0 && createAt > refusalAt, 'B3 拒绝判定在 tasks.create 之前', `${refusalAt} < ${createAt}`);
  ok(/if\s*\(\s*refusal\s*\)/.test(hook), 'B4 有拒绝理由时提前返回');
  // zx_20261206_1 S18：拒绝判定抽进 `createOneImplTask`，回执由调用方（单条/批量）统一上屏。
  //   断言按更强的新形状：拒绝理由以 `skipped.reason` 返回，且调用方把它写进可见回执。
  // zx_20261209_2 F6：拒因仍以 skipped.reason 返回，且附候选诊断（取文档/候选数），不静默失败。
  ok(/return \{ kind: 'skipped', milestone: m, reason: `\$\{refusal\}/.test(hook)
    && hook.includes('pickedDoc') && hook.includes('docCount'), 'B5 拒绝理由以 skipped.reason 返回（含候选诊断）');
  ok(/kind === 'skipped'[\s\S]{0,160}setCreateMsg\(/.test(hook), 'B5b 单条入口把 skipped.reason 写进可见回执');
}

function groupC(): void {
  const admin = read('apps/worker-ant-desktop/src/main/ipc/admin.ipc.ts');
  const handler = admin.slice(admin.indexOf("ipcMain.handle('plan:milestones'"), admin.indexOf("ipcMain.handle('plan:milestoneBrief'"));
  ok(handler.includes('acceptance_verified'), 'C1 plan:milestones 带出 acceptance_verified');
  ok(handler.includes('acceptance_reason'), 'C2 plan:milestones 带出 acceptance_reason');
  ok(handler.includes('acceptance_criteria'), 'C3 plan:milestones 带出落地任务的验收标准原文');
  ok(handler.includes('json_valid(t.context_json)'), 'C4 读 context_json 前有真 json_valid 守卫（不是注释里的字样）');
  const hook = read('apps/worker-ant-desktop/renderer/src/hooks/useMilestoneBoard.ts');
  ok(/acceptance_verified\??:|acceptanceVerified\??:/.test(hook), 'C5 MilestoneRow 类型含验收态字段');
}

function groupD(): void {
  const ms = read('apps/worker-ant-desktop/renderer/src/components/task/TaskMilestones.tsx');
  ok(ms.includes('验收未核验'), 'D1 里程碑行有「验收未核验」文案');
  ok(ms.includes('未设判据'), 'D2 里程碑行有「未设判据」文案');
  ok(/acceptance_verified/.test(ms) && /acceptance_reason/.test(ms), 'D3 徽标按读模型真值判（不是猜）');
  const strip = read('apps/worker-ant-desktop/renderer/src/components/task/TaskMetaStrip.tsx');
  ok(strip.includes('no_user_criteria'), 'D4 任务头按 no_user_criteria 判');
  ok(strip.includes('未设判据'), 'D5 任务头有「未设判据（不可验收）」');
  const page = read('apps/worker-ant-desktop/renderer/src/pages/TaskDetailPage.tsx');
  ok(/acceptance:\s*acceptanceCheck/.test(page), 'D6 页面把 acceptanceCheck 传给元信息段');
}

function groupE(): void {
  const ms = read('apps/worker-ant-desktop/renderer/src/components/task/TaskMilestones.tsx');
  // 反证：徽标条件必须带“未核验/未设判据”的方向，不能无条件渲染
  ok(/acceptance_verified\s*===\s*0|acceptance_verified\s*!==\s*1|!acceptanceVerified/.test(ms), 'E1 徽标只对未核验侧生效（源码有方向性判据）');
  ok(/acceptance_verified\s*===\s*1/.test(ms) || /acceptanceVerified\s*===\s*true/.test(ms), 'E2 已核验侧有显式放行（不是同一行全显示）');
}

function groupG(): void {
  // 真跑 `plan:milestones` 的 SQL：坏 context_json 不得拖垮整条看板（json_valid 守卫的行为证明）。
  const admin = read('apps/worker-ant-desktop/src/main/ipc/admin.ipc.ts');
  const m = /db\.prepare\(\s*`(SELECT pm\.milestone[\s\S]*?)`\s*\)/.exec(admin);
  const sql = m?.[1] ?? '';
  ok(sql.length > 0, 'G1 抽得出 plan:milestones SQL');
  const db = new DatabaseSync(':memory:') as any;
  db.exec('CREATE TABLE wa_plan_milestones (plan_task_id TEXT, milestone TEXT, status TEXT, implemented_by_task_id TEXT, updated_at TEXT)');
  // A_20261205_5：读模型新增 t.status（里程碑 doing ≠ 任务在跑）；夹具按生产列补齐。
  db.exec('CREATE TABLE wa_tasks (id TEXT, title TEXT, context_json TEXT, acceptance_criteria TEXT, status TEXT)');
  db.prepare('INSERT INTO wa_plan_milestones VALUES (?,?,?,?,?)').run('p', 'S1', 'done', 't', '2026');
  db.prepare('INSERT INTO wa_tasks VALUES (?,?,?,?,?)').run('t', '坏行', '{broken json', '', 'executing');
  let rows: Array<Record<string, unknown>> | null = null;
  let threw = '';
  try { rows = db.prepare(sql).all('p') as Array<Record<string, unknown>>; } catch (e) { threw = (e as Error).message; }
  eq(threw, '', 'G2 坏 context_json 不抛（json_valid 守卫真生效）');
  eq(rows?.[0]?.acceptance_verified, null, 'G3 坏行读不到 ⇒ null（不补 0）');
}

function main(): void {
  console.log('\n=== zx_20261204_10 S2 · 建单与里程碑状态的诚实化 ===');
  groupA();
  groupB();
  groupC();
  groupD();
  groupE();
  groupG();
  console.log(`\n${fail === 0 ? 'PASS' : 'FAIL'} rr_zx_20261204_10_a2: ${pass} 通过 / ${fail} 失败\n`);
  process.exit(fail === 0 ? 0 : 1);
}

main();
