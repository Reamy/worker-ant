/**
 * zx_20261109_1 B2：命令窗口写入的 **run 级合并队列**。
 *
 * 病根：`registerFilesWrittenByCommand` 每跑完一条 `execute_command`/`run_privileged` 就把整棵工作树
 * 盘点一遍（怡寿里实测 **188–217ms/条**，文件 8,857 个）。一个 run 里跑 5–10 条命令，就是 1–2 秒的
 * 净开销，全压在"命令刚返回、模型还在等结果"的那一拍上；而它算出来的东西（窗口内被改过的文件）
 * 到 run 结束才被真正使用（补登记为 doc 产出物）。
 *
 * 治法：命令处只**记窗口**（O(1)，同步），run 结束前**合并成一次**盘点——
 *   ① 取 run 内**最早**的 `sinceMs`（晚开的窗口包含早开的窗口，合并只会变大不会变小）；
 *   ② 同一 run 的工作树扫描（after 快照/审计第二通道）**已经拿到全量 mtime**，优先复用，不再扫第二遍；
 *   ③ 没有可复用的扫描（早退路/异常路）才退回 `listFilesWrittenSince`。
 *
 * 边界如实（承 §6.1-3 红线）：合并把归因窗口从"该条命令"放宽到"本 run 最早那条命令"，
 * 期间**其他来源**的改动会被算进本任务——这是合并的已知代价，只在"单条 >150ms"时启用（实测 188–217ms）。
 */
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { createLogger } from './logger.js';
import { listFilesWrittenSince, type WorkingDirScan } from './world-snapshot.js';
import { isRuntimeArtifactPath } from './deliverable-types.js';
import type { RepoChangeFilter } from './working-tree.js';

const logger = createLogger('command-write-queue');

/**
 * zx_20261223_2 B5（M-20）：**纯测试编排命令**不参与命令写盘归因。
 *
 * 病根（真标本 S_final 10:50:22）：后台 `pnpm rr:all --keep` 的归因窗口（按最早命令启动 mtime 扫）
 * 把监控者 10:50:33 并发写入的 `plans/improve/zx_20261223_1_monitor_findings.md` 记成任务自有文件，
 * finalize 被拦「本任务自有 1 个文件未提交」。测试编排命令只读跑回归、不写工作树（临时日志在 /tmp），
 * 不应开归因窗口。纯函数、零 IO，rr 直跑真实现。
 */
export function isTestOrchestrationCommand(command: string): boolean {
  const s = String(command ?? '').trim();
  const envPrefix = '(?:[A-Za-z_][A-Za-z0-9_]*=\\S*\\s+)*';
  const orch = '(?:pnpm\\s+(?:run\\s+)?rr:all\\b|node\\s+(?:\\.\\/)?scripts\\/run-rr-all\\.mjs\\b)';
  return new RegExp(`(?:^|&&|\\|\\||;|\\||\\()\\s*${envPrefix}${orch}`).test(s);
}

/**
 * zx_20261223_2 B5（M-20）：**命令启动前**对「窗口前已存在的未跟踪文件」取路径快照。
 *
 * 归因窗口只认「窗口内新出现的文件」与「tracked 文件」；窗口前已存在的未跟踪文件（如监控台账）
 * 即使 mtime 在窗口内变化也不归因（宁漏不误：外部并发编辑不再被吞成任务自有文件）。
 * 只用 `git ls-files --others --exclude-standard`（含嵌套仓时以 workingDir 为根，路径按仓根解析成绝对路径）；
 * 非 git / 失败 / 空目录 ⇒ `[]`（不阻断，回退旧 mtime 归因，仅由既有 repoChanged 过滤兜底）。
 * 路径形态取 `workingDir` 的词法形态（macOS `/var`→`/private/var` 等符号链接下与扫描侧同形）。
 */
