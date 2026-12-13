/**
 * zx_20261127_10 实施守门：S0（分号读时归一化 + UI 立闸 + 命令面板）+ S1-a（反馈层归一）。
 *
 * 这份脚本是**判据的可执行版**——方案里写的每一条 grep/计数，这里跑一遍并断言。
 * 逐条对应 `plans/improve/zx_20261127_10.md` §5.1 的 S0 行与 §1.2bis 的校正版。
 */
import fs from 'node:fs';
import path from 'node:path';
import { checkBuildPins, stripKeepingLines } from './lib/rr-pins.js';
import { appendActionHint, normalizeLessonContent } from '../apps/worker-ant-desktop/src/main/core/lesson-text.js';
import { DatabaseSync } from 'node:sqlite';
import { ensureSelfEvolveTable } from '../apps/worker-ant-desktop/src/main/core/self-evolve.js';
import { generateAcceptanceFailureProposals, generateQualityLowProposals } from '../apps/worker-ant-desktop/src/main/core/self-evolve-scan.js';
import { isAutoApplyTopEnabled } from '../apps/worker-ant-desktop/src/main/core/positions.js';
import { BOOL_SETTING_KEYS } from '../apps/worker-ant-desktop/src/main/core/settings-bool.js';
import { scanButtons } from './lib/jsx-buttons.js';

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
const SELF = path.basename(__filename).replace(/\.ts$/, '');
const R = (p: string): string => path.join(root, 'apps/worker-ant-desktop/renderer/src', p);
const read = (p: string): string => fs.readFileSync(p, 'utf-8');
const strip = (p: string): string => stripKeepingLines(fs.readFileSync(p, 'utf-8')).join('\n');

/** 递归收集 renderer 下的 .tsx（判据按全量算，不抽样） */
function tsxFiles(dir: string, out: string[] = []): string[] {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) tsxFiles(p, out);
    else if (e.name.endsWith('.tsx')) out.push(p);
  }
  return out;
}

function countAll(files: string[], re: RegExp): number {
  let n = 0;
  for (const f of files) n += (read(f).match(re) ?? []).length;
  return n;
}

