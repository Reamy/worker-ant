/**
 * zx_20261128_3 P1-c（RSI-6）：建议 → 立项的转换件。
 *
 * 卡片**不新增表**：从三个既有真源现算（与 `knowledge-inbox.ts` 同一条"不造会漂的镜像表"纪律）：
 *   · 架构简化审查的最新报告（`simplification-audit.ts`）
 *   · 自产提案台账的 pending（`self-evolve.ts`）
 *   · 项目主要矛盾快照（`bottleneck-analyzer.ts`，需 projectId）
 *
 * 立项沿用 `verification-issues.ts` 的**根任务**模式：
 *   `parent_task_id = NULL`（不占子任务槽）、`depends_on = 前置任务`、`status='pending'`、**不入队**；
 *   起跑时点由 `getReadyTasks` 的 `hasUnmetDependencies` 与 `task-dep-gate` 保证。
 *
 * 幂等：`wa_tasks.source_ref` 存卡片稳定 id（finding 用内容哈希，不用报告 id+下标），
 *   应用层先查 + 部分唯一索引 + `INSERT OR IGNORE` 三保险。
 */
import type Database from 'better-sqlite3';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { listProposals } from './self-evolve.js';
import { readLatestSimplificationReport } from './simplification-audit.js';
import { getBottleneckSummary } from './bottleneck-analyzer.js';
// S8（方案 §4.5）：改进账五字段与采纳四件的唯一真源（本文件只引用，不另抄一份字段清单）。
import { formatAccountBlock, ADOPTION_REQUIREMENT_TEXT, type ImprovementAccount } from './improvement-ledger.js';
// zx_20261217_2 S4：低分提案的 `rubric_gap`（维度/得分/阈值/证据指针）——形状与文案走同一份真源。
import { formatRubricGapLine, parseRubricGap, type RubricGap } from './quality-rubric-chain.js';

export type ImprovementCardKind = 'simplification_finding' | 'evolve_proposal' | 'principal_contradiction';

export interface ImprovementCard {
  /** 稳定去重键，写入 `wa_tasks.source_ref`；不得随报表/扫描轮次变化 */
  id: string;
  kind: ImprovementCardKind;
  title: string;
  detail: string;
  severity: 'high' | 'medium' | 'low';
  /** 转任务的目标项目（全局来源时由调用方给出；缺省空串 ⇒ 不可立项） */
  projectId: string;
  location?: string;
  suggestion?: string;
  /**
   * S8（方案 §4.5）：改进账（预期收益 / 影响面 / 影子验证 / 前后指标 / 回滚点 + 证据 + 观察窗）。
   * 来源能带就带（如简化审查的预期收益），带不了的留空——**不猜**，由立项时人在任务里补。
   */
  account?: ImprovementAccount;
  /**
   * S8（方案 §3.1 C6）：提案带来的**反例原文**（「出现什么就说明这条改进是错的」）。
   * 只在台账里**真有**反例时才带——缺省不带、界面也就不显示（**不假装有反例**，更不显示一个「无」）。
   */
  counterEvidence?: string;
  /** S8：反例信号种类（`assert` / `err` / `log` / `grep`），随 `counterEvidence` 一起带。 */
  counterKind?: string;
  /**
   * zx_20261217_2 S4：低分提案的**标准卡缺口**（维度 / 得分 / 阈值 / 来源 / 证据指针）。
   * 只在来源提案真带 `rubric_gap` 时才带；**有缺口的卡必须有 `counterEvidence` 才可立项**（无反例不立项）。
   */
  rubricGap?: RubricGap;
  /** 已有同 source_ref 的立项任务（可重复点也不新建） */
  existingTaskId?: string | null;
}

export interface ImprovementCardsResult {
  cards: ImprovementCard[];
  /** 读不到 ≠ 没有：每个来源独立报错 */
  errors: Array<{ source: string; message: string }>;
}

function shortHash(text: string): string {
  return createHash('sha1').update(String(text)).digest('hex').slice(0, 16);
}

