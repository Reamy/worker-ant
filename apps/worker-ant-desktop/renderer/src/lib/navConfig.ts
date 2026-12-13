/**
 * zx_20261013_1 批三「称引于人」——**导航配置一处真源**。
 *
 * 此前 `NAV_GROUPS` 只住在 `AppLayout.tsx` 里。首启导览要"依次高亮核心入口"，若另写一份
 * 入口清单，就多出**第二份词表**（`biz_20261011 §3` 最担心的事）。故把导航表提到此处，
 * 让**侧栏**与**导览**消费同一个数组：
 *   · 侧栏 → `NAV_GROUPS`（原样长出来）；
 *   · 导览 → `tourEntries()`（凡带 `tour` 一句说明者入册，**顺序即导航顺序**）。
 *
 * 加/删一个导览项 = 在 `NAV_GROUPS` 里加/删 `tour` 字段一处；两处自动同源，不会分家。
 *
 * zx_20261202_1 S5：8 项拆为『我的/系统』两组——米勒 7±2（方案 C3）与一屏一事（F15）。
 *   拆组前「运维管理」有 8 项，超过每组 ≤7 的认知上限（方案 §4.3.3 / G3）；
 *   拆组**只动本数组的元素归属**，`tourEntries()` 的派生逻辑一字未改（唯一真源不破）。
 *
 * zx_20261204_8 S1「导航编组落到唯一真源」：5 组重命名为『下达/旁观/验收/资源/我的』（组名与组序逐字固定）。
 *   仍是**只动本数组**：`NavItem`/`NavGroup`/`tourEntries()` 一字未改；
 *   24 项全部保留（`to`/`label` 逐字不变，只调分组归属与组内顺序），组数 5 · 每组 ≤6。
 *   消费方（`AppLayout` 侧栏 / `CommandPalette` 页面词表 / `TourOverlay`+`tourGate` 导览）全部经本文件派生，
 *   故**不存在第二份导航清单**；核对表见 `plans/improve/zx_20261204_8/S1_回填.md`（24 项一一对照）。
 */
import { LayoutDashboard, FolderKanban, MessageSquare, Settings, Cpu, Users, Package, Wand2, Server, Globe, Puzzle, Brain, Key, Box, User, Briefcase, LayoutTemplate, History, Network, Router, ScrollText, Library, Inbox, Activity } from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
// S2（zx_20261208_4 §5）：徽标键取自 main 侧唯一真源（仅类型，打包期擦除）——不在这里手抄一份键清单。
import type { NavBadgeKey } from '../../../src/main/core/nav-badges.js';

export interface NavItem {
  to: string;
  icon: LucideIcon;
  label: string;
  /**
   * 首启导览的**一句说明**——**有则入导览**（无则不参与）。导览词表由此字段派生：
   * 想要某个入口进导览，就在这里给它写一句话；不想它进，就别写 `tour`。
   */
  tour?: string;
  /**
   * S2（`zx_20261208_4 §5`）「可计数即计数，不造数」：这个入口要挂的**计数口径**。
   *
   * 写法即契约：
   *   · `key` 是 main 侧唯一计数真源 `core/nav-badges.ts` 里的键（两边一一对应，rr 可机检）；
   *   · `label` 是**真值文案的量词与落点**——徽标 `title`/`aria-label` 一律读作 `${n} ${label}`，
   *     收起态只剩一个圆点时，这句话仍然带在身上（「有未读」这一事实不隐藏）。
   *
   * 只有**口径已定**的入口才写它（方案 §5 非目标：不做「每个入口都加数字」——无口径的数字是噪声）。
   */
  badge?: { key: NavBadgeKey; label: string };
}

export interface NavGroup {
  label: string;
  items: NavItem[];
}

