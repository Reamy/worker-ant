/**
 * zx_20261202_1 S1 受控回归 —— 「三心口径与岗位能力卡 v2」。
 *
 * 覆盖六组断言（对应方案 §5 S1 的四条验收 + 任务书的「真接线」与「全仓钉」）：
 *   A1 三心口径**唯一真源**：全仓 `packages`+`apps` 的 `.ts` 里口径表名恰好 1 处定义，且 core 下无第二份；
 *   A2 三心四栏齐备 + 两张优先级表（检索序 / 裁决序）取值正确；
 *   A3 冲突裁决**三句话各有用例**：事实取新证据、口径 user > position > project、无证据/同刻/同中心 ⇒ 不猜；
 *   A4 岗位卡校验：齐备卡放行；缺字段、高危动作无链、模型/模板不在册 ⇒ 各自判红且错误定位到字段名；
 *   A5 迁移**不猜默认值**：只有 id/name/description 的存量岗位 ⇒ `undeclared` 恰 6 项、值为 null/空数组；
 *   A6 真接线：`positions:card` handler 在册、`shared-types/src/index.ts` 导出新模块。
 *
 * 纪律（承本仓 rr 惯例）：
 *   · 直引**生产真实现**（被删/改名即失败），不抄常量幻数；
 *   · 断言文案**不含失败字形**（`run-rr-all.mjs` 按字形计数）；
 *   · **不新增 build 钉字面量**（P5 要求全量前向钉等于真源）；
 *   · `checkBuildPins(ok)` **不传 distDir**：本机 dist 未必最新，P6 由父任务收口跑。
 */
import fs from 'node:fs';
import path from 'node:path';
import { checkBuildPins } from './lib/rr-pins.js';
// 新模块经**命名空间**取用：dist 尚未重建时断言干净失败，而不是整包 import 崩掉（可读的 RED）。
import * as shared from '@worker-ant/shared-types';
import {
  HIGH_RISK_ACTIONS,
  POSITION_CARD_FIELDS,
  buildPositionCard,
  validatePositionCard,
  type PositionCardRefs,
  type PositionCardV2,
} from '../apps/worker-ant-desktop/src/main/core/position-card.js';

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
const A = 'apps/worker-ant-desktop';

/* ── 三心口径模块的命名空间取用（dist 陈旧时给可读提示） ───────────────── */

interface SpecLike {
  center: string;
  label: string;
  records: readonly string[];
  notRecords: readonly string[];
  carriers: readonly string[];
  retrievalPriority: number;
  normPriority: number;
}
interface ClaimLike { center: string; evidenceAt?: string | null; sourceId?: string | null }
interface VerdictLike { winner: (ClaimLike & { sourceId?: string | null }) | null; rule: string; reason: string }

const S = shared as unknown as Record<string, unknown>;
const MEMORY_CENTERS = S.MEMORY_CENTERS as readonly string[] | undefined;
const MEMORY_CENTER_SPECS = S.MEMORY_CENTER_SPECS as Record<string, SpecLike> | undefined;
const isMemoryCenter = S.isMemoryCenter as ((raw: unknown) => boolean) | undefined;
const memoryCenterRank = S.memoryCenterRank as ((c: never) => number) | undefined;
const memoryCenterNormRank = S.memoryCenterNormRank as ((c: never) => number) | undefined;
const resolveMemoryConflict = S.resolveMemoryConflict as ((i: unknown) => VerdictLike) | undefined;

/* ── 文件枚举（只读、跳过产物目录） ───────────────────────────────────── */

const SKIP_DIRS = new Set(['node_modules', 'dist', 'build', '.next', '.turbo', 'coverage', 'out', 'release']);

function listTs(dir: string): string[] {
  const out: string[] = [];
  const walk = (d: string): void => {
    let entries: fs.Dirent[];
    try { entries = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) { if (!SKIP_DIRS.has(e.name)) walk(p); continue; }
      if (e.isFile() && p.endsWith('.ts')) out.push(p);
    }
  };
  walk(dir);
  return out;
}

/** 数「名字后紧跟 `=` 或 `:`」的定义点（返回 `相对路径:行号`）。 */
function findDefs(files: readonly string[], name: string): string[] {
  const re = new RegExp(`${name}\\s*[:=]`, 'g');
  const hits: string[] = [];
  for (const f of files) {
    let text = '';
    try { text = fs.readFileSync(f, 'utf-8'); } catch { continue; }
    if (!text.includes(name)) continue;
    text.split('\n').forEach((line, i) => {
      re.lastIndex = 0;
      if (re.test(line)) hits.push(`${path.relative(root, f)}:${i + 1}`);
    });
  }
  return hits;
}

