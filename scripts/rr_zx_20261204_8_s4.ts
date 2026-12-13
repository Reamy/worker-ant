/**
 * rr_zx_20261204_8_s4 —— 里程碑 S4「信任声明三处 + 『看证据』」的受控回归。
 *
 * 触发来源：`plans/improve/zx_20261204_8.md` §1.4（信任声明三处显式化：声明 / 证据真源 / 展示位置 /
 *   写法约束）、A8（落点：`SetupPage.tsx` L294 / L356 + `SettingsPage.tsx` 新增 `cardCls('trust')`）、
 *   A9（「看证据」复用 `showItemInFolder`，**不新增 IPC**）、§1.6 判据与反例、§三 S4 行
 *   （完成判据「三条声明各挂路径；无不可核表述」）。实施台账：`plans/improve/zx_20261204_8/S4_回填.md`。
 *
 * 纪律（承 rr_zx_20261204_8_s1/s2/s3）：
 *   · **能 import 真值就不猜文本**：声明文案、`showAt` 映射、守卫实跑结论全部 import 生产模块；
 *   · 证据锚点逐条核到**真实源码**（文件存在 + 行号在范围内 + 该行含锚点符号）——这是「各挂路径」的机检口径，
 *     不是断言「文案里写了个路径」；
 *   · 只有「接线不能被悄悄拆掉」这类跨文件事实才读源码文本（两页是否只经 TrustClaimList 渲染、
 *     是否零新增 IPC、是否没有第二份声明文案）；
 *   · 断言文案不含失败字形（`pnpm rr:all` 汇总器按字形计数）。
 *
 * 本套件守 8 件事：
 *   T1 三条声明契约：恰好三条、顺序固定、每条 ≤1 句、零不可核表述
 *   T2 每条声明各挂路径：≥1 条源码锚点（文件 exists + 行号在范围内 + 该行含锚点符号）
 *   T3 台账/IPC 锚点可核：表名与列名在 `self-evolve.ts` 真出现；`project:projectsDir` 在 main 真注册
 *   T4 三处落点：setup-ans / setup-project / settings-trust 各得其所，每条声明都出现在设置页
 *   T5 页面接线：两页只经 TrustClaimList 渲染、零抄写声明文案、搜索索引由真源派生
 *   T6 「看证据」复用既有机制：零新增 IPC、`showItemInFolder` 原样调用且看 error 信封
 *   T7 红线守卫当场实跑：源码树四个前缀全被拒、非路径目标放行、大小写折叠、空目标被拒
 *   T8 边界：main 侧 `.ts` 零改动（DDL 列与守卫仍在原位）、未新增第二份前缀表
 */
import fs from 'node:fs';
import path from 'node:path';
import {
  assertProposalTargetAllowed,
  SOURCE_TREE_PREFIXES,
} from '../apps/worker-ant-desktop/src/main/core/self-evolve.js';
import {
  AGENT_EXECUTOR_SOURCE,
  GUARD_PROBES,
  PROPOSAL_LEDGER_TABLE,
  SELF_EVOLVE_SOURCE,
  TRUST_CLAIMS,
  claimsAt,
  guardVerdict,
  trustClaim,
} from '../apps/worker-ant-desktop/renderer/src/lib/trust-claims.js';

let pass = 0;
let fail = 0;
function ok(cond: boolean, label: string, detail?: string): void {
  if (cond) { pass++; console.log(`  ok ${label}${detail ? ` — ${detail}` : ''}`); }
  else { fail++; console.error(`  FAIL ${label}${detail ? ` — ${detail}` : ''}`); }
}
function eq(actual: unknown, expect: unknown, label: string): void {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expect);
  ok(a === e, label, `${a} vs ${e}`);
}