async function main(): Promise<void> {
  const srcDir = path.join(root, 'apps/worker-ant-desktop/renderer/src');
  const files = tsxFiles(srcDir);

  console.log('\n【S0】读时归一化与三档句读（ST-1/ST-2/ST-3）');
  eq(normalizeLessonContent('教训甲。；下次怎么做：动作'), '教训甲。下次怎么做：动作', 'S0-1 存量旧串「。；」被归一');
  eq(normalizeLessonContent('教训乙；下次怎么做：动作'), '教训乙。下次怎么做：动作', 'S0-2 无句末标点 ⇒ 补「。」');
  eq(normalizeLessonContent('没有分隔符'), '没有分隔符', 'S0-3 无分隔符 ⇒ 原样');
  eq(appendActionHint('教训甲。', '动作'), '教训甲。下次怎么做：动作', 'S0-4 句号收尾 ⇒ 直连');
  eq(appendActionHint('教训乙；', '动作'), '教训乙。下次怎么做：动作', 'S0-5 分号收尾 ⇒ 分号换成「。」');
  eq(appendActionHint('教训丙', '动作'), '教训丙。下次怎么做：动作', 'S0-6 无标点 ⇒ 补「。」');
  ok(!appendActionHint('教训乙；', '动作').includes('；下次怎么做'), 'S0-7 永不出现「；下次怎么做」');
  const inbox = strip(path.join(root, 'apps/worker-ant-desktop/src/main/core/knowledge-inbox.ts'));
  ok(inbox.includes('normalizeLessonContent('), 'S0-8 读侧（mapLesson）已接归一化');
  const pkg = strip(path.join(root, 'apps/worker-ant-desktop/src/main/core/position-package.ts'));
  ok(pkg.includes('normalizeLessonContent('), 'S0-9 导出包同源归一化（他机导入不再带出「。；」）');
  const pos = strip(path.join(root, 'apps/worker-ant-desktop/src/main/core/positions.ts'));
  ok(pos.includes('appendActionHint(') && !pos.includes("'；下次怎么做：'"), 'S0-10 写侧走 appendActionHint，硬编码分号已消失');
  const posRaw = read(path.join(root, 'apps/worker-ant-desktop/src/main/core/positions.ts'));
  ok(!/lessonJoinerFor[\s\S]{0,200}?\[。！？；/.test(posRaw), 'S0-11 lessonJoinerFor 字符类不再把「；」当句末标点');

  console.log('\n【S0】UI-1 token 立闸');
  const css = read(R('index.css'));
  eq((css.match(/@theme/g) ?? []).length, 1, 'S0-12 @theme 仍**单点**定义（1 处）');
  for (const t of ['--text-meta', '--text-micro', '--text-mini', '--text-sub', '--text-lead']) {
    ok(css.includes(t), `S0-13 字号 token 在册：${t}`);
  }
  ok(css.includes('--radius-card') && css.includes('--radius-control'), 'S0-14 圆角两档 token 在册');
  ok(css.includes('--spacing-hair') && css.includes('--spacing-gap') && css.includes('--spacing-block'), 'S0-15 三档间距 token 在册');
  const arbitrary = countAll(files, /text-\[[0-9]+px\]/g);
  ok(arbitrary <= 100, 'S0-16 散写字号 text-[Npx] ≤ 100', `实测 ${arbitrary}（基线 927）`);
  const legacyRadius = countAll(files, /rounded-(sm|md|lg|xl)/g);
  ok(legacyRadius <= 50, 'S0-17 旧圆角类 ≤ 50', `实测 ${legacyRadius}（基线 653）`);

  console.log('\n【S0】UI-2 命令面板单一真源');
  const nav = strip(R('lib/navConfig.ts'));
  eq((nav.match(/\{ to: '/g) ?? []).length, 24, 'S0-18 navConfig 仍是 24 项');
  const cp = strip(R('components/CommandPalette.tsx'));
  eq((cp.match(/\{ to: '/g) ?? []).length, 0, 'S0-19 命令面板不再自写词表');
  ok(cp.includes('NAV_GROUPS.flatMap'), 'S0-20 命令面板从 navConfig 派生');

  console.log('\n【S1-a】反馈层归一');
  eq(countAll(files, /window\.confirm\(/g), 0, 'S1-1 window.confirm 归零');
  eq(countAll(files, /window\.prompt\(/g), 0, 'S1-2 window.prompt 归零');
  ok(fs.existsSync(R('lib/dialog.tsx')), 'S1-3 统一 Dialog 原语在册');
  const dialog = read(R('lib/dialog.tsx'));
  ok(dialog.includes('aria-modal') && dialog.includes("e.key === 'Escape'") && dialog.includes("nodes.length === 0"), 'S1-4 Dialog 有 aria-modal / Esc / 焦点陷阱');
  ok(dialog.includes('cinnabar'), 'S1-5 危险动作用朱砂');
  ok(read(R('main.tsx')).includes('<DialogHost />'), 'S1-6 宿主只挂一次（main.tsx）');
  // 第二波：裸 `confirm(` / `alert(` 归零（`DeleteProjectDialog` 有一个**局部方法**名叫 confirm，不是原生弹窗）
  const noLocal = files.filter((f) => !f.endsWith('DeleteProjectDialog.tsx'));
  const nativeConfirm = noLocal.reduce((n, f) => n + (strip(f).match(/(^|[^.a-zA-Z])confirm\(/gm) ?? []).length, 0);
  eq(nativeConfirm, 0, 'S1-7 裸 confirm( 归零（局部同名方法不计，注释已剥）');
  const nativeAlert = files.reduce((n, f) => n + (strip(f).match(/(^|[^.a-zA-Z])alert\(/gm) ?? []).length, 0);
  eq(nativeAlert, 0, 'S1-8 裸 alert( 归零（统一走 notifyDialog）');
  const dialogSrc = read(R('lib/dialog.tsx'));
  ok(dialogSrc.includes('export function notifyDialog'), 'S1-9 告知框原语在册（取代 alert）');

  console.log('\n【S1-b】PageHeader 三段式覆盖');
  const pagesDir = R('pages');
  const pageFiles = fs.readdirSync(pagesDir).filter((f) => f.endsWith('.tsx')).sort();
  // S_final（zx_20261211_5）：S7 把 IM 页拆成四子区后，页头改由 `ImZoneHeader` 承载——
  //   它是对 `PageHeader` 的**同一原语封装**（eyebrow 固定「协作」、claim 必填），故"有页头"的判据
  //   同时认这两者（认的是"用了标准页头原语"，不是放宽到"随便什么标题都算"）。
  const hasHeader = (src: string): boolean => src.includes('PageHeader') || src.includes('ImZoneHeader');
  const withHeader = pageFiles.filter((f) => hasHeader(fs.readFileSync(path.join(pagesDir, f), 'utf-8')));
  // 4 个**有意例外**：全屏流程（登录 / 首启三步 / 偏好向导）与任务详情（页头即任务自身标题+动作栏）。
  const INTENTIONAL = ['LoginPage.tsx', 'SetupPage.tsx', 'PreferencesWizardPage.tsx', 'TaskDetailPage.tsx'];
  const missing = pageFiles.filter((f) => !withHeader.includes(f));
  eq(missing.filter((f) => !INTENTIONAL.includes(f)), [], 'S1b-1 除四个有意例外外，每页都有 PageHeader', `有 ${withHeader.length}/${pageFiles.length}`);
  ok(withHeader.length >= 25, 'S1b-2 覆盖 ≥25/29', `实测 ${withHeader.length}/${pageFiles.length}`);
  const claims = withHeader.map((f) => fs.readFileSync(path.join(pagesDir, f), 'utf-8'));
  // claim 允许字面量，也允许表达式（既有 10 页用 `claim={dashClaim}` 这类派生文案）。
  ok(claims.every((c) => /claim=(\{[^}]{4,}\}|"[^"]{8,}")/.test(c)), 'S1b-3 每处 claim 都写了（字面量或非空表达式）');
  ok(claims.every((c) => !/claim="[^"]*(管理|设置|列表)$/.test(c)), 'S1b-4 claim 不是"模块名 + 管理/设置"这类占位词');
  const badge = withHeader.every((f) => {
    const s = fs.readFileSync(path.join(pagesDir, f), 'utf-8');
    // 直接写 `eyebrow="…"`、写表达式 `eyebrow={…}`（S2 起任务详情眉题取项目名），
    // 或经 `ImZoneHeader`（其内部固定 `eyebrow="协作"`）——都属"眉题在位"（属性在位，不看取值形态）。
    return /eyebrow=("|\{)/.test(s) || s.includes('ImZoneHeader');
  });
  ok(badge, 'S1b-5 eyebrow 眉题都在（三段式不是两段）');

  console.log('\n【S1-c】RSI-1 两类确定性信号生产者');
  const NOW = Date.parse('2026-11-27T12:00:00Z');
  const sqlAt = (msAgo: number): string => new Date(NOW - msAgo).toISOString().slice(0, 19).replace('T', ' ');
  const mk = (): DatabaseSync => {
    const d = new DatabaseSync(':memory:');
    d.exec(`
      CREATE TABLE wa_tasks (id TEXT PRIMARY KEY, context_json TEXT, quality_score REAL, updated_at TEXT);
      CREATE TABLE wa_settings (key TEXT PRIMARY KEY, value TEXT);
    `);
    ensureSelfEvolveTable(d as never);
    return d;
  };
  const seedAcc = (d: DatabaseSync, n: number, criterion: string): void => {
    for (let i = 0; i < n; i++) {
      d.prepare('INSERT INTO wa_tasks (id, context_json, updated_at) VALUES (?,?,?)')
        .run(`a${i}`, JSON.stringify({ acceptance_check: { failed: [{ criterion }] } }), sqlAt(3_600_000));
    }
  };
  const pendingCount = (d: DatabaseSync, target: string): number =>
    Number((d.prepare("SELECT COUNT(*) AS c FROM wa_self_evolve_proposals WHERE target = ? AND status = 'pending'").get(target) as { c: number }).c);

  const d1 = mk();
  seedAcc(d1, 19, '产出文件 X 存在且含四章');
  const r19 = generateAcceptanceFailureProposals(d1 as never, { now: NOW });
  eq(r19.created.length, 0, 'RSI-1a 19 条同类验收失败 ⇒ 不立规');
  ok(r19.skipped.some((x) => x.reason === 'below_threshold'), 'RSI-1b 低于阈值如实记');
  d1.prepare('INSERT INTO wa_tasks (id, context_json, updated_at) VALUES (?,?,?)')
    .run('a19', JSON.stringify({ acceptance_check: { failed: [{ criterion: '产出文件 X 存在且含四章' }] } }), sqlAt(3_600_000));
  const r20 = generateAcceptanceFailureProposals(d1 as never, { now: NOW });
  eq(r20.created.length, 1, 'RSI-1c 20 条 ⇒ 恰立 1 条');
  const accTarget = `self_rules.acceptance_${(r20.created[0] as { key: string }).key ? '' : ''}`;
  const tgt = (d1.prepare("SELECT target FROM wa_self_evolve_proposals WHERE status='pending' LIMIT 1").get() as { target: string }).target;
  ok(/^self_rules\.acceptance_[0-9a-f]{8}$/.test(tgt), 'RSI-1d target 形态 self_rules.acceptance_<hash8>', tgt);
  eq(pendingCount(d1, tgt), 1, 'RSI-1e 同 target 只有 1 条 pending');
  const r20b = generateAcceptanceFailureProposals(d1 as never, { now: NOW });
  eq(r20b.created.length, 0, 'RSI-1f 二次扫描不重复投（去重生效）');
  eq(pendingCount(d1, tgt), 1, 'RSI-1g 去重后仍只有 1 条');

  const d2 = mk();
  const seedQ = (d: DatabaseSync, n: number, from = 0): void => {
    for (let i = from; i < from + n; i++) {
      d.prepare('INSERT INTO wa_tasks (id, context_json, quality_score, updated_at) VALUES (?,?,?,?)')
        .run(`q${i}`, '{}', 45, sqlAt(3_600_000));
    }
  };
  seedQ(d2, 19);
  eq(generateQualityLowProposals(d2 as never, { now: NOW }).created.length, 0, 'RSI-1h 19 次低质量收口 ⇒ 不立规');
  seedQ(d2, 1, 19);
  eq(generateQualityLowProposals(d2 as never, { now: NOW }).created.length, 1, 'RSI-1i 20 次 ⇒ 立 1 条');
  eq(generateQualityLowProposals(d2 as never, { now: NOW }).created.length, 0, 'RSI-1j 二次扫描去重');
  ok(pendingCount(d2, 'self_rules.quality_low') === 1, 'RSI-1k quality_low 板上一行');

  const scanSrc = fs.readFileSync(path.join(root, 'apps/worker-ant-desktop/src/main/core/self-evolve-scan.ts'), 'utf-8');
  ok((scanSrc.includes('acceptance_fail') && scanSrc.includes('quality_low')), 'RSI-1l 两类信号名在源码里各至少一处');
  const jobSrc = fs.readFileSync(path.join(root, 'apps/worker-ant-desktop/src/main/core/jobs/index.ts'), 'utf-8');
  ok(jobSrc.includes('generateAcceptanceFailureProposals') && jobSrc.includes('generateQualityLowProposals'), 'RSI-1m 6h 作业已接两类新生产者');

  console.log('\n【S1-c】DSP-1 配岗派生收敛（第一/二步：抽出+收敛，行为等价）');
  const mainAbs = (rel: string): string => path.join(root, 'apps/worker-ant-desktop/src/main', rel);
  const walkTs = (dir: string, out: string[] = []): string[] => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p2 = path.join(dir, e.name);
      if (e.isDirectory()) walkTs(p2, out);
      else if (e.name.endsWith('.ts')) out.push(p2);
    }
    return out;
  };
  const mainFiles = walkTs(mainAbs(''));
  const stripAll = (f: string): string => stripKeepingLines(fs.readFileSync(f, 'utf-8')).join('\n');
  const callerSites = mainFiles.filter((f) => !f.endsWith('/positions.ts'))
    .reduce((n, f) => n + (stripAll(f).match(/resolveDispatchPosition\(/g) ?? []).length, 0);
  ok(callerSites >= 8, 'DSP-1a 建单路全部改指统一派生口（≥8 处调用）', `实测 ${callerSites} 处`);
  const posSrc = stripAll(mainAbs('core/positions.ts'));
  const legacy = (posSrc.match(/deriveTaskPosition\(/g) ?? []).length;
  ok(legacy <= 2, 'DSP-1b `deriveTaskPosition` 退居内部实现（仅定义 + 唯一内部调用）', `实测 ${legacy} 处`);
  // 第三步落地后判据随之升级：统一口必须**同时**读采纳开关并把"建议"与"应用"分开返回。
  ok(/export function resolveDispatchPosition\(/.test(posSrc)
    && posSrc.includes("readBoolSettingDefaultOff(db as never, 'position.auto_apply_top')")
    && /suggested: suggestion, applied: false/.test(posSrc)
    && /applied: true/.test(posSrc),
    'DSP-1c 统一口读采纳开关（缺省关）：关 ⇒ 只给建议不写岗位，开 ⇒ 与旧行为一致');

  // DSP-1 第三步：采纳开关**缺省关**
  const gateDb = (value?: string): DatabaseSync => {
    const d = new DatabaseSync(':memory:');
    d.exec('CREATE TABLE wa_settings (key TEXT PRIMARY KEY, value TEXT)');
    if (value !== undefined) d.prepare("INSERT INTO wa_settings (key,value) VALUES ('position.auto_apply_top',?)").run(value);
    return d;
  };
  eq(isAutoApplyTopEnabled(gateDb() as never), false, 'DSP-1d 未设 ⇒ 缺省**关**（只给建议，不改世界）');
  eq(isAutoApplyTopEnabled(gateDb('1') as never), true, 'DSP-1e 显式打开 ⇒ 采纳');
  eq(isAutoApplyTopEnabled(gateDb('0') as never), false, 'DSP-1f 显式关闭 ⇒ 不采纳');
  ok(BOOL_SETTING_KEYS.includes('position.auto_apply_top'), 'DSP-1g 开关进白名单（设置页可点，不是只读死键）');

  console.log('\n【S2】DSP-3 落因由（不命中必有 reason）');
  const posSrcD3 = strip(path.join(root, 'apps/worker-ant-desktop/src/main/core/positions.ts'));
  ok(posSrcD3.includes("source: 'suggested_not_applied', reason: 'auto_apply_off'"), 'DSP-3a 开关关 ⇒ 因由 auto_apply_off');
  ok(posSrcD3.includes("hadCandidates ? 'below_margin' : 'no_candidate'"), 'DSP-3b 无建议 ⇒ below_margin / no_candidate 二分');
  ok(posSrcD3.includes("'fallback_parent'"), 'DSP-3c 回落父岗位有具名来源');
  const decD3 = strip(path.join(root, 'apps/worker-ant-desktop/src/main/core/task-decompose.ts'));
  ok(decD3.includes('source: resolvedPos.fallback.source, reason: resolvedPos.fallback.reason'),
    'DSP-3d 拆解落行把因由写进 position_match（不再只有"命中"才写）');

  console.log('\n【S2】UI-6 可及性：图标按钮必须有可读名');
  {
    // 判据改写（见 §十五）：只对**纯图标按钮**要求 aria-label。
    //   给有可见文字的按钮硬加 aria-label 是**错误实践**——它会覆盖可见文字，让屏幕阅读器念的和眼睛看到的不是一个词。
    // zx_20261128_2 B1：旧判据用 `/<button\b([^>]*)>/`，会在 `onClick={() =>` 的 `=>` 处截断属性，
    //   把 167 个纯图标按钮只数出 29 个 ⇒ 假绿。改用 `scanButtons`（引号/花括号深度感知），
    //   分母必须覆盖到任务行内动作与通知铃关闭这类真实标本。
    let iconOnly = 0; let labeled = 0;
    const samples: Record<string, number> = {};
    for (const f of files) {
      const rel = path.relative(root, f);
      for (const b of scanButtons(read(f))) {
        if (!b.isIconOnly) continue;
        iconOnly += 1;
        samples[rel] = (samples[rel] ?? 0) + 1;
        if (b.hasAria) labeled += 1;
      }
    }
    ok(iconOnly > 100, 'UI6-1 扫描面覆盖全仓纯图标按钮（不再只 29 个）', `实测 ${iconOnly} 个`);
    ok((samples['apps/worker-ant-desktop/renderer/src/pages/TasksPage.tsx'] ?? 0) >= 10,
      'UI6-1b 任务行内动作按钮在分母里（旧扫描器漏掉的标本）',
      `TasksPage ${samples['apps/worker-ant-desktop/renderer/src/pages/TasksPage.tsx'] ?? 0} 个`);
    ok((samples['apps/worker-ant-desktop/renderer/src/components/NotificationBell.tsx'] ?? 0) >= 2,
      'UI6-1c 通知铃关闭按钮在分母里', `NotificationBell ${samples['apps/worker-ant-desktop/renderer/src/components/NotificationBell.tsx'] ?? 0} 个`);
    ok(labeled === iconOnly, 'UI6-2 纯图标按钮可读名 100%（一个不漏）', `${labeled}/${iconOnly}`);
  }

  console.log('\n【S2】UI-4 行内可读性（判据①/②，见 §十六）');
  {
    const tp = read(R('pages/TasksPage.tsx')).split('\n');
    const maxLen = tp.reduce((m, l) => Math.max(m, l.length), 0);
    ok(maxLen < 800, 'UI4-1 TasksPage 单行 < 800 字符（按**字符**计，不是字节）', `实测最长 ${maxLen}`);
    const maxBadge = tp.reduce((m, l) => Math.max(m, l.split('text-micro').length - 1), 0);
    ok(maxBadge <= 3, 'UI4-2 行内 text-micro 密度 ≤3（② 的近似判据）', `实测 ${maxBadge}`);
  }

  {
    const dash = read(R('pages/DashboardPage.tsx'));
    const legacy = (dash.match(/bg-(green|amber|rose|cyan|emerald)-100/g) ?? []).length;
    eq(legacy, 0, 'UI4-3 DashboardPage 不再自写五套色板（收敛到 token 类）');
  }

  console.log('\n【S2】RSI-2 / RSI-3 候选提案落库口与回归门命令校验');
  {
    const se = await import('../apps/worker-ant-desktop/src/main/core/self-evolve.js');
    const sp = await import('../apps/worker-ant-desktop/src/main/core/self-evolve-propose.js');
    const d = new DatabaseSync(':memory:');
    d.exec('CREATE TABLE wa_settings (key TEXT PRIMARY KEY, value TEXT)');
    se.ensureSelfEvolveTable(d as never);

    // RSI-2：红线在**写库之前**拦；只落 pending；同 target 去重
    const r1 = sp.recordCandidateProposals(d as never, [
      { kind: 'rule', target: 'apps/worker-ant-desktop/src/main/core/positions.ts', text: 'x' },
      { kind: 'rule', target: 'scripts/rr_evil.ts', text: 'x' },
      { kind: 'rule', target: 'self_rules.model_candidate_demo', text: '候选规则' },
      { kind: 'rule', target: 'self_rules.model_candidate_demo', text: '重复的同一条' },
    ]);
    eq(r1.rejected.map((x) => x.reason).filter((x) => x === 'source_mutation_forbidden').length, 2, 'RSI2-1 源码树目标（apps/ 与 scripts/）**写库前**即被拒');
    eq(r1.created.length, 1, 'RSI2-2 合法候选恰写一条');
    eq(r1.skipped.length, 1, 'RSI2-3 同 target 已有 pending ⇒ 跳过（去重）');
    eq(r1.rejected.length, 2, 'RSI2-4 被拒的如实回传，不静默丢');
    const rows = d.prepare('SELECT status, target, payload_json FROM wa_self_evolve_proposals').all() as Array<{ status: string; target: string; payload_json: string }>;
    ok(rows.every((r) => r.status === 'pending'), 'RSI2-5 落库状态**只可能是 pending**（无自动应用）');
    ok(rows.every((r) => !/^(apps|scripts|packages|\.github)\//.test(r.target)), 'RSI2-6 库内没有源码树目标');
    ok(fs.readFileSync(path.join(root, 'apps/worker-ant-desktop/src/main/core/self-evolve-propose.ts'), 'utf-8').includes('assertProposalTargetAllowed('),
      'RSI2-7 新生成器显式调用红线守卫（不依赖下游）');

    // RSI-3：verify_cmds 只认 rr 脚本
    eq(se.sanitizeVerifyCmds(['scripts/rr_x.ts', 'rr_y.ts', 'pnpm test', 'vitest run', 'scripts/helper.ts', 42]),
      ['scripts/rr_x.ts', 'scripts/rr_y.ts'], 'RSI3-1 只留 rr 脚本名（其余一律丢弃）');
    const rec = se.recordProposal(d as never, { kind: 'rule', target: 'self_rules.verify_demo', payload: { text: 't' }, verifyCmds: ['scripts/rr_zx_20261127_10.ts'] });
    ok(rec.ok, 'RSI3-2 带验证命令的提案可写入');
    const pj = d.prepare("SELECT payload_json FROM wa_self_evolve_proposals WHERE target='self_rules.verify_demo'").get() as { payload_json: string };
    eq(JSON.parse(pj.payload_json).verify_cmds, ['scripts/rr_zx_20261127_10.ts'], 'RSI3-3 verify_cmds 确实进了 payload');
    const seSrc = fs.readFileSync(path.join(root, 'apps/worker-ant-desktop/src/main/core/self-evolve.ts'), 'utf-8');
    ok((seSrc.match(/verify_cmds/g) ?? []).length >= 1, 'RSI3-4 self-evolve 里出现 verify_cmds');
    const banned = ['pnpm typecheck', 'pnpm test', 'vitest'].reduce((n, k) => n + (seSrc.split(k).length - 1), 0);
    eq(banned, 0, 'RSI3-5 Q4 守住：不放行任何非 rr 命令');
  }

    // RSI-3 后半：应用后回归门（注入假 runner，不真跑子进程）
    const se3 = await import('../apps/worker-ant-desktop/src/main/core/self-evolve.js');
    const d3 = new DatabaseSync(':memory:');
    d3.exec('CREATE TABLE wa_settings (key TEXT PRIMARY KEY, value TEXT, updated_at TEXT)');
    se3.ensureSelfEvolveTable(d3 as never);
    d3.prepare("INSERT INTO wa_settings (key,value) VALUES ('agent.self_rules','[]') ON CONFLICT(key) DO UPDATE SET value='[]'").run();
    const mkApplied = (target: string, cmds: string[]): string => {
      const rec = se3.recordProposal(d3 as never, { kind: 'rule', target, payload: { text: `验证门夹具：${target}` }, verifyCmds: cmds });
      if (!rec.ok) throw new Error(rec.reason);
      const dec = se3.decideProposal(d3 as never, { id: rec.id, decision: 'approve', by: 'rr' });
      if (!dec.ok) throw new Error(String(dec.reason ?? 'approve failed'));
      return rec.id;
    };
    const okId = mkApplied('self_rules.verify_ok', ['scripts/rr_zx_20261127_10.ts']);
    const okRes = await se3.verifyAppliedProposal(d3 as never, okId, async () => ({ ok: true }));
    eq([okRes.ok, okRes.status], [true, 'applied'], 'RSI3-6 回归门通过 ⇒ 保持 applied');
    const badId = mkApplied('self_rules.verify_bad', ['scripts/rr_zx_99990101.ts']);
    const badRes = await se3.verifyAppliedProposal(d3 as never, badId, async () => ({ ok: false, failedCmd: 'scripts/rr_zx_99990101.ts', tail: '2 failed' }));
    eq([badRes.ok, badRes.status], [false, 'rolled_back'], 'RSI3-7 回归门失败 ⇒ rolled_back');
    const badRow = d3.prepare('SELECT status, apply_result FROM wa_self_evolve_proposals WHERE id = ?').get(badId) as { status: string; apply_result: string };
    eq(badRow.status, 'rolled_back', 'RSI3-8 库里确为 rolled_back');
    ok(badRow.apply_result.includes('scripts/rr_zx_99990101.ts'), 'RSI3-9 apply_result 写明**失败的脚本名**', badRow.apply_result.slice(0, 80));
    ok(badRow.apply_result.includes('2 failed'), 'RSI3-10 apply_result 带失败摘要');
    // zx_20261208_1 S4：语义收紧——没绑校验命令 ⇒ `unverified`（已生效但无可复核证据），**不再当作通过**。
    //   旧断言「视为通过」= 「没东西可跑就报绿」，正是本轮要消灭的假通过；这里钉新真源（更强，非放宽）。
    const plainId = mkApplied('self_rules.verify_none', []);
    const plainRes = await se3.verifyAppliedProposal(d3 as never, plainId, async () => ({ ok: false, failedCmd: 'x' }));
    eq([plainRes.ok, plainRes.status], [false, 'unverified'], 'RSI3-11 没绑回归门 ⇒ unverified（不制造假通过）');

  console.log('\n【S3】DSP-2 实测可靠性进打分（双尺）');
  {
    const pos = await import('../apps/worker-ant-desktop/src/main/core/positions.js');
    const d = new DatabaseSync(':memory:');
    d.exec(pos.POSITIONS_DDL);
    d.exec(`CREATE TABLE IF NOT EXISTS wa_tasks (id TEXT PRIMARY KEY, position_id TEXT, status TEXT, context_json TEXT);`);
    const insP = d.prepare("INSERT INTO wa_positions (id,name,category,description,rules_json,skills_json,enabled) VALUES (?,?,?,?,?,?,1)");
    insP.run('experienced', '老手', 'tech', '代码 修复 测试', JSON.stringify(['代码 修复 测试']), '[]');
    insP.run('fresh', '新手', 'tech', '代码 修复 测试', JSON.stringify(['代码 修复 测试']), '[]');
    const insPP = d.prepare("INSERT INTO wa_project_positions (position_id, project_id, enabled) VALUES (?,?,1)");
    insPP.run('experienced', 'p1'); insPP.run('fresh', 'p1');
    const insT = d.prepare("INSERT INTO wa_tasks (id, position_id, status, context_json) VALUES (?,?,?,?)");
    for (let i = 0; i < 4; i++) insT.run(`e${i}`, 'experienced', 'completed', JSON.stringify({ acceptance_check: { verified: true } }));

    eq(pos.positionReliability(d as never, 'experienced'), { value: 1, passed: 4, completed: 4 }, 'DSP2-1 可靠性 = 验收通过率（4/4）');
    eq(pos.positionReliability(d as never, 'fresh'), { value: 0, passed: 0, completed: 0 }, 'DSP2-2 无样本 ⇒ 0（不编 0.5）');
    const sug = pos.suggestPositionsForTask(d as never, { projectId: 'p1', title: '代码 修复 测试', description: '' });
    eq(sug[0]?.positionId, 'experienced', 'DSP2-3 词元覆盖相同 ⇒ **有实绩者胜出**');
    ok(!!sug[0]?.reliability && sug[0].reliability.value === 1, 'DSP2-4 建议对象带 reliability 字段');
    ok(sug[0]!.score > sug[1]!.score, 'DSP2-5 排序确实被可靠性拉开', `${sug[0]!.score} vs ${sug[1]!.score}`);
    const posSrc = read(path.join(root, 'apps/worker-ant-desktop/src/main/core/positions.ts'));
    ok((posSrc.match(/reliability/g) ?? []).length >= 1, 'DSP2-6 positions.ts 里出现 reliability');
    ok(/POSITION_AUTO_MATCH_MIN_SCORE\s*=\s*0\.25/.test(posSrc) && /POSITION_AUTO_MATCH_MARGIN\s*=\s*0\.08/.test(posSrc),
      'DSP2-7 三道闸常量未被下调（0.25 / 0.08 原样）');
  }

  console.log('\n【S3】DSP-4 形态→类目可配（≥4 条 + 多岗按可靠性决胜）');
  {
    const pos = await import('../apps/worker-ant-desktop/src/main/core/positions.js');
    ok(pos.FORM_POSITION_RULES.length >= 4, 'DSP4-1 形态规则表 ≥4 条', `实测 ${pos.FORM_POSITION_RULES.length}`);
    eq(pos.canonicalCategory('analyze'), 'analysis', 'DSP4-2 别写 analyze 归一为 analysis');
    eq(pos.canonicalCategory('文档'), 'docs', 'DSP4-3 中文类目名归一');

    const d = new DatabaseSync(':memory:');
    d.exec(pos.POSITIONS_DDL);
    d.exec('CREATE TABLE IF NOT EXISTS wa_tasks (id TEXT PRIMARY KEY, position_id TEXT, status TEXT, context_json TEXT);');
    // 同类目两个岗位：一个有实绩、一个没有
    d.prepare("INSERT INTO wa_positions (id,name,category,enabled) VALUES ('tw_a','文档甲','docs',1)").run();
    d.prepare("INSERT INTO wa_positions (id,name,category,enabled) VALUES ('tw_b','文档乙','docs',1)").run();
    d.prepare("INSERT INTO wa_project_positions (position_id, project_id, enabled) VALUES ('tw_a','p1',1)").run();
    d.prepare("INSERT INTO wa_project_positions (position_id, project_id, enabled) VALUES ('tw_b','p1',1)").run();
    const ins = d.prepare("INSERT INTO wa_tasks (id, position_id, status, context_json) VALUES (?,?,?,?)");
    for (let i = 0; i < 3; i++) ins.run(`tb${i}`, 'tw_b', 'completed', JSON.stringify({ acceptance_check: { verified: true } }));
    eq(pos.chooseFormFallbackPosition(d as never, 'p1', '撰写总方案与排期')?.positionId, 'tw_b', 'DSP4-4 同类目多岗 ⇒ **有实绩者胜出**（不再是"多岗就不猜"）');

    // 唯一岗位（自定义类目）⇒ 直接兜底
    const d2 = new DatabaseSync(':memory:');
    d2.exec(pos.POSITIONS_DDL);
    d2.exec('CREATE TABLE IF NOT EXISTS wa_tasks (id TEXT PRIMARY KEY, position_id TEXT, status TEXT, context_json TEXT);');
    d2.prepare("INSERT INTO wa_positions (id,name,category,enabled) VALUES ('only_docs','唯一文档岗','文档',1)").run();
    d2.prepare("INSERT INTO wa_project_positions (position_id, project_id, enabled) VALUES ('only_docs','p1',1)").run();
    eq(pos.chooseFormFallbackPosition(d2 as never, 'p1', '撰写总方案与排期')?.positionId, 'only_docs', 'DSP4-5 自定义类目名（文档）也能兜到唯一岗位');

    // 打平 ⇒ 仍不猜
    const d3 = new DatabaseSync(':memory:');
    d3.exec(pos.POSITIONS_DDL);
    d3.exec('CREATE TABLE IF NOT EXISTS wa_tasks (id TEXT PRIMARY KEY, position_id TEXT, status TEXT, context_json TEXT);');
    d3.prepare("INSERT INTO wa_positions (id,name,category,enabled) VALUES ('t1x','甲','docs',1)").run();
    d3.prepare("INSERT INTO wa_positions (id,name,category,enabled) VALUES ('t2x','乙','docs',1)").run();
    d3.prepare("INSERT INTO wa_project_positions (position_id, project_id, enabled) VALUES ('t1x','p1',1)").run();
    d3.prepare("INSERT INTO wa_project_positions (position_id, project_id, enabled) VALUES ('t2x','p1',1)").run();
    eq(pos.chooseFormFallbackPosition(d3 as never, 'p1', '撰写总方案与排期'), null, 'DSP4-6 多岗但无实绩/打平 ⇒ 仍不猜');
  }

  console.log('\n【S3】DSP-5 岗位并发：缺省等于项目并发');
  {
    const ta = await import('../apps/worker-ant-desktop/src/main/core/task-accounting.js');
    const d = new DatabaseSync(':memory:');
    d.exec(`
      CREATE TABLE wa_projects (id TEXT PRIMARY KEY, context_json TEXT);
      CREATE TABLE wa_tasks (id TEXT PRIMARY KEY, project_id TEXT, position_id TEXT, status TEXT);
      CREATE TABLE wa_settings (key TEXT PRIMARY KEY, value TEXT, updated_at TEXT);
    `);
    d.prepare("INSERT INTO wa_projects (id, context_json) VALUES ('p1','{}')").run();
    d.prepare("INSERT INTO wa_tasks (id, project_id, position_id, status) VALUES ('t1','p1','pos_a','executing')").run();
    // 判据①：未配岗位并发 ⇒ 与项目并发**同值**（零行为变更）
    eq(ta.resolvePositionConcurrency(d as never, 'p1', 'pos_a'), ta.resolveProjectConcurrency(d as never, 'p1'),
      'DSP5-1 未配 ⇒ 与项目并发同值（零行为变更）');
    eq(ta.resolvePositionConcurrency(d as never, 'p1', null), ta.resolveProjectConcurrency(d as never, 'p1'),
      'DSP5-2 无岗位 ⇒ 仍走项目并发');
    // 显式覆盖
    d.prepare("INSERT INTO wa_settings (key,value) VALUES ('position.concurrency.pos_a','1')").run();
    eq(ta.resolvePositionConcurrency(d as never, 'p1', 'pos_a').limit, 1, 'DSP5-3 岗位显式 =1 生效');
    d.prepare("UPDATE wa_settings SET value='0' WHERE key='position.concurrency.pos_a'").run();
    eq(ta.resolvePositionConcurrency(d as never, 'p1', 'pos_a').limit, Number.MAX_SAFE_INTEGER, 'DSP5-4 显式 0 = 不限');
    d.prepare("UPDATE wa_settings SET value='bad' WHERE key='position.concurrency.pos_a'").run();
    eq(ta.resolvePositionConcurrency(d as never, 'p1', 'pos_a').limit, ta.resolveProjectConcurrency(d as never, 'p1').limit,
      'DSP5-5 坏值 ⇒ 回落项目并发（不把项目卡死）');
  }

  console.log('\n【S3】RSI-5 记分卡：读不到 ≠ 0');
  {
    const sc = await import('../apps/worker-ant-desktop/src/main/core/scorecard.js');
    const d = new DatabaseSync(':memory:');
    d.exec(`
      CREATE TABLE wa_tasks (id TEXT PRIMARY KEY, title TEXT, status TEXT DEFAULT 'completed', quality_score REAL, context_json TEXT DEFAULT '{}');
      CREATE TABLE wa_task_runtime_evidence (id TEXT PRIMARY KEY, task_id TEXT, deny_reason TEXT, created_at TEXT);
      CREATE TABLE wa_self_healing_logs (id TEXT PRIMARY KEY, anomaly TEXT, action TEXT, outcome TEXT, created_at TEXT);
      CREATE TABLE wa_self_evolve_proposals (id TEXT PRIMARY KEY, kind TEXT, target TEXT, status TEXT, payload_json TEXT);
    `);
    const empty = sc.computeScorecard(d as never, { now: Date.parse('2026-11-27T12:00:00Z') });
    eq(empty.cells.length, 5, 'RSI5-1 五格齐全');
    const rateKeys = ['acceptance_first_pass', 'quality_median', 'healing_success'];
    ok(rateKeys.every((k) => empty.cells.find((c) => c.key === k)!.value === null),
      'RSI5-2 比率型（通过率/中位数/自愈率）零样本 ⇒ null（未采集）');
    ok(['denials_per_day', 'proposals'].every((k) => empty.cells.find((c) => c.key === k)!.value === 0),
      'RSI5-2b 计数型（拒绝/提案）读得到 ⇒ 真 0（不是未采集）');
    ok(empty.cells.filter((c) => c.value === null).every((c) => typeof c.reason === 'string' && c.reason.length > 0),
      'RSI5-3 每个未采集格都说明为什么');
    ok(empty.cells.filter((c) => c.value === null).every((c) => c.value !== 0), 'RSI5-4 未采集格绝不是 0（emptyMetric !== 0）');

    // 有数据 ⇒ 数值；且自愈成功率只认 healed
    d.prepare("INSERT INTO wa_tasks (id,title,quality_score,context_json) VALUES ('t1','甲',90,?)").run(JSON.stringify({ acceptance_check: { verified: true, passed_total: 3, criteria_total: 3 } }));
    d.prepare("INSERT INTO wa_tasks (id,title,quality_score,context_json) VALUES ('t2','乙',50,?)").run(JSON.stringify({ acceptance_check: { verified: true, passed_total: 1, criteria_total: 3 } }));
    d.prepare("INSERT INTO wa_self_healing_logs (id,anomaly,outcome,created_at) VALUES ('h1','x','healed','2026-11-27 10:00:00')").run();
    d.prepare("INSERT INTO wa_self_healing_logs (id,anomaly,outcome,created_at) VALUES ('h2','y','recorded','2026-11-27 10:00:00')").run();
    d.prepare("INSERT INTO wa_self_evolve_proposals (id,kind,target,status) VALUES ('p1','rule','self_rules.x','applied')").run();
    const filled = sc.computeScorecard(d as never, { now: Date.parse('2026-11-27T12:00:00Z') });
    const by = new Map(filled.cells.map((c) => [c.key, c]));
    eq(by.get('acceptance_first_pass')!.value, 50, 'RSI5-5 一次通过率 = 1/2 = 50%');
    eq(by.get('quality_median')!.value, 70, 'RSI5-6 质量中位数 = (90+50)/2 = 70');
    eq(by.get('healing_success')!.value, 50, 'RSI5-7 自愈成功率只认 healed（1/2）');
    eq(by.get('proposals')!.value, 1, 'RSI5-8 生效数 = 1');
    eq(by.get('denials_per_day')!.value, 0, 'RSI5-9 有表无记录 ⇒ 0（这是真 0，不是未采集）');
    ok(filled.cells.every((c) => Array.isArray(c.drill)), 'RSI5-10 每格都有 drill（可点回）');
  }

  {
    // RSI-5 界面侧：空态纪律 + 逐格可点回 + 通道接线
    const dash = read(R('pages/DashboardPage.tsx'));
    ok((dash.match(/未采集/g) ?? []).length >= 1, 'RSI5-11 界面写「未采集」（不写 0）');
    ok((dash.match(/navigate\(/g) ?? []).length >= 5, 'RSI5-12 逐格可点回（navigate ≥5）');
    ok(dash.includes("'metrics:scorecard'") && read(path.join(root, 'apps/worker-ant-desktop/src/main/ipc/admin.ipc.ts')).includes("'metrics:scorecard'"),
      'RSI5-13 渲染层与主进程走同一通道');
  }

  {
    // UI-4 实质：行内**可见**徽标 ≤3（其余进「更多」下拉）
    const tp = read(R('pages/TasksPage.tsx'));
    const start = tp.indexOf('flex items-center gap-2 mb-1 flex-wrap');
    const det = tp.indexOf('<details className="shrink-0 relative"', start);
    ok(start >= 0 && det > start, 'UI4-4 徽标容器与「更多」下拉都在');
    const visible = tp.slice(start, det);
    // zx_20261128_3 P4f（用户 2026-11-28 点名）：「前置」「成果」不再收进「更多」，移到行内常显。
    //   新口径 = 核心徽标 ≤3 + 成果 1 + 前置 ≤3；其余仍收在「更多」。
    const noDeliv = visible.replace(/\{summaryOn&&t\.status==='completed'[\s\S]*?<\/span>\}/, '');
    const coreBadges = (noDeliv.match(/<span[^>]*(rounded|px-1|text-micro)/g) ?? []).length;
    ok(coreBadges <= 3, 'UI4-5 行内**核心**徽标 ≤3（状态/岗位/诊断）', `实测 ${coreBadges} 个核心徽标 span`);
    ok(visible.includes('成果 {t.deliverable_count}'), 'UI4-5b 成果按用户要求常显（不再收进更多）');
    const preLinks = (visible.match(/title=\{`前置任务:/g) ?? []).length;
    ok(preLinks >= 1 && preLinks <= 3, 'UI4-5c 前置按用户要求常显且最多 3 条', `实测 ${preLinks} 条`);
    const hidden = tp.slice(det, tp.indexOf('</details>', det));
    ok((hidden.match(/<span/g) ?? []).length >= 8, 'UI4-6 其余徽标确实收进了「更多」', `收进 ${(hidden.match(/<span/g) ?? []).length} 个`);
  }

  {
    // DSP-5 调度侧：同岗不并发、不同岗互不影响（用谓词真跑真库状态）
    const ta = await import('../apps/worker-ant-desktop/src/main/core/task-accounting.js');
    const d = new DatabaseSync(':memory:');
    d.exec(`
      CREATE TABLE wa_projects (id TEXT PRIMARY KEY, context_json TEXT);
      CREATE TABLE wa_tasks (id TEXT PRIMARY KEY, project_id TEXT, position_id TEXT, status TEXT);
      CREATE TABLE wa_settings (key TEXT PRIMARY KEY, value TEXT, updated_at TEXT);
    `);
    d.prepare("INSERT INTO wa_projects (id, context_json) VALUES ('p1','{\"rhythm\":{\"maxConcurrency\":5}}')").run();
    d.prepare("INSERT INTO wa_settings (key,value) VALUES ('position.concurrency.pos_a','1')").run();
    d.prepare("INSERT INTO wa_tasks (id,project_id,position_id,status) VALUES ('r1','p1','pos_a','executing')").run();
    eq(ta.positionInFlight(d as never, 'p1', 'pos_a'), 1, 'DSP5b-1 岗位在办数 = 1');
    eq(ta.positionSlotOpen(d as never, 'p1', 'pos_a'), false, 'DSP5b-2 显式上限 1 已占 ⇒ 同岗不再起（不同时跑两件）');
    eq(ta.positionSlotOpen(d as never, 'p1', 'pos_b'), true, 'DSP5b-3 **不同岗**仍可起（互不影响）');
    eq(ta.positionSlotOpen(d as never, 'p1', ''), true, 'DSP5b-4 无岗位任务不设限（归项目并发）');
    eq(ta.positionSlotOpen(d as never, 'p1', 'pos_a', 0), false, 'DSP5b-5 本批已选也计入（同批两件不会都过）');
    // 未配岗位并发 ⇒ 随项目并发（5 - 1 = 4 个空位）
    d.prepare("INSERT INTO wa_tasks (id,project_id,position_id,status) VALUES ('r2','p1','pos_c','executing')").run();
    eq(ta.positionSlotOpen(d as never, 'p1', 'pos_c'), true, 'DSP5b-6 未配 ⇒ 随项目并发（未满即可起）');
    const sch = strip(path.join(root, 'apps/worker-ant-desktop/src/main/core/task-scheduler.ts'));
    ok(sch.includes('positionSlotOpen(this.db, proj.id, posId') && sch.includes('posSelected'),
      'DSP5b-7 调度选批真的接了岗位并发（含本批去重计数）');
  }

  console.log('\n【S3】RSI-4 skill 提案：可产、可应用、可回滚');
  {
    const se = await import('../apps/worker-ant-desktop/src/main/core/self-evolve.js');
    const sp = await import('../apps/worker-ant-desktop/src/main/core/self-evolve-propose.js');
    const d = new DatabaseSync(':memory:');
    d.exec(`
      CREATE TABLE wa_settings (key TEXT PRIMARY KEY, value TEXT, updated_at TEXT);
      CREATE TABLE wa_skills (id TEXT PRIMARY KEY, name TEXT UNIQUE NOT NULL, description TEXT DEFAULT '', category TEXT DEFAULT 'custom', enabled INTEGER DEFAULT 1, version INTEGER DEFAULT 1, config TEXT DEFAULT '{}', created_at TEXT, updated_at TEXT, project_id TEXT, status TEXT DEFAULT 'draft');
    `);
    se.ensureSelfEvolveTable(d as never);
    const rec = sp.recordCandidateProposals(d as never, [{ kind: 'skill', target: 'self_skills.demo_skill', text: '演示', note: '夹具' }]);
    eq(rec.created.length, 1, 'RSI4-1 skill 候选可落 pending');
    const pid = rec.created[0]!;
    // zx_20261204_8 S8：`recordCandidateProposals` 产的提案 `counter_required = 1` ⇒ **批准必须带合格反例**
    //   （`assert:` / `err:` / `log:` / `grep:` 前缀 + 正文 ≥8 字）。S9 统一回归：夹具按**新契约**给反例，
    //   断言判据一字未放宽（批准仍须真落 draft、仍须可真回滚、同名冲突仍须如实失败）。
    const COUNTER = 'assert: 批准后 wa_skills 仍为空 ⇒ 说明应用器没落库';
    const dec = se.decideProposal(d as never, { id: pid, decision: 'approve', by: 'rr', counterEvidence: COUNTER });
    eq([dec.ok, dec.status], [true, 'applied'], 'RSI4-2 批准后 applied（不再是"尚无应用器"）');
    const sk = d.prepare("SELECT id, status, enabled, category FROM wa_skills").all() as Array<{ id: string; status: string; enabled: number; category: string }>;
    eq([sk.length, sk[0]?.status, sk[0]?.enabled, sk[0]?.category], [1, 'draft', 0, 'self_evolve'], 'RSI4-3 落成 draft 且**未启用**');
    const rb = se.decideProposal(d as never, { id: pid, decision: 'rollback', by: 'rr' });
    eq([rb.ok, rb.status], [true, 'rolled_back'], 'RSI4-4 可回滚');
    eq((d.prepare('SELECT COUNT(*) AS c FROM wa_skills').get() as { c: number }).c, 0, 'RSI4-5 回滚删掉那条 draft（不动同名既有技能）');

    // 同名冲突 ⇒ 如实失败、不覆盖既有（同样带上反例：让失败**只能**来自同名冲突，而不是反例闸）
    d.prepare("INSERT INTO wa_skills (id,name,status,enabled) VALUES ('keep','同名技能','completed',1)").run();
    const rec2 = sp.recordCandidateProposals(d as never, [{ kind: 'skill', target: 'self_skills.demo2', text: '同名技能' }]);
    const dec2 = se.decideProposal(d as never, { id: rec2.created[0]!, decision: 'approve', by: 'rr', counterEvidence: COUNTER });
    eq(dec2.ok, false, 'RSI4-6 同名冲突 ⇒ 不覆盖既有（如实失败）');
    ok(String(dec2.reason ?? '').startsWith('apply_failed'),
      'RSI4-6b 失败因由是应用器（同名冲突），不是反例闸（否则 RSI4-6 会因错的理由变绿）');
    eq((d.prepare("SELECT status FROM wa_skills WHERE id='keep'").get() as { status: string }).status, 'completed', 'RSI4-7 既有技能状态未被改动');
  }

  console.log('\n【S4】DSP-6 建议采纳闭环：账上可分');
  {
    const pos = await import('../apps/worker-ant-desktop/src/main/core/positions.js');
    const d = new DatabaseSync(':memory:');
    d.exec("CREATE TABLE wa_tasks (id TEXT PRIMARY KEY, project_id TEXT, position_id TEXT, context_json TEXT DEFAULT '{}', updated_at TEXT)");
    d.prepare("INSERT INTO wa_tasks (id, project_id, context_json) VALUES ('t1','p1',?)").run(JSON.stringify({ parent_task_id: 'p0', dispatch_requirements: { x: 1 } }));
    const r = pos.adoptPositionSuggestion(d as never, { taskId: 't1', positionId: 'pos_x' });
    eq(r.ok, true, 'DSP6-1 采纳写口可用');
    const row = d.prepare("SELECT position_id, context_json FROM wa_tasks WHERE id='t1'").get() as { position_id: string; context_json: string };
    const ctx = JSON.parse(row.context_json);
    eq(row.position_id, 'pos_x', 'DSP6-2 写入了 position_id');
    eq(ctx.position_source, 'auto_matched', 'DSP6-3 来源=auto_matched（与引擎自动配岗同词）');
    eq(ctx.position_match?.source, 'manual_adopt', 'DSP6-4 **账上可分**：position_match.source=manual_adopt');
    ok(ctx.parent_task_id === 'p0' && !!ctx.dispatch_requirements, 'DSP6-5 兄弟键原样保留（不整份覆写）');
    eq(pos.POSITION_MATCH_SOURCE_LABEL.manual_adopt, '自动匹配（人工采纳）', 'DSP6-6 人话名「自动匹配（人工采纳）」');
    const ipc = strip(path.join(root, 'apps/worker-ant-desktop/src/main/ipc/positions.ipc.ts'));
    ok(ipc.includes("'positions:adoptSuggestion'"), 'DSP6-7 IPC 通道在册');
    // 词表在零依赖模块（渲染层可引，不会白屏）+ 详情页真的展示了
    const lbl = await import('../apps/worker-ant-desktop/src/main/core/position-match-labels.js');
    eq(lbl.positionMatchSourceLabel('manual_adopt'), '自动匹配（人工采纳）', 'DSP6-9 零依赖词表可取');
    eq(lbl.positionMatchSourceLabel('unknown_x'), '', 'DSP6-10 未知来源 ⇒ 空串（不编名字）');
    // zx_20261128_2：建议面/来源逻辑抽进 hook（详情页行数棘轮），按符号重定向到新载体。
    const hook = read(R('components/task/usePositionSuggestion.ts'));
    const dc = read(R('components/task/TaskDepsCard.tsx'));
    ok(hook.includes('position-match-labels.js') && hook.includes('matchSourceLabel') && dc.includes('匹配：${matchSourceLabel}'),
      'DSP6-11 详情页经 hook 引零依赖词表并展示来源');
    // 更正：详情页本来就引了 `positions.js` 的 `TASK_POSITION_SOURCE_LABEL` 且渲染正常 ——
    //   "引它就白屏"的说法不成立。词表独立成零依赖模块的价值改为：**它自身不带任何 import**。
    const lblSrc = fs.readFileSync(path.join(root, 'apps/worker-ant-desktop/src/main/core/position-match-labels.ts'), 'utf-8');
    ok(!/^import /m.test(lblSrc), 'DSP6-12 词表模块自身零 import（可被任何一层安全引用）');
    eq(pos.adoptPositionSuggestion(d as never, { taskId: '', positionId: 'x' }).ok, false, 'DSP6-8 空入参 ⇒ 如实拒');
  }

  console.log('\n【S4】DSP-7 子岗 ≠ 父岗：不阻断、留证据');
  {
    const dec = strip(path.join(root, 'apps/worker-ant-desktop/src/main/core/task-decompose.ts'));
    ok(dec.includes('parent_diff: true') && dec.includes('parent_position_id: derivedPosition.positionId'),
      'DSP7-1 不一致时落账 parent_diff + 父岗 id');
    ok(/resolvedPos\.positionId !== derivedPosition\.positionId/.test(dec),
      'DSP7-2 判据是"子岗 ≠ 父岗"（不是"没继承"）');
    ok(dec.includes('text: `${t.title} ${t.description}`'),
      'DSP7-3 子任务岗位按**自身标题+描述**派生（以内容为准）');
    ok(!/if \(parentDiff\)[\s\S]{0,120}(return|throw|refusal)/.test(dec),
      'DSP7-4 不一致**不阻断**（没有早退/报错分支）');
    const lbl = await import('../apps/worker-ant-desktop/src/main/core/position-match-labels.js');
    ok(typeof lbl.positionMatchSourceLabel === 'function', 'DSP7-5 来源人话名可取（供界面"与父不同"提示）');
  }

  console.log('\n【S4】UI-8（最小项）：动效收敛');
  {
    const files2 = files.filter((f) => f.endsWith('.tsx'));
    const ping = countAll(files2, /animate-ping/g);
    eq(ping, 0, 'UI8-1 animate-ping 归零（改静态朱砂/环形强调，不再持续呼吸）');
    // zx_20261128_3 P3：原始色名已归零 ⇒ 旧类兜底层按计划**删除**；暗色改由 dark.css 的 token 承担。
    const darkCss = read(R('dark.css'));
    ok(darkCss.includes('html.wa-dark {') && !/html\.wa-dark \./.test(darkCss),
      'UI8-2 暗色旧类兼容层已退役、token 块仍在（删除前置=原始色名归零已达成）');
  }

  console.log('\n【Z】build pins');
  checkBuildPins(ok, { distDir: path.join(root, 'apps/worker-ant-desktop/dist') });

  console.log(`\n[${SELF}] ${pass} passed, ${fail} failed`);
  if (fail > 0) process.exit(1);
}

void main();
