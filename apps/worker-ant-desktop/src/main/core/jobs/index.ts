/**
 * @layer application — 应用层 — 编排领域对象完成用例
 */
/**
 * A3: 作业处理器统一注册模块。
 * 从index.ts中提取，依赖通过参数注入。
 */
import type Database from 'better-sqlite3';
import type { AnsClient } from '@worker-ant/ans-client';
import type { TaskScheduler } from '../task-scheduler.js';
import type { MemoryManager } from '../memory-manager.js';
import { createLogger } from '../logger.js';
// zx_20261210_1 S2：S6 写侧接线（自评-用户评双栏对账 / 反馈触发退役扫描）。
import { reconcileQualityPairFeedback, runFeedbackTriggeredRetireScan } from '../self-evolve-eval.js';
import { markTemplateInvalid, loadTemplatePool, autoCreateTemplatesFromSuccesses, describeAutoTemplateGates } from '../task-templates.js';
import { boolSetting, readBoolSetting, readBoolSettingDefaultOff } from '../settings-bool.js';
import { auxModelRequest } from '../model-request.js';
// zx_20261113_2 M8：本机 Ollama 端点不需要 Key——不再把"Key 为空"当"不可用"。
import { embeddingEndpointNeedsKey } from '../embedding-endpoint.js';
// zx_20260930 M5: 复盘的问法按**终态**分叉——判据取自 `task-terminal.ts` 一处（三处调度守卫同一个值）。
import { reviewFocus, isReviewableStatus } from '../task-terminal.js';
// zx_20260930 M8: 记忆读取谓词取**一处真源**（本文件两处曾各手抄一份 `!= 'archived'`）。
import { MEM_LIVE_SQL } from '../memory-lifecycle.js';
// zx_20261204_1 S2「闸」: 巩固空转判据与候选谓词（一处真源；本作业据此决定要不要跑 LLM 密集 Phase）。
import { APPLICABILITY_CANDIDATE_WHERE, countConsolidationWork, hasLlmWork } from '../memory-consolidation-gate.js';
// zx_20261204_1 S4「账」: 向量作业的 token 真记账（与 `_embedText` 同一上报口）。
import { embeddingTokensFromResponse, reportEmbeddingUsage } from '../embedding-usage.js';
// zx_20261204_1 S5「账」: 辅助 LLM 调用统一记入 ANS。
import { reportAuxLlmResult, auxPricingFromOptimal, buildAuxUsageRecord } from '../aux-llm-usage.js';
import { createLlmCallBudget, tryConsumeLlmCall, recordLlmBudgetUsage, budgetSummary, readMemoryConsolidationMaxCalls, DEFAULT_BACKGROUND_REVIEW_MAX_CALLS, BACKGROUND_REVIEW_EXTRACT_MAX_TOKENS, type LlmCallBudget } from '../memory-llm-budget.js';
// zx_20261205_2 A3：后台复盘用量并入 usage_breakdown（估算，标 estimated）。
import { buildUsageBreakdown, rollupAllInCost } from '../usage-accounting.js';
// zx_20261014_4 批四: 项目域知识册（**零 LLM** 派生）——与 panorama 并跑，注入侧由它取代 panorama（见 memory-context §K）。
import { deriveProjectKnowledge, upsertProjectKnowledge } from '../project-knowledge.js';
import { distillKnowledgeCards } from '../knowledge-cards.js';
// zx_20261030_1 M6「荐」: 派生改由**水位驱动**的增量吸收（只处理有未吸收事件的项目），
//   重跑成本从 O(全史) 降到 O(增量)；水位只在前移处推进（`knowledge-watermark.ts` 一处真源）。
import { ABSORB_MAX_PROJECTS_PER_RUN, absorbProjectIncrement, projectsWithUnabsorbedEvents } from '../knowledge-watermark.js';
// zx_20261113_4 B1「成」（道德经·自知者明）：项目画像**首次自动成型**——只建不改，有界补跑。
import {
  PROFILE_BOOTSTRAP_MAX_PER_RUN,
  ensureProjectProfileBootstrapped,
  projectsMissingProfile,
} from '../project-profile.js';
// zx_20261029_1「知」：项目须知生成作业（LLM 只在 `project-brief-job.ts` 一处）。
import { BRIEF_GENERATE_TIMEOUT_MS, runProjectBriefInit } from '../project-brief-job.js';
// zx_20261122_1 M3「自·产」：拒绝留痕 → 自省规则提案（只产 pending）；新建后发瞬态线。
import { generateAcceptanceFailureProposals, generateDenialRuleProposals, generateQualityLowProposals, generateSkillProposals, generatePauseReasonProposals, generatePrincipalContradictionProposals, generateSimplificationFindingProposals, produceAskUserRefusalProposals, produceFeedbackRejectionProposals, produceRepeatedRegistrationProposals, detectZeroFeedback } from '../self-evolve-scan.js';
// zx_20261209_1 S5「反馈回流管道」：反馈摄取作业（只读既有 IM 回执与桌面验收操作事件 → 反省记忆）。
import { feedbackMemoryApiOf, ingestFeedback } from '../feedback-ingest.js';
import { emitKnowledgeChanged, emitModelAdvisorChanged } from '../refresh-events.js';
// zx_20261204_4 S5：把「复盘判坏」接到自动停效（可解除；回滚仍只由人点）。
import { runAutoQuarantine } from '../self-evolve-quarantine.js';
// zx_20261222_2 S2「闭环最后一公里」：pending 预验证（跑既有 rr、不改状态）+ applied 到期复盘（负向只发候选）。
import { buildPendingHealth } from '../self-evolve-pending-health.js';
import { runPreverifyRound } from '../self-evolve-preverify.js';
import { runImpactReviewRound } from '../self-evolve-impact-review.js';
import { runVerifyCmds } from '../self-evolve-verify-runner.js';
import { findRepoRoot } from '../ans-supervisor.js';
// zx_20261124_1「准·常」：模型配置建议（每日；只产 pending，人工接受才落地）。
import { runModelAdvisorScan } from '../model-advisor.js';
// zx_20261128_2 B3b（RSI-2 真接通）：模型候选改进方案作业（开关缺省关）。
import { runSelfEvolvePropose } from '../self-evolve-propose-job.js';
// zx_20261113_1 B2「积」: 复盘落库后精炼岗位 pending 候选（只动 pending，人工结论不改写）。
import { refinePositionLessonFromRetrospective } from '../positions.js';
import { pruneEndReceipts } from '../end-receipts.js';
import { pruneBackgroundJobs } from '../background-jobs.js';
import { pruneReasoningProbes, pruneBackgroundJobLogs, pruneOrphanWorldSnapshots } from '../runtime-artifacts.js';
import { TERMINAL_STATUSES } from '../status-terms.js';
import { reapEndActions, hasDueEndActions, type EndActionKind } from '../end-dispatch.js';
import { learnPreferenceCandidates, PREFERENCE_AUTO_LEARN_SETTING_KEY } from '../preference-learn.js';
import { resolveOwnerUserId } from '../user-identity.js';

interface JobDeps {
  db: Database.Database;
  ansClient: AnsClient;
  scheduler: TaskScheduler;
  memory: MemoryManager;
  /**
   * zx_20261220_5 S3：数据目录（每日作业清理 `reasoning-probe` / `background_jobs` 日志用）。
   * 未装配（旧夹具/最小引导）⇒ 跳过文件清理，不假装跑过；DB 清理（快照孤儿等）照跑。
   */
  dataDir?: string;
  /**
   * zx_20261201_3 C3：感知原始件保留期清理（生产＝`sensePort.cleanup`，只清 `data/sense/`）。
   * 未装配（旧夹具/未开门）⇒ 不注册该 job，不假装跑过。
   */
  senseCleanup?: () => { removed: number; kept: number };
  /**
   * zx_20261201_3 C5：端动作超时后回落桌面（生产＝用同一个 asyncTasks 端口建一条桌面任务）。
   * 返回落成的任务 id；未装配 ⇒ 只记 `end_no_response`，不假装已回落。
   */
  endActionFallback?: (a: { actionId: string; terminalId: string; kind: EndActionKind; payload: Record<string, unknown>; reason: string }) => Promise<string | null> | string | null;
}

/**
 * zx_20261218_1 S1，zx_20261218_2 B1（M-17）订正：**无 taskId 长跑后台作业**超声明预算的
 * 告警上界（`register` 第三参 `orphanGraceMs`）。
 *
 * 调度器把「本进程仍在 await 的 handler」判为活体、**任何年龄都不按龄释放/重排**（重排不能终止
 * 已启 Promise，只会并发复制第二份）；这里声明的上界现在**仅作告警判据**：活体运行时长 ≥
 * max(全局宽限, 声明值) 时 `reconcileInflight` 告警一次（同 runToken），不重排、不改行状态。
 * 非活体（无 awaiting token 的陈旧条目，如进程恢复遗留）仍按既有 `orphanMsOf` 宽限有界重排到顶。
 * - `consolidate-memories`：原按实测 13–16 分钟取 ~2× = 30 分钟；M-17 复核历史 40 条中 21 条
 *   >30 分钟（最长 846 分钟）⇒ 30 分钟不再作为释放上界，只作超预算告警门槛。
 * - `embed-memory`：每轮最多 20 条 × 单条 `AbortSignal.timeout(30_000)` + 60s 余量 = 11 分钟
 *   （由 handler 自身循环上界派生，不拍脑袋）。
 */
export const CONSOLIDATE_MEMORIES_ORPHAN_GRACE_MS = 30 * 60_000;
export const EMBED_MEMORY_ORPHAN_GRACE_MS = 20 * 30_000 + 60_000;