const root = path.join(__dirname, '..');
const R = 'apps/worker-ant-desktop/renderer/src';
const read = (rel: string): string => fs.readFileSync(path.join(root, rel), 'utf-8');
/** 去掉注释后只看代码（防注释里写着「不自动改源码」被当成真的声明/真的拦了）。 */
const strip = (src: string): string =>
  src.replace(/\/\*[\s\S]*?\*\//g, '').split('\n').filter((l) => !l.trim().startsWith('//')).join('\n');
const lines = (rel: string): string[] => read(rel).split('\n');
const countOf = (hay: string, needle: string): number => hay.split(needle).length - 1;

/** 方案 §1.4 写法约束的**反例词表**：出现即不通过（不可核表述）。 */
const UNVERIFIABLE = ['更快', '更省', '最强', '行业第一', '零风险', '100% 安全', '遥遥领先'];

/** 锚点 `what` 里第一个可 grep 的符号名（`rollback_point TEXT` → `rollback_point`）。 */
function tokenOf(what: string): string {
  return what.match(/[A-Za-z_][A-Za-z0-9_]{2,}/)?.[0] ?? what;
}

// ── T1 三条声明契约 ────────────────────────────────────────────────────
function groupT1(): void {
  console.log('\n=== T1 三条声明契约：恰好三条 / 顺序固定 / ≤1 句 / 零不可核表述 ===');
  eq(TRUST_CLAIMS.length, 3, 'T1-1 恰好三条声明（方案 §三 S4「信任声明三处」）');
  eq(TRUST_CLAIMS.map((c) => c.id), ['local-run', 'rollbackable', 'no-auto-source'], 'T1-2 顺序固定：本机跑完 → 可回滚 → 不改源码');

  for (const c of TRUST_CLAIMS) {
    const sentences = (c.sentence.match(/。/g) ?? []).length;
    ok(sentences === 1 && c.sentence.endsWith('。'), `T1-3 声明句 ≤1 句（${c.id}）`, c.sentence);
    ok(c.sentence.length <= 20, `T1-4 声明句足够短（${c.id} ≤20 字）`, `${c.sentence.length} 字`);
    const bad = UNVERIFIABLE.filter((w) => c.sentence.includes(w) || c.hint.includes(w));
    eq(bad, [], `T1-5 声明与提示零不可核表述（${c.id}：更快/更省/最强/行业第一/零风险…）`);
    ok(c.hint.trim().length > 0, `T1-6 每条都给了「证据在哪」一句（${c.id}）`);
    ok(c.anchors.length >= 1, `T1-7 每条声明至少一条证据锚点（${c.id}）`, `${c.anchors.length} 条`);
  }

  // 反例：任一页自行写死一句声明 ⇒ 迟早各说各话。
  const libSrc = read(`${R}/lib/trust-claims.ts`);
  for (const c of TRUST_CLAIMS) {
    eq(countOf(libSrc, c.sentence), 1, `T1-8 声明句在真源里只出现一次（${c.id}）`);
  }
  ok(trustClaim('no-auto-source').sentence === '工蚁不自动改源码。', 'T1-9 第三条逐字（「不自动改源码」必须能指到红线守卫，见 T3/T7）');
}

// ── T2 每条声明各挂路径（锚点核到真实源码） ──────────────────────────
function groupT2(): void {
  console.log('\n=== T2 每条声明各挂路径：文件存在 / 行号在范围内 / 该行含锚点符号 ===');
  for (const c of TRUST_CLAIMS) {
    const sourceAnchors = c.anchors.filter((a) => /^(apps|packages|scripts)\//.test(a.where));
    ok(sourceAnchors.length >= 1, `T2-0 每条声明各挂至少一条**源码文件**锚点（${c.id}）`, sourceAnchors.map((a) => a.where).join(', '));
    for (const a of sourceAnchors) {
      const abs = path.join(root, a.where);
      ok(fs.existsSync(abs), `T2-1 锚点文件真实存在（${c.id}）`, a.where);
      if (a.line == null) { ok(a.what.trim().length > 0, `T2-2 无行号锚点仍带判据（${c.id}）`, a.what); continue; }
      const all = lines(a.where);
      ok(a.line >= 1 && a.line <= all.length, `T2-3 行号在文件范围内（${c.id} ${a.where}:${a.line}）`, `共 ${all.length} 行`);
      const tok = tokenOf(a.what);
      // 按符号全文判定（不钉行号±1）：锚点语义是「这条声明凭哪个符号成立」，不是「凭第几行」。
      //   zx_20261208_4 S4（自进化退役）在 DDL/守卫附近插了 `retired` 等改动 ⇒ 行号整体下移，
      //   旧的「行号±1 必须含符号」一漂就假红。改钉「符号仍在源文件里」（与 T8-1/T8-2 同一口径）。
      //   用户可见的 `a.line` 仍逐条重钉到真实行（见 `lib/trust-claims.ts`），但**判据不依赖它**。
      ok(strip(read(a.where)).includes(tok), `T2-4 锚点符号在源文件里真实存在（${c.id} → ${tok}）`, `${a.where}:${a.line}`);
    }
  }
  // 三处声明各是不同的「事」，不能三条都指同一个符号（否则等于只挂了一条证据）。
  const symbols = TRUST_CLAIMS.map((c) => c.anchors.map((a) => tokenOf(a.what)).join('|'));
  eq(new Set(symbols).size, 3, 'T2-5 三条声明的证据符号互不重复（不是同一句证据挂三次）');
}

// ── T3 台账 / IPC 锚点可核 ────────────────────────────────────────────
function groupT3(): void {
  console.log('\n=== T3 台账 / IPC 锚点可核：表名列名真出现、通道真注册 ===');
  const se = read(SELF_EVOLVE_SOURCE);
  ok(se.includes(PROPOSAL_LEDGER_TABLE), 'T3-1 台账表名取自真源（`self-evolve.ts` DDL 内出现）', PROPOSAL_LEDGER_TABLE);
  const rollbackClaim = trustClaim('rollbackable');
  eq(rollbackClaim.anchors.map((a) => a.where), [SELF_EVOLVE_SOURCE, SELF_EVOLVE_SOURCE, PROPOSAL_LEDGER_TABLE], 'T3-2 可回滚声明的锚点 = DDL 两列 + 台账表（不写空话）');
  const ledgerAnchor = rollbackClaim.anchors.find((a) => a.where === PROPOSAL_LEDGER_TABLE)!;
  for (const col of ['rollback_point', 'quarantine_point', 'quarantine_at', 'quarantine_reason']) {
    ok(ledgerAnchor.what.includes(col) && se.includes(col), `T3-3 台账字段在真源里存在（${col}）`);
  }
  // 唯一 apply 实现只由 decideProposal{approve} 调用（方案 §1.4「无自动路径」这句的代码依据）。
  const applyCallSites = strip(se).split('\n').filter((l) => l.includes('applyProposal(')).length;
  ok(applyCallSites <= 2, 'T3-4 `applyProposal(` 调用点 ≤2（定义 + decideProposal 内唯一一处调用）', `${applyCallSites} 处`);

  // local-run 的 IPC 锚点：通道在 main 真注册、renderer 有封装、preload 有 showItemInFolder。
  const projectIpc = read('apps/worker-ant-desktop/src/main/ipc/project.ipc.ts');
  ok(projectIpc.includes("ipcMain.handle('project:projectsDir'"), 'T3-5 `project:projectsDir` 在 main 真注册（复用既有通道）');
  const rendIpc = read(`${R}/lib/ipc.ts`);
  ok(rendIpc.includes("projectsDir: () => ipcCall<{ projectsDir: string }>('project:projectsDir')"), 'T3-6 renderer 侧封装既有（`projects.projectsDir()`）');
  const preload = read('apps/worker-ant-desktop/src/preload/index.ts');
  ok(preload.includes("ipcRenderer.invoke('shell:showItemInFolder', filePath)"), 'T3-7 preload 已暴露 `showItemInFolder`（A9：不新增 IPC）');
}

// ── T4 三处落点 ───────────────────────────────────────────────────────
function groupT4(): void {
  console.log('\n=== T4 三处落点：setup-ans / setup-project / settings-trust ===');
  eq(claimsAt('setup-ans').map((c) => c.id), ['no-auto-source'], 'T4-1 首启第①屏（ANS）挂「不自动改源码」');
  eq(claimsAt('setup-project').map((c) => c.id), ['local-run'], 'T4-2 首启第②屏（选项目）挂「任务在本机跑完」');
  eq(claimsAt('settings-trust').map((c) => c.id), ['local-run', 'rollbackable', 'no-auto-source'], 'T4-3 设置页信任卡三条齐（三条声明各挂一处）');
  for (const c of TRUST_CLAIMS) {
    ok(c.showAt.includes('settings-trust'), `T4-4 每条声明都出现在设置页信任卡（${c.id}）`, c.showAt.join(','));
    ok(c.showAt.length >= 1, `T4-5 每条声明至少一处落点（${c.id}）`);
  }
  // 「三处」= 三个**展示位置**（2 处首启 + 1 处设置）；声明×位置的组合是 5 条（local-run 2 + 可回滚 1 + 不改源码 2）。
  const mounts = TRUST_CLAIMS.reduce((n, c) => n + c.showAt.length, 0);
  eq(mounts, 5, 'T4-6 声明×落点组合 = 5（local-run×2 + 可回滚×1 + 不改源码×2）');
  eq(new Set(TRUST_CLAIMS.flatMap((c) => c.showAt)).size, 3, 'T4-7 落点枚举恰好三处（setup-ans / setup-project / settings-trust）');
}

// ── T5 页面接线（源码文本，去注释后） ─────────────────────────────────
function groupT5(): void {
  console.log('\n=== T5 页面接线：只经 TrustClaimList / 零抄写声明文案 / 索引由真源派生 ===');
  const setupRaw = read(`${R}/pages/SetupPage.tsx`);
  const setup = strip(setupRaw);
  const settingsRaw = read(`${R}/pages/SettingsPage.tsx`);
  const settings = strip(settingsRaw);

  ok(setup.includes("import TrustClaimList from '../components/TrustClaimList'"), 'T5-1 SetupPage 从共用组件引入（未把三条声明塞进 419 行的向导）');
  eq(countOf(setup, '<TrustClaimList at="'), 2, 'T5-2 SetupPage 恰两处挂载（ANS 屏 + 选项目屏）');
  ok(setup.includes('at="setup-ans"'), 'T5-3 首启第①屏挂 setup-ans');
  ok(setup.includes('at="setup-project"'), 'T5-4 首启第②屏挂 setup-project');

  // 挂载点必须在对应步骤的 JSX 块内（挂错屏 = 声明出现在无关上下文）。
  const iAns = setup.indexOf('at="setup-ans"');
  const iPick = setup.indexOf('at="setup-project"');
  const iStep0 = setup.indexOf('{step === 0 &&');
  const iStep1 = setup.indexOf('{step === 1 &&');
  ok(iStep0 >= 0 && iAns > iStep0 && iAns < iStep1, 'T5-5 setup-ans 挂在 step 0（ANS 网关）块内');
  ok(iStep1 >= 0 && iPick > iStep1, 'T5-6 setup-project 挂在 step 1（选项目）块内');

  // zx_20261208_1 S1「一屏一事」：信任卡从 SettingsPage 搬进 components/settings/InterfaceSection.tsx，
  //   搜索词搬进 lib/settingsNav.ts。断言按真源重钉——「恰一处渲染 / 只经组件 / 索引非第二真源」三点不变。
  const iface = strip(read(`${R}/components/settings/InterfaceSection.tsx`));
  const nav = strip(read(`${R}/lib/settingsNav.ts`));
  ok(iface.includes("import TrustClaimList from '../TrustClaimList'"), 'T5-7 信任卡所在分区从共用组件引入');
  eq(countOf(iface, "id={blockAnchor('trust')}"), 1, "T5-8 设置面信任卡恰一张（blockAnchor('trust')）");
  eq(countOf(iface, '<TrustClaimList at="settings-trust"'), 1, 'T5-9 信任卡恰一处渲染三条声明');
  const trustKw = /trust:\s*\{[^}]*keywords:\s*'([^']*)'/.exec(nav)?.[1] ?? '';
  ok(['信任', '回滚', '源码'].every((w) => trustKw.includes(w)), 'T5-10 分区搜索关键词覆盖「信任/回滚/源码」（不手抄声明句）', trustKw);
  ok(nav.includes('trust:') && /SECTIONS/.test(nav), 'T5-11 分区搜索索引含 trust（搜「信任/回滚/源码」能搜到卡）');

  // 反例：各落点不得自带任何一句声明文案（否则等于第二真源）。
  for (const c of TRUST_CLAIMS) {
    eq(countOf(setup, c.sentence), 0, `T5-12 反证：SetupPage 未抄声明句（${c.id}）`);
    eq(countOf(settings, c.sentence), 0, `T5-13 反证：SettingsPage 未抄声明句（${c.id}）`);
    eq(countOf(iface, c.sentence), 0, `T5-13b 反证：InterfaceSection 未抄声明句（${c.id}）`);
    eq(countOf(nav, c.sentence), 0, `T5-13c 反证：settingsNav 未抄声明句（${c.id}）`);
  }
  const comp = strip(read(`${R}/components/TrustClaimList.tsx`));
  for (const c of TRUST_CLAIMS) {
    eq(countOf(comp, c.sentence), 0, `T5-14 反证：组件内也没有写死声明句（${c.id}）`);
  }
  ok(comp.includes('claimsAt(at)'), 'T5-15 组件按展示点取声明（单一取数口）');
}

