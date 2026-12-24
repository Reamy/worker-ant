/**
 * zx_20261128_2「补·通」实施守门。
 *
 * 覆盖：
 *   B1 UI-6 正确扫描器（另见 rr_zx_20261127_10 的 UI6 段）
 *   B2 建议→采纳闭环 / 建议面 / 因由 / reliability 落账
 *   B3 RSI-4 skill 生产者、RSI-2 模型候选作业、RSI-3 回归门接线
 *   B4 DSP-7 两态落账 + 详情/子任务族提示
 *   B5 UI-3 降级与 `const card` 清零
 */
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { checkBuildPins, stripKeepingLines } from './lib/rr-pins.js';
import { readSettingsSource } from './lib/settings-src.js';
import { ensureSelfEvolveTable, DEFAULT_SELF_EVOLVE_VERIFY_CMDS } from '../apps/worker-ant-desktop/src/main/core/self-evolve.js';
import { generateSkillProposals, SKILL_PROPOSAL_LIMIT } from '../apps/worker-ant-desktop/src/main/core/self-evolve-scan.js';
import { runSelfEvolvePropose, parseCandidateAnswer } from '../apps/worker-ant-desktop/src/main/core/self-evolve-propose-job.js';
import { runVerifyCmds } from '../apps/worker-ant-desktop/src/main/core/self-evolve-verify-runner.js';
import { positionFallbackReasonLabel } from '../apps/worker-ant-desktop/src/main/core/position-match-labels.js';
import { adoptPositionSuggestion } from '../apps/worker-ant-desktop/src/main/core/positions.js';

import { installTaskDetailSourceRedirect } from './lib/task-detail-src.js';
installTaskDetailSourceRedirect();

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
const R = (p: string): string => path.join(root, 'apps/worker-ant-desktop/renderer/src', p);
const M = (p: string): string => path.join(root, 'apps/worker-ant-desktop/src/main', p);
const read = (p: string): string => fs.readFileSync(p, 'utf-8');
const strip = (p: string): string => stripKeepingLines(read(p)).join('\n');

function memoryLessonDb(): DatabaseSync {
  const d = new DatabaseSync(':memory:');
  d.exec(`CREATE TABLE wa_position_lessons (
    id TEXT PRIMARY KEY, position_id TEXT NOT NULL, task_id TEXT NOT NULL, project_id TEXT NOT NULL,
    content TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'pending', source TEXT NOT NULL DEFAULT 'summary',
    reusable INTEGER NOT NULL DEFAULT 0, promoted_to TEXT, promoted_at TEXT,
    origin TEXT NOT NULL DEFAULT 'local', applies_to TEXT NOT NULL DEFAULT '', verified_at TEXT,
    superseded_by TEXT, retired_at TEXT, retire_reason TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL DEFAULT (datetime('now')), decided_at TEXT, decided_by TEXT
  )`);
  return d;
}
function addPromotedLesson(d: DatabaseSync, i: number): void {
  d.prepare(`INSERT INTO wa_position_lessons (id, position_id, task_id, project_id, content, status, promoted_to, origin, decided_at)
    VALUES (?, 'pos_1', ?, 'proj_1', ?, 'accepted', 'skills', 'local', datetime('now'))`)
    .run(`lesson_${i}`, `task_${i}`, `经验 ${i}：先查占用再写文件。`);
}

