/**
 * zx_20261202_8 受控复跑 —— 「包」团队包 v1：声明式资产包 · 可安装单元。
 *
 * 判据（B-1..B-10 核心 + S build 钉）：
 *   B-1 解析/校验：坏 JSON / 坏格式 / 坏格式版本 / 空组件 / 坏岗位 一律拒；
 *   B-2 版本比较：x.y.z（缺段按 0）；
 *   B-3 组装：岗位走 `buildPositionPackage`、模板读本机行、依赖默认取岗位 mcp_json 并集；
 *   B-4 安装成功：岗位/模板**从 0 变 1**、经验落 pending、登记一行；
 *   B-5 已装守卫：同 manifest_id 二次安装拒，且零写入；
 *   B-6 依赖：可读且缺 ⇒ 整包拒；不可读 ⇒ 放行 + 警告；
 *   B-7 最低应用版本：高于当前 ⇒ 拒；
 *   B-8 原子性：岗位先导入、模板导入失败 ⇒ 岗位也回滚（覆盖 `importPositionPackage` 嵌套事务）；
 *   B-9 卸载：只删登记、组件保留；
 *   B-10 通道隔离：通用 import/share 对 bundle 显式抛错，不落成果。
 *
 * 纪律：用生产函数真实现；夹具 DDL 取生产导出（`POSITIONS_DDL` / `POSITION_SKILLS_DDL`）；
 *   轮次由 `path.basename(__filename)` 派生，不写"只为下一轮"的字面量。
 */
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { checkBuildPins, stripKeepingLines } from './lib/rr-pins.js';
import { withTransaction } from '../apps/worker-ant-desktop/src/main/core/db-compat.js';
import { POSITIONS_DDL, createPosition } from '../apps/worker-ant-desktop/src/main/core/positions.js';
import { POSITION_SKILLS_DDL } from '../apps/worker-ant-desktop/src/main/core/position-skills.js';
import {
  BUNDLE_FORMAT,
  BUNDLE_FORMAT_VERSION,
  buildBundle,
  compareSemver,
  deriveBundleMcpServers,
  installBundle,
  listInstalledBundles,
  parseBundle,
  uninstallBundle,
  validateBundle,
  type BundleDb,
} from '../apps/worker-ant-desktop/src/main/core/team-bundle.js';
import {
  importItem,
  previewTeamBody,
  shareItem,
  TeamLibraryError,
} from '../apps/worker-ant-desktop/src/main/core/team-library.js';
import {
  TEAM_ITEM_KINDS,
  TEAM_ITEM_KIND_LABEL,
  TEAM_ITEM_MAX_BODY_BYTES,
  TEAM_ITEM_MAX_BODY_BYTES_BUNDLE,
  maxBodyBytesForKind,
  type TeamItem,
} from '@worker-ant/shared-types';

let pass = 0;
let fail = 0;
function ok(cond: boolean, label: string, detail?: string): void {
  if (cond) { pass++; console.log(`  ✓ ${label}${detail ? ` — ${detail}` : ''}`); }
  else { fail++; console.error(`  ✗ ${label}${detail ? ` — ${detail}` : ''}`); }
}
function eq(actual: unknown, expect: unknown, label: string): void {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expect);
  ok(a === e, label, `${a} vs ${e}`);
}

const root = path.join(__dirname, '..');
const A = 'apps/worker-ant-desktop';
const RD = (rel: string) => fs.readFileSync(path.join(root, rel), 'utf-8');
const SELF_ROUND = path.basename(__filename).replace(/^rr_/, '').replace(/\.ts$/, '');
const APP_VERSION = '0.10.2';

