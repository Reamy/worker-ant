import type { RrHarness } from '../rr_zx_20261206_1.js';
// 直引生产实现：被删/改名即编译期失败（承本仓“直引真源”纪律）。
import { decideFirstScreen } from '../../apps/worker-ant-desktop/src/main/core/task-first-screen.js';
import { nextActionForTask } from '../../apps/worker-ant-desktop/src/main/core/next-action.js';

/** S10 三问契约：needYou 三种封闭句式 + 三类不可判（纯函数，零 IO）。 */
export function runS10(h: RrHarness): void {
  console.log('\n=== S10 三问契约 ===');

  // ── 1. 执行中 / live → calm + `不需要你动手，正在跑` + 三问无不可判 ──────────
  const liveNext = nextActionForTask({ status: 'executing', execState: 'live' });
  const live = decideFirstScreen({
    title: '同步方案',
    status: 'executing',
    execState: 'live',
    nextAction: liveNext,
    progressText: '第 3/5 步',
    children: { running: 2, total: 3 },
  });
  h.eq(live.needYou.text, '不需要你动手，正在跑', '执行中 needYou = calm 封闭句式');
  h.eq(live.needYou.tone, 'calm', '执行中 tone = calm');
  h.ok(live.unknown.every((k) => k === 'spend' || k === 'yield'), '执行中三问均无不可判（spend/yield 未传数据 ⇒ 如实入 unknown）', JSON.stringify(live.unknown));
  h.eq(live.what.text, '同步方案', 'what 取任务标题');
  h.eq(live.where.text, '执行中', 'where 取 next-action 首行');
  h.ok(String(live.where.evidence ?? '').includes('第 3/5 步'), 'where 证据含进度文案', live.where.evidence);
  h.ok(String(live.where.evidence ?? '').includes('子任务 2/3'), 'where 证据含子任务读数', live.where.evidence);

  // ── 2. 暂停 + children_incomplete → warn + `被卡住：` ──────────────────────
  const pausedNext = nextActionForTask({ status: 'paused', pauseReason: '子任务尚未完成' });
  const paused = decideFirstScreen({
    title: '父任务',
    status: 'paused',
    pauseReason: 'children_incomplete',
    nextAction: pausedNext,
    children: { running: 2, total: 4 },
  });
  h.eq(paused.needYou.tone, 'warn', '暂停 tone = warn');
  h.ok(paused.needYou.text.startsWith('被卡住：'), '暂停 needYou = `被卡住：` 句式', paused.needYou.text);
  h.ok(paused.needYou.text.includes('子任务尚未完成'), '暂停原因取 pauseReasonLabel', paused.needYou.text);

  // 暂停但等你答复 ⇒ 归 act（要你办，不是被卡死）
  const awaiting = decideFirstScreen({
    title: '待答复',
    status: 'paused',
    pauseReason: 'awaiting_input',
    nextAction: nextActionForTask({ status: 'paused', awaitingInput: true }),
  });
  h.eq(awaiting.needYou.tone, 'act', '暂停待答复 tone = act');
  h.ok(awaiting.needYou.text.startsWith('需要你：'), '暂停待答复 needYou = `需要你：` 句式', awaiting.needYou.text);

  // ── 3. 三类不可判：缺标题 / 缺状态 / 状态无法识别 ─────────────────────────
  const noTitle = decideFirstScreen({
    status: 'pending',
    nextAction: nextActionForTask({ status: 'pending' }),
  });
  h.eq(noTitle.what.text, '未采集', '缺标题 → what = 未采集');
  h.ok(noTitle.unknown.includes('what'), '缺标题 → what 进 unknown');
  h.ok(!noTitle.unknown.includes('where') && !noTitle.unknown.includes('needYou'), '状态可取时 where/needYou 不误报不可判');

  const noState = decideFirstScreen({ title: '只剩标题' });
  h.eq(noState.where.text, '未采集', '缺状态 → where = 未采集');
  h.eq(noState.needYou.text, '未采集', '缺状态 → needYou = 未采集');
  h.ok(noState.unknown.includes('where') && noState.unknown.includes('needYou'), '缺状态 → where/needYou 进 unknown');

  const weird = decideFirstScreen({
    title: '怪状态',
    status: 'some_unrecognized_status',
    nextAction: nextActionForTask({ status: 'some_unrecognized_status' }),
  });
  h.eq(weird.where.text, '未采集', '无法识别的状态 → where = 未采集');
  h.ok(weird.unknown.includes('where'), '无法识别的状态 → where 进 unknown');

  // ── 4. needYou 三种封闭句式各自命中 ──────────────────────────────────────
  const actCase = decideFirstScreen({
    title: '待启动',
    status: 'pending',
    nextAction: nextActionForTask({ status: 'pending' }),
  });
  h.eq(actCase.needYou.tone, 'act', 'pending tone = act');
  h.ok(actCase.needYou.text.startsWith('需要你：'), 'act needYou = `需要你：` 句式', actCase.needYou.text);
  h.eq(actCase.needYou.text, '需要你：开始执行', 'act 句式带上既有动作词');
  h.ok(live.needYou.text === '不需要你动手，正在跑', 'calm 句式精确命中');
  h.ok(paused.needYou.text.startsWith('被卡住：'), 'warn 句式精确命中');

  // ── 5. 验收：有题未判成 → act 复核验收；已核验作 where 证据 ────────────────
  const unjudged = decideFirstScreen({
    title: '已收口但未判成',
    status: 'completed',
    nextAction: nextActionForTask({ status: 'completed' }),
    acceptance: { verified: false, reason: 'no_json', criteriaTotal: 0 },
  });
  h.eq(unjudged.needYou.tone, 'act', '完成但有题未判成 tone = act');
  h.eq(unjudged.needYou.text, '需要你：复核验收', '完成但有题未判成 → 需要你：复核验收');

  const verified = decideFirstScreen({
    title: '已收口且已核验',
    status: 'completed',
    nextAction: nextActionForTask({ status: 'completed' }),
    acceptance: { verified: true, criteriaTotal: 3 },
  });
  h.ok(String(verified.where.evidence ?? '').includes('验收 3 条判据已核验'), '已核验验收作 where 证据', verified.where.evidence);
  h.ok(verified.unknown.every((k) => k === 'spend' || k === 'yield'), '已核验完成态三问无不可判（spend/yield 未传数据 ⇒ 如实入 unknown）', JSON.stringify(verified.unknown));

  // ── 6. 不可判输入不得使用填充词（进行中 / 状态正常） ──────────────────────
  for (const filler of ['进行中', '状态正常']) {
    const texts = [noState.what.text, noState.where.text, noState.needYou.text];
    h.ok(texts.every((t) => !t.includes(filler)), `不可判输入不出现填充词「${filler}」`);
  }
}
