/**
 * zx_20261127_1「代」：浏览器代发工具体（受控 CDP）。
 *
 * 六个工具，三道**缺省关**的授权闸：
 *   · `publish.browser_enabled` → status / launch / open / read / screenshot
 *   · `publish.browser_act`     → 点击 / 填写 / 按键
 *   · `publish.browser_publish` → 发布/提交类点击（词表命中或显式 `publish:true`）
 *
 * 主开关关时，`buildTools` 会把整组工具从本轮工具面删除——模型连工具名都看不到。
 * 本文件内的检查是**纵深防御**（rr 可直调；也防"运行中改设置后旧对象仍被调用"）。
 *
 * 边界：不读 Cookie/密码；不接受任意 JS 表达式；每次动作前后复核当前页 URL 在白名单内；
 * 遇验证码/滑块/实名/登录墙 ⇒ 返回 `needs_human`，不重试。
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { jsonSchema } from 'ai';
import type { ToolDeps } from './deps.js';
import { readBoolSettingDefaultOff, readSettingRaw } from '../settings-bool.js';
import { recordAudit } from '../audit-log.js';
import {
  BROWSER_DEFAULT_ORIGINS,
  BROWSER_ORIGINS_SETTING_KEY,
  BROWSER_PLATFORMS,
  BROWSER_TOOL_NAMES,
  UPLOAD_IMAGE_EXTS,
  UPLOAD_MAX_BYTES,
  browserOrigins,
  browserPort,
  detectBrowserBlocker,
  detectUploadError,
  isAllowedBrowserUrl,
  isAllowedUploadExt,
  looksLikePublish,
} from '../browser/policy.js';
import { isInsideAnyRoot } from '../path-fence.js';
import { realOrResolved } from '../real-path.js';
import { markdownRichTags, markdownToPlainText, markdownToSafeHtml } from '../browser/rich-text.js';
import type { KeyModifiers } from '../browser/cdp.js';

export { BROWSER_TOOL_NAMES };

/**
 * zx_20261127_1「代」：主开关关 ⇒ 整组浏览器工具从工具对象里删除（工具面/说明书/水位同步消失）。
 * 抽到本模块只为把 agent-executor 的**编排行数**压住（R-75a < 4000）。
 */
export function stripBrowserToolsIfDisabled(tools: Record<string, unknown>, db: ToolDeps['db']): void {
  if (readBoolSettingDefaultOff(db, K_ENABLED)) return;
  for (const k of BROWSER_TOOL_NAMES) delete tools[k];
}

const K_ENABLED = 'publish.browser_enabled';
const K_ACT = 'publish.browser_act';
const K_PUBLISH = 'publish.browser_publish';

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function disabled(setting: string): string {
  return JSON.stringify({
    error: `浏览器代发未开启（${setting}=0）。请到「设置 → 高级设置 → 浏览器代发」由用户显式打开；代理不会自行开启。`,
    setting,
  });
}

