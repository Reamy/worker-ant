/**
 * S4（方案 `plans/improve/zx_20261204_8.md` §1.4「信任声明三处显式化」/ §三 S4 行 / A8–A9）：
 * **三条信任声明的唯一真源** + 「看证据」的证据解析。
 *
 * 为什么要有这个模块（而不是把三句话各抄进两个页面）：
 *   ① 方案写法约束是「每条 ≤1 句、不写倍数、不写更快/更强、不写未实测承诺」——一份文案两个页面各写一遍，
 *      迟早各说各话（本仓「同一个词必须是同一个词」的既有纪律）；本文件是**唯一**文案出口。
 *   ② 方案 A9 要求「每条声明都能指到具体文件/台账字段」，且「说『不自动改源码』必须能指到红线守卫的代码位置」。
 *      故每条声明的证据是**结构化锚点**（`文件:行` + 符号名 / `表.列`），rr 脚本可逐条核到真实源码（`fs.existsSync` + 行数范围 + 符号 grep）。
 *   ③ 「看证据」按 A9 **复用既有机制**，不新增 IPC：
 *      · 本机路径 → 既有 `project:projectsDir`（`projects.projectsDir()`）+ preload 已暴露的 `showItemInFolder`
 *      · 台账真值 → 既有唯一诊断出口 `admin:diagnostics`（其 `proposals` 与 Dashboard 提案表同源）
 *      · 红线守卫 → **直接 import 引擎同一个函数** `assertProposalTargetAllowed` 在界面上**实跑**（不另写判据、不手抄前缀表）
 *
 * ⚠ 三条声明只写**已成立事实**（本文件写下的每句都能被下面的 resolve* 函数当场证明），
 *   任何一条若将来不再成立，应改文案而不是留着好看。
 */
import { projects, admin } from './ipc';
import {
  SOURCE_TREE_PREFIXES,
  assertProposalTargetAllowed,
  type SelfEvolveProposal,
} from '../../../src/main/core/self-evolve.js';

/** 三条声明的稳定 id（同时是「看证据」面板的 state key）。 */
export type TrustClaimId = 'local-run' | 'rollbackable' | 'no-auto-source';

/**
 * 三处展示位置（方案 A8 实测落点）：
 * · `setup-ans`     —— 首启第 ① 屏「连接 AI 资源（ANS 网关）」（`SetupPage.tsx` L294 区）
 * · `setup-project` —— 首启第 ② 屏「选择或新建项目」（`SetupPage.tsx` L356 区）
 * · `settings-trust`—— 系统设置「信任」卡（`SettingsPage.tsx`，新增 `cardCls('trust')`）
 */
export type TrustShowPoint = 'setup-ans' | 'setup-project' | 'settings-trust';

/**
 * 一条证据锚点：**声明到底凭哪一行真源成立**。
 * `where` 只有两种形态，rr 分别核：
 * · 仓库相对路径（`apps/…` / `packages/…` / `scripts/…`）——核文件存在 + 行号在范围内 + `what` 在该行（或该行附近）可 grep；
 * · IPC 通道（`project:projectsDir`）/ 台账表名（`wa_self_evolve_proposals`）——核该名字在对应实现文件里真实出现。
 */
export interface TrustAnchor {
  /** 真源位置：仓库相对路径，或 `通道名` / `表名`（见上） */
  where: string;
  /** 该位置上的判据：符号名 / 常量名 / 列名（逐字，便于 grep 核对） */
  what: string;
  /** 行号（仅源码锚点给；台账/IPC 锚点为 null） */
  line: number | null;
}

/** 一条信任声明。 */
export interface TrustClaim {
  id: TrustClaimId;
  /** 声明句：≤1 句、只写已成立事实、不写倍数与「更快/更强」 */
  sentence: string;
  /** 点开「看证据」之前先看到的「证据在哪」一句（不是形容词，是位置） */
  hint: string;
  /** 证据锚点（≥1 条；本文件的三条声明各挂 2–3 条） */
  anchors: readonly TrustAnchor[];
  /** 该声明出现在哪几处（方案 §1.4 表格） */
  showAt: readonly TrustShowPoint[];
}

/** 证据锚点里的源码文件（供 rr 与 UI 共用；避免测试与实现各猜一份路径）。 */
export const SELF_EVOLVE_SOURCE = 'apps/worker-ant-desktop/src/main/core/self-evolve.ts';
export const AGENT_EXECUTOR_SOURCE = 'apps/worker-ant-desktop/src/main/core/agent-executor.ts';
/** 台账表名（`self-evolve.ts` DDL 唯一真源；此处只作锚点文本，读数据一律走 `admin:diagnostics`）。 */
export const PROPOSAL_LEDGER_TABLE = 'wa_self_evolve_proposals';

/**
 * 三条声明（顺序固定：本机跑完 → 可回滚 → 不改源码）。
 * 文案改动只有一个入口就是这里；两个页面都只经 `claimsAt()` 取。
 */
