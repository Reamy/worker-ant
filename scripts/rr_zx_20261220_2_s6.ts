/**
 * zx_20261220_2 S6 受控回归 —— 偏好证据/冲突上屏 + 忽略习惯服务端留痕。
 *
 * 覆盖（真源直引）：
 *   A `preference-evidence-view` 纯函数：来源标签/证据摘要/冲突摘要（同主题不同值命中、同值不误报、不同主题不误报、坏 JSON 不抛）；
 *   B `preference-habits-ignore`：服务端持久化（新增/幂等/上限/坏 JSON/坏 id 拒绝/按用户隔离）；
 *   C 接线：PreferencesPage 用 evidence/conflict 纯函数 + preferences:ignoreHabit + 旧 localStorage 迁移；admin.ipc 注册并按 ignored 过滤 habits。
 * 纪律：断言文案不含失败字形；零网络；内存库。
 */
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  PREFERENCE_SOURCE_LABEL,
  preferenceConflictSummary,
  preferenceEvidenceDetail,
  preferenceEvidenceSummary,
  preferenceTopicKey,
} from '../apps/worker-ant-desktop/src/main/core/preference-evidence-view.js';
import {
  IGNORED_HABITS_MAX_PER_USER,
  IGNORED_HABITS_SETTING_KEY,
  ignoreHabit,
  ignoredHabitsFor,
} from '../apps/worker-ant-desktop/src/main/core/preference-habits-ignore.js';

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

