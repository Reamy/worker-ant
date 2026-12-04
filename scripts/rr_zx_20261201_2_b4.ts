/**
 * zx_20261201_2 B4 受控回归——压缩摘要必须带"任务不变量"块，且可幂等重写。
 */
import fs from 'node:fs';
import path from 'node:path';
import {
  buildTaskInvariantBlock,
  appendTaskInvariant,
} from '../apps/worker-ant-desktop/src/main/core/context-compaction-run.js';

let pass = 0;
let fail = 0;
function ok(cond: boolean, label: string, detail?: string): void {
  if (cond) { pass++; console.log(`  PASS ${label}${detail ? ` — ${detail}` : ''}`); }
  else { fail++; console.error(`  FAIL ${label}${detail ? ` — ${detail}` : ''}`); }
}

const block = buildTaskInvariantBlock({
  goal: '为工蚁形成新的一轮方案',
  acceptance: '只出方案不动代码；3W 齐全；文件落 plans/improve/x.md',
  targetFile: 'plans/improve/x.md',
  status: 'executing',
});
ok(block.includes('任务不变量'), '块带标记');
ok(block.includes('为工蚁形成新的一轮方案'), '块含目标');
ok(block.includes('只出方案不动代码'), '块含验收');
ok(block.includes('plans/improve/x.md'), '块含目标文件');
ok(block.length <= 1000, '块有界', `${block.length} chars`);

const once = appendTaskInvariant('旧摘要', block);
const twice = appendTaskInvariant(once, block);
ok(once.includes('旧摘要') && once.includes('任务不变量'), '首追加保留旧摘要');
ok((twice.match(/\[任务不变量\]/g) || []).length === 1, '重复追加不重复块');

const ROOT = path.join(__dirname, '..');
const src = fs.readFileSync(path.join(ROOT, 'apps/worker-ant-desktop/src/main/core/context-compaction-run.ts'), 'utf8');
ok(src.includes('invariantText'), '压缩提示接线 invariantText');
ok(src.includes('appendTaskInvariant(mergedBase'), '持久化摘要接线 appendTaskInvariant');

console.log(`\n[rr_zx_20261201_2_b4] ${pass} passed, ${fail} failed`);
if (fail > 0) process.exit(1);
