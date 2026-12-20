import { Routes, Route, Navigate, Outlet, useNavigate, useLocation } from 'react-router-dom';
import { useState, useEffect, useRef, Suspense } from 'react';
import AppLayout from './components/AppLayout';
import LoginPage from './pages/LoginPage';
// zx_20260909 X1(就地成果抽屉): 全局轻状态 Provider——任意入口 open(id) 就地展开主要成果详情(版本流/验收/溯源/预览)
import { DeliverableDrawerProvider } from './lib/deliverableDrawer';
import { requestImOutbox } from './lib/uiIntent';
// zx_20261005 M14: 首启判据**按状态**（无项目 ∧ 未真配 ANS），读 main `setup:state`——不再看 localStorage 标志。
// zx_20261011_5: 补一条**会话级**软跳过出口（`isOnboardingSkipped`）——判据不变，只是给"先逛逛"的用户放行一次。
import { needsSetup } from './lib/firstRun';
import { isOnboardingSkipped } from './lib/onboardingSkip';
// zx_20261218_7：启动加载页使用 WA 动画（源：business-plan/materials/images/loading.mp4）。
import loadingLoop from './assets/loading.mp4';
import { introSafetyMs, shouldHoldStartup } from './lib/startup-gate';
import { lazyWithChunkRecovery } from './lib/lazyWithChunkRecovery';

// 代码分割：页面组件懒加载，减少首屏 JS 体积
const DashboardPage = lazyWithChunkRecovery(() => import('./pages/DashboardPage'));
const OpsPage = lazyWithChunkRecovery(() => import('./pages/OpsPage'));
const ActivityPage = lazyWithChunkRecovery(() => import('./pages/ActivityPage'));
const ProjectsPage = lazyWithChunkRecovery(() => import('./pages/ProjectsPage'));
const TaskDetailPage = lazyWithChunkRecovery(() => import('./pages/TaskDetailPage'));
const TasksPage = lazyWithChunkRecovery(() => import('./pages/TasksPage'));
const ProjectDetailPage = lazyWithChunkRecovery(() => import('./pages/ProjectDetailPage'));
const IMPage = lazyWithChunkRecovery(() => import('./pages/IMPage'));
const ModelsPage = lazyWithChunkRecovery(() => import('./pages/ModelsPage'));
const UsersPage = lazyWithChunkRecovery(() => import('./pages/UsersPage'));
const DeliverablesPage = lazyWithChunkRecovery(() => import('./pages/DeliverablesPage'));
const SkillsPage = lazyWithChunkRecovery(() => import('./pages/SkillsPage'));
// zx_20261112_1 B1「岗」: 岗位管理页（四段编辑 / 项目启用 / 经验确认）。
const PositionsPage = lazyWithChunkRecovery(() => import('./pages/PositionsPage'));
const TemplatesPage = lazyWithChunkRecovery(() => import('./pages/TemplatesPage'));
const McpPage = lazyWithChunkRecovery(() => import('./pages/McpPage'));
const A2aPage = lazyWithChunkRecovery(() => import('./pages/A2aPage'));
const PluginsPage = lazyWithChunkRecovery(() => import('./pages/PluginsPage'));
const MemoriesPage = lazyWithChunkRecovery(() => import('./pages/MemoriesPage'));
// zx_20261004 M4: 协同面板（群蚁共在一屏 + 本机档位配置）
const PeersPage = lazyWithChunkRecovery(() => import('./pages/PeersPage'));
// zx_20261004 M10: 设备面板（局域网设备发现/台账/授权控制）
const DevicesPage = lazyWithChunkRecovery(() => import('./pages/DevicesPage'));
// zx_20261017_1 批二: 审计视图（三本账合成时间线；Team 闸）
const AuditPage = lazyWithChunkRecovery(() => import('./pages/AuditPage'));
// zx_20261017_1 批六: 团队共享库（模板/记忆/成果元数据；Team 闸）
const TeamLibraryPage = lazyWithChunkRecovery(() => import('./pages/TeamLibraryPage'));
// zx_20261104_3 M3: 授权台一屏（终端 / 设备 / 跨机问题；只读口不挂闸，动作各自按档拒）。
const InboxPage = lazyWithChunkRecovery(() => import('./pages/InboxPage'));
// zx_20261208_4 S4：自进化台账 / 效能页。**不登记进 `navConfig.ts`**（方案边界⑤：不新增导航入口）——
//   它由运维页「自省周报」卡片进入（深链 `/self-evolve`），是同一域内的下钻页，不是新的一级入口。
const SelfEvolvePage = lazyWithChunkRecovery(() => import('./pages/SelfEvolvePage'));
// zx_20261215_2 S2：定时任务管理页（`/schedules`）。同样**不登记进 `navConfig.ts`**（导航真源仍 24 项）——
//   由运维页「cron 心跳」卡片的入口进入（深链），是同一域内的下钻页，不是新的一级入口。
const SchedulesPage = lazyWithChunkRecovery(() => import('./pages/SchedulesPage'));
const ApiKeysPage = lazyWithChunkRecovery(() => import('./pages/ApiKeysPage'));
const PreferencesPage = lazyWithChunkRecovery(() => import('./pages/PreferencesPage'));
// zx_20261005 M14: 两个向导各归其位——`SetupPage`（真·安装向导，`/onboarding`，阻塞）
//   与 `PreferencesWizardPage`（偏好采集问卷，`/preferences-wizard`，可跳过）。旧 `OnboardingPage` 已更名。
const SetupPage = lazyWithChunkRecovery(() => import('./pages/SetupPage'));
const PreferencesWizardPage = lazyWithChunkRecovery(() => import('./pages/PreferencesWizardPage'));
const SettingsPage = lazyWithChunkRecovery(() => import('./pages/SettingsPage'));

