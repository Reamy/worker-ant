/**
 * zx_20261127_10 RSI-2「模型候选改进方案」的**落库口**。
 *
 * 口径（Q3 裁定）：允许大模型产出候选改进方案，但**只落 `pending` 提案**——
 *   · 同一张台账（`wa_self_evolve_proposals`）、同一道人工闸（`selfEvolve:decide`）、
 *     同一套红线守卫（`assertProposalTargetAllowed`，本模块**显式再调一次**：红线要在**写库之前**先拦，
 *     而不是"反正 recordProposal 会拦"——后者一旦被改写，这条防线就静默失效）；
 *   · 模型只提供"候选内容"（文本 / 目标 / 可选的 rr 验证命令），**本模块不调模型、不解释模型**：
 *     取数与调用都在作业层，这样这里可零网络直跑。
 *   · 去重：同 target 已有 pending ⇒ 跳过（与自省扫描同一把尺）。
 *
 * 为什么不在本模块生成文本：生成需要模型，而"模型输出 → 结构化候选"这一步必须由调用方
 *   显式给出形状（否则就成了解析自由文本，正是本仓反复踩的坑）。作业层负责把模型回答变成
 *   `CandidateProposal[]`，本模块只负责**安全落库**。
 */
import type Database from 'better-sqlite3';
import {
  assertProposalTargetAllowed,
  recordProposal,
  type SelfEvolveKind,
} from './self-evolve.js';
import { proposalDedupeVerdict } from './self-evolve-dedupe.js';

export interface CandidateProposal {
  /** 提案类别（`rule` / `threshold` / `skill`） */
  kind: SelfEvolveKind;
  /** 目标（`self_rules.<x>` 等；源码树路径一律拒绝） */
  target: string;
  /** 规则/阈值正文（可选） */
  text?: string;
  /** 说明（为什么提这条） */
  note?: string;
  /** RSI-3：回归门命令（只接受 `scripts/rr_*.ts`，其余丢弃） */
  verifyCmds?: unknown;
  /**
   * S8：反例信号（形如 `assert: …` / `err: …` / `log: …` / `grep: …`，见 `validateCounterEvidence`）。
   * 模型给了就随提案落库；不给也能落，但**批准前**必须由人补齐（`requireCounter` 恒为 true）。
   */
  counterEvidence?: string;
}

export interface RecordCandidatesResult {
  created: string[];
  /** 被拒的候选（target + 原因）——**如实回传**，不静默丢 */
  rejected: Array<{ target: string; reason: string }>;
  /** 因已有 pending 而跳过的 target */
  skipped: string[];
}

/**
 * 把模型候选**安全落库**：红线先拦 → 去重 → 只写 `pending`。
 * 纯本地、零网络、零时钟依赖（`recordProposal` 内部用 datetime('now')，与既有台账同源）。
 */
export function recordCandidateProposals(
  db: Database.Database,
  candidates: readonly CandidateProposal[],
  opts: { source?: string } = {},
): RecordCandidatesResult {
  const out: RecordCandidatesResult = { created: [], rejected: [], skipped: [] };
  for (const c of candidates) {
    const target = String(c?.target ?? '').trim();
    if (!target) { out.rejected.push({ target: '', reason: 'empty_target' }); continue; }
    // ① 红线**写库之前**先拦（显式调用，不依赖下游）
    const guard = assertProposalTargetAllowed(target);
    if (!guard.ok) { out.rejected.push({ target, reason: guard.reason }); continue; }
    // ② 去重：pending / 跨终态 + 证据增量闸（与自省扫描同一把尺）
    const text = String(c.text ?? '').trim();
    const payload = text ? { text, ...(c.kind === 'threshold' ? {} : {}) } : {};
    try {
      const dedupe = proposalDedupeVerdict(db, { kind: c.kind, target, text, payload });
      if (dedupe.skip) { out.skipped.push(target); continue; }
    } catch { /* 读不到台账 ⇒ 照常尝试写入（写入口自己还会再查一次） */ }
    // ③ 只写 pending（recordProposal 的状态列固定为 'pending'）
    const rec = recordProposal(db, {
      kind: c.kind,
      target,
      payload,
      source: opts.source ?? 'model_proposal',
      note: String(c.note ?? '').trim() || '模型产出的候选改进方案——待人工批准后才生效。',
      ...(c.verifyCmds !== undefined ? { verifyCmds: c.verifyCmds } : {}),
      // S8：模型候选同样受反例必填闸约束——模型给了反例就落下来，没给就留空由人补。
      ...(c.counterEvidence !== undefined ? { counterEvidence: c.counterEvidence } : {}),
      requireCounter: true,
    });
    if (!rec.ok) { out.rejected.push({ target, reason: rec.reason }); continue; }
    out.created.push(rec.id);
  }
  return out;
}
