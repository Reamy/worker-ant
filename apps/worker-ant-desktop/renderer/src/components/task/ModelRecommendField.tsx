/**
 * zx_20261217_2 S6「建任务模型推荐」：建任务表单的「模型」字段——
 *   默认「自动（推荐：<top1>）」+ top-3 候选 + 「其他…（可用模型）」；选「自动」不写覆盖，选候选写任务级覆盖。
 *
 * 口径：
 *   ① 推荐只由 main 的纯函数 `recommendModels`（`core/model-recommend.ts`）算，组件**不另算第二份**；
 *   ② 任务类别由 main 的 `classifyArchetypeDetailed` 现算（`task:archetype_preview`）——与执行侧同一分类器，
 *      组件**不手抄关键词表**；
 *   ③ 价格/理由文案只走 `priceSummaryText` / `recommendWhyText`（缺价写「未知」，不补 0、不默认 CNY）；
 *   ④ 组件只**报选择**（`onChange`：`auto` 或模型名）；写库由页面在建单时交 `task:create` 的
 *      `model_override` 落单键（`context_json.model_override`，S5 写手写一处）；
 *   ⑤ 读不到目录/类别 ⇒ 只剩「自动」一项并如实说「读不到」，不编推荐（不拿假候选凑 3 个）；
 *   ⑥ zx_20261218_12 S6：二级下拉**只列可用模型**——判据同源 `availableCatalogRows`/`isModelAvailableRow`
 *      （`available !== false`，与 `recommendModels` 同一把尺；缺字段/旧数据按可列，不误杀）；
 *      无可用模型时二级下拉不出空 option 列表，改为如实提示；被过滤数量如实上屏。
 */
import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { ansProxy, invoke } from '../../lib/ipc';
import {
  AUTO_MODEL_CHOICE,
  RECOMMEND_LIMIT,
  availableUniqueModelRows,
  priceSummaryText,
  recommendModels,
  recommendWhyText,
  type ModelRecommendation,
  type RecommendCatalogRow,
} from '../../../../src/main/core/model-recommend.js';
import type { TaskArchetype } from '../../../../src/main/core/task-archetype.js';

/** 「其他…（可用模型）」在下拉里的哨兵值（不是模型名，不会写进覆盖）。 */
const OTHER_CHOICE = '__other__';

export interface ModelRecommendFieldProps {
  /** 任务标题（与描述一起派生任务类别）。 */
  title: string;
  description?: string;
  /** 选择值：`auto`（默认，不写覆盖）或模型名。不传 ⇒ 组件自管。 */
  value?: string;
  onChange?: (choice: string) => void;
  disabled?: boolean;
}

interface AnsModelRow {
  id?: string;
  name?: string;
  provider_id?: string;
  provider_name?: string;
  capabilities?: unknown;
  input_price_per_1k?: number | null;
  output_price_per_1k?: number | null;
  available?: boolean;
}
interface AnsProviderRow {
  id?: string;
  name?: string;
  currency?: string | null;
}

