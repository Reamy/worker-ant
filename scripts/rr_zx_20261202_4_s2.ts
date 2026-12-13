/**
 * zx_20261202_1 S2 受控回归 —— 「最少 Token 注入账单」。
 *
 * 覆盖八组断言（对应方案 §4.1.3 的公式/槽位/四步/账单字段/A-B 判据 + §5 S2 验收 + 任务书的接线要求）：
 *   E1 预算：公式三态（ctx 小 / cap 小 / 正常）、槽位份额之和 = 1、逐槽取整与尾差归 evidence；
 *   E2 四步顺序：过滤先于打分（先被过滤的高分项不进 scored）、去重先于截断（低分同义项记 deduped 而非 over-budget）、低分记 low-score；
 *   E3 超预算截断 + 记账：selected 的 token 和 ≤ 预算，dropped 覆盖剩余全部候选且 reason=over-budget；
 *   E4 契约不砍：evidence 极端挤压下 contract 项仍整段入选、token 未被削减、候选原文未被改写；
 *   E5 账单可读回：写→读往返字段齐备；坏 JSON / 无键 / 缺字段 ⇒ null（不抛）；
 *   E6 唯一真源：`injection-bill.ts` 只引 S1 的 `MEMORY_CENTERS` / `isMemoryCenter`，无第二份中心字面量数组；
 *   E7 接线：IPC 有 `tasks:injectionBill` + `readInjectionBill(`，执行器有 `persistInjectionBill(` + `buildInjectionBillFromMemoryContext(`；
 *   E8 A/B：固定夹具下 B（过预算器）相对 A（全量注入）token 降幅 ≥ 20%，且契约保真、账目覆盖全部候选。
 *
 * 纪律（承本仓 rr 惯例）：
 *   · 直引**生产真实现**（被删/改名即失败），不抄常量幻数；
 *   · 断言文案**不含失败字形**；
 *   · **不新增 build 钉字面量**；`checkBuildPins(ok)` **不传 distDir**（P6 由父任务收口）。
 */
import fs from 'node:fs';
import path from 'node:path';
import { checkBuildPins } from './lib/rr-pins.js';
import {
  BILL_SLOTS,
  DROP_REASONS,
  MODEL_CTX_SHARE,
  SLOT_RATIOS,
  allocateSlots,
  buildInjectionBill,
  buildInjectionBillFromMemoryContext,
  computeTaskBudget,
  dedupeCandidates,
  filterCandidates,
  mergeInjectionBill,
  readInjectionBill,
  scoreCandidates,
  selectWithinBudget,
  truncateWithinBudget,
  type InjectionBill,
  type InjectionCandidate,
  type ScoredCandidate,
} from '../apps/worker-ant-desktop/src/main/core/injection-bill.js';
import { estimateTokensFromChars } from '../apps/worker-ant-desktop/src/main/core/token-estimate.js';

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
const FIXED_AT = '2026-12-02T00:00:00.000Z';

/** 造一条候选（三个因子默认满分；测试按需覆写）。 */
function cand(o: Partial<InjectionCandidate> & { source_id: string; text: string }): InjectionCandidate {
  return { source_kind: 'evidence', relevance: 1, strength: 1, freshness: 1, ...o } as InjectionCandidate;
}

/** 造一段重复文字（长度精确 = n 字符，用于确定 token）。 */
function textOf(ch: string, n: number): string {
  return ch.repeat(n);
}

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

/* ── E1 预算：公式三态 + 份额 + 取整 ─────────────────────────────────── */

