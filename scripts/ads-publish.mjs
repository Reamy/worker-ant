#!/usr/bin/env node
/**
 * zx_20261218_15 S2：**静态广告源自助管理脚本**（改 `site/ads.json` + 发布官网 + 查 D1 统计）。
 *
 * 用途：所有者在自己的电脑上维护静态广告文件（官网 `https://workerant.cn/ads.json` 主源；
 *   GitHub `raw.githubusercontent.com/Reamy/worker-ant/main/site/ads.json` 备源），无需触碰用户机器。
 *
 * 用法（默认操作 <仓库根>/site/ads.json，可用 --file <path> 指定）：
 *   node scripts/ads-publish.mjs list
 *   node scripts/ads-publish.mjs add --title "标题" --url "https://…" [--body "一句话"] [--cta "了解"]
 *        [--weight 1] [--surfaces idle_card,long_task_card] [--starts ISO] [--ends ISO] [--note "备注"] [--id 自定义id]
 *   node scripts/ads-publish.mjs pause <id>
 *   node scripts/ads-publish.mjs resume <id>
 *   node scripts/ads-publish.mjs validate
 *   node scripts/ads-publish.mjs show
 *   node scripts/ads-publish.mjs deploy [--project worker-ant]   # 显式调用 wrangler pages deploy site
 *   node scripts/ads-publish.mjs db-init [--db worker-ant-ads]   # 执行 scripts/ads-events-d1.sql 建表
 *   node scripts/ads-publish.mjs stats [--db worker-ant-ads] [--since YYYY-MM-DD]  # 读 D1 聚合曝光/点击/关闭
 *
 * 纪律：
 *   · 字段校验与桌面端 `core/ads/ad-feed.ts` 的 `sanitizeFeedCampaigns` 同口径（title ≤60 / body ≤120 /
 *     cta ≤10 / https 无凭据 ≤500 / surfaces 仅小写字母数字下划线逗号连字符）；
 *   · `deploy` 只部署官网（Cloudflare Pages）；GitHub 备用源须按仓库推送纪律自行 commit + push 公开仓；
 *   · 不自动 push 公开仓库、不发网络请求（deploy/stats/db-init 仅在用户显式调用对应子命令时调 wrangler）。
 */
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const DEFAULT_FILE = path.join(ROOT, 'site', 'ads.json');

export const CAMPAIGN_LIMITS = { title: 60, body: 120, cta_label: 10, target_url: 500, surfaces: 64, id: 64 };
const SURFACE_RE = /^[a-z0-9_,-]*$/;

export function isSafeHttpsUrl(raw) {
  if (typeof raw !== 'string') return false;
  const s = raw.trim();
  if (!s || s.length > CAMPAIGN_LIMITS.target_url) return false;
  try {
    const u = new URL(s);
    if (u.protocol !== 'https:') return false;
    if (!u.hostname || u.username || u.password) return false;
    return true;
  } catch {
    return false;
  }
}

function parseArgs(argv) {
  const positional = [];
  const flags = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const eq = a.indexOf('=');
      if (eq > 2) {
        flags[a.slice(2, eq)] = a.slice(eq + 1);
      } else {
        const key = a.slice(2);
        const next = argv[i + 1];
        if (next !== undefined && !next.startsWith('--')) {
          flags[key] = next;
          i++;
        } else {
          flags[key] = true;
        }
      }
    } else {
      positional.push(a);
    }
  }
  return { positional, flags };
}

function fail(msg, code = 1) {
  console.error(`错误：${msg}`);
  process.exitCode = code;
}

export function loadAdsFile(filePath = DEFAULT_FILE) {
  if (!fs.existsSync(filePath)) return { version: 1, enabled: true, updated_at: null, campaigns: [] };
  const raw = fs.readFileSync(filePath, 'utf8');
  return JSON.parse(raw);
}

