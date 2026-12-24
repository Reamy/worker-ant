/**
 * 任务详情面源码合并读取器（zx_20261221_1 S1 重构后的 rr 改钉专用）。
 *
 * 背景：S1「任务详情页扁平化重构」把 `pages/TaskDetailPage.tsx`（2764 行单体）拆成
 *   壳 `pages/TaskDetailPage.tsx`（≤400 行）+ 区块 `pages/task-detail/*.tsx`
 *   + 状态/事件归约 `hooks/useTaskDetailState.ts`。
 *   于是大量历史 rr「详情页含字面量 X / 符号 Y」的断言仍只读旧 `TaskDetailPage.tsx` 就抓不到——
 *   但 X/Y 并没消失，只是搬到了任务详情面的其它文件。
 *
 * 本读取器把整个**任务详情面**拼成一份文本，供 rr 断言在「任务详情面」范围内找字面量——
 *   既覆盖搬走的部分，也保留仍在壳的部分；**不删断言、不放宽判据**。
 *   注意：它只扩「读哪些文件」，不改断言本身；「必须不含」类断言仍是在**详情面**内查，
 *   要求该字面量在壳 + 区块 + 状态 hook 三处都不出现（比原先只看单文件**更严**，不是更松）。
 *
 * 两种用法：
 *   1) 直接读：`readTaskDetailSource()`（新 rr / 显式读点）；
 *   2) 既有脚本零改写：`installTaskDetailSourceRedirect()` —— 把 `fs.readFileSync` 对
 *      `…/renderer/src/pages/TaskDetailPage.tsx` 的读取重定向到本详情面合并文本
 *      （历史 131 份 rr 的读法各异：readCode/read/RD/R/readSrc/rd/readFile/直接 fs 调用，
 *       统一在 fs 层改钉，不改断言）。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { syncBuiltinESMExports } from 'node:module';

const HERE = path.dirname(fileURLToPath(import.meta.url));
/** 仓库根目录（scripts/lib → scripts → 根）。 */
const DEFAULT_ROOT = path.resolve(HERE, '..', '..');

const RENDERER_SRC = 'apps/worker-ant-desktop/renderer/src';

/** 原生读取（在安装重定向之前捕获，避免读壳体本身被重定向造成自引用递归）。 */
const NATIVE_READ_FILE_SYNC = fs.readFileSync;

/** 区块组件目录（相对 renderer/src）。 */
const BLOCKS_DIR = 'pages/task-detail';

/**
 * 拼装顺序 = 原单体的自上而下版面顺序（否则「A 在 B 之前」类位置断言会被文件顺序扭曲）：
 *   壳 → 首屏/动作区（Headline）→ 结论段（Conclusion + 段头徽标 Badges）
 *   → 动作条（Action）→ 过程段（Process）→ 证据段（Evidence）→ 收尾段（Close）
 *   → 其余区块（TaskCostSection 等）→ 状态/事件 hook。
 */
const ORDER = [
  'pages/TaskDetailPage.tsx',
  'pages/task-detail/DetailHeadline.tsx',
  'pages/task-detail/DetailConclusion.tsx',
  'pages/task-detail/DetailBadges.tsx',
  'pages/task-detail/DetailAction.tsx',
  'pages/task-detail/DetailProcess.tsx',
  'pages/task-detail/DetailEvidence.tsx',
  'pages/task-detail/DetailClose.tsx',
];
const ORDER_TAIL = ['hooks/useTaskDetailState.ts'];

/** 被重定向的读路径后缀：只认任务详情壳页这一个文件。 */
const TDP_SUFFIX_RE = /renderer[\\/]src[\\/]pages[\\/]TaskDetailPage\.tsx$/;

/** 返回「任务详情面」所有源文件的相对路径（相对 renderer/src），已过滤不存在的。 */
export function taskDetailSourceFiles(ROOT: string = DEFAULT_ROOT): string[] {
  const base = path.join(ROOT, RENDERER_SRC);
  const solid = [...ORDER, ...ORDER_TAIL].filter((f) => fs.existsSync(path.join(base, f)));
  const rest: string[] = [];
  const dir = path.join(base, BLOCKS_DIR);
  if (fs.existsSync(dir)) {
    for (const f of fs.readdirSync(dir).sort()) {
      const rel = `${BLOCKS_DIR}/${f}`;
      if ((f.endsWith('.ts') || f.endsWith('.tsx')) && !solid.includes(rel)) rest.push(rel);
    }
  }
  // 其余区块排在收尾段之后、hook 之前（hook 恒在末尾：状态逻辑不是版面一部分）。
  const tailStart = solid.indexOf(ORDER_TAIL[0]);
  if (tailStart >= 0) return [...solid.slice(0, tailStart), ...rest, ...solid.slice(tailStart)];
  return [...solid, ...rest];
}

let cached: { root: string; text: string } | null = null;

/** 把「任务详情面」所有源文件拼成一份文本（`\n` 连接）；同一 root 只读一次。 */
export function readTaskDetailSource(ROOT: string = DEFAULT_ROOT): string {
  if (cached && cached.root === ROOT) return cached.text;
  const base = path.join(ROOT, RENDERER_SRC);
  const text = taskDetailSourceFiles(ROOT)
    .map((f) => {
      try {
        return NATIVE_READ_FILE_SYNC(path.join(base, f), 'utf-8');
      } catch {
        return '';
      }
    })
    .join('\n');
  cached = { root: ROOT, text };
  return text;
}

/**
 * 把 `fs.readFileSync` 对 `…/renderer/src/pages/TaskDetailPage.tsx` 的读取重定向到
 * 「任务详情面」合并文本（一次性、幂等）。
 *
 * 为什么在 fs 层：历史 rr 的读取封装有 16 种写法（readCode/read/RD/R/readSrc/rd/readFile/app/…），
 * 逐一改调用点既冗长又易漏；在读取原语上改钉等价于「把读旧单体文件换成读详情面」，
 * 断言文本与判据原样不变。调用 `syncBuiltinESMExports()` 以同步
 * `import { readFileSync } from 'node:fs'` / `import * as fs` 的命名导出快照。
 */
export function installTaskDetailSourceRedirect(ROOT: string = DEFAULT_ROOT): void {
  const orig = fs.readFileSync;
  if ((orig as unknown as { __tdpRedirected?: boolean }).__tdpRedirected) return;
  const patched = function (this: unknown, p: unknown, ...rest: unknown[]): unknown {
    if (typeof p === 'string' && TDP_SUFFIX_RE.test(p)) {
      return readTaskDetailSource(ROOT);
    }
    return (orig as (...args: unknown[]) => unknown).apply(this, [p, ...rest]);
  };
  (patched as unknown as { __tdpRedirected?: boolean }).__tdpRedirected = true;
  fs.readFileSync = patched as unknown as typeof fs.readFileSync;
  // 让 ESM 命名导出（`import { readFileSync } from 'node:fs'`）与 namespace 一并跟随。
  syncBuiltinESMExports();
}