function groupE1(): void {
  eq(computeTaskBudget({ modelCtx: 1000, taskClassCap: 100000 }), 350, 'E1-1 ctx 小：1000 × 0.35 = 350');
  eq(computeTaskBudget({ modelCtx: 100000, taskClassCap: 500 }), 500, 'E1-2 cap 小：min(35000, 500) = 500（档位上限生效）');
  eq(computeTaskBudget({ modelCtx: 20000, taskClassCap: 100000 }), 7000, 'E1-3 正常：20000 × 0.35 = 7000');
  eq(computeTaskBudget({ modelCtx: 0, taskClassCap: 0 }), 0, 'E1-4 两项都量不出 ⇒ 0（不编最小预算）');
  eq(MODEL_CTX_SHARE, 0.35, 'E1-5 窗口份额 = 0.35（方案 §4.1.3 初值）');

  const ratioSum = BILL_SLOTS.reduce((n, s) => n + SLOT_RATIOS[s], 0);
  ok(Math.abs(ratioSum - 1) < 1e-9, 'E1-6 五个槽位份额之和 = 1（容差 1e-9）', String(ratioSum));
  eq([...BILL_SLOTS], ['contract', 'profile', 'position', 'user', 'evidence'], 'E1-7 槽位词表与方案 §4.1.3 一致');
  eq([SLOT_RATIOS.contract, SLOT_RATIOS.profile, SLOT_RATIOS.position, SLOT_RATIOS.user, SLOT_RATIOS.evidence],
    [0.20, 0.10, 0.15, 0.05, 0.50], 'E1-8 槽位初值逐项一致（0.20/0.10/0.15/0.05/0.50）');

  const s1000 = allocateSlots(1000);
  eq(s1000, { contract: 200, profile: 100, position: 150, user: 50, evidence: 500 }, 'E1-9 1000 预算：逐槽 200/100/150/50/500');
  const sum1000 = BILL_SLOTS.reduce((n, slot) => n + s1000[slot], 0);
  eq(sum1000, 1000, 'E1-10 槽位预算之和严格等于总预算');
  const s1001 = allocateSlots(1001);
  eq(s1001.evidence, 501, 'E1-11 尾差归 evidence（1001 ⇒ evidence 501）');
  eq(BILL_SLOTS.reduce((n, slot) => n + s1001[slot], 0), 1001, 'E1-12 非整除预算也不丢 token（Σ = 1001）');
  eq(allocateSlots(0), { contract: 0, profile: 0, position: 0, user: 0, evidence: 0 }, 'E1-13 预算 0 ⇒ 全槽 0');
}

/* ── E2 四步顺序不可颠倒 ─────────────────────────────────────────────── */

function groupE2(): void {
  const highButFiltered = cand({ source_id: 'filtered-high', text: textOf('高', 80), center: 'memory' });
  const synonymStrong = cand({ source_id: 'syn-strong', text: '同一条结论：先跑 typecheck 再提交', relevance: 0.9, strength: 0.9, freshness: 0.9 });
  const synonymWeak = cand({ source_id: 'syn-weak', text: '同一条结论：先跑 typecheck 再提交。', relevance: 0.5, strength: 0.5, freshness: 0.5 });
  const lowScore = cand({ source_id: 'low', text: textOf('低', 40), relevance: 0.1, strength: 0.1, freshness: 0.1 });
  const all = [highButFiltered, synonymStrong, synonymWeak, lowScore];

  // ① 过滤先于打分：中心不在 S1 词表 ⇒ 高分也先被挡（不进 scored）
  const f = filterCandidates(all);
  ok(!f.kept.some((c) => c.source_id === 'filtered-high'), 'E2-1 高分但中心不在词表 ⇒ 被过滤（不进 kept）');
  ok(f.dropped.some((d) => d.candidate.source_id === 'filtered-high' && d.reason === 'filtered'),
    'E2-2 该候选的丢弃原因是 filtered（不是打分/截断）');
  const sc = scoreCandidates(f.kept);
  ok(!sc.kept.some((s) => s.candidate.source_id === 'filtered-high'), 'E2-3 打分阶段见不到被过滤项（过滤先于打分）');
  ok(Math.abs((sc.kept.find((s) => s.candidate.source_id === 'syn-strong')?.score ?? 0) - 0.729) < 1e-9,
    'E2-4 打分 = 相关性 × 强度 × 新鲜度（0.9×0.9×0.9 = 0.729）');

  // ② 去重先于截断：同义（归一化文本相同）的两条只留高分者，低分者 reason=deduped
  const d = dedupeCandidates(sc.kept);
  const keptIds = d.kept.map((s) => s.candidate.source_id);
  ok(keptIds.includes('syn-strong') && !keptIds.includes('syn-weak'), 'E2-5 同义合并保留高分者（syn-strong）');
  ok(d.dropped.some((x) => x.candidate.source_id === 'syn-weak' && x.reason === 'deduped'),
    'E2-6 低分同义项记 deduped（不是 over-budget）');

  // ③ 低分记 low-score（阈值由调用方给，不内置幻数）
  const scLow = scoreCandidates(f.kept, { minScore: 0.01 });
  ok(scLow.dropped.some((x) => x.candidate.source_id === 'low' && x.reason === 'low-score'),
    'E2-7 低于 minScore ⇒ low-score');

  // ④ 组合入口：预算极大时去重仍先发生（若先截断则会误报 over-budget）
  const picked = selectWithinBudget(all, 1_000_000);
  const weakDropped = picked.dropped.find((x) => x.source_id === 'syn-weak');
  eq(weakDropped?.reason, 'deduped', 'E2-8 组合入口下低分同义项的原因仍是 deduped（去重先于截断）');
  ok(!picked.selected.some((x) => x.source_id === 'filtered-high'), 'E2-9 组合入口下被过滤项不占用预算');
  ok(DROP_REASONS.includes('over-budget') && DROP_REASONS.includes('deduped')
    && DROP_REASONS.includes('filtered') && DROP_REASONS.includes('low-score'),
    'E2-10 丢弃原因词表四类齐备');
}

