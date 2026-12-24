/**
 * zx_20261127_1「代」：浏览器代发的**纯判据**（零 electron / 零网络，rr 可直引）。
 *
 * 三条不可越的线：
 *   ① 只连本机 127.0.0.1 的 CDP（端口缺省 9222）——连接本身由 `cdp.ts` 负责；
 *   ② 只操作**白名单域名**（缺省知乎 / 掘金 / 即刻 / 头条号 / 微信公众号 / 百家号），https only；
 *   ③ 遇到验证码/滑块/实名/登录墙 ⇒ 停手交回用户（`detectBrowserBlocker`）。
 *
 * zx_20261222_4：白名单从「仅 env」升级为**桌面端可配置**——设置页写 `publish.browser_origins`
 *   （DB），优先级 **DB 设置 > env `WA_BROWSER_ORIGINS` > 缺省**；本模块只做纯解析，不读库。
 *
 * 「发布类动作」另有一道词表闸：只有显式打开 `publish.browser_publish` 才允许点击/提交。
 * 词表是**纵深防御**，不是授权本身——授权在设置开关（用户显式打开）。
 */

/** CDP 缺省端口（Chrome `--remote-debugging-port`）。 */
export const BROWSER_DEFAULT_PORT = 9222;

/** 设置页里保存白名单的 wa_settings 键（GUI 写口；非布尔，不得进 BOOL_SETTING_KEYS）。 */
export const BROWSER_ORIGINS_SETTING_KEY = 'publish.browser_origins';

export interface BrowserPlatformHint {
  id: 'zhihu' | 'juejin' | 'jike' | 'toutiao' | 'wechat' | 'baijiahao';
  label: string;
  origins: readonly string[];
  entryUrl: string;
  note: string;
}

/** 已知代发平台（缺省白名单 / GUI 提示 / browser_launch 文案 / 文档的单一真源）。 */
export const BROWSER_PLATFORMS: readonly BrowserPlatformHint[] = [
  { id: 'zhihu', label: '知乎', origins: ['zhihu.com'], entryUrl: 'https://www.zhihu.com/', note: '回答 / 专栏；只答真实贴合的问题' },
  { id: 'juejin', label: '掘金', origins: ['juejin.cn'], entryUrl: 'https://juejin.cn/', note: '技术长文 / 评论区更新' },
  { id: 'jike', label: '即刻', origins: ['okjike.com'], entryUrl: 'https://web.okjike.com/', note: '短帖 / 图片动态' },
  { id: 'toutiao', label: '头条号', origins: ['toutiao.com'], entryUrl: 'https://mp.toutiao.com/', note: '微头条 / 图文；需手机号 + 实名；正文外链可能限流' },
  { id: 'wechat', label: '微信公众号', origins: ['mp.weixin.qq.com'], entryUrl: 'https://mp.weixin.qq.com/', note: '订阅号长文；扫码登录；富文本编辑器' },
  { id: 'baijiahao', label: '百家号', origins: ['baijiahao.baidu.com'], entryUrl: 'https://baijiahao.baidu.com/', note: '图文；需手机号 + 实名' },
];

/** 缺省白名单：由已知平台域名派生（避免两处词表）。 */
export const BROWSER_DEFAULT_ORIGINS: readonly string[] = [...new Set(BROWSER_PLATFORMS.flatMap((p) => p.origins))];

/** 浏览器代发工具名（主开关关时从工具面整体移除，零 token）。 */
export const BROWSER_TOOL_NAMES: readonly string[] = [
  'browser_status',
  'browser_launch',
  'browser_open',
  'browser_read',
  'browser_screenshot',
  'browser_act',
];

/** 端口：env `WA_BROWSER_PORT`（1024–65535），非法即回落缺省。 */
export function browserPort(env: NodeJS.ProcessEnv = process.env): number {
  const n = Number(String(env.WA_BROWSER_PORT ?? '').trim());
  return Number.isInteger(n) && n >= 1024 && n <= 65535 ? n : BROWSER_DEFAULT_PORT;
}

