/**
 * zx_20261217_2 S5：任务详情「模型」卡片——任务级模型指定（第三级覆盖）+ 来源五态 + 指定/清除动作。
 *
 * 口径：
 *   ① 优先级 `resume > task > project > default` 由 main 的 `resolvePinnedModel` 一处裁定；
 *      本组件只画 `task:model_override_get` 回传的 `effective`，**不自己再算第二份**；
 *   ② 来源标签与 `PIN_SOURCE_LABEL` 同源（经 `pinnedSourceLabel` 取词，五态：
 *      任务指定 / 恢复路沿用 / 项目指定 / 全局默认 / 自动）——本组件不另拼一份词表；
 *   ③ 写只走 `task:model_override_set`（main 侧单键 `json_set`/`json_remove`，`context_json` 兄弟键不动）；
 *      池外模型不在这里判——执行器如实记 `applied=false` 并回落自动选型；
 *   ④ `recorded` = 最近一次执行落账的选型记录（`task:get` 的 `modelSelection`），
 *      其中的 `pinned.source` 可能是 `resume`（恢复路沿用）那一态；
 *   ⑤ zx_20261218_12 S6：目录下拉**只列可用模型**——判据同源 `availableCatalogRows`/`isModelAvailableRow`
 *      （`available !== false`，与 `recommendModels` 同一把尺；缺字段/旧数据按可列，不误杀）；
 *      当前 `task_override`/`draft` 若不在可用目录中仍保留为额外选项（可删可见，不显示空白、不静默丢弃）；
 *      被过滤掉的数量如实上屏（`已隐藏 N 个不可用模型（未启用或无可用端点）`）。
 */
import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import { ansProxy, tasks, type TaskModelOverridePayload } from '../../lib/ipc';
import { ActionFeedback, useActionFeedback, messageOf } from '../../lib/action-feedback';
import { formatModelSelectionReason, pinnedSourceLabel, type ModelSelection } from '../../../../src/main/core/model-selection.js';
import { availableUniqueModelRows, recommendWhyText } from '../../../../src/main/core/model-recommend.js';
import { categoryStrengthOf } from '../../../../../../packages/shared-types/src/models.js';

export interface TaskModelOverrideCardProps {
  /** 当前任务 id（读写 `wa_tasks.context_json.model_override`）。 */
  taskId: string;
  /** 最近一次执行落账的选型记录；旧任务无此键 ⇒ `null`（不编造）。 */
  recorded?: ModelSelection | null;
}

interface CatalogRow {
  name: string;
  provider: string;
}
interface AnsModelRow {
  name?: string;
  provider_id?: string;
  provider_name?: string;
  /** ANS `/api/v1/models` 派生：status==='active' ∧ enabled!==0 ∧ endpoint_count>0；缺字段/旧数据按可列。 */
  available?: unknown;
}
interface AnsProviderRow {
  id?: string;
  name?: string;
}

function nextDraftIsUnchanged(draft: string, current: string): boolean {
  return draft.trim() === current;
}

