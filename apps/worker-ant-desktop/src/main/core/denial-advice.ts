/**
 * zx_20261222_2 S1「执行期拒绝同因熔断与出路提示」（大野耐一·浪费发生时被看见 / 维特根斯坦·意义即用法 /
 *   孙子·先为不可胜 / 泰勒·标准化作业）。
 *
 * 病根（方案 §S1 G1）：执行期只有「探索配额」一种熔断（`exec-step.ts` 里 `ExploreQuotaLedger.noteDenial()===5`
 *   才注入一条系统提示）；`illegal_char` / `redirect` / `not_in_whitelist` / `git_commit_needs_pathspec` /
 *   `secret_in_commit` / `destructive` 被拒时，模型只拿到工具返回的那条拒绝文案，没有「本 run 已多次同因
 *   撞墙、请改走 X」的一次性出路提示。
 *
 * 本模块是**零 IO、零时钟**的纯模块（不接 electron / better-sqlite3 / node:*）：只做两件事——
 *   ① 一张「拒绝类别 → 阈值 + 出路文案」的标准表 `DENIAL_ADVICE`（用词与 `tools/*.ts` 既有拒绝文案同词）；
 *   ② 纯判定 `denialAdviceVerdict`（给计数与已触发态，回答「此时要不要注入、注入哪一条」）。
 * 计数/落账/注入仍由 `exec-step.ts` 调度（那里才有 db 与每 run 状态）。
 *
 * 边界（方案 §S1 设计 5）：不改白名单、不改 `tools/*.ts` 拒绝判据、不改评分/步数上限/续额策略；
 *   `exploration_limit` **不入表**（已有自己的熔断，避免双喊）；一步只注入一条；
 *   `engine.denial_advice` 可关（缺省开）。
 *
 * 类别真源：只 `import { denialKindOf } from './tool-denials.js'`（**本文件不出现第二套类别正则**）——
 *   哪条拒绝归哪类，`denialKindOf` 是唯一判据；本文件只按类别查表出话。
 */
import { denialKindOf } from './tool-denials.js';

/** 开关键（缺省开；读口 `readBoolSetting`，与 `engine.step_pace_advice` 同范式，设置页高级区可点）。 */
export const DENIAL_ADVICE_SETTING_KEY = 'engine.denial_advice';

/**
 * 「拒绝类别 → 阈值 + 出路文案」标准表。阈值语义：本 run 内该类别累计被拒 **≥ 阈值** 且尚未触发过，
 * 才注入一次出路提示（每类每 run 只一次）。
 *
 * `text` 里的 `{n}` 会被替换成该类别本 run 累计被拒次数；文案用词与 `core/tools/*.ts` 既有拒绝文案**同词**：
 *   · `illegal_char` — 与 `core/tool-guards.ts` 的 `rejectedCharAlternative` 实测同尺（管道只在 `bash`
 *     单条只读管道；`execute_command` **不支持 `|`**；多步拆多次或开 `engine.shell_multi_segment`；
 *     `$`/反引号改用 `read_file`/`search_content`）——zx_20261222_3 B1 修正（M-08 残余：旧文案把管道错指
 *     `execute_command`，实测它同样拒 `|`）；
 *   · `redirect` — 与 `core/tool-guards.ts:602`「重定向被禁止，写文件请用 write_file…」同词；
 *   · `not_in_whitelist` — 与 `core/tool-guards.ts:592/621`「不在只读白名单 / bash 不支持 cd」同词；
 *   · `git_commit_needs_pathspec` — 与 `core/git-write-policy.ts:136`「子任务提交必须路径限定…」同词；
 *   · `secret_in_commit` — 与 `core/tools/shell.ts`「提交/推送被密钥闸拦截」同词；
 *   · `destructive` — 与 `core/tools/shell.ts`「破坏性命令被拦截…」同词。
 *
 * ⚠ `exploration_limit` 刻意**不入表**：它已有自己的熔断（`exec-step.ts` 探索配额闸），入表会造成双喊。
 */
export const DENIAL_ADVICE: Record<string, { threshold: number; text: string }> = {
  illegal_char: {
    threshold: 3,
    text: '本 run 已 {n} 次因换行/管道/分隔符等非法字符被拒：管道只在 `bash` 里跑单条只读管道（如 `grep x f | head`），`execute_command` 不支持 `|`（输出已自动截断，通常无需 `| tail`）；多步请拆成多次单独调用（开启 `engine.shell_multi_segment` 后可用 `;`/`&&` 分段）；`$`/反引号改用 `read_file`/`search_content`，写文件用 `write_file`。',
  },
  redirect: {
    threshold: 3,
    text: '本 run 已 {n} 次因重定向被拒：写文件请用 write_file；确需把输出写入文件请在 `execute_command` 里执行（它允许 `>`/`>>`）；只想过滤输出可用 `bash` 管道。',
  },
  not_in_whitelist: {
    threshold: 3,
    text: '本 run 已 {n} 次因命令不在只读白名单被拒：看文件用 read_file、列目录用 list_files（都不占探索配额）；确需在子目录跑 shell 请改用 `execute_command`；安装依赖/启动服务请 ask_user→run_privileged。',
  },
  git_commit_needs_pathspec: {
    threshold: 2,
    text: '本 run 已 {n} 次因 git 提交缺路径限定被拒：子任务提交必须路径限定（勿用 -a/--all）；分两步执行 `git add -- <文件>` 再 `git commit -m <说明> -- <文件>`。',
  },
  secret_in_commit: {
    threshold: 2,
    text: '本 run 已 {n} 次因提交撞密钥闸被拒：请从命令与待提交内容里移除密钥后再提交，勿重复提交同一含密钥内容。',
  },
  destructive: {
    threshold: 1,
    text: '本 run 已 {n} 次因破坏性命令被拒：沙箱不放行 rm/mkfs/dd 等破坏性命令；临时文件请创建在 /tmp，清理留给收尾说明。',
  },
};

