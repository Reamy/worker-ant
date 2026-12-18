/**
 * rr_zx_20261218_12_s4 —— 里程碑 S4「岗位页：技能 0 的解释与一键生成（renderer）」的受控回归。
 *
 * 依据：`plans/improve/zx_20261218_12.md` §7（S4）。守五组事：
 *   A 静态接线：`PositionsPage.tsx` 引 `positions:skillDraftability` 与 `positions:ensureSkillDrafts`；
 *     文案真源 `renderer/src/lib/position-skill-draft-view.ts` 含「可生成」「未采纳」「未晋升」「暂无可生成草案」，
 *     页面只消费该纯函数（`skillDraftView.explainText` / `skillDraftView.buttonLabel`），不手抄第二份；
 *     既有草案列表 / 逐条「沉淀为技能」 / 手写草案表单 / 覆盖率行 全部保留不删；
 *     写失败把 message 原样上屏（`setSkillDraftError((e as Error)?.message || String(e))`）。
 *   B 两侧（纯函数直测，真源直 import）：eligible > 0 ⇒ 按钮可用（disabled:false，文案「生成技能草案」）；
 *     eligible = 0 ⇒ disabled:true 且文案/原因含「暂无可生成草案」与「未采纳 a / 未晋升 c」；
 *     读取中 / 旧库 readable:false ⇒ 不画按钮、不编 0（不出现「可生成 0 条」）。
 *   C 回执：`skillDraftReceiptOf` 文案含 **created 条数**；跳过如实说原因（已有草案 / 同名重复 / …）。
 *   D 同源端到端：内存库（取生产 DDL 真源）→ `explainPositionSkillDraftability` /
 *     `ensurePositionSkillDraftsFromLessons` 的真实输出喂 `skillDraftabilityViewOf` / `skillDraftReceiptOf`：
 *     可生成 > 0 ⇒ 可用；生成后 eligible=0 ⇒ 禁用；草案只落 `draft`（永不自动批准）；再调幂等（created=0）。
 *   E 旧断言改钉：S3 的 `scripts/rr_zx_20261218_12_s3.ts` S27 原钉「页面未接新通道」（S3 那一刻成立）
 *     已按更强形状改钉为「页面已接两通道」；旧断言未删、未放宽。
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
  ensurePositionSkillDraftsFromLessons,
  explainPositionSkillDraftability,
} from '../apps/worker-ant-desktop/src/main/core/position-skills.js';
import {
  SKILL_DRAFT_BUTTON_LABEL,
  SKILL_DRAFT_EXPLAIN_PREFIX,
  SKILL_DRAFT_NONE_PREFIX,
  skillDraftabilityViewOf,
  skillDraftReasonBreakdown,
  skillDraftReceiptOf,
  type SkillDraftabilityReasonsLike,
  type SkillDraftabilityReportLike,
} from '../apps/worker-ant-desktop/renderer/src/lib/position-skill-draft-view.js';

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
/** 去注释（保留行数）——静态断言只看真代码，不看注释里的字样。 */
const code = (rel: string): string => stripKeepingLines(read(rel)).join('\n');

const ZERO: SkillDraftabilityReasonsLike = {
  not_accepted: 0, not_reusable: 0, not_promoted_to_skills: 0, retired_or_superseded: 0,
  already: 0, duplicate: 0, empty_content: 0, other: 0,
};

