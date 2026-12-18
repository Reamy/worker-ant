/**
 * zx_20261022_3 批十二（信·名实）：**任务自有文件账** —— "这行脏是谁写的"必须有一本账。
 *
 * 病根（真标本 094a8b47 / e54532f9）：finalize 提交闸按**整仓** `git status --porcelain` 判——
 *   多任务并行共写一树时，A 任务会被 B 任务的 64 项未提交改动拦住；而它既没 shell 也无从归属，
 *   于是"要求提交"这一条**永远无法满足**。本账记 write_file/edit_file 落过的绝对路径，
 *   提交闸只认本任务写过/登记的路径（交付物表仍并集，覆盖子进程落盘后人工登记的文件）。
 *
 * 单一读面：`ownedPaths`。写口只在 `tools/write.ts` 两个工具成功后各调一次 `recordTaskFile`。
 */
import path from 'node:path';
import fs from 'node:fs';
import type Database from 'better-sqlite3';
import { runShellCommand } from './shell-exec.js';
import { collectRepoStatuses } from './working-tree.js';

/** 记一笔自有文件（幂等：同任务同路径只更新时间与来源）。 */
export function recordTaskFile(db: Database.Database, taskId: string, absPath: string, via: string): void {
  try {
    const p = path.resolve(absPath);
    db.prepare(
      `INSERT INTO wa_task_files (task_id, path, via) VALUES (?, ?, ?)
       ON CONFLICT(task_id, path) DO UPDATE SET via = excluded.via, last_at = datetime('now')`,
    ).run(taskId, p, via);
  } catch {
    /* 记账失败不阻断写入：文件已落盘，闸门缺账时按"无法归属"如实降级（warn） */
  }
}

