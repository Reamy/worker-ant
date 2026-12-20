/**
 * zx_20261220_2 S2 受控回归 —— 技能「注入→调用→成败」漏斗读模型与技能页体检。
 *
 * 覆盖（真源直引）：
 *   A `querySkillFunnel`：注入账（project_skill 行）+ 对话 `[skill]` 行 + 已批准技能名合并；项目过滤、时间窗、零调用清单、缺表不抛；
 *   B 既有 `querySkillUsageStats` 行为不受影响（共用 parseSkillToolResult）；
 *   C 接线：`skills:funnel` IPC 注册、renderer 包装、SkillsPage 体检卡与「只提示」边界文案。
 * 纪律：固定 nowMs 不依赖真实墙钟；断言文案不含失败字形；零网络。
 */
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  querySkillFunnel,
  querySkillUsageStats,
} from '../apps/worker-ant-desktop/src/main/core/skill-usage-stats.js';
import { PROJECT_SKILLS_DDL } from '../apps/worker-ant-desktop/src/main/core/project-skills.js';

let pass = 0;
let fail = 0;
function ok(cond: boolean, label: string, detail?: string): void {
  if (cond) { pass++; console.log(`  ok ${label}${detail ? ` — ${detail}` : ''}`); }
  else { fail++; console.error(`  FAIL ${label}${detail ? ` — ${detail}` : ''}`); }
}
function eq(actual: unknown, expect: unknown, label: string): void {
  const a = JSON.stringify(actual); const e = JSON.stringify(expect);
  ok(a === e, label, `${a} vs ${e}`);
}

const root = path.join(__dirname, '..');
const read = (rel: string): string => fs.readFileSync(path.join(root, rel), 'utf-8');
const NOW = Date.parse('2026-12-20T12:00:00Z');
const iso = (daysAgo: number): string => new Date(NOW - daysAgo * 86400_000).toISOString();

function makeDb(): DatabaseSync {
  const db = new DatabaseSync(':memory:');
  db.exec(PROJECT_SKILLS_DDL);
  db.exec(`
    CREATE TABLE wa_tasks (id TEXT PRIMARY KEY, project_id TEXT);
    CREATE TABLE wa_context_injections (
      id TEXT PRIMARY KEY, task_id TEXT, source TEXT, ref_id TEXT, chars INTEGER DEFAULT 0,
      est_tokens INTEGER DEFAULT 0, outcome TEXT DEFAULT 'pending', created_at TEXT
    );
    CREATE TABLE wa_task_conversations (
      id TEXT PRIMARY KEY, task_id TEXT, role TEXT, content TEXT, created_at TEXT
    );
  `);
  const ps = db.prepare("INSERT INTO wa_project_skills (id, project_id, name, description, steps_json, status, use_count) VALUES (?,?,?,?,?,?,?)");
  ps.run('s-a', 'p1', 'alpha_skill', '甲', '[]', 'approved', 2);
  ps.run('s-b', 'p1', 'beta_skill', '乙', '[]', 'approved', 0);
  ps.run('s-c', 'p1', 'gamma_skill', '丙', '[]', 'approved', 0);
  ps.run('s-d', 'p2', 'delta_skill', '丁', '[]', 'approved', 4);
  ps.run('s-e', 'p1', 'draft_skill', '草稿', '[]', 'draft', 0);
  const tk = db.prepare('INSERT INTO wa_tasks (id, project_id) VALUES (?,?)');
  tk.run('t1', 'p1'); tk.run('t2', 'p1'); tk.run('t3', 'p2');
  const ci = db.prepare('INSERT INTO wa_context_injections (id, task_id, source, ref_id, chars, est_tokens, outcome, created_at) VALUES (?,?,?,?,?,?,?,?)');
  ci.run('i1', 't1', 'project_skill', 'skill:alpha_skill', 30, 8, 'completed', iso(1));
  ci.run('i2', 't2', 'project_skill', 'skill:alpha_skill', 30, 8, 'completed', iso(2));
  ci.run('i3', 't1', 'project_skill', 'skill:beta_skill', 20, 5, 'completed', iso(1));
  ci.run('i4', 't1', 'memory', 'skill:beta_skill', 20, 5, 'completed', iso(1)); // 非 project_skill 不算
  ci.run('i5', 't1', 'project_skill', 'skill:beta_skill', 20, 5, 'completed', iso(60)); // 窗口外
  const cv = db.prepare('INSERT INTO wa_task_conversations (id, task_id, role, content, created_at) VALUES (?,?,?,?,?)');
  cv.run('c1', 't1', 'tool', '[skill] {"skill":"alpha_skill","type":"prompt"}', iso(1));
  cv.run('c2', 't2', 'tool', '[skill] {"skill":"alpha_skill","error":"boom"}', iso(2));
  cv.run('c3', 't1', 'tool', '[bash] echo hi', iso(1));
  cv.run('c4', 't3', 'tool', '[skill] {"skill":"delta_skill"}', iso(1));
  return db;
}