/* ── A 静态接线（页面 + 文案真源）────────────────────────────────────────── */
function sectionA(): void {
  console.log('\n=== A 静态接线 ===');
  const page = code(`${A}/renderer/src/pages/PositionsPage.tsx`);
  const view = code(`${A}/renderer/src/lib/position-skill-draft-view.ts`);

  // ① 页面引用 S3 两个通道
  ok(page.includes("'positions:skillDraftability'"), 'A1 PositionsPage 引用 positions:skillDraftability');
  ok(page.includes("'positions:ensureSkillDrafts'"), 'A2 PositionsPage 引用 positions:ensureSkillDrafts');
  ok(page.includes("invoke<SkillDraftabilityReportLike>('positions:skillDraftability')"), 'A3 分诊走 invoke 取 data（不绕 IPC 层）');
  ok(page.includes("invoke<SkillDraftEnsureResultLike>('positions:ensureSkillDrafts')"), 'A4 一键生成走 invoke 取 data');

  // ② 页面消费文案真源（不手抄第二份）
  ok(page.includes("from '../lib/position-skill-draft-view'"), 'A5 页面 import 文案真源 position-skill-draft-view');
  ok(page.includes('skillDraftabilityViewOf('), 'A6 页面调 skillDraftabilityViewOf（两侧判据同源）');
  ok(page.includes('skillDraftReceiptOf('), 'A7 页面调 skillDraftReceiptOf（回执同源）');
  ok(page.includes('{skillDraftView.explainText}'), 'A8 页面渲染解释句 skillDraftView.explainText');
  ok(page.includes('skillDraftView.buttonLabel'), 'A9 页面渲染按钮文案 skillDraftView.buttonLabel');
  ok(page.includes('disabled={skillDraftView.disabled}'), 'A10 按钮 disabled 绑同一份判据');
  ok(page.includes('onClick={() => void ensureSkillDrafts()}'), 'A11 点击调 ensureSkillDrafts');
  ok(page.includes('setSkillDraftError((e as Error)?.message || String(e))'), 'A12 失败 message 原样上屏（不静默吞）');
  ok(page.includes('void loadSkillDraftability();'), 'A13 覆盖刷新时同刷资格分诊（挂载取一次）');

  // ③ 四文案在真源（页面只消费；真源是唯一一处）
  ok(view.includes(`'${SKILL_DRAFT_EXPLAIN_PREFIX}'`), 'A14 文案真源含「可生成」');
  ok(view.includes('未采纳 '), 'A15 文案真源含「未采纳」');
  ok(view.includes('未晋升 '), 'A16 文案真源含「未晋升」');
  ok(view.includes(`'${SKILL_DRAFT_NONE_PREFIX}'`), 'A17 文案真源含「暂无可生成草案」');
  ok(view.includes(`'${SKILL_DRAFT_BUTTON_LABEL}'`), 'A18 文案真源含「生成技能草案」按钮文案');
  ok(
    SKILL_DRAFT_EXPLAIN_PREFIX === '可生成' && SKILL_DRAFT_NONE_PREFIX === '暂无可生成草案' && SKILL_DRAFT_BUTTON_LABEL === '生成技能草案',
    'A19 三个常量字面量与方案 §7 约定一致',
  );
  ok(view.length > 0 && !/^import\s/m.test(view), 'A20 文案真源是零 import 的纯模块（rr 可直引）');

  // ④ 既有区块保留不删（本里程碑只补一行，不重做）
  ok(page.includes('技能 草案 '), 'A21 既有覆盖率行「技能 草案 X · 已批 Y」保留');
  ok(page.includes('skills.map((s) => ('), 'A22 既有草案列表保留');
  ok(page.includes("POSITION_SKILL_STATUS_LABEL[s.status]"), 'A23 草案状态徽标保留');
  ok(page.includes('decideSkill(s.id, \'approved\')') && page.includes('decideSkill(s.id, \'rejected\')'), 'A24 草案批准/拒绝入口保留');
  ok(page.includes('沉淀为技能草案'), 'A25 手写草案表单按钮「沉淀为技能草案」保留');
  ok(page.includes('addLessonAsSkill(l)') && page.includes('沉淀为技能<'), 'A26 逐条「沉淀为技能」保留');
  ok(page.includes('skillForm.steps') && page.includes('createSkill()'), 'A27 手写草案表单（skillForm + createSkill）保留');
  ok(!page.includes('<style'), 'A28 不新增全局/内联样式（无 <style>）');
  ok(page.includes('rounded-control'), 'A29 按钮沿用既有 rounded-control 样式（不新造视觉语言）');
}

