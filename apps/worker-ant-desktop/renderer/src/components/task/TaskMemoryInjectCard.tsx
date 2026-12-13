/**
 * zx_20261206_2 §5 S3「记忆可解释就地化」：本任务**本次真的往上下文里放了哪几条记忆**的折叠块。
 *
 * 它回答的是"为什么系统记得这个"——把此前埋在 `stage-close` 段尾、要"滚到底 + 展开段 + 找块"
 * 三步才够得着的记忆注入块，提到**证据段顶部**（锚点 `#stage-memory` 由调用页给出），做到一步可达。
 *
 * 三条纪律（与方案 §5 S3 逐条对应）：
 *   1. **米勒单源**：默认只展开焦点 `WM_WINDOW_CAP`（7±2）条，其余折叠为"另有 N 条在池"。
 *      7 这个数**只从** `core/memory-select.ts` 的 `WM_WINDOW_CAP` 引，组件里**不写死 7**（反例：第二把尺）。
 *   2. **层名入行**：每条就地标出 `type`（= `memory_type`，即 episodic/semantic/procedural/preference/negative），
 *      让"上周的做法"（情景）与"项目的定论"（语义）不再混在一张脸上。
 *   3. **不删功能、不编数据**：可信度 / tag / 召回理由 / 内容 / 「降权」「删除」两钮全保留；
 *      条目为空时由调用方决定不渲染（不显示"0 条"那种编造出来的事实）。
 *
 * 组件本身零 IO、零时钟：数据（`items`）与动作（`onDownweight`/`onDelete`）都由页面注入，
 * 便于受控回归直接对拍（"焦点条数 = 7"的运行断言由此成立）。
 */
import { Brain } from 'lucide-react';
import { WM_WINDOW_CAP } from '../../../../src/main/core/memory-select.js';
import { FoldHead, FOLD_DETAILS_CLASS, FOLD_SUMMARY_CLASS } from './FoldHead';

export interface MemoryInjectCardProps {
  /** 本次注入的记忆快照（`context_json.injected_memories`）：每项含 type/confidence/content/reason/tag/id。 */
  items: Array<Record<string, unknown>>;
  /** 降权一条记忆（页面注入，组件不直接调 IPC）。 */
  onDownweight: (memoryId: string) => void;
  /** 删除一条记忆（页面注入，组件不直接调 IPC）。 */
  onDelete: (memoryId: string) => void;
}

/** 单条记忆行（首行焦点区与折叠区复用同一实现，视觉一致）。 */
function MemoryInjectRow({
  m,
  onDownweight,
  onDelete,
}: {
  m: Record<string, unknown>;
  onDownweight: (id: string) => void;
  onDelete: (id: string) => void;
}) {
  const id = String(m.id ?? '');
  return (
    <div className="flex items-start justify-between gap-2 text-lead py-inline px-2 hover:bg-paper rounded border-b last:border-0">
      <div className="flex-1 min-w-0">
        <div className="flex items-center gap-inline flex-wrap">
          {/* 层名入行：type 即 memory_type（episodic/semantic/…），一眼分清层。 */}
          <span className="text-xs px-inline py-hair rounded bg-accent-soft text-accent">{String(m.type)}</span>
          <span className="text-xs text-ink-mute">可信度 {Number(m.confidence)}%</span>
          {m.tag ? <span className="text-micro text-ink-mute">{String(m.tag).slice(0, 40)}</span> : null}
          {m.reason ? (
            <span className="text-micro text-accent max-w-[40%] truncate" title={String(m.reason)}>
              召回:{String(m.reason).slice(0, 30)}
            </span>
          ) : null}
        </div>
        <p className="text-xs text-ink-soft truncate mt-hair" title={String(m.content)}>
          {String(m.content)}
        </p>
      </div>
      <div className="flex gap-1 shrink-0">
        <button
          type="button"
          onClick={() => onDownweight(id)}
          className="text-micro px-inline py-hair bg-paper rounded hover:bg-line text-ink-soft"
        >
          降权
        </button>
        <button
          type="button"
          onClick={() => onDelete(id)}
          className="text-micro px-inline py-hair bg-bad-soft rounded hover:bg-bad-soft text-bad"
        >
          删除
        </button>
      </div>
    </div>
  );
}

export function TaskMemoryInjectCard({ items, onDownweight, onDelete }: MemoryInjectCardProps) {
  const focus = items.slice(0, WM_WINDOW_CAP);
  const pool = items.slice(WM_WINDOW_CAP);
  return (
    <section className="p-4 rounded-control border border-line bg-surface">
      <div className="font-medium text-lead flex items-center gap-1">
        <Brain className="w-4 h-4 text-accent shrink-0" />
        记忆注入
        <span className="text-micro font-normal text-ink-mute">
          （{items.length} 条 · 本次上下文真带了哪几条记忆）
        </span>
      </div>
      {/* 默认展开焦点区（≤ WM_WINDOW_CAP 条）——"为什么系统记得这个"一步可见。 */}
      <div
        className="space-y-inline max-h-72 overflow-y-auto mt-2"
        data-memory-focus-count={focus.length}
      >
        {focus.map((m, i) => (
          <MemoryInjectRow key={`f:${String(m.id ?? i)}:${i}`} m={m} onDownweight={onDownweight} onDelete={onDelete} />
        ))}
      </div>
      {/* 焦点窗口之外：折叠，不隐瞒条数（米勒 7±2 之外的"另有 N 条在池"）。 */}
      {pool.length > 0 && (
        <details className={`${FOLD_DETAILS_CLASS} mt-1 text-mini text-ink-mute`}>
          <summary className={FOLD_SUMMARY_CLASS}>
            <FoldHead>
              <span className="text-ink">另有 {pool.length} 条在池</span>
              <span className="text-micro font-normal text-ink-mute">（展开）</span>
            </FoldHead>
          </summary>
          <div className="px-4 pb-4 space-y-inline max-h-72 overflow-y-auto mt-1">
            {pool.map((m, i) => (
              <MemoryInjectRow
                key={`p:${String(m.id ?? i)}:${i}`}
                m={m}
                onDownweight={onDownweight}
                onDelete={onDelete}
              />
            ))}
          </div>
        </details>
      )}
    </section>
  );
}
