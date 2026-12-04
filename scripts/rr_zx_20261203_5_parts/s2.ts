import fs from 'node:fs';
import path from 'node:path';
import type { RrHarness } from '../rr_zx_20261203_5.js';
import { ownMilestoneOfTask } from '../../apps/worker-ant-desktop/src/main/core/task-accounting.js';
import { filterDecomposeMilestoneHint, autoDecomposeForTask } from '../../apps/worker-ant-desktop/src/main/core/task-decompose.js';

/**
 * S2「拆」：单里程碑任务不整案重拆 + 已完成/可选过滤。
 *
 * 判据分两层：
 *   ① 纯函数直跑生产实现（自身里程碑判据 / hint 过滤器）；
 *   ② 静态接线按**语句形状**钉 `autoDecomposeForTask`：own 判据在 `getDeps` 之前且命中即
 *      `return null`；plan 级任务把过滤后的 hint 交给 `decomposeTask`。
 *
 * 为什么 `autoDecomposeForTask` 不在此端到端直调：本套件主壳（`rr_zx_20261203_5.ts`）以
 * **同步**方式调用 `runS2(h)`，而 `autoDecomposeForTask` 是 async——不 await 的断言会落在
 * 汇总与临时库清理之后，属不稳定假绿。故 async 路径留静态接线断言，行为面由纯函数覆盖。
 */
