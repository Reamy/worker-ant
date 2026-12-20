/**
 * zx_20261220_1 S2：在售购买 SKU 的**唯一真源**（桌面购买区 / 管理端签发 / 订单核验三处同引）。
 *
 * 价格与档位不手抄：`priceCny` 逐条取自 `PRICING.pro/team` 与 `EARLY_BIRD`（`assertPurchaseSkuConsistency`
 * 模块加载即核对，改价只改 `pricing.ts` 一处，不一致直接抛错）。
 * 面包多商品公开链接（5 个在售作品）集中在此；只允许 `https://*.mbd.pub`。
 * 纯常量 + 纯函数、零 electron、零 IO——rr 与 Electron 管理端均可直引。
 */
import { PRICING, EARLY_BIRD } from './pricing.js';
import { licenseDeviceCap } from './license.js';
import type { LicenseTier } from './feature-limits.js';

export type PurchaseSkuId = 'pro-monthly' | 'pro-yearly' | 'early-bird' | 'team-monthly' | 'team-yearly';

export interface PurchaseSku {
  id: PurchaseSkuId;
  /** 界面人话名（档位词 + 期限） */
  label: string;
  tier: LicenseTier;
  /** 人民币元；逐条派生自 pricing.ts */
  priceCny: number;
  /** 期限（天）；0 = 永久/买断 */
  termDays: number;
  /** 一次性买断（早鸟终身） */
  perpetual: boolean;
  /** 面包多商品公开链接（https://mbd.pub/...） */
  checkoutUrl: string;
  /** 一句说明（界面副文案） */
  summary: string;
}

/** 面包多 5 个在售作品（works id 1130156/1130162/1130164/1135099/1135102 对应的公开页）。 */
const MBD_BREAD = {
  proMonthly: 'https://mbd.pub/o/bread/YZaWkpduag==',
  proYearly: 'https://mbd.pub/o/bread/YZaWkpdvZg==',
  earlyBird: 'https://mbd.pub/o/bread/YZaWkpdvaA==',
  teamMonthly: 'https://mbd.pub/o/bread/YZaWl5ZybQ==',
  teamYearly: 'https://mbd.pub/o/bread/YZaWl5dpZg==',
} as const;

export const PURCHASE_SKUS: readonly PurchaseSku[] = [
  {
    id: 'pro-monthly',
    label: `${PRICING.pro.label} · 月付`,
    tier: 'pro',
    priceCny: PRICING.pro.priceMonthlyCny,
    termDays: 30,
    perpetual: false,
    checkoutUrl: MBD_BREAD.proMonthly,
    summary: `单机使用 ${PRICING.pro.priceMonthlyCny} 元/30 天，到期续费`,
  },
  {
    id: 'pro-yearly',
    label: `${PRICING.pro.label} · 年付`,
    tier: 'pro',
    priceCny: PRICING.pro.priceYearlyCny,
    termDays: 365,
    perpetual: false,
    checkoutUrl: MBD_BREAD.proYearly,
    summary: `单机使用 ${PRICING.pro.priceYearlyCny} 元/365 天`,
  },
  {
    id: 'early-bird',
    label: EARLY_BIRD.label,
    tier: EARLY_BIRD.appliesTier,
    priceCny: EARLY_BIRD.priceCny,
    termDays: 0,
    perpetual: true,
    checkoutUrl: MBD_BREAD.earlyBird,
    summary: `${EARLY_BIRD.note}（${EARLY_BIRD.priceCny} 元，限 ${EARLY_BIRD.seats} 席）`,
  },
  {
    id: 'team-monthly',
    label: `${PRICING.team.label} · 月付`,
    tier: 'team',
    priceCny: PRICING.team.priceMonthlyCny,
    termDays: 30,
    perpetual: false,
    checkoutUrl: MBD_BREAD.teamMonthly,
    summary: `团队授权包 ${PRICING.team.priceMonthlyCny} 元/30 天（≤${licenseDeviceCap('team')} 台）`,
  },
  {
    id: 'team-yearly',
    label: `${PRICING.team.label} · 年付`,
    tier: 'team',
    priceCny: PRICING.team.priceYearlyCny,
    termDays: 365,
    perpetual: false,
    checkoutUrl: MBD_BREAD.teamYearly,
    summary: `团队授权包 ${PRICING.team.priceYearlyCny} 元/365 天（≤${licenseDeviceCap('team')} 台）`,
  },
];

/** 只允许 https + 精确 mbd.pub 主机（或子域）+ 无凭据段。 */
export function isAllowedCheckoutUrl(raw: unknown): boolean {
  if (typeof raw !== 'string') return false;
  const s = raw.trim();
  if (!s || s.length > 500) return false;
  try {
    const u = new URL(s);
    if (u.protocol !== 'https:') return false;
    if (u.username || u.password) return false;
    const h = u.hostname.toLowerCase();
    return h === 'mbd.pub' || h.endsWith('.mbd.pub');
  } catch {
    return false;
  }
}

export function skuById(id: unknown): PurchaseSku | null {
  if (typeof id !== 'string') return null;
  return PURCHASE_SKUS.find((s) => s.id === id) ?? null;
}

/** 剩余天数/永久 → 到期 ISO（`null` = 永久）；非法 paidAt/非永久 ⇒ null（不编日期）。 */
export function expiresAtFor(sku: PurchaseSku, paidAtIso: string): string | null {
  if (sku.perpetual || sku.termDays <= 0) return null;
  const t = Date.parse(paidAtIso);
  if (!Number.isFinite(t)) return null;
  return new Date(t + sku.termDays * 86_400_000).toISOString();
}

/** 该 SKU 一份许可可绑设备上限（与 licenseDeviceCap 同源）。 */
export function deviceCapFor(sku: PurchaseSku): number {
  return licenseDeviceCap(sku.tier);
}

/** 模块加载即核对：SKU 价格/档位必须与 pricing.ts 同源一致；URL 必须合法。 */
export function assertPurchaseSkuConsistency(): void {
  const get = (id: PurchaseSkuId): PurchaseSku => {
    const s = PURCHASE_SKUS.find((x) => x.id === id);
    if (!s) throw new Error(`purchase-skus: missing sku ${id}`);
    return s;
  };
  if (get('pro-monthly').priceCny !== PRICING.pro.priceMonthlyCny) throw new Error('purchase-skus: pro-monthly price drift');
  if (get('pro-yearly').priceCny !== PRICING.pro.priceYearlyCny) throw new Error('purchase-skus: pro-yearly price drift');
  if (get('early-bird').priceCny !== EARLY_BIRD.priceCny) throw new Error('purchase-skus: early-bird price drift');
  if (get('early-bird').tier !== EARLY_BIRD.appliesTier) throw new Error('purchase-skus: early-bird tier drift');
  if (get('team-monthly').priceCny !== PRICING.team.priceMonthlyCny) throw new Error('purchase-skus: team-monthly price drift');
  if (get('team-yearly').priceCny !== PRICING.team.priceYearlyCny) throw new Error('purchase-skus: team-yearly price drift');
  for (const s of PURCHASE_SKUS) {
    if (!isAllowedCheckoutUrl(s.checkoutUrl)) throw new Error(`purchase-skus: invalid checkout url for ${s.id}`);
    if (s.perpetual && s.termDays !== 0) throw new Error(`purchase-skus: perpetual sku ${s.id} must have termDays=0`);
    if (!s.perpetual && s.termDays <= 0) throw new Error(`purchase-skus: finite sku ${s.id} must have termDays>0`);
  }
}

assertPurchaseSkuConsistency();
