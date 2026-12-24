/**
 * zx_20261222_4 B3（G4）：**推广发布账本 / 周账**最小闭环（零 electron 依赖，rr 可直跑）。
 *
 * 存储：`<dataDir>/promotion/ledger.jsonl`（每次发布一行）与 `<dataDir>/promotion/weeks.jsonl`
 *   （每周 `next_focus` 追加行，读取取该周最后一条 = 后写覆盖前写语义）。
 * 纪律：
 *   ① 未采集的 reads/interactions/leads 存 null，汇总时返回 null + `*_reported` 计数，**不补 0**；
 *   ② 日期按 UTC（published_at ISO / week_start YYYY-MM-DD，周一为一周起点）；
 *   ③ 所有写盘失败返回 `{ ok:false, error }`，不抛；不写任何密钥/账号/正文。
 */
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';

export const PROMOTION_PLATFORM_IDS = ['toutiao', 'wechat', 'zhihu', 'juejin', 'jike', 'baijiahao', 'other'] as const;
export type PromotionPlatform = (typeof PROMOTION_PLATFORM_IDS)[number];

export const PROMOTION_PLATFORM_LABELS: Record<PromotionPlatform, string> = {
  toutiao: '头条号',
  wechat: '微信公众号',
  zhihu: '知乎',
  juejin: '掘金',
  jike: '即刻',
  baijiahao: '百家号',
  other: '其它',
};

const PLATFORM_ALIASES: Record<string, PromotionPlatform> = {
  toutiao: 'toutiao', 头条: 'toutiao', 头条号: 'toutiao',
  wechat: 'wechat', weixin: 'wechat', 公众号: 'wechat', 微信公众号: 'wechat', 微信订阅号: 'wechat',
  zhihu: 'zhihu', 知乎: 'zhihu',
  juejin: 'juejin', 掘金: 'juejin',
  jike: 'jike', okjike: 'jike', 即刻: 'jike',
  baijiahao: 'baijiahao', 百家号: 'baijiahao',
  other: 'other', 其它: 'other', 其他: 'other',
};

export function normalizePromotionPlatform(raw: unknown): PromotionPlatform | null {
  const k = String(raw ?? '').trim().toLowerCase();
  if (!k) return null;
  if (Object.prototype.hasOwnProperty.call(PLATFORM_ALIASES, k)) return PLATFORM_ALIASES[k]!;
  const hit = Object.entries(PLATFORM_ALIASES).find(([alias]) => alias.toLowerCase() === k);
  return hit ? hit[1] : null;
}

export interface PromotionPostInput {
  platform: string;
  title: string;
  url: string;
  published_at?: string | null;
  screenshot_path?: string | null;
  reads?: number | null;
  interactions?: number | null;
  leads?: number | null;
  /** zx_20261223_3 B2：形态（微头条/图文/长文/回答/专栏/短帖/评论区更新…≤40 字） */
  form?: string | null;
  /** zx_20261223_3 B2：付费数（非负整数；未采集留空 null） */
  paid?: number | null;
  /** zx_20261223_3 B2：高频问题 Top 3（字符串数组 ≤3 项，各 ≤80 字；未采集留空 null） */
  faq_top3?: string[] | null;
  note?: string | null;
}

export interface NormalizedPromotionPostInput {
  platform: PromotionPlatform;
  title: string;
  url: string;
  /** null = 未填，由 append 用当前时刻（UTC ISO）补齐 */
  published_at: string | null;
  screenshot_path: string | null;
  reads: number | null;
  interactions: number | null;
  leads: number | null;
  form: string | null;
  paid: number | null;
  faq_top3: string[] | null;
  note: string;
}

