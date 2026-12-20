/**
 * zx_20261220_1 S5 受控复跑 —— 任务详情首屏单一投影（main/core/task-headline.ts）。
 *
 * 判据：
 *   H 六态字段集：键唯一/标签唯一/≤7 行/状态归一 11 值；未知态 null；
 *   D 去重与词表：运行态进度/预算水位/模型各一处；暂停态唯一「暂停原因」且无「暂停因由」；失败态唯一失败原因；
 *   F 事实保真：缺数据写「未采集」不补 0；质量双栏/效率撞墙/归档原因/子任务/注入等取值正确；
 *   C 覆盖性：旧两套 STATE_FIELD_KEYS（17 键）+ STATE_CORE_INFO（12 键）全部能映射到新投影或显式归段；
 *   K 静态：纯函数无 electron/fs/db、旧模块导出未删、facts 归一不另立词表。
 * 纪律：断言文案不含失败字形；不依赖真实墙钟；零网络。
 */
import fs from 'node:fs';
import path from 'node:path';
import {
  HEADLINE_FIELD_LABEL,
  HEADLINE_FIELDS,
  HEADLINE_MAX_FIELDS,
  LEGACY_KEY_PLACEMENT,
  buildTaskHeadline,
  type HeadlineBucket,
  type TaskHeadlineInput,
} from '../apps/worker-ant-desktop/src/main/core/task-headline.js';
import { STATE_FIELD_KEYS } from '../apps/worker-ant-desktop/src/main/core/state-matrix.js';
import { STATE_CORE_INFO } from '../apps/worker-ant-desktop/renderer/src/lib/state-core-info.js';
import type { FirstScreenAnswer } from '../apps/worker-ant-desktop/src/main/core/task-first-screen.js';
import { buildTaskHeadlineView } from '../apps/worker-ant-desktop/renderer/src/lib/task-headline-facts.js';

let pass = 0;
let fail = 0;
function ok(cond: boolean, label: string, detail?: string): void {
  if (cond) { pass++; console.log(`  PASS ${label}${detail ? ` — ${detail}` : ''}`); }
  else { fail++; console.error(`  FAIL ${label}${detail ? ` — ${detail}` : ''}`); }
}
function eq<T>(got: T, want: T, label: string): void {
  ok(got === want, label, `got=${JSON.stringify(got)} want=${JSON.stringify(want)}`);
}

const root = path.join(__dirname, '..');
const read = (rel: string): string => fs.readFileSync(path.join(root, rel), 'utf-8');
const stripComments = (src: string): string => src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/[^\n]*/g, '$1');

const fsBase = (over: Partial<FirstScreenAnswer> = {}): FirstScreenAnswer => ({
  what: { text: '修复登录超时', evidence: '任务描述' },
  where: { text: '进行中' },
  needYou: { text: '不需要你动手，正在跑', tone: 'calm' },
  spend: { elapsedMs: null, tokens: null, elapsedText: null, costText: null },
  yield: { deliverables: null, filesChanged: null, deliverablesText: null, filesChangedText: null },
  unknown: [],
  ...over,
});

const baseInput = (status: string, over: Partial<TaskHeadlineInput> = {}): TaskHeadlineInput => ({
  status,
  firstScreen: fsBase(),
  goalInfo: { goal: '让登录在 token 过期后自动刷新' },
  depInfo: { total: 0, state: 'met', remaining: 0 },
  effBudgetTok: 200000,
  taskEstimate: { basedOn: 5, tokens: 120000, steps: 60 },
  liveStatus: { step: 12 },
  stepsLedger: { used: 34, estimate: 60 },
  familyChildren: [],
  injectionSummary: [],
  curRatio: 0.4,
  pause: null,
  completionQuality: null,
  completionEngine: null,
  delivs: [],
  failureReason: null,
  modelText: 'deepseek/v4',
  efficiency: null,
  archiveReason: null,
  conclusion: null,
  nextAction: { key: 'task.running', tone: 'calm', headline: '正在执行', action: { label: '查看进度', id: 'open_task' as never } },
  ...over,
});

