/**
 * zx_20261128_3 P1-c（RSI-6）：建议卡的读/写 IPC。
 *
 * 读：`improvement:cards`（可带 projectId；不带则只返全局来源）。
 * 写：`improvement:createTask`——客户端只传 `cardId`，服务端**重新计算**卡片后建任务，
 *     不接受客户端自带的标题/描述（防伪造任意任务）。
 */
import { ipcMain } from 'electron';
import type Database from 'better-sqlite3';
import { buildImprovementCards, createImprovementTaskFromCard } from '../core/improvement-cards.js';
import { emitKnowledgeChanged } from '../core/refresh-events.js';

export function initImprovementIpc(db: Database.Database): void {
  ipcMain.handle('improvement:cards', async (_event, input?: { projectId?: unknown; limit?: unknown }) => {
    try {
      const projectId = String(input?.projectId ?? '').trim();
      const limit = Number(input?.limit);
      return { data: buildImprovementCards(db, { projectId, ...(Number.isFinite(limit) ? { limit } : {}) }) };
    } catch (err) {
      return { error: { code: 'INTERNAL', message: (err as Error).message } };
    }
  });

  ipcMain.handle('improvement:createTask', async (_event, input?: {
    projectId?: unknown; cardId?: unknown; dependsOnTaskId?: unknown; extraDependsOn?: unknown;
  }) => {
    try {
      const projectId = String(input?.projectId ?? '').trim();
      const cardId = String(input?.cardId ?? '').trim();
      if (!projectId || !cardId) return { error: { code: 'BAD_REQUEST', message: '缺少 projectId 或 cardId' } };
      const extra = Array.isArray(input?.extraDependsOn) ? input!.extraDependsOn.map((x) => String(x)) : undefined;
      const r = createImprovementTaskFromCard({
        db,
        projectId,
        cardId,
        dependsOnTaskId: typeof input?.dependsOnTaskId === 'string' ? input.dependsOnTaskId : undefined,
        ...(extra ? { extraDependsOn: extra } : {}),
      });
      if (!r.ok) return { error: { code: r.reason === 'card_not_found' ? 'NOT_FOUND' : 'CREATE_FAILED', message: r.reason } };
      emitKnowledgeChanged('improvement.create_task', { taskId: r.id, cardId, created: r.created });
      return { data: r };
    } catch (err) {
      return { error: { code: 'INTERNAL', message: (err as Error).message } };
    }
  });
}
