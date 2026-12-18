/**
 * zx_20261218_2 B4 受控回归 —— M-16：`checkBuildPins` P6 失败文案给出「先 rebuild dist」出路。
 *
 * 病根：zx_20261218_1 S5 把 build 升轮为 `zx_20261218_1` 后未 tsup rebuild 就跑全量，
 *   P6「产物内 build 值与源码同值」让 220 个套件假红（dist 仍是旧轮值），失败 detail 只说
 *   「实测 1 处：旧值」，没直接告诉人下一步该做什么。
 * 收口：`scripts/lib/rr-pins.ts` 的 P6 失败 detail 追加
 *   `（先 cd apps/worker-ant-desktop && pnpm build 重建 dist）`；label 子串「产物内 build 值与源码同值」不变。
 *
 * 断言（直引真实现 `checkBuildPins`，临时树标本，不碰真实 dist）：
 *   同值标本：P1–P6 全绿（判据未放松）；
 *   异值标本：P6 判红、label 子串不变、detail 含 rebuild 提示与实测旧值；
 *   缺值标本 / 多值标本：同样判红并带提示。
 *
 * 纪律：断言文案不含失败字形（run-rr-all 以该字形计失败记号）；
 *   标本标签经 q() 拼接，避免本脚本自身被 `scanBuildPins` 扫成 build 钉子。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { checkBuildPins } from './lib/rr-pins.js';

let pass = 0;
let fail = 0;
function ok(cond: boolean, label: string, detail?: string): void {
  if (cond) { pass++; console.log(`  PASS ${label}${detail ? ` — ${detail}` : ''}`); }
  else { fail++; console.error(`  FAIL ${label}${detail ? ` — ${detail}` : ''}`); }
}

/** 标本里的标签经拼接写入，避免源码自身被扫成 `build: 'zx_…'` 钉子。 */
const q = (s: string): string => "'" + s + "'";
const TAG = 'zx_20991231';
const OTHER = 'zx_20880101';
const P6_LABEL = '产物内 build 值与源码同值';
const HINT = '先 cd apps/worker-ant-desktop && pnpm build 重建 dist';

interface Rec { cond: boolean; label: string; detail: string }
function collect(): { rec: Rec[]; sink: (cond: boolean, label: string, detail?: string) => void } {
  const rec: Rec[] = [];
  return { rec, sink: (cond, label, detail) => { rec.push({ cond, label, detail: detail ?? '' }); } };
}

/** 搭一棵临时树：源码 build=TAG、方案与复跑脚本在册；dist 按 specimen 写入。 */
function makeTree(distSpecimen: { values: string[]; present: boolean }): string {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'rr-b4-pins-'));
  fs.mkdirSync(path.join(tmp, 'plans'), { recursive: true });
  fs.writeFileSync(path.join(tmp, 'plans', `${TAG}.md`), '# fixture\n');
  fs.mkdirSync(path.join(tmp, 'scripts'), { recursive: true });
  fs.writeFileSync(path.join(tmp, 'scripts', `rr_${TAG}.ts`), 'export {};\n');
  fs.writeFileSync(path.join(tmp, 'executor.ts'), `const a = { build: ${q(TAG)} };\n`);
  fs.mkdirSync(path.join(tmp, 'dist'), { recursive: true });
  if (distSpecimen.present) {
    const body = distSpecimen.values.map((v, i) => `const b${i} = { build: ${q(v)} };`).join('\n') + '\n';
    fs.writeFileSync(path.join(tmp, 'dist', 'main.js'), body);
  }
  return tmp;
}

function run(tmp: string): Rec[] {
  const { rec, sink } = collect();
  checkBuildPins(sink, {
    rootDir: tmp,
    srcPath: path.join(tmp, 'executor.ts'),
    scriptsDir: path.join(tmp, 'scripts'),
    plansDir: path.join(tmp, 'plans'),
    distDir: path.join(tmp, 'dist'),
  });
  return rec;
}

