/**
 * zx_20261128_2 B1：JSX `<button>` 的**正确**扫描器。
 *
 * 病根（审计 P0-1）：旧判据用 `/<button\b([^>]*)>/` 取属性——而 `onClick={() => …}` 里的
 * `=>` 自带一个 `>`，正则在那里就把属性截断；随后的"有可见文字即跳过"把整只按钮漏出分母，
 * 于是 214 个纯图标按钮只数到 29 个，并宣称 100% 有可读名。
 *
 * 本模块扫属性时**同时跟踪引号与花括号深度**：只有花括号外、引号外的 `>` 才是标签收尾。
 * 判"有没有可见文字"也同样分三层：字面文字 / 顶层表达式 / 标签内文字。
 *   · 字面文字非空 ⇒ 不是纯图标；
 *   · 顶层表达式是字符串/数字字面量 ⇒ 当作可见文字；
 *   · 顶层表达式含 JSX（如 `{collapsed ? <A/> : <B/>}`）⇒ 视为图标；
 *   · 顶层表达式是标识符（如 `{label}`）⇒ **不确定**，不计入纯图标（宁可漏判，不让 aria-label 覆盖可见文字）。
 */
import fs from 'node:fs';
import path from 'node:path';

export interface ScannedButton {
  /** 文件内 `<button` 的起始偏移 */
  start: number;
  /** 起始标签 `>` 的偏移（含） */
  tagEnd: number;
  /** `</button>` 的起始偏移 */
  closeStart: number;
  /** 起始标签原文（含 `<button` … `>`） */
  attrs: string;
  /** 开闭标签之间的原文 */
  body: string;
  hasLiteralTitle: boolean;
  titleValue: string;
  /** 动态 title 的表达式原文（`title={…}` 里的 `…`）；无则空串 */
  titleExpr: string;
  hasAria: boolean;
  /** 纯图标按钮：无可见文字、且至少有一个 JSX 图标 */
  isIconOnly: boolean;
  /** 有顶层标识符表达式 ⇒ 可能渲染文字，不能安全加 aria-label */
  uncertain: boolean;
}

function skipQuoted(src: string, i: number): number {
  const q = src[i]!;
  let j = i + 1;
  while (j < src.length) {
    if (src[j] === '\\') { j += 2; continue; }
    if (src[j] === q) return j + 1;
    j += 1;
  }
  return src.length;
}

function skipBrace(src: string, i: number): number {
  // src[i] === '{'
  let depth = 0;
  let j = i;
  while (j < src.length) {
    const c = src[j]!;
    if (c === '"' || c === "'" || c === '`') { j = skipQuoted(src, j); continue; }
    if (c === '{') depth += 1;
    else if (c === '}') { depth -= 1; if (depth === 0) return j + 1; }
    j += 1;
  }
  return src.length;
}

/** 从 `<button` 的 `<` 起，找到起始标签收尾的 `>`（跳过引号/花括号里的 `>`）。 */
function findTagEnd(src: string, start: number): number {
  let i = start + '<button'.length;
  while (i < src.length) {
    const c = src[i]!;
    if (c === '"' || c === "'" || c === '`') { i = skipQuoted(src, i); continue; }
    if (c === '{') { i = skipBrace(src, i); continue; }
    if (c === '>') return i;
    i += 1;
  }
  return -1;
}

interface BodyParts {
  text: string;
  hasTag: boolean;
  iconExpr: boolean;
  uncertain: boolean;
}

/** 去掉一段 JSX 里的标签，只留文字/表达式外壳（用于判「表达式里有没有可见文字」）。 */
function stripTagsForText(s: string): string {
  let out = '';
  let i = 0;
  while (i < s.length) {
    const c = s[i]!;
    if (c === '<') {
      let j = i + 1;
      while (j < s.length) {
        const cc = s[j]!;
        if (cc === '"' || cc === "'" || cc === '`') { j = skipQuoted(s, j); continue; }
        if (cc === '{') { j = skipBrace(s, j); continue; }
        if (cc === '>') { j += 1; break; }
        j += 1;
      }
      i = j;
      continue;
    }
    out += c;
    i += 1;
  }
  return out;
}