/** 写账/快照路径归一：`\` → `/`、去前导 `./` 与多余前导 `/`（比较两侧用同一口径）。 */
export function normalizeLedgerPath(p: string): string {
  return String(p ?? '').replace(/\\/g, '/').replace(/^\.\//, '').replace(/^\/+/, '').trim();
}

/**
 * 该相对路径是否落在本任务写账内（归因的唯一路径判据）。
 *
 * 同路径直接命中；另允许「工作目录是 git 仓的子目录」时快照路径以 `/<写账相对路径>` 结尾
 * （git 通道的路径相对仓根、写账路径相对工作目录，两者只差一层前缀）。
 */
export function isPathInLedger(rel: string, owned: ReadonlySet<string>): boolean {
  const p = normalizeLedgerPath(rel);
  if (!p) return false;
  if (owned.has(p)) return true;
  for (const o of owned) if (o && p.endsWith(`/${o}`)) return true;
  return false;
}

/**
 * zx_20261218_3 S3（归因同源）：**本任务写入账的单一只读口** —— `wa_task_files` 里本任务写过的路径。
 *
 * 归因（世界模型审计的 `[文件新增]` / 第二通道清单 / `data/` 非沙箱 WARN / `change_evidence`）
 * 只认这一本账：工作树里多出来的 untracked 文件若不在这本账里，就不是本任务写的
 * （监控轮询器、ANS、日志等其它进程的写入不再冒名；`fileMutationCount>0` 也不再作凭据）。
 *
 * 返回：相对 `workingDir`、`/` 归一、去重保序的相对路径清单；三种情况**分得清**：
 *   · 表可读且有行 ⇒ 账内路径清单；
 *   · 表可读但本任务 0 行 ⇒ `[]`（有表、确实没写过）；
 *   · 表不存在 / 查询异常（老库、旧夹具手写 DDL）⇒ `null` —— 调用方据此**回落旧行为**
 *     （mtime 窗口扫描），不把「读不到账」冒充成「没写过」。
 */
export function taskWrittenRelPaths(
  db: Database.Database,
  taskId: string,
  workingDir: string,
): string[] | null {
  let rows: Array<{ path?: string | null }>;
  try {
    rows = db.prepare('SELECT path FROM wa_task_files WHERE task_id = ?').all(taskId) as Array<{ path?: string | null }>;
  } catch {
    return null; // 缺表/异常 ⇒ null（不是空账）
  }
  const wd = String(workingDir ?? '').trim();
  const out: string[] = [];
  const seen = new Set<string>();
  for (const r of rows) {
    const raw = String(r?.path ?? '').trim();
    if (!raw) continue;
    const abs = path.isAbsolute(raw) ? raw : path.resolve(wd || '.', raw);
    const relRaw = wd ? (path.relative(wd, abs) || abs) : abs;
    // zx_20261218_4 B8（M-23）：只认工作目录内的相对路径——`/tmp` 探针等外部路径过滤掉
    //   （`path.relative` 对目录外给出 `../…` 前缀；缺 workingDir 时 abs 为绝对路径也过滤）。
    if (!wd || !relRaw || relRaw === '.' || relRaw === '..' || relRaw.startsWith('..' + path.sep) || relRaw.startsWith('../') || path.isAbsolute(relRaw)) continue;
    const rel = normalizeLedgerPath(relRaw);
    if (!rel || rel.startsWith('..') || seen.has(rel)) continue;
    seen.add(rel);
    out.push(rel);
  }
  return out;
}

/** 本任务写过（账）∪ 已登记交付物（表）的绝对路径，去重、保序。 */
export function ownedPaths(db: Database.Database, taskId: string): string[] {
  const out = new Set<string>();
  try {
    const rows = db.prepare('SELECT path FROM wa_task_files WHERE task_id = ?').all(taskId) as Array<{ path: string }>;
    for (const r of rows) if (r.path) out.add(path.resolve(r.path));
  } catch { /* 老库无表 ⇒ 空账 */ }
  try {
    const rows = db.prepare('SELECT file_path FROM wa_deliverables WHERE task_id = ? AND file_path IS NOT NULL').all(taskId) as Array<{ file_path: string }>;
    for (const r of rows) if (r.file_path) out.add(path.resolve(r.file_path));
  } catch { /* 查询失败按无登记 */ }
  return [...out];
}

/**
 * 纯判据：**自有路径 ∩ 工作树脏路径** → 本任务自有的未提交绝对路径清单。
 *
 * zx_20261123_2「见」：提交闸与收口提示**共用这一份实现**——此前闸内联同一段计算，
 * 收口提示却只看整树（把别人的脏账算到本任务头上），两处口径不同才是"未提交看不见"的根。
 */
export function computeOwnedDirty(
  owned: readonly string[],
  dirt: ReadonlyArray<{ root: string; lines: readonly string[] }>,
): string[] {
  const ownedAbs = new Set(owned.map((p) => path.resolve(p)));
  const ownedDirty = new Set<string>();
  for (const d of dirt) {
    for (const line of d.lines) {
      for (const rel of porcelainPaths(line)) {
        const abs = path.resolve(d.root, rel);
        if (ownedAbs.has(abs)) ownedDirty.add(abs);
      }
    }
  }
  return [...ownedDirty];
}

/**
 * 收口提示行（纯文本、零 IO）：本任务自有未提交文件 > 0 才出行。
 *
 * 与 `gitWorkingTreeAdvice`（整树 INFO）并列：那条回答"工作树有多脏"，本行回答
 * "**本任务自己的活有没有提交**"——后者才是「completed 掩盖未提交」需要被看见的那一面。
 */
export function ownedDirtyWarnLine(ownedDirty: readonly string[], limit = 8): string | null {
  if (ownedDirty.length === 0) return null;
  const shown = ownedDirty.slice(0, Math.max(1, limit));
  return `[WARN] 本任务自有 ${ownedDirty.length} 个文件未提交：${shown.join('、')}`
    + `${ownedDirty.length > shown.length ? ' 等' : ''}。项目约定要求提交；引擎不自动提交。`;
}

/** 取本任务自有未提交路径（只读 `git status`；非 git/失败 ⇒ 空）。 */
export function ownedDirtyPaths(db: Database.Database, taskId: string, workingDir: string): string[] {
  const owned = ownedPaths(db, taskId);
  if (owned.length === 0) return [];
  const statuses = collectRepoStatuses(workingDir);
  return computeOwnedDirty(owned, statuses.map((s) => ({ root: s.root, lines: [...s.untracked, ...s.modified] })));
}

/** 收口用：本任务自有未提交文件的 WARN 行（无则 `null`，永不抛）。 */
export function ownedDirtyCheckLine(db: Database.Database, taskId: string, workingDir: string): string | null {
  try {
    return ownedDirtyWarnLine(ownedDirtyPaths(db, taskId, workingDir));
  } catch {
    return null;
  }
}

/** `git status --porcelain` 的一行 → 该行涉及的仓内相对路径（含重命名的两端）。 */
export function porcelainPaths(line: string): string[] {
  const body = line.slice(3).trim();
  if (!body) return [];
  const arrow = body.split(' -> ');
  return arrow.map((s) => s.replace(/^"|"$/g, '').trim()).filter(Boolean);
}

/** 该行是否落在自有路径集内（按仓根解析后比较，避免 `/a/./b` 与 `/a/b` 两说）。 */
export function lineIsOwned(root: string, line: string, ownedAbs: ReadonlySet<string>): boolean {
  return porcelainPaths(line).some((rel) => ownedAbs.has(path.resolve(root, rel)));
}

/** 自某文件上溯找 `.git`（目录即仓根）；找不到返回 null。 */
export function gitRootOf(absPath: string): string | null {
  let dir = path.dirname(path.resolve(absPath));
  for (let i = 0; i < 40; i++) {
    if (fs.existsSync(path.join(dir, '.git'))) return dir;
    const up = path.dirname(dir);
    if (up === dir) break;
    dir = up;
  }
  return null;
}

/**
 * zx_20261022_3 批十二（毛选·没有调查就没有发言权）：给**验收判卷**补只读的执行面证据。
 *
 * 判卷器是一发 LLM（`checkAcceptanceCriteria`），此前只看会话/交付摘录，DoD 里那些
 * "node --check / BUILD SUCCESS / 行数 / 未提交"的条目它**无从核实**。这里由引擎**只读**执行
 * `git status`/`git diff --stat`（范围严格限本任务自有文件），把真实仓库状态交给判卷器。
 * 失败/超时一律返回空串——判卷不因取证失败而卡死或冒充通过。
 */
export async function renderOwnedRepoEvidence(db: Database.Database, taskId: string): Promise<string> {
  const owned = ownedPaths(db, taskId);
  if (owned.length === 0) return '';
  const byRoot = new Map<string, string[]>();
  for (const p of owned.slice(0, 60)) {
    const root = gitRootOf(p);
    if (!root) continue;
    const arr = byRoot.get(root) ?? [];
    arr.push(path.relative(root, p));
    byRoot.set(root, arr);
  }
  const parts: string[] = [];
  for (const [root, files] of byRoot) {
    const quoted = files.map((f) => `"${f}"`).join(' ');
    try {
      const st = await runShellCommand(`git status --porcelain -- ${quoted}`, { cwd: root, timeoutMs: 8_000, maxBuffer: 512 * 1024 });
      const df = await runShellCommand(`git diff --stat -- ${quoted}`, { cwd: root, timeoutMs: 8_000, maxBuffer: 512 * 1024 });
      parts.push(
        `仓库 ${root}\n· 自有文件（${files.length}）：${files.slice(0, 20).join('、')}${files.length > 20 ? ' 等' : ''}`
        + `\n· git status：${st.ok && st.stdout.trim() ? st.stdout.trim() : '（无未提交改动）'}`
        + `\n· git diff --stat：${df.ok && df.stdout.trim() ? df.stdout.trim() : '（无差异）'}`,
      );
    } catch { /* 取证失败不留假证据 */ }
  }
  return parts.join('\n\n').slice(0, 4000);
}

export interface GitGateInput {
  /**
   * 题面/策略是否**要求本任务提交**。
   * zx_20261202_5 S1：由 `commit-policy.ts` 的三态判据给出，`forbidden`（「不得 git commit」/父任务统一提交）
   * **不再**传 true；本字段名沿用旧名只为不破坏既有 rr 调用点，语义已是 `requiresCommit`。
   */
  mentionsGit: boolean;
  /** 本形态工具面是否含 shell（无 shell ⇒ 无论多脏都只能警示） */
  hasShell: boolean;
  /** 本任务自有绝对路径集（`ownedPaths`） */
  owned: readonly string[];
  /** 逐仓 porcelain 行 */
  dirt: ReadonlyArray<{ root: string; lines: readonly string[] }>;
}

export interface GitGateVerdict {
  mode: 'pass' | 'warn' | 'block';
  /** 本任务自己的未提交路径（绝对） */
  ownedDirty: string[];
  reason: string;
}

/**
 * 提交闸判据（**纯函数**，rr 直跑真实现）。
 * - 未要求提交 ⇒ pass；
 * - 有 shell 且自有路径脏 ⇒ block（只点自己的文件，不再拿他人改动说事）；
 * - 有 shell 且他人脏/自身干净 ⇒ pass；
 * - 无 shell ⇒ warn（拦也没用：给不了执行面，硬拦等于死锁，真标本 094a8b47 的循环）；
 * - 自有路径**一无所知** ⇒ warn（"无法归属"不能说成"你脏了"）。
 */
export function gitGateVerdict(input: GitGateInput): GitGateVerdict {
  if (!input.mentionsGit) return { mode: 'pass', ownedDirty: [], reason: '题面未要求提交' };
  const list = computeOwnedDirty(input.owned, input.dirt);
  if (!input.hasShell) {
    return { mode: 'warn', ownedDirty: list, reason: '本任务形态无 shell 工具面——提交无法由执行体完成，降级为警示' };
  }
  if (input.owned.length === 0) {
    return { mode: 'warn', ownedDirty: list, reason: '本任务无自有文件账（未 write_file/登记交付物），无法按路径归属提交' };
  }
  if (list.length > 0) {
    return { mode: 'block', ownedDirty: list, reason: `本任务自有 ${list.length} 个文件未提交` };
  }
  return { mode: 'pass', ownedDirty: [], reason: '本任务自有文件均已提交（工作树中的其他改动不属于本任务）' };
}
