/**
 * zx_20261210_2 S1（I3）：全局默认模型健康判据（纯函数，页面与 rr 共用）。
 *
 * 病根：`model.default_model` 指向 ANS 里 `enabled=0` 的模型时，每单静默回落其他模型；
 *   F2 的「模型已降档」徽标只在任务执行后可见，用户在模型页看不到“默认值本身不可用”。
 * 口径：默认值为空 ⇒ 健康（按任务自动选型）；找不到/停用/无端点 ⇒ 不健康，并给一个可用建议。
 */
export interface ModelHealthRow {
  name: string;
  enabled?: number;
  available?: boolean;
  has_endpoint?: boolean;
  capabilities?: string | string[];
}

export interface DefaultModelHealth {
  unhealthy: boolean;
  reason: string;
  suggestion: string | null;
}

function hasChat(row: ModelHealthRow): boolean {
  const caps = row.capabilities;
  if (Array.isArray(caps)) return caps.includes('chat');
  return String(caps ?? '').includes('chat');
}

function isUsable(row: ModelHealthRow): boolean {
  return (row.enabled ?? 1) !== 0 && row.available !== false && row.has_endpoint !== false && hasChat(row);
}

export function defaultModelHealth(defaultName: string, models: ReadonlyArray<ModelHealthRow>): DefaultModelHealth {
  const name = String(defaultName ?? '').trim();
  if (!name) return { unhealthy: false, reason: '', suggestion: null };
  const hit = models.find((m) => String(m.name) === name);
  if (!hit) return { unhealthy: true, reason: `默认模型「${name}」不在模型列表中`, suggestion: models.find(isUsable)?.name ?? null };
  if ((hit.enabled ?? 1) === 0) return { unhealthy: true, reason: `默认模型「${name}」已停用`, suggestion: models.find(isUsable)?.name ?? null };
  if (hit.available === false || hit.has_endpoint === false) {
    return { unhealthy: true, reason: `默认模型「${name}」没有可用端点`, suggestion: models.find(isUsable)?.name ?? null };
  }
  return { unhealthy: false, reason: '', suggestion: null };
}
