/**
 * zx_20261203_4 S5「一致」——里程碑自身绑定 / 题面快照 / 未提交提示。
 *
 * 断言口径：
 *   · `implemented_is_plan` 投影与 UI 标记；
 *   · `schemeDocStaleOf`：文档 mtime 晚于任务 created_at ⇒ stale；晚于/无 scheme_ref/文件缺失 ⇒ 不误报；
 *   · 收口 checks 的未提交条目在详情页升格为 warn。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { RrHarness } from '../rr_zx_20261203_4.js';
import { stripKeepingLines } from '../lib/rr-pins.js';
import { schemeDocStaleOf } from '../../apps/worker-ant-desktop/src/main/core/scheme-doc-stale.js';

export function runS5(h: RrHarness): void {
  console.log('\n=== S5 一致：里程碑自身 / 题面快照 / 未提交 ===');

  // ── S5-a 题面快照 stale 判据（真库夹具 + 临时文件）─────────────────────
  {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rr-zx-20261203-4-doc-'));
    const doc = path.join(dir, 'plan.md');
    fs.writeFileSync(doc, '# 方案\n', 'utf-8');
    const mtime = new Date('2026-12-02T00:00:00.000Z');
    fs.utimesSync(doc, mtime, mtime);

    const db = h.mkdb();
    db.prepare("INSERT INTO wa_tasks (id, project_id, title, status) VALUES ('t_plan','p','方案','completed')").run();
    db.prepare("INSERT INTO wa_deliverables (id, project_id, task_id, type, name, file_path) VALUES ('d1','p','t_plan','doc','方案文档',?)").run(doc);
    const task = { id: 't_impl', created_at: '2026-12-01 00:00:00', context_json: '{"scheme_ref":{"plan_task_id":"t_plan"}}' };

    const stale = schemeDocStaleOf(db, task);
    h.ok(!!stale && stale.stale === true, 'S5-a1 文档晚于任务创建 ⇒ stale');
    h.eq(stale?.docPath, doc, 'S5-a2 回传真实文档路径');

    const fresh = schemeDocStaleOf(db, { ...task, created_at: '2026-12-03 00:00:00' });
    h.ok(!!fresh && fresh.stale === false, 'S5-a3 任务创建晚于文档 ⇒ 不 stale');
    h.eq(schemeDocStaleOf(db, { ...task, context_json: '{}' }), null, 'S5-a4 无 scheme_ref ⇒ null（不编造）');
    h.eq(schemeDocStaleOf(db, { ...task, created_at: 'not-a-date' }), null, 'S5-a5 created_at 不可解析 ⇒ null');

    fs.rmSync(dir, { recursive: true, force: true });
  }

  // ── S5-b 接线：implemented_is_plan / 快照 / 未提交 ─────────────────────
  {
    const root = h.root;
    const read = (p: string): string => stripKeepingLines(fs.readFileSync(path.join(root, p), 'utf-8')).join('\n');
    const admin = read('apps/worker-ant-desktop/src/main/ipc/admin.ipc.ts');
    h.ok(/implemented_is_plan/.test(admin), 'S5-b1 plan:milestones 投影 implemented_is_plan');

    const ms = read('apps/worker-ant-desktop/renderer/src/components/task/TaskMilestones.tsx');
    h.ok(/implemented_is_plan/.test(ms) && /方案任务自身/.test(ms), 'S5-b2 方案任务自身有 warn 标记');

    const projectIpc = read('apps/worker-ant-desktop/src/main/ipc/project.ipc.ts');
    h.ok(/schemeDocStaleOf/.test(projectIpc) && /schemeDocStale:/.test(projectIpc), 'S5-b3 task:get 投影 schemeDocStale');

    const page = read('apps/worker-ant-desktop/renderer/src/pages/TaskDetailPage.tsx');
    const hook = read('apps/worker-ant-desktop/renderer/src/hooks/useSchemeDocStale.ts');
    const boardHook = read('apps/worker-ant-desktop/renderer/src/hooks/useMilestoneBoard.ts');
    h.ok(/applySchemeDocStale/.test(page) && /schemeDocStale\s*\}\}/.test(page), 'S5-b4 页面经 hook 读写并透传 schemeDocStale');
    h.ok(/setSchemeDocStale/.test(hook) && /useSchemeDocStale/.test(boardHook), 'S5-b4b stale 状态收在 hook，并由 useMilestoneBoard 统一出口');

    const close = read('apps/worker-ant-desktop/renderer/src/components/task/TaskCloseMeta.tsx');
    h.ok(/未提交\/未跟踪条目/.test(close) && /未提交改动/.test(close), 'S5-b5 未提交条目在收口块升格');
  }
}
