/**
 * zx_20261204_9 S9 受控回归（agent G）。
 *
 * 钉住三件事：
 *   ① 探索配额表：`research` 30→36 后，41 步研究任务 hard=33（改前 30）；小步数逐值不变；
 *      `plan_profile` 同档；`code` 40 步仍 20（ratio 约束）；`configuration` 20 步仍 10。
 *   ② 派生键 `quotaKeyOfTask`：规划父任务（`context_json.plan_profile` 或父描述命名规则）的子任务
 *      按 `plan_profile` 派生；普通父/无父/父读失败按 `archetype`（不抛）。
 *   ③ 接线：`exec-step.ts` 574/622 两处不再各写 `d.planProfile ? 'plan_profile' : d.archetype`，
 *      改为共用一处 `quotaKeyOfTask(d.db, d.taskId, …)`；`step-budget` 的 `research` 表项为 36。
 *
 * 纪律：零网络 / 零 electron；db 用 `node:sqlite` 真 SQL；断言文案不含失败字形；
 *   不写只为下一轮的字面量。
 */
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import {
  resolveExplorationQuota,
  quotaKeyOfTask,
  EXPLORATION_HARD_CAP,
  EXPLORATION_QUOTA_RATIO,
  type QuotaKeyDb,
} from '../apps/worker-ant-desktop/src/main/core/step-budget.js';
import { deriveShellExploreQuota } from '../apps/worker-ant-desktop/src/main/core/tool-registry.js';
import { stripKeepingLines } from './lib/rr-pins.js';

const ROOT = path.join(__dirname, '..');
const A = 'apps/worker-ant-desktop';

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
function readCode(rel: string): string {
  return stripKeepingLines(fs.readFileSync(path.join(ROOT, rel), 'utf-8')).join('\n');
}

/** 最小 `wa_tasks` 夹具（只建本判据读取的四列）。 */
function fixtureDb(): DatabaseSync {
  const d = new DatabaseSync(':memory:');
  d.exec(`
    CREATE TABLE wa_tasks (
      id TEXT PRIMARY KEY,
      parent_task_id TEXT DEFAULT '',
      description TEXT DEFAULT '',
      context_json TEXT DEFAULT '{}'
    );
  `);
  return d;
}

const asQuotaDb = (d: DatabaseSync): QuotaKeyDb => d as unknown as QuotaKeyDb;

/* ═══ ① 配额表 ═════════════════════════════════════════════════════════════ */
function sectionQuota(): void {
  console.log('\n【①】探索配额表与派生值');

  // 改后/改前各一只标本：41 步研究任务此前被 cap=30 压住，现在 ratio 生效为 33。
  eq(EXPLORATION_HARD_CAP.research, 36, 'S9-1 research 硬线上限 = 36');
  eq(resolveExplorationQuota(41, 'research'), { soft: 12, hard: 33 }, 'S9-2 41 步 research ⇒ hard 33（此前 30）');
  ok(resolveExplorationQuota(41, 'research').hard > 30, 'S9-3 41 步 research 已突破旧 cap 30');
  eq(resolveExplorationQuota(41, 'plan_profile'), { soft: 12, hard: 33 }, 'S9-4 41 步 plan_profile 同为 33');

  // 小步数逐值不变（改前改后同为 ratio 派生值）。
  eq(resolveExplorationQuota(30, 'research'), { soft: 12, hard: 24 }, 'S9-5 30 步 research 仍 24（小步数不变）');
  eq(resolveExplorationQuota(20, 'configuration'), { soft: 6, hard: 10 }, 'S9-6 20 步 configuration 仍 10');
  eq(resolveExplorationQuota(40, 'code'), { soft: 12, hard: 20 }, 'S9-7 40 步 code 仍 20（ratio 约束，不被 cap 40 抬高）');

  // 45 步研究任务拿到 36（表的上限，仍未无限）。
  eq(resolveExplorationQuota(45, 'research').hard, 36, 'S9-8 45 步 research ⇒ 36（表上限，不是无限）');

  // 表外/其它形态逐字不变。
  eq(EXPLORATION_HARD_CAP.code, 48, 'S9-9 code 硬线 48（B6 改钉；原 40）');
  eq(EXPLORATION_HARD_CAP.configuration, 30, 'S9-10 configuration 硬线仍 30');
  eq(EXPLORATION_QUOTA_RATIO.research, 0.8, 'S9-11 research ratio 仍 0.8');
  eq(EXPLORATION_QUOTA_RATIO.plan_profile, 0.8, 'S9-12 plan_profile ratio 仍 0.8');

  // 派生口（生产唯一派生函数）与纯函数同值。
  eq(deriveShellExploreQuota(41, 'research').hard, 33, 'S9-13 deriveShellExploreQuota 共用同一派生值');
  eq(deriveShellExploreQuota(20, 'configuration').hard, 10, 'S9-14 deriveShellExploreQuota 小步数不变');
}

