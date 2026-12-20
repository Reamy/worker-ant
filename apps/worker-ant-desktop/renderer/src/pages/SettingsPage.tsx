import { useState, useEffect, useRef } from 'react';
import { useNavigate } from 'react-router-dom';
import { invoke } from '../lib/ipc';
// zx_20261005 M8: 许可读写走专用通道（激活须验签落库，不经通用 settings:set）；`LicenseState` 取 main 侧真源。
import { license as licenseApi, IpcError, nodes as nodesApi, sample as sampleApi } from '../lib/ipc';
// zx_20261005 M21: ANS 缺省地址**单一真源**在 shared-types；renderer 经 `ans:defaults` 过桥取（不直引包）。
import { ans as ansApi, admin as adminApi } from '../lib/ipc';
// zx_20261112_1 B4「诊」：ANS「测试连接」复用 `admin:health` 的真探针（受保护请求 + 三态 + 一句依据），
//   词表与仪表盘同源（`HEALTH_LEVEL_LABEL`），本页不另造"连不上/连得上"的二值说法。
import { HEALTH_LEVEL_LABEL, isHealthLevel, type HealthReport } from '../../../src/main/core/health-check.js';
// zx_20261208_1 S1：分区化后**本页只做编排**（状态、写口、派生），呈现交给 `components/settings/*`。
// zx_20261208_1 S1：设置页分区的**唯一真源**——左栏目录 / 右侧单区 / 深链（`#settings-<id>`）全部由它派生。
import {
  SETTINGS_SECTIONS,
  SETTINGS_BLOCKS,
  defaultSectionId,
  findSection,
  sectionOfBlock,
  parseSettingsHash,
  blockAnchor,
  sectionMatches,
  blockMatches,
} from '../lib/settingsNav';
import SettingsSidebar, { type SidebarEntry } from '../components/settings/SettingsSidebar';
// zx_20261208_4 S6「设置可直达」：搜索的判据（key + 中文名过滤、空态文案、命中锚点）收进纯函数模块，
//   本页只消费结果并负责「滚过去 + 高亮」。**不改设置存储格式**：这里只做前端过滤。
import { searchSettings, SETTINGS_NO_MATCH_TEXT } from '../lib/settings-search';
import SectionShell from '../components/settings/SectionShell';
import ServiceSection, { type ServiceSectionProps } from '../components/settings/ServiceSection';
import NotifySection, { type NotifySectionProps } from '../components/settings/NotifySection';
import EngineSection, { type EngineSectionProps } from '../components/settings/EngineSection';
import ContextSection, { type ContextSectionProps } from '../components/settings/ContextSection';
import InterfaceSection, { type InterfaceSectionProps } from '../components/settings/InterfaceSection';
import LicenseSection, { type LicenseSectionProps } from '../components/settings/LicenseSection';
import type { PayloadUsageView, ToolFoldAbView } from '../components/settings/types';
// zx_20261208_1 S1：选项/文案词表下沉到 `lib/settings-options.ts`（页面与六个分区组件同引一份，避免循环依赖与第二份词表）。
import { DELIV_OPTS, IM_OPTS, ADVANCED_BOOL_KEYS, ADVANCED_BOOL_LABELS, ADVANCED_DEFAULT_OFF_KEYS } from '../lib/settings-options';
import type { LicenseStatus, FounderModeState } from '../lib/ipc';
// zx_20261023_5 批五: 云端权益上屏形状同引 main IPC 真源（仅类型，打包期擦除）。
import type { CloudEntitlementPayload } from '../../../src/main/ipc/license.ipc.js';
// zx_20261208_1 S1：`seatText` / `formatDbTime` 只服务许可卡，随许可卡搬进 `components/settings/LicenseSection.tsx`。
// zx_20261005 M11: 定价与权益同引 main 侧**唯一真源**（`core/pricing.ts`）——渲染层不自带价格字面量。
import type { LicensePricingPayload } from '../../../src/main/ipc/license.ipc.js';
// zx_20261018_2 批五: 档位对照形状取 main 侧真源（`core/tier-catalog.ts`），不手抄镜像。
import type { TierCatalogPayload } from '../../../src/main/core/tier-catalog.js';
// zx_20261022_3 批九: 用量形状同引 main 侧真源（`core/tier-usage.ts`）；本页只上屏，不自行数库/猜上限。
import type { TierUsagePayload } from '../../../src/main/core/tier-usage.js';
// zx_20261208_1 S1：图标随各自的分区卡搬走——本页不再直接画卡，故不再引 lucide。
// zx_20261111_3「显」：第一行的唯一真源在 main 纯模块（设置页只说"还差什么"，不自己排优先级）。
import NextActionBar from '../components/NextActionBar';
// zx_20261208_1 S1：信任卡与「本机密码卡」随「界面与账号」分区搬进 `components/settings/InterfaceSection.tsx`。
import { nextActionForSettings, type NextActionId } from '../../../src/main/core/next-action.js';
// zx_20260910_3 M3(G3): 布尔 setting 判据**两侧共用同一文件**——读写同一口径，防"写 '0' 而读只认 'false'"
import { boolSetting } from '../../../src/main/core/settings-bool.js';
// zx_20261107_1 B8「名实」: 布尔键**白名单**同引 main 那一份——「高级设置」区由它自动枚举，
//   本页不再手抄第二张名单（新增键自动进区，不会再出现"注册了却点不到"）。
//   刻意与上一行分开写：旧套 `rr_zx_20260910_3_b3` 以 `import { boolSetting }` 的**精确形状**钉住两侧共用一份判据。
import { BOOL_SETTING_KEYS } from '../../../src/main/core/settings-bool.js';
// zx_20260924 M6-c: 成本上限的**键名**同样不手抄——读端（`readMaxCostPer1k`）在哪，键就在哪
import { MAX_COST_PER_1K_KEY } from '../../../src/main/core/model-request.js';
// zx_20261018_3 批四「度」: 机器并发上限设置键（零依赖真源；引擎读口 `task-accounting` 引同一份）。
import { MACHINE_CONCURRENCY_SETTING_KEY, RUN_TIMEOUT_DEFAULT_MS, RUN_TIMEOUT_SETTING_KEY, BUDGET_HARD_PAUSE_RATIO_KEY, BUDGET_HARD_PAUSE_RATIO_DEFAULT, BUDGET_HARD_PAUSE_RATIO_MAX, ACCEPTANCE_TIMEOUT_SETTING_KEY, ACCEPTANCE_TIMEOUT_DEFAULT_MS, ACCEPTANCE_TIMEOUT_MIN_MS, ACCEPTANCE_TIMEOUT_MAX_MS } from '../../../src/main/core/settings-keys.js';
// zx_20261012_2 批一（策略可配）: 五个 policy.* 数值键的**名单**与主进程共用同一份零依赖模块
//   （`policy-config` 经 `policy-engine → logger(pino)` 带 node 依赖，渲染层不可引；故键名独立成 `policy-keys`）。
import { POLICY_OVERRIDES } from '../../../src/main/core/policy-keys.js';
// zx_20261208_1 S1：首启设密码卡片仍在本页挂一次（软跳过向导的用户也要能设密码），但呈现随「界面与账号」分区走。
// zx_20261121_3 M5：页头 / 主按钮 / 三态收进共用原语（只换呈现，判据与请求原样）
import { PageHeader, Button, EmptyState } from '../components/ui';
// zx_20261108_1 B5：动作路径的**可见结果**——写失败不再静默吞掉（本地显示回滚 + 红条说明原因）。
import { ActionFeedback, useActionFeedback } from '../lib/action-feedback';
// zx_20261204_11 D「清」：清理原文副本是不可撤销动作，必须走确认框（与其它危险动作同口径）。
import { confirmDialog } from '../lib/dialog';
// zx_20261122_1 M5「夜·度」：界面主题（只影响本机显示；DB 真源 `ui.theme`）。
import { applyTheme, getThemeChoice, setTheme, THEME_SETTING_KEY, type ThemeChoice } from '../lib/theme';
// zx_20261108_1 B5：缺省关键的三写法解析（'true'/'1'/'on'）与 main 侧同一份，面板不再手抄。
import { parseTriState } from '../../../src/main/core/settings-bool.js';

// 购买入口与各档定价由 main 侧 `core/pricing.ts` 一处供（经 `license:pricing` 过桥）——
// 渲染层**不再**自带价格字面量或 URL（改价只改真源一处；承 M21「第二落点」纪律）。

// zx_20261208_1 S1：`ToolFoldAbView` / `PayloadUsageView` 两个只读视图类型搬到 `components/settings/types.ts`（上面的 import）；
//   `fmtBytes` 与 `UsageBar` 随各自的分区卡搬走（上下文省账卡 / 许可用量条）。
//   本页只剩**编排**：读状态、写口、派生目录与深链。

// zx_20261208_1 S1「一屏一事」：选项词表（`DELIV_OPTS` / `IM_OPTS` / `THEME_OPTIONS` / 布尔三张名单 /
//   高级区中文名）已下沉到 `lib/settings-options.ts`——页面与六个分区组件**同引一份**。
//   为什么不留在本页：分区组件要用这些表，而「页面 import 分区、分区又 import 页面」是循环依赖；
//   各自抄一份则是第二份词表（P8 易简）。搬迁只搬家不改字：键名、中文名、说明句、白名单派生逻辑逐字保留。

// 三张布尔名单（EXPOSED / ELSEWHERE / ADVANCED）与「缺省关」集合也已随上一条搬进 `lib/settings-options.ts`；
// 派生逻辑（由 main `BOOL_SETTING_KEYS` 白名单反推高级区）一字未改，只是换了住处。


// ELSEWHERE / ADVANCED_BOOL_KEYS / ADVANCED_DEFAULT_OFF_KEYS / ADVANCED_GROUPS / advancedGroupOf
//   均在 `lib/settings-options.ts`（上面已 import 前三项；分组与命名留给「高级设置」卡自己引）。


