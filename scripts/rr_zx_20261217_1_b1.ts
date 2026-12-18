/**
 * zx_20261217_1 B1 受控回归：形态 / 能力 / 选型失败链修复（修 M-22）。
 *
 * 覆盖（全部直跑生产真实现；每项两只标本）：
 *   G1 能力派生：ui/design 无媒体**不含 vision**（vision 只在 hasMedia 时追加；硬需只在有图时成立）
 *   G2 判型关键词：描述含「不造新交互框架」的代码修复任务**不再**判 ui；真 UI 标本仍判 ui；design 仍判 design
 *   G3 选型硬需纠偏：在用模型缺硬需能力时，改用能力满足的备用/原首选（落 `[选型·纠偏]`，pinned 记 applied=false）；
 *      无能力满足候选 ⇒ 仍按 capabilityGateMessage 如实抛，并落 `[选型建议]` 可行动下一步
 *   G4 里程碑复位：失败任务关联的 doing 里程碑复位 pending（只动 implemented_by_task_id=本任务 且 doing）；
 *      recordExecutionFailure 失败分支已接线
 */
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { checkBuildPins, stripKeepingLines } from './lib/rr-pins.js';
import {
  ARCHETYPE_EXTRA_CAPABILITIES,
  deriveModelCapabilities,
} from '../apps/worker-ant-desktop/src/main/core/model-request.js';
import { classifyArchetypeDetailed } from '../apps/worker-ant-desktop/src/main/core/task-archetype.js';
import {
  assessCapabilityGate,
  capabilityGateMessage,
} from '../apps/worker-ant-desktop/src/main/core/model-request.js';
import { selectModelForTask } from '../apps/worker-ant-desktop/src/main/core/exec-model-select.js';
import { revertMilestoneDoingForTask } from '../apps/worker-ant-desktop/src/main/core/task-accounting.js';

let pass = 0;
let fail = 0;
function ok(cond: boolean, label: string, detail?: string): void {
  if (cond) { pass++; console.log(`  ok ${label}${detail ? ` — ${detail}` : ''}`); }
  else { fail++; console.error(`  FAIL ${label}${detail ? ` — ${detail}` : ''}`); }
}
const eq = (actual: unknown, expect: unknown, label: string): void =>
  ok(JSON.stringify(actual) === JSON.stringify(expect), label, `${JSON.stringify(actual)} vs ${JSON.stringify(expect)}`);

const ROOT = path.join(__dirname, '..');
const readCode = (rel: string): string =>
  stripKeepingLines(fs.readFileSync(path.join(ROOT, rel), 'utf-8')).join('\n');

type AnyDb = import('better-sqlite3').Database;
const SCHEMA = `
CREATE TABLE wa_settings (key TEXT PRIMARY KEY, value TEXT DEFAULT '');
CREATE TABLE wa_projects (id TEXT PRIMARY KEY, name TEXT, description TEXT DEFAULT '', status TEXT DEFAULT 'active',
  owner_id TEXT, created_at TEXT DEFAULT (datetime('now')), updated_at TEXT DEFAULT (datetime('now')));
CREATE TABLE wa_tasks (id TEXT PRIMARY KEY, project_id TEXT REFERENCES wa_projects(id), parent_task_id TEXT DEFAULT '',
  title TEXT DEFAULT '', description TEXT DEFAULT '', status TEXT DEFAULT 'pending', priority INTEGER DEFAULT 0,
  context_json TEXT DEFAULT '{}', depends_on TEXT DEFAULT '', source TEXT DEFAULT 'test',
  acceptance_criteria TEXT DEFAULT '', quality_score REAL, aggregate_version INTEGER DEFAULT 0,
  created_at TEXT DEFAULT (datetime('now')), updated_at TEXT DEFAULT (datetime('now')));
CREATE TABLE wa_task_conversations (id TEXT PRIMARY KEY, task_id TEXT REFERENCES wa_tasks(id), role TEXT NOT NULL,
  content TEXT DEFAULT '', tool_calls TEXT, token_count INTEGER DEFAULT 0,
  created_at TEXT DEFAULT (datetime('now')));
`;
function mkdb(): AnyDb {
  const d = new DatabaseSync(':memory:');
  d.exec(SCHEMA);
  d.exec('PRAGMA foreign_keys = ON');
  return d as unknown as AnyDb;
}
const convsOf = (db: AnyDb, taskId: string): string[] =>
  (db.prepare('SELECT content FROM wa_task_conversations WHERE task_id = ? ORDER BY rowid').all(taskId) as Array<{ content: string }>)
    .map((r) => r.content);

