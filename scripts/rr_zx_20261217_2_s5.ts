/**
 * zx_20261217_2 S5 受控回归 —— 任务级模型指定：第三级覆盖（恢复路 > 任务 > 项目 > 全局）。
 *
 * 钉住五件事（直跑真实现，不 mock 业务逻辑）：
 *   A 优先级纯函数 `resolvePinnedModel(db, projectId, resumeModel?, taskId?)`：
 *     恢复路 > 任务级 > 项目级 > 全局默认；`taskId?` 可选（3 参调用点语义逐字不变）；
 *     清除任务级回落项目级、再清除回落全局；写任务级只改 `model_override` 一个键（兄弟键逐字保留）；
 *   B 执行侧 `selectModelForTask` 五来源 × 池内/池外矩阵（10 格）：
 *     池内 ⇒ `pinned.applied=true` 且模型=指定；池外 ⇒ 不硬塞（`applied=false`、模型=ANS 首选）且文案与既有口径一致；
 *   C 来源五态词表与 `PIN_SOURCE_LABEL` 同源（任务指定/恢复路沿用/项目指定/全局默认/自动）；
 *   D IPC 接线：`task:model_override_get/set` 在 `ipc/project.ipc.ts`（无 task.ipc.ts），renderer 通道同名；
 *   E 详情页：`TaskModelOverrideCard` 五态取词经 `pinnedSourceLabel`（不另拼词表），有「指定模型 / 清除指定」动作，
 *     TaskDetailPage 行数仍守棘轮（≤ 2777）。
 */
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  DEFAULT_MODEL_SETTING_KEY,
  PROJECT_MODEL_OVERRIDE_KEY,
  TASK_MODEL_OVERRIDE_KEY,
  readDefaultModel,
  readProjectModelOverride,
  readTaskModelOverride,
  writeProjectModelOverride,
  writeTaskModelOverride,
  resolvePinnedModel,
} from '../apps/worker-ant-desktop/src/main/core/model-preference.js';
import {
  PIN_SOURCE_LABEL,
  PIN_SOURCE_AUTO_LABEL,
  pinnedSourceLabel,
  sanitizeModelSelection,
  degradeNoticeText,
  type ModelSelection,
} from '../apps/worker-ant-desktop/src/main/core/model-selection.js';
import { selectModelForTask } from '../apps/worker-ant-desktop/src/main/core/exec-model-select.js';

import { installTaskDetailSourceRedirect } from './lib/task-detail-src.js';
installTaskDetailSourceRedirect();

let pass = 0;
let fail = 0;
function ok(cond: boolean, label: string, detail?: string): void {
  if (cond) {
    pass += 1;
    console.log(`  ok ${label}${detail ? ` — ${detail}` : ''}`);
  } else {
    fail += 1;
    console.error(`  FAIL ${label}${detail ? ` — ${detail}` : ''}`);
  }
}
function eq(actual: unknown, expect: unknown, label: string): void {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expect);
  ok(a === e, label, `${a} vs ${e}`);
}

const ROOT = path.join(__dirname, '..');
const readSrc = (rel: string): string => fs.readFileSync(path.join(ROOT, rel), 'utf-8');
/** 去注释（保留行结构）——静态断言只看活代码，不把注释里的字面量算成实现。 */
const stripC = (s: string): string => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/[^\n]*/g, '$1');

const PREF_SRC = readSrc('apps/worker-ant-desktop/src/main/core/model-preference.ts');
const SEL_SRC = readSrc('apps/worker-ant-desktop/src/main/core/model-selection.ts');
const EXEC_SEL_SRC = readSrc('apps/worker-ant-desktop/src/main/core/exec-model-select.ts');
const PROJECT_IPC_SRC = readSrc('apps/worker-ant-desktop/src/main/ipc/project.ipc.ts');
const RENDERER_IPC_SRC = readSrc('apps/worker-ant-desktop/renderer/src/lib/ipc.ts');
const DETAIL_PAGE_SRC = readSrc('apps/worker-ant-desktop/renderer/src/pages/TaskDetailPage.tsx');
const CARD_SRC = readSrc('apps/worker-ant-desktop/renderer/src/components/task/TaskModelOverrideCard.tsx');

