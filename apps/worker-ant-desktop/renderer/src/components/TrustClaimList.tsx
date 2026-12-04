/**
 * S4（方案 `plans/improve/zx_20261204_8.md` §1.4 / A8–A9）：**三条信任声明的唯一渲染口** + 每条一个「看证据」。
 *
 * 为什么要一个组件、三处共用：首启向导挂两处（ANS 屏 / 选项目屏）、系统设置挂一处（信任卡）——
 * 若各写一遍，同一个说法会出现三个版本（正是方案写法约束要防的「各说各话」）。
 * 文案与证据锚点全在 `lib/trust-claims.ts`，本组件**只渲染、不造词**。
 *
 * 「看证据」= 就地展开，不弹窗、不跳页（首启向导是阻塞流程，跳走会把用户弄丢）：
 *   · 本机路径（`local-run`）→ 既有 `project:projectsDir` 取真路径 + preload 既有 `showItemInFolder` 定位（A9：不新增 IPC）；
 *   · 台账真值（`rollbackable` / `no-auto-source`）→ 走既有唯一诊断出口 `admin:diagnostics`；
 *   · 红线守卫（`no-auto-source`）→ 引擎同一个函数 `assertProposalTargetAllowed` **当场实跑**。
 * 取不到就如实说取不到（`note` 一栏），不编一条好看的证据。
 */
import { useState } from 'react';
import {
  claimsAt,
  resolveTrustEvidence,
  type TrustClaim,
  type TrustClaimId,
  type TrustEvidence,
  type TrustShowPoint,
} from '../lib/trust-claims';

export interface TrustClaimListProps {
  /** 展示点（决定显示哪几条，见 `claimsAt()`） */
  at: TrustShowPoint;
  /** 首启向导内嵌用紧凑版（字号与间距更小） */
  compact?: boolean;
}

/** 单条证据的加载态（组件内自持，不引全局 store——这只是一次点击的临时读数）。 */
interface EvidenceState {
  loading: boolean;
  data?: TrustEvidence;
  error?: string;
}

export default function TrustClaimList({ at, compact = false }: TrustClaimListProps) {
  const claims = claimsAt(at);
  const [openId, setOpenId] = useState<TrustClaimId | null>(null);
  const [ev, setEv] = useState<Partial<Record<TrustClaimId, EvidenceState>>>({});
  /** 「在文件夹中显示」的如实回话（main 侧会对非绝对路径/不存在的路径回 error）。 */
  const [folderMsg, setFolderMsg] = useState<Partial<Record<TrustClaimId, string>>>({});

  if (claims.length === 0) return null;

  async function load(id: TrustClaimId): Promise<void> {
    setEv((prev) => ({ ...prev, [id]: { loading: true } }));
    try {
      const data = await resolveTrustEvidence(id);
      setEv((prev) => ({ ...prev, [id]: { loading: false, data } }));
    } catch (e) {
      // resolve* 内部已各自兜错；能走到这里说明是未预期的异常——照样如实上屏，不吞。
      setEv((prev) => ({ ...prev, [id]: { loading: false, error: (e as Error)?.message || '读取证据时出错' } }));
    }
  }

  function toggle(id: TrustClaimId): void {
    if (openId === id) { setOpenId(null); return; }
    setOpenId(id);
    if (!ev[id]) void load(id);
  }

  async function showInFolder(id: TrustClaimId, dir: string): Promise<void> {
    const api = window.electronAPI;
    if (!api?.showItemInFolder) {
      setFolderMsg((prev) => ({ ...prev, [id]: '当前环境不支持「在文件夹中显示」' }));
      return;
    }
    try {
      // preload 返回 main 的**原始信封**（`{data}` / `{error}`）——不能只看 resolve 就当成功。
      const r = (await api.showItemInFolder(dir)) as { error?: { message?: string } } | undefined;
      setFolderMsg((prev) => ({
        ...prev,
        [id]: r?.error ? `未能定位：${r.error.message || '路径不存在'}` : '已在文件管理器中定位',
      }));
    } catch (e) {
      setFolderMsg((prev) => ({ ...prev, [id]: `未能定位：${(e as Error)?.message || '未知原因'}` }));
    }
  }

  const sentenceCls = compact ? 'text-xs' : 'text-sm';
  const btnCls = compact
    ? 'shrink-0 px-2 py-0.5 border rounded-control text-mini text-ink-soft hover:bg-paper'
    : 'shrink-0 px-2.5 py-1 border rounded-control text-xs text-ink-soft hover:bg-paper';

  return (
    <div className={compact ? 'space-y-1.5' : 'space-y-3'}>
      {claims.map((claim: TrustClaim) => {
        const state = ev[claim.id];
        const open = openId === claim.id;
        return (
          <div key={claim.id}>
            <div className="flex items-start justify-between gap-2">
              <p className={`${sentenceCls} text-ink-soft`}>{claim.sentence}</p>
              <button
                type="button"
                onClick={() => toggle(claim.id)}
                aria-expanded={open}
                className={btnCls}
                title={claim.hint}
              >
                {open ? '收起' : '看证据'}
              </button>
            </div>
            <p className={`${compact ? 'text-mini' : 'text-xs'} text-ink-mute mt-0.5`}>{claim.hint}</p>

            {open && (
              <div className="mt-2 rounded-control border border-line bg-paper/60 p-3 space-y-1.5">
                {state?.loading && <p className="text-xs text-ink-mute">正在取真值…</p>}
                {state?.error && <p className="text-xs text-bad">证据读取失败：{state.error}</p>}
                {state?.data && (
                  <>
                    {state.data.rows.length > 0 && (
                      <dl className="space-y-1">
                        {state.data.rows.map((row) => (
                          <div key={row.label} className="flex items-start justify-between gap-3">
                            <dt className="text-xs text-ink-mute shrink-0 max-w-[45%] break-all">{row.label}</dt>
                            <dd className="text-xs font-mono text-ink-soft text-right break-all">{row.value}</dd>
                          </div>
                        ))}
                      </dl>
                    )}
                    {state.data.folderPath && (
                      <div className="flex items-center gap-2 pt-0.5">
                        <button
                          type="button"
                          onClick={() => void showInFolder(claim.id, state.data!.folderPath)}
                          className={btnCls}
                        >
                          在文件夹中显示
                        </button>
                        {folderMsg[claim.id] && <span className="text-mini text-ink-mute">{folderMsg[claim.id]}</span>}
                      </div>
                    )}
                    {state.data.note && <p className="text-mini text-ink-mute">{state.data.note}</p>}
                  </>
                )}

                {/* 证据锚点：声明到底凭哪一行真源成立（方案 A8「每条声明都能指到具体文件/台账字段」）。
                    路径/字段逐字可 grep，不写形容词。 */}
                <div className="pt-1.5 border-t border-line/70 space-y-0.5">
                  <p className="text-mini text-ink-mute">依据（文件:行 / 台账字段，可逐字核对）</p>
                  {claim.anchors.map((a) => (
                    <p key={`${a.where}#${a.what}`} className="text-mini font-mono text-ink-mute break-all">
                      {a.where}{a.line != null ? `:${a.line}` : ''} · {a.what}
                    </p>
                  ))}
                </div>
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}