export interface PromotionPost {
  id: string;
  platform: PromotionPlatform;
  title: string;
  url: string;
  published_at: string;
  screenshot_path: string | null;
  reads: number | null;
  interactions: number | null;
  leads: number | null;
  /** zx_20261223_3 B2（旧行可能缺省 → 读时按 null 处理） */
  form?: string | null;
  paid?: number | null;
  faq_top3?: string[] | null;
  note: string;
  created_at: string;
  /** zx_20261224_1：最近一次指标回写时刻（UTC ISO；旧行可能缺省） */
  metrics_at?: string | null;
}

export type ValidatePostResult =
  | { ok: true; value: NormalizedPromotionPostInput }
  | { ok: false; error: string };

function optMetric(input: unknown, name: string): { ok: true; value: number | null } | { ok: false; error: string } {
  if (input === undefined || input === null || input === '') return { ok: true, value: null };
  const n = typeof input === 'number' ? input : Number(input);
  if (!Number.isFinite(n) || !Number.isInteger(n) || n < 0 || n > 1_000_000_000) {
    return { ok: false, error: `${name} 必须是非负整数（未采集请留空，不补 0）` };
  }
  return { ok: true, value: n };
}

function optText(input: unknown, name: string, max: number): { ok: true; value: string | null } | { ok: false; error: string } {
  if (input === undefined || input === null || input === '') return { ok: true, value: null };
  if (typeof input !== 'string') return { ok: false, error: `${name} 必须是字符串` };
  const v = input.trim();
  if (v.length > max) return { ok: false, error: `${name} 超过 ${max} 字符` };
  return { ok: true, value: v || null };
}

/** zx_20261223_3 B2：高频问题 Top 3——接受字符串数组或换行/分号分隔字符串；空项剔除；最多 3 项、每项 ≤80 字。 */
function optFaqTop3(input: unknown): { ok: true; value: string[] | null } | { ok: false; error: string } {
  if (input === undefined || input === null || input === '') return { ok: true, value: null };
  let arr: unknown[];
  if (Array.isArray(input)) arr = input;
  else if (typeof input === 'string') arr = input.split(/[\n；;]+/);
  else return { ok: false, error: 'faq_top3 必须是字符串数组（最多 3 项）' };
  const items: string[] = [];
  for (const it of arr) {
    if (typeof it !== 'string') return { ok: false, error: 'faq_top3 每项必须是字符串' };
    const t = it.trim();
    if (!t) continue;
    if (t.length > 80) return { ok: false, error: 'faq_top3 每项超过 80 字符' };
    items.push(t);
    if (items.length > 3) return { ok: false, error: 'faq_top3 最多 3 项' };
  }
  return { ok: true, value: items.length > 0 ? items : null };
}

export function validatePromotionPostInput(input: unknown): ValidatePostResult {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return { ok: false, error: '入参必须是对象' };
  const o = input as Record<string, unknown>;
  const platform = normalizePromotionPlatform(o.platform);
  if (!platform) return { ok: false, error: `platform 非法（允许：${PROMOTION_PLATFORM_IDS.join(' / ')} 或对应中文名）` };
  const title = typeof o.title === 'string' ? o.title.trim() : '';
  if (!title) return { ok: false, error: 'title 必填' };
  if (title.length > 200) return { ok: false, error: 'title 超过 200 字符' };
  const rawUrl = typeof o.url === 'string' ? o.url.trim() : '';
  let url = '';
  try {
    const u = new URL(rawUrl);
    if (u.protocol !== 'https:') return { ok: false, error: 'url 只允许 https' };
    if (!u.hostname || u.username || u.password) return { ok: false, error: 'url 非法（不接受凭据或空主机）' };
    if (rawUrl.length > 1000) return { ok: false, error: 'url 超过 1000 字符' };
    url = u.toString();
  } catch {
    return { ok: false, error: 'url 不是合法 URL' };
  }
  let publishedAt: string | null = null;
  if (o.published_at !== undefined && o.published_at !== null && o.published_at !== '') {
    if (typeof o.published_at !== 'string') return { ok: false, error: 'published_at 必须是 ISO 时间字符串' };
    const d = new Date(o.published_at);
    if (!Number.isFinite(d.getTime())) return { ok: false, error: 'published_at 不是合法时间' };
    publishedAt = d.toISOString();
  }
  const shot = optText(o.screenshot_path, 'screenshot_path', 500);
  if (!shot.ok) return shot;
  const note = optText(o.note, 'note', 500);
  if (!note.ok) return note;
  const reads = optMetric(o.reads, 'reads');
  if (!reads.ok) return reads;
  const interactions = optMetric(o.interactions, 'interactions');
  if (!interactions.ok) return interactions;
  const leads = optMetric(o.leads, 'leads');
  if (!leads.ok) return leads;
  const form = optText(o.form, 'form', 40);
  if (!form.ok) return form;
  const paid = optMetric(o.paid, 'paid');
  if (!paid.ok) return paid;
  const faq = optFaqTop3(o.faq_top3);
  if (!faq.ok) return faq;
  return {
    ok: true,
    value: {
      platform, title, url, published_at: publishedAt,
      screenshot_path: shot.value, reads: reads.value, interactions: interactions.value, leads: leads.value,
      form: form.value, paid: paid.value, faq_top3: faq.value,
      note: note.value ?? '',
    },
  };
}

