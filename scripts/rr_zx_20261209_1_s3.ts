/**
 * rr_zx_20261209_1_s3 —— 里程碑 S3「注入分槽与分型配额」的受控回归。
 *
 * 触发来源：`plans/improve/zx_20261209_1.md` §5 S3（五槽分型预算 / 半衰期×新鲜度排序 /
 *   相关度阈值过滤 / 命中率落账 / 真源零改动）。
 *
 * 纪律（承 rr_zx_20261208_5_s2）：
 *   · **能 import 真实现就不猜文本**：分槽、排序、过滤、落账、命中率全部跑真函数；
 *   · 只有「一处真源」「单一定义」这类跨文件结构事实才读源码文本；
 *   · **零网络、零 LLM**：不调模型、不发请求；库表用生产 `initDatabase` 建。
 *
 * 守七件事（对应方案 §5 S3 七条验收判据）：
 *   C1 排序引用真源：`exec-context.ts` 引 `MEM_HALF_LIFE_DAYS` ≥1 处，且 `memory-decay.ts` 无改动
 *   C2 槽位与保底常量：`context-roi.ts` 含 `INJECTION_SLOTS` / `TYPE_FLOOR_SHARES` / `MAX_ITEMS_PER_SLOT` ≥3 处
 *   C3 五槽结构固定：五槽具名（goal/constraint/skill/memory/tool），每槽条目 ≤7（含 20 条候选的挤压样本）
 *   C4 过滤留痕：低于阈值条目逐条带原因（`filtered`），槽位满额另记（`overflow`），不静默丢弃
 *   C5 命中率落账：`injectionHitRateCheckLine` 出「注入命中率 x%（h/t）」行，且可 SQL 复算
 *   C6 分型保底：偏好/程序/语义/情景各有保底，情景不挤占偏好
 *   C7 顺序固定：先分槽后排序再过滤（过滤掉的条目**不占名额**，槽位仍按分数补满）
 */
import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';
import crypto from 'node:crypto';
import type Database from 'better-sqlite3';
import { initDatabase } from '../apps/worker-ant-desktop/src/main/database.js';
import {
  INJECTION_SLOTS,
  MAX_ITEMS_PER_SLOT,
  TYPE_FLOOR_SHARES,
  SLOT_RELEVANCE_FLOOR,
  planInjectionSlots,
  slotScore,
  toInjectionSlotsRecord,
  writeInjectionSlotsRecord,
  readInjectionSlotsRecord,
  injectionHitRate,
  injectionHitRateCheckLine,
  type SlotCandidate,
} from '../apps/worker-ant-desktop/src/main/core/context-roi.js';
import {
  MEM_SECTION_SLOT,
  assembleInjectionSlots,
  slotOfSection,
  splitMemorySections,
  typeOfSection,
} from '../apps/worker-ant-desktop/src/main/core/exec-context.js';
import { MEM_HALF_LIFE_DAYS } from '../apps/worker-ant-desktop/src/main/core/memory-decay.js';

let pass = 0;
let fail = 0;
function ok(cond: boolean, label: string, detail?: string): void {
  if (cond) {
    pass++;
    console.log(`  ok ${label}${detail ? ` — ${detail}` : ''}`);
  } else {
    fail++;
    console.error(`  FAIL ${label}${detail ? ` — ${detail}` : ''}`);
  }
}
function eq(actual: unknown, expect: unknown, label: string): void {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expect);
  ok(a === e, label, `${a} vs ${e}`);
}

const root = path.join(__dirname, '..');
const A = 'apps/worker-ant-desktop';
const read = (rel: string): string => fs.readFileSync(path.join(root, rel), 'utf-8');
const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'rr-zx-20261209-1-s3-'));
let dbSeq = 0;
/** 生产同款建库（表结构走 initDatabase，不手抄 DDL）。 */
function mkdb(): Database.Database {
  const db = initDatabase(path.join(tmpRoot, `db-${++dbSeq}`));
  db.prepare("INSERT INTO wa_projects (id, name, working_dir) VALUES ('p','P',?)").run(tmpRoot);
  return db;
}

/** 造一条候选。 */
function cand(id: string, slot: SlotCandidate['slot'], type: string, relevance: number | null, ageDays = 0, chars = 100): SlotCandidate {
  return { id, slot, type, relevance, ageDays, chars, preview: id };
}