function main(): void {
  console.log('\n【A】querySkillFunnel 漏斗读模型');
  const db = makeDb();
  const all = querySkillFunnel(db as never, { days: 30, nowMs: NOW });
  eq(all.summary, { skills: 4, injected: 3, calls: 3, errors: 1, zeroCall: 2, zeroCallSkills: ['beta_skill', 'gamma_skill'] }, 'A-1 全局汇总（窗口/来源过滤/零调用清单）');
  const a = all.items.find((x) => x.name === 'alpha_skill');
  eq([a?.injected, a?.calls, a?.errors, a?.useCount, a?.lastCallAt], [2, 2, 1, 2, iso(1)], 'A-2 alpha 注入 2 / 调用 2（含 1 错）/ useCount 2 / 最近调用时刻');
  eq(all.items.find((x) => x.name === 'beta_skill')?.injected, 1, 'A-3 beta 注入 1（窗口外与非 project_skill 行不计）');
  eq(all.items.find((x) => x.name === 'draft_skill'), undefined, 'A-4 draft 技能不入已批准漏斗');
  eq(all.items.map((x) => x.name), ['alpha_skill', 'beta_skill', 'delta_skill', 'gamma_skill'], 'A-5 排序：注入降序 → 调用降序 → 名称升序');

  const p1 = querySkillFunnel(db as never, { projectId: 'p1', days: 30, nowMs: NOW });
  eq([p1.summary.skills, p1.summary.injected, p1.summary.calls, p1.summary.errors, p1.summary.zeroCall], [3, 3, 2, 1, 2], 'A-6 按项目过滤（p1 不含 p2 的 delta_skill）');
  eq(p1.items.map((x) => x.name), ['alpha_skill', 'beta_skill', 'gamma_skill'], 'A-7 项目过滤后名单正确');

  const short = querySkillFunnel(db as never, { days: 1, nowMs: NOW });
  ok(short.summary.calls === 2, 'A-8 days=1 窗口只统计近 1 天（alpha 成功 + delta）', `calls=${short.summary.calls}`);

  const empty = querySkillFunnel(new DatabaseSync(':memory:') as never, { days: 30, nowMs: NOW });
  eq([empty.summary.skills, empty.summary.injected, empty.summary.calls, empty.summary.errors, empty.summary.zeroCall], [0, 0, 0, 0, 0], 'A-9 缺表/空库 ⇒ 全 0 不抛');
  eq(empty.items, [], 'A-10 缺表 ⇒ items 空数组');

  // B 既有统计仍工作
  const legacy = querySkillUsageStats(db as never, { days: 30, limit: 10 });
  ok(legacy.total >= 3 && legacy.stats.some((s) => s.skill_name === 'alpha_skill' && s.error_count === 1), 'B-1 querySkillUsageStats 既有解析行为不变', `total=${legacy.total}`);
  db.close();

  console.log('\n【C】接线、IPC 与技能页体检卡');
  const admin = read('apps/worker-ant-desktop/src/main/ipc/admin.ipc.ts');
  ok(admin.includes("ipcMain.handle('skills:funnel'") && admin.includes('querySkillFunnel('), 'C-1 admin.ipc 注册只读 skills:funnel 并调 querySkillFunnel');
  const ipc = read('apps/worker-ant-desktop/renderer/src/lib/ipc.ts');
  ok(ipc.includes("'skills:funnel'") && /funnel\s*:\s*\(/.test(ipc), 'C-2 renderer skillsIpc 有 funnel 包装');
  const page = read('apps/worker-ant-desktop/renderer/src/pages/SkillsPage.tsx');
  ok(page.includes('技能体检') && page.includes('skillsIpc.funnel') || page.includes('skills.funnel'), 'C-3 SkillsPage 调 skills:funnel 并出现「技能体检」');
  ok(page.includes('只提示，不改技能状态'), 'C-4 体检卡有「只提示，不改技能状态」边界文案');
  ok(page.includes('已批准') && page.includes('注入') && page.includes('调用') && page.includes('零调用'), 'C-5 体检卡汇总字段齐全');
  ok(page.includes('Section'), 'C-6 沿用既有 Section 原语');

  console.log(`\n[rr_zx_20261220_2_s2] ${pass} passed, ${fail} failed`);
  process.exit(fail > 0 ? 1 : 0);
}
main();