// ─────────────────────────────────────────────────────────────
// 夹具：内存库（与真实 schema 同名表/列：wa_settings / wa_projects / wa_tasks / wa_task_conversations）

function makeDb(): DatabaseSync {
  const db = new DatabaseSync(':memory:');
  db.exec(`
    CREATE TABLE wa_settings (key TEXT PRIMARY KEY, value TEXT DEFAULT '');
    CREATE TABLE wa_projects (id TEXT PRIMARY KEY, context_json TEXT DEFAULT '{}', updated_at TEXT);
    CREATE TABLE wa_tasks (id TEXT PRIMARY KEY, project_id TEXT DEFAULT '', context_json TEXT DEFAULT '{}', updated_at TEXT);
    CREATE TABLE wa_task_conversations (id TEXT PRIMARY KEY, task_id TEXT, role TEXT NOT NULL, content TEXT DEFAULT '', token_count INTEGER DEFAULT 0, created_at TEXT DEFAULT (datetime('now')));
  `);
  return db;
}

// ═══ A｜优先级纯函数与单键写入 ═══════════════════════════════════════════════
function sectionA(): void {
  console.log('\n【A】resolvePinnedModel：恢复路 > 任务级 > 项目级 > 全局默认；单键写入');

  const db = makeDb() as unknown as Parameters<typeof resolvePinnedModel>[0];
  const raw = db as unknown as DatabaseSync;
  const TASK_CTX = { goal: 'g-1', attachments: [{ name: 'a.png' }], model_selection: { model: 'm-x' } };
  raw.prepare('INSERT INTO wa_projects (id, context_json) VALUES (?, ?)').run('p1', JSON.stringify({ budget: { max_tokens_per_task: 1234 }, rhythm: { maxConcurrency: 3 } }));
  raw.prepare('INSERT INTO wa_tasks (id, project_id, context_json, updated_at) VALUES (?, ?, ?, ?)')
    .run('t1', 'p1', JSON.stringify(TASK_CTX), '2020-01-01 00:00:00');

  eq(TASK_MODEL_OVERRIDE_KEY, PROJECT_MODEL_OVERRIDE_KEY, 'A1 任务级与项目级同名键（语义一致）');
  eq(TASK_MODEL_OVERRIDE_KEY, 'model_override', 'A2 键名逐字 = model_override');

  eq(resolvePinnedModel(db, 'p1', null, 't1'), null, 'A3 四处皆空 ⇒ null（自动选型）');
  eq(readTaskModelOverride(db, 't1'), null, 'A4 未指定 ⇒ null（不编造）');

  raw.prepare('INSERT INTO wa_settings (key, value) VALUES (?, ?)').run(DEFAULT_MODEL_SETTING_KEY, ' global-m ');
  eq(resolvePinnedModel(db, 'p1', null, 't1'), { source: 'default', requested: 'global-m' }, 'A5 只有全局 ⇒ source=default');

  ok(writeProjectModelOverride(db, 'p1', 'project-m'), 'A6 写入项目级覆盖（单键）');
  eq(resolvePinnedModel(db, 'p1', null, 't1'), { source: 'project', requested: 'project-m' }, 'A7 项目级压过全局默认');

  // ★ 任务级压过项目级（第三级覆盖）
  ok(writeTaskModelOverride(db, 't1', 'task-m'), 'A8 写入任务级覆盖（单键）');
  eq(readTaskModelOverride(db, 't1'), 'task-m', 'A9 任务级覆盖读回（trim 后原样）');
  eq(resolvePinnedModel(db, 'p1', null, 't1'), { source: 'task', requested: 'task-m' }, 'A10 ★任务级压过项目级/全局默认');

  // ★ 恢复路压过任务级（既有优先级不变）
  eq(resolvePinnedModel(db, 'p1', 'resume-m', 't1'), { source: 'resume', requested: 'resume-m' }, 'A11 ★恢复路压过任务级（既有行为逐字不变）');

  // ★ 第 4 参可选：既有 3 参调用点看不见任务级（不静默改既有调用方语义）
  eq(resolvePinnedModel(db, 'p1'), { source: 'project', requested: 'project-m' }, 'A12 3 参调用（无 taskId）⇒ 忽略任务级，仍项目级（兼容）');
  eq(resolvePinnedModel(db, 'p1', null), { source: 'project', requested: 'project-m' }, 'A13 3 参 null 恢复路 ⇒ 同上');
  eq(resolvePinnedModel(db, null, 'resume-m'), { source: 'resume', requested: 'resume-m' }, 'A14 无项目 id 时恢复路照样优先');

  // ★ 写任务级只改一个键：context_json 兄弟键逐字保留
  const row = raw.prepare('SELECT context_json, updated_at FROM wa_tasks WHERE id = ?').get('t1') as { context_json: string; updated_at: string };
  const parsed = JSON.parse(row.context_json) as Record<string, unknown>;
  eq(parsed[TASK_MODEL_OVERRIDE_KEY], 'task-m', 'A15 单键已写（$.model_override）');
  eq(JSON.stringify(parsed.goal), JSON.stringify(TASK_CTX.goal), 'A16 ★兄弟键 goal 逐字保留');
  eq(JSON.stringify(parsed.attachments), JSON.stringify(TASK_CTX.attachments), 'A17 ★兄弟键 attachments 逐字保留');
  eq(JSON.stringify(parsed.model_selection), JSON.stringify(TASK_CTX.model_selection), 'A18 ★兄弟键 model_selection 逐字保留');
  eq(row.updated_at, '2020-01-01 00:00:00', 'A19 ★写任务覆盖不动 updated_at（终态耗时读数不被搅）');

  // 写入 trim；空白按未设处理
  ok(writeTaskModelOverride(db, 't1', '  task-trim  '), 'A20 再写任务级（带空白）');
  eq(readTaskModelOverride(db, 't1'), 'task-trim', 'A21 写入即 trim');

  // ★ 清除任务级 ⇒ 回落项目级；再清除项目级 ⇒ 回落全局
  ok(writeTaskModelOverride(db, 't1', null), 'A22 清除任务级覆盖');
  eq((JSON.parse((raw.prepare('SELECT context_json FROM wa_tasks WHERE id = ?').get('t1') as { context_json: string }).context_json) as Record<string, unknown>).model_override, undefined, 'A23 任务键已删');
  eq(JSON.stringify((JSON.parse((raw.prepare('SELECT context_json FROM wa_tasks WHERE id = ?').get('t1') as { context_json: string }).context_json) as Record<string, unknown>).attachments), JSON.stringify(TASK_CTX.attachments), 'A24 清除同样不连坐兄弟键');
  eq(resolvePinnedModel(db, 'p1', null, 't1'), { source: 'project', requested: 'project-m' }, 'A25 ★清除任务级 ⇒ 回落项目级');
  ok(writeProjectModelOverride(db, 'p1', null), 'A26 清除项目级覆盖');
  eq(resolvePinnedModel(db, 'p1', null, 't1'), { source: 'default', requested: 'global-m' }, 'A27 ★再清除项目级 ⇒ 回落全局默认');

  // 空白字符串写入 ⇒ 删键（按未设处理）
  ok(writeTaskModelOverride(db, 't1', '   '), 'A28 空白写入 ⇒ 删键路径');
  eq(readTaskModelOverride(db, 't1'), null, 'A29 空白写入后读回 null');

  eq(writeTaskModelOverride(db, 'nope', 'x'), false, 'A30 写不存在的任务 ⇒ false（不假装成功）');
  eq(readTaskModelOverride(db, 'nope'), null, 'A31 读不存在的任务 ⇒ null');

  // 脏 JSON / 非对象 / 空值 ⇒ null（不抛）
  raw.prepare("UPDATE wa_tasks SET context_json = '{坏 JSON' WHERE id = 't1'").run();
  eq(readTaskModelOverride(db, 't1'), null, 'A32 脏 JSON ⇒ null（不抛）');
  raw.prepare("UPDATE wa_tasks SET context_json = '[1,2]' WHERE id = 't1'").run();
  eq(readTaskModelOverride(db, 't1'), null, 'A33 非对象 JSON ⇒ null');
  raw.prepare("UPDATE wa_tasks SET context_json = '{\"model_override\":\"   \"}' WHERE id = 't1'").run();
  eq(readTaskModelOverride(db, 't1'), null, 'A34 空白值按未设处理');

  // 表不存在也不抛
  const empty = new DatabaseSync(':memory:') as unknown as Parameters<typeof resolvePinnedModel>[0];
  eq(readTaskModelOverride(empty, 't1'), null, 'A35 无表 ⇒ readTaskModelOverride null（不抛）');
  eq(writeTaskModelOverride(empty, 't1', 'x'), false, 'A36 无表 ⇒ writeTaskModelOverride false（不抛）');
  eq(resolvePinnedModel(empty, 'p1', null, 't1'), null, 'A37 无表 ⇒ 四处皆空');
}

