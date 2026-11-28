/**
 * zx_20261126_1「更·源·签·验」受控复跑。
 *
 * 分组（按方案 §4）：
 *   A「源」electron-builder 的 generic feed 配置与构建入口 --publish never
 *   B「更」发布脚本的清单解析、校验、上传顺序与缓存头
 *   C「签」更新通道门禁只看包内 app-update.yml（URL 存在不等于通道存在）
 *   D「验」方案/基线在册 + build pins
 *
 * 纪律：直引生产函数；两侧标本同试；断言文案不含失败字形；轮次由载体自身派生。
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { checkBuildPins } from './lib/rr-pins.js';
import {
  buildUploadPlan,
  cacheControlFor,
  contentTypeFor,
  manifestChannel,
  parseUpdateManifest,
} from './publish-updates-r2.mjs';
import { updateFeedPresent } from '../apps/worker-ant-desktop/src/main/core/update-feed.js';

let pass = 0;
let fail = 0;
function ok(cond: boolean, label: string, detail?: string): void {
  if (cond) {
    pass++;
    console.log(`  ok ${label}${detail ? ` — ${detail}` : ''}`);
  } else {
    fail++;
    console.error(`  FAIL ${label}${detail ? ` — ${detail}` : ''}`);
  }
}
function eq(actual: unknown, expect: unknown, label: string): void {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expect);
  ok(a === e, label, `${a} vs ${e}`);
}
function throws(fn: () => unknown, needle: string, label: string): void {
  try {
    fn();
    ok(false, label, '未抛错');
  } catch (err) {
    const msg = String((err as Error)?.message ?? err);
    ok(msg.includes(needle), label, msg);
  }
}

const root = path.join(__dirname, '..');
const SELF = path.basename(__filename).replace(/\.ts$/, '');
const ROUND = SELF.replace(/^rr_/, '');
const desktopDir = path.join(root, 'apps/worker-ant-desktop');
const builderYml = path.join(desktopDir, 'electron-builder.yml');
const SCRIPT = path.join(root, 'scripts/publish-updates-r2.mjs');

function readJson<T>(file: string): T {
  return JSON.parse(fs.readFileSync(file, 'utf-8')) as T;
}

function sha512Base64(buf: Buffer): string {
  return crypto.createHash('sha512').update(buf).digest('base64');
}

/** 造一个最小 release 目录；manifest 由本题真源格式直写。 */
function makeFixture(opts: {
  version?: string;
  artifact?: string;
  body?: Buffer;
  withBlockmap?: boolean;
  corruptSha?: boolean;
  omitArtifact?: boolean;
  withManifest?: boolean;
} = {}): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wa-upd-rr-'));
  const version = opts.version ?? '0.9.1';
  const artifact = opts.artifact ?? `工蚁-${version}-mac-arm64.zip`;
  const body = opts.body ?? Buffer.from(`payload-${version}`);
  if (!opts.omitArtifact) {
    fs.writeFileSync(path.join(dir, artifact), body);
    if (opts.withBlockmap !== false) {
      fs.writeFileSync(path.join(dir, `${artifact}.blockmap`), Buffer.from('blockmap'));
    }
  }
  if (opts.withManifest !== false) {
    const sha = opts.corruptSha ? 'Z'.repeat(86) : sha512Base64(body);
    fs.writeFileSync(
      path.join(dir, 'latest-mac.yml'),
      [
        `version: ${version}`,
        'files:',
        `  - url: ${artifact}`,
        `    sha512: ${sha}`,
        `    size: ${body.length}`,
        `path: ${artifact}`,
        `sha512: ${sha}`,
        `releaseDate: '2026-11-26T00:00:00.000Z'`,
        '',
      ].join('\n'),
    );
  }
  return dir;
}

// ── A「源」────────────────────────────────────────────────────────────
function publishBlockOf(yml: string): string {
  const lines = yml.split(/\r?\n/);
  const start = lines.findIndex((l) => /^publish:\s*$/.test(l));
  if (start < 0) return '';
  const out: string[] = [];
  for (let i = start + 1; i < lines.length; i++) {
    const line = lines[i];
    if (/^\S/.test(line) && !line.startsWith('#')) break;
    out.push(line);
  }
  return out.join('\n');
}

