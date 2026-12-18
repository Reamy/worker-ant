/**
 * zx_20261017_1 批六（维特根斯坦·意义即使用）: **团队共享库**——一屏可分享。
 * zx_20261021_3 批三: 第四栏「领域包」（列由 `TEAM_ITEM_KINDS` 派生，不在此手抄类目）。
 *   导入领域包**只是落一份资产**，须到项目详情「领域包」页签显式启用才会注入。
 * zx_20261022_3 批八: 第五栏「项目画像」（同上派生）。导入画像须**先选目标项目**；
 *   导入后**默认不启用**，到该项目「项目知识包」卡启用后才注入。同名画像不覆盖（跳过/冲突如实上屏）。
 *
 * 每栏两段：
 *   · 「团队已共享」——远端条目（ANS 一次取回，界面按 kind 分栏）；**导入**按钮落到本地对应表。
 *   · 「本机可分享」——本机候选；**分享**按钮才上传（R-36：列表加载不写，不静默上传）。
 *
 * ⚠ 锁定档位：main 回 `TEAM_REQUIRED` ⇒ 整页只显示升级提示（与审计视图/协同面板同形），
 *   不显示空栏冒充"共享库里什么都没有"。
 * ⚠ ANS 读不到 ⇒ 远端栏如实带原因（`payload.error`）；候选照常可用（分享会因此失败并说明）。
 * ⚠ 上限（标题/载荷/单节点条数）只在 ANS 判——此处只把 ANS 的拒因原文上屏。
 * ⚠ 删除只在**本机分享的**行上出现（`source_node_id === localNodeId`）。
 */
import { PageHeader } from '../components/ui';
import { useEffect, useState } from 'react';
import {
  BookOpen, Download, Eye, Package, Plus, RefreshCw, Share2, ShieldCheck, Trash2, Upload, UserRound,
} from 'lucide-react';
import {
  positions as positionsApi,
  projects as projectsApi,
  team as teamApi, IpcError, type TeamItem, type TeamItemsPayload, type LocalTeamItem,
  type InstalledBundleRow, type ShareBundleInput,
} from '../lib/ipc';
import { confirmDialog } from '../lib/dialog';
import { useLiveQuery } from '../lib/useLiveQuery';
import { FreshnessPill } from '../components/FreshnessPill';
import TeamItemPreview, { type PreviewView } from '../components/TeamItemPreview';
import BundleCreateDialog from '../components/BundleCreateDialog';
import {
  TEAM_ITEM_KINDS, TEAM_ITEM_KIND_LABEL, type TeamItemKind,
} from '../../../../../packages/shared-types/src/team.js';

type LoadState =
  | { locked: true; message: string }
  | { locked: false; payload: TeamItemsPayload };

function localCandidatesOf(payload: TeamItemsPayload, kind: TeamItemKind): LocalTeamItem[] {
  if (kind === 'template') return payload.local.templates;
  if (kind === 'memory') return payload.local.memories;
  if (kind === 'domain_pack') return payload.local.domainPacks;
  if (kind === 'project_profile') return payload.local.profiles;
  // zx_20261115_4 M7「墙」：岗位是团队资产——四段 + 已采纳经验可共享，导入落待审候选。
  if (kind === 'position') return payload.local.positions;
  // zx_20261218_10：技能列——本机已批准技能（项目/全局）。
  if (kind === 'skill') return payload.local.skills;
  // zx_20261202_8：团队包走专用栏（新建入口），本机候选槽 v1 恒空——不落到成果兜底。
  if (kind === 'bundle') return payload.local.bundles;
  return payload.local.deliverables;
}

function formatWhen(iso: string): string {
  if (!iso) return '';
  return iso.length > 16 ? iso.slice(0, 16).replace('T', ' ') : iso;
}

