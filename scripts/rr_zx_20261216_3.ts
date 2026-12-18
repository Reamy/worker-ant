/**
 * zx_20261216_3 受控回归：定时任务表单可用性优化（优先级中文 / 人话 cron 构建器 / 中文一次性时间 / 三处表单同步）。
 *
 * 全部直跑真实现纯函数 + 静态接线：
 *   P 优先级中文与选项
 *   C cron 反解析 / 构建 / 人话描述（每天、工作日、每周多选、每月多选、自定义兜底）
 *   T 一次性时间中文格式与本地/UTC 换算
 *   S 三处表单（SchedulesPage 新建/编辑、TasksPage 新建/编辑）共用共享组件；无 datetime-local / 裸优先级数字输入
 */
import fs from 'node:fs';
import path from 'node:path';
import { checkBuildPins, stripKeepingLines } from './lib/rr-pins.js';
import {
  TASK_PRIORITY_OPTIONS,
  priorityLabel,
  parseCronForBuilder,
  buildCron,
  describeCron,
  composeLocalDateTimeInput,
  parseLocalDateTimeInput,
  formatChineseDateTime,
  isoToLocalDateTimeInput,
  defaultOnceLocalInput,
  daysInMonth,
  browserTimezone,
  timezoneLabel,
  timezoneOptions,
  formatChineseDateTimeInZone,
} from '../apps/worker-ant-desktop/renderer/src/lib/schedule-form.js';

let pass = 0;
let fail = 0;
function ok(cond: boolean, label: string, detail?: string): void {
  if (cond) { pass++; console.log(`  ok ${label}${detail ? ` — ${detail}` : ''}`); }
  else { fail++; console.error(`  FAIL ${label}${detail ? ` — ${detail}` : ''}`); }
}
function eq(actual: unknown, expect: unknown, label: string): void {
  const a = JSON.stringify(actual); const e = JSON.stringify(expect);
  ok(a === e, label, `${a} vs ${e}`);
}
const ROOT = path.join(__dirname, '..');
const A = 'apps/worker-ant-desktop';
const readCode = (rel: string): string => stripKeepingLines(fs.readFileSync(path.join(ROOT, rel), 'utf-8')).join('\n');
const countOcc = (s: string, needle: string): number => s.split(needle).length - 1;

function groupP(): void {
  console.log('\n【P】优先级中文与任务一致');
  eq(TASK_PRIORITY_OPTIONS.map((o) => o.label), ['普通', '优先', '紧急', '最高'], 'P1 优先级选项与任务表单一致');
  eq([0, 1, 2, 3].map((n) => priorityLabel(n)), ['普通', '优先', '紧急', '最高'], 'P2 数字 → 中文标签');
  ok(priorityLabel(9).includes('自定义'), 'P3 未知值不伪造成已知档（如实自定义）', priorityLabel(9));
}

function groupC(): void {
  console.log('\n【C】cron 人话构建器：反解析 / 构建 / 描述');
  eq(describeCron('0 9 * * *'), '每天 09:00', 'C1 每天');
  eq(describeCron('40 9 * * 1-5'), '工作日（周一至周五）09:40', 'C2 工作日（1-5）');
  eq(describeCron('30 8 * * 1,3,5'), '每周一、周三、周五 08:30', 'C3 每周多选星期（人话）');
  eq(describeCron('0 18 1,15 * *'), '每月1日、15日 18:00', 'C4 每月多选几号（人话）');
  eq(describeCron('*/5 * * * *'), '自定义规则（*/5 * * * *）', 'C5 复杂 cron 原文兜底不丢');
  eq(describeCron(''), '未设置周期规则', 'C6 空 cron 如实说未设置');

  const weekly = parseCronForBuilder('30 8 * * 1,3,5');
  eq([weekly.mode, weekly.hour, weekly.minute, weekly.weekdays], ['weekly', 8, 30, [1, 3, 5]], 'C7 反解析每周多选');
  eq(buildCron(weekly), '30 8 * * 1,3,5', 'C8 每周构建回原 cron');
  const weekday = parseCronForBuilder('0 9 * * 1-5');
  eq([weekday.mode, weekday.hour, weekday.minute], ['weekdays', 9, 0], 'C9 反解析工作日');
  eq(buildCron(weekday), '0 9 * * 1-5', 'C10 工作日构建回 1-5');
  const daily = parseCronForBuilder('40 9 * * *');
  eq([daily.mode, daily.hour, daily.minute], ['daily', 9, 40], 'C11 反解析每天');
  eq(buildCron(daily), '40 9 * * *', 'C12 每天构建回原 cron');
  const monthly = parseCronForBuilder('0 18 1,15 * *');
  eq([monthly.mode, monthly.monthDays], ['monthly', [1, 15]], 'C13 反解析每月多选');
  eq(buildCron(monthly), '0 18 1,15 * *', 'C14 每月构建回原 cron');
  const sunday = parseCronForBuilder('0 9 * * 0');
  eq([sunday.mode, sunday.weekdays], ['weekly', [0]], 'C15 周日 0 规整');
  eq(buildCron(sunday), '0 9 * * 0', 'C16 周日构建回 0');
  const custom = parseCronForBuilder('*/5 * * * *');
  eq([custom.mode, custom.custom], ['custom', '*/5 * * * *'], 'C17 不认识的 cron → custom 保留原文');
  eq(buildCron(custom), '*/5 * * * *', 'C18 custom 原样输出（不丢计划）');
  eq(buildCron({ ...weekly, weekdays: [] }), '30 8 * * 1', 'C19 每周空选兜底周一（不生成空表达式）');
  eq(buildCron({ ...monthly, monthDays: [15, 1, 15] }), '0 18 1,15 * *', 'C20 每月去重并排序');
  eq(describeCron('0 9 * * 0'), '每周日 09:00', 'C21 周日描述中文');
}

