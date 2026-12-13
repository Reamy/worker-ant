/**
 * zx_20261211_5 S5 复跑 —— IM 推送与回执「一屏可答」。
 *
 * 判据（承方案 §5 S5 · 与 S1 走查基线同口径）：
 *   E-1 出站三件套拼装唯一：全仓 `src/main` 内 `buildOutboundEnvelope` 定义点 = 1（调用点不限）。
 *   E-2 每条任务相关消息必含任务名 + 阶段 + 可回复项：按「类」跑 `buildOutboundEnvelope` 真实现，
 *       断言输出含任务名、阶段词、且含「回复」提示（completed/failed/paused/awaiting_input/started/need_confirm）。
 *   E-3 选项可答：≤4 个沿用 options.ts 的 `A / B` 单一形态；>4 个合并为一条汇总并给「回复编号查看更多」出口
 *       （第 5 项不逐字列出）。
 *   E-4 头行去重：正文已自带「任务「…」」头时，不重复补头（「任务「名」」只出现一次）。
 *   E-5 空名如实：taskName 缺失 ⇒ 写「名称未取到」，不编名字。
 *   E-6 长结果不硬截：拼装处不出现 `slice(0` / 截断标记复刻；`fitOutboundText` 定义点仍唯一
 *       （im-text.ts 不被改动，既有口径不回归）。
 *   E-7 接线：`task-notice.ts`（统一发送入口 `pushImNotify` 的文案真源）已 import 并用 `buildOutboundEnvelope`，
 *       且 `TaskNotice` 契约新增 `stage` 字段（供 rr 断言阶段词确由信封三里的一件）。
 *
 * 纪律：断言 label/detail 不含失败字形（run-rr-all 以「✗」计失败记号；本脚本文案均为 PASS/FAIL）。
 */
import fs from 'node:fs';
import path from 'node:path';
import {
  buildOutboundEnvelope,
  renderReplyLine,
  MAX_INLINE_OPTIONS,
  REPLY_MORE_HINT,
  DEFAULT_REPLY_HINT,
} from '../apps/worker-ant-desktop/src/main/core/im/outbound-envelope.js';
import { stripKeepingLines } from './lib/rr-pins.js';

let pass = 0;
let fail = 0;
function ok(cond: boolean, label: string, detail?: string): void {
  if (cond) {
    pass++;
    console.log(`  PASS ${label}${detail ? ` — ${detail}` : ''}`);
  } else {
    fail++;
    console.error(`  FAIL ${label}${detail ? ` — ${detail}` : ''}`);
  }
}

const root = path.join(__dirname, '..');
const ENVELOPE = 'apps/worker-ant-desktop/src/main/core/im/outbound-envelope.ts';
const TASK_NOTICE = 'apps/worker-ant-desktop/src/main/core/task-notice.ts';
const IM_TEXT = 'apps/worker-ant-desktop/src/main/core/im/im-text.ts';
const MAIN_DIR = 'apps/worker-ant-desktop/src/main';

const code = (rel: string): string => fs.readFileSync(path.join(root, rel), 'utf-8');

function walk(dir: string): string[] {
  const out: string[] = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...walk(p));
    else if (e.name.endsWith('.ts')) out.push(p);
  }
  return out;
}

