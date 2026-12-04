import { useState, useEffect } from 'react';
import { NavLink, useNavigate, useLocation } from 'react-router-dom';
import { LogOut, BellRing, AlertTriangle, PanelLeftClose, PanelLeftOpen } from 'lucide-react';
// zx_20261013_1 批三: 导航表提为**一处真源**（`lib/navConfig`）——侧栏与首启导览消费同一个数组，
//   不再各自持有入口清单（导览词表由此派生，见 `tourEntries()`）。
import { NAV_GROUPS } from '../lib/navConfig';
// zx_20261204_8 S2「左栏两态」：状态真源在 settingsStore 的单一 key（`ui.sidebar.collapsed`），
//   表现派生（标题补偿/宽度类/按钮文案）在 lib/sidebarLayout 的纯函数里——组件只做「读 + 渲染 + 写回」。
import { useSettings, isSidebarCollapsed, setSidebarCollapsed } from '../lib/settingsStore';
import { SIDEBAR_NAV_ID, sidebarAsideClass, sidebarItemName, sidebarToggleLabel } from '../lib/sidebarLayout';
import brandLogo from '../assets/worker-ant-logo.png';
import { approvalApi, engine, im, license, type EngineBuildInfo } from '../lib/ipc';
import { useActivity } from '../lib/activity';
// zx_20261104_3 M3: 授权台角标——与 `/inbox` 页同一份取数（`approval:inbox`）与同一份保鲜词表。
import { useLiveQuery } from '../lib/useLiveQuery';
import { APPROVAL_LIVE_TYPES } from '../lib/approval-live';
// S6（方案 §4.3.4）：授权台角标的兜底轮询已删——改事件订阅 + 全局唯一 60s 兜底。
import { useAppEvent, useAppEventRefresher } from '../lib/useAppEvents';
import { imReminderChannel, isImRoute, imInboundNotice } from '../lib/im-reminder';
import NotificationBell from './NotificationBell';
import ActionNeeded from './ActionNeeded';
import CommandPalette from './CommandPalette';
import PresenceBar from './PresenceBar';

function decodeToken(token: string): { email?: string; role?: string } | null {
  try { const parts = token.split('.'); if (parts.length !== 3) return null; return JSON.parse(atob(parts[1]!)); } catch { return null; }
}

