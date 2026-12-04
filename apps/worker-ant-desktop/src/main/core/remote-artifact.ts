/**
 * zx_20261204_2 S1「交」：跨机成果物**随单回传**的取数与裁剪，唯一真源。
 *
 * 病根（2026-12-04 真账）：ANS `ans_node_requests` 25 条 done 里 22 条没有产出清单，
 * 其余 3 条只有 `name/type`；`node-receipt.ts` 头注释亦明说「仅元数据，不传文件」。
 * 用户看到“远端完成”，本机却拿不到件。本模块只做三件事：
 *   ① 从**任务产出清单**（`listTaskArtifacts` 的归属 ∪ 贡献）取件，不扫整个盘；
 *   ② 只取文本白名单、按件数/单件/合计三重上限裁剪；超限**整件不传**并如实记原因；
 *   ③ 密钥扫描命中即不传内容（只留文件名与原因），绝不把凭据带出本机。
 *
 * 纪律（与方案 §1 同文）：
 *   · 纯函数、零 electron；读盘走可注入 `readFile`（rr 可直跑真实现）；
 *   · 路径必须落在 `roots`（项目工作目录 / dataDir）内，`..` 一律拒；
 *   · 只读不写；不执行任何落地内容。
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type Database from 'better-sqlite3';
import { listTaskArtifacts } from './task-artifacts.js';
import { scanForSecrets } from './secret-scan.js';

export const REMOTE_ARTIFACT_LIMITS = {
  maxFiles: 5,
  maxFileBytes: 256 * 1024,
  maxTotalBytes: 512 * 1024,
  maxNameChars: 120,
} as const;

/** 可随单回传的文本扩展名（含报告、diff、配置与常见代码）。 */
const TEXT_EXTENSIONS = new Set([
  '.md', '.markdown', '.txt', '.json', '.jsonl', '.csv', '.tsv', '.log',
  '.patch', '.diff', '.yml', '.yaml', '.toml', '.ini',
  '.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs', '.py', '.sql',
  '.html', '.css', '.sh', '.bash', '.zsh',
]);

/** 高熵启发式只对“非代码”报告类扩展名生效，避免把代码里的哈希误判成凭据。 */
const HIGH_ENTROPY_CHECK_EXTENSIONS = new Set(['.md', '.markdown', '.txt', '.json', '.jsonl', '.csv', '.tsv', '.log']);

const CODE_EXTENSIONS = new Set([
  '.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs', '.py', '.sql', '.sh', '.bash', '.zsh', '.html', '.css',
]);

export type RemoteArtifactOmitReason =
  | 'too_large' | 'binary' | 'secret' | 'out_of_root' | 'missing' | 'unreadable' | 'budget';

export interface RemoteArtifactEntry {
  /** basename，已 sanitize（禁路径分隔/控制字符/`..`）。 */
  name: string;
  /** 成果类型（`doc` / `code`），按扩展名归一。 */
  type: 'doc' | 'code';
  /** 内容 sha1（落地端据此校验）。 */
  sha1: string;
  /** 原始字节数。 */
  bytes: number;
  /** UTF-8 正文；只用于传输，落盘后不写回 `context_json`。 */
  content: string;
}

export interface RemoteArtifactOmission {
  name: string;
  bytes: number | null;
  reason: RemoteArtifactOmitReason;
}

export interface RemoteArtifactBundle {
  /** 任务产出清单总数（含未随单的件）。 */
  declared: number;
  artifacts: RemoteArtifactEntry[];
  omitted: RemoteArtifactOmission[];
}

/** 文件名归一：只取 basename，洗掉控制字符与路径分隔；空/`..` 回落 `artifact`。 */
export function sanitizeRemoteArtifactName(raw: unknown): string {
  const base = path.basename(String(raw ?? '').replace(/\\/g, '/'));
  const cleaned = base
    .replace(/[\u0000-\u001f\u007f]/g, '')
    .replace(/[\/\\]/g, '')
    .trim();
  if (!cleaned || cleaned === '.' || cleaned === '..') return 'artifact';
  return cleaned.slice(0, REMOTE_ARTIFACT_LIMITS.maxNameChars);
}

