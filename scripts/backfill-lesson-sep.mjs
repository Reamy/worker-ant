#!/usr/bin/env node
/**
 * zx_20261127_4 B5-c：**岗位经验分隔符回填**（默认 dry-run）。
 *
 * 背景：`positions.ts` 的 `readRetrospectiveLesson()` 曾把分隔符硬编码成 `'；下次怎么做：'`，
 * 而 `lesson` 本身常以「。」收尾 ⇒ 落库后呈现为「…教训**。；**下次怎么做：…」。修复已进 B5-b，
 * 但**存量** `wa_position_lessons.content` 里仍带着旧串。
 *
 * 口径（保守，不碰历史判断）：
 *   · 只改 `status = 'pending'` 的行——已采纳(accepted)/已拒绝(rejected)属历史决定，改文案要另行决策；
 *   · 只替换**那一处硬编码分隔符**：`；下次怎么做：` ⇒ 前文已以句末标点收尾时删「；」，否则换成「。」；
 *   · 其余一字不动（含正文、空白、顺序）。
 *
 * 用法：
 *   node scripts/backfill-lesson-sep.mjs                  # 只报告（默认）
 *   node scripts/backfill-lesson-sep.mjs --apply          # 真写
 *   node scripts/backfill-lesson-sep.mjs --db <path>      # 换库（默认 data/worker-ant-server.db）
 */
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { DatabaseSync } from 'node:sqlite';

const argv = process.argv.slice(2);
const apply = argv.includes('--apply');
const dbIdx = argv.indexOf('--db');
const root = path.join(path.dirname(new URL(import.meta.url).pathname), '..');
const dbPath = dbIdx >= 0 ? argv[dbIdx + 1] : path.join(root, 'data', 'worker-ant-server.db');

const SEP = '；下次怎么做：';
const END_PUNCT = /[。！？；.!?;]$/;

/** 与 `readRetrospectiveLesson` 同一条规矩：前文已有句末标点就不补，否则补「。」。 */
export function fixOne(content) {
  const s = String(content ?? '');
  if (!s.includes(SEP)) return s;
  const parts = s.split(SEP);
  let out = parts[0] ?? '';
  for (let i = 1; i < parts.length; i++) {
    out += (END_PUNCT.test(out) ? '' : '。') + '下次怎么做：' + parts[i];
  }
  return out;
}

function main() {
  if (!fs.existsSync(dbPath)) {
    console.error(`库不存在：${dbPath}`);
    process.exit(2);
  }
  const db = new DatabaseSync(dbPath, { readOnly: !apply });
  const rows = db
    .prepare("SELECT id, content, status FROM wa_position_lessons WHERE status = 'pending' AND content LIKE ?")
    .all(`%${SEP}%`);
  console.log(`库：${dbPath}`);
  console.log(`模式：${apply ? 'APPLY（真写）' : 'dry-run（只报告）'}`);
  console.log(`待改行数：${rows.length}`);
  let changed = 0;
  for (const r of rows) {
    const next = fixOne(r.content);
    if (next === r.content) continue;
    changed++;
    if (!apply) {
      console.log(`\n[${r.id}]`);
      console.log(`  旧：${String(r.content).slice(0, 120)}`);
      console.log(`  新：${String(next).slice(0, 120)}`);
    } else {
      db.prepare('UPDATE wa_position_lessons SET content = ? WHERE id = ? AND status = \'pending\'').run(next, r.id);
    }
  }
  if (apply) console.log(`\n已改写：${changed} 行`);
  else console.log(`\n将会改写：${changed} 行（加 --apply 执行）`);
  db.close();
}

main();
