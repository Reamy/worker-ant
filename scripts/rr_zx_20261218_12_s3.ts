/**
 * rr_zx_20261218_12_s3 —— 里程碑 S3「岗位经验 → 技能草案：core/ipc 一条链 + 零的原因」的受控回归。
 *
 * 依据：`plans/improve/zx_20261218_12.md` §6（S3）。守五组事：
 *   A 分诊（正）：内存库造 5 条经验（未采纳 / 未可复用 / 未晋升技能 / 已退役 / 满足）⇒
 *     `explainPositionSkillDraftability` 对应拒因各 1、`eligible=1`、`total=5`；**只读**（不改 wa_position_skills）。
 *   B 一条链（正）：`ensurePositionSkillDraftsFromLessons` 后 `wa_position_skills` 增 1 行 `draft` 且
 *     `source_lesson_id` 指向该经验（不自动批准：approved_at 为 null）；再调一次 `created=0`（幂等，`already` 计数）；
 *     既有 `ensurePositionSkillDraftFromLesson` 的拒因**字面量不变**（not_accepted / not_reusable /
 *     not_promoted_to_skills / retired_or_superseded / already / empty_content / empty_lesson_id / lesson_not_found）。
 *   C 反例：`accepted ∧ reusable=0` ⇒ 不生成；`promoted_to='skills'` 但已退役 / 被替代 ⇒ 不生成；
 *     同名冲突 ⇒ `duplicate` 计数、不抛；单步超长（>300）⇒ `other` 计数（不抛）。
 *   D 护：草案批准（`decidePositionSkill`）后仍能注册进 `skill-registry`（既有语义不动）。
 *   E 旧库：无 `wa_position_skills` 表 ⇒ 分诊返回全 0/空（`readable:false`）、不抛。
 *   S 静态接线：`positions.ipc.ts` 两个新通道存在且形状与 core 同源；晋升动作保留既有调用并回可读回执；
 *     `core/position-skills.ts` 判据共用 `skillDraftRejection`（不写第二把尺）；`decidePositionSkill` /
 *     `main/index.ts` 既有调用未改；不改 renderer。
 *
 * 纪律：真源直 import（改签名即编译期红）；不删旧断言；断言文案不含通过/失败字形。
 */
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { checkBuildPins, stripKeepingLines } from './lib/rr-pins.js';
import { POSITIONS_DDL } from '../apps/worker-ant-desktop/src/main/core/positions.js';
import {
  POSITION_SKILLS_DDL,
  SKILL_DRAFTABILITY_REASON_KEYS,
  decidePositionSkill,
  ensurePositionSkillDraftFromLesson,
  ensurePositionSkillDraftsFromLessons,
  explainPositionSkillDraftability,
  listPositionSkills,
  skillDraftNameFromContent,
  skillDraftRejection,
} from '../apps/worker-ant-desktop/src/main/core/position-skills.js';
import {
  listPositionSkills as listRegistryPositionSkills,
  unregisterPositionSkill,
} from '../apps/worker-ant-desktop/src/main/core/skill-registry.js';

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
const A = 'apps/worker-ant-desktop';
const read = (rel: string): string => fs.readFileSync(path.join(ROOT, rel), 'utf-8');
const code = (rel: string): string => stripKeepingLines(read(rel)).join('\n');

const ZERO_REASONS = {
  not_accepted: 0, not_reusable: 0, not_promoted_to_skills: 0, retired_or_superseded: 0,
  already: 0, duplicate: 0, empty_content: 0, other: 0,
};

interface LessonSeed {
  id: string;
  position_id?: string;
  task_id?: string;
  content?: string;
  status?: string;
  reusable?: number;
  promoted_to?: string | null;
  retired_at?: string | null;
  superseded_by?: string | null;
}

/** 内联最小库：岗位主表 + 经验表 + 技能表（都取生产 DDL 真源）；可选缺 `wa_position_skills`。 */
function newDb(opts: { withSkillsTable?: boolean; withPositions?: boolean } = {}): DatabaseSync {
  const db = new DatabaseSync(':memory:');
  if (opts.withPositions !== false) db.exec(POSITIONS_DDL);
  if (opts.withSkillsTable !== false) db.exec(POSITION_SKILLS_DDL);
  return db;
}

function seedPosition(db: DatabaseSync, id = 'pos1', name = '财务岗'): void {
  db.prepare('INSERT INTO wa_positions (id, name, category) VALUES (?, ?, ?)').run(id, name, 'custom');
}