export function ModelRecommendField({
  title,
  description,
  value,
  onChange,
  disabled,
}: ModelRecommendFieldProps): ReactNode {
  const [inner, setInner] = useState<string>(AUTO_MODEL_CHOICE);
  const choice = value ?? inner;

  const [arch, setArch] = useState<TaskArchetype | ''>('');
  const [planProfile, setPlanProfile] = useState(false);
  const [models, setModels] = useState<AnsModelRow[]>([]);
  const [providers, setProviders] = useState<AnsProviderRow[]>([]);
  const [err, setErr] = useState('');
  const [otherOpen, setOtherOpen] = useState(false);

  // 任务类别：与执行侧同一分类器（main IPC `task:archetype_preview`），轻微去抖。
  useEffect(() => {
    let alive = true;
    const timer = window.setTimeout(() => {
      void (async () => {
        try {
          const raw = (await invoke('task:archetype_preview', {
            title: title ?? '',
            description: description ?? '',
          })) as { archetype?: string; planProfile?: boolean; data?: { archetype?: string; planProfile?: boolean } } | undefined;
          const a = raw?.archetype ?? raw?.data?.archetype ?? '';
          if (alive) {
            setArch(a as TaskArchetype | '');
            setPlanProfile((raw?.planProfile ?? raw?.data?.planProfile) === true);
          }
        } catch {
          if (alive) {
            setArch('');
            setPlanProfile(false);
          }
        }
      })();
    }, 250);
    return () => {
      alive = false;
      window.clearTimeout(timer);
    };
  }, [title, description]);

  // 模型目录（模型 + 供应商币种）：读不到就如实说「读不到」，不编推荐。
  useEffect(() => {
    let alive = true;
    void (async () => {
      try {
        const [ms, ps] = await Promise.all([
          ansProxy.get<AnsModelRow[]>('/api/v1/models?limit=500'),
          ansProxy.get<AnsProviderRow[]>('/api/v1/models/providers'),
        ]);
        if (!alive) return;
        setModels(Array.isArray(ms) ? ms : []);
        setProviders(Array.isArray(ps) ? ps : []);
        setErr('');
      } catch (e) {
        if (!alive) return;
        setModels([]);
        setProviders([]);
        setErr(e instanceof Error ? e.message : String(e));
      }
    })();
    return () => {
      alive = false;
    };
  }, []);

  // 目录行 + 供应商币种（ANS 目录不逐模型带币种；币种真源在 `/models/providers` 的 `currency`）。
  const catalog = useMemo<RecommendCatalogRow[]>(() => {
    const byId = new Map(providers.map((p) => [String(p.id ?? ''), p]));
    return models.map((m) => {
      const p = byId.get(String(m.provider_id ?? ''));
      return {
        name: m.name,
        id: m.id,
        provider_id: m.provider_id,
        provider_name: m.provider_name || p?.name || '',
        capabilities: m.capabilities,
        input_price_per_1k: m.input_price_per_1k ?? null,
        output_price_per_1k: m.output_price_per_1k ?? null,
        provider_currency: p?.currency ?? null,
        available: m.available,
      };
    });
  }, [models, providers]);

  // zx_20261218_12 S6：二级下拉只列**可用**模型——判据同源 `availableUniqueModelRows`（`available !== false`，
  //   先过滤可用性、再按名去重，与任务详情卡同一实现；缺字段/旧数据按可列，不误杀）。
  // zx_20261218_13 B3（M-25）：先过滤再去重（同名不可用行在前时仍保留可用行）。
  const usableCatalog = useMemo<RecommendCatalogRow[]>(() => availableUniqueModelRows(catalog), [catalog]);
  const catalogHidden = useMemo(() => {
    const usableNames = new Set(usableCatalog.map((m) => String(m.name ?? '').trim()));
    return new Set(catalog.map((m) => String(m.name ?? '').trim()).filter((n) => n && !usableNames.has(n))).size;
  }, [catalog, usableCatalog]);

  // 推荐（纯函数一处算）：类别未定/无目录 ⇒ 空（只剩「自动」一项）。
  const recs = useMemo<ModelRecommendation[]>(() => {
    if (!arch) return [];
    try {
      // zx_20261219_2 S3：分类器同一次预览带回 planProfile（规划子档 ⇒ planning 类别强模型优先）。
      return recommendModels({ archetype: arch as TaskArchetype, catalog, limit: RECOMMEND_LIMIT, planProfile });
    } catch {
      return [];
    }
  }, [arch, catalog, planProfile]);

  const top1 = recs[0] ?? null;
  const picked = recs.find((r) => r.model === choice) ?? null;
  const isOther = choice !== AUTO_MODEL_CHOICE && !recs.some((r) => r.model === choice);
  const shownRec = picked ?? top1;

  const choose = (next: string) => {
    if (value === undefined) setInner(next);
    onChange?.(next);
  };

  return (
    <div className="mb-2" data-model-recommend-field="" data-model-recommend-default={AUTO_MODEL_CHOICE}>
      <div className="flex items-center gap-2">
        <span className="text-mini text-ink-mute">模型</span>
        <select
          value={choice === AUTO_MODEL_CHOICE || recs.some((r) => r.model === choice) ? choice : OTHER_CHOICE}
          onChange={(e) => {
            const v = e.target.value;
            if (v === OTHER_CHOICE) {
              setOtherOpen(true);
              return;
            }
            setOtherOpen(false);
            choose(v);
          }}
          disabled={disabled}
          className="flex-1 min-w-0 border rounded px-2 py-1 text-xs bg-surface"
          aria-label="模型"
          title="默认「自动」（不指定，按自动选型）；选候选即写本任务的任务级模型覆盖"
        >
          <option value={AUTO_MODEL_CHOICE}>{top1 ? `自动（推荐：${top1.model}）` : '自动'}</option>
          {recs.map((r) => (
            <option key={r.model} value={r.model} title={recommendWhyText(r)}>
              {`${r.model}${r.providerName ? ` · ${r.providerName}` : ''} · ${priceSummaryText(r)}`}
            </option>
          ))}
          <option value={OTHER_CHOICE}>其他…（可用模型）</option>
        </select>
      </div>
      {catalogHidden > 0 && (
        <p className="text-micro text-ink-mute mt-1" data-model-recommend-hidden={catalogHidden}>
          {`已隐藏 ${catalogHidden} 个不可用模型（未启用或无可用端点）`}
        </p>
      )}
      {(otherOpen || isOther) && (
        usableCatalog.length > 0 ? (
          <select
            value={isOther ? choice : ''}
            onChange={(e) => {
              if (e.target.value) choose(e.target.value);
            }}
            disabled={disabled}
            className="mt-1 w-full border rounded px-2 py-1 text-xs bg-surface"
            aria-label="其他模型（可用模型）"
          >
            <option value="">从可用模型中选择…</option>
            {usableCatalog.map((m) => (
              <option key={`${String(m.provider_id ?? '')}:${String(m.name ?? '')}`} value={String(m.name ?? '')}>
                {`${String(m.name ?? '')}${m.provider_name ? ` · ${String(m.provider_name)}` : ''}`}
              </option>
            ))}
          </select>
        ) : (
          // 无可用模型 ⇒ 不出现空 option 列表，如实提示（不手动编候选）。
          <p className="text-micro text-ink-mute mt-1" data-model-recommend-other-empty="">
            {catalogHidden > 0
              ? `没有可选的可用模型（已隐藏 ${catalogHidden} 个不可用模型：未启用或无可用端点）`
              : '模型目录暂无可选模型（读不到或为空，未编候选）'}
          </p>
        )
      )}
      {shownRec && (
        <p
          className="text-micro text-ink-mute mt-1"
          data-model-recommend-reason={shownRec.reason}
          title={recommendWhyText(shownRec)}
        >
          {`为什么推荐：${shownRec.reason}`}
        </p>
      )}
      {err && (
        <p className="text-micro text-bad mt-1" title={err}>
          {`模型目录读不到（推荐暂不可用）：${err}`}
        </p>
      )}
    </div>
  );
}

export default ModelRecommendField;
