/**
 * zx_20261218_4 B3 受控回归 —— M-19① finalize 密钥告警改「新增片段」口径。
 *
 * 病根：`control-finalize.ts` 对 `wa_task_files` 文件全文 `scanForSecrets`（含 high_entropy）——
 *   S2 只改 `rr_zx_20260915.ts` 1393-1399 行，却被报既有夹具行 `:449(high_entropy)`。
 * 改法：`secret-scan.ts` 新增 `scanForSecretsInTaskWrites`：未跟踪/新文件全文扫；已跟踪文件用
 *   `git diff HEAD -U0` + `scanUnifiedDiff`（high_entropy 只认新增片段）；非熵真凭据始终全文扫；非 git 回落全文扫。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { checkBuildPins } from './lib/rr-pins.js';
import { scanForSecrets, scanForSecretsInTaskWrites } from '../apps/worker-ant-desktop/src/main/core/secret-scan.js';

let pass = 0;
let fail = 0;
function ok(cond: boolean, label: string, detail?: string): void {
  if (cond) { pass++; console.log(`  ok ${label}${detail ? ` — ${detail}` : ''}`); }
  else { fail++; console.error(`  FAIL ${label}${detail ? ` — ${detail}` : ''}`); }
}
function eq(actual: unknown, expect: unknown, label: string): void {
  ok(JSON.stringify(actual) === JSON.stringify(expect), label, `${JSON.stringify(actual)} vs ${JSON.stringify(expect)}`);
}

// 运行时拼接，避免本复跑脚本自身触发密钥闸
const TOK1 = ['Abc', '123!@#', 'Xyz', '987$QwEr', 'TyUiOp'].join('');
const TOK2 = ['Zyx', '456#$%', 'Wvu', '321^TsRp', 'QpOnMl'].join('');
const FAKE_KEY_WORD = ['pass', 'word'].join('');
const PWD_LINE = FAKE_KEY_WORD + ': ' + JSON.stringify(['Hunter', '2!'].join(''));

function git(cwd: string, args: string[]): void {
  execFileSync('git', args, { cwd, stdio: 'ignore' });
}

function main(): void {
  console.log('== zx_20261218_4 B3: finalize 密钥告警新增片段口径 ==');
  checkBuildPins(ok);

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wa-rr-b3-'));
  const plainDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wa-rr-b3-plain-'));
  try {
    git(dir, ['init', '-q']);
    git(dir, ['config', 'user.email', 'rr@example.com']);
    git(dir, ['config', 'user.name', 'RR']);
    const tracked = path.join(dir, 'sample.ts');
    fs.writeFileSync(tracked, `export const oldRef = '${TOK1}';\n`, 'utf-8');
    git(dir, ['add', '--', 'sample.ts']);
    git(dir, ['commit', '-q', '-m', 'baseline']);

    // A1: 只改无关键，既有高熵行不应被报
    fs.writeFileSync(tracked, `export const oldRef = '${TOK1}';\n// touched\n`, 'utf-8');
    const a1 = scanForSecretsInTaskWrites(tracked);
    eq(a1, [], 'A1 既有高熵行（未改）不误报');

    // A2: 新增一行高熵 ⇒ 命中新增行且 file=absPath
    fs.writeFileSync(tracked, `export const oldRef = '${TOK1}';\n// touched\nconst extra = '${TOK2}';\n`, 'utf-8');
    const a2 = scanForSecretsInTaskWrites(tracked);
    ok(a2.length >= 1 && a2.some((h) => h.kind === 'high_entropy' && h.line === 3 && h.file === tracked),
      'A2 新增高熵行命中（line=3/file=绝对路径）', JSON.stringify(a2));

    // A3: 未跟踪新文件 ⇒ 全文扫
    const untracked = path.join(dir, 'new.ts');
    fs.writeFileSync(untracked, `const n = '${TOK2}';\n`, 'utf-8');
    const a3 = scanForSecretsInTaskWrites(untracked);
    ok(a3.some((h) => h.kind === 'high_entropy' && h.line === 1), 'A3 未跟踪新文件全文扫仍命中');

    // A4: 非 git 目录 ⇒ 回落全文扫（不静默）
    const plain = path.join(plainDir, 'plain.ts');
    fs.writeFileSync(plain, `const p = '${TOK2}';\n`, 'utf-8');
    const a4 = scanForSecretsInTaskWrites(plain);
    ok(a4.some((h) => h.kind === 'high_entropy'), 'A4 非 git 文件回落全文扫仍命中');

    // A5: 非熵真凭据：既有行未改也始终全文扫（不放宽真凭据规则）
    const cred = path.join(dir, 'cred.ts');
    fs.writeFileSync(cred, `${PWD_LINE}\n// baseline\n`, 'utf-8');
    git(dir, ['add', '--', 'cred.ts']);
    git(dir, ['commit', '-q', '-m', 'cred baseline']);
    fs.writeFileSync(cred, `${PWD_LINE}\n// touched\n`, 'utf-8');
    const a5 = scanForSecretsInTaskWrites(cred);
    ok(a5.some((h) => h.kind === 'password_key'), 'A5 已跟踪文件非熵真凭据仍全文命中');

    // A6: 反侧——本测试串自身不触发扫描器
    eq(scanForSecrets(`const tok = '${TOK1}';`).length, 1, 'A6 高熵标本本身可被扫描器命中（反侧阳性）');
  } finally {
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ }
    try { fs.rmSync(plainDir, { recursive: true, force: true }); } catch { /* ignore */ }
  }

  // A7: 静态接线——finalize 走新函数
  const fin = fs.readFileSync(path.join(__dirname, '../apps/worker-ant-desktop/src/main/core/tools/control-finalize.ts'), 'utf-8');
  ok(fin.includes('scanForSecretsInTaskWrites(p)'), 'A7 finalize 接线到新增片段口径');
  ok(fin.includes('疑似明文凭据'), 'A8 告警文案仍在');
  const src = fs.readFileSync(path.join(__dirname, '../apps/worker-ant-desktop/src/main/core/secret-scan.ts'), 'utf-8');
  ok(src.includes('scanUnifiedDiff(diff.stdout)') && src.includes("'password_arg', 'password_key', 'private_key', 'cloud_key'"),
    'A9 实现：diff 高熵 + 非熵全文两条腿同在');

  console.log(`\n[rr_zx_20261218_4_b3] ${pass} passed, ${fail} failed`);
  process.exit(fail === 0 ? 0 : 1);
}

main();