function seedLesson(db: DatabaseSync, l: LessonSeed, idx = 0): void {
  db.prepare(
    `INSERT INTO wa_position_lessons
       (id, position_id, task_id, project_id, content, status, reusable, promoted_to, retired_at, superseded_by)
     VALUES (?, ?, ?, 'p1', ?, ?, ?, ?, ?, ?)`,
  ).run(
    l.id,
    l.position_id ?? 'pos1',
    l.task_id ?? `t-${l.id}-${idx}`,
    l.content ?? `做法-${l.id}`,
    l.status ?? 'accepted',
    l.reusable ?? 1,
    l.promoted_to === undefined ? null : l.promoted_to,
    l.retired_at ?? null,
    l.superseded_by ?? null,
  );
}

function skillCount(db: DatabaseSync): number {
  return (db.prepare('SELECT COUNT(*) AS n FROM wa_position_skills').get() as { n?: number }).n ?? 0;
}

/** 5 条标本：未采纳 / 未可复用 / 未晋升技能 / 已退役 / 满足。 */
const FIVE: LessonSeed[] = [
  { id: 'L-NA', status: 'pending', reusable: 1, promoted_to: null },
  { id: 'L-NR', status: 'accepted', reusable: 0, promoted_to: 'skills' },
  { id: 'L-NP', status: 'accepted', reusable: 1, promoted_to: 'rules' },
  { id: 'L-RET', status: 'accepted', reusable: 1, promoted_to: 'skills', retired_at: '2026-12-01 00:00:00' },
  { id: 'L-OK', status: 'accepted', reusable: 1, promoted_to: 'skills', content: '上线前先跑一遍回归。' },
];

function seedFive(db: DatabaseSync): void {
  seedPosition(db);
  for (const l of FIVE) seedLesson(db, l);
}

// ── A 分诊（正）──────────────────────────────────────────────────────────────
function sectionA(): void {
  console.log('\n【A】只读分诊：5 条经验各落一格，eligible=1');
  const db = newDb();
  seedFive(db);

  const r = explainPositionSkillDraftability(db as never);
  eq(r.total, 5, 'A1 total=5（扫全表）');
  eq(r.eligible, 1, 'A2 eligible=1（只有「满足」那条可生成）');
  eq(r.readable, true, 'A3 表齐备 ⇒ readable=true');
  eq(r.reasons.not_accepted, 1, 'A4 not_accepted=1（未采纳）');
  eq(r.reasons.not_reusable, 1, 'A5 not_reusable=1（未可复用）');
  eq(r.reasons.not_promoted_to_skills, 1, 'A6 not_promoted_to_skills=1（未晋升技能）');
  eq(r.reasons.retired_or_superseded, 1, 'A7 retired_or_superseded=1（已退役）');
  eq(r.reasons.already, 0, 'A8 already=0');
  eq(r.reasons.duplicate, 0, 'A9 duplicate=0');
  eq(r.reasons.empty_content, 0, 'A10 empty_content=0');
  eq(r.reasons.other, 0, 'A11 other=0');

  // 分诊只读：不写 wa_position_skills、不改经验行。
  eq(skillCount(db), 0, 'A12 分诊后 wa_position_skills 仍 0 行（只读）');
  eq(
    (db.prepare("SELECT COUNT(*) AS n FROM wa_position_lessons WHERE status='accepted' AND promoted_to='skills'").get() as { n?: number }).n,
    3,
    'A13 分诊不改经验状态（accepted∧skills 仍 3 行）',
  );

  // 纯判据单测（与写路同一把尺）：字面量逐个对。
  eq(skillDraftRejection({ status: 'pending', reusable: 1, promoted_to: 'skills' }), 'not_accepted', 'A14 判据: 未采纳 ⇒ not_accepted');
  eq(skillDraftRejection({ status: 'accepted', reusable: 0, promoted_to: 'skills' }), 'not_reusable', 'A15 判据: 未可复用 ⇒ not_reusable');
  eq(skillDraftRejection({ status: 'accepted', reusable: 1, promoted_to: 'rules' }), 'not_promoted_to_skills', 'A16 判据: 未晋升技能 ⇒ not_promoted_to_skills');
  eq(skillDraftRejection({ status: 'accepted', reusable: 1, promoted_to: 'skills', retired_at: '2026-12-01' }), 'retired_or_superseded', 'A17 判据: 已退役 ⇒ retired_or_superseded');
  eq(skillDraftRejection({ status: 'accepted', reusable: 1, promoted_to: 'skills', superseded_by: 'x' }), 'retired_or_superseded', 'A18 判据: 被替代 ⇒ retired_or_superseded');
  eq(skillDraftRejection({ status: 'accepted', reusable: 1, promoted_to: 'skills', retired_at: null, superseded_by: null }), null, 'A19 判据: 满足 ⇒ null（通过）');
  db.close();
}