const CAPABLE_SAME = {
  id: 'm-fb', model_name: 'good-fb', url: 'http://127.0.0.1:2', api_key: 'k2',
  max_output_tokens: 4096, context_window: 128_000,
  input_price_per_1k: 0, output_price_per_1k: 0,
  capabilities: ['chat', 'function-calling'],
  capabilityMatch: 'full',
};
const selPayload = (o: Record<string, unknown> = {}): Record<string, unknown> => ({
  id: 'm-primary', model_name: 'bad-pro', url: 'http://127.0.0.1:1', api_key: 'k1',
  max_output_tokens: 4096, context_window: 128_000,
  input_price_per_1k: 0, output_price_per_1k: 0,
  capabilities: ['chat', 'function-calling'],
  capabilityMatch: 'full',
  sameProviderFallback: null, crossProviderFallback: null, fallback: null, ...o,
});

function groupG1(): void {
  console.log('\n【G1】能力派生：ui/design 无媒体不含 vision；hasMedia 才追加');
  eq(deriveModelCapabilities('ui'), ['chat', 'function-calling', 'ui'], 'G1-1 ui 无媒体需求 = chat,function-calling,ui（不含 vision）');
  eq(deriveModelCapabilities('ui', { hasMedia: true }), ['chat', 'function-calling', 'ui', 'vision'], 'G1-2 ui + hasMedia 追加 vision');
  eq(deriveModelCapabilities('design'), ['chat', 'function-calling', 'design'], 'G1-3 design 无媒体不含 vision');
  eq(deriveModelCapabilities('design', { hasMedia: true }), ['chat', 'function-calling', 'design', 'vision'], 'G1-4 design + hasMedia 追加 vision');
  ok(ARCHETYPE_EXTRA_CAPABILITIES.ui.join(',') === 'ui' && ARCHETYPE_EXTRA_CAPABILITIES.design.join(',') === 'design',
    'G1-5 ARCHETYPE_EXTRA_CAPABILITIES 表不再无条件含 vision', `ui=${String(ARCHETYPE_EXTRA_CAPABILITIES.ui)} design=${String(ARCHETYPE_EXTRA_CAPABILITIES.design)}`);
  // 反证：有图的 ui 任务仍因 vision 在 hard 档而被硬需闸拦住（vision 没降软）
  const mediaUi = assessCapabilityGate(deriveModelCapabilities('ui', { hasMedia: true }), { capabilities: ['chat', 'function-calling', 'ui'] });
  eq(mediaUi.hardMissing, ['vision'], 'G1-6 反证：带图 ui 任务缺 vision ⇒ hardMissing=[vision]（有图仍硬）');
}

function groupG2(): void {
  console.log('\n【G2】判型关键词收紧：交互框架不判 ui；真界面交互仍判 ui');
  const codeFix = 'S6 多选 ask_user 全链路修复（修 M-05） 目标：让 ask_user({multiSelect:true}) 在任务详情可复选组合、一次回复；不改单选既有行为与问答语义；不造新交互框架。改动落点：renderer/src/pages/TaskDetailPage.tsx 与 core/agent-executor.ts。';
  const decCode = classifyArchetypeDetailed(codeFix);
  ok(decCode.archetype !== 'ui', `G2-1 ★代码修复题面含「交互框架」不再判 ui`, `${decCode.archetype}（${decCode.source}: ${decCode.reason}）`);
  ok(!deriveModelCapabilities(decCode.archetype).includes('vision'), 'G2-2 该题面派生能力不含 vision', deriveModelCapabilities(decCode.archetype).join(','));

  const uiText = '任务详情页模型 chip 悬停反馈交互优化 给任务详情页的模型 chip 增加悬停高亮与点击反馈，补齐键盘操作与焦点态；验收：悬停 150ms 内出现明细，Tab 可聚焦、Enter 可展开。';
  const decUi = classifyArchetypeDetailed(uiText);
  ok(decUi.archetype === 'ui', `G2-3 正例：悬停/点击反馈/键盘操作题面仍判 ui`, `${decUi.archetype}（${decUi.source}: ${decUi.reason}）`);
  ok(!deriveModelCapabilities(decUi.archetype).includes('vision'), 'G2-4 裸 ui 形态（无媒体）不要求 vision', deriveModelCapabilities(decUi.archetype).join(','));

  const designText = '后台配色与版式视觉规范评审 统一后台的配色与版式，评审这套界面的视觉层级与留白，输出视觉规范。';
  const decDesign = classifyArchetypeDetailed(designText);
  ok(decDesign.archetype === 'design', `G2-5 正例：配色/版式题面仍判 design`, `${decDesign.archetype}（${decDesign.source}: ${decDesign.reason}）`);
}

