#!/usr/bin/env node
/**
 * 全量受控回归的并行编排（zx_20260915）。
 *
 * 为什么需要它：单脚本耗时的大头**不是断言**，而是 tsx 退出时的固定空转。
 * tsx 的 CLI 是"父进程 spawn 子进程"的守护结构（`tsx/dist/cli.mjs` 里有 `spawn`），
 * 凡模块图触及 `agent-executor.ts` 的脚本——不论 12 条断言还是 216 条——收摊一律 ~13s。
 * 实测 `rr_zx_20260911_3`：real 13.47s，而 user+sys 仅 3.37s（约 75% 纯等待）。
 * 对照：给一个 0.15s 的只读脚本加**一行** `await import(agent-executor.ts)` ⇒ 0.15s → 13.4s，
 * 且打点显示时间全花在 `process.exit(0)` **之后**（boot→imported 仅 62ms，之后才走完 13.3s）。
 *
 * 于是串行 56 个 = 221s，其中 ~193s（87%）压在这 12 个重脚本的空转上。
 * **并行是唯一不丢覆盖的提速手段**（删/合并脚本不解决问题：删一个 13s 的、留另一个 13s 的，
 * 只省 13s；且全仓 56 个脚本互相钉死——`rr_zx_20260912`/`_13`/`_14` 各有"接线在册"断言
 * 点名要求前序脚本存在且各自调用 `checkBuildPins`，还有反证 `rr_zx_19990101.ts`）。
 * 实测：-P 4 → 68s，-P 8 → 39s，-P 12 → 32s（串行 221s）。
 *
 * 判据：**脚本自身退出码**。已核对全仓 56 个脚本的三种写法，均为 `fail > 0` 时退出非零
 * （`fail === 0 ? 0 : 1` 19 个 / `fail > 0 ? 1 : 0` 13 个 / `if (fail > 0) process.exit(1)` 24 个）。
 * 另附**输出兜底**（数 `✗` 与汇总账里的 fail 数），防"退出码与账不符"——
 * 只有退出码与账都判为通过才算通过。
 *
 * 用法：
 *   node scripts/run-rr-all.mjs                # 全量（默认并发：min(12, 核数-2)，14 核机 ⇒ 12）
 *                                              #   并按 `data/rr-timings.json` 里的上轮耗时做**错峰**调度
 *   node scripts/run-rr-all.mjs --jobs 14      # 赶时间再提并发（代价：整机变卡）
 *   node scripts/run-rr-all.mjs --jobs 12      # 换并发
 *   node scripts/run-rr-all.mjs 2026091        # 只跑名字含该子串的（可给多个）
 *   node scripts/run-rr-all.mjs --keep         # 保留日志目录并在结束时报出路径
 *   node scripts/run-rr-all.mjs --fail-fast    # 首次失败后不再调度新脚本（在跑者跑完）
 *   node scripts/run-rr-all.mjs --allow-live-db # 允许真库旁证段打开活库（须先停桌面；缺省 RR_ALLOW_LIVE_DB=0）
 *
 * 输出：每个脚本一份完整日志落在系统临时目录；失败脚本就地打印
 *   `✗` 断言行（最多 20 行）→ 汇总账上下文 → 尾部 30 行（补充）。
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { abiPreflight } from './lib/rr-abi.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(HERE, '..');

// ── 参数 ──────────────────────────────────────────────────────────────
// 逐 token 走，`--jobs` 的取值必须就地吃掉——否则那个数字会漏进过滤词，
// 变成"过滤词含 2 ⇒ 几乎全跑"（实测踩到：`--jobs 2` 跑了 56 个而不是子集）。
const filters = [];
let keep = false;
let failFast = false;
let skipEnv = false;
/** zx_20261214_1 B12（M18）：区分“用户显式 --skip-env”与“检测到 ABI 漂移自动跳过”。 */
let explicitSkipEnv = false;
/**
 * zx_20261128_1 §34：默认并发**保守**（用户 2026-11-28 明确：并发太高会把整机拖卡）。
 *
 * 实测（14 逻辑核 = 10P+4E，253 套件，node:sqlite 驱动）：
 *   jobs 8 → ~500s · 10 → 473s · 14 → 351s · 20 → 288s · 24 → 285s · **28 → 403s（重脚本被拖到 259s）**
 * 并发越大整轮越快，但**整机响应性越差**（20 并发时风扇与卡顿肉眼可见；28 时互相拖慢反而更慢）。
 * 故默认经用户 2026-11-28 拍板取 k = min(12, 核数-2) 下限 4（14 核机 ⇒ 12）：比 8 快一档又不至于把整机拖卡。
 */
