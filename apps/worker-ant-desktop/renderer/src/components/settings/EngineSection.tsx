/**
 * zx_20261208_1 S1「一屏一事」·分区三：**引擎与调度**。
 *
 * 这一区只承担一个决策：「任务怎么跑」。全部「主进程消费、下一个任务生效」的开关都在这里，
 * 一屏之内彼此可比——不必再来回滚着比「这个开了会不会被那个拦住」。
 *   · 调度顺序 / 任务拆解 / 命令执行（跑的形状）；
 *   · 策略引擎 / 模型能力把关已在「模型与服务」，本区保留策略阈值；
 *   · 多机协同编排 / 项目业务知识（往外派、往里带）。
 *
 * 文案与写口**自 `SettingsPage.tsx` 原样搬来**；策略键名仍由 main `policy-keys` 一处供（不手抄第二份）。
 */
import { GitBranch, ListTree, Terminal, Shield, BookOpen } from 'lucide-react';
import type { Dispatch, SetStateAction } from 'react';
import Switch from './Switch';
import { blockAnchor } from '../../lib/settingsNav';
import { POLICY_OVERRIDES } from '../../../../src/main/core/policy-keys.js';

export interface EngineSectionProps {
  criticalPath: boolean;
  toggleCriticalPath: (on: boolean) => Promise<void>;
  planAutoDecompose: boolean;
  togglePlanAutoDecompose: (on: boolean) => Promise<void>;
  shellMultiSegment: boolean;
  toggleShellMultiSegment: (on: boolean) => Promise<void>;
  killBackgroundOnExit: boolean;
  toggleKillBackgroundOnExit: (on: boolean) => Promise<void>;
  policyCheck: boolean;
  togglePolicyCheck: (on: boolean) => Promise<void>;
  /** zx_20261213_1 F22：探索类命令硬上限（0 = 按步数/形态派生）。 */
  explorationHardCap: string;
  setExplorationHardCap: Dispatch<SetStateAction<string>>;
  commitExplorationHardCap: (raw: string) => Promise<void>;
  policyNums: Record<string, string>;
  setPolicyNums: Dispatch<SetStateAction<Record<string, string>>>;
  commitPolicyNum: (key: string, raw: string, min: number, max: number) => Promise<void>;
  /** 五个 `policy.*` 数值键的中文名与钳位（词表在页面一处，随 props 下发）。 */
  POLICY_NUM_LABELS: Record<string, { label: string; desc: string; min: number; max: number }>;
  orchMode: string;
  commitOrchMode: (mode: string) => Promise<void>;
  orchModes: string[];
  ORCH_LABEL: Record<string, string>;
  autoDispatch: boolean;
  toggleAutoDispatch: (on: boolean) => Promise<void>;
  autoPolicy: { source: 'explicit' | 'default'; reason: string } | null;
  profileAutoBootstrap: boolean;
  toggleProfileAutoBootstrap: (on: boolean) => Promise<void>;
}