/* ── E3 超预算截断 + 记账 ─────────────────────────────────────────────── */

function groupE3(): void {
  const budget = 500; // evidence 上限 = 250
  // 每条文本带唯一序号前缀：**故意避免同义合并**（本组要测的是截断，不是去重）。
  const evidence = Array.from({ length: 20 }, (_, i) =>
    cand({ source_id: `ev-${String(i).padStart(2, '0')}`, text: `证据 ${i}：${textOf('证', 400)}`, relevance: 0.8, strength: 0.8, freshness: 0.8 }));
  const res = selectWithinBudget(evidence, budget, { slotBudgets: allocateSlots(budget) });
  const selectedTokens = res.selected.reduce((n, s) => n + s.tokens, 0);
  ok(selectedTokens <= budget, 'E3-1 selected 的 token 和 ≤ 预算', `${selectedTokens} ≤ ${budget}`);
  eq(res.selected.length, 2, 'E3-2 evidence 槽只剩 ~250 token ⇒ 只装得下 2 条');
  eq(res.dropped.length, 18, 'E3-3 剩余 18 条全部进 dropped（一条不漏）');
  ok(res.dropped.every((x) => x.reason === 'over-budget'), 'E3-4 dropped 的原因全是 over-budget');
  const allIds = new Set(evidence.map((c) => c.source_id));
  const seenIds = new Set([...res.selected.map((s) => s.source_id), ...res.dropped.map((d) => d.source_id)]);
  eq(seenIds.size, allIds.size, 'E3-5 账目覆盖全部候选（selected ∪ dropped = 20）');
  ok([...allIds].every((id) => seenIds.has(id)), 'E3-6 每个候选 id 都可对账（无黑箱丢弃）');
}

/* ── E4 契约不砍（evidence 极端挤压） ─────────────────────────────────── */