/* ── B 两侧（纯函数直测：可生成 > 0 ⇒ 可用；= 0 ⇒ disabled + 原因）────────── */
function sectionB(): void {
  console.log('\n=== B 两侧 ===');
  const reportPos: SkillDraftabilityReportLike = {
    readable: true,
    total: 244,
    eligible: 3,
    reasons: { ...ZERO, not_accepted: 15, not_promoted_to_skills: 222, not_reusable: 4, retired_or_superseded: 2, already: 1 },
  };
  const pos = skillDraftabilityViewOf(reportPos);
  ok(pos.ready === true, 'B1 可读报告 ⇒ ready');
  ok(pos.disabled === false, 'B2 eligible > 0 ⇒ 按钮可用（disabled:false）');
  eq(pos.buttonLabel, '生成技能草案', 'B3 eligible > 0 ⇒ 按钮文案「生成技能草案」');
  ok(pos.disabledReason === '', 'B4 可点时无禁用原因');
  ok(pos.explainText.includes('可生成 3 条'), 'B5 解释句含「可生成 3 条」', pos.explainText);
  ok(pos.explainText.includes('未采纳 15'), 'B6 解释句含「未采纳 15」');
  ok(pos.explainText.includes('未晋升 222'), 'B7 解释句含「未晋升 222」');
  ok(pos.explainText.includes('未标可复用 4'), 'B8 解释句含「未标可复用 4」');
  ok(pos.explainText.includes('已退役或被替代 2') && pos.explainText.includes('已有草案 1'), 'B9 非零拒因追加（退役 / 已有草案）');

  const reportZero: SkillDraftabilityReportLike = {
    readable: true,
    total: 237,
    eligible: 0,
    reasons: { ...ZERO, not_accepted: 15, not_promoted_to_skills: 222 },
  };
  const none = skillDraftabilityViewOf(reportZero);
  ok(none.disabled === true, 'B10 eligible = 0 ⇒ 按钮 disabled');
  ok(none.buttonLabel.includes('暂无可生成草案'), 'B11 eligible = 0 ⇒ 文案含「暂无可生成草案」', none.buttonLabel);
  ok(none.buttonLabel.includes('未采纳 15') && none.buttonLabel.includes('未晋升 222'), 'B12 eligible = 0 ⇒ 文案含原因「未采纳 15 / 未晋升 222」');
  ok(none.disabledReason === none.buttonLabel && none.disabledReason.length > 0, 'B13 禁用时必有原因（不留空按钮）');
  ok(none.explainText.includes('可生成 0 条'), 'B14 解释句如实「可生成 0 条」');
  ok(!none.explainText.includes('已退役'), 'B15 零值拒因不写（已退役 0 不出现）');
  ok(!none.explainText.includes('已有草案'), 'B16 零值拒因不写（已有草案 0 不出现）');

  const loading = skillDraftabilityViewOf(null);
  ok(loading.ready === false && loading.disabled === true, 'B17 尚未读到 ⇒ 不画按钮（ready:false / disabled:true）');
  ok(loading.explainText.includes('读取中') && !loading.explainText.includes('可生成 0'), 'B18 读取中不编 0 条');

  const unreadable = skillDraftabilityViewOf({ readable: false, total: 0, eligible: 0, reasons: ZERO });
  ok(unreadable.ready === false && unreadable.disabled === true, 'B19 旧库 readable:false ⇒ 不画按钮');
  ok(unreadable.explainText.includes('读不到') && !unreadable.explainText.includes('可生成 0'), 'B20 读不到不冒充「0 条」');

  const busy = skillDraftabilityViewOf(reportPos, { busy: true });
  ok(busy.disabled === true && busy.disabledReason === '生成中…', 'B21 busy ⇒ 按钮禁用且原因是生成中');
  ok(skillDraftabilityViewOf(reportPos, { busy: false }).disabled === false, 'B22 busy:false 两侧仍可用');

  const bd = skillDraftReasonBreakdown({ ...ZERO, not_accepted: 2 });
  eq(bd, '未采纳 2 / 未晋升 0 / 未标可复用 0', 'B23 拒因明细恒列三项主因（未采纳 / 未晋升 / 未标可复用）');
}

