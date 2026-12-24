/**
 * zx_20261224_1 B2 受控复跑：`promotion_ledger update` 指标回写。
 *
 * 分组：
 *   A 纯函数 updatePromotionPost：按 id/url 定位、只更新指标、拒绝改身份字段、空/未知目标拒、坏行拒、原子写、周账不虚增
 *   B 工具 promotion_ledger action=update：回包/审计 0→1/错误信封
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  appendPromotionPost,
  buildWeekReport,
  listPromotionPosts,
  updatePromotionPost,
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
  console.log('\n【A】updatePromotionPost 纯函数');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), `${SELF}-`));
  try {
    const a1 = appendPromotionPost(tmp, {
      platform: 'toutiao', title: '发布一', url: 'https://mp.toutiao.com/article/1',
      published_at: '2026-12-22T10:00:00.000Z', form: '图文',
    }, { now: () => new Date('2026-12-22T10:05:00.000Z'), id: () => 'fixed-1' });
    const a2 = appendPromotionPost(tmp, {
      platform: 'wechat', title: '发布二', url: 'https://mp.weixin.qq.com/s/abc',
      published_at: '2026-12-23T01:00:00.000Z', form: '长文',
    }, { now: () => new Date('2026-12-23T01:05:00.000Z'), id: () => 'fixed-2' });
    ok(a1.ok && a2.ok, 'A1 夹具两条 append 成功');

    const u1 = updatePromotionPost(tmp, { id: 'promo-fixed-1', reads: 123, interactions: 7, leads: 2, paid: 0 }, { now: () => new Date('2026-12-24T01:00:00.000Z') });
    ok(u1.ok, 'A2 按 id 更新成功');
    if (u1.ok) {
      eq(u1.updated_fields, ['reads', 'interactions', 'leads', 'paid'], 'A3 updated_fields 记录');
      eq([u1.post.reads, u1.post.interactions, u1.post.leads, u1.post.paid, u1.metrics_at], [123, 7, 2, 0, '2026-12-24T01:00:00.000Z'], 'A4 字段与 metrics_at 写入');
      eq([u1.post.id, u1.post.url, u1.post.title, u1.post.platform, u1.post.published_at, u1.post.form], ['promo-fixed-1', 'https://mp.toutiao.com/article/1', '发布一', 'toutiao', '2026-12-22T10:00:00.000Z', '图文'], 'A5 其余字段不变');
    }
    const u2 = updatePromotionPost(tmp, { url: 'https://mp.weixin.qq.com/s/abc', reads: 456, faq_top3: ['问题1', '问题2', '问题3'], note: '次日读数' });
    ok(u2.ok, 'A6 按 url 更新成功');
    if (u2.ok) eq([u2.post.reads, u2.post.faq_top3, u2.post.note], [456, ['问题1', '问题2', '问题3'], '次日读数'], 'A7 url 定位与 faq_top3/note 更新');

    const uNull = updatePromotionPost(tmp, { id: 'promo-fixed-1', reads: null, note: null });
    ok(uNull.ok && uNull.post.reads === null && uNull.post.note === '', 'A8 显式 null/空 → 未采集（reads null, note 空串）');

    // 拒绝项
    ok(!updatePromotionPost(tmp, { reads: 1 }).ok, 'A9 缺定位拒');
    ok(!updatePromotionPost(tmp, { id: 'promo-fixed-1', url: 'https://mp.toutiao.com/article/1', reads: 1 }).ok, 'A10 id 与 url 同给拒');
    ok(!updatePromotionPost(tmp, { id: 'promo-fixed-1' }).ok, 'A11 无可更新字段拒');
    ok(!updatePromotionPost(tmp, { id: 'promo-fixed-1', platform: 'wechat' }).ok, 'A12 拒绝改 platform');
    ok(!updatePromotionPost(tmp, { id: 'promo-fixed-1', title: '新标题' }).ok, 'A13 拒绝改 title');
    ok(!updatePromotionPost(tmp, { id: 'promo-fixed-1', published_at: '2026-12-01T00:00:00Z' }).ok, 'A14 拒绝改 published_at');
    ok(!updatePromotionPost(tmp, { id: 'promo-fixed-1', created_at: '2026-12-01T00:00:00Z' }).ok, 'A15 拒绝改 created_at');
    ok(!updatePromotionPost(tmp, { id: 'promo-nope', reads: 1 }).ok, 'A16 未知 id 拒');
    ok(!updatePromotionPost(tmp, { url: 'https://mp.toutiao.com/article/999', reads: 1 }).ok, 'A17 未知 url 拒');
    ok(!updatePromotionPost(tmp, { url: 'http://mp.toutiao.com/article/1', reads: 1 }).ok, 'A18 非 https url 定位拒');
    ok(!updatePromotionPost(tmp, { id: 'promo-fixed-1', reads: -1 }).ok, 'A19 非法 reads 拒');
    ok(!updatePromotionPost(tmp, { id: 'promo-fixed-1', faq_top3: ['a', 'b', 'c', 'd'] }).ok, 'A20 faq_top3 超 3 项拒');
    ok(!updatePromotionPost(tmp, { id: 'promo-fixed-1', note: 'x'.repeat(501) }).ok, 'A21 note 超长拒');

    const listed = listPromotionPosts(tmp, {});
    ok(listed.ok && listed.posts.length === 2 && listed.bad_lines === 0, 'A22 update 不新增行（仍 2 条）');
    if (listed.ok) ok(listed.posts.every((p) => typeof p.metrics_at === 'string'), 'A23 list 读到 metrics_at');

    const week = buildWeekReport(tmp, { week_start: '2026-12-21', now: () => new Date('2026-12-27T12:00:00.000Z') });
    ok(week.ok && week.summary.totals.posts === 2 && week.summary.totals.reads === 456 && week.summary.totals.reads_reported === 1, 'A24 周账不虚增发布数且读到更新后的读数');
    ok(week.ok && week.summary.missing_metrics_posts === 2, 'A25 未采集指标仍如实缺报（不补 0）');

    // 坏行 → 拒绝改写，原文件不变
    const ledgerPath = path.join(tmp, 'promotion/ledger.jsonl');
    const before = fs.readFileSync(ledgerPath, 'utf-8');
    fs.appendFileSync(ledgerPath, '{bad json}\n');
    const bad = updatePromotionPost(tmp, { id: 'promo-fixed-1', reads: 1 });
    ok(!bad.ok && /无法解析/.test(bad.error ?? ''), 'A26 账本含坏行时拒绝改写');
    const after = fs.readFileSync(ledgerPath, 'utf-8');
    eq(after, `${before}{bad json}\n`, 'A27 拒绝后原文件逐字节不变');
    fs.writeFileSync(ledgerPath, before, 'utf-8');

    // 重复 url 歧义 → 用 id 精确
    appendPromotionPost(tmp, { platform: 'toutiao', title: '重复链接', url: 'https://mp.toutiao.com/article/1', published_at: '2026-12-23T10:00:00.000Z' }, { id: () => 'dup-1' });
    const dup = updatePromotionPost(tmp, { url: 'https://mp.toutiao.com/article/1', reads: 9 });
    ok(!dup.ok && /匹配到 2 条/.test(dup.error ?? ''), 'A28 重复 url 歧义拒并提示用 id');
    const byId = updatePromotionPost(tmp, { id: 'promo-dup-1', reads: 9 });
    ok(byId.ok && byId.post.reads === 9, 'A29 歧义时按 id 可精确定位');

    // 空账本 / 无文件
    const empty = fs.mkdtempSync(path.join(os.tmpdir(), `${SELF}-empty-`));
    try {
      const r = updatePromotionPost(empty, { id: 'promo-x', reads: 1 });
      ok(!r.ok && /不存在/.test(r.error ?? ''), 'A30 账本不存在时明确报错');
    } finally { fs.rmSync(empty, { recursive: true, force: true }); }
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }

  console.log('\n【B】工具 promotion_ledger action=update');
  const tmp2 = fs.mkdtempSync(path.join(os.tmpdir(), `${SELF}-tool-`));
  try {
    const db = new DatabaseSync(':memory:');
    db.exec(`CREATE TABLE wa_audit_events (id TEXT PRIMARY KEY, actor_kind TEXT NOT NULL DEFAULT '', actor_ref TEXT NOT NULL DEFAULT '', action TEXT NOT NULL, target_type TEXT NOT NULL DEFAULT '', target_id TEXT NOT NULL DEFAULT '', detail_json TEXT NOT NULL DEFAULT '{}', created_at TEXT DEFAULT (datetime('now')))`);
    const deps = { db, ctx: { dataDir: tmp2 }, taskId: 'task-b2', projectId: 'p1', workingDir: tmp2, logger: { info: () => {}, warn: () => {}, error: () => {} } } as never as Parameters<typeof promotionTools>[0];
    const tools = promotionTools(deps);
    const run = async (args: Record<string, unknown>) => JSON.parse(await (tools.promotion_ledger.execute as (a: unknown) => Promise<string>)(args)) as Record<string, unknown>;

    const appended = await run({ action: 'append', platform: 'toutiao', title: '工具一条', url: 'https://mp.toutiao.com/x', published_at: '2026-12-22T02:00:00.000Z', reads: 50 });
    eq(appended.ok, true, 'B1 append 成功');
    const post = appended.post as { id: string };
    const updated = await run({ action: 'update', id: post.id, reads: 88, interactions: 3 });
    eq(updated.ok, true, 'B2 update 工具成功');
    ok(Array.isArray(updated.updated_fields) && (updated.updated_fields as string[]).join(',') === 'reads,interactions', 'B3 updated_fields 回包');
    ok(typeof updated.metrics_at === 'string' && (updated.metrics_at as string).length > 10, 'B4 metrics_at 回包');
    const audit = db.prepare("SELECT COUNT(*) AS c FROM wa_audit_events WHERE action = 'promotion.ledger.update'").get() as { c: number };
    eq(audit.c, 1, 'B5 update 审计行 0→1');
    const listed = await run({ action: 'list' });
    const posts = (listed.posts as Array<{ reads: number; interactions: number }>);
    ok(posts.length === 1 && posts[0]?.reads === 88 && posts[0]?.interactions === 3, 'B6 list 读到更新值且仅 1 条');
    const bad = await run({ action: 'update', id: 'promo-nope', reads: 1 });
    eq(bad.ok, false, 'B7 未知 id 返回 ok:false（不抛）');
    const bad2 = await run({ action: 'update', id: post.id, platform: 'wechat', reads: 1 });
    eq(bad2.ok, false, 'B8 禁止改 platform 返回 ok:false');
    const week = await run({ action: 'week', week_start: '2026-12-21' });
    const summary = week.summary as { totals: { posts: number; reads: number | null } };
    ok(week.ok && summary.totals.posts === 1 && summary.totals.reads === 88, 'B9 week 读到更新读数且发布数=1');
    db.close();
  } finally {
    fs.rmSync(tmp2, { recursive: true, force: true });
  }

  console.log(`\n[${SELF}] ${pass} passed, ${fail} failed`);
  if (fail > 0) process.exit(1);
}

void main().catch((e) => {
  console.error(`\n[${SELF}] 运行失败：${(e as Error).stack ?? (e as Error).message}`);
  process.exit(1);
});