function groupT(): void {
  console.log('\n【T】一次性时间中文化');
  eq(composeLocalDateTimeInput({ year: 2026, month: 12, day: 17, hour: 9, minute: 40 }), '2026-12-17T09:40', 'T1 组合本地时间输入');
  eq(formatChineseDateTime('2026-12-17T09:40'), '2026年12月17日 09:40', 'T2 中文日期时间展示');
  eq(formatChineseDateTime(''), '', 'T3 空值回空串');
  eq(parseLocalDateTimeInput('2026-02-30T09:00'), null, 'T4 非法日期拒解析');
  eq(composeLocalDateTimeInput({ year: 2026, month: 2, day: 31, hour: 9, minute: 0 }), '2026-02-28T09:00', 'T5 小月/二月日期越界自动夹紧');
  eq(daysInMonth(2024, 2), 29, 'T6 闰年二月 29 天');
  const iso = '2026-12-17T01:40:00.000Z';
  const d = new Date(iso);
  const pad = (n: number) => String(n).padStart(2, '0');
  const expectedLocal = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
  eq(isoToLocalDateTimeInput(iso), expectedLocal, 'T7 ISO UTC → 本地输入值');
  eq(isoToLocalDateTimeInput('2026-12-17 01:40:00'), isoToLocalDateTimeInput('2026-12-17T01:40:00Z'), 'T8 SQLite 无 Z 的 UTC 裸时间同样按 UTC 处理');
  eq(defaultOnceLocalInput(new Date(2026, 11, 16, 10, 30, 0)), '2026-12-16T11:30', 'T9 默认一次性时间 = 当前 +1 小时整分');
}

function groupZ(): void {
  console.log('\n【Z】时区（用户补充：定时任务缺时区）');
  const local = browserTimezone();
  ok(typeof local === 'string' && local.length > 0, 'Z1 本机时区可取得（非空）', local);
  eq(timezoneLabel('', 'Asia/Shanghai'), '跟随本机时区（Asia/Shanghai）', 'Z2 空时区显示跟随本机（不造假时区）');
  ok(timezoneLabel('Asia/Shanghai', 'Asia/Shanghai').includes('北京时间') && timezoneLabel('Asia/Shanghai', 'Asia/Shanghai').includes('Asia/Shanghai'), 'Z3 常见时区有中文名 + IANA 名');
  const opts = timezoneOptions('Asia/Shanghai');
  ok(opts[0].value === '' && opts.some((o) => o.value === 'Asia/Shanghai') && opts.some((o) => o.value === 'UTC'),
    'Z4 时区下拉：跟随本机 + 常见显式时区（含本机时区/UTC）');
  eq(formatChineseDateTimeInZone(new Date('2026-12-16T01:40:00Z'), 'Asia/Shanghai'), '2026年12月16日 09:40', 'Z5 UTC 01:40 在 Asia/Shanghai 显示 09:40（计算基准正确）');
  eq(formatChineseDateTimeInZone(new Date('2026-12-16T01:40:00Z'), 'UTC'), '2026年12月16日 01:40', 'Z6 UTC 基准显示 01:40');
  let invalidOk = false;
  try { invalidOk = formatChineseDateTimeInZone(new Date('2026-12-16T01:40:00Z'), 'No/Such_Zone').includes('年'); } catch { invalidOk = false; }
  ok(invalidOk, 'Z7 非法时区名不抛错（回退本地格式化）');
}