// ═══ B｜执行侧：五来源 × 池内/池外矩阵（10 格）═══════════════════════════════
type Source = 'resume' | 'task' | 'project' | 'default' | 'none';
const PINNED_SOURCES: Source[] = ['resume', 'task', 'project', 'default'];
const ALL_SOURCES: Source[] = ['resume', 'task', 'project', 'default', 'none'];

const PRIMARY = 'pool-in-model';

/** 一份合法的 ANS 回包（端点用环回未监听端口 ⇒ 探活确定性快速失败，不碰真网）。 */
const poolPayload = (): Record<string, unknown> => ({
  id: 'm-primary', model_name: PRIMARY, url: 'http://127.0.0.1:1', api_key: 'k1',
  max_output_tokens: 4096, context_window: 128_000,
  input_price_per_1k: 0, output_price_per_1k: 0,
  capabilities: ['chat', 'function-calling'], capabilityMatch: 'full',
  sameProviderFallback: null, crossProviderFallback: null, fallback: null,
});

interface CellResult {
  finalModel: string;
  pinned: ModelSelection['pinned'];
  conv: string[];
}

async function runCell(source: Source, inPool: boolean): Promise<CellResult> {
  const db = makeDb();
  const taskId = `t-${source}-${inPool ? 'in' : 'out'}`;
  const projectId = 'p-1';
  const wanted = inPool ? PRIMARY : 'pool-out-model';
  const lower = { task: 'task-m', project: 'project-m', global: 'global-m' };
  const pragma = db as unknown as Parameters<typeof resolvePinnedModel>[0];

  db.prepare('INSERT INTO wa_projects (id, context_json) VALUES (?, ?)').run(projectId, JSON.stringify({ budget: { max_tokens_per_task: 5000 } }));
  db.prepare('INSERT INTO wa_tasks (id, project_id, context_json, updated_at) VALUES (?, ?, ?, ?)')
    .run(taskId, projectId, JSON.stringify({ goal: 'g-1' }), '2020-01-01 00:00:00');

  // 下层（较低优先级）都放一个占位值——高优先级若被越过，断言立刻能看出 source 变了。
  if (source === 'default') {
    db.prepare('INSERT INTO wa_settings (key, value) VALUES (?, ?)').run(DEFAULT_MODEL_SETTING_KEY, wanted);
  } else if (source !== 'none') {
    db.prepare('INSERT INTO wa_settings (key, value) VALUES (?, ?)').run(DEFAULT_MODEL_SETTING_KEY, lower.global);
  }

  if (source === 'project') writeProjectModelOverride(pragma, projectId, wanted);
  else if (source === 'resume' || source === 'task') writeProjectModelOverride(pragma, projectId, lower.project);

  if (source === 'task') writeTaskModelOverride(pragma, taskId, wanted);
  else if (source === 'resume') writeTaskModelOverride(pragma, taskId, lower.task);

  const preferredModel = source === 'resume' ? wanted : undefined;

  const taskCtxJson = '{}';
  const r = await selectModelForTask({
    db: pragma as never, taskId, projectId, taskCtxJson,
    ansClient: { getOptimalModel: async () => poolPayload() } as never,
    archetype: 'conversation' as never, modelStrategy: 'balanced',
    ...(preferredModel !== undefined ? { preferredModel } : {}),
  });
  if ('stopped' in r) throw new Error(`选型被策略暂停：${r.stopped.content}`);
  const conv = (db.prepare('SELECT content FROM wa_task_conversations WHERE task_id = ? ORDER BY rowid').all(taskId) as Array<{ content: string }>)
    .map((x) => x.content);
  return {
    finalModel: String(r.modelResult.model_name),
    pinned: r.modelSelection.pinned,
    conv,
  };
}