const AUTO_JOBS = Math.max(4, Math.min(12, os.cpus().length - 2));
let jobs = AUTO_JOBS;
// zx_20261210_1 S6：**真实模型夹具默认不跑**（它们真调 ANS + 真模型，慢且会被上游配额/端点拖住）。
//   需要证据时显式 `--include-real`（或 RR_INCLUDE_REAL=1）。
let includeReal = process.env.RR_INCLUDE_REAL === '1';
/** zx_20261219_2 S6：默认**禁止**子进程打开活库（防 WAL -shm SIGBUS）；显式 --allow-live-db 且先停桌面才放行。 */
let allowLiveDb = false;
{
  const argv = process.argv.slice(2);
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--keep') keep = true;
    else if (a === '--fail-fast') failFast = true;
    else if (a === '--skip-env') { skipEnv = true; explicitSkipEnv = true; }
    else if (a === '--include-real') includeReal = true;
    else if (a === '--allow-live-db') allowLiveDb = true;
    else if (a === '--jobs') {
      const n = Number(argv[++i]);
      if (!Number.isInteger(n) || n < 1) {
        console.error('--jobs 需为正整数');
        process.exit(2);
      }
      jobs = n;
    } else if (a.startsWith('--')) {
      console.error(`未知参数：${a}`);
      process.exit(2);
    } else filters.push(a);
  }
}

// ── 定位 tsx（不依赖 PATH：pnpm workspace 里它在 app 的 node_modules）──
function resolveTsx() {
  if (process.env.RR_TSX) return process.env.RR_TSX;
  const cands = [
    path.join(ROOT, 'apps/worker-ant-desktop/node_modules/.bin/tsx'),
    path.join(ROOT, 'node_modules/.bin/tsx'),
  ];
  for (const c of cands) if (fs.existsSync(c)) return c;
  console.error('未找到 tsx，请先 `pnpm install`（或用 RR_TSX=<路径> 指定）');
  process.exit(2);
}
const TSX = resolveTsx();

// ── 发现脚本 ──────────────────────────────────────────────────────────
const discovered = fs
  .readdirSync(HERE)
  .filter((f) => f.startsWith('rr_zx_') && f.endsWith('.ts'))
  .sort();
// zx_20261210_1 S6：`*_real.ts` 是真 ANS + 真模型证据夹具——**默认不跑**（见参数说明）。
const REAL_SUITE_RE = /_real\.ts$/;
const realSuites = discovered.filter((f) => REAL_SUITE_RE.test(f));
const all = includeReal ? discovered : discovered.filter((f) => !REAL_SUITE_RE.test(f));
const scripts = filters.length ? all.filter((f) => filters.some((s) => f.includes(s))) : all;
if (scripts.length === 0) {
  console.error(`无可跑脚本（扫描面 ${all.length} 个，过滤词 ${JSON.stringify(filters)}）`);
  process.exit(2);
}

/**
 * zx_20261130_4 S6：**环境依赖套件**表——这些脚本要起真 ANS / 真两机，ABI 或 ANS 不在线时
 * 失败与代码无关。只有显式 `--skip-env` 才跳过；默认逐字回旧行为（不静默掩盖真失败）。
 */
const ENV_DEPENDENT_SUITES = new Set([
  'rr_zx_20261022_3_two_node',
  'rr_zx_20261024_4',
  'rr_zx_20261005_ans',
  // zx_20261210_1 S6：真实模型链路证据夹具（真 ANS 选型 + 真模型流式）——模型不可用/无响应时
  //   与代码无关；`--skip-env` 必须能跳过它们，否则一次挂起会拖死整轮（2026-12-10 实测 29 分钟）。
  'rr_zx_20261209_1_s4_real',
  'rr_zx_20261209_1_s5_real',
]);
const isEnvDependent = (name) => ENV_DEPENDENT_SUITES.has(String(name).replace(/\.ts$/, ''));