// ── B 一条链（正）────────────────────────────────────────────────────────────
function sectionB(): void {
  console.log('\n【B】ensure 一条链：增 1 行 draft，再调幂等（already），既有拒因字面量不变');
  const db = newDb();
  seedFive(db);

  const r1 = ensurePositionSkillDraftsFromLessons(db as never);
  eq(r1.created, 1, 'B1 首次 ensure created=1');
  eq(r1.skipped, 0, 'B2 首次 ensure skipped=0（扫表 WHERE 只命中 1 条）');
  eq(skillCount(db), 1, 'B3 wa_position_skills 增 1 行');
  const row = db.prepare('SELECT id, status, approved_at, source_lesson_id, name, steps_json FROM wa_position_skills').get() as {
    id?: string; status?: string; approved_at?: string | null; source_lesson_id?: string; name?: string; steps_json?: string;
  };
  eq(row.status, 'draft', 'B4 只产 draft（永不自动批准）');
  eq(row.approved_at, null, 'B5 approved_at 仍 null（不自动批准）');
  eq(row.source_lesson_id, 'L-OK', 'B6 source_lesson_id 指向「满足」那条经验');
  eq(row.name, skillDraftNameFromContent('上线前先跑一遍回归。'), 'B7 技能名与同源派生一致');
  eq(r1.reasons.already, 1, 'B8 ensure 回执 reasons 为写后快照：already=1');
  eq(r1.reasons.not_accepted, 1, 'B9 写后快照仍如实报 not_accepted=1');
  eq(r1.reasons.duplicate, 0, 'B10 写后快照 duplicate=0（本次没有冲突）');

  const r2 = ensurePositionSkillDraftsFromLessons(db as never);
  eq(r2.created, 0, 'B11 再调一次 created=0（幂等）');
  eq(skillCount(db), 1, 'B12 行数不增（仍 1 行）');
  eq(r2.reasons.already, 1, 'B13 幂等回执 already=1');

  const r3 = ensurePositionSkillDraftFromLesson(db as never, 'L-OK');
  eq(r3.created, false, 'B14 单条再调 created=false');
  eq(r3.reason, 'already', 'B15 单条幂等拒因仍是 already');

  // 既有拒因字面量逐个钉（一字不改）
  eq(ensurePositionSkillDraftFromLesson(db as never, 'L-NA').reason, 'not_accepted', 'B16 既有拒因字面量 not_accepted 不变');
  eq(ensurePositionSkillDraftFromLesson(db as never, 'L-NR').reason, 'not_reusable', 'B17 既有拒因字面量 not_reusable 不变');
  eq(ensurePositionSkillDraftFromLesson(db as never, 'L-NP').reason, 'not_promoted_to_skills', 'B18 既有拒因字面量 not_promoted_to_skills 不变');
  eq(ensurePositionSkillDraftFromLesson(db as never, 'L-RET').reason, 'retired_or_superseded', 'B19 既有拒因字面量 retired_or_superseded 不变');
  eq(ensurePositionSkillDraftFromLesson(db as never, '').reason, 'empty_lesson_id', 'B20 既有拒因字面量 empty_lesson_id 不变');
  eq(ensurePositionSkillDraftFromLesson(db as never, 'nope').reason, 'lesson_not_found', 'B21 既有拒因字面量 lesson_not_found 不变');

  // empty_content（既有语义）——单独库，避免污染 A/B 的计数。
  const db2 = newDb();
  seedPosition(db2);
  seedLesson(db2, { id: 'L-EMPTY', content: '   ', status: 'accepted', reusable: 1, promoted_to: 'skills' });
  eq(ensurePositionSkillDraftFromLesson(db2 as never, 'L-EMPTY').reason, 'empty_content', 'B22 既有拒因字面量 empty_content 不变');
  eq(explainPositionSkillDraftability(db2 as never).reasons.empty_content, 1, 'B23 分诊同格：empty_content=1');
  eq(skillCount(db2), 0, 'B24 空正文不生成草案');
  db2.close();

  // 写后分诊：eligible=0，already=1
  const after = explainPositionSkillDraftability(db as never);
  eq(after.eligible, 0, 'B25 写后分诊 eligible=0');
  eq(after.reasons.already, 1, 'B26 写后分诊 already=1');
  eq(after.total, 5, 'B27 写后分诊 total 仍 5（不删经验）');
  db.close();
}

