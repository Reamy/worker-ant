import { PageHeader } from '../components/ui';
// zx_20261128_3 P2（UI-3）：卡片/分段统一走共用原语。
import { Section } from '../components/ui/Card';
import { useState, useEffect } from 'react';
import { notifyDialog, confirmDialog } from '../lib/dialog';
import { ansProxy, ans as ansApi } from '../lib/ipc';
import { Key, RefreshCw, Plus, Trash2, Copy, X } from 'lucide-react';
import { formatDbTime } from '../lib/deliverable-view';

interface ApiKey { id: string; key_prefix?: string; name?: string; status?: string; resource_groups?: string[]; created_at?: string; last_used_at?: string; }
interface NewKeyResult { api_key: string; secret: string; name: string; resource_groups: string[]; }

export default function ApiKeysPage() {
  const [keys, setKeys] = useState<ApiKey[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [showForm, setShowForm] = useState(false);
  const [newKey, setNewKey] = useState<NewKeyResult | null>(null);
  const [copied, setCopied] = useState<string | null>(null);
  const [ansBaseUrl, setAnsBaseUrl] = useState('');

  useEffect(() => { load(); }, []);
  useEffect(() => { ansApi.defaults().then((d) => setAnsBaseUrl(d.baseUrl)).catch(() => setAnsBaseUrl('')); }, []);
  async function load() { setLoading(true); setError(''); try { const d = await ansProxy.get<ApiKey[]>('/api/v1/auth/api-keys'); setKeys(d as ApiKey[]); } catch(e) { setError((e as Error).message); } setLoading(false); }
  async function handleDelete(prefix: string) { if (!(await confirmDialog({ title: '确定吊销此 API Key？' }))) return; try { await ansProxy.delete(`/api/v1/auth/api-keys/${prefix}`); load(); } catch {} }

  async function copyToClipboard(text: string, label: string) {
    try { await navigator.clipboard.writeText(text); setCopied(label); setTimeout(() => setCopied(null), 2000); } catch { notifyDialog({ title: '复制失败', tone: 'error' }); }
  }

  if (loading) return <div className="flex justify-center py-12"><div className="animate-spin h-8 w-8 border-2 border-accent border-t-transparent rounded-full" /></div>;
  return (
    <div>
      <div className="flex items-center justify-between mb-6">
        <PageHeader eyebrow="资源" title="API Keys" claim="给程序用的钥匙：一钥一用途，吊销即失效；本页只发与收，不代你调模型。" />
        <div className="flex items-center gap-2">
          <button aria-label="刷新" onClick={load} className="p-2 hover:bg-paper rounded-control" title="刷新"><RefreshCw className="w-4 h-4" /></button>
          <button onClick={() => { setNewKey(null); setShowForm(true); }} className="flex items-center gap-1 px-3 py-1.5 bg-accent text-paper rounded-control text-sm hover:bg-accent/90"><Plus className="w-3.5 h-3.5" />创建 API Key</button>
        </div>
      </div>
      {error && <p className="text-bad text-sm mb-4">错误: {error}</p>}

      {keys.length === 0 ? <p className="text-ink-mute text-center py-12">暂无 API Key</p> : (
        <div className="space-y-2 mb-6">
          {keys.map(k => (
            <Section padded={false} className="p-4 flex items-center justify-between">
              <div className="flex items-center gap-3 min-w-0 flex-1">
                <Key className="w-5 h-5 text-warn flex-shrink-0" />
                <div>
                  <h3 className="font-medium font-mono text-sm">{k.key_prefix || k.id?.slice(0, 12)}****</h3>
                  <div className="flex items-center gap-2 mt-0.5">
                    <span className="text-xs text-ink-mute">{k.name || '—'}</span>
                    <span className={`text-micro px-1.5 py-0.5 rounded ${k.status === 'active' ? 'bg-ok-soft text-ok' : 'bg-bad-soft text-bad'}`}>{k.status === 'active' ? '启用' : '已吊销'}</span>
                    {k.resource_groups && k.resource_groups.length > 0 && k.resource_groups.map(g => <span key={g} className="text-micro px-1.5 py-0.5 rounded bg-accent-soft text-accent">{g}</span>)}
                    <span className="text-xs text-ink-mute">创建: {formatDbTime(k.created_at) || '—'}</span>
                    {k.status === 'active' && (
                      <button onClick={(e) => { e.stopPropagation(); const v = prompt('编辑资源组（逗号分隔，留空=全部资源）', (k.resource_groups || []).join(', ')); if (v !== null) { const g = v.split(',').map(s=>s.trim()).filter(Boolean); ansProxy.put(`/api/v1/auth/api-keys/${k.key_prefix || k.id}`, {resource_groups:g}).then(load).catch(()=>{}); } }} className="text-micro px-1 py-0.5 bg-paper rounded hover:bg-line ml-1">编辑</button>
                    )}
                  </div>
                </div>
              </div>
              <div className="flex items-center gap-1 flex-shrink-0">
                <button aria-label="复制 Key 前缀" onClick={() => copyToClipboard(k.key_prefix || '', k.key_prefix || '')} className="p-1.5 hover:bg-paper rounded" title="复制 Key 前缀">
                  {copied === k.key_prefix ? <span className="text-xs text-ok px-1">已复制</span> : <Copy className="w-4 h-4 text-ink-mute" />}
                </button>
                {k.status === 'active' && <button aria-label="吊销" onClick={() => handleDelete(k.key_prefix || k.id)} className="p-1 hover:bg-bad-soft rounded" title="吊销"><Trash2 className="w-3.5 h-3.5 text-bad" /></button>}
              </div>
            </Section>
          ))}
        </div>
      )}

      {/* 使用说明 */}
      <Section padded={false} className="p-4">
        <h3 className="font-bold mb-3">使用说明</h3>
        <div className="text-sm text-ink-soft space-y-2">
          <p>向 ANS API 发起请求时需要携带以下 HTTP 头：</p>
          <div className="space-y-1 font-mono text-xs bg-paper p-3 rounded">
            <p><span className="text-accent">X-Api-Key</span>: wa_xxxxxxxxxxxxx</p>
            <p><span className="text-accent">X-Timestamp</span>: {Date.now()}</p>
            <p><span className="text-accent">X-Signature</span>: HMAC-SHA256(secret, timestamp + ':' + request_body)</p>
          </div>
          <p className="text-xs text-ink-mute">签名算法：使用创建时返回的 Secret，将时间戳和请求体用冒号拼接后做 HMAC-SHA256 签名</p>
          <p className="text-xs text-ink-mute">资源组：为空=可访问全部资源；设置后仅匹配同组或无组资源</p>
          <div className="mt-2 flex items-center gap-2">
            <button onClick={() => copyToClipboard(`curl -H "X-Api-Key: YOUR_KEY" -H "X-Timestamp: ${Date.now()}" -H "X-Signature: YOUR_SIGNATURE" ${ansBaseUrl || 'http://localhost:27183'}/api/v1/models`, 'curl')} className="text-xs px-2 py-1 bg-paper rounded hover:bg-line">
              {copied === 'curl' ? '已复制' : '复制 curl 示例'}
            </button>
          </div>
        </div>
      </Section>

      {showForm && <CreateKeyDialog onSuccess={(result) => { setNewKey(result); setShowForm(false); load(); }} onClose={() => setShowForm(false)} />}
      {newKey && (
        <div className="fixed inset-0 bg-black/30 flex items-center justify-center z-50" onClick={() => setNewKey(null)}>
          <div className="bg-surface rounded-card shadow-lg p-6 w-full max-w-md" onClick={e => e.stopPropagation()}>
            <div className="flex items-center justify-between mb-4">
              <h3 className="text-lg font-bold text-bad">Secret 仅显示一次</h3>
              <button aria-label="关闭" onClick={() => setNewKey(null)} className="p-1 hover:bg-paper rounded"><X className="w-4 h-4" /></button>
            </div>
            <p className="text-sm text-bad mb-3">请立即复制并安全保存，关闭后将无法再次查看！</p>
            <div className="space-y-3">
              <div>
                <label className="text-xs text-ink-mute">API Key</label>
                <div className="flex items-center gap-2 mt-1">
                  <code className="text-xs bg-paper px-2 py-1.5 rounded flex-1 break-all font-mono">{newKey.api_key}</code>
                  <button aria-label="复制" onClick={() => copyToClipboard(newKey.api_key, 'apikey')} className="p-1 hover:bg-paper rounded"><Copy className="w-4 h-4" /></button>
                </div>
              </div>
              <div>
                <label className="text-xs text-ink-mute">Secret</label>
                <div className="flex items-center gap-2 mt-1">
                  <code className="text-xs bg-paper px-2 py-1.5 rounded flex-1 break-all font-mono">{newKey.secret}</code>
                  <button aria-label="复制" onClick={() => copyToClipboard(newKey.secret, 'secret')} className="p-1 hover:bg-paper rounded"><Copy className="w-4 h-4" /></button>
                </div>
              </div>
              {newKey.resource_groups?.length > 0 && (
                <div className="flex gap-1 flex-wrap">
                  {newKey.resource_groups.map(g => <span key={g} className="text-micro px-1.5 py-0.5 rounded bg-accent-soft text-accent">{g}</span>)}
                </div>
              )}
            </div>
            <div className="flex justify-end mt-4">
              <button onClick={() => setNewKey(null)} className="px-4 py-2 bg-accent text-paper rounded-control text-sm hover:bg-accent/90">我已保存</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

function CreateKeyDialog({ onSuccess, onClose }: { onSuccess: (result: NewKeyResult) => void; onClose: () => void }) {
  const [name, setName] = useState('');
  const [groupsStr, setGroupsStr] = useState('');
  const [saving, setSaving] = useState(false);

  async function submit() {
    setSaving(true);
    try {
      const groups = groupsStr.split(',').map(s => s.trim()).filter(Boolean);
      const r = await ansProxy.post<NewKeyResult>('/api/v1/auth/api-keys', { name: name || 'default', resource_groups: groups });
      if (r) onSuccess(r as NewKeyResult);
    } catch {}
    setSaving(false);
  }

  return (
    <div className="fixed inset-0 bg-black/30 flex items-center justify-center z-50" onClick={onClose}>
      <div className="bg-surface rounded-card shadow-lg p-6 w-full max-w-md" onClick={e => e.stopPropagation()}>
        <div className="flex items-center justify-between mb-4">
          <h3 className="text-lg font-bold">创建 API Key</h3>
          <button aria-label="关闭" onClick={onClose} className="p-1 hover:bg-paper rounded"><X className="w-4 h-4" /></button>
        </div>
        <div className="space-y-3">
          <div><label className="text-sm font-medium">名称</label><input value={name} onChange={e => setName(e.target.value)} className="w-full px-3 py-2 border rounded-control text-sm mt-1 focus:outline-none focus:ring-2 focus:ring-accent" placeholder="如 team-a-key" /></div>
          <div><label className="text-sm font-medium">资源组（逗号分隔，留空=全部资源可见）</label><input value={groupsStr} onChange={e => setGroupsStr(e.target.value)} className="w-full px-3 py-2 border rounded-control text-sm mt-1 focus:outline-none focus:ring-2 focus:ring-accent" placeholder="如 team-a,team-b" /><p className="text-xs text-ink-mute mt-1">绑定资源组后，此 Key 只能访问对应资源组的模型/技能/MCP/A2A</p></div>
        </div>
        <div className="flex justify-end gap-2 mt-6">
          <button onClick={onClose} className="px-4 py-2 border rounded-control text-sm hover:bg-paper">取消</button>
          <button onClick={submit} disabled={saving} className="px-4 py-2 bg-accent text-paper rounded-control text-sm hover:bg-accent/90 disabled:opacity-50"><Key className="w-4 h-4 inline mr-1" />生成</button>
        </div>
      </div>
    </div>
  );
}
