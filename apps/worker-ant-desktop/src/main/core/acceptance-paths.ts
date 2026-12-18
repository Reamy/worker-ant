/**
 * zx_20261109_1 B4（G11）——判据引用的路径**可核性**（确定性，不靠 LLM）。
 *
 * 病根（真库标本 `b8310097` 的子任务）：判据写 `pages/worker/institution/institution.wxml`、
 *   `institution.js`，而工作目录里只有 `mini-mp/src/pages/worker/institution/institution.vue`——
 *   判卷模型按"框架通常如此"补上了不存在的文件名，任务照样被记通过。题在，但题指着**不存在的东西**。
 *
 * 边界（**宁可漏拦，不可把合法判据判成不可核**——本模块的判定会直接导致任务置 paused 待人工）：
 *   · 只认**带目录分隔 + 带已知扩展名**的相对引用。单段文件名（`institution.wxml`、`package.json`）
 *     不核：没有相对基准就无法断言"不存在"，fail-open。
 *   · 绝对路径（`/logs/x.log`）、家目录（`~/…`）、npm 包名（`@scope/pkg`）、
 *     翻出工作目录的 `../` 引用一律不核。
 *   · 解析基底 = 工作目录 + 其一级子目录 + 子工程的 `src`（单仓/多包仓的常见源码根）。
 *     真库 108 条判据只读回放：API 路由（`orders/create`）、代码表达式（`worst.get`）、
 *     并列词（`GET/PUT`）因无已知扩展名被排除；11 条被标缺的引用逐一核实确为臆造/过期。
 *   · 基底枚举被上限截断时**不判缺**（枚举不全 ⇒ 不能断言"哪里都没有"）。
 *
 * 纯逻辑 + 只读 fs：不碰库、不碰 electron，供 rr 以临时目录直跑真实现。
 */
import fs from 'node:fs';
import path from 'node:path';

/** 视为"文件名"的扩展名（小写）。没有扩展名的目录引用一律不核（见文件头边界）。 */
const COMMON_PATH_EXTENSIONS = new Set([
  'ts', 'tsx', 'js', 'jsx', 'mjs', 'cjs', 'json', 'json5', 'md', 'mdx', 'txt',
  'yaml', 'yml', 'toml', 'ini', 'conf', 'cfg', 'env', 'lock',
  'css', 'scss', 'sass', 'less', 'html', 'htm', 'vue', 'svelte',
  'wxml', 'wxss', 'wxs', 'py', 'go', 'rs', 'java', 'kt', 'kts',
  'c', 'h', 'cc', 'cpp', 'hpp', 'cs', 'rb', 'php', 'sh', 'bash', 'zsh', 'ps1',
  'sql', 'db', 'sqlite', 'xml', 'svg', 'png', 'jpg', 'jpeg', 'gif', 'webp',
  'pdf', 'csv', 'log', 'proto', 'graphql', 'gql',
]);

/** 不进入基底枚举的重目录（只影响"找相对基准"，不影响工作目录本身作为基底）。 */
const HEAVY_DIR_NAMES = new Set([
  'node_modules', '.git', 'dist', 'build', 'target', '.next', '.nuxt', '.cache',
  'coverage', '__pycache__', 'venv', '.venv', '.gradle', '.pnpm-store',
]);

/** 一级子目录枚举上限（超出即视为枚举不完整）。 */
export const PATH_BASES_MAX_TOP = 64;
/** 一级子目录下的二级枚举上限（仅取 `src`）。 */
export const PATH_BASES_MAX_SUB = 32;

const TOKEN_RE = /[A-Za-z0-9_./~@-]+/g;
const URLISH_RE = /\b(?:https?|ftp):\/\/\S+/gi;

/**
 * zx_20261208_1 D10（维特根斯坦「意义即用法」）：条件/否定判据里的路径是**可选**的，
 * 缺失不该把整单记成 `criteria_path_missing`（真标本：格力"不做逆向"本就不建 `gree-cloud.ts`）。
 *
 * 只按**行**判语义（确定性、不猜）：命中条件/否定词的行整行不取路径引用。`则` 只在句首/逗号后
 * 才算条件（避免把「规则」这类词当条件）；其余词按原词匹配。fail-open —— 宁可少拦一条，
 * 也不把"本应缺席"判成"交付缺陷"。
 */
