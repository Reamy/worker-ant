/**
 * zx_20261208_4 S2 受控回归 —— 导航徽标「可计数即计数，不造数」。
 *
 * 钉住的是**判据**，不是文案：
 *   A. 计数真源唯一：`refreshNavBadges` 在 `src/main` 下**只出现 1 处**（就是它的定义）；
 *   B. renderer 只消费：`AppLayout.tsx` 含 `nav.badges`，且**不再**自己开一条计数路（`useLiveQuery(approvalApi.inbox)` 已删）；
 *   C. 四处徽标且与 main 键一一对应：`navConfig.ts` 的 `badge:` 恰 4 行，`key` 集合 === `NAV_BADGE_KEYS`（双向一致）；
 *   D. 徽标带真值文案：`${n} ${label}` 这句 `truth` 同时喂给 `title` 与 `aria-label`（收起态也不丢）；
 *   E. 入口总数不减少：`NAV_GROUPS` 仍是 24 项（`{ to: '` 计数）；
 *   F. 单源纪律：`nav-badges.ts` 不写 inbound 计数 SQL（承 `rr_zx_20260914_2` 的结构钉）、不新开定时器（无 `setInterval`），
 *      待办/提案/未读三路**全部转调既有真源**；
 *   G. 运行时：真实现 + 假库跑 `computeNavBadges`（四键齐全、逐键可辨）与「跃迁才说」（值不变不重推）。
 *
 * 零 electron、零网络、零 native 依赖（假库只回形状，不需要 better-sqlite3）。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  NAV_BADGE_KEYS,
  computeNavBadges,
  refreshNavBadges,
  scheduleNavBadgesRefresh,
  setNavBadgesSink,
  type NavBadges,
} from '../apps/worker-ant-desktop/src/main/core/nav-badges.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const APP = 'apps/worker-ant-desktop';

let pass = 0;
let fail = 0;
const ok = (cond: boolean, msg: string, extra = ''): void => {
  if (cond) { pass++; console.log(`  PASS ${msg}`); }
  else { fail++; console.log(`  FAIL ${msg}${extra ? ` — ${extra}` : ''}`); }
};
const eq = (a: unknown, b: unknown, msg: string): void => ok(JSON.stringify(a) === JSON.stringify(b), msg, `实际=${JSON.stringify(a)} 期望=${JSON.stringify(b)}`);
const RD = (rel: string): string => fs.readFileSync(path.join(ROOT, rel), 'utf-8');

/** 递归列出 dir 下所有 .ts/.tsx（跳过 node_modules/dist）。 */
function walk(dir: string, out: string[] = []): string[] {
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    if (ent.name === 'node_modules' || ent.name === 'dist') continue;
    const p = path.join(dir, ent.name);
    if (ent.isDirectory()) walk(p, out);
    else if (/\.(ts|tsx)$/.test(ent.name)) out.push(p);
  }
  return out;
}

/**
 * 假库：只回形状（`get` 给 {n,c,ok,value}，`all` 给空，`run` 给 0 变更）。
 * 目的不是验 SQL 语义（那要真表），而是验**四路都能被算到、且各自取自己的那一格**。
 */
function stubDb(): never {
  return {
    prepare: () => ({
      get: () => ({ n: 3, c: 2, ok: 1, value: '' }),
      all: () => [],
      run: () => ({ changes: 0 }),
    }),
  } as never;
}