/** 成果类型归一：`.md/.txt` 与其余文本一律 `doc`，代码扩展名 `code`。 */
export function artifactTypeForName(name: unknown): 'doc' | 'code' {
  const ext = path.extname(String(name ?? '')).toLowerCase();
  return CODE_EXTENSIONS.has(ext) ? 'code' : 'doc';
}

/**
 * 可读根：项目工作目录（`wa_projects.working_dir`）+ 数据目录。
 * 读不到项目行 ⇒ 只保留 dataDir（不猜 cwd）。去重、去空。
 */
export function remoteArtifactRoots(db: Database.Database, projectId: unknown, dataDir: unknown): string[] {
  const roots: string[] = [];
  const add = (p: unknown) => {
    const s = String(p ?? '').trim();
    if (!s) return;
    let abs = '';
    try { abs = path.resolve(s); } catch { return; }
    if (!roots.includes(abs)) roots.push(abs);
  };
  const pid = String(projectId ?? '').trim();
  if (pid) {
    try {
      const row = db.prepare('SELECT working_dir FROM wa_projects WHERE id = ?').get(pid) as { working_dir?: unknown } | undefined;
      add(row?.working_dir);
    } catch { /* 项目表读不到 ⇒ 只用 dataDir，不编路径 */ }
  }
  add(dataDir);
  return roots;
}

function isInsideRoots(absPath: string, roots: readonly string[]): boolean {
  if (roots.length === 0) return false;
  let p = '';
  try { p = path.resolve(absPath); } catch { return false; }
  return roots.some((root) => {
    if (!root) return false;
    return p === root || p.startsWith(root + path.sep);
  });
}

function isBinaryBuffer(buf: Buffer): boolean {
  // NUL 字节是二进制的最强信号；UTF-8 文本不应含 NUL。
  return buf.includes(0);
}

function hasBlockingSecret(text: string, ext: string): boolean {
  let hits: ReturnType<typeof scanForSecrets> = [];
  try { hits = scanForSecrets(text); } catch { return true; } // 扫描器异常 ⇒ fail closed（宁可不传）
  return hits.some((h) => h.kind !== 'high_entropy' || HIGH_ENTROPY_CHECK_EXTENSIONS.has(ext));
}

export interface CollectRemoteArtifactsOptions {
  db: Database.Database;
  taskId: string;
  /** 允许读取的根（项目工作目录 / dataDir）。空 ⇒ 全部判根外。 */
  roots: readonly string[];
  /** 测试注入；缺省读盘。 */
  readFile?: (absPath: string) => Buffer;
  /** 测试注入；缺省 statSync。 */
  statFile?: (absPath: string) => { isFile: boolean; size: number } | null;
}

/**
 * 取任务产出清单并裁剪成随单包。**不抛**：单件读失败记 `unreadable`，继续下一件。
 * 返回的 `declared` 是清单总数（含 omitted），调用方据此判断“缺件”。
 */