async function groupG3(): Promise<void> {
  console.log('\n【G3】选型硬需纠偏（真跑 selectModelForTask）');
  const realFetch = globalThis.fetch;
  // 所有端点探活通过，避免可用性换路干扰本组（本组测能力纠偏）
  globalThis.fetch = (async () => ({
    ok: true, status: 200, json: async () => ({ data: [] }), text: async () => '',
  } as unknown as Response)) as unknown as typeof fetch;
  try {
    // ① 正例：pinned 默认模型缺硬需（function-calling）→ 纠偏到同 provider 备用能力满足模型
    {
      const db = mkdb();
      db.prepare("INSERT INTO wa_projects (id, name) VALUES ('p-b1', 'b1')").run();
      db.prepare("INSERT INTO wa_tasks (id, project_id, status) VALUES ('t-b1-1', 'p-b1', 'executing')").run();
      db.prepare("INSERT INTO wa_settings (key, value) VALUES ('model.default_model', 'bad-pro')").run();
      const r = await selectModelForTask({
        db: db as never, taskId: 't-b1-1', projectId: 'p-b1',
        taskCtxJson: '{}',
        ansClient: {
          getOptimalModel: async () => selPayload({
            capabilities: ['chat'], // 缺硬需 function-calling
            sameProviderFallback: CAPABLE_SAME,
          }) as never,
        },
        archetype: 'conversation' as never, modelStrategy: 'balanced', strategySource: 'default',
      });
      ok(!('stopped' in r), 'G3-1 正例：选型完成未被硬需闸拦死');
      const caps = (r as { modelCapabilities?: string[] }).modelCapabilities ?? [];
      ok(caps.includes('function-calling'), 'G3-2 纠偏到能力满足的模型（实得含 function-calling）', caps.join(','));
      const ms = (r as { modelSelection?: { model?: string; pinned?: { applied?: boolean } } }).modelSelection ?? {};
      ok(ms.model === 'good-fb', 'G3-3 落定 model = good-fb（能力纠偏后）', String(ms.model));
      ok(ms.pinned?.applied === false, 'G3-4 pinned 记 applied=false（默认 bad-pro 未沿用）', JSON.stringify(ms.pinned));
      const conv = convsOf(db, 't-b1-1');
      ok(conv.some((c) => c.startsWith('[选型·纠偏]') && c.includes('good-fb')), 'G3-5 会话落 [选型·纠偏] 行', conv.find((c) => c.startsWith('[选型·纠偏]')) ?? '(无)');
    }
    // ② 反例：无能力满足候选 ⇒ 仍如实抛 capabilityGateMessage + 落 [选型建议]
    {
      const db = mkdb();
      db.prepare("INSERT INTO wa_projects (id, name) VALUES ('p-b1', 'b1')").run();
      db.prepare("INSERT INTO wa_tasks (id, project_id, status) VALUES ('t-b1-2', 'p-b1', 'executing')").run();
      let thrown = '';
      try {
        await selectModelForTask({
          db: db as never, taskId: 't-b1-2', projectId: 'p-b1', taskCtxJson: '{}',
          ansClient: { getOptimalModel: async () => selPayload({ capabilities: ['chat'] }) as never },
          archetype: 'conversation' as never, modelStrategy: 'balanced', strategySource: 'default',
        });
      } catch (e) { thrown = (e as Error).message; }
      eq(thrown, capabilityGateMessage({
        demand: ['chat', 'function-calling'], got: ['chat'], hardMissing: ['function-calling'], modelName: 'bad-pro',
      }), 'G3-6 反例：无候选仍如实抛（逐字同 capabilityGateMessage）');
      const conv = convsOf(db, 't-b1-2');
      ok(conv.some((c) => c.startsWith('[选型失败]')), 'G3-7 落 [选型失败] 行');
      ok(conv.some((c) => c.startsWith('[选型建议]')), 'G3-8 落 [选型建议] 可行动下一步（改形态/模型管理）');
    }
    // ③ 反证：能力够 ⇒ 不纠偏、不抛
    {
      const db = mkdb();
      db.prepare("INSERT INTO wa_projects (id, name) VALUES ('p-b1', 'b1')").run();
      db.prepare("INSERT INTO wa_tasks (id, project_id, status) VALUES ('t-b1-3', 'p-b1', 'executing')").run();
      const r = await selectModelForTask({
        db: db as never, taskId: 't-b1-3', projectId: 'p-b1', taskCtxJson: '{}',
        ansClient: { getOptimalModel: async () => selPayload() as never },
        archetype: 'conversation' as never, modelStrategy: 'balanced', strategySource: 'default',
      });
      ok(!('stopped' in r), 'G3-9 反证：能力满足 ⇒ 正常选型');
      ok(!convsOf(db, 't-b1-3').some((c) => c.startsWith('[选型·纠偏]')), 'G3-10 能力满足 ⇒ 无 [选型·纠偏] 误触发');
    }
  } finally {
    globalThis.fetch = realFetch;
  }
}