export default function AppLayout({ children }: { children: React.ReactNode }) {
  const navigate = useNavigate();
  const location = useLocation();
  // zx_20261204_8 S2「左栏两态」：展开/收起的**唯一真源**是设置缓存里的 `ui.sidebar.collapsed`
  //   （不是 useState）——key 缺失/非法 ⇒ 展开（裁定 Q8：默认展开）；切换后 `settings:set` 落库，
  //   重建组件/重开窗口时经 `useSettings()` 读回上次状态。**不**按 `window.innerWidth` 自适应。
  const settings = useSettings();
  const sidebarCollapsed = isSidebarCollapsed(settings);
  // 切换：先本地热更（界面即时生效），再落 DB；写库失败不吞选择（与 theme.setTheme 同一取舍）。
  //   焦点：按钮本身**不随两态卸载**（始终在侧栏头部），故点击/Enter 后焦点天然留在它上面。
  const handleToggleSidebar = (): void => {
    void setSidebarCollapsed(!sidebarCollapsed).catch(() => { /* 落库失败：界面已生效，下次启动回默认展开 */ });
  };
  // zx_20261202_5 S7：5 个高频页去结构线（中性分隔线置 0；语义色边框与表单控件边框保留）。
  //   只加一个作用域类，移除类即回退；不逐页改 JSX。
  const flatLines = location.pathname === '/'
    || /^\/tasks\/[^/]+/.test(location.pathname)
    || ['/peers', '/deliverables', '/inbox'].includes(location.pathname);
  const [user, setUser] = useState<{ email?: string; role?: string }>({});
  // zx_20260905 批6: 前瞻记忆「到期」提醒浮出——main 已推 prospective.due（此前 renderer 无消费被丢弃），这里全局消费：横幅浮出可点定位
  const [prospective, setProspective] = useState<{ content: string; projectId?: string } | null>(null);
  // zx_20260914 M1-3(海德格尔·在场): IM 导航红点——未读只在 main 算一次（`computeImUnread`），
  //   这里**只接收 main 推来的那一个数**（`im.unread`），绝不自己加减。见方案 §批 M1-B.1（方案①有竞态）。
  const [imUnread, setImUnread] = useState(0);
  // 侧栏版本号**不写死**：走 `app:version`（main 侧 `app.getVersion()` 唯一真源），
  //   写死的字面量每次发版就过期（0.2.0 就曾把首启崩溃版显示成"已更新"的样子）。
  const [appVersion, setAppVersion] = useState('');
  // zx_20261125_3 B2「陈」：dev 下源码/产物晚于进程启动 ⇒ 引擎陈旧横幅（打包版不判定）。
  const [buildInfo, setBuildInfo] = useState<EngineBuildInfo | null>(null);
  useEffect(() => { engine.buildInfo().then(setBuildInfo).catch(() => setBuildInfo(null)); }, []);
  // zx_20261002 M1: IM 跨页提醒（**原生横幅**那一路）——窗口不可见时，入站消息经系统通知送达。
  //   「该走哪条通道」由纯判据 `imReminderChannel` 定：不可见→native（此处），可见不在 IM 页→toast
  //   （`lib/toast.tsx`），可见且在本页→none。两条路互斥，不重复打扰。
  const { subscribe } = useActivity();
  useEffect(() => {
    return subscribe((e) => {
      if (e.type !== 'im.message_inbound') return;
      const channel = imReminderChannel({ visible: document.visibilityState === 'visible', onImPage: isImRoute(window.location.hash) });
      if (channel !== 'native') return;
      const { title, body } = imInboundNotice(e.raw as Record<string, unknown>);
      void window.electronAPI?.showNotification?.(title, body);
    });
  }, [subscribe]);

  useEffect(() => {
    if (window.electronAPI?.isElectron) {
      window.electronAPI.getToken().then(t => { if (t) setUser(decodeToken(t) || {}); });
      license.appVersion().then(setAppVersion).catch(() => { /* 通道未注册时留空 */ });
    } else {
      const t = localStorage.getItem('token');
      if (t) setUser(decodeToken(t) || {});
    }
  }, []);

  useEffect(() => {
    if (!window.electronAPI?.onTaskEvent) return;
    return window.electronAPI.onTaskEvent((event) => {
      // zx_20260914 M1-3: 未读推送（入站到达 / 标记已读 / 启动对账时由 main 的单点 `refreshImUnread` 发出）。
      if (event.type === 'im.unread') { setImUnread(Number(event.unread) || 0); return; }
      if (event.type !== 'prospective.due') return;
      setProspective({ content: String(event.content ?? '').slice(0, 140), projectId: event.projectId ? String(event.projectId) : undefined });
    });
  }, []);
  // zx_20260914 M1-3: 初值自取一次——启动那次推送早于渲染进程订阅（窗口还没建好），不自取则红点永为 0。
  useEffect(() => { void im.unread().then(r => setImUnread(Number(r?.unread) || 0)).catch(() => {}); }, []);
  // zx_20261104_3 M3: 授权台角标——数由 `approval:inbox` 一处派生（页面与角标不分家）；
  //   事件驱动刷新 + 15s 兜底（与 `/inbox` 页同引 `approval-live` 的常量）。
  const inbox = useLiveQuery(() => approvalApi.inbox(), [], { liveTypes: APPROVAL_LIVE_TYPES, debounceMs: 700 });
  // S6（方案 §4.3.4「每迁一处，删一处 setInterval，不并存」）：原 15s `inbox.reload()` 兜底轮询已删。
  //   角标与 `/inbox` 页同源（`approval:inbox` 一处派生），快路径走 `approvals` 键事件，
  //   漏事件由全局唯一 60s 兜底补（不再由导航栏自己开表）。
  useAppEvent('approvals', () => { void inbox.reload(); });
  useAppEventRefresher(() => { void inbox.reload(); });
  const inboxCount = inbox.data?.counts.total ?? 0;
  // 自动收起（新前瞻到期会重置）
  useEffect(() => {
    if (!prospective) return;
    const t = window.setTimeout(() => setProspective(null), 12_000);
    return () => window.clearTimeout(t);
  }, [prospective]);

  const handleLogout = async () => {
    if (window.electronAPI?.isElectron) await window.electronAPI.clearTokens();
    else { localStorage.removeItem('token'); localStorage.removeItem('refreshToken'); }
    navigate('/login');
  };

  return (
    <div className="flex h-screen">
      {/* zx_20261121_3 M5-c「墨与纸」：侧栏墨面、当前项纸色文字 + 2px 朱砂左棱（不用整块蓝底）。 */}
      {/* zx_20261128_3 P4b（用户裁定）：侧栏是**跨主题的深色轨道**——`--color-sidebar` 浅/暗两套都刻意
          保持深色（#171614 / #0e0d0a），文字用反白的 `--color-sidebar-ink`。这是品牌与对比取舍，
          **不是**主题跟随缺陷；若要浅色模式侧栏变浅，属全站导航改版，需另开一轮。 */}
      {/* zx_20261204_8 S2：两套宽度由纯函数 `sidebarAsideClass` 派生（展开 w-56 原值不动 / 收起 w-14）；
          品牌深色轨道（`bg-sidebar text-sidebar-ink`）是不变量，两态都不改。 */}
      <aside className={`${sidebarAsideClass(sidebarCollapsed)} bg-sidebar text-sidebar-ink flex flex-col shrink-0 transition-[width] duration-150`}
        aria-label="主导航">
        <div className={`border-b border-sidebar-ink/10 flex items-center gap-2 ${sidebarCollapsed ? 'p-2' : 'p-4'}`}>
          {sidebarCollapsed ? (
            /* 收起态只留品牌标识；名称补偿在 title 里，不靠文字节点撑宽度。 */
            <img src={brandLogo} alt="工蚁" title="工蚁 · Worker Ant Desktop" className="h-7 w-7 rounded-control" />
          ) : (
            <div className="min-w-0 flex-1">
              <h1 className="flex items-center gap-2 font-display text-lg font-semibold tracking-wide">
                <img src={brandLogo} alt="" className="h-7 w-7 rounded-control" />
                工蚁
              </h1>
              <p className="text-xs text-sidebar-ink/55 mt-0.5">Worker Ant Desktop</p>
            </div>
          )}
          {/* 两态切换按钮：`aria-expanded` 报当前态、`aria-controls` 指向 nav；Tab 可达、Enter 触发；
              按钮**不随两态卸载**（始终在侧栏头部）⇒ 切换后焦点天然留在按钮上（方案 §1.3 键盘行）。 */}
          <button
            type="button"
            onClick={handleToggleSidebar}
            aria-expanded={!sidebarCollapsed}
            aria-controls={SIDEBAR_NAV_ID}
            aria-label={sidebarToggleLabel(sidebarCollapsed)}
            title={sidebarToggleLabel(sidebarCollapsed)}
            className="ml-auto shrink-0 rounded-control p-1 text-sidebar-ink/55 hover:text-sidebar-ink hover:bg-sidebar-ink/5 transition-colors"
          >
            {sidebarCollapsed ? <PanelLeftOpen className="w-4 h-4" /> : <PanelLeftClose className="w-4 h-4" />}
          </button>
        </div>
        <nav id={SIDEBAR_NAV_ID} className="flex-1 overflow-y-auto p-2">
          {NAV_GROUPS.map(group => (
            <div key={group.label} className="mb-4">
              {/* 收起态只隐藏组名一行：条目一个不删（两态入口数量恒等 24）。 */}
              {!sidebarCollapsed && (
                <p className="pl-3.5 pr-3 mb-1.5 font-display text-micro font-medium tracking-[0.18em] text-sidebar-ink/40 uppercase">{group.label}</p>
              )}
              {group.items.map(({ to, icon: Icon, label }) => (
                <NavLink key={to} to={to} end={to === '/'} data-tour={to}
                  title={sidebarItemName(group.label, label)}
                  aria-label={sidebarItemName(group.label, label)}
                  className={({ isActive }) => `relative flex items-center gap-3 border-l-2 py-1.5 text-sm transition-colors ${sidebarCollapsed ? 'justify-center px-2' : 'px-3'} ${isActive ? 'border-cinnabar bg-sidebar-ink/5 text-sidebar-ink font-medium' : 'border-transparent text-sidebar-ink/70 hover:bg-sidebar-ink/5 hover:text-sidebar-ink'}`}>
                  <Icon className="w-4 h-4 shrink-0" />
                  {/* 收起态**只隐藏文字节点**（NavLink 本身照常渲染 ⇒ 两态可达性一致）。 */}
                  {!sidebarCollapsed && <span className="truncate">{label}</span>}
                  {/* zx_20260914 M1-3: IM 未读红点——数与托盘角标同源（都来自 main 那一次计算），
                      这里不自增、不自减；上限 99+ 只是显示收敛，不改真值。
                      S2：收起态改圆点，`title` 仍保留真值文案——「有未读」这一事实不隐藏。 */}
                  {to === '/im' && imUnread > 0 && (sidebarCollapsed ? (
                    <span className="absolute right-1.5 top-1.5 w-1.5 h-1.5 rounded-full bg-cinnabar" title={`${imUnread} 条未读消息`} />
                  ) : (
                    <span className="ml-auto min-w-[18px] px-1 rounded-full bg-cinnabar text-paper text-micro leading-[18px] text-center tnum" title={`${imUnread} 条未读消息`}>
                      {imUnread > 99 ? '99+' : imUnread}
                    </span>
                  ))}
                  {/* zx_20261104_3 M3: 待办角标（三类合计；数来自 approval:inbox，不在此自算）。
                      S2：收起态改圆点 + `title` 保留真值文案（与 IM 红点同一口径）。 */}
                  {to === '/inbox' && inboxCount > 0 && (sidebarCollapsed ? (
                    <span className="absolute right-1.5 top-1.5 w-1.5 h-1.5 rounded-full bg-sidebar-ink/50" title={`${inboxCount} 件授权待办（知识待办见待办页）`} />
                  ) : (
                    <span className="ml-auto min-w-[18px] px-1 rounded-full bg-sidebar-ink/15 text-sidebar-ink text-micro leading-[18px] text-center tnum" title={`${inboxCount} 件授权待办（知识待办见待办页）`}>
                      {inboxCount > 99 ? '99+' : inboxCount}
                    </span>
                  ))}
                </NavLink>
              ))}
            </div>
          ))}
        </nav>
        {/* S2：底部账户区在收起态只留「退出登录」图标（补 aria-label/title 名称补偿），
            邮箱与版本号只在展开态显示——收起是「窄」，不是「少一个能点的东西」。 */}
        <div className={`border-t border-sidebar-ink/10 space-y-2 ${sidebarCollapsed ? 'p-2' : 'p-3'}`}>
          {user.email && !sidebarCollapsed && <p className="text-xs text-sidebar-ink/55 truncate">{user.email}{user.role && <span className="ml-1 text-sidebar-ink/35">({user.role})</span>}</p>}
          <button onClick={handleLogout} aria-label="退出登录" title="退出登录" className={`flex items-center gap-2 text-xs text-sidebar-ink/55 hover:text-sidebar-ink transition-colors w-full ${sidebarCollapsed ? 'justify-center' : ''}`}><LogOut className="w-3 h-3 shrink-0" />{!sidebarCollapsed && <span>退出登录</span>}</button>
          {appVersion && !sidebarCollapsed && <p className="text-xs text-sidebar-ink/30 tnum">v{appVersion}</p>}
        </div>
      </aside>
      <main className="flex-1 flex flex-col min-w-0">
        {/* A3: 全局顶栏（通知中心入口 + 未来全局动作）——纸面 + 1px 线 */}
        <header className="h-12 shrink-0 bg-paper border-b border-line flex items-center justify-end px-4 gap-1 z-20">
          <ActionNeeded />
          <NotificationBell />
        </header>
        {/* zx_20261202_5 S4：全局滚动容器唯一 id——详情页整页刷新前后据此保存/恢复 scrollTop。 */}
        <div id="app-scroll" className={`flex-1 overflow-auto p-6 lg:p-8${flatLines ? ' wa-flat-lines' : ''}`}>
          {/* zx_20260908 D1/D4: 全局执行在场条（任意页可见，含无推进反色） */}
          <PresenceBar />
          {/* zx_20261125_3 B2「陈」：源码/产物在进程启动后更新 ⇒ 当前进程仍是旧引擎 */}
          {buildInfo?.stale && (
            <div className="mb-3 flex items-start gap-2 rounded-card border border-warn/30 bg-warn-soft p-3 text-sm text-warn">
              <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
              <div className="min-w-0 flex-1">
                <p className="text-xs font-semibold">当前桌面进程加载的引擎可能早于源码/产物</p>
                <p className="text-xs mt-0.5">{buildInfo.reason}；请重启桌面后新任务才生效（已运行的任务不受影响）。</p>
              </div>
            </div>
          )}
          {prospective && (
            <div className="mb-3 flex items-start gap-2 rounded-card border border-accent/20 bg-accent-soft p-3 text-sm shadow-card">
              <BellRing className="w-4 h-4 text-accent mt-0.5 shrink-0" />
              <div className="min-w-0 flex-1">
                <p className="text-xs font-semibold text-accent">前瞻记忆·到期提醒</p>
                <button type="button" onClick={() => { if (prospective.projectId) navigate(`/projects/${prospective.projectId}`); else navigate('/memories'); setProspective(null); }} className="text-left text-ink hover:text-accent hover:underline break-words transition-colors" title="点击定位">“{prospective.content}”</button>
              </div>
              {/* zx_20261202_1 S5（潘诺夫斯基三层 F3）：这个按钮只有「✕」字形，等于纯图标——
                  补 aria-label 让读屏知道它是「关闭提醒」，title 给鼠标悬浮同一句话；版式不动。 */}
              <button type="button" onClick={() => setProspective(null)} aria-label="关闭提醒" title="关闭提醒" className="text-accent/70 hover:text-accent text-xs transition-colors">✕</button>
            </div>
          )}
          {children}
        </div>
      </main>
      {/* G2 (2026-09-04_2): Cmd/Ctrl+K 命令面板 */}
      <CommandPalette />
    </div>
  );
}