/** 一次出路提示判定结果（`nextState` 是「该类别已触发」的新态，供调用方落账/持久化）。 */
export interface DenialAdviceVerdict {
  /** 被触发的类别（∈ `DENIAL_ADVICE` 键）。 */
  kind: string;
  /** 注入给模型的出路提示（`{n}` 已替换为累计次数）。 */
  text: string;
  /** 触发后的「已触发」态（含本次命中的类别）。 */
  nextState: Record<string, boolean>;
}

/**
 * 纯判定：给定本 run 各类别的累计拒绝计数与「已触发」态，回答**这一步**要不要注入、注入哪一条。
 *
 * 规则：
 *   · 只从 `DENIAL_ADVICE` 表里挑；`counts[kind] >= threshold` 且 `fired[kind]` 为假才算候选；
 *   · 多类同时达阈值 ⇒ 按**次数降序**、同次数按**类别码点序**取一条（一步只注入一条）；
 *   · `enabled === false`（开关关）⇒ 直接返回 `null`（零注入）。
 *
 * `fired` 缺省按空；返回的 `nextState` 是「把命中类别置真」后的新态，调用方据此落 `context_json.denial_advice`。
 */
export function denialAdviceVerdict(input: {
  counts: Record<string, number>;
  fired?: Record<string, boolean> | null;
  enabled?: boolean;
}): DenialAdviceVerdict | null {
  if (input.enabled === false) return null;
  const fired: Record<string, boolean> = { ...(input.fired ?? {}) };
  const counts: Record<string, number> = input.counts ?? {};
  const candidates: Array<{ kind: string; count: number }> = [];
  for (const kind of Object.keys(DENIAL_ADVICE)) {
    const cfg = DENIAL_ADVICE[kind]!;
    const count = Math.max(0, Math.floor(Number(counts[kind]) || 0));
    if (count >= cfg.threshold && !fired[kind]) candidates.push({ kind, count });
  }
  if (candidates.length === 0) return null;
  candidates.sort((a, b) => b.count - a.count || (a.kind < b.kind ? -1 : a.kind > b.kind ? 1 : 0));
  const pick = candidates[0]!;
  const cfg = DENIAL_ADVICE[pick.kind]!;
  fired[pick.kind] = true;
  return { kind: pick.kind, text: cfg.text.replace(/\{n\}/g, String(pick.count)), nextState: fired };
}

/**
 * 每 run 新建的执行期拒绝账本（与 `ExploreQuotaLedger` 同构：实例每 run `new` 一个，从 0 起；
 * 拒绝计数**不续**，跨 resume 的新 run 从 0 重新数——每 run 只提示一次是刻意的）。
 *
 * 归类只用 `denialKindOf`（本文件不另写类别正则）；`countsObject()` / `firedObject()` 产出
 * `denialAdviceVerdict` 所需的两个入参与落 `context_json.denial_advice` 快照。
 */
export class DenialAdviceLedger {
  private readonly counts = new Map<string, number>();
  private readonly fired = new Set<string>();

  /** 记一次拒绝（`reason` 与运行证据 `deny_reason` 同源），按类别累计并返回 `{ kind, count }`。 */
  noteDenial(reason: string): { kind: string; count: number } {
    const kind = denialKindOf(reason);
    const n = (this.counts.get(kind) || 0) + 1;
    this.counts.set(kind, n);
    return { kind, count: n };
  }

  /** 某类别累计被拒次数（未记过 ⇒ 0）。 */
  countOf(kind: string): number {
    return this.counts.get(kind) || 0;
  }

  /** 各类别累计计数（供 `denialAdviceVerdict.counts`）。 */
  countsObject(): Record<string, number> {
    const o: Record<string, number> = {};
    for (const [k, v] of this.counts) o[k] = v;
    return o;
  }

  /** 已触发类别（供 `denialAdviceVerdict.fired`）。 */
  firedObject(): Record<string, boolean> {
    const o: Record<string, boolean> = {};
    for (const k of this.fired) o[k] = true;
    return o;
  }

  /** 标记某类别已触发（注入过一次后置位，避免同一类重复注入）。 */
  markFired(kind: string): void {
    this.fired.add(kind);
  }

  /** 某类别是否已触发过。 */
  hasFired(kind: string): boolean {
    return this.fired.has(kind);
  }
}