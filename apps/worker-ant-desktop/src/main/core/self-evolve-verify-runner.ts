/**
 * zx_20261128_2 B3c（RSI-3 回归门接线）：在桌面主进程里**真跑** `scripts/rr_*.ts`。
 *
 * 为什么此前没接：桌面持 Electron ABI 的 better-sqlite3，子进程用系统 Node 会撞 ABI。
 * zx_20261128_1 §33 已把回归与 ABI 解耦（`WA_DB_DRIVER=node-sqlite` + 惰性开库），
 * 故现在可以安全地：**系统 node + tsx 的 JS 入口**跑脚本，并显式设 `WA_DB_DRIVER=node-sqlite`。
 *
 * 三条纪律：
 *   ① 绝不用 Electron 的 `process.execPath` 跑子进程（那是 Electron 二进制，不是 node）；
 *   ② repo root / tsx 入口找不到 ⇒ `skipped`（视为通过），**不制造假失败**；
 *   ③ 有界：每条命令 `timeoutMs`（缺省 120s），失败返回最后一段输出供 `apply_result` 记账。
 */
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { findRepoRoot, resolveTsxCli } from './ans-supervisor.js';
import type { VerifyRunResult } from './self-evolve.js';

export interface VerifyRunnerOpts {
  /** 显式仓库根（测试注入）；缺省从 cwd 上溯找 `pnpm-workspace.yaml`。 */
  repoRoot?: string | null;
  /** 单条命令超时（毫秒）。 */
  timeoutMs?: number;
  /** 系统 node 可执行文件（缺省 `WA_NODE_BIN` 或 `node`）。 */
  nodeBin?: string;
}

function runOne(nodeBin: string, args: string[], cwd: string, timeoutMs: number): Promise<{ ok: boolean; tail: string }> {
  return new Promise((resolve) => {
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      // 与 `run-rr-all.mjs` 同口径：回归用 node:sqlite，不依赖磁盘上的原生模块 ABI。
      WA_DB_DRIVER: 'node-sqlite',
      // 回归期绝不代起 ANS（方案既有纪律）。
      WA_ANS_AUTOSTART: '0',
      NODE_NO_WARNINGS: '1',
    };
    const child = spawn(nodeBin, args, { cwd, env, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    const take = (buf: Buffer): void => {
      out += buf.toString();
      if (out.length > 8000) out = out.slice(-8000);
    };
    child.stdout?.on('data', take);
    child.stderr?.on('data', take);
    let settled = false;
    const done = (ok: boolean, tail: string): void => {
      if (settled) return;
      settled = true;
      resolve({ ok, tail });
    };
    const timer = setTimeout(() => {
      try { child.kill('SIGKILL'); } catch { /* ignore */ }
      done(false, `超时（${timeoutMs}ms）\n${out.slice(-1200)}`);
    }, timeoutMs);
    child.on('error', (err) => { clearTimeout(timer); done(false, `启动失败：${err.message}`); });
    child.on('close', (code) => {
      clearTimeout(timer);
      done(code === 0, out.slice(-1200));
    });
  });
}

/**
 * 跑一组 `scripts/rr_*.ts`。全部通过 ⇒ `ok:true`；任一条非零 ⇒ 返回该脚本名与输出尾。
 * repo root / tsx 缺失 ⇒ `ok:true, skipped`（不把环境缺失记成提案失败）。
 */
export async function runVerifyCmds(cmds: readonly string[], opts: VerifyRunnerOpts = {}): Promise<VerifyRunResult> {
  const repoRoot = opts.repoRoot ?? findRepoRoot(process.cwd());
  if (!repoRoot) return { ok: true, skipped: 'no_repo' };
  const tsxCli = resolveTsxCli(repoRoot);
  if (!tsxCli) return { ok: true, skipped: 'no_tsx' };
  const nodeBin = opts.nodeBin || process.env.WA_NODE_BIN || 'node';
  const timeoutMs = Math.max(5_000, Math.floor(Number(opts.timeoutMs) || 120_000));
  for (const cmd of cmds) {
    const rel = String(cmd ?? '').trim().replace(/^\.\//, '');
    if (!/^scripts\/rr_[A-Za-z0-9_.-]+\.ts$/.test(rel)) {
      return { ok: false, failedCmd: rel, tail: '非法回归命令（只接受 scripts/rr_*.ts）' };
    }
    const full = path.join(repoRoot, rel);
    if (!existsSync(full)) return { ok: false, failedCmd: rel, tail: `脚本不存在：${rel}` };
    const r = await runOne(nodeBin, [tsxCli, full], repoRoot, timeoutMs);
    if (!r.ok) return { ok: false, failedCmd: rel, tail: r.tail };
  }
  return { ok: true };
}
