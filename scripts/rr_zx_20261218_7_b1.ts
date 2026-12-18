/**
 * zx_20261218_7 B1 受控回归 —— 启动加载页使用 loading.mp4 动画。
 *
 * 验证：素材落 renderer/src/assets/loading.mp4（与 business-plan 源文件同字节）；
 *   App.tsx 导入并在启动全屏加载态用 <video autoPlay muted loop playsInline preload="auto">，
 *   保留「工蚁启动中…」；PageLoader 局部转圈仍在；构建产物含 loading*.mp4 且入口 chunk 引用。
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { checkBuildPins, stripKeepingLines } from './lib/rr-pins.js';

let pass = 0;
let fail = 0;
function ok(cond: boolean, label: string, detail?: string): void {
  if (cond) { pass++; console.log(`  ok ${label}${detail ? ` — ${detail}` : ''}`); }
  else { fail++; console.error(`  FAIL ${label}${detail ? ` — ${detail}` : ''}`); }
}
function eq(a: unknown, b: unknown, label: string): void {
  ok(JSON.stringify(a) === JSON.stringify(b), label, `${JSON.stringify(a)} = ${JSON.stringify(b)}`);
}
const sha = (p: string): string => crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex');

function main(): void {
  console.log('== zx_20261218_7 B1: 启动加载页 loading.mp4 ==');
  checkBuildPins(ok);
  const root = path.join(__dirname, '..');
  const srcVideo = path.join(root, 'business-plan/materials/images/loading.mp4');
  const dstVideo = path.join(root, 'apps/worker-ant-desktop/renderer/src/assets/loading.mp4');
  ok(fs.existsSync(dstVideo) && fs.statSync(dstVideo).isDirectory() === false, 'A1 renderer/src/assets/loading.mp4 存在');
  ok(fs.existsSync(srcVideo) && sha(dstVideo) === sha(srcVideo), 'A2 与 business-plan 源素材逐字节一致（sha256）');
  ok(fs.statSync(dstVideo).size > 100_000, 'A3 素材大小 >100KB（完整动画）', `${fs.statSync(dstVideo).size}B`);

  const app = stripKeepingLines(fs.readFileSync(path.join(root, 'apps/worker-ant-desktop/renderer/src/App.tsx'), 'utf-8')).join('\n');
  ok(/import loadingLoop from '\.\/assets\/loading\.mp4'/.test(app), 'B1 App.tsx 导入 loading.mp4');
  // zx_20261218_8 改钉（更强）：StartupLoading 增 ready/introDone 闸门，接入处传 ready 与 onIntroDone。
  ok(/function StartupLoading\(/.test(app) && /<StartupLoading\s+ready=\{loadingReady\}\s+onIntroDone=/.test(app),
    'B2 启动全屏加载态抽成 StartupLoading 并接入（带 ready/intro 闸门）');
  ok(/<video[\s\S]{0,400}src=\{loadingLoop\}/.test(app), 'B3 video src 绑定静态导入的动画');
  ok(app.includes('autoPlay') && app.includes('muted') && app.includes('loop') && app.includes('playsInline')
    && app.includes('preload="auto"'), 'B4 video 具备自动播放/静音/循环/内联/preload 属性');
  ok(app.includes('工蚁启动中…'), 'B5 启动文案保留');
  ok(/function PageLoader\(\)[\s\S]{0,300}animate-spin/.test(app), 'B6 路由局部加载 PageLoader 保持转圈不变');
  const startup = app.slice(app.indexOf('function StartupLoading'), app.indexOf('function PageLoader'));
  ok(startup.includes('aria-hidden="true"') && startup.includes('ring-line') && startup.includes('bg-paper'),
    'B7 视频为装饰性（aria-hidden）+ 卡片化样式 + 纸面背景适配');

  // 构建产物（须先 pnpm --filter @worker-ant/desktop-renderer build）
  const distAssets = path.join(root, 'apps/worker-ant-desktop/renderer/dist/assets');
  let builtMp4: string | null = null;
  try {
    const hit = fs.readdirSync(distAssets).filter((f) => /^loading-.*\.mp4$/.test(f));
    builtMp4 = hit[0] ?? null;
  } catch { /* dist 尚未构建 */ }
  ok(!!builtMp4, 'C1 renderer/dist/assets 含构建出的 loading-*.mp4', String(builtMp4));
  if (builtMp4) {
    ok(sha(path.join(distAssets, builtMp4)) === sha(dstVideo), 'C2 构建产物与源素材同字节');
    const jsFiles = fs.readdirSync(distAssets).filter((f) => f.endsWith('.js'));
    const refs = jsFiles.filter((f) => fs.readFileSync(path.join(distAssets, f), 'utf-8').includes(builtMp4!));
    ok(refs.length >= 1, 'C3 构建后的入口 chunk 引用该 mp4 资源', refs.join(','));
  }
  const html = fs.readFileSync(path.join(root, 'apps/worker-ant-desktop/renderer/dist/index.html'), 'utf-8');
  ok(/src="\.\/assets\/index-.*\.js"/.test(html), 'C4 dist/index.html 使用相对路径引用入口脚本（file:// 可用）');

  console.log(`\n[rr_zx_20261218_7_b1] ${pass} passed, ${fail} failed`);
  process.exit(fail === 0 ? 0 : 1);
}

main();
