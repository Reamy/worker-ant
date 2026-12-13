/**
 * 设置面源码合并读取器（zx_20261208_1 rr 重定向专用）。
 *
 * 背景：S1「一屏一事」把 `pages/SettingsPage.tsx`（1956 行单体）拆成
 *   左栏目录 + 单区内容：分区组件下沉 `renderer/src/components/settings/*`，
 *   设置项词表下沉 `lib/settings-options.ts`，分区目录下沉 `lib/settingsNav.ts`，
 *   席位/用量视图下沉 `lib/seat-view.ts`。
 *   于是大量历史 rr「设置页含字面量 X」的断言仍读旧 `SettingsPage.tsx` 就抓不到——
 *   但 X 并没消失，只是搬到了设置面的其它文件。
 *
 * 本读取器把整个**设置面**拼成一份文本，供 rr 断言在"设置面"范围内找字面量——
 *   既覆盖搬走的部分，也保留仍在 SettingsPage 的部分；**不删断言、不放宽判据**。
 *   注意：它只扩"读哪些文件"，不改断言本身；"必须不含"类断言仍应读窄目标。
 */
import * as fs from 'node:fs';
import * as path from 'node:path';

/** 设置面的固定文件（相对 renderer/src）。 */
const FIXED = [
  'pages/SettingsPage.tsx',
  'lib/settingsNav.ts',
  'lib/settings-options.ts',
  'lib/seat-view.ts',
];

/** components/settings/ 下的分区组件目录（相对 renderer/src）。 */
const COMPONENTS_DIR = 'components/settings';

/** 返回"设置面"所有源文件的相对路径（相对 renderer/src），已过滤不存在的。 */
export function settingsSourceFiles(ROOT: string): string[] {
  const base = path.join(ROOT, 'apps/worker-ant-desktop/renderer/src');
  const out: string[] = FIXED.filter((f) => fs.existsSync(path.join(base, f)));
  const dir = path.join(base, COMPONENTS_DIR);
  if (fs.existsSync(dir)) {
    for (const f of fs.readdirSync(dir).sort()) {
      if (f.endsWith('.ts') || f.endsWith('.tsx')) out.push(`${COMPONENTS_DIR}/${f}`);
    }
  }
  return out;
}

/** 把"设置面"所有源文件拼成一份文本（`\n` 连接）。 */
export function readSettingsSource(ROOT: string): string {
  const base = path.join(ROOT, 'apps/worker-ant-desktop/renderer/src');
  return settingsSourceFiles(ROOT)
    .map((f) => {
      try {
        return fs.readFileSync(path.join(base, f), 'utf-8');
      } catch {
        return '';
      }
    })
    .join('\n');
}
