import { useCallback, useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { projects } from '../lib/ipc';
import { useSettings } from '../lib/settingsStore';
import { useActivity } from '../lib/activity';
import { useDeliverableDrawer } from '../lib/deliverableDrawer';
import { Check, Star, FileText, Trophy } from 'lucide-react';
// zx_20260910_3 M3(G3): 布尔 setting 判据**两侧共用同一文件**——渲染层不再自带第二份写法
import { boolSetting } from '../../../src/main/core/settings-bool.js';
// 类型词表与库内时间——与其他产出物渲染点共此一份真源
import { DELIVERABLE_TYPE_LABEL, formatDbTime } from '../lib/deliverable-view';
// zx_20261204_9 S3「标」：质量分文案唯一真源经 `lib/task-badges` 转出（与 main 的 quality-label 同引一份）。
import { qualityLabel } from '../lib/task-badges';

/**
 * zx_20260908 M2(B1/B2): 项目「成果交付单」凝练卡——
 * done 里程碑→落地任务、主要成果(primary) 与 已验收 doc、高质已完成任务 单页直达；纯展示聚合不改判。
 * 数据源自 project:deliveryDigest(后端同源派生 acceptance/is_primary/质量)；行内点跳任务详情。
 */
interface DigestRow {
  deliverable_id?: string; name?: string; type?: string; status?: string; is_primary?: boolean;
  task_id?: string | null; task_title?: string | null; quality?: number | null;
  /** zx_20261204_9 S3：分值来路（finalize_task=收口自评）；旧载荷缺键 ⇒ null ⇒ 按“质量”显示。 */
  quality_via?: string | null;
  acceptance?: { criteria_total?: number; passed_total?: number; checked_at?: string } | null;
  updated_at?: string | null;
}
interface Digest {
  milestonesDone: Array<Record<string, unknown>>;
  primaryDeliverables: DigestRow[];
  verifiedDocs: DigestRow[];
  highQualityTasks: Array<Record<string, unknown>>;
}

export default function DeliveryDigestCard({ projectId }: { projectId: string }) {
  const navigate = useNavigate();
  const settings = useSettings();
  const enabled = boolSetting(settings['deliverable.show_delivery_digest']);
  const primaryEnabled = boolSetting(settings['deliverable.primary_marker']);
  // zx_20260908_1 B1(空性·缘起归窗): 交付单窗口切换(全部/近30/近7)——本阶段成果按窗口如实归口; 开关关则隐藏切换条回 all-time
  const windowSwitchOn = boolSetting(settings['deliverable.digest_window_switch']);
  const [win, setWin] = useState<string>('all');
  const [digest, setDigest] = useState<Digest | null>(null);

  const load = useCallback(async () => {
    if (!projectId || !enabled) return;
    try { const d = await projects.deliveryDigest(projectId, windowSwitchOn ? win : 'all'); setDigest(d as unknown as Digest); } catch { setDigest(null); }
  }, [projectId, enabled, windowSwitchOn, win]);

  useEffect(() => { load(); }, [load]);

  // 事件驱动刷新：任务终态/产出物/文件事件到达 → 防抖重取（不轮询）
  const { subscribe } = useActivity();
  useEffect(() => {
    const un = subscribe((e) => {
      const t = e.type;
      // zx_20260909 X2①: 里程碑状态变更由主进程真实事件驱动刷新(删去虚构死监听 'milestone.done')
      if (t === 'task.status_changed' || t === 'deliverable.registered' || t === 'deliverable.status_changed' || t.startsWith('file.') || t === 'project.milestone_changed') load();
    });
    return un;
  }, [subscribe, load]);

  if (!enabled || !digest) return null;
  const mDone = (digest.milestonesDone || []) as Array<{ milestone?: string; impl_task_id?: string; impl_title?: string | null; impl_status?: string | null }>;
  const primary = (digest.primaryDeliverables || []) as DigestRow[];
  const verified = (digest.verifiedDocs || []).filter(r => !primary.some(p => p.deliverable_id === r.deliverable_id)) as DigestRow[];
  const hqTasks = (digest.highQualityTasks || []) as Array<{ task_id?: string; title?: string; quality?: number | null; quality_via?: string | null; status?: string }>;
  const sections = [mDone.length > 0, (primaryEnabled && primary.length > 0), verified.length > 0, hqTasks.length > 0].filter(Boolean).length;
  // 下面两节（主要成果 / 已验收文档成果）同为「主成果」，合计即两段之和（verified 已去重掉 primary 的 id）
  const mainCount = (primaryEnabled ? primary.length : 0) + verified.length;
  if (sections === 0) return null;

  // zx_20261111_2「折」：本卡默认折叠——项目详情首屏已够长，成果单按需展开（`<details>` 无 `open` 即折叠）。
  return (
    <details className="mt-3 bg-surface rounded-control border">
      <summary className="cursor-pointer select-none px-4 py-3 flex items-center justify-between gap-2">
        <h3 className="text-sm font-semibold flex items-center gap-1.5 text-ink-soft">
          <Trophy className="w-4 h-4 text-warn" />本阶段成果交付单
          {mainCount > 0 && <span className="text-micro font-normal px-1.5 py-0.5 rounded-full bg-warn-soft text-warn border border-warn/30">主成果 {mainCount} 条</span>}
        </h3>
        <span className="text-micro text-ink-mute text-right">已落地里程碑 / 主要成果·已验收 doc / 高质任务 — 行内点跳直达</span>
      </summary>
      <div className="px-4 pb-4">
      {windowSwitchOn && (
        <div className="flex items-center gap-1 mb-2">
          {(['all', '30', '7'] as const).map((w) => (
            <button key={w} type="button" onClick={() => setWin(w)}
              className={`text-micro px-2 py-0.5 rounded-full border ${win === w ? 'bg-sidebar text-sidebar-ink border-line-strong' : 'bg-surface text-ink-mute border-line hover:bg-paper'}`}>
              {w === 'all' ? '全部' : `近${w}天`}
            </button>
          ))}
          {win !== 'all' && <span className="text-micro text-ink-mute ml-1">已按「{win === '30' ? '近30天' : '近7天'}」归口（primary 为累计位不受窗限制）</span>}
        </div>
      )}
      {mDone.length > 0 && (
        <div className="mb-2">
          <p className="text-mini text-ink-mute mb-1">已落地里程碑（点跳落地任务）</p>
          <div className="flex items-center gap-1.5 flex-wrap">
            {mDone.map((m, i) => (
              m.impl_task_id ? (
                <button key={i} type="button" onClick={() => navigate(`/tasks/${m.impl_task_id}`)} title={m.impl_title ? `落地任务：${m.impl_title}` : `落地任务 ${m.impl_task_id}`}
                  className="text-xs px-2 py-0.5 rounded-full bg-ok-soft text-ok hover:bg-ok-soft border border-ok/30">
                  {m.milestone}<span className="ml-1 text-ok">✓</span>
                </button>
              ) : (
                <span key={i} className="text-xs px-2 py-0.5 rounded-full bg-paper text-ink-mute">{m.milestone}</span>
              )
            ))}
          </div>
        </div>
      )}
      {primaryEnabled && primary.length > 0 && (
        <div className="mb-2">
          <p className="text-mini text-ink-mute mb-1">主要成果（★ 已在产出物页标记）</p>
          <ul className="space-y-1">
            {primary.map((r, i) => <DigestRowItem key={r.deliverable_id || i} r={r} navigate={navigate} />)}
          </ul>
        </div>
      )}
      {verified.length > 0 && (
        <div className="mb-2">
          <p className="text-mini text-ink-mute mb-1">已验收文档成果</p>
          <ul className="space-y-1">{verified.map((r, i) => <DigestRowItem key={r.deliverable_id || i} r={r} navigate={navigate} />)}</ul>
        </div>
      )}
      {hqTasks.length > 0 && (
        <div>
          <p className="text-mini text-ink-mute mb-1">高质量已完成任务（★≥80，点跳任务详情）</p>
          <div className="flex items-center gap-1.5 flex-wrap">
            {hqTasks.map((t, i) => (
              t.task_id ? (
                <button key={i} type="button" onClick={() => navigate(`/tasks/${t.task_id}`)}
                  title={`${t.title || ''} — 质量分含收口自评，未必是引擎六维分`}
                  className="text-xs px-2 py-0.5 rounded-full bg-ok-soft text-ok hover:bg-ok-soft border border-ok/30 max-w-[220px] truncate">
                  {String(t.title || '').slice(0, 18)}<span className="ml-1">★{qualityLabel(Number(t.quality), t.quality_via)}</span>
                </button>
              ) : null
            ))}
          </div>
        </div>
      )}
      </div>
    </details>
  );
}

function DigestRowItem({ r, navigate }: { r: DigestRow; navigate: (p: string) => void }) {
  // zx_20260909 X1(可直达·消三跳): 点成果名 → 就地开详情抽屉(deliverable.doc_drawer 门控; 关或无 id 回落跳任务页)
  const settings = useSettings();
  const drawerOn = boolSetting(settings['deliverable.doc_drawer']);
  const { open } = useDeliverableDrawer();
  const openRow = () => { if (drawerOn && r.deliverable_id) open(r.deliverable_id); else if (r.task_id) navigate(`/tasks/${r.task_id}`); };
  const acc = r.acceptance?.checked_at ? r.acceptance : null;
  const accP = Number(acc?.passed_total) || 0;
  const accT = Number(acc?.criteria_total) || 0;
  const accAllPass = accT > 0 && accP >= accT;
  const typeLabel = DELIVERABLE_TYPE_LABEL[String(r.type || '')] || String(r.type || '');
  return (
    <li className="flex items-center gap-2 text-sm bg-paper rounded px-2 py-1 hover:bg-paper">
      {r.is_primary && <Star className="w-3.5 h-3.5 text-warn fill-warn shrink-0" />}
      {String(r.type || '') === 'doc' && !r.is_primary && <FileText className="w-3.5 h-3.5 text-ink-mute shrink-0" />}
      <button type="button" onClick={openRow} title={r.name} className="truncate text-left hover:text-accent hover:underline">{r.name}</button>
      <span className="text-micro px-1 rounded bg-surface text-ink-mute shrink-0">{typeLabel}</span>
      {acc && (
        <span title={`验收 ${accP}/${accT} 通过 · 核验于 ${acc.checked_at}`} className={`text-meta px-1.5 py-0.5 rounded-full font-medium shrink-0 ${accAllPass ? 'bg-ok-soft text-ok' : 'bg-warn-soft text-warn'}`}>
          {accAllPass ? '✓ 已验收' : '验收未全过'}{' '}{accP}/{accT}
        </span>
      )}
      {/* zx_20260911_2 M4b(Q9 名实相符): 此 quality 是**任务级** quality_score（digest 行上挂的是任务分），紧邻成果名易被读成成果自身质量——标签冠「任务」+ title 明示 */}
      {r.quality != null && <span title="任务级质量分（该成果所属任务的评分，非本成果自身质量；含收口自评，未必是引擎六维分）" className={`text-meta px-1 py-0.5 rounded-full font-medium shrink-0 ${r.quality >= 80 ? 'bg-ok-soft text-ok' : r.quality >= 60 ? 'bg-warn-soft text-warn' : 'bg-bad-soft text-bad'}`}>任务★{qualityLabel(r.quality, r.quality_via)}</span>}
      {r.task_id ? (
        <button type="button" onClick={() => navigate(`/tasks/${r.task_id}`)} title={r.task_title || '打开产出任务'} className="ml-auto text-micro text-accent hover:underline shrink-0 truncate max-w-[160px]">↳ {r.task_title || r.task_id.slice(0, 8)}</button>
      ) : <span className="ml-auto text-micro text-ink-mute shrink-0">{formatDbTime(r.updated_at)}</span>}
    </li>
  );
}
