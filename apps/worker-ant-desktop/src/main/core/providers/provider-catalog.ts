/**
 * zx_20261202_1 S7（方案 §4.4「未适配厂商 ⇒ 明确错误码 + 可申请适配」）: **厂商目录（唯一真源）**。
 *
 * 本文件回答两个问题，且**只回答这两个**：
 *   ① 本机**已适配**哪些云厂商（可直接注册 `DeviceProvider`）——`SUPPORTED_PROVIDERS`；
 *   ② 用户问到的**其它厂商**怎么办——`UNSUPPORTED_PROVIDERS`（登记在册、**不承诺工期**）+
 *      `unsupportedProviderResult(id)` 给出**明确错误码与可申请的下一步**（不超时、不静默失败、不猜）。
 *
 * ## 四条纪律的第 3 条落点（方案 §4.4 原文："未适配厂商 ⇒ 明确错误码 + '可申请适配'，不静默失败"）
 * · **不静默失败**：调用方拿到 `{ ok:false, code:'E_PROVIDER_UNSUPPORTED', result:'…可申请适配…' }`，
 *   界面/回执能把"为什么不行、下一步做什么"原样上屏；
 * · **不超时**：这里不发起任何网络请求（纯查表），所以"未适配"永远立刻返回，不会挂 10 秒；
 * · **不猜**：`isKnownProvider()` 只对**已适配**的 id 为真；未适配登记表里的 id **一律为假**——
 *   避免"登记过就当能控"这种自欺（登记 ≠ 适配）。
 *
 * ⚠ 本文件**不 import 任何厂商实现**（否则加一家厂商就要改本文件两次）。厂商实现在
 *   `midea-cloud.ts` / `xiaomi-miot.ts` / `tuya-cloud.ts`，各自注册、各自实现 `DeviceProvider`。
 */

import { PROVIDER_DESCRIPTORS, descriptorOf, supportedProviderIds, type ProviderId } from './provider-descriptors.js';

/** 厂商状态：`supported` = 本机已有适配实现；`unsupported` = 仅登记（可申请适配，不承诺工期）。 */
export type ProviderStatus = 'supported' | 'unsupported';

/** 目录里的一条（面板/回执可直接上屏）。 */
export interface ProviderCatalogEntry {
  id: string;
  label: string;
  status: ProviderStatus;
  /** 人话补充：已适配的写"用哪个文件/什么协议"，未适配的写"可申请适配，不承诺工期"。 */
  note: string;
}

/** 未适配厂商的**唯一错误码**（机器可读；界面据此给"申请适配"入口）。 */
export const E_PROVIDER_UNSUPPORTED = 'E_PROVIDER_UNSUPPORTED';

/**
 * **已适配**厂商——**从描述符派生**（`provider-descriptors.ts` 是唯一真源）。
 * 本文件不再手抄 id/label；新增一家只改描述符。
 */
export const SUPPORTED_PROVIDER_IDS: readonly ProviderId[] = supportedProviderIds();
export type SupportedProviderId = ProviderId;

/** 已适配的目录项（与描述符一一对应；label 用厂商自称，面板上分不清就是没适配好）。 */
const SUPPORTED_ENTRIES: readonly ProviderCatalogEntry[] = PROVIDER_DESCRIPTORS.map((d) => ({
  id: d.id,
  label: d.label,
  status: 'supported' as const,
  note: `已适配：${d.note}`,
}));

/**
 * **未适配登记表**——只登记、只给明确拒；**不承诺工期**（方案 §4.4 原文）。
 * 新增一行不影响任何判定逻辑（`isKnownProvider` 仍然为假）。
 *
 * 覆盖面（zx_20261208_1 S5 / G9）：父题面列出的国内外三方平台在此**逐家登记**，
 * 目的是让"用户问到某家"时能给出"本机暂未适配该厂商云（可申请适配）"，而不是
 * "本机目录里也没有这家厂商"。**登记 ≠ 适配**：这里每一条 `isKnownProvider()` 都为假。
 */
