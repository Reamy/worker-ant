/**
 * zx_20261017_1 批六（管子·度量衡 / 维特根斯坦·意义即使用）: **团队共享库**的 IPC 出口。
 *
 * 四个通道，闸门次序是判据本身：
 *   `teamFeatureRefusal(db, 'team_library')` **先于任何网络调用**——锁定 ⇒ `TEAM_REQUIRED`
 *   且**不触 ANS**（R-35）。不在壳里另写档位判断（承"判据的自我印证"纪律）。
 *
 *   · `team:items`  —— 本机可分享候选（core 纯本地读）+ ANS 远端列表（一次取回，界面三栏）。
 *                      ANS 不可达时**如实带回原因**（`error`），候选照常给（分享按钮会因此失败并说明）。
 *   · `team:share`  —— 组装载荷（成果剥掉 file_path）→ POST ANS；成功后写审计 `team.library.share`。
 *   · `team:import` —— 远端条目落到本地三表；成功后写审计 `team.library.import`。
 *   · `team:delete` —— 删本机分享的条目（ANS 只认来源节点）；成功后写审计 `team.library.delete`。
 *
 * ⚠ 上限（标题 / 载荷 / 单节点条数）**只在 ANS 判**：本文件只把 ANS 的拒因原样上屏。
 * ⚠ 审计只记 kind/title/远端 id，**不记 body**（共享内容本身不复制进审计账）。
 */
import { app, ipcMain } from 'electron';
import type Database from 'better-sqlite3';
import { ansFailureNote, ansSignedRequest, resolveAnsCreds, type AnsSettingDb, type AnsRequestResult } from '../core/ans-signed-request.js';
import { teamFeatureRefusal } from '../core/team-gate.js';
import { refusalWithContext } from '../core/tier-usage.js';
import type { LicenseSettingDb } from '../core/license.js';
import { importItem, listLocalItems, previewLocalItem, previewTeamBody, shareItem, TeamLibraryError, type LocalCandidates, type TeamLibraryDb } from '../core/team-library.js';
import { recordAudit, type AuditDb } from '../core/audit-log.js';
import { ensureNodeIdentity } from '../core/node-identity.js';
import { resolveKnownMcpServers } from '../core/mcp-server-registry.js';
import {
  buildBundle,
  deriveBundleMcpServers,
  installBundle,
  listInstalledBundles,
  uninstallBundle,
} from '../core/team-bundle.js';
import { isTeamItemKind, type TeamItem, type TeamItemKind } from '@worker-ant/shared-types';

const ITEMS_PATH = '/api/v1/team/items';

export interface TeamItemsPayload {
  /** 本机可分享候选（纯本地读；ANS 不可达也照常给）。 */
  local: LocalCandidates;
  /** 远端已分享条目。 */
  remote: TeamItem[];
  total: number;
  hasMore: boolean;
  /** 本机节点 id——界面据此只在"自己分享的"行上显示删除。 */
  localNodeId: string;
  /** 读远端失败时的如实原因（传输层/HTTP 状态），不编空列表冒充"库里没有"。 */
  error?: string;
}

type IpcFailure = { error: { code: string; message: string } };

/** 锁定档位的唯一出口（不触网）。 */
function gateError(db: Database.Database): IpcFailure | null {
  const refusal = teamFeatureRefusal(db as unknown as LicenseSettingDb, 'team_library');
  return refusal
    ? { error: { code: 'TEAM_REQUIRED', message: refusalWithContext(db, refusal, { requiredTier: 'team' }) } }
    : null;
}

/**
 * zx_20261022_3 批八: 画像**搬运**（分享 / 从共享库导入）另过 `project_profile_share`。
 *   ⚠ 只闸搬运：本机生成/刷新/执行期注入**不过此闸**（社区档照常自用）。
 *   在 `team_library` 之后判：两款同属 Team，但各自留一笔可核的能力账（rr 断言点名）。
 */
function profileShareGate(db: Database.Database): IpcFailure | null {
  const refusal = teamFeatureRefusal(db as unknown as LicenseSettingDb, 'project_profile_share');
  return refusal
    ? { error: { code: 'TEAM_REQUIRED', message: refusalWithContext(db, refusal, { requiredTier: 'team' }) } }
    : null;
}

