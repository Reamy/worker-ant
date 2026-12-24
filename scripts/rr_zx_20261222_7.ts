/**
 * zx_20261222_7 受控复跑：小修复轮 M-17/18/19（操作卡/原样重放/直接 upload）
 * 断言只读：promotion_ops 技能、推广模板、browser_act 暂停 note、文档。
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
  console.log('\n【A】promotion_ops 公众号操作卡（M-17/18/19）');
  const sk = JSON.parse(await executeSkill('promotion_ops', '')) as { instructions?: string };
  const ins = String(sk.instructions ?? '');
  const needles: Array<[string, string]> = [
    ['不要写死 iframe', 'M-17 不写死 iframe'],
    ['type=10', 'M-17 说明纯 ProseMirror 版式'],
    ['type=77', 'M-17 说明 iframe 版式'],
    ['从这里开始写正文', 'M-17 正文识别提示'],
    ['iframe#ueditor_0 >>> body[contenteditable]', 'M-17 保留 iframe 示例（兼容旧断言）'],
    ['若某 selector 报找不到元素，停手重读 fields', 'M-17 找不到元素时回 fields'],
    ['browser_act upload', 'M-19 直接 upload'],
    ['无需先点「图片/本地上传」', 'M-19 无需先点菜单'],
    ['text=本地上传 点不到时也直接用 upload', 'M-19 菜单失败回退'],
    ['不要改写 selector', 'M-18 不改写 selector'],
    ['完全相同的参数', 'M-18 原样重放'],
    ['改参数会再次暂停', 'M-18 说明二次确认原因'],
    ['隐藏 textarea#title', '旧断言保留'],
    ['绝不点 发表/群发/发布', '旧断言保留'],
  ];
  for (const [n, label] of needles) ok(ins.includes(n), `A ${label}`, n);

  console.log('\n【B】模板 / 工具 note / 文档同步');
  const tpl = fs.readFileSync(path.join(root, 'apps/worker-ant-desktop/src/main/core/task-templates.ts'), 'utf-8');
  ok(tpl.includes('不要写死 iframe') && tpl.includes('不要改写 selector') && tpl.includes('browser_act upload'), 'B1 promotion_push 模板含 M-17/18/19');
  const browserSrc = fs.readFileSync(path.join(root, 'apps/worker-ant-desktop/src/main/core/tools/browser.ts'), 'utf-8');
  ok(browserSrc.includes('不要改写 selector；改参数会再次暂停'), 'B2 browser_act 暂停 note 强化原样重放');
  const doc1 = fs.readFileSync(path.join(root, 'docs/browser-publishing.md'), 'utf-8');
  ok(doc1.includes('不要改写 selector') && doc1.includes('browser_act upload') && doc1.includes('本地上传'), 'B3 browser-publishing 文档同步 M-18/19');
  const doc2 = fs.readFileSync(path.join(root, 'docs/USER_GUIDE.md'), 'utf-8');
  ok(doc2.includes('不要改写 selector') && doc2.includes('两种版式'), 'B4 USER_GUIDE 文档同步 M-17/18/19');

  console.log(`\n[${SELF}] ${pass} passed, ${fail} failed`);
  if (fail > 0) process.exit(1);
}

void main().catch((e) => {
  console.error(`\n[${SELF}] 运行失败：${(e as Error).stack ?? (e as Error).message}`);
  process.exit(1);
});
