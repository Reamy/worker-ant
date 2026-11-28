/**
 * zx_20261128_2 B3b（RSI-2 真接通）：模型候选改进方案的**作业层**。
 *
 * 此前 `self-evolve-propose.ts` 只是「安全落库口」，除 rr 外**零调用者**——
 *   RSI-2 在真实系统里等于不存在。本模块补上「取数 → 问模型 → 解析 → 落 pending」这一段。
 *
 * 纪律（与 Q3 裁定一致）：
 *   · 模型只产**候选**；一律经 `recordCandidateProposals`（红线写库前先拦 + 同 target 去重 + 只写 pending）；
 *   · 没有可用模型 ⇒ 如实 `no_model`，**不编候选**；
 *   · 取数全部是已发生的事实（拒绝频次 / 验收失败判据 / 低质量计数 / 既有 pending）；
 *   · 每次最多 `SELF_EVOLVE_PROPOSE_LIMIT` 条，防人工闸被噪声淹没。
 */
import type Database from 'better-sqlite3';
import type { AnsClient } from '@worker-ant/ans-client';
import { auxModelRequest } from './model-request.js';
import { recordCandidateProposals, type CandidateProposal } from './self-evolve-propose.js';
import { DEFAULT_SELF_EVOLVE_VERIFY_CMDS, SELF_EVOLVE_KINDS, type SelfEvolveKind } from './self-evolve.js';
import { parseDenyKind } from './self-evolve-scan.js';

export const SELF_EVOLVE_PROPOSE_LIMIT = 3;
export const SELF_EVOLVE_PROPOSE_WINDOW_DAYS = 30;

export interface SelfEvolveSignals {
  windowDays: number;
  denials: Array<{ kind: string; count: number }>;
  acceptanceFailures: Array<{ criterion: string; count: number }>;
  qualityLow: number;
  pendingTargets: string[];
}

function utcSqlText(ms: number): string {
  return new Date(ms).toISOString().slice(0, 19).replace('T', ' ');
}

/** 取数：只读、零 LLM；任一段读不到就少一段（不补 0）。 */
export function collectSelfEvolveSignals(
  db: Database.Database,
  opts: { windowDays?: number; now?: number } = {},
): SelfEvolveSignals {
  const windowDays = Math.max(1, Math.floor(Number(opts.windowDays) || SELF_EVOLVE_PROPOSE_WINDOW_DAYS));
  const now = Number.isFinite(Number(opts.now)) ? Number(opts.now) : Date.now();
  const since = utcSqlText(now - windowDays * 24 * 60 * 60 * 1000);
  const out: SelfEvolveSignals = { windowDays, denials: [], acceptanceFailures: [], qualityLow: 0, pendingTargets: [] };

  try {
    const rows = db.prepare(
      "SELECT deny_reason FROM wa_task_runtime_evidence WHERE created_at >= ? AND deny_reason LIKE 'deny_kind=%'",
    ).all(since) as Array<{ deny_reason?: unknown }>;
    const counts = new Map<string, number>();
    for (const r of rows) {
      const k = parseDenyKind(r.deny_reason);
      if (k) counts.set(k, (counts.get(k) ?? 0) + 1);
    }
    out.denials = [...counts.entries()]
      .map(([kind, count]) => ({ kind, count }))
      .sort((a, b) => b.count - a.count)
      .slice(0, 8);
  } catch { /* 读不到就不产这类信号 */ }

  try {
    const rows = db.prepare(
      `SELECT json_extract(j.value, '$.criterion') AS criterion, COUNT(*) AS c
         FROM wa_tasks t, json_each(json_extract(t.context_json, '$.acceptance_check.failed')) j
        WHERE t.updated_at >= ? AND json_extract(j.value, '$.waived') IS NOT 1
          AND json_extract(j.value, '$.criterion') IS NOT NULL
        GROUP BY criterion ORDER BY c DESC LIMIT 8`,
    ).all(since) as Array<{ criterion?: unknown; c?: number }>;
    out.acceptanceFailures = rows
      .map((r) => ({ criterion: String(r.criterion ?? '').trim(), count: Number(r.c ?? 0) || 0 }))
      .filter((r) => r.criterion && r.count > 0);
  } catch { /* 同上 */ }

  try {
    out.qualityLow = Number((db.prepare(
      'SELECT COUNT(*) AS c FROM wa_tasks WHERE updated_at >= ? AND quality_score IS NOT NULL AND quality_score < 60',
    ).get(since) as { c: number }).c) || 0;
  } catch { out.qualityLow = 0; }

  try {
    out.pendingTargets = (db.prepare(
      "SELECT target FROM wa_self_evolve_proposals WHERE status = 'pending' ORDER BY created_at DESC LIMIT 30",
    ).all() as Array<{ target?: unknown }>).map((r) => String(r.target ?? '')).filter(Boolean);
  } catch { /* 读不到就不带既有 pending（落库口仍会去重） */ }

  return out;
}

interface RawCandidate {
  kind?: unknown;
  target?: unknown;
  text?: unknown;
  note?: unknown;
  verify_cmds?: unknown;
}