// ── 按上轮耗时**错峰**调度（不是 LPT）──────────────────────────────────
// 固定并发下"谁先谁后"确实影响收尾，但**重任务全排最前反而更糟**——实测（zx_20261128_1 §34）：
//   按耗时降序（LPT）跑 253 套件 ⇒ 20 个最重的同时开跑，互相抢 ANS 端口/临时库/磁盘，
//   单脚本从 90s 涨到 278~324s，5 个套件 17 条断言假红，整轮 280s → 476s。
// 故采用**交错分波**：先按耗时降序，再按 `i, i+并发, i+2*并发…` 逐波取出，
//   使最重的几个落在不同波次（彼此至少相隔 `并发` 个位置），既压尾又不撞车。
// 缓存落在 `data/`（gitignored）；缺项按中位估计，跑完回写。
const TIMINGS_PATH = path.join(ROOT, 'data', 'rr-timings.json');
let timings = {};
try { timings = JSON.parse(fs.readFileSync(TIMINGS_PATH, 'utf-8')) ?? {}; } catch { /* 首跑无缓存 */ }
const knownSecs = Object.values(timings).filter((v) => typeof v === 'number' && v > 0).sort((a, b) => a - b);
const median = knownSecs.length ? knownSecs[Math.floor(knownSecs.length / 2)] : 15;
const estOf = (f) => (typeof timings[f] === 'number' ? timings[f] : median);
if (knownSecs.length > 0) {
  const byDesc = [...scripts].sort((a, b) => estOf(b) - estOf(a));
  const waves = [];
  for (let i = 0; i < byDesc.length; i += jobs) waves.push(byDesc.slice(i, i + jobs));
  // 第 0 波取各列的第一名 ⇒ 最重的那几个必然分散在不同波次
  scripts.length = 0;
  for (let c = 0; c < jobs; c += 1) for (const w of waves) if (w[c]) scripts.push(w[c]);
}

// ── 汇总行解析（全仓有 6+ 种形态，逐一轮值与串行结果对齐过）────────────
const TALLY_RES = [
  /(\d+)\s*通过\s*[/,，]\s*(\d+)\s*失败/g, // 结果: 14 通过, 0 失败 / 216 通过 / 0 失败
  /通过\s*(\d+)\s*\/\s*失败\s*(\d+)/g, // ===== 复跑结果：通过 26 / 失败 0 =====
  /(\d+)\s*PASS\s*\/\s*(\d+)\s*FAIL/gi, // 结果：348 PASS / 0 FAIL
  /pass\s*=\s*(\d+)\s+FAIL\s*=\s*(\d+)/gi, // 结果: pass=100 fail=0
  /PASS\s*=\s*(\d+)\s+FAIL\s*=\s*(\d+)/gi, // PASS=12 FAIL=0
  // zx_20261107_1 起新套件的统一收尾行：`[rr_zx_…] 18 passed, 0 failed`
  /(\d+)\s+passed,\s*(\d+)\s+failed/gi,
];
/** 取日志中**最靠后**出现的那个汇总（前面的可能是夹具复述）。 */
function parseTally(text) {
  let best = null;
  for (const re of TALLY_RES) {
    for (const m of text.matchAll(re)) {
      const at = m.index ?? 0;
      if (!best || at >= best.at) best = { at, pass: Number(m[1]), fail: Number(m[2]) };
    }
  }
  return best ? { pass: best.pass, fail: best.fail } : null;
}
/**
 * 兜底：数 `✗`。**只认这个记号**——它是 ok() 在失败分支唯一打印的字符。
 * 刻意不拿 `失败 <数字>` 做判据：断言标签里就有"连续失败 3 次"这类**叙述**，
 * 那样会把全绿的脚本判红（实测 rr_zx_20260911_2 / _20260912 两个假红，已改）。
 * 已核对全仓 56 份日志：✗ 计数与汇总账逐份一致，且无脚本把 ✗ 写进标签。
 *
 * ⚠ **脚本作者须知**：断言**详情串**里也不许出现 `✗`（不限于标签）。
 * rr_zx_20260921 曾把逐档核对的详情写成 `conversation:21✗`（本意是"本档不适用"），
 * 该断言**通过**却仍被这里计成一次失败记号 ⇒ 全量里假红。改用 `＋`/`－` 一类的符号表示"适用/不适用"。
 */