function fieldsOf(status: string, over: Partial<TaskHeadlineInput> = {}) {
  const v = buildTaskHeadline(baseInput(status, over));
  if (!v) throw new Error(`headline null for ${status}`);
  return v;
}

function main(): void {
  console.log('\n【H】六态字段集与状态归一');
  {
    const mapper: Array<[string, HeadlineBucket]> = [
      ['pending', 'pending'], ['planning', 'running'], ['preparing', 'running'], ['investigating', 'running'],
      ['executing', 'running'], ['running', 'running'], ['paused', 'paused'], ['stabilizing', 'paused'],
      ['completed', 'completed'], ['archived', 'archived'], ['failed', 'failed'],
    ];
    for (const [status, bucket] of mapper) {
      const v = buildTaskHeadline(baseInput(status));
      ok(v?.bucket === bucket, `H-1 状态 ${status} → 桶 ${bucket}`);
    }
    ok(buildTaskHeadline(baseInput('unknown-status')) === null, 'H-2 未知状态 ⇒ null（整卡不渲染）');
    ok(buildTaskHeadline({ ...baseInput('pending'), status: '' }) === null, 'H-3 空状态 ⇒ null');

    const buckets: HeadlineBucket[] = ['pending', 'running', 'paused', 'completed', 'failed', 'archived'];
    for (const b of buckets) {
      const sampleStatus = b === 'running' ? 'executing' : b;
      const v = fieldsOf(sampleStatus, {
        completionQuality: b === 'completed' ? { score: 95, via: 'finalize_task', goal_achieved: true } : null,
        completionEngine: b === 'completed' ? { score: 80, via: 'engine_recompute' } : null,
        delivs: [{ name: 'pr.diff', is_primary: 1, acceptance_verified: 1 }],
        efficiency: b === 'completed' ? { stepsUsed: 50, ratio: 1.2 } : null,
      });
      const keys = v.fields.map((f) => f.key);
      ok(keys.length === HEADLINE_FIELDS[b].length && keys.length <= HEADLINE_MAX_FIELDS && keys.length >= 1, `H-4 ${b} 字段数 ${keys.length} ≤7`);
      ok(new Set(keys).size === keys.length, `H-5 ${b} 字段键唯一`);
      ok(keys.join(',') === HEADLINE_FIELDS[b].join(','), `H-6 ${b} 字段序与 HEADLINE_FIELDS 一致`);
      const labels = v.fields.map((f) => f.label);
      ok(new Set(labels).size === labels.length, `H-7 ${b} 字段标签唯一`);
      ok(v.fields.every((f) => HEADLINE_FIELD_LABEL[f.key] === f.label), `H-8 ${b} 标签全部取自词表`);
      ok(v.fields.every((f) => f.known || f.text === '未采集'), `H-9 ${b} 未知值恒为「未采集」`);
    }
    ok(Object.keys(HEADLINE_FIELD_LABEL).length === new Set(Object.values(HEADLINE_FIELDS).flat()).size, 'H-10 词表与字段集合一一覆盖');
  }

  console.log('\n【D】去重、词表与动作');
  {
    const run = fieldsOf('executing', {
      injectionSummary: [{ source: 'memory', tokens: 300 }, { source: 'user_preference', tokens: 120 }],
      curRatio: 0.55, familyChildren: [{ status: 'executing', title: '子任务甲' }],
    });
    const labels = run.fields.map((f) => f.label);
    eq(labels.filter((l) => l === '进度').length, 1, 'D-1 运行态恰一处「进度」');
    ok(labels.filter((l) => /步数/.test(l)).length === 0, 'D-2 运行态不再出现第二处「步数」字段');
    eq(labels.filter((l) => /预算水位/.test(l)).length, 1, 'D-3 运行态恰一处「预算水位」（并入注入行）');
    eq(labels.filter((l) => l === '模型').length, 1, 'D-4 运行态恰一处「模型」');
    const prog = run.fields.find((f) => f.key === 'progress')!;
    ok(prog.text.includes('第 12 步') && prog.text.includes('本轮已走 34 步') && prog.text.includes('估算 60 步'), 'D-5 进度行含实时步/已走/估算');
    const inj = run.fields.find((f) => f.key === 'injectionBudget')!;
    ok(inj.text.includes('注入 420 token') && inj.text.includes('预算水位 55%') && inj.text.includes('上限 200000 token'), 'D-6 注入与预算水位合一行');
    ok(run.fields.find((f) => f.key === 'runningChildren')!.text.includes('「子任务甲」在跑'), 'D-7 在途子任务报名字');
    ok(run.fields.find((f) => f.key === 'needYou')!.action?.id === 'adjustBudget', 'D-8 运行态 needYou 行动作=调预算');

    const paused = fieldsOf('paused', {
      firstScreen: fsBase({ needYou: { text: '被卡住：质量分低于闸值', tone: 'warn', reason: 'quality_below_bar' } }),
      pause: { code: 'quality_below_bar', note: '请核验后恢复', awaitingInput: false, autoResume: { due: true, grants: 1, limit: 3 } },
    });
    const plabels = paused.fields.map((f) => f.label);
    eq(plabels.filter((l) => l === '暂停原因').length, 1, 'D-9 暂停态恰一处「暂停原因」');
    ok(!plabels.includes('暂停因由') && !paused.fields.some((f) => f.text.includes('暂停因由')), 'D-10 不再出现「暂停因由」');
    const pr = paused.fields.find((f) => f.key === 'pauseReason')!;
    ok(pr.text.includes('请核验后恢复') && pr.text.includes('将自动续跑'), 'D-11 暂停原因行合并附注与自动续跑');
    ok(paused.fields.find((f) => f.key === 'nextStep')!.text.includes('恢复'), 'D-12 暂停态下一步给恢复入口');
    ok(paused.fields.find((f) => f.key === 'nextStep')!.action?.id === 'resume', 'D-13 暂停态下一步动作=恢复');

    const failed = fieldsOf('failed', {
      firstSource: undefined,
      failureReason: 'provider timeout after retries',
    } as Partial<TaskHeadlineInput>);
    const flabels = failed.fields.map((f) => f.label);
    eq(flabels.filter((l) => l === '失败原因').length, 1, 'D-14 失败态恰一处「失败原因」');
    ok(failed.fields.find((f) => f.key === 'failureReason')!.text.includes('provider timeout'), 'D-15 失败原因原文截显');
    ok(failed.fields.find((f) => f.key === 'retryPath')!.text.includes('恢复（保留对话）'), 'D-16 重试路径在册');
    ok(failed.fields.find((f) => f.key === 'needYou')!.action?.id === 'resume', 'D-17 失败态 needYou 行动作=恢复');

    const pending = fieldsOf('pending');
    ok(pending.fields.find((f) => f.key === 'goal')!.text.includes('自动刷新'), 'D-18 pending 目标行');
    ok(pending.fields.find((f) => f.key === 'deps')!.text.includes('无未完成前置'), 'D-19 pending 依赖行');
    ok(pending.fields.find((f) => f.key === 'budget')!.text.includes('上限 200000 token') && pending.fields.find((f) => f.key === 'budget')!.text.includes('预估 120000 token'), 'D-20 pending 预算与预估');
    ok(pending.fields.find((f) => f.key === 'nextStep')!.action?.id === 'openMilestones', 'D-21 pending 下一步动作=看里程碑');
  }

  console.log('\n【F】事实保真与缺失不编');
  {
    const bare = fieldsOf('running', {
      firstScreen: fsBase({ what: { text: '未采集' }, where: { text: '未采集' }, needYou: { text: '未采集', tone: 'calm' } }),
      liveStatus: null, stepsLedger: null, injectionSummary: [], curRatio: null, effBudgetTok: null,
      familyChildren: null, modelText: null,
    });
    const byKey = Object.fromEntries(bare.fields.map((f) => [f.key, f]));
    ok(!byKey.what.known && byKey.what.text === '未采集', 'F-1 三问缺值写未采集');
    ok(!byKey.progress.known && byKey.progress.text === '未采集', 'F-2 无步数数据写未采集（不补 0）');
    ok(!byKey.injectionBudget.known && byKey.injectionBudget.text === '未采集', 'F-3 无注入/水位写未采集');
    ok(!byKey.model.known && byKey.model.text === '未采集', 'F-4 无模型写未采集');
    ok(byKey.runningChildren.known && byKey.runningChildren.text === '无子任务', 'F-5 子任务空列表如实说无子任务');

    const comp = fieldsOf('completed', {
      firstScreen: fsBase({ where: { text: '已完成' }, needYou: { text: '不需要你动手，已经完成', tone: 'calm' } }),
      completionQuality: { score: 95, via: 'finalize_task', goal_achieved: false, premature: true, goal_evidence: 'acceptance_passed' },
      completionEngine: { score: 78, via: 'engine_recompute' },
      delivs: [{ name: 'pr-123 修复登录超时', is_primary: 1, acceptance_verified: 1 }, { name: 'other', is_primary: 0 }],
      efficiency: { stepsUsed: 107, ratio: 1.95, waste: { wastedSteps: 16, denied: 5, tool_error: 2, build_failed: 1, repeat_call: 8 } },
      conclusion: '已完成登录超时修复并提交 PR',
    });
    const c = Object.fromEntries(comp.fields.map((f) => [f.key, f]));
    ok(c.quality.text.includes('自评 95') && c.quality.text.includes('复算 78') && c.quality.text.includes('差 17'), 'F-6 完成质量双栏同源（自评 95/复算 78/差 17）');
    ok(c.deliverable.text.includes('pr-123 修复登录超时') && c.deliverable.text.includes('已验收'), 'F-7 产出物（主成果+验收印）');
    ok(c.goalVerdict.text === '验收已过·被迫收尾', 'F-8 目标达成如实说被迫收尾');
    ok(c.efficiency.text.includes('步数 107') && c.efficiency.text.includes('1.95×') && c.efficiency.text.includes('撞墙 16 步') && c.efficiency.text.includes('拒绝 5'), 'F-9 效率行含步数/倍率/撞墙明细');
    ok(c.conclusion.text.includes('提交 PR'), 'F-10 结论行');

    const oldComp = fieldsOf('completed', {
      completionQuality: { score: 80, via: 'finalize_task' },
      delivs: [],
      efficiency: null,
    });
    const oc = Object.fromEntries(oldComp.fields.map((f) => [f.key, f]));
    ok(!oc.efficiency.known && oc.efficiency.text === '未采集', 'F-11 旧任务无效率账写未采集（不编 0）');
    ok(oc.quality.text.includes('复算未采集') && !/复算 \d/.test(oc.quality.text), 'F-12 旧任务无引擎复算如实写「复算未采集」（不造复算分）');
    ok(!oc.deliverable.known && oc.deliverable.text === '未采集', 'F-13 无产出物写未采集');

    const arch = fieldsOf('archived', { archiveReason: '' });
    const a = Object.fromEntries(arch.fields.map((f) => [f.key, f]));
    ok(arch.bucket === 'archived' && a.archiveReason.text === '未填写理由', 'F-14 archived 独立桶且空原因写未填写理由');
    ok(arch.fields.length === 3, 'F-15 archived 仅 3 行');

    const v1 = buildTaskHeadline(baseInput('executing'));
    const v2 = buildTaskHeadline(baseInput('executing'));
    ok(JSON.stringify(v1) === JSON.stringify(v2), 'F-16 同输入两次构建深相等（确定性）');
    const tools = fieldsOf('executing', { modelText: 'm-1', curRatio: 0.4, effBudgetTok: 1000 }).tools;
    ok(tools.modelText === 'm-1' && tools.budgetText?.includes('上限 1000 token') && tools.waterText?.includes('水位 40%'), 'F-17 运行参数折叠区摘要同源');
  }

  console.log('\n【C】旧两套状态表覆盖性对账');
  {
    const legacyKeys = new Set<string>();
    for (const keys of Object.values(STATE_FIELD_KEYS)) for (const k of keys) legacyKeys.add(String(k));
    for (const items of Object.values(STATE_CORE_INFO)) for (const it of items) legacyKeys.add(it.key);
    const missing = [...legacyKeys].filter((k) => !(k in LEGACY_KEY_PLACEMENT));
    ok(missing.length === 0, 'C-1 旧状态表全部键都有新落点', missing.join(','));
    const validTargets = new Set<string>([...Object.values(HEADLINE_FIELD_LABEL), 'stage']);
    const bad = Object.entries(LEGACY_KEY_PLACEMENT).filter(([, v]) => !(v === 'stage' || Object.prototype.hasOwnProperty.call(HEADLINE_FIELD_LABEL, v)));
    ok(bad.length === 0, 'C-2 映射目标全是合法新字段或 stage', JSON.stringify(bad));
    ok(LEGACY_KEY_PLACEMENT.budgetWater === 'injectionBudget' && LEGACY_KEY_PLACEMENT.steps === 'progress', 'C-3 重复旧键收口到单一行（budgetWater→injectionBudget, steps→progress）');
    ok(!validTargets.has('暂停因由'), 'C-4 词表不存在「暂停因由」');
  }

  console.log('\n【K】静态接线与兼容');
  {
    const src = stripComments(read('apps/worker-ant-desktop/src/main/core/task-headline.ts'));
    ok(!/from ['"]electron['"]/.test(src) && !/node:fs|node:sqlite|better-sqlite3/.test(src), 'K-1 task-headline 零 electron/fs/db（纯函数）');
    ok(!/Date\.now|new Date\(/.test(src), 'K-2 不依赖墙钟');
    ok(src.includes('export function buildTaskHeadline') && src.includes('HEADLINE_FIELDS') && src.includes('HEADLINE_FIELD_LABEL'), 'K-3 导出投影/字段表/标签词表');
    ok(!src.includes('暂停因由'), 'K-4 源码无旧词「暂停因由」');
    const facts = read('apps/worker-ant-desktop/renderer/src/lib/task-headline-facts.ts');
    ok(facts.includes('buildTaskHeadline') && facts.includes('buildTaskHeadlineView'), 'K-5 renderer 归一模块只调 main 投影');
    ok(!/const\s+[A-Z_]*LABEL\s*=/.test(facts), 'K-6 归一模块不另立词表');
    const sm = read('apps/worker-ant-desktop/src/main/core/state-matrix.ts');
    ok(sm.includes('export function decideStateMatrix'), 'K-7 旧 state-matrix 兼容导出仍在');
    const sci = read('apps/worker-ant-desktop/renderer/src/lib/state-core-info.ts');
    ok(sci.includes('export function buildStateCoreInfo') && sci.includes('STATE_CORE_INFO'), 'K-8 旧 state-core-info 兼容导出仍在');
    const helper = buildTaskHeadlineView({
      status: 'executing', firstScreen: fsBase(), liveStatus: { step: 3 }, stepsLedger: { used: 5, estimate: 20 },
      familyChildren: [], injectionSummary: [], curRatio: 0.2, effBudgetTok: 1000, modelText: 'm',
    });
    ok(helper?.bucket === 'running' && helper.fields.find((f) => f.key === 'progress')?.text.includes('第 3 步'), 'K-9 facts 归一 ↔ main 投影一致');
    ok(buildTaskHeadlineView({ status: 'nope', firstScreen: fsBase() }) === null, 'K-10 facts 未知态透传 null');
  }

  console.log(`\n[rr_zx_20261220_1_s5] ${pass} passed, ${fail} failed`);
  if (fail > 0) process.exit(1);
}

main();