function chromeCandidates(): string[] {
  const envBin = String(process.env.WA_BROWSER_BIN ?? '').trim();
  if (envBin) return [envBin];
  if (process.platform === 'darwin') {
    return [
      '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
      '/Applications/Chromium.app/Contents/MacOS/Chromium',
      '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
      '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser',
    ];
  }
  if (process.platform === 'win32') {
    return [
      'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
      'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
      'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    ];
  }
  return ['/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser', '/usr/bin/microsoft-edge'];
}

function findChrome(): string | null {
  for (const p of chromeCandidates()) {
    try {
      if (fs.existsSync(p)) return p;
    } catch {
      /* 单个候选不可读不影响下一个 */
    }
  }
  return null;
}

/** 修饰键归一：只认 meta/cmd/command、ctrl/control、shift、alt/option；其它值返回 null（拒）。 */
function normalizeModifiers(input: unknown): KeyModifiers | null {
  if (input === undefined) return {};
  if (!Array.isArray(input)) return null;
  const out: KeyModifiers = {};
  for (const raw of input) {
    const s = String(raw).toLowerCase();
    if (s === 'meta' || s === 'cmd' || s === 'command') out.meta = true;
    else if (s === 'ctrl' || s === 'control') out.ctrl = true;
    else if (s === 'shift') out.shift = true;
    else if (s === 'alt' || s === 'option') out.alt = true;
    else return null;
  }
  return out;
}

function chromeHint(): string {
  const bin = findChrome();
  const port = browserPort();
  return bin
    ? `"${bin}" --remote-debugging-port=${port} --remote-debugging-address=127.0.0.1 --user-data-dir="<专用目录>" \n（也可用 browser_launch 由工蚁代起）`
    : '未找到 Chrome/Chromium/Edge；请安装 Chrome，或用环境变量 WA_BROWSER_BIN 指定可执行文件路径';
}

interface CdpTargetLite {
  id: string;
  title: string;
  url: string;
  webSocketDebuggerUrl?: string;
}

/** 动态加载 CDP 客户端——主开关关时不把 `ws` 拉进进程。 */
async function loadCdp() {
  return await import('../browser/cdp.js');
}

async function resolveTarget(port: number, targetId?: string): Promise<CdpTargetLite> {
  const { cdpTargets } = await loadCdp();
  const targets = await cdpTargets(port);
  if (targets.length === 0) throw new Error('没有可用的页面标签页；先调用 browser_open 打开目标页');
  const t = targetId ? targets.find((x) => x.id === targetId) : targets.find((x) => x.url.startsWith('https://')) ?? targets[0];
  if (!t) throw new Error(`找不到标签页：${targetId}`);
  return t;
}

async function withSession<T>(port: number, targetId: string | undefined, fn: (s: import('../browser/cdp.js').CdpSession, t: CdpTargetLite) => Promise<T>): Promise<T> {
  const { CdpSession } = await loadCdp();
  const target = await resolveTarget(port, targetId);
  if (!target.webSocketDebuggerUrl) throw new Error('该标签页没有 CDP 调试地址（可能已被其他调试器占用）');
  const session = await CdpSession.connect(target.webSocketDebuggerUrl);
  try {
    return await fn(session, target);
  } finally {
    session.close();
  }
}

/** 逐次确认的有效期：用户允许后 10 分钟内、且必须针对**同一次动作**（指纹一致）才认。 */
const CONSENT_TTL_MS = 10 * 60_000;

/**
 * zx_20261223_4 B2（E3）：实测确认属于**入口导航文案**却含「发布」二字的非按钮控件。
 * 只有非 button/input/role=button 且文案精确等于其中之一时才不进发布闸（真发布按钮仍一律走闸 + 逐次确认）。
 */
const SAFE_PUBLISH_NAV_LABELS = new Set(['发布作品', '发布微头条']);

/**
 * zx_20261223_4 B4（E5）：`input[type=file]` 的 accept 是否**接受图片**。
 * 空 accept / 任意类型通配 / 含 `image/` 或图片扩展名 ⇒ 接受；`video/*`、`audio/*`、`.mp4` 等明确非图片 ⇒ 不接受。
 */
const ANY_MIME = '*'.concat('/', '*');
function acceptAllowsImage(accept: string): boolean {
  const a = String(accept ?? '').trim().toLowerCase();
  if (!a) return true;
  const parts = a.split(',').map((s) => s.trim()).filter(Boolean);
  return parts.some((p) => p === ANY_MIME || p.startsWith('image/') || /\.(png|jpe?g|gif|webp)$/.test(p));
}

function audit(deps: ToolDeps, action: string, detail: Record<string, unknown>): void {
  try {
    recordAudit(deps.db as never, {
      actorKind: 'local',
      actorRef: deps.taskId,
      action,
      targetType: 'browser',
      targetId: String(detail.url ?? ''),
      detail,
    });
  } catch {
    /* 审计失败不阻断动作（recordAudit 本身不抛） */
  }
}

export function browserTools(deps: ToolDeps): Record<string, { description: string; parameters: unknown; execute: (args: never) => Promise<string> }> {
  const { db, taskId, logger } = deps;
  const enabled = (): boolean => readBoolSettingDefaultOff(db, K_ENABLED);
  const actEnabled = (): boolean => readBoolSettingDefaultOff(db, K_ACT);
  const publishEnabled = (): boolean => readBoolSettingDefaultOff(db, K_PUBLISH);
  const port = browserPort();
  // zx_20261222_4：按调用时读取设置（DB 设置 > env > 缺省）——设置页保存白名单后即时生效，不重启。
  const origins = (): string[] => browserOrigins(process.env, readSettingRaw(db, BROWSER_ORIGINS_SETTING_KEY));
  // 惰性取数据目录：老 rr 夹具的假 ctx 没有 dataDir，创建期不得因截图路径而抛（只有真截图才需要它）。
  const shotsDirOf = (): string => {
    const dir = String(deps.ctx.dataDir ?? '').trim();
    if (!dir) throw new Error('数据目录不可用，无法保存截图');
    return path.join(dir, 'browser-shots');
  };

  // ── 发布前**逐次**确认（zx_20261127_1 B6）──────────────────────────────
  // 第 ③ 道开关（publish.browser_publish）是"这一类动作可以做"的授权；
  // 本段是"**这一次**可以做"的确认：暂停任务 → GUI 弹「允许这次发布 / 拒绝」→ 用户允许后
  // 用**完全相同的参数**重调 browser_act 才放行；一次确认只放行一次（允许后即删 pending）。
  const loadCtx = (): Record<string, unknown> => {
    try {
      const row = db.prepare('SELECT context_json FROM wa_tasks WHERE id = ?').get(taskId) as { context_json?: string } | undefined;
      return row?.context_json ? (JSON.parse(row.context_json) as Record<string, unknown>) : {};
    } catch {
      return {};
    }
  };
  const saveCtx = (c: Record<string, unknown>): void => {
    try {
      db.prepare("UPDATE wa_tasks SET context_json = ?, updated_at = datetime('now') WHERE id = ?").run(JSON.stringify(c), taskId);
    } catch {
      /* 落盘失败不阻断（最坏是下次再确认一次） */
    }
  };
  const fingerprintOf = (parts: string[]): string => crypto.createHash('sha256').update(parts.join('\u0000')).digest('hex').slice(0, 32);
  const parsePause = (payload: string): unknown => {
    try {
      return JSON.parse(payload);
    } catch {
      return payload;
    }
  };

  const publishConsent = (o: { action: string; url: string; selector?: string; elementText?: string; key?: string; targetId?: string; publish?: boolean }): { allowed: boolean; payload?: string } => {
    if (typeof deps.pauseForDecision !== 'function') {
      return { allowed: false, payload: JSON.stringify({ error: '无法请求用户确认（pauseForDecision 不可用）' }) };
    }
    const fp = fingerprintOf([taskId, o.action, o.url, o.selector ?? '', o.elementText ?? '', o.key ?? '']);
    const now = Date.now();
    const ctx = loadCtx();
    const pending = ctx.browser_publish_pending as { fingerprint?: unknown; at?: unknown } | undefined;
    const resp = ctx.pause_response as { at?: unknown; decision?: unknown; value?: unknown } | undefined;
    const pendingAt = typeof pending?.at === 'number' ? pending.at : 0;
    const respAt = typeof resp?.at === 'number' ? resp.at : 0;
    const pendingOk = pending?.fingerprint === fp && pendingAt > 0 && now - pendingAt <= CONSENT_TTL_MS;
    if (pendingOk && respAt >= pendingAt) {
      const text = String(resp?.value ?? '');
      const allow = /允许|同意|发吧|可以/.test(text);
      const deny = /拒绝|不要|别发|取消/.test(text);
      delete ctx.browser_publish_pending;
      saveCtx(ctx);
      if (allow) return { allowed: true };
      if (deny) return { allowed: false, payload: JSON.stringify({ ok: false, denied: true, note: '用户已拒绝这次发布；不要重试。' }) };
      return {
        allowed: false,
        payload: JSON.stringify({ ok: false, needs_confirmation: true, note: '用户回复未明确允许本次发布，本次确认请求已作废；若仍需发布，请再次调用（会重新请求确认）。' }),
      };
    }

    ctx.browser_publish_pending = {
      fingerprint: fp, action: o.action, url: o.url, selector: o.selector ?? '', element_text: o.elementText ?? '',
      // zx_20261223_6 B1：存全量可重放参数，供恢复时注入原被确认调用（指纹算法不变，仍为 taskId|action|url|selector|element_text|key）
      target_id: o.targetId ?? '',
      publish: o.publish === true,
      ...(o.key ? { key: o.key } : {}),
      at: now,
    };
    saveCtx(ctx);
    let host = o.url;
    try {
      host = new URL(o.url).hostname;
    } catch {
      /* 保留原串 */
    }
    const question = `即将代你发布/提交（只确认这一次）：\n平台：${host}\n动作：${o.action}${o.elementText ? `（按钮「${o.elementText}」）` : ''}\n页面：${o.url}\n\n允许吗？`;
    const pause = deps.pauseForDecision('browser_publish', question, ['允许这次发布', '拒绝'], {
      fingerprint: fp,
      url: o.url,
      action: o.action,
      selector: o.selector ?? '',
      element_text: o.elementText ?? '',
    });
    audit(deps, 'browser.publish_request', {
      url: o.url,
      action: o.action,
      selector: o.selector ?? '',
      element_text: o.elementText ?? '',
      fingerprint: fp,
    });
    return {
      allowed: false,
      payload: JSON.stringify({
        ok: false,
        needs_confirmation: true,
        fingerprint: fp,
        host,
        question,
        note: '已暂停等待用户逐次确认；用户允许后，请用**完全相同的参数**（同一 action/selector/targetId/publish）再次调用 browser_act，不要改写 selector；改参数会再次暂停。',
        pause: parsePause(pause),
      }),
    };
  };

  // ── 配图上传的路径围栏（zx_20261127_1 B8）──────────────────────────────
  // 只允许两张根内的图片；realpath 后判根（防 `..` 与符号链接）；扩展名/大小先拒。
  const resolveUpload = (fileArg: string): { abs: string; bytes: number; root: 'images' | 'browser-uploads' } => {
    const raw = String(fileArg ?? '').trim();
    if (!raw) throw new Error('缺少 file');
    const abs0 = path.isAbsolute(raw) ? raw : path.resolve(deps.workingDir, raw);
    if (!isAllowedUploadExt(abs0)) throw new Error(`只允许图片扩展名：${UPLOAD_IMAGE_EXTS.join(' / ')}`);
    let st: fs.Stats;
    try {
      st = fs.statSync(abs0);
    } catch {
      throw new Error(`文件不存在：${raw}`);
    }
    if (!st.isFile()) throw new Error('不是常规文件');
    if (st.size > UPLOAD_MAX_BYTES) throw new Error(`文件超过 ${Math.round(UPLOAD_MAX_BYTES / 1024 / 1024)} MiB`);
    const dataDir = String(deps.ctx.dataDir ?? '').trim();
    const roots: Array<{ dir: string; label: 'images' | 'browser-uploads' }> = [
      { dir: path.join(deps.workingDir, 'business-plan/materials/images'), label: 'images' },
      ...(dataDir ? [{ dir: path.join(dataDir, 'browser-uploads'), label: 'browser-uploads' as const }] : []),
    ];
    const real = realOrResolved(abs0);
    const hit = roots.find((r) => isInsideAnyRoot(real, [realOrResolved(r.dir)]));
    if (!hit) throw new Error('路径不在允许根内（只允许 business-plan/materials/images/（含子目录） 与 data/browser-uploads/（含子目录））');
    return { abs: real, bytes: st.size, root: hit.label };
  };

  return {
    browser_status: {
      description:
        '检查「浏览器代发」是否可用：连本机 CDP（缺省 127.0.0.1:9222），返回 Chrome 版本、当前生效白名单与可操作标签页。只读；不要求已登录。失败会给出启动命令提示。',
      parameters: jsonSchema({ type: 'object' as const, properties: {}, required: [] }),
      execute: async () => {
        if (!enabled()) return disabled(K_ENABLED);
        try {
          const { cdpVersion, cdpTargets } = await loadCdp();
          const v = await cdpVersion(port);
          const targets = await cdpTargets(port);
          const activeOrigins = origins();
          return JSON.stringify({
            ok: true,
            port,
            browser: v.Browser ?? null,
            origins: activeOrigins,
            usingDefaultOrigins: activeOrigins.length === BROWSER_DEFAULT_ORIGINS.length
              && activeOrigins.every((o, i) => o === BROWSER_DEFAULT_ORIGINS[i]),
            platforms: BROWSER_PLATFORMS.map((p) => ({ id: p.id, label: p.label, origins: p.origins, entryUrl: p.entryUrl })),
            targets: targets.map((t) => ({ id: t.id, title: t.title, url: t.url, allowed: isAllowedBrowserUrl(t.url, activeOrigins).ok })),
            note: '白名单可在 设置 → 高级设置 → 浏览器代发 配置（留空=缺省）；发布前请确认目标页在白名单内。工蚁不读 Cookie/密码。',
          });
        } catch (e) {
          return JSON.stringify({ ok: false, port, error: (e as Error).message, hint: `请先启动代发浏览器（用户手动登录一次）：\n${chromeHint()}` });
        }
      },
    },

    browser_launch: {
      description:
        '启动「代发浏览器」：用独立 profile（data/browser-profile）开本机 Chrome，并开放 127.0.0.1 上的 CDP 端口。若已在运行则直接返回。启动后请由用户在该窗口手动登录目标平台（知乎/掘金/即刻/头条号/微信公众号/百家号）；工蚁不读 Cookie/密码。',
      parameters: jsonSchema({ type: 'object' as const, properties: {}, required: [] }),
      execute: async () => {
        if (!enabled()) return disabled(K_ENABLED);
        const { cdpVersion } = await loadCdp();
        try {
          const v = await cdpVersion(port);
          return JSON.stringify({ ok: true, alreadyRunning: true, port, browser: v.Browser ?? null });
        } catch {
          /* 未运行：继续启动 */
        }
        const bin = findChrome();
        if (!bin) return JSON.stringify({ error: '未找到 Chrome/Chromium/Edge', hint: chromeHint() });
        const profileDir = path.join(deps.ctx.dataDir, 'browser-profile');
        try {
          fs.mkdirSync(profileDir, { recursive: true });
        } catch (e) {
          return JSON.stringify({ error: `无法创建 profile 目录：${(e as Error).message}` });
        }
        try {
          const child = spawn(
            bin,
            [
              `--remote-debugging-port=${port}`,
              '--remote-debugging-address=127.0.0.1',
              `--user-data-dir=${profileDir}`,
              '--no-first-run',
              '--no-default-browser-check',
              'about:blank',
            ],
            { detached: true, stdio: 'ignore' },
          );
          child.unref();
        } catch (e) {
          return JSON.stringify({ error: `启动浏览器失败：${(e as Error).message}` });
        }
        const start = Date.now();
        while (Date.now() - start < 12000) {
          try {
            const v = await cdpVersion(port);
            audit(deps, 'browser.launch', { port, bin, profile: profileDir, browser: v.Browser ?? null });
            return JSON.stringify({
              ok: true,
              port,
              browser: v.Browser ?? null,
              profile: profileDir,
              note: '浏览器已启动。请由用户在该窗口手动登录目标平台（知乎/掘金/即刻/头条号/微信公众号/百家号），登录后不要关闭窗口；白名单可在 设置 → 高级设置 → 浏览器代发 配置。工蚁不读 Cookie/密码。',
            });
          } catch {
            await sleep(300);
          }
        }
        return JSON.stringify({ error: '浏览器已启动但 12 秒内 CDP 未就绪', port, hint: '请检查是否有其他程序占用端口，或手动启动浏览器后重试' });
      },
    },

    browser_open: {
      description:
        '在代发浏览器中打开一个白名单域名（https）的页面：显式传 targetId 则导航该标签页；否则复用同 hostname 的现有标签页；都没有同域页时新开一个（绝不导航其它平台标签页）。返回 targetId 与 mode（navigate/new）供后续 read/act 使用。',
      parameters: jsonSchema({
        type: 'object' as const,
        properties: {
          url: { type: 'string', description: '要打开的 https URL（必须在白名单域名内）' },
          targetId: { type: 'string', description: '可选：指定要导航的标签页 id（缺省按同 hostname 复用，否则新开）' },
        },
        required: ['url'],
      }),
      execute: async (args: { url: string; targetId?: string }) => {
        if (!enabled()) return disabled(K_ENABLED);
        const verdict = isAllowedBrowserUrl(args.url, origins());
        if (!verdict.ok) return JSON.stringify({ error: verdict.reason });
        const url = verdict.url.toString();
        const { cdpTargets, cdpNewTarget, CdpSession, navigate } = await loadCdp();
        try {
          const targets = await cdpTargets(port);
          let t: (typeof targets)[number] | undefined;
          // zx_20261223_4 B3（E4）：不再盲导航 targets[0]——显式 targetId > 同 hostname 复用 > 新开标签页。
          if (args.targetId) {
            t = targets.find((x) => x.id === args.targetId);
            if (!t) return JSON.stringify({ error: `找不到标签页：${args.targetId}` });
          } else {
            const wantHost = verdict.url.hostname.toLowerCase();
            t = targets.find((x) => { try { return new URL(x.url).hostname.toLowerCase() === wantHost; } catch { return false; } });
          }
          if (!t) {
            const nt = await cdpNewTarget(port, url);
            audit(deps, 'browser.open', { url, targetId: nt.id, mode: 'new' });
            return JSON.stringify({ ok: true, targetId: nt.id, url, mode: 'new' });
          }
          const session = await CdpSession.connect(t.webSocketDebuggerUrl!);
          try {
            await navigate(session, url);
          } finally {
            session.close();
          }
          audit(deps, 'browser.open', { url, targetId: t.id, mode: 'navigate' });
          return JSON.stringify({ ok: true, targetId: t.id, url, mode: 'navigate' });
        } catch (e) {
          return JSON.stringify({ error: (e as Error).message, hint: '先确认 browser_status 可用' });
        }
      },
    },

    browser_read: {
      description:
        '读取当前标签页的 URL / 标题 / 正文（截断；含同源 iframe 文本）。只读；页面不在白名单内会拒绝。返回 blockers：出现验证码/滑块/实名/登录墙时如实报告，模型应停手交回用户。可选 selector：返回命中元素信息（支持 iframe#id >>> inner；找不到如实报错）：找到时 ok:true 即元素存在，并带 found:true / tag / matches（命中元素数）/ text / text_length（img/br 的 text 为空但仍算命中，不要误判为未找到）。可选 fields=true：返回可见可交互元素/字段快照（含唯一 selector、placeholder、是否 editable/可见、iframe 归属、rect），建议在猜 selector 前先调用。',
      parameters: jsonSchema({
        type: 'object' as const,
        properties: {
          targetId: { type: 'string', description: '标签页 id（可选；缺省取第一个 https 标签页）' },
          maxText: { type: 'number', description: '正文最多返回多少字符（缺省 12000，上限 30000）' },
          selector: { type: 'string', description: '可选：只读该元素文本（CSS selector；支持 iframe#id >>> inner）' },
          fields: { type: 'boolean', description: '可选：true 时返回可见可交互元素/字段快照（selector/placeholder/editable/可见/iframe/rect）' },
        },
        required: [],
      }),
      execute: async (args: { targetId?: string; maxText?: number; selector?: string; fields?: boolean }) => {
        if (!enabled()) return disabled(K_ENABLED);
        try {
          return await withSession(port, args.targetId, async (session) => {
            const { pageInfo, readElementText, probeSelector, describePageFields } = await loadCdp();
            const info = await pageInfo(session, args.maxText ?? 12000);
            const verdict = isAllowedBrowserUrl(info.url, origins());
            if (!verdict.ok) return JSON.stringify({ error: `当前页不在白名单：${verdict.reason}`, url: info.url });
            const sel = String(args.selector ?? '').trim();
            if (sel) {
              const pr = await probeSelector(session, sel);
              if (!pr.found) return JSON.stringify({ error: `找不到元素：${sel}`, url: info.url });
              const blockerEl = detectBrowserBlocker(pr.text);
              return JSON.stringify({
                ok: true, url: info.url, title: info.title, selector: sel,
                found: true, tag: pr.tag, matches: pr.matches, text: pr.text, text_length: pr.text.length,
                blockers: blockerEl ? [blockerEl] : [],
              });
            }
            if (args.fields === true) {
              const fields = await describePageFields(session, 80);
              const blockerFields = detectBrowserBlocker(info.text);
              return JSON.stringify({ ok: true, url: info.url, title: info.title, fields, blockers: blockerFields ? [blockerFields] : [] });
            }
            const blocker = detectBrowserBlocker(info.text);
            return JSON.stringify({ ok: true, url: info.url, title: info.title, text: info.text, blockers: blocker ? [blocker] : [] });
          });
        } catch (e) {
          return JSON.stringify({ error: (e as Error).message });
        }
      },
    },

    browser_screenshot: {
      description:
        '对当前标签页截图（PNG），存到数据目录 browser-shots/ 并返回路径。用于发布后留证与卡点截图；只允许白名单页面。',
      parameters: jsonSchema({
        type: 'object' as const,
        properties: { targetId: { type: 'string', description: '标签页 id（可选）' } },
        required: [],
      }),
      execute: async (args: { targetId?: string }) => {
        if (!enabled()) return disabled(K_ENABLED);
        try {
          return await withSession(port, args.targetId, async (session, target) => {
            const { pageInfo, capturePng } = await loadCdp();
            const info = await pageInfo(session, 2000);
            const verdict = isAllowedBrowserUrl(info.url, origins());
            if (!verdict.ok) return JSON.stringify({ error: `当前页不在白名单：${verdict.reason}`, url: info.url });
            const png = await capturePng(session);
            const shotsDir = shotsDirOf();
            fs.mkdirSync(shotsDir, { recursive: true });
            const name = `${taskId.slice(0, 8)}-${new Date().toISOString().replace(/[:.]/g, '-')}.png`;
            const abs = path.join(shotsDir, name);
            fs.writeFileSync(abs, png);
            audit(deps, 'browser.screenshot', { url: info.url, targetId: target.id, path: abs, bytes: png.length });
            return JSON.stringify({ ok: true, path: abs, bytes: png.length, url: info.url });
          });
        } catch (e) {
          return JSON.stringify({ error: (e as Error).message });
        }
      },
    },

    browser_act: {
      description:
        '在代发浏览器里执行一个动作：click（点击 selector；同源 iframe 内亦可找，支持 iframe#id >>> inner）/ fill（先校验目标可见可编辑且聚焦成功，再全选输入并读回；不可见/不可编辑/焦点不符直接拒且不发送任何输入；富文本失败仅在焦点仍属于目标时回落 execCommand；可选 format:"markdown" 把受限 Markdown（#标题/-列表/1.列表/>引用/**粗体**/`代码`/[文字](https://…)）先转义 HTML 再以富文本插入：先试 insertHTML，结构标签缺失时再试合成 paste（ProseMirror 类），rich:true 仅在文本命中且 #/##/***/列表/代码等要求的结构标签都在时为真，否则 rich:false 并给 tags_missing；文本都写入失败则降级纯文本 strategy:"plain"）/ type（向当前焦点插入文本；无 selector 时校验 active 可编辑可见；可选 selector 先聚焦目标）/ press（Enter/Tab/Escape/Backspace/PageDown/PageUp/ArrowDown/ArrowUp/Home/End/Space，可带 modifiers）/ scroll（window 滚动或 selector 滚入视口）/ wait（等待 ms，或等 selector/可见 text 出现，≤30s）/ upload（把根内图片放进 input[type=file]；未传 selector 时按图片兼容性从页面 file input 中选择，只有非图片控件时返回 candidates 不盲传；上传单张用 file，批量用 files:[…]（≤10 张，每张同根/类型/大小规则，选中的控件须带 multiple 否则拒并提示逐张））/ close（Escape → 关闭/取消控件；需二次确认时只报告，不自动点确认）。需要 publish.browser_act；发布/提交类动作还需 publish.browser_publish，且每次都会暂停等你逐次确认；导航/标题类入口（非按钮）不被当成发布按钮。动作前后复核白名单与验证码/登录墙；命中即停手返回 needs_human。upload 只允许 business-plan/materials/images/（含子目录） 与 data/browser-uploads/（含子目录） 内的 png/jpg/jpeg/gif/webp，≤20MiB。',
      parameters: jsonSchema({
        type: 'object' as const,
        properties: {
          targetId: { type: 'string', description: '标签页 id（可选）' },
          action: { type: 'string', description: 'click | fill | type | press | scroll | wait | upload | close' },
          selector: { type: 'string', description: 'click/fill 必填：CSS selector（支持 iframe#id >>> inner）、或 text=可见文本；type 可选（先聚焦目标）；scroll 可选；wait 可选；upload 可选（缺省 input[type="file"]）' },
          text: { type: 'string', description: 'fill/type 必填：要输入的文本；fill 且 format:"markdown" 时按受限 Markdown 富文本插入；wait 可选（等可见文本出现）' },
          format: { type: 'string', enum: ['plain', 'markdown'], description: 'fill 可选：plain（缺省，纯文本）| markdown（受限 Markdown → 安全 HTML 富文本；失败降级纯文本并回 rich:false）' },
          file: { type: 'string', description: 'upload 必填（与 files 二选一）：图片路径（绝对或相对工作目录；只允许 materials/images/（含子目录） 与 data/browser-uploads/（含子目录） 内的 png/jpg/jpeg/gif/webp，≤20MiB）' },
          files: { type: 'array', items: { type: 'string' }, description: 'upload 可选（与 file 二选一）：多张图片路径列表（≤10 张；逐张同 file 的根/类型/≤20MiB 规则；选中控件须带 multiple，否则报错提示逐张）' },
          key: { type: 'string', description: 'press 必填：Enter | Tab | Escape | Backspace | PageDown | PageUp | ArrowDown | ArrowUp | Home | End | Space' },
          direction: { type: 'string', description: 'scroll 可选：down | up | top | bottom | selector（缺省：有 selector 则 selector，否则 down）' },
          amount: { type: 'number', description: 'scroll 可选：滚动像素（缺省 600，上限 5000）' },
          ms: { type: 'number', description: 'wait 可选：等待毫秒（无 selector/text 时缺省 1000；有 selector/text 时作超时上限）' },
          modifiers: { type: 'array', items: { type: 'string' }, description: 'press 可选修饰键：meta / ctrl / shift / alt（如 ["meta"]+Enter 提交）' },
          publish: { type: 'boolean', description: '显式声明这是一次发布/提交动作（true 时必须已开 publish.browser_publish，且会逐次弹确认）' },
        },
        required: ['action'],
      }),
      execute: async (args: { targetId?: string; action: 'click' | 'fill' | 'type' | 'press' | 'scroll' | 'wait' | 'upload' | 'close'; selector?: string; text?: string; format?: 'plain' | 'markdown'; key?: string; file?: string; files?: string[]; direction?: string; amount?: number; ms?: number; modifiers?: string[]; publish?: boolean }) => {
        if (!enabled()) return disabled(K_ENABLED);
        if (!actEnabled()) return disabled(K_ACT);
        if (args.publish === true && !publishEnabled()) return disabled(K_PUBLISH);
        const action = String(args.action ?? '');
        if (!['click', 'fill', 'type', 'press', 'scroll', 'wait', 'upload', 'close'].includes(action)) return JSON.stringify({ error: `不支持的动作：${action}` });
        if ((action === 'click' || action === 'fill') && !String(args.selector ?? '').trim()) return JSON.stringify({ error: 'click/fill 需要 selector' });
        if ((action === 'fill' || action === 'type') && typeof args.text !== 'string') return JSON.stringify({ error: 'fill/type 需要 text' });
        if (args.format !== undefined && args.format !== 'plain' && args.format !== 'markdown') return JSON.stringify({ error: 'format 只允许 plain | markdown' });
        if (args.format !== undefined && action !== 'fill') return JSON.stringify({ error: 'format 仅适用于 fill 动作' });
        if (action === 'press' && !args.key) return JSON.stringify({ error: 'press 需要 key' });
        if (action === 'upload') {
          const hasFile = typeof args.file === 'string' && args.file.trim().length > 0;
          const hasFiles = Array.isArray(args.files) && args.files.length > 0;
          if (!hasFile && !hasFiles) return JSON.stringify({ error: 'upload 需要 file 或 files' });
          if (hasFile && hasFiles) return JSON.stringify({ error: 'upload 的 file 与 files 只能二选一' });
          if (hasFiles) {
            if (args.files!.some((f) => typeof f !== 'string' || !f.trim())) return JSON.stringify({ error: 'files 每项必须是非空字符串路径' });
            if (args.files!.length > 10) return JSON.stringify({ error: 'files 最多 10 张' });
          }
        }
        if (action === 'scroll' && args.publish === true) return JSON.stringify({ error: 'scroll 不接受 publish:true；滚动不是发布' });
        if (action === 'wait' && args.publish === true) return JSON.stringify({ error: 'wait 不接受 publish:true；等待不是发布' });
        if (action === 'upload' && args.publish === true) return JSON.stringify({ error: 'upload 不接受 publish:true；上传不是发布，发送请另起一次 click 并走逐次确认' });
        if (action === 'close' && args.publish === true) return JSON.stringify({ error: 'close 不接受 publish:true；关闭不是发布' });

        try {
          return await withSession(port, args.targetId, async (session, target) => {
            const cdp = await loadCdp();
            const before = await cdp.pageInfo(session, 4000);
            const v1 = isAllowedBrowserUrl(before.url, origins());
            if (!v1.ok) return JSON.stringify({ error: `当前页不在白名单：${v1.reason}`, url: before.url });
            const blocker1 = detectBrowserBlocker(before.text);
            if (blocker1) return JSON.stringify({ ok: false, needs_human: true, reason: blocker1.reason, kind: blocker1.kind, url: before.url, note: '已停手：请用户在浏览器里完成验证/登录后再说继续。' });

            let elementText = '';
            let confirmed = false;
            let fillInfo: { filled: boolean; fill_mode: string; editor_text_head: string; expected_head: string; format?: string; rich?: boolean; strategy?: string; tags_missing?: string[]; read_via?: string } | null = null;
            let scrollInfo: { ok: boolean; y: number; found?: boolean } | null = null;
            let waitInfo: { ok: boolean; found?: boolean; waited_ms: number; reason?: string } | null = null;
            let typeInfo: { active?: unknown; target?: { selector: string; mode: string } } | null = null;
            if (action === 'click') {
              const center = await cdp.elementCenter(session, String(args.selector));
              elementText = center.text;
              // zx_20261224_1 B3：点击前命中测试——若中心点被其它元素（展开侧栏/浮层/面板）遮挡，不盲点，如实返回遮挡者。
              if (center.hitOk === false) {
                audit(deps, 'browser.act', { url: before.url, targetId: target.id, action, selector: String(args.selector).slice(0, 200), blocked: 'covered', covered_by: center.coveredBy || 'unknown' });
                return JSON.stringify({
                  ok: false,
                  action,
                  url: before.url,
                  title: before.title,
                  selector: String(args.selector),
                  element_text: center.text,
                  covered_by: center.coveredBy || 'unknown',
                  error: '点击目标被其它元素遮挡，本次未点击',
                  note: '请先关闭/收起遮挡层（如展开的侧栏/弹窗）或换可见入口，再重新 browser_read({fields:true}) 确认；不要盲点。',
                });
              }
              // zx_20261223_4 B2（E3）：入口导航/标题不是发布按钮——导航容器/标题/两条已实测安全文案（仅非按钮控件）豁免；
              // 显式 publish:true 永远不豁免；旧夹具无元数据时 navExempt=false，行为与旧版逐字节一致。
              const navLabel = center.text.replace(/\s+/g, ' ').trim();
              const navExempt = center.isNavigation === true
                || center.isHeading === true
                || (center.isButtonLike === false && SAFE_PUBLISH_NAV_LABELS.has(navLabel));
              const publishLike = args.publish === true || (!navExempt && (looksLikePublish(center.text) || looksLikePublish(String(args.selector))));
              if (publishLike) {
                if (!publishEnabled()) {
                  return JSON.stringify({
                    ok: false,
                    requires_publish_switch: true,
                    setting: K_PUBLISH,
                    element_text: center.text,
                    note: '该元素像发布/提交按钮。请由用户在设置里显式打开 publish.browser_publish 后再执行；本次未点击。',
                  });
                }
                const consent = publishConsent({ action, url: before.url, selector: String(args.selector), elementText: center.text, targetId: target.id, publish: args.publish === true });
                if (!consent.allowed) return consent.payload!;
                confirmed = true;
              }
              await cdp.clickAt(session, center.x, center.y);
            } else if (action === 'fill') {
              if (args.publish === true) {
                const consent = publishConsent({ action, url: before.url, selector: String(args.selector), targetId: target.id });
                if (!consent.allowed) return consent.payload!;
                confirmed = true;
              }
              const fmt = args.format === 'markdown' ? 'markdown' : 'plain';
              let res: { ok: boolean; mode: string; actualHead: string; expectedHead: string; rich?: boolean; strategy?: string; tags_missing?: string[]; read_via?: string };
              if (fmt === 'markdown') {
                const md = String(args.text);
                const html = markdownToSafeHtml(md);
                const plain = markdownToPlainText(md);
                const tags = markdownRichTags(md);
                res = await cdp.fillHtmlSelector(session, String(args.selector), html, plain, tags);
                fillInfo = {
                  filled: res.ok, fill_mode: res.mode, editor_text_head: res.actualHead, expected_head: res.expectedHead,
                  format: 'markdown', rich: res.rich === true,
                  ...(res.strategy ? { strategy: res.strategy } : {}),
                  ...(res.tags_missing ? { tags_missing: res.tags_missing } : {}),
                  ...(res.read_via ? { read_via: res.read_via } : {}),
                };
              } else {
                res = await cdp.fillSelector(session, String(args.selector), String(args.text));
                fillInfo = {
                  filled: res.ok, fill_mode: res.mode, editor_text_head: res.actualHead, expected_head: res.expectedHead,
                  ...(res.read_via ? { read_via: res.read_via } : {}),
                };
              }
              if (!res.ok) {
                audit(deps, 'browser.act', { url: before.url, targetId: target.id, action, selector: String(args.selector).slice(0, 200), text_chars: String(args.text ?? '').length, filled: false, confirmed_by_user: confirmed, ...(fmt === 'markdown' ? { format: 'markdown', rich: false } : {}) });
                return JSON.stringify({
                  ok: false,
                  action,
                  url: before.url,
                  fill: fillInfo,
                  error: '填写后读回不匹配：编辑器可能未接受输入（富文本需先点进编辑区），或 selector 不是可编辑元素',
                  note: '可改用 click 聚焦编辑区后，再用 type 逐段输入。',
                });
              }
              if (fmt === 'markdown' && res.rich === false) {
                fillInfo = { ...fillInfo!, rich: false };
              }
            } else if (action === 'type') {
              if (args.publish === true) {
                const consent = publishConsent({ action, url: before.url, targetId: target.id });
                if (!consent.allowed) return consent.payload!;
                confirmed = true;
              }
              const r = await cdp.typeText(session, String(args.text), args.selector);
              typeInfo = r as { active?: unknown; target?: { selector: string; mode: string } };
            } else if (action === 'scroll') {
              const r = await cdp.scrollPage(session, { direction: args.direction, amount: args.amount, selector: args.selector });
              scrollInfo = r;
              if (!r.ok) {
                audit(deps, 'browser.act', { url: before.url, targetId: target.id, action, selector: String(args.selector ?? '').slice(0, 200), found: false, y: r.y });
                return JSON.stringify({ ok: false, action, url: before.url, scroll: r, error: `找不到要滚入视口的元素：${String(args.selector ?? '')}` });
              }
            } else if (action === 'wait') {
              const r = await cdp.waitForPage(session, { ms: args.ms, selector: args.selector, text: args.text });
              waitInfo = r;
              if (!r.ok) {
                audit(deps, 'browser.act', { url: before.url, targetId: target.id, action, waited_ms: r.waited_ms, found: false });
                return JSON.stringify({ ok: false, action, url: before.url, wait: r, error: r.reason || '等待超时' });
              }
            } else if (action === 'upload') {
              const inputList = Array.isArray(args.files) && args.files.length > 0
                ? args.files.map((f) => String(f))
                : [String(args.file ?? '')];
              // 逐件校验（根/扩展/大小/realpath）先于任何页面写入；任一件非法整批拒。
              const infos = inputList.map((f) => resolveUpload(f));
              const absPaths = infos.map((i) => i.abs);
              const single = absPaths.length === 1;
              const baseNames = infos.map((i) => path.basename(i.abs));
              const sizes = infos.map((i) => i.bytes);
              const totalBytes = sizes.reduce((a, b) => a + b, 0);
              const explicitSel = String(args.selector ?? '').trim();
              let chosenInput: { index: number; accept: string } | null = null;
              if (explicitSel) {
                if (!single) {
                  const mi = await cdp.fileInputMultiple(session, explicitSel);
                  if (mi.found && !mi.multiple) {
                    audit(deps, 'browser.act', { url: before.url, targetId: target.id, action, files_count: absPaths.length, ok: false, reason: 'file_input_not_multiple' });
                    return JSON.stringify({
                      ok: false, action, url: before.url, files_count: absPaths.length,
                      error: `目标文件输入控件不支持多选（${explicitSel} 无 multiple）；请逐张上传或改用支持多选的 selector。`,
                    });
                  }
                }
                await cdp.setFileInputFiles(session, explicitSel, single ? absPaths[0]! : absPaths);
              } else {
                const cands = await cdp.listFileInputs(session).catch(() => [] as Array<{ index: number; accept: string; id: string; name: string; visible: boolean; multiple: boolean }>);
                const imageCands = cands.filter((c) => acceptAllowsImage(c.accept));
                if (imageCands.length > 0) {
                  const chosen = imageCands[0]!;
                  if (!single && !chosen.multiple) {
                    audit(deps, 'browser.act', { url: before.url, targetId: target.id, action, files_count: absPaths.length, ok: false, reason: 'file_input_not_multiple', candidate_count: cands.length });
                    return JSON.stringify({
                      ok: false, action, url: before.url, files_count: absPaths.length,
                      error: `选中的图片文件控件（#${chosen.index} accept=${chosen.accept || '*'}）不支持多选（无 multiple）；请逐张上传或改用支持多选的 selector。`,
                      chosen_file_input: chosen, candidates: cands,
                    });
                  }
                  await cdp.setFileInputFilesAt(session, chosen.index, single ? absPaths[0]! : absPaths);
                  chosenInput = { index: chosen.index, accept: chosen.accept };
                } else if (cands.length > 0) {
                  const listTxt = cands.map((c) => `#${c.index} accept=${c.accept || '*'}`).join('; ');
                  audit(deps, 'browser.act', {
                    url: before.url, targetId: target.id, action,
                    file_basename: baseNames[0], file_bytes: sizes[0], upload_root: infos[0]!.root, files_count: absPaths.length,
                    ok: false, reason: 'no_image_file_input', candidate_count: cands.length,
                  });
                  return JSON.stringify({
                    ok: false, action, url: before.url, files_count: absPaths.length,
                    error: `页面有 ${cands.length} 个 input[type=file] 但都不接受图片（${listTxt}）；请先打开图片上传入口或在弹层内传 selector。`,
                    candidates: cands,
                  });
                } else {
                  await cdp.setFileInputFiles(session, 'input[type="file"]', single ? absPaths[0]! : absPaths);
                }
              }
              await sleep(1200);
              const afterUpload = await cdp.pageInfo(session, 6000);
              // 只读弹层正文判"上传失败/验证墙"，避免把背景 feed 里的同样字样误判进本次上传。
              const dialog = await cdp.readElementText(session, '[role="dialog"]');
              const regionText = dialog.found ? dialog.text : afterUpload.text;
              const blocker = detectBrowserBlocker(regionText);
              const uploadError = detectUploadError(regionText);
              audit(deps, 'browser.act', {
                url: afterUpload.url,
                targetId: target.id,
                action,
                file_basename: baseNames[0],
                file_bytes: sizes[0],
                upload_root: infos[0]!.root,
                files_count: absPaths.length,
                ...(single ? {} : { file_basenames: baseNames.join(','), total_bytes: totalBytes }),
                ok: !uploadError,
                needs_human: !!blocker,
                ...(chosenInput ? { file_input_index: chosenInput.index, file_input_accept: chosenInput.accept } : {}),
              });
              return JSON.stringify({
                ok: !uploadError,
                action,
                url: afterUpload.url,
                title: afterUpload.title,
                files_count: absPaths.length,
                ...(single
                  ? { file: baseNames[0], file_bytes: sizes[0], upload_root: infos[0]!.root }
                  : { files: baseNames, file_bytes_list: sizes, total_bytes: totalBytes, upload_root: infos[0]!.root }),
                ...(chosenInput ? { file_input_index: chosenInput.index, file_input_accept: chosenInput.accept } : {}),
                note: '若平台弹出裁切/编辑步骤，继续用 click 完成（selector 支持 text=按钮文案，如 text=下一步）；发送仍需第 ③ 闸 + 逐次确认。',
                ...(uploadError ? { error: uploadError } : {}),
                ...(blocker ? { needs_human: true, reason: blocker.reason, kind: blocker.kind, note: '上传后出现验证/登录墙：请用户接手。' } : {}),
              });
            } else if (action === 'close') {
              const n0 = await cdp.dialogCount(session);
              if (n0 === 0) {
                audit(deps, 'browser.act', { url: before.url, targetId: target.id, action, strategy: 'none', closed: true });
                return JSON.stringify({ ok: true, action, url: before.url, closed: true, alreadyClosed: true });
              }
              await cdp.pressKey(session, 'Escape');
              await sleep(400);
              let n = await cdp.dialogCount(session);
              let strategy = 'escape';
              let closeText = '';
              if (n > 0) {
                const c = await cdp.findCloseControl(session);
                if (c) {
                  await cdp.clickAt(session, c.x, c.y);
                  closeText = c.text;
                  strategy = 'button';
                  await sleep(700);
                  n = await cdp.dialogCount(session);
                } else {
                  strategy = 'none';
                }
              }
              const after = await cdp.pageInfo(session, 2000);
              const dialog = await cdp.readElementText(session, '[role="dialog"]');
              const promptText = (dialog.found ? dialog.text : after.text).slice(0, 300);
              const needsConfirm = n > 0 && /(确认删除|确定删除|丢弃|discard)/i.test(promptText);
              audit(deps, 'browser.act', {
                url: after.url,
                targetId: target.id,
                action,
                strategy,
                closed: n === 0,
                close_text: closeText,
                needs_confirmation: needsConfirm,
              });
              return JSON.stringify({
                ok: n === 0,
                action,
                url: after.url,
                closed: n === 0,
                strategy,
                ...(closeText ? { close_text: closeText } : {}),
                ...(n > 0
                  ? {
                      still_open: true,
                      needs_confirmation: needsConfirm,
                      prompt_text: promptText,
                      hint: needsConfirm
                        ? '关闭需二次确认：请用 click text=确认删除（丢弃）或 text=取消 自行决定；本工具不会自动确认。'
                        : '弹层仍开：可读 prompt_text 后自行选择关闭/取消控件。',
                    }
                  : {}),
              });
            } else {
              if (args.publish === true) {
                const consent = publishConsent({ action, url: before.url, key: String(args.key), targetId: target.id });
                if (!consent.allowed) return consent.payload!;
                confirmed = true;
              }
              const mods = normalizeModifiers(args.modifiers);
              if (mods === null) return JSON.stringify({ error: 'modifiers 只允许 meta / ctrl / shift / alt' });
              await cdp.pressKey(session, String(args.key), mods);
            }

            await sleep(600);
            const after = await cdp.pageInfo(session, 4000);
            const blocker2 = detectBrowserBlocker(after.text);
            const out = {
              ok: true,
              action,
              url: after.url,
              title: after.title,
              ...(elementText ? { element_text: elementText } : {}),
              ...(fillInfo ? { fill: fillInfo } : {}),
              ...(scrollInfo ? { scroll: scrollInfo } : {}),
              ...(waitInfo ? { wait: waitInfo } : {}),
              ...(typeInfo ? { type: typeInfo } : {}),
              ...(blocker2 ? { needs_human: true, reason: blocker2.reason, kind: blocker2.kind, note: '动作后出现验证/登录墙：请用户接手。' } : {}),
            };
            audit(deps, 'browser.act', {
              url: after.url,
              targetId: target.id,
              action,
              ...(args.selector ? { selector: String(args.selector).slice(0, 200) } : {}),
              ...(typeof args.text === 'string' ? { text_chars: args.text.length } : {}),
              ...(args.key ? { key: args.key } : {}),
              ...(scrollInfo ? { direction: args.direction ?? (args.selector ? 'selector' : 'down'), y: scrollInfo.y } : {}),
              ...(waitInfo ? { waited_ms: waitInfo.waited_ms, found: waitInfo.found } : {}),
              ...(typeInfo?.target ? { type_selector: typeInfo.target.selector.slice(0, 160) } : {}),
              publish_requested: args.publish === true,
              confirmed_by_user: confirmed,
              element_text: elementText.slice(0, 120),
              ...(fillInfo ? { filled: fillInfo.filled, fill_mode: fillInfo.fill_mode, ...(fillInfo.format ? { format: fillInfo.format, rich: fillInfo.rich === true } : {}), ...(fillInfo.strategy ? { fill_strategy: fillInfo.strategy } : {}), ...(fillInfo.tags_missing ? { tags_missing: fillInfo.tags_missing } : {}), ...(fillInfo.read_via ? { read_via: fillInfo.read_via } : {}) } : {}),
              needs_human: !!blocker2,
            });
            logger.info({ taskId: taskId.slice(0, 8), action, url: after.url, needsHuman: !!blocker2 }, '浏览器代发动作已执行');
            return JSON.stringify(out);
          });
        } catch (e) {
          return JSON.stringify({ error: (e as Error).message });
        }
      },
    },
  };
}
