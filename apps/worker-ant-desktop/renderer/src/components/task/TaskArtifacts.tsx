/**
 * zx_20261107_1 B9（庄子·庖丁解牛）：产出物块。
 *
 * 从 TaskDetailPage 抽出——树由 main 侧零依赖纯函数 `buildDeliverableTree` 建（两条规则见该模块头注释），
 * 本组件只负责"摆"：**这是摆法不是筛选**，展平后逐条与改前相等（件数不变、不重不漏，由 rr 【UI】束④钉住）。
 * 折叠状态是块内私有（默认折叠），条数、分页与跳转判据仍由页面给。
 */
import { useState, type ReactNode } from 'react';
import { ChevronRight, Package as PackageIcon, Star, Folder, Eye, History } from 'lucide-react';
import { buildDeliverableTree, type DeliverableTreeChild } from '../../../../src/main/core/deliverable-tree.js';
import { isPreviewType } from '../../../../src/main/core/deliverable-types.js';
import { DELIVERABLE_STATUS_LABEL } from '../../lib/deliverable-view';
import { statusText } from '../../lib/status-view';

/** 与任务页的 `DelivItem` 同形；组件不反向依赖页面类型。 */
export interface TaskArtifactItem {
  id: string;
  name: string;
  type: string;
  status: string;
  file_path?: string;
  created_at: string;
  is_primary?: number;
  acceptance_verified?: number;
  owner_task_id?: string | null;
  owner_task_title?: string | null;
  other_writers?: Array<{ id: string; title: string }>;
}

/** zx_20261115_3 M2「归」：贡献账条目——本任务树写过、登记不在本树内的文件。 */
export interface ClaimedArtifactItem {
  path: string | null;
  name: string;
  ownerTaskId: string | null;
  claimedByTaskId: string | null;
  deliverableId: string | null;
  exists: boolean;
}