/** zx_20261218_7/8：全屏启动加载页——首轮动画必须完整播完一次；加载未完成时继续循环等待。 */
function StartupLoading({ ready, onIntroDone }: { ready: boolean; onIntroDone: () => void }) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const safetyRef = useRef<number | undefined>(undefined);
  const doneRef = useRef(false);
  const [introDone, setIntroDone] = useState(false);
  const finishIntro = () => {
    if (doneRef.current) return;
    doneRef.current = true;
    setIntroDone(true);
    onIntroDone();
  };
  const armSafety = (ms: number) => {
    if (safetyRef.current !== undefined) window.clearTimeout(safetyRef.current);
    safetyRef.current = window.setTimeout(finishIntro, ms);
  };
  useEffect(() => {
    // 兜底：视频/元数据一直不响应也不永久卡在启动页。
    const hard = window.setTimeout(finishIntro, 8000);
    return () => {
      window.clearTimeout(hard);
      if (safetyRef.current !== undefined) window.clearTimeout(safetyRef.current);
    };
  }, []);
  const handleEnded = () => {
    if (safetyRef.current !== undefined) {
      window.clearTimeout(safetyRef.current);
      safetyRef.current = undefined;
    }
    finishIntro();
    if (!ready) {
      // 首轮已完整播完但应用尚未加载完 ⇒ 从头继续循环等待。
      const v = videoRef.current;
      if (v) {
        try { v.currentTime = 0; void v.play().catch(() => {}); } catch { /* ignore */ }
      }
    }
  };
  return (
    <div className="min-h-screen flex items-center justify-center bg-paper px-6">
      <div className="text-center flex flex-col items-center">
        <video
          ref={videoRef}
          src={loadingLoop}
          className="h-40 w-40 sm:h-48 sm:w-48 rounded-2xl object-cover shadow-sm ring-1 ring-line"
          autoPlay
          muted
          playsInline
          preload="auto"
          loop={introDone}
          onLoadedMetadata={(e) => armSafety(introSafetyMs(e.currentTarget.duration))}
          onEnded={handleEnded}
          onError={() => finishIntro()}
          aria-hidden="true"
        />
        <p className="mt-4 text-ink-mute text-sm">工蚁启动中…</p>
      </div>
    </div>
  );
}

function PageLoader() {
  return (
    <div className="flex items-center justify-center h-64">
      <div className="animate-spin h-8 w-8 border-2 border-accent border-t-transparent rounded-full" />
    </div>
  );
}