async function sectionB(): Promise<void> {
  console.log('\n【B】执行侧：五来源 × 池内/池外矩阵（10 格）');

  // 首选/项目/全局/任务/恢复路之外的第三级：逐格核对
  for (const source of ALL_SOURCES) {
    for (const inPool of [true, false]) {
      const cell = `${source}/${inPool ? '池内' : '池外'}`;
      const wanted = inPool ? PRIMARY : 'pool-out-model';
      const r = await runCell(source, inPool);

      if (source === 'none') {
        eq(r.pinned, null, `B ${cell} 无指定 ⇒ pinned=null（自动选型）`);
        eq(r.finalModel, PRIMARY, `B ${cell} 无指定 ⇒ 模型=ANS 首选`);
        ok(!r.conv.some((l) => l.startsWith('[选型·指定]' ) || l.startsWith('[选型·沿用]')),
          `B ${cell} 无指定 ⇒ 不落沿用/指定账`);
        continue;
      }

      if (inPool) {
        eq(r.finalModel, wanted, `B ${cell} 池内 ⇒ 采用指定模型`);
        eq(r.pinned, { source, requested: wanted, applied: true }, `B ${cell} 池内 ⇒ pinned(source=${source}, applied=true)`);
      } else {
        eq(r.finalModel, PRIMARY, `B ${cell} 池外 ⇒ 不硬塞（落到 ANS 首选）`);
        eq(r.pinned, { source, requested: wanted, applied: false }, `B ${cell} 池外 ⇒ pinned(source=${source}, applied=false)`);
      }

      // 落账文案（与既有口径逐字一致）
      if (source === 'resume') {
        const expectLine = inPool
          ? `[选型·沿用] 恢复沿用上次模型 ${wanted}`
          : `[选型·沿用] 上次模型 ${wanted} 未出现在本次 ANS 选型返回的端点池中，已重新选型为 ${PRIMARY}`;
        ok(r.conv.includes(expectLine), `B ${cell} 沿用账逐字一致`, expectLine);
      } else {
        const sourceLabel = source === 'task' ? '任务级指定' : source === 'project' ? '项目级设置' : '全局默认';
        const expectLine = inPool
          ? `[选型·指定] 已按${sourceLabel}使用模型 ${wanted}`
          : `[选型·指定] 指定模型 ${wanted} 未出现在本次 ANS 选型返回的端点池中，已自动选型为 ${PRIMARY}`;
        ok(r.conv.includes(expectLine), `B ${cell} 指定账逐字一致（${sourceLabel}）`, expectLine);
      }

      // 池外：降级通知文案仍由既有 `degradeNoticeText` 成文（此处探活未过且无备用这一既有口径）
      if (!inPool) {
        const expectDegrade = `[降级通知] 主模型探活未通过，且无可用备用（探活打的是 http://127.0.0.1:1/models，未通过不等同于端点已死），仍按 ${PRIMARY} 继续`;
        const viaFn = degradeNoticeText({
          swapped: false, sameModel: false, modelName: PRIMARY, where: '127.0.0.1:1',
          noSwapReason: '主模型探活未通过，且无可用备用', probedUrl: 'http://127.0.0.1:1',
        });
        eq(viaFn, expectDegrade, `B ${cell} 降级通知与既有 degradeNoticeText 口径逐字一致`);
        ok(r.conv.includes(expectDegrade), `B ${cell} 执行侧真落这行降级通知`);
      }
    }
  }

  // 既有降级文案两态也不被本轮改动挪动（同文成一处）
  eq(degradeNoticeText({ swapped: true, sameModel: false, modelName: 'm2' }), '[降级通知] 主模型不可用，已切换至 m2', 'B 既有文案（换不同名模型）逐字不变');
  eq(degradeNoticeText({ swapped: true, sameModel: true, modelName: 'm2', where: 'p · h' }),
    '[降级通知] 主模型端点不可用，已切换到同一模型的其他供应商/端点（m2 · p · h）', 'B 既有文案（同名换端点）逐字不变');

  // 执行侧接线：把 taskId 传给 resolvePinnedModel（第三级覆盖才读得到）
  ok(EXEC_SEL_SRC.includes('resolvePinnedModel(db, projectId, preferredModel, taskId)'),
    'B 执行侧 resolvePinnedModel 调用传入 taskId');
  ok(EXEC_SEL_SRC.includes("pinned.source === 'task' ? '任务级指定'"), 'B 执行侧任务级来源标签成文在册');

  // B 汇总：4 个真实指定来源 × 池内/池外 = 8 格（+ 无指定 2 格）均跑过
  eq(PINNED_SOURCES.length * 2, 8, 'B 四种来源 × 池内/池外 = 8 格矩阵');
}