/* ── C 回执：含 created 条数；跳过如实说 ─────────────────────────────────── */
function sectionC(): void {
  console.log('\n=== C 回执 ===');
  const r1 = skillDraftReceiptOf({ created: 3, skipped: 0, reasons: { ...ZERO, already: 3 } });
  ok(r1.includes('已生成 3 条草案'), 'C1 回执含生成条数「已生成 3 条草案」', r1);
  ok(r1.includes('待审'), 'C2 回执说明「待审」（草案永不自动批准）');
  const r2 = skillDraftReceiptOf({ created: 2, skipped: 5, reasons: { ...ZERO, already: 7, duplicate: 1 } });
  ok(r2.includes('已生成 2 条草案'), 'C3 created=2 时回执是 2 条（不拿 skipped 充数）', r2);
  ok(r2.includes('跳过 5 条') && r2.includes('已有草案 7') && r2.includes('同名重复 1'), 'C4 跳过如实说明原因');
  const r3 = skillDraftReceiptOf({ created: 0, skipped: 0, reasons: ZERO });
  ok(r3.includes('已生成 0 条草案') && r3.includes('没有可生成的经验'), 'C5 空扫如实回执（0 条 + 原因）', r3);
  const r4 = skillDraftReceiptOf({ created: 0, skipped: 3, reasons: { ...ZERO, already: 3 } });
  ok(r4.includes('已生成 0 条草案') && r4.includes('跳过 3 条') && r4.includes('已有草案 3'), 'C6 幂等再调：0 条 + 跳过 3（已有草案 3）', r4);
  const r5 = skillDraftReceiptOf({ created: 1, skipped: 9, reasons: { ...ZERO, already: 9 } });
  ok(r5.includes('已生成 1 条草案') && r5.includes('跳过 9 条'), 'C7 created 与 skipped 各说各的数（不混算）');
}

/* ── D 同源端到端：core 真输出 → 页面视图纯函数 ─────────────────────────── */
function newDb(): DatabaseSync {
  const db = new DatabaseSync(':memory:');
  db.exec(POSITIONS_DDL);
  db.exec(POSITION_SKILLS_DDL);
  return db;
}

interface LessonSeed {
  id: string;
  status?: string;
  reusable?: number;
  promoted_to?: string | null;
  retired_at?: string | null;
  superseded_by?: string | null;
  content?: string;
}

function seedFive(db: DatabaseSync): void {
  db.prepare('INSERT INTO wa_positions (id, name, category) VALUES (?, ?, ?)').run('pos1', '财务岗', 'custom');
  const five: LessonSeed[] = [
    { id: 'L-NA', status: 'pending', reusable: 1, promoted_to: null },
    { id: 'L-NR', status: 'accepted', reusable: 0, promoted_to: 'skills' },
    { id: 'L-NP', status: 'accepted', reusable: 1, promoted_to: 'rules' },
    { id: 'L-RET', status: 'accepted', reusable: 1, promoted_to: 'skills', retired_at: '2026-12-01 00:00:00' },
    { id: 'L-OK', status: 'accepted', reusable: 1, promoted_to: 'skills', content: '上线前先跑一遍回归。' },
  ];
  for (const l of five) {
    db.prepare(
      `INSERT INTO wa_position_lessons
         (id, position_id, task_id, project_id, content, status, reusable, promoted_to, retired_at, superseded_by)
       VALUES (?, 'pos1', ?, 'p1', ?, ?, ?, ?, ?, ?)`,
    ).run(
      l.id, `t-${l.id}`, l.content ?? `做法-${l.id}`, l.status ?? 'accepted',
      l.reusable ?? 1, l.promoted_to === undefined ? null : l.promoted_to,
      l.retired_at ?? null, l.superseded_by ?? null,
    );
  }
}

