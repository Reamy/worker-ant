/**
 * zx_20261223_3 B4 受控复跑：受控发布口径 + 多平台通用操作卡 + 技能/模板/文档同步。
 * 断言只读：promotion_ops 技能、promotion_push 模板、文档与 yy 方案；旧 needle 全部保留。
 */
import fs from 'node:fs';
import path from 'node:path';
import { executeSkill } from '../apps/worker-ant-desktop/src/main/core/skill-registry.js';

let pass = 0;
let fail = 0;
function ok(cond: boolean, label: string, detail?: string): void {
  if (cond) { pass++; console.log(`  ok ${label}${detail ? ` — ${detail}` : ''}`); }
  else { fail++; console.error(`  FAIL ${label}${detail ? ` — ${detail}` : ''}`); }
}

const root = path.join(__dirname, '..');
const SELF = path.basename(__filename).replace(/\.ts$/, '');

async function main(): Promise<void> {
  console.log('\n【A】promotion_ops 技能');
  const sk = JSON.parse(await executeSkill('promotion_ops', '')) as { instructions?: string };
  const ins = String(sk.instructions ?? '');
  for (const [needle, label] of [
    ['受控正式发布与多平台操作卡', 'A1 新增第七节受控发布口径'],
    ['format:"markdown"', 'A2 富文本 Markdown 口径'],
    ['rich:false', 'A3 富文本降级如实标注'],
    ['实测状态（2026-12-24）：头条号（图文/微头条）、微信公众号（图文）、百家号（图文）的存草稿+正文+多图+封面已实测', 'A4 实测平台状态矩阵写实'],
    ['知乎/掘金/即刻编辑器尚未实测', 'A4b 未实测平台如实标注'],
    ['尚未实测', 'A5 未实测标注'],
    ['form（形态）', 'A6 账本形态字段'],
    ['faq_top3', 'A7 高频问题字段'],
    ['11 列', 'A8 周账 11 列'],
    ['promotion_check', 'A9 预检工具'],
    ['用户显式要求', 'A10 正式发布需用户显式要求'],
    ['不写死选择器', 'A11 未实测平台不写死选择器'],
  ] as Array<[string, string]>) ok(ins.includes(needle), label, needle);

  console.log('\n【B】promotion_ops 旧 needle 保留（不回归）');
  for (const [needle, label] of [
    ['执行在你机器上，任务不睡觉', 'B1 USP'],
    ['本机私有的 AI 打工队', 'B2 定位'],
    ['发布前 10 项清单', 'B3 清单'],
    ['promotion_ledger', 'B4 ledger'],
    ['needs_human', 'B5 停手'],
    ['不补 0', 'B6 不补 0'],
    ['不做冷私信/群发/买号/买量/刷评/自问自答', 'B7 红线'],
    ['publish.browser_publish', 'B8 发布闸'],
    ['逐次确认', 'B9 逐次确认'],
    ['不要写死 iframe', 'B10 M-17'],
    ['type=10', 'B11 M-17 版式'],
    ['type=77', 'B12 M-17 版式'],
    ['从这里开始写正文', 'B13 M-17 正文'],
    ['iframe#ueditor_0 >>> body[contenteditable]', 'B14 iframe 示例'],
    ['若某 selector 报找不到元素，停手重读 fields', 'B15 找不到回 fields'],
    ['browser_act upload', 'B16 直接 upload'],
    ['无需先点「图片/本地上传」', 'B17 upload 无需点菜单'],
    ['text=本地上传 点不到时也直接用 upload', 'B18 菜单失败回退'],
    ['不要改写 selector', 'B19 不改写 selector'],
    ['完全相同的参数', 'B20 原样重放'],
    ['改参数会再次暂停', 'B21 二次确认说明'],
    ['隐藏 textarea#title', 'B22 隐藏标题'],
    ['绝不点 发表/群发/发布', 'B23 旧实测口径 needle 保留'],
    ['保存为草稿', 'B24 公众号存草稿'],
    ['头条号', 'B25 平台矩阵'],
    ['百家号', 'B26 平台矩阵'],
  ] as Array<[string, string]>) ok(ins.includes(needle), label, needle);

  console.log('\n【C】模板 / 文档 / yy 方案');
  const tpl = fs.readFileSync(path.join(root, 'apps/worker-ant-desktop/src/main/core/task-templates.ts'), 'utf-8');
  for (const [needle, label] of [
    ['format:"markdown"', 'C1 模板富文本'],
    ['已实测平台：头条号（图文/微头条）、微信公众号（图文）、百家号（图文）的存草稿+正文+多图+封面', 'C2 模板实测状态写实'],
    ['知乎/掘金/即刻编辑器尚未实测', 'C2b 模板未实测平台如实标注'],
    ['form/screenshot_path', 'C3 模板记账新字段'],
    ['faq_top3', 'C4 模板 faq_top3'],
    ['promotion_check（errors 必须为空', 'C5 模板预检'],
    ['不要写死 iframe', 'C6 旧 needle 保留'],
    ['不要改写 selector', 'C7 旧 needle 保留'],
    ['browser_act upload', 'C8 旧 needle 保留'],
    ['browser_read({fields:true})', 'C9 旧 needle 保留'],
  ] as Array<[string, string]>) ok(tpl.includes(needle), label, needle);

  const doc1 = fs.readFileSync(path.join(root, 'docs/browser-publishing.md'), 'utf-8');
  ok(doc1.includes('受控正式发布口径') && doc1.includes('尚未实测'), 'D1 browser-publishing 同步受控发布口径与未实测标注');
  ok(doc1.includes('format:"markdown"'), 'D2 browser-publishing 含 format:markdown');
  const doc2 = fs.readFileSync(path.join(root, 'docs/USER_GUIDE.md'), 'utf-8');
  ok(doc2.includes('format:"markdown"') && doc2.includes('11 列'), 'D3 USER_GUIDE 含富文本与 11 列口径');
  ok(doc2.includes('只适用于仅存草稿实测口径'), 'D4 USER_GUIDE 说明旧口径适用范围');
  const yy = fs.readFileSync(path.join(root, 'business-plan/tg/yy_20261222_1.md'), 'utf-8');
  ok(yy.includes('三轮补缺（zx_20261223_3'), 'D5 yy 方案 §12 追加本轮补齐结果');

  console.log(`\n[${SELF}] ${pass} passed, ${fail} failed`);
  if (fail > 0) process.exit(1);
}

void main().catch((e) => {
  console.error(`\n[${SELF}] 运行失败：${(e as Error).stack ?? (e as Error).message}`);
  process.exit(1);
});