function groupE4(): void {
  const contractText = textOf('契约', 400); // 800 字 ⇒ 200 token
  const contract = cand({ source_id: 'task:acceptance_criteria', source_kind: 'contract', slot: 'contract', text: contractText });
  const evidence = Array.from({ length: 10 }, (_, i) =>
    cand({ source_id: `ev-${i}`, text: textOf('证', 2000) })); // 每条 500 token，远超声明的 evidence 槽
  const snapshot = JSON.stringify(contract);
  const budget = 100; // contract 槽只分到 20 token，但契约必须整段入选
  const res = selectWithinBudget([...evidence, contract], budget, { slotBudgets: allocateSlots(budget) });
  const got = res.selected.find((s) => s.slot === 'contract');
  ok(!!got, 'E4-1 极端挤压下 contract 项仍在 selected');
  eq(got?.tokens, 200, 'E4-2 contract 的 token 未被削减（整段 200 token）');
  eq(got?.source_id, 'task:acceptance_criteria', 'E4-3 contract 的来源 id 未被改写');
  eq(JSON.stringify(contract), snapshot, 'E4-4 契约候选原文未被选择过程改写（逐字节一致）');
  eq(estimateTokensFromChars(contractText.length), got?.tokens, 'E4-5 契约 token = 契约原文的长度估值（内容一致）');
  eq(res.selected.filter((s) => s.slot === 'evidence').length, 0, 'E4-6 evidence 挤不进预算（但它不改变契约入选）');
  ok(res.selected.reduce((n, s) => n + s.tokens, 0) > budget,
    'E4-7 如实记账：契约豁免可使总额超出预算（不靠砍契约凑数）');
  ok((got?.why ?? '').includes('契约槽豁免'), 'E4-8 入选理由写明「契约槽豁免」', got?.why);

  // 同一条纪律在截断步单独可见
  const sc: ScoredCandidate[] = [
    { candidate: contract, slot: 'contract', score: 1, relevance: 1, strength: 1, freshness: 1 },
    { candidate: evidence[0]!, slot: 'evidence', score: 0.9, relevance: 1, strength: 1, freshness: 0.9 },
  ];
  const t = truncateWithinBudget(sc, { slotBudgets: allocateSlots(10), totalBudget: 10 });
  eq(t.selected.filter((s) => s.slot === 'contract').length, 1, 'E4-9 截断步：contract 先做且不受槽/总预算限制');
}

/* ── E5 账单可读回 ──────────────────────────────────────────────────── */

const SAMPLE_BILL: InjectionBill = (() => {
  const b = buildInjectionBill({
    taskId: 'task-e5',
    budget: 1000,
    at: FIXED_AT,
    candidates: [
      cand({ source_id: 'c1', source_kind: 'contract', slot: 'contract', text: textOf('契', 100) }),
      cand({ source_id: 'p1', source_kind: 'project_profile', text: textOf('画', 200), relevance: 0.9, strength: 0.9, freshness: 0.9 }),
      cand({ source_id: 'e1', source_kind: 'file', text: textOf('证', 400), relevance: 0.5, strength: 0.5, freshness: 0.5 }),
    ],
  });
  return b;
})();