function countFailMarks(text) {
  return (text.match(/✗/g) || []).length;
}

/**
 * 失败时第一眼该看的东西：`✗` 断言行（最多 20）+ 汇总账上下文。
 * 尾部 30 行仍保留作补充——有些脚本的失败原因写在收摊栈里，不在断言行上。
 */
function failureExcerpt(text) {
  const lines = text.split('\n');
  const markLines = lines.filter((l) => l.includes('✗'));
  const tallyCtx = lines
    .filter((l) =>
      TALLY_RES.some((re) => {
        re.lastIndex = 0; // 这些正则是 /g，test 会推进 lastIndex
        return re.test(l);
      }),
    )
    .slice(-3);
  return { lines, markLines, tallyCtx };
}

// ── 编排 ──────────────────────────────────────────────────────────────
const stamp = new Date().toISOString().replace(/[:.]/g, '-');
const logDir = fs.mkdtempSync(path.join(os.tmpdir(), `rr-all-${stamp}-`));
const t0 = Date.now();

function runOne(name) {
  if (skipEnv && isEnvDependent(name)) {
    return Promise.resolve({
      base: name.replace(/\.ts$/, ''), ms: 0, code: 0, tally: { pass: 0, fail: 0 }, marks: 0,
      failed: false, mismatch: false, logPath: '', skippedEnv: true,
    });
  }
  return new Promise((resolve) => {
    const base = name.replace(/\.ts$/, '');
    const logPath = path.join(logDir, `${base}.log`);
    const out = fs.createWriteStream(logPath);
    const started = Date.now();
    // zx_20261210_1 S6：**每脚本硬超时**——真实模型/外部依赖挂起时不能拖死整轮。
    //   默认 300s（重脚本实测 ≤95s；真实夹具自带上限 180s）；到点 SIGKILL，并如实记失败（不冒充通过）。
    const SCRIPT_TIMEOUT_MS = Math.max(30_000, Number(process.env.RR_SCRIPT_TIMEOUT_MS) || 300_000);
    let timedOut = false;
    const child = spawn(TSX, [path.join('scripts', name)], {
      cwd: ROOT,
      stdio: ['ignore', 'pipe', 'pipe'],
      // zx_20261110_2 B8: 回归日志与桌面生产日志分文件（`rr.<date>.log` vs `worker-ant.<date>.log`）。
      //   同一个 `data/logs/` 目录下各写各的——上一轮回归把当天生产日志灌满，排查线上问题时谁也读不了。
      // zx_20261128_1 §33: 受控回归一律走 Node 内建 `node:sqlite` 开库（`database.ts` 认这个变量），
      //   这样本机是否开着 dev 桌面（会把共享 better-sqlite3 切成 Electron ABI）**不再影响回归**。
      // zx_20261214_3 B5（M15）：同步日志模式——rr 不建 pino.transport worker（无 exit flush 钩子），
      //   避免满载并发下 `_flushSync took too long (10s)` 把 0 失败的进程退出码翻成 1。
      env: { ...process.env, WA_LOG_FILE_PREFIX: 'rr', WA_DB_DRIVER: 'node-sqlite', WA_LOG_SYNC_ONLY: '1', RR_ALLOW_LIVE_DB: allowLiveDb ? '1' : '0' },
    });
    const timeoutTimer = setTimeout(() => {
      timedOut = true;
      out.write(`\n[timeout] 脚本超过 ${Math.round(SCRIPT_TIMEOUT_MS / 1000)}s 未退出，已强制终止（未跑完 ≠ 通过）。\n`);
      try { child.kill('SIGKILL'); } catch { /* 进程可能已退出 */ }
    }, SCRIPT_TIMEOUT_MS);
    child.stdout.pipe(out);
    child.stderr.pipe(out);
    child.on('error', (e) => out.end(`spawn 失败: ${e.message}\n`));
    child.on('close', (code) => {
      clearTimeout(timeoutTimer);
      out.end(() => {
        const ms = Date.now() - started;
        const text = fs.readFileSync(logPath, 'utf-8');
        const tally = parseTally(text);
        const marks = countFailMarks(text);
        const refusedByExit = code !== 0;
        const refusedByText = marks > 0 || (tally?.fail ?? 0) > 0;
        resolve({
          base,
          ms,
          code,
          tally,
          marks,
          failed: timedOut || refusedByExit || refusedByText,
          // 退出码与输出账不一致时点名，便于发现"退出码骗人"的新写法
          mismatch: !timedOut && refusedByExit !== refusedByText,
          logPath,
        });
      });
    });
  });
}

