/**
 * zx_20261017_1 批七: **项目知识包**的 IPC 出口。
 *
 * 两个通道，都是只读/导出（不改引擎状态）：
 *   · `knowledge:preview` —— 项目维度预览；返回**会被注入**的节与**超预算未注入**的节
 *     （同一个 `selectKnowledgeForInject` + 同一个 400-token 常量，见 R-41）。
 *   · `knowledge:export`  —— 读整册写 `data/knowledge_exports/<projectId>-<YYYYMMDD>.jsonl`
 *     （按日覆盖；每行 `training:false`）。**挂 Pro+ 闸**（zx_20261018_1 批八）：社区档回
 *     `FEATURE_REQUIRED` 且**不写文件**；判据与编排都在 `core`（本文件不另写档位判断）。
 *
 * zx_20261022_3 批七新增两个通道（写操作仅 `import`）：
 *   · `knowledge:import`  —— 按文件路径读包、整包校验、整包写入（任一非法 ⇒ 零写入）。**挂 Pro+ 闸**，
 *     拒时连导入账都不写；解析/写入全在 `core/knowledge-import.ts`。
 *   · `knowledge:imports` —— 本项目的导入账（只读，最近在前）。
 *
 * zx_20261022_3 批八新增三个画像通道（**本机生成/启用不挂任何档位闸**——社区档照常自用）：
 *   · `knowledge:profile`         —— 读画像视图（内容/启用/出处/是否过期/注入成效）。
 *   · `knowledge:profileGenerate` —— 手动生成/刷新（确定性派生；过期**不自动覆盖**，由用户点）。
 *   · `knowledge:profileEnabled`  —— 启停注入（只改 `enabled`，不动画像内容）。
 *
 * ⚠ 预览/注入共用 `previewProjectKnowledge` 内的取数与择节；本文件不另算预算、不另拼词表。
 */
import fs from 'node:fs';
import { ipcMain } from 'electron';
import type Database from 'better-sqlite3';
import { knowledgeInjectionStats, previewProjectKnowledge } from '../core/project-knowledge.js';
import { exportKnowledgeForProject } from '../core/knowledge-export.js';
import {
  importKnowledgeForProject,
  isKnowledgeImportMode,
  listKnowledgeImports,
  parseKnowledgePackage,
  KNOWLEDGE_PACK_MAX_CHARS,
} from '../core/knowledge-import.js';
// zx_20261022_3 批八: 项目画像（生成/读/启停/成效）全在 `core/project-profile.ts`——本文件只做壳。
import {
  buildProjectProfile,
  currentProfileSourceHash,
  listProjectProfileHistory,
  profileInjectionStats,
  projectProfileExists,
  readProjectProfile,
  saveProjectProfile,
  setProjectProfileEnabled,
  PROJECT_PROFILE_VERSION,
  PROFILE_INJECT_MAX_TOKENS,
} from '../core/project-profile.js';
// zx_20261027_3 M6a: 知识卡 + 结局账的唯一组装处（本文件只做壳）。
import { distillKnowledgeCards, listKnowledgeCardsWithUsage, KNOWLEDGE_CARD_KIND_LABEL } from '../core/knowledge-cards.js';
// zx_20261122_3 M5「账」：项目知识旅行账（只读）+ 待派任务「将带出什么」预览（与真发同一函数）。
import { describeKnowledgeTravel } from '../core/knowledge-travel.js';
import { previewDispatchKnowledge } from '../core/cross-node-knowledge.js';
import type {
  ProjectProfile,
  ProjectProfileInjectionStats,
  ProjectProfileOrigin,
} from '../core/project-profile.js';
// zx_20261030_1 M6「荐」: 水位增量吸收 + 项目级相似推荐（判据全在 core；本文件只做壳）。
import {
  absorbProjectIncrement,
  readWatermark,
  unabsorbedCount,
} from '../core/knowledge-watermark.js';
import { similarProjects } from '../core/project-similarity.js';
// zx_20261030_1 M6「荐」: 候选领域包的建议/忽略通道与知识收件箱同处（`packs.ipc.ts` 保持五个基础通道）。
import {
  dismissAutoCandidateDomainPack,
  listAppliedDomainPacks,
  listSuggestedDomainPacks,
} from '../core/domain-pack.js';
// zx_20261115_3 M5「传」：按任务题面命中的候选包建议（只读；启用仍走 packs:apply）。
import { suggestDomainPacksForTask } from '../core/domain-pack-suggest.js';
// zx_20261121_3 M1「用·账」：知识待办四组的只读单一真源（本文件只做壳；不写库、不决定）。
import { buildKnowledgeInbox, pendingLessonsForTask } from '../core/knowledge-inbox.js';
import { emitKnowledgeChanged } from '../core/refresh-events.js';

