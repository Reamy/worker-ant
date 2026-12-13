/**
 * zx_20261208_1 S1「一屏一事」·分区二：**通知与 IM**（高频：每天都在改）。
 *
 * 这一区只承担一个决策：「什么时候打扰我、打扰发到哪」。
 *   · 桌面通知（免打扰总开关 / 关键事态原生通知 / 免打扰时段）；
 *   · 提示音（总开关 + 按事件类静音）；
 *   · IM 通知（创建人定向 / 暂停提醒 / 出站补发窗口）；
 *   · 成果展示（`deliverable.*`：决定「成果长什么样」，属「你看到什么」这一类，归此区）。
 *
 * 文案与写口**自 `SettingsPage.tsx` 原样搬来**（S1 只分区不改语义）；选项词表取 `lib/settings-options.ts`。
 */
import { Bell, Package } from 'lucide-react';
import type { Dispatch, SetStateAction } from 'react';
import Switch from './Switch';
import { blockAnchor } from '../../lib/settingsNav';
import { DELIV_OPTS, IM_OPTS } from '../../lib/settings-options';

export interface NotifySectionProps {
  sysNotif: boolean;
  toggleSysNotif: (on: boolean) => Promise<void>;
  dnd: boolean;
  toggleDnd: (on: boolean) => Promise<void>;
  quietStart: string;
  quietEnd: string;
  setQuietHour: (which: 'start' | 'end', v: string) => Promise<void>;
  quietMuteCritical: boolean;
  toggleQuietMuteCritical: (on: boolean) => Promise<void>;
  soundEnabled: boolean;
  toggleSoundGlobal: (on: boolean) => Promise<void>;
  snd: { completed: boolean; failed: boolean; await: boolean };
  toggleSoundClass: (cls: 'completed' | 'failed' | 'await', on: boolean) => Promise<void>;
  imOpts: Record<string, boolean>;
  toggleIm: (key: string, on: boolean) => Promise<void>;
  outboxRetryMin: string;
  setOutboxRetryMin: Dispatch<SetStateAction<string>>;
  commitOutboxMinutes: (raw: string) => Promise<void>;
  delivOpts: Record<string, boolean>;
  toggleDeliv: (key: string, on: boolean) => Promise<void>;
}