interface ColumnProps {
  kind: TeamItemKind;
  payload: TeamItemsPayload;
  busy: string | null;
  onShare: (kind: TeamItemKind, localId: string) => void;
  onImport: (item: TeamItem) => void;
  onDelete: (item: TeamItem) => void;
  onPreview: (kind: TeamItemKind, localId: string) => void;
  onPreviewRemote: (item: TeamItem) => void;
}

function KindColumn({ kind, payload, busy, onShare, onImport, onDelete, onPreview, onPreviewRemote }: ColumnProps) {
  const remote = payload.remote
    .filter((it) => it.kind === kind)
    .sort((a, b) => (b.created_at || '').localeCompare(a.created_at || ''));
  const local = localCandidatesOf(payload, kind);
  const label = TEAM_ITEM_KIND_LABEL[kind];

  return (
    <section className="rounded-control border border-line bg-surface flex flex-col min-h-[280px]">
      <header className="px-3 py-2 border-b border-line flex items-center justify-between">
        <span className="text-sm font-semibold text-ink">{label}</span>
        <span className="text-mini text-ink-mute">已共享 {remote.length}</span>
      </header>

      <div className="px-3 py-2 border-b border-line flex-1">
        {remote.length === 0 ? (
          <div className="text-xs text-ink-mute py-6 text-center">
            {payload.error ? '远端暂不可读，无法确认共享情况。' : `还没有人分享${label}。`}
          </div>
        ) : (
          <ul className="space-y-2 max-h-[320px] overflow-y-auto">
            {remote.map((item) => {
              const mine = item.source_node_id === payload.localNodeId;
              const key = `import:${item.id}`;
              return (
                <li key={item.id} className="rounded border border-line px-2 py-1.5">
                  <div className="text-sm text-ink break-words">{item.title || '(无标题)'}</div>
                  <div className="mt-1 flex items-center justify-between gap-2">
                    <span className="text-micro text-ink-mute">
                      {mine ? '本机分享' : `来自 ${item.source_node_id.slice(0, 8)}`}
                      {item.created_at ? ` · ${formatWhen(item.created_at)}` : ''}
                    </span>
                    <span className="flex items-center gap-1">
                      <button
                        onClick={() => onPreviewRemote(item)}
                        disabled={busy !== null}
                        className="flex items-center gap-1 text-mini px-2 py-1 rounded bg-paper text-ink-soft hover:bg-paper disabled:opacity-50"
                        title={`查看${label}内容（只读）`}
                      >
                        <Eye className="w-3 h-3" />查看
                      </button>
                      <button
                        onClick={() => onImport(item)}
                        disabled={busy !== null}
                        className="flex items-center gap-1 text-mini px-2 py-1 rounded bg-ok-soft text-ok hover:bg-ok-soft disabled:opacity-50"
                        title={`导入到本地${label}表`}
                      >
                        <Download className="w-3 h-3" />导入
                      </button>
                      {mine && (
                        <button aria-label="从团队共享库删除（其他节点将不再看到）"
                          onClick={() => onDelete(item)}
                          disabled={busy !== null}
                          className="flex items-center gap-1 text-mini px-2 py-1 rounded bg-bad-soft text-bad hover:bg-bad-soft disabled:opacity-50"
                          title="从团队共享库删除（其他节点将不再看到）"
                        >
                          <Trash2 className="w-3 h-3" />
                        </button>
                      )}
                    </span>
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </div>

      <div className="px-3 py-2">
        <div className="text-mini text-ink-mute mb-1">
          本机可分享（{local.length}{payload.local.truncated ? '+' : ''}）
        </div>
        {local.length === 0 ? (
          <div className="text-xs text-ink-mute py-2">本机还没有可分享的{label}。</div>
        ) : (
          <ul className="space-y-1 max-h-[220px] overflow-y-auto">
            {local.map((row) => (
              <li key={`${kind}:${row.localId}`} className="flex items-center justify-between gap-2 py-0.5">
                <span className="min-w-0">
                  <span className="text-xs text-ink-soft block truncate" title={row.title}>{row.title}</span>
                  {row.subtitle && <span className="text-micro text-ink-mute block truncate">{row.subtitle}</span>}
                </span>
                <span className="flex items-center gap-1 shrink-0">
                  <button
                    onClick={() => onPreview(kind, row.localId)}
                    disabled={busy !== null}
                    className="flex items-center gap-1 text-mini px-2 py-1 rounded bg-paper text-ink-soft hover:bg-paper disabled:opacity-50"
                    title={`查看${label}内容（只读，与分享载荷同源）`}
                  >
                    <Eye className="w-3 h-3" />查看
                  </button>
                  <button
                    onClick={() => onShare(kind, row.localId)}
                    disabled={busy !== null}
                    className="flex items-center gap-1 text-mini px-2 py-1 rounded bg-accent-soft text-accent hover:bg-accent-soft disabled:opacity-50"
                  >
                    <Share2 className="w-3 h-3" />分享
                  </button>
                </span>
              </li>
            ))}
          </ul>
        )}
      </div>
    </section>
  );
}

interface BundleColumnProps {
  payload: TeamItemsPayload;
  busy: string | null;
  installed: InstalledBundleRow[];
  onInstall: (item: TeamItem) => void;
  onUninstall: (row: InstalledBundleRow) => void;
  onEnablePositions: (row: InstalledBundleRow) => void;
  onDelete: (item: TeamItem) => void;
  onPreviewRemote: (item: TeamItem) => void;
  onCreate: () => void;
}

/** zx_20261202_8：团队包专用栏——远端「安装/预览/删除」+ 本机「新建/已装登记」。 */
function BundleColumn({
  payload, busy, installed, onInstall, onUninstall, onEnablePositions, onDelete, onPreviewRemote, onCreate,
}: BundleColumnProps) {
  const remote = payload.remote
    .filter((it) => it.kind === 'bundle')
    .sort((a, b) => (b.created_at || '').localeCompare(a.created_at || ''));
  const installedIds = new Set(installed.map((r) => r.manifestId));

  return (
    <section className="rounded-control border border-line bg-surface flex flex-col min-h-[280px]">
      <header className="px-3 py-2 border-b border-line flex items-center justify-between">
        <span className="text-sm font-semibold text-ink flex items-center gap-1">
          <Package className="w-3.5 h-3.5" />团队包
        </span>
        <span className="text-mini text-ink-mute">已共享 {remote.length}</span>
      </header>

      <div className="px-3 py-2 border-b border-line flex-1">
        {remote.length === 0 ? (
          <div className="text-xs text-ink-mute py-6 text-center">
            {payload.error ? '远端暂不可读，无法确认共享情况。' : '还没有人分享团队包。'}
          </div>
        ) : (
          <ul className="space-y-2 max-h-[320px] overflow-y-auto">
            {remote.map((item) => {
              const mine = item.source_node_id === payload.localNodeId;
              const manifestRaw = item.body?.manifest;
              const manifestId = manifestRaw && typeof manifestRaw === 'object' && !Array.isArray(manifestRaw)
                ? String((manifestRaw as Record<string, unknown>).id ?? '')
                : '';
              const already = manifestId !== '' && installedIds.has(manifestId);
              return (
                <li key={item.id} className="rounded border border-line px-2 py-1.5">
                  <div className="text-sm text-ink break-words">{item.title || '(无标题)'}</div>
                  <div className="mt-1 flex items-center justify-between gap-2">
                    <span className="text-micro text-ink-mute">
                      {mine ? '本机分享' : `来自 ${item.source_node_id.slice(0, 8)}`}
                      {item.created_at ? ` · ${formatWhen(item.created_at)}` : ''}
                    </span>
                    <span className="flex items-center gap-1">
                      <button
                        onClick={() => onPreviewRemote(item)}
                        disabled={busy !== null}
                        className="flex items-center gap-1 text-mini px-2 py-1 rounded bg-paper text-ink-soft hover:bg-paper disabled:opacity-50"
                        title="查看团队包内容（只读）"
                      >
                        <Eye className="w-3 h-3" />查看
                      </button>
                      <button
                        onClick={() => onInstall(item)}
                        disabled={busy !== null || already}
                        className="flex items-center gap-1 text-mini px-2 py-1 rounded bg-ok-soft text-ok hover:bg-ok-soft disabled:opacity-50"
                        title={already ? '已安装该团队包' : '原子导入全部组件'}
                      >
                        <Download className="w-3 h-3" />{already ? '已装' : '安装'}
                      </button>
                      {mine && (
                        <button
                          aria-label="从团队共享库删除（其他节点将不再看到）"
                          onClick={() => onDelete(item)}
                          disabled={busy !== null}
                          className="flex items-center gap-1 text-mini px-2 py-1 rounded bg-bad-soft text-bad hover:bg-bad-soft disabled:opacity-50"
                          title="从团队共享库删除（其他节点将不再看到）"
                        >
                          <Trash2 className="w-3 h-3" />
                        </button>
                      )}
                    </span>
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </div>

      <div className="px-3 py-2 space-y-2">
        <button
          onClick={onCreate}
          disabled={busy !== null}
          className="w-full flex items-center justify-center gap-1 text-xs px-2 py-1.5 rounded bg-accent-soft text-accent hover:bg-accent-soft disabled:opacity-50"
        >
          <Plus className="w-3 h-3" />新建团队包…
        </button>
        <div>
          <div className="text-mini text-ink-mute mb-1">已安装（{installed.length}）</div>
          {installed.length === 0 ? (
            <div className="text-xs text-ink-mute py-1">本机还没有安装团队包。</div>
          ) : (
            <ul className="space-y-1 max-h-[180px] overflow-y-auto">
              {installed.map((row) => (
                <li key={row.id} className="flex items-center justify-between gap-2 py-0.5">
                  <span className="min-w-0">
                    <span className="text-xs text-ink-soft block truncate" title={row.name}>{row.name}</span>
                    <span className="text-micro text-ink-mute block truncate">
                      v{row.version} · {row.components.length} 个组件
                    </span>
                  </span>
                  <span className="flex items-center gap-1 shrink-0">
                    <button
                      onClick={() => onEnablePositions(row)}
                      disabled={busy !== null}
                      className="text-mini px-2 py-1 rounded bg-paper text-ink-soft hover:bg-paper disabled:opacity-50"
                      title="把本包岗位启用进页面上方所选项目（角色才会生效）"
                    >
                      启用岗位
                    </button>
                    <button
                      onClick={() => onUninstall(row)}
                      disabled={busy !== null}
                      className="text-mini px-2 py-1 rounded bg-bad-soft text-bad hover:bg-bad-soft disabled:opacity-50"
                      title="解除安装登记（组件保留）"
                    >
                      卸载
                    </button>
                  </span>
                </li>
              ))}
            </ul>
          )}
          {installed.length > 0 && (
            <p className="text-micro text-ink-mute mt-1">
              岗位需启用进项目后，团队工作流的角色才会生效（导入 ≠ 启用）。
            </p>
          )}
        </div>
      </div>
    </section>
  );
}

export default function TeamLibraryPage() {
  const [busy, setBusy] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [actionNote, setActionNote] = useState<string | null>(null);
  // 画像导入的落点：目标项目 id（默认第一个项目；读不到列表时留空并在导入时如实拦下）。
  const [targetProjectId, setTargetProjectId] = useState('');
  const [projectOptions, setProjectOptions] = useState<Array<{ id: string; name: string }>>([]);
  // zx_20261113_5 M2「见」：只读预览（本机候选与远端条目共用同一个弹层/同一份映射）。
  const [preview, setPreview] = useState<PreviewView | null>(null);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [previewError, setPreviewError] = useState<string | null>(null);
  // zx_20261202_8：团队包——新建弹层 + 本机已装登记。
  const [createOpen, setCreateOpen] = useState(false);
  const installedQ = useLiveQuery<InstalledBundleRow[]>(async () => teamApi.installedBundles(), []);

  useEffect(() => {
    void projectsApi.list().then((rows) => {
      const opts = rows
        .map((r) => ({ id: String(r.id ?? ''), name: String(r.name ?? r.id ?? '') }))
        .filter((o) => o.id);
      setProjectOptions(opts);
      setTargetProjectId((cur) => cur || opts[0]?.id || '');
    }).catch(() => { /* 读不到项目列表 ⇒ 画像导入前会如实提示，不静默挑一个 */ });
  }, []);

  const q = useLiveQuery<LoadState>(async () => {
    try {
      const payload = await teamApi.items();
      return { locked: false, payload };
    } catch (e) {
      if (e instanceof IpcError && e.code === 'TEAM_REQUIRED') return { locked: true, message: e.message };
      throw e;
    }
  }, []);

  async function run(key: string, fn: () => Promise<string>): Promise<void> {
    setBusy(key);
    setActionError(null);
    setActionNote(null);
    try {
      setActionNote(await fn());
      await q.reload();
    } catch (e) {
      setActionError((e as Error).message);
    } finally {
      setBusy(null);
    }
  }

  function handleShare(kind: TeamItemKind, localId: string): void {
    void run(`share:${kind}:${localId}`, async () => {
      const item = await teamApi.share(kind, localId);
      return `已分享：${item.title || '(无标题)'}`;
    });
  }

  function handleImport(item: TeamItem): void {
    if (item.kind === 'project_profile' && !targetProjectId) {
      setActionNote(null);
      setActionError('导入项目画像前，请先在页面上方选择目标项目。');
      return;
    }
    if (item.kind === 'skill' && !targetProjectId) {
      setActionNote(null);
      setActionError('导入技能前，请先在页面上方选择目标项目（技能会落为该项目的待审批草案）。');
      return;
    }
    void run(`import:${item.id}`, async () => {
      const result = await teamApi.importItem(
        item,
        item.kind === 'project_profile' || item.kind === 'skill' ? targetProjectId : null,
      );
      if (result.kind === 'domain_pack') {
        // 导入≠启用：不点明这一点，用户会以为"导入完就在用了"。
        return `已导入领域包（尚未启用）：${item.title || '(无标题)'}——到项目详情「领域包」页签启用后才会注入上下文。`;
      }
      if (result.kind === 'project_profile') {
        // 同上：导入画像默认不启用，且**不覆盖**目标项目已有画像（同名即跳过/冲突）。
        const target = projectOptions.find((o) => o.id === result.id)?.name || result.id;
        return `已导入项目画像到「${target}」（默认未启用）：${item.title || '(无标题)'}——到该项目「项目知识包」卡启用后才会注入。`;
      }
      if (result.kind === 'skill') {
        const target = projectOptions.find((o) => o.id === targetProjectId)?.name || targetProjectId;
        return `已导入技能到「${target}」待审批草案（未批准不可调用）：${item.title || '(无标题)'}——到「技能」页批准后生效。`;
      }
      return `已导入到本地（${result.target}）：${item.title || '(无标题)'}`;
    });
  }

  async function handleDelete(item: TeamItem): Promise<void> {
    if (!(await confirmDialog({ title: '从团队共享库删除', danger: true, confirmText: '删除', body: `「${item.title || '(无标题)'}」删除后其他节点将不再看到它。` }))) return;
    void run(`delete:${item.id}`, async () => {
      await teamApi.remove(item.id);
      return `已删除：${item.title || '(无标题)'}`;
    });
  }

  function handleInstallBundle(item: TeamItem): void {
    void run(`install:${item.id}`, async () => {
      const r = await teamApi.installBundle(item, targetProjectId || null);
      await installedQ.reload();
      const warn = r.warnings.length > 0 ? `；${r.warnings.join('；')}` : '';
      return `已安装：${item.title || '(无标题)'}（${r.components.length} 个组件${warn}）`;
    });
  }

  async function handleUninstallBundle(row: InstalledBundleRow): Promise<void> {
    if (!(await confirmDialog({
      title: '卸载团队包',
      danger: true,
      confirmText: '卸载',
      body: `「${row.name}」将解除安装登记；已导入的岗位/模板会保留。`,
    }))) return;
    void run(`uninstall:${row.id}`, async () => {
      const r = await teamApi.uninstallBundle(row.id);
      await installedQ.reload();
      return `已卸载：${row.name}——${r.note}`;
    });
  }

  async function handleEnablePositions(row: InstalledBundleRow): Promise<void> {
    const positionIds = row.components.filter((c) => c.kind === 'position').map((c) => c.id);
    if (positionIds.length === 0) {
      setActionError('这个团队包没有岗位组件。');
      return;
    }
    if (!targetProjectId) {
      setActionError('请先在页面上方选择目标项目。');
      return;
    }
    void run(`enable:${row.id}`, async () => {
      let okCount = 0;
      const failed: string[] = [];
      for (const id of positionIds) {
        try {
          await positionsApi.projectToggle(id, targetProjectId, true);
          okCount += 1;
        } catch (e) {
          failed.push(`${id.slice(0, 8)}：${(e as Error).message}`);
        }
      }
      const target = projectOptions.find((o) => o.id === targetProjectId)?.name || targetProjectId;
      return `已把 ${okCount}/${positionIds.length} 个岗位启用进「${target}」${failed.length > 0 ? `；失败：${failed.join('；')}` : ''}`;
    });
  }

  async function handleCreateBundle(input: ShareBundleInput): Promise<void> {
    setBusy('bundle:create');
    setActionError(null);
    setActionNote(null);
    try {
      const item = await teamApi.shareBundle(input);
      setActionNote(`已分享团队包：${item.title || input.name}`);
      await q.reload();
    } finally {
      setBusy(null);
    }
  }

  function openPreview(kind: TeamItemKind, localId: string): void {
    setPreview(null);
    setPreviewError(null);
    setPreviewLoading(true);
    void teamApi.localPreview(kind, localId)
      .then((v) => setPreview({ title: v.title, rows: v.rows, sections: v.sections, note: v.note }))
      .catch((e) => setPreviewError((e as Error).message))
      .finally(() => setPreviewLoading(false));
  }

  function openRemotePreview(item: TeamItem): void {
    setPreview(null);
    setPreviewError(null);
    setPreviewLoading(true);
    void teamApi.preview(item.kind, item.title || '', item.body)
      .then((v) => setPreview({ title: item.title || v.title, rows: v.rows, sections: v.sections, note: v.note }))
      .catch((e) => setPreviewError((e as Error).message))
      .finally(() => setPreviewLoading(false));
  }

  if (q.loading && q.data == null) {
    return <div className="flex justify-center py-12"><div className="animate-spin h-8 w-8 border-2 border-accent border-t-transparent rounded-full" /></div>;
  }

  const locked = q.data?.locked === true;
  const payload = q.data?.locked === false ? q.data.payload : null;

  return (
    <div>
      <div className="flex items-center justify-between mb-4">
        <div>
          <PageHeader eyebrow="协同" title={<><BookOpen className="w-5 h-5" />团队共享库</>} claim="多台工蚁共享的那一层：模板、记忆、成果元数据、岗位、技能按节点同步，别处也能用。" />
          <p className="text-mini text-ink-mute mt-0.5">
            跨节点共享模板、记忆、成果元数据、领域包、项目画像、岗位与技能——成果只元数据、不传文件；每一项都由你显式点击才上传。
          </p>
        </div>
        <div className="flex items-center gap-2">
          <FreshnessPill q={q} />
          <button aria-label="刷新" onClick={() => void q.reload()} className="p-2 hover:bg-paper rounded-control" title="刷新">
            <RefreshCw className="w-4 h-4" />
          </button>
        </div>
      </div>

      {locked ? (
        <div className="rounded-control border border-accent/25 bg-accent-soft px-4 py-3">
          <div className="flex items-center gap-2 text-sm font-medium text-accent mb-1">
            <ShieldCheck className="w-4 h-4" />「团队共享库」属于团队版能力
          </div>
          <div className="text-xs text-accent">{q.data?.locked ? q.data.message : ''}</div>
        </div>
      ) : (
        <>
          {q.error && (
            <div className="mb-4 rounded-control border border-bad/30 bg-bad-soft px-3 py-2 text-xs text-bad">
              读取共享库失败：{q.error}
            </div>
          )}
          {payload?.error && (
            <div className="mb-4 rounded-control border border-warn/30 bg-warn-soft px-3 py-2 text-xs text-warn">
              远端共享库暂不可读：{payload.error}（本机候选仍可查看，分享会失败并如实说明原因）
            </div>
          )}
          {actionError && (
            <div className="mb-4 rounded-control border border-bad/30 bg-bad-soft px-3 py-2 text-xs text-bad">
              {actionError}
            </div>
          )}
          {actionNote && (
            <div className="mb-4 rounded-control border border-ok/30 bg-ok-soft px-3 py-2 text-xs text-ok">
              {actionNote}
            </div>
          )}
          {payload && payload.total > payload.remote.length && (
            <div className="mb-3 text-mini text-ink-mute flex items-center gap-1">
              <Upload className="w-3 h-3" />
              仅显示最近 {payload.remote.length} 条（共 {payload.total} 条）。
            </div>
          )}

          {payload && (
            <div className="mb-3 flex flex-wrap items-center gap-2 text-xs text-ink-soft">
              <UserRound className="w-3.5 h-3.5 text-accent" />
              <span>项目画像/技能导入到：</span>
              <select
                value={targetProjectId}
                onChange={(e) => setTargetProjectId(e.target.value)}
                disabled={busy !== null}
                className="text-xs px-1.5 py-1 rounded border text-ink-soft bg-surface disabled:opacity-50"
              >
                {projectOptions.length === 0 && <option value="">(读不到项目列表)</option>}
                {projectOptions.map((o) => (
                  <option key={o.id} value={o.id}>{o.name}</option>
                ))}
              </select>
              <span className="text-micro text-ink-mute">
                导入的画像默认不启用、技能落待审批草案；目标项目已有画像时不覆盖（同名跳过或记冲突，原样上屏）。
              </span>
            </div>
          )}

          {payload && (
            <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-5 gap-3 sm:gap-4">
              {TEAM_ITEM_KINDS.map((kind) => (
                kind === 'bundle' ? (
                  <BundleColumn
                    key={kind}
                    payload={payload}
                    busy={busy}
                    installed={installedQ.data ?? []}
                    onInstall={handleInstallBundle}
                    onUninstall={(row) => void handleUninstallBundle(row)}
                    onEnablePositions={(row) => void handleEnablePositions(row)}
                    onDelete={handleDelete}
                    onPreviewRemote={openRemotePreview}
                    onCreate={() => setCreateOpen(true)}
                  />
                ) : (
                  <KindColumn
                    key={kind}
                    kind={kind}
                    payload={payload}
                    busy={busy}
                    onShare={handleShare}
                    onImport={handleImport}
                    onDelete={handleDelete}
                    onPreview={openPreview}
                    onPreviewRemote={openRemotePreview}
                  />
                )
              ))}
            </div>
          )}
        </>
      )}

      {(preview || previewLoading || previewError) && (
        <TeamItemPreview
          view={preview}
          loading={previewLoading}
          error={previewError}
          onClose={() => {
            setPreview(null);
            setPreviewError(null);
            setPreviewLoading(false);
          }}
        />
      )}

      {createOpen && payload && (
        <BundleCreateDialog
          positions={payload.local.positions}
          templates={payload.local.templates}
          skills={payload.local.skills}
          busy={busy !== null}
          onClose={() => setCreateOpen(false)}
          onSubmit={handleCreateBundle}
        />
      )}
    </div>
  );
}