function norm(text: unknown): string {
  return String(text ?? '').trim().replace(/\s+/g, ' ');
}

/** 只读派生建议卡（不写库）。 */
export function buildImprovementCards(
  db: Database.Database,
  opts: { projectId?: string; limit?: number } = {},
): ImprovementCardsResult {
  const projectId = String(opts.projectId ?? '').trim();
  const limit = Math.max(1, Math.min(100, Math.floor(Number(opts.limit) || 40)));
  const cards: ImprovementCard[] = [];
  const errors: ImprovementCardsResult['errors'] = [];
  // zx_20261130_5 S6「项目相关」：项目详情的改进建议必须与本项目有关。
  //   简化审查是**全局快照**（wa_jobs/wa_projects 等 findings 与项目无关）；自省提案也是全局系统规则。
  //   旧实现给它们贴上 projectId 就塞进项目页 ⇒ 用户看到“改进建议和项目无关”。
  let projName = '';
  let projDir = '';
  if (projectId) {
    try {
      const p = db.prepare('SELECT name, working_dir FROM wa_projects WHERE id = ?').get(projectId) as { name?: string; working_dir?: string } | undefined;
      projName = String(p?.name ?? '').trim();
      projDir = String(p?.working_dir ?? '').trim();
    } catch { /* 读不到项目行 ⇒ 只按 projectId 过滤（不把全局卡当项目卡） */ }
  }
  const belongsToProject = (location: string): boolean => {
    if (!projectId) return true;
    const loc = location.toLowerCase();
    const dirBase = projDir ? path.basename(projDir).toLowerCase() : '';
    return (!!projName && loc.includes(projName.toLowerCase()))
      || (!!projDir && loc.includes(projDir.toLowerCase()))
      || (!!dirBase && loc.includes(dirBase));
  };

  // ① 架构简化审查（全局快照；location 稳定、description 带计数会变，故用 type+location 做 id）
  try {
    const report = readLatestSimplificationReport(db);
    if (report) {
      for (const f of report.findings) {
        const type = norm((f as { type?: unknown }).type);
        const location = norm((f as { location?: unknown }).location);
        if (!type || !location) continue;
        // 项目作用域只收 location 落到本项目（名称/工作目录）的发现；全局 wa_jobs 等不进项目页。
        if (!belongsToProject(location)) continue;
        const severityRaw = norm((f as { severity?: unknown }).severity);
        const severity = severityRaw === 'high' || severityRaw === 'medium' ? severityRaw : 'low';
        cards.push({
          id: `simplify:${shortHash(`${type}\n${location}`)}`,
          kind: 'simplification_finding',
          title: `简化审查：${type} @ ${location}`,
          detail: norm((f as { description?: unknown }).description) || '架构简化审查发现一项待处理问题。',
          severity,
          projectId,
          location,
          suggestion: norm((f as { suggestion?: unknown }).suggestion),
        });
      }
    }
  } catch (err) {
    errors.push({ source: 'simplification', message: (err as Error).message });
  }

  // ② 自产提案台账（pending；行 id 天然稳定）
  try {
    for (const p of listProposals(db, 200)) {
      if (p.status !== 'pending') continue;
      // 自省提案是**全局系统规则/阈值**，没有项目归属字段；项目页不展示（避免“和项目无关”）。
      if (projectId) continue;
      let payload: Record<string, unknown> = {};
      try { payload = JSON.parse(p.payload_json || '{}') as Record<string, unknown>; } catch { payload = {}; }
      const text = norm(payload.text ?? payload.name ?? '');
      // S8：反例同口径——台账有才带（空串不冒充「已写反例」）。
      const counterEvidence = norm(p.counter_evidence);
      const counterKind = norm(p.counter_kind);
      // zx_20261217_2 S4：提案 payload 带 `rubric_gap` ⇒ 卡上原样带出（形状不全的不当缺口，不假装有）。
      const rubricGap = parseRubricGap(payload.rubric_gap);
      const gapLine = formatRubricGapLine(rubricGap);
      cards.push({
        id: `proposal:${p.id}`,
        kind: 'evolve_proposal',
        title: `自产提案：${p.kind} · ${p.target}`,
        detail: [norm(p.note) || text || `待人工批准的 ${p.kind} 提案。`, gapLine].filter(Boolean).join('；'),
        severity: 'medium',
        projectId,
        suggestion: text,
        ...(counterEvidence ? { counterEvidence, ...(counterKind ? { counterKind } : {}) } : {}),
        ...(rubricGap ? { rubricGap } : {}),
      });
    }
  } catch (err) {
    errors.push({ source: 'proposals', message: (err as Error).message });
  }

  // ③ 项目主要矛盾（需 projectId；快照语义，每 30 分钟覆盖）
  if (projectId) {
    try {
      const { principalContradictions, summary } = getBottleneckSummary(db, projectId);
      for (const b of principalContradictions) {
        cards.push({
          id: `bottleneck:${projectId}:${b.taskId}`,
          kind: 'principal_contradiction',
          title: `主要矛盾：阻塞 ${b.blockingCount} 个下游任务`,
          detail: summary || `任务 ${b.taskId.slice(0, 8)} 是当前瓶颈。`,
          severity: b.blockingCount >= 3 ? 'high' : 'medium',
          projectId,
        });
      }
    } catch (err) {
      errors.push({ source: 'bottleneck', message: (err as Error).message });
    }
  }

  // 已有立项任务（同 project + source_ref）——只读回填，界面可显示「已立项」
  if (projectId) {
    try {
      const stmt = db.prepare(
        "SELECT id FROM wa_tasks WHERE project_id = ? AND source = 'improvement_card' AND source_ref = ? ORDER BY created_at ASC LIMIT 1",
      );
      for (const c of cards) {
        const row = stmt.get(projectId, c.id) as { id?: string } | undefined;
        c.existingTaskId = row?.id ?? null;
      }
    } catch { /* 旧库尚未迁移 source_ref：如实不标「已立项」，不影响读卡 */ }
  }

  cards.sort((a, b) => {
    const rank = { high: 3, medium: 2, low: 1 } as const;
    return rank[b.severity] - rank[a.severity] || a.title.localeCompare(b.title, 'zh');
  });
  return { cards: cards.slice(0, limit), errors };
}

