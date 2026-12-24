/**
 * zx_20261222_5 B3 受控复跑：周账 Markdown 落盘导出。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  appendPromotionPost,
  buildWeekReport,
  promotionDir,
} from '../apps/worker-ant-desktop/src/main/core/promotion-ledger.js';
import { promotionTools } from '../apps/worker-ant-desktop/src/main/core/tools/promotion.js';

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

const SELF = path.basename(__filename).replace(/\.ts$/, '');

async function main(): Promise<void> {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), `${SELF}-`));
  try {
    const a = appendPromotionPost(tmp, { platform: 'toutiao', title: '周账测试', url: 'https://mp.toutiao.com/x', published_at: '2026-12-22T03:00:00.000Z', reads: 100 },
      { now: () => new Date('2026-12-22T03:00:00.000Z'), id: () => 'w1' });
    ok(a.ok, 'A1 准备一条发布记录');

    const r = buildWeekReport(tmp, { week_start: '2026-12-21', next_focus: '只改标题', now: () => new Date('2026-12-22T04:00:00.000Z') });
    ok(r.ok, 'A2 buildWeekReport 成功');
    if (r.ok) {
      const expectedPath = path.join(promotionDir(tmp), 'weekly', '2026-12-21.md');
      eq(r.summary.markdown_path, expectedPath, 'A3 markdown_path = <dataDir>/promotion/weekly/<week_start>.md');
      ok(fs.existsSync(expectedPath), 'A4 周账文件已落盘');
      const text = fs.existsSync(expectedPath) ? fs.readFileSync(expectedPath, 'utf-8') : '';
      ok(text.includes('# 推广周账（2026-12-21 ~ 2026-12-27 UTC）') && text.includes('下周只改哪一件事：只改标题'), 'A5 文件内容含周标题与 next_focus');
      eq(text, r.summary.markdown, 'A6 文件内容与回包 markdown 一致');
    }

    // 再次生成（改 focus）覆盖同一周文件
    const r2 = buildWeekReport(tmp, { week_start: '2026-12-21', next_focus: '改首图', now: () => new Date('2026-12-27T04:00:00.000Z') });
    ok(r2.ok, 'A7 再次生成周账成功');
    const file2 = fs.readFileSync(path.join(promotionDir(tmp), 'weekly', '2026-12-21.md'), 'utf-8');
    ok(file2.includes('下周只改哪一件事：改首图') && !file2.includes('下周只改哪一件事：只改标题'), 'A8 同周文件被最新内容覆盖');

    const db = new DatabaseSync(':memory:');
    db.exec("CREATE TABLE wa_audit_events (id TEXT PRIMARY KEY, actor_kind TEXT NOT NULL DEFAULT '', actor_ref TEXT NOT NULL DEFAULT '', action TEXT NOT NULL, target_type TEXT NOT NULL DEFAULT '', target_id TEXT NOT NULL DEFAULT '', detail_json TEXT NOT NULL DEFAULT '{}', created_at TEXT DEFAULT (datetime('now')))");
    const deps = { db, ctx: { dataDir: tmp }, taskId: 'task-b3', projectId: 'p1', workingDir: tmp, logger: { info: () => {}, warn: () => {}, error: () => {} } } as never as Parameters<typeof promotionTools>[0];
    const tool = promotionTools(deps).promotion_ledger;
    const out = JSON.parse(await (tool.execute as (a: unknown) => Promise<string>)({ action: 'week', week_start: '2026-12-21' })) as { ok: boolean; summary?: { markdown_path?: string } };
    eq(out.ok, true, 'A9 工具 week 成功');
    ok(String(out.summary?.markdown_path ?? '').endsWith(path.join('promotion', 'weekly', '2026-12-21.md')), 'A10 工具回包带 markdown_path');
    ok(fs.existsSync(String(out.summary?.markdown_path ?? '')), 'A11 工具调用后文件存在');
    // 坏 week_start 不落文件、不抛
    const bad = JSON.parse(await (tool.execute as (a: unknown) => Promise<string>)({ action: 'week', week_start: '2026-99-99' })) as { ok: boolean };
    eq(bad.ok, false, 'A12 非法 week_start 返回 ok:false');
    db.close();
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
  console.log(`\n[${SELF}] ${pass} passed, ${fail} failed`);
  if (fail > 0) process.exit(1);
}

void main().catch((e) => {
  console.error(`\n[${SELF}] 运行失败：${(e as Error).stack ?? (e as Error).message}`);
  process.exit(1);
});
