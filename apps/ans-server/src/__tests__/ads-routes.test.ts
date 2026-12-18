/**
 * zx_20261218_14 S1：**ANS 自营广告源**路由判据。
 *
 * 两条腿（缺一即假绿）：
 *   ① 真跑：生产 `initDatabase(':memory:')` 建表 + 真 `hmacAuth` 签名 → feed 过滤/排序/总开关、
 *      events 幂等/批量上限/未知 campaign ignored/非法字段 invalid、未签名 401；
 *   ② 接线：`index.ts` 的 `hmacApi` 组里确实 `.use(adsRoutes(db))`，且不在公开组。
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import Database from 'better-sqlite3';
import { readFileSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Elysia } from 'elysia';
import { initDatabase } from '../db/schema.js';
import { hmacAuth } from '../utils/security.js';
import { adsRoutes, resolveAdFeed, recordAdEvents, isSafeAdTargetUrl } from '../routes/ads.js';
import { handleRouteError } from '../utils/error-handler.js';
import { createHmacSignature } from '@worker-ant/ans-client';

const DEV_KEY = 'dev-key';
const DEV_SECRET = 'dev-secret';
const NOW = Date.parse('2026-12-18T12:00:00.000Z');

type Handle = { handle(r: Request): Response | Promise<Response> };

describe('zx_20261218_14 S1 ANS 广告源', () => {
  let db: Database.Database;
  let app: Handle;
  const prevApiKeys = process.env.ANS_API_KEYS;

  beforeAll(() => {
    db = initDatabase(':memory:');
    process.env.ANS_API_KEYS = `${DEV_KEY}:${DEV_SECRET}`;
    app = new Elysia().onError(handleRouteError).use(hmacAuth(db)).use(adsRoutes(db)) as unknown as Handle;
  });

  afterAll(() => {
    if (prevApiKeys === undefined) delete process.env.ANS_API_KEYS;
    else process.env.ANS_API_KEYS = prevApiKeys;
    db.close();
  });

  beforeEach(() => {
    db.exec('DELETE FROM ans_ad_campaigns; DELETE FROM ans_ad_events; DELETE FROM ans_ads_settings;');
  });

  const headers = (bodyText = ''): Record<string, string> => {
    const ts = String(Date.now());
    return {
      'content-type': 'application/json',
      'x-api-key': DEV_KEY,
      'x-timestamp': ts,
      'x-signature': createHmacSignature(DEV_SECRET, ts, bodyText),
    };
  };

  const call = async (
    method: string,
    path: string,
    bodyText?: string,
    withAuth = true,
  ): Promise<{ status: number; text: string; json: () => Promise<unknown> }> => {
    const r = await app.handle(
      new Request(`http://localhost${path}`, {
        method,
        headers: withAuth ? headers(bodyText ?? '') : { 'content-type': 'application/json' },
        ...(bodyText === undefined ? {} : { body: bodyText }),
      }),
    );
    const text = await r.text();
    return { status: r.status, text, json: async () => JSON.parse(text) as unknown };
  };

  const insertCampaign = (
    o: Partial<{
      id: string;
      title: string;
      body: string;
      cta_label: string;
      target_url: string;
      weight: number;
      surfaces: string;
      starts_at: string | null;
      ends_at: string | null;
      enabled: number;
    }> = {},
  ): void => {
    db.prepare(
      `INSERT INTO ans_ad_campaigns (id, title, body, cta_label, target_url, weight, surfaces, starts_at, ends_at, enabled)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      o.id ?? 'c1',
      o.title ?? '赞助标题',
      o.body ?? '一句话说明',
      o.cta_label ?? '了解',
      o.target_url ?? 'https://example.com/ad',
      o.weight ?? 1,
      o.surfaces ?? '',
      o.starts_at ?? null,
      o.ends_at ?? null,
      o.enabled ?? 1,
    );
  };

  it('URL 白名单：仅 https、无凭据、有界', () => {
    expect(isSafeAdTargetUrl('https://example.com/a?b=1')).toBe(true);
    expect(isSafeAdTargetUrl('http://example.com')).toBe(false);
    expect(isSafeAdTargetUrl('javascript:alert(1)')).toBe(false);
    expect(isSafeAdTargetUrl('file:///etc/passwd')).toBe(false);
    expect(isSafeAdTargetUrl('data:text/html,hi')).toBe(false);
    expect(isSafeAdTargetUrl('https://user:pass@example.com')).toBe(false);
    expect(isSafeAdTargetUrl('https://example.com/' + 'a'.repeat(500))).toBe(false);
  });

  it('feed 过滤：停用 / 窗口外 / 位不匹配 / 非法行被跳过并计 invalid；排序 weight DESC', () => {
    insertCampaign({ id: 'a', weight: 1, title: '低权重' });
    insertCampaign({ id: 'b', weight: 5, title: '高权重' });
    insertCampaign({ id: 'off', enabled: 0, weight: 99 });
    insertCampaign({ id: 'future', starts_at: '2030-01-01T00:00:00Z', weight: 99 });
    insertCampaign({ id: 'past', ends_at: '2020-01-01T00:00:00Z', weight: 99 });
    insertCampaign({ id: 'other', surfaces: 'long_task_card', weight: 99 });
    insertCampaign({ id: 'mine', surfaces: 'idle_card,long_task_card', weight: 2 });
    insertCampaign({ id: 'badurl', target_url: 'http://insecure.example', weight: 99 });
    insertCampaign({ id: 'toolong', title: '长'.repeat(61), weight: 99 });
    const r = resolveAdFeed(db, 'idle_card', NOW);
    expect(r.enabled).toBe(true);
    expect(r.campaigns.map((c) => c.id)).toEqual(['b', 'mine', 'a']);
    expect(r.invalid).toBe(2);
    // 不按位过滤（空串）⇒ 位不匹配那条也在
    expect(resolveAdFeed(db, '', NOW).campaigns.map((c) => c.id)).toContain('other');
    // 逗号位集合：请求两用位 ⇒ 命中任一即回
    expect(resolveAdFeed(db, 'idle_card,long_task_card', NOW).campaigns.map((c) => c.id)).toEqual([
      'other',
      'b',
      'mine',
      'a',
    ]);
  });

  it('feed 最多 20 条；全局总开关关掉 ⇒ 空 + enabled=false', () => {
    for (let i = 0; i < 25; i++) insertCampaign({ id: `c${String(i).padStart(2, '0')}`, weight: i + 1 });
    expect(resolveAdFeed(db, '', NOW).campaigns.length).toBe(20);
    db.prepare('INSERT INTO ans_ads_settings (key, value) VALUES (?, ?)').run('ads.enabled', '0');
    const off = resolveAdFeed(db, '', NOW);
    expect(off.enabled).toBe(false);
    expect(off.campaigns).toEqual([]);
  });

  it('events 幂等与分类：accepted / ignored（未知 campaign 或重复）/ invalid（枚举/时间/形状）', () => {
    insertCampaign({ id: 'c1' });
    const ev = (over: Record<string, unknown> = {}) => ({
      event_id: 'e1',
      campaign_id: 'c1',
      surface: 'idle_card',
      kind: 'impression',
      occurred_at: '2026-12-18T11:59:00.000Z',
      ...over,
    });
    const first = recordAdEvents(db, 'dev-key1', [ev(), ev({ event_id: 'e2', kind: 'click' })], NOW);
    expect(first).toEqual({ accepted: 2, ignored: 0, invalid: 0 });
    // 重复 event_id ⇒ ignored
    const dup = recordAdEvents(db, 'dev-key1', [ev()], NOW);
    expect(dup).toEqual({ accepted: 0, ignored: 1, invalid: 0 });
    // 未知 campaign ⇒ ignored
    const unknown = recordAdEvents(db, 'dev-key1', [ev({ event_id: 'e3', campaign_id: 'ghost' })], NOW);
    expect(unknown).toEqual({ accepted: 0, ignored: 1, invalid: 0 });
    // 非法 kind / 未来时间 / 非数组项 ⇒ invalid
    const bad = recordAdEvents(
      db,
      'dev-key1',
      [
        ev({ event_id: 'e4', kind: 'view' }),
        ev({ event_id: 'e5', occurred_at: '2030-01-01T00:00:00.000Z' }),
        'not-object',
      ],
      NOW,
    );
    expect(bad).toEqual({ accepted: 0, ignored: 0, invalid: 3 });
    const row = db.prepare("SELECT key_prefix FROM ans_ad_events WHERE event_id = 'e1'").get() as {
      key_prefix: string;
    };
    expect(row.key_prefix).toBe('dev-key1');
    const cnt = db.prepare('SELECT COUNT(*) AS n FROM ans_ad_events').get() as { n: number };
    expect(cnt.n).toBe(2);
  });

  it('HTTP：签名可读 feed / 记事件；未签名 401；批量 >50 400；非法 surface 400', async () => {
    insertCampaign({ id: 'c1', title: '赞助测试' });
    const feed = await call('GET', '/api/v1/ads/feed?surface=idle_card');
    expect(feed.status).toBe(200);
    const fj = (await feed.json()) as { data: { enabled: boolean; campaigns: Array<{ id: string }> } };
    expect(fj.data.enabled).toBe(true);
    expect(fj.data.campaigns.map((c) => c.id)).toEqual(['c1']);

    const unauth = await call('GET', '/api/v1/ads/feed', undefined, false);
    expect(unauth.status).toBe(401);

    const badSurface = await call('GET', '/api/v1/ads/feed?surface=BAD%20SPACE');
    expect(badSurface.status).toBe(400);

    const nowIso = new Date(Date.now() - 60_000).toISOString();
    const bodyText = JSON.stringify({
      events: [{ event_id: 'ev-1', campaign_id: 'c1', surface: 'idle_card', kind: 'impression', occurred_at: nowIso }],
    });
    const post = await call('POST', '/api/v1/ads/events', bodyText);
    expect(post.status).toBe(200);
    const pj = (await post.json()) as { data: { accepted: number; ignored: number; invalid: number } };
    expect(pj.data.accepted).toBe(1);

    const tooMany = JSON.stringify({
      events: Array.from({ length: 51 }, (_, i) => ({
        event_id: `e-${i}`,
        campaign_id: 'c1',
        surface: 'idle_card',
        kind: 'impression',
        occurred_at: nowIso,
      })),
    });
    const boom = await call('POST', '/api/v1/ads/events', tooMany);
    expect(boom.status).toBe(400);
  });

  it('接线：index.ts 的 hmacApi 组挂了 adsRoutes，公开组未挂', () => {
    const here = dirname(fileURLToPath(import.meta.url));
    const src = readFileSync(resolve(here, '../index.ts'), 'utf8');
    expect(src).toContain("import { adsRoutes } from './routes/ads.js'");
    expect(src).toContain('.use(adsRoutes(db))');
    const idxHmac = src.indexOf('const hmacApi');
    const idxPublic = src.indexOf('// 公开路由（无需HMAC认证）');
    const idxUse = src.indexOf('.use(adsRoutes(db))');
    expect(idxHmac).toBeGreaterThan(-1);
    expect(idxUse).toBeGreaterThan(idxHmac);
    expect(idxUse).toBeLessThan(idxPublic);
  });
});
