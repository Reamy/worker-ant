/**
 * zx_20261222_2 S1 受控回归 —— 执行期拒绝同因熔断与出路提示（方案 §S1）。
 *
 * 覆盖（真源直引）：
 *   A `denialAdviceVerdict` 纯函数：正（illegal_char 3 次触发 / secret_in_commit 2 次触发 /
 *     destructive 1 次触发）、反（exploration_limit 任意次不触发）、边界（2+2 都不触发 /
 *     两类同时达阈值只取次数高、同次数按码点序）、开关（enabled=false 零注入）；
 *   B `DenialAdviceLedger` 账本：noteDenial 归类计数（0→1 正面断言）、countsObject/firedObject、
 *     markFired 值从 0 变 1；
 *   C 表驱动 + 账：`DENIAL_ADVICE` 键 ⊆ `denialKindOf` 可返回集合（每键一个样本 reason 归到自身）；
 *     `exploration_limit` 不入表；`context_json.denial_advice` json_set 写入后兄弟键逐字节不变；
 *   D 静态接线：exec-step 拒绝分支调 denialAdviceVerdict / 用 DenialAdviceLedger / json_set 单格 /
 *     readBoolSetting(DENIAL_ADVICE_SETTING_KEY)；denial-advice import denialKindOf（无第二套类别正则）；
 *     engine.denial_advice 在 BOOL_SETTING_KEYS 且设置页高级区有中文名；DetailBadges 进行中浪费徽标。
 */
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  DENIAL_ADVICE,
  DENIAL_ADVICE_SETTING_KEY,
  denialAdviceVerdict,
  DenialAdviceLedger,
} from '../apps/worker-ant-desktop/src/main/core/denial-advice.js';
import { denialKindOf } from '../apps/worker-ant-desktop/src/main/core/tool-denials.js';
import { BOOL_SETTING_KEYS } from '../apps/worker-ant-desktop/src/main/core/settings-bool.js';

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
const readSrc = (rel: string): string => fs.readFileSync(path.join(ROOT, rel), 'utf-8');

/** 每键一个「能被 denialKindOf 归类到该键」的样本 reason（表驱动断言用）。 */
const KIND_PROBES: Record<string, string> = {
  illegal_char: 'deny_kind=illegal_char; 命令包含非法字符「;」',
  redirect: '重定向被禁止，写文件请用 write_file',
  not_in_whitelist: 'deny_kind=not_in_whitelist; xx 不在只读白名单',
  git_commit_needs_pathspec: 'deny_kind=git_commit_needs_pathspec; 子任务提交必须路径限定',
  secret_in_commit: 'deny_kind=secret_in_commit; 提交/推送被密钥闸拦截',
  destructive: 'deny_kind=destructive; 破坏性命令被拦截',
};

