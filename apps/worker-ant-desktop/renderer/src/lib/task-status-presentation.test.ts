/**
 * `task-status-presentation` 的表驱动单测（zx_20261208_4 S1 验收判据 3）。
 *
 * 为什么是**自带的迷你装置**而不是 `vitest`：renderer 侧没有 vitest 依赖
 * （桌面端的受控回归走 `scripts/rr_*.ts`，见 CLAUDE.md 的约定），若在这里 `import { it } from 'vitest'`，
 * `pnpm --filter worker-ant-desktop typecheck`（tsc -b 会编译本目录）会因为解析不到模块而红。
 * 于是这里用 ~20 行提供**与 vitest 同形**的 `it.each`：将来 renderer 引入 vitest 时，
 * 把下面 `const it = …` 与 `check/assert` 三行删掉、改用 `import { describe, it, expect }` 即可，
 * **用例正文一个字都不用动**。
 *
 * 跑法（零依赖，任一即可）：
 *   apps/worker-ant-desktop/node_modules/.bin/tsx apps/worker-ant-desktop/renderer/src/lib/task-status-presentation.test.ts
 *   node --experimental-strip-types apps/worker-ant-desktop/renderer/src/lib/task-status-presentation.test.ts
 *
 * 本文件守五件事：
 *   T1 取值域不漂移：`ALL_TASK_STATUS` 与词表 `TASK_STATUS_LABEL`、色板 `TASK_STATUS_TONE` 键集**逐一相等**（P1）
 *   T2 逐状态穷举（`it.each(ALL_TASK_STATUS)`）：四要素齐备、色调同源、阶段落在五段、flags 恰有一真
 *   T3 五段全覆盖：每个阶段至少有一个状态落进去（"阶段 ≤5 且不留空段"）
 *   T4 未知状态诚实兜底（P6）：原值如实回显、`known=false`、阶段 `unknown`、不冒充已知态
 *   T5 空值（`''`/`undefined`/`null`）与未知**不是一回事**：回显「未提供状态」，不抛错
 */
import { ALL_TASK_STATUS, presentTaskStatus, TASK_STAGE_LABEL, type TaskStage } from './task-status-presentation';
import { TASK_STATUS_LABEL, TASK_STATUS_TONE } from './status-view';

// ── 迷你测试装置（与 vitest 的 `it.each` 同形；失败即红、退出码 1） ──────────────
let passed = 0;
const failures: string[] = [];

function fail(message: string): void {
  failures.push(message);
}

function assert(cond: boolean, message: string): void {
  if (cond) passed++;
  else fail(message);
}

function assertEqual(actual: unknown, expected: unknown, message: string): void {
  assert(actual === expected, `${message}（期望 ${JSON.stringify(expected)}，实际 ${JSON.stringify(actual)}）`);
}

const it = {
  /** 表驱动：`it.each(rows)(标题函数, 用例函数)` */
  each<T>(rows: readonly T[]) {
    return (title: (row: T, index: number) => string, fn: (row: T, index: number) => void): void => {
      rows.forEach((row, i) => {
        const name = title(row, i);
        const before = failures.length;
        try {
          fn(row, i);
        } catch (e) {
          fail(`${name} — 抛错：${(e as Error).message}`);
        }
        if (failures.length === before) console.log(`  ok ${name}`);
      });
    };
  },
};

/** 五个正常阶段（`unknown` 是"没有阶段"的兜底，不算第六段）。 */
const STAGES: readonly Exclude<TaskStage, 'unknown'>[] = ['queued', 'preparing', 'running', 'waiting_you', 'closed'];

// ── T1 取值域不漂移 ─────────────────────────────────────────────────────────
assertEqual(ALL_TASK_STATUS.length, 11, 'T1 状态取值数 = 权威枚举长度 11（project.ts 的 TaskStatus）');
assertEqual(
  [...ALL_TASK_STATUS].sort().join(','),
  Object.keys(TASK_STATUS_LABEL).sort().join(','),
  'T1 ALL_TASK_STATUS 与词表 TASK_STATUS_LABEL 键集逐一相等',
);
assertEqual(
  [...ALL_TASK_STATUS].sort().join(','),
  Object.keys(TASK_STATUS_TONE).sort().join(','),
  'T1 ALL_TASK_STATUS 与色板 TASK_STATUS_TONE 键集逐一相等',
);

// ── T2 逐状态穷举（用例数 = 状态枚举长度 = 11） ────────────────────────────────
it.each(ALL_TASK_STATUS)(
  (s) => `T2 ${s}：四要素齐备 / 色调同源 / 阶段在五段内 / flags 恰一真`,
  (s) => {
    const p = presentTaskStatus(s);
    assertEqual(p.known, true, `T2 ${s} known=true`);
    assertEqual(p.status, s, `T2 ${s} 原值回显`);
    // label：已识别状态必须给**人话词**（且与词表同源，不另抄一份）
    assertEqual(p.label, TASK_STATUS_LABEL[s], `T2 ${s} label 与 TASK_STATUS_LABEL 同源`);
    assert(p.label.length > 0 && p.label !== s, `T2 ${s} label 非空且不是原始 key`);
    // tone：色板同源（S1 的"状态色板收敛为一份"）
    assertEqual(p.tone, TASK_STATUS_TONE[s], `T2 ${s} tone 与 TASK_STATUS_TONE 同源`);
    // stage：落在五个正常阶段内，且与 stageLabel 自洽
    assert(STAGES.includes(p.stage as Exclude<TaskStage, 'unknown'>), `T2 ${s} stage 落在五段内（实际 ${p.stage}）`);
    assertEqual(p.stageLabel, TASK_STAGE_LABEL[p.stage], `T2 ${s} stageLabel 与 TASK_STAGE_LABEL 自洽`);
    // nextAction：一句话，非空
    assert(p.nextAction.trim().length > 0, `T2 ${s} nextAction 非空`);
    // flags：11 个精确位里**恰好一个**为真（互斥且穷尽）
    const exact = [
      p.flags.isPending, p.flags.isPlanning, p.flags.isPreparing, p.flags.isExecuting, p.flags.isRunning,
      p.flags.isPaused, p.flags.isInvestigating, p.flags.isStabilizing, p.flags.isCompleted,
      p.flags.isFailed, p.flags.isArchived,
    ].filter(Boolean).length;
    assertEqual(exact, 1, `T2 ${s} 逐状态 flags 恰一真`);
  },
);

