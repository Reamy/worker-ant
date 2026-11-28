/**
 * zx_20261125_1 批5「知·我」：**当前用户的单一真源**（渲染层）。
 *
 * 病根：偏好页/偏好向导各自内联 `getUserId()`，解不出 token 就回落 `'default'`；
 *   真库里管理员有 17 条 `user_id=e2276f2a…` 的 semantic 偏好，而 `user_id='default'` 为 0 条
 *   ⇒ 用户看到的是"偏好没了"，且任何新写都落到一个**没人认领的**占位 id 上。
 *
 * 本模块只回答"现在是谁"：
 *   · Electron：`window.electronAPI.getToken()` → 解 JWT payload 的 `sub`/`id`；解不出再问
 *     main 的 `auth:me`（同一份 `_cachedToken` 的解码结果，不解密/不猜）。
 *   · Web：`localStorage.token` → 同一个解码函数。
 *   · 都没有 ⇒ `null`。**绝不返回 `'default'`**——未知就是未知，页面据此禁用写口。
 *
 * 零 electron / 零运行时依赖：`decodeUserId` 是纯函数，受控回归可直跑真实现。
 */

/** JWT 里我们认得的身份字段（payload 的其余键原样保留）。 */
export interface TokenPayload {
  sub?: unknown;
  id?: unknown;
  email?: unknown;
  name?: unknown;
  role?: unknown;
  [key: string]: unknown;
}

/** base64url 段 → UTF-8 字符串；坏段返回 null（不猜）。 */
function b64urlDecode(segment: string): string | null {
  try {
    const normalized = segment.replace(/-/g, '+').replace(/_/g, '/');
    const padded = normalized + '='.repeat((4 - (normalized.length % 4)) % 4);
    const binary = atob(padded);
    // atob 给的是 latin1 字节串；payload 里可能有中文（name），按 UTF-8 还原。
    const bytes = Uint8Array.from(binary, (c) => c.charCodeAt(0));
    return new TextDecoder('utf-8').decode(bytes);
  } catch {
    return null;
  }
}

/**
 * 解 JWT **payload**（第二段）为对象。仅解码，**不验签**——调用方只拿它做"是谁"的提示，
 * 真正的鉴权仍在 main/ANS。形状不合法（段数≠3 / 非对象 / 非 JSON）⇒ `null`。
 */
export function decodeJwtPayload(token: string | null | undefined): TokenPayload | null {
  if (typeof token !== 'string') return null;
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  const raw = b64urlDecode(parts[1] ?? '');
  if (!raw) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    return parsed as TokenPayload;
  } catch {
    return null;
  }
}

/** 从 token 取用户 id（`sub` 优先、其次 `id`）；取不到 ⇒ `null`（**不回落 `'default'`**）。 */
export function decodeUserId(token: string | null | undefined): string | null {
  const payload = decodeJwtPayload(token);
  if (!payload) return null;
  for (const key of ['sub', 'id'] as const) {
    const value = payload[key];
    if (typeof value === 'string' && value.trim() !== '') return value.trim();
    if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  }
  return null;
}

/** `auth:me` 的返回形状（只取 id；其余字段供将来的展示用，不在此猜）。 */
interface AuthMeResult {
  user?: { id?: unknown } | null;
}

/**
 * 当前用户 id。
 *
 * Electron 路径：token 解码失败（缺失/坏 token）才调 `auth:me` 兜底——两者同源于 main 的
 * `_cachedToken`，不存在"第二个身份源"。Web 路径只读 `localStorage.token`。
 * 任何异常/无 token ⇒ `null`，**不编身份**。
 */
export async function currentUserId(): Promise<string | null> {
  try {
    const api = typeof window !== 'undefined' ? window.electronAPI : undefined;
    if (api) {
      let token: string | null = null;
      try {
        token = await api.getToken();
      } catch {
        token = null;
      }
      const fromToken = decodeUserId(token);
      if (fromToken) return fromToken;

      try {
        const me = (await api.me?.()) as AuthMeResult | undefined;
        const id = me?.user?.id;
        if (typeof id === 'string' && id.trim() !== '') return id.trim();
      } catch {
        /* auth:me 不可用 ⇒ 如实未知 */
      }
      return null;
    }

    const webToken = typeof localStorage !== 'undefined' ? localStorage.getItem('token') : null;
    return decodeUserId(webToken);
  } catch {
    return null;
  }
}