function sectionA(): void {
  console.log('\n【A】feed 配置与构建入口');
  const yml = fs.readFileSync(builderYml, 'utf-8');

  ok(/^publish:\s*$/m.test(yml), 'A1 publish 已启用（非注释）');
  const block = publishBlockOf(yml);
  ok(/^\s+provider:\s*github\s*$/m.test(block), 'A2 provider 为 github');
  ok(/^\s+owner:\s*Reamy\s*$/m.test(block), 'A3 owner 为 Reamy');
  ok(/^\s+repo:\s*worker-ant\s*$/m.test(block), 'A4 repo 为 worker-ant');
  ok(!/^\s+url:\s*\S+/m.test(block), 'A5 publish 块内没有残留 generic url（不半切换）');
  ok(!block.includes('generic'), 'A6 publish 块内没有 generic provider');

  const asciiNames = yml.match(/artifactName:\s*worker-ant-\$\{version\}-(mac|win|linux)-\$\{arch\}\.\$\{ext\}/g) ?? [];
  eq(asciiNames.length, 3, 'A7 三平台产物名均为 ASCII（与 yml 资产名逐字对齐）');
  ok(!yml.includes('${productName}-${version}'), 'A8 无残留中文产物名模板');

  const pkg = readJson<{ scripts: Record<string, string> }>(path.join(desktopDir, 'package.json'));
  ok(pkg.scripts.pack.includes('--publish never'), 'A9 pack 显式 --publish never');
  ok(pkg.scripts.dist.includes('--publish never'), 'A10 dist 显式 --publish never');

  const targetScript = fs.readFileSync(path.join(root, 'scripts/build-desktop-target.mjs'), 'utf-8');
  ok(
    targetScript.includes("'--publish', 'never'"),
    'A11 build-desktop-target 显式 --publish never',
  );

  const rootPkg = readJson<{ scripts: Record<string, string> }>(path.join(root, 'package.json'));
  eq(rootPkg.scripts['release:updates'], 'node scripts/publish-updates-r2.mjs', 'A12 R2 备选脚本 release:updates 在册');

  const deploy = fs.readFileSync(path.join(root, 'docs/DEPLOY.md'), 'utf-8');
  ok(deploy.includes('latest-mac.yml') && deploy.includes('gh release create'), 'A13 发版文档把清单与 release 装配写在一起');
  ok(deploy.includes('同一个') , 'A14 文档写明清单/安装包须同一 release');
}

// ── B「更」────────────────────────────────────────────────────────────
function sectionB(): void {
  console.log('\n【B】发布脚本');

  const parsed = parseUpdateManifest(
    [
      'version: 1.2.3',
      'files:',
      '  - url: a.zip',
      '    sha512: AAA',
      '    size: 5',
      '  - url: b.exe',
      '    sha512: BBB',
      '    size: 6',
      'path: a.zip',
      'sha512: AAA',
      '',
    ].join('\n'),
  );
  eq(parsed.version, '1.2.3', 'B1 解析 version');
  eq(parsed.files.map((f) => f.url), ['a.zip', 'b.exe'], 'B2 解析 files 顺序');
  eq(parsed.files[1].size, 6, 'B3 解析 size');
  eq(parsed.path, 'a.zip', 'B4 解析顶层 path');
  eq(manifestChannel('latest-mac.yml'), 'mac', 'B5 通道名 mac');
  eq(manifestChannel('latest.yml'), 'latest', 'B6 通道名 latest');
  eq(manifestChannel('latest-linux.yml'), 'linux', 'B7 通道名 linux');

  eq(cacheControlFor('latest-mac.yml'), 'no-store', 'B8 清单不缓存');
  ok(cacheControlFor('x.zip').includes('immutable'), 'B9 产物长缓存');
  eq(contentTypeFor('a.zip'), 'application/zip', 'B10 zip 类型');
  eq(contentTypeFor('工蚁-1.2.3-win-x64.exe'), 'application/vnd.microsoft.portable-executable', 'B11 exe 类型（中文名）');
  eq(contentTypeFor('工蚁-1.2.3-linux-x86_64.AppImage'), 'application/octet-stream', 'B12 AppImage 类型');
  eq(contentTypeFor('latest.yml'), 'text/yaml; charset=utf-8', 'B13 清单类型');

  const dir = makeFixture();
  const plan = buildUploadPlan({ releaseDir: dir, prefix: 'desktop/stable/' });
  eq(plan.items.map((i) => i.kind), ['artifact', 'blockmap', 'manifest'], 'B14 上传顺序：产物 → blockmap → 清单');
  eq(plan.items[0].key, 'desktop/stable/工蚁-0.9.1-mac-arm64.zip', 'B15 中文文件名按原文作 key');
  eq(plan.manifests[0].version, '0.9.1', 'B16 清单版本');
  eq(plan.verified.length, 1, 'B17 sha512 已核对 1 件');

  throws(
    () => buildUploadPlan({ releaseDir: makeFixture({ omitArtifact: true }) }),
    '产物不存在',
    'B18 缺产物即停',
  );
  throws(
    () => buildUploadPlan({ releaseDir: makeFixture({ corruptSha: true }) }),
    'sha512 与清单不符',
    'B19 sha512 不符即停',
  );
  throws(
    () => buildUploadPlan({ releaseDir: makeFixture({ withManifest: false }) }),
    '没有 latest*.yml',
    'B20 无清单即停（不空传）',
  );

  const src = fs.readFileSync(SCRIPT, 'utf-8');
  ok(src.includes("opts.dryRun = !opts.upload || opts.dryRun"), 'B21 默认 dry-run（缺省不外发）');
  ok(src.includes('--remote'), 'B22 显式操作远端桶');
}