/* ── A1 唯一真源 ─────────────────────────────────────────────────────── */

function groupA1(): void {
  ok(typeof MEMORY_CENTER_SPECS === 'object' && MEMORY_CENTER_SPECS !== null,
    'A1-0 口径表 MEMORY_CENTER_SPECS 已导出（shared-types 已重建）');
  eq(Array.isArray(MEMORY_CENTERS) ? [...(MEMORY_CENTERS as readonly string[])] : null,
    ['project', 'position', 'user'], 'A1-1 中心词表就是 project/position/user 三个（不多不少）');

  const files = [...listTs(path.join(root, 'packages')), ...listTs(path.join(root, 'apps'))];
  const defs = findDefs(files, 'MEMORY_CENTER_SPECS');
  eq(defs.length, 1, 'A1-2 全仓 packages+apps 的 .ts 中口径表定义恰好 1 处', defs.join(' '));
  ok(String(defs[0] ?? '').startsWith('packages/shared-types/src/memory-centers.ts:'),
    'A1-3 该处定义就在 memory-centers.ts（真源位置）', String(defs[0] ?? '(无)'));

  // 第二份中心词表：core 下不得再定义 MEMORY_CENTERS / MEMORY_CENTER_SPECS（数组或对象都算）
  const coreFiles = listTs(path.join(root, A, 'src/main/core'));
  ok(coreFiles.length > 0, 'A1-4 core 目录可枚举（判据有作用面）', `${coreFiles.length} 个 .ts`);
  eq(findDefs(coreFiles, 'MEMORY_CENTERS'), [], 'A1-5 core 下没有第二份中心词表 MEMORY_CENTERS');
  eq(findDefs(coreFiles, 'MEMORY_CENTER_SPECS'), [], 'A1-6 core 下没有第二份口径表 MEMORY_CENTER_SPECS');
}

/* ── A2 三心四栏 + 两张优先级表 ───────────────────────────────────────── */

function groupA2(): void {
  const centers = ['project', 'position', 'user'] as const;
  for (const c of centers) {
    const s = MEMORY_CENTER_SPECS?.[c];
    ok(!!s && s.center === c, `A2-${c}-1 中心 ${c} 的口径存在且自洽`);
    ok(!!s && Array.isArray(s.records) && s.records.length > 0, `A2-${c}-2 「记什么」非空`);
    ok(!!s && Array.isArray(s.notRecords) && s.notRecords.length > 0, `A2-${c}-3 「不记什么」非空（边界要有负面清单）`);
    ok(!!s && Array.isArray(s.carriers) && s.carriers.length > 0, `A2-${c}-4 「典型载体」非空（可追溯）`);
  }
  if (memoryCenterRank) {
    ok(memoryCenterRank('user' as never) < memoryCenterRank('project' as never)
      && memoryCenterRank('project' as never) < memoryCenterRank('position' as never),
      'A2-5 检索优先级 user(1) < project(2) < position(3)（数值越小越优先）',
      `${memoryCenterRank('user' as never)}/${memoryCenterRank('project' as never)}/${memoryCenterRank('position' as never)}`);
  } else {
    ok(false, 'A2-5 memoryCenterRank 已导出');
  }
  if (memoryCenterNormRank) {
    ok(memoryCenterNormRank('user' as never) < memoryCenterNormRank('position' as never)
      && memoryCenterNormRank('position' as never) < memoryCenterNormRank('project' as never),
      'A2-6 裁决优先级 user(1) < position(2) < project(3)（口径冲突听谁的）',
      `${memoryCenterNormRank('user' as never)}/${memoryCenterNormRank('position' as never)}/${memoryCenterNormRank('project' as never)}`);
  } else {
    ok(false, 'A2-6 memoryCenterNormRank 已导出');
  }
  if (isMemoryCenter) {
    eq(isMemoryCenter('user'), true, 'A2-7 词表守卫认得 user');
    eq(isMemoryCenter('User'), false, 'A2-8 词表守卫不认大小写变体（词表只有一处，不许扩充）');
  } else {
    ok(false, 'A2-7 isMemoryCenter 已导出');
  }
}

/* ── A3 冲突裁决三句话 ───────────────────────────────────────────────── */

