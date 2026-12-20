/**
 * zx_20261220_5 S2 回归 —— 产出物版本历史按需取正文。
 *
 * 覆盖：
 *   A `listDeliverableVersionMeta`：只回元数据（无 content_snapshot）；按 version 降序；
 *     snapshot_bytes 按 UTF-8 实算；truncated 判据；元数据体积远小于含正文全量；
 *   B `getDeliverableVersionContent`：按 deliverable_id+version 精确取一版；越界/错误 id/非法 version → null；
 *     截断版如实带 truncated；
 *   C 静态接线：project.ipc preview 不再 SELECT * 全量版本、改调 listDeliverableVersionMeta；
 *     注册 deliverable:versionContent 并调 getDeliverableVersionContent；渲染层经 deliverables.versionContent 取；
 *     TaskDetailPage 未改（行数棘轮 + 不出现 versionContent）；
 *   D 抽屉「与上一版对比」方向：版本降序数组取 prev = idx+1（不是 idx-1）。
 * 纪律：断言文案不含失败字形；内存库 + 真实现。
 */
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  listDeliverableVersionMeta,
  getDeliverableVersionContent,
} from '../apps/worker-ant-desktop/src/main/core/deliverable-version-view.js';

let pass = 0;
let fail = 0;
function ok(cond: boolean, label: string, detail?: string): void {
  if (cond) { pass++; console.log(`  ok ${label}${detail ? ` — ${detail}` : ''}`); }
  else { fail++; console.error(`  FAIL ${label}${detail ? ` — ${detail}` : ''}`); }
}
function eq(actual: unknown, expect: unknown, label: string): void {
  const a = JSON.stringify(actual); const e = JSON.stringify(expect);
  ok(a === e, label, `${a} vs ${e}`);
}
const root = path.join(__dirname, '..');
const read = (rel: string): string => fs.readFileSync(path.join(root, rel), 'utf-8');

const DDL = `
CREATE TABLE wa_deliverables (
  id TEXT PRIMARY KEY, project_id TEXT, task_id TEXT, type TEXT, name TEXT, description TEXT,
  file_path TEXT, status TEXT, created_at TEXT DEFAULT (datetime('now')), updated_at TEXT
);
CREATE TABLE wa_deliverable_versions (
  id TEXT PRIMARY KEY, deliverable_id TEXT REFERENCES wa_deliverables(id),
  file_path TEXT NOT NULL, content_snapshot TEXT NOT NULL, size INTEGER NOT NULL,
  version INTEGER NOT NULL DEFAULT 1, changed_by TEXT, created_at TEXT DEFAULT (datetime('now'))
);
`;
function mkdb(): DatabaseSync {
  const d = new DatabaseSync(':memory:');
  d.exec(DDL);
  return d;
}
function seed(d: DatabaseSync): void {
  d.prepare("INSERT INTO wa_deliverables (id, project_id, task_id, type, name, status) VALUES ('d1','p1','t1','doc','x','completed')").run();
  const ins = d.prepare('INSERT INTO wa_deliverable_versions (id, deliverable_id, file_path, content_snapshot, size, version, changed_by, created_at) VALUES (?,?,?,?,?,?,?,?)');
  const c1 = 'hello 世界';
  const c2 = '中'.repeat(35000); // 截断快照标本（全文 60000 字符 > 快照 35000 字符）
  const c3 = 'x';
  ins.run('v1', 'd1', '/f.md', c1, c1.length, 1, 'task-a', '2026-12-01 00:00:00');
  ins.run('v2', 'd1', '/f.md', c2, 60000, 2, 'task-b', '2026-12-02 00:00:00');
  ins.run('v3', 'd1', '/f.md', c3, c3.length, 3, 'task-c', '2026-12-03 00:00:00');
  // 另一产出物的一版（验证按 deliverable_id 隔离）
  d.prepare("INSERT INTO wa_deliverables (id, project_id, task_id, type, name, status) VALUES ('other','p1','t2','doc','y','completed')").run();
  d.prepare('INSERT INTO wa_deliverable_versions (id, deliverable_id, file_path, content_snapshot, size, version, changed_by) VALUES (?,?,?,?,?,?,?)')
    .run('o1', 'other', '/g.md', 'other', 5, 1, 'task-x');
}

