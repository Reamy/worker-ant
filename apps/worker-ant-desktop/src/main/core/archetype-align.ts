/**
 * zx_20261208_1 D5「形·产」：**形态与产物对齐**（从 `agent-executor.ts` 抽出，守 R-75a < 4000 行）。
 *
 * 病根（真标本 `ffd5f432`）：题面「新一轮优化规划方案」，关键词已判 `document`，但长描述里出现
 *   「执行/运行/编译」这类**散文词** ⇒ `capabilityNeedsOf().shell` 为真 ⇒ 日志反复报
 *   「能力需求与形态不一致」，执行体也易被题面里的运行/编译字样带偏，偏离判定再把「一直没产出文档」
 *   读成偏离 ⇒ 两次软重启后暂停。
 *
 * 本模块只回答三件事（判据一处真源，执行体只留编排）：
 *   ① `code` ∧ 文档产出意图 ∧ **无显式命令** ⇒ `document`（用户手动/节点/capability 的意志不推翻）；
 *   ② 「能力需求与形态不一致」是否值得报（文档产出任务里的散文「运行/编译」不是 shell 需求）；
 *   ③ 文档产出任务开跑前那句 `[形态说明]` 的文案。
 */
import {
  ARCHETYPE_TOOL_CATEGORIES,
  capabilityNeedsOf,
  hasExplicitShellSignal,
  isPlanProfileTask,
  isPlanningDocTitle,
  type ArchetypeDecision,
  type TaskArchetype,
} from './task-archetype.js';

/**
 * `code` ∧ 文档产出意图（规划文档标题 / 规划子档）∧ 无显式命令（可执行名、`./script`、shell fenced code）
 * ⇒ 按 `document` 派生工具面。用户手动/节点指定是**意志**；`capability`（题面确有显式命令而升级）不推翻。
 */
export function alignArchetypeToDocumentDeliverable(
  title: string | null | undefined,
  description: string | null | undefined,
  decision: ArchetypeDecision,
): { decision: ArchetypeDecision; docOutput: boolean; explicitShell: boolean } {
  const text = `${title ?? ''} ${description ?? ''}`;
  const explicitShell = hasExplicitShellSignal(text);
  const docOutput = isPlanningDocTitle(title) || isPlanProfileTask(text);
  const pinned = decision.source === 'manual' || decision.source === 'node' || decision.source === 'capability';
  if (decision.archetype === 'code' && docOutput && !explicitShell && !pinned) {
    return {
      decision: {
        archetype: 'document',
        source: decision.source,
        reason: `产出为文档（${decision.reason}）——按 document 派生工具面，不要求 shell`,
      },
      docOutput,
      explicitShell,
    };
  }
  return { decision, docOutput, explicitShell };
}

/** 文档产出任务的形态说明（题面的「运行/编译/执行」属背景描述，不是必须执行的命令）。 */
export const DOC_SHAPE_NOTICE = '[形态说明] 本任务的产出是文档/方案（执行形态 document，工具面不含完整 shell）。'
  + '题面中若出现「运行/编译/执行」字样，属背景或设计内容描述，不是必须执行的命令；'
  + '请直接读写文档、用只读 bash（git status/grep 等）核验，'
  + '不要因缺少 execute_command 而反复尝试运行/编译，也不要因此偏离到纯代码审查。';

export interface ArchetypeStageInput {
  title: string | null | undefined;
  description: string | null | undefined;
  /** `resolvePlanningDocCorrection` 之后的 decision（可能已纠成 document）。 */
  decision: ArchetypeDecision;
  calibrated: TaskArchetype;
  rawArchetype: TaskArchetype;
  /** 用户手动 / 节点指定 ⇒ 校准与对齐都不推翻意志。 */
  pinned: boolean;
  capabilityPinned: boolean;
}

export interface ArchetypeStage {
  archetype: TaskArchetype;
  decision: ArchetypeDecision;
  planProfile: boolean;
  docOutput: boolean;
  explicitShell: boolean;
  /** 真需要 shell（显式命令或非文档任务）而该形态无完整 shell ⇒ 值得留痕。 */
  reportShellMismatch: boolean;
  /** 文档产出且只有散文运行/编译 ⇒ 开跑前注入的说明文案；否则 null。 */
  docShapeNotice: string | null;
}

/**
 * 形态定案的**唯一后处理**：校准（只改溯源，不撤销文档纠偏）→ 产物对齐 → 判据派生。
 * 逐字保持调用点原有语义：校准分支不改变 `archetype`（它始终等于校准输入经纠偏后的值）。
 */
export function resolveArchetypeStage(i: ArchetypeStageInput): ArchetypeStage {
  const decision = (!i.pinned && !i.capabilityPinned && i.calibrated !== i.rawArchetype)
    ? { archetype: i.calibrated, source: 'calibrated' as const, reason: '按历史成功率校准' }
    : i.decision;
  const aligned = alignArchetypeToDocumentDeliverable(i.title, i.description, decision);
  const archetype = aligned.decision.archetype;
  const text = `${i.title ?? ''} ${i.description ?? ''}`;
  const planProfile = isPlanProfileTask(text, archetype);
  const hasFullShell = ARCHETYPE_TOOL_CATEGORIES[archetype].includes('shell');
  const reportShellMismatch = capabilityNeedsOf(text).shell
    && (aligned.explicitShell || !aligned.docOutput)
    && !hasFullShell;
  const docShapeNotice = aligned.docOutput && !aligned.explicitShell && !hasFullShell ? DOC_SHAPE_NOTICE : null;
  return { archetype, decision: aligned.decision, planProfile, docOutput: aligned.docOutput, explicitShell: aligned.explicitShell, reportShellMismatch, docShapeNotice };
}
