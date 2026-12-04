/**
 * zx_20261204_2 S2「落」：跨机成果物的**本机落盘与登记**，唯一写口。
 *
 * 病根：远端回执只有 `name/type`，本机不落件、不登记；用户看到“完成”却拿不到件。
 * 本模块只做两件事：
 *   ① 把随单文本**校验后**写进 `<dataDir>/remote-artifacts/<taskId>/`（哈希/字节/路径围栏）；
 *   ② 经既有 `createDeliverable` 登记为成果（描述写清来自哪台节点），不新造成果类型与事件。
 *
 * 纪律：
 *   · 远端内容是**不可信输入**：只写文本、不执行、不覆盖同名异内容文件；
 *   · 目标根用 `data/remote-artifacts/`（**不落** `task_outputs`——后者在引擎噪声表里）；
 *   · 幂等：同 sha1 已存在 ⇒ 复用/不重复登记；重复拍不新增行与文件。
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type Database from 'better-sqlite3';
import { createDeliverable } from './deliverable-lifecycle.js';
import {
  REMOTE_ARTIFACT_LIMITS,
  artifactTypeForName,
  sanitizeRemoteArtifactName,
  type RemoteArtifactBundle,
  type RemoteArtifactEntry,
} from './remote-artifact.js';

export type RemoteArtifactFailReason =
  | 'no_data_dir' | 'sha1_mismatch' | 'size_mismatch' | 'empty_name'
  | 'write_failed' | 'register_failed' | 'duplicate_mismatch'
  | 'too_large' | 'budget';

export interface LandedRemoteArtifact {
  name: string;
  sha1: string;
  bytes: number;
  filePath: string;
  deliverableId: string;
}

export interface RemoteArtifactLandingResult {
  targetDir: string | null;
  landed: LandedRemoteArtifact[];
  failed: Array<{ name: string; reason: RemoteArtifactFailReason }>;
  /** `createDeliverable` 是否新建了行（false = 幂等复用既有行）。 */
  created: number;
}

export interface LandRemoteArtifactsOptions {
  dataDir?: string | null;
  localTaskId: string;
  projectId: string;
  nodeId: string;
  bundle: RemoteArtifactBundle;
  /** 测试注入；缺省写盘。 */
  writeFile?: (absPath: string, data: Buffer) => void;
  /** 测试注入；缺省 `fs.existsSync` + 读盘算 sha1。 */
  readFile?: (absPath: string) => Buffer | null;
}

function safeTaskDirName(taskId: string): string {
  const s = String(taskId ?? '').trim().replace(/[^A-Za-z0-9_-]/g, '_');
  return s || 'unknown-task';
}

function sha1Of(buf: Buffer): string {
  return crypto.createHash('sha1').update(buf).digest('hex');
}

function candidateNames(name: string): string[] {
  const ext = path.extname(name);
  const stem = ext ? name.slice(0, -ext.length) : name;
  return [name, ...[2, 3, 4, 5, 6, 7, 8, 9].map((n) => `${stem}-${n}${ext}`)];
}

/**
 * 把一份随单包落盘并登记。**不抛**：单件失败记入 `failed`，继续下一件。
 * 返回的 `targetDir` 为 null 表示没给 dataDir（未落任何件）。
 */
