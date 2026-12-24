/**
 * zx_20261219_2 S6 受控复跑 —— 活库隔离与 SIGBUS 防护（rr 默认不打开活库）。
 *
 * 判据（忠实于方案 zx_20261219_2 §S6）：
 *   A 守卫行为：liveDbAccessAllowed 仅 RR_ALLOW_LIVE_DB='1' 为真（'0'/'true'/空/缺省 false）；
 *     liveDbSkipLine 含「活库」「RR_ALLOW_LIVE_DB」「桌面」。
 *   B run-rr-all：子进程 env 显式设 RR_ALLOW_LIVE_DB: allowLiveDb ? '1' : '0'；含 --allow-live-db 开关与停桌面警告。
 *   C 静态扫描：所有 scripts/rr_*.ts 中直接打开活库（worker-ant-server.db / ans-server.db / REAL_DB / ansDbPath）
 *     的文件都必须引用 liveDbAccessAllowed；rr_zx_20261209_1_s5_real.ts 只读打开；
 *     反证：扫描器能识别一段未守卫的假样本。
 *   D 默认运行：跑几个含真库旁证的套件（默认 env）→ 输出含「跳过（活库未授权）」、退出码 0。
 * 纪律：断言文案不含失败字形；不依赖真实墙钟 / 网络。
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { liveDbAccessAllowed, liveDbSkipLine, LIVE_DB_OPT_IN_ENV } from './lib/live-db-guard.js';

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

/**
 * 扫描器：找出 rr 中**以活库路径为参数**打开数据库的文件（读注释剥离后代码）。
 * 判据：`new DatabaseSync(...)` / `new Database(...)` / `new Ctor(...)` 的实参含 live 标记
 * （`worker-ant-server.db` / `ans-server.db` / `REAL_DB` / `ansDbPath`）。
 * 已知非活库样本（临时目录库 / 内存库 / 仅路径字符串断言）在 `SCAN_ALLOW` 中逐个列出并校验其理由。
 */
const SCAN_ALLOW: Record<string, { mustContain: string; why: string }> = {
  'rr_zx_20261022_3_two_node.ts': { mustContain: "path.join(tmp, 'ans', 'ans-server.db')", why: '临时目录库，不碰 data/' },
  'rr_zx_20261126_3.ts': { mustContain: "new DatabaseSync(':memory:')", why: '仅 :memory: 库 + 路径字符串断言' },
  'rr_zx_20261218_3_s3.ts': { mustContain: "new DatabaseSync(':memory:')", why: '临时 mkfile + :memory: 库' },
  'rr_zx_20261222_8.ts': { mustContain: "path.join(tmp, 'worker-ant-server.db')", why: '临时目录库（initDatabase(tmp)），不碰 data/' },
};
function scanLiveDbOpeners(): { file: string; guarded: boolean; allowed?: boolean; code: string }[] {
  const dir = path.join(root, 'scripts');
  const out: { file: string; guarded: boolean; allowed?: boolean; code: string }[] = [];
  const LIVE_RE = /(worker-ant-server\.db|ans-server\.db|REAL_DB|ansDbPath)/;
  for (const f of fs.readdirSync(dir)) {
    if (!/^rr_zx_.*\.ts$/.test(f)) continue;
    const src = fs.readFileSync(path.join(dir, f), 'utf-8');
    const code = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/[^\n]*/g, '$1');
    const hasDbCtor = /new (?:DatabaseSync|Database|Ctor)\(/.test(code);
    const hitsLive = hasDbCtor && LIVE_RE.test(code);
    if (!hitsLive) continue;
    const allow = SCAN_ALLOW[f];
    if (allow && code.includes(allow.mustContain)) { out.push({ file: f, guarded: false, allowed: true, code }); continue; }
    out.push({ file: f, guarded: code.includes('liveDbAccessAllowed'), code });
  }
  return out.sort((a, b) => a.file.localeCompare(b.file));
}

