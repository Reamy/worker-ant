/**
 * zx_20261223_3 B2 受控复跑：推广账本周账 11 列（form / paid / faq_top3）。
 *
 * 分组：
 *   A 纯函数：新字段校验正反标本 + 缺省 null 不补 0 + 周汇总 paid + 周账 Markdown 11 列与旧行兼容
 *   B 工具：promotion_ledger append/week 真跑（新字段落盘 + 审计带 form/paid）
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  appendPromotionPost,
  buildWeekReport,
  summarizePromotionWeek,
  validatePromotionPostInput,
  type PromotionPost,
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
  console.log('\n【A】新字段校验与周账 11 列');
  {
    const v1 = validatePromotionPostInput({
      platform: 'toutiao', title: '标题', url: 'https://mp.toutiao.com/a',
      form: ' 微头条 ', paid: 1, faq_top3: ['怎么装？', '多少钱？', '代码出门吗？'],
    });
    ok(v1.ok, 'A1 合法 form/paid/faq_top3 通过');
    if (v1.ok) eq([v1.value.form, v1.value.paid, v1.value.faq_top3], ['微头条', 1, ['怎么装？', '多少钱？', '代码出门吗？']], 'A2 归一与保留顺序');

    const v2 = validatePromotionPostInput({ platform: 'wechat', title: 't', url: 'https://mp.weixin.qq.com/s/a', faq_top3: '问一；问二\n问三' });
    ok(v2.ok && JSON.stringify(v2.value.faq_top3) === JSON.stringify(['问一', '问二', '问三']), 'A3 faq_top3 可为分号/换行分隔字符串');

    const v3 = validatePromotionPostInput({ platform: 'zhihu', title: 't', url: 'https://www.zhihu.com/q/1' });
    ok(v3.ok && v3.value.form === null && v3.value.paid === null && v3.value.faq_top3 === null, 'A4 缺省字段为 null（不补 0）');

    ok(!validatePromotionPostInput({ platform: 'zhihu', title: 't', url: 'https://www.zhihu.com/q/1', faq_top3: ['a', 'b', 'c', 'd'] }).ok, 'A5 faq_top3 超过 3 项拒');
    ok(!validatePromotionPostInput({ platform: 'zhihu', title: 't', url: 'https://www.zhihu.com/q/1', faq_top3: ['x'.repeat(81)] }).ok, 'A6 faq_top3 单项超 80 字拒');
    ok(!validatePromotionPostInput({ platform: 'zhihu', title: 't', url: 'https://www.zhihu.com/q/1', paid: -1 }).ok, 'A7 paid 负数拒');
    ok(!validatePromotionPostInput({ platform: 'zhihu', title: 't', url: 'https://www.zhihu.com/q/1', form: '形'.repeat(41) }).ok, 'A8 form 超 40 字拒');

    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), `${SELF}-`));
    try {
      const r1 = appendPromotionPost(tmp, {
        platform: 'toutiao', title: '发布一', url: 'https://mp.toutiao.com/1',
        published_at: '2026-12-22T10:00:00.000Z', reads: 100, interactions: 5, leads: 1, paid: 1,
        form: '微头条', faq_top3: ['怎么装？', '多少钱？'],
      }, { now: () => new Date('2026-12-22T10:00:00.000Z'), id: () => 'p1' });
      ok(r1.ok, 'A9 append 新字段成功');
      if (r1.ok) eq([r1.post.form, r1.post.paid, r1.post.faq_top3], ['微头条', 1, ['怎么装？', '多少钱？']], 'A10 落盘字段正确');
      const r2 = appendPromotionPost(tmp, {
        platform: 'wechat', title: '发布二', url: 'https://mp.weixin.qq.com/s/abc',
        published_at: '2026-12-23T01:00:00.000Z',
      }, { now: () => new Date('2026-12-23T00:00:00.000Z'), id: () => 'p2' });
      ok(r2.ok, 'A11 append 旧调用（无新字段）仍成功');
      if (r2.ok) eq([r2.post.form, r2.post.paid, r2.post.faq_top3], [null, null, null], 'A12 旧调用新字段为 null');

      // 模拟旧版账本行（根本没有 form/paid/faq_top3 键）
      const legacy: PromotionPost = {
        id: 'promo-legacy', platform: 'zhihu', title: '旧行', url: 'https://www.zhihu.com/q/9',
        published_at: '2026-12-22T12:00:00.000Z', screenshot_path: null,
        reads: 30, interactions: 2, leads: null, note: '', created_at: '2026-12-22T12:00:00.000Z',
      };
      const reports = buildWeekReport(tmp, { week_start: '2026-12-21', next_focus: '只改标题' });
      ok(reports.ok, 'A13 buildWeekReport 成功');
      if (reports.ok) {
        eq([reports.summary.totals.posts, reports.summary.totals.paid, reports.summary.totals.paid_reported], [2, 1, 1], 'A14 周汇总 paid 聚合（仅已报计入）');
        const tt = reports.summary.by_platform.find((p) => p.platform === 'toutiao');
        const wx = reports.summary.by_platform.find((p) => p.platform === 'wechat');
        eq([tt?.paid, tt?.paid_reported, wx?.paid, wx?.paid_reported], [1, 1, null, 0], 'A15 按平台 paid 聚合不补 0');
        const md = reports.summary.markdown;
        ok(md.includes('- 付费：1（已报 1 条）'), 'A16 周账含付费合计行');
        ok(md.includes('| 平台 | 发布 | 阅读/曝光 | 互动/评论 | 报名/线索 | 付费 |'), 'A17 平台表含付费列');
        ok(md.includes('| 日期(UTC) | 平台 | 标题 | 形态 | 链接 | 阅读 | 互动 | 报名 | 付费 | 高频问题 Top 3 | 截图/备注 |'), 'A18 逐条表 11 列齐');
        ok(md.includes('| 微头条 |') && md.includes('| 1 | 怎么装？；多少钱？ |'), 'A19 新字段渲染（形态/付费/高频问题）');
        ok(md.includes('| 微信公众号 | 发布二 | — | https://mp.weixin.qq.com/s/abc | 无数据 | 无数据 | 无数据 | 无数据 | — | — |'), 'A20 未填字段显示 —/无数据（不补 0）');
        ok(md.includes('下周只改哪一件事：只改标题'), 'A21 next_focus 保留');
        eq(reports.summary.missing_metrics_posts, 1, 'A22 missing_metrics_posts 口径不变（reads/interactions/leads）');
      }
      // 旧行直接送 summarize（缺字段）不抛且渲染为占位
      const sumLegacy = summarizePromotionWeek([legacy], '2026-12-21', null);
      ok(sumLegacy.markdown.includes('| 旧行 | — | https://www.zhihu.com/q/9 | 30 | 2 | 无数据 | 无数据 | — |'), 'A23 旧行缺新字段兼容渲染（— / 无数据）');
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  }

  console.log('\n【B】工具 promotion_ledger 新字段');
  {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), `${SELF}-tool-`));
    try {
      const db = new DatabaseSync(':memory:');
      db.exec(`CREATE TABLE wa_audit_events (id TEXT PRIMARY KEY, actor_kind TEXT NOT NULL DEFAULT '', actor_ref TEXT NOT NULL DEFAULT '', action TEXT NOT NULL, target_type TEXT NOT NULL DEFAULT '', target_id TEXT NOT NULL DEFAULT '', detail_json TEXT NOT NULL DEFAULT '{}', created_at TEXT DEFAULT (datetime('now')))`);
      const deps = { db, ctx: { dataDir: tmp }, taskId: 'task-b2', projectId: 'p1', workingDir: tmp, logger: { info: () => {}, warn: () => {}, error: () => {} } } as never as Parameters<typeof promotionTools>[0];
      const tool = promotionTools(deps).promotion_ledger;
      const run = async (args: Record<string, unknown>) => JSON.parse(await (tool.execute as (a: unknown) => Promise<string>)(args)) as Record<string, unknown>;
      const r = await run({ action: 'append', platform: 'toutiao', title: '工具记一条', url: 'https://mp.toutiao.com/x', form: '图文', paid: 0, faq_top3: ['问一'] });
      eq(r.ok, true, 'B1 工具 append 新字段成功');
      const post = r.post as { form?: string; paid?: number; faq_top3?: string[] };
      eq([post.form, post.paid, post.faq_top3], ['图文', 0, ['问一']], 'B2 回包保留新字段（paid=0 不当作缺省）');
      const row = db.prepare("SELECT detail_json FROM wa_audit_events WHERE action = 'promotion.ledger.append'").get() as { detail_json?: string } | undefined;
      ok(!!row && String(row.detail_json).includes('"form":"图文"') && String(row.detail_json).includes('"paid":0'), 'B3 审计带 form/paid');
      const bad = await run({ action: 'append', platform: 'toutiao', title: 'x', url: 'https://mp.toutiao.com/y', faq_top3: ['a', 'b', 'c', 'd'] });
      eq(bad.ok, false, 'B4 超 3 项 faq_top3 拒');
      const w = await run({ action: 'week', week_start: '2026-12-21' });
      eq(w.ok, true, 'B5 week 生成成功');
      ok(String((w.summary as { markdown?: string })?.markdown ?? '').includes('| 形态 |'), 'B6 周账 markdown 含形态列');
      db.close();
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  }

  console.log('\n【C】工具描述同步');
  {
    const src = fs.readFileSync(path.join(__dirname, '..', 'apps/worker-ant-desktop/src/main/core/tools/promotion.ts'), 'utf-8');
    ok(src.includes('form=形态') && src.includes('faq_top3=高频问题') && src.includes('11 列'), 'C1 promotion_ledger 描述含新字段与 11 列');
  }

  console.log(`\n[${SELF}] ${pass} passed, ${fail} failed`);
  if (fail > 0) process.exit(1);
}

void main().catch((e) => {
  console.error(`\n[${SELF}] 运行失败：${(e as Error).stack ?? (e as Error).message}`);
  process.exit(1);
});
