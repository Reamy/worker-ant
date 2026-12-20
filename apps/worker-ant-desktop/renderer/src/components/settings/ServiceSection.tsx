/**
 * zx_20261208_1 S1「一屏一事」·分区一：**模型与服务**（高频在上：进门第一排）。
 *
 * 这一区只承担一个决策：「工蚁用谁来干活、一天能干多少」。
 *   · ANS 服务配置（凭据三态如实上屏 + 真探针测试连接）；
 *   · 模型选型（成本上限）/ 机器并发 / 执行时限（三个数值闸）；
 *   · 模型能力把关（硬需缺则该拒，而不是静默降级）。
 *
 * 判据、请求、文案全部**自 `SettingsPage.tsx` 原样搬来**（S1 只做分区，不改语义）：
 * 每个开关的真源仍在库（`settings:set`），本组件只上屏与报点。
 */
import { Globe, Cpu, Timer, Check, Gauge } from 'lucide-react';
import type { Dispatch, SetStateAction } from 'react';
import { Button, SkeletonText } from '../ui';
import Switch from './Switch';
import { blockAnchor } from '../../lib/settingsNav';
import MemoryConsolidationSetting from './MemoryConsolidationSetting';

/** 本区需要的状态与提交口（全部来自页面，组件自身不持有业务状态）。 */
export interface ServiceSectionProps {
  ansLoaded: boolean;
  ansStatus: { configured: boolean; isDev: boolean } | null;
  ansConfig: { ans_server_url: string; ans_api_key: string; ans_secret_key: string };
  setAnsConfig: Dispatch<SetStateAction<{ ans_server_url: string; ans_api_key: string; ans_secret_key: string }>>;
  ansDefaultUrl: string;
  ansSecretSet: { apiKey: boolean; secretKey: boolean };
  showSecret: boolean;
  setShowSecret: (v: boolean) => void;
  ansSaved: boolean;
  handleSaveAns: () => Promise<void>;
  handleTestAns: () => Promise<void>;
  ansTestBusy: boolean;
  ansTest: { ok: boolean; text: string } | null;
  maxCostPer1k: string;
  setMaxCostPer1k: (v: string) => void;
  commitMaxCostPer1k: (raw: string) => Promise<void>;
  machineMaxConcurrency: string;
  setMachineMaxConcurrency: (v: string) => void;
  commitMachineMaxConcurrency: (raw: string) => Promise<void>;
  runTimeoutMin: string;
  setRunTimeoutMin: (v: string) => void;
  commitRunTimeoutMin: (raw: string) => Promise<void>;
  acceptanceTimeoutSec: string;
  setAcceptanceTimeoutSec: (v: string) => void;
  commitAcceptanceTimeoutSec: (raw: string) => Promise<void>;
  budgetHardRatio: string;
  setBudgetHardRatio: (v: string) => void;
  commitBudgetHardRatio: (raw: string) => Promise<void>;
  capGate: boolean;
  toggleCapGate: (on: boolean) => Promise<void>;
  strictFallback: boolean;
  toggleStrictFallback: (on: boolean) => Promise<void>;
  /** zx_20261217_2 S4：评价标准卡硬闸（缺省关 ⇔ 影子模式；开 ⇒ rubric 总分替换基础分）。 */
  qualityRubric: boolean;
  toggleQualityRubric: (on: boolean) => Promise<void>;
  /** zx_20261217_4 S1「可达」：节点私网可达地址共享（缺省关；开 ⇒ 心跳带本机私网地址，ANS 台账 reach_addr）。 */
  reachabilityShare: boolean;
  toggleReachabilityShare: (on: boolean) => Promise<void>;
}

