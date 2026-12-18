/**
 * zx_20261217_2 S1（孙子·先胜后战 / 管子·度量衡）：**定时计划 prompt 的高危判据**——纯函数、零 IO。
 *
 * 为什么单独成模块（方案 §4.2 第 4 点）：
 *   现行 `core/tools/mutation-gate.ts` 只有**工具层**判据（`WORLD_MUTATING_TOOLS` / `isWorldMutatingTool`：
 *   「哪把工具会改变世界」），`core/policy-engine.ts` 只有预算/失败策略——**都没有 prompt 文本的高危词表**。
 *   定时计划的危险不在「建计划」这个动作（普通写操作），而在「到点自动跑的那句话」——
 *   一条「每天九点删除生产库」的计划一旦启用，就是无人值守的破坏性动作。故判据落在**内容层**。
 *
 * 三条纪律：
 *   ① **词表一处真源**：S1 工具面与 S2 IM 确认闭环都只引本模块，不各写一份正则（维特根斯坦·意义即用法：
 *      「高危」的意义只由这一处用法决定）。
 *   ② **语义对齐** `core/position-card.ts` 的 `HIGH_RISK_ACTIONS` 五类（推远端 / 上线 / 控设备 / 对外收信 /
 *      采纳 RSI 改进）与授权台口径；另收两类定时场景常见的破坏性动作（删除/清空、付款/转账）——
 *      方案 §4.3 第 4 条的正标本「删除 / 推送上线 / 付款」须全部命中。
 *   ③ **宁可误报、不可漏报**：命中只导致「建草稿 + 需授权」（`enabled=0` + `requires_approval:true`），
 *      不阻断建计划；漏报才会让破坏性动作无人值守地跑起来。负标本「汇总日报」不得命中。
 *
 * 零 import、零 IO、零时钟：main / rr 双侧可直引。
 */

/** 高危类别：`position-card.ts` 的五类 + 定时场景两类补充。 */
export type ScheduleRiskCategory =
  | 'git_push'
  | 'deploy'
  | 'device_control'
  | 'external_inbound'
  | 'rsi_adopt'
  | 'destructive'
  | 'payment';

/** 一条命中：类别 / 人话标签 / 命中的原文片段（供回执与审计如实说明「为什么判高危」）。 */
export interface ScheduleRiskHit {
  category: ScheduleRiskCategory;
  label: string;
  term: string;
}

/** 判定结果：`highRisk` = 是否至少命中一条；`hits` 按词表顺序列出全部命中（不截断、不合并）。 */
export interface ScheduleRiskVerdict {
  highRisk: boolean;
  hits: ScheduleRiskHit[];
}

/**
 * 高危词表（**一处真源**）。每条：类别 / 人话标签 / 正则。
 * 正则一律带 `i`（英文关键字大小写不敏感；中文不受影响）。
 */
export const SCHEDULE_HIGH_RISK_TERMS: ReadonlyArray<{
  category: ScheduleRiskCategory;
  label: string;
  pattern: RegExp;
}> = [
  {
    category: 'git_push',
    label: '推送远端',
    pattern: /git\s+push|推送\s*(到|至|去)?\s*(远端|远程|仓库|origin|main|master)|push\s+to\s+(origin|remote)/i,
  },
  {
    category: 'deploy',
    label: '上线 / 部署',
    pattern: /上线|部署|发布到\s*(生产|线上|prod)|\bdeploy\b|release\s+to\s+prod/i,
  },
  {
    category: 'device_control',
    label: '控制设备',
    // 须同时出现「动作词」与「设备名词」：`打开日报` 不命中，`打开客厅台灯` 命中。
    pattern: /(打开|关闭|调高|调低|控制)\s*[^，。,.!！?？;；]{0,8}?(灯|空调|门锁|窗帘|插座|风扇|开关|设备|台灯)/i,
  },
  {
    category: 'external_inbound',
    label: '对外开放入口 / 对外收信',
    pattern: /开放\s*(端口|入口|服务)|对外\s*(收信|接收|监听)|监听\s*\d+\s*端口|\bexpose\s+port\b/i,
  },
  {
    category: 'rsi_adopt',
    label: '采纳自我改进',
    pattern: /采纳\s*(自我\s*)?改进|自动采纳|\brsi_adopt\b/i,
  },
  {
    category: 'destructive',
    label: '删除 / 清空 / 破坏性操作',
    pattern: /删除|清空|rm\s+-rf|drop\s+(table|database)|\btruncate\b|格式化|销毁|抹掉/i,
  },
  {
    category: 'payment',
    label: '付款 / 转账',
    pattern: /付款|支付|转账|扣款|打款|\bpurchase\b|\bpayment\b|\bpay\b/i,
  },
];

/** 命中高危时回给模型的一句指引（一处定义，工具面与 IM 侧共用）。 */
export const SCHEDULE_HIGH_RISK_GUIDANCE =
  '该计划含高危动作，已按草稿保存（未启用）。请在桌面端「定时任务」页或授权台二次确认后再启用；不要重复创建。';

/**
 * 判定一段 prompt 是否含高危动作。纯函数：同一输入永远同一输出（rr 可直跑正负标本）。
 * 空串 / 非串 ⇒ 不命中（空 prompt 由 `validateScheduleDraft` 另行拒绝，这里不重复校验）。
 */
export function assessScheduleRisk(text: string): ScheduleRiskVerdict {
  const s = String(text ?? '');
  const hits: ScheduleRiskHit[] = [];
  if (!s) return { highRisk: false, hits };
  for (const term of SCHEDULE_HIGH_RISK_TERMS) {
    const m = term.pattern.exec(s);
    if (m) hits.push({ category: term.category, label: term.label, term: m[0] });
  }
  return { highRisk: hits.length > 0, hits };
}
