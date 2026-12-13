import fs from 'node:fs';
import path from 'node:path';
import type { RrHarness } from '../rr_zx_20261206_1.js';
import { stripKeepingLines } from '../lib/rr-pins.js';
// 直引生产实现：被删/改名即编译期失败（承本仓"直引真源"纪律）。
import {
  freshnessText,
  mergeConflictNotes,
} from '../../apps/worker-ant-desktop/renderer/src/lib/memory-freshness.js';

/** S14「新鲜度 / 来源 / 冲突合题」：文案纯函数 + 组件接线。 */
export function runS14(h: RrHarness): void {
  console.log('\n=== S14 记忆新鲜度 / 冲突合题 ===');

  // ── 1. 有完整数据：年龄 / 半衰期 / 百分比一句话 ─────────────────────────────
  h.eq(
    freshnessText({ age_days: 3, half_life_days: 14, freshness_pct: 87 }),
    '新鲜 87%（3 天 / 半衰期 14 天）',
    '完整三件 ⇒ 新鲜度一句（年龄/半衰期/百分比）',
  );
  h.eq(
    freshnessText({ age_days: 0, half_life_days: 30, freshness_pct: 100 }),
    '新鲜 100%（0 天 / 半衰期 30 天）',
    '刚发生（0 天）也如实显示 100%',
  );
  h.eq(
    freshnessText({ age_days: 2, half_life_days: 3.5, freshness_pct: 67 }),
    '新鲜 67%（2 天 / 半衰期 3.5 天）',
    '半衰期可带一位小数（episodic × 负效价）',
  );

  // ── 2. 缺数据：一律「新鲜度未采集」，不补默认值 ─────────────────────────────
  h.eq(freshnessText({}), '新鲜度未采集', '空对象 ⇒ 未采集');
  h.eq(freshnessText(null), '新鲜度未采集', 'null 条目 ⇒ 未采集');
  h.eq(freshnessText({ age_days: 3 }), '新鲜度未采集', '只有年龄、缺半衰期/百分比 ⇒ 未采集');
  h.eq(freshnessText({ age_days: 3, half_life_days: 0, freshness_pct: 10 }), '新鲜度未采集', '半衰期 ≤ 0 ⇒ 仍不报数字');
  h.eq(freshnessText({ age_days: 'x', half_life_days: 14, freshness_pct: 50 }), '新鲜度未采集', '非数年龄 ⇒ 未采集');

  // ── 3. 冲突对：两端都在账单 ⇒ 双方各一行「冲突：与短id并列」+「采用：较新」 ───
  const pair = [
    { source_hint: 'memory:aaaa1111', age_days: 2, half_life_days: 14, freshness_pct: 91, conflict_flag: true, conflict_with: 'bbbb2222' },
    { source_hint: 'memory:bbbb2222', age_days: 5, half_life_days: 14, freshness_pct: 78, conflict_flag: true, conflict_with: 'aaaa1111' },
  ];
  const notes = mergeConflictNotes(pair);
  h.ok(notes.size === 2, '成对冲突 ⇒ 两条各一份备注', String(notes.size));
  h.eq(notes.get('aaaa1111')?.conflict, '冲突：与 bbbb2222 并列', 'A 侧冲突行指向对端短 id');
  h.eq(notes.get('bbbb2222')?.conflict, '冲突：与 aaaa1111 并列', 'B 侧冲突行指向对端短 id');
  h.eq(notes.get('aaaa1111')?.adopt, '采用：较新的一条（差 3 天）', '两端有年龄 ⇒ 采用理由用可得事实（差 3 天）');
  h.eq(notes.get('bbbb2222')?.adopt, notes.get('aaaa1111')?.adopt, '同一对采用理由一致');

  // ── 4. 一端缺年龄 / 对端不在账单 / 非 memory 句柄 ⇒ 不编 ────────────────────
  const halfKnown = mergeConflictNotes([
    { source_hint: 'memory:x1', age_days: 2, conflict_flag: true, conflict_with: 'x2' },
    { source_hint: 'memory:x2', conflict_flag: true, conflict_with: 'x1' },
  ]);
  h.eq(halfKnown.get('x1')?.adopt, '采用：未采集', '一端缺年龄 ⇒ 采用：未采集（不说较新）');

  const lonely = mergeConflictNotes([
    { source_hint: 'memory:only', age_days: 1, conflict_flag: true, conflict_with: 'missing' },
  ]);
  h.ok(lonely.size === 0, '对端不在本账单 ⇒ 不并列（不拿看不见的对方编冲突）', String(lonely.size));

  const nonMemory = mergeConflictNotes([
    { source_hint: 'section:项目画像', age_days: 1, conflict_flag: true, conflict_with: 'x' },
  ]);
  h.ok(nonMemory.size === 0, '非 memory 句柄 ⇒ 不参与冲突并列', String(nonMemory.size));

  // ── 5. 源码接线（先剥注释，按语句形状而非行号） ────────────────────────────
  const libPath = path.join(h.root, h.A, 'renderer/src/lib/memory-freshness.ts');
  const compPath = path.join(h.root, h.A, 'renderer/src/components/task/TaskInjectionBillCard.tsx');
  const libCode = stripKeepingLines(fs.readFileSync(libPath, 'utf-8')).join('\n');
  h.ok(libCode.includes('新鲜度未采集'), '未采集文案只在纯函数真源里出现');
  h.ok(libCode.includes('采用：'), '采用理由文案在纯函数真源里');
  h.ok(libCode.includes('冲突：与'), '冲突并列文案在纯函数真源里');

  const compCode = stripKeepingLines(fs.readFileSync(compPath, 'utf-8')).join('\n');
  h.ok(compCode.includes('memory-freshness'), '账单卡从 memory-freshness 引入文案判据');
  h.ok(compCode.includes('freshnessText('), '每条行渲染新鲜度（调唯一纯函数）');
  h.ok(compCode.includes('mergeConflictNotes'), '冲突备注经唯一纯函数（不在 JSX 里另判）');
  h.ok(compCode.includes('memoryIdOfHint'), '记忆 id 取句柄真源（不手抄 memory: 正则）');
  h.ok(compCode.includes('describeHandleRetrieval'), '来源句柄仍复用 CtxHandleCell（诚实纪律不退化）');
  h.ok(compCode.includes('"why"') || compCode.includes('whyText'), 'why 升为副标一行');
}