export const NAV_GROUPS: NavGroup[] = [
  {
    // zx_20261204_8 S1「导航编组落到唯一真源」：按**谁在干**重编 5 组——下达/旁观/验收/资源/我的。
    //   判据（方案 §5 S1）：组数 ≤5 · 每组 ≤7 · 原 24 项一个不删（`to`/`label` 逐字保留）· 组名与组序逐字固定。
    //   「下达」= 干活那条线：总览（首屏一句话入口 S3 落在这里）→ 项目 → 任务 → 渠道。
    label: '下达',
    items: [
      // S2（用户裁定 2026-12-08）：待批自进化提案挂到**既有「总览」入口**，不新增入口（守边界 #5）。
      //   数由 main 的 `core/nav-badges.ts` 算（`wa_self_evolve_proposals.status='pending'` 精确计数）。
      { to: '/', icon: LayoutDashboard, label: '总览', badge: { key: 'selfEvolve', label: '件自进化提案待批' } },
      { to: '/projects', icon: FolderKanban, label: '项目', tour: '一个项目圈住一摊事：目标、记忆、产出都归它管。' },
      // S2：「需你管」＝暂停且**不是**零人工自解那两类（等子任务 / 等后台作业会自动解开，算进去就是造数）。
      { to: '/tasks', icon: Box, label: '任务', tour: '把一句话交给工蚁，它自己拆解、执行、把成果交回来。', badge: { key: 'tasks', label: '件任务需你管' } },
      { to: '/im', icon: MessageSquare, label: 'IM渠道', tour: '接上微信／飞书／钉钉，用聊天派活、收成果。', badge: { key: 'im', label: '条未读消息' } },
    ],
  },
  {
    // 「旁观」= 不插手也能看清：多机协同、机器自检、活动流水、三本账、团队共享库。
    label: '旁观',
    items: [
      { to: '/peers', icon: Network, label: '协同面板', tour: '多台工蚁互相派活、看对端在不在场——一个人也能组起一队。' },
      // zx_20261120_1 M9：独立运维页——调度/在途/锁/DB/IM/cron/ANS/磁盘一页看清（只读）。
      { to: '/ops', icon: Activity, label: '运维' },
      { to: '/activity', icon: History, label: '活动' },
      // zx_20261017_1 批二: 审计视图（三本账合成一个时间线；Team 能力，锁定显升级提示）。
      { to: '/audit', icon: ScrollText, label: '审计视图' },
      // zx_20261017_1 批六: 团队共享库（跨节点共享模板/记忆/成果元数据；Team 能力）。
      { to: '/team-library', icon: Library, label: '团队共享库' },
    ],
  },
  {
    // 「验收」= 等你看过才算完的那类：待办点头、产出物、模板、岗位。
    label: '验收',
    items: [
      // zx_20261104_3 M3: 授权台一屏——终端 / 设备 / 跨机问题都在这里点头；角标即在等你的件数。
      // zx_20261121_3 M3：加上「知识待办」后它不再只有授权，页名与导航统一为「待办」。
      // S2：待审件数＝授权三段（终端/设备/问题）合计，与 `/inbox` 页、与 IM「授权待办」同一份 `buildApprovalInbox`。
      //   ⚠ 与知识待办**不合并**（性质不同的数不并成一个——见 `HeaderCountBadge.tsx` 的口径注释）。
      { to: '/inbox', icon: Inbox, label: '待办', tour: '有事等你点头都汇总在这里：设备接入、外部终端、跨机问题，以及经验/技能/领域包的知识待办。', badge: { key: 'inbox', label: '件授权待办（知识待办见待办页）' } },
      { to: '/deliverables', icon: Package, label: '产出物', tour: '每次干完留下的成果都汇总在这儿，可验收、可翻开。' },
      { to: '/templates', icon: LayoutTemplate, label: '任务模板' },
      // zx_20261112_1 B1「岗」: 岗位是长期在岗的知识载体；有意不写 tour，避免首屏导览膨胀。
      { to: '/positions', icon: Briefcase, label: '岗位' },
    ],
  },
  {
    // 「资源」= 接进来给工蚁用的外部东西：模型、技能、MCP、A2A、插件、设备。
    //   zx_20261004 M4/M10 的「设备」原先在「协同与设备」组，S1 重编后归本组（只调归属、不动结构）。
    label: '资源',
    items: [
      { to: '/models', icon: Cpu, label: 'AI模型', tour: '把你要用的模型接进来——工蚁干活的那只手，在这里配。' },
      { to: '/skills', icon: Wand2, label: '技能', tour: '把可复用的做法存成技能，任务里可直接调用。' },
      { to: '/mcp', icon: Server, label: 'MCP服务', tour: '挂上 MCP 服务，给工蚁添一批外部工具。' },
      { to: '/a2a', icon: Globe, label: 'A2A服务' },
      { to: '/plugins', icon: Puzzle, label: '插件市场' },
      { to: '/devices', icon: Router, label: '设备' },
    ],
  },
  {
    // 「我的」= 与你本人、这台机器直接相关的私账与全局设置（5 项 ≤7）。
    //   zx_20261202_1 S5 曾把「运维管理」8 项拆为「我的」3 +「系统」5；S1 重编后并为「我的」一组：
    //   运维页改归「旁观」（只读观测）、总览改归「下达」（干活的起点），24 项仍一个不少。
    label: '我的',
    items: [
      { to: '/preferences', icon: User, label: '用户偏好' },
      { to: '/memories', icon: Brain, label: '系统记忆', tour: '工蚁从过往任务里攒下的经验，随时可查、可改。' },
      { to: '/users', icon: Users, label: '用户管理' },
      { to: '/api-keys', icon: Key, label: 'API Keys' },
      { to: '/settings', icon: Settings, label: '系统设置' },
    ],
  },
];

/** 导览条目（**必有** `tour` 说明）。 */
export type TourEntry = NavItem & { tour: string };

/**
 * 首启导览条目 = **从导航配置派生**（凡带 `tour` 者，顺序即导航顺序）。
 * 这是词表的**唯一**来源——导览组件不得自持一份入口清单。
 */
export function tourEntries(): TourEntry[] {
  const out: TourEntry[] = [];
  for (const group of NAV_GROUPS) {
    for (const item of group.items) {
      if (typeof item.tour === 'string') out.push({ ...item, tour: item.tour });
    }
  }
  return out;
}