export function landRemoteArtifacts(db: Database.Database, opts: LandRemoteArtifactsOptions): RemoteArtifactLandingResult {
  const out: RemoteArtifactLandingResult = { targetDir: null, landed: [], failed: [], created: 0 };
  const dataDir = String(opts.dataDir ?? '').trim();
  if (!dataDir) {
    for (const a of opts.bundle.artifacts) out.failed.push({ name: safeName(a), reason: 'no_data_dir' });
    return out;
  }
  const targetDir = path.join(dataDir, 'remote-artifacts', safeTaskDirName(opts.localTaskId));
  out.targetDir = targetDir;
  try { fs.mkdirSync(targetDir, { recursive: true }); } catch {
    for (const a of opts.bundle.artifacts) out.failed.push({ name: safeName(a), reason: 'write_failed' });
    return out;
  }

  const writeFile = opts.writeFile ?? ((p: string, data: Buffer) => fs.writeFileSync(p, data));
  const readFile = opts.readFile ?? ((p: string) => {
    try { return fs.readFileSync(p); } catch { return null; }
  });

  let totalBytes = 0;
  for (const entry of opts.bundle.artifacts) {
    const name = safeName(entry);
    if (!name) { out.failed.push({ name: 'artifact', reason: 'empty_name' }); continue; }
    // 远端是**不可信输入**：即使对端没按上限裁，本端仍按同一把尺再挡一次。
    if (out.landed.length >= REMOTE_ARTIFACT_LIMITS.maxFiles) { out.failed.push({ name, reason: 'budget' }); continue; }
    if (entry.bytes > REMOTE_ARTIFACT_LIMITS.maxFileBytes) { out.failed.push({ name, reason: 'too_large' }); continue; }
    if (totalBytes + entry.bytes > REMOTE_ARTIFACT_LIMITS.maxTotalBytes) { out.failed.push({ name, reason: 'budget' }); continue; }

    const buf = Buffer.from(String(entry.content ?? ''), 'utf8');
    if (buf.length !== entry.bytes) { out.failed.push({ name, reason: 'size_mismatch' }); continue; }
    const sha1 = sha1Of(buf);
    if (sha1 !== entry.sha1) { out.failed.push({ name, reason: 'sha1_mismatch' }); continue; }

    const picked = pickTargetPath(targetDir, name, sha1, readFile);
    if (!picked) { out.failed.push({ name, reason: 'duplicate_mismatch' }); continue; }
    if (picked.write) {
      const abs = path.join(targetDir, picked.fileName);
      // 二次围栏：pickTargetPath 只回 basename，但落地端仍复核绝对路径。
      if (!isInside(targetDir, abs)) { out.failed.push({ name, reason: 'write_failed' }); continue; }
      try { writeFile(abs, buf); } catch { out.failed.push({ name, reason: 'write_failed' }); continue; }
    }

    const abs = path.join(targetDir, picked.fileName);
    const reg = createDeliverable(db, {
      projectId: opts.projectId,
      taskId: opts.localTaskId,
      type: artifactTypeForName(picked.fileName),
      name: picked.fileName,
      description: `跨机回传：${String(opts.nodeId ?? '').slice(0, 8)}`,
      filePath: abs,
      pathLabel: abs,
      via: 'remote_land',
    });
    if (!reg.ok) { out.failed.push({ name, reason: 'register_failed' }); continue; }
    if (reg.created) out.created += 1;
    totalBytes += buf.length;
    out.landed.push({ name: picked.fileName, sha1, bytes: buf.length, filePath: abs, deliverableId: reg.id });
  }

  return out;
}

function safeName(entry: RemoteArtifactEntry): string {
  return sanitizeRemoteArtifactName(entry.name);
}

function isInside(root: string, abs: string): boolean {
  try {
    const r = path.resolve(root);
    const p = path.resolve(abs);
    return p === r || p.startsWith(r + path.sep);
  } catch { return false; }
}

/** 同名同 sha1 ⇒ 复用（write=false）；同名异 sha1 ⇒ 试 `-2/-3…`；全冲突 ⇒ null。 */
function pickTargetPath(
  targetDir: string,
  name: string,
  sha1: string,
  readFile: (absPath: string) => Buffer | null,
): { fileName: string; write: boolean } | null {
  for (const candidate of candidateNames(name)) {
    const abs = path.join(targetDir, candidate);
    const existing = readFile(abs);
    if (existing == null) return { fileName: candidate, write: true };
    if (sha1Of(existing) === sha1) return { fileName: candidate, write: false };
  }
  return null;
}