type IpcFailure = { error: { code: string; message: string } };

/** 画像视图（界面一个渲染分支：有/无画像、启用/停用、本机/导入、是否过期）。 */
export interface KnowledgeProfileView {
  version: number;
  budgetTokens: number;
  profile: ProjectProfile | null;
  enabled: boolean;
  origin: ProjectProfileOrigin | null;
  sourceProjectName: string;
  generatedAt: string;
  sourceHash: string;
  currentHash: string;
  stale: boolean;
  stats: ProjectProfileInjectionStats;
  /** zx_20261027_3 M6b: 旧版留痕条数（自动跟随覆盖前归档；"换过几版"可回溯）。 */
  history: number;
}

/**
 * zx_20261113_4 B2「荐」：项目详情**首屏**的业务知识状态（一次调用回齐三块）。
 *   · `profile`：是否存在（只认行，含导入/形状不认识）、是否启用、是否过期；
 *   · 已启用领域包数 / 待采纳候选数（候选永不自动启用，这里只是计数）。
 * 读不到就如实回零值——不把"没读到"编成"已成型"。
 */
export interface KnowledgeBusinessStatus {
  profile: { exists: boolean; enabled: boolean; stale: boolean; origin: ProjectProfileOrigin | null };
  appliedPacks: number;
  suggestedPacks: number;
}

function projectIdOf(input: { projectId?: unknown } | undefined): string {
  return typeof input?.projectId === 'string' ? input.projectId : '';
}

