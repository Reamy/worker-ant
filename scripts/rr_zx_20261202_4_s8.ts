/**
 * rr_zx_20261202_4_s8 —— 里程碑 S8「RSI 算账 + 知识体闸门 + 收口」的受控回归。
 *
 * 触发来源：`plans/improve/zx_20261202_1.md` §4.5（RSI 算账闭环）/ §4.6（只建知识体，不训练）/
 *   §5 S8 段（交付·验收·不做）。细化规划见 `plans/improve/zx_20261202_1/S8_细化规划.md`。
 *
 * 纪律：
 *   · **能 import 真值就不猜文本**：五字段、闸门、知识体审计、抽样规则、训练闸门都直接 import；
 *   · 只有"住在源码里的接线事实"才按文本断言，且逐处打印 `file:line`；
 *   · 内存库（`node:sqlite`）直跑真实现，**绝不触碰开发库**；
 *   · 断言文案不含失败字形（`pnpm rr:all` 汇总器按字形计数）。
 *
 * 诚实口径：本套件证明「账本字段齐、闸门会拒、知识体可查、抽样规则确定性、训练闸门边界」，
 *   **不证明**真库三件在当前项目上各有 ≥1（那要读用户真实库，由 S8 收口时单独核验并写进回填）。
 */
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { checkBuildPins } from './lib/rr-pins.js';
import {
  IMPROVEMENT_LEDGER_FIELDS,
  IMPROVEMENT_FIELD_LABEL,
  ADOPTION_MIN_OBSERVATION_DAYS,
  ADOPTION_REQUIREMENT_TEXT,
  ACCOUNT_BLOCK_HEADING,
  formatAccountBlock,
  parseAccountBlock,
  validateImprovementAccount,
  judgeAdoption,
  type ImprovementAccount,
} from '../apps/worker-ant-desktop/src/main/core/improvement-ledger.js';
import {
  KNOWLEDGE_BODY_PIECES,
  EVAL_SAMPLE_RULE,
  EVAL_SET_TARGET,
  DISTILL_REUSE_TARGET,
  auditKnowledgeBody,
  sampleEvaluationSet,
  judgeTrainingGate,
} from '../apps/worker-ant-desktop/src/main/core/project-knowledge-gate.js';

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

const root = path.join(__dirname, '..');
const CORE = 'apps/worker-ant-desktop/src/main/core';

/** 是否为"整行注释"（排除注释里的字样干扰源码断言）。 */
function isCommentOnlyLine(line: string): boolean {
  const t = line.trimStart();
  return t.startsWith('//') || t.startsWith('*') || t.startsWith('/*');
}

/** 一份"四件齐"的完整账（K3 的正例基线）。 */
const FULL_ACCOUNT: ImprovementAccount = {
  expected_gain: '同类任务平均耗时从 12s 降到 8s（同题 5 次）',
  impact_surface: 'core/improvement-cards.ts 与 improvement-ledger.ts（界面不涉及）',
  shadow_verify: '先在 rr 子集 20261202_4_s8 跑通，再给人工复核',
  before_after: '返工率 3/10 → 1/10',
  rollback_point: 'git revert <sha>（该改进只有一次提交）',
  evidence: 'scripts/rr_zx_20261202_4_s8.ts:120 的断言输出',
  observation_days: ADOPTION_MIN_OBSERVATION_DAYS,
};

