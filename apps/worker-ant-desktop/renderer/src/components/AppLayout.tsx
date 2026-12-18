import { useState, useEffect } from 'react';
import { NavLink, useNavigate, useLocation } from 'react-router-dom';
import { LogOut, BellRing, AlertTriangle, PanelLeftClose, PanelLeftOpen, ChevronDown, ChevronRight } from 'lucide-react';
// zx_20261013_1 批三: 导航表提为**一处真源**（`lib/navConfig`）——侧栏与首启导览消费同一个数组，
//   不再各自持有入口清单（导览词表由此派生，见 `tourEntries()`）。
import { NAV_GROUPS } from '../lib/navConfig';
// zx_20261204_8 S2「左栏两态」：状态真源在 settingsStore 的单一 key（`ui.sidebar.collapsed`），
//   表现派生（标题补偿/宽度类/按钮文案）在 lib/sidebarLayout 的纯函数里——组件只做「读 + 渲染 + 写回」。
// zx_20261209_1 S2「导航组级折叠」：5 组各自的折叠真源同在 settingsStore（key 由组名派生），
//   本组件只经 isNavGroupCollapsed/setNavGroupCollapsed 读写，零字面 key——单真源不破。
import { useSettings, isSidebarCollapsed, setSidebarCollapsed, isNavGroupCollapsed, setNavGroupCollapsed } from '../lib/settingsStore';
import { SIDEBAR_NAV_ID, sidebarAsideClass, sidebarItemName, sidebarToggleLabel } from '../lib/sidebarLayout';
import brandLogo from '../assets/worker-ant-logo.png';
import { engine, license, nav, type EngineBuildInfo } from '../lib/ipc';
// S2（zx_20261208_4 §5）「可计数即计数，不造数」：导航徽标四数的形状取 **main 侧唯一真源**
//   （`core/nav-badges.ts`；仅类型引用，打包期整条擦除）。renderer 不持有任何计数判据。
import type { NavBadges } from '../../../src/main/core/nav-badges.js';
import { useActivity } from '../lib/activity';
import { imReminderChannel, isImRoute, imInboundNotice } from '../lib/im-reminder';
import NotificationBell from './NotificationBell';
import ActionNeeded from './ActionNeeded';
import CommandPalette from './CommandPalette';
import PresenceBar from './PresenceBar';
import AdSlot from './AdSlot';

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
  // S2（zx_20261208_4 §5）「可计数即计数，不造数」——侧栏四个徽标的数**只在这一个 state 里**：
  //   · 真值只在 main（`core/nav-badges.ts`）：`/tasks` 需你管 · `/inbox` 待审 · `/` 自进化待批 · `/im` 未读；
  //   · 起步用 `nav.badges` IPC 自取一次（启动首推可能早于本进程订阅），之后一律收 `nav.badges` 事件；
  //   · **这里不自算、不自增、不自减**（P1/P2：第二处算法＝第二把尺）。键与 `navConfig` 的四处徽标一一对应。
  const [navBadges, setNavBadges] = useState<NavBadges>({ tasks: 0, inbox: 0, selfEvolve: 0, im: 0 });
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
      // S2（zx_20261208_4 §5）：四个徽标的数**只收 main 推来的这一份**（`nav.badges`，由 `core/nav-badges.ts`
      //   算好；值没变时 main 不推，故这里不必再比对）。renderer 绝不自己加减——
      //   `/im` 未读也由此抵达（main 侧 `im-unread` 的 sink 会顺带重算一次导航徽标）。
      if (event.type === 'nav.badges') {
        // 载荷形状 `{ type: 'nav.badges', badges: NavBadges }`（main 侧 `core/nav-badges.ts` 的 sink 决定）；
        //   这里**只做一次防御性取值**，不做任何加减/推算（四项缺一即 0 ⇒ 该项不显示徽标）。
        const b = ((event as { badges?: Partial<NavBadges> }).badges) ?? {};
        setNavBadges({
          tasks: Number(b.tasks) || 0,
          inbox: Number(b.inbox) || 0,
          selfEvolve: Number(b.selfEvolve) || 0,
          im: Number(b.im) || 0,
        });
        return;
      }
      if (event.type !== 'prospective.due') return;
      setProspective({ content: String(event.content ?? '').slice(0, 140), projectId: event.projectId ? String(event.projectId) : undefined });
    });
  }, []);
  // S2：初值自取一次——启动那次推送早于渲染进程订阅（窗口还没建好），不自取则徽标要等下一跳事件才亮。
  //   ⚠ 这只是「同一个数的另一条取法」（同走 `core/nav-badges.ts`），不是第二个算法。
  useEffect(() => { void nav.badges().then((b) => {
    if (!b) return;
    setNavBadges({ tasks: Number(b.tasks) || 0, inbox: Number(b.inbox) || 0, selfEvolve: Number(b.selfEvolve) || 0, im: Number(b.im) || 0 });
  }).catch(() => { /* 通道未注册时留 0：宁缺不造数 */ }); }, []);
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
          {NAV_GROUPS.map(group => {
            /*
              zx_20261209_1 S2「导航组级折叠」：5 组各自独立收起/展开。
              · 折叠态真源在 settingsStore（key 由组名派生，本组件零字面 key——单真源不破）；
                key 缺失/非法 ⇒ 展开（「下达」组首屏展开由缺省语义天然满足，不写 key 即展开）；
              · 组收起 ⇒ 条目不渲染，但该组徽标上移组头行——「有事」的事实不随收纳消失（圆点带
                title/aria-label 真值计数，画法与整栏收起态同款）；展开组的徽标仍在各自条目上（原逻辑不动）；
              · 整栏收起态组头不渲染、无从点折叠 ⇒ 组级折叠只在整栏展开态生效（条目照常渲染，
                徽标仍是整栏收起态的圆点画法）——两态独立记账，互不清对方的账。
            */
            const groupCollapsed = isNavGroupCollapsed(settings, group.label);
            const showItems = !groupCollapsed || sidebarCollapsed;
            const handleToggleGroup = (): void => {
              // 先本地热更（界面即时生效），再落 DB；写库失败不吞选择（与整栏两态同一取舍）。
              void setNavGroupCollapsed(group.label, !groupCollapsed).catch(() => { /* 落库失败：界面已生效，下次启动回默认展开 */ });
            };
            return (
            <div key={group.label} className="mb-4">
              {/* 整栏收起态只隐藏组头一行：条目一个不删（两态入口数量恒等 24）。 */}
              {!sidebarCollapsed && (
                <button
                  type="button"
                  onClick={handleToggleGroup}
                  aria-expanded={!groupCollapsed}
                  aria-label={groupCollapsed ? `展开「${group.label}」组` : `收起「${group.label}」组`}
                  title={groupCollapsed ? `展开「${group.label}」组` : `收起「${group.label}」组`}
                  className="w-full flex items-center gap-1 pl-2 pr-3 mb-1.5 font-display text-micro font-medium tracking-[0.18em] text-sidebar-ink/40 uppercase hover:text-sidebar-ink/70 transition-colors"
                >
                  {groupCollapsed ? <ChevronRight className="w-3 h-3 shrink-0" /> : <ChevronDown className="w-3 h-3 shrink-0" />}
                  <span className="truncate flex-1 text-left">{group.label}</span>
                  {/*
                    组收起态的徽标（S2 / 承 nav-badges「可计数即计数」）：条目收进了组头，数还在——
                    该组每个 n>0 的口径一个圆点，title/aria-label 带 `${n} ${label}` 真值
                    （「有未读/有事等你」不隐藏）。数仍只从 navBadges（main 推来的那一份）里取，
                    本组件不自算；口径仍由 navConfig 的 badge 字段声明——同一处画法至此覆盖
                    三种态（整栏展开 / 整栏收起 / 组收起），IM 红点仍用唯一的 cinnabar 强调。
                  */}
                  {groupCollapsed && (
                    <span className="flex items-center gap-1 shrink-0 pr-1">
                      {group.items.map(({ badge }) => badge && (() => {
                        const n = Number(navBadges[badge.key]) || 0;
                        if (n <= 0) return null;
                        const truth = `${n} ${badge.label}`;
                        const accent = badge.key === 'im';
                        return (
                          <span
                            key={badge.key}
                            className={`w-1.5 h-1.5 rounded-full ${accent ? 'bg-cinnabar' : 'bg-sidebar-ink/50'}`}
                            title={truth}
                            aria-label={truth}
                          />
                        );
                      })())}
                    </span>
                  )}
                </button>
              )}
              {showItems && group.items.map(({ to, icon: Icon, label, badge }) => (
                <NavLink key={to} to={to} end={to === '/'} data-tour={to}
                  title={sidebarItemName(group.label, label)}
                  aria-label={sidebarItemName(group.label, label)}
                  className={({ isActive }) => `relative flex items-center gap-3 border-l-2 py-1.5 text-sm transition-colors ${sidebarCollapsed ? 'justify-center px-2' : 'px-3'} ${isActive ? 'border-cinnabar bg-sidebar-ink/5 text-sidebar-ink font-medium' : 'border-transparent text-sidebar-ink/70 hover:bg-sidebar-ink/5 hover:text-sidebar-ink'}`}>
                  <Icon className="w-4 h-4 shrink-0" />
                  {/* 收起态**只隐藏文字节点**（NavLink 本身照常渲染 ⇒ 两态可达性一致）。 */}
                  {!sidebarCollapsed && <span className="truncate">{label}</span>}
                  {/*
                    徽标（S2 / zx_20261208_4 §5「可计数即计数，不造数」）——**一处画法，四处数据**：
                      · 数只从 `navBadges`（main 推来的那一个）里取，本组件不自算（第二处算法＝第二把尺）；
                      · 哪几个入口有徽标、文案的量词与落点，全由 `navConfig` 的 `badge` 字段声明（唯一真源）；
                      · 收起态只剩一个圆点，但 `title`/`aria-label` **照旧带真值文案**——「有未读/有事等你」不隐藏；
                      · 上限 99+ 只是显示收敛，不改真值（真值仍是 main 那个数）。
                      · IM 红点原样式（`bg-cinnabar`）保留：它是本侧栏唯一的「另一端在说话」信号，其余用中性色。
                  */}
                  {badge && (() => {
                    const n = Number(navBadges[badge.key]) || 0;
                    if (n <= 0) return null;
                    const truth = `${n} ${badge.label}`;
                    const accent = badge.key === 'im';
                    return sidebarCollapsed ? (
                      <span
                        className={`absolute right-1.5 top-1.5 w-1.5 h-1.5 rounded-full ${accent ? 'bg-cinnabar' : 'bg-sidebar-ink/50'}`}
                        title={truth}
                        aria-label={truth}
                      />
                    ) : (
                      <span
                        className={`ml-auto min-w-[18px] px-1 rounded-full text-micro leading-[18px] text-center tnum ${accent ? 'bg-cinnabar text-paper' : 'bg-sidebar-ink/15 text-sidebar-ink'}`}
                        title={truth}
                        aria-label={truth}
                      >
                        {n > 99 ? '99+' : n}
                      </span>
                    );
                  })()}
                </NavLink>
              ))}
            </div>
            );
          })}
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
      {/* zx_20261218_14 S3：社区版非侵入赞助卡（仅 community 档、空闲/长后台任务时由 main 放行） */}
      <AdSlot />
    </div>
  );
}
