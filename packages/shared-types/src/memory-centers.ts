/**
 * 三心口径（项目 / 岗位 / 用户）的**唯一真源**（`plans/improve/zx_20261202_1.md` §4.1.1）。
 *
 * ⚠ **任何模块不得自建第二份中心词表**。
 *   这条纪律不是洁癖：三心一旦有两份，`project` / `position` / `user` 的**排序**与**边界**就会
 *   各写各的——注入侧按一套排序取、写入侧按另一套判归属，最后「同一件事被记进两个中心」
 *   （承项目既有「一个概念一个值」与 `db-time.ts` 头注释里那次时区双实现的教训）。
 *   本文件放在 `@worker-ant/shared-types`，正是因为 main / renderer / ans-server **三侧都要引同一份**。
 *
 * 三心分工（一句话记法）：
 *   · 项目（project）记**事实**：这个项目发生了什么、决定了什么、验收到什么结论；
 *   · 岗位（position）记**规程**：这类活怎么干（可跨项目复用，不含某个项目的具体数字与人名）；
 *   · 用户（user）记**口味与边界**：偏好、禁忌、称呼、审批习惯、风险承受度。
 *
 * ⚠ 本文件**零依赖**（除同包的 `db-time.js` 纯函数）——不引 electron / better-sqlite3。
 */

import { parseDbTime } from './db-time.js';

/** 三个记忆中心的**规范词表**（顺序也是展示顺序：项目 → 岗位 → 用户）。 */
export const MEMORY_CENTERS = ['project', 'position', 'user'] as const;
export type MemoryCenter = (typeof MEMORY_CENTERS)[number];

/** 检索优先级：**数值越小越优先**（1 最高）。口径类冲突按此裁决（§4.1.1 第二句）。 */
export type MemoryCenterPriority = 1 | 2 | 3;

/** 一个中心的完整口径：记什么 / 不记什么 / 典型载体 / 检索优先级。 */
export interface MemoryCenterSpec {
  readonly center: MemoryCenter;
  /** 中文名（仅展示用，不参与任何判据）。 */
  readonly label: string;
  /** 记什么（事实/规程/口味三问的正面回答）。 */
  readonly records: readonly string[];
  /** 不记什么（边界的负面清单——写错了会污染别的中心）。 */
  readonly notRecords: readonly string[];
  /** 典型载体：可点回原文的模块名（让人真的能追溯，而不是只有口号）。 */
  readonly carriers: readonly string[];
  /** 检索优先级（数值越小越优先）：user=1 / project=2 / position=3。 */
  readonly retrievalPriority: MemoryCenterPriority;
  /**
   * **裁决**优先级（口径冲突「该怎么做」时用，数值越小越优先）：user=1 / position=2 / project=3。
   *
   * ⚠ 与 `retrievalPriority` **刻意不是一张表**，别"顺手统一"：
   *   · 检索问的是「先给模型看什么」——项目事实是本次任务的根，故 project 在 position 之前；
   *   · 裁决问的是「两条口径打架听谁的」——岗位规程可跨项目复用、是同类活的通行做法，
   *     比"某个项目当时这么做"更有约束力，故 position 在 project 之前。
   *   两张表都只有一处（本文件），要改就改这里，不许在调用方各写一个比较函数。
   */
  readonly normPriority: MemoryCenterPriority;
}

/**
 * 三心口径表——**唯一真源**。
 *
 * 定义刻意让**名字紧跟等号**（`export const 名字 = { … }` 这种形态，不带类型注解）：
 * 机检口径是「全仓里这个名字的定义（名字后跟 `=` 或 `:`）恰好 1 处」，
 * 若写成 `const X: T = …`，那条 grep 抓不到定义 ⇒ 判据就失去意义。
 * 类型约束交给末尾的 `satisfies`，形状仍然是强约束的。
 */
export const MEMORY_CENTER_SPECS = {
  project: {
    center: 'project',
    label: '项目',
    records: ['事实', '决策', '约束', '交付形态', '验收结论', '风险'],
    notRecords: ['通用做法', '个人口味'],
    carriers: ['project-skills', 'knowledge-cards', 'project-profile', '事件溯源'],
    retrievalPriority: 2,
    normPriority: 3,
  },
  position: {
    center: 'position',
    label: '岗位',
    records: ['规程', '判断口径', '模板', '检查清单（可跨项目复用）'],
    notRecords: ['某个项目的具体数字', '某个项目里的人名'],
    carriers: ['position-skills', 'position-routines', '岗位能力卡'],
    retrievalPriority: 3,
    normPriority: 2,
  },
  user: {
    center: 'user',
    label: '用户',
    records: ['偏好', '禁忌', '称呼', '审批习惯', '风险承受度'],
    notRecords: ['业务事实'],
    carriers: ['wa_settings', 'PreferencesPage', '用户记忆'],
    retrievalPriority: 1,
    normPriority: 1,
  },
} as const satisfies Record<MemoryCenter, MemoryCenterSpec>;

/** 词表守卫：外部传来的字符串先过这一关，再拿去索引口径表（防 `undefined.priority`）。 */
export function isMemoryCenter(raw: unknown): raw is MemoryCenter {
  return typeof raw === 'string' && (MEMORY_CENTERS as readonly string[]).includes(raw);
}