// ═══ C｜来源五态词表与 PIN_SOURCE_LABEL 同源 ═════════════════════════════════
function sectionC(): void {
  console.log('\n【C】来源五态：任务指定 / 恢复路沿用 / 项目指定 / 全局默认 / 自动');

  eq(PIN_SOURCE_LABEL.task, '任务指定', 'C1 PIN_SOURCE_LABEL 增 task=任务指定');
  eq(PIN_SOURCE_LABEL.resume, '恢复路沿用', 'C2 既有 resume 标签不变');
  eq(PIN_SOURCE_LABEL.project, '项目指定', 'C3 既有 project 标签不变');
  eq(PIN_SOURCE_LABEL.default, '全局默认', 'C4 既有 default 标签不变');
  eq(PIN_SOURCE_AUTO_LABEL, '自动', 'C5 无指定那一态 = 自动');
  eq(
    [pinnedSourceLabel('task'), pinnedSourceLabel('resume'), pinnedSourceLabel('project'), pinnedSourceLabel('default'), pinnedSourceLabel(null)],
    ['任务指定', '恢复路沿用', '项目指定', '全局默认', '自动'],
    'C6 ★五态标签一处取词（全部经 pinnedSourceLabel，与 PIN_SOURCE_LABEL 同源）',
  );
  eq(pinnedSourceLabel(undefined), '自动', 'C7 undefined 也落「自动」');

  // sanitizeModelSelection 接受 source='task'（旧账/新账同一洗形）
  const baseSel: ModelSelection = {
    strategySource: 'project', strategy: 'balanced', model: 'm-1', endpoint: '本机',
    capabilityMatch: '全部满足', reason: '', inputPricePer1k: 0.001, outputPricePer1k: 0.002, currency: 'CNY', pinned: null,
  };
  const sanitized = sanitizeModelSelection({ ...baseSel, pinned: { source: 'task', requested: 'm-9', applied: false } });
  eq(sanitized?.pinned, { source: 'task', requested: 'm-9', applied: false }, 'C8 洗形保留 source=task 的 pinned');
  eq(sanitizeModelSelection({ ...baseSel, pinned: { source: 'nowhere', requested: 'm-9', applied: true } })?.pinned, null, 'C9 未知来源仍作废（不臆造）');

  // 纯函数无副作用：pinnedSourceLabel 与词表同源（不另立第二份）
  ok(SEL_SRC.includes("task: '任务指定'"), 'C10 source 词表唯一处含 task 标签');
  ok(SEL_SRC.includes('export function pinnedSourceLabel'), 'C11 五态取词函数在 model-selection 导出');
}

