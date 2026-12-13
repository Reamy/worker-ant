/**
 * zx_20261208_1 S1「一屏一事」·分区五：**界面与账号**。
 *
 * 这一区只承担一个决策：「这身皮与本机账号长什么样、谁能进门」。
 *   · 界面主题（只影响本机显示，不动任何配置与数据）；
 *   · 信任 · 三件可核对的事（三条声明各挂一条真实证据，文案唯一真源 `lib/trust-claims.ts`）；
 *   · 本机所有者密码 / 修改密码 / 新手引导（可重看）。
 *
 * 文案与写口**自 `SettingsPage.tsx` 原样搬来**；主题选项词表取 `lib/settings-options.ts`。
 */
import { Monitor, ShieldCheck, Lock, Compass, Check } from 'lucide-react';
import type { Dispatch, SetStateAction } from 'react';
import TrustClaimList from '../TrustClaimList';
import LocalOwnerPasswordCard from '../LocalOwnerPasswordCard';
import { Button } from '../ui';
import { blockAnchor } from '../../lib/settingsNav';
import { THEME_OPTIONS } from '../../lib/settings-options';
import type { ThemeChoice } from '../../lib/theme';

export interface InterfaceSectionProps {
  themeChoice: ThemeChoice;
  changeTheme: (next: ThemeChoice) => Promise<void>;
  tourMsg: string;
  resetTour: () => Promise<void>;
  pwForm: { oldPassword: string; newPassword: string };
  setPwForm: Dispatch<SetStateAction<{ oldPassword: string; newPassword: string }>>;
  pwMsg: string;
  pwOk: boolean;
  handleChangePassword: (e: React.FormEvent) => Promise<void>;
}

export default function InterfaceSection(p: InterfaceSectionProps) {
  const card = 'bg-surface rounded-control border p-6';
  return (
    <>
      {/* 界面主题——只影响本机显示，不改任何配置与数据 */}
      <div className={card} id={blockAnchor('theme')}>
        <h3 className="font-semibold mb-2 flex items-center gap-2">
          <Monitor className="w-4 h-4" />
          界面 · 主题
        </h3>
        <p className="text-xs text-ink-mute mb-3">只影响本机界面显示，不改任何配置与数据。跟随系统时随系统的浅色/深色自动切换。</p>
        <div className="flex flex-wrap gap-2" role="group" aria-label="界面主题">
          {THEME_OPTIONS.map((o) => {
            const active = p.themeChoice === o.value;
            return (
              <button
                key={o.value}
                type="button"
                onClick={() => void p.changeTheme(o.value)}
                aria-pressed={active}
                title={o.desc}
                className={`px-3 py-1.5 rounded-control border text-sm transition-colors ${
                  active ? 'border-accent bg-accent-soft text-accent font-medium' : 'border-line bg-surface text-ink-soft hover:bg-paper'
                }`}
              >
                {o.label}
              </button>
            );
          })}
        </div>
      </div>

      {/* 信任卡——三条声明各挂**一条真实证据**（文件:行 / 台账字段），每条一个「看证据」按钮 */}
      <div className={card} id={blockAnchor('trust')}>
        <h3 className="font-semibold mb-2 flex items-center gap-2">
          <ShieldCheck className="w-4 h-4" />
          信任 · 三件可核对的事
        </h3>
        <p className="text-xs text-ink-mute mb-3">
          下面三句只写已成立的事实；每句旁边的「看证据」会当场取真值（本机路径 / 台账字段 / 红线守卫实跑结果）。
        </p>
        <TrustClaimList at="settings-trust" />
      </div>

      {/* 本机所有者密码：首启设密码卡片也挂一次——软跳过向导后仍可设自己的密码 */}
      <div id={blockAnchor('local-owner')}>
        <LocalOwnerPasswordCard />
      </div>

      {/* 导览只有一次性标记，此前没有任何重看入口——这里给一条真的路 */}
      <div className={card} id={blockAnchor('tour')}>
        <h3 className="font-semibold mb-2 flex items-center gap-2">
          <Compass className="w-4 h-4" />
          新手引导
        </h3>
        <p className="text-xs text-ink-mute mb-3">导览只自动弹一次。想再看一遍就重置它——不影响任何配置、许可与项目数据。</p>
        <div className="flex items-center gap-2">
          <Button variant="secondary" size="sm" onClick={p.resetTour}>
            重置并回到首页
          </Button>
          {p.tourMsg && <span className="text-xs text-ink-mute">{p.tourMsg}</span>}
        </div>
      </div>

      <div className={card} id={blockAnchor('password')}>
        <h3 className="font-semibold mb-4 flex items-center gap-2">
          <Lock className="w-4 h-4" />
          修改密码
        </h3>
        <form onSubmit={p.handleChangePassword} className="space-y-3">
          <div>
            <label className="block text-sm font-medium mb-1">当前密码</label>
            <input
              type="password"
              value={p.pwForm.oldPassword}
              onChange={(e) => p.setPwForm({ ...p.pwForm, oldPassword: e.target.value })}
              required
              className="w-full max-w-xs px-3 py-2 border rounded-control text-sm focus:outline-none focus:ring-2 focus:ring-accent"
            />
          </div>
          <div>
            <label className="block text-sm font-medium mb-1">新密码</label>
            <input
              type="password"
              value={p.pwForm.newPassword}
              onChange={(e) => p.setPwForm({ ...p.pwForm, newPassword: e.target.value })}
              required
              className="w-full max-w-xs px-3 py-2 border rounded-control text-sm focus:outline-none focus:ring-2 focus:ring-accent"
            />
          </div>
          {p.pwMsg && <p className={`text-sm ${p.pwOk ? 'text-ok' : 'text-bad'}`}>{p.pwMsg}</p>}
          <Button
            type="submit"
            variant="secondary"
            icon={p.pwOk ? <Check className="w-3.5 h-3.5" /> : undefined}
          >
            {p.pwOk ? '已修改' : '修改密码'}
          </Button>
        </form>
      </div>
    </>
  );
}