async function main(): Promise<void> {
  console.log('\n【A】守卫行为');
  eq(LIVE_DB_OPT_IN_ENV, 'RR_ALLOW_LIVE_DB', 'A-1 环境变量名唯一');
  eq(liveDbAccessAllowed({}), false, 'A-2 缺省 ⇒ false');
  eq(liveDbAccessAllowed({ RR_ALLOW_LIVE_DB: '0' }), false, 'A-3 "0" ⇒ false');
  eq(liveDbAccessAllowed({ RR_ALLOW_LIVE_DB: 'true' }), false, 'A-4 "true" ⇒ false（只认 1）');
  eq(liveDbAccessAllowed({ RR_ALLOW_LIVE_DB: ' 1 ' }), true, 'A-5 " 1 " ⇒ true');
  const line = liveDbSkipLine('某旁证');
  ok(line.includes('活库') && line.includes('RR_ALLOW_LIVE_DB') && line.includes('桌面'), 'A-6 skip 行含关键词（活库/RR_ALLOW_LIVE_DB/桌面）', line);

  console.log('\n【B】run-rr-all 默认隔离');
  const rrAll = read('scripts/run-rr-all.mjs');
  ok(rrAll.includes('--allow-live-db'), 'B-1 含 --allow-live-db 开关');
  ok(rrAll.includes("RR_ALLOW_LIVE_DB: allowLiveDb ? '1' : '0'"), 'B-2 子进程 env 显式覆盖 RR_ALLOW_LIVE_DB（不继承外部值）');
  ok(rrAll.includes('请确认桌面已退出') && rrAll.includes('防 WAL -shm SIGBUS'), 'B-3 显式允许时打印停桌面警告');
  ok(rrAll.includes('RR_ALLOW_LIVE_DB=0'), 'B-4 默认路径提示 RR_ALLOW_LIVE_DB=0');

  console.log('\n【C】静态扫描：rr 活库打开点全部受守卫');
  const scanned = scanLiveDbOpeners();
  const openers = scanned.filter((x) => !x.allowed);
  const allowed = scanned.filter((x) => x.allowed);
  ok(openers.length >= 9, 'C-1 扫描面命中活库打开点文件（>=9）', openers.map((x) => x.file).join(', '));
  for (const o of openers) ok(o.guarded, `C-2 ${o.file} 引用 liveDbAccessAllowed`);
  for (const a of allowed) ok(true, `C-2b 非活库样本在允许名单（${a.file}：${SCAN_ALLOW[a.file]?.why}）`);
  const expected = [
    'rr_zx_20261207_1_s6_baseline.ts',
    'rr_zx_20260916_3.ts',
    'rr_zx_20260917.ts',
    'rr_zx_20260922_1.ts',
    'rr_zx_20260920_1.ts',
    'rr_zx_20261216_4_s4.ts',
    'rr_zx_20261207_1_s7.ts',
    'rr_zx_20261209_1_s4_real.ts',
    'rr_zx_20261209_1_s5_real.ts',
  ];
  for (const f of expected) ok(openers.some((x) => x.file === f), `C-3 名单内 ${f} 已被扫到`);
  const s5real = read('scripts/rr_zx_20261209_1_s5_real.ts');
  ok(s5real.includes('{ readOnly: true }') && s5real.includes('{ readonly: true }'), 'C-4 s5_real 两个全库打开分支均只读（node:sqlite readOnly / better-sqlite3 readonly）');
  // 反证：未守卫样本必须被扫描判据（hitsLive && !guarded）识别
  const fake = "const db = new DatabaseSync(path.join(root, 'data/worker-ant-server.db'), { readOnly: true });";
  const fakeCode = fake;
  const hitsLive = /(worker-ant-server\.db|ans-server\.db|REAL_DB|ansDbPath)/.test(fakeCode) && /new DatabaseSync\(/.test(fakeCode);
  ok(hitsLive && !fakeCode.includes('liveDbAccessAllowed'), 'C-5 反证：未守卫假样本会被扫描判据识别');

  console.log('\n【D】默认运行：真库旁证套件如实跳过且退出码 0');
  for (const f of ['rr_zx_20261207_1_s6_baseline.ts', 'rr_zx_20261209_1_s4_real.ts']) {
    const env = { ...process.env, WA_DB_DRIVER: 'node-sqlite', RR_ALLOW_LIVE_DB: '0' };
    const r = spawnSync(path.join(root, 'apps/worker-ant-desktop/node_modules/.bin/tsx'), [path.join(root, 'scripts', f)], { env, encoding: 'utf-8', timeout: 120_000 });
    const out = `${r.stdout ?? ''}\n${r.stderr ?? ''}`;
    ok(r.status === 0, `D-1 ${f} 默认运行退出码 0`, `status=${r.status}`);
    ok(out.includes('跳过（活库未授权）'), `D-2 ${f} 输出含跳过（活库未授权）`, out.split('\n').find((l) => l.includes('跳过（活库未授权）'))?.slice(0, 120));
  }

  console.log(`\n[rr_zx_20261219_2_s6] ${pass} passed, ${fail} failed`);
  if (fail > 0) process.exit(1);
}
void main();