export default function EngineSection(p: EngineSectionProps) {
  const card = 'bg-surface rounded-control border p-6';
  return (
    <>
      {/* 调度顺序——同优先级时长依赖链先启动 */}
      <div className={card} id={blockAnchor('sched')}>
        <h3 className="font-semibold mb-1 flex items-center gap-2">
          <GitBranch className="w-4 h-4" />
          调度顺序
        </h3>
        <p className="text-xs text-ink-mute mb-3">决定"先跑谁"。主进程消费，下一次调度生效。</p>
        <div className="flex items-center justify-between gap-3 sm:gap-4">
          <div>
            <p className="text-sm font-medium">
              关键路径优先
              <span className="ml-1 text-meta px-1 py-0.5 rounded bg-warn-soft text-warn align-middle">主进程</span>
            </p>
            <p className="text-xs text-ink-mute mt-0.5">
              同优先级时，依赖链更长的任务先启动（长链早动工，整条链更早收尾）。关 ⇒ 回到「优先级 + 创建时间」旧序。
            </p>
          </div>
          <Switch on={p.criticalPath} onToggle={p.toggleCriticalPath} label="关键路径优先" />
        </div>
      </div>

      {/* 计划自动拆解——引擎"到点即拆"的开关 */}
      <div className={card} id={blockAnchor('decompose')}>
        <h3 className="font-semibold mb-1 flex items-center gap-2">
          <ListTree className="w-4 h-4" />
          任务拆解
        </h3>
        <p className="text-xs text-ink-mute mb-3">计划类任务到点即拆为可执行子任务（模板或 LLM 规划）。主进程消费，下一个任务生效。</p>
        <div className="flex items-center justify-between gap-3 sm:gap-4">
          <div>
            <p className="text-sm font-medium">
              计划自动拆解
              <span className="ml-1 text-meta px-1 py-0.5 rounded bg-warn-soft text-warn align-middle">主进程</span>
            </p>
            <p className="text-xs text-ink-mute mt-0.5">
              关 ⇒ 引擎不再代拆，只有模型主动进入「计划模式」时才拆（逐字回旧行为）。 修复/排查类任务另有模板守卫跳过套模板拆解，与本开关无关。
            </p>
          </div>
          <Switch on={p.planAutoDecompose} onToggle={p.togglePlanAutoDecompose} label="计划自动拆解" />
        </div>
      </div>

      {/* 多段命令——语法（有分隔符）不等于权限（要 sudo）；开关必须有 GUI 读写口 */}
      <div className={card} id={blockAnchor('shell')}>
        <h3 className="font-semibold mb-1 flex items-center gap-2">
          <Terminal className="w-4 h-4" />
          命令执行
        </h3>
        <p className="text-xs text-ink-mute mb-3">决定智能体执行通用命令时如何读分隔符。主进程消费，下一次工具调用生效。</p>
        <div className="flex items-center justify-between gap-3 sm:gap-4">
          <div>
            <p className="text-sm font-medium">
              多段命令逐段校验
              <span className="ml-1 text-meta px-1 py-0.5 rounded bg-warn-soft text-warn align-middle">主进程</span>
            </p>
            <p className="text-xs text-ink-mute mt-0.5">
              开 ⇒ 允许用「;」「&amp;&amp;」「||」连接多条命令，但每一段都逐段检查（破坏性/系统管理/解释器/非法字符）。
              关 ⇒ 分隔符一律拒绝（逐字回旧行为）。
            </p>
          </div>
          <Switch on={p.shellMultiSegment} onToggle={p.toggleShellMultiSegment} label="多段命令逐段校验" />
        </div>
        <div className="flex items-center justify-between gap-3 sm:gap-4 mt-4 pt-4 border-t border-line">
          <div>
            <p className="text-sm font-medium">
              退出时带走后台进程
              <span className="ml-1 text-meta px-1 py-0.5 rounded bg-warn-soft text-warn align-middle">主进程</span>
            </p>
            <p className="text-xs text-ink-mute mt-0.5">
              开 ⇒ 退出应用时结束工蚁启动、仍活着的后台进程组（仅限活动页「后台进程」账上的；外部进程不碰）。 关 ⇒ 退出后让它们继续跑。
            </p>
          </div>
          <Switch on={p.killBackgroundOnExit} onToggle={p.toggleKillBackgroundOnExit} label="退出时带走后台进程" />
        </div>
        {/* zx_20261213_1 F22：探索硬上限——此前只能改 DB；给出 GUI 读写口。 */}
        <div className="mt-4 pt-4 border-t border-line">
          <p className="text-sm font-medium">
            探索硬上限（次）
            <span className="ml-1 text-meta px-1 py-0.5 rounded bg-warn-soft text-warn align-middle">主进程</span>
          </p>
          <p className="text-xs text-ink-mute mt-0.5">
            bash / execute_command 的探索类调用硬上限；0 = 按本次步数与形态派生（缺省）。主进程消费，下一个任务生效。
          </p>
          <div className="flex items-center gap-2 mt-2">
            <input type="number" min={0} max={999} value={p.explorationHardCap}
              onChange={(e) => p.setExplorationHardCap(e.target.value)}
              onBlur={(e) => void p.commitExplorationHardCap(e.target.value)}
              className="w-28 px-2 py-1 border rounded-control text-sm" placeholder="0 = 派生" />
            <span className="text-micro text-ink-mute">次（0–999）</span>
          </div>
        </div>
      </div>

      {/* 策略引擎——阈值/窗口此前写死在源码，GUI 无处可调（只能 DB 直改） */}
      <div className={card} id={blockAnchor('policy')}>
        <h3 className="font-semibold mb-1 flex items-center gap-2">
          <Shield className="w-4 h-4" />
          策略引擎
        </h3>
        <p className="text-xs text-ink-mute mb-3">任务「执行前」的策略闸：项目近期失败过多则暂停/通知。主进程消费，下一个任务生效。留空 = 用内置缺省。</p>
        <div className="space-y-3">
          <div className="flex items-center justify-between gap-3 sm:gap-4">
            <div>
              <p className="text-sm font-medium">
                启用策略闸
                <span className="ml-1 text-meta px-1 py-0.5 rounded bg-warn-soft text-warn align-middle">主进程</span>
              </p>
              <p className="text-xs text-ink-mute mt-0.5">关 ⇒ 不读失败数、不评估任何策略（一键回退旧行为）。</p>
            </div>
            <Switch on={p.policyCheck} onToggle={p.togglePolicyCheck} label="启用策略闸" />
          </div>
          {POLICY_OVERRIDES.map((o) => {
            const m = p.POLICY_NUM_LABELS[o.key];
            const min = m?.min ?? 0;
            const max = m?.max ?? 99999;
            return (
              <div key={o.key} className="flex items-center justify-between gap-3 sm:gap-4">
                <div>
                  <p className="text-sm font-medium">
                    {m?.label ?? o.key}
                    <span className="ml-1 text-meta px-1 py-0.5 rounded bg-warn-soft text-warn align-middle">主进程</span>
                  </p>
                  {m?.desc && <p className="text-xs text-ink-mute mt-0.5">{m.desc}</p>}
                </div>
                <input
                  type="number"
                  min={min}
                  max={max}
                  value={p.policyNums[o.key] ?? ''}
                  placeholder="内置缺省"
                  onChange={(e) => p.setPolicyNums((prev) => ({ ...prev, [o.key]: e.target.value }))}
                  onBlur={(e) => void p.commitPolicyNum(o.key, e.target.value, min, max)}
                  className="w-28 px-2 py-1 border rounded text-sm text-right"
                />
              </div>
            );
          })}
        </div>
      </div>

      {/* 多机协同编排——把本机跑不过来的就绪子任务外派给网络里的他机 */}
      <div className={card} id={blockAnchor('orchestrate')}>
        <h3 className="font-semibold mb-1 flex items-center gap-2">
          <GitBranch className="w-4 h-4" />
          多机协同编排
        </h3>
        <p className="text-xs text-ink-mute mb-3">
          缺省关闭（不变更既有行为）。开启后，当本机该项目并发位已占满且仍有就绪子任务时，把溢出的（每拍至多 3 件）外派给协同网络里的他机执行；结果回传后本机如实收口并继续推进依赖链。仅在本机已入网且 Team 档已解锁时生效。
        </p>
        <div className="flex items-center justify-between gap-3 sm:gap-4">
          <div>
            <p className="text-sm font-medium">
              外派策略
              <span className="ml-1 text-meta px-1 py-0.5 rounded bg-warn-soft text-warn align-middle">主进程</span>
            </p>
            <p className="text-xs text-ink-mute mt-0.5">「跑得过来就不外派」——本机空闲时一律在本机跑。</p>
          </div>
          <select
            value={p.orchMode}
            onChange={(e) => void p.commitOrchMode(e.target.value)}
            className="px-2 py-1 border rounded text-sm"
          >
            {(p.orchModes.length ? p.orchModes : ['off', 'auto']).map((m) => (
              <option key={m} value={m}>
                {p.ORCH_LABEL[m] ?? m}
              </option>
            ))}
          </select>
        </div>
        {/* 建单即派——新建任务那一刻就交给擅长这类活的对端（三态：显式开 / 显式关 / Team+入网缺省开） */}
        <div className="flex items-center justify-between gap-3 sm:gap-4 mt-4 pt-4 border-t">
          <div>
            <p className="text-sm font-medium">
              建单即派
              <span className="ml-1 text-meta px-1 py-0.5 rounded bg-warn-soft text-warn align-middle">主进程</span>
            </p>
            <p className="text-xs text-ink-mute mt-0.5">
              团队版已解锁且本机已入网时<strong>默认开启</strong>，但只在<strong>本机满负荷</strong>时溢出——本机跑得动就先在本机跑；
              手动开启则不受余力限制，符合条件就派。可外派指：无父任务 / 无依赖 / 无附件 / 项目无本机工作目录 / 未触发模板拆解 / 形态可路由；派发失败<strong>不阻断建单</strong>，任务留在本机。仅对开启之后新建的任务生效。
            </p>
            {p.autoPolicy && (
              <p className="text-xs text-ink-mute mt-1">
                当前策略：{p.autoDispatch ? '已开启' : '未开启'}——{p.autoPolicy.reason}。
              </p>
            )}
          </div>
          <Switch on={p.autoDispatch} onToggle={p.toggleAutoDispatch} label="建单即派" />
        </div>
      </div>

      {/* 项目业务知识——画像首次自动成型（只建「本项目自身事实压缩成的画像」） */}
      <div className={card} id={blockAnchor('knowledge')}>
        <h3 className="font-semibold mb-1 flex items-center gap-2">
          <BookOpen className="w-4 h-4" />
          项目业务知识
        </h3>
        <p className="text-xs text-ink-mute mb-3">
          夜间巩固时，从项目已发生的任务、产出物与服务调用里派生出 200 token 的「项目画像」（确定性、零 LLM），新任务执行时自动带上。
        </p>
        <div className="flex items-center justify-between gap-3 sm:gap-4">
          <div>
            <p className="text-sm font-medium">
              项目画像自动成型
              <span className="ml-1 text-meta px-1 py-0.5 rounded bg-warn-soft text-warn align-middle">主进程</span>
            </p>
            <p className="text-xs text-ink-mute mt-0.5">
              关 ⇒ 不自动新建，首次仍由你在项目详情里手点生成（一键回退）。已有画像、导入画像与外来领域包都不受影响。
            </p>
          </div>
          <Switch on={p.profileAutoBootstrap} onToggle={p.toggleProfileAutoBootstrap} label="项目画像自动成型" />
        </div>
      </div>
    </>
  );
}