const OPTIONAL_PATH_HINT_RE = /若|如果|倘若|假如|一旦|否则|不存在|没有|无需|不必|不需|不应|不得|跳过|可选|可缺省|或缺|不建|不创建|(?:^|[，,；;])\s*则/;

/** 该行是否带条件/否定语义（其中的路径引用视为可选，缺失不计 missing）。 */
export function isOptionalPathLine(line: string): boolean {
  return OPTIONAL_PATH_HINT_RE.test(String(line ?? ''));
}

/**
 * zx_20261218_2 B2（M-13）：**反引号里的 shell 命令标本**不当作判据引用的交付路径。
 *
 * 真标本（zx_20261218_1 S4 判据）：``正例 `sed -n '1,60p' apps/x.ts`、`sed -n '181,260p' plans/…md` 豁免``
 *   ——`apps/x.ts` 只是示例命令里的占位路径，不是要交付的文件；旧实现把它当交付路径核验，
 *   直接触发 `criteria_path_missing` 拦收口（S4 靠用户 confirm_unjudged 豁免才收口）。
 *
 * 边界（沿用本模块 fail-open 纪律：宁可漏拦一条标本路径，不把合法判据判成不可核）：
 *   · 只剔除**反引号/代码围栏内**、且**首词是 shell 命令**（sed/head/tail/cat/grep/awk/node/npx/pnpm/tsx/git）
 *     的片段；正文里裸写的文件路径（如 `见 apps/.../TasksPage.tsx`）一律照旧核验。
 *   · 纯路径/纯文件名片段（首词含 `/` 或 `.`，如 `plans/improve/zx.md`）不是命令标本 ⇒ 不剔除。
 */
const SHELL_SPECIMEN_HEADS: ReadonlySet<string> = new Set([
  'sed', 'head', 'tail', 'cat', 'grep', 'awk', 'node', 'npx', 'pnpm', 'tsx', 'git',
]);

