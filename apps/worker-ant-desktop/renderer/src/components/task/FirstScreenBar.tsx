/**
 * zx_20261206_1 S12「首屏三问」条——任务详情打开后的第一块（S1 起渲染在结论段之前）。
 *
 * 只画 main 纯函数 `task-first-screen.ts::decideFirstScreen` 的答案（页面算好、组件只摆），
 * 三行固定为「这是什么 / 到哪一步 / 要不要你动手」，右侧两枚只读事实 chip（本机执行 / 账：真实累计）。
 *
 * S1（方案 §6.2 改动点 2，TY2/TY3/I3）三处可读性改造：
 *  1. 证据不再靠截断 + hover：证据随值列同段落内联换行显示（去 `title` 兜底），「不把卖点藏进鼠标悬停」；
 *  2. 值列封顶 2 行（`line-clamp-2`），长文案不会把动作条挤出首屏；
 *  3. act 态「为什么等你」升为独立一行（带专属 data 标记），与 calm 态形成结构差异，而不是只换个颜色。
 *
 * 高度预算（1440×900 判据「三问条 ≤ 132px」，按声明的排版 token 逐项可算，不靠目视）：
 *  外框 py-2 上下 8+8=16 + 边框 1+1=2                       → 18
 *  三行值列各 `text-sub`(12px)/`leading-tight`(1.25)=15px×2 行上限 → 3×30 = 90
 *  行间 `space-y-0.5` 2×2                                     → 4
 *  act 因由行 `text-mini`(11px)×1.25≈14px + 行距 2            → 16
 *  合计最坏 128px ≤ 132px（值列普遍单行时约 98px）。
 *  右侧两枚 chip 竖排（10px×2 + 间距）约 34px，短于左侧内容列，不抬高整体高度。
 *
 * 视觉纪律（方案 §3.3）：沿用墨与纸 token（零新增色/阴影/字体）；`needYou` 行是**唯一**着色处
 * （act=accent / warn=warn / calm=ink），同屏 accent ≤1；不可判项由答案自带 `未采集`，此处不猜。
 */
import type { ReactNode } from 'react';
import { UNCOLLECTED_TEXT, type FirstScreenAnswer } from '../../../../src/main/core/task-first-screen.js';

export interface FirstScreenBarProps {
  answer: FirstScreenAnswer;
  /** 执行归属 chip（`本机执行` / `远端执行` / `未采集`）。 */
  execChip: string;
  /** 账 chip（`账：真实累计` / `未采集`）。 */
  ledgerChip: string;
  /** zx_20261212_2 B10（F19）：当前模型 chip（`模型：<供应商>/<模型>`）；缺省不渲染。 */
  modelChip?: string;
  /** zx_20261213_4 B2（F1）：chip 的 hover 明细（端点/策略/能力匹配/为什么选它）；缺省沿用 chip 文本。 */
  modelChipTitle?: string;
}

