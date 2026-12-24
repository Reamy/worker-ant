/**
 * zx_20261208_1 S1「一屏一事」·分区六：**许可与系统**（低频在后：一个月才动一次）。
 *
 * 这一区只承担一个决策：「我这台机器是什么档、还能装多少、怎么升级」。
 *   · 许可与激活（档位 / 状态 / 到期 / 云端权益 / 指纹 / 用量十维 / 定价与权益 / 能力对照 / 激活口）；
 *   · 示例项目 / 系统信息 / 自动更新 / 技术栈；
 *   · 高级设置：白名单里没有专属开关的布尔键（键由 main `BOOL_SETTING_KEYS` 派生，不手抄第二张名单）。
 *
 * 文案与写口**自 `SettingsPage.tsx` 原样搬来**；档位、定价、用量三份数字仍全部来自 main 侧真源
 * （`tier-catalog` / `pricing` / `tier-usage`）——本组件只上屏，不自行加档、不重算容量。
 */
import { Package, RefreshCw, Monitor, Cpu, ListTree } from 'lucide-react';
import { useEffect, useRef, useState, type Dispatch, type SetStateAction } from 'react';
import { Button } from '../ui';
import { ads as adsApi, license as licenseApi, usageReport as usageReportApi, type AdsStatePayload, type UsageReportStatePayload } from '../../lib/ipc';
import { Section } from '../ui/Card';
import Switch from './Switch';
import UsageBar from './UsageBar';
import BrowserOriginsSetting from './BrowserOriginsSetting';
import { blockAnchor } from '../../lib/settingsNav';
import {
  ADVANCED_BOOL_KEYS,
  ADVANCED_BOOL_LABELS,
  ADVANCED_GROUPS,
  ADVANCED_DEFAULT_OFF_KEYS,
  advancedGroupOf,
} from '../../lib/settings-options';
import { formatDbTime } from '../../lib/deliverable-view';
import { seatText } from '../../lib/seat-view';
import type { LicenseClaimResponse, LicensePricingPayload, LicenseStatus, FounderModeState } from '../../lib/ipc';
import type { CloudEntitlementPayload } from '../../../../src/main/ipc/license.ipc.js';
import type { TierCatalogPayload } from '../../../../src/main/core/tier-catalog.js';
import type { TierUsagePayload } from '../../../../src/main/core/tier-usage.js';

export interface LicenseSectionProps {
  lic: LicenseStatus | null;
  licInput: string;
  setLicInput: Dispatch<SetStateAction<string>>;
  licMsg: string;
  setLicMsg: (v: string) => void;
  licBusy: boolean;
  handleActivateLicense: () => Promise<void>;
  cloud: CloudEntitlementPayload | null;
  cloudText: string;
  cloudBusy: boolean;
  cloudMsg: string;
  refreshCloudEntitlement: () => Promise<void>;
  pricing: LicensePricingPayload | null;
  catalog: TierCatalogPayload | null;
  usage: TierUsagePayload | null;
  founder: FounderModeState | null;
  founderMsg: string;
  toggleFounder: (on: boolean) => Promise<void>;
  sampleMsg: string;
  sampleBusy: boolean;
  handleInstallSample: () => Promise<void>;
  handleRemoveSample: () => Promise<void>;
  appVersion: string;
  checking: boolean;
  updateMsg: string;
  updatePercent: number | null;
  handleCheckUpdate: () => Promise<void>;
  advBool: Record<string, boolean>;
  toggleAdvancedBool: (key: string, on: boolean) => Promise<void>;
  /** zx_20261220_1 S2：自助取件激活成功后把新许可状态交给设置页（刷新档位/用量）。 */
  onClaimActivated?: (next: LicenseStatus) => void;
}

