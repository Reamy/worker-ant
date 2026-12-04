/**
 * zx_20261204_10 S5：自产提案「批准前当场补反例」的**唯一输入口**。
 *
 * 为什么抽组件：Dashboard 与 Inbox 都能批准提案；两处各写一份 textarea + 校验提示，
 * 必然分家（Inbox 曾按「台账已有反例」判提示，用户输入后仍显示「缺反例」）。本组件只认
 * `value`（草稿）与 `stored`（台账），提示一律取 `validateCounterEvidence` 的同一判据。
 */
import { validateCounterEvidence } from '../../../../src/main/core/self-evolve.js';

export function ProposalCounterInput(props: {
  /** 当前草稿（受控）。 */
  value: string;
  onChange: (value: string) => void;
  /** 台账里已有的反例原文（可空）。 */
  stored?: string | null;
  /** 台账反例的种类（assert/err/log/grep）。 */
  kind?: string | null;
}): React.ReactNode {
  const { value, onChange, stored, kind } = props;
  const effective = value.trim() || String(stored ?? '').trim();
  const verdict = validateCounterEvidence(effective);
  return (
    <div>
      <textarea
        value={value}
        onChange={(e) => onChange(e.target.value)}
        rows={2}
        placeholder="批准前写反例：assert: / err: / log: / grep: 开头，正文≥8字（出现什么就说明这条改进是错的）"
        className="w-full px-2 py-1 border rounded-control text-mini bg-surface focus:outline-none focus:ring-1 focus:ring-accent"
      />
      {stored && !value.trim() ? (
        <p className="text-micro text-ink-mute">台账反例：{kind ? `${kind}: ` : ''}{stored}</p>
      ) : null}
      {!effective ? <p className="text-micro text-bad">缺反例：未填不得批准</p> : null}
      {value.trim() ? (
        <p className={`text-micro ${verdict.ok ? 'text-ok' : 'text-bad'}`}>
          {verdict.ok ? '格式合格' : '格式未过：须可观测前缀（assert:/err:/log:/grep:）+ 正文≥8字'}
        </p>
      ) : null}
    </div>
  );
}