function groupE5(): void {
  const merged = mergeInjectionBill('{"keep_me":1}', SAMPLE_BILL);
  eq(merged.parsed, true, 'E5-1 合并到既有 context_json 成功（JSON 可解析）');
  const back = JSON.parse(merged.json) as Record<string, unknown>;
  eq(back.keep_me, 1, 'E5-2 兄弟键逐字节保留（只覆盖 injection_bill 一个键）');
  ok(!!back.injection_bill, 'E5-3 injection_bill 键已写入');

  const read = readInjectionBill(merged.json);
  ok(!!read, 'E5-4 readInjectionBill 读得回账单');
  eq(read?.taskId, 'task-e5', 'E5-5 往返后 taskId 一致');
  eq(read?.budget, 1000, 'E5-6 往返后 budget 一致');
  eq(read?.slot_budgets, { contract: 200, profile: 100, position: 150, user: 50, evidence: 500 }, 'E5-7 往返后分槽预算齐备且正确');
  eq(read?.slots.length, SAMPLE_BILL.slots.length, 'E5-8 往返后 selected 条数一致');
  eq(read?.dropped.length, SAMPLE_BILL.dropped.length, 'E5-9 往返后 dropped 条数一致');
  eq(read?.estimate, { method: 'chars/4', chars_per_token: 4 }, 'E5-10 账单带估算口径（诚实标注）');
  ok(JSON.stringify(read) === JSON.stringify(SAMPLE_BILL), 'E5-11 往返逐字节一致（写→读无损）');
  const item = read?.slots.find((s) => s.slot === 'contract');
  ok(!!item && typeof item.why === 'string' && item.why.length > 0, 'E5-12 每条入选带 why（入选理由）');
  ok(!!item && typeof item.source_hint === 'string' && item.source_hint.includes(':'), 'E5-13 每条带 source_hint（可点回原文）');

  // 缺字段 / 坏数据一律 null，不抛
  eq(readInjectionBill(null), null, 'E5-14 入参为空 ⇒ null（未记录）');
  eq(readInjectionBill(''), null, 'E5-15 空串 ⇒ null');
  eq(readInjectionBill('not-json{'), null, 'E5-16 坏 JSON ⇒ null（不抛）');
  eq(readInjectionBill('{"other":1}'), null, 'E5-17 无 injection_bill 键 ⇒ null');
  const broken = JSON.parse(merged.json) as { injection_bill: Record<string, unknown> };
  delete (broken.injection_bill.slots as Array<Record<string, unknown>>)[0]!.why;
  eq(readInjectionBill(JSON.stringify(broken)), null, 'E5-18 条目缺 why ⇒ 整体作废返回 null（半份账单不冒充完整）');
  const badReason = JSON.parse(merged.json) as { injection_bill: Record<string, unknown> };
  badReason.injection_bill.dropped = [
    { slot: 'evidence', source_kind: 'file', source_id: 'x', tokens: 1, reason: 'made-up', source_hint: 'file:x' },
  ];
  eq(readInjectionBill(JSON.stringify(badReason)), null, 'E5-19 dropped 原因不在词表 ⇒ null（不猜原因）');

  // 坏 JSON 合并：不假装原内容为空
  const badMerge = mergeInjectionBill('{bad', SAMPLE_BILL);
  eq(badMerge.parsed, false, 'E5-20 原 context_json 坏了 ⇒ parsed=false');
  eq(JSON.parse(badMerge.json)._parse_error, true, 'E5-21 坏 JSON 合并时如实标 _parse_error（不假装为空）');
}

/* ── E6 唯一真源（中心词表只认 S1） ──────────────────────────────────── */

function groupE6(): void {
  const src = fs.readFileSync(path.join(root, A, 'src/main/core/injection-bill.ts'), 'utf-8');
  // zx_20261206_1 S13：中心→槽位 / 来源→槽位两张表拆到零依赖的 injection-vocab.ts
  //   （渲染层要直引它们分组）。真源判据随载体重定向，并加钉“injection-bill 原样重导出”。
  const vocabSrc = fs.readFileSync(path.join(root, A, 'src/main/core/injection-vocab.ts'), 'utf-8');
  ok(vocabSrc.includes(`from '@worker-ant/shared-types'`), 'E6-1 中心词表从 shared-types 引入（S1 真源）', 'injection-vocab.ts');
  ok(vocabSrc.includes('MEMORY_CENTERS'), 'E6-2 引用了 S1 的 MEMORY_CENTERS');
  ok(vocabSrc.includes('isMemoryCenter('), 'E6-3 用 S1 的 isMemoryCenter 做词表守卫');
  ok(
    src.includes("from './injection-vocab.js'")
      && src.includes('export { CENTER_SLOT, SOURCE_KIND_SLOT, isKnownCenter }'),
    'E6-3b injection-bill 原样重导出词表（既有 import 路径不变）',
  );
  ok(!src.includes("['project'") && !vocabSrc.includes("['project'"), 'E6-4 源码无第二份中心字面量数组（不另起词表）');
  ok(!src.includes('"project"') && !vocabSrc.includes('"project"'), 'E6-5 源码无带引号的中心字面量（同上）');

  // 槽位份额/分配只有一处定义（不许各文件再写一份）
  const coreFiles = listTs(path.join(root, A, 'src/main/core'));
  ok(coreFiles.length > 0, 'E6-6 core 目录可枚举（判据有作用面）', `${coreFiles.length} 个 .ts`);
  const defsOf = (name: string): string[] => {
    const re = new RegExp(`${name}\\s*[:=]`, 'g');
    const hits: string[] = [];
    for (const f of coreFiles) {
      let text = '';
      try { text = fs.readFileSync(f, 'utf-8'); } catch { continue; }
      if (!text.includes(name)) continue;
      text.split('\n').forEach((line, i) => { re.lastIndex = 0; if (re.test(line)) hits.push(`${path.relative(root, f)}:${i + 1}`); });
    }
    return hits;
  };
  const slotDefs = defsOf('SLOT_RATIOS');
  eq(slotDefs.length, 1, 'E6-7 槽位份额在 core 下恰好 1 处定义', slotDefs.join(' '));
  ok(String(slotDefs[0] ?? '').startsWith('apps/worker-ant-desktop/src/main/core/injection-bill.ts:'),
    'E6-8 定义点就在 injection-bill.ts', String(slotDefs[0] ?? '(无)'));
}