// ── C 反例 ──────────────────────────────────────────────────────────────────
function sectionC(): void {
  console.log('\n【C】反例：不可复用 / 已退役 / 被替代 / 同名冲突 / 单步超长');

  // C1 accepted ∧ reusable=0 ⇒ 不生成
  {
    const db = newDb();
    seedPosition(db);
    seedLesson(db, { id: 'L1', status: 'accepted', reusable: 0, promoted_to: 'skills', content: '不可复用经验' });
    const e = ensurePositionSkillDraftFromLesson(db as never, 'L1');
    eq(e.created, false, 'C1 accepted∧reusable=0 不生成（单条）');
    eq(e.reason, 'not_reusable', 'C2 拒因 not_reusable');
    eq(ensurePositionSkillDraftsFromLessons(db as never).created, 0, 'C3 扫表也不生成');
    eq(skillCount(db), 0, 'C4 wa_position_skills 仍 0 行');
    const rep = explainPositionSkillDraftability(db as never);
    eq([rep.eligible, rep.reasons.not_reusable], [0, 1], 'C5 分诊：eligible=0 / not_reusable=1');
    db.close();
  }

  // C2 promoted_to='skills' 但已退役 / 被替代 ⇒ 不生成
  {
    const db = newDb();
    seedPosition(db);
    seedLesson(db, { id: 'L-RET', status: 'accepted', reusable: 1, promoted_to: 'skills', retired_at: '2026-12-01 00:00:00' });
    seedLesson(db, { id: 'L-SUP', status: 'accepted', reusable: 1, promoted_to: 'skills', superseded_by: 'L-RET' });
    eq(ensurePositionSkillDraftFromLesson(db as never, 'L-RET').reason, 'retired_or_superseded', 'C6 已退役 ⇒ 不生成（retired_or_superseded）');
    eq(ensurePositionSkillDraftFromLesson(db as never, 'L-SUP').reason, 'retired_or_superseded', 'C7 被替代 ⇒ 不生成（retired_or_superseded）');
    eq(ensurePositionSkillDraftsFromLessons(db as never).created, 0, 'C8 扫表 created=0');
    eq(skillCount(db), 0, 'C9 两行都不落技能表');
    const rep = explainPositionSkillDraftability(db as never);
    eq([rep.eligible, rep.reasons.retired_or_superseded], [0, 2], 'C10 分诊 retired_or_superseded=2 / eligible=0');
    db.close();
  }

  // C3 同名冲突 ⇒ duplicate 计数，不抛
  {
    const db = newDb();
    seedPosition(db);
    const text = '同名冲突经验';
    // 先占一个同名技能（另一条经验/手工建的都算，任意状态都算重复）。
    db.prepare(
      `INSERT INTO wa_position_skills (id, position_id, name, description, steps_json, status, source_lesson_id)
       VALUES ('psk_seed', 'pos1', ?, '占位', '["占位"]', 'draft', 'L-OTHER')`,
    ).run(skillDraftNameFromContent(text));
    seedLesson(db, { id: 'L-DUP', status: 'accepted', reusable: 1, promoted_to: 'skills', content: text });

    let threw = false;
    let res: { created: boolean; reason?: string } = { created: true };
    try { res = ensurePositionSkillDraftFromLesson(db as never, 'L-DUP'); } catch { threw = true; }
    eq(threw, false, 'C11 同名冲突不抛（不抛异常）');
    eq(res.created, false, 'C12 同名冲突不生成');
    eq(res.reason, 'duplicate', 'C13 拒因 duplicate（既有字面量）');
    let threw2 = false;
    let batch: { created: number; skipped: number; reasons: typeof ZERO_REASONS } | null = null;
    try { batch = ensurePositionSkillDraftsFromLessons(db as never) as never; } catch { threw2 = true; }
    eq(threw2, false, 'C14 扫表同名冲突也不抛');
    eq(batch?.created, 0, 'C15 扫表 created=0');
    eq(batch?.reasons.duplicate, 1, 'C16 扫表回执 duplicate=1');
    const rep = explainPositionSkillDraftability(db as never);
    eq(rep.reasons.duplicate, 1, 'C17 分诊 duplicate=1');
    eq(rep.eligible, 0, 'C18 同名冲突不计 eligible');
    eq(skillCount(db), 1, 'C19 技能表仍 1 行（不重复落盘）');
    db.close();
  }

  // C4 other：单步超长（> POSITION_SKILL_STEP_MAX=300）⇒ other 计数（如实归「其他」，不抛）
  {
    const db = newDb();
    seedPosition(db);
    seedLesson(db, { id: 'L-LONG', status: 'accepted', reusable: 1, promoted_to: 'skills', content: '长'.repeat(320) });
    const rep = explainPositionSkillDraftability(db as never);
    eq([rep.eligible, rep.reasons.other], [0, 1], 'C20 单步超长 ⇒ other=1 / eligible=0');
    const r = ensurePositionSkillDraftFromLesson(db as never, 'L-LONG');
    eq(r.created, false, 'C21 单步超长不生成');
    eq(r.reason, 'BAD_INPUT', 'C22 拒因沿用 createPositionSkillDraft 的 BAD_INPUT');
    eq(skillCount(db), 0, 'C23 未落盘');
    db.close();
  }
}