/** 拆 body：返回字面文字、是否含 JSX、顶层表达式性质。 */
export function analyzeButtonBody(body: string): BodyParts {
  let text = '';
  let hasTag = false;
  let iconExpr = false;
  let uncertain = false;
  let i = 0;
  while (i < body.length) {
    const c = body[i]!;
    if (c === '<') {
      // 跳过整个标签（含属性里的引号/花括号）
      hasTag = true;
      let j = i + 1;
      while (j < body.length) {
        const cc = body[j]!;
        if (cc === '"' || cc === "'" || cc === '`') { j = skipQuoted(body, j); continue; }
        if (cc === '{') { j = skipBrace(body, j); continue; }
        if (cc === '>') { j += 1; break; }
        j += 1;
      }
      i = j;
      continue;
    }
    if (c === '{') {
      const end = skipBrace(body, i);
      const expr = body.slice(i + 1, end - 1).trim();
      // 顶层表达式：含 JSX ⇒ 先看里面有没有可见字面文字，没有才算图标；
      // 纯字面量 ⇒ 可见文字；其余标识符/调用 ⇒ 不确定。
      if (/</.test(expr)) {
        const inner = stripTagsForText(expr);
        if (/(['"`])[^'"`]*[\w一-龥][^'"`]*\1/.test(inner)) text += 'x';
        else iconExpr = true;
      } else if (/^(['"`]).*\1$/s.test(expr) || /^-?\d+(?:\.\d+)?$/.test(expr)) text += 'x';
      else uncertain = true;
      i = end;
      continue;
    }
    text += c;
    i += 1;
  }
  return { text: text.trim(), hasTag, iconExpr, uncertain };
}

/** 扫一个文件的全部 `<button>`。 */
export function scanButtons(src: string): ScannedButton[] {
  const out: ScannedButton[] = [];
  const re = /<button\b/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(src)) !== null) {
    const start = m.index;
    const tagEnd = findTagEnd(src, start);
    if (tagEnd < 0) continue;
    const closeStart = src.indexOf('</button>', tagEnd + 1);
    if (closeStart < 0) continue;
    const attrs = src.slice(start, tagEnd + 1);
    const body = src.slice(tagEnd + 1, closeStart);
    const titleM = attrs.match(/\btitle\s*=\s*(?:"([^"]*)"|'([^']*)')/);
    const hasLiteralTitle = Boolean(titleM);
    const titleValue = titleM ? String(titleM[1] ?? titleM[2] ?? '') : '';
    let titleExpr = '';
    const tExpr = attrs.match(/\btitle\s*=\s*\{/);
    if (tExpr) {
      const at = tExpr.index! + tExpr[0].length - 1;
      const end = skipBrace(attrs, at);
      titleExpr = attrs.slice(at + 1, end - 1).trim();
    }
    const hasAria = /\baria-label(?:ledby)?\s*=/.test(attrs);
    // `role="switch"` 是自定义控件，不是「图标按钮」——不计入本条判据（它的可读名另属控件标签）。
    const isSwitch = /\brole\s*=\s*["']switch["']/.test(attrs);
    const parts = analyzeButtonBody(body);
    const isIconOnly = !isSwitch && (parts.hasTag || parts.iconExpr) && parts.text === '' && !parts.uncertain;
    out.push({
      start, tagEnd, closeStart, attrs, body,
      hasLiteralTitle, titleValue, titleExpr, hasAria, isIconOnly,
      uncertain: parts.uncertain,
    });
    re.lastIndex = closeStart;
  }
  return out;
}

/** 递归收集 renderer 下全部 .tsx */
export function tsxFiles(dir: string, out: string[] = []): string[] {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) tsxFiles(p, out);
    else if (e.name.endsWith('.tsx')) out.push(p);
  }
  return out;
}

/** 纯图标按钮的兜底可读名：按图标组件名派生；查不到返回空串（调用方须人工补）。 */
export const ICON_LABEL: Readonly<Record<string, string>> = {
  X: '关闭',
  ChevronDown: '展开',
  ChevronUp: '收起',
  ChevronRight: '展开',
  ChevronLeft: '折叠',
  ChevronsLeft: '全部折叠',
  ChevronsRight: '全部展开',
  RefreshCw: '刷新',
  RefreshCcw: '刷新',
  Play: '执行',
  Pause: '暂停',
  RotateCcw: '恢复',
  Trash: '删除',
  Trash2: '删除',
  Pencil: '编辑',
  PenLine: '编辑',
  Edit: '编辑',
  Check: '标记完成',
  CheckCircle2: '已完成',
  Cpu: '查看端点',
  CornerUpLeft: '回复',
  Plus: '添加',
  Minus: '移除',
  Search: '搜索',
  Eye: '预览',
  EyeOff: '隐藏',
  Copy: '复制',
  Clipboard: '复制',
  ClipboardList: '清单',
  Maximize2: '全屏',
  Minimize2: '退出全屏',
  ArrowLeft: '返回',
  ArrowRight: '下一步',
  ArrowUp: '上移',
  ArrowDown: '下移',
  LayoutList: '列表视图',
  Columns: '看板视图',
  LayoutGrid: '卡片视图',
  History: '历史',
  Settings: '设置',
  MoreHorizontal: '更多',
  MoreVertical: '更多',
  Ellipsis: '更多',
  Send: '发送',
  Download: '下载',
  Upload: '上传',
  ExternalLink: '打开',
  Bell: '通知',
  Filter: '筛选',
  Info: '说明',
  AlertTriangle: '警告',
  Menu: '菜单',
  Star: '收藏',
  Bookmark: '收藏',
  FileText: '文档',
  Image: '图片',
  Link: '链接',
  Link2: '链接',
  Folder: '文件夹',
  Paperclip: '附件',
  Loader2: '处理中',
  Loader: '处理中',
  Sparkles: '智能建议',
  Bot: '智能体',
  User: '用户',
  LogOut: '退出',
  Calendar: '日期',
  Clock: '时间',
  Zap: '快捷操作',
  CircleHelp: '帮助',
  HelpCircle: '帮助',
  PanelLeftClose: '收起侧栏',
  PanelLeftOpen: '展开侧栏',
};

/** 从按钮 body 里取图标组件名（按出现顺序）。 */
export function iconNamesIn(body: string): string[] {
  const names: string[] = [];
  for (const m of body.matchAll(/<([A-Z][A-Za-z0-9_]*)\b/g)) names.push(m[1]!);
  return names;
}

/** 为纯图标按钮派生可读名；无法派生返回 null。 */
export function deriveAriaLabel(btn: ScannedButton): string | null {
  if (btn.hasLiteralTitle && btn.titleValue.trim()) return btn.titleValue.trim();
  for (const n of iconNamesIn(btn.body)) {
    const label = ICON_LABEL[n];
    if (label) return label;
  }
  return null;
}