function groupS(): void {
  console.log('\n【S】三处表单同步接线');
  const page = readCode(`${A}/renderer/src/pages/SchedulesPage.tsx`);
  const tasks = readCode(`${A}/renderer/src/pages/TasksPage.tsx`);
  const fields = readCode(`${A}/renderer/src/components/schedule/ScheduleFields.tsx`);
  const lib = readCode(`${A}/renderer/src/lib/schedule-form.ts`);

  ok(page.includes("from '../components/schedule/ScheduleFields'") && page.includes('<ScheduleKindFields') && page.includes('<TaskPrioritySelect'),
    'S1 SchedulesPage 新建/编辑使用共享触发区与优先级下拉');
  ok(tasks.includes("from '../components/schedule/ScheduleFields'") && countOcc(tasks, '<ScheduleKindFields') >= 2 && countOcc(tasks, '<TaskPrioritySelect') >= 2,
    'S2 TasksPage 新建任务与编辑任务两处均使用共享触发区/优先级下拉（同步优化）');
  ok(!page.includes('datetime-local') && !tasks.includes('datetime-local') && !fields.includes('datetime-local'),
    'S3 全链路不再使用浏览器 locale 的 datetime-local');
  ok(!page.includes('type="number"') || !/优先级[\s\S]{0,300}type="number"/.test(page),
    'S4 SchedulesPage 优先级不再是数字输入框');
  ok(fields.includes('export function OnceDateTimePicker') && fields.includes('年') && fields.includes('月') && fields.includes('日') && fields.includes('时') && fields.includes('分'),
    'S6 中文一次性时间控件（年/月/日/时/分 下拉）');
  ok(fields.includes('export function MultiSelectDropdown') && fields.includes('aria-multiselectable="true"') && fields.includes('全选') && fields.includes('清空'),
    'S7 周期构建器提供下拉多选（星期/每月几号）');
  ok(fields.includes('export function CronBuilder') && fields.includes('每天') && fields.includes('工作日（周一至周五）') &&
    fields.includes('每周（可多选星期几）') && fields.includes('每月（可多选几号）') && fields.includes('自定义 cron（高级）'),
    'S8 重复方式下拉全人话 + 自定义 cron 高级兜底');
  ok(fields.includes('实际规则：') && fields.includes('describeCron'), 'S9 构建器实时人话预览');
  ok(page.includes('describeCron(s.cron)') && page.includes('formatChineseDateTime') && page.includes('priorityLabel(s.priority)'),
    'S10 SchedulesPage 列表用人话描述/中文时间/中文优先级');
  ok(tasks.includes('priorityLabel(s.priority)'), 'S11 TasksPage 定时计划区块优先级显示中文');
  ok(lib.includes('TASK_PRIORITY_OPTIONS') && lib.includes('buildCron') && lib.includes('parseCronForBuilder') && lib.includes('formatChineseDateTime'),
    'S12 纯逻辑单真源（优先级/构建/解析/中文时间）');
  ok(fields.includes('export function ScheduleTimezoneSelect') && fields.includes('时区（周期规则按此时区解释）') && fields.includes('时区当前时间'),
    'S13 共享触发区带时区选择 + 此时区当前时间提示');
  ok(page.includes('timezone: timezone.trim()') && page.includes('timezone={timezone}') && page.includes('setTimezone(s.timezone || \'\')') && page.includes('timezoneLabel(s.timezone)'),
    'S14 SchedulesPage 新建/编辑提交 timezone、回填现值、列表显示时区');
  ok(tasks.includes('timezone: schedTimezone.trim()') && tasks.includes('timezone: editSchedTimezone.trim()') &&
    tasks.includes('timezone={schedTimezone}') && tasks.includes('timezone={editSchedTimezone}') &&
    tasks.includes('setEditSchedTimezone(sch.timezone || \'\')') && tasks.includes('timezoneLabel(s.timezone)'),
    'S15 TasksPage 新建/编辑定时计划同步提交/回填/显示时区');
}

async function main(): Promise<void> {
  console.log('== zx_20261216_3: 定时任务表单可用性优化 ==');
  checkBuildPins(ok);
  groupP();
  groupC();
  groupT();
  groupZ();
  groupS();
  console.log(`\n[rr_zx_20261216_3] ${pass} passed, ${fail} failed`);
  process.exit(fail === 0 ? 0 : 1);
}
void main();
