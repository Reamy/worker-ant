#!/usr/bin/env node
/**
 * zx_20261219_1 S2：**桌面端基本信息匿名上报看数脚本**（Cloudflare D1 `worker-ant-ads`）。
 *
 * 用法（仓库根）：
 *   node scripts/desktop-stats.mjs init [--db worker-ant-ads]        # 执行 scripts/desktop-usage-d1.sql 建表
 *   node scripts/desktop-stats.mjs stats [--db worker-ant-ads] [--days 30]  # 看实例数/许可/版本/平台/按日活跃/最近使用
 *   node scripts/desktop-stats.mjs help
 *
 * 纪律：不提供公网读 API；数据仅所有者本机经 wrangler 查询（需 `npx wrangler login`）。
 *   「实例数」= 真实启动过的匿名安装实例（UUID v4），**不是** GitHub Release 下载数；
 *   不含 IP/UA/Cookie/主机名/许可主体/任务或用户数据。
 */
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const DEFAULT_DB = 'worker-ant-ads';

function parseArgs(argv) {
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
        if (next !== undefined && !next.startsWith('--')) {
          flags[key] = next;
          i++;
        } else flags[key] = true;
      }
    } else positional.push(a);
  }
  return { positional, flags };
}

function run(cmd, args, cwd = ROOT) {
  const res = spawnSync(cmd, args, { cwd, stdio: 'inherit' });
  if (res.error) throw res.error;
  return res.status ?? 1;
}

function runCapture(cmd, args, cwd = ROOT) {
  const res = spawnSync(cmd, args, { cwd, encoding: 'utf8' });
  if (res.error) throw res.error;
  return res;
}

/** 解析 `wrangler d1 execute ... --json` 输出为行数组。 */
export function parseWranglerRows(stdout) {
  try {
    const parsed = JSON.parse(String(stdout ?? ''));
    const first = Array.isArray(parsed) ? parsed[0] : parsed;
    if (Array.isArray(first?.results)) return first.results;
    if (Array.isArray(parsed)) return parsed;
    return [];
  } catch {
    return [];
  }
}

function query(dbName, sql) {
  const res = runCapture('npx', ['wrangler', 'd1', 'execute', dbName, '--remote', '--json', '--command', sql]);
  if (res.status !== 0) {
    throw new Error((res.stderr || res.stdout || 'wrangler d1 execute 失败').trim());
  }
  return parseWranglerRows(res.stdout);
}

function n(v) {
  return Number(v) || 0;
}

/**
 * 渲染统计输出（纯函数，rr 直引两侧标本）。
 * 输入 `{ summary, tiers, versions, platforms, daily, recent, days }`。
 */
export function formatDesktopStats(data) {
  const days = n(data.days) || 30;
  const summary = data.summary ?? {};
  const total = n(summary.total);
  const lines = [];
  lines.push(`桌面端使用统计（近 ${days} 天；D1 口径；匿名安装实例 ≠ 下载数）：`);
  if (total === 0) {
    lines.push('尚无桌面端使用记录。');
    return lines.join('\n');
  }
  lines.push(
    `实例：总计 ${total} · 近 24h ${n(summary.active_24h)} · 近 7d ${n(summary.active_7d)} · 近 ${days}d ${n(summary.active_nd)} · 最近使用 ${summary.latest || '—'}`,
  );
  lines.push('按许可档位：');
  for (const r of data.tiers ?? []) {
    lines.push(`  ${r.license_tier || '（空）'} | ${n(r.installs)} 台 | 最近 ${r.last_used || '—'}`);
  }
  lines.push('按版本：');
  for (const r of data.versions ?? []) {
    lines.push(`  ${r.app_version || '（空）'} | ${n(r.installs)} 台`);
  }
  lines.push('按平台/架构：');
  for (const r of data.platforms ?? []) {
    lines.push(`  ${r.platform || '?'}/${r.arch || '?'} | ${n(r.installs)} 台`);
  }
  lines.push(`按日活跃（近 ${days} 天）：`);
  const daily = data.daily ?? [];
  if (daily.length === 0) lines.push('  （无）');
  for (const r of daily) {
    lines.push(`  ${r.day} | ${n(r.dau)}`);
  }
  lines.push('最近使用（Top 10）：');
  const recent = data.recent ?? [];
  if (recent.length === 0) lines.push('  （无）');
  for (const r of recent) {
    lines.push(
      `  ${r.id_prefix || '?'} | ${r.last_seen || '—'} | ${r.license_tier || '—'} | ${r.app_version || '—'} | ${r.platform || '?'}/${r.arch || '?'}`,
    );
  }
  return lines.join('\n');
}