function groupA3(): void {
  ok(typeof resolveMemoryConflict === 'function', 'A3-0 resolveMemoryConflict 已导出（纯函数裁决入口）');
  if (!resolveMemoryConflict) return;
  const call = resolveMemoryConflict;

  // 第一句：事实冲突 ⇒ 证据时间更新者胜（故意一新一旧，且用两种时间格式：ISO 带 Z / 库内 SQL 格式）
  const fact = call({
    kind: 'fact',
    a: { center: 'project', evidenceAt: '2026-12-01T00:00:00Z', sourceId: 'a' },
    b: { center: 'project', evidenceAt: '2026-12-02 00:00:00', sourceId: 'b' },
  });
  eq(fact.rule, 'evidence_time', 'A3-1 事实冲突走「证据时间」规则');
  eq(fact.winner?.sourceId, 'b', 'A3-2 事实冲突取证据时刻更新的一方（库内时间与 ISO 同基准可比）');

  // 第二句：口径冲突 ⇒ user > position > project（不看时间）
  const norm1 = call({
    kind: 'norm',
    a: { center: 'project', evidenceAt: '2026-12-02T00:00:00Z', sourceId: 'a' },
    b: { center: 'user', evidenceAt: '2026-01-01T00:00:00Z', sourceId: 'b' },
  });
  eq(norm1.rule, 'center_priority', 'A3-3 口径冲突走「中心优先级」规则');
  eq(norm1.winner?.center, 'user', 'A3-4 口径冲突：用户压项目（用户口径覆盖一切，哪怕对方证据更晚）');

  const norm2 = call({
    kind: 'norm',
    a: { center: 'project', sourceId: 'a' },
    b: { center: 'position', sourceId: 'b' },
  });
  eq(norm2.winner?.center, 'position', 'A3-5 口径冲突：岗位压项目（可跨项目复用的规程比本项目的做法更有约束力）');

  const norm3 = call({ kind: 'norm', a: { center: 'position', sourceId: 'a' }, b: { center: 'user', sourceId: 'b' } });
  eq(norm3.winner?.center, 'user', 'A3-6 口径冲突：用户压岗位');

  // 第三句：无法裁决 ⇒ winner=null / rule=undecidable（绝不猜一个写进去）
  const sameTime = call({
    kind: 'fact',
    a: { center: 'project', evidenceAt: '2026-12-02T00:00:00Z', sourceId: 'a' },
    b: { center: 'project', evidenceAt: '2026-12-02T00:00:00Z', sourceId: 'b' },
  });
  eq(sameTime.winner, null, 'A3-7 证据时刻相同 ⇒ 不猜（winner 为 null）');
  eq(sameTime.rule, 'undecidable', 'A3-8 证据时刻相同 ⇒ 规则标记 undecidable');

  const noEvidence = call({ kind: 'fact', a: { center: 'project', sourceId: 'a' }, b: { center: 'position', sourceId: 'b' } });
  eq(noEvidence.winner, null, 'A3-9 事实冲突但无证据时刻 ⇒ 不猜');
  eq(noEvidence.rule, 'undecidable', 'A3-10 无证据 ⇒ 规则标记 undecidable');

  const sameCenter = call({ kind: 'norm', a: { center: 'user', sourceId: 'a' }, b: { center: 'user', sourceId: 'b' } });
  eq([sameCenter.winner, sameCenter.rule], [null, 'undecidable'], 'A3-11 同中心口径不同 ⇒ 无更高优先级可依，转问人');

  const unknownKind = call({ kind: 'guess', a: { center: 'user', sourceId: 'a' }, b: { center: 'project', sourceId: 'b' } });
  eq([unknownKind.winner, unknownKind.rule], [null, 'undecidable'], 'A3-12 未知冲突性质 ⇒ 不猜走哪条规则');

  const badSide = call({ kind: 'fact', a: { center: 'memory', sourceId: 'a' }, b: { center: 'project', sourceId: 'b' } });
  eq([badSide.winner, badSide.rule], [null, 'undecidable'], 'A3-13 中心不在词表 ⇒ 不猜');
}

/* ── A4 岗位卡校验 ───────────────────────────────────────────────────── */

const REFS: PositionCardRefs = {
  knownTools: ['read_file', 'write_file', 'git_push'],
  knownSkills: ['交付前自检'],
  knownModels: ['deepseek-v4-flash'],
  knownTemplateIds: ['tmpl-doc'],
};

function fullCard(): PositionCardV2 {
  return {
    id: 'pos-full',
    name: '后端工程',
    duties: ['实现接口并按契约交付'],
    tools: ['read_file', 'write_file', 'git_push'],
    skills: ['交付前自检'],
    models: [{ task_class: 'code', model_ref: 'deepseek-v4-flash' }],
    data_scope: { project_ids: ['p1'], deny: [] },
    approval_chain: [{ action: 'git_push', approver: 'owner' }],
    deliverable_templates: [{ kind: 'code', template_id: 'tmpl-doc' }],
    undeclared: [],
  };
}

