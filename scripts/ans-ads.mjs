#!/usr/bin/env node
/**
 * zx_20261218_14 S1：**自营广告源运维脚本**（本地直接落 `data/ans-server.db`）。
 *
 * 为什么不做成 ANS 的写 API：仿 `entitlements` 的「只读、无写入口」纪律——广告投放的增删启停
 *   只由运维在本机用此脚本操作，对外只有 HMAC 保护的 `GET /api/v1/ads/feed` 与
 *   `POST /api/v1/ads/events`（匿名事件入账）。
 *
 * 用法：
 *   node scripts/ans-ads.mjs add --title "标题" --url "https://…" [--body "一句话"] [--cta "了解"]
 *        [--weight 1] [--surfaces idle_card,long_task_card] [--starts ISO] [--ends ISO] [--note "备注"]
 *   node scripts/ans-ads.mjs list
 *   node scripts/ans-ads.mjs pause <id>
 *   node scripts/ans-ads.mjs resume <id>
 *   node scripts/ans-ads.mjs kill on|off        # 全局总开关（关闭后 feed 返回空）
 *   node scripts/ans-ads.mjs stats [--since YYYY-MM-DD]
 *   通用：--db <path>（缺省 <仓库根>/data/ans-server.db）
 *
 * 纪律：只写 5 个字段（title/body/cta_label/target_url/weight/surfaces/window），字段校验与
 *   `apps/ans-server/src/routes/ads.ts` 的 `sanitizeAdCampaign` 同口径（超长/非 https 直接拒）。
 */
import { DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DEFAULT_DB = path.join(ROOT, 'data', 'ans-server.db');

const LIMITS = { title: 60, body: 120, cta_label: 10, target_url: 500 };
const SURFACE_RE = /^[a-z0-9_,-]*$/;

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

function fail(msg) {
  console.error(`错误：${msg}`);
  process.exitCode = 1;
}

function isSafeUrl(raw) {
  if (typeof raw !== 'string') return false;
  const s = raw.trim();
  if (!s || s.length > LIMITS.target_url) return false;
  try {
    const u = new URL(s);
    if (u.protocol !== 'https:') return false;
    if (!u.hostname || u.username || u.password) return false;
    return true;
  } catch {
    return false;
  }
}

/** 与 `routes/ads.ts` 的建表 DDL 同形（容错：ANS 尚未重启时也能先建表投放）。 */
function openDb(dbPath) {
  const db = new DatabaseSync(dbPath);
  db.exec(`
    CREATE TABLE IF NOT EXISTS ans_ad_campaigns (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      body TEXT NOT NULL DEFAULT '',
      cta_label TEXT NOT NULL DEFAULT '了解',
      target_url TEXT NOT NULL,
      weight INTEGER NOT NULL DEFAULT 1,
      surfaces TEXT NOT NULL DEFAULT '',
      starts_at TEXT,
      ends_at TEXT,
      enabled INTEGER NOT NULL DEFAULT 1,
      note TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE TABLE IF NOT EXISTS ans_ad_events (
      id TEXT PRIMARY KEY,
      event_id TEXT NOT NULL UNIQUE,
      campaign_id TEXT NOT NULL,
      key_prefix TEXT NOT NULL DEFAULT '',
      surface TEXT NOT NULL DEFAULT '',
      kind TEXT NOT NULL,
      occurred_at TEXT NOT NULL,
      received_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_ans_ad_events_campaign ON ans_ad_events(campaign_id, kind);
    CREATE INDEX IF NOT EXISTS idx_ans_ad_events_received ON ans_ad_events(received_at);
    CREATE TABLE IF NOT EXISTS ans_ads_settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL DEFAULT '',
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
  `);
  return db;
}

function validateCampaign(f) {
  const title = typeof f.title === 'string' ? f.title.trim() : '';
  const body = typeof f.body === 'string' ? f.body.trim() : '';
  const cta = typeof f.cta === 'string' && f.cta.trim() ? f.cta.trim() : '了解';
  const url = typeof f.url === 'string' ? f.url.trim() : '';
  const surfaces = typeof f.surfaces === 'string' ? f.surfaces.trim() : '';
  const rawWeight = Number(f.weight ?? 1);
  const weight = Number.isFinite(rawWeight) && rawWeight >= 1 ? Math.floor(rawWeight) : 1;
  const starts = typeof f.starts === 'string' && f.starts.trim() ? f.starts.trim() : null;
  const ends = typeof f.ends === 'string' && f.ends.trim() ? f.ends.trim() : null;
  const note = typeof f.note === 'string' ? f.note.trim().slice(0, 200) : '';
  if (!title) return { err: '缺少 --title' };
  if (title.length > LIMITS.title) return { err: `title 超过 ${LIMITS.title} 字` };
  if (body.length > LIMITS.body) return { err: `body 超过 ${LIMITS.body} 字` };
  if (cta.length > LIMITS.cta_label) return { err: `cta 超过 ${LIMITS.cta_label} 字` };
  if (!isSafeUrl(url)) return { err: '--url 必须是 https:// 且无凭据段、长度 ≤500' };
  if (!SURFACE_RE.test(surfaces)) return { err: '--surfaces 只允许小写字母/数字/下划线/逗号/连字符' };
  if (starts !== null && !Number.isFinite(Date.parse(starts))) return { err: '--starts 不是合法时间' };
  if (ends !== null && !Number.isFinite(Date.parse(ends))) return { err: '--ends 不是合法时间' };
  if (starts !== null && ends !== null && Date.parse(starts) >= Date.parse(ends)) return { err: '--starts 必须早于 --ends' };
  return { title, body, cta, url, surfaces, weight, starts, ends, note };
}

function printHelp() {
  console.log(`ans-ads — 工蚁自营广告源运维脚本
用法：
  add --title T --url https://... [--body B] [--cta 了解] [--weight 1] [--surfaces idle_card,long_task_card] [--starts ISO] [--ends ISO] [--note N]
  list
  pause <id> | resume <id>
  kill on|off
  stats [--since YYYY-MM-DD]
通用：--db <path>（缺省 ${DEFAULT_DB}）`);
}

function main() {
  const { positional, flags } = parseArgs(process.argv.slice(2));
  const cmd = positional[0];
  if (!cmd || cmd === 'help' || cmd === '--help' || flags.help) {
    printHelp();
    return;
  }
  const dbPath = typeof flags.db === 'string' ? flags.db : DEFAULT_DB;
  const db = openDb(dbPath);
  try {
    if (cmd === 'add') {
      const v = validateCampaign(flags);
      if (v.err) return fail(v.err);
      const id = typeof flags.id === 'string' && flags.id.trim() ? flags.id.trim() : `ad_${randomUUID().slice(0, 8)}`;
      db.prepare(
        `INSERT INTO ans_ad_campaigns (id, title, body, cta_label, target_url, weight, surfaces, starts_at, ends_at, enabled, note)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?)`,
      ).run(id, v.title, v.body, v.cta, v.url, v.weight, v.surfaces, v.starts, v.ends, v.note);
      console.log(`已新增 campaign ${id}：${v.title} → ${v.url}`);
      return;
    }
    if (cmd === 'list') {
      const rows = db.prepare('SELECT * FROM ans_ad_campaigns ORDER BY enabled DESC, weight DESC, id ASC').all();
      if (rows.length === 0) {
        console.log('（尚无 campaign；用 add 添加）');
        return;
      }
      for (const r of rows) {
        const win = `${r.starts_at ?? '—'} ~ ${r.ends_at ?? '—'}`;
        console.log(`${r.enabled ? 'ON ' : 'OFF'} ${r.id} · w=${r.weight} · 位=${r.surfaces || '全部'} · 窗=${win}`);
        console.log(`    ${r.title} | ${r.body || '（无正文）'} | CTA=${r.cta_label} | ${r.target_url}`);
      }
      return;
    }
    if (cmd === 'pause' || cmd === 'resume') {
      const id = positional[1];
      if (!id) return fail(`用法：${cmd} <id>`);
      const res = db.prepare("UPDATE ans_ad_campaigns SET enabled = ?, updated_at = datetime('now') WHERE id = ?").run(cmd === 'resume' ? 1 : 0, id);
      if (Number(res.changes) === 0) return fail(`没有找到 campaign：${id}`);
      console.log(`${cmd === 'resume' ? '已启用' : '已暂停'} ${id}`);
      return;
    }
    if (cmd === 'kill') {
      const v = positional[1];
      if (v !== 'on' && v !== 'off') return fail('用法：kill on|off');
      db.prepare(
        `INSERT INTO ans_ads_settings (key, value, updated_at) VALUES ('ads.enabled', ?, datetime('now'))
         ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
      ).run(v === 'on' ? '1' : '0');
      console.log(v === 'on' ? '全局总开关已打开（feed 正常返回）' : '全局总开关已关闭（feed 返回 enabled=false, campaigns=[]）');
      return;
    }
    if (cmd === 'stats') {
      const since = typeof flags.since === 'string' ? flags.since : null;
      if (since && !Number.isFinite(Date.parse(since))) return fail('--since 不是合法日期（YYYY-MM-DD）');
      const rows = db.prepare(
        `SELECT c.id, c.title, c.enabled,
                COALESCE(SUM(CASE WHEN e.kind='impression' THEN 1 ELSE 0 END), 0) AS impressions,
                COALESCE(SUM(CASE WHEN e.kind='click' THEN 1 ELSE 0 END), 0) AS clicks,
                COALESCE(SUM(CASE WHEN e.kind='dismiss' THEN 1 ELSE 0 END), 0) AS dismisses
           FROM ans_ad_campaigns c
           LEFT JOIN ans_ad_events e ON e.campaign_id = c.id
                AND (? IS NULL OR date(e.received_at) >= date(?))
          GROUP BY c.id
          ORDER BY c.enabled DESC, c.weight DESC, c.id ASC`,
      ).all(since, since);
      if (rows.length === 0) {
        console.log('（尚无 campaign）');
        return;
      }
      console.log(`统计${since ? `（自 ${since} 起）` : '（全量）'}：campaign | 曝光 | 点击 | 关闭 | CTR（点击/曝光；无曝光记 0，样本=0）`);
      for (const r of rows) {
        const imp = Number(r.impressions) || 0;
        const clk = Number(r.clicks) || 0;
        const ctr = imp > 0 ? `${((clk / imp) * 100).toFixed(2)}%` : '0（样本=0）';
        console.log(`${r.id}${r.enabled ? '' : '（已暂停）'} ${r.title} | ${imp} | ${clk} | ${Number(r.dismisses) || 0} | ${ctr}`);
      }
      return;
    }
    fail(`未知子命令：${cmd}（用 help 查看用法）`);
  } finally {
    db.close();
  }
}

main();