export function validateAds(data) {
  const errors = [];
  if (!data || typeof data !== 'object' || Array.isArray(data)) return ['顶层必须是 JSON 对象'];
  if (data.version !== undefined && !Number.isInteger(Number(data.version))) errors.push('version 必须是整数');
  if (typeof data.enabled !== 'boolean') errors.push('enabled 必须是布尔值（true/false）');
  if (!Array.isArray(data.campaigns)) {
    errors.push('campaigns 必须是数组');
    return errors;
  }
  const seen = new Set();
  data.campaigns.forEach((c, i) => {
    const at = `campaigns[${i}]`;
    if (!c || typeof c !== 'object' || Array.isArray(c)) { errors.push(`${at} 必须是对象`); return; }
    const id = typeof c.id === 'string' ? c.id.trim() : '';
    if (!id) errors.push(`${at}.id 必填`);
    else if (id.length > CAMPAIGN_LIMITS.id) errors.push(`${at}.id 超过 ${CAMPAIGN_LIMITS.id} 字`);
    else if (seen.has(id)) errors.push(`${at}.id 重复：${id}`);
    else seen.add(id);
    const title = typeof c.title === 'string' ? c.title.trim() : '';
    if (!title) errors.push(`${at}.title 必填`);
    else if (title.length > CAMPAIGN_LIMITS.title) errors.push(`${at}.title 超过 ${CAMPAIGN_LIMITS.title} 字`);
    const body = typeof c.body === 'string' ? c.body.trim() : '';
    if (body.length > CAMPAIGN_LIMITS.body) errors.push(`${at}.body 超过 ${CAMPAIGN_LIMITS.body} 字`);
    const cta = typeof c.cta_label === 'string' ? c.cta_label.trim() : '';
    if (cta.length > CAMPAIGN_LIMITS.cta_label) errors.push(`${at}.cta_label 超过 ${CAMPAIGN_LIMITS.cta_label} 字`);
    if (!isSafeHttpsUrl(c.target_url)) errors.push(`${at}.target_url 必须是 https:// 且无凭据段、≤${CAMPAIGN_LIMITS.target_url} 字符`);
    if (c.weight !== undefined) {
      const w = Number(c.weight);
      if (!Number.isFinite(w) || w < 1) errors.push(`${at}.weight 必须是 ≥1 的数字`);
    }
    if (c.enabled !== undefined && typeof c.enabled !== 'boolean') errors.push(`${at}.enabled 必须是布尔值`);
    if (c.surfaces !== undefined) {
      const s = Array.isArray(c.surfaces) ? c.surfaces.join(',') : String(c.surfaces ?? '');
      if (s.length > CAMPAIGN_LIMITS.surfaces || !SURFACE_RE.test(s)) errors.push(`${at}.surfaces 非法（仅小写字母/数字/下划线/逗号/连字符）`);
    }
    for (const k of ['starts_at', 'ends_at']) {
      if (c[k] !== undefined && c[k] !== null && c[k] !== '') {
        if (typeof c[k] !== 'string' || !Number.isFinite(Date.parse(c[k]))) errors.push(`${at}.${k} 不是合法时间（ISO）`);
      }
    }
    if (c.starts_at && c.ends_at && Date.parse(c.starts_at) >= Date.parse(c.ends_at)) errors.push(`${at}.starts_at 必须早于 ends_at`);
  });
  return errors;
}

function saveAdsFile(filePath, data) {
  data.updated_at = new Date().toISOString();
  const errs = validateAds(data);
  if (errs.length > 0) throw new Error(errs.join('；'));
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, JSON.stringify(data, null, 2) + '\n');
}