/* ── E7 接线 ────────────────────────────────────────────────────────── */

function groupE7(): void {
  const ipcSrc = fs.readFileSync(path.join(root, A, 'src/main/ipc/project.ipc.ts'), 'utf-8');
  ok(ipcSrc.includes('tasks:injectionBill'), 'E7-1 IPC 注册了 tasks:injectionBill');
  ok(ipcSrc.includes('readInjectionBill('), 'E7-2 handler 真调 readInjectionBill');
  const handlerStart = ipcSrc.indexOf("ipcMain.handle('tasks:injectionBill'");
  const handlerEnd = handlerStart >= 0 ? ipcSrc.indexOf('});', handlerStart) : -1;
  const handlerSrc = handlerStart >= 0 && handlerEnd > handlerStart ? ipcSrc.slice(handlerStart, handlerEnd) : '';
  ok(handlerSrc.length > 0, 'E7-3 能切出该 handler 的源码段（供只读核验）', `${handlerSrc.length} 字`);
  ok(handlerSrc.includes('SELECT context_json') && !handlerSrc.includes('UPDATE'),
    'E7-4 handler 只读：只 SELECT context_json，不 UPDATE');

  const execSrc = fs.readFileSync(path.join(root, A, 'src/main/core/agent-executor.ts'), 'utf-8');
  ok(execSrc.includes('buildInjectionBillFromMemoryContext('), 'E7-5 执行器调 buildInjectionBillFromMemoryContext（真注入路径）');
  ok(execSrc.includes('persistInjectionBill('), 'E7-6 执行器调 persistInjectionBill（落 context_json）');
  ok(execSrc.includes('injection-bill.js'), 'E7-7 执行器 import 了 injection-bill 模块');
  ok(execSrc.includes('built.segmentChars'), 'E7-8 段账取 buildMemoryContext 的真分段事实（不重算）');
}

/* ── E8 A/B（离线夹具，诚实口径） ────────────────────────────────────── */

