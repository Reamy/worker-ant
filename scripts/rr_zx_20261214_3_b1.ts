/**
 * zx_20261214_3 B1 受控回归 —— M6 / M7 / M9。
 *
 * 钉住三件事：
 *   M6 选项协议：全角「｜」/分号/换行/带标号行内分隔均拆条；字符串/数组两侧共用
 *      `parseToolOptionsInput`；旧逗号分隔 `'是,否'` 不退化；正文逗号不误拆；
 *      `control.ts` 不再裸 `split(',')` 且 schema 接受 string|string[]。
 *   M7 回复去重：`persistTurnMessage` 跳过尾部 `role='system'` 提示行后仍判重；
 *      隔 assistant 行不误吞；`[系统恢复]` 清理仍在。
 *   M9 段数上限：`bash` 与 `execute_command` 两路同 kind（segment_limit）同文案，
 *      含段数/分隔符/上限/可执行指引；8 段仍放行。
 *
 * 纪律：零网络 / 零 electron / 零 better-sqlite3（`node:sqlite` 自建最小 DDL）。
 */
import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';
import { stripKeepingLines } from './lib/rr-pins.js';
import {
  normalizeOptionItems,
  expandSingleCombinedOption,
  parseOptions,
  parseToolOptionsInput,
} from '../apps/worker-ant-desktop/src/main/core/im/options.js';
import { persistTurnMessage, type PauseDb } from '../apps/worker-ant-desktop/src/main/core/pause-settlement.js';
import {
  validateReadonlyBashCommand,
  evaluateMultiSegment,
  MAX_SHELL_SEGMENTS,
} from '../apps/worker-ant-desktop/src/main/core/tool-guards.js';
import { PITFALL_LABEL, PITFALL_ADVICE } from '../apps/worker-ant-desktop/src/main/core/project-experience-labels.js';

import { installTaskDetailSourceRedirect } from './lib/task-detail-src.js';
installTaskDetailSourceRedirect();

const ROOT = path.join(__dirname, '..');
const A = 'apps/worker-ant-desktop';

let pass = 0;
let fail = 0;
function ok(cond: boolean, label: string, detail?: string): void {
  if (cond) { pass++; console.log(`  PASS ${label}${detail ? ` — ${detail}` : ''}`); }
  else { fail++; console.error(`  FAIL ${label}${detail ? ` — ${detail}` : ''}`); }
}
function eq(actual: unknown, expected: unknown, label: string): void {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  ok(a === e, label, a === e ? '' : `actual=${a} expected=${e}`);
}

function readCode(rel: string): string {
  return stripKeepingLines(fs.readFileSync(path.join(ROOT, rel), 'utf-8')).join('\n');
}

function fixtureDb(): DatabaseSync {
  const d = new DatabaseSync(':memory:');
  d.exec(`
    CREATE TABLE wa_task_conversations (
      id TEXT PRIMARY KEY,
      task_id TEXT NOT NULL,
      role TEXT NOT NULL,
      content TEXT DEFAULT '',
      token_count INTEGER DEFAULT 0,
      created_at TEXT
    );
  `);
  return d;
}

function insConv(d: DatabaseSync, id: string, taskId: string, role: string, content: string): void {
  d.prepare(
    "INSERT INTO wa_task_conversations (id, task_id, role, content, token_count, created_at) VALUES (?, ?, ?, ?, 0, datetime('now'))",
  ).run(id, taskId, role, content);
}

function countConv(d: DatabaseSync, taskId: string, role: string, content: string): number {
  return Number((d.prepare(
    'SELECT COUNT(*) AS c FROM wa_task_conversations WHERE task_id = ? AND role = ? AND content = ?',
  ).get(taskId, role, content) as { c: number }).c);
}