function groupG4(): void {
  console.log('\n【G4】里程碑失败复位（doing→pending）与接线');
  const d = new DatabaseSync(':memory:');
  d.exec(`CREATE TABLE wa_plan_milestones (id TEXT PRIMARY KEY, project_id TEXT, plan_task_id TEXT, milestone TEXT,
    status TEXT, implemented_by_task_id TEXT, updated_at TEXT)`);
  d.prepare("INSERT INTO wa_plan_milestones VALUES ('m1','p','pt','S6','doing','t-fail','x')").run();
  d.prepare("INSERT INTO wa_plan_milestones VALUES ('m2','p','pt','S5','doing','t-other','x')").run();
  d.prepare("INSERT INTO wa_plan_milestones VALUES ('m3','p','pt','S4','done','t-fail','x')").run();
  const emitted: Array<{ milestone: string; status: string }> = [];
  const reverted = revertMilestoneDoingForTask(d as never, 't-fail', (e) => emitted.push({ milestone: e.milestone, status: e.status }));
  eq(reverted, ['S6'], 'G4-1 只复位本任务的 doing 里程碑（S6）');
  const st = (id: string) => (d.prepare('SELECT status FROM wa_plan_milestones WHERE id = ?').get(id) as { status: string }).status;
  eq([st('m1'), st('m2'), st('m3')], ['pending', 'doing', 'done'], 'G4-2 反证：他人 doing 与本人 done 均不动');
  eq(emitted, [{ milestone: 'S6', status: 'pending' }], 'G4-3 发出 project.milestone_changed(pending)');

  const aiTaskSrc = readCode('apps/worker-ant-desktop/src/main/core/jobs/ai-task.ts');
  const failIdx = aiTaskSrc.indexOf("if (status === 'failed')");
  const callIdx = aiTaskSrc.indexOf('revertMilestoneDoingForTask(db, taskId)');
  ok(failIdx >= 0 && callIdx > failIdx && callIdx - failIdx < 600,
    'G4-4 接线：recordExecutionFailure 失败分支调用 revertMilestoneDoingForTask');
  ok(/export function revertMilestoneDoingForTask/.test(readCode('apps/worker-ant-desktop/src/main/core/task-accounting.ts')),
    'G4-5 task-accounting 导出 revertMilestoneDoingForTask');
}

async function main(): Promise<void> {
  checkBuildPins(ok);
  groupG1();
  groupG2();
  await groupG3();
  groupG4();
  console.log(`\n合计：pass=${pass} fail=${fail}`);
  if (fail > 0) process.exit(1);
}

void main();
