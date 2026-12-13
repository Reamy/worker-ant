/**
 * zx_20261127_10 UI-5「反馈层归一」：**一套 Dialog**，取代 `window.confirm/alert/prompt`。
 *
 * 病根（盘点稿 UI-5）：全仓 74 处原生弹窗散在 26 个文件里——无样式、不可撤销、无「后果说明」、
 * 且**阻断渲染进程**（原生 modal 会冻结整个窗口，连动画都停）。按钮语义也不成表：
 * 删除这种危险动作与「刷新」长得一样。
 *
 * 口径（管子·四维 → 界面的四维：一致、可达、可逆、可解释）：
 *   · **标题 = 后果**（「删除任务」而不是「确认」）；
 *   · **正文 = 会失去什么**（可撤销性写在正文里）；
 *   · 危险动作主按钮用**朱砂**（`cinnabar`），安全动作主按钮用主色；
 *   · `Esc` 关闭、焦点**默认落在取消**（危险动作不能靠回车误触确认）；
 *   · 焦点陷阱：Tab 在弹窗内循环。
 *
 * 用法（命令式，与 `window.confirm` 同形，替换成本最低）：
 *   if (!(await confirmDialog({ title: '删除任务', body: '其子任务与成果将一并清除，不可恢复。', danger: true }))) return;
 *   const name = await promptDialog({ title: '重命名技能', label: '名称（≤40 字）', defaultValue: s.name, maxLength: 40 });
 *
 * 宿主 `<DialogHost />` 挂在 AppLayout 根部**一次**（同 ToastProvider 的位置）。
 */
import { useEffect, useId, useRef, useState, type ReactNode } from 'react';

export interface ConfirmOptions {
  title: string;
  body?: string;
  /** 主按钮文案（缺省「确定」） */
  confirmText?: string;
  /** 取消按钮文案（缺省「取消」） */
  cancelText?: string;
  /** 危险动作 ⇒ 主按钮朱砂 + 焦点落在取消 */
  danger?: boolean;
}

export interface PromptOptions {
  title: string;
  label?: string;
  defaultValue?: string;
  placeholder?: string;
  maxLength?: number;
}

export interface NotifyOptions { title: string; body?: string; tone?: 'info' | 'error' }

type Pending =
  | { kind: 'confirm'; opts: ConfirmOptions; resolve: (v: boolean) => void }
  | { kind: 'prompt'; opts: PromptOptions; resolve: (v: string | null) => void }
  | { kind: 'notify'; opts: NotifyOptions; resolve: (v: boolean) => void };

let pending: Pending | null = null;
let notify: (() => void) | null = null;

function enqueue(item: Pending): void {
  // 同一时刻只允许一个弹窗：先到的先答，后到的排队覆盖（原生 confirm 也是串行的；覆盖比堆栈更接近直觉）。
  if (pending) {
    if (pending.kind === 'prompt') pending.resolve(null);
    else pending.resolve(false);
  }
  pending = item;
  notify?.();
}

/** 确认框：`true` = 确认，`false` = 取消/Esc。 */
export function confirmDialog(opts: ConfirmOptions): Promise<boolean> {
  return new Promise((resolve) => enqueue({ kind: 'confirm', opts, resolve }));
}

/** zx_20261205_2 C2：重试（清空重跑）前确认成果退休——只陈述事实，不改变引擎语义。 */
export function confirmRetireBeforeRetry(count: number): Promise<boolean> {
  if (count <= 0) return Promise.resolve(true);
  return confirmDialog({ title: `重试（清空重跑）会退休当前 ${count} 个成果（文件保留，状态变 retired）。是否继续？` });
}

/** 输入框：返回输入值；取消/Esc 返回 `null`（与 `window.prompt` 同语义）。 */
export function promptDialog(opts: PromptOptions): Promise<string | null> {
  return new Promise((resolve) => enqueue({ kind: 'prompt', opts, resolve }));
}

/**
 * 告知框（取代 `alert`）：**只有一个「知道了」**，不需要等待结果。
 * 与 `alert` 的关键差别：不阻断渲染进程、样式统一、可被 `Esc` 关闭。
 * 返回 void（fire-and-forget）——这样替换 `alert(x)` 不必把整个函数改成 async。
 */
export function notifyDialog(opts: NotifyOptions): void {
  void new Promise<boolean>((resolve) => enqueue({ kind: 'notify', opts, resolve }));
}

/** 仅供测试/重置用：丢弃未决的弹窗（当作取消）。 */
export function __resetDialogForTest(): void {
  if (pending) {
    if (pending.kind === 'prompt') pending.resolve(null);
    else pending.resolve(false);
  }
  pending = null;
  notify?.();
}

