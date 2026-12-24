/**
 * zx_20261204_9 S4「方案文档 lint」——规划任务产出的方案文档的**纯函数**体检口。
 *
 * 三个判据（全部只返回问题，不写库、不阻断；调用方按 `[WARN]` 入账）：
 *   ① `milestone_declaration`：正文出现 S/M 号但方案顶部没有**可解析**的声明行；
 *   ② `parent_requirement`：父题面的 `- ` 条目在最终方案里找不到落点；
 *   ③ `vacuity_hint`：`### S\d` 章节里没有“反例/改前/当前不满足/验收判据”任一标记。
 *
 * 纪律（见 plans/improve/zx_20261204_9.md S4）：
 *   · **直接复用** `parseMilestoneScheme`——`> **里程碑编号**：S1–S9` 含“里程碑编号”字样，
 *     但解析器不认（`**` 插在字样与冒号之间）；若在此另写一个“是否含字样”的宽松判据，
 *     真反例就永远报不出来。判据必须与 `collectMilestones` 同源。
 *   · **不做** `intermediate_naming`（中间稿命名）的 lint：本函数拿不到路径/兄弟信息，
 *     容易把“正文含基线”的最终稿误报；命名只由拆解提示词硬规则约束。
 *   · 父要求关键词抽取是**启发式**，一律只作 WARN；不自动改写用户文档。
 */
import { collectMilestones, parseMilestoneScheme } from './task-accounting.js';
import { extractMilestoneBrief } from './plan-milestone-brief.js';

export type PlanDocLintCode = 'milestone_declaration' | 'parent_requirement' | 'vacuity_hint' | 'milestone_brief_acceptance' | 'acceptance_too_short' | 'criteria_path_shape';

export interface PlanDocLintIssue {
  code: PlanDocLintCode;
  /** 人读文案（不含 `[WARN]` 前缀；前缀由调用点统一加，便于两处出口同形）。 */
  message: string;
}

export interface LintPlanDocOptions {
  /** 父任务题面；给了才跑 `parent_requirement`（不传 ⇒ 不猜父要求）。 */
  parentDescription?: string | null;
  /**
   * zx_20261206_3 S2：根方案任务才报「声明了但抽不出实施简报」。
   * 子任务的中间稿（`plans/improve/zx_YYYYMMDD_N/…`）不是终稿，报这条只会制造噪声。
   */
  rootPlan?: boolean;
}

/**
 * “这是不是一个方案文档任务”的**唯一判据**（S4 提示词追加与 S6 收口 lint 共用）。
 *
 * 只在题面点名方案落点/命名规则/实施方案计划时成立；未命中时提示词**逐字节不变**。
 */
export const PLAN_DOC_TASK_RE = /plans\/improve|命名规则|实施方案计划/;

/**
 * zx_20261217_1 B5（修 M-30）：**方案文档文件名判据**——只有 `zx_YYYYMMDD[_N].md` 这类方案正稿才套
 *   里程碑声明 lint；回填/账本/证据文（如 `zx_20261216_41_S_final_回填.md`、`…_S1_账本.md`）不是方案文，
 *   不因正文提到 S 号被误判 `milestone_declaration_missing`。纯函数（零依赖，rr 直跑）。
 */
export function isPlanDocFilename(filePath: string | null | undefined): boolean {
  const base = String(filePath ?? '').replace(/\\/g, '/').split('/').pop() ?? '';
  return /^zx_\d{8}(?:_\d+)?\.md$/i.test(base);
}

export function isPlanDocTaskText(text: string | null | undefined): boolean {
  return PLAN_DOC_TASK_RE.test(String(text ?? ''));
}

/** 正文里的里程碑号提及（S/M + 1–2 位；与 `collectMilestones` 的词形同族）。 */
const MILESTONE_MENTION_RE = /\b(?:S|M)\d{1,2}\b/;
/**
 * `### S1 …` 章节头（S4 明确只对 S 号章节判空性；M 号章节不在本轮范围）。
 *
 * zx_20261222_2 S3（G8）：`\b` 在 `.` 前成立 ⇒ 旧写法把 `### S1.1 缺口` 也认成 S1 节头，
 *   于是节体被切成多段（`### S1.4 验收判据` 落不进 S1 节体）。加负向前瞻 `(?![\d.])`：
 *   小数号标题不再当章节头（`### S1 名称` / `### S1名称` 仍命中）。
 */
