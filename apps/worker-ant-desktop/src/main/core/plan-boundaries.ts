/**
 * zx_20261203_7 S1/S2「界·约」：**方案全局边界**的抽取与越界判定（纯函数、零 IO、零 DB）。
 *
 * 病根（真标本 task `99699905`，怡寿里 S6）：任务从方案的**里程碑分节**启动，题面/上下文只带那一节；
 * 方案 §2.2「不改造老后端（`yishouli_backend/`）与老小程序（`mp/`）」这条**全局非目标**没进题面，
 * agent 只读了 S6 分节（offset 279），把废弃的 `mp/` 当成"三端"之一改了；收口也没有一处提醒
 * "你改了方案明确排除的仓"。
 *
 * 本模块只回答两件事：
 *   ① 这份方案文档里，"全局边界（非目标 + 受控仓库）"是哪几行？明确排除了哪些仓？
 *   ② 本任务改动过的路径里，有没有落在这些排除仓内的？
 *
 * 口径（"不猜"）：抽不到非目标段、没有否定词 + 反引号 `x/` 路径 ⇒ 返回 null / 不产生越界。
 */

/** 注入上下文的边界文本上限（避免把整份 60KB 方案塞进去）。 */
export const PLAN_BOUNDARY_MAX_CHARS = 900;

/** 否定词：出现这些词的行里，反引号包裹的 `x/` 才算"明确排除的仓"。 */
const NEGATION_RE = /不改造|不改|不修改|禁止|不碰|不动|不得改|不要改/;

/** 反引号里的目录 token（以 `/` 结尾，如 `mp/`、`yishouli_backend/`）。 */
const BACKTICK_DIR_RE = /`([^`\s]+?\/)`/g;

export interface PlanBoundaries {
  /** 可直接注入上下文的边界文本（非目标 bullets + 受控仓库行），已截断到有界。 */
  text: string;
  /** 明确排除的仓（归一化：去 `./`、去尾部 `/`，如 `mp`、`yishouli_backend`）。 */
  excludedRepos: string[];
}

/** 归一化仓 token：去空白/引号/`./`/尾部 `/`；空或含空格则丢弃（不是目录）。 */
function normalizeRepoToken(raw: string): string {
  const t = String(raw ?? '').trim().replace(/^\.\//, '').replace(/\/+$/, '');
  if (!t || /\s/.test(t)) return '';
  return t;
}

/**
 * 从一份方案 Markdown 抽「全局边界」。返回 null = 这份文档里没有可用的非目标/受控仓库。
 *
 * 抽取口径（与方案文档实际形状对齐）：
 *   · 非目标段：heading 含「非目标」或「明确排除」——取其下 bullet/正文，直到下一个 heading；
 *   · 受控仓库：任意一行含「受控仓库」（表格行或 bullet）；
 *   · 排除仓：非目标段（无该段则全文）里**含否定词**的行，反引号包裹的 `x/` 目录。
 */
export function extractPlanBoundaries(markdown: string): PlanBoundaries | null {
  const lines = String(markdown ?? '').split(/\r?\n/);

  // 1) 非目标段
  let headingIdx = -1;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    if (/^#{1,6}\s+/.test(line) && /(非目标|明确排除)/.test(line)) { headingIdx = i; break; }
  }
  const nonGoalLines: string[] = [];
  if (headingIdx >= 0) {
    for (let i = headingIdx + 1; i < lines.length; i++) {
      const line = lines[i]!;
      if (/^#{1,6}\s+/.test(line)) break;
      const t = line.trim();
      if (t) nonGoalLines.push(t);
    }
  }

  // 2) 受控仓库行
  let controlledLine = '';
  for (const line of lines) {
    if (/受控仓库/.test(line) && line.trim()) { controlledLine = line.trim(); break; }
  }

  if (nonGoalLines.length === 0 && !controlledLine) return null;

  const text = [...nonGoalLines, controlledLine].filter(Boolean).join('\n').trim().slice(0, PLAN_BOUNDARY_MAX_CHARS);
  if (!text) return null;

  // 3) 明确排除的仓
  const excluded = new Set<string>();
  const scanLines = nonGoalLines.length > 0 ? nonGoalLines : lines.map((l) => l.trim());
  for (const line of scanLines) {
    if (!NEGATION_RE.test(line)) continue;
    for (const m of line.matchAll(BACKTICK_DIR_RE)) {
      const tok = normalizeRepoToken(m[1] ?? '');
      if (tok) excluded.add(tok);
    }
  }

  return { text, excludedRepos: [...excluded] };
}

export interface ExcludedRepoViolation {
  /** 命中的排除仓（归一化，如 `mp`）。 */
  repo: string;
  /** 相对工作目录的路径（如 `mp/src/pages/worker/income/income.vue`）。 */
  path: string;
}

/**
 * 本任务改动路径里，落在方案明确排除仓内的那些。
 *
 * @param markdown 方案文档全文（不可读时传空串 ⇒ 空结果）
 * @param changedAbsPaths 本任务写/改/登记的绝对路径
 * @param workingDir 项目工作目录
 */
export function detectExcludedRepoWrites(
  markdown: string,
  changedAbsPaths: readonly string[],
  workingDir: string,
): ExcludedRepoViolation[] {
  const bounds = extractPlanBoundaries(markdown);
  if (!bounds || bounds.excludedRepos.length === 0) return [];
  const root = String(workingDir ?? '').trim();
  if (!root) return [];
  const rootAbs = root.replace(/[\\/]+$/, '');
  const out: ExcludedRepoViolation[] = [];
  const seen = new Set<string>();
  const relSep = /[\\/]/;
  for (const abs of changedAbsPaths) {
    const norm = String(abs ?? '').replace(/[\\/]+/g, '/');
    const rootNorm = rootAbs.replace(/[\\/]+/g, '/');
    if (!norm.startsWith(rootNorm + '/')) continue;
    const rel = norm.slice(rootNorm.length + 1);
    if (!rel || rel.split(relSep).includes('..')) continue;
    for (const repo of bounds.excludedRepos) {
      if (rel === repo || rel.startsWith(repo + '/')) {
        const key = repo + '|' + rel;
        if (!seen.has(key)) { seen.add(key); out.push({ repo, path: rel }); }
      }
    }
  }
  return out;
}