export function promotionDir(dataDir: string): string {
  return path.join(String(dataDir ?? ''), 'promotion');
}
export function promotionLedgerPath(dataDir: string): string {
  return path.join(promotionDir(dataDir), 'ledger.jsonl');
}
export function promotionWeeksPath(dataDir: string): string {
  return path.join(promotionDir(dataDir), 'weeks.jsonl');
}

export type AppendPostResult = { ok: true; post: PromotionPost } | { ok: false; error: string };

export function appendPromotionPost(
  dataDir: string,
  input: unknown,
  opts: { now?: () => Date; id?: () => string } = {},
): AppendPostResult {
  if (!String(dataDir ?? '').trim()) return { ok: false, error: '数据目录不可用，无法写推广账本' };
  const v = validatePromotionPostInput(input);
  if (!v.ok) return v;
  const now = opts.now ?? (() => new Date());
  const createdAt = now().toISOString();
  const post: PromotionPost = {
    id: `promo-${(opts.id ?? randomUUID)()}`,
    platform: v.value.platform,
    title: v.value.title,
    url: v.value.url,
    published_at: v.value.published_at ?? createdAt,
    screenshot_path: v.value.screenshot_path,
    reads: v.value.reads,
    interactions: v.value.interactions,
    leads: v.value.leads,
    form: v.value.form,
    paid: v.value.paid,
    faq_top3: v.value.faq_top3,
    note: v.value.note,
    created_at: createdAt,
  };
  try {
    fs.mkdirSync(promotionDir(dataDir), { recursive: true });
    fs.appendFileSync(promotionLedgerPath(dataDir), `${JSON.stringify(post)}\n`, 'utf-8');
    return { ok: true, post };
  } catch (e) {
    return { ok: false, error: `写推广账本失败：${(e as Error).message}` };
  }
}

export type ListPostsResult = { ok: true; posts: PromotionPost[]; bad_lines: number } | { ok: false; error: string };

/** zx_20261224_1：发布后指标回写入参（按 id 或 url 定位一条已登记帖子；禁止改发布身份字段）。 */
export interface UpdatePromotionPostInput {
  id?: string;
  url?: string;
  reads?: number | null;
  interactions?: number | null;
  leads?: number | null;
  paid?: number | null;
  faq_top3?: string[] | null;
  note?: string | null;
  screenshot_path?: string | null;
  form?: string | null;
}

export type UpdatePostResult =
  | { ok: true; post: PromotionPost; updated_fields: string[]; metrics_at: string }
  | { ok: false; error: string };

const UPDATABLE_FIELDS = ['reads', 'interactions', 'leads', 'paid', 'faq_top3', 'note', 'screenshot_path', 'form'] as const;
/** 不允许经 update 改写的发布身份/时间字段（防止把已发布记录改成另一条）。 */
const IMMUTABLE_FIELDS = ['platform', 'title', 'url', 'published_at', 'created_at'] as const;