// ═══ D｜IPC 接线（main + renderer）═════════════════════════════════════════
function sectionD(): void {
  console.log('\n【D】IPC 接线：task:model_override_get/set');

  const ipc = stripC(PROJECT_IPC_SRC);
  ok(ipc.includes("ipcMain.handle('task:model_override_get'"), 'D1 main 有 task:model_override_get 处理器');
  ok(ipc.includes("ipcMain.handle('task:model_override_set'"), 'D2 main 有 task:model_override_set 处理器');
  ok(ipc.includes('readTaskModelOverride(db, id)'), 'D3 读复用 readTaskModelOverride（单键读）');
  ok(ipc.includes('writeTaskModelOverride(db, id, next)'), 'D4 写复用 writeTaskModelOverride（单键写）');
  ok(ipc.includes('resolvePinnedModel(db, projectId, null, id)'), 'D5 生效项由 resolvePinnedModel(带 taskId) 一处裁定');
  ok(!fs.existsSync(path.join(ROOT, 'apps/worker-ant-desktop/src/main/ipc/task.ipc.ts')),
    'D6 不新增 task.ipc.ts（task:* 一律在 ipc/project.ipc.ts）');

  const rIpc = stripC(RENDERER_IPC_SRC);
  ok(rIpc.includes("'task:model_override_get'") && rIpc.includes("'task:model_override_set'"),
    'D7 renderer 任务覆盖通道与 main 同名');
  ok(rIpc.includes('export interface TaskModelOverridePayload'), 'D8 renderer 载荷类型在册（含 effective 裁定结果）');
  ok(rIpc.includes('task_override: string | null') && rIpc.includes('effective: PinnedModel | null'),
    'D9 载荷字段与 main 回包同形');
}