// ── T6 「看证据」复用既有机制 ─────────────────────────────────────────
function groupT6(): void {
  console.log('\n=== T6 看证据：零新增 IPC / showItemInFolder 原样调用 / 看 error 信封 ===');
  const lib = read(`${R}/lib/trust-claims.ts`);
  const libCode = strip(lib);
  ok(libCode.includes('projects.projectsDir()'), 'T6-1 本机路径走既有封装 `projects.projectsDir()`');
  ok(libCode.includes('admin.diagnostics()'), 'T6-2 台账真值走既有唯一诊断出口 `admin.diagnostics()`');
  eq(countOf(libCode, 'ipcCall('), 0, 'T6-3 反证：真源模块未自造 IPC 调用');
  eq(countOf(libCode, 'electronAPI.invoke'), 0, 'T6-4 反证：真源模块未直调 electronAPI.invoke');

  const comp = strip(read(`${R}/components/TrustClaimList.tsx`));
  eq(countOf(comp, 'showItemInFolder'), 2, 'T6-5 组件经 preload 既有 `showItemInFolder` 定位（存在性判断 + 调用各一处）');
  ok(comp.includes('r?.error'), 'T6-6 不把 resolve 当成功：读 main 的 error 信封（路径不存在时如实说）');
  ok(comp.includes('aria-expanded={open}'), 'T6-7 按钮带 aria-expanded（展开态可被读屏与测试判定）');

  // 全仓 showItemInFolder 调用点：preload 暴露之外只有既有两处 + 本步一处（A9：复用，不新增机制）。
  const users = ['components/ImMediaBubble.tsx', 'components/task/TaskInjectionBillCard.tsx', 'components/TrustClaimList.tsx']
    .map((p) => countOf(strip(read(`${R}/${p}`)), 'showItemInFolder'));
  eq(users, [2, 1, 2], 'T6-8 showItemInFolder 使用点与既有基线一致（新增的只有本步组件）');

  // main 侧未新增通道：trust-claims 用到的两个通道都已在既有代码里注册。
  ok(read('apps/worker-ant-desktop/src/main/ipc/admin.ipc.ts').includes("ipcMain.handle('admin:diagnostics'"), 'T6-9 `admin:diagnostics` 是既有通道（本步零新增）');
}

