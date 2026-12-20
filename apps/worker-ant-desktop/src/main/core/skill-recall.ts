/**
 * zx_20261220_2 S1：**项目技能按需召回**——纯函数、零 IO / 零时钟 / 零网络。
 *
 * 病根：`exec-context.ts` 此前只把 `approvedProjectSkillNames` 按名称字母序的前 5 个名字拼成
 *   〖项目技能（用 skill 工具调用）〗a、b、c，模型看不到「这技能是干什么的、何时该用」——
 *   真库 40 条已批准技能只被真正调用过 2 次（`use_count` 合计 2）。
 *
 * 本模块只做一件事：给定任务文本与候选技能（名称 + 描述 + 使用次数），按**可复算的字面相关性**
 *   挑出 top-K（默认 3 条、≤200 token），生成「- 名称：一句用途」块；**零命中就不注入**。
 *
 * 纪律：
 *   · 分词/预算复用既有 `extractKeywords`（含中文 bigram）与 `estimateTokensFromChars` 唯一口径，
 *     不另写第二份分词/估算；
 *   · 不调用 LLM（确定性、零成本、可复算）；同分按 `useCount` 降序、名称升序稳定排序；
 *   · 描述超长只截描述（加省略号），**永不截技能名**；超预算时丢名次最低的整条（不截半行）。
 */
import { extractKeywords } from './memory-select.js';
import { estimateTokensFromChars } from './token-estimate.js';

/** 设置键（缺省开；显式 false 回退旧「名字列表」行为）。 */
export const SKILL_RECALL_SETTING_KEY = 'engine.skill_recall';

/** 最多注入几条（米勒 7±2 下的有界窗口；与旧 `slice(0,5)` 相比更少更准）。 */
export const SKILL_RECALL_MAX_ITEMS = 3;
/** 注入块 token 预算（字符估算口径，见 `token-estimate.ts`）。 */
export const SKILL_RECALL_MAX_TOKENS = 200;
/** 描述最多保留几个字符（超出加「…」）。 */
export const SKILL_RECALL_DESC_MAX = 48;
/** 关键词重合最低分（低于 1 不选）。 */
export const SKILL_RECALL_MIN_SCORE = 1;

export const SKILL_RECALL_HEADER = '【项目技能（按任务相关度挑选；用 skill 工具按名称调用）】';

export interface SkillRecallCandidate {
  name: string;
  description?: string;
  useCount?: number;
}

export interface SkillRecallSelected {
  name: string;
  description: string;
  score: number;
  matched: string[];
  /** 实际拼进注入块的那一行（`- 名称：用途`）。 */
  line: string;
}

export interface SkillRecallResult {
  selected: SkillRecallSelected[];
  omitted: number;
  reason: 'ok' | 'no_match' | 'empty_candidates';
  /** 完整注入块；无选中时为空串。 */
  text: string;
}

function clipDescription(raw: string, max: number): string {
  const s = raw.replace(/\s+/g, ' ').trim();
  if (s.length <= max) return s;
  return `${s.slice(0, max)}…`;
}

function keywordSet(text: string): Set<string> {
  return new Set(extractKeywords(text.toLowerCase()));
}

/** 拼单行（名称不截断；描述为空时只写名称）。 */
export function renderSkillRecallLine(name: string, description: string): string {
  const desc = clipDescription(description, SKILL_RECALL_DESC_MAX);
  return desc ? `- ${name}：${desc}` : `- ${name}`;
}

/** 仅拼块（供测试与调用方复用）；空数组 ⇒ 空串。 */
export function renderSkillRecallBlock(lines: readonly string[]): string {
  if (lines.length === 0) return '';
  return `${SKILL_RECALL_HEADER}\n${lines.join('\n')}`;
}

/**
 * 按任务文本召回相关技能。
 * 计分：任务关键词 ∩ 名称关键词 ×2 + 任务关键词 ∩ 描述关键词（不与名称重复计）×1 + 任务原文含完整技能名 ×2。
 * 未达最低分不选；零命中返回空块（不注入无关内容）。
 */
export function recallSkills(
  taskText: string,
  candidates: readonly SkillRecallCandidate[],
  opts: { maxItems?: number; maxTokens?: number } = {},
): SkillRecallResult {
  const list = Array.isArray(candidates) ? candidates : [];
  if (list.length === 0) return { selected: [], omitted: 0, reason: 'empty_candidates', text: '' };
  const maxItems = Math.max(1, Math.floor(Number(opts.maxItems) || SKILL_RECALL_MAX_ITEMS));
  const maxTokens = Math.max(1, Math.floor(Number(opts.maxTokens) || SKILL_RECALL_MAX_TOKENS));
  const taskLower = String(taskText ?? '').toLowerCase();
  const taskKw = [...keywordSet(taskText ?? '')];
  const taskSet = new Set(taskKw);

  const scored: Array<{ cand: SkillRecallCandidate; score: number; matched: string[]; line: string }> = [];
  for (const cand of list) {
    const name = String(cand?.name ?? '').trim();
    if (!name) continue;
    const desc = String(cand?.description ?? '');
    const nameKw = keywordSet(name.replace(/[_-]+/g, ' ') + ' ' + name);
    const descKw = keywordSet(desc);
    const matchedName = taskKw.filter((k) => nameKw.has(k));
    const matchedDesc = taskKw.filter((k) => descKw.has(k) && !nameKw.has(k));
    let score = matchedName.length * 2 + matchedDesc.length;
    const matched = [...matchedName, ...matchedDesc];
    if (name.length >= 2 && taskLower.includes(name.toLowerCase())) {
      score += 2;
      matched.push(name);
    }
    if (score < SKILL_RECALL_MIN_SCORE) continue;
    scored.push({ cand: { ...cand, name, description: desc }, score, matched, line: renderSkillRecallLine(name, desc) });
  }

  if (scored.length === 0) return { selected: [], omitted: list.length, reason: 'no_match', text: '' };

  scored.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    const ua = Number.isFinite(Number(a.cand.useCount)) ? Number(a.cand.useCount) : 0;
    const ub = Number.isFinite(Number(b.cand.useCount)) ? Number(b.cand.useCount) : 0;
    if (ub !== ua) return ub - ua;
    return a.cand.name.localeCompare(b.cand.name);
  });

  let chosen = scored.slice(0, maxItems);
  // 预算超限时丢名次最低的整条（不截行）——chosen 按名次降序，故从尾部弹。
  const buildText = (): string => renderSkillRecallBlock(chosen.map((s) => s.line));
  while (chosen.length > 0 && estimateTokensFromChars(buildText().length) > maxTokens) chosen = chosen.slice(0, -1);
  const selected: SkillRecallSelected[] = chosen.map((s) => ({
    name: s.cand.name,
    description: clipDescription(s.cand.description ?? '', SKILL_RECALL_DESC_MAX),
    score: s.score,
    matched: [...new Set(s.matched)],
    line: s.line,
  }));
  if (selected.length === 0) return { selected: [], omitted: list.length, reason: 'no_match', text: '' };
  return {
    selected,
    omitted: list.length - selected.length,
    reason: 'ok',
    text: renderSkillRecallBlock(selected.map((s) => s.line)),
  };
}