function ProtectedRoute() {
  const [authed, setAuthed] = useState<boolean | null>(null);
  // zx_20261005 M14: 首启拦人改由**状态**定（`setup:state`）；`null` = 还没答上来，此时先别拦也别放行。
  const [setup, setSetup] = useState<boolean | null>(null);
  // zx_20261218_8：首轮启动动画是否已完整播放一次（就绪 + 播完才放行；未就绪则循环等待）。
  const [introDone, setIntroDone] = useState(false);
  // zx_20261011_5: 会话级软跳过——挂载时取一次（跳过后必 `navigate` 到受保护路由 ⇒ 本组件重挂载，届时读到新值）。
  const [dismissed] = useState<boolean>(() => isOnboardingSkipped());

  useEffect(() => {
    checkAuth();
    needsSetup().then(setSetup).catch(() => setSetup(false));
  }, []);

  async function checkAuth() {
    try {
      if (window.electronAPI?.isElectron) {
        const token = await window.electronAPI.getToken();
        if (token) {
          // 判断 access token 是否过期（JWT payload 是 base64url，需先还原再 atob）
          const expired = (() => {
            try {
              const parts = token.split('.');
              if (parts.length !== 3) return true;
              const b64 = parts[1]!.replace(/-/g, '+').replace(/_/g, '/');
              const padded = b64 + '='.repeat((4 - (b64.length % 4)) % 4);
              const payload = JSON.parse(atob(padded));
              return payload.exp * 1000 <= Date.now();
            } catch {
              return true; // 解码失败视为无效
            }
          })();
          if (!expired) {
            setAuthed(true);
            return;
          }
          // access token 过期/无效：用 refresh token 静默刷新（refresh 7 天有效）
          const refreshToken = await window.electronAPI.getRefreshToken();
          if (refreshToken) {
            try {
              const res = (await window.electronAPI.invoke('auth:refresh', { refreshToken })) as {
                data?: { accessToken: string; refreshToken: string };
                error?: { code: string };
              };
              if (res?.data?.accessToken) {
                await window.electronAPI.setToken(res.data.accessToken);
                if (res.data.refreshToken) await window.electronAPI.setRefreshToken(res.data.refreshToken);
                setAuthed(true);
                return;
              }
            } catch { /* 刷新失败，落到登录页 */ }
          }
        }
        // zx_20261023_4: 首启本机所有者自动登录。判据在 main（库里仍只有未改密的种子管理员），
        //   不成立时 main 回 `data: null`——此处如实落到登录页，绝不自行放行。
        try {
          const res = (await window.electronAPI.invoke('auth:ensureLocalOwner')) as {
            data?: { accessToken: string; refreshToken: string } | null;
            error?: { code: string };
          };
          if (res?.data?.accessToken) {
            await window.electronAPI.setToken(res.data.accessToken);
            if (res.data.refreshToken) await window.electronAPI.setRefreshToken(res.data.refreshToken);
            setAuthed(true);
            return;
          }
        } catch { /* 主进程不可用/判据不成立 ⇒ 登录页 */ }
      } else {
        const token = localStorage.getItem('token');
        if (token) { setAuthed(true); return; }
      }
      setAuthed(false);
    } catch {
      setAuthed(false);
    }
  }

  const loadingReady = authed !== null && setup !== null;
  if (shouldHoldStartup(loadingReady, introDone)) {
    return <StartupLoading ready={loadingReady} onIntroDone={() => setIntroDone(true)} />;
  }

  if (!authed) return <Navigate to="/login" replace />;
  // zx_20261005 M14: 首启引导**按状态**（既无项目、又未真配 ANS ⇒ 弹安装向导），
  //   不再是那个"点过没点过按钮"的 localStorage 布尔标志（它拦不准真新用户）。
  // zx_20261011_5: 会话级软跳过（`dismissed`）——判据**不变**，只是给"先进去看看"的用户放行一次（刷新即复位）。
  if (setup && !dismissed && window.location.hash !== '#/onboarding') return <Navigate to="/onboarding" replace />;
  return <AppLayout><Outlet /></AppLayout>;
}