export default function LicenseSection(p: LicenseSectionProps) {
  const card = 'bg-surface rounded-control border p-6';
  // zx_20261218_14 S3：社区版赞助内容开关——读 main `ads:getState`（档位真源在 main，不在此另算）。
  const [adsState, setAdsState] = useState<AdsStatePayload | null>(null);
  useEffect(() => { adsApi.getState().then(setAdsState).catch(() => { /* 读不到不显示该栏 */ }); }, []);
  const toggleAds = (v: boolean): void => {
    setAdsState((s) => (s ? { ...s, enabled: v } : s));
    void adsApi.setEnabled(v)
      .then((r) => setAdsState((s) => (s ? { ...s, enabled: r.enabled } : s)))
      .catch(() => { void adsApi.getState().then(setAdsState).catch(() => { /* 回读失败保持乐观态 */ }); });
  };
  // zx_20261219_1 S2：匿名使用统计开关（真源 main `usage_report.enabled`，缺省开；仅打包版实际上报）。
  const [usageState, setUsageState] = useState<UsageReportStatePayload | null>(null);
  useEffect(() => { usageReportApi.getState().then(setUsageState).catch(() => { /* 读不到不显示该栏 */ }); }, []);
  const toggleUsageReport = (v: boolean): void => {
    setUsageState((s) => (s ? { ...s, enabled: v } : s));
    void usageReportApi.setEnabled(v)
      .then((r) => setUsageState((s) => (s ? { ...s, enabled: r.enabled } : s)))
      .catch(() => { void usageReportApi.getState().then(setUsageState).catch(() => { /* 回读失败保持乐观态 */ }); });
  };
  // zx_20261220_1 S2：桌面内购买 SKU 选择 + 受控收银台 + 订单号取件 + 轮询自动激活（本地验签由 main 完成）。
  const skus = p.pricing?.skus ?? [];
  const [pickedSku, setPickedSku] = useState('pro-monthly');
  const effectiveSku = skus.some((s) => s.id === pickedSku) ? pickedSku : (skus[0]?.id ?? '');
  const [purchaseBusy, setPurchaseBusy] = useState(false);
  const [purchaseMsg, setPurchaseMsg] = useState('');
  const [orderNo, setOrderNo] = useState('');
  const [claimBusy, setClaimBusy] = useState(false);
  const [claimPhase, setClaimPhase] = useState<'idle' | 'waiting' | 'done' | 'failed'>('idle');
  const [claimMsg, setClaimMsg] = useState('');
  const [claimWaitSec, setClaimWaitSec] = useState(0);
  const pollTimerRef = useRef<number | undefined>(undefined);
  const pollOrderRef = useRef('');
  const pollStartedRef = useRef(0);
  const stopPolling = (): void => {
    if (pollTimerRef.current !== undefined) {
      window.clearTimeout(pollTimerRef.current);
      pollTimerRef.current = undefined;
    }
  };
  useEffect(() => () => stopPolling(), []);
  const finishClaim = (r: LicenseClaimResponse): boolean => {
    if (r.status === 'issued' && r.license) {
      stopPolling();
      setClaimBusy(false);
      setClaimPhase('done');
      setClaimMsg(r.message || '已激活');
      p.onClaimActivated?.(r.license);
      return true;
    }
    if (r.status === 'pending') {
      setClaimPhase('waiting');
      setClaimMsg(r.message || '已提交取件，等待签发中…');
      return false;
    }
    stopPolling();
    setClaimBusy(false);
    setClaimPhase('failed');
    setClaimMsg(r.message || '取件失败');
    return true;
  };
  const startPolling = (order: string): void => {
    stopPolling();
    pollOrderRef.current = order;
    pollStartedRef.current = Date.now();
    setClaimWaitSec(0);
    // 递归 setTimeout（不新增 setInterval 真源，守 G4 全局定时器纪律）
    const tick = (): void => {
      const elapsed = Math.floor((Date.now() - pollStartedRef.current) / 1000);
      setClaimWaitSec(elapsed);
      if (elapsed >= 300) {
        stopPolling();
        setClaimBusy(false);
        setClaimPhase('failed');
        setClaimMsg('等待签发超时（5 分钟）——订单已提交，稍后可再次点「获取授权」查询');
        return;
      }
      void licenseApi.claimPoll(pollOrderRef.current)
        .then((r) => { if (!finishClaim(r)) pollTimerRef.current = window.setTimeout(tick, 5000); })
        .catch((e) => { setClaimMsg(`查询中：${(e as Error).message}`); pollTimerRef.current = window.setTimeout(tick, 5000); });
    };
    pollTimerRef.current = window.setTimeout(tick, 5000);
  };
  async function submitClaim(): Promise<void> {
    const o = orderNo.trim();
    if (!o) { setClaimPhase('failed'); setClaimMsg('请先填写面包多订单号'); return; }
    stopPolling();
    setClaimBusy(true);
    setClaimPhase('waiting');
    setClaimMsg('正在提交取件…');
    setClaimWaitSec(0);
    try {
      const r = await licenseApi.claimSubmit(o, effectiveSku);
      const terminal = finishClaim(r);
      if (!terminal && r.status === 'pending') startPolling(o);
    } catch (e) {
      stopPolling();
      setClaimBusy(false);
      setClaimPhase('failed');
      setClaimMsg(`提交失败：${(e as Error).message}`);
    }
  }
  async function openCheckout(useFallback: boolean): Promise<void> {
    if (!effectiveSku) return;
    setPurchaseBusy(true);
    setPurchaseMsg('');
    try {
      if (useFallback) await licenseApi.checkoutFallback(effectiveSku);
      else await licenseApi.openCheckout(effectiveSku);
      setPurchaseMsg(useFallback ? '已在系统浏览器打开面包多商品页；支付后回到此处填订单号' : '已打开面包多收银台；支付后回到此处填订单号');
    } catch (e) {
      if (!useFallback) {
        try {
          await licenseApi.checkoutFallback(effectiveSku);
          setPurchaseMsg('桌面窗口打开失败，已改用系统浏览器');
        } catch (e2) {
          setPurchaseMsg(`打开失败：${(e2 as Error).message}`);
        }
      } else {
        setPurchaseMsg(`打开失败：${(e as Error).message}`);
      }
    } finally {
      setPurchaseBusy(false);
    }
  }
  /** 高级区一行：中文名 + 键名 + 开关（键全部由白名单派生，新增键自动进区）。 */
  const advRow = (key: string) => (
    <div key={key} className="flex items-center justify-between gap-3 sm:gap-4">
      <div>
        <p className="text-sm text-ink-soft">{ADVANCED_BOOL_LABELS[key] ?? key}</p>
        <p className="text-mini text-ink-mute font-mono">{key}</p>
      </div>
      <Switch on={!!p.advBool[key]} onToggle={(v) => void p.toggleAdvancedBool(key, v)} label={ADVANCED_BOOL_LABELS[key] ?? key} />
    </div>
  );
  return (
    <>
      <div className={card} id={blockAnchor('license')}>
        <h3 className="font-semibold mb-4 flex items-center gap-2">
          <Package className="w-4 h-4" />
          许可与激活
        </h3>
        <div className="space-y-2 text-sm">
          {/* 试用给的就是团队版能力——档位行直说"团队版能力（剩 N 天）" */}
          <div className="flex justify-between">
            <span className="text-ink-mute">当前档位</span>
            <span className="font-medium">
              {p.lic?.kind === 'trial' && p.lic.trialDaysLeft != null
                ? `${p.lic.tierLabel ?? '团队版'}能力（剩 ${p.lic.trialDaysLeft} 天）`
                : (p.lic?.tierLabel ?? '—')}
            </span>
          </div>
          <div className="flex justify-between">
            <span className="text-ink-mute">状态</span>
            <span className="text-ink-soft text-right">{p.lic?.detail ?? '—'}</span>
          </div>
          {/* 席位只数**本机**登录账号、跨机不可聚合 ⇒ 界面如实称「本机账号」 */}
          <div className="flex justify-between">
            <span className="text-ink-mute">本机账号</span>
            <span className="font-medium">{seatText(p.lic?.seats)}</span>
          </div>
          {/* 到期一行**恒在场**：永久许可写明"永久"，试用写剩余天数，未激活写"不适用" */}
          <div className="flex justify-between">
            <span className="text-ink-mute">到期</span>
            <span className="text-right">
              {!p.lic
                ? '—'
                : p.lic.kind === 'licensed'
                  ? p.lic.expiresAt
                    ? formatDbTime(p.lic.expiresAt) || p.lic.expiresAt
                    : '永久（许可未设到期时间）'
                  : p.lic.kind === 'trial'
                    ? p.lic.trialDaysLeft != null
                      ? `试用期内（剩 ${p.lic.trialDaysLeft} 天）`
                      : '试用期内'
                    : '不适用（未激活）'}
            </span>
          </div>
          {/* 云端权益——**只升不降**并入当前档位（合并只在 main 一处），此处如实显示同步结果 */}
          <div className="flex justify-between items-start gap-2">
            <span className="text-ink-mute shrink-0">云端权益</span>
            <span className="text-right">
              <span className={p.cloud?.lastError ? 'text-warn' : 'text-ink-soft'}>{p.cloudText}</span>
              <button
                onClick={() => void p.refreshCloudEntitlement()}
                disabled={p.cloudBusy}
                className="ml-2 text-accent hover:underline disabled:text-ink-mute disabled:no-underline"
              >
                {p.cloudBusy ? '同步中…' : '重新同步'}
              </button>
            </span>
          </div>
          {p.cloud?.lastError && <p className="text-xs text-warn text-right">{p.cloud.lastError}</p>}
          {p.cloud?.fetchedAt && (
            <p className="text-xs text-ink-mute text-right">
              最近同步 {formatDbTime(p.cloud.fetchedAt) || p.cloud.fetchedAt}
              {p.cloud.expiresAt ? ` · 云端到期 ${formatDbTime(p.cloud.expiresAt) || p.cloud.expiresAt}` : ''}
            </p>
          )}
          {p.cloudMsg && <p className="text-xs text-ink-mute text-right">{p.cloudMsg}</p>}
          <div className="flex justify-between items-center gap-2">
            <span className="text-ink-mute">本机指纹</span>
            <span className="font-mono text-xs flex items-center gap-2">
              {p.lic?.fingerprint ?? '—'}
              {p.lic?.fingerprint && (
                <button
                  onClick={() => {
                    navigator.clipboard
                      ?.writeText(p.lic!.fingerprint)
                      .then(() => p.setLicMsg('已复制本机指纹'))
                      .catch(() => {});
                  }}
                  className="text-accent hover:underline"
                >
                  复制
                </button>
              )}
            </span>
          </div>
          <p className="text-xs text-ink-mute">
            购买/自助取件会自动提交本机指纹（每台机器一个{p.lic?.deviceCap != null ? `，当前档位一份许可最多绑 ${p.lic.deviceCap} 台` : ''}）；如需人工签发可复制上方指纹。
          </p>
          <p className="text-xs text-ink-mute/80">指纹取自本机硬件标识，换网络、改机器名不会变；仅在本机读不到硬件标识时才退回合成指纹。</p>
          <div className="pt-3 border-t mt-3" data-license-purchase>
            <div className="flex items-center justify-between gap-2">
              <span className="text-ink-soft">购买 / 升级</span>
              <span className="text-mini text-ink-mute">支付在面包多完成 · 工蚁不采集支付信息</span>
            </div>
            {skus.length > 0 ? (
              <>
                <div className="mt-2 grid grid-cols-1 sm:grid-cols-2 gap-2" data-license-skus>
                  {skus.map((s) => (
                    <button
                      key={s.id}
                      type="button"
                      data-license-sku={s.id}
                      aria-pressed={effectiveSku === s.id}
                      onClick={() => setPickedSku(s.id)}
                      className={`text-left px-3 py-2 rounded-control border ${effectiveSku === s.id ? 'border-accent bg-accent-soft' : 'border-line bg-surface hover:bg-paper'}`}
                    >
                      <span className="block text-sm font-medium">{s.label}</span>
                      <span className="block text-xs text-ink-mute">¥{s.priceCny}{s.perpetual ? ' · 永久' : ` · ${s.termDays} 天`}</span>
                      <span className="block text-mini text-ink-mute mt-0.5">{s.summary}</span>
                    </button>
                  ))}
                </div>
                <div className="flex flex-wrap items-center gap-2 mt-2">
                  <Button size="sm" onClick={() => void openCheckout(false)} loading={purchaseBusy} loadingText="打开中…">
                    在桌面内去支付
                  </Button>
                  <Button variant="secondary" size="sm" onClick={() => void openCheckout(true)}>
                    在系统浏览器打开
                  </Button>
                </div>
                {purchaseMsg && <p className="text-xs text-ink-mute mt-1" data-license-purchase-msg>{purchaseMsg}</p>}
                <div className="mt-3 pt-2 border-t" data-license-claim>
                  <label className="block text-xs text-ink-mute mb-1" htmlFor="license-order-no">支付完成后填写面包多订单号</label>
                  <div className="flex items-center gap-2">
                    <input
                      id="license-order-no"
                      value={orderNo}
                      onChange={(e) => setOrderNo(e.target.value)}
                      placeholder="面包多订单号"
                      className="flex-1 px-2 py-1 border rounded text-xs font-mono"
                    />
                    <Button size="sm" variant="secondary" onClick={() => void submitClaim()} loading={claimBusy && claimPhase !== 'waiting'} loadingText="提交中…" disabled={claimBusy && claimPhase === 'waiting'}>
                      获取授权
                    </Button>
                  </div>
                  {claimMsg && (
                    <p data-license-claim-status={claimPhase} className={`text-xs mt-1 ${claimPhase === 'done' ? 'text-ok' : claimPhase === 'failed' ? 'text-warn' : 'text-ink-mute'}`}>
                      {claimPhase === 'waiting' ? `${claimMsg}（已等待 ${claimWaitSec} 秒）` : claimMsg}
                    </p>
                  )}
                </div>
              </>
            ) : p.pricing?.purchaseUrl ? (
              <div className="flex justify-between mt-1">
                <span className="text-ink-mute">购买渠道</span>
                <a href={p.pricing.purchaseUrl} target="_blank" rel="noreferrer" className="text-accent hover:underline">前往购买</a>
              </div>
            ) : (
              <span className="text-ink-mute">购买渠道筹备中（入口即将开放）</span>
            )}
          </div>

          {/* zx_20261218_14 S3：社区版赞助内容开关（付费档永不展示；开关真源在 main `ads.enabled`） */}
          {adsState && (
            <div className="pt-3 border-t mt-3">
              {adsState.adsRelevant ? (
                <div className="flex items-center justify-between gap-3">
                  <div className="min-w-0">
                    <p className="text-sm text-ink-soft">显示赞助内容（社区版）</p>
                    <p className="text-xs text-ink-mute mt-0.5">
                      仅在你空闲或长任务后台运行时出现，可随时关闭；升级专业版/团队版不展示赞助内容。
                    </p>
                  </div>
                  <Switch on={adsState.enabled} onToggle={toggleAds} label="显示赞助内容" />
                </div>
              ) : (
                <p className="text-xs text-ink-mute">当前档位不展示赞助内容。</p>
              )}
            </div>
          )}

          {/* zx_20261219_1 S2：桌面端基本信息匿名上报开关与字段说明（隐私透明；可随时关闭） */}
          {usageState && (
            <div className="pt-3 border-t mt-3">
              <div className="flex items-center justify-between gap-3">
                <div className="min-w-0">
                  <p className="text-sm text-ink-soft">匿名使用统计</p>
                  <p className="text-xs text-ink-mute mt-0.5">
                    仅上报：随机安装 ID、版本、系统/架构、许可档位；不含账号、任务、文件内容；每次启动与每 6 小时一次；仅安装版上报，开发环境不上报。
                  </p>
                  {usageState.lastReportedAt && (
                    <p className="text-micro text-ink-mute mt-0.5">上次成功：{formatDbTime(usageState.lastReportedAt) || usageState.lastReportedAt}</p>
                  )}
                </div>
                <Switch on={usageState.enabled} onToggle={toggleUsageReport} label="匿名使用统计" />
              </div>
            </div>
          )}

          {/* 当前用量——项目/本机账号条 + 并发与节点；数字全来自 main `core/tier-usage.ts`，本页不重算 */}
          {p.usage && (
            <div className="pt-3 border-t mt-3 space-y-2">
              <p className="text-xs text-ink-mute">当前用量</p>
              <UsageBar label="项目" used={p.usage.projects.used} limit={p.usage.projects.limit} />
              <UsageBar label="本机账号" used={p.usage.seats.used} limit={p.usage.seats.limit} />
              <UsageBar label="设备登记" used={p.usage.devices.used} limit={p.usage.devices.limit} />
              <UsageBar label="外部终端" used={p.usage.externalTerminals.used} limit={p.usage.externalTerminals.limit} />
              <UsageBar label="A2A 服务" used={p.usage.a2aServers.used} limit={p.usage.a2aServers.limit} />
              <UsageBar label="IM 渠道" used={p.usage.imChannels.used} limit={p.usage.imChannels.limit} />
              <UsageBar label="任务模板" used={p.usage.taskTemplates.used} limit={p.usage.taskTemplates.limit} />
              <UsageBar label="自建岗位" used={p.usage.customPositions.used} limit={p.usage.customPositions.limit} />
              <UsageBar label="岗位例行" used={p.usage.positionRoutines.used} limit={p.usage.positionRoutines.limit} />
              {p.usage.cloudAccounts.minTierLabel ? (
                <div className="flex justify-between text-xs">
                  <span className="text-ink-mute">设备云账号</span>
                  <span className="text-ink-mute">需{p.usage.cloudAccounts.minTierLabel}</span>
                </div>
              ) : (
                <UsageBar
                  label="设备云账号"
                  used={p.usage.cloudAccounts.used}
                  limit={p.usage.cloudAccounts.limit}
                />
              )}
              <UsageBar label="每项目知识卡（单项目最多）" used={p.usage.knowledgeCards.maxInProject} limit={p.usage.knowledgeCards.limit} />
              <UsageBar label="团队共享记忆" used={p.usage.teamLibraryMemories.used} limit={p.usage.teamLibraryMemories.limit} />
              <div className="flex justify-between text-xs">
                <span className="text-ink-mute">并发上限</span>
                <span className="text-ink-soft">
                  单项目 {p.usage.concurrency.perProjectMax} · 整机 {p.usage.concurrency.machineLimit}
                </span>
              </div>
              <div className="flex justify-between text-xs">
                <span className="text-ink-mute">协同节点</span>
                <span className={p.usage.nodes.unavailable ? 'text-warn' : 'text-ink-soft'}>
                  {p.usage.nodes.unavailable
                    ? `不可用（${p.usage.nodes.error || '台账读取失败'}）`
                    : `已注册 ${p.usage.nodes.registered}/${p.usage.nodes.limit === 0 ? '不限' : p.usage.nodes.limit} 台 · ${p.usage.nodes.online} 在线 · ${p.usage.nodes.participating} 参与`}
                </span>
              </div>
              {p.usage.upgrade.toLabel && p.usage.upgrade.quotas.length + p.usage.upgrade.capabilities.length > 0 && (
                <p className="text-xs text-ink-mute">
                  升级{p.usage.upgrade.toLabel}可获得：
                  {[...p.usage.upgrade.quotas, ...p.usage.upgrade.capabilities].join(' · ')}
                </p>
              )}
            </div>
          )}

          {/* 创始人模式（**仅开发版**）——`available` 由 main 给，打包版这一栏不渲染 */}
          {p.founder?.available && (
            <div className="pt-3 border-t mt-3 space-y-2">
              <div className="flex justify-between items-center">
                <span className="text-sm text-ink-soft">创始人模式（仅开发版）</span>
                <Switch on={p.founder.enabled} onToggle={(v) => void p.toggleFounder(v)} label="创始人模式" />
              </div>
              <p className="text-xs text-ink-mute">
                开启后十维容量上限一律「不限」：设备登记 / 外部终端 / A2A 服务 / IM 渠道 / 任务模板 / 设备云账号 / 自建岗位 / 岗位例行 /
                团队共享记忆 / 每项目知识卡。 仅本机开发版生效——不影响对外价目表、档位能力闸与已发出许可的判定。
              </p>
              {p.founderMsg && <p className="text-xs text-bad">{p.founderMsg}</p>}
            </div>
          )}

          {/* 定价与权益——**真源 main `core/pricing.ts`**（价与能力上限同一把尺） */}
          {p.pricing && (
            <div className="pt-3 border-t mt-3">
              <p className="text-xs text-ink-mute mb-2">定价与权益</p>
              <div className="space-y-2">
                {p.pricing.tiers.map((t) => {
                  const isCurrent = (p.lic?.tier ?? 'community') === t.tier;
                  const basePrice =
                    t.priceMonthlyCny === 0
                      ? '免费'
                      : t.priceYearlyCny > 0
                        ? `¥${t.priceMonthlyCny}/月 · ¥${t.priceYearlyCny}/年`
                        : `¥${t.priceMonthlyCny}/月`;
                  const price = t.priceNote ? `${basePrice}（${t.priceNote}）` : basePrice;
                  return (
                    <div key={t.tier} className={`rounded-control border px-3 py-2 ${isCurrent ? 'border-accent/30 bg-accent-soft' : ''}`}>
                      <div className="flex justify-between items-center">
                        <span className="text-sm font-medium">
                          {t.label}
                          {isCurrent && <span className="ml-1 text-micro text-accent">当前</span>}
                        </span>
                        <span className="text-sm text-ink-soft">{price}</span>
                      </div>
                      <p className="text-mini text-ink-mute mt-0.5">能力上限：{t.capability}</p>
                      <p className="text-mini text-ink-mute">容量上限：{t.capacity}</p>
                      <p className="text-mini text-ink-mute">{t.benefits.join(' · ')}</p>
                    </div>
                  );
                })}
                <div className="rounded-control border px-3 py-2">
                  <div className="flex justify-between items-center">
                    <span className="text-sm font-medium">
                      {p.pricing.earlyBird.label}
                      <span className="ml-1 text-micro text-warn">限 {p.pricing.earlyBird.seats} 名</span>
                    </span>
                    <span className="text-sm text-ink-soft">¥{p.pricing.earlyBird.priceCny} 一次性</span>
                  </div>
                  <p className="text-mini text-ink-mute">{p.pricing.earlyBird.note}</p>
                </div>
              </div>
            </div>
          )}

          {/* 档位 × 能力对照——一行一能力；`included` 由 main 与真实软闸同一判据派生 */}
          {p.catalog && p.catalog.tiers.length > 0 && (
            <div className="pt-3 border-t mt-3">
              <p className="text-xs text-ink-mute mb-2">档位与能力对照</p>
              <div className="overflow-x-auto">
                <table className="text-mini w-full">
                  <thead>
                    <tr className="text-ink-mute">
                      <th className="text-left font-normal pb-1">能力</th>
                      {p.catalog.tiers.map((t) => (
                        <th key={t.tier} className="text-center font-normal pb-1 whitespace-nowrap px-2">
                          {t.label}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {p.catalog.tiers[0]!.capabilities.map((cap) => (
                      <tr key={cap.key} className="border-t border-line">
                        <td className="py-1 text-ink-soft">{cap.label}</td>
                        {p.catalog!.tiers.map((t) => {
                          const cell = t.capabilities.find((c) => c.key === cap.key);
                          return (
                            <td key={t.tier} className="py-1 text-center whitespace-nowrap px-2">
                              {cell?.included ? (
                                <span className="text-ok">已含</span>
                              ) : (
                                <span className="text-ink-mute">升级到{cell?.upgradeLabel ?? '付费档'}启用</span>
                              )}
                            </td>
                          );
                        })}
                      </tr>
                    ))}
                    {/* 容量维度对照（`capacity` 由 main 的 `TIER_LIMITS` 派生，本页只上屏） */}
                    <tr className="border-t border-line">
                      <td className="py-1 text-ink-soft">容量上限</td>
                      {p.catalog.tiers.map((t) => (
                        <td key={t.tier} className="py-1 text-center text-ink-mute px-2">
                          {t.capacity}
                        </td>
                      ))}
                    </tr>
                  </tbody>
                </table>
              </div>
              <p className="text-mini text-ink-mute mt-1">
                试用期 {p.catalog.trial.days} 天：{p.catalog.trial.grantsLabel}能力（并发{' '}
                {p.catalog.tiers.find((t) => t.tier === p.catalog!.trial.grantsTier)?.maxProjectConcurrency ?? '—'} / 协同节点{' '}
                {p.catalog.tiers.find((t) => t.tier === p.catalog!.trial.grantsTier)?.maxNodes ?? '—'} / 本机账号{' '}
                {p.catalog.tiers.find((t) => t.tier === p.catalog!.trial.grantsTier)?.maxMembers ?? '—'}）。
              </p>
            </div>
          )}
          <details className="pt-3 border-t mt-3" data-license-manual-activate>
            <summary className="cursor-pointer text-xs text-ink-mute select-none">已有许可文本？手动激活</summary>
            <div className="mt-2">
              <textarea
                value={p.licInput}
                onChange={(e) => p.setLicInput(e.target.value)}
                rows={3}
                placeholder="粘贴许可文本（WA-LICENSE-v1.…）"
                className="w-full px-2 py-1 border rounded text-xs font-mono"
              />
              <div className="flex items-center gap-2 mt-2">
                <Button variant="secondary" size="sm" onClick={p.handleActivateLicense} loading={p.licBusy} loadingText="激活中…">
                  激活
                </Button>
                {p.licMsg && <span className="text-xs text-ink-mute">{p.licMsg}</span>}
              </div>
            </div>
          </details>
        </div>
      </div>

      <div className={card} id={blockAnchor('sample')}>
        <h3 className="font-semibold mb-4 flex items-center gap-2">
          <Package className="w-4 h-4" />
          示例项目
        </h3>
        <p className="text-sm text-ink-mute mb-3">
          一键载入一份示例（项目 / 任务 / 产出物 / 记忆），用于快速了解工蚁。示例带「示例」徽标，与你的真实数据隔离，可随时一键删除。
        </p>
        <div className="flex items-center gap-2">
          <Button variant="secondary" size="sm" onClick={p.handleInstallSample} loading={p.sampleBusy} loadingText="处理中…">
            载入示例项目
          </Button>
          <Button variant="danger" size="sm" onClick={p.handleRemoveSample} disabled={p.sampleBusy}>
            删除示例项目
          </Button>
        </div>
        {p.sampleMsg && <p className="text-xs text-ink-mute mt-2">{p.sampleMsg}</p>}
      </div>

      <div className={card} id={blockAnchor('sysinfo')}>
        <h3 className="font-semibold mb-4 flex items-center gap-2">
          <Monitor className="w-4 h-4" />
          系统信息
        </h3>
        <div className="space-y-2 text-sm">
          <div className="flex justify-between">
            <span className="text-ink-mute">应用版本</span>
            <span className="font-mono">{p.appVersion || '—'}</span>
          </div>
          <div className="flex justify-between">
            <span className="text-ink-mute">架构模式</span>
            <span className="text-accent font-medium">单进程 Electron + IPC</span>
          </div>
          <div className="flex justify-between">
            <span className="text-ink-mute">前端框架</span>
            <span>Vite 6 + React 19 + Tailwind CSS v4</span>
          </div>
          <div className="flex justify-between">
            <span className="text-ink-mute">数据库</span>
            <span>better-sqlite3 (WAL)</span>
          </div>
          <div className="flex justify-between">
            <span className="text-ink-mute">平台</span>
            <span className="font-mono">{window.electronAPI?.platform || 'browser'}</span>
          </div>
          <div className="flex justify-between">
            <span className="text-ink-mute">开源许可</span>
            <a href="https://github.com/Reamy/worker-ant" target="_blank" rel="noreferrer" className="text-accent hover:underline">
              AGPL-3.0-only
            </a>
          </div>
        </div>
      </div>

      <div className={card} id={blockAnchor('update')}>
        <h3 className="font-semibold mb-4 flex items-center gap-2">
          <RefreshCw className="w-4 h-4" />
          自动更新
        </h3>
        <Button
          variant="secondary"
          onClick={p.handleCheckUpdate}
          loading={p.checking}
          loadingText="检查中..."
          icon={<RefreshCw className="w-4 h-4" />}
        >
          检查更新
        </Button>
        {p.updateMsg && <p className="text-sm text-ink-mute mt-2">{p.updateMsg}</p>}
        {p.updatePercent !== null && (
          <div
            className="mt-2"
            role="progressbar"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={p.updatePercent}
            aria-label="更新下载进度"
          >
            <div className="h-1.5 bg-paper rounded overflow-hidden">
              <div className="h-full bg-accent rounded transition-all" style={{ width: `${p.updatePercent}%` }} />
            </div>
          </div>
        )}
      </div>

      <div className={card} id={blockAnchor('stack')}>
        <h3 className="font-semibold mb-4 flex items-center gap-2">
          <Cpu className="w-4 h-4" />
          技术栈
        </h3>
        <div className="flex flex-wrap gap-2">
          {['TypeScript', 'Electron 33', 'React 19', 'Vite 6', 'Tailwind CSS v4', 'better-sqlite3', 'Vercel AI SDK v4', 'JWT (jose)', 'bcrypt', 'node-cron'].map(
            (t) => (
              <span key={t} className="px-2 py-1 bg-paper rounded text-xs font-mono text-ink-soft">
                {t}
              </span>
            ),
          )}
        </div>
      </div>

      {/* 高级设置——白名单里没有专属开关的布尔键全在这里（键由 main `BOOL_SETTING_KEYS` 派生） */}
      <Section padded={false} className="p-6" id={blockAnchor('advanced')}>
        <h3 className="font-semibold mb-1 flex items-center gap-2">
          <ListTree className="w-4 h-4" />
          高级设置
        </h3>
        <p className="text-xs text-ink-mute mb-3">
          其余布尔开关——都有实际引擎行为，只是平时不常改。键名与主进程白名单 <span className="font-mono">BOOL_SETTING_KEYS</span> 同一来源：新增键会自动出现在这里，不会再「注册了却点不到」。
        </p>
        <details className="mt-1">
          <summary className="text-sm text-accent cursor-pointer select-none">
            展开高级开关（{ADVANCED_BOOL_KEYS.length} 项，其中缺省关 {ADVANCED_DEFAULT_OFF_KEYS.size} 项）
          </summary>
          <div className="mt-3 space-y-4">
            {ADVANCED_GROUPS.filter((g) => ADVANCED_BOOL_KEYS.some((k) => advancedGroupOf(k) === g.label)).map((g) => (
              <div key={g.label}>
                <p className="text-xs font-medium text-ink-mute mb-2">{g.label}</p>
                {g.label === '浏览器代发' && <BrowserOriginsSetting />}
                <div className="space-y-3">{ADVANCED_BOOL_KEYS.filter((k) => advancedGroupOf(k) === g.label).map(advRow)}</div>
              </div>
            ))}
          </div>
        </details>
      </Section>
    </>
  );
}
