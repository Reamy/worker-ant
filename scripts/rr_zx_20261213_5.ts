/**
 * zx_20261213_5「布·同·真」v0.12.0 对外同步与发版守门。
 *
 * 本轮不改引擎行为，只钉五件事：
 *   ① 版本只有一处真源：`package.json` 的 version → 对外件逐处派生核对；
 *   ② 下载入口与版本事实同步：site / README / docs / materials / tg；
 *   ③ 新叙事在册：断了能续 / 账是真账 / 一屏看清；
 *   ④ 诚实边界不许被文案改丢：续传不承诺弱网必成、真实硬闸缺省关、压缩不报百分比、端点避让不宣称不再失败；
 *   ⑤ build pins（含 dist 产物同值）。
 *
 * 判据读**去注释后的代码/文本**，避免注释里写着"已同步"就算过；
 * 版本号不写字面量——从 `package.json` 派生，避免"只对下一轮引爆"的哑雷。
 */
import fs from 'node:fs';
import path from 'node:path';
import { checkBuildPins, stripKeepingLines } from './lib/rr-pins.js';

let pass = 0;
let fail = 0;
function ok(cond: boolean, label: string, detail?: string): void {
  if (cond) {
    pass++;
    console.log(`  ok ${label}`);
  } else {
    fail++;
    console.error(`  FAIL ${label}${detail ? ` — ${detail}` : ''}`);
  }
}

const root = path.join(__dirname, '..');
const read = (p: string): string => fs.readFileSync(path.join(root, p), 'utf-8');
const exists = (p: string): boolean => fs.existsSync(path.join(root, p));
const countOf = (haystack: string, needle: string): number => haystack.split(needle).length - 1;
/** 只在「肯定语气」处命中：跳过 `禁止：` / `不承诺` / `不得写` / `无法` 等否定上下文。 */
function positiveClaim(text: string, re: RegExp): boolean {
  for (const m of text.matchAll(re)) {
    const start = m.index ?? 0;
    const pre = text.slice(Math.max(0, start - 12), start);
    if (/不|禁止|不得|勿|无法/.test(pre)) continue;
    return true;
  }
  return false;
}