export function FirstScreenBar({ answer, execChip, ledgerChip, modelChip, modelChipTitle }: FirstScreenBarProps): ReactNode {
  const needYouTone = answer.needYou.tone === 'act' ? 'text-accent' : answer.needYou.tone === 'warn' ? 'text-warn' : 'text-ink';
  // S1（I3）：act 态的因由独立成行，不再压成第 3 列小字 + hover。
  //   warn/calm 的 reason 若已包含在封闭句式正文里（如「被卡住：用户中止/暂停」）则不重复显示；
  //   act 态例外——「为什么等你」是这一屏最要紧的一句，即使正文已含也单独给一行。
  const needReason = String(answer.needYou.reason ?? '').trim();
  const isAct = answer.needYou.tone === 'act';
  const showReasonLine = needReason.length > 0 && (isAct || !String(answer.needYou.text).includes(needReason));
  const reasonLabel = isAct ? '为什么等你' : answer.needYou.tone === 'warn' ? '注意' : '因由';
  const rows = [
    { label: '这是什么', value: answer.what.text, evidence: answer.what.evidence, toneClass: 'text-ink' },
    { label: '到哪一步', value: answer.where.text, evidence: answer.where.evidence, toneClass: 'text-ink' },
    // needYou 的因由不再进第 3 列——它已升级为下方那行独立显示。
    { label: '要不要你动手', value: answer.needYou.text, evidence: undefined as string | undefined, toneClass: needYouTone },
  ];
  // 标签列 96px + nowrap：64px 装不下「要不要你动手」（7 个汉字）会折行。
  // 值列 `line-clamp-2` 封顶 2 行（TY3）；证据内联在同一段落内自动换行，不再独占第 3 列、不再靠 hover 才看全（TY2）。
  return (
    <div className="mb-3 bg-surface border border-line rounded-control px-4 py-2" data-first-screen>
      <div className="flex items-start justify-between gap-4">
        <div className="flex-1 min-w-0 space-y-0.5">
          {rows.map((row) => (
            <div key={row.label} className="grid grid-cols-[96px_1fr] gap-x-3 items-baseline">
              <span className="font-display text-mini leading-tight text-ink-mute whitespace-nowrap">{row.label}</span>
              <span className={`min-w-0 text-sub leading-tight line-clamp-2 break-words ${row.toneClass}`}>
                {row.value}
                {row.evidence ? <span className="ml-1 text-micro font-normal text-ink-mute">· {row.evidence}</span> : null}
              </span>
            </div>
          ))}
          {/* zx_20261211_5 S8：因由行不再靠写死的 px 左内边距（96px 标签列 + 12px 列间距）贴齐，
              改为与上方各行**同一套网格**——标签列空一格，值列对齐。这样标签列宽度一改，两边自动跟手，
              也不再有 px 任意值（间距任意值口径要求为 0）。 */}
          {showReasonLine && (
            <div
              data-need-reason={answer.needYou.tone}
              className="grid grid-cols-[96px_1fr] gap-x-3 items-baseline text-mini leading-tight text-ink-soft"
            >
              <span aria-hidden="true" />
              <span className="min-w-0 break-words">{reasonLabel}：{needReason}</span>
            </div>
          )}
          {/* zx_20261208_5 S3「三实」固定两行：花了多少（耗时·成本）/ 留下什么（产出·改动）。
              每行两槽位，缺数据写「未采集」（复用 main 的 UNCOLLECTED_TEXT），槽位数恒为 4——
              缺数据不塌陷、不隐藏（承 S6 折叠纪律「能收起，也要能一眼看全」）。 */}
          {([
            { key: 'spend', label: '花了多少', cells: [
              { k: 'elapsed', label: '耗时', text: answer.spend.elapsedText ?? UNCOLLECTED_TEXT, known: answer.spend.elapsedText !== null },
              { k: 'cost', label: '成本', text: answer.spend.costText ?? UNCOLLECTED_TEXT, known: answer.spend.costText !== null },
            ] },
            { key: 'yield', label: '留下什么', cells: [
              { k: 'deliverables', label: '产出', text: answer.yield.deliverablesText ?? UNCOLLECTED_TEXT, known: answer.yield.deliverablesText !== null },
              { k: 'filesChanged', label: '改动', text: answer.yield.filesChangedText ?? UNCOLLECTED_TEXT, known: answer.yield.filesChangedText !== null },
            ] },
          ] as const).map((line) => (
            <div key={line.key} data-first-screen-facts={line.key} className="grid grid-cols-[96px_1fr] gap-x-3 items-baseline mt-0.5">
              <span className="font-display text-mini leading-tight text-ink-mute whitespace-nowrap">{line.label}</span>
              <span className="min-w-0 flex flex-wrap items-baseline gap-x-4 gap-y-0.5">
                {line.cells.map((cell) => (
                  <span key={cell.k} data-fact-slot={cell.k} className="whitespace-nowrap">
                    <span className="text-micro text-ink-mute">{cell.label}</span>
                    <span className={`ml-1 text-sub tnum ${cell.known ? 'text-ink' : 'text-ink-mute'}`}>{cell.text}</span>
                  </span>
                ))}
              </span>
            </div>
          ))}
        </div>
        <div className="shrink-0 flex flex-col items-end gap-1 pt-0.5">
          <span data-first-screen-badge className="text-micro px-inline py-hair rounded-full border border-line bg-paper text-ink-soft whitespace-nowrap">{execChip}</span>
          <span data-first-screen-badge className="text-micro px-inline py-hair rounded-full border border-line bg-paper text-ink-soft whitespace-nowrap tnum">{ledgerChip}</span>
          {modelChip ? <span data-first-screen-badge="model" title={modelChipTitle || modelChip} className="text-micro px-inline py-hair rounded-full border border-line bg-paper text-ink-soft whitespace-nowrap">{modelChip}</span> : null}
        </div>
      </div>
    </div>
  );
}

export default FirstScreenBar;