const SECTION_HEAD_RE = /^###\s+(S\d{1,2})(?![\d.])/;
/** 任何标题（用于给 `### S\d` 章节划界）。 */
const ANY_HEAD_RE = /^#{1,3}\s/;
/**
 * 小节号标题（`### S1.1 …`）：同一 S 节内的子标题，**不截断**当前节体（zx_20261222_2 S3）。
 *   只认 `Sx.y` 形；`### S2 …` / `## 二、…` 这类真章节仍由 `ANY_HEAD_RE` 截断。
 */
const SUBSECTION_HEAD_RE = /^#{1,3}\s+S\d{1,2}\.\d+\b/;
/** 判据“能区分改前/改后”的标记词。 */
const VACUITY_MARKERS_RE = /反例|改前|当前不满足|验收判据/;

/**
 * zx_20261222_3 B3（M-11 / M-13）：**判据路径形状预检**。
 *
 * 病根：验收判据里写短路径（如 `` `core/jobs/index.ts` ``、`` `core/agent-executor.ts` ``）——
 *   判卷器把反引号内带 `/` 的串当路径解析（相对工作目录）⇒ `criteria_path_missing`，任务暂停。
 * 判据：只扫**里程碑验收判据文本内**的反引号 token；形似文件路径（含扩展名或 ≥3 段）且不以
 *   仓库顶层目录开头 ⇒ WARN（不阻断、不改写文档）。URL（`https://…`）、纯里程碑号、命令串不误报。
 */