function printHelp() {
  console.log(`ads-publish — 静态广告源管理（默认文件：${DEFAULT_FILE}）
用法：
  list | show | validate
  add --title T --url https://... [--body B] [--cta 了解] [--weight 1] [--surfaces idle_card,long_task_card]
      [--starts ISO] [--ends ISO] [--note N] [--id ID]
  pause <id> | resume <id>
  deploy [--project worker-ant]     # npx wrangler pages deploy site --project-name worker-ant
  db-init [--db worker-ant-ads]     # 远程 D1 建表（scripts/ads-events-d1.sql）
  stats [--db worker-ant-ads] [--since YYYY-MM-DD]
通用：--file <path>（默认 site/ads.json）`);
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

function main() {
  const { positional, flags } = parseArgs(process.argv.slice(2));
  const cmd = positional[0];
  if (!cmd || cmd === 'help' || cmd === '--help' || flags.help) {
    printHelp();
    return;
  }
  const filePath = typeof flags.file === 'string' ? path.resolve(flags.file) : DEFAULT_FILE;

  if (cmd === 'validate') {
    let data;
    try { data = loadAdsFile(filePath); } catch (e) { return fail(`不是合法 JSON：${e.message}`); }
    const errs = validateAds(data);
    if (errs.length > 0) {
      errs.forEach((e) => console.error(`✗ ${e}`));
      console.error(`校验失败：${errs.length} 项（${filePath}）`);
      process.exitCode = 1;
      return;
    }
    console.log(`校验通过：${data.campaigns.length} 条（enabled=${data.enabled}）`);
    return;
  }
  if (cmd === 'list' || cmd === 'show') {
    let data;
    try { data = loadAdsFile(filePath); } catch (e) { return fail(`不是合法 JSON：${e.message}`); }
    if (cmd === 'show') { console.log(JSON.stringify(data, null, 2)); return; }
    console.log(`文件：${filePath}（顶层 enabled=${data.enabled}，${data.campaigns.length} 条）`);
    if (data.campaigns.length === 0) { console.log('（尚无 campaign；用 add 添加）'); return; }
    for (const c of data.campaigns) {
      const on = c.enabled === false ? 'OFF' : 'ON ';
      const surf = Array.isArray(c.surfaces) ? c.surfaces.join(',') : (c.surfaces || '全部');
      console.log(`${on} ${c.id} · w=${c.weight ?? 1} · 位=${surf} · 窗=${c.starts_at ?? '—'} ~ ${c.ends_at ?? '—'}`);
      console.log(`    ${c.title} | ${c.body || '（无正文）'} | CTA=${c.cta_label || '了解'} | ${c.target_url}`);
    }
    return;
  }
  if (cmd === 'add') {
    let data;
    try { data = loadAdsFile(filePath); } catch (e) { return fail(`不是合法 JSON：${e.message}`); }
    const title = typeof flags.title === 'string' ? flags.title.trim() : '';
    const url = typeof flags.url === 'string' ? flags.url.trim() : '';
    const body = typeof flags.body === 'string' ? flags.body.trim() : '';
    const cta = typeof flags.cta === 'string' && flags.cta.trim() ? flags.cta.trim() : '了解';
    if (!title) return fail('缺少 --title');
    if (!url) return fail('缺少 --url');
    const w = Number(flags.weight ?? 1);
    const campaign = {
      id: typeof flags.id === 'string' && flags.id.trim() ? flags.id.trim() : `ad_${randomUUID().slice(0, 8)}`,
      title,
      body,
      cta_label: cta,
      target_url: url,
      weight: Number.isFinite(w) && w >= 1 ? Math.floor(w) : 1,
    };
    if (typeof flags.surfaces === 'string' && flags.surfaces.trim()) campaign.surfaces = flags.surfaces.trim();
    if (typeof flags.starts === 'string' && flags.starts.trim()) campaign.starts_at = flags.starts.trim();
    if (typeof flags.ends === 'string' && flags.ends.trim()) campaign.ends_at = flags.ends.trim();
    if (typeof flags.note === 'string' && flags.note.trim()) campaign.note = flags.note.trim().slice(0, 200);
    data.campaigns.push(campaign);
    try { saveAdsFile(filePath, data); } catch (e) { return fail(e.message); }
    console.log(`已新增 campaign ${campaign.id}：${campaign.title} → ${campaign.target_url}`);
    console.log('下一步：node scripts/ads-publish.mjs validate && node scripts/ads-publish.mjs deploy（并把 site/ads.json 提交推送让 GitHub 备用源同步）');
    return;
  }
  if (cmd === 'pause' || cmd === 'resume') {
    const id = positional[1];
    if (!id) return fail(`用法：${cmd} <id>`);
    let data;
    try { data = loadAdsFile(filePath); } catch (e) { return fail(`不是合法 JSON：${e.message}`); }
    const c = data.campaigns.find((x) => x.id === id);
    if (!c) return fail(`没有找到 campaign：${id}`);
    c.enabled = cmd === 'resume';
    try { saveAdsFile(filePath, data); } catch (e) { return fail(e.message); }
    console.log(`${cmd === 'resume' ? '已恢复' : '已暂停'} ${id}（${cmd === 'resume' ? 'enabled=true' : 'enabled=false'}）`);
    return;
  }
  if (cmd === 'deploy') {
    let data;
    try { data = loadAdsFile(filePath); } catch (e) { return fail(`不是合法 JSON：${e.message}`); }
    const errs = validateAds(data);
    if (errs.length > 0) return fail(`先修正 site/ads.json：${errs[0]}`);
    const project = typeof flags.project === 'string' && flags.project.trim() ? flags.project.trim() : 'worker-ant';
    console.log(`部署官网（Cloudflare Pages）→ project=${project}；提醒：GitHub 备用源需另行 commit + push 公开仓 site/ads.json`);
    const code = run('npx', ['wrangler', 'pages', 'deploy', path.join(ROOT, 'site'), '--project-name', project]);
    if (code !== 0) process.exitCode = code;
    else console.log('已发起官网部署。验证：curl -fsS https://workerant.cn/ads.json | head -c 200');
    return;
  }
  if (cmd === 'db-init') {
    const dbName = typeof flags.db === 'string' && flags.db.trim() ? flags.db.trim() : 'worker-ant-ads';
    const sqlFile = path.join(ROOT, 'scripts', 'ads-events-d1.sql');
    console.log(`初始化 D1 表（${dbName}）← ${sqlFile}`);
    const code = run('npx', ['wrangler', 'd1', 'execute', dbName, '--remote', '--file', sqlFile]);
    if (code !== 0) process.exitCode = code;
    else console.log('表已初始化（ad_events）。');
    return;
  }
  if (cmd === 'stats') {
    const dbName = typeof flags.db === 'string' && flags.db.trim() ? flags.db.trim() : 'worker-ant-ads';
    let since = null;
    if (typeof flags.since === 'string' && flags.since.trim()) {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(flags.since.trim())) return fail('--since 格式应为 YYYY-MM-DD');
      since = flags.since.trim();
    }
    const where = since ? `WHERE date(received_at) >= date('${since}')` : '';
    const sql = `SELECT campaign_id, ` +
      `SUM(CASE WHEN kind='impression' THEN 1 ELSE 0 END) AS impressions, ` +
      `SUM(CASE WHEN kind='click' THEN 1 ELSE 0 END) AS clicks, ` +
      `SUM(CASE WHEN kind='dismiss' THEN 1 ELSE 0 END) AS dismisses ` +
      `FROM ad_events ${where} GROUP BY campaign_id ORDER BY impressions DESC, campaign_id ASC`;
    const res = runCapture('npx', ['wrangler', 'd1', 'execute', dbName, '--remote', '--json', '--command', sql]);
    if (res.status !== 0) {
      console.error(res.stderr || res.stdout || 'wrangler d1 execute 失败');
      process.exitCode = res.status ?? 1;
      return;
    }
    let rows = [];
    try {
      const parsed = JSON.parse(res.stdout);
      const first = Array.isArray(parsed) ? parsed[0] : parsed;
      rows = Array.isArray(first?.results) ? first.results : (Array.isArray(parsed) ? parsed : []);
    } catch (e) {
      console.error(`解析 wrangler 输出失败：${e.message}`);
      process.exitCode = 1;
      return;
    }
    console.log(`统计（D1 ${dbName}${since ? `，自 ${since} 起` : '，全量'}）：campaign | 曝光 | 点击 | 关闭 | CTR（点击/曝光；无曝光写 0 样本=0）`);
    if (rows.length === 0) { console.log('（尚无事件记录）'); return; }
    for (const r of rows) {
      const imp = Number(r.impressions) || 0;
      const clk = Number(r.clicks) || 0;
      const dis = Number(r.dismisses) || 0;
      const ctr = imp > 0 ? `${((clk / imp) * 100).toFixed(2)}%` : '0（样本=0）';
      console.log(`${r.campaign_id} | ${imp} | ${clk} | ${dis} | ${ctr}`);
    }
    return;
  }
  fail(`未知子命令：${cmd}（用 help 查看用法）`);
}

const isDirect = process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;
if (isDirect) main();
