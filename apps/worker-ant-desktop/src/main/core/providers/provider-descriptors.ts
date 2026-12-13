/**
 * zx_20261204_3 S4「器」：设备云厂商的**唯一描述符**——纯数据 + 纯函数，零网络、零 electron。
 *
 * 病根：`provider-catalog.ts` 说"已适配 tuya/midea/miot"，`device-cloud-accounts.ts` 的
 *   `CLOUD_ACCOUNT_PROVIDERS` 却只认 tuya/homeassistant，渲染层又只给两个按钮 ⇒ 美的/小米
 *   的 Provider 写好了却**配不了**。三处各有一份厂商词表，正是"词表第二落点"的典型。
 *
 * 本文件把四件事收成一处：
 *   ① 厂商 id / 人话标签 / 默认账号名；
 *   ② **非密配置字段**（落 `config_json`）；
 *   ③ **凭据字段**（落加密仓，永不回显）；
 *   ④ 测试连接方式（`probe` = 厂商专用探针；`list` = 拉一次设备列表）。
 *
 * ⚠ 新增一家厂商：**只在这里加一条**，再在 `providers/` 下实现 Provider；账号模型、IPC、
 *   渲染层表单都从这里派生，不再各改一处。
 * ⚠ `midea` / `miot` 的协议字段 [时间敏感·需验证]：本文件只声明"账号需要哪些字段"，
 *   不声明"字段一定对"——真实联调前不得对外写"已支持"。
 */

export type ProviderId = 'tuya' | 'homeassistant' | 'midea' | 'miot';

export type CredentialFieldKind = 'text' | 'secret' | 'url' | 'select';

export interface CredentialField {
  /** 落库键（`config_json` 或凭据 JSON 的键名）。 */
  key: string;
  /** 人话标签（界面/回执共用）。 */
  label: string;
  kind: CredentialFieldKind;
  required: boolean;
  placeholder?: string;
  /** `kind='select'` 时的候选值。 */
  options?: string[];
}

export interface ProviderDescriptor {
  id: ProviderId;
  label: string;
  /** 新建账号时的默认名（用户可改）。 */
  defaultLabel: string;
  /** 非密配置（落 `config_json`）。 */
  configFields: CredentialField[];
  /** 秘密凭据（落加密仓；永不回渲染层）。 */
  credentialFields: CredentialField[];
  /** `probe` = 厂商专用只读探针；`list` = 拉一次设备列表。 */
  testMode: 'probe' | 'list';
  /** 界面/回执的一句说明；未联调者必须带 `[需真账号验证]`。 */
  note: string;
  /**
   * zx_20261212_1 P1-c（A-F15）：一句话"这些凭据去哪拿"——新增账号弹窗在凭据字段旁展示。
   *   只做静态指引，不回显任何凭据值（secret 永不回渲染层）。菜单以厂商平台当前版本为准。
   */
  credentialHint?: string;
  /** 可选：凭据获取入口。 */
  docsUrl?: string;
}

/** 全量描述符——**只有已适配厂商**（未适配登记表仍在 `provider-catalog.ts`，两者语义不同）。 */
export const PROVIDER_DESCRIPTORS: readonly ProviderDescriptor[] = [
  {
    id: 'tuya',
    label: '涂鸦云',
    defaultLabel: '涂鸦云',
    configFields: [
      { key: 'region', label: '区域', kind: 'select', required: true, options: ['cn', 'us', 'eu', 'in'] },
      { key: 'access_id', label: 'Access ID / Client ID', kind: 'text', required: true, placeholder: '涂鸦开发者平台 Access ID' },
    ],
    credentialFields: [
      { key: 'access_secret', label: 'Access Secret', kind: 'secret', required: true, placeholder: '涂鸦开发者平台 Access Secret' },
    ],
    testMode: 'probe',
    note: '请求只发涂鸦官方区域端点。',
    credentialHint: '涂鸦 IoT 开发平台 iot.tuya.com → 云开发 → 项目 Overview 取 Access ID / Access Secret；区域(cn/us/eu/in)须与数据中心一致。',
    docsUrl: 'https://iot.tuya.com',
  },
  {
    id: 'homeassistant',
    label: 'Home Assistant',
    defaultLabel: 'Home Assistant',
    configFields: [
      { key: 'base_url', label: 'Base URL', kind: 'url', required: true, placeholder: 'http://homeassistant.local:8123' },
    ],
    credentialFields: [
      { key: 'token', label: '长期访问令牌', kind: 'secret', required: true, placeholder: 'Long-Lived Access Token' },
    ],
    testMode: 'probe',
    note: '连你自己的地址，只认 http/https，不收 URL 内嵌账号密码。',
    credentialHint: 'Home Assistant 用户资料页 →「长期访问令牌」→ 新建并复制。',
  },
  {
    id: 'midea',
    label: '美的',
    defaultLabel: '美的云',
    configFields: [],
    credentialFields: [
      { key: 'access_token', label: '访问令牌', kind: 'secret', required: true, placeholder: '美的云 access_token' },
    ],
    testMode: 'list',
    note: '只发美的官方固定域名；协议字段 [需真账号验证]，未联调前不宣称已支持。',
    credentialHint: '美的云/美居开放平台申请开发者后获取 access_token（[需真账号验证]）。',
  },
  {
    id: 'miot',
    label: '小米(miot)',
    defaultLabel: '小米 miot',
    configFields: [],
    credentialFields: [
      { key: 'service_token', label: 'serviceToken', kind: 'secret', required: true, placeholder: '小米账号云 serviceToken' },
      { key: 'ssecurity', label: 'ssecurity', kind: 'secret', required: true, placeholder: '小米账号云 ssecurity' },
    ],
    testMode: 'list',
    note: '账号云（HTTPS），与局域网 miio 是两条路；协议字段 [需真账号验证]。',
    credentialHint: '小米账号云登录态导出 serviceToken/ssecurity（属敏感抓取，谨慎；[需真账号验证]）。',
  },
] as const;

/** 按 id 取描述符；不认识/未适配 ⇒ `null`（登记 ≠ 适配）。 */
export function descriptorOf(id: unknown): ProviderDescriptor | null {
  const key = typeof id === 'string' ? id.trim() : '';
  if (!key) return null;
  return PROVIDER_DESCRIPTORS.find((d) => d.id === key) ?? null;
}

/** 已适配厂商 id（顺序即界面顺序）。 */
export function supportedProviderIds(): ProviderId[] {
  return PROVIDER_DESCRIPTORS.map((d) => d.id);
}

export function credentialFieldsOf(id: unknown): CredentialField[] {
  return descriptorOf(id)?.credentialFields ?? [];
}

export function configFieldsOf(id: unknown): CredentialField[] {
  return descriptorOf(id)?.configFields ?? [];
}

/** 缺哪些**必填**凭据（回人话标签；`[]` = 齐了）。空值/纯空白一律算缺。 */
export function missingCredentialFields(id: unknown, values: Record<string, unknown>): string[] {
  return credentialFieldsOf(id)
    .filter((f) => f.required)
    .filter((f) => String(values?.[f.key] ?? '').trim() === '')
    .map((f) => f.label);
}

/** 缺哪些**必填**非密配置（回人话标签；`[]` = 齐了）。 */
export function missingConfigFields(id: unknown, values: Record<string, unknown>): string[] {
  return configFieldsOf(id)
    .filter((f) => f.required)
    .filter((f) => String(values?.[f.key] ?? '').trim() === '')
    .map((f) => f.label);
}