export default function App() {
  const navigate = useNavigate();
  const location = useLocation();

  // A2: 原生通知点击 → 跳转对应任务详情
  // zx_20260912 M2-3: 同一通道兼作托盘「IM 未读 N 条 →」跳转（type='im.navigate'）——不新建托盘框架。
  // zx_20260912 M3: 同通道再兼「出站未送达 N 条 →」（type='im.outbox'）——先落意图再跳，IM 页挂载时展开明细。
  useEffect(() => {
    if (!window.electronAPI?.isElectron || typeof window.electronAPI.onTaskFocus !== 'function') return;
    return window.electronAPI.onTaskFocus(({ type, taskId }) => {
      if (type === 'im.navigate') { navigate('/im'); return; }
      if (type === 'im.outbox') { requestImOutbox(); navigate('/im'); return; }
      if (taskId) navigate(`/tasks/${taskId}`);
    });
  }, [navigate]);

  // A2: 上报当前路由任务焦点（主进程用于原生通知「正在看该任务则不弹」）
  useEffect(() => {
    if (!window.electronAPI?.isElectron) return;
    const m = location.pathname.match(/^\/tasks\/([^/]+)/);
    window.electronAPI.invoke('ui:taskFocus', { taskId: m ? m[1] : null }).catch(() => {});
  }, [location.pathname]);

  // 桌面端：监听 OAuth 回调完成登录
  useEffect(() => {
    if (!window.electronAPI?.isElectron) return;
    window.electronAPI.onOAuthCallback(async ({ token, refreshToken }) => {
      await window.electronAPI!.setToken(token);
      if (refreshToken) await window.electronAPI!.setRefreshToken(refreshToken);
      window.location.hash = '#/';
      window.location.reload();
    });
  }, []);

  return (
    <DeliverableDrawerProvider>
      <Suspense fallback={<PageLoader />}>
        <Routes>
          <Route path="/login" element={<LoginPage />} />
          {/* zx_20261005 M14: `/onboarding` = **真·安装向导**（阻塞）；偏好问卷迁至 `/preferences-wizard`（可跳过）。 */}
          <Route path="/onboarding" element={<SetupPage />} />
          <Route path="/preferences-wizard" element={<PreferencesWizardPage />} />
          {/* zx_20261202_5 S4/B4：单层守卫 + Outlet——路由切换不再逐页重挂守卫/闪全屏启动态。 */}
          <Route element={<ProtectedRoute />}>
          <Route path="/" element={<DashboardPage />} />
          <Route path="/ops" element={<OpsPage />} />
          {/* zx_20261208_4 S4：自进化台账（效能列 + 退役）。下钻页，不进导航表。 */}
          <Route path="/self-evolve" element={<SelfEvolvePage />} />
          {/* zx_20261215_2 S2：定时任务管理页（下钻页，不进导航表；入口在运维页 cron 心跳卡片）。 */}
          <Route path="/schedules" element={<SchedulesPage />} />
          <Route path="/activity" element={<ActivityPage />} />
          <Route path="/projects" element={<ProjectsPage />} />
          <Route path="/tasks" element={<TasksPage />} />
          <Route path="/positions" element={<PositionsPage />} />
          <Route path="/tasks/:id" element={<TaskDetailPage />} />
          <Route path="/projects/:id" element={<ProjectDetailPage />} />
          <Route path="/im" element={<IMPage />} />
          <Route path="/models" element={<ModelsPage />} />
          <Route path="/users" element={<UsersPage />} />
          <Route path="/deliverables" element={<DeliverablesPage />} />
          <Route path="/skills" element={<SkillsPage />} />
          <Route path="/templates" element={<TemplatesPage />} />
          <Route path="/mcp" element={<McpPage />} />
          <Route path="/a2a" element={<A2aPage />} />
          <Route path="/plugins" element={<PluginsPage />} />
          <Route path="/memories" element={<MemoriesPage />} />
          <Route path="/peers" element={<PeersPage />} />
          <Route path="/devices" element={<DevicesPage />} />
          <Route path="/audit" element={<AuditPage />} />
          <Route path="/team-library" element={<TeamLibraryPage />} />
          <Route path="/inbox" element={<InboxPage />} />
          <Route path="/api-keys" element={<ApiKeysPage />} />
          <Route path="/preferences" element={<PreferencesPage />} />
          <Route path="/settings" element={<SettingsPage />} />
          </Route>
        </Routes>
      </Suspense>
    </DeliverableDrawerProvider>
  );
}
