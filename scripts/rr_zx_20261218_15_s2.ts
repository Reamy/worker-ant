/**
 * zx_20261218_15 S2 受控复跑 —— `site/ads.json` + `_headers` + 发布脚本 + D1 SQL + 维护指引。
 * 判据：静态文件可解析且可被桌面清洗器接受；缓存头 no-cache；SQL 表结构；脚本 add/pause/resume/validate
 * 真读写临时文件、非法 URL 拒绝且不落盘；文档含所有者更新/D1 绑定/看数指引。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { sanitizeFeedCampaigns } from '../apps/worker-ant-desktop/src/main/core/ads/ad-feed.js';

let pass = 0; let fail = 0;
function ok(cond: boolean, label: string, detail?: string): void {
  if (cond) { pass++; console.log(`  PASS ${label}${detail ? ` — ${detail}` : ''}`); }
  else { fail++; console.error(`  FAIL ${label}${detail ? ` — ${detail}` : ''}`); }
}
const root = path.join(__dirname, '..');
const read = (rel: string): string => fs.readFileSync(path.join(root, rel), 'utf-8');

console.log('\n【F】site/ads.json 与静态头/SQL');
const ads = JSON.parse(read('site/ads.json')) as { version?: unknown; enabled?: unknown; campaigns?: unknown };
ok(ads.version === 1 && ads.enabled === true && Array.isArray(ads.campaigns), 'F-1 site/ads.json 顶层形状正确（version 1 / enabled true / campaigns 数组）');
const initialCampaigns = ads.campaigns as unknown[];
ok(sanitizeFeedCampaigns(initialCampaigns).length === initialCampaigns.length, `F-2 site/ads.json 当前全部条目被桌面清洗器接受（${initialCampaigns.length} 条）`);
const headers = read('site/_headers');
ok(/\/ads\.json[\s\S]{0,80}Cache-Control:\s*no-cache/.test(headers), 'F-3 _headers 给 /ads.json 配 no-cache');
const sql = read('scripts/ads-events-d1.sql');
ok(/CREATE TABLE IF NOT EXISTS ad_events/.test(sql) && /event_id TEXT PRIMARY KEY/.test(sql) && /kind IN \('impression', 'click', 'dismiss'\)/.test(sql),
  'F-4 D1 建表 SQL 含主键与 kind 约束');
ok(/CREATE INDEX IF NOT EXISTS idx_ad_events_campaign/.test(sql), 'F-5 D1 索引在册');

console.log('\n【S】ads-publish.mjs 真读写');
const tmp = path.join(os.tmpdir(), `ads-publish-rr-${Date.now()}.json`);
fs.writeFileSync(tmp, read('site/ads.json'));
const initCount = initialCampaigns.length;
const countOf = () => (JSON.parse(fs.readFileSync(tmp, 'utf8')) as { campaigns: Array<Record<string, unknown>> }).campaigns.length;
const run = (...args: string[]) => spawnSync(process.execPath, [path.join(root, 'scripts/ads-publish.mjs'), '--file', tmp, ...args], { encoding: 'utf8' });
try {
  let r = run('validate');
  ok(r.status === 0 && r.stdout.includes(`校验通过：${initCount} 条`), `S-1 validate 当前列表通过（${initCount} 条）`);
  r = run('add', '--title', '测试广告', '--body', '一句说明', '--cta', '了解', '--url', 'https://example.com/aff?code=1', '--surfaces', 'idle_card', '--weight', '3', '--id', 't-1');
  ok(r.status === 0 && countOf() === initCount + 1, 'S-2 add 写入 1 条');
  const c = (JSON.parse(fs.readFileSync(tmp, 'utf8')) as { campaigns: Array<Record<string, unknown>> }).campaigns.find((x) => x.id === 't-1')!;
  ok(c.id === 't-1' && c.weight === 3 && c.surfaces === 'idle_card' && c.target_url.includes('code=1'), 'S-3 字段落盘正确');
  ok(sanitizeFeedCampaigns([c]).length === 1, 'S-4 脚本产出的条目可被桌面清洗器接受');
  r = run('pause', 't-1');
  ok(r.status === 0 && (JSON.parse(fs.readFileSync(tmp, 'utf8')) as { campaigns: Array<Record<string, unknown>> }).campaigns.find((x) => x.id === 't-1')!.enabled === false, 'S-5 pause 写 enabled=false');
  ok(sanitizeFeedCampaigns((JSON.parse(fs.readFileSync(tmp, 'utf8')) as { campaigns: unknown[] }).campaigns).length === initCount, 'S-6 暂停条目被桌面清洗器跳过（其余原样）');
  r = run('resume', 't-1');
  ok(r.status === 0 && (JSON.parse(fs.readFileSync(tmp, 'utf8')) as { campaigns: Array<Record<string, unknown>> }).campaigns.find((x) => x.id === 't-1')!.enabled === true, 'S-7 resume 写 enabled=true');
  const before = fs.readFileSync(tmp, 'utf8');
  r = run('add', '--title', '坏链', '--url', 'http://insecure.example');
  ok(r.status !== 0 && r.stderr.includes('target_url'), 'S-8 http 链接被拒并报原因');
  ok(fs.readFileSync(tmp, 'utf8') === before, 'S-9 校验失败不落盘（文件原样）');
  r = run('add', '--title', '重复', '--url', 'https://example.com', '--id', 't-1');
  ok(r.status !== 0 && r.stderr.includes('重复'), 'S-10 重复 id 被拒');
  r = run('list');
  ok(r.status === 0 && r.stdout.includes('t-1') && r.stdout.includes('测试广告'), 'S-11 list 可读');
  // 坏 JSON 文件
  fs.writeFileSync(tmp, '{bad json');
  r = run('validate');
  ok(r.status !== 0 && r.stderr.includes('不是合法 JSON'), 'S-12 坏 JSON 如实报错');
  // 超大文案
  fs.writeFileSync(tmp, JSON.stringify({ version: 1, enabled: true, campaigns: [{ id: 'x', title: '长'.repeat(61), target_url: 'https://e.com' }] }));
  r = run('validate');
  ok(r.status !== 0 && r.stderr.includes('title'), 'S-13 title 超 60 字被拒');
} finally {
  try { fs.unlinkSync(tmp); } catch { /* ignore */ }
}

console.log('\n【D】文档指引齐全');
const doc = read('docs/ads-monetization.md');
ok(doc.includes('## 8. 静态下发与统一统计') && doc.includes('workerant.cn/ads.json') && doc.includes('raw.githubusercontent.com/Reamy/worker-ant/main/site/ads.json'),
  'D-1 文档含静态源 URL 与章节');
ok(doc.includes('npx wrangler d1 create worker-ant-ads') && doc.includes('ADS_DB') && doc.includes('scripts/ads-events-d1.sql') && doc.includes('ads-publish.mjs deploy'),
  'D-2 文档含 D1 创建/绑定/建表/部署步骤');
ok(doc.includes('ads-publish.mjs stats') && doc.includes('ADS_DB_UNBOUND'), 'D-3 文档含看数与未绑定排查');
ok(read('site/README.md').includes('ads.json') && read('site/README.md').includes('docs/ads-monetization.md'), 'D-4 site/README 同步说明');

console.log(`\n[rr_zx_20261218_15_s2] ${pass} passed, ${fail} failed`);
if (fail > 0) process.exit(1);