function main(): void {
  console.log('\n【E-1】buildOutboundEnvelope 定义点唯一');
  const defRe = /\b(function|const)\s+buildOutboundEnvelope\b/;
  let defCount = 0;
  const defFiles: string[] = [];
  for (const f of walk(path.join(root, MAIN_DIR))) {
    const src = fs.readFileSync(f, 'utf-8');
    for (const line of src.split('\n')) {
      if (defRe.test(line)) { defCount++; defFiles.push(path.relative(root, f)); }
    }
  }
  ok(defCount === 1, 'E-1a 全仓 src/main 定义点 = 1', `count=${defCount} files=${defFiles.join(',')}`);

  console.log('\n【E-2】每类任务相关消息含任务名 + 阶段 + 可回复提示');
  const kinds: ReadonlyArray<{ label: string; taskName: string; stage: string; body?: string; options?: string[] }> = [
    { label: 'completed', taskName: '写周报', stage: '已完成', body: '做了什么：- 生成 3 页周报', options: [] },
    { label: 'failed', taskName: '写周报', stage: '失败', body: '失败原因：网络超时', options: ['重试', '放弃'] },
    { label: 'paused', taskName: '写周报', stage: '已暂停', body: '等待你对账确认', options: ['继续', '停止'] },
    { label: 'awaiting_input', taskName: '写周报', stage: '已暂停', body: '请选下一步', options: ['发布', '仅保存', '再改一版'] },
    { label: 'started', taskName: '写周报', stage: '已开跑', body: '', options: [] },
    { label: 'need_confirm', taskName: '写周报', stage: '需你确认', body: '请确认是否继续', options: ['继续', '取消'] },
  ];
  for (const k of kinds) {
    const msg = buildOutboundEnvelope(k);
    ok(msg.includes(k.taskName), `E-2a ${k.label} 含任务名`, msg);
    ok(msg.includes(k.stage), `E-2b ${k.label} 含阶段词`, msg);
    ok(msg.includes('回复'), `E-2c ${k.label} 含可回复提示`, msg);
  }

  console.log('\n【E-3】选项可答：≤4 逐字 / >4 合并 + 回复编号查看更多');
  const few = buildOutboundEnvelope({ taskName: '选方案', stage: '需你确认', body: '', options: ['A', 'B'] });
  ok(few.includes('回复 A / B'), 'E-3a ≤4 逐字沿用 A / B 形态', few);
  ok(!few.includes(REPLY_MORE_HINT), 'E-3b ≤4 不出「回复编号查看更多」出口');
  const many = buildOutboundEnvelope({ taskName: '选方案', stage: '需你确认', body: '', options: ['A', 'B', 'C', 'D', 'E'] });
  ok(many.includes(REPLY_MORE_HINT), 'E-3c >4 给「回复编号查看更多」出口', many);
  ok(many.includes('5 个选项'), 'E-3d >4 汇总里如实报选项总数');
  ok(!many.includes('E。') && !many.includes('E」') && !many.includes('E；') && !many.includes('E '), 'E-3e >4 不逐字列出第 5 项', many);
  const laz = renderReplyLine([]);
  ok(laz === DEFAULT_REPLY_HINT, 'E-3f 无选项无出口时给兜底「回复…」出口', laz);

  console.log('\n【E-4】头行去重 + 空名如实');
  const headed = buildOutboundEnvelope({ taskName: '写周报', stage: '已完成', body: '任务「写周报」已完成。', options: [] });
  ok((headed.match(/任务「写周报」/g) || []).length === 1, 'E-4a 正文自带任务头时不重复补头');
  const noName = buildOutboundEnvelope({ taskName: '', stage: '已完成', body: '', options: [] });
  ok(noName.includes('名称未取到'), 'E-4b 空任务名如实写「名称未取到」', noName);

  console.log('\n【E-6】长结果不硬截 + fitOutboundText 口径不回归');
  const envSrc = code(ENVELOPE);
  // 只拦「代码」里对正文作硬截断的复刻（剥注释后查截断函数/标记定义）；`slice(0, MAX_INLINE_OPTIONS)`（变量、只合并选项预览）不算。
  const envCode = stripKeepingLines(envSrc).join('\n');
  const reTruncFn = /\b(function|const)\s+(clipWithNotice|overlongKeptNotice|fitOutboundText)\b/;
  ok(!reTruncFn.test(envCode) && !envCode.includes('TRUNCATION_MARKER'), 'E-6a 拼装处不另写截断函数/标记（硬截仍归 im-text.ts 一处）');
  const imTextSrc = code(IM_TEXT);
  const fitCount = (imTextSrc.match(/\b(function|const)\s+fitOutboundText\b/g) || []).length;
  ok(fitCount === 1, 'E-6b fitOutboundText 定义点仍唯一（im-text.ts 未被改动）', `count=${fitCount}`);
  ok(!/\b(function|const)\s+fitOutboundText\b/.test(envSrc), 'E-6c 拼装处未另立第二处截断发落点');

  console.log('\n【E-7】task-notice 接线：真源已接入信封');
  const tnSrc = code(TASK_NOTICE);
  ok(tnSrc.includes("import { buildOutboundEnvelope } from './im/outbound-envelope.js'"), 'E-7a task-notice 引入信封');
  ok(/buildOutboundEnvelope\(\{/.test(tnSrc), 'E-7b task-notice 用信封拼 IM 单串');
  ok(tnSrc.includes('stage: string;') && tnSrc.includes('stage: word') && tnSrc.includes("stage: '偏离目标'"), 'E-7c TaskNotice 契约新增 stage（阶段词由真源出）');
  ok(envSrc.includes("import { formatOptions } from './options.js'"), 'E-7d 信封沿用 options.ts 的 formatOptions（单一 A/B 形态）');

  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail === 0 ? 0 : 1);
}

main();