// ═════════════════════════════════════════════════════════════════════════
console.log('\n【同值标本】dist build 值与源码同值 ⇒ P1–P6 全绿（判据强度不变）');
{
  const tmp = makeTree({ present: true, values: [TAG] });
  try {
    const rec = run(tmp);
    ok(rec.length === 8, '同值-0 全套判据 8 条在册', `实测 ${rec.length}`);
    ok(rec.every((r) => r.cond), '同值-1 P1–P6 全绿',
      rec.filter((r) => !r.cond).map((r) => `${r.label}：${r.detail}`).join('｜'));
    const p6 = rec.find((r) => r.label.includes(P6_LABEL));
    ok(!!p6 && p6.cond === true, '同值-2 P6 命中且通过', p6 ? p6.detail : '(未播报)');
    ok(!!p6 && p6.label.includes(TAG), '同值-3 P6 label 仍带真源标签', p6 ? p6.label : '');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

// ═════════════════════════════════════════════════════════════════════════
console.log('\n【异值标本】dist 仍是旧轮 build 值 ⇒ P6 判红 · label 子串不变 · detail 带 rebuild 提示');
{
  const tmp = makeTree({ present: true, values: [OTHER] });
  try {
    const rec = run(tmp);
    const p6 = rec.find((r) => r.label.includes(P6_LABEL));
    ok(!!p6 && p6.cond === false, '异值-1 异值标本 P6 判红（不假绿）', p6 ? p6.detail : '(未播报)');
    ok(!!p6 && p6.label.includes(P6_LABEL), '异值-2 P6 label 子串「产物内 build 值与源码同值」保持不变', p6 ? p6.label : '');
    ok(!!p6 && p6.label.includes(TAG), '异值-3 P6 label 仍显示源码真源标签', p6 ? p6.label : '');
    ok(!!p6 && p6.detail.includes(HINT), '异值-4 失败 detail 含可行动出路「先 cd apps/worker-ant-desktop && pnpm build 重建 dist」', p6 ? p6.detail : '');
    ok(!!p6 && p6.detail.includes('pnpm build 重建 dist'), '异值-5 失败 detail 含「pnpm build 重建 dist」子串', p6 ? p6.detail : '');
    ok(!!p6 && p6.detail.includes(OTHER), '异值-6 失败 detail 如实点出实测旧值', p6 ? p6.detail : '');
    const othersBad = rec.filter((r) => !r.label.includes(P6_LABEL) && !r.cond);
    ok(othersBad.length === 0, '异值-7 其余判据不受影响（仅 P6 判红）',
      othersBad.map((r) => r.label).join('｜'));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

// ═════════════════════════════════════════════════════════════════════════
console.log('\n【缺值 / 多值标本】产物无 build 值、或出现多个值 ⇒ 同样判红并带提示');
{
  const tmp = makeTree({ present: true, values: [] });
  try {
    // present=true 但 values 空 ⇒ dist 有一个空 main.js（0 个 build 值）
    const rec = run(tmp);
    const p6 = rec.find((r) => r.label.includes(P6_LABEL));
    ok(!!p6 && p6.cond === false, '缺值-1 产物内无 build 值 ⇒ P6 判红', p6 ? p6.detail : '(未播报)');
    ok(!!p6 && p6.label.includes(P6_LABEL), '缺值-2 label 子串保持不变', p6 ? p6.label : '');
    ok(!!p6 && p6.detail.includes(HINT), '缺值-3 detail 含 rebuild 提示', p6 ? p6.detail : '');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
  const tmp2 = makeTree({ present: true, values: [TAG, OTHER] });
  try {
    const rec = run(tmp2);
    const p6 = rec.find((r) => r.label.includes(P6_LABEL));
    ok(!!p6 && p6.cond === false, '多值-1 产物内出现两个 build 值 ⇒ P6 判红', p6 ? p6.detail : '(未播报)');
    ok(!!p6 && p6.detail.includes(HINT), '多值-2 detail 含 rebuild 提示', p6 ? p6.detail : '');
  } finally {
    fs.rmSync(tmp2, { recursive: true, force: true });
  }
}

console.log(`\n[rr_zx_20261218_2_b4] ${pass} passed, ${fail} failed`);
if (fail > 0) process.exit(1);