// ADVANCED_BOOL_LABELS（高级区布尔键中文名）同样在 `lib/settings-options.ts`——「高级设置」卡自己引。


// 搜索词表：分区/区块的中文名与「用户会打的词」全部在 `lib/settingsNav.ts` 的 `SETTINGS_BLOCKS`——
//   左栏目录与搜索同引一份（此前这里是第二份 `SECTION_KEYWORDS`，S1 起并入唯一真源）。


export default function SettingsPage() {
  const navigate = useNavigate();
  // zx_20261115_4 M6「启」：重看新手导览——只清一次性标记，不碰任何配置（真源仍是 `onboarding.tour_done`）。
  const [tourMsg, setTourMsg] = useState('');
  // zx_20261122_1 M5：界面主题。初值取 localStorage 快照；DB `ui.theme` 随后校正单选态（视觉已由 initTheme 应用）。
  const [themeChoice, setThemeChoice] = useState<ThemeChoice>(() => getThemeChoice());
  const resetTour = async (): Promise<void> => {
    try {
      await invoke('settings:set', 'onboarding.tour_done', '0');
      navigate('/');
    } catch (e) {
      setTourMsg(`重置失败：${(e as Error).message || '写入未成功'}`);
    }
  };
  // zx_20261108_1 B5：动作路径**可见结果**的总闸——写失败回滚本地值并红条说明原因。
  const fb = useActionFeedback();
  /** 设置写口。此前每个开关都是 `try { … } catch {}`：没写进去，界面却仍显示"已打开/已保存"。 */
  const saveSetting = async (what: string, key: string, value: string, revert: () => void) => {
    try {
      await invoke('settings:set', key, value);
    } catch (e) {
      revert();
      fb.fail(`「${what}」未保存`, e);
    }
  };
  // zx_20261122_1 M5：切主题——立即生效，DB 写失败则回滚视觉并如实提示（不弹 alert）。
  const changeTheme = async (next: ThemeChoice): Promise<void> => {
    const prev = themeChoice;
    setThemeChoice(next);
    try {
      await setTheme(next);
    } catch (e) {
      setThemeChoice(prev);
      applyTheme(prev);
      fb.fail('「界面主题」未保存', e);
    }
  };
  // M5：单选态跟随 DB 真源（首屏视觉已由 initTheme 应用；这里只纠正按钮选中）。
  useEffect(() => {
    void (async () => {
      try {
        const v = await invoke<string | null>('settings:get', THEME_SETTING_KEY);
        if (v === 'system' || v === 'light' || v === 'dark') setThemeChoice(v);
      } catch { /* 读不到就保持快照值 */ }
    })();
  }, []);
  // zx_20261204_4 S4：折叠 A/B 结论（只读；读不到就保持 null，界面写「未读取」）。
  useEffect(() => {
    void (async () => {
      try {
        const r = await invoke<{ ab?: ToolFoldAbView }>('metrics:toolFold');
        if (r?.ab) setToolFoldAb(r.ab);
        setToolFoldAbErr('');
      } catch (e) {
        setToolFoldAbErr((e as Error).message || String(e));
      }
    })();
  }, []);
  // zx_20261204_10 S7：原文副本容量（只读；API 缺失/读失败都如实说，不显示 0）。
  async function loadPayloadUsage(): Promise<void> {
    const api = window.electronAPI;
    if (!api?.getContextPayloadUsage) { setPayloadUsageErr('当前客户端未暴露容量口（preload 未加载）'); return; }
    try { setPayloadUsage(await api.getContextPayloadUsage()); setPayloadUsageErr(''); }
    catch (e) { setPayloadUsageErr((e as Error)?.message || String(e)); }
  }
  useEffect(() => { void loadPayloadUsage(); }, []);
  // zx_20261204_11 D「清」：清空已存原文正文（句柄保留、置 evicted；不可撤销）。
  async function clearPayloads(): Promise<void> {
    const api = window.electronAPI;
    if (!api?.clearContextPayloads) { setPayloadClearMsg('当前客户端未暴露清理口（preload 未加载）'); return; }
    if (!(await confirmDialog({
      title: '清空本机已保存的原文副本',
      danger: true,
      confirmText: '清空',
      body: '只删正文、保留句柄；被清理的句柄将不可再取回，且不可撤销。任务详情里已「已取回」的副本不受影响。',
    }))) return;
    try {
      const r = await api.clearContextPayloads();
      setPayloadClearMsg(`已清理 ${Number(r?.cleared ?? 0)} 条正文`);
      await loadPayloadUsage();
    } catch (e) {
      setPayloadClearMsg(`清理失败：${(e as Error)?.message || String(e)}`);
    }
  }
  const [checking, setChecking] = useState(false);
  const [updateMsg, setUpdateMsg] = useState('');
  const [updatePercent, setUpdatePercent] = useState<number | null>(null);
  // zx_20261129_2「度」：自动更新的下载进度常驻上屏。
  // main 早已发 update:progress，但此前没有任何 renderer 订阅——慢网下看起来像卡死。
  useEffect(() => {
    if (!window.electronAPI?.isElectron || !window.electronAPI.onUpdateStatus) return;
    return window.electronAPI.onUpdateStatus((data) => {
      if (data.status === 'checking') {
        setUpdatePercent(null);
        setUpdateMsg('检查中...');
        return;
      }
      if (data.status === 'available') {
        setUpdatePercent(null);
        setUpdateMsg(data.version ? `发现新版本 ${data.version}` : '发现新版本');
        return;
      }
      if (data.status === 'downloading') {
        const pct =
          typeof data.percent === 'number' && Number.isFinite(data.percent)
            ? Math.max(0, Math.min(100, Math.round(data.percent)))
            : null;
        setUpdatePercent(pct);
        setUpdateMsg(pct === null ? '下载中…' : `下载中 ${pct}%`);
        return;
      }
      if (data.status === 'downloaded') {
        setUpdatePercent(100);
        setUpdateMsg('更新已下载，重启应用后生效');
        return;
      }
      if (data.status === 'up-to-date') {
        setUpdatePercent(null);
        setUpdateMsg('已是最新版本');
        return;
      }
      if (data.status === 'error') {
        setUpdatePercent(null);
        setUpdateMsg(`更新失败：${data.message || '未知错误'}`);
      }
    });
  }, []);
  const [pwForm, setPwForm] = useState({ oldPassword: '', newPassword: '' });
  const [pwMsg, setPwMsg] = useState('');
  const [pwOk, setPwOk] = useState(false);
  const [ansConfig, setAnsConfig] = useState({ ans_server_url: '', ans_api_key: '', ans_secret_key: '' });
  // zx_20261022_3 批四: 密钥**不再回填**（`settings:getAll` 已脱敏）；只知「是否已配置」，
  //   输入框留空＝不修改。旧界面把读回的值原样写回，脱敏后会覆盖成 `***`——写口另有挡回守卫。
  const [ansSecretSet, setAnsSecretSet] = useState({ apiKey: false, secretKey: false });
  const [ansLoaded, setAnsLoaded] = useState(false);
  const [ansSaved, setAnsSaved] = useState(false);
  const [showSecret, setShowSecret] = useState(false);
  // A2 (2026-09-03): 桌面原生通知开关
  const [sysNotif, setSysNotif] = useState(true);
  // zx_20260906 批4 (4c): 全局免打扰总开关（六路降为一路中心记录——通知中心/铃点/需处理仍记录，不弹不响）
  const [dnd, setDnd] = useState(false);
  // B1 (2026-09-03_2): 免打扰时段
  const [quietStart, setQuietStart] = useState('');
  const [quietEnd, setQuietEnd] = useState('');
  // C1 (2026-09-04_2): 安静时段是否连"失败/需输入"应用内 toast 也静音（原生仍守中弹）
  const [quietMuteCritical, setQuietMuteCritical] = useState(false);
  // D2 (2026-09-04_2): 提示音（全局 + 分事件类）
  const [soundEnabled, setSoundEnabled] = useState(true);
  const [snd, setSnd] = useState({ completed: true, failed: true, await: true });
  // zx_20260909 X2④(道德经·有无相生 / 王阳明·知行合一): 成果展示开关组——deliverable.* 键此前无 GUI 只能 DB 直改(回退"标而不准"), 本组让其真实可点
  // zx_20261107_1 B8: `DELIV_OPTS` / `IM_OPTS` 上提到模块作用域——高级区的三张名单要由它们派生。
  const [delivOpts, setDelivOpts] = useState<Record<string, boolean>>(Object.fromEntries(DELIV_OPTS.map((o) => [o.key, true])));
  // zx_20260909_1 补⑤(§十三): IM 通知开关组——im.* 键此前无 GUI 只能 DB 直改
  const [imOpts, setImOpts] = useState<Record<string, boolean>>(Object.fromEntries(IM_OPTS.map((o) => [o.key, true])));
  const [outboxRetryMin, setOutboxRetryMin] = useState('10');
  // zx_20261012_2 批一(策略可配): 策略引擎——阈值/窗口此前写死在源码、GUI 无处可调（只能 DB 直改）。
  //   键名名单与主进程**共用**（`POLICY_OVERRIDES`）；中文标签在此（用户可见文案，第二落点）。
  const POLICY_NUM_LABELS: Record<string, { label: string; desc: string; min: number; max: number }> = {
    'policy.cascade_fail_threshold': { label: '熔断：近期失败数阈值', desc: '项目「最近 N 个任务」中失败数达到此值 ⇒ 暂停新任务（N 见下一条）。', min: 1, max: 9999 },
    'policy.cascade_fail_window': { label: '熔断：统计窗口（最近 N 个任务）', desc: '只数最近 N 个任务的失败数。此前该窗口写了却从不生效（数的是全时段），历史失败会误触熔断致新任务开跑即停。', min: 1, max: 9999 },
    'policy.notify_fail_threshold': { label: '通知：近期失败数阈值', desc: '项目近期失败数达到此值 ⇒ 记一条策略通知（不暂停任务）。', min: 1, max: 9999 },
    'policy.notify_fail_window': { label: '通知：统计窗口（最近 N 个任务）', desc: '只数最近 N 个任务的失败数。', min: 1, max: 9999 },
    'policy.budget_tokens': { label: 'Token 预算上限（全局策略硬停阈值）', desc: '单任务累计真实 Token 达到此值即暂停（policy_paused）。⚠ 这是**全局策略闸**，与「项目设置→Token 预算」「任务详情→上下文/预算」分别生效：任务/项目预算管 95%/98% 档与生效水位，策略闸每步另判；要避免「设置里是 40M 却按 20M 停」，请让本值 ≥ 项目/任务 Token 预算。留空 = 用内置缺省（3,000,000）。', min: 0, max: 999999999 },
  };
  const [policyCheck, setPolicyCheck] = useState(true);
  // zx_20261023_5 批一：就绪排序「关键路径优先」（缺省即开；关 ⇒ 回 priority DESC, created_at ASC 旧序）
  const [criticalPath, setCriticalPath] = useState(true);
  const [policyNums, setPolicyNums] = useState<Record<string, string>>({});
  // zx_20261213_1 F22：探索硬上限（`engine.exploration_hard_cap`；0 = 派生）。
  const [explorationHardCap, setExplorationHardCap] = useState('');
  const commitExplorationHardCap = async (raw: string): Promise<void> => {
    const n = Math.max(0, Math.min(999, Math.floor(Number(raw) || 0)));
    const prev = explorationHardCap;
    setExplorationHardCap(String(n));
    await saveSetting('探索硬上限', 'engine.exploration_hard_cap', String(n), () => setExplorationHardCap(prev));
  };
  // zx_20261013_1 批一（称器于事）: 能力硬需把关开关（缺省即开）。开 ⇒ 最终在用模型缺本任务**硬需**能力
  //   （vision/chat/function-calling）则如实拒；关 ⇒ 逐字回"只记不拦"旧行为（一键回退）。真源 `core/settings-bool.ts`。
  const [capGate, setCapGate] = useState(true);
  // zx_20261022_3 批六：严格备用（缺省关——保持「可用性优先」裁定；见 settings-bool.ts 该键注释）。
  const [strictFallback, setStrictFallback] = useState(false);
  const [qualityRubric, setQualityRubric] = useState(false); // zx_20261217_2 S4：标准卡硬闸（缺省关 ⇔ 影子模式）
  const [reachabilityShare, setReachabilityShare] = useState(false); // zx_20261217_4 S1「可达」：节点私网可达地址共享（缺省关）
  // zx_20261028_2 M4：计划自动拆解（`engine.plan_auto_decompose`，**缺省即开**）。
  //   关 ⇒ `autoDecomposeForTask` 直接 null，逐字回"模型不主动进计划模式就不拆"的旧行为。
  const [planAutoDecompose, setPlanAutoDecompose] = useState(true);
  // zx_20261029_3 M5：多段命令逐段校验（缺省即开）。关 ⇒ `execute_command` 回"分隔符一律拒"旧行为。
  const [shellMultiSegment, setShellMultiSegment] = useState(true);
  const [killBackgroundOnExit, setKillBackgroundOnExit] = useState(true);
  // zx_20261204_3 S1「省」：工具输出折叠三态（缺省 shadow——只记账、不改模型输入；实测达标后再切 on）。
  const [toolFoldMode, setToolFoldMode] = useState<'off' | 'shadow' | 'on'>('shadow');
  // zx_20261204_4 S4「省」：最近一次 A/B 的结论（只读；没跑过就如实说没跑过）。
  const [toolFoldAb, setToolFoldAb] = useState<ToolFoldAbView | null>(null);
  const [toolFoldAbErr, setToolFoldAbErr] = useState('');
  // zx_20261204_10 S6「接」：确定性压缩层三态（缺省 shadow——只记账、不改模型输入）。
  const [contextCompressMode, setContextCompressMode] = useState<'off' | 'shadow' | 'on'>('on');
  // zx_20261205_4 A3「省」：run 内历史压缩三态（缺省 off——旧单次 streamText 逐字不变）。
  const [runCompactMode, setRunCompactMode] = useState<'off' | 'shadow' | 'on'>('off');
  // zx_20261204_10 S7「见」：原文副本容量（只读；读不到如实说，不补 0）。
  const [payloadUsage, setPayloadUsage] = useState<PayloadUsageView | null>(null);
  const [payloadUsageErr, setPayloadUsageErr] = useState('');
  // zx_20261204_11 D「清」：清理回执（成功/失败都如实上屏；不把失败吞成"没反应"）。
  const [payloadClearMsg, setPayloadClearMsg] = useState('');
  // zx_20261113_4 B1「成」：项目画像首次自动成型（缺省即开；关 ⇒ 回「首次由用户点」旧行为）。
  const [profileAutoBootstrap, setProfileAutoBootstrap] = useState(true);
  // zx_20261107_1 B8: 高级区（白名单里没有专属开关的布尔键）+ 设置页搜索。
  //   高级键一律「缺省即开」⇒ 首帧先按开渲染，载入后按库值校正（不闪成"全关"再翻回来）。
  const [advBool, setAdvBool] = useState<Record<string, boolean>>(
    () => Object.fromEntries(ADVANCED_BOOL_KEYS.map((k) => [k, true])),
  );
  const [settingsQuery, setSettingsQuery] = useState('');
  // zx_20260924 M6-c: 模型选型成本上限（美元/1k tokens）的**写端**。
  //   此前该键只有读端（`readMaxCostPer1k`，由 `exec-model-select` 喂进 ANS 的 `maxCostPer1k`），
  //   GUI 无处可点 ⇒ 成本闸实际上是一条"装好了却没人能上电"的线。此处补上入口。
  const [maxCostPer1k, setMaxCostPer1k] = useState('');
  // zx_20261018_3 批四「度」: 机器级并发上限的**写端**。此前只有项目闸，整机总量无上限——
  //   多个项目各跑几个，同一台机器可以同时压远超其承载的 Agent 循环。留空 = 按 CPU 核数派生（核数-1，夹在 [2,8]）。
  const [machineMaxConcurrency, setMachineMaxConcurrency] = useState('');
  // zx_20261125_2 B1「时」：单轮执行时限（分钟，落库为毫秒；code 形态引擎侧 ×3）
  const [runTimeoutMin, setRunTimeoutMin] = useState('10');
  // zx_20261216_1 B2（M-10）：验收核对超时（秒，落库为毫秒）——此前有键无 GUI 口，用户只能直接改 DB。
  const [acceptanceTimeoutSec, setAcceptanceTimeoutSec] = useState(String(ACCEPTANCE_TIMEOUT_DEFAULT_MS / 1000));
  // zx_20261210_2 S5：预算硬闸倍数（0=关；缺省 2）。
  const [budgetHardRatio, setBudgetHardRatio] = useState(String(BUDGET_HARD_PAUSE_RATIO_DEFAULT));
  // zx_20261005 M8: 许可状态 / 输入 / 结果提示 + 应用版本（版本取 `app.getVersion()`，不再手写字面量）。
  const [lic, setLic] = useState<LicenseStatus | null>(null);
  const [licInput, setLicInput] = useState('');
  const [licMsg, setLicMsg] = useState('');
  const [licBusy, setLicBusy] = useState(false);
  // zx_20261023_5 批五: 云端权益（main 缓存真源）。本页只上屏**同步结果/不可达原因**，
  //   不解析 JSON、不自行加档——档位合并只发生在 main `resolveLicenseState` 一处。
  const [cloud, setCloud] = useState<CloudEntitlementPayload | null>(null);
  const [cloudBusy, setCloudBusy] = useState(false);
  const [cloudMsg, setCloudMsg] = useState('');
  // zx_20261012_1 批四: 示例项目一键载入/删除（与真实数据隔离；真逻辑在 main 侧 core/sample-project.ts）。
  const [sampleMsg, setSampleMsg] = useState('');
  const [sampleBusy, setSampleBusy] = useState(false);
  const [appVersion, setAppVersion] = useState('');
  // zx_20261005 M11: 定价与权益（真源 main `core/pricing.ts`）；读不到就整块不显示，不摆空壳价。
  const [pricing, setPricing] = useState<LicensePricingPayload | null>(null);
  // zx_20261018_2 批五: 档位能力对照（真源 main `core/tier-catalog.ts`，`included` 与真实软闸同一判据）。
  const [catalog, setCatalog] = useState<TierCatalogPayload | null>(null);
  // zx_20261022_3 批九: 档位用量（真源 main `core/tier-usage.ts`）；读不到就整块不显示，不摆假 0。
  const [usage, setUsage] = useState<TierUsagePayload | null>(null);
  // zx_20261123_1「创·限」：创始人模式状态（真源 main `core/founder-mode.ts`）。
  //   `available=false`（打包版）⇒ 本栏不渲染；开关只写开发版，不影响对外档位表。
  const [founder, setFounder] = useState<FounderModeState | null>(null);
  const [founderBusy, setFounderBusy] = useState(false);
  const [founderMsg, setFounderMsg] = useState('');
  // zx_20261005 M21: ANS 缺省地址（来自 `ans:defaults` 的单一真源，作未配置时的 fallback / placeholder）。
  const [ansDefaultUrl, setAnsDefaultUrl] = useState('');
  // zx_20261005 M16: 三态判据（未配置 / 已配置 / 开发态）——由 main 侧 `ans:status` 过桥。
  //   渲染层**不自行推断**"配没配"（否则是同一判据的第二个落点，两侧漂开即名实不符）。
  const [ansStatus, setAnsStatus] = useState<{ configured: boolean; isDev: boolean } | null>(null);
  // zx_20261112_1 B4「诊」：ANS 连接测试——结果**就地**显示（不弹 alert），失败保留原因。
  const [ansTestBusy, setAnsTestBusy] = useState(false);
  const [ansTest, setAnsTest] = useState<{ ok: boolean; text: string } | null>(null);
  // zx_20261111_3「显」：第一行要的两件事之一——全局默认模型（`settings:get` 既有读口）。
  //   `modelReadOk=false` ⇒ 没取到，第一行说"未取得"，不冒充"按自动选型"。
  const [defaultModel, setDefaultModel] = useState<string>('');
  const [modelReadOk, setModelReadOk] = useState(false);
  // zx_20261011_4 M4: 多机协同**编排模式**（本机设置 `node.orchestrate_mode`）。词表由 main 一处真源给
  //   （`nodes:orchestrate-mode` 随读回传 `modes`）——本页只按它摆选项，不手抄 `off`/`auto`。
  const [orchMode, setOrchMode] = useState('off');
  const [orchModes, setOrchModes] = useState<string[]>([]);
  // zx_20261017_1 批三: 建单即派；zx_20261029_2 M7 起为三态（显式/缺省），策略与理由随读口一并回。
  const [autoDispatch, setAutoDispatch] = useState(false);
  const [autoPolicy, setAutoPolicy] = useState<{ source: 'explicit' | 'default'; reason: string } | null>(null);
  const ORCH_LABEL: Record<string, string> = {
    off: '关闭（默认）—— 全部在本机跑',
    auto: '自动外派 —— 本机并发占满时把溢出的就绪子任务派给他机',
  };

  const reloadLicense = async () => {
    try { setLic(await licenseApi.status()); } catch { /* 读不到就留空态，不打断设置页 */ }
  };
  useEffect(() => {
    void reloadLicense();
    licenseApi.appVersion().then(setAppVersion).catch(() => { /* 浏览器态无此通道 */ });
    licenseApi.pricing().then(setPricing).catch(() => { /* 浏览器态无此通道 */ });
    licenseApi.catalog().then(setCatalog).catch(() => { /* 浏览器态无此通道 */ });
    // 用量含 ANS 节点台账（异步、可能较慢）——不阻塞设置页其它内容。
    licenseApi.usage().then(setUsage).catch(() => { /* 浏览器态/ANS 不可达时整块不显示 */ });
    // 云端权益只读缓存（不发请求）；启动时 main 已 5 秒有界拉过一次。
    licenseApi.cloud().then(setCloud).catch(() => { /* 浏览器态无此通道 */ });
    // zx_20261123_1「创·限」：创始人模式状态（打包版 available=false，本页据此不渲染该栏）。
    licenseApi.founder().then(setFounder).catch(() => { /* 浏览器态无此通道 */ });
    // zx_20261111_3「显」：第一行要的默认模型（同一读口，不在渲染层猜）。
    invoke<string | null>('settings:get', 'model.default_model')
      .then((v) => { setDefaultModel(v || ''); setModelReadOk(true); })
      .catch(() => { setModelReadOk(false); });
  }, []);

  /** 用户点「重新同步」：main 侧拉一次（5s 有界、失败 fail-open）；档位可能因此变化 ⇒ 重取状态与用量。 */
  async function refreshCloudEntitlement() {
    setCloudBusy(true); setCloudMsg('');
    try {
      const next = await licenseApi.cloudRefresh();
      const { reason, ...payload } = next;
      setCloud(payload);
      setCloudMsg(reason ?? (next.active ? `已同步：${next.tierLabel ?? next.tier}` : '已同步：云端当前无生效权益'));
      await reloadLicense();
      licenseApi.usage().then(setUsage).catch(() => {});
    } catch (e) {
      setCloudMsg(`同步失败：${(e as Error).message}`);
    } finally { setCloudBusy(false); }
  }

  async function handleActivateLicense() {
    const text = licInput.trim();
    if (!text) { setLicMsg('请先粘贴许可文本'); return; }
    setLicBusy(true); setLicMsg('');
    try {
      const next = await licenseApi.activate(text);
      setLic(next); setLicInput(''); setLicMsg(`✓ 已激活：${next.tierLabel}`);
      // 档位变了 ⇒ 上限与升级差异跟着变；重取一次用量（失败不打断激活流程）。
      licenseApi.usage().then(setUsage).catch(() => {});
    } catch (e) {
      // 坏件如实回原因（`IpcError.code === 'LICENSE_INVALID'` 时 message 即校验结论）
      setLicMsg(`${e instanceof IpcError ? '' : '激活失败：'}${(e as Error).message}`);
    } finally { setLicBusy(false); }
  }

  /**
   * zx_20261123_1「创·限」：切换创始人模式。main 侧写库 + 即时刷新判据；
   * 返回后重拉用量——十行容量条随之变「不限」/复原，本页不自行改数字。
   */
  async function toggleFounder(on: boolean) {
    if (founderBusy) return;
    setFounderBusy(true); setFounderMsg('');
    try {
      const next = await licenseApi.founderSet(on);
      setFounder(next);
      licenseApi.usage().then(setUsage).catch(() => { /* 用量读不到不打断开关 */ });
    } catch (e) {
      setFounderMsg(`切换失败：${(e as Error).message}`);
    } finally { setFounderBusy(false); }
  }

  // 加载 ANS 配置 + 桌面通知开关
  useEffect(() => {
    (async () => {
      try {
        // zx_20261005 M21: 未配置时的 fallback 取 `ans:defaults`（单一真源），不再手抄 localhost:3001——
        //   否则改端口后此处会显示一个**已不存在**的地址（名实不符）。
        const defUrl = await ansApi.defaults().then((d) => d.baseUrl).catch(() => '');
        setAnsDefaultUrl(defUrl);
        // zx_20261005 M16: 三态由 main 侧 `ans:status` 给（真源在 `resolveAnsCreds`+形态开关，不在此自判）。
        ansApi.status().then((s) => setAnsStatus({ configured: !!s.configured, isDev: !!s.isDev })).catch(() => {});
        const all = await invoke<Record<string,string>>('settings:getAll') as unknown as Record<string,string>;
        // zx_20261005 M16: **不再**用开发凭据兜底（`||` 到 dev 缺省）——那是 dev 缺省在渲染层的
        //   第二个落点：生产构建里它会把开发凭据 **预填给用户**（本 M16 要拦的正是这件事）。
        //   表单缺省改为空串；开发态的 dev 缺省由 main 侧首启种子(`ansSeedCreds`)写库、此处 `all.*` 自然读到。
        // zx_20261022_3 批四：凭据字段**恒留空**（读口已脱敏，取回的是 `***` 或 null）——
        //   「留空＝不修改」，见 `handleSaveAns`；是否能显示占位由 `settings:secretStatus` 说。
        if (all) setAnsConfig({ ans_server_url: all.ans_server_url || defUrl, ans_api_key: '', ans_secret_key: '' });
        {
          const st = await invoke<Record<string, boolean>>('settings:secretStatus').catch(() => ({} as Record<string, boolean>));
          setAnsSecretSet({ apiKey: st?.ans_api_key === true, secretKey: st?.ans_secret_key === true });
        }
        setExplorationHardCap(all['engine.exploration_hard_cap'] ?? '');
        setSysNotif((all.ui_system_notifications ?? '1') !== '0');
        setDnd(all.ui_dnd === '1');
        setQuietStart(all.notify_quiet_start || '');
        setQuietEnd(all.notify_quiet_end || '');
        setQuietMuteCritical(all.notify_quiet_mute_critical === '1');
        setSoundEnabled((all.notify_sound_enabled ?? '1') !== '0');
        setSnd({ completed: (all.sound_completed ?? '1') !== '0', failed: (all.sound_failed ?? '1') !== '0', await: (all.sound_await ?? '1') !== '0' });
        // zx_20260909 X2④: 成果展示开关组装载(deliverable.* 点号键; 缺省视为 true)
        // zx_20260910_3 M3(G3): 判据改用与 main/渲染各页共用的唯一实现 boolSetting——
        // 它同时认 'false' 与历史写法的 '0'(旧写端曾落 '0'/'1', show_acceptance 残留 '0' 即此故)，开关才不再"关而不灭"
        const dl: Record<string, boolean> = {};
        for (const o of DELIV_OPTS) dl[o.key] = boolSetting(all[`deliverable.${o.key}`]);
        setDelivOpts(dl);
        // zx_20260909_1 补⑤: IM 通知组(im.* 点号键; 布尔键缺省 true, 写 'true'/'false'; 补发窗口为分钟数, 0=关)
        const im: Record<string, boolean> = {};
        for (const o of IM_OPTS) im[o.key] = boolSetting(all[`im.${o.key}`]);
        setImOpts(im);
        setOutboxRetryMin(all['im.outbox_retry_min'] ?? '10');
        // zx_20261012_2 批一: 策略闸开关 + 五个 policy.* 数值(键名取自共用名单; 读不到留空=内置缺省)
        setPolicyCheck(boolSetting(all['engine.policy_check']));
        // zx_20261023_5 批一：关键路径优先（同一把 boolSetting 尺；缺省即开）
        setCriticalPath(boolSetting(all['sched.critical_path']));
        // zx_20261013_1 批一: 能力把关开关（同 `boolSetting` 一处真源；缺省即开）
        setCapGate(boolSetting(all['engine.model_capability_gate']));
        // ⚠ 本键**缺省关**，不能用 `boolSetting`（它「只有明确说关才算关」⇒ 缺省为真）；
        //   引擎侧消费 `readBoolSettingDefaultOff`（同一把尺：「只有明确说开才算开」），面板侧用同一份三写法解析。
        setStrictFallback(parseTriState(all['engine.capability_strict_fallback']) === 'true');
        // zx_20261217_2 S4：评价标准卡接入执行链（**缺省关**：库里没这行 = 关 ⇒ 影子模式只落账；
        //   引擎侧读口 `readBoolSettingDefaultOff` 同一把尺——不能用"缺省即开"的 boolSetting 直接读）。
        setQualityRubric(all['engine.quality_rubric'] === undefined ? false : boolSetting(all['engine.quality_rubric']));
        // zx_20261217_4 S1「可达」：节点可达地址共享（缺省关；读口 `readBoolSettingDefaultOff` 同尺）。
        setReachabilityShare(all['node.reachability_share'] === undefined ? false : boolSetting(all['node.reachability_share']));
        // zx_20261028_2 M4：计划自动拆解（同一把 `boolSetting` 尺；缺省即开）
        setPlanAutoDecompose(boolSetting(all['engine.plan_auto_decompose']));
        // zx_20261029_3 M5：多段命令逐段校验（同一把 `boolSetting` 尺；缺省即开）
        setShellMultiSegment(boolSetting(all['engine.shell_multi_segment']));
        // zx_20261029_3 M3：退出带走后台进程组（同一把 `boolSetting` 尺；缺省即开）
        setKillBackgroundOnExit(boolSetting(all['engine.kill_background_on_exit']));
        // zx_20261204_3 S1「省」：三态键**不是布尔**，不能走 `boolSetting`（'shadow' 会被读成真）。
        {
          const v = all['engine.tool_result_fold'];
          setToolFoldMode(v === 'off' || v === 'on' || v === 'shadow' ? v : 'shadow');
        }
        // zx_20261206_2 §5 S5：上下文确定性压缩三态——缺省 `on`（脏值回落只记账），与 main 读口同口径。
        {
          const v = all['engine.context_compress_wire'];
          setContextCompressMode(v === 'off' || v === 'on' || v === 'shadow' ? v : 'on');
        }
        // zx_20261205_4 A3：run 内历史压缩三态（缺省/脏值 ⇒ off，与 main 读口同口径）。
        {
          const v = all['engine.run_compact'];
          setRunCompactMode(v === 'off' || v === 'on' || v === 'shadow' ? v : 'off');
        }
        // zx_20261113_4 B1「成」：项目画像首次自动成型（同一把 `boolSetting` 尺；缺省即开）
        setProfileAutoBootstrap(boolSetting(all['profile_auto_bootstrap']));
        // zx_20261107_1 B8：高级区自动枚举——键全部由白名单派生，本页不手抄；读口仍是同一把 `boolSetting` 尺
        const adv: Record<string, boolean> = {};
        for (const k of ADVANCED_BOOL_KEYS) {
          adv[k] = ADVANCED_DEFAULT_OFF_KEYS.has(k) ? parseTriState(all[k]) === 'true' : boolSetting(all[k]);
        }
        setAdvBool(adv);
        const pn: Record<string, string> = {};
        for (const o of POLICY_OVERRIDES) pn[o.key] = all[o.key] ?? '';
        setPolicyNums(pn);
        setMaxCostPer1k(all[MAX_COST_PER_1K_KEY] ?? '');
        setMachineMaxConcurrency(all[MACHINE_CONCURRENCY_SETTING_KEY] ?? '');
        // zx_20261125_2 B1「时」：库里是毫秒；空/非法显示缺省 10 分钟（引擎侧同一缺省常量）
        {
          const rt = Number(all[RUN_TIMEOUT_SETTING_KEY]);
          setRunTimeoutMin(Number.isFinite(rt) && rt > 0
            ? String(Math.max(1, Math.round(rt / 60_000)))
            : String(RUN_TIMEOUT_DEFAULT_MS / 60_000));
        }
        // zx_20261216_1 B2（M-10）：验收核对超时（库里毫秒；空/非法/越界显示缺省秒数）
        {
          const at = Number(all[ACCEPTANCE_TIMEOUT_SETTING_KEY]);
          const okAt = Number.isFinite(at) && at >= ACCEPTANCE_TIMEOUT_MIN_MS && at <= ACCEPTANCE_TIMEOUT_MAX_MS;
          setAcceptanceTimeoutSec(okAt ? String(Math.round(at / 1000)) : String(ACCEPTANCE_TIMEOUT_DEFAULT_MS / 1000));
        }
        // zx_20261210_2 S5：预算硬闸（空/非法显示缺省；0 合法=关闭）。
        {
          const bh = String(all[BUDGET_HARD_PAUSE_RATIO_KEY] ?? '').trim();
          const n = Number(bh);
          setBudgetHardRatio(bh !== '' && Number.isFinite(n) && n >= 0 && n <= BUDGET_HARD_PAUSE_RATIO_MAX ? String(n) : String(BUDGET_HARD_PAUSE_RATIO_DEFAULT));
        }
        // zx_20261011_4 M4: 编排模式（词表随读回传；取不到就留空态，不下发假模式）
        nodesApi.orchestrateMode().then((r) => { setOrchMode(r.mode); setOrchModes(Array.isArray(r.modes) ? r.modes : []); }).catch(() => { /* 浏览器态无此通道 */ });
        // zx_20261017_1 批三: 建单即派开关（zx_20261029_2 M7：连同策略/理由读回；取不到即保持关，不假装已开）
        nodesApi.autoDispatch().then((r) => { setAutoDispatch(!!r.enabled); setAutoPolicy(r.policy ?? null); }).catch(() => { /* 浏览器态无此通道 */ });
      } catch {} finally { setAnsLoaded(true); }
    })();
  }, []);

  const toggleSysNotif = async (on: boolean) => {
    setSysNotif(on);
    await saveSetting('桌面通知', 'ui_system_notifications', on ? '1' : '0', () => setSysNotif(!on));
  };
  const toggleDnd = async (on: boolean) => {
    setDnd(on);
    await saveSetting('免打扰总开关', 'ui_dnd', on ? '1' : '0', () => setDnd(!on));
  };

  const setQuietHour = async (which: 'start' | 'end', v: string) => {
    const prev = which === 'start' ? quietStart : quietEnd;
    if (which === 'start') setQuietStart(v); else setQuietEnd(v);
    const label = which === 'start' ? '免打扰开始时间' : '免打扰结束时间';
    const key = which === 'start' ? 'notify_quiet_start' : 'notify_quiet_end';
    await saveSetting(label, key, v, () => {
      if (which === 'start') setQuietStart(prev); else setQuietEnd(prev);
    });
  };
  const toggleQuietMuteCritical = async (on: boolean) => {
    setQuietMuteCritical(on);
    await saveSetting('安静时段连失败也静音', 'notify_quiet_mute_critical', on ? '1' : '0', () => setQuietMuteCritical(!on));
  };
  const toggleSoundGlobal = async (on: boolean) => {
    setSoundEnabled(on);
    await saveSetting('提示音', 'notify_sound_enabled', on ? '1' : '0', () => setSoundEnabled(!on));
  };
  const toggleSoundClass = async (cls: 'completed' | 'failed' | 'await', on: boolean) => {
    setSnd((p) => ({ ...p, [cls]: on }));
    const key = { completed: 'sound_completed', failed: 'sound_failed', await: 'sound_await' }[cls];
    const label = { completed: '完成提示音', failed: '失败提示音', await: '需输入提示音' }[cls];
    await saveSetting(label, key, on ? '1' : '0', () => setSnd((p) => ({ ...p, [cls]: !on })));
  };
  const toggleDeliv = async (key: string, on: boolean) => {
    setDelivOpts((p) => ({ ...p, [key]: on }));
    // M5 实机复核修: 写 'true'/'false'(deliverable.* 消费方按 !=='false' 判定); 写 '0'/'1' 会致关闭不生效
    await saveSetting('成果展示开关', `deliverable.${key}`, on ? 'true' : 'false', () => setDelivOpts((p) => ({ ...p, [key]: !on })));
  };
  const toggleIm = async (key: string, on: boolean) => {
    setImOpts((p) => ({ ...p, [key]: on }));
    // 与 deliverable.* 同口径: 消费方按 !=='false' 判定, 故写 'true'/'false'(写 '0'/'1' 会致关闭不生效)
    await saveSetting('IM 通知开关', `im.${key}`, on ? 'true' : 'false', () => setImOpts((p) => ({ ...p, [key]: !on })));
  };
  const commitOutboxMinutes = async (raw: string) => {
    const prev = outboxRetryMin;
    const v = Math.max(0, Math.min(1440, Math.floor(Number(raw) || 0)));
    setOutboxRetryMin(String(v));
    await saveSetting('IM 补发窗口（分钟）', 'im.outbox_retry_min', String(v), () => setOutboxRetryMin(prev));
  };
  // zx_20261012_2 批一: 策略闸开关 + 数值提交口（照 `commitOutboxMinutes` 手法：受控输入 + 失焦提交 + 回写钳位值）。
  //   空串**不**当 0——按"用内置缺省"办（主进程 `readNumberSetting` 读空即回落 `DEFAULT_POLICIES` 同名字段）。
  const togglePolicyCheck = async (on: boolean) => {
    setPolicyCheck(on);
    await saveSetting('策略闸', 'engine.policy_check', on ? 'true' : 'false', () => setPolicyCheck(!on));
  };
  // zx_20261023_5 批一：关键路径优先（缺省即开；写 'true'/'false' 与 `boolSetting` 同口径）
  const toggleCriticalPath = async (on: boolean) => {
    setCriticalPath(on);
    await saveSetting('关键路径优先', 'sched.critical_path', on ? 'true' : 'false', () => setCriticalPath(!on));
  };
  // zx_20261013_1 批一: 能力把关开关（`engine.model_capability_gate`，缺省即开；写 'true'/'false' 与消费端一致）。
  const toggleCapGate = async (on: boolean) => {
    setCapGate(on);
    await saveSetting('能力硬需把关', 'engine.model_capability_gate', on ? 'true' : 'false', () => setCapGate(!on));
  };
  // zx_20261022_3 批六: 严格备用开关（`engine.capability_strict_fallback`，**缺省关**；写 'true'/'false'，
  //   读端 `readBoolSettingDefaultOff` 亦认 '1'/'on'，故历史写法不会把用户的开读成关）。
  const toggleStrictFallback = async (on: boolean) => {
    setStrictFallback(on);
    await saveSetting('严格备用', 'engine.capability_strict_fallback', on ? 'true' : 'false', () => setStrictFallback(!on));
  };
  // zx_20261217_2 S4：评价标准卡硬闸开关（**缺省关**；写 'true'/'false' 与 `readBoolSettingDefaultOff` 同口径）。
  //   关 ⇒ 影子模式（只落账 `context_json.quality_rubric`，分数与 CAP 压降逐字不变，一键可回滚）。
  const toggleQualityRubric = async (on: boolean) => {
    setQualityRubric(on);
    await saveSetting('评价标准卡硬闸', 'engine.quality_rubric', on ? 'true' : 'false', () => setQualityRubric(!on));
  };
  // zx_20261217_4 S1「可达」：节点可达地址共享开关（缺省关；关 ⇒ 心跳不带 `reachable`，ANS 台账 reach_addr 清 NULL）。
  const toggleReachabilityShare = async (on: boolean) => { setReachabilityShare(on); await saveSetting('共享私网可达地址', 'node.reachability_share', on ? 'true' : 'false', () => setReachabilityShare(!on)); };
  // zx_20261028_2 M4：计划自动拆解（缺省即开；写 'true'/'false' 与 `readBoolSetting` 同口径）
  const togglePlanAutoDecompose = async (on: boolean) => {
    setPlanAutoDecompose(on);
    await saveSetting('计划自动拆解', 'engine.plan_auto_decompose', on ? 'true' : 'false', () => setPlanAutoDecompose(!on));
  };
  // zx_20261029_3 M5：多段命令逐段校验（缺省即开；写 'true'/'false' 与 `readBoolSetting` 同口径）
  const toggleShellMultiSegment = async (on: boolean) => {
    setShellMultiSegment(on);
    await saveSetting('多段命令逐段校验', 'engine.shell_multi_segment', on ? 'true' : 'false', () => setShellMultiSegment(!on));
  };
  // zx_20261029_3 M3：退出带走后台进程组（缺省即开；写 'true'/'false' 与 `readBoolSetting` 同口径）
  // zx_20261113_4 B1「成」：项目画像自动成型开关（缺省即开；写 'true'/'false' 与主进程 `readBoolSetting` 同口径）。
  const toggleProfileAutoBootstrap = async (on: boolean) => {
    setProfileAutoBootstrap(on);
    await saveSetting('项目画像自动成型', 'profile_auto_bootstrap', on ? 'true' : 'false', () => setProfileAutoBootstrap(!on));
  };
  const toggleKillBackgroundOnExit = async (on: boolean) => {
    setKillBackgroundOnExit(on);
    await saveSetting('退出带走后台进程组', 'engine.kill_background_on_exit', on ? 'true' : 'false', () => setKillBackgroundOnExit(!on));
  };
  // zx_20261204_3 S1「省」：三态写口——写的就是引擎读的同一串（'off'/'shadow'/'on'），不翻译成布尔。
  const changeToolFoldMode = async (mode: 'off' | 'shadow' | 'on') => {
    const prev = toolFoldMode;
    setToolFoldMode(mode);
    await saveSetting('工具输出折叠', 'engine.tool_result_fold', mode, () => setToolFoldMode(prev));
  };
  // zx_20261204_10 S6：上下文确定性压缩三态写口（同一串 'off'/'shadow'/'on'，不翻译成布尔）。
  const changeContextCompressMode = async (mode: 'off' | 'shadow' | 'on') => {
    const prev = contextCompressMode;
    setContextCompressMode(mode);
    await saveSetting('上下文确定性压缩', 'engine.context_compress_wire', mode, () => setContextCompressMode(prev));
  };
  // zx_20261205_4 A3：run 内历史压缩三态写口（off/shadow/on，不翻译成布尔）。
  const changeRunCompactMode = async (mode: 'off' | 'shadow' | 'on') => {
    const prev = runCompactMode;
    setRunCompactMode(mode);
    await saveSetting('Run 内历史压缩', 'engine.run_compact', mode, () => setRunCompactMode(prev));
  };
  // zx_20261107_1 B8：高级区开关——全部由白名单枚举而来，写 'true'/'false' 与消费端 `boolSetting` 同口径。
  //   刻意**不含** `node.external_inbound`（缺省关 + 须真起真停，走协同页 `external:setInbound`）。
  const toggleAdvancedBool = async (key: string, on: boolean) => {
    setAdvBool((p) => ({ ...p, [key]: on }));
    await saveSetting(ADVANCED_BOOL_LABELS[key] ?? key, key, on ? 'true' : 'false', () => setAdvBool((p) => ({ ...p, [key]: !on })));
  };
  const commitPolicyNum = async (key: string, raw: string, min: number, max: number) => {
    const prev = policyNums[key] ?? '';
    const t = raw.trim();
    const n = Number(t);
    const v = t === '' || !Number.isFinite(n) ? '' : String(Math.max(min, Math.min(max, Math.floor(n))));
    setPolicyNums((p) => ({ ...p, [key]: v }));
    await saveSetting(POLICY_NUM_LABELS[key]?.label ?? key, key, v, () => setPolicyNums((p) => ({ ...p, [key]: prev })));
  };
  /**
   * zx_20260924 M6-c: 成本上限的提交口。与 `commitOutboxMinutes` 同形（受控输入 + 失焦提交 + 回写规范化后的值）。
   *
   * 判据与**读端 `readMaxCostPer1k` 同口径**：空 / 非数 / ≤0 一律按"未配置"办（**键写空串**）。
   *   特别地 `0` **不**是"不限"、也不能当上限用——ANS 侧 `(input+output) <= 0` 是"只要免费模型"，
   *   手滑写个 0 会把整池付费模型一次筛没（这正是读端宁 `undefined` 也不返回 0 的原因）。
   */
  /**
   * zx_20261011_4 M4: 编排模式的提交口。写口过 main（`nodes:set-orchestrate-mode`）校验并落库；
   *   失败（含非法值）则**回滚本地显示**（不把"没写进去"显示成"已切过去"）。
   */
  const commitOrchMode = async (mode: string) => {
    const prev = orchMode;
    setOrchMode(mode);
    try {
      await nodesApi.setOrchestrateMode(mode);
    } catch (e) {
      setOrchMode(prev);
      fb.fail('「编排模式」未保存', e);
    }
  };
  /** zx_20261017_1 批三: 建单即派开关提交口（失败回滚显示，不把"没写进去"显示成"已开"）。
   *  zx_20261029_2 M7：写口落的是**显式**值——成功后策略来源随之变为 `explicit`（理由跟 main 同一句话）。 */
  const toggleAutoDispatch = async (on: boolean) => {
    const prev = autoDispatch;
    const prevPolicy = autoPolicy;
    setAutoDispatch(on);
    try {
      await nodesApi.setAutoDispatch(on);
      setAutoPolicy({ source: 'explicit', reason: on ? '已手动开启' : '已手动关闭' });
    } catch (e) {
      setAutoDispatch(prev);
      setAutoPolicy(prevPolicy);
      fb.fail('「建单即派」未保存', e);
    }
  };
  const commitMaxCostPer1k = async (raw: string) => {
    const prev = maxCostPer1k;
    const n = Number(raw);
    const v = Number.isFinite(n) && n > 0 ? String(n) : '';
    setMaxCostPer1k(v);
    await saveSetting('模型选型成本上限', MAX_COST_PER_1K_KEY, v, () => setMaxCostPer1k(prev));
  };
  /** zx_20261018_3 批四「度」: 机器并发上限提交口——留空/非数/≤0 ⇒ 写空串 = 回到 CPU 派生缺省。 */
  const commitMachineMaxConcurrency = async (raw: string) => {
    const prev = machineMaxConcurrency;
    const n = Number(raw);
    const v = Number.isFinite(n) && n > 0 ? String(Math.floor(n)) : '';
    setMachineMaxConcurrency(v);
    await saveSetting('机器并发上限', MACHINE_CONCURRENCY_SETTING_KEY, v, () => setMachineMaxConcurrency(prev));
  };
  /** zx_20261125_2 B1「时」: 单轮执行时限提交口（分钟 UI、毫秒落库；1–60 分钟钳位，空/非法回 10）。 */
  const commitRunTimeoutMin = async (raw: string) => {
    const prev = runTimeoutMin;
    const n = Number(raw);
    const v = Number.isFinite(n) && n > 0
      ? String(Math.max(1, Math.min(60, Math.floor(n))))
      : String(RUN_TIMEOUT_DEFAULT_MS / 60_000);
    setRunTimeoutMin(v);
    await saveSetting('单轮执行时限', RUN_TIMEOUT_SETTING_KEY, String(Number(v) * 60_000), () => setRunTimeoutMin(prev));
  };
  /** zx_20261216_1 B2（M-10）：验收核对超时提交口（秒 UI、毫秒落库；30–1800 秒钳位，空/非法回缺省 600）。 */
  const commitAcceptanceTimeoutSec = async (raw: string) => {
    const prev = acceptanceTimeoutSec;
    const n = Number(raw);
    const minS = ACCEPTANCE_TIMEOUT_MIN_MS / 1000;
    const maxS = ACCEPTANCE_TIMEOUT_MAX_MS / 1000;
    const v = Number.isFinite(n) && n > 0
      ? String(Math.max(minS, Math.min(maxS, Math.floor(n))))
      : String(ACCEPTANCE_TIMEOUT_DEFAULT_MS / 1000);
    setAcceptanceTimeoutSec(v);
    await saveSetting('验收核对超时', ACCEPTANCE_TIMEOUT_SETTING_KEY, String(Number(v) * 1000), () => setAcceptanceTimeoutSec(prev));
  };
  /** zx_20261210_2 S5：预算硬闸提交口（0=关；0–10 倍，允许 0.5 步进；空/非法回缺省 2）。 */
  const commitBudgetHardRatio = async (raw: string) => {
    const prev = budgetHardRatio;
    const n = Number(raw);
    const v = Number.isFinite(n) && n >= 0
      ? String(Math.max(0, Math.min(BUDGET_HARD_PAUSE_RATIO_MAX, n)))
      : String(BUDGET_HARD_PAUSE_RATIO_DEFAULT);
    setBudgetHardRatio(v);
    await saveSetting('预算硬闸', BUDGET_HARD_PAUSE_RATIO_KEY, v, () => setBudgetHardRatio(prev));
  };
  const Switch = ({ on, onToggle }: { on: boolean; onToggle: (v: boolean) => void }) => (
    <button type="button" role="switch" aria-checked={on} onClick={() => onToggle(!on)} className={`relative w-9 h-5 shrink-0 rounded-full transition-colors ${on ? 'bg-accent' : 'bg-line-strong'}`}>
      <span className={`absolute top-0.5 left-0.5 h-4 w-4 rounded-full bg-surface shadow transition-transform ${on ? 'translate-x-4' : ''}`} />
    </button>
  );

  const handleSaveAns = async () => {
    try {
      await invoke('settings:set', 'ans_server_url', ansConfig.ans_server_url);
      // zx_20261022_3 批四：**留空＝不修改**（占位符语义）——空串写回会把已配凭据清掉。
      if (ansConfig.ans_api_key !== '') await invoke('settings:set', 'ans_api_key', ansConfig.ans_api_key);
      if (ansConfig.ans_secret_key !== '') await invoke('settings:set', 'ans_secret_key', ansConfig.ans_secret_key);
      const st = await invoke<Record<string, boolean>>('settings:secretStatus').catch(() => ({} as Record<string, boolean>));
      setAnsSecretSet({ apiKey: st?.ans_api_key === true, secretKey: st?.ans_secret_key === true });
      setAnsConfig((p) => ({ ...p, ans_api_key: '', ans_secret_key: '' }));
      setAnsSaved(true); setTimeout(() => setAnsSaved(false), 2000);
    } catch (e) {
      // 服务地址/凭据是**服务器连接的唯一入口**——写失败必须说，不能让界面装作"已保存"。
      fb.fail('ANS 配置未保存', e);
    }
  };

  /**
   * zx_20261112_1 B4「诊」：ANS「测试连接」——真发一次**受保护**请求（`admin:health` 的 ANS 探针，
   *   三态 + 依据），不另造二值判据。结果就地显示；探针本身失败也如实说"未完成 + 原因"。
   */
  const handleTestAns = async () => {
    if (ansTestBusy) return;
    setAnsTestBusy(true);
    setAnsTest(null);
    try {
      const d = (await adminApi.health()) as { report?: HealthReport };
      const item = d?.report?.items?.find((i) => i.key === 'ans');
      if (!item) {
        setAnsTest({ ok: false, text: '健康自检未返回 ANS 一项（本机自检未完成），无法判定' });
        return;
      }
      const level = isHealthLevel(item.level) ? HEALTH_LEVEL_LABEL[item.level] : String(item.level);
      setAnsTest({ ok: item.level === 'ok', text: `ANS ${level}${item.evidence ? `：${item.evidence}` : ''}` });
    } catch (e) {
      setAnsTest({ ok: false, text: `测试未完成：${(e as Error).message}` });
    } finally {
      setAnsTestBusy(false);
    }
  };

  const handleInstallSample = async () => {
    if (sampleBusy) return;
    setSampleBusy(true); setSampleMsg('载入中…');
    try {
      const r = await sampleApi.install();
      setSampleMsg(r.created ? '示例项目已载入——到「项目」页即可看到。' : '示例项目已存在，未重复载入。');
    } catch (e) { setSampleMsg(`载入失败：${(e as Error).message}`); }
    setSampleBusy(false);
  };

  const handleRemoveSample = async () => {
    if (sampleBusy) return;
    setSampleBusy(true); setSampleMsg('删除中…');
    try {
      const r = await sampleApi.remove();
      setSampleMsg(r.removed ? '示例项目已删除（含落盘产出物）。' : '未找到示例项目，无需删除。');
    } catch (e) { setSampleMsg(`删除失败：${(e as Error).message}`); }
    setSampleBusy(false);
  };

  const handleCheckUpdate = async () => {
    if (!window.electronAPI?.isElectron) { setUpdateMsg('仅桌面端支持'); return; }
    setChecking(true); setUpdatePercent(null); setUpdateMsg('检查中...');
    try {
      const r = await window.electronAPI.checkForUpdates();
      // 无更新通道时 main 如实返回原因——照实上屏，不写"检查中"了事
      if (r && r.started === false) setUpdateMsg(r.reason || '未配置更新通道');
      else setUpdateMsg('已触发检查，如有新版本会提示');
    } catch (e) { setUpdateMsg((e as Error).message); }
    setChecking(false);
  };

  const handleChangePassword = async (e: React.FormEvent) => {
    e.preventDefault(); setPwMsg(''); setPwOk(false);
    try {
      const token = await window.electronAPI?.getToken();
      if (!token) { setPwMsg('未登录'); return; }
      const parts = token.split('.'); const payload = JSON.parse(atob(parts[1]!));
      const result = await invoke<{ success?: boolean; error?: string }>('auth:changePassword', { userId: payload.sub, oldPassword: pwForm.oldPassword, newPassword: pwForm.newPassword }) as { success?: boolean; error?: string };
      if ((result as { success?: boolean }).success) { setPwOk(true); setPwMsg('密码修改成功'); setPwForm({ oldPassword: '', newPassword: '' }); }
      else setPwMsg((result as { error?: string }).error || '修改失败');
    } catch (e) { setPwMsg((e as Error).message); }
  };

  // 云端权益一行的人话（如实分档；词表/档位名由 main 给，此处不自行加档、不自译来源）。
  const cloudText = !cloud
    ? '—'
    : !cloud.configured
      ? '未配置 ANS 凭据（按本地许可运行）'
      : cloud.active
        ? `${cloud.tierLabel ?? cloud.tier}（云端下发）`
        : cloud.fetchedAt
          ? `无生效权益（${cloud.sourceLabel ?? '未签发'}）`
          : '尚未同步';

  // ═══ zx_20261208_1 S1「一屏一事」：分区导航（左栏目录 ↔ 右区单区 ↔ 深链）═══════
  //   分区表与区块词表在 `lib/settingsNav.ts`（唯一真源）；这里只做三件事：
  //   ① 选当前分区（缺省第一个；地址栏 `#settings-<id>` 可直达，刷新/贴给别人都不丢）；
  //   ② 搜索只收窄**目录**（不再把卡片「变没」——"搜索说没有"是谎，这条纪律不变）；
  //   ③ 点区块 → 落到所属分区并滚到该卡（区块深链 `#settings-ans` 同样可用）。
  const [activeSectionId, setActiveSectionId] = useState<string>(
    () => parseSettingsHash(window.location.hash)?.sectionId ?? defaultSectionId(),
  );
  const [activeBlock, setActiveBlock] = useState<string>(() => parseSettingsHash(window.location.hash)?.blockId ?? '');
  const pendingScroll = useRef<string>('');

  /** 选中一个分区/区块：写地址栏（replaceState，不新增历史条目）+ 记下待滚动目标。 */
  const pick = (sectionId: string, blockId?: string): void => {
    setActiveSectionId(sectionId);
    setActiveBlock(blockId ?? '');
    pendingScroll.current = blockId ?? '';
    const hash = `#${blockAnchor(blockId ?? sectionId)}`;
    if (window.location.hash !== hash) window.history.replaceState(null, '', hash);
  };

  // 地址栏变化（手改 / 从别处点链接进来）→ 跟着换区；认不出的 hash 不猜，保持现状。
  useEffect(() => {
    const onHash = (): void => {
      const hit = parseSettingsHash(window.location.hash);
      if (!hit) return;
      setActiveSectionId(hit.sectionId);
      setActiveBlock(hit.blockId);
      pendingScroll.current = hit.blockId;
    };
    window.addEventListener('hashchange', onHash);
    return () => window.removeEventListener('hashchange', onHash);
  }, []);

  // 滚动定位：等这一区渲染完再滚（否则拿不到节点）。
  useEffect(() => {
    const target = pendingScroll.current;
    if (!target) return;
    pendingScroll.current = '';
    document.getElementById(blockAnchor(target))?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }, [activeSectionId, activeBlock]);

  // zx_20261208_4 S6「设置可直达」：过滤判据在 `lib/settings-search.ts`（纯函数，单测在
  //   `settings-search.test.ts`）；本页只消费三件结果——目录条目、空态文案、命中区块锚点。
  //   空查询 = 全量，目录不因搜索而撒谎（S1 立的纪律，S6 不破）。
  const search = searchSettings(settingsQuery);
  const q = search.query;
  const visibleEntries: SidebarEntry[] = search.entries;
  const noMatch = search.noMatch;
  const activeSection = findSection(activeSectionId) ?? SETTINGS_SECTIONS[0]!;
  const blockLabel = (blockId: string): string => SETTINGS_BLOCKS[blockId]?.label ?? blockId;

  // 搜索时若当前分区不在命中里，把视线带到第一个命中区（否则「目录里点得到、右区却空着」）。
  useEffect(() => {
    if (!q) return;
    if (sectionMatches(activeSection, q)) return;
    const first = visibleEntries[0]?.section.id;
    if (first) setActiveSectionId(first);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [q]);

  // zx_20261208_4 S6「命中即滚到该项并高亮」：
  //   ① 一屏只渲染一个分区（S1），所以**只标注当前区里命中的块**——别的区还没渲染，不假装它在那儿；
  //   ② 高亮走 `data-settings-hit="1"`（样式见 `index.css`：语义色描边 + 淡底，零新增 token）；
  //   ③ 滚动只为「用户刚打了一个字」服务：清掉上一轮标记 → 标新的 → 滚到本区第一个命中，
  //      本区一个都没命中（分区名命中）就滚到分区标题，绝不让视线停在空白处。
  useEffect(() => {
    const clearHits = (): void => {
      document.querySelectorAll('[data-settings-hit="1"]').forEach((el) => el.removeAttribute('data-settings-hit'));
    };
    if (!q) {
      clearHits();
      return;
    }
    // 等这一区渲染完再标/滚（否则拿不到节点）。
    const raf = requestAnimationFrame(() => {
      clearHits();
      const hitHere = activeSection.items.filter((b) => blockMatches(b, q));
      for (const b of hitHere) document.getElementById(blockAnchor(b))?.setAttribute('data-settings-hit', '1');
      const target = hitHere[0] ? blockAnchor(hitHere[0]) : `settings-section-${activeSection.id}`;
      document.getElementById(target)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    });
    return () => cancelAnimationFrame(raf);
  }, [q, activeSection.id]);

  // zx_20261111_3「显」：第一行——只回答"还差什么才能跑起来"；一切就绪时不摆按钮。


  // zx_20261111_3「显」：第一行——只回答"还差什么才能跑起来"；一切就绪时不摆按钮。
  const settingsNextAction = nextActionForSettings({
    ans: ansStatus == null ? 'unknown' : (ansStatus.configured ? 'configured' : 'unconfigured'),
    ansNote: ansStatus == null ? 'ANS 状态未取得' : null,
    defaultModel: modelReadOk ? defaultModel : null,
  });
  function handleSettingsNextAction(aid: NextActionId): void {
    // 「去配置」落到 ANS 卡所在的**分区**并滚到该卡（S1 后 ANS 卡不再与其它卡同屏，故先换区再滚）。
    if (aid !== 'open_settings') return;
    const owner = sectionOfBlock('ans');
    if (owner) pick(owner.id, 'ans');
  }

  // ═══ zx_20261208_1 S1：六个分区组件的 props（**显式列出**：每区只拿自己那几张卡要用的状态与写口）═══
  //   刻意不做「一坨 ctx 全下发」：那会让分区边界形同虚设，也看不出哪张卡依赖哪份真源。
  const serviceProps: ServiceSectionProps = {
    ansLoaded,
    ansStatus,
    ansConfig,
    setAnsConfig,
    ansDefaultUrl,
    ansSecretSet,
    showSecret,
    setShowSecret,
    ansSaved,
    handleSaveAns,
    handleTestAns,
    ansTestBusy,
    ansTest,
    maxCostPer1k,
    setMaxCostPer1k,
    commitMaxCostPer1k,
    machineMaxConcurrency,
    setMachineMaxConcurrency,
    commitMachineMaxConcurrency,
    runTimeoutMin,
    setRunTimeoutMin,
    commitRunTimeoutMin,
    acceptanceTimeoutSec,
    setAcceptanceTimeoutSec,
    commitAcceptanceTimeoutSec,
    budgetHardRatio,
    setBudgetHardRatio,
    commitBudgetHardRatio,
    capGate,
    toggleCapGate,
    strictFallback,
    toggleStrictFallback,
    qualityRubric,
    toggleQualityRubric,
    reachabilityShare, toggleReachabilityShare,
  };

  const notifyProps: NotifySectionProps = {
    sysNotif,
    toggleSysNotif,
    dnd,
    toggleDnd,
    quietStart,
    quietEnd,
    setQuietHour,
    quietMuteCritical,
    toggleQuietMuteCritical,
    soundEnabled,
    toggleSoundGlobal,
    snd,
    toggleSoundClass,
    imOpts,
    toggleIm,
    outboxRetryMin,
    setOutboxRetryMin,
    commitOutboxMinutes,
    delivOpts,
    toggleDeliv,
  };

  const engineProps: EngineSectionProps = {
    criticalPath,
    toggleCriticalPath,
    planAutoDecompose,
    togglePlanAutoDecompose,
    shellMultiSegment,
    toggleShellMultiSegment,
    killBackgroundOnExit,
    toggleKillBackgroundOnExit,
    policyCheck,
    togglePolicyCheck,
    explorationHardCap,
    setExplorationHardCap,
    commitExplorationHardCap,
    policyNums,
    setPolicyNums,
    commitPolicyNum,
    POLICY_NUM_LABELS,
    orchMode,
    commitOrchMode,
    orchModes,
    ORCH_LABEL,
    autoDispatch,
    toggleAutoDispatch,
    autoPolicy,
    profileAutoBootstrap,
    toggleProfileAutoBootstrap,
  };

  const contextProps: ContextSectionProps = {
    toolFoldMode,
    changeToolFoldMode,
    toolFoldAb,
    toolFoldAbErr,
    contextCompressMode,
    changeContextCompressMode,
    runCompactMode,
    changeRunCompactMode,
    payloadUsage,
    payloadUsageErr,
    loadPayloadUsage,
    clearPayloads,
    payloadClearMsg,
  };

  const interfaceProps: InterfaceSectionProps = {
    themeChoice,
    changeTheme,
    tourMsg,
    resetTour,
    pwForm,
    setPwForm,
    pwMsg,
    pwOk,
    handleChangePassword,
  };

  const licenseProps: LicenseSectionProps = {
    lic,
    licInput,
    setLicInput,
    licMsg,
    setLicMsg,
    licBusy,
    handleActivateLicense,
    cloud,
    cloudText,
    cloudBusy,
    cloudMsg,
    refreshCloudEntitlement,
    pricing,
    catalog,
    usage, onClaimActivated: (next) => { setLic(next); licenseApi.usage().then(setUsage).catch(() => {}); },
    founder,
    founderMsg,
    toggleFounder,
    sampleMsg,
    sampleBusy,
    handleInstallSample,
    handleRemoveSample,
    appVersion,
    checking,
    updateMsg,
    updatePercent,
    handleCheckUpdate,
    advBool,
    toggleAdvancedBool,
  };

  // zx_20261121_3 M5：页头一句主张——只由已读到的 ANS / 模型状态派生（未读到时说"正在读取"）。
  const settingsClaim = ansStatus == null
    ? '正在读取 ANS 与模型配置…'
    : ansStatus.configured
      ? `ANS 已配置${modelReadOk && defaultModel ? ` · 默认模型 ${defaultModel.slice(0, 24)}` : ''}`
      : 'ANS 未配置——先填凭据；其余开关照常可用';

  return (
    <div>
      <PageHeader eyebrow="设置" title="设置" claim={settingsClaim} />
      {/* zx_20261108_1 B5：任一写口失败在此如实上屏（含原因），不再静默吞掉 */}
      <ActionFeedback note={fb.note} onClose={() => fb.setNote(null)} />
      {/* zx_20261111_3「显」：第一行——此刻是什么 / 凭什么 / 下一步点哪个 */}
      <div className="mb-4"><NextActionBar action={settingsNextAction} onAction={handleSettingsNextAction} /></div>

      {/* zx_20261208_4 S6「设置可直达」：搜索框放**页面顶部**（贴着页头、左栏目录之上）——
          按 key + 中文名过滤，命中即滚到该项并高亮（`[data-settings-hit="1"]`），
          整页一个都没命中时给一句空态文案（`SETTINGS_NO_MATCH_TEXT`）。 */}
      <div className="mb-4">
        <input
          aria-label="搜索设置"
          value={settingsQuery}
          onChange={(e) => setSettingsQuery(e.target.value)}
          placeholder="搜索设置（如：通知 / 模型 / 并发 / 记忆）"
          className="w-full px-3 py-2 border rounded-control text-sm focus:outline-none focus:ring-2 focus:ring-accent"
        />
        {q && !search.noMatch ? (
          <p className="mt-1 text-micro text-ink-mute">
            命中 {search.hitBlockIds.length} 个设置项 · 已滚到命中处并高亮
          </p>
        ) : null}
      </div>

      {/* zx_20261208_1 S1「一屏一事」：**左栏分区目录 + 右侧单区**。
          六个分区（≤7，米勒 7±2）按**用户决策频率**排，不按对象类型：模型与服务 → 通知与 IM →
          引擎与调度 → 上下文与省账 → 界面与账号 → 许可与系统。
          一屏只做一件事：此前 1956 行、二十多张卡同屏竞争，用户找「改模型」要滚很远，
          还得在一屏里同时做十几个决策；现在先选一件事，再看这件事的全部选项。 */}
      <div className="flex flex-col md:flex-row gap-6 items-start">
        <SettingsSidebar
          entries={visibleEntries}
          activeSectionId={activeSection.id}
          activeBlock={activeBlock}
          query={q}
          blockLabel={blockLabel}
          onPick={pick}
        />
        <div className="flex-1 min-w-0 w-full md:max-w-3xl">
          {noMatch ? (
            <EmptyState
              compact
              title={SETTINGS_NO_MATCH_TEXT}
              description="试试更短的关键词，或按左侧分区目录直接找。"
              action={<Button variant="secondary" size="sm" onClick={() => setSettingsQuery('')}>清除搜索</Button>}
            />
          ) : (
            <SectionShell section={activeSection}>
              {activeSection.id === 'service' && <ServiceSection {...serviceProps} />}
              {activeSection.id === 'notify' && <NotifySection {...notifyProps} />}
              {activeSection.id === 'engine' && <EngineSection {...engineProps} />}
              {activeSection.id === 'context' && <ContextSection {...contextProps} />}
              {activeSection.id === 'interface' && <InterfaceSection {...interfaceProps} />}
              {activeSection.id === 'license' && <LicenseSection {...licenseProps} />}
            </SectionShell>
          )}
        </div>
      </div>
    </div>
  );
}

// zx_20261208_1 S1 收口：本文件不再承载任何一张设置卡的 JSX——
//   分区目录 `lib/settingsNav.ts`、词表 `lib/settings-options.ts`、六张分区组件 `components/settings/*`。
//   （S1 之前这里是 1956 行的单文件长页：二十多张卡同屏竞争；现在只剩「读状态 + 写口 + 分区编排」。）