// ── C1 排序引用真源 ─────────────────────────────────────────────────────────
console.log('C1 排序引用真源：exec-context 引 MEM_HALF_LIFE_DAYS，memory-decay 零改动');
{
  const src = read(`${A}/src/main/core/exec-context.ts`);
  const hits = src.split('MEM_HALF_LIFE_DAYS').length - 1;
  ok(hits >= 1, 'C1 exec-context.ts 引用 MEM_HALF_LIFE_DAYS ≥1 处', `count=${hits}`);
  ok(src.includes("from './memory-decay.js'"), 'C1 从 memory-decay.js import（只引用不改值）');
  ok(!/MEM_HALF_LIFE_DAYS\s*\[[^\]]*\]\s*=/.test(src), 'C1 exec-context 不写 MEM_HALF_LIFE_DAYS 的值');
  // 半衰期真源表仍是 memory-decay 的导出（值未被本里程碑改动）
  eq(MEM_HALF_LIFE_DAYS.episodic, 7, 'C1 真源值未变：episodic=7');
  eq(MEM_HALF_LIFE_DAYS.semantic, 30, 'C1 真源值未变：semantic=30');
  eq(MEM_HALF_LIFE_DAYS.preference, 90, 'C1 真源值未变：preference=90');
}

// ── C2 槽位与保底常量 ───────────────────────────────────────────────────────
console.log('C2 槽位与保底常量可机检');
{
  const src = read(`${A}/src/main/core/context-roi.ts`);
  const hits = (src.match(/INJECTION_SLOTS|TYPE_FLOOR_SHARES|MAX_ITEMS_PER_SLOT/g) ?? []).length;
  ok(hits >= 3, 'C2 context-roi.ts 含三常量 ≥3 处', `count=${hits}`);
  eq([...INJECTION_SLOTS], ['goal', 'constraint', 'skill', 'memory', 'tool'], 'C2 五槽具名且 goal 恒首位');
  eq(MAX_ITEMS_PER_SLOT, 7, 'C2 每槽上限 = 7（米勒 7±2）');
  ok(Object.keys(TYPE_FLOOR_SHARES).length >= 4, 'C2 分型保底覆盖 ≥4 类', JSON.stringify(TYPE_FLOOR_SHARES));
  const sum = Object.values(TYPE_FLOOR_SHARES).reduce((a, b) => a + b, 0);
  ok(sum < 1, 'C2 保底之和 < 1（余量仍按分数竞争，不是均分）', `sum=${sum}`);
  ok((TYPE_FLOOR_SHARES.preference ?? 0) > (TYPE_FLOOR_SHARES.episodic ?? 0), 'C2 偏好保底 > 情景保底（治 #11 ③）');
}

// ── C3 五槽结构固定：每槽 ≤7 ────────────────────────────────────────────────
console.log('C3 五槽结构固定：每槽条目 ≤7');
{
  // 挤压样本：memory 槽塞 20 条（远超 7）
  const many: SlotCandidate[] = [];
  for (let i = 0; i < 20; i++) many.push(cand(`m${i}`, 'memory', 'semantic', 0.9, i));
  many.push(cand('g1', 'goal', 'goal', null));
  many.push(cand('c1', 'constraint', 'constraint', null));
  many.push(cand('s1', 'skill', 'position', null));
  many.push(cand('t1', 'tool', 'tool', null));
  const plan = planInjectionSlots(many);
  for (const s of INJECTION_SLOTS) {
    ok(plan.counts[s] <= MAX_ITEMS_PER_SLOT, `C3 槽 ${s} 条目 ≤7`, `count=${plan.counts[s]}`);
  }
  eq(plan.counts.memory, 7, 'C3 memory 槽被压到 7 条');
  eq(plan.overflow.length, 13, 'C3 被挤出的 13 条逐条留痕（不静默）');
  ok(plan.slots.goal.length === 1 && plan.slots.goal[0]!.id === 'g1', 'C3 goal 槽（中央执行）有内容且独立成槽');

  // 真实装配路径：记忆块逐段分型
  const memCtx = [
    '<memory-context>',
    '[以下是本项目的相关记忆，请参考这些经验来完成当前任务]',
    '## 任务立志\n核心目标：实现注入分槽',
    '## 项目知识\n1. 分槽预算相关经验',
    '## 近期经验\n1. 上次做注入改造的教训',
    '</memory-context>',
  ].join('\n');
  const assembled = assembleInjectionSlots({
    memoryContext: memCtx,
    positionText: '【岗位】架构师',
    projectSkillText: '【项目技能】ant_system_task_execution_discipline',
    toolBriefText: '工具简报',
    taskText: '实现注入分槽与分型配额',
  });
  const sections = splitMemorySections(memCtx);
  eq(sections.map((s) => s.name), ['任务立志', '项目知识', '近期经验'], 'C3 记忆块按 ## 段名切分');
  eq(slotOfSection('任务立志'), 'goal', 'C3 任务立志 → goal 槽');
  eq(slotOfSection('项目知识'), 'memory', 'C3 项目知识 → memory 槽');
  eq(typeOfSection('近期经验'), 'episodic', 'C3 近期经验 → episodic 分型');
  ok(assembled.plan.counts.skill >= 2, 'C3 岗位与项目技能进 skill 槽', `count=${assembled.plan.counts.skill}`);
  ok(assembled.plan.counts.tool >= 1, 'C3 工具简报进 tool 槽', `count=${assembled.plan.counts.tool}`);
  for (const s of INJECTION_SLOTS) {
    ok(assembled.plan.counts[s] <= MAX_ITEMS_PER_SLOT, `C3 真实装配：槽 ${s} ≤7`, `count=${assembled.plan.counts[s]}`);
  }
  ok(Object.keys(MEM_SECTION_SLOT).length >= 20, 'C3 段名→槽 映射表覆盖 ≥20 段', `n=${Object.keys(MEM_SECTION_SLOT).length}`);
}