function main(): void {
  console.log('\n【A】listDeliverableVersionMeta：只回元数据');
  {
    const d = mkdb(); seed(d);
    const metas = listDeliverableVersionMeta(d as never, 'd1');
    eq(metas.map((m) => m.version), [3, 2, 1], 'A-1 版本按 DESC 排列');
    ok(metas.length === 3 && metas.every((m) => !('content_snapshot' in (m as unknown as Record<string, unknown>))),
      'A-2 元数据对象不含 content_snapshot 键');
    const m1 = metas.find((m) => m.version === 1)!;
    const m2 = metas.find((m) => m.version === 2)!;
    const m3 = metas.find((m) => m.version === 3)!;
    eq(m1.snapshot_chars, 'hello 世界'.length, 'A-3 v1 snapshot_chars');
    eq(m1.snapshot_bytes, Buffer.byteLength('hello 世界', 'utf8'), 'A-4 v1 snapshot_bytes = UTF-8 实算字节');
    eq(m1.truncated, false, 'A-5 v1 truncated=false');
    eq(m1.changed_by, 'task-a', 'A-6 changed_by 透出');
    eq(m2.snapshot_chars, 35000, 'A-7 v2 snapshot_chars=35000');
    eq(m2.size, 60000, 'A-8 v2 size 保留全文 60000 字符');
    eq(m2.snapshot_bytes, Buffer.byteLength('中'.repeat(35000), 'utf8'), 'A-9 v2 snapshot_bytes = 快照 UTF-8 字节（105000）');
    eq(m2.truncated, true, 'A-10 v2 truncated=true（size > snapshot_chars）');
    eq(m3.truncated, false, 'A-11 v3 truncated=false');
    // 体量孤证：元数据 JSON 远小于含正文全量 JSON
    const full = d.prepare('SELECT * FROM wa_deliverable_versions WHERE deliverable_id = ? ORDER BY version DESC').all('d1');
    const metaJson = JSON.stringify(metas);
    const fullJson = JSON.stringify(full);
    ok(metaJson.length * 20 < fullJson.length, 'A-12 元数据体积 < 含正文全量的 5%', `meta=${metaJson.length}B full=${fullJson.length}B`);
    eq(listDeliverableVersionMeta(d as never, 'nope'), [], 'A-13 不存在的产出物返回空数组');
    const empty = new DatabaseSync(':memory:');
    eq(listDeliverableVersionMeta(empty as never, 'd1'), [], 'A-14 缺表返回空数组不抛');
    eq(listDeliverableVersionMeta(d as never, ''), [], 'A-15 空 id 返回空数组');
  }

  console.log('\n【B】getDeliverableVersionContent：按需取单版正文');
  {
    const d = mkdb(); seed(d);
    const v1 = getDeliverableVersionContent(d as never, 'd1', 1);
    ok(!!v1, 'B-1 v1 可得');
    eq(v1!.content_snapshot, 'hello 世界', 'B-2 v1 正文逐字相等');
    eq([v1!.version, v1!.size, v1!.truncated, v1!.changed_by], [1, 'hello 世界'.length, false, 'task-a'], 'B-3 v1 元数据齐备');
    const v2 = getDeliverableVersionContent(d as never, 'd1', 2);
    ok(!!v2 && v2.content_snapshot.length === 35000 && v2.truncated === true, 'B-4 v2 截断正文取回 + truncated=true', `${v2?.content_snapshot.length}/${v2?.truncated}`);
    eq(getDeliverableVersionContent(d as never, 'd1', 99), null, 'B-5 越界版本 → null');
    eq(getDeliverableVersionContent(d as never, 'other', 1)?.content_snapshot, 'other', 'B-6 非目标产出物不串档（other 独立取到）');
    eq(getDeliverableVersionContent(d as never, 'd1', 1.5), null, 'B-7 非法 version（小数）→ null');
    eq(getDeliverableVersionContent(d as never, 'd1', 0), null, 'B-8 非法 version（0）→ null');
    eq(getDeliverableVersionContent(d as never, 'nope', 1), null, 'B-9 不存在产出物 → null');
    eq(getDeliverableVersionContent(d as never, '', 1), null, 'B-10 空 id → null');
    const empty = new DatabaseSync(':memory:');
    eq(getDeliverableVersionContent(empty as never, 'd1', 1), null, 'B-11 缺表 → null 不抛');
  }

  console.log('\n【C】静态接线：main / preload 通用 invoke / 渲染层');
  {
    const ipc = read('apps/worker-ant-desktop/src/main/ipc/project.ipc.ts');
    ok(/import \{[^}]*listDeliverableVersionMeta[^}]*getDeliverableVersionContent[^}]*\} from '\.\.\/core\/deliverable-version-view\.js'/.test(ipc),
      'C-1 project.ipc 引入版本视图真源两个函数');
    ok(/const versions = listDeliverableVersionMeta\(db as never, id\);/.test(ipc),
      'C-2 deliverable:preview 的 versions 改调 listDeliverableVersionMeta');
    ok(!/SELECT \* FROM wa_deliverable_versions WHERE deliverable_id = \? ORDER BY version DESC(?! LIMIT 1)/.test(ipc),
      'C-3 反证：preview 不再全量 SELECT * 版本正文');
    ok(/ipcMain\.handle\('deliverable:versionContent'/.test(ipc) && /getDeliverableVersionContent\(db as never, did, Number\(version\)\)/.test(ipc),
      'C-4 注册 deliverable:versionContent 并调 getDeliverableVersionContent');
    const handlerAt = ipc.indexOf("ipcMain.handle('deliverable:versionContent'");
    ok(handlerAt > 0 && /SELECT id FROM wa_deliverables WHERE id = \?/.test(ipc.slice(handlerAt, handlerAt + 500)),
      'C-5 versionContent 先校验产出物存在（不存在返 NOT_FOUND）');
    ok(handlerAt > 0 && /return \{ data: v \}/.test(ipc.slice(handlerAt, handlerAt + 700)),
      'C-6 versionContent 返回 { data: v }（无该版为 null）');

    const lib = read('apps/worker-ant-desktop/renderer/src/lib/ipc.ts');
    ok(/versionContent:\s*\(id: string, version: number\) =>\s*ipcCall<DeliverableVersionContent \| null>\('deliverable:versionContent', \{ id, version \}\)/.test(lib),
      'C-7 renderer ipc 封装 deliverables.versionContent 走同一通道同名参数');

    const page = read('apps/worker-ant-desktop/renderer/src/pages/DeliverablesPage.tsx');
    ok(/deliverables\.versionContent\(versionDelivId, v\.version\)/.test(page), 'C-8 DeliverablesPage 点版本经 versionContent 取单版');
    ok(/Promise\.all\(\[\s*deliverables\.versionContent\(versionDelivId, ver\),\s*deliverables\.versionContent\(versionDelivId, prev\.version\)/.test(page),
      'C-9 DeliverablesPage diff 才取相邻两版正文');
    ok(/versionSizeText\(v\.size, null, \{ snapshot_bytes: v\.snapshot_bytes, truncated: v\.truncated \}\)/.test(page),
      'C-10 版本行大小走元数据（不拉正文）');
    ok(/loadVersions = async[\s\S]{0,700}?const vs = r\?\.versions \|\| \[\];/.test(page) && !/content_snapshot: v\.content_snapshot/.test(page),
      'C-11 loadVersions 只存元数据，不再把 content_snapshot 放进 versions state');

    const drawer = read('apps/worker-ant-desktop/renderer/src/components/DeliverableDrawer.tsx');
    ok(/deliverables\.versionContent\(id, v\.version\)/.test(drawer) && /deliverables\.versionContent\(id, prev\.version\)/.test(drawer),
      'C-12 DeliverableDrawer 点版本/对比经 versionContent 取正文');
    ok(/const prev = idx >= 0 \? versions\[idx \+ 1\] : undefined;/.test(drawer),
      'C-13 抽屉「上一版」方向修正：版本 DESC 数组取 idx+1（旧一版）');
    ok(/v\.version === versions\[versions\.length - 1\]\?\.version/.test(drawer),
      'C-14 对比按钮仅对最早版本禁用（旧实现禁用的是最新版）');

    const tdp = read('apps/worker-ant-desktop/renderer/src/pages/TaskDetailPage.tsx');
    const lines = tdp.split('\n').length;
    ok(lines <= 2777, 'C-15 TaskDetailPage 行数棘轮 ≤2777', String(lines));
    ok(!/versionContent/.test(tdp), 'C-16 TaskDetailPage 未改（不需要 versionContent，preview 自动变小）');

    const view = read('apps/worker-ant-desktop/renderer/src/lib/deliverable-view.ts');
    ok(/meta\?: \{ snapshot_bytes\?: number \| null; truncated\?: boolean \}/.test(view)
      && /快照截断，全文 \$\{chars \?\? '\?'\} 字符/.test(view),
      'C-17 versionSizeText 接受元数据并如实标截断');
  }

  console.log(`\n汇总：pass=${pass} fail=${fail}`);
  if (fail > 0) process.exit(1);
}

main();
