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

export type PlanDocLintCode = 'milestone_declaration' | 'parent_requirement' | 'vacuity_hint' | 'milestone_brief_acceptance';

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

export function isPlanDocTaskText(text: string | null | undefined): boolean {
  return PLAN_DOC_TASK_RE.test(String(text ?? ''));
}

/** 正文里的里程碑号提及（S/M + 1–2 位；与 `collectMilestones` 的词形同族）。 */
const MILESTONE_MENTION_RE = /\b(?:S|M)\d{1,2}\b/;
/** `### S1 …` 章节头（S4 明确只对 S 号章节判空性；M 号章节不在本轮范围）。 */
const SECTION_HEAD_RE = /^###\s+(S\d{1,2})\b/;
/** 任何标题（用于给 `### S\d` 章节划界）。 */
const ANY_HEAD_RE = /^#{1,3}\s/;
/** 判据“能区分改前/改后”的标记词。 */
const VACUITY_MARKERS_RE = /反例|改前|当前不满足|验收判据/;

/** 父题面条目：`- ` 开头（允许 `* ` / `• ` 变体，减少中英文混排误伤）。 */
const BULLET_RE = /^\s*[-*•]\s+(.+)$/;
/** 连续中文串（无分词器，按串近似“词”）。 */
const CJK_RUN_RE = /[一-龥]{2,}/g;

/**
 * 把一条父题面条目压成“可检出关键词”。
 *
 * 中文没有空格分词，这里按**连续中文串**近似“词”：取每条前 1–2 个中文串、每串前 4 字，
 * 再按 2 字切（如「界面排版」→ `界面` / `排版`）。检出采用**任一命中**（见 `lintPlanDoc`）：
 * 方案写「排版留专项轮」即可算该条有落点——这正对应 S4 验收判据 2（补一段后 WARN 消失）。
 * 纯启发式，误报代价只是一行 WARN。
 */
function keywordsOfBullet(bullet: string): { label: string; words: string[] } | null {
  const body = String(bullet ?? '').trim();
  if (!body) return null;
  const runs = body.match(CJK_RUN_RE) ?? [];
  const words: string[] = [];
  for (const run of runs.slice(0, 2)) {
    const head = run.slice(0, 4);
    for (let i = 0; i + 2 <= head.length; i += 2) words.push(head.slice(i, i + 2));
  }
  const label = (runs[0] ?? '').slice(0, 8);
  if (!label || words.length === 0) return null;
  // zx_20261213_4 B1（F7）：2 字残词不判。
  //   病根（2026-12-13 真标本）：父题面条目 `- MCP服务` 只切出中文串「服务」，
  //   方案里任何一处出现「服务」就算有落点——闸门因此把"该条没写"误报成"未落点"，
  //   在 58 条理论题面下连拒两次 finalize。短标签（<3 字）信息量不足以当要求名，直接跳过；
  //   代价是极少数真·两字要求不判——闸门只做提示，宁可漏报不误报。
  if (label.length < 3) return null;
  return { label, words };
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
      out.push({ id: cur.id, body: cur.body.join('\n') });
      cur = null;
      continue;
    }
    if (cur) cur.body.push(line);
  }
  if (cur) out.push({ id: cur.id, body: cur.body.join('\n') });
  return out;
}

/** 父要求落点：返回未在那段文本里检出的条目标签（去重、有界）。 */
function missingParentRequirements(text: string, parentDescription: string): string[] {
  const seen = new Set<string>();
  const missing: string[] = [];
  for (const line of parentDescription.split(/\r?\n/)) {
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
      const shown = missing.slice(0, 20).join('、');
      issues.push({
        code: 'parent_requirement',
        message: `父题面 ${missing.length} 项未检出落点：${shown}${missing.length > 20 ? `（另有 ${missing.length - 20} 项未列）` : ''}（最终方案未见承接；若属明确不做，请在方案里写明）`,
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
    if (brief.acceptance.trim()) continue;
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
export function planDocRuleOf(taskDescription: string | null | undefined): string {
  if (!isPlanDocTaskText(taskDescription)) return '';
  return `\n\n**方案文档硬规则**：本任务产出方案文档时，必须同时满足——
- 最终方案顶部必须有可解析声明行 \`> 里程碑编号：<实际号段>\`（如 \`S1–S9\`；连写号段，行内不要夹 \`**\` 等标记，否则解析器不认、看板静默留空）；
- 中间稿放 \`plans/improve/zx_YYYYMMDD_N/\`（目录），**不要**占用当日最终稿的序号；
- 最终稿必须含**父要求逐条对照表**（父题面每一条 -> 落点章节/明确不做），且每个里程碑章节都要有**反例行**（写清改前哪里为假）；
- 里程碑标题写成 \`### Sx 名称\`（或 \`## Sx 名称\`；\`## 六、Sx · 名称\` 也认）；排期表首列写 \`Sx\`（不加粗）并补「完成判据」列；
- 每个里程碑必须有可机检的验收判据：优先独立行 \`**Sx 验收判据**\`，也接受 \`- **验收判据**：\` 行内形式（冒号后可带文字）、fenced code block，或在 §三 表补「完成判据」列。`;
}