export function DialogHost(): ReactNode {
  const [, bump] = useState(0);
  const [value, setValue] = useState('');
  const okRef = useRef<HTMLButtonElement | null>(null);
  const cancelRef = useRef<HTMLButtonElement | null>(null);
  const boxRef = useRef<HTMLDivElement | null>(null);
  const titleId = useId();

  useEffect(() => {
    notify = () => bump((x) => x + 1);
    return () => { notify = null; };
  }, []);

  const cur = pending;
  useEffect(() => {
    if (!cur) return;
    setValue(cur.kind === 'prompt' ? (cur.opts.defaultValue ?? '') : '');
    // 危险动作焦点落取消（防误触确认）；其余落主按钮。
    const target = cur.kind === 'confirm' && cur.opts.danger ? cancelRef.current : (okRef.current ?? cancelRef.current);
    // 下一帧再聚焦：此时节点已挂上
    const t = window.setTimeout(() => target?.focus(), 0);
    return () => window.clearTimeout(t);
  }, [cur]);

  const close = (answer: boolean | string | null): void => {
    const p = pending;
    pending = null;
    bump((x) => x + 1);
    if (!p) return;
    if (p.kind === 'prompt') p.resolve(typeof answer === 'string' ? answer : null);
    else p.resolve(typeof answer === 'boolean' ? answer : true);
  };

  useEffect(() => {
    if (!cur) return;
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') { e.preventDefault(); close(cur.kind === 'confirm' ? false : null); return; }
      if (e.key !== 'Tab') return;
      // 焦点陷阱：在弹窗内循环
      const nodes = boxRef.current?.querySelectorAll<HTMLElement>('button,[href],input,textarea,select,[tabindex]:not([tabindex="-1"])');
      if (!nodes || nodes.length === 0) return;
      const list = Array.from(nodes).filter((n) => !n.hasAttribute('disabled'));
      const first = list[0];
      const last = list[list.length - 1];
      if (!first || !last) return;
      if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
    };
    document.addEventListener('keydown', onKey, true);
    return () => document.removeEventListener('keydown', onKey, true);
  }, [cur]);

  if (!cur) return null;
  const isConfirm = cur.kind === 'confirm';
  const isNotify = cur.kind === 'notify';
  const title = cur.opts.title;
  const body = cur.kind === 'prompt' ? cur.opts.label : cur.opts.body;
  const danger = isConfirm ? !!cur.opts.danger : false;
  const confirmText = isConfirm ? (cur.opts.confirmText ?? '确定') : (isNotify ? '知道了' : '确定');
  const cancelText = isConfirm ? (cur.opts.cancelText ?? '取消') : '取消';

  const submit = (): void => {
    if (isConfirm || isNotify) { close(true); return; }
    const v = value.trim();
    if (!v) { close(null); return; }
    close(cur.opts.maxLength ? v.slice(0, cur.opts.maxLength) : v);
  };

  return (
    <div className="fixed inset-0 z-[60] bg-black/30 flex items-center justify-center p-4" onMouseDown={(e) => { if (e.target === e.currentTarget) close(isConfirm ? false : null); }}>
      <div ref={boxRef} role="dialog" aria-modal="true" aria-labelledby={titleId}
        className="bg-surface rounded-card shadow-card border border-line w-full max-w-md p-5">
        <h3 id={titleId} className={`font-display font-semibold text-base ${isNotify && cur.opts.tone === 'error' ? 'text-cinnabar' : 'text-ink'}`}>{title}</h3>
        {body && <p className="mt-2 text-xs leading-relaxed text-ink-soft whitespace-pre-wrap break-words">{body}</p>}
        {cur.kind === 'prompt' && (
          <input
            autoFocus value={value} maxLength={cur.opts.maxLength}
            placeholder={cur.opts.placeholder} onChange={(e) => setValue(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); submit(); } }}
            className="mt-3 w-full px-2.5 py-1.5 border border-line rounded-control text-sm bg-surface focus:outline-none focus-visible:ring-2 focus-visible:ring-accent-soft"
          />
        )}
        <div className="mt-4 flex justify-end gap-2">
          {!isNotify && (
            <button ref={cancelRef} type="button" onClick={() => close(isConfirm ? false : null)}
              className="px-3 py-1.5 text-xs rounded-control border border-line text-ink-soft hover:bg-paper">
              {cancelText}
            </button>
          )}
          <button ref={okRef} type="button" onClick={submit}
            className={`px-3 py-1.5 text-xs rounded-control text-paper ${danger ? 'bg-cinnabar hover:bg-cinnabar/90' : 'bg-accent hover:bg-accent/90'}`}>
            {confirmText}
          </button>
        </div>
      </div>
    </div>
  );
}