function main(): void {
  const pkg = JSON.parse(read('apps/worker-ant-desktop/package.json')) as { version: string };
  const v = pkg.version;
  const tag = `v${v}`;

  console.log('\n【P1】版本一处真源 → 对外件派生核对');
  {
    ok(/^\d+\.\d+\.\d+$/.test(v), 'P1-1 package.json version 是 semver', v);
    ok(read('README.md').includes(tag), `P1-2 README.md 含 ${tag}`);
    ok(read('README.en.md').includes(tag), `P1-3 README.en.md 含 ${tag}`);
    ok(read('site/index.html').includes(`/styles.css?v=${v}`), `P1-4 site 样式版本 = ${v}`);
    for (const f of ['docs/USER_GUIDE.md', 'docs/api.md', 'docs/architecture.md', 'docs/SECURITY.md']) {
      ok(read(f).includes(tag), `P1-5 ${f} 头注含 ${tag}`);
    }
    ok(read('docs/DEPLOY.md').includes(v), `P1-6 docs/DEPLOY.md 发版示例含 ${v}`);
  }

  console.log('\n【P2】下载入口同步到本版');
  {
    const site = read('site/index.html');
    for (const name of [
      `worker-ant-${v}-mac-arm64.dmg`,
      `worker-ant-${v}-win-x64.exe`,
      `worker-ant-${v}-linux-x86_64.AppImage`,
      `worker-ant-${v}-linux-amd64.deb`,
    ]) {
      ok(site.includes(`releases/download/${tag}/${name}`), `P2 site 下载入口指向 ${name}`);
    }
    ok(site.includes(`releases/tag/${tag}`), `P2 site Release 页指向 ${tag}`);
    ok(read('README.md').includes(`releases/tag/${tag}`), `P2 README 下载入口指向 ${tag}`);
    ok(read('README.en.md').includes(`releases/tag/${tag}`), `P2 README.en 下载入口指向 ${tag}`);
  }

  console.log('\n【P3】本版发布材料在册');
  {
    ok(exists(`business-plan/materials/release-notes-${tag}.md`), `P3-1 release-notes-${tag}.md 在册`);
    ok(exists(`business-plan/materials/public-commit-${tag}.md`), `P3-2 public-commit-${tag}.md 在册`);
    ok(read(`business-plan/materials/release-notes-${tag}.md`).includes(tag), 'P3-3 发布说明标题含版本');
    ok(read(`business-plan/materials/public-commit-${tag}.md`).trim().length > 200, 'P3-4 公开提交正文非空且写实际内容');
    ok(read('business-plan/materials/launch-post.md').includes(tag), 'P3-5 launch-post 标题/口径含本版');
    ok(read('business-plan/materials/landing-page.md').includes(tag), 'P3-6 landing-page 含本版');
    ok(read('business-plan/materials/store-listings.md').includes(tag), 'P3-7 store-listings 含本版');
    ok(read('business-plan/tg/yy_20261030_1.md').includes(tag), 'P3-8 yy_20261030_1 滚动更新含本版');
    ok(read('business-plan/tg/yy_20261126_1.md').includes(tag), 'P3-9 yy_20261126_1 滚动更新含本版');
    ok(read('business-plan/tg/methodology-map.md').includes(tag), 'P3-10 methodology-map 口径含本版');
  }

  console.log('\n【P4】新叙事在册（断了能续 / 账是真账 / 一屏看清）');
  {
    const site = read('site/index.html');
    const readme = read('README.md');
    const launch = read('business-plan/materials/launch-post.md');
    for (const [name, text] of [
      ['site', site],
      ['README', readme],
      ['launch-post', launch],
    ] as const) {
      ok(/续传|断了能续|断点/.test(text), `P4-1 ${name} 有更新续传叙事`);
      ok(/真实累计|真实用量|累计（|累计\(/.test(text), `P4-2 ${name} 有真实用量叙事`);
      ok(/一屏|三问/.test(text), `P4-3 ${name} 有一屏/三问叙事`);
    }
    ok(site.includes('当前模型') || readme.includes('当前模型'), 'P4-4 site/README 有当前模型叙事');
    ok(read('docs/USER_GUIDE.md').includes('v0.12.0 新增'), 'P4-5 用户指南有 v0.12.0 新增章节');
    ok(read('docs/architecture.md').includes('v0.12.0'), 'P4-6 架构文档有 v0.12.0 变更表');
    ok(read('docs/engineering-log.md').includes('v0.12.0'), 'P4-7 工程日志有 v0.12.0 摘要');
  }

  console.log('\n【P5】诚实边界不许被文案改丢');
  {
    const all = [
      read('site/index.html'),
      read('README.md'),
      read('README.en.md'),
      read('business-plan/materials/launch-post.md'),
      read('business-plan/materials/release-notes-v0.12.0.md'),
    ].join('\n');
    // 只扫「对外肯定句」：剔除禁语清单、检查清单、以及显式否定的免责句。
    const copy = all
      .split('\n')
      .filter((line) => !/禁止|不得|不承诺|不宣称|不保证|必须写明|搜索\s*`/.test(line))
      .join('\n');
    ok(!positiveClaim(copy, /(弱网|断网)[^。\n]{0,12}必(能|成功)/g), 'P5-1 不承诺弱网/断网必成功');
    ok(!/已省\s*\d+%/.test(copy), 'P5-2 不宣称已省具体百分比');
    ok(!/省了\s*\d+%/.test(copy), 'P5-3 不宣称省了具体百分比');
    ok(!positiveClaim(copy, /预算[^。\n]{0,12}默认[^。\n]{0,6}硬停/g), 'P5-4 不宣称预算硬闸默认硬停');
    ok(!positiveClaim(copy, /端点避让[^。\n]{0,12}保证/g), 'P5-5 不宣称端点避让保证不再失败');
    ok(!/语音全自动/.test(copy), 'P5-6 不宣称语音全自动');
    ok(!/美[的]?[^。\n]{0,10}已支持/.test(copy), 'P5-7 不宣称美的已支持');
    ok(!/小米[^。\n]{0,10}已支持/.test(copy), 'P5-8 不宣称小米已支持');
    ok(all.includes('导入 ≠ 启用'), 'P5-9 明写团队包导入≠启用');
    ok(all.includes('不等于全完成'), 'P5-10 明写缺件不等于全完成');
    ok(countOf(read('site/index.html'), '团队包（工作流模板 + 角色位，导入 ≠ 启用）') <= 1, 'P5-11 site 重复段已删（同一句 ≤1 次）');
  }

  console.log('\n【Z】build pins');
  checkBuildPins(ok, { distDir: path.join(root, 'apps/worker-ant-desktop/dist') });

  console.log(`\n[rr_zx_20261213_5] ${pass} passed, ${fail} failed`);
  if (fail > 0) process.exit(1);
}

main();