export function TaskModelOverrideCard({ taskId, recorded }: TaskModelOverrideCardProps): ReactNode {
  const [ov, setOv] = useState<TaskModelOverridePayload | null>(null);
  const [err, setErr] = useState('');
  const [draft, setDraft] = useState('');
  const [saving, setSaving] = useState(false);
  // zx_20261218_2 修复：从 ANS 模型目录选择（原实现只有自由文本输入，用户无从知道该填哪个模型名）。
  const [catalog, setCatalog] = useState<CatalogRow[]>([]);
  const [catalogLoading, setCatalogLoading] = useState(true);
  const [catalogErr, setCatalogErr] = useState('');
  // zx_20261218_12 S6：被可用性判据过滤掉（明确不可用）的目录行数——如实上屏，0 时不显示。
  const [catalogHidden, setCatalogHidden] = useState(0);
  const fb = useActionFeedback();

  const reload = useCallback(async () => {
    try {
      const mo = await tasks.modelOverride.get(taskId);
      setOv(mo);
      setErr('');
      setDraft(mo.task_override || '');
    } catch (e) {
      // 读不到 ≠ 用户没指定：单独说「读不到」，不混进「自动」。
      setOv(null);
      setErr(messageOf(e));
      setDraft('');
    }
  }, [taskId]);

  useEffect(() => { void reload(); }, [reload]);

  // 模型目录（与建单 `ModelRecommendField` 同一来源：ANS `/models` + `/models/providers`）。
  // 读不到 ⇒ 保留手动输入兜底，并如实说「目录读不到」，不编候选。
  useEffect(() => {
    let alive = true;
    void (async () => {
      try {
        const [ms, ps] = await Promise.all([
          ansProxy.get<AnsModelRow[]>('/api/v1/models?limit=500'),
          ansProxy.get<AnsProviderRow[]>('/api/v1/models/providers'),
        ]);
        if (!alive) return;
        const pName = new Map((Array.isArray(ps) ? ps : []).map((p) => [String(p.id ?? ''), String(p.name ?? '')]));
        // zx_20261218_13 B3（M-25）：**先过滤可用性、再按名去重**（同名不可用行在前时不再吃掉可用行，
        //   现网 `glm-5.4` 实证）；帮助函数同源 `availableUniqueModelRows`（模型目录 + 建单二级下拉共用）。
        const rawRows: Array<{ name: string; provider: string; available?: unknown }> = [];
        for (const m of Array.isArray(ms) ? ms : []) {
          const name = String(m.name ?? '').trim();
          if (!name) continue;
          rawRows.push({
            name,
            provider: String(m.provider_name ?? '').trim() || pName.get(String(m.provider_id ?? '')) || '',
            available: m.available,
          });
        }
        const rows: CatalogRow[] = availableUniqueModelRows(rawRows).map((r) => ({ name: r.name, provider: r.provider }));
        setCatalog(rows);
        // 隐藏数 = 去重后「有至少一行、但没有任何可用行」的模型名数量（不把同名重复行误算成多个不可用模型）。
        const usableNames = new Set(rows.map((r) => r.name));
        const hiddenNames = new Set(rawRows.map((r) => r.name).filter((n) => !usableNames.has(n)));
        setCatalogHidden(hiddenNames.size);
        setCatalogLoading(false);
        setCatalogErr('');
      } catch (e) {
        if (!alive) return;
        setCatalog([]);
        setCatalogHidden(0);
        setCatalogLoading(false);
        setCatalogErr(e instanceof Error ? e.message : String(e));
      }
    })();
    return () => { alive = false; };
  }, []);

  // 当前覆盖值若不在目录里（如旧值 / 目录暂缺 / 该模型已不可用被 S6 判据过滤），保留成一个选项，
  // 避免下拉把它显示成空白——不静默丢弃当前指定（可经「清除指定」删）。
  const catalogOptions = useMemo<CatalogRow[]>(() => {
    const cur = (ov?.task_override ?? '').trim();
    const dv = draft.trim();
    const extras: CatalogRow[] = [];
    if (cur && !catalog.some((c) => c.name === cur)) extras.push({ name: cur, provider: '' });
    if (dv && dv !== cur && !catalog.some((c) => c.name === dv) && !extras.some((c) => c.name === dv)) {
      extras.push({ name: dv, provider: '' });
    }
    return extras.length > 0 ? [...extras, ...catalog] : catalog;
  }, [catalog, ov?.task_override, draft]);

  // `next` 省略 ⇒ 用当前选择/输入框；显式传 `null` ⇒ 清除（删 `context_json.model_override` 一个键）。
  async function saveOverride(next?: string | null): Promise<void> {
    const target = next === undefined ? (draft.trim() || null) : (next && next.trim() ? next.trim() : null);
    setSaving(true);
    try {
      await tasks.modelOverride.set(taskId, target);
      await reload();
      // 以真正写入的 target 判定文案（旧实现用原始实参 next，留空点保存时实际是清除却提示「已保存」）。
      fb.ok(target === null ? '已清除任务指定模型（回落项目指定 > 全局默认 > 自动）' : `任务指定模型已保存：${target}`);
    } catch (e) {
      fb.fail(target === null ? '「清除任务指定模型」未生效' : '「任务指定模型」未保存', e);
    }
    setSaving(false);
  }

  const current = (ov?.task_override ?? '').trim();
  const unchanged = nextDraftIsUnchanged(draft, current);

  // 来源五态取词全部经 `pinnedSourceLabel`（与 PIN_SOURCE_LABEL 同源，不另拼文案）。
  const effectiveSource = ov?.effective?.source ?? null;
  const effectiveLabel = pinnedSourceLabel(effectiveSource);
  const recordedSource = recorded?.pinned ? pinnedSourceLabel(recorded.pinned.source) : null;
  // zx_20261217_2 S6：理由文案**复用 `formatModelSelectionReason`**（与落账 `ModelSelection.reason` 同源），
  //   本组件不另拼第二份；落账缺席 ⇒ 不显示（不编一句「已选」）。
  const recordedReason = recorded ? formatModelSelectionReason(recorded) : '';
  // 「为什么推荐」浮层（能力匹配 + 价格）——成文在 `recommendWhyText` 一处（与表单候选同源）。
  const recordedWhy = recorded ? recommendWhyText(recorded) : '';

  return (
    <div className="mb-3 bg-surface border border-line rounded-control px-4 py-2" data-task-model-override>
      <div className="flex items-center gap-2 flex-wrap text-sub">
        <span className="font-display text-mini text-ink-mute">模型</span>
        {err ? (
          <span className="text-xs text-bad" title={err}>读不到（指定模型状态未知）</span>
        ) : ov?.effective ? (
          <span data-model-source-label={effectiveSource ?? ''} className="text-xs px-inline py-hair rounded-full border border-line bg-paper text-ink-soft">
            {ov.effective.requested} · {effectiveLabel}
          </span>
        ) : (
          <span data-model-source-label="auto" className="text-xs px-inline py-hair rounded-full border border-line bg-paper text-ink-soft">
            {effectiveLabel}（无指定）
          </span>
        )}
        {recordedSource && (
          <span className="text-micro text-ink-mute" title="最近一次执行选型记录里的来源（由 task:get 的 modelSelection 回传）">
            本次选型来源：{recordedSource}
            {recorded?.pinned && recorded.pinned.applied === false ? '（指定模型未采用，已回落自动选型）' : ''}
          </span>
        )}
        {/* zx_20261217_2 S6：理由与落账同源（`formatModelSelectionReason`）；「为什么推荐」浮层给能力匹配与价格 */}
        {recordedReason && (
          <span className="text-micro text-ink-mute" data-model-selection-reason="" title={recordedWhy}>
            选型理由：{recordedReason}
          </span>
        )}
        {recordedWhy && (
          <span className="text-micro text-ink-mute" data-model-recommend-why={recordedWhy} title={recordedWhy}>
            为什么推荐：{recordedWhy}
          </span>
        )}
      </div>
      {/* zx_20261219_1 S4：卡片默认只留「当前来源 + 选型理由」一行；指定/清除控件与说明收进折叠（点开即改，写口不变）。 */}
      <details className="mt-1">
        <summary className="cursor-pointer text-mini text-ink-mute select-none">指定 / 清除本任务模型<span className="ml-1 text-micro">（留空跟随项目/全局/自动；点开调整）</span></summary>
        <div className="flex gap-1 mt-1">
          {/* 有可用候选，或目录里有行但全被可用性判据过滤（此时也出下拉：只有「不指定」+ 如实提示，不出空 option 列表）
              ⇒ 出下拉；加载中 / 目录读不到 / 目录为空 ⇒ 仍走手动输入兜底（不编候选）。 */}
          {catalogOptions.length > 0 || catalogHidden > 0 ? (
            <select
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              className="flex-1 min-w-0 border rounded px-2 py-1 text-xs bg-surface"
              aria-label="任务指定模型"
              title="从 ANS 模型目录选择模型（写本任务 context_json.model_override 一个键）；留空=跟随项目/全局默认/自动"
              data-model-override-select=""
            >
              <option value="">不指定（跟随项目/全局默认/自动）</option>
              {catalogOptions.map((m) => {
                // zx_20261219_2 S3：类别契合前缀由 shared-types 强度表派生（未评估不加前缀，不手抄强度表）。
                const cat = recorded?.categoryFit?.category;
                const st = cat ? categoryStrengthOf(m.name, cat) : null;
                const prefix = st === null ? '' : (st >= 5 ? '[首选]' : st >= 3 ? '[强]' : '[兜底]');
                return (
                  <option key={`${m.name}|${m.provider}`} value={m.name}>
                    {`${prefix}${m.name}${m.provider ? ` · ${m.provider}` : ''}`}
                  </option>
                );
              })}
            </select>
          ) : (
            <input
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              placeholder={catalogLoading ? '模型目录加载中…（可手动输入模型名）' : '本任务指定模型（留空=跟随项目/全局/自动）'}
              className="flex-1 min-w-0 border rounded px-2 py-1 text-xs"
              aria-label="任务指定模型"
            />
          )}
          <button
            type="button"
            onClick={() => void saveOverride()}
            disabled={saving || unchanged}
            className="px-2 py-1 text-xs bg-accent text-paper rounded disabled:opacity-50"
            title={unchanged ? '未更改（留空=不指定；请先选择模型或已做出的更改）' : '只写本任务 context_json.model_override 一个键（兄弟键原样保留）'}
          >
            指定模型
          </button>
          {ov?.task_override && (
            <button
              type="button"
              onClick={() => void saveOverride(null)}
              disabled={saving}
              className="px-2 py-1 text-xs border rounded disabled:opacity-50"
              title="清除本任务指定（删 context_json.model_override 一个键），回落项目指定 > 全局默认 > 自动"
            >
              清除指定
            </button>
          )}
        </div>
        {catalogHidden > 0 && (
          <p className="text-micro text-ink-mute mt-1" data-model-override-hidden={catalogHidden}>
            {`已隐藏 ${catalogHidden} 个不可用模型（未启用或无可用端点）`}
          </p>
        )}
        {catalogErr && (
          <p className="text-micro text-bad mt-1" title={catalogErr}>
            模型目录读不到（可手动输入模型名）：{catalogErr}
          </p>
        )}
        <p className="text-micro text-ink-mute mt-1">
          优先级：恢复路（续跑沿用）&gt; 任务指定 &gt; 项目指定 &gt; 全局默认；指定模型不在本次可用池时如实回落自动选型（applied=false），并记入任务选型记录。
        </p>
      </details>
      <ActionFeedback note={fb.note} onClose={() => fb.setNote(null)} />
    </div>
  );
}

export default TaskModelOverrideCard;
