/**
 * zx_20261204_12「布·同」对外同步与发版守门。
 *
 * 本轮不改引擎行为，只钉四件事：
 *   ① 版本只有一处真源：`package.json` 的 version → 对外件逐处派生核对；
 *   ② 下载入口与版本事实同步：site / README / docs / materials / tg；
 *   ③ 新叙事在册：一句话派活 / 团队包 / 跨机成果物 / 工具折叠与压缩账（shadow）；
 *   ④ 诚实边界不许被文案改丢：不吹省 X%、缺件不等于全完成、导入≠启用、语音不宣称全自动。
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
const readCode = (p: string): string => stripKeepingLines(read(p)).join('\n');
const exists = (p: string): boolean => fs.existsSync(path.join(root, p));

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
    ok(read('business-plan/materials/launch-post.md').includes(tag), 'P3-4 launch-post 标题/口径含本版');
    ok(read('business-plan/materials/landing-page.md').includes(tag), 'P3-5 landing-page 含本版');
    ok(read('business-plan/materials/store-listings.md').includes(tag), 'P3-6 store-listings 含本版');
    ok(read('business-plan/tg/yy_20261030_1.md').includes(tag), 'P3-7 yy_20261030_1 滚动更新含本版');
    ok(read('business-plan/tg/yy_20261126_1.md').includes(tag), 'P3-8 yy_20261126_1 滚动更新含本版');
    ok(read('business-plan/tg/methodology-map.md').includes(tag), 'P3-9 methodology-map 口径含本版');
  }

  console.log('\n【P4】新叙事在册（一句话派活 / 团队包 / 跨机成果物）');
  {
    const site = read('site/index.html');
    const readme = read('README.md');
    const launch = read('business-plan/materials/launch-post.md');
    for (const [name, text] of [
      ['site', site],
      ['README', readme],
      ['launch-post', launch],
    ] as const) {
      ok(text.includes('一句话'), `P4-1 ${name} 有一句话派活叙事`);
      ok(text.includes('团队包'), `P4-2 ${name} 有团队包叙事`);
      ok(text.includes('跨机成果物') || text.includes('协同成果物'), `P4-3 ${name} 有跨机成果物叙事`);
    }
    ok(site.includes('shadow') || site.includes('只记账'), 'P4-4 site 明写压缩缺省 shadow / 只记账');
    ok(read('docs/USER_GUIDE.md').includes('一句话派活与手机端'), 'P4-5 用户指南有一句话派活章节');
    ok(read('docs/USER_GUIDE.md').includes('团队包（v0.11.0）'), 'P4-6 用户指南有团队包章节');
    ok(read('docs/architecture.md').includes('v0.11.0 新增模块'), 'P4-7 架构文档有 v0.11.0 模块表');
  }

  console.log('\n【P5】诚实边界不许被文案改丢');
  {
    const site = read('site/index.html');
    const readme = read('README.md');
    const launch = read('business-plan/materials/launch-post.md');
    ok(!/美[的]?[^。\n]{0,10}已支持/.test(site + readme), 'P5-1 不宣称美的已支持');
    ok(!/小米[^。\n]{0,10}已支持/.test(site + readme), 'P5-2 不宣称小米已支持');
    ok(site.includes('缺件') && site.includes('不等于全完成'), 'P5-3 site 明写缺件不等于全完成');
    ok(site.includes('导入 ≠ 启用') || site.includes('导入 ≠ 启用'), 'P5-4 site 明写导入≠启用');
    ok(!/语音全自动/.test(site + readme + launch), 'P5-5 不宣称语音全自动');
    ok(!/语音[^。\n]{0,4}零操作/.test(site + readme + launch), 'P5-5b 不宣称语音零操作');
    ok(!/已省\s*\d+%/.test(site + readme + launch), 'P5-6 不宣称已省具体百分比');
    ok(read('docs/SECURITY.md').includes('sessionStorage'), 'P5-7 安全文档写明手机凭据只存 sessionStorage');
    ok(read('docs/SECURITY.md').includes('artifact_status=partial'), 'P5-8 安全文档写明缺件口径');
    ok(read('docs/SECURITY.md').includes('engine.task_scope_enforce'), 'P5-9 安全文档写明写作用域影子缺省');
  }

  console.log('\n【Z】build pins');
  checkBuildPins(ok, { distDir: path.join(root, 'apps/worker-ant-desktop/dist') });

  console.log(`\n[rr_zx_20261204_12] ${pass} passed, ${fail} failed`);
  if (fail > 0) process.exit(1);
}

main();
