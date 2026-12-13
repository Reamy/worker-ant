/**
 * zx_20261206_1 S13「三源分组」：注入槽位的**跨侧词表**（main / renderer 同引一份）。
 *
 * ## 为什么要从 `injection-bill.ts` 拆出来
 * 界面（`renderer/src/lib/injection-bill-groups.ts`）要按 `center` / `slot` / `source_kind`
 * 归入「项目 / 岗位 / 偏好 / 契约与证据」四组，用的正是本文件这三张表。而 `injection-bill.ts`
 * 顶层的值依赖会经 `context-payloads.ts` 拉 `node:crypto`——渲染层构建不可用（实测 esbuild
 * `--platform=browser` 直接报 `Could not resolve "node:crypto"`）。
 * 故把**纯数据**（中心→槽位、来源→槽位、词表守卫）单独成文件：零 `node:*`、零 DB，
 * `injection-bill.ts` 原样重导出，既有 import 路径与 rr 断言一处不改。
 *
 * ⚠ 纪律（承 `zx_20261202_1` §4.1.1）：三心词表只认 `@worker-ant/shared-types` 的
 * `MEMORY_CENTERS` / `MemoryCenter`，本文件**不自建**任何中心字面量数组。
 */
import { MEMORY_CENTERS, isMemoryCenter, type MemoryCenter } from '@worker-ant/shared-types';
import type { BillSlot } from './injection-bill.js';

/**
 * 三心 → 槽位的归属（**只做归属，不重定义中心**）。
 *
 * 用 `Record<MemoryCenter, BillSlot>` 而不是 `Record<string, BillSlot>`：S1 的 `MemoryCenter`
 * 一旦增删中心，这里编译期就会报缺键/多键——这是"唯一真源"的编译期兑现方式。
 */
export const CENTER_SLOT: Record<MemoryCenter, BillSlot> = {
  project: 'profile',
  position: 'position',
  user: 'user',
};

/** 来源类型 → 槽位（来源名沿用 `injection-sources.ts` 的既有词表；未列出的走中心/证据兜底）。 */
export const SOURCE_KIND_SLOT: Record<string, BillSlot> = {
  contract: 'contract',
  acceptance: 'contract',
  project_profile: 'profile',
  knowledge: 'profile',
  knowledge_card: 'profile',
  domain_pack: 'profile',
  project_experience: 'profile',
  position: 'position',
  position_skill: 'position',
  user_preference: 'user',
  user: 'user',
  memory: 'evidence',
  evidence: 'evidence',
  file: 'evidence',
  tool_result: 'evidence',
  memory_section: 'evidence',
};

/** 中心是否属于 S1 的词表（先过 `isMemoryCenter`，再用 `MEMORY_CENTERS` 复核一次——词表只有一处）。 */
export function isKnownCenter(raw: unknown): raw is MemoryCenter {
  return isMemoryCenter(raw) && (MEMORY_CENTERS as readonly unknown[]).includes(raw);
}

/**
 * 记忆句柄前缀（**唯一一处字面量**）。账单里 `source_hint` 形如 `memory:<id>` 的条目，
 * 才可能带新鲜度/冲突等记忆事实（S14），也只有它右侧出现回执按钮（S15）。
 */
export const MEMORY_SOURCE_HINT_PREFIX = 'memory:';

/**
 * 从 `source_hint` 取记忆 id（非 `memory:` 前缀 / 空 id ⇒ `null`，不猜）。
 * main 的账单富化与 renderer 的文案/回执共用这一份，不两边各写一个正则。
 */
export function memoryIdOfHint(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const s = raw.trim();
  if (!s.startsWith(MEMORY_SOURCE_HINT_PREFIX)) return null;
  const id = s.slice(MEMORY_SOURCE_HINT_PREFIX.length).trim();
  return id || null;
}