// ── C「签」────────────────────────────────────────────────────────────
function sectionC(): void {
  console.log('\n【C】更新通道门禁');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'wa-feed-'));
  fs.writeFileSync(path.join(tmp, 'app-update.yml'), 'provider: generic\n');

  eq(updateFeedPresent({ isPackaged: true, resourcesPath: tmp }), true, 'C1 打包版且包内有清单：放行');
  eq(updateFeedPresent({ isPackaged: true, resourcesPath: path.join(tmp, 'nope') }), false, 'C2 打包版但没有清单：不放行');
  eq(updateFeedPresent({ isPackaged: false, resourcesPath: tmp }), false, 'C3 开发态：不放行');

  // 反证：配置里写了 publish.url（本仓 electron-builder.yml 已有），但包内没有
  // app-update.yml 时仍必须判否——URL 存在不等于通道存在。
  const src = fs.readFileSync(path.join(desktopDir, 'src/main/auto-updater.ts'), 'utf-8');
  ok(src.includes("from './core/update-feed.js'"), 'C4 门禁复用 core/update-feed');
  ok(!src.includes('setFeedURL('), 'C5 无 setFeedURL 绕过门禁');
  eq(updateFeedPresent({ isPackaged: true, resourcesPath: path.join(tmp, 'nope') }), false, 'C6 publish.url 不构成通道（反证）');
}

// ── D「验」────────────────────────────────────────────────────────────
function sectionD(): void {
  console.log('\n【D】方案与基线在册');
  const planFile = path.join(root, 'plans/improve', `${ROUND}.md`);
  ok(fs.existsSync(planFile), 'D1 本轮方案在册', planFile);
  const planText = fs.existsSync(planFile) ? fs.readFileSync(planFile, 'utf-8') : '';
  ok(planText.includes(ROUND), 'D2 方案自述轮次与本脚本同源');

  const baselinePath = path.join(root, 'data', `baseline_${ROUND}.json`);
  ok(fs.existsSync(baselinePath), 'D3 基线 JSON 在册', baselinePath);
  if (fs.existsSync(baselinePath)) {
    const b = readJson<{
      cloudflarePages?: { maxAssetSizeMiB?: unknown };
      releaseArtifacts090?: { files?: Record<string, number> };
      r2?: { freeStorageGBMonth?: unknown };
      updater?: { electronicUpdaterVersion?: unknown };
    }>(baselinePath);
    eq(b.cloudflarePages?.maxAssetSizeMiB, 25, 'D4 基线记录 Pages 25 MiB 上限');
    const installerSizes = Object.entries(b.releaseArtifacts090?.files ?? {})
      .filter(([name]) => !name.endsWith('.blockmap'))
      .map(([, size]) => size);
    ok(
      installerSizes.length > 0 && installerSizes.every((n) => n > 25 * 1024 * 1024),
      'D5 基线记录全部安装件超过 Pages 上限',
      installerSizes.join(','),
    );
    eq(b.r2?.freeStorageGBMonth, 10, 'D6 基线记录 R2 免费 10 GB');
    ok(typeof b.updater?.electronicUpdaterVersion === 'string', 'D7 基线记录更新器版本');
  }

  checkBuildPins(ok);
}

console.log(`[${SELF}] 自动更新通道复跑`);
sectionA();
sectionB();
sectionC();
sectionD();
console.log(`\n[${SELF}] ${pass} passed, ${fail} failed`);
if (fail > 0) process.exit(1);
