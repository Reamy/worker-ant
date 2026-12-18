/**
 * zx_20261214_1 B4（M17）：**里程碑改动的受影响 rr 门禁**（纯函数，零 IO）。
 *
 * 病根（2026-12-14 真标本）：S2/S3/S4 各自只跑了新写的 rr 脚本，没跑改动面涉及的**既有** rr；
 * 于是「页面行数棘轮」被撑破（3 套件 10 条断言）与「映射表恰六形态」失效（2 条）等回归，
 * 一直积到 S5 跑全量才爆出。门禁的逻辑只能有一处，故收成纯函数：
 *   · `requiredRegressionSuites(files)`：按任务**实际改过的文件**（`wa_task_files`）推导必跑套件；
 *   · `missingRegressionSuites(required, commands)`：与任务**运行证据里的实际命令**比对；
 *     一次**全量 rr**（`run-rr-all.mjs` 不带过滤器 / `pnpm rr:all`）视为覆盖全部必跑项。
 *
 * 只覆盖已知会互相牵连的两组（渲染层 / 形态词表）；未知改动不拦（宁可漏拦，不制造假红）。
 */

export interface RegressionRequirement {
  /** 必跑的 rr 脚本名（不含 `scripts/` 与 `.ts`）。 */
  suite: string;
  /** 为什么必跑（给人看的短句）。 */
  reason: string;
}

interface Rule {
  test: (path: string) => boolean;
  suites: readonly string[];
  reason: string;
}

const RULES: readonly Rule[] = [
  {
    test: (p) => p.includes('apps/worker-ant-desktop/renderer/src/'),
    suites: ['rr_zx_20261128_1', 'rr_zx_20261128_3', 'rr_zx_20261213_2_b2'],
    reason: '渲染层页面/组件改动（页面行数棘轮与详情页结构断言）',
  },
  {
    test: (p) => /(^|\/)(task-archetype|model-request|task-routing)\.ts$/.test(p)
      || p.includes('packages/shared-types/src/models.ts'),
    suites: ['rr_zx_20260920_1', 'rr_zx_20261017_1'],
    reason: '形态/能力词表改动（映射表与 priorityTools 逐成员断言）',
  },
];

/** 按改动文件推导必跑套件（同套件去重；多规则命中取并集）。 */
export function requiredRegressionSuites(files: readonly string[]): RegressionRequirement[] {
  const out = new Map<string, string>();
  for (const raw of files ?? []) {
    const p = String(raw ?? '').replace(/\\/g, '/');
    if (!p) continue;
    for (const r of RULES) {
      if (!r.test(p)) continue;
      for (const s of r.suites) if (!out.has(s)) out.set(s, r.reason);
    }
  }
  return [...out.entries()].map(([suite, reason]) => ({ suite, reason }));
}

/** 全量 rr 的证据形态：`run-rr-all.mjs` 不带过滤器，或 `pnpm rr:all`。 */
function isFullRrCommand(command: string): boolean {
  const c = String(command ?? '').trim();
  if (/(^|[\s;&])pnpm\s+rr:all(\s|$)/.test(c)) return true;
  const idx = c.indexOf('run-rr-all.mjs');
  if (idx < 0) return false;
  const rest = c.slice(idx + 'run-rr-all.mjs'.length).trim();
  // 带任何 rr_ 过滤器就不是全量（`run-rr-all.mjs rr_zx_...`）。
  return !/(^|\s)rr_zx_/.test(rest);
}

/** 必跑套件里，哪些在证据命令中找不到（全量 rr 覆盖全部 ⇒ 返回空）。 */
export function missingRegressionSuites(
  required: readonly string[],
  commands: readonly string[],
): string[] {
  if ((commands ?? []).some((c) => isFullRrCommand(String(c ?? '')))) return [];
  const all = (commands ?? []).map((c) => String(c ?? '')).join('\n');
  return (required ?? []).filter((s) => !all.includes(s));
}
