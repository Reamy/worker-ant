/**
 * zx_20261218_8 B1 受控回归 —— 启动动画首轮完整播放 + 未加载完循环等待。
 */
import fs from 'node:fs';
import path from 'node:path';
import { checkBuildPins, stripKeepingLines } from './lib/rr-pins.js';
import {
  shouldHoldStartup,
  introSafetyMs,
} from '../apps/worker-ant-desktop/renderer/src/lib/startup-gate.js';

let pass = 0;
let fail = 0;
function ok(cond: boolean, label: string, detail?: string): void {
  if (cond) { pass++; console.log(`  ok ${label}${detail ? ` — ${detail}` : ''}`); }
  else { fail++; console.error(`  FAIL ${label}${detail ? ` — ${detail}` : ''}`); }
}
function eq(a: unknown, b: unknown, label: string): void {
  ok(JSON.stringify(a) === JSON.stringify(b), label, `${JSON.stringify(a)} = ${JSON.stringify(b)}`);
}

function gateTests(): void {
  console.log('\n【A】启动闸纯函数');
  eq([shouldHoldStartup(false, false), shouldHoldStartup(true, false), shouldHoldStartup(false, true), shouldHoldStartup(true, true)],
    [true, true, true, false], 'A1 真值表：仅 ready ∧ introDone 同时满足才放行');
  eq(introSafetyMs(5.056), 6556, 'A2 5.056s 素材 ⇒ 6556ms（实长 + 1.5s 余量）');
  eq([introSafetyMs(undefined), introSafetyMs(0), introSafetyMs(Number.NaN), introSafetyMs(-1)], [6500, 6500, 6500, 6500],
    'A3 时长未知/非法 ⇒ 6500ms 兜底');
}

function staticTests(): void {
  console.log('\n【B】App.tsx 接线');
  const app = stripKeepingLines(fs.readFileSync(path.join(__dirname, '../apps/worker-ant-desktop/renderer/src/App.tsx'), 'utf-8')).join('\n');
  ok(app.includes("from './lib/startup-gate'") && app.includes('shouldHoldStartup(loadingReady, introDone)'),
    'B1 使用 shouldHoldStartup(loadingReady, introDone) 作为启动闸');
  ok(app.includes('const [introDone, setIntroDone] = useState(false)') && /<StartupLoading ready=\{loadingReady\} onIntroDone=\{/.test(app),
    'B2 ProtectedRoute 持 introDone 并把 ready/onIntroDone 交给 StartupLoading');
  ok(app.includes('function StartupLoading({ ready, onIntroDone }'), 'B3 StartupLoading 接收 ready/onIntroDone');
  ok(app.includes('onEnded={handleEnded}') && app.includes('v.currentTime = 0') && app.includes('v.play()'),
    'B4 首轮 ended 后若未就绪 ⇒ 从头重播继续循环');
  ok(app.includes('loop={introDone}'), 'B5 起手不 loop（首轮靠 ended 判定），首轮后才开启循环');
  ok(app.includes('onLoadedMetadata={(e) => armSafety(introSafetyMs(e.currentTarget.duration))}'),
    'B6 加载元数据后按视频实长设置兜底定时器');
  ok(app.includes("onError={() => finishIntro()}") && app.includes('window.setTimeout(finishIntro, 8000)'),
    'B7 视频错误/硬兜底 8s 均放行（不卡启动）');
  ok(app.includes('!ready') && app.includes('finishIntro()'), 'B8 仅在首轮未完成时触发 onIntroDone（幂等由 doneRef 守）');
  ok(!app.includes('if (authed === null || setup === null)'), 'B9 旧「就绪即立刻卸载动画」条件已移除');
}

function main(): void {
  console.log('== zx_20261218_8 B1: 启动动画完整播放一次 + 循环等待 ==');
  checkBuildPins(ok);
  gateTests();
  staticTests();
  console.log(`\n[rr_zx_20261218_8_b1] ${pass} passed, ${fail} failed`);
  process.exit(fail === 0 ? 0 : 1);
}

main();