// ── C4 过滤留痕 ─────────────────────────────────────────────────────────────
console.log('C4 过滤留痕：低于阈值逐条带原因');
{
  const list: SlotCandidate[] = [
    cand('good', 'memory', 'semantic', 0.8),
    cand('weak', 'memory', 'semantic', 0.1),
    cand('zero', 'memory', 'semantic', 0),
    cand('na', 'memory', 'semantic', null),
  ];
  const plan = planInjectionSlots(list);
  eq(plan.filtered.map((f) => f.id).sort(), ['weak', 'zero'], 'C4 低于阈值（0.1 / 0）两条出局');
  ok(plan.filtered.every((f) => f.reason.length > 0 && f.reason.includes('阈值')), 'C4 每条带人读原因（含阈值）', plan.filtered.map((f) => f.reason).join(' | '));
  ok(plan.slots.memory.some((c) => c.id === 'na'), 'C4 relevance=null（不适用）视为通过');
  ok(plan.slots.memory.some((c) => c.id === 'good'), 'C4 达标条目入选');
  eq(SLOT_RELEVANCE_FLOOR, 0.25, 'C4 阈值与 memory-retrieval 的 MEMORY_RELEVANCE_FLOOR 同值');

  // 约束类任务：全部豁免（与 retrieveByCue 同一条边界）
  const constraintTask = assembleInjectionSlots({
    memoryContext: '<memory-context>\n[以下是本项目的相关记忆，请参考这些经验来完成当前任务]\n## 项目知识\n1. 完全无关的一段\n</memory-context>',
    positionText: '', projectSkillText: '', toolBriefText: '',
    taskText: '验收判据：必须满足以下约束',
  });
  eq(constraintTask.plan.filtered.length, 0, 'C4 约束类任务豁免地板（不剪）');
}

