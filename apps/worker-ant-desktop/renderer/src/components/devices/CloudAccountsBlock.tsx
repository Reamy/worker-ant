/**
 * zx_20261204_3 S5「器」：设备云账号面板——**表单/按钮/标签全部由 Provider 描述符派生**。
 *
 * 病根：旧面板把「涂鸦」「HA」写死在 JSX 里，美的/小米的 Provider 已实现却没有任何入口。
 * 本组件只认 `devices:cloud_accounts` 回包的 `providers`；新增一家厂商不需要改这里。
 *
 * 纪律：
 *   · 凭据只写不读：输入框留空 = 不修改；回包只有 `secretSet` / `credentialsSet`（字段名，不含值）。
 *   · 不自判"连没连上"：测试/同步结果原样上屏（超时/HTTP 码/厂商因由）。
 *   · 未联调厂商（美的/小米）在卡片上带 `[需真账号验证]`，不写"已支持"。
 */
import { useCallback, useEffect, useState } from 'react';
import { Cloud, Plus } from 'lucide-react';
import {
  devices as devicesApi,
  type CloudAccountProviderId,
  type CloudAccountView,
  type CloudAccountsPayload,
} from '../../lib/ipc';
import { confirmDialog } from '../../lib/dialog';
import { formatDbTime } from '../../lib/deliverable-view';
import type { DeviceTestResult } from '../../../../src/main/core/device-diagnostics.js';
import type { CredentialField, ProviderDescriptor } from '../../../../src/main/core/providers/provider-descriptors.js';
import { TestResultLine } from './TestResultLine';

function fieldValue(form: Record<string, string>, f: CredentialField): string {
  return form[f.key] ?? (f.kind === 'select' ? (f.options?.[0] ?? '') : '');
}

