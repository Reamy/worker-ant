/**
 * zx_20261222_4 B3 受控复跑：推广发布账本 / 周账最小闭环（G4）。
 *
 * 分组：
 *   A 纯函数：校验正反标本、append/list、UTC 周一起点、周汇总（未采集为 null 不补 0）、next_focus 后写覆盖
 *   B 工具：promotion_ledger append/list/week 真跑（临时 dataDir）+ 审计行 0→1
 *   C 注册：TOOL_METAS / WORLD_MUTATING_TOOLS / agent-executor 接线（不破坏既有对账）
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  addDaysUtc,
  appendPromotionPost,
  buildWeekReport,
  listPromotionPosts,
  normalizePromotionPlatform,
  promotionWeekStart,
  readWeekFocus,
  saveWeekFocus,
  summarizePromotionWeek,
  validatePromotionPostInput,
  type PromotionPost,
} from '../apps/worker-ant-desktop/src/main/core/promotion-ledger.js';
import { promotionTools, PROMOTION_TOOL_NAMES } from '../apps/worker-ant-desktop/src/main/core/tools/promotion.js';
import { TOOL_METAS } from '../apps/worker-ant-desktop/src/main/core/tool-registry.js';
import { WORLD_MUTATING_TOOLS, mutationGateVerdict } from '../apps/worker-ant-desktop/src/main/core/tools/mutation-gate.js';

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
const SELF = path.basename(__filename).replace(/\.ts$/, '');

async function main(): Promise<void> {
  console.log('\n【A】账本纯函数');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), `${SELF}-`));
  try {
    eq(normalizePromotionPlatform('头条号'), 'toutiao', 'A1 中文平台名归一');
    eq(normalizePromotionPlatform('weixin'), 'wechat', 'A2 别名归一');
    eq(normalizePromotionPlatform('nope'), null, 'A3 未知平台返回 null');

    ok(validatePromotionPostInput({ platform: 'toutiao', title: '标题', url: 'https://mp.toutiao.com/a' }).ok, 'A4 合法入参通过');
    ok(!validatePromotionPostInput({ platform: 'nope', title: 'x', url: 'https://a.com/' }).ok, 'A5 非法平台拒');
    ok(!validatePromotionPostInput({ platform: 'toutiao', title: '', url: 'https://a.com/' }).ok, 'A6 空标题拒');
    ok(!validatePromotionPostInput({ platform: 'toutiao', title: 'x', url: 'http://a.com/' }).ok, 'A7 非 https URL 拒');
    ok(!validatePromotionPostInput({ platform: 'toutiao', title: 'x', url: 'https://a.com/', reads: -1 }).ok, 'A8 负阅读拒');
    ok(!validatePromotionPostInput({ platform: 'toutiao', title: 'x', url: 'https://a.com/', interactions: 1.5 }).ok, 'A9 非整数互动拒');
    ok(!validatePromotionPostInput({ platform: 'toutiao', title: 'x', url: 'https://a.com/', published_at: 'not-date' }).ok, 'A10 坏时间拒');

    const v1 = validatePromotionPostInput({ platform: '头条号', title: ' 一条路径 ', url: 'https://mp.toutiao.com/a', reads: 10, interactions: 2, leads: 1 });
    ok(v1.ok, 'A11 合法入参（中文平台/带空白标题）通过');
    if (v1.ok) {
      eq([v1.value.platform, v1.value.title, v1.value.reads, v1.value.interactions, v1.value.leads], ['toutiao', '一条路径', 10, 2, 1], 'A12 归一字段正确');
    }

    const r1 = appendPromotionPost(tmp, { platform: 'toutiao', title: '发布一', url: 'https://mp.toutiao.com/1', reads: 100, interactions: 5, leads: 1, screenshot_path: 'browser-shots/a.png' },
      { now: () => new Date('2026-12-22T10:00:00.000Z'), id: () => 'fixed-1' });
    ok(r1.ok, 'A13 append 第一条成功');
    if (r1.ok) eq([r1.post.id, r1.post.published_at, r1.post.created_at, r1.post.reads], ['promo-fixed-1', '2026-12-22T10:00:00.000Z', '2026-12-22T10:00:00.000Z', 100], 'A14 append 填 id/UTC/指标');
    const r2 = appendPromotionPost(tmp, { platform: '微信公众号', title: '发布二', url: 'https://mp.weixin.qq.com/s/abc', published_at: '2026-12-23T01:00:00+08:00' },
      { now: () => new Date('2026-12-23T00:00:00.000Z'), id: () => 'fixed-2' });
    ok(r2.ok, 'A15 append 第二条（无指标）成功');
    if (r2.ok) eq([r2.post.reads, r2.post.interactions, r2.post.leads, r2.post.published_at], [null, null, null, '2026-12-22T17:00:00.000Z'], 'A16 未采集指标存 null、时间归 UTC');
    const rNext = appendPromotionPost(tmp, { platform: 'zhihu', title: '下周', url: 'https://www.zhihu.com/question/1', published_at: '2026-12-29T02:00:00.000Z' },
      { now: () => new Date('2026-12-29T02:00:00.000Z'), id: () => 'fixed-3' });
    ok(rNext.ok, 'A17 追加下周记录成功');

    const listed = listPromotionPosts(tmp, { platform: 'wechat' });
    ok(listed.ok && listed.posts.length === 1 && listed.posts[0]?.title === '发布二', 'A18 list 按平台过滤');
    const total = listPromotionPosts(tmp, {});
    ok(total.ok && total.posts.length === 3, 'A19 list 全量 3 条');
    const range = listPromotionPosts(tmp, { since: '2026-12-21', until: '2026-12-27' });
    ok(range.ok && range.posts.length === 2, 'A20 list 按 UTC 日期区间过滤（不含下周）');
    // 坏行不拖垮整本账
    fs.appendFileSync(path.join(tmp, 'promotion/ledger.jsonl'), '{bad json}\n');
    const bad = listPromotionPosts(tmp, {});
    ok(bad.ok && bad.bad_lines === 1 && bad.posts.length === 3, 'A21 坏行计入 bad_lines 且不丢弃好行');

    eq(promotionWeekStart(new Date('2026-12-22T15:00:00.000Z')), '2026-12-21', 'A22 周二 → 本周一 12-21');
    eq(promotionWeekStart(new Date('2026-12-27T23:59:00.000Z')), '2026-12-21', 'A23 周日仍在同一周');
    eq(promotionWeekStart(new Date('2026-12-28T00:00:00.000Z')), '2026-12-28', 'A24 下周一开新周');
    eq(addDaysUtc('2026-12-21', 6), '2026-12-27', 'A25 周起 +6 = 周日');

    const posts = (total.ok ? total.posts : []) as PromotionPost[];
    const sum = summarizePromotionWeek(posts, '2026-12-21', '改标题');
    eq([sum.totals.posts, sum.totals.reads, sum.totals.reads_reported, sum.totals.interactions, sum.totals.leads],
      [2, 100, 1, 5, 1], 'A26 周汇总：未采集不计入总和且不补 0');
    eq(sum.by_platform.map((x) => [x.platform, x.posts]), [['toutiao', 1], ['wechat', 1]], 'A27 按平台聚合');
    eq(sum.missing_metrics_posts, 1, 'A28 缺报发布数=1');
    eq(sum.top_posts[0]?.reads, 100, 'A29 top_posts 按阅读降序（null 在后）');
    ok(sum.markdown.includes('无数据') && sum.markdown.includes('下周只改哪一件事：改标题'), 'A30 Markdown 周账含「无数据」与下周改一件事');
    ok(!sum.markdown.includes('| wechat |') && sum.markdown.includes('微信公众号'), 'A31 Markdown 使用中文平台名');

    const saved = saveWeekFocus(tmp, '2026-12-21', '先改钩子', { now: () => new Date('2026-12-27T12:00:00.000Z') });
    ok(saved.ok, 'A32 保存 next_focus');
    eq(readWeekFocus(tmp, '2026-12-21'), '先改钩子', 'A33 读回 next_focus');
    saveWeekFocus(tmp, '2026-12-21', '改首图', { now: () => new Date('2026-12-27T13:00:00.000Z') });
    eq(readWeekFocus(tmp, '2026-12-21'), '改首图', 'A34 同周后写覆盖前写');

    const report = buildWeekReport(tmp, { week_start: '2026-12-21', next_focus: '只改一处', now: () => new Date('2026-12-22T12:00:00.000Z') });
    ok(report.ok && report.summary.next_focus === '只改一处' && report.summary.totals.posts === 2, 'A35 buildWeekReport 生成周账并写 focus');
    const noFocus = buildWeekReport(tmp, { week_start: '2026-12-21' });
    ok(noFocus.ok && noFocus.summary.next_focus === '只改一处', 'A36 未传 next_focus 保留上周已存 focus');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }

  console.log('\n【B】工具 promotion_ledger（临时 dataDir）');
  const tmp2 = fs.mkdtempSync(path.join(os.tmpdir(), `${SELF}-tool-`));
  try {
    const db = new DatabaseSync(':memory:');
    db.exec(`CREATE TABLE wa_audit_events (id TEXT PRIMARY KEY, actor_kind TEXT NOT NULL DEFAULT '', actor_ref TEXT NOT NULL DEFAULT '', action TEXT NOT NULL, target_type TEXT NOT NULL DEFAULT '', target_id TEXT NOT NULL DEFAULT '', detail_json TEXT NOT NULL DEFAULT '{}', created_at TEXT DEFAULT (datetime('now')))`);
    const deps = { db, ctx: { dataDir: tmp2 }, taskId: 'task-b3', projectId: 'p1', workingDir: tmp2, logger: { info: () => {}, warn: () => {}, error: () => {} } } as never as Parameters<typeof promotionTools>[0];
    const tools = promotionTools(deps);
    const run = async (args: Record<string, unknown>) => JSON.parse(await (tools.promotion_ledger.execute as (a: unknown) => Promise<string>)(args)) as Record<string, unknown>;

    const bad = await run({ action: 'append', platform: 'toutiao', title: 'x', url: 'http://bad' });
    eq(bad.ok, false, 'B1 非法 append 返回 ok:false（不抛）');
    const appended = await run({ action: 'append', platform: 'toutiao', title: '工具记一条', url: 'https://mp.toutiao.com/x', published_at: '2026-12-22T02:00:00.000Z', reads: 50 });
    eq(appended.ok, true, 'B2 append 成功');
    const audit1 = db.prepare("SELECT COUNT(*) AS c FROM wa_audit_events WHERE action = 'promotion.ledger.append'").get() as { c: number };
    eq(audit1.c, 1, 'B3 append 审计行 0→1');
    const listed = await run({ action: 'list', platform: 'toutiao' });
    ok(listed.ok && (listed.posts as unknown[]).length === 1, 'B4 list 查到刚写入的 1 条');
    const listedBad = await run({ action: 'list', platform: 'nope' });
    ok(listedBad.ok && (listedBad.posts as unknown[]).length === 0, 'B5 list 未知平台过滤不报错（无匹配）');
    const week = await run({ action: 'week', week_start: '2026-12-21', next_focus: '只改标题' });
    eq(week.ok, true, 'B6 week 成功');
    const summary = week.summary as { totals: { posts: number; reads: number | null }; next_focus: string | null; markdown: string };
    ok(summary.totals.posts === 1 && summary.totals.reads === 50 && summary.next_focus === '只改标题' && summary.markdown.includes('只改标题'),
      'B7 week 汇总/next_focus/Markdown 正确');
    const audit2 = db.prepare("SELECT COUNT(*) AS c FROM wa_audit_events WHERE action = 'promotion.ledger.week'").get() as { c: number };
    eq(audit2.c, 1, 'B8 week 审计行 0→1');
    const badWeek = await run({ action: 'week', week_start: '2026-13-99' });
    eq(badWeek.ok, false, 'B9 非法 week_start 返回 ok:false');
    const badAction = await run({ action: 'unknown' });
    eq(badAction.ok, false, 'B10 未知 action 返回 ok:false');
    db.close();
  } finally {
    fs.rmSync(tmp2, { recursive: true, force: true });
  }

  console.log('\n【C】注册 / 变更闸 / 接线');
  {
    eq([...PROMOTION_TOOL_NAMES], ['promotion_ledger'], 'C1 工具名单一');
    const meta = TOOL_METAS.find((m) => m.name === 'promotion_ledger');
    ok(!!meta, 'C2 TOOL_METAS 在册');
    eq(meta?.category, 'write', 'C3 归 write 类（不动 resource 逐成员枚举）');
    eq(meta?.isReadOnly, false, 'C4 非只读');
    const regSrc = fs.readFileSync(path.join(root, 'apps/worker-ant-desktop/src/main/core/tool-registry.ts'), 'utf-8');
    const m = regSrc.match(/(\d+)\s*个工具的元数据表/);
    eq(Number(m?.[1]), TOOL_METAS.length, 'C5 注释声明数 === TOOL_METAS.length');
    ok((WORLD_MUTATING_TOOLS as readonly string[]).includes('promotion_ledger'), 'C6 WORLD_MUTATING_TOOLS 含 promotion_ledger');
    ok(!mutationGateVerdict('paused', 'promotion_ledger').ok, 'C7 暂停态调用被状态闸拒');
    const ae = fs.readFileSync(path.join(root, 'apps/worker-ant-desktop/src/main/core/agent-executor.ts'), 'utf-8');
    ok(ae.includes("import { promotionTools } from './tools/promotion.js'") && ae.includes('...promotionTools(deps)'), 'C8 agent-executor 同行接线（守 R-75a）');
    eq(ae.split('\n').length, 3999, 'C9 agent-executor 行数未涨（3998 行内容 + 末尾换行计 3999）');
  }

  console.log(`\n[${SELF}] ${pass} passed, ${fail} failed`);
  if (fail > 0) process.exit(1);
}

void main().catch((e) => {
  console.error(`\n[${SELF}] 运行失败：${(e as Error).stack ?? (e as Error).message}`);
  process.exit(1);
});