function main(): void {
  // ── M6 选项协议 ────────────────────────────────────────────────────────────
  console.log('\n【M6】选项协议：全角｜/分号/换行/共享解析');

  eq(expandSingleCombinedOption(['A. 一｜B. 二｜C. 三｜D. 四']),
    ['A. 一', 'B. 二', 'C. 三', 'D. 四'], 'M6-1 单元素全角｜合并串拆 4 条');
  eq(parseOptions('[选项: A｜B]'), ['A', 'B'], 'M6-2 parseOptions 识别全角｜');
  eq(normalizeOptionItems(['A. 一｜B. 二｜C. 三｜D. 四']).length, 4, 'M6-3 normalizeOptionItems 行内全角｜+标号拆条');
  eq(normalizeOptionItems(['A. 一 | B. 二']), ['A. 一', 'B. 二'], 'M6-3b 行内半角 |+标号拆条');

  // 反证：正文逗号不误拆（既有契约）
  eq(normalizeOptionItems(['A, B / C; D']), ['A, B / C; D'], 'M6-4 反证：普通逗号/斜杠/分号正文仍不拆');
  eq(parseToolOptionsInput('是,否'), ['是', '否'], 'M6-5 旧逗号分隔「是,否」不退化');
  eq(parseToolOptionsInput(['A｜B']), ['A', 'B'], 'M6-6 数组元素全角｜拆成两条');
  eq(parseToolOptionsInput('A｜B｜C'), ['A', 'B', 'C'], 'M6-7 字符串全角｜拆三条');
  eq(parseToolOptionsInput('A. 一\nB. 二'), ['A. 一', 'B. 二'], 'M6-8 字符串换行分隔');
  eq(parseToolOptionsInput(['A. 一\nB. 二']), ['A. 一', 'B. 二'], 'M6-8b 数组元素换行分隔');
  eq(parseToolOptionsInput('批准；不批准'), ['批准', '不批准'], 'M6-9 字符串分号分隔');
  eq(parseToolOptionsInput(undefined), null, 'M6-10 undefined → null');
  eq(parseToolOptionsInput('   '), null, 'M6-11 纯空白字符串 → null');
  eq(parseToolOptionsInput(['', '  ']), null, 'M6-12 纯空白数组 → null');

  // 静态：control.ts 去掉裸 split(',')，四参接受 string|string[]
  const ctl = readCode(`${A}/src/main/core/tools/control.ts`);
  ok(!/args\.options\s*\.split\(\s*','\s*\)/.test(ctl), 'M6-s1 control.ts 不再对 options 裸 split(,)');
  ok(!/\.options[^\n;]{0,80}\.split\(\s*','\s*\)/.test(ctl), 'M6-s2 control.ts 无其它 options 逗号裸拆');
  eq((ctl.match(/parseToolOptionsInput\(args\.options\)/g) || []).length, 2,
    'M6-s3 ask_user 与 escalate_to_human 两处共用 parseToolOptionsInput');
  eq((ctl.match(/options\?: string \| string\[\]/g) || []).length, 2,
    'M6-s4 两工具 execute 入参接受 string|string[]');
  ok((ctl.match(/anyOf:\s*\[\s*\{\s*type: 'string'\s*\},\s*\{\s*type: 'array',\s*items:\s*\{\s*type: 'string'\s*\}\s*\}\s*\]/g) || []).length === 2,
    'M6-s5 两工具 JSON schema 同时允许 string 或 string[]');
  ok(/import\s*\{[^}]*parseToolOptionsInput[^}]*\}\s*from\s*'\.\.\/im\/options\.js'/.test(ctl),
    'M6-s6 parseToolOptionsInput 来自 options.ts 唯一真源');
  ok(ctl.includes('全角｜'), 'M6-s7 工具描述说明全角｜分隔');

  // 渲染侧无需改动：仍走共享 options.ts 解析/拆条
  const page = readCode(`${A}/renderer/src/pages/TaskDetailPage.tsx`);
  ok(page.includes('normalizeOptionItems(expandSingleCombinedOption(') && page.includes('parseOptions('),
    'M6-s8 renderer 继续经共享 normalize/expand/parseOptions 取数（无需改渲染层）');

  // ── M7 回复去重 ────────────────────────────────────────────────────────────
  console.log('\n【M7】回复去重：跳过尾部 system 提示行');
  const db = fixtureDb();
  const pdb = db as unknown as PauseDb;

  // 正面 0→1：空历史任务落 1 行
  ok(countConv(db, 't0', 'user', '第一条') === 0, 'M7-0a 前置：空历史 user 行数 0');
  persistTurnMessage(pdb, 't0', '第一条');
  eq(countConv(db, 't0', 'user', '第一条'), 1, 'M7-0b 空历史落 1 行（0→1）');

  // 正例：user 回复后夹 system 选型/降级通知，再调 persistTurnMessage 不得重复写
  insConv(db, 'u1', 't1', 'user', 'B. 继续');
  insConv(db, 's1', 't1', 'system', '[选型] 已选择模型 foo');
  insConv(db, 's2', 't1', 'system', '[降级通知] 已自动切换到备用 provider: bar');
  insConv(db, 's3', 't1', 'system', '[选型·指定] 使用项目指定模型 baz');
  persistTurnMessage(pdb, 't1', 'B. 继续');
  eq(countConv(db, 't1', 'user', 'B. 继续'), 1, 'M7-1 隔 system 提示行仍判重（user 行保持 1）');

  // 反例：隔 assistant 行不越过边界，同句仍追加（1→2）
  insConv(db, 'u2', 't2', 'user', 'B. 继续');
  insConv(db, 'a1', 't2', 'assistant', '好的，继续执行');
  persistTurnMessage(pdb, 't2', 'B. 继续');
  eq(countConv(db, 't2', 'user', 'B. 继续'), 2, 'M7-2 隔 assistant 行 ⇒ 同句仍追加（2 行）');

  // 反例：尾部是不同内容的 user 行 ⇒ 是新消息，追加
  insConv(db, 'u3', 't3', 'user', 'A 方案');
  persistTurnMessage(pdb, 't3', 'B 方案');
  eq(countConv(db, 't3', 'user', 'B 方案'), 1, 'M7-3 前一条 user 内容不同 ⇒ 新消息落 1 行（0→1）');

  // [系统恢复] 清理仍在（1→0）
  insConv(db, 'r1', 't4', 'system', '[系统恢复] 旧上下文');
  ok(Number((db.prepare("SELECT COUNT(*) AS c FROM wa_task_conversations WHERE task_id = 't4' AND content LIKE '[系统恢复]%'").get() as { c: number }).c) === 1,
    'M7-4a 前置：[系统恢复] 行数 1');
  persistTurnMessage(pdb, 't4', '正常消息');
  eq(Number((db.prepare("SELECT COUNT(*) AS c FROM wa_task_conversations WHERE task_id = 't4' AND content LIKE '[系统恢复]%'").get() as { c: number }).c),
    0, 'M7-4b [系统恢复] 行被清理（1→0）');

  // 静态：单点真源不再只看 LIMIT 1，且跳过 system、遇非 system 停止
  const ps = readCode(`${A}/src/main/core/pause-settlement.ts`);
  ok(/ORDER BY rowid DESC LIMIT 20/.test(ps), 'M7-s1 persistTurnMessage 取最近 20 行');
  ok(/for \(const row of recent\)\s*\{\s*if \(row\.role === 'system'\) continue;\s*if \(row\.role === 'user' && row\.content === taskMessage\) return;\s*break;\s*\}/.test(ps),
    'M7-s2 跳过 system 行、首个非 system 行裁决、遇非 system 即停');
  ok(!/ORDER BY rowid DESC LIMIT 1'/.test(ps), 'M7-s3 旧 LIMIT 1 单行判据已移除');

  // ── M9 段数上限 ────────────────────────────────────────────────────────────
  console.log('\n【M9】段数上限：两路同 kind/文案 + 可执行指引');
  const nine = Array.from({ length: MAX_SHELL_SEGMENTS + 1 }, () => 'ls').join('; ');
  const eight = Array.from({ length: MAX_SHELL_SEGMENTS }, () => 'ls').join('; ');

  const b9 = validateReadonlyBashCommand(nine, { allowMultiSegment: true });
  const m9 = evaluateMultiSegment(nine, 'execute_command', '/work');
  ok(!b9.ok, 'M9-1 bash 9 段被拒');
  ok(!m9.ok, 'M9-2 execute_command 9 段被拒');

  const bMsg = b9.ok ? '' : String((b9.payload as { error?: string }).error ?? '');
  const mMsg = m9.ok ? '' : m9.advice;
  const mErr = m9.ok ? '' : String((m9.payload as { error?: string }).error ?? '');
  eq(b9.ok ? '' : (b9.payload as { deny_kind?: string }).deny_kind, 'segment_limit', 'M9-3 bash 路径 deny_kind=segment_limit');
  eq(m9.ok ? '' : (m9.payload as { deny_kind?: string }).deny_kind, 'segment_limit', 'M9-4 execute_command 路径 deny_kind=segment_limit');
  ok(b9.ok ? false : (b9.payload as { deny_kind?: string }).deny_kind !== 'illegal_char', 'M9-5 不再误归 illegal_char');
  eq(bMsg, mMsg, 'M9-6 两路径文案逐字一致（同一 builder）');
  eq(mErr, mMsg, 'M9-7 execute_command payload.error 与 advice 同源');
  for (const needle of ['命令共 9 段', '超过单次上限', '8', '&&', '||', ';', '拆成多次单独调用', 'read_file/search_content']) {
    ok(bMsg.includes(needle), `M9-8 文案含「${needle}」`);
  }
  // 8 段仍放行（两侧对照）
  const b8 = validateReadonlyBashCommand(eight, { allowMultiSegment: true });
  const m8 = evaluateMultiSegment(eight, 'execute_command', '/work');
  ok(b8.ok, 'M9-9 bash 8 段仍放行');
  ok(m8.ok, 'M9-10 execute_command 8 段仍放行');

  // 静态：两路径共用同一 builder/kind；shell.ts 原样透传 payload；labels 已登记
  const tg = readCode(`${A}/src/main/core/tool-guards.ts`);
  ok(/export function segmentLimitMessage\(/.test(tg) && /export function segmentLimitPayload\(/.test(tg),
    'M9-s1 共享文案/载荷 builder 已导出');
  eq((tg.match(/segmentLimitPayload\(segments\.length\)/g) || []).length, 2,
    'M9-s2 两条超限路径都调同一个 segmentLimitPayload');
  ok(/deny_kind: 'segment_limit'/.test(tg), 'M9-s3 deny_kind 字面量在 builder 单点定义');
  ok(!/segments\.length > MAX_SHELL_SEGMENTS\)[\s\S]{0,240}?illegal_char/.test(tg),
    'M9-s4 两处超限分支不再写 illegal_char');
  const shell = readCode(`${A}/src/main/core/tools/shell.ts`);
  ok(shell.includes('return JSON.stringify(mv.payload)') && shell.includes('return JSON.stringify(verdict.payload)'),
    'M9-s5 shell.ts 两条拒绝路径原样透传 payload（含 deny_kind）');
  ok(typeof PITFALL_LABEL['segment_limit'] === 'string' && PITFALL_LABEL['segment_limit'].length > 0,
    'M9-s6 PITFALL_LABEL 已登记 segment_limit');
  ok(typeof PITFALL_ADVICE['segment_limit'] === 'string' && PITFALL_ADVICE['segment_limit'].includes('read_file/search_content'),
    'M9-s7 PITFALL_ADVICE 已登记 segment_limit 可执行建议');

  db.close();
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail === 0 ? 0 : 1);
}

main();
