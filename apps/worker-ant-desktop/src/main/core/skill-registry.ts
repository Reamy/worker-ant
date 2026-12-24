/**
 * AI 技能注册中心（从原工蚁 skill-registry.ts 移植 + 扩展 .agents 识别）。
 * 统一管理三类技能：
 *   1. 内置技能（code_review/security_check）— 代码执行型
 *   2. ANS 服务端技能（/api/v1/skills）— 插件技能，动态同步
 *   3. .agents 目录技能（~/.agents/skills/{name}/SKILL.md）— 提示词型（markdown 指令）
 */
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
// zx_20260930 M9: 到 ANS 的请求**只有一条出路**（`ans-signed-request`）——本模块此前只发 `x-api-key`，
//   而 ANS 要三头齐备 ⇒ 恒 401；且 `console.warn` 里没有状态码，看不出是 401 还是网络。
import { ansSignedRequest, ansFailureNote, type AnsCreds } from './ans-signed-request.js';

export interface SkillContext {
  projectId?: string;
  taskId?: string;
  workingDir?: string;
}

export interface SkillDefinition {
  name: string;
  description: string;
  category: 'review' | 'security' | 'utility' | 'custom' | 'agent' | 'ans' | 'position';
  /** 提示词型技能：markdown 指令内容 */
  content?: string;
  /** 代码执行型技能 */
  execute?: (input: string, ctx: SkillContext) => Promise<string> | string;
}

const skills = new Map<string, SkillDefinition>();

/**
 * zx_20261120_3 M4「积·技」：**按岗位**的技能注册表（与全局表分开）。
 * 只有任务所指岗位能看到/调用；同名时岗位优先（更具体）。
 */
const positionSkills = new Map<string, Map<string, SkillDefinition>>();

export function registerPositionSkill(positionId: string, skill: SkillDefinition): void {
  const pid = String(positionId ?? '').trim();
  if (!pid || !skill?.name) return;
  const m = positionSkills.get(pid) ?? new Map<string, SkillDefinition>();
  m.set(skill.name, skill);
  positionSkills.set(pid, m);
}

export function unregisterPositionSkill(positionId: string, name: string): void {
  const m = positionSkills.get(String(positionId ?? '').trim());
  if (m) m.delete(name);
}

export function listPositionSkills(positionId: string): SkillDefinition[] {
  const m = positionSkills.get(String(positionId ?? '').trim());
  return m ? [...m.values()] : [];
}

/** 供工具/回归读一条岗位技能的注册体（内容/执行体）；不存在 ⇒ undefined。 */
export function getPositionSkillDefinition(positionId: string, name: string): SkillDefinition | undefined {
  return positionSkills.get(String(positionId ?? '').trim())?.get(name);
}

/** 当前任务的技能清单：全局 + 该岗位；同名岗位优先（只显示一条）。 */
export function listSkillsForPosition(positionId: string): Array<{ name: string; description: string; category: string; executable: boolean }> {
  const base = listSkills();
  const pos = listPositionSkills(positionId);
  if (pos.length === 0) return base;
  const posNames = new Set(pos.map((s) => s.name));
  return [
    ...pos.map((s) => ({
      name: s.name,
      description: s.description,
      category: 'position',
      executable: Boolean(s.execute || s.content),
    })),
    ...base.filter((s) => !posNames.has(s.name)),
  ];
}

// ==================== zx_20261121_1 M2「属·册」：项目作用域 ====================

/**
 * **按项目**的技能注册表（与全局表、岗位表分开）。
 *
 * 病根：`loadSkillsFromDb()` 把 12 个带 project_id 的 approved 技能注册进全局表 ⇒
 *   怡寿里的技能出现在 A股任务眼前。项目经验必须“有主”。
 *
 * 解析优先级：**岗位 > 项目 > 全局**。同名只取更具体的那一个。
 */
const projectSkills = new Map<string, Map<string, SkillDefinition>>();

export type SkillScope = 'position' | 'project' | 'global';

export function registerProjectSkill(projectId: string, skill: SkillDefinition): void {
  const pid = String(projectId ?? '').trim();
  if (!pid || !skill?.name) return;
  const m = projectSkills.get(pid) ?? new Map<string, SkillDefinition>();
  m.set(skill.name, skill);
  projectSkills.set(pid, m);
}

export function unregisterProjectSkill(projectId: string, name: string): void {
  const m = projectSkills.get(String(projectId ?? '').trim());
  if (m) m.delete(name);
}

