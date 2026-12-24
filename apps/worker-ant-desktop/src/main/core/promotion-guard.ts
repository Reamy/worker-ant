/**
 * zx_20261222_5 B2：推广文案**发布前禁词/边界预检**（零依赖纯函数，rr 可直引）。
 *
 * 口径来自 `business-plan/materials/launch-post.md` §0.1 / §0.2 / §0.4：
 *   · errors  = 明确越界/未实现承诺（自动发货、已上架、自动学会、零配置、保证最优、通用省 N% 等）；
 *   · warnings = 提到相关话题但缺少必要的边界说明（匿名统计/未签名/Intel Mac/签发人工/隐私定义）。
 * 否定语境豁免：`不是自动发货` / `不承诺通用省 X%` 这类**已否定**的表述不报（避免误杀合法边界文案）。
 * 只做文本判断，不发请求、不改文案。
 */

export interface PromotionGuardIssue {
  code: string;
  label: string;
  term?: string;
  index?: number;
  hint?: string;
}

export interface PromotionGuardResult {
  ok: boolean;
  errors: PromotionGuardIssue[];
  warnings: PromotionGuardIssue[];
  chars: number;
}

export interface PromotionGuardOptions {
  platform?: string;
  /** zx_20261223_3 B3：true 时追加清单可文本核对项 warnings（默认关，旧调用行为逐字节不变） */
  checklist?: boolean;
}

interface ForbiddenRule {
  code: string;
  label: string;
  pattern: RegExp;
  hint: string;
}

/** 越界/未实现承诺词表（一处真源；带否定语境豁免）。 */
export const PROMOTION_FORBIDDEN_RULES: readonly ForbiddenRule[] = [
  { code: 'auto_delivery', label: '自动发货/付款即用', pattern: /自动发货|付款即用|付款即秒用|付款秒激活/, hint: '签发仍由人工完成；桌面内选 SKU → 面包多支付 → 填订单号取件 → 本地验签激活。' },
  { code: 'app_store_listed', label: 'App Store 已上架', pattern: /App\s*Store\s*(已)?上架|已上架\s*App\s*Store/i, hint: '尚未上架 App Store；只说 GitHub Releases 三平台安装包。' },
  { code: 'intel_mac_available', label: 'Intel Mac 可用', pattern: /Intel\s*Mac\s*(版|可用|已支持|可运行)/i, hint: 'Intel Mac 暂未提供，只能从源码跑。' },
  { code: 'win_linux_signed', label: 'Windows/Linux 已签名', pattern: /(Windows|Linux)[^。；;\n]{0,12}已签名|已签名[^。；;\n]{0,12}(Windows|Linux)|无警告安装/i, hint: 'Windows/Linux 未做代码签名，系统可能提示未知发布者。' },
  { code: 'auto_learn', label: '自动学会/自训练/越用越聪明', pattern: /自动学会|自训练|越用越聪明|模型自己变聪明|小模型自训练/, hint: '知识卡/岗位经验是确定性蒸馏、零训练；偏好/技能/提案只落 pending、须人批。' },
  { code: 'zero_config_all', label: '零配置/自动接管', pattern: /零配置|自动接管全屋|自动接管所有|人人可用/, hint: '设备发现 ≠ 授权；需填 token，不宣称支持所有品牌/所有人。' },
  { code: 'guaranteed_best', label: '保证最优', pattern: /保证最优|模型推荐最优|一定选最强/, hint: '规则排序不保证最优；类别判型可误判、可手动覆盖、缺价 null。' },
  { code: 'savings_promise', label: '通用省 X%/省一半', pattern: /通用省\s*(?:\d+(?:\.\d+)?\s*%|X%|一半)|省一半|省\s*\d+(?:\.\d+)?\s*%/i, hint: '只报 provider 真实读数；不承诺通用省 X%，不把单一标本推广成普遍结论。' },
  { code: 'remote_revoke', label: '远程吊销已激活许可', pattern: /远程吊销|云端远程吊销/, hint: '吊销只停云端取件；已激活离线许可不能远程失效。' },
  { code: 'unattended_posting', label: '无人值守全自动发帖/绕过验证码', pattern: /无人值守[^。；;\n]{0,8}发帖|全自动发帖|一键铺发|批量养号|绕过验证码/, hint: '浏览器代发受控：三闸 + 每次发布逐次确认 + 验证码/实名/登录墙停手。' },
  { code: 'unimplemented_claims', label: '未实现的技术宣称', pattern: /高级模板|云同步|成员权限|跨机实时同步|账号联动|A2A\s*全兼容/i, hint: '引擎内无对应物；云端只合并档位（只升不降），逐项权益未施。' },
  { code: 'update_must_succeed', label: '弱网必成功', pattern: /弱网[^。；;\n]{0,8}必[^。；;\n]{0,4}成功|断网[^。；;\n]{0,8}必[^。；;\n]{0,4}成功/, hint: '续传只解决可续；源不可达时仍失败。' },
  { code: 'schedule_never_miss', label: '定时永不错过', pattern: /定时任务永不错过|一定会跑|永不漏跑/, hint: '定时错过不补跑、连续失败 3 次自动停用。' },
  { code: 'device_retry_forever', label: '设备控制自动重试直到成功', pattern: /设备控制[^。；;\n]{0,12}(自动重试直到成功|无限重试)|自动重试直到成功/, hint: '设备控制只重试 1 次（仅 transient，300ms 退避）。' },
  { code: 'ad_income_promise', label: '赞助位无广告/承诺收入', pattern: /赞助位无广告|赞助位不影响体验|能赚多少钱/, hint: '仅社区版展示、可关闭、当前默认空位，不承诺收入。' },
  { code: 'outdated_tool_count', label: '过时工具数', pattern: /72\s*个工具|76\s*个工具/, hint: '当前工具数为 77。' },
  { code: 'old_telemetry_claim', label: '旧遥测口径', pattern: /当前版本没有行为遥测/, hint: 'v0.14.0 起打包版缺省开启匿名使用统计（5 字段、可关、仅打包版、实例数≠下载数）。' },
];

