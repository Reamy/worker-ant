import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type Database from 'better-sqlite3';
import type { RrHarness } from '../rr_zx_20261206_1.js';
import { stripKeepingLines } from '../lib/rr-pins.js';
// 直引生产实现：被删/改名即编译期失败。
import { crossTaskDeliverableRefusal } from '../../apps/worker-ant-desktop/src/main/core/tools/write.js';
import { snapshotDocDeliverablesAtFinalize } from '../../apps/worker-ant-desktop/src/main/core/tools/control-finalize.js';

/** S20 交付物防同名覆盖 + 终稿快照 + 外部改动可见。 */
export async function runS20(h: RrHarness): Promise<void> {
  console.log('\n=== S20 交付物防覆盖 + 终稿快照 ===');

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'rr-zx-20261206-1-s20-'));
  try {
    const db = h.mkdb() as Database.Database;
    const docPath = path.join(tmp, 'doc.md');
    fs.writeFileSync(docPath, '终稿内容', 'utf-8');
    db.prepare("INSERT INTO wa_tasks (id, project_id, title, status) VALUES ('a','p','A','running')").run();
    db.prepare("INSERT INTO wa_tasks (id, project_id, title, status) VALUES ('b','p','B','running')").run();
    db.prepare("INSERT INTO wa_deliverables (id, project_id, task_id, type, name, file_path, status) VALUES ('d1','p','a','doc','文档',?,'completed')").run(docPath);

    // ── 1. 跨任务覆盖守卫：B 写 A 的成果 ⇒ 拒绝；A 自己 ⇒ 放行；未登记 ⇒ 放行 ─────────
    const byB = crossTaskDeliverableRefusal(db, 'p', docPath, 'b');
    h.ok(!!byB, 'B 写 A 的成果 ⇒ 拒绝');
    h.eq(byB?.ownerTaskId, 'a', '拒绝回执带归属任务 id');
    h.ok((byB?.error ?? '').includes('跨任务覆盖已被拒绝'), '拒绝文案说清是跨任务');
    h.eq(crossTaskDeliverableRefusal(db, 'p', docPath, 'a'), null, 'A 写自己的成果 ⇒ 放行');
    h.eq(crossTaskDeliverableRefusal(db, 'p', path.join(tmp, 'other.md'), 'b'), null, '未登记路径 ⇒ 放行');

    // ── 2. 终稿快照：收口时把当前磁盘内容补成最新版本；幂等 ────────────────────────
    const oldContent = '旧内容';
    db.prepare("INSERT INTO wa_deliverable_versions (id, deliverable_id, file_path, content_snapshot, size, version, changed_by) VALUES ('v1','d1',?,?,?,1,'a')").run(docPath, oldContent, oldContent.length);
    const checks: string[] = [];
    await snapshotDocDeliverablesAtFinalize(db, 'a', checks);
    const latest = db.prepare("SELECT content_snapshot, size, version, changed_by FROM wa_deliverable_versions WHERE deliverable_id='d1' ORDER BY version DESC LIMIT 1").get() as { content_snapshot: string; size: number; version: number; changed_by: string };
    h.eq(latest.content_snapshot, '终稿内容', '最新快照 = 当前文件内容');
    h.eq(latest.size, '终稿内容'.length, '快照 size 落字符数');
    h.eq(latest.version, 2, '版本号递增到 2');
    h.eq(latest.changed_by, 'a', 'changed_by 落本任务');
    h.ok(checks.some((c) => c.includes('终稿快照已补 1 件')), '收口账有终稿快照回执');
    const before = (db.prepare("SELECT COUNT(*) AS c FROM wa_deliverable_versions WHERE deliverable_id='d1'").get() as { c: number }).c;
    await snapshotDocDeliverablesAtFinalize(db, 'a', checks);
    const after = (db.prepare("SELECT COUNT(*) AS c FROM wa_deliverable_versions WHERE deliverable_id='d1'").get() as { c: number }).c;
    h.eq(after, before, '同内容再次收口不重复补快照（幂等）');

    // ── 3. 接线：write/edit 都过守卫；收口调快照；预览带 file_changed ──────────────
    const writeSrc = stripKeepingLines(fs.readFileSync(path.join(h.root, h.A, 'src/main/core/tools/write.ts'), 'utf-8')).join('\n');
    h.ok((writeSrc.match(/crossTaskDeliverableRefusal\(/g) ?? []).length >= 2, 'write_file 与 edit_file 都接跨任务守卫');
    const finSrc = stripKeepingLines(fs.readFileSync(path.join(h.root, h.A, 'src/main/core/tools/control-finalize.ts'), 'utf-8')).join('\n');
    h.ok(finSrc.includes('snapshotDocDeliverablesAtFinalize(db, taskId'), '收口成功前调终稿快照');
    const ipcSrc = stripKeepingLines(fs.readFileSync(path.join(h.root, h.A, 'src/main/ipc/project.ipc.ts'), 'utf-8')).join('\n');
    h.ok(ipcSrc.includes('file_changed: fileChanged'), '预览载荷带 file_changed');
    const pageSrc = stripKeepingLines(fs.readFileSync(path.join(h.root, h.A, 'renderer/src/pages/DeliverablesPage.tsx'), 'utf-8')).join('\n');
    h.ok(pageSrc.includes('preview.fileChanged === true'), '成果预览有“文件已被外部改动”提示');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}