export interface ParsedBrowserOrigins {
  origins: string[];
  invalid: string[];
}

/** 把用户输入（逗号 / 中文逗号 / 分号 / 换行 / 空白分隔）解析为裸域名列表；非法项单列不静默吞。 */
export function parseBrowserOrigins(raw: string | null | undefined): ParsedBrowserOrigins {
  const origins: string[] = [];
  const invalid: string[] = [];
  const seen = new Set<string>();
  for (const token of String(raw ?? '').split(/[\s,，;；]+/)) {
    const t = token.trim();
    if (!t) continue;
    const norm = t.toLowerCase()
      .replace(/^https?:\/\//, '')
      .replace(/^\*\./, '')
      .replace(/[/?#].*$/, '')
      .replace(/:\d+$/, '');
    const ok = /^[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?$/.test(norm) && norm.includes('.') && !norm.includes('..');
    if (!ok) {
      if (!invalid.includes(t)) invalid.push(t);
      continue;
    }
    if (!seen.has(norm)) {
      seen.add(norm);
      origins.push(norm);
    }
  }
  return { origins, invalid };
}

/**
 * 生效白名单：**DB 设置（GUI）> env `WA_BROWSER_ORIGINS` > 缺省**。
 * 传 `storedRaw` 为设置页保存的原始串；stored 为空或全非法 ⇒ 回落 env；env 为空或全非法 ⇒ 回落缺省。
 */
export function browserOrigins(env: NodeJS.ProcessEnv = process.env, storedRaw?: string | null): string[] {
  if (storedRaw && storedRaw.trim()) {
    const stored = parseBrowserOrigins(storedRaw).origins;
    if (stored.length > 0) return stored;
  }
  const raw = String(env.WA_BROWSER_ORIGINS ?? '').trim();
  if (raw) {
    const fromEnv = parseBrowserOrigins(raw).origins;
    if (fromEnv.length > 0) return fromEnv;
  }
  return [...BROWSER_DEFAULT_ORIGINS];
}

export type UrlVerdict = { ok: true; url: URL } | { ok: false; reason: string };

/**
 * URL 白名单判据：**https only**；host 精确等于白名单项，或是其子域（`www.zhihu.com` vs `zhihu.com`）。
 * 刻意不接受 `http:`（发布站均 https；降级 http 意味着可被中间人改写页面）。
 */
export function isAllowedBrowserUrl(raw: string, origins: readonly string[] = browserOrigins()): UrlVerdict {
  let u: URL;
  try {
    u = new URL(String(raw ?? '').trim());
  } catch {
    return { ok: false, reason: '不是合法 URL' };
  }
  if (u.protocol !== 'https:') return { ok: false, reason: `只允许 https（当前 ${u.protocol}）` };
  const host = u.hostname.toLowerCase();
  const hit = origins.some((o) => host === o || host.endsWith(`.${o}`));
  if (!hit) return { ok: false, reason: `域名不在白名单：${host}（白名单：${origins.join(', ')}）` };
  return { ok: true, url: u };
}

/** 发布/提交类动作词表（元素可见文本或 selector 命中即算）。 */
export const PUBLISH_VERBS_RE = /(发布|发表|提交|发送|回答问题|写回答|发帖|更新|保存|publish|submit|post|send)/i;

/**
 * 这段可见文本是否像「发布/提交」。
 * 先剥掉「发布于 / 发表于」这类**时间戳**词形，避免把「发布于 2026-11-26」误判成按钮。
 * zx_20261224_1：真实按钮文案很短且单行；长文本/多行卡片（如帖子正文含「发布链路」）不得误判为发布按钮。
 */
export function looksLikePublish(text: string): boolean {
  const raw = String(text ?? '');
  if (raw.includes('\n')) return false;
  const t = raw.replace(/(发布于|发表于)/g, '').replace(/\s+/g, ' ').trim();
  if (!t || t.length > 60) return false;
  return PUBLISH_VERBS_RE.test(t);
}

/** 允许上传的图片扩展名（配图用；不含可执行/压缩包/文档，避免把任意本地文件送出）。 */
export const UPLOAD_IMAGE_EXTS: readonly string[] = ['.png', '.jpg', '.jpeg', '.gif', '.webp'];

/** 上传单文件上限（20 MiB）——与平台常见限制同量级；超出直接拒，不试。 */
export const UPLOAD_MAX_BYTES = 20 * 1024 * 1024;

export function isAllowedUploadExt(filePath: string): boolean {
  const p = String(filePath ?? '').toLowerCase();
  return UPLOAD_IMAGE_EXTS.some((ext) => p.endsWith(ext));
}

/** 平台侧"上传被拒"的页面提示（用于如实回报，不当作成功）。 */
export function detectUploadError(text: string): string | null {
  const m = String(text ?? '').match(/(上传失败|文件过大|不支持(该|此)?格式|格式不正确|无法上传|upload failed|file too large|unsupported format)/i);
  return m ? `页面提示：${m[0]}` : null;
}

/** 填写形态：普通表单（value） vs 富文本（contenteditable）。纯判据，rr 可直引。 */
export type FillMode = 'value' | 'contenteditable' | 'unknown';

export function fillModeFor(
  el: { tagName?: string; isContentEditable?: boolean; role?: string; type?: string } | null | undefined,
): FillMode {
  if (!el) return 'unknown';
  const tag = String(el.tagName ?? '').toLowerCase();
  const type = String(el.type ?? '').toLowerCase();
  const role = String(el.role ?? '').toLowerCase();
  if (tag === 'input' || tag === 'textarea') return 'value';
  if (el.isContentEditable === true) return 'contenteditable';
  if (role === 'textbox') return 'contenteditable';
  if (type === 'text' || type === 'search' || type === 'url') return 'value';
  return 'unknown';
}

export type BrowserBlocker = { kind: 'captcha' | 'realname' | 'login'; reason: string };

const CAPTCHA_MARKERS: Array<[RegExp, string]> = [
  [/滑块/, '出现滑块验证'],
  [/验证码/, '出现验证码'],
  [/人机验证|安全验证|请完成验证|拖动.{0,6}完成/, '出现人机/安全验证'],
  [/captcha/i, '出现 captcha'],
];
const REALNAME_MARKERS: Array<[RegExp, string]> = [
  [/实名认证|身份认证|身份验证/, '要求实名/身份验证'],
  [/绑定手机/, '要求绑定手机'],
];
const LOGIN_MARKERS: Array<[RegExp, string]> = [
  [/扫码登录/, '登录墙：扫码登录'],
  [/使用账号登录|微信扫一扫|选择公众平台账号登录/, '登录墙：需要登录'],
  [/请先登录|登录\s*\/\s*注册|请登录|登录后(继续|查看|参与|回答|使用)/, '登录墙：需要登录'],
];

/**
 * 页面文本里的**停手信号**。顺序：验证类 → 实名 → 登录墙（验证类最不可绕，先报）。
 * 只看正文文本（`document.body.innerText`）；不读 HTML，避免把脚本里的词当信号。
 */
export function detectBrowserBlocker(text: string): BrowserBlocker | null {
  const t = String(text ?? '');
  if (!t.trim()) return null;
  for (const [re, reason] of CAPTCHA_MARKERS) if (re.test(t)) return { kind: 'captcha', reason };
  for (const [re, reason] of REALNAME_MARKERS) if (re.test(t)) return { kind: 'realname', reason };
  for (const [re, reason] of LOGIN_MARKERS) if (re.test(t)) return { kind: 'login', reason };
  return null;
}