// ── D 护：批准后仍注册进 skill-registry ──────────────────────────────────────
function sectionD(): void {
  console.log('\n【D】护：草案批准后仍能注册进 skill-registry（既有语义不动）');
  const db = newDb();
  seedFive(db);
  ensurePositionSkillDraftsFromLessons(db as never);
  const draft = db.prepare('SELECT id, name, status FROM wa_position_skills').get() as { id: string; name: string; status: string };
  eq(draft.status, 'draft', 'D1 生成后是 draft（未注册）');
  eq(listRegistryPositionSkills('pos1').some((s) => s.name === draft.name), false, 'D2 draft 不注册进 skill-registry');

  const dec = decidePositionSkill(db as never, draft.id, 'approved');
  eq(dec.ok, true, 'D3 decidePositionSkill approved 成功');
  const after = db.prepare('SELECT status, approved_at FROM wa_position_skills WHERE id = ?').get(draft.id) as { status?: string; approved_at?: string | null };
  eq(after.status, 'approved', 'D4 状态 draft→approved');
  ok(!!after.approved_at, 'D5 approved_at 有值');

  const reg = listRegistryPositionSkills('pos1');
  const hit = reg.find((s) => s.name === draft.name);
  ok(!!hit, 'D6 批准后注册进 skill-registry（按岗位可见）');
  eq(hit?.category, 'position', 'D7 注册口径 category=position（既有）');
  eq(hit?.content, '上线前先跑一遍回归。', 'D8 注册内容 = 步骤正文（既有）');

  // 审批后：草案行仍在表里（状态 approved），listPositionSkills 能按状态筛出
  eq(listPositionSkills(db as never, 'pos1', 'approved').length, 1, 'D9 listPositionSkills 按 approved 筛出 1 条');
  eq(listPositionSkills(db as never, 'pos1', 'draft').length, 0, 'D10 draft 列表清空');
  unregisterPositionSkill('pos1', draft.name);
  db.close();
}

// ── E 旧库：无 wa_position_skills 表 ──────────────────────────────────────────
function sectionE(): void {
  console.log('\n【E】旧库无 wa_position_skills 表 ⇒ 分诊全 0/空、不抛');
  const db = newDb({ withSkillsTable: false });
  seedPosition(db);
  seedLesson(db, { id: 'L-OK', status: 'accepted', reusable: 1, promoted_to: 'skills', content: '旧库经验' });
  let threw = false;
  let rep: ReturnType<typeof explainPositionSkillDraftability> | null = null;
  try { rep = explainPositionSkillDraftability(db as never); } catch { threw = true; }
  eq(threw, false, 'E1 缺 wa_position_skills 表不抛');
  eq(rep?.readable, false, 'E2 readable=false（读不到 ≠ 0）');
  eq(rep?.total, 0, 'E3 total=0');
  eq(rep?.eligible, 0, 'E4 eligible=0');
  eq(rep?.reasons, ZERO_REASONS, 'E5 reasons 全 0（不编计数）');

  // 连经验表都没有的裸库：同一结论、不抛
  const bare = new DatabaseSync(':memory:');
  let threw2 = false;
  let rep2: ReturnType<typeof explainPositionSkillDraftability> | null = null;
  try { rep2 = explainPositionSkillDraftability(bare as never); } catch { threw2 = true; }
  eq(threw2, false, 'E6 裸库不抛');
  eq(rep2?.readable, false, 'E7 裸库 readable=false');
  eq([rep2?.total, rep2?.eligible], [0, 0], 'E8 裸库 total/eligible 全 0');
  eq(rep2?.reasons, ZERO_REASONS, 'E9 裸库 reasons 全 0');
  bare.close();
  db.close();
}