// ── K1 五字段唯一真源 ────────────────────────────────────────────────
function groupK1(): void {
  console.log('\n=== K1 改进账五字段：唯一真源且与方案逐字一致 ===');
  eq(IMPROVEMENT_LEDGER_FIELDS.length, 5, 'K1-1 五字段条数为 5');
  eq([...IMPROVEMENT_LEDGER_FIELDS], [
    'expected_gain', 'impact_surface', 'shadow_verify', 'before_after', 'rollback_point',
  ], 'K1-2 字段键与方案 §4.5 表头顺序一致');
  eq(IMPROVEMENT_LEDGER_FIELDS.map((f) => IMPROVEMENT_FIELD_LABEL[f]), [
    '预期收益', '影响面', '影子验证', '前后指标', '回滚点',
  ], 'K1-3 中文标签逐字一致');
  eq(ADOPTION_MIN_OBSERVATION_DAYS, 7, 'K1-4 观察窗下界 = 7 天（方案 §4.5）');

  // 全 core 目录里「五字段常量」定义恰 1 处（不许第二份清单）
  const dir = path.join(root, CORE);
  const defs: string[] = [];
  for (const name of fs.readdirSync(dir)) {
    if (!/\.ts$/.test(name)) continue;
    const f = path.join(dir, name);
    const src = fs.readFileSync(f, 'utf-8');
    src.split('\n').forEach((line, i) => {
      if (/export\s+const\s+IMPROVEMENT_LEDGER_FIELDS\s*=/.test(line) && !isCommentOnlyLine(line)) {
        defs.push(`${CORE}/${name}:${i + 1}`);
      }
    });
  }
  eq(defs.length, 1, 'K1-5 五字段常量定义恰 1 处（唯一真源）', defs.join(' '));

  // 改进卡模块不得自己再抄一份中文标签清单（只认"代码里的字面量"，注释里的自然语言提及不算）
  const cardsSrc = fs.readFileSync(path.join(root, CORE, 'improvement-cards.ts'), 'utf-8');
  const labelCopies = cardsSrc.split('\n')
    .filter((l) => !isCommentOnlyLine(l))
    .filter((l) => /['"`]预期收益['"`]|['"`]影响面['"`]|['"`]前后指标['"`]|['"`]回滚点['"`]/.test(l))
    .length;
  eq(labelCopies, 0, 'K1-6 improvement-cards.ts 代码中无中文标签字面量（只引用真源）', `${labelCopies} 行`);
}

// ── K2 账本往返 ──────────────────────────────────────────────────────
function groupK2(): void {
  console.log('\n=== K2 账本块 ⇄ 对象往返（写进任务描述，再读回）===');
  const block = formatAccountBlock(FULL_ACCOUNT);
  ok(block.includes(ACCOUNT_BLOCK_HEADING), 'K2-1 账本块带唯一标题');
  const back = parseAccountBlock(block);
  eq(back.expected_gain, FULL_ACCOUNT.expected_gain, 'K2-2 预期收益往返一致');
  eq(back.impact_surface, FULL_ACCOUNT.impact_surface, 'K2-3 影响面往返一致');
  eq(back.shadow_verify, FULL_ACCOUNT.shadow_verify, 'K2-4 影子验证往返一致');
  eq(back.before_after, FULL_ACCOUNT.before_after, 'K2-5 前后指标往返一致');
  eq(back.rollback_point, FULL_ACCOUNT.rollback_point, 'K2-6 回滚点往返一致');
  eq(back.evidence, FULL_ACCOUNT.evidence, 'K2-7 证据往返一致');
  eq(back.observation_days, FULL_ACCOUNT.observation_days, 'K2-8 观察窗往返一致');

  // 空账：占位符不得被读成"已填"
  const empty = formatAccountBlock({});
  ok(empty.includes('（待补）'), 'K2-9 空字段渲染为占位而非留空');
  const backEmpty = parseAccountBlock(empty);
  const filledAny = IMPROVEMENT_LEDGER_FIELDS.filter((f) => String(backEmpty[f] ?? '').trim().length > 0);
  eq(filledAny, [], 'K2-10 占位符读回为空（不冒充已填）');
  eq(backEmpty.evidence, '', 'K2-11 证据占位读回为空');
  eq(backEmpty.observation_days, undefined, 'K2-12 观察窗占位读回为 undefined');
}

