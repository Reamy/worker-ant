/**
 * zx_20261204_2 S3「见」：跨机回传成果物卡。
 *
 * 只读 `task.context_json.remote_artifacts`（main 侧落件账）；无该键 ⇒ 整卡不渲染（旧任务零变化）。
 * 首行只说三件事：件在哪、几件、全不全；缺件列名字与原因，不把“自报完成”画成“全部到”。
 */
import type { ReactNode } from 'react';
import { deliverables } from '../../lib/ipc';

const REASON_LABEL: Record<string, string> = {
  too_large: '超上限',
  binary: '非文本',
  secret: '含敏感信息',
  out_of_root: '根外',
  missing: '文件不存在',
  unreadable: '读不到',
  budget: '超总量',
  write_failed: '写盘失败',
  register_failed: '登记失败',
  sha1_mismatch: '哈希不符',
  size_mismatch: '字节不符',
  no_data_dir: '无数据目录',
};

interface RemoteArtifactsView {
  nodeId?: unknown;
  landed?: Array<{ name?: unknown; sha1?: unknown; bytes?: unknown; deliverableId?: unknown }>;
  omitted?: Array<{ name?: unknown; reason?: unknown }>;
  failed?: Array<{ name?: unknown; reason?: unknown }>;
  report?: { declared?: unknown; landed?: unknown; omitted?: unknown; failed?: unknown };
}

export function TaskRemoteArtifactsCard({ data }: { data?: unknown }): ReactNode {
  if (!data || typeof data !== 'object' || Array.isArray(data)) return null;
  const d = data as RemoteArtifactsView;
  const report = d.report;
  if (!report) return null;
  const declared = Math.max(0, Number(report.declared ?? 0) || 0);
  const landed = Math.max(0, Number(report.landed ?? 0) || 0);
  const omitted = Math.max(0, Number(report.omitted ?? 0) || 0);
  const failed = Math.max(0, Number(report.failed ?? 0) || 0);
  if (declared <= 0) return null;

  const complete = landed >= declared && omitted === 0 && failed === 0;
  const missing = [...(d.omitted ?? []), ...(d.failed ?? [])].slice(0, 6);

  return (
    <div className="mt-2 rounded-control border border-line bg-paper px-3 py-2 text-mini">
      <div className="flex flex-wrap items-center gap-1.5">
        <span className="font-medium text-ink-soft">协同成果物</span>
        <span className={`px-1.5 py-0.5 rounded-full font-medium ${complete ? 'bg-ok-soft text-ok' : 'bg-warn-soft text-warn'}`}>
          {landed}/{declared} 件
        </span>
        {!complete && <span className="text-ink-mute">缺件 {Math.max(0, declared - landed)} 件</span>}
      </div>
      <div className="mt-1 flex flex-col gap-0.5 text-ink-mute">
        {(d.landed ?? []).map((a, i) => {
          const name = String(a.name ?? '');
          const id = typeof a.deliverableId === 'string' ? a.deliverableId : '';
          const bytes = Number(a.bytes ?? 0) || 0;
          if (!name) return null;
          return (
            <button
              key={`${name}-${i}`}
              type="button"
              className="text-left hover:text-ink"
              title={typeof a.sha1 === 'string' ? `sha1: ${a.sha1}` : undefined}
              onClick={() => { if (id) void deliverables.open(id).catch(() => { /* 打开失败不打断列表 */ }); }}
            >
              · {name}{bytes > 0 ? `（${bytes >= 1024 ? `${Math.round(bytes / 1024)} KiB` : `${bytes} B`}）` : ''}
            </button>
          );
        })}
        {missing.map((a, i) => {
          const name = String(a.name ?? '');
          const reason = String(a.reason ?? '');
          if (!name) return null;
          return (
            <span key={`x-${name}-${i}`} className="text-warn">
              · 未到：{name}（{REASON_LABEL[reason] ?? (reason || '未知')}）
            </span>
          );
        })}
      </div>
    </div>
  );
}