/** 模型回答 → 结构化候选。只做形状校验；合法性（红线/去重）在落库口。 */
export function parseCandidateAnswer(text: string): { candidates: CandidateProposal[]; reason?: string } {
  const m = String(text ?? '').match(/\{[\s\S]*\}/);
  if (!m) return { candidates: [], reason: 'no_json' };
  let parsed: { proposals?: unknown };
  try { parsed = JSON.parse(m[0]) as { proposals?: unknown }; } catch { return { candidates: [], reason: 'bad_json' }; }
  const raw = Array.isArray(parsed.proposals) ? parsed.proposals : [];
  const candidates: CandidateProposal[] = [];
  for (const r of raw.slice(0, SELF_EVOLVE_PROPOSE_LIMIT) as RawCandidate[]) {
    const kind = String(r.kind ?? '') as SelfEvolveKind;
    const target = String(r.target ?? '').trim();
    const textBody = String(r.text ?? '').trim();
    if (!SELF_EVOLVE_KINDS.includes(kind) || !target || !textBody) continue;
    const cmds = Array.isArray(r.verify_cmds) && r.verify_cmds.length > 0 ? r.verify_cmds : DEFAULT_SELF_EVOLVE_VERIFY_CMDS;
    candidates.push({
      kind,
      target,
      text: textBody,
      note: String(r.note ?? '').trim() || '模型产出的候选改进方案——待人工批准后才生效。',
      verifyCmds: cmds,
    });
  }
  return candidates.length > 0 ? { candidates } : { candidates: [], reason: 'no_valid_candidate' };
}

export interface ProposeJobResult {
  ok: boolean;
  reason?: string;
  model?: string;
  signals: SelfEvolveSignals;
  created: string[];
  rejected: Array<{ target: string; reason: string }>;
  skipped: string[];
}

/**
 * 跑一轮「模型候选提案」。无模型 / 模型无 JSON / 无合法候选 ⇒ 如实返回原因，不产假候选。
 */
export async function runSelfEvolvePropose(
  args: {
    db: Database.Database;
    client: Pick<AnsClient, 'getOptimalModel'>;
    now?: number;
    /** 受控回归注入：直接返回模型回答文本，不真调网络。 */
    generate?: (req: { url: string; apiKey: string; modelName: string; prompt: string }) => Promise<string>;
  },
): Promise<ProposeJobResult> {
  const signals = collectSelfEvolveSignals(args.db, { now: args.now });
  const base: ProposeJobResult = { ok: false, signals, created: [], rejected: [], skipped: [] };

  let model: { url?: string; api_key?: string; model_name?: string } | null = null;
  try {
    model = await args.client.getOptimalModel(auxModelRequest());
  } catch { model = null; }
  if (!model?.url || !model?.api_key || !model?.model_name) {
    return { ...base, reason: 'no_model' };
  }

  const prompt = [
    '你是工蚁（桌面智能体）的自省候选提案生成器。只根据下面这份**已发生的事实**提出最多 3 条候选改进。',
    '输出严格 JSON：{"proposals":[{"kind":"rule|threshold|skill","target":"self_rules.xxx 或 self_threshold.xxx 或 self_skills.xxx","text":"一句可执行的规则/阈值/技能正文","note":"为什么提这条","verify_cmds":["scripts/rr_zx_20261128_2.ts"]}]}',
    '硬约束：target 只允许 self_rules./self_threshold./self_skills. 前缀；绝不出现源码路径（apps/ packages/ scripts/ .github/）；没有把握就输出 {"proposals":[]}；不要输出 JSON 以外的任何文字。',
    `事实（近 ${signals.windowDays} 天）：`,
    JSON.stringify({
      denialKinds: signals.denials,
      acceptanceFailures: signals.acceptanceFailures,
      qualityLow: signals.qualityLow,
      existingPendingTargets: signals.pendingTargets,
    }),
  ].join('\n');

  let answer = '';
  try {
    if (args.generate) {
      answer = await args.generate({ url: model.url, apiKey: model.api_key, modelName: model.model_name, prompt });
    } else {
      const { generateText } = await import('ai');
      const { createSafeProvider } = await import('./ai-provider.js');
      const provider = createSafeProvider({ baseURL: model.url, apiKey: model.api_key });
      const result = await generateText({
        model: provider(model.model_name),
        messages: [{ role: 'user', content: prompt }],
        maxTokens: 1500,
        temperature: 0.2,
      });
      answer = result.text || '';
    }
  } catch (err) {
    return { ...base, model: model.model_name, reason: `model_failed: ${(err as Error).message}` };
  }

  const parsed = parseCandidateAnswer(answer);
  if (parsed.candidates.length === 0) {
    return { ...base, model: model.model_name, reason: parsed.reason ?? 'no_candidate' };
  }
  const rec = recordCandidateProposals(args.db, parsed.candidates, { source: 'model_proposal' });
  return { ok: true, model: model.model_name, signals, created: rec.created, rejected: rec.rejected, skipped: rec.skipped };
}