console.log(`rr 全量：${scripts.length}/${all.length} 个脚本，并发 ${jobs}${skipEnv ? '，--skip-env' : ''}${includeReal ? '，含真实模型夹具' : ''}，tsx=${path.relative(ROOT, TSX)}`);
if (allowLiveDb) {
  console.warn('⚠ --allow-live-db：允许脚本打开活库旁证——请确认桌面已退出（防 WAL -shm SIGBUS）；默认不打开活库（RR_ALLOW_LIVE_DB=0）。');
} else {
  console.log('  活库旁证已默认跳过（RR_ALLOW_LIVE_DB=0；需 --allow-live-db 且先停桌面）。');
}
if (realSuites.length > 0 && !includeReal) {
  console.log(`· 真实模型夹具 ${realSuites.length} 个默认不跑：${realSuites.join('、')}（需要证据时加 --include-real）`);
}
{
  // zx_20261130_5 S5：只读 ABI 预检——不匹配只提示，不自动重编、不改任何文件。
  const abi = abiPreflight(ROOT);
  if (abi.mismatch === true) {
    console.warn(`⚠ better-sqlite3 ABI=${abi.abi} ≠ 当前 node ABI=${abi.current}（${path.relative(ROOT, abi.file)}）——环境依赖套件（*_two_node / ANS 托管）可能失败。`);
    console.warn('  标准命令失败先查 ABI，勿反复重跑：要么用 --skip-env 并逐条记录跳过原因，要么退出桌面后 rebuild-ans-native 再跑真全量。');
    if (!explicitSkipEnv) {
      // zx_20261214_1 B12（M18）：桌面运行中 ABI 必漂移——自动跳过 env 套件，不让环境噪声污染 0 失败判据。
      skipEnv = true;
      console.warn('  ⇒ 已自动按 --skip-env 处理（3 个环境套件单列跳过，不计入“通过”）。');
    }
  } else if (abi.mismatch === null) {
    console.warn('⚠ 未读得 better-sqlite3 ABI（文件不存在/无 NODE_MODULE_VERSION 标记）——不假装匹配。');
  }
}
console.log(`日志目录：${logDir}\n`);

const results = [];
let cursor = 0;
// zx_20261207_2 S6（B6）：被 SIGINT/SIGTERM 终止时写**显式半截汇总**——不把“没跑完”留成半截日志
//   （S5 的 rr 只跑 5 套被杀，S5 只能拿半截日志当结果）。未跑完一律退出码 1，不冒充通过。
function partialSummary(signal) {
  const done = results.length;
  const failedN = results.filter((r) => r.failed || r.mismatch).length;
  console.log(`\n[未跑完·${signal}] 已完成 ${done}/${scripts.length} 套；失败 ${failedN} 套（未跑完 ≠ 通过）。日志目录：${logDir}`);
  process.exit(1);
}
process.on('SIGINT', () => partialSummary('SIGINT'));
process.on('SIGTERM', () => partialSummary('SIGTERM'));
const tty = process.stdout.isTTY === true;
await Promise.all(
  Array.from({ length: Math.min(jobs, scripts.length) }, async () => {
    while (cursor < scripts.length) {
      // --fail-fast：一有失败就不再调度新脚本；已在跑的由各自 worker 收尾记账。
      if (failFast && results.some((r) => r.failed)) break;
      const name = scripts[cursor++];
      const r = await runOne(name);
      results.push(r);
      if (r.skippedEnv) { console.log(`  ↷ ${r.base.padEnd(22)} skipped(env)`); continue; }
      const secs = (r.ms / 1000).toFixed(1).padStart(5);
      const account = r.tally ? `${r.tally.pass}/${r.tally.fail}` : `?/${r.marks || '?'}`;
      if (r.failed) console.log(`  ✗ ${r.base.padEnd(22)} ${secs}s  ${account}`);
      else if (!tty) console.log(`  ✓ ${r.base.padEnd(22)} ${secs}s  ${account}`);
      else process.stdout.write(`  ✓ ${r.base.padEnd(22)} ${secs}s  ${account}\n`);
    }
  }),
);

