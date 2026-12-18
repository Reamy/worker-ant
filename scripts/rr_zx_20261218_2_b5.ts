/**
 * zx_20261218_2 B5 受控回归：形态正则、工具面摩擦出路、ANS 告警降噪与 read_file 行数口径
 * （M-09、M-10、M-11、M-12、M-20、M-21）。
 *
 * 覆盖：
 *   A M-09 形态正则：S1 形实施题面（方案正文含「注册未传…服务会话提示」）不再判 configuration；
 *     真「启动 ANS 服务 / 注册 MCP Server / 注册 ANS」仍判 configuration。
 *   B M-10 提交闸文案：`git_commit_needs_pathspec` 仍拒 + 两步模板与可行动指引在位。
 *   C M-11 execute_command 管道拒绝文案：仍报 illegal_char 且含 bash 单条只读管道出路。
 *   D M-12 bash 白名单拒绝文案：npx/for/true/$() 给出路、原前缀与统一提示常量保留、npx 未入白名单。
 *   E M-20 ANS matcher 回退告警：同组合只 warn 一次、重复降 debug，选型/返回字段不变。
 *   F M-21 read_file 行数口径：末尾换行不另计一行（与 wc -l 对齐），末行换行内容保真，
 *     覆盖记录 totalLines 同口径（真实 agent-executor.ts 标本派生核对）。
 *
 * 纪律：零网络 / 零 electron；不用真实墙钟；断言文案不含失败字形。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { checkBuildPins, stripKeepingLines } from './lib/rr-pins.js';
import {
  classifyArchetypeDetailed,
  classifyArchetypeKeywordDetailed,
} from '../apps/worker-ant-desktop/src/main/core/task-archetype.js';
import {
  COMMIT_TWO_STEP_TEMPLATE,
  gitWriteRefusal,
} from '../apps/worker-ant-desktop/src/main/core/git-write-policy.js';
import {
  SAFE_READONLY_COMMANDS,
  SHELL_UNSUPPORTED_FORMS_HINT,
  paginateReadFile,
  shellRejectAdvice,
  shellRejectPayload,
  validateReadonlyBashCommand,
} from '../apps/worker-ant-desktop/src/main/core/tool-guards.js';
import { readonlyTools } from '../apps/worker-ant-desktop/src/main/core/tools/readonly.js';

let pass = 0;
let fail = 0;
function ok(cond: boolean, label: string, detail?: string): void {
  if (cond) { pass++; console.log(`  ok ${label}${detail ? ` — ${detail}` : ''}`); }
  else { fail++; console.error(`  FAIL ${label}${detail ? ` — ${detail}` : ''}`); }
}
function eq<T>(actual: T, expected: T, label: string): void {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  ok(a === e, label, a === e ? undefined : `actual=${a} expected=${e}`);
}

const ROOT = path.join(__dirname, '..');
const MAIN = 'apps/worker-ant-desktop/src/main/core';
const CODE = (rel: string): string =>
  stripKeepingLines(fs.readFileSync(path.join(ROOT, rel), 'utf-8')).join('\n');
const CWD = '/repo';

function sectionA(): void {
  console.log('\n【A】M-09 形态正则收窄（同句近距）');
  // 真实 S1 方案 §4 摘录（旧 `.*` 命中「注册未传 … 服务会话提示」判 configuration）
  const s1Like = '按所属方案任务的 S1 实施。\n'
    + '实读 `core/task-scheduler.ts` 与 `core/jobs/index.ts` 的 `consolidate-memories` handler'
    + '（注册未传 `orphanGraceMs`），确认三问并在 `plans/improve/zx_20261218_1_S1_核实.md` 落底稿：'
    + '服务会话提示如何呈现；修改调度器并补单测脚本。';
  const OLD_RE = /(启动|注册).*(MCP|服务|Server|ANS)/i;
  const NEW_RE = /(启动|注册)[^\n。；;]{0,12}(MCP|服务|Server|ANS)/i;
  ok(OLD_RE.test(s1Like), 'A1 前提：S1 形题面在旧正则下确实跨句命中');
  ok(!NEW_RE.test(s1Like), 'A2 新正则对同一题面不再命中（同句近距）');
  const neg = classifyArchetypeKeywordDetailed(s1Like);
  eq(neg?.archetype, 'code', 'A3 S1 形题面判 code（不再误判 configuration）');
  eq(classifyArchetypeDetailed(s1Like).archetype, 'code', 'A4 完整判型同样为 code');
  // 正向两只真标本
  ok(NEW_RE.test('启动 ANS 服务') && NEW_RE.test('注册 MCP Server'), 'A5 真形态仍在距内命中（两只标本）');
  eq(classifyArchetypeDetailed('启动 ANS 服务').archetype, 'configuration', 'A6 「启动 ANS 服务」仍判 configuration');
  eq(classifyArchetypeDetailed('注册 MCP Server').archetype, 'configuration', 'A7 「注册 MCP Server」仍判 configuration');
  const regAns = classifyArchetypeKeywordDetailed('注册 ANS');
  eq(regAns?.archetype, 'configuration', 'A8 「注册 ANS」仍判 configuration');
  eq(regAns?.reason, '服务启动注册', 'A9 「注册 ANS」命中的正是服务启动注册规则');
  // 形态规则本体已收窄（静态）
  const src = CODE(`${MAIN}/task-archetype.ts`);
  ok(src.includes('/(启动|注册)[^\\n。；;]{0,12}(MCP|服务|Server|ANS)/i'), 'A10 源码规则已收窄为同句近距');
}

function sectionB(): void {
  console.log('\n【B】M-10 提交闸文案补可行动指引');
  const sub = { isSubtask: true };
  const bare = gitWriteRefusal('git commit -m "x"', sub);
  eq(bare?.deny_kind, 'git_commit_needs_pathspec', 'B1 子任务裸 commit 仍拒（判据未放宽）');
  ok(!!bare && bare.error.includes(COMMIT_TWO_STEP_TEMPLATE), 'B2 error 仍含两步模板（同一真源常量）');
  ok(!!bare && bare.error.includes('被拒命令缺') && bare.error.includes('`-- <文件…>`'),
    'B3 error 指明被拒命令缺 `-- <文件…>` 路径限定');
  ok(!!bare && bare.error.includes('按上面的两步模板重试'), 'B4 error 给出下一步重试指引');
  ok(!!bare && bare.hint.includes(COMMIT_TWO_STEP_TEMPLATE) && bare.hint.includes('被拒命令缺'),
    'B5 hint 同步含两步模板与指引');
  const combo = gitWriteRefusal('git add a.ts && git commit -m "x"', sub);
  eq(combo?.deny_kind, 'git_commit_needs_pathspec', 'B6 add+commit 组合仍拒');
  ok(!!combo && combo.error.includes('不能组合') && combo.error.includes(COMMIT_TWO_STEP_TEMPLATE)
    && combo.error.includes('`-- <文件…>`'), 'B7 组合拒因保留组合说明、两步模板与路径限定指引');
  ok(gitWriteRefusal('git commit -m "x" -- a.ts', sub) === null, 'B8 路径限定 commit 仍放行（两侧标本）');
  ok(gitWriteRefusal('git commit -m "x"', { isSubtask: false }) === null, 'B9 root 裸 commit 仍放行（旧路径不变）');
}

function sectionC(): void {
  console.log('\n【C】M-11 execute_command 管道拒绝文案在位');
  const v = shellRejectPayload('npx tsx scripts/x.ts 2>&1 | tail -40', 'execute_command', CWD, true);
  eq(v?.deny_kind, 'illegal_char', 'C1 execute_command 管道仍按 illegal_char 拒');
  const msg = String(v?.error ?? '');
  ok(msg.includes('管道符「|」'), 'C2 文案点名被拒字符是管道符');
  ok(msg.includes('输出已自动截断') && msg.includes('通常无需 `| tail`'), 'C3 撤掉接 tail 的动机');
  ok(msg.includes('确需管道请在 `bash` 里跑单条只读管道'), 'C4 给出 bash 单条只读管道的真出路');
  ok(msg.includes(SHELL_UNSUPPORTED_FORMS_HINT), 'C5 仍附统一不支持形态提示');
  const adv = shellRejectAdvice('|', 'execute_command', CWD);
  ok(adv.includes('确需管道请在 `bash` 里跑'), 'C6 advice 同源给出 bash 出路');
}

function sectionD(): void {
  console.log('\n【D】M-12 bash 白名单拒绝文案补出路（不加 npx）');
  ok(!SAFE_READONLY_COMMANDS.has('npx'), 'D1 npx 未加入只读白名单（白名单面未扩大）');
  const prefix = (name: string) => `${name} 不在只读白名单。特权命令(安装依赖/启动服务)请用 ask_user→run_privileged。`;

  const npx = validateReadonlyBashCommand('npx tsx scripts/x.ts');
  ok(!npx.ok, 'D2 npx 仍被 bash 拒（判据未放宽）');
  const npxMsg = String((npx as { payload?: { error?: string; deny_kind?: string } }).payload?.error ?? '');
  eq((npx as { payload?: { deny_kind?: string } }).payload?.deny_kind, 'not_in_whitelist', 'D3 npx 仍记 not_in_whitelist');
  ok(npxMsg.startsWith(prefix('npx')), 'D4 npx 原句前缀保留');
  ok(npxMsg.includes('apps/worker-ant-desktop/node_modules/.bin/') && npxMsg.includes('execute_command')
    && npxMsg.includes('pnpm exec'), 'D5 npx 给出 .bin/<tool> / execute_command / pnpm exec 出路');
  ok(npxMsg.includes(SHELL_UNSUPPORTED_FORMS_HINT), 'D6 npx 仍含统一不支持形态提示');

  const loop = validateReadonlyBashCommand('for c in a b; do echo $c; done', { allowMultiSegment: true });
  ok(!loop.ok, 'D7 for 循环仍被 bash 拒（多段逐段检查）');
  const loopMsg = String((loop as { payload?: { error?: string } }).payload?.error ?? '');
  ok(loopMsg.startsWith(prefix('for')), 'D8 for 原句前缀保留');
  ok(loopMsg.includes('execute_command') && loopMsg.includes('拆成单条'), 'D9 for 给出 execute_command 或拆单条出路');
  ok(loopMsg.includes(SHELL_UNSUPPORTED_FORMS_HINT), 'D10 for 仍含统一不支持形态提示');

  const trueSeg = validateReadonlyBashCommand('echo ok || true', { allowMultiSegment: true });
  ok(!trueSeg.ok, 'D11 复合 shell 的 true 段仍被拒');
  const trueMsg = String((trueSeg as { payload?: { error?: string } }).payload?.error ?? '');
  ok(trueMsg.startsWith(prefix('true')), 'D12 true 原句前缀保留');
  ok(trueMsg.includes('execute_command') && trueMsg.includes('拆成单条'), 'D13 复合 shell 给出 execute_command 或拆单条出路');

  const sub = validateReadonlyBashCommand('echo $(grep -o x f)');
  ok(!sub.ok, 'D14 $() 命令替换仍被拒');
  const subMsg = String((sub as { payload?: { error?: string } }).payload?.error ?? '');
  ok(subMsg.startsWith('命令替换 $()/${} 禁止执行。'), 'D15 $() 保留原句前缀');
  ok(subMsg.includes('拆成单条') && subMsg.includes('execute_command'), 'D16 $() 给出先算内层/拆单条或 execute_command 出路');
  ok(subMsg.includes(SHELL_UNSUPPORTED_FORMS_HINT), 'D17 $() 仍含统一不支持形态提示');

  // 既有测试入口提示不被挤掉
  const vit = validateReadonlyBashCommand('vitest run');
  const vitMsg = String((vit as { payload?: { error?: string } }).payload?.error ?? '');
  ok(vitMsg.startsWith(prefix('vitest')) && vitMsg.includes('跑测试请改用 execute_command'),
    'D18 vitest 既有提示仍在（不回归）');
  const curl = validateReadonlyBashCommand('curl https://x');
  const curlMsg = String((curl as { payload?: { error?: string } }).payload?.error ?? '');
  ok(curlMsg.startsWith(prefix('curl')) && curlMsg.includes(SHELL_UNSUPPORTED_FORMS_HINT),
    'D19 curl 前缀与统一提示仍在（不回归）');
}

function sectionE(): void {
  console.log('\n【E】M-20 ANS matcher 回退告警降噪');
  const src = CODE('apps/ans-server/src/services/resource-matcher.ts');
  ok(src.includes('const capabilityFallbackWarned = new Set<string>()'), 'E1 去重表存在（同组合只报一次）');
  ok(/const warnKey = `\$\{uniqueCaps\(req\.excludeCapabilities!\)\.sort\(\)\.join\(','\)\}=>\$\{relaxed\.primary\.id\}`/.test(src),
    'E2 去重键由排除能力集 + 选中端点派生');
  ok(/if \(!capabilityFallbackWarned\.has\(warnKey\)\)\s*\{[\s\S]{0,240}?capabilityFallbackWarned\.add\(warnKey\);[\s\S]{0,120}?logger\.warn\(/.test(src),
    'E3 首次命中：登记后发 warn');
  ok(/\}\s*else\s*\{[\s\S]{0,200}?logger\.debug\([\s\S]{0,160}?deduped: true/.test(src),
    'E4 重复命中：降为 debug（不刷 warn）');
  ok(src.includes('放宽排除回退选型（capabilityFallback=exclude）'), 'E5 原告警文案保留（首次仍可读）');
  ok(src.includes('capabilityFallback: \'exclude\''), 'E6 返回标记 capabilityFallback=exclude 不变（选型行为未改）');
  ok(src.includes('req.allowExcludeFallback !== false'), 'E7 回退开关判据不变');
}

async function sectionF(): Promise<void> {
  console.log('\n【F】M-21 read_file 行数口径与 wc -l 对齐');
  const trailing = 'L1\nL2\nL3\n';
  const p1 = paginateReadFile(trailing);
  eq(p1.totalLines, 3, 'F1 以换行结尾的文件共 3 行（旧口径会报 4 行）');
  eq(p1.text, trailing, 'F2 原文逐字保真（末尾换行仍在）');
  eq([p1.startLine, p1.endLine, p1.truncated, p1.nextOffset], [1, 3, false, null], 'F3 整读首尾行号与截断标记正确');

  const p2 = paginateReadFile('a\nb');
  eq([p2.totalLines, p2.text], [2, 'a\nb'], 'F4 无末尾换行的两行文件仍为 2 行');

  const p3 = paginateReadFile('');
  eq([p3.totalLines, p3.text, p3.startLine, p3.endLine], [0, '', 0, 0], 'F5 空文件 0 行、空文本（不虚报 1 行）');

  // 真实标本：agent-executor.ts（旧口径 3999 vs wc -l 3998）
  const aeSrc = fs.readFileSync(path.join(ROOT, `${MAIN}/agent-executor.ts`), 'utf-8');
  const wcL = (aeSrc.match(/\n/g) ?? []).length;
  const expected = aeSrc.endsWith('\n') ? wcL : wcL + 1;
  const aePage = paginateReadFile(aeSrc);
  eq(aePage.totalLines, expected,
    `F6 agent-executor.ts 总行数口径与 wc -l 一致（endsWithNL=${aeSrc.endsWith('\n')} wcL=${wcL}）`);

  // 端到端：readonlyTools.read_file 的覆盖表 totalLines 同口径（部分读 → 续读补齐后出截断册）
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'rr-zx12182-b5-'));
  try {
    const file = path.join(work, 'five.txt');
    fs.writeFileSync(file, 'L1\nL2\nL3\nL4\nL5\n', 'utf-8');
    const readFiles = new Set<string>();
    const truncatedReads = new Set<string>();
    const readCoverage = new Map<string, { totalLines: number; ranges: Array<[number, number]> }>();
    const tools = readonlyTools({
      ctx: {}, db: {}, taskId: 't', projectId: 'p', workingDir: work,
      readFiles, truncatedReads, readCoverage,
    } as never) as unknown as {
      read_file: { execute: (a: { filePath: string; offset?: number; limit?: number }) => Promise<string> };
    };
    const resolved = path.resolve(file);
    const r1 = await tools.read_file.execute({ filePath: file, offset: 0, limit: 2 });
    ok(r1.includes('文件共 5 行'), 'F7 部分读回话报「文件共 5 行」（与 wc -l=5 一致）', r1.slice(-110));
    eq(readCoverage.get(resolved), { totalLines: 5, ranges: [[1, 2]] }, 'F8 覆盖表 totalLines=5、区间 1-2');
    ok(truncatedReads.has(resolved), 'F9 部分读仍入截断册');
    const r2 = await tools.read_file.execute({ filePath: file, offset: 2 });
    ok(r2 === 'L3\nL4\nL5\n', 'F10 续读返回余下三行并保真末尾换行');
    eq(readCoverage.get(resolved), { totalLines: 5, ranges: [[1, 5]] }, 'F11 续读补齐覆盖 1-5');
    ok(!truncatedReads.has(resolved), 'F12 全覆盖后出截断册（口径一致，不误留）');
  } finally {
    fs.rmSync(work, { recursive: true, force: true });
  }

  const tg = CODE(`${MAIN}/tool-guards.ts`);
  ok(tg.includes('const trailingNewline = full.endsWith(\'\\n\')') && tg.includes('rawLines.slice(0, -1)'),
    'F13 行数归一实现在 paginateReadFile（单处真源）');
  ok(!/const lines = full\.split\('\\n'\);\s*const totalLines = lines\.length;/.test(tg),
    'F14 反证：旧「末尾空段算一行」的写法已移除');
}

async function main(): Promise<void> {
  console.log('== zx_20261218_2 B5: 形态正则/工具面出路/ANS 降噪/行数口径 ==');
  checkBuildPins(ok);
  sectionA();
  sectionB();
  sectionC();
  sectionD();
  sectionE();
  await sectionF();
  console.log(`\n[rr_zx_20261218_2_b5] ${pass} passed, ${fail} failed`);
  if (fail > 0) process.exit(1);
}

void main();