/** 某中心在检索上的优先级（数值越小越优先；供排序与冲突裁决共用，避免各写一份）。 */
export function memoryCenterRank(center: MemoryCenter): MemoryCenterPriority {
  return MEMORY_CENTER_SPECS[center].retrievalPriority;
}

/** 某中心在**口径裁决**上的优先级（user=1 > position=2 > project=3，数值越小越优先）。 */
export function memoryCenterNormRank(center: MemoryCenter): MemoryCenterPriority {
  return MEMORY_CENTER_SPECS[center].normPriority;
}

/* ── 冲突裁决（§4.1.1 三句话，可机检） ────────────────────────────────── */

/**
 * 冲突的**性质**，决定走哪一条裁决规则：
 *   · `fact`（事实：发生了什么）⇒ 比**证据时间**，新的赢；
 *   · `norm`（口径：该怎么做）⇒ 比**中心优先级**，用户 > 岗位 > 项目（不看时间：口味不因"更晚说"而更真）。
 */
export type MemoryConflictKind = 'fact' | 'norm';

/** 冲突的一侧：中心 + 证据时刻 + 来源 id。 */
export interface MemoryClaim {
  center: MemoryCenter;
  /**
   * 证据时刻（ISO 或库内 `YYYY-MM-DD HH:MM:SS`）。
   * 只有**事实类**靠它裁决；口径类不看它（口径的新旧不是"谁更对"的判据）。
   */
  evidenceAt?: string | null;
  /** 来源 id（如 `lesson:<id>` / `card:<id>`），供回执点回原文；**不参与**裁决。 */
  sourceId?: string | null;
}

/** 裁决所依据的规则名（可机检的三值）。 */
export type MemoryConflictRule = 'evidence_time' | 'center_priority' | 'undecidable';

export interface MemoryConflictVerdict {
  /** 胜出的一侧；**无法裁决时为 `null`**（禁止猜一个写进去）。 */
  winner: MemoryClaim | null;
  rule: MemoryConflictRule;
  reason: string;
}

export interface MemoryConflictInput {
  kind: MemoryConflictKind | string | null | undefined;
  a: MemoryClaim;
  b: MemoryClaim;
}

/** 无法裁决的统一出口：不写库、转 `ask_user`（§4.1.1 第三句）。 */
function undecidable(reason: string): MemoryConflictVerdict {
  return { winner: null, rule: 'undecidable', reason };
}

/**
 * 冲突裁决**纯函数**（无副作用、无 IO、无时钟——时刻由调用方给）。
 *
 * 三句话逐条落成一支：
 *   1. 事实冲突 ⇒ **证据时间更新**的一方为准；相等、任一侧缺失、或不可解析 ⇒ `undecidable`；
 *   2. 口径冲突（怎么做）⇒ **user > position > project**（按 `normPriority`，数值小者胜；
 *      注意不是检索序 `retrievalPriority`——两个问题两张表，见 `MemoryCenterSpec` 注释）；
 *      两侧同属一个中心 ⇒ 也 `undecidable`（没有更高优先级可依，只能问人）；
 *   3. 其余（未知 `kind` / 中心不合法 / 输入残缺）⇒ `undecidable`。
 *
 * 时间比较**复用** `parseDbTime`：库内时间列是「UTC 且不带 Z」，`Date.parse` 会按本地时区解析
 * （差 8 小时，把"新证据"判成"旧证据"）。再写一份时间解析就是第二把钟——所以只认这一处。
 */
export function resolveMemoryConflict(input: MemoryConflictInput): MemoryConflictVerdict {
  const a = input?.a;
  const b = input?.b;
  if (!a || !b || !isMemoryCenter(a.center) || !isMemoryCenter(b.center)) {
    return undecidable('两侧记忆的中心或内容不完整，无法裁决（转 ask_user，禁止猜一个写进去）');
  }

  if (input?.kind === 'fact') {
    const ta = parseDbTime(a.evidenceAt);
    const tb = parseDbTime(b.evidenceAt);
    if (!ta || !tb) {
      return undecidable('事实冲突但至少一方没有可用证据时刻（无证据不判新旧）');
    }
    const ma = ta.getTime();
    const mb = tb.getTime();
    if (ma === mb) {
      return undecidable('两侧证据时刻相同，分不出新旧（同刻不猜）');
    }
    return ma > mb
      ? { winner: a, rule: 'evidence_time', reason: `证据时刻更新的一方为准（a 晚于 b）` }
      : { winner: b, rule: 'evidence_time', reason: `证据时刻更新的一方为准（b 晚于 a）` };
  }

  if (input?.kind === 'norm') {
    const ra = memoryCenterNormRank(a.center);
    const rb = memoryCenterNormRank(b.center);
    if (ra === rb) {
      return undecidable(
        `两侧同属「${MEMORY_CENTER_SPECS[a.center].label}」中心且口径不同，无更高优先级可依（转 ask_user）`,
      );
    }
    return ra < rb
      ? {
          winner: a,
          rule: 'center_priority',
          reason: `口径冲突按 user > position > project 裁决（${a.center} 优先于 ${b.center}）`,
        }
      : {
          winner: b,
          rule: 'center_priority',
          reason: `口径冲突按 user > position > project 裁决（${b.center} 优先于 ${a.center}）`,
        };
  }

  return undecidable(`未知的冲突性质（${String(input?.kind)}），不猜走哪条规则（转 ask_user）`);
}