const BUNDLES_DDL = `
  CREATE TABLE IF NOT EXISTS wa_installed_bundles (
    id TEXT PRIMARY KEY,
    remote_item_id TEXT NOT NULL DEFAULT '',
    manifest_id TEXT NOT NULL,
    name TEXT NOT NULL,
    version TEXT NOT NULL,
    source_node_id TEXT NOT NULL,
    installed_at TEXT DEFAULT (datetime('now')),
    component_json TEXT NOT NULL DEFAULT '[]'
  );
  CREATE UNIQUE INDEX IF NOT EXISTS idx_installed_bundles_manifest ON wa_installed_bundles(manifest_id);
`;
const TEMPLATES_DDL = `
  CREATE TABLE IF NOT EXISTS wa_task_templates (
    id TEXT PRIMARY KEY, name TEXT NOT NULL, category TEXT DEFAULT 'custom',
    description TEXT DEFAULT '', subtasks TEXT DEFAULT '[]', keywords TEXT DEFAULT '[]',
    status TEXT DEFAULT 'active', priority INTEGER DEFAULT 0,
    source TEXT DEFAULT 'user', match_count INTEGER DEFAULT 0,
    created_at TEXT DEFAULT (datetime('now')), updated_at TEXT DEFAULT (datetime('now'))
  );
`;
const DELIVERABLES_DDL = `
  CREATE TABLE IF NOT EXISTS wa_deliverables (
    id TEXT PRIMARY KEY, project_id TEXT, task_id TEXT,
    type TEXT NOT NULL, name TEXT DEFAULT '', description TEXT DEFAULT '',
    file_path TEXT, registry_id TEXT, status TEXT DEFAULT 'draft',
    created_at TEXT DEFAULT (datetime('now')), updated_at TEXT DEFAULT (datetime('now'))
  );
`;

/** 生产同形夹具；`templates:false` 用于制造"模板导入失败"的原子性标本。 */
function makeDb(opts: { templates?: boolean; deliverables?: boolean } = {}): BundleDb {
  const d = withTransaction(new DatabaseSync(':memory:')) as unknown as BundleDb;
  d.prepare('SELECT 1').all();
  (d as unknown as { exec(sql: string): void }).exec(POSITIONS_DDL);
  (d as unknown as { exec(sql: string): void }).exec(POSITION_SKILLS_DDL);
  (d as unknown as { exec(sql: string): void }).exec(BUNDLES_DDL);
  if (opts.templates !== false) (d as unknown as { exec(sql: string): void }).exec(TEMPLATES_DDL);
  if (opts.deliverables) (d as unknown as { exec(sql: string): void }).exec(DELIVERABLES_DDL);
  return d;
}

function exec(db: BundleDb, sql: string): void {
  (db as unknown as { exec(sql: string): void }).exec(sql);
}

function seedPosition(db: BundleDb, mcp: string[] = []): string {
  const r = createPosition(db as never, {
    name: '财务',
    category: 'business',
    description: '月度结账与对账',
    rules: ['先对账再结账'],
    skills: ['生成结账报表'],
    knowledge: ['月末最后一日封账'],
    mcp,
  });
  if (!r.ok) throw new Error(`seed position failed: ${r.message}`);
  return r.position.id;
}

function seedAcceptedLesson(db: BundleDb, positionId: string): void {
  db.prepare(
    `INSERT INTO wa_position_lessons
       (id, position_id, task_id, project_id, content, status, source, reusable, origin, applies_to)
     VALUES ('les-1', ?, 'task-1', 'proj-1', '先清点再摆放', 'accepted', 'retrospect', 1, 'local', '')`,
  ).run(positionId);
}

function seedTemplate(db: BundleDb): string {
  db.prepare(
    `INSERT INTO wa_task_templates (id, name, category, description, subtasks, keywords)
     VALUES ('tpl-1', '周报模板', 'report', '每周固定产出',
             '[{"title":"写进展","description":"","acceptance_criteria":""},{"title":"写风险","description":"","acceptance_criteria":""}]',
             '["周报"]')`,
  ).run();
  return 'tpl-1';
}

function count(db: BundleDb, table: string): number {
  const row = db.prepare(`SELECT COUNT(*) AS c FROM ${table}`).get() as { c: number };
  return Number(row.c);
}

