#!/usr/bin/env node
/**
 * zx_20261220_1 S4：云许可取件柜运维脚本（Cloudflare D1 + Pages Worker）。
 *
 * 用法（仓库根，显式子命令才触网/wrangler）：
 *   node scripts/license-cloud.mjs db-init [--db worker-ant-ads]
 *   node scripts/license-cloud.mjs deploy [--project worker-ant]
 *   node scripts/license-cloud.mjs set-token [--project worker-ant]     # 从 WA_ADMIN_TOKEN 环境变量或 stdin 读，不进 argv/日志
 *   node scripts/license-cloud.mjs smoke --base https://workerant.cn        # 只读探活：不写 D1
 *   node scripts/license-cloud.mjs help
 *
 * 纪律：不把 token 拼进命令行参数、不打印 token；不自动 push 公开仓；默认只打印/不执行网络之外的写。
 */
import path from 'node:path';
import fs from 'node:fs';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const DEFAULT_DB = 'worker-ant-ads';
const DEFAULT_PROJECT = 'worker-ant';
export const SQL_FILES = ['ads-events-d1.sql', 'desktop-usage-d1.sql', 'license-d1.sql'];

export function parseArgs(argv) {
  const positional = [];
  const flags = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const eq = a.indexOf('=');
      if (eq > 2) flags[a.slice(2, eq)] = a.slice(eq + 1);
      else {
        const key = a.slice(2);
        const next = argv[i + 1];
        if (next !== undefined && !next.startsWith('--')) { flags[key] = next; i++; }
        else flags[key] = true;
      }
    } else positional.push(a);
  }
  return { positional, flags };
}

export function helpText() {
  return [
    '工蚁云许可取件柜运维脚本（zx_20261220_1）',
    '',
    '  node scripts/license-cloud.mjs db-init [--db worker-ant-ads]',
    '    依次执行 scripts/ads-events-d1.sql、desktop-usage-d1.sql、license-d1.sql（wrangler d1 execute --remote）',
    '  node scripts/license-cloud.mjs set-token [--project worker-ant]',
    '    读 WA_ADMIN_TOKEN（环境变量）或 stdin，经 wrangler pages secret put LICENSE_ADMIN_TOKEN 写入；不回显',
    '    ⚠ 写入后需执行一次 deploy（新部署才绑定该 secret）',
    '  node scripts/license-cloud.mjs deploy [--project worker-ant]',
    '    wrangler pages deploy site --project-name <project>',
    '  node scripts/license-cloud.mjs smoke --base https://workerant.cn',
    '    只读探活：非法 claim 应 400；未带 token 的 admin 应 401/503；不写 D1',
    '  node scripts/license-cloud.mjs help',
  ].join('\n');
}

export function buildDbInitCommands(dbName = DEFAULT_DB) {
  return SQL_FILES.map((f) => ({
    sqlFile: f,
    sqlPath: path.join(ROOT, 'scripts', f),
    cmd: 'npx',
    args: ['wrangler', 'd1', 'execute', dbName, '--remote', '--file', path.join(ROOT, 'scripts', f)],
  }));
}

export function buildDeployInvocation(project = DEFAULT_PROJECT) {
  return { cmd: 'npx', args: ['wrangler', 'pages', 'deploy', path.join(ROOT, 'site'), '--project-name', project] };
}

/** 生成 set-token 调用：token 只经 stdin 传入，绝不出现在 args 里。 */
export function buildSetTokenInvocation(project = DEFAULT_PROJECT) {
  return {
    cmd: 'npx',
    args: ['wrangler', 'pages', 'secret', 'put', 'LICENSE_ADMIN_TOKEN', '--project-name', project],
    stdinOnly: true,
  };
}

export function readTokenForSetToken(env = process.env, stdinText = '') {
  const fromEnv = String(env.WA_ADMIN_TOKEN ?? env.LICENSE_ADMIN_TOKEN ?? '').trim();
  if (fromEnv) return fromEnv;
  return String(stdinText ?? '').trim();
}

function runInherit(cmd, args, opts = {}) {
  const res = spawnSync(cmd, args, { cwd: ROOT, stdio: 'inherit', ...opts });
  if (res.error) throw res.error;
  return res.status ?? 1;
}