export const TRUST_CLAIMS: readonly TrustClaim[] = [
  {
    id: 'local-run',
    sentence: '任务在你自己的机器上跑完。',
    hint: '执行器在本机进程内运行；项目数据也放在本机目录，点开即可看到真实路径。',
    anchors: [
      { where: AGENT_EXECUTOR_SOURCE, what: 'executeTask（任务执行入口，跑在本机主进程内）', line: 1228 },
      { where: 'project:projectsDir', what: '本机项目根目录（真实路径由 main 给出，渲染层不手拼）', line: null },
    ],
    showAt: ['setup-project', 'settings-trust'],
  },
  {
    id: 'rollbackable',
    sentence: '改动可回滚。',
    hint: '每次生效都先存回滚点，回滚按它恢复原值；台账是 wa_self_evolve_proposals。',
    anchors: [
      { where: SELF_EVOLVE_SOURCE, what: 'rollback_point TEXT', line: 80 },
      { where: SELF_EVOLVE_SOURCE, what: 'quarantine_point TEXT', line: 83 },
      { where: PROPOSAL_LEDGER_TABLE, what: 'rollback_point / quarantine_point / quarantine_at / quarantine_reason', line: null },
    ],
    showAt: ['settings-trust'],
  },
  {
    id: 'no-auto-source',
    sentence: '工蚁不自动改源码。',
    hint: '目标落在源码树（apps/ packages/ scripts/ .github/）的提案，落库前就被红线守卫拒掉；应用只有人工闸一条路。',
    anchors: [
      // zx_20261204_8 S9「统一回归」：S8 在 DDL 尾部与 ensure 里插了反例三列，红线守卫与 applyProposal
      //   **整体下移**（函数本身没动、判据没放宽）；行号按真源重钉到当前位置。
      // zx_20261208_4 S4：自进化退役终态再次在 DDL/守卫附近插入 `retired` 传播，符号整体下移；
      //   行号按真源重钉（断言改为符号全文判定，见 `rr_zx_20261204_8_s4` T2-4）。
      { where: SELF_EVOLVE_SOURCE, what: 'SOURCE_TREE_PREFIXES', line: 128 },
      { where: SELF_EVOLVE_SOURCE, what: 'assertProposalTargetAllowed（红线守卫）', line: 138 },
      { where: SELF_EVOLVE_SOURCE, what: 'applyProposal（唯一 apply 实现，只由 decideProposal{approve} 调用）', line: 601 },
    ],
    showAt: ['setup-ans', 'settings-trust'],
  },
];

/** 按 id 取一条声明（取不到就抛——写错 id 属代码缺陷，不静默降级）。 */
export function trustClaim(id: TrustClaimId): TrustClaim {
  const hit = TRUST_CLAIMS.find((c) => c.id === id);
  if (!hit) throw new Error(`unknown trust claim: ${id}`);
  return hit;
}

/** 某处展示点要显示哪几条声明（顺序与 `TRUST_CLAIMS` 一致）。 */
export function claimsAt(point: TrustShowPoint): TrustClaim[] {
  return TRUST_CLAIMS.filter((c) => c.showAt.includes(point));
}

// ─────────────────────────── 证据解析（全部走既有通道，不新增 IPC） ───────────────────────────

/** 证据面板里的一行：`label` 是口径，`value` 是真值（不含形容词）。 */
export interface TrustEvidenceRow {
  label: string;
  value: string;
}

/** 「看证据」所得。`folderPath` 非空时可以调 `showItemInFolder` 定位到真实目录。 */
export interface TrustEvidence {
  rows: TrustEvidenceRow[];
  /** 可在系统文件管理器中定位的本地绝对目录（只有 `local-run` 有；其它为空串） */
  folderPath: string;
  /** 如实说明（取不到 / 降级时给一句人话），正常为空串 */
  note: string;
}

const EMPTY_EVIDENCE: TrustEvidence = { rows: [], folderPath: '', note: '' };

function errText(e: unknown): string {
  const m = (e as Error)?.message;
  return m && m.trim() ? m : '未知原因';
}

/**
 * 证据 1「本机跑完」：取**真实**项目根目录（dev 是仓库根 `data/projects`、生产是 `userData/projects`，
 * 渲染层拼不出两种根 ⇒ 一律问 main）。取不到就如实说取不到，**不编一个假路径**。
 */
export async function resolveLocalRunEvidence(): Promise<TrustEvidence> {
  try {
    const r = await projects.projectsDir();
    const dir = String(r?.projectsDir ?? '');
    if (!dir) return { ...EMPTY_EVIDENCE, note: 'main 未返回项目根目录路径' };
    return {
      rows: [
        { label: '本机项目根目录', value: dir },
        { label: '执行器', value: '本机进程内（Electron 主进程）' },
      ],
      folderPath: dir,
      note: '',
    };
  } catch (e) {
    return { ...EMPTY_EVIDENCE, note: `取不到本机路径：${errText(e)}` };
  }
}

/** 提案台账按「最近一次决策时间」倒序取第一条（时间缺失时回落 created_at；仍缺则保序）。 */
function latestByDecision(rows: SelfEvolveProposal[]): SelfEvolveProposal | null {
  if (rows.length === 0) return null;
  const key = (p: SelfEvolveProposal): string => String(p.decided_at || p.created_at || '');
  return [...rows].sort((a, b) => key(b).localeCompare(key(a)))[0] ?? null;
}