export function initKnowledgeIpc(db: Database.Database, dataDir: string): void {
  ipcMain.handle('knowledge:preview', async (_event, input?: { projectId?: unknown; archetype?: unknown }) => {
    try {
      const projectId = projectIdOf(input);
      if (!projectId) return { error: { code: 'INVALID_REQUEST', message: '缺少项目 id' } } satisfies IpcFailure;
      const archetype = typeof input?.archetype === 'string' && input.archetype ? input.archetype : null;
      return { data: previewProjectKnowledge(db as never, projectId, archetype) };
    } catch (e) {
      return { error: { code: 'INTERNAL', message: (e as Error)?.message || String(e) } } satisfies IpcFailure;
    }
  });

  // zx_20261018_1 批七 R-66: 注入成效上屏（“注入 N 次 / 成功 M / 失败 K”）——读注入账，不改状态。
  ipcMain.handle('knowledge:stats', async (_event, input?: { projectId?: unknown }) => {
    try {
      const projectId = projectIdOf(input);
      if (!projectId) return { error: { code: 'INVALID_REQUEST', message: '缺少项目 id' } } satisfies IpcFailure;
      return { data: knowledgeInjectionStats(db as never, projectId) };
    } catch (e) {
      return { error: { code: 'INTERNAL', message: (e as Error)?.message || String(e) } } satisfies IpcFailure;
    }
  });

  ipcMain.handle('knowledge:export', async (_event, input?: { projectId?: unknown }) => {
    try {
      const projectId = projectIdOf(input);
      if (!projectId) return { error: { code: 'INVALID_REQUEST', message: '缺少项目 id' } } satisfies IpcFailure;
      const outcome = exportKnowledgeForProject(db as never, projectId, dataDir);
      if (!outcome.ok) return { error: { code: outcome.code, message: outcome.message } } satisfies IpcFailure;
      return { data: outcome.result };
    } catch (e) {
      return { error: { code: 'INTERNAL', message: (e as Error)?.message || String(e) } } satisfies IpcFailure;
    }
  });

  // zx_20261022_3 批七：导入。**先整包校验、再零写入或全量写入**——畸形包绝不"跳过坏的留下好的"。
  //   读文件的体积闸用字节数粗判（UTF-8 每字符 ≤4 字节），精确字符上限仍由 `parseKnowledgePackage` 判。
  ipcMain.handle('knowledge:import', async (
    _event,
    input?: { projectId?: unknown; filePath?: unknown; mode?: unknown },
  ) => {
    try {
      const projectId = projectIdOf(input);
      if (!projectId) return { error: { code: 'INVALID_REQUEST', message: '缺少项目 id' } } satisfies IpcFailure;
      const filePath = typeof input?.filePath === 'string' ? input.filePath : '';
      if (!filePath) return { error: { code: 'NO_FILE', message: '没有选择知识包文件' } } satisfies IpcFailure;
      if (input?.mode != null && !isKnowledgeImportMode(input.mode)) {
        return { error: { code: 'BAD_MODE', message: `未知导入模式（${String(input.mode)}）` } } satisfies IpcFailure;
      }

      let text: string;
      try {
        const st = fs.statSync(filePath);
        if (st.size > KNOWLEDGE_PACK_MAX_CHARS * 4) {
          return {
            error: {
              code: 'TOO_LARGE',
              message: `知识包超过 ${KNOWLEDGE_PACK_MAX_CHARS} 字上限（文件 ${st.size} 字节）——整包拒绝`,
            },
          } satisfies IpcFailure;
        }
        text = fs.readFileSync(filePath, 'utf-8');
      } catch (e) {
        return { error: { code: 'READ_FAILED', message: `读不到知识包文件：${(e as Error)?.message || String(e)}` } } satisfies IpcFailure;
      }

      const parsed = parseKnowledgePackage(text);
      if (!parsed.ok) return { error: { code: parsed.code, message: parsed.message } } satisfies IpcFailure;

      const outcome = importKnowledgeForProject(db as never, projectId, parsed.pkg, {
        mode: isKnowledgeImportMode(input?.mode) ? input.mode : undefined,
      });
      if (!outcome.ok) return { error: { code: outcome.code, message: outcome.message } } satisfies IpcFailure;
      return { data: outcome.result };
    } catch (e) {
      return { error: { code: 'INTERNAL', message: (e as Error)?.message || String(e) } } satisfies IpcFailure;
    }
  });

  ipcMain.handle('knowledge:imports', async (_event, input?: { projectId?: unknown; limit?: unknown }) => {
    try {
      const projectId = projectIdOf(input);
      if (!projectId) return { error: { code: 'INVALID_REQUEST', message: '缺少项目 id' } } satisfies IpcFailure;
      const limit = typeof input?.limit === 'number' ? input.limit : 5;
      return { data: listKnowledgeImports(db as never, projectId, limit) };
    } catch (e) {
      return { error: { code: 'INTERNAL', message: (e as Error)?.message || String(e) } } satisfies IpcFailure;
    }
  });

  // ===== zx_20261022_3 批八: 项目画像 =====
  // 读视图与生成结果**同形**（界面一个渲染分支）。stale 只对本机生成成立：
  //   导入画像的 `source_hash` 记的是**来源项目**的输入，与本机输入天然不同——那不是"过期"。
  const viewOf = (projectId: string): KnowledgeProfileView => {
    const stored = readProjectProfile(db as never, projectId);
    const currentHash = currentProfileSourceHash(db as never, projectId);
    return {
      version: PROJECT_PROFILE_VERSION,
      budgetTokens: PROFILE_INJECT_MAX_TOKENS,
      profile: stored?.profile ?? null,
      enabled: stored?.enabled ?? false,
      origin: stored?.origin ?? null,
      sourceProjectName: stored?.sourceProjectName ?? '',
      generatedAt: stored?.generatedAt ?? '',
      sourceHash: stored?.sourceHash ?? '',
      currentHash,
      stale: stored ? stored.origin === 'local' && stored.sourceHash !== currentHash : false,
      stats: profileInjectionStats(db as never, projectId),
      history: listProjectProfileHistory(db as never, projectId).length,
    };
  };

  // zx_20261027_3 M6a: 项目知识卡 + 每张卡的结局账（注入 N / 成 M / 败 K）——只读，不改状态。
  ipcMain.handle('knowledge:cards', async (_event, input?: { projectId?: unknown }) => {
    try {
      const projectId = projectIdOf(input);
      if (!projectId) return { error: { code: 'INVALID_REQUEST', message: '缺少项目 id' } } satisfies IpcFailure;
      return { data: listKnowledgeCardsWithUsage(db as never, projectId) };
    } catch (e) {
      return { error: { code: 'INTERNAL', message: (e as Error)?.message || String(e) } } satisfies IpcFailure;
    }
  });

  // zx_20261122_3 M5「账·见」：知识旅行账（只读；两块各自可失败，读不到 ≠ 0）。
  ipcMain.handle('knowledge:travel', async (_event, input?: { projectId?: unknown }) => {
    try {
      const projectId = projectIdOf(input);
      if (!projectId) return { error: { code: 'INVALID_REQUEST', message: '缺少项目 id' } } satisfies IpcFailure;
      return { data: describeKnowledgeTravel(db as never, projectId) };
    } catch (e) {
      return { error: { code: 'INTERNAL', message: (e as Error)?.message || String(e) } } satisfies IpcFailure;
    }
  });

  // zx_20261122_3 M5：待派任务「将带出什么」预览——与真发共用 `previewDispatchKnowledge`（同一函数）。
  ipcMain.handle('knowledge:dispatchPreview', async (_event, input?: { taskId?: unknown }) => {
    try {
      const taskId = String(input?.taskId ?? '').trim();
      if (!taskId) return { error: { code: 'INVALID_REQUEST', message: '缺少任务 id' } } satisfies IpcFailure;
      const view = previewDispatchKnowledge(db as never, taskId);
      return {
        data: {
          gate: view.gate,
          cards: view.cards.map((c) => ({ kind: c.kind, kindLabel: KNOWLEDGE_CARD_KIND_LABEL[c.kind], text: c.text })),
        },
      };
    } catch (e) {
      return { error: { code: 'INTERNAL', message: (e as Error)?.message || String(e) } } satisfies IpcFailure;
    }
  });

  ipcMain.handle('knowledge:profile', async (_event, input?: { projectId?: unknown }) => {
    try {
      const projectId = projectIdOf(input);
      if (!projectId) return { error: { code: 'INVALID_REQUEST', message: '缺少项目 id' } } satisfies IpcFailure;
      return { data: viewOf(projectId) };
    } catch (e) {
      return { error: { code: 'INTERNAL', message: (e as Error)?.message || String(e) } } satisfies IpcFailure;
    }
  });

  // 手动生成/刷新：**零档位闸**（社区档照常生成）。过期不自动覆盖——本通道只在用户点击时写。
  // 刷新**不改**既有 `enabled`（读侧表达：想注入就继续注入新版）。
  ipcMain.handle('knowledge:profileGenerate', async (_event, input?: { projectId?: unknown }) => {
    try {
      const projectId = projectIdOf(input);
      if (!projectId) return { error: { code: 'INVALID_REQUEST', message: '缺少项目 id' } } satisfies IpcFailure;
      const built = buildProjectProfile(db as never, projectId);
      if (!built.ok) return { error: { code: 'NO_FACTS', message: built.reason } } satisfies IpcFailure;
      saveProjectProfile(db as never, built.profile);
      return { data: viewOf(projectId) };
    } catch (e) {
      return { error: { code: 'INTERNAL', message: (e as Error)?.message || String(e) } } satisfies IpcFailure;
    }
  });

  ipcMain.handle('knowledge:profileEnabled', async (_event, input?: { projectId?: unknown; enabled?: unknown }) => {
    try {
      const projectId = projectIdOf(input);
      if (!projectId) return { error: { code: 'INVALID_REQUEST', message: '缺少项目 id' } } satisfies IpcFailure;
      if (typeof input?.enabled !== 'boolean') {
        return { error: { code: 'INVALID_REQUEST', message: '缺少 enabled（布尔）' } } satisfies IpcFailure;
      }
      const changed = setProjectProfileEnabled(db as never, projectId, input.enabled);
      if (!changed) return { error: { code: 'NOT_FOUND', message: '本项目尚无画像——请先生成或导入' } } satisfies IpcFailure;
      return { data: viewOf(projectId) };
    } catch (e) {
      return { error: { code: 'INTERNAL', message: (e as Error)?.message || String(e) } } satisfies IpcFailure;
    }
  });

  // ===== zx_20261030_1 M6「荐」: 增量水位 + 相似项目 =====
  // 未吸收事件数（"旧了要说"）：只读；页面据此写「知识书有 N 条新事件未吸收」并提供手动吸收按钮。
  ipcMain.handle('knowledge:unabsorbed', async (_event, input?: { projectId?: unknown }) => {
    try {
      const projectId = projectIdOf(input);
      if (!projectId) return { error: { code: 'INVALID_REQUEST', message: '缺少项目 id' } } satisfies IpcFailure;
      const wm = readWatermark(db as never, projectId);
      return {
        data: {
          count: unabsorbedCount(db as never, projectId),
          lastEventId: wm.lastEventId,
          lastRunAt: wm.lastRunAt,
          lastEventAt: wm.lastEventAt,
        },
      };
    } catch (e) {
      return { error: { code: 'INTERNAL', message: (e as Error)?.message || String(e) } } satisfies IpcFailure;
    }
  });

  // 手动「现在吸收」：只吸收本项目增量（有界），水位吸收成功才前移。返回回执（数要如实）。
  ipcMain.handle('knowledge:absorb-now', async (_event, input?: { projectId?: unknown }) => {
    try {
      const projectId = projectIdOf(input);
      if (!projectId) return { error: { code: 'INVALID_REQUEST', message: '缺少项目 id' } } satisfies IpcFailure;
      const r = absorbProjectIncrement(db as never, projectId);
      // 知识卡在吸收之后按本项目口径蒸馏并计数（Pro 闸在 `distillKnowledgeCards` 内，社区档返 0）；
      //   卡失败**不抹掉**已成功的知识册吸收回执——如实返回 0 卡。
      let cards = 0;
      try {
        cards = r.absorbedEvents > 0 ? distillKnowledgeCards(db as never, projectId).cards : 0;
      } catch {
        cards = 0;
      }
      return {
        data: {
          absorbedEvents: r.absorbedEvents,
          sections: r.sections,
          cards,
          candidatePackId: r.candidatePackId,
          remaining: unabsorbedCount(db as never, projectId),
        },
      };
    } catch (e) {
      return { error: { code: 'INTERNAL', message: (e as Error)?.message || String(e) } } satisfies IpcFailure;
    }
  });

  // 系统建议的候选包（只读、未启用、可拒绝）。候选由增量吸收时落 `origin='auto_candidate'`，
  //   **从不自动启用**；启用仍走 `packs:apply`（Pro 闸）。
  ipcMain.handle('packs:suggested', async (_event, input?: { projectId?: unknown; limit?: unknown }) => {
    try {
      const projectId = projectIdOf(input);
      if (!projectId) return { error: { code: 'INVALID_REQUEST', message: '缺少项目 id' } } satisfies IpcFailure;
      const limit = typeof input?.limit === 'number' ? input.limit : 5;
      return { data: { packs: listSuggestedDomainPacks(db as never, projectId, limit) } };
    } catch (e) {
      return { error: { code: 'INTERNAL', message: (e as Error)?.message || String(e) } } satisfies IpcFailure;
    }
  });

  // zx_20261115_3 M5：**按任务题面**的候选包建议（建单弹窗用，≤2 条；0 命中返回空数组）。
  //   只读：不写库、不启用；候选过滤复用 `listSuggestedDomainPacks`（已忽略/已启用/本项目派生都不出）。
  ipcMain.handle('packs:suggestForTask', async (_event, input?: { projectId?: unknown; taskText?: unknown; limit?: unknown }) => {
    try {
      const projectId = projectIdOf(input);
      if (!projectId) return { error: { code: 'INVALID_REQUEST', message: '缺少项目 id' } } satisfies IpcFailure;
      const taskText = typeof input?.taskText === 'string' ? input.taskText.slice(0, 4000) : '';
      const limit = typeof input?.limit === 'number' ? input.limit : 2;
      return { data: { packs: suggestDomainPacksForTask(db, projectId, taskText, limit) } };
    } catch (e) {
      return { error: { code: 'INTERNAL', message: (e as Error)?.message || String(e) } } satisfies IpcFailure;
    }
  });

  // 忽略一条候选：只对 `auto_candidate` 生效，幂等；忽略后同一来源项目不再重复建议。
  ipcMain.handle('packs:dismiss', async (_event, input?: { packId?: unknown }) => {
    try {
      const packId = typeof input?.packId === 'string' ? input.packId : '';
      if (!packId) return { error: { code: 'INVALID_REQUEST', message: '缺少领域包 id' } } satisfies IpcFailure;
      const dismissed = dismissAutoCandidateDomainPack(db as never, packId);
      if (dismissed) emitKnowledgeChanged('packs.dismiss', { packId });
      return { data: { dismissed } };
    } catch (e) {
      return { error: { code: 'INTERNAL', message: (e as Error)?.message || String(e) } } satisfies IpcFailure;
    }
  });

  // 项目级相似推荐：确定性、最多 3 个、附「为什么像」；**只展示、不自动注入**。
  ipcMain.handle('knowledge:similar-projects', async (_event, input?: { projectId?: unknown }) => {
    try {
      const projectId = projectIdOf(input);
      if (!projectId) return { error: { code: 'INVALID_REQUEST', message: '缺少项目 id' } } satisfies IpcFailure;
      return { data: { projects: similarProjects(db as never, projectId) } };
    } catch (e) {
      return { error: { code: 'INTERNAL', message: (e as Error)?.message || String(e) } } satisfies IpcFailure;
    }
  });

  // zx_20261113_4 B2「荐」：项目详情首屏——业务知识状态（画像 / 已启用包 / 待采纳建议）一次回齐。
  ipcMain.handle('knowledge:business-status', async (_event, input?: { projectId?: unknown }) => {
    try {
      const projectId = projectIdOf(input);
      if (!projectId) return { error: { code: 'INVALID_REQUEST', message: '缺少项目 id' } } satisfies IpcFailure;
      const stored = readProjectProfile(db as never, projectId);
      const exists = projectProfileExists(db as never, projectId);
      // 过期只对**可解析的本机画像**有意义：读不到内容就不知道旧不旧，如实标 false（不编"已过期"）。
      let stale = false;
      if (stored) {
        try {
          const built = buildProjectProfile(db as never, projectId);
          if (built.ok) stale = built.profile.sourceHash !== stored.sourceHash;
        } catch { stale = false; }
      }
      const status: KnowledgeBusinessStatus = {
        profile: { exists, enabled: stored?.enabled ?? false, stale, origin: stored?.origin ?? null },
        appliedPacks: listAppliedDomainPacks(db as never, projectId).length,
        suggestedPacks: listSuggestedDomainPacks(db as never, projectId).length,
      };
      return { data: status };
    } catch (e) {
      return { error: { code: 'INTERNAL', message: (e as Error)?.message || String(e) } } satisfies IpcFailure;
    }
  });

  // zx_20261121_3 M1「用·账」：知识待办四组（经验 / 技能 / 领域包 / 提案）——只读、无闸。
  //   读不到 ≠ 0：每组各自回 `status:'error'`，不冒充「没有待办」。
  ipcMain.handle('knowledge:inbox', async (_event, input?: { limit?: unknown }) => {
    try {
      const limit = typeof input?.limit === 'number' ? input.limit : undefined;
      return { data: buildKnowledgeInbox(db as never, { limit }) };
    } catch (e) {
      return { error: { code: 'INTERNAL', message: (e as Error)?.message || String(e) } } satisfies IpcFailure;
    }
  });

  // 某任务自己的待审经验（任务详情就地决定用）——同样只读、无闸。
  ipcMain.handle('knowledge:forTask', async (_event, input?: { taskId?: unknown; limit?: unknown }) => {
    try {
      const taskId = typeof input?.taskId === 'string' ? input.taskId : '';
      if (!taskId) return { error: { code: 'INVALID_REQUEST', message: '缺少任务 id' } } satisfies IpcFailure;
      const limit = typeof input?.limit === 'number' ? input.limit : undefined;
      return { data: pendingLessonsForTask(db as never, taskId, limit) };
    } catch (e) {
      return { error: { code: 'INTERNAL', message: (e as Error)?.message || String(e) } } satisfies IpcFailure;
    }
  });

  console.log('[IPC] Knowledge pack handlers registered');
}