export interface CreateImprovementTaskOptions {
  db: Database.Database;
  projectId: string;
  cardId: string;
  /** 前置任务（通常是当前诊断/方案任务）；缺省则不挂前置 */
  dependsOnTaskId?: string;
  extraDependsOn?: string[];
}

export type CreateImprovementTaskResult =
  | { ok: true; id: string; title: string; dependsOn: string; created: boolean; merged: boolean }
  | { ok: false; reason: string };

/**
 * 把一张建议卡转成**根任务**（不并发、不占子任务槽）。
 * 服务端重新计算卡片，客户端只传 `cardId`——防止伪造任意标题/描述。
 */
export function createImprovementTaskFromCard(opts: CreateImprovementTaskOptions): CreateImprovementTaskResult {
  const projectId = String(opts.projectId ?? '').trim();
  const cardId = String(opts.cardId ?? '').trim();
  if (!projectId || !cardId) return { ok: false, reason: 'bad_input' };
  const { cards } = buildImprovementCards(opts.db, { projectId, limit: 100 });
  let card = cards.find((c) => c.id === cardId);
  // zx_20261217_2 S4：自省提案是**全局**卡（带 `projectId` 读卡时被过滤掉）——低分提案带 `rubric_gap`
  //   要能立项，故项目作用域查不到时回落全局卡（仍是**服务端重算**的卡，不接收客户端伪造内容）。
  if (!card) {
    const global = buildImprovementCards(opts.db, { limit: 200 });
    card = global.cards.find((c) => c.id === cardId);
  }
  if (!card) return { ok: false, reason: 'card_not_found' };
  // zx_20261217_2 S4：带 `rubric_gap` 的低分提案**必须带反例原文**（`counterEvidence`）才可立项——
  //   没有「出现什么就说明这条改进是错的」就等于不可验证。反例判据本身仍是 S8 那一道（本处只问有没有）。
  if (card.rubricGap && !String(card.counterEvidence ?? '').trim()) {
    return { ok: false, reason: 'missing_counter_evidence' };
  }

  const dependsOn = [opts.dependsOnTaskId, ...(opts.extraDependsOn ?? [])]
    .filter((v): v is string => typeof v === 'string' && v.trim().length > 0)
    .filter((v, i, arr) => arr.indexOf(v) === i)
    .join(',');

  try {
    const existing = opts.db.prepare(
      "SELECT id, title, depends_on FROM wa_tasks WHERE project_id = ? AND source = 'improvement_card' AND source_ref = ? ORDER BY created_at ASC LIMIT 1",
    ).get(projectId, card.id) as { id: string; title: string; depends_on?: string } | undefined;
    if (existing) return { ok: true, id: existing.id, title: existing.title, dependsOn: existing.depends_on ?? dependsOn, created: false, merged: true };
  } catch { /* 旧库缺 source_ref：继续尝试插入，由迁移兜底 */ }

  const id = randomUUID();
  const title = `改进：${card.title}`.slice(0, 120);
  const description = [
    card.detail,
    card.location ? `位置：${card.location}` : '',
    card.suggestion ? `建议：${card.suggestion}` : '',
    // zx_20261217_2 S4：低分缺口随任务描述落盘（维度 / 得分 / 阈值 / 证据指针）——补齐时知道补哪一维。
    formatRubricGapLine(card.rubricGap),
    '完成后给出可复核证据（文件:行 / 命令与输出），并说明该改进是否已消除。',
    // S8（方案 §4.5）：改进账五字段随任务描述落盘——立项时就写清"预期/影响面/影子验证/前后指标/回滚点"。
    //   未填的字段渲染成「（待补）」，`parseAccountBlock` 会把它读回成空（占位符不得冒充已填）。
    formatAccountBlock(card.account ?? {}),
  ].filter(Boolean).join('\n');
  const acceptance = [
    '给出可复核证据（文件:行 / 命令与输出）；说明改进已落地且未引入回归。',
    // S8：采纳四件（前后指标 / 回滚点 / 证据 / 观察窗 ≥7 天）——缺一不得标「已采纳」。
    ADOPTION_REQUIREMENT_TEXT,
  ].join('\n');
  const contextJson = JSON.stringify({
    depth: 1,
    improvement_card: true,
    improvement_card_of: card.id,
    improvement_card_kind: card.kind,
    // zx_20261217_2 S4：缺口随立项落账（采纳时可据此要求按维度前后值——见 judgeAdoption）。
    ...(card.rubricGap ? { rubric_gap: card.rubricGap, rubric_version: card.rubricGap.version } : {}),
  });
  try {
    const r = opts.db.prepare(
      "INSERT OR IGNORE INTO wa_tasks (id, project_id, title, description, status, priority, parent_task_id, depends_on, source, source_ref, acceptance_criteria, context_json, position_id) " +
      "VALUES (?, ?, ?, ?, 'pending', 2, NULL, ?, 'improvement_card', ?, ?, ?, '')",
    ).run(id, projectId, title, description, dependsOn, card.id, acceptance, contextJson);
    if (Number(r.changes) === 0) {
      const again = opts.db.prepare(
        "SELECT id, title, depends_on FROM wa_tasks WHERE project_id = ? AND source = 'improvement_card' AND source_ref = ? LIMIT 1",
      ).get(projectId, card.id) as { id: string; title: string; depends_on?: string } | undefined;
      if (again) return { ok: true, id: again.id, title: again.title, dependsOn: again.depends_on ?? dependsOn, created: false, merged: true };
      return { ok: false, reason: 'insert_ignored_without_row' };
    }
    return { ok: true, id, title, dependsOn, created: true, merged: false };
  } catch (err) {
    return { ok: false, reason: `write_failed: ${(err as Error).message}` };
  }
}