// ═══ E｜详情页：五态标签 + 指定/清除动作 + 行数棘轮 ═══════════════════════════
function sectionE(): void {
  console.log('\n【E】任务详情页：来源标签 + 指定模型/清除指定');

  const card = stripC(CARD_SRC);
  ok(card.includes('pinnedSourceLabel'), 'E1 ★来源五态经 pinnedSourceLabel 取词（与 PIN_SOURCE_LABEL 同源）');
  ok(!/['"](任务指定|恢复路沿用|项目指定|全局默认)['"]/.test(card), 'E2 ★组件内无第二份来源词表字面量（同源不另拼）');
  ok(card.includes('指定模型') && card.includes('清除指定'), 'E3 有「指定模型 / 清除指定」动作');
  ok(card.includes('tasks.modelOverride.get(') && card.includes('tasks.modelOverride.set('),
    'E4 读写走 task:model_override_get/set 专用通道（不整份覆写 context）');
  ok(card.includes('data-task-model-override') && card.includes('data-model-source-label'),
    'E5 卡片带来源标记（五态可上屏）');
  ok(card.includes('applied=false') || card.includes('applied === false'), 'E6 回落口径如实呈现（applied=false）');

  const page = stripC(DETAIL_PAGE_SRC);
  ok(page.includes('<TaskModelOverrideCard'), 'E7 TaskDetailPage 渲染任务级模型指定卡');
  ok(page.includes('recorded={modelSelection}'), 'E8 传入最近选型记录（resume 态可显示）');
  const pageLines = DETAIL_PAGE_SRC.split('\n').length - 1;
  ok(pageLines <= 2777, 'E9 TaskDetailPage 行数仍守页面棘轮（≤2777）', `lines=${pageLines}`);

  // 既有断言不裂：TaskDetailPage 不解析 context_json 的 model_selection（只走 IPC）
  ok(!page.includes('model_selection'), 'E10 页面不碰 context_json.model_selection 键（只读 IPC）');
}

async function main(): Promise<void> {
  console.log('== zx_20261217_2 S5: 任务级模型指定（第三级覆盖） ==');
  sectionA();
  await sectionB();
  sectionC();
  sectionD();
  sectionE();
  console.log(`\n[rr_zx_20261217_2_s5] ${pass} passed, ${fail} failed`);
  if (fail > 0) process.exit(1);
}

void main();