// ── 汇总 ──────────────────────────────────────────────────────────────
results.sort((a, b) => b.ms - a.ms);
const failed = results.filter((r) => r.failed);
const totalPass = results.reduce((s, r) => s + (r.tally?.pass ?? 0), 0);
const totalFail = results.reduce((s, r) => s + (r.tally?.fail ?? 0), 0);
const noTally = results.filter((r) => !r.tally);
const skippedEnvList = results.filter((r) => r.skippedEnv);

console.log('\n' + '='.repeat(72));
console.log(
  `总耗时 ${((Date.now() - t0) / 1000).toFixed(1)}s   脚本 ${results.length}   断言 ${totalPass} 通过 / ${totalFail} 失败`,
);
if (skippedEnvList.length) {
  console.log(`跳过(env) ${skippedEnvList.length} 个（--skip-env）：${skippedEnvList.map((r) => r.base).join('、')}`);
}
console.log('最慢 5 个：');
for (const r of results.slice(0, 5)) console.log(`  ${(r.ms / 1000).toFixed(1).padStart(5)}s  ${r.base}`);

// 回写耗时缓存（供下一轮 LPT 排序）。只写**跑成功**的，失败脚本的耗时不可比。
{
  const next = { ...timings };
  for (const r of results) if (!r.failed) next[`${r.base}.ts`] = Math.round(r.ms / 10) / 100;
  try { fs.mkdirSync(path.dirname(TIMINGS_PATH), { recursive: true }); fs.writeFileSync(TIMINGS_PATH, JSON.stringify(next)); } catch { /* 缓存写失败不影响回归结论 */ }
}

if (noTally.length) {
  console.log(
    `\n⚠ 未解析出汇总行的脚本（退出码 ${noTally.every((r) => r.code === 0) ? '全为 0' : '有非零'}，请人工过目）：`,
  );
  for (const r of noTally) console.log(`  ${r.base}  exit=${r.code}  ${r.logPath}`);
}

const skipped = scripts.length - results.length;
if (skipped > 0) {
  console.log(`\n⚠ --fail-fast 提前终止：已跑 ${results.length} 个，未调度 ${skipped} 个。`);
}

if (failed.length) {
  console.log(`\n✗ ${failed.length} 个脚本未通过：`);
  for (const r of failed) {
    console.log(
      `\n──── ${r.base}  exit=${r.code}  账=${r.tally ? `${r.tally.pass}/${r.tally.fail}` : '未解析'}  失败记号=${r.marks}  ${r.logPath}`,
    );
    const { lines, markLines, tallyCtx } = failureExcerpt(fs.readFileSync(r.logPath, 'utf-8'));
    if (markLines.length) {
      const shown = markLines.slice(0, 20);
      console.log(`    ── 失败断言（${markLines.length} 行，显示前 ${shown.length}）──`);
      for (const l of shown) console.log(`    ${l}`);
    } else {
      console.log('    ── 无 ✗ 记号（失败来自退出码或汇总账）──');
    }
    if (tallyCtx.length) {
      console.log('    ── 汇总账上下文 ──');
      for (const l of tallyCtx) console.log(`    ${l}`);
    }
    console.log('    ── 日志尾部 30 行（补充）──');
    for (const l of lines.slice(-30)) console.log(`    ${l}`);
  }
  console.log(
    `\n══════ 结果：${results.length - failed.length - skippedEnvList.length} 通过 / ${failed.length} 失败${skippedEnvList.length ? ` · 跳过(env) ${skippedEnvList.length}` : ''} ══════` +
      (keep ? `\n日志目录：${logDir}` : ''),
  );
  process.exit(1);
}

const mismatched = results.filter((r) => r.mismatch);
if (mismatched.length) {
  console.log(`\n⚠ 退出码与输出账不一致（${mismatched.length} 个）——判据需复核：`);
  for (const r of mismatched) console.log(`  ${r.base}  exit=${r.code}  失败记号=${r.marks}`);
}

console.log(`\n══════ 结果：${results.length - skippedEnvList.length} 通过 / 0 失败${skippedEnvList.length ? ` · 跳过(env) ${skippedEnvList.length}` : ''} ══════` + (keep ? `\n日志目录：${logDir}` : ''));
process.exit(0);