function normalizeHttpsUrl(raw: unknown): { ok: true; url: string } | { ok: false; error: string } {
  if (typeof raw !== 'string') return { ok: false, error: 'url 必须是字符串' };
  const t = raw.trim();
  if (!t) return { ok: false, error: 'url 不能为空' };
  try {
    const u = new URL(t);
    if (u.protocol !== 'https:') return { ok: false, error: 'url 只允许 https' };
    if (!u.hostname || u.username || u.password) return { ok: false, error: 'url 非法（不接受凭据或空主机）' };
    if (t.length > 1000) return { ok: false, error: 'url 超过 1000 字符' };
    return { ok: true, url: u.toString() };
  } catch {
    return { ok: false, error: 'url 不是合法 URL' };
  }
}

/**
 * zx_20261224_1：按 id 或 url 回写已发布帖子的指标/备注（不新增行，避免周账虚增发布数）。
 * 纪律：① 定位二选一（id 或规范化后的 https url）；② 禁止改 platform/title/url/published_at/created_at；
 * ③ 至少一个可更新字段；未传字段不动；显式 null/空串表示“未采集”；④ 账本含坏行时拒绝改写（防丢行）；
 * ⑤ 临时文件 + rename 原子替换；不抛，全部返回 { ok:false, error }。
 */
export function updatePromotionPost(
  dataDir: string,
  input: unknown,
  opts: { now?: () => Date } = {},
): UpdatePostResult {
  if (!String(dataDir ?? '').trim()) return { ok: false, error: '数据目录不可用，无法读写推广账本' };
  if (!input || typeof input !== 'object' || Array.isArray(input)) return { ok: false, error: '入参必须是对象' };
  const o = input as Record<string, unknown>;
  for (const f of IMMUTABLE_FIELDS) {
    if (Object.prototype.hasOwnProperty.call(o, f) && o[f] !== undefined && f !== 'url') {
      return { ok: false, error: `不允许修改字段：${f}` };
    }
  }
  const rawId = typeof o.id === 'string' ? o.id.trim() : '';
  const hasId = !!rawId;
  const hasUrl = typeof o.url === 'string' && o.url.trim().length > 0;
  if (hasId === hasUrl) return { ok: false, error: '必须且只能提供 id 或 url 之一作为定位条件' };
  let matchUrl: string | null = null;
  if (hasUrl) {
    const norm = normalizeHttpsUrl(o.url);
    if (!norm.ok) return norm;
    matchUrl = norm.url;
  }
  const provided = UPDATABLE_FIELDS.filter((f) => Object.prototype.hasOwnProperty.call(o, f) && o[f] !== undefined);
  if (provided.length === 0) return { ok: false, error: `没有可更新字段（允许：${UPDATABLE_FIELDS.join(' / ')}）` };

  const patch: Partial<PromotionPost> = {};
  const updatedFields: string[] = [];
  for (const f of provided) {
    const val = o[f];
    if (f === 'reads' || f === 'interactions' || f === 'leads' || f === 'paid') {
      const r = optMetric(val, f);
      if (!r.ok) return r;
      (patch as Record<string, unknown>)[f] = r.value;
    } else if (f === 'faq_top3') {
      const r = optFaqTop3(val);
      if (!r.ok) return r;
      patch.faq_top3 = r.value;
    } else if (f === 'form') {
      const r = optText(val, 'form', 40);
      if (!r.ok) return r;
      patch.form = r.value;
    } else if (f === 'note') {
      const r = optText(val, 'note', 500);
      if (!r.ok) return r;
      patch.note = r.value ?? '';
    } else if (f === 'screenshot_path') {
      const r = optText(val, 'screenshot_path', 500);
      if (!r.ok) return r;
      patch.screenshot_path = r.value;
    }
    updatedFields.push(f);
  }

  const ledgerPath = promotionLedgerPath(dataDir);
  let text = '';
  try {
    text = fs.readFileSync(ledgerPath, 'utf-8');
  } catch (e) {
    if ((e as NodeJS.ErrnoException)?.code === 'ENOENT') return { ok: false, error: '推广账本不存在（先 append 登记发布）' };
    return { ok: false, error: `读推广账本失败：${(e as Error).message}` };
  }
  const lines = text.split(/\r?\n/);
  const rows: PromotionPost[] = [];
  for (const line of lines) {
    const t = line.trim();
    if (!t) continue;
    try {
      rows.push(JSON.parse(t) as PromotionPost);
    } catch {
      return { ok: false, error: '账本含无法解析的行，拒绝改写（避免丢失数据）' };
    }
  }
  const matches = rows
    .map((p, i) => ({ p, i }))
    .filter(({ p }) => {
      if (!p || typeof p !== 'object') return false;
      if (hasId) return p.id === rawId;
      return p.url === matchUrl;
    });
  if (matches.length === 0) return { ok: false, error: hasId ? `未找到 id=${rawId} 的帖子` : `未找到 url=${matchUrl} 的帖子` };
  if (matches.length > 1) return { ok: false, error: `匹配到 ${matches.length} 条帖子，请改用 id 精确更新` };
  const hit = matches[0]!;
  const metricsAt = (opts.now ?? (() => new Date()))().toISOString();
  const updated: PromotionPost = { ...hit.p, ...patch, metrics_at: metricsAt };
  rows[hit.i] = updated;

  const tmpPath = `${ledgerPath}.tmp-${process.pid}-${Date.now()}`;
  try {
    fs.mkdirSync(promotionDir(dataDir), { recursive: true });
    fs.writeFileSync(tmpPath, `${rows.map((r) => JSON.stringify(r)).join('\n')}\n`, 'utf-8');
    fs.renameSync(tmpPath, ledgerPath);
  } catch (e) {
    try { fs.rmSync(tmpPath, { force: true }); } catch { /* ignore */ }
    return { ok: false, error: `写推广账本失败：${(e as Error).message}` };
  }
  return { ok: true, post: updated, updated_fields: updatedFields, metrics_at: metricsAt };
}

