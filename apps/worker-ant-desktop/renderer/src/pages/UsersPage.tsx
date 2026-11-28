import { PageHeader } from '../components/ui';
// zx_20261128_3 P2（UI-3）：卡片/分段统一走共用原语。
import { Section } from '../components/ui/Card';
import { useState, useEffect } from 'react';
import { notifyDialog } from '../lib/dialog';
import { admin, invoke, license as licenseApi } from '../lib/ipc';
import { Users, RefreshCw, Shield, Plus, Key, Link } from 'lucide-react';
import { formatDbTime } from '../lib/deliverable-view';
import { seatText, seatsFull } from '../lib/seat-view';
import type { SeatUsage } from '../../../src/main/core/seat-quota.js';

interface User { id: string; email: string; name: string; role: string; created_at: string; }

const ROLES = ['super_admin', 'admin', 'developer', 'viewer'] as const;

export default function UsersPage() {
  const [users, setUsers] = useState<User[]>([]);
  const [seats, setSeats] = useState<SeatUsage | null>(null);
  const [loading, setLoading] = useState(true);
  const [editUser, setEditUser] = useState<User | null>(null);
  const [editRole, setEditRole] = useState('');
  const [showAdd, setShowAdd] = useState(false);
  const [addForm, setAddForm] = useState({ email:'', password:'', name:'', role:'viewer' });
  const [resetPwUser, setResetPwUser] = useState<User | null>(null);
  const [newPw, setNewPw] = useState('');
  const [inviteLink, setInviteLink] = useState('');

  useEffect(() => { load(); }, []);
  async function load() {
    setLoading(true);
    try { const d = await admin.users() as unknown as User[]; setUsers(d); } catch {}
    // 席位用量取 main 侧的同一份投影（不在前端数 users.length——删/禁/并发会让两处各说各话）。
    try { const st = await licenseApi.status(); setSeats(st.seats); } catch { setSeats(null); }
    setLoading(false);
  }
  async function handleRoleChange() { if (!editUser) return; try { await invoke('auth:changeRole', { userId: editUser.id, role: editRole }); setEditUser(null); load(); } catch {} }
  async function handleAddUser() { try { await invoke('auth:createUser', addForm); setShowAdd(false); setAddForm({email:'',password:'',name:'',role:'viewer'}); load(); } catch(e) { notifyDialog({ title: '操作失败', tone: 'error', body: (e as Error).message }); } }
  async function handleResetPw() { if (!resetPwUser || !newPw) return; try { await invoke('auth:resetPassword', { userId: resetPwUser.id, newPassword: newPw }); setResetPwUser(null); setNewPw(''); notifyDialog({ title: '密码已重置' }); } catch(e) { notifyDialog({ title: '操作失败', tone: 'error', body: (e as Error).message }); } }
  async function handleInvite() { try { const r = await invoke<{url:string;token:string;expires_at:string}>('auth:invite'); setInviteLink(r.url); } catch(e) { notifyDialog({ title: '操作失败', tone: 'error', body: (e as Error).message }); } }

  const roleBadge = (r: string) => {
    const m: Record<string, string> = { super_admin: 'bg-bad-soft text-bad', admin: 'bg-warn-soft text-warn', developer: 'bg-accent-soft text-accent', viewer: 'bg-paper text-ink-mute' };
    return m[r] || 'bg-paper';
  };

  if (loading) return <div className="flex justify-center py-12"><div className="animate-spin h-8 w-8 border-2 border-accent border-t-transparent rounded-full"/></div>;
  return (
    <div>
      <div className="flex items-center justify-between mb-6">
        <div className="flex items-center gap-3">
          <PageHeader eyebrow="运维" title="用户管理" claim="谁能登录这台工蚁：账号、角色、邀请链接都在这里管。" />
          {/* zx_20261017_1 批五: 用量取 `license:status.seats`（与设置页同源，不在前端数 users.length）。
              zx_20261029_2 M6 文案统一：一律称「本机账号」（跨机容量看协同节点，不暗示团队席位）。 */}
          <span className={`text-xs px-2 py-0.5 rounded-full ${seatsFull(seats) ? 'bg-warn-soft text-warn' : 'bg-paper text-ink-mute'}`}>{seatText(seats)}</span>
        </div>
        <div className="flex items-center gap-2">
          <button aria-label="刷新" onClick={load} className="p-2 hover:bg-paper rounded-control"><RefreshCw className="w-4 h-4"/></button>
          <button onClick={handleInvite} disabled={seatsFull(seats)} title={seatsFull(seats) ? '本机账号已满：邀请发出也接不进来，升级档位可增加上限' : undefined} className="flex items-center gap-1 px-3 py-1.5 bg-accent text-paper rounded-control text-sm hover:bg-accent/90 disabled:opacity-50 disabled:cursor-not-allowed"><Link className="w-3.5 h-3.5"/>邀请用户</button>
          <button onClick={()=>setShowAdd(true)} disabled={seatsFull(seats)} title={seatsFull(seats) ? '本机账号已满：升级档位可增加上限' : undefined} className="flex items-center gap-1 px-3 py-1.5 bg-accent text-paper rounded-control text-sm hover:bg-accent/90 disabled:opacity-50 disabled:cursor-not-allowed"><Plus className="w-3.5 h-3.5"/>添加用户</button>
        </div>
      </div>
      {seatsFull(seats) && (
        <p className="mb-4 text-xs text-warn bg-warn-soft border border-warn/30 rounded-control px-3 py-2">
          本机账号已满：现有 {seats?.used} 个账号不受影响；新建/受邀账号须先升级档位（或移除账号）后才会被接受。
        </p>
      )}
      {inviteLink && (
        <div className="mb-4 p-3 bg-ok-soft border border-ok/30 rounded-control">
          <p className="text-sm font-medium text-ok">邀请链接已生成（72小时有效）</p>
          <div className="flex items-center gap-2 mt-1">
            <code className="text-xs bg-surface px-2 py-1 rounded flex-1 font-mono break-all">{inviteLink}</code>
            <button onClick={() => navigator.clipboard.writeText(inviteLink).then(() => notifyDialog({ title: '邀请链接已复制' }))} className="text-xs px-2 py-1 bg-ok text-paper rounded hover:bg-ok">复制</button>
          </div>
        </div>
      )}
      {users.length===0 ? <p className="text-ink-mute text-center py-12">暂无用户</p> : (
        <Section padded={false} className="overflow-hidden">
          <table className="w-full text-sm">
            <thead className="bg-paper border-b"><tr><th className="text-left p-3 font-medium text-ink-mute">用户</th><th className="text-left p-3 font-medium text-ink-mute">角色</th><th className="text-left p-3 font-medium text-ink-mute hidden md:table-cell">注册时间</th><th className="text-right p-3 font-medium text-ink-mute">操作</th></tr></thead>
            <tbody>{users.map(u => (
              <tr key={u.id} className="border-t hover:bg-paper">
                <td className="p-3"><p className="font-medium">{u.name||'—'}</p><p className="text-xs text-ink-mute">{u.email}</p></td>
                <td className="p-3"><span className={`text-xs px-2 py-0.5 rounded-full font-medium ${roleBadge(u.role)}`}>{u.role}</span></td>
                <td className="p-3 text-ink-mute hidden md:table-cell">{formatDbTime(u.created_at, { dateOnly: true })}</td>
                <td className="p-3 text-right">
                  <button aria-label="修改角色" onClick={() => { setEditUser(u); setEditRole(u.role); }} className="p-1.5 hover:bg-accent-soft rounded" title="修改角色"><Shield className="w-4 h-4 text-accent"/></button>
                  <button aria-label="重置密码" onClick={() => { setResetPwUser(u); setNewPw(''); }} className="p-1.5 hover:bg-warn-soft rounded" title="重置密码"><Key className="w-4 h-4 text-warn"/></button>
                </td>
              </tr>
            ))}</tbody>
          </table>
        </Section>
      )}

      {/* 修改角色弹窗 */}
      {editUser && (
        <div className="fixed inset-0 bg-black/30 flex items-center justify-center z-50" onClick={() => setEditUser(null)}>
          <div className="bg-surface rounded-card shadow-lg p-6 w-full max-w-sm" onClick={e => e.stopPropagation()}>
            <h3 className="text-lg font-bold mb-4">修改角色 — {editUser.email}</h3>
            <select value={editRole} onChange={e => setEditRole(e.target.value)} className="w-full px-3 py-2 border rounded-control text-sm mb-4">{ROLES.map(r => <option key={r} value={r}>{r}</option>)}</select>
            <div className="flex justify-end gap-2"><button onClick={() => setEditUser(null)} className="px-4 py-2 border rounded-control text-sm">取消</button><button onClick={handleRoleChange} className="px-4 py-2 bg-accent text-paper rounded-control text-sm">保存</button></div>
          </div>
        </div>
      )}

      {/* 添加用户弹窗 */}
      {showAdd && (
        <div className="fixed inset-0 bg-black/30 flex items-center justify-center z-50" onClick={() => setShowAdd(false)}>
          <div className="bg-surface rounded-card shadow-lg p-6 w-full max-w-sm" onClick={e => e.stopPropagation()}>
            <h3 className="text-lg font-bold mb-4">添加用户</h3>
            <div className="space-y-3">
              <div><label className="text-sm font-medium">邮箱*</label><input value={addForm.email} onChange={e=>setAddForm({...addForm,email:e.target.value})} className="w-full px-3 py-2 border rounded-control text-sm mt-1" placeholder="user@example.com"/></div>
              <div><label className="text-sm font-medium">密码*</label><input type="password" value={addForm.password} onChange={e=>setAddForm({...addForm,password:e.target.value})} className="w-full px-3 py-2 border rounded-control text-sm mt-1" placeholder="最小6位"/></div>
              <div><label className="text-sm font-medium">姓名</label><input value={addForm.name} onChange={e=>setAddForm({...addForm,name:e.target.value})} className="w-full px-3 py-2 border rounded-control text-sm mt-1"/></div>
              <div><label className="text-sm font-medium">角色</label><select value={addForm.role} onChange={e=>setAddForm({...addForm,role:e.target.value})} className="w-full px-3 py-2 border rounded-control text-sm mt-1">{ROLES.map(r=><option key={r} value={r}>{r}</option>)}</select></div>
            </div>
            <div className="flex justify-end gap-2 mt-6"><button onClick={()=>setShowAdd(false)} className="px-4 py-2 border rounded-control text-sm">取消</button><button onClick={handleAddUser} disabled={!addForm.email||!addForm.password||seatsFull(seats)} className="px-4 py-2 bg-accent text-paper rounded-control text-sm disabled:opacity-50">添加</button></div>
          </div>
        </div>
      )}

      {/* 重置密码弹窗 */}
      {resetPwUser && (
        <div className="fixed inset-0 bg-black/30 flex items-center justify-center z-50" onClick={() => setResetPwUser(null)}>
          <div className="bg-surface rounded-card shadow-lg p-6 w-full max-w-sm" onClick={e => e.stopPropagation()}>
            <h3 className="text-lg font-bold mb-4">重置密码 — {resetPwUser.email}</h3>
            <div><label className="text-sm font-medium">新密码</label><input type="password" value={newPw} onChange={e=>setNewPw(e.target.value)} className="w-full px-3 py-2 border rounded-control text-sm mt-1" placeholder="最小6位"/></div>
            <div className="flex justify-end gap-2 mt-6"><button onClick={()=>setResetPwUser(null)} className="px-4 py-2 border rounded-control text-sm">取消</button><button onClick={handleResetPw} disabled={!newPw} className="px-4 py-2 bg-accent text-paper rounded-control text-sm disabled:opacity-50">重置</button></div>
          </div>
        </div>
      )}
    </div>
  );
}