export function listProjectSkills(projectId: string): SkillDefinition[] {
  const m = projectSkills.get(String(projectId ?? '').trim());
  return m ? [...m.values()] : [];
}

/** 供工具/回归读一条项目技能的注册体。 */
export function getProjectSkillDefinition(projectId: string, name: string): SkillDefinition | undefined {
  return projectSkills.get(String(projectId ?? '').trim())?.get(name);
}

/** 启动重载前清空项目表（避免旧注册残留）。全局/岗位表不在此动。 */
export function clearProjectSkills(): void {
  projectSkills.clear();
}

/**
 * 当前任务的技能清单：岗位 > 项目 > 全局；同名只出现一次，`scope` 如实标注来源。
 * 未指派岗位/未传项目 ⇒ 退化为全局（与旧行为一致）。
 */
export function listSkillsForTask(
  projectId: string | undefined,
  positionId: string | undefined,
): Array<{ name: string; description: string; category: string; executable: boolean; scope: SkillScope }> {
  const out = new Map<string, { name: string; description: string; category: string; executable: boolean; scope: SkillScope }>();
  for (const s of listSkills()) {
    out.set(s.name, { ...s, scope: 'global' });
  }
  for (const s of listProjectSkills(projectId ?? '')) {
    out.set(s.name, {
      name: s.name,
      description: s.description,
      category: s.category,
      executable: Boolean(s.execute || s.content),
      scope: 'project',
    });
  }
  for (const s of listPositionSkills(positionId ?? '')) {
    out.set(s.name, {
      name: s.name,
      description: s.description,
      category: 'position',
      executable: Boolean(s.execute || s.content),
      scope: 'position',
    });
  }
  return [...out.values()];
}

/**
 * 提示词型技能返回给模型的指令上限（字符）。
 * zx_20261224_1：原 4000 会把推广运营操作卡尾部（红线/新平台卡）静默截断；提到 12000 并留出余量。
 */
export const MAX_PROMPT_SKILL_CHARS = 12000;

/** 执行一条已解析的技能定义（与 `executeSkill` 同一套错误语义）。 */
async function runSkillDefinition(name: string, skill: SkillDefinition, input: string, ctx: SkillContext): Promise<string> {
  try {
    if (skill.execute) return await skill.execute(input, ctx);
    if (skill.content) {
      return JSON.stringify({
        skill: name,
        type: 'prompt',
        description: skill.description,
        instructions: skill.content.slice(0, MAX_PROMPT_SKILL_CHARS),
      });
    }
    return JSON.stringify({
      error: skill.category === 'ans'
        ? `技能 ${name} 来自 ANS 服务端，本进程无本地执行体（本轮仅供检索/选用参考，不能在桌面端直接执行）`
        : `技能 ${name} 无执行体`,
      skill: name,
      category: skill.category,
      executable: false,
    });
  } catch (e) {
    return JSON.stringify({ error: `技能执行失败: ${(e as Error).message}` });
  }
}

/** `skill` 工具的项目版：岗位 > 项目 > 全局；返回实际命中的作用域。 */
export async function executeSkillForTask(
  projectId: string | undefined,
  positionId: string | undefined,
  name: string,
  input: string,
  ctx: SkillContext = {},
): Promise<{ result: string; scope: SkillScope | 'none' }> {
  const pos = positionId ? getPositionSkillDefinition(positionId, name) : undefined;
  if (pos) return { result: await runSkillDefinition(name, pos, input, ctx), scope: 'position' };
  const proj = projectId ? getProjectSkillDefinition(projectId, name) : undefined;
  if (proj) return { result: await runSkillDefinition(name, proj, input, ctx), scope: 'project' };
  const global = skills.get(name);
  if (global) return { result: await runSkillDefinition(name, global, input, ctx), scope: 'global' };
  return {
    result: JSON.stringify({ error: `未知技能: ${name}。可用: ${[...skills.keys()].join(', ')}` }),
    scope: 'none',
  };
}

/** 执行岗位技能；没有该岗位技能 ⇒ `null`（调用方回落全局）。 */
export async function executePositionSkill(
  positionId: string,
  name: string,
  input: string,
  ctx: SkillContext = {},
): Promise<string | null> {
  const skill = positionSkills.get(String(positionId ?? '').trim())?.get(name);
  if (!skill) return null;
  if (skill.execute) return await skill.execute(input, ctx);
  if (skill.content) {
    return JSON.stringify({
      skill: name,
      type: 'prompt',
      description: skill.description,
      instructions: skill.content.slice(0, MAX_PROMPT_SKILL_CHARS),
    });
  }
  return JSON.stringify({ error: `岗位技能 ${name} 无执行体`, skill: name });
}

