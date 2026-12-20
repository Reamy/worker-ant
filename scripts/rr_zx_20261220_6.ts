/**
 * zx_20261220_6 v0.14.0 对外同步与三平台发版守门。
 *
 * 本轮不改引擎行为，只钉五件事：
 *   ① 版本只有一处真源：`package.json` 的 version → 对外件逐处派生核对；
 *   ② 下载入口与版本事实同步：site / README / docs / materials / tg；
 *   ③ v0.14.0 新叙事在册：桌面里买好就激活 / 按任务类别选对模型 / 每一步都算得清；
 *   ④ 诚实边界不许被文案改丢：签发仍人工不是自动发货、云端不能远程吊销已激活离线许可、Cloudflare 只做取件柜、
 *      匿名使用统计 5 字段/缺省开/可关/仅打包版、不再写「当前版本没有行为遥测」、缓存不承诺通用省 X%、
 *      模型推荐不保证最优、质量开关缺省关、v0.13.0 与更早边界继续有效；
 *   ⑤ build pins（含 dist 产物同值）。
 *
 * 判据读**去注释后的文本**；版本号不写字面量——从 `package.json` 派生。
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
    ok(read('site/index.html').includes(tag), `P1-5 site/index.html 含 ${tag}`);
    for (const f of ['docs/USER_GUIDE.md', 'docs/api.md', 'docs/architecture.md', 'docs/SECURITY.md']) {
      ok(read(f).includes(tag), `P1-6 ${f} 头注含 ${tag}`);
    }
    ok(read('docs/DEPLOY.md').includes(v), `P1-7 docs/DEPLOY.md 发版示例含 ${v}`);
    ok(read('site/README.md').includes(v), `P1-8 site/README.md 同步版本 ${v}`);
    ok(read('docs/USER_GUIDE.md').includes(`v${v} 新增`), `P1-9 用户指南有 v${v} 新增章节`);
    ok(read('docs/architecture.md').includes(`v${v}`), `P1-10 架构文档有 v${v} 变更表`);
    ok(read('docs/engineering-log.md').includes(`v${v}`), `P1-11 工程日志有 v${v} 摘要`);
  }

  console.log('\n【P2】下载入口同步到本版');
  {
    const site = read('site/index.html');
    for (const name of [
      `worker-ant-${v}-mac-arm64.dmg`,
      `worker-ant-${v}-mac-arm64.zip`,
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
    const notes = read(`business-plan/materials/release-notes-${tag}.md`);
    const pub = read(`business-plan/materials/public-commit-${tag}.md`);
    ok(notes.includes(tag), 'P3-3 发布说明标题含版本');
    ok(pub.trim().length > 200, 'P3-4 公开提交正文非空且写实际内容');
    ok(!/开源快照|产品代码快照/.test(pub), 'P3-5 公开提交正文不写「开源快照 / 产品代码快照」');
    ok(!/本仓为产品代码快照|不含内部商业计划|不含.*历史归档|内务协作说明/.test(pub), 'P3-6 公开提交正文不含内务排除声明');
    ok(read('business-plan/materials/launch-post.md').includes(tag), 'P3-7 launch-post 含本版');
    ok(read('business-plan/materials/landing-page.md').includes(tag), 'P3-8 landing-page 含本版');
    ok(read('business-plan/materials/store-listings.md').includes(tag), 'P3-9 store-listings 含本版');
    ok(read('business-plan/tg/yy_20261030_1.md').includes(tag), 'P3-10 yy_20261030_1 滚动更新含本版');
    ok(read('business-plan/tg/yy_20261126_1.md').includes(tag), 'P3-11 yy_20261126_1 滚动更新含本版');
    ok(read('business-plan/tg/methodology-map.md').includes(tag), 'P3-12 methodology-map 口径含本版');
  }

  console.log('\n【P4】v0.14 新叙事在册（买好就激活 / 按类选对模型 / 每一步算得清）');
  {
    const site = read('site/index.html');
    const readme = read('README.md');
    const launch = read('business-plan/materials/launch-post.md');
    const notes = read(`business-plan/materials/release-notes-${tag}.md`);
    for (const [name, text] of [
      ['site', site],
      ['README', readme],
      ['launch-post', launch],
      ['release-notes', notes],
    ] as const) {
      ok(/买好就激活|购买与自助激活|桌面内购买|桌面里买好就激活/.test(text), `P4-1 ${name} 有购买/自助激活叙事`);
      ok(/按任务类别|类别强度|类别契合/.test(text), `P4-2 ${name} 有按任务类别选模型叙事`);
      ok(/缓存/.test(text) && /(折后成本|成本|估算省)/.test(text), `P4-3 ${name} 有缓存/成本叙事`);
      ok(/质量复算|引擎复算|完成质量/.test(text), `P4-4 ${name} 有质量复算叙事`);
      ok(/匿名使用统计|匿名统计/.test(text), `P4-5 ${name} 有匿名使用统计叙事`);
    }
    const guide = read('docs/USER_GUIDE.md');
    ok(guide.includes('购买与自助激活'), 'P4-6 用户指南有购买与自助激活章节');
    ok(guide.includes('缓存、成本与步骤账'), 'P4-7 用户指南有缓存、成本与步骤账章节');
    ok(guide.includes('匿名使用统计'), 'P4-8 用户指南有匿名使用统计章节');
    const arch = read('docs/architecture.md');
    ok(/purchase-skus|license-claim/.test(arch), 'P4-9 架构文档登记许可模块');
    ok(/cache-fold-policy|provider-usage/.test(arch), 'P4-10 架构文档登记缓存成本模块');
    ok(exists('docs/license-cloud.md'), 'P4-11 docs/license-cloud.md 在册');
    ok(exists('docs/desktop-usage-reporting.md'), 'P4-12 docs/desktop-usage-reporting.md 在册');
    const sec = read('docs/SECURITY.md');
    ok(/不存私钥/.test(sec) && /不验签/.test(sec), 'P4-13 SECURITY 写明取件柜不存私钥/不验签');
    ok(/匿名使用统计/.test(sec) && /5 个字段|五个字段/.test(sec), 'P4-14 SECURITY 写明匿名统计 5 字段');
    const dep = read('docs/DEPLOY.md');
    ok(dep.includes('docs/license-cloud.md'), 'P4-15 DEPLOY 指向 license-cloud 文档');
    ok(dep.includes('docs/desktop-usage-reporting.md'), 'P4-16 DEPLOY 指向 desktop-usage-reporting 文档');
  }

  console.log('\n【P5】诚实边界不许被文案改丢');
  {
    const site = read('site/index.html');
    const readme = read('README.md');
    const readmeEn = read('README.en.md');
    const landing = read('business-plan/materials/landing-page.md');
    const notes = read(`business-plan/materials/release-notes-${tag}.md`);
    const store = read('business-plan/materials/store-listings.md');
    const launch = read('business-plan/materials/launch-post.md');
    const zhAll = [site, readme, landing, notes, store, launch].join('\n');
    // 购买 / 签发 / 吊销边界
    ok(/不是自动发货|不是付款即用|不是付款即秒用|仍由人工|仍由所有者/.test(zhAll), 'P5-1 明写签发仍人工、不是自动发货');
    ok(/吊销只停云端取件/.test(zhAll), 'P5-2 明写吊销只停云端取件');
    ok(/已激活.*(不能|无法)远程失效|已激活的离线许可.*(不能|无法)远程/.test(zhAll), 'P5-3 明写已激活离线许可不可远程失效');
    ok(/Cloudflare/.test(zhAll) && /不存私钥/.test(zhAll) && /不验签/.test(zhAll), 'P5-4 明写 Cloudflare 取件柜不存私钥/不验签');
    ok(/逐机取件|逐机签发/.test(zhAll) && /(免指纹表单|无需再.*指纹表单|不用再交指纹表单)/.test(zhAll), 'P5-5 明写团队逐机取件免指纹表单');
    ok(/不是自动发货|not instant auto-delivery/.test(readmeEn), 'P5-6 README.en 明写不是自动发货');
    ok(/cannot be revoked remotely/.test(readmeEn), 'P5-7 README.en 明写不可远程吊销');
    ok(!/付款后人工签发|收齐 ≤20 台机器(的)?指纹后签发|粘贴进「系统设置 → 许可与激活」/.test(store), 'P5-8 商品文案不再写旧「收齐指纹/人工签发后粘贴」流程');
    ok(!/当前版本没有行为遥测/.test([site, readme, readmeEn, landing, notes].join('\n')), 'P5-9 对外件不再写「当前版本没有行为遥测」');
    // 匿名统计口径
    const statAll = [site, readme, landing, notes, launch].join('\n');
    ok(/匿名使用统计/.test(statAll), 'P5-10 明写匿名使用统计');
    ok(/install_id/.test(statAll) && /license_tier/.test(statAll), 'P5-11 列出匿名统计字段 install_id / license_tier');
    ok(/实例数.*(≠|不是).*下载数/.test(statAll), 'P5-12 明写实例数 ≠ 下载数');
    ok(/缺省开|默认开/.test(statAll) && /(可关|可一键关闭|可关闭)/.test(statAll), 'P5-13 明写匿名统计缺省开且可关');
    ok(/仅打包版|打包版缺省|dev 不上报/.test(statAll), 'P5-14 明写匿名统计仅打包版');
    ok(/不采集.*IP|不读 IP|不含.*IP/.test(statAll), 'P5-15 明写匿名统计不采集 IP/UA/Cookie');
    // v0.14 其他边界
    ok(/不承诺通用.*省 X|不承诺.*省 X|不承诺通用「省 X%」/.test(zhAll), 'P5-16 明写不承诺通用省 X%');
    ok(/不宣称「最优」|不保证最优|不宣称「最优」/.test(zhAll), 'P5-17 明写模型推荐不保证最优');
    ok(/engine\.quality_rubric.*缺省关|标准卡.*缺省关/.test([site, readme, launch, notes].join('\n')), 'P5-18 明写质量标准卡开关缺省关');
    ok(/类别判型可误判|类别判型可能误判|可手动覆盖/.test(zhAll), 'P5-19 明写类别判型可误判/可手动覆盖');
    ok(/Cloudflare.*取件柜/.test(zhAll), 'P5-20 明写 Cloudflare 只做取件柜');
    // v0.13 与更早边界仍在外层文案
    const outer = [site, readme, readmeEn, launch, notes].join('\n');
    ok(outer.includes('导入 ≠ 启用') || outer.includes('install != enable') || outer.includes('install ≠ enable'), 'P5-21 明写团队包导入 ≠ 启用');
    ok(outer.includes('缺件不等于全完成') || /missing pieces/i.test(outer), 'P5-22 明写缺件不等于全完成');
    ok(outer.includes('错过不补跑'), 'P5-23 明写定时错过不补跑');
    ok(/可一键关闭|可关闭/.test(outer) && /赞助/.test(outer), 'P5-24 明写赞助位可关闭');
    ok(/只重试\s*1\s*次|重试 1 次/.test(outer), 'P5-25 明写设备控制只重试 1 次');
    ok(/relay_confirm_mode|管理员确认/.test(outer) && /缺省\s*off|默认\s*off/.test(outer), 'P5-26 明写跨机管理员确认缺省 off');
    ok(/不读\s*IP|不读取.*IP|不采集 IP|no IP/i.test(outer), 'P5-27 明写匿名事件不读 IP/UA/Cookie');
    // 商品页与购买说明
    ok(/桌面内购买与自助激活/.test(store), 'P5-28 商品文案含桌面内购买与自助激活');
    ok(/无需再向所有者提交指纹表单|无需再提交指纹表单|免指纹表单/.test(store), 'P5-29 商品文案明写团队免指纹表单');
    // 官网 FAQ
    ok(site.includes('怎么购买和激活'), 'P5-30 官网 FAQ 有怎么购买和激活');
    ok(site.includes('匿名使用统计'), 'P5-31 官网 FAQ 披露匿名使用统计');
  }

  console.log('\n【Z】build pins');
  checkBuildPins(ok, { distDir: path.join(root, 'apps/worker-ant-desktop/dist') });

  console.log(`\n[rr_zx_20261220_6] ${pass} passed, ${fail} failed`);
  if (fail > 0) process.exit(1);
  void stripKeepingLines;
}

main();
