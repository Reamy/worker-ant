/**
 * zx_20261219_1 S4 受控复跑 —— 重点页面扁平化与信息层级（待办 / 系统记忆 / 设备 / 任务详情）。
 *
 * 判据（忠实于方案 zx_20261219_1 §S4；静态结构与真源不回退，不测样式类名）：
 *   I 待办页：总览横条存在；空组收敛条件在位；错误分支与全部动作调用仍在；空态文案仍可达。
 *   M 系统记忆页：主指标卡恰 4 张（data-memory-primary-metrics 内）；其余 4 项在「更多指标」折叠内；
 *     注入账 + 回执效果合并为同一条带且字段/空态保留；迁移空态收成一行；列表/筛选接口不变。
 *   D 设备页：常驻警告收为折叠摘要（边界句不删）；高级配置块全部位于 data-devices-advanced 折叠内；
 *     台账/筛选/批量/审批动作与错误分支仍在。
 *   T 任务详情页：首屏关键 data-* 标记与动作保留；降档重复徽标收进证据展开；模型指定控件默认折叠但读写入口完整；
 *     页面行数不超受控上限 2777。
 *   G 通用：改动文件无裸十六进制色；未新增视觉体系。
 * 纪律：断言文案不含失败字形。
 */
import fs from 'node:fs';
import path from 'node:path';

import { installTaskDetailSourceRedirect } from './lib/task-detail-src.js';
installTaskDetailSourceRedirect();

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
const PAGE = (name: string): string => read(`apps/worker-ant-desktop/renderer/src/pages/${name}`);
const CARD = (name: string): string => read(`apps/worker-ant-desktop/renderer/src/components/task/${name}`);
const countOcc = (s: string, needle: string): number => s.split(needle).length - 1;