/** 注册所有后台作业处理器 */
export function registerAllJobs(deps: JobDeps): void {
  const { db, ansClient, scheduler, memory } = deps;
  const logger = createLogger('jobs');

  // ===== embed-memory: 异步生成未嵌入记忆的向量 =====
  let _embedRunning = false;
  scheduler.register('embed-memory', async () => {
    if (_embedRunning) return;
    _embedRunning = true;
    try {
      const unembedded = memory.getUnembedded(20);
      if (unembedded.length === 0) return;
      const embModel = await ansClient.getOptimalModel({ capabilities: ['embedding'] });
      // zx_20261113_2 M8：本机回环端点（Ollama）不需要 Key；远端缺 Key 仍如实跳过。
      if (!embModel?.url || (embeddingEndpointNeedsKey(embModel.url) && !embModel?.api_key)) {
        logger.warn('embed-memory: 无可用 embedding 模型，或远端端点缺失 api_key，跳过本轮');
        return;
      }

      let failed = 0;
      for (const mem of unembedded) {
        try {
          const baseUrl = embModel.url.replace(/\/$/, '');
          // Ollama 原生 /api/embed 或已含 /embeddings 的端点直接用；OpenAI 兼容端点(url含/v1)追加 /embeddings
          const embUrl = baseUrl.includes('/api/embed') || baseUrl.includes('/embeddings')
            ? baseUrl : `${baseUrl}/embeddings`;
          const resp = await fetch(embUrl, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              ...(embModel.api_key ? { Authorization: `Bearer ${embModel.api_key}` } : {}),
            },
            body: JSON.stringify({ model: embModel.model_name ?? 'text-embedding-3-small', input: mem.content.slice(0, 8000) }),
            signal: AbortSignal.timeout(30_000),
          });
          if (!resp.ok) {
            failed++;
            logger.warn({ memId: mem.id.slice(0, 8), status: resp.status }, 'embed-memory: 单条向量请求失败');
            continue;
          }
          const json = await resp.json() as {
            data?: Array<{ embedding: number[] }>;
            embeddings?: number[][];
            usage?: { prompt_tokens?: number; total_tokens?: number; input_tokens?: number };
            prompt_eval_count?: number;
          };
          const embedding = json.data?.[0]?.embedding || json.embeddings?.[0];
          if (embedding && embedding.length > 0) {
            memory.updateEmbedding(mem.id, embedding);
            // zx_20261204_1 S4: 本作业此前**完全不上报**——向量花掉的 token 在账上一条都没有。
            const modelRef = String(embModel.model_id || embModel.model_name || '').trim();
            reportEmbeddingUsage(ansClient, modelRef, embeddingTokensFromResponse(json));
          }
        } catch (err) {
          failed++;
          logger.warn({ memId: mem.id.slice(0, 8), errMsg: (err as Error).message }, 'embed-memory: 单条向量生成异常');
        }
      }
      if (failed > 0) logger.warn({ failed, total: unembedded.length }, 'embed-memory: 本轮部分向量生成失败');
    } catch (err) {
      logger.error({ errMsg: (err as Error).message }, 'embed-memory: 作业执行失败');
    }
    finally { _embedRunning = false; }
  }, { orphanGraceMs: EMBED_MEMORY_ORPHAN_GRACE_MS });

  // 启动后延迟处理积压 + 30分钟定期执行
  setTimeout(() => { scheduler.enqueue('embed-memory', {}).catch(() => {}); }, 3000);
  setInterval(() => { scheduler.enqueue('embed-memory', {}).catch(() => {}); }, 1_800_000);

  // ===== background-review: 任务完成后异步提取关键记忆 =====
  // zx_20260906 批2: 同任务 single-flight——ai-task 与 resume 完成路径可能各调度一次，并发执行会整批重复（≥4 次 LLM 重读同一对话）
  const bgReviewLocks = new Set<string>();
  scheduler.register('background-review', async (payload) => {
    const taskId = payload.taskId as string;
    const projectId = payload.projectId as string;
    if (!taskId || !projectId) return;
    if (bgReviewLocks.has(taskId)) return; // 已有同任务 review 在跑，跳过重复
    bgReviewLocks.add(taskId);
    // zx_20261220_3 S2：单任务后台复盘子调用共享预算（默认 8 次；耗尽即停，不无界串行烧 token）。
    const bgBudget: LlmCallBudget = createLlmCallBudget(DEFAULT_BACKGROUND_REVIEW_MAX_CALLS);

    try {
      // zx_20260906 批2(终核补强): 持久化幂等——已完成过 background-review(background_reviewed_at) 的任务整批不再重提
      // （in-memory single-flight 仅防本进程并发；此标记在应用重启/多轮 resume 后仍去重，避免 ≥4 次 LLM 重复读同一对话）
      // zx_20260930 M5: 本任务终态——决定 ①**要不要复盘**（终态守卫）②**复盘问什么**（成功=配方 / 失败=教训与阻塞条件）。
      //   两者同认 `task-terminal.ts` 一处，不在此另判一次。
      const reviewStatus = (db.prepare('SELECT status FROM wa_tasks WHERE id = ?').get(taskId) as { status?: string } | undefined)?.status ?? null;
      if (!isReviewableStatus(reviewStatus)) return;
      const focus = reviewFocus(reviewStatus);
      // zx_20260906 批2(终核补强) 的持久化幂等——**按终态细分**（zx_20260930 M5）：
      //   原判据是"复盘过就永不复盘"。守卫放宽到含 `failed` 之后，一次"先失败、后由人恢复并完成"的任务
      //   会在**失败那一刻**用掉唯一名额 ⇒ 真正该留下来的**成功配方**永远提不出来，而 resume 路是本仓主形态、不是边角。
      //   故幂等键细到"**同一种终态**只复盘一次"：同结局重复触发仍不重复读同一对话（原保护一字不减），
      //   而"失败→成功"这种结局真的变了的情形各复盘一次——次数由结局**转变**次数封顶，**不**由 resume 轮数封顶。
      //   老行没有 `background_reviewed_status`（旧码只在 completed 盖章）⇒ 如实按 'completed' 认，不白送一次重复复盘。
      try {
        const pre = JSON.parse((db.prepare('SELECT context_json FROM wa_tasks WHERE id = ?').get(taskId) as { context_json?: string } | undefined)?.context_json || '{}') as { background_reviewed_at?: unknown; background_reviewed_status?: unknown };
        const reviewedStatus = typeof pre.background_reviewed_status === 'string' ? pre.background_reviewed_status : 'completed';
        if (pre.background_reviewed_at && reviewedStatus === reviewStatus) return;
      } catch { /* 读取失败不阻断（以锁为准） */ }
      const convs = db.prepare(
        "SELECT role, content FROM wa_task_conversations WHERE task_id = ? ORDER BY rowid ASC LIMIT 50"
      ).all(taskId) as Array<{ role: string; content: string }>;
      if (convs.length === 0) return;

      const convText = convs.map(c => `[${c.role}] ${(c.content || '').slice(0, 300)}`).join('\n');

      // Phase 1.2: 知识图谱三元组提取（接线此前未调用的死代码）
      try { await memory.extractTriplesWithLLM(convText, projectId, taskId, bgBudget); } catch (err) {
        logger.warn({ taskId: taskId.slice(0, 8), errMsg: (err as Error).message }, 'background-review: 三元组提取失败');
      }

      const reviewModel = await ansClient.getOptimalModel(auxModelRequest());
      if (!reviewModel?.url || !reviewModel?.api_key || !reviewModel?.model_name) {
        logger.warn({ taskId: taskId.slice(0, 8) }, 'background-review: 无可用 chat 模型，跳过');
        return;
      }

      const { generateText } = await import('ai');
      const { createSafeProvider } = await import('../ai-provider.js');
      const provider = createSafeProvider({ baseURL: reviewModel.url, apiKey: reviewModel.api_key });
      // zx_20260930 M5: 提取的**问法**按终态分叉——失败任务要的是"教训与阻塞条件"
      //   （失败因 / 卡在什么条件上 / 下次怎么做），而不是泛泛的"关键记忆"。
      //   输出 JSON 形状两路**同形**，下方解析/落库一字未改。
      if (!tryConsumeLlmCall(bgBudget)) {
        logger.warn({ taskId: taskId.slice(0, 8), ...budgetSummary(bgBudget) }, 'background-review: LLM 预算耗尽，跳过关键记忆提取');
        return;
      }
      const extractAsk = focus === 'lessons'
        ? '从以下任务对话中提取最多3条**失败教训**。每条<=200字。要点：① 失败/中止的**直接原因**（现象背后到底是什么）；② 卡在什么**条件**上（缺什么才能继续）；③ 下次遇到同类任务该**怎么做**（一句可行动的指引，不要复述已发生的事）。'
        : '从以下任务对话中提取最多3条关键记忆。每条记忆<=200字。';
      const result = await generateText({
        model: provider(reviewModel.model_name),
        messages: [{
          role: 'user',
          content: `${extractAsk}\n\n对话:\n${convText.slice(0, 3000)}\n\n输出JSON: {"memories": [{"content": "...", "type": "episodic|semantic|procedural", "importance": 0.0-1.0, "valence": "positive|negative|neutral"}]}\n\nvalence 语义：positive=正面经验/成功做法（方案有效、做法成功）、negative=负面教训/失败做法（试过失败、踩坑）、neutral=中性事实。${focus === 'lessons' ? '（本任务未成功，教训取 negative、客观事实取 neutral。）' : ''}`,
        }],
        maxTokens: BACKGROUND_REVIEW_EXTRACT_MAX_TOKENS,
        temperature: 0.1,
      });
      const reviewPricing = auxPricingFromOptimal(reviewModel);
      reportAuxLlmResult(ansClient, reviewModel.model_name, result, projectId, reviewPricing);
      recordLlmBudgetUsage(bgBudget, result.usage, reviewPricing, reviewModel.model_name);
      const text = result.text || '';
      const jsonMatch = text.match(/\{[\s\S]*\}/);
      if (!jsonMatch) {
        logger.warn({ taskId: taskId.slice(0, 8), textPreview: text.slice(0, 200) }, 'background-review: LLM 返回无 JSON，无法解析记忆');
        return;
      }
      const parsed = JSON.parse(jsonMatch[0]) as { memories?: Array<{ content: string; type: string; importance: number; valence?: string }> };
      const newMemIds: string[] = [];
      for (const m of parsed.memories || []) {
        if (m.content) {
          const id = memory.storeText({
            project_id: projectId, task_id: taskId, content: m.content,
            type: m.type || 'episodic', source: 'background_review',
            // zx_20260920_1 M7-b: 提示词向模型要了 `"importance": 0.0-1.0`、类型里也声明了，
            //   但此前**这个值从不传下去** ⇒ 取回来就地丢弃，落库一律取表列默认（典型的"取了不用"）。
            //   `storeText` 侧夹取到 [0,1]；不在此夹到 ≥ 默认值——「这条不重要」是模型的合法判断。
            importance: typeof m.importance === 'number' ? m.importance : undefined,
            valence: ['positive', 'negative', 'neutral'].includes(m.valence || '') ? m.valence : 'neutral',
          });
          newMemIds.push(id);
        }
      }

      // Phase A (2026-08-27 zx_2): 评估新提取记忆的加工深度（加工水平理论+格物致知——深加工记忆更可靠）
      for (const id of newMemIds) {
        try { await memory.assessProcessingDepth(id, projectId, bgBudget); } catch (err) {
          logger.warn({ memId: id.slice(0, 8), errMsg: (err as Error).message }, 'background-review: 加工深度评估失败');
        }
      }

      // Phase A (2026-08-26): 任务复盘（实践论「再认识」——对比计划 vs 实际产出教训）
      try { await memory.generateTaskRetrospective(taskId, projectId, bgBudget); } catch (err) {
        logger.warn({ taskId: taskId.slice(0, 8), errMsg: (err as Error).message }, 'background-review: 任务复盘生成失败');
      }

      // zx_20261113_1 B2「积」: 复盘写完再精炼岗位候选——顺序不能反（反了只能拿到收口摘要）。
      //   失败不阻断后续（岗位候选是旁账；收口时已落摘要候选，最坏退回摘要）。
      try { refinePositionLessonFromRetrospective(db, taskId); } catch (err) {
        logger.warn({ taskId: taskId.slice(0, 8), errMsg: (err as Error).message }, 'background-review: 岗位经验精炼失败');
      }

      // Phase B (2026-08-27): 记忆行动转化（王阳明知行合一——判定注入记忆是否真正被应用）
      try { await memory.assessMemoryApplication(taskId, projectId, bgBudget); } catch (err) {
        logger.warn({ taskId: taskId.slice(0, 8), errMsg: (err as Error).message }, 'background-review: 记忆行动转化判定失败');
      }

      // zx_20260906 批2: background-review 成本可见——估算提取 token + 完成时间戳（估算，不进逐步 ANS 记账防双计）
      try {
        const rctx = JSON.parse((db.prepare('SELECT context_json FROM wa_tasks WHERE id = ?').get(taskId) as { context_json?: string } | undefined)?.context_json || '{}') as Record<string, unknown>;
        rctx.background_reviewed_at = new Date().toISOString();
        // zx_20260930 M5: 幂等键带**终态**（见文件上方守卫）——同一结局只复盘一次，结局变了才再复盘。
        rctx.background_reviewed_status = reviewStatus;
        const bgEst = Math.max(1, Math.round(convText.length / 4));
        // zx_20261220_3 S1：主提取真实 usage/model/cost 入账（缺 usage 才回落字符估算并标 estimated）；不再按主模型价重算全口径。
        const bgRecord = buildAuxUsageRecord(result.usage, { fallbackIn: 0, fallbackOut: bgEst, model: reviewModel.model_name, pricing: auxPricingFromOptimal(reviewModel) });
        rctx.bg_review_usage = {
          ...bgRecord,
          via: 'background-review:cost-optimal',
          note: `三元组+记忆提取+加工深度+复盘(${focus === 'lessons' ? '失败教训' : '成功配方'})+行动转化`,
        };
        // zx_20261205_2 A3：复盘用量并入 usage_breakdown.bg_review；S1 起有真实 usage 用真值。
        const prevBd = rctx.usage_breakdown as Parameters<typeof buildUsageBreakdown>[0] | undefined;
        const bd = buildUsageBreakdown({
          main: prevBd?.main,
          side: prevBd?.side,
          prelude: prevBd?.prelude,
          bg_review: {
            input: bgRecord.tokens_in,
            output: bgRecord.tokens_out,
            ...(bgRecord.estimated ? { estimated: true } : {}),
          },
        });
        rctx.usage_breakdown = bd;
        const ce = rctx.cost_estimate as { cost?: number; inputPricePer1k?: number; outputPricePer1k?: number; cny_rate?: number; all_in_tokens?: number; all_in_cost?: number; cost_breakdown?: unknown; cost_breakdown_estimated?: boolean } | undefined;
        if (ce) {
          const rollup = rollupAllInCost({
            mainCostCny: Number(ce.cost) || 0,
            mainPricing: { inputPricePer1k: ce.inputPricePer1k || 0, outputPricePer1k: ce.outputPricePer1k || 0, cnyRate: ce.cny_rate || 1 },
            breakdown: bd,
            preludeRaw: rctx.prelude_usage,
            bgReviewRaw: rctx.bg_review_usage,
          });
          ce.all_in_tokens = bd.total.input + bd.total.output;
          ce.all_in_cost = rollup.allInCostCny;
          ce.cost_breakdown = rollup;
          ce.cost_breakdown_estimated = rollup.anyEstimated;
        }
        db.prepare('UPDATE wa_tasks SET context_json = ? WHERE id = ?').run(JSON.stringify(rctx), taskId);
      } catch { /* 记账 best-effort */ }
      logger.info({ taskId: taskId.slice(0, 8), ...budgetSummary(bgBudget) }, 'background-review: LLM 预算使用');
    } catch (err) {
      logger.error({ taskId: taskId.slice(0, 8), projectId: projectId.slice(0, 8), errMsg: (err as Error).message }, 'background-review: 关键记忆提取失败');
    } finally {
      bgReviewLocks.delete(taskId);
    }
  });

  // ===== consolidate-memories: 每小时记忆巩固（去重+冲突解决+Ebbinghaus衰减+忘却归档） =====
  scheduler.register('consolidate-memories', async () => {
    try {
      // zx_20261220_3 S2：本轮巩固 LLM 调用硬上限（默认 12；0=纯规则不调 LLM；wa_settings 可配）。
      const llmBudget = createLlmCallBudget(readMemoryConsolidationMaxCalls(db));
      // zx_20260930 M8: 两处读取谓词改引**同一份** `MEM_LIVE_SQL`——手抄 `!= 'archived'` 者必漏 `'deleted'`，
      //   而漏项在这里的后果是「只剩下墓碑的僵尸项目」也被拉进来做一整轮 LLM 巩固。
      const projects = db.prepare(`SELECT DISTINCT project_id FROM wa_memories WHERE ${MEM_LIVE_SQL}`).all() as Array<{ project_id: string }>;
      if (projects.length === 0) return;
      // zx_20260908 A2 (为道日损·知止): 闲置项目(近 N 天无任务/记忆活动)跳过 LLM 密集巩固 Phase——该省的省；
      // 非 LLM 卫生(runConsolidationPipeline Ebbinghaus 遗忘/归档/prune/聚类/自动晋升/升级)保留，不损伤记忆卫生。
      // memory.consolidation_idle_skip 开关(默认 true；'0'=关闭=现行为)。空转留痕：跳过即 WARN 记一次(可观察)。
      let recentProjects = projects;
      try {
        const idleCfg = db.prepare("SELECT value FROM wa_settings WHERE key = 'memory.consolidation_idle_skip'").get() as { value?: string } | undefined;
        if (boolSetting(idleCfg?.value)) {
          const idleDays = 7;
          const cutoffMs = Date.now() - idleDays * 86_400_000;
          const actRows = db.prepare(
            `SELECT p.id AS project_id,
                    (SELECT MAX(t.updated_at) FROM wa_tasks t WHERE t.project_id = p.id) AS last_task,
                    (SELECT MAX(m.updated_at) FROM wa_memories m WHERE m.project_id = p.id AND m.${MEM_LIVE_SQL}) AS last_mem
             FROM wa_projects p WHERE p.id IN (${projects.map(() => '?').join(',')})`
          ).all(...projects.map((p) => p.project_id)) as Array<{ project_id: string; last_task: string | null; last_mem: string | null }>;
          const activeSet = new Set<string>();
          for (const r of actRows) {
            const lu = Math.max(
              r.last_task ? new Date(r.last_task.replace(' ', 'T') + 'Z').getTime() : 0,
              r.last_mem ? new Date(r.last_mem.replace(' ', 'T') + 'Z').getTime() : 0,
            );
            if (lu >= cutoffMs) activeSet.add(r.project_id);
          }
          recentProjects = projects.filter((p) => activeSet.has(p.project_id));
          if (recentProjects.length !== projects.length) {
            logger.info({ idleSkipped: projects.length - recentProjects.length, windowDays: idleDays }, 'consolidate: 闲置项目跳过 LLM 巩固 Phase(为道日损)');
          }
        }
      } catch (err) {
        logger.warn({ errMsg: (err as Error).message }, 'consolidate: 闲置项目判定失败(回退全部执行)');
      }
      let total = { deduped: 0, conflicts: 0, forgotten: 0, challenged: 0, pruned: 0 };
      for (const { project_id } of projects) {
        const r = memory.runConsolidationPipeline(project_id);
        total.deduped += r.deduped;
        total.conflicts += r.conflicts;
        total.forgotten += r.forgotten;
        total.challenged += r.challenged;
        total.pruned += r.pruned;
      }
      // zx_20261204_1 S2「闸」: 先数「有没有活」——五类候选全 0 ⇒ 跳过下面的 LLM 密集 Phase。
      //   非 LLM 卫生（上面那轮管线 / 下面的聚类 / exemplar / 知识册 / 画像）照跑；
      //   间隔重复（时间驱动）、再巩固（候选对驱动）、知识全景（输入指纹驱动）**不并入**：
      //   它们各有自己的判据，失败需下轮重试；闸只挡「可证明无事可做」的五类。
      let llmWork = false;
      try {
        const counts = countConsolidationWork(db, recentProjects.map((p) => p.project_id));
        llmWork = hasLlmWork(counts);
        if (!llmWork) logger.info({ projects: recentProjects.length }, 'consolidate: 本轮无新事件/候选，跳过 LLM 密集 Phase');
      } catch (err) {
        logger.warn({ errMsg: (err as Error).message }, 'consolidate: 空转判据读取失败（回退全部执行）');
        llmWork = true;
      }

      // Phase (2026-08-31): 记忆辩证扬弃——效价冲突对 LLM 正反合升华（黑格尔辩证法·否定之否定）
      let totalSublated = 0;
      if (llmWork) {
        for (const { project_id } of recentProjects) {
          try { totalSublated += await memory.dialecticalSublateMemories(project_id, llmBudget); } catch (err) {
            logger.warn({ projectId: project_id.slice(0, 8), errMsg: (err as Error).message }, 'consolidate: 辩证扬弃失败');
          }
        }
      }
      if (totalSublated > 0) logger.info({ sublated: totalSublated }, '记忆辩证扬弃完成');
      // Phase 2.2: 家族相似性聚类——Jaccard关联相似记忆
      let totalLinked = 0;
      for (const { project_id } of projects) {
        try { totalLinked += memory.clusterSimilarMemories(project_id).linked; } catch (err) {
          logger.warn({ projectId: project_id.slice(0, 8), errMsg: (err as Error).message }, 'consolidate: 家族聚类失败');
        }
      }

      // Phase 3.1: 间隔重复——高价值记忆按递增间隔重放强化（LLM 校验，成本低）
      let totalSpaced = 0;
      for (const { project_id } of recentProjects) {
        try { totalSpaced += await memory.spacedRepetition(project_id, llmBudget); } catch (err) {
          logger.warn({ projectId: project_id.slice(0, 8), errMsg: (err as Error).message }, 'consolidate: 间隔重复失败');
        }
      }
      if (totalSpaced > 0) {
        logger.info({ reinforced: totalSpaced }, '间隔重复强化完成');
      }

      // Phase 3.1: 星星之火——标记跨项目通用智慧
      try {
        // A1b (2026-09-08): 自动晋升补写 exemplar_type='good'——此前只置 is_exemplar 不写 exemplar_type，
        // 消费方 getExemplars(type='good') 过滤永不命中 → 晋升行死路不进 §3 注入(实库 is_exemplar 2 行 type 全空实证)
        const exemplarResult = db.prepare(
          "UPDATE wa_memories SET is_exemplar = 1, exemplar_type = 'good' WHERE use_count >= 5 AND valence = 'positive' AND memory_type IN ('semantic', 'procedural') AND is_exemplar = 0"
        ).run();
        if (exemplarResult.changes > 0) {
          logger.info({ newExemplars: exemplarResult.changes }, '新增通用智慧(exemplar)');
        }
      } catch (err) {
        logger.warn({ errMsg: (err as Error).message }, 'consolidate: 范例标记失败');
      }

      // Phase A: 情景→语义抽象化（统计预筛 success_count≥3 + LLM 精炼蒸馏规则）
      // zx_20261002 M9-②（缘起－夏克特·错误归因）：**必须压在下面的 `use_count>=3` 改型之前**。
      //   两把尺量同一批行，而下面那把会把行**移出本闸的域**：`success_count` 只在「本次真用上且成功」时
      //   +1，而「本次用上」必然已 `recordAccess`（`use_count` +1）⇒ 恒有 `use_count >= success_count`
      //   ⇒ **凡够本闸（success_count>=3）的 episodic，必先够改型闸（use_count>=3）**。旧序先改型后抽象
      //   ⇒ 候选被 100% 搬走、本闸在真库恒空转（真库 episodic=2 且 success_count 全 0；另有 4 处
      //   `memory_type='archived'` 改型把累计计数带出活集）。先抽象再改型，两闸各取所需、互不吃掉。
      let totalAbstracted = 0;
      if (llmWork) {
        for (const { project_id } of recentProjects) {
          try { totalAbstracted += await memory.abstractSemanticKnowledge(project_id, llmBudget); } catch (err) {
            logger.warn({ projectId: project_id.slice(0, 8), errMsg: (err as Error).message }, 'consolidate: 情景→语义抽象失败');
          }
        }
      }
      if (totalAbstracted > 0) {
        logger.info({ abstracted: totalAbstracted }, '情景→语义抽象完成');
      }

      // Phase 2.3: 情景→语义升级（episodic使用>=3次自动升级为semantic）
      // ⚠ 须在 Phase A 抽象**之后**跑：本句会把行改型成 `semantic`，从而移出抽象闸的 `memory_type='episodic'` 域。
      try {
        const upgradeResult = db.prepare(
          "UPDATE wa_memories SET memory_type = 'semantic' WHERE memory_type = 'episodic' AND use_count >= 3"
        ).run();
        if (upgradeResult.changes > 0) {
          logger.info({ upgraded: upgradeResult.changes }, 'episodic→semantic升级');
        }
      } catch (err) {
        logger.warn({ errMsg: (err as Error).message }, 'consolidate: 情景→语义升级失败');
      }

      // Phase A (2026-08-26): 程序性记忆→技能草案提取（success_count≥3 + LLM 编译，半自动待审批）
      let totalSkills = 0;
      if (llmWork) {
        for (const { project_id } of recentProjects) {
          try { totalSkills += await memory.extractProceduralSkills(project_id, llmBudget); } catch (err) {
            logger.warn({ projectId: project_id.slice(0, 8), errMsg: (err as Error).message }, 'consolidate: 程序性记忆→技能提取失败');
          }
        }
      }
      if (totalSkills > 0) {
        logger.info({ extracted: totalSkills }, '程序性记忆→技能草案提取完成');
      }

      // Phase C (2026-08-26): 记忆再巩固（新证据修订旧记忆，相似非冲突对）
      let totalReconsolidated = 0;
      for (const { project_id } of recentProjects) {
        try { totalReconsolidated += await memory.reconsolidateMemories(project_id, llmBudget); } catch (err) {
          logger.warn({ projectId: project_id.slice(0, 8), errMsg: (err as Error).message }, 'consolidate: 记忆再巩固失败');
        }
      }
      if (totalReconsolidated > 0) {
        logger.info({ reconsolidated: totalReconsolidated }, '记忆再巩固完成');
      }

      // zx_20261204_2 S6「损」：panorama 的注入段早已被零 LLM 事实册取代（`memory-context.ts`），
      //   但它仍每小时调 LLM 重写一份**无人读**的散文——写而不读的典型浪费。本轮停止生产：
      //   函数本身保留（直接调用方与旧 rr 仍可用），存量 4 行不删、不改表。
      //
      // Phase A (zx_20261014_4 批四): 项目域知识册（**零 LLM** 派生——四类真源直接成册）。
      //   它才是执行期真正注入的“项目知识”；panorama 只作遗留产物，不再重算。
      //
      // zx_20261030_1 M6「荐」（大野耐一·现地现物 / 艾宾浩斯·遗忘曲线）: 改为**水位驱动的增量吸收**。
      //   病根：旧实现只迭代「最近 7 天活跃」项目且每次全量重算——停两周再回来的项目知识书是旧的，
      //   且没有任何东西告诉用户它旧了。现在按 `wa_event_log.id > 水位` 的**未吸收事件数降序**取前 N 个
      //   （含久未活跃项目），每轮有界，避免长尾拖慢一小时一次的巩固作业。
      //   ⚠ 单项目失败只跳过本单位、水位不推进（下轮重试）；不因一个坏项目中断其余巩固 Phase。
      let totalKnowledge = 0;
      let totalCards = 0;
      let totalCandidates = 0;
      let knowledgeProjects = 0;
      const backlog = projectsWithUnabsorbedEvents(db, ABSORB_MAX_PROJECTS_PER_RUN);
      for (const { projectId: project_id, unabsorbed } of backlog) {
        try {
          // 派生/落册**真函数**由本层注入（水位模块只管"何时、推进到哪"）；
          //   知识卡在吸收之后按本项目口径计数（Pro 闸在 `distillKnowledgeCards` 内，社区档返 0）。
          const r = absorbProjectIncrement(db, project_id, {
            derivation: {
              derive: (d, pid) => deriveProjectKnowledge(d as never, pid),
              upsert: (d, pid, entries) => upsertProjectKnowledge(d as never, pid, entries),
            },
          });
          totalKnowledge += r.sections;
          knowledgeProjects++;
          try {
            totalCards += distillKnowledgeCards(db, project_id).cards;
          } catch (err) {
            logger.warn({ projectId: project_id.slice(0, 8), errMsg: (err as Error).message }, 'consolidate: 知识卡蒸馏失败（知识册已吸收，水位已前移）');
          }
          if (r.candidateError) {
            logger.warn({ projectId: project_id.slice(0, 8), errMsg: r.candidateError }, 'consolidate: 候选领域包建议失败（知识册已吸收）');
          }
          logger.debug({ projectId: project_id.slice(0, 8), unabsorbed, absorbed: r.absorbedEvents, sections: r.sections }, 'consolidate: 项目知识增量吸收');
        } catch (err) {
          logger.warn({ projectId: project_id.slice(0, 8), unabsorbed, errMsg: (err as Error).message }, 'consolidate: 项目知识增量吸收失败（水位不推进，下轮重试）');
        }
      }
      if (knowledgeProjects > 0) {
        logger.info({ projects: knowledgeProjects, sections: totalKnowledge, cards: totalCards, candidates: totalCandidates }, '项目知识增量吸收完成');
      }

      // zx_20261113_4 B1「成」（道德经·自知者明）：项目画像**首次自动成型**。
      //   病根：生成/注入/跟随都写好了，但首次生成只在 IPC 手点 ⇒ 真库 0 份。
      //   两条来路：① 本轮吸收过的项目；② 存量「有事实、无画像」项目的**有界**补跑
      //   （不能只跟事件走——存量项目可能早已无新事件，真库 9 个项目就是这样）。
      //   ⚠ 只建「本项目自身事实压缩成的画像」；**外来领域包仍永不自动启用**（另一条纪律）。
      if (readBoolSetting(db, 'profile_auto_bootstrap')) {
        let profiles = 0;
        const touched = new Set(backlog.map((b) => b.projectId));
        for (const pid of touched) {
          try {
            if (ensureProjectProfileBootstrapped(db, pid, { autoEnabled: true }).created) profiles++;
          } catch (err) {
            logger.warn({ projectId: pid.slice(0, 8), errMsg: (err as Error).message }, 'consolidate: 项目画像自动成型失败');
          }
        }
        for (const pid of projectsMissingProfile(db, PROFILE_BOOTSTRAP_MAX_PER_RUN)) {
          if (touched.has(pid)) continue;
          try {
            if (ensureProjectProfileBootstrapped(db, pid, { autoEnabled: true }).created) profiles++;
          } catch (err) {
            logger.warn({ projectId: pid.slice(0, 8), errMsg: (err as Error).message }, 'consolidate: 项目画像自动成型失败（补跑）');
          }
        }
        if (profiles > 0) logger.info({ profiles }, '项目画像自动成型完成');
      }

      // Phase A (2026-08-27): 记忆缘起条件（空性·缘起性空——高价值记忆提取适用条件+稳定性分级）
      let totalApplicability = 0;
      if (llmWork) {
        for (const { project_id } of recentProjects) {
          try {
            const candidates = db.prepare(
              `SELECT id FROM wa_memories WHERE project_id = ? AND ${APPLICABILITY_CANDIDATE_WHERE} ORDER BY importance DESC LIMIT 10`,
            ).all(project_id) as Array<{ id: string }>;
            for (const c of candidates) {
              if (await memory.extractApplicabilityConditions(c.id, project_id, llmBudget)) totalApplicability++;
            }
          } catch (err) {
            logger.warn({ projectId: project_id.slice(0, 8), errMsg: (err as Error).message }, 'consolidate: 记忆缘起条件提取失败');
          }
        }
      }
      if (totalApplicability > 0) {
        logger.info({ extracted: totalApplicability }, '记忆缘起条件提取完成');
      }

      // Phase C (2026-08-27): 自我设限信念识别（王阳明·破心中贼——从失败任务提取自我设限假设）
      let totalBeliefs = 0;
      if (llmWork) {
        for (const { project_id } of recentProjects) {
          try { totalBeliefs += await memory.extractLimitingBeliefs(project_id, llmBudget); } catch (err) {
            logger.warn({ projectId: project_id.slice(0, 8), errMsg: (err as Error).message }, 'consolidate: 自我设限信念提取失败');
          }
        }
      }
      if (totalBeliefs > 0) {
        logger.info({ extracted: totalBeliefs }, '自我设限信念提取完成');
      }

      if (total.deduped + total.conflicts + total.forgotten + total.challenged + total.pruned > 0) {
        logger.info({ ...total, projects: projects.length }, '记忆巩固完成');
      }
      const llmSum = budgetSummary(llmBudget);
      logger.info({ ...llmSum, projects: recentProjects.length }, 'consolidate: LLM 预算使用');
      if (llmSum.skippedByBudget > 0) logger.warn({ ...llmSum }, 'consolidate: LLM 调用预算耗尽，部分 Phase 已跳过');
    } catch (err) {
      logger.error({ errMsg: (err as Error).message }, 'consolidate: 记忆巩固作业失败');
    }
  }, { orphanGraceMs: CONSOLIDATE_MEMORIES_ORPHAN_GRACE_MS });

  // Phase 1.1: 调度consolidate-memories每小时执行一次（启动后延迟5分钟首跑）
  setTimeout(() => { scheduler.enqueue('consolidate-memories', {}).catch(() => {}); }, 300_000);
  setInterval(() => { scheduler.enqueue('consolidate-memories', {}).catch(() => {}); }, 3_600_000);

  // ===== A2 (2026-08-31): consolidate-templates 模板巩固（成功率追踪 + 失效精简，为道日损） =====
  scheduler.register('consolidate-templates', async () => {
    try {
      // 统计模板成功率（按 template id 分组，只统计父任务 parent_task_id=''，子任务的成功不代表模板整体成功）
      const stats = db.prepare(`
        SELECT json_extract(context_json, '$.template') as tpl_id,
               COUNT(*) as total,
               SUM(CASE WHEN status = 'completed' THEN 1 ELSE 0 END) as success
        FROM wa_tasks
        WHERE context_json LIKE '%"auto_decomposed":true%' AND parent_task_id = '' AND status IN ('completed','failed')
        GROUP BY tpl_id
      `).all() as Array<{ tpl_id: string | null; total: number; success: number }>;
      let invalidated = 0;
      let disabled = 0;
      for (const s of stats) {
        if (!s.tpl_id || s.total < 3) continue;
        const rate = s.success / s.total;
        if (rate >= 0.3) continue;
        // B2: 自定义模板 → 持久化 status=disabled（可在模板管理界面重新启用）；系统模板 → 内存失效
        const tpl = db.prepare('SELECT source FROM wa_task_templates WHERE id = ?').get(s.tpl_id) as { source: string } | undefined;
        if (tpl && tpl.source === 'user') {
          db.prepare("UPDATE wa_task_templates SET status = 'disabled', updated_at = datetime('now') WHERE id = ?").run(s.tpl_id);
          loadTemplatePool(db);
          disabled++;
          logger.info({ tpl_id: s.tpl_id, total: s.total, success: s.success, rate: rate.toFixed(2) }, '自定义模板成功率过低→已禁用（可在模板管理重新启用）');
        } else {
          // B3 (2026-09-03): auto/系统模板失效也持久化（source='auto' 落库 disabled，重启不复活）
          markTemplateInvalid(db, s.tpl_id);
          loadTemplatePool(db);
          invalidated++;
          logger.info({ tpl_id: s.tpl_id, total: s.total, success: s.success, rate: rate.toFixed(2) }, '模板失效（成功率过低，auto 模板已持久化禁用；为道日损）');
        }
      }
      if (stats.length > 0) logger.info({ templates: stats.length, invalidated, disabled }, '模板巩固完成');

      // 候选模板提炼（日益）：成功拆解但非预置模板的任务，提取其子任务结构供人工审（不自动加入 TASK_TEMPLATES，避免噪声模板）
      try {
        const candidates = db.prepare(`
          SELECT p.id, p.title,
                 (SELECT COUNT(*) FROM wa_tasks c WHERE c.parent_task_id = p.id) as subCount
          FROM wa_tasks p
          WHERE p.status = 'completed'
            AND p.context_json LIKE '%"auto_decomposed":true%'
            AND p.context_json NOT LIKE '%"template":"mcp_deploy"%'
            AND p.context_json NOT LIKE '%"template":"web_app"%'
            AND p.context_json NOT LIKE '%"template":"data_analysis"%'
            AND p.context_json NOT LIKE '%"template":"doc_generation"%'
          ORDER BY p.updated_at DESC
          LIMIT 20
        `).all() as Array<{ id: string; title: string; subCount: number }>;
        if (candidates.length > 0) {
          logger.info({ candidateCount: candidates.length, sample: candidates.slice(0, 5).map(c => `${c.title}(${c.subCount}子任务)`) }, '候选模板（成功拆解非预置，供人工审提炼）');
        }
      } catch { /* 候选提炼 best-effort */ }

      // B1 (2026-09-02): 成功拆解自动生成模板（实践论第二次飞跃 + 质量门）——候选达质量门（样本≥3 成功率≥0.5）自动生成 source='auto' 模板
      // M10 (zx_20261002): 每次落一行**台账**（产出数 / 卡在哪一级 / 逐组判定）。此前只有 `autoCreated > 0` 才出话，
      //   零产出时三条 `continue` + `catch{return 0}` 全静默 ⇒ 真库恒 0 却无人知道卡在**上游**（无自动拆解任务）。
      //   质量门**一字未动**（样本≥3 / 成功率≥0.5），本行只是把判定过程如实说出来。
      try {
        const autoCreated = autoCreateTemplatesFromSuccesses(db);
        const ledger = describeAutoTemplateGates(db);
        logger.info({
          autoCreated,
          blockedAt: ledger.blockedAt,
          funnel: ledger.funnel,
          gates: ledger.gates.map(g => `${g.archetype ?? '∅'}=${g.verdict}`),
        }, 'M10 自动模板台账（产出 / 卡在哪一级 / 逐组判定）');
      } catch (err) { logger.error({ errMsg: (err as Error).message }, 'B1: 自动生成模板失败(best-effort)'); }

      // A1 (2026-08-31): 拆解模式提炼（王阳明事上磨练——从历史成功拆解提炼每类 archetype 的平均子任务数，供拆解时参考）
      // zx_20261016_3 M32（质量分入闸·拆解侧）: 同批再提炼一个 **avgQuality**（`completion_quality.score` 六维自评）。
      //   此前 patterns 只记「大约拆几个」，不记「拆得好不好」⇒ 一个反复拆坏的项目与一个拆得稳的项目，
      //   下一次拆解时被无差别参考。现并记 `{ n, avgQuality }`，读侧（`loadDecompositionPatterns`）对低分族降权。
      //   ⚠ 形状由**裸数改为对象**；旧项目 `context_json` 里仍是裸数 ⇒ 读侧须两种都认（向下兼容）。
      try {
        const parents = db.prepare(`
          SELECT p.project_id, json_extract(p.context_json, '$.archetype') as archetype,
                 (SELECT COUNT(*) FROM wa_tasks c WHERE c.parent_task_id = p.id) as subCount,
                 json_extract(p.context_json, '$.completion_quality.score') as qualityScore
          FROM wa_tasks p
          WHERE p.status = 'completed' AND parent_task_id = ''
            AND EXISTS (SELECT 1 FROM wa_tasks c WHERE c.parent_task_id = p.id)
          ORDER BY p.updated_at DESC
          LIMIT 100
        `).all() as Array<{ project_id: string; archetype: string | null; subCount: number; qualityScore: number | null }>;

        const byArchetype = new Map<string, { count: number; totalSubs: number; qSum: number; qCount: number }>();
        for (const p of parents) {
          const a = p.archetype || 'unknown';
          const e = byArchetype.get(a) || { count: 0, totalSubs: 0, qSum: 0, qCount: 0 };
          e.count++;
          e.totalSubs += p.subCount;
          if (typeof p.qualityScore === 'number' && Number.isFinite(p.qualityScore)) { e.qSum += p.qualityScore; e.qCount++; }
          byArchetype.set(a, e);
        }

        // `avgQuality` 缺记（该族无一条落过完成分）时为 `null`——不把"没记过账"读成"0 分"（承弃权纪律）。
        const patterns: Record<string, { n: number; avgQuality: number | null }> = {};
        for (const [archetype, e] of byArchetype) {
          if (e.count >= 3) {
            patterns[archetype] = { n: Math.round(e.totalSubs / e.count), avgQuality: e.qCount > 0 ? Math.round(e.qSum / e.qCount) : null };
          }
        }

        if (Object.keys(patterns).length > 0) {
          const projectIds = [...new Set(parents.map(p => p.project_id))];
          for (const pid of projectIds) {
            const proj = db.prepare('SELECT context_json FROM wa_projects WHERE id = ?').get(pid) as { context_json: string } | undefined;
            if (!proj) continue;
            const ctx = JSON.parse(proj.context_json || '{}');
            ctx.decomposition_patterns = patterns;
            db.prepare('UPDATE wa_projects SET context_json = ? WHERE id = ?').run(JSON.stringify(ctx), pid);
          }
          logger.info({ patterns }, '拆解模式提炼完成');
        }
      } catch { /* 拆解模式 best-effort */ }
    } catch (err) {
      logger.error({ errMsg: (err as Error).message }, 'consolidate-templates 作业失败');
    }
  });

  // 调度：每天执行一次（启动后延迟10分钟首跑）
  setTimeout(() => { scheduler.enqueue('consolidate-templates', {}).catch(() => {}); }, 600_000);
  setInterval(() => { scheduler.enqueue('consolidate-templates', {}).catch(() => {}); }, 86_400_000);

  // ===== project-init-brief: 项目创建/手动重跑时读仓生成「项目须知」 =====
  //   zx_20261029_1「知」：不在创建 IPC 里等模型——作业化后创建即时返回，失败可重试且如实落账。
  //   单飞锁在 `runProjectBriefInit` 内；这里只负责把作业载荷接上。
  //   zx_20261111_1 B3：该作业自身 170s 内必然收口（`BRIEF_GENERATE_TIMEOUT_MS`），调度器
  //   不得在 60s 凭"没有 taskId、像没人跑"提前重排它——声明运行上界 + 30s 余量。
  scheduler.register('project-init-brief', async (payload) => {
    const projectId = typeof payload.projectId === 'string' ? payload.projectId : '';
    const trigger = typeof payload.trigger === 'string' ? payload.trigger : 'manual';
    if (!projectId) return;
    await runProjectBriefInit({ db, ansClient, projectId, trigger });
  }, { orphanGraceMs: BRIEF_GENERATE_TIMEOUT_MS + 30_000 });

  // ===== zx_20261122_1 M3「自·产」：拒绝留痕 → 自省规则提案 =====
  //   只产 `pending`（人工批准才生效）；新建后发 knowledge.changed，待办中心即时刷。
  //   单飞：本作业只读证据 + 写提案，6h 一次；失败只记日志，不拖主进程。
  let _selfEvolveScanRunning = false;
  scheduler.register('self-evolve-scan', async () => {
    if (_selfEvolveScanRunning) return;
    _selfEvolveScanRunning = true;
    try {
      const r = generateDenialRuleProposals(db);
      // zx_20261127_10 RSI-1：再跑两类确定性信号（同一骨架、同一阈值、同样只产 pending）。
      const rAcc = generateAcceptanceFailureProposals(db);
      const rQual = generateQualityLowProposals(db);
      // zx_20261128_2 B3a（RSI-4）：已采纳并晋升为技能的岗位经验 → `skill` 类 pending（应用器已存在）。
      const rSkill = generateSkillProposals(db);
      // zx_20261128_3 P1-a（RSI-1 剩余三类）：暂停原因 / 关键约束 / 简化审查发现。
      const rPause = generatePauseReasonProposals(db);
      const rContra = generatePrincipalContradictionProposals(db);
      const rSimple = generateSimplificationFindingProposals(db);
      // zx_20261208_1 S3「补半环」：再补两类确定性生产者——
      //   ⑧ ask_user 被拒/超时（task.awaiting_input × task.answer_recorded 配对）
      //   ⑨ 负空间/盲区重复登记（wa_memories memory_type='negative'|'unknown'）
      const rAsk = produceAskUserRefusalProposals(db);
      const rReg = produceRepeatedRegistrationProposals(db);
      // zx_20261209_1 S5 ⑩：用户反馈打回（反省记忆 → 规则提案；先入记忆再入提案，本处只读记忆）。
      const rFeedback = produceFeedbackRejectionProposals(db);
      // zx_20261218_12 S2 ⑪：久无回执（近 N 天注入 ≥ 阈值且回执 0 ⇒ 一条知识待办；同自然周只提醒一次）。
      const rZeroFeedback = detectZeroFeedback(db);
      const created = [...r.created, ...rAcc.created, ...rQual.created, ...rSkill.created, ...rPause.created, ...rContra.created, ...rSimple.created, ...rAsk.created, ...rReg.created, ...rFeedback.created, ...rZeroFeedback.created];
      if (created.length > 0) {
        emitKnowledgeChanged('self_evolve.scan', { created: created.length });
        logger.info({ created: created.length, denial: r.created.length, acceptance: rAcc.created.length, quality: rQual.created.length, skill: rSkill.created.length, pause: rPause.created.length, contradiction: rContra.created.length, simplification: rSimple.created.length, askUser: rAsk.created.length, registration: rReg.created.length, feedbackRework: rFeedback.created.length, zeroFeedback: rZeroFeedback.created.length, counts: r.counts.slice(0, 5) }, '自省扫描：已生成规则提案（待人工批准）');
      }
    } catch (err) {
      logger.warn({ errMsg: (err as Error).message }, '自省扫描失败（不影响主流程）');
    } finally {
      _selfEvolveScanRunning = false;
    }
  });
  // 启动后 6s 首跑（等库/表就绪），此后每 6h 一次。
  setTimeout(() => { scheduler.enqueue('self-evolve-scan', {}).catch(() => {}); }, 6000);
  setInterval(() => { scheduler.enqueue('self-evolve-scan', {}).catch(() => {}); }, 6 * 3_600_000);

  // ===== zx_20261210_1 S2「接线」：S6 写侧在生产真正跑起来（此前只有 rr 直调函数）=====
  //   ① 自评-用户评双栏对账（偏差入 wa_eval_pairs，超阈值产提案候选）；
  //   ② 用户反馈触发的退役扫描（复用既有退役终态：只产候选/降权，人工闸照旧）。
  let _evalPairReconcileRunning = false;
  scheduler.register('eval-pair-reconcile', async () => {
    if (_evalPairReconcileRunning) return;
    _evalPairReconcileRunning = true;
    try {
      const r = reconcileQualityPairFeedback(db, {});
      logger.info({ rows: r.rows, inserted: r.inserted, deviations: r.deviations, withFeedback: r.withFeedback, deviationRate: r.deviationRate, candidateEmitted: r.candidateEmitted, emitterMissing: r.emitterMissing }, '自评-用户评双栏对账完成');
    } catch (err) {
      logger.warn({ errMsg: (err as Error).message }, '双栏对账失败（不影响主流程）');
    } finally {
      _evalPairReconcileRunning = false;
    }
  });
  setTimeout(() => { scheduler.enqueue('eval-pair-reconcile', {}).catch(() => {}); }, 45_000);
  setInterval(() => { scheduler.enqueue('eval-pair-reconcile', {}).catch(() => {}); }, 60 * 60_000);

  let _feedbackRetireScanRunning = false;
  scheduler.register('feedback-retire-scan', async () => {
    if (_feedbackRetireScanRunning) return;
    _feedbackRetireScanRunning = true;
    try {
      const r = runFeedbackTriggeredRetireScan(db, { apply: true });
      logger.info({ scanned: r.scanned, demoted: r.demoted.length, retireCandidates: r.retireCandidateEmitted.length, skipped: r.skipped.length, emitterMissing: r.emitterMissing }, '反馈触发退役扫描完成');
    } catch (err) {
      logger.warn({ errMsg: (err as Error).message }, '反馈触发退役扫描失败（不影响主流程）');
    } finally {
      _feedbackRetireScanRunning = false;
    }
  });
  setTimeout(() => { scheduler.enqueue('feedback-retire-scan', {}).catch(() => {}); }, 60_000);
  setInterval(() => { scheduler.enqueue('feedback-retire-scan', {}).catch(() => {}); }, 6 * 3_600_000);

  // ===== zx_20261209_1 S5「反馈回流管道」：反馈摄取作业 =====
  //   只读既有 IM 回执（wa_im_conversations inbound 词面命中）与桌面验收操作事件
  //   （wa_event_log：人工置失败带因 / 已完成回 pending / 答复拒绝 / 收口认可）→ 写反省记忆
  //   （memory_type='feedback_reflection'）→ 每条 emit `feedback.ingested` 留痕（跳 1）。
  //   ⚠ 本作业**不产提案**——提案侧是 `self-evolve-scan` 作业的 ⑩ 号生产者读同一批记忆
  //   （设计红线：反馈先入记忆再入提案，不直连提案系统）。摄取事件发射器由装配处注入
  //   （index.ts `setFeedbackEventEmitter`）；未注入时摄取照写、emitterMissing=true 如实上告。
  //   单飞 + 30min 一跳（反馈要新鲜： scan 6h 一跳吃不到「刚打回就改」的时效，摄取必须更勤）。
  let _feedbackIngestRunning = false;
  scheduler.register('feedback-ingest', async () => {
    if (_feedbackIngestRunning) return;
    _feedbackIngestRunning = true;
    try {
      const r = ingestFeedback({ db, memory: feedbackMemoryApiOf(memory) });
      if (r.collected > 0 || r.emitterMissing) {
        logger.info(
          { collected: r.collected, ingested: r.ingested, skipped: r.skipped.length, memoryIds: r.memoryIds.length, emitterMissing: r.emitterMissing },
          '反馈摄取：已写入反省记忆（待自省扫描消费）',
        );
      }
    } catch (err) {
      logger.warn({ errMsg: (err as Error).message }, '反馈摄取失败（不影响主流程）');
    } finally {
      _feedbackIngestRunning = false;
    }
  });
  // 启动后 30s 首跑（等库/事件总线装配完），此后每 30min 一跳。
  setTimeout(() => { scheduler.enqueue('feedback-ingest', {}).catch(() => {}); }, 30_000);
  setInterval(() => { scheduler.enqueue('feedback-ingest', {}).catch(() => {}); }, 30 * 60_000);

  // ===== zx_20261128_2 B3b：模型候选改进方案（RSI-2） =====
  //   开关 `engine.self_evolve_propose_on`（**缺省关**）：关 ⇒ 连模型都不选。
  //   只产 pending（红线先拦、同 target 去重）；每轮 ≤3 条；24h 一次。
  let _selfEvolveProposeRunning = false;
  scheduler.register('self-evolve-propose', async () => {
    if (_selfEvolveProposeRunning) return;
    if (!readBoolSettingDefaultOff(db, 'engine.self_evolve_propose_on')) return;
    _selfEvolveProposeRunning = true;
    try {
      const r = await runSelfEvolvePropose({ db, client: ansClient });
      if (!r.ok) {
        logger.info({ reason: r.reason, model: r.model }, '模型候选改进方案：本轮未产（如实）');
      } else if (r.created.length > 0) {
        emitKnowledgeChanged('self_evolve.propose', { created: r.created.length, model: r.model });
        logger.info({ created: r.created.length, skipped: r.skipped.length, rejected: r.rejected.length, model: r.model }, '模型候选改进方案：已产 pending（待人工批准）');
      }
    } catch (err) {
      logger.warn({ errMsg: (err as Error).message }, '模型候选改进方案作业失败（不影响主流程）');
    } finally {
      _selfEvolveProposeRunning = false;
    }
  });
  // 启动后 30s 首跑（等库/表与 ANS 就绪），此后每 24h。
  setTimeout(() => { scheduler.enqueue('self-evolve-propose', {}).catch(() => {}); }, 30_000);
  setInterval(() => { scheduler.enqueue('self-evolve-propose', {}).catch(() => {}); }, 24 * 3_600_000);

  // ===== zx_20261204_4 S5「进」：自动隔离 =====
  //   影响复盘判 `worse` 且样本足够 ⇒ 暂时停效（可人工解除）；**不自动回滚**。
  //   开关 `engine.self_evolve_quarantine_on`（缺省开；关掉即回到全人工）。
  let _selfEvolveQuarantineRunning = false;
  scheduler.register('self-evolve-quarantine', async () => {
    if (_selfEvolveQuarantineRunning) return;
    if (!readBoolSetting(db, 'engine.self_evolve_quarantine_on')) return;
    _selfEvolveQuarantineRunning = true;
    try {
      const r = runAutoQuarantine(db, {});
      if (r.applied.length > 0) {
        emitKnowledgeChanged('self_evolve.quarantine', { quarantined: r.applied.length, failed: r.failed.length });
        logger.warn({ quarantined: r.applied.length, failed: r.failed.length, scanned: r.scanned }, '自省提案自动隔离：已停效（可人工解除或回滚）');
      } else if (r.failed.length > 0) {
        logger.warn({ failed: r.failed }, '自省提案自动隔离：有候选但停效失败');
      }
    } catch (err) {
      logger.warn({ errMsg: (err as Error).message }, '自省提案自动隔离作业失败（不影响主流程）');
    } finally {
      _selfEvolveQuarantineRunning = false;
    }
  });
  // 启动后 5 分钟首跑（让影响窗口先有数据），此后每 24h。
  setTimeout(() => { scheduler.enqueue('self-evolve-quarantine', {}).catch(() => {}); }, 5 * 60_000);
  setInterval(() => { scheduler.enqueue('self-evolve-quarantine', {}).catch(() => {}); }, 24 * 3_600_000);

  // ===== zx_20261222_2 S2「预验证」：待决提案在人工闸前先跑既有 rr（**不改状态**）=====
  //   选条：`pending ∧ pending-health=holds ∧ verify_cmds 非空 ∧ 无 7 天内预验证记录`；
  //   串行最多 3 条/轮（`PREVERIFY_MAX_PER_ROUND`）；只追加 apply_result 段
  //   `[预验证 <ISO>] ok | failed:<cmd> | skipped:<reason>`；status 一动不动（人工闸不绕过）。
  //   24h 一轮；启动后 2 分钟首跑（等库/作业装配就绪）。
  let _selfEvolvePreverifyRunning = false;
  scheduler.register('self-evolve-preverify', async () => {
    if (_selfEvolvePreverifyRunning) return;
    // zx_20261222_3 B4（M-15）：开关缺省开（readBoolSetting）；关 ⇒ 作业入口直接返回、不跑任何 rr。
    if (!readBoolSetting(db, 'engine.self_evolve_preverify_on')) return;
    _selfEvolvePreverifyRunning = true;
    try {
      const nowMs = Date.now();
      const h = buildPendingHealth(db, { nowMs });
      const repoRoot = findRepoRoot(__dirname);
      const r = await runPreverifyRound(db, {
        nowMs,
        health: h,
        runVerify: (cmds) => runVerifyCmds(cmds, repoRoot ? { repoRoot } : {}),
      });
      if (r.results.length > 0) {
        logger.info({
          scanned: r.scanned,
          selected: r.results.length,
          ok: r.results.filter((x) => x.verdict === 'ok').length,
          failed: r.results.filter((x) => x.verdict === 'failed').length,
          skipped: r.results.filter((x) => x.verdict === 'skipped').length,
        }, '待决提案预验证完成（状态不变，人工闸照旧）');
      }
    } catch (err) {
      logger.warn({ errMsg: (err as Error).message }, '待决提案预验证作业失败（不影响主流程）');
    } finally {
      _selfEvolvePreverifyRunning = false;
    }
  });
  // 启动后 2 分钟首跑，此后每 24h。
  setTimeout(() => { scheduler.enqueue('self-evolve-preverify', {}).catch(() => {}); }, 2 * 60_000);
  setInterval(() => { scheduler.enqueue('self-evolve-preverify', {}).catch(() => {}); }, 24 * 3_600_000);

  // ===== zx_20261222_2 S2「复盘」：applied 满 7 天且无复盘记录 ⇒ 调既有 proposalImpact 到期复盘 =====
  //   结果追加 `apply_result` 段 `[复盘 <ISO>] …`；负向（worse / flat：同类拒绝频率未降或回升）
  //   ⇒ emit `self_evolve.impact_demote_candidate`（**只陈述事实**；降权仍走既有隔离路径、由人确认）。
  //   24h 一轮；启动后 6 分钟首跑（让影响窗口先有数据）。
  let _selfEvolveImpactReviewRunning = false;
  scheduler.register('self-evolve-impact-review', async () => {
    if (_selfEvolveImpactReviewRunning) return;
    // zx_20261222_3 B4（M-15）：开关缺省开（readBoolSetting）；关 ⇒ 作业入口直接返回。
    if (!readBoolSetting(db, 'engine.self_evolve_impact_review_on')) return;
    _selfEvolveImpactReviewRunning = true;
    try {
      const r = runImpactReviewRound(db, { nowMs: Date.now() });
      if (r.reviewed.length > 0) {
        logger.info({
          scanned: r.scanned,
          reviewed: r.reviewed.length,
          negative: r.reviewed.filter((x) => x.negative).length,
          emitted: r.reviewed.filter((x) => x.emitted).length,
          emitterMissing: r.emitterMissing,
        }, '生效提案到期复盘完成（负向只发候选，降权仍由人拍板）');
      }
    } catch (err) {
      logger.warn({ errMsg: (err as Error).message }, '生效提案到期复盘作业失败（不影响主流程）');
    } finally {
      _selfEvolveImpactReviewRunning = false;
    }
  });
  // 启动后 6 分钟首跑，此后每 24h。
  setTimeout(() => { scheduler.enqueue('self-evolve-impact-review', {}).catch(() => {}); }, 6 * 60_000);
  setInterval(() => { scheduler.enqueue('self-evolve-impact-review', {}).catch(() => {}); }, 24 * 3_600_000);

  // ===== zx_20261124_1「准·常」：模型配置建议 =====
  //   只产 `pending`；用户在模型页点接受才经 ANS API 落地。
  //   开关 `model.advisor_on`（缺省即开）：关 ⇒ 连取数都不取。
  //   首跑 12s（等 ANS 代起完成），此后每 24h；桌面不常开则下次启动补跑一轮，不补算错过的每一天。
  let _modelAdvisorRunning = false;
  scheduler.register('model-advisor-scan', async () => {
    if (_modelAdvisorRunning) return;
    if (!readBoolSetting(db, 'model.advisor_on')) return;
    _modelAdvisorRunning = true;
    try {
      const r = await runModelAdvisorScan({ db, client: ansClient });
      if (r.lastError) {
        logger.warn({ errMsg: r.lastError }, '模型配置建议：ANS 不可达或取数失败，本轮不产建议');
      } else {
        if (r.advisories.length > 0) {
          emitModelAdvisorChanged('model_advisor.scan', { count: r.advisories.length, scanId: r.scanId });
        }
        logger.info({ count: r.advisories.length, ...r.result }, '模型配置建议：本轮扫码完成');
      }
    } catch (err) {
      logger.warn({ errMsg: (err as Error).message }, '模型配置建议扫码失败（不影响主流程）');
    } finally {
      _modelAdvisorRunning = false;
    }
  });
  setTimeout(() => { scheduler.enqueue('model-advisor-scan', {}).catch(() => {}); }, 12_000);
  setInterval(() => { scheduler.enqueue('model-advisor-scan', {}).catch(() => {}); }, 24 * 3_600_000);

  // ===== sense-retention: 感知原始件保留期清理（zx_20261201_3 C3）=====
  // 隐私承诺：`data/sense/` 的原始捕获按 `sense.retention_hours`（默认 24h）清理，**只碰专用根**。
  //   未装配清理函数 ⇒ 不注册（不假装跑过）；启动后 1 分钟首跑，此后每小时一次。
  if (deps.senseCleanup) {
    scheduler.register('sense-retention', async () => {
      try {
        const r = deps.senseCleanup!();
        logger.info({ removed: r.removed, kept: r.kept }, '感知保留期清理完成');
      } catch (err) {
        logger.warn({ errMsg: (err as Error).message }, '感知保留期清理失败（不影响主流程）');
      }
    });
    setTimeout(() => { scheduler.enqueue('sense-retention', {}).catch(() => {}); }, 60_000);
    setInterval(() => { scheduler.enqueue('sense-retention', {}).catch(() => {}); }, 3_600_000);
  }

  // ===== zx_20261220_2 S5：用户偏好/习惯持续学习（每日；只产 pending 候选）=====
  //   与 IPC `preferences:autoExtract` 同一实现；开关 `preferences.auto_learn`（缺省开；显式 false 跳过）。
  let _preferenceLearnRunning = false;
  scheduler.register('preferences-learn', async () => {
    if (_preferenceLearnRunning) return;
    if (!readBoolSetting(db, PREFERENCE_AUTO_LEARN_SETTING_KEY)) return;
    const userId = resolveOwnerUserId(db as never);
    if (!userId) return;
    _preferenceLearnRunning = true;
    try {
      const r = learnPreferenceCandidates(db as never, { userId });
      if (r.created > 0) {
        emitKnowledgeChanged('preferences.learn', { created: r.created, conflicts: r.conflicts });
        logger.info({ created: r.created, skipped: r.skipped, conflicts: r.conflicts }, '偏好候选学习：已产 pending（待用户采纳）');
      }
    } catch (err) {
      logger.warn({ errMsg: (err as Error).message }, '偏好候选学习作业失败（不影响主流程）');
    } finally {
      _preferenceLearnRunning = false;
    }
  });
  // 启动后 5 分钟首跑，此后每 24h。
  setTimeout(() => { scheduler.enqueue('preferences-learn', {}).catch(() => {}); }, 5 * 60_000);
  setInterval(() => { scheduler.enqueue('preferences-learn', {}).catch(() => {}); }, 24 * 3_600_000);

  // ===== end-receipt-retention: 端回执清理（zx_20261201_3 C4-b）=====
  // 只删**已 ack 且超 30 天**的回执；未 ack 的永不自动删（端断网回来仍取得到）。每天一次。
  scheduler.register('end-receipt-retention', async () => {
    try {
      const removed = pruneEndReceipts(db as unknown as Parameters<typeof pruneEndReceipts>[0], Date.now(), 30);
      if (removed > 0) logger.info({ removed }, '端回执清理完成');
    } catch (err) {
      logger.warn({ errMsg: (err as Error).message }, '端回执清理失败（不影响主流程）');
    }
    // zx_20261220_4 S2：顺带清理旧的空转端动作收割作业账（仅 end-action-reaper/done/≥7 天）。
    try {
      const prunedReaper = pruneNoopReaperRows(db, 7);
      if (prunedReaper > 0) logger.info({ pruned: prunedReaper }, '端动作空转作业账清理完成');
    } catch (err) {
      logger.warn({ errMsg: (err as Error).message }, '端动作空转作业账清理异常（不影响主流程）');
    }
    // zx_20261220_5 S3：运行副产物有界留存——后台作业终态行/日志、推理探针、无主世界快照。
    //   各自 try/catch 互不阻断；只动可再生的副产物（不碰 task_outputs/attachments/event_log/版本历史）。
    try {
      const prunedBg = pruneBackgroundJobs(db, 7);
      if (prunedBg > 0) logger.info({ pruned: prunedBg }, '后台作业旧行清理完成');
    } catch (err) {
      logger.warn({ errMsg: (err as Error).message }, '后台作业旧行清理异常（不影响主流程）');
    }
    if (deps.dataDir) {
      try {
        const logs = pruneBackgroundJobLogs(db, deps.dataDir, 7);
        if (logs.files > 0) logger.info(logs, '后台作业旧日志清理完成');
      } catch (err) {
        logger.warn({ errMsg: (err as Error).message }, '后台作业旧日志清理异常（不影响主流程）');
      }
      try {
        // 活跃任务（非终态）的探针文件永不删；查不到活跃集就不清（不盲删）。
        const placeholders = TERMINAL_STATUSES.map(() => '?').join(',');
        const activeRows = db.prepare(`SELECT id FROM wa_tasks WHERE status NOT IN (${placeholders})`).all(...TERMINAL_STATUSES) as Array<{ id: string }>;
        const activeTaskIds = new Set(activeRows.map((r) => r.id));
        const probes = pruneReasoningProbes(deps.dataDir, { keepDays: 7, activeTaskIds });
        if (probes.files > 0) logger.info(probes, '推理探针旧文件清理完成');
      } catch (err) {
        logger.warn({ errMsg: (err as Error).message }, '推理探针旧文件清理异常（不影响主流程）');
      }
    }
    try {
      const orphanSnaps = pruneOrphanWorldSnapshots(db);
      if (orphanSnaps > 0) logger.info({ pruned: orphanSnaps }, '无主世界快照清理完成');
    } catch (err) {
      logger.warn({ errMsg: (err as Error).message }, '无主世界快照清理异常（不影响主流程）');
    }
  });
  setTimeout(() => { scheduler.enqueue('end-receipt-retention', {}).catch(() => {}); }, 180_000);
  setInterval(() => { scheduler.enqueue('end-receipt-retention', {}).catch(() => {}); }, 86_400_000);

  // ===== end-action-reaper: 端动作超时回落（zx_20261201_3 C5）=====
  // 每 30s 收割超时端动作：记 `end_no_response`，有回落函数则建一条**桌面任务**（不是端上的子任务）。
  scheduler.register('end-action-reaper', async () => {
    try {
      const expired = reapEndActions(db as unknown as Parameters<typeof reapEndActions>[0], Date.now());
      for (const a of expired) {
        logger.info({ actionId: a.actionId, terminalId: a.terminalId, reason: a.reason }, '端动作超时');
        if (!deps.endActionFallback) continue;
        try {
          const taskId = await deps.endActionFallback(a);
          if (taskId) db.prepare('UPDATE wa_end_actions SET fallback_task_id = ? WHERE id = ?').run(taskId, a.actionId);
        } catch { /* 回落失败不影响收割 */ }
      }
    } catch (err) {
      logger.warn({ errMsg: (err as Error).message }, '端动作收割失败（不影响主流程）');
    }
  });
  // zx_20261220_4 S2：空转闸——无到期端动作不入队、不落 `wa_jobs` 行（此前每 30s 无条件写一行）。
  setInterval(() => {
    if (!hasDueEndActions(db)) return;
    scheduler.enqueue('end-action-reaper', {}).catch(() => {});
  }, 30_000);
}

/**
 * zx_20261220_4 S2：清理历史空转端动作收割账（仅 `type='end-action-reaper' AND status='done'`
 * 且早于 `keepDays` 天前的行）。其它作业类型、近窗行、failed 行一律不碰。表/删除异常返回 0。
 */
export function pruneNoopReaperRows(db: Database.Database, keepDays = 7): number {
  try {
    const raw = Number(keepDays);
    const days = Number.isFinite(raw) ? Math.max(1, Math.floor(raw)) : 7;
    const r = db.prepare(
      "DELETE FROM wa_jobs WHERE type = 'end-action-reaper' AND status = 'done' AND created_at < datetime('now', ?)",
    ).run(`-${days} days`);
    return Number(r.changes) || 0;
  } catch {
    return 0;
  }
}