function readJsonl<T>(file: string): { ok: true; rows: T[]; bad_lines: number } | { ok: false; error: string } {
  let text = '';
  try {
    text = fs.readFileSync(file, 'utf-8');
  } catch (e) {
    if ((e as NodeJS.ErrnoException)?.code === 'ENOENT') return { ok: true, rows: [], bad_lines: 0 };
    return { ok: false, error: `读文件失败：${(e as Error).message}` };
  }
  const rows: T[] = [];
  let bad = 0;
  for (const line of text.split(/\r?\n/)) {
    const t = line.trim();
    if (!t) continue;
    try { rows.push(JSON.parse(t) as T); } catch { bad++; }
  }
  return { ok: true, rows, bad_lines: bad };
}

export function listPromotionPosts(
  dataDir: string,
  opts: { platform?: string; since?: string; until?: string; limit?: number } = {},
): ListPostsResult {
  if (!String(dataDir ?? '').trim()) return { ok: false, error: '数据目录不可用' };
  const r = readJsonl<PromotionPost>(promotionLedgerPath(dataDir));
  if (!r.ok) return r;
  const platformFilter = opts.platform ? normalizePromotionPlatform(opts.platform) : null;
  if (opts.platform && !platformFilter) return { ok: true, posts: [], bad_lines: r.bad_lines };
  const since = isIsoDate(opts.since) ? opts.since : null;
  const until = isIsoDate(opts.until) ? opts.until : null;
  let posts = r.rows.filter((p) => p && typeof p === 'object' && typeof p.published_at === 'string');
  if (platformFilter) posts = posts.filter((p) => normalizePromotionPlatform(p.platform) === platformFilter);
  if (since) posts = posts.filter((p) => p.published_at.slice(0, 10) >= since);
  if (until) posts = posts.filter((p) => p.published_at.slice(0, 10) <= until);
  posts.sort((a, b) => (a.published_at === b.published_at ? String(b.created_at).localeCompare(String(a.created_at)) : b.published_at.localeCompare(a.published_at)));
  const lim = Number.isFinite(opts.limit) ? Math.max(1, Math.min(5000, Math.floor(Number(opts.limit)))) : 100;
  return { ok: true, posts: posts.slice(0, lim), bad_lines: r.bad_lines };
}