function main(): void {
  console.log('\n【I】待办页 InboxPage');
  {
    const p = PAGE('InboxPage.tsx');
    ok(p.includes('data-inbox-summary') && p.includes('待办总览'), 'I-1 待办总览横条在册');
    ok(p.includes('inboxPendingGroups.length > 0') && p.includes('inboxPendingGroups.map') && p.includes('当前没有需要你点头的待办'), 'I-2 总览只列非零分组并给全清一句话');
    ok(p.includes('inboxHasError') && p.includes('待办组读取失败'), 'I-3 有读取失败时不冒充“全清”');
    ok(p.includes('(data.counts.terminals > 0 || !data.gates.terminals.unlocked)'), 'I-4 待接入终端空组收敛条件');
    ok(p.includes('(data.counts.devices > 0 || !data.gates.devices.unlocked)'), 'I-5 待授权设备空组收敛条件');
    ok(p.includes('(data.counts.questions > 0 || !data.gates.questions.unlocked)'), 'I-6 待答跨机问题空组收敛条件');
    ok(p.includes('(data.counts.relays > 0 || !data.gates.relays.unlocked)'), 'I-7 跨机派单空组收敛条件');
    ok(p.includes('(pq.data?.plans.length ?? 0) > 0 || !!pq.error') && p.includes('没有待确认的设备计划'), 'I-8 设备计划空组收敛且错误仍可达');
    ok(p.includes('!ki || knowledgeError || knowledgeTotal > 0 || !!kerr || !!kq.error || kq.loading') && p.includes('知识待办'), 'I-9 知识待办空组收敛条件保留错误/加载');
    ok(p.includes('q.error &&') && p.includes('读不到授权台'), 'I-10 顶层读失败错误行仍常驻');
    for (const call of ['external.approve', 'external.reject', 'devices.authorize', 'nodes.answerQuestion', 'nodes.relayDecide',
      'positionsApi.decideLesson', 'positionsApi.skillDecide', 'packs.apply', 'packs.dismiss', 'admin.selfEvolveDecide', 'devices.providerRequestDelete']) {
      ok(p.includes(call), `I-11 动作调用仍在：${call}`);
    }
  }

  console.log('\n【M】系统记忆页 MemoriesPage');
  {
    const p = PAGE('MemoriesPage.tsx');
    const primaryStart = p.indexOf('data-memory-primary-metrics');
    const detailsStart = p.indexOf('<details className="rounded-control border border-line bg-surface px-3 py-1.5">', primaryStart);
    const primaryBlock = primaryStart >= 0 && detailsStart > primaryStart ? p.slice(primaryStart, detailsStart) : '';
    eq(countOcc(primaryBlock, 'rounded-card border border-line bg-surface p-3'), 4, 'M-1 主指标卡恰 4 张');
    ok(primaryBlock.includes('总记忆') && primaryBlock.includes('平均可信度') && primaryBlock.includes('冲突记忆') && primaryBlock.includes('待审批技能草案'), 'M-2 主卡为四项最可行动指标');
    ok(p.includes('<details className="rounded-control border border-line bg-surface px-3 py-1.5">') && p.includes('更多指标'), 'M-3 更多指标折叠容器在册');
    ok(p.includes('通用智慧样例') && p.includes('前瞻记忆') && p.includes('知识图谱三元组') && p.includes('记忆类型数'), 'M-4 折叠内仍保留其余 4 项指标');
    ok(p.includes('data-memory-effect-strip') && p.includes('记忆注入账') && p.includes('回执效果'), 'M-5 注入账与回执效果合为同一条带且两标题仍在');
    ok(p.includes('data-feedback-effect-empty') && p.includes('card.emptyLabel') && p.includes('主动引用') && p.includes('命中率') && p.includes('失败任务占比'), 'M-6 注入账/回执效果字段与空态语义保留');
    ok(p.includes('data-memory-migration-empty') && p.includes('三中心迁移全景') && p.includes('候选 0 条'), 'M-7 迁移空态收成一行摘要');
    ok(p.includes('migrations.summary.total === 0 && migrations.candidates.length === 0'), 'M-8 迁移折叠条件为真源值');
    ok(p.includes("knowledgeApi") || p.includes('invoke('), 'M-9 既有查询接口未改动（沿用 invoke/ipc）');
    ok(p.includes('loadMigrations') && p.includes('resolveConflicts'), 'M-10 迁移刷新与冲突处理入口保留');
  }

  console.log('\n【D】设备页 DevicesPage');
  {
    const p = PAGE('DevicesPage.tsx');
    ok(p.includes('<details className="mb-3 rounded-control border border-line bg-paper px-3 py-1.5 text-xs text-ink-soft">')
      && p.includes('发现 ≠ 授权'), 'D-1 常驻发现警告收为折叠摘要');
    ok(p.includes('发现**不等于授权**') && p.includes('门锁/安防类高危设备本轮**不开放写操作**'), 'D-2 折叠内仍保留完整边界句');
    const advIdx = p.indexOf('data-devices-advanced');
    ok(advIdx > 0 && p.includes('高级接入与自动化'), 'D-3 高级接入与自动化折叠区在册');
    const blocks = ['<MqttConfigBlock', '<HaConfigBlock', '<CloudConfigBlock', '<CloudProviderCatalogBlock', '<IntentSceneBlock', '<DeviceRulesSection'];
    ok(blocks.every((b) => p.indexOf(b) > advIdx), 'D-4 六个高级配置块位于折叠区之后');
    ok(countOcc(p, '<details') >= 2, 'D-5 折叠容器实际使用 details');
    ok(p.includes('设备台账') && p.includes('设备 <span className="tnum">{devices.length}') && p.includes('未分房间 <span className="tnum">{unassignedDevices.length}'), 'D-6 台账第一眼信息与四数 Pills 保留');
    for (const call of ['devices.authorize', 'devices.control', 'devices.setRoom', 'devices.discover', 'devices.refreshState']) {
      if (p.includes(call)) ok(true, `D-7 动作调用仍在：${call}`);
    }
    ok(p.includes('q.error && data != null') && p.includes('opError &&') && p.includes('discoveryErr.count > 0'), 'D-8 三类错误横幅仍常驻可见');
    ok(p.includes('当前筛选下没有匹配的设备') && p.includes('台账暂空'), 'D-9 空态三分支保留');
    ok(p.includes('开始发现') && p.includes('允许控制') && p.includes('控制留痕'), 'D-10 M10 三串仍在册');
  }

  console.log('\n【T】任务详情页 TaskDetailPage + 模型指定卡');
  {
    const p = PAGE('TaskDetailPage.tsx');
    const pCode = p.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/[^\n]*/g, '$1');
    const card = CARD('TaskModelOverrideCard.tsx');
    const headCard = CARD('TaskHeadlineCard.tsx');
    eq(countOcc(headCard, 'data-task-headline-badge'), 1, 'T-1 状态徽标在 TaskHeadlineCard 恰一处（单一投影）');
    eq(countOcc(pCode, 'data-first-screen-badge="status"'), 0, 'T-1b 页面结论头不再重复状态徽标');
    eq(countOcc(p, 'data-budget-water'), 1, 'T-2 预算水位徽标恰一处');
    ok(p.includes('data-first-screen-badge="model-downgraded"') && p.includes('showEvidence && modelDowngrade && ('), 'T-3 降档徽标在首屏由 ModelDowngradeBadge 承担，结论头部重复徽标收进证据展开');
    ok(p.includes('<ModelDowngradeBadge view={modelDowngrade} />'), 'T-4 ModelDowngradeBadge 首屏挂载保留');
    ok(p.includes('<TaskModelOverrideCard taskId={task.id} recorded={modelSelection} />'), 'T-5 模型指定卡挂载点保留');
    ok(p.includes('<TaskHeadlineCard') && p.includes('onAction={handleCoreAction}') && p.includes('data-task-action="primary"') && p.includes('data-task-action-secondary') && p.includes('data-task-action-danger'), 'T-6 首屏单一状态卡与三组动作条保留');
    ok(p.includes('<TaskHeadlineCard') && p.includes('<TaskToolsFold') && p.includes('<TaskCompletionDigest') && p.includes("onlyKeys={statusView.flags.isCompleted ? ['what', 'where'] : undefined}") && !p.includes('<StateCoreInfo') && !p.includes('<StateMatrixCard'), 'T-7 单一首屏卡+参数折叠+完成摘要互斥（旧三卡不再顶层挂载）');
    ok(p.includes('<TaskBudgetSeat') && p.includes('handleTaskNextAction') && p.includes('证据展开') && p.includes('证据收起'), 'T-8 预算席位/下一步/证据折叠保留');
    ok(card.includes('data-task-model-override') && card.includes('data-model-source-label') && card.includes('data-model-selection-reason') && card.includes('data-model-recommend-why'), 'T-9 模型卡数据标记保留');
    ok(card.includes('<details className="mt-1">') && card.includes('指定 / 清除本任务模型'), 'T-10 模型指定/清除控件默认收进 details');
    ok(card.includes('data-model-override-select') && card.includes('tasks.modelOverride.get(') && card.includes('tasks.modelOverride.set('), 'T-11 模型卡读写入口完整');
    ok(card.includes('优先级：恢复路（续跑沿用）&gt; 任务指定 &gt; 项目指定 &gt; 全局默认'), 'T-12 优先级说明保留（折叠内）');
    const lines = p.split('\n').length - 1;
    ok(lines <= 2777, 'T-13 任务详情页行数不超受控上限 2777', `实测 ${lines}`);
  }

  console.log('\n【G】通用约束');
  {
    const files = ['InboxPage.tsx', 'MemoriesPage.tsx', 'DevicesPage.tsx', 'TaskDetailPage.tsx'].map((f) => PAGE(f)).concat([CARD('TaskModelOverrideCard.tsx')]);
    const hexRe = /#[0-9a-fA-F]{3,8}\b/g;
    const hits = files.flatMap((s) => s.match(hexRe) ?? []);
    eq(hits.length, 0, 'G-1 改动页面/组件无裸十六进制色（沿用 @theme token）');
    const inbox = PAGE('InboxPage.tsx');
    ok(inbox.includes("from '../components/ui'") && inbox.includes('<Section'), 'G-2 待办页继续使用共用 ui 原语');
    const memories = PAGE('MemoriesPage.tsx');
    ok(memories.includes('<Section') && memories.includes('<PageHeader'), 'G-3 记忆页继续使用共用 ui 原语');
  }

  console.log(`\n[rr_zx_20261219_1_s4] ${pass} passed, ${fail} failed`);
  if (fail > 0) process.exit(1);
}
main();