// ── K3 采纳闸门（缺件逐例）─────────────────────────────────────────
function groupK3(): void {
  console.log('\n=== K3 采纳闸门：四件齐 + 观察窗 ≥7 天才放行 ===');
  const good = judgeAdoption(FULL_ACCOUNT);
  eq(good.allowed, true, 'K3-1 四件齐 + 7 天 ⇒ 允许采纳');
  eq(good.reasons, [], 'K3-2 正例无任何拒绝原因');

  const noBefore = judgeAdoption({ ...FULL_ACCOUNT, before_after: '' });
  ok(!noBefore.allowed && noBefore.reasons.includes('missing_before_after'),
    'K3-3 缺前后指标 ⇒ 拒（missing_before_after）', noBefore.text);

  const noRollback = judgeAdoption({ ...FULL_ACCOUNT, rollback_point: '  ' });
  ok(!noRollback.allowed && noRollback.reasons.includes('missing_rollback_point'),
    'K3-4 缺回滚点 ⇒ 拒（missing_rollback_point）', noRollback.text);

  const noEvidence = judgeAdoption({ ...FULL_ACCOUNT, evidence: '' });
  ok(!noEvidence.allowed && noEvidence.reasons.includes('missing_evidence'),
    'K3-5 缺证据 ⇒ 拒（missing_evidence）', noEvidence.text);

  const shortWindow = judgeAdoption({ ...FULL_ACCOUNT, observation_days: 6 });
  ok(!shortWindow.allowed && shortWindow.reasons.includes('observation_too_short'),
    'K3-6 观察窗 6 天 ⇒ 拒（observation_too_short）', shortWindow.text);

  const noWindow = judgeAdoption({ ...FULL_ACCOUNT, observation_days: undefined });
  ok(!noWindow.allowed && noWindow.reasons.includes('observation_too_short'),
    'K3-7 未填观察窗同样拒（没说看多久 ≠ 看够了）', noWindow.text);

  const empty = judgeAdoption({});
  eq(empty.reasons, [
    'account_incomplete', 'missing_before_after', 'missing_rollback_point', 'missing_evidence', 'observation_too_short',
  ], 'K3-8 空账 ⇒ 五个原因全报（缺哪项报哪项）');

  const v = validateImprovementAccount(FULL_ACCOUNT);
  ok(v.ok && v.filled.length === 5 && v.missing.length === 0, 'K3-9 校验器五字段齐备判定一致');
  eq(validateImprovementAccount({ expected_gain: 'x' }).missing.length, 4, 'K3-10 只填一项 ⇒ 缺 4 项');
}

// ── K4 立项任务带账本与四件（源码接线）──────────────────────────────
function groupK4(): void {
  console.log('\n=== K4 立项链路：任务描述带账本块、验收带四件 ===');
  const src = fs.readFileSync(path.join(root, CORE, 'improvement-cards.ts'), 'utf-8');
  ok(/formatAccountBlock\(card\.account\s*\?\?\s*\{\}\)/.test(src),
    'K4-1 立项描述调用 formatAccountBlock（账本随任务落盘）');
  ok(src.includes('ADOPTION_REQUIREMENT_TEXT'), 'K4-2 验收标准引用采纳四件真源');
  ok(/account\?:\s*ImprovementAccount/.test(src), 'K4-3 卡片接口带可选 account（来源可带预期收益/影响面）');
  ok(src.includes("from './improvement-ledger.js'"), 'K4-4 从账本模块引用（不另写一份）');
}

// ── K5 知识体三件审计（内存库）─────────────────────────────────────
function groupK5(): void {
  console.log('\n=== K5 知识体三件：可查、缺件如实标注、不补 0 ===');
  eq([...KNOWLEDGE_BODY_PIECES], ['profile', 'distilled_card', 'watermark'], 'K5-1 三件齐备（画像/蒸馏卡/水印）');

  const db = new DatabaseSync(':memory:');
  db.exec(`
    CREATE TABLE wa_project_profiles (project_id TEXT PRIMARY KEY, version INTEGER, source_hash TEXT, profile_json TEXT, generated_at TEXT);
    CREATE TABLE wa_knowledge_cards (id TEXT PRIMARY KEY, project_id TEXT, kind TEXT, text TEXT, source TEXT, confidence REAL, tokens INTEGER, status TEXT, updated_at TEXT);
    CREATE TABLE wa_knowledge_watermarks (project_id TEXT PRIMARY KEY, last_event_id INTEGER, last_run_at TEXT, last_event_at TEXT);
  `);
  const pid = 'p-1';
  db.prepare('INSERT INTO wa_project_profiles VALUES (?,?,?,?,?)').run(pid, 1, 'h', '{}', '2026-12-01T00:00:00Z');
  db.prepare('INSERT INTO wa_knowledge_cards VALUES (?,?,?,?,?,?,?,?,?)')
    .run('c1', pid, 'pitfall', '坑：X', 'acceptance_check', 0.9, 10, 'active', '2026-12-01T01:00:00Z');
  db.prepare('INSERT INTO wa_knowledge_watermarks VALUES (?,?,?,?)').run(pid, 42, '2026-12-01T02:00:00Z', '2026-12-01T01:59:00Z');

  const audit = auditKnowledgeBody(db, pid);
  eq(audit.missing, [], 'K5-2 三件各有 1 行 ⇒ missing 为空');
  eq(audit.allPresent, true, 'K5-3 三件齐 ⇒ allPresent');
  eq(audit.pieces.map((p) => p.count), [1, 1, 1], 'K5-4 逐件计数各 1');
  eq(audit.pieces.map((p) => p.available), [true, true, true], 'K5-5 逐件可读');
  eq(audit.pieces[0]?.latestAt, '2026-12-01T00:00:00Z', 'K5-6 画像最近时刻取 generated_at');

  // 别的项目：计数 0（**存量 0 是事实，不是读不到**）
  const other = auditKnowledgeBody(db, 'p-none');
  ok(other.pieces.every((p) => p.available), 'K5-7 无可读问题的项目：三件仍 available');
  eq(other.pieces.map((p) => p.count), [0, 0, 0], 'K5-8 无数据 ⇒ 计数 0（不冒充有）');
  eq(other.allPresent, false, 'K5-9 无数据 ⇒ allPresent=false');

  // 缺表：如实 available:false + 原因，而不是补 0
  db.exec('DROP TABLE wa_knowledge_watermarks');
  const dropped = auditKnowledgeBody(db, pid);
  const wm = dropped.pieces.find((p) => p.key === 'watermark');
  eq(wm?.available, false, 'K5-10 缺表 ⇒ available=false（读不到 ≠ 0）');
  ok(String(wm?.reason ?? '').includes('缺表'), 'K5-11 缺表给出可读原因', String(wm?.reason ?? ''));
  eq(dropped.missing, ['watermark'], 'K5-12 missing 精确指出水印一件');
  eq(dropped.allPresent, false, 'K5-13 缺一件 ⇒ allPresent=false');
  db.close();
}