function groupE8(): void {
  // 固定夹具：同一题面 + 5 类来源（契约/项目/岗位/用户/证据），完全写死，不随机、不读库。
  // 证据条目带唯一序号前缀——**故意避免同义合并**（本组测的是预算截断，不是去重）。
  const contractText = textOf('契约', 400); // 200 token
  const fixture: InjectionCandidate[] = [
    cand({ source_id: 'fix-contract', source_kind: 'contract', slot: 'contract', text: contractText }),
    cand({ source_id: 'fix-profile', source_kind: 'project_profile', text: textOf('画像', 150), relevance: 0.9, strength: 0.8, freshness: 0.9 }), // 75
    cand({ source_id: 'fix-position', source_kind: 'position', text: textOf('规程', 250), relevance: 0.8, strength: 0.8, freshness: 0.9 }), // 125
    cand({ source_id: 'fix-user', source_kind: 'user_preference', text: textOf('偏好', 100), relevance: 0.9, strength: 0.9, freshness: 0.9 }), // 50
    ...Array.from({ length: 3 }, (_, i) => cand({ source_id: `fix-ev-big-${i}`, source_kind: 'file', text: `成本证据 ${i}：${textOf('证', 1200)}`, relevance: 0.7, strength: 0.7, freshness: 0.8 })), // 各 ~301
    ...Array.from({ length: 3 }, (_, i) => cand({ source_id: `fix-ev-sml-${i}`, source_kind: 'file', text: `依据 ${i}：${textOf('据', 400)}`, relevance: 0.6, strength: 0.7, freshness: 0.8 })), // 各 ~101
  ];

  // A 组：全量注入（所有候选都进上下文）
  const tokensA = fixture.reduce((n, c) => n + estimateTokensFromChars(c.text.length), 0);
  // B 组：过预算器（模型窗口 3000 ⇒ 预算 1050）
  const modelCtx = 3000;
  const taskClassCap = 200000;
  const budget = computeTaskBudget({ modelCtx, taskClassCap });
  const bill = buildInjectionBill({ taskId: 'task-e8', budget: { modelCtx, taskClassCap }, candidates: fixture, at: FIXED_AT });
  const tokensB = bill.slots.reduce((n, s) => n + s.tokens, 0);
  const dropRatio = tokensA > 0 ? (tokensA - tokensB) / tokensA : 0;
  console.log(`  [A/B] 预算=${budget}  A(全量)=${tokensA} token  B(过预算器)=${tokensB} token  降幅=${(dropRatio * 100).toFixed(1)}%`);
  ok(budget === 1050, 'E8-1 预算按公式算出（3000 × 0.35 = 1050）', String(budget));
  ok(dropRatio >= 0.20, 'E8-2 B 相对 A 的 token 降幅 ≥ 20%', `${(dropRatio * 100).toFixed(1)}%`);
  ok(tokensB <= budget, 'E8-3 B 组 token 不超过预算', `${tokensB} ≤ ${budget}`);

  // 契约保真：B 组 contract 槽与 A 组逐字一致（内容 = 原文；本模块只读不改）
  const contractItem = bill.slots.find((s) => s.slot === 'contract');
  ok(!!contractItem, 'E8-4 B 组仍保留契约槽（不砍契约）');
  eq(contractItem?.tokens, estimateTokensFromChars(contractText.length), 'E8-5 契约 token 与 A 组原文长度一致（内容未被改写）');
  eq(contractItem?.source_id, 'fix-contract', 'E8-6 契约来源 id 一致（同一份契约）');
  eq(fixture[0]!.text, contractText, 'E8-7 契约候选原文在选择后逐字未变');

  // 证据可复盘：dropped 覆盖所有被截断候选（一条不漏）
  const accounted = new Set([...bill.slots.map((s) => s.source_id), ...bill.dropped.map((d) => d.source_id)]);
  ok(fixture.every((c) => accounted.has(c.source_id)), 'E8-8 账目覆盖全部候选（selected ∪ dropped 无遗漏）');
  const overBudget = bill.dropped.filter((d) => d.reason === 'over-budget');
  ok(overBudget.length > 0, 'E8-9 确有候选被预算截断并记账', `${overBudget.length} 条`);
  ok(bill.dropped.every((d) => DROP_REASONS.includes(d.reason)), 'E8-10 每条 dropped 的原因都在词表内（可复盘）');
}

function main(): void {
  console.log('\n=== zx_20261202_1 S2 E1 预算器 ===');
  groupE1();
  console.log('\n=== S2 E2 四步顺序 ===');
  groupE2();
  console.log('\n=== S2 E3 超预算截断与记账 ===');
  groupE3();
  console.log('\n=== S2 E4 契约不砍 ===');
  groupE4();
  console.log('\n=== S2 E5 账单可读回 ===');
  groupE5();
  console.log('\n=== S2 E6 唯一真源 ===');
  groupE6();
  console.log('\n=== S2 E7 接线 ===');
  groupE7();
  console.log('\n=== S2 E8 A/B 离线夹具 ===');
  groupE8();

  // 全仓钉（P1–P5）；P6（源码↔产物）由父任务收口时带 distDir 跑，这里不传。
  checkBuildPins(ok);
}

main();
console.log(`\n${fail === 0 ? 'PASS' : 'FAIL'} rr_zx_20261202_4_s2: ${pass} 通过 / ${fail} 失败\n`);
process.exit(fail === 0 ? 0 : 1);