export function CloudConfigBlock({ locked }: { locked: boolean }) {
  const [payload, setPayload] = useState<CloudAccountsPayload | null>(null);
  const [editing, setEditing] = useState<{ id?: string; provider: CloudAccountProviderId } | null>(null);
  const [newProvider, setNewProvider] = useState<CloudAccountProviderId | ''>('');
  const [label, setLabel] = useState('');
  const [form, setForm] = useState<Record<string, string>>({});
  const [enabled, setEnabled] = useState(true);
  const [busy, setBusy] = useState<string | null>(null);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [testResults, setTestResults] = useState<Record<string, DeviceTestResult | null>>({});

  const descriptors: ProviderDescriptor[] = payload?.providers ?? [];
  const descriptorOf = useCallback(
    (id: string | null | undefined): ProviderDescriptor | null => descriptors.find((d) => d.id === id) ?? null,
    [descriptors],
  );

  const load = useCallback(async () => {
    try {
      const next = await devicesApi.cloudAccounts();
      setPayload(next);
      const list = next.providers ?? [];
      setNewProvider((prev) => (prev && list.some((d) => d.id === prev) ? prev : (list[0]?.id ?? '')));
    } catch (e) {
      setMsg({ ok: false, text: (e as Error)?.message || '读取设备云账号失败' });
    }
  }, []);
  useEffect(() => { void load(); }, [load]);

  function startCreate(provider: CloudAccountProviderId) {
    const d = descriptorOf(provider);
    if (!d) return;
    setEditing({ provider });
    setLabel('');
    setForm(Object.fromEntries([...d.configFields, ...d.credentialFields].map((f) => [f.key, fieldValue({}, f)])));
    setEnabled(true);
    setMsg(null);
  }

  function startEdit(account: CloudAccountView) {
    const d = descriptorOf(account.provider);
    if (!d) return;
    const next: Record<string, string> = {};
    for (const f of d.configFields) next[f.key] = String(account.config[f.key] ?? '') || (f.kind === 'select' ? (f.options?.[0] ?? '') : '');
    for (const f of d.credentialFields) next[f.key] = ''; // 留空 = 不修改已存凭据
    setEditing({ id: account.id, provider: account.provider });
    setLabel(account.label);
    setForm(next);
    setEnabled(account.enabled);
    setMsg(null);
  }

  async function save() {
    if (!editing) return;
    const d = descriptorOf(editing.provider);
    if (!d) return;
    setBusy('save'); setMsg(null);
    try {
      const config = Object.fromEntries(d.configFields.map((f) => [f.key, (form[f.key] ?? '').trim()]));
      const credentials = Object.fromEntries(
        d.credentialFields.map((f) => [f.key, (form[f.key] ?? '').trim()]).filter(([, v]) => v),
      );
      const input = {
        ...(editing.id ? { id: editing.id } : { provider: editing.provider }),
        label: label.trim(),
        config,
        enabled,
        ...(Object.keys(credentials).length > 0 ? { credentials } : {}),
      };
      await devicesApi.cloudAccountSave(input);
      setEditing(null);
      setMsg({ ok: true, text: '已保存。可点「同步」把该账号下的设备拉进台账。' });
      await load();
    } catch (e) {
      setMsg({ ok: false, text: (e as Error)?.message || '保存失败' });
    } finally { setBusy(null); }
  }

  async function sync(account: CloudAccountView) {
    setBusy(`sync:${account.id}`); setMsg(null);
    try {
      const r = await devicesApi.cloudAccountSync(account.id);
      const skipped = r.skipped > 0 ? `，${r.skipped} 台因容量上限未入账` : '';
      setMsg({ ok: true, text: `${account.label} 同步完成：新增 ${r.added} 台 / 刷新 ${r.updated} 台${skipped}（账号下共 ${r.total} 台）。` });
      await load();
    } catch (e) {
      setMsg({ ok: false, text: (e as Error)?.message || '同步失败' });
    } finally { setBusy(null); }
  }

  /** 用**已保存**的凭据只读测一次（不写台账、不改设备）。 */
  async function test(account: CloudAccountView) {
    setBusy(`test:${account.id}`); setMsg(null);
    setTestResults((prev) => ({ ...prev, [account.id]: null }));
    try {
      const r = await devicesApi.cloudAccountTest(account.id);
      setTestResults((prev) => ({ ...prev, [account.id]: r }));
    } catch (e) {
      setMsg({ ok: false, text: (e as Error)?.message || '测试失败' });
    } finally { setBusy(null); }
  }

  async function remove(account: CloudAccountView) {
    if (!(await confirmDialog({ title: `删除账号「${account.label}」`, danger: true, confirmText: '删除', body: '该账号下的设备与设备审计会一并移除（不影响其它账号）。' }))) return;
    setBusy(`delete:${account.id}`); setMsg(null);
    try {
      const r = await devicesApi.cloudAccountDelete(account.id);
      setMsg({ ok: true, text: `已删除「${account.label}」：移除设备 ${r.removedDevices} 台、审计 ${r.removedActions} 条。` });
      await load();
    } catch (e) {
      setMsg({ ok: false, text: (e as Error)?.message || '删除失败' });
    } finally { setBusy(null); }
  }

  const accounts = payload?.accounts ?? [];
  const capacity = payload?.capacity;
  const gateLocked = locked || (payload?.gate != null && !payload.gate.unlocked);
  const editingDescriptor = editing ? descriptorOf(editing.provider) : null;

  function renderField(f: CredentialField, isEdit: boolean) {
    const value = fieldValue(form, f);
    const onChange = (v: string) => setForm((prev) => ({ ...prev, [f.key]: v }));
    if (f.kind === 'select') {
      return (
        <select key={f.key} value={value} onChange={(e) => onChange(e.target.value)} aria-label={f.label}
          className="text-xs px-2 py-1 rounded border border-line-strong bg-surface">
          {(f.options ?? []).map((o) => <option key={o} value={o}>{o}</option>)}
        </select>
      );
    }
    const secret = f.kind === 'secret';
    return (
      <input
        key={f.key}
        type={secret ? 'password' : f.kind === 'url' ? 'url' : 'text'}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={secret && isEdit ? `${f.label} 已配置（留空不修改）` : (f.placeholder ?? f.label)}
        aria-label={f.label}
        autoComplete="off"
        className="text-xs px-2 py-1 rounded border border-line-strong w-[14rem] font-mono"
      />
    );
  }

  return (
    <div className="mb-4 rounded-control border border-accent/30 bg-accent-soft px-4 py-3">
      <div className="flex items-center gap-2 mb-1.5 flex-wrap">
        <Cloud className="w-4 h-4 text-accent" />
        <span className="text-sm font-medium text-ink">设备云账号</span>
        {capacity && (
          <span className="text-micro px-1.5 py-0.5 rounded bg-accent-soft text-accent">
            已用 {capacity.used}/{capacity.limit === 0 ? '不限' : capacity.limit} 个
          </span>
        )}
        <div className="ml-auto flex items-center gap-1.5">
          <select value={newProvider} onChange={(e) => setNewProvider(e.target.value as CloudAccountProviderId)}
            disabled={gateLocked || busy != null || descriptors.length === 0}
            aria-label="选择要新增的云厂商"
            className="text-mini px-2 py-1 rounded border border-accent/30 bg-surface text-ink-soft disabled:opacity-50">
            {descriptors.map((d) => <option key={d.id} value={d.id}>{d.label}</option>)}
          </select>
          <button onClick={() => { if (newProvider) startCreate(newProvider); }} disabled={gateLocked || busy != null || !newProvider}
            className="text-mini px-2.5 py-1 rounded border border-accent/30 text-accent hover:bg-accent-soft disabled:opacity-50 inline-flex items-center gap-1"
            title={gateLocked ? '专业版能力：当前档位不可新增云账号' : '新增一个该厂商的云账号'}>
            <Plus className="w-3.5 h-3.5" />新增账号
          </button>
        </div>
      </div>
      <p className="text-mini text-accent mb-2">
        一个账号一个 Provider，凭据各自加密、互不串用。同步只把设备**读进台账**；控制仍走本机授权闸（K-6：未授权只读、门锁/安防不开放写）。
        已适配：{descriptors.length > 0 ? descriptors.map((d) => d.label).join(' / ') : '正在读取厂商目录…'}；未适配厂商不显示为可用。
      </p>
      {gateLocked && (
        <p className="text-mini text-warn bg-warn-soft border border-warn/30 rounded px-2 py-1 mb-2">
          当前档位不可新增/测试/同步云账号（「设备发现」归专业版）。已有账号仍可查看与删除。
        </p>
      )}
      {accounts.length === 0 && !editing && (
        <p className="text-mini text-ink-mute">
          还没有设备云账号。选一家厂商点右上「新增账号」开始接入；本机局域网发现不依赖云账号。
        </p>
      )}
      <div className="space-y-2">
        {accounts.map((account) => {
          const d = descriptorOf(account.provider);
          const configBits = (d?.configFields ?? [])
            .map((f) => ({ label: f.label, value: String(account.config[f.key] ?? '').trim() }))
            .filter((x) => x.value)
            .map((x) => `${x.label} ${x.value}`);
          return (
            <div key={account.id} className="rounded border border-accent/30 bg-surface px-3 py-2">
              <div className="flex items-center gap-2 flex-wrap">
                <span className="text-sm font-medium text-ink">{d?.label ?? account.provider}</span>
                <span className="text-xs text-ink-mute">{account.label}</span>
                {!account.enabled && <span className="text-micro px-1.5 py-0.5 rounded bg-paper text-ink-mute">已停用</span>}
                {!account.secretSet && <span className="text-micro px-1.5 py-0.5 rounded bg-warn-soft text-warn">未配置凭据{account.credentialsMissing?.length ? `：${account.credentialsMissing.join('、')}` : ''}</span>}
                {account.configProblem && <span className="text-micro px-1.5 py-0.5 rounded bg-warn-soft text-warn">{account.configProblem}</span>}
                {account.deviceCount > 0 && <span className="text-micro px-1.5 py-0.5 rounded bg-accent-soft text-accent">台账内 {account.deviceCount} 台</span>}
                <div className="ml-auto flex items-center gap-1.5">
                  <button onClick={() => void test(account)} disabled={busy != null || gateLocked || !account.secretSet}
                    className="text-mini px-2 py-0.5 rounded border border-accent/30 text-accent hover:bg-accent-soft disabled:opacity-50"
                    title={gateLocked ? '专业版能力：当前档位不可测试' : !account.secretSet ? '请先配置凭据' : '用已保存的凭据只读测一次连接（不写台账）'}>
                    {busy === `test:${account.id}` ? '测试中…' : '测试'}
                  </button>
                  <button onClick={() => void sync(account)} disabled={busy != null || gateLocked || !account.enabled}
                    className="text-mini px-2 py-0.5 rounded border border-accent/30 text-accent hover:bg-accent-soft disabled:opacity-50"
                    title={gateLocked ? '专业版能力：当前档位不可同步' : !account.enabled ? '账号已停用' : '拉取该账号的设备并幂等入账'}>
                    {busy === `sync:${account.id}` ? '同步中…' : '同步'}
                  </button>
                  <button onClick={() => startEdit(account)}
                    className="text-mini px-2 py-0.5 rounded border border-line-strong text-ink-soft hover:bg-paper">
                    编辑
                  </button>
                  <button onClick={() => void remove(account)} disabled={busy != null}
                    className="text-mini px-2 py-0.5 rounded border border-bad/30 text-bad hover:bg-bad-soft disabled:opacity-50">
                    {busy === `delete:${account.id}` ? '删除中…' : '删除'}
                  </button>
                </div>
              </div>
              <div className="mt-1 text-mini text-ink-mute break-all">
                {configBits.length > 0 ? configBits.join(' · ') : (d?.note ?? '')}
                <span className="text-ink-mute"> · 最近同步 {account.lastSyncAt ? (formatDbTime(account.lastSyncAt) || account.lastSyncAt) : '从未'}</span>
                {account.lastSyncError && <span className="text-warn"> · 上次失败：{account.lastSyncError}</span>}
              </div>
              <TestResultLine r={testResults[account.id] ?? null} />
            </div>
          );
        })}
      </div>

      {editing && editingDescriptor && (
        <div className="mt-3 rounded border border-accent/30 bg-surface px-3 py-2">
          <div className="text-xs font-medium text-ink mb-2">
            {editing.id ? '编辑' : '新增'} · {editingDescriptor.label}
            {editingDescriptor.note.includes('[需真账号验证]') && <span className="ml-1.5 text-micro px-1.5 py-0.5 rounded bg-warn-soft text-warn">需真账号验证</span>}
          </div>
          <div className="flex items-center gap-2 flex-wrap">
            <input value={label} onChange={(e) => setLabel(e.target.value)}
              placeholder={`账号名称（如 ${editingDescriptor.defaultLabel}）`}
              aria-label="账号名称"
              className="text-xs px-2 py-1 rounded border border-line-strong w-48" />
            {editingDescriptor.configFields.map((f) => renderField(f, !!editing.id))}
            {editingDescriptor.credentialFields.map((f) => renderField(f, !!editing.id))}
            <label className="text-mini text-ink-soft inline-flex items-center gap-1 cursor-pointer">
              <input type="checkbox" checked={enabled} onChange={(e) => setEnabled(e.target.checked)} />
              启用
            </label>
            <button onClick={() => void save()} disabled={busy != null || gateLocked}
              title={gateLocked ? '专业版能力：当前档位不可保存云账号配置' : '保存云账号配置'}
              className="text-mini px-2.5 py-1 rounded bg-accent text-paper hover:bg-accent disabled:opacity-50">
              {busy === 'save' ? '保存中…' : '保存'}
            </button>
            <button onClick={() => { setEditing(null); setMsg(null); }} disabled={busy != null}
              className="text-mini px-2.5 py-1 rounded border border-line-strong text-ink-soft hover:bg-paper disabled:opacity-50">
              取消
            </button>
          </div>
          <div className="mt-1 text-micro text-ink-mute">{editingDescriptor.note}</div>
          {/* zx_20261212_1 P1-c（A-F15）：凭据"如何获取"静态指引（不回显任何凭据值）。 */}
          {editingDescriptor.credentialHint && (
            <div className="mt-1 text-micro text-accent">
              凭据获取：{editingDescriptor.credentialHint}
              {editingDescriptor.docsUrl && <a href={editingDescriptor.docsUrl} target="_blank" rel="noreferrer" className="ml-1 underline">打开</a>}
            </div>
          )}
        </div>
      )}
      {msg && <div className={`mt-1.5 text-mini ${msg.ok ? 'text-accent' : 'text-warn'}`}>{msg.text}</div>}
    </div>
  );
}