function printHelp() {
  console.log(`desktop-stats — 桌面端匿名使用统计（D1 ${DEFAULT_DB}）
用法：
  init [--db worker-ant-ads]            # 执行 scripts/desktop-usage-d1.sql 建表（--remote）
  stats [--db worker-ant-ads] [--days 30]
  help`);
}

function main() {
  const { positional, flags } = parseArgs(process.argv.slice(2));
  const cmd = positional[0];
  if (!cmd || cmd === 'help' || cmd === '--help' || flags.help) {
    printHelp();
    return;
  }
  const dbName = typeof flags.db === 'string' && flags.db.trim() ? flags.db.trim() : DEFAULT_DB;
  if (cmd === 'init') {
    const sqlFile = path.join(ROOT, 'scripts', 'desktop-usage-d1.sql');
    console.log(`初始化 D1 表（${dbName}）← ${sqlFile}`);
    const code = run('npx', ['wrangler', 'd1', 'execute', dbName, '--remote', '--file', sqlFile]);
    if (code !== 0) process.exitCode = code;
    else console.log('表已初始化（desktop_installs / desktop_usage_days）。');
    return;
  }
  if (cmd === 'stats') {
    const rawDays = Number(flags.days ?? 30);
    const days = Number.isFinite(rawDays) && rawDays >= 1 && rawDays <= 365 ? Math.floor(rawDays) : 30;
    try {
      const summary = query(
        dbName,
        `SELECT COUNT(*) AS total, ` +
          `SUM(CASE WHEN last_seen >= datetime('now','-1 day') THEN 1 ELSE 0 END) AS active_24h, ` +
          `SUM(CASE WHEN last_seen >= datetime('now','-7 day') THEN 1 ELSE 0 END) AS active_7d, ` +
          `SUM(CASE WHEN last_seen >= datetime('now','-${days} day') THEN 1 ELSE 0 END) AS active_nd, ` +
          `MAX(last_seen) AS latest FROM desktop_installs`,
      )[0] ?? {};
      const total = n(summary.total);
      if (total === 0) {
        console.log(formatDesktopStats({ summary, tiers: [], versions: [], platforms: [], daily: [], recent: [], days }));
        return;
      }
      const tiers = query(
        dbName,
        `SELECT license_tier, COUNT(*) AS installs, MAX(last_seen) AS last_used FROM desktop_installs GROUP BY license_tier ORDER BY installs DESC, license_tier ASC`,
      );
      const versions = query(
        dbName,
        `SELECT app_version, COUNT(*) AS installs FROM desktop_installs GROUP BY app_version ORDER BY installs DESC, app_version ASC`,
      );
      const platforms = query(
        dbName,
        `SELECT platform, arch, COUNT(*) AS installs FROM desktop_installs GROUP BY platform, arch ORDER BY installs DESC, platform ASC, arch ASC`,
      );
      const daily = query(
        dbName,
        `SELECT day, COUNT(*) AS dau FROM desktop_usage_days WHERE day >= date('now','-${days} day') GROUP BY day ORDER BY day DESC`,
      );
      const recent = query(
        dbName,
        `SELECT substr(install_id,1,8) AS id_prefix, last_seen, license_tier, app_version, platform, arch FROM desktop_installs ORDER BY last_seen DESC LIMIT 10`,
      );
      console.log(formatDesktopStats({ summary, tiers, versions, platforms, daily, recent, days }));
    } catch (e) {
      console.error(`查询失败：${e.message}`);
      process.exitCode = 1;
    }
    return;
  }
  console.error(`未知子命令：${cmd}（用 help 查看用法）`);
  process.exitCode = 1;
}

const isDirect = process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;
if (isDirect) main();