function main(): void {
  console.log('\n【A】denialAdviceVerdict 纯函数（正 / 反 / 边界 / 开关）');
  {
    // 正：illegal_char 3 次触发、4 次不重复
    eq(denialAdviceVerdict({ counts: { illegal_char: 1 } }), null, 'A-1 1 次 illegal_char 不触发');
    eq(denialAdviceVerdict({ counts: { illegal_char: 2 } }), null, 'A-2 2 次 illegal_char 不触发（阈 3）');
    const v3 = denialAdviceVerdict({ counts: { illegal_char: 3 } });
    ok(
      v3 != null && v3.kind === 'illegal_char' && v3.text.includes('3')
        && v3.text.includes('bash') && v3.text.includes('单条只读管道')
        && v3.text.includes('execute_command') && v3.text.includes('不支持')
        && v3.text.includes('read_file') && !v3.text.includes('请改用 `execute_command`'),
      'A-3 3 次 illegal_char 触发且含实测出路（bash 管道 / execute_command 不支持 | / read_file）与次数、不再错指 execute_command',
      v3?.text ?? '',
    );
    ok(v3 != null && v3.nextState.illegal_char === true, 'A-3b 触发后 nextState.illegal_char 值从 0 变 1（正面断言）');
    eq(denialAdviceVerdict({ counts: { illegal_char: 4 }, fired: v3!.nextState }), null, 'A-4 4 次 illegal_char（已触发）不重复注入');
    // 正：secret_in_commit 2 次、destructive 1 次
    const vs = denialAdviceVerdict({ counts: { secret_in_commit: 2 } });
    ok(vs != null && vs.kind === 'secret_in_commit', 'A-5 secret_in_commit 2 次触发（阈 2）');
    eq(denialAdviceVerdict({ counts: { secret_in_commit: 1 } }), null, 'A-6 secret_in_commit 1 次不触发');
    const vd = denialAdviceVerdict({ counts: { destructive: 1 } });
    ok(vd != null && vd.kind === 'destructive', 'A-7 destructive 1 次触发（阈 1）');
    // 反：exploration_limit 任意次不入表 ⇒ 零注入
    eq(denialAdviceVerdict({ counts: { exploration_limit: 5 } }), null, 'A-8 exploration_limit 5 次零注入（不入表）');
    // 边界：2+2 都不触发
    eq(denialAdviceVerdict({ counts: { illegal_char: 2, redirect: 2 } }), null, 'A-9 边界 2 次 illegal_char + 2 次 redirect 都不触发');
    // 边界：两类同时达阈值 ⇒ 只取次数高；同次数按码点序
    const vHigh = denialAdviceVerdict({ counts: { illegal_char: 5, redirect: 3 } });
    ok(vHigh != null && vHigh.kind === 'illegal_char', 'A-10 两类同时达阈值只注入次数高那条（illegal_char 5 胜出）');
    const vTie = denialAdviceVerdict({ counts: { illegal_char: 3, redirect: 3 } });
    ok(vTie != null && vTie.kind === 'illegal_char', 'A-11 同次数按码点序（illegal_char < redirect）');
    // 开关
    eq(denialAdviceVerdict({ counts: { illegal_char: 3 }, enabled: false }), null, 'A-12 开关关 ⇒ 零注入');
  }

  console.log('\n【B】DenialAdviceLedger 账本');
  {
    const ledger = new DenialAdviceLedger();
    const r1 = ledger.noteDenial('deny_kind=illegal_char; 命令包含非法字符');
    eq(r1, { kind: 'illegal_char', count: 1 }, 'B-1 noteDenial 首次计数 = 1（值从 0 变 1）');
    ledger.noteDenial('deny_kind=illegal_char; 又一条');
    ledger.noteDenial('deny_kind=illegal_char; 第三条');
    eq(ledger.countOf('illegal_char'), 3, 'B-2 连续 3 次累计 = 3');
    // 归类只用 denialKindOf 一处真源（fallback 文案归 redirect）
    const rRedirect = ledger.noteDenial('重定向被禁止，写文件请用 write_file');
    eq(rRedirect, { kind: 'redirect', count: 1 }, 'B-3 重定向文案经 denialKindOf 归 redirect');
    eq(ledger.countsObject(), { illegal_char: 3, redirect: 1 }, 'B-4 countsObject 形状');
    eq(ledger.firedObject(), {}, 'B-5 未触发前 firedObject 为空');
    ledger.markFired('illegal_char');
    ok(ledger.hasFired('illegal_char') && !ledger.hasFired('redirect'), 'B-6 markFired 令 hasFired 值从 0 变 1');
    eq(ledger.firedObject(), { illegal_char: true }, 'B-7 firedObject 含已触发类别');
  }

  console.log('\n【C】表驱动（键 ⊆ denialKindOf 可返回集合）与 json_set 账');
  {
    // 表驱动：每个 DENIAL_ADVICE 键都有一份样本 reason 可被 denialKindOf 归到自身
    for (const kind of Object.keys(DENIAL_ADVICE)) {
      const probe = KIND_PROBES[kind];
      ok(probe != null && denialKindOf(probe) === kind, `C-1 表驱动：denialKindOf(样本) === ${kind}`);
    }
    // 样本集与表键一致（无遗漏、无多余）
    eq(Object.keys(KIND_PROBES).sort(), Object.keys(DENIAL_ADVICE).sort(), 'C-2 样本键集合 === DENIAL_ADVICE 键集合');
    ok(!Object.prototype.hasOwnProperty.call(DENIAL_ADVICE, 'exploration_limit'), 'C-3 exploration_limit 不入 DENIAL_ADVICE 表');
    eq(denialKindOf('deny_kind=exploration_limit; 探索配额耗尽'), 'exploration_limit', 'C-4 exploration_limit 仍可被 denialKindOf 归出（只是不入表）');
    // 账：json_set 写入 context_json.denial_advice 后兄弟键逐字节不变（与 exec-step 同一 SQL 形态）
    const db = new DatabaseSync(':memory:');
    db.exec("CREATE TABLE wa_tasks (id TEXT PRIMARY KEY, context_json TEXT DEFAULT '{}')");
    const orig = '{"a":1,"tool_denials":{"total":2,"byKind":{"illegal_char":1}},"nested":{"b":"x"}}';
    db.prepare('INSERT INTO wa_tasks (id, context_json) VALUES (?, ?)').run('t1', orig);
    const state = JSON.stringify({ counts: { illegal_char: 3 }, fired: { illegal_char: true } });
    db.prepare("UPDATE wa_tasks SET context_json = json_set(COALESCE(context_json, '{}'), '$.denial_advice', json(?)) WHERE id = ?").run(state, 't1');
    const got = (db.prepare('SELECT context_json FROM wa_tasks WHERE id = ?').get('t1') as { context_json: string }).context_json;
    // json_set 在末 `}` 前追加 $.denial_advice ⇒ 除末 `}` 外的兄弟键字节逐字未动。
    ok(got.startsWith(orig.slice(0, -1)), 'C-5 兄弟键前缀逐字节不变（json_set 单格，非整列覆写）', got);
    const o = JSON.parse(got) as Record<string, unknown>;
    eq(o.denial_advice, JSON.parse(state), 'C-6 $.denial_advice 落盘为 {counts, fired}');
    eq([o.a, (o.tool_denials as { total: number }).total, (o.nested as { b: string }).b], [1, 2, 'x'], 'C-7 兄弟键值完整保留');
  }

  console.log('\n【D】静态接线、开关与 UI');
  {
    const execStep = readSrc('apps/worker-ant-desktop/src/main/core/exec-step.ts');
    const daSrc = readSrc('apps/worker-ant-desktop/src/main/core/denial-advice.ts');
    const opts = readSrc('apps/worker-ant-desktop/renderer/src/lib/settings-options.ts');
    const badges = readSrc('apps/worker-ant-desktop/renderer/src/pages/task-detail/DetailBadges.tsx');
    const stateSrc = readSrc('apps/worker-ant-desktop/renderer/src/hooks/useTaskDetailState.ts');

    ok(execStep.includes('denialAdviceVerdict({'), 'D-1 exec-step 拒绝分支调 denialAdviceVerdict');
    ok(execStep.includes('new DenialAdviceLedger()') && execStep.includes('denialAdviceLedger?'), 'D-2 exec-step 用 DenialAdviceLedger（StepScope 可选成员每 run 懒建）');
    ok(execStep.includes("json_set(COALESCE(context_json, '{}'), '$.denial_advice', json(?))"), 'D-3 状态落 context_json.denial_advice（json_set 单格，兄弟键逐字节保留）');
    ok(execStep.includes("readBoolSetting(d.db, DENIAL_ADVICE_SETTING_KEY)"), 'D-4 开关读口 readBoolSetting(engine.denial_advice)');
    ok(execStep.includes("signalType: 'denial_waste'") && execStep.includes('buildStepWaste({') && execStep.includes('summarizeToolDenials(d.db, d.taskId)'), 'D-5 进行中浪费快照：随 task.execution_signal 带出（buildStepWaste + summarizeToolDenials 同口径）');

    ok(daSrc.includes("import { denialKindOf } from './tool-denials.js'"), 'D-6 denial-advice import denialKindOf 单一真源');
    ok(daSrc.includes('denialKindOf('), 'D-7 denial-advice 调用 denialKindOf（账本归类）');
    ok(!/\/deny_kind=/.test(daSrc) && !/\/\s*重定向被禁止/.test(daSrc) && !/\/\s*不在只读白名单/.test(daSrc) && !/\/\s*破坏性命令/.test(daSrc), 'D-8 denial-advice 无第二套类别正则字面量');
    eq(DENIAL_ADVICE_SETTING_KEY, 'engine.denial_advice', 'D-9 设置键名');

    ok(BOOL_SETTING_KEYS.includes('engine.denial_advice'), 'D-10 engine.denial_advice 在 BOOL_SETTING_KEYS 在册');
    ok(opts.includes("'engine.denial_advice'"), 'D-11 设置页高级区有 engine.denial_advice（可点）');
    ok(badges.includes('liveWaste') && badges.includes('· 进行中'), 'D-12 DetailBadges 加进行中浪费徽标（liveWaste）');
    ok(stateSrc.includes('denial_waste') && stateSrc.includes('setLiveWaste'), 'D-13 useTaskDetailState 消费 denial_waste 信号');
  }

  console.log(`\n结果：${pass} 通过 / ${fail} 失败`);
  process.exit(fail > 0 ? 1 : 0);
}

main();