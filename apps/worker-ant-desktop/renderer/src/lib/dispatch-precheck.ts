/**
 * zx_20261204_8 S3「一句话下达 + 三行预检」——三行预检的**确定性契约**（方案 §1.2）。
 *
 * 为什么单列一个纯函数文件：方案 §1.2 的硬要求是「UI 不得另写一套文案」——
 *   预检必须是**同一个纯函数的两处呈现**：`precheck()` 返回什么，界面就印什么。
 *   若界面自己写一份「并发 2 · 时限 4h」的文案，改口径时函数与界面就会分家，
 *   「假预检」正是从这里进来的（看着在拦截，其实拦的是另一套判据）。
 *
 * 本文件纪律：
 *   · **无 IPC、无 React、无副作用**——可被 `scripts/rr_zx_20261204_8_s3.ts` 直接 import 断言；
 *   · 设置读口的键取自**唯一真源**（`src/main/core/settings-keys.ts` 的 `MACHINE_CONCURRENCY_SETTING_KEY`），
 *     不在本文件另抄一份 `machine_max_concurrency` 字面量（方案 §1.2 反例：「预检写死常量」）；
 *   · 三行的 `label` 是**短句**（≤1 行），`reason` 只在 `ok=false` 时给**人话理由**（`ok=true` 时为空串）。
 */
import {
  MACHINE_CONCURRENCY_SETTING_KEY,
  RUN_TIMEOUT_SETTING_KEY,
} from '../../../src/main/core/settings-keys.js';
import type { PrecheckLimits } from '../../../src/main/core/precheck-limits.js';

/**
 * 单轮执行时限的设置键（方案 §1.2「本机机器并发 / 执行时限」两键之一）。
 *
 * 键与缺省/上下界已收进 `settings-keys.ts`（引擎读口、设置页、首屏预检同引一份）；
 * 本文件只再导出键名，供旧 import 与回归保持原路径。
 */
export { RUN_TIMEOUT_SETTING_KEY };

/** 三行预检的固定顺序：依赖 → 判据 → 成本上限（方案 §1.2 表格行序，不随调用方变化）。 */
export type PrecheckKey = 'dependency' | 'criteria' | 'budget';

/** 一行预检：`label` 是界面上显示的那一行；`reason` 是不通过时的人话理由（通过时为空串）。 */
export type PrecheckRow = {
  key: PrecheckKey;
  label: string;
  ok: boolean;
  reason: string;
};

/**
 * 本机设置视图（由 UI 传入，不直连 IPC——方案 §1.2 原签名即如此）。
 * 两个值都是 `null` 表示「本机读不到」；一个为 `null` 表示「该项未设」。
 */
export type PrecheckSettings = {
  /** 机器并发上限（`machine_max_concurrency`）；缺失/非法 ⇒ `null` */
  maxConcurrent: number | null;
  /** 单轮执行时限（小时，由 `engine.run_timeout_ms` 折算）；缺失/非法 ⇒ `null` */
  deadlineHours: number | null;
};

/** 哪一项是「按引擎缺省补的」——界面据此明写「缺省口径」，不冒充用户配置。 */
export type PrecheckDefaulted = 'concurrency' | 'deadline';

/** 设置读口的完整视图：两值 + 缺省来源（`readPrecheckSettings` 只回两值，保持旧契约）。 */
export interface PrecheckSettingsView {
  settings: PrecheckSettings;
  defaulted: PrecheckDefaulted[];
}

export type PrecheckInput = {
  projectId: string;
  title: string;
  description: string;
  acceptanceCriteria: string;
  /** 由 UI 传入的本机设置视图（不直连 IPC） */
  settings: PrecheckSettings;
  /** 由 `readPrecheckSettingsView` 带出：哪几项是按缺省补的（不传 ⇒ 一律按用户配置/未设展示）。 */
  defaulted?: PrecheckDefaulted[];
};