const UNSUPPORTED_ENTRIES: readonly ProviderCatalogEntry[] = [
  // ---- 原有 6 家（S7 首次登记）----
  { id: 'haier', label: '海尔', status: 'unsupported', note: '未适配：可申请适配，不承诺工期。' },
  // 格力：S5 首批三家之一。2026-12-08 用户裁定「无公开云 API/开放平台可申请」⇒ 不逆向私有协议（方案 §5.3 红线）。
  { id: 'gree', label: '格力', status: 'unsupported', note: '未适配：格力无公开云 API/开放平台可申请（2026-12-08 裁定），不做厂商私有协议逆向；可申请适配，不承诺工期。' },
  { id: 'hisense', label: '海信', status: 'unsupported', note: '未适配：可申请适配，不承诺工期。' },
  { id: 'aux', label: '奥克斯', status: 'unsupported', note: '未适配：可申请适配，不承诺工期。' },
  { id: 'tcl', label: 'TCL', status: 'unsupported', note: '未适配：可申请适配，不承诺工期。' },
  { id: 'midea-legacy', label: '美的（旧版 M-Smart）', status: 'unsupported', note: '未适配：旧版协议不逆向（方案 §5 S7「不做厂商私有协议逆向」），可申请适配。' },
  // ---- S5 / G9 补齐：父题面清单里其余 37 家（仅登记，统一沿用既有文案）----
  { id: 'huawei-fusionsolar', label: '华为智能光伏', status: 'unsupported', note: '未适配：可申请适配，不承诺工期。' },
  { id: 'changhong-meiling', label: '长虹美菱智汇家', status: 'unsupported', note: '未适配：可申请适配，不承诺工期。' },
  { id: 'jomoo', label: '九牧', status: 'unsupported', note: '未适配：可申请适配，不承诺工期。' },
  { id: 'jingyu', label: '晶御智能', status: 'unsupported', note: '未适配：可申请适配，不承诺工期。' },
  { id: 'daikin', label: '大金', status: 'unsupported', note: '未适配：可申请适配，不承诺工期。' },
  { id: 'hitachi', label: '日立智家', status: 'unsupported', note: '未适配：可申请适配，不承诺工期。' },
  { id: 'panasonic', label: '松下', status: 'unsupported', note: '未适配：可申请适配，不承诺工期。' },
  { id: 'ewelink', label: '易微联', status: 'unsupported', note: '未适配：可申请适配，不承诺工期。' },
  { id: 'joyoung', label: '九阳', status: 'unsupported', note: '未适配：可申请适配，不承诺工期。' },
  { id: 'fotile', label: '方太', status: 'unsupported', note: '未适配：可申请适配，不承诺工期。' },
  { id: 'vanward', label: '万和智能', status: 'unsupported', note: '未适配：可申请适配，不承诺工期。' },
  { id: 'angel', label: '安吉尔', status: 'unsupported', note: '未适配：可申请适配，不承诺工期。' },
  { id: 'vatti', label: '华帝', status: 'unsupported', note: '未适配：可申请适配，不承诺工期。' },
  { id: 'zhihuiyun', label: '智汇云', status: 'unsupported', note: '未适配：可申请适配，不承诺工期。' },
  { id: 'bofen', label: '博芬智能', status: 'unsupported', note: '未适配：可申请适配，不承诺工期。' },
  { id: 'macro', label: '万家乐', status: 'unsupported', note: '未适配：可申请适配，不承诺工期。' },
  { id: 'xiaxun', label: '夏讯科技', status: 'unsupported', note: '未适配：可申请适配，不承诺工期。' },
  { id: 'fastcon', label: 'Fastcon', status: 'unsupported', note: '未适配：可申请适配，不承诺工期。' },
  { id: 'yeedi', label: 'yeedi', status: 'unsupported', note: '未适配：可申请适配，不承诺工期。' },
  { id: 'ecovacs', label: '科沃斯', status: 'unsupported', note: '未适配：可申请适配，不承诺工期。' },
  { id: 'hailieniao', label: '海烈鸟', status: 'unsupported', note: '未适配：可申请适配，不承诺工期。' },
  { id: 'tianmian', label: '添眠', status: 'unsupported', note: '未适配：可申请适配，不承诺工期。' },
  { id: 'aimeng', label: '爱梦', status: 'unsupported', note: '未适配：可申请适配，不承诺工期。' },
  { id: 'petkit', label: '小佩', status: 'unsupported', note: '未适配：可申请适配，不承诺工期。' },
  { id: 'colmo', label: 'COLMO', status: 'unsupported', note: '未适配：可申请适配，不承诺工期。' },
  { id: 'rinnai', label: '林内', status: 'unsupported', note: '未适配：可申请适配，不承诺工期。' },
  { id: 'robam', label: '老板电器', status: 'unsupported', note: '未适配：可申请适配，不承诺工期。' },
  { id: 'arrow', label: '箭牌家居集团', status: 'unsupported', note: '未适配：可申请适配，不承诺工期。' },
  { id: 'aucma', label: '澳柯玛', status: 'unsupported', note: '未适配：可申请适配，不承诺工期。' },
  { id: 'aosmith', label: 'AO史密斯', status: 'unsupported', note: '未适配：可申请适配，不承诺工期。' },
  { id: 'miele', label: '美诺', status: 'unsupported', note: '未适配：可申请适配，不承诺工期。' },
  { id: 'hisense-lovehome', label: '海信爱家', status: 'unsupported', note: '未适配：可申请适配，不承诺工期。' },
  { id: 'deye', label: '德业', status: 'unsupported', note: '未适配：可申请适配，不承诺工期。' },
  { id: 'hotata', label: '好太太智联', status: 'unsupported', note: '未适配：可申请适配，不承诺工期。' },
  { id: 'noritz', label: '能率温暖家', status: 'unsupported', note: '未适配：可申请适配，不承诺工期。' },
  { id: 'pentair', label: '滨特尔', status: 'unsupported', note: '未适配：可申请适配，不承诺工期。' },
  { id: 'aligenie', label: '阿里（天猫精灵）', status: 'unsupported', note: '未适配：可申请适配，不承诺工期。' },
];

