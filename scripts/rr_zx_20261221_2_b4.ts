/**
 * rr_zx_20261221_2_b4 —— 修复轮 B4「内容充分性禁止词扫描：先剥离字符串字面量」（M-19）的受控回归。
 *
 * 背景：`output-validator.ts` 的禁止内容正则 `/(?:TODO|FIXME)(?![^\n]*(?:✅|✓|已完成))/` 扫整份文件；
 * `scripts/rr_zx_20260911_1.ts` 里关于该规则的**测试断言字符串字面量**被误判为未完成内容 → S2 收口封顶 45。
 * 本套件钉：
 *   A  `maskStringLiterals`（真实现）：字符串内 TODO 被遮蔽；代码/注释正文 TODO 保留；换行保持；
 *   B  `validateOutput`（code 形态快检）：含字符串字面量 TODO 的真实临时文件 ⇒ 不命中禁止内容；
 *      含真实代码/注释 TODO ⇒ 仍命中禁止内容（不弱化）；含 `TODO + ✅` 同行 ⇒ 不命中（旧负向前瞻保持）；
 *   C  静态接线：`output-validator.ts` 的禁止词匹配前调用 `maskStringLiterals`（两处：code/ui 档共用一份检查循环）。
 *
 * 不打开真库、不碰生产文件；临时文件写 os.tmpdir 并清理。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { maskStringLiterals, validateOutput } from '../apps/worker-ant-desktop/src/main/core/output-validator.js';

let pass = 0;
let fail = 0;
function ok(cond: boolean, label: string, detail?: string): void {
  if (cond) { pass++; console.log(`  ok ${label}${detail ? ` — ${detail}` : ''}`); }
  else { fail++; console.error(`  FAIL ${label}${detail ? ` — ${detail}` : ''}`); }
}
const ROOT = path.join(__dirname, '..');
const rd = (rel: string): string => fs.readFileSync(path.join(ROOT, rel), 'utf-8');

function groupA(): void {
  console.log('\n【A】maskStringLiterals');
  const src = `const a = "TODO: 不会命中";\nconst b = 'FIXME';\nconst c = \`x TODO y\nz\`;\n// TODO: 注释里的真待办\nconst d = "ok✅";\n`;
  const masked = maskStringLiterals(src);
  ok(!masked.includes('TODO: 不会命中'), 'A-1 双引号字符串内 TODO 被遮蔽');
  ok(!masked.includes('FIXME'), 'A-2 单引号字符串内 FIXME 被遮蔽');
  ok(!masked.includes('x TODO y'), 'A-3 模板字符串内 TODO 被遮蔽');
  ok(masked.includes('// TODO: 注释里的真待办'), 'A-4 注释正文里的 TODO 原样保留（不弱化）');
  ok(masked.split('\n').length === src.split('\n').length, 'A-5 行数/换行保持');
  ok(masked.length === src.length, 'A-6 等长替换（便于对齐报错）');
  ok(maskStringLiterals('const x = "a\\"TODO"; const y = "b";').includes('const y ='), 'A-7 转义引号不截断后续（后续代码仍可见）');
}

async function groupB(): Promise<void> {
  console.log('\n【B】validateOutput(code) 禁止内容真文件标本');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rr-b4-'));
  const write = (name: string, body: string): string => { const p = path.join(dir, name); fs.writeFileSync(p, body, 'utf-8'); return p; };
  try {
    // 正：字符串字面量里的 TODO（复刻 rr_zx_20260911_1 的断言文本形态）
    const good = write('ok.ts', `export const ruleText = '★禁止项改为真 Unicode：/(?:TODO|FIXME)(?![^\\\\n]*(?:✅|✓|已完成))/';\nexport const n = 1;\n`);
    const r1 = await validateOutput(null as never, good, 'code');
    ok(r1.quickCheck.passed && !r1.quickCheck.issues.some((i) => i.includes('禁止内容')), 'B-1 字符串字面量 TODO 不再命中禁止内容', JSON.stringify(r1.quickCheck.issues));

    // 反：代码/注释正文真实 TODO 仍命中
    const bad = write('bad.ts', `export const a = 1;\nexport const b = 2;\nexport const c = 3;\nexport const d = 4;\n// TODO: 未完成\n`);
    const r2 = await validateOutput(null as never, bad, 'code');
    ok(!r2.quickCheck.passed && r2.quickCheck.issues.some((i) => i.includes('禁止内容：TODO未完成')), 'B-2 注释正文 TODO 仍判禁止内容', JSON.stringify(r2.quickCheck.issues));

    // 边界：TODO 同行有 ✅ 不命中（旧负向前瞻语义保持）
    const done = write('done.ts', `export const a = 1;\nexport const b = 2;\nexport const c = 3;\nexport const d = 4; // TODO: 下轮修 ✅ 已完成\n`);
    const r3 = await validateOutput(null as never, done, 'code');
    ok(r3.quickCheck.passed && !r3.quickCheck.issues.some((i) => i.includes('禁止内容')), 'B-3 TODO 同行 ✅ 仍不命中（旧语义保持）', JSON.stringify(r3.quickCheck.issues));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

function groupC(): void {
  console.log('\n【C】静态接线');
  const src = rd('apps/worker-ant-desktop/src/main/core/output-validator.ts');
  ok(/export function maskStringLiterals\s*\(/.test(src), 'C-1 导出 maskStringLiterals');
  ok(/maskStringLiterals\(content\)/.test(src) && /forbid\.pattern\.test\([^)]*masked/.test(src), 'C-2 禁止词匹配使用遮蔽后的 content');
  ok(/const masked\s*=\s*maskStringLiterals\(content\)/.test(src), 'C-3 遮蔽在 forbiddenPatterns 循环前计算（一处共用）');
}

async function main(): Promise<void> {
  console.log('\n########## zx_20261221_2 B4 · 内容充分性禁止词扫描剥离字符串字面量 ##########');
  groupA();
  await groupB();
  groupC();
}

main().then(() => {
  console.log(`\n${fail === 0 ? 'PASS' : 'FAIL'} rr_zx_20261221_2_b4: ${pass} 通过 / ${fail} 失败\n`);
  process.exit(fail === 0 ? 0 : 1);
}).catch((e) => { console.error('rr_zx_20261221_2_b4 异常：', e); process.exit(1); });