const REPO_TOP_DIRS: readonly string[] = [
  'apps/', 'packages/', 'scripts/', 'plans/', 'data/', 'docs/', 'site/', 'business-plan/',
  'build/', 'release/', '.github/', 'tests/', 'test/',
];
/** 形似相对文件路径的 token：只含安全路径字符 + 至少一个 `/`；排除 URL/命令串（不含空格与 `:`）。 */
const PATH_LIKE_TOKEN_RE = /^(?!\.\.\/)[A-Za-z0-9_.\-*@]+\/[A-Za-z0-9_.\-*@/]+$/;
/** `criteriaPathShapeTokens` —— 返回验收判据里「像路径但非仓库相对全路径」的反引号 token（去重保序）。 */
export function criteriaPathShapeTokens(acceptance: string): string[] {
  const text = String(acceptance ?? '');
  const out: string[] = [];
  const seen = new Set<string>();
  for (const m of text.matchAll(/`([^`\n]+)`/g)) {
    let tok = String(m[1] ?? '').trim();
    if (!tok || tok.includes('://') || !PATH_LIKE_TOKEN_RE.test(tok)) continue;
    if (tok.startsWith('./')) tok = tok.slice(2);
    const segs = tok.split('/');
    const hasExt = /\.[A-Za-z0-9]{1,8}$/.test(segs[segs.length - 1] ?? '');
    // 形似文件路径：末段有扩展名，或 ≥3 段（两段无扩展名如 `S1/S2` 不当路径）。
    if (!hasExt && segs.length < 3) continue;
    if (REPO_TOP_DIRS.some((d) => tok.startsWith(d))) continue;
    if (seen.has(tok)) continue;
    seen.add(tok);
    out.push(tok);
  }
  return out;
}

/** 父题面条目：`- ` 开头（允许 `* ` / `• ` 变体，减少中英文混排误伤）。 */
const BULLET_RE = /^\s*[-*•]\s+(.+)$/;
/** 连续中文串（无分词器，按串近似“词”）。 */
const CJK_RUN_RE = /[一-龥]{2,}/g;

/** 标题：Markdown `#`–`######`，或中文编号（`一、` / `二.`）。用于按节区分“要求”与“背景/参考”。 */
const MD_HEAD_RE = /^\s{0,3}#{1,6}\s+/;
const CN_HEAD_RE = /^\s*[一二三四五六七八九十]+[、.]\s*/;
/**
 * 非要求章节标题（zx_20261214_3 B4 M8）。
 *   「理论支撑与参考框架」这类段里的 `- ` 条目是哲学家/文献名，属背景而非硬要求；
 *   旧实现把它们逐条当要求判，34 个人名触发两次 finalize 拒绝。
 *   启发式：标题命中这些词 ⇒ 该节下的条目跳过（下一个标题重置）；**没有任何标题 ⇒ 不做节过滤**（保持旧行为）。
 *   宁可漏报参考段里真写了的要求，也不误报一大片背景名单。
 */
const REFERENCE_SECTION_RE = /理论|参考框架|参考资料|参考|背景|附录|引用|文献/;

/** 标签上限（完整短语，不硬截 8 字；正常标签停在第一个标点，30 字只兜底超长句）。 */
const LABEL_MAX_CHARS = 30;
/** 标签首个分句的终止标点（中英文句读 + 括号/方括号）。 */
const LABEL_STOP_RE = /[：:，,。；;、！!？?（(【\[]/;

/**
 * 通用泛词：只用于**过滤 bigram 关键词**，不从 bullet 正文删字。
 *   「能够/通过/管理/任务」这类词在几乎所有题面都会出现，拿它命中等于没判落点；
 *   但「工蚁/桌面/记忆/技能/步数/轮次/模型」等具体名词不在此表，必须保留。
 *   做法：把词表里每个词的**重叠 bigram** 收进停用集，关键词只排除停用集里的 bigram。
 */
const GENERIC_WORDS = [
  '能够', '可以', '通过', '实现', '管理', '任务', '系统', '需要', '必须', '进行',
  '提供', '支持', '使用', '相关', '相关的', '并且', '以及', '有效', '有效的', '准确', '准确的',
  '能力', '功能', '完成', '确保', '保证', '提升', '优化', '完善', '解决', '处理',
  '数据', '信息', '内容', '方式', '方法', '方面', '层面', '要求', '需求', '目标',
  '结果', '效果', '质量', '效率', '性能', '问题', '过程', '环节', '步骤', '阶段',
  '具体', '明确', '清晰', '完整', '全面', '及时', '快速', '稳定', '安全', '可靠',
  '方便', '简单', '容易', '灵活', '丰富', '强大', '良好',
];

const STOP_BIGRAMS: ReadonlySet<string> = (() => {
  const s = new Set<string>();
  for (const w of GENERIC_WORDS) {
    if (w.length <= 2) { if (w.length === 2) s.add(w); continue; }
    for (let i = 0; i + 2 <= w.length; i += 1) s.add(w.slice(i, i + 2));
  }
  return s;
})();

/** 剥离行内 Markdown 标记（强调/反引号/删除线/链接），只去标记不改字。 */
function stripMarkdownInline(s: string): string {
  return s
    .replace(/`([^`]*)`/g, '$1')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/__([^_]+)__/g, '$1')
    .replace(/~~([^~]+)~~/g, '$1')
    .replace(/\*([^*]+)\*/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .trim();
}

/** 剥离行首的序号/方括号/【】类前缀标签（如 `1. `、`(1)`、`【要求】`、`[P0]`）。 */
function stripLeadingLabels(s: string): string {
  let out = s;
  // 最多剥两层（`1. 【要求】正文` 这类组合）
  for (let k = 0; k < 2; k += 1) {
    const next = out
      .replace(/^\s*(?:[（(]?\d+[）).、]|[①-⑳]|[a-zA-Z][.)])\s*/, '')
      .replace(/^\s*【[^】]*】\s*/, '')
      .replace(/^\s*\[[^\]]*\]\s*/, '')
      .trim();
    if (next === out) break;
    out = next;
  }
  return out;
}

/** 标签取第一个有意义分句（到第一个标点或 30 字为止），而不是硬切前 8 字。 */
function labelOfBullet(body: string): string {
  const clause = body.split(LABEL_STOP_RE)[0]?.trim() ?? '';
  const source = clause || body.trim();
  return source.slice(0, LABEL_MAX_CHARS).trim();
}

/**
 * 把一条父题面条目压成“可检出关键词”。
 *
 * zx_20261214_3 B4（M8）修正旧实现三处病根：
 *   ① 旧 `label` = 首个中文串前 8 字硬切 ⇒ 产出「能够准确且有效的」「各工蚁桌面端能够」这类**半句垃圾标签**；
 *      现剥掉 Markdown 强调/行首序号后取**第一个完整分句**（到标点或 30 字）。
 *   ② 旧关键词按 `i += 2` 不重叠切 ⇒ 「各工蚁桌」只切出 `各工/蚁桌`，漏掉真正的 `工蚁/桌面`；
 *      现对每条 bullet 的**所有中文串**取**重叠 bigram**（`i += 1`），只过滤泛词 bigram。
 *   ③ 旧实现把所有 `- ` 条目都当硬要求（理论/参考段的人名也判）⇒ 现由 `missingParentRequirements`
 *      按标题分节，跳过背景/参考段。
 * 检出采用**任一命中**（见 `lintPlanDoc`）：方案写「排版留专项轮」即可算该条有落点。
 * 纯启发式，误报代价只是一行 WARN。
 */
function keywordsOfBullet(bullet: string): { label: string; words: string[] } | null {
  const raw = String(bullet ?? '').trim();
  if (!raw) return null;
  const body = stripLeadingLabels(stripMarkdownInline(raw));
  if (!body) return null;
  const label = labelOfBullet(body);
  // zx_20261213_4 B1（F7）：2 字残词不判。
  //   病根（2026-12-13 真标本）：父题面条目 `- MCP服务` 只切出中文串「服务」，
  //   方案里任何一处出现「服务」就算有落点——闸门因此把"该条没写"误报成"未落点"，
  //   在 58 条理论题面下连拒两次 finalize。短标签（<3 字）信息量不足以当要求名，直接跳过；
  //   代价是极少数真·两字要求不判——闸门只做提示，宁可漏报不误报。
  if (label.length < 3) return null;
  const runs = body.match(CJK_RUN_RE) ?? [];
  // F7 兼容：中文串全都不足 3 字（如 `MCP服务` 只有「服务」2 字）⇒ 信息量不足，同样跳过。
  if (runs.every((r) => r.length < 3)) return null;
  const words: string[] = [];
  const seen = new Set<string>();
  for (const run of runs) {
    for (let i = 0; i + 2 <= run.length; i += 1) {
      const bg = run.slice(i, i + 2);
      if (STOP_BIGRAMS.has(bg) || seen.has(bg)) continue;
      seen.add(bg);
      words.push(bg);
    }
  }
  // 全是泛词 bigram ⇒ 没有要求特异词，不当硬要求。
  if (words.length === 0) return null;
  return { label, words };
}

/** 识别一行标题并返回标题文字（无标题 ⇒ null）。 */
function headingTitleOf(line: string): string | null {
  const md = MD_HEAD_RE.exec(line);
  if (md) return stripMarkdownInline(line.slice(md[0].length)).trim();
  const cn = CN_HEAD_RE.exec(line);
  if (cn) return stripMarkdownInline(line.slice(cn[0].length)).trim();
  return null;
}

/** 按 `### S\d` 切章节正文（`#`–`###` 任一标题都结束当前章节）。 */
function sSections(text: string): Array<{ id: string; body: string }> {
  const out: Array<{ id: string; body: string }> = [];
  let cur: { id: string; body: string[] } | null = null;
  for (const line of text.split(/\r?\n/)) {
    const head = SECTION_HEAD_RE.exec(line);
    if (head) {
      if (cur) out.push({ id: cur.id, body: cur.body.join('\n') });
      cur = { id: head[1]!, body: [] };
      continue;
    }
    if (cur && ANY_HEAD_RE.test(line)) {
      // zx_20261222_2 S3（G8）：`### S1.1 …` 是 S1 节内的小节标题——不截断节体，
      //   把标题行原样收进当前节体（`### S1.4 验收判据` 这类判据小节因此仍落在 S1 节体内）。
      if (SUBSECTION_HEAD_RE.test(line)) { cur.body.push(line); continue; }
      out.push({ id: cur.id, body: cur.body.join('\n') });
      cur = null;
      continue;
    }
    if (cur) cur.body.push(line);
  }
  if (cur) out.push({ id: cur.id, body: cur.body.join('\n') });
  return out;
}

/** 父要求落点：返回未在那段文本里检出的条目标签（去重、按节跳过参考段）。 */
function missingParentRequirements(text: string, parentDescription: string): string[] {
  const seen = new Set<string>();
  const missing: string[] = [];
  let skipSection = false;
  for (const line of parentDescription.split(/\r?\n/)) {
    const title = headingTitleOf(line);
    if (title !== null) {
      // 标题即划界：进入参考/背景类章节则跳过其下条目，遇到下一个标题重置。
      skipSection = REFERENCE_SECTION_RE.test(title);
      continue;
    }
    if (skipSection) continue;
    const m = BULLET_RE.exec(line);
    if (!m) continue;
    const kw = keywordsOfBullet(m[1]!);
    if (!kw || seen.has(kw.label)) continue;
    seen.add(kw.label);
    if (kw.words.some((w) => text.includes(w))) continue;
    missing.push(kw.label);
  }
  return missing;
}

/**
 * 方案文档体检。纯函数、无 IO；问题按发现顺序返回，空数组 = 无问题。
 */
export function lintPlanDoc(text: string | null | undefined, opts: LintPlanDocOptions = {}): PlanDocLintIssue[] {
  const t = String(text ?? '');
  if (!t.trim()) return [];
  const issues: PlanDocLintIssue[] = [];

  // ① 里程碑声明：正文有号、真解析器却不认 ⇒ 声明缺失/不可解析。
  if (MILESTONE_MENTION_RE.test(t) && parseMilestoneScheme(t) === null) {
    issues.push({
      code: 'milestone_declaration',
      message: '方案正文出现 S/M 里程碑号，但顶部没有可解析的声明行；请写 `> 里程碑编号：S1–S9`（按实际号段，行内不要夹 `**` 等标记），否则方案看板静默留空。',
    });
  }

  // ② 父题面落点：只对 `- ` 条目判，任一条一个中文关键词都找不到 ⇒ 汇总成一条。
  const parentDescription = String(opts.parentDescription ?? '');
  if (parentDescription.trim()) {
    const missing = missingParentRequirements(t, parentDescription);
    if (missing.length > 0) {
      // zx_20261213_4 B1（F7）：未落点**全量列出**（有界 20 条）——旧写法只给前 5 项 + 「等」，
      //   agent 只能自己 grep 全量名字，实测多花约 10 步。给全，返工才有确定动作。
      // zx_20261214_3 B4（M8）：上限提高到 50 条（标签变完整分句后单条更长，20 条不够列全常见题面）。
      const shown = missing.slice(0, 50).join('、');
      issues.push({
        code: 'parent_requirement',
        message: `父题面 ${missing.length} 项未检出落点：${shown}${missing.length > 50 ? `（另有 ${missing.length - 50} 项未列）` : ''}（最终方案未见承接；若属明确不做，请在方案里写明）`,
      });
    }
  }

  // ③ 空性提示：每个 `### S\d` 章节都要能回答“改前哪里为假”。
  //   zx_20261213_4 B1（F8）：判据**复用简报抽取器**（`extractMilestoneBrief` 已被 `ACCEPT_LABELS_CN`
  //   扩到认「验收」）——同一份文档、同一个「验收（机检）：」写法，不能出现"一键建单抽得到、
  //   空性 lint 说没有"的两套词表。旧实现只认「验收判据」四字，真标本 6 节全量误报。
  for (const sec of sSections(t)) {
    if (VACUITY_MARKERS_RE.test(sec.body)) continue;
    const brief = extractMilestoneBrief(t, sec.id);
    if (brief?.acceptance.trim()) continue;
    issues.push({
      code: 'vacuity_hint',
      message: `章节 ${sec.id} 未见「反例 / 改前 / 当前不满足 / 验收判据」任一标记——该节判据可能无法区分改前与改后。`,
    });
  }

  // ④ zx_20261204_10 S1：有里程碑章节/表行、却抽不到「完成判据」⇒ 一键建单会没有验收标准。
  //   zx_20261206_3 S2：**声明了号却完全抽不出简报**（标题形状/表行首列不认）也报——
  //   旧实现只对已命中的号报，整份文档形状不认时一声不吭，收口照样过、桌面却建不出单。
  //   不阻断、不改写文档；只对根方案任务报（子任务中间稿不刷噪声）。
  for (const ms of collectMilestones(t)) {
    const brief = extractMilestoneBrief(t, ms);
    if (!brief) {
      if (opts.rootPlan) {
        issues.push({
          code: 'milestone_brief_acceptance',
          message: `里程碑 ${ms} 已声明，但抽不出章节或排期表行——一键建单将没有验收标准；请把标题写成 \`### ${ms} 名称\`（或 \`## ${ms} 名称\`），或在排期表首列写 \`${ms}\`（不加粗）并补「完成判据」列。`,
        });
      }
      continue;
    }
    if (brief.acceptance.trim()) {
      // zx_20261218_4 B1（M-18）：判据抽出来了但只剩标题/冒号（典型：嵌套子项被当下一字段截断）——
      //   如实提示「疑似被截断」，不阻断、不改写文档。
      const bare = brief.acceptance.replace(/[`*_]/g, '').replace(/\s+/g, ' ').trim();
      if (bare.length < 8 || /[：:]$/.test(bare)) {
        issues.push({
          code: 'acceptance_too_short',
          message: `里程碑 ${ms} 的验收判据疑似被截断（仅抽到「${bare.slice(0, 40)}」）——检查判据列表的子项缩进/写法，避免一键建单只拿到残缺判据。`,
        });
      }
      // zx_20261222_3 B3（M-11 / M-13）：判据路径形状预检——短路径会被判卷器报 criteria_path_missing。
      const badPaths = criteriaPathShapeTokens(brief.acceptance);
      if (badPaths.length > 0) {
        const shown = badPaths.slice(0, 5).join('、');
        issues.push({
          code: 'criteria_path_shape',
          message: `里程碑 ${ms} 验收判据里的路径 ${shown} 不是仓库相对全路径，判卷器会报 criteria_path_missing；请改全路径（如 apps/worker-ant-desktop/src/main/…/${badPaths[0]} 的完整路径）或去掉反引号。`,
        });
      }
      continue;
    }
    issues.push({
      code: 'milestone_brief_acceptance',
      message: `里程碑 ${ms} 有章节或表行，但没有可机检的「完成判据」——一键建单将没有验收标准；请在 §三 表补「完成判据」列，或在章节里写 **${ms} 验收判据** 独立行 / \`- **验收判据**：\` 行内形式。`,
    });
  }

  return issues;
}

/**
 * zx_20261204_9 S4：拆解提示词的**方案文档硬规则**段。
 *
 * 未点名方案落点时返回空串——`buildDecomposePrompt` 的插值因此不追加任何字节
 * （与 `briefRule`/`repoBoundaryRule` 等既有条件段同形，保既有夹具）。
 */
/**
 * zx_20261214_1 B10（M13）：**实施建单时一次性补齐方案文档的「里程碑编号」声明**（纯函数）。
 *
 * 病根（2026-12-14 真标本）：planning 提示词已要求声明行，但方案文档实际没有；实施任务在
 * finalize 的 `milestone_declaration_missing` 门禁前才回改方案文档，S2 因此多出 3 笔补救提交。
 * 这里在建第一张实施单前**幂等**补一行（已有 `里程碑编号` 一字不动；无 `### Sx` 章节不猜）。
 */
export function ensureMilestoneDeclaration(markdown: string): { text: string; changed: boolean; milestones: string[] } {
  const src = String(markdown ?? '');
  if (/里程碑编号/.test(src)) return { text: src, changed: false, milestones: [] };
  const milestones = [...src.matchAll(/^###\s+(S[A-Za-z0-9_]+)\b/gm)]
    .map((m) => m[1]!)
    .filter((v, i, a) => a.indexOf(v) === i);
  if (milestones.length === 0) return { text: src, changed: false, milestones: [] };
  const text = `${src.replace(/\s+$/, '')}\n\n> 里程碑编号：${milestones.join('、')}\n`;
  return { text, changed: true, milestones };
}

export function planDocRuleOf(taskDescription: string | null | undefined): string {
  if (!isPlanDocTaskText(taskDescription)) return '';
  return `\n\n**方案文档硬规则**：本任务产出方案文档时，必须同时满足——
- 最终方案顶部必须有可解析声明行 \`> 里程碑编号：<实际号段>\`（如 \`S1–S9\`；连写号段，行内不要夹 \`**\` 等标记，否则解析器不认、看板静默留空）；
- 中间稿放 \`plans/improve/zx_YYYYMMDD_N/\`（目录），**不要**占用当日最终稿的序号；
- 最终稿必须含**父要求逐条对照表**（父题面每一条 -> 落点章节/明确不做），且每个里程碑章节都要有**反例行**（写清改前哪里为假）；
- 里程碑标题写成 \`### Sx 名称\`（或 \`## Sx 名称\`；\`## 六、Sx · 名称\` 也认）；排期表首列写 \`Sx\`（不加粗）并补「完成判据」列；
- 每个里程碑必须有可机检的验收判据：优先独立行 \`**Sx 验收判据**\`，也接受 \`- **验收判据**：\` 行内形式（冒号后可带文字）、fenced code block，或在 §三 表补「完成判据」列；
- 涉及「走查 / 截图 / 机器人逐态截图」的里程碑，题面必须写明**可执行的工具**，或改成「静态锚点 + 运行时补测清单」；不得把不可执行的截图要求写成硬判据（否则实施体只能静态推导，证据失真）。`;
}