export function buildSmokeRequests(base) {
  const b = String(base || 'https://workerant.cn').replace(/\/+$/, '');
  return [
    {
      name: 'claim-validation',
      url: `${b}/api/license/claim`,
      init: { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ order_no: 'x', fingerprint: 'bad' }) },
      expectStatus: [400],
    },
    {
      name: 'claim-options',
      url: `${b}/api/license/claim`,
      init: { method: 'OPTIONS' },
      expectStatus: [204],
    },
    {
      name: 'admin-auth-guard',
      url: `${b}/api/admin/overview`,
      init: { method: 'GET' },
      expectStatus: [401, 503],
    },
  ];
}

/** 只读探活（不写 D1）。返回 { ok, checks:[{name,ok,status,detail}] }。 */
export async function runSmoke(base, opts = {}) {
  const fetchImpl = opts.fetchImpl ?? fetch;
  const checks = [];
  for (const r of buildSmokeRequests(base)) {
    try {
      const res = await fetchImpl(r.url, r.init);
      const ok = r.expectStatus.includes(res.status);
      checks.push({ name: r.name, ok, status: res.status, detail: ok ? '' : `期望 ${r.expectStatus.join('/')}` });
    } catch (e) {
      checks.push({ name: r.name, ok: false, status: 0, detail: (e?.message || String(e)) });
    }
  }
  return { ok: checks.every((c) => c.ok), checks };
}

async function main() {
  const { positional, flags } = parseArgs(process.argv.slice(2));
  const sub = positional[0] ?? 'help';
  if (sub === 'help' || flags.help) {
    console.log(helpText());
    return;
  }
  if (sub === 'db-init') {
    const db = typeof flags.db === 'string' && flags.db ? flags.db : DEFAULT_DB;
    for (const c of buildDbInitCommands(db)) {
      console.log(`[license-cloud] 执行 D1 建表：${c.sqlFile}`);
      const code = runInherit(c.cmd, c.args);
      if (code !== 0) process.exit(code);
    }
    console.log('[license-cloud] D1 建表完成');
    return;
  }
  if (sub === 'deploy') {
    const project = typeof flags.project === 'string' && flags.project ? flags.project : DEFAULT_PROJECT;
    const inv = buildDeployInvocation(project);
    const code = runInherit(inv.cmd, inv.args);
    process.exit(code);
  }
  if (sub === 'set-token') {
    const project = typeof flags.project === 'string' && flags.project ? flags.project : DEFAULT_PROJECT;
    if (positional.length > 1) {
      console.error('错误：不要把 token 写在命令行参数里（会进 shell 历史/进程列表）；请用 WA_ADMIN_TOKEN 环境变量或 stdin。');
      process.exit(2);
    }
    let stdinText = '';
    if (!process.env.WA_ADMIN_TOKEN && !process.env.LICENSE_ADMIN_TOKEN && !process.stdin.isTTY) {
      try { stdinText = fs.readFileSync(0, 'utf-8'); } catch { stdinText = ''; }
    }
    const token = readTokenForSetToken(process.env, stdinText);
    if (!token) {
      console.error('错误：未提供 token（设置 WA_ADMIN_TOKEN 或通过 stdin 传入）。');
      process.exit(2);
    }
    const inv = buildSetTokenInvocation(project);
    console.log('[license-cloud] 写入 secret LICENSE_ADMIN_TOKEN（值不回显）…');
    const code = runInherit(inv.cmd, inv.args, { input: token + '\n', stdio: ['pipe', 'inherit', 'inherit'] });
    if (code === 0) console.log('[license-cloud] secret 已写入；请再执行一次 deploy 让新部署绑定该 secret');
    process.exit(code);
  }
  if (sub === 'smoke') {
    const base = typeof flags.base === 'string' && flags.base ? flags.base : 'https://workerant.cn';
    const r = await runSmoke(base);
    for (const c of r.checks) console.log(`  ${c.ok ? 'PASS' : 'FAIL'} ${c.name} status=${c.status}${c.detail ? ` (${c.detail})` : ''}`);
    process.exit(r.ok ? 0 : 1);
  }
  console.error(`未知子命令：${sub}\n`);
  console.log(helpText());
  process.exit(2);
}

const invokedDirectly = process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url;
if (invokedDirectly) {
  main().catch((e) => { console.error('[license-cloud] 失败：', e?.message || String(e)); process.exit(1); });
}
