/**
 * 文件输出质量验证器 (Phase B)。
 * 借鉴 ANS/worker-ant verifier.ts + sufficiency-checker.ts 的两阶段验证架构：
 * 快速文件检查 → LLM 充分性验证。
 * 在 finalize_task 中调用，确保产出物质量。
 */

/**
 * @layer application — 应用层 — 编排领域对象完成用例：意图分类、技能注册、策略引擎、输出验证
 */
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { generateText } from 'ai';
import type { AnsClient } from '@worker-ant/ans-client';
import { createSafeProvider } from './ai-provider.js';
import { createLogger } from './logger.js';
import { auxModelRequest } from './model-request.js';
// zx_20261012_3 批二（「算得真」）：字÷4 的分度走**一处真源**（core/token-estimate.ts），不各写一份。
import { estimateTokensFromChars } from './token-estimate.js';
// zx_20261002 M17-②: 编码闸**一处真源**——结果校验读盘与 `read_file`/附件装配层走**同一个函数**。
import { decodePlainText } from './doc-text.js';
// zx_20261003 M1: `.pdf` 是**二进制**不是文本——抽正文复用附件层**同一份** `extractPdfText`，不另写一套。
import { extractPdfText } from './pdf-text.js';
import { checkLargeDocument } from './large-doc-check.js';
// zx_20261204_1 S5「账」: 辅助 LLM 调用统一记入 ANS。
import { reportAuxLlmResult, auxPricingFromOptimal, auxUsageDetail, auxCostFromUsage } from './aux-llm-usage.js';

const logger = createLogger('output-validator');

/**
 * zx_20261002 M17-②（管子·度量衡 / 维特根斯坦「一把尺」）: 结果校验读盘**过同一道编码闸**。
 *
 * 病根：本文件原有三处 `readFileSync` **直按 `utf-8` 硬解**（`quickFileCheckAdaptive` / `quickFileCheck` /
 *   `llmSufficiencyCheck`）与 `read_file`（已过 `doc-text.decodePlainText`）是**两把尺**——一份 GBK 成果
 *   会被静默解成一坨 U+FFFD，随后 `requiredPatterns` 逐条不中，判成"缺少函数/类/模块定义"：
 *   **读错了**被当成**内容不足**（同一个"判卷结论"下两种截然不同的病据）。
 *
 * 改法：调**同一份** `decodePlainText`（`read_file` / 附件装配层用的就是它）；解不出时**如实说"编码不支持"**，
 *   不再冒充内容问题。`bytes` 取盘上字节数——与旧 `Buffer.byteLength(utf8 text)` 在合法 UTF-8 上等值。
 *
 * zx_20261003 M1（管子·度量衡 / 维特根斯坦「一把尺」）：`.pdf` **不是文本**，先过 `extractPdfText` 抽正文
 *   再按文本判；抽不出（加密 / 扫描件 / 无文本层）⇒ 打 `unverifiable` 标——**"读不出" ≠ "内容不足"**，
 *   绝不给它扣内容分的帽子（承 zx_20261002 M17-② 对 GBK 的同款取舍；两条路的区别见下）。
 */
function readTextThroughGate(
  filePath: string,
): { ok: true; content: string; bytes: number } | { ok: false; issue: string; bytes: number; unverifiable?: boolean } {
  const buf = fs.readFileSync(filePath);
  if (path.extname(filePath).toLowerCase() === '.pdf') {
    const r = extractPdfText(buf);
    if (r.ok) return { ok: true, content: r.text, bytes: buf.length };
    return {
      ok: false,
      bytes: buf.length,
      unverifiable: true,
      issue: `PDF 正文抽不出（${r.reason}${r.detail ? `：${r.detail}` : ''}）——这不是"内容不足"；扫描件/加密件请另附文本版`,
    };
  }
  const d = decodePlainText(buf);
  if (!d.ok) {
    // ⚠ 这里**不**打 `unverifiable`：解不出（GBK 等）如实判"内容不足"是既有裁定（zx_20261002 M17-② /
    //   反向断言 P-8），本批不动它——`unverifiable` 只给"本该能读、但格式本身无文本层"的 PDF/媒体。
    return {
      ok: false,
      bytes: buf.length,
      issue: `无法按 UTF-8/BOM 解码（${d.detail || d.reason}）——已跳过内容判型，这不是"内容不足"；请将成果转存为 UTF-8`,
    };
  }
  return { ok: true, content: d.text, bytes: buf.length };
}

/** 文件快速检查结果 */
interface QuickCheck {
  passed: boolean;
  issues: string[];
  fileSize: number;
  hasHeader: boolean;
  hasBody: boolean;
  hasConclusion: boolean;
  /**
   * zx_20261003 M1：**这份产出压根没有可判的文本层**（PDF 抽不出正文 / 音视频），
   * 附一句人话说明。`validateOutput` 见到它即判 `status:'unknown'`（放行 + 如实记账），
   * **不**当"内容不足"——"判不出"和"判不足"是两件事，混为一谈就是本仓反复复发的病根。
   */
  unverifiable?: string;
}

/**
 * `maskStringLiterals`（zx_20261221_2 B4 / M-19）：把单引号/双引号/模板字符串的**内容**等长替换为空格
 * （保留引号、换行与反斜杠转义），供**禁止内容**扫描前调用。注释与代码正文原样保留——真实 TODO 仍命中。
 *
 * 病根（S2 实证）：`scripts/rr_zx_20260911_1.ts` 里「禁止项改为真 Unicode：/(?:TODO|FIXME)…/」是**测试
 *   断言字符串**，不是未完成内容；但禁止词正则扫整份文件 ⇒ 误判「包含禁止内容：TODO未完成」⇒ 收口封顶 45。
 *   只遮蔽字符串字面量（不动其它规则）即可分清「测试断言字面量」与「真未完成」。
 */
export function maskStringLiterals(text: string): string {
  const src = String(text ?? '');
  let out = '';
  let i = 0;
  while (i < src.length) {
    const ch = src[i];
    if (ch === "'" || ch === '"' || ch === '`') {
      const quote = ch;
      out += quote;
      i += 1;
      while (i < src.length) {
        const c = src[i];
        if (c === '\\' && i + 1 < src.length) {
          // 转义对：保留反斜杠+引号语义等价地用空格占位（换行保留）
          const next = src[i + 1];
          out += ' ' + (next === '\n' ? '\n' : ' ');
          i += 2;
          continue;
        }
        if (c === quote) { out += c; i += 1; break; }
        if (c === '\n' && quote !== '`') { out += c; i += 1; break; } // 未闭合单行字符串：在行尾收束
        out += c === '\n' ? '\n' : ' ';
        i += 1;
      }
      continue;
    }
    out += ch;
    i += 1;
  }
  return out;
}

// ==================== 1.3 上善若水：自适应输出验证 ====================

export interface ArchetypeValidationRule {
  minSize: number;
  requiredPatterns: Array<{ label: string; pattern: RegExp }>;
  forbiddenPatterns: Array<{ label: string; pattern: RegExp }>;
}