export function snapshotUntrackedFiles(workingDir: string): string[] {
  const wd = String(workingDir ?? '').trim();
  if (!wd) return [];
  try {
    const abs = path.resolve(wd);
    const top = execFileSync('git', ['-C', abs, 'rev-parse', '--show-toplevel'], {
      encoding: 'utf8',
      timeout: 5000,
      maxBuffer: 64 * 1024,
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
    if (!top) return [];
    let topReal = top;
    let wdReal = '';
    try { topReal = fs.realpathSync(top); } catch { /* 保留 git 原值 */ }
    try { wdReal = fs.realpathSync(abs); } catch { /* workingDir 不存在则按空 */ }
    const out = execFileSync('git', ['-C', top, '-c', 'core.quotepath=false', 'ls-files', '--others', '--exclude-standard'], {
      encoding: 'utf8',
      timeout: 5000,
      maxBuffer: 1024 * 1024,
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    const seen = new Set<string>();
    const res: string[] = [];
    const underWd = !!wdReal && (wdReal === topReal || wdReal.startsWith(topReal + path.sep));
    for (const line of out.split('\n')) {
      const rel = line.trim();
      if (!rel) continue;
      const absTarget = path.resolve(topReal, rel);
      const p = underWd ? path.resolve(abs, path.relative(wdReal, absTarget)) : absTarget;
      if (!seen.has(p)) { seen.add(p); res.push(p); }
    }
    return res;
  } catch {
    return [];
  }
}

/** 合并后的一个写入窗口（每个任务至多一个：run 内所有命令窗口的并集）。 */
export interface CommandWriteWindow {
  projectId: string;
  taskId: string;
  workingDir: string;
  /** run 内最早一条命令的**启动时刻**——窗口的起点。 */
  sinceMs: number;
  /** 窗口内出现过的工具（去重、按首次出现顺序）。 */
  vias: string[];
  /**
   * zx_20261223_2 B5（M-20）：窗口起点前已存在的未跟踪文件绝对路径快照——归因时排除
   * （它们不是本窗口新写出的文件；外部并发编辑不再被算成任务自有）。
   */
  preExistingUntracked?: string[];
}

export interface CommandWriteQueuedItem {
  projectId: string;
  taskId: string;
  workingDir: string;
  sinceMs: number;
  via: string;
  /** zx_20261223_2 B5：见 `CommandWriteWindow.preExistingUntracked`。 */
  preExistingUntracked?: string[];
}

export interface CommandWriteFlushOptions {
  /** 最多补登记几个文件（**显示/落库**上限，非取数上限；超出时如实记日志）。 */
  limit: number;
  /** 逐文件登记（调用方注入，队列模块不碰 `ensureDocDeliverable`/DB 写口）。 */
  register: (absPath: string, via: string, win: CommandWriteWindow) => void;
  /** 本 run 已拿到的全量扫描（含 `mtimeMs`）；有且未被大仓上限截断时优先复用。 */
  scan?: WorkingDirScan | null;
  /**
   * zx_20261203_6 S1：可选的"真实改动面"过滤器。回调拿到本 run 的工作目录，返回 git 改动集；
   * 非 git/失败返回 `null` ⇒ 回退纯 mtime（宁多记不漏记）。调用方注入，队列不直接碰 git。
   */
  repoChanged?: (win: CommandWriteWindow) => RepoChangeFilter | null;
}

/**
 * zx_20261203_6 S1「实」：一个 mtime 命中的候选，是否值得登记为成果。
 *
 * - `filter == null` ⇒ 没有 git 真源，退回 mtime 语义 ⇒ 登记。
 * - 候选落在某个**已查询且未截断**的仓根下 ⇒ 只认该仓真实改动集；内容未变者不登记。
 * - 查询失败 / 截断仓 ⇒ 不敢过滤，登记（不拿半份清单定生死）。
 * - 不在任何已知仓内 ⇒ 无法判断，登记（回退 mtime）。
 *
 * 纯函数、零 IO，rr 可直跑真实现。
 */
export function shouldRegisterCommandWrite(absPath: string, filter: RepoChangeFilter | null): boolean {
  if (!filter) return true;
  const abs = path.resolve(absPath);
  for (const r of filter.repos) {
    if (abs === r.root || abs.startsWith(r.root + path.sep)) {
      if (!r.queried || r.truncated) return true;
      if (r.paths.has(abs)) return true;
      // zx_20261218_4 B6（M-21）：git status 对未跟踪目录默认折叠为一条 `?? src/`（paths 里是 `root/src`）；
      //   目录下的新文件（`root/src/a.ts`）必须认作真实改动，否则 shell 写出的新目录文件会被丢掉。
      for (const p of r.paths) if (abs.startsWith(p + path.sep)) return true;
      return false;
    }
  }
  return true;
}

/**
 * 每个 run 一份实例（由 `buildTools` 注入工具层）——**不用模块级可变全局**：
 * 并发 run 各记各的窗口，互不串味；rr 也可直接构造一份驱动真实现。
 */
export class CommandWriteQueue {
  private pending: CommandWriteWindow | null = null;

  /** 记一条命令窗口（同步、O(1)）。窗口按任务合并：`sinceMs` 取最早，`vias` 去重合并。 */
  enqueue(o: CommandWriteQueuedItem): void {
    if (!o.workingDir || !o.taskId) return;
    const pre = Array.isArray(o.preExistingUntracked) ? [...o.preExistingUntracked] : undefined;
    const prev = this.pending;
    if (!prev) {
      this.pending = {
        projectId: o.projectId, taskId: o.taskId, workingDir: o.workingDir, sinceMs: o.sinceMs, vias: [o.via],
        ...(pre ? { preExistingUntracked: pre } : {}),
      };
      return;
    }
    // zx_20261223_2 B5：合并窗口以**最早**命令的启动前快照为准（窗口起点前已存在的未跟踪文件才排除）。
    if (o.sinceMs < prev.sinceMs) {
      prev.sinceMs = o.sinceMs;
      if (pre) prev.preExistingUntracked = pre;
    } else if (!prev.preExistingUntracked && pre) {
      prev.preExistingUntracked = pre;
    }
    if (!prev.vias.includes(o.via)) prev.vias.push(o.via);
  }

  /** 待盘点窗口是否存在（主路 flush 后为 false ⇒ finally 兜底立即返回，不触发第二遍扫描）。 */
  get hasPending(): boolean { return this.pending !== null; }

  /** 取出并清空（幂等：flush 只会真正跑一次）。 */
  take(): CommandWriteWindow | null {
    const w = this.pending;
    this.pending = null;
    return w;
  }

  /**
   * 盘点并补登记。队列为空 ⇒ 返回 `null`（立即返回，**不扫描**）。
   * 返回 `{ found, registered }` 供调用方/受控回归核对（`found` 是真实命中数，截断也如实）。
   */
  async flush(o: CommandWriteFlushOptions): Promise<{ found: number; registered: number } | null> {
    const win = this.take();
    if (!win) return null;
    let files: string[];
    if (o.scan && !o.scan.truncatedScan) {
      files = o.scan.files
        .filter((f) => typeof f.mtimeMs === 'number' && f.mtimeMs >= win.sinceMs)
        .map((f) => f.abs);
    } else {
      // 无可复用扫描（早退/异常路），或该扫描被大仓上限截断 ⇒ 退回不截断的生产盘点，宁可多扫一遍也不漏。
      files = await listFilesWrittenSince(win.workingDir, win.sinceMs);
    }
    // zx_20261113_2 M13：运行期产物不登记为交付物；同路径只登记一次。
    const uniqueFiles = [...new Set(files)].filter((f) => !isRuntimeArtifactPath(f));
    // zx_20261223_2 B5（M-20）：窗口前已存在的未跟踪文件不归因（外部并发编辑/原有 scratch 文件不算本窗口新写）；
    //   归因只留「窗口内新出现的文件」与「tracked 文件」（tracked 文件不在未跟踪快照里）。
    const preUntracked = new Set((win.preExistingUntracked ?? []).map((p) => path.resolve(p)));
    const candidateFiles = preUntracked.size > 0
      ? uniqueFiles.filter((f) => !preUntracked.has(path.resolve(f)))
      : uniqueFiles;
    // zx_20261203_6 S1「实」：mtime 命中 ≠ 内容真的变了。有 git 真源时只登记真实改动；
    //   非 git/截断回退 mtime（见 shouldRegisterCommandWrite）。
    const repoFilter = o.repoChanged ? o.repoChanged(win) : null;
    const targets = repoFilter ? candidateFiles.filter((f) => shouldRegisterCommandWrite(f, repoFilter)) : candidateFiles;
    if (targets.length === 0) return { found: 0, registered: 0 };
    // zx_20261116_3 M6「轻」：按 200 一批登记，单窗口硬上限 1000；不再只登记前 20 条。
    const perBatch = Math.max(1, o.limit);
    const cap = Math.min(targets.length, 1000);
    // 来源如实：一条命令 ⇒ 旧形（`execute_command`）；合并了多条 ⇒ 全部列出（`execute_command+run_privileged`）。
    const via = win.vias.join('+');
    let registered = 0;
    for (let i = 0; i < cap; i += perBatch) {
      for (const absPath of targets.slice(i, Math.min(i + perBatch, cap))) {
        // 单条失败只跳该条：一条坏登记不该让整轮盘点作废（与旧实现同一纪律）
        try { o.register(absPath, via, win); registered++; } catch { /* 单条登记失败跳过 */ }
      }
    }
    if (targets.length > cap) {
      // 如实记：截断了就说截断了（不冒充"就这些"）
      logger.warn(
        { taskId: win.taskId.slice(0, 8), vias: win.vias, found: targets.length, registered, omitted: targets.length - cap },
        '子进程落盘补登记达到单窗口 1000 上限，余量未逐条登记',
      );
    } else if (registered < targets.length) {
      logger.warn(
        { taskId: win.taskId.slice(0, 8), vias: win.vias, found: targets.length, registered },
        '子进程落盘补登记有失败项',
      );
    }
    return { found: targets.length, registered };
  }
}