// ── C5 命中率落账（可 SQL 复算） ────────────────────────────────────────────
console.log('C5 命中率落账：收口行 + SQL 复算');
{
  const db = mkdb();
  db.prepare("INSERT INTO wa_tasks (id, project_id, title, status, created_at, updated_at) VALUES ('t1','p','T','running',datetime('now'),datetime('now'))").run();
  const plan = planInjectionSlots([
    cand('mem-a', 'memory', 'semantic', 0.9),
    cand('mem-b', 'memory', 'semantic', 0.8),
    cand('mem-c', 'memory', 'semantic', 0.7),
    cand('sec-x', 'goal', 'goal', null),
  ]);
  writeInjectionSlotsRecord(db, 't1', toInjectionSlotsRecord(plan, new Date().toISOString()));
  const rec = readInjectionSlotsRecord(db, 't1');
  ok(rec != null, 'C5 分槽记录落 context_json.injection_slots');
  eq(rec?.counts.memory, 3, 'C5 记录里 memory 槽 3 条');
  eq(rec?.threshold.maxPerSlot, 7, 'C5 记录带阈值（可核，不必回读常量）');

  // 结局回填：3 条记忆里 2 条 completed
  const ins = db.prepare("INSERT INTO wa_context_injections (id, task_id, source, ref_id, chars, est_tokens, outcome) VALUES (?, 't1', 'memory', ?, 100, 25, ?)");
  ins.run(crypto.randomUUID(), 'mem-a', 'completed');
  ins.run(crypto.randomUUID(), 'mem-b', 'completed');
  ins.run(crypto.randomUUID(), 'mem-c', 'failed');

  const rate = injectionHitRate(db, 't1');
  eq(rate, { hit: 2, total: 3, rate: 2 / 3 }, 'C5 命中率 = 2/3（分子分母同源 wa_context_injections）');
  const line = String(injectionHitRateCheckLine(db, 't1'));
  ok(line.startsWith('[INFO] 注入分槽：'), 'C5 收口行以 [INFO] 注入分槽 起首（可被 finalize_checks 着色）', line);
  ok(line.includes('注入命中率 67%') && line.includes('2/3'), 'C5 收口行含命中率与分子分母', line);
  ok(line.includes('goal 1') && line.includes('memory 3'), 'C5 收口行含五槽计数', line);

  // SQL 复算（与函数同口径，交付时附此命令原文）
  const sql = db.prepare(
    "SELECT COUNT(*) AS n FROM wa_context_injections WHERE task_id = 't1' AND source = 'memory' AND outcome = 'completed'",
  ).get() as { n: number };
  eq(Number(sql.n), 2, 'C5 SQL 复算：completed 记忆注入 = 2（与函数同值）');

  // 无记录 ⇒ 不出行（不编 0%）
  db.prepare("INSERT INTO wa_tasks (id, project_id, title, status, created_at, updated_at) VALUES ('t2','p','T2','running',datetime('now'),datetime('now'))").run();
  eq(injectionHitRateCheckLine(db, 't2'), null, 'C5 无分槽记录 ⇒ 不出行（不编 0%）');
  db.close();
}

// ── C6 分型保底：情景不挤占偏好 ─────────────────────────────────────────────
console.log('C6 分型保底：偏好/程序/语义/情景各有保底');
{
  // 情景 10 条（最新，分数最高）+ 偏好 1 条（最旧，分数最低）
  const list: SlotCandidate[] = [];
  for (let i = 0; i < 10; i++) list.push(cand(`ep${i}`, 'memory', 'episodic', 0.9, 0));
  list.push(cand('pref', 'memory', 'preference', 0.9, 400)); // 400 天前的偏好
  const plan = planInjectionSlots(list);
  ok(plan.slots.memory.some((c) => c.id === 'pref'), 'C6 偏好条目在情景挤压下仍入选（保底生效）');
  ok(plan.slots.memory.filter((c) => c.type === 'episodic').length <= Math.ceil(7 * TYPE_FLOOR_SHARES.episodic!) + 7, 'C6 情景条目不越保底+余量');
  const prefScore = slotScore({ type: 'preference', ageDays: 400 });
  const epScore = slotScore({ type: 'episodic', ageDays: 0 });
  ok(epScore > prefScore, 'C6 纯按分数排：情景(新) > 偏好(旧)——故必须有保底', `ep=${epScore.toFixed(2)} pref=${prefScore.toFixed(2)}`);
}

// ── C7 顺序固定：先分槽后排序再过滤 ─────────────────────────────────────────
console.log('C7 顺序固定：过滤掉的条目不占名额');
{
  // memory 槽 7 条达标 + 5 条低于阈值 ⇒ 入选仍应是 7 条（过滤先于取位）
  const list: SlotCandidate[] = [];
  for (let i = 0; i < 7; i++) list.push(cand(`ok${i}`, 'memory', 'semantic', 0.9, i));
  for (let i = 0; i < 5; i++) list.push(cand(`bad${i}`, 'memory', 'semantic', 0.05, i));
  const plan = planInjectionSlots(list);
  eq(plan.counts.memory, 7, 'C7 达标 7 条全部入选（低分条目不占名额）');
  eq(plan.filtered.length, 5, 'C7 低分 5 条全部留痕');
  eq(plan.overflow.length, 0, 'C7 无槽位溢出（过滤先于取位）');
  // 排序：同类型按新鲜度降序
  const ordered = plan.slots.memory.map((c) => c.id);
  eq(ordered, ['ok0', 'ok1', 'ok2', 'ok3', 'ok4', 'ok5', 'ok6'], 'C7 槽内按半衰期×新鲜度降序（同类型越新越前）');
}

console.log(`\n结果：pass=${pass} fail=${fail}`);
if (fail > 0) process.exitCode = 1;