export default function TaskArtifacts({
  currentTaskId,
  items,
  total,
  exhausted,
  moreBusy,
  showAcceptance,
  drawerEnabled,
  claimed,
  note,
  onBackfill,
  backfillBusy,
  onLoadMore,
  onPreview,
  onOpenDrawer,
  onNavigateTask,
}: {
  currentTaskId: string;
  items: TaskArtifactItem[];
  total: number;
  exhausted: boolean;
  moreBusy: boolean;
  showAcceptance: boolean;
  drawerEnabled: boolean;
  /** zx_20261115_3 M2：贡献账（归属不在本树内的写作账文件）。 */
  claimed?: ClaimedArtifactItem[];
  /** zx_20261115_3 M2：0 产出时的人话解释（不是"没有产出"/不是"读不到"）。 */
  note?: string;
  /** 一键把写作账里"尚无登记行"的文件补登记为本任务产出物。 */
  onBackfill?: () => void;
  backfillBusy?: boolean;
  onLoadMore: () => void;
  onPreview: (d: TaskArtifactItem) => void;
  onOpenDrawer: (id: string) => void;
  onNavigateTask: (id: string) => void;
}) {
  // zx_20261211_5 S3（治 T9）：有产出时默认展开——目录树本就没有二级折叠，展开即全显，不新增折叠。
  const [open, setOpen] = useState(true);
  const claims = claimed ?? [];
  const claimable = claims.some((c) => !c.deliverableId);
  // 主要成果条数（is_primary=1）：区头显式写「主要成果 M 条」，不让星标图标自身替代计数。
  const primaryCount = items.filter((d) => d.is_primary === 1).length;
  // 0 条归属 + 0 条贡献 + 无解释 ⇒ 整块不出现；有任何一项都出（"写了文件却 0 产出"正是本轮要治的沉默）。
  if (items.length === 0 && claims.length === 0 && !note) return null;

  const tree = buildDeliverableTree(items);

  // 叶子行：类型 / ★主要成果 / 子任务归属 / ✓已验收 / 另有写过 / status / 预览 / 版本流抽屉。
  // 目录树与「无盘上路径」桶共用这一行，避免两处各写一份迟早分叉（本仓 G8 老病）。
  // 标题仍是 `d.name`，不是 basename：真库多条的 `name` 是人写标题，换 basename 会丢掉可读名。
  const row = (d: TaskArtifactItem, depth: number) => (
    <div key={d.id} className="flex items-center justify-between text-sm py-1 px-2 hover:bg-paper rounded" style={{ paddingLeft: `${8 + depth * 14}px` }}>
      <span className="flex items-center gap-2 min-w-0">
        <span className="text-xs font-mono text-ink-mute shrink-0">{d.type}</span>
        {d.is_primary === 1 && <span title="主要成果" className="shrink-0"><Star className="w-3.5 h-3.5 text-warn fill-warn" /></span>}
        <span className="truncate" title={d.file_path || undefined}>{d.name}</span>
        {d.owner_task_id && d.owner_task_id !== currentTaskId && (
          <button type="button" onClick={() => onNavigateTask(d.owner_task_id!)}
            title={`来自子任务：${d.owner_task_title || '未知任务'}（点击跳转）`}
            className="shrink-0 text-micro px-1.5 py-0.5 rounded-full bg-ok-soft text-ok hover:bg-ok-soft">
            子任务 {d.owner_task_title || '未知任务'}
          </button>
        )}
        {showAcceptance && d.acceptance_verified === 1 && (
          <span title="该成果已通过验收核验（doc/code 级如实）" className="shrink-0 text-micro px-1.5 py-0.5 rounded-full bg-ok-soft text-ok font-medium">✓已验收</span>
        )}
        {!!d.other_writers?.length && (
          <span className="shrink-0 text-micro text-ink-mute" title={d.other_writers.map((w) => `${w.title}（${w.id}）`).join('\n')}>
            另有 {d.other_writers.map((w) => w.title).join('、')} 写过
          </span>
        )}
      </span>
      <span className="flex items-center gap-1 shrink-0">
        <span className={`text-xs px-1.5 py-0.5 rounded-full ${d.status === 'running' ? 'bg-ok-soft text-ok' : 'bg-paper'}`}>
          {statusText(DELIVERABLE_STATUS_LABEL, d.status)}
        </span>
        {isPreviewType(d.type) && <button aria-label="预览" onClick={() => onPreview(d)} title="预览" className="p-0.5 hover:bg-accent-soft rounded"><Eye className="w-3.5 h-3.5 text-accent" /></button>}
        {isPreviewType(d.type) && drawerEnabled && <button aria-label="版本流详情(抽屉)" onClick={() => onOpenDrawer(d.id)} title="版本流详情(抽屉)" className="p-0.5 hover:bg-warn-soft rounded"><History className="w-3.5 h-3.5 text-warn" /></button>}
      </span>
    </div>
  );

  const renderTree = (children: DeliverableTreeChild<TaskArtifactItem>[], depth: number): ReactNode =>
    children.map((c) => c.kind === 'dir' ? (
      <div key={`dir:${c.name}`}>
        <div className="flex items-center gap-1.5 text-sm py-1 px-2 text-ink-soft" style={{ paddingLeft: `${8 + depth * 14}px` }}>
          <Folder className="w-3.5 h-3.5 text-warn shrink-0" />
          <span className="font-medium truncate" title={c.name}>{c.name}</span>
          <span className="text-micro text-ink-mute shrink-0">{c.count} 件</span>
        </div>
        {renderTree(c.children, depth + 1)}
      </div>
    ) : row(c.item, depth));

  return (
    <div className="bg-surface rounded-control border p-4">
      <button type="button" onClick={() => setOpen((v) => !v)} className="w-full text-left font-medium text-sm flex items-center gap-1">
        <ChevronRight className={`w-4 h-4 text-ink-mute shrink-0 transition-transform ${open ? 'rotate-90' : ''}`} />
        <PackageIcon className="w-4 h-4 text-accent shrink-0" />产出物
        {/* 计数取服务端全量口径（`total`）——印 `items.length` 会把"这一批"说成"一共就这些"，与「加载更多」自相矛盾。 */}
        <span className="text-micro font-normal text-ink-mute">本任务（含子任务）{total} 条</span>
        {primaryCount > 0 && (
          <span className="text-micro font-normal text-accent">主要成果 {primaryCount} 条</span>
        )}
        {claims.length > 0 && (
          <span title="本任务树写过、但登记不在本任务树内的文件（归属不被后写者夺，见「参与产出」）"
            className="text-micro font-normal px-1.5 py-0.5 rounded-full bg-accent-soft text-accent border border-accent/30">参与产出 {claims.length}</span>
        )}
      </button>
      {open && <div className="mt-2">
        {note && <p className="text-mini text-warn bg-warn-soft/60 border border-warn/30 rounded px-2 py-1 mb-2">{note}</p>}
        {tree.commonPrefix.length > 0 && <p className="text-micro text-ink-mute px-2 mb-1">相对根：{tree.commonPrefix.join('/')}/</p>}
        {renderTree(tree.root, 0)}
        {/* 没有盘上路径的件如实单列，不塞进任何假目录（塞了就是编造"它在哪"） */}
        {tree.noPath.length > 0 && (
          <div className="mt-2 pt-2 border-t border-line">
            <p className="text-micro text-ink-mute px-2">（无盘上路径 · {tree.noPath.length} 条）</p>
            {tree.noPath.map((d) => row(d, 0))}
          </div>
        )}
        {claims.length > 0 && (
          <div className="mt-2 pt-2 border-t border-line">
            <div className="flex items-center justify-between gap-2 px-2">
              <p className="text-micro text-ink-mute">
                参与产出 · {claims.length} 条（本任务树写过；<span className="text-ink-mute">归属不夺</span>，登记在其他任务名下的会注明）
              </p>
              {claimable && onBackfill && (
                <button type="button" onClick={onBackfill} disabled={backfillBusy}
                  title="把本任务写过、但工程内尚无登记行的文件登记为本任务产出物（上限 20，幂等）"
                  className="shrink-0 text-micro px-2 py-0.5 rounded border border-accent/30 text-accent hover:bg-accent-soft disabled:opacity-50">
                  {backfillBusy ? '补齐中…' : '补齐本任务文件账'}
                </button>
              )}
            </div>
            {claims.map((c, i) => (
              <div key={`${c.path ?? c.name}:${i}`} className="flex items-center justify-between text-sm py-1 px-2 hover:bg-paper rounded">
                <span className="flex items-center gap-2 min-w-0">
                  <span className="text-xs font-mono text-ink-mute shrink-0">文件</span>
                  <span className={`truncate ${c.exists ? '' : 'text-ink-mute line-through'}`} title={c.path || undefined}>{c.name}</span>
                  {!c.exists && <span className="shrink-0 text-micro text-ink-mute">已不在盘上</span>}
                  {c.ownerTaskId && (
                    <button type="button" onClick={() => onNavigateTask(c.ownerTaskId!)}
                      title="该文件已有登记行，归属在另一个任务（本任务只是写过它）"
                      className="shrink-0 text-micro px-1.5 py-0.5 rounded-full bg-ok-soft text-ok hover:bg-ok-soft">
                      登记在任务 {c.ownerTaskId.slice(0, 8)}
                    </button>
                  )}
                  {!c.deliverableId && <span className="shrink-0 text-micro px-1.5 py-0.5 rounded-full bg-paper text-ink-mute">未登记</span>}
                </span>
              </div>
            ))}
          </div>
        )}
      </div>}
      {open && !exhausted && (
        <div className="flex items-center justify-between gap-3 border-t mt-2 pt-2 text-mini text-ink-mute">
          <span>已加载 {items.length} / 共 {total} 条</span>
          <button onClick={onLoadMore} disabled={moreBusy}
            className="px-2 py-1 border rounded hover:bg-paper disabled:opacity-50">{moreBusy ? '加载中…' : '加载更多'}</button>
        </div>
      )}
    </div>
  );
}