async function main(): Promise<void> {
  console.log('\n【B2】建议→采纳闭环 / 建议面 / 因由 / reliability');
  {
    ok(read(R('lib/ipc.ts')).includes("adoptSuggestion: (taskId: string, positionId: string) =>"),
      'B2-1 渲染层 SDK 有 adoptSuggestion');
    ok(read(R('lib/ipc.ts')).includes("'positions:adoptSuggestion'"),
      'B2-2 通道名与 IPC 处理器一致');
    const td = read(R('pages/TaskDetailPage.tsx'));
    // zx_20261128_2 目视后：建议面逻辑抽进 hook（详情页行数棘轮 R7 要求 ≤2353）。
    const hook = read(R('components/task/usePositionSuggestion.ts'));
    ok(hook.includes('position_suggested') && hook.includes('position_match'),
      'B2-3 建议 hook 同时读 position_suggested 与 position_match 建议面');
    ok(hook.includes('positionsApi.adoptSuggestion(taskId, positionId)'),
      'B2-4 采纳写口在 hook 里真调用（不是只展示）');
    ok(td.includes('usePositionSuggestion({ task, posOptions') && td.includes('positionSuggestionView={positionSuggestionApi.view}'),
      'B2-5 详情页接线 hook 并把建议面作为 props 传给 TaskDepsCard');
    const dc = read(R('components/task/TaskDepsCard.tsx'));
    ok(dc.includes('建议岗位：') && dc.includes('未采纳原因：') && dc.includes('与父任务不同'),
      'B2-6 建议/因由/与父不同三类信息都上屏');
    ok(dc.includes('onAdoptSuggestion(task.id') && dc.includes('采纳中…'),
      'B2-7 「采纳」按钮在册且有待办态');
    eq(positionFallbackReasonLabel('auto_apply_off'), '自动采纳开关关（只给建议，未改岗位）', 'B2-8 auto_apply_off 人话');
    eq(positionFallbackReasonLabel('below_margin'), '有候选，但没过多道置信闸', 'B2-9 below_margin 人话');
    eq(positionFallbackReasonLabel('no_candidate'), '没有匹配的岗位候选', 'B2-10 no_candidate 人话');
    eq(positionFallbackReasonLabel('unknown_x'), '', 'B2-11 未知原因⇒空串（不编）');
    ok(!/^import\s/m.test(read(M('core/position-match-labels.ts'))),
      'B2-12 词表模块自身零 import（可被任何一层安全引用）');
    ok(strip(M('core/task-decompose.ts')).includes('reliability: resolvedPos.suggested.reliability'),
      'B2-13 DSP-2 可靠性随 position_match 落账');
    ok(strip(M('core/task-decompose.ts')).includes('reason: resolvedPos.fallback.reason'),
      'B2-14 有建议未采纳时也写 reason（界面说得出为什么）');
    ok(dc.includes('· 匹配：'), 'B2-15 来源行同时保留「岗位来源」与「匹配来源」');

    // GUI 目视修：采纳后 parent_diff_applied 必须翻真，且兄弟键保留
    const d = new DatabaseSync(':memory:');
    d.exec(`CREATE TABLE wa_tasks (id TEXT PRIMARY KEY, position_id TEXT NOT NULL DEFAULT '', context_json TEXT, updated_at TEXT)`);
    d.prepare('INSERT INTO wa_tasks (id, position_id, context_json) VALUES (?, ?, ?)').run('t1', 'pos_parent', JSON.stringify({
      keep_me: 'sibling',
      position_source: 'parent',
      position_match: { applied: false, suggested: 'pos_analyst', reason: 'auto_apply_off', parent_diff: true, parent_diff_applied: false, parent_suggested_position_id: 'pos_analyst' },
    }));
    const adopted = adoptPositionSuggestion(d as never, { taskId: 't1', positionId: 'pos_analyst' });
    eq(adopted.ok, true, 'B2-16 采纳写口可用');
    const row = d.prepare('SELECT position_id, context_json FROM wa_tasks WHERE id = ?').get('t1') as { position_id: string; context_json: string };
    const ctx = JSON.parse(row.context_json) as { keep_me?: string; position_source?: string; position_match?: Record<string, unknown> };
    eq(row.position_id, 'pos_analyst', 'B2-17 写入了建议岗位 id');
    eq(ctx.position_match?.source, 'manual_adopt', 'B2-18 来源记为人工采纳');
    eq(ctx.position_match?.parent_diff_applied, true, 'B2-19 采纳后「实际差异」翻真（不再显示待采纳）');
    eq(ctx.position_match?.parent_suggested_position_id, undefined, 'B2-20 待采纳建议 id 已清');
    eq(ctx.keep_me, 'sibling', 'B2-21 兄弟键保留（不整份覆写）');
    eq(ctx.position_match?.reason, undefined, 'B2-22 采纳后清掉「未采纳原因」');
  }

  console.log('\n【B3a】RSI-4 skill 生产者（确定性）');
  {
    const d = memoryLessonDb();
    for (let i = 1; i <= 6; i++) addPromotedLesson(d, i);
    const r1 = generateSkillProposals(d as never);
    eq(r1.created.length, SKILL_PROPOSAL_LIMIT, 'B3a-1 6 条候选 ⇒ 首轮恰好上限 5 条');
    eq(r1.skipped.filter((s) => s.reason === 'limit_exceeded').length, 1, 'B3a-2 第 6 条如实记 limit_exceeded');
    const rows = d.prepare("SELECT kind, target, payload_json, status FROM wa_self_evolve_proposals WHERE kind = 'skill'").all() as Array<Record<string, string>>;
    eq(rows.length, SKILL_PROPOSAL_LIMIT, 'B3a-3 库里恰 5 条 skill 提案');
    ok(rows.every((r) => r.status === 'pending'), 'B3a-4 只产 pending');
    ok(rows.every((r) => String(r.target).startsWith('self_skills.')), 'B3a-5 target 在 self_skills 命名空间');
    ok(rows.every((r) => String(r.payload_json).includes(DEFAULT_SELF_EVOLVE_VERIFY_CMDS[0]!)),
      'B3a-6 每条都绑了 verify_cmds（RSI-3 不再永不触发）');
    const r2 = generateSkillProposals(d as never);
    eq(r2.created.length, 1, 'B3a-7 二次扫描只补首轮被限流的那 1 条（同 target 不再产）');
    const r3 = generateSkillProposals(d as never);
    eq(r3.created.length, 0, 'B3a-7b 三次扫描全部 pending 去重 ⇒ 0 条');

    const dEmpty = memoryLessonDb();
    eq(generateSkillProposals(dEmpty as never).created.length, 0, 'B3a-8 无晋升经验 ⇒ 0 条（不编）');
  }

  console.log('\n【B3b】RSI-2 模型候选作业');
  {
    eq(parseCandidateAnswer('not json').reason, 'no_json', 'B3b-1 无 JSON ⇒ no_json');
    const parsed = parseCandidateAnswer('{"proposals":[{"kind":"rule","target":"self_rules.x","text":"t"},{"kind":"bogus","target":"self_rules.y","text":"t"}]}');
    eq(parsed.candidates.length, 1, 'B3b-2 只收合法 kind');
    eq(parsed.candidates[0]!.verifyCmds, [...DEFAULT_SELF_EVOLVE_VERIFY_CMDS], 'B3b-3 未给 verify_cmds ⇒ 默认回归门');

    const d = new DatabaseSync(':memory:');
    ensureSelfEvolveTable(d as never);
    const fakeClient = { getOptimalModel: async () => ({ url: 'http://local', api_key: 'k', model_name: 'fake' }) };
    const okRes = await runSelfEvolvePropose({
      db: d as never,
      client: fakeClient as never,
      now: Date.now(),
      generate: async () => JSON.stringify({
        proposals: [
          { kind: 'rule', target: 'self_rules.model_candidate_1', text: '候选规则一', note: '证据', verify_cmds: [...DEFAULT_SELF_EVOLVE_VERIFY_CMDS] },
          { kind: 'rule', target: 'apps/worker-ant-desktop/src/main/core/positions.ts', text: '越界' },
        ],
      }),
    });
    eq(okRes.ok, true, 'B3b-4 有模型且回答合法 ⇒ 作业成功');
    eq(okRes.created.length, 1, 'B3b-5 合法候选落 1 条');
    eq(okRes.rejected.length, 1, 'B3b-6 源码树目标被拒（写库前拦截）');
    eq(okRes.rejected[0]!.reason, 'source_mutation_forbidden', 'B3b-7 拒绝原因如实');
    const row = d.prepare("SELECT payload_json, status FROM wa_self_evolve_proposals WHERE target = 'self_rules.model_candidate_1'").get() as { payload_json?: string; status?: string } | undefined;
    ok(!!row && row.status === 'pending', 'B3b-8 落库状态只可能是 pending');
    ok(String(row?.payload_json ?? '').includes(DEFAULT_SELF_EVOLVE_VERIFY_CMDS[0]!), 'B3b-9 候选带回归门');

    const noModel = await runSelfEvolvePropose({
      db: d as never,
      client: { getOptimalModel: async () => null } as never,
      generate: async () => '{"proposals":[]}',
    });
    eq(noModel.ok, false, 'B3b-10 无可用模型 ⇒ 不产');
    eq(noModel.reason, 'no_model', 'B3b-11 原因如实 no_model');
  }

  console.log('\n【B3c】RSI-3 回归门接线');
  {
    const runner = read(M('core/self-evolve-verify-runner.ts'));
    ok(runner.includes("WA_DB_DRIVER: 'node-sqlite'"), 'B3c-1 子进程用 node:sqlite（与 ABI 解耦）');
    ok(runner.includes("process.env.WA_NODE_BIN || 'node'"), 'B3c-2 用系统 node，不用 Electron execPath');
    ok(!strip(M('core/self-evolve-verify-runner.ts')).includes('process.execPath'),
      'B3c-3 剥注释后不出现 process.execPath');
    ok(runner.includes('timeoutMs') && runner.includes("child.kill('SIGKILL')"), 'B3c-4 有界超时');
    const skip = await runVerifyCmds(['scripts/rr_x.ts'], { repoRoot: '' });
    eq([skip.ok, skip.skipped], [true, 'no_repo'], 'B3c-5 找不到 repo ⇒ skipped（不制造假失败）');
    const bad = await runVerifyCmds(['apps/evil.ts'], { repoRoot: root });
    eq([bad.ok, bad.failedCmd], [false, 'apps/evil.ts'], 'B3c-6 非 rr 命令被拒');
    const admin = read(M('ipc/admin.ipc.ts'));
    ok(admin.includes("readBoolSettingDefaultOff(db, 'engine.self_evolve_verify_on')"),
      'B3c-7 IPC 受开关控制（缺省关）');
    ok(admin.includes('verifyAppliedProposal(db, String(payload.id)') && admin.includes('runVerifyCmds(cmds, { repoRoot })'),
      'B3c-8 approve 后真调回归门');
    const jobs = read(M('core/jobs/index.ts'));
    ok(jobs.includes('runSelfEvolvePropose({ db, client: ansClient })'), 'B3c-9 模型候选作业已注册');
    ok(jobs.includes("engine.self_evolve_propose_on"), 'B3c-10 模型候选作业受开关控制');
    const keys = read(M('core/settings-bool.ts'));
    ok(keys.includes("'engine.self_evolve_propose_on'") && keys.includes("'engine.self_evolve_verify_on'"),
      'B3c-11 两个开关都进 BOOL_SETTING_KEYS');
    const settings = readSettingsSource(root);
    ok(settings.includes("'engine.self_evolve_propose_on'") && settings.includes("'engine.self_evolve_verify_on'"),
      'B3c-12 设置页可点（不是只注册）');
  }

  console.log('\n【B4】DSP-7 两态落账 + 界面提示');
  {
    const dec = strip(M('core/task-decompose.ts'));
    ok(dec.includes('parent_diff_applied: actualParentDiff'), 'B4-1 落 parent_diff_applied（区分实际/待采纳）');
    ok(dec.includes('parent_suggested_position_id: resolvedPos.suggested!.positionId'),
      'B4-2 待采纳时落建议岗位 id');
    ok(dec.includes('const suggestedParentDiff = !!resolvedPos.suggested'), 'B4-3 parent_diff 含「建议与父不同」');
    ok(read(M('ipc/project.ipc.ts')).includes('out.positionDiff ='),
      'B4-4 子任务族投影 positionDiff');
    ok(read(R('components/task/TaskChildrenCard.tsx')).includes('岗≠父'),
      'B4-5 父任务视图有「岗≠父」徽标');
    ok(read(R('components/task/TaskDepsCard.tsx')).includes('parentDiffApplied ? '),
      'B4-6 详情页区分「已自动匹配 / 待采纳」');
    // 注入读点审计：四类读点都取任务自身的 position_id（不合并父岗）
    const ec = strip(M('core/exec-context.ts'));
    const taskOwn = ec.match(/SELECT position_id, context_json FROM wa_tasks WHERE id = \?/g) ?? [];
    ok(taskOwn.length >= 2, 'B4-7 工具/岗位两处均按任务自身 position_id 取', `${taskOwn.length} 处`);
    ok(!/parent.*position.*(rules|skills|tools)/i.test(ec), 'B4-8 无「父岗注入合并」隐式路径');
  }

  console.log('\n【B5】UI-3 降级与可机检违规清零');
  {
    const ops = read(R('pages/OpsPage.tsx'));
    ok(!ops.includes("const card = 'bg-white"), 'B5-1 OpsPage 不再自写 const card');
    ok(ops.includes("from '../components/ui/Card'") && ops.includes('<Section>'),
      'B5-2 改用 Section 原语（同一处形状）');
    let shadows = 0;
    const walk = (dir: string): void => {
      for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        const p = path.join(dir, e.name);
        if (e.isDirectory()) walk(p);
        else if (e.name.endsWith('.tsx') && read(p).includes("const card = 'bg-white")) shadows += 1;
      }
    };
    walk(R('pages'));
    eq(shadows, 0, 'B5-3 全站影子卡片定义（const card = bg-white）= 0');
  }

  console.log('\n【Z】build pins');
  checkBuildPins(ok, { distDir: path.join(root, 'apps/worker-ant-desktop/dist') });

  console.log(`\n[rr_zx_20261128_2] ${pass} passed, ${fail} failed`);
  if (fail > 0) process.exit(1);
}

main().catch((err) => { console.error(err); process.exit(1); });
