/**
 * zx_20261208_1 S1「一屏一事」：设置页的**开关原语**。
 *
 * 此前 `Switch` 是 `SettingsPage.tsx` 里的一枚内联函数组件；分区拆出后六个分区组件都要用，
 * 留在页面里就成了「每个组件各抄一份」的第二份实现（P8 易简）。故提到此处一处定义。
 *
 * 只做呈现：不持有状态、不发写请求——开关的**真源永远在库**（各页 `settings:set`），
 * 这里点一下只把「用户想改成什么」交给 `onToggle`，写失败由调用方回滚并如实上屏。
 */
export default function Switch({ on, onToggle, label }: { on: boolean; onToggle: (v: boolean) => void; label?: string }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={on}
      aria-label={label}
      onClick={() => onToggle(!on)}
      className={`relative w-9 h-5 shrink-0 rounded-full transition-colors ${on ? 'bg-accent' : 'bg-line-strong'}`}
    >
      <span
        className={`absolute top-0.5 left-0.5 h-4 w-4 rounded-full bg-surface shadow transition-transform ${
          on ? 'translate-x-4' : ''
        }`}
      />
    </button>
  );
}