/** 全量目录（已适配在前，未适配在后——面板按此序渲染，不另排）。 */
export const PROVIDER_CATALOG: readonly ProviderCatalogEntry[] = [...SUPPORTED_ENTRIES, ...UNSUPPORTED_ENTRIES];

/** 按 id 取目录项；查无 ⇒ `null`（不认识就说"不认识"，不造一条默认项）。 */
export function providerCatalogEntry(id: string): ProviderCatalogEntry | null {
  const key = String(id ?? '').trim();
  if (!key) return null;
  return PROVIDER_CATALOG.find((e) => e.id === key) ?? null;
}

/**
 * 该 id 是否**已适配**（= 可注册 `DeviceProvider`）。
 * ⚠ **登记 ≠ 适配**：未适配登记表里的 id（如 `haier`）在这里**为假**——这正是本轮要的语义。
 */
export function isKnownProvider(id: string): boolean {
  return descriptorOf(id) != null;
}

/**
 * 未适配厂商的**标准答复**（唯一构造处）。
 *
 * 返回 `{ ok:false, code, result }`：
 * · `code` 恒为 `E_PROVIDER_UNSUPPORTED`（机器可读，界面用它找"申请适配"入口）；
 * · `result` 是人话，**必含"可申请适配"**，并明说"未发出任何网络请求"（不超时的证据）。
 *
 * ⚠ 这里**不抛异常**：未适配是一种**正常结果**（用户问了别家），不是崩溃。
 */
export function unsupportedProviderResult(id: string): { ok: false; code: string; result: string } {
  const key = String(id ?? '').trim();
  const entry = providerCatalogEntry(key);
  const who = entry ? `${entry.label}（${entry.id}）` : `厂商「${key || '（空）'}」`;
  const known = entry ? '本机暂未适配该厂商云。' : '本机目录里也没有这家厂商。';
  return {
    ok: false,
    code: E_PROVIDER_UNSUPPORTED,
    result: `${who}未适配：${known}可申请适配（不承诺工期）；本次未发出任何网络请求，也未猜测设备或动作。`,
  };
}