// ── S 静态接线与形状 ──────────────────────────────────────────────────────────
function sectionS(): void {
  console.log('\n【S】静态接线与形状：两个 IPC 通道 / 判据共用一把尺 / 既有语义不动');

  const core = code(`${A}/src/main/core/position-skills.ts`);
  ok(core.includes('export function skillDraftRejection('), 'S1 core 导出 skillDraftRejection（判据唯一真源）');
  ok(core.includes('export function explainPositionSkillDraftability('), 'S2 core 导出 explainPositionSkillDraftability（只读分诊）');
  const rejectionUses = (core.match(/skillDraftRejection\(/g) ?? []).length;
  ok(rejectionUses >= 3, 'S3 skillDraftRejection 定义 + 写路 + 分诊三处引（一把尺）', `count=${rejectionUses}`);
  // 写路函数体内不得再自带原始 if/else 判据（判据只能来自 skillDraftRejection）
  const wrStart = core.indexOf('export function ensurePositionSkillDraftFromLesson');
  const wrEnd = core.indexOf('export function explainPositionSkillDraftability');
  const wrBody = wrStart >= 0 && wrEnd > wrStart ? core.slice(wrStart, wrEnd) : '';
  ok(wrBody.length > 0 && wrBody.includes('skillDraftRejection(row)'), 'S4 写路调 skillDraftRejection(row)（不写第二把尺）');
  ok(!wrBody.includes("row.promoted_to !== 'skills'") && !wrBody.includes("row.status !== 'accepted'"), 'S5 写路函数体内已无原始 if/else 判据');
  ok(core.includes("export type SkillDraftRejectionReason ="), 'S5b 拒因类型在册');
  ok(
    ['not_accepted', 'not_reusable', 'not_promoted_to_skills', 'retired_or_superseded'].every((s) => core.includes(`'${s}'`)),
    'S6 四个既有拒因字面量原样保留',
  );

  // 分诊函数体内不写库（只 SELECT）
  const exStart = core.indexOf('export function explainPositionSkillDraftability');
  const exEnd = core.indexOf('export function ensurePositionSkillDraftsFromLessons');
  const exBody = exStart >= 0 && exEnd > exStart ? core.slice(exStart, exEnd) : '';
  ok(exBody.length > 0, 'S7 能切出分诊函数体');
  ok(!/\b(INSERT|UPDATE|DELETE|REPLACE)\b/i.test(exBody), 'S8 分诊函数体内无 INSERT/UPDATE/DELETE（只读）');

  // decidePositionSkill 语义不动
  ok(core.includes('registerPositionSkill(skill.positionId'), 'S9 decidePositionSkill 仍注册进 skill-registry');
  ok(core.includes('unregisterPositionSkill(skill.positionId, skill.name)'), 'S10 decidePositionSkill 拒绝仍注销');
  ok(core.includes("if (skill.status !== 'draft') return { ok: false, code: 'BAD_STATE'"), 'S11 只有 draft 才能决定（既有状态机不变）');

  // IPC 两个新通道
  const ipc = code(`${A}/src/main/ipc/positions.ipc.ts`);
  ok(ipc.includes("ipcMain.handle('positions:skillDraftability'"), 'S12 IPC 注册 positions:skillDraftability');
  ok(ipc.includes("ipcMain.handle('positions:ensureSkillDrafts'"), 'S13 IPC 注册 positions:ensureSkillDrafts');
  ok(ipc.includes('return { data: explainPositionSkillDraftability(db) }'), 'S14 skillDraftability 直接返回 core 分诊结果（不重算第二份）');
  ok(ipc.includes('const r = ensurePositionSkillDraftsFromLessons(db);') && ipc.includes('return { data: r };'), 'S15 ensureSkillDrafts 直接返回 core ensure 结果（{created,skipped,reasons}）');
  ok(ipc.includes('explainPositionSkillDraftability,'), 'S16 IPC import 了 explainPositionSkillDraftability');

  // 晋升动作：既有调用保留 + 可读回执
  const plStart = ipc.indexOf("ipcMain.handle('positions:promoteLessons'");
  const plEnd = ipc.indexOf("ipcMain.handle('positions:unpromoteLesson'");
  const plBody = plStart >= 0 && plEnd > plStart ? ipc.slice(plStart, plEnd) : '';
  ok(plBody.includes('ensurePositionSkillDraftsFromLessons(db)'), 'S17 promoteLessons 仍调 ensurePositionSkillDraftsFromLessons（既有调用保留）');
  ok(plBody.includes('skillDrafts'), 'S18 promoteLessons 回包补 skillDrafts 回执字段');
  const singleStart = ipc.indexOf("ipcMain.handle('positions:promoteLesson'");
  const singleEnd = ipc.indexOf("ipcMain.handle('positions:promoteLessons'");
  const singleBody = singleStart >= 0 && singleEnd > singleStart ? ipc.slice(singleStart, singleEnd) : '';
  ok(singleBody.includes('ensurePositionSkillDraftFromLesson(db, id)'), 'S19 promoteLesson 仍调 ensurePositionSkillDraftFromLesson');
  ok(singleBody.includes('skillDraft'), 'S20 promoteLesson 回包补 skillDraft 回执字段');

  // 不新增定时器 / 启动调用保留
  const index = code(`${A}/src/main/index.ts`);
  const bootUses = (index.match(/ensurePositionSkillDraftsFromLessons\(/g) ?? []).length;
  eq(bootUses, 1, 'S21 main/index.ts 既有启动回填调用仍 1 处（未新增定时器）');

  // 形状断言（与 IPC 返回同源：IPC 原样返回这两个对象）
  const db = newDb();
  seedFive(db);
  const rep = explainPositionSkillDraftability(db as never);
  eq(Object.keys(rep), ['readable', 'total', 'eligible', 'reasons'], 'S22 分诊形状键序 = readable/total/eligible/reasons');
  eq(Object.keys(rep.reasons), [...SKILL_DRAFTABILITY_REASON_KEYS], 'S23 reasons 键与 SKILL_DRAFTABILITY_REASON_KEYS 同源同序');
  eq(Object.keys(rep.reasons), [
    'not_accepted', 'not_reusable', 'not_promoted_to_skills', 'retired_or_superseded',
    'already', 'duplicate', 'empty_content', 'other',
  ], 'S24 reasons 八键 = 方案约定八键（与 skillDraftRejection 同源）');
  const ensured = ensurePositionSkillDraftsFromLessons(db as never);
  eq(Object.keys(ensured), ['created', 'skipped', 'reasons'], 'S25 ensure 形状键 = created/skipped/reasons');
  eq(Object.keys(ensured.reasons), Object.keys(rep.reasons), 'S26 ensure.reasons 与分诊 reasons 同形同键');
  db.close();

  // zx_20261218_12 S4 改钉（按更强形状）：S3 那一刻页面未接新通道（旧钉为「!page.includes(...)」）；
  //   S4 起 PositionsPage 已接这两个通道消费（`positions:skillDraftability` 取分诊、`positions:ensureSkillDrafts`
  //   一键生成）。旧断言不删、不放宽——改成与 S4 落地后事实一致的正向更强形状：**两通道都被页面引用**。
  const page = read(`${A}/renderer/src/pages/PositionsPage.tsx`);
  ok(
    page.includes('positions:skillDraftability') && page.includes('positions:ensureSkillDrafts'),
    'S27（S4 改钉）PositionsPage 已接 S3 两通道（positions:skillDraftability / positions:ensureSkillDrafts）',
  );
}

function main(): void {
  sectionA();
  sectionB();
  sectionC();
  sectionD();
  sectionE();
  sectionS();
  console.log('\n=== build pins ===');
  checkBuildPins(ok);
  console.log(`\n[rr_zx_20261218_12_s3] ${pass} passed, ${fail} failed`);
  process.exitCode = fail === 0 ? 0 : 1;
}

main();