/** 否定语境：匹配点前 14 字内出现这些词 ⇒ 视为「主语在否定/禁止该说法」，不报 error。 */
const NEGATION_RE = /(不承诺|不是|不写|不说|禁止|不许|避免|不要|没有|并非|未|无|非|别)/;

function isNegated(text: string, index: number): boolean {
  const before = text.slice(Math.max(0, index - 14), index);
  return NEGATION_RE.test(before);
}

function scanRule(text: string, rule: ForbiddenRule): PromotionGuardIssue | null {
  const re = new RegExp(rule.pattern.source, rule.pattern.flags.includes('g') ? rule.pattern.flags : `${rule.pattern.flags}g`);
  let m: RegExpExecArray | null;
  while ((m = re.exec(text))) {
    if (m[0].length === 0) { re.lastIndex++; continue; }
    if (!isNegated(text, m.index)) {
      return { code: rule.code, label: rule.label, term: m[0], index: m.index, hint: rule.hint };
    }
    if (re.lastIndex <= m.index) re.lastIndex = m.index + 1;
  }
  return null;
}

function missingBoundary(code: string, label: string, text: string, re: RegExp, required: RegExp, hint: string): PromotionGuardIssue | null {
  if (!re.test(text)) return null;
  if (required.test(text)) return null;
  return { code, label, hint };
}

/** zx_20261223_3 B3：清单里可文本核对项的 CTA 组（每条内容只留一个）。 */
const PROMOTION_CTA_GROUPS: ReadonlyArray<{ id: string; label: string; pattern: RegExp }> = [
  { id: 'comment', label: '评论区', pattern: /评论区|留言区/ },
  { id: 'dm', label: '私信', pattern: /私信/ },
  { id: 'readmore', label: '阅读原文', pattern: /阅读原文/ },
  { id: 'signup', label: '报名', pattern: /报名/ },
  { id: 'site', label: '官网入口', pattern: /workerant\.cn|官网/ },
  { id: 'scan', label: '扫码', pattern: /扫码/ },
];

