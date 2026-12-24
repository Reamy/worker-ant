/**
 * zx_20261223_6（重复确认交互摩擦）：**恢复时自动带入原被确认参数**（零依赖纯函数，rr 可直引）。
 *
 * 病根（2026-12-23 任务 `5cfc7700`）：用户点「允许这次发布」后，模型被上下文压缩/遗忘
 * 原调用参数，重新从 fields 取了个 CSS selector 去点同一个按钮 ⇒ 指纹变化 ⇒ 又弹一次确认；
 * 用户为此重复允许 3 次。`context_json.browser_publish_pending` 本就记着原调用，只是从没被
 * 带进恢复消息里。
 *
 * 本模块在 resume 时读 `browser_publish_pending` + `pause_response`：
 *   · 用户已允许（含 允许|同意|发吧|可以）⇒ 生成 `[待回放]` 横幅，逐字给出原 `browser_act` 参数；
 *   · 用户已拒绝（且非允许）⇒ 明确「不要重试」；
 *   · 无 pending / 无对应时刻的新回复 / 未明确允许或拒绝 ⇒ 空串（不误导）。
 * 不改指纹/放行判据——安全仍由 `browser.ts` 的 `publishConsent` 把关。
 */

export interface BrowserReplayArgs {
  action: string;
  selector?: string;
  targetId?: string;
  key?: string;
  publish?: true;
}

/** 从 `browser_publish_pending` 还原**可原样重放**的 browser_act 参数（缺字段不虚构）。 */
export function browserReplayArgs(pending: unknown): BrowserReplayArgs | null {
  if (!pending || typeof pending !== 'object' || Array.isArray(pending)) return null;
  const p = pending as Record<string, unknown>;
  const action = typeof p.action === 'string' ? p.action.trim() : '';
  if (!action) return null;
  const args: BrowserReplayArgs = { action };
  if (typeof p.selector === 'string' && p.selector) args.selector = p.selector;
  if (typeof p.target_id === 'string' && p.target_id) args.targetId = p.target_id;
  if (typeof p.key === 'string' && p.key) args.key = p.key;
  if (p.publish === true) args.publish = true;
  return args;
}

/** 构造恢复消息前置横幅；无/过期/未明确答复返回空串。 */
export function buildBrowserReplayBanner(ctx: Record<string, unknown> | null | undefined): string {
  const c = ctx && typeof ctx === 'object' ? ctx : {};
  const pending = c.browser_publish_pending;
  if (!pending || typeof pending !== 'object' || Array.isArray(pending)) return '';
  const p = pending as Record<string, unknown>;
  if (!p.fingerprint || typeof p.at !== 'number' || !Number.isFinite(p.at)) return '';
  const resp = c.pause_response;
  if (!resp || typeof resp !== 'object' || Array.isArray(resp)) return '';
  const r = resp as Record<string, unknown>;
  if (typeof r.at !== 'number' || !Number.isFinite(r.at) || r.at < p.at) return '';
  const text = String(r.value ?? '');
  const allow = /允许|同意|发吧|可以/.test(text);
  const deny = /拒绝|不要|别发|取消/.test(text);
  if (allow) {
    const args = browserReplayArgs(pending);
    if (!args) return '';
    const elem = typeof p.element_text === 'string' ? p.element_text : '';
    const tail = elem ? `（原被点元素文本：「${elem.slice(0, 80)}」）` : '';
    return `[待回放] 上一次 browser_act 的发布/提交逐次确认已获用户允许（回复：「${text.slice(0, 80)}」）。`
      + `请**原样重放**这次工具调用（不要改写任何参数，也不要先重读 fields 换 selector）：browser_act(${JSON.stringify(args)})${tail}。`
      + `重放成功后继续原步骤；若返回 denied/error 立即停手原样记录。`;
  }
  if (deny) {
    return '[待回放] 用户已拒绝上一次 browser_act 的发布/提交，不要重试、不要改写 selector；等待用户下一步指示。';
  }
  return '';
}
