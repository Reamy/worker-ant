/**
 * zx_20261208_1 S1「一屏一事」——**设置页分区的唯一真源**（仿 `lib/navConfig.ts` 的范式）。
 *
 * 此前 `SettingsPage.tsx` 一张长页从「界面主题」一路排到「技术栈」，1956 行、二十多张卡
 * 同屏竞争（违反 P3「一屏一事」）；用户找「改模型」要滚很远，且同一屏要同时做十几个决策。
 *
 * 本文件只做两件事，且**只做一次**：
 *   ① `SETTINGS_SECTIONS` —— 分区表（**6 组，每组 ≤7 个区块**：米勒 7±2 的认知上限）。
 *      左栏目录（`components/settings/SettingsSidebar.tsx`）、右侧单区（`SectionShell`）、
 *      深链解析（`#settings-<id>`）全部由它派生 —— **不存在第二份分区清单**（P8 易简）。
 *   ② `SETTINGS_BLOCKS` —— 区块的中文名与检索词（目录里点得到、搜索能命中）。
 *
 * 分区顺序的依据是**用户决策频率**，不是对象类型（营销学·货架法则：进门第一排放最常拿的货）：
 *   高频（接服务 / 定模型 → 提醒 → 引擎）在前，低频（许可、示例、版本、高级开关）在后。
 *   这也是为什么「界面与账号」排在「许可与系统」之前却仍在后半段——它比档位更常改，但远不如模型。
 *
 * 加/删一个分区 = 改本数组一处；加一个区块 = 在本数组对应分区的 `items` 里加 id，
 * 并在 `SETTINGS_BLOCKS` 里给它写中文名与检索词（两处都缺一，`rr_zx_20261208_1_s1` 会红）。
 */
import type { LucideIcon } from 'lucide-react';
import { Globe, Bell, Cpu, Scissors, Monitor, Package } from 'lucide-react';

/** 一个设置分区：左栏一格、右侧一屏。 */
export interface SettingsSection {
  /** 分区 id —— 深链 `#settings-<id>` 与右区渲染的唯一键（**恰好 6 个**，≤7 见 P3）。 */
  id: string;
  /** 左栏上的名字（2–4 字，能一眼分出彼此）。 */
  label: string;
  /** 左栏图标（有意味的形式：图标须指向该区的**动作**，不做纯装饰）。 */
  icon: LucideIcon;
  /** 分区首行的「一句说明」——这一区管什么（一句抵一段；全页六句互不重复，各自唯一主张）。 */
  desc: string;
  /** 区内区块 id（顺序即右区自上而下的顺序，≤7）。 */
  items: string[];
}

/**
 * 六个分区（**按用户决策频率**排序）。
 * 每次改这里都要问一句：新用户 3 秒内能否说出「这一区管什么」？说不出来就是分区没划清。
 */
export const SETTINGS_SECTIONS: SettingsSection[] = [
  {
    id: 'service',
    label: '模型与服务',
    icon: Globe,
    desc: '接上 ANS、定好默认模型与整机产能——这是工蚁干活的那只手。',
    items: ['ans', 'model', 'concurrency', 'run-timeout', 'capability'],
  },
  {
    id: 'notify',
    label: '通知与 IM',
    icon: Bell,
    desc: '什么时候打扰你、消息发到哪个渠道——只管提醒，不管干活。',
    items: ['notify', 'sound', 'im', 'deliverable'],
  },
  {
    id: 'engine',
    label: '引擎与调度',
    icon: Cpu,
    desc: '任务怎么排、怎么拆、什么时候熔断——改动一律「下一个任务生效」。',
    items: ['sched', 'decompose', 'shell', 'policy', 'orchestrate', 'knowledge'],
  },
  {
    id: 'context',
    label: '上下文与省账',
    icon: Scissors,
    desc: '进模型的原文怎么折、原文存在哪、还能不能取回。',
    items: ['tool-fold', 'context-compress', 'run-compact', 'context-payload'],
  },
  {
    id: 'interface',
    label: '界面与账号',
    icon: Monitor,
    desc: '你看到的这身皮与本机账号：主题、信任三句、密码与导览。',
    items: ['theme', 'trust', 'local-owner', 'password', 'tour'],
  },
  {
    id: 'license',
    label: '许可与系统',
    icon: Package,
    desc: '档位与容量、示例项目、版本更新，以及平时不常碰的高级开关。',
    items: ['license', 'sample', 'sysinfo', 'update', 'stack', 'advanced'],
  },
];

