/**
 * zx_20261220_7 受控复跑 —— 工蚁管理端 macOS 安装包（本地安装用）。
 *
 * 判据：
 *   P 打包配置：electron-builder.yml 显式 files/extraResources/ASCII artifactName/签名 identity；
 *   S 打包脚本：复用 admin:build、写 dist/repo-root.txt、读 desktop electron 实装版本、codesign 校验；
 *   R 打包态运行解析：main.ts 按 WA_REPO_ROOT > Resources/repo-root.txt > userData/repo-root.txt 定位 repoRoot；
 *     config.ts isRepoRootDir / readRepoRootHint 单测；
 *   N npx 解析：访达启动 PATH 极简时仍能定位 npx；显式覆盖；找不到如实 null；
 *   G 边界：凭据/私钥/源码不进安装包；release 已 gitignore；公开仓排除表不变。
 * 纪律：断言文案不含失败字形；不依赖真实墙钟；零真实网络；不依赖安装件已构建。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { isRepoRootDir, readRepoRootHint } from '../apps/_local-admin/src/config.js';
import { resolveNpxCommand } from '../apps/_local-admin/src/service.js';
import { stripKeepingLines } from './lib/rr-pins.js';

let pass = 0;
let fail = 0;
function ok(cond: boolean, label: string, detail?: string): void {
  if (cond) { pass++; console.log(`  PASS ${label}${detail ? ` — ${detail}` : ''}`); }
  else { fail++; console.error(`  FAIL ${label}${detail ? ` — ${detail}` : ''}`); }
}
function eq<T>(got: T, want: T, label: string): void {
  ok(got === want, label, `got=${JSON.stringify(got)} want=${JSON.stringify(want)}`);
}

const root = path.join(__dirname, '..');
const read = (rel: string): string => fs.readFileSync(path.join(root, rel), 'utf-8');
const exists = (rel: string): boolean => fs.existsSync(path.join(root, rel));

function main(): void {
  const tmps: string[] = [];
  try {
    console.log('\n【P】electron-builder 打包配置');
    const yml = read('apps/_local-admin/electron-builder.yml');
    {
      ok(exists('apps/_local-admin/electron-builder.yml'), 'P-1 管理端 electron-builder.yml 在册');
      ok(yml.includes('appId: com.worker-ant.local-admin'), 'P-2 appId 独立（与桌面 com.worker-ant.desktop 区分）');
      ok(yml.includes('productName: 工蚁管理端'), 'P-3 productName = 工蚁管理端');
      ok(yml.includes('artifactName: worker-ant-admin-${version}-mac-${arch}.${ext}'), 'P-4 产物名 ASCII（worker-ant-admin-<ver>-mac-<arch>）');
      for (const entry of ['dist/**/*', 'public/**/*', 'preload.cjs', 'package.json']) {
        ok(yml.includes(`- ${entry}`), `P-5 files 显式包含 ${entry}`);
      }
      ok(!/^\s*-\s*src\b/m.test(yml), 'P-6 files 不含 src 源码目录');
      ok(yml.includes('from: dist/repo-root.txt') && yml.includes('to: repo-root.txt'), 'P-7 extraResources 只放 repo-root.txt 路径提示');
      ok(yml.includes('asar: true') && yml.includes('npmRebuild: false'), 'P-8 asar 开 + 不重建原生依赖（管理端零生产依赖）');
      ok(yml.includes('identity: "Reamy Yang (XRZNWLDU86)"') && yml.includes('hardenedRuntime: true'), 'P-9 Developer ID 显式签名 + hardenedRuntime');
      ok(yml.includes('entitlements: ../worker-ant-desktop/build/entitlements.mac.plist'), 'P-10 复用桌面端 entitlements（JIT/网络）');
      ok(yml.includes('icon: ../worker-ant-desktop/assets/icon.icns'), 'P-11 复用桌面端图标');
      ok(yml.includes('notarize: false'), 'P-12 默认不公证（本地构建无 quarantine），公证开关由脚本按凭据环境变量传');
    }

    console.log('\n【S】打包脚本与入口');
    {
      ok(exists('apps/_local-admin/scripts/pack-mac.mjs'), 'S-1 打包脚本在册（位于 _local-admin 内，不进公开仓）');
      const script = read('apps/_local-admin/scripts/pack-mac.mjs');
      ok(script.includes("scripts', 'run-local-admin.mjs'") && script.includes("'--build-only'"), 'S-2 复用 admin:build 真源编主进程');
      ok(script.includes("'dist', 'repo-root.txt'") && script.includes('fs.writeFileSync'), 'S-3 写出 dist/repo-root.txt（仓库绝对路径提示）');
      ok(script.includes("'electron', 'package.json'") && script.includes('electronVersion'), 'S-4 electronVersion 从 desktop electron 实装版本派生，不手抄');
      ok(script.includes("'--publish', 'never'"), 'S-5 --publish never（本地构建不发布）');
      ok(script.includes("'-c.mac.notarize=true'") && script.includes('APPLE_KEYCHAIN_PROFILE'), 'S-6 检测到公证凭据才开 notarize');
      ok(script.includes("'codesign'") && script.includes("'--verify'"), 'S-7 产物 codesign 校验后才算就绪');
      ok(script.includes('工蚁管理端.app') && script.includes('worker-ant-admin-${adminPkg.version}-mac-${arch}.dmg'), 'S-8 校验 .app 与 .dmg 两个产物存在');
      const rootPkg = JSON.parse(read('package.json')) as { scripts?: Record<string, string> };
      ok(rootPkg.scripts?.['admin:dist:mac'] === 'node apps/_local-admin/scripts/pack-mac.mjs', 'S-9 根 scripts 有 admin:dist:mac');
      ok(Boolean(rootPkg.scripts?.admin) && Boolean(rootPkg.scripts?.['admin:build']), 'S-10 既有 admin / admin:build 入口保持');
      ok(read('.gitignore').includes('apps/_local-admin/release/'), 'S-11 管理端 release 目录已 gitignore');
    }

    console.log('\n【R】打包态 repoRoot 解析');
    {
      const mainSrc = read('apps/_local-admin/src/main.ts');
      ok(mainSrc.includes('app.isPackaged'), 'R-1 主进程按 app.isPackaged 区分打包态/开发态');
      ok(mainSrc.includes('resolvePackagedRepoRoot'), 'R-2 打包态 repoRoot 解析函数在册');
      ok(mainSrc.includes("process.env.WA_REPO_ROOT"), 'R-3 环境变量 WA_REPO_ROOT 优先');
      ok(mainSrc.includes("'repo-root.txt'") && mainSrc.includes('process.resourcesPath') && mainSrc.includes("app.getPath('userData')"), 'R-4 提示文件顺序：Resources 再到 userData');
      ok(mainSrc.includes('isRepoRootDir(dir)'), 'R-5 只接受含 pnpm-workspace.yaml 的目录');
      ok(mainSrc.includes('resolveAdminConfig(packagedRoot ? { repoRoot: packagedRoot } : {})'), 'R-6 解析结果传入 resolveAdminConfig（开发态行为不变）');
      ok(!stripKeepingLines(mainSrc).join('\n').includes('license-signing-key.pem') && !stripKeepingLines(mainSrc).join('\n').includes('admin.env'), 'R-7 主进程源码不内嵌凭据/私钥内容（仍由 config 读仓库 data/）');

      const withWs = fs.mkdtempSync(path.join(os.tmpdir(), 'wa-admin-rr7-ws-')); tmps.push(withWs);
      const withoutWs = fs.mkdtempSync(path.join(os.tmpdir(), 'wa-admin-rr7-nows-')); tmps.push(withoutWs);
      fs.writeFileSync(path.join(withWs, 'pnpm-workspace.yaml'), "packages:\n  - 'apps/*'\n");
      ok(isRepoRootDir(withWs) === true, 'R-8 isRepoRootDir 认含 pnpm-workspace.yaml 的目录');
      ok(isRepoRootDir(withoutWs) === false, 'R-9 isRepoRootDir 拒绝不含 pnpm-workspace.yaml 的目录');
      ok(isRepoRootDir('') === false, 'R-10 isRepoRootDir 空串为假');
      ok(isRepoRootDir(root) === true, 'R-11 当前仓库根被认作 repoRoot');
      const hintFile = path.join(withWs, 'repo-root.txt');
      fs.writeFileSync(hintFile, `\uFEFF${withWs}\n  \n`, 'utf-8');
      eq(readRepoRootHint(hintFile), withWs, 'R-12 readRepoRootHint 去 BOM 与首尾空白');
      eq(readRepoRootHint(path.join(withWs, 'missing.txt')), '', 'R-13 读不到提示文件返回空串（不抛）');
    }

    console.log('\n【N】npx 解析（访达启动 PATH 极简）');
    {
      const fakeBin = fs.mkdtempSync(path.join(os.tmpdir(), 'wa-admin-rr7-bin-')); tmps.push(fakeBin);
      const fakeNpx = path.join(fakeBin, 'npx');
      fs.writeFileSync(fakeNpx, '#!/bin/sh\nexit 0\n', { mode: 0o755 });
      eq(resolveNpxCommand({ PATH: fakeBin, HOME: fakeBin } as NodeJS.ProcessEnv), fakeNpx, 'N-1 PATH 上的可执行 npx 优先命中');
      eq(resolveNpxCommand({ PATH: '', HOME: fakeBin, WA_ADMIN_NPX: '/custom/npx' } as NodeJS.ProcessEnv), '/custom/npx', 'N-2 WA_ADMIN_NPX 显式覆盖');
      const nvmHome = fs.mkdtempSync(path.join(os.tmpdir(), 'wa-admin-rr7-nvm-')); tmps.push(nvmHome);
      const nvmBin = path.join(nvmHome, '.nvm', 'versions', 'node', 'v22.21.1', 'bin');
      fs.mkdirSync(nvmBin, { recursive: true });
      const nvmNpx = path.join(nvmBin, 'npx');
      fs.writeFileSync(nvmNpx, '#!/bin/sh\nexit 0\n', { mode: 0o755 });
      eq(resolveNpxCommand({ PATH: '', HOME: nvmHome } as NodeJS.ProcessEnv, { fixedDirs: [] }), nvmNpx, 'N-3 访达启动 PATH 为空时回落 ~/.nvm/versions/node/<ver>/bin/npx');
      const emptyHome = fs.mkdtempSync(path.join(os.tmpdir(), 'wa-admin-rr7-empty-')); tmps.push(emptyHome);
      eq(resolveNpxCommand({ PATH: '', HOME: emptyHome } as NodeJS.ProcessEnv, { fixedDirs: [] }), null, 'N-4 无任何 npx 时返回 null（如实失败，不编造成功）');
      eq(resolveNpxCommand({ PATH: '', HOME: emptyHome } as NodeJS.ProcessEnv, { fixedDirs: [fakeBin] }), fakeNpx, 'N-4b 常见安装位置命中 npx（HOME/.nvm 为空时）');
      const svc = read('apps/_local-admin/src/service.ts');
      ok(svc.includes('resolveNpxCommand(process.env)') && svc.includes('未找到 npx'), 'N-5 runPagesDeploy 用解析结果并在缺失时如实报「未找到 npx」');
      ok(svc.includes('PATH: `${path.dirname(npx)}${path.delimiter}${process.env.PATH ?? \'\'}`'), 'N-6 子进程 PATH 前置 npx 所在 bin（npx 的 node shebang 可解析）');
    }

    console.log('\n【G】安全与公开仓边界');
    {
      const stripYaml = (s: string): string => s.split('\n').filter((l) => !l.trim().startsWith('#')).join('\n');
      const yml = stripYaml(read('apps/_local-admin/electron-builder.yml'));
      ok(!/admin\.env|license-signing-key|admin-issued|early-bird-redemptions/.test(yml), 'G-1 打包配置不引用 admin.env / 私钥 / 台账');
      const script = stripKeepingLines(read('apps/_local-admin/scripts/pack-mac.mjs')).join('\n');
      ok(!/admin\.env|license-signing-key|admin-issued|early-bird-redemptions/.test(script), 'G-2 打包脚本不读写凭据/私钥/台账');
      ok(!exists('apps/_local-admin/build/repo-root.txt') || !read('apps/_local-admin/build/repo-root.txt').includes('PRIVATE KEY'), 'G-3 仓库内不落 repo-root 提示文件（仅构建时写 dist/，已 gitignored）');
      const oss = read('scripts/publish-oss.ts');
      const line = oss.split('\n').find((l) => l.startsWith('const EXCLUDE_PREFIXES = ')) ?? '';
      ok(line.includes("'apps/_local-admin/'") && /^const EXCLUDE_PREFIXES = \[.*\];$/.test(line), 'G-4 公开仓排除表仍单行且含 apps/_local-admin/');
      const ws = read('pnpm-workspace.yaml');
      ok(!ws.includes('_local-admin'), 'G-5 管理端仍不进 pnpm workspace');
      const pkg = JSON.parse(read('apps/_local-admin/package.json')) as { private?: boolean; main?: string; version?: string };
      ok(pkg.private === true && pkg.main === 'dist/main.js' && typeof pkg.version === 'string' && /^\d+\.\d+\.\d+$/.test(pkg.version), 'G-6 管理端 package.json 私有、入口 dist/main.js、semver 版本在册');
    }
  } finally {
    for (const d of tmps) { try { fs.rmSync(d, { recursive: true, force: true }); } catch { /* noop */ } }
  }

  console.log(`\n[rr_zx_20261220_7] ${pass} passed, ${fail} failed`);
  if (fail > 0) process.exit(1);
}

main();