/** zx_20261223_3 B3：发布前清单（§5.3）中可由文本核对的项——只在 opts.checklist=true 时调用。 */
function checklistWarnings(text: string, platform?: string): PromotionGuardIssue[] {
  const out: PromotionGuardIssue[] = [];
  if (!text.trim()) return out;
  const firstPara = text.trim().split(/\n\s*\n/)[0] ?? text;
  const head = firstPara.slice(0, 200);
  if (!/执行在你机器上|任务不睡觉|本机私有/.test(head)) {
    out.push({
      code: 'usp_first_paragraph',
      label: '首段缺 USP/定位',
      hint: '首段（第一段/短帖首句）应出现「执行在你机器上，任务不睡觉」或「本机私有」定位。',
    });
  }
  const ctas = PROMOTION_CTA_GROUPS.filter((g) => g.pattern.test(text)).map((g) => g.label);
  if (ctas.length === 0) {
    out.push({ code: 'cta_missing', label: '缺少 CTA', hint: '每条内容只带一个 CTA（评论区/私信/阅读原文/报名/官网入口/扫码）。' });
  } else if (ctas.length > 1) {
    out.push({ code: 'cta_multiple', label: 'CTA 不唯一', hint: `检测到多类 CTA：${ctas.join('、')}；每条只保留一个 CTA。` });
  }
  if (/zhihu/i.test(String(platform ?? '')) && !/本人项目|个人项目|开源项目|自荐/.test(text)) {
    out.push({ code: 'zhihu_self_declaration', label: '知乎未标本人项目', hint: '知乎回答/专栏必须标注「本人项目」。' });
  }
  if (/\/Users\/[A-Za-z0-9_.-]+|\\Users\\|sk-[A-Za-z0-9_-]{8,}|\bAKIA[0-9A-Z]{8,}/.test(text)) {
    out.push({ code: 'sensitive_info', label: '疑似真实路径/密钥串', hint: '对外内容不得含真实路径、API Key 等；先脱敏。' });
  }
  return out;
}

export function scanPromotionCopy(rawText: string, opts: PromotionGuardOptions = {}): PromotionGuardResult {
  const text = String(rawText ?? '');
  const errors: PromotionGuardIssue[] = [];
  const warnings: PromotionGuardIssue[] = [];
  for (const rule of PROMOTION_FORBIDDEN_RULES) {
    const hit = scanRule(text, rule);
    if (hit) errors.push(hit);
  }
  const pushWarn = (w: PromotionGuardIssue | null): void => { if (w) warnings.push(w); };
  pushWarn(missingBoundary(
    'anonymous_usage_boundary', '匿名使用统计需写清 5 字段/可关/实例数≠下载数', text,
    /匿名(?:使用)?统计/,
    /(5\s*个字段|五个字段)[\s\S]*(可关|可关闭|一键关闭)|(5\s*个字段|五个字段)[\s\S]*(实例数\s*(?:≠|不是|不等于)\s*下载数)/,
    '提及匿名使用统计时须同段写明：仅打包版、缺省开、设置可关、只报 5 个字段、实例数 ≠ 下载数。',
  ));
  pushWarn(missingBoundary(
    'win_linux_unsigned_boundary', '提及 Windows/Linux 需写明未签名', text,
    /Windows|Linux/,
    /未签名|未做代码签名|没做代码签名|没有代码签名|无代码签名/,
    '提及 Windows/Linux 安装包时须写明未做代码签名、系统可能提示未知发布者。',
  ));
  pushWarn(missingBoundary(
    'intel_mac_boundary', '提及 Intel Mac 需写明暂未提供', text,
    /Intel\s*Mac/i,
    /暂未|未提供|暂不支持|从源码|源码跑/,
    '提及 Intel Mac 时须写明暂未提供/只能从源码跑。',
  ));
  pushWarn(missingBoundary(
    'license_manual_boundary', '提及许可/激活需写明签发仍人工', text,
    /(?:许可|签发|取件|激活)/,
    /仍由人工|人工完成|人工签发|人工(?:处理|完成)|签发仍/,
    '提及购买/许可/激活时须写明签发仍由人工完成，不是自动发货；吊销只停云端取件。',
  ));
  pushWarn(missingBoundary(
    'privacy_definition_boundary', '提及代码不出门/本机私有需给隐私定义', text,
    /代码不出门|本机私有/,
    /代码不经过我们的服务器|执行在你机器上|模型端点由你选/,
    '使用「代码不出门 / 本机私有」时须同段给出定义：代码不经过我们的服务器；执行在你机器上；模型端点由你选。',
  ));
  if (opts.checklist === true) warnings.push(...checklistWarnings(text, opts.platform));
  return { ok: errors.length === 0, errors, warnings, chars: text.length };
}