/**
 * 区块的中文名 + 检索词（左栏第二级目录与搜索共用这一份）。
 * `label` 出现在左栏与分区内的锚点标题；`keywords` 是「用户会打的词」，中文分词做不到就列在这里。
 */
export const SETTINGS_BLOCKS: Record<string, { label: string; keywords: string }> = {
  ans: { label: 'ANS 服务配置', keywords: 'ans 服务 地址 api key 密钥 secret 连接测试 资源中心' },
  model: { label: '模型选型', keywords: '模型 选型 单价 成本 上限 美元 价格 max_cost_per_1k' },
  concurrency: { label: '机器并发', keywords: '机器 并发 上限 cpu 核数 整机' },
  'run-timeout': { label: '执行时限', keywords: '执行 时限 超时 run_timeout 长任务 恢复' },
  capability: { label: '模型能力把关', keywords: '能力 把关 严格 备用 降级 选型失败 硬需 vision' },
  notify: { label: '桌面通知', keywords: '桌面 通知 免打扰 安静时段 系统通知 横幅 toast' },
  sound: { label: '提示音', keywords: '提示音 声音 完成 失败 等待输入 静音' },
  im: { label: 'IM 通知', keywords: 'im 通知 创建人 暂停 补发 回执 摘要 渠道 outbox' },
  deliverable: { label: '成果展示', keywords: '成果 展示 交付单 产出物 验收 主要成果 抽屉 deliverable' },
  sched: { label: '调度顺序', keywords: '调度 顺序 关键路径 优先级 先跑谁' },
  decompose: { label: '任务拆解', keywords: '任务 拆解 计划 子任务 模板 自动拆解' },
  shell: { label: '命令执行', keywords: '命令 执行 多段 后台 进程 退出 sudo shell' },
  policy: { label: '策略引擎', keywords: '策略 引擎 熔断 失败数 预算 token 阈值 policy' },
  orchestrate: { label: '多机协同编排', keywords: '多机 协同 编排 外派 建单即派 节点 团队' },
  knowledge: { label: '项目业务知识', keywords: '项目 业务 知识 画像 领域包 自动成型' },
  'tool-fold': { label: '工具输出折叠', keywords: '工具 输出 折叠 token 省 上下文 回取 retrieve_tool_output' },
  'context-compress': { label: '上下文确定性压缩', keywords: '上下文 压缩 终端 diff 日志 折叠 shadow 开启 context_compress_wire' },
  'run-compact': { label: 'Run 内历史压缩', keywords: 'run 内 压缩 历史 滑动窗口 上下文 token 回取 compact' },
  'context-payload': { label: '原文副本留存', keywords: '原文 副本 留存 容量 上限 已用 驱逐 evicted context_payload 句柄' },
  theme: { label: '界面主题', keywords: '界面 主题 深色 暗色 浅色 夜间 跟随系统 ui.theme 显示' },
  trust: { label: '信任 · 三件可核对的事', keywords: '信任 本机 数据不出本机 回滚 回滚点 源码 不自动改源码 安全 证据' },
  'local-owner': { label: '本机所有者密码', keywords: '本机 密码 所有者 账号 首次登录' },
  password: { label: '修改密码', keywords: '修改 密码 账号 登录 当前密码 新密码' },
  tour: { label: '新手引导', keywords: '新手 引导 导览 重看 第一次 tour' },
  license: { label: '许可与激活', keywords: '许可 激活 档位 用量 定价 权益 云端 指纹 升级 容量 试用 席位' },
  sample: { label: '示例项目', keywords: '示例 项目 演示 载入 删除' },
  sysinfo: { label: '系统信息', keywords: '系统 信息 版本 平台 数据库 开源许可' },
  update: { label: '自动更新', keywords: '自动 更新 检查 下载 进度 重启' },
  stack: { label: '技术栈', keywords: '技术栈 框架 组件 electron react vite tailwind' },
  advanced: { label: '高级设置', keywords: '高级 设置 开关 布尔 白名单 域名 浏览器代发 bool_setting_keys' },
};