// ── T7 红线守卫当场实跑 ───────────────────────────────────────────────
function groupT7(): void {
  console.log('\n=== T7 红线守卫实跑：源码树全拒 / 非路径放行 / 大小写折叠 / 空目标被拒 ===');
  eq([...SOURCE_TREE_PREFIXES], ['apps/', 'packages/', 'scripts/', '.github/'], 'T7-1 前缀表取自引擎真源（渲染层不手抄）');
  for (const probe of GUARD_PROBES.slice(0, 4)) {
    eq(guardVerdict(probe), '被拒（source_mutation_forbidden）', `T7-2 源码树目标被拒：${probe}`);
  }
  eq(guardVerdict(GUARD_PROBES[4]!), '放行', 'T7-3 非路径目标（设置键）放行——反证不是「一律拒」的假闸');
  eq(guardVerdict('Apps/worker-ant-desktop/src/main/core/self-evolve.ts'), '被拒（source_mutation_forbidden）', 'T7-4 大小写折叠：`Apps/` 也拒（macOS 大小写不敏感卷）');
  eq(guardVerdict('   '), '被拒（empty_target）', 'T7-5 空目标被拒（不是默认放行）');
  // 与引擎同一函数（不是仿写）：直接对同一输入比一次。
  const direct = assertProposalTargetAllowed(GUARD_PROBES[0]!);
  ok(direct.ok === false && (direct as { reason?: string }).reason === 'source_mutation_forbidden', 'T7-6 guardVerdict 与引擎 `assertProposalTargetAllowed` 同源同判');
}