/**
 * 证据 2「改动可回滚」：读**既有唯一诊断出口** `admin:diagnostics` 的 `proposals`（与 Dashboard 提案表同源），
 * 印出台账里真实存在的回滚点——不是「我们承诺可回滚」，而是「账上此刻存着哪几个回滚点」。
 */
export async function resolveRollbackEvidence(): Promise<TrustEvidence> {
  try {
    const diag = await admin.diagnostics();
    const rows: SelfEvolveProposal[] = Array.isArray(diag?.proposals) ? diag.proposals : [];
    const applied = rows.filter((p) => p.status === 'applied').length;
    const rolledBack = rows.filter((p) => p.status === 'rolled_back').length;
    const quarantined = rows.filter((p) => p.status === 'quarantined').length;
    // zx_20261208_1 S4：未验证（生效但未绑校验命令）**单列**——不让它混进「已生效」充当绿章。
    const unverified = rows.filter((p) => p.status === 'unverified').length;
    const withPoint = rows.filter((p) => !!p.rollback_point).length;
    const latest = latestByDecision(rows.filter((p) => !!p.rollback_point));
    const out: TrustEvidenceRow[] = [
      { label: '台账', value: `${PROPOSAL_LEDGER_TABLE} · 共 ${rows.length} 条` },
      { label: '存了回滚点的', value: `${withPoint} 条` },
      { label: '已生效 / 已回滚 / 已隔离 / 未验证', value: `${applied} / ${rolledBack} / ${quarantined} / ${unverified}` },
    ];
    if (latest) {
      out.push({ label: '最近一条回滚点原文', value: `${latest.rollback_point}` });
      out.push({ label: '该回滚点所属提案', value: `${latest.id}（${latest.kind} · ${latest.status}）` });
    }
    return {
      rows: out,
      folderPath: '',
      note: rows.length === 0
        ? '台账此刻为空：还没有效过的改动，也就没有需要回滚的东西（空账不是「可回滚」的证据，只说明尚未发生过）。'
        : '',
    };
  } catch (e) {
    return { ...EMPTY_EVIDENCE, note: `读台账失败：${errText(e)}` };
  }
}

/**
 * 红线守卫对某个目标的判定（**实跑引擎同一个函数**，不另写一份判据）。
 * 导出供 rr 断言：界面上显示的结论必须与引擎结论逐字同源。
 */
export function guardVerdict(target: string): string {
  const r = assertProposalTargetAllowed(target);
  return r.ok ? '放行' : `被拒（${r.reason}）`;
}

/** 实跑守卫用的样本：四个源码树前缀各一 + 一个本闸**允许**的非路径目标（反证：不是一律拒）。 */
export const GUARD_PROBES: readonly string[] = [
  `${AGENT_EXECUTOR_SOURCE}`,
  'packages/shared-types/src/index.ts',
  'scripts/rr_zx_20261204_8_s4.ts',
  '.github/workflows/ci.yml',
  'policy.cascade_fail_threshold',
];

/**
 * 证据 3「不自动改源码」：两层证据——
 *   ① **当场实跑**红线守卫（源码树目标必须被拒；非路径目标放行，证明不是「一律拒」的假闸）；
 *   ② 台账真值：此刻账上落在源码树的目标条数（应为 0——落库前就拒，连 `pending` 都进不来）。
 */
export async function resolveNoAutoSourceEvidence(): Promise<TrustEvidence> {
  const rows: TrustEvidenceRow[] = GUARD_PROBES.map((t) => ({ label: `${t}`, value: guardVerdict(t) }));
  rows.push({ label: '源码树前缀（守卫唯一真源）', value: SOURCE_TREE_PREFIXES.join(' ') });
  let note = '';
  try {
    const diag = await admin.diagnostics();
    const proposals: SelfEvolveProposal[] = Array.isArray(diag?.proposals) ? diag.proposals : [];
    const inSourceTree = proposals.filter((p) => !assertProposalTargetAllowed(p.target).ok).length;
    rows.push({ label: '台账里落在源码树的提案', value: `${inSourceTree} 条（共 ${proposals.length} 条）` });
  } catch (e) {
    // 台账读不到就**只报守卫实跑结果**，并如实说明缺一半证据。
    note = `台账读数未取到（${errText(e)}）：上面只是守卫实跑，不含台账交叉核对。`;
  }
  return { rows, folderPath: '', note };
}

/** 按 id 取证据（组件与 rr 共用同一入口，避免 UI 自己拼一套）。 */
export async function resolveTrustEvidence(id: TrustClaimId): Promise<TrustEvidence> {
  switch (id) {
    case 'local-run': return resolveLocalRunEvidence();
    case 'rollbackable': return resolveRollbackEvidence();
    case 'no-auto-source': return resolveNoAutoSourceEvidence();
    default: return EMPTY_EVIDENCE;
  }
}
