/** 类型声明：供管理端复用 `scripts/ads-publish.mjs` 的唯一校验真源（实现仍在该 .mjs 内）。 */
export const CAMPAIGN_LIMITS: { title: number; body: number; cta_label: number; target_url: number; surfaces: number; id: number };
export function isSafeHttpsUrl(raw: unknown): boolean;
export function loadAdsFile(filePath?: string): { version?: unknown; enabled?: unknown; updated_at?: unknown; campaigns?: unknown[] };
export function validateAds(data: unknown): string[];