function main(): void {
  console.log('\n【A】证据/冲突纯函数');
  eq(PREFERENCE_SOURCE_LABEL.auto_extract, '自动提取', 'A-1 来源标签 auto_extract');
  eq(PREFERENCE_SOURCE_LABEL.user_onboarding, '引导采集', 'A-2 来源标签 user_onboarding');
  eq(preferenceTopicKey('用户偏好你偏好的前端技术栈：Vue / Nuxt'), '前端技术栈', 'A-3 主题键抽取（无前导「的」）');
  eq(preferenceTopicKey('我偏好使用模型 deepseek 来处理任务'), '', 'A-4 无主题冒号句式 ⇒ 空');

  const auto = { source: 'auto_extract', evidence: { signal: 'assistant_pattern', count: 1 } };
  ok(preferenceEvidenceSummary(auto).includes('自动提取') && preferenceEvidenceSummary(auto).includes('对话句式') && preferenceEvidenceSummary(auto).includes('×1'), 'A-5 auto_extract 证据摘要含来源/信号/次数', preferenceEvidenceSummary(auto));
  const habit = { source: 'auto_extract', evidence: { signal: 'habit', count: 3, habitKind: 'model' } };
  ok(preferenceEvidenceSummary(habit).includes('习惯建议') && preferenceEvidenceSummary(habit).includes('×3'), 'A-6 habit 证据摘要', preferenceEvidenceSummary(habit));
  const conflictAuto = { source: 'auto_extract', evidence: { signal: 'assistant_pattern', count: 1, conflictsWith: 'x1' } };
  ok(preferenceEvidenceSummary(conflictAuto).includes('与已生效偏好冲突'), 'A-7 evidence.conflictsWith 摘要带冲突提示', preferenceEvidenceSummary(conflictAuto));
  eq(preferenceEvidenceSummary({ source: 'user_onboarding' }), '引导采集', 'A-8 无证据字段只出来源');
  eq(preferenceEvidenceDetail({ source: 'user_onboarding' }), '', 'A-8b 非自动提取无 detail（避免与来源 chip 重复）');
  ok(preferenceEvidenceDetail(auto) === '证据：对话句式 ×1' && !preferenceEvidenceDetail(auto).includes('自动提取'), 'A-8c 自动提取 detail 不含来源标签（供已生效卡片 chip 下渲染）', preferenceEvidenceDetail(auto));
  ok(preferenceEvidenceSummary({ source: 'auto_extract', evidence_json: 'not-json' }).includes('自动提取'), 'A-9 坏 evidence_json 不抛只出来源');
  eq(preferenceEvidenceSummary({ source: 'unknown_src' }), 'unknown_src', 'A-10 未知来源原样回显');

  const vue = { id: 'a1', content: '用户偏好你偏好的前端技术栈：Vue / Nuxt', status: 'accepted', source: 'user_onboarding' };
  const react = { id: 'a2', content: '用户偏好你偏好的前端技术栈：React', status: 'accepted', source: 'auto_extract' };
  const dbPref = { id: 'a3', content: '用户偏好你偏好的数据库：SQLite', status: 'accepted', source: 'user_onboarding' };
  const pendingReact = { id: 'p1', content: '用户偏好你偏好的前端技术栈：React', status: 'pending', source: 'auto_extract' };
  ok(preferenceConflictSummary(vue, [vue, react, dbPref]).includes('React'), 'A-11 accepted 冲突：同主题不同值命中并给出对方正文');
  eq(preferenceConflictSummary(vue, [vue, dbPref]), '', 'A-12 不同主题不误报');
  eq(preferenceConflictSummary(vue, [vue, { ...vue, id: 'dup' }]), '', 'A-13 同内容不误报冲突');
  ok(preferenceConflictSummary(pendingReact, [vue, pendingReact, dbPref]).includes('Vue / Nuxt'), 'A-14 pending 候选与已生效 accepted 冲突命中');

  console.log('\n【B】忽略习惯服务端持久化');
  const db = new DatabaseSync(':memory:');
  db.exec("CREATE TABLE wa_settings (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at TEXT DEFAULT (datetime('now')));");
  const r1 = ignoreHabit(db as never, 'u1', 'model:deepseek-v4-flash');
  eq([r1.ok, r1.ids], [true, ['model:deepseek-v4-flash']], 'B-1 首次忽略写入');
  ok(ignoredHabitsFor(db as never, 'u1').includes('model:deepseek-v4-flash'), 'B-2 读回该用户忽略列表');
  eq(ignoredHabitsFor(db as never, 'u2'), [], 'B-3 按用户隔离（u2 为空）');
  const r2 = ignoreHabit(db as never, 'u1', 'model:deepseek-v4-flash');
  eq([r2.ok, r2.ids], [true, ['model:deepseek-v4-flash']], 'B-4 重复忽略幂等');
  const rBad = ignoreHabit(db as never, 'u1', '');
  eq([rBad.ok, rBad.error?.code], [false, 'INVALID_REQUEST'], 'B-5 空 habitId 拒绝');
  // 上限
  for (let i = 0; i < IGNORED_HABITS_MAX_PER_USER + 5; i++) ignoreHabit(db as never, 'u1', `h:${i}`);
  ok(ignoredHabitsFor(db as never, 'u1').length <= IGNORED_HABITS_MAX_PER_USER, 'B-6 每用户上限生效', `n=${ignoredHabitsFor(db as never, 'u1').length}`);
  // 坏 JSON 回落
  db.prepare('UPDATE wa_settings SET value = ? WHERE key = ?').run('not-json', IGNORED_HABITS_SETTING_KEY);
  eq(ignoredHabitsFor(db as never, 'u1'), [], 'B-7 坏 JSON 回落空列表不抛');
  eq(ignoreHabit(db as never, 'u1', 'x').ok, true, 'B-8 坏 JSON 后仍可重新写入');
  db.close();

  console.log('\n【C】接线与词表');
  const page = read('apps/worker-ant-desktop/renderer/src/pages/PreferencesPage.tsx');
  ok(page.includes('preferenceEvidenceSummary(') && page.includes('preferenceConflictSummary('), 'C-1 PreferencesPage 用证据/冲突纯函数');
  ok(page.includes("invoke('preferences:ignoreHabit'") || page.includes('preferences:ignoreHabit'), 'C-2 PreferencesPage 调 preferences:ignoreHabit');
  ok(page.includes('removeItem(HABIT_IGNORED_KEY)') && !page.includes('localStorage.setItem(HABIT_IGNORED_KEY'), 'C-3 忽略习惯改服务端（旧 localStorage 仅迁移读取后清除）');
  const admin = read('apps/worker-ant-desktop/src/main/ipc/admin.ipc.ts');
  ok(admin.includes("ipcMain.handle('preferences:ignoreHabit'") && admin.includes('ignoreHabit(') && admin.includes('ignoredHabitsFor('), 'C-4 admin.ipc 注册 preferences:ignoreHabit 并过滤 habits');
  const share = read('apps/worker-ant-desktop/src/main/ipc/admin.ipc.ts');
  ok(share.includes('habitSuggestions(db as never, id)') && share.includes('ignoredHabitsFor('), 'C-5 preferences:habits 用同一忽略清单过滤');

  console.log(`\n[rr_zx_20261220_2_s6] ${pass} passed, ${fail} failed`);
  process.exit(fail > 0 ? 1 : 0);
}
main();