export function isIsoDate(v: unknown): v is string {
  if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(v)) return false;
  const d = new Date(`${v}T00:00:00.000Z`);
  return Number.isFinite(d.getTime()) && d.toISOString().slice(0, 10) === v;
}

export function addDaysUtc(dateStr: string, days: number): string {
  const d = new Date(`${dateStr}T00:00:00.000Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/** UTC 周一（YYYY-MM-DD）；注入 now 以便 rr 不依赖墙钟。 */
export function promotionWeekStart(now: Date = new Date()): string {
  const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  const dow = d.getUTCDay(); // 0=Sun..6=Sat
  const diff = (dow + 6) % 7;
  d.setUTCDate(d.getUTCDate() - diff);
  return d.toISOString().slice(0, 10);
}

export function saveWeekFocus(
  dataDir: string,
  weekStart: string,
  nextFocus: string,
  opts: { now?: () => Date } = {},
): { ok: true; record: { week_start: string; next_focus: string; created_at: string } } | { ok: false; error: string } {
  if (!String(dataDir ?? '').trim()) return { ok: false, error: '数据目录不可用' };
  if (!isIsoDate(weekStart)) return { ok: false, error: 'week_start 必须是 YYYY-MM-DD（UTC 周一）' };
  const focus = String(nextFocus ?? '').trim();
  if (!focus) return { ok: false, error: 'next_focus 必填（下周只改哪一件事）' };
  if (focus.length > 500) return { ok: false, error: 'next_focus 超过 500 字符' };
  const record = { week_start: weekStart, next_focus: focus, created_at: (opts.now ?? (() => new Date()))().toISOString() };
  try {
    fs.mkdirSync(promotionDir(dataDir), { recursive: true });
    fs.appendFileSync(promotionWeeksPath(dataDir), `${JSON.stringify(record)}\n`, 'utf-8');
    return { ok: true, record };
  } catch (e) {
    return { ok: false, error: `写周账失败：${(e as Error).message}` };
  }
}

export function readWeekFocus(dataDir: string, weekStart: string): string | null {
  const r = readJsonl<{ week_start?: string; next_focus?: string }>(promotionWeeksPath(dataDir));
  if (!r.ok) return null;
  let hit: string | null = null;
  for (const row of r.rows) {
    if (row && row.week_start === weekStart && typeof row.next_focus === 'string' && row.next_focus.trim()) hit = row.next_focus.trim();
  }
  return hit;
}

export interface MetricAgg {
  posts: number;
  reads: number | null;
  reads_reported: number;
  interactions: number | null;
  interactions_reported: number;
  leads: number | null;
  leads_reported: number;
  /** zx_20261223_3 B2：付费数（未采集 null，不补 0） */
  paid: number | null;
  paid_reported: number;
}

export interface PromotionWeekSummary {
  week_start: string;
  week_end: string;
  totals: MetricAgg;
  by_platform: Array<MetricAgg & { platform: PromotionPlatform; label: string }>;
  top_posts: Array<{ platform: PromotionPlatform; label: string; title: string; url: string; published_at: string; reads: number | null }>;
  missing_metrics_posts: number;
  next_focus: string | null;
  markdown: string;
  /** 周账 Markdown 落盘路径（buildWeekReport 写入 <dataDir>/promotion/weekly/<week_start>.md）。 */
  markdown_path?: string;
}

function emptyAgg(posts = 0): MetricAgg {
  return { posts, reads: null, reads_reported: 0, interactions: null, interactions_reported: 0, leads: null, leads_reported: 0, paid: null, paid_reported: 0 };
}
function addAgg(agg: MetricAgg, post: PromotionPost): void {
  agg.posts++;
  if (typeof post.reads === 'number') { agg.reads = (agg.reads ?? 0) + post.reads; agg.reads_reported++; }
  if (typeof post.interactions === 'number') { agg.interactions = (agg.interactions ?? 0) + post.interactions; agg.interactions_reported++; }
  if (typeof post.leads === 'number') { agg.leads = (agg.leads ?? 0) + post.leads; agg.leads_reported++; }
  if (typeof post.paid === 'number') { agg.paid = (agg.paid ?? 0) + post.paid; agg.paid_reported++; }
}

const fmt = (v: number | null, reported: number): string => (v === null ? '无数据' : `${v}（已报 ${reported} 条）`);

export function summarizePromotionWeek(posts: PromotionPost[], weekStart: string, nextFocus: string | null): PromotionWeekSummary {
  const week_end = addDaysUtc(weekStart, 6);
  const inWeek = (Array.isArray(posts) ? posts : []).filter((p) => {
    const d = typeof p?.published_at === 'string' ? p.published_at.slice(0, 10) : '';
    return d >= weekStart && d <= week_end;
  });
  const totals = emptyAgg();
  const byPlatform = new Map<PromotionPlatform, MetricAgg>();
  for (const p of inWeek) {
    const platform = normalizePromotionPlatform(p.platform) ?? 'other';
    addAgg(totals, p);
    const agg = byPlatform.get(platform) ?? emptyAgg();
    addAgg(agg, p);
    byPlatform.set(platform, agg);
  }
  const by_platform = [...byPlatform.entries()]
    .map(([platform, agg]) => ({ platform, label: PROMOTION_PLATFORM_LABELS[platform], ...agg }))
    .sort((a, b) => b.posts - a.posts || b.reads_reported - a.reads_reported || a.platform.localeCompare(b.platform));
  const top_posts = [...inWeek]
    .sort((a, b) => {
      const ar = typeof a.reads === 'number' ? a.reads : -1;
      const br = typeof b.reads === 'number' ? b.reads : -1;
      return br - ar || String(b.published_at).localeCompare(String(a.published_at));
    })
    .slice(0, 5)
    .map((p) => ({
      platform: normalizePromotionPlatform(p.platform) ?? 'other',
      label: PROMOTION_PLATFORM_LABELS[normalizePromotionPlatform(p.platform) ?? 'other'],
      title: String(p.title ?? ''),
      url: String(p.url ?? ''),
      published_at: String(p.published_at ?? ''),
      reads: typeof p.reads === 'number' ? p.reads : null,
    }));
  const missing_metrics_posts = inWeek.filter((p) => typeof p.reads !== 'number' || typeof p.interactions !== 'number' || typeof p.leads !== 'number').length;

  const lines: string[] = [];
  lines.push(`# 推广周账（${weekStart} ~ ${week_end} UTC）`);
  lines.push('');
  lines.push(`- 发布数：${totals.posts}`);
  lines.push(`- 阅读 / 曝光：${fmt(totals.reads, totals.reads_reported)}`);
  lines.push(`- 互动 / 评论：${fmt(totals.interactions, totals.interactions_reported)}`);
  lines.push(`- 报名 / 线索：${fmt(totals.leads, totals.leads_reported)}`);
  lines.push(`- 付费：${fmt(totals.paid, totals.paid_reported)}`);
  lines.push(`- 指标缺报的发布数：${missing_metrics_posts}（缺报≠0，未采集不补 0）`);
  lines.push('');
  lines.push('| 平台 | 发布 | 阅读/曝光 | 互动/评论 | 报名/线索 | 付费 |');
  lines.push('| --- | --- | --- | --- | --- | --- |');
  for (const p of by_platform) {
    lines.push(`| ${p.label} | ${p.posts} | ${fmt(p.reads, p.reads_reported)} | ${fmt(p.interactions, p.interactions_reported)} | ${fmt(p.leads, p.leads_reported)} | ${fmt(p.paid, p.paid_reported)} |`);
  }
  if (by_platform.length === 0) lines.push('| — | 0 | 无数据 | 无数据 | 无数据 | 无数据 |');
  lines.push('');
  lines.push('| 日期(UTC) | 平台 | 标题 | 形态 | 链接 | 阅读 | 互动 | 报名 | 付费 | 高频问题 Top 3 | 截图/备注 |');
  lines.push('| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |');
  const esc = (s: string): string => s.replace(/\|/g, '\\|');
  for (const p of inWeek.sort((a, b) => String(a.published_at).localeCompare(String(b.published_at)))) {
    const label = PROMOTION_PLATFORM_LABELS[normalizePromotionPlatform(p.platform) ?? 'other'];
    const form = typeof p.form === 'string' && p.form.trim() ? esc(p.form.trim()) : '—';
    const paid = typeof p.paid === 'number' ? String(p.paid) : '无数据';
    const faq = Array.isArray(p.faq_top3) && p.faq_top3.length > 0 ? esc(p.faq_top3.join('；')) : '—';
    lines.push(`| ${String(p.published_at).slice(0, 10)} | ${label} | ${String(p.title).replace(/\|/g, '\\|')} | ${form} | ${p.url} | ${typeof p.reads === 'number' ? p.reads : '无数据'} | ${typeof p.interactions === 'number' ? p.interactions : '无数据'} | ${typeof p.leads === 'number' ? p.leads : '无数据'} | ${paid} | ${faq} | ${p.screenshot_path ? p.screenshot_path : (p.note || '—')} |`);
  }
  if (inWeek.length === 0) lines.push('| — | — | 本周尚无发布记录 | — | — | 无数据 | 无数据 | 无数据 | 无数据 | — | — |');
  lines.push('');
  lines.push(`下周只改哪一件事：${nextFocus || '（未填写）'}`);
  const markdown = lines.join('\n');

  return { week_start: weekStart, week_end, totals, by_platform, top_posts, missing_metrics_posts, next_focus: nextFocus, markdown };
}

export function buildWeekReport(
  dataDir: string,
  opts: { week_start?: string; next_focus?: string; now?: () => Date } = {},
): { ok: true; summary: PromotionWeekSummary } | { ok: false; error: string } {
  if (!String(dataDir ?? '').trim()) return { ok: false, error: '数据目录不可用' };
  const week_start = opts.week_start && isIsoDate(opts.week_start) ? opts.week_start : promotionWeekStart((opts.now ?? (() => new Date()))());
  if (opts.week_start && !isIsoDate(opts.week_start)) return { ok: false, error: 'week_start 必须是 YYYY-MM-DD' };
  if (opts.next_focus !== undefined) {
    const saved = saveWeekFocus(dataDir, week_start, opts.next_focus, { now: opts.now });
    if (!saved.ok) return saved;
  }
  const listed = listPromotionPosts(dataDir, { since: week_start, until: addDaysUtc(week_start, 6), limit: 5000 });
  if (!listed.ok) return listed;
  const summary = summarizePromotionWeek(listed.posts, week_start, readWeekFocus(dataDir, week_start));
  const weeklyDir = path.join(promotionDir(dataDir), 'weekly');
  const markdownPath = path.join(weeklyDir, `${week_start}.md`);
  try {
    fs.mkdirSync(weeklyDir, { recursive: true });
    fs.writeFileSync(markdownPath, summary.markdown, 'utf-8');
  } catch (e) {
    return { ok: false, error: `写周账文件失败：${(e as Error).message}` };
  }
  summary.markdown_path = markdownPath;
  return { ok: true, summary };
}