export default function ServiceSection(p: ServiceSectionProps) {
  const card = 'bg-surface rounded-control border p-6';
  return (
    <>
      {/* ANS 服务配置 */}
      <div className={card} id={blockAnchor('ans')}>
        <h3 className="font-semibold mb-4 flex items-center gap-2">
          <Globe className="w-4 h-4" />
          ANS 服务配置
        </h3>
        {!p.ansLoaded ? (
          <SkeletonText lines={4} />
        ) : (
          <div className="space-y-3">
            {/* zx_20261005 M16: 凭据三态如实上屏——未配置是**生产首启的正常态**，须引导而非沉默 */}
            {p.ansStatus &&
              (p.ansStatus.configured ? null : p.ansStatus.isDev ? (
                <p className="text-xs text-ink-mute">
                  开发构建：未配置时使用内置开发凭据（dev-key / dev-secret，仅本机 ANS）。
                </p>
              ) : (
                <p className="text-sm text-warn bg-warn-soft border border-warn/30 rounded-control px-3 py-2">
                  尚未配置 ANS 凭据，无法连接 ANS 资源服务。请填写下方 API Key 与 Secret Key（发布构建不使用内置开发凭据）。
                </p>
              ))}
            <div>
              <label className="block text-sm font-medium mb-1">服务地址</label>
              <input
                value={p.ansConfig.ans_server_url}
                onChange={(e) => p.setAnsConfig({ ...p.ansConfig, ans_server_url: e.target.value })}
                className="w-full max-w-md px-3 py-2 border rounded-control text-sm font-mono focus:outline-none focus:ring-2 focus:ring-accent"
                placeholder={p.ansDefaultUrl || 'http://localhost:27183'}
              />
            </div>
            <div>
              <label className="block text-sm font-medium mb-1">API Key</label>
              <input
                value={p.ansConfig.ans_api_key}
                onChange={(e) => p.setAnsConfig({ ...p.ansConfig, ans_api_key: e.target.value })}
                placeholder={p.ansSecretSet.apiKey ? '已配置（留空不修改）' : '未配置'}
                className="w-full max-w-md px-3 py-2 border rounded-control text-sm font-mono focus:outline-none focus:ring-2 focus:ring-accent"
              />
            </div>
            <div>
              <label className="block text-sm font-medium mb-1">Secret Key</label>
              <div className="flex items-center gap-2">
                <input
                  type={p.showSecret ? 'text' : 'password'}
                  value={p.ansConfig.ans_secret_key}
                  onChange={(e) => p.setAnsConfig({ ...p.ansConfig, ans_secret_key: e.target.value })}
                  placeholder={p.ansSecretSet.secretKey ? '已配置（留空不修改）' : '未配置'}
                  className="w-full max-w-md px-3 py-2 border rounded-control text-sm font-mono focus:outline-none focus:ring-2 focus:ring-accent"
                />
                <button onClick={() => p.setShowSecret(!p.showSecret)} className="text-xs text-ink-mute hover:text-ink-soft">
                  {p.showSecret ? '隐藏' : '显示'}
                </button>
              </div>
            </div>
            <div className="flex items-center gap-2 flex-wrap">
              <Button
                variant="primary"
                onClick={p.handleSaveAns}
                icon={p.ansSaved ? <Check className="w-3.5 h-3.5" /> : undefined}
              >
                {p.ansSaved ? '已保存（即时生效）' : '保存配置'}
              </Button>
              {/* zx_20261112_1 B4「诊」：连得上没有，点一下就有真答案（受保护请求 + 三态 + 依据） */}
              <Button variant="secondary" data-ans-test onClick={p.handleTestAns} loading={p.ansTestBusy} loadingText="测试中...">
                测试连接
              </Button>
              {p.ansTest && (
                <span data-ans-test-result className={`text-xs ${p.ansTest.ok ? 'text-ok' : 'text-bad'}`}>
                  {p.ansTest.text}
                </span>
              )}
            </div>
            <p className="text-xs text-ink-mute">修改后立即生效，所有 ANS 资源页面将使用新配置重连。</p>
          </div>
        )}
      </div>

      {/* 模型选型成本上限——此前只有读端无写端（GUI 无处可点，只能 DB 直改） */}
      <div className={card} id={blockAnchor('model')}>
        <h3 className="font-semibold mb-1 flex items-center gap-2">
          <Cpu className="w-4 h-4" />
          模型选型
        </h3>
        <p className="text-xs text-ink-mute mb-3">
          向 ANS 申请模型时附带的成本上限；ANS 按「输入+输出单价之和 ≤ 该值」筛模型。主进程消费，下一个任务生效。
          {/* zx_20261013_2 批四（维特根斯坦·语言游戏）:「美元」在「模型单价」与「任务预算」**两场游戏**里指的不是一回事 */}
          <br />
          币种说明：这里的「美元」是**模型的单位价格**（ANS 定价基准即美元），
          <span className="text-ink-mute">与任务/项目预算的「¥ 人民币」是两回事</span>
          ——这一栏筛的是模型贵不贵，不是本任务能花多少钱。
        </p>
        <div className="flex items-center justify-between gap-3 sm:gap-4">
          <div>
            <p className="text-sm font-medium">
              模型单价上限（美元 / 1k tokens，按 ANS 定价）
              <span className="ml-1 text-meta px-1 py-0.5 rounded bg-warn-soft text-warn align-middle">主进程</span>
            </p>
            <p className="text-xs text-ink-mute mt-0.5">
              留空 = 不设上限（所有在册模型都参与匹配）。填 <span className="font-mono">0</span> 不是「不限」而是「只要免费模型」，会把付费模型一次筛没，故按未配置处理；非数字同样按未配置处理。
            </p>
          </div>
          <input
            type="number"
            min={0}
            step="0.001"
            value={p.maxCostPer1k}
            placeholder="未配置"
            onChange={(e) => p.setMaxCostPer1k(e.target.value)}
            onBlur={(e) => p.commitMaxCostPer1k(e.target.value)}
            className="w-28 px-2 py-1 border rounded text-sm text-right"
          />
        </div>
      </div>

      {/* 机器级并发上限——此前项目闸只管「一个项目几个」，整机总量无上限 */}
      <div className={card} id={blockAnchor('concurrency')}>
        <h3 className="font-semibold mb-1 flex items-center gap-2">
          <Cpu className="w-4 h-4" />
          机器并发
        </h3>
        <p className="text-xs text-ink-mute mb-3">
          整台机器同时能跑几个任务（跨所有项目合计）。到上限时新任务退回队列、指数退避后重试，
          <span className="text-ink-mute">不会被打断正在跑的任务</span>。主进程消费，下一次认领生效。
        </p>
        <div className="flex items-center justify-between gap-3 sm:gap-4">
          <div>
            <p className="text-sm font-medium">
              机器并发上限
              <span className="ml-1 text-meta px-1 py-0.5 rounded bg-warn-soft text-warn align-middle">主进程</span>
            </p>
            <p className="text-xs text-ink-mute mt-0.5">留空 = 按 CPU 核数派生（核数-1，最低 2、最高 8）。非数字或 ≤0 同样退回派生值。</p>
          </div>
          <input
            type="number"
            min={1}
            step="1"
            value={p.machineMaxConcurrency}
            placeholder="按 CPU 派生"
            onChange={(e) => p.setMachineMaxConcurrency(e.target.value)}
            onBlur={(e) => p.commitMachineMaxConcurrency(e.target.value)}
            className="w-28 px-2 py-1 border rounded text-sm text-right"
          />
        </div>
      </div>

      {/* 单轮执行时限——本地超时不再被记成 AI SDK 故障 */}
      <div className={card} id={blockAnchor('run-timeout')}>
        <h3 className="font-semibold mb-1 flex items-center gap-2">
          <Timer className="w-4 h-4" />
          执行时限
        </h3>
        <p className="text-xs text-ink-mute mb-3">
          单轮 AI 执行的绝对时长上限。到点会落「单轮执行超时」并保留进度，
          <span className="text-ink-mute">不当作 AI 引擎故障、不消耗 SDK 重试额度</span>；恢复后继续。主进程消费，下一次执行生效。
        </p>
        <div className="flex items-center justify-between gap-3 sm:gap-4">
          <div>
            <p className="text-sm font-medium">
              单轮执行时限（分钟）
              <span className="ml-1 text-meta px-1 py-0.5 rounded bg-warn-soft text-warn align-middle">主进程</span>
            </p>
            <p className="text-xs text-ink-mute mt-0.5">
              缺省 10 分钟；code 形态引擎侧自动 ×3（即 30 分钟）。可填 1–60；空/非法按 10 处理。若任务常跑全量构建/测试，可调大或拆成更小的任务。
            </p>
          </div>
          <input
            type="number"
            min={1}
            max={60}
            step="1"
            value={p.runTimeoutMin}
            onChange={(e) => p.setRunTimeoutMin(e.target.value)}
            onBlur={(e) => p.commitRunTimeoutMin(e.target.value)}
            className="w-24 px-2 py-1 border rounded text-sm text-right"
          />
        </div>
        {/* zx_20261216_1 B2（M-10）：验收核对超时——此前有键无 GUI 口（只能直接改 DB） */}
        <MemoryConsolidationSetting />
        <div className="mt-4 pt-4 border-t flex items-center justify-between gap-3 sm:gap-4">
          <div>
            <p className="text-sm font-medium">
              验收核对超时（秒）
              <span className="ml-1 text-meta px-1 py-0.5 rounded bg-warn-soft text-warn align-middle">主进程</span>
            </p>
            <p className="text-xs text-ink-mute mt-0.5">
              finalize 验收核对 LLM 调用超时（超时可按超时类型重试一次）。缺省 600 秒，可填 30–1800；空/非法按 600 处理。长方案 + 大证据体在慢端点下可能需 200s+（旧缺省 180s 会误判超时暂停）。下一次验收生效。
            </p>
          </div>
          <input
            type="number"
            min={30}
            max={1800}
            step="1"
            value={p.acceptanceTimeoutSec}
            onChange={(e) => p.setAcceptanceTimeoutSec(e.target.value)}
            onBlur={(e) => p.commitAcceptanceTimeoutSec(e.target.value)}
            className="w-24 px-2 py-1 border rounded text-sm text-right"
          />
        </div>
      </div>

      {/* zx_20261210_2 S5：预算硬闸（token/费用取严，0=关；缺省 2 倍） */}
      <div className={card}>
        <h3 className="font-semibold mb-1 flex items-center gap-2">
          <Gauge className="w-4 h-4" />
          预算硬闸
        </h3>
        <p className="text-xs text-ink-mute mb-3">
          单任务 token/费用取严后超过该倍数即真暂停（`policy_paused`，可恢复）；0 = 关闭。既有 95%/98% 档只禁工具不停止运行，本闸负责“知止”。
        </p>
        <div className="flex items-center justify-between gap-3 sm:gap-4">
          <div>
            <p className="text-sm font-medium">预算硬闸倍数</p>
            <p className="text-xs text-ink-mute mt-0.5">缺省 2.0（200%）；0 = 关闭；可填 0–10，空/非法按 2 处理。</p>
          </div>
          <input
            type="number"
            min={0}
            max={10}
            step="0.5"
            value={p.budgetHardRatio}
            onChange={(e) => p.setBudgetHardRatio(e.target.value)}
            onBlur={(e) => p.commitBudgetHardRatio(e.target.value)}
            className="w-24 px-2 py-1 border rounded text-sm text-right"
          />
        </div>
      </div>

      {/* 模型能力把关——选型后若最终在用模型缺本任务**硬需**能力，如实拒而非静默降级 */}
      <div className={card} id={blockAnchor('capability')}>
        <h3 className="font-semibold mb-1 flex items-center gap-2">
          <Cpu className="w-4 h-4" />
          模型能力把关
        </h3>
        <p className="text-xs text-ink-mute mb-3">
          任务「选型定稿」之后、执行之前：若最终在用的模型缺本任务**硬需**能力（vision/chat/function-calling），则**如实拒并写「[选型失败]」**，而不是让装配层省略图片把缺口掩盖过去。软需能力（code/reasoning）缺则允许续跑（如实记账）。主进程消费，下一个任务生效。
        </p>
        <div className="flex items-center justify-between gap-3 sm:gap-4">
          <div>
            <p className="text-sm font-medium">
              启用能力把关
              <span className="ml-1 text-meta px-1 py-0.5 rounded bg-warn-soft text-warn align-middle">主进程</span>
            </p>
            <p className="text-xs text-ink-mute mt-0.5">关 ⇒ 硬需缺也不拦，逐字回「只记不拦」旧行为（一键回退）。</p>
          </div>
          <Switch on={p.capGate} onToggle={p.toggleCapGate} label="启用能力把关" />
        </div>
        {/* 备用缺硬需的处置——缺省「降级继续但如实告知」，可 opt-in 改为如实拒 */}
        <div className="flex items-center justify-between gap-3 sm:gap-4 mt-4 pt-4 border-t">
          <div>
            <p className="text-sm font-medium">
              严格备用（缺硬需即拒）
              <span className="ml-1 text-meta px-1 py-0.5 rounded bg-warn-soft text-warn align-middle">主进程</span>
            </p>
            <p className="text-xs text-ink-mute mt-0.5">
              主模型探活未通过、换到的备用缺本任务硬需能力时： 关（缺省）⇒ 仍降级继续，但会话里如实写「[降级选型]」并说明这单会怎样降级（并经 IM 通道告知）；
              开 ⇒ 如实拒并写「[选型失败]」，不静默降级。主进程消费，下一个任务生效。
            </p>
          </div>
          <Switch on={p.strictFallback} onToggle={p.toggleStrictFallback} label="严格备用（缺硬需即拒）" />
        </div>
        {/* zx_20261217_2 S4：评价标准卡接入执行链——缺省关（影子模式），一键可回滚 */}
        <div className="flex items-center justify-between gap-3 sm:gap-4 mt-4 pt-4 border-t">
          <div>
            <p className="text-sm font-medium">
              评价标准卡硬闸（按五维标准卡计分）
              <span className="ml-1 text-meta px-1 py-0.5 rounded bg-warn-soft text-warn align-middle">主进程</span>
            </p>
            <p className="text-xs text-ink-mute mt-0.5">
              关（缺省）⇒ 影子模式：只把五维标准卡记分落账（context_json.quality_rubric），既有质量分与 CAP 压降逐字不变；
              开 ⇒ 以标准卡总分替换基础分（CAP0–CAP3 压降仍生效）。主进程消费，下一个任务生效；一键可回滚关。
            </p>
          </div>
          <Switch on={p.qualityRubric} onToggle={p.toggleQualityRubric} label="评价标准卡硬闸" />
        </div>
        {/* zx_20261217_4 S1「可达」：节点私网可达地址共享——缺省关；只上送私网地址、不进能力卡与门牌 */}
        <div className="flex items-center justify-between gap-3 sm:gap-4 mt-4 pt-4 border-t">
          <div>
            <p className="text-sm font-medium">
              共享私网可达地址
              <span className="ml-1 text-meta px-1 py-0.5 rounded bg-warn-soft text-warn align-middle">主进程</span>
            </p>
            <p className="text-xs text-ink-mute mt-0.5">
              关（缺省）⇒ 心跳不带地址（集群台账 reach_addr 为 null）；开 ⇒ 本机私网 IPv4 与入站门监听端口随心跳上送 ANS，
              仅同账号集群经 /api/v1/nodes 可见，不进能力卡、门牌与日志。主进程消费，下一跳心跳生效。
            </p>
          </div>
          <Switch on={p.reachabilityShare} onToggle={p.toggleReachabilityShare} label="共享私网可达地址" />
        </div>
      </div>
    </>
  );
}