export default function NotifySection(p: NotifySectionProps) {
  const card = 'bg-surface rounded-control border p-6';
  return (
    <>
      {/* 桌面原生通知开关 */}
      <div className={card} id={blockAnchor('notify')}>
        <h3 className="font-semibold mb-4 flex items-center gap-2">
          <Bell className="w-4 h-4" />
          桌面通知
        </h3>
        {/* 全局免打扰总开关——六路(OS横幅/toast/声音/铃点/dock/需处理)降为一路中心记录 */}
        <div className="mb-4 flex items-center justify-between gap-3 sm:gap-4">
          <div>
            <p className="text-sm font-medium">免打扰总开关</p>
            <p className="text-xs text-ink-mute mt-1">
              开启后不再弹原生横幅 / 应用内 toast / 提示音；事件仍记录到通知中心·铃点·需处理列表（中心记录不丢）。改动即时生效。
            </p>
          </div>
          <Switch on={p.dnd} onToggle={p.toggleDnd} label="免打扰总开关" />
        </div>
        <div className="flex items-center justify-between gap-3 sm:gap-4">
          <div>
            <p className="text-sm font-medium">关键事态原生系统通知</p>
            <p className="text-xs text-ink-mute mt-1">
              聚焦窗口时以应用内提示为主（不弹系统横幅）；失焦/最小化时弹系统横幅（归一主通道）。任务失败 / 等待输入即时；完成仅在离开窗口时弹；正在观看该任务不打扰。
            </p>
          </div>
          <Switch on={p.sysNotif} onToggle={p.toggleSysNotif} label="关键事态原生系统通知" />
        </div>
        <p className="text-xs text-ink-mute mt-3">仅桌面端生效；开关即时生效，无需重启。</p>
        {/* 免打扰时段（完成类不弹，仅记录；失败/需输入仍弹） */}
        <div className="mt-4 pt-3 border-t border-line">
          <p className="text-sm font-medium mb-1">免打扰时段</p>
          <p className="text-xs text-ink-mute mb-2">
            该时段内任务完成不弹原生通知/应用内 toast（仍记录到通知中心）；失败与"需你输入"仍弹（守中）。设置改动即时生效，无需重启。
          </p>
          <div className="flex items-center gap-2 text-sm">
            <input
              type="time"
              value={p.quietStart}
              onChange={(e) => p.setQuietHour('start', e.target.value)}
              className="px-2 py-1 border rounded text-xs"
            />
            <span className="text-ink-mute">—</span>
            <input
              type="time"
              value={p.quietEnd}
              onChange={(e) => p.setQuietHour('end', e.target.value)}
              className="px-2 py-1 border rounded text-xs"
            />
            <button
              type="button"
              onClick={() => {
                void p.setQuietHour('start', '');
                void p.setQuietHour('end', '');
              }}
              className="text-xs text-ink-mute hover:text-ink-soft px-2"
            >
              清除（停用）
            </button>
          </div>
          {/* 安静时段关键态应用内静音选项（打扰矩阵可选项） */}
          <div className="mt-3 flex items-center justify-between gap-3 sm:gap-4">
            <div>
              <p className="text-sm font-medium">安静时段内也静音"失败/需输入"应用内提示</p>
              <p className="text-xs text-ink-mute mt-0.5">原生系统通知仍会弹出（关键事态守中）；仅收敛应用内 toast。勾选后即刻生效。</p>
            </div>
            <Switch on={p.quietMuteCritical} onToggle={p.toggleQuietMuteCritical} label="安静时段内也静音失败/需输入应用内提示" />
          </div>
        </div>
      </div>

      {/* 提示音（全局 + 分事件类，运行中即时生效；系统通知/应用内 toast 均受控） */}
      <div className={card} id={blockAnchor('sound')}>
        <h3 className="font-semibold mb-4 flex items-center gap-2">
          <Bell className="w-4 h-4" />
          提示音
        </h3>
        <div className="space-y-3">
          <div className="flex items-center justify-between gap-3 sm:gap-4">
            <div>
              <p className="text-sm font-medium">提示音总开关</p>
              <p className="text-xs text-ink-mute mt-0.5">关闭后原生系统通知与应用内 toast 均无声（仍会弹出）；改动即时生效。</p>
            </div>
            <Switch on={p.soundEnabled} onToggle={p.toggleSoundGlobal} label="提示音总开关" />
          </div>
          <div className="pt-3 border-t border-line space-y-2">
            <p className="text-xs text-ink-mute">按事件类静音（默认全开）：</p>
            {[
              { k: 'completed' as const, l: '任务完成' },
              { k: 'failed' as const, l: '任务失败' },
              { k: 'await' as const, l: '等待你输入' },
            ].map(({ k, l }) => (
              <div key={k} className="flex items-center justify-between gap-3 sm:gap-4">
                <p className="text-sm text-ink-soft">{l}</p>
                <Switch on={p.snd[k]} onToggle={(v) => void p.toggleSoundClass(k, v)} label={l} />
              </div>
            ))}
          </div>
        </div>
      </div>

      {/* IM 通知开关组——im.notify_to_creator / notify_pause_needed / outbox_retry_min 可回退真实可点 */}
      <div className={card} id={blockAnchor('im')}>
        <h3 className="font-semibold mb-1 flex items-center gap-2">
          <Bell className="w-4 h-4" />
          IM 通知
        </h3>
        <p className="text-xs text-ink-mute mb-3">
          控制任务关键通知（完成 / 失败 / 需人工介入暂停）经 IM 渠道投递给创建人的行为。主进程消费，下一次通知（或下一轮补发扫描）生效。
        </p>
        <div className="space-y-3">
          {IM_OPTS.map((o) => (
            <div key={o.key} className="flex items-center justify-between gap-3 sm:gap-4">
              <div>
                <p className="text-sm font-medium">
                  {o.label}
                  <span className="ml-1 text-meta px-1 py-0.5 rounded bg-warn-soft text-warn align-middle">主进程</span>
                </p>
                <p className="text-xs text-ink-mute mt-0.5">{o.desc}</p>
              </div>
              <Switch on={!!p.imOpts[o.key]} onToggle={(v) => void p.toggleIm(o.key, v)} label={o.label} />
            </div>
          ))}
          <div className="flex items-center justify-between gap-3 sm:gap-4">
            <div>
              <p className="text-sm font-medium">
                出站失败补发窗口（分钟）
                <span className="ml-1 text-meta px-1 py-0.5 rounded bg-warn-soft text-warn align-middle">主进程</span>
              </p>
              <p className="text-xs text-ink-mute mt-0.5">
                关键通知发送失败时落账，按 1/2/4 分钟退避重发（至多 3 次）；自落账起超过该窗口仍未达则放弃。0=关闭补发。留空/非法按 0 处理。
              </p>
            </div>
            <input
              type="number"
              min={0}
              max={1440}
              value={p.outboxRetryMin}
              onChange={(e) => p.setOutboxRetryMin(e.target.value)}
              onBlur={(e) => p.commitOutboxMinutes(e.target.value)}
              className="w-20 px-2 py-1 border rounded text-sm text-right"
            />
          </div>
        </div>
      </div>

      {/* 成果展示开关组——deliverable.* 可回退真实可点 */}
      <div className={card} id={blockAnchor('deliverable')}>
        <h3 className="font-semibold mb-1 flex items-center gap-2">
          <Package className="w-4 h-4" />
          成果展示
        </h3>
        <p className="text-xs text-ink-mute mb-3">
          控制「主要成果」在交付单 / 产出物列表 / 任务列表 / 就地抽屉中的呈现。renderer 即时生效；primary_auto 等主进程消费键在下一任务收口生效。
        </p>
        <div className="space-y-3">
          {DELIV_OPTS.map((o) => (
            <div key={o.key} className="flex items-center justify-between gap-3 sm:gap-4">
              <div>
                <p className="text-sm font-medium">
                  {o.label}
                  {o.mainConsumed && (
                    <span className="ml-1 text-meta px-1 py-0.5 rounded bg-warn-soft text-warn align-middle">主进程</span>
                  )}
                </p>
                <p className="text-xs text-ink-mute mt-0.5">{o.desc}</p>
              </div>
              <Switch on={!!p.delivOpts[o.key]} onToggle={(v) => void p.toggleDeliv(o.key, v)} label={o.label} />
            </div>
          ))}
        </div>
      </div>
    </>
  );
}