/** 跟踪从 ANS 同步的技能名（用于刷新时清理） */
const _ansSkills = new Set<string>();

/** 已扫过 `.agents/skills` 的 workingDir（zx_20260929 M1）。
 *  ★ 此前是一枚**进程级布尔**（`agent-executor` 的 `_agentSkillsLoaded`）⇒ 只有**首个**执行任务的
 *     `workingDir` 被扫过一次，此后换项目**不再重扫**，项目级 `.agents/skills` 只有第一个项目有效。
 *    记账的键必须是**作用域**（目录），不是「扫过了没」。 */
const _agentSkillDirs = new Set<string>();

/** ANS 技能同步记账（zx_20260929 M1）：**只在成功时**置 ok；失败留痕且**可重试**（带退避，
 *  防 ANS 不可达时每一步都打满 5s 超时）。`attempts` 使「没同步上」与「同步了但本来就没技能」可分。 */
const _ansSync = { ok: false, attempts: 0, lastError: null as string | null, retryAfter: 0 };
/** 同步失败后的退避窗口（ms）。 */
const ANS_SYNC_RETRY_MS = 30_000;

/** 内置技能：代码质量审查 */
export const codeReviewSkill: SkillDefinition = {
  name: 'code_review',
  description: '代码质量审查',
  category: 'review',
  execute: (input: string) => {
    const issues: string[] = [];
    if (input.includes('console.log') && !input.includes('logger.')) issues.push('[质量] 发现console.log，建议使用logger');
    if (/catch\s*\(\s*\)\s*\{/.test(input)) issues.push('[质量] 空的catch块，建议至少记录错误日志');
    if (/\.then\(.*catch\(/.test(input) && !input.includes('.finally(')) issues.push('[质量] Promise链含catch但缺少finally清理');
    if (/(for|while)\s*\([^)]*\)\s*\{[^}]*await\s/.test(input)) issues.push('[性能] 循环内使用await，建议改为Promise.all并发');
    if (issues.length === 0) issues.push('[通过] 未发现明显问题');
    return JSON.stringify({ skill: 'code_review', issues, reviewedAt: new Date().toISOString() });
  },
};

/** 内置技能：深度安全检查 */
export const securityCheckSkill: SkillDefinition = {
  name: 'security_check',
  description: '深度安全检查',
  category: 'security',
  execute: (input: string) => {
    const checks: Array<{ name: string; pass: boolean; detail: string }> = [];
    const injectionPatterns = [/<script/i, /javascript:/i, /onerror=/i, /onclick=/i, /SELECT.*FROM.*WHERE.*=/i, /UNION\s+SELECT/i];
    const hasInjection = injectionPatterns.some(p => p.test(input));
    checks.push({ name: '注入检测', pass: !hasInjection, detail: hasInjection ? '检测到潜在注入模式' : '通过' });
    const secretPatterns = [/sk-[A-Za-z0-9]{20,}/, /AKIA[0-9A-Z]{16}/, /Bearer\s+[A-Za-z0-9\-_.~+/]+=*/, /-----BEGIN.*PRIVATE KEY-----/];
    const hasSecret = secretPatterns.some(p => p.test(input));
    checks.push({ name: '密钥泄露', pass: !hasSecret, detail: hasSecret ? '检测到疑似密钥/Token' : '通过' });
    const hasUnvalidated = /req\.(body|query|params)/.test(input) && !input.includes('z.object') && !input.includes('validate');
    checks.push({ name: '输入验证', pass: !hasUnvalidated, detail: hasUnvalidated ? '请求参数未使用Schema验证' : '通过或N/A' });
    return JSON.stringify({ skill: 'security_check', checks, scannedAt: new Date().toISOString() });
  },
};

/** 内置技能：推广运营（提示词型）——zx_20261222_4 G3：给 Agent 一份推广口径/清单/工具用法，不新增执行器。 */
export const promotionOpsSkill: SkillDefinition = {
  name: 'promotion_ops',
  description: '推广运营作业口径：平台矩阵、发布前清单、禁词边界、账本与停手线',
  category: 'custom',
  content: [
    '你是工蚁的推广运营执行者；所有对外内容只服务一个 USP：执行在你机器上，任务不睡觉。定位：本机私有的 AI 打工队。身份口径：头条号/知乎/掘金/即刻使用「工蚁」（被占用用「工蚁助手」）；微信公众号账号名保留「工蚁AI」（用户 2026-12-24 确认：工蚁/工蚁助手均被占用，属唯一例外）。',
    '一、平台矩阵：主攻 头条号（微头条+图文）、微信公众号订阅号（长文）、知乎（真实问题回答/专栏）；同步 掘金（技术长文+评论区更新）、即刻（短帖）；百家号按数据再开。每次只选当日主题所需平台，不广撒网。',
    '二、一稿多形：一份母本改写为各平台稿；每篇只留一个 CTA（头条/即刻/知乎：评论区说一声或私信「试用」；公众号：文末阅读原文到 workerant.cn）；不原样复制三段以上；不把 76 工具/参数表当主图。',
    '三、发布前 10 项清单：①标题服务 USP/定位且非标题党；②首段含「执行在你机器上，任务不睡觉」或定位句；③只演一条路径（发一句话→本机干活→收回成果）；④唯一 CTA；⑤版本号与当前对外版本一致（以 apps/worker-ant-desktop/package.json 与 launch-post.md 为准）且价格/试用天数正确；⑥无禁词（自动发货/已上架/自动学会/零配置/保证最优/通用省 X% 等）；⑦隐私口径准确（代码不经过我们的服务器；执行在你机器上；模型端点由你选；匿名统计 5 字段、仅打包版、可关、实例数≠下载数）；⑧交代边界（Win/Linux 未签名、Intel Mac 暂未提供、签发仍人工）；⑨截图用正式包副本或已脱敏资产，无真实路径/Key/联系人/业务数据；⑩发布后记录链接+UTC+截图+后台数。发布前必须把标题+正文传给 promotion_check（errors 必须为空；warnings 逐条核对：首段 USP、单一 CTA、知乎本人项目声明、疑似脱敏敏感串）。',
    '四、工具：浏览器代发用 browser_status/launch/open/read/screenshot/act（read 可带 selector 读评论区；act 支持 scroll/wait 与 PageDown 等按键；同源 iframe 内元素可找）；`browser_act fill` 可选 `format:"markdown"` 把受限 Markdown（#标题 / -列表 / 1.列表 / >引用 / **粗体** / `代码` / [文字](https://…)）先转义 HTML 再以富文本插入，失败会降级纯文本并回 rich:false；白名单在 设置→高级设置→浏览器代发 配置（缺省含知乎/掘金/即刻/头条号/公众号/百家号；留空=缺省）。三闸缺省全关，发布类点击必须 publish.browser_publish 且每次由用户逐次确认；遇验证码/滑块/实名/登录墙立即停手（needs_human），不绕过、不重试。上传只允许 business-plan/materials/images/ 与 data/browser-uploads/ 的图片。',
    '五、预检与记账：发布前先把标题+正文传给 promotion_check 扫描禁词/边界（errors 非空先改稿；warnings 逐条核对）；每次发布后调用 promotion_ledger（action=append）记 platform/title/url/published_at(UTC)/screenshot_path/reads/interactions/leads，并可带 form（形态）/paid（付费数）/faq_top3（高频问题 Top 3，≤3 项）；**发布后每天从平台后台读到的新指标用 action=update 按 id 或 url 回写（不要重复 append，避免虚增发布数）**；数据巡检任务用 promotion_metrics 模板；缺数据留空不补 0；weekly 用 action=week 生成 11 列周账（日期/平台/标题/形态/链接/阅读/互动/报名/付费/高频问题 Top 3/备注）与 next_focus（下周只改哪一件事）。排期用 schedule_create 建每日/每周计划（错过不补跑）。',
    '六、公众号操作卡（2026-12-22 实测，2026-12-23 复验；**仅存草稿实测口径**）：①先调用 browser_read({fields:true}) 看可见可编辑字段/按钮及其唯一 selector，不要连续猜 selector；②首页点 text=文章 新建图文；公众号有**两种编辑器版式**：新建页可能是纯 ProseMirror（无 iframe，type=10），旧版是 iframe #ueditor_0（type=77）——**不要写死 iframe 选择器**；③标题是可见 div.ProseMirror（placeholder「请在这里输入标题」，iframe 内字段带 frame >>> inner 前缀），fill 它；隐藏 textarea#title 会被拒（不可见，不要填）；④正文取 fields 中另一可见 contenteditable/ProseMirror 字段（placeholder/textHead 含「从这里开始写正文」），直接用它返回的 selector；只有位于 iframe 内时才形如 `iframe#ueditor_0 >>> body[contenteditable]`；若某 selector 报找不到元素，停手重读 fields 换返回的 selector，不盲猜；⑤图片直接 browser_act upload（只允许 images/ 或 data/browser-uploads/），无需先点「图片/本地上传」；菜单 text=本地上传 点不到时也直接用 upload；⑥保存用 text=保存为草稿（触发发布逐次确认）；用户点「允许这次发布」后，必须用**完全相同的参数**（同 action/selector/targetId/publish）重调 browser_act，**不要改写 selector**（改参数会再次暂停）；仅存草稿模式：绝不点 发表/群发/发布（正式对外发布仅在用户显式要求时改按第七节受控发布流程）；⑦任何 browser_* 返回 error 立即停手原样回报，不要自行打开其它网站或排查源码。',
    '七、受控正式发布与多平台操作卡（2026-12-23 口径）：①正式对外发布只在**用户显式要求**且 publish.browser_publish 已打开时进行；保存/发布/发送/更新等按钮都会触发逐次确认，用户点「允许这次发布」后必须用完全相同的参数重调 browser_act、不要改写 selector；群发类动作（如订阅号群发需管理员扫码）遇扫码/验证即停手交用户，不绕过。②通用发布步骤：browser_read({fields:true}) 看字段与按钮 → fill 标题/正文（长文可用 format:"markdown" 插入受限 Markdown 富文本；rich:false 表示已降级纯文本，可接受或改用 type 分段）→ 图片直接 browser_act upload（封面/多图先用 fields 找对应 input[type=file] 的 selector）→ 保存草稿或发布 → 发布后从页面/列表取永久链接 → promotion_ledger append 记 platform/title/url/published_at(UTC)/form/screenshot_path（缺指标留空不补 0；之后每日指标用 action=update 回写）；③平台入口（登录态由用户手动准备，不读 Cookie/密码）：头条号 mp.toutiao.com（微头条/图文）、微信公众号 mp.weixin.qq.com（订阅号长文）、知乎 zhihu.com（回答/专栏）、掘金 juejin.cn、即刻 web.okjike.com、百家号 baijiahao.baidu.com。④实测状态（2026-12-24）：头条号（图文/微头条）、微信公众号（图文）、百家号（图文）的存草稿+正文+多图+封面已实测（详见六/七·补）；**知乎/掘金/即刻编辑器尚未实测**（不写死选择器、不编造成功）：先用 browser_read({fields:true}) 拿可见字段与唯一 selector；遇登录页/验证码/滑块/实名/扫码立即停手交用户（needs_human）；任何 browser_* 报错立即停手原样回报、不自行打开其它站点；若用户允许后仍失败，停手并把 fields 摘要回报，等待用户指示。**正式发布流程在 2026-12-24 实测后按平台写实补卡；写卡前不得宣称已发布。**',
    '七·补、媒体与封面（2026-12-23 实测，20261223_5）：图片是否插入看 browser_read({selector}) 的 found/tag/matches（ok:true 即命中；img/br text 空仍命中）。①公众号正文图：连续upload→查 div.ProseMirror img 与 img[src*="mmbiz"] matches；封面：click text=拖拽或选择封面→菜单→click text=从正文选择→「选择图片」面板→选缩略图→click text=下一步→click text=确认→封面区现「更换封面」；无弹层勿upload。②百家号多图：click [class*="insertimage"]→upload files:[…]→确定；正文 iframe 以 fields 返回的 #ueditor_0/#ueditor_1 为准；封面：click text=选择封面→upload→确定 (1)→封面区变「编辑 / 更换」。③头条图文：工具栏第12个无文本按钮=图片（弹层 upload files:[…]→确定）；传正文图后封面区 click text=编辑替换→抽屉 click text=上传图片→upload→确定→封面替换成功；默认只存草稿、不点发布类按钮，正式对外发布仅在用户显式要求且逐次确认后点（第七节）。④头条草稿箱「编辑」会在新标签页打开编辑器（URL 带 pgc_id）：先 browser_status 取新 targetId 再操作；若页面展开「头条创作助手」面板，其 AI 输入框/浮层会遮挡「预览/预览并发布」按钮区域（命中测试落 TEXTAREA/svg 而非按钮）——先 browser_read selector="svg.close-btn" 确认存在后 click 它收起助手，再点按钮；browser_act click 已加命中测试，若回包 covered_by 表示未点击，必须收起遮挡层后重试，不得当成功。**头条发布前置（2026-12-24 实测）**：未上传封面图时展示封面默认「单图」但无图，会挡住预览/发布（点「预览并发布」无反应、不报错）；必须先选「无封面」（点 label.byte-radio:has(input[value="1"])；`text=无封面` 点击可能不切换，需用 browser_read selector="label.byte-radio:has(input[value=\"1\"]) .byte-radio-inner.checked" 确认 found:true 后再继续）——用户手动选无封面后「预览出现→确认发布」成功，作品管理出现已发布条目与公开链接 https://www.toutiao.com/item/<id>/ 。发布后从作品管理点击文章标题（或读取链接）取公开链接，再 promotion_ledger append/update。⑤头条微头条：入口 https://mp.toutiao.com/profile_v4/weitoutiao/publish（首页/左侧 click text=微头条 进入）；正文 fill；工具栏「图片」第 1 次点击可能不弹层，Escape 后第 2 次点击才打开弹层（内有 input#upload-drag-input）；upload 后点弹层「确定」插图；左侧 button...save-draft 为「存草稿」、底部 button.byte-btn-primary...publish-content 为「发布」；**存草稿后必须到草稿箱（profile_v4/manage/draft）核验条目才可宣称已保存**（2026-12-24 实测：微头条点存草稿两次草稿箱仍 0 条、重进只提示「已恢复上次编辑未保存的内容」——当前账号下该入口不落草稿箱，勿把 toast/接口 ok 当落库）。',
    '九、评论/私信巡检与数据后台操作卡（2026-12-24 实测·公众号）：①左栏「互动管理」默认展开，点击是 toggle（误点会收起）；点 text=留言 进入 appmsgcomment 列表页（空态「暂无相应留言」/0 条，有内容则只汇总未回复项）；点 text=私信 进入 cgi-bin/message?t=message/list 页（空态「暂无私信」）；②「数据分析」点击只展开子菜单，需再点 text=内容分析 进入 appmsganalysis（daily_v2）读阅读/分享/留言等；未读到数字如实写「无数据」，不编造；③巡检只读，不发送/不回复/不点发表群发；④其余平台评论/私信/数据入口待 2026-12-24 后续实测再写实，未写进卡的不得宣称已适配。',
    '十、其他平台只读实测要点（2026-12-24，仅只读探查，**未发布/未输入**）：①知乎：消息页 https://www.zhihu.com/notifications（顶部「私信」4 条未读；popover 按钮点击常被遮挡，用 browser_open 直连 https://www.zhihu.com/messages 更稳；私信列表 11 会话）；专栏编辑器 https://zhuanlan.zhihu.com/write（标题 textarea placeholder「请输入标题（最多 100 个字）」，正文 .public-DraftEditor-content contenteditable；空稿态 发布/预览 disabled=true；无保存草稿按钮，有发布设置；工具栏「更多」点击曾触发错误页，勿盲点）。②掘金：编辑器 https://juejin.cn/editor/drafts/new（标题 header input.title-input，正文 textarea，按钮「草稿箱」「发布」；文案「文章将自动保存至草稿箱」，无存草稿按钮；首页无写文章入口，直接开 URL；通知 https://juejin.cn/notification 空态）。③即刻：创建动态按钮 aria-label=创建动态（无文字，点击开 Modal，弹层渲染有延迟需再读 fields）；正文 div[role=textbox][contenteditable] placeholder「分享你的想法...」；提交 footer button[type=submit] 文案「发送」空稿 disabled；有 input[type=file] 与圈子输入；通知 https://web.okjike.com/notification（1 条）；未找到私信入口。④百家号：列表 /builder/rc/content；旧草稿 article_id 不允许再编辑；新建编辑器 /builder/rc/edit?type=news（标题 contenteditable、正文 `#ueditor_0 >>> body`、存草稿/预览/定时发布/发布 四按钮、创作声明/封面）；侧栏导航不在 fields 快照、text= 点击可能不跳转；/builder/rc/stat/content 只读仅渲染侧栏+AI 助手无指标。以上均为只读卡；正式发布流程须实测后再写卡，不得宣称已发布。',
    '八、红线：不做冷私信/群发/买号/买量/刷评/自问自答；不编造用户案例或数据；不删负面评论；平台风控即停手交用户；不保存明文密码/Cookie；不虚构「已入驻」。',
  ].join('\n'),
};

skills.set(codeReviewSkill.name, codeReviewSkill);
skills.set(securityCheckSkill.name, securityCheckSkill);
skills.set(promotionOpsSkill.name, promotionOpsSkill);

/** 注册技能 */
export function registerSkill(skill: SkillDefinition): void {
  skills.set(skill.name, skill);
}

/** 注销技能 */
export function unregisterSkill(name: string): void {
  skills.delete(name);
  _ansSkills.delete(name);
}

/** 列出所有技能。`executable` 如实标注本进程能否**真执行**（zx_20260929 M1）：
 *  内置技能有 `execute`；`.agents` 提示词型有 `content`（返回指令供 Agent 参考）；**ANS 插件技能两者皆无**。 */
export function listSkills(): Array<{ name: string; description: string; category: string; executable: boolean }> {
  return [...skills.values()].map(s => ({
    name: s.name,
    description: s.description,
    category: s.category,
    executable: Boolean(s.execute || s.content),
  }));
}

/**
 * 加载 .agents 目录技能（提示词型）——**按目录幂等**（zx_20260929 M1）。
 * 扫描 ~/.agents/skills/{name}/SKILL.md（用户级）+ 项目 .agents/skills/{name}/SKILL.md（项目级）。
 * SKILL.md 格式：YAML frontmatter(name/description) + markdown 指令体。
 *
 * 同一 `projectWorkingDir` 重复调用不重扫（返回 0）；**换目录必扫**——进程级布尔会让第二个项目永远轮不上。
 */
export function loadAgentSkills(projectWorkingDir?: string): number {
  const dirKey = `dir:${projectWorkingDir || ''}`;
  if (_agentSkillDirs.has(dirKey)) return 0;
  _agentSkillDirs.add(dirKey);
  let loaded = 0;
  const dirs = [
    path.join(os.homedir(), '.agents', 'skills'),
    ...(projectWorkingDir ? [path.join(projectWorkingDir, '.agents', 'skills')] : []),
  ];
  for (const dir of dirs) {
    try {
      if (!fs.existsSync(dir)) continue;
      const entries = fs.readdirSync(dir, { withFileTypes: true });
      for (const entry of entries) {
        if (!entry.isDirectory()) continue;
        const skillMd = path.join(dir, entry.name, 'SKILL.md');
        if (!fs.existsSync(skillMd)) continue;
        try {
          const raw = fs.readFileSync(skillMd, 'utf-8');
          const parsed = parseSkillMarkdown(raw);
          if (!parsed.name) continue;
          if (skills.has(parsed.name)) continue; // 不覆盖内置/ANS技能
          skills.set(parsed.name, {
            name: parsed.name,
            description: parsed.description || parsed.name,
            category: 'agent',
            content: parsed.content,
          });
          loaded++;
        } catch { /* 单个技能解析失败跳过 */ }
      }
    } catch { /* 目录读取失败忽略 */ }
  }
  if (loaded > 0) console.log(`[skill-registry] 已加载 ${loaded} 个 .agents 技能`);
  return loaded;
}

/** 解析 SKILL.md：提取 frontmatter(name/description) + 正文 */
function parseSkillMarkdown(raw: string): { name: string; description: string; content: string } {
  const m = raw.match(/^---\s*\n([\s\S]*?)\n---\s*\n?([\s\S]*)$/);
  if (!m) return { name: '', description: '', content: raw };
  const frontmatter = m[1]!;
  const body = m[2] || '';
  const name = frontmatter.match(/^name:\s*(.+)$/m)?.[1]?.trim() || '';
  const description = frontmatter.match(/^description:\s*(.+)$/m)?.[1]?.trim() || '';
  return { name, description, content: body.trim() };
}

/**
 * 从 ANS 服务端同步技能（插件技能）。
 * 通过 fetch 直接访问 /api/v1/skills，返回 ans_skills 表里的 active 技能。
 *
 * 返回：`>= 0` 为**成功同步的条数**；**`-1` 为同步失败**（网络不可达 / 非 2xx）——zx_20260929 M1：
 *  此前失败与「成功但 0 条技能」同返 `0`，调用方无从区分，于是把失败也当成「同步过了」而**永不重试**。
 *
 * zx_20260930 M9：形参由 `(ansUrl, apiKey)` 改为 **`creds: AnsCreds`**——到 ANS 的请求改走
 *  `ansSignedRequest`（三头齐备、超时与重试一处写）。签名要 secret，而**只传 `ansUrl`+`apiKey`
 *  的签名在结构上不成立**，故此处**必须**改签名（不是顺手改：不改就签不出可被 ANS 认的头）。
 */
export async function syncSkillsFromAns(creds: AnsCreds, opts: { retries?: number } = {}): Promise<number> {
  try {
    const r = await ansSignedRequest(creds, '/api/v1/skills', { method: 'GET', timeoutMs: 5000, retries: opts.retries ?? 1 });
    if (!r.ok) { console.warn(`[skill-registry] ANS 技能同步失败：${ansFailureNote(r)}`); return -1; }
    const data = await r.response!.json() as { data?: Array<{ name: string; description?: string; tags?: string; status?: string }> };
    const ansSkills = data.data || [];

    // 清理上一次同步的 ANS 技能（保留内置/agent 技能）
    for (const name of _ansSkills) {
      if (!['code_review', 'security_check'].includes(name)) skills.delete(name);
    }
    _ansSkills.clear();

    let count = 0;
    for (const s of ansSkills) {
      if (s.status && s.status !== 'active') continue;
      if (!s.name || skills.has(s.name)) continue;
      const category: SkillDefinition['category'] = 'ans';
      skills.set(s.name, { name: s.name, description: s.description || s.name, category });
      _ansSkills.add(s.name);
      count++;
    }
    if (count > 0) console.log(`[skill-registry] 已同步 ${count} 个 ANS 技能`);
    return count;
  } catch (e) {
    console.warn(`[skill-registry] ANS 技能同步异常：${(e as Error).message}`);
    return -1;
  }
}

/**
 * 同步 ANS 技能——**幂等 + 失败可重试**（zx_20260929 M1）。返回是否**已同步**。
 *
 * 此前 `agent-executor` 用进程级布尔 `_ansSkillsSynced`：失败也置位 ⇒ ANS 未起/网络抖一次即**永久失效**。
 * 现在只有**成功**才置位；失败留痕并记退避窗口，窗口过后下次调用**确实重试**。
 *
 * `opts.now` 是**时钟接缝**（仅测试用）：注入一个晚于退避窗口的时刻即可验证「窗口过后确实重试」。
 */
export async function syncSkillsFromAnsOnce(creds: AnsCreds, opts: { now?: number } = {}): Promise<boolean> {
  const now = opts.now ?? Date.now();
  if (_ansSync.ok) return true;
  if (now < _ansSync.retryAfter) return false;
  _ansSync.attempts++;
  const n = await syncSkillsFromAns(creds);
  if (n >= 0) {
    _ansSync.ok = true;
    _ansSync.lastError = null;
    return true;
  }
  _ansSync.lastError = `ANS 技能同步失败（已试 ${_ansSync.attempts} 次，下次退避 ${ANS_SYNC_RETRY_MS / 1000}s 后）`;
  _ansSync.retryAfter = now + ANS_SYNC_RETRY_MS;
  console.warn(`[skill-registry] ${_ansSync.lastError}`); // 留痕：此前是 `catch {}` 里的一声闷响
  return false;
}

/**
 * 技能加载/同步的**账**（只读诊断，zx_20260929 M1）。
 * 让「没同步上」与「同步了但本来就没技能」可分——不再只有 `catch {}` 里的一声闷响。
 */
export function skillLoadState(): {
  agentSkillDirs: string[];
  ansSynced: boolean;
  ansAttempts: number;
  ansLastError: string | null;
} {
  return {
    agentSkillDirs: [..._agentSkillDirs].map(k => k.replace(/^dir:/, '')),
    ansSynced: _ansSync.ok,
    ansAttempts: _ansSync.attempts,
    ansLastError: _ansSync.lastError,
  };
}

/** 执行技能：代码执行型走 execute；提示词型返回指令内容 */
export async function executeSkill(name: string, input: string, ctx: SkillContext = {}): Promise<string> {
  const skill = skills.get(name);
  if (!skill) return JSON.stringify({ error: `未知技能: ${name}。可用: ${[...skills.keys()].join(', ')}` });
  return runSkillDefinition(name, skill, input, ctx);
}