/** 把一行里的「shell 命令标本」代码片段替换为空格（保长度、不影响其余 token）。 */
export function stripShellSpecimenSpans(line: string): string {
  if (!line) return line;
  let out = line;
  // 三反引号围栏内的单行内容与单反引号行内代码一并处理（非贪婪匹配同一行内配对）。
  out = out.replace(/```[^`]*```/g, ' ');
  out = out.replace(/`([^`\n]*)`/g, (_m, inner: string) => {
    const words = inner.trim().split(/\s+/);
    const head = (words[0] ?? '').split('/').pop() ?? '';
    if (!head) return _m;
    // 纯路径片段（如 `src/a.ts`）首词含 `/` 或 `.` ⇒ 不是命令标本
    if (/[/.]/.test(words[0] ?? '')) return _m;
    return SHELL_SPECIMEN_HEADS.has(head) ? ' ' : _m;
  });
  return out;
}

/**
 * 判据文本 → **可能指向工作目录内文件**的相对引用（去重、保首次出现顺序）。
 *
 * 样本（rr 逐条钉住）：`src/pages/a.vue` ⇒ 命中；`src/a.ts:12` ⇒ 归一为 `src/a.ts`（行号剥掉）；
 *   `https://x/a/b.ts`、`dayjs`、`npm run build`、`GET/PUT`、`console.log`、`orders/create`、
 *   `@scope/pkg`、`institution.wxml`（单段）⇒ 一律不命中。
 *   zx_20261218_2 B2：反引号里的 shell 命令标本（如 `sed -n '1,60p' apps/x.ts`）⇒ 不命中。
 */
export function criteriaPathRefs(criteria: string): string[] {
  if (!criteria) return [];
  const out: string[] = [];
  const seen = new Set<string>();
  // zx_20261208_1 D10(b)：逐行判——条件/否定行里的可选路径不进 missing（仍由判卷模型定）。
  for (const rawLine of String(criteria).split(/\r?\n/)) {
    if (isOptionalPathLine(rawLine)) continue;
    const text = stripShellSpecimenSpans(rawLine).replace(URLISH_RE, ' ');
    for (const raw of text.match(TOKEN_RE) ?? []) {
      const token = normalizePathToken(raw);
      if (!token || seen.has(token)) continue;
      if (!looksLikeRelativePath(token)) continue;
      seen.add(token);
      out.push(token);
    }
  }
  return out;
}

function normalizePathToken(raw: string): string {
  let t = raw.replace(/[.,;:!?]+$/, '').replace(/\/+$/, '');
  if (t.startsWith('./')) t = t.slice(2);
  return t;
}

function looksLikeRelativePath(token: string): boolean {
  if (!token.includes('/')) return false;
  if (token.startsWith('/') || token.startsWith('~') || token.startsWith('@')) return false;
  if (token.includes('//')) return false;
  const segments = token.split('/');
  if (segments.some((s) => s === '' || s === '.' || s === '..')) return false;
  const base = segments[segments.length - 1]!;
  const dot = base.lastIndexOf('.');
  if (dot <= 0 || dot === base.length - 1) return false;
  return COMMON_PATH_EXTENSIONS.has(base.slice(dot + 1).toLowerCase());
}

// ─────────────── zx_20261208_1 D10：路径 typo 的邻近/同名容错 ───────────────

type ExistsProbe = (abs: string) => boolean;
type ListDirProbe = (abs: string) => string[] | null;

/** 同名文件的常见扩展名 typo（`.ts` ↔ `.tsx`、`.js` ↔ `.jsx`）。 */
const EXT_SWAPS: Record<string, readonly string[]> = {
  ts: ['tsx'], tsx: ['ts'], js: ['jsx'], jsx: ['js'],
};

/**
 * zx_20261208_1 D10(a)：给定相对引用，给出**有序**的容错候选改写——
 * 扩展名互换、basename 前补 `components/`（真标本 `renderer/src/AppLayout.tsx` →
 * `renderer/src/components/AppLayout.tsx`）。**只在精确命中失败后才试**，精确口径不变。
 */
export function tolerantPathVariants(ref: string): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  const push = (r: string): void => { if (r && !seen.has(r)) { seen.add(r); out.push(r); } };
  const norm = String(ref ?? '').replace(/\\/g, '/').replace(/^\.\//, '');
  push(norm);
  const dot = norm.lastIndexOf('.');
  const slash = norm.lastIndexOf('/');
  if (dot > slash + 1) {
    const ext = norm.slice(dot + 1).toLowerCase();
    for (const e of EXT_SWAPS[ext] ?? []) push(`${norm.slice(0, dot)}.${e}`);
  }
  // 已生成的每个候选（含扩展名换后的）再各补一份 `components/` 插入形。
  for (const r of [...out]) {
    const s = r.lastIndexOf('/');
    if (s <= 0) continue;
    const dir = r.slice(0, s);
    const base = r.slice(s + 1);
    if (!dir.split('/').includes('components')) push(`${dir}/components/${base}`);
  }
  return out;
}

function probeExists(exists: ExistsProbe, abs: string): boolean {
  try { return !!exists(abs); } catch { return false; }
}
function probeListDir(listDir: ListDirProbe, abs: string): string[] | null {
  try { return listDir(abs); } catch { return null; }
}

/** 逐段大小写不敏感解析（大小写 typo）：先精确子项，再在该目录列举中找同名（忽略大小写）。 */
function resolveCaseInsensitive(base: string, rel: string, exists: ExistsProbe, listDir: ListDirProbe): string | null {
  const segs = rel.split('/').filter(Boolean);
  if (segs.length === 0 || segs.length > 24) return null;
  let cur = base;
  for (const seg of segs) {
    const exact = path.join(cur, seg);
    if (probeExists(exists, exact)) { cur = exact; continue; }
    const entries = probeListDir(listDir, cur);
    if (!entries) return null;
    const lower = seg.toLowerCase();
    const hit = entries.find((e) => e.toLowerCase() === lower);
    if (!hit) return null;
    cur = path.join(cur, hit);
  }
  return probeExists(exists, cur) ? cur : null;
}

/**
 * zx_20261208_1 D10(a) 邻近/同名容错解析：精确 → 候选改写（扩展名 / `components/`）→ 大小写不敏感。
 * 返回盘上真实文件的绝对路径；都不中返回 `null`（**不猜**，仍记 missing）。
 */
export function resolvePathWithTolerance(
  base: string, ref: string, exists: ExistsProbe, listDir: ListDirProbe,
): string | null {
  for (const cand of tolerantPathVariants(ref)) {
    const abs = path.join(base, cand);
    if (probeExists(exists, abs)) return abs;
    const ci = resolveCaseInsensitive(base, cand, exists, listDir);
    if (ci) return ci;
  }
  return null;
}

/**
 * 相对引用的候选解析基底：工作目录 + 一级子目录 + 子工程的 `src`。
 * `truncated=true` 表示枚举被上限截断——调用方据此**不判缺**（fail-open）。
 */
export function collectPathBases(workingDir: string): { bases: string[]; truncated: boolean } {
  const bases: string[] = [];
  const wd = String(workingDir ?? '').trim();
  if (!wd) return { bases, truncated: true };
  bases.push(wd);
  const top = listChildDirs(wd);
  if (!top) return { bases, truncated: true };
  let truncated = false;
  let tops = top;
  if (tops.length > PATH_BASES_MAX_TOP) {
    tops = tops.slice(0, PATH_BASES_MAX_TOP);
    truncated = true;
  }
  for (const name of tops) {
    const dir = path.join(wd, name);
    bases.push(dir);
    // zx_20261215_1 B4（M-11 深层诱因）：二级枚举只为补固定的 `src` 一个名字，无需按子目录数截断——
    //   旧实现 `subs.length > PATH_BASES_MAX_SUB` 即置 `truncated=true`，本仓 `data/` 有 222 项
    //   会把整段「工作目录基底」fail-open 跳过、判据路径只能落到跨任务解析（旧轮 73e7de0b 事故）。
    //   现在只在真有 `src` 时补它，枚举完整与否不再被无关子目录数误判。
    const subs = listChildDirs(dir);
    if (subs && subs.includes('src')) bases.push(path.join(dir, 'src'));
  }
  return { bases, truncated };
}

function listChildDirs(dir: string): string[] | null {
  try {
    return fs.readdirSync(dir, { withFileTypes: true })
      .filter((d) => d.isDirectory() && !d.name.startsWith('.') && !HEAVY_DIR_NAMES.has(d.name))
      .map((d) => d.name)
      .sort();
  } catch {
    return null;
  }
}

/**
 * 在全部基底上解析引用；**任一基底存在即算存在**。基底枚举不完整 ⇒ 一律返回空（不判缺）。
 * `exists` 由调用方注入（生产为 `fs.existsSync`），便于 rr 用纯函数直测。
 */
export function missingPathRefs(
  refs: readonly string[],
  bases: readonly string[],
  exists: (abs: string) => boolean,
  opts?: { basesTruncated?: boolean },
): string[] {
  if (opts?.basesTruncated) return [];
  if (bases.length === 0) return [];
  const missing: string[] = [];
  for (const ref of refs) {
    let found = false;
    for (const base of bases) {
      if (exists(path.join(base, ref))) { found = true; break; }
    }
    if (!found) missing.push(ref);
  }
  return missing;
}

// ─────────────── zx_20261110_2 B6：判据路径的**来源阶梯** ───────────────

/** 一条已登记产出物的路径（`taskId` 用于 `resolved_from` 的回指）。 */
export interface RegisteredDeliverablePath {
  taskId: string;
  /** `wa_deliverables.file_path` 原文（可能是绝对路径，也可能是相对工作目录的路径） */
  path: string;
}

/** 单条判据引用的解析结果。`resolved_from` 的取值域由本模块**唯一**定义（调用方不得手抄）。 */
export interface CriteriaPathResolution {
  ref: string;
  resolved: boolean;
  /** 实际落到盘上的文件（绝对路径） */
  resolved_as?: string;
  /** `'own' | 'working_dir' | 'project_deliverable:<taskId>'` */
  resolved_from?: string;
  /** 多命中时的候选（>1 条；此时**不解析**，不猜） */
  ambiguous?: string[];
}

export interface ResolveCriteriaPathsInput {
  refs: readonly string[];
  /** 本任务**已登记**的产出物路径（调用方已按非 retired / 非探针滤过） */
  ownDeliverables: readonly RegisteredDeliverablePath[];
  /** 同项目**其他任务**已登记产出物路径（同上滤过） */
  projectDeliverables: readonly RegisteredDeliverablePath[];
  /** 工作目录解析基底（`collectPathBases` 的产物，第一个是工作目录本身） */
  bases: readonly string[];
  basesTruncated?: boolean;
  /** 世界快照的文件清单（`fileHashes` 还原出的相对路径，可缺省） */
  snapshotPaths?: readonly string[];
  /** 存在性探针（生产为 `fs.existsSync`；本模块零 FS 依赖） */
  exists: (abs: string) => boolean;
  /**
   * zx_20261208_1 D10(a)：目录列举探针——大小写不敏感容错用。缺省为 `fs.readdirSync`；
   * 受控回归可注入虚拟盘面，从而在大小写不敏感的文件系统上也能确定性地测到这条容错。
   */
  listDir?: (abs: string) => string[] | null;
}

export interface ResolveCriteriaPathsResult {
  results: CriteriaPathResolution[];
  /** 全部**未解析**的引用（含多命中的那些——它们同样"没解析成功"） */
  missing: string[];
  /** 多命中、不解析的引用（`missing` 的子集） */
  ambiguous: string[];
  /** 经**其他任务**登记解析成功的条目（供子任务回写自身产出物） */
  crossTask: Array<{ ref: string; resolved_as: string; resolved_from: string; taskId: string }>;
}

const CROSS_TASK_PREFIX = 'project_deliverable:';

/**
 * 判据引用 → 来源阶梯解析（zx_20261110_2 B6「核得清」）。
 *
 * 病根（事故 `68c0a607`）：判据引用的文件**确实存在**，只是登记在**父任务**名下
 * （工程级查重把行留在了别的任务上）⇒ 旧实现只认"本任务产出物 + 工作目录"，
 * 判据被记成 `criteria_path_missing`，整个任务按"判据缺陷"暂停待人工。
 *
 * 阶梯（**先近后远**，一旦命中即停）：
 *   ① 本任务已登记产出物（精确 → 唯一后缀）；
 *   ② 工作目录解析基底（复用 `missingPathRefs` 的"任一基底存在即算存在"口径，取第一个命中的基底）；
 *   ③ 同项目其他任务已登记产出物（精确 → 唯一后缀），记 `project_deliverable:<taskId>`；
 *   ④ 世界快照文件清单唯一后缀命中，记 `working_dir`。
 * 都不中 ⇒ 未解析（调用方仍记 `criteria_path_missing`，并带上试过的来源语义）。
 *
 * 多命中（同一阶梯内 ≥2 个**不同**文件）⇒ 不解析、记 `ambiguous`——**不猜**：
 * 猜错一个文件名，就等于让判卷模型读一份不相干的文件。
 *
 * ⚠ 只解析**存在**的文件：登记了但盘上已没有的路径不算解析成功（否则"题指着一个不存在的东西"
 *   会被一条陈旧登记洗成"可核"，正是 G11 要治的那类失实）。登记行可比盘面多，反向不成立。
 */
export function resolveCriteriaPaths(input: ResolveCriteriaPathsInput): ResolveCriteriaPathsResult {
  const norm = (p: string): string => String(p ?? '').replace(/\\/g, '/');
  const wd = String(input.bases[0] ?? '').trim();
  const absOf = (p: string): string => (path.isAbsolute(p) ? p : (wd ? path.join(wd, p) : p));
  // zx_20261208_1 D10(a)：目录列举探针（缺省 fs；回归可注入虚拟盘面）。
  const listDir: ListDirProbe = input.listDir
    ?? ((abs) => { try { return fs.readdirSync(abs); } catch { return null; } });
  const uniqByAbs = (rows: Array<{ abs: string; taskId: string }>): Array<{ abs: string; taskId: string }> => {
    const seen = new Map<string, { abs: string; taskId: string }>();
    for (const r of rows) if (!seen.has(r.abs)) seen.set(r.abs, r);
    return [...seen.values()];
  };

  /** 精确优先、否则唯一后缀；命中集按**实际文件**去重、按**盘面存在**剔除。 */
  const matchRegistered = (ref: string, rows: readonly RegisteredDeliverablePath[]): Array<{ abs: string; taskId: string }> => {
    const r = norm(ref);
    const exact: Array<{ abs: string; taskId: string }> = [];
    const suffix: Array<{ abs: string; taskId: string }> = [];
    for (const row of rows) {
      const p = norm(row.path);
      if (!p) continue;
      const abs = absOf(row.path);
      let existsNow = false;
      try { existsNow = !!input.exists(abs); } catch { existsNow = false; }
      if (!existsNow) continue; // 登记了但盘上没有 ⇒ 不算解析成功
      if (p === r) exact.push({ abs, taskId: row.taskId });
      else if (p.endsWith(`/${r}`)) suffix.push({ abs, taskId: row.taskId });
    }
    const ex = uniqByAbs(exact);
    if (ex.length > 0) return ex;
    return uniqByAbs(suffix);
  };

  const results: CriteriaPathResolution[] = [];
  const crossTask: ResolveCriteriaPathsResult['crossTask'] = [];

  for (const ref of input.refs) {
    // ① 本任务已登记产出物
    const own = matchRegistered(ref, input.ownDeliverables);
    if (own.length === 1) {
      results.push({ ref, resolved: true, resolved_as: own[0]!.abs, resolved_from: 'own' });
      continue;
    }
    if (own.length > 1) {
      results.push({ ref, resolved: false, ambiguous: own.map((x) => x.abs) });
      continue;
    }
    // ② 工作目录基底（任一基底存在即算存在）；zx_20261208_1 D10(a)：精确不中时再试邻近/同名容错。
    if (!input.basesTruncated && input.bases.length > 0) {
      let hit: string | null = null;
      for (const b of input.bases) {
        // 多个基底同时存在同一个相对路径（多仓/多包工作区）不是"歧义"，取第一个基底（工作目录本身优先）。
        hit = resolvePathWithTolerance(b, ref, input.exists, listDir);
        if (hit) break;
      }
      if (hit) {
        results.push({ ref, resolved: true, resolved_as: hit, resolved_from: 'working_dir' });
        continue;
      }
    }
    // ③ 同项目其他任务已登记产出物
    const cross = matchRegistered(ref, input.projectDeliverables);
    if (cross.length === 1) {
      const from = `${CROSS_TASK_PREFIX}${cross[0]!.taskId}`;
      results.push({ ref, resolved: true, resolved_as: cross[0]!.abs, resolved_from: from });
      crossTask.push({ ref, resolved_as: cross[0]!.abs, resolved_from: from, taskId: cross[0]!.taskId });
      continue;
    }
    if (cross.length > 1) {
      results.push({ ref, resolved: false, ambiguous: cross.map((x) => x.abs) });
      continue;
    }
    // ④ 世界快照文件清单唯一后缀命中
    const r = norm(ref);
    const snapHits = uniqByAbs((input.snapshotPaths ?? [])
      .map((p) => norm(p))
      .filter((p) => p === r || p.endsWith(`/${r}`))
      .map((p) => ({ abs: absOf(p), taskId: '' })));
    if (snapHits.length === 1) {
      results.push({ ref, resolved: true, resolved_as: snapHits[0]!.abs, resolved_from: 'working_dir' });
      continue;
    }
    if (snapHits.length > 1) {
      results.push({ ref, resolved: false, ambiguous: snapHits.map((x) => x.abs) });
      continue;
    }
    // ⑤ 都失败
    results.push({ ref, resolved: false });
  }

  const missing = results.filter((x) => !x.resolved).map((x) => x.ref);
  const ambiguous = results.filter((x) => !x.resolved && (x.ambiguous?.length ?? 0) > 1).map((x) => x.ref);
  return { results, missing, ambiguous, crossTask };
}