// ── K6 评测集抽样规则 ───────────────────────────────────────────────
function groupK6(): void {
  console.log('\n=== K6 评测集抽样：规则确定、人工确认、按窗口与条数封顶 ===');
  eq(EVAL_SAMPLE_RULE.perProject, 20, 'K6-1 每项目 20 条（方案 §4.6）');
  eq(EVAL_SAMPLE_RULE.evidenceAnchor, 'task', 'K6-2 证据锚点 = 任务');

  const db = new DatabaseSync(':memory:');
  db.exec('CREATE TABLE wa_tasks (id TEXT PRIMARY KEY, project_id TEXT, title TEXT, status TEXT, updated_at TEXT)');
  const now = new Date('2026-12-02T00:00:00.000Z');
  const ins = db.prepare('INSERT INTO wa_tasks VALUES (?,?,?,?,?)');
  ins.run('t1', 'p-1', '修复登录', 'completed', '2026-12-01T10:00:00Z');
  ins.run('t2', 'p-1', '优化查询', 'completed', '2026-12-01T09:00:00Z');
  ins.run('t3', 'p-1', '写文档', 'completed', '2026-11-30T09:00:00Z');
  ins.run('t4', 'p-1', '还没做完', 'running', '2026-12-01T11:00:00Z');
  ins.run('t5', 'p-1', '很久以前', 'completed', '2026-01-01T00:00:00Z');
  ins.run('t6', 'p-2', '别的项目', 'completed', '2026-12-01T12:00:00Z');

  const all = sampleEvaluationSet(db, 'p-1', { ...EVAL_SAMPLE_RULE, perProject: 20 }, now);
  eq(all.map((s) => s.taskId), ['t1', 't2', 't3'], 'K6-3 只收本项目 + 已完成 + 窗口内，按 updated_at 倒序');
  eq(all.every((s) => s.status === 'pending_human'), true, 'K6-4 规则只产 pending_human（不冒充已确认）');
  eq(all.every((s) => s.evidenceHint === `task:${s.taskId}`), true, 'K6-5 每条带证据指位 task:<id>');
  ok(all[0]?.question.includes('修复登录'), 'K6-6 问句由任务标题派生', all[0]?.question ?? '');

  const capped = sampleEvaluationSet(db, 'p-1', { ...EVAL_SAMPLE_RULE, perProject: 2 }, now);
  eq(capped.length, 2, 'K6-7 每项目条数封顶生效');

  const narrow = sampleEvaluationSet(db, 'p-1', { ...EVAL_SAMPLE_RULE, windowDays: 30 }, now);
  ok(narrow.length === 3, 'K6-8 30 天窗口内仍有 3 条（1 月那条被排除）', `${narrow.length} 条`);
  const tiny = sampleEvaluationSet(db, 'p-1', { ...EVAL_SAMPLE_RULE, windowDays: 1 }, now);
  eq(tiny.map((s) => s.taskId), ['t1', 't2'], 'K6-9 1 天窗口只收 24h 内的 2 条（t3 在 39h 前被排除）');
  db.close();
}