export async function runS2(h: RrHarness): Promise<void> {
  console.log('\n=== S2 拆：单里程碑任务不整案重拆 ===');

  // ── ① 自身里程碑判据（纯函数，真实生产实现） ──
  h.eq(ownMilestoneOfTask('S4 验收收口', '', ['S']), 'S4', 'S2-1 标题前缀认号：S4 验收收口 + allowed S => S4');
  const desc = '按所属方案任务的 S4 实施。\n方案文档：plans/x.md（§5 S4）';
  h.eq(ownMilestoneOfTask('验收收口', desc, ['S']), 'S4', 'S2-2 描述固定句式「按所属方案任务的 S4 实施」=> S4');
  h.eq(ownMilestoneOfTask('验收收口', '方案文档：plans/x.md（§5 S4）', ['S']), 'S4', 'S2-3 描述 §5 句式 => S4');
  h.eq(ownMilestoneOfTask('方案实施', 'S4 由本任务负责', ['S']), null, 'S2-4 负标本：正文仅提到 S4 不算自身里程碑');
  h.eq(ownMilestoneOfTask('S4 验收收口', '', undefined), null, 'S2-5 缺省号段只认 M：未给 allowed 时 S4 不命中');

  // ── ① 里程碑 hint 过滤（纯函数） ──
  const board = [
    { milestone: 'S0', status: 'done' },
    { milestone: 'S1', status: 'done' },
    { milestone: 'S2', status: 'pending' },
    { milestone: 'S3', status: 'pending' },
    { milestone: 'S4', status: 'pending' },
    { milestone: 'S5', status: 'pending' },
  ];
  const filtered = filterDecomposeMilestoneHint('S0 A、S1 B、S2 C、S3 D、S4 E、S5 F（可选）', board, null);
  h.eq(filtered.hint, 'S2 C、S3 D、S4 E', 'S2-6 过滤板上已完成（S0/S1）与可选（S5）');
  h.eq(filtered.skipped, ['S0 A', 'S1 B', 'S5 F（可选）'], 'S2-7 被跳过的标签如实交出');

  const unchanged = filterDecomposeMilestoneHint(
    'S1 甲、S2 乙',
    [{ milestone: 'S1', status: 'pending' }, { milestone: 'S2', status: 'pending' }],
    null,
  );
  h.eq(unchanged.hint, 'S1 甲、S2 乙', 'S2-8 无 done/可选 => hint 逐字不变');
  h.eq(unchanged.skipped, [], 'S2-9 无跳过项时 skipped 为空');

  const oneLeft = filterDecomposeMilestoneHint(
    'S1 甲、S2 乙',
    [{ milestone: 'S1', status: 'done' }, { milestone: 'S2', status: 'pending' }],
    null,
  );
  h.eq(oneLeft.hint, '', 'S2-10 过滤后不足 2 个标签 => hint 为空（逐字回旧行为）');

  // ── ② 静态接线（按符号/语句形状，不按行号） ──
  const src = fs.readFileSync(path.join(h.root, h.A, 'src/main/core/task-decompose.ts'), 'utf-8');
  const start = src.indexOf('export async function autoDecomposeForTask(');
  const body = start >= 0 ? src.slice(start) : '';
  const ownIdx = body.indexOf('const own = ownMilestoneOfTask(');
  const depsIdx = body.indexOf('await opts.getDeps()');
  const ownReturnIdx = ownIdx >= 0 ? body.indexOf('return null;', ownIdx) : -1;

  h.ok(start >= 0, 'S2-11 autoDecomposeForTask 仍在册');
  h.ok(ownIdx > 0, 'S2-12 自身里程碑判据已接线（ownMilestoneOfTask）');
  h.ok(depsIdx > ownIdx, 'S2-13 getDeps 在自身里程碑判据之后（惰性取依赖）');
  h.ok(ownReturnIdx > ownIdx && ownReturnIdx < depsIdx, 'S2-14 命中自身里程碑即 return null，且在 getDeps 之前');
  h.ok(body.includes('不再自动整案拆解'), 'S2-15 跳过整案拆解有一行如实留痕');
  h.ok(body.indexOf('filterDecomposeMilestoneHint(') > ownIdx, 'S2-16 plan 级任务已接 hint 过滤器');
  h.ok(/const milestoneHint = filtered\.hint;/.test(body), 'S2-17 decomposeTask 使用过滤后的 hint');
  h.ok(body.includes('const rawMilestoneHint = fromDocs || milestoneHintOf('), 'S2-18 原始 hint 来源未改（scheme_ref 优先，再回落文件路径）');

  // ── ③ 端到端：自身里程碑任务直接返回 null，且**不取拆解依赖**（不碰模型端点） ──
  {
    const db = h.mkdb();
    db.prepare("INSERT INTO wa_tasks (id, project_id, title, description, status, context_json) VALUES ('t_plan','p','方案','','completed','{}')").run();
    for (const ms of ['S0', 'S1', 'S2', 'S3', 'S4', 'S5']) {
      db.prepare(
        "INSERT INTO wa_plan_milestones (id, project_id, plan_task_id, milestone, status) VALUES (?, 'p', 't_plan', ?, ?)",
      ).run(`m_${ms}`, ms, ms === 'S0' || ms === 'S1' ? 'done' : 'pending');
    }
    const s4desc = '按所属方案任务的 S4 实施。\n方案文档：plans/x.md（§5 S4）';
    db.prepare(
      "INSERT INTO wa_tasks (id, project_id, title, description, status, context_json) VALUES ('t_s4','p','S4 验收收口',?,'pending',?)",
    ).run(s4desc, JSON.stringify({ scheme_ref: { plan_task_id: 't_plan' } }));

    let depsCalled = false;
    const r = await autoDecomposeForTask({
      db, taskId: 't_s4', projectId: 'p', goal: `S4 验收收口\n${s4desc}`, depth: 0,
      getDeps: async () => { depsCalled = true; throw new Error('must not call deps'); },
      label: '任务启动', noDepWhen: '立即启动',
    });
    h.eq(r, null, 'S2-19 自身里程碑任务 => autoDecomposeForTask 返回 null');
    h.eq(depsCalled, false, 'S2-20 自身里程碑任务不取拆解依赖（不碰模型端点）');
    const kidCount = (db.prepare("SELECT COUNT(*) c FROM wa_tasks WHERE parent_task_id='t_s4'").get() as { c: number }).c;
    h.eq(kidCount, 0, 'S2-21 自身里程碑任务不再建 S0–S5 子任务（0 个子任务）');
    const conv = db.prepare("SELECT COUNT(*) c FROM wa_task_conversations WHERE task_id='t_s4' AND content LIKE '%不再自动整案拆解%'").get() as { c: number };
    h.eq(conv.c, 1, 'S2-22 跳过整案拆解留下 1 条如实会话');
  }
}