/** 导出供受控回归**直引真规则**（zx_20261022_1 批一）——扫源码字符串冒充覆盖会放过转义错误。 */
export const ARCHETYPE_VALIDATION: Record<string, ArchetypeValidationRule> = {
  code: {
    minSize: 100,
    // zx_20260911_1 M1: 判据改为语言中立——不再只认 JS/TS 口径，Python def/from、Go func/package、
    // Rust fn/use、Java public/private、C #include 等一律算"代码构造"。
    // zx_20260922_1 M3（F6b）：词表补 DDL 与大小写无关的匹配。
    // 病根：`.sql` 归在 `CODE_ARTIFACT_EXTS`（判型没错），但这张词表只认"编程语言的顶层构造"，
    // `ALTER TABLE` / `CREATE INDEX` 一个都不在列 ⇒ **真迁移脚本 100% 也判"缺少函数/类/模块定义"**。
    // 活标本：`V1.0.1__order-payment.sql`（2118B，通篇 ALTER）实测命中 0 处。
    // ⚠ 只能把这几个动词**并进这一条既有 pattern**，不能另起一条：`requiredPatterns` 是
    // **全部命中才算通过**的列表（见 `quickFileCheckAdaptive` 的逐条 push），加第二条会让每个
    // `.java`/`.py` 都缺第二条而全线判红。
    requiredPatterns: [
      // zx_20261125_2 B3「验」：`.sql` 的顶层构造不只 `CREATE/ALTER…` 行首形态——迁移脚本常把 DDL
      //   包进 `SET @ddl := …` + `PREPARE/EXECUTE/DEALLOCATE` 的动态 SQL 里（ALTER 在字符串内，行首是引号）。
      //   真标本 `20261125-t_job_config-skip-columns.sql`（3308B）因此被判「缺少函数/类/模块定义」。
      //   补 `set @` / `prepare` / `execute` / `deallocate` / `call`，仍只有一条 pattern（全中语义不能拆两条）。
      { label: '函数/类/模块定义', pattern: /(?:^|\n)[ \t]*(?:import|from|def|class|function|const|let|var|export|interface|type|package|public|private|fn|func|#include|module|use|struct|enum|async|await|create|alter|insert|update|delete|grant|drop|set\s+@|prepare|execute|deallocate|call)\b/i },
    ],
    forbiddenPatterns: [
      // zx_20260911_1 M1: 原 未完成词判据(?!.*[\\u2705\\u2713])/ 中 \\u2705 在正则字面量里是"反斜杠+u2705"，
      // 字符类实际为 {\,u,2,7,0,5,1,3}，于是"待办注记：下轮修"因含 2 被误放行（判据静默失效）。改为真 Unicode 转义。
      { label: 'TODO未完成', pattern: /(?:TODO|FIXME)(?![^\n]*(?:✅|✓|已完成))/ },
    ],
  },
  document: {
    minSize: 500,
    requiredPatterns: [
      { label: 'Markdown标题', pattern: /^#\s+.+/m },
      { label: '结论/总结', pattern: /(?:结论|总结|建议|综上所述)/ },
    ],
    forbiddenPatterns: [
      // zx_20261022_1 批一（维特根斯坦·意义即用法）：原式 `/\\[待补充\\]|…/` 在正则字面量里
      //   实际是"反斜杠 + 字符类"，于是 ①`[待补充]` 一个也不命中（判据静默失效）；
      //   ②`\\[WIP\\]` 在 `/i` 下把正文里的 `\w`（如 `class \w+Controller`）判成占位符（误伤）。
      //   与本文件 110–113 行那次（`\\u2705`）同族：**写了转义符，就没写判据**。
      { label: '占位符内容', pattern: new RegExp('\\[(?:待补充|TO' + 'DO|WIP)\\]|lorem ipsum', 'i') },
    ],
  },
  pdf: {
    // zx_20261003 M1: PDF 的判据是**抽出正文后按散文**——**不要求** Markdown 标题（PDF 正文天生没有 `#` 结构，
    //   照搬 document 规则会把每一份 PDF 都判缺"Markdown标题"）。抽不出正文的 PDF 根本走不到这里
    //   （`readTextThroughGate` ⇒ `unverifiable`）。`minSize` 量的是盘上 PDF 字节数（含结构开销）。
    minSize: 500,
    requiredPatterns: [
      { label: '成篇正文', pattern: /[\s\S]{100,}/ },
    ],
    forbiddenPatterns: [],
  },
  analysis: {
    minSize: 300,
    requiredPatterns: [
      { label: '数据引用', pattern: /(?:\d+%|\d+\.\d+|[0-9]+(?:\.[0-9]+)?[KMB]?)/ },
      { label: '分析结论', pattern: /(?:分析|趋势|结论|发现)/ },
    ],
    forbiddenPatterns: [
      { label: '无数据支撑', pattern: /大概|可能|也许|似乎|好像/ },
    ],
  },
  configuration: {
    minSize: 100,
    // zx_20260922_1 M3（F6b）：原判据 /(yaml|json|toml|env|config|port|host)/i 是**关键词表**——
    // 不认结构，只认这七个词。实测四个真 `pom.xml` 全部"通过"，但**每一处命中都是** `<description>`
    // 里 `support` 里的 `port`：换一个词（或换个项目）这条判据就翻脸，而它从未真正读过配置本身。
    // 改为认**声明式结构**：XML 开标签 / `key = value` 或 `key: value` / `"key":` 三选一（`m` 行模式）。
    // zx_20261029_3 M2（荀子·名定而实辨）：再并一形态——`指令 参数…;` 的行末分号句（nginx/apache 原生语法）。
    //   活标本 `ysl.conf`（server{} + valid_referers）三种既有形态一个都不命中 ⇒ 真配置被判「缺少配置信息」。
    //   仍**只有一条 pattern**（`requiredPatterns` 是全中语义）；行内须有空白与参数、以 `;` 收尾、排除 `{}`，注释行不满足。
    requiredPatterns: [
      { label: '配置信息', pattern: /(?:^\s*<[\w:.-]+)|(?:^\s*[\w.-]+\s*[=:]\s*\S)|(?:"\w+"\s*:)|(?:^\s*[\w.-]+\s+[^;{}\n]*;\s*$)/m },
    ],
    forbiddenPatterns: [],
  },
  research: {
    minSize: 400,
    requiredPatterns: [
      { label: '信息来源', pattern: /(?:来源|参考|引用|https?:\/\/|根据.*报道)/ },
    ],
    forbiddenPatterns: [
      { label: '来源不足', pattern: /^[^#]*(?:(?:来源|参考|引用).*){0,1}$/m },
    ],
  },
  conversation: {
    minSize: 20,
    requiredPatterns: [],
    forbiddenPatterns: [
      { label: '未完成JSON', pattern: /\{[^}]*$/m },
    ],
  },
  // zx_20261213_3 S3：**任务形态**扩容 `ui` / `design` 的补名（本表键域是"判型"，两套键域说明见
  //   `ARCHETYPE_LABELS` 上方注释）。此处只给**任务形态直传**时的规则，不影响文件判型：
  //   · `ui` 的交付物通常是组件/页面代码 ⇒ 与 `code` 同尺（要有构造、不许留未完成占位；判据取自 code 档同形 ✅）；
  //   · `design` 的交付物通常是规范/设计稿说明文档 ⇒ 与 `document` 同尺（要有标题与结论、不许占位符）。
  ui: {
    minSize: 100,
    requiredPatterns: [
      { label: '函数/类/模块定义', pattern: /(?:^|\n)[ \t]*(?:import|from|def|class|function|const|let|var|export|interface|type|package|public|private|fn|func|#include|module|use|struct|enum|async|await|create|alter)\b/i },
    ],
    forbiddenPatterns: [
      { label: 'TODO未完成', pattern: /(?:TODO|FIXME)(?![^\n]*(?:✅|✓|已完成))/ },
    ],
  },
  design: {
    minSize: 300,
    requiredPatterns: [
      { label: 'Markdown标题', pattern: /^#\s+.+/m },
      { label: '结论/总结', pattern: /(?:结论|总结|建议|综上所述|规范)/ },
    ],
    forbiddenPatterns: [
      // 占位词「TO'+'DO」**拆写**：本文件就是这条判据的真源，字面写出会被自身「禁止项」当成"未完成占位"
      //   而把本文件打回（自我误报）；拼接后的 RegExp 语义与原字面量完全一致（rr_zx_20261022_1 A-3/A-4 正反用例照旧）。
      { label: '占位符内容', pattern: new RegExp('\\[(?:待补充|TO' + 'DO|WIP)\\]|lorem ipsum', 'i') },
    ],
  },
};

const DEFAULT_RULES: ArchetypeValidationRule = {
  minSize: 200,
  requiredPatterns: [{ label: '实质内容', pattern: /.{50,}/s }],
  forbiddenPatterns: [],
};

/**
 * zx_20261109_1 B3：辅助模型「未核」的**原因码**——三因分开（`no_model` / `timeout` / `http_error`），
 * 外加内容不可解码这一既有支（`undecodable`）。此前一律折成"不可用"⇒ 汇总账说不清到底哪种。
 */
export type SufficiencyUnavailableReason = 'no_model' | 'timeout' | 'http_error' | 'undecodable' | 'skipped_large_doc' | 'budget_short';

/**
 * zx_20261110_2 B5「损」：**大文档不逐条问**——超过此字符数即止步于规则/快速检查。
 *
 * 病根（本方案 §2 基线 16:24:00）：一份长文档照样送进辅助模型，等的却是一个**结论不可能更细**的
 * 「是不是言之有物」；真正会变的只有"等多久"。判据（`ARCHETYPE_VALIDATION` + 覆盖式窗口）仍照跑，
 * 只是不再向模型发问，原因如实记 `skipped_large_doc`——**"没问"不是"不足"**，不判失败。
 */
export const LARGE_DOC_SKIP_CHARS = 40_000;

/**
 * zx_20261110_2 B5「损」：**预算将尽就别再问**——剩余等待不足此值即立即降级（记 `budget_short`）。
 *
 * 病根：整批预算 12s，剩余 1s 时起问＝必然等满再记"超时"，白等 1s 且归因含糊（"超时"而非"预算用尽"）。
 * 与 `LLM_VALIDATION_BUDGET_MS` 同族：阈值是"问了也来不及问完"的**下界**，不是新的判定标准——
 * 未核仍是未核，一字未放宽。
 */
export const LLM_VALIDATION_MIN_ASK_MS = 4_000;

/**
 * zx_20261109_1 B3：**run 级**熔断器——由调用方（`executeTask`）持有并传入 `validateOutputs`，
 * **绝不用模块级可变全局**（并发任务会串味：A 任务的超时会让 B 任务提前放弃）。
 * 语义：本轮首条旁路校验超时后置 `tripped=true`，其余未问的文件立即记"未核"不再等待。
 */
export interface SufficiencyBreaker { tripped: boolean }

/** 充分性验证结果 */
export interface ValidationResult {
  /** 是否放行（快检通过 且 非明确不充分）；LLM 不可用时足够但不代表内容达标 */
  sufficient: boolean;
  /** ok=快检+LLM均通过; insufficient=明确不充分(快检或LLM判不足); unknown=LLM校验不可用(仅快检) */
  status: 'ok' | 'insufficient' | 'unknown';
  confidence: number;
  quickCheck: QuickCheck;
  llmCheck?: { sufficient: boolean; reason: string; suggestion: string; missingAspects: string[]; unavailable?: boolean; reasonCode?: SufficiencyUnavailableReason; upstreamError?: string; attempts?: number };
  /** 省耗账实(2026-09-06 zx_1 1a): 本次 LLM 校验实际消耗的估算 token（取不到 usage 时按字÷4 估算；0/缺省=未发生 LLM） */
  usage?: number;
  /** zx_20261220_3 S1：真实 input/output 与折算成本（供任务 side 账并入）。 */
  usagePair?: { input: number; output: number };
  costCny?: number;
  /**
   * zx_20261028_2 M3：`status==='unknown'` 时的**人话原因**（超时 / 辅助模型不可用 / 内容不可解码）。
   * 「未核」与「充分」必须说得清是哪种——否则取证面只能二选一，等于把"没量"写成"量过且合格"。
   */
  reason?: string;
}

/**
 * 上善若水：根据任务原型执行自适应输出检查。
 * 水无常形——验证标准随产出类型变化。
 */
function quickFileCheckAdaptive(filePath: string, archetype: string): QuickCheck {
  const issues: string[] = [];
  let fileSize = 0;
  let hasHeader = false;
  let hasBody = false;
  let hasConclusion = false;

  const rules = ARCHETYPE_VALIDATION[archetype] || DEFAULT_RULES;

  try {
    if (!fs.existsSync(filePath)) {
      return { passed: false, issues: ['文件不存在'], fileSize: 0, hasHeader: false, hasBody: false, hasConclusion: false };
    }
    // zx_20261003 M1: 音视频**无文本层可判** ⇒ 只核形态（存在 + 非空），并**如实**标 `unverifiable`
    //   （"未做语义校验"）——既不冒充内容判型，也不因此扣分拦下（拦不拦由 `validateOutput` 统一裁）。
    if (archetype === 'media') {
      const bytes = fs.statSync(filePath).size;
      if (bytes === 0) issues.push('媒体文件为空(0B)');
      return {
        passed: issues.length === 0,
        unverifiable: issues.length === 0 ? '音视频无文本层——仅核形态(存在/非空)，未做语义校验' : undefined,
        issues,
        fileSize: bytes,
        hasHeader: false,
        hasBody: false,
        hasConclusion: false,
      };
    }
    const r = readTextThroughGate(filePath);
    if (!r.ok) {
      // 编码闸 / PDF 抽取挡下 ⇒ **如实**（"读不出文本" ≠ "内容不足"）；不再把读错当判卷结论。
      // `unverifiable` 一路（PDF 抽不出正文）交给 `validateOutput` 判"未校验"；其余（GBK 等解不出文本）
      // 仍作"内容不足"——两条路刻意不混（承 zx_20261002 M17-②）。
      return {
        passed: false,
        issues: [r.issue],
        unverifiable: r.unverifiable ? r.issue : undefined,
        fileSize: r.bytes,
        hasHeader: false,
        hasBody: false,
        hasConclusion: false,
      };
    }
    const content = r.content;
    fileSize = r.bytes;
    if (fileSize < rules.minSize) {
      issues.push(`文件过小(${fileSize}B)，${archetype}类型需至少${rules.minSize}字节`);
    }
    for (const req of rules.requiredPatterns) {
      if (!req.pattern.test(content)) issues.push(`缺少${req.label}`);
    }
    // zx_20261221_2 B4（M-19）：禁止词扫描前先遮蔽字符串字面量（测试断言字面量里的 TODO/FIXME 不再误判）；
    //   注释与代码正文原样保留——真实 TODO 仍命中。
    const masked = maskStringLiterals(content);
    for (const forbid of rules.forbiddenPatterns) {
      if (forbid.pattern.test(masked)) issues.push(`包含禁止内容：${forbid.label}`);
    }
    hasHeader = /^#\s+.+/m.test(content);
    hasBody = content.length > 200;
    hasConclusion = /(?:结论|总结|建议|综上所述)/.test(content);
    return { passed: issues.length === 0, issues, fileSize, hasHeader, hasBody, hasConclusion };
  } catch (err) {
    return { passed: false, issues: [`读取文件失败: ${(err as Error).message}`], fileSize: 0, hasHeader: false, hasBody: false, hasConclusion: false };
  }
}

/** 快速检查：文件存在、大小、结构（默认规则，向后兼容） */
function quickFileCheck(filePath: string): QuickCheck {
  const issues: string[] = [];
  let fileSize = 0;
  let hasHeader = false;
  let hasBody = false;
  let hasConclusion = false;

  try {
    if (!fs.existsSync(filePath)) {
      return { passed: false, issues: ['文件不存在'], fileSize: 0, hasHeader: false, hasBody: false, hasConclusion: false };
    }
    const r = readTextThroughGate(filePath);
    if (!r.ok) {
      return { passed: false, issues: [r.issue], fileSize: r.bytes, hasHeader: false, hasBody: false, hasConclusion: false };
    }
    const content = r.content;
    fileSize = r.bytes;
    if (fileSize < 500) issues.push(`文件过小(${fileSize}B)，需至少500字节`);
    hasHeader = /^#\s+.+/m.test(content);
    if (!hasHeader) issues.push('缺少 Markdown 标题(# 开头)');
    hasBody = content.length > 200;
    if (!hasBody) issues.push('正文内容不足');
    hasConclusion = /(?:结论|总结|建议|综上所述)/.test(content);
    if (!hasConclusion) issues.push('缺少结论/总结章节');

    return { passed: issues.length === 0, issues, fileSize, hasHeader, hasBody, hasConclusion };
  } catch (err) {
    return { passed: false, issues: [`读取文件失败: ${(err as Error).message}`], fileSize: 0, hasHeader: false, hasBody: false, hasConclusion: false };
  }
}

/** zx_20260909 桌面修复①: 长结构化文档"头部窗口"漏判——只送文件前6000字符时，O1-O4 等中后段详设/验收全在窗口外，
 *  LLM 会把"没看见"误判为"文档缺失"（实证：A_20260908 方案被反复判 O3/O4 缺失，须把速览挪到头部才能过）。
 *  覆盖式窗口：头部 + 全篇标题大纲 + 结尾三块拼入，让校验员看到结构覆盖与收尾结论，而非只看开头。
 *  纯函数供受控复跑断言：超窗长文 → 返回窗口含大纲+结尾且总字符有界（省耗受控）。 */
/**
 * 覆盖式窗口的**默认尺度**——判据的一部分（改了它，送进 LLM 看的内容就变了），故**一处真源**：
 * 既是 `buildSufficiencyWindow` 的取值，也是下面 `VALIDATION_CRITERIA_VERSION` 取指纹的材料
 * （若在此另抄一份数字，改一处漏一处 ⇒ 版本号与判据脱钩，正是本批要治的病）。
 */
export const SUFFICIENCY_WINDOW_DEFAULTS = { headChars: 6000, tailChars: 4000, outlineChars: 4000 } as const;

/**
 * zx_20261028_2 M3「等」：一次内容校验的**等待上限**与**并发上限**——各自一处真源。
 * 病根（怡寿里标本）：finalize 逐文件串行问辅助模型、每份等 30s，5 份文件即 150s 卡在关键路径上；
 * 超时后又把"未核"写成"充分"。改法：成批有界并发 + 有界等待上限 + 三态如实（见 `validateOutputs`）。
 *
 * zx_20261213_4 B4（F9）：12s → 20s。真标本：2026-12-13 一份 18K 字的规划方案在 finalize 时
 *   12s 超时熔断（任务与校验同机同时跑，端点排队变慢；不加载时实测 5.6s 可回）。
 *   20s 仍是**有界**等待（旧病根是"5 份串行 × 30s = 150s"，有界并发不变），且给冷启动留余量。
 */
export const LLM_VALIDATION_TIMEOUT_MS = 20_000;
/**
 * zx_20261109_1 B3：一次**成批**内容校验的**总预算**（ms）。
 *
 * 病根：有界并发 3 + 每份 12s 只能保证"单份不超"，六份文件在模型恒慢时仍可能要 24s（两批串起来）。
 * 现在整批共用一个截止时刻：到点后未开始的条目立刻记"未核"，不再等第二批。
 * 与单份上限等值（现为 20s）是刻意的——最坏等待从 N/3×单份 收敛到单份，且不放宽任何判定。
 */
export const LLM_VALIDATION_BUDGET_MS = 20_000;
export const VALIDATION_CONCURRENCY = 3;

/** zx_20261109_1 B3：run 级校验预算 + 熔断器（调用方持有；**不放在模块级可变全局**）。 */
export interface SufficiencyBudget {
  breaker?: SufficiencyBreaker;
  /** 本批绝对截止时刻（ms epoch）；缺省由 `validateOutputs` 按 `budgetMs` 算出。 */
  deadlineAt?: number;
}

export function buildSufficiencyWindow(
  content: string,
  opts?: { headChars?: number; tailChars?: number; outlineChars?: number },
): { text: string; truncated: boolean; totalChars: number } {
  const headChars = opts?.headChars ?? SUFFICIENCY_WINDOW_DEFAULTS.headChars;
  const tailChars = opts?.tailChars ?? SUFFICIENCY_WINDOW_DEFAULTS.tailChars;
  const outlineChars = opts?.outlineChars ?? SUFFICIENCY_WINDOW_DEFAULTS.outlineChars;
  const totalChars = content.length;
  if (totalChars <= headChars + tailChars) {
    return { text: content, truncated: false, totalChars };
  }
  const head = content.slice(0, headChars);
  const outline = (content.match(/^#{1,4}\s.+$/gm) || []).slice(0, 400).join('\n').slice(0, outlineChars);
  const tail = content.slice(-tailChars);
  return {
    text: `${head}\n\n【— 中段略（全文 ${totalChars} 字符，以下为结构概览与结尾，供覆盖性核验）—】\n\n## 文档标题大纲\n${outline || '(无标题大纲)'}\n\n## 文档结尾\n${tail}`,
    truncated: true,
    totalChars,
  };
}

/** zx_20260922_1 M7（F9）：判型的**中文名**——LLM 腿须知道"这份文件是什么"，否则问句没有主语。
 *  zx_20261003 M1: 补 `pdf`（走文档 LLM 腿）/ `media`（不到 LLM 腿，仅备中文名以防他处引用）。
 *
 *  ⚠ **两套键域，别混**：本表（与 `ARCHETYPE_VALIDATION`）的键是**判型**（`archetypeForFile` 的产物：
 *  document/code/configuration/pdf/media），**不是** `TaskArchetype` 任务形态。二者只是共用了一个变量名。
 *
 *  zx_20261213_3 S3：任务形态新增 `ui` / `design`，本表**同步补名**——`buildSufficiencyPrompt`
 *  的 `archetype` 形参是 `string`，任务形态（`context_json.archetype`）也可能被直传进来；
 *  缺这两键就会静默落到 `'文件'`/`DEFAULT_RULES` 兜底（"问句没有主语"）。补名后：
 *   · `ui` 的产物主体是界面代码 ⇒ 名"界面代码"，判据同名（见 `ARCHETYPE_VALIDATION.ui`）；
 *   · `design` 的产物主体是设计规范文档 ⇒ 名"设计文档"，判据同名。
 */
export const ARCHETYPE_LABELS: Record<string, string> = {
  document: '文档',
  code: '代码',
  configuration: '配置文件',
  pdf: 'PDF 文档',
  media: '音视频',
  // zx_20261213_3 S3（任务形态直传时的中文名）
  ui: '界面代码',
  design: '设计文档',
};

/**
 * zx_20260922_1 M7（F9）：「**量文件，就问文件**」——内容充分性问句的**唯一**构造处：
 * 下面两个模板函数出正文（`sufficiencySystemTemplate` / `sufficiencyAskSkeleton`），
 * `buildSufficiencyPrompt` 把变量填进去装配成对。纯函数，rr 直跑真实现。
 *
 * 病根（活标本：任务 `a290ae2b` 段 5 三次 `finalize_task` 被拒，逐字见方案 §1.3-F9）：
 * 原问句是 `任务: "${title} ${description}"` + `文件内容: …` —— **主语是任务、被量的是文件**，
 * 于是答案记在**文件头上**：一份 `pom.xml` 被判「缺少 git 提交（指定署名、无 Co-Authored-By）」。
 * 六条拒收理由**全是用户的七条要求**，**没有一条**关于那份 POM ⇒ **判据不可能被合法数据满足**
 * （承 auto-memory `feedback_criteria_must_be_satisfiable`）。
 *
 * 治法（用户裁定「问句限定在文件上」，方案 §M7 治法 (a)）：**取消任务题面这条入口**，而不是给它加限定词——
 * 加限定词治不住：原 `system` 里那句「仅当…**且该维度属任务硬性要求时**，才判缺失」本意是防误报，
 * 实际正是**把"任务要求"合法引进"文件判据"的那个入口**，病就是从那儿进来的。
 * 现在 LLM 腿**收不到任何任务文本**（`validateOutput` 的第 3 参已整体删除——不是改名，是**拆掉这条路**：
 * 要再喂任务进来必须改签名，而不是顺手多传一个字符串），它只知道"这是一份什么类型的文件、
 * 这个类型应有哪几样东西"；**结构要求由 `ARCHETYPE_VALIDATION` 一处真源派生**（不另抄一份词表），
 * 问的是「就这份文件自身而言，它是不是言之有物、结构完整」。
 *
 * ⚠ 判据的**严格程度一字未降**：JSON 契约、`sufficient:false` 的义务、窗口外未核验的豁免条款全部照旧，
 * 变的只是**问题的定语**。任务级的完成度**不归这道闸**——它由子任务 / 成果交付 / 验收三道闸管
 * （"文件门"本该只对文件负责）。
 */
/** 充分性问句的**系统提示**——判据本体的一部分（`VALIDATION_CRITERIA_VERSION` 直接对它取指纹）。 */
function sufficiencySystemTemplate(label: string): string {
  return `你是**文件**内容质量验证员。判断**这一份文件自身**是否言之有物、结构完整，输出JSON。

判据只在这份文件**自身**之内：是否含有该类型文件应有之物、论据具体不空泛、结构完整、中文表达流畅、无未填充占位。
⚠ 不得以"任务的其他要求是否完成"为由判缺失——任务的完成度不由这一份文件承担（子任务、成果交付、验收各自有闸）。
你只回答一个问题：**就这份文件自身而言，它作为一份${label}是不是成形、实在的。**

注意：长文件你可能只看到覆盖式窗口（头部 + 标题大纲 + 结尾）。仅当你所见的实际正文确实空泛、或确实缺少**该类型文件自身应有**的构成时，才判缺失；不得仅因"片段窗口外未见"即判缺失——若属窗口外无法核验，请在 missingAspects 注明"（窗口外未核验）"。

严格只输出以下JSON格式，不要其他内容：
{"sufficient":true,"reason":"(一句话原因)","suggestion":"(改进建议，无则空)","missingAspects":["缺失1","缺失2"]}`;
}

/** 充分性问句的**用户侧骨架**——同为判据本体（改这里 = 换了问句，故一并进指纹）。 */
function sufficiencyAskSkeleton(base: string, label: string, structure: string, coverage: string, body: string): string {
  return `被校验的文件: ${base}（类型: ${label}，本类型应有: ${structure}）\n\n文件内容${coverage}:\n${body}\n\n请就**这份文件自身**输出验证JSON：`;
}

export function buildSufficiencyPrompt(
  filePath: string,
  archetype: string,
  content: string,
): { system: string; prompt: string; window: { text: string; truncated: boolean; totalChars: number } } {
  // zx_20260909 桌面修复①: 覆盖式窗口替代"只送前6000字"（防中后段详设被误判缺失）；窗口有界控耗
  const win = buildSufficiencyWindow(content);
  const base = path.basename(filePath) || '(无文件名)';
  const label = ARCHETYPE_LABELS[archetype] ?? '文件';
  const rule = ARCHETYPE_VALIDATION[archetype] || DEFAULT_RULES;
  const structure = rule.requiredPatterns.map((r) => r.label).join('、') || '实质内容';
  const system = sufficiencySystemTemplate(label);
  const coverage = win.truncated ? `(覆盖式窗口: 头部+标题大纲+结尾；全文 ${win.totalChars} 字符)` : '(全文)';
  const prompt = sufficiencyAskSkeleton(base, label, structure, coverage, win.text);
  return { system, prompt, window: win };
}

/**
 * 充分性**判据版本**——由判据自身派生（zx_20260923 M3 / G8）。
 *
 * 病根：`output_validations` 的复用守卫只比对**签名 + 判型**，**判据改了不算变**。
 * zx_20260922_1 M7 把问句从"任务 + 文件"改成"只问文件"（`validateOutput` 第 3 参整体删除），
 * 但同 run 缓存里那条旧结论的 `archetype` 与文件签名都没变 ⇒ **新问句根本不跑**，
 * "问句已改对"这件事在生产上**一次都没生效**——改了说明书，机器还在念旧账。
 *
 * 治法：版本号**不手抄常量**，而是对判据本体取指纹——两个问句模板的源码文本、窗口默认尺度、
 * 判型规则表（含正则源码与 flags）、判型中文名，全部折进摘要。于是：
 *   - **改判据 ⇒ 指纹自动变**，不需要任何人记得去同步一个版本号（手抄常量必然逐轮滚长、漏改）；
 *   - 反过来，若谁把版本号改成与判据脱钩，本函数本身就又成了一处"账与事实不符"。
 * （承本仓 `build` 钉子的同款手法：真源只此一处，别处派生核对。）
 *
 * ⚠ 取的是**模板函数的源码文本**（`Function.prototype.toString`），故连提示词的措辞改动都算换版；
 *   这是刻意的——提示词就是判据。
 */
export const VALIDATION_CRITERIA_VERSION: string = (() => {
  const pats = (r: ArchetypeValidationRule) => ({
    req: r.requiredPatterns.map((p) => [p.label, p.pattern.source, p.pattern.flags]),
    for: r.forbiddenPatterns.map((p) => [p.label, p.pattern.source, p.pattern.flags]),
  });
  const material = JSON.stringify({
    sys: sufficiencySystemTemplate.toString(),
    ask: sufficiencyAskSkeleton.toString(),
    window: SUFFICIENCY_WINDOW_DEFAULTS,
    labels: ARCHETYPE_LABELS,
    def: { minSize: DEFAULT_RULES.minSize, ...pats(DEFAULT_RULES) },
    rules: Object.entries(ARCHETYPE_VALIDATION).map(([k, r]) => ({ k, minSize: r.minSize, ...pats(r) })),
  });
  return createHash('sha1').update(material, 'utf8').digest('hex').slice(0, 12);
})();

/**
 * **这条旧结论还作不作数**——复用守卫的**唯一**判据（纯函数，rr 直跑真实现）。
 *
 * 四条**同时**成立才复用：① 文件签名未变（内容没动过）② 有真结论（`status` 非空且非 `unknown`）
 * ③ 判型一致（zx_20260911_1 M1：`.py` 不再拿文档规则）④ **判据版本一致**（zx_20260923 M3 新增）。
 * ④ 的缺失正是 G8：判据换了版，旧结论的签名与判型却原样"符合" ⇒ 新问句永不执行。
 *
 * 存量条目（M3 之前落的）**没有** `criteriaVersion` 字段 ⇒ `undefined !== 版本` ⇒
 * **视为版本不符**（M3-c：宁可重判一次，不可复用旧误判——这正是"宁可少收"的同款取舍）。
 *
 * ⚠ 返回**类型谓词**（`hit is …`）：调用方写完 `if (canReuseOutputValidation(hit, arch))` 即可直接用
 *   `hit.entry`，**不必**再手写一遍 `hit && …` 的空值检查——判据收在一处，非空也收在一处。
 */
export function canReuseOutputValidation(
  hit: { entry: Record<string, unknown>; sigOk: boolean } | null,
  archetype: string,
): hit is { entry: Record<string, unknown>; sigOk: boolean } {
  return !!(
    hit
    && hit.sigOk
    && hit.entry.status
    && hit.entry.status !== 'unknown'
    && hit.entry.archetype === archetype
    && hit.entry.criteriaVersion === VALIDATION_CRITERIA_VERSION
  );
}

/**
 * zx_20261218_4 B2（M-19② / M-11①）：辅助判卷调用失败分类与有界重试（纯函数/可注入 call，rr 直跑真实现）。
 *
 * 实证（2026-12-18 5/5 任务）：AI SDK 3 次重试后抛 `Failed after 3 attempts. Last error: You have exceeded the w…`，
 *   旧实现把它笼统落成 `http_error`「调用出错」且错误明细被 `.slice(0,60)` 截断；`JSON.parse` 抛错也被同一 catch
 *   归成 `http_error`。现区分：超时不重试（仍熔断）、temperature 拒参去参重试保留、可重试 http 错只重试 1 次
 *   （剩余预算 > 3s）、解析失败归 `undecodable`、错误明细落 `llmCheck.upstreamError`。
 */
export const SUFFICIENCY_RETRY_MIN_REMAIN_MS = 3_000;

export function classifySufficiencyError(err: unknown): { timedOut: boolean; retryable: boolean; detail: string } {
  const e = err as { name?: unknown; message?: unknown } | null;
  const name = String(e?.name ?? '');
  const detail = String(e?.message ?? err ?? '').replace(/\s+/g, ' ').trim().slice(0, 240);
  const timedOut = name === 'TimeoutError' || name === 'AbortError';
  const retryable = !timedOut
    && !/temperature/i.test(detail)
    && /(timeout|aborted|fetch failed|network|econn\w*|etimedout|eai_again|enotfound|socket|hang up|rate limit|too many requests|overloaded|service unavailable|temporar|try again|exceeded|\b(?:429|500|502|503|504)\b)/i.test(detail);
  return { timedOut, retryable, detail };
}

function withAttempts(err: unknown, attempts: number): unknown {
  try {
    if (err && typeof err === 'object') (err as { attempts?: number }).attempts = attempts;
  } catch { /* 冻结/原始值不阻断 */ }
  return err;
}

export async function callSufficiencyWithBoundedRetry<T>(input: {
  call: (includeTemperature: boolean, timeoutMs: number) => Promise<T>;
  startedAt: number;
  waitMs: number;
  minRetryRemainMs?: number;
  onRetry?: (kind: 'temperature' | 'http_error', detail: string) => void;
}): Promise<{ value: T; attempts: number }> {
  const minRemain = input.minRetryRemainMs ?? SUFFICIENCY_RETRY_MIN_REMAIN_MS;
  let calls = 0;
  let includeTemperature = true;
  let tempRetried = false;
  let lastErr: unknown;
  while (calls < 2) {
    calls++;
    const remain = Math.max(1, input.waitMs - (Date.now() - input.startedAt));
    try {
      const value = await input.call(includeTemperature, remain);
      return { value, attempts: calls };
    } catch (err) {
      lastErr = err;
      const info = classifySufficiencyError(err);
      if (info.timedOut) throw withAttempts(err, calls);
      const remainAfter = input.waitMs - (Date.now() - input.startedAt);
      if (/temperature/i.test(info.detail) && !tempRetried) {
        if (remainAfter <= minRemain) throw withAttempts(err, calls);
        tempRetried = true;
        includeTemperature = false;
        input.onRetry?.('temperature', info.detail);
        continue;
      }
      if (calls === 1 && info.retryable && remainAfter > minRemain) {
        includeTemperature = false;
        input.onRetry?.('http_error', info.detail);
        continue;
      }
      throw withAttempts(err, calls);
    }
  }
  throw withAttempts(lastErr, calls);
}

export function parseSufficiencyVerdict(text: string):
  | { valid: true; sufficient: boolean; reason: string; suggestion: string; missingAspects: string[] }
  | { valid: false; error: string } {
  const cleaned = String(text ?? '').trim().replace(/^```json\s*/, '').replace(/```\s*$/, '');
  try {
    const parsed = JSON.parse(cleaned) as { sufficient?: unknown; reason?: unknown; suggestion?: unknown; missingAspects?: unknown };
    if (!parsed || typeof parsed !== 'object') return { valid: false, error: '结论不是 JSON 对象' };
    return {
      valid: true,
      sufficient: typeof parsed.sufficient === 'boolean' ? parsed.sufficient : true,
      reason: typeof parsed.reason === 'string' ? parsed.reason : '',
      suggestion: typeof parsed.suggestion === 'string' ? parsed.suggestion : '',
      missingAspects: Array.isArray(parsed.missingAspects) ? parsed.missingAspects.map((x) => String(x)) : [],
    };
  } catch (err) {
    return { valid: false, error: `JSON 解析失败：${String((err as Error)?.message ?? err).slice(0, 120)}` };
  }
}

/** LLM 充分性验证——用 generateText + JSON 解析替代 generateObject，适应更多模型 */
async function llmSufficiencyCheck(
  ansClient: AnsClient,
  filePath: string,
  archetype: string,
  budget?: SufficiencyBudget,
): Promise<{ sufficient: boolean; reason: string; suggestion: string; missingAspects: string[]; unavailable?: boolean; reasonCode?: SufficiencyUnavailableReason; usage?: number; usagePair?: { input: number; output: number }; costCny?: number | null; confidence?: number; upstreamError?: string; attempts?: number }> {
  // zx_20261109_1 B3：本轮已熔断 ⇒ 立即记"未核"，不再为后续文件各等一次。
  if (budget?.breaker?.tripped) {
    return { sufficient: true, reason: '本轮辅助模型已超时，未再等待', suggestion: '', missingAspects: [], unavailable: true, reasonCode: 'timeout' };
  }
  // 单文件实际可用等待 = min(单份上限, 本批剩余预算)——两者都由调用方/常量派生，不另写数字。
  const startedAt = Date.now();
  const remainingMs = budget?.deadlineAt != null ? budget.deadlineAt - Date.now() : LLM_VALIDATION_TIMEOUT_MS;
  const waitMs = Math.max(1, Math.min(LLM_VALIDATION_TIMEOUT_MS, remainingMs));
  const budgetLimited = waitMs < LLM_VALIDATION_TIMEOUT_MS;
  // zx_20261110_2 B5「损」：预算将尽（剩余 < `LLM_VALIDATION_MIN_ASK_MS`）⇒ 立即降级，不再起问。
  //   取的是 `deadlineAt` 的**真实剩余**（`remainingMs`），不是 `waitMs` 的下界——下界把负数夹成 1ms，
  //   会把"预算早已用尽"伪装成"刚问了一下"。原因码单列 `budget_short`，与"等满超时"分得开。
  if (budget?.deadlineAt != null && remainingMs < LLM_VALIDATION_MIN_ASK_MS) {
    const left = Math.max(0, remainingMs) / 1000;
    return {
      sufficient: true,
      reason: `本轮内容校验预算将尽（剩余 ${left.toFixed(1)}s < ${LLM_VALIDATION_MIN_ASK_MS / 1000}s），未再问辅助模型；规则与快速检查结论照常有效`,
      suggestion: '',
      missingAspects: [],
      unavailable: true,
      reasonCode: 'budget_short',
    };
  }
  try {
    const modelResult = await ansClient.getOptimalModel(auxModelRequest({ strategy: 'balanced' }));
    if (!modelResult?.url || !modelResult?.api_key || !modelResult?.model_name) return { sufficient: true, reason: '无可用模型', suggestion: '', missingAspects: [], unavailable: true, reasonCode: 'no_model' };

    // zx_20261002 M17-②: 与 `read_file` 同一道编码闸；解不出 ⇒ 走"校验不可用"一路（**不冒充**内容充分，
    //   也不把读错说成内容缺陷）。
    const r = readTextThroughGate(filePath);
    if (!r.ok) {
      logger.info({ filePath: filePath.replace(/.*\//, '') }, 'LLM验证跳过：成果非 UTF-8/BOM 可解码文本');
      return { sufficient: true, reason: `无法按 UTF-8/BOM 解码，内容校验跳过`, suggestion: '请将成果转存为 UTF-8', missingAspects: [], unavailable: true, reasonCode: 'undecodable' };
    }
    const content = r.content;
    // zx_20261125_3 B3「卷」：大文档**结构校验**（标题/结论/占位/空段），不逐段 LLM。
    //   结构通过 ⇒ status=ok + confidence 0.6，reason 明写“未逐段 LLM”；不通过 ⇒ insufficient。
    if (content.length > LARGE_DOC_SKIP_CHARS) {
      const large = checkLargeDocument(content);
      if (!large.sufficient) {
        return {
          sufficient: false,
          reason: `大文档结构校验未通过（${content.length} 字符 > ${LARGE_DOC_SKIP_CHARS}；未逐段 LLM）`,
          suggestion: large.issues.join('；'),
          missingAspects: large.issues,
          unavailable: false,
          confidence: 0.4,
        };
      }
      return {
        sufficient: true,
        reason: `大文档结构校验通过（${content.length} 字符 > ${LARGE_DOC_SKIP_CHARS}；标题 ${large.headings} / 段 ${large.sections}；未逐段 LLM）`,
        suggestion: '',
        missingAspects: [],
        unavailable: false,
        confidence: 0.6,
      };
    }
    const { system, prompt, window: win } = buildSufficiencyPrompt(filePath, archetype, content);
    const provider = createSafeProvider({ baseURL: modelResult.url, apiKey: modelResult.api_key });
    // zx_20261213_4 B4（F9）：辅助模型可能**不接受 `temperature`**（如 kimi-k3.1-pro 只允许 1）。
    //   旧行为：整次校验报 `http_error`、「未核」。现识别该拒参，**去参重试一次**（仍在同一有界等待内）；
    //   并记录真实耗时，供后续判断"超时是端点慢还是阈值紧"。
    const genStartedAt = Date.now();
    const model = provider(modelResult.model_name);
    // zx_20261218_4 B2：有界重试（温度拒参去参重试；可重试 http 错 1 次；超时不重试）——真实现由 callSufficiencyWithBoundedRetry 一处守。
    const { value: result, attempts: llmAttempts } = await callSufficiencyWithBoundedRetry({
      call: (includeTemperature, waitMs) => generateText({
        model, system, prompt,
        ...(includeTemperature ? { temperature: 0 } : {}),
        maxTokens: 2000,
        abortSignal: AbortSignal.timeout(waitMs),
      }),
      startedAt: genStartedAt,
      waitMs,
      onRetry: (kind, detail) => logger.info(
        { filePath: path.basename(filePath), model: modelResult.model_name, kind, detail: detail.slice(0, 200) },
        kind === 'temperature' ? '内容校验模型拒绝 temperature 参数，已去参重试' : '内容校验模型调用失败，剩余预算内重试一次',
      ),
    });
    logger.info({ filePath: path.basename(filePath), model: modelResult.model_name, ms: Date.now() - genStartedAt, attempts: llmAttempts }, '内容充分性校验完成');
    const valPricing = auxPricingFromOptimal(modelResult);
    reportAuxLlmResult(ansClient, modelResult.model_name, result, undefined, valPricing);
    const valDetail = auxUsageDetail(result.usage);
    const valUsagePair = { input: valDetail.tokensIn, output: valDetail.tokensOut };
    const valCost = auxCostFromUsage(result.usage, valPricing, modelResult.model_name);

    const text = String(result.text ?? '');
    const parsedV = parseSufficiencyVerdict(text);
    if (!parsedV.valid) {
      logger.info({ filePath: path.basename(filePath), detail: parsedV.error.slice(0, 200) }, '内容充分性校验结论无法解析，按未核记');
      return {
        sufficient: true,
        reason: `辅助模型结论无法解析（${parsedV.error.slice(0, 80)}）`,
        suggestion: '',
        missingAspects: [],
        unavailable: true,
        reasonCode: 'undecodable',
        upstreamError: parsedV.error.slice(0, 240),
        attempts: llmAttempts,
        ...(valUsagePair.input + valUsagePair.output > 0 ? { usagePair: valUsagePair } : {}),
        ...(valCost !== null ? { costCny: valCost } : {}),
      };
    }
    const parsed = parsedV;
    // 省耗账实(1a): 把本次 LLM 校验真实/估算 token 一并返回（供 executor 记入执行期账本）
    const u = (result as { usage?: { promptTokens?: number; completionTokens?: number; totalTokens?: number } }).usage;
    const llmTokens = u?.totalTokens ?? ((u?.promptTokens ?? 0) + (u?.completionTokens ?? 0));
    return {
      sufficient: parsed.sufficient ?? true,
      reason: parsed.reason || '',
      suggestion: parsed.suggestion || '',
      missingAspects: Array.isArray(parsed.missingAspects) ? parsed.missingAspects : [],
      // zx_20260922_1 M7（F9）：估算基准跟着问句走——任务题面已不在输入里，改按**真正送出的**
      // system+prompt 长度估算（原式 `win.text.length + taskDescription.length` 既含不再送出的题面、
      // 又漏掉窗口以外的提示词骨架）。
      usage: llmTokens || estimateTokensFromChars(system.length + prompt.length + text.length),
      ...(valUsagePair.input + valUsagePair.output > 0 ? { usagePair: valUsagePair } : {}),
      ...(valCost !== null ? { costCny: valCost } : {}),
      attempts: llmAttempts,
    };
  } catch (err) {
    // zx_20260904_3 批4 (2026-09-04): LLM 校验不可用 → 标记 unavailable，不再冒充"内容充分"
    //（fail-open 修复：unknown 态计入 status，避免把"未校验"当"校验通过"）
    // zx_20261028_2 M3：超时与"不可用"分开说——用户看到的"未核"须能区分是"等不到"还是"没有可用模型"。
    // zx_20261109_1 B3：原因**码**一并返回（no_model/timeout/http_error/undecodable），且首条超时即熔断——
    //   本轮后续文件不再各付一次等待；熔断只改"要不要继续等"，**不改任何判定**（未核仍是未核）。
    const errInfo = classifySufficiencyError(err);
    const timedOut = errInfo.timedOut;
    if (timedOut && budget?.breaker) budget.breaker.tripped = true;
    // zx_20261109_1 B6：先分"是不是等满了我们自己给的上限"——`deadlineAt` 恒被传入时
    //   `budgetLimited` 几乎恒为真，若只按它分类，**0ms 就失败的上游超时**也会被说成"预算用尽"。
    //   实际等满（elapsed ≥ waitMs）才算我们用尽了这笔预算；未等满 ⇒ 如实说上游提前超时。
    const waitedOut = Date.now() - startedAt >= waitMs;
    const reason = timedOut
      ? waitedOut && budgetLimited
        ? `本轮内容校验总预算（${Math.round(LLM_VALIDATION_BUDGET_MS / 1000)}s）已用尽，未问完`
        : waitedOut
          ? `辅助模型 ${Math.round(LLM_VALIDATION_TIMEOUT_MS / 1000)}s 内无结论（超时）`
          : `辅助模型调用提前超时（未到 ${Math.round(LLM_VALIDATION_TIMEOUT_MS / 1000)}s 的等待上限）`
      : 'LLM校验不可用(仅快速检查通过)';
    logger.info({ filePath: filePath.replace(/.*\//, ''), reason: errInfo.detail.slice(0, 200), attempts: (err as { attempts?: number })?.attempts }, 'LLM验证不可用，降级为仅快速检查');
    return {
      sufficient: true, reason, suggestion: '', missingAspects: [], unavailable: true,
      reasonCode: timedOut ? 'timeout' : 'http_error',
      ...(timedOut ? {} : { upstreamError: errInfo.detail }),
      attempts: (err as { attempts?: number })?.attempts,
    };
  }
}

/**
 * 验证产出物是否充分满足任务要求。
 * 快速检查（文件存在/大小/结构）→ LLM 充分性验证。
 *
 * zx_20260922_1 M7（F9）：第 3 参原为 `taskDescription`（调用方传的是 `title + description`），
 * **已整体删除**——它正是"主语是任务、被量的是文件"这条病根的入口（详见 `buildSufficiencyPrompt`）。
 * 删除而非改名，是刻意的：要再把任务文本喂进文件判据，必须**改签名**，不能顺手多传一个字符串。
 */
export async function validateOutput(
  ansClient: AnsClient,
  filePath: string,
  archetype: string = 'document',
  budget?: SufficiencyBudget,
): Promise<ValidationResult> {
  const quick = quickFileCheckAdaptive(filePath, archetype);
  // zx_20261003 M1: **判不出内容 ≠ 判成不足**——PDF 抽不出正文 / 音视频无文本层，一律判"未校验"
  //   （`status:'unknown'`：放行 + 如实记账），绝不冒充内容缺陷、也不因此拦下收口。
  //   ⚠ 先于 `passed` 判：这类产出的 `passed` 可能为 false（因为压根没跑文本规则），但那是"没量"不是"不合格"。
  if (quick.unverifiable) {
    return { sufficient: true, status: 'unknown', confidence: 0.5, quickCheck: quick, reason: quick.unverifiable || '内容不可解码（无文本层），快检无法判定' };
  }
  if (!quick.passed) {
    return { sufficient: false, status: 'insufficient', confidence: 0, quickCheck: quick };
  }

  // zx_20260911_1 M1（实践论）: 代码产出的判据是"能不能跑通"，不是"读起来像不像结论"。
  // 用 LLM 充分性校验（提示词为文件"内容"是否充分，是文档判据）去量代码，既无意义又白耗一次旁路 LLM。
  // 故 code 原型止于结构性快检；document/analysis/research 等仍走 LLM 腿（⚠ zx_20260922_1 M7 只改
  // 了**这条腿的问句主语**，未动"谁走这条腿"——"照旧"二字自此仅指后者，见下方 M7 注记）。
  //
  // zx_20260922_1 M3（F6b）: `configuration` 并入此支——**同一句理由逐字适用**。一份 `pom.xml`/`*.json`
  // 的"够不够"，看的是它是不是一份成形的声明式配置，不是"读起来像不像任务结论"。若只把它接到
  // 快检之后交给文档判据的 LLM，等于刚把词表尺换成结构尺、又原样盖上一枚文档章——病只治了一半。
  // 结构快检是这一档的**全部**判据（与 code 同制）。此变更**放宽**了 configuration 的放行面，
  // 反向断言见 `rr_zx_20260922_1` M3-B（只有未完成标记的 .sql / 空 .properties 仍判不足）——该反向断言实测通过 ✅。
  if (archetype === 'code' || archetype === 'configuration') {
    return { sufficient: true, status: 'ok', confidence: 0.7, quickCheck: quick };
  }

  // zx_20260922_1 M7（F9）：LLM 腿**只知道判型**（这份文件该有什么），不知道任务题面。
  // 问句与"该类型应有的结构"由 `buildSufficiencyPrompt` 一处构造（纯函数，rr 直跑真实现）；
  // 旧断言 `rr_zx_20260911_1` S3 那条"LLM 校验照旧（刻意不改）"已就地改钉——它钉的是**旧问句的形状**，
  // 而那个形状正是本批要拆的（改钉后更强：钉"任务题面已不在输入里"，不是改成"存在即通过"）。
  const llm = await llmSufficiencyCheck(ansClient, filePath, archetype, budget);
  const status: ValidationResult['status'] = llm.unavailable ? 'unknown' : llm.sufficient ? 'ok' : 'insufficient';
  return {
    sufficient: llm.sufficient,
    status,
    confidence: llm.confidence ?? (llm.sufficient ? 0.85 : 0.4),
    quickCheck: quick,
    llmCheck: llm,
    usage: llm.usage,
    ...(llm.usagePair ? { usagePair: llm.usagePair } : {}),
    ...(typeof llm.costCny === 'number' ? { costCny: llm.costCny } : {}),
    reason: status === 'unknown' ? (llm.reason || '辅助模型不可用') : (llm.reason || undefined),
  };
}

/**
 * zx_20261028_2 M3「等」：**成批**内容充分性校验——收口门与 finalize 门共用这一条腿。
 *
 * 病根：两处门禁都逐文件 `await validateOutput`，N 份文件 = N 次串行 LLM 往返，每份上限 30s；
 * 怡寿里标本 5 份文档 ⇒ 最长 150s 卡在 finalize 关键路径上（桌面假死、系统卡顿的直接来源）。
 * 改法：有界并发（`VALIDATION_CONCURRENCY`）+ 每条 12s（`LLM_VALIDATION_TIMEOUT_MS`），
 * 任一条失败**不拖累**其它条；返回**保序**（与入参同序），故调用方落账次序仍可读。
 * 未核（unknown）的条目带 `reason`，由调用方如实记 `[INFO]`，不阻断收口。
 */
export async function validateOutputs(
  ansClient: AnsClient,
  targets: ReadonlyArray<{ file: string; archetype: string }>,
  opts?: { budgetMs?: number; breaker?: SufficiencyBreaker },
): Promise<Array<ValidationResult & { file: string; archetype: string }>> {
  if (targets.length === 0) return [];
  // zx_20261109_1 B3：整批一个截止时刻——到点后未开始的条目立即记"未核"，不再等第二批。
  const budgetMs = opts?.budgetMs ?? LLM_VALIDATION_BUDGET_MS;
  const deadlineAt = Date.now() + budgetMs;
  const breaker = opts?.breaker;
  const out = new Array<ValidationResult & { file: string; archetype: string }>(targets.length);
  const skipAsUnknown = (i: number, reason: string): void => {
    const t = targets[i]!;
    out[i] = {
      sufficient: true,
      status: 'unknown',
      confidence: 0.5,
      quickCheck: { passed: false, issues: [], fileSize: 0, hasHeader: false, hasBody: false, hasConclusion: false },
      llmCheck: { sufficient: true, reason, suggestion: '', missingAspects: [], unavailable: true, reasonCode: 'timeout' },
      reason,
      file: t.file,
      archetype: t.archetype,
    };
  };
  let cursor = 0;
  const runWorker = async (): Promise<void> => {
    for (;;) {
      const i = cursor++;
      if (i >= targets.length) return;
      const t = targets[i]!;
      // 熔断：本轮首条超时后其余文件**立即**记未核（不再各付一次等待）。
      if (breaker?.tripped) { skipAsUnknown(i, '本轮辅助模型已超时，未再等待'); continue; }
      // 总预算已用尽：未开始的条目记未核，原因与"单份超时"分开说。
      if (Date.now() >= deadlineAt) { skipAsUnknown(i, `本轮内容校验总预算（${Math.round(budgetMs / 1000)}s）已用尽，未再等待`); continue; }
      try {
        out[i] = { ...(await validateOutput(ansClient, t.file, t.archetype, { breaker, deadlineAt })), file: t.file, archetype: t.archetype };
      } catch (err) {
        // 单文件抛错（读盘/快检异常）⇒ 只判它"未核"，其它文件照跑——不让一条坏件中断整批。
        const msg = (err as Error)?.message?.slice(0, 120) || '未知错误';
        out[i] = {
          sufficient: true,
          status: 'unknown',
          confidence: 0.5,
          quickCheck: { passed: false, issues: [`校验过程抛错：${msg}`], fileSize: 0, hasHeader: false, hasBody: false, hasConclusion: false },
          reason: `校验过程抛错：${msg}`,
          file: t.file,
          archetype: t.archetype,
        };
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(VALIDATION_CONCURRENCY, targets.length) }, runWorker));
  return out;
}

/**
 * zx_20261109_1 B3：**未核汇总**的唯一构造处（finalize 门与收口门共用一份文案）。
 * 写明「几个未核 / 成因分布 / 是否熔断」，并**不含**失败字形（承 rr 汇总器按失败字形计数）。
 */
export function summarizeUnverified(
  results: ReadonlyArray<{ status: string; file: string; llmCheck?: { reasonCode?: SufficiencyUnavailableReason } }>,
  breaker?: SufficiencyBreaker,
): string | null {
  const un = results.filter((r) => r.status === 'unknown');
  if (un.length === 0) return null;
  const labels: Record<SufficiencyUnavailableReason, string> = {
    timeout: '超时/预算用尽', no_model: '无可用模型', http_error: '调用出错', undecodable: '内容不可解码',
    // zx_20261110_2 B5：两种"主动不问"各有其名——不是失败，也不是等出来的。
    skipped_large_doc: '文档过大未逐条问', budget_short: '预算将尽未再问',
  };
  const cnt = new Map<SufficiencyUnavailableReason, number>();
  for (const r of un) {
    const c = r.llmCheck?.reasonCode;
    if (c) cnt.set(c, (cnt.get(c) ?? 0) + 1);
  }
  const causes = [...cnt.entries()].map(([k, n]) => `${labels[k]} ${n}`).join('、');
  const causeText = causes ? `；成因：${causes}` : '';
  const tripText = breaker?.tripped ? '；本轮因首条超时已熔断，后续未再等待' : '';
  return `[INFO] 内容充分性未核 ${un.length} 个${causeText}${tripText}：${un.map((r) => path.basename(r.file)).join('、')}——不阻断收口，可人工复核`;
}