function main(): void {
  // ═══ B-1 解析 / 校验 ════════════════════════════════════════════════════
  console.log('\n【B-1】解析与校验：坏包一律拒，不猜');
  {
    eq(parseBundle('not json').ok, false, 'B-1a 非 JSON ⇒ 拒');
    eq(validateBundle({}).ok, false, 'B-1b 缺 format ⇒ 拒');
    const badFmt = validateBundle({ format: 'x', formatVersion: 1 });
    eq(!badFmt.ok && badFmt.code, 'BAD_FORMAT', 'B-1c 错 format ⇒ BAD_FORMAT');
    // zx_20261203_3：格式版本升 2（带角色位）⇒ 反证改用 3；zx_20261218_10 升 3（带 skills）⇒ 反证改用 4；v1 旧包仍可解析。
    const badVer = validateBundle({ format: BUNDLE_FORMAT, formatVersion: 4 });
    eq(!badVer.ok && badVer.code, 'BAD_VERSION', 'B-1d 不认识的格式版本 ⇒ BAD_VERSION');
    const empty = validateBundle({
      format: BUNDLE_FORMAT,
      formatVersion: BUNDLE_FORMAT_VERSION,
      manifest: { id: 'x', version: '1.0.0', name: '空包' },
      components: { positions: [], templates: [] },
    });
    eq(!empty.ok && empty.code, 'EMPTY', 'B-1e 零组件 ⇒ EMPTY');
    const badPos = validateBundle({
      format: BUNDLE_FORMAT,
      formatVersion: BUNDLE_FORMAT_VERSION,
      manifest: { id: 'x', version: '1.0.0', name: '坏岗位包' },
      components: { positions: [{ kind: 'not-a-position' }], templates: [] },
    });
    eq(!badPos.ok && badPos.code, 'BAD_POSITION', 'B-1f 坏岗位组件 ⇒ BAD_POSITION');
  }

  // ═══ B-2 版本比较 ══════════════════════════════════════════════════════
  console.log('\n【B-2】minAppVersion 比较（x.y.z，缺段按 0）');
  {
    eq(
      [compareSemver('0.10.2', '0.10.0'), compareSemver('0.10', '0.10.0'), compareSemver('0.9', '0.10')],
      [1, 0, -1],
      'B-2a 三段比较（含缺段与进位）',
    );
  }

  // ═══ B-3 组装 ══════════════════════════════════════════════════════════
  console.log('\n【B-3】从本机岗位/模板组装（不落库、不上传）');
  const src = makeDb();
  const posId = seedPosition(src, ['mcp-a', 'mcp-b']);
  seedAcceptedLesson(src, posId);
  const tplId = seedTemplate(src);
  let bundle: WorkerAntBundle | null = null;
  {
    const built = buildBundle(src, {
      name: '财务团队',
      version: '1.0.0',
      description: '月度结账小队',
      requiresMcpServers: ['mcp-a'],
      positionIds: [posId],
      templateIds: [tplId],
    });
    ok(built.ok, 'B-3a 组装成功');
    if (built.ok) {
      bundle = built.value;
      eq(built.value.manifest.name, '财务团队', 'B-3b manifest 名称');
      eq(built.value.manifest.requires.mcpServers, ['mcp-a'], 'B-3c 依赖取入参');
      eq(
        [built.value.components.positions.length, built.value.components.templates.length],
        [1, 1],
        'B-3d 组件各 1 个',
      );
      eq(built.value.components.positions[0]?.lessons.length, 1, 'B-3e 岗位带已采纳经验');
      ok(built.value.manifest.id.length > 0, 'B-3f manifest.id 非空（中文名走稳定哈希）', built.value.manifest.id);
    }
    eq(deriveBundleMcpServers(src, [posId]), ['mcp-a', 'mcp-b'], 'B-3g 依赖默认取岗位 mcp_json 并集');
    eq(buildBundle(src, { name: '空包', positionIds: [], templateIds: [] }).ok, false, 'B-3h 零组件 ⇒ 拒');
    eq(buildBundle(src, { name: '缺岗', positionIds: ['no-such'], templateIds: [] }).ok, false, 'B-3i 岗位不存在 ⇒ 拒');
  }

  // ═══ B-4 安装成功（0→N 正面断言）══════════════════════════════════════
  console.log('\n【B-4】安装成功：岗位/模板从 0 变 1，经验落 pending，登记一行');
  const dst = makeDb();
  let installedId = '';
  {
    eq([count(dst, 'wa_positions'), count(dst, 'wa_task_templates')], [0, 0], 'B-4a 安装前两表为 0');
    const r = installBundle(dst, {
      body: bundle as unknown,
      sourceNodeId: 'n-a',
      remoteItemId: 'item-1',
      appVersion: APP_VERSION,
      knownMcp: ['mcp-a'],
    });
    ok(r.ok, 'B-4b 安装成功', r.ok ? '' : `${r.code}: ${r.message}`);
    if (r.ok) {
      installedId = r.installedId;
      eq(r.warnings, [], 'B-4c 依赖齐 ⇒ 无警告');
      eq([count(dst, 'wa_positions'), count(dst, 'wa_task_templates')], [1, 1], 'B-4d 两表各 1 行');
      eq(count(dst, 'wa_installed_bundles'), 1, 'B-4e 登记 1 行');
      const lesson = dst.prepare('SELECT status, origin FROM wa_position_lessons').get() as {
        status: string;
        origin: string;
      };
      eq([lesson.status, lesson.origin], ['pending', 'imported'], 'B-4f 经验落 pending + origin=imported（永不自动采纳）');
      eq(r.components.length, 2, 'B-4g 回执列出两个组件');
      const listed = listInstalledBundles(dst);
      eq([listed.length, listed[0]?.manifestId], [1, bundle?.manifest.id], 'B-4h 已装登记可读且 manifest_id 对得上');
    }
  }

  // ═══ B-5 已装守卫 ══════════════════════════════════════════════════════
  console.log('\n【B-5】同 manifest_id 二次安装拒，且零写入');
  {
    const before = [count(dst, 'wa_positions'), count(dst, 'wa_task_templates'), count(dst, 'wa_installed_bundles')];
    const r = installBundle(dst, {
      body: bundle as unknown,
      sourceNodeId: 'n-b',
      remoteItemId: 'item-2',
      appVersion: APP_VERSION,
      knownMcp: ['mcp-a'],
    });
    eq(!r.ok && r.code, 'ALREADY_INSTALLED', 'B-5a 二次安装 ⇒ ALREADY_INSTALLED');
    eq(
      [count(dst, 'wa_positions'), count(dst, 'wa_task_templates'), count(dst, 'wa_installed_bundles')],
      before,
      'B-5b 零写入（模板不翻倍）',
    );
  }

  // ═══ B-6 依赖 ══════════════════════════════════════════════════════════
  console.log('\n【B-6】依赖：可读且缺 ⇒ 整包拒；不可读 ⇒ 放行 + 警告');
  {
    const d1 = makeDb();
    const r1 = installBundle(d1, {
      body: bundle as unknown,
      sourceNodeId: 'n-a',
      appVersion: APP_VERSION,
      knownMcp: [],
    });
    eq(!r1.ok && r1.code, 'MISSING_DEPS', 'B-6a 缺 mcp-a ⇒ MISSING_DEPS');
    ok(!r1.ok && r1.message.includes('mcp-a'), 'B-6b 拒因列出缺失名');
    eq([count(d1, 'wa_positions'), count(d1, 'wa_task_templates')], [0, 0], 'B-6c 整包拒 ⇒ 零写入');

    const d2 = makeDb();
    const r2 = installBundle(d2, {
      body: bundle as unknown,
      sourceNodeId: 'n-a',
      appVersion: APP_VERSION,
      knownMcp: null,
    });
    ok(r2.ok && r2.warnings.some((w) => w.includes('未核验')), 'B-6d 注册表不可读 ⇒ 放行 + 如实警告');
    eq(count(d2, 'wa_positions'), 1, 'B-6e 放行后真落库');
  }

  // ═══ B-7 最低应用版本 ══════════════════════════════════════════════════
  console.log('\n【B-7】minAppVersion 高于当前 ⇒ 拒');
  {
    const old = { ...(bundle as WorkerAntBundle), manifest: { ...(bundle as WorkerAntBundle).manifest, minAppVersion: '9.0.0' } };
    const d1 = makeDb();
    const r1 = installBundle(d1, { body: old, sourceNodeId: 'n-a', appVersion: APP_VERSION, knownMcp: ['mcp-a'] });
    eq(!r1.ok && r1.code, 'APP_TOO_OLD', 'B-7a 版本不足 ⇒ APP_TOO_OLD');
    eq(count(d1, 'wa_positions'), 0, 'B-7b 零写入');

    const okVer = { ...(bundle as WorkerAntBundle), manifest: { ...(bundle as WorkerAntBundle).manifest, minAppVersion: '0.10.0' } };
    const d2 = makeDb();
    const r2 = installBundle(d2, { body: okVer, sourceNodeId: 'n-a', appVersion: APP_VERSION, knownMcp: ['mcp-a'] });
    ok(r2.ok, 'B-7c 版本满足 ⇒ 放行');
  }

  // ═══ B-8 原子性（含岗位组件）═══════════════════════════════════════════
  console.log('\n【B-8】岗位先导入、模板导入失败 ⇒ 岗位也回滚（嵌套事务标本）');
  {
    const d = makeDb({ templates: false }); // 故意缺 wa_task_templates
    const r = installBundle(d, {
      body: bundle as unknown,
      sourceNodeId: 'n-a',
      appVersion: APP_VERSION,
      knownMcp: ['mcp-a'],
    });
    eq(!r.ok, true, 'B-8a 模板表缺失 ⇒ 安装失败');
    eq(count(d, 'wa_positions'), 0, 'B-8b ★岗位组件也回滚（不是"装一半"）');
    eq(count(d, 'wa_installed_bundles'), 0, 'B-8c 无登记残留');
  }

  // ═══ B-9 卸载 ══════════════════════════════════════════════════════════
  console.log('\n【B-9】卸载只删登记、组件保留');
  {
    const r = uninstallBundle(dst, installedId);
    ok(r.ok, 'B-9a 卸载成功');
    if (r.ok) {
      eq(r.components.length, 2, 'B-9b 回执列出两个组件');
      ok(r.note.includes('保留'), 'B-9c 回执明说组件保留', r.note);
    }
    eq(count(dst, 'wa_installed_bundles'), 0, 'B-9d 登记已删');
    eq([count(dst, 'wa_positions'), count(dst, 'wa_task_templates')], [1, 1], 'B-9e 组件仍在');
    eq(uninstallBundle(dst, installedId).ok, false, 'B-9f 再卸 ⇒ NOT_FOUND');
  }

  // ═══ B-10 通道隔离 ════════════════════════════════════════════════════
  console.log('\n【B-10】通用 import/share 对 bundle 显式抛错（不落成果）');
  {
    const d = makeDb({ deliverables: true });
    const thrown = (fn: () => unknown): unknown => {
      try { fn(); return null; } catch (e) { return e; }
    };
    const e1 = thrown(() => importItem(d, {
      id: '', kind: 'bundle', title: '假包', body: {}, source_node_id: 'n-a', created_at: '', updated_at: '',
    } as TeamItem));
    ok(e1 instanceof TeamLibraryError, 'B-10a importItem 对 bundle 抛 TeamLibraryError');
    const e2 = thrown(() => shareItem(d, 'bundle', 'whatever'));
    ok(e2 instanceof TeamLibraryError, 'B-10b shareItem 对 bundle 抛 TeamLibraryError');
    eq(count(d, 'wa_deliverables'), 0, 'B-10c 不产生假成果行');
  }

  // ═══ B-11 词表 / 上限 / 预览 ═══════════════════════════════════════════
  console.log('\n【B-11】词表、按 kind 上限与预览三节');
  {
    ok((TEAM_ITEM_KINDS as readonly string[]).includes('bundle'), 'B-11a 词表含 bundle');
    eq(TEAM_ITEM_KIND_LABEL.bundle, '团队包', 'B-11b 人话名 = 团队包');
    eq(
      [maxBodyBytesForKind('bundle'), maxBodyBytesForKind('template'), TEAM_ITEM_MAX_BODY_BYTES_BUNDLE],
      [512 * 1024, TEAM_ITEM_MAX_BODY_BYTES, 512 * 1024],
      'B-11c bundle 512KB、其余 64KB，同源',
    );
    // zx_20261203_3：预览唯一真源是 `previewTeamBody`（`bundlePreviewSections` 二源已删）。
    const pv = previewTeamBody('bundle', '财务团队', bundle as unknown as Record<string, unknown>);
    eq(pv.sections.map((s) => s.label), ['岗位（1）', '工作流（模板 1）', '说明'], 'B-11d 预览三节：岗位/工作流/说明');
    ok(
      pv.sections[1]?.content.includes('1. 写进展 ← 继承/自动')
        && pv.sections[1]?.content.includes('2. 写风险 ← 继承/自动'),
      'B-11e 工作流逐步列出（无角色=继承/自动）',
      pv.sections[1]?.content,
    );
    const depRow = pv.rows.find((r) => r.label === '依赖 MCP');
    eq(depRow?.value, 'mcp-a', 'B-11g 预览行列出依赖 MCP');
    ok((pv.note ?? '').includes('卸载只解绑'), 'B-11h 预览注记说明卸载语义', pv.note);
  }

  // ═══ B-13 渲染层接线（静态）══════════════════════════════════════════════
  console.log('\n【B-13】渲染层团队包栏与新建弹层在册、bundle 不走通用导入');
  {
    const page = stripKeepingLines(RD(`${A}/renderer/src/pages/TeamLibraryPage.tsx`)).join('\n');
    ok(/function BundleColumn\(/.test(page), 'B-13a 团队包专用栏在册');
    ok(/onInstall=/.test(page) && /onUninstall=/.test(page), 'B-13b 安装/卸载按钮接线');
    ok(/新建团队包/.test(page), 'B-13c 「新建团队包」入口在册');
    ok(/payload\.local\.bundles/.test(page), 'B-13d bundle 候选槽不落到成果兜底');
    const dialog = stripKeepingLines(RD(`${A}/renderer/src/components/BundleCreateDialog.tsx`)).join('\n');
    ok(/bundleDefaults\(/.test(dialog) && /onSubmit\(/.test(dialog), 'B-13e 新建弹层调依赖默认值 + 提交出口');
    ok(/teamApi\.shareBundle\(/.test(page), 'B-13e2 页面把新建结果交到 shareBundle');
    const lib = stripKeepingLines(RD(`${A}/src/main/core/team-library.ts`)).join('\n');
    ok(/kind === 'bundle'/.test(lib) && /卸载只解绑/.test(lib), 'B-13f 主进程预览有 bundle 分支');
  }

  // ═══ B-12 IPC 接线（静态；主进程网关与渲染层出口）════════════════════════
  console.log('\n【B-12】IPC 接线：五个通道在 main 与 renderer 两侧都在册');
  {
    const main = stripKeepingLines(RD(`${A}/src/main/ipc/team.ipc.ts`)).join('\n');
    for (const ch of [
      'team:installedBundles',
      'team:bundleDefaults',
      'team:shareBundle',
      'team:installBundle',
      'team:uninstallBundle',
    ]) {
      ok(main.includes(ch), `B-12 ${ch} 在 main 在册`);
    }
    ok(/gateError\(db\)/.test(main), 'B-12b Team 闸先于网络（复用 gateError）');
    const renderer = stripKeepingLines(RD(`${A}/renderer/src/lib/ipc.ts`)).join('\n');
    for (const m of ['installedBundles', 'bundleDefaults', 'shareBundle', 'installBundle', 'uninstallBundle']) {
      ok(new RegExp(`\\b${m}\\s*:`).test(renderer), `B-12 ${m} 在渲染层出口在册`);
    }
  }

  // ═══ S 哑雷自检 + build 钉 ═════════════════════════════════════════════
  console.log('\n【S】哑雷自检 + build 钉（派生核对，不写轮次字面量）');
  {
    const selfLines = stripKeepingLines(RD(`scripts/${path.basename(__filename)}`)).join('\n');
    const selfPins = [...selfLines.matchAll(/(?<![A-Za-z0-9_])(?:build:\s*|ROUND\s*=\s*|includes\()'(zx_[0-9_]+)'/g)];
    ok(selfPins.length === 0, 'S1 本文件零 build 轮次字面量（G-6）', selfPins.map((m) => m[1]).join(',') || '0 处');
    ok(/zx_\d{8}/.test(SELF_ROUND) && fs.existsSync(path.join(root, `plans/improve/${SELF_ROUND}.md`)),
      'S2 ★方向性自指：本轮方案文件在场', `plans/improve/${SELF_ROUND}.md`);
    ok(fs.existsSync(path.join(root, `scripts/rr_${SELF_ROUND}.ts`)), 'S3 本套件在册');
    checkBuildPins(ok, { distDir: path.join(root, A, 'dist') });
  }
}

main();
console.log(`\n${fail === 0 ? '✅' : '❌'} rr_${SELF_ROUND}: ${pass} 通过 / ${fail} 失败\n`);
process.exit(fail === 0 ? 0 : 1);