export function collectRemoteArtifacts(opts: CollectRemoteArtifactsOptions): RemoteArtifactBundle {
  const readFile = opts.readFile ?? ((p: string) => fs.readFileSync(p));
  const statFile = opts.statFile ?? ((p: string) => {
    try {
      const st = fs.statSync(p);
      return { isFile: st.isFile(), size: st.size };
    } catch { return null; }
  });

  let rows: ReturnType<typeof listTaskArtifacts> = [];
  try {
    rows = listTaskArtifacts(opts.db, { taskIds: [opts.taskId], includeMissing: false });
  } catch {
    return { declared: 0, artifacts: [], omitted: [] }; // 读不到清单 ⇒ 不编件
  }

  const bundle: RemoteArtifactBundle = { declared: rows.length, artifacts: [], omitted: [] };
  let totalBytes = 0;

  for (const row of rows) {
    const name = sanitizeRemoteArtifactName(row.name || row.path || 'artifact');
    const abs = String(row.path ?? '').trim();
    if (!abs) {
      bundle.omitted.push({ name, bytes: null, reason: 'missing' });
      continue;
    }
    if (!isInsideRoots(abs, opts.roots)) {
      bundle.omitted.push({ name, bytes: null, reason: 'out_of_root' });
      continue;
    }
    const ext = path.extname(name).toLowerCase();
    if (!TEXT_EXTENSIONS.has(ext)) {
      const st = statFile(abs);
      bundle.omitted.push({ name, bytes: st?.size ?? null, reason: 'binary' });
      continue;
    }
    const st = statFile(abs);
    if (!st || !st.isFile) {
      bundle.omitted.push({ name, bytes: null, reason: 'missing' });
      continue;
    }
    if (st.size > REMOTE_ARTIFACT_LIMITS.maxFileBytes) {
      bundle.omitted.push({ name, bytes: st.size, reason: 'too_large' });
      continue;
    }
    if (bundle.artifacts.length >= REMOTE_ARTIFACT_LIMITS.maxFiles || totalBytes + st.size > REMOTE_ARTIFACT_LIMITS.maxTotalBytes) {
      bundle.omitted.push({ name, bytes: st.size, reason: 'budget' });
      continue;
    }
    let buf: Buffer;
    try { buf = readFile(abs); } catch {
      bundle.omitted.push({ name, bytes: st.size, reason: 'unreadable' });
      continue;
    }
    if (isBinaryBuffer(buf)) {
      bundle.omitted.push({ name, bytes: buf.length, reason: 'binary' });
      continue;
    }
    const content = buf.toString('utf8');
    // 只有“按 UTF-8 再编码回原字节”才算无损文本；否则按二进制拒（落地端无法验字节）。
    if (!Buffer.from(content, 'utf8').equals(buf)) {
      bundle.omitted.push({ name, bytes: buf.length, reason: 'binary' });
      continue;
    }
    if (hasBlockingSecret(content, ext)) {
      bundle.omitted.push({ name, bytes: buf.length, reason: 'secret' });
      continue;
    }
    bundle.artifacts.push({
      name,
      type: artifactTypeForName(name),
      sha1: crypto.createHash('sha1').update(buf).digest('hex'),
      bytes: buf.length,
      content,
    });
    totalBytes += buf.length;
  }

  return bundle;
}

/** 防御式读取远端回执里的 `artifacts`（不可信输入；坏形状 ⇒ 空包，不猜）。 */
export function parseRemoteArtifactBundle(raw: unknown): RemoteArtifactBundle {
  const o = (raw && typeof raw === 'object' && !Array.isArray(raw)) ? raw as Record<string, unknown> : {};
  const declared = Number.isFinite(Number(o.declared)) ? Math.max(0, Math.floor(Number(o.declared))) : 0;
  const artifacts: RemoteArtifactEntry[] = [];
  for (const item of Array.isArray(o.artifacts) ? o.artifacts : []) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const a = item as Record<string, unknown>;
    const name = typeof a.name === 'string' ? a.name : '';
    const content = typeof a.content === 'string' ? a.content : '';
    const sha1 = typeof a.sha1 === 'string' ? a.sha1 : '';
    const bytes = Number(a.bytes);
    if (!name || !content || !sha1 || !Number.isFinite(bytes) || bytes < 0) continue;
    artifacts.push({
      name,
      type: a.type === 'code' ? 'code' : 'doc',
      sha1,
      bytes: Math.floor(bytes),
      content,
    });
  }
  const omitted: RemoteArtifactOmission[] = [];
  for (const item of Array.isArray(o.omitted) ? o.omitted : []) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const x = item as Record<string, unknown>;
    const name = typeof x.name === 'string' ? x.name : '';
    const reason = typeof x.reason === 'string' ? x.reason : '';
    if (!name || !reason) continue;
    omitted.push({
      name,
      bytes: Number.isFinite(Number(x.bytes)) ? Math.floor(Number(x.bytes)) : null,
      reason: reason as RemoteArtifactOmitReason,
    });
  }
  const declaredFinal = Math.max(declared, artifacts.length + omitted.length);
  return { declared: declaredFinal, artifacts, omitted };
}

/** 持久化/事件用的去内容视图：绝不把 `content` 写进 `context_json`。 */
export function artifactBundleSummary(bundle: RemoteArtifactBundle): {
  declared: number;
  artifacts: Array<{ name: string; type: string; sha1: string; bytes: number }>;
  omitted: RemoteArtifactOmission[];
} {
  return {
    declared: bundle.declared,
    artifacts: bundle.artifacts.map((a) => ({ name: a.name, type: a.type, sha1: a.sha1, bytes: a.bytes })),
    omitted: bundle.omitted.map((o) => ({ name: o.name, bytes: o.bytes, reason: o.reason })),
  };
}