// ── T8 边界 ───────────────────────────────────────────────────────────
function groupT8(): void {
  console.log('\n=== T8 边界：main 侧零改动 / 不自建前缀表 / 不扩散到别处 ===');
  const seRaw = read(SELF_EVOLVE_SOURCE);
  // 按符号全文判定（不钉行号）：zx_20261208_1 S4 在 DDL/守卫附近插了 `unverified` 等改动使行号下移，
  // 但列与守卫本身**没挪**。旧断言钉死 L60/L63/L107，行号一漂就假红——改钉「符号仍在源文件里」。
  ok(seRaw.includes('rollback_point TEXT'), 'T8-1 DDL `rollback_point TEXT` 仍在（未为写文案顺手改引擎）');
  ok(seRaw.includes('quarantine_point TEXT'), 'T8-2 DDL `quarantine_point TEXT` 仍在');
  ok(seRaw.includes('export function assertProposalTargetAllowed'), 'T8-3 红线守卫仍在（本步只引用、未挪动）');

  const libCode = strip(read(`${R}/lib/trust-claims.ts`));
  eq(countOf(libCode, 'SOURCE_TREE_PREFIXES ='), 0, 'T8-4 反证：未自建第二份前缀表（一律 import 引擎真源）');
  ok(libCode.includes('assertProposalTargetAllowed'), 'T8-5 守卫判定 import 自引擎（不是仿写一份 if）');

  // 本步改动面：只有两页 + 两个新 renderer 文件（方案 §三 S4 的 revert 口径是「revert 2 文件」）。
  const comp = read(`${R}/components/TrustClaimList.tsx`);
  ok(comp.includes('export default function TrustClaimList'), 'T8-6 组件是唯一渲染口（default 导出）');
  eq(countOf(read(`${R}/pages/DashboardPage.tsx`), 'TrustClaimList'), 0, 'T8-7 未扩散：Dashboard 提案表旁（方案 §1.4 提到、§三 S4 未列入）本步不碰');

  // 文案外泄检查：不可核表述零残留（只看**代码**——注释里点名反例词是文档，不是文案）。
  for (const [label, src] of [
    ['trust-claims.ts', strip(read(`${R}/lib/trust-claims.ts`))],
    ['TrustClaimList.tsx', comp],
  ] as const) {
    const bad = UNVERIFIABLE.filter((w) => src.includes(w));
    eq(bad, [], `T8-8 ${label}（去注释后）零不可核表述`);
  }
}

function main(): void {
  console.log('\n########## zx_20261204_8 S4 · 信任声明三处 + 「看证据」 ##########');
  groupT1();
  groupT2();
  groupT3();
  groupT4();
  groupT5();
  groupT6();
  groupT7();
  groupT8();
}

main();
console.log(`\n[rr_zx_20261204_8_s4] ${pass} passed, ${fail} failed\n`);
process.exit(fail === 0 ? 0 : 1);