// ── K7 训练闸门边界 ─────────────────────────────────────────────────
function groupK7(): void {
  console.log('\n=== K7 训练闸门：≥200 评测 且 ≥30 复用才放行 ===');
  eq(EVAL_SET_TARGET, 200, 'K7-1 评测集阈值 200');
  eq(DISTILL_REUSE_TARGET, 30, 'K7-2 蒸馏卡复用阈值 30');

  const lowEval = judgeTrainingGate({ evalSize: 199, distilledReuse: 30 });
  ok(!lowEval.allowed && lowEval.reasons.includes('eval_set_too_small'),
    'K7-3 评测 199 ⇒ 拒（差 1 条也不放行）', lowEval.text);

  const lowReuse = judgeTrainingGate({ evalSize: 200, distilledReuse: 29 });
  ok(!lowReuse.allowed && lowReuse.reasons.includes('distilled_reuse_too_low'),
    'K7-4 复用 29 ⇒ 拒（差 1 次也不放行）', lowReuse.text);

  const passGate = judgeTrainingGate({ evalSize: 200, distilledReuse: 30 });
  eq(passGate.allowed, true, 'K7-5 200 / 30 ⇒ 允许进入讨论');
  ok(passGate.text.includes('由人拍板'), 'K7-6 通过也只说「可讨论」，不说「批准训练」', passGate.text);

  const zero = judgeTrainingGate({});
  eq(zero.reasons, ['eval_set_too_small', 'distilled_reuse_too_low'], 'K7-7 全零 ⇒ 两个原因都报');
  eq(zero.actual, { evalSize: 0, distilledReuse: 0 }, 'K7-8 非数/负数归 0（不 NaN）');
}

// ── K8 本轮不训练（源码级）────────────────────────────────────────
function groupK8(): void {
  console.log('\n=== K8 边界：只建闸门，不训练/不蒸馏权重 ===');
  const files = ['improvement-ledger.ts', 'project-knowledge-gate.ts', 'improvement-cards.ts'];
  let netHits = 0;
  for (const f of files) {
    const src = fs.readFileSync(path.join(root, CORE, f), 'utf-8');
    netHits += (src.match(/\bfetch\s*\(|https?:\/\//g) ?? []).length;
  }
  eq(netHits, 0, 'K8-1 三个新/改模块零网络（不拉外部语料）');

  const gateSrc = fs.readFileSync(path.join(root, CORE, 'project-knowledge-gate.ts'), 'utf-8');
  const trainCalls = gateSrc.split('\n')
    .filter((l) => !isCommentOnlyLine(l))
    .filter((l) => /\b(train|finetune|fine_tune|distillWeights)\s*\(/.test(l));
  eq(trainCalls.length, 0, 'K8-2 闸门模块无训练/微调调用（本轮不训练）');

  // 知识体审计只读：无 INSERT/UPDATE/DELETE
  const writes = gateSrc.split('\n')
    .filter((l) => !isCommentOnlyLine(l))
    .filter((l) => /\b(INSERT\s+INTO|UPDATE\s+\w+\s+SET|DELETE\s+FROM)\b/i.test(l));
  eq(writes.length, 0, 'K8-3 知识体审计不写库（只读；不新建表）');
}

async function main(): Promise<void> {
  console.log('\n########## zx_20261202_1 S8 · RSI 算账 + 知识体闸门 ##########');
  groupK1();
  groupK2();
  groupK3();
  groupK4();
  groupK5();
  groupK6();
  groupK7();
  groupK8();

  console.log('\n=== P1–P5 build 标识（不传 distDir：本套件不要求先 tsup）===');
  checkBuildPins(ok);
}

main()
  .catch((e) => { fail++; console.error(`  FAIL 套件异常终止 — ${String(e)}`); })
  .finally(() => {
    console.log(`\n${fail === 0 ? 'PASS' : 'FAIL'} rr_zx_20261202_4_s8: ${pass} 通过 / ${fail} 失败\n`);
    process.exit(fail === 0 ? 0 : 1);
  });
