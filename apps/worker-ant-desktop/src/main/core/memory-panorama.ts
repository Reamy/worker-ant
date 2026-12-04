/**
 * zx_20261204_1 S1「度」: 项目知识全景的**输入指纹**（纯函数、零 IO）。
 *
 * 病根：`synthesizeProjectKnowledge` 每小时对每个近 7 天活跃项目**无条件**调一次 LLM，
 *   调完删旧插新。输入（候选记忆正文 + 旁证材料）没变时，这一轮只是在重复烧 token。
 * 治法：算术级输入指纹；指纹未变且已有正文 ⇒ 不调 LLM、不写库。指纹只算哈希，不存正文副本。
 */
import { createHash } from 'node:crypto';

export interface PanoramaCandidate {
  memory_type: string;
  content: string;
}

/**
 * 全景输入指纹：候选记忆（类型 + 正文，顺序敏感）+ 旁证材料文本。
 * 任一正文/类型/旁证变化 ⇒ 指纹变化；同输入恒同指纹。
 */
export function panoramaFingerprint(memories: readonly PanoramaCandidate[], materialsText: string): string {
  const h = createHash('sha1');
  for (const m of memories) {
    h.update(String(m.memory_type ?? '')).update('\u0000').update(String(m.content ?? '')).update('\u0001');
  }
  h.update('\u0002').update(String(materialsText ?? ''));
  return h.digest('hex');
}

/** 读 panorama 行 `context_json.synthesis_fingerprint`；坏 JSON / 缺键 / 空串 ⇒ `null`（不猜）。 */
export function readPanoramaFingerprint(contextJson: string | null | undefined): string | null {
  if (!contextJson) return null;
  try {
    const ctx = JSON.parse(contextJson) as { synthesis_fingerprint?: unknown };
    const fp = ctx.synthesis_fingerprint;
    return typeof fp === 'string' && fp.length > 0 ? fp : null;
  } catch {
    return null;
  }
}

/** 是否需要重算：无现存行 / 无正文 / 指纹不等 ⇒ true；否则 false（输入未变）。 */
export function panoramaNeedsRebuild(
  existing: { content?: string | null; fingerprint?: string | null } | null | undefined,
  fingerprint: string,
): boolean {
  if (!existing) return true;
  if (!existing.content || existing.content.trim().length === 0) return true;
  return existing.fingerprint !== fingerprint;
}

interface PanoramaDb {
  prepare(sql: string): {
    get(...args: unknown[]): unknown;
    run(...args: unknown[]): unknown;
  };
}

/** 读项目现存全景的正文与指纹；无行 ⇒ `null`。 */
export function readExistingPanorama(
  db: PanoramaDb,
  projectId: string,
): { id?: string; content?: string; fingerprint: string | null } | null {
  const row = db
    .prepare("SELECT id, content, context_json FROM wa_memories WHERE project_id = ? AND memory_type = 'panorama' ORDER BY updated_at DESC LIMIT 1")
    .get(projectId) as { id?: string; content?: string; context_json?: string } | undefined;
  if (!row) return null;
  return { id: row.id, content: row.content, fingerprint: readPanoramaFingerprint(row.context_json) };
}

/** 把本轮指纹写回 panorama 行（best-effort：写不进只导致下一轮重算，不阻断落库）。 */
export function savePanoramaFingerprint(db: PanoramaDb, id: string, fingerprint: string): void {
  try {
    const row = db.prepare('SELECT context_json FROM wa_memories WHERE id = ?').get(id) as { context_json?: string } | undefined;
    const ctx = row?.context_json ? (JSON.parse(row.context_json) as Record<string, unknown>) : {};
    ctx.synthesis_fingerprint = fingerprint;
    ctx.synthesis_at = new Date().toISOString();
    db.prepare('UPDATE wa_memories SET context_json = ? WHERE id = ?').run(JSON.stringify(ctx), id);
  } catch { /* 指纹写不进 ⇒ 下一轮重算 */ }
}
