/**
 * zx_20261208_1 S1「一屏一事」·分区四：**上下文与省账**。
 *
 * 这一区只承担一个决策：「为了把上下文塞进模型，愿意折掉多少原文、原文存哪」。
 * 三态开关（off / shadow / on）此前分散在长页各处、彼此呼应却隔了很远；放在同一屏才看得出
 * 「工具输出折叠」「确定性压缩」「run 内压缩」是三层不同粒度的同一件事。
 *
 * 文案与写口**自 `SettingsPage.tsx` 原样搬来**；三态一律写引擎读的同一串（不翻译成布尔）。
 */
import { Scissors, HardDrive } from 'lucide-react';
import { blockAnchor } from '../../lib/settingsNav';
import type { PayloadUsageView, ToolFoldAbView } from './types';

/** zx_20261204_10 S7：字节 → 人能读的 MB（只用于容量展示，不参与任何判据）。 */
function fmtBytes(n: number): string {
  const v = Number(n);
  if (!Number.isFinite(v) || v < 0) return '—';
  if (v < 1024 * 1024) return `${Math.round(v / 102.4) / 10} KB`;
  return `${Math.round((v / (1024 * 1024)) * 10) / 10} MB`;
}

type TriState = 'off' | 'shadow' | 'on';

export interface ContextSectionProps {
  toolFoldMode: TriState;
  changeToolFoldMode: (mode: TriState) => Promise<void>;
  toolFoldAb: ToolFoldAbView | null;
  toolFoldAbErr: string;
  contextCompressMode: TriState;
  changeContextCompressMode: (mode: TriState) => Promise<void>;
  runCompactMode: TriState;
  changeRunCompactMode: (mode: TriState) => Promise<void>;
  payloadUsage: PayloadUsageView | null;
  payloadUsageErr: string;
  loadPayloadUsage: () => Promise<void>;
  clearPayloads: () => Promise<void>;
  payloadClearMsg: string;
}