async function main(): Promise<void> {
  console.log('\n[S2-A 计数真源唯一（`src/main` 下该标识只出现 1 次，且是定义）]');
  {
    const files = walk(path.join(ROOT, APP, 'src', 'main'));
    const hits: Array<{ file: string; line: number; text: string }> = [];
    for (const f of files) {
      const lines = fs.readFileSync(f, 'utf-8').split('\n');
      lines.forEach((text, i) => { if (text.includes('refreshNavBadges')) hits.push({ file: path.relative(ROOT, f), line: i + 1, text: text.trim() }); });
    }
    eq(hits.length, 1, `全 src/main 内该标识恰 1 处（实际 ${hits.length}）`);
    eq(hits[0]?.file, `${APP}/src/main/core/nav-badges.ts`, '唯一那处在 core/nav-badges.ts');
    ok(/export function refreshNavBadges\(/.test(hits[0]?.text ?? ''), '唯一那处正是 `export function refreshNavBadges(`（定义，不是调用）');
    ok(NAV_BADGE_KEYS.length === 4, 'NAV_BADGE_KEYS 恰 4 个键');
  }

  console.log('\n[S2-B renderer 只消费（AppLayout 含 nav.badges，且不再自开计数路）]');
  {
    const al = RD(`${APP}/renderer/src/components/AppLayout.tsx`);
    ok((al.match(/nav\.badges/g) ?? []).length >= 1, 'AppLayout 出现 `nav.badges` ≥1 次');
    ok(!/approvalApi\.inbox\(\)/.test(al), 'AppLayout **不再**自己拉 `approval:inbox` 当角标（旧路已删）');
    ok(!/setImUnread\(/.test(al), 'AppLayout **不再**自己存 IM 未读数（改由 nav.badges 一并带来）');
    ok(/setNavBadges\(/.test(al), 'AppLayout 只 `setNavBadges(...)`（setState 消费）');
  }

  console.log('\n[S2-C 四处徽标 · 与 main 侧键一一对应]');
  {
    const nav = RD(`${APP}/renderer/src/lib/navConfig.ts`);
    const badgeLines = nav.split('\n').filter((l) => l.includes('badge:'));
    eq(badgeLines.length, 4, '`navConfig.ts` 中 `badge:` 恰 4 行');
    const keys = badgeLines.map((l) => /badge:\s*\{\s*key:\s*'([A-Za-z]+)'/.exec(l)?.[1] ?? '').sort();
    eq(keys, [...NAV_BADGE_KEYS].sort(), '四处 key 的集合 === main `NAV_BADGE_KEYS`（双向一一对应，无多无少）');
    ok(badgeLines.every((l) => /label:\s*'[^']+'/.test(l)), '四处都带非空 `label`（真值文案的量词/落点）');
  }

  console.log('\n[S2-D 徽标带真值文案（title / aria-label 同一句话）]');
  {
    const al = RD(`${APP}/renderer/src/components/AppLayout.tsx`);
    ok(/const truth = `\$\{n\} \$\{badge\.label\}`/.test(al), '文案由 `${n} ${badge.label}` 拼成（不是只有圆点）');
    // zx_20261209_1 S2 组级折叠：组头**收起时也要露出聚合徽标** ⇒ 多出第三处（组头聚合 + 条目展开 + 条目收起）。
    //   三处都钉：少一处（徽标事实丢失）或多出无来源的第四处都会红。
    eq((al.match(/title=\{truth\}/g) ?? []).length, 3, '`title={truth}` 出现 3 次（组头聚合 + 条目展开/收起各一）');
    eq((al.match(/aria-label=\{truth\}/g) ?? []).length, 3, '`aria-label={truth}` 出现 3 次（读屏同样拿到真值）');
    ok(/group\.items\.map\(\(\{ badge \}\) => badge &&/.test(al), '组头聚合徽标确有真源（group.items 的 badge 汇总）');
    ok(/n > 99 \? '99\+' : n/.test(al), '99+ 只是显示收敛，不改真值');
  }

  console.log('\n[S2-E 导航入口总数不减少（两态入口数恒等 = 24）]');
  {
    const nav = RD(`${APP}/renderer/src/lib/navConfig.ts`);
    const entries = (nav.match(/\{ to: '/g) ?? []).length;
    eq(entries, 24, '`NAV_GROUPS` 仍是 24 个入口（只加徽标声明，不加/不删/不重排入口）');
  }

  console.log('\n[S2-F 单源纪律（不写 inbound SQL / 不新开定时器 / 只转调既有真源）]');
  {
    const nb = RD(`${APP}/src/main/core/nav-badges.ts`);
    // 只看**代码行**（注释里写「不写 inbound SQL」「不起 setInterval」是解释，不是违规）。
    const nbCode = nb.split('\n').filter((l) => !/^\s*(\*|\/\*|\/\/)/.test(l)).join('\n');
    ok(!/inbound/i.test(nbCode), '`nav-badges.ts` 代码行不含 inbound（未读仍只由 `im-unread.ts` 算，结构钉照旧）');
    ok(!/setInterval/.test(nbCode), '`nav-badges.ts` 代码行不含 `setInterval`（不新增轮询定时器）');
    ok(/from '\.\/im\/im-unread\.js'/.test(nb) && /from '\.\/im\/approval-inbox\.js'/.test(nb), '未读/待办两路转调既有真源（computeImUnread / buildApprovalInbox）');
    ok(/pendingProposalCount/.test(nb), '待批提案转调 `knowledge-inbox` 的同一条判据（不另开第二套口径）');

    const ch = RD(`${APP}/src/main/core/app-event-channel.ts`);
    ok(/'nav\.badges': 'approval\.needed'/.test(ch), '`nav.badges` 已登记进事件白名单归类（归「要你管」approval.needed）');

    const idx = RD(`${APP}/src/main/index.ts`);
    ok(/forward\('nav\.badges'/.test(idx), 'main 侧经统一转发器推 `nav.badges`（不另开出口）');
    ok((idx.match(/scheduleNavBadgesRefresh\(/g) ?? []).length >= 3, '既有三处驱动：IM 未读 sink / 事件转发 / 既有 20s 扫描（都复用既有节拍）');
  }

  console.log('\n[S2-G 运行时（真实现 + 假库：四键齐全 · 各取各格 · 跃迁才说）]');
  {
    const db = stubDb();
    const b = computeNavBadges(db);
    eq(Object.keys(b).sort(), [...NAV_BADGE_KEYS].sort(), '返回值四键齐全（无 undefined、无多余键）');
    eq(b.tasks, 3, '`tasks` 取到暂停账那一格（n=3）');
    eq(b.selfEvolve, 2, '`selfEvolve` 取到待批提案那一格（c=2）');
    ok(typeof b.im === 'number' && Number.isFinite(b.im), '`im` 是有限数（转调 computeImUnread）');
    ok(typeof b.inbox === 'number' && Number.isFinite(b.inbox), '`inbox` 是有限数（转调 buildApprovalInbox）');

    // 跃迁才说：值没变 ⇒ 不再推；换 sink（新窗口）⇒ 必须重推一次。
    let calls: NavBadges[] = [];
    setNavBadgesSink((x) => { calls.push(x); });
    refreshNavBadges(db);
    eq(calls.length, 1, '首次刷新推 1 次');
    refreshNavBadges(db);
    eq(calls.length, 1, '值未变 ⇒ 第二次数相同，不再推（不造噪声）');
    setNavBadgesSink((x) => { calls.push(x); });
    refreshNavBadges(db);
    eq(calls.length, 2, '换 sink（新窗口）⇒ 重推一次（新进程还没这份数）');

    // 合并窗口：同一批多次 schedule 只算一次（不是轮询，是合并）。
    setNavBadgesSink((x) => { calls.push(x); });
    const before = calls.length;
    scheduleNavBadgesRefresh(db, 5);
    scheduleNavBadgesRefresh(db, 5);
    scheduleNavBadgesRefresh(db, 5);
    await new Promise((r) => setTimeout(r, 60));
    eq(calls.length - before, 1, '同批 3 次 schedule 只落 1 次计算/推送（合并窗口生效）');
    setNavBadgesSink(null);
  }

  console.log(`\n结果：PASS ${pass} · FAIL ${fail}`);
  if (fail > 0) process.exitCode = 1;
}

void main();