/* ═══ ② 派生键 quotaKeyOfTask ══════════════════════════════════════════════ */
function sectionKey(): void {
  console.log('\n【②】配额派生键 quotaKeyOfTask');

  const d = fixtureDb();
  d.exec(`
    INSERT INTO wa_tasks (id, parent_task_id, description, context_json) VALUES
      ('p-plan-ctx',  '', '普通描述，无命名规则', '{"plan_profile":true}'),
      ('p-plan-doc',  '', '项目实施方案计划存放于 plans/improve/zx_20261204_9.md', '{}'),
      ('p-normal',    '', '普通业务描述', '{}'),
      ('t-plan-ctx',  'p-plan-ctx',  '子任务描述', '{}'),
      ('t-plan-doc',  'p-plan-doc',  '子任务描述', '{}'),
      ('t-normal',    'p-normal',    '子任务描述', '{}'),
      ('t-orphan',    'p-missing',   '父行不存在', '{}'),
      ('t-root',      '',            '根任务', '{}');
  `);

  const q = asQuotaDb(d);
  eq(quotaKeyOfTask(q, 't-plan-ctx', false, 'research'), 'plan_profile', 'S9-15 父 context_json.plan_profile ⇒ plan_profile');
  eq(quotaKeyOfTask(q, 't-plan-doc', false, 'research'), 'plan_profile', 'S9-16 父描述含 plans/improve ⇒ plan_profile');
  eq(quotaKeyOfTask(q, 't-normal', false, 'research'), 'research', 'S9-17 普通父 ⇒ 按 archetype');
  eq(quotaKeyOfTask(q, 't-orphan', false, 'code'), 'code', 'S9-18 父行不存在 ⇒ 按 archetype（不阻断）');
  eq(quotaKeyOfTask(q, 't-root', false, 'code'), 'code', 'S9-19 无父任务 ⇒ 按 archetype');
  eq(quotaKeyOfTask(q, 't-plan-ctx', true, 'research'), 'plan_profile', 'S9-20 本任务 planProfile 优先');

  // 规划子任务 41 步的端到端派生：同一 maxSteps，键不同则硬线不同。
  const planKey = quotaKeyOfTask(q, 't-plan-ctx', false, 'research');
  eq(planKey, 'plan_profile', 'S9-25 规划子任务键稳定为 plan_profile');
  d.close();

  // 父读失败：db 抛错 ⇒ 不抛、回 archetype。
  const broken: QuotaKeyDb = { prepare() { throw new Error('db unavailable'); } };
  let threw = false;
  let out = '';
  try { out = quotaKeyOfTask(broken, 'x', false, 'research'); } catch { threw = true; }
  ok(!threw, 'S9-21 父读失败不抛错');
  eq(out, 'research', 'S9-22 父读失败回退 archetype');

  // 父描述另一只标本：命名规则关键词。
  const d2 = fixtureDb();
  d2.exec(`
    INSERT INTO wa_tasks (id, parent_task_id, description, context_json) VALUES
      ('p-rule', '', '按命名规则 zx_4位年2位月2位日 产出', '{}'),
      ('t-rule', 'p-rule', '子任务', '{}');
  `);
  eq(quotaKeyOfTask(asQuotaDb(d2), 't-rule', false, 'document'), 'plan_profile', 'S9-23 父描述含「命名规则」⇒ plan_profile');
  d2.exec(`
    INSERT INTO wa_tasks (id, parent_task_id, description, context_json) VALUES
      ('p-bad-json', '', '普通', 'not-json'),
      ('t-bad-json', 'p-bad-json', '子任务', '{}');
  `);
  eq(quotaKeyOfTask(asQuotaDb(d2), 't-bad-json', false, 'document'), 'document', 'S9-24 父 context_json 损坏 ⇒ 不抛、按 archetype');
  d2.close();
}

/* ═══ ③ 接线 ═══════════════════════════════════════════════════════════════ */
function sectionWiring(): void {
  console.log('\n【③】exec-step 接线与 step-budget 表项');

  const exec = readCode(`${A}/src/main/core/exec-step.ts`);
  const handWritten = "d.planProfile ? 'plan_profile' : d.archetype";
  eq(exec.split(handWritten).length - 1, 0, 'S9-26 exec-step 不再手写两处三元');
  ok(exec.includes('quotaKeyOfTask(d.db, d.taskId, d.planProfile, d.archetype)'), 'S9-27 exec-step 调用同一 helper');
  // zx_20261205_3 D1/D2：两处仍共用同一派生键，且同时带上自有 archetype 与附言补额。
  eq(exec.split('deriveShellExploreQuota(d.maxSteps, d.archetype, exploreQuotaKey, exploreGrant, exploreHardCap)').length - 1, 2,
    'S9-28 两处共用派生键（含自有 archetype 取 max + 附言补额）');

  const budget = readCode(`${A}/src/main/core/step-budget.ts`);
  ok(/research:\s*36/.test(budget), 'S9-29 step-budget 表项 research: 36 在册');
  ok(/export function quotaKeyOfTask\(/.test(budget), 'S9-30 quotaKeyOfTask 定义在 step-budget');
}

sectionQuota();
sectionKey();
sectionWiring();

console.log(`\n结果：${pass} 通过 / ${fail} 失败`);
if (fail > 0) process.exitCode = 1;