export default function ContextSection(p: ContextSectionProps) {
  const card = 'bg-surface rounded-control border p-6';
  const triBtn = (active: boolean): string =>
    `px-3 py-1.5 rounded-control border text-sm transition-colors ${
      active ? 'border-accent bg-accent-soft text-accent font-medium' : 'border-line bg-surface text-ink-soft hover:bg-paper'
    }`;
  return (
    <>
      {/* 工具输出折叠——缺省只记账（shadow）；实测达标再由你切「开启」 */}
      <div className={card} id={blockAnchor('tool-fold')}>
        <h3 className="font-semibold mb-1 flex items-center gap-2">
          <Scissors className="w-4 h-4" />
          工具输出折叠
        </h3>
        <p className="text-xs text-ink-mute mb-3">
          长日志/网页/JSON 在进模型前折成「头 + 关键行 + 尾」，原文留在本轮的临时仓里，需要时用{' '}
          <code className="font-mono">retrieve_tool_output</code> 回取。主进程消费，下一个任务生效。
        </p>
        <div className="flex flex-wrap gap-2" role="group" aria-label="工具输出折叠">
          {(
            [
              { value: 'off', label: '关闭', desc: '逐字回旧行为：所有工具结果原样进模型。' },
              { value: 'shadow', label: '只记账（缺省）', desc: '只计算并记录能省多少，模型看到的与旧行为逐字相同。' },
              { value: 'on', label: '开启', desc: '真的折叠；原文可回取。建议先看 shadow 账、确认质量不降再开。' },
            ] as const
          ).map((o) => (
            <button
              key={o.value}
              type="button"
              onClick={() => void p.changeToolFoldMode(o.value)}
              aria-pressed={p.toolFoldMode === o.value}
              title={o.desc}
              className={triBtn(p.toolFoldMode === o.value)}
            >
              {o.label}
            </button>
          ))}
        </div>
        <p className="text-xs text-ink-mute mt-2">
          关闭/只记账都不会改变模型输入；「开启」只折 shell/网页/列表类工具，<b>不折</b> read_file、错误码与验收结论。
        </p>
        {/* A/B 的结论必须跟开关放在一起——否则"为什么还没开"只能靠人猜 */}
        <div className="mt-3 rounded-control border border-line bg-paper px-3 py-2 text-xs">
          <span className="font-medium text-ink-soft">A/B 对照</span>
          {p.toolFoldAbErr ? (
            <span className="text-bad">读取失败：{p.toolFoldAbErr}</span>
          ) : p.toolFoldAb == null ? (
            <span className="text-ink-mute">未读取（main 未返回或本版无该 IPC）</span>
          ) : !p.toolFoldAb.found ? (
            <span className="text-ink-mute">未跑过——{p.toolFoldAb.reason ?? '无结果'}</span>
          ) : (
            <span className="text-ink-soft">
              {' '}
              {p.toolFoldAb.tasks} 个任务 / {p.toolFoldAb.pairs} 对 · token 中位{' '}
              <span className={(p.toolFoldAb.medianDeltaPct ?? 0) < 0 ? 'text-ok' : 'text-warn'}>
                {(p.toolFoldAb.medianDeltaPct ?? 0) > 0 ? '+' : ''}
                {p.toolFoldAb.medianDeltaPct ?? '—'}%
              </span>{' '}
              · 质量 {p.toolFoldAb.qualityOk ? '通过' : '未全过'} · 验收 {p.toolFoldAb.acceptanceOk ? '通过' : '未全过'}{' '}
              <span
                className={`ml-1 px-1.5 py-0.5 rounded-full ${
                  p.toolFoldAb.decision === 'can_flip' ? 'bg-ok-soft text-ok' : 'bg-warn-soft text-warn'
                }`}
              >
                {p.toolFoldAb.decision === 'can_flip' ? '可以切开启' : '保持只记账'}
              </span>
              {p.toolFoldAb.note ? <span className="block mt-1 text-ink-mute">{p.toolFoldAb.note}</span> : null}
            </span>
          )}
        </div>
      </div>

      {/* S5 确定性压缩层接进历史尾部；缺省只记账，不改变模型输入 */}
      <div className={card} id={blockAnchor('context-compress')}>
        <h3 className="font-semibold mb-1 flex items-center gap-2">
          <Scissors className="w-4 h-4" />
          上下文确定性压缩
        </h3>
        <p className="text-xs text-ink-mute mb-3">
          历史尾部里的大段终端 / diff / 日志，在进模型前按确定规则折成「头 + 尾 + 计数」。缺省开启：真折叠、原文先落本机、可按句柄回取；需要时可一键回退到只记账。<b>只作用于续跑的历史回放：首跑没有历史，不会生效；有 LLM 摘要时由摘要接管。</b>
        </p>
        <div className="flex flex-wrap gap-2" role="group" aria-label="上下文确定性压缩">
          {(
            [
              { value: 'off', label: '关闭', desc: '完全不看历史尾部，逐字回旧行为。' },
              { value: 'shadow', label: '只记账', desc: '只计算并记录能折多少，模型看到的与旧行为逐字相同。' },
              { value: 'on', label: '开启（缺省）', desc: '真的折叠；原文先落本机，按句柄可回取。' },
            ] as const
          ).map((o) => (
            <button
              key={o.value}
              type="button"
              onClick={() => void p.changeContextCompressMode(o.value)}
              aria-pressed={p.contextCompressMode === o.value}
              title={o.desc}
              className={triBtn(p.contextCompressMode === o.value)}
            >
              {o.label}
            </button>
          ))}
        </div>
        <p className="text-xs text-ink-mute mt-2">关闭/只记账都不改变模型输入；认不出类型、压完不更小、落盘失败时一律原文照旧（fail-open）。</p>
      </div>

      {/* run 内历史压缩/滑动窗口——缺省 off；先 shadow 看账，再切 on */}
      <div className={card} id={blockAnchor('run-compact')}>
        <h3 className="font-semibold mb-1 flex items-center gap-2">
          <Scissors className="w-4 h-4" />
          Run 内历史压缩
        </h3>
        <p className="text-xs text-ink-mute mb-3">
          一个 run 内每 4 步把更早的工具结果折成「头 + 省略 + 尾」，原文留在本轮临时仓，需要时用{' '}
          <code className="font-mono">retrieve_tool_output</code> 回取。off = 旧单次 streamText（缺省）；shadow = 只记账；on = 真替换。主进程消费，下一个任务生效。
        </p>
        <div className="flex flex-wrap gap-2" role="group" aria-label="Run 内历史压缩">
          {(
            [
              { value: 'off', label: '关闭（缺省）', desc: '逐字回旧行为：一次 streamText 跑完，不压缩 run 内历史。' },
              { value: 'shadow', label: '只记账', desc: '走逐步循环但只记录能省多少，消息逐字不变。' },
              { value: 'on', label: '开启', desc: '真的压缩旧工具结果；原文可回取。建议先看 shadow 的 40 步 A/B 账再开。' },
            ] as const
          ).map((o) => (
            <button
              key={o.value}
              type="button"
              onClick={() => void p.changeRunCompactMode(o.value)}
              aria-pressed={p.runCompactMode === o.value}
              title={o.desc}
              className={triBtn(p.runCompactMode === o.value)}
            >
              {o.label}
            </button>
          ))}
        </div>
        <p className="text-xs text-ink-mute mt-2">
          受保护：全部 system 消息、最后 4 条工具结果、错误/写入证据；只折更早的 tool 正文，toolCallId 配对不破。首版缺省 off，没有 A/B 证据前不建议直接切 on。
        </p>
      </div>

      {/* 原文副本容量——上限 / 已用 / 已驱逐；读不到如实说，不补 0 */}
      <div className={card} id={blockAnchor('context-payload')}>
        <h3 className="font-semibold mb-1 flex items-center gap-2">
          <HardDrive className="w-4 h-4" />
          原文副本留存
        </h3>
        <p className="text-xs text-ink-mute mb-2">
          被压缩/被裁掉的原文只存本机 SQLite（不上传）；句柄永驻、正文可驱逐。这里只报容量口径，不报「省了多少」。
        </p>
        {p.payloadUsageErr ? (
          <p className="text-xs text-bad">读不到：{p.payloadUsageErr}</p>
        ) : !p.payloadUsage ? (
          <p className="text-xs text-ink-mute">未读取</p>
        ) : p.payloadUsage.ok === false ? (
          <p className="text-xs text-bad">读不到：{p.payloadUsage.error || '存储不可用'}（不把降级全零当成 0 条）</p>
        ) : (
          <div className="text-xs text-ink-soft space-y-0.5">
            <p>
              已用 <span className="font-mono">{fmtBytes(p.payloadUsage.usedBytes)}</span> / 上限{' '}
              <span className="font-mono">{fmtBytes(p.payloadUsage.capBytes)}</span>
            </p>
            <p>
              句柄 <span className="font-mono">{p.payloadUsage.liveRows}</span> 条 · 已驱逐{' '}
              <span className="font-mono">{p.payloadUsage.evictedRows}</span> 条（共 {p.payloadUsage.rows} 条）
            </p>
          </div>
        )}
        <div className="mt-2 flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => void p.loadPayloadUsage()}
            className="text-xs px-2 py-0.5 rounded border border-line-strong text-ink-soft hover:bg-paper"
          >
            刷新
          </button>
          {/* 计划 B6 的「清理」——只清正文，不删句柄（不可撤销，故走确认框） */}
          <button
            type="button"
            onClick={() => void p.clearPayloads()}
            disabled={!p.payloadUsage || p.payloadUsage.ok === false || p.payloadUsage.liveRows === 0}
            title={
              !p.payloadUsage || p.payloadUsage.ok === false
                ? '容量读不到时不提供清理'
                : p.payloadUsage.liveRows === 0
                  ? '没有可清理的正文'
                  : '清空已存正文（句柄保留；不可撤销）'
            }
            className="text-xs px-2 py-0.5 rounded border border-warn/30 text-warn hover:bg-warn-soft disabled:opacity-50 disabled:cursor-not-allowed"
          >
            清理原文副本
          </button>
          {p.payloadClearMsg && <span className="text-xs text-ink-mute">{p.payloadClearMsg}</span>}
        </div>
      </div>
    </>
  );
}