function sectionD(): void {
  console.log('\n=== D 同源端到端（core 真输出 → 视图纯函数）===');
  const db = newDb();
  seedFive(db);

  const rep0 = explainPositionSkillDraftability(db as never);
  eq(rep0.eligible, 1, 'D1 分诊：eligible=1（5 条标本里 1 条满足）');
  const v0 = skillDraftabilityViewOf(rep0);
  ok(v0.ready === true && v0.disabled === false, 'D2 可生成 > 0 ⇒ 按钮可用');
  eq(v0.buttonLabel, '生成技能草案', 'D3 可生成时按钮文案 = 生成技能草案');
  ok(v0.explainText.includes('可生成 1 条') && v0.explainText.includes('未采纳 1') && v0.explainText.includes('未晋升 1'), 'D4 解释句与分诊同源数字', v0.explainText);

  const ensured = ensurePositionSkillDraftsFromLessons(db as never);
  eq({ created: ensured.created, skipped: ensured.skipped }, { created: 1, skipped: 0 }, 'D5 一键生成：created=1 / skipped=0');
  const receipt = skillDraftReceiptOf(ensured);
  ok(receipt.includes('已生成 1 条草案'), 'D6 回执含真实生成条数', receipt);

  // 草案只写 draft（永不自动批准）
  const status = (db.prepare('SELECT status FROM wa_position_skills').all() as Array<{ status?: string }>).map((x) => x.status);
  eq(status, ['draft'], 'D7 一键生成只落 draft（永不自动批准）');

  const rep1 = explainPositionSkillDraftability(db as never);
  eq(rep1.eligible, 0, 'D8 生成后 eligible=0（同一判据）');
  const v1 = skillDraftabilityViewOf(rep1);
  ok(v1.disabled === true, 'D9 生成后按钮 disabled');
  ok(v1.buttonLabel.includes('暂无可生成草案') && v1.buttonLabel.includes('未采纳 1') && v1.buttonLabel.includes('未晋升 1'), 'D10 生成后按钮文案 = 暂无可生成草案（原因：未采纳 1 / 未晋升 1 / …）', v1.buttonLabel);

  const again = ensurePositionSkillDraftsFromLessons(db as never);
  eq({ created: again.created, skipped: again.skipped }, { created: 0, skipped: 1 }, 'D11 幂等再调：created=0 / skipped=1');
  const receipt2 = skillDraftReceiptOf(again);
  ok(receipt2.includes('已生成 0 条草案') && receipt2.includes('跳过 1 条') && receipt2.includes('已有草案 1'), 'D12 幂等回执如实（0 条 + 已有草案 1）', receipt2);
  db.close();
}

/* ── E 旧断言改钉（S3 的 S27 按更强形状改钉）────────────────────────────── */
function sectionE(): void {
  console.log('\n=== E 旧断言改钉 ===');
  const s3 = read('scripts/rr_zx_20261218_12_s3.ts');
  ok(s3.includes('S27（S4 改钉）'), 'E1 S3 的 S27 已按 S4 落地后的更强形状改钉（旧断言未删）');
  ok(!s3.includes("!page.includes('positions:skillDraftability')"), 'E2 旧的「页面未接新通道」反向钉已改（不留与事实相反的断言）');
  ok(s3.includes("page.includes('positions:skillDraftability')") && s3.includes("page.includes('positions:ensureSkillDrafts')"), 'E3 改钉后的正向更强形状在册（两通道均被页面引用）');
}

function main(): void {
  sectionA();
  sectionB();
  sectionC();
  sectionD();
  sectionE();
  console.log('\n=== build pins ===');
  checkBuildPins(ok);
  console.log(`\n[rr_zx_20261218_12_s4] ${pass} passed, ${fail} failed`);
  process.exitCode = fail === 0 ? 0 : 1;
}

main();