/** 深链前缀：`#settings-<分区 id>` 或 `#settings-<区块 id>`（区块深链会自动落到所属分区）。 */
export const SETTINGS_HASH_PREFIX = 'settings-';

/** 默认分区 = 数组第一个（高频在前，故缺省就落在「模型与服务」）。 */
export function defaultSectionId(): string {
  return SETTINGS_SECTIONS[0]!.id;
}

/** 按分区 id 取分区（深链/持久化复原用；取不到即 `undefined`，调用方回缺省）。 */
export function findSection(sectionId: string): SettingsSection | undefined {
  return SETTINGS_SECTIONS.find((s) => s.id === sectionId);
}

/** 区块 → 所属分区（区块级深链、跳转与「搜索命中在哪一区」都用它）。 */
export function sectionOfBlock(blockId: string): SettingsSection | undefined {
  return SETTINGS_SECTIONS.find((s) => s.items.includes(blockId));
}

/**
 * 解析 `location.hash`：既认分区 id，也认区块 id（返回分区 id + 需要滚动到的区块 id）。
 * 认不出就返回 null —— 调用方保持当前/缺省分区，**不猜**。
 */
export function parseSettingsHash(hash: string): { sectionId: string; blockId: string } | null {
  const raw = (hash || '').replace(/^#/, '');
  if (!raw.startsWith(SETTINGS_HASH_PREFIX)) return null;
  const key = raw.slice(SETTINGS_HASH_PREFIX.length);
  if (!key) return null;
  const asSection = findSection(key);
  if (asSection) return { sectionId: asSection.id, blockId: '' };
  const owner = sectionOfBlock(key);
  if (owner) return { sectionId: owner.id, blockId: key };
  return null;
}

/** 区块的锚点 id（右区每个区块都带它，供深链滚动与 `scrollIntoView` 定位）。 */
export function blockAnchor(blockId: string): string {
  return `${SETTINGS_HASH_PREFIX}${blockId}`;
}

/** 搜索：一个区块是否命中（中文分词做不到，就按 `keywords` 里列的「用户会打的词」比）。 */
export function blockMatches(blockId: string, query: string): boolean {
  const q = query.trim().toLowerCase();
  if (!q) return true;
  const meta = SETTINGS_BLOCKS[blockId];
  const hay = `${blockId} ${meta?.label ?? ''} ${meta?.keywords ?? ''}`.toLowerCase();
  return hay.includes(q);
}

/** 搜索：一个分区是否命中（分区名 + 说明 + 任一区块命中）。 */
export function sectionMatches(section: SettingsSection, query: string): boolean {
  const q = query.trim().toLowerCase();
  if (!q) return true;
  if (`${section.label} ${section.desc}`.toLowerCase().includes(q)) return true;
  return section.items.some((b) => blockMatches(b, q));
}

/** 搜索命中的区块（侧栏只列这些；空查询 = 全部）。 */
export function blocksHitIn(section: SettingsSection, query: string): string[] {
  const q = query.trim();
  if (!q) return section.items;
  if (`${section.label} ${section.desc}`.toLowerCase().includes(q.toLowerCase())) return section.items;
  return section.items.filter((b) => blockMatches(b, q));
}