/**
 * 一行在界面上要印的内容（label + reason + 态）——供一致性断言与渲染**直接消费**。
 * 带 `key`/`ok` 是为了让组件只需 `lines.map(...)`，不必回头按下标去 `rows` 里再取一次
 * （`noUncheckedIndexedAccess` 下按下标取会多出一处 `undefined` 分支，正是文案分家的缝）。
 */
export type PrecheckLine = { key: PrecheckKey; label: string; reason: string; ok: boolean };

/** 正数解析：非法（非数、≤0、空串）一律 `null`，不猜意图。 */
function parsePositiveNumber(raw: string | undefined): number | null {
  if (raw === undefined || raw === null) return null;
  const n = Number(raw);
  if (!Number.isFinite(n) || n <= 0) return null;
  return n;
}

/**
 * 从设置 map 读取预检需要的两项真值（裁定 A：读 `machine_max_concurrency` + `engine.run_timeout_ms`）。
 *
 * 键未落库（全新安装）或值非法 ⇒ 该项先为 `null`——**不**在这里替 main 派生缺省
 * （main 的并发缺省按 CPU 核数派生、时限缺省 10 分钟，皆在 main 侧；renderer 复刻一份就是第二真源）。
 * `zx_20261204_11 A` 起，调用方可传入 main 的 `PrecheckLimits`（只读 IPC）：显式设置缺失时用生效值补足
 * 并标 `defaulted`，界面明写「缺省口径」；**不传**（IPC 失败/未接）⇒ 仍按「读不到」处理（ok=false）。
 */
export function readPrecheckSettingsView(
  settings: Record<string, string>,
  effective?: PrecheckLimits | null,
): PrecheckSettingsView {
  const explicitMax = parsePositiveNumber(settings[MACHINE_CONCURRENCY_SETTING_KEY]);
  const explicitRunMs = parsePositiveNumber(settings[RUN_TIMEOUT_SETTING_KEY]);
  const defaulted: PrecheckDefaulted[] = [];

  let maxConcurrent: number | null = explicitMax === null ? null : Math.floor(explicitMax);
  let deadlineHours: number | null = explicitRunMs === null ? null : explicitRunMs / 3_600_000;

  // 显式设置优先；两键未落库时，只有 main 真给了生效口径才补——IPC 失败 ⇒ 仍按「读不到」处理。
  if (maxConcurrent === null && effective && effective.maxConcurrent > 0) {
    maxConcurrent = Math.floor(effective.maxConcurrent);
    if (effective.maxConcurrentSource !== 'setting') defaulted.push('concurrency');
  }
  if (deadlineHours === null && effective && effective.runTimeoutMs > 0) {
    deadlineHours = effective.runTimeoutMs / 3_600_000;
    if (effective.runTimeoutSource !== 'setting') defaulted.push('deadline');
  }
  return { settings: { maxConcurrent, deadlineHours }, defaulted };
}

/**
 * 只回两值的旧契约（受控回归 `rr_zx_20261204_8_s3` 逐字钉住）。
 * 需要「哪项按缺省」的调用方（首屏）请用 `readPrecheckSettingsView`。
 */
export function readPrecheckSettings(
  settings: Record<string, string>,
  effective?: PrecheckLimits | null,
): PrecheckSettings {
  return readPrecheckSettingsView(settings, effective).settings;
}

/** 小时 → 人能读的时限串（整小时给 `Nh`，否则给 `Nm`）。 */
export function formatDeadline(hours: number): string {
  const minutes = Math.round(hours * 60);
  if (minutes >= 60 && minutes % 60 === 0) return `${minutes / 60}h`;
  return `${minutes}m`;
}

/**
 * 数「可判定的验收项」：按换行 / 分号切行，逐条去掉列表前缀（`-`、`1.`、`(1)`、`•`）后
 * 非空者计一条。空判据 ⇒ 0（方案 §1.2 反例：「空判据仍可派发」= 不通过）。
 */
export function countAcceptanceItems(text: string): number {
  if (!text) return 0;
  return text
    .split(/[\n;；]/)
    .map((line) => line.trim().replace(/^([-*•·]|\d+[.、)]|\(\d+\))\s*/, '').trim())
    .filter((line) => line.length > 0).length;
}

