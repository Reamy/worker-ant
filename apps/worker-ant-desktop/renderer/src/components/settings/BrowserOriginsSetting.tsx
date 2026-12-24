/**
 * zx_20261222_4 B1：桌面端可配置的**浏览器代发白名单**（设置 → 高级设置 → 浏览器代发）。
 *
 * 真源：main `core/browser/policy.ts`（`BROWSER_ORIGINS_SETTING_KEY` / `parseBrowserOrigins` /
 * `BROWSER_DEFAULT_ORIGINS` / `BROWSER_PLATFORMS`），本组件只读写 `wa_settings.publish.browser_origins`，
 * 不另写第二套域名判据；保存后 main 的 `browser_*` 按调用时读取，即时生效（无需重启）。
 */
import { useEffect, useMemo, useState } from 'react';
import { Button } from '../ui';
import { invoke } from '../../lib/ipc';
import {
  BROWSER_DEFAULT_ORIGINS,
  BROWSER_ORIGINS_SETTING_KEY,
  BROWSER_PLATFORMS,
  parseBrowserOrigins,
} from '../../../../src/main/core/browser/policy.js';

export default function BrowserOriginsSetting() {
  const [raw, setRaw] = useState('');
  const [msg, setMsg] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    void (async () => {
      try {
        const v = await invoke<string | null>('settings:get', BROWSER_ORIGINS_SETTING_KEY);
        setRaw(typeof v === 'string' ? v : '');
      } catch {
        /* 读不到按空（= 缺省白名单）显示 */
      }
    })();
  }, []);

  const parsed = useMemo(() => parseBrowserOrigins(raw), [raw]);
  const effective = parsed.origins.length > 0 ? parsed.origins : [...BROWSER_DEFAULT_ORIGINS];
  const usingDefault = parsed.origins.length === 0;

  const save = async (nextRaw: string): Promise<void> => {
    setBusy(true);
    setMsg('');
    try {
      const p = parseBrowserOrigins(nextRaw);
      if (nextRaw.trim() && p.origins.length === 0) {
        setMsg('没有可保存的有效域名（示例：zhihu.com, mp.toutiao.com）；非法项已列出，请先修正。');
        return;
      }
      const canonical = nextRaw.trim() ? p.origins.join(',') : '';
      await invoke('settings:set', BROWSER_ORIGINS_SETTING_KEY, canonical);
      setRaw(canonical);
      setMsg(canonical ? `已保存：生效 ${p.origins.length} 个域名` : `已恢复缺省：生效 ${BROWSER_DEFAULT_ORIGINS.length} 个域名`);
    } catch (e) {
      setMsg(`保存失败：${(e as Error)?.message || String(e)}`);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="mt-1 pt-3 border-t space-y-2">
      <div>
        <p className="text-sm text-ink-soft">浏览器代发：允许域名白名单</p>
        <p className="text-mini text-ink-mute">
          逗号或换行分隔；可写 <span className="font-mono">https://mp.toutiao.com/</span> 或{' '}
          <span className="font-mono">*.example.com</span>（自动归一为裸域名）。<b>留空 = 使用缺省名单</b>；
          配置保存在本机设置 <span className="font-mono">{BROWSER_ORIGINS_SETTING_KEY}</span>，保存后即时生效。
          仍只允许 https；三闸与发布逐次确认不变。
        </p>
      </div>
      <textarea
        aria-label="浏览器代发允许域名白名单"
        value={raw}
        onChange={(e) => setRaw(e.target.value)}
        rows={3}
        placeholder={BROWSER_DEFAULT_ORIGINS.join(', ')}
        className="w-full px-2 py-1 border rounded text-xs font-mono"
      />
      <div className="flex flex-wrap items-center gap-2">
        <Button variant="secondary" size="sm" onClick={() => void save(raw)} loading={busy} loadingText="保存中…">
          保存白名单
        </Button>
        <Button variant="secondary" size="sm" onClick={() => void save('')} disabled={busy}>
          恢复默认
        </Button>
        <span className="text-mini text-ink-mute">
          {usingDefault ? '当前使用缺省名单' : `当前生效 ${effective.length} 个域名`}
        </span>
      </div>
      {parsed.invalid.length > 0 && (
        <p className="text-mini text-warn">
          已忽略非法项：{parsed.invalid.join('、')}
        </p>
      )}
      <p className="text-mini text-ink-mute break-all">
        当前生效：<span className="font-mono">{effective.join(', ')}</span>
      </p>
      <p className="text-mini text-ink-mute">
        已知平台入口（登录后由用户在代发浏览器内手动登录，工蚁不读 Cookie/密码）：
        {BROWSER_PLATFORMS.map((p) => `${p.label} ${p.entryUrl}`).join(' · ')}
      </p>
      {msg && <p className="text-mini text-ink-mute">{msg}</p>}
    </div>
  );
}
