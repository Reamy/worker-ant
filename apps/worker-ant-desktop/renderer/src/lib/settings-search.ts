/**
 * zx_20261208_4 S6「设置可直达」——设置页搜索的**判据层**（纯函数，零 React / 零 IPC / 零 DOM）。
 *
 * 由来：设置页 1956 行单体时代，改一个开关要滚全页；S1（`zx_20261208_1`）已把页面拆成
 * 「左栏分区 + 右侧单区」，并把词表收进 `lib/settingsNav.ts` 的 `SETTINGS_BLOCKS`
 * （区块 **key + 中文名 + 用户会打的词**）。S6 只补**最后一步**：
 *   · 搜索框放页面顶部（贴着页头，不再埋在右栏）；
 *   · 命中项**滚过去并高亮**（`[data-settings-hit="1"]`，见 `index.css`）；
 *   · 查不到时给一句**空态文案**（`SETTINGS_NO_MATCH_TEXT`），不静默。
 *
 * 纪律：
 *   ① **不改设置存储格式**：这里只做「前端过滤」，`SETTINGS_BLOCKS` 是检索用的元数据，
 *      `settings:get/set` 的 key 与默认值一个字都没动（判据 3 的后半句）。
 *   ② 搜索**只收窄目录**，不把卡片「变没」——「搜索说没有」是谎，这条从 S1 起就不破：
 *      空态文案只在「整页一个区块都没命中」时出现。
 *   ③ 中文分词做不到，就按词表里列好的「用户会打的词」比（`blockMatches` 一处判据）。
 */
import {
  SETTINGS_SECTIONS,
  SETTINGS_BLOCKS,
  blockAnchor,
  blockMatches,
  blocksHitIn,
  sectionMatches,
  type SettingsSection,
} from './settingsNav';

/** 无命中时的空态文案（页面直接上屏这一句；单测按**同源常量**断言，不抄字面量）。 */
export const SETTINGS_NO_MATCH_TEXT = '没有匹配的设置项。';

/** 目录里的一格：一个分区 + 该分区当前命中的区块（空查询 = 全量）。 */
export interface SettingsSearchEntry {
  section: SettingsSection;
  blocks: string[];
}

export interface SettingsSearchResult {
  /** 归一后的查询（已 trim；与用户输入只差首尾空白）。 */
  query: string;
  /** 侧栏目录条目（空查询 = 全部分区、全部区块）。 */
  entries: SettingsSearchEntry[];
  /** 命中的区块 id（跨分区，按分区顺序摊平）——页面据此滚动 + 高亮。 */
  hitBlockIds: string[];
  /** 命中的区块锚点 id（`settings-<blockId>`，与 `blockAnchor` 同源）。 */
  hitAnchors: string[];
  /** 是否整页零命中（只有这时才显示空态文案）。 */
  noMatch: boolean;
  /** 空态文案：未命中时为 `SETTINGS_NO_MATCH_TEXT`，否则空串。 */
  emptyText: string;
}

/**
 * 按「key + 中文名 + 检索词」过滤设置项。
 * @param query 用户输入（可为空；首尾空白会被忽略）
 */
export function searchSettings(query: string): SettingsSearchResult {
  const q = (query ?? '').trim();
  const entries: SettingsSearchEntry[] = SETTINGS_SECTIONS.filter((s) => sectionMatches(s, q)).map((s) => ({
    section: s,
    blocks: blocksHitIn(s, q),
  }));
  const hitBlockIds = entries.flatMap((e) => e.blocks);
  const noMatch = q !== '' && entries.length === 0;
  return {
    query: q,
    entries,
    hitBlockIds,
    hitAnchors: hitBlockIds.map((b) => blockAnchor(b)),
    noMatch,
    emptyText: noMatch ? SETTINGS_NO_MATCH_TEXT : '',
  };
}

/** 某一个区块是否命中当前查询（页面高亮判据；与侧栏收窄同一份 `blockMatches`）。 */
export function isSettingsBlockHit(blockId: string, query: string): boolean {
  return blockMatches(blockId, query);
}

/** 区块的中文名（命中提示用；取不到就回原 key，不编中文名）。 */
export function settingsBlockLabel(blockId: string): string {
  return SETTINGS_BLOCKS[blockId]?.label ?? blockId;
}
