import { useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { invoke, deliverables, ACCEPT_REASON_TEXT } from '../lib/ipc';
import { useSettings } from '../lib/settingsStore';
import { simpleLineDiff, type DiffLine } from '../lib/diff';
import { X, Star, Copy, FileText, Check, ArrowRight, FolderOpen, Maximize2, Minimize2 } from 'lucide-react';
// zx_20260910_3 M3(G3): 布尔 setting 判据**两侧共用同一文件**——渲染层不再自带第二份写法
import { boolSetting } from '../../../src/main/core/settings-bool.js';
// zx_20260914 M2-1(王阳明·知行合一): 正文「读得动」——与列表页 `:535`/`:597`、任务详情 `:1266` 共用同一渲染器
import MarkdownSubset from '../lib/markdown-subset';
import Portal from './Portal';
// zx_20260914 M2-4: 验收类型判据引**同一份代码**（renderer 是词表的第二个落点，不手抄）
import { isAcceptanceType } from '../../../src/main/core/deliverable-types.js';
// 类型/状态词表、库内时间、版本大小换算——四处渲染点共此一份真源（源在本行所示模块）
import { DELIVERABLE_TYPE_LABEL, DELIVERABLE_STATUS_LABEL, formatDbTime, versionSizeText, isLocalAbsolutePath as isLocalPath } from '../lib/deliverable-view';

/**
 * zx_20260909 X1(就地成果详情抽屉 · 黑格尔"部分在整体中成其自身"/维特根斯坦"可判定"):
 * 单条成果就地展开——状态/★主/验收(任务级派生)/版本流历次 v 快照+与上一版 diff/溯源(所在任务·项目·支撑里程碑)/当前内容预览。
 * 数据源 = deliverable:preview(main 已含 versions+溯源+acceptance)。本组件为展示聚合、操作仅★置主/复制路径/跳任务, 不改判。
 */

// zx_20261220_5 S2：版本目录只收元数据；正文点哪版经 `deliverable:versionContent` 取哪版（diff 才取相邻两版）。
type Ver = {
  id?: string; version: number; created_at?: string | null; size?: number; changed_by?: string | null;
  snapshot_chars?: number; snapshot_bytes?: number; truncated?: boolean; content_snapshot?: string;
};

type DrawerData = {
  id: string; name: string; type: string; status: string; is_primary?: number | null; description?: string;
  file_path?: string | null; registry_id?: string | null; created_at?: string; updated_at?: string | null;
  task_id?: string | null; task_title?: string | null; project_id?: string | null; project_name?: string | null;
  milestones?: Array<{ milestone: string; status: string }> | null;
  acceptance?: { criteria_total?: number; passed_total?: number; checked_at?: string } | null;
  content_snapshot?: string; version?: number; versions?: Ver[];
  file_exists?: boolean; file_mode?: string; preview_url?: string;
  // zx_20260911_5 M3-4: 由 deliverable:preview 如实回报——截断 / 内容来源(file|snapshot|description|none)
  content_truncated?: boolean; content_source?: string;
};

const TYPE_CLS: Record<string, string> = { mcp: 'bg-accent-soft text-accent', a2a: 'bg-ok-soft text-ok', ui: 'bg-accent-soft text-accent', doc: 'bg-warn-soft text-warn', daemon: 'bg-warn-soft text-warn', code: 'bg-paper text-ink-soft' };
const STATUS_CLS: Record<string, string> = { completed: 'bg-ok-soft text-ok', retired: 'bg-line text-ink-mute line-through', running: 'bg-ok-soft text-ok', registered: 'bg-accent-soft text-accent', stopped: 'bg-warn-soft text-warn', stale: 'bg-warn-soft text-warn', failed: 'bg-bad-soft text-bad' };

export function DeliverableDrawer({ id, onClose }: { id: string | null; onClose: () => void }) {
  const navigate = useNavigate();
  const settings = useSettings();
  const primaryMarkerOn = boolSetting(settings['deliverable.primary_marker']);
  const [data, setData] = useState<DrawerData | null>(null);
  const [loading, setLoading] = useState(false);
  const [selVer, setSelVer] = useState<Ver | null>(null);
  const [diffView, setDiffView] = useState<DiffLine[] | null>(null);
  const [verBusy, setVerBusy] = useState(false);
  const [verErr, setVerErr] = useState('');
  const [copied, setCopied] = useState(false);
  const [busy, setBusy] = useState(false);
  const [revealMsg, setRevealMsg] = useState<string | null>(null);
  // zx_20260914 M2-4: 打标结果**就地如实说明**（失败原因写在抽屉里，不弹一个笼统的"操作失败"）
  const [accMsg, setAccMsg] = useState<{ text: string; ok: boolean } | null>(null);
  // zx_20260914 M2-2: 图片成果的内联预览载荷（三种失败各自的 reason 一并留住，供如实告知）
  const [img, setImg] = useState<{ dataUrl?: string; reason?: string; size?: number; limit?: number } | null>(null);
  // zx_20261125_1 补「屏」：项目详情/任务详情/成果页共用本抽屉——全屏只在这里做一次，三处一致。
  const [full, setFull] = useState(false);
  const close = () => { setFull(false); onClose(); };

  useEffect(() => { void load(); setFull(false); // eslint-disable-line react-hooks/exhaustive-deps
  }, [id]);

  // Esc 分层：全屏先还原，普通态才关闭；与成果页预览同一交互。
  useEffect(() => {
    if (!id) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      if (full) { e.preventDefault(); setFull(false); return; }
      close();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [id, full, onClose]);

  async function load() {
    if (!id) { setData(null); setSelVer(null); setDiffView(null); return; }
    setLoading(true);
    try {
      const r = (await invoke<DrawerData | null>('deliverable:preview', id)) || null;
      setData(r);
    } catch { setData(null); }
    setLoading(false);
    setSelVer(null); setDiffView(null); setVerErr(''); setVerBusy(false);
  }

  const versions = useMemo(() => data?.versions || [], [data]);

  const togglePrimary = async () => {
    if (!data || busy) return;
    setBusy(true);
    try { await deliverables.setPrimary(data.id, !(data.is_primary === 1)); await load(); } catch { /* 失败忽略 */ }
    setBusy(false);
  };

  const copyPath = async () => {
    if (!data?.file_path) return;
    try { await navigator.clipboard.writeText(data.file_path); setCopied(true); setTimeout(() => setCopied(false), 1500); } catch { /* ignore */ }
  };

  // zx_20260911_5 M3-3(上手状态): 抽屉内本地直达——仅本地绝对路径出此按钮（展示判据，授权在 main）
  //   zx_20261110_1：判据与列表页同源（`lib/deliverable-view.ts`），盘符/UNC/POSIX 三形一致。
  // zx_20261108_1 B6: 与列表页同一跳——只递成果 id，路径由 main 从库内取并过围栏；
  //   失败按成因上屏（不再静默吞掉，也不再由渲染层把 file_path 当授权凭据）。
  const showInFolder = async () => {
    if (!data?.id) return;
    setRevealMsg(null);
    try {
      await deliverables.open(data.id, 'reveal');
    } catch (e) {
      setRevealMsg(`无法定位：${(e as Error).message}`);
    }
  };

  // zx_20260914 M2-4(王阳明·知行合一): 「标为已验收」——总门控与列表页同源(boolSetting 同一份)，
  //   且仅 ACCEPTANCE_TYPES 内可标；已带 acceptance 的行不显示(无可再标)。
  const accept = async () => {
    if (!data || busy) return;
    setBusy(true);
    setAccMsg(null);
    try {
      const r = await deliverables.accept(data.id);
      if (r?.ok) {
        setAccMsg({ text: r.changed > 0 ? '已标记为验收' : '该成果此前已标记，无需重复', ok: true });
        await load();
      } else {
        setAccMsg({ text: ACCEPT_REASON_TEXT[r?.reason || 'error'] || ACCEPT_REASON_TEXT.error!, ok: false });
      }
    } catch {
      setAccMsg({ text: ACCEPT_REASON_TEXT.error!, ok: false });
    }
    setBusy(false);
  };

  // zx_20261119_1 M5「名」：退休（与列表行同一写口 `deliverable:retire`；理由必填、页内输入）。
  const [retireOpen, setRetireOpen] = useState(false);
  const [retireWhy, setRetireWhy] = useState('');
  const [retireMsg, setRetireMsg] = useState<{ text: string; ok: boolean } | null>(null);
  const retire = async () => {
    if (!data || busy) return;
    const why = retireWhy.trim();
    if (!why) { setRetireMsg({ text: '退休须填写理由', ok: false }); return; }
    setBusy(true);
    try {
      const r = await deliverables.retire(data.id, why);
      setRetireMsg({ text: r?.changed ? '已退休（可在「显示已退休」中查看）' : '该成果此前已退休', ok: true });
      setRetireOpen(false);
      setRetireWhy('');
      await load();
    } catch (e) {
      setRetireMsg({ text: (e as Error).message || '退休失败', ok: false });
    }
    setBusy(false);
  };

  // zx_20260914 M2-2: 抽屉打开即问主进程"这能不能当图片内联"——判据全在 main(白名单/上限/存在性)，
  //   本层只负责显示它给的结果。非图片成果返回 unsupported，静默跳过(不为每条成果占一行"不支持")。
  useEffect(() => {
    let alive = true;
    setImg(null);
    if (!id) return () => { alive = false; };
    void deliverables.previewImage(id)
      .then((r) => { if (alive) setImg(r?.dataUrl ? { dataUrl: r.dataUrl } : (r?.reason === 'oversize' ? { reason: r.reason, size: r.size, limit: r.limit } : null)); })
      .catch(() => { /* 取图失败 ⇒ 不显示图，不阻断抽屉其余内容 */ });
    return () => { alive = false; };
  }, [id]);

  const openVersion = async (v: Ver) => {
    if (!id || verBusy) return;
    setSelVer({ ...v });
    setDiffView(null);
    setVerErr('');
    setVerBusy(true);
    try {
      const r = await deliverables.versionContent(id, v.version);
      if (!r) { setVerErr(`版本 v${v.version} 无内容快照或已不存在。`); setSelVer({ ...v, content_snapshot: '' }); return; }
      setSelVer({ version: r.version, created_at: r.created_at, size: r.size, changed_by: r.changed_by, snapshot_bytes: r.snapshot_bytes, truncated: r.truncated, content_snapshot: r.content_snapshot });
    } catch (e) { setVerErr((e as Error).message || String(e)); setSelVer({ ...v, content_snapshot: '' }); }
    finally { setVerBusy(false); }
  };
  // 版本数组按 version DESC（新→旧）：上一版 = 下标 +1（旧一版），不是下标 -1。
  const diffWithPrev = async (v: Ver) => {
    if (!id || verBusy) return;
    const idx = versions.findIndex((x) => x.version === v.version);
    const prev = idx >= 0 ? versions[idx + 1] : undefined;
    if (!prev) return;
    setDiffView(null);
    setVerErr('');
    setVerBusy(true);
    try {
      const [cur, old] = await Promise.all([
        deliverables.versionContent(id, v.version),
        deliverables.versionContent(id, prev.version),
      ]);
      if (!cur || !old) { setVerErr(`版本 v${prev.version} 或 v${v.version} 无内容快照，无法对比。`); return; }
      setSelVer({ version: cur.version, created_at: cur.created_at, size: cur.size, changed_by: cur.changed_by, snapshot_bytes: cur.snapshot_bytes, truncated: cur.truncated, content_snapshot: cur.content_snapshot });
      setDiffView(simpleLineDiff(String(old.content_snapshot || ''), String(cur.content_snapshot || '')));
    } catch (e) { setVerErr((e as Error).message || String(e)); }
    finally { setVerBusy(false); }
  };

  if (!id) return null;
  const acc = data?.acceptance;
  const accPass = !!acc && (acc.checked_at || '') !== '' && Number(acc.criteria_total || 0) > 0 && Number(acc.passed_total || 0) >= Number(acc.criteria_total || 0);
  const content = (diffView ? null : (selVer?.content_snapshot ?? data?.content_snapshot ?? '')) as string | null;
  const canStar = primaryMarkerOn && !!data && data.status !== 'retired';
  // zx_20260914 M2-4(D2 裁定: 入口放列表行 + 抽屉两处): 可标 = 验收开关开 + 类型可验收 + 尚未带验收 + 非退休
  const canAccept = boolSetting(settings['deliverable.show_acceptance']) && !!data
    && isAcceptanceType(data.type) && !acc && data.status !== 'retired';
  const isDoc = data?.type === 'doc';
  const isCode = data?.type === 'code';
  const contentMax = full ? 'max-h-[calc(100vh-220px)]' : 'max-h-[46vh]';

  return (
    <Portal>
    <div className="fixed inset-0 bg-black/30 flex justify-end z-[91]" onClick={close}>
      <div className={`bg-surface h-full flex flex-col shadow-2xl ${full ? 'w-screen max-w-none' : 'w-full max-w-4xl'}`} onClick={(e) => e.stopPropagation()}>
        {/* 头 */}
        <div className="px-5 py-4 border-b flex items-start justify-between gap-3">
          <div className="min-w-0">
            <div className="flex items-center gap-2 flex-wrap">
              <span className={`shrink-0 text-micro px-1.5 py-0.5 rounded ${TYPE_CLS[data?.type || ''] || 'bg-paper text-ink-soft'}`}>{DELIVERABLE_TYPE_LABEL[data?.type || ''] || data?.type || '—'}</span>
              {data && <span className={`shrink-0 text-micro px-1.5 py-0.5 rounded-full ${STATUS_CLS[data.status] || 'bg-paper text-ink-mute'}`}>{DELIVERABLE_STATUS_LABEL[data.status] || data.status}</span>}
              {data && data.is_primary === 1 && <span className="shrink-0 text-micro px-1.5 py-0.5 rounded-full bg-warn-soft text-warn">★ 主要成果</span>}
              {acc && accPass && <span className="shrink-0 text-micro px-1.5 py-0.5 rounded-full bg-ok-soft text-ok">✓ 已验收 {acc.passed_total}/{acc.criteria_total}</span>}
              {acc && !accPass && <span className="shrink-0 text-micro px-1.5 py-0.5 rounded-full bg-warn-soft text-warn">验收 {acc.passed_total}/{acc.criteria_total}</span>}
            </div>
            <h3 className="font-bold text-lg mt-1.5 break-all leading-snug">{data?.name || '加载中…'}</h3>
            {data?.file_path && <p className="text-xs text-ink-mute font-mono mt-1 truncate" title={data.file_path}>{data.file_path}</p>}
          </div>
          <div className="flex items-center gap-2 shrink-0">
            {canStar && (
              <button aria-label="收藏" type="button" onClick={togglePrimary} disabled={busy} title={data?.is_primary === 1 ? '取消为主要成果' : '标记为主要成果'}
                className={`p-2 rounded hover:bg-paper border ${data?.is_primary === 1 ? 'border-warn/30 bg-warn-soft' : 'border-line'}`}>
                <Star className={`w-4 h-4 ${data?.is_primary === 1 ? 'text-warn fill-warn' : 'text-ink-mute'}`} />
              </button>
            )}
            {/* zx_20260914 M2-4(王阳明·知行合一): 验收有入口——此前徽标只是"看得到"，想标只能等引擎自己打 */}
            {canAccept && (
              <button type="button" onClick={accept} disabled={busy} title="标为已验收（落该成果所属任务已有的验收结论）"
                className="px-2 py-1.5 rounded hover:bg-ok-soft border border-ok/30 text-mini text-ok disabled:opacity-50">
                <Check className="w-3.5 h-3.5 inline mr-0.5" />标为已验收
              </button>
            )}
            {/* zx_20261119_1 M5「名」：退休入口（与列表行同一写口；理由页内输入） */}
            {data && data.status !== 'retired' && (
              <button type="button" onClick={() => { setRetireOpen((v) => !v); setRetireMsg(null); }} disabled={busy}
                title="退休：临时件/探针不再计入成果（须写理由，会留痕）"
                className="px-2 py-1.5 rounded hover:bg-paper border border-line text-mini text-ink-soft disabled:opacity-50">退休</button>
            )}
            {data?.file_path && (
              <button aria-label="复制路径" type="button" onClick={copyPath} title="复制路径" className="p-2 rounded hover:bg-paper border border-line">
                {copied ? <Check className="w-4 h-4 text-ok" /> : <Copy className="w-4 h-4 text-ink-mute" />}
              </button>
            )}
            {/* zx_20260911_5 M3-3: 在系统文件管理器中显示——免"复制路径→再翻目录" */}
            {isLocalPath(data?.file_path) && (
              <button aria-label="在文件夹中显示" type="button" onClick={showInFolder} title="在文件夹中显示" className="p-2 rounded hover:bg-paper border border-line">
                <FolderOpen className="w-4 h-4 text-ink-mute" />
              </button>
            )}
            {full
              ? <button aria-label="退出全屏" type="button" onClick={() => setFull(false)} title="退出全屏" className="p-2 rounded hover:bg-paper"><Minimize2 className="w-4 h-4 text-ink-mute" /></button>
              : <button aria-label="全屏预览" type="button" onClick={() => setFull(true)} title="全屏预览" className="p-2 rounded hover:bg-paper"><Maximize2 className="w-4 h-4 text-ink-mute" /></button>}
            <button aria-label="关闭" type="button" onClick={close} className="p-2 rounded hover:bg-paper"><X className="w-5 h-5 text-ink-mute" /></button>
          </div>
        </div>

        {/* zx_20260914 M2-4: 打标结果就地如实说明——成功/已标/被拒各有各的话，不笼统报"失败" */}
        {accMsg && (
          <div className={`px-5 py-2 text-xs border-b ${accMsg.ok ? 'bg-ok-soft text-ok border-ok/30' : 'bg-warn-soft text-warn border-warn/30'}`}>
            {accMsg.text}
            <button type="button" onClick={() => setAccMsg(null)} className="ml-2 underline opacity-70">知道了</button>
          </div>
        )}

        {revealMsg && (
          <div className="px-5 py-2 text-xs border-b bg-warn-soft text-warn border-warn/30">
            {revealMsg}
            <button type="button" onClick={() => setRevealMsg(null)} className="ml-2 underline opacity-70">知道了</button>
          </div>
        )}

        {/* zx_20261119_1 M5「名」：退休理由（页内输入，不挂起渲染进程） */}
        {retireOpen && (
          <div className="px-5 py-2.5 border-b bg-paper space-y-2">
            <p className="text-xs text-ink-soft">退休后默认不在主列表（可在「显示已退休」中查看），并摘掉 ★；操作留痕。</p>
            <textarea value={retireWhy} onChange={(e) => setRetireWhy(e.target.value)} rows={2} autoFocus
              placeholder="理由（必填）：如一次性探针脚本，不是交付成果"
              className="w-full px-2 py-1.5 border rounded text-xs focus:outline-none focus:ring-2 focus:ring-accent resize-y" />
            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setRetireOpen(false)} disabled={busy} className="px-2 py-1 text-xs border rounded hover:bg-paper disabled:opacity-40">取消</button>
              <button type="button" onClick={() => void retire()} disabled={busy || !retireWhy.trim()} className="px-3 py-1 text-xs rounded bg-sidebar text-sidebar-ink hover:bg-sidebar disabled:opacity-50">确认退休</button>
            </div>
          </div>
        )}
        {retireMsg && (
          <div className={`px-5 py-2 text-xs border-b ${retireMsg.ok ? 'bg-ok-soft text-ok border-ok/30' : 'bg-warn-soft text-warn border-warn/30'}`}>
            {retireMsg.text}
            <button type="button" onClick={() => setRetireMsg(null)} className="ml-2 underline opacity-70">知道了</button>
          </div>
        )}

        {/* 溯源 */}
        {(data?.task_id || data?.project_name || data?.milestones?.length || data?.registry_id) ? (
          <div className="px-5 py-2.5 border-b bg-paper/60 text-xs text-ink-soft space-y-1">
            {data?.project_name && <div>项目：<span className="font-medium">{data.project_name}</span></div>}
            {data?.task_id && (
              <button type="button" onClick={() => { onClose(); navigate(`/tasks/${data.task_id}`); }}
                className="flex items-center gap-1 text-accent hover:underline">
                产出任务：{data.task_title || data.task_id.slice(0, 8)} <ArrowRight className="w-3 h-3" />
              </button>
            )}
            {/* zx_20260914 M2-5a(D5 裁定: 渲染而非停写): `registry_id` 此前**只写不读**——库里有值、
                类型里声明了、界面上从不显示(a2a/mcp 成果的注册端点对用户本是有用信息)。
                如实标注为"注册端点"，不叫"ID"——它是端点地址，名实要相符。 */}
            {data?.registry_id && (
              <div className="flex items-center gap-1.5 min-w-0">
                <span className="shrink-0">注册端点：</span>
                {/^https?:\/\//.test(data.registry_id) ? (
                  <button type="button" onClick={() => { void invoke('shell:openExternal', data.registry_id).catch(() => {}); }}
                    className="font-mono text-mini text-accent hover:underline truncate" title={`在浏览器中打开：${data.registry_id}`}>
                    {data.registry_id}
                  </button>
                ) : (
                  <span className="font-mono text-mini text-ink-mute truncate" title={data.registry_id}>{data.registry_id}</span>
                )}
              </div>
            )}
            {!!data?.milestones?.length && (
              <div className="flex items-center gap-1.5 flex-wrap">支撑里程碑：
                {data.milestones.map((m, i) => (
                  <span key={i} className={`text-micro px-1.5 py-0.5 rounded-full ${m.status === 'done' ? 'bg-ok-soft text-ok' : 'bg-paper text-ink-mute'}`}>{m.milestone}{m.status === 'done' ? ' ✓' : ''}</span>
                ))}
              </div>
            )}
          </div>
        ) : null}

        {/* 主内容 */}
        <div className="flex-1 overflow-auto p-5">
          {loading && <div className="text-center text-ink-mute py-10 text-sm">加载中…</div>}
          {!loading && !data && <div className="text-center text-ink-mute py-10 text-sm">该产出物不存在或已删除。</div>}
          {data && (
            <>
              {/* 版本流 */}
              {versions.length > 0 && (
                <div className="mb-4">
                  <div className="text-xs font-semibold text-ink-mute mb-1.5">版本流（{versions.length}）— 点击版本看快照 · 「与上一版对比」看 diff</div>
                  {verErr && <p className="text-xs text-bad mb-1.5">{verErr}</p>}
                  <div className="flex flex-wrap gap-1.5 max-h-40 overflow-y-auto pr-1 border border-line rounded-control p-1.5 bg-paper/40">
                    {versions.map((v) => {
                      const oldest = v.version === versions[versions.length - 1]?.version;
                      return (
                        <span key={v.version}>
                          <button type="button" onClick={() => void openVersion(v)} disabled={verBusy}
                            className={`text-xs px-2 py-1 rounded-control border disabled:opacity-60 ${selVer?.version === v.version ? 'bg-sidebar text-sidebar-ink border-line-strong' : 'bg-surface text-ink-soft border-line hover:bg-paper'}`}>
                            v{v.version}
                          </button>
                          {versions.length > 1 && (
                            <button type="button" onClick={() => void diffWithPrev(v)} disabled={verBusy || oldest}
                              title={oldest ? '最早版本无前版可对比' : `对比 v${v.version} 与上一版`}
                              className="text-meta text-accent ml-1 hover:underline disabled:text-ink-mute disabled:no-underline">对比</button>
                          )}
                        </span>
                      );
                    })}
                  </div>
                  {verBusy && <div className="text-mini text-ink-mute mt-1.5">正在读取版本正文…</div>}
                  {selVer && (() => {
                    const sz = versionSizeText(selVer.size, selVer.content_snapshot, { snapshot_bytes: selVer.snapshot_bytes, truncated: selVer.truncated });
                    return (
                      <div className="text-mini text-ink-mute mt-1.5">v{selVer.version} 快照 · {formatDbTime(selVer.created_at)}{selVer.changed_by ? <> · 由 <span title={selVer.changed_by}>{selVer.changed_by.slice(0, 8)}</span></> : ''}{` · `}<span title={sz.title}>{sz.text}</span></div>
                    );
                  })()}
                </div>
              )}
              {versions.length === 0 && isDoc && <div className="mb-4 text-mini text-ink-mute">（无版本快照记录）</div>}

              {/* 内容预览 */}
              <div className="text-xs font-semibold text-ink-mute mb-1.5">{diffView ? 'diff（绿增/红删）' : (selVer ? `快照内容 v${selVer.version}` : '当前内容')}</div>
              {/* zx_20260914 M2-2(夏克特·七宗罪·信息失落): 图片成果**就地看得到**——主进程读盘转 data URL 内联。
                  渲染层**不抄白名单**(那会是第二个落点)：直接请求，`unsupported` 即"不是图片"，静默不显；
                  只有 oversize(确为图片但超 10MB 上限) 值得占用版面如实说明——那是用户能采取行动的差异。 */}
              {img?.dataUrl && (
                <div className="mb-3">
                  <img src={img.dataUrl} alt={data?.name || '图片成果'} className={`max-w-full rounded border border-line bg-surface ${contentMax}`} />
                </div>
              )}
              {img?.reason === 'oversize' && (
                <div className="mb-2 px-3 py-2 rounded bg-warn-soft border border-warn/30 text-xs text-warn">
                  图片超过内联上限（{((img.limit || 0) / 1024 / 1024).toFixed(0)}MB，实际 {((img.size || 0) / 1024 / 1024).toFixed(1)}MB），未内联显示——可用上方「在文件夹中显示」打开原图。
                </div>
              )}
              {/* zx_20260906_1 3d: 溯源诚实——磁盘文件缺失时快照为"历史版本"，显式标注不再静默冒充当前版。
                  zx_20260911_5 M3-4: 门开至 code；并只在**确实展示快照**（未选特定版本/diff）且来源为 snapshot 时声明。 */}
              {!selVer && !diffView && !data.file_exists && (isDoc || isCode) && data.content_source === 'snapshot' && (
                <div className="mb-2 px-3 py-2 rounded bg-warn-soft border border-warn/30 text-xs text-warn">
                  磁盘文件已缺失/被移动——当前展示的是{data.version && data.version > 1 ? `版本历史快照 v${data.version}` : '既有快照'}，非实时文件内容。
                </div>
              )}
              {/* zx_20260911_5 M3-4(夏克特·错误归属): 截断 / 以描述代之——如实标注，不再静默冒充全文 */}
              {!selVer && !diffView && data.content_truncated && (
                <div className="mb-2 px-3 py-2 rounded bg-warn-soft border border-warn/30 text-xs text-warn">
                  文件较大——以下仅为开头 100KB 的内容，非全文。
                </div>
              )}
              {!selVer && !diffView && data.content_source === 'description' && (
                <div className="mb-2 px-3 py-2 rounded bg-warn-soft border border-warn/30 text-xs text-warn">
                  未取到文件内容（文件缺失或非文本）——以下为成果描述，非文件正文。
                </div>
              )}
              {diffView ? (
                <div className={`text-xs font-mono bg-paper p-3 rounded border overflow-auto ${contentMax}`}>
                  {diffView.length === 0 ? <span className="text-ink-mute">两版内容一致</span> : diffView.map((l, i) => (
                    <div key={i} className={`whitespace-pre-wrap ${l.type === 'add' ? 'bg-ok-soft text-ok' : l.type === 'del' ? 'bg-bad-soft text-bad' : 'text-ink-soft'}`}>
                      <span className="w-4 inline-block text-ink-mute select-none">{l.type === 'add' ? '+' : l.type === 'del' ? '-' : ' '}</span>{l.line || ' '}
                    </div>
                  ))}
                </div>
              ) : content ? (
                <div className={`text-xs bg-paper p-3 rounded border overflow-auto ${contentMax}${full ? ' max-w-6xl mx-auto' : ''}`}>
                  <MarkdownSubset source={content} />
                </div>
              ) : verBusy ? (
                <div className="text-center text-ink-mute py-8 text-sm bg-paper rounded border">正在读取版本正文…</div>
              ) : (
                <div className="text-center text-ink-mute py-8 text-sm bg-paper rounded border">(无内容可预览)</div>
              )}
              {data.type !== 'doc' && data.preview_url && (
                <div className="mt-3">
                  <button type="button" onClick={async () => { try { await invoke('shell:openExternal', data.preview_url); } catch { window.open(data.preview_url!, '_blank'); } }}
                    className="text-xs px-3 py-1.5 rounded-control border border-accent/25 text-accent hover:bg-accent-soft">
                    <FileText className="w-3.5 h-3.5 inline mr-1" />在浏览器中打开
                  </button>
                </div>
              )}
            </>
          )}
        </div>
      </div>
    </div>
    </Portal>
  );
}