/** 成本上限那一行的文案（第二行之外唯一允许生成此行文字的地方）。 */
function budgetLabel(settings: PrecheckSettings, defaulted: readonly PrecheckDefaulted[] = []): string {
  const { maxConcurrent, deadlineHours } = settings;
  if (maxConcurrent === null && deadlineHours === null) return '本机并发/时限设置读不到';
  const concurrency = maxConcurrent === null ? '未设' : String(maxConcurrent);
  const deadline = deadlineHours === null ? '未设' : formatDeadline(deadlineHours);
  const byDefault = new Set(defaulted);
  // 缺省必须写出来：引擎有缺省 ≠ 用户配过（首启两键都没落库时尤其如此）。
  const suffix = byDefault.has('concurrency') && byDefault.has('deadline')
    ? '（缺省口径）'
    : byDefault.has('concurrency')
      ? '（并发按缺省）'
      : byDefault.has('deadline')
        ? '（时限按缺省）'
        : '';
  return `并发 ${concurrency} · 时限 ${deadline}${suffix}，超出将排队`;
}

/**
 * 三行预检的唯一实现（方案 §1.2）。顺序固定：依赖 → 判据 → 成本上限。
 *
 * 判据口径与反例（逐条对齐方案 §1.2 表格）：
 *   · 依赖：`projectId` 去空白后非空；空而显示「依赖 OK」= 反例；
 *   · 判据：去空白后 ≥1 条可判定项；空判据仍可派发 = 反例；
 *   · 成本上限：读本机并发/时限两项真值；**两键都读不到 ⇒ ok=false**（裁定 A，严格拦截）；
 *     只有一项读得到 ⇒ 如实印已知项、另一项标「未设」，仍可派发（用户裁定 A 的字面口径）。
 */
export function precheck(input: PrecheckInput): PrecheckRow[] {
  const projectId = (input.projectId ?? '').trim();
  const criteriaCount = countAcceptanceItems(input.acceptanceCriteria ?? '');
  const budget = budgetLabel(input.settings, input.defaulted ?? []);

  return [
    {
      key: 'dependency',
      label: projectId ? '依赖 OK · 项目已选' : '依赖未定 · 未选项目',
      ok: projectId.length > 0,
      reason: projectId ? '' : '还没选项目，工蚁不知道在哪个摊位干活',
    },
    {
      key: 'criteria',
      label: criteriaCount > 0 ? `判据 OK · ${criteriaCount} 条可判定项` : '判据缺 · 0 条可判定项',
      ok: criteriaCount > 0,
      reason: criteriaCount > 0 ? '' : '没写判据：工蚁交付后没人能判对错',
    },
    {
      key: 'budget',
      label: budget,
      ok: input.settings.maxConcurrent !== null || input.settings.deadlineHours !== null,
      reason: input.settings.maxConcurrent !== null || input.settings.deadlineHours !== null
        ? ''
        : '本机并发/时限设置读不到，先别下这一单',
    },
  ];
}

/**
 * 把 `precheck()` 的结果摊成交付渲染的两段文字（label + reason）。
 *
 * 界面**只能**经本函数取文案——这是「UI 文案与校验不分家」的接线点：
 *   单测可直接断言 `precheckLines(precheck(input))` 与期望逐字相等，
 *   而组件只要 `lines.map(...)` 就不可能出现第二套文案。
 */
export function precheckLines(rows: PrecheckRow[]): PrecheckLine[] {
  return rows.map((r) => ({ key: r.key, label: r.label, reason: r.reason, ok: r.ok }));
}

/**
 * 是否允许派发：标题非空 **且** 三行全绿。
 * 抽成纯函数，使「任一行 ok=false ⇒ 提交按钮 disabled」成为可直接断言的判据（方案 §1.2 一致性单测）。
 */
export function canDispatch(rows: PrecheckRow[], title: string): boolean {
  return (title ?? '').trim().length > 0 && rows.every((r) => r.ok);
}
