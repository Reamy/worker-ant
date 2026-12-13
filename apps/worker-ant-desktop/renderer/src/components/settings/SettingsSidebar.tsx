/**
 * zx_20261208_1 S1「一屏一事」：设置页**左栏分区目录**。
 *
 * 目录本身不含任何业务知识：分区名/图标/一句说明全部来自 `lib/settingsNav.ts`（唯一真源），
 * 这里只负责「摆出来 + 报点」。因此加一个分区**不需要动本文件**。
 *
 * 两层呈现（米勒 7±2 的两级用法）：
 *   · 一级：六个分区的名字（恒在场）；
 *   · 二级：**当前分区**的区块（≤7），点区块即滚到该卡，并把 `#settings-<区块>` 写进地址栏（深链可贴给别人）。
 * 搜索时（`query` 非空）二级目录按命中收窄——搜索不再「把卡片变没」，而是「告诉你它在哪一区」。
 */
import type { SettingsSection } from '../../lib/settingsNav';

/** 目录里的一格：一个分区 + 该分区当前应显示的区块（搜索时已收窄）。 */
export interface SidebarEntry {
  section: SettingsSection;
  blocks: string[];
}

export default function SettingsSidebar({
  entries,
  activeSectionId,
  activeBlock,
  query,
  blockLabel,
  onPick,
}: {
  entries: SidebarEntry[];
  activeSectionId: string;
  activeBlock: string;
  query: string;
  /** 区块中文名取自 `SETTINGS_BLOCKS`（由调用方传入，避免此处再抄第二份词表）。 */
  blockLabel: (blockId: string) => string;
  /** 选分区 / 选区块：`onPick('service')` 或 `onPick('service', 'ans')`。 */
  onPick: (sectionId: string, blockId?: string) => void;
}) {
  return (
    <nav aria-label="设置分区" className="w-48 shrink-0">
      <ul className="space-y-1">
        {entries.map(({ section, blocks }) => {
          const active = section.id === activeSectionId;
          const Icon = section.icon;
          return (
            <li key={section.id}>
              <button
                type="button"
                onClick={() => onPick(section.id)}
                aria-current={active ? 'page' : undefined}
                data-section={section.id}
                className={`w-full flex items-center gap-2 px-2 py-1.5 rounded-control text-sm text-left transition-colors ${
                  active ? 'bg-accent-soft text-accent font-medium' : 'text-ink-soft hover:bg-paper'
                }`}
              >
                <Icon className="w-3.5 h-3.5 shrink-0" />
                <span className="truncate">{section.label}</span>
              </button>
              {/* 二级：当前分区（或搜索命中）才展开区块，避免目录本身变成一堵墙 */}
              {(active || !!query) && blocks.length > 0 && (
                <ul className="mt-0.5 mb-1 ml-3 pl-2 border-l border-line space-y-0.5">
                  {blocks.map((b) => {
                    const on = active && b === activeBlock;
                    return (
                      <li key={b}>
                        <button
                          type="button"
                          onClick={() => onPick(section.id, b)}
                          data-block={b}
                          aria-current={on ? 'true' : undefined}
                          className={`w-full text-left px-1.5 py-1 rounded text-xs truncate transition-colors ${
                            on ? 'text-accent bg-accent-soft' : 'text-ink-mute hover:text-ink-soft hover:bg-paper'
                          }`}
                        >
                          {blockLabel(b)}
                        </button>
                      </li>
                    );
                  })}
                </ul>
              )}
            </li>
          );
        })}
      </ul>
    </nav>
  );
}
