/**
 * zx_20261129_2「度」实施守门。
 *
 * 两件事：
 *   ① 自动更新下载百分比接到设置页（main 发 progress → preload 可清理 → renderer 订阅并画进度条）；
 *   ② 更新安装的重启链路：先有界收尾，再交给 Squirrel；before-quit 不得再 preventDefault。
 *
 * 静态判据读**去注释后的代码**，避免注释里写着"已接上"就算过。
 */
import fs from 'node:fs';
import path from 'node:path';
import { checkBuildPins, stripKeepingLines } from './lib/rr-pins.js';
import { readSettingsSource } from './lib/settings-src.js';

let pass = 0;
let fail = 0;
function ok(cond: boolean, label: string): void {
  if (cond) {
    pass++;
    console.log(`  ok ${label}`);
  } else {
    fail++;
    console.error(`  FAIL ${label}`);
  }
}

const root = path.join(__dirname, '..');
const readCode = (p: string): string => stripKeepingLines(fs.readFileSync(path.join(root, p), 'utf-8')).join('\n');

function main(): void {
  const auto = readCode('apps/worker-ant-desktop/src/main/auto-updater.ts');
  const idx = readCode('apps/worker-ant-desktop/src/main/index.ts');
  const pre = readCode('apps/worker-ant-desktop/src/preload/index.ts');
  const settings = stripKeepingLines(readSettingsSource(root)).join('\n');

  console.log('\n【P1】main：进度与完成状态');
  {
    ok(/autoUpdater\.on\('download-progress'/.test(auto), 'P1-1 监听 download-progress');
    ok(/sendToRenderer\('update:progress',\s*\{\s*percent:\s*progress\.percent\s*\}\)/.test(auto), 'P1-2 发 update:progress.percent');
    ok(/setDockProgress\(progress\.percent\s*\/\s*100\)/.test(auto), 'P1-3 Dock/任务栏同步百分比');
    ok(/sendToRenderer\('update:status',\s*\{\s*status:\s*'downloaded'\s*\}\)/.test(auto), 'P1-4 完成发 downloaded');
    ok(/sendToRenderer\('update:status',\s*\{\s*status:\s*'available',\s*version:\s*info\.version\s*\}\)/.test(auto), 'P1-5 发现新版本发 available + version');
  }

  console.log('\n【P2】重启链路：先收尾、再交给 Squirrel');
  {
    ok(/export async function prepareUpdateInstall/.test(idx), 'P2-1 prepareUpdateInstall 导出');
    ok(/Promise\.race\(\[\s*stopCore\(\)/.test(idx), 'P2-2 收尾有界（Promise.race + stopCore）');
    ok(/if \(updateInstallPrepared\) return;/.test(idx), 'P2-3 before-quit 对安装路径不再 preventDefault');
    ok(/initAutoUpdater\(\{\s*beforeInstall:\s*prepareUpdateInstall\s*\}\)/.test(idx), 'P2-4 把 beforeInstall 注入 auto-updater');
    ok(/await opts\.beforeInstall\?\.\(\)/.test(auto), 'P2-5 安装前先 await 收尾');
    ok(/autoUpdater\.quitAndInstall\(false, true\)/.test(auto), 'P2-6 收尾后再 quitAndInstall');
    ok(/app\.exit\(0\)/.test(auto), 'P2-7 8s 兜底强制退出，避免 ShipIt 干等');
  }

  console.log('\n【P3】preload：监听可清理');
  {
    ok(/onUpdateStatus:/.test(pre), 'P3-1 暴露 onUpdateStatus');
    ok(/return \(\) => \{\s*ipcRenderer\.removeListener\('update:status'/.test(pre), 'P3-2 返回清理函数并移除 update:status');
    ok(/removeListener\('update:progress'/.test(pre), 'P3-3 移除 update:progress');
    ok(/removeListener\('update:error'/.test(pre), 'P3-4 移除 update:error');
  }

  console.log('\n【P4】设置页：订阅并画进度');
  {
    ok(/window\.electronAPI\.onUpdateStatus\(/.test(settings), 'P4-1 设置页订阅 onUpdateStatus');
    ok(/data\.status === 'downloading'/.test(settings), 'P4-2 处理 downloading 状态');
    ok(/data\.status === 'downloaded'/.test(settings), 'P4-3 处理 downloaded 状态');
    ok(/data\.status === 'error'/.test(settings), 'P4-4 处理 error 状态');
    ok(/role="progressbar"/.test(settings), 'P4-5 进度条有 progressbar 语义');
    ok(/style=\{\{\s*width:\s*`\$\{p\.updatePercent\}%`\s*\}\}/.test(settings), 'P4-6 宽度绑定 updatePercent');
  }

  console.log('\n【Z】build pins');
  checkBuildPins(ok, { distDir: path.join(root, 'apps/worker-ant-desktop/dist') });

  console.log(`\n[rr_zx_20261129_2] ${pass} passed, ${fail} failed`);
  if (fail > 0) process.exit(1);
}

main();
