/**
 * zx_20261214_1 B4 受控回归 —— 里程碑改动的受影响 rr 门禁（M17）。
 *
 * 钉住四件事：
 *   R-1 渲染层文件 ⇒ 必跑 rr_zx_20261128_1/_3 与 rr_zx_20261213_2_b2；
 *   R-2 形态/能力词表文件 ⇒ 必跑 rr_zx_20260920_1 与 rr_zx_20261017_1；
 *   R-3 无关文件（plans/docs）⇒ 不产生必跑项（不制造假红）；
 *   M-1 证据比对：只跑新脚本 ⇒ 全部缺失；跑其中一个 ⇒ 其余缺失；全量 rr ⇒ 全覆盖。
 *   W-1 接线：control-finalize 在 finalize 前调用同源纯函数并以 `milestone_regression_missing` 拒绝。
 *
 * 纪律：零网络 / 零 electron / 零 better-sqlite3。
 */
import fs from 'node:fs';
import path from 'node:path';
import { stripKeepingLines } from './lib/rr-pins.js';
import { requiredRegressionSuites, missingRegressionSuites } from '../apps/worker-ant-desktop/src/main/core/milestone-regression.js';

const ROOT = path.join(__dirname, '..');

let pass = 0;
let fail = 0;
function ok(cond: boolean, label: string, detail?: string): void {
  if (cond) { pass++; console.log(`  PASS ${label}${detail ? ` — ${detail}` : ''}`); }
  else { fail++; console.error(`  FAIL ${label}${detail ? ` — ${detail}` : ''}`); }
}

function readCode(rel: string): string {
  return stripKeepingLines(fs.readFileSync(path.join(ROOT, rel), 'utf-8')).join('\n');
}

function main(): void {
  console.log('\n【R-1/R-2】按改动文件推导必跑套件');
  const renderer = requiredRegressionSuites(['apps/worker-ant-desktop/renderer/src/pages/TaskDetailPage.tsx']);
  ok(renderer.some((r) => r.suite === 'rr_zx_20261128_1') && renderer.some((r) => r.suite === 'rr_zx_20261213_2_b2'),
    'R-1a 渲染层 ⇒ 页面行数棘轮三套件', `suites=${renderer.map((r) => r.suite).join(',')}`);
  const arch = requiredRegressionSuites(['apps/worker-ant-desktop/src/main/core/task-archetype.ts']);
  ok(arch.some((r) => r.suite === 'rr_zx_20260920_1') && arch.some((r) => r.suite === 'rr_zx_20261017_1'),
    'R-2a 形态词表 ⇒ 逐成员断言两套件', `suites=${arch.map((r) => r.suite).join(',')}`);
  const plans = requiredRegressionSuites(['plans/improve/zx_20261213_3.md', 'data/task_outputs/x.json']);
  ok(plans.length === 0, 'R-3a 无关文件 ⇒ 无必跑项', `count=${plans.length}`);
  const union = requiredRegressionSuites([
    'apps/worker-ant-desktop/renderer/src/pages/TaskDetailPage.tsx',
    'apps/worker-ant-desktop/src/main/core/model-request.ts',
  ]);
  ok(union.length === 5, 'R-1b/R-2b 两类改动取并集且去重 ⇒ 5 个套件', `count=${union.length}`);

  console.log('\n【M-1】证据比对');
  const need = ['rr_zx_20261128_1', 'rr_zx_20261128_3', 'rr_zx_20261213_2_b2'];
  const onlyOwn = missingRegressionSuites(need, ['node_modules/.bin/tsx scripts/rr_zx_20261213_3_s2.ts']);
  ok(onlyOwn.length === 3, 'M-1a 只跑本 S 新脚本 ⇒ 三个全缺', `missing=${onlyOwn.join(',')}`);
  const one = missingRegressionSuites(need, ['node_modules/.bin/tsx scripts/rr_zx_20261128_1.ts']);
  ok(one.length === 2 && !one.includes('rr_zx_20261128_1'), 'M-1b 跑了一个 ⇒ 只缺其余两个', `missing=${one.join(',')}`);
  const full = missingRegressionSuites(need, ['pnpm rr:all --skip-env']);
  ok(full.length === 0, 'M-1c 全量 rr ⇒ 全覆盖');
  const filteredFull = missingRegressionSuites(need, ['node scripts/run-rr-all.mjs rr_zx_20261213_3_s2']);
  ok(filteredFull.length === 3, 'M-1d 带过滤器的 run-rr-all 不算全量', `missing=${filteredFull.length}`);

  console.log('\n【W-1】finalize 接线');
  const cf = readCode('apps/worker-ant-desktop/src/main/core/tools/control-finalize.ts');
  ok(/requiredRegressionSuites\(files\)/.test(cf), 'W-1a control-finalize 调用同源推导');
  ok(/milestone_regression_missing/.test(cf), 'W-1b 缺跑时以该键拒绝 finalize');

  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail === 0 ? 0 : 1);
}

main();
