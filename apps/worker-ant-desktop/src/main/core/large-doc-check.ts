/**
 * zx_20261125_3 B3「卷」：**大文档结构校验**（零依赖纯函数）。
 *
 * 病根（真标本 `20261124-新后端定时任务调度优化方案.md`，229,470B）：超过 `LARGE_DOC_SKIP_CHARS`
 * 后只做快速检查，`output_validations.status='unknown'`——最终交付正文没有内容门禁证据。
 * 本模块不逐段问 LLM（成本不可控），只做确定性结构检查：标题、结论、占位符、空段。
 * **结构通过 ≠ 内容充分**；调用方必须在 reason 里写明“未逐段 LLM”。
 */
export interface LargeDocCheck {
  sufficient: boolean;
  issues: string[];
  headings: number;
  sections: number;
}

const PLACEHOLDER_RE = /\[待补充\]|\bTODO\b|\bFIXME\b/i;
const CONCLUSION_RE = /(结论|总结|收口|建议|综上所述)/;

export function checkLargeDocument(text: string): LargeDocCheck {
  const src = String(text || '');
  const issues: string[] = [];
  const headings = [...src.matchAll(/^#{1,6}\s+\S+/gm)].length;
  if (headings < 3) issues.push(`标题层级不足（${headings} < 3）`);
  if (!CONCLUSION_RE.test(src)) issues.push('缺少结论/总结/收口/建议段');
  if (PLACEHOLDER_RE.test(src)) issues.push('含占位符（[待补充]/TODO/FIXME）');

  // 只对 `##` 段做“空段”检查；没有 `##` 的文档不因此额外判错（标题数已单独判）。
  const parts = src.split(/^##\s+/m).slice(1);
  let emptySections = 0;
  for (const part of parts) {
    const firstNl = part.indexOf('\n');
    const body = firstNl >= 0 ? part.slice(firstNl + 1) : '';
    if (body.replace(/\s+/g, '').length < 20) emptySections += 1;
  }
  if (parts.length > 0 && emptySections > 0) issues.push(`存在只有标题没有正文的段落（${emptySections} 个）`);

  return { sufficient: issues.length === 0, issues, headings, sections: parts.length };
}