function groupA4(): void {
  eq(POSITION_CARD_FIELDS.length, 7, 'A4-1 卡的必核字段恰 7 个（duties…deliverable_templates）');
  eq([...POSITION_CARD_FIELDS], ['duties', 'tools', 'skills', 'models', 'data_scope', 'approval_chain', 'deliverable_templates'],
    'A4-2 7 个字段名与方案 §4.1.2 一致');
  ok(HIGH_RISK_ACTIONS.includes('git_push' as never) && HIGH_RISK_ACTIONS.includes('deploy' as never)
    && HIGH_RISK_ACTIONS.includes('device_control' as never) && HIGH_RISK_ACTIONS.includes('external_inbound' as never)
    && HIGH_RISK_ACTIONS.includes('rsi_adopt' as never), 'A4-3 高危动作词表至少含五类');

  const base = fullCard();
  // 两把尺的钉子：weight / participate 不进卡
  eq(Object.hasOwn(base, 'weight'), false, 'A4-4 卡里没有 weight（与节点设置同一份，不另存）');
  eq(Object.hasOwn(base, 'participate'), false, 'A4-5 卡里没有 participate（同上）');

  const v0 = validatePositionCard(base, REFS);
  eq(v0.ok, true, 'A4-6 齐备卡 ⇒ ok=true', `missing=${JSON.stringify(v0.missing)} errors=${JSON.stringify(v0.errors)}`);

  const noDuties = validatePositionCard({ ...base, duties: [] }, REFS);
  eq(noDuties.ok, false, 'A4-7 删 duties ⇒ ok=false');
  ok(noDuties.missing.includes('duties'), 'A4-8 缺口定位到 duties 字段');

  const noChain = validatePositionCard({ ...base, approval_chain: null }, REFS);
  eq(noChain.ok, false, 'A4-9 删 approval_chain（tools 里仍有高危 git_push）⇒ ok=false');
  ok(noChain.errors.some((e) => e.startsWith('approval_chain:') && e.includes('git_push')),
    'A4-10 错误定位到 approval_chain 且点名高危动作 git_push', noChain.errors.join(' / '));

  const badModel = validatePositionCard({ ...base, models: [{ task_class: 'code', model_ref: 'ghost-model' }] }, REFS);
  eq(badModel.ok, false, 'A4-11 models 引用不在册的 model ⇒ ok=false');
  ok(badModel.errors.some((e) => e.startsWith('models:') && e.includes('ghost-model')),
    'A4-12 错误定位到 models 且点名 ghost-model', badModel.errors.join(' / '));

  const badTmpl = validatePositionCard({ ...base, deliverable_templates: [{ kind: 'doc', template_id: 'ghost-tmpl' }] }, REFS);
  eq(badTmpl.ok, false, 'A4-13 模板引用不存在 ⇒ ok=false');
  ok(badTmpl.errors.some((e) => e.startsWith('deliverable_templates:') && e.includes('ghost-tmpl')),
    'A4-14 错误定位到 deliverable_templates', badTmpl.errors.join(' / '));

  const badTool = validatePositionCard({ ...base, tools: ['rm_rf'] }, REFS);
  eq(badTool.ok, false, 'A4-15 tools 引用不在册的工具 ⇒ ok=false');
  ok(badTool.errors.some((e) => e.startsWith('tools:') && e.includes('rm_rf')), 'A4-16 错误定位到 tools');

  const tooMany = validatePositionCard({ ...base, duties: Array.from({ length: 13 }, (_, i) => `职责 ${i + 1}`) }, REFS);
  eq(tooMany.ok, false, 'A4-17 职责超过 12 条 ⇒ ok=false（什么都管等于不管）');
  ok(tooMany.errors.some((e) => e.startsWith('duties:')), 'A4-18 错误定位到 duties');

  // 读不到 ≠ 不存在：注册表传 null ⇒ 记 unverifiable 而不判错
  const unreadable = validatePositionCard(base, { ...REFS, knownModels: null, knownTemplateIds: null });
  eq(unreadable.ok, true, 'A4-19 注册表不可读 ⇒ 不判错（读不到不等于不存在）');
  eq([...unreadable.unverifiable], ['models', 'deliverable_templates'], 'A4-20 但如实记入 unverifiable，便于复盘');
}

/* ── A5 迁移不猜默认值 ───────────────────────────────────────────────── */

