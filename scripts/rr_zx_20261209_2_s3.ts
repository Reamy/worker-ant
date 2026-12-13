/**
 * zx_20261209_2 S3 受控回归（F3「度」）：探索配额**软告警**点明免费替代。
 *
 * 钉住三件事：
 *   ① 三档派生（research 45 / code 80 / plan_profile 45）的 `softMsg` 同时含
 *      `read_file / search_content`、`不占本配额`、`盘点优先`，且带既定的「替代出路」整句；
 *      `hardMsg` 仍含免费替代句（软硬两句同源，不因改软文案而丢硬文案）。
 *   ② 规划/研究派生键的 `softMsg` 与 `hardMsg` 都带「宽搜优先 search_content」注记（同源变量）。
 *   ③ 配额数值**未被本轮改动**：逐档 `deriveShellExploreQuota` 的 soft/hard 仍等于
 *      `resolveExplorationQuota`（唯一真源）派生值——软文案改动不动配额。
 *   另：静态 `SHELL_EXPLORE_QUOTA.softMsg` 同口径含免费替代句（无步数上下文的 meta 声明）。
 *
 * 纪律：零网络 / 零 electron；数值由 `resolveExplorationQuota` 现算，不抄旧表；
 *   断言文案不含成功/失败字形；不写只为下一轮的字面量。
 */
import { checkBuildPins } from './lib/rr-pins.js';
import {
  deriveShellExploreQuota,
  SHELL_EXPLORE_QUOTA,
} from '../apps/worker-ant-desktop/src/main/core/tool-registry.js';
import { resolveExplorationQuota } from '../apps/worker-ant-desktop/src/main/core/step-budget.js';

let pass = 0;
let fail = 0;
function ok(cond: boolean, label: string, detail?: string): void {
  if (cond) { pass++; console.log(`  ok ${label}${detail ? ` — ${detail}` : ''}`); }
  else { fail++; console.error(`  FAIL ${label}${detail ? ` — ${detail}` : ''}`); }
}
function eq(actual: unknown, expect: unknown, label: string): void {
  ok(JSON.stringify(actual) === JSON.stringify(expect), label, `期望 ${JSON.stringify(expect)} / 实得 ${JSON.stringify(actual)}`);
}

/** 软告警必须点明的三处：免费工具、不占本配额、盘点优先。 */
const FREE_FRAGS = ['read_file / search_content', '不占本配额', '盘点优先'] as const;
/** 方案 §六 定死的整句（软告警与静态 meta 共用同一句）。 */
const FREE_SENTENCE = '替代出路：read_file / search_content 不占本配额（盘点优先它们，而不是 grep -r），成果用 write_file 直接写入。';
const WIDE_NOTE = '宽搜优先 search_content';

function sectionPins(): void {
  console.log('\n【P】build 标识与在册核对');
  checkBuildPins(ok);
}

function sectionDerived(): void {
  console.log('\n【A】三档派生：软告警点明免费替代');
  const tiers: Array<{ archetype: string; steps: number }> = [
    { archetype: 'research', steps: 45 },
    { archetype: 'code', steps: 80 },
    { archetype: 'plan_profile', steps: 45 },
  ];
  for (const { archetype, steps } of tiers) {
    const tag = `${archetype}@${steps}`;
    const want = resolveExplorationQuota(steps, archetype);
    const q = deriveShellExploreQuota(steps, archetype);
    // 配额数值不动：派生口吐出的阈值必须仍等于真源纯函数值（不抄旧表）。
    eq([q.soft, q.hard], [want.soft, want.hard], `${tag} soft/hard 仍等于 resolveExplorationQuota 派生值`);
    ok(q.soft < q.hard, `${tag} 软线仍在硬线之前一档（未因改文案动数值）`, `${q.soft}/${q.hard}`);
    eq(String(q.softMsg.includes(FREE_SENTENCE)), 'true', `${tag} softMsg 含既定「替代出路」整句`);
    for (const frag of FREE_FRAGS) {
      ok(q.softMsg.includes(frag), `${tag} softMsg 含「${frag}」`);
    }
    ok(q.softMsg.includes('立即停止探索'), `${tag} softMsg 仍保留「立即停止探索」的提醒`);
    ok(q.hardMsg.includes('替代出路：read_file / search_content 不占本配额'),
      `${tag} hardMsg 仍含免费替代句（软硬同源，未丢）`);
    // 宽搜注记只随规划/研究派生键出现（code 不夹带）。
    const wantWide = archetype === 'plan_profile' || archetype === 'research';
    eq(String(q.softMsg.includes(WIDE_NOTE)), String(wantWide), `${tag} softMsg 宽搜注记按派生键${wantWide ? '在' : '不在'}`);
    eq(String(q.hardMsg.includes(WIDE_NOTE)), String(wantWide), `${tag} hardMsg 宽搜注记按派生键${wantWide ? '在' : '不在'}`);
  }
}

function sectionStatic(): void {
  console.log('\n【B】静态 meta 同口径（无步数上下文）');
  eq(String(SHELL_EXPLORE_QUOTA.softMsg.includes(FREE_SENTENCE)), 'true', '静态 SHELL_EXPLORE_QUOTA.softMsg 含既定「替代出路」整句');
  for (const frag of FREE_FRAGS) {
    ok(SHELL_EXPLORE_QUOTA.softMsg.includes(frag), `静态 softMsg 含「${frag}」`);
  }
  ok(SHELL_EXPLORE_QUOTA.hardMsg.includes('替代出路：read_file / search_content 不占本配额'),
    '静态 hardMsg 仍含免费替代句');
  // 静态数值仍是 meta 声明：与 document 派生档一致（该档恰为静态 12/20，真源派生而非手抄）。
  const doc = resolveExplorationQuota(60, 'document');
  eq([SHELL_EXPLORE_QUOTA.soft, SHELL_EXPLORE_QUOTA.hard], [doc.soft, doc.hard],
    '静态 meta 数值仍与 document 派生档一致（未随文案改动）');
}

function main(): void {
  console.log('\n=== rr_zx_20261209_2_s3 受控复跑开始 ===');
  sectionPins();
  sectionDerived();
  sectionStatic();
  console.log(`\n汇总：${pass} 通过 / ${fail} 失败`);
  if (fail > 0) process.exit(1);
}

main();
