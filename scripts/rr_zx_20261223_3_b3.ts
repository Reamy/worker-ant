/**
 * zx_20261223_3 B3 受控复跑：发布前清单预检（promotion-guard checklist warnings + promotion_check 默认开启）。
 *
 * 分组：
 *   A 纯函数：checklist 默认关（旧行为不变）；开启后首段 USP / 单一 CTA / 知乎本人项目 / 敏感串 正反标本
 *   B 工具：promotion_check 默认带 checklist warnings；errors 口径不变
 */
import { DatabaseSync } from 'node:sqlite';
import os from 'node:os';
import path from 'node:path';
import { scanPromotionCopy } from '../apps/worker-ant-desktop/src/main/core/promotion-guard.js';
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
const codes = (r: { warnings: Array<{ code: string }> }): string[] => r.warnings.map((w) => w.code);

async function main(): Promise<void> {
  console.log('\n【A】checklist warnings 纯函数');
  {
    const good = '执行在你机器上，任务不睡觉。本机私有的 AI 打工队。\n\n代码不经过我们的服务器；执行在你机器上；模型端点由你选。想试试就在评论区说一声。';
    const off = scanPromotionCopy(good);
    eq(off.warnings, [], 'A1 checklist 默认关：合法文案 warnings 为空（旧行为不变）');
    const on = scanPromotionCopy(good, { checklist: true });
    ok(!codes(on).includes('usp_first_paragraph') && !codes(on).includes('cta_missing') && !codes(on).includes('cta_multiple'), 'A2 checklist 开：合法文案无 checklist warning');

    const noUsp = scanPromotionCopy('一段没有定位句的开场白。\n\n评论区说说你的想法。', { checklist: true });
    ok(codes(noUsp).includes('usp_first_paragraph'), 'A3 首段缺 USP ⇒ warning');
    ok(!codes(noUsp).includes('cta_missing') && !codes(noUsp).includes('cta_multiple'), 'A4 单一 CTA（评论区）不报 CTA warning');

    const noCta = scanPromotionCopy('执行在你机器上，任务不睡觉。这是一段正文，没有任何行动去处。', { checklist: true });
    ok(codes(noCta).includes('cta_missing'), 'A5 无 CTA ⇒ cta_missing');

    const multi = scanPromotionCopy('执行在你机器上，任务不睡觉。\n\n评论区说一声，或者私信「试用」。', { checklist: true });
    ok(codes(multi).includes('cta_multiple'), 'A6 多个 CTA ⇒ cta_multiple', codes(multi).join(','));

    const zh = scanPromotionCopy('执行在你机器上，任务不睡觉。\n\n这是我在知乎的回答，评论区聊。', { checklist: true, platform: 'zhihu' });
    ok(codes(zh).includes('zhihu_self_declaration'), 'A7 知乎未标本人项目 ⇒ warning');
    const zhOk = scanPromotionCopy('执行在你机器上，任务不睡觉。本人项目（开源，AGPL-3.0）。\n\n评论区聊。', { checklist: true, platform: 'zhihu' });
    ok(!codes(zhOk).includes('zhihu_self_declaration'), 'A8 知乎已标本人项目 ⇒ 不报');

    const sens = scanPromotionCopy('执行在你机器上，任务不睡觉。截图路径 /Users/alice/repo/a.png，Key 是 sk-abcdefgh1234。\n\n评论区说一声。', { checklist: true });
    ok(codes(sens).includes('sensitive_info'), 'A9 疑似真实路径/密钥串 ⇒ sensitive_info');
    const sensOff = scanPromotionCopy('截图路径 /Users/alice/repo/a.png', {});
    ok(!codes(sensOff).includes('sensitive_info'), 'A10 checklist 关时不报敏感串 warning');

    const bad = scanPromotionCopy('执行在你机器上，任务不睡觉。支持自动发货，评论区见。', { checklist: true });
    eq([bad.ok, bad.errors.some((e) => e.code === 'auto_delivery')], [false, true], 'A11 checklist 开启不改 errors 口径');

    const plainTxt = '执行在你机器上，任务不睡觉。\n\n本机私有是定位。\n\n评论区见。';
    eq(scanPromotionCopy(plainTxt).warnings, [], 'A12 默认关：与旧行为一致（warnings 空）');
  }

  console.log('\n【B】工具 promotion_check');
  {
    const db = new DatabaseSync(':memory:');
    const deps = { db, ctx: { dataDir: '' }, taskId: 'task-b3', projectId: 'p1', workingDir: os.tmpdir(), logger: { info: () => {}, warn: () => {}, error: () => {} } } as never as Parameters<typeof promotionTools>[0];
    const tool = promotionTools(deps).promotion_check;
    const run = async (args: Record<string, unknown>) => JSON.parse(await (tool.execute as (a: unknown) => Promise<string>)(args)) as { ok: boolean; warnings?: Array<{ code: string }>; errors?: Array<{ code: string }> };
    const clean = await run({ text: '执行在你机器上，任务不睡觉。\n\n评论区说说你的想法。' });
    eq(clean.ok, true, 'B1 合法文案 ok:true');
    ok(!(clean.warnings ?? []).some((w) => w.code.startsWith('usp_') || w.code.startsWith('cta_')), 'B2 合法文案无清单 warning');
    const messy = await run({ text: '随便写点东西，没有任何定位。' });
    const mw = (messy.warnings ?? []).map((w) => w.code);
    ok(mw.includes('usp_first_paragraph') && mw.includes('cta_missing'), 'B3 工具默认带 checklist warnings', mw.join(','));
    const zh = await run({ text: '执行在你机器上，任务不睡觉。\n\n评论区聊。', platform: 'zhihu' });
    ok((zh.warnings ?? []).some((w) => w.code === 'zhihu_self_declaration'), 'B4 工具传 platform=zhihu 触发本人项目 warning');
    const bad = await run({ text: '执行在你机器上，任务不睡觉。支持自动发货，评论区见。' });
    eq(bad.ok, false, 'B5 越界文案 tool 仍 ok:false（errors 口径不变）');
    db.close();
  }

  console.log(`\n[${SELF}] ${pass} passed, ${fail} failed`);
  if (fail > 0) process.exit(1);
}

void main().catch((e) => {
  console.error(`\n[${SELF}] 运行失败：${(e as Error).stack ?? (e as Error).message}`);
  process.exit(1);
});