function groupA5(): void {
  // 真实形态：存量岗位只有 id/name/description（v2 字段在 wa_positions 里根本没有列）
  const bare = buildPositionCard({
    position: { id: 'pos-bare', name: '存量岗', description: '只有一句描述的老岗位' },
    approvedSkillNames: [],
  });
  eq([...bare.undeclared], ['duties', 'tools', 'models', 'data_scope', 'approval_chain', 'deliverable_templates'],
    'A5-1 存量岗位的 undeclared 恰 6 项（skills 由已批集合如实投影，不算缺失）');
  eq(bare.duties, null, 'A5-2 duties 缺失 ⇒ null（不从 description 编职责）');
  eq(bare.tools, [], 'A5-3 tools 缺失 ⇒ 空数组（不编"全部工具"）');
  eq(bare.models, null, 'A5-4 models 缺失 ⇒ null');
  eq(bare.data_scope, null, 'A5-5 data_scope 缺失 ⇒ null（绝不补 {deny:[]} 冒充"仅本项目"）');
  eq(bare.approval_chain, null, 'A5-6 approval_chain 缺失 ⇒ null');
  eq(bare.deliverable_templates, null, 'A5-7 deliverable_templates 缺失 ⇒ null');

  const v = validatePositionCard(bare, REFS);
  eq(v.ok, false, 'A5-8 存量岗位的卡不满足 7 字段齐备 ⇒ ok=false（齐备率可证）');
  eq(v.missing.length, 6, 'A5-9 缺口条数与 undeclared 一致（6）');
  eq([...v.missing], [...bare.undeclared], 'A5-10 缺口字段名与 undeclared 逐项对齐');

  // 反向：给全了就不再是缺口（证明 undeclared 是"账"，不是固化标签）
  const full = buildPositionCard({
    position: {
      id: 'pos-full',
      name: '后端工程',
      tools: ['read_file'],
      duties: ['实现接口'],
      models: [{ task_class: 'code', model_ref: 'deepseek-v4-flash' }],
      dataScope: { deny: [] },
      approvalChain: [{ action: 'git_push', approver: 'owner' }],
      deliverableTemplates: [{ kind: 'doc', template_id: 'tmpl-doc' }],
    },
    approvedSkillNames: [],
  });
  eq([...full.undeclared], [], 'A5-11 字段给全 ⇒ undeclared 为空');
}

/* ── A6 真接线 ───────────────────────────────────────────────────────── */

function groupA6(): void {
  const ipcSrc = fs.readFileSync(path.join(root, A, 'src/main/ipc/positions.ipc.ts'), 'utf-8');
  ok(ipcSrc.includes('positions:card'), 'A6-1 接线：IPC 注册了 positions:card');
  ok(ipcSrc.includes('buildPositionCard('), 'A6-2 接线：handler 真调 buildPositionCard');
  ok(ipcSrc.includes('validatePositionCard('), 'A6-3 接线：handler 真调 validatePositionCard');
  ok(ipcSrc.includes('approvedPositionSkillNames('), 'A6-4 接线：卡里的 skills 取已批技能（不是自由文本）');

  const idxSrc = fs.readFileSync(path.join(root, 'packages/shared-types/src/index.ts'), 'utf-8');
  ok(idxSrc.includes('memory-centers.js'), 'A6-5 导出：shared-types index 已导出 memory-centers 模块');

  const cardSrc = fs.readFileSync(path.join(root, A, 'src/main/core/position-card.ts'), 'utf-8');
  ok(cardSrc.includes('export function buildPositionCard'), 'A6-6 恰一份卡构造实现（core/position-card.ts）');
  ok(!cardSrc.includes('participate:') && !cardSrc.includes('weight:'),
    'A6-7 反证：卡里没有 participate/weight 字段（防两把尺）');
}

function main(): void {
  console.log('\n=== zx_20261202_1 S1 A1 三心口径唯一真源 ===');
  groupA1();
  console.log('\n=== S1 A2 三心四栏与两张优先级表 ===');
  groupA2();
  console.log('\n=== S1 A3 冲突裁决三句话 ===');
  groupA3();
  console.log('\n=== S1 A4 岗位能力卡校验 ===');
  groupA4();
  console.log('\n=== S1 A5 迁移不猜默认值 ===');
  groupA5();
  console.log('\n=== S1 A6 真接线 ===');
  groupA6();

  // 全仓钉（P1–P5）；P6（源码↔产物）由父任务收口时带 distDir 跑，这里不传。
  checkBuildPins(ok);
}

main();
console.log(`\n${fail === 0 ? 'PASS' : 'FAIL'} rr_zx_20261202_4_s1: ${pass} 通过 / ${fail} 失败\n`);
process.exit(fail === 0 ? 0 : 1);
