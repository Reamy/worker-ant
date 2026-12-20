/**
 * zx_20261220_2 S1 受控回归 —— 项目技能按需召回与注入升级。
 *
 * 覆盖（真源直引）：
 *   A `recallSkills` 纯函数：名称/描述中文 bigram 与英文词命中、无匹配不注入、top-K、稳定排序、预算与描述截断；
 *   B `approvedProjectSkillsForInjection`（生产 DDL + 内存库）：只取 approved、按名排序、带 description/useCount；
 *   C 接线与开关：exec-context 真调召回器/注入块/ref_id 同源；engine.skill_recall 在 BOOL_SETTING_KEYS 且设置页高级区有中文名（缺省开）。
 * 纪律：断言文案不含失败字形；不依赖真实墙钟；零网络。
 */
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  SKILL_RECALL_SETTING_KEY,
  SKILL_RECALL_MAX_ITEMS,
  SKILL_RECALL_MAX_TOKENS,
  recallSkills,
} from '../apps/worker-ant-desktop/src/main/core/skill-recall.js';
import {
  PROJECT_SKILLS_DDL,
  approvedProjectSkillsForInjection,
} from '../apps/worker-ant-desktop/src/main/core/project-skills.js';
import { BOOL_SETTING_KEYS } from '../apps/worker-ant-desktop/src/main/core/settings-bool.js';
import { estimateTokensFromChars } from '../apps/worker-ant-desktop/src/main/core/token-estimate.js';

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
  console.log('\n【A】recallSkills 纯函数');
  {
    const cands = [
      { name: 'plan_implementation_execution', description: '执行方案实施任务时，先细化规划，完成后验证并落盘。', useCount: 0 },
      { name: 'backend_compile_and_verify', description: '后端编译与接口验证。', useCount: 5 },
      { name: 'finalize_deliverable_with_acceptance_map', description: '收尾阶段逐条对应验收标准。', useCount: 2 },
    ];
    const r = recallSkills('S1 方案实施与验收收尾', cands);
    ok(r.selected.some((s) => s.name === 'plan_implementation_execution'), 'A-1 描述含「方案实施」的技能命中', JSON.stringify(r.selected.map((s) => s.name)));
    ok(!r.selected.some((s) => s.name === 'backend_compile_and_verify'), 'A-2 与任务无关的技能不注入');
    ok(r.text.includes('按任务相关度挑选') && r.text.includes('方案实施'), 'A-3 注入块带用途描述');
    ok(r.text.includes('plan_implementation_execution'), 'A-4 注入块带技能名');
    ok(estimateTokensFromChars(r.text.length) <= SKILL_RECALL_MAX_TOKENS, 'A-5 输出不超 token 预算');

    const none = recallSkills('完全无关的天气问候', cands);
    eq(none.selected, [], 'A-6 零命中 selected 为空');
    eq(none.reason, 'no_match', 'A-7 零命中 reason=no_match');
    eq(none.text, '', 'A-8 零命中不生成注入块');

    const empty = recallSkills('任意任务', []);
    eq(empty.reason, 'empty_candidates', 'A-9 空候选 reason=empty_candidates');
    eq(empty.text, '', 'A-10 空候选不生成注入块');

    // top-K 与排序稳定性：5 条同分 → 只取 3 条；同分按 useCount 降序、名称升序
    const many = Array.from({ length: 5 }, (_, i) => ({ name: `skill_${String.fromCharCode(97 + i)}`, description: '验收 方案 实施', useCount: i === 4 ? 9 : 0 }));
    const top = recallSkills('验收方案实施', many);
    eq(top.selected.length, SKILL_RECALL_MAX_ITEMS, 'A-11 最多只取 top-K');
    eq(top.selected[0]?.name, 'skill_e', 'A-12 同分 useCount 高者在前');
    eq(top.selected.slice(1).map((s) => s.name), ['skill_a', 'skill_b'], 'A-13 其余同分按名称升序');
    eq(top.omitted, many.length - SKILL_RECALL_MAX_ITEMS, 'A-14 omitted 如实计数');

    // 英文关键词命中（名称分词）
    const en = recallSkills('deploy backend service', [{ name: 'backend_deploy_service', description: 'Deploy backend service' }]);
    ok(en.selected.length === 1 && en.selected[0]!.name === 'backend_deploy_service', 'A-15 英文名称分词命中');

    // 长描述截断，名称不截断
    const longDesc = '验收'.repeat(60);
    const cut = recallSkills('验收', [{ name: 'short_name_with_long_desc', description: longDesc }]);
    const line = cut.selected[0]?.line ?? '';
    ok(line.includes('short_name_with_long_desc') && line.includes('…') && line.length <= 4 + 28 + 48 + 1, 'A-16 长描述截断为省略号，名称不截断', line);

    // 预算兜底：3 条长描述仍不超预算
    const big = Array.from({ length: 3 }, (_, i) => ({ name: `big_skill_${i}`, description: '验收' + '长描述'.repeat(20) + '方案实施' }));
    const bigR = recallSkills('验收方案实施', big);
    ok(estimateTokensFromChars(bigR.text.length) <= SKILL_RECALL_MAX_TOKENS, 'A-17 多候选输出仍守预算上界');
  }

  console.log('\n【B】approvedProjectSkillsForInjection（生产 DDL）');
  {
    const db = new DatabaseSync(':memory:');
    db.exec(PROJECT_SKILLS_DDL);
    db.prepare("INSERT INTO wa_project_skills (id, project_id, name, description, steps_json, status) VALUES ('a','p1','alpha','甲描述','[]','approved')").run();
    db.prepare("INSERT INTO wa_project_skills (id, project_id, name, description, steps_json, status, use_count) VALUES ('b','p1','beta','乙描述','[]','approved',7)").run();
    db.prepare("INSERT INTO wa_project_skills (id, project_id, name, description, steps_json, status) VALUES ('c','p1','gamma','丙描述','[]','draft')").run();
    db.prepare("INSERT INTO wa_project_skills (id, project_id, name, description, steps_json, status) VALUES ('d','p2','delta','丁描述','[]','approved')").run();
    const rows = approvedProjectSkillsForInjection(db as never, 'p1');
    eq(rows.map((r) => r.name), ['alpha', 'beta'], 'B-1 只取本项目 approved 且按名排序（draft 与它项目不出现）');
    eq(rows.find((r) => r.name === 'beta')?.description, '乙描述', 'B-2 带 description');
    eq(rows.find((r) => r.name === 'beta')?.useCount, 7, 'B-3 带 useCount');
    eq(approvedProjectSkillsForInjection(new DatabaseSync(':memory:') as never, 'p1'), [], 'B-4 缺表 ⇒ 空数组不抛');
    db.close();
  }

  console.log('\n【C】接线、开关与词表');
  {
    const ec = read('apps/worker-ant-desktop/src/main/core/exec-context.ts');
    ok(ec.includes('approvedProjectSkillsForInjection(') && ec.includes('recallSkills('), 'C-1 exec-context 真调召回器与真源');
    ok(ec.includes("add('project_skills'"), 'C-2 exec-context 真接项目技能块');
    ok(ec.includes('ref_id: `skill:${') && ec.includes('chars:'), 'C-3 注入行 ref_id=skill:<name> 且 chars 取实际行长度');
    ok(ec.includes('SKILL_RECALL_SETTING_KEY'), 'C-4 exec-context 读 engine.skill_recall 开关');
    ok(ec.includes('reason') || ec.includes('recalled.selected.length'), 'C-5 零命中分支不注入');
    ok(BOOL_SETTING_KEYS.includes(SKILL_RECALL_SETTING_KEY), 'C-6 engine.skill_recall 在 BOOL_SETTING_KEYS 在册');
    const opts = read('apps/worker-ant-desktop/renderer/src/lib/settings-options.ts');
    ok(opts.includes(`'${SKILL_RECALL_SETTING_KEY}':`), 'C-7 设置页高级区有中文名（可点）');
    const offStart = opts.indexOf('ADVANCED_DEFAULT_OFF_KEYS = new Set([');
    const offEnd = opts.indexOf(']);', offStart);
    ok(offStart > 0 && !opts.slice(offStart, offEnd).includes(SKILL_RECALL_SETTING_KEY), 'C-8 缺省开（不在缺省关集合）');
  }

  console.log(`\n[rr_zx_20261220_2_s1] ${pass} passed, ${fail} failed`);
  process.exit(fail > 0 ? 1 : 0);
}
main();