/** ANS 的拒因原样上屏（400/409 的 message 是 ANS 写给用户看的）；非 JSON 才退状态码。 */
async function errorFromResponse(r: AnsRequestResult): Promise<IpcFailure> {
  try {
    const j = (await r.response?.json()) as { error?: { code?: string; message?: string } } | undefined;
    if (j?.error?.message) {
      return { error: { code: j.error.code || 'ANS_ERROR', message: j.error.message } };
    }
  } catch {
    /* 非 JSON 响应 ⇒ 走下一行 */
  }
  return { error: { code: 'ANS_UNAVAILABLE', message: ansFailureNote(r) } };
}

export function initTeamIpc(db: Database.Database): void {
  const lib = db as unknown as TeamLibraryDb;
  const settingDb = db as unknown as AnsSettingDb;

  ipcMain.handle('team:items', async (_event, filter?: { kind?: unknown; offset?: unknown }) => {
    try {
      const gate = gateError(db);
      if (gate) return gate;
      const kind = typeof filter?.kind === 'string' && filter.kind ? filter.kind : '';
      if (kind && !isTeamItemKind(kind)) {
        return { error: { code: 'INVALID_REQUEST', message: `未知的共享类型：${kind}` } };
      }
      const local = listLocalItems(lib);
      // 本机节点 id 由 `ensureNodeIdentity` 一处发/读（本项目既有真源；缺则补发并落库）。
      const localNodeId = ensureNodeIdentity(db as unknown as Parameters<typeof ensureNodeIdentity>[0]).id;
      const q = new URLSearchParams({ limit: '100' });
      if (kind) q.set('kind', kind);
      if (typeof filter?.offset === 'number' && filter.offset > 0) q.set('offset', String(Math.floor(filter.offset)));

      const r = await ansSignedRequest(resolveAnsCreds(settingDb), `${ITEMS_PATH}?${q.toString()}`);
      if (!r.ok) {
        return { data: { local, remote: [], total: 0, hasMore: false, localNodeId, error: ansFailureNote(r) } };
      }
      const body = (await r.response?.json()) as { data?: TeamItem[]; total?: number; has_more?: boolean } | undefined;
      return {
        data: {
          local,
          remote: Array.isArray(body?.data) ? body.data : [],
          total: Number(body?.total ?? 0),
          hasMore: body?.has_more === true,
          localNodeId,
        },
      };
    } catch (e) {
      return { error: { code: 'INTERNAL', message: (e as Error)?.message || String(e) } };
    }
  });

  // zx_20261113_5 M2「见」：两条只读预览通道——本机候选与远端条目走**同一个** body 映射。
  //   · `team:localPreview` 传 localId（main 读本机行，组装口径与 shareItem 同一次）；
  //   · `team:preview` 传远端条目的 body（界面已拿到，不再多跑一次网络）。
  ipcMain.handle('team:localPreview', async (_event, input?: { kind?: unknown; localId?: unknown }) => {
    try {
      const gate = gateError(db);
      if (gate) return gate;
      const kind = input?.kind;
      const localId = typeof input?.localId === 'string' ? input.localId : '';
      if (!isTeamItemKind(kind)) return { error: { code: 'INVALID_REQUEST', message: `未知的共享类型：${String(kind)}` } };
      if (!localId) return { error: { code: 'INVALID_REQUEST', message: '缺少本地条目 id' } };
      return { data: previewLocalItem(lib, kind, localId) };
    } catch (e) {
      return { error: { code: 'INTERNAL', message: (e as Error)?.message || String(e) } };
    }
  });

  ipcMain.handle('team:preview', async (_event, input?: { kind?: unknown; title?: unknown; body?: unknown }) => {
    try {
      const gate = gateError(db);
      if (gate) return gate;
      const kind = input?.kind;
      if (!isTeamItemKind(kind)) return { error: { code: 'INVALID_REQUEST', message: `未知的共享类型：${String(kind)}` } };
      const body = input?.body;
      if (!body || typeof body !== 'object' || Array.isArray(body)) {
        return { error: { code: 'INVALID_REQUEST', message: '共享条目缺少可用的 body（ANS 行可能已损坏）' } };
      }
      return { data: previewTeamBody(kind, typeof input?.title === 'string' ? input.title : '', body as Record<string, unknown>) };
    } catch (e) {
      return { error: { code: 'INTERNAL', message: (e as Error)?.message || String(e) } };
    }
  });

  ipcMain.handle('team:share', async (_event, input?: { kind?: unknown; localId?: unknown }) => {
    try {
      const gate = gateError(db);
      if (gate) return gate;
      const kind = input?.kind;
      const localId = input?.localId;
      if (!isTeamItemKind(kind)) return { error: { code: 'INVALID_REQUEST', message: `未知的共享类型：${String(kind)}` } };
      if (kind === 'project_profile') {
        const profileGate = profileShareGate(db);
        if (profileGate) return profileGate;
      }
      if (typeof localId !== 'string' || !localId) {
        return { error: { code: 'INVALID_REQUEST', message: '缺少要分享的本地条目 id' } };
      }
      const payload = shareItem(lib, kind as TeamItemKind, localId);
      const r = await ansSignedRequest(resolveAnsCreds(settingDb), ITEMS_PATH, { method: 'POST', body: payload });
      if (!r.ok) return await errorFromResponse(r);
      const body = (await r.response?.json()) as { data?: TeamItem } | undefined;
      const item = body?.data;
      recordAudit(db as unknown as AuditDb, {
        actorKind: 'local',
        action: 'team.library.share',
        targetType: 'team_item',
        targetId: item?.id ?? '',
        detail: { kind: payload.kind, title: payload.title },
      });
      return { data: item };
    } catch (e) {
      if (e instanceof TeamLibraryError) return { error: { code: 'NOT_FOUND', message: e.message } };
      return { error: { code: 'INTERNAL', message: (e as Error)?.message || String(e) } };
    }
  });

  ipcMain.handle('team:import', async (_event, input?: { item?: unknown; projectId?: unknown }) => {
    try {
      const gate = gateError(db);
      if (gate) return gate;
      const item = input?.item as TeamItem | undefined;
      if (!item || typeof item !== 'object') {
        return { error: { code: 'INVALID_REQUEST', message: '缺少要导入的共享条目' } };
      }
      if (item.kind === 'project_profile') {
        const profileGate = profileShareGate(db);
        if (profileGate) return profileGate;
      }
      const projectId = typeof input?.projectId === 'string' && input.projectId ? input.projectId : null;
      const result = importItem(lib, item, { projectId });
      recordAudit(db as unknown as AuditDb, {
        actorKind: 'local',
        action: 'team.library.import',
        targetType: 'team_item',
        targetId: item.id ?? '',
        detail: { kind: result.kind, title: item.title ?? '', localId: result.id, target: result.target },
      });
      return { data: result };
    } catch (e) {
      if (e instanceof TeamLibraryError) return { error: { code: 'INVALID_REQUEST', message: e.message } };
      return { error: { code: 'INTERNAL', message: (e as Error)?.message || String(e) } };
    }
  });

  ipcMain.handle('team:delete', async (_event, input?: { id?: unknown }) => {
    try {
      const gate = gateError(db);
      if (gate) return gate;
      const id = input?.id;
      if (typeof id !== 'string' || !id) return { error: { code: 'INVALID_REQUEST', message: '缺少要删除的条目 id' } };
      const r = await ansSignedRequest(resolveAnsCreds(settingDb), `${ITEMS_PATH}/${encodeURIComponent(id)}`, {
        method: 'DELETE',
      });
      if (!r.ok) return await errorFromResponse(r);
      recordAudit(db as unknown as AuditDb, {
        actorKind: 'local',
        action: 'team.library.delete',
        targetType: 'team_item',
        targetId: id,
        detail: {},
      });
      return { data: { id, deleted: true } };
    } catch (e) {
      return { error: { code: 'INTERNAL', message: (e as Error)?.message || String(e) } };
    }
  });

  // ===== zx_20261202_8：团队包（声明式资产包）——新建 / 安装 / 卸载 / 已装登记 =====
  //   与单件共享同属 `team_library` 闸；闸先于任何网络调用（R-35 同一把尺）。
  ipcMain.handle('team:installedBundles', async () => {
    try {
      const gate = gateError(db);
      if (gate) return gate;
      return { data: listInstalledBundles(lib) };
    } catch (e) {
      return { error: { code: 'INTERNAL', message: (e as Error)?.message || String(e) } };
    }
  });

  ipcMain.handle('team:bundleDefaults', async (_event, input?: { positionIds?: unknown }) => {
    try {
      const gate = gateError(db);
      if (gate) return gate;
      const positionIds = Array.isArray(input?.positionIds)
        ? input.positionIds.filter((x): x is string => typeof x === 'string')
        : [];
      return { data: { mcpServers: deriveBundleMcpServers(lib, positionIds) } };
    } catch (e) {
      return { error: { code: 'INTERNAL', message: (e as Error)?.message || String(e) } };
    }
  });

  ipcMain.handle('team:shareBundle', async (_event, input?: unknown) => {
    try {
      const gate = gateError(db);
      if (gate) return gate;
      const o = input && typeof input === 'object' && !Array.isArray(input)
        ? (input as Record<string, unknown>)
        : {};
      // zx_20261203_3：逐步骤角色覆盖（模板 id → 每步岗位名）；形状不合法时按空处理。
      const templateRoles: Record<string, Array<string | null | undefined>> = {};
      if (o.templateRoles && typeof o.templateRoles === 'object' && !Array.isArray(o.templateRoles)) {
        for (const [key, value] of Object.entries(o.templateRoles as Record<string, unknown>)) {
          if (!Array.isArray(value)) continue;
          // 字符串 = 设角色；null = 显式清掉该步角色；其它 = 不改。
          templateRoles[key] = value.map((x) => (typeof x === 'string' ? x : x === null ? null : undefined));
        }
      }
      const built = buildBundle(lib, {
        name: typeof o.name === 'string' ? o.name : '',
        version: typeof o.version === 'string' ? o.version : undefined,
        description: typeof o.description === 'string' ? o.description : undefined,
        minAppVersion: typeof o.minAppVersion === 'string' ? o.minAppVersion : undefined,
        requiresMcpServers: Array.isArray(o.requiresMcpServers)
          ? o.requiresMcpServers.filter((x): x is string => typeof x === 'string')
          : [],
        positionIds: Array.isArray(o.positionIds)
          ? o.positionIds.filter((x): x is string => typeof x === 'string')
          : [],
        templateIds: Array.isArray(o.templateIds)
          ? o.templateIds.filter((x): x is string => typeof x === 'string')
          : [],
        skillIds: Array.isArray(o.skillIds)
          ? o.skillIds.filter((x): x is string => typeof x === 'string')
          : [],
        templateRoles,
      });
      if (!built.ok) return { error: { code: built.code, message: built.message } };
      const payload = {
        kind: 'bundle' as const,
        title: built.value.manifest.name.slice(0, 200),
        body: built.value as unknown as Record<string, unknown>,
      };
      const r = await ansSignedRequest(resolveAnsCreds(settingDb), ITEMS_PATH, { method: 'POST', body: payload });
      if (!r.ok) return await errorFromResponse(r);
      const body = (await r.response?.json()) as { data?: TeamItem } | undefined;
      const item = body?.data;
      recordAudit(db as unknown as AuditDb, {
        actorKind: 'local',
        action: 'team.library.share',
        targetType: 'team_item',
        targetId: item?.id ?? '',
        detail: { kind: 'bundle', title: payload.title },
      });
      return { data: item };
    } catch (e) {
      return { error: { code: 'INTERNAL', message: (e as Error)?.message || String(e) } };
    }
  });

  ipcMain.handle('team:installBundle', async (_event, input?: { item?: unknown; projectId?: unknown }) => {
    try {
      const gate = gateError(db);
      if (gate) return gate;
      const item = input?.item as TeamItem | undefined;
      if (!item || typeof item !== 'object' || item.kind !== 'bundle') {
        return { error: { code: 'INVALID_REQUEST', message: '缺少团队包条目（kind 须为 bundle）' } };
      }
      const sourceNodeId = ensureNodeIdentity(
        db as unknown as Parameters<typeof ensureNodeIdentity>[0],
      ).id;
      // 机器级 known-set：全库项目 `type='mcp'` 名字并集 ∪ ANS 注册表。
      //   ANS 不可读 ⇒ `knownMcp=null`（放行 + 警告），不拿"没查到"冒充"不存在"。
      let projectNames: string[] = [];
      try {
        projectNames = (db
          .prepare("SELECT DISTINCT name FROM wa_deliverables WHERE type = 'mcp'")
          .all() as Array<{ name?: string }>)
          .map((r) => String(r.name ?? ''))
          .filter(Boolean);
      } catch {
        projectNames = [];
      }
      const readAns = async (): Promise<
        { ok: true; servers: Array<{ name: string; status?: string; endpoint?: string }> } | { ok: false; reason: string }
      > => {
        const r = await ansSignedRequest(resolveAnsCreds(settingDb), '/api/v1/mcp/', { timeoutMs: 5000 });
        if (!r.ok) return { ok: false, reason: ansFailureNote(r) };
        const data = (await r.response!.json()) as {
          data?: Array<{ name?: string; status?: string; endpoint?: string }>;
        };
        return {
          ok: true,
          servers: (data.data || [])
            .filter((s) => s.name)
            .map((s) => ({ name: String(s.name), status: s.status, endpoint: s.endpoint })),
        };
      };
      const known = await resolveKnownMcpServers({
        projectNames,
        readAns,
        cacheKey: `bundles|${resolveAnsCreds(settingDb).baseUrl}`,
      });
      const result = installBundle(db as unknown as Parameters<typeof installBundle>[0], {
        body: item.body,
        sourceNodeId,
        remoteItemId: item.id,
        appVersion: app.getVersion(),
        knownMcp: known.ok ? known.names : null,
        projectId: typeof input?.projectId === 'string' ? input.projectId : undefined,
      });
      if (!result.ok) return { error: { code: result.code, message: result.message } };
      recordAudit(db as unknown as AuditDb, {
        actorKind: 'local',
        action: 'team.library.install',
        targetType: 'team_item',
        targetId: item.id ?? '',
        detail: {
          kind: 'bundle',
          title: item.title ?? '',
          installedId: result.installedId,
          components: result.components.length,
        },
      });
      return { data: result };
    } catch (e) {
      return { error: { code: 'INTERNAL', message: (e as Error)?.message || String(e) } };
    }
  });

  ipcMain.handle('team:uninstallBundle', async (_event, input?: { installedId?: unknown }) => {
    try {
      const gate = gateError(db);
      if (gate) return gate;
      const installedId = typeof input?.installedId === 'string' ? input.installedId : '';
      if (!installedId) {
        return { error: { code: 'INVALID_REQUEST', message: '缺少安装记录 id' } };
      }
      const result = uninstallBundle(lib, installedId);
      if (!result.ok) return { error: { code: result.code, message: result.message } };
      recordAudit(db as unknown as AuditDb, {
        actorKind: 'local',
        action: 'team.library.uninstall',
        targetType: 'team_item',
        targetId: installedId,
        detail: { components: result.components.length },
      });
      return { data: result };
    } catch (e) {
      return { error: { code: 'INTERNAL', message: (e as Error)?.message || String(e) } };
    }
  });

  // zx_20261203_3：读所选模板的步骤（供新建弹层逐步骤选角色）；只读、过 Team 闸。
  ipcMain.handle('team:bundleTemplateSteps', async (_event, input?: { templateIds?: unknown }) => {
    try {
      const gate = gateError(db);
      if (gate) return gate;
      const ids = Array.isArray(input?.templateIds)
        ? [...new Set(input.templateIds.filter((x): x is string => typeof x === 'string' && x.trim() !== ''))]
        : [];
      const stmt = db.prepare('SELECT id, name, subtasks FROM wa_task_templates WHERE id = ?');
      const templates: Array<{
        id: string;
        name: string;
        steps: Array<{ title: string; position?: string; dependsOn?: unknown }>;
      }> = [];
      for (const id of ids) {
        const row = stmt.get(id) as { id?: string; name?: string; subtasks?: string } | undefined;
        if (!row?.id) continue;
        let steps: Array<{ title: string; position?: string; dependsOn?: unknown }> = [];
        try {
          const parsed: unknown = JSON.parse(row.subtasks || '[]');
          if (Array.isArray(parsed)) {
            steps = parsed.map((s) => {
              const step = s && typeof s === 'object' && !Array.isArray(s)
                ? (s as Record<string, unknown>)
                : {};
              return {
                title: typeof step.title === 'string' ? step.title : '',
                ...(typeof step.position === 'string' && step.position.trim()
                  ? { position: step.position.trim() }
                  : {}),
                ...(step.dependsOn !== undefined ? { dependsOn: step.dependsOn } : {}),
              };
            });
          }
        } catch {
          steps = [];
        }
        templates.push({ id: row.id, name: String(row.name ?? ''), steps });
      }
      return { data: { templates } };
    } catch (e) {
      return { error: { code: 'INTERNAL', message: (e as Error)?.message || String(e) } };
    }
  });

  console.log('[IPC] Team library handlers registered');
}
