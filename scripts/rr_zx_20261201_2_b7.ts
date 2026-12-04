/**
 * zx_20261201_2 B7 受控回归——附件只读审计：计数/引用/孤儿，且**不删除任何文件**。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { auditAttachments } from '../apps/worker-ant-desktop/src/main/core/attachment-audit.js';

let pass = 0;
let fail = 0;
function ok(cond: boolean, label: string, detail?: string): void {
  if (cond) { pass++; console.log(`  PASS ${label}${detail ? ` — ${detail}` : ''}`); }
  else { fail++; console.error(`  FAIL ${label}${detail ? ` — ${detail}` : ''}`); }
}

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'wa-attach-audit-'));
try {
  const day = path.join(root, '20261201');
  fs.mkdirSync(day, { recursive: true });
  const a = path.join(day, 'a.png'); fs.writeFileSync(a, 'aaaa');
  const b = path.join(day, 'b.txt'); fs.writeFileSync(b, 'bbbbbb');
  const c = path.join(day, 'c.bin'); fs.writeFileSync(c, 'cc');

  const audit = auditAttachments({ dir: root, referenced: new Set([a, b]) });
  ok(audit.totalFiles === 3, '总件数 3', String(audit.totalFiles));
  ok(audit.totalBytes === 12, '总字节 12', String(audit.totalBytes));
  ok(audit.referenced === 2, '被引用 2', String(audit.referenced));
  ok(audit.orphan === 1, '孤儿 1', String(audit.orphan));
  ok(audit.byDay.length === 1 && audit.byDay[0]!.date === '20261201', '按日聚合');
  // 只读：文件仍在。
  ok(fs.existsSync(a) && fs.existsSync(b) && fs.existsSync(c), '审计不删除文件');
} finally {
  fs.rmSync(root, { recursive: true, force: true });
}

const ROOT = path.join(__dirname, '..');
const ops = fs.readFileSync(path.join(ROOT, 'apps/worker-ant-desktop/src/main/core/ops-overview.ts'), 'utf8');
ok(ops.includes('attachments'), '运维概览接线 attachments 块');
const page = fs.readFileSync(path.join(ROOT, 'apps/worker-ant-desktop/renderer/src/pages/OpsPage.tsx'), 'utf8');
ok(page.includes('附件'), '运维页展示附件块');

console.log(`\n[rr_zx_20261201_2_b7] ${pass} passed, ${fail} failed`);
if (fail > 0) process.exit(1);