// ── T2b 派生位的口径（"算不算在跑/终态/等你"与页面原判据一致） ─────────────────
it.each(ALL_TASK_STATUS)(
  (s) => `T2b ${s}：派生位与阶段一致`,
  (s) => {
    const p = presentTaskStatus(s);
    assertEqual(p.flags.isRunningNow, s === 'executing' || s === 'running', `T2b ${s} isRunningNow = executing|running`);
    assertEqual(p.flags.isActive, s === 'executing' || s === 'running' || s === 'investigating', `T2b ${s} isActive = 在跑三态`);
    assertEqual(p.flags.isSettledOutcome, s === 'completed' || s === 'failed', `T2b ${s} isSettledOutcome = completed|failed（弃 ≠ 败，不含 archived）`);
    assertEqual(p.flags.isTerminal, s === 'completed' || s === 'failed' || s === 'archived', `T2b ${s} isTerminal = 三终态`);
    assertEqual(p.flags.isWaitingHuman, s === 'paused' || s === 'stabilizing', `T2b ${s} isWaitingHuman = paused|stabilizing`);
    // 阶段与派生位自洽：waiting_you ⇔ 球在用户这边
    assertEqual(p.stage === 'waiting_you', p.flags.isWaitingHuman, `T2b ${s} waiting_you 阶段与 isWaitingHuman 自洽`);
  },
);

// ── T3 五段全覆盖（阶段 ≤5 且不留空段） ──────────────────────────────────────
it.each(STAGES)(
  (stage) => `T3 阶段 ${stage} 至少有一个状态落在其中`,
  (stage) => {
    const hits = ALL_TASK_STATUS.filter((s) => presentTaskStatus(s).stage === stage);
    assert(hits.length >= 1, `T3 ${stage} 非空段（实际 ${hits.length} 个状态）`);
  },
);
assert(STAGES.length === 5, 'T3 正常阶段数 = 5（米勒 7±2 / P3 减法）');

// ── T4 未知状态诚实兜底（P6：不认识 ≠ 是某某态） ───────────────────────────────
it.each(['teleporting', 'COMPLETED', 'done', '运行中'] as const)(
  (raw) => `T4 未知状态 ${JSON.stringify(raw)}：如实回显、不冒充已知态`,
  (raw) => {
    const p = presentTaskStatus(raw);
    assertEqual(p.known, false, `T4 ${String(raw)} known=false`);
    assertEqual(p.status, raw, `T4 ${String(raw)} 原值原样带出`);
    assertEqual(p.label, raw, `T4 ${String(raw)} label 如实回显原值（不是编一个中文词）`);
    assertEqual(p.stage, 'unknown', `T4 ${String(raw)} stage=unknown`);
    assertEqual(p.tone, 'bg-paper', `T4 ${String(raw)} tone 取中性灰`);
    assert(p.nextAction.includes('事件时间线'), `T4 ${String(raw)} nextAction 指向事件时间线`);
    const anyFlag = Object.values(p.flags).some(Boolean);
    assertEqual(anyFlag, false, `T4 ${String(raw)} 不落任何已知标志位`);
  },
);

// ── T5 空值（没给状态）与未知不是一回事 ────────────────────────────────────
it.each([undefined, null, ''] as const)(
  (raw) => `T5 空值 ${String(raw)}：回显「未提供状态」且不抛错`,
  (raw) => {
    const p = presentTaskStatus(raw);
    assertEqual(p.known, false, `T5 ${String(raw)} known=false`);
    assertEqual(p.status, '', `T5 ${String(raw)} status 归一为空串`);
    assertEqual(p.label, '未提供状态', `T5 ${String(raw)} label 如实说"没给"`);
    assertEqual(p.stage, 'unknown', `T5 ${String(raw)} stage=unknown`);
    assert(p.nextAction.includes('状态缺失'), `T5 ${String(raw)} nextAction 说清"状态缺失"`);
  },
);

// ── 汇总 ─────────────────────────────────────────────────────────────────
const total = passed + failures.length;
if (failures.length > 0) {
  console.error(`\n✗ task-status-presentation 单测失败 ${failures.length}/${total} 条断言`);
  for (const f of failures) console.error(`  ✗ ${f}`);
  process.exit(1);
}
console.log(`\nall ${total} assertions passed（状态 ${ALL_TASK_STATUS.length} 个 · 阶段 ${STAGES.length} 段）`);
