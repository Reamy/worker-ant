/**
 * zx_20261208_1 S1「一屏一事」：右侧**单区外壳**。
 *
 * 职责只有三件，且对六个分区一致：
 *   ① 区名 + 图标（`<h2>`，同时也是 `aria-labelledby` 的目标——一屏只有一个一级标题）；
 *   ② **分区首行的一句说明**（P3「留白」的反向用法：一句说明抵一段说明；六句互不重复，
 *      各自对该区提出唯一主张——罗瑟·瑞夫斯 USP 的界面版）；
 *   ③ 内容容器（`space-y-6`），让各分区只管摆自己的卡，不再各写一遍标题排版。
 *
 * 刻意**不**在这里放折叠/抽屉：一屏一事的前提是「一屏装得下」；装不下就说明该拆分区，而不是加折叠。
 */
import type { ReactNode } from 'react';
import type { SettingsSection } from '../../lib/settingsNav';

export default function SectionShell({ section, children }: { section: SettingsSection; children: ReactNode }) {
  const Icon = section.icon;
  return (
    <section aria-labelledby={`settings-section-${section.id}`} className="min-w-0">
      <header className="mb-4">
        <h2 id={`settings-section-${section.id}`} className="text-lg font-semibold flex items-center gap-2">
          <Icon className="w-4 h-4" />
          {section.label}
        </h2>
        {/* 一句说明：这一区管什么（全页六句，彼此不重复） */}
        <p className="text-xs text-ink-mute mt-1">{section.desc}</p>
      </header>
      <div className="space-y-6">{children}</div>
    </section>
  );
}